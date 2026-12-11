//! SQLCipher 4.x Read/Write Split Connection Pool (`pool.rs`)
//!
//! Enforces `ARCHITECTURE.md` Section 4.2 & v4.0 Hardening:
//! - 1 Dedicated Writer Connection serialized through an In-Memory Mutex with `BEGIN IMMEDIATE TRANSACTION;`
//! - Adaptive Concurrent Reader Connections configured with `PRAGMA query_only = ON;`
//!   (`2..=3` readers on `<= 3 GiB` RAM low-spec POS terminals, `4..=8` readers on `>= 4 GiB` RAM)
//! - Mandatory SQLCipher 4.x runtime verification (`PRAGMA cipher_version;` non-empty) +
//!   rejection of any plaintext `"SQLite format 3\0"` database files on disk.

use rusqlite::{Connection, OptionalExtension};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use zeroize::Zeroizing;

/// Result of `PRAGMA wal_checkpoint(TRUNCATE);` returned by SQLite `(busy, log, checkpointed)`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WalCheckpointStats {
    pub busy: i64,
    pub log_frames: i64,
    pub checkpointed_frames: i64,
}

struct RollbackOnDrop<'a> {
    conn: &'a Connection,
    active: bool,
}

impl<'a> RollbackOnDrop<'a> {
    fn new(conn: &'a Connection) -> Self {
        Self { conn, active: true }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for RollbackOnDrop<'_> {
    fn drop(&mut self) {
        if self.active {
            let _ = self.conn.execute_batch("ROLLBACK;");
        }
    }
}

/// Runs `PRAGMA wal_checkpoint(TRUNCATE);` on `conn`, inspecting SQLite's `(busy, log, checkpointed)`
/// return row with bounded retry/backoff when concurrent readers hold an active WAL snapshot.
/// Temporarily bounds `busy_timeout` during the checkpoint loop so an emergency UPS flush
/// never stalls the writer connection for 30+ seconds under a wedged reader.
/// Returns `Err` if the WAL could not be fully checkpointed and truncated.
pub fn checkpoint_wal_truncate_on_conn(conn: &Connection) -> Result<WalCheckpointStats, String> {
    const MAX_ATTEMPTS: usize = 5;
    const RETRY_DELAY_MS: u64 = 20;
    const CHECKPOINT_BUSY_TIMEOUT_MS: i64 = 150;
    const DEFAULT_BUSY_TIMEOUT_MS: i64 = 5_000;

    struct RestoreBusyTimeout<'a>(&'a Connection, i64);
    impl Drop for RestoreBusyTimeout<'_> {
        fn drop(&mut self) {
            let _ = self
                .0
                .execute_batch(&format!("PRAGMA busy_timeout = {};", self.1));
        }
    }

    let prev_timeout: i64 = conn
        .query_row("PRAGMA busy_timeout;", [], |r| r.get(0))
        .unwrap_or(DEFAULT_BUSY_TIMEOUT_MS);
    let _restore = RestoreBusyTimeout(conn, prev_timeout);
    let _ = conn.execute_batch(&format!(
        "PRAGMA busy_timeout = {CHECKPOINT_BUSY_TIMEOUT_MS};"
    ));

    let mut last_stats = WalCheckpointStats {
        busy: 1,
        log_frames: 0,
        checkpointed_frames: 0,
    };

    for attempt in 0..MAX_ATTEMPTS {
        let (busy, log_frames, checkpointed_frames): (i64, i64, i64) = conn
            .query_row("PRAGMA wal_checkpoint(TRUNCATE);", [], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?))
            })
            .map_err(|e| format!("WAL checkpoint failed: {e}"))?;

        last_stats = WalCheckpointStats {
            busy,
            log_frames,
            checkpointed_frames,
        };

        let fully_checkpointed =
            busy == 0 && (log_frames <= 0 || checkpointed_frames >= log_frames);
        if fully_checkpointed {
            return Ok(last_stats);
        }

        if attempt + 1 < MAX_ATTEMPTS {
            std::thread::sleep(Duration::from_millis(RETRY_DELAY_MS));
        }
    }

    Err(format!(
        "WAL checkpoint(TRUNCATE) incomplete after {MAX_ATTEMPTS} attempts (busy={}, log={}, checkpointed={})",
        last_stats.busy, last_stats.log_frames, last_stats.checkpointed_frames
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PoolMemoryProfile {
    AutoDetect,
    UltraLowSpec2Gb,
    Standard4GbPlus,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ResolvedPoolTuning {
    pub effective_profile: PoolMemoryProfile,
    pub reader_pool_size: usize,
    pub cache_size_kib_negative: i64,
    pub mmap_size_bytes: u64,
}

/// Detects host physical RAM using OS-native integer APIs (zero floating-point).
pub fn detect_system_memory_bytes() -> Option<u64> {
    #[cfg(target_os = "windows")]
    {
        #[repr(C)]
        struct MemoryStatusEx {
            dw_length: u32,
            dw_memory_load: u32,
            ull_total_phys: u64,
            ull_avail_phys: u64,
            ull_total_page_file: u64,
            ull_avail_page_file: u64,
            ull_total_virtual: u64,
            ull_avail_virtual: u64,
            ull_avail_extended_virtual: u64,
        }

        #[link(name = "kernel32")]
        extern "system" {
            fn GlobalMemoryStatusEx(lp_buffer: *mut MemoryStatusEx) -> i32;
        }

        let mut status = MemoryStatusEx {
            dw_length: std::mem::size_of::<MemoryStatusEx>() as u32,
            dw_memory_load: 0,
            ull_total_phys: 0,
            ull_avail_phys: 0,
            ull_total_page_file: 0,
            ull_avail_page_file: 0,
            ull_total_virtual: 0,
            ull_avail_virtual: 0,
            ull_avail_extended_virtual: 0,
        };
        // SAFETY: `dw_length` is initialized to exact struct size before calling Win32 API.
        let ok = unsafe { GlobalMemoryStatusEx(&mut status) };
        if ok != 0 && status.ull_total_phys > 0 {
            return Some(status.ull_total_phys);
        }
        None
    }

    #[cfg(target_os = "linux")]
    {
        if let Ok(meminfo) = std::fs::read_to_string("/proc/meminfo") {
            for line in meminfo.lines() {
                if let Some(rest) = line.strip_prefix("MemTotal:") {
                    let kb_str = rest.split_whitespace().next().unwrap_or("");
                    if let Ok(kb) = kb_str.parse::<u64>() {
                        return Some(kb.saturating_mul(1024));
                    }
                }
            }
        }
        None
    }

    #[cfg(not(any(target_os = "windows", target_os = "linux")))]
    {
        None
    }
}

pub fn resolve_pool_tuning(
    requested_readers: usize,
    profile: PoolMemoryProfile,
) -> ResolvedPoolTuning {
    const THREE_GIB_BYTES: u64 = 3 * 1024 * 1024 * 1024;
    let effective = match profile {
        PoolMemoryProfile::AutoDetect => match detect_system_memory_bytes() {
            Some(total) if total <= THREE_GIB_BYTES => PoolMemoryProfile::UltraLowSpec2Gb,
            _ => PoolMemoryProfile::Standard4GbPlus,
        },
        explicit => explicit,
    };

    match effective {
        PoolMemoryProfile::UltraLowSpec2Gb => ResolvedPoolTuning {
            effective_profile: PoolMemoryProfile::UltraLowSpec2Gb,
            reader_pool_size: requested_readers.clamp(2, 3),
            cache_size_kib_negative: -8_192, // 8 MiB page cache per connection
            mmap_size_bytes: 33_554_432,    // 32 MiB mmap ceiling so WebView2 stays snappy
        },
        PoolMemoryProfile::Standard4GbPlus | PoolMemoryProfile::AutoDetect => ResolvedPoolTuning {
            effective_profile: PoolMemoryProfile::Standard4GbPlus,
            reader_pool_size: requested_readers.clamp(4, 8),
            cache_size_kib_negative: -16_384, // 16 MiB page cache
            mmap_size_bytes: 134_217_728,     // 128 MiB mmap ceiling
        },
    }
}

/// Generates the mandatory SQLCipher & WAL initialization pragma batch.
pub fn build_sqlcipher_init_pragmas(raw_hex_key_64: &str, query_only: bool) -> rusqlite::Result<String> {
    let pragmas = build_sqlcipher_init_pragmas_with_tuning(
        raw_hex_key_64,
        query_only,
        resolve_pool_tuning(4, PoolMemoryProfile::Standard4GbPlus),
    )?;
    Ok(pragmas.as_str().to_string())
}

pub fn build_sqlcipher_init_pragmas_with_tuning(
    raw_hex_key_64: &str,
    query_only: bool,
    tuning: ResolvedPoolTuning,
) -> rusqlite::Result<Zeroizing<String>> {
    // R1-H02: Return recoverable Err instead of panicking (aborting under panic = "abort")
    // when a malformed/truncated DEK is supplied.
    if raw_hex_key_64.len() != 64 || !raw_hex_key_64.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(rusqlite::Error::InvalidParameterName(
            "InvalidCipherKey: SQLCipher Raw Hex Key must be exactly 64 hexadecimal characters (256-bit DEK)".into(),
        ));
    }
    let query_only_val = if query_only { "ON" } else { "OFF" };
    Ok(Zeroizing::new(format!(
        "PRAGMA key = \"x'{raw_hex_key_64}'\";
         PRAGMA cipher_page_size = 4096;
         PRAGMA cipher_memory_security = ON;
         PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA wal_autocheckpoint = 1000;
         PRAGMA busy_timeout = 5000;
         PRAGMA foreign_keys = ON;
         PRAGMA temp_store = MEMORY;
         PRAGMA cache_size = {};
         PRAGMA mmap_size = {};
         PRAGMA query_only = {query_only_val};",
        tuning.cache_size_kib_negative, tuning.mmap_size_bytes
    )))
}

/// Verifies that SQLCipher is genuinely compiled and active on `conn`, and rejects any
/// legacy/unencrypted `"SQLite format 3\0"` database header on disk.
pub fn verify_active_sqlcipher_connection(
    conn: &Connection,
    db_path: &Path,
) -> rusqlite::Result<String> {
    let cipher_ver: Option<String> = conn
        .query_row("PRAGMA cipher_version;", [], |row| row.get(0))
        .optional()?;
    let Some(ver) = cipher_ver.filter(|v| !v.trim().is_empty()) else {
        return Err(rusqlite::Error::InvalidParameterName(
            "FATAL: SQLCipher cipher_version is empty; refusing to operate in plaintext SQLite mode".into(),
        ));
    };

    if db_path.exists() {
        if let Ok(meta) = std::fs::metadata(db_path) {
            if meta.len() >= 16 {
                if let Ok(mut file) = std::fs::File::open(db_path) {
                    let mut header = [0u8; 16];
                    if file.read_exact(&mut header).is_ok() && &header == b"SQLite format 3\0" {
                        return Err(rusqlite::Error::InvalidParameterName(
                            "PlaintextDatabaseRejected: v4.0 requires clean SQLCipher encrypted database files".into(),
                        ));
                    }
                }
            }
        }
    }

    // Verify decryption succeeds against existing schema pages (catches wrong DEK immediately).
    let _: i64 = conn.query_row("SELECT COUNT(*) FROM sqlite_master;", [], |r| r.get(0))?;
    Ok(ver)
}

pub fn open_configured_connection(
    db_path: &Path,
    raw_hex_key_64: &str,
    query_only: bool,
) -> rusqlite::Result<Connection> {
    let tuning = resolve_pool_tuning(4, PoolMemoryProfile::AutoDetect);
    let (conn, _) = open_configured_connection_with_tuning(db_path, raw_hex_key_64, query_only, tuning)?;
    Ok(conn)
}

pub fn open_configured_connection_with_tuning(
    db_path: &Path,
    raw_hex_key_64: &str,
    query_only: bool,
    tuning: ResolvedPoolTuning,
) -> rusqlite::Result<(Connection, String)> {
    // Reject pre-existing plaintext SQLite headers BEFORE SQLite touches the file.
    if db_path.exists() {
        if let Ok(meta) = std::fs::metadata(db_path) {
            if meta.len() >= 16 {
                if let Ok(mut file) = std::fs::File::open(db_path) {
                    let mut header = [0u8; 16];
                    if file.read_exact(&mut header).is_ok() && &header == b"SQLite format 3\0" {
                        return Err(rusqlite::Error::InvalidParameterName(
                            "PlaintextDatabaseRejected: unencrypted SQLite file rejected in v4.0".into(),
                        ));
                    }
                }
            }
        }
    }

    let conn = Connection::open(db_path)?;
    let pragmas = build_sqlcipher_init_pragmas_with_tuning(raw_hex_key_64, query_only, tuning)?;
    conn.execute_batch(&pragmas)?;
    drop(pragmas);

    let cipher_ver = verify_active_sqlcipher_connection(&conn, db_path)?;
    Ok((conn, cipher_ver))
}

/// Production SQLCipher Read/Write Split Pool with Single-Writer FIFO Serialization (`BEGIN IMMEDIATE`)
/// and Round-Robin Concurrent Reader Connections (`query_only = ON`).
pub struct SqliteReadWriteSplitPool {
    db_path: PathBuf,
    cipher_version: String,
    tuning: ResolvedPoolTuning,
    writer_conn: Arc<Mutex<Connection>>,
    reader_conns: Vec<Arc<Mutex<Connection>>>,
    next_reader_idx: Mutex<usize>,
}

impl SqliteReadWriteSplitPool {
    pub fn new(
        db_path: impl Into<PathBuf>,
        raw_hex_key_64: &str,
        reader_count: usize,
    ) -> rusqlite::Result<Self> {
        Self::new_with_profile(db_path, raw_hex_key_64, reader_count, PoolMemoryProfile::AutoDetect)
    }

    pub fn new_with_profile(
        db_path: impl Into<PathBuf>,
        raw_hex_key_64: &str,
        reader_count: usize,
        profile: PoolMemoryProfile,
    ) -> rusqlite::Result<Self> {
        let path = db_path.into();
        let tuning = resolve_pool_tuning(reader_count, profile);
        let (writer, cipher_version) =
            open_configured_connection_with_tuning(&path, raw_hex_key_64, false, tuning)?;

        let mut readers = Vec::with_capacity(tuning.reader_pool_size);
        for _ in 0..tuning.reader_pool_size {
            let (reader, _) =
                open_configured_connection_with_tuning(&path, raw_hex_key_64, true, tuning)?;
            readers.push(Arc::new(Mutex::new(reader)));
        }

        Ok(Self {
            db_path: path,
            cipher_version,
            tuning,
            writer_conn: Arc::new(Mutex::new(writer)),
            reader_conns: readers,
            next_reader_idx: Mutex::new(0),
        })
    }

    pub fn db_path(&self) -> &Path {
        &self.db_path
    }

    pub fn cipher_version(&self) -> &str {
        &self.cipher_version
    }

    pub fn memory_profile(&self) -> PoolMemoryProfile {
        self.tuning.effective_profile
    }

    pub fn reader_pool_size(&self) -> usize {
        self.reader_conns.len()
    }

    /// Executes a mutating transaction on the single serialized Writer Connection
    /// using `BEGIN IMMEDIATE TRANSACTION;` to eliminate `SQLITE_BUSY` deadlocks.
    /// Automatically rolls back on closure error, panic unwind, or failed `COMMIT;`
    /// so the writer connection can never become wedged in an open transaction.
    pub fn execute_write_immediate<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let guard = self
            .writer_conn
            .lock()
            .map_err(|_| "Writer connection mutex poisoned".to_string())?;

        if !guard.is_autocommit() {
            let _ = guard.execute_batch("ROLLBACK;");
        }

        guard
            .execute_batch("BEGIN IMMEDIATE TRANSACTION;")
            .map_err(|e| format!("Failed to BEGIN IMMEDIATE TRANSACTION: {e}"))?;

        let mut tx_guard = RollbackOnDrop::new(&guard);
        match f(&guard) {
            Ok(result) => match guard.execute_batch("COMMIT;") {
                Ok(()) => {
                    tx_guard.disarm();
                    Ok(result)
                }
                Err(e) => {
                    // `tx_guard` drops and rolls back so the writer never stays wedged.
                    drop(tx_guard);
                    Err(format!("Failed to COMMIT transaction: {e}"))
                }
            },
            Err(err) => {
                drop(tx_guard);
                Err(err)
            }
        }
    }

    /// Executes a read-only query batch on one of the `query_only = ON` Reader Connections
    /// inside a single `BEGIN DEFERRED; ... COMMIT;` WAL snapshot so multi-query reports
    /// never suffer torn reads under concurrent writes.
    pub fn execute_read<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let idx = {
            let mut counter = self
                .next_reader_idx
                .lock()
                .map_err(|_| "Reader index mutex poisoned".to_string())?;
            let current = *counter % self.reader_conns.len();
            *counter = counter.wrapping_add(1);
            current
        };

        let reader_guard = self.reader_conns[idx]
            .lock()
            .map_err(|_| "Reader connection mutex poisoned".to_string())?;

        if !reader_guard.is_autocommit() {
            let _ = reader_guard.execute_batch("ROLLBACK;");
        }

        reader_guard
            .execute_batch("BEGIN DEFERRED;")
            .map_err(|e| format!("Failed to BEGIN DEFERRED read snapshot: {e}"))?;

        let mut tx_guard = RollbackOnDrop::new(&reader_guard);
        match f(&reader_guard) {
            Ok(result) => match reader_guard.execute_batch("COMMIT;") {
                Ok(()) => {
                    tx_guard.disarm();
                    Ok(result)
                }
                Err(e) => {
                    drop(tx_guard);
                    Err(format!("Failed to close read snapshot: {e}"))
                }
            },
            Err(err) => {
                drop(tx_guard);
                Err(err)
            }
        }
    }

    pub fn checkpoint_wal_truncate(&self) -> Result<(), String> {
        self.checkpoint_wal_truncate_detailed().map(|_| ())
    }

    pub fn checkpoint_wal_truncate_detailed(&self) -> Result<WalCheckpointStats, String> {
        let guard = self
            .writer_conn
            .lock()
            .map_err(|_| "Writer connection mutex poisoned".to_string())?;
        checkpoint_wal_truncate_on_conn(&guard)
    }

    /// Runs an operation directly against the serialized Writer Connection outside
    /// `BEGIN IMMEDIATE` (used for migrations, `PRAGMA wal_checkpoint`, and `Backup`).
    pub fn with_writer_raw<F, T>(&self, f: F) -> Result<T, String>
    where
        F: FnOnce(&Connection) -> Result<T, String>,
    {
        let guard = self
            .writer_conn
            .lock()
            .map_err(|_| "Writer connection mutex poisoned".to_string())?;
        f(&guard)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrator::{execute_fk_safe_migration, run_all_core_migrations};

    #[test]
    fn test_sqlcipher_pool_and_fk_safe_migration_on_real_encrypted_db() {
        let temp_dir =
            std::env::temp_dir().join(format!("rube_sqlcipher_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("encrypted_pos.db");
        let raw_key = "98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";

        let pool = SqliteReadWriteSplitPool::new(&db_path, raw_key, 4).unwrap();
        assert!(
            pool.cipher_version().starts_with("4."),
            "Expected SQLCipher 4.x active, got {}",
            pool.cipher_version()
        );

        let schema_sql = include_str!("../../migrations/0001_initial_v3_1_schema.sql");
        {
            let writer = pool.writer_conn.lock().unwrap();
            let checksum =
                execute_fk_safe_migration(&writer, 1, "0001_initial_v3_1_schema.sql", schema_sql)
                    .expect("5-step migration on SQLCipher must succeed");
            assert_eq!(checksum.len(), 64);
        }
        pool.checkpoint_wal_truncate().unwrap();

        // Verify Reader connection enforces PRAGMA query_only = ON
        let read_write_attempt = pool.execute_read(|reader| {
            reader
                .execute_batch("INSERT INTO store_config (key, value) VALUES ('k1', 'v1');")
                .map_err(|e| e.to_string())
        });
        assert!(read_write_attempt.is_err());

        drop(pool);

        // Verify disk bytes are truly encrypted (not plaintext SQLite header or table names)
        let raw_bytes = std::fs::read(&db_path).unwrap();
        assert!(raw_bytes.len() >= 4096);
        assert_ne!(&raw_bytes[..16], b"SQLite format 3\0");
        assert!(
            !raw_bytes
                .windows(b"inventory_transactions".len())
                .any(|w| w == b"inventory_transactions"),
            "Plaintext SQL table names leaked into encrypted database file!"
        );

        // Verify wrong 64-hex key cannot open encrypted database
        let wrong_key = "0000000000000000000000000000000000000000000000000000000000000000";
        let wrong_open = SqliteReadWriteSplitPool::new(&db_path, wrong_key, 4);
        assert!(wrong_open.is_err(), "Opening with wrong DEK must fail");

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_rejects_plaintext_sqlite_file_and_supports_low_spec_profile() {
        let temp_dir =
            std::env::temp_dir().join(format!("rube_plain_reject_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let plain_db_path = temp_dir.join("legacy_plain.db");
        std::fs::write(&plain_db_path, b"SQLite format 3\0_fake_legacy_payload").unwrap();

        let raw_key = "98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";
        let err = match SqliteReadWriteSplitPool::new(&plain_db_path, raw_key, 4) {
            Ok(_) => panic!("Plaintext SQLite file must be rejected"),
            Err(e) => e,
        };
        assert!(err.to_string().contains("PlaintextDatabaseRejected"));

        // Verify UltraLowSpec2Gb clamps reader pool to 2..=3 and runs full core migrations
        let low_spec_db = temp_dir.join("low_spec.db");
        let low_pool = SqliteReadWriteSplitPool::new_with_profile(
            &low_spec_db,
            raw_key,
            8,
            PoolMemoryProfile::UltraLowSpec2Gb,
        )
        .unwrap();
        assert_eq!(low_pool.memory_profile(), PoolMemoryProfile::UltraLowSpec2Gb);
        assert_eq!(low_pool.reader_pool_size(), 3);

        {
            let writer = low_pool.writer_conn.lock().unwrap();
            run_all_core_migrations(&writer).expect("Core migrations 0001+0002 must succeed");
            // Idempotent second invocation must succeed cleanly
            run_all_core_migrations(&writer).expect("Repeated migrations must be idempotent");
        }

        let _ = std::fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_c5_read_snapshot_isolation_commit_rollback_and_verified_checkpoint() {
        let temp_dir =
            std::env::temp_dir().join(format!("rube_c5_wal_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&temp_dir).unwrap();
        let db_path = temp_dir.join("c5_wal.db");
        let raw_key = "98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";

        let pool = Arc::new(SqliteReadWriteSplitPool::new(&db_path, raw_key, 2).unwrap());
        pool.execute_write_immediate(|db| {
            db.execute_batch(
                "CREATE TABLE parents (id INTEGER PRIMARY KEY);
                 CREATE TABLE children (
                   id INTEGER PRIMARY KEY,
                   parent_id INTEGER NOT NULL REFERENCES parents(id) DEFERRABLE INITIALLY DEFERRED
                 );
                 CREATE TABLE kv (k TEXT PRIMARY KEY, v INTEGER NOT NULL);
                 INSERT INTO kv (k, v) VALUES ('bal', 100);",
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();

        // 1. Writer COMMIT failure (deferred FK violation triggers ONLY on COMMIT) must NOT wedge writer!
        let commit_err = pool.execute_write_immediate(|db| {
            db.execute("INSERT INTO children (id, parent_id) VALUES (1, 9999);", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        });
        assert!(commit_err.is_err(), "Deferred FK violation must fail at COMMIT");

        // Subsequent write MUST succeed immediately (proves writer rolled back cleanly, not wedged).
        pool.execute_write_immediate(|db| {
            db.execute("UPDATE kv SET v = 200 WHERE k = 'bal';", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .expect("Writer must remain usable after failed COMMIT");

        // 2. Read snapshot isolation (`BEGIN DEFERRED ... COMMIT`) prevents torn reads under concurrent writes
        //    AND proves `checkpoint_wal_truncate` detects active reader snapshots instead of silently succeeding.
        let (tx_started, rx_started) = std::sync::mpsc::channel::<()>();
        let (tx_written, rx_written) = std::sync::mpsc::channel::<()>();
        let pool_reader = Arc::clone(&pool);

        let reader_handle = std::thread::spawn(move || {
            pool_reader
                .execute_read(|db| {
                    let first: i64 = db
                        .query_row("SELECT v FROM kv WHERE k = 'bal';", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?;
                    tx_started.send(()).unwrap();
                    rx_written.recv().unwrap();
                    let second: i64 = db
                        .query_row("SELECT v FROM kv WHERE k = 'bal';", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?;
                    Ok((first, second))
                })
                .unwrap()
        });

        rx_started.recv().unwrap();
        pool.execute_write_immediate(|db| {
            db.execute("UPDATE kv SET v = 999 WHERE k = 'bal';", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();

        // While reader holds the pre-write WAL snapshot, TRUNCATE checkpoint cannot finish and MUST return Err.
        let busy_ckpt = pool.checkpoint_wal_truncate_detailed();
        assert!(
            busy_ckpt.is_err(),
            "checkpoint_wal_truncate must report error when a reader blocks WAL truncation"
        );

        tx_written.send(()).unwrap();
        let (first, second) = reader_handle.join().unwrap();
        assert_eq!(first, 200);
        assert_eq!(
            second, 200,
            "Multi-query execute_read must see consistent WAL snapshot (no torn reads)"
        );

        // Once reader snapshot commits, checkpoint_wal_truncate succeeds with busy=0 and fresh read sees 999.
        let stats = pool
            .checkpoint_wal_truncate_detailed()
            .expect("WAL checkpoint must succeed after reader releases snapshot");
        assert_eq!(stats.busy, 0);
        let latest: i64 = pool
            .execute_read(|db| {
                db.query_row("SELECT v FROM kv WHERE k = 'bal';", [], |r| r.get(0))
                    .map_err(|e| e.to_string())
            })
            .unwrap();
        assert_eq!(latest, 999);

        drop(pool);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
