//! Complete Core POS Axum Router with Security Middleware & Static UI Fallback (`routes/mod.rs`).

pub mod catalog_kds;
pub mod construction;
pub mod onboarding_bootstrap;
pub mod pos_checkout;
pub mod printer_auth;
pub mod qr_cloud_update;
pub mod shift_reports_settings;
pub mod staff_scanner;
pub mod warehouse_barcode;

use crate::assets::lookup_offline_font;
use crate::error_i18n::localize_server_message;
use crate::state::AppState;
use axum::body::Body;
use axum::extract::{DefaultBodyLimit, Path as AxumPath, Request, State};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use subtle::ConstantTimeEq;

fn is_allowed_host(host: &str) -> bool {
    let trimmed = host.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return true;
    }
    let bare = if let Some(rest) = trimmed.strip_prefix('[') {
        rest.split(']').next().unwrap_or("")
    } else {
        trimmed.split(':').next().unwrap_or("")
    };
    matches!(
        bare,
        "127.0.0.1" | "localhost" | "::1" | "rubeipc.localhost" | "tauri.localhost"
    ) || bare.ends_with(".tauri.localhost")
}

fn is_allowed_origin(origin: &str) -> bool {
    let trimmed = origin.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return false;
    }
    if trimmed == "tauri://localhost" || trimmed == "rubeipc://localhost" {
        return true;
    }
    if let Ok(parsed) = reqwest::Url::parse(&trimmed) {
        if matches!(parsed.scheme(), "http" | "https" | "tauri" | "rubeipc") {
            let host = parsed.host_str().unwrap_or("");
            return matches!(
                host,
                "127.0.0.1" | "localhost" | "[::1]" | "rubeipc.localhost" | "tauri.localhost"
            ) || host.ends_with(".tauri.localhost");
        }
    }
    false
}

fn apply_cors_headers(resp: &mut Response, origin: Option<&str>) {
    if let Some(orig) = origin {
        if is_allowed_origin(orig) {
            if let Ok(hv) = HeaderValue::from_str(orig) {
                resp.headers_mut().insert("access-control-allow-origin", hv);
            }
            resp.headers_mut()
                .insert("vary", HeaderValue::from_static("Origin"));
            resp.headers_mut().insert(
                "access-control-allow-methods",
                HeaderValue::from_static("GET, POST, PUT, DELETE, OPTIONS"),
            );
            resp.headers_mut().insert(
                "access-control-allow-headers",
                HeaderValue::from_static(
                    "Content-Type, Authorization, X-Rube-Override-Token, X-Rube-Locale, X-Rube-Terminal-Id, X-Rube-Ipc-Nonce",
                ),
            );
        }
    }
}

async fn security_guard_middleware(
    State(state): State<Arc<AppState>>,
    req: Request<Body>,
    next: Next,
) -> Response {
    let origin = req
        .headers()
        .get("origin")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let method = req.method().clone();
    let path = req.uri().path().to_string();

    // 1. CORS Preflight
    if method == Method::OPTIONS {
        let mut resp = StatusCode::NO_CONTENT.into_response();
        apply_cors_headers(&mut resp, origin.as_deref());
        return resp;
    }

    // 2. Host DNS-Rebinding Guard (unless headless explicitly bound to LAN — still allows loopback/custom protocol)
    if let Some(host_hdr) = req.headers().get("host").and_then(|v| v.to_str().ok()) {
        if !is_allowed_host(host_hdr) {
            let mut resp = (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "error": "HTTP 403 Forbidden: Untrusted Host header rejected (DNS rebinding guard)"
                })),
            )
                .into_response();
            apply_cors_headers(&mut resp, origin.as_deref());
            return resp;
        }
    }

    // 3. Origin & Sec-Fetch-Site CSRF Guard
    if let Some(ref orig) = origin {
        if orig != "null" && !is_allowed_origin(orig) {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "error": "HTTP 403 Forbidden: Foreign Origin is not permitted"
                })),
            )
                .into_response();
        }
    }
    if matches!(method, Method::POST | Method::PUT | Method::DELETE) {
        let origin_is_trusted = origin
            .as_deref()
            .map(is_allowed_origin)
            .unwrap_or(false);
        let sec_site = req
            .headers()
            .get("sec-fetch-site")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if sec_site == "cross-site" && !origin_is_trusted {
            return (
                StatusCode::FORBIDDEN,
                Json(serde_json::json!({
                    "error": "HTTP 403 Forbidden: Cross-site mutating request blocked"
                })),
            )
                .into_response();
        }
    }

    // 4. Per-Boot 256-bit X-Rube-Ipc-Nonce Verification (enforced when running under Tauri custom URI scheme)
    if let Some(ref expected_nonce) = state.required_ipc_nonce {
        let is_browser_embedded_get_asset = method == Method::GET
            && (path.starts_with("/api/catalog/image/")
                || path.starts_with("/api/staff-scanner/draft-image/")
                || path == "/api/qr-ordering/brand-preview"
                || path.starts_with("/fonts/"));
        if path.starts_with("/api/") && !is_browser_embedded_get_asset {
            let provided = req
                .headers()
                .get("x-rube-ipc-nonce")
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .trim();
            let valid = provided.len() == expected_nonce.len()
                && bool::from(provided.as_bytes().ct_eq(expected_nonce.as_bytes()));
            if !valid {
                let mut resp = (
                    StatusCode::FORBIDDEN,
                    Json(serde_json::json!({
                        "error": "HTTP 403 Forbidden: Invalid or missing X-Rube-Ipc-Nonce"
                    })),
                )
                    .into_response();
                apply_cors_headers(&mut resp, origin.as_deref());
                return resp;
            }
        }
    }

    // 5. UPS Low-Battery Read-Only Write Lock (HTTP 423 Locked)
    if matches!(
        method,
        Method::POST | Method::PUT | Method::DELETE | Method::PATCH
    ) && state.ups_monitor.is_write_locked_by_low_battery()
    {
        let exempt = matches!(
            path.as_str(),
            "/api/hal/ups-state" | "/api/auth/pin-login" | "/api/auth/logout"
        );
        if !exempt {
            let locale = state.get_safe_request_locale(req.headers());
            let msg = localize_server_message(
                "HTTP 423 Locked: ระบบเข้าสู่โหมดอ่านอย่างเดียวเนื่องจากแบตเตอรี่ UPS ต่ำมาก (Low-Battery Write Lock)",
                locale,
            );
            let mut resp = (StatusCode::LOCKED, Json(serde_json::json!({ "error": msg }))).into_response();
            apply_cors_headers(&mut resp, origin.as_deref());
            return resp;
        }
    }

    let mut resp = next.run(req).await;
    apply_cors_headers(&mut resp, origin.as_deref());
    resp
}

async fn core_font_handler(AxumPath(filename): AxumPath<String>) -> Response {
    let key = format!("/fonts/{filename}");
    match lookup_offline_font(&key) {
        Some(bytes) => (
            StatusCode::OK,
            [
                ("content-type", "font/woff2"),
                ("cache-control", "public, max-age=86400"),
                ("x-content-type-options", "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

fn content_type_for_ext(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "html" => "text/html; charset=utf-8",
        "js" | "mjs" => "application/javascript; charset=utf-8",
        "css" => "text/css; charset=utf-8",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "webp" => "image/webp",
        "woff2" => "font/woff2",
        "woff" => "font/woff",
        "json" => "application/json; charset=utf-8",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

async fn fallback_handler(State(state): State<Arc<AppState>>, req: Request<Body>) -> Response {
    let path = req.uri().path();
    if path.starts_with("/api/") {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({
                "error": format!("API endpoint not found: {} {path}", req.method())
            })),
        )
            .into_response();
    }

    if let Some(ref dist_dir) = state.ui_dist_dir {
        if req.method() == Method::GET {
            let rel = path.trim_start_matches('/');
            let safe_rel = if rel.is_empty() { "index.html" } else { rel };
            if !safe_rel.contains("..") {
                let candidate = dist_dir.join(safe_rel);
                if candidate.starts_with(dist_dir) && candidate.is_file() {
                    if let Ok(bytes) = fs::read(&candidate) {
                        return (
                            StatusCode::OK,
                            [
                                ("content-type", content_type_for_ext(&candidate)),
                                ("x-content-type-options", "nosniff"),
                            ],
                            bytes,
                        )
                            .into_response();
                    }
                }
                // SPA fallback to index.html for client-side routes
                let index_html = dist_dir.join("index.html");
                if index_html.is_file() {
                    if let Ok(bytes) = fs::read(&index_html) {
                        return (
                            StatusCode::OK,
                            [
                                ("content-type", "text/html; charset=utf-8"),
                                ("x-content-type-options", "nosniff"),
                            ],
                            bytes,
                        )
                            .into_response();
                    }
                }
            }
        }
    }

    (
        StatusCode::NOT_FOUND,
        Json(serde_json::json!({
            "error": format!("Not Found: {} {path}", req.method())
        })),
    )
        .into_response()
}

pub fn build_core_pos_router(state: Arc<AppState>) -> Router {
    Router::new()
        .route("/fonts/:filename", get(core_font_handler))
        .merge(onboarding_bootstrap::router())
        .merge(printer_auth::router())
        .merge(pos_checkout::router())
        .merge(catalog_kds::router())
        .merge(warehouse_barcode::router())
        .merge(shift_reports_settings::router())
        .merge(qr_cloud_update::router())
        .merge(staff_scanner::router())
        .merge(construction::router())
        .fallback(fallback_handler)
        .layer(DefaultBodyLimit::max(5 * 1024 * 1024))
        .layer(middleware::from_fn_with_state(
            Arc::clone(&state),
            security_guard_middleware,
        ))
        .with_state(state)
}
