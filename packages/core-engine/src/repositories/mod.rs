//! Core Engine SQLCipher Repositories (`repositories/mod.rs`)
//!
//! Pure-Rust synchronous/transactional SQLCipher repositories backed by
//! `SqliteReadWriteSplitPool` (1 serialized writer `BEGIN IMMEDIATE` + adaptive `query_only` readers).

pub mod bom_kds;
pub mod catalog_modifiers;
pub mod cloud_outbox;
pub mod construction_catalog_customer;
pub mod construction_docs_ar;
pub mod held_bills;
pub mod inventory_po_transfer;
pub mod qr_guest;
pub mod reports;
pub mod sales_shift;
pub mod security_settings;
pub mod staff_scanner;
pub mod types;

use crate::db::keyring::{copy_keystore_manifest_atomic, DualKekKeystoreManager};
use crate::db::migrator::run_all_core_migrations;
use crate::db::platform_sealer::{KeystoreError, OsPlatformSecretSealer, PlatformSecretSealer};
use crate::db::pool::{PoolMemoryProfile, SqliteReadWriteSplitPool};
use rube_shared_contracts::currency::CountryCode;
use rube_shared_contracts::KeystoreManifest;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

pub const MAX_HELD_BILLS_PER_OUTLET: usize = 50;

pub struct CoreEngine {
    pub(crate) pool: Arc<SqliteReadWriteSplitPool>,
    pub(crate) raw_hex_key_64: Zeroizing<String>,
    pub(crate) sealer: Arc<dyn PlatformSecretSealer>,
    pub(crate) state_dir: PathBuf,
}

impl CoreEngine {
    pub fn open(
        db_path: impl AsRef<Path>,
        raw_hex_key_64: &str,
        reader_count: usize,
        profile: PoolMemoryProfile,
        sealer: Arc<dyn PlatformSecretSealer>,
    ) -> Result<Self, String> {
        let path = db_path.as_ref().to_path_buf();
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
        }
        let state_dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));

        let pool = Arc::new(
            SqliteReadWriteSplitPool::new_with_profile(&path, raw_hex_key_64, reader_count, profile)
                .map_err(|e| e.to_string())?,
        );
        pool.with_writer_raw(run_all_core_migrations)?;

        Ok(Self {
            pool,
            raw_hex_key_64: Zeroizing::new(raw_hex_key_64.to_ascii_uppercase()),
            sealer,
            state_dir,
        })
    }

    pub fn open_with_os_sealer(
        db_path: impl AsRef<Path>,
        raw_hex_key_64: &str,
        reader_count: usize,
        profile: PoolMemoryProfile,
    ) -> Result<Self, String> {
        let path = db_path.as_ref();
        let seal_dir = path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(Path::to_path_buf)
            .unwrap_or_else(|| PathBuf::from("."));
        let sealer = Arc::new(OsPlatformSecretSealer::new(seal_dir));
        Self::open(path, raw_hex_key_64, reader_count, profile, sealer)
    }

    pub fn pool(&self) -> &SqliteReadWriteSplitPool {
        &self.pool
    }

    pub fn state_dir(&self) -> &Path {
        &self.state_dir
    }

    pub fn cipher_version(&self) -> &str {
        self.pool.cipher_version()
    }

    /// Re-wraps Slot 2 (`argon2_recovery_slot`) of `manifest_path` using the exact active
    /// SQLCipher DEK currently open in `CoreEngine` (never generating a divergent DEK).
    pub fn rewrap_keystore_recovery_passphrase(
        &self,
        manifest_path: &Path,
        machine_terminal_id: &str,
        new_owner_recovery_passphrase: &str,
    ) -> Result<KeystoreManifest, KeystoreError> {
        DualKekKeystoreManager::rewrap_recovery_passphrase(
            manifest_path,
            machine_terminal_id,
            self.raw_hex_key_64.as_str(),
            new_owner_recovery_passphrase,
            self.sealer.as_ref(),
        )
    }

    /// Atomically mirrors `manifest_path` into `backup_dir` alongside encrypted `.rube.db` backups.
    pub fn mirror_keystore_manifest_to_backup_dir(
        &self,
        manifest_path: &Path,
        backup_dir: &Path,
    ) -> Result<Option<PathBuf>, String> {
        copy_keystore_manifest_atomic(manifest_path, backup_dir).map_err(|e| e.to_string())
    }
}

pub fn utc_now_iso() -> String {
    let dur = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    epoch_millis_to_iso(dur.as_millis() as i64)
}

pub fn epoch_millis_now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn epoch_millis_to_iso(epoch_ms: i64) -> String {
    let total_secs = epoch_ms.div_euclid(1_000);
    let ms = epoch_ms.rem_euclid(1_000);
    let days = total_secs.div_euclid(86_400);
    let rem = total_secs.rem_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    let hh = rem / 3_600;
    let mm = (rem % 3_600) / 60;
    let ss = rem % 60;
    format!("{y:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.{ms:03}Z")
}

pub fn store_local_date_ymd(_country_code: CountryCode) -> String {
    // Both TH (Asia/Bangkok) and LA (Asia/Vientiane) observe fixed UTC+07:00
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64
        + 7 * 3_600;
    let days = secs.div_euclid(86_400);
    let (y, m, d) = civil_from_days(days);
    format!("{y:04}-{m:02}-{d:02}")
}

pub fn store_local_yyyymmdd(country_code: CountryCode) -> String {
    store_local_date_ymd(country_code).replace('-', "")
}

pub fn add_days_to_ymd(ymd: &str, delta_days: i64) -> String {
    let parts: Vec<&str> = ymd.trim().split('-').collect();
    if parts.len() == 3 {
        if let (Ok(y), Ok(m), Ok(d)) = (
            parts[0].parse::<i64>(),
            parts[1].parse::<u32>(),
            parts[2].parse::<u32>(),
        ) {
            let days = days_from_civil(y, m, d) + delta_days;
            let (ny, nm, nd) = civil_from_days(days);
            return format!("{ny:04}-{nm:02}-{nd:02}");
        }
    }
    ymd.to_string()
}

pub fn diff_days_ymd(later_ymd: &str, earlier_ymd: &str) -> i64 {
    let parse = |s: &str| -> Option<i64> {
        let parts: Vec<&str> = s.trim().split('-').collect();
        if parts.len() != 3 {
            return None;
        }
        let y: i64 = parts[0].parse().ok()?;
        let m: u32 = parts[1].parse().ok()?;
        let d: u32 = parts[2].parse().ok()?;
        Some(days_from_civil(y, m, d))
    };
    match (parse(later_ymd), parse(earlier_ymd)) {
        (Some(a), Some(b)) => a - b,
        _ => 0,
    }
}

pub fn iso_to_local_ymd_ict(iso: &str) -> String {
    if let Some(ms) = parse_iso_to_epoch_millis(iso) {
        let local_secs = ms.div_euclid(1_000) + 7 * 3_600;
        let (y, m, d) = civil_from_days(local_secs.div_euclid(86_400));
        return format!("{y:04}-{m:02}-{d:02}");
    }
    iso.chars().take(10).collect()
}

pub fn parse_iso_to_epoch_millis(iso: &str) -> Option<i64> {
    let s = iso.trim();
    if s.len() < 10 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let m: u32 = s.get(5..7)?.parse().ok()?;
    let d: u32 = s.get(8..10)?.parse().ok()?;
    let days = days_from_civil(y, m, d);
    if s.len() < 19 {
        return Some(days * 86_400_000);
    }
    let hh: i64 = s.get(11..13)?.parse().ok()?;
    let mm: i64 = s.get(14..16)?.parse().ok()?;
    let ss: i64 = s.get(17..19)?.parse().ok()?;
    let mut ms: i64 = 0;
    if s.len() > 20 && s.as_bytes()[19] == b'.' {
        let frac: String = s[20..]
            .chars()
            .take_while(|c| c.is_ascii_digit())
            .take(3)
            .collect();
        if !frac.is_empty() {
            let mut padded = frac;
            while padded.len() < 3 {
                padded.push('0');
            }
            ms = padded.parse().unwrap_or(0);
        }
    }
    Some(((days * 86_400) + hh * 3_600 + mm * 60 + ss) * 1_000 + ms)
}

pub fn new_prefixed_id(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..12].to_ascii_uppercase())
}

pub fn new_uuid_v4() -> String {
    uuid::Uuid::new_v4().to_string()
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_i = m as i64;
    let doy = (153 * (m_i + if m_i > 2 { -3 } else { 9 }) + 2) / 5 + (d as i64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let final_y = y + if m <= 2 { 1 } else { 0 };
    (final_y, m as u32, d as u32)
}

pub(crate) fn sha256_hex_str(raw: &str) -> String {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(raw.as_bytes());
    hex::encode(h.finalize())
}

pub(crate) fn hmac_sha256_hex(secret: &[u8], data: &str) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret).expect("HMAC key");
    mac.update(data.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

pub(crate) fn verify_hmac_sha256_hex(secret: &[u8], data: &str, expected_hex: &str) -> bool {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let Ok(expected) = hex::decode(expected_hex.trim()) else {
        return false;
    };
    let mut mac = <Hmac<Sha256> as Mac>::new_from_slice(secret).expect("HMAC key");
    mac.update(data.as_bytes());
    mac.verify_slice(&expected).is_ok()
}

pub(crate) fn bool_to_sqlite(b: bool) -> i64 {
    if b { 1 } else { 0 }
}

pub(crate) fn parse_enum_str<T: serde::de::DeserializeOwned>(raw: &str) -> Option<T> {
    serde_json::from_value(serde_json::Value::String(raw.to_string())).ok()
}

pub(crate) fn enum_to_string<T: serde::Serialize>(val: &T) -> String {
    match serde_json::to_value(val) {
        Ok(serde_json::Value::String(s)) => s,
        _ => String::new(),
    }
}
