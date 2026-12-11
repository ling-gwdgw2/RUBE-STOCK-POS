//! Shared `AppState` for `rube-app-server` (`state.rs`).
//!
//! Used identically by both `rube-pos-headless` (TCP HTTP server) and `src-tauri`
//! (zero-TCP in-process `rubeipc://` custom URI scheme handler).

use crate::auth_rbac::{
    clear_pin_failures, extract_bearer_token, issue_signed_auth_token,
    issue_signed_auth_token_with_scope, normalize_override_scope, record_pin_failure, require_role,
    sign_staff_draft_image_token, verify_signed_auth_token, verify_staff_draft_image_token,
    AuthTokenPurpose, PinFailTracker, PIN_FAILURE_WINDOW_MS,
};
use crate::auto_update::AutoUpdateService;
use crate::cloud_sync::{CloudEventPublisher, CloudSyncWorker};
use crate::cluster_mtls_listener::ClusterMtlsListenerManager;
use crate::error_i18n::resolve_request_locale;
use crate::guest_qr_listener::GuestQrListenerManager;
use crate::media_usb_reports::{
    get_barcode_label_config, get_printer_config, save_barcode_label_config, save_printer_config,
    validate_printer_tcp_target, MediaStorageHelper, PrinterHardwareConfig, UsbBackupHelper,
};
use crate::staff_scanner_listener::StaffScannerListenerManager;
use axum::http::HeaderMap;
use rube_cluster_gateway::{
    ClusterNodeRoleState, LanClusterCoordinator, LanClusterCoordinatorOptions, LocalIpcBridge,
    NetworkOperatingMode,
};
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::types::{OpenPosShiftInput, StaffUserDto};
use rube_core_engine::CoreEngine;
use rube_hal_drivers::printer::ThermalPrinterSpoolerQueue;
use rube_hal_drivers::ups::{
    poll_os_power_status, UpsHidPowerReport, UpsPowerHidMonitor, UpsProtectionState,
};
use rube_shared_contracts::barcode_printing::BarcodeLabelPrinterConfigDto;
use rube_shared_contracts::construction::{
    compute_construction_financial_totals, CheckoutConstructionMetaInput,
    ConstructionFinancialTotalsInput, ConstructionPaymentTermsMode, CustomerPriceTier,
};
use rube_shared_contracts::currency::{
    compute_order_financial_totals, format_money, get_default_opening_cash_satang_for_country,
    FiscalConfigDto, LocaleCode, OrderFinancialComputationInput,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, format_milli_units_to_qty_string,
    round_div_i128, TaxMode, SCALE_MILLI,
};
use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, Weak};
use std::time::Duration;
use tokio_util::sync::CancellationToken;

#[derive(Debug, Clone)]
pub struct AppServerOptions {
    pub default_usb_backup_dir: PathBuf,
    pub product_images_dir: PathBuf,
    pub keystore_manifest_path: PathBuf,
    pub ui_dist_dir: Option<PathBuf>,
    pub terminal_id: String,
    pub outlet_id: String,
    pub current_app_version: String,
    pub require_first_run_wizard: bool,
    pub enforce_api_session_auth: bool,
    pub pin_lockout_duration_ms: i64,
    pub allow_local_cloud_loopback: bool,
    pub release_public_key_pem: Option<String>,
    /// When set (Phase 5 Tauri custom URI scheme), every `/api/*` request MUST include
    /// matching `X-Rube-Ipc-Nonce` header (verified in constant time).
    pub required_ipc_nonce: Option<String>,
    /// Enables the 3-second native OS UPS/battery background polling loop (`GetSystemPowerStatus`
    /// on Windows, `/sys/class/power_supply` on Linux). Enabled by default in production.
    pub enable_os_ups_polling: bool,
    /// When true (headless LAN server bound to `0.0.0.0` or private LAN IP), permits RFC1918
    /// private LAN IPv4 `Host` and `Origin` headers alongside loopback.
    pub allow_private_lan_hosts: bool,
    /// Optional explicit extra allowed hostnames for headless LAN deployments.
    pub allowed_lan_hosts: Vec<String>,
}

impl AppServerOptions {
    pub fn for_state_dir(state_dir: PathBuf) -> Self {
        Self {
            default_usb_backup_dir: state_dir.join("usb-backups"),
            product_images_dir: state_dir.join("product-images"),
            keystore_manifest_path: state_dir.join("keystore.manifest.json"),
            ui_dist_dir: None,
            terminal_id: "POS-TERM-01".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            current_app_version: env!("CARGO_PKG_VERSION").to_string(),
            require_first_run_wizard: false,
            enforce_api_session_auth: true,
            pin_lockout_duration_ms: 30_000,
            allow_local_cloud_loopback: false,
            release_public_key_pem: None,
            required_ipc_nonce: None,
            enable_os_ups_polling: true,
            allow_private_lan_hosts: false,
            allowed_lan_hosts: Vec::new(),
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CartLineCalculationInput {
    pub variant_id: String,
    pub item_name: Option<String>,
    pub unit_name: Option<String>,
    pub quantity_milli: i64,
    pub unit_price_satang: i64,
    pub override_line_total_satang: Option<i64>,
    pub selected_modifier_ids: Option<Vec<String>>,
    pub uom_pack_id: Option<String>,
    pub sold_qty_milli: Option<i64>,
    pub sold_unit_price_satang: Option<i64>,
    pub cutting_fee_satang: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct ComputedCartTotals {
    pub subtotal_satang: i64,
    pub discount_satang: i64,
    pub cash_rounding_discount_satang: i64,
    pub tax_satang: i64,
    pub net_before_tax_satang: i64,
    pub total_satang: i64,
    pub payable_now_satang: i64,
    pub formatted_lines: Vec<serde_json::Value>,
    pub fiscal: FiscalConfigDto,
}

pub struct AppState {
    pub engine: Arc<CoreEngine>,
    pub cluster_coordinator: Arc<LanClusterCoordinator>,
    pub ipc: Arc<LocalIpcBridge>,
    pub media: Arc<MediaStorageHelper>,
    pub usb_backup: Arc<UsbBackupHelper>,
    pub printer_spooler: Arc<ThermalPrinterSpoolerQueue>,
    pub ups_monitor: Arc<UpsPowerHidMonitor>,
    pub guest_qr: Arc<GuestQrListenerManager>,
    pub staff_scanner: Arc<StaffScannerListenerManager>,
    pub cluster_listener: Arc<ClusterMtlsListenerManager>,
    pub cloud_worker: Arc<CloudSyncWorker>,
    pub cloud_events: Arc<CloudEventPublisher>,
    pub auto_update: Arc<AutoUpdateService>,

    pub keystore_manifest_path: PathBuf,
    pub ui_dist_dir: Option<PathBuf>,
    pub default_outlet_id: String,
    pub require_first_run_wizard: bool,
    pub enforce_api_session_auth: bool,
    pub pin_lockout_duration_ms: i64,
    pub required_ipc_nonce: Option<String>,
    pub enable_os_ups_polling: bool,
    pub allow_private_lan_hosts: bool,
    pub allowed_lan_hosts: Vec<String>,
    pub ups_poll_cancel: Mutex<Option<CancellationToken>>,

    pub force_wizard_preview: AtomicBool,
    pub seeded: AtomicBool,
    pub shift_seq: AtomicU64,
    pub po_seq: AtomicU64,
    pub transfer_seq: AtomicU64,
    pub count_seq: AtomicU64,
    pub checkout_seq: AtomicU64,

    pub session_hmac_secret: Mutex<Option<String>>,
    /// Maps revoked token nonce -> expiration epoch ms (persisted to SQLCipher `store_config` so logout survives restart).
    pub revoked_nonces: Mutex<HashMap<String, i64>>,
    /// R3-M03: Watermark epoch ms — any Session token issued at or before this timestamp is treated as revoked
    /// if the explicit nonce cache ever reaches capacity, guaranteeing unexpired revoked tokens never resurrect.
    pub session_revocation_cutoff_ms: std::sync::atomic::AtomicI64,
    pub pin_fail_trackers: Mutex<HashMap<String, PinFailTracker>>,
    pub used_slip_hashes: Mutex<HashSet<String>>,
    pub staff_approvals_in_flight_drafts: Mutex<HashSet<String>>,
    pub staff_approvals_in_flight_barcodes: Mutex<HashSet<String>>,

    pub pin_auth_lock: tokio::sync::Mutex<()>,
    pub onboarding_lock: tokio::sync::Mutex<()>,
    pub hardware_print_lock: tokio::sync::Mutex<()>,
    pub seed_lock: tokio::sync::Mutex<()>,
    pub shift_open_lock: tokio::sync::Mutex<()>,
}

impl AppState {
    pub fn new(engine: Arc<CoreEngine>, opts: AppServerOptions) -> Arc<Self> {
        #[allow(deprecated)]
        let _ = rustls::crypto::ring::default_provider().install_default();
        let cluster_coordinator = Arc::new(LanClusterCoordinator::new(
            Arc::clone(&engine),
            LanClusterCoordinatorOptions {
                outlet_id: opts.outlet_id.clone(),
                terminal_id: opts.terminal_id.clone(),
                mode: NetworkOperatingMode::StandaloneIpcOnly,
                initial_role_state: ClusterNodeRoleState::ActiveLeader,
                initial_epoch: 1,
            },
        ));
        let ipc = Arc::new(LocalIpcBridge::new(
            Arc::clone(&engine),
            Some(Arc::clone(&cluster_coordinator)),
        ));
        let media = Arc::new(MediaStorageHelper::new(
            Arc::clone(&engine),
            Arc::clone(&ipc),
            opts.product_images_dir.clone(),
        ));
        let usb_backup = Arc::new(
            UsbBackupHelper::new(
                Arc::clone(&engine),
                Arc::clone(&ipc),
                opts.default_usb_backup_dir.clone(),
            )
            .with_keystore_manifest_path(opts.keystore_manifest_path.clone()),
        );
        let printer_spooler = Arc::new(ThermalPrinterSpoolerQueue::new());

        let engine_for_ckpt = Arc::clone(&engine);
        let ups_weak_slot: Arc<Mutex<Option<Weak<UpsPowerHidMonitor>>>> =
            Arc::new(Mutex::new(None));
        let ups_weak_for_ckpt = Arc::clone(&ups_weak_slot);
        let ups_monitor = Arc::new(UpsPowerHidMonitor::new(
            20,
            Arc::new(move |_event| {
                let res = engine_for_ckpt.pool().checkpoint_wal_truncate();
                if let Err(ref err) = res {
                    eprintln!("[RUBE-POS][UPS] Emergency WAL checkpoint(TRUNCATE) failed: {err}");
                }
                if let Some(mon) = ups_weak_for_ckpt
                    .lock()
                    .ok()
                    .and_then(|g| g.as_ref().and_then(Weak::upgrade))
                {
                    mon.record_checkpoint_result(res);
                }
            }),
            None,
        ));
        if let Ok(mut slot) = ups_weak_slot.lock() {
            *slot = Some(Arc::downgrade(&ups_monitor));
        }

        // Enforce UPS Low-Battery Read-Only Write Lock inside LocalIpcBridge itself so
        // no mutating write can bypass the HTTP middleware (e.g. GET /api/bootstrap or internal calls).
        let ups_for_ipc = Arc::clone(&ups_monitor);
        ipc.attach_ups_write_lock_guard(Arc::new(move || {
            ups_for_ipc.is_write_locked_by_low_battery()
        }));

        let ups_for_guest = Arc::clone(&ups_monitor);
        let guest_qr = Arc::new(GuestQrListenerManager::new(
            Arc::clone(&ipc),
            Arc::clone(&media),
            opts.outlet_id.clone(),
            Arc::new(move || ups_for_guest.is_write_locked_by_low_battery()),
        ));

        let ups_for_staff = Arc::clone(&ups_monitor);
        let staff_tls_file = engine.state_dir().join("staff-scanner-tls.json");
        let staff_scanner = Arc::new(StaffScannerListenerManager::new(
            Arc::clone(&engine),
            Arc::clone(&ipc),
            Arc::clone(&media),
            opts.outlet_id.clone(),
            staff_tls_file,
            Arc::new(move || ups_for_staff.is_write_locked_by_low_battery()),
        ));

        let ups_for_cluster = Arc::clone(&ups_monitor);
        let cluster_listener = Arc::new(ClusterMtlsListenerManager::new(
            Arc::clone(&cluster_coordinator),
            Arc::clone(&ipc),
            Arc::new(move || ups_for_cluster.is_write_locked_by_low_battery()),
        ));

        let ups_for_cloud = Arc::clone(&ups_monitor);
        let cloud_worker = Arc::new(CloudSyncWorker::new(
            Arc::clone(&engine),
            opts.current_app_version.clone(),
            opts.allow_local_cloud_loopback,
            Arc::new(move || ups_for_cloud.is_write_locked_by_low_battery()),
        ));
        let cloud_events = Arc::new(CloudEventPublisher::new(
            Arc::clone(&engine),
            Arc::clone(&ipc),
            Arc::clone(&cloud_worker),
            opts.terminal_id.clone(),
        ));

        let cloud_events_for_ups = Arc::clone(&cloud_events);
        let ups_alert_outlet_id = opts.outlet_id.clone();
        ups_monitor.set_on_state_changed(Arc::new(move |next_state, event| {
            cloud_events_for_ups.on_ups_state_changed(&ups_alert_outlet_id, next_state, event);
        }));

        let ups_for_upd = Arc::clone(&ups_monitor);
        let backup_for_upd = Arc::clone(&usb_backup);
        let staging_dir = engine.state_dir().join("updates-staging");
        let auto_update = Arc::new(AutoUpdateService::new(
            Arc::clone(&engine),
            opts.current_app_version.clone(),
            staging_dir,
            opts.release_public_key_pem.clone(),
            opts.allow_local_cloud_loopback,
            Arc::new(move || ups_for_upd.is_write_locked_by_low_battery()),
            Arc::new(move |label: &str| {
                backup_for_upd
                    .execute_resilient_backup(label)
                    .map(|r| r.usb_backup.written_backup_path)
            }),
        ));

        let already_onboarded = ipc.is_system_onboarded().unwrap_or(false);
        let state = Arc::new(Self {
            engine,
            cluster_coordinator,
            ipc,
            media,
            usb_backup,
            printer_spooler,
            ups_monitor,
            guest_qr,
            staff_scanner,
            cluster_listener,
            cloud_worker,
            cloud_events,
            auto_update,
            keystore_manifest_path: opts.keystore_manifest_path,
            ui_dist_dir: opts.ui_dist_dir,
            default_outlet_id: opts.outlet_id,
            require_first_run_wizard: opts.require_first_run_wizard,
            enforce_api_session_auth: opts.enforce_api_session_auth,
            pin_lockout_duration_ms: opts.pin_lockout_duration_ms,
            required_ipc_nonce: opts.required_ipc_nonce,
            enable_os_ups_polling: opts.enable_os_ups_polling,
            allow_private_lan_hosts: opts.allow_private_lan_hosts,
            allowed_lan_hosts: opts
                .allowed_lan_hosts
                .into_iter()
                .map(|h| h.trim().to_ascii_lowercase())
                .filter(|h| !h.is_empty())
                .collect(),
            ups_poll_cancel: Mutex::new(None),
            force_wizard_preview: AtomicBool::new(false),
            seeded: AtomicBool::new(already_onboarded),
            shift_seq: AtomicU64::new(1),
            po_seq: AtomicU64::new(1),
            transfer_seq: AtomicU64::new(1),
            count_seq: AtomicU64::new(1),
            checkout_seq: AtomicU64::new(1),
            session_hmac_secret: Mutex::new(None),
            revoked_nonces: Mutex::new(HashMap::new()),
            session_revocation_cutoff_ms: std::sync::atomic::AtomicI64::new(0),
            pin_fail_trackers: Mutex::new(HashMap::new()),
            used_slip_hashes: Mutex::new(HashSet::new()),
            staff_approvals_in_flight_drafts: Mutex::new(HashSet::new()),
            staff_approvals_in_flight_barcodes: Mutex::new(HashSet::new()),
            pin_auth_lock: tokio::sync::Mutex::new(()),
            onboarding_lock: tokio::sync::Mutex::new(()),
            hardware_print_lock: tokio::sync::Mutex::new(()),
            seed_lock: tokio::sync::Mutex::new(()),
            shift_open_lock: tokio::sync::Mutex::new(()),
        });
        state.sync_doc_sequences_from_db();
        state.hydrate_revoked_nonces_from_db();
        state.hydrate_pin_fail_trackers_from_db();
        state
    }

    pub async fn sync_background_services(&self) {
        if let Ok(qr_cfg) = self.ipc.get_qr_ordering_config() {
            let _ = self.guest_qr.sync_with_config(&qr_cfg).await;
        }
        if let Ok(staff_cfg) = self.engine.get_staff_scanner_config() {
            let _ = self.staff_scanner.sync_with_config(&staff_cfg).await;
        }
        self.cloud_worker.sync_timer_with_config();
        if self.enable_os_ups_polling {
            self.start_os_ups_polling_task();
        }
    }

    /// Starts the background native OS UPS/battery poller (`3s` cadence) if not already running.
    pub fn start_os_ups_polling_task(&self) {
        let Ok(mut slot) = self.ups_poll_cancel.lock() else {
            return;
        };
        if slot.is_some() {
            return;
        }
        let token = CancellationToken::new();
        *slot = Some(token.clone());
        drop(slot);

        let ups_monitor = Arc::clone(&self.ups_monitor);
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(3));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = token.cancelled() => break,
                    _ = interval.tick() => {
                        // R2-L02: Execute OS power probe & SQLite WAL TRUNCATE checkpoint off Tokio async workers
                        let mon = Arc::clone(&ups_monitor);
                        let _ = tokio::task::spawn_blocking(move || {
                            if let Some(report) = poll_os_power_status() {
                                mon.handle_hid_power_report(report);
                            }
                        })
                        .await;
                    }
                }
            }
        });
    }

    /// Feeds a single UPS report into `ups_monitor` (useful for deterministic polling verification).
    pub fn process_ups_power_report(&self, report: UpsHidPowerReport) -> UpsProtectionState {
        self.ups_monitor.handle_hid_power_report(report)
    }

    pub async fn shutdown(&self) {
        if let Ok(mut slot) = self.ups_poll_cancel.lock() {
            if let Some(tok) = slot.take() {
                tok.cancel();
            }
        }
        self.cloud_worker.stop();
        self.guest_qr.stop().await;
        self.staff_scanner.stop().await;
        self.cluster_listener.stop().await;
        if let Err(err) = self.engine.pool().checkpoint_wal_truncate() {
            eprintln!("[RUBE-POS] Shutdown WAL checkpoint warning: {err}");
        }
    }

    fn sync_doc_sequences_from_db(&self) {
        let _ = self.engine.pool().execute_read(|db| {
            let max_num = |table: &str, col: &str, prefix: &str| -> u64 {
                let sql = format!("SELECT {col} FROM {table} WHERE {col} LIKE ?1");
                let Ok(mut stmt) = db.prepare(&sql) else {
                    return 0;
                };
                let pattern = format!("{prefix}%");
                let mut best = 0u64;
                if let Ok(rows) = stmt.query_map(params![pattern], |r| r.get::<_, String>(0)) {
                    for row in rows.flatten() {
                        if let Some(tail) = row.strip_prefix(prefix) {
                            if let Ok(n) = tail.parse::<u64>() {
                                best = best.max(n);
                            }
                        }
                    }
                }
                best
            };
            self.shift_seq
                .fetch_max(max_num("pos_shifts", "shift_number", "SHF-LIVE-") + 1, Ordering::Relaxed);
            self.po_seq
                .fetch_max(max_num("purchase_orders", "po_number", "PO-LIVE-") + 1, Ordering::Relaxed);
            self.transfer_seq
                .fetch_max(max_num("transfer_orders", "transfer_number", "TRF-LIVE-") + 1, Ordering::Relaxed);
            self.count_seq
                .fetch_max(max_num("inventory_counts", "count_number", "CNT-LIVE-") + 1, Ordering::Relaxed);
            Ok(())
        });
    }

    pub fn get_safe_request_locale(&self, headers: &HeaderMap) -> LocaleCode {
        let fallback = self
            .ipc
            .get_fiscal_config()
            .map(|f| f.ui_locale)
            .unwrap_or(LocaleCode::Th);
        resolve_request_locale(headers, fallback, None)
    }

    pub fn get_or_create_session_hmac_secret(&self) -> String {
        if let Ok(guard) = self.session_hmac_secret.lock() {
            if let Some(ref s) = *guard {
                return s.clone();
            }
        }
        match self
            .engine
            .get_verified_protected_store_config("api_session_hmac_secret")
        {
            Ok(Some(existing)) => {
                let trimmed = existing.trim();
                if trimmed.len() >= 32 {
                    if let Ok(mut guard) = self.session_hmac_secret.lock() {
                        *guard = Some(trimmed.to_string());
                    }
                    return trimmed.to_string();
                }
            }
            Ok(None) => {}
            Err(err) => {
                // Protected session secret failed HMAC verification (tamper or unsigned row):
                // never trust the tampered value; rotate to a fresh CSPRNG secret and re-sign.
                eprintln!("[RUBE-POS][SECURITY] Session secret HMAC verification failed, rotating secret: {err}");
            }
        }
        let mut bytes = [0u8; 32];
        getrandom::getrandom(&mut bytes)
            .expect("OS CSPRNG failure while generating session HMAC secret");
        let generated = hex::encode(bytes);
        if !self.ups_monitor.is_write_locked_by_low_battery()
            && self.ipc.is_system_onboarded().unwrap_or(false)
        {
            let _ = self
                .engine
                .upsert_protected_store_config("api_session_hmac_secret", &generated, "SYSTEM");
        }
        if let Ok(mut guard) = self.session_hmac_secret.lock() {
            *guard = Some(generated.clone());
        }
        generated
    }

    pub fn ensure_session_hmac_secret_persisted(&self) {
        let secret = self.get_or_create_session_hmac_secret();
        if self.ups_monitor.is_write_locked_by_low_battery() {
            return;
        }
        let _ = self
            .engine
            .upsert_protected_store_config("api_session_hmac_secret", &secret, "SYSTEM");
    }

    pub fn issue_auth_token(
        &self,
        user_id: &str,
        purpose: AuthTokenPurpose,
    ) -> Result<(String, i64), String> {
        let secret = self.get_or_create_session_hmac_secret();
        issue_signed_auth_token(&secret, user_id, purpose)
    }

    pub fn issue_auth_token_with_scope(
        &self,
        user_id: &str,
        purpose: AuthTokenPurpose,
        override_scope: Option<&str>,
    ) -> Result<(String, i64), String> {
        let secret = self.get_or_create_session_hmac_secret();
        issue_signed_auth_token_with_scope(&secret, user_id, purpose, override_scope)
    }

    fn hydrate_pin_fail_trackers_from_db(&self) {
        let now_ms = epoch_millis_now();
        let Ok(Some(raw)) = self
            .engine
            .get_verified_protected_store_config("pin_lockout_state_json")
        else {
            return;
        };
        let Ok(parsed) = serde_json::from_str::<HashMap<String, PinFailTracker>>(&raw) else {
            return;
        };
        if let Ok(mut guard) = self.pin_fail_trackers.lock() {
            for (k, mut tracker) in parsed {
                tracker
                    .fail_timestamps
                    .retain(|ts| now_ms.saturating_sub(*ts) < PIN_FAILURE_WINDOW_MS);
                let still_locked = tracker.locked_until_ms > now_ms;
                let within_backoff_window = tracker.last_lockout_end_ms > 0
                    && now_ms.saturating_sub(tracker.last_lockout_end_ms) <= PIN_FAILURE_WINDOW_MS;
                if still_locked || !tracker.fail_timestamps.is_empty() || within_backoff_window {
                    guard.insert(k, tracker);
                }
            }
        }
    }

    fn persist_pin_fail_trackers_to_db(&self, snapshot: &HashMap<String, PinFailTracker>) {
        if self.ups_monitor.is_write_locked_by_low_battery() {
            return;
        }
        if let Ok(json) = serde_json::to_string(snapshot) {
            let _ = self.engine.upsert_protected_store_config(
                "pin_lockout_state_json",
                &json,
                "SYSTEM",
            );
        }
    }

    pub fn record_pin_failure_and_persist(&self, keys: &[String], now_ms: i64) {
        let snapshot = if let Ok(mut trackers) = self.pin_fail_trackers.lock() {
            record_pin_failure(&mut trackers, keys, now_ms, self.pin_lockout_duration_ms);
            Some(trackers.clone())
        } else {
            None
        };
        if let Some(snap) = snapshot {
            self.persist_pin_fail_trackers_to_db(&snap);
        }
    }

    pub fn clear_pin_failures_and_persist(&self, keys: &[String]) {
        let snapshot = if let Ok(mut trackers) = self.pin_fail_trackers.lock() {
            clear_pin_failures(&mut trackers, keys);
            Some(trackers.clone())
        } else {
            None
        };
        if let Some(snap) = snapshot {
            self.persist_pin_fail_trackers_to_db(&snap);
        }
    }

    fn hydrate_revoked_nonces_from_db(&self) {
        let now_ms = epoch_millis_now();
        if let Ok(Some(raw_cutoff)) = self
            .engine
            .get_verified_protected_store_config("revoked_session_cutoff_ms")
        {
            if let Ok(ms) = raw_cutoff.trim().parse::<i64>() {
                if ms > 0 {
                    self.session_revocation_cutoff_ms
                        .store(ms, Ordering::Relaxed);
                }
            }
        }
        let Ok(Some(raw)) = self
            .engine
            .get_verified_protected_store_config("revoked_auth_nonces_json")
        else {
            return;
        };
        let Ok(parsed) = serde_json::from_str::<HashMap<String, i64>>(&raw) else {
            return;
        };
        if let Ok(mut guard) = self.revoked_nonces.lock() {
            for (nonce, exp_ms) in parsed {
                if exp_ms > now_ms {
                    guard.insert(nonce, exp_ms);
                }
            }
        }
    }

    fn persist_revoked_nonces_to_db(&self, snapshot: &HashMap<String, i64>) {
        if self.ups_monitor.is_write_locked_by_low_battery() {
            return;
        }
        if let Ok(json) = serde_json::to_string(snapshot) {
            let _ = self.engine.upsert_protected_store_config(
                "revoked_auth_nonces_json",
                &json,
                "SYSTEM",
            );
        }
        let cutoff = self.session_revocation_cutoff_ms.load(Ordering::Relaxed);
        if cutoff > 0 {
            let _ = self.engine.upsert_protected_store_config(
                "revoked_session_cutoff_ms",
                &cutoff.to_string(),
                "SYSTEM",
            );
        }
    }

    pub fn verify_auth_token(
        &self,
        raw_token: &str,
        purpose: AuthTokenPurpose,
    ) -> Result<StaffUserDto, String> {
        self.verify_auth_token_with_scopes(raw_token, purpose, None)
    }

    pub fn verify_auth_token_with_scopes(
        &self,
        raw_token: &str,
        purpose: AuthTokenPurpose,
        allowed_scopes: Option<&[&str]>,
    ) -> Result<StaffUserDto, String> {
        let secret = self.get_or_create_session_hmac_secret();
        let now_ms = epoch_millis_now();
        let revoked: HashSet<String> = self
            .revoked_nonces
            .lock()
            .map(|g| {
                g.iter()
                    .filter(|(_, exp)| **exp > now_ms)
                    .map(|(k, _)| k.clone())
                    .collect()
            })
            .unwrap_or_default();
        let payload = verify_signed_auth_token(&secret, raw_token, purpose, &revoked)?;
        if purpose == AuthTokenPurpose::Session {
            let cutoff_ms = self.session_revocation_cutoff_ms.load(Ordering::Relaxed);
            if cutoff_ms > 0 && payload.iat <= cutoff_ms {
                return Err(
                    "HTTP 401 Unauthorized: เซสชันถูกยกเลิกแล้ว กรุณายืนยันรหัส PIN พนักงานใหม่"
                        .to_string(),
                );
            }
        }
        let users = self.ipc.list_staff_users()?;
        let Some(user) = users
            .into_iter()
            .find(|u| u.id == payload.uid && u.active)
        else {
            return Err(if purpose == AuthTokenPurpose::Override {
                "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) ไม่ถูกต้องหรือหมดอายุ กรุณากด PIN ผู้จัดการใหม่".to_string()
            } else {
                "HTTP 401 Unauthorized: ไม่พบบัญชีพนักงานหรือบัญชีถูกระงับการใช้งาน".to_string()
            });
        };
        if purpose == AuthTokenPurpose::Override {
            if !matches!(user.role, UserRole::Owner | UserRole::Manager) {
                return Err(
                    "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น"
                        .to_string(),
                );
            }
            // CRIT-01 (Fail-Closed): Every OVERRIDE token MUST carry a specific non-ANY scope
            // claim AND every override-accepting endpoint MUST declare non-empty allowed_scopes.
            // Checked BEFORE burning the single-use nonce so mismatched actions are strictly rejected.
            let Some(norm_tok) = normalize_override_scope(payload.scope.as_deref())
                .filter(|s| !s.is_empty() && s != "ANY")
            else {
                return Err(
                    "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) ต้องระบุขอบเขตคำสั่ง (overrideScope) ที่ชัดเจน"
                        .to_string(),
                );
            };
            let Some(accepted) = allowed_scopes.filter(|list| !list.is_empty()) else {
                return Err(
                    "HTTP 403 Forbidden: คำสั่งนี้ไม่รองรับการใช้ Override Token ที่ไม่จำกัดขอบเขต"
                        .to_string(),
                );
            };
            let scope_ok = accepted
                .iter()
                .any(|s| norm_tok.eq_ignore_ascii_case(s));
            if !scope_ok {
                return Err(format!(
                    "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) จำกัดสิทธิ์เฉพาะ '{}' ไม่สามารถใช้กับคำสั่งนี้ได้",
                    norm_tok
                ));
            }
            // Enforce strict single-use (one-time nonce) semantics atomically under the mutex
            // and persist so consumed override tokens stay invalid across restarts.
            let persist_snapshot = {
                let mut revoked_guard = self
                    .revoked_nonces
                    .lock()
                    .map_err(|_| "Internal auth nonce lock error".to_string())?;
                revoked_guard.retain(|_, exp| *exp > now_ms);
                if revoked_guard.contains_key(&payload.nonce) {
                    return Err(
                        "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) ถูกใช้งานไปแล้ว กรุณากด PIN ผู้จัดการใหม่"
                            .to_string(),
                    );
                }
                // R3-M03: Cap active nonce table safely without ever evicting unexpired override nonces
                if revoked_guard.len() >= 2048 {
                    return Err(
                        "HTTP 429 Too Many Requests: ระบบตรวจสอบโทเค็นอนุมัติหนาแน่น กรุณารอสักครู่แล้วลองใหม่"
                            .to_string(),
                    );
                }
                revoked_guard.insert(payload.nonce, payload.exp);
                revoked_guard.clone()
            };
            self.persist_revoked_nonces_to_db(&persist_snapshot);
        }
        Ok(user)
    }

    /// Resolves the authoritative audit actor user ID.
    /// Whenever an authenticated `session_user` is present, ALWAYS enforces `session_user.id`
    /// and ignores any client-supplied actor ID in the JSON body to prevent audit spoofing.
    pub fn authoritative_actor_id(
        &self,
        session_user: Option<&StaffUserDto>,
        client_fallback: Option<&str>,
        default_fallback: &str,
    ) -> String {
        if let Some(u) = session_user {
            return u.id.clone();
        }
        if !self.enforce_api_session_auth {
            if let Some(raw) = client_fallback.map(str::trim).filter(|s| !s.is_empty()) {
                return raw.to_string();
            }
        }
        default_fallback.to_string()
    }

    pub fn resolve_session_user(&self, headers: &HeaderMap) -> Result<Option<StaffUserDto>, String> {
        if let Some(tok) = extract_bearer_token(headers) {
            let user = self.verify_auth_token(&tok, AuthTokenPurpose::Session)?;
            return Ok(Some(user));
        }
        Ok(None)
    }

    pub fn revoke_auth_token_from_headers(&self, headers: &HeaderMap) {
        if let Some(tok) = extract_bearer_token(headers) {
            let secret = self.get_or_create_session_hmac_secret();
            let empty = HashSet::new();
            if let Ok(payload) =
                verify_signed_auth_token(&secret, &tok, AuthTokenPurpose::Session, &empty)
            {
                let now_ms = epoch_millis_now();
                let snapshot = if let Ok(mut g) = self.revoked_nonces.lock() {
                    // R3-M03: Purge ONLY genuinely expired entries; if unexpired entries still hit capacity,
                    // advance `session_revocation_cutoff_ms` to now_ms before compacting so ZERO unexpired
                    // revoked tokens can ever resurrect!
                    g.retain(|_, exp| *exp > now_ms);
                    if g.len() >= 1024 {
                        self.session_revocation_cutoff_ms
                            .fetch_max(now_ms, Ordering::SeqCst);
                        // Keep only entries with exp > now_ms that might be override tokens (short TTL <= 5m)
                        g.retain(|_, exp| *exp <= now_ms + 5 * 60 * 1_000 && *exp > now_ms);
                    }
                    g.insert(payload.nonce, payload.exp);
                    Some(g.clone())
                } else {
                    None
                };
                if let Some(snap) = snapshot {
                    self.persist_revoked_nonces_to_db(&snap);
                }
            }
        }
    }

    pub fn require_role(
        &self,
        session_user: Option<&StaffUserDto>,
        allowed: &[UserRole],
    ) -> Result<(), String> {
        require_role(session_user, allowed, self.enforce_api_session_auth)
    }

    pub fn resolve_manager_override_approver(
        &self,
        headers: &HeaderMap,
        session_user: Option<&StaffUserDto>,
        denied_message: &str,
    ) -> Result<(bool, Option<StaffUserDto>), String> {
        self.resolve_manager_override_approver_for_scopes(headers, session_user, None, denied_message)
    }

    pub fn resolve_manager_override_approver_for_scopes(
        &self,
        headers: &HeaderMap,
        session_user: Option<&StaffUserDto>,
        allowed_scopes: Option<&[&str]>,
        denied_message: &str,
    ) -> Result<(bool, Option<StaffUserDto>), String> {
        if let Some(tok) = headers
            .get("x-rube-override-token")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let approver =
                self.verify_auth_token_with_scopes(tok, AuthTokenPurpose::Override, allowed_scopes)?;
            if !matches!(approver.role, UserRole::Owner | UserRole::Manager) {
                return Err(
                    "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น"
                        .to_string(),
                );
            }
            return Ok((true, Some(approver)));
        }
        if let Some(u) = session_user {
            if matches!(u.role, UserRole::Owner | UserRole::Manager) {
                return Ok((true, Some(u.clone())));
            }
        }
        if !self.enforce_api_session_auth && session_user.is_none() {
            return Ok((false, None));
        }
        Err(denied_message.to_string())
    }

    pub fn resolve_optional_override_approver(
        &self,
        headers: &HeaderMap,
        session_user: Option<&StaffUserDto>,
    ) -> Result<Option<String>, String> {
        self.resolve_optional_override_approver_for_scopes(headers, session_user, None)
    }

    pub fn resolve_optional_override_approver_for_scopes(
        &self,
        headers: &HeaderMap,
        session_user: Option<&StaffUserDto>,
        allowed_scopes: Option<&[&str]>,
    ) -> Result<Option<String>, String> {
        if let Some(tok) = headers
            .get("x-rube-override-token")
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let approver =
                self.verify_auth_token_with_scopes(tok, AuthTokenPurpose::Override, allowed_scopes)?;
            if !matches!(approver.role, UserRole::Owner | UserRole::Manager) {
                return Err(
                    "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น"
                        .to_string(),
                );
            }
            return Ok(Some(approver.id));
        }
        if let Some(u) = session_user {
            if matches!(u.role, UserRole::Owner | UserRole::Manager) {
                return Ok(Some(u.id.clone()));
            }
        }
        Ok(None)
    }

    pub fn sign_staff_draft_image_token(&self, draft_id: &str) -> String {
        let secret = self.get_or_create_session_hmac_secret();
        sign_staff_draft_image_token(&secret, draft_id)
    }

    pub fn verify_staff_draft_image_token(&self, draft_id: &str, sig: &str) -> bool {
        let secret = self.get_or_create_session_hmac_secret();
        verify_staff_draft_image_token(&secret, draft_id, sig)
    }

    pub fn sanitize_terminal_id(raw: Option<&str>) -> Option<String> {
        let clean = raw?.trim();
        if clean.is_empty()
            || clean.len() > 64
            || !clean
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
        {
            return None;
        }
        Some(clean.to_string())
    }

    pub fn resolve_terminal_id(&self, headers: &HeaderMap, explicit: Option<&str>) -> String {
        if let Some(v) = Self::sanitize_terminal_id(explicit) {
            return v;
        }
        let hdr = headers
            .get("x-rube-terminal-id")
            .and_then(|v| v.to_str().ok());
        if let Some(v) = Self::sanitize_terminal_id(hdr) {
            return v;
        }
        self.cluster_coordinator.get_terminal_id()
    }

    pub fn reserved_internal_ports(&self) -> Vec<u16> {
        let mut ports = vec![4173, 4174, 4175, 4443];
        let gp = self.guest_qr.get_runtime_status(None).port;
        if gp > 0 {
            ports.push(gp);
        }
        let sp = self.staff_scanner.get_runtime_status(None).port;
        if sp > 0 {
            ports.push(sp);
        }
        let cp = self.cluster_listener.get_status().bound_port;
        if cp > 0 {
            ports.push(cp);
        }
        if let Ok(sc) = self.engine.get_staff_scanner_config() {
            if sc.port > 0 {
                ports.push(sc.port);
            }
        }
        ports
    }

    pub fn get_printer_config(&self) -> PrinterHardwareConfig {
        get_printer_config(&self.engine)
    }

    pub fn save_printer_config(
        &self,
        cfg: PrinterHardwareConfig,
        actor_user_id: &str,
    ) -> Result<PrinterHardwareConfig, String> {
        let reserved = self.reserved_internal_ports();
        save_printer_config(&self.engine, cfg, &reserved, actor_user_id)
    }

    pub fn get_barcode_label_config(&self) -> BarcodeLabelPrinterConfigDto {
        get_barcode_label_config(&self.engine)
    }

    pub fn save_barcode_label_config(
        &self,
        cfg: &BarcodeLabelPrinterConfigDto,
        actor_user_id: &str,
    ) -> Result<BarcodeLabelPrinterConfigDto, String> {
        let reserved = self.reserved_internal_ports();
        save_barcode_label_config(&self.engine, cfg, &reserved, actor_user_id)
    }

    pub fn validate_printer_tcp_target(&self, host: &str, port: u16) -> Result<std::net::IpAddr, String> {
        let reserved = self.reserved_internal_ports();
        validate_printer_tcp_target(host, port, &reserved)
    }

    pub async fn ensure_seeded_if_appropriate(&self) -> Result<(), String> {
        if self.seeded.load(Ordering::Relaxed) {
            return Ok(());
        }
        if self.ups_monitor.is_write_locked_by_low_battery() {
            return Ok(());
        }
        if self.require_first_run_wizard && !self.ipc.is_system_onboarded()? {
            return Ok(());
        }
        let _guard = self.seed_lock.lock().await;
        if self.seeded.load(Ordering::Relaxed) {
            return Ok(());
        }
        if !self.ipc.is_system_onboarded()? {
            self.engine
                .seed_default_warehouse_and_catalog(&self.default_outlet_id)?;
            self.engine
                .set_protected_store_config("first_run_onboarded", "1", "USR-OWNER-01")?;
        }
        if self.ipc.is_system_onboarded()? {
            let own_tid = self.cluster_coordinator.get_terminal_id();
            if own_tid != "POS-TERM-01" {
                let _ = self.engine.pool().execute_write_immediate(|db| {
                    let outlet: Option<String> = db
                        .query_row("SELECT id FROM outlets ORDER BY rowid ASC LIMIT 1", [], |r| {
                            r.get(0)
                        })
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some(oid) = outlet {
                        db.execute(
                            "INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
                             VALUES (?1, ?2, ?3, 'LEADER', 1)",
                            params![&own_tid, &oid, format!("POS Terminal {own_tid}")],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                    Ok(())
                });
            }
            self.seeded.store(true, Ordering::Relaxed);
        }
        Ok(())
    }

    pub async fn ensure_active_shift_open(
        &self,
        outlet_id: &str,
        terminal_id: &str,
        opener_user_id: Option<&str>,
    ) -> Result<(), String> {
        if self.ups_monitor.is_write_locked_by_low_battery() {
            return Ok(());
        }
        if self.require_first_run_wizard && !self.ipc.is_system_onboarded()? {
            return Ok(());
        }
        self.ensure_seeded_if_appropriate().await?;
        if !self.ipc.is_system_onboarded()? {
            return Ok(());
        }
        let clean_tid = Self::sanitize_terminal_id(Some(terminal_id))
            .unwrap_or_else(|| self.cluster_coordinator.get_terminal_id());
        if self.ipc.get_active_shift(outlet_id, &clean_tid)?.is_some() {
            return Ok(());
        }
        let _guard = self.shift_open_lock.lock().await;
        if self.ipc.get_active_shift(outlet_id, &clean_tid)?.is_some() {
            return Ok(());
        }

        let users = self.ipc.list_staff_users()?;
        let opener_id = opener_user_id
            .filter(|id| users.iter().any(|u| u.id == *id))
            .map(str::to_string)
            .or_else(|| {
                users
                    .iter()
                    .find(|u| u.id == "USR-CASHIER-01")
                    .map(|u| u.id.clone())
            })
            .or_else(|| users.first().map(|u| u.id.clone()))
            .unwrap_or_else(|| "USR-OWNER-01".to_string());

        let fiscal = self.ipc.get_fiscal_config()?;
        let default_opening = get_default_opening_cash_satang_for_country(fiscal.country_code);
        for _ in 0..8 {
            let seq = self.shift_seq.fetch_add(1, Ordering::Relaxed);
            let shift_number = format!("SHF-LIVE-{seq:03}");
            match self.ipc.open_pos_shift(OpenPosShiftInput {
                outlet_id: outlet_id.to_string(),
                terminal_id: clean_tid.clone(),
                shift_number,
                opened_by_user_id: opener_id.clone(),
                opening_cash_satang: default_opening,
                notes: None,
            }) {
                Ok(_) => return Ok(()),
                Err(e) if e.contains("already OPEN") => return Ok(()),
                Err(e) if e.contains("UNIQUE constraint") && e.contains("shift_number") => continue,
                Err(e) => return Err(e),
            }
        }
        Ok(())
    }

    pub fn check_slip_duplicate_in_db(&self, hash_hex: &str) -> bool {
        let found = self
            .engine
            .pool()
            .execute_read(|db| {
                let p1: Option<i64> = db
                    .query_row(
                        "SELECT 1
                         FROM payment_transactions pt
                         JOIN sales_orders so ON so.id = pt.sales_order_id
                         WHERE pt.slip_trans_ref_hash = ?1 AND so.status = 'COMPLETED'
                         LIMIT 1",
                        params![hash_hex],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if p1.is_some() {
                    return Ok(true);
                }
                let p2: Option<i64> = db
                    .query_row(
                        "SELECT 1
                         FROM ar_payment_legs apl
                         JOIN ar_payments ap ON ap.id = apl.ar_payment_id
                         WHERE apl.slip_trans_ref_hash = ?1
                           AND ap.entry_kind = 'ORIGINAL'
                           AND NOT EXISTS (
                             SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id
                           )
                         LIMIT 1",
                        params![hash_hex],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                Ok(p2.is_some())
            })
            .unwrap_or(false);
        if found {
            if let Ok(mut set) = self.used_slip_hashes.lock() {
                set.insert(hash_hex.to_string());
            }
        }
        found
    }

    pub fn evict_slip_hashes(&self, hashes: &[String]) {
        if hashes.is_empty() {
            return;
        }
        if let Ok(mut set) = self.used_slip_hashes.lock() {
            for h in hashes {
                set.remove(h);
            }
        }
    }

    pub fn compute_cart_totals(
        &self,
        lines: &[CartLineCalculationInput],
        discount_satang: i64,
        tax_mode: TaxMode,
        apply_cash_rounding: bool,
        enforce_catalog_pricing: bool,
        outlet_id: &str,
        construction_meta: Option<&CheckoutConstructionMetaInput>,
    ) -> Result<ComputedCartTotals, String> {
        assert_non_negative_i64(discount_satang, "discountSatang").map_err(|e| e.to_string())?;
        let fiscal = self.ipc.get_fiscal_config()?;
        let active_profile = self.ipc.get_verified_business_profile_mode()?;
        let is_construction = active_profile == BusinessProfile::Construction;
        let mods_map: HashMap<String, _> = self
            .ipc
            .list_modifiers()?
            .into_iter()
            .map(|m| (m.id.clone(), m))
            .collect();
        let c_meta = if is_construction {
            construction_meta
        } else {
            None
        };
        let has_construction = is_construction
            && (c_meta.is_some()
                || lines.iter().any(|l| {
                    l.uom_pack_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                        || l.sold_qty_milli.is_some()
                        || l.sold_unit_price_satang.is_some()
                        || l.cutting_fee_satang.unwrap_or(0) > 0
                }));

        let catalog_by_id: Option<HashMap<String, _>> =
            if enforce_catalog_pricing || has_construction {
                Some(
                    self.ipc
                        .get_inventory_catalog(outlet_id)?
                        .into_iter()
                        .map(|v| (v.id.clone(), v))
                        .collect(),
                )
            } else {
                None
            };

        let mut effective_price_tier = c_meta
            .and_then(|m| m.requested_price_tier)
            .unwrap_or(CustomerPriceTier::Retail);
        if c_meta.and_then(|m| m.requested_price_tier).is_none() {
            if let Some(cid) = c_meta
                .and_then(|m| m.customer_id.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                if let Ok(customers) = self.ipc.list_customers(None, true) {
                    if let Some(cust) = customers.into_iter().find(|c| c.id == cid) {
                        effective_price_tier = cust.price_tier;
                    }
                }
            }
        }

        let default_unit = match fiscal.receipt_locale {
            LocaleCode::En => "pcs",
            LocaleCode::Lo => "ອັນ",
            LocaleCode::Th => "ชิ้น",
        };

        let mut subtotal_satang: i64 = 0;
        let mut formatted_lines: Vec<serde_json::Value> = Vec::with_capacity(lines.len());

        for line in lines {
            let catalog_item = catalog_by_id
                .as_ref()
                .and_then(|m| m.get(&line.variant_id));
            let validated_override = match line.override_line_total_satang {
                Some(v) => Some(
                    assert_non_negative_i64(v, "lines[].overrideLineTotalSatang")
                        .map_err(|e| e.to_string())?,
                ),
                None => None,
            };
            let effective_override =
                if enforce_catalog_pricing && catalog_item.map(|c| !c.is_weighted_scale).unwrap_or(false) {
                    None
                } else {
                    validated_override
                };

            let mods: Vec<_> = line
                .selected_modifier_ids
                .as_deref()
                .unwrap_or(&[])
                .iter()
                .filter_map(|id| mods_map.get(id))
                .collect();
            let single_unit_mod_satang: i64 = mods.iter().map(|m| m.price_delta_satang).sum();
            let mods_joined: String = mods
                .iter()
                .map(|m| m.name.as_str())
                .collect::<Vec<_>>()
                .join(", ");

            let line_has_construction = has_construction
                && (line.uom_pack_id.as_deref().map(|s| !s.is_empty()).unwrap_or(false)
                    || line.sold_qty_milli.is_some()
                    || line.sold_unit_price_satang.is_some()
                    || line.cutting_fee_satang.unwrap_or(0) > 0
                    || effective_price_tier != CustomerPriceTier::Retail);

            if line_has_construction {
                if let Some(cat) = catalog_item {
                    let sold_qty_milli = assert_positive_i64(
                        line.sold_qty_milli.unwrap_or(line.quantity_milli),
                        "lines[].soldQtyMilli",
                    )
                    .map_err(|e| e.to_string())?;
                    let resolved = self
                        .engine
                        .resolve_authoritative_construction_line(
                            outlet_id,
                            &cat.id,
                            &cat.unit_name,
                            cat.price_satang,
                            line.uom_pack_id.as_deref(),
                            sold_qty_milli,
                            effective_price_tier,
                        )?;
                    let req_sold_unit = match line.sold_unit_price_satang {
                        Some(p) => assert_non_negative_i64(p, "lines[].soldUnitPriceSatang")
                            .map_err(|e| e.to_string())?,
                        None => {
                            if line.uom_pack_id.is_some()
                                || effective_price_tier != CustomerPriceTier::Retail
                                || resolved.authoritative_sold_unit_price_satang != cat.price_satang
                            {
                                resolved.authoritative_sold_unit_price_satang
                            } else {
                                assert_non_negative_i64(
                                    line.unit_price_satang,
                                    "lines[].unitPriceSatang",
                                )
                                .map_err(|e| e.to_string())?
                            }
                        }
                    };
                    let eff_sold_unit = if enforce_catalog_pricing {
                        resolved.authoritative_sold_unit_price_satang
                    } else {
                        req_sold_unit
                    };
                    let cutting_fee = assert_non_negative_i64(
                        line.cutting_fee_satang.unwrap_or(0),
                        "lines[].cuttingFeeSatang",
                    )
                    .map_err(|e| e.to_string())?;
                    let base_merch = round_div_i128(
                        (sold_qty_milli as i128) * (eff_sold_unit as i128),
                        SCALE_MILLI as i128,
                    )
                    .map_err(|e| e.to_string())? as i64;
                    let mods_total = round_div_i128(
                        (resolved.base_qty_milli as i128) * (single_unit_mod_satang as i128),
                        SCALE_MILLI as i128,
                    )
                    .map_err(|e| e.to_string())? as i64;
                    let line_total =
                        (effective_override.unwrap_or(base_merch) + cutting_fee + mods_total).max(0);
                    subtotal_satang += line_total;
                    let unit_disp = if resolved.sold_uom_name.is_empty() {
                        default_unit
                    } else {
                        resolved.sold_uom_name.as_str()
                    };
                    let mut entry = serde_json::json!({
                        "itemName": line.item_name.as_deref().unwrap_or(&cat.item_name),
                        "quantityFormatted": format_milli_units_to_qty_string(sold_qty_milli, unit_disp),
                        "lineTotalFormatted": format_money(line_total, fiscal.currency_code),
                    });
                    if !mods_joined.is_empty() {
                        entry["modifiersText"] = serde_json::Value::String(mods_joined);
                    }
                    formatted_lines.push(entry);
                    continue;
                }
            }

            let qty_milli = assert_positive_i64(line.quantity_milli, "lines[].quantityMilli")
                .map_err(|e| e.to_string())?;
            let req_unit_price =
                assert_non_negative_i64(line.unit_price_satang, "lines[].unitPriceSatang")
                    .map_err(|e| e.to_string())?;
            let eff_unit_price = if enforce_catalog_pricing {
                catalog_item.map(|c| c.price_satang).unwrap_or(req_unit_price)
            } else {
                req_unit_price
            };
            let cutting_fee = assert_non_negative_i64(
                line.cutting_fee_satang.unwrap_or(0),
                "lines[].cuttingFeeSatang",
            )
            .map_err(|e| e.to_string())?;
            let base_line = round_div_i128(
                (qty_milli as i128) * (eff_unit_price as i128),
                SCALE_MILLI as i128,
            )
            .map_err(|e| e.to_string())? as i64;
            let mods_total = round_div_i128(
                (qty_milli as i128) * (single_unit_mod_satang as i128),
                SCALE_MILLI as i128,
            )
            .map_err(|e| e.to_string())? as i64;
            let line_total =
                (effective_override.unwrap_or(base_line) + cutting_fee + mods_total).max(0);
            subtotal_satang += line_total;
            let unit_disp = line
                .unit_name
                .as_deref()
                .or_else(|| catalog_item.map(|c| c.unit_name.as_str()))
                .unwrap_or(default_unit);
            let mut entry = serde_json::json!({
                "itemName": line.item_name.as_deref().or_else(|| catalog_item.map(|c| c.item_name.as_str())).unwrap_or(&line.variant_id),
                "quantityFormatted": format_milli_units_to_qty_string(qty_milli, unit_disp),
                "lineTotalFormatted": format_money(line_total, fiscal.currency_code),
            });
            if !mods_joined.is_empty() {
                entry["modifiersText"] = serde_json::Value::String(mods_joined);
            }
            formatted_lines.push(entry);
        }

        let delivery_fee_satang = assert_non_negative_i64(
            c_meta.and_then(|m| m.delivery_fee_satang).unwrap_or(0),
            "constructionMeta.deliveryFeeSatang",
        )
        .map_err(|e| e.to_string())?;
        let delivery_fee_taxable = c_meta.and_then(|m| m.delivery_fee_taxable).unwrap_or(false);

        let (fin_sub, fin_disc, fin_round, fin_tax, fin_net, fin_total) = if delivery_fee_satang > 0
        {
            let c_fin = compute_construction_financial_totals(&ConstructionFinancialTotalsInput {
                merchandise_and_cut_subtotal_satang: subtotal_satang,
                discount_satang,
                delivery_fee_satang,
                delivery_fee_taxable,
                vat_rate_bps: fiscal.vat_rate_bps,
                tax_mode,
                currency_code: fiscal.currency_code,
                apply_cash_rounding,
                cash_rounding_step_major: fiscal.cash_rounding_step_major,
            })
            .map_err(|e| e.to_string())?;
            (
                c_fin.subtotal_satang,
                c_fin.effective_discount_satang,
                c_fin.cash_rounding_discount_satang,
                c_fin.tax_satang,
                c_fin.net_before_tax_satang,
                c_fin.total_satang,
            )
        } else {
            let fin = compute_order_financial_totals(&OrderFinancialComputationInput {
                subtotal_satang,
                discount_satang,
                vat_rate_bps: fiscal.vat_rate_bps,
                tax_mode,
                currency_code: fiscal.currency_code,
                apply_cash_rounding,
                cash_rounding_step_major: fiscal.cash_rounding_step_major,
            });
            (
                fin.subtotal_satang,
                fin.effective_discount_satang,
                fin.cash_rounding_discount_satang,
                fin.tax_satang,
                fin.net_before_tax_satang,
                fin.total_satang,
            )
        };

        let terms_mode = c_meta
            .and_then(|m| m.payment_terms_mode)
            .unwrap_or(ConstructionPaymentTermsMode::Immediate);
        let payable_now_satang = match terms_mode {
            ConstructionPaymentTermsMode::CreditAr | ConstructionPaymentTermsMode::Deposit => {
                let imm = assert_non_negative_i64(
                    c_meta.and_then(|m| m.immediate_paid_satang).unwrap_or(0),
                    "constructionMeta.immediatePaidSatang",
                )
                .map_err(|e| e.to_string())?;
                fin_total.min(imm)
            }
            ConstructionPaymentTermsMode::Immediate => fin_total,
        };

        Ok(ComputedCartTotals {
            subtotal_satang: fin_sub,
            discount_satang: fin_disc,
            cash_rounding_discount_satang: fin_round,
            tax_satang: fin_tax,
            net_before_tax_satang: fin_net,
            total_satang: fin_total,
            payable_now_satang,
            formatted_lines,
            fiscal,
        })
    }
}
