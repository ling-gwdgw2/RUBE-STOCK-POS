//! Auth Tokens (HMAC-SHA256), PIN Lockout, RBAC Sanitizers & Profile Feature Guards (`auth_rbac.rs`).

use axum::http::HeaderMap;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use hmac::{Hmac, Mac};
use rube_core_engine::repositories::epoch_millis_now;
use rube_core_engine::repositories::types::{
    CashDrawerMovementRecord, CatalogVariantDetailDto, CategoryDto, CheckoutOrderResult,
    KitchenOrderTicketDto, SalesOrderHistoryDto, ShiftZReportDto, StaffUserDto,
};
use rube_shared_contracts::construction::SalesReturnDto;
use rube_shared_contracts::ipc_commands::{BusinessProfile, PosOrderType, PosShiftDto, UserRole};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::{HashMap, HashSet};
use subtle::ConstantTimeEq;

type HmacSha256 = Hmac<Sha256>;

pub const SESSION_TOKEN_TTL_MS: i64 = 16 * 60 * 60 * 1_000;
pub const OVERRIDE_TOKEN_TTL_MS: i64 = 3 * 60 * 1_000;
pub const PIN_MAX_FAILURES_BEFORE_LOCKOUT: usize = 5;
pub const PIN_FAILURE_WINDOW_MS: i64 = 5 * 60 * 1_000;
pub const PIN_MAX_EXPONENTIAL_LOCKOUT_MS: i64 = 15 * 60 * 1_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum AuthTokenPurpose {
    Session,
    Override,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthTokenPayload {
    pub uid: String,
    pub purpose: AuthTokenPurpose,
    #[serde(default)]
    pub iat: i64,
    pub exp: i64,
    pub nonce: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scope: Option<String>,
}

pub fn normalize_override_scope(raw: Option<&str>) -> Option<String> {
    let clean: String = raw?
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(48)
        .collect();
    if clean.is_empty() {
        None
    } else {
        Some(clean)
    }
}

pub fn issue_signed_auth_token(
    secret: &str,
    user_id: &str,
    purpose: AuthTokenPurpose,
) -> Result<(String, i64), String> {
    issue_signed_auth_token_with_scope(secret, user_id, purpose, None)
}

pub fn issue_signed_auth_token_with_scope(
    secret: &str,
    user_id: &str,
    purpose: AuthTokenPurpose,
    override_scope: Option<&str>,
) -> Result<(String, i64), String> {
    let ttl = match purpose {
        AuthTokenPurpose::Override => OVERRIDE_TOKEN_TTL_MS,
        AuthTokenPurpose::Session => SESSION_TOKEN_TTL_MS,
    };
    let now_ms = epoch_millis_now();
    let expires_at_ms = now_ms + ttl;
    let mut nonce_bytes = [0u8; 8];
    getrandom::getrandom(&mut nonce_bytes).map_err(|e| format!("CSPRNG error: {e}"))?;
    let scope = if purpose == AuthTokenPurpose::Override {
        normalize_override_scope(override_scope)
    } else {
        None
    };
    let payload = AuthTokenPayload {
        uid: user_id.to_string(),
        purpose,
        iat: now_ms,
        exp: expires_at_ms,
        nonce: hex::encode(nonce_bytes),
        scope,
    };
    let payload_json = serde_json::to_string(&payload).map_err(|e| e.to_string())?;
    let payload_b64 = URL_SAFE_NO_PAD.encode(payload_json.as_bytes());
    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| format!("HMAC key error: {e}"))?;
    mac.update(payload_b64.as_bytes());
    let sig_hex = hex::encode(mac.finalize().into_bytes());
    Ok((format!("{payload_b64}.{sig_hex}"), expires_at_ms))
}

pub fn verify_signed_auth_token(
    secret: &str,
    raw_token: &str,
    expected_purpose: AuthTokenPurpose,
    revoked_nonces: &HashSet<String>,
) -> Result<AuthTokenPayload, String> {
    let invalid_err = |th_session: &str| -> String {
        if expected_purpose == AuthTokenPurpose::Override {
            // BUG-07: Override token failures MUST return HTTP 403 (never 401)
            // so the frontend never logs out the active cashier session.
            "HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการ (Override Token) ไม่ถูกต้องหรือหมดอายุ กรุณากด PIN ผู้จัดการใหม่".to_string()
        } else {
            th_session.to_string()
        }
    };

    let parts: Vec<&str> = raw_token.trim().split('.').collect();
    if parts.len() != 2 || parts[0].is_empty() || parts[1].is_empty() {
        return Err(invalid_err("HTTP 401 Unauthorized: รูปแบบ Session Token ไม่ถูกต้อง"));
    }
    let payload_b64 = parts[0];
    let sig_hex = parts[1];

    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).map_err(|e| format!("HMAC key error: {e}"))?;
    mac.update(payload_b64.as_bytes());
    let expected_sig_hex = hex::encode(mac.finalize().into_bytes());

    let provided_bytes = sig_hex.as_bytes();
    let expected_bytes = expected_sig_hex.as_bytes();
    if provided_bytes.len() != expected_bytes.len()
        || !bool::from(provided_bytes.ct_eq(expected_bytes))
    {
        return Err(invalid_err("HTTP 401 Unauthorized: ลายเซ็น Session Token ไม่ถูกต้อง"));
    }

    let decoded = URL_SAFE_NO_PAD
        .decode(payload_b64.as_bytes())
        .map_err(|_| invalid_err("HTTP 401 Unauthorized: ไม่สามารถอ่าน Session Token ได้"))?;
    let payload: AuthTokenPayload = serde_json::from_slice(&decoded)
        .map_err(|_| invalid_err("HTTP 401 Unauthorized: ไม่สามารถอ่าน Session Token ได้"))?;

    if payload.uid.trim().is_empty()
        || payload.nonce.trim().is_empty()
        || payload.purpose != expected_purpose
    {
        return Err(invalid_err("HTTP 401 Unauthorized: ข้อมูล Session Token ไม่สมบูรณ์"));
    }
    if epoch_millis_now() > payload.exp {
        return Err(invalid_err(
            "HTTP 401 Unauthorized: เซสชันหมดอายุแล้ว กรุณากดรหัส PIN ใหม่",
        ));
    }
    if revoked_nonces.contains(&payload.nonce) {
        return Err(invalid_err("HTTP 401 Unauthorized: เซสชันถูกออกจากระบบแล้ว"));
    }

    Ok(payload)
}

pub fn extract_bearer_token(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get("authorization")?.to_str().ok()?.trim();
    let rest = raw.strip_prefix("Bearer ").or_else(|| raw.strip_prefix("bearer "))?;
    let tok = rest.trim();
    if tok.is_empty() {
        None
    } else {
        Some(tok.to_string())
    }
}

pub fn sign_staff_draft_image_token(secret: &str, draft_id: &str) -> String {
    let Ok(mut mac) = HmacSha256::new_from_slice(secret.as_bytes()) else {
        return String::new();
    };
    mac.update(format!("staff-draft-img:{draft_id}").as_bytes());
    hex::encode(mac.finalize().into_bytes())
        .chars()
        .take(32)
        .collect()
}

pub fn verify_staff_draft_image_token(secret: &str, draft_id: &str, sig: &str) -> bool {
    let clean = sig.trim().to_ascii_lowercase();
    if draft_id.is_empty() || clean.len() != 32 || !clean.bytes().all(|b| b.is_ascii_hexdigit()) {
        return false;
    }
    let expected = sign_staff_draft_image_token(secret, draft_id);
    if expected.len() != clean.len() {
        return false;
    }
    bool::from(clean.as_bytes().ct_eq(expected.as_bytes()))
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub struct PinFailTracker {
    #[serde(default)]
    pub fail_timestamps: Vec<i64>,
    #[serde(default)]
    pub locked_until_ms: i64,
    #[serde(default)]
    pub consecutive_lockouts: u32,
    #[serde(default)]
    pub last_lockout_end_ms: i64,
}

pub fn check_pin_lockout(
    trackers: &mut HashMap<String, PinFailTracker>,
    keys: &[String],
    now_ms: i64,
) -> Result<(), String> {
    for key in keys {
        if let Some(tracker) = trackers.get_mut(key) {
            if tracker.locked_until_ms > now_ms {
                let wait_secs = ((tracker.locked_until_ms - now_ms) + 999) / 1_000;
                return Err(format!(
                    "HTTP 429 Too Many Requests: กดรหัส PIN ผิดติดต่อกันเกินกำหนด กรุณารออีก {wait_secs} วินาทีแล้วลองใหม่"
                ));
            }
            tracker
                .fail_timestamps
                .retain(|ts| now_ms.saturating_sub(*ts) < PIN_FAILURE_WINDOW_MS);
            if tracker.last_lockout_end_ms > 0
                && now_ms.saturating_sub(tracker.last_lockout_end_ms) > PIN_FAILURE_WINDOW_MS
            {
                tracker.consecutive_lockouts = 0;
            }
        }
    }
    Ok(())
}

pub fn record_pin_failure(
    trackers: &mut HashMap<String, PinFailTracker>,
    keys: &[String],
    now_ms: i64,
    lockout_duration_ms: i64,
) {
    let base_ms = lockout_duration_ms.max(1_000);
    for key in keys {
        let entry = trackers.entry(key.clone()).or_default();
        if entry.last_lockout_end_ms > 0
            && now_ms.saturating_sub(entry.last_lockout_end_ms) > PIN_FAILURE_WINDOW_MS
        {
            entry.consecutive_lockouts = 0;
        }
        entry
            .fail_timestamps
            .retain(|ts| now_ms.saturating_sub(*ts) < PIN_FAILURE_WINDOW_MS);
        entry.fail_timestamps.push(now_ms);
        if entry.fail_timestamps.len() >= PIN_MAX_FAILURES_BEFORE_LOCKOUT {
            entry.consecutive_lockouts = entry.consecutive_lockouts.saturating_add(1);
            let exp_shift = entry.consecutive_lockouts.saturating_sub(1).min(5);
            let multiplier = 1i64 << exp_shift;
            let effective_lockout_ms = base_ms
                .saturating_mul(multiplier)
                .min(PIN_MAX_EXPONENTIAL_LOCKOUT_MS);
            entry.locked_until_ms = now_ms + effective_lockout_ms;
            entry.last_lockout_end_ms = entry.locked_until_ms;
            entry.fail_timestamps.clear();
        }
    }
}

pub fn clear_pin_failures(trackers: &mut HashMap<String, PinFailTracker>, keys: &[String]) {
    for key in keys {
        trackers.remove(key);
    }
}

pub fn is_privileged_role(role: Option<UserRole>) -> bool {
    matches!(role, Some(UserRole::Owner) | Some(UserRole::Manager))
}

pub fn require_role(
    session_user: Option<&StaffUserDto>,
    allowed: &[UserRole],
    enforce_auth: bool,
) -> Result<(), String> {
    if !enforce_auth && session_user.is_none() {
        return Ok(());
    }
    let Some(user) = session_user else {
        return Err("HTTP 401 Unauthorized: กรุณายืนยันรหัส PIN พนักงานก่อนทำรายการ".to_string());
    };
    if !allowed.contains(&user.role) {
        return Err(format!(
            "HTTP 403 Forbidden: สิทธิ์ระดับ {:?} ไม่มีสิทธิ์ดำเนินการในส่วนนี้",
            user.role
        ));
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// RBAC JSON Sanitizers (True Blind Drop + MAC/COGS Redaction)
// ---------------------------------------------------------------------------

pub fn sanitize_shift_for_role(
    shift: Option<&PosShiftDto>,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    let Some(s) = shift else {
        return serde_json::Value::Null;
    };
    let mut val = serde_json::to_value(s).unwrap_or(serde_json::Value::Null);
    if !enforce_auth && session_user.is_none() {
        return val;
    }
    let is_open = s.status == rube_shared_contracts::ipc_commands::ShiftStatus::Open;
    if is_open && !is_privileged_role(session_user.map(|u| u.role)) {
        if let Some(obj) = val.as_object_mut() {
            obj.insert("expectedCashSatang".to_string(), serde_json::Value::Null);
            obj.insert("expectedCashRedacted".to_string(), serde_json::Value::Bool(true));
        }
    }
    val
}

pub fn sanitize_catalog_variants_for_role(
    mut items: Vec<serde_json::Value>,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> Vec<serde_json::Value> {
    if !enforce_auth && session_user.is_none() {
        return items;
    }
    if is_privileged_role(session_user.map(|u| u.role)) {
        return items;
    }
    for item in &mut items {
        if let Some(obj) = item.as_object_mut() {
            obj.insert("averageCostMicroBaht".to_string(), serde_json::Value::Null);
            obj.insert(
                "defaultPurchaseCostMicroBaht".to_string(),
                serde_json::Value::Null,
            );
        }
    }
    items
}

pub fn sanitize_recent_orders_for_role(
    orders: &[SalesOrderHistoryDto],
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    let mut val = serde_json::to_value(orders).unwrap_or_else(|_| serde_json::json!([]));
    if (!enforce_auth && session_user.is_none())
        || is_privileged_role(session_user.map(|u| u.role))
    {
        return val;
    }
    if let Some(arr) = val.as_array_mut() {
        for ord in arr {
            if let Some(obj) = ord.as_object_mut() {
                obj.insert("totalCogsMicroBaht".to_string(), serde_json::Value::Null);
                obj.insert("totalCogsMicroBahtString".to_string(), serde_json::Value::Null);
            }
        }
    }
    val
}

pub fn sanitize_drawer_movement_for_role(
    mov: &CashDrawerMovementRecord,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    let mut val = serde_json::to_value(mov).unwrap_or(serde_json::Value::Null);
    if (!enforce_auth && session_user.is_none())
        || is_privileged_role(session_user.map(|u| u.role))
    {
        return val;
    }
    if let Some(obj) = val.as_object_mut() {
        obj.insert("expectedCashAfterSatang".to_string(), serde_json::Value::Null);
        // R3-H08: Also redact individual cash movement amounts for non-privileged roles
        // so an open-shift blind drop cannot be reconstructed by summing drawer movements.
        obj.insert("amountSatang".to_string(), serde_json::Value::Null);
        obj.insert("expectedCashRedacted".to_string(), serde_json::Value::Bool(true));
    }
    val
}

pub fn sanitize_drawer_movements_for_role(
    movs: &[CashDrawerMovementRecord],
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> Vec<serde_json::Value> {
    movs.iter()
        .map(|m| sanitize_drawer_movement_for_role(m, session_user, enforce_auth))
        .collect()
}

pub fn sanitize_checkout_order_for_role(
    order: &CheckoutOrderResult,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    let mut val = serde_json::to_value(order).unwrap_or(serde_json::Value::Null);
    if (!enforce_auth && session_user.is_none())
        || is_privileged_role(session_user.map(|u| u.role))
    {
        return val;
    }
    if let Some(obj) = val.as_object_mut() {
        obj.insert("totalCogsMicroBaht".to_string(), serde_json::Value::Null);
        obj.insert("totalCogsMicroBahtString".to_string(), serde_json::Value::Null);
        if let Some(lines) = obj.get_mut("lines").and_then(|v| v.as_array_mut()) {
            for line in lines {
                if let Some(lobj) = line.as_object_mut() {
                    lobj.insert("lineCogsMicroBaht".to_string(), serde_json::Value::Null);
                }
            }
        }
        if let Some(deds) = obj.get_mut("stockDeductions").and_then(|v| v.as_array_mut()) {
            for ded in deds {
                if let Some(dobj) = ded.as_object_mut() {
                    dobj.insert("unitCostMicroBaht".to_string(), serde_json::Value::Null);
                    dobj.insert("lineCogsMicroBaht".to_string(), serde_json::Value::Null);
                }
            }
        }
    }
    val
}

pub fn sanitize_z_report_for_role(
    mut z_val: serde_json::Value,
    z: &ShiftZReportDto,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    if (!enforce_auth && session_user.is_none())
        || is_privileged_role(session_user.map(|u| u.role))
    {
        return z_val;
    }
    if z.status == rube_shared_contracts::ipc_commands::ShiftStatus::Open {
        if let Some(obj) = z_val.as_object_mut() {
            for key in [
                "expectedCashSatang",
                "expectedDrawerCashFormatted",
                "openingCashSatang",
                "openingCashFormatted",
                "grossSalesSatang",
                "grossSalesFormatted",
                "discountTotalSatang",
                "discountsFormatted",
                "netBeforeTaxSatang",
                "netBeforeTaxFormatted",
                "vatTotalSatang",
                "vat7PercentFormatted",
                "netSalesTotalSatang",
                "netSalesTotalFormatted",
                "cashSalesSatang",
                "cashSalesFormatted",
                "promptPayQrSalesSatang",
                "promptPaySalesFormatted",
                "cardSalesSatang",
                "cardSalesFormatted",
                "voucherSalesSatang",
                "voucherSalesFormatted",
                "paidInSatang",
                "paidInFormatted",
                "paidOutSatang",
                "paidOutFormatted",
                "cashDropSatang",
                "cashDropFormatted",
                "voidedTotalSatang",
                "voidedTotalFormatted",
                "arCollectedCashSatang",
                "arCollectedNonCashSatang",
                "creditNoteCashRefundSatang",
                "creditNoteNonCashRefundSatang",
                "fxCashSummary",
                "fxCashSummaryFormatted",
            ] {
                obj.insert(key.to_string(), serde_json::Value::Null);
            }
            obj.insert("expectedCashRedacted".to_string(), serde_json::Value::Bool(true));
        }
    }
    z_val
}

pub fn sanitize_sales_return_for_role(
    ret: Option<&SalesReturnDto>,
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> serde_json::Value {
    let Some(r) = ret else {
        return serde_json::Value::Null;
    };
    let mut val = serde_json::to_value(r).unwrap_or(serde_json::Value::Null);
    if (!enforce_auth && session_user.is_none())
        || is_privileged_role(session_user.map(|u| u.role))
    {
        return val;
    }
    if let Some(obj) = val.as_object_mut() {
        if let Some(items) = obj.get_mut("items").and_then(|v| v.as_array_mut()) {
            for item in items {
                if let Some(iobj) = item.as_object_mut() {
                    iobj.insert("restoredCogsMicroBaht".to_string(), serde_json::Value::Null);
                }
            }
        }
    }
    val
}

pub fn sanitize_sales_returns_for_role(
    rets: &[SalesReturnDto],
    session_user: Option<&StaffUserDto>,
    enforce_auth: bool,
) -> Vec<serde_json::Value> {
    rets.iter()
        .map(|r| sanitize_sales_return_for_role(Some(r), session_user, enforce_auth))
        .collect()
}

// ---------------------------------------------------------------------------
// Business Profile Feature Matrix & Data Isolation Guards
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProfileFeatureFlags {
    pub profile: BusinessProfile,
    pub default_pos_view: &'static str,
    pub enable_global_barcode_scanner: bool,
    pub enable_scale_barcode_parser: bool,
    pub enable_multi_level_bom: bool,
    pub enable_role_based_modifiers: bool,
    pub enable_kitchen_display_system: bool,
    pub enable_guest_qr_ordering: bool,
    pub enable_construction_suite: bool,
}

pub fn resolve_profile_feature_flags(profile: BusinessProfile) -> ProfileFeatureFlags {
    match profile {
        BusinessProfile::Retail => ProfileFeatureFlags {
            profile,
            default_pos_view: "RETAIL_FAST_GRID",
            enable_global_barcode_scanner: true,
            enable_scale_barcode_parser: true,
            enable_multi_level_bom: false,
            enable_role_based_modifiers: false,
            enable_kitchen_display_system: false,
            enable_guest_qr_ordering: false,
            enable_construction_suite: false,
        },
        BusinessProfile::Hospitality => ProfileFeatureFlags {
            profile,
            default_pos_view: "CAFE_TOUCH_TILES",
            enable_global_barcode_scanner: true,
            enable_scale_barcode_parser: false,
            enable_multi_level_bom: true,
            enable_role_based_modifiers: true,
            enable_kitchen_display_system: true,
            enable_guest_qr_ordering: true,
            enable_construction_suite: false,
        },
        BusinessProfile::Construction => ProfileFeatureFlags {
            profile,
            default_pos_view: "RETAIL_FAST_GRID",
            enable_global_barcode_scanner: true,
            enable_scale_barcode_parser: true,
            enable_multi_level_bom: true,
            enable_role_based_modifiers: false,
            enable_kitchen_display_system: true,
            enable_guest_qr_ordering: false,
            enable_construction_suite: true,
        },
        BusinessProfile::Hybrid => ProfileFeatureFlags {
            profile,
            default_pos_view: "DUAL_SWITCHABLE",
            enable_global_barcode_scanner: true,
            enable_scale_barcode_parser: true,
            enable_multi_level_bom: true,
            enable_role_based_modifiers: true,
            enable_kitchen_display_system: true,
            enable_guest_qr_ordering: true,
            enable_construction_suite: false,
        },
    }
}

pub fn get_server_default_order_type_for_profile(profile: BusinessProfile) -> PosOrderType {
    match profile {
        BusinessProfile::Retail | BusinessProfile::Construction => PosOrderType::Retail,
        BusinessProfile::Hospitality | BusinessProfile::Hybrid => PosOrderType::DineIn,
    }
}

pub fn is_server_category_in_profile(
    cat: &CategoryDto,
    profile: BusinessProfile,
    context: &str,
    has_construction_seed_cats: bool,
) -> bool {
    let id = cat.id.as_str();
    match profile {
        BusinessProfile::Retail => {
            if id == "CAT-CAFE" || id == "CAT-RAW" || id.starts_with("CAT-CONST-") {
                return false;
            }
            true
        }
        BusinessProfile::Hospitality => {
            if id == "CAT-RETAIL" || id.starts_with("CAT-CONST-") {
                return false;
            }
            if context == "POS" && id == "CAT-RAW" {
                return false;
            }
            true
        }
        BusinessProfile::Construction => {
            if id == "CAT-CAFE" || id == "CAT-RAW" {
                return false;
            }
            if has_construction_seed_cats && context == "POS" && id == "CAT-RETAIL" {
                return false;
            }
            true
        }
        BusinessProfile::Hybrid => {
            if id.starts_with("CAT-CONST-") {
                return false;
            }
            if context == "POS" && id == "CAT-RAW" {
                return false;
            }
            true
        }
    }
}

pub fn is_server_variant_in_profile(
    v: &CatalogVariantDetailDto,
    profile: BusinessProfile,
    context: &str,
) -> bool {
    let cat_id = v.category_id.as_deref().unwrap_or("");
    let station = v.kitchen_station.to_ascii_uppercase();
    match profile {
        BusinessProfile::Retail => {
            if cat_id == "CAT-CAFE"
                || cat_id == "CAT-RAW"
                || cat_id.starts_with("CAT-CONST-")
                || station == "PREP"
            {
                return false;
            }
            if context == "POS" && v.base.is_composite {
                return false;
            }
            true
        }
        BusinessProfile::Hospitality => {
            if cat_id == "CAT-RETAIL" || cat_id.starts_with("CAT-CONST-") {
                return false;
            }
            if context == "POS" && (cat_id == "CAT-RAW" || station == "PREP") {
                return false;
            }
            true
        }
        BusinessProfile::Construction => {
            if cat_id == "CAT-CAFE"
                || cat_id == "CAT-RAW"
                || station == "PREP"
                || v.base.id.starts_with("VAR-RET-")
                || v.base.id.starts_with("VAR-CAFE-")
                || v.base.id.starts_with("VAR-RAW-")
            {
                return false;
            }
            true
        }
        BusinessProfile::Hybrid => {
            if cat_id.starts_with("CAT-CONST-") {
                return false;
            }
            if context == "POS" && (cat_id == "CAT-RAW" || station == "PREP") {
                return false;
            }
            true
        }
    }
}

pub fn filter_server_kds_tickets_for_profile(
    tickets: Vec<KitchenOrderTicketDto>,
    profile: BusinessProfile,
) -> Vec<KitchenOrderTicketDto> {
    let flags = resolve_profile_feature_flags(profile);
    if !flags.enable_kitchen_display_system {
        return Vec::new();
    }
    tickets
        .into_iter()
        .filter(|t| {
            let st = t.station.to_ascii_uppercase();
            let is_yard = st.starts_with("YARD")
                || st == "CUTTING"
                || st == "STEEL"
                || st == "CEMENT"
                || st == "DELIVERY";
            match profile {
                BusinessProfile::Construction => is_yard,
                BusinessProfile::Hospitality | BusinessProfile::Hybrid => !is_yard,
                BusinessProfile::Retail => false,
            }
        })
        .collect()
}
