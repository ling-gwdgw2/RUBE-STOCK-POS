//! Standalone Headless Enterprise POS Server (`rube-pos-headless`).
//!
//! Runs the Pure-Rust SQLCipher 4.x Core Engine + Axum REST API + on-demand Guest QR/Staff Scanner
//! without Tauri WebView2. Designed for:
//! - Linux mini-servers / Raspberry Pi / fanless x64 boxes (`--headless`)
//! - Local Vite frontend development (`npm run dev:ui` proxying to `127.0.0.1:4173`)

use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore_or_recovery, build_core_pos_router, AppServerOptions,
    AppState, KeystoreBootstrapError,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use std::io::IsTerminal;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

struct CliArgs {
    db_path: PathBuf,
    listen: String,
    usb_backup_dir: Option<PathBuf>,
    ui_dist_dir: Option<PathBuf>,
    terminal_id: String,
    outlet_id: String,
    require_wizard: bool,
    disable_auth: bool,
    low_spec: bool,
    recovery_passphrase: Option<String>,
    recover_from_stdin: bool,
    allowed_lan_hosts: Vec<String>,
}

fn parse_cli_args() -> CliArgs {
    let mut args = std::env::args().skip(1);
    let mut db_path = std::env::var("RUBE_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("./rube-data/rube_pos_v4.db"));
    let mut listen = std::env::var("RUBE_LISTEN_ADDR")
        .unwrap_or_else(|_| "127.0.0.1:4173".to_string());
    let mut usb_backup_dir = std::env::var("RUBE_USB_BACKUP_DIR").ok().map(PathBuf::from);
    let mut ui_dist_dir = std::env::var("RUBE_UI_DIST_DIR").ok().map(PathBuf::from);
    let mut terminal_id = std::env::var("RUBE_TERMINAL_ID")
        .unwrap_or_else(|_| "POS-TERM-01".to_string());
    let mut outlet_id = std::env::var("RUBE_OUTLET_ID")
        .unwrap_or_else(|_| "OUTLET-HQ".to_string());
    let mut require_wizard = std::env::var("RUBE_REQUIRE_WIZARD")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let mut disable_auth = std::env::var("RUBE_DISABLE_AUTH")
        .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        .unwrap_or(false);
    let mut low_spec = false;
    let mut recovery_passphrase = std::env::var("RUBE_POS_RECOVERY_PASSPHRASE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let mut recover_from_stdin = false;
    let mut allowed_lan_hosts: Vec<String> = std::env::var("RUBE_ALLOWED_HOSTS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--db" => {
                if let Some(v) = args.next() {
                    db_path = PathBuf::from(v);
                }
            }
            "--listen" => {
                if let Some(v) = args.next() {
                    listen = v;
                }
            }
            "--usb-backup-dir" => {
                if let Some(v) = args.next() {
                    usb_backup_dir = Some(PathBuf::from(v));
                }
            }
            "--ui-dist-dir" => {
                if let Some(v) = args.next() {
                    ui_dist_dir = Some(PathBuf::from(v));
                }
            }
            "--terminal-id" => {
                if let Some(v) = args.next() {
                    terminal_id = v;
                }
            }
            "--outlet-id" => {
                if let Some(v) = args.next() {
                    outlet_id = v;
                }
            }
            "--recover" => {
                if let Some(v) = args.next() {
                    let trimmed = v.trim().to_string();
                    if !trimmed.is_empty() {
                        recovery_passphrase = Some(trimmed);
                    }
                }
            }
            "--recover-stdin" => recover_from_stdin = true,
            "--allow-host" => {
                if let Some(v) = args.next() {
                    let trimmed = v.trim().to_string();
                    if !trimmed.is_empty() {
                        allowed_lan_hosts.push(trimmed);
                    }
                }
            }
            "--require-wizard" => require_wizard = true,
            "--disable-auth" => disable_auth = true,
            "--low-spec" => low_spec = true,
            "--help" | "-h" => {
                println!(
                    "RUBE-STOCK-POS v4.0 Headless Pure-Rust + SQLCipher Server\n\n\
                     USAGE:\n  rube-pos-headless [OPTIONS]\n\n\
                     OPTIONS:\n\
                       --db <PATH>              SQLCipher database path (default: ./rube-data/rube_pos_v4.db)\n\
                       --listen <HOST:PORT>     HTTP bind address (default: 127.0.0.1:4173)\n\
                       --usb-backup-dir <DIR>   Default local backup directory\n\
                       --ui-dist-dir <DIR>      Optional Vite dist directory to serve static UI\n\
                       --terminal-id <ID>       Terminal ID (default: POS-TERM-01)\n\
                       --outlet-id <ID>         Outlet ID (default: OUTLET-HQ)\n\
                       --recover <PASSPHRASE>   Unlock Dual-KEK Slot 2 and re-seal to this hardware\n\
                       --recover-stdin          Read Owner Recovery Passphrase from stdin\n\
                       --require-wizard         Require first-run onboarding wizard before seeding\n\
                       --disable-auth           Disable API session auth (dev/testing only)\n\
                       --low-spec               Force UltraLowSpec2Gb SQLite memory profile\n"
                );
                std::process::exit(0);
            }
            _ => {}
        }
    }

    CliArgs {
        db_path,
        listen,
        usb_backup_dir,
        ui_dist_dir,
        terminal_id,
        outlet_id,
        require_wizard,
        disable_auth,
        low_spec,
        recovery_passphrase,
        recover_from_stdin,
        allowed_lan_hosts,
    }
}

fn is_loopback_listen_addr(listen: &str) -> bool {
    let bare = listen
        .trim()
        .strip_prefix('[')
        .and_then(|s| s.split(']').next())
        .unwrap_or_else(|| listen.trim().split(':').next().unwrap_or(""))
        .to_ascii_lowercase();
    matches!(bare.as_str(), "127.0.0.1" | "localhost" | "::1")
}

fn main() {
    let cli = parse_cli_args();
    let worker_threads = std::thread::available_parallelism()
        .map(|n| n.get().clamp(2, 4))
        .unwrap_or(2);

    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(worker_threads)
        .thread_stack_size(1024 * 1024)
        .enable_all()
        .build()
        .expect("Failed to initialize low-memory Tokio runtime");

    rt.block_on(async move {
        let state_dir = cli
            .db_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        let keystore_manifest_path = state_dir.join("keystore.manifest.json");
        let profile = if cli.low_spec {
            PoolMemoryProfile::UltraLowSpec2Gb
        } else {
            PoolMemoryProfile::AutoDetect
        };

        let mut effective_recovery = cli.recovery_passphrase.clone();
        if cli.recover_from_stdin && effective_recovery.is_none() {
            let mut line = String::new();
            if std::io::stdin().read_line(&mut line).is_ok() {
                let trimmed = line.trim().to_string();
                if !trimmed.is_empty() {
                    effective_recovery = Some(trimmed);
                }
            }
        }

        let reader_count = if cli.low_spec { 1 } else { 2 };
        let (engine, fresh_recovery) = match bootstrap_sqlcipher_engine_with_keystore_or_recovery(
            &cli.db_path,
            &keystore_manifest_path,
            reader_count,
            profile,
            effective_recovery.as_deref(),
        ) {
            Ok(v) => {
                if effective_recovery.is_some() {
                    eprintln!(
                        "[RUBE-POS] Disaster Recovery succeeded — Slot 1 re-sealed to current host at {}",
                        keystore_manifest_path.display()
                    );
                }
                v
            }
            Err(KeystoreBootstrapError::PlatformUnsealFailed(msg)) => {
                eprintln!("[RUBE-POS] Hardware/OS change detected (Slot 1 unseal failed: {msg})");
                if std::io::stdin().is_terminal() {
                    eprint!("[RUBE-POS] Enter Owner Recovery Passphrase (>= 12 chars) to unlock & reseal: ");
                    let _ = std::io::Write::flush(&mut std::io::stderr());
                    let mut entered = String::new();
                    if std::io::stdin().read_line(&mut entered).is_ok()
                        && !entered.trim().is_empty()
                    {
                        match bootstrap_sqlcipher_engine_with_keystore_or_recovery(
                            &cli.db_path,
                            &keystore_manifest_path,
                            reader_count,
                            profile,
                            Some(entered.trim()),
                        ) {
                            Ok(v) => {
                                eprintln!("[RUBE-POS] Disaster Recovery succeeded — Slot 1 re-sealed.");
                                v
                            }
                            Err(e) => {
                                eprintln!("[RUBE-POS] FATAL: Disaster recovery failed: {e}");
                                std::process::exit(1);
                            }
                        }
                    } else {
                        eprintln!("[RUBE-POS] FATAL: No recovery passphrase provided. Re-run with --recover <PASSPHRASE> or RUBE_POS_RECOVERY_PASSPHRASE.");
                        std::process::exit(1);
                    }
                } else {
                    eprintln!("[RUBE-POS] FATAL: Re-run with --recover <PASSPHRASE>, --recover-stdin, or RUBE_POS_RECOVERY_PASSPHRASE env var to unlock & reseal Slot 1.");
                    std::process::exit(1);
                }
            }
            Err(e) => {
                eprintln!("[RUBE-POS] FATAL: Failed to open SQLCipher engine: {e}");
                std::process::exit(1);
            }
        };

        if let Some(rk) = fresh_recovery {
            eprintln!("[RUBE-POS] Dual-KEK Keystore initialized at {}", keystore_manifest_path.display());
            eprintln!("[RUBE-POS] Store Recovery Key (save offline safely): {rk}");
        }

        let mut opts = AppServerOptions::for_state_dir(state_dir);
        if let Some(usb_dir) = cli.usb_backup_dir {
            opts.default_usb_backup_dir = usb_dir;
        }
        opts.ui_dist_dir = cli.ui_dist_dir;
        opts.terminal_id = cli.terminal_id;
        opts.outlet_id = cli.outlet_id;
        opts.require_first_run_wizard = cli.require_wizard;
        opts.enforce_api_session_auth = !cli.disable_auth;
        opts.allow_private_lan_hosts = !is_loopback_listen_addr(&cli.listen);
        opts.allowed_lan_hosts = cli.allowed_lan_hosts;

        let state = AppState::new(Arc::clone(&engine), opts);
        if !cli.require_wizard {
            if let Err(e) = state.ensure_seeded_if_appropriate().await {
                eprintln!("[RUBE-POS] Warning: initial seed check failed: {e}");
            }
        }
        state.sync_background_services().await;

        let listener = match TcpListener::bind(&cli.listen).await {
            Ok(l) => l,
            Err(e) => {
                eprintln!("[RUBE-POS] FATAL: Failed to bind {}: {e}", cli.listen);
                std::process::exit(1);
            }
        };
        let bound = listener.local_addr().unwrap();
        eprintln!(
            "[RUBE-POS] v{} Pure-Rust + SQLCipher ({}) listening on http://{}",
            env!("CARGO_PKG_VERSION"),
            engine.cipher_version(),
            bound
        );

        let router = build_core_pos_router(Arc::clone(&state));
        let cancel = CancellationToken::new();
        let cancel_sig = cancel.clone();
        tokio::spawn(async move {
            let _ = tokio::signal::ctrl_c().await;
            eprintln!("[RUBE-POS] Shutdown signal received — flushing SQLCipher WAL...");
            cancel_sig.cancel();
        });

        let shutdown_state = Arc::clone(&state);
        if let Err(e) = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                cancel.cancelled().await;
                shutdown_state.shutdown().await;
            })
            .await
        {
            eprintln!("[RUBE-POS] HTTP server exited with error: {e}");
            std::process::exit(1);
        }
        eprintln!("[RUBE-POS] Shutdown clean.");
    });
}
