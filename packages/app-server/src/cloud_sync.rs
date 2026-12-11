//! Opt-In Outbound-Only Cloud Companion Sync Worker & Event Hooks (`cloud_sync.rs`).
//!
//! Air-Gapped Safety Guarantees:
//! - When `cloudSync.enabled == false` or unpaired, ZERO timers fire and ZERO outbound HTTP calls occur.
//! - Pauses automatically whenever UPS reports `LowPowerReadOnlyLock`.
//! - Pairing `poll_secret` lives in RAM only (never persisted to disk or returned to browser).

use crate::network_util::percent_encode_uri_component;
use rube_cluster_gateway::LocalIpcBridge;
use rube_core_engine::repositories::cloud_outbox::{
    EnqueueCloudEventInput, SaveCloudPairedTerminalInput,
};
use rube_core_engine::repositories::types::ShiftZReportDto;
use rube_core_engine::repositories::{epoch_millis_now, epoch_millis_to_iso};
use rube_core_engine::CoreEngine;
use rube_hal_drivers::ups::UpsProtectionState;
use rube_shared_contracts::cloud_companion::{
    CloudCompanionStatusDto, CloudDailySummarySnapshotPayloadDto, CloudLowStockItemDto,
    CloudLowStockPayloadDto, CloudOutboxEventType, CloudPairingPollResponseDto,
    CloudPairingPollStatus, CloudPairingStartResponseDto, CloudPaymentBreakdownEntryDto,
    CloudShiftClosedPayloadDto, CloudTestAlertPayloadDto, CloudUpsPowerAlertPayloadDto,
    CloudVoidOrderPayloadDto,
};
use rube_shared_contracts::currency::CountryCode;
use rube_shared_contracts::hal_events::UpsPowerStateEvent;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlushOutboxResultDto {
    pub attempted: usize,
    pub delivered: usize,
    pub failed: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skipped_reason: Option<String>,
}

#[derive(Debug, Clone)]
struct ActivePairingSession {
    code6: String,
    poll_secret: String,
    expires_at_ms: i64,
}

fn is_trusted_cloud_domain(host: &str, extra_allowed_hosts: &[String]) -> bool {
    if host.ends_with(".cloudfunctions.net")
        || host.ends_with(".run.app")
        || host.ends_with(".web.app")
        || host.ends_with(".firebaseapp.com")
        || host == "rubepos.com"
        || host.ends_with(".rubepos.com")
        || host == "rube-pos.app"
        || host.ends_with(".rube-pos.app")
    {
        return true;
    }
    extra_allowed_hosts
        .iter()
        .any(|h| !h.trim().is_empty() && host.eq_ignore_ascii_case(h.trim()))
}

fn extract_extra_allowed_cloud_hosts(
    web_portal_base_url: &str,
    allowed_download_hosts: &[String],
) -> Vec<String> {
    let mut hosts: Vec<String> = allowed_download_hosts
        .iter()
        .map(|h| h.trim().to_ascii_lowercase())
        .filter(|h| !h.is_empty() && h.parse::<std::net::IpAddr>().is_err())
        .collect();
    if let Ok(parsed) = reqwest::Url::parse(web_portal_base_url.trim()) {
        if parsed.scheme() == "https" {
            if let Some(h) = parsed.host_str() {
                let lower = h.trim().to_ascii_lowercase();
                if !lower.is_empty()
                    && lower.parse::<std::net::IpAddr>().is_err()
                    && lower != "localhost"
                    && !lower.ends_with(".localhost")
                    && !lower.ends_with(".local")
                    && !lower.ends_with(".internal")
                {
                    hosts.push(lower);
                }
            }
        }
    }
    hosts
}

/// R3-H06: Validates Cloud Companion API base URL against SSRF, credential smuggling,
/// private/loopback/link-local IP targets, and unapproved third-party hosts.
pub fn is_allowed_cloud_api_url(raw_url: &str, allow_local_loopback: bool) -> Result<(), String> {
    is_allowed_cloud_api_url_with_extra_hosts(raw_url, allow_local_loopback, &[])
}

pub fn is_allowed_cloud_api_url_with_extra_hosts(
    raw_url: &str,
    allow_local_loopback: bool,
    extra_allowed_hosts: &[String],
) -> Result<(), String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|_| "Invalid Cloud API URL format".to_string())?;
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("Cloud API URL must not contain embedded credentials".to_string());
    }
    let raw_host = parsed.host_str().unwrap_or("").trim();
    if raw_host.is_empty() {
        return Err("Cloud API URL is missing host".to_string());
    }
    let bare_host = raw_host
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(raw_host)
        .to_ascii_lowercase();
    let is_loopback =
        bare_host == "127.0.0.1" || bare_host == "localhost" || bare_host == "::1";
    if allow_local_loopback && is_loopback && matches!(parsed.scheme(), "http" | "https") {
        return Ok(());
    }
    if parsed.scheme() != "https" {
        return Err("Cloud API URL must use HTTPS".to_string());
    }
    if bare_host.parse::<std::net::IpAddr>().is_ok() {
        return Err(format!(
            "Cloud API URL host '{raw_host}' must be a trusted HTTPS domain (raw IP addresses are blocked)"
        ));
    }
    if bare_host == "localhost"
        || bare_host.ends_with(".localhost")
        || bare_host.ends_with(".local")
        || bare_host.ends_with(".internal")
        || bare_host.ends_with(".lan")
        || !bare_host.contains('.')
    {
        return Err(format!(
            "Cloud API URL host '{raw_host}' points to a local/private network (SSRF blocked)"
        ));
    }
    if !is_trusted_cloud_domain(&bare_host, extra_allowed_hosts) {
        return Err(format!(
            "Cloud API URL host '{raw_host}' is not in the trusted Cloud Companion domain allowlist"
        ));
    }
    Ok(())
}

pub struct CloudSyncWorker {
    engine: Arc<CoreEngine>,
    http_client: reqwest::Client,
    current_app_version: String,
    allow_local_loopback: bool,
    is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    active_pairing: Mutex<Option<ActivePairingSession>>,
    flush_in_flight: AtomicBool,
    worker_cancel: Mutex<Option<CancellationToken>>,
    worker_running: AtomicBool,
}

impl CloudSyncWorker {
    pub fn new(
        engine: Arc<CoreEngine>,
        current_app_version: String,
        allow_local_loopback: bool,
        is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(12))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            engine,
            http_client,
            current_app_version,
            allow_local_loopback,
            is_ups_low_battery,
            active_pairing: Mutex::new(None),
            flush_in_flight: AtomicBool::new(false),
            worker_cancel: Mutex::new(None),
            worker_running: AtomicBool::new(false),
        }
    }

    pub fn current_app_version(&self) -> &str {
        &self.current_app_version
    }

    pub fn get_status(&self) -> Result<CloudCompanionStatusDto, String> {
        let config = self.engine.get_cloud_config()?;
        let has_terminal_token = self.engine.has_cloud_terminal_token()?;
        let stats = self.engine.get_cloud_outbox_stats()?;
        Ok(CloudCompanionStatusDto {
            config,
            has_terminal_token,
            pending_outbox_count: stats.pending,
            delivered_outbox_count: stats.delivered,
            failed_outbox_count: stats.failed,
            worker_running: self.worker_running.load(Ordering::Relaxed),
            paused_by_ups_low_battery: (self.is_ups_low_battery)(),
            current_app_version: self.current_app_version.clone(),
        })
    }

    pub fn stop(&self) {
        if let Ok(mut guard) = self.worker_cancel.lock() {
            if let Some(tok) = guard.take() {
                tok.cancel();
            }
        }
        self.worker_running.store(false, Ordering::Relaxed);
    }

    pub fn sync_timer_with_config(self: &Arc<Self>) {
        self.stop();
        let Ok(cfg) = self.engine.get_cloud_config() else {
            return;
        };
        let has_tok = self.engine.has_cloud_terminal_token().unwrap_or(false);
        if !cfg.enabled || !has_tok || cfg.linked_store_id.trim().is_empty() {
            return;
        }
        let interval_secs = cfg.sync_interval_seconds.clamp(10, 3_600) as u64;
        let cancel = CancellationToken::new();
        if let Ok(mut guard) = self.worker_cancel.lock() {
            *guard = Some(cancel.clone());
        }
        self.worker_running.store(true, Ordering::Relaxed);

        let worker = Arc::clone(self);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let mut ticker = tokio::time::interval(Duration::from_secs(interval_secs));
                ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
                // First tick completes immediately; consume it so we don't fire synchronously during boot.
                ticker.tick().await;
                loop {
                    tokio::select! {
                        _ = cancel.cancelled() => break,
                        _ = ticker.tick() => {
                            let _ = worker.flush_pending_once().await;
                        }
                    }
                }
                worker.worker_running.store(false, Ordering::Relaxed);
            });
        }
    }

    pub async fn flush_pending_once(&self) -> Result<FlushOutboxResultDto, String> {
        let cfg = self.engine.get_cloud_config()?;
        if !cfg.enabled {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("CLOUD_SYNC_DISABLED".to_string()),
            });
        }
        if (self.is_ups_low_battery)() {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("UPS_LOW_BATTERY_LOCK".to_string()),
            });
        }
        let Some(token) = self.engine.get_unsealed_cloud_terminal_token()? else {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("NOT_PAIRED".to_string()),
            });
        };
        if cfg.linked_store_id.trim().is_empty() || cfg.linked_terminal_id.trim().is_empty() {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("NOT_PAIRED".to_string()),
            });
        }
        let extra_hosts =
            extract_extra_allowed_cloud_hosts(&cfg.web_portal_base_url, &cfg.allowed_download_hosts);
        if let Err(err) = is_allowed_cloud_api_url_with_extra_hosts(
            &cfg.api_base_url,
            self.allow_local_loopback,
            &extra_hosts,
        ) {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some(err),
            });
        }

        if self
            .flush_in_flight
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("FLUSH_ALREADY_IN_FLIGHT".to_string()),
            });
        }

        let res = self.flush_pending_inner(&cfg.api_base_url, &cfg.linked_store_id, &cfg.linked_terminal_id, &token).await;
        self.flush_in_flight.store(false, Ordering::SeqCst);
        res
    }

    async fn flush_pending_inner(
        &self,
        api_base_url: &str,
        store_id: &str,
        terminal_id: &str,
        token: &str,
    ) -> Result<FlushOutboxResultDto, String> {
        let now_iso = epoch_millis_to_iso(epoch_millis_now());
        let batch = self.engine.list_cloud_pending_batch(25, Some(&now_iso))?;
        if batch.is_empty() {
            return Ok(FlushOutboxResultDto {
                attempted: 0,
                delivered: 0,
                failed: 0,
                skipped_reason: Some("QUEUE_EMPTY".to_string()),
            });
        }

        let ids: Vec<String> = batch.iter().map(|b| b.id.clone()).collect();
        let events_json: Vec<serde_json::Value> = batch
            .iter()
            .map(|r| {
                let parsed_payload: serde_json::Value = serde_json::from_str(&r.payload_json)
                    .unwrap_or_else(|_| serde_json::json!({}));
                serde_json::json!({
                    "idempotencyKey": r.idempotency_key,
                    "eventType": r.event_type,
                    "outletId": r.outlet_id,
                    "createdAtIso": r.created_at_iso,
                    "payload": parsed_payload,
                })
            })
            .collect();

        let endpoint = format!("{}/ingestPosOutboxBatch", api_base_url.trim_end_matches('/'));
        let resp = self
            .http_client
            .post(&endpoint)
            .header("Authorization", format!("Bearer {token}"))
            .json(&serde_json::json!({
                "storeId": store_id,
                "terminalId": terminal_id,
                "appVersion": self.current_app_version,
                "events": events_json,
            }))
            .send()
            .await;

        let now_ms = epoch_millis_now();
        let finish_iso = epoch_millis_to_iso(now_ms);

        match resp {
            Ok(r) if r.status().is_success() => {
                self.engine.mark_cloud_delivered(&ids, Some(&finish_iso))?;
                let _ = self.engine.record_cloud_sync_metadata(
                    Some(Some(&finish_iso)),
                    Some(None),
                    None,
                );
                Ok(FlushOutboxResultDto {
                    attempted: batch.len(),
                    delivered: batch.len(),
                    failed: 0,
                    skipped_reason: None,
                })
            }
            Ok(r) => {
                let code = r.status().as_u16();
                let err_msg = format!("Cloud ingest returned HTTP {code}");
                let _ = self.engine.mark_cloud_batch_failed_with_backoff(
                    &ids,
                    &err_msg,
                    Some(now_ms),
                    false,
                );
                let _ = self
                    .engine
                    .record_cloud_sync_metadata(None, Some(Some(&err_msg)), None);
                Ok(FlushOutboxResultDto {
                    attempted: batch.len(),
                    delivered: 0,
                    failed: batch.len(),
                    skipped_reason: None,
                })
            }
            Err(e) => {
                let err_msg = format!("Cloud network error: {e}");
                let _ = self.engine.mark_cloud_batch_failed_with_backoff(
                    &ids,
                    &err_msg,
                    Some(now_ms),
                    false,
                );
                let _ = self
                    .engine
                    .record_cloud_sync_metadata(None, Some(Some(&err_msg)), None);
                Ok(FlushOutboxResultDto {
                    attempted: batch.len(),
                    delivered: 0,
                    failed: batch.len(),
                    skipped_reason: None,
                })
            }
        }
    }

    pub async fn start_qr_pairing(
        &self,
        store_name: &str,
        terminal_name: &str,
        country_code: &str,
        currency_code: &str,
        business_profile: &str,
    ) -> Result<CloudPairingStartResponseDto, String> {
        let cfg = self.engine.get_cloud_config()?;
        let extra_hosts =
            extract_extra_allowed_cloud_hosts(&cfg.web_portal_base_url, &cfg.allowed_download_hosts);
        is_allowed_cloud_api_url_with_extra_hosts(
            &cfg.api_base_url,
            self.allow_local_loopback,
            &extra_hosts,
        )
            .map_err(|e| format!("HTTP 400 Bad Request: {e}"))?;

        let endpoint = format!(
            "{}/createPairingSession",
            cfg.api_base_url.trim_end_matches('/')
        );
        let resp = self
            .http_client
            .post(&endpoint)
            .json(&serde_json::json!({
                "storeName": store_name,
                "terminalName": terminal_name,
                "countryCode": country_code,
                "currencyCode": currency_code,
                "businessProfile": business_profile,
                "appVersion": self.current_app_version,
            }))
            .send()
            .await
            .map_err(|e| format!("HTTP 502 Bad Gateway: Cloud pairing unreachable ({e})"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "HTTP 502 Bad Gateway: Cloud createPairingSession failed ({})",
                resp.status().as_u16()
            ));
        }

        let body: serde_json::Value = resp
            .json()
            .await
            .map_err(|_| "HTTP 502 Bad Gateway: Invalid pairing JSON response".to_string())?;
        let code6 = body
            .get("code6")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let poll_secret = body
            .get("pollSecret")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string();
        let expires_at_iso = body
            .get("expiresAtIso")
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| epoch_millis_to_iso(epoch_millis_now() + 5 * 60 * 1_000));
        let poll_interval_ms = body
            .get("pollIntervalMs")
            .and_then(|v| v.as_u64())
            .unwrap_or(2_500);

        if code6.len() < 4 || poll_secret.len() < 8 {
            return Err(
                "HTTP 502 Bad Gateway: Incomplete pairing response from Cloud API".to_string(),
            );
        }

        let qr_payload_url = body
            .get("qrPayloadUrl")
            .and_then(|v| v.as_str())
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| {
                format!(
                    "{}/pair?code={}",
                    cfg.web_portal_base_url.trim_end_matches('/'),
                    percent_encode_uri_component(&code6)
                )
            });

        if let Ok(mut g) = self.active_pairing.lock() {
            *g = Some(ActivePairingSession {
                code6: code6.clone(),
                poll_secret,
                expires_at_ms: epoch_millis_now() + 10 * 60 * 1_000,
            });
        }

        Ok(CloudPairingStartResponseDto {
            code6,
            qr_payload_url,
            expires_at_iso,
            poll_interval_ms,
        })
    }

    pub async fn poll_qr_pairing(
        self: &Arc<Self>,
        actor_user_id: Option<&str>,
    ) -> Result<CloudPairingPollResponseDto, String> {
        let session = self.active_pairing.lock().ok().and_then(|g| g.clone());
        let Some(sess) = session else {
            return Ok(CloudPairingPollResponseDto {
                status: CloudPairingPollStatus::Expired,
                linked_store_id: None,
                linked_terminal_id: None,
                linked_owner_label: None,
            });
        };
        if epoch_millis_now() > sess.expires_at_ms {
            if let Ok(mut g) = self.active_pairing.lock() {
                *g = None;
            }
            return Ok(CloudPairingPollResponseDto {
                status: CloudPairingPollStatus::Expired,
                linked_store_id: None,
                linked_terminal_id: None,
                linked_owner_label: None,
            });
        }

        let cfg = self.engine.get_cloud_config()?;
        let extra_hosts =
            extract_extra_allowed_cloud_hosts(&cfg.web_portal_base_url, &cfg.allowed_download_hosts);
        is_allowed_cloud_api_url_with_extra_hosts(
            &cfg.api_base_url,
            self.allow_local_loopback,
            &extra_hosts,
        )
            .map_err(|e| format!("HTTP 400 Bad Request: {e}"))?;

        let endpoint = format!(
            "{}/pollPairingSession",
            cfg.api_base_url.trim_end_matches('/')
        );
        let resp = self
            .http_client
            .post(&endpoint)
            .json(&serde_json::json!({
                "code6": sess.code6,
                "pollSecret": sess.poll_secret,
            }))
            .send()
            .await
            .map_err(|e| format!("HTTP 502 Bad Gateway: Cloud poll unreachable ({e})"))?;

        if !resp.status().is_success() {
            return Err(format!(
                "HTTP 502 Bad Gateway: Cloud pollPairingSession failed ({})",
                resp.status().as_u16()
            ));
        }

        let data: serde_json::Value = resp
            .json()
            .await
            .map_err(|_| "HTTP 502 Bad Gateway: Invalid poll JSON response".to_string())?;
        let status_str = data
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("PENDING");

        if status_str == "EXPIRED" {
            if let Ok(mut g) = self.active_pairing.lock() {
                *g = None;
            }
            return Ok(CloudPairingPollResponseDto {
                status: CloudPairingPollStatus::Expired,
                linked_store_id: None,
                linked_terminal_id: None,
                linked_owner_label: None,
            });
        }

        if status_str == "CLAIMED" {
            let store_id = data
                .get("storeId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let terminal_id = data
                .get("terminalId")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            let owner_label = data
                .get("ownerLabel")
                .and_then(|v| v.as_str())
                .unwrap_or("Owner")
                .trim()
                .to_string();
            let terminal_device_token = data
                .get("terminalDeviceToken")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_string();

            if store_id.is_empty() || terminal_id.is_empty() || terminal_device_token.len() < 16 {
                return Err(
                    "HTTP 502 Bad Gateway: Incomplete CLAIMED pairing payload from Cloud API"
                        .to_string(),
                );
            }

            self.engine
                .save_cloud_paired_terminal(SaveCloudPairedTerminalInput {
                    linked_store_id: store_id.clone(),
                    linked_terminal_id: terminal_id.clone(),
                    linked_owner_label: owner_label.clone(),
                    terminal_device_token,
                    enable_cloud_sync: Some(true),
                    actor_user_id: actor_user_id.map(str::to_string),
                })?;

            if let Ok(mut g) = self.active_pairing.lock() {
                *g = None;
            }
            self.sync_timer_with_config();

            return Ok(CloudPairingPollResponseDto {
                status: CloudPairingPollStatus::Claimed,
                linked_store_id: Some(store_id),
                linked_terminal_id: Some(terminal_id),
                linked_owner_label: Some(owner_label),
            });
        }

        Ok(CloudPairingPollResponseDto {
            status: CloudPairingPollStatus::Pending,
            linked_store_id: None,
            linked_terminal_id: None,
            linked_owner_label: None,
        })
    }

    pub async fn disconnect_and_revoke(
        &self,
        actor_user_id: Option<&str>,
    ) -> Result<CloudCompanionStatusDto, String> {
        let cfg = self.engine.get_cloud_config()?;
        let token = self.engine.get_unsealed_cloud_terminal_token().ok().flatten();

        if let Some(tok) = token {
            let extra_hosts = extract_extra_allowed_cloud_hosts(
                &cfg.web_portal_base_url,
                &cfg.allowed_download_hosts,
            );
            if !cfg.api_base_url.trim().is_empty()
                && is_allowed_cloud_api_url_with_extra_hosts(
                    &cfg.api_base_url,
                    self.allow_local_loopback,
                    &extra_hosts,
                )
                .is_ok()
            {
                let endpoint = format!("{}/revokeTerminal", cfg.api_base_url.trim_end_matches('/'));
                let _ = self
                    .http_client
                    .post(&endpoint)
                    .timeout(Duration::from_secs(5))
                    .header("Authorization", format!("Bearer {}", tok.as_str()))
                    .json(&serde_json::json!({
                        "storeId": cfg.linked_store_id,
                        "terminalId": cfg.linked_terminal_id,
                    }))
                    .send()
                    .await;
            }
        }

        if let Ok(mut g) = self.active_pairing.lock() {
            *g = None;
        }
        self.engine
            .clear_cloud_paired_terminal(true, actor_user_id)?;
        self.stop();
        self.get_status()
    }
}

// ---------------------------------------------------------------------------
// Non-Blocking Cloud Event Hook Publisher
// ---------------------------------------------------------------------------

pub struct CloudEventPublisher {
    engine: Arc<CoreEngine>,
    ipc: Arc<LocalIpcBridge>,
    worker: Arc<CloudSyncWorker>,
    terminal_id: String,
    daily_summary_throttle_ms: i64,
    low_stock_throttle_ms: i64,
    last_daily_summary_ms: Mutex<i64>,
    last_low_stock_by_variant: Mutex<HashMap<String, i64>>,
}

impl CloudEventPublisher {
    pub fn new(
        engine: Arc<CoreEngine>,
        ipc: Arc<LocalIpcBridge>,
        worker: Arc<CloudSyncWorker>,
        terminal_id: String,
    ) -> Self {
        Self {
            engine,
            ipc,
            worker,
            terminal_id,
            daily_summary_throttle_ms: 5 * 60 * 1_000,
            low_stock_throttle_ms: 6 * 60 * 60 * 1_000,
            last_daily_summary_ms: Mutex::new(0),
            last_low_stock_by_variant: Mutex::new(HashMap::new()),
        }
    }

    fn trigger_background_flush(&self) {
        let worker = Arc::clone(&self.worker);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            handle.spawn(async move {
                let _ = worker.flush_pending_once().await;
            });
        }
    }

    pub fn on_order_completed(&self, outlet_id: &str) {
        let Ok(cfg) = self.engine.get_cloud_config() else {
            return;
        };
        if !cfg.enabled {
            return;
        }
        let now_ms = epoch_millis_now();
        let mut enqueued_any = false;

        let should_enqueue_summary = self
            .last_daily_summary_ms
            .lock()
            .map(|last| *last == 0 || now_ms.saturating_sub(*last) >= self.daily_summary_throttle_ms)
            .unwrap_or(false);

        if should_enqueue_summary
            && self
                .enqueue_daily_summary_snapshot(outlet_id, now_ms, false)
                .is_ok()
        {
            if let Ok(mut last) = self.last_daily_summary_ms.lock() {
                *last = now_ms;
            }
            enqueued_any = true;
        }

        if cfg.alert_toggles.low_stock {
            let low_items = self.find_newly_triggered_low_stock_items(outlet_id, now_ms);
            if !low_items.is_empty() {
                let store_name = self
                    .ipc
                    .get_store_identity_settings(outlet_id)
                    .map(|s| if s.store_name.is_empty() { outlet_id.to_string() } else { s.store_name })
                    .unwrap_or_else(|_| outlet_id.to_string());
                let now_iso = epoch_millis_to_iso(now_ms);
                let date_bucket: String = now_iso.chars().take(10).collect();
                let mut ids: Vec<String> = low_items.iter().map(|i| i.variant_id.clone()).collect();
                ids.sort();
                let variant_key_part: String = ids.join(",").chars().take(80).collect();
                let payload = CloudLowStockPayloadDto {
                    outlet_id: outlet_id.to_string(),
                    store_name,
                    items: low_items.clone(),
                    checked_at_iso: now_iso.clone(),
                };
                if let Ok(payload_json) = serde_json::to_string(&payload) {
                    if self
                        .engine
                        .enqueue_cloud_event(EnqueueCloudEventInput {
                            idempotency_key: format!(
                                "low_stock:{outlet_id}:{date_bucket}:{}:{variant_key_part}",
                                now_ms / 60_000
                            ),
                            event_type: CloudOutboxEventType::LowStock,
                            outlet_id: outlet_id.to_string(),
                            payload_json,
                            now_iso: Some(now_iso),
                        })
                        .is_ok()
                    {
                        if let Ok(mut map) = self.last_low_stock_by_variant.lock() {
                            for it in &low_items {
                                map.insert(it.variant_id.clone(), now_ms);
                            }
                        }
                        enqueued_any = true;
                    }
                }
            }
        }

        if enqueued_any {
            self.trigger_background_flush();
        }
    }

    pub fn on_order_voided(
        &self,
        outlet_id: &str,
        sales_order_id: &str,
        receipt_number: &str,
        total_satang: i64,
        void_reason: &str,
        voided_by_name: &str,
    ) {
        let Ok(cfg) = self.engine.get_cloud_config() else {
            return;
        };
        if !cfg.enabled {
            return;
        }
        let now_ms = epoch_millis_now();
        let now_iso = epoch_millis_to_iso(now_ms);
        let store_name = self
            .ipc
            .get_store_identity_settings(outlet_id)
            .map(|s| if s.store_name.is_empty() { outlet_id.to_string() } else { s.store_name })
            .unwrap_or_else(|_| outlet_id.to_string());
        let currency_code = self
            .ipc
            .get_fiscal_config()
            .map(|f| format!("{:?}", f.currency_code).to_ascii_uppercase())
            .unwrap_or_else(|_| "THB".to_string());

        if cfg.alert_toggles.void_order {
            let payload = CloudVoidOrderPayloadDto {
                outlet_id: outlet_id.to_string(),
                store_name,
                sales_order_id: sales_order_id.to_string(),
                receipt_number: receipt_number.to_string(),
                total_satang,
                currency_code,
                void_reason: void_reason.chars().take(200).collect(),
                voided_by_name: voided_by_name.chars().take(100).collect(),
                voided_at_iso: now_iso.clone(),
            };
            if let Ok(payload_json) = serde_json::to_string(&payload) {
                let _ = self.engine.enqueue_cloud_event(EnqueueCloudEventInput {
                    idempotency_key: format!("void:{sales_order_id}"),
                    event_type: CloudOutboxEventType::VoidOrder,
                    outlet_id: outlet_id.to_string(),
                    payload_json,
                    now_iso: Some(now_iso),
                });
            }
        }

        if self
            .enqueue_daily_summary_snapshot(outlet_id, now_ms, true)
            .is_ok()
        {
            if let Ok(mut last) = self.last_daily_summary_ms.lock() {
                *last = now_ms;
            }
        }
        self.trigger_background_flush();
    }

    pub fn on_shift_closed(&self, outlet_id: &str, z: &ShiftZReportDto, closed_by_name: &str) {
        let Ok(cfg) = self.engine.get_cloud_config() else {
            return;
        };
        if !cfg.enabled {
            return;
        }
        let now_ms = epoch_millis_now();
        let now_iso = epoch_millis_to_iso(now_ms);
        let store_name = self
            .ipc
            .get_store_identity_settings(outlet_id)
            .map(|s| if s.store_name.is_empty() { outlet_id.to_string() } else { s.store_name })
            .unwrap_or_else(|_| outlet_id.to_string());
        let fiscal = self.ipc.get_fiscal_config().ok();
        let currency_code = fiscal
            .as_ref()
            .map(|f| serde_json::to_value(f.currency_code).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| "THB".to_string()))
            .unwrap_or_else(|| "THB".to_string());
        let is_la = fiscal
            .as_ref()
            .map(|f| f.country_code == CountryCode::La)
            .unwrap_or(false);

        if cfg.alert_toggles.shift_closed {
            let mut payment_breakdown = Vec::new();
            if z.cash_sales_satang > 0 {
                payment_breakdown.push(CloudPaymentBreakdownEntryDto {
                    method: "CASH".to_string(),
                    amount_satang: z.cash_sales_satang,
                });
            }
            if z.prompt_pay_qr_sales_satang > 0 {
                payment_breakdown.push(CloudPaymentBreakdownEntryDto {
                    method: if is_la { "LAOQR" } else { "PROMPTPAY_QR" }.to_string(),
                    amount_satang: z.prompt_pay_qr_sales_satang,
                });
            }
            if z.card_sales_satang > 0 {
                payment_breakdown.push(CloudPaymentBreakdownEntryDto {
                    method: "CARD".to_string(),
                    amount_satang: z.card_sales_satang,
                });
            }
            if z.voucher_sales_satang > 0 {
                payment_breakdown.push(CloudPaymentBreakdownEntryDto {
                    method: "VOUCHER".to_string(),
                    amount_satang: z.voucher_sales_satang,
                });
            }
            let payload = CloudShiftClosedPayloadDto {
                outlet_id: outlet_id.to_string(),
                store_name,
                shift_id: z.shift_id.clone(),
                shift_number: z.shift_number.clone(),
                closed_by_name: closed_by_name.chars().take(100).collect(),
                closed_at_iso: z.closed_at.clone().unwrap_or_else(|| now_iso.clone()),
                currency_code,
                gross_sales_satang: z.gross_sales_satang,
                net_sales_satang: z.net_sales_total_satang,
                total_void_satang: z.voided_total_satang,
                transaction_count: z.completed_orders_count,
                void_count: z.voided_orders_count,
                expected_cash_satang: z.expected_cash_satang,
                counted_cash_satang: z.counted_cash_satang.unwrap_or(z.expected_cash_satang),
                cash_variance_satang: z.cash_variance_satang.unwrap_or(0),
                payment_breakdown,
            };
            if let Ok(payload_json) = serde_json::to_string(&payload) {
                let _ = self.engine.enqueue_cloud_event(EnqueueCloudEventInput {
                    idempotency_key: format!("shift_closed:{}", z.shift_id),
                    event_type: CloudOutboxEventType::ShiftClosed,
                    outlet_id: outlet_id.to_string(),
                    payload_json,
                    now_iso: Some(now_iso),
                });
            }
        }

        if self
            .enqueue_daily_summary_snapshot(outlet_id, now_ms, true)
            .is_ok()
        {
            if let Ok(mut last) = self.last_daily_summary_ms.lock() {
                *last = now_ms;
            }
        }
        self.trigger_background_flush();
    }

    pub fn on_ups_state_changed(
        &self,
        outlet_id: &str,
        protection_state: UpsProtectionState,
        event: &UpsPowerStateEvent,
    ) {
        if matches!(
            protection_state,
            UpsProtectionState::NormalAcOnline | UpsProtectionState::LowPowerReadOnlyLock
        ) {
            return;
        }
        let Ok(cfg) = self.engine.get_cloud_config() else {
            return;
        };
        if !cfg.enabled || !cfg.alert_toggles.ups_power_alert {
            return;
        }
        let now_ms = epoch_millis_now();
        let now_iso = epoch_millis_to_iso(now_ms);
        let store_name = self
            .ipc
            .get_store_identity_settings(outlet_id)
            .map(|s| if s.store_name.is_empty() { outlet_id.to_string() } else { s.store_name })
            .unwrap_or_else(|_| outlet_id.to_string());
        let state_str = serde_json::to_value(protection_state)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "ON_BATTERY_CHECKPOINT_TRIGGERED".to_string());
        let bucket_5min = now_ms / (5 * 60 * 1_000);
        let payload = CloudUpsPowerAlertPayloadDto {
            outlet_id: outlet_id.to_string(),
            store_name,
            protection_state: state_str.clone(),
            ac_present: event.ac_present,
            battery_charge_percent: event.battery_charge_percent,
            estimated_runtime_seconds: event.estimated_runtime_seconds,
            wal_checkpoint_flushed: event.triggered_wal_checkpoint,
            occurred_at_iso: now_iso.clone(),
        };
        if let Ok(payload_json) = serde_json::to_string(&payload) {
            let _ = self.engine.enqueue_cloud_event(EnqueueCloudEventInput {
                idempotency_key: format!("ups:{outlet_id}:{state_str}:{bucket_5min}"),
                event_type: CloudOutboxEventType::UpsPowerAlert,
                outlet_id: outlet_id.to_string(),
                payload_json,
                now_iso: Some(now_iso),
            });
            self.trigger_background_flush();
        }
    }

    pub async fn send_test_alert(
        &self,
        outlet_id: &str,
        requested_by_name: &str,
    ) -> Result<(bool, FlushOutboxResultDto), String> {
        let now_iso = epoch_millis_to_iso(epoch_millis_now());
        let store_name = self
            .ipc
            .get_store_identity_settings(outlet_id)
            .map(|s| if s.store_name.is_empty() { outlet_id.to_string() } else { s.store_name })
            .unwrap_or_else(|_| outlet_id.to_string());
        let payload = CloudTestAlertPayloadDto {
            outlet_id: outlet_id.to_string(),
            store_name,
            requested_by_name: requested_by_name.chars().take(100).collect(),
            sent_at_iso: now_iso.clone(),
        };
        let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        let enq = self.engine.enqueue_cloud_event(EnqueueCloudEventInput {
            idempotency_key: format!("test_alert:{}", Uuid::new_v4()),
            event_type: CloudOutboxEventType::TestAlert,
            outlet_id: outlet_id.to_string(),
            payload_json,
            now_iso: Some(now_iso),
        })?;
        let flush_res = self.worker.flush_pending_once().await?;
        Ok((enq.enqueued, flush_res))
    }

    pub fn build_daily_summary_payload(
        &self,
        outlet_id: &str,
        now_ms: i64,
    ) -> Result<CloudDailySummarySnapshotPayloadDto, String> {
        let now_iso = epoch_millis_to_iso(now_ms);
        let business_date_ymd: String = now_iso.chars().take(10).collect();
        let settings = self.ipc.get_store_identity_settings(outlet_id)?;
        let fiscal = self.ipc.get_fiscal_config()?;
        let active_shift = self.ipc.get_active_shift(outlet_id, &self.terminal_id)?;
        let detailed = self.ipc.list_catalog_variants_detailed(outlet_id)?;
        let low_stock_count = detailed
            .iter()
            .filter(|v| {
                v.active
                    && !v.base.is_composite
                    && v.base.in_stock_milli <= v.low_stock_threshold_milli
            })
            .count() as i64;
        let is_la = fiscal.country_code == CountryCode::La;

        let (agg, payments) = self.engine.pool().execute_read(|db| {
            let ord = db
                .query_row(
                    "SELECT
                       COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN 1 ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN subtotal_satang ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN total_satang ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN tax_satang ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN discount_satang ELSE 0 END), 0),
                       COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN total_satang ELSE 0 END), 0)
                     FROM sales_orders
                     WHERE outlet_id = ?1
                       AND substr(created_at, 1, 10) = ?2
                       AND id NOT LIKE 'SO-QRKDS-%'",
                    params![outlet_id, &business_date_ymd],
                    |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, i64>(4)?,
                            r.get::<_, i64>(5)?,
                            r.get::<_, i64>(6)?,
                        ))
                    },
                )
                .map_err(|e| e.to_string())?;

            let mut stmt = db
                .prepare(
                    "SELECT pt.payment_method, COALESCE(SUM(pt.amount_satang), 0)
                     FROM payment_transactions pt
                     JOIN sales_orders so ON so.id = pt.sales_order_id
                     WHERE so.outlet_id = ?1
                       AND substr(so.created_at, 1, 10) = ?2
                       AND so.status = 'COMPLETED'
                       AND so.id NOT LIKE 'SO-QRKDS-%'
                     GROUP BY pt.payment_method",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id, &business_date_ymd], |r| {
                    Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
                })
                .map_err(|e| e.to_string())?;
            let mut pay_list = Vec::new();
            for row in rows {
                let (m, amt) = row.map_err(|e| e.to_string())?;
                if amt > 0 {
                    let mapped_m = if m == "PROMPTPAY_QR" && is_la {
                        "LAOQR".to_string()
                    } else {
                        m
                    };
                    pay_list.push(CloudPaymentBreakdownEntryDto {
                        method: mapped_m,
                        amount_satang: amt,
                    });
                }
            }
            Ok((ord, pay_list))
        })?;

        let currency_str = serde_json::to_value(fiscal.currency_code)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "THB".to_string());
        let country_str = serde_json::to_value(fiscal.country_code)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "TH".to_string());
        let profile_str = serde_json::to_value(settings.business_profile)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "HYBRID".to_string());

        Ok(CloudDailySummarySnapshotPayloadDto {
            outlet_id: outlet_id.to_string(),
            store_name: if settings.store_name.is_empty() {
                outlet_id.to_string()
            } else {
                settings.store_name
            },
            business_date_ymd,
            currency_code: currency_str,
            country_code: country_str,
            profile: profile_str,
            gross_sales_satang: agg.2,
            net_sales_satang: agg.3,
            total_tax_satang: agg.4,
            total_discount_satang: agg.5,
            total_void_satang: agg.6,
            completed_order_count: agg.0,
            void_order_count: agg.1,
            active_shift_number: active_shift.map(|s| s.shift_number),
            low_stock_count,
            payment_breakdown: payments,
            snapshot_at_iso: now_iso,
        })
    }

    fn enqueue_daily_summary_snapshot(
        &self,
        outlet_id: &str,
        now_ms: i64,
        immediate: bool,
    ) -> Result<(), String> {
        let payload = self.build_daily_summary_payload(outlet_id, now_ms)?;
        let suffix = if immediate {
            let short = Uuid::new_v4().simple().to_string();
            format!("imm:{now_ms}:{}", &short[..8])
        } else {
            let div = self.daily_summary_throttle_ms.max(1_000);
            format!("bucket:{}", now_ms / div)
        };
        let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
        self.engine.enqueue_cloud_event(EnqueueCloudEventInput {
            idempotency_key: format!(
                "daily_summary:{outlet_id}:{}:{suffix}",
                payload.business_date_ymd
            ),
            event_type: CloudOutboxEventType::DailySummarySnapshot,
            outlet_id: outlet_id.to_string(),
            payload_json,
            now_iso: Some(payload.snapshot_at_iso),
        })?;
        Ok(())
    }

    fn find_newly_triggered_low_stock_items(
        &self,
        outlet_id: &str,
        now_ms: i64,
    ) -> Vec<CloudLowStockItemDto> {
        let Ok(detailed) = self.ipc.list_catalog_variants_detailed(outlet_id) else {
            return Vec::new();
        };
        let mut out = Vec::new();
        let Ok(mut map) = self.last_low_stock_by_variant.lock() else {
            return Vec::new();
        };
        for v in detailed {
            if !v.active || v.base.is_composite {
                continue;
            }
            if v.base.in_stock_milli > v.low_stock_threshold_milli {
                map.remove(&v.base.id);
                continue;
            }
            if let Some(last) = map.get(&v.base.id) {
                if *last > 0 && now_ms.saturating_sub(*last) < self.low_stock_throttle_ms {
                    continue;
                }
            }
            out.push(CloudLowStockItemDto {
                variant_id: v.base.id,
                sku: v.base.sku,
                item_name: v.base.item_name,
                variant_name: v.base.variant_name,
                unit_name: v.base.unit_name,
                in_stock_milli: v.base.in_stock_milli,
                low_stock_threshold_milli: v.low_stock_threshold_milli,
            });
            if out.len() >= 25 {
                break;
            }
        }
        out
    }
}
