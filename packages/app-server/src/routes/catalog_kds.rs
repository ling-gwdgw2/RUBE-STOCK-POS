//! Modular Axum Routes: Catalog, Product Images, Categories, Modifiers, BOM, Prep Production & KDS (`catalog_kds.rs`).

use crate::api_contracts::catalog_kds::{
    BomEdgesListResponseDto, BomEdgesMutationResponseDto, CatalogVariantsListResponseDto,
    CategoriesListResponseDto, DeleteCategoryResponseDto, DeleteVariantResponseDto,
    KdsTicketsListResponseDto, ModifierGroupsListResponseDto, ModifierGroupsMutationResponseDto,
    SaveVariantImageResponseDto, SuppliersListResponseDto, UpsertCategoryResponseDto,
    UpsertModifierGroupResponseDto, UpsertModifierItemResponseDto, UpsertSupplierResponseDto,
    UpsertVariantResponseDto,
};
use crate::api_contracts::ApiErrorBodyDto;
use crate::auth_rbac::{
    filter_server_kds_tickets_for_profile, is_server_category_in_profile,
    is_server_variant_in_profile, resolve_profile_feature_flags, sanitize_catalog_variants_for_role,
};
use crate::error_i18n::{ApiError, ApiResult};
use crate::network_util::percent_decode_uri_component;
use crate::state::AppState;
use axum::extract::{Path as AxumPath, Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_core_engine::repositories::bom_kds::{
    AcknowledgeKdsOrderInput, AcknowledgeKdsOrderResult, ExecuteProductionBuildInput,
    LiveRecipePreviewResult,
};
use rube_core_engine::repositories::catalog_modifiers::{
    UpsertCategoryInput, UpsertModifierGroupInput, UpsertModifierItemInput, UpsertSupplierInput,
};
use rube_core_engine::repositories::types::{ProductionBuildResult, UpsertCatalogVariantInput};
use rube_shared_contracts::ipc_commands::{BomEdgeDto, BusinessProfile, UserRole};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/catalog/image/:filename", get(serve_catalog_image_handler))
        .route("/api/catalog/variants/image", post(save_variant_image_handler))
        .route("/api/catalog/variant-image", post(save_variant_image_handler))
        .route("/api/catalog/variants", get(list_variants_handler).post(upsert_variant_handler).delete(delete_variant_handler))
        .route("/api/catalog/variant", get(list_variants_handler).post(upsert_variant_handler).delete(delete_variant_handler))
        .route("/api/catalog/variants/delete", post(delete_variant_post_handler))
        .route("/api/catalog/categories", get(list_categories_handler).post(upsert_category_handler).delete(delete_category_handler))
        .route("/api/catalog/category", get(list_categories_handler).post(upsert_category_handler).delete(delete_category_handler))
        .route("/api/catalog/suppliers", get(list_suppliers_handler).post(upsert_supplier_handler))
        .route("/api/catalog/supplier", get(list_suppliers_handler).post(upsert_supplier_handler))
        .route("/api/catalog/modifier-groups", get(list_modifier_groups_handler).post(upsert_modifier_group_handler).delete(delete_modifier_group_handler))
        .route("/api/catalog/modifier-group", get(list_modifier_groups_handler).post(upsert_modifier_group_handler).delete(delete_modifier_group_handler))
        .route("/api/catalog/modifiers", post(upsert_modifier_item_handler).delete(delete_modifier_item_handler))
        .route("/api/catalog/modifier", post(upsert_modifier_item_handler).delete(delete_modifier_item_handler))
        .route("/api/catalog/bom", get(list_bom_handler).post(upsert_bom_handler).delete(delete_bom_handler))
        .route("/api/warehouse/bom-edge", get(list_bom_handler).post(upsert_bom_handler).delete(delete_bom_handler))
        .route("/api/catalog/bom/preview", post(preview_bom_handler))
        .route("/api/warehouse/bom-preview", post(preview_bom_handler))
        .route("/api/catalog/production/build", post(production_build_handler))
        .route("/api/warehouse/build-prep", post(production_build_handler))
        .route("/api/kds/orders", get(list_kds_orders_handler))
        .route("/api/kds/tickets", get(list_kds_orders_handler))
        .route("/api/kds/acknowledge", post(ack_kds_order_handler))
        .route("/api/kds/bump", post(ack_kds_order_handler))
}

async fn serve_catalog_image_handler(
    State(state): State<Arc<AppState>>,
    AxumPath(raw_filename): AxumPath<String>,
) -> Response {
    let Some(decoded) = percent_decode_uri_component(&raw_filename) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(ApiErrorBodyDto::new("Invalid image path")),
        )
            .into_response();
    };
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
        Err(_) => (
            StatusCode::NOT_FOUND,
            Json(ApiErrorBodyDto::new("Image not found")),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VariantImageBody {
    variant_id: String,
    #[serde(alias = "dataUrl")]
    image_data_url: Option<String>,
}

async fn save_variant_image_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<VariantImageBody>,
) -> ApiResult<Json<SaveVariantImageResponseDto>> {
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
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let image_url = state
        .media
        .save_or_remove_product_image(&body.variant_id, body.image_data_url.as_deref(), actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SaveVariantImageResponseDto {
        ok: true,
        variant_id: body.variant_id,
        image_url,
    }))
}

async fn list_variants_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CatalogVariantsListResponseDto>> {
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
                UserRole::Cashier,
                UserRole::Warehouse,
                UserRole::Kitchen,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let context = q.get("context").map(String::as_str).unwrap_or("WAREHOUSE");
    let list = state
        .ipc
        .list_catalog_variants_detailed(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let scoped: Vec<_> = list
        .into_iter()
        .filter(|v| is_server_variant_in_profile(v, profile, context))
        .collect();
    let hydrated = state.media.hydrate_and_serialize_catalog_variants(scoped);
    let sanitized = sanitize_catalog_variants_for_role(
        hydrated,
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );
    Ok(Json(CatalogVariantsListResponseDto {
        variants: sanitized,
    }))
}

async fn upsert_variant_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpsertCatalogVariantInput>,
) -> ApiResult<Json<UpsertVariantResponseDto>> {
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
    if body
        .outlet_id
        .as_deref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        body.outlet_id = Some(state.default_outlet_id.clone());
    }
    body.performed_by_user_id = Some(state.authoritative_actor_id(
        session_user.as_ref(),
        body.performed_by_user_id.as_deref(),
        "USR-OWNER-01",
    ));
    let variant = state
        .ipc
        .upsert_catalog_variant(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let hydrated = state.media.hydrate_catalog_variant(variant);
    Ok(Json(UpsertVariantResponseDto {
        ok: true,
        variant: hydrated,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteVariantBody {
    variant_id: String,
    outlet_id: Option<String>,
}

async fn delete_variant_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Option<Json<DeleteVariantBody>>,
) -> ApiResult<Json<DeleteVariantResponseDto>> {
    let (vid, oid) = if let Some(Json(b)) = body {
        (b.variant_id, b.outlet_id)
    } else {
        (
            q.get("variantId").cloned().unwrap_or_default(),
            q.get("outletId").cloned(),
        )
    };
    delete_variant_impl(&state, &headers, vid, oid).await
}

async fn delete_variant_post_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<DeleteVariantBody>,
) -> ApiResult<Json<DeleteVariantResponseDto>> {
    delete_variant_impl(&state, &headers, body.variant_id, body.outlet_id).await
}

async fn delete_variant_impl(
    state: &Arc<AppState>,
    headers: &HeaderMap,
    variant_id: String,
    outlet_id: Option<String>,
) -> ApiResult<Json<DeleteVariantResponseDto>> {
    let locale = state.get_safe_request_locale(headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _ = outlet_id;
    let actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let res = state
        .ipc
        .delete_catalog_variant(&variant_id, actor)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let _ = state.media.save_or_remove_product_image(&variant_id, None, actor);
    Ok(Json(DeleteVariantResponseDto {
        ok: true,
        variant_id: res.variant_id.clone(),
        mode: res.mode.clone(),
        result: res,
    }))
}

async fn list_categories_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CategoriesListResponseDto>> {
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
                UserRole::Cashier,
                UserRole::Warehouse,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let ctx = q.get("context").map(String::as_str).unwrap_or("WAREHOUSE");
    let all = state
        .ipc
        .list_categories()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let has_const = all.iter().any(|c| c.id.starts_with("CAT-CONST-"));
    let filtered: Vec<_> = all
        .into_iter()
        .filter(|c| is_server_category_in_profile(c, profile, ctx, has_const))
        .collect();
    Ok(Json(CategoriesListResponseDto {
        categories: filtered,
    }))
}

async fn upsert_category_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertCategoryInput>,
) -> ApiResult<Json<UpsertCategoryResponseDto>> {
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
    let category = state
        .ipc
        .upsert_category(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertCategoryResponseDto {
        ok: true,
        category,
        categories: state.ipc.list_categories().unwrap_or_default(),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteByIdBody {
    id: String,
}

async fn delete_category_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Option<Json<DeleteByIdBody>>,
) -> ApiResult<Json<DeleteCategoryResponseDto>> {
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
    let id = body
        .map(|Json(b)| b.id)
        .or_else(|| q.get("id").cloned())
        .unwrap_or_default();
    let deleted_category_id = state
        .engine
        .delete_category(&id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(DeleteCategoryResponseDto {
        ok: true,
        deleted_category_id,
        categories: state.ipc.list_categories().unwrap_or_default(),
    }))
}

async fn list_suppliers_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<SuppliersListResponseDto>> {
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
    let suppliers = state
        .ipc
        .list_suppliers()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SuppliersListResponseDto { suppliers }))
}

async fn upsert_supplier_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertSupplierInput>,
) -> ApiResult<Json<UpsertSupplierResponseDto>> {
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
    let supplier = state
        .ipc
        .upsert_supplier(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertSupplierResponseDto {
        ok: true,
        supplier,
        suppliers: state.ipc.list_suppliers().unwrap_or_default(),
    }))
}

async fn list_modifier_groups_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<ModifierGroupsListResponseDto>> {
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
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_role_based_modifiers {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
            locale,
        ));
    }
    let modifier_groups = state
        .ipc
        .list_modifier_groups_with_modifiers()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ModifierGroupsListResponseDto { modifier_groups }))
}

async fn upsert_modifier_group_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertModifierGroupInput>,
) -> ApiResult<Json<UpsertModifierGroupResponseDto>> {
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
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_role_based_modifiers {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
            locale,
        ));
    }
    let group = state
        .ipc
        .upsert_modifier_group(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertModifierGroupResponseDto {
        ok: true,
        group,
        modifier_groups: state.ipc.list_modifier_groups_with_modifiers().unwrap_or_default(),
    }))
}

async fn delete_modifier_group_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Option<Json<DeleteByIdBody>>,
) -> ApiResult<Json<ModifierGroupsMutationResponseDto>> {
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
    let id = body
        .map(|Json(b)| b.id)
        .or_else(|| q.get("id").cloned())
        .unwrap_or_default();
    state
        .engine
        .delete_modifier_group(&id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ModifierGroupsMutationResponseDto {
        ok: true,
        modifier_groups: state.ipc.list_modifier_groups_with_modifiers().unwrap_or_default(),
    }))
}

async fn upsert_modifier_item_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertModifierItemInput>,
) -> ApiResult<Json<UpsertModifierItemResponseDto>> {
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
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_role_based_modifiers {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
            locale,
        ));
    }
    let modifier = state
        .ipc
        .upsert_modifier_item(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertModifierItemResponseDto {
        ok: true,
        modifier,
        modifier_groups: state.ipc.list_modifier_groups_with_modifiers().unwrap_or_default(),
    }))
}

async fn delete_modifier_item_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Option<Json<DeleteByIdBody>>,
) -> ApiResult<Json<ModifierGroupsMutationResponseDto>> {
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
    let id = body
        .map(|Json(b)| b.id)
        .or_else(|| q.get("id").cloned())
        .unwrap_or_default();
    state
        .ipc
        .delete_modifier_item(&id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ModifierGroupsMutationResponseDto {
        ok: true,
        modifier_groups: state.ipc.list_modifier_groups_with_modifiers().unwrap_or_default(),
    }))
}

async fn list_bom_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> ApiResult<Json<BomEdgesListResponseDto>> {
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
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_multi_level_bom {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
            locale,
        ));
    }
    let bom_edges = state
        .ipc
        .list_bom_edges()
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(BomEdgesListResponseDto { bom_edges }))
}

async fn upsert_bom_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(edge): Json<BomEdgeDto>,
) -> ApiResult<Json<BomEdgesMutationResponseDto>> {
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
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_multi_level_bom {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
            locale,
        ));
    }
    state
        .ipc
        .upsert_bom_component_edge(edge)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(BomEdgesMutationResponseDto {
        ok: true,
        bom_edges: state.ipc.list_bom_edges().unwrap_or_default(),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeleteBomBody {
    composite_variant_id: String,
    component_variant_id: String,
}

async fn delete_bom_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
    body: Option<Json<DeleteBomBody>>,
) -> ApiResult<Json<BomEdgesMutationResponseDto>> {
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
    let (comp_id, ing_id) = if let Some(Json(b)) = body {
        (b.composite_variant_id, b.component_variant_id)
    } else {
        (
            q.get("compositeVariantId").cloned().unwrap_or_default(),
            q.get("componentVariantId").cloned().unwrap_or_default(),
        )
    };
    state
        .ipc
        .delete_bom_component_edge(&comp_id, &ing_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(BomEdgesMutationResponseDto {
        ok: true,
        bom_edges: state.ipc.list_bom_edges().unwrap_or_default(),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BomPreviewBody {
    outlet_id: Option<String>,
    composite_variant_id: String,
    quantity_milli: Option<i64>,
    qty_milli: Option<i64>,
    selected_modifier_ids: Option<Vec<String>>,
}

async fn preview_bom_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<BomPreviewBody>,
) -> ApiResult<Json<LiveRecipePreviewResult>> {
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
        .unwrap_or(&state.default_outlet_id);
    let res = state
        .ipc
        .compute_live_recipe_preview(
            outlet_id,
            &body.composite_variant_id,
            body.quantity_milli.or(body.qty_milli).unwrap_or(1_000),
            body.selected_modifier_ids.as_deref().unwrap_or(&[]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(res))
}

async fn production_build_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<ExecuteProductionBuildInput>,
) -> ApiResult<Json<ProductionBuildResult>> {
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
                UserRole::Kitchen,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if matches!(profile, BusinessProfile::Retail | BusinessProfile::Construction) {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบผลิตเตรียมขายล่วงหน้า (Prep Batch) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น",
            locale,
        ));
    }
    if body
        .outlet_id
        .as_deref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true)
    {
        body.outlet_id = Some(state.default_outlet_id.clone());
    }
    body.performed_by_user_id = state.authoritative_actor_id(
        session_user.as_ref(),
        Some(&body.performed_by_user_id),
        "USR-OWNER-01",
    );
    let res = state
        .ipc
        .execute_production_build_batch(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(res))
}

async fn list_kds_orders_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<KdsTicketsListResponseDto>> {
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
                UserRole::Cashier,
                UserRole::Kitchen,
                UserRole::Warehouse,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_kitchen_display_system {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบจอครัว/จอลานจัดวัสดุไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
            locale,
        ));
    }
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let include_served = q
        .get("includeServed")
        .map(|v| v.eq_ignore_ascii_case("true") || v == "1")
        .unwrap_or(false);
    let raw = state
        .ipc
        .list_kitchen_orders_all_stations(outlet_id, include_served)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let tickets = filter_server_kds_tickets_for_profile(raw, profile);
    Ok(Json(KdsTicketsListResponseDto { tickets }))
}

async fn ack_kds_order_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<AcknowledgeKdsOrderInput>,
) -> ApiResult<Json<AcknowledgeKdsOrderResult>> {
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
                UserRole::Cashier,
                UserRole::Kitchen,
                UserRole::Warehouse,
            ],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_kitchen_display_system {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ระบบจอครัว/จอลานจัดวัสดุไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน",
            locale,
        ));
    }
    if body.terminal_id.trim().is_empty() {
        body.terminal_id = state.resolve_terminal_id(&headers, None);
    }
    let res = state
        .ipc
        .acknowledge_and_advance_kds_order(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(res))
}
