//! Zero-Trust Isolated Guest QR LAN Server (`0.0.0.0:4174`, On-Demand Only) (`guest_qr_listener.rs`).
//!
//! - OFF by default (zero TCP sockets bound unless `qrOrdering.enabled == true`).
//! - Instant graceful shutdown via `CancellationToken` when disabled.
//! - Blocks all POS/Admin API prefixes with `HTTP 403 Forbidden`.
//! - Serves Captive Portal OS probe redirects, embedded offline fonts, embedded Guest Mobile HTML/JS/CSS,
//!   sanitized active menu JSON, active item/brand images, rate-limited orders & service calls, and live status.

use crate::assets::{lookup_offline_font, render_guest_menu_html, GuestHtmlRenderOptions};
use crate::auth_rbac::{
    is_server_category_in_profile, is_server_variant_in_profile, resolve_profile_feature_flags,
};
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
use axum::http::{HeaderMap, HeaderValue, Request, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_cluster_gateway::LocalIpcBridge;
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::qr_guest::{
    SubmitGuestOrderInput, SubmitGuestServiceCallInput,
};
use rube_shared_contracts::currency::{
    default_th_fiscal_config, normalize_locale_code, LocaleCode,
};
use rube_shared_contracts::guest_brand_theme::{
    normalize_guest_brand_theme_config, resolve_guest_theme_palette, GuestBrandThemeConfigDto,
};
use rube_shared_contracts::qr_ordering::{
    GuestEntryChannel, GuestMenuBrandThemePayloadDto, GuestMenuCategoryDto, GuestMenuItemDto,
    GuestMenuModifierGroupDto, GuestMenuModifierItemDto, GuestMenuPayloadDto,
    GuestOrderLineInputDto, GuestServiceCallType, ModifierSelectionType, QrOrderingConfigDto,
    QrOrderingRuntimeStatusDto,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use tokio::net::TcpListener;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

const FORBIDDEN_POS_PREFIXES: &[&str] = &[
    "/api/bootstrap",
    "/api/auth",
    "/api/pos",
    "/api/kds",
    "/api/warehouse",
    "/api/shift",
    "/api/reports",
    "/api/settings",
    "/api/printer",
    "/api/security",
    "/api/onboarding",
    "/api/cluster",
    "/api/hal",
    "/api/catalog",
    "/api/usb-backup",
    "/api/profile",
    "/api/qr-ordering",
    "/api/staff-scanner",
    "/api/cloud",
    "/api/update",
    "/api/construction",
];

const CAPTIVE_PORTAL_PROBE_PATHS: &[&str] = &[
    "/generate_204",
    "/gen_204",
    "/hotspot-detect.html",
    "/library/test/success.html",
    "/success.html",
    "/ncsi.txt",
    "/connecttest.txt",
    "/redirect",
    "/canonical.html",
    "/success.txt",
    "/mobile/status.php",
    "/check_network_status.txt",
    "/kindle-wifi/wifistub.html",
];

struct RunningGuestServer {
    bound_port: u16,
    cancel: CancellationToken,
    task: JoinHandle<()>,
}

struct GuestQrInnerState {
    ipc: Arc<LocalIpcBridge>,
    media: Arc<MediaStorageHelper>,
    default_outlet_id: String,
    rate_limit_max_orders_per_min: usize,
    rate_limit_window_ms: i64,
    is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    order_limiter: Mutex<SlidingWindowRateLimiter>,
    read_limiter: Mutex<SlidingWindowRateLimiter>,
    call_limiter: Mutex<SlidingWindowRateLimiter>,
    bound_port: Mutex<u16>,
    last_error: Mutex<Option<String>>,
}

pub struct GuestQrListenerManager {
    inner: Arc<GuestQrInnerState>,
    running: tokio::sync::Mutex<Option<RunningGuestServer>>,
}

impl GuestQrListenerManager {
    pub fn new(
        ipc: Arc<LocalIpcBridge>,
        media: Arc<MediaStorageHelper>,
        default_outlet_id: String,
        is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    ) -> Self {
        Self {
            inner: Arc::new(GuestQrInnerState {
                ipc,
                media,
                default_outlet_id,
                rate_limit_max_orders_per_min: 10,
                rate_limit_window_ms: 60_000,
                is_ups_low_battery,
                order_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                read_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                call_limiter: Mutex::new(SlidingWindowRateLimiter::new()),
                bound_port: Mutex::new(0),
                last_error: Mutex::new(None),
            }),
            running: tokio::sync::Mutex::new(None),
        }
    }

    pub fn get_runtime_status(&self, cfg_opt: Option<&QrOrderingConfigDto>) -> QrOrderingRuntimeStatusDto {
        let cfg = cfg_opt
            .cloned()
            .or_else(|| self.inner.ipc.get_qr_ordering_config().ok())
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
        let effective_port = if running { bound_port } else { cfg.port };
        let last_error = self.inner.last_error.lock().ok().and_then(|g| g.clone());
        QrOrderingRuntimeStatusDto {
            running,
            port: effective_port,
            detected_lan_ipv4s: detected,
            active_host,
            base_url: format!("http://{url_host}:{effective_port}"),
            last_error,
        }
    }

    pub async fn sync_with_config(&self, cfg: &QrOrderingConfigDto) -> QrOrderingRuntimeStatusDto {
        let profile_allowed = self
            .inner
            .ipc
            .get_verified_business_profile_mode()
            .map(|p| resolve_profile_feature_flags(p).enable_guest_qr_ordering)
            .unwrap_or(false);

        if !cfg.enabled || !profile_allowed {
            self.stop().await;
            if let Ok(mut e) = self.inner.last_error.lock() {
                *e = None;
            }
            return self.get_runtime_status(Some(cfg));
        }

        let current_port = self.inner.bound_port.lock().map(|g| *g).unwrap_or(0);
        if current_port > 0 && current_port == cfg.port {
            return self.get_runtime_status(Some(cfg));
        }

        self.stop().await;
        match self.start_on("0.0.0.0", cfg.port).await {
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

    pub async fn start_on(&self, host: &str, port: u16) -> Result<u16, String> {
        self.stop().await;
        let addr_str = format!("{host}:{port}");
        let listener = TcpListener::bind(&addr_str)
            .await
            .map_err(|e| format!("Failed to bind Guest QR server on {addr_str}: {e}"))?;
        let actual_port = listener
            .local_addr()
            .map(|a| a.port())
            .unwrap_or(port);

        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = actual_port;
        }

        let router = build_guest_qr_router(Arc::clone(&self.inner));
        let cancel = CancellationToken::new();
        let cancel_clone = cancel.clone();
        let inner_ref = Arc::clone(&self.inner);

        let task = tokio::spawn(async move {
            let svc = router.into_make_service_with_connect_info::<SocketAddr>();
            let _ = axum::serve(listener, svc)
                .with_graceful_shutdown(async move {
                    cancel_clone.cancelled().await;
                })
                .await;
            if let Ok(mut bp) = inner_ref.bound_port.lock() {
                *bp = 0;
            }
        });

        let mut guard = self.running.lock().await;
        *guard = Some(RunningGuestServer {
            bound_port: actual_port,
            cancel,
            task,
        });
        Ok(actual_port)
    }

    pub async fn stop(&self) {
        let mut guard = self.running.lock().await;
        if let Some(srv) = guard.take() {
            let _ = srv.bound_port;
            srv.cancel.cancel();
            let _ = tokio::time::timeout(std::time::Duration::from_secs(2), srv.task).await;
        }
        if let Ok(mut bp) = self.inner.bound_port.lock() {
            *bp = 0;
        }
    }

    pub fn build_brand_preview_html(
        &self,
        outlet_id: &str,
        locale: LocaleCode,
        brand_theme: Option<&GuestBrandThemeConfigDto>,
    ) -> Result<String, String> {
        let clean = normalize_guest_brand_theme_config(brand_theme);
        let payload = self.inner.build_sanitized_menu_payload(
            outlet_id,
            "T01",
            "",
            GuestEntryChannel::Qr,
            Some(&clean),
            "/api/catalog/image",
            true,
        )?;
        Ok(render_guest_menu_html(GuestHtmlRenderOptions {
            store_name: &payload.store_name,
            initial_outlet_id: outlet_id,
            initial_table_label: "T01",
            initial_signed_token: "",
            is_captive_mode: false,
            entry_channel: GuestEntryChannel::Qr,
            default_locale: locale,
            brand_theme: Some(&clean),
            preview_menu_payload: Some(&payload),
        }))
    }
}

impl GuestQrInnerState {
    fn resolve_effective_outlet_id(&self, raw: Option<&str>) -> String {
        let clean = raw.unwrap_or("").trim();
        if !clean.is_empty() {
            if let Ok(outlets) = self.ipc.list_outlets() {
                if outlets.iter().any(|o| o.id == clean) {
                    return clean.to_string();
                }
            }
        }
        self.default_outlet_id.clone()
    }

    fn resolve_entry_channel(
        raw_via: Option<&str>,
        is_captive: bool,
        has_table_or_token: bool,
    ) -> GuestEntryChannel {
        if raw_via
            .map(|s| s.trim().eq_ignore_ascii_case("nfc"))
            .unwrap_or(false)
        {
            return GuestEntryChannel::Nfc;
        }
        if is_captive {
            return GuestEntryChannel::Captive;
        }
        if has_table_or_token {
            GuestEntryChannel::Qr
        } else {
            GuestEntryChannel::Direct
        }
    }

    fn build_sanitized_menu_payload(
        &self,
        outlet_id: &str,
        table_param: &str,
        token_param: &str,
        entry_channel: GuestEntryChannel,
        override_brand_theme: Option<&GuestBrandThemeConfigDto>,
        image_route_prefix: &str,
        preview_mode: bool,
    ) -> Result<GuestMenuPayloadDto, String> {
        let qr_cfg = self.ipc.get_qr_ordering_config()?;
        let fiscal = self.ipc.get_fiscal_config()?;
        let store = self.ipc.get_store_identity_settings(outlet_id)?;
        let categories_raw = self.ipc.list_categories()?;
        let variants_raw = self.ipc.list_catalog_variants_detailed(outlet_id)?;
        let mod_groups_raw = self.ipc.list_modifier_groups_with_modifiers()?;
        let img_map = self.media.get_product_images_map();
        let effective_theme = normalize_guest_brand_theme_config(
            override_brand_theme.or(qr_cfg.brand_theme.as_ref()),
        );
        let active_profile = self.ipc.get_verified_business_profile_mode()?;
        let guest_allowed = resolve_profile_feature_flags(active_profile).enable_guest_qr_ordering;

        let visible_categories: Vec<GuestMenuCategoryDto> = if guest_allowed {
            categories_raw
                .iter()
                .filter(|c| is_server_category_in_profile(c, active_profile, "POS", false))
                .map(|c| GuestMenuCategoryDto {
                    id: c.id.clone(),
                    name: c.name.clone(),
                    display_color: c.display_color.clone(),
                    sort_order: c.sort_order,
                })
                .collect()
        } else {
            Vec::new()
        };
        let visible_cat_ids: HashSet<&str> =
            visible_categories.iter().map(|c| c.id.as_str()).collect();
        let avail_map = self.ipc.compute_guest_menu_availability_map(outlet_id)?;

        let outlet_suffix = if outlet_id != self.default_outlet_id {
            format!("?o={}", percent_encode_uri_component(outlet_id))
        } else {
            String::new()
        };
        let visible_items: Vec<GuestMenuItemDto> = if guest_allowed {
            variants_raw
                .iter()
                .filter(|v| {
                    if !v.active || v.base.is_weighted_scale {
                        return false;
                    }
                    if !is_server_variant_in_profile(v, active_profile, "POS") {
                        return false;
                    }
                    if let Some(ref cid) = v.category_id {
                        if !visible_cat_ids.is_empty() && !visible_cat_ids.contains(cid.as_str()) {
                            return false;
                        }
                    }
                    true
                })
                .map(|v| {
                    let image_url = img_map.get(&v.base.id).map(|fname| {
                        format!(
                            "{image_route_prefix}/{}{outlet_suffix}",
                            percent_encode_uri_component(fname)
                        )
                    });
                    let is_available = avail_map
                        .get(&v.base.id)
                        .copied()
                        .unwrap_or(v.base.is_composite || v.base.in_stock_milli >= 1_000);
                    let description = v
                        .base
                        .menu_description
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                    let badges = v.base.menu_badges.clone().filter(|b| !b.is_empty());
                    GuestMenuItemDto {
                        variant_id: v.base.id.clone(),
                        item_name: v.base.item_name.clone(),
                        variant_name: v.base.variant_name.clone(),
                        category_id: v.category_id.clone(),
                        category_name: v.category_name.clone(),
                        unit_name: v.base.unit_name.clone(),
                        price_satang: v.base.price_satang,
                        image_url,
                        is_available,
                        is_composite: v.base.is_composite,
                        kitchen_station: v.kitchen_station.clone(),
                        modifier_group_ids: v.base.modifier_group_ids.clone(),
                        description,
                        badges,
                    }
                })
                .collect()
        } else {
            Vec::new()
        };

        let sanitized_mod_groups: Vec<GuestMenuModifierGroupDto> = mod_groups_raw
            .into_iter()
            .map(|g| {
                let sel_type = if g.selection_type.eq_ignore_ascii_case("MULTIPLE") {
                    ModifierSelectionType::Multiple
                } else {
                    ModifierSelectionType::Single
                };
                GuestMenuModifierGroupDto {
                    id: g.id,
                    name: g.name,
                    selection_type: sel_type,
                    min_selections: g.min_selections,
                    max_selections: g.max_selections,
                    modifiers: g
                        .modifiers
                        .into_iter()
                        .map(|m| GuestMenuModifierItemDto {
                            id: m.id,
                            name: m.name,
                            price_delta_satang: m.price_delta_satang,
                        })
                        .collect(),
                }
            })
            .collect();

        let mut locked_table_label: Option<String> = None;
        let mut signed_table_valid = false;
        let mut signed_table_expired = false;
        if preview_mode {
            locked_table_label = Some(if table_param.is_empty() {
                "T01".to_string()
            } else {
                table_param.to_string()
            });
            signed_table_valid = true;
        } else if !table_param.is_empty() && !token_param.is_empty() {
            let ver = self
                .ipc
                .verify_table_qr_token(outlet_id, table_param, token_param)?;
            if ver.valid {
                locked_table_label = Some(table_param.to_string());
                signed_table_valid = true;
            } else {
                signed_table_expired = true;
            }
        }

        let table_bill_summary = if !preview_mode && signed_table_valid {
            if let Some(ref tbl) = locked_table_label {
                self.ipc
                    .get_guest_table_bill_summary(outlet_id, tbl, token_param)?
            } else {
                None
            }
        } else {
            None
        };

        let palette = resolve_guest_theme_palette(Some(&effective_theme));
        let logo_url = effective_theme.logo_image_file.as_deref().map(|f| {
            format!(
                "{image_route_prefix}/{}{outlet_suffix}",
                percent_encode_uri_component(f)
            )
        });
        let hero_image_url = effective_theme.hero_image_file.as_deref().map(|f| {
            format!(
                "{image_route_prefix}/{}{outlet_suffix}",
                percent_encode_uri_component(f)
            )
        });

        Ok(GuestMenuPayloadDto {
            store_name: store.store_name,
            store_address: store.store_address.unwrap_or(fiscal.store_address),
            outlet_id: outlet_id.to_string(),
            country_code: fiscal.country_code,
            currency_code: fiscal.currency_code,
            currency_symbol: fiscal.currency_symbol,
            currency_decimals: fiscal.currency_decimals,
            default_locale: fiscal.ui_locale,
            tax_mode: fiscal.default_tax_mode,
            vat_rate_bps: fiscal.vat_rate_bps,
            wifi_ssid: qr_cfg.wifi_ssid,
            max_qty_per_item: qr_cfg.max_qty_per_item,
            allow_open_table_selection: qr_cfg.allow_open_table_selection,
            table_labels: qr_cfg.table_labels,
            locked_table_label,
            signed_table_valid,
            signed_table_expired,
            nfc_enabled: qr_cfg.nfc_enabled,
            entry_channel: Some(entry_channel),
            categories: visible_categories,
            items: visible_items,
            modifier_groups: sanitized_mod_groups,
            table_bill_summary,
            brand_theme: Some(GuestMenuBrandThemePayloadDto {
                theme: effective_theme,
                logo_url,
                hero_image_url,
                resolved_palette: Some(palette),
            }),
        })
    }
}

fn json_err(status: StatusCode, msg: String) -> Response {
    (
        status,
        [
            ("cache-control", "no-store"),
            ("x-content-type-options", "nosniff"),
        ],
        Json(serde_json::json!({ "error": msg })),
    )
        .into_response()
}

fn build_guest_qr_router(state: Arc<GuestQrInnerState>) -> Router {
    Router::new()
        .route("/", get(guest_html_handler))
        .route("/m", get(guest_html_handler))
        .route("/menu", get(guest_html_handler))
        .route("/fonts/:filename", get(guest_font_handler))
        .route("/api/guest/health", get(guest_health_handler))
        .route("/api/guest/menu", get(guest_menu_handler))
        .route("/api/guest/image/:filename", get(guest_image_handler))
        .route("/api/guest/orders", post(guest_submit_order_handler))
        .route("/api/guest/service-call", post(guest_service_call_handler))
        .route("/api/guest/order-status", get(guest_order_status_handler))
        .route("/api/guest/table-orders", get(guest_table_orders_handler))
        .fallback(guest_fallback_handler)
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(state)
}

async fn guest_font_handler(AxumPath(filename): AxumPath<String>) -> Response {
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

async fn guest_html_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let outlet_id = state.resolve_effective_outlet_id(
        q.get("o").or_else(|| q.get("outlet")).map(String::as_str),
    );
    let store = match state.ipc.get_store_identity_settings(&outlet_id) {
        Ok(s) => s,
        Err(e) => return json_err(extract_http_status_code(&e), e),
    };
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .unwrap_or_else(|_| default_th_fiscal_config());
    let qr_cfg = state.ipc.get_qr_ordering_config().unwrap_or_default();
    let initial_locale = q
        .get("lang")
        .map(|s| normalize_locale_code(s, fiscal.ui_locale))
        .unwrap_or(fiscal.ui_locale);
    let initial_table: String = q
        .get("t")
        .or_else(|| q.get("table"))
        .map(|s| s.trim().chars().take(24).collect())
        .unwrap_or_default();
    let initial_token: String = q
        .get("s")
        .or_else(|| q.get("token"))
        .map(|s| s.trim().chars().take(80).collect())
        .unwrap_or_default();
    let is_captive = q.get("captive").map(|v| v == "1").unwrap_or(false);
    let entry_channel = GuestQrInnerState::resolve_entry_channel(
        q.get("via").map(String::as_str),
        is_captive,
        !initial_table.is_empty() || !initial_token.is_empty(),
    );

    let html = render_guest_menu_html(GuestHtmlRenderOptions {
        store_name: &store.store_name,
        initial_outlet_id: &outlet_id,
        initial_table_label: &initial_table,
        initial_signed_token: &initial_token,
        is_captive_mode: is_captive,
        entry_channel,
        default_locale: initial_locale,
        brand_theme: qr_cfg.brand_theme.as_ref(),
        preview_menu_payload: None,
    });
    (
        StatusCode::OK,
        [
            ("content-type", "text/html; charset=utf-8"),
            ("cache-control", "no-cache"),
            ("x-content-type-options", "nosniff"),
            ("x-frame-options", "DENY"),
            (
                "content-security-policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
            ),
        ],
        html,
    )
        .into_response()
}

async fn guest_health_handler(State(state): State<Arc<GuestQrInnerState>>) -> Response {
    let port = state.bound_port.lock().map(|g| *g).unwrap_or(0);
    Json(serde_json::json!({
        "ok": true,
        "service": "RUBE-POS-GUEST-QR",
        "port": port,
    }))
    .into_response()
}

async fn guest_menu_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let ip = addr.ip().to_string();
    let allowed = state
        .read_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, 120, epoch_millis_now(), state.rate_limit_window_ms, 500))
        .unwrap_or(true);
    if !allowed {
        return json_err(StatusCode::TOO_MANY_REQUESTS, "HTTP 429 Too Many Requests".to_string());
    }
    let outlet_id = state.resolve_effective_outlet_id(
        q.get("o").or_else(|| q.get("outlet")).map(String::as_str),
    );
    let table_param: String = q
        .get("t")
        .or_else(|| q.get("table"))
        .map(|s| s.trim().chars().take(24).collect())
        .unwrap_or_default();
    let token_param: String = q
        .get("s")
        .or_else(|| q.get("token"))
        .map(|s| s.trim().chars().take(80).collect())
        .unwrap_or_default();
    let is_captive = q.get("captive").map(|v| v == "1").unwrap_or(false);
    let entry_channel = GuestQrInnerState::resolve_entry_channel(
        q.get("via").map(String::as_str),
        is_captive,
        !table_param.is_empty() || !token_param.is_empty(),
    );
    match state.build_sanitized_menu_payload(
        &outlet_id,
        &table_param,
        &token_param,
        entry_channel,
        None,
        "/api/guest/image",
        false,
    ) {
        Ok(payload) => (
            StatusCode::OK,
            [
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            Json(payload),
        )
            .into_response(),
        Err(e) => json_err(extract_http_status_code(&e), e),
    }
}

async fn guest_image_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    AxumPath(raw_filename): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let Some(decoded) = percent_decode_uri_component(&raw_filename) else {
        return json_err(StatusCode::BAD_REQUEST, "Invalid image path".to_string());
    };
    let outlet_id = state.resolve_effective_outlet_id(
        q.get("o").or_else(|| q.get("outlet")).map(String::as_str),
    );
    let qr_cfg = state.ipc.get_qr_ordering_config().unwrap_or_default();
    let brand_theme = normalize_guest_brand_theme_config(qr_cfg.brand_theme.as_ref());
    let is_brand_asset = brand_theme.logo_image_file.as_deref() == Some(decoded.as_str())
        || brand_theme.hero_image_file.as_deref() == Some(decoded.as_str());

    let mut is_product_asset = false;
    if !is_brand_asset {
        let img_map = state.media.get_product_images_map();
        if let Ok(variants) = state
            .ipc
            .list_catalog_variants_detailed(&outlet_id)
        {
            let active_ids: HashSet<&str> = variants
                .iter()
                .filter(|v| {
                    v.active
                        && v.category_id.as_deref() != Some("CAT-RAW")
                        && !v.kitchen_station.eq_ignore_ascii_case("PREP")
                })
                .map(|v| v.base.id.as_str())
                .collect();
            is_product_asset = img_map
                .iter()
                .any(|(vid, fname)| fname == &decoded && active_ids.contains(vid.as_str()));
        }
    }

    if !is_brand_asset && !is_product_asset {
        return json_err(StatusCode::NOT_FOUND, "Image not found".to_string());
    }

    match state.media.read_image_file_safely(&decoded) {
        Ok((bytes, mime)) => (
            StatusCode::OK,
            [
                ("content-type", mime),
                ("cache-control", "public, max-age=3600"),
                ("x-content-type-options", "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Err(e) => json_err(extract_http_status_code(&e), e),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuestOrderRequestBody {
    outlet_id: Option<String>,
    table_label: Option<String>,
    signed_token: Option<String>,
    customer_name: Option<String>,
    customer_note: Option<String>,
    client_submission_key: Option<String>,
    entry_channel: Option<GuestEntryChannel>,
    lines: Option<Vec<GuestOrderLineInputDto>>,
}

async fn guest_submit_order_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    Json(body): Json<GuestOrderRequestBody>,
) -> Response {
    let fallback_locale = state
        .ipc
        .get_fiscal_config()
        .map(|f| f.ui_locale)
        .unwrap_or(LocaleCode::Th);
    let locale = resolve_request_locale(&headers, fallback_locale, q.get("lang").map(String::as_str));

    if (state.is_ups_low_battery)() {
        return json_err(
            StatusCode::SERVICE_UNAVAILABLE,
            localize_server_message(
                "HTTP 503 Service Unavailable: ระบบสำรองไฟฉุกเฉินกำลังบันทึกข้อมูล งดรับออเดอร์ชั่วคราว",
                locale,
            ),
        );
    }

    let ip = addr.ip().to_string();
    let allowed = state
        .order_limiter
        .lock()
        .map(|mut l| {
            l.check_and_record(
                &ip,
                state.rate_limit_max_orders_per_min,
                epoch_millis_now(),
                state.rate_limit_window_ms,
                500,
            )
        })
        .unwrap_or(true);
    if !allowed {
        return json_err(
            StatusCode::TOO_MANY_REQUESTS,
            localize_server_message(
                "HTTP 429 Too Many Requests: ส่งคำสั่งซื้อถี่เกินไป กรุณารอสักครู่แล้วลองใหม่อีกครั้ง",
                locale,
            ),
        );
    }

    let signed_token = body.signed_token.unwrap_or_default();
    let entry_channel = body.entry_channel.unwrap_or_else(|| {
        if !signed_token.trim().is_empty() {
            GuestEntryChannel::Qr
        } else {
            GuestEntryChannel::Direct
        }
    });

    let input = SubmitGuestOrderInput {
        outlet_id: Some(state.resolve_effective_outlet_id(body.outlet_id.as_deref())),
        table_label: body.table_label.unwrap_or_default(),
        signed_token: if signed_token.trim().is_empty() {
            None
        } else {
            Some(signed_token)
        },
        customer_name: body.customer_name,
        customer_note: body.customer_note,
        client_submission_key: body
            .client_submission_key
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        entry_channel: Some(entry_channel),
        lines: body.lines.unwrap_or_default(),
    };

    match state.ipc.submit_guest_order(input) {
        Ok(order) => (
            StatusCode::CREATED,
            [
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            Json(serde_json::json!({ "order": order })),
        )
            .into_response(),
        Err(e) => json_err(extract_http_status_code(&e), localize_server_message(&e, locale)),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GuestServiceCallBody {
    outlet_id: Option<String>,
    table_label: Option<String>,
    signed_token: Option<String>,
    call_type: Option<GuestServiceCallType>,
    note: Option<String>,
    entry_channel: Option<GuestEntryChannel>,
}

async fn guest_service_call_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    Json(body): Json<GuestServiceCallBody>,
) -> Response {
    let fallback_locale = state
        .ipc
        .get_fiscal_config()
        .map(|f| f.ui_locale)
        .unwrap_or(LocaleCode::Th);
    let locale = resolve_request_locale(&headers, fallback_locale, q.get("lang").map(String::as_str));

    if (state.is_ups_low_battery)() {
        return json_err(
            StatusCode::SERVICE_UNAVAILABLE,
            localize_server_message(
                "HTTP 503 Service Unavailable: ระบบสำรองไฟฉุกเฉิน งดรับคำขอชั่วคราว",
                locale,
            ),
        );
    }

    let ip = addr.ip().to_string();
    let max_calls = state.rate_limit_max_orders_per_min.max(4);
    let allowed = state
        .call_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, max_calls, epoch_millis_now(), state.rate_limit_window_ms, 500))
        .unwrap_or(true);
    if !allowed {
        return json_err(
            StatusCode::TOO_MANY_REQUESTS,
            localize_server_message(
                "HTTP 429 Too Many Requests: กดเรียกพนักงานถี่เกินไป กรุณารอสักครู่",
                locale,
            ),
        );
    }

    let signed_token = body.signed_token.unwrap_or_default();
    let entry_channel = body.entry_channel.unwrap_or_else(|| {
        if !signed_token.trim().is_empty() {
            GuestEntryChannel::Qr
        } else {
            GuestEntryChannel::Direct
        }
    });
    let input = SubmitGuestServiceCallInput {
        outlet_id: Some(state.resolve_effective_outlet_id(body.outlet_id.as_deref())),
        table_label: body.table_label.unwrap_or_default(),
        signed_token: if signed_token.trim().is_empty() {
            None
        } else {
            Some(signed_token)
        },
        call_type: body.call_type.unwrap_or(GuestServiceCallType::CallStaff),
        note: body.note,
        entry_channel: Some(entry_channel),
    };

    match state.ipc.submit_guest_service_call(input) {
        Ok(call) => (
            StatusCode::CREATED,
            [
                ("cache-control", "no-store"),
                ("x-content-type-options", "nosniff"),
            ],
            Json(serde_json::json!({ "ok": true, "call": call })),
        )
            .into_response(),
        Err(e) => json_err(extract_http_status_code(&e), localize_server_message(&e, locale)),
    }
}

async fn guest_order_status_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let ip = addr.ip().to_string();
    let allowed = state
        .read_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, 120, epoch_millis_now(), state.rate_limit_window_ms, 500))
        .unwrap_or(true);
    if !allowed {
        return json_err(StatusCode::TOO_MANY_REQUESTS, "HTTP 429 Too Many Requests".to_string());
    }
    let order_id = q.get("id").map(|s| s.trim()).unwrap_or("");
    if order_id.is_empty() {
        return json_err(StatusCode::BAD_REQUEST, "Missing order id".to_string());
    }
    let token = q.get("token").map(|s| s.trim()).filter(|s| !s.is_empty());
    let outlet_id = state.resolve_effective_outlet_id(
        q.get("o").or_else(|| q.get("outlet")).map(String::as_str),
    );
    match state.ipc.get_guest_order_status_by_id(&outlet_id, order_id, token) {
        Ok(Some(order)) => Json(serde_json::json!({ "order": order })).into_response(),
        Ok(None) => json_err(StatusCode::NOT_FOUND, "Order not found".to_string()),
        Err(e) => json_err(extract_http_status_code(&e), e),
    }
}

async fn guest_table_orders_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    ConnectInfo(addr): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let fallback_locale = state
        .ipc
        .get_fiscal_config()
        .map(|f| f.ui_locale)
        .unwrap_or(LocaleCode::Th);
    let locale = resolve_request_locale(&headers, fallback_locale, q.get("lang").map(String::as_str));
    let ip = addr.ip().to_string();
    let allowed = state
        .read_limiter
        .lock()
        .map(|mut l| l.check_and_record(&ip, 120, epoch_millis_now(), state.rate_limit_window_ms, 500))
        .unwrap_or(true);
    if !allowed {
        return json_err(StatusCode::TOO_MANY_REQUESTS, "HTTP 429 Too Many Requests".to_string());
    }
    let outlet_id = state.resolve_effective_outlet_id(
        q.get("o").or_else(|| q.get("outlet")).map(String::as_str),
    );
    let table_param: String = q
        .get("t")
        .or_else(|| q.get("table"))
        .map(|s| s.trim().chars().take(24).collect())
        .unwrap_or_default();
    let token_param: String = q
        .get("s")
        .or_else(|| q.get("token"))
        .map(|s| s.trim().chars().take(80).collect())
        .unwrap_or_default();

    let summary = if !table_param.is_empty() && !token_param.is_empty() {
        state
            .ipc
            .get_guest_table_bill_summary(&outlet_id, &table_param, &token_param)
            .ok()
            .flatten()
    } else {
        None
    };

    match summary {
        Some(table_bill_summary) => {
            Json(serde_json::json!({ "tableBillSummary": table_bill_summary })).into_response()
        }
        None => json_err(
            StatusCode::FORBIDDEN,
            localize_server_message(
                "HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน",
                locale,
            ),
        ),
    }
}

async fn guest_fallback_handler(
    State(state): State<Arc<GuestQrInnerState>>,
    req: Request<Body>,
) -> Response {
    let path = req.uri().path();
    let lower = path.to_ascii_lowercase();
    if FORBIDDEN_POS_PREFIXES.iter().any(|p| lower.starts_with(p)) {
        return json_err(
            StatusCode::FORBIDDEN,
            "HTTP 403 Forbidden: POS/Admin APIs are isolated and unreachable from Guest Wi-Fi"
                .to_string(),
        );
    }

    if req.method() == axum::http::Method::GET
        && CAPTIVE_PORTAL_PROBE_PATHS.iter().any(|p| *p == lower)
    {
        let bound_port = state.bound_port.lock().map(|g| *g).unwrap_or(4174);
        let detected = detect_lan_ipv4_addresses();
        let active_host = detected
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        let location = format!("http://{active_host}:{bound_port}/m?captive=1");
        let mut resp = StatusCode::FOUND.into_response();
        if let Ok(hv) = HeaderValue::from_str(&location) {
            resp.headers_mut().insert("location", hv);
        }
        resp.headers_mut().insert(
            "cache-control",
            HeaderValue::from_static("no-store, no-cache, must-revalidate"),
        );
        return resp;
    }

    json_err(
        StatusCode::NOT_FOUND,
        format!("Guest endpoint not found: {} {path}", req.method()),
    )
}
