//! Modular Axum Routes: Construction Materials Mode B2B Suite (`construction.rs`).

use crate::api_contracts::construction::{
    ArAgingResponseDto, ArInvoicesListResponseDto, ArPaymentResponseDto,
    ArPaymentReversalResponseDto, ArPaymentsListResponseDto, ArStatementResponseDto,
    ArStatementsListResponseDto, BulkPriceUpdateResponseDto, ConstructionBootstrapResponseDto,
    CustomerArSummaryResponseDto, CustomersListResponseDto, DeliveriesQueryResponseDto,
    DeliveryResponseDto, EstimateAreaResponseDto, PendingPickupsResponseDto,
    PriceTiersListResponseDto, ProjectsListResponseDto, QuotationResponseDto,
    QuotationsQueryResponseDto, RemainingDeliveriesResponseDto, SalesReturnResponseDto,
    SalesReturnReversalResponseDto, SalesReturnsQueryResponseDto, SerialTintSearchResponseDto,
    UomPacksQueryResponseDto, UpsertConstructionSpecResponseDto, UpsertCustomerResponseDto,
    UpsertPriceTierResponseDto, UpsertProjectResponseDto, UpsertUomPackResponseDto,
};
use crate::api_contracts::OkResponseDto;
use crate::auth_rbac::{
    resolve_profile_feature_flags, sanitize_sales_return_for_role, sanitize_sales_returns_for_role,
};
use crate::error_i18n::{ApiError, ApiResult};
use crate::state::AppState;
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_core_engine::repositories::construction_catalog_customer::{
    UpsertCustomerInput, UpsertCustomerProjectInput, UpsertVariantPriceTierInput,
    UpsertVariantUomPackInput,
};
use rube_core_engine::repositories::construction_docs_ar::{
    CreateArBillingStatementInput, CreatePartialDeliveryInput, CreatePartialDeliveryLineInput,
    CreatePartialSalesReturnInput, RecordArPaymentInput, ReverseArPaymentInput,
    ReverseSalesReturnInput, UpdateDeliveryOrderStatusInput, UpsertQuotationInput,
};
use rube_shared_contracts::construction::{
    ArPaymentAllocationInput, ArPaymentLegInput, BulkPriceUpdateInput, CustomerPriceTier,
    DeliveryOrderStatus, QuotationItemInput, QuotationStatus, SalesReturnItemInput,
    SalesReturnRefundMethod, VariantConstructionSpecDto, YardStationCode,
};
use rube_shared_contracts::currency::LocaleCode;
use rube_shared_contracts::fixed_point::TaxMode;
use rube_shared_contracts::ipc_commands::UserRole;
use rusqlite::params;
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/construction/bootstrap", get(bootstrap_handler))
        .route("/api/construction/specs", post(upsert_spec_handler))
        .route(
            "/api/construction/uom-packs",
            get(list_uom_packs_handler)
                .post(upsert_uom_pack_handler)
                .delete(delete_uom_pack_handler),
        )
        .route(
            "/api/construction/price-tiers",
            get(list_price_tiers_handler)
                .post(upsert_price_tier_handler)
                .delete(delete_price_tier_handler),
        )
        .route("/api/construction/bulk-price-update", post(bulk_price_update_handler))
        .route(
            "/api/construction/customers",
            get(list_customers_handler).post(upsert_customer_handler),
        )
        .route("/api/construction/customers/ar-summary", get(customer_ar_summary_handler))
        .route(
            "/api/construction/projects",
            get(list_projects_handler).post(upsert_project_handler),
        )
        .route("/api/construction/estimate-area", post(estimate_area_handler))
        .route("/api/construction/serial-tint-search", get(serial_tint_search_handler))
        .route("/api/construction/pending-pickups", get(pending_pickups_handler))
        .route(
            "/api/construction/quotations",
            get(list_quotations_handler).post(upsert_quotation_handler),
        )
        .route("/api/construction/quotations/status", post(update_quotation_status_handler))
        .route("/api/construction/deliveries/remaining", get(remaining_deliveries_handler))
        .route(
            "/api/construction/deliveries",
            get(list_deliveries_handler).post(create_delivery_handler),
        )
        .route("/api/construction/deliveries/status", post(update_delivery_status_handler))
        .route("/api/construction/ar/invoices", get(list_ar_invoices_handler))
        .route(
            "/api/construction/ar/payments",
            get(list_ar_payments_handler).post(record_ar_payment_handler),
        )
        .route("/api/construction/ar/payments/reverse", post(reverse_ar_payment_handler))
        .route(
            "/api/construction/ar/statements",
            get(list_ar_statements_handler).post(create_ar_statement_handler),
        )
        .route("/api/construction/ar/aging", get(ar_aging_handler))
        .route(
            "/api/construction/returns",
            get(list_returns_handler).post(create_return_handler),
        )
        .route("/api/construction/returns/reverse", post(reverse_return_handler))
}

async fn assert_construction_ready(state: &AppState, locale: LocaleCode) -> ApiResult<()> {
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    if !resolve_profile_feature_flags(profile).enable_construction_suite {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น",
            locale,
        ));
    }
    Ok(())
}

async fn bootstrap_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ConstructionBootstrapResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let is_kitchen = session_user
        .as_ref()
        .map(|u| u.role == UserRole::Kitchen)
        .unwrap_or(false);
    Ok(Json(ConstructionBootstrapResponseDto {
        specs: state.ipc.list_variant_construction_specs().map_err(|e| ApiError::from_message(e, locale))?,
        uom_packs: state.ipc.list_variant_uom_packs(None, false).map_err(|e| ApiError::from_message(e, locale))?,
        price_tiers: if is_kitchen { Vec::new() } else { state.ipc.list_variant_price_tiers(None).map_err(|e| ApiError::from_message(e, locale))? },
        customers: if is_kitchen { Vec::new() } else { state.ipc.list_customers(None, false).map_err(|e| ApiError::from_message(e, locale))? },
        projects: if is_kitchen { Vec::new() } else { state.ipc.list_customer_projects(None, false).map_err(|e| ApiError::from_message(e, locale))? },
        pending_pickups: state.ipc.list_pending_customer_pickups_by_variant(outlet_id).map_err(|e| ApiError::from_message(e, locale))?,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SpecBody {
    variant_id: String,
    brand: Option<String>,
    spec_summary: Option<String>,
    dimension_text: Option<String>,
    yard_station: Option<YardStationCode>,
    bin_location: Option<String>,
    weight_grams_per_base_unit: Option<i64>,
    coverage_milli_per_unit: Option<i64>,
    allow_cut_to_length: Option<bool>,
    cutting_fee_per_cut_satang: Option<i64>,
    require_serial_or_lot: Option<bool>,
    default_warranty_days: Option<i64>,
    min_margin_bps: Option<i64>,
    block_below_cost: Option<bool>,
}

async fn upsert_spec_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<SpecBody>,
) -> ApiResult<Json<UpsertConstructionSpecResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    let mut min_margin_bps = body.min_margin_bps.unwrap_or(0);
    let mut block_below_cost = body.block_below_cost.unwrap_or(true);
    if session_user
        .as_ref()
        .map(|u| u.role == UserRole::Warehouse)
        .unwrap_or(false)
    {
        let existing = state
            .ipc
            .list_variant_construction_specs()
            .unwrap_or_default()
            .into_iter()
            .find(|s| s.variant_id == body.variant_id);
        let base_margin = existing.as_ref().map(|s| s.min_margin_bps).unwrap_or(0);
        let base_block = existing.as_ref().map(|s| s.block_below_cost).unwrap_or(true);
        if (body.min_margin_bps.is_some() && min_margin_bps != base_margin)
            || (body.block_below_cost.is_some() && block_below_cost != base_block)
        {
            return Err(ApiError::from_message(
                "HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถแก้ไขเพดานราคาขั้นต่ำ (minMarginBps / blockBelowCost)",
                locale,
            ));
        }
        min_margin_bps = base_margin;
        block_below_cost = base_block;
    }

    let _actor = session_user
        .as_ref()
        .map(|u| u.id.as_str())
        .unwrap_or("USR-OWNER-01");
    let spec = state
        .ipc
        .upsert_variant_construction_spec(VariantConstructionSpecDto {
            variant_id: body.variant_id,
            brand: body.brand.unwrap_or_default(),
            spec_summary: body.spec_summary.unwrap_or_default(),
            dimension_text: body.dimension_text.unwrap_or_default(),
            yard_station: body.yard_station.unwrap_or(YardStationCode::None),
            bin_location: body.bin_location.unwrap_or_default(),
            weight_grams_per_base_unit: body.weight_grams_per_base_unit.unwrap_or(0),
            coverage_milli_per_unit: body.coverage_milli_per_unit.unwrap_or(0),
            allow_cut_to_length: body.allow_cut_to_length.unwrap_or(false),
            cutting_fee_per_cut_satang: body.cutting_fee_per_cut_satang.unwrap_or(0),
            require_serial_or_lot: body.require_serial_or_lot.unwrap_or(false),
            default_warranty_days: body.default_warranty_days.unwrap_or(0),
            min_margin_bps,
            block_below_cost,
            updated_at: None,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UpsertConstructionSpecResponseDto { spec }))
}

async fn list_uom_packs_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<UomPacksQueryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    if let Some(bc) = q.get("barcode").filter(|s| !s.trim().is_empty()) {
        let pack = state
            .ipc
            .find_uom_pack_by_barcode(bc)
            .map_err(|e| ApiError::from_message(e, locale))?;
        return Ok(Json(UomPacksQueryResponseDto::ByBarcode { pack }));
    }
    let vid = q.get("variantId").map(String::as_str).filter(|s| !s.is_empty());
    let uom_packs = state
        .ipc
        .list_variant_uom_packs(vid, false)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(UomPacksQueryResponseDto::List { uom_packs }))
}

async fn upsert_uom_pack_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertVariantUomPackInput>,
) -> ApiResult<Json<UpsertUomPackResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let vid = body.variant_id.clone();
    let pack = state
        .ipc
        .upsert_variant_uom_pack(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let uom_packs = state
        .ipc
        .list_variant_uom_packs(Some(&vid), false)
        .unwrap_or_default();
    Ok(Json(UpsertUomPackResponseDto { pack, uom_packs }))
}

async fn delete_uom_pack_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<OkResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let id = q.get("id").map(String::as_str).unwrap_or("").trim();
    if id.is_empty() {
        return Err(ApiError::from_message("HTTP 400 UOM pack id is required", locale));
    }
    state
        .ipc
        .delete_variant_uom_pack(id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(OkResponseDto::ok()))
}

async fn list_price_tiers_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<PriceTiersListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let vid = q.get("variantId").map(String::as_str).filter(|s| !s.is_empty());
    let price_tiers = state
        .ipc
        .list_variant_price_tiers(vid)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(PriceTiersListResponseDto { price_tiers }))
}

async fn upsert_price_tier_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertVariantPriceTierInput>,
) -> ApiResult<Json<UpsertPriceTierResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let vid = body.variant_id.clone();
    let tier = state
        .ipc
        .upsert_variant_price_tier(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let price_tiers = state
        .ipc
        .list_variant_price_tiers(Some(&vid))
        .unwrap_or_default();
    Ok(Json(UpsertPriceTierResponseDto { tier, price_tiers }))
}

async fn delete_price_tier_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<OkResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Warehouse],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let id = q.get("id").map(String::as_str).unwrap_or("").trim();
    if id.is_empty() {
        return Err(ApiError::from_message(
            "HTTP 400 Price tier rule id is required",
            locale,
        ));
    }
    state
        .ipc
        .delete_variant_price_tier(id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(OkResponseDto::ok()))
}

async fn bulk_price_update_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<BulkPriceUpdateInput>,
) -> ApiResult<Json<BulkPriceUpdateResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    body.performed_by_user_id = Some(state.authoritative_actor_id(
        session_user.as_ref(),
        body.performed_by_user_id.as_deref(),
        "USR-OWNER-01",
    ));
    let result = state
        .ipc
        .execute_bulk_price_update(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(BulkPriceUpdateResponseDto { result }))
}

async fn list_customers_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CustomersListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let search = q.get("search").map(String::as_str).filter(|s| !s.is_empty());
    let include_inactive = q.get("includeInactive").map(|v| v == "1").unwrap_or(false);
    let customers = state
        .ipc
        .list_customers(search, include_inactive)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CustomersListResponseDto { customers }))
}

async fn upsert_customer_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(mut body): Json<UpsertCustomerInput>,
) -> ApiResult<Json<UpsertCustomerResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    if session_user
        .as_ref()
        .map(|u| u.role == UserRole::Cashier)
        .unwrap_or(false)
    {
        let mgr = state
            .resolve_optional_override_approver_for_scopes(
                &headers,
                session_user.as_ref(),
                Some(&[
                    "CUSTOMER_CREDIT_OVERRIDE",
                    "CREDIT_LIMIT",
                    "UPSERT_CUSTOMER",
                    "CONSTRUCTION_OVERRIDE",
                ]),
            )
            .map_err(|e| ApiError::from_message(e, locale))?;
        if mgr.is_none() {
            let existing = body
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .and_then(|cid| {
                    state
                        .ipc
                        .list_customers(None, true)
                        .ok()
                        .and_then(|list| list.into_iter().find(|c| c.id == cid))
                });
            if let Some(ex) = existing {
                let changed_ce = body
                    .credit_enabled
                    .map(|v| v != ex.credit_enabled)
                    .unwrap_or(false);
                let changed_cl = body
                    .credit_limit_satang
                    .map(|v| v != ex.credit_limit_satang)
                    .unwrap_or(false);
                let changed_td = body
                    .payment_term_days
                    .map(|v| v != ex.payment_term_days)
                    .unwrap_or(false);
                let changed_tier = body
                    .price_tier
                    .map(|v| v != ex.price_tier)
                    .unwrap_or(false);
                let deact = body.active == Some(false) && ex.active;
                if changed_ce || changed_cl || changed_td || changed_tier || deact {
                    return Err(ApiError::from_message(
                        "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อแก้ไขวงเงินเครดิต เงื่อนไขชำระ เรทราคา หรือปิดใช้งานลูกค้า",
                        locale,
                    ));
                }
                body.credit_enabled = Some(ex.credit_enabled);
                body.credit_limit_satang = Some(ex.credit_limit_satang);
                body.payment_term_days = Some(ex.payment_term_days);
                body.price_tier = Some(ex.price_tier);
                body.active = Some(ex.active);
            } else if body.credit_enabled.unwrap_or(false)
                || body.credit_limit_satang.unwrap_or(0) > 0
                || body.payment_term_days.unwrap_or(0) > 0
                || body
                    .price_tier
                    .map(|t| t != CustomerPriceTier::Retail)
                    .unwrap_or(false)
                || body.active == Some(false)
            {
                return Err(ApiError::from_message(
                    "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อเปิดวงเงินเครดิตหรือตั้งเรทราคาช่าง/ขายส่ง",
                    locale,
                ));
            }
        }
    }

    let customer = state
        .ipc
        .upsert_customer(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let customers = state.ipc.list_customers(None, false).unwrap_or_default();
    Ok(Json(UpsertCustomerResponseDto { customer, customers }))
}

async fn customer_ar_summary_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<CustomerArSummaryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cid = q.get("customerId").map(String::as_str).unwrap_or("").trim();
    if cid.is_empty() {
        return Err(ApiError::from_message("HTTP 400 customerId is required", locale));
    }
    let summary = state
        .ipc
        .get_customer_ar_summary(cid)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(CustomerArSummaryResponseDto { summary }))
}

async fn list_projects_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ProjectsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let cid = q.get("customerId").map(String::as_str).filter(|s| !s.is_empty());
    let projects = state
        .ipc
        .list_customer_projects(cid, false)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ProjectsListResponseDto { projects }))
}

async fn upsert_project_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertCustomerProjectInput>,
) -> ApiResult<Json<UpsertProjectResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let cid = body.customer_id.clone();
    let project = state
        .ipc
        .upsert_customer_project(body)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let projects = state
        .ipc
        .list_customer_projects(Some(&cid), false)
        .unwrap_or_default();
    Ok(Json(UpsertProjectResponseDto { project, projects }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct EstimateAreaBody {
    variant_id: String,
    area_sqm_milli: i64,
    waste_bps: Option<i64>,
    coverage_milli_override: Option<i64>,
}

async fn estimate_area_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<EstimateAreaBody>,
) -> ApiResult<Json<EstimateAreaResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let estimate = state
        .ipc
        .estimate_material_quantity(
            &body.variant_id,
            body.area_sqm_milli,
            body.waste_bps,
            body.coverage_milli_override,
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(EstimateAreaResponseDto { estimate }))
}

async fn serial_tint_search_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<SerialTintSearchResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let query = q.get("q").map(String::as_str).unwrap_or("");
    let matches = state
        .ipc
        .search_serial_lot_or_tint_history(outlet_id, query, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SerialTintSearchResponseDto { matches }))
}

async fn pending_pickups_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<PendingPickupsResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let pending_pickups = state
        .ipc
        .list_pending_customer_pickups_by_variant(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(PendingPickupsResponseDto { pending_pickups }))
}

async fn list_quotations_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<QuotationsQueryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if let Some(qid) = q.get("id").filter(|s| !s.trim().is_empty()) {
        let quotation = state
            .ipc
            .get_quotation_by_id(qid)
            .map_err(|e| ApiError::from_message(e, locale))?;
        return Ok(Json(QuotationsQueryResponseDto::ById { quotation }));
    }
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let quotations = state
        .ipc
        .list_quotations(outlet_id, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QuotationsQueryResponseDto::List { quotations }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuotationBody {
    id: Option<String>,
    outlet_id: Option<String>,
    customer_id: Option<String>,
    project_id: Option<String>,
    customer_name_override: Option<String>,
    price_tier: Option<CustomerPriceTier>,
    requested_price_tier: Option<CustomerPriceTier>,
    tax_mode: Option<TaxMode>,
    discount_satang: Option<i64>,
    delivery_fee_satang: Option<i64>,
    delivery_fee_taxable: Option<bool>,
    site_address: Option<String>,
    valid_days: Option<i64>,
    valid_until_iso: Option<String>,
    status: Option<QuotationStatus>,
    notes: Option<String>,
    items: Vec<QuotationItemInput>,
}

async fn upsert_quotation_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<QuotationBody>,
) -> ApiResult<Json<QuotationResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let mgr = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&[
                "QUOTATION_OVERRIDE",
                "QUOTATION",
                "DISCOUNT",
                "PRICE_OVERRIDE",
                "CONSTRUCTION_OVERRIDE",
            ]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let allow_override = mgr.is_some()
        || (!state.enforce_api_session_auth && session_user.is_none());
    let qt = state
        .ipc
        .upsert_quotation(UpsertQuotationInput {
            id: body.id,
            outlet_id: body.outlet_id,
            customer_id: body.customer_id,
            project_id: body.project_id,
            customer_name_override: body.customer_name_override,
            requested_price_tier: body.requested_price_tier.or(body.price_tier),
            tax_mode: body.tax_mode,
            discount_satang: body.discount_satang,
            delivery_fee_satang: body.delivery_fee_satang,
            delivery_fee_taxable: body.delivery_fee_taxable,
            site_address: body.site_address,
            valid_days: body.valid_days,
            valid_until_iso: body.valid_until_iso,
            status: body.status,
            notes: body.notes,
            created_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| "USR-CASHIER-01".to_string()),
            authorized_by_manager_id: mgr,
            allow_cashier_override: Some(allow_override),
            items: body.items,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QuotationResponseDto { quotation: qt }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QuotationStatusBody {
    quotation_id: String,
    outlet_id: Option<String>,
    status: QuotationStatus,
}

async fn update_quotation_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<QuotationStatusBody>,
) -> ApiResult<Json<QuotationResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let quotation = state
        .ipc
        .update_quotation_status(&body.quotation_id, body.status, body.outlet_id.as_deref())
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(QuotationResponseDto { quotation }))
}

async fn remaining_deliveries_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<RemainingDeliveriesResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let so_id = q
        .get("salesOrderId")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let remaining_lines = state
        .ipc
        .list_order_remaining_deliveries(outlet_id, so_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(RemainingDeliveriesResponseDto { remaining_lines }))
}

async fn list_deliveries_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<DeliveriesQueryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    if let Some(did) = q.get("id").filter(|s| !s.trim().is_empty()) {
        let delivery = state
            .ipc
            .get_delivery_order_by_id(did)
            .map_err(|e| ApiError::from_message(e, locale))?;
        return Ok(Json(DeliveriesQueryResponseDto::ById { delivery }));
    }
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let so_id = q
        .get("salesOrderId")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let deliveries = state
        .ipc
        .list_delivery_orders(outlet_id, so_id, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(DeliveriesQueryResponseDto::List { deliveries }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateDeliveryBody {
    sales_order_id: String,
    outlet_id: Option<String>,
    idempotency_key: Option<String>,
    site_address: Option<String>,
    driver_or_plate: Option<String>,
    receiver_name: Option<String>,
    status: Option<DeliveryOrderStatus>,
    enqueue_yard_picking: Option<bool>,
    notes: Option<String>,
    items: Vec<CreatePartialDeliveryLineInput>,
}

async fn create_delivery_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateDeliveryBody>,
) -> ApiResult<Json<DeliveryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let delivery = state
        .ipc
        .create_partial_delivery(CreatePartialDeliveryInput {
            sales_order_id: body.sales_order_id,
            outlet_id: body.outlet_id,
            idempotency_key: body.idempotency_key,
            site_address: body.site_address,
            driver_or_plate: body.driver_or_plate,
            receiver_name: body.receiver_name,
            status: body.status,
            enqueue_yard_picking: body.enqueue_yard_picking,
            notes: body.notes,
            created_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| "USR-CASHIER-01".to_string()),
            items: body.items,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(DeliveryResponseDto { delivery }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateDeliveryStatusBody {
    delivery_order_id: String,
    outlet_id: Option<String>,
    status: DeliveryOrderStatus,
    receiver_name: Option<String>,
}

async fn update_delivery_status_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpdateDeliveryStatusBody>,
) -> ApiResult<Json<DeliveryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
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
    let mgr = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["CANCEL_DELIVERY", "DELIVERY_OVERRIDE", "CONSTRUCTION_OVERRIDE"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let allow_cancel = session_user.is_none()
        || matches!(
            session_user.as_ref().map(|u| u.role),
            Some(UserRole::Owner | UserRole::Manager)
        )
        || mgr.is_some();
    let delivery = state
        .ipc
        .update_delivery_order_status(UpdateDeliveryOrderStatusInput {
            delivery_order_id: body.delivery_order_id,
            outlet_id: body.outlet_id,
            allow_cancel: Some(allow_cancel),
            status: body.status,
            receiver_name: body.receiver_name,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(DeliveryResponseDto { delivery }))
}

async fn list_ar_invoices_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ArInvoicesListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let cid = q.get("customerId").map(String::as_str).filter(|s| !s.is_empty());
    let pid = q.get("projectId").map(String::as_str).filter(|s| !s.is_empty());
    let open_only = q.get("openOnly").map(|v| v == "1").unwrap_or(false);
    let overdue_only = q.get("overdueOnly").map(|v| v == "1").unwrap_or(false);
    let invoices = state
        .ipc
        .list_ar_invoices(outlet_id, cid, pid, open_only, overdue_only)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ArInvoicesListResponseDto { invoices }))
}

async fn list_ar_payments_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ArPaymentsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let cid = q.get("customerId").map(String::as_str).filter(|s| !s.is_empty());
    let payments = state
        .ipc
        .list_ar_payments(outlet_id, cid, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ArPaymentsListResponseDto { payments }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecordArPaymentBody {
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    idempotency_key: Option<String>,
    customer_id: String,
    legs: Vec<ArPaymentLegInput>,
    wht_deducted_satang: Option<i64>,
    wht_certificate_ref: Option<String>,
    settlement_discount_satang: Option<i64>,
    allocations: Vec<ArPaymentAllocationInput>,
    notes: Option<String>,
}

async fn record_ar_payment_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<RecordArPaymentBody>,
) -> ApiResult<Json<ArPaymentResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let mgr = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["AR_PAYMENT", "DISCOUNT", "CONSTRUCTION_OVERRIDE"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if body.shift_id.is_none() {
        let _ = state
            .ensure_active_shift_open(&outlet_id, &terminal_id, session_user.as_ref().map(|u| u.id.as_str()))
            .await;
    }
    let payment = state
        .ipc
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: body.idempotency_key,
            outlet_id: Some(outlet_id),
            terminal_id: Some(terminal_id),
            shift_id: body.shift_id,
            customer_id: body.customer_id,
            received_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| "USR-CASHIER-01".to_string()),
            authorized_by_manager_id: mgr,
            wht_deducted_satang: body.wht_deducted_satang,
            wht_certificate_ref: body.wht_certificate_ref,
            settlement_discount_satang: body.settlement_discount_satang,
            notes: body.notes,
            legs: body.legs,
            allocations: body.allocations,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;

    // Cache AR slip hashes in memory anti-fraud set
    if let Ok(hashes) = state.engine.pool().execute_read(|db| {
        let mut stmt = db
            .prepare("SELECT slip_trans_ref_hash FROM ar_payment_legs WHERE ar_payment_id = ?1 AND slip_trans_ref_hash IS NOT NULL")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map(params![&payment.id], |r| r.get::<_, String>(0))
            .map_err(|e| e.to_string())?;
        Ok(rows.flatten().collect::<Vec<String>>())
    }) {
        if let Ok(mut used) = state.used_slip_hashes.lock() {
            for h in hashes {
                used.insert(h);
            }
        }
    }

    Ok(Json(ArPaymentResponseDto { payment }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReverseArPaymentBody {
    ar_payment_id: String,
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    reason: String,
}

async fn reverse_ar_payment_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ReverseArPaymentBody>,
) -> ApiResult<Json<ArPaymentReversalResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let Some(mgr_id) = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["AR_PAYMENT_REVERSAL", "CONSTRUCTION_OVERRIDE"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?
    else {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบรับชำระหนี้ AR",
            locale,
        ));
    };
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let slip_hashes_to_evict = state
        .ipc
        .list_ar_payment_slip_hashes(&body.ar_payment_id)
        .unwrap_or_default();
    let reversal = state
        .ipc
        .reverse_ar_payment(ReverseArPaymentInput {
            ar_payment_id: body.ar_payment_id,
            outlet_id: Some(outlet_id),
            terminal_id: Some(terminal_id),
            shift_id: body.shift_id,
            reason: body.reason,
            performed_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| mgr_id.clone()),
            authorized_by_manager_id: mgr_id,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    state.evict_slip_hashes(&slip_hashes_to_evict);
    Ok(Json(ArPaymentReversalResponseDto { reversal }))
}

async fn list_ar_statements_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ArStatementsListResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let cid = q.get("customerId").map(String::as_str).filter(|s| !s.is_empty());
    let statements = state
        .ipc
        .list_ar_billing_statements(outlet_id, cid, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ArStatementsListResponseDto { statements }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateArStatementBody {
    outlet_id: Option<String>,
    customer_id: String,
    project_id: Option<String>,
    ar_invoice_ids: Option<Vec<String>>,
    due_date_iso: Option<String>,
    notes: Option<String>,
}

async fn create_ar_statement_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateArStatementBody>,
) -> ApiResult<Json<ArStatementResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let statement = state
        .ipc
        .create_ar_billing_statement(CreateArBillingStatementInput {
            outlet_id: body.outlet_id,
            customer_id: body.customer_id,
            project_id: body.project_id,
            due_date_iso: body.due_date_iso,
            ar_invoice_ids: body.ar_invoice_ids.unwrap_or_default(),
            notes: body.notes,
            created_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| "USR-CASHIER-01".to_string()),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ArStatementResponseDto { statement }))
}

async fn ar_aging_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<ArAgingResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
        .map_err(|e| ApiError::from_message(e, locale))?;
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let as_of = q.get("asOfDate").map(String::as_str).filter(|s| !s.is_empty());
    let aging = state
        .ipc
        .generate_ar_aging_report(outlet_id, as_of)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ArAgingResponseDto { aging }))
}

async fn list_returns_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<SalesReturnsQueryResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    if let Some(rid) = q.get("id").filter(|s| !s.trim().is_empty()) {
        let ret = state
            .ipc
            .get_sales_return_by_id(rid)
            .map_err(|e| ApiError::from_message(e, locale))?;
        return Ok(Json(SalesReturnsQueryResponseDto::ById {
            sales_return: sanitize_sales_return_for_role(
                ret.as_ref(),
                session_user.as_ref(),
                state.enforce_api_session_auth,
            ),
        }));
    }
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let so_id = q
        .get("salesOrderId")
        .map(String::as_str)
        .filter(|s| !s.is_empty());
    let list = state
        .ipc
        .list_sales_returns(outlet_id, so_id, 50)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SalesReturnsQueryResponseDto::List {
        sales_returns: sanitize_sales_returns_for_role(
            &list,
            session_user.as_ref(),
            state.enforce_api_session_auth,
        ),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateReturnBody {
    sales_order_id: String,
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    idempotency_key: Option<String>,
    refund_method: SalesReturnRefundMethod,
    restocking_fee_satang: Option<i64>,
    reason: String,
    items: Vec<SalesReturnItemInput>,
}

async fn create_return_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CreateReturnBody>,
) -> ApiResult<Json<SalesReturnResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let Some(mgr_id) = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["SALES_RETURN", "CREDIT_NOTE", "CONSTRUCTION_OVERRIDE"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?
    else {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการออกใบลดหนี้รับคืนวัสดุ (CN)",
            locale,
        ));
    };
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    if body.shift_id.is_none() {
        let _ = state
            .ensure_active_shift_open(&outlet_id, &terminal_id, Some(&mgr_id))
            .await;
    }
    let ret = state
        .ipc
        .create_partial_sales_return(CreatePartialSalesReturnInput {
            idempotency_key: body.idempotency_key,
            sales_order_id: body.sales_order_id,
            outlet_id: Some(outlet_id),
            terminal_id: Some(terminal_id),
            shift_id: body.shift_id,
            refund_method: body.refund_method,
            restocking_fee_satang: body.restocking_fee_satang,
            reason: body.reason,
            performed_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| mgr_id.clone()),
            authorized_by_manager_id: mgr_id,
            items: body.items,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SalesReturnResponseDto {
        sales_return: sanitize_sales_return_for_role(
            Some(&ret),
            session_user.as_ref(),
            state.enforce_api_session_auth,
        ),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReverseReturnBody {
    sales_return_id: String,
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    reason: String,
}

async fn reverse_return_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ReverseReturnBody>,
) -> ApiResult<Json<SalesReturnReversalResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    assert_construction_ready(&state, locale).await?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(
            session_user.as_ref(),
            &[UserRole::Owner, UserRole::Manager, UserRole::Cashier],
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let Some(mgr_id) = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["CREDIT_NOTE_REVERSAL", "SALES_RETURN", "CONSTRUCTION_OVERRIDE"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?
    else {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบลดหนี้ (CN)",
            locale,
        ));
    };
    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let rev = state
        .ipc
        .reverse_sales_return(ReverseSalesReturnInput {
            sales_return_id: body.sales_return_id,
            outlet_id: Some(outlet_id),
            terminal_id: Some(terminal_id),
            shift_id: body.shift_id,
            reason: body.reason,
            performed_by_user_id: session_user
                .as_ref()
                .map(|u| u.id.clone())
                .unwrap_or_else(|| mgr_id.clone()),
            authorized_by_manager_id: mgr_id,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(SalesReturnReversalResponseDto {
        reversal: sanitize_sales_return_for_role(
            Some(&rev),
            session_user.as_ref(),
            state.enforce_api_session_auth,
        ),
    }))
}
