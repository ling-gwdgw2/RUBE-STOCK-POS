//! Modular Axum Routes: Warehouse PO/Transfers/Counts/Ledger & Barcode Label Printing (`warehouse_barcode.rs`).

use crate::auth_rbac::is_server_variant_in_profile;
use crate::error_i18n::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::inventory_po_transfer::{
    RecordStockDeltaInput, RegisterOutletInput,
};
use rube_core_engine::repositories::types::{
    CreatePurchaseOrderInput, DispatchTransferOrderInput, ExecuteInventoryCountInput,
    ReceiveTransferOrderInput,
};
use rube_hal_drivers::barcode::{
    generate_valid_internal_ean13, get_internal_ean13_prefix_for_country,
};
use rube_hal_drivers::printer::{
    build_esc_pos_label_batch_wire_payload, build_tspl_label_batch_wire_payload,
    build_zpl_label_batch_wire_payload, send_raw_bytes_over_tcp_9100,
    send_raw_bytes_to_usb_spooler, BitmapLabelFrameInput,
};
use rube_shared_contracts::barcode_printing::{
    BarcodeLabelPrinterConfigDto, BarcodeLabelTargetMode,
};
use rube_shared_contracts::ipc_commands::UserRole;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/warehouse/po/preview", post(po_preview_handler))
        .route("/api/warehouse/po-preview", post(po_preview_handler))
        .route("/api/warehouse/po/receive", post(po_receive_handler))
        .route("/api/warehouse/receive-po", post(po_receive_handler))
        .route("/api/warehouse/po/history", get(po_history_handler))
        .route("/api/warehouse/po-history", get(po_history_handler))
        .route("/api/warehouse/outlets", get(list_outlets_handler).post(register_outlet_handler))
        .route("/api/warehouse/outlet", get(list_outlets_handler).post(register_outlet_handler))
        .route("/api/warehouse/transfer/dispatch", post(transfer_dispatch_handler))
        .route("/api/warehouse/transfer-dispatch", post(transfer_dispatch_handler))
        .route("/api/warehouse/transfer/receive", post(transfer_receive_handler))
        .route("/api/warehouse/transfer-receive", post(transfer_receive_handler))
        .route("/api/warehouse/transfer/history", get(transfer_history_handler))
        .route("/api/warehouse/transfers", get(transfer_history_handler))
        .route("/api/warehouse/count", post(inventory_count_handler))
        .route("/api/warehouse/stocktake", post(inventory_count_handler))
        .route("/api/warehouse/adjust", post(stock_adjust_handler))
        .route("/api/warehouse/adjust-stock", post(stock_adjust_handler))
        .route("/api/warehouse/ledger", get(ledger_history_handler))
        .route("/api/warehouse/conservation-check", get(conservation_check_handler))
        .route(
            "/api/warehouse/barcode-labels/config",
            get(get_barcode_config_handler).post(save_barcode_config_handler),
        )
        .route(
            "/api/warehouse/barcode-label-config",
            get(get_barcode_config_handler).post(save_barcode_config_handler),
        )
        .route("/api/warehouse/barcode-labels/generate-ean13", post(generate_ean13_handler))
        .route("/api/warehouse/barcode-labels/print", post(print_barcode_labels_handler))
        .route("/api/warehouse/print-barcode-labels", post(print_barcode_labels_handler))
}

async fn po_preview_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<CreatePurchaseOrderInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if body.outlet_id.trim().is_empty() {
        body.outlet_id = state.default_outlet_id.clone();
    }
    if body.po_number.trim().is_empty() {
        body.po_number = "PO-PREVIEW".to_string();
    }
    if body.created_by_user_id.trim().is_empty() {
        body.created_by_user_id = state.authoritative_actor_id(
            session_user.as_ref(),
            None,
            "USR-OWNER-01",
        );
    }
    let lines = state
        .ipc
        .preview_purchase_order_costing(&body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({ "lines": lines })))
}

async fn po_receive_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<CreatePurchaseOrderInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if body.outlet_id.trim().is_empty() {
        body.outlet_id = state.default_outlet_id.clone();
    }
    body.created_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.created_by_user_id),
        "USR-OWNER-01",
    );
    let explicit_po = !body.po_number.trim().is_empty();
    for _ in 0..8 {
        if !explicit_po {
            let seq = state.po_seq.fetch_add(1, Ordering::Relaxed);
            body.po_number = format!("PO-LIVE-{seq:04}");
        }
        match state.ipc.receive_purchase_order_with_landed_costs(body.clone()) {
            Ok(res) => {
                return Ok(Json(
                    serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
                ))
            }
            Err(e) if !explicit_po && e.contains("UNIQUE constraint") && e.contains("po_number") => {
                continue
            }
            Err(e) => return Err(ApiError::from_message(e, locale)),
        }
    }
    Err(ApiError::from_message("HTTP 409 Failed to allocate unique PO number", locale))
}

async fn po_history_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(50);
    let history = state
        .ipc
        .list_purchase_orders_history(outlet_id, limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({ "purchaseOrders": history })))
}

async fn list_outlets_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[
                UserRole::Owner,
                UserRole::Manager,
                UserRole::Warehouse,
                UserRole::Cashier,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlets = state
        .ipc
        .list_outlets()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({ "outlets": outlets })))
}

async fn register_outlet_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RegisterOutletInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
    state
        .ipc
        .register_outlet(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "outlets": state.ipc.list_outlets().unwrap_or_default(),
    })))
}

async fn transfer_dispatch_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<DispatchTransferOrderInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.performed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.performed_by_user_id),
        "USR-OWNER-01",
    );
    let explicit_trf = !body.transfer_number.trim().is_empty();
    for _ in 0..8 {
        if !explicit_trf {
            let seq = state.transfer_seq.fetch_add(1, Ordering::Relaxed);
            body.transfer_number = format!("TRF-LIVE-{seq:04}");
        }
        match state.ipc.dispatch_transfer_order(body.clone()) {
            Ok(res) => {
                return Ok(Json(
                    serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
                ))
            }
            Err(e) if !explicit_trf && e.contains("UNIQUE constraint") && e.contains("transfer_number") => {
                continue
            }
            Err(e) => return Err(ApiError::from_message(e, locale)),
        }
    }
    Err(ApiError::from_message("HTTP 409 Failed to allocate unique transfer number", locale))
}

async fn transfer_receive_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<ReceiveTransferOrderInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.received_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.received_by_user_id),
        "USR-OWNER-01",
    );
    let res = state
        .ipc
        .receive_transfer_order(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(
        serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
    ))
}

async fn transfer_history_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(50);
    let history = state
        .ipc
        .list_transfer_orders_history(limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({ "transfers": history })))
}

async fn inventory_count_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<ExecuteInventoryCountInput>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if body.outlet_id.trim().is_empty() {
        body.outlet_id = state.default_outlet_id.clone();
    }
    body.created_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.created_by_user_id),
        "USR-OWNER-01",
    );
    let explicit_cnt = !body.count_number.trim().is_empty();
    for _ in 0..8 {
        if !explicit_cnt {
            let seq = state.count_seq.fetch_add(1, Ordering::Relaxed);
            body.count_number = format!("CNT-LIVE-{seq:04}");
        }
        match state.ipc.execute_physical_inventory_count(body.clone()) {
            Ok(res) => {
                return Ok(Json(
                    serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
                ))
            }
            Err(e) if !explicit_cnt && e.contains("UNIQUE constraint") && e.contains("count_number") => {
                continue
            }
            Err(e) => return Err(ApiError::from_message(e, locale)),
        }
    }
    Err(ApiError::from_message("HTTP 409 Failed to allocate unique count number", locale))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StockAdjustBody {
    outlet_id: Option<String>,
    variant_id: String,
    transaction_type: Option<String>,
    quantity_delta_milli: i64,
    reference_type: Option<String>,
    reference_id: Option<String>,
    reason_code: Option<String>,
    reason: Option<String>,
    notes: Option<String>,
    performed_by_user_id: Option<String>,
}

async fn stock_adjust_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<StockAdjustBody>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&state.default_outlet_id)
        .to_string();
    let performed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        body.performed_by_user_id.as_deref(),
        "USR-OWNER-01",
    );
    let reason_trimmed = body
        .reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let notes = body
        .notes
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| reason_trimmed.clone());
    let reference_id = body
        .reference_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or(reason_trimmed)
        .unwrap_or_else(|| format!("ADJ-{}", epoch_millis_now()));
    let delta_input = RecordStockDeltaInput {
        outlet_id,
        variant_id: body.variant_id,
        transaction_type: body
            .transaction_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("ADJUSTMENT")
            .to_string(),
        quantity_delta_milli: body.quantity_delta_milli,
        reference_type: body
            .reference_type
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("MANUAL_ADJUSTMENT")
            .to_string(),
        reference_id,
        performed_by_user_id,
        reason_code: body.reason_code,
        notes,
        // Never allow negative stock via HTTP stock adjustment endpoint
        allow_negative_stock: Some(false),
    };
    let res = state
        .ipc
        .adjust_inventory_stock(delta_input)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(
        serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
    ))
}

async fn ledger_history_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let variant_id = q.get("variantId").map(String::as_str).filter(|s| !s.is_empty());
    let limit = q.get("limit").and_then(|s| s.parse::<usize>().ok()).unwrap_or(100);
    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let allowed_ids: std::collections::HashSet<String> = state
        .ipc
        .list_catalog_variants_detailed(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?
        .into_iter()
        .filter(|v| is_server_variant_in_profile(v, active_profile, "WAREHOUSE"))
        .map(|v| v.base.id)
        .collect();
    let rows = if let Some(vid) = variant_id {
        if !allowed_ids.contains(vid) {
            Vec::new()
        } else {
            state
                .ipc
                .list_inventory_transactions(outlet_id, limit, Some(vid))
                .map_err(|e| ApiError::from_message(e, locale))?
        }
    } else {
        let fetch_limit = limit.saturating_mul(4).max(limit).min(5_000);
        state
            .ipc
            .list_inventory_transactions(outlet_id, fetch_limit, None)
            .map_err(|e| ApiError::from_message(e, locale))?
            .into_iter()
            .filter(|row| allowed_ids.contains(&row.variant_id))
            .take(limit)
            .collect()
    };
    let invariant = state
        .ipc
        .verify_ledger_conservation_invariant(outlet_id)
        .ok();
    Ok(Json(serde_json::json!({
        "ledger": &rows,
        "transactions": &rows,
        "invariant": invariant,
    })))
}

async fn conservation_check_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let res = state
        .ipc
        .verify_ledger_conservation_invariant(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(
        serde_json::to_value(res).unwrap_or_else(|_| serde_json::json!({})),
    ))
}

async fn get_barcode_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<serde_json::Value>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cfg = state.get_barcode_label_config();
    Ok(Json(serde_json::json!({
        "barcodeLabelConfig": cfg,
        "config": cfg,
    })))
}

async fn save_barcode_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<BarcodeLabelPrinterConfigDto>,
) -> ApiResult<Json<serde_json::Value>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let saved = state
        .save_barcode_label_config(&body, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({
        "ok": true,
        "barcodeLabelConfig": saved,
        "config": saved,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GenerateEan13Body {
    variant_id: Option<String>,
    outlet_id: Option<String>,
    save_to_variant: Option<bool>,
}

async fn generate_ean13_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<GenerateEan13Body>,
) -> ApiResult<Json<serde_json::Value>> {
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
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let existing = state
        .ipc
        .list_catalog_variants_detailed(outlet_id)
        .unwrap_or_default();
    let existing_codes: std::collections::HashSet<String> = existing
        .iter()
        .filter_map(|v| v.base.barcode.clone())
        .collect();

    let prefix = get_internal_ean13_prefix_for_country(fiscal.country_code);
    let chosen = generate_valid_internal_ean13(Some(&existing_codes), Some(prefix));

    if body.save_to_variant.unwrap_or(false) {
        if let Some(vid) = body.variant_id.as_deref().filter(|s| !s.trim().is_empty()) {
            state
                .ipc
                .assert_not_quarantined()
                .map_err(|e| ApiError::from_message(e, locale))?;
            let profile = state
                .ipc
                .get_verified_business_profile_mode()
                .map_err(|e| ApiError::from_message(e, locale))?;
            let allowed_variant = existing
                .iter()
                .find(|v| v.base.id == vid)
                .map(|v| is_server_variant_in_profile(v, profile, "WAREHOUSE"))
                .unwrap_or(false);
            if !allowed_variant {
                return Err(ApiError::from_message(
                    format!("HTTP 404 Not Found: ไม่พบสินค้า '{vid}' ในสาขาและโหมดธุรกิจปัจจุบัน"),
                    locale,
                ));
            }
            state
                .ipc
                .update_variant_barcode(vid, &chosen)
                .map_err(|e| ApiError::from_message(e, locale))?;
        }
    }

    Ok(Json(serde_json::json!({
        "ok": true,
        "barcode": chosen,
        "countryCode": fiscal.country_code,
    })))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LabelFrameBody {
    #[serde(alias = "packedBitmapBase64")]
    packed_monochrome_bitmap_base64: String,
    width_px: u32,
    height_px: u32,
    label_width_mm: u32,
    label_height_mm: u32,
    gap_mm: Option<u32>,
    copies: u32,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PrintBarcodeLabelsBody {
    override_config: Option<BarcodeLabelPrinterConfigDto>,
    target_mode: Option<BarcodeLabelTargetMode>,
    tcp_host: Option<String>,
    tcp_port: Option<u16>,
    windows_printer_name: Option<String>,
    gap_mm: Option<u16>,
    dry_run: Option<bool>,
    frames: Vec<LabelFrameBody>,
}

async fn print_barcode_labels_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PrintBarcodeLabelsBody>,
) -> ApiResult<Json<serde_json::Value>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    if body.frames.is_empty() {
        return Err(ApiError::from_message(
            "HTTP 400 Bad Request: กรุณาระบุรายการฉลากบาร์โค้ดอย่างน้อย 1 รายการ",
            locale,
        ));
    }

    let _guard = state.hardware_print_lock.lock().await;
    let mut cfg = body
        .override_config
        .unwrap_or_else(|| state.get_barcode_label_config());
    if let Some(mode) = body.target_mode {
        cfg.mode = mode;
    }
    if let Some(host) = body.tcp_host.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
        cfg.tcp_host = host;
    }
    if let Some(port) = body.tcp_port {
        cfg.tcp_port = port;
    }
    if let Some(printer_name) = body.windows_printer_name {
        cfg.windows_printer_name = printer_name;
    }
    if let Some(gap) = body.gap_mm {
        cfg.gap_mm = gap;
    }
    let dry_run = body.dry_run.unwrap_or(false);

    let mut frames = Vec::with_capacity(body.frames.len());
    for f in body.frames {
        let bmp = STANDARD
            .decode(f.packed_monochrome_bitmap_base64.trim().as_bytes())
            .map_err(|_| ApiError::from_message("HTTP 400 Invalid label bitmap base64", locale))?;
        frames.push(BitmapLabelFrameInput {
            packed_monochrome_bitmap: bmp,
            width_px: f.width_px,
            height_px: f.height_px,
            label_width_mm: f.label_width_mm,
            label_height_mm: f.label_height_mm,
            gap_mm: f.gap_mm.or(Some(u32::from(cfg.gap_mm))),
            copies: f.copies.max(1),
        });
    }

    let total_items_count = frames.len();
    let total_labels_count: u64 = frames.iter().map(|f| u64::from(f.copies)).sum();

    let (protocol, wire_bytes, packets_count, max_packet_byte_length) = match cfg.mode {
        BarcodeLabelTargetMode::TsplRawUsb | BarcodeLabelTargetMode::TsplLan9100 => {
            let bytes = build_tspl_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?;
            let len = bytes.len();
            ("TSPL", bytes, 1usize, len)
        }
        BarcodeLabelTargetMode::ZplRawUsb | BarcodeLabelTargetMode::ZplLan9100 => {
            let bytes = build_zpl_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?;
            let len = bytes.len();
            ("ZPL", bytes, 1usize, len)
        }
        BarcodeLabelTargetMode::EscposReceiptPrinter => {
            let res = build_esc_pos_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?;
            (
                "ESC_POS",
                res.wire_payload_bytes,
                res.packets_count,
                res.max_packet_byte_length,
            )
        }
        BarcodeLabelTargetMode::A4Sheet | BarcodeLabelTargetMode::ThermalLabelDialog => {
            return Ok(Json(serde_json::json!({
                "ok": true,
                "protocol": "ESC_POS",
                "targetMode": cfg.mode,
                "mode": cfg.mode,
                "transportMode": "BROWSER_PRINT_DIALOG",
                "totalItemsCount": total_items_count,
                "totalLabelsCount": total_labels_count,
                "framesCount": total_items_count,
                "packetsCount": 0,
                "maxPacketByteLength": 0,
                "wireByteLength": 0,
                "bytesWritten": 0,
                "bytesSent": 0,
                "dispatchedToHardware": false,
            })));
        }
    };

    let wire_byte_length = wire_bytes.len();

    let (bytes_written, transport_mode, dispatched_to_hardware) = if dry_run {
        (0usize, "DRY_RUN", false)
    } else {
        match cfg.mode {
            BarcodeLabelTargetMode::TsplLan9100 | BarcodeLabelTargetMode::ZplLan9100 => {
                let resolved_ip = state
                    .validate_printer_tcp_target(&cfg.tcp_host, cfg.tcp_port)
                    .map_err(|e| ApiError::from_message(e, locale))?;
                let host = resolved_ip.to_string();
                let port = cfg.tcp_port;
                let payload = wire_bytes.clone();
                let res = tokio::task::spawn_blocking(move || {
                    send_raw_bytes_over_tcp_9100(&host, port, &payload, 5_000)
                })
                .await
                .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                .map_err(|e| ApiError::from_message(e, locale))?;
                (res.bytes_written, "LAN_TCP_9100", true)
            }
            BarcodeLabelTargetMode::TsplRawUsb | BarcodeLabelTargetMode::ZplRawUsb => {
                let name = cfg.windows_printer_name.clone();
                let payload = wire_bytes.clone();
                let written = tokio::task::spawn_blocking(move || {
                    send_raw_bytes_to_usb_spooler(&name, &payload, "RUBE-POS Barcode Labels")
                })
                .await
                .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                .map_err(|e| ApiError::from_message(e, locale))?;
                (written, "WINDOWS_RAW_USB", true)
            }
            BarcodeLabelTargetMode::EscposReceiptPrinter => {
                let receipt_cfg = state.get_printer_config();
                match receipt_cfg.mode {
                    crate::media_usb_reports::PrinterHardwareMode::LanTcp9100 => {
                        let resolved_ip = state
                            .validate_printer_tcp_target(&receipt_cfg.tcp_host, receipt_cfg.tcp_port)
                            .map_err(|e| ApiError::from_message(e, locale))?;
                        let host = resolved_ip.to_string();
                        let port = receipt_cfg.tcp_port;
                        let payload = wire_bytes.clone();
                        let written = tokio::task::spawn_blocking(move || {
                            send_raw_bytes_over_tcp_9100(&host, port, &payload, 5_000)
                        })
                        .await
                        .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                        .map_err(|e| ApiError::from_message(e, locale))?
                        .bytes_written;
                        (written, "LAN_TCP_9100", true)
                    }
                    crate::media_usb_reports::PrinterHardwareMode::WindowsRawUsb => {
                        let name = receipt_cfg.windows_printer_name.clone();
                        let payload = wire_bytes.clone();
                        let written = tokio::task::spawn_blocking(move || {
                            send_raw_bytes_to_usb_spooler(&name, &payload, "RUBE-POS Receipt Labels")
                        })
                        .await
                        .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                        .map_err(|e| ApiError::from_message(e, locale))?;
                        (written, "WINDOWS_RAW_USB", true)
                    }
                    crate::media_usb_reports::PrinterHardwareMode::SimulatedMemory => {
                        (wire_byte_length, "SIMULATED_MEMORY", false)
                    }
                    crate::media_usb_reports::PrinterHardwareMode::BrowserPrintDialog => {
                        (wire_byte_length, "BROWSER_PRINT_DIALOG", false)
                    }
                }
            }
            BarcodeLabelTargetMode::A4Sheet | BarcodeLabelTargetMode::ThermalLabelDialog => {
                (0usize, "BROWSER_PRINT_DIALOG", false)
            }
        }
    };

    Ok(Json(serde_json::json!({
        "ok": true,
        "protocol": protocol,
        "targetMode": cfg.mode,
        "mode": cfg.mode,
        "transportMode": transport_mode,
        "totalItemsCount": total_items_count,
        "totalLabelsCount": total_labels_count,
        "framesCount": total_items_count,
        "packetsCount": packets_count,
        "maxPacketByteLength": max_packet_byte_length,
        "wireByteLength": wire_byte_length,
        "bytesWritten": bytes_written,
        "bytesSent": bytes_written,
        "dispatchedToHardware": dispatched_to_hardware,
    })))
}
