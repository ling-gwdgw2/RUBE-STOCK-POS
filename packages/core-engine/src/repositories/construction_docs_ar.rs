//! Construction Documents & Accounts Receivable Repository (`construction_docs_ar.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/construction-docs-ar-domain.ts`:
//! 1. Quotations (`QT-YYYYMMDD-XXXX`) with multi-UOM packs & B2B tier pricing
//! 2. Partial Deliveries (`DN-YYYYMMDD-XXXX`) & Yard Picking Queue
//! 3. Accounts Receivable (`ar_invoices`, `ar_payments` split legs + WHT + settlement discount,
//!    `ar_billing_statements` `BL-YYYYMMDD-XXXX`, immutable ledger + `REVERSAL`)
//! 4. Partial Sales Returns & Credit Notes (`CN-YYYYMMDD-XXXX`) with bill-discount proration,
//!    `RESELLABLE` vs `DAMAGED` COGS/inventory ledger & Credit Note `REVERSAL`
//! 5. Canonical BOT Mini-QR & LA transfer slip hash parser for duplicate-slip guard

use super::{
    add_days_to_ymd, bool_to_sqlite, diff_days_ymd, enum_to_string, new_prefixed_id,
    parse_enum_str, sha256_hex_str, store_local_date_ymd, store_local_yyyymmdd, utc_now_iso,
    CoreEngine,
};
use crate::domains::math_i128::{round_div_to_i64, SCALE_BASIS_POINTS, SCALE_MILLI};
use rube_shared_contracts::construction::{
    compute_construction_financial_totals, compute_line_weight_grams,
    compute_prorated_return_refund, convert_sold_pack_to_base_milli, ArBillingStatementDto,
    ArBillingStatementItemDto, ArInvoiceDto, ArInvoiceKind, ArInvoiceStatus,
    ArPaymentAllocationDto, ArPaymentAllocationInput, ArPaymentDto, ArPaymentLegDto,
    ArPaymentLegInput, ArPaymentMethod, ArStatementStatus, ConstructionFinancialTotalsInput,
    CustomerPriceTier, DeliveryOrderDto, DeliveryOrderItemDto, DeliveryOrderStatus, EntryKind,
    OrderLineRemainingDeliveryDto, QuotationDto, QuotationItemDto, QuotationItemInput,
    QuotationStatus, ReturnItemCondition, SalesReturnDto, SalesReturnItemDto,
    SalesReturnItemInput, SalesReturnRefundMethod,
};
use rube_shared_contracts::currency::{CountryCode, LaoQrVerificationPolicy};
use rube_shared_contracts::fixed_point::{MilliUnit, Satang, TaxMode};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct ParsedTransferSlip {
    pub hash: String,
    pub bank_code: String,
    pub last4: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertQuotationInput {
    pub id: Option<String>,
    pub outlet_id: Option<String>,
    pub customer_id: Option<String>,
    pub project_id: Option<String>,
    pub customer_name_override: Option<String>,
    pub requested_price_tier: Option<CustomerPriceTier>,
    pub tax_mode: Option<TaxMode>,
    pub discount_satang: Option<Satang>,
    pub delivery_fee_satang: Option<Satang>,
    pub delivery_fee_taxable: Option<bool>,
    pub site_address: Option<String>,
    pub valid_days: Option<i64>,
    pub valid_until_iso: Option<String>,
    pub status: Option<QuotationStatus>,
    pub notes: Option<String>,
    pub created_by_user_id: String,
    pub authorized_by_manager_id: Option<String>,
    pub allow_cashier_override: Option<bool>,
    pub items: Vec<QuotationItemInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePartialDeliveryLineInput {
    pub sales_order_item_id: String,
    pub delivered_sold_qty_milli: MilliUnit,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePartialDeliveryInput {
    pub sales_order_id: String,
    pub outlet_id: Option<String>,
    pub idempotency_key: Option<String>,
    pub site_address: Option<String>,
    pub driver_or_plate: Option<String>,
    pub receiver_name: Option<String>,
    pub status: Option<DeliveryOrderStatus>,
    pub enqueue_yard_picking: Option<bool>,
    pub notes: Option<String>,
    pub created_by_user_id: String,
    pub items: Vec<CreatePartialDeliveryLineInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateDeliveryOrderStatusInput {
    pub delivery_order_id: String,
    pub outlet_id: Option<String>,
    pub allow_cancel: Option<bool>,
    pub status: DeliveryOrderStatus,
    pub receiver_name: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordArPaymentInput {
    pub idempotency_key: Option<String>,
    pub outlet_id: Option<String>,
    pub terminal_id: Option<String>,
    pub shift_id: Option<String>,
    pub customer_id: String,
    pub received_by_user_id: String,
    pub authorized_by_manager_id: Option<String>,
    pub wht_deducted_satang: Option<Satang>,
    pub wht_certificate_ref: Option<String>,
    pub settlement_discount_satang: Option<Satang>,
    pub notes: Option<String>,
    pub legs: Vec<ArPaymentLegInput>,
    pub allocations: Vec<ArPaymentAllocationInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReverseArPaymentInput {
    pub ar_payment_id: String,
    pub outlet_id: Option<String>,
    pub terminal_id: Option<String>,
    pub shift_id: Option<String>,
    pub reason: String,
    pub performed_by_user_id: String,
    pub authorized_by_manager_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateArBillingStatementInput {
    pub outlet_id: Option<String>,
    pub customer_id: String,
    pub project_id: Option<String>,
    pub due_date_iso: Option<String>,
    #[serde(default)]
    pub ar_invoice_ids: Vec<String>,
    pub notes: Option<String>,
    #[serde(default)]
    pub created_by_user_id: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateArBillingStatementStatusInput {
    pub statement_id: String,
    pub outlet_id: Option<String>,
    pub status: ArStatementStatus,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePartialSalesReturnInput {
    pub idempotency_key: Option<String>,
    pub sales_order_id: String,
    pub outlet_id: Option<String>,
    pub terminal_id: Option<String>,
    pub shift_id: Option<String>,
    pub refund_method: SalesReturnRefundMethod,
    pub restocking_fee_satang: Option<Satang>,
    pub reason: String,
    pub performed_by_user_id: String,
    pub authorized_by_manager_id: String,
    pub items: Vec<SalesReturnItemInput>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReverseSalesReturnInput {
    pub sales_return_id: String,
    pub outlet_id: Option<String>,
    pub terminal_id: Option<String>,
    pub shift_id: Option<String>,
    pub reason: String,
    pub performed_by_user_id: String,
    pub authorized_by_manager_id: String,
}

fn validate_non_neg(v: i64, field: &str) -> Result<i64, String> {
    if v < 0 {
        return Err(format!("HTTP 400 {field} must be >= 0 (got {v})"));
    }
    Ok(v)
}

fn tail_last4(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 4 {
        s.to_string()
    } else {
        chars[chars.len() - 4..].iter().collect()
    }
}

/// Pure-Rust parser mirroring BOT Mini-QR TLV `^00(\d{2})00060000010103(\d{3})02(\d{2})([A-Za-z0-9_-]+)$`
/// plus LA bank transfer reference normalization and manual fallback when explicitly permitted.
pub(crate) fn parse_canonical_transfer_slip_hash(
    raw_input: &str,
    country_code: CountryCode,
    explicit_bank_code: Option<&str>,
    allow_manual_non_bot_ref: bool,
) -> Result<ParsedTransferSlip, String> {
    let trimmed = raw_input.trim();
    if trimmed.is_empty() {
        return Err("HTTP 400 กรุณาระบุเลขอ้างอิงสลิปโอนเงินหรือสแกน Mini-QR ก่อนยืนยัน".to_string());
    }

    let b = trimmed.as_bytes();
    // Match: 00 + (\d{2}) + 00060000010103 + (\d{3}) + 02 + (\d{2}) + ([A-Za-z0-9_-]+)
    if b.len() > 25
        && &b[0..2] == b"00"
        && b[2..4].iter().all(u8::is_ascii_digit)
        && &b[4..18] == b"00060000010103"
        && b[18..21].iter().all(u8::is_ascii_digit)
        && &b[21..23] == b"02"
        && b[23..25].iter().all(u8::is_ascii_digit)
        && b[25..]
            .iter()
            .all(|&c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
    {
        let outer_tlv_len: usize = trimmed[2..4].parse().unwrap_or(0);
        let bank_code = trimmed[18..21].to_string();
        let declared_len: usize = trimmed[23..25].parse().unwrap_or(0);
        let tail_payload = &trimmed[25..];
        if !(8..=64).contains(&declared_len)
            || tail_payload.len() < declared_len
            || outer_tlv_len != 21 + declared_len
        {
            return Err(
                "HTTP 400 ความยาว TLV หรือรหัสอ้างอิงธุรกรรม (TransRef) ใน BOT Mini-QR ไม่สมบูรณ์"
                    .to_string(),
            );
        }
        // Validate all optional trailing BOT TLV tags after Tag `00` (e.g. `5102TH`, `9104XXXX`,
        // or `5102TH9104XXXX`) and strictly verify Tag `91` CRC16-CCITT whenever present.
        let remainder_after_tag00 = &tail_payload[declared_len..];
        if let Err(err_reason) = rube_shared_contracts::lao_payment::validate_bot_mini_qr_trailing_tlvs(
            trimmed,
            remainder_after_tag00,
        ) {
            return Err(format!("HTTP 400 {err_reason}"));
        }
        // Canonical hash MUST match `hal-drivers::payment::verify_offline_bot_slip_mini_qr`
        // (`sha256("{bank_code}:{trans_ref}")`) so Step 1 verification, checkout, void, and AR reversal share one hash space.
        let trans_ref = &tail_payload[..declared_len];
        let canonical = format!("{bank_code}:{trans_ref}");
        return Ok(ParsedTransferSlip {
            hash: sha256_hex_str(&canonical),
            bank_code,
            last4: tail_last4(trans_ref),
        });
    }

    let bank_clean = explicit_bank_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            s.to_ascii_uppercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
                .collect::<String>()
        })
        .filter(|s| !s.is_empty());

    if country_code == CountryCode::La {
        let cleaned: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        let valid_la = cleaned.len() >= 4
            && cleaned.len() <= 160
            && cleaned
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'/' | b':'));
        if !valid_la {
            return Err(
                "HTTP 400 รูปแบบเลขอ้างอิงสลิปธนาคาร สปป.ลาว ไม่ถูกต้อง (ต้องมีความยาว 4–160 ตัวอักษร A-Z/0-9/-/_)"
                    .to_string(),
            );
        }
        // Canonical hash MUST match `hal-drivers::payment::verify_offline_lao_transfer_slip`
        // (`sha256("LA:{bank}:{ref_upper}")` with default bank `BCEL`).
        let bank = bank_clean.unwrap_or_else(|| "BCEL".to_string());
        let ref_upper = cleaned.to_ascii_uppercase();
        let canonical = format!("LA:{bank}:{ref_upper}");
        return Ok(ParsedTransferSlip {
            hash: sha256_hex_str(&canonical),
            bank_code: bank,
            last4: tail_last4(&ref_upper),
        });
    }

    if allow_manual_non_bot_ref {
        if trimmed.len() < 4 || trimmed.len() > 128 {
            return Err("HTTP 400 เลขอ้างอิงสลิปโอนเงินต้องมีความยาว 4–128 ตัวอักษร".to_string());
        }
        let bank = bank_clean.unwrap_or_else(|| "MANUAL".to_string());
        let ref_upper = trimmed.to_ascii_uppercase();
        let canonical = format!("MANUAL|{bank}|{ref_upper}");
        return Ok(ParsedTransferSlip {
            hash: sha256_hex_str(&canonical),
            bank_code: bank,
            last4: tail_last4(&ref_upper),
        });
    }

    Err(
        "HTTP 400 สลิปโอนเงิน/PromptPay ต้องเป็นรูปแบบ BOT Mini-QR มาตรฐาน (ขึ้นต้น 00..00060000010103)"
            .to_string(),
    )
}

/// Exact integer distribution with per-bucket upper bounds using `i128` largest-remainder method.
pub(crate) fn distribute_bounded_integer_shares(
    total_share: i64,
    capacities: &[i64],
) -> Result<Vec<i64>, String> {
    if total_share == 0 {
        return Ok(vec![0; capacities.len()]);
    }
    if total_share < 0 {
        return Err(format!(
            "HTTP 400 Share total cannot be negative ({total_share})"
        ));
    }
    let sum_cap: i128 = capacities.iter().map(|&c| c.max(0) as i128).sum();
    if (total_share as i128) > sum_cap {
        return Err(format!(
            "HTTP 400 Cannot allocate {total_share} across total capacity {sum_cap}"
        ));
    }
    if sum_cap == 0 {
        return Ok(vec![0; capacities.len()]);
    }

    let mut shares = vec![0i128; capacities.len()];
    let mut remainders: Vec<(usize, i128)> = Vec::with_capacity(capacities.len());
    let mut allocated_sum = 0i128;
    let total_i = total_share as i128;

    for (idx, &cap_raw) in capacities.iter().enumerate() {
        let cap = cap_raw.max(0) as i128;
        let numer = total_i * cap;
        let floor_val = (numer / sum_cap).min(cap);
        let rem_val = numer % sum_cap;
        shares[idx] = floor_val;
        allocated_sum += floor_val;
        remainders.push((idx, rem_val));
    }

    let mut leftover = total_i - allocated_sum;
    remainders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));

    while leftover > 0 {
        let mut progressed = false;
        for &(idx, _) in &remainders {
            if leftover == 0 {
                break;
            }
            let cap = capacities[idx].max(0) as i128;
            if shares[idx] < cap {
                shares[idx] += 1;
                leftover -= 1;
                progressed = true;
            }
        }
        if !progressed {
            break;
        }
    }

    Ok(shares.into_iter().map(|v| v as i64).collect())
}

pub(crate) fn next_sequential_doc_number_on_db(
    db: &Connection,
    table: &str,
    col: &str,
    prefix: &str,
    compact_ymd: &str,
) -> Result<String, String> {
    let sql = match (table, col) {
        ("quotations", "quote_number")
        | ("delivery_orders", "delivery_number")
        | ("ar_invoices", "invoice_number")
        | ("ar_payments", "ar_receipt_number")
        | ("ar_billing_statements", "statement_number")
        | ("sales_returns", "credit_note_number") => {
            format!("SELECT {col} FROM {table} WHERE {col} LIKE ?1")
        }
        _ => return Err(format!("Unsupported sequence doc table/col: {table}.{col}")),
    };

    let head = format!("{prefix}-{compact_ymd}-");
    let like_pat = format!("{head}%");
    let mut max_seq: u64 = 0;
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![like_pat], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;

    for r in rows {
        let val = r.map_err(|e| e.to_string())?;
        if let Some(tail) = val.strip_prefix(&head) {
            if let Ok(n) = tail.parse::<u64>() {
                if n > max_seq {
                    max_seq = n;
                }
            }
        }
    }

    Ok(format!("{head}{:04}", max_seq + 1))
}

impl CoreEngine {
    pub(crate) fn compute_canonical_transfer_slip_hash(
        &self,
        raw: &str,
        country_code: CountryCode,
        explicit_bank_code: Option<&str>,
        allow_manual_non_bot_ref: bool,
    ) -> Result<ParsedTransferSlip, String> {
        parse_canonical_transfer_slip_hash(raw, country_code, explicit_bank_code, allow_manual_non_bot_ref)
    }

    pub(crate) fn require_manager_or_owner_on_db(
        &self,
        db: &Connection,
        user_id: &str,
        err_context: &str,
    ) -> Result<String, String> {
        let clean = user_id.trim();
        if clean.is_empty() {
            return Err(format!("HTTP 403 Forbidden: {err_context} (missing manager user id)"));
        }
        let row: Option<(String, i64)> = db
            .query_row(
                "SELECT role, active FROM users WHERE id = ?1",
                params![clean],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((role, active)) = row else {
            return Err(format!("HTTP 403 Forbidden: User not found: {clean}"));
        };
        if active != 1 || (role != "OWNER" && role != "MANAGER") {
            return Err(format!(
                "HTTP 403 Forbidden: {err_context} — ต้องได้รับอนุมัติจาก Manager/Owner เท่านั้น"
            ));
        }
        Ok(clean.to_string())
    }

    pub(crate) fn get_user_role_active_on_db(
        &self,
        db: &Connection,
        user_id: &str,
    ) -> Result<String, String> {
        let row: Option<(String, i64)> = db
            .query_row(
                "SELECT role, active FROM users WHERE id = ?1",
                params![user_id.trim()],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((role, active)) = row else {
            return Err(format!("HTTP 404 User not found: {user_id}"));
        };
        if active != 1 {
            return Err(format!("HTTP 403 Forbidden: User {user_id} is inactive"));
        }
        Ok(role)
    }

    pub(crate) fn require_active_open_shift_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        terminal_id: &str,
        explicit_shift_id: Option<&str>,
    ) -> Result<String, String> {
        if let Some(sid) = explicit_shift_id.map(str::trim).filter(|s| !s.is_empty()) {
            let row: Option<(String, String, String, String)> = db
                .query_row(
                    "SELECT id, status, outlet_id, terminal_id FROM pos_shifts WHERE id = ?1",
                    params![sid],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((id, status, sh_outlet, sh_term)) = row else {
                return Err(format!("HTTP 404 Shift not found: {sid}"));
            };
            if sh_outlet != outlet_id || sh_term != terminal_id {
                return Err(format!(
                    "HTTP 403 Forbidden: Shift {id} belongs to {sh_outlet}/{sh_term}, not {outlet_id}/{terminal_id}"
                ));
            }
            if status != "OPEN" {
                return Err(format!("HTTP 409 Shift {id} is already CLOSED"));
            }
            return Ok(id);
        }

        let open_id: Option<String> = db
            .query_row(
                "SELECT id FROM pos_shifts
                 WHERE outlet_id = ?1 AND terminal_id = ?2 AND status = 'OPEN'
                 ORDER BY opened_at DESC LIMIT 1",
                params![outlet_id, terminal_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        open_id.ok_or_else(|| {
            format!("HTTP 409 No active OPEN shift found on outlet {outlet_id} / terminal {terminal_id}")
        })
    }

    pub(crate) fn check_slip_not_replayed_on_db(
        &self,
        db: &Connection,
        slip_hash: &str,
    ) -> Result<(), String> {
        let in_pos: Option<String> = db
            .query_row(
                "SELECT so.receipt_number
                 FROM payment_transactions pt
                 JOIN sales_orders so ON so.id = pt.sales_order_id
                 WHERE pt.slip_trans_ref_hash = ?1 AND so.status = 'COMPLETED'
                 LIMIT 1",
                params![slip_hash],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(rcpt) = in_pos {
            return Err(format!(
                "HTTP 409 Conflict: สลิปโอนเงินนี้ถูกใช้ซ้ำแล้วในใบเสร็จ {rcpt}"
            ));
        }

        let in_ar_lock: Option<String> = db
            .query_row(
                "SELECT ar_receipt_number FROM ar_active_slip_locks WHERE slip_trans_ref_hash = ?1 LIMIT 1",
                params![slip_hash],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(ar_rcpt) = in_ar_lock {
            return Err(format!(
                "HTTP 409 Conflict: สลิปโอนเงินนี้ถูกใช้ซ้ำแล้วในใบเสร็จรับชำระหนี้ {ar_rcpt}"
            ));
        }

        let in_ar: Option<String> = db
            .query_row(
                "SELECT ap.ar_receipt_number
                 FROM ar_payment_legs apl
                 JOIN ar_payments ap ON ap.id = apl.ar_payment_id
                 WHERE apl.slip_trans_ref_hash = ?1
                   AND ap.entry_kind = 'ORIGINAL'
                   AND NOT EXISTS (
                     SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id
                   )
                 LIMIT 1",
                params![slip_hash],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(ar_rcpt) = in_ar {
            return Err(format!(
                "HTTP 409 Conflict: สลิปโอนเงินนี้ถูกใช้ซ้ำแล้วในใบเสร็จรับชำระหนี้ {ar_rcpt}"
            ));
        }
        Ok(())
    }

    // ------------------------------------------------------------------------
    // 1. Quotations (`QT-YYYYMMDD-XXXX`)
    // ------------------------------------------------------------------------

    pub(crate) fn get_quotation_by_id_on_db(
        &self,
        db: &Connection,
        quotation_id: &str,
    ) -> Result<Option<QuotationDto>, String> {
        let header = db
            .query_row(
                "SELECT
                   id, quote_number, outlet_id, customer_id, project_id,
                   customer_name_snapshot, project_name_snapshot, site_address,
                   price_tier_applied, tax_mode, subtotal_satang, discount_satang,
                   cutting_fee_total_satang, delivery_fee_satang, delivery_fee_taxable,
                   tax_satang, total_satang, estimated_weight_grams, valid_until_iso,
                   status, converted_sales_order_id, notes, created_by, created_at, updated_at
                 FROM quotations
                 WHERE id = ?1",
                params![quotation_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, Satang>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, Satang>(12)?,
                        r.get::<_, Satang>(13)?,
                        r.get::<_, i64>(14)?,
                        r.get::<_, Satang>(15)?,
                        r.get::<_, Satang>(16)?,
                        r.get::<_, i64>(17)?,
                        r.get::<_, String>(18)?,
                        r.get::<_, String>(19)?,
                        r.get::<_, Option<String>>(20)?,
                        r.get::<_, String>(21)?,
                        r.get::<_, String>(22)?,
                        r.get::<_, String>(23)?,
                        r.get::<_, String>(24)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(h) = header else {
            return Ok(None);
        };

        let mut stmt = db
            .prepare(
                "SELECT
                   qi.id, qi.quotation_id, qi.variant_id,
                   v.sku, i.name, v.variant_name,
                   qi.uom_pack_id, qi.sold_uom_name,
                   qi.sold_qty_milli, qi.conversion_factor_milli, qi.base_qty_milli,
                   qi.sold_unit_price_satang, qi.cut_instructions, qi.cutting_fee_satang,
                   qi.line_total_satang, qi.notes
                 FROM quotation_items qi
                 JOIN item_variants v ON v.id = qi.variant_id
                 JOIN items i ON i.id = v.item_id
                 WHERE qi.quotation_id = ?1
                 ORDER BY qi.rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let item_rows = stmt
            .query_map(params![quotation_id], |ir| {
                Ok(QuotationItemDto {
                    id: ir.get(0)?,
                    quotation_id: ir.get(1)?,
                    variant_id: ir.get(2)?,
                    sku: ir.get(3)?,
                    item_name: ir.get(4)?,
                    variant_name: ir.get(5)?,
                    uom_pack_id: ir.get(6)?,
                    sold_uom_name: ir.get(7)?,
                    sold_qty_milli: ir.get(8)?,
                    conversion_factor_milli: ir.get(9)?,
                    base_qty_milli: ir.get(10)?,
                    sold_unit_price_satang: ir.get(11)?,
                    cut_instructions: ir.get(12)?,
                    cutting_fee_satang: ir.get(13)?,
                    line_total_satang: ir.get(14)?,
                    notes: ir.get(15)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for item in item_rows {
            items.push(item.map_err(|e| e.to_string())?);
        }

        Ok(Some(QuotationDto {
            id: h.0,
            quote_number: h.1,
            outlet_id: h.2,
            customer_id: h.3,
            project_id: h.4,
            customer_name_snapshot: h.5,
            project_name_snapshot: h.6,
            site_address: h.7,
            price_tier_applied: parse_enum_str(&h.8).unwrap_or(CustomerPriceTier::Retail),
            tax_mode: parse_enum_str(&h.9).unwrap_or(TaxMode::Inclusive),
            subtotal_satang: h.10,
            discount_satang: h.11,
            cutting_fee_total_satang: h.12,
            delivery_fee_satang: h.13,
            delivery_fee_taxable: h.14 == 1,
            tax_satang: h.15,
            total_satang: h.16,
            estimated_weight_grams: h.17,
            valid_until_iso: h.18,
            status: parse_enum_str(&h.19).unwrap_or(QuotationStatus::Draft),
            converted_sales_order_id: h.20,
            notes: h.21,
            created_by: h.22,
            created_at: h.23,
            updated_at: h.24,
            items,
        }))
    }

    pub fn get_quotation_by_id(&self, quotation_id: &str) -> Result<Option<QuotationDto>, String> {
        self.pool
            .execute_read(|db| self.get_quotation_by_id_on_db(db, quotation_id))
    }

    pub fn list_quotations(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<QuotationDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM quotations WHERE outlet_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(q) = self.get_quotation_by_id_on_db(db, &id)? {
                    out.push(q);
                }
            }
            Ok(out)
        })
    }

    pub fn upsert_quotation(&self, input: UpsertQuotationInput) -> Result<QuotationDto, String> {
        if input.items.is_empty() {
            return Err("HTTP 400 ใบเสนอราคาต้องมีสินค้าอย่างน้อย 1 รายการ".to_string());
        }
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();

        let discount_satang = validate_non_neg(input.discount_satang.unwrap_or(0), "discountSatang")?;
        let delivery_fee_satang =
            validate_non_neg(input.delivery_fee_satang.unwrap_or(0), "deliveryFeeSatang")?;
        let delivery_fee_taxable = input.delivery_fee_taxable.unwrap_or(false);
        let tax_mode = input.tax_mode.unwrap_or(TaxMode::Inclusive);

        self.pool.execute_write_immediate(|db| {
            let fiscal = self.get_fiscal_config_on_db(db)?;
            let actor_role = self.get_user_role_active_on_db(db, &input.created_by_user_id)?;
            let has_mgr = if let Some(mgr) = input
                .authorized_by_manager_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                self.require_manager_or_owner_on_db(db, mgr, "อนุมัติส่วนลด/ราคาใบเสนอราคา")?;
                true
            } else {
                false
            };
            let enforce_cashier_policy =
                actor_role != "OWNER" && actor_role != "MANAGER" && !has_mgr && !input.allow_cashier_override.unwrap_or(false);

            let customer = match input
                .customer_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(cid) => {
                    let c = self
                        .get_customer_by_id_on_db(db, cid)?
                        .ok_or_else(|| format!("HTTP 404 Customer not found: {cid}"))?;
                    if !c.active {
                        return Err(format!("HTTP 409 Customer is inactive: {}", c.name));
                    }
                    Some(c)
                }
                None => None,
            };

            let project = match input
                .project_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(pid) => {
                    let p = self
                        .get_customer_project_by_id_on_db(db, pid)?
                        .ok_or_else(|| format!("HTTP 404 Customer project not found: {pid}"))?;
                    if let Some(ref c) = customer {
                        if p.customer_id != c.id {
                            return Err(format!(
                                "HTTP 400 Project {} does not belong to customer {}",
                                p.project_name, c.name
                            ));
                        }
                    }
                    Some(p)
                }
                None => None,
            };

            let price_tier_applied = input
                .requested_price_tier
                .or_else(|| customer.as_ref().map(|c| c.price_tier))
                .unwrap_or(CustomerPriceTier::Retail);

            struct PreparedQuoteItem {
                variant_id: String,
                uom_pack_id: Option<String>,
                sold_uom_name: String,
                sold_qty_milli: MilliUnit,
                conversion_factor_milli: MilliUnit,
                base_qty_milli: MilliUnit,
                sold_unit_price_satang: Satang,
                cut_instructions: String,
                cutting_fee_satang: Satang,
                line_total_satang: Satang,
                notes: String,
            }

            let mut merch_and_cut_subtotal_satang: Satang = 0;
            let mut cutting_fee_total_satang: Satang = 0;
            let mut estimated_weight_grams: i64 = 0;
            let mut prepared_items = Vec::with_capacity(input.items.len());

            for line in &input.items {
                if line.sold_qty_milli <= 0 {
                    return Err("HTTP 400 items[].soldQtyMilli must be > 0".to_string());
                }
                let v_row: Option<(String, Satang, String)> = db
                    .query_row(
                        "SELECT v.id, v.price_satang, i.unit_name
                         FROM item_variants v
                         JOIN items i ON i.id = v.item_id
                         WHERE v.id = ?1 AND v.active = 1 AND i.active = 1",
                        params![line.variant_id.trim()],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((v_id, base_price_satang, base_unit_name)) = v_row else {
                    return Err(format!("HTTP 404 Active variant not found: {}", line.variant_id));
                };

                let resolved = self.resolve_authoritative_construction_line_on_db(
                    db,
                    &outlet_id,
                    &v_id,
                    &base_unit_name,
                    base_price_satang,
                    line.uom_pack_id.as_deref(),
                    line.sold_qty_milli,
                    price_tier_applied,
                )?;

                let sold_unit_price_satang = match line.sold_unit_price_satang {
                    Some(p) => validate_non_neg(p, "items[].soldUnitPriceSatang")?,
                    None => resolved.authoritative_sold_unit_price_satang,
                };
                if enforce_cashier_policy
                    && sold_unit_price_satang < resolved.authoritative_sold_unit_price_satang
                {
                    return Err(format!(
                        "HTTP 403 Forbidden: แคชเชียร์ไม่สามารถลดราคาต่อหน่วยใบเสนอราคาต่ำกว่าราคาตั้งขาย ({}) โดยไม่มี PIN ผู้จัดการ",
                        resolved.authoritative_sold_unit_price_satang
                    ));
                }

                let cutting_fee_satang =
                    validate_non_neg(line.cutting_fee_satang.unwrap_or(0), "items[].cuttingFeeSatang")?;
                let base_merch_satang = round_div_to_i64(
                    (line.sold_qty_milli as i128) * (sold_unit_price_satang as i128),
                    SCALE_MILLI,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;
                let line_total_satang = base_merch_satang + cutting_fee_satang;

                merch_and_cut_subtotal_satang += line_total_satang;
                cutting_fee_total_satang += cutting_fee_satang;
                estimated_weight_grams += compute_line_weight_grams(
                    resolved.base_qty_milli,
                    resolved
                        .spec
                        .as_ref()
                        .map(|s| s.weight_grams_per_base_unit)
                        .unwrap_or(0),
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;

                let sold_uom_name = line
                    .sold_uom_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or(resolved.sold_uom_name);

                prepared_items.push(PreparedQuoteItem {
                    variant_id: v_id,
                    uom_pack_id: resolved.uom_pack.map(|u| u.id),
                    sold_uom_name,
                    sold_qty_milli: line.sold_qty_milli,
                    conversion_factor_milli: resolved.conversion_factor_milli,
                    base_qty_milli: resolved.base_qty_milli,
                    sold_unit_price_satang,
                    cut_instructions: line.cut_instructions.as_deref().unwrap_or("").trim().to_string(),
                    cutting_fee_satang,
                    line_total_satang,
                    notes: line.notes.as_deref().unwrap_or("").trim().to_string(),
                });
            }

            if enforce_cashier_policy && discount_satang > 0 {
                let max_cashier_discount = round_div_to_i64(
                    (merch_and_cut_subtotal_satang as i128) * 1_000,
                    SCALE_BASIS_POINTS,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;
                if discount_satang > max_cashier_discount {
                    return Err(
                        "HTTP 403 Forbidden: ส่วนลดท้ายใบเสนอราคาเกิน 10% ต้องได้รับการอนุมัติจากผู้จัดการ (Manager PIN)"
                            .to_string(),
                    );
                }
            }

            let fin = compute_construction_financial_totals(&ConstructionFinancialTotalsInput {
                merchandise_and_cut_subtotal_satang: merch_and_cut_subtotal_satang,
                discount_satang,
                delivery_fee_satang,
                delivery_fee_taxable,
                vat_rate_bps: fiscal.vat_rate_bps,
                tax_mode,
                currency_code: fiscal.currency_code,
                apply_cash_rounding: false,
                cash_rounding_step_major: fiscal.cash_rounding_step_major,
            })
            .map_err(|e| format!("HTTP 400 {e:?}"))?;

            let compact = store_local_yyyymmdd(fiscal.country_code);
            let existing_quote = match input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(qid) => self.get_quotation_by_id_on_db(db, qid)?,
                None => None,
            };

            if let Some(ref eq) = existing_quote {
                if eq.outlet_id != outlet_id {
                    return Err(format!(
                        "HTTP 403 Forbidden: Quotation {} belongs to another outlet",
                        eq.quote_number
                    ));
                }
                if eq.status == QuotationStatus::Converted {
                    return Err(format!(
                        "HTTP 409 Quotation {} has already been converted",
                        eq.quote_number
                    ));
                }
            }

            let quotation_id = existing_quote
                .as_ref()
                .map(|q| q.id.clone())
                .unwrap_or_else(|| new_prefixed_id("QT"));
            let quote_number = match existing_quote.as_ref() {
                Some(q) => q.quote_number.clone(),
                None => next_sequential_doc_number_on_db(
                    db,
                    "quotations",
                    "quote_number",
                    "QT",
                    &compact,
                )?,
            };

            let valid_days = input.valid_days.unwrap_or(15).max(1);
            let today_ymd = store_local_date_ymd(fiscal.country_code);
            let valid_until_iso = input
                .valid_until_iso
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| add_days_to_ymd(&today_ymd, valid_days));

            let site_address = input
                .site_address
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| project.as_ref().map(|p| p.site_address.clone()).filter(|s| !s.is_empty()))
                .or_else(|| customer.as_ref().map(|c| c.default_site_address.clone()).filter(|s| !s.is_empty()))
                .unwrap_or_default();
            let customer_name_snapshot = input
                .customer_name_override
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| customer.as_ref().map(|c| c.name.clone()))
                .unwrap_or_default();
            let project_name_snapshot = project
                .as_ref()
                .map(|p| p.project_name.clone())
                .unwrap_or_default();

            let next_status = input
                .status
                .or_else(|| existing_quote.as_ref().map(|q| q.status))
                .unwrap_or(QuotationStatus::Draft);
            if next_status == QuotationStatus::Converted {
                return Err("HTTP 400 Cannot manually set quotation status to CONVERTED".to_string());
            }

            db.execute(
                "INSERT INTO quotations (
                   id, quote_number, outlet_id, customer_id, project_id,
                   customer_name_snapshot, project_name_snapshot, site_address,
                   price_tier_applied, tax_mode, subtotal_satang, discount_satang,
                   cutting_fee_total_satang, delivery_fee_satang, delivery_fee_taxable,
                   tax_satang, total_satang, estimated_weight_grams, valid_until_iso,
                   status, notes, created_by, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT(id) DO UPDATE SET
                   customer_id = excluded.customer_id,
                   project_id = excluded.project_id,
                   customer_name_snapshot = excluded.customer_name_snapshot,
                   project_name_snapshot = excluded.project_name_snapshot,
                   site_address = excluded.site_address,
                   price_tier_applied = excluded.price_tier_applied,
                   tax_mode = excluded.tax_mode,
                   subtotal_satang = excluded.subtotal_satang,
                   discount_satang = excluded.discount_satang,
                   cutting_fee_total_satang = excluded.cutting_fee_total_satang,
                   delivery_fee_satang = excluded.delivery_fee_satang,
                   delivery_fee_taxable = excluded.delivery_fee_taxable,
                   tax_satang = excluded.tax_satang,
                   total_satang = excluded.total_satang,
                   estimated_weight_grams = excluded.estimated_weight_grams,
                   valid_until_iso = excluded.valid_until_iso,
                   status = excluded.status,
                   notes = excluded.notes,
                   updated_at = excluded.updated_at",
                params![
                    quotation_id,
                    quote_number,
                    outlet_id,
                    customer.as_ref().map(|c| c.id.as_str()),
                    project.as_ref().map(|p| p.id.as_str()),
                    customer_name_snapshot,
                    project_name_snapshot,
                    site_address,
                    enum_to_string(&price_tier_applied),
                    enum_to_string(&tax_mode),
                    fin.subtotal_satang,
                    fin.effective_discount_satang,
                    cutting_fee_total_satang,
                    delivery_fee_satang,
                    bool_to_sqlite(delivery_fee_taxable),
                    fin.tax_satang,
                    fin.total_satang,
                    estimated_weight_grams,
                    valid_until_iso,
                    enum_to_string(&next_status),
                    input.notes.as_deref().unwrap_or("").trim(),
                    input.created_by_user_id.trim(),
                ],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "DELETE FROM quotation_items WHERE quotation_id = ?1",
                params![quotation_id],
            )
            .map_err(|e| e.to_string())?;

            for pi in &prepared_items {
                db.execute(
                    "INSERT INTO quotation_items (
                       id, quotation_id, variant_id, uom_pack_id, sold_uom_name,
                       sold_qty_milli, conversion_factor_milli, base_qty_milli,
                       sold_unit_price_satang, cut_instructions, cutting_fee_satang,
                       line_total_satang, notes
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)",
                    params![
                        new_prefixed_id("QTI"),
                        quotation_id,
                        pi.variant_id,
                        pi.uom_pack_id,
                        pi.sold_uom_name,
                        pi.sold_qty_milli,
                        pi.conversion_factor_milli,
                        pi.base_qty_milli,
                        pi.sold_unit_price_satang,
                        pi.cut_instructions,
                        pi.cutting_fee_satang,
                        pi.line_total_satang,
                        pi.notes,
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            self.get_quotation_by_id_on_db(db, &quotation_id)?
                .ok_or_else(|| "Failed to load saved quotation".to_string())
        })
    }

    pub fn update_quotation_status(
        &self,
        quotation_id: &str,
        status: QuotationStatus,
        outlet_id: Option<&str>,
    ) -> Result<QuotationDto, String> {
        if !matches!(
            status,
            QuotationStatus::Draft
                | QuotationStatus::Sent
                | QuotationStatus::Expired
                | QuotationStatus::Cancelled
        ) {
            return Err("HTTP 400 Invalid quotation status transition".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let q = self
                .get_quotation_by_id_on_db(db, quotation_id.trim())?
                .ok_or_else(|| format!("HTTP 404 Quotation not found: {quotation_id}"))?;
            if let Some(oid) = outlet_id.map(str::trim).filter(|s| !s.is_empty()) {
                if q.outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Quotation {} belongs to another outlet",
                        q.quote_number
                    ));
                }
            }
            if q.status == QuotationStatus::Converted {
                return Err(format!(
                    "HTTP 409 Cannot change status of CONVERTED quotation {}",
                    q.quote_number
                ));
            }
            db.execute(
                "UPDATE quotations SET status = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?2",
                params![enum_to_string(&status), q.id],
            )
            .map_err(|e| e.to_string())?;
            self.get_quotation_by_id_on_db(db, &q.id)?
                .ok_or_else(|| "Failed to reload quotation".to_string())
        })
    }

    // ------------------------------------------------------------------------
    // 2. Partial Deliveries (`DN-YYYYMMDD-XXXX`) & Yard Picking Queue
    // ------------------------------------------------------------------------

    pub(crate) fn list_order_remaining_deliveries_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        sales_order_id: Option<&str>,
    ) -> Result<Vec<OrderLineRemainingDeliveryDto>, String> {
        let mut stmt = db
            .prepare(
                "SELECT
                   soi.id,
                   so.id,
                   so.receipt_number,
                   COALESCE(cm.customer_name_snapshot, ''),
                   COALESCE(cm.project_name_snapshot, ''),
                   COALESCE(cm.site_address, ''),
                   soi.variant_id,
                   v.sku,
                   i.name,
                   v.variant_name,
                   COALESCE(um.sold_uom_name, i.unit_name),
                   COALESCE(um.conversion_factor_milli, 1000),
                   COALESCE(um.sold_qty_milli, soi.quantity_milli),
                   COALESCE(um.cut_instructions, ''),
                   COALESCE(um.bin_location_snapshot, cs.bin_location, ''),
                   COALESCE((
                     SELECT SUM(CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_sold_qty_milli ELSE sri.returned_sold_qty_milli END)
                     FROM sales_return_items sri
                     JOIN sales_returns sr ON sr.id = sri.sales_return_id
                     WHERE sri.sales_order_item_id = soi.id
                   ), 0),
                   COALESCE((
                     SELECT SUM(doi.delivered_sold_qty_milli)
                     FROM delivery_order_items doi
                     JOIN delivery_orders dord ON dord.id = doi.delivery_order_id
                     WHERE doi.sales_order_item_id = soi.id
                       AND dord.status != 'CANCELLED'
                   ), 0)
                 FROM sales_order_items soi
                 JOIN sales_orders so ON so.id = soi.sales_order_id
                 JOIN item_variants v ON v.id = soi.variant_id
                 JOIN items i ON i.id = v.item_id
                 LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                 LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
                 LEFT JOIN variant_construction_specs cs ON cs.variant_id = v.id
                 WHERE so.outlet_id = ?1
                   AND so.status = 'COMPLETED'
                   AND (?2 IS NULL OR so.id = ?2)
                 ORDER BY so.created_at DESC, soi.rowid ASC",
            )
            .map_err(|e| e.to_string())?;

        let rows = stmt
            .query_map(params![outlet_id, sales_order_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, String>(9)?,
                    r.get::<_, String>(10)?,
                    r.get::<_, MilliUnit>(11)?,
                    r.get::<_, MilliUnit>(12)?,
                    r.get::<_, String>(13)?,
                    r.get::<_, String>(14)?,
                    r.get::<_, MilliUnit>(15)?,
                    r.get::<_, MilliUnit>(16)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut out = Vec::new();
        for row_res in rows {
            let r = row_res.map_err(|e| e.to_string())?;
            let factor = if r.11 > 0 { r.11 } else { SCALE_MILLI as MilliUnit };
            let ordered_sold = r.12;
            let returned_sold = r.15.max(0);
            let delivered_sold = r.16.max(0);
            let remaining_sold = (ordered_sold - returned_sold - delivered_sold).max(0);
            let remaining_base = if remaining_sold > 0 {
                convert_sold_pack_to_base_milli(remaining_sold, factor)
                    .map_err(|e| format!("HTTP 400 {e:?}"))?
            } else {
                0
            };

            out.push(OrderLineRemainingDeliveryDto {
                sales_order_item_id: r.0,
                sales_order_id: r.1,
                receipt_number: r.2,
                customer_name: r.3,
                project_name: r.4,
                site_address: r.5,
                variant_id: r.6,
                sku: r.7,
                item_name: r.8,
                variant_name: r.9,
                sold_uom_name: r.10,
                conversion_factor_milli: factor,
                ordered_sold_qty_milli: ordered_sold,
                returned_sold_qty_milli: returned_sold,
                delivered_sold_qty_milli: delivered_sold,
                remaining_sold_qty_milli: remaining_sold,
                remaining_base_qty_milli: remaining_base,
                cut_instructions: r.13,
                bin_location: r.14,
            });
        }
        Ok(out)
    }

    pub fn list_order_remaining_deliveries(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
    ) -> Result<Vec<OrderLineRemainingDeliveryDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        self.pool
            .execute_read(|db| self.list_order_remaining_deliveries_on_db(db, outlet, sales_order_id))
    }

    pub(crate) fn get_delivery_order_by_id_on_db(
        &self,
        db: &Connection,
        delivery_order_id: &str,
    ) -> Result<Option<DeliveryOrderDto>, String> {
        let header = db
            .query_row(
                "SELECT
                   d.id, d.delivery_number, d.sales_order_id,
                   so.receipt_number, d.outlet_id,
                   d.customer_id, COALESCE(c.name, cm.customer_name_snapshot, ''),
                   d.project_id, COALESCE(p.project_name, cm.project_name_snapshot, ''),
                   d.trip_sequence, d.site_address, d.driver_or_plate,
                   d.receiver_name, d.trip_weight_grams, d.status,
                   d.linked_yard_ticket_id, d.notes, d.created_by, d.created_at, d.delivered_at
                 FROM delivery_orders d
                 JOIN sales_orders so ON so.id = d.sales_order_id
                 LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                 LEFT JOIN customers c ON c.id = d.customer_id
                 LEFT JOIN customer_projects p ON p.id = d.project_id
                 WHERE d.id = ?1",
                params![delivery_order_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, String>(14)?,
                        r.get::<_, Option<String>>(15)?,
                        r.get::<_, String>(16)?,
                        r.get::<_, String>(17)?,
                        r.get::<_, String>(18)?,
                        r.get::<_, Option<String>>(19)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(h) = header else {
            return Ok(None);
        };

        let mut stmt = db
            .prepare(
                "SELECT
                   doi.id, doi.delivery_order_id, doi.sales_order_item_id, doi.variant_id,
                   v.sku, i.name, v.variant_name,
                   doi.sold_uom_name, doi.delivered_sold_qty_milli, doi.delivered_base_qty_milli,
                   doi.cut_instructions_snapshot, doi.bin_location_snapshot
                 FROM delivery_order_items doi
                 JOIN item_variants v ON v.id = doi.variant_id
                 JOIN items i ON i.id = v.item_id
                 WHERE doi.delivery_order_id = ?1
                 ORDER BY doi.rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let item_rows = stmt
            .query_map(params![delivery_order_id], |ir| {
                Ok(DeliveryOrderItemDto {
                    id: ir.get(0)?,
                    delivery_order_id: ir.get(1)?,
                    sales_order_item_id: ir.get(2)?,
                    variant_id: ir.get(3)?,
                    sku: ir.get(4)?,
                    item_name: ir.get(5)?,
                    variant_name: ir.get(6)?,
                    sold_uom_name: ir.get(7)?,
                    delivered_sold_qty_milli: ir.get(8)?,
                    delivered_base_qty_milli: ir.get(9)?,
                    cut_instructions_snapshot: ir.get(10)?,
                    bin_location_snapshot: ir.get(11)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for ir in item_rows {
            items.push(ir.map_err(|e| e.to_string())?);
        }

        Ok(Some(DeliveryOrderDto {
            id: h.0,
            delivery_number: h.1,
            sales_order_id: h.2,
            receipt_number: h.3,
            outlet_id: h.4,
            customer_id: h.5,
            customer_name: h.6,
            project_id: h.7,
            project_name: h.8,
            trip_sequence: h.9,
            site_address: h.10,
            driver_or_plate: h.11,
            receiver_name: h.12,
            trip_weight_grams: h.13,
            status: parse_enum_str(&h.14).unwrap_or(DeliveryOrderStatus::Dispatched),
            linked_yard_ticket_id: h.15,
            notes: h.16,
            created_by: h.17,
            created_at: h.18,
            delivered_at: h.19,
            items,
        }))
    }

    pub fn get_delivery_order_by_id(
        &self,
        delivery_order_id: &str,
    ) -> Result<Option<DeliveryOrderDto>, String> {
        self.pool
            .execute_read(|db| self.get_delivery_order_by_id_on_db(db, delivery_order_id))
    }

    pub fn list_delivery_orders(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<DeliveryOrderDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM delivery_orders
                     WHERE outlet_id = ?1 AND (?2 IS NULL OR sales_order_id = ?2)
                     ORDER BY created_at DESC, rowid DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, sales_order_id, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(d) = self.get_delivery_order_by_id_on_db(db, &id)? {
                    out.push(d);
                }
            }
            Ok(out)
        })
    }

    pub(crate) fn create_partial_delivery_on_db(
        &self,
        db: &Connection,
        input: &CreatePartialDeliveryInput,
    ) -> Result<DeliveryOrderDto, String> {
        if input.items.is_empty() {
            return Err("HTTP 400 ใบส่งของต้องมีรายการสินค้าอย่างน้อย 1 รายการ".to_string());
        }
        let clean_idem = input
            .idempotency_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if let Some(idem) = clean_idem {
            let existing_id: Option<String> = db
                .query_row(
                    "SELECT id FROM delivery_orders WHERE idempotency_key = ?1",
                    params![idem],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some(eid) = existing_id {
                return self
                    .get_delivery_order_by_id_on_db(db, &eid)?
                    .ok_or_else(|| "Failed to reload existing delivery order".to_string());
            }
        }

        let so_row: Option<(String, String, String, Option<String>, Option<String>, String)> = db
            .query_row(
                "SELECT
                   so.id, so.outlet_id, so.status,
                   cm.customer_id, cm.project_id, COALESCE(cm.site_address, '')
                 FROM sales_orders so
                 LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                 WHERE so.id = ?1",
                params![input.sales_order_id.trim()],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some((sales_order_id, so_outlet_id, so_status, customer_id, project_id, default_site)) =
            so_row
        else {
            return Err(format!("HTTP 404 Sales order not found: {}", input.sales_order_id));
        };

        let expected_outlet = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&so_outlet_id);
        if so_outlet_id != expected_outlet {
            return Err(format!(
                "HTTP 403 Forbidden: Sales order {sales_order_id} belongs to {so_outlet_id}"
            ));
        }
        if so_status != "COMPLETED" {
            return Err(format!(
                "HTTP 409 Cannot create delivery order for sales order in status '{so_status}'"
            ));
        }

        let remaining_list = self.list_order_remaining_deliveries_on_db(
            db,
            &so_outlet_id,
            Some(&sales_order_id),
        )?;
        let rem_by_soi: HashMap<String, OrderLineRemainingDeliveryDto> = remaining_list
            .into_iter()
            .map(|r| (r.sales_order_item_id.clone(), r))
            .collect();

        let mut seen_sois = HashSet::new();
        struct PreparedDeliveryLine {
            rem: OrderLineRemainingDeliveryDto,
            delivered_sold_qty_milli: MilliUnit,
            delivered_base_qty_milli: MilliUnit,
            yard_station: String,
        }

        let mut prepared_lines = Vec::with_capacity(input.items.len());
        let mut trip_weight_grams: i64 = 0;

        for line in &input.items {
            let soi_id = line.sales_order_item_id.trim();
            if !seen_sois.insert(soi_id.to_string()) {
                return Err(format!("HTTP 400 Duplicate salesOrderItemId in delivery: {soi_id}"));
            }
            if line.delivered_sold_qty_milli <= 0 {
                return Err("HTTP 400 deliveredSoldQtyMilli must be > 0".to_string());
            }
            let Some(rem) = rem_by_soi.get(soi_id).cloned() else {
                return Err(format!("HTTP 404 Sales order item not found: {soi_id}"));
            };
            if line.delivered_sold_qty_milli > rem.remaining_sold_qty_milli {
                return Err(format!(
                    "HTTP 409 จำนวนส่งของรายการ {} ({}) เกินยอดคงค้าง ({})",
                    rem.item_name, line.delivered_sold_qty_milli, rem.remaining_sold_qty_milli
                ));
            }
            let delivered_base_qty_milli =
                convert_sold_pack_to_base_milli(line.delivered_sold_qty_milli, rem.conversion_factor_milli)
                    .map_err(|e| format!("HTTP 400 {e:?}"))?;
            let spec = self.get_variant_construction_spec_on_db(db, &rem.variant_id)?;
            trip_weight_grams += compute_line_weight_grams(
                delivered_base_qty_milli,
                spec.as_ref().map(|s| s.weight_grams_per_base_unit).unwrap_or(0),
            )
            .map_err(|e| format!("HTTP 400 {e:?}"))?;

            let yard_station = spec
                .map(|s| enum_to_string(&s.yard_station))
                .filter(|s| !s.is_empty() && s != "NONE" && s != "YARD")
                .unwrap_or_else(|| "YARD_MAIN".to_string());

            prepared_lines.push(PreparedDeliveryLine {
                rem,
                delivered_sold_qty_milli: line.delivered_sold_qty_milli,
                delivered_base_qty_milli,
                yard_station,
            });
        }

        let max_trip: i64 = db
            .query_row(
                "SELECT COALESCE(MAX(trip_sequence), 0) FROM delivery_orders WHERE sales_order_id = ?1",
                params![sales_order_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let trip_sequence = max_trip + 1;

        let fiscal = self.get_fiscal_config_on_db(db)?;
        let compact = store_local_yyyymmdd(fiscal.country_code);
        let delivery_number =
            next_sequential_doc_number_on_db(db, "delivery_orders", "delivery_number", "DN", &compact)?;
        let delivery_id = new_prefixed_id("DN");

        let status = input.status.unwrap_or(DeliveryOrderStatus::Dispatched);
        if status == DeliveryOrderStatus::Cancelled {
            return Err("HTTP 400 Cannot create new delivery order directly in CANCELLED status".to_string());
        }
        let delivered_at = if status == DeliveryOrderStatus::Delivered {
            Some(utc_now_iso())
        } else {
            None
        };

        let mut linked_yard_ticket_id: Option<String> = None;
        if input.enqueue_yard_picking.unwrap_or(false) {
            let ko_status = match status {
                DeliveryOrderStatus::Delivered => "SERVED",
                DeliveryOrderStatus::Dispatched => "READY",
                DeliveryOrderStatus::PendingPicking => "QUEUED",
                DeliveryOrderStatus::Cancelled => "CANCELLED",
            };
            let primary_station = prepared_lines
                .first()
                .map(|l| l.yard_station.as_str())
                .filter(|s| !s.is_empty() && *s != "NONE" && *s != "YARD")
                .unwrap_or("YARD_MAIN");
            let is_la = fiscal.country_code == rube_shared_contracts::currency::CountryCode::La;
            let ko_id = new_prefixed_id("KO-YARD");
            let trip_queue_label = if is_la {
                format!("{delivery_number} (ຖ້ຽວ #{trip_sequence})")
            } else {
                format!("{delivery_number} (เที่ยว #{trip_sequence})")
            };
            db.execute(
                "INSERT INTO kitchen_orders (id, sales_order_id, outlet_id, station, queue_number, status)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    ko_id,
                    sales_order_id,
                    so_outlet_id,
                    primary_station,
                    trip_queue_label,
                    ko_status,
                ],
            )
            .map_err(|e| e.to_string())?;

            for pl in &prepared_lines {
                let mut summary = pl.rem.item_name.clone();
                let v_trim = pl.rem.variant_name.trim();
                let is_default_variant = v_trim.is_empty()
                    || v_trim.eq_ignore_ascii_case("standard")
                    || v_trim.eq_ignore_ascii_case("default")
                    || v_trim == "ปกติ"
                    || v_trim == "ປົກກະຕິ";
                if !is_default_variant {
                    summary.push_str(&format!(" ({v_trim})"));
                }
                let mut mod_notes = Vec::new();
                if !pl.rem.bin_location.is_empty() {
                    if is_la {
                        mod_notes.push(format!("ຊ່ອງ {}", pl.rem.bin_location));
                    } else {
                        mod_notes.push(format!("ช่อง {}", pl.rem.bin_location));
                    }
                }
                if !pl.rem.cut_instructions.is_empty() {
                    if is_la {
                        mod_notes.push(format!("ຕັດ: {}", pl.rem.cut_instructions));
                    } else {
                        mod_notes.push(format!("ตัด: {}", pl.rem.cut_instructions));
                    }
                }
                if is_la {
                    mod_notes.push(format!("ໜ່ວຍ: {}", pl.rem.sold_uom_name));
                } else {
                    mod_notes.push(format!("หน่วย: {}", pl.rem.sold_uom_name));
                }
                db.execute(
                    "INSERT INTO kitchen_order_items (
                       id, kitchen_order_id, sales_order_item_id, item_summary_text,
                       modifiers_summary_text, quantity_milli, status
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                    params![
                        new_prefixed_id("KOI-YARD"),
                        ko_id,
                        pl.rem.sales_order_item_id,
                        summary,
                        mod_notes.join(" · "),
                        pl.delivered_sold_qty_milli,
                        if status == DeliveryOrderStatus::PendingPicking { "PENDING" } else { "DONE" },
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
            linked_yard_ticket_id = Some(ko_id);
        }

        let site_address = input
            .site_address
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(default_site.as_str());

        db.execute(
            "INSERT INTO delivery_orders (
               id, delivery_number, sales_order_id, outlet_id, customer_id, project_id,
               trip_sequence, site_address, driver_or_plate, receiver_name, trip_weight_grams,
               status, linked_yard_ticket_id, notes, created_by, delivered_at, idempotency_key
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
            params![
                delivery_id,
                delivery_number,
                sales_order_id,
                so_outlet_id,
                customer_id,
                project_id,
                trip_sequence,
                site_address,
                input.driver_or_plate.as_deref().unwrap_or("").trim(),
                input.receiver_name.as_deref().unwrap_or("").trim(),
                trip_weight_grams,
                enum_to_string(&status),
                linked_yard_ticket_id,
                input.notes.as_deref().unwrap_or("").trim(),
                input.created_by_user_id.trim(),
                delivered_at,
                clean_idem,
            ],
        )
        .map_err(|e| e.to_string())?;

        for pl in &prepared_lines {
            db.execute(
                "INSERT INTO delivery_order_items (
                   id, delivery_order_id, sales_order_item_id, variant_id,
                   sold_uom_name, delivered_sold_qty_milli, delivered_base_qty_milli,
                   cut_instructions_snapshot, bin_location_snapshot
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                params![
                    new_prefixed_id("DOI"),
                    delivery_id,
                    pl.rem.sales_order_item_id,
                    pl.rem.variant_id,
                    pl.rem.sold_uom_name,
                    pl.delivered_sold_qty_milli,
                    pl.delivered_base_qty_milli,
                    pl.rem.cut_instructions,
                    pl.rem.bin_location,
                ],
            )
            .map_err(|e| e.to_string())?;
        }

        self.get_delivery_order_by_id_on_db(db, &delivery_id)?
            .ok_or_else(|| "Failed to load saved delivery order".to_string())
    }

    pub fn create_partial_delivery(
        &self,
        input: CreatePartialDeliveryInput,
    ) -> Result<DeliveryOrderDto, String> {
        self.pool
            .execute_write_immediate(|db| self.create_partial_delivery_on_db(db, &input))
    }

    pub fn update_delivery_order_status(
        &self,
        input: UpdateDeliveryOrderStatusInput,
    ) -> Result<DeliveryOrderDto, String> {
        self.pool.execute_write_immediate(|db| {
            let existing = self
                .get_delivery_order_by_id_on_db(db, input.delivery_order_id.trim())?
                .ok_or_else(|| {
                    format!("HTTP 404 Delivery order not found: {}", input.delivery_order_id)
                })?;

            if let Some(oid) = input.outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if existing.outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Delivery order {} belongs to another outlet",
                        existing.delivery_number
                    ));
                }
            }
            if existing.status == DeliveryOrderStatus::Cancelled
                && input.status != DeliveryOrderStatus::Cancelled
            {
                return Err(format!(
                    "HTTP 409 Delivery order {} is CANCELLED and cannot be reopened",
                    existing.delivery_number
                ));
            }
            if existing.status == DeliveryOrderStatus::Delivered
                && input.status != DeliveryOrderStatus::Delivered
            {
                return Err(format!(
                    "HTTP 409 Delivery order {} is already DELIVERED and cannot transition",
                    existing.delivery_number
                ));
            }
            if input.status == DeliveryOrderStatus::Cancelled && input.allow_cancel == Some(false) {
                return Err(
                    "HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถยกเลิกใบส่งของได้"
                        .to_string(),
                );
            }
            if input.status != DeliveryOrderStatus::Cancelled {
                let so_status: Option<String> = db
                    .query_row(
                        "SELECT status FROM sales_orders WHERE id = ?1",
                        params![existing.sales_order_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if so_status.as_deref() != Some("COMPLETED") {
                    return Err(format!(
                        "HTTP 409 Cannot advance delivery order because parent sales order status is '{}'",
                        so_status.unwrap_or_else(|| "UNKNOWN".to_string())
                    ));
                }
            }

            let delivered_at = if input.status == DeliveryOrderStatus::Delivered {
                existing.delivered_at.clone().or_else(|| Some(utc_now_iso()))
            } else {
                existing.delivered_at.clone()
            };
            let receiver_name = input
                .receiver_name
                .as_deref()
                .map(str::trim)
                .map(ToString::to_string)
                .unwrap_or_else(|| existing.receiver_name.clone());

            db.execute(
                "UPDATE delivery_orders SET status = ?1, receiver_name = ?2, delivered_at = ?3 WHERE id = ?4",
                params![enum_to_string(&input.status), receiver_name, delivered_at, existing.id],
            )
            .map_err(|e| e.to_string())?;

            if let Some(ref yard_id) = existing.linked_yard_ticket_id {
                let next_ko = match input.status {
                    DeliveryOrderStatus::Cancelled => "CANCELLED",
                    DeliveryOrderStatus::Delivered => "SERVED",
                    DeliveryOrderStatus::Dispatched => "READY",
                    DeliveryOrderStatus::PendingPicking => "QUEUED",
                };
                db.execute(
                    "UPDATE kitchen_orders
                     SET status = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                     WHERE id = ?2 OR (sales_order_id = ?3 AND queue_number LIKE ?4)",
                    params![
                        next_ko,
                        yard_id,
                        existing.sales_order_id,
                        format!("%{}%", existing.delivery_number)
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            self.get_delivery_order_by_id_on_db(db, &existing.id)?
                .ok_or_else(|| "Failed to reload delivery order".to_string())
        })
    }

    // ------------------------------------------------------------------------
    // 3. Accounts Receivable (`ar_invoices`, `ar_payments`, `ar_billing_statements`)
    // ------------------------------------------------------------------------

    fn load_ar_invoice_on_db(
        &self,
        db: &Connection,
        invoice_id: &str,
        today_ymd: &str,
    ) -> Result<Option<ArInvoiceDto>, String> {
        let row = db
            .query_row(
                "SELECT
                   ai.id, ai.sales_order_id, so.receipt_number,
                   cm.full_tax_invoice_no, ai.outlet_id,
                   ai.customer_id, c.name,
                   ai.project_id, COALESCE(p.project_name, ''),
                   ai.invoice_number, ai.invoice_kind,
                   ai.billed_satang, ai.paid_satang, ai.wht_settled_satang,
                   ai.discount_settled_satang, ai.credit_note_satang,
                   ai.balance_satang, ai.due_date_iso,
                   so.tax_mode, so.total_satang, so.tax_satang,
                   ai.status, ai.created_at, ai.updated_at
                 FROM ar_invoices ai
                 JOIN sales_orders so ON so.id = ai.sales_order_id
                 JOIN customers c ON c.id = ai.customer_id
                 LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = ai.sales_order_id
                 LEFT JOIN customer_projects p ON p.id = ai.project_id
                 WHERE ai.id = ?1",
                params![invoice_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, Satang>(12)?,
                        r.get::<_, Satang>(13)?,
                        r.get::<_, Satang>(14)?,
                        r.get::<_, Satang>(15)?,
                        r.get::<_, Satang>(16)?,
                        r.get::<_, String>(17)?,
                        r.get::<_, Option<String>>(18)?,
                        r.get::<_, Option<Satang>>(19)?,
                        r.get::<_, Option<Satang>>(20)?,
                        r.get::<_, String>(21)?,
                        r.get::<_, String>(22)?,
                        r.get::<_, String>(23)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        Ok(row.map(|r| {
            let status = parse_enum_str(&r.21).unwrap_or(ArInvoiceStatus::Open);
            let due_ymd: String = r.17.chars().take(10).collect();
            let days_past_due = if r.16 > 0
                && status != ArInvoiceStatus::Voided
                && !due_ymd.is_empty()
                && due_ymd.as_str() < today_ymd
            {
                diff_days_ymd(today_ymd, &due_ymd).max(0)
            } else {
                0
            };
            let order_net = match (r.19, r.20) {
                (Some(tot), Some(tax)) => Some((tot - tax).max(0)),
                _ => None,
            };
            ArInvoiceDto {
                id: r.0,
                sales_order_id: r.1,
                receipt_number: r.2,
                full_tax_invoice_no: r.3,
                outlet_id: r.4,
                customer_id: r.5,
                customer_name: r.6,
                project_id: r.7,
                project_name: r.8,
                invoice_number: r.9,
                invoice_kind: parse_enum_str(&r.10).unwrap_or(ArInvoiceKind::CreditAr),
                billed_satang: r.11,
                paid_satang: r.12,
                wht_settled_satang: r.13,
                discount_settled_satang: r.14,
                credit_note_satang: r.15,
                balance_satang: r.16,
                tax_mode: r.18.as_deref().and_then(parse_enum_str),
                order_total_satang: r.19,
                order_tax_satang: r.20,
                order_net_before_tax_satang: order_net,
                due_date_iso: r.17,
                is_overdue: days_past_due > 0,
                days_past_due,
                status,
                created_at: r.22,
                updated_at: r.23,
            }
        }))
    }

    pub(crate) fn get_ar_invoice_by_id_on_db(
        &self,
        db: &Connection,
        invoice_id: &str,
    ) -> Result<Option<ArInvoiceDto>, String> {
        let fiscal = self.get_fiscal_config_on_db(db)?;
        let today_ymd = store_local_date_ymd(fiscal.country_code);
        self.load_ar_invoice_on_db(db, invoice_id, &today_ymd)
    }

    pub fn get_ar_invoice_by_id(&self, invoice_id: &str) -> Result<Option<ArInvoiceDto>, String> {
        self.pool
            .execute_read(|db| self.get_ar_invoice_by_id_on_db(db, invoice_id))
    }

    pub fn list_ar_invoices(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        project_id: Option<&str>,
        open_only: bool,
        overdue_only: bool,
    ) -> Result<Vec<ArInvoiceDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let open_flag = if open_only || overdue_only { 1i64 } else { 0i64 };
        self.pool.execute_read(|db| {
            let fiscal = self.get_fiscal_config_on_db(db)?;
            let today_ymd = store_local_date_ymd(fiscal.country_code);
            let mut stmt = db
                .prepare(
                    "SELECT id FROM ar_invoices
                     WHERE outlet_id = ?1
                       AND (?2 IS NULL OR customer_id = ?2)
                       AND (?3 IS NULL OR project_id = ?3)
                       AND (?4 = 0 OR (status IN ('OPEN', 'PARTIAL') AND balance_satang > 0))
                     ORDER BY due_date_iso ASC, created_at DESC",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, customer_id, project_id, open_flag], |r| {
                    r.get::<_, String>(0)
                })
                .map_err(|e| e.to_string())?;

            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(inv) = self.load_ar_invoice_on_db(db, &id, &today_ymd)? {
                    if overdue_only && !inv.is_overdue {
                        continue;
                    }
                    out.push(inv);
                }
            }
            Ok(out)
        })
    }

    pub(crate) fn get_ar_payment_by_id_on_db(
        &self,
        db: &Connection,
        ar_payment_id: &str,
    ) -> Result<Option<ArPaymentDto>, String> {
        let header = db
            .query_row(
                "SELECT
                   ap.id, ap.ar_receipt_number, ap.entry_kind, ap.reversal_of_payment_id,
                   EXISTS(SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id),
                   ap.customer_id, c.name,
                   ap.outlet_id, ap.terminal_id, ap.shift_id,
                   ap.cash_or_bank_received_satang, ap.wht_deducted_satang,
                   ap.wht_certificate_ref, ap.settlement_discount_satang,
                   ap.total_settled_satang, ap.notes, ap.received_by,
                   ap.authorized_by_manager_id, ap.created_at
                 FROM ar_payments ap
                 JOIN customers c ON c.id = ap.customer_id
                 WHERE ap.id = ?1",
                params![ar_payment_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, Satang>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, Satang>(13)?,
                        r.get::<_, Satang>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, String>(16)?,
                        r.get::<_, Option<String>>(17)?,
                        r.get::<_, String>(18)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(h) = header else {
            return Ok(None);
        };

        let mut leg_stmt = db
            .prepare(
                "SELECT id, payment_method, amount_satang, linked_cash_movement_id
                 FROM ar_payment_legs WHERE ar_payment_id = ?1 ORDER BY rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let leg_rows = leg_stmt
            .query_map(params![ar_payment_id], |r| {
                let m: String = r.get(1)?;
                Ok(ArPaymentLegDto {
                    id: r.get(0)?,
                    payment_method: parse_enum_str(&m).unwrap_or(ArPaymentMethod::Cash),
                    amount_satang: r.get(2)?,
                    linked_cash_movement_id: r.get(3)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut legs = Vec::new();
        for lr in leg_rows {
            legs.push(lr.map_err(|e| e.to_string())?);
        }

        let mut alloc_stmt = db
            .prepare(
                "SELECT apa.ar_invoice_id, ai.invoice_number,
                        apa.allocated_satang, apa.wht_share_satang, apa.discount_share_satang
                 FROM ar_payment_allocations apa
                 JOIN ar_invoices ai ON ai.id = apa.ar_invoice_id
                 WHERE apa.ar_payment_id = ?1
                 ORDER BY apa.rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let alloc_rows = alloc_stmt
            .query_map(params![ar_payment_id], |r| {
                Ok(ArPaymentAllocationDto {
                    ar_invoice_id: r.get(0)?,
                    invoice_number: r.get(1)?,
                    allocated_satang: r.get(2)?,
                    wht_share_satang: r.get(3)?,
                    discount_share_satang: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut allocations = Vec::new();
        for ar in alloc_rows {
            allocations.push(ar.map_err(|e| e.to_string())?);
        }

        Ok(Some(ArPaymentDto {
            id: h.0,
            ar_receipt_number: h.1,
            entry_kind: parse_enum_str(&h.2).unwrap_or(EntryKind::Original),
            reversal_of_payment_id: h.3,
            is_reversed: h.4 == 1,
            customer_id: h.5,
            customer_name: h.6,
            outlet_id: h.7,
            terminal_id: h.8,
            shift_id: h.9,
            cash_or_bank_received_satang: h.10,
            wht_deducted_satang: h.11,
            wht_certificate_ref: h.12,
            settlement_discount_satang: h.13,
            total_settled_satang: h.14,
            notes: h.15,
            received_by: h.16,
            authorized_by_manager_id: h.17,
            created_at: h.18,
            legs,
            allocations,
        }))
    }

    pub fn list_ar_payments(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ArPaymentDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM ar_payments
                     WHERE outlet_id = ?1 AND (?2 IS NULL OR customer_id = ?2)
                     ORDER BY created_at DESC, rowid DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, customer_id, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(p) = self.get_ar_payment_by_id_on_db(db, &id)? {
                    out.push(p);
                }
            }
            Ok(out)
        })
    }

    pub fn record_ar_payment(&self, input: RecordArPaymentInput) -> Result<ArPaymentDto, String> {
        if input.allocations.is_empty() {
            return Err("HTTP 400 กรุณาเลือกรายการใบแจ้งหนี้อย่างน้อย 1 ใบเพื่อรับชำระ".to_string());
        }
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let terminal_id = input
            .terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("POS-TERM-01")
            .to_string();

        let wht_deducted_satang =
            validate_non_neg(input.wht_deducted_satang.unwrap_or(0), "whtDeductedSatang")?;
        let settlement_discount_satang = validate_non_neg(
            input.settlement_discount_satang.unwrap_or(0),
            "settlementDiscountSatang",
        )?;

        self.pool.execute_write_immediate(|db| {
            let clean_idem = input
                .idempotency_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(idem) = clean_idem {
                let existing_id: Option<String> = db
                    .query_row(
                        "SELECT id FROM ar_payments WHERE idempotency_key = ?1",
                        params![idem],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(eid) = existing_id {
                    return self
                        .get_ar_payment_by_id_on_db(db, &eid)?
                        .ok_or_else(|| "Failed to load idempotent AR payment".to_string());
                }
            }

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let receiver_role = self.get_user_role_active_on_db(db, &input.received_by_user_id)?;
            let authorized_mgr = match input
                .authorized_by_manager_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(mgr) => Some(self.require_manager_or_owner_on_db(
                    db,
                    mgr,
                    "อนุมัติหัก ณ ที่จ่าย/ส่วนลดรับชำระหนี้",
                )?),
                None => None,
            };

            if (wht_deducted_satang > 0 || settlement_discount_satang > 0)
                && authorized_mgr.is_none()
                && receiver_role != "OWNER"
                && receiver_role != "MANAGER"
            {
                return Err(
                    "HTTP 403 Forbidden: การบันทึกภาษีหัก ณ ที่จ่าย (WHT) หรือส่วนลดชำระหนี้ต้องได้รับอนุมัติจากผู้จัดการ"
                        .to_string(),
                );
            }

            let shift_id = self.require_active_open_shift_on_db(
                db,
                &outlet_id,
                &terminal_id,
                input.shift_id.as_deref(),
            )?;

            let customer = self
                .get_customer_by_id_on_db(db, input.customer_id.trim())?
                .ok_or_else(|| format!("HTTP 404 Customer not found: {}", input.customer_id))?;
            if !customer.active {
                return Err(format!("HTTP 409 Customer is inactive: {}", customer.name));
            }

            let mut cash_or_bank_received_satang: Satang = 0;
            let mut prepared_legs: Vec<(ArPaymentMethod, Satang, Option<String>)> =
                Vec::with_capacity(input.legs.len());
            let mut seen_hashes = HashSet::new();

            let require_la_strict_ref = fiscal.country_code == CountryCode::La
                && fiscal.lao_qr_verification_policy == LaoQrVerificationPolicy::StrictRef;

            for leg in &input.legs {
                if leg.amount_satang <= 0 {
                    return Err("HTTP 400 legs[].amountSatang must be > 0".to_string());
                }
                let slip_hash = match leg.payment_method {
                    ArPaymentMethod::PromptpayQr | ArPaymentMethod::BankTransfer => {
                        if let Some(raw_slip) = leg
                            .slip_trans_ref_raw
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            let parsed = self.compute_canonical_transfer_slip_hash(
                                raw_slip,
                                fiscal.country_code,
                                None,
                                true,
                            )?;
                            if !seen_hashes.insert(parsed.hash.clone()) {
                                return Err("HTTP 409 Conflict: สลิปโอนเงินซ้ำในรายการเดียวกัน".to_string());
                            }
                            self.check_slip_not_replayed_on_db(db, &parsed.hash)?;
                            Some(parsed.hash)
                        } else if require_la_strict_ref {
                            return Err(
                                "HTTP 422 Unprocessable Entity: นโยบาย STRICT_REF ของ สปป.ลาว ต้องระบุเลขอ้างอิงสลิปสำหรับขาชำระ LAOQR / โอนธนาคาร"
                                    .to_string(),
                            );
                        } else {
                            None
                        }
                    }
                    _ => None,
                };
                cash_or_bank_received_satang = cash_or_bank_received_satang
                    .checked_add(leg.amount_satang)
                    .ok_or_else(|| "HTTP 400 AR payment sum overflow".to_string())?;
                prepared_legs.push((leg.payment_method, leg.amount_satang, slip_hash));
            }

            let total_settled_satang =
                cash_or_bank_received_satang + wht_deducted_satang + settlement_discount_satang;
            if total_settled_satang <= 0 {
                return Err("HTTP 400 ยอดรับชำระสุทธิต้องมากกว่า 0".to_string());
            }

            struct RawAlloc {
                inv: ArInvoiceDto,
                input_alloc: Satang,
                explicit_wht: Option<Satang>,
                explicit_disc: Option<Satang>,
            }
            struct InvWork {
                inv: ArInvoiceDto,
                cash_alloc: Satang,
                wht_share: Satang,
                disc_share: Satang,
            }

            let mut seen_invoices = HashSet::new();
            let mut raw_allocs: Vec<RawAlloc> = Vec::with_capacity(input.allocations.len());
            let mut sum_input_alloc: Satang = 0;

            for alloc in &input.allocations {
                let iid = alloc.ar_invoice_id.trim();
                if !seen_invoices.insert(iid.to_string()) {
                    return Err(format!("HTTP 400 Duplicate arInvoiceId in allocations: {iid}"));
                }
                if alloc.allocated_satang <= 0 {
                    return Err("HTTP 400 allocations[].allocatedSatang must be > 0".to_string());
                }
                let inv = self
                    .get_ar_invoice_by_id_on_db(db, iid)?
                    .ok_or_else(|| format!("HTTP 404 AR invoice not found: {iid}"))?;
                if inv.outlet_id != outlet_id {
                    return Err(format!(
                        "HTTP 403 Forbidden: AR invoice {} belongs to another outlet",
                        inv.invoice_number
                    ));
                }
                if inv.customer_id != customer.id {
                    return Err(format!(
                        "HTTP 400 AR invoice {} belongs to another customer",
                        inv.invoice_number
                    ));
                }
                if inv.status == ArInvoiceStatus::Voided || inv.balance_satang <= 0 {
                    return Err(format!(
                        "HTTP 409 AR invoice {} has no open balance (status: {:?})",
                        inv.invoice_number, inv.status
                    ));
                }
                if alloc.allocated_satang > inv.balance_satang {
                    return Err(format!(
                        "HTTP 409 ยอดชำระ ({}) เกินยอดคงค้างของบิล {} ({})",
                        alloc.allocated_satang, inv.invoice_number, inv.balance_satang
                    ));
                }
                sum_input_alloc += alloc.allocated_satang;
                let explicit_wht = match alloc.wht_share_satang {
                    Some(v) => Some(validate_non_neg(v, "whtShareSatang")?),
                    None => None,
                };
                let explicit_disc = match alloc.discount_share_satang {
                    Some(v) => Some(validate_non_neg(v, "discountShareSatang")?),
                    None => None,
                };
                raw_allocs.push(RawAlloc {
                    inv,
                    input_alloc: alloc.allocated_satang,
                    explicit_wht,
                    explicit_disc,
                });
            }

            let step_minor: i64 = if fiscal.country_code == rube_shared_contracts::currency::CountryCode::La {
                100
            } else {
                1
            };
            let distribute_with_step = |total: i64, caps: &[i64]| -> Result<Vec<i64>, String> {
                if total == 0 {
                    return Ok(vec![0; caps.len()]);
                }
                if step_minor > 1 && total % step_minor == 0 {
                    let scaled_caps: Vec<i64> = caps.iter().map(|&c| c.max(0) / step_minor).collect();
                    let scaled_sum: i128 = scaled_caps.iter().map(|&c| c as i128).sum();
                    if ((total / step_minor) as i128) <= scaled_sum {
                        let dist = distribute_bounded_integer_shares(total / step_minor, &scaled_caps)?;
                        return Ok(dist.into_iter().map(|v| v * step_minor).collect());
                    }
                }
                distribute_bounded_integer_shares(total, caps)
            };

            let mut works: Vec<InvWork> = Vec::with_capacity(raw_allocs.len());
            if (wht_deducted_satang > 0 || settlement_discount_satang > 0)
                && sum_input_alloc == total_settled_satang
            {
                // UI / TS domain total-settled convention: `allocatedSatang` includes cash + WHT + discount.
                let mut wht_shares = vec![0i64; raw_allocs.len()];
                let mut explicit_wht_sum: Satang = 0;
                let mut unspec_wht_idx: Vec<usize> = Vec::new();
                for (i, r) in raw_allocs.iter().enumerate() {
                    if let Some(v) = r.explicit_wht {
                        if v > r.input_alloc {
                            return Err(format!(
                                "HTTP 400 whtShareSatang ({v}) เกินยอดจัดสรร ({})",
                                r.input_alloc
                            ));
                        }
                        wht_shares[i] = v;
                        explicit_wht_sum += v;
                    } else {
                        unspec_wht_idx.push(i);
                    }
                }
                if explicit_wht_sum > wht_deducted_satang {
                    return Err(format!(
                        "HTTP 400 ผลรวม WHT รายบิล ({explicit_wht_sum}) เกินยอด WHT รวม ({wht_deducted_satang})"
                    ));
                }
                let rem_wht = wht_deducted_satang - explicit_wht_sum;
                if unspec_wht_idx.is_empty() {
                    if rem_wht != 0 {
                        return Err(format!(
                            "HTTP 400 ผลรวม WHT รายบิล ({explicit_wht_sum}) ไม่ตรงกับยอด WHT รวม ({wht_deducted_satang})"
                        ));
                    }
                } else if rem_wht > 0 {
                    let caps: Vec<i64> = unspec_wht_idx.iter().map(|&i| raw_allocs[i].input_alloc).collect();
                    let distributed = distribute_with_step(rem_wht, &caps)?;
                    for (slot, sh) in unspec_wht_idx.into_iter().zip(distributed) {
                        wht_shares[slot] = sh;
                    }
                }

                let mut disc_shares = vec![0i64; raw_allocs.len()];
                let mut explicit_disc_sum: Satang = 0;
                let mut unspec_disc_idx: Vec<usize> = Vec::new();
                for (i, r) in raw_allocs.iter().enumerate() {
                    let max_disc = r.input_alloc - wht_shares[i];
                    if let Some(v) = r.explicit_disc {
                        if v > max_disc {
                            return Err(format!(
                                "HTTP 400 whtShareSatang + discountShareSatang ({}) เกินยอดจัดสรร ({})",
                                wht_shares[i] + v,
                                r.input_alloc
                            ));
                        }
                        disc_shares[i] = v;
                        explicit_disc_sum += v;
                    } else {
                        unspec_disc_idx.push(i);
                    }
                }
                if explicit_disc_sum > settlement_discount_satang {
                    return Err(format!(
                        "HTTP 400 ผลรวมส่วนลดปิดยอดรายบิล ({explicit_disc_sum}) เกินยอดส่วนลดรวม ({settlement_discount_satang})"
                    ));
                }
                let rem_disc = settlement_discount_satang - explicit_disc_sum;
                if unspec_disc_idx.is_empty() {
                    if rem_disc != 0 {
                        return Err(format!(
                            "HTTP 400 ผลรวมส่วนลดปิดยอดรายบิล ({explicit_disc_sum}) ไม่ตรงกับยอดส่วนลดรวม ({settlement_discount_satang})"
                        ));
                    }
                } else if rem_disc > 0 {
                    let caps: Vec<i64> = unspec_disc_idx
                        .iter()
                        .map(|&i| (raw_allocs[i].input_alloc - wht_shares[i]).max(0))
                        .collect();
                    let distributed = distribute_with_step(rem_disc, &caps)?;
                    for (slot, sh) in unspec_disc_idx.into_iter().zip(distributed) {
                        disc_shares[slot] = sh;
                    }
                }

                for (i, r) in raw_allocs.into_iter().enumerate() {
                    let cash_alloc = r.input_alloc - wht_shares[i] - disc_shares[i];
                    works.push(InvWork {
                        inv: r.inv,
                        cash_alloc,
                        wht_share: wht_shares[i],
                        disc_share: disc_shares[i],
                    });
                }
            } else if sum_input_alloc == cash_or_bank_received_satang {
                // Direct Rust caller convention: `allocatedSatang` carries net cash/bank received only.
                let has_explicit_wht = raw_allocs.iter().any(|r| r.explicit_wht.is_some());
                let has_explicit_disc = raw_allocs.iter().any(|r| r.explicit_disc.is_some());
                for r in raw_allocs {
                    works.push(InvWork {
                        inv: r.inv,
                        cash_alloc: r.input_alloc,
                        wht_share: r.explicit_wht.unwrap_or(0),
                        disc_share: r.explicit_disc.unwrap_or(0),
                    });
                }

                if has_explicit_wht {
                    let wht_sum: Satang = works.iter().map(|w| w.wht_share).sum();
                    if wht_sum != wht_deducted_satang {
                        return Err(format!(
                            "HTTP 400 ผลรวม WHT รายบิล ({wht_sum}) ไม่ตรงกับยอด WHT รวม ({wht_deducted_satang})"
                        ));
                    }
                } else if wht_deducted_satang > 0 {
                    let caps: Vec<i64> = works
                        .iter()
                        .map(|w| (w.inv.balance_satang - w.cash_alloc).max(0))
                        .collect();
                    let distributed = distribute_with_step(wht_deducted_satang, &caps)?;
                    for (w, sh) in works.iter_mut().zip(distributed) {
                        w.wht_share = sh;
                    }
                }

                if has_explicit_disc {
                    let disc_sum: Satang = works.iter().map(|w| w.disc_share).sum();
                    if disc_sum != settlement_discount_satang {
                        return Err(format!(
                            "HTTP 400 ผลรวมส่วนลดปิดยอดรายบิล ({disc_sum}) ไม่ตรงกับยอดส่วนลดรวม ({settlement_discount_satang})"
                        ));
                    }
                } else if settlement_discount_satang > 0 {
                    let caps: Vec<i64> = works
                        .iter()
                        .map(|w| (w.inv.balance_satang - w.cash_alloc - w.wht_share).max(0))
                        .collect();
                    let distributed = distribute_with_step(settlement_discount_satang, &caps)?;
                    for (w, sh) in works.iter_mut().zip(distributed) {
                        w.disc_share = sh;
                    }
                }
            } else {
                return Err(format!(
                    "HTTP 400 ผลรวมการจัดสรรเข้าบิล ({sum_input_alloc}) ไม่ตรงกับยอดรับเงินจากช่องทางชำระ ({cash_or_bank_received_satang}) หรือยอดปิดหนี้รวม ({total_settled_satang})"
                ));
            }

            for w in &works {
                let total_reduction = w.cash_alloc + w.wht_share + w.disc_share;
                if total_reduction > w.inv.balance_satang {
                    return Err(format!(
                        "HTTP 409 ยอดหักชำระรวม+WHT+ส่วนลด ({total_reduction}) เกินยอดคงค้างของบิล {} ({})",
                        w.inv.invoice_number, w.inv.balance_satang
                    ));
                }
            }

            let compact = store_local_yyyymmdd(fiscal.country_code);
            let ar_receipt_number = next_sequential_doc_number_on_db(
                db,
                "ar_payments",
                "ar_receipt_number",
                "AR-RCP",
                &compact,
            )?;
            let ar_payment_id = new_prefixed_id("ARPAY");
            let eff_mgr = authorized_mgr.or_else(|| {
                if receiver_role == "OWNER" || receiver_role == "MANAGER" {
                    Some(input.received_by_user_id.trim().to_string())
                } else {
                    None
                }
            });

            db.execute(
                "INSERT INTO ar_payments (
                   id, ar_receipt_number, entry_kind, reversal_of_payment_id,
                   customer_id, outlet_id, terminal_id, shift_id,
                   cash_or_bank_received_satang, wht_deducted_satang, wht_certificate_ref,
                   settlement_discount_satang, total_settled_satang, notes,
                   received_by, authorized_by_manager_id, idempotency_key
                 ) VALUES (?1, ?2, 'ORIGINAL', NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    ar_payment_id,
                    ar_receipt_number,
                    customer.id,
                    outlet_id,
                    terminal_id,
                    shift_id,
                    cash_or_bank_received_satang,
                    wht_deducted_satang,
                    input.wht_certificate_ref.as_deref().unwrap_or("").trim(),
                    settlement_discount_satang,
                    total_settled_satang,
                    input.notes.as_deref().unwrap_or("").trim(),
                    input.received_by_user_id.trim(),
                    eff_mgr,
                    clean_idem,
                ],
            )
            .map_err(|e| e.to_string())?;

            for (method, amt, slip_hash) in &prepared_legs {
                let mut linked_cash_mov_id: Option<String> = None;
                if *method == ArPaymentMethod::Cash {
                    let cm_id = new_prefixed_id("CDM-AR");
                    db.execute(
                        "INSERT INTO cash_drawer_movements (
                           id, shift_id, movement_type, amount_satang, reason, performed_by
                         ) VALUES (?1, ?2, 'PAID_IN', ?3, ?4, ?5)",
                        params![
                            cm_id,
                            shift_id,
                            amt,
                            format!("รับชำระลูกหนี้ (AR) {ar_receipt_number} - {}", customer.name),
                            input.received_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ?1 WHERE id = ?2",
                        params![amt, shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                    linked_cash_mov_id = Some(cm_id);
                }

                db.execute(
                    "INSERT INTO ar_payment_legs (
                       id, ar_payment_id, payment_method, amount_satang,
                       slip_trans_ref_hash, linked_cash_movement_id
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        new_prefixed_id("ARLEG"),
                        ar_payment_id,
                        enum_to_string(method),
                        amt,
                        slip_hash,
                        linked_cash_mov_id,
                    ],
                )
                .map_err(|e| e.to_string())?;

                if let Some(ref sh) = slip_hash {
                    db.execute(
                        "INSERT INTO ar_active_slip_locks (
                           slip_trans_ref_hash, ar_payment_id, ar_receipt_number
                         ) VALUES (?1, ?2, ?3)",
                        params![sh, ar_payment_id, ar_receipt_number],
                    )
                    .map_err(|e| {
                        if e.to_string().contains("UNIQUE") {
                            format!(
                                "HTTP 409 Conflict: สลิปโอนเงินนี้ถูกใช้ซ้ำแล้วในระบบรับชำระหนี้"
                            )
                        } else {
                            e.to_string()
                        }
                    })?;
                }
            }

            for w in &works {
                db.execute(
                    "INSERT INTO ar_payment_allocations (
                       ar_payment_id, ar_invoice_id, allocated_satang,
                       wht_share_satang, discount_share_satang
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![ar_payment_id, w.inv.id, w.cash_alloc, w.wht_share, w.disc_share],
                )
                .map_err(|e| e.to_string())?;

                let next_paid = w.inv.paid_satang + w.cash_alloc;
                let next_wht = w.inv.wht_settled_satang + w.wht_share;
                let next_disc = w.inv.discount_settled_satang + w.disc_share;
                let next_bal =
                    (w.inv.balance_satang - w.cash_alloc - w.wht_share - w.disc_share).max(0);
                let next_status = if next_bal == 0 {
                    "PAID"
                } else if next_paid + next_wht + next_disc + w.inv.credit_note_satang > 0 {
                    "PARTIAL"
                } else {
                    "OPEN"
                };

                db.execute(
                    "UPDATE ar_invoices
                     SET paid_satang = ?1,
                         wht_settled_satang = ?2,
                         discount_settled_satang = ?3,
                         balance_satang = ?4,
                         status = ?5,
                         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                     WHERE id = ?6",
                    params![next_paid, next_wht, next_disc, next_bal, next_status, w.inv.id],
                )
                .map_err(|e| e.to_string())?;
            }

            // R1-H01: Sync this customer's AR billing statements (auto-settle / reopen)
            self.sync_customer_ar_billing_statements_on_db(db, &customer.id)?;

            self.get_ar_payment_by_id_on_db(db, &ar_payment_id)?
                .ok_or_else(|| "Failed to load saved AR payment".to_string())
        })
    }

    /// R1-H01: Synchronizes `ar_billing_statements.status` (`ISSUED <-> SETTLED`) for a customer
    /// across all 4 balance-mutating flows (AR payment, AR payment reversal, CN AR offset, CN reversal).
    fn sync_customer_ar_billing_statements_on_db(
        &self,
        db: &Connection,
        customer_id: &str,
    ) -> Result<(), String> {
        let clean_cid = customer_id.trim();
        if clean_cid.is_empty() {
            return Ok(());
        }
        db.execute(
            "UPDATE ar_billing_statements
             SET status = 'SETTLED'
             WHERE customer_id = ?1
               AND status = 'ISSUED'
               AND EXISTS (
                 SELECT 1
                 FROM ar_billing_statement_items si
                 WHERE si.statement_id = ar_billing_statements.id
               )
               AND NOT EXISTS (
                 SELECT 1
                 FROM ar_billing_statement_items si
                 JOIN ar_invoices inv ON inv.id = si.ar_invoice_id
                 WHERE si.statement_id = ar_billing_statements.id
                   AND inv.balance_satang > 0
               )",
            params![clean_cid],
        )
        .map_err(|e| e.to_string())?;

        db.execute(
            "UPDATE ar_billing_statements
             SET status = 'ISSUED'
             WHERE customer_id = ?1
               AND status = 'SETTLED'
               AND EXISTS (
                 SELECT 1
                 FROM ar_billing_statement_items si
                 JOIN ar_invoices inv ON inv.id = si.ar_invoice_id
                 WHERE si.statement_id = ar_billing_statements.id
                   AND inv.balance_satang > 0
               )",
            params![clean_cid],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn list_ar_payment_slip_hashes(&self, ar_payment_id: &str) -> Result<Vec<String>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT slip_trans_ref_hash
                     FROM ar_payment_legs
                     WHERE ar_payment_id = ?1 AND slip_trans_ref_hash IS NOT NULL",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![ar_payment_id.trim()], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                let h = r.map_err(|e| e.to_string())?;
                if !h.trim().is_empty() {
                    out.push(h);
                }
            }
            Ok(out)
        })
    }

    pub fn reverse_ar_payment(&self, input: ReverseArPaymentInput) -> Result<ArPaymentDto, String> {
        let reason = input.reason.trim();
        if reason.is_empty() {
            return Err("HTTP 400 กรุณาระบุเหตุผลในการยกเลิกใบเสร็จรับชำระหนี้".to_string());
        }
        let terminal_id = input
            .terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("POS-TERM-01")
            .to_string();

        self.pool.execute_write_immediate(|db| {
            let mgr_id = self.require_manager_or_owner_on_db(
                db,
                &input.authorized_by_manager_id,
                "ยกเลิกใบเสร็จรับชำระหนี้ (AR Reversal)",
            )?;

            let orig = self
                .get_ar_payment_by_id_on_db(db, input.ar_payment_id.trim())?
                .ok_or_else(|| {
                    format!("HTTP 404 AR payment not found: {}", input.ar_payment_id)
                })?;

            if let Some(oid) = input.outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if orig.outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: AR payment {} belongs to another outlet",
                        orig.ar_receipt_number
                    ));
                }
            }
            if orig.entry_kind != EntryKind::Original {
                return Err(
                    "HTTP 409 Cannot reverse a REVERSAL AR payment entry".to_string(),
                );
            }
            if orig.is_reversed {
                return Err(format!(
                    "HTTP 409 AR payment {} has already been reversed",
                    orig.ar_receipt_number
                ));
            }

            let shift_id = self.require_active_open_shift_on_db(
                db,
                &orig.outlet_id,
                &terminal_id,
                input.shift_id.as_deref(),
            )?;

            let cash_to_refund: Satang = orig
                .legs
                .iter()
                .filter(|l| l.payment_method == ArPaymentMethod::Cash)
                .map(|l| l.amount_satang)
                .sum();
            if cash_to_refund > 0 {
                let expected_cash: Satang = db
                    .query_row(
                        "SELECT expected_cash_satang FROM pos_shifts WHERE id = ?1",
                        params![shift_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if expected_cash < cash_to_refund {
                    return Err(format!(
                        "HTTP 409 เงินสดในลิ้นชักกะปัจจุบัน ({expected_cash}) ไม่เพียงพอสำหรับคืนเงินสดยกเลิก AR ({cash_to_refund})"
                    ));
                }
            }

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let compact = store_local_yyyymmdd(fiscal.country_code);
            let rev_receipt_no = next_sequential_doc_number_on_db(
                db,
                "ar_payments",
                "ar_receipt_number",
                "AR-REV",
                &compact,
            )?;
            let rev_id = new_prefixed_id("ARREV");

            db.execute(
                "INSERT INTO ar_payments (
                   id, ar_receipt_number, entry_kind, reversal_of_payment_id,
                   customer_id, outlet_id, terminal_id, shift_id,
                   cash_or_bank_received_satang, wht_deducted_satang, wht_certificate_ref,
                   settlement_discount_satang, total_settled_satang, notes,
                   received_by, authorized_by_manager_id
                 ) VALUES (?1, ?2, 'REVERSAL', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                params![
                    rev_id,
                    rev_receipt_no,
                    orig.id,
                    orig.customer_id,
                    orig.outlet_id,
                    terminal_id,
                    shift_id,
                    orig.cash_or_bank_received_satang,
                    orig.wht_deducted_satang,
                    orig.wht_certificate_ref,
                    orig.settlement_discount_satang,
                    orig.total_settled_satang,
                    format!("[REVERSAL of {}] {reason}", orig.ar_receipt_number),
                    input.performed_by_user_id.trim(),
                    mgr_id,
                ],
            )
            .map_err(|e| e.to_string())?;

            for leg in &orig.legs {
                let mut linked_cm: Option<String> = None;
                if leg.payment_method == ArPaymentMethod::Cash {
                    let cm_id = new_prefixed_id("CDM-ARREV");
                    db.execute(
                        "INSERT INTO cash_drawer_movements (
                           id, shift_id, movement_type, amount_satang, reason, performed_by
                         ) VALUES (?1, ?2, 'PAID_OUT', ?3, ?4, ?5)",
                        params![
                            cm_id,
                            shift_id,
                            leg.amount_satang,
                            format!("คืนเงินสดยกเลิกรับชำระ AR {} ({reason})", orig.ar_receipt_number),
                            input.performed_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ?1 WHERE id = ?2",
                        params![leg.amount_satang, shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                    linked_cm = Some(cm_id);
                }

                db.execute(
                    "INSERT INTO ar_payment_legs (
                       id, ar_payment_id, payment_method, amount_satang,
                       slip_trans_ref_hash, linked_cash_movement_id
                     ) VALUES (?1, ?2, ?3, ?4, NULL, ?5)",
                    params![
                        new_prefixed_id("ARLEGREV"),
                        rev_id,
                        enum_to_string(&leg.payment_method),
                        leg.amount_satang,
                        linked_cm,
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            // R2-M05: Release active slip locks for the reversed AR payment so the slip can be legitimately reused
            db.execute(
                "DELETE FROM ar_active_slip_locks WHERE ar_payment_id = ?1",
                params![orig.id],
            )
            .map_err(|e| e.to_string())?;

            for alloc in &orig.allocations {
                db.execute(
                    "INSERT INTO ar_payment_allocations (
                       ar_payment_id, ar_invoice_id, allocated_satang,
                       wht_share_satang, discount_share_satang
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        rev_id,
                        alloc.ar_invoice_id,
                        alloc.allocated_satang,
                        alloc.wht_share_satang,
                        alloc.discount_share_satang,
                    ],
                )
                .map_err(|e| e.to_string())?;

                let inv = self
                    .get_ar_invoice_by_id_on_db(db, &alloc.ar_invoice_id)?
                    .ok_or_else(|| "AR invoice missing during reversal".to_string())?;

                let next_paid = (inv.paid_satang - alloc.allocated_satang).max(0);
                let next_wht = (inv.wht_settled_satang - alloc.wht_share_satang).max(0);
                let next_disc = (inv.discount_settled_satang - alloc.discount_share_satang).max(0);
                let next_bal = (inv.billed_satang
                    - next_paid
                    - next_wht
                    - next_disc
                    - inv.credit_note_satang)
                    .max(0);
                let next_status = if inv.status == ArInvoiceStatus::Voided {
                    "VOIDED"
                } else if next_bal == 0 {
                    "PAID"
                } else if next_paid + next_wht + next_disc + inv.credit_note_satang > 0 {
                    "PARTIAL"
                } else {
                    "OPEN"
                };

                db.execute(
                    "UPDATE ar_invoices
                     SET paid_satang = ?1,
                         wht_settled_satang = ?2,
                         discount_settled_satang = ?3,
                         balance_satang = ?4,
                         status = ?5,
                         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                     WHERE id = ?6",
                    params![next_paid, next_wht, next_disc, next_bal, next_status, inv.id],
                )
                .map_err(|e| e.to_string())?;
            }

            // R1-H01: Reopen any SETTLED billing statements whose invoices now carry balance > 0
            self.sync_customer_ar_billing_statements_on_db(db, &orig.customer_id)?;

            self.get_ar_payment_by_id_on_db(db, &rev_id)?
                .ok_or_else(|| "Failed to load reversed AR payment".to_string())
        })
    }

    pub(crate) fn get_ar_billing_statement_by_id_on_db(
        &self,
        db: &Connection,
        statement_id: &str,
    ) -> Result<Option<ArBillingStatementDto>, String> {
        let header = db
            .query_row(
                "SELECT
                   bs.id, bs.statement_number, bs.outlet_id,
                   bs.customer_id, c.name, c.tax_id, c.billing_address,
                   bs.project_id, COALESCE(p.project_name, ''),
                   bs.issue_date_iso, bs.due_date_iso,
                   bs.total_balance_satang, bs.status, bs.notes, bs.created_by, bs.created_at
                 FROM ar_billing_statements bs
                 JOIN customers c ON c.id = bs.customer_id
                 LEFT JOIN customer_projects p ON p.id = bs.project_id
                 WHERE bs.id = ?1",
                params![statement_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, String>(14)?,
                        r.get::<_, String>(15)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(h) = header else {
            return Ok(None);
        };

        let mut stmt = db
            .prepare(
                "SELECT
                   si.ar_invoice_id, ai.invoice_number, so.receipt_number,
                   ai.due_date_iso, ai.billed_satang, si.snapshot_balance_satang, ai.balance_satang
                 FROM ar_billing_statement_items si
                 JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
                 JOIN sales_orders so ON so.id = ai.sales_order_id
                 WHERE si.statement_id = ?1
                 ORDER BY ai.due_date_iso ASC, ai.created_at ASC",
            )
            .map_err(|e| e.to_string())?;
        let item_rows = stmt
            .query_map(params![statement_id], |ir| {
                Ok(ArBillingStatementItemDto {
                    ar_invoice_id: ir.get(0)?,
                    invoice_number: ir.get(1)?,
                    sales_order_receipt_no: ir.get(2)?,
                    due_date_iso: ir.get(3)?,
                    billed_satang: ir.get(4)?,
                    snapshot_balance_satang: ir.get(5)?,
                    current_balance_satang: ir.get(6)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for ir in item_rows {
            items.push(ir.map_err(|e| e.to_string())?);
        }

        Ok(Some(ArBillingStatementDto {
            id: h.0,
            statement_number: h.1,
            outlet_id: h.2,
            customer_id: h.3,
            customer_name: h.4,
            customer_tax_id: h.5,
            customer_address: h.6,
            project_id: h.7,
            project_name: h.8,
            issue_date_iso: h.9,
            due_date_iso: h.10,
            total_balance_satang: h.11,
            status: parse_enum_str(&h.12).unwrap_or(ArStatementStatus::Issued),
            notes: h.13,
            created_by: h.14,
            created_at: h.15,
            items,
        }))
    }

    pub fn list_ar_billing_statements(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ArBillingStatementDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM ar_billing_statements
                     WHERE outlet_id = ?1 AND (?2 IS NULL OR customer_id = ?2)
                     ORDER BY created_at DESC, rowid DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, customer_id, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(s) = self.get_ar_billing_statement_by_id_on_db(db, &id)? {
                    out.push(s);
                }
            }
            Ok(out)
        })
    }

    pub fn create_ar_billing_statement(
        &self,
        input: CreateArBillingStatementInput,
    ) -> Result<ArBillingStatementDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let project_filter = input
            .project_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        self.pool.execute_write_immediate(|db| {
            let fiscal = self.get_fiscal_config_on_db(db)?;
            let customer = self
                .get_customer_by_id_on_db(db, input.customer_id.trim())?
                .ok_or_else(|| format!("HTTP 404 Customer not found: {}", input.customer_id))?;

            let target_ids: Vec<String> = if !input.ar_invoice_ids.is_empty() {
                input.ar_invoice_ids.clone()
            } else {
                let mut stmt = db
                    .prepare(
                        "SELECT id FROM ar_invoices
                         WHERE outlet_id = ?1
                           AND customer_id = ?2
                           AND (?3 IS NULL OR project_id = ?3)
                           AND status IN ('OPEN', 'PARTIAL')
                           AND balance_satang > 0
                         ORDER BY due_date_iso ASC, created_at ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(
                        params![outlet_id, customer.id, project_filter.as_deref()],
                        |r| r.get::<_, String>(0),
                    )
                    .map_err(|e| e.to_string())?;
                let mut collected = Vec::new();
                for row in rows {
                    collected.push(row.map_err(|e| e.to_string())?);
                }
                collected
            };

            let mut seen = HashSet::new();
            let mut selected_invoices = Vec::new();
            let mut total_balance_satang: Satang = 0;

            for raw_id in &target_ids {
                let iid = raw_id.trim();
                if iid.is_empty() || !seen.insert(iid.to_string()) {
                    continue;
                }
                let inv = self
                    .get_ar_invoice_by_id_on_db(db, iid)?
                    .ok_or_else(|| format!("HTTP 404 AR invoice not found: {iid}"))?;
                if inv.outlet_id != outlet_id {
                    return Err(format!(
                        "HTTP 403 Forbidden: AR invoice {} belongs to another outlet",
                        inv.invoice_number
                    ));
                }
                if inv.customer_id != customer.id {
                    return Err(format!(
                        "HTTP 400 AR invoice {} belongs to another customer",
                        inv.invoice_number
                    ));
                }
                if inv.status == ArInvoiceStatus::Voided || inv.balance_satang <= 0 {
                    return Err(format!(
                        "HTTP 409 AR invoice {} has zero open balance and cannot be billed",
                        inv.invoice_number
                    ));
                }
                total_balance_satang += inv.balance_satang;
                selected_invoices.push(inv);
            }

            if selected_invoices.is_empty() || total_balance_satang <= 0 {
                return Err("HTTP 400 ไม่มีใบแจ้งหนี้ที่มียอดคงค้างสำหรับวางบิล".to_string());
            }

            let compact = store_local_yyyymmdd(fiscal.country_code);
            let issue_date_iso = store_local_date_ymd(fiscal.country_code);
            let due_date_iso = input
                .due_date_iso
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| {
                    add_days_to_ymd(&issue_date_iso, customer.payment_term_days.max(1))
                });

            let statement_number = next_sequential_doc_number_on_db(
                db,
                "ar_billing_statements",
                "statement_number",
                "BL",
                &compact,
            )?;
            let statement_id = new_prefixed_id("BL");

            db.execute(
                "INSERT INTO ar_billing_statements (
                   id, statement_number, outlet_id, customer_id, project_id,
                   issue_date_iso, due_date_iso, total_balance_satang,
                   status, notes, created_by
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'ISSUED', ?9, ?10)",
                params![
                    statement_id,
                    statement_number,
                    outlet_id,
                    customer.id,
                    input.project_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    issue_date_iso,
                    due_date_iso,
                    total_balance_satang,
                    input.notes.as_deref().unwrap_or("").trim(),
                    input.created_by_user_id.trim(),
                ],
            )
            .map_err(|e| e.to_string())?;

            for inv in &selected_invoices {
                db.execute(
                    "INSERT INTO ar_billing_statement_items (
                       statement_id, ar_invoice_id, snapshot_balance_satang
                     ) VALUES (?1, ?2, ?3)",
                    params![statement_id, inv.id, inv.balance_satang],
                )
                .map_err(|e| e.to_string())?;
            }

            self.get_ar_billing_statement_by_id_on_db(db, &statement_id)?
                .ok_or_else(|| "Failed to load saved AR billing statement".to_string())
        })
    }

    pub fn update_ar_billing_statement_status(
        &self,
        input: UpdateArBillingStatementStatusInput,
    ) -> Result<ArBillingStatementDto, String> {
        self.pool.execute_write_immediate(|db| {
            let existing = self
                .get_ar_billing_statement_by_id_on_db(db, input.statement_id.trim())?
                .ok_or_else(|| {
                    format!(
                        "HTTP 404 AR billing statement not found: {}",
                        input.statement_id
                    )
                })?;
            if let Some(oid) = input.outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if existing.outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Statement {} belongs to another outlet",
                        existing.statement_number
                    ));
                }
            }
            db.execute(
                "UPDATE ar_billing_statements SET status = ?1 WHERE id = ?2",
                params![enum_to_string(&input.status), existing.id],
            )
            .map_err(|e| e.to_string())?;
            self.get_ar_billing_statement_by_id_on_db(db, &existing.id)?
                .ok_or_else(|| "Failed to reload billing statement".to_string())
        })
    }

    // ------------------------------------------------------------------------
    // 4. Partial Sales Returns & Credit Notes (`CN-YYYYMMDD-XXXX`)
    // ------------------------------------------------------------------------

    pub(crate) fn get_sales_return_by_id_on_db(
        &self,
        db: &Connection,
        sales_return_id: &str,
    ) -> Result<Option<SalesReturnDto>, String> {
        let header = db
            .query_row(
                "SELECT
                   sr.id, sr.credit_note_number, sr.entry_kind, sr.reversal_of_return_id,
                   EXISTS(SELECT 1 FROM sales_returns rev WHERE rev.reversal_of_return_id = sr.id),
                   sr.sales_order_id, so.receipt_number,
                   COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no),
                   sr.outlet_id, sr.terminal_id, sr.shift_id,
                   sr.customer_id, COALESCE(c.name, cm.customer_name_snapshot, ''),
                   sr.refund_method,
                   sr.gross_items_return_satang, sr.prorated_bill_discount_satang,
                   sr.restocking_fee_satang, sr.subtotal_refund_satang,
                   sr.tax_refund_satang, sr.total_refund_satang,
                   sr.reason, sr.linked_cash_movement_id,
                   sr.authorized_by_manager_id, sr.performed_by, sr.created_at
                 FROM sales_returns sr
                 JOIN sales_orders so ON so.id = sr.sales_order_id
                 LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                 LEFT JOIN customers c ON c.id = sr.customer_id
                 WHERE sr.id = ?1",
                params![sales_return_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, Option<String>>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, Satang>(14)?,
                        r.get::<_, Satang>(15)?,
                        r.get::<_, Satang>(16)?,
                        r.get::<_, Satang>(17)?,
                        r.get::<_, Satang>(18)?,
                        r.get::<_, Satang>(19)?,
                        r.get::<_, String>(20)?,
                        r.get::<_, Option<String>>(21)?,
                        r.get::<_, String>(22)?,
                        r.get::<_, String>(23)?,
                        r.get::<_, String>(24)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some(h) = header else {
            return Ok(None);
        };

        let mut stmt = db
            .prepare(
                "SELECT
                   sri.id, sri.sales_return_id, sri.sales_order_item_id, sri.variant_id,
                   v.sku, i.name, v.variant_name,
                   sri.sold_uom_name, sri.return_condition,
                   sri.returned_sold_qty_milli, sri.returned_base_qty_milli,
                   sri.gross_line_return_satang, sri.prorated_discount_satang,
                   sri.net_refund_line_satang, sri.restored_cogs_micro_baht
                 FROM sales_return_items sri
                 JOIN item_variants v ON v.id = sri.variant_id
                 JOIN items i ON i.id = v.item_id
                 WHERE sri.sales_return_id = ?1
                 ORDER BY sri.rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let item_rows = stmt
            .query_map(params![sales_return_id], |ir| {
                let cond_raw: String = ir.get(8)?;
                Ok(SalesReturnItemDto {
                    id: ir.get(0)?,
                    sales_return_id: ir.get(1)?,
                    sales_order_item_id: ir.get(2)?,
                    variant_id: ir.get(3)?,
                    sku: ir.get(4)?,
                    item_name: ir.get(5)?,
                    variant_name: ir.get(6)?,
                    sold_uom_name: ir.get(7)?,
                    return_condition: parse_enum_str(&cond_raw)
                        .unwrap_or(ReturnItemCondition::Resellable),
                    returned_sold_qty_milli: ir.get(9)?,
                    returned_base_qty_milli: ir.get(10)?,
                    gross_line_return_satang: ir.get(11)?,
                    prorated_discount_satang: ir.get(12)?,
                    net_refund_line_satang: ir.get(13)?,
                    restored_cogs_micro_baht: ir.get(14)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut items = Vec::new();
        for ir in item_rows {
            items.push(ir.map_err(|e| e.to_string())?);
        }

        Ok(Some(SalesReturnDto {
            id: h.0,
            credit_note_number: h.1,
            entry_kind: parse_enum_str(&h.2).unwrap_or(EntryKind::Original),
            reversal_of_return_id: h.3,
            is_reversed: h.4 == 1,
            sales_order_id: h.5,
            original_receipt_number: h.6,
            original_tax_invoice_no: h.7,
            outlet_id: h.8,
            terminal_id: h.9,
            shift_id: h.10,
            customer_id: h.11,
            customer_name: h.12,
            refund_method: parse_enum_str(&h.13).unwrap_or(SalesReturnRefundMethod::Cash),
            gross_items_return_satang: h.14,
            prorated_bill_discount_satang: h.15,
            restocking_fee_satang: h.16,
            subtotal_refund_satang: h.17,
            tax_refund_satang: h.18,
            total_refund_satang: h.19,
            reason: h.20,
            linked_cash_movement_id: h.21,
            authorized_by_manager_id: h.22,
            performed_by: h.23,
            created_at: h.24,
            items,
        }))
    }

    pub fn get_sales_return_by_id(
        &self,
        sales_return_id: &str,
    ) -> Result<Option<SalesReturnDto>, String> {
        self.pool
            .execute_read(|db| self.get_sales_return_by_id_on_db(db, sales_return_id))
    }

    pub fn list_sales_returns(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SalesReturnDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM sales_returns
                     WHERE outlet_id = ?1 AND (?2 IS NULL OR sales_order_id = ?2)
                     ORDER BY created_at DESC, rowid DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, sales_order_id, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for id_res in ids {
                let id = id_res.map_err(|e| e.to_string())?;
                if let Some(sr) = self.get_sales_return_by_id_on_db(db, &id)? {
                    out.push(sr);
                }
            }
            Ok(out)
        })
    }

    pub fn create_partial_sales_return(
        &self,
        input: CreatePartialSalesReturnInput,
    ) -> Result<SalesReturnDto, String> {
        if input.items.is_empty() {
            return Err("HTTP 400 กรุณาเลือกรายการสินค้าที่ต้องการคืนอย่างน้อย 1 รายการ".to_string());
        }
        let reason = input.reason.trim();
        if reason.is_empty() {
            return Err("HTTP 400 กรุณาระบุเหตุผลการรับคืนสินค้า/ออกใบลดหนี้".to_string());
        }
        let restocking_fee_satang = validate_non_neg(
            input.restocking_fee_satang.unwrap_or(0),
            "restockingFeeSatang",
        )?;
        let terminal_id = input
            .terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("POS-TERM-01")
            .to_string();

        self.pool.execute_write_immediate(|db| {
            let clean_idem = input
                .idempotency_key
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if let Some(idem) = clean_idem {
                let existing_id: Option<String> = db
                    .query_row(
                        "SELECT id FROM sales_returns WHERE idempotency_key = ?1",
                        params![idem],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(eid) = existing_id {
                    return self
                        .get_sales_return_by_id_on_db(db, &eid)?
                        .ok_or_else(|| "Failed to load idempotent sales return".to_string());
                }
            }

            let mgr_id = self.require_manager_or_owner_on_db(
                db,
                &input.authorized_by_manager_id,
                "อนุมัติรับคืนสินค้า / ออกใบลดหนี้ (CN)",
            )?;

            let so_row: Option<(
                String,
                String,
                String,
                String,
                String,
                Satang,
                Satang,
                Option<String>,
            )> = db
                .query_row(
                    "SELECT
                       so.id, so.receipt_number, so.outlet_id, so.status, so.tax_mode,
                       so.subtotal_satang, so.discount_satang, cm.customer_id
                     FROM sales_orders so
                     LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     WHERE so.id = ?1",
                    params![input.sales_order_id.trim()],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                            r.get(7)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let Some((
                sales_order_id,
                receipt_number,
                so_outlet_id,
                so_status,
                tax_mode_str,
                _so_subtotal_satang,
                so_discount_satang,
                customer_id,
            )) = so_row
            else {
                return Err(format!("HTTP 404 Sales order not found: {}", input.sales_order_id));
            };

            if let Some(oid) = input.outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if so_outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Sales order {receipt_number} belongs to {so_outlet_id}"
                    ));
                }
            }
            if so_status != "COMPLETED" {
                return Err(format!(
                    "HTTP 409 Cannot create credit note for sales order in status '{so_status}'"
                ));
            }

            let shift_id = self.require_active_open_shift_on_db(
                db,
                &so_outlet_id,
                &terminal_id,
                input.shift_id.as_deref(),
            )?;

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let tax_mode = parse_enum_str::<TaxMode>(&tax_mode_str).unwrap_or(TaxMode::Inclusive);

            // Load all ordered items & compute authoritative merchandise total of the order
            let mut soi_stmt = db
                .prepare(
                    "SELECT
                       soi.id, soi.variant_id, soi.quantity_milli, soi.line_total_satang,
                       COALESCE(um.sold_uom_name, i.unit_name),
                       COALESCE(um.sold_qty_milli, soi.quantity_milli),
                       COALESCE(um.conversion_factor_milli, 1000),
                       COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0),
                       COALESCE((
                         SELECT SUM(CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_sold_qty_milli ELSE sri.returned_sold_qty_milli END)
                         FROM sales_return_items sri
                         JOIN sales_returns sr ON sr.id = sri.sales_return_id
                         WHERE sri.sales_order_item_id = soi.id
                       ), 0),
                       COALESCE((
                         SELECT SUM(doi.delivered_sold_qty_milli)
                         FROM delivery_order_items doi
                         JOIN delivery_orders dord ON dord.id = doi.delivery_order_id
                         WHERE doi.sales_order_item_id = soi.id
                           AND dord.status != 'CANCELLED'
                       ), 0)
                     FROM sales_order_items soi
                     JOIN item_variants v ON v.id = soi.variant_id
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
                     LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                     WHERE soi.sales_order_id = ?2",
                )
                .map_err(|e| e.to_string())?;

            #[derive(Clone)]
            struct SoiInfo {
                id: String,
                variant_id: String,
                ordered_base_qty_milli: MilliUnit,
                line_total_satang: Satang,
                sold_uom_name: String,
                ordered_sold_qty_milli: MilliUnit,
                conversion_factor_milli: MilliUnit,
                current_mac_micro_baht: i64,
                already_returned_sold_qty_milli: MilliUnit,
                delivered_sold_qty_milli: MilliUnit,
            }

            let soi_rows = soi_stmt
                .query_map(params![so_outlet_id, sales_order_id], |r| {
                    Ok(SoiInfo {
                        id: r.get(0)?,
                        variant_id: r.get(1)?,
                        ordered_base_qty_milli: r.get(2)?,
                        line_total_satang: r.get(3)?,
                        sold_uom_name: r.get(4)?,
                        ordered_sold_qty_milli: r.get(5)?,
                        conversion_factor_milli: r.get(6)?,
                        current_mac_micro_baht: r.get(7)?,
                        already_returned_sold_qty_milli: r.get(8)?,
                        delivered_sold_qty_milli: r.get(9)?,
                    })
                })
                .map_err(|e| e.to_string())?;

            let has_delivery_tracking: bool = db
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM delivery_orders
                       WHERE sales_order_id = ?1 AND status != 'CANCELLED'
                     )",
                    params![sales_order_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                == 1;

            let mut soi_map: HashMap<String, SoiInfo> = HashMap::new();
            let mut order_merch_subtotal_satang: Satang = 0;
            for r in soi_rows {
                let info = r.map_err(|e| e.to_string())?;
                order_merch_subtotal_satang = order_merch_subtotal_satang
                    .checked_add(info.line_total_satang)
                    .ok_or_else(|| "HTTP 400 Order merchandise subtotal overflow".to_string())?;
                soi_map.insert(info.id.clone(), info);
            }

            // Historical weighted COGS per variant accumulated in Rust i128 (never SQLite 64-bit
            // multiplication, which overflows to IEEE-754 REAL on large LAK quantities/costs).
            let mut hist_cogs_map: HashMap<String, i64> = HashMap::new();
            {
                let mut accum: HashMap<String, (i128, i128)> = HashMap::new();
                let mut tx_stmt = db
                    .prepare(
                        "SELECT variant_id, quantity_change_milli, unit_cost_micro_baht
                         FROM inventory_transactions
                         WHERE reference_id = ?1
                           AND transaction_type IN ('SALE_DIRECT', 'SALE_BOM')
                           AND quantity_change_milli < 0",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = tx_stmt
                    .query_map(params![sales_order_id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let (vid, qty_chg, unit_cost) = r.map_err(|e| e.to_string())?;
                    let abs_q = qty_chg.unsigned_abs() as i128;
                    let cost_i128 = unit_cost.max(0) as i128;
                    let weighted = abs_q
                        .checked_mul(cost_i128)
                        .ok_or_else(|| "HTTP 400 Historical COGS multiplication overflow".to_string())?;
                    let entry = accum.entry(vid).or_insert((0, 0));
                    entry.0 = entry
                        .0
                        .checked_add(abs_q)
                        .ok_or_else(|| "HTTP 400 Historical quantity sum overflow".to_string())?;
                    entry.1 = entry
                        .1
                        .checked_add(weighted)
                        .ok_or_else(|| "HTTP 400 Historical weighted cost overflow".to_string())?;
                }
                for (vid, (sum_q, sum_cost_q)) in accum {
                    if sum_q > 0 {
                        let avg = round_div_to_i64(sum_cost_q, sum_q)
                            .map_err(|e| format!("HTTP 400 {e:?}"))?;
                        hist_cogs_map.insert(vid, avg.max(0));
                    }
                }
            }

            struct PrepReturnLine {
                soi: SoiInfo,
                condition: ReturnItemCondition,
                returned_sold_qty_milli: MilliUnit,
                returned_base_qty_milli: MilliUnit,
                gross_line_return_satang: Satang,
                prorated_discount_satang: Satang,
                net_refund_line_satang: Satang,
                restored_cogs_micro_baht: i64,
            }

            let mut seen_sois = HashSet::new();
            let mut prep_lines: Vec<PrepReturnLine> = Vec::with_capacity(input.items.len());
            let mut gross_items_return_satang: Satang = 0;

            for item in &input.items {
                let soi_id = item.sales_order_item_id.trim();
                if !seen_sois.insert(soi_id.to_string()) {
                    return Err(format!("HTTP 400 Duplicate salesOrderItemId in return: {soi_id}"));
                }
                if item.returned_sold_qty_milli <= 0 {
                    return Err("HTTP 400 items[].returnedSoldQtyMilli must be > 0".to_string());
                }
                let Some(soi) = soi_map.get(soi_id).cloned() else {
                    return Err(format!("HTTP 404 Sales order item not found: {soi_id}"));
                };

                let condition = item.return_condition.unwrap_or(ReturnItemCondition::Resellable);
                let already_ret = soi.already_returned_sold_qty_milli.max(0);
                let ordered_remaining = (soi.ordered_sold_qty_milli - already_ret).max(0);
                let remaining_returnable = if has_delivery_tracking
                    && condition == ReturnItemCondition::Resellable
                {
                    let delivered_remaining = (soi.delivered_sold_qty_milli - already_ret).max(0);
                    ordered_remaining.min(delivered_remaining)
                } else {
                    ordered_remaining
                };
                if item.returned_sold_qty_milli > remaining_returnable {
                    return Err(format!(
                        "HTTP 409 จำนวนรับคืน ({}) เกินยอดคงเหลือที่คืนได้ ({}) สำหรับรายการ {} (ส่งมอบแล้ว {})",
                        item.returned_sold_qty_milli,
                        remaining_returnable,
                        soi.id,
                        soi.delivered_sold_qty_milli
                    ));
                }

                let factor = if soi.conversion_factor_milli > 0 {
                    soi.conversion_factor_milli
                } else {
                    SCALE_MILLI as MilliUnit
                };
                let returned_base_qty_milli = if item.returned_sold_qty_milli == soi.ordered_sold_qty_milli
                {
                    soi.ordered_base_qty_milli
                } else {
                    convert_sold_pack_to_base_milli(item.returned_sold_qty_milli, factor)
                        .map_err(|e| format!("HTTP 400 {e:?}"))?
                };

                let gross_line = round_div_to_i64(
                    (soi.line_total_satang as i128) * (item.returned_sold_qty_milli as i128),
                    soi.ordered_sold_qty_milli.max(1) as i128,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?
                .max(0);

                let unit_cost_micro = hist_cogs_map
                    .get(&soi.variant_id)
                    .copied()
                    .unwrap_or(soi.current_mac_micro_baht)
                    .max(0);
                let restored_cogs = round_div_to_i64(
                    (unit_cost_micro as i128) * (returned_base_qty_milli as i128),
                    SCALE_MILLI,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?
                .max(0);

                gross_items_return_satang = gross_items_return_satang
                    .checked_add(gross_line)
                    .ok_or_else(|| "HTTP 400 Gross return total overflow".to_string())?;
                prep_lines.push(PrepReturnLine {
                    soi,
                    condition,
                    returned_sold_qty_milli: item.returned_sold_qty_milli,
                    returned_base_qty_milli,
                    gross_line_return_satang: gross_line,
                    prorated_discount_satang: 0,
                    net_refund_line_satang: gross_line,
                    restored_cogs_micro_baht: restored_cogs,
                });
            }

            let refund_calc = compute_prorated_return_refund(
                gross_items_return_satang,
                order_merch_subtotal_satang,
                so_discount_satang,
                restocking_fee_satang,
                fiscal.vat_rate_bps,
                tax_mode,
                fiscal.currency_code,
            )
            .map_err(|e| format!("HTTP 400 {e:?}"))?;

            if refund_calc.total_refund_satang <= 0 {
                return Err("HTTP 400 ยอดคืนเงินสุทธิต้องมากกว่า 0 หลังจากหักส่วนลดและค่าธรรมเนียม".to_string());
            }

            let caps: Vec<i64> = prep_lines
                .iter()
                .map(|l| l.gross_line_return_satang)
                .collect();
            let line_disc_shares =
                distribute_bounded_integer_shares(refund_calc.prorated_bill_discount_satang, &caps)?;
            for (pl, dsh) in prep_lines.iter_mut().zip(line_disc_shares) {
                pl.prorated_discount_satang = dsh;
                pl.net_refund_line_satang = (pl.gross_line_return_satang - dsh).max(0);
            }

            let mut linked_cash_movement_id: Option<String> = None;
            let compact = store_local_yyyymmdd(fiscal.country_code);
            let credit_note_number = next_sequential_doc_number_on_db(
                db,
                "sales_returns",
                "credit_note_number",
                "CN",
                &compact,
            )?;
            let sales_return_id = new_prefixed_id("CN");

            match input.refund_method {
                SalesReturnRefundMethod::Cash => {
                    let expected_cash: Satang = db
                        .query_row(
                            "SELECT expected_cash_satang FROM pos_shifts WHERE id = ?1",
                            params![shift_id],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if expected_cash < refund_calc.total_refund_satang {
                        return Err(format!(
                            "HTTP 409 เงินสดในลิ้นชักกะปัจจุบัน ({expected_cash}) ไม่เพียงพอสำหรับการคืนเงินสด ({})",
                            refund_calc.total_refund_satang
                        ));
                    }
                    let cm_id = new_prefixed_id("CDM-CN");
                    db.execute(
                        "INSERT INTO cash_drawer_movements (
                           id, shift_id, movement_type, amount_satang, reason, performed_by
                         ) VALUES (?1, ?2, 'PAID_OUT', ?3, ?4, ?5)",
                        params![
                            cm_id,
                            shift_id,
                            refund_calc.total_refund_satang,
                            format!("คืนเงินสดใบลดหนี้ {credit_note_number} ({reason})"),
                            input.performed_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ?1 WHERE id = ?2",
                        params![refund_calc.total_refund_satang, shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                    linked_cash_movement_id = Some(cm_id);
                }
                SalesReturnRefundMethod::ArCreditOffset => {
                    let ar_row: Option<(String, String, Satang, Satang, String)> = db
                        .query_row(
                            "SELECT id, customer_id, credit_note_satang, balance_satang, status
                             FROM ar_invoices WHERE sales_order_id = ?1",
                            params![sales_order_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    let Some((inv_id, inv_customer_id, cur_cn, cur_bal, inv_status)) = ar_row else {
                        return Err(format!(
                            "HTTP 404 บิล {receipt_number} ไม่พบรายการลูกหนี้ AR สำหรับหักกลบใบลดหนี้"
                        ));
                    };
                    if inv_status == "VOIDED" {
                        return Err("HTTP 409 บิลลูกหนี้ AR ถูกยกเลิกแล้ว".to_string());
                    }
                    if refund_calc.total_refund_satang > cur_bal {
                        return Err(format!(
                            "HTTP 409 ยอดหักกลบใบลดหนี้ ({}) มากกว่ายอดลูกหนี้คงค้างของบิล ({cur_bal})",
                            refund_calc.total_refund_satang
                        ));
                    }
                    let next_cn = cur_cn + refund_calc.total_refund_satang;
                    let next_bal = cur_bal - refund_calc.total_refund_satang;
                    let next_status = if next_bal == 0 {
                        "PAID"
                    } else {
                        "PARTIAL"
                    };
                    db.execute(
                        "UPDATE ar_invoices
                         SET credit_note_satang = ?1, balance_satang = ?2, status = ?3,
                             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE id = ?4",
                        params![next_cn, next_bal, next_status, inv_id],
                    )
                    .map_err(|e| e.to_string())?;
                    // R1-H01: Auto-settle customer's billing statements when CN AR offset zeroes balances
                    self.sync_customer_ar_billing_statements_on_db(db, &inv_customer_id)?;
                }
                SalesReturnRefundMethod::BankTransfer => {}
            }

            db.execute(
                "INSERT INTO sales_returns (
                   id, credit_note_number, entry_kind, reversal_of_return_id,
                   sales_order_id, outlet_id, terminal_id, shift_id, customer_id,
                   refund_method, gross_items_return_satang, prorated_bill_discount_satang,
                   restocking_fee_satang, subtotal_refund_satang, tax_refund_satang, total_refund_satang,
                   reason, linked_cash_movement_id, authorized_by_manager_id, performed_by, idempotency_key
                 ) VALUES (?1, ?2, 'ORIGINAL', NULL, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                params![
                    sales_return_id,
                    credit_note_number,
                    sales_order_id,
                    so_outlet_id,
                    terminal_id,
                    shift_id,
                    customer_id,
                    enum_to_string(&input.refund_method),
                    refund_calc.gross_items_return_satang,
                    refund_calc.prorated_bill_discount_satang,
                    refund_calc.restocking_fee_satang,
                    refund_calc.subtotal_refund_satang,
                    refund_calc.tax_refund_satang,
                    refund_calc.total_refund_satang,
                    reason,
                    linked_cash_movement_id,
                    mgr_id,
                    input.performed_by_user_id.trim(),
                    clean_idem,
                ],
            )
            .map_err(|e| e.to_string())?;

            for pl in &prep_lines {
                db.execute(
                    "INSERT INTO sales_return_items (
                       id, sales_return_id, sales_order_item_id, variant_id,
                       sold_uom_name, return_condition,
                       returned_sold_qty_milli, returned_base_qty_milli,
                       gross_line_return_satang, prorated_discount_satang,
                       net_refund_line_satang, restored_cogs_micro_baht
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        new_prefixed_id("SRI"),
                        sales_return_id,
                        pl.soi.id,
                        pl.soi.variant_id,
                        pl.soi.sold_uom_name,
                        enum_to_string(&pl.condition),
                        pl.returned_sold_qty_milli,
                        pl.returned_base_qty_milli,
                        pl.gross_line_return_satang,
                        pl.prorated_discount_satang,
                        pl.net_refund_line_satang,
                        pl.restored_cogs_micro_baht,
                    ],
                )
                .map_err(|e| e.to_string())?;

                if pl.condition == ReturnItemCondition::Resellable {
                    db.execute(
                        "INSERT OR IGNORE INTO inventory_levels (
                           id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht
                         ) VALUES (?1, ?2, ?3, 0, ?4)",
                        params![
                            new_prefixed_id("INV"),
                            so_outlet_id,
                            pl.soi.variant_id,
                            pl.soi.current_mac_micro_baht
                        ],
                    )
                    .map_err(|e| e.to_string())?;

                    let (stock_before, mac_micro): (MilliUnit, i64) = db
                        .query_row(
                            "SELECT in_stock_milli, average_cost_micro_baht
                             FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                            params![so_outlet_id, pl.soi.variant_id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .map_err(|e| e.to_string())?;
                    let stock_after = stock_before + pl.returned_base_qty_milli;
                    let unit_cost_micro = round_div_to_i64(
                        (pl.restored_cogs_micro_baht as i128) * SCALE_MILLI,
                        pl.returned_base_qty_milli.max(1) as i128,
                    )
                    .unwrap_or(mac_micro)
                    .max(0);

                    db.execute(
                        "UPDATE inventory_levels
                         SET in_stock_milli = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?2 AND variant_id = ?3",
                        params![stock_after, so_outlet_id, pl.soi.variant_id],
                    )
                    .map_err(|e| e.to_string())?;

                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'VOID_RETURN', ?4, ?5, ?6, ?7, 'CREDIT_NOTE', ?8, ?9)",
                        params![
                            new_prefixed_id("TX"),
                            so_outlet_id,
                            pl.soi.variant_id,
                            pl.returned_base_qty_milli,
                            stock_before,
                            stock_after,
                            unit_cost_micro,
                            sales_return_id,
                            input.performed_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            self.get_sales_return_by_id_on_db(db, &sales_return_id)?
                .ok_or_else(|| "Failed to load saved sales return".to_string())
        })
    }

    pub fn reverse_sales_return(
        &self,
        input: ReverseSalesReturnInput,
    ) -> Result<SalesReturnDto, String> {
        let reason = input.reason.trim();
        if reason.is_empty() {
            return Err("HTTP 400 กรุณาระบุเหตุผลการยกเลิกใบลดหนี้".to_string());
        }
        let terminal_id = input
            .terminal_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("POS-TERM-01")
            .to_string();

        self.pool.execute_write_immediate(|db| {
            let mgr_id = self.require_manager_or_owner_on_db(
                db,
                &input.authorized_by_manager_id,
                "ยกเลิกใบลดหนี้ (Credit Note Reversal)",
            )?;

            let orig = self
                .get_sales_return_by_id_on_db(db, input.sales_return_id.trim())?
                .ok_or_else(|| {
                    format!("HTTP 404 Sales return not found: {}", input.sales_return_id)
                })?;

            if let Some(oid) = input.outlet_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                if orig.outlet_id != oid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Credit note {} belongs to another outlet",
                        orig.credit_note_number
                    ));
                }
            }
            if orig.entry_kind != EntryKind::Original {
                return Err("HTTP 409 Cannot reverse a REVERSAL credit note".to_string());
            }
            if orig.is_reversed {
                return Err(format!(
                    "HTTP 409 Credit note {} has already been reversed",
                    orig.credit_note_number
                ));
            }

            let shift_id = self.require_active_open_shift_on_db(
                db,
                &orig.outlet_id,
                &terminal_id,
                input.shift_id.as_deref(),
            )?;

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let compact = store_local_yyyymmdd(fiscal.country_code);
            let rev_cn_number = next_sequential_doc_number_on_db(
                db,
                "sales_returns",
                "credit_note_number",
                "CN-REV",
                &compact,
            )?;
            let rev_id = new_prefixed_id("CNREV");

            let mut linked_cm_id: Option<String> = None;
            match orig.refund_method {
                SalesReturnRefundMethod::Cash => {
                    let cm_id = new_prefixed_id("CDM-CNREV");
                    db.execute(
                        "INSERT INTO cash_drawer_movements (
                           id, shift_id, movement_type, amount_satang, reason, performed_by
                         ) VALUES (?1, ?2, 'PAID_IN', ?3, ?4, ?5)",
                        params![
                            cm_id,
                            shift_id,
                            orig.total_refund_satang,
                            format!("รับคืนเงินสดยกเลิกใบลดหนี้ {} ({reason})", orig.credit_note_number),
                            input.performed_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ?1 WHERE id = ?2",
                        params![orig.total_refund_satang, shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                    linked_cm_id = Some(cm_id);
                }
                SalesReturnRefundMethod::ArCreditOffset => {
                    let ar_row: Option<(
                        String,
                        String,
                        Satang,
                        Satang,
                        Satang,
                        Satang,
                        Satang,
                        Satang,
                        String,
                    )> = db
                        .query_row(
                            "SELECT id, customer_id, billed_satang, paid_satang, wht_settled_satang,
                                    discount_settled_satang, credit_note_satang, balance_satang, status
                             FROM ar_invoices WHERE sales_order_id = ?1",
                            params![orig.sales_order_id],
                            |r| {
                                Ok((
                                    r.get(0)?,
                                    r.get(1)?,
                                    r.get(2)?,
                                    r.get(3)?,
                                    r.get(4)?,
                                    r.get(5)?,
                                    r.get(6)?,
                                    r.get(7)?,
                                    r.get(8)?,
                                ))
                            },
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if let Some((
                        inv_id,
                        inv_customer_id,
                        billed,
                        paid,
                        wht,
                        disc,
                        cur_cn,
                        _cur_bal,
                        cur_status,
                    )) = ar_row
                    {
                        let next_cn = (cur_cn - orig.total_refund_satang).max(0);
                        let next_bal = (billed - paid - wht - disc - next_cn).max(0);
                        let next_status = if cur_status == "VOIDED" {
                            "VOIDED"
                        } else if next_bal == 0 {
                            "PAID"
                        } else if paid + wht + disc + next_cn > 0 {
                            "PARTIAL"
                        } else {
                            "OPEN"
                        };
                        db.execute(
                            "UPDATE ar_invoices
                             SET credit_note_satang = ?1, balance_satang = ?2, status = ?3,
                                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                             WHERE id = ?4",
                            params![next_cn, next_bal, next_status, inv_id],
                        )
                        .map_err(|e| e.to_string())?;
                        // R1-H01: Reopen customer's billing statements when CN reversal restores AR balance > 0
                        self.sync_customer_ar_billing_statements_on_db(db, &inv_customer_id)?;
                    }
                }
                SalesReturnRefundMethod::BankTransfer => {}
            }

            db.execute(
                "INSERT INTO sales_returns (
                   id, credit_note_number, entry_kind, reversal_of_return_id,
                   sales_order_id, outlet_id, terminal_id, shift_id, customer_id,
                   refund_method, gross_items_return_satang, prorated_bill_discount_satang,
                   restocking_fee_satang, subtotal_refund_satang, tax_refund_satang, total_refund_satang,
                   reason, linked_cash_movement_id, authorized_by_manager_id, performed_by
                 ) VALUES (?1, ?2, 'REVERSAL', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                params![
                    rev_id,
                    rev_cn_number,
                    orig.id,
                    orig.sales_order_id,
                    orig.outlet_id,
                    terminal_id,
                    shift_id,
                    orig.customer_id,
                    enum_to_string(&orig.refund_method),
                    orig.gross_items_return_satang,
                    orig.prorated_bill_discount_satang,
                    orig.restocking_fee_satang,
                    orig.subtotal_refund_satang,
                    orig.tax_refund_satang,
                    orig.total_refund_satang,
                    format!("[REVERSAL of {}] {reason}", orig.credit_note_number),
                    linked_cm_id,
                    mgr_id,
                    input.performed_by_user_id.trim(),
                ],
            )
            .map_err(|e| e.to_string())?;

            for item in &orig.items {
                db.execute(
                    "INSERT INTO sales_return_items (
                       id, sales_return_id, sales_order_item_id, variant_id,
                       sold_uom_name, return_condition,
                       returned_sold_qty_milli, returned_base_qty_milli,
                       gross_line_return_satang, prorated_discount_satang,
                       net_refund_line_satang, restored_cogs_micro_baht
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                    params![
                        new_prefixed_id("SRIREV"),
                        rev_id,
                        item.sales_order_item_id,
                        item.variant_id,
                        item.sold_uom_name,
                        enum_to_string(&item.return_condition),
                        item.returned_sold_qty_milli,
                        item.returned_base_qty_milli,
                        item.gross_line_return_satang,
                        item.prorated_discount_satang,
                        item.net_refund_line_satang,
                        item.restored_cogs_micro_baht,
                    ],
                )
                .map_err(|e| e.to_string())?;

                if item.return_condition == ReturnItemCondition::Resellable {
                    let (stock_before, mac_micro): (MilliUnit, i64) = db
                        .query_row(
                            "SELECT in_stock_milli, average_cost_micro_baht
                             FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                            params![orig.outlet_id, item.variant_id],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .map_err(|e| e.to_string())?;
                    if stock_before < item.returned_base_qty_milli {
                        return Err(format!(
                            "HTTP 409 สต็อกคงเหลือของ {} ({stock_before}) ไม่พอตัดกลับจากการยกเลิกใบลดหนี้ ({})",
                            item.sku, item.returned_base_qty_milli
                        ));
                    }
                    let stock_after = stock_before - item.returned_base_qty_milli;
                    let unit_cost_micro = round_div_to_i64(
                        (item.restored_cogs_micro_baht as i128) * SCALE_MILLI,
                        item.returned_base_qty_milli.max(1) as i128,
                    )
                    .unwrap_or(mac_micro)
                    .max(0);

                    db.execute(
                        "UPDATE inventory_levels
                         SET in_stock_milli = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?2 AND variant_id = ?3",
                        params![stock_after, orig.outlet_id, item.variant_id],
                    )
                    .map_err(|e| e.to_string())?;

                    // Use 'SALE_DIRECT' to satisfy 0001 inventory_transactions.transaction_type CHECK constraint
                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'SALE_DIRECT', ?4, ?5, ?6, ?7, 'CREDIT_NOTE_REVERSAL', ?8, ?9)",
                        params![
                            new_prefixed_id("TX"),
                            orig.outlet_id,
                            item.variant_id,
                            -item.returned_base_qty_milli,
                            stock_before,
                            stock_after,
                            unit_cost_micro,
                            rev_id,
                            input.performed_by_user_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            self.get_sales_return_by_id_on_db(db, &rev_id)?
                .ok_or_else(|| "Failed to load reversed sales return".to_string())
        })
    }
}
