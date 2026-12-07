//! Modular Axum Routes: Warehouse PO/Transfers/Counts/Ledger & Barcode Label Printing (`warehouse_barcode.rs`).

use crate::error_i18n::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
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

async fn stock_adjust_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<RecordStockDeltaInput>,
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
    body.performed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.performed_by_user_id),
        "USR-OWNER-01",
    );
    let res = state
        .ipc
        .adjust_inventory_stock(body)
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
    let rows = state
        .ipc
        .list_inventory_transactions(outlet_id, limit, variant_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(serde_json::json!({ "transactions": rows })))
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
            let _ = state.engine.pool().execute_write_immediate(|db| {
                db.execute(
                    "UPDATE item_variants SET barcode = ?1 WHERE id = ?2",
                    rusqlite::params![&chosen, vid],
                )
                .map_err(|e| e.to_string())?;
                Ok(())
            });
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

    let _guard = state.hardware_print_lock.lock().await;
    let cfg = body
        .override_config
        .unwrap_or_else(|| state.get_barcode_label_config());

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
            gap_mm: f.gap_mm,
            copies: f.copies,
        });
    }

    let wire_bytes = match cfg.mode {
        BarcodeLabelTargetMode::TsplRawUsb | BarcodeLabelTargetMode::TsplLan9100 => {
            build_tspl_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?
        }
        BarcodeLabelTargetMode::ZplRawUsb | BarcodeLabelTargetMode::ZplLan9100 => {
            build_zpl_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?
        }
        BarcodeLabelTargetMode::EscposReceiptPrinter => {
            build_esc_pos_label_batch_wire_payload(&frames)
                .map_err(|e| ApiError::from_message(e, locale))?
                .wire_payload_bytes
        }
        BarcodeLabelTargetMode::A4Sheet | BarcodeLabelTargetMode::ThermalLabelDialog => {
            return Ok(Json(serde_json::json!({
                "ok": true,
                "mode": cfg.mode,
                "bytesSent": 0,
            })));
        }
    };

    let bytes_sent = match cfg.mode {
        BarcodeLabelTargetMode::TsplLan9100 | BarcodeLabelTargetMode::ZplLan9100 => {
            state
                .validate_printer_tcp_target(&cfg.tcp_host, cfg.tcp_port)
                .map_err(|e| ApiError::from_message(e, locale))?;
            let host = cfg.tcp_host.clone();
            let port = cfg.tcp_port;
            let payload = wire_bytes.clone();
            let res = tokio::task::spawn_blocking(move || {
                send_raw_bytes_over_tcp_9100(&host, port, &payload, 5_000)
            })
            .await
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?
            .map_err(|e| ApiError::from_message(e, locale))?;
            res.bytes_written
        }
        BarcodeLabelTargetMode::TsplRawUsb | BarcodeLabelTargetMode::ZplRawUsb => {
            let name = cfg.windows_printer_name.clone();
            let payload = wire_bytes.clone();
            tokio::task::spawn_blocking(move || {
                send_raw_bytes_to_usb_spooler(&name, &payload, "RUBE-POS Barcode Labels")
            })
            .await
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?
            .map_err(|e| ApiError::from_message(e, locale))?
        }
        BarcodeLabelTargetMode::EscposReceiptPrinter => {
            let receipt_cfg = state.get_printer_config();
            match receipt_cfg.mode {
                crate::media_usb_reports::PrinterHardwareMode::LanTcp9100 => {
                    state
                        .validate_printer_tcp_target(&receipt_cfg.tcp_host, receipt_cfg.tcp_port)
                        .map_err(|e| ApiError::from_message(e, locale))?;
                    let host = receipt_cfg.tcp_host.clone();
                    let port = receipt_cfg.tcp_port;
                    let payload = wire_bytes.clone();
                    tokio::task::spawn_blocking(move || {
                        send_raw_bytes_over_tcp_9100(&host, port, &payload, 5_000)
                    })
                    .await
                    .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                    .map_err(|e| ApiError::from_message(e, locale))?
                    .bytes_written
                }
                crate::media_usb_reports::PrinterHardwareMode::WindowsRawUsb => {
                    let name = receipt_cfg.windows_printer_name.clone();
                    let payload = wire_bytes.clone();
                    tokio::task::spawn_blocking(move || {
                        send_raw_bytes_to_usb_spooler(&name, &payload, "RUBE-POS Receipt Labels")
                    })
                    .await
                    .map_err(|e| ApiError::from_message(e.to_string(), locale))?
                    .map_err(|e| ApiError::from_message(e, locale))?
                }
                crate::media_usb_reports::PrinterHardwareMode::SimulatedMemory
                | crate::media_usb_reports::PrinterHardwareMode::BrowserPrintDialog => {
                    wire_bytes.len()
                }
            }
        }
        BarcodeLabelTargetMode::A4Sheet | BarcodeLabelTargetMode::ThermalLabelDialog => 0,
    };

    Ok(Json(serde_json::json!({
        "ok": true,
        "mode": cfg.mode,
        "bytesSent": bytes_sent,
        "framesCount": frames.len(),
    })))
}
