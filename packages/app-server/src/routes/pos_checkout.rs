//! Modular Axum Routes: POS Checkout, Slip Verification, QR Payment, Held Bills, Void & Reprint (`pos_checkout.rs`).

use crate::api_contracts::pos_checkout::{
    CheckoutPrintJobSummaryDto, CheckoutResponseDto, ClaimHeldBillResponseDto,
    HeldBillsListResponseDto, HeldBillsMutationResponseDto, PosOrdersListResponseDto,
    PromptPayQrResponseDto, ReprintJobSummaryDto, ReprintResponseDto, SimulateScanResponseDto,
    ValidateLaoQrResponseDto, VerifySlipStep1ResponseDto, VoidHeldBillItemResponseDto,
    VoidHeldBillResponseDto,
};
use crate::auth_rbac::{
    get_server_default_order_type_for_profile, resolve_profile_feature_flags,
    sanitize_checkout_order_for_role, sanitize_recent_orders_for_role,
};
use crate::error_i18n::{localize_server_message, ApiError, ApiResult};
use crate::state::{AppState, CartLineCalculationInput};
use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::held_bills::{
    ClaimHeldBillInput, HeldBillDraftInput, ReleaseHeldBillClaimInput, UpsertHeldBillInput,
    VoidHeldBillInput, VoidHeldBillItemInput,
};
use rube_core_engine::repositories::types::{VoidSalesOrderInput, VoidSalesOrderResult};
use rube_hal_drivers::payment::{
    build_sample_static_lao_qr_template, build_two_phase_lao_slip_confirmation_modal,
    build_two_phase_slip_confirmation_modal, commit_verified_bot_slip_hash,
    generate_offline_lao_qr_dynamic_qr, generate_offline_prompt_pay_dynamic_qr,
    validate_lao_qr_static_template,
};
use rube_hal_drivers::printer::{
    render_thai_receipt_abb_esc_pos_job, ThaiAbbReceiptLineInput, ThaiAbbReceiptPrintInput,
};
use rube_hal_drivers::scanner::{decode_physical_key_codes_to_barcode, PhysicalKeyCodeEntry};
use rube_shared_contracts::construction::CheckoutConstructionMetaInput;
use rube_shared_contracts::currency::{
    format_foreign_money, format_money, format_vat_rate_percent, CashTenderCurrencyCode,
    CountryCode, ForeignTenderCurrencyCode, FxCashTenderDetailDto, LocaleCode,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, format_milli_units_to_qty_string, TaxMode,
};
use rube_shared_contracts::ipc_commands::{
    BusinessProfile, CheckoutOrderLineInput, CheckoutOrderRequest, CheckoutPaymentMethod,
    PosOrderType, SplitPaymentLegInput, UserRole,
};
use rusqlite::{params, OptionalExtension};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::atomic::Ordering;
use std::sync::Arc;

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/hal/simulate-scan", post(simulate_scan_handler))
        .route("/api/pos/validate-laoqr-template", post(validate_laoqr_handler))
        .route("/api/pos/promptpay-qr", post(promptpay_qr_handler))
        .route("/api/pos/verify-slip-step1", post(verify_slip_step1_handler))
        .route("/api/pos/checkout", post(checkout_handler))
        .route("/api/pos/orders", get(list_orders_handler))
        .route(
            "/api/pos/held-bills",
            get(list_held_bills_handler)
                .post(upsert_held_bill_handler)
                .delete(void_held_bill_handler),
        )
        .route("/api/pos/held-bills/claim", post(claim_held_bill_handler))
        .route("/api/pos/held-bills/release", post(release_held_bill_handler))
        .route("/api/pos/held-bills/void-item", post(void_held_bill_item_handler))
        .route("/api/pos/held-bills/void", post(void_held_bill_handler))
        .route("/api/pos/reprint", post(reprint_handler))
        .route("/api/pos/void", post(void_order_handler))
}

fn format_fx_tender_line(fx: &FxCashTenderDetailDto, locale: LocaleCode) -> String {
    let curr = match fx.currency {
        ForeignTenderCurrencyCode::Thb => CashTenderCurrencyCode::Thb,
        ForeignTenderCurrencyCode::Usd => CashTenderCurrencyCode::Usd,
    };
    let foreign_fmt = format_foreign_money(fx.foreign_amount_satang, curr);
    let prefix = match locale {
        LocaleCode::Lo => "ຮັບເງິນຕ່າງປະເທດ",
        LocaleCode::En => "FX Cash",
        LocaleCode::Th => "รับเงินต่างประเทศ",
    };
    format!("{prefix}: {foreign_fmt} (Rate {})", fx.exchange_rate_whole_lak)
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SimulateScanBody {
    barcode: Option<String>,
}

async fn simulate_scan_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<SimulateScanBody>,
) -> ApiResult<Json<SimulateScanResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    state
        .ensure_seeded_if_appropriate()
        .await
        .map_err(|e| ApiError::from_message(e, locale))?;
    let session_user = state
        .resolve_session_user(&headers)
        .map_err(|e| ApiError::from_message(e, locale))?;
    state
        .require_role(session_user.as_ref(), &[UserRole::Owner])
        .map_err(|e| ApiError::from_message(e, locale))?;

    let barcode = body
        .barcode
        .unwrap_or_else(|| "8851952350161".to_string());
    let entries: Vec<PhysicalKeyCodeEntry> = barcode
        .chars()
        .map(|ch| {
            let code = if ch.is_ascii_digit() {
                format!("Digit{ch}")
            } else if ch.is_ascii_alphabetic() {
                format!("Key{}", ch.to_ascii_uppercase())
            } else {
                "Minus".to_string()
            };
            PhysicalKeyCodeEntry::with_shift(code, ch.is_ascii_uppercase())
        })
        .collect();
    let decoded_str = decode_physical_key_codes_to_barcode(&entries);
    let decoded = if decoded_str.is_empty() {
        None
    } else {
        Some(decoded_str)
    };

    let matched = decoded.as_deref().and_then(|code| {
        state
            .ipc
            .get_inventory_catalog(&state.default_outlet_id)
            .ok()
            .and_then(|list| {
                list.into_iter()
                    .find(|v| v.barcode.as_deref() == Some(code) || v.sku == code)
            })
    });

    Ok(Json(SimulateScanResponseDto {
        search_input_text_after: "",
        first_char_rollback_count: 1,
        decoded_barcode: decoded,
        added_cart_line: matched,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ValidateLaoQrBody {
    raw_template: Option<String>,
    generate_sample: Option<bool>,
    merchant_name: Option<String>,
    merchant_city: Option<String>,
    preview_amount_satang: Option<i64>,
}

async fn validate_laoqr_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ValidateLaoQrBody>,
) -> ApiResult<Json<ValidateLaoQrResponseDto>> {
    let locale = state.get_safe_request_locale(&headers);
    if state.ipc.is_system_onboarded().unwrap_or(false) {
        let session_user = state
            .resolve_session_user(&headers)
            .map_err(|e| ApiError::from_message(e, locale))?;
        state
            .require_role(session_user.as_ref(), &[UserRole::Owner, UserRole::Manager])
            .map_err(|e| ApiError::from_message(e, locale))?;
    }

    let candidate = if body.generate_sample.unwrap_or(false) {
        build_sample_static_lao_qr_template(
            body.merchant_name.as_deref().unwrap_or("RUBE LAO SHOP"),
            body.merchant_city.as_deref().unwrap_or("VIENTIANE"),
            "RUBE0001",
        )
    } else {
        body.raw_template.unwrap_or_default().trim().to_string()
    };

    let validation = validate_lao_qr_static_template(&candidate);
    if !validation.valid {
        return Ok(Json(ValidateLaoQrResponseDto {
            valid: false,
            error_reason: Some(
                validation
                    .error_reason
                    .unwrap_or_else(|| "Invalid LAOQR template".to_string()),
            ),
            normalized_template: None,
            merchant_account_tag: None,
            merchant_name: None,
            merchant_city: None,
            currency_numeric: None,
            preview_payload: None,
            preview_crc_hex: None,
            preview_whole_lak_amount: None,
        }));
    }
    let preview_amount = body
        .preview_amount_satang
        .filter(|a| *a > 0)
        .unwrap_or(3_500_000);
    let dyn_qr =
        generate_offline_lao_qr_dynamic_qr(&validation.normalized_template, preview_amount, None)
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?;

    Ok(Json(ValidateLaoQrResponseDto {
        valid: true,
        error_reason: None,
        normalized_template: Some(validation.normalized_template),
        merchant_account_tag: Some(validation.merchant_account_tag),
        merchant_name: Some(validation.merchant_name),
        merchant_city: Some(validation.merchant_city),
        currency_numeric: Some(validation.currency_numeric),
        preview_payload: Some(dyn_qr.payload),
        preview_crc_hex: Some(dyn_qr.crc_hex),
        preview_whole_lak_amount: Some(dyn_qr.whole_lak_amount),
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PromptPayQrBody {
    outlet_id: Option<String>,
    override_amount_satang: Option<i64>,
    tax_mode: Option<TaxMode>,
    discount_satang: Option<i64>,
    construction_meta: Option<CheckoutConstructionMetaInput>,
    lines: Option<Vec<CartLineCalculationInput>>,
}

async fn promptpay_qr_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<PromptPayQrBody>,
) -> ApiResult<Json<PromptPayQrResponseDto>> {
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

    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let settings = state
        .ipc
        .get_store_identity_settings(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let discount = assert_non_negative_i64(body.discount_satang.unwrap_or(0), "discountSatang")
        .map_err(|e| ApiError::from_message(e.to_string(), locale))?;
    let enforce_cat = session_user
        .as_ref()
        .map(|u| u.role == UserRole::Cashier)
        .unwrap_or(false);
    let totals = state
        .compute_cart_totals(
            body.lines.as_deref().unwrap_or(&[]),
            discount,
            body.tax_mode.unwrap_or(fiscal.default_tax_mode),
            false,
            enforce_cat,
            outlet_id,
            body.construction_meta.as_ref(),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let target_amount = match body.override_amount_satang {
        Some(a) => assert_positive_i64(a, "overrideAmountSatang")
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?,
        None => totals.payable_now_satang,
    };

    if fiscal.country_code == CountryCode::La {
        let tmpl = fiscal.lao_qr_static_template.as_str();
        if tmpl.trim().is_empty() {
            return Err(ApiError::from_message(
                "HTTP 422 ຍັງບໍ່ໄດ້ຕັ້ງຄ່າ LAOQR / BCEL OnePay ຂອງຮ້ານ — ກະລຸນານຳເຂົ້າ QR ໃນໜ້າຕັ້ງຄ່າລະບົບ (LAOQR static template not configured)",
                locale,
            ));
        }
        let qr = generate_offline_lao_qr_dynamic_qr(tmpl, target_amount, None)
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?;
        return Ok(Json(PromptPayQrResponseDto {
            payload: qr.payload,
            crc_hex: qr.crc_hex,
            qr_scheme: "LAOQR",
            prompt_pay_id: if qr.merchant_name.is_empty() {
                settings.store_name.clone()
            } else {
                qr.merchant_name
            },
            store_name: settings.store_name,
            total_satang: target_amount,
            currency_code: "LAK",
        }));
    }

    let qr = generate_offline_prompt_pay_dynamic_qr(&settings.prompt_pay_id, target_amount)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(PromptPayQrResponseDto {
        payload: qr.payload,
        crc_hex: qr.crc_hex,
        qr_scheme: "PROMPTPAY",
        prompt_pay_id: settings.prompt_pay_id,
        store_name: settings.store_name,
        total_satang: target_amount,
        currency_code: "THB",
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VerifySlipStep1Body {
    outlet_id: Option<String>,
    mini_qr_raw: Option<String>,
    sender_bank_code: Option<String>,
    override_amount_satang: Option<i64>,
    tax_mode: Option<TaxMode>,
    discount_satang: Option<i64>,
    construction_meta: Option<CheckoutConstructionMetaInput>,
    lines: Option<Vec<CartLineCalculationInput>>,
}

async fn verify_slip_step1_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<VerifySlipStep1Body>,
) -> ApiResult<Json<VerifySlipStep1ResponseDto>> {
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

    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let discount = assert_non_negative_i64(body.discount_satang.unwrap_or(0), "discountSatang")
        .map_err(|e| ApiError::from_message(e.to_string(), locale))?;
    let enforce_cat = session_user
        .as_ref()
        .map(|u| u.role == UserRole::Cashier)
        .unwrap_or(false);
    let totals = state
        .compute_cart_totals(
            body.lines.as_deref().unwrap_or(&[]),
            discount,
            body.tax_mode.unwrap_or(fiscal.default_tax_mode),
            false,
            enforce_cat,
            outlet_id,
            body.construction_meta.as_ref(),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let expected_satang = match body.override_amount_satang {
        Some(a) => assert_positive_i64(a, "overrideAmountSatang")
            .map_err(|e| ApiError::from_message(e.to_string(), locale))?,
        None => totals.payable_now_satang,
    };

    let raw_qr = body.mini_qr_raw.as_deref().unwrap_or("");
    let mut used_snapshot = state
        .used_slip_hashes
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();

    let modal = if fiscal.country_code == CountryCode::La {
        build_two_phase_lao_slip_confirmation_modal(
            raw_qr,
            body.sender_bank_code.as_deref().unwrap_or("BCEL"),
            expected_satang,
            &mut used_snapshot,
            locale,
        )
    } else {
        build_two_phase_slip_confirmation_modal(raw_qr, expected_satang, &mut used_snapshot)
    };

    let mut is_dup_db = false;
    if modal.verification.valid_format && !modal.verification.trans_ref_sha256_hex.is_empty() {
        if state.check_slip_duplicate_in_db(&modal.verification.trans_ref_sha256_hex) {
            is_dup_db = true;
        }
    }

    let is_dup = modal.verification.is_duplicate || is_dup_db;
    let valid = modal.can_proceed_to_step2_confirm && !is_dup_db;
    let (error_code, error_message_thai) = if !valid {
        let code = if is_dup {
            "DUPLICATE_SLIP"
        } else if fiscal.country_code == CountryCode::La {
            "INVALID_LAO_SLIP"
        } else {
            "INVALID_BOT_QR"
        };
        let err_th = if is_dup_db {
            "ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)"
        } else {
            modal
                .verification
                .error_reason
                .as_deref()
                .unwrap_or("ข้อมูลสลิปไม่ถูกต้อง")
        };
        (Some(code), Some(localize_server_message(err_th, locale)))
    } else {
        (None, None)
    };
    Ok(Json(VerifySlipStep1ResponseDto {
        valid,
        bank_code: modal.sender_bank_code,
        bank_display_name_thai: localize_server_message(&modal.sender_bank_name_thai, locale),
        trans_ref_last4: modal.trans_ref_last4,
        slip_trans_ref_hash: modal.verification.trans_ref_sha256_hex,
        expected_amount_formatted: modal.expected_amount_formatted,
        visual_prompt_thai: localize_server_message(&modal.anti_fraud_warning_banner_thai, locale),
        error_code,
        error_message_thai,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CheckoutBody {
    idempotency_key: Option<String>,
    outlet_id: Option<String>,
    terminal_id: Option<String>,
    shift_id: Option<String>,
    cashier_id: Option<String>,
    order_type: Option<PosOrderType>,
    table_or_queue_no: Option<String>,
    payment_method: CheckoutPaymentMethod,
    cash_tendered_satang: Option<i64>,
    foreign_tender_currency: Option<ForeignTenderCurrencyCode>,
    foreign_tender_amount_satang: Option<i64>,
    slip_trans_ref_raw: Option<String>,
    slip_sender_bank_code: Option<String>,
    split_payments: Option<Vec<SplitPaymentLegInput>>,
    tax_mode: Option<TaxMode>,
    discount_satang: Option<i64>,
    paper_width_px: Option<u16>,
    skip_kds_enqueue: Option<bool>,
    held_bill_id: Option<String>,
    expected_held_bill_version: Option<i64>,
    held_bill_claim_token: Option<String>,
    construction_meta: Option<CheckoutConstructionMetaInput>,
    lines: Vec<CheckoutOrderLineInput>,
}

async fn checkout_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<CheckoutBody>,
) -> ApiResult<Json<CheckoutResponseDto>> {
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

    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id)
        .to_string();
    let terminal_id = state.resolve_terminal_id(&headers, body.terminal_id.as_deref());
    let explicit_shift = body
        .shift_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if explicit_shift.is_none() {
        state
            .ensure_active_shift_open(
                &outlet_id,
                &terminal_id,
                session_user
                    .as_ref()
                    .map(|u| u.id.as_str())
                    .or(body.cashier_id.as_deref()),
            )
            .await
            .map_err(|e| ApiError::from_message(e, locale))?;
    }

    let resolved_shift_id = match explicit_shift {
        Some(sid) => sid,
        None => state
            .ipc
            .get_active_shift(&outlet_id, &terminal_id)
            .map_err(|e| ApiError::from_message(e, locale))?
            .map(|s| s.id)
            .ok_or_else(|| {
                ApiError::from_message(
                    format!(
                        "HTTP 409 No active OPEN cashier shift found for terminal {terminal_id}. Please open a shift before checkout."
                    ),
                    locale,
                )
            })?,
    };

    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let tax_mode = body.tax_mode.unwrap_or(fiscal.default_tax_mode);
    let discount_satang = assert_non_negative_i64(body.discount_satang.unwrap_or(0), "discountSatang")
        .map_err(|e| ApiError::from_message(e.to_string(), locale))?;

    let manager_user_id = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["POS_CHECKOUT", "DISCOUNT", "PRICE_OVERRIDE", "CREDIT_LIMIT"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let is_cashier_no_override = (session_user
        .as_ref()
        .map(|u| u.role == UserRole::Cashier)
        .unwrap_or(false)
        || (state.enforce_api_session_auth && session_user.is_none()))
        && manager_user_id.is_none();

    let active_profile = state
        .ipc
        .get_verified_business_profile_mode()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let active_flags = resolve_profile_feature_flags(active_profile);
    if body.construction_meta.is_some() && active_profile != BusinessProfile::Construction {
        return Err(ApiError::from_message(
            "HTTP 403 Forbidden: ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น",
            locale,
        ));
    }

    let idempotency_key = body
        .idempotency_key
        .as_deref()
        .map(str::trim)
        .filter(|s| s.len() >= 8)
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "IDEM-UI-{}-{}",
                epoch_millis_now(),
                state.checkout_seq.fetch_add(1, Ordering::Relaxed)
            )
        });

    let req_dto = CheckoutOrderRequest {
        idempotency_key,
        outlet_id: outlet_id.clone(),
        terminal_id,
        shift_id: resolved_shift_id,
        cashier_id: state.authoritative_actor_id(
            session_user.as_ref(),
            body.cashier_id.as_deref(),
            "USR-CASHIER-01",
        ),
        order_type: body
            .order_type
            .unwrap_or_else(|| get_server_default_order_type_for_profile(active_profile)),
        table_or_queue_no: body.table_or_queue_no.clone(),
        tax_mode,
        discount_satang,
        payment_method: body.payment_method,
        cash_tendered_satang: body.cash_tendered_satang,
        foreign_tender_currency: body.foreign_tender_currency,
        foreign_tender_amount_satang: body.foreign_tender_amount_satang,
        slip_trans_ref_raw: body.slip_trans_ref_raw,
        slip_sender_bank_code: body.slip_sender_bank_code,
        split_payments: body.split_payments,
        skip_kds_enqueue: body.skip_kds_enqueue,
        held_bill_id: body.held_bill_id.filter(|s| !s.trim().is_empty()),
        expected_held_bill_version: body.expected_held_bill_version,
        held_bill_claim_token: body.held_bill_claim_token.filter(|s| !s.trim().is_empty()),
        enforce_catalog_pricing: Some(is_cashier_no_override),
        enforce_cashier_discount_policy: Some(is_cashier_no_override),
        authorized_by_manager_id: manager_user_id,
        construction_meta: body.construction_meta,
        lines: body.lines,
    };

    // R2-M06: Validate receipt paperWidthPx BEFORE committing checkout so invalid width never orphans a committed order
    let printer_cfg = state.get_printer_config();
    let width_px = match body.paper_width_px {
        Some(384) => 384u16,
        Some(576) => 576u16,
        Some(invalid) => {
            return Err(ApiError::from_message(
                format!(
                    "HTTP 400 Bad Request: paperWidthPx ต้องเป็น 384 (58mm) หรือ 576 (80mm) เท่านั้น (ได้รับ {invalid})"
                ),
                locale,
            ));
        }
        None => {
            if printer_cfg.paper_width_mm == 58 {
                384
            } else {
                576
            }
        }
    };

    let order = state
        .ipc
        .checkout_sales_order(req_dto)
        .map_err(|e| ApiError::from_message(e, locale))?;

    // Commit ALL verified slip hashes across single & split legs
    if let Ok(mut used) = state.used_slip_hashes.lock() {
        let hashes: Vec<&str> = if let Some(ref list) = order.slip_trans_ref_hashes {
            if !list.is_empty() {
                list.iter().map(String::as_str).collect()
            } else if let Some(ref h) = order.slip_trans_ref_hash {
                vec![h.as_str()]
            } else {
                Vec::new()
            }
        } else if let Some(ref h) = order.slip_trans_ref_hash {
            vec![h.as_str()]
        } else {
            Vec::new()
        };
        for h in hashes {
            commit_verified_bot_slip_hash(h, &mut used);
        }
    }

    // Settle Guest QR table orders/service calls if enabled for active profile
    if active_flags.enable_guest_qr_ordering {
        let table_label = body
            .table_or_queue_no
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                order
                    .settled_held_bill_table_label
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
        if let Some(tbl) = table_label {
            let actor = session_user
                .as_ref()
                .map(|u| u.id.as_str())
                .unwrap_or("USR-CASHIER-01");
            let _ = state
                .ipc
                .settle_table_qr_orders_and_sessions(&outlet_id, tbl, actor);
        }
    }

    // Render 203-DPI ESC/POS receipt from committed `order.lines` (never from request body!)
    let settings = state
        .ipc
        .get_store_identity_settings(&outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let has_cash_leg = order
        .payments
        .iter()
        .any(|p| p.payment_method == CheckoutPaymentMethod::Cash);
    let fmt = |s: i64| format_money(s, fiscal.currency_code);
    let default_unit = match fiscal.receipt_locale {
        LocaleCode::En => "pcs",
        LocaleCode::Lo => "ອັນ",
        LocaleCode::Th => "ชิ้น",
    };

    let receipt_lines: Vec<ThaiAbbReceiptLineInput> = order
        .lines
        .iter()
        .map(|l| {
            let mut parts: Vec<String> = Vec::new();
            if !l.selected_modifiers.is_empty() {
                parts.push(
                    l.selected_modifiers
                        .iter()
                        .map(|m| m.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                );
            }
            if let Some(ref c) = l.cut_instructions {
                if !c.is_empty() {
                    parts.push(c.clone());
                }
            }
            if let Some(ref s) = l.serial_or_lot_tag {
                if !s.is_empty() {
                    parts.push(format!("S/N·Lot: {s}"));
                }
            }
            if let Some(ref t) = l.tint_formula_code {
                if !t.is_empty() {
                    parts.push(format!("Shade: {t}"));
                }
            }
            let qty_disp = l.sold_qty_milli.unwrap_or(l.quantity_milli);
            let unit_disp = l
                .sold_uom_name
                .as_deref()
                .or_else(|| l.unit_name.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or(default_unit);
            ThaiAbbReceiptLineInput {
                item_name: l.item_name.clone(),
                quantity_formatted: format_milli_units_to_qty_string(qty_disp, unit_disp),
                line_total_formatted: fmt(l.line_total_satang),
                modifiers_text: if parts.is_empty() {
                    None
                } else {
                    Some(parts.join(" · "))
                },
            }
        })
        .collect();

    let split_lines = if order.payments.len() > 1 {
        let prefix = match fiscal.receipt_locale {
            LocaleCode::Lo => "  • ແຍກຈ່າຍ",
            LocaleCode::En => "  • Split",
            LocaleCode::Th => "  • แยกจ่าย",
        };
        Some(
            order
                .payments
                .iter()
                .map(|p| {
                    let method_disp = if p.payment_method == CheckoutPaymentMethod::PromptpayQr
                        && fiscal.country_code == CountryCode::La
                    {
                        "LAOQR / OnePay".to_string()
                    } else {
                        serde_json::to_value(p.payment_method)
                            .ok()
                            .and_then(|v| v.as_str().map(str::to_string))
                            .unwrap_or_else(|| "CASH".to_string())
                    };
                    let ref_tail = p
                        .slip_trans_ref_last4
                        .as_deref()
                        .map(|r| format!(" (Ref *{r})"))
                        .unwrap_or_default();
                    format!("{prefix} {method_disp}: {}{ref_tail}", fmt(p.amount_satang))
                })
                .collect(),
        )
    } else {
        None
    };

    let manual_disc = order
        .manual_discount_satang
        .unwrap_or_else(|| (order.discount_satang - order.cash_rounding_discount_satang.unwrap_or(0)).max(0));

    let rendered = render_thai_receipt_abb_esc_pos_job(&ThaiAbbReceiptPrintInput {
        store_name: settings.store_name,
        store_address: Some(fiscal.store_address),
        tax_id: settings.tax_id,
        branch_code: settings.branch_code,
        pos_reg_no: settings.rd_pos_reg_no,
        receipt_number: order.receipt_number.clone(),
        abb_tax_invoice_no: order.abb_tax_invoice_no.clone(),
        country_code: Some(fiscal.country_code),
        receipt_locale: Some(fiscal.receipt_locale),
        vat_rate_percent_label: Some(format_vat_rate_percent(fiscal.vat_rate_bps)),
        tax_mode: Some(order.tax_mode),
        lines: receipt_lines,
        subtotal_formatted: fmt(order.subtotal_satang),
        discount_formatted: fmt(manual_disc),
        cash_rounding_discount_formatted: order
            .cash_rounding_discount_satang
            .filter(|v| *v > 0)
            .map(fmt),
        net_before_tax_formatted: fmt(order.net_before_tax_satang),
        tax_formatted: fmt(order.tax_satang),
        total_formatted: fmt(order.total_satang),
        payment_method: order.payment_method,
        payment_summary_label: Some(order.payment_summary_label.clone()),
        split_payment_lines: split_lines,
        cash_tendered_formatted: order.cash_tendered_satang.map(fmt),
        change_given_formatted: order.change_given_satang.map(fmt),
        fx_tender_summary_line: order
            .fx_tender
            .as_ref()
            .map(|fx| format_fx_tender_line(fx, fiscal.receipt_locale)),
        slip_ref_last4: order.slip_trans_ref_last4.clone(),
        kick_cash_drawer: has_cash_leg && printer_cfg.auto_kick_drawer_on_cash,
        width_px: Some(width_px),
    })
    .map_err(|e| ApiError::from_message(e, locale))?;

    let print_job_summary = CheckoutPrintJobSummaryDto {
        formatted_text_lines: rendered.formatted_text_lines.clone(),
        packets_count: rendered.packets.len(),
        max_packet_byte_length: rendered.max_packet_byte_length,
        width_px: rendered.width_px,
        total_height_px: rendered.total_height_px,
        kick_drawer_command_included: rendered.kick_drawer_command_included,
        cut_paper_command_included: rendered.cut_paper_command_included,
    };
    let spool_result = state.printer_spooler.submit_print_job(
        order.sales_order_id.clone(),
        order.receipt_number.clone(),
        rendered,
    );

    // Non-blocking Cloud Companion event hook (0 ops when disabled)
    state.cloud_events.on_order_completed(&outlet_id);

    let sanitized_order = sanitize_checkout_order_for_role(
        &order,
        session_user.as_ref(),
        state.enforce_api_session_auth,
    );

    Ok(Json(CheckoutResponseDto {
        order: sanitized_order,
        print_job: print_job_summary,
        spool_result,
    }))
}

async fn list_orders_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<PosOrdersListResponseDto>> {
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
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let limit = q
        .get("limit")
        .and_then(|s| s.parse::<usize>().ok())
        .unwrap_or(100);
    let orders = state
        .ipc
        .list_recent_sales_orders(outlet_id, limit)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(PosOrdersListResponseDto {
        orders: sanitize_recent_orders_for_role(
            &orders,
            session_user.as_ref(),
            state.enforce_api_session_auth,
        ),
    }))
}

async fn list_held_bills_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Query(q): Query<HashMap<String, String>>,
) -> ApiResult<Json<HeldBillsListResponseDto>> {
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
    let outlet_id = q
        .get("outletId")
        .map(String::as_str)
        .unwrap_or(&state.default_outlet_id);
    let held_bills = state
        .ipc
        .list_held_bills(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(HeldBillsListResponseDto { held_bills }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpsertHeldBillBody {
    outlet_id: Option<String>,
    actor_user_id: Option<String>,
    claim_token: Option<String>,
    keep_claim: Option<bool>,
    void_reason: Option<String>,
    bill: serde_json::Value,
}

async fn upsert_held_bill_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<UpsertHeldBillBody>,
) -> ApiResult<Json<HeldBillsMutationResponseDto>> {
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

    let outlet_id = body
        .outlet_id
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let manager_user_id = state
        .resolve_optional_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["POS_CHECKOUT", "DISCOUNT", "PRICE_OVERRIDE", "CREDIT_LIMIT"]),
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let enforce_disc = (session_user
        .as_ref()
        .map(|u| u.role == UserRole::Cashier)
        .unwrap_or(false)
        || (state.enforce_api_session_auth && session_user.is_none()))
        && manager_user_id.is_none();

    let bill_draft: HeldBillDraftInput = serde_json::from_value(body.bill)
        .map_err(|e| ApiError::from_message(format!("HTTP 400 Invalid held bill payload: {e}"), locale))?;
    let held_bills = state
        .ipc
        .upsert_held_bill(UpsertHeldBillInput {
            outlet_id: Some(outlet_id),
            actor_user_id: Some(state.authoritative_actor_id(
                session_user.as_ref(),
                body.actor_user_id.as_deref(),
                "USR-CASHIER-01",
            )),
            bill: bill_draft,
            claim_token: body.claim_token,
            keep_claim: Some(body.keep_claim.unwrap_or(false)),
            authorized_by_manager_id: manager_user_id,
            enforce_cashier_discount_policy: Some(enforce_disc),
            void_reason: body.void_reason,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(HeldBillsMutationResponseDto {
        ok: true,
        held_bills,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ClaimHeldBillBody {
    outlet_id: Option<String>,
    id: String,
    claim_token: Option<String>,
    claimed_by_user_id: Option<String>,
    claimed_by_name: Option<String>,
    force_takeover: Option<bool>,
}

async fn claim_held_bill_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ClaimHeldBillBody>,
) -> ApiResult<Json<ClaimHeldBillResponseDto>> {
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

    let claimed = state
        .ipc
        .claim_held_bill(ClaimHeldBillInput {
            outlet_id: Some(
                body.outlet_id
                    .unwrap_or_else(|| state.default_outlet_id.clone()),
            ),
            id: body.id,
            claim_token: body.claim_token,
            claimed_by_user_id: Some(state.authoritative_actor_id(
                session_user.as_ref(),
                body.claimed_by_user_id.as_deref(),
                "USR-CASHIER-01",
            )),
            claimed_by_name: Some(
                session_user
                    .as_ref()
                    .map(|u| u.display_name.clone())
                    .or(body.claimed_by_name)
                    .unwrap_or_else(|| "Cashier".to_string()),
            ),
            force_takeover: Some(body.force_takeover.unwrap_or(false)),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(ClaimHeldBillResponseDto {
        ok: true,
        held_bill: claimed.held_bill,
        held_bills: claimed.held_bills,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReleaseHeldBillBody {
    outlet_id: Option<String>,
    id: String,
    claim_token: Option<String>,
    force: Option<bool>,
}

async fn release_held_bill_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ReleaseHeldBillBody>,
) -> ApiResult<Json<HeldBillsMutationResponseDto>> {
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

    let held_bills = state
        .ipc
        .release_held_bill_claim(ReleaseHeldBillClaimInput {
            outlet_id: Some(
                body.outlet_id
                    .unwrap_or_else(|| state.default_outlet_id.clone()),
            ),
            id: body.id,
            claim_token: body.claim_token,
            actor_user_id: session_user.as_ref().map(|u| u.id.clone()),
            force: Some(body.force.unwrap_or(false)),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(HeldBillsMutationResponseDto {
        ok: true,
        held_bills,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoidHeldBillItemBody {
    outlet_id: Option<String>,
    id: String,
    expected_version: Option<i64>,
    target_cart_key: String,
    next_quantity_milli: i64,
    void_reason: Option<String>,
    voided_by_user_id: Option<String>,
}

async fn void_held_bill_item_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<VoidHeldBillItemBody>,
) -> ApiResult<Json<VoidHeldBillItemResponseDto>> {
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
    let (_, approver) = state
        .resolve_manager_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["VOID_HELD_BILL_ITEM", "VOID_HELD_BILL"]),
            "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติลบ/ลดรายการในบิลพัก",
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let reason = body.void_reason.unwrap_or_default().trim().to_string();
    if reason.chars().count() < 2 {
        return Err(ApiError::from_message(
            "HTTP 400 กรุณาระบุเหตุผลการลดหรือยกเลิกรายการในบิลพัก",
            locale,
        ));
    }
    let actor = approver
        .map(|a| a.id)
        .unwrap_or_else(|| {
            state.authoritative_actor_id(
                session_user.as_ref(),
                body.voided_by_user_id.as_deref(),
                "USR-OWNER-01",
            )
        });
    let res = state
        .ipc
        .void_held_bill_item(VoidHeldBillItemInput {
            outlet_id: Some(
                body.outlet_id
                    .unwrap_or_else(|| state.default_outlet_id.clone()),
            ),
            id: body.id,
            expected_version: body.expected_version,
            target_cart_key: body.target_cart_key,
            next_quantity_milli: body.next_quantity_milli,
            voided_by_user_id: actor,
            void_reason: reason,
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(VoidHeldBillItemResponseDto {
        ok: true,
        result: res,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoidHeldBillBody {
    outlet_id: Option<String>,
    actor_user_id: Option<String>,
    id: String,
    void_reason: Option<String>,
}

async fn void_held_bill_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<VoidHeldBillBody>,
) -> ApiResult<Json<VoidHeldBillResponseDto>> {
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
    let (enforced, approver) = state
        .resolve_manager_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["VOID_HELD_BILL"]),
            "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิลพัก",
        )
        .map_err(|e| ApiError::from_message(e, locale))?;
    let reason = body.void_reason.unwrap_or_default().trim().to_string();
    if enforced && reason.chars().count() < 2 {
        return Err(ApiError::from_message(
            "HTTP 400 กรุณาระบุเหตุผลการยกเลิกบิลพัก",
            locale,
        ));
    }
    let actor = approver
        .map(|a| a.id)
        .unwrap_or_else(|| {
            state.authoritative_actor_id(
                session_user.as_ref(),
                body.actor_user_id.as_deref(),
                "USR-OWNER-01",
            )
        });
    let res = state
        .ipc
        .void_held_bill(VoidHeldBillInput {
            outlet_id: Some(
                body.outlet_id
                    .unwrap_or_else(|| state.default_outlet_id.clone()),
            ),
            id: body.id,
            voided_by_user_id: actor,
            void_reason: if reason.is_empty() {
                "Voided via POS API".to_string()
            } else {
                reason
            },
        })
        .map_err(|e| ApiError::from_message(e, locale))?;
    Ok(Json(VoidHeldBillResponseDto {
        ok: true,
        held_bills: res.held_bills,
        voided_bill_id: res.voided_bill_id,
        cancelled_kds_order_ids: res.cancelled_kds_order_ids,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReprintBody {
    sales_order_id: String,
    outlet_id: Option<String>,
}

async fn reprint_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<ReprintBody>,
) -> ApiResult<Json<ReprintResponseDto>> {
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
    let outlet_id = body
        .outlet_id
        .as_deref()
        .unwrap_or(&state.default_outlet_id);
    let target = state
        .ipc
        .list_recent_sales_orders(outlet_id, 200)
        .map_err(|e| ApiError::from_message(e, locale))?
        .into_iter()
        .find(|o| o.sales_order_id == body.sales_order_id)
        .ok_or_else(|| {
            ApiError::from_message(
                format!("HTTP 404 Sales order {} not found", body.sales_order_id),
                locale,
            )
        })?;

    let settings = state
        .ipc
        .get_store_identity_settings(outlet_id)
        .map_err(|e| ApiError::from_message(e, locale))?;
    let fiscal = state
        .ipc
        .get_fiscal_config()
        .map_err(|e| ApiError::from_message(e, locale))?;
    let printer_cfg = state.get_printer_config();
    let fmt = |s: i64| format_money(s, fiscal.currency_code);
    let copy_tag = match fiscal.receipt_locale {
        LocaleCode::Lo => "[ສຳເນົາ/REPRINT]",
        LocaleCode::En => "[COPY/REPRINT]",
        LocaleCode::Th => "[สำเนา/REPRINT]",
    };

    let lines: Vec<ThaiAbbReceiptLineInput> = target
        .lines
        .iter()
        .map(|l| {
            let mut parts: Vec<String> = Vec::new();
            if !l.modifiers.is_empty() {
                parts.push(
                    l.modifiers
                        .iter()
                        .map(|m| m.name.as_str())
                        .collect::<Vec<_>>()
                        .join(", "),
                );
            }
            if let Some(ref c) = l.cut_instructions {
                if !c.is_empty() {
                    parts.push(c.clone());
                }
            }
            if let Some(ref s) = l.serial_or_lot_tag {
                if !s.is_empty() {
                    parts.push(format!("S/N·Lot: {s}"));
                }
            }
            if let Some(ref t) = l.tint_formula_code {
                if !t.is_empty() {
                    parts.push(format!("Shade: {t}"));
                }
            }
            ThaiAbbReceiptLineInput {
                item_name: l.item_name.clone(),
                quantity_formatted: format_milli_units_to_qty_string(
                    l.sold_qty_milli.unwrap_or(l.quantity_milli),
                    l.sold_uom_name.as_deref().unwrap_or(&l.unit_name),
                ),
                line_total_formatted: fmt(l.line_total_satang),
                modifiers_text: if parts.is_empty() {
                    None
                } else {
                    Some(parts.join(" · "))
                },
            }
        })
        .collect();

    let manual_disc = target.manual_discount_satang.unwrap_or_else(|| {
        (target.discount_satang - target.cash_rounding_discount_satang.unwrap_or(0)).max(0)
    });

    let rendered = render_thai_receipt_abb_esc_pos_job(&ThaiAbbReceiptPrintInput {
        store_name: format!("{} {copy_tag}", settings.store_name),
        store_address: Some(fiscal.store_address),
        tax_id: settings.tax_id,
        branch_code: settings.branch_code,
        pos_reg_no: settings.rd_pos_reg_no,
        receipt_number: target.receipt_number.clone(),
        abb_tax_invoice_no: target
            .abb_tax_invoice_no
            .clone()
            .unwrap_or_else(|| "-".to_string()),
        country_code: Some(fiscal.country_code),
        receipt_locale: Some(fiscal.receipt_locale),
        vat_rate_percent_label: Some(format_vat_rate_percent(fiscal.vat_rate_bps)),
        tax_mode: Some(target.tax_mode),
        lines,
        subtotal_formatted: fmt(target.subtotal_satang),
        discount_formatted: fmt(manual_disc),
        cash_rounding_discount_formatted: target
            .cash_rounding_discount_satang
            .filter(|v| *v > 0)
            .map(fmt),
        net_before_tax_formatted: fmt(target.net_before_tax_satang),
        tax_formatted: fmt(target.tax_satang),
        total_formatted: fmt(target.total_satang),
        payment_method: target.payment_method,
        payment_summary_label: Some(target.payment_summary_label.clone()),
        split_payment_lines: None,
        cash_tendered_formatted: target.cash_tendered_satang.map(fmt),
        change_given_formatted: target.change_given_satang.map(fmt),
        fx_tender_summary_line: target
            .fx_tender
            .as_ref()
            .map(|fx| format_fx_tender_line(fx, fiscal.receipt_locale)),
        slip_ref_last4: target.slip_trans_ref_last4.clone(),
        kick_cash_drawer: false,
        width_px: Some(if printer_cfg.paper_width_mm == 58 { 384 } else { 576 }),
    })
    .map_err(|e| ApiError::from_message(e, locale))?;

    let print_job = ReprintJobSummaryDto {
        formatted_text_lines: rendered.formatted_text_lines.clone(),
        packets_count: rendered.packets.len(),
        max_packet_byte_length: rendered.max_packet_byte_length,
        total_height_px: rendered.total_height_px,
    };
    let spool_result = state.printer_spooler.submit_print_job(
        target.sales_order_id,
        format!("{}-COPY", target.receipt_number),
        rendered,
    );
    Ok(Json(ReprintResponseDto {
        print_job,
        spool_result,
    }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VoidOrderBody {
    sales_order_id: String,
    outlet_id: Option<String>,
    voided_by_user_id: Option<String>,
    void_reason: Option<String>,
}

async fn void_order_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(body): Json<VoidOrderBody>,
) -> ApiResult<Json<VoidSalesOrderResult>> {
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
    let (_, approver) = state
        .resolve_manager_override_approver_for_scopes(
            &headers,
            session_user.as_ref(),
            Some(&["VOID_ORDER"]),
            "HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิล",
        )
        .map_err(|e| ApiError::from_message(e, locale))?;

    let effective_actor_id = approver
        .as_ref()
        .map(|a| a.id.clone())
        .unwrap_or_else(|| {
            state.authoritative_actor_id(
                session_user.as_ref(),
                body.voided_by_user_id.as_deref(),
                "USR-OWNER-01",
            )
        });
    let effective_actor_name = approver
        .as_ref()
        .map(|a| a.display_name.clone())
        .or_else(|| session_user.as_ref().map(|u| u.display_name.clone()))
        .unwrap_or_else(|| effective_actor_id.clone());

    let db_outlet = state
        .engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT outlet_id FROM sales_orders WHERE id = ?1",
                params![&body.sales_order_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        })
        .ok()
        .flatten();
    let resolved_outlet = body
        .outlet_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or(db_outlet)
        .unwrap_or_else(|| state.default_outlet_id.clone());
    let reason = body
        .void_reason
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Voided from POS UI")
        .to_string();

    let void_res = state
        .ipc
        .void_sales_order(VoidSalesOrderInput {
            sales_order_id: body.sales_order_id,
            voided_by_user_id: effective_actor_id,
            void_reason: reason.clone(),
        })
        .map_err(|e| ApiError::from_message(e, locale))?;

    state.evict_slip_hashes(&void_res.released_slip_hashes);

    state.cloud_events.on_order_voided(
        &resolved_outlet,
        &void_res.sales_order_id,
        &void_res.receipt_number,
        void_res.refunded_total_satang,
        &reason,
        &effective_actor_name,
    );

    Ok(Json(void_res))
}
