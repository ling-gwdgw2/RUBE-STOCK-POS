#![recursion_limit = "256"]

//! RUBE-STOCK-POS v4.0 Pure-Rust Application Server (`rube-app-server`).
//!
//! Exports the complete Axum router, `AppState`, Dual-KEK SQLCipher bootstrapper,
//! on-demand Guest QR (`:4174`) & Staff Scanner TLS (`:4175`) listeners, Cloud Companion
//! outbound worker, and Ed25519 Auto-Update verifier.
//!
//! Consumed by BOTH:
//! - `rube-pos-headless` (standalone Linux/Windows TCP server & Vite dev backend)
//! - `src-tauri` (zero-TCP in-process `rubeipc://` desktop application shell)

pub mod api_contracts;
pub mod assets;
pub mod auth_rbac;
pub mod auto_update;
pub mod cloud_sync;
pub mod cluster_mtls_listener;
pub mod error_i18n;
pub mod guest_qr_listener;
pub mod media_usb_reports;
pub mod network_util;
pub mod routes;
pub mod staff_scanner_listener;
pub mod state;

pub use routes::build_core_pos_router;
pub use state::{AppServerOptions, AppState};

use axum::extract::State;
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{Html, IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_core_engine::db::keyring::DualKekKeystoreManager;
use rube_core_engine::db::platform_sealer::{
    KeystoreError, OsPlatformSecretSealer, PlatformSecretSealer,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::CoreEngine;
use serde::Deserialize;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use subtle::ConstantTimeEq;
use tokio::net::TcpListener;
use tokio_util::sync::CancellationToken;

/// Structured error returned when opening or initializing the SQLCipher Dual-KEK Keystore.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum KeystoreBootstrapError {
    /// Slot 1 (`dpapi_slot` / Unix machine seal) failed to unseal — typically hardware swap or OS reinstall.
    /// Recovery requires Slot 2 (`argon2_recovery_slot`) via the owner recovery passphrase.
    PlatformUnsealFailed(String),
    /// Provided owner recovery passphrase could not unseal Slot 2 (`argon2_recovery_slot`).
    RecoveryUnsealFailed(String),
    /// Any other I/O, migration, or SQLCipher initialization error.
    Other(String),
}

impl std::fmt::Display for KeystoreBootstrapError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::PlatformUnsealFailed(m) => write!(f, "Keystore morning boot unseal failed: {m}"),
            Self::RecoveryUnsealFailed(m) => write!(f, "Keystore disaster recovery failed: {m}"),
            Self::Other(m) => write!(f, "{m}"),
        }
    }
}

impl std::error::Error for KeystoreBootstrapError {}

/// Generates a 24-character human-readable recovery passphrase (`RUBE-XXXX-XXXX-XXXX-XXXX-XXXX`).
pub fn generate_recovery_passphrase_formatted() -> Result<String, String> {
    const ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let mut raw = [0u8; 20];
    getrandom::getrandom(&mut raw).map_err(|e| format!("CSPRNG error: {e}"))?;
    let chars: Vec<char> = raw
        .iter()
        .map(|b| ALPHABET[(b & 0x1f) as usize] as char)
        .collect();
    let mut groups = vec!["RUBE".to_string()];
    for chunk in chars.chunks(4) {
        groups.push(chunk.iter().collect());
    }
    Ok(groups.join("-"))
}

/// Opens (or initializes on first boot) the SQLCipher 4.x `CoreEngine` using the real
/// OS Dual-KEK Keystore (`keystore.manifest.json` + Win32 DPAPI / Unix machine-key seal).
///
/// When `recovery_passphrase` is `Some(...)` and `keystore_manifest_path` already exists,
/// unlocks the DEK from Slot 2 (`argon2_recovery_slot`), verifies it opens `db_path` cleanly,
/// and automatically re-seals Slot 1 to the current OS / replacement hardware.
pub fn bootstrap_sqlcipher_engine_with_keystore_or_recovery(
    db_path: &Path,
    keystore_manifest_path: &Path,
    reader_count: usize,
    profile: PoolMemoryProfile,
    recovery_passphrase: Option<&str>,
) -> Result<(Arc<CoreEngine>, Option<String>), KeystoreBootstrapError> {
    let state_dir = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    std::fs::create_dir_all(state_dir)
        .map_err(|e| KeystoreBootstrapError::Other(format!("Failed to create state dir: {e}")))?;

    let sealer = Arc::new(OsPlatformSecretSealer::new(state_dir.to_path_buf()));
    let recovery_trimmed = recovery_passphrase
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (dek_hex, fresh_recovery_key) = if keystore_manifest_path.exists() {
        if let Some(pass) = recovery_trimmed {
            let dek = DualKekKeystoreManager::unlock_with_recovery_passphrase_and_reseal(
                keystore_manifest_path,
                pass,
                sealer.as_ref(),
            )
            .map_err(|e| match e {
                KeystoreError::RecoveryUnsealFailed
                | KeystoreError::PassphraseTooShort
                | KeystoreError::DekFingerprintMismatch => {
                    KeystoreBootstrapError::RecoveryUnsealFailed(e.to_string())
                }
                other => KeystoreBootstrapError::Other(format!(
                    "Keystore disaster recovery failed: {other}"
                )),
            })?;
            (dek, None)
        } else {
            let dek = DualKekKeystoreManager::unlock_unattended_boot(
                keystore_manifest_path,
                sealer.as_ref(),
            )
            .map_err(|e| match e {
                KeystoreError::PlatformUnsealFailed(msg) => {
                    KeystoreBootstrapError::PlatformUnsealFailed(msg)
                }
                other => KeystoreBootstrapError::Other(format!(
                    "Keystore morning boot unseal failed: {other}"
                )),
            })?;
            (dek, None)
        }
    } else {
        let recovery_pass = match recovery_trimmed {
            Some(p) if p.chars().count() >= 12 => p.to_string(),
            Some(_) => {
                return Err(KeystoreBootstrapError::RecoveryUnsealFailed(
                    KeystoreError::PassphraseTooShort.to_string(),
                ));
            }
            None => generate_recovery_passphrase_formatted()
                .map_err(KeystoreBootstrapError::Other)?,
        };
        let (dek, _manifest) = DualKekKeystoreManager::initialize_dual_kek_manifest(
            keystore_manifest_path,
            "POS-TERM-01",
            &recovery_pass,
            sealer.as_ref(),
        )
        .map_err(|e| {
            KeystoreBootstrapError::Other(format!("Keystore initialization failed: {e}"))
        })?;
        (dek, Some(recovery_pass))
    };

    let engine = CoreEngine::open(db_path, dek_hex.as_str(), reader_count, profile, sealer)
        .map_err(KeystoreBootstrapError::Other)?;
    Ok((Arc::new(engine), fresh_recovery_key))
}

/// Convenience wrapper for unattended morning boot (Slot 1).
pub fn bootstrap_sqlcipher_engine_with_keystore(
    db_path: &Path,
    keystore_manifest_path: &Path,
    reader_count: usize,
    profile: PoolMemoryProfile,
) -> Result<(Arc<CoreEngine>, Option<String>), String> {
    bootstrap_sqlcipher_engine_with_keystore_or_recovery(
        db_path,
        keystore_manifest_path,
        reader_count,
        profile,
        None,
    )
    .map_err(|e| e.to_string())
}

/// Performs verified hardware-swap Disaster Recovery (Slot 2 -> SQLCipher decryption check -> Slot 1 reseal).
/// Ensures the unlocked DEK actually decrypts `db_path` before reporting success.
pub fn recover_and_reseal_sqlcipher_keystore(
    db_path: &Path,
    keystore_manifest_path: &Path,
    owner_recovery_passphrase: &str,
) -> Result<String, KeystoreBootstrapError> {
    let pass = owner_recovery_passphrase.trim();
    if pass.chars().count() < 12 {
        return Err(KeystoreBootstrapError::RecoveryUnsealFailed(
            "Recovery passphrase must be at least 12 characters".to_string(),
        ));
    }
    if !keystore_manifest_path.exists() {
        return Err(KeystoreBootstrapError::Other(format!(
            "keystore.manifest.json not found at {}",
            keystore_manifest_path.display()
        )));
    }
    // Verify Slot 2 unlocks DEK and opens SQLCipher BEFORE mutating Slot 1 on disk.
    let dek = DualKekKeystoreManager::verify_recovery_passphrase(keystore_manifest_path, pass)
        .map_err(|e| KeystoreBootstrapError::RecoveryUnsealFailed(e.to_string()))?;

    let state_dir = db_path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let sealer = Arc::new(OsPlatformSecretSealer::new(state_dir.to_path_buf()));
    let sealer_dyn: Arc<dyn PlatformSecretSealer> = sealer.clone();
    let engine = CoreEngine::open(
        db_path,
        dek.as_str(),
        1,
        PoolMemoryProfile::UltraLowSpec2Gb,
        sealer_dyn,
    )
    .map_err(|e| {
        KeystoreBootstrapError::Other(format!(
            "Recovered DEK could not decrypt SQLCipher database: {e}"
        ))
    })?;
    let cipher_ver = engine.cipher_version().to_string();
    let _ = engine.pool().checkpoint_wal_truncate();
    drop(engine);

    // Database decryption confirmed -> now re-seal Slot 1 to this machine's OS sealer.
    DualKekKeystoreManager::unlock_with_recovery_passphrase_and_reseal(
        keystore_manifest_path,
        pass,
        sealer.as_ref(),
    )
    .map_err(|e| KeystoreBootstrapError::Other(format!("Failed to reseal OS keystore slot: {e}")))?;

    Ok(cipher_ver)
}

#[derive(Clone)]
struct RecoveryRouterState {
    db_path: PathBuf,
    keystore_manifest_path: PathBuf,
    required_ipc_nonce: Option<String>,
    reason_detail: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecoverKeystoreRequest {
    recovery_passphrase: String,
}

fn verify_recovery_ipc_nonce(headers: &HeaderMap, expected: Option<&str>) -> bool {
    let Some(exp) = expected else {
        return true;
    };
    let Some(provided) = headers
        .get("x-rube-ipc-nonce")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
    else {
        return false;
    };
    provided.len() == exp.len() && bool::from(provided.as_bytes().ct_eq(exp.as_bytes()))
}

const KEYSTORE_RECOVERY_HTML: &str = r#"<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>RUBE-STOCK-POS v4.0 — Disaster Recovery</title>
<style>
  body { font-family: "Leelawadee UI", "Noto Sans Lao", system-ui, sans-serif; background: #0f172a; color: #f8fafc; margin: 0; display: grid; place-items: center; min-height: 100vh; }
  .card { width: min(560px, 92vw); background: #1e293b; border: 1px solid #334155; border-radius: 16px; padding: 28px; box-shadow: 0 24px 60px rgba(0,0,0,.45); }
  h1 { margin: 0 0 8px; font-size: 20px; color: #f8fafc; }
  p { margin: 0 0 16px; font-size: 14px; line-height: 1.55; color: #cbd5e1; }
  label { display: block; font-size: 13px; font-weight: 600; margin: 14px 0 6px; color: #e2e8f0; }
  input[type="password"], input[type="text"], input[type="file"] { width: 100%; box-sizing: border-box; padding: 11px 12px; border-radius: 10px; border: 1px solid #475569; background: #0f172a; color: #f8fafc; font-size: 14px; }
  button { margin-top: 16px; width: 100%; padding: 12px 16px; border: 0; border-radius: 10px; background: #10b981; color: #052e16; font-weight: 700; font-size: 15px; cursor: pointer; }
  button:disabled { opacity: .6; cursor: not-allowed; }
  .msg { margin-top: 14px; padding: 11px 13px; border-radius: 10px; font-size: 13px; display: none; white-space: pre-wrap; }
  .msg.err { display: block; background: #450a0a; border: 1px solid #ef4444; color: #fecaca; }
  .msg.ok { display: block; background: #052e16; border: 1px solid #22c55e; color: #bbf7d0; }
  .meta { font-size: 12px; color: #94a3b8; margin-top: 12px; word-break: break-all; }
</style>
</head>
<body>
  <main class="card">
    <h1>กู้คืนฐานข้อมูลเข้ารหัส (Dual-KEK Hardware Recovery)</h1>
    <p>ตรวจพบการเปลี่ยนเครื่องหรือรีเซ็ตระบบปฏิบัติการ — กรุณากรอกรหัสกู้คืน (Recovery Passphrase) อย่างน้อย 12 ตัวอักษร หรือเลือกไฟล์ <code>RUBE-POS-RECOVERY-KIT-*.json</code> เพื่อปลดล็อก SQLCipher และผูกสิทธิ์กับเครื่องใหม่</p>
    <label for="kitFile">เลือกไฟล์ Recovery Kit JSON (ไม่บังคับ)</label>
    <input id="kitFile" type="file" accept=".json,application/json" />
    <label for="pass">รหัสกู้คืน (Owner Recovery Passphrase)</label>
    <input id="pass" type="password" autocomplete="off" placeholder="RUBE-XXXX-XXXX-XXXX-XXXX-XXXX" />
    <button id="recoverBtn" type="button">ปลดล็อกและผูกสิทธิ์กับเครื่องใหม่ (Unlock &amp; Reseal)</button>
    <div id="statusMsg" class="msg"></div>
    <div id="metaInfo" class="meta"></div>
  </main>
  <script src="/recovery.js"></script>
</body>
</html>"#;

const KEYSTORE_RECOVERY_JS: &str = r#"(function(){
  var kitFile = document.getElementById('kitFile');
  var passEl = document.getElementById('pass');
  var btn = document.getElementById('recoverBtn');
  var msg = document.getElementById('statusMsg');
  var meta = document.getElementById('metaInfo');
  var apiBase = window.__RUBE_API_BASE__ || '';
  var nonce = window.__RUBE_IPC_NONCE__ || '';
  function show(text, ok) {
    msg.textContent = text;
    msg.className = 'msg ' + (ok ? 'ok' : 'err');
  }
  fetch(apiBase + '/api/system/recovery-status', {
    headers: nonce ? { 'X-Rube-Ipc-Nonce': nonce } : {}
  }).then(function(r){ return r.json(); }).then(function(d){
    if (d && d.keystoreManifestPath) {
      meta.textContent = 'DB: ' + d.dbPath + ' | Manifest: ' + d.keystoreManifestPath;
    }
  }).catch(function(){});
  kitFile.addEventListener('change', function(){
    var f = kitFile.files && kitFile.files[0];
    if (!f) return;
    var reader = new FileReader();
    reader.onload = function(){
      try {
        var parsed = JSON.parse(String(reader.result || '{}'));
        if (parsed && typeof parsed.recoveryPassphrase === 'string' && parsed.recoveryPassphrase.trim().length >= 12) {
          passEl.value = parsed.recoveryPassphrase.trim();
          show('อ่านรหัสกู้คืนจากไฟล์ Recovery Kit แล้ว กดปุ่มเพื่อปลดล็อกได้เลย', true);
        } else {
          show('ไฟล์ Recovery Kit ไม่มีรหัสกู้คืนที่ถูกต้อง (ต้องมีอย่างน้อย 12 ตัวอักษร)', false);
        }
      } catch (e) {
        show('ไม่สามารถอ่านไฟล์ JSON ได้: ' + e, false);
      }
    };
    reader.readAsText(f);
  });
  btn.addEventListener('click', function(){
    var pass = (passEl.value || '').trim();
    if (pass.length < 12) {
      show('รหัสกู้คืนต้องมีความยาวอย่างน้อย 12 ตัวอักษร', false);
      return;
    }
    btn.disabled = true;
    show('กำลังตรวจสอบ Argon2id และผูกสิทธิ์ Win32 DPAPI / OS Keyring...', true);
    fetch(apiBase + '/api/system/recover-keystore', {
      method: 'POST',
      headers: Object.assign({ 'Content-Type': 'application/json' }, nonce ? { 'X-Rube-Ipc-Nonce': nonce } : {}),
      body: JSON.stringify({ recoveryPassphrase: pass })
    }).then(function(r){
      return r.json().then(function(data){ return { ok: r.ok, data: data }; });
    }).then(function(res){
      if (res.ok && res.data && res.data.ok) {
        show('ปลดล็อก SQLCipher (' + (res.data.cipherVersion || '4.x') + ') และผูกสิทธิ์เครื่องใหม่สำเร็จแล้ว! กรุณาปิดหน้าต่างนี้แล้วเปิดโปรแกรม RUBE-STOCK-POS ใหม่อีกครั้ง', true);
      } else {
        btn.disabled = false;
        show((res.data && res.data.error) || 'รหัสกู้คืนไม่ถูกต้อง กรุณาตรวจสอบอีกครั้ง', false);
      }
    }).catch(function(err){
      btn.disabled = false;
      show('เกิดข้อผิดพลาดในการเชื่อมต่อ IPC: ' + err, false);
    });
  });
})();"#;

/// Builds a minimal, self-contained in-memory Axum router for Hardware-Swap Keystore Recovery
/// (mounted by `src-tauri` over `rubeipc://` when Slot 1 OS unseal fails on a replacement PC).
pub fn build_keystore_recovery_router(
    db_path: PathBuf,
    keystore_manifest_path: PathBuf,
    required_ipc_nonce: Option<String>,
    reason_detail: String,
) -> Router {
    let st = RecoveryRouterState {
        db_path,
        keystore_manifest_path,
        required_ipc_nonce,
        reason_detail,
    };

    async fn page_handler() -> Html<&'static str> {
        Html(KEYSTORE_RECOVERY_HTML)
    }

    async fn js_handler() -> Response {
        (
            StatusCode::OK,
            [(header::CONTENT_TYPE, "application/javascript; charset=utf-8")],
            KEYSTORE_RECOVERY_JS,
        )
            .into_response()
    }

    async fn status_handler(
        State(st): State<RecoveryRouterState>,
        headers: HeaderMap,
    ) -> Response {
        if !verify_recovery_ipc_nonce(&headers, st.required_ipc_nonce.as_deref()) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Invalid or missing X-Rube-Ipc-Nonce" })),
            )
                .into_response();
        }
        (
            StatusCode::OK,
            Json(serde_json::json!({
                "mode": "KEYSTORE_RECOVERY",
                "dbPath": st.db_path.display().to_string(),
                "keystoreManifestPath": st.keystore_manifest_path.display().to_string(),
                "reason": st.reason_detail,
            })),
        )
            .into_response()
    }

    async fn recover_handler(
        State(st): State<RecoveryRouterState>,
        headers: HeaderMap,
        Json(body): Json<RecoverKeystoreRequest>,
    ) -> Response {
        if !verify_recovery_ipc_nonce(&headers, st.required_ipc_nonce.as_deref()) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({ "error": "Invalid or missing X-Rube-Ipc-Nonce" })),
            )
                .into_response();
        }
        match recover_and_reseal_sqlcipher_keystore(
            &st.db_path,
            &st.keystore_manifest_path,
            &body.recovery_passphrase,
        ) {
            Ok(cipher_version) => (
                StatusCode::OK,
                Json(serde_json::json!({
                    "ok": true,
                    "cipherVersion": cipher_version,
                    "resealed": true,
                })),
            )
                .into_response(),
            Err(KeystoreBootstrapError::RecoveryUnsealFailed(msg)) => (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("รหัสกู้คืนไม่ถูกต้อง (Recovery Passphrase Invalid): {msg}"),
                })),
            )
                .into_response(),
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": err.to_string(),
                })),
            )
                .into_response(),
        }
    }

    Router::new()
        .route("/", get(page_handler))
        .route("/recovery", get(page_handler))
        .route("/recovery.js", get(js_handler))
        .route("/api/system/recovery-status", get(status_handler))
        .route("/api/system/recover-keystore", post(recover_handler))
        .with_state(st)
}

/// Starts a TCP HTTP server serving `build_core_pos_router(state)` until `cancel` triggers.
pub async fn serve_core_http_tcp(
    state: Arc<AppState>,
    listen_addr: &str,
    cancel: CancellationToken,
) -> Result<std::net::SocketAddr, String> {
    let listener = TcpListener::bind(listen_addr)
        .await
        .map_err(|e| format!("Failed to bind POS HTTP server on {listen_addr}: {e}"))?;
    let bound = listener
        .local_addr()
        .map_err(|e| format!("Failed to query local_addr: {e}"))?;
    let router = build_core_pos_router(Arc::clone(&state));
    state.sync_background_services().await;

    let shutdown_state = Arc::clone(&state);
    axum::serve(listener, router)
        .with_graceful_shutdown(async move {
            cancel.cancelled().await;
            shutdown_state.shutdown().await;
        })
        .await
        .map_err(|e| format!("Axum HTTP server error: {e}"))?;
    Ok(bound)
}
