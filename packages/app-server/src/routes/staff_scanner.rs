//! Modular Axum Routes: Desktop Management & Approval for Staff Mobile Barcode Scanner (`staff_scanner.rs`).

use crate::api_contracts::staff_scanner::{
    StaffScannerApproveAllResponseDto, StaffScannerApproveDraftResponseDto,
    StaffScannerApproveDraftResultDto, StaffScannerDeleteDraftResponseDto,
    StaffScannerDraftErrorDto, StaffScannerImportCsvResponseDto, StaffScannerOkStateResponseDto,
    StaffScannerRejectDraftResponseDto, StaffScannerRevokeDeviceResponseDto,
    StaffScannerStateResponseDto,
};
use crate::api_contracts::ApiErrorBodyDto;
use crate::auth_rbac::is_server_variant_in_profile;
use crate::error_i18n::{localize_server_message, ApiError, ApiResult};
use crate::network_util::{percent_decode_uri_component, percent_encode_uri_component};
use crate::state::AppState;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post};
use axum::{Json, Router};
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::staff_scanner::{
    StaffDraftFilter, UpdateStaffScannerConfigInput,
};
use rube_core_engine::repositories::types::UpsertCatalogVariantInput;
use rube_shared_contracts::construction::{
    convert_pack_cost_to_base_unit_micro, convert_sold_pack_to_base_milli,
};
use rube_shared_contracts::currency::LocaleCode;
use rube_shared_contracts::fixed_point::{assert_non_negative_i64, assert_positive_i64};
use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
use rube_shared_contracts::staff_scanner::{
    normalize_barcode_key, StaffProductDraftDto, StaffProductDraftMode, StaffProductDraftStatus,
};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/staff-scanner/draft-image/:draft_id", get(serve_draft_image_handler))
        .route("/api/staff-scanner/state", get(get_state_handler))
        .route("/api/staff-scanner/config", post(update_config_handler))
        .route("/api/staff-scanner/rotate-pairing", post(rotate_pairing_handler))
        .route("/api/staff-scanner/devices/revoke", post(revoke_device_handler))
        .route("/api/staff-scanner/master-catalog/import", post(import_master_csv_handler))
        .route("/api/staff-scanner/master-catalog/clear", post(clear_master_csv_handler))
        .route("/api/staff-scanner/drafts/approve", post(approve_draft_handler))
        .route("/api/staff-scanner/drafts/approve-all", post(approve_all_drafts_handler))
        .route("/api/staff-scanner/drafts/reject", post(reject_draft_handler))
        .route("/api/staff-scanner/drafts/:draft_id", delete(delete_draft_handler))
}

fn normalize_key(raw: Option<&str>) -> String {
    normalize_barcode_key(raw.unwrap_or("")).to_ascii_uppercase()
}

fn assert_valid_outlet_id(state: &AppState, outlet_id: &str) -> Result<String, String> {
    let clean = outlet_id.trim();
    let outlets = state.ipc.list_outlets()?;
    if clean.is_empty() || !outlets.iter().any(|o| o.id == clean) {
        return Err(format!(
            "HTTP 400 Bad Request: ไม่พบสาขา/คลังสินค้า '{clean}' ในระบบ"
        ));
    }
    Ok(clean.to_string())
}

fn disambiguate_auto_sku(base_sku: &str, existing_upper: &HashSet<String>) -> String {
    let trimmed: String = base_sku.trim().chars().take(56).collect();
    let base = if trimmed.is_empty() {
        format!("SKU-{}", epoch_millis_now())
    } else {
        trimmed
    };
    if !existing_upper.contains(&base.to_ascii_uppercase()) {
        return base;
    }
    for suffix in 2..=99 {
        let cand = format!("{base}-{suffix}");
        if !existing_upper.contains(&cand.to_ascii_uppercase()) {
            return cand;
        }
    }
    format!("{base}-{}", epoch_millis_now() % 10_000)
}

fn build_state_response(state: &AppState) -> StaffScannerStateResponseDto {
    let config = state.engine.get_staff_scanner_config().unwrap_or_default();
    let status = state.staff_scanner.get_runtime_status(Some(&config));
    let devices = state.engine.list_staff_devices().unwrap_or_default();
    let img_map = state.media.get_product_images_map();
    let raw_drafts = state
        .engine
        .list_staff_drafts(Some(StaffDraftFilter {
            status: None,
            device_id: None,
            image_url_prefix: Some("/api/staff-scanner/draft-image/".to_string()),
        }))
        .unwrap_or_default();

    let drafts: Vec<StaffProductDraftDto> = raw_drafts
        .into_iter()
        .map(|mut d| {
            if d.status == StaffProductDraftStatus::Pending {
                if let Some(ref url) = d.draft_image_url {
                    let sig = state.sign_staff_draft_image_token(&d.draft_id);
                    d.draft_image_url = Some(format!("{url}?sig={sig}"));
                }
            } else if d.status == StaffProductDraftStatus::Approved {
                if let Some(ref vid) = d.approved_variant_id {
                    d.approved_image_url = img_map.get(vid).map(|fname| {
                        format!("/api/catalog/image/{}", percent_encode_uri_component(fname))
                    });
                }
            }
            d
        })
        .collect();

    StaffScannerStateResponseDto {
        config,
        status,
        devices,
        drafts,
        pending_count: state.engine.get_staff_pending_drafts_count().unwrap_or(0),
        master_dictionary_count: state.engine.get_staff_master_dictionary_count().unwrap_or(0),
    }
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApproveDraftOverrides {
    target_outlet_id: Option<String>,
    item_name: Option<String>,
    sku: Option<String>,
    category_id: Option<String>,
    category_name: Option<String>,
    unit_name: Option<String>,
    price_satang: Option<i64>,
    cost_micro_baht: Option<i64>,
    receive_qty_milli: Option<i64>,
    notes: Option<String>,
}

fn approve_single_draft(
    state: &AppState,
    draft: &StaffProductDraftDto,
    actor_user_id: &str,
    locale: LocaleCode,
    overrides: Option<&ApproveDraftOverrides>,
) -> Result<StaffScannerApproveDraftResultDto, String> {
    let barcode_lock = normalize_key(Some(&draft.barcode));
    {
        let mut drafts_set = state
            .staff_approvals_in_flight_drafts
            .lock()
            .map_err(|_| "Approval lock error".to_string())?;
        let mut bc_set = state
            .staff_approvals_in_flight_barcodes
            .lock()
            .map_err(|_| "Approval lock error".to_string())?;
        if drafts_set.contains(&draft.draft_id)
            || (!barcode_lock.is_empty() && bc_set.contains(&barcode_lock))
        {
            return Err("HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่".to_string());
        }
        drafts_set.insert(draft.draft_id.clone());
        if !barcode_lock.is_empty() {
            bc_set.insert(barcode_lock.clone());
        }
    }

    let result = (|| -> Result<StaffScannerApproveDraftResultDto, String> {
        let fresh = state
            .engine
            .get_staff_draft_by_id(&draft.draft_id, None)?
            .unwrap_or_else(|| draft.clone());
        if fresh.status != StaffProductDraftStatus::Pending {
            return Err("HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว".to_string());
        }

        let target_outlet_id = match overrides
            .and_then(|o| o.target_outlet_id.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(oid) => assert_valid_outlet_id(state, oid)?,
            None => {
                if fresh.outlet_id.is_empty() {
                    state.default_outlet_id.clone()
                } else {
                    fresh.outlet_id.clone()
                }
            }
        };

        let item_name = overrides
            .and_then(|o| o.item_name.as_deref())
            .unwrap_or(&fresh.item_name)
            .trim()
            .to_string();
        if item_name.is_empty() {
            return Err("HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า".to_string());
        }
        let explicit_sku = overrides
            .and_then(|o| o.sku.as_deref())
            .map(str::trim)
            .unwrap_or("");
        let requested_sku = if !explicit_sku.is_empty() {
            explicit_sku.to_string()
        } else if !fresh.sku.trim().is_empty() {
            fresh.sku.trim().to_string()
        } else {
            let tail: String = fresh
                .barcode
                .chars()
                .rev()
                .take(10)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            format!("SKU-{tail}")
        };

        let category_id = overrides
            .and_then(|o| o.category_id.clone())
            .or_else(|| fresh.category_id.clone());
        let all_cats = state.ipc.list_categories()?;
        if let Some(ref cid) = category_id {
            if !all_cats.iter().any(|c| c.id == *cid) {
                return Err("HTTP 400 Bad Request: ไม่พบหมวดหมู่สินค้าที่เลือกในระบบ".to_string());
            }
        }
        let resolved_cat_name = overrides
            .and_then(|o| o.category_name.as_deref())
            .unwrap_or(&fresh.category_name)
            .trim()
            .to_string();
        let resolved_cat_name = if !resolved_cat_name.is_empty() {
            resolved_cat_name
        } else if let Some(ref cid) = category_id {
            all_cats
                .iter()
                .find(|c| c.id == *cid)
                .map(|c| c.name.clone())
                .unwrap_or_default()
        } else {
            String::new()
        };

        let fiscal = state.ipc.get_fiscal_config()?;
        let active_profile = state.ipc.get_verified_business_profile_mode()?;
        let fallback_unit = match (active_profile, fiscal.ui_locale) {
            (BusinessProfile::Construction, LocaleCode::Lo) => "ຖົງ",
            (BusinessProfile::Construction, LocaleCode::En) => "bag",
            (BusinessProfile::Construction, LocaleCode::Th) => "ถุง",
            (BusinessProfile::Hospitality, LocaleCode::Lo) => "ຈອກ",
            (BusinessProfile::Hospitality, LocaleCode::En) => "cup",
            (BusinessProfile::Hospitality, LocaleCode::Th) => "แก้ว",
            (_, LocaleCode::Lo) => "ອັນ",
            (_, LocaleCode::En) => "pcs",
            (_, LocaleCode::Th) => "ชิ้น",
        };
        let unit_raw = overrides
            .and_then(|o| o.unit_name.as_deref())
            .unwrap_or(&fresh.unit_name)
            .trim();
        let unit_name = if unit_raw.is_empty() {
            fallback_unit.to_string()
        } else {
            unit_raw.to_string()
        };

        let price_satang = assert_positive_i64(
            overrides.and_then(|o| o.price_satang).unwrap_or(fresh.price_satang),
            "priceSatang",
        )
        .map_err(|e| e.to_string())?;
        let cost_micro_baht = assert_non_negative_i64(
            overrides
                .and_then(|o| o.cost_micro_baht)
                .unwrap_or(fresh.cost_micro_baht),
            "costMicroBaht",
        )
        .map_err(|e| e.to_string())?;
        let receive_qty_milli = assert_non_negative_i64(
            overrides
                .and_then(|o| o.receive_qty_milli)
                .unwrap_or(fresh.receive_qty_milli),
            "receiveQtyMilli",
        )
        .map_err(|e| e.to_string())?;
        let notes = overrides
            .and_then(|o| o.notes.as_deref())
            .unwrap_or(&fresh.notes)
            .trim()
            .to_string();

        let existing_variants = state.ipc.list_catalog_variants_detailed(&target_outlet_id)?;
        let scoped_variants: Vec<_> = existing_variants
            .iter()
            .filter(|v| is_server_variant_in_profile(v, active_profile, "WAREHOUSE"))
            .collect();
        let draft_key = normalize_key(Some(&fresh.barcode));

        let matched_uom = if active_profile == BusinessProfile::Construction {
            state.ipc.find_uom_pack_by_barcode(&fresh.barcode)?
        } else {
            None
        };
        let uom_parent = matched_uom.as_ref().and_then(|pack| {
            scoped_variants
                .iter()
                .copied()
                .find(|v| v.base.id == pack.variant_id)
        });
        if matched_uom.is_some()
            && fresh.mode == StaffProductDraftMode::Create
            && fresh.matched_uom_pack.is_none()
        {
            return Err(
                "HTTP 409 Conflict: บาร์โค้ดนี้ถูกใช้งานเป็นบาร์โค้ดแพ็ก (UOM Pack) ของสินค้าอื่นแล้ว ไม่สามารถสร้างสินค้าใหม่ซ้ำได้"
                    .to_string(),
            );
        }

        let claimed = fresh.existing_variant_id.as_deref().and_then(|id| {
            scoped_variants.iter().copied().find(|v| v.base.id == id)
        });
        let claimed_consistent = claimed.map(|v| {
            normalize_key(v.base.barcode.as_deref()) == draft_key
                || normalize_key(Some(&v.base.sku)) == draft_key
                || uom_parent.map(|p| p.base.id == v.base.id).unwrap_or(false)
        })
        .unwrap_or(false);

        let is_uom_receive = matched_uom.is_some() && uom_parent.is_some();
        let matched_existing = if is_uom_receive {
            uom_parent
        } else {
            (if claimed_consistent { claimed } else { None })
                .or_else(|| {
                    scoped_variants
                        .iter()
                        .copied()
                        .find(|v| normalize_key(v.base.barcode.as_deref()) == draft_key)
                })
                .or_else(|| {
                    scoped_variants
                        .iter()
                        .copied()
                        .find(|v| normalize_key(Some(&v.base.sku)) == draft_key)
                })
        };

        let final_sku = if let Some(ex) = matched_existing {
            ex.base.sku.clone()
        } else {
            let existing_skus_upper: HashSet<String> = existing_variants
                .iter()
                .map(|v| v.base.sku.trim().to_ascii_uppercase())
                .collect();
            if !explicit_sku.is_empty()
                && existing_skus_upper.contains(&explicit_sku.to_ascii_uppercase())
            {
                return Err(
                    "HTTP 409 Conflict: รหัส SKU นี้มีอยู่ในระบบแล้ว กรุณาระบุรหัส SKU อื่น"
                        .to_string(),
                );
            }
            disambiguate_auto_sku(&requested_sku, &existing_skus_upper)
        };

        let final_barcode = if let Some(ex) = matched_existing {
            if is_uom_receive
                || (normalize_key(Some(&ex.base.sku)) == draft_key
                    && normalize_key(ex.base.barcode.as_deref()) != draft_key)
            {
                ex.base.barcode.clone()
            } else {
                Some(fresh.barcode.clone())
            }
        } else {
            Some(fresh.barcode.clone())
        };

        let (eff_recv_qty, eff_recv_cost) = if let (Some(pack), Some(ex)) =
            (matched_uom.as_ref().filter(|_| is_uom_receive), matched_existing)
        {
            let base_qty = if receive_qty_milli > 0 {
                convert_sold_pack_to_base_milli(receive_qty_milli, pack.conversion_factor_milli)
                    .map_err(|e| e.to_string())?
            } else {
                0
            };
            let base_cost = if cost_micro_baht > 0 {
                convert_pack_cost_to_base_unit_micro(cost_micro_baht, pack.conversion_factor_milli)
                    .map_err(|e| e.to_string())?
            } else if ex.base.average_cost_micro_baht > 0 {
                ex.base.average_cost_micro_baht
            } else {
                ex.default_purchase_cost_micro_baht
            };
            (base_qty, base_cost)
        } else {
            (receive_qty_milli, cost_micro_baht)
        };

        let upsert_input = UpsertCatalogVariantInput {
            outlet_id: Some(target_outlet_id.clone()),
            variant_id: matched_existing.map(|e| e.base.id.clone()),
            item_id: matched_existing.map(|e| e.base.item_id.clone()),
            item_name: if is_uom_receive {
                matched_existing.map(|e| e.base.item_name.clone()).unwrap_or(item_name)
            } else {
                item_name
            },
            variant_name: matched_existing.map(|e| e.base.variant_name.clone()),
            category_id: if is_uom_receive {
                matched_existing.and_then(|e| e.category_id.clone())
            } else {
                category_id
            },
            sku: final_sku,
            barcode: final_barcode,
            unit_name: if is_uom_receive {
                matched_existing.map(|e| e.base.unit_name.clone()).unwrap_or(unit_name)
            } else {
                unit_name
            },
            price_satang: if is_uom_receive {
                matched_existing.map(|e| e.base.price_satang).unwrap_or(price_satang)
            } else {
                price_satang
            },
            default_purchase_cost_micro_baht: if is_uom_receive {
                matched_existing
                    .map(|e| e.default_purchase_cost_micro_baht)
                    .unwrap_or(cost_micro_baht)
            } else {
                cost_micro_baht
            },
            initial_stock_milli: None,
            is_composite: matched_existing.map(|e| e.base.is_composite),
            use_production: matched_existing.map(|e| e.base.use_production),
            is_weighted_scale: matched_existing.map(|e| e.base.is_weighted_scale),
            track_stock: matched_existing.and_then(|e| e.base.track_stock),
            low_stock_threshold_milli: matched_existing.map(|e| e.low_stock_threshold_milli),
            optimal_stock_milli: matched_existing.map(|e| e.optimal_stock_milli),
            active: Some(matched_existing.map(|e| e.active).unwrap_or(true)),
            modifier_group_ids: None,
            menu_description: None,
            menu_badges: None,
            receive_stock_delta_milli: if eff_recv_qty > 0 { Some(eff_recv_qty) } else { None },
            receive_stock_unit_cost_micro_baht: if eff_recv_qty > 0 {
                Some(eff_recv_cost)
            } else {
                None
            },
            receive_stock_reference_type: if eff_recv_qty > 0 {
                Some("STAFF_MOBILE_DRAFT".to_string())
            } else {
                None
            },
            receive_stock_reference_id: if eff_recv_qty > 0 {
                Some(fresh.draft_id.clone())
            } else {
                None
            },
            performed_by_user_id: Some(actor_user_id.to_string()),
        };

        // Read pending photo BEFORE atomic approval so draft image is available for post-commit disk save
        let pending_photo_data_url = state
            .engine
            .read_staff_pending_draft_image_data_url(&fresh.draft_id)
            .ok()
            .flatten();

        // Single atomic SQLite transaction: verify PENDING -> upsert variant + MAC stock -> mark APPROVED
        let (mut updated_draft, upserted) = state.ipc.approve_staff_draft_atomic(
            &fresh.draft_id,
            actor_user_id,
            upsert_input,
            Some(resolved_cat_name),
            Some(cost_micro_baht),
            Some(receive_qty_milli),
            Some(notes),
        )?;

        let mut image_save_warning: Option<String> = None;
        if let Some(ref photo_data_url) = pending_photo_data_url {
            if let Err(err) = state.media.save_or_remove_product_image(
                &upserted.base.id,
                Some(photo_data_url),
                actor_user_id,
            ) {
                image_save_warning = Some(localize_server_message(&err, locale));
            }
        }

        let hydrated = state.media.hydrate_catalog_variant(upserted);
        let approved_img_url = hydrated.image_url.clone();

        if let Ok(Some(finalized)) = state
            .ipc
            .finalize_staff_draft_approved_image(&fresh.draft_id, approved_img_url)
        {
            updated_draft = finalized;
        }

        Ok(StaffScannerApproveDraftResultDto {
            draft: updated_draft,
            variant: hydrated,
            image_save_warning,
        })
    })();

    if let Ok(mut drafts_set) = state.staff_approvals_in_flight_drafts.lock() {
        drafts_set.remove(&draft.draft_id);
    }
    if !barcode_lock.is_empty() {
        if let Ok(mut bc_set) = state.staff_approvals_in_flight_barcodes.lock() {
            bc_set.remove(&barcode_lock);
        }
    }

    result
}

async fn serve_draft_image_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(raw_draft_id): AxumPath<String>,
    Query(q): Query<HashMap<String, String>>,
) -> Response {
    let locale = state.get_safe_request_locale(&headers);
    let draft_id = percent_decode_uri_component(&raw_draft_id).unwrap_or_default();
    let sig = q.get("sig").map(String::as_str).unwrap_or("");
    let valid_sig = !draft_id.is_empty() && state.verify_staff_draft_image_token(&draft_id, sig);
    if !valid_sig {
        let session_user = match state.resolve_session_user(&headers) {
            Ok(u) => u,
            Err(e) => return ApiError::from_message(e, locale).into_response(),
        };
        if let Err(e) = state.require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        ) {
            return ApiError::from_message(e, locale).into_response();
        }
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
        _ => (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBodyDto::new("Draft image not found")),
        )
            .into_response(),
    }
}

async fn get_state_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<StaffScannerStateResponseDto>> {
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
    Ok(Json(build_state_response(&state)))
}

async fn update_config_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpdateStaffScannerConfigInput>,
) -> ApiResult<Json<StaffScannerOkStateResponseDto>> {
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
    if let Some(ref oid) = body.default_outlet_id {
        if !oid.trim().is_empty() {
            body.default_outlet_id =
                Some(assert_valid_outlet_id(&state, oid).map_err(|e| ApiError::from_message(e, locale))?);
        }
    }
    let cfg = state
        .engine
        .update_staff_scanner_config(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _ = state.staff_scanner.sync_with_config(&cfg).await;
    Ok(Json(StaffScannerOkStateResponseDto {
        ok: true,
        state: build_state_response(&state),
    }))
}

async fn rotate_pairing_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<StaffScannerOkStateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .engine
        .rotate_staff_pairing_code()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerOkStateResponseDto {
        ok: true,
        state: build_state_response(&state),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevokeDeviceBody {
    device_id: Option<String>,
}

async fn revoke_device_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RevokeDeviceBody>,
) -> ApiResult<Json<StaffScannerRevokeDeviceResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let device = state
        .engine
        .revoke_staff_device(body.device_id.as_deref().unwrap_or(""))
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerRevokeDeviceResponseDto {
        ok: true,
        device,
        state: build_state_response(&state),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ImportCsvBody {
    csv_text: Option<String>,
}

async fn import_master_csv_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ImportCsvBody>,
) -> ApiResult<Json<StaffScannerImportCsvResponseDto>> {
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
    let csv = body.csv_text.unwrap_or_default();
    if csv.trim().is_empty() {
        return Err(ApiError::from_message(
            "HTTP 400 Bad Request: กรุณาเลือกไฟล์ CSV ที่มีข้อมูลสินค้า",
            locale,
        ));
    }
    let import_res = state
        .engine
        .import_staff_master_catalog_csv(&csv)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerImportCsvResponseDto {
        ok: true,
        imported_count: import_res.imported_count,
        total_count: import_res.total_count,
        state: build_state_response(&state),
    }))
}

async fn clear_master_csv_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<StaffScannerOkStateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .engine
        .clear_staff_master_catalog()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerOkStateResponseDto {
        ok: true,
        state: build_state_response(&state),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApproveDraftBody {
    draft_id: Option<String>,
    overrides: Option<ApproveDraftOverrides>,
}

async fn approve_draft_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ApproveDraftBody>,
) -> ApiResult<Json<StaffScannerApproveDraftResponseDto>> {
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
    let draft_id = body.draft_id.unwrap_or_default();
    let draft = state
        .engine
        .get_staff_draft_by_id(&draft_id, None)
        .map_err(|e| ApiError::from_message(e, locale))?
        .ok_or_else(|| {
            ApiError::from_message(
                "HTTP 404 Not Found: ไม่พบรายการร่างที่ต้องการอนุมัติ",
                locale,
            )
        })?;
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let approved = approve_single_draft(&state, &draft, actor, locale, body.overrides.as_ref())
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerApproveDraftResponseDto {
        ok: true,
        draft: approved.draft,
        variant: approved.variant,
        image_save_warning: approved.image_save_warning,
        state: build_state_response(&state),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ApproveAllBody {
    overrides_by_draft_id: Option<HashMap<String, ApproveDraftOverrides>>,
}

async fn approve_all_drafts_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ApproveAllBody>,
) -> ApiResult<Json<StaffScannerApproveAllResponseDto>> {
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
    let overrides_map = body.overrides_by_draft_id.unwrap_or_default();
    let mut pending = state
        .engine
        .list_staff_drafts(Some(StaffDraftFilter {
            status: Some(StaffProductDraftStatus::Pending),
            device_id: None,
            image_url_prefix: None,
        }))
        .map_err(|e| ApiError::from_message(e, locale))?;
    pending.reverse();
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let mut approved_count = 0usize;
    let mut errors: Vec<StaffScannerDraftErrorDto> = Vec::new();
    for draft in &pending {
        match approve_single_draft(&state, draft, actor, locale, overrides_map.get(&draft.draft_id)) {
            Ok(_) => approved_count += 1,
            Err(err) => errors.push(StaffScannerDraftErrorDto {
                draft_id: draft.draft_id.clone(),
                error: localize_server_message(&err, locale),
            }),
        }
    }
    Ok(Json(StaffScannerApproveAllResponseDto {
        ok: true,
        approved_count,
        errors,
        state: build_state_response(&state),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RejectDraftBody {
    draft_id: Option<String>,
    reason: Option<String>,
}

async fn reject_draft_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RejectDraftBody>,
) -> ApiResult<Json<StaffScannerRejectDraftResponseDto>> {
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
    let draft_id = body.draft_id.unwrap_or_default();
    if state
        .staff_approvals_in_flight_drafts
        .lock()
        .map(|s| s.contains(&draft_id))
        .unwrap_or(false)
    {
        return Err(ApiError::from_message(
            "HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่",
            locale,
        ));
    }
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let draft = state
        .engine
        .mark_staff_draft_rejected(&draft_id, actor, body.reason.as_deref())
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerRejectDraftResponseDto {
        ok: true,
        draft,
        state: build_state_response(&state),
    }))
}

async fn delete_draft_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    AxumPath(raw_draft_id): AxumPath<String>,
) -> ApiResult<Json<StaffScannerDeleteDraftResponseDto>> {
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
    let draft_id = percent_decode_uri_component(&raw_draft_id).unwrap_or(raw_draft_id);
    if state
        .staff_approvals_in_flight_drafts
        .lock()
        .map(|s| s.contains(&draft_id))
        .unwrap_or(false)
    {
        return Err(ApiError::from_message(
            "HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่",
            locale,
        ));
    }
    let removed = state
        .engine
        .delete_staff_draft(&draft_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(StaffScannerDeleteDraftResponseDto {
        ok: true,
        removed,
        state: build_state_response(&state),
    }))
}
