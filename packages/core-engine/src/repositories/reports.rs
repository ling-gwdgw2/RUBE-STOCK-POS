//! Financial, Shift Z-Report, ABB/Credit Note Sales Tax, AR Aging,
//! Inventory Valuation & Menu Gross Margin Reports (`reports.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/reports-domain.ts`.

use super::{
    diff_days_ymd, parse_enum_str, store_local_date_ymd, CoreEngine,
};
use crate::domains::math_i128::round_div_to_i64;
use crate::repositories::types::{
    AbbInvoiceLineDto, AbbSalesTaxReportDto, InventoryValuationLineDto,
    InventoryValuationReportDto, MenuGrossMarginLineDto, MenuGrossMarginReportDto,
    ReportDateRangeFilter, ShiftZReportDto,
};
use rube_shared_contracts::construction::{ArAgingCustomerRowDto, ArAgingReportDto};
use rube_shared_contracts::currency::{
    local_date_bound_to_utc_iso, ForeignTenderCurrencyCode, FxCashTenderDetailDto,
    ShiftFxCashSummaryDto,
};
use rube_shared_contracts::fixed_point::{Satang, SCALE_BASIS_POINTS};
use rube_shared_contracts::ipc_commands::{BusinessProfile, ShiftStatus};
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::HashMap;

fn is_valid_ymd(raw: &str) -> bool {
    let b = raw.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

fn normalize_date_bound(raw: Option<&str>) -> Option<String> {
    let t = raw?.trim();
    if is_valid_ymd(t) {
        Some(t.to_string())
    } else {
        None
    }
}

fn prorate_order_discount_satang(
    order_discount_satang: Satang,
    line_totals: &[Satang],
) -> Vec<Satang> {
    if order_discount_satang <= 0 || line_totals.is_empty() {
        return vec![0; line_totals.len()];
    }
    let sum_lines: i128 = line_totals.iter().map(|&v| v.max(0) as i128).sum();
    if sum_lines <= 0 {
        return vec![0; line_totals.len()];
    }
    let eff_discount = (order_discount_satang as i128).min(sum_lines);
    let mut shares = vec![0i128; line_totals.len()];
    let mut remainders: Vec<(usize, i128)> = Vec::with_capacity(line_totals.len());

    let mut allocated_sum = 0i128;
    for (idx, &val) in line_totals.iter().enumerate() {
        let line_amt = val.max(0) as i128;
        let prod = eff_discount * line_amt;
        let q = prod / sum_lines;
        let r = prod % sum_lines;
        shares[idx] = q;
        allocated_sum += q;
        remainders.push((idx, r));
    }

    let mut rem = eff_discount - allocated_sum;
    if rem > 0 {
        remainders.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        for (idx, _) in remainders {
            if rem <= 0 {
                break;
            }
            shares[idx] += 1;
            rem -= 1;
        }
    }
    shares.into_iter().map(|s| s as Satang).collect()
}

impl CoreEngine {
    fn read_closed_shift_z_report_snapshot_on_db(
        &self,
        db: &Connection,
        shift_id: &str,
    ) -> Result<Option<ShiftZReportDto>, String> {
        let cfg_key = format!("z_report_snapshot_{shift_id}");
        let row: Option<(String, i64, Option<String>)> = db
            .query_row(
                "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?1",
                params![cfg_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((value, is_protected, sig_opt)) = row else {
            return Ok(None);
        };
        if is_protected == 1 {
            let Some(sig_hex) = sig_opt.as_deref() else {
                return Err(format!(
                    "Security Tamper Alert: Missing HMAC-SHA256 signature on '{cfg_key}'"
                ));
            };
            if !self.verify_protected_config_hmac_hex(&cfg_key, &value, sig_hex) {
                return Err(format!(
                    "Security Tamper Alert: Z-Report snapshot HMAC verification failed for '{cfg_key}'"
                ));
            }
        }
        Ok(serde_json::from_str::<ShiftZReportDto>(&value).ok())
    }

    pub(crate) fn save_closed_shift_z_report_snapshot_on_db(
        &self,
        db: &Connection,
        shift_id: &str,
        actor_user_id: &str,
    ) -> Result<ShiftZReportDto, String> {
        let snapshot = self.compute_shift_z_report_on_db(db, shift_id, true)?;
        let cfg_key = format!("z_report_snapshot_{shift_id}");
        let serialized = serde_json::to_string(&snapshot).map_err(|e| e.to_string())?;
        self.upsert_protected_store_config_on_db(db, &cfg_key, &serialized, actor_user_id)?;
        Ok(snapshot)
    }

    pub(crate) fn compute_shift_z_report_on_db(
        &self,
        db: &Connection,
        shift_id: &str,
        skip_snapshot_lookup: bool,
    ) -> Result<ShiftZReportDto, String> {
        let shift_row: Option<(
            String,
            String,
            String,
            String,
            String,
            Satang,
            Satang,
            Option<Satang>,
            Option<Satang>,
            String,
            Option<String>,
        )> = db
            .query_row(
                "SELECT id, shift_number, outlet_id, terminal_id, status,
                        opening_cash_satang, expected_cash_satang, counted_cash_satang,
                        cash_variance_satang, opened_at, closed_at
                 FROM pos_shifts WHERE id = ?1",
                params![shift_id],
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
                        r.get(9)?,
                        r.get(10)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let Some((
            id,
            shift_number,
            outlet_id,
            terminal_id,
            status_str,
            opening_cash_satang,
            expected_cash_satang,
            counted_cash_satang,
            cash_variance_satang,
            opened_at,
            closed_at,
        )) = shift_row
        else {
            return Err(format!("HTTP 404 Shift not found: {shift_id}"));
        };

        let status = parse_enum_str::<ShiftStatus>(&status_str).unwrap_or(ShiftStatus::Open);
        if status == ShiftStatus::Closed && !skip_snapshot_lookup {
            if let Some(snap) = self.read_closed_shift_z_report_snapshot_on_db(db, shift_id)? {
                return Ok(snap);
            }
        }

        let (
            completed_orders_count,
            voided_orders_count,
            voided_total_satang,
            gross_sales_satang,
            discount_total_satang,
            vat_total_satang,
            net_sales_total_satang,
        ): (i64, i64, Satang, Satang, Satang, Satang, Satang) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ?1 IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?1) THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'VOIDED' AND (?1 IS NULL OR voided_at IS NULL OR voided_at <= ?1) THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'VOIDED' AND (?1 IS NULL OR voided_at IS NULL OR voided_at <= ?1) THEN total_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ?1 IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?1) THEN subtotal_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ?1 IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?1) THEN discount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ?1 IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?1) THEN tax_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ?1 IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?1) THEN total_satang ELSE 0 END), 0)
                 FROM sales_orders
                 WHERE shift_id = ?2 AND id NOT LIKE 'SO-QRKDS-%'",
                params![closed_at, shift_id],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;

        let (
            cash_sales_satang,
            prompt_pay_qr_sales_satang,
            card_sales_satang,
            voucher_sales_satang,
        ): (Satang, Satang, Satang, Satang) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN pt.payment_method = 'CASH' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?1 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?1)) THEN pt.amount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN pt.payment_method = 'PROMPTPAY_QR' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?1 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?1)) THEN pt.amount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN pt.payment_method = 'CARD' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?1 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?1)) THEN pt.amount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN pt.payment_method = 'VOUCHER' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?1 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?1)) THEN pt.amount_satang ELSE 0 END), 0)
                 FROM payment_transactions pt
                 JOIN sales_orders so ON so.id = pt.sales_order_id
                 WHERE so.shift_id = ?2",
                params![closed_at, shift_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        let (paid_in_satang, paid_out_satang, cash_drop_satang): (Satang, Satang, Satang) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN movement_type = 'PAID_IN' THEN amount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN movement_type = 'PAID_OUT' THEN amount_satang ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN movement_type = 'CASH_DROP' THEN amount_satang ELSE 0 END), 0)
                 FROM cash_drawer_movements
                 WHERE shift_id = ?1",
                params![shift_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?;

        let ar_billed_in_shift_satang: Satang = db
            .query_row(
                "SELECT COALESCE(SUM(
                   MAX(0, so.total_satang - COALESCE((SELECT SUM(pt.amount_satang) FROM payment_transactions pt WHERE pt.sales_order_id = so.id), 0))
                 ), 0)
                 FROM ar_invoices ai
                 JOIN sales_orders so ON so.id = ai.sales_order_id
                 WHERE so.shift_id = ?1
                   AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?2 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?2))",
                params![shift_id, closed_at],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let (ar_collected_cash_satang, ar_collected_non_cash_satang): (Satang, Satang) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN apl.payment_method = 'CASH' THEN (CASE WHEN ap.entry_kind = 'REVERSAL' THEN -apl.amount_satang ELSE apl.amount_satang END) ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN apl.payment_method != 'CASH' THEN (CASE WHEN ap.entry_kind = 'REVERSAL' THEN -apl.amount_satang ELSE apl.amount_satang END) ELSE 0 END), 0)
                 FROM ar_payment_legs apl
                 JOIN ar_payments ap ON ap.id = apl.ar_payment_id
                 WHERE ap.shift_id = ?1",
                params![shift_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let ar_wht_deducted_satang: Satang = db
            .query_row(
                "SELECT COALESCE(SUM(CASE WHEN entry_kind = 'REVERSAL' THEN -wht_deducted_satang ELSE wht_deducted_satang END), 0)
                 FROM ar_payments WHERE shift_id = ?1",
                params![shift_id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;

        let (credit_note_cash_refund_satang, credit_note_non_cash_refund_satang): (Satang, Satang) = db
            .query_row(
                "SELECT
                   COALESCE(SUM(CASE WHEN refund_method = 'CASH' THEN (CASE WHEN entry_kind = 'REVERSAL' THEN -total_refund_satang ELSE total_refund_satang END) ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN refund_method != 'CASH' THEN (CASE WHEN entry_kind = 'REVERSAL' THEN -total_refund_satang ELSE total_refund_satang END) ELSE 0 END), 0)
                 FROM sales_returns WHERE shift_id = ?1",
                params![shift_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())?;

        let fx_summary = self.compute_shift_fx_cash_summary_on_db(
            db,
            shift_id,
            closed_at.as_deref(),
            expected_cash_satang,
        )?;

        Ok(ShiftZReportDto {
            shift_id: id,
            shift_number,
            outlet_id,
            terminal_id,
            status,
            opened_at,
            closed_at,
            opening_cash_satang,
            cash_sales_satang,
            prompt_pay_qr_sales_satang,
            card_sales_satang,
            voucher_sales_satang,
            paid_in_satang,
            paid_out_satang,
            cash_drop_satang,
            voided_orders_count,
            voided_total_satang,
            completed_orders_count,
            gross_sales_satang,
            discount_total_satang,
            net_before_tax_satang: net_sales_total_satang - vat_total_satang,
            vat_total_satang,
            net_sales_total_satang,
            expected_cash_satang,
            counted_cash_satang,
            cash_variance_satang,
            ar_billed_in_shift_satang: Some(ar_billed_in_shift_satang),
            ar_collected_cash_satang: Some(ar_collected_cash_satang),
            ar_collected_non_cash_satang: Some(ar_collected_non_cash_satang),
            ar_wht_deducted_satang: Some(ar_wht_deducted_satang),
            credit_note_cash_refund_satang: Some(credit_note_cash_refund_satang),
            credit_note_non_cash_refund_satang: Some(credit_note_non_cash_refund_satang),
            fx_cash_summary: Some(fx_summary),
        })
    }

    pub(crate) fn compute_shift_fx_cash_summary_on_db(
        &self,
        db: &Connection,
        shift_id: &str,
        closed_at: Option<&str>,
        expected_cash_satang: Satang,
    ) -> Result<ShiftFxCashSummaryDto, String> {
        let mut fx_transactions_count = 0i64;
        let mut thb_collected_satang = 0i64;
        let mut thb_equivalent_base_satang = 0i64;
        let mut usd_collected_satang = 0i64;
        let mut usd_equivalent_base_satang = 0i64;
        {
            let mut fx_stmt = db
                .prepare(
                    "SELECT sal.new_value_redacted
                     FROM security_audit_logs sal
                     JOIN sales_orders so ON so.id = sal.target_key
                     WHERE sal.event_type = 'FX_CASH_TENDER'
                       AND sal.old_value_redacted = ?1
                       AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ?2 IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?2))",
                )
                .map_err(|e| e.to_string())?;
            let rows = fx_stmt
                .query_map(params![shift_id, closed_at], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            for r in rows {
                if let Ok(json) = r {
                    if let Ok(detail) = serde_json::from_str::<FxCashTenderDetailDto>(&json) {
                        match detail.currency {
                            ForeignTenderCurrencyCode::Thb => {
                                fx_transactions_count += 1;
                                thb_collected_satang += detail.foreign_amount_satang;
                                thb_equivalent_base_satang += detail.equivalent_base_satang;
                            }
                            ForeignTenderCurrencyCode::Usd => {
                                fx_transactions_count += 1;
                                usd_collected_satang += detail.foreign_amount_satang;
                                usd_equivalent_base_satang += detail.equivalent_base_satang;
                            }
                        }
                    }
                }
            }
        }
        let total_foreign_equivalent_base_satang =
            thb_equivalent_base_satang + usd_equivalent_base_satang;
        Ok(ShiftFxCashSummaryDto {
            fx_transactions_count,
            thb_collected_satang,
            thb_equivalent_base_satang,
            usd_collected_satang,
            usd_equivalent_base_satang,
            total_foreign_equivalent_base_satang,
            expected_native_base_cash_in_drawer_satang: expected_cash_satang
                - total_foreign_equivalent_base_satang,
        })
    }

    pub fn generate_shift_z_report(&self, shift_id: &str) -> Result<ShiftZReportDto, String> {
        self.pool
            .execute_read(|db| self.compute_shift_z_report_on_db(db, shift_id, false))
    }

    pub fn generate_abb_sales_tax_report(
        &self,
        outlet_id: &str,
        date_range: Option<&ReportDateRangeFilter>,
    ) -> Result<AbbSalesTaxReportDto, String> {
        let start_bound = normalize_date_bound(date_range.and_then(|r| r.start_date.as_deref()));
        let end_bound = normalize_date_bound(date_range.and_then(|r| r.end_date.as_deref()));
        let start_utc = start_bound
            .as_deref()
            .and_then(|s| local_date_bound_to_utc_iso(s, false));
        let end_utc = end_bound
            .as_deref()
            .and_then(|e| local_date_bound_to_utc_iso(e, true));

        self.pool.execute_read(|db| {
            let mut active_invoice_count = 0i64;
            let mut voided_invoice_count = 0i64;
            let mut total_net_before_tax_satang = 0i64;
            let mut total_exempt_delivery_satang = 0i64;
            let mut total_vat_satang = 0i64;
            let mut total_gross_amount_satang = 0i64;
            let mut invoices: Vec<AbbInvoiceLineDto> = Vec::new();

            let mut stmt = db
                .prepare(
                    "SELECT
                       so.id,
                       COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no, so.receipt_number),
                       so.receipt_number,
                       so.order_type,
                       so.tax_mode,
                       so.status,
                       so.subtotal_satang,
                       so.discount_satang,
                       so.tax_satang,
                       so.total_satang,
                       so.created_at,
                       COALESCE(cm.document_type, 'ABB_RECEIPT'),
                       COALESCE(cm.delivery_fee_satang, 0),
                       COALESCE(cm.delivery_fee_taxable, 0),
                       COALESCE(cm.customer_name_snapshot, ''),
                       COALESCE(cm.customer_tax_id_snapshot, ''),
                       COALESCE(cm.customer_branch_code_snapshot, '00000')
                     FROM sales_orders so
                     LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     WHERE so.outlet_id = ?1
                       AND so.status != 'OPEN'
                       AND so.id NOT LIKE 'SO-QRKDS-%'
                       AND (?2 IS NULL OR so.created_at >= ?2)
                       AND (?3 IS NULL OR so.created_at <= ?3)
                     ORDER BY so.created_at ASC, so.id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id, start_utc, end_utc], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, Satang>(6)?,
                        r.get::<_, Satang>(7)?,
                        r.get::<_, Satang>(8)?,
                        r.get::<_, Satang>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, Satang>(12)?,
                        r.get::<_, i64>(13)? == 1,
                        r.get::<_, String>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, String>(16)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                let (
                    sales_order_id,
                    abb_tax_invoice_no,
                    receipt_number,
                    order_type,
                    tax_mode,
                    status,
                    subtotal_satang,
                    discount_satang,
                    tax_satang,
                    total_satang,
                    created_at,
                    document_type,
                    delivery_fee_satang,
                    delivery_fee_taxable,
                    cust_name,
                    cust_tax_id,
                    cust_branch,
                ) = row.map_err(|e| e.to_string())?;

                let exempt_delivery = if delivery_fee_satang > 0 && !delivery_fee_taxable {
                    delivery_fee_satang.min((total_satang - tax_satang).max(0))
                } else {
                    0
                };
                let net_before_tax_satang = (total_satang - tax_satang - exempt_delivery).max(0);

                if status == "COMPLETED" {
                    active_invoice_count += 1;
                    total_net_before_tax_satang += net_before_tax_satang;
                    total_exempt_delivery_satang += exempt_delivery;
                    total_vat_satang += tax_satang;
                    total_gross_amount_satang += total_satang;
                } else if status == "VOIDED" {
                    voided_invoice_count += 1;
                }

                let doc_kind = if document_type == "FULL_TAX_INVOICE" {
                    "FULL_TAX_INVOICE".to_string()
                } else {
                    "ABB".to_string()
                };
                invoices.push(AbbInvoiceLineDto {
                    sales_order_id,
                    abb_tax_invoice_no,
                    receipt_number,
                    order_type,
                    tax_mode,
                    status,
                    subtotal_satang,
                    discount_satang,
                    net_before_tax_satang,
                    exempt_delivery_satang: if exempt_delivery > 0 {
                        Some(exempt_delivery)
                    } else {
                        None
                    },
                    tax_satang,
                    total_satang,
                    created_at,
                    doc_kind: Some(doc_kind),
                    customer_name: if cust_name.is_empty() {
                        None
                    } else {
                        Some(cust_name)
                    },
                    customer_tax_id: if cust_tax_id.is_empty() {
                        None
                    } else {
                        Some(cust_tax_id.clone())
                    },
                    customer_branch_code: if cust_tax_id.is_empty() {
                        None
                    } else {
                        Some(cust_branch)
                    },
                });
            }

            let mut cn_stmt = db
                .prepare(
                    "SELECT
                       sr.credit_note_number,
                       sr.entry_kind,
                       sr.sales_order_id,
                       so.receipt_number,
                       so.order_type,
                       so.tax_mode,
                       sr.subtotal_refund_satang,
                       sr.prorated_bill_discount_satang,
                       sr.tax_refund_satang,
                       sr.total_refund_satang,
                       sr.created_at,
                       COALESCE(c.name, cm.customer_name_snapshot, ''),
                       COALESCE(c.tax_id, cm.customer_tax_id_snapshot, ''),
                       COALESCE(c.branch_code, cm.customer_branch_code_snapshot, '00000')
                     FROM sales_returns sr
                     JOIN sales_orders so ON so.id = sr.sales_order_id
                     LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     LEFT JOIN customers c ON c.id = sr.customer_id
                     WHERE sr.outlet_id = ?1
                       AND (?2 IS NULL OR sr.created_at >= ?2)
                       AND (?3 IS NULL OR sr.created_at <= ?3)
                     ORDER BY sr.created_at ASC, sr.id ASC",
                )
                .map_err(|e| e.to_string())?;
            let cn_rows = cn_stmt
                .query_map(params![outlet_id, start_utc, end_utc], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, Satang>(6)?,
                        r.get::<_, Satang>(7)?,
                        r.get::<_, Satang>(8)?,
                        r.get::<_, Satang>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, String>(11)?,
                        r.get::<_, String>(12)?,
                        r.get::<_, String>(13)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in cn_rows {
                let (
                    credit_note_number,
                    entry_kind,
                    sales_order_id,
                    receipt_number,
                    order_type,
                    tax_mode,
                    subtotal_refund,
                    prorated_discount,
                    tax_refund,
                    total_refund,
                    created_at,
                    cust_name,
                    cust_tax_id,
                    cust_branch,
                ) = row.map_err(|e| e.to_string())?;

                let is_reversal = entry_kind == "REVERSAL";
                let sign = if is_reversal { 1i64 } else { -1i64 };
                let net_before = sign * subtotal_refund;
                let tax = sign * tax_refund;
                let total = sign * total_refund;
                total_net_before_tax_satang += net_before;
                total_vat_satang += tax;
                total_gross_amount_satang += total;

                let kind_str = if is_reversal {
                    "CREDIT_NOTE_REVERSAL".to_string()
                } else {
                    "CREDIT_NOTE".to_string()
                };
                invoices.push(AbbInvoiceLineDto {
                    sales_order_id,
                    abb_tax_invoice_no: credit_note_number,
                    receipt_number,
                    order_type,
                    tax_mode,
                    status: kind_str.clone(),
                    subtotal_satang: net_before,
                    discount_satang: prorated_discount,
                    net_before_tax_satang: net_before,
                    exempt_delivery_satang: None,
                    tax_satang: tax,
                    total_satang: total,
                    created_at,
                    doc_kind: Some(kind_str),
                    customer_name: if cust_name.is_empty() {
                        None
                    } else {
                        Some(cust_name)
                    },
                    customer_tax_id: if cust_tax_id.is_empty() {
                        None
                    } else {
                        Some(cust_tax_id.clone())
                    },
                    customer_branch_code: if cust_tax_id.is_empty() {
                        None
                    } else {
                        Some(cust_branch)
                    },
                });
            }

            invoices.sort_by(|a, b| a.created_at.cmp(&b.created_at));

            Ok(AbbSalesTaxReportDto {
                outlet_id: outlet_id.to_string(),
                active_invoice_count,
                voided_invoice_count,
                total_net_before_tax_satang,
                total_exempt_delivery_satang: Some(total_exempt_delivery_satang),
                total_vat_satang,
                total_gross_amount_satang,
                invoices,
            })
        })
    }

    pub fn generate_ar_aging_report(
        &self,
        outlet_id: &str,
        as_of_local_date: Option<&str>,
    ) -> Result<ArAgingReportDto, String> {
        self.pool.execute_read(|db| {
            let fiscal = self.get_fiscal_config_on_db(db)?;
            let as_of_ymd = normalize_date_bound(as_of_local_date)
                .unwrap_or_else(|| store_local_date_ymd(fiscal.country_code));

            let mut stmt = db
                .prepare(
                    "SELECT
                       ai.customer_id,
                       c.customer_code,
                       c.name,
                       COALESCE(c.phone, ''),
                       c.credit_limit_satang,
                       ai.balance_satang,
                       ai.due_date_iso
                     FROM ar_invoices ai
                     JOIN customers c ON c.id = ai.customer_id
                     WHERE ai.outlet_id = ?1
                       AND ai.status IN ('OPEN', 'PARTIAL')
                       AND ai.balance_satang > 0
                     ORDER BY c.name ASC, ai.due_date_iso ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows_iter = stmt
                .query_map(params![outlet_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Satang>(4)?,
                        r.get::<_, Satang>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut map: HashMap<String, ArAgingCustomerRowDto> = HashMap::new();
            let mut total_current = 0i64;
            let mut total_1_30 = 0i64;
            let mut total_31_60 = 0i64;
            let mut total_61_90 = 0i64;
            let mut total_over_90 = 0i64;

            for r in rows_iter {
                let (cust_id, cust_code, cust_name, phone, credit_limit, bal, due_iso) =
                    r.map_err(|e| e.to_string())?;
                let due_ymd: String = due_iso.chars().take(10).collect();
                let days_overdue = diff_days_ymd(&as_of_ymd, &due_ymd).max(0);

                let entry = map.entry(cust_id.clone()).or_insert_with(|| ArAgingCustomerRowDto {
                    customer_id: cust_id,
                    customer_code: cust_code,
                    customer_name: cust_name,
                    phone,
                    credit_limit_satang: credit_limit,
                    current_not_due_satang: 0,
                    days1_to30_satang: 0,
                    days31_to60_satang: 0,
                    days61_to90_satang: 0,
                    over90_days_satang: 0,
                    total_balance_satang: 0,
                    open_invoices_count: 0,
                });
                entry.open_invoices_count += 1;
                entry.total_balance_satang += bal;

                if days_overdue <= 0 {
                    entry.current_not_due_satang += bal;
                    total_current += bal;
                } else if days_overdue <= 30 {
                    entry.days1_to30_satang += bal;
                    total_1_30 += bal;
                } else if days_overdue <= 60 {
                    entry.days31_to60_satang += bal;
                    total_31_60 += bal;
                } else if days_overdue <= 90 {
                    entry.days61_to90_satang += bal;
                    total_61_90 += bal;
                } else {
                    entry.over90_days_satang += bal;
                    total_over_90 += bal;
                }
            }

            let mut rows: Vec<ArAgingCustomerRowDto> = map.into_values().collect();
            rows.sort_by(|a, b| b.total_balance_satang.cmp(&a.total_balance_satang));

            Ok(ArAgingReportDto {
                outlet_id: outlet_id.to_string(),
                as_of_local_date: as_of_ymd,
                total_current_not_due_satang: total_current,
                total_days1_to30_satang: total_1_30,
                total_days31_to60_satang: total_31_60,
                total_days61_to90_satang: total_61_90,
                total_over90_days_satang: total_over_90,
                grand_total_balance_satang: total_current + total_1_30 + total_31_60 + total_61_90 + total_over_90,
                rows,
            })
        })
    }

    pub fn generate_inventory_valuation_report(
        &self,
        outlet_id: &str,
    ) -> Result<InventoryValuationReportDto, String> {
        self.pool.execute_read(|db| {
            let active_profile = self.get_verified_business_profile_on_db(db)?;
            let detailed = self.list_catalog_variants_detailed_on_db(db, outlet_id)?;
            let mut total_warehouse_valuation_satang = 0i64;
            let mut lines = Vec::with_capacity(detailed.len());

            for v in detailed {
                let cat_id = v.category_id.as_deref().unwrap_or("");
                let station = v.kitchen_station.to_ascii_uppercase();
                let in_profile = match active_profile {
                    BusinessProfile::Retail => {
                        !(cat_id == "CAT-CAFE"
                            || cat_id == "CAT-RAW"
                            || cat_id.starts_with("CAT-CONST-")
                            || station == "PREP")
                    }
                    BusinessProfile::Hospitality => {
                        !(cat_id == "CAT-RETAIL" || cat_id.starts_with("CAT-CONST-"))
                    }
                    BusinessProfile::Construction => {
                        !(cat_id == "CAT-CAFE"
                            || cat_id == "CAT-RAW"
                            || station == "PREP"
                            || v.base.id.starts_with("VAR-RET-")
                            || v.base.id.starts_with("VAR-CAFE-")
                            || v.base.id.starts_with("VAR-RAW-"))
                    }
                    BusinessProfile::Hybrid => !cat_id.starts_with("CAT-CONST-"),
                };
                if !in_profile {
                    continue;
                }
                let val_satang = round_div_to_i64(
                    (v.base.in_stock_milli as i128) * (v.base.average_cost_micro_baht as i128),
                    10_000_000,
                )
                .map_err(|e| e.to_string())?;
                total_warehouse_valuation_satang = total_warehouse_valuation_satang
                    .checked_add(val_satang)
                    .ok_or_else(|| "HTTP 400 Inventory valuation overflow".to_string())?;
                lines.push(InventoryValuationLineDto {
                    variant_id: v.base.id,
                    sku: v.base.sku,
                    item_name: v.base.item_name,
                    variant_name: v.base.variant_name,
                    unit_name: v.base.unit_name,
                    in_stock_milli: v.base.in_stock_milli,
                    average_cost_micro_baht: v.base.average_cost_micro_baht,
                    average_cost_micro_baht_string: Some(v.base.average_cost_micro_baht.to_string()),
                    total_valuation_satang: val_satang,
                    total_valuation_satang_string: Some(val_satang.to_string()),
                });
            }

            let exceeds_js_safe =
                !crate::domains::math_i128::is_js_safe_i64(total_warehouse_valuation_satang);
            Ok(InventoryValuationReportDto {
                outlet_id: outlet_id.to_string(),
                total_warehouse_valuation_satang,
                total_warehouse_valuation_satang_string: Some(
                    total_warehouse_valuation_satang.to_string(),
                ),
                total_warehouse_valuation_exceeds_js_safe_int: Some(exceeds_js_safe),
                lines,
            })
        })
    }

    pub fn generate_menu_gross_margin_and_cogs_report(
        &self,
        outlet_id: &str,
        date_range: Option<&ReportDateRangeFilter>,
    ) -> Result<MenuGrossMarginReportDto, String> {
        let start_bound = normalize_date_bound(date_range.and_then(|r| r.start_date.as_deref()));
        let end_bound = normalize_date_bound(date_range.and_then(|r| r.end_date.as_deref()));
        let start_utc = start_bound
            .as_deref()
            .and_then(|s| local_date_bound_to_utc_iso(s, false));
        let end_utc = end_bound
            .as_deref()
            .and_then(|e| local_date_bound_to_utc_iso(e, true));

        self.pool.execute_read(|db| {
            struct OrderLineTmp {
                variant_id: String,
                item_name: String,
                variant_name: String,
                quantity_milli: i64,
                line_total_satang: Satang,
                line_cogs_micro_baht: i64,
            }
            struct OrderGroup {
                order_subtotal_satang: Satang,
                order_discount_satang: Satang,
                taxable_delivery_fee_satang: Satang,
                items: Vec<OrderLineTmp>,
            }

            let mut order_order: Vec<String> = Vec::new();
            let mut items_by_order: HashMap<String, OrderGroup> = HashMap::new();

            let mut stmt = db
                .prepare(
                    "SELECT
                       so.id,
                       so.subtotal_satang,
                       so.discount_satang,
                       COALESCE(cm.delivery_fee_satang, 0),
                       COALESCE(cm.delivery_fee_taxable, 0),
                       v.id,
                       i.name,
                       v.variant_name,
                       soi.quantity_milli,
                       soi.line_total_satang,
                       soi.line_cogs_micro_baht
                     FROM sales_order_items soi
                     JOIN sales_orders so ON so.id = soi.sales_order_id
                     LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     JOIN item_variants v ON v.id = soi.variant_id
                     JOIN items i ON i.id = v.item_id
                     WHERE so.outlet_id = ?1 AND so.status = 'COMPLETED'
                       AND (?2 IS NULL OR so.created_at >= ?2)
                       AND (?3 IS NULL OR so.created_at <= ?3)
                     ORDER BY so.id ASC, soi.rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let raw_rows = stmt
                .query_map(params![outlet_id, start_utc, end_utc], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, Satang>(1)?,
                        r.get::<_, Satang>(2)?,
                        r.get::<_, Satang>(3)?,
                        r.get::<_, i64>(4)? == 1,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, Satang>(9)?,
                        r.get::<_, i64>(10)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in raw_rows {
                let (
                    order_id,
                    order_sub,
                    order_disc,
                    del_fee,
                    del_taxable,
                    var_id,
                    item_name,
                    var_name,
                    qty_milli,
                    line_total,
                    line_cogs,
                ) = row.map_err(|e| e.to_string())?;

                let group = items_by_order.entry(order_id.clone()).or_insert_with(|| {
                    order_order.push(order_id);
                    OrderGroup {
                        order_subtotal_satang: order_sub,
                        order_discount_satang: order_disc,
                        taxable_delivery_fee_satang: if del_taxable && del_fee > 0 {
                            del_fee
                        } else {
                            0
                        },
                        items: Vec::new(),
                    }
                });
                group.items.push(OrderLineTmp {
                    variant_id: var_id,
                    item_name,
                    variant_name: var_name,
                    quantity_milli: qty_milli,
                    line_total_satang: line_total,
                    line_cogs_micro_baht: line_cogs,
                });
            }

            struct Agg {
                variant_id: String,
                item_name: String,
                variant_name: String,
                sold_qty_milli: i128,
                gross_revenue_satang: i128,
                total_cogs_micro_baht: i128,
            }
            let mut agg_by_variant: HashMap<String, Agg> = HashMap::new();

            for oid in order_order {
                if let Some(group) = items_by_order.get(&oid) {
                    let mut prorate_in: Vec<Satang> =
                        group.items.iter().map(|it| it.line_total_satang).collect();
                    if group.taxable_delivery_fee_satang > 0 {
                        prorate_in.push(group.taxable_delivery_fee_satang);
                    }
                    let discounts = if group.order_discount_satang > 0 && group.order_subtotal_satang > 0 {
                        prorate_order_discount_satang(group.order_discount_satang, &prorate_in)
                    } else {
                        vec![0; group.items.len()]
                    };

                    for (idx, it) in group.items.iter().enumerate() {
                        let disc = discounts.get(idx).copied().unwrap_or(0);
                        let net_line = (it.line_total_satang - disc).max(0);
                        agg_by_variant
                            .entry(it.variant_id.clone())
                            .and_modify(|e| {
                                e.sold_qty_milli += it.quantity_milli as i128;
                                e.gross_revenue_satang += net_line as i128;
                                e.total_cogs_micro_baht += it.line_cogs_micro_baht as i128;
                            })
                            .or_insert_with(|| Agg {
                                variant_id: it.variant_id.clone(),
                                item_name: it.item_name.clone(),
                                variant_name: it.variant_name.clone(),
                                sold_qty_milli: it.quantity_milli as i128,
                                gross_revenue_satang: net_line as i128,
                                total_cogs_micro_baht: it.line_cogs_micro_baht as i128,
                            });
                    }
                }
            }

            let mut ret_stmt = db
                .prepare(
                    "SELECT
                       sr.entry_kind,
                       sri.variant_id,
                       i.name,
                       v.variant_name,
                       sri.return_condition,
                       sri.returned_base_qty_milli,
                       sri.net_refund_line_satang,
                       sri.restored_cogs_micro_baht
                     FROM sales_return_items sri
                     JOIN sales_returns sr ON sr.id = sri.sales_return_id
                     JOIN item_variants v ON v.id = sri.variant_id
                     JOIN items i ON i.id = v.item_id
                     WHERE sr.outlet_id = ?1
                       AND (?2 IS NULL OR sr.created_at >= ?2)
                       AND (?3 IS NULL OR sr.created_at <= ?3)
                     ORDER BY sr.created_at ASC, sri.rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let ret_rows = ret_stmt
                .query_map(params![outlet_id, start_utc, end_utc], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, Satang>(6)?,
                        r.get::<_, i64>(7)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            for row in ret_rows {
                let (entry_kind, var_id, item_name, var_name, cond, ret_qty, net_ref, rest_cogs) =
                    row.map_err(|e| e.to_string())?;
                let sign = if entry_kind == "REVERSAL" { 1i128 } else { -1i128 };
                let qty_delta = sign * (ret_qty as i128);
                let rev_delta = sign * (net_ref as i128);
                let cogs_delta = if cond == "RESELLABLE" { sign * (rest_cogs as i128) } else { 0 };
                agg_by_variant
                    .entry(var_id.clone())
                    .and_modify(|e| {
                        e.sold_qty_milli += qty_delta;
                        e.gross_revenue_satang += rev_delta;
                        e.total_cogs_micro_baht += cogs_delta;
                    })
                    .or_insert_with(|| Agg {
                        variant_id: var_id,
                        item_name,
                        variant_name: var_name,
                        sold_qty_milli: qty_delta,
                        gross_revenue_satang: rev_delta,
                        total_cogs_micro_baht: cogs_delta,
                    });
            }

            let mut sorted: Vec<Agg> = agg_by_variant.into_values().collect();
            sorted.sort_by(|a, b| {
                b.gross_revenue_satang
                    .cmp(&a.gross_revenue_satang)
                    .then_with(|| a.variant_id.cmp(&b.variant_id))
            });

            let mut total_revenue_satang: i128 = 0;
            let mut total_cogs_satang: i128 = 0;
            let mut total_gross_profit_satang: i128 = 0;
            let mut lines = Vec::with_capacity(sorted.len());

            for r in sorted {
                let cogs_satang_i128 =
                    crate::domains::math_i128::round_div_i128(r.total_cogs_micro_baht, 10_000)
                        .map_err(|e| e.to_string())?;
                let profit_i128 = r.gross_revenue_satang - cogs_satang_i128;
                let margin_bps = if r.gross_revenue_satang > 0 {
                    round_div_to_i64(
                        profit_i128 * SCALE_BASIS_POINTS,
                        r.gross_revenue_satang,
                    )
                    .map_err(|e| e.to_string())?
                } else {
                    0
                };
                total_revenue_satang += r.gross_revenue_satang;
                total_cogs_satang += cogs_satang_i128;
                total_gross_profit_satang += profit_i128;

                let sold_qty_i64 = i64::try_from(r.sold_qty_milli)
                    .map_err(|_| "HTTP 500 Margin report soldQtyMilli overflow".to_string())?;
                let gross_rev_i64 = i64::try_from(r.gross_revenue_satang)
                    .map_err(|_| "HTTP 500 Margin report grossRevenueSatang overflow".to_string())?;
                let cogs_micro_i64 = i64::try_from(r.total_cogs_micro_baht)
                    .map_err(|_| "HTTP 500 Margin report totalCogsMicroBaht overflow".to_string())?;
                let cogs_satang_i64 = i64::try_from(cogs_satang_i128)
                    .map_err(|_| "HTTP 500 Margin report totalCogsSatang overflow".to_string())?;
                let profit_i64 = i64::try_from(profit_i128)
                    .map_err(|_| "HTTP 500 Margin report grossProfitSatang overflow".to_string())?;

                lines.push(MenuGrossMarginLineDto {
                    variant_id: r.variant_id,
                    item_name: r.item_name,
                    variant_name: r.variant_name,
                    sold_qty_milli: sold_qty_i64,
                    gross_revenue_satang: gross_rev_i64,
                    total_cogs_micro_baht: cogs_micro_i64,
                    total_cogs_micro_baht_string: Some(r.total_cogs_micro_baht.to_string()),
                    total_cogs_satang: cogs_satang_i64,
                    gross_profit_satang: profit_i64,
                    gross_margin_basis_points: margin_bps,
                });
            }

            let total_revenue_satang = i64::try_from(total_revenue_satang)
                .map_err(|_| "HTTP 500 Margin report totalRevenueSatang overflow".to_string())?;
            let total_cogs_satang = i64::try_from(total_cogs_satang)
                .map_err(|_| "HTTP 500 Margin report totalCogsSatang overflow".to_string())?;
            let total_gross_profit_satang = i64::try_from(total_gross_profit_satang)
                .map_err(|_| "HTTP 500 Margin report totalGrossProfitSatang overflow".to_string())?;

            Ok(MenuGrossMarginReportDto {
                outlet_id: outlet_id.to_string(),
                total_revenue_satang,
                total_cogs_satang,
                total_gross_profit_satang,
                lines,
            })
        })
    }
}
