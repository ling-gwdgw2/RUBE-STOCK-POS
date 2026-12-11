//! On-Demand Multi-Terminal LAN Cluster mTLS Server (`:4443`) & UDP mDNS Broadcaster
//! (`cluster_mtls_listener.rs`).
//!
//! Enforces `ARCHITECTURE.md` Section 8.2:
//! 1. **Zero-Port Standalone Default**: Does NOT bind any TCP/UDP ports in `STANDALONE_IPC_ONLY` mode.
//! 2. **On-Demand ECDSA P-256 mTLS Listener**: Starts only when `MULTI_TERMINAL_LAN_CLUSTER` is activated.
//!    - Uses the store's Internal Root CA (`LanClusterCoordinator::ensure_leader_tls_identity`)
//!    - Wraps TLS handshakes in a 5-second timeout (Slowloris defense)
//!    - Allows initial bootstrap pairing at `POST /cluster-api/pair` via single-use 6-digit CSPRNG PIN
//!    - Requires a CA-signed client certificate whose SHA-256 DER fingerprint is pinned in SQLCipher
//!      `pos_terminals` for all operational routes (`/cluster-api/status`, `/cluster-api/kds-sync`,
//!      `/cluster-api/replicate`, `/cluster-api/heartbeat`).
//! 3. **Zero-Trust Route Isolation**: Rejects any non-`/cluster-api/*` path (e.g. `/api/bootstrap`) with HTTP 403.
//! 4. **Real UDP mDNS Broadcaster**: Periodically announces `_rube-pos._tcp.local.` to `224.0.0.251:5353`.

use crate::network_util::{detect_lan_ipv4_addresses, SlidingWindowRateLimiter};
use axum::body::Body;
use axum::extract::{ConnectInfo, Extension, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use hyper::service::service_fn;
use hyper_util::rt::{TokioExecutor, TokioIo};
use hyper_util::server::conn::auto::Builder as HyperAutoBuilder;
use rube_cluster_gateway::mdns_discovery::build_mdns_dns_sd_announcement_wire_packet;
use rube_cluster_gateway::mtls_ca::sha256_der_hex;
use rube_cluster_gateway::{
    LanClusterCoordinator, LocalIpcBridge, PairFollowerTerminalInput,
};
use rube_core_engine::repositories::epoch_millis_now;
use rustls::pki_types::{CertificateDer, PrivateKeyDer};
use rustls::server::WebPkiClientVerifier;
use rustls::RootCertStore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Cursor;
use std::net::SocketAddr;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tokio::net::{TcpListener, UdpSocket};
use tokio::task::JoinHandle;
use tokio_rustls::TlsAcceptor;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

const MDNS_MULTICAST_ADDR: &str = "224.0.0.251:5353";
const TLS_HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone)]
struct PeerClientCertFingerprint(Option<String>);

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterMtlsListenerStatus {
    pub running: bool,
    pub bound_port: u16,
    pub bind_host: String,
    pub ca_cert_pem: Option<String>,
    pub ca_fingerprint_sha256: Option<String>,
    pub mdns_active: bool,
    pub mdns_broadcast_count: u64,
    pub last_error: Option<String>,
}

struct RunningClusterMtlsServer {
    bound_port: u16,
    bind_host: String,
    cancel: CancellationToken,
    tcp_task: JoinHandle<()>,
    mdns_task: JoinHandle<()>,
}

struct ClusterMtlsInnerState {
    coordinator: Arc<LanClusterCoordinator>,
    ipc: Arc<LocalIpcBridge>,
    is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    pair_limiter: Mutex<SlidingWindowRateLimiter>,
    bound_port: Mutex<u16>,
    bind_host: Mutex<String>,
    ca_cert_pem: Mutex<Option<String>>,
    ca_fingerprint_sha256: Mutex<Option<String>>,
    mdns_active: Mutex<bool>,
    mdns_broadcast_count: AtomicU64,
    last_error: Mutex<Option<String>>,
}

pub struct ClusterMtlsListenerManager {
    inner: Arc<ClusterMtlsInnerState>,
    running: tokio::sync::Mutex<Option<RunningClusterMtlsServer>>,
}

fn build_cluster_mtls_acceptor(
    server_cert_pem: &str,
    server_key_pem: &str,
    ca_cert_pem: &str,
) -> Result<TlsAcceptor, String> {
    let mut cert_reader = Cursor::new(server_cert_pem.as_bytes());
    let server_certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cert_reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Cluster server cert PEM parse error: {e}"))?;
    if server_certs.is_empty() {
        return Err("Cluster server cert PEM contained no certificates".to_string());
    }

    let mut key_reader = Cursor::new(server_key_pem.as_bytes());
    let server_key: PrivateKeyDer<'static> = rustls_pemfile::private_key(&mut key_reader)
        .map_err(|e| format!("Cluster server key PEM parse error: {e}"))?
        .ok_or_else(|| "Cluster server key PEM contained no private key".to_string())?;

    let mut ca_reader = Cursor::new(ca_cert_pem.as_bytes());
    let ca_certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut ca_reader)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| format!("Cluster CA cert PEM parse error: {e}"))?;
    let mut root_store = RootCertStore::empty();
    for ca_der in ca_certs {
        root_store
            .add(ca_der)
            .map_err(|e| format!("Failed to add Cluster CA to trust store: {e}"))?;
    }

    // `allow_unauthenticated()` permits `/cluster-api/pair` (6-digit CSPRNG PIN bootstrap);
    // all operational `/cluster-api/*` endpoints enforce DB-pinned client cert verification.
    let client_verifier = WebPkiClientVerifier::builder(Arc::new(root_store))
        .allow_unauthenticated()
        .build()
        .map_err(|e| format!("Failed to construct mTLS WebPkiClientVerifier: {e}"))?;

    let server_cfg = rustls::ServerConfig::builder()
        .with_client_cert_verifier(client_verifier)
        .with_single_cert(server_certs, server_key)
        .map_err(|e| format!("Cluster mTLS ServerConfig error: {e}"))?;

    Ok(TlsAcceptor::from(Arc::new(server_cfg)))
}

impl ClusterMtlsListenerManager {
    pub fn new(
        coordinator: Arc<LanClusterCoordinator>,
        ipc: Arc<LocalIpcBridge>,
        is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self {
            inner: Arc::new(ClusterMtlsInnerState {
                coordinator,
                ipc,
                is_ups_low_battery,
                pair_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                bound_port: Mutex::new(0),
                bind_host: Mutex::new(String::new()),
                ca_cert_pem: Mutex::new(None),
                ca_fingerprint_sha256: Mutex::new(None),
                mdns_active: Mutex::new(false),
                mdns_broadcast_count: AtomicU64::new(0),
                last_error: Mutex::new(None),
            }),
            running: tokio::sync::Mutex::new(None),
        }
    }

    pub fn get_status(&self) -> ClusterMtlsListenerStatus {
        let port = self.inner.bound_port.lock().map(|g| *g).unwrap_or(0);
        ClusterMtlsListenerStatus {
            running: port > 0,
            bound_port: port,
            bind_host: self
                .inner
                .bind_host
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default(),
            ca_cert_pem: self
                .inner
                .ca_cert_pem
                .lock()
                .ok()
                .and_then(|g| g.clone()),
            ca_fingerprint_sha256: self
                .inner
                .ca_fingerprint_sha256
                .lock()
                .ok()
                .and_then(|g| g.clone()),
            mdns_active: self.inner.mdns_active.lock().map(|g| *g).unwrap_or(false),
            mdns_broadcast_count: self.inner.mdns_broadcast_count.load(Ordering::Relaxed),
            last_error: self.inner.last_error.lock().ok().and_then(|g| g.clone()),
        }
    }

    pub async fn start_if_needed(
        &self,
        bind_host: &str,
        port: u16,
    ) -> Result<ClusterMtlsListenerStatus, String> {
        {
            let guard = self.running.lock().await;
            if guard.is_some() {
                return Ok(self.get_status());
            }
        }

        let lan_ips = detect_lan_ipv4_addresses();
        let primary_lan_ip = lan_ips
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let (leader_cert, ca_fp) = self
            .inner
            .coordinator
            .ensure_leader_tls_identity(&lan_ips)?;
        let acceptor = build_cluster_mtls_acceptor(
            &leader_cert.cert_pem,
            &leader_cert.private_key_pem,
            &leader_cert.ca_cert_pem,
        )?;

        let clean_host = if bind_host.trim().is_empty() {
            "0.0.0.0"
        } else {
            bind_host.trim()
        };
        let addr_str = format!("{clean_host}:{port}");
        let listener = TcpListener::bind(&addr_str).await.map_err(|e| {
            let msg = format!("Failed to bind Cluster mTLS listener on {addr_str}: {e}");
            if let Ok(mut le) = self.inner.last_error.lock() {
                *le = Some(msg.clone());
            }
            msg
        })?;
        let actual_port = listener.local_addr().map(|a| a.port()).unwrap_or(port);

        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = actual_port;
        }
        if let Ok(mut bh) = self.inner.bind_host.lock() {
            *bh = clean_host.to_string();
        }
        if let Ok(mut ca_p) = self.inner.ca_cert_pem.lock() {
            *ca_p = Some(leader_cert.ca_cert_pem.clone());
        }
        if let Ok(mut fp) = self.inner.ca_fingerprint_sha256.lock() {
            *fp = Some(ca_fp);
        }
        if let Ok(mut le) = self.inner.last_error.lock() {
            *le = None;
        }

        let router = build_cluster_mtls_router(Arc::clone(&self.inner));
        let cancel = CancellationToken::new();

        // 1. Real mTLS HTTPS/1.1 listener task with 5s handshake timeout
        let tcp_cancel = cancel.clone();
        let tcp_inner = Arc::clone(&self.inner);
        let tcp_task = tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tcp_cancel.cancelled() => break,
                    accepted = listener.accept() => {
                        let Ok((stream, peer_addr)) = accepted else { continue };
                        let app = router.clone();
                        let tls_acc = acceptor.clone();
                        tokio::spawn(async move {
                            let handshake = tokio::time::timeout(
                                TLS_HANDSHAKE_TIMEOUT,
                                tls_acc.accept(stream),
                            )
                            .await;
                            let Ok(Ok(tls_stream)) = handshake else {
                                return;
                            };
                            let peer_cert_fp = tls_stream
                                .get_ref()
                                .1
                                .peer_certificates()
                                .and_then(|certs| certs.first())
                                .map(|c| sha256_der_hex(c.as_ref()));

                            let hyper_svc = service_fn(move |mut req: hyper::Request<hyper::body::Incoming>| {
                                let app_svc = app.clone();
                                let cert_ext = PeerClientCertFingerprint(peer_cert_fp.clone());
                                req.extensions_mut().insert(ConnectInfo(peer_addr));
                                req.extensions_mut().insert(cert_ext);
                                async move {
                                    let mapped = req.map(Body::new);
                                    app_svc.oneshot(mapped).await
                                }
                            });
                            let io = TokioIo::new(tls_stream);
                            let _ = HyperAutoBuilder::new(TokioExecutor::new())
                                .serve_connection(io, hyper_svc)
                                .await;
                        });
                    }
                }
            }
            if let Ok(mut bp) = tcp_inner.bound_port.lock() {
                *bp = 0;
            }
        });

        // 2. Periodic UDP mDNS DNS-SD broadcaster (`_rube-pos._tcp.local.` -> 224.0.0.251:5353)
        let mdns_cancel = cancel.clone();
        let mdns_inner = Arc::clone(&self.inner);
        let mdns_task = tokio::spawn(async move {
            let sock = match UdpSocket::bind("0.0.0.0:0").await {
                Ok(s) => s,
                Err(_) => return,
            };
            let _ = sock.set_multicast_ttl_v4(4);
            if let Ok(mut active) = mdns_inner.mdns_active.lock() {
                *active = true;
            }
            let mut interval = tokio::time::interval(Duration::from_secs(15));
            interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
            loop {
                tokio::select! {
                    _ = mdns_cancel.cancelled() => break,
                    _ = interval.tick() => {
                        let adv = mdns_inner
                            .coordinator
                            .build_mdns_leader_advertisement(&primary_lan_ip, actual_port);
                        let leader_id = mdns_inner.coordinator.get_terminal_id();
                        let wire = build_mdns_dns_sd_announcement_wire_packet(
                            &adv.service_type,
                            &leader_id,
                            &adv.ip_address,
                            adv.port,
                            &adv.txt_records,
                        );
                        if sock.send_to(&wire, MDNS_MULTICAST_ADDR).await.is_ok() {
                            mdns_inner.mdns_broadcast_count.fetch_add(1, Ordering::Relaxed);
                        }
                    }
                }
            }
            if let Ok(mut active) = mdns_inner.mdns_active.lock() {
                *active = false;
            }
        });

        let mut guard = self.running.lock().await;
        *guard = Some(RunningClusterMtlsServer {
            bound_port: actual_port,
            bind_host: clean_host.to_string(),
            cancel,
            tcp_task,
            mdns_task,
        });
        drop(guard);

        Ok(self.get_status())
    }

    pub async fn stop(&self) {
        let mut guard = self.running.lock().await;
        if let Some(srv) = guard.take() {
            let _ = (srv.bound_port, srv.bind_host);
            srv.cancel.cancel();
            let _ = tokio::time::timeout(Duration::from_secs(2), srv.tcp_task).await;
            let _ = tokio::time::timeout(Duration::from_secs(2), srv.mdns_task).await;
        }
        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = 0;
        }
        if let Ok(mut active) = self.inner.mdns_active.lock() {
            *active = false;
        }
    }
}

fn build_cluster_mtls_router(inner: Arc<ClusterMtlsInnerState>) -> Router {
    Router::new()
        .route("/cluster-api/pair", post(cluster_pair_handler))
        .route("/cluster-api/status", get(cluster_peer_status_handler))
        .route("/cluster-api/kds-sync", get(cluster_kds_sync_handler))
        .route("/cluster-api/replicate", get(cluster_replicate_handler))
        .route("/cluster-api/heartbeat", post(cluster_heartbeat_handler))
        .fallback(zero_trust_403_handler)
        .with_state(inner)
}

async fn zero_trust_403_handler() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({
            "error": "HTTP 403 Forbidden: Zero-trust LAN cluster isolation — only /cluster-api/* routes are exposed on :4443"
        })),
    )
        .into_response()
}

fn require_pinned_mtls_peer(
    state: &ClusterMtlsInnerState,
    cert_ext: Option<&PeerClientCertFingerprint>,
) -> Result<(String, String, String), Response> {
    let Some(fp) = cert_ext.and_then(|c| c.0.as_deref()) else {
        return Err((
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({
                "error": "HTTP 401 Unauthorized: mTLS client certificate is required"
            })),
        )
            .into_response());
    };
    match state.coordinator.verify_paired_client_cert_fingerprint(fp) {
        Ok(Some((terminal_id, role))) => Ok((terminal_id, role, fp.to_string())),
        Ok(None) => Err((
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": "HTTP 403 Forbidden: Client certificate fingerprint is not paired/active in this outlet"
            })),
        )
            .into_response()),
        Err(e) => Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response()),
    }
}

async fn cluster_pair_handler(
    State(state): State<Arc<ClusterMtlsInnerState>>,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    Json(mut body): Json<PairFollowerTerminalInput>,
) -> Response {
    if (state.is_ups_low_battery)() {
        return (
            StatusCode::LOCKED,
            Json(serde_json::json!({
                "error": "HTTP 423 Locked: UPS Low-Battery Read-Only Lock active"
            })),
        )
            .into_response();
    }
    let ip_key = peer.ip().to_string();
    let allowed = state
        .pair_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip_key, 10, epoch_millis_now(), 60_000, 200))
        .unwrap_or(true);
    if !allowed {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({
                "error": "HTTP 429 Too Many Requests: Cluster pairing rate limit exceeded"
            })),
        )
            .into_response();
    }
    if body.ip_address.trim().is_empty() {
        body.ip_address = ip_key;
    }
    match state.coordinator.pair_follower_terminal_with_pin(body) {
        Ok(cert) => (StatusCode::OK, Json(serde_json::json!({ "ok": true, "certificate": cert })))
            .into_response(),
        Err(e) => {
            let status = if e.contains("HTTP 423") {
                StatusCode::LOCKED
            } else if e.contains("HTTP 403") {
                StatusCode::FORBIDDEN
            } else if e.contains("HTTP 401") {
                StatusCode::UNAUTHORIZED
            } else {
                StatusCode::BAD_REQUEST
            };
            (status, Json(serde_json::json!({ "error": e }))).into_response()
        }
    }
}

async fn cluster_peer_status_handler(
    State(state): State<Arc<ClusterMtlsInnerState>>,
    cert_ext: Option<Extension<PeerClientCertFingerprint>>,
) -> Response {
    let (peer_tid, peer_role, peer_fp) =
        match require_pinned_mtls_peer(&state, cert_ext.as_ref().map(|e| &e.0)) {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "ok": true,
            "peerTerminalId": peer_tid,
            "peerRole": peer_role,
            "peerCertFingerprintSha256": peer_fp,
            "leaderTerminalId": state.coordinator.get_terminal_id(),
            "outletId": state.coordinator.outlet_id(),
            "clusterEpoch": state.coordinator.get_current_epoch(),
            "globalTxSeq": state.coordinator.get_global_tx_seq(),
            "roleState": state.coordinator.get_role_state(),
        })),
    )
        .into_response()
}

async fn cluster_kds_sync_handler(
    State(state): State<Arc<ClusterMtlsInnerState>>,
    cert_ext: Option<Extension<PeerClientCertFingerprint>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let (peer_tid, _, _) =
        match require_pinned_mtls_peer(&state, cert_ext.as_ref().map(|e| &e.0)) {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    let station = q.get("station").map(String::as_str);
    let outlet_id = state.coordinator.outlet_id();
    match state.ipc.list_kitchen_orders_all_stations(outlet_id, true) {
        Ok(mut tickets) => {
            if let Some(st_filter) = station.map(str::trim).filter(|s| !s.is_empty()) {
                tickets.retain(|t| t.station.eq_ignore_ascii_case(st_filter));
            }
            (
                StatusCode::OK,
                Json(serde_json::json!({
                    "ok": true,
                    "peerTerminalId": peer_tid,
                    "clusterEpoch": state.coordinator.get_current_epoch(),
                    "globalTxSeq": state.coordinator.get_global_tx_seq(),
                    "tickets": tickets,
                })),
            )
                .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}

async fn cluster_replicate_handler(
    State(state): State<Arc<ClusterMtlsInnerState>>,
    cert_ext: Option<Extension<PeerClientCertFingerprint>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let (peer_tid, _, _) =
        match require_pinned_mtls_peer(&state, cert_ext.as_ref().map(|e| &e.0)) {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    let since_seq = q
        .get("sinceSeq")
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(0);
    let frames = state
        .coordinator
        .get_missing_logical_tx_frames_since(since_seq);
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "ok": true,
            "peerTerminalId": peer_tid,
            "clusterEpoch": state.coordinator.get_current_epoch(),
            "globalTxSeq": state.coordinator.get_global_tx_seq(),
            "frames": frames,
        })),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClusterHeartbeatBody {
    peer_epoch: u64,
}

async fn cluster_heartbeat_handler(
    State(state): State<Arc<ClusterMtlsInnerState>>,
    cert_ext: Option<Extension<PeerClientCertFingerprint>>,
    Json(body): Json<ClusterHeartbeatBody>,
) -> Response {
    let (peer_tid, peer_role, _) =
        match require_pinned_mtls_peer(&state, cert_ext.as_ref().map(|e| &e.0)) {
            Ok(v) => v,
            Err(resp) => return resp,
        };
    // CRIT-03: Only a peer terminal pinned with role = 'LEADER' may deliver leader heartbeats
    // that trigger split-brain epoch quarantine. Followers (FOLLOWER_POS / FOLLOWER_KDS) MUST be rejected.
    if !peer_role.eq_ignore_ascii_case("LEADER") {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "error": format!(
                    "HTTP 403 Forbidden: Peer terminal '{}' with role '{}' is not permitted to issue leader heartbeats",
                    peer_tid, peer_role
                )
            })),
        )
            .into_response();
    }
    match state
        .coordinator
        .observe_peer_leader_epoch(&peer_tid, body.peer_epoch)
    {
        Ok(role_state) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "ok": true,
                "roleState": role_state,
                "clusterEpoch": state.coordinator.get_current_epoch(),
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": e })),
        )
            .into_response(),
    }
}
