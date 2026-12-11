//! Modular Axum Routes: Guest QR Management, Cloud Companion & Signed Auto-Updates (`qr_cloud_update.rs`).

use crate::api_contracts::qr_cloud_update::{
    merge_qr_ordering_config_patch, CloudConfigUpdateResponseDto, CloudDisconnectApiResponseDto,
    CloudFlushApiResponseDto, CloudOutboxListResponseDto, CloudPairingPollApiResponseDto,
    CloudPairingStartApiResponseDto, CloudStatusResponseDto, CloudTestAlertApiResponseDto,
    QrAcceptGuestOrderResponseDto, QrAckServiceCallResponseDto, QrBrandAssetResponseDto,
    QrBrandPreviewResponseDto, QrGuestOrdersListResponseDto, QrNfcTagEntryDto,
    QrNfcTagsResponseDto, QrOpenTableSessionResponseDto, QrOrderingConfigUpdateResponseDto,
    QrOrderingStatusResponseDto, QrRejectGuestOrderResponseDto, QrRevokeTableSessionResponseDto,
    QrServiceCallsListResponseDto, QrTableSessionsListResponseDto, UpdateApplyApiResponseDto,
    UpdateCheckApiResponseDto,
};
use crate::auth_rbac::{
    check_pin_lockout, filter_server_kds_tickets_for_profile, is_privileged_role,
    resolve_profile_feature_flags,
};
use crate::error_i18n::{ApiError, ApiResult};
use crate::network_util::percent_encode_uri_component;
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_core_engine::repositories::cloud_outbox::UpdateCloudConfigInput;
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::qr_guest::OpenTableQrSessionInput;
use rube_shared_contracts::currency::{normalize_locale_code, LocaleCode};
use rube_shared_contracts::guest_brand_theme::GuestBrandThemeConfigDto;
use rube_shared_contracts::ipc_commands::UserRole;
use rube_shared_contracts::qr_ordering::{
    build_wifi_qr_payload, build_wifi_wsc_credential_bytes, encode_ndef_message_bytes,
    encode_ndef_uri_record_spec, GuestServiceCallStatus, NdefRawRecordSpec, NfcRecordLayout,
    NfcTagChipType, NfcTagMode, QrGuestOrderStatus,
};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/qr-ordering/status", get(qr_status_handler))
        .route("/api/qr-ordering/config", get(qr_status_handler).post(qr_update_config_handler))
        .route("/api/qr-ordering/nfc-tags", get(qr_nfc_tags_handler))
        .route("/api/qr-ordering/brand-asset", post(qr_brand_asset_handler))
        .route("/api/qr-ordering/brand-image", post(qr_brand_asset_handler))
        .route("/api/qr-ordering/brand-preview", get(qr_brand_preview_get_handler).post(qr_brand_preview_post_handler))
        .route("/api/qr-ordering/table-sessions", get(list_table_sessions_handler).post(open_table_session_handler))
        .route("/api/qr-ordering/table-session", post(open_table_session_handler).delete(revoke_table_session_handler))
        .route("/api/qr-ordering/table-sessions/open", post(open_table_session_handler))
        .route("/api/qr-ordering/table-sessions/revoke", post(revoke_table_session_handler))
        .route("/api/qr-ordering/orders", get(list_guest_orders_handler))
        .route("/api/qr-ordering/orders/accept", post(accept_guest_order_handler))
        .route("/api/qr-ordering/orders/reject", post(reject_guest_order_handler))
        .route("/api/qr-ordering/service-calls", get(list_service_calls_handler))
        .route("/api/qr-ordering/service-calls/ack", post(ack_service_call_handler))
        .route("/api/cloud/status", get(cloud_status_handler))
        .route("/api/cloud/config", post(cloud_config_handler))
        .route("/api/cloud/outbox", get(cloud_outbox_handler))
        .route("/api/cloud/pairing/start", post(cloud_pairing_start_handler))
        .route("/api/cloud/pairing/poll", post(cloud_pairing_poll_handler))
        .route("/api/cloud/flush", post(cloud_flush_handler))
        .route("/api/cloud/test-alert", post(cloud_test_alert_handler))
        .route("/api/cloud/disconnect", post(cloud_disconnect_handler))
        .route("/api/settings/cloud-companion", get(cloud_status_handler).post(cloud_config_handler))
        .route("/api/settings/cloud-companion/pair-start", post(cloud_pairing_start_handler))
        .route("/api/settings/cloud-companion/pair-poll", post(cloud_pairing_poll_handler))
        .route("/api/settings/cloud-companion/revoke", post(cloud_disconnect_handler))
        .route("/api/settings/cloud-companion/flush", post(cloud_flush_handler))
        .route("/api/settings/cloud-companion/test-alert", post(cloud_test_alert_handler))
        .route("/api/update/check", post(update_check_handler))
        .route("/api/update/apply", post(update_apply_handler))
        .route("/api/settings/auto-update/check", post(update_check_handler))
        .route("/api/settings/auto-update/apply", post(update_apply_handler))
}

fn assert_guest_qr_profile(state: &AppState, locale: LocaleCode) -> ApiResult<()> {
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_guest_qr_ordering {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบสั่งอาหารจากโต๊ะ (Guest QR) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
            locale,
        ));
    }
    Ok(())
}

async fn qr_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QrOrderingStatusResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;

    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let mut config = state
        .ipc
        .get_qr_ordering_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state.guest_qr.get_runtime_status(Some(&config));
    let can_view_wifi_password = (!state.enforce_api_session_auth && session_user.is_none())
        || is_privileged_role(session_user.as_ref().map(|u| u.role));
    let wifi_qr_payload = if config.wifi_ssid.trim().is_empty() || !can_view_wifi_password {
        String::new()
    } else {
        build_wifi_qr_payload(&config.wifi_ssid, &config.wifi_password, config.wifi_security)
    };
    if !can_view_wifi_password {
        config.wifi_password.clear();
    }
    let table_sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    let orders = state.ipc.list_guest_orders(outlet_id).unwrap_or_default();
    let service_calls = state
        .ipc
        .list_guest_service_calls(outlet_id)
        .unwrap_or_default();

    Ok(Json(QrOrderingStatusResponseDto {
        config,
        status,
        wifi_qr_payload,
        table_sessions,
        orders,
        service_calls,
    }))
}

fn can_view_wifi_secrets(state: &AppState, role: Option<UserRole>) -> bool {
    (!state.enforce_api_session_auth && role.is_none())
        || matches!(role, Some(UserRole::Owner | UserRole::Manager | UserRole::Cashier))
}

async fn qr_update_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(patch): Json<serde_json::Value>,
) -> ApiResult<Json<QrOrderingConfigUpdateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;

    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let current = state
        .ipc
        .get_qr_ordering_config()
        .unwrap_or_default();
    let (body, outlet_id) =
        merge_qr_ordering_config_patch(&current, &patch, &state.default_outlet_id)
            .map_err(|e| ApiError::from_message(e, locale))?;
    let config = state
        .ipc
        .update_qr_ordering_config(body, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state.guest_qr.sync_with_config(&config).await;
    let table_sessions = state
        .ipc
        .list_table_qr_sessions(&outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    Ok(Json(QrOrderingConfigUpdateResponseDto {
        ok: true,
        config,
        status,
        table_sessions,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrandAssetBody {
    kind: String,
    #[serde(alias = "dataUrl")]
    image_data_url: Option<String>,
    outlet_id: Option<String>,
}

async fn qr_nfc_tags_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QrNfcTagsResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let config = state
        .ipc
        .get_qr_ordering_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state.guest_qr.get_runtime_status(Some(&config));
    let sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    let chip = config.nfc_chip_type.unwrap_or(NfcTagChipType::Ntag215);
    let usable_bytes = chip.usable_ndef_bytes();
    let layout = config.nfc_record_layout.unwrap_or(NfcRecordLayout::UriOnly);
    let mode = config.nfc_tag_mode.unwrap_or(NfcTagMode::StaticTable);
    let wsc_bytes = build_wifi_wsc_credential_bytes(
        &config.wifi_ssid,
        &config.wifi_password,
        config.wifi_security,
    );
    let wifi_only_wsc_base64 = if wsc_bytes.is_empty() {
        None
    } else {
        Some(STANDARD.encode(&wsc_bytes))
    };

    let mut tags = Vec::with_capacity(config.table_labels.len());
    for label in &config.table_labels {
        let active_sess = sessions.iter().find(|s| s.table_label == *label);
        let nfc_url = if mode == NfcTagMode::SignedSession {
            active_sess
                .and_then(|s| s.nfc_menu_url.clone())
                .unwrap_or_else(|| {
                    format!(
                        "{}/?table={}&src=nfc",
                        status.base_url,
                        percent_encode_uri_component(label)
                    )
                })
        } else {
            format!(
                "{}/?table={}&src=nfc",
                status.base_url,
                percent_encode_uri_component(label)
            )
        };
        let mut records = Vec::new();
        if matches!(layout, NfcRecordLayout::WifiWscOnly | NfcRecordLayout::UriAndWifiWsc)
            && !wsc_bytes.is_empty()
        {
            records.push(NdefRawRecordSpec {
                tnf: 0x02,
                type_bytes: b"application/vnd.wfa.wsc".to_vec(),
                payload_bytes: wsc_bytes.clone(),
            });
        }
        if layout != NfcRecordLayout::WifiWscOnly {
            records.push(encode_ndef_uri_record_spec(&nfc_url));
        }
        let ndef_bytes = encode_ndef_message_bytes(&records);
        let fits = ndef_bytes.len() <= usable_bytes;
        tags.push(QrNfcTagEntryDto {
            table_label: label.clone(),
            nfc_menu_url: nfc_url,
            nfc_tag_mode: mode,
            nfc_record_layout: layout,
            nfc_chip_type: chip,
            has_active_signed_session: active_sess.is_some(),
            ndef_bytes_length: ndef_bytes.len(),
            usable_chip_bytes: usable_bytes,
            fits_selected_chip: fits,
            ndef_message_base64: STANDARD.encode(&ndef_bytes),
        });
    }

    Ok(Json(QrNfcTagsResponseDto {
        config,
        status,
        wifi_only_wsc_base64,
        tags,
    }))
}

async fn qr_brand_asset_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<BrandAssetBody>,
) -> ApiResult<Json<QrBrandAssetResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let (filename, image_url, config) = state
        .media
        .save_or_remove_brand_asset_image(&body.kind, body.image_data_url.as_deref(), actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state.guest_qr.get_runtime_status(Some(&config));
    let table_sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    Ok(Json(QrBrandAssetResponseDto {
        ok: true,
        kind: body.kind.to_ascii_uppercase(),
        filename,
        image_url,
        config,
        status,
        table_sessions,
    }))
}

async fn qr_brand_preview_get_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let locale = state.get_safe_request_locale(&headers);
    if let Err(e) = state.ensure_seeded_if_appropriate().await {
        return ApiError::from_message(e, locale).into_response();
    }
    let session_user = match state.resolve_session_user(&headers) {
        Ok(u) => u,
        Err(e) => return ApiError::from_message(e, locale).into_response(),
    };
    if let Err(e) = state.require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
    {
        return ApiError::from_message(e, locale).into_response();
    }
    if let Err(err_resp) = assert_guest_qr_profile(&state, locale) {
        return err_resp.into_response();
    }
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let req_locale = q
        .get("locale")
        .map(|s| normalize_locale_code(s, locale))
        .unwrap_or(locale);
    match state
        .guest_qr
        .build_brand_preview_html(outlet_id, req_locale, None)
    {
        Ok(html) => (
            StatusCode::OK,
            [
                ("content-type", "text/html; charset=utf-8"),
                ("x-content-type-options", "nosniff"),
                ("x-frame-options", "SAMEORIGIN"),
                ("cache-control", "no-store"),
            ],
            html,
        )
            .into_response(),
        Err(e) => ApiError::from_message(e, locale).into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BrandPreviewPostBody {
    outlet_id: Option<String>,
    locale: Option<LocaleCode>,
    brand_theme: Option<GuestBrandThemeConfigDto>,
}

async fn qr_brand_preview_post_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<BrandPreviewPostBody>,
) -> ApiResult<Json<QrBrandPreviewResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let html = state
        .guest_qr
        .build_brand_preview_html(
            outlet_id,
            body.locale.unwrap_or(locale),
            body.brand_theme.as_ref(),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QrBrandPreviewResponseDto { ok: true, html }))
}

async fn list_table_sessions_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QrTableSessionsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let status = state.guest_qr.get_runtime_status(None);
    let sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QrTableSessionsListResponseDto { sessions }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenTableSessionBody {
    outlet_id: Option<String>,
    table_label: String,
    ttl_minutes: Option<i64>,
}

async fn open_table_session_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<OpenTableSessionBody>,
) -> ApiResult<Json<QrOpenTableSessionResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let actor = session_user
        .as_ref()
        .map(|u| u.id.clone())
        .unwrap_or_else(|| "USR-CASHIER-01".to_string());
    let actor_name = session_user
        .as_ref()
        .map(|u| u.display_name.clone())
        .unwrap_or_else(|| "Staff".to_string());
    let status = state.guest_qr.get_runtime_status(None);
    let _ = body.ttl_minutes;
    let session = state
        .ipc
        .open_table_qr_session(OpenTableQrSessionInput {
            outlet_id: Some(outlet_id.clone()),
            table_label: body.table_label,
            opened_by_name: Some(actor_name),
            base_url: Some(status.base_url.clone()),
            actor_user_id: Some(actor),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    let qr_url = format!(
        "{}/m?o={}&t={}&s={}",
        status.base_url,
        percent_encode_uri_component(&outlet_id),
        percent_encode_uri_component(&session.table_label),
        percent_encode_uri_component(&session.token),
    );
    let table_sessions = state
        .ipc
        .list_table_qr_sessions(&outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    Ok(Json(QrOpenTableSessionResponseDto {
        ok: true,
        session,
        table_sessions,
        qr_url,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevokeTableSessionBody {
    outlet_id: Option<String>,
    table_label: String,
}

async fn revoke_table_session_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RevokeTableSessionBody>,
) -> ApiResult<Json<QrRevokeTableSessionResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-CASHIER-01");
    let revoked = state
        .ipc
        .revoke_table_qr_session(outlet_id, &body.table_label, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state.guest_qr.get_runtime_status(None);
    let table_sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    Ok(Json(QrRevokeTableSessionResponseDto {
        ok: true,
        revoked,
        revoked_count: if revoked { 1 } else { 0 },
        table_sessions,
    }))
}

async fn list_guest_orders_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QrGuestOrdersListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier, UserRole::Kitchen],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let orders = state
        .ipc
        .list_guest_orders(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let pending_count = orders
        .iter()
        .filter(|o| o.status == QrGuestOrderStatus::PendingConfirm)
        .count();
    let status = state.guest_qr.get_runtime_status(None);
    let mut table_sessions = state
        .ipc
        .list_table_qr_sessions(outlet_id, Some(&status.base_url))
        .unwrap_or_default();
    if !can_view_wifi_secrets(&state, session_user.as_ref().map(|u| u.role)) {
        for session in &mut table_sessions {
            session.wifi_qr_payload.clear();
        }
    }
    let service_calls = state
        .ipc
        .list_guest_service_calls(outlet_id)
        .unwrap_or_default();
    let pending_service_calls_count = service_calls
        .iter()
        .filter(|c| c.status == GuestServiceCallStatus::Pending)
        .count();
    Ok(Json(QrGuestOrdersListResponseDto {
        orders,
        pending_count,
        table_sessions,
        status,
        service_calls,
        pending_service_calls_count,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AcceptGuestOrderBody {
    outlet_id: Option<String>,
    guest_order_id: String,
    terminal_id: Option<String>,
    shift_id: Option<String>,
}

async fn accept_guest_order_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<AcceptGuestOrderBody>,
) -> ApiResult<Json<QrAcceptGuestOrderResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    if body.shift_id.is_none() {
        let _ = state
            .ensure_active_shift_open(outlet_id, &terminal_id, session_user.as_ref().map(|u| u.id.as_str()))
            .await;
    }
    let actor_id = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-CASHIER-01");
    let actor_name = session_user
        .as_ref()
        .map(|u| u.display_name.as_str())
        .unwrap_or("Cashier");
    let res = state
        .ipc
        .accept_guest_order_to_held_bill_and_kds(
            outlet_id,
            &body.guest_order_id,
            actor_id,
            actor_name,
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let orders = state
        .ipc
        .list_guest_orders(outlet_id)
        .unwrap_or_default();
    let held_bills = state.ipc.list_held_bills(outlet_id).unwrap_or_default();
    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .unwrap_or(rube_shared_contracts::ipc_commands::BusinessProfile::Hybrid);
    let kds_raw = state
        .ipc
        .list_kitchen_orders_all_stations(outlet_id, false)
        .unwrap_or_default();
    let kds_tickets = filter_server_kds_tickets_for_profile(kds_raw, active_profile);
    Ok(Json(QrAcceptGuestOrderResponseDto {
        ok: true,
        orders,
        held_bills,
        kds_tickets,
        flattened: res.clone(),
        result: res,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RejectGuestOrderBody {
    outlet_id: Option<String>,
    guest_order_id: String,
    reason: Option<String>,
}

async fn reject_guest_order_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RejectGuestOrderBody>,
) -> ApiResult<Json<QrRejectGuestOrderResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let actor_id = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-CASHIER-01");
    let order = state
        .ipc
        .reject_guest_order(
            outlet_id,
            &body.guest_order_id,
            body.reason.as_deref().unwrap_or("Rejected by staff"),
            actor_id,
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let orders = state.ipc.list_guest_orders(outlet_id).unwrap_or_default();
    Ok(Json(QrRejectGuestOrderResponseDto {
        ok: true,
        order,
        orders,
    }))
}

async fn list_service_calls_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QrServiceCallsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let _open_only = q.get("openOnly").map(|v| v != "0").unwrap_or(true);
    let service_calls = state
        .ipc
        .list_guest_service_calls(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QrServiceCallsListResponseDto { service_calls }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AckServiceCallBody {
    outlet_id: Option<String>,
    call_id: String,
}

async fn ack_service_call_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<AckServiceCallBody>,
) -> ApiResult<Json<QrAckServiceCallResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    assert_guest_qr_profile(&state, locale)?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let actor_id = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-CASHIER-01");
    let actor_name = session_user
        .as_ref()
        .map(|u| u.display_name.as_str())
        .unwrap_or("Staff");
    let call = state
        .ipc
        .acknowledge_guest_service_call(outlet_id, &body.call_id, actor_id, actor_name)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let service_calls = state
        .ipc
        .list_guest_service_calls(outlet_id)
        .unwrap_or_default();
    Ok(Json(QrAckServiceCallResponseDto {
        ok: true,
        call,
        service_calls,
    }))
}

// ---------------------------------------------------------------------------
// Cloud Companion & Auto-Update Routes
// ---------------------------------------------------------------------------

async fn cloud_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<CloudStatusResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let recent_outbox = state
        .engine
        .list_cloud_recent_outbox(50)
        .unwrap_or_default();
    Ok(Json(CloudStatusResponseDto {
        status,
        recent_outbox,
    }))
}

async fn cloud_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpdateCloudConfigInput>,
) -> ApiResult<Json<CloudConfigUpdateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.actor_user_id = Some(
        session_user
            .as_ref()
            .map(|u| u.id.clone())
            .unwrap_or_else(|| "USR-OWNER-01".to_string()),
    );
    let config = state
        .engine
        .update_cloud_config(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state.cloud_worker.sync_timer_with_config();
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudConfigUpdateResponseDto {
        ok: true,
        config,
        status,
    }))
}

async fn cloud_outbox_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CloudOutboxListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(50);
    let records = state
        .engine
        .list_cloud_recent_outbox(limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudOutboxListResponseDto { records }))
}

async fn cloud_pairing_start_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<CloudPairingStartApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let settings = state
        .ipc
        .get_store_identity_settings(&state.default_outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let country = serde_json::to_value(fiscal.country_code)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "TH".to_string());
    let currency = serde_json::to_value(fiscal.currency_code)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "THB".to_string());
    let profile = serde_json::to_value(settings.business_profile)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "HYBRID".to_string());
    let pairing = state
        .cloud_worker
        .start_qr_pairing(
            &settings.store_name,
            &state.cluster_coordinator.get_terminal_id(),
            &country,
            &currency,
            &profile,
        )
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudPairingStartApiResponseDto {
        ok: true,
        pairing,
        status,
    }))
}

async fn cloud_pairing_poll_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<CloudPairingPollApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let poll = state
        .cloud_worker
        .poll_qr_pairing(session_user.as_ref().map(|u| u.id.as_str()))
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudPairingPollApiResponseDto {
        ok: true,
        poll,
        status,
    }))
}

async fn cloud_flush_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<CloudFlushApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let result = state
        .cloud_worker
        .flush_pending_once()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudFlushApiResponseDto {
        ok: true,
        flush_result: result.clone(),
        result,
        status,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TestAlertBody {
    outlet_id: Option<String>,
}

async fn cloud_test_alert_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<TestAlertBody>,
) -> ApiResult<Json<CloudTestAlertApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let req_name = session_user
        .as_ref()
        .map(|u| u.display_name.as_str())
        .unwrap_or("Owner");
    let (enqueued, flush_result) = state
        .cloud_events
        .send_test_alert(outlet_id, req_name)
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudTestAlertApiResponseDto {
        ok: true,
        enqueued,
        flush_result,
        status,
    }))
}

async fn cloud_disconnect_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<CloudDisconnectApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .disconnect_and_revoke(session_user.as_ref().map(|u| u.id.as_str()))
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CloudDisconnectApiResponseDto { ok: true, status }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCheckBody {
    feed_url: Option<String>,
}

async fn update_check_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateCheckBody>,
) -> ApiResult<Json<UpdateCheckApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let res = state
        .auto_update
        .check_for_updates(body.feed_url.as_deref())
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpdateCheckApiResponseDto {
        ok: true,
        check_result: res.clone(),
        result: res,
        status,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateApplyBody {
    owner_pin: Option<String>,
    feed_url: Option<String>,
    dry_run: Option<bool>,
    has_active_cart_items: Option<bool>,
}

async fn update_apply_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateApplyBody>,
) -> ApiResult<Json<UpdateApplyApiResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;
    if body.has_active_cart_items.unwrap_or(false) {
        return Err(ApiError::from_message(
            "HTTP 409 Conflict: กรุณาชำระเงินหรือพักบิลที่ค้างในตะกร้าก่อนเริ่มอัปเดตโปรแกรม",
            locale,
        ));
    }
    let pin = body.owner_pin.as_deref().unwrap_or("").trim();
    if pin.is_empty() {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ต้องกรอกรหัส PIN ของเจ้าของร้าน (OWNER) เพื่อยืนยันการติดตั้งอัปเดต",
            locale,
        ));
    }

    // Enforce PIN lockout tracking on owner_pin verification to block offline brute-force.
    let mut lock_keys = vec![
        "GLOBAL_OVERRIDE_PIN".to_string(),
        "OWNER_UPDATE_PIN".to_string(),
    ];
    if let Some(uid) = session_user.as_ref().map(|u| u.id.as_str()) {
        lock_keys.push(format!("USER:{uid}"));
    }
    let owner = {
        let _pin_guard = state.pin_auth_lock.lock().await;
        let now_ms = epoch_millis_now();
        {
            let mut trackers = state
                .pin_fail_trackers
                .lock()
                .map_err(|_| ApiError::from_message("Internal tracker lock error", locale))?;
            check_pin_lockout(&mut trackers, &lock_keys, now_ms)
                .map_err(|e| ApiError::from_message(e, locale))?;
        }
        let verified = state
            .ipc
            .authenticate_staff_by_pin(pin, Some(&[UserRole::Owner]), None)
            .ok()
            .filter(|u| u.role == UserRole::Owner);
        let Some(owner_user) = verified else {
            state.record_pin_failure_and_persist(&lock_keys, now_ms);
            return Err(ApiError::from_message(
                "HTTP 403 Forbidden: ต้องใช้รหัส PIN ของเจ้าของร้าน (OWNER) เท่านั้นในการติดตั้งอัปเดตโปรแกรม",
                locale,
            ));
        };
        // R3-H07: Clear OWNER_UPDATE_PIN and per-user bucket on verified Owner PIN (never GLOBAL_OVERRIDE_PIN)
        state.clear_pin_failures_and_persist(&[
            "OWNER_UPDATE_PIN".to_string(),
            format!("USER:{}", owner_user.id),
        ]);
        owner_user
    };
    let res = state
        .auto_update
        .download_and_apply_update(&owner.id, body.feed_url.as_deref(), body.dry_run.unwrap_or(false))
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let status = state
        .cloud_worker
        .get_status()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpdateApplyApiResponseDto {
        ok: true,
        apply_result: res.clone(),
        result: res,
        status,
    }))
}
