//! Zero-Trust Isolated Staff Mobile Barcode Scanner HTTPS/HTTP LAN Server (`0.0.0.0:4175`, On-Demand) (`staff_scanner_listener.rs`).
//!
//! - OFF by default (zero TCP sockets bound unless `staffScanner.enabled == true`).
//! - Uses Pure-Rust `tokio-rustls` + `rube_cluster_gateway::generate_lan_https_san_cert` for
//!   HTTPS TLS 1.3 (required by iOS/Android camera APIs on LAN) with dynamic SAN refresh on DHCP IP change.
//! - Blocks all POS/Admin `/api/*` paths with `HTTP 403 Forbidden`.
//! - Serves embedded offline `staff-scanner-client.bundle.js` + fonts + device-authenticated `/staff-api/*`.

use crate::assets::{
    lookup_offline_font, render_staff_scanner_html, staff_scanner_bundle_etag,
    STAFF_SCANNER_BUNDLE_JS,
};
use crate::auth_rbac::is_server_category_in_profile;
use crate::error_i18n::{
    extract_http_status_code, localize_server_message, resolve_request_locale,
};
use crate::media_usb_reports::MediaStorageHelper;
use crate::network_util::{
    detect_lan_ipv4_addresses, percent_decode_uri_component, percent_encode_uri_component,
    SlidingWindowRateLimiter,
};
use axum::body::Body;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path as AxumPath, Query, State};
use axum::http::{HeaderMap, HeaderValue, Method, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as HyperAutoBuilder;
use rube_cluster_gateway::{generate_lan_https_san_cert, LocalIpcBridge};
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::staff_scanner::{StaffDraftFilter, SubmitStaffDraftInput};
use rube_core_engine::CoreEngine;
use rube_shared_contracts::currency::{default_th_fiscal_config, LocaleCode};
use rube_shared_contracts::ipc_commands::BusinessProfile;
use rube_shared_contracts::staff_scanner::{
    BarcodeLookupSuggestionDto, BarcodeLookupTier, StaffScannerConfigDto,
    StaffScannerRuntimeStatusDto,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Cursor;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

const STAFF_DEVICE_COOKIE_NAME: &str = "rube_staff_token";

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_core_engine::db::platform_sealer::{OsPlatformSecretSealer, PlatformSecretSealer};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedLanTlsCert {
    cert_pem: String,
    /// Sealed private key blob (DPAPI on Windows / machine-sealed on Linux)
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sealed_private_key_base64: Option<String>,
    /// Legacy plaintext key field retained ONLY for one-time automatic migration to sealed format
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_key_pem: Option<String>,
    fingerprint_sha256_hex: String,
    san_signature: String,
}

fn write_restricted_tls_file(cert_file: &Path, json: &str) {
    if let Some(parent) = cert_file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = cert_file.with_extension("json.part");
    if fs::write(&tmp, json).is_ok() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
        }
        if cert_file.exists() {
            let _ = fs::remove_file(cert_file);
        }
        let _ = fs::rename(&tmp, cert_file);
    }
}

fn unseal_persisted_private_key(
    cert_file: &Path,
    parsed: &PersistedLanTlsCert,
) -> Option<(String, bool)> {
    let seal_dir = cert_file.parent().unwrap_or_else(|| Path::new("."));
    let sealer = OsPlatformSecretSealer::new(seal_dir);
    if let Some(ref sealed_b64) = parsed.sealed_private_key_base64 {
        if let Ok(blob) = STANDARD.decode(sealed_b64.as_bytes()) {
            if let Ok(plain_bytes) = sealer.unseal_bytes(&blob) {
                if let Ok(pem) = String::from_utf8(plain_bytes.to_vec()) {
                    return Some((pem, false));
                }
            }
        }
    }
    if let Some(ref legacy_pem) = parsed.private_key_pem {
        if !legacy_pem.trim().is_empty() {
            return Some((legacy_pem.clone(), true));
        }
    }
    None
}

fn seal_private_key_to_base64(cert_file: &Path, private_key_pem: &str) -> Result<String, String> {
    let seal_dir = cert_file.parent().unwrap_or_else(|| Path::new("."));
    let sealer = OsPlatformSecretSealer::new(seal_dir);
    let sealed = sealer
        .seal_bytes(private_key_pem.as_bytes())
        .map_err(|e| format!("Failed to OS-seal Staff Scanner TLS private key: {e}"))?;
    Ok(STANDARD.encode(sealed))
}

fn build_rustls_acceptor(cert_pem: &str, key_pem: &str) -> Result<TlsAcceptor, String> {
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let mut cert_reader = Cursor::new(cert_pem.as_bytes());
    let certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cert_reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Failed to parse TLS certificate PEM: {e}"))?;
    if certs.is_empty() {
        return Err("No certificates found in TLS PEM".to_string());
    }
    let mut key_reader = Cursor::new(key_pem.as_bytes());
    let key: PrivateKeyDer<'static> = rustls_pemfile::private_key(&mut key_reader)
        .map_err(|e| format!("Failed to parse TLS private key PEM: {e}"))?
        .ok_or_else(|| "No private key found in TLS PEM".to_string())?;

    // R3-M02: Enforce TLS 1.3-only for Staff Scanner LAN HTTPS transport
    let server_cfg = rustls::ServerConfig::builder_with_protocol_versions(&[&rustls::version::TLS13])
        .with_no_client_auth()
        .with_single_cert(certs, key)
        .map_err(|e| format!("TLS 1.3 server config build error: {e}"))?;
    Ok(TlsAcceptor::from(Arc::new(server_cfg)))
}

fn ensure_persisted_lan_tls_cert(
    cert_file: &Path,
    san_entries: &[String],
) -> Result<(PersistedLanTlsCert, TlsAcceptor), String> {
    let mut sorted_sans: Vec<String> = san_entries
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    sorted_sans.sort();
    sorted_sans.dedup();
    let san_sig = sorted_sans.join(",");

    if let Ok(raw) = fs::read_to_string(cert_file) {
        if let Ok(mut parsed) = serde_json::from_str::<PersistedLanTlsCert>(&raw) {
            if parsed.san_signature == san_sig {
                if let Some((key_pem, needs_reseal)) = unseal_persisted_private_key(cert_file, &parsed) {
                    if let Ok(acc) = build_rustls_acceptor(&parsed.cert_pem, &key_pem) {
                        if needs_reseal {
                            if let Ok(sealed_b64) = seal_private_key_to_base64(cert_file, &key_pem) {
                                parsed.sealed_private_key_base64 = Some(sealed_b64);
                                parsed.private_key_pem = None;
                                if let Ok(json) = serde_json::to_string_pretty(&parsed) {
                                    write_restricted_tls_file(cert_file, &json);
                                }
                            }
                        }
                        return Ok((parsed, acc));
                    }
                }
            }
        }
    }

    let generated = generate_lan_https_san_cert("RUBE-STOCK-POS Staff Scanner", &sorted_sans)?;
    let acceptor = build_rustls_acceptor(&generated.cert_pem, &generated.private_key_pem)?;
    let sealed_key = seal_private_key_to_base64(cert_file, &generated.private_key_pem)?;
    let persisted = PersistedLanTlsCert {
        cert_pem: generated.cert_pem,
        sealed_private_key_base64: Some(sealed_key),
        private_key_pem: None,
        fingerprint_sha256_hex: generated.fingerprint_sha256_hex,
        san_signature: san_sig,
    };
    if let Ok(json) = serde_json::to_string_pretty(&persisted) {
        write_restricted_tls_file(cert_file, &json);
    }
    Ok((persisted, acceptor))
}

struct RunningStaffServer {
    bound_port: u16,
    use_https: bool,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

struct StaffScannerInnerState {
    engine: Arc<CoreEngine>,
    ipc: Arc<LocalIpcBridge>,
    media: Arc<MediaStorageHelper>,
    default_outlet_id: String,
    tls_cert_file: PathBuf,
    is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    pair_limiter: Mutex<SlidingWindowRateLimiter>,
    lookup_limiter: Mutex<SlidingWindowRateLimiter>,
    draft_limiter: Mutex<SlidingWindowRateLimiter>,
    asset_limiter: Mutex<SlidingWindowRateLimiter>,
    bound_port: Mutex<u16>,
    bound_https: Mutex<bool>,
    active_cert_fp: Mutex<Option<String>>,
    active_san_signature: Mutex<String>,
    tls_acceptor: RwLock<Option<TlsAcceptor>>,
    last_error: Mutex<Option<String>>,
    http_client: reqwest::Client,
}

pub struct StaffScannerListenerManager {
    inner: Arc<StaffScannerInnerState>,
    running: tokio::sync::Mutex<Option<RunningStaffServer>>,
}

impl StaffScannerListenerManager {
    pub fn new(
        engine: Arc<CoreEngine>,
        ipc: Arc<LocalIpcBridge>,
        media: Arc<MediaStorageHelper>,
        default_outlet_id: String,
        tls_cert_file: PathBuf,
        is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            inner: Arc::new(StaffScannerInnerState {
                engine,
                ipc,
                media,
                default_outlet_id,
                tls_cert_file,
                is_ups_low_battery,
                pair_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                lookup_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                draft_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                asset_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                bound_port: Mutex::new(0),
                bound_https: Mutex::new(true),
                active_cert_fp: Mutex::new(None),
                active_san_signature: Mutex::new(String::new()),
                tls_acceptor: RwLock::new(None),
                last_error: Mutex::new(None),
                http_client,
            }),
            running: tokio::sync::Mutex::new(None),
        }
    }

    pub fn get_runtime_status(&self, cfg_opt: Option<&StaffScannerConfigDto>) -> StaffScannerRuntimeStatusDto {
        let cfg = cfg_opt
            .cloned()
            .or_else(|| self.inner.engine.get_staff_scanner_config().ok())
            .unwrap_or_default();
        let detected = detect_lan_ipv4_addresses();
        let active_host = if !cfg.custom_host_override.trim().is_empty() {
            cfg.custom_host_override.trim().to_string()
        } else {
            detected
                .first()
                .cloned()
                .unwrap_or_else(|| "127.0.0.1".to_string())
        };
        let url_host = if active_host.contains(':') && !active_host.starts_with('[') {
            format!("[{active_host}]")
        } else {
            active_host.clone()
        };
        let bound_port = self.inner.bound_port.lock().map(|g| *g).unwrap_or(0);
        let running = bound_port > 0;
        let bound_https = self.inner.bound_https.lock().map(|g| *g).unwrap_or(cfg.use_https);
        let protocol = if running {
            if bound_https { "https" } else { "http" }
        } else if cfg.use_https {
            "https"
        } else {
            "http"
        };
        let effective_port = if running { bound_port } else { cfg.port };
        let base_url = format!("{protocol}://{url_host}:{effective_port}");
        let pairing_code = self.inner.engine.get_staff_pairing_code().unwrap_or_default();
        let cert_fp = self.inner.active_cert_fp.lock().ok().and_then(|g| g.clone());
        let last_error = self.inner.last_error.lock().ok().and_then(|g| g.clone());

        StaffScannerRuntimeStatusDto {
            running,
            protocol: protocol.to_string(),
            port: effective_port,
            detected_lan_ipv4s: detected,
            active_host,
            base_url: base_url.clone(),
            pairing_code: pairing_code.clone(),
            pairing_qr_url: format!(
                "{base_url}/staff?pair={}",
                percent_encode_uri_component(&pairing_code)
            ),
            cert_fingerprint_sha256: cert_fp,
            paired_devices_count: self
                .inner
                .engine
                .get_active_staff_devices_count()
                .unwrap_or(0),
            pending_drafts_count: self
                .inner
                .engine
                .get_staff_pending_drafts_count()
                .unwrap_or(0),
            master_dictionary_count: self
                .inner
                .engine
                .get_staff_master_dictionary_count()
                .unwrap_or(0),
            last_error,
        }
    }

    pub async fn sync_with_config(
        &self,
        cfg: &StaffScannerConfigDto,
    ) -> StaffScannerRuntimeStatusDto {
        if !cfg.enabled {
            self.stop().await;
            if let Ok(mut e) = self.inner.last_error.lock() {
                *e = None;
            }
            return self.get_runtime_status(Some(cfg));
        }

        let current_port = self.inner.bound_port.lock().map(|g| *g).unwrap_or(0);
        let current_https = self.inner.bound_https.lock().map(|g| *g).unwrap_or(true);
        if current_port > 0 && current_port == cfg.port && current_https == cfg.use_https {
            // R3-M02: Refresh LAN HTTPS TLS certificate dynamically if host LAN IPs or customHostOverride changed (DHCP)
            if cfg.use_https {
                let mut sans = detect_lan_ipv4_addresses();
                if !cfg.custom_host_override.trim().is_empty() {
                    sans.push(cfg.custom_host_override.trim().to_string());
                }
                sans.sort();
                sans.dedup();
                let desired_sig = sans.join(",");
                let prev_sig = self
                    .inner
                    .active_san_signature
                    .lock()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                if prev_sig != desired_sig {
                    if let Ok((persisted, acceptor)) =
                        ensure_persisted_lan_tls_cert(&self.inner.tls_cert_file, &sans)
                    {
                        if let Ok(mut fp) = self.inner.active_cert_fp.lock() {
                            *fp = Some(persisted.fingerprint_sha256_hex);
                        }
                        if let Ok(mut ta) = self.inner.tls_acceptor.write() {
                            *ta = Some(acceptor);
                        }
                        if let Ok(mut sig) = self.inner.active_san_signature.lock() {
                            *sig = persisted.san_signature;
                        }
                    }
                }
            }
            return self.get_runtime_status(Some(cfg));
        }

        self.stop().await;
        match self.start_on("0.0.0.0", cfg.port, cfg.use_https).await {
            Ok(_) => {
                if let Ok(mut e) = self.inner.last_error.lock() {
                    *e = None;
                }
            }
            Err(err) => {
                if let Ok(mut e) = self.inner.last_error.lock() {
                    *e = Some(err);
                }
            }
        }
        self.get_runtime_status(Some(cfg))
    }

    pub async fn start_on(
        &self,
        host: &str,
        port: u16,
        use_https: bool,
    ) -> Result<(u16, &'static str), String> {
        self.stop().await;

        if use_https {
            let mut sans = detect_lan_ipv4_addresses();
            if let Ok(cfg) = self.inner.engine.get_staff_scanner_config() {
                if !cfg.custom_host_override.trim().is_empty() {
                    sans.push(cfg.custom_host_override.trim().to_string());
                }
            }
            let (persisted, acceptor) =
                ensure_persisted_lan_tls_cert(&self.inner.tls_cert_file, &sans)?;
            if let Ok(mut fp) = self.inner.active_cert_fp.lock() {
                *fp = Some(persisted.fingerprint_sha256_hex);
            }
            if let Ok(mut sig) = self.inner.active_san_signature.lock() {
                *sig = persisted.san_signature;
            }
            if let Ok(mut ta) = self.inner.tls_acceptor.write() {
                *ta = Some(acceptor);
            }
        } else {
            if let Ok(mut fp) = self.inner.active_cert_fp.lock() {
                *fp = None;
            }
            if let Ok(mut ta) = self.inner.tls_acceptor.write() {
                *ta = None;
            }
        }

        let addr_str = format!("{host}:{port}");
        let listener = TcpListener::bind(&addr_str)
            .await
            .map_err(|e| format!("Failed to bind Staff Scanner server on {addr_str}: {e}"))?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = actual_port;
        }
        if let Ok(mut bh) = self.inner.bound_https.lock() {
            *bh = use_https;
        }

        let router = build_staff_scanner_router(Arc::clone(&self.inner));
        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        let inner_ref = Arc::clone(&self.inner);

        let task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = cancel_clone.cancelled() => break,
                    accepted = listener.accept() => {
                        let Ok((stream, peer_addr)) = accepted else { continue };
                        let app = router.clone();
                        let tls_opt = if use_https {
                            inner_ref.tls_acceptor.read().ok().and_then(|g| g.clone())
                        } else {
                            None
                        };
                        tokio::spawn(async move {
                            let hyper_svc = service_fn(move |mut req: hyper::Request<hyper::body::Incoming>| {
                                let app_svc = app.clone();
                                req.extensions_mut().insert(ConnectInfo(peer_addr));
                                async move {
                                    let mapped_req = req.map(Body::new);
                                    app_svc.oneshot(mapped_req).await
                                }
                            });

                            if let Some(acceptor) = tls_opt {
                                // Enforce 5-second TLS handshake timeout to defend against LAN Slowloris
                                if let Ok(Ok(tls_stream)) = tokio::time::timeout(
                                    Duration::from_secs(5),
                                    acceptor.accept(stream),
                                )
                                .await
                                {
                                    let io = TokioIo::new(tls_stream);
                                    let _ = HyperAutoBuilder::new(TokioExecutor::new())
                                        .serve_connection(io, hyper_svc)
                                        .await;
                                }
                            } else {
                                let io = TokioIo::new(stream);
                                let _ = HyperAutoBuilder::new(TokioExecutor::new())
                                    .serve_connection(io, hyper_svc)
                                    .await;
                            }
                        });
                    }
                }
            }
            if let Ok(mut bp) = inner_ref.bound_port.lock() {
                *bp = 0;
            }
        });

        let mut guard = self.running.lock().await;
        *guard = Some(RunningStaffServer {
            bound_port: actual_port,
            use_https,
            cancel,
            task,
        });
        Ok((actual_port, if use_https { "https" } else { "http" }))
    }

    pub async fn stop(&self) {
        let mut guard = self.running.lock().await;
        if let Some(srv) = guard.take() {
            let _ = (srv.bound_port, srv.use_https);
            srv.cancel.cancel();
            let _ = tokio::time::timeout(Duration::from_secs(2), srv.task).await;
        }
        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = 0;
        }
    }
}

impl StaffScannerInnerState {
    fn active_outlet_id(&self) -> String {
        if let Ok(cfg) = self.engine.get_staff_scanner_config() {
            if let Some(oid) = cfg.default_outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                return oid.to_string();
            }
        }
        self.default_outlet_id.clone()
    }

    fn build_device_cookie_header(&self, token: Option<&str>) -> String {
        let is_https = self.bound_https.lock().map(|g| *g).unwrap_or(true);
        let secure_flag = if is_https { "; Secure" } else { "" };
        match token {
            Some(tok) if !tok.is_empty() => format!(
                "{STAFF_DEVICE_COOKIE_NAME}={}; Path=/staff-api; Max-Age=2592000; HttpOnly; SameSite=Strict{secure_flag}",
                percent_encode_uri_component(tok)
            ),
            _ => format!(
                "{STAFF_DEVICE_COOKIE_NAME}=; Path=/staff-api; Max-Age=0; HttpOnly; SameSite=Strict{secure_flag}"
            ),
        }
    }

    fn extract_device_token(&self, headers: &HeaderMap) -> String {
        if let Some(hdr) = headers
            .get("x-staff-device-token")
            .and_then(|v| v.to_str().ok())
        {
            if !hdr.trim().is_empty() {
                return hdr.trim().to_string();
            }
        }
        if let Some(cookie_hdr) = headers.get("cookie").and_then(|v| v.to_str().ok()) {
            for part in cookie_hdr.split(';') {
                if let Some((k, v)) = part.split_once('=') {
                    if k.trim() == STAFF_DEVICE_COOKIE_NAME {
                        let raw_v = v.trim();
                        return percent_decode_uri_component(raw_v)
                            .unwrap_or_else(|| raw_v.to_string());
                    }
                }
            }
        }
        String::new()
    }

    fn assert_safe_post_request(&self, headers: &HeaderMap) -> Result<(), String> {
        let ct = headers
            .get("content-type")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if !ct.starts_with("application/json") {
            return Err(
                "HTTP 415 Unsupported Media Type: Content-Type must be application/json".to_string(),
            );
        }
        let sec_site = headers
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if sec_site == "cross-site" {
            return Err("HTTP 403 Forbidden: Cross-site POST requests are blocked".to_string());
        }
        if let Some(origin) = headers.get("origin").and_then(|v| v.to_str().ok()) {
            let trimmed = origin.trim();
            if trimmed.eq_ignore_ascii_case("null") {
                return Err(
                    "HTTP 403 Forbidden: Null Origin is not permitted on Staff LAN server"
                        .to_string(),
                );
            }
            if !trimmed.is_empty() {
                let parsed = reqwest::Url::parse(trimmed)
                    .map_err(|_| "HTTP 403 Forbidden: Malformed Origin header".to_string())?;
                let origin_host = match parsed.port() {
                    Some(p) => format!("{}:{p}", parsed.host_str().unwrap_or("")),
                    None => parsed.host_str().unwrap_or("").to_string(),
                };
                let req_host = headers
                    .get("host")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or("")
                    .trim();
                if !req_host.is_empty() && !origin_host.eq_ignore_ascii_case(req_host) {
                    return Err(
                        "HTTP 403 Forbidden: Foreign Origin is not permitted on Staff LAN server"
                            .to_string(),
                    );
                }
            }
        }
        Ok(())
    }

    fn resolve_locale(&self, headers: &HeaderMap) -> LocaleCode {
        let fallback = self
            .ipc
            .get_fiscal_config()
            .map(|f| f.ui_locale)
            .unwrap_or(LocaleCode::Th);
        resolve_request_locale(headers, fallback, None)
    }
}

fn staff_json_err(status: StatusCode, msg: String, set_cookie: Option<String>) -> Response {
    let mut resp = (
        status,
        [
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
        ],
        Json(serde_json::json!({ "error": msg })),
    )
        .into_response();
    if let Some(c) = set_cookie {
        if let Ok(hv) = HeaderValue::from_str(&c) {
            resp.headers_mut().insert("set-cookie", hv);
        }
    }
    resp
}

fn build_staff_scanner_router(state: Arc<StaffScannerInnerState>) -> Router {
    Router::new()
        .route("/", get(staff_html_handler))
        .route("/staff", get(staff_html_handler))
        .route("/staff/", get(staff_html_handler))
        .route("/favicon.ico", get(staff_favicon_handler))
        .route("/fonts/:filename", get(staff_font_handler))
        .route("/staff-assets/staff-scanner.js", get(staff_bundle_handler))
        .route("/staff-api/pair", post(staff_pair_handler))
        .route("/staff-api/session", get(staff_session_handler))
        .route("/staff-api/lookup", get(staff_lookup_handler))
        .route("/staff-api/my-drafts", get(staff_my_drafts_handler))
        .route("/staff-api/drafts", post(staff_submit_draft_handler))
        .route("/staff-api/product-image/:filename", get(staff_product_image_handler))
        .route("/staff-api/draft-image/:draft_id", get(staff_draft_image_handler))
        .fallback(staff_fallback_handler)
        .layer(DefaultBodyLimit::max(2_600_000))
        .with_state(state)
}

async fn staff_favicon_handler() -> Response {
    (
        StatusCode::NO_CONTENT,
        [("cache-control", "public, max-age=86400")],
    )
        .into_response()
}

async fn staff_font_handler(AxumPath(filename): AxumPath<String>) -> Response {
    let key = format!("/fonts/{filename}");
    match lookup_offline_font(&key) {
        Some(bytes) => (
            StatusCode::OK,
            [
                ("content-type", "font/woff2"),
                ("cache-control", "public, max-age=86400"),
                ("access-control-allow-origin", "*"),
                ("x-content-type-options", "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

async fn staff_bundle_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let ip = addr.ip().to_string();
    let allowed = state
        .asset_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, 60, epoch_millis_now(), 60_000, 500))
        .unwrap_or(true);
    if !allowed {
        return staff_json_err(
            StatusCode::TOO_MANY_REQUESTS,
            "HTTP 429 Too Many Requests".to_string(),
            None,
        );
    }
    let etag = staff_scanner_bundle_etag();
    if headers
        .get("if-none-match")
        .and_then(|v| v.to_str().ok())
        == Some(etag.as_str())
    {
        let mut resp = StatusCode::NOT_MODIFIED.into_response();
        if let Ok(hv) = HeaderValue::from_str(&etag) {
            resp.headers_mut().insert("etag", hv);
        }
        resp.headers_mut()
            .insert("cache-control", HeaderValue::from_static("public, max-age=3600"));
        return resp;
    }

    let mut resp = (
        StatusCode::OK,
        [
            ("content-type", "application/javascript; charset=utf-8"),
            ("cache-control", "public, max-age=3600"),
            ("x-content-type-options", "nosniff"),
        ],
        STAFF_SCANNER_BUNDLE_JS,
    )
        .into_response();
    if let Ok(hv) = HeaderValue::from_str(&etag) {
        resp.headers_mut().insert("etag", hv);
    }
    resp
}

async fn staff_html_handler(State(state): State<Arc<StaffScannerInnerState>>) -> Response {
    let outlet = state.active_outlet_id();
    let store_name = state
        .ipc
        .get_store_identity_settings(&outlet)
        .map(|s| s.store_name)
        .unwrap_or_else(|_| "RUBE POS".to_string());
    let locale = state
        .ipc
        .get_fiscal_config()
        .map(|f| f.ui_locale)
        .unwrap_or(LocaleCode::Th);
    let html = render_staff_scanner_html(&store_name, locale);
    (
        StatusCode::OK,
        [
            ("content-type", "text/html; charset=utf-8"),
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
            ("x-frame-options", "DENY"),
            (
                "content-security-policy",
                "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self'; connect-src 'self'; frame-ancestors 'none'",
            ),
        ],
        html,
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairDeviceBody {
    pairing_code: Option<String>,
    device_name: Option<String>,
}

async fn staff_pair_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Json(body): Json<PairDeviceBody>,
) -> Response {
    let locale = state.resolve_locale(&headers);
    if let Err(e) = state.assert_safe_post_request(&headers) {
        return staff_json_err(extract_http_status_code(&e), localize_server_message(&e, locale), None);
    }
    if (state.is_ups_low_battery)() {
        return staff_json_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "HTTP 503 Service Unavailable: UPS Low-Battery Read-Only Lock".to_string(),
            None,
        );
    }
    let ip = addr.ip().to_string();
    let allowed = state
        .pair_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, 10, epoch_millis_now(), 60_000, 500))
        .unwrap_or(true);
    if !allowed {
        return staff_json_err(
            StatusCode::TOO_MANY_REQUESTS,
            localize_server_message("HTTP 429 Too Many Requests: กรุณารอสักครู่แล้วลองใหม่", locale),
            None,
        );
    }
    match state.engine.pair_staff_device(
        body.pairing_code.as_deref().unwrap_or(""),
        body.device_name.as_deref().unwrap_or("Staff Phone"),
    ) {
        Ok(paired) => {
            // R3-M02: Deliver staff device session strictly via HttpOnly SameSite=Strict cookie (never expose raw token to JS JSON)
            let cookie = state.build_device_cookie_header(Some(&paired.device_token));
            let mut resp = Json(serde_json::json!({
                "ok": true,
                "device": paired.device,
            }))
            .into_response();
            if let Ok(hv) = HeaderValue::from_str(&cookie) {
                resp.headers_mut().insert("set-cookie", hv);
            }
            resp
        }
        Err(e) => staff_json_err(extract_http_status_code(&e), localize_server_message(&e, locale), None),
    }
}

fn require_paired_device(
    state: &StaffScannerInnerState,
    headers: &HeaderMap,
    locale: LocaleCode,
) -> Result<(rube_shared_contracts::staff_scanner::StaffPairedDeviceDto, String), Response> {
    let raw_tok = state.extract_device_token(headers);
    match state.engine.verify_staff_device_token(&raw_tok) {
        Ok(Some(dev)) => Ok((dev, raw_tok)),
        _ => Err(staff_json_err(
            StatusCode::UNAUTHORIZED,
            localize_server_message(
                "HTTP 401 Unauthorized: อุปกรณ์ยังไม่ได้จับคู่หรือถูกยกเลิกสิทธิ์แล้ว",
                locale,
            ),
            Some(state.build_device_cookie_header(None)),
        )),
    }
}

async fn staff_session_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
) -> Response {
    let locale = state.resolve_locale(&headers);
    let (device, raw_tok) = match require_paired_device(&state, &headers, locale) {
        Ok(v) => v,
        Err(resp) => return resp,
    };

    let outlet_id = state.active_outlet_id();
    let store_name = state
        .ipc
        .get_store_identity_settings(&outlet_id)
        .map(|s| s.store_name)
        .unwrap_or_else(|_| "RUBE POS".to_string());
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .unwrap_or_else(|_| default_th_fiscal_config());
    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .unwrap_or(BusinessProfile::Hybrid);
    let all_cats = state.ipc.list_categories().unwrap_or_default();
    let has_const = all_cats.iter().any(|c| c.id.starts_with("CAT-CONST-"));
    let mut scoped_cats: Vec<_> = all_cats
        .into_iter()
        .filter(|c| is_server_category_in_profile(c, active_profile, "WAREHOUSE", has_const))
        .collect();
    if active_profile == BusinessProfile::Construction && has_const {
        scoped_cats.sort_by_key(|c| {
            if c.id.starts_with("CAT-CONST-") {
                0
            } else if c.id == "CAT-RETAIL" {
                2
            } else {
                1
            }
        });
    }
    let categories: Vec<serde_json::Value> = scoped_cats
        .into_iter()
        .map(|c| serde_json::json!({ "id": c.id, "name": c.name }))
        .collect();

    let cfg = state.engine.get_staff_scanner_config().unwrap_or_default();
    let unit_presets: &[&str] = match (active_profile, fiscal.ui_locale) {
        (BusinessProfile::Construction, LocaleCode::Lo) => &["ຖົງ", "ເສັ້ນ", "ແຜ່ນ", "ອັນ", "ກ່ອງ", "ກກ."],
        (BusinessProfile::Construction, LocaleCode::En) => &["bag", "bar", "sheet", "pcs", "box", "kg"],
        (BusinessProfile::Construction, LocaleCode::Th) => &["ถุง", "เส้น", "แผ่น", "ชิ้น", "กล่อง", "กก."],
        (BusinessProfile::Hospitality, LocaleCode::Lo) => &["ຈອກ", "ຈານ", "ກຣາມ", "ມລ.", "ກກ.", "ຖົງ"],
        (BusinessProfile::Hospitality, LocaleCode::En) => &["cup", "plate", "g", "ml", "kg", "bag"],
        (BusinessProfile::Hospitality, LocaleCode::Th) => &["แก้ว", "จาน", "กรัม", "มล.", "กก.", "ถุง"],
        (_, LocaleCode::Lo) => &["ອັນ", "ຕຸກ", "ຊອງ", "ແພັກ", "ກ່ອງ", "ກກ."],
        (_, LocaleCode::En) => &["pcs", "bottle", "pack", "box", "bag", "kg"],
        (_, LocaleCode::Th) => &["ชิ้น", "ขวด", "ซอง", "แพ็ค", "กล่อง", "กก."],
    };

    let recent_drafts: Vec<_> = state
        .engine
        .list_staff_drafts(Some(StaffDraftFilter {
            status: None,
            device_id: Some(device.device_id.clone()),
            image_url_prefix: Some("/staff-api/draft-image/".to_string()),
        }))
        .unwrap_or_default()
        .into_iter()
        .take(40)
        .collect();

    let cookie = state.build_device_cookie_header(Some(&raw_tok));
    let mut resp = Json(serde_json::json!({
        "storeName": store_name,
        "outletId": outlet_id,
        "businessProfile": active_profile,
        "currencyCode": fiscal.currency_code,
        "countryCode": fiscal.country_code,
        "defaultLocale": fiscal.ui_locale,
        "enableOnlineLookup": cfg.enable_online_open_food_facts_lookup,
        "masterDictionaryCount": state.engine.get_staff_master_dictionary_count().unwrap_or(0),
        "device": device,
        "categories": categories,
        "unitPresets": unit_presets,
        "recentDrafts": recent_drafts,
    }))
    .into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        resp.headers_mut().insert("set-cookie", hv);
    }
    resp
}

async fn staff_lookup_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let locale = state.resolve_locale(&headers);
    let (device, _) = match require_paired_device(&state, &headers, locale) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let allowed = state
        .lookup_limiter
        .lock()
        .map(|mut l| l.check_and_record(&device.device_id, 60, epoch_millis_now(), 60_000, 500))
        .unwrap_or(true);
    if !allowed {
        return staff_json_err(
            StatusCode::TOO_MANY_REQUESTS,
            "HTTP 429 Too Many Requests".to_string(),
            None,
        );
    }
    let barcode = q.get("barcode").map(String::as_str).unwrap_or("");
    let outlet_id = state.active_outlet_id();
    let img_map = state.media.get_product_images_map();
    let mut lookup = match state
        .engine
        .lookup_staff_barcode_offline(barcode, &outlet_id)
    {
        Ok(res) => res,
        Err(e) => {
            return staff_json_err(
                extract_http_status_code(&e),
                localize_server_message(&e, locale),
                None,
            )
        }
    };
    if let Some(ref mut ex) = lookup.existing_variant {
        if let Some(fname) = img_map.get(&ex.id) {
            ex.image_url = Some(format!(
                "/staff-api/product-image/{}",
                percent_encode_uri_component(fname)
            ));
        }
    }

    // Tier 3: Optional opt-in OpenFoodFacts online lookup ONLY when explicitly enabled and not found offline
    let cfg = state.engine.get_staff_scanner_config().unwrap_or_default();
    if lookup.tier == BarcodeLookupTier::NotFound
        && cfg.enable_online_open_food_facts_lookup
        && lookup.barcode.len() >= 8
        && lookup.barcode.bytes().all(|b| b.is_ascii_digit())
    {
        let off_url = format!(
            "https://world.openfoodfacts.org/api/v2/product/{}.json",
            lookup.barcode
        );
        if let Ok(resp) = state.http_client.get(&off_url).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if json.get("status").and_then(|v| v.as_i64()) == Some(1) {
                        if let Some(prod) = json.get("product") {
                            let name = prod
                                .get("product_name_th")
                                .or_else(|| prod.get("product_name"))
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .trim()
                                .to_string();
                            if !name.is_empty() {
                                lookup.tier = BarcodeLookupTier::OpenFoodFacts;
                                lookup.suggestion = Some(BarcodeLookupSuggestionDto {
                                    item_name: name,
                                    brand: prod
                                        .get("brands")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string),
                                    quantity_label: prod
                                        .get("quantity")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string),
                                    unit_name: None,
                                    category_hint: prod
                                        .get("categories")
                                        .and_then(|v| v.as_str())
                                        .map(|s| s.split(',').next().unwrap_or("").trim().to_string()),
                                    image_url: prod
                                        .get("image_front_small_url")
                                        .and_then(|v| v.as_str())
                                        .map(str::to_string),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

    Json(lookup).into_response()
}

async fn staff_my_drafts_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
) -> Response {
    let locale = state.resolve_locale(&headers);
    let (device, _) = match require_paired_device(&state, &headers, locale) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let drafts: Vec<_> = state
        .engine
        .list_staff_drafts(Some(StaffDraftFilter {
            status: None,
            device_id: Some(device.device_id),
            image_url_prefix: Some("/staff-api/draft-image/".to_string()),
        }))
        .unwrap_or_default()
        .into_iter()
        .take(50)
        .collect();
    Json(serde_json::json!({ "drafts": drafts })).into_response()
}

async fn staff_submit_draft_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
    Json(mut body): Json<SubmitStaffDraftInput>,
) -> Response {
    let locale = state.resolve_locale(&headers);
    if let Err(e) = state.assert_safe_post_request(&headers) {
        return staff_json_err(extract_http_status_code(&e), localize_server_message(&e, locale), None);
    }
    let (device, _) = match require_paired_device(&state, &headers, locale) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    if (state.is_ups_low_battery)() {
        return staff_json_err(
            StatusCode::SERVICE_UNAVAILABLE,
            "HTTP 503 Service Unavailable: UPS Low-Battery Read-Only Lock".to_string(),
            None,
        );
    }
    let allowed = state
        .draft_limiter
        .lock()
        .map(|mut l| l.check_and_record(&device.device_id, 45, epoch_millis_now(), 60_000, 500))
        .unwrap_or(true);
    if !allowed {
        return staff_json_err(
            StatusCode::TOO_MANY_REQUESTS,
            "HTTP 429 Too Many Requests".to_string(),
            None,
        );
    }

    body.outlet_id = Some(state.active_outlet_id());
    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .unwrap_or(BusinessProfile::Hybrid);
    let all_cats = state.ipc.list_categories().unwrap_or_default();
    let has_const = all_cats.iter().any(|c| c.id.starts_with("CAT-CONST-"));
    let valid_cat_ids: HashSet<String> = all_cats
        .into_iter()
        .filter(|c| is_server_category_in_profile(c, active_profile, "WAREHOUSE", has_const))
        .map(|c| c.id)
        .collect();

    if !body.category_id.trim().is_empty() && !valid_cat_ids.contains(body.category_id.trim()) {
        return staff_json_err(
            StatusCode::BAD_REQUEST,
            "HTTP 400 Bad Request: หมวดหมู่สินค้าไม่อยู่ในโหมดร้านค้าปัจจุบัน".to_string(),
            None,
        );
    }

    match state.engine.submit_staff_draft(&device, body) {
        Ok(draft) => (
            StatusCode::CREATED,
            Json(serde_json::json!({ "ok": true, "draft": draft })),
        )
            .into_response(),
        Err(e) => staff_json_err(extract_http_status_code(&e), localize_server_message(&e, locale), None),
    }
}

async fn staff_product_image_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
    AxumPath(raw_filename): AxumPath<String>,
) -> Response {
    let locale = state.resolve_locale(&headers);
    if let Err(resp) = require_paired_device(&state, &headers, locale) {
        return resp;
    }
    let Some(decoded) = percent_decode_uri_component(&raw_filename) else {
        return staff_json_err(StatusCode::BAD_REQUEST, "Invalid image filename".to_string(), None);
    };
    let img_map = state.media.get_product_images_map();
    if !img_map.values().any(|f| f == &decoded) {
        return staff_json_err(StatusCode::NOT_FOUND, "Image not found".to_string(), None);
    }
    match state.media.read_image_file_safely(&decoded) {
        Ok((bytes, mime)) => (
            StatusCode::OK,
            [
                ("content-type", mime),
                ("cache-control", "private, max-age=3600"),
                ("x-content-type-options", "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => staff_json_err(extract_http_status_code(&e), e, None),
    }
}

async fn staff_draft_image_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    headers: HeaderMap,
    AxumPath(raw_draft_id): AxumPath<String>,
) -> Response {
    let locale = state.resolve_locale(&headers);
    let (device, _) = match require_paired_device(&state, &headers, locale) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let draft_id = percent_decode_uri_component(&raw_draft_id).unwrap_or(raw_draft_id);
    let draft = state.engine.get_staff_draft_by_id(&draft_id, None).ok().flatten();
    if draft
        .as_ref()
        .map(|d| d.submitted_by_device_id.as_str())
        != Some(device.device_id.as_str())
    {
        return staff_json_err(StatusCode::NOT_FOUND, "Draft image not found".to_string(), None);
    }
    match state.engine.read_staff_pending_draft_image(&draft_id) {
        Ok(Some(img)) => (
            StatusCode::OK,
            [
                ("content-type", img.mime),
                ("cache-control", "private, no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            img.bytes,
        )
            .into_response(),
        _ => staff_json_err(StatusCode::NOT_FOUND, "Draft image not found".to_string(), None),
    }
}

async fn staff_fallback_handler(
    State(state): State<Arc<StaffScannerInnerState>>,
    req: Request<Body>,
) -> Response {
    let locale = state.resolve_locale(req.headers());
    let path = req.uri().path();
    let lower = path.to_ascii_lowercase();
    if lower == "/api" || lower.starts_with("/api/") {
        return staff_json_err(
            StatusCode::FORBIDDEN,
            localize_server_message(
                "HTTP 403 Forbidden: POS/Admin APIs are isolated and unreachable from Staff LAN port.",
                locale,
            ),
            None,
        );
    }
    let method: &Method = req.method();
    staff_json_err(
        StatusCode::NOT_FOUND,
        format!("Not Found: {method} {path}"),
        None,
    )
}
