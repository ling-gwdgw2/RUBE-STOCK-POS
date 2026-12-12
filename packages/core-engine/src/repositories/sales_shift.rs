//! POS Shifts, Cash Drawer Movements, Omnichannel Checkout & Exact Void Reversal
//! (`sales_shift.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/sales-shift-domain.ts`.

use super::{
    add_days_to_ymd, bool_to_sqlite, enum_to_string, new_prefixed_id, parse_enum_str,
    store_local_date_ymd, store_local_yyyymmdd, utc_now_iso, CoreEngine,
};
use crate::domains::bom_dag::{
    compute_multilevel_bom_deductions, AppliedModifierInput, VariantStockSnapshot,
};
use crate::domains::costing_mac::compute_new_mac;
use crate::domains::math_i128::{round_div_i128, round_div_to_i64, SCALE_BASIS_POINTS, SCALE_MILLI};
use crate::domains::sales_shift::{
    build_exact_void_reversal_entries, format_abb_tax_invoice_number, HistoricalInventoryTxRow,
};
use crate::repositories::construction_docs_ar::{
    CreatePartialDeliveryInput, CreatePartialDeliveryLineInput,
};
use crate::repositories::types::{
    CashDrawerMovementRecord, CashDrawerMovementType, CheckoutOrderLineSummary,
    CheckoutOrderPaymentSummary, CheckoutOrderResult, ClosePosShiftBlindDropInput,
    OpenPosShiftInput, RecordCashDrawerMovementInput, ReversedLedgerEntryDto,
    SalesOrderHistoryDto, SalesOrderHistoryLineDto, SalesOrderHistoryModifierDto,
    SelectedModifierSummaryDto, StockDeductionEntryDto, VoidSalesOrderInput, VoidSalesOrderResult,
};
use rube_shared_contracts::construction::{
    compute_construction_financial_totals, compute_line_weight_grams, is_below_floor_price,
    CheckoutConstructionMetaInput, ConstructionDocumentType, ConstructionFinancialTotalsInput,
    ConstructionPaymentTermsMode, CustomerDto, CustomerPriceTier, CustomerProjectDto,
    DeliveryDispatchMode, DeliveryOrderStatus, SalesOrderConstructionSummaryDto,
};
use rube_shared_contracts::currency::{
    foreign_minor_to_base_lak_minor, normalize_cash_rounding_step_major, CountryCode,
    ForeignTenderCurrencyCode, FxCashTenderDetailDto, LaoQrVerificationPolicy,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, to_safe_i64, MicroBaht, MilliUnit, Satang,
    TaxMode,
};
use rube_shared_contracts::ipc_commands::{
    CheckoutOrderRequest, CheckoutPaymentMethod, ComponentRole, HeldBillCartLineDto, ModifierDto,
    ModifierMode, PosOrderType, PosShiftDto, ShiftStatus,
};
use rube_shared_contracts::qr_ordering::QrGuestOrderStatus;
use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{BTreeMap, HashMap, HashSet};

fn next_pos_doc_number_on_db(
    db: &Connection,
    table: &str,
    col: &str,
    prefix: &str,
    compact_ymd: &str,
) -> Result<String, String> {
    let sql = match (table, col) {
        ("pos_shifts", "shift_number")
        | ("sales_orders", "receipt_number")
        | ("sales_orders", "abb_tax_invoice_no")
        | ("sales_order_construction_meta", "full_tax_invoice_no")
        | ("ar_invoices", "invoice_number") => {
            format!("SELECT {col} FROM {table} WHERE {col} LIKE ?1")
        }
        _ => return Err(format!("Unsupported POS sequence table/col: {table}.{col}")),
    };
    let head = format!("{prefix}-{compact_ymd}-");
    let like_pat = format!("{head}%");
    let mut max_seq: u64 = 0;
    let mut stmt = db.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![like_pat], |r| r.get::<_, Option<String>>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        if let Some(val) = row.map_err(|e| e.to_string())? {
            if let Some(tail) = val.strip_prefix(&head) {
                if let Ok(n) = tail.parse::<u64>() {
                    if n > max_seq {
                        max_seq = n;
                    }
                }
            }
        }
    }
    Ok(format!("{head}{:04}", max_seq + 1))
}

fn next_kds_queue_number_on_db(db: &Connection, outlet_id: &str) -> Result<String, String> {
    let mut max_q: u64 = 0;
    let mut stmt = db
        .prepare("SELECT queue_number FROM kitchen_orders WHERE outlet_id = ?1")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(params![outlet_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let q = row.map_err(|e| e.to_string())?;
        if let Some(tail) = q.strip_prefix('Q') {
            if let Ok(n) = tail.trim().parse::<u64>() {
                if n > max_q {
                    max_q = n;
                }
            }
        }
    }
    Ok(format!("Q{:03}", max_q + 1))
}

fn format_payment_summary_label(payments: &[CheckoutOrderPaymentSummary], ar_bal: Satang) -> String {
    if payments.is_empty() && ar_bal > 0 {
        return "CREDIT_AR".to_string();
    }
    if payments.len() == 1 {
        let m = enum_to_string(&payments[0].payment_method);
        return if ar_bal > 0 {
            format!("{m} + AR")
        } else {
            m
        };
    }
    let parts: Vec<String> = payments
        .iter()
        .map(|p| enum_to_string(&p.payment_method))
        .collect();
    let base = parts.join(" + ");
    if ar_bal > 0 {
        format!("{base} + AR")
    } else {
        base
    }
}

impl CoreEngine {
    fn get_shift_by_id_on_db(
        &self,
        db: &Connection,
        shift_id: &str,
    ) -> Result<Option<PosShiftDto>, String> {
        db.query_row(
            "SELECT id, shift_number, outlet_id, terminal_id, opened_by, status,
                    opening_cash_satang, expected_cash_satang, counted_cash_satang,
                    cash_variance_satang, opened_at
             FROM pos_shifts WHERE id = ?1",
            params![shift_id],
            |r| {
                let status_str: String = r.get(5)?;
                Ok(PosShiftDto {
                    id: r.get(0)?,
                    shift_number: r.get(1)?,
                    outlet_id: r.get(2)?,
                    terminal_id: r.get(3)?,
                    opened_by: r.get(4)?,
                    status: parse_enum_str(&status_str).unwrap_or(ShiftStatus::Open),
                    opening_cash_satang: r.get(6)?,
                    expected_cash_satang: r.get(7)?,
                    counted_cash_satang: r.get(8)?,
                    cash_variance_satang: r.get(9)?,
                    opened_at: r.get(10)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub(crate) fn insert_open_pos_shift_on_db(
        &self,
        db: &Connection,
        input: &OpenPosShiftInput,
    ) -> Result<PosShiftDto, String> {
        let outlet_id = input.outlet_id.trim();
        let terminal_id = input.terminal_id.trim();
        let opened_by = input.opened_by_user_id.trim();
        if outlet_id.is_empty() || terminal_id.is_empty() {
            return Err("HTTP 400 outletId and terminalId are required".to_string());
        }
        assert_non_negative_i64(input.opening_cash_satang, "openingCashSatang")
            .map_err(|e| format!("HTTP 400 {e}"))?;

        let _role = self.get_user_role_active_on_db(db, opened_by)?;
        let outlet_exists: Option<String> = db
            .query_row(
                "SELECT id FROM outlets WHERE id = ?1",
                params![outlet_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if outlet_exists.is_none() {
            return Err(format!("HTTP 404 Outlet not found: {outlet_id}"));
        }

        let term_exists: Option<String> = db
            .query_row(
                "SELECT id FROM pos_terminals WHERE id = ?1 AND outlet_id = ?2",
                params![terminal_id, outlet_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if term_exists.is_none() {
            db.execute(
                "INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
                 VALUES (?1, ?2, ?3, 'PRIMARY_LEADER', 1)",
                params![terminal_id, outlet_id, terminal_id],
            )
            .map_err(|e| e.to_string())?;
        }

        let open_existing: Option<String> = db
            .query_row(
                "SELECT shift_number FROM pos_shifts
                 WHERE outlet_id = ?1 AND terminal_id = ?2 AND status = 'OPEN' LIMIT 1",
                params![outlet_id, terminal_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if let Some(sh_no) = open_existing {
            return Err(format!(
                "HTTP 409 Conflict: Terminal {terminal_id} already has OPEN shift {sh_no}"
            ));
        }

        let fiscal = self.get_fiscal_config_on_db(db)?;
        let compact = store_local_yyyymmdd(fiscal.country_code);
        let shift_number = if !input.shift_number.trim().is_empty() {
            input.shift_number.trim().to_string()
        } else {
            next_pos_doc_number_on_db(db, "pos_shifts", "shift_number", "SHIFT", &compact)?
        };
        let shift_id = new_prefixed_id("SHF");

        db.execute(
            "INSERT INTO pos_shifts (
               id, shift_number, outlet_id, terminal_id, opened_by, status,
               opening_cash_satang, expected_cash_satang, notes
             ) VALUES (?1, ?2, ?3, ?4, ?5, 'OPEN', ?6, ?6, ?7)",
            params![
                shift_id,
                shift_number,
                outlet_id,
                terminal_id,
                opened_by,
                input.opening_cash_satang,
                input.notes.as_deref().map(str::trim),
            ],
        )
        .map_err(|e| e.to_string())?;

        self.get_shift_by_id_on_db(db, &shift_id)?
            .ok_or_else(|| "Failed to load opened shift".to_string())
    }

    pub fn open_pos_shift(&self, input: OpenPosShiftInput) -> Result<PosShiftDto, String> {
        self.pool
            .execute_write_immediate(|db| self.insert_open_pos_shift_on_db(db, &input))
    }

    pub fn get_shift_by_id(&self, shift_id: &str) -> Result<Option<PosShiftDto>, String> {
        self.pool
            .execute_read(|db| self.get_shift_by_id_on_db(db, shift_id))
    }

    pub fn get_active_shift(
        &self,
        outlet_id: &str,
        terminal_id: &str,
    ) -> Result<Option<PosShiftDto>, String> {
        self.pool.execute_read(|db| {
            let id: Option<String> = db
                .query_row(
                    "SELECT id FROM pos_shifts
                     WHERE outlet_id = ?1 AND terminal_id = ?2 AND status = 'OPEN'
                     ORDER BY opened_at DESC LIMIT 1",
                    params![outlet_id, terminal_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            match id {
                Some(sid) => self.get_shift_by_id_on_db(db, &sid),
                None => Ok(None),
            }
        })
    }

    pub fn list_shifts_history(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<PosShiftDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id FROM pos_shifts
                     WHERE outlet_id = ?1
                     ORDER BY opened_at DESC, rowid DESC LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let ids = stmt
                .query_map(params![outlet, clamped], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in ids {
                let id = r.map_err(|e| e.to_string())?;
                if let Some(sh) = self.get_shift_by_id_on_db(db, &id)? {
                    out.push(sh);
                }
            }
            Ok(out)
        })
    }

    pub fn record_cash_drawer_movement(
        &self,
        input: RecordCashDrawerMovementInput,
    ) -> Result<CashDrawerMovementRecord, String> {
        assert_positive_i64(input.amount_satang, "amountSatang")
            .map_err(|e| format!("HTTP 400 {e}"))?;
        let reason = input.reason.trim();
        if reason.is_empty() {
            return Err("HTTP 400 กรุณาระบุเหตุผลการเบิก/นำเงินเข้า-ออกลิ้นชัก".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let _ = self.get_user_role_active_on_db(db, &input.performed_by_user_id)?;

            let shift = self
                .get_shift_by_id_on_db(db, input.shift_id.trim())?
                .ok_or_else(|| format!("HTTP 404 Shift not found: {}", input.shift_id))?;
            if let Some(ref exp_out) = input.expected_outlet_id {
                if !exp_out.trim().is_empty() && shift.outlet_id != exp_out.trim() {
                    return Err(format!(
                        "HTTP 403 Forbidden: Shift {} belongs to {}, not {}",
                        shift.shift_number, shift.outlet_id, exp_out
                    ));
                }
            }
            if let Some(ref exp_term) = input.expected_terminal_id {
                if !exp_term.trim().is_empty() && shift.terminal_id != exp_term.trim() {
                    return Err(format!(
                        "HTTP 403 Forbidden: Shift {} belongs to {}, not {}",
                        shift.shift_number, shift.terminal_id, exp_term
                    ));
                }
            }
            if shift.status != ShiftStatus::Open {
                return Err(format!("HTTP 409 Shift {} is CLOSED", shift.shift_number));
            }

            let next_expected = match input.movement_type {
                CashDrawerMovementType::OpeningFloat | CashDrawerMovementType::PaidIn => {
                    shift.expected_cash_satang + input.amount_satang
                }
                CashDrawerMovementType::PaidOut | CashDrawerMovementType::CashDrop => {
                    if shift.expected_cash_satang < input.amount_satang {
                        return Err(format!(
                            "HTTP 409 เงินสดในลิ้นชัก ({}) น้อยกว่ายอดที่ต้องการนำออก ({})",
                            shift.expected_cash_satang, input.amount_satang
                        ));
                    }
                    shift.expected_cash_satang - input.amount_satang
                }
            };

            let mov_id = new_prefixed_id("CDM");
            let type_str = input.movement_type.as_str();
            db.execute(
                "INSERT INTO cash_drawer_movements (
                   id, shift_id, movement_type, amount_satang, reason, performed_by
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    mov_id,
                    shift.id,
                    type_str,
                    input.amount_satang,
                    reason,
                    input.performed_by_user_id.trim(),
                ],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "UPDATE pos_shifts SET expected_cash_satang = ?1 WHERE id = ?2",
                params![next_expected, shift.id],
            )
            .map_err(|e| e.to_string())?;

            Ok(CashDrawerMovementRecord {
                id: mov_id,
                shift_id: shift.id,
                movement_type: input.movement_type,
                amount_satang: input.amount_satang,
                reason: reason.to_string(),
                performed_by_user_id: input.performed_by_user_id.trim().to_string(),
                expected_cash_after_satang: next_expected,
            })
        })
    }

    pub fn list_cash_drawer_movements(
        &self,
        shift_id: &str,
    ) -> Result<Vec<CashDrawerMovementRecord>, String> {
        self.pool.execute_read(|db| {
            let shift_opening_cash: Satang = db
                .query_row(
                    "SELECT opening_cash_satang FROM pos_shifts WHERE id = ?1",
                    params![shift_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(0);

            let cash_sales: Vec<(String, Satang)> = {
                let mut s = db
                    .prepare(
                        "SELECT so.created_at,
                                CASE
                                    WHEN pt.cash_tendered_satang IS NOT NULL THEN MAX(0, pt.cash_tendered_satang - COALESCE(pt.change_given_satang, 0))
                                    ELSE pt.amount_satang
                                END
                         FROM payment_transactions pt
                         JOIN sales_orders so ON so.id = pt.sales_order_id
                         WHERE so.shift_id = ?1
                           AND so.status = 'COMPLETED'
                           AND pt.payment_method = 'CASH'
                         ORDER BY so.created_at ASC, pt.rowid ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = s
                    .query_map(params![shift_id], |r| {
                        Ok((r.get::<_, String>(0)?, r.get::<_, Satang>(1)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut list = Vec::new();
                for r in rows {
                    list.push(r.map_err(|e| e.to_string())?);
                }
                list
            };

            let mut stmt = db
                .prepare(
                    "SELECT id, shift_id, movement_type, amount_satang, reason, performed_by, created_at
                     FROM cash_drawer_movements
                     WHERE shift_id = ?1
                     ORDER BY created_at ASC, rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![shift_id], |r| {
                    let m_str: String = r.get(2)?;
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        parse_enum_str(&m_str).unwrap_or(CashDrawerMovementType::PaidIn),
                        r.get::<_, Satang>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut raw_rows = Vec::new();
            for row in rows {
                raw_rows.push(row.map_err(|e| e.to_string())?);
            }

            // `initialize_first_run_onboarding` inserts an initial `OPENING_FLOAT` row
            // matching `pos_shifts.opening_cash_satang`, whereas `insert_open_pos_shift_on_db`
            // stores `opening_cash_satang` directly on `pos_shifts` without a movement row.
            let has_initial_opening_float_row = raw_rows.first().map_or(false, |(_, _, mtype, amt, reason, _, _)| {
                *mtype == CashDrawerMovementType::OpeningFloat
                    && *amt == shift_opening_cash
                    && reason == "Opening float"
            });

            let mut running: Satang = if has_initial_opening_float_row {
                0
            } else {
                shift_opening_cash
            };
            let mut sale_idx: usize = 0;
            let mut out = Vec::new();
            for (id, sid, mtype, amt, reason, performed_by, created_at) in raw_rows {
                while sale_idx < cash_sales.len() && cash_sales[sale_idx].0 <= created_at {
                    running = running.saturating_add(cash_sales[sale_idx].1);
                    sale_idx += 1;
                }
                match mtype {
                    CashDrawerMovementType::OpeningFloat | CashDrawerMovementType::PaidIn => {
                        running = running.saturating_add(amt);
                    }
                    CashDrawerMovementType::PaidOut | CashDrawerMovementType::CashDrop => {
                        running = running.saturating_sub(amt);
                    }
                }
                out.push(CashDrawerMovementRecord {
                    id,
                    shift_id: sid,
                    movement_type: mtype,
                    amount_satang: amt,
                    reason,
                    performed_by_user_id: performed_by,
                    expected_cash_after_satang: running,
                });
            }
            out.reverse();
            Ok(out)
        })
    }

    pub fn close_pos_shift_blind_drop(
        &self,
        input: ClosePosShiftBlindDropInput,
    ) -> Result<PosShiftDto, String> {
        assert_non_negative_i64(input.counted_cash_satang, "countedCashSatang")
            .map_err(|e| format!("HTTP 400 {e}"))?;
        if let Some(v) = input.counted_foreign_thb_satang {
            assert_non_negative_i64(v, "countedForeignThbSatang")
                .map_err(|e| format!("HTTP 400 {e}"))?;
        }
        if let Some(v) = input.counted_foreign_usd_satang {
            assert_non_negative_i64(v, "countedForeignUsdSatang")
                .map_err(|e| format!("HTTP 400 {e}"))?;
        }

        self.pool.execute_write_immediate(|db| {
            let _ = self.get_user_role_active_on_db(db, &input.closed_by_user_id)?;
            let shift = self
                .get_shift_by_id_on_db(db, input.shift_id.trim())?
                .ok_or_else(|| format!("HTTP 404 Shift not found: {}", input.shift_id))?;

            if let Some(ref exp_out) = input.expected_outlet_id {
                if !exp_out.trim().is_empty() && shift.outlet_id != exp_out.trim() {
                    return Err(format!(
                        "HTTP 403 Forbidden: Shift {} belongs to {}, not {}",
                        shift.shift_number, shift.outlet_id, exp_out
                    ));
                }
            }
            if let Some(ref exp_term) = input.expected_terminal_id {
                if !exp_term.trim().is_empty() && shift.terminal_id != exp_term.trim() {
                    return Err(format!(
                        "HTTP 403 Forbidden: Shift {} belongs to {}, not {}",
                        shift.shift_number, shift.terminal_id, exp_term
                    ));
                }
            }
            if shift.status != ShiftStatus::Open {
                return Err(format!("HTTP 409 Shift {} is already CLOSED", shift.shift_number));
            }

            let use_fx_split_count = input.counted_cash_is_native_only == Some(true)
                || input.counted_foreign_thb_satang.is_some()
                || input.counted_foreign_usd_satang.is_some();

            let (effective_counted_cash_satang, final_notes) = if use_fx_split_count {
                let fx_summary = self.compute_shift_fx_cash_summary_on_db(
                    db,
                    &shift.id,
                    None,
                    shift.expected_cash_satang,
                )?;
                let fiscal = self.get_fiscal_config_on_db(db)?;
                let thb_counted = input.counted_foreign_thb_satang.unwrap_or(0);
                let usd_counted = input.counted_foreign_usd_satang.unwrap_or(0);

                let thb_equiv_base = if thb_counted == 0 {
                    0
                } else if fx_summary.thb_collected_satang > 0 {
                    round_div_to_i64(
                        (thb_counted as i128) * (fx_summary.thb_equivalent_base_satang as i128),
                        fx_summary.thb_collected_satang as i128,
                    )
                    .map_err(|e| format!("HTTP 400 {e:?}"))?
                } else {
                    foreign_minor_to_base_lak_minor(thb_counted, fiscal.fx_rates.thb_to_lak_rate)
                        .map_err(|e| format!("HTTP 400 {e:?}"))?
                };

                let usd_equiv_base = if usd_counted == 0 {
                    0
                } else if fx_summary.usd_collected_satang > 0 {
                    round_div_to_i64(
                        (usd_counted as i128) * (fx_summary.usd_equivalent_base_satang as i128),
                        fx_summary.usd_collected_satang as i128,
                    )
                    .map_err(|e| format!("HTTP 400 {e:?}"))?
                } else {
                    foreign_minor_to_base_lak_minor(usd_counted, fiscal.fx_rates.usd_to_lak_rate)
                        .map_err(|e| format!("HTTP 400 {e:?}"))?
                };

                let total_counted = input
                    .counted_cash_satang
                    .checked_add(thb_equiv_base)
                    .and_then(|v| v.checked_add(usd_equiv_base))
                    .ok_or_else(|| "HTTP 400 Counted cash overflow".to_string())?;

                let fx_note = format!(
                    "[FX Blind Drop] Native={} (exp {}), THB={} (exp {}, eq={}), USD={} (exp {}, eq={})",
                    input.counted_cash_satang,
                    fx_summary.expected_native_base_cash_in_drawer_satang,
                    thb_counted,
                    fx_summary.thb_collected_satang,
                    thb_equiv_base,
                    usd_counted,
                    fx_summary.usd_collected_satang,
                    usd_equiv_base
                );
                let combined_notes = match input.notes.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                    Some(user_note) => Some(format!("{user_note} | {fx_note}")),
                    None => Some(fx_note),
                };
                (total_counted, combined_notes)
            } else {
                (
                    input.counted_cash_satang,
                    input.notes.as_deref().map(str::trim).map(ToOwned::to_owned),
                )
            };

            let variance = effective_counted_cash_satang
                .checked_sub(shift.expected_cash_satang)
                .ok_or_else(|| "HTTP 400 Shift variance overflow".to_string())?;
            let closed_at = utc_now_iso();

            db.execute(
                "UPDATE pos_shifts
                 SET status = 'CLOSED',
                     closed_by = ?1,
                     counted_cash_satang = ?2,
                     cash_variance_satang = ?3,
                     notes = COALESCE(?4, notes),
                     closed_at = ?5
                 WHERE id = ?6",
                params![
                    input.closed_by_user_id.trim(),
                    effective_counted_cash_satang,
                    variance,
                    final_notes.as_deref(),
                    closed_at,
                    shift.id,
                ],
            )
            .map_err(|e| e.to_string())?;

            self.save_closed_shift_z_report_snapshot_on_db(
                db,
                &shift.id,
                input.closed_by_user_id.trim(),
            )?;

            self.get_shift_by_id_on_db(db, &shift.id)?
                .ok_or_else(|| "Failed to reload closed shift".to_string())
        })
    }

    fn load_construction_summary_on_db(
        &self,
        db: &Connection,
        sales_order_id: &str,
    ) -> Result<Option<SalesOrderConstructionSummaryDto>, String> {
        let row = db
            .query_row(
                "SELECT
                   cm.customer_id, cm.project_id,
                   cm.customer_name_snapshot, cm.customer_tax_id_snapshot,
                   cm.customer_branch_code_snapshot, cm.customer_address_snapshot,
                   cm.project_name_snapshot, cm.price_tier_applied,
                   cm.merchandise_subtotal_satang, cm.cutting_fee_total_satang,
                   cm.delivery_fee_satang, cm.delivery_fee_taxable, cm.total_weight_grams,
                   cm.site_address, cm.truck_driver_note,
                   cm.document_type, cm.full_tax_invoice_no, cm.payment_terms_mode,
                   cm.quotation_id, cm.credit_warning_bypassed,
                   ai.id, ai.invoice_number, ai.balance_satang
                 FROM sales_order_construction_meta cm
                 LEFT JOIN ar_invoices ai ON ai.sales_order_id = cm.sales_order_id
                 WHERE cm.sales_order_id = ?1",
                params![sales_order_id],
                |r| {
                    Ok((
                        r.get::<_, Option<String>>(0)?,
                        r.get::<_, Option<String>>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, Satang>(8)?,
                        r.get::<_, Satang>(9)?,
                        r.get::<_, Satang>(10)?,
                        r.get::<_, i64>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, String>(13)?,
                        r.get::<_, String>(14)?,
                        r.get::<_, String>(15)?,
                        r.get::<_, Option<String>>(16)?,
                        r.get::<_, String>(17)?,
                        r.get::<_, Option<String>>(18)?,
                        r.get::<_, i64>(19)?,
                        r.get::<_, Option<String>>(20)?,
                        r.get::<_, Option<String>>(21)?,
                        r.get::<_, Option<Satang>>(22)?,
                    ))
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;

        Ok(row.map(|r| SalesOrderConstructionSummaryDto {
            sales_order_id: sales_order_id.to_string(),
            customer_id: r.0,
            project_id: r.1,
            customer_name_snapshot: r.2,
            customer_tax_id_snapshot: r.3,
            customer_branch_code_snapshot: r.4,
            customer_address_snapshot: r.5,
            project_name_snapshot: r.6,
            price_tier_applied: parse_enum_str(&r.7).unwrap_or(CustomerPriceTier::Retail),
            merchandise_subtotal_satang: r.8,
            cutting_fee_total_satang: r.9,
            delivery_fee_satang: r.10,
            delivery_fee_taxable: r.11 == 1,
            total_weight_grams: r.12,
            site_address: r.13,
            truck_driver_note: r.14,
            document_type: parse_enum_str(&r.15).unwrap_or(ConstructionDocumentType::AbbReceipt),
            full_tax_invoice_no: r.16,
            payment_terms_mode: parse_enum_str(&r.17)
                .unwrap_or(ConstructionPaymentTermsMode::Immediate),
            quotation_id: r.18,
            credit_warning_bypassed: r.19 == 1,
            ar_invoice_id: r.20,
            ar_invoice_number: r.21,
            ar_balance_satang: r.22,
        }))
    }

    fn build_checkout_result_from_db(
        &self,
        db: &Connection,
        sales_order_id: &str,
        replayed: bool,
        cash_tendered_override: Option<Satang>,
        change_given_override: Option<Satang>,
        manual_discount_satang: Option<Satang>,
        cash_rounding_discount_satang: Option<Satang>,
        settled_held_bill_table_label: Option<String>,
        fx_tender: Option<FxCashTenderDetailDto>,
        created_delivery_order_id: Option<String>,
    ) -> Result<CheckoutOrderResult, String> {
        let header = db
            .query_row(
                "SELECT id, idempotency_key, receipt_number, abb_tax_invoice_no, outlet_id,
                        terminal_id, shift_id, cashier_id, order_type, table_or_queue_no,
                        tax_mode, subtotal_satang, discount_satang, tax_satang, total_satang,
                        total_cogs_micro_baht, created_at
                 FROM sales_orders WHERE id = ?1",
                params![sales_order_id],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, String>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, Satang>(12)?,
                        r.get::<_, Satang>(13)?,
                        r.get::<_, Satang>(14)?,
                        r.get::<_, MicroBaht>(15)?,
                        r.get::<_, String>(16)?,
                    ))
                },
            )
            .map_err(|e| e.to_string())?;

        let mut line_stmt = db
            .prepare(
                "SELECT
                   soi.id, soi.variant_id, i.name, i.unit_name,
                   soi.quantity_milli, soi.unit_price_satang,
                   soi.modifiers_total_satang, soi.line_total_satang, soi.line_cogs_micro_baht,
                   soi.notes,
                   um.uom_pack_id, um.sold_uom_name, um.sold_qty_milli,
                   um.conversion_factor_milli, um.sold_unit_price_satang,
                   um.cut_instructions, um.cutting_fee_satang,
                   um.serial_or_lot_tag, um.warranty_until_iso, um.tint_formula_code,
                   um.bin_location_snapshot
                 FROM sales_order_items soi
                 JOIN item_variants v ON v.id = soi.variant_id
                 JOIN items i ON i.id = v.item_id
                 LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
                 WHERE soi.sales_order_id = ?1
                 ORDER BY soi.rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let line_rows = line_stmt
            .query_map(params![sales_order_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, MilliUnit>(4)?,
                    r.get::<_, Satang>(5)?,
                    r.get::<_, Satang>(6)?,
                    r.get::<_, Satang>(7)?,
                    r.get::<_, MicroBaht>(8)?,
                    r.get::<_, Option<String>>(9)?,
                    r.get::<_, Option<String>>(10)?,
                    r.get::<_, Option<String>>(11)?,
                    r.get::<_, Option<MilliUnit>>(12)?,
                    r.get::<_, Option<MilliUnit>>(13)?,
                    r.get::<_, Option<Satang>>(14)?,
                    r.get::<_, Option<String>>(15)?,
                    r.get::<_, Option<Satang>>(16)?,
                    r.get::<_, Option<String>>(17)?,
                    r.get::<_, Option<String>>(18)?,
                    r.get::<_, Option<String>>(19)?,
                    r.get::<_, Option<String>>(20)?,
                ))
            })
            .map_err(|e| e.to_string())?;

        let mut lines = Vec::new();
        for lr in line_rows {
            let l = lr.map_err(|e| e.to_string())?;
            let mut m_stmt = db
                .prepare(
                    "SELECT modifier_id, modifier_name_snapshot, price_delta_satang
                     FROM sales_order_item_modifiers
                     WHERE sales_order_item_id = ?1 ORDER BY rowid ASC",
                )
                .map_err(|e| e.to_string())?;
            let m_rows = m_stmt
                .query_map(params![l.0], |mr| {
                    Ok(SelectedModifierSummaryDto {
                        modifier_id: mr.get(0)?,
                        name: mr.get(1)?,
                        price_delta_satang: mr.get(2)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut mods = Vec::new();
            for mr in m_rows {
                mods.push(mr.map_err(|e| e.to_string())?);
            }
            lines.push(CheckoutOrderLineSummary {
                sales_order_item_id: l.0,
                variant_id: l.1,
                item_name: l.2,
                unit_name: Some(l.3),
                quantity_milli: l.4,
                unit_price_satang: l.5,
                modifiers_total_satang: l.6,
                line_total_satang: l.7,
                line_cogs_micro_baht: l.8,
                skip_kds: None,
                notes: l.9,
                uom_pack_id: l.10,
                sold_uom_name: l.11,
                sold_qty_milli: l.12,
                conversion_factor_milli: l.13,
                sold_unit_price_satang: l.14,
                cut_instructions: l.15.filter(|s| !s.is_empty()),
                cutting_fee_satang: l.16.filter(|&v| v > 0),
                serial_or_lot_tag: l.17.filter(|s| !s.is_empty()),
                warranty_until_iso: l.18.filter(|s| !s.is_empty()),
                tint_formula_code: l.19.filter(|s| !s.is_empty()),
                bin_location_snapshot: l.20.filter(|s| !s.is_empty()),
                selected_modifiers: mods,
            });
        }

        let mut p_stmt = db
            .prepare(
                "SELECT payment_method, amount_satang, cash_tendered_satang, change_given_satang,
                        sender_bank_code, slip_trans_ref_last4, slip_trans_ref_hash
                 FROM payment_transactions WHERE sales_order_id = ?1 ORDER BY rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let p_rows = p_stmt
            .query_map(params![sales_order_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Satang>(1)?,
                    r.get::<_, Option<Satang>>(2)?,
                    r.get::<_, Option<Satang>>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                ))
            })
            .map_err(|e| e.to_string())?;
        let mut payments = Vec::new();
        let mut slip_hashes = Vec::new();
        let mut cash_sum = 0i64;
        let mut db_cash_tendered: Option<Satang> = None;
        let mut db_change_given: Option<Satang> = None;
        for pr in p_rows {
            let p = pr.map_err(|e| e.to_string())?;
            let pm: CheckoutPaymentMethod =
                parse_enum_str(&p.0).unwrap_or(CheckoutPaymentMethod::Cash);
            if pm == CheckoutPaymentMethod::Cash {
                cash_sum += p.1;
                if db_cash_tendered.is_none() {
                    db_cash_tendered = p.2;
                }
                if db_change_given.is_none() {
                    db_change_given = p.3;
                }
            }
            if let Some(ref h) = p.6 {
                slip_hashes.push(h.clone());
            }
            payments.push(CheckoutOrderPaymentSummary {
                payment_method: pm,
                amount_satang: p.1,
                cash_tendered_satang: p.2,
                change_given_satang: p.3,
                sender_bank_code: p.4,
                slip_trans_ref_last4: p.5,
            });
        }

        let mut d_stmt = db
            .prepare(
                "SELECT variant_id, transaction_type, quantity_change_milli, unit_cost_micro_baht
                 FROM inventory_transactions
                 WHERE reference_type = 'SALES_ORDER' AND reference_id = ?1
                 ORDER BY rowid ASC",
            )
            .map_err(|e| e.to_string())?;
        let d_rows = d_stmt
            .query_map(params![sales_order_id], |r| {
                let qty_chg: MilliUnit = r.get(2)?;
                let unit_cost: MicroBaht = r.get(3)?;
                // Signed COGS: inventory outflows (`qty_chg < 0`) carry positive COGS,
                // while negative-delta modifier restocks (`qty_chg > 0`) carry negative COGS
                // so `SUM(stock_deductions[].line_cogs_micro_baht)` matches `total_cogs_micro_baht`.
                let signed_consumed_milli = -(qty_chg as i128);
                let cogs = round_div_to_i64(
                    signed_consumed_milli * (unit_cost as i128),
                    SCALE_MILLI,
                )
                .unwrap_or(0);
                Ok(StockDeductionEntryDto {
                    variant_id: r.get(0)?,
                    transaction_type: r.get(1)?,
                    quantity_change_milli: qty_chg,
                    unit_cost_micro_baht: unit_cost,
                    line_cogs_micro_baht: cogs,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut deductions = Vec::new();
        for dr in d_rows {
            deductions.push(dr.map_err(|e| e.to_string())?);
        }

        let kitchen_order_sequence_id: Option<i64> = db
            .query_row(
                "SELECT MAX(sequence_id) FROM kitchen_orders WHERE sales_order_id = ?1",
                params![sales_order_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .flatten();

        let fx_detail = match fx_tender {
            Some(f) => Some(f),
            None => db
                .query_row(
                    "SELECT new_value_redacted FROM security_audit_logs
                     WHERE event_type = 'FX_CASH_TENDER' AND target_key = ?1
                     ORDER BY rowid DESC LIMIT 1",
                    params![sales_order_id],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .and_then(|j| serde_json::from_str::<FxCashTenderDetailDto>(&j).ok()),
        };

        let construction_meta = self.load_construction_summary_on_db(db, sales_order_id)?;
        let ar_bal = construction_meta
            .as_ref()
            .and_then(|cm| cm.ar_balance_satang)
            .unwrap_or(0);

        let initial_delivery_order_id = match created_delivery_order_id {
            Some(id) => Some(id),
            None => db
                .query_row(
                    "SELECT id FROM delivery_orders WHERE sales_order_id = ?1 ORDER BY trip_sequence ASC LIMIT 1",
                    params![sales_order_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?,
        };

        let total_satang = header.14;
        let tax_satang = header.13;
        let first_pm = payments
            .first()
            .map(|p| p.payment_method)
            .unwrap_or(CheckoutPaymentMethod::Cash);
        let first_bank = payments.iter().find_map(|p| p.sender_bank_code.clone());
        let first_last4 = payments.iter().find_map(|p| p.slip_trans_ref_last4.clone());
        let payment_summary_label = format_payment_summary_label(&payments, ar_bal);

        Ok(CheckoutOrderResult {
            sales_order_id: header.0,
            idempotency_key: header.1,
            replayed_from_idempotency_key: replayed,
            receipt_number: header.2,
            abb_tax_invoice_no: header.3.unwrap_or_default(),
            outlet_id: header.4,
            terminal_id: header.5,
            shift_id: header.6,
            cashier_id: header.7,
            order_type: parse_enum_str(&header.8).unwrap_or(PosOrderType::Takeaway),
            table_or_queue_no: header.9,
            tax_mode: parse_enum_str(&header.10).unwrap_or(TaxMode::Inclusive),
            subtotal_satang: header.11,
            discount_satang: header.12,
            manual_discount_satang,
            cash_rounding_discount_satang,
            net_before_tax_satang: (total_satang - tax_satang).max(0),
            tax_satang,
            total_satang,
            total_cogs_micro_baht: header.15,
            total_cogs_micro_baht_string: Some(header.15.to_string()),
            payment_method: first_pm,
            payment_summary_label,
            cash_tendered_satang: cash_tendered_override
                .or(db_cash_tendered)
                .or_else(|| if cash_sum > 0 { Some(cash_sum) } else { None }),
            change_given_satang: change_given_override.or(db_change_given).or(Some(0)),
            fx_tender: fx_detail,
            sender_bank_code: first_bank,
            slip_trans_ref_last4: first_last4,
            slip_trans_ref_hash: slip_hashes.first().cloned(),
            slip_trans_ref_hashes: if slip_hashes.is_empty() {
                None
            } else {
                Some(slip_hashes)
            },
            kitchen_order_sequence_id,
            settled_held_bill_table_label,
            construction_meta,
            initial_delivery_order_id,
            lines,
            payments,
            stock_deductions: deductions,
            created_at: header.16,
        })
    }

    pub fn checkout_sales_order(
        &self,
        request: CheckoutOrderRequest,
    ) -> Result<CheckoutOrderResult, String> {
        if request.lines.is_empty() {
            return Err("HTTP 400 ตะกร้าสินค้าว่างเปล่า".to_string());
        }
        assert_non_negative_i64(request.discount_satang, "discountSatang")
            .map_err(|e| format!("HTTP 400 {e}"))?;

        self.pool.execute_write_immediate(|db| {
            let clean_idem = request.idempotency_key.trim();
            if clean_idem.is_empty() {
                return Err("HTTP 400 idempotencyKey is required".to_string());
            }

            if let Some((existing_so_id, existing_outlet_id)) = db
                .query_row(
                    "SELECT id, outlet_id FROM sales_orders WHERE idempotency_key = ?1",
                    params![clean_idem],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            {
                if existing_outlet_id != request.outlet_id.trim() {
                    return Err(format!(
                        "HTTP 409 Conflict: Idempotency key '{clean_idem}' already belongs to outlet '{existing_outlet_id}'"
                    ));
                }
                return self.build_checkout_result_from_db(
                    db,
                    &existing_so_id,
                    true,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                    None,
                );
            }

            let fiscal = self.get_fiscal_config_on_db(db)?;
            let _profile = self.get_verified_business_profile_on_db(db)?;
            let cashier_role = self.get_user_role_active_on_db(db, &request.cashier_id)?;
            let authorized_mgr = match request
                .authorized_by_manager_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(mgr) => Some(self.require_manager_or_owner_on_db(
                    db,
                    mgr,
                    "อนุมัติส่วนลด/ราคาพิเศษ/เครดิตเกินวงเงิน",
                )?),
                None => None,
            };
            let enforce_cashier_policy =
                cashier_role != "OWNER" && cashier_role != "MANAGER" && authorized_mgr.is_none();

            let shift_id = self.require_active_open_shift_on_db(
                db,
                request.outlet_id.trim(),
                request.terminal_id.trim(),
                Some(request.shift_id.trim()),
            )?;

            // Check optional Held Bill
            let mut held_bills = if let Some(ref hb_id) = request
                .held_bill_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some((
                    hb_id.to_string(),
                    self.read_held_bills_on_db(db, request.outlet_id.trim())?,
                ))
            } else {
                None
            };

            let mut target_held_bill = None;
            if let Some((ref hb_id, ref bills)) = held_bills {
                let Some(bill) = bills.iter().find(|b| b.id == *hb_id).cloned() else {
                    return Err(format!("HTTP 404 Held bill not found: {hb_id}"));
                };
                if let Some(ref active_tok) = bill
                    .active_claim_token
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let req_tok = request
                        .held_bill_claim_token
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if req_tok != Some(*active_tok) {
                        return Err(format!(
                            "HTTP 409 Conflict: บิลพักกำลังถูกเปิดใช้งานโดยเครื่องอื่น ({})",
                            bill.active_claimed_by_name
                                .as_deref()
                                .or(bill.active_claimed_by_user_id.as_deref())
                                .unwrap_or("another terminal")
                        ));
                    }
                }
                if let Some(exp_ver) = request.expected_held_bill_version {
                    let cur_ver = bill.version.unwrap_or(1);
                    if cur_ver != exp_ver {
                        return Err(format!(
                            "HTTP 409 Conflict: บิลพักมีการแก้ไขจากเครื่องอื่นแล้ว (expected version {exp_ver}, current {cur_ver})"
                        ));
                    }
                }
                if let Some(ref holder) = bill.active_claimed_by_user_id {
                    if holder != request.cashier_id.trim() {
                        return Err(format!(
                            "HTTP 409 บิลพักถูกถือครองโดย {}",
                            bill.active_claimed_by_name.as_deref().unwrap_or(holder)
                        ));
                    }
                }
                let incoming_as_held: Vec<HeldBillCartLineDto> = request
                    .lines
                    .iter()
                    .enumerate()
                    .map(|(i, li)| HeldBillCartLineDto {
                        cart_key: format!("CHK-{i}"),
                        variant_id: li.variant_id.clone(),
                        item_name: String::new(),
                        variant_name: String::new(),
                        sku: String::new(),
                        unit_name: String::new(),
                        quantity_milli: li.quantity_milli,
                        unit_price_satang: li.unit_price_satang,
                        override_line_total_satang: li.override_line_total_satang,
                        selected_modifier_ids: li.selected_modifier_ids.clone(),
                        is_weighted_scale: false,
                        scale_badge_text: None,
                        kds_dispatched: None,
                        guest_note: li.notes.clone(),
                        held_line_locked: None,
                        locked_min_qty_milli: None,
                        held_bill_origin_id: None,
                        uom_pack_id: li.uom_pack_id.clone(),
                        sold_uom_name: None,
                        sold_qty_milli: None,
                        sold_unit_price_satang: None,
                        conversion_factor_milli: None,
                        cut_instructions: None,
                        cutting_fee_satang: None,
                        serial_or_lot_tag: None,
                        warranty_until_iso: None,
                        tint_formula_code: None,
                    })
                    .collect();
                let deficits = self.find_held_bill_line_deficits(&bill.cart, &incoming_as_held);
                if !deficits.is_empty() && enforce_cashier_policy {
                    return Err(format!(
                        "HTTP 403 Forbidden: ไม่สามารถลดจำนวนหรือลบรายการที่ส่งครัวแล้ว ({}) โดยไม่มี PIN ผู้จัดการ",
                        deficits.join(", ")
                    ));
                }
                target_held_bill = Some(bill);
            }

            let held_bill_kitchen_dispatched = target_held_bill
                .as_ref()
                .map(|b| self.is_held_bill_kitchen_dispatched(b))
                .unwrap_or(false);
            if held_bill_kitchen_dispatched
                && request.discount_satang > 0
                && enforce_cashier_policy
            {
                return Err(
                    "HTTP 403 Forbidden: บิลที่มีรายการส่งครัวแล้วไม่สามารถใส่ส่วนลดโดยแคชเชียร์ได้ ต้องใช้ PIN ผู้จัดการ"
                        .to_string(),
                );
            }

            // Optional Construction Meta / Customer / Project / Terms / Document
            let cm: Option<&CheckoutConstructionMetaInput> = request.construction_meta.as_ref();
            let customer: Option<CustomerDto> = match cm
                .and_then(|m| m.customer_id.as_deref())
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
            let project: Option<CustomerProjectDto> = match cm
                .and_then(|m| m.project_id.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(pid) => {
                    let p = self
                        .get_customer_project_by_id_on_db(db, pid)?
                        .ok_or_else(|| format!("HTTP 404 Customer project not found: {pid}"))?;
                    if let Some(ref c) = customer {
                        if p.customer_id != c.id {
                            return Err("HTTP 400 Project belongs to another customer".to_string());
                        }
                    }
                    Some(p)
                }
                None => None,
            };

            let price_tier = cm
                .and_then(|m| m.requested_price_tier)
                .or_else(|| customer.as_ref().map(|c| c.price_tier))
                .unwrap_or(CustomerPriceTier::Retail);
            let doc_type = cm
                .and_then(|m| m.document_type)
                .unwrap_or(ConstructionDocumentType::AbbReceipt);
            let terms_mode = cm
                .and_then(|m| m.payment_terms_mode)
                .unwrap_or(ConstructionPaymentTermsMode::Immediate);

            let cust_name_snap = cm
                .and_then(|m| m.customer_name_override.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| customer.as_ref().map(|c| c.name.clone()))
                .unwrap_or_default();
            let cust_tax_id_snap = cm
                .and_then(|m| m.customer_tax_id_override.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| customer.as_ref().map(|c| c.tax_id.clone()))
                .unwrap_or_default();
            let cust_branch_snap = cm
                .and_then(|m| m.customer_branch_code_override.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| customer.as_ref().map(|c| c.branch_code.clone()))
                .unwrap_or_else(|| "00000".to_string());
            let cust_addr_snap = cm
                .and_then(|m| m.customer_address_override.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .or_else(|| customer.as_ref().map(|c| c.billing_address.clone()))
                .unwrap_or_default();

            if doc_type == ConstructionDocumentType::FullTaxInvoice
                && (cust_name_snap.is_empty() || cust_tax_id_snap.is_empty())
            {
                return Err(
                    "HTTP 400 การออกใบกำกับภาษีเต็มรูปต้องระบุชื่อผู้ซื้อและเลขประจำตัวผู้เสียภาษี"
                        .to_string(),
                );
            }
            if matches!(
                terms_mode,
                ConstructionPaymentTermsMode::Deposit | ConstructionPaymentTermsMode::CreditAr
            ) && customer.is_none()
            {
                return Err(
                    "HTTP 400 การขายแบบมัดจำหรือขายเชื่อ (Credit AR) ต้องเลือกลูกค้าในระบบ"
                        .to_string(),
                );
            }
            if terms_mode == ConstructionPaymentTermsMode::CreditAr {
                if let Some(ref c) = customer {
                    if !c.credit_enabled {
                        return Err(format!(
                            "HTTP 403 Forbidden: ลูกค้า {} ยังไม่ได้เปิดใช้งานวงเงินสินเชื่อ",
                            c.name
                        ));
                    }
                }
            }

            // Load BOM edges, deleted variants, catalog, and modifiers
            let deleted_variants = self.read_deleted_variant_id_set(db)?;
            let bom_edges = self.list_bom_edges_on_db(db)?;

            struct CatalogEntry {
                variant_id: String,
                item_id: String,
                item_name: String,
                variant_name: String,
                unit_name: String,
                price_satang: Satang,
                in_stock_milli: MilliUnit,
                average_cost_micro_baht: MicroBaht,
                is_composite: bool,
                use_production: bool,
                is_weighted_scale: bool,
                track_stock: bool,
                station_raw: String,
            }
            let mut catalog_map: HashMap<String, CatalogEntry> = HashMap::new();
            {
                let mut stmt = db
                    .prepare(
                        "SELECT v.id, v.item_id, i.name, v.variant_name, i.unit_name, v.price_satang,
                                COALESCE(il.in_stock_milli, 0),
                                COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht),
                                i.is_composite, i.use_production, i.is_weighted_scale,
                                COALESCE(i.track_stock, 1), COALESCE(c.kitchen_station, 'MAIN')
                         FROM item_variants v
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN categories c ON c.id = i.category_id
                         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                         WHERE v.active = 1 AND i.active = 1",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![request.outlet_id.trim()], |r| {
                        Ok(CatalogEntry {
                            variant_id: r.get(0)?,
                            item_id: r.get(1)?,
                            item_name: r.get(2)?,
                            variant_name: r.get(3)?,
                            unit_name: r.get(4)?,
                            price_satang: r.get(5)?,
                            in_stock_milli: r.get(6)?,
                            average_cost_micro_baht: r.get(7)?,
                            is_composite: r.get::<_, i64>(8)? == 1,
                            use_production: r.get::<_, i64>(9)? == 1,
                            is_weighted_scale: r.get::<_, i64>(10)? == 1,
                            track_stock: r.get::<_, i64>(11)? == 1,
                            station_raw: r.get(12)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let entry = r.map_err(|e| e.to_string())?;
                    if !deleted_variants.contains(&entry.variant_id) {
                        catalog_map.insert(entry.variant_id.clone(), entry);
                    }
                }
            }

            let snap_map: HashMap<String, VariantStockSnapshot> = catalog_map
                .values()
                .map(|c| {
                    (
                        c.variant_id.clone(),
                        VariantStockSnapshot {
                            variant_id: c.variant_id.clone(),
                            is_composite: c.is_composite,
                            use_production: c.use_production,
                            average_cost_micro_baht: c.average_cost_micro_baht,
                        },
                    )
                })
                .collect();

            struct ModifierGroupRule {
                name: String,
                selection_type: String,
                min_selections: i64,
                max_selections: i64,
            }
            let mut mod_group_rules: HashMap<String, ModifierGroupRule> = HashMap::new();
            {
                let mut stmt = db
                    .prepare(
                        "SELECT id, name, selection_type, min_selections, max_selections
                         FROM modifier_groups",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            ModifierGroupRule {
                                name: r.get(1)?,
                                selection_type: r.get(2)?,
                                min_selections: r.get(3)?,
                                max_selections: r.get(4)?,
                            },
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let (gid, rule) = r.map_err(|e| e.to_string())?;
                    mod_group_rules.insert(gid, rule);
                }
            }

            let mut mod_map: HashMap<String, ModifierDto> = HashMap::new();
            {
                let mut stmt = db
                    .prepare(
                        "SELECT id, modifier_group_id, name, price_delta_satang, modifier_mode,
                                component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points
                         FROM modifiers",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| {
                        let mode_s: String = r.get(4)?;
                        let role_s: Option<String> = r.get(7)?;
                        Ok(ModifierDto {
                            id: r.get(0)?,
                            modifier_group_id: r.get(1)?,
                            name: r.get(2)?,
                            price_delta_satang: r.get(3)?,
                            modifier_mode: parse_enum_str(&mode_s)
                                .unwrap_or(ModifierMode::FixedQtyDelta),
                            component_variant_id: r.get(5)?,
                            quantity_delta_milli: r.get(6)?,
                            target_component_role: role_s
                                .as_deref()
                                .and_then(parse_enum_str::<ComponentRole>),
                            scale_basis_points: r.get(8)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let m = r.map_err(|e| e.to_string())?;
                    mod_map.insert(m.id.clone(), m);
                }
            }

            struct PrepLine {
                variant_id: String,
                item_name: String,
                variant_name: String,
                sold_uom_name: String,
                sold_qty_milli: MilliUnit,
                conversion_factor_milli: MilliUnit,
                base_qty_milli: MilliUnit,
                sold_unit_price_satang: Satang,
                base_unit_price_satang: Satang,
                modifiers_total_satang: Satang,
                line_total_satang: Satang,
                line_cogs_micro_baht: MicroBaht,
                uom_pack_id: Option<String>,
                cut_instructions: String,
                cutting_fee_satang: Satang,
                serial_or_lot_tag: String,
                warranty_until_iso: Option<String>,
                tint_formula_code: String,
                bin_location_snapshot: String,
                guest_note: String,
                station: String,
                picked_mods: Vec<ModifierDto>,
                deductions: Vec<(String, String, MilliUnit, MicroBaht, MicroBaht)>, // (variant_id, tx_type, qty_chg, unit_cost, line_cogs)
            }

            let mut prep_lines: Vec<PrepLine> = Vec::with_capacity(request.lines.len());
            let mut merch_and_cut_subtotal_satang: Satang = 0;
            let mut merch_only_subtotal_satang: Satang = 0;
            let mut cutting_fee_total_satang: Satang = 0;
            let mut total_weight_grams: i64 = 0;
            let mut total_cogs_micro_baht: MicroBaht = 0;
            let mut net_stock_delta_per_variant: HashMap<String, MilliUnit> = HashMap::new();

            for line in &request.lines {
                let req_sold_qty = line.sold_qty_milli.unwrap_or(line.quantity_milli);
                let req_sold_unit_price =
                    line.sold_unit_price_satang.unwrap_or(line.unit_price_satang);
                if line.quantity_milli <= 0 || req_sold_qty <= 0 {
                    return Err("HTTP 400 items[].quantityMilli / soldQtyMilli must be > 0".to_string());
                }
                assert_non_negative_i64(req_sold_unit_price, "items[].unitPriceSatang")
                    .map_err(|e| format!("HTTP 400 {e}"))?;

                let Some(cat) = catalog_map.get(line.variant_id.trim()) else {
                    return Err(format!("HTTP 404 Active variant not found: {}", line.variant_id));
                };

                let resolved = self.resolve_authoritative_construction_line_on_db(
                    db,
                    request.outlet_id.trim(),
                    &cat.variant_id,
                    &cat.unit_name,
                    cat.price_satang,
                    line.uom_pack_id.as_deref(),
                    req_sold_qty,
                    price_tier,
                )?;

                let effective_sold_unit_price = if cat.is_weighted_scale && enforce_cashier_policy {
                    if line.override_line_total_satang.is_none() {
                        if req_sold_unit_price <= 0 {
                            return Err(format!(
                                "HTTP 403 Forbidden: สินค้าชั่งน้ำหนัก {} ต้องมีราคาขายมากกว่า 0 หรือต้องได้รับอนุมัติจากผู้จัดการ (Manager PIN)",
                                cat.item_name
                            ));
                        }
                        if resolved.authoritative_sold_unit_price_satang > 0
                            && req_sold_unit_price < resolved.authoritative_sold_unit_price_satang
                        {
                            return Err(format!(
                                "HTTP 403 Forbidden: แคชเชียร์ไม่สามารถลดราคาต่อหน่วยสินค้าชั่งน้ำหนัก ({}) ของ {} โดยไม่มี PIN ผู้จัดการ",
                                resolved.authoritative_sold_unit_price_satang, cat.item_name
                            ));
                        }
                    }
                    if req_sold_unit_price > 0 {
                        req_sold_unit_price
                    } else {
                        resolved.authoritative_sold_unit_price_satang
                    }
                } else if req_sold_unit_price > 0 || !enforce_cashier_policy {
                    if enforce_cashier_policy
                        && req_sold_unit_price < resolved.authoritative_sold_unit_price_satang
                    {
                        return Err(format!(
                            "HTTP 403 Forbidden: แคชเชียร์ไม่สามารถขายต่ำกว่าราคาตั้ง ({}) ของสินค้า {} โดยไม่มี PIN ผู้จัดการ",
                            resolved.authoritative_sold_unit_price_satang, cat.item_name
                        ));
                    }
                    req_sold_unit_price
                } else {
                    resolved.authoritative_sold_unit_price_satang
                };

                let min_margin_bps = resolved.spec.as_ref().map(|s| s.min_margin_bps).unwrap_or(0);
                let block_below = resolved
                    .spec
                    .as_ref()
                    .map(|s| s.block_below_cost)
                    .unwrap_or(false);
                if block_below && authorized_mgr.is_none() {
                    let floor = is_below_floor_price(
                        effective_sold_unit_price,
                        resolved.conversion_factor_milli,
                        resolved.mac_micro_baht,
                        min_margin_bps,
                    )
                    .map_err(|e| format!("HTTP 400 {e:?}"))?;
                    if floor.below_floor {
                        return Err(format!(
                            "HTTP 403 Forbidden: ราคาขาย {} ({}) ต่ำกว่าต้นทุน/กำไรขั้นต่ำ ต้องใช้ PIN ผู้จัดการ",
                            cat.item_name, effective_sold_unit_price
                        ));
                    }
                }

                // Resolve & validate modifiers (deduplicate + enforce group rules & non-negative price)
                let allowed_groups =
                    self.resolve_item_modifier_group_ids_on_db(db, &cat.item_id, None, None)?;
                let mut picked_mods = Vec::new();
                let mut single_mod_satang: Satang = 0;
                let mut seen_mod_ids: HashSet<String> = HashSet::new();
                let mut count_by_group: HashMap<String, i64> = HashMap::new();
                for mid in &line.selected_modifier_ids {
                    let clean_mid = mid.trim();
                    if !seen_mod_ids.insert(clean_mid.to_string()) {
                        return Err(format!(
                            "HTTP 400 Bad Request: Duplicate modifier '{clean_mid}' on {}",
                            cat.item_name
                        ));
                    }
                    let Some(m) = mod_map.get(clean_mid) else {
                        return Err(format!("HTTP 404 Modifier not found: {mid}"));
                    };
                    if m.price_delta_satang < 0 {
                        return Err(format!(
                            "HTTP 400 Bad Request: Modifier '{}' has negative price delta ({})",
                            m.name, m.price_delta_satang
                        ));
                    }
                    if let Some(ref groups) = allowed_groups {
                        if !groups.contains(&m.modifier_group_id) {
                            return Err(format!(
                                "HTTP 400 Modifier {} is not bound to {}",
                                m.name, cat.item_name
                            ));
                        }
                    }
                    let grp_cnt = count_by_group
                        .entry(m.modifier_group_id.clone())
                        .or_insert(0);
                    *grp_cnt += 1;
                    if let Some(rule) = mod_group_rules.get(&m.modifier_group_id) {
                        if rule.selection_type.eq_ignore_ascii_case("SINGLE") && *grp_cnt > 1 {
                            return Err(format!(
                                "HTTP 400 Bad Request: Modifier group '{}' allows at most 1 selection",
                                rule.name
                            ));
                        }
                        if *grp_cnt > rule.max_selections.max(1) {
                            return Err(format!(
                                "HTTP 400 Bad Request: Modifier group '{}' exceeds max selections ({})",
                                rule.name, rule.max_selections
                            ));
                        }
                    }
                    single_mod_satang = single_mod_satang
                        .checked_add(m.price_delta_satang)
                        .ok_or_else(|| "HTTP 400 Modifier price overflow".to_string())?;
                    picked_mods.push(m.clone());
                }
                if let Some(ref groups) = allowed_groups {
                    for gid in groups {
                        if let Some(rule) = mod_group_rules.get(gid) {
                            let picked_cnt = count_by_group.get(gid).copied().unwrap_or(0);
                            if rule.min_selections > 0 && picked_cnt < rule.min_selections {
                                return Err(format!(
                                    "HTTP 400 Bad Request: Modifier group '{}' requires at least {} selection(s) on {}",
                                    rule.name, rule.min_selections, cat.item_name
                                ));
                            }
                        }
                    }
                }

                let mods_total_line = round_div_to_i64(
                    (req_sold_qty as i128) * (single_mod_satang as i128),
                    SCALE_MILLI,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;
                let cutting_fee = match line.cutting_fee_satang {
                    Some(v) if v < 0 => {
                        return Err("HTTP 400 Bad Request: cuttingFeeSatang cannot be negative".to_string());
                    }
                    Some(v) => v,
                    None => 0,
                };
                let merch_line_satang = match line.override_line_total_satang {
                    Some(ov) if !enforce_cashier_policy => {
                        if ov < 0 {
                            return Err("HTTP 400 overrideLineTotalSatang cannot be negative".to_string());
                        }
                        ov
                    }
                    Some(ov) if cat.is_weighted_scale => {
                        if ov <= 0 {
                            return Err(format!(
                                "HTTP 403 Forbidden: ยอดรวมสินค้าชั่งน้ำหนัก {} ต้องมากกว่า 0 หรือต้องใช้ PIN ผู้จัดการ",
                                cat.item_name
                            ));
                        }
                        if resolved.authoritative_sold_unit_price_satang > 0 {
                            let expected = round_div_to_i64(
                                (req_sold_qty as i128)
                                    * ((resolved.authoritative_sold_unit_price_satang
                                        + single_mod_satang)
                                        as i128),
                                SCALE_MILLI,
                            )
                            .map_err(|e| format!("HTTP 400 {e:?}"))?;
                            if (ov - expected).abs() > 100 {
                                return Err(format!(
                                    "HTTP 403 Forbidden: ยอดรวมสินค้าชั่งน้ำหนัก {} ({ov}) ต่างจากราคาตั้งตามน้ำหนัก ({expected}) เกินเกณฑ์ ต้องใช้ PIN ผู้จัดการ",
                                    cat.item_name
                                ));
                            }
                        }
                        ov
                    }
                    Some(ov) => {
                        let expected = round_div_to_i64(
                            (req_sold_qty as i128)
                                * ((resolved.authoritative_sold_unit_price_satang + single_mod_satang)
                                    as i128),
                            SCALE_MILLI,
                        )
                        .map_err(|e| format!("HTTP 400 {e:?}"))?;
                        if ov < expected {
                            return Err(
                                "HTTP 403 Forbidden: แคชเชียร์ไม่สามารถลดราคาสุทธิบรรทัดสินค้าได้โดยไม่มี PIN ผู้จัดการ"
                                    .to_string(),
                            );
                        }
                        ov
                    }
                    None => round_div_to_i64(
                        (req_sold_qty as i128)
                            * ((effective_sold_unit_price + single_mod_satang) as i128),
                        SCALE_MILLI,
                    )
                    .map_err(|e| format!("HTTP 400 {e:?}"))?,
                };
                let line_total_satang = merch_line_satang
                    .checked_add(cutting_fee)
                    .ok_or_else(|| "HTTP 400 Line total overflow".to_string())?;
                merch_only_subtotal_satang = merch_only_subtotal_satang
                    .checked_add(merch_line_satang)
                    .ok_or_else(|| "HTTP 400 Subtotal overflow".to_string())?;
                cutting_fee_total_satang = cutting_fee_total_satang
                    .checked_add(cutting_fee)
                    .ok_or_else(|| "HTTP 400 Cutting fee overflow".to_string())?;
                merch_and_cut_subtotal_satang = merch_and_cut_subtotal_satang
                    .checked_add(line_total_satang)
                    .ok_or_else(|| "HTTP 400 Order subtotal overflow".to_string())?;

                let weight_per_unit = resolved
                    .spec
                    .as_ref()
                    .map(|s| s.weight_grams_per_base_unit)
                    .unwrap_or(0);
                total_weight_grams +=
                    compute_line_weight_grams(resolved.base_qty_milli, weight_per_unit)
                        .map_err(|e| format!("HTTP 400 {e:?}"))?;

                let warranty_until = line
                    .warranty_until_iso
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .or_else(|| {
                        resolved.spec.as_ref().and_then(|s| {
                            self.compute_warranty_until_ymd(s.default_warranty_days, fiscal.country_code)
                        })
                    });

                let applied_mods: Vec<AppliedModifierInput> = picked_mods
                    .iter()
                    .map(|m| AppliedModifierInput {
                        modifier_mode: m.modifier_mode,
                        component_variant_id: m.component_variant_id.clone(),
                        quantity_delta_milli: m.quantity_delta_milli,
                        target_component_role: m.target_component_role,
                        scale_basis_points: m.scale_basis_points,
                    })
                    .collect();

                let raw_snap = snap_map
                    .get(&cat.variant_id)
                    .cloned()
                    .expect("snap must exist");

                let raw_deds = compute_multilevel_bom_deductions(
                    &raw_snap,
                    resolved.base_qty_milli,
                    &applied_mods,
                    &snap_map,
                    &bom_edges,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;

                let mut merged_deds = Vec::new();
                let mut line_cogs_signed_i128: i128 = 0;
                for d in raw_deds {
                    if d.quantity_change_milli == 0 {
                        continue;
                    }
                    let target_tracks_stock = catalog_map
                        .get(&d.variant_id)
                        .map(|c| c.track_stock)
                        .unwrap_or(true);
                    if !target_tracks_stock {
                        continue;
                    }
                    let net_slot = net_stock_delta_per_variant
                        .entry(d.variant_id.clone())
                        .or_insert(0);
                    *net_slot = net_slot
                        .checked_add(d.quantity_change_milli)
                        .ok_or_else(|| "HTTP 400 Stock delta overflow".to_string())?;
                    line_cogs_signed_i128 = line_cogs_signed_i128
                        .checked_add(d.line_cogs_micro_baht as i128)
                        .ok_or_else(|| "HTTP 400 Line COGS overflow".to_string())?;
                    merged_deds.push((
                        d.variant_id,
                        d.transaction_type.to_string(),
                        d.quantity_change_milli,
                        d.unit_cost_micro_baht.max(0),
                        d.line_cogs_micro_baht,
                    ));
                }
                let line_cogs: MicroBaht = i64::try_from(line_cogs_signed_i128.max(0))
                    .map_err(|_| "HTTP 400 Line COGS i64 overflow".to_string())?;
                total_cogs_micro_baht = total_cogs_micro_baht
                    .checked_add(line_cogs)
                    .ok_or_else(|| "HTTP 400 Total COGS overflow".to_string())?;

                let st_up = cat.station_raw.trim().to_ascii_uppercase();
                let kds_station = if st_up.is_empty() || st_up == "NONE" || st_up == "PREP" {
                    "MAIN".to_string()
                } else {
                    st_up
                };

                let base_unit_price = if resolved.conversion_factor_milli == (SCALE_MILLI as MilliUnit) {
                    effective_sold_unit_price
                } else {
                    round_div_to_i64(
                        (effective_sold_unit_price as i128) * SCALE_MILLI,
                        resolved.conversion_factor_milli.max(1) as i128,
                    )
                    .unwrap_or(effective_sold_unit_price)
                };

                prep_lines.push(PrepLine {
                    variant_id: cat.variant_id.clone(),
                    item_name: cat.item_name.clone(),
                    variant_name: cat.variant_name.clone(),
                    sold_uom_name: resolved.sold_uom_name,
                    sold_qty_milli: req_sold_qty,
                    conversion_factor_milli: resolved.conversion_factor_milli,
                    base_qty_milli: resolved.base_qty_milli,
                    sold_unit_price_satang: effective_sold_unit_price,
                    base_unit_price_satang: base_unit_price,
                    modifiers_total_satang: mods_total_line,
                    line_total_satang,
                    line_cogs_micro_baht: line_cogs,
                    uom_pack_id: resolved.uom_pack.map(|u| u.id),
                    cut_instructions: line.cut_instructions.as_deref().unwrap_or("").trim().to_string(),
                    cutting_fee_satang: cutting_fee,
                    serial_or_lot_tag: line.serial_or_lot_tag.as_deref().unwrap_or("").trim().to_string(),
                    warranty_until_iso: warranty_until,
                    tint_formula_code: line.tint_formula_code.as_deref().unwrap_or("").trim().to_string(),
                    bin_location_snapshot: resolved
                        .spec
                        .map(|s| s.bin_location)
                        .unwrap_or_default(),
                    guest_note: line.notes.as_deref().unwrap_or("").trim().to_string(),
                    station: kds_station,
                    picked_mods,
                    deductions: merged_deds,
                });
            }

            // Negative-stock guard on CONSOLIDATED net delta per variant BEFORE mutating database
            for (vid, net_delta) in &net_stock_delta_per_variant {
                if *net_delta < 0 {
                    let needed = -*net_delta;
                    let avail = catalog_map.get(vid).map(|c| c.in_stock_milli).unwrap_or(0);
                    if avail < needed {
                        let nm = catalog_map
                            .get(vid)
                            .map(|c| c.item_name.as_str())
                            .unwrap_or(vid.as_str());
                        return Err(format!(
                            "HTTP 409 สินค้า/วัตถุดิบ {nm} คงเหลือไม่เพียงพอ (ต้องการ {needed}, คงเหลือ {avail})"
                        ));
                    }
                }
            }

            // Cashier 10% bill discount ceiling
            if enforce_cashier_policy && request.discount_satang > 0 {
                let max_cashier_disc = round_div_to_i64(
                    (merch_and_cut_subtotal_satang as i128) * 1_000,
                    SCALE_BASIS_POINTS,
                )
                .map_err(|e| format!("HTTP 400 {e:?}"))?;
                if request.discount_satang > max_cashier_disc {
                    return Err(
                        "HTTP 403 Forbidden: ส่วนลดท้ายบิลเกิน 10% ต้องได้รับอนุมัติจากผู้จัดการ (Manager PIN)"
                            .to_string(),
                    );
                }
            }

            let delivery_fee_satang = match cm.and_then(|m| m.delivery_fee_satang) {
                Some(v) if v < 0 => {
                    return Err("HTTP 400 Bad Request: deliveryFeeSatang cannot be negative".to_string());
                }
                Some(v) => v,
                None => 0,
            };
            let delivery_fee_taxable = cm.and_then(|m| m.delivery_fee_taxable).unwrap_or(false);

            let has_cash_payment = match request.split_payments.as_ref().filter(|v| !v.is_empty()) {
                Some(splits) => splits
                    .iter()
                    .any(|sp| sp.payment_method == CheckoutPaymentMethod::Cash),
                None => request.payment_method == CheckoutPaymentMethod::Cash,
            };
            let apply_cash_rounding =
                terms_mode == ConstructionPaymentTermsMode::Immediate && has_cash_payment;

            let fin = compute_construction_financial_totals(&ConstructionFinancialTotalsInput {
                merchandise_and_cut_subtotal_satang: merch_and_cut_subtotal_satang,
                discount_satang: request.discount_satang,
                delivery_fee_satang,
                delivery_fee_taxable,
                vat_rate_bps: fiscal.vat_rate_bps,
                tax_mode: request.tax_mode,
                currency_code: fiscal.currency_code,
                apply_cash_rounding,
                cash_rounding_step_major: fiscal.cash_rounding_step_major,
            })
            .map_err(|e| format!("HTTP 400 {e:?}"))?;

            // Payment terms & amount due immediately
            let amount_due_now_satang: Satang = match terms_mode {
                ConstructionPaymentTermsMode::Immediate => fin.total_satang,
                ConstructionPaymentTermsMode::CreditAr => {
                    let imm = cm.and_then(|m| m.immediate_paid_satang).unwrap_or(0);
                    if imm < 0 || imm >= fin.total_satang {
                        return Err(
                            "HTTP 400 immediatePaidSatang สำหรับขายเชื่อต้องน้อยกว่ายอดสุทธิ"
                                .to_string(),
                        );
                    }
                    imm
                }
                ConstructionPaymentTermsMode::Deposit => {
                    let imm = cm.and_then(|m| m.immediate_paid_satang).unwrap_or(0);
                    if imm <= 0 || imm >= fin.total_satang {
                        return Err(
                            "HTTP 400 การขายแบบมัดจำต้องระบุยอดมัดจำที่ชำระทันทีมากกว่า 0 และน้อยกว่ายอดบิล"
                                .to_string(),
                        );
                    }
                    imm
                }
            };
            let ar_balance_satang = (fin.total_satang - amount_due_now_satang).max(0);

            if ar_balance_satang > 0 && terms_mode == ConstructionPaymentTermsMode::CreditAr {
                if let Some(ref c) = customer {
                    let summary = self.get_customer_ar_summary_on_db(db, &c.id)?;
                    if c.credit_limit_satang > 0
                        && summary.total_unpaid_balance_satang + ar_balance_satang
                            > c.credit_limit_satang
                        && authorized_mgr.is_none()
                    {
                        return Err(format!(
                            "HTTP 409 ลูกค้า {} ใช้วงเงินสินเชื่อเกินกำหนด (วงเงิน {}, คงค้างปัจจุบัน {}) ต้องใช้ PIN ผู้จัดการ",
                            c.name, c.credit_limit_satang, summary.total_unpaid_balance_satang
                        ));
                    }
                }
            }

            // Prepare payment legs + FX + slip verification
            struct PrepPay {
                method: CheckoutPaymentMethod,
                amount_satang: Satang,
                cash_tendered_satang: Option<Satang>,
                change_given_satang: Option<Satang>,
                bank_code: Option<String>,
                last4: Option<String>,
                slip_hash: Option<String>,
            }
            let mut pay_legs: Vec<PrepPay> = Vec::new();
            let mut cash_tendered_out: Option<Satang> = None;
            let mut change_given_out: Satang = 0;
            let mut net_cash_added_to_drawer: Satang = 0;
            let mut fx_detail: Option<FxCashTenderDetailDto> = None;
            let mut seen_hashes = HashSet::new();

            let require_qr_slip = fiscal.country_code == CountryCode::Th
                || (fiscal.country_code == CountryCode::La
                    && fiscal.lao_qr_verification_policy == LaoQrVerificationPolicy::StrictRef);

            if amount_due_now_satang > 0 {
                if let Some(ref splits) = request.split_payments.as_ref().filter(|v| !v.is_empty()) {
                    let mut sum_split = 0i64;
                    let mut split_cash_tendered_sum = 0i64;
                    for sp in *splits {
                        if sp.amount_satang <= 0 {
                            return Err("HTTP 400 splitPayments[].amountSatang must be > 0".to_string());
                        }
                        sum_split = sum_split
                            .checked_add(sp.amount_satang)
                            .ok_or_else(|| "HTTP 400 Split payment sum overflow".to_string())?;
                        let (bank_code, last4, slip_hash) =
                            if sp.payment_method == CheckoutPaymentMethod::PromptpayQr {
                                if let Some(raw) = sp
                                    .slip_trans_ref_raw
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                {
                                    let parsed = self.compute_canonical_transfer_slip_hash(
                                        raw,
                                        fiscal.country_code,
                                        sp.slip_sender_bank_code.as_deref(),
                                        false,
                                    )?;
                                    if !seen_hashes.insert(parsed.hash.clone()) {
                                        return Err("HTTP 409 Conflict: สลิปโอนเงินซ้ำในบิลเดียวกัน".to_string());
                                    }
                                    self.check_slip_not_replayed_on_db(db, &parsed.hash)?;
                                    (Some(parsed.bank_code), Some(parsed.last4), Some(parsed.hash))
                                } else if require_qr_slip {
                                    return Err(
                                        "HTTP 422 Unprocessable Entity: กรุณาสแกนสลิปโอนเงินหรือระบุเลขอ้างอิงสลิปสำหรับขาชำระ QR"
                                            .to_string(),
                                    );
                                } else {
                                    (sp.slip_sender_bank_code.clone(), None, None)
                                }
                            } else {
                                (None, None, None)
                            };
                        let (leg_tendered, leg_change) =
                            if sp.payment_method == CheckoutPaymentMethod::Cash {
                                let tendered = sp.cash_tendered_satang.unwrap_or(sp.amount_satang);
                                if tendered < sp.amount_satang {
                                    return Err(format!(
                                        "HTTP 400 เงินสดที่รับมาในขาแยกจ่าย ({tendered}) น้อยกว่ายอดชำระ ({})",
                                        sp.amount_satang
                                    ));
                                }
                                let chg = tendered - sp.amount_satang;
                                split_cash_tendered_sum = split_cash_tendered_sum
                                    .checked_add(tendered)
                                    .ok_or_else(|| "HTTP 400 Cash tendered overflow".to_string())?;
                                change_given_out = change_given_out
                                    .checked_add(chg)
                                    .ok_or_else(|| "HTTP 400 Change overflow".to_string())?;
                                net_cash_added_to_drawer = net_cash_added_to_drawer
                                    .checked_add(sp.amount_satang)
                                    .ok_or_else(|| "HTTP 400 Drawer cash overflow".to_string())?;
                                (Some(tendered), Some(chg))
                            } else {
                                (None, None)
                            };
                        pay_legs.push(PrepPay {
                            method: sp.payment_method,
                            amount_satang: sp.amount_satang,
                            cash_tendered_satang: leg_tendered,
                            change_given_satang: leg_change,
                            bank_code,
                            last4,
                            slip_hash,
                        });
                    }
                    if sum_split != amount_due_now_satang {
                        return Err(format!(
                            "HTTP 400 ผลรวม Split Payment ({sum_split}) ไม่ตรงกับยอดที่ต้องชำระ ({amount_due_now_satang})"
                        ));
                    }
                    cash_tendered_out = if split_cash_tendered_sum > 0 {
                        Some(split_cash_tendered_sum)
                    } else {
                        None
                    };
                } else if let Some(fx_curr) = request.foreign_tender_currency {
                    if fiscal.country_code != CountryCode::La || !fiscal.fx_rates.enabled {
                        return Err(
                            "HTTP 400 Foreign currency cash tender is disabled or only enabled for LA terminals"
                                .to_string(),
                        );
                    }
                    if request.payment_method != CheckoutPaymentMethod::Cash {
                        return Err("HTTP 400 Foreign tender requires CASH payment method".to_string());
                    }
                    let foreign_amt = request
                        .foreign_tender_amount_satang
                        .ok_or_else(|| "HTTP 400 foreignTenderAmountSatang is required".to_string())?;
                    if foreign_amt <= 0 {
                        return Err("HTTP 400 foreignTenderAmountSatang must be > 0".to_string());
                    }
                    let rate = match fx_curr {
                        ForeignTenderCurrencyCode::Thb => fiscal.fx_rates.thb_to_lak_rate,
                        ForeignTenderCurrencyCode::Usd => fiscal.fx_rates.usd_to_lak_rate,
                    };
                    if rate <= 0 {
                        return Err("HTTP 400 Configured FX rate must be > 0".to_string());
                    }
                    let eq_base = foreign_minor_to_base_lak_minor(foreign_amt, rate)
                        .map_err(|e| format!("HTTP 400 {e:?}"))?;
                    if eq_base < amount_due_now_satang {
                        return Err(format!(
                            "HTTP 400 เงินสกุลต่างประเทศเทียบเท่า ({eq_base}) น้อยกว่ายอดชำระ ({amount_due_now_satang})"
                        ));
                    }
                    // Round LAK cash change to configured Lao banknote step (500 / 1000 LAK)
                    // so cashiers always dispense physical LAK notes and drawer native LAK stays exact.
                    let raw_change_lak = eq_base - amount_due_now_satang;
                    let step_major =
                        normalize_cash_rounding_step_major(fiscal.cash_rounding_step_major);
                    let change_lak = if step_major > 0 && raw_change_lak > 0 {
                        let step_minor = (step_major as i128) * 100;
                        let rounded_steps = round_div_i128(raw_change_lak as i128, step_minor)
                            .map_err(|e| format!("HTTP 400 {e:?}"))?;
                        to_safe_i64(rounded_steps * step_minor, "fx_cash_change_lak")
                            .map_err(|e| format!("HTTP 400 {e:?}"))?
                            .min(eq_base)
                    } else {
                        raw_change_lak
                    };
                    change_given_out = change_lak;
                    // Net base value added to drawer = `+eq_base (foreign tray) - change_lak (native LAK tray)`.
                    // When `change_lak == raw_change_lak` this equals `amount_due_now_satang` identically;
                    // when rounded, `expected_native_base_cash_in_drawer = expected_cash - eq_base = opening - change_lak`
                    // so blind-drop variance stays exact 0 with physical banknotes.
                    net_cash_added_to_drawer = (eq_base - change_lak).max(0);
                    cash_tendered_out = Some(amount_due_now_satang);
                    fx_detail = Some(FxCashTenderDetailDto {
                        currency: fx_curr,
                        foreign_amount_satang: foreign_amt,
                        exchange_rate_whole_lak: rate,
                        equivalent_base_satang: eq_base,
                        change_given_base_satang: change_lak,
                    });
                    pay_legs.push(PrepPay {
                        method: CheckoutPaymentMethod::Cash,
                        amount_satang: amount_due_now_satang,
                        cash_tendered_satang: Some(eq_base),
                        change_given_satang: Some(change_lak),
                        bank_code: Some(format!("FX:{}", enum_to_string(&fx_curr))),
                        last4: None,
                        slip_hash: None,
                    });
                } else {
                    let (cash_t, chg, bank_code, last4, slip_hash) = match request.payment_method {
                        CheckoutPaymentMethod::Cash => {
                            let tendered = request
                                .cash_tendered_satang
                                .unwrap_or(amount_due_now_satang);
                            if tendered < amount_due_now_satang {
                                return Err(format!(
                                    "HTTP 400 เงินสดที่รับมา ({tendered}) น้อยกว่ายอดที่ต้องชำระ ({amount_due_now_satang})"
                                ));
                            }
                            let ch = tendered - amount_due_now_satang;
                            change_given_out = ch;
                            cash_tendered_out = Some(tendered);
                            net_cash_added_to_drawer = amount_due_now_satang;
                            (Some(tendered), Some(ch), None, None, None)
                        }
                        CheckoutPaymentMethod::PromptpayQr => {
                            if let Some(raw) = request
                                .slip_trans_ref_raw
                                .as_deref()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                let parsed = self.compute_canonical_transfer_slip_hash(
                                    raw,
                                    fiscal.country_code,
                                    request.slip_sender_bank_code.as_deref(),
                                    false,
                                )?;
                                self.check_slip_not_replayed_on_db(db, &parsed.hash)?;
                                (
                                    None,
                                    None,
                                    Some(parsed.bank_code),
                                    Some(parsed.last4),
                                    Some(parsed.hash),
                                )
                            } else if require_qr_slip {
                                return Err(
                                    "HTTP 422 Unprocessable Entity: กรุณาสแกนสลิปโอนเงินหรือระบุเลขอ้างอิงสลิปก่อนยืนยันการรับชำระ QR"
                                        .to_string(),
                                );
                            } else {
                                (None, None, request.slip_sender_bank_code.clone(), None, None)
                            }
                        }
                        CheckoutPaymentMethod::Card | CheckoutPaymentMethod::Voucher => {
                            (None, None, None, None, None)
                        }
                    };
                    pay_legs.push(PrepPay {
                        method: request.payment_method,
                        amount_satang: amount_due_now_satang,
                        cash_tendered_satang: cash_t,
                        change_given_satang: chg,
                        bank_code,
                        last4,
                        slip_hash,
                    });
                }
            }

            // Generate document numbers & IDs
            let compact = store_local_yyyymmdd(fiscal.country_code);
            let sales_order_id = new_prefixed_id("SO");
            let receipt_number = next_pos_doc_number_on_db(
                db,
                "sales_orders",
                "receipt_number",
                "RCP",
                &compact,
            )?;
            let existing_abb_prefix = format!(
                "{}-{}-",
                if fiscal.country_code == CountryCode::La {
                    "INV-LA"
                } else {
                    "ABB"
                },
                compact
            );
            let abb_seq: u64 = {
                let mut stmt = db
                    .prepare(
                        "SELECT abb_tax_invoice_no FROM sales_orders WHERE abb_tax_invoice_no LIKE ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![format!("{existing_abb_prefix}%")], |r| {
                        r.get::<_, Option<String>>(0)
                    })
                    .map_err(|e| e.to_string())?;
                let mut max_n = 0u64;
                for r in rows {
                    if let Some(val) = r.map_err(|e| e.to_string())? {
                        if let Some(tail) = val.strip_prefix(&existing_abb_prefix) {
                            if let Ok(n) = tail.parse::<u64>() {
                                max_n = max_n.max(n);
                            }
                        }
                    }
                }
                max_n + 1
            };
            let abb_tax_invoice_no = if fiscal.country_code == CountryCode::La {
                format!("INV-LA-{compact}-{abb_seq:04}")
            } else {
                format_abb_tax_invoice_number(&compact, abb_seq)
            };

            let full_tax_invoice_no = if doc_type == ConstructionDocumentType::FullTaxInvoice {
                Some(next_pos_doc_number_on_db(
                    db,
                    "sales_order_construction_meta",
                    "full_tax_invoice_no",
                    "TAX",
                    &compact,
                )?)
            } else {
                None
            };

            db.execute(
                "INSERT INTO sales_orders (
                   id, idempotency_key, receipt_number, abb_tax_invoice_no, outlet_id, terminal_id,
                   shift_id, cashier_id, order_type, table_or_queue_no, status, tax_mode,
                   subtotal_satang, discount_satang, tax_satang, total_satang, total_cogs_micro_baht
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'COMPLETED', ?11, ?12, ?13, ?14, ?15, ?16)",
                params![
                    sales_order_id,
                    clean_idem,
                    receipt_number,
                    abb_tax_invoice_no,
                    request.outlet_id.trim(),
                    request.terminal_id.trim(),
                    shift_id,
                    request.cashier_id.trim(),
                    enum_to_string(&request.order_type),
                    request.table_or_queue_no.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                    enum_to_string(&request.tax_mode),
                    fin.subtotal_satang,
                    fin.effective_discount_satang,
                    fin.tax_satang,
                    fin.total_satang,
                    total_cogs_micro_baht,
                ],
            )
            .map_err(|e| e.to_string())?;

            // Insert lines, modifiers, UOM meta, and physical ledger deductions
            let mut created_soi_ids: Vec<String> = Vec::with_capacity(prep_lines.len());
            let mut kds_by_station: BTreeMap<String, Vec<(String, String, Vec<String>, MilliUnit, String)>> =
                BTreeMap::new();

            for pl in &prep_lines {
                let soi_id = new_prefixed_id("SOI");
                created_soi_ids.push(soi_id.clone());

                db.execute(
                    "INSERT INTO sales_order_items (
                       id, sales_order_id, variant_id, quantity_milli, unit_price_satang,
                       modifiers_total_satang, discount_satang, line_total_satang, line_cogs_micro_baht, notes
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?8, ?9)",
                    params![
                        soi_id,
                        sales_order_id,
                        pl.variant_id,
                        pl.base_qty_milli,
                        pl.base_unit_price_satang,
                        pl.modifiers_total_satang,
                        pl.line_total_satang,
                        pl.line_cogs_micro_baht,
                        if pl.guest_note.is_empty() {
                            None
                        } else {
                            Some(pl.guest_note.as_str())
                        },
                    ],
                )
                .map_err(|e| e.to_string())?;

                for m in &pl.picked_mods {
                    db.execute(
                        "INSERT INTO sales_order_item_modifiers (
                           id, sales_order_item_id, modifier_id, modifier_name_snapshot,
                           price_delta_satang, component_variant_id, deducted_qty_milli, modifier_cogs_micro_baht
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0)",
                        params![
                            new_prefixed_id("SOIM"),
                            soi_id,
                            m.id,
                            m.name,
                            m.price_delta_satang,
                            m.component_variant_id,
                            m.quantity_delta_milli,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                if pl.uom_pack_id.is_some()
                    || pl.conversion_factor_milli != (SCALE_MILLI as MilliUnit)
                    || !pl.cut_instructions.is_empty()
                    || pl.cutting_fee_satang > 0
                    || !pl.serial_or_lot_tag.is_empty()
                    || pl.warranty_until_iso.is_some()
                    || !pl.tint_formula_code.is_empty()
                    || !pl.bin_location_snapshot.is_empty()
                {
                    db.execute(
                        "INSERT INTO sales_order_item_uom_meta (
                           sales_order_item_id, uom_pack_id, sold_uom_name, sold_qty_milli,
                           conversion_factor_milli, sold_unit_price_satang, cut_instructions,
                           cutting_fee_satang, serial_or_lot_tag, warranty_until_iso,
                           tint_formula_code, bin_location_snapshot
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)",
                        params![
                            soi_id,
                            pl.uom_pack_id,
                            pl.sold_uom_name,
                            pl.sold_qty_milli,
                            pl.conversion_factor_milli,
                            pl.sold_unit_price_satang,
                            pl.cut_instructions,
                            pl.cutting_fee_satang,
                            pl.serial_or_lot_tag,
                            pl.warranty_until_iso,
                            pl.tint_formula_code,
                            pl.bin_location_snapshot,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                // Process positive modifier credits before negative deductions so intermediate
                // balance never dips negative when SALE_BOM + negative SALE_MODIFIER offset each other.
                let mut ordered_deds: Vec<&(String, String, MilliUnit, MicroBaht, MicroBaht)> =
                    pl.deductions.iter().collect();
                ordered_deds.sort_by_key(|d| if d.2 > 0 { 0u8 } else { 1u8 });

                for (target_vid, tx_type, qty_change, _unit_cost, _cogs) in ordered_deds {
                    let (stock_before, mac_micro): (MilliUnit, i64) = db
                        .query_row(
                            "SELECT in_stock_milli, average_cost_micro_baht
                             FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                            params![request.outlet_id.trim(), target_vid],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .map_err(|e| e.to_string())?;
                    let stock_after = stock_before
                        .checked_add(*qty_change)
                        .ok_or_else(|| "HTTP 400 Stock update overflow".to_string())?;
                    if stock_after < 0 {
                        return Err(format!(
                            "HTTP 409 Insufficient stock for variant {target_vid}"
                        ));
                    }
                    db.execute(
                        "UPDATE inventory_levels
                         SET in_stock_milli = ?1, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE outlet_id = ?2 AND variant_id = ?3",
                        params![stock_after, request.outlet_id.trim(), target_vid],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'SALES_ORDER', ?9, ?10)",
                        params![
                            new_prefixed_id("TX"),
                            request.outlet_id.trim(),
                            target_vid,
                            tx_type,
                            qty_change,
                            stock_before,
                            stock_after,
                            mac_micro,
                            sales_order_id,
                            request.cashier_id.trim(),
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                let mod_names: Vec<String> = pl.picked_mods.iter().map(|m| m.name.clone()).collect();
                let mut label = pl.item_name.clone();
                if !pl.variant_name.is_empty() && pl.variant_name != "Standard" {
                    label.push_str(&format!(" ({})", pl.variant_name));
                }
                kds_by_station
                    .entry(pl.station.clone())
                    .or_default()
                    .push((
                        soi_id,
                        label,
                        mod_names,
                        pl.sold_qty_milli,
                        pl.guest_note.clone(),
                    ));
            }

            // Record payments & drawer update
            for pl in &pay_legs {
                db.execute(
                    "INSERT INTO payment_transactions (
                       id, sales_order_id, payment_method, amount_satang,
                       cash_tendered_satang, change_given_satang,
                       sender_bank_code, slip_trans_ref_last4, slip_trans_ref_hash, verified_by_user_id
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                    params![
                        new_prefixed_id("PAY"),
                        sales_order_id,
                        enum_to_string(&pl.method),
                        pl.amount_satang,
                        pl.cash_tendered_satang,
                        pl.change_given_satang,
                        pl.bank_code,
                        pl.last4,
                        pl.slip_hash,
                        authorized_mgr.as_deref().unwrap_or(request.cashier_id.trim()),
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
            if net_cash_added_to_drawer > 0 {
                db.execute(
                    "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ?1 WHERE id = ?2",
                    params![net_cash_added_to_drawer, shift_id],
                )
                .map_err(|e| e.to_string())?;
            }
            if let Some(ref fxd) = fx_detail {
                let fx_json = serde_json::to_string(fxd).map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO security_audit_logs (
                       event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                     ) VALUES ('FX_CASH_TENDER', ?1, ?2, ?3, ?4, ?5)",
                    params![
                        request.cashier_id.trim(),
                        request.terminal_id.trim(),
                        sales_order_id,
                        shift_id,
                        fx_json,
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            // Enqueue KDS unless explicitly skipped or already KDS-dispatched held bill
            if !request.skip_kds_enqueue.unwrap_or(false) && !held_bill_kitchen_dispatched {
                let q_no = request
                    .table_or_queue_no
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .unwrap_or_else(|| {
                        next_kds_queue_number_on_db(db, request.outlet_id.trim())
                            .unwrap_or_else(|_| "Q001".to_string())
                    });
                for (station, klines) in kds_by_station {
                    let ko_id = new_prefixed_id("KO");
                    db.execute(
                        "INSERT INTO kitchen_orders (id, sales_order_id, outlet_id, station, queue_number, status)
                         VALUES (?1, ?2, ?3, ?4, ?5, 'QUEUED')",
                        params![ko_id, sales_order_id, request.outlet_id.trim(), station, q_no],
                    )
                    .map_err(|e| e.to_string())?;
                    for (soi_id, label, mod_names, qty, note) in klines {
                        let mut parts = mod_names;
                        if !note.is_empty() {
                            parts.push(format!("[{note}]"));
                        }
                        let mods_str = if parts.is_empty() {
                            None
                        } else {
                            Some(parts.join(", "))
                        };
                        db.execute(
                            "INSERT INTO kitchen_order_items (
                               id, kitchen_order_id, sales_order_item_id, item_summary_text,
                               modifiers_summary_text, quantity_milli, status
                             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'PENDING')",
                            params![
                                new_prefixed_id("KOI"),
                                ko_id,
                                soi_id,
                                label,
                                mods_str,
                                qty,
                            ],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }
            }

            // Remove settled held bill & mark any linked QR guest orders SETTLED
            let mut settled_held_bill_label: Option<String> = None;
            if let (Some((ref hb_id, ref mut bills)), Some(ref bill)) =
                (&mut held_bills, &target_held_bill)
            {
                settled_held_bill_label = Some(bill.reference_label.clone());
                bills.retain(|b| b.id != *hb_id);
                self.write_held_bills_on_db(
                    db,
                    request.outlet_id.trim(),
                    bills,
                    request.cashier_id.trim(),
                )?;
                if let Some(ref gids) = bill.linked_guest_order_ids {
                    if !gids.is_empty() {
                        let gid_set: HashSet<&str> = gids.iter().map(String::as_str).collect();
                        let mut guest_orders =
                            self.read_guest_orders_on_db(db, request.outlet_id.trim())?;
                        let mut changed = false;
                        for go in &mut guest_orders {
                            if gid_set.contains(go.id.as_str()) {
                                go.status = QrGuestOrderStatus::Settled;
                                go.updated_at_iso = utc_now_iso();
                                changed = true;
                            }
                        }
                        if changed {
                            self.write_guest_orders_on_db(
                                db,
                                request.outlet_id.trim(),
                                &guest_orders,
                                request.cashier_id.trim(),
                            )?;
                        }
                    }
                }
            }

            // Construction meta, AR invoice, quotation conversion, & initial Delivery Note
            let mut created_dn_id: Option<String> = None;

            if cm.is_some()
                || customer.is_some()
                || ar_balance_satang > 0
                || full_tax_invoice_no.is_some()
            {
                let site_addr = cm
                    .and_then(|m| m.site_address.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .or_else(|| project.as_ref().map(|p| p.site_address.clone()).filter(|s| !s.is_empty()))
                    .or_else(|| customer.as_ref().map(|c| c.default_site_address.clone()).filter(|s| !s.is_empty()))
                    .unwrap_or_default();

                let quote_id_opt = cm
                    .and_then(|m| m.quotation_id.as_deref())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());

                if let Some(qid) = quote_id_opt {
                    let q_check: Option<(String, String)> = db
                        .query_row(
                            "SELECT outlet_id, status FROM quotations WHERE id = ?1",
                            params![qid],
                            |r| Ok((r.get(0)?, r.get(1)?)),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    let Some((q_outlet, q_status)) = q_check else {
                        return Err(format!("HTTP 404 Quotation not found: {qid}"));
                    };
                    if q_outlet != request.outlet_id.trim() {
                        return Err("HTTP 403 Forbidden: Quotation belongs to another outlet".to_string());
                    }
                    if q_status == "CONVERTED" || q_status == "CANCELLED" {
                        return Err(format!(
                            "HTTP 409 Quotation {qid} cannot be converted (status: {q_status})"
                        ));
                    }
                }

                db.execute(
                    "INSERT INTO sales_order_construction_meta (
                       sales_order_id, customer_id, project_id,
                       customer_name_snapshot, customer_tax_id_snapshot,
                       customer_branch_code_snapshot, customer_address_snapshot,
                       project_name_snapshot, price_tier_applied,
                       merchandise_subtotal_satang, cutting_fee_total_satang,
                       delivery_fee_satang, delivery_fee_taxable, total_weight_grams,
                       site_address, truck_driver_note, document_type,
                       full_tax_invoice_no, payment_terms_mode, quotation_id,
                       credit_warning_bypassed
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21)",
                    params![
                        sales_order_id,
                        customer.as_ref().map(|c| c.id.as_str()),
                        project.as_ref().map(|p| p.id.as_str()),
                        cust_name_snap,
                        cust_tax_id_snap,
                        cust_branch_snap,
                        cust_addr_snap,
                        project.as_ref().map(|p| p.project_name.as_str()).unwrap_or(""),
                        enum_to_string(&price_tier),
                        merch_only_subtotal_satang,
                        cutting_fee_total_satang,
                        delivery_fee_satang,
                        bool_to_sqlite(delivery_fee_taxable),
                        total_weight_grams,
                        site_addr,
                        cm.and_then(|m| m.truck_driver_note.as_deref()).unwrap_or("").trim(),
                        enum_to_string(&doc_type),
                        full_tax_invoice_no,
                        enum_to_string(&terms_mode),
                        quote_id_opt,
                        bool_to_sqlite(authorized_mgr.is_some()),
                    ],
                )
                .map_err(|e| e.to_string())?;

                if let Some(qid) = quote_id_opt {
                    db.execute(
                        "UPDATE quotations
                         SET status = 'CONVERTED', converted_sales_order_id = ?1,
                             updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                         WHERE id = ?2",
                        params![sales_order_id, qid],
                    )
                    .map_err(|e| e.to_string())?;
                }

                if ar_balance_satang > 0 {
                    let c = customer.as_ref().expect("customer verified above");
                    let inv_kind = if terms_mode == ConstructionPaymentTermsMode::Deposit {
                        "DEPOSIT_BALANCE"
                    } else {
                        "CREDIT_AR"
                    };
                    let today_ymd = store_local_date_ymd(fiscal.country_code);
                    let due_date_iso = cm
                        .and_then(|m| m.due_date_iso.as_deref())
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                        .unwrap_or_else(|| {
                            add_days_to_ymd(&today_ymd, c.payment_term_days.max(1))
                        });
                    let ar_invoice_no = next_pos_doc_number_on_db(
                        db,
                        "ar_invoices",
                        "invoice_number",
                        "ARINV",
                        &compact,
                    )?;
                    db.execute(
                        "INSERT INTO ar_invoices (
                           id, sales_order_id, outlet_id, customer_id, project_id,
                           invoice_number, invoice_kind, billed_satang, balance_satang,
                           due_date_iso, status
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8, ?9, 'OPEN')",
                        params![
                            new_prefixed_id("ARINV"),
                            sales_order_id,
                            request.outlet_id.trim(),
                            c.id,
                            project.as_ref().map(|p| p.id.as_str()),
                            ar_invoice_no,
                            inv_kind,
                            ar_balance_satang,
                            due_date_iso,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                let dispatch_mode = cm.and_then(|m| m.delivery_dispatch_mode);
                let wants_yard = cm.and_then(|m| m.enqueue_yard_picking).unwrap_or(false);
                if matches!(dispatch_mode, Some(DeliveryDispatchMode::PartialNow)) || wants_yard {
                    let mut dn_lines = Vec::new();
                    if let Some(init_lines) =
                        cm.and_then(|m| m.initial_delivery_lines.as_ref()).filter(|v| !v.is_empty())
                    {
                        for il in init_lines {
                            if let Some(soi_id) = created_soi_ids.get(il.line_index) {
                                dn_lines.push(CreatePartialDeliveryLineInput {
                                    sales_order_item_id: soi_id.clone(),
                                    delivered_sold_qty_milli: il.delivered_sold_qty_milli,
                                });
                            }
                        }
                    } else {
                        for (idx, soi_id) in created_soi_ids.iter().enumerate() {
                            dn_lines.push(CreatePartialDeliveryLineInput {
                                sales_order_item_id: soi_id.clone(),
                                delivered_sold_qty_milli: prep_lines[idx].sold_qty_milli,
                            });
                        }
                    }
                    if !dn_lines.is_empty() {
                        let dn = self.create_partial_delivery_on_db(
                            db,
                            &CreatePartialDeliveryInput {
                                sales_order_id: sales_order_id.clone(),
                                outlet_id: Some(request.outlet_id.trim().to_string()),
                                idempotency_key: Some(format!("DNINIT-{clean_idem}")),
                                site_address: Some(site_addr),
                                driver_or_plate: cm.and_then(|m| m.truck_driver_note.clone()),
                                receiver_name: None,
                                status: Some(if wants_yard {
                                    DeliveryOrderStatus::PendingPicking
                                } else {
                                    DeliveryOrderStatus::Dispatched
                                }),
                                enqueue_yard_picking: Some(wants_yard),
                                notes: None,
                                created_by_user_id: request.cashier_id.trim().to_string(),
                                items: dn_lines,
                            },
                        )?;
                        created_dn_id = Some(dn.id);
                    }
                }
            }

            let manual_disc = if request.discount_satang > 0 {
                Some(request.discount_satang)
            } else {
                None
            };
            let cash_round_disc = if fin.cash_rounding_discount_satang > 0 {
                Some(fin.cash_rounding_discount_satang)
            } else {
                None
            };

            self.build_checkout_result_from_db(
                db,
                &sales_order_id,
                false,
                cash_tendered_out,
                Some(change_given_out),
                manual_disc,
                cash_round_disc,
                settled_held_bill_label,
                fx_detail,
                created_dn_id,
            )
        })
    }

    pub fn void_sales_order(&self, input: VoidSalesOrderInput) -> Result<VoidSalesOrderResult, String> {
        let void_reason = input.void_reason.trim();
        if void_reason.is_empty() {
            return Err("HTTP 400 กรุณาระบุเหตุผลการยกเลิกบิล".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let mgr_id = self.require_manager_or_owner_on_db(
                db,
                &input.voided_by_user_id,
                "ยกเลิกใบเสร็จขายสินค้า (Void Sales Order)",
            )?;

            let so_row: Option<(String, String, Option<String>, String, String, String, String, Satang)> = db
                .query_row(
                    "SELECT id, receipt_number, abb_tax_invoice_no, outlet_id, terminal_id, shift_id, status, total_satang
                     FROM sales_orders WHERE id = ?1",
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
                so_id,
                receipt_number,
                abb_opt,
                so_outlet_id,
                so_terminal_id,
                orig_shift_id,
                so_status,
                total_satang,
            )) = so_row
            else {
                return Err(format!("HTTP 404 Sales order not found: {}", input.sales_order_id));
            };

            if so_status == "VOIDED" {
                return Err(format!(
                    "HTTP 409 Sales order {receipt_number} is already VOIDED"
                ));
            }

            // Cross-document guards: active AR payments, active CNs, dispatched/delivered DNs, active statements
            let has_active_ar_pay: bool = db
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1
                       FROM ar_payment_allocations apa
                       JOIN ar_invoices ai ON ai.id = apa.ar_invoice_id
                       JOIN ar_payments ap ON ap.id = apa.ar_payment_id
                       WHERE ai.sales_order_id = ?1
                         AND ap.entry_kind = 'ORIGINAL'
                         AND NOT EXISTS (
                           SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id
                         )
                     )",
                    params![so_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                == 1;
            if has_active_ar_pay {
                return Err(format!(
                    "HTTP 409 ไม่สามารถยกเลิกบิล {receipt_number} ได้เนื่องจากมีการรับชำระหนี้ AR แล้ว (กรุณายกเลิกใบรับชำระ AR ก่อน)"
                ));
            }

            let has_active_cn: bool = db
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM sales_returns sr
                       WHERE sr.sales_order_id = ?1
                         AND sr.entry_kind = 'ORIGINAL'
                         AND NOT EXISTS (
                           SELECT 1 FROM sales_returns rev WHERE rev.reversal_of_return_id = sr.id
                         )
                     )",
                    params![so_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                == 1;
            if has_active_cn {
                return Err(format!(
                    "HTTP 409 ไม่สามารถยกเลิกบิล {receipt_number} ได้เนื่องจากมีการออกใบลดหนี้/รับคืนสินค้าแล้ว"
                ));
            }

            let has_dispatched_dn: bool = db
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1 FROM delivery_orders
                       WHERE sales_order_id = ?1 AND status IN ('DISPATCHED', 'DELIVERED')
                     )",
                    params![so_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                == 1;
            if has_dispatched_dn {
                return Err(format!(
                    "HTTP 409 ไม่สามารถยกเลิกบิล {receipt_number} ได้เนื่องจากมีการปล่อยรถส่งของแล้ว"
                ));
            }

            let has_active_stmt: bool = db
                .query_row(
                    "SELECT EXISTS(
                       SELECT 1
                       FROM ar_billing_statement_items si
                       JOIN ar_billing_statements bs ON bs.id = si.statement_id
                       JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
                       WHERE ai.sales_order_id = ?1 AND bs.status = 'ISSUED'
                     )",
                    params![so_id],
                    |r| r.get::<_, i64>(0),
                )
                .map_err(|e| e.to_string())?
                == 1;
            if has_active_stmt {
                return Err(format!(
                    "HTTP 409 ไม่สามารถยกเลิกบิล {receipt_number} ได้เนื่องจากถูกรวมอยู่ในใบวางบิลที่ยังเปิดอยู่"
                ));
            }

            // Determine payments made, collect slip hashes to release, and handle cash refund
            let mut pay_methods: Vec<String> = Vec::new();
            let mut cash_paid_satang: Satang = 0;
            let mut released_slip_hashes: Vec<String> = Vec::new();
            {
                let mut stmt = db
                    .prepare(
                        "SELECT payment_method, amount_satang, slip_trans_ref_hash,
                                cash_tendered_satang, change_given_satang, sender_bank_code
                         FROM payment_transactions WHERE sales_order_id = ?1 ORDER BY rowid ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![so_id], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Satang>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, Option<Satang>>(3)?,
                            r.get::<_, Option<Satang>>(4)?,
                            r.get::<_, Option<String>>(5)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let (pm, amt, sh, tendered_opt, change_opt, bank_opt) =
                        r.map_err(|e| e.to_string())?;
                    if pm == "CASH" {
                        let drawer_delta = if bank_opt
                            .as_deref()
                            .map(|b| b.starts_with("FX:"))
                            .unwrap_or(false)
                        {
                            match (tendered_opt, change_opt) {
                                (Some(t), Some(c)) => (t - c).max(0),
                                _ => amt,
                            }
                        } else {
                            amt
                        };
                        cash_paid_satang += drawer_delta;
                    }
                    if let Some(hash) = sh.filter(|s| !s.trim().is_empty()) {
                        released_slip_hashes.push(hash);
                    }
                    pay_methods.push(pm);
                }
            }

            let orig_shift_status: String = db
                .query_row(
                    "SELECT status FROM pos_shifts WHERE id = ?1",
                    params![orig_shift_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;

            if cash_paid_satang > 0 {
                if orig_shift_status == "OPEN" {
                    let expected_now: Satang = db
                        .query_row(
                            "SELECT expected_cash_satang FROM pos_shifts WHERE id = ?1",
                            params![orig_shift_id],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if expected_now < cash_paid_satang {
                        return Err(format!(
                            "HTTP 409 เงินสดในลิ้นชักกะ ({expected_now}) ไม่เพียงพอคืนเงินสดยกเลิกบิล ({cash_paid_satang})"
                        ));
                    }
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ?1 WHERE id = ?2",
                        params![cash_paid_satang, orig_shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    let active_shift_id = self
                        .require_active_open_shift_on_db(db, &so_outlet_id, &so_terminal_id, None)
                        .or_else(|_| {
                            db.query_row(
                                "SELECT id FROM pos_shifts WHERE outlet_id = ?1 AND status = 'OPEN' ORDER BY opened_at DESC LIMIT 1",
                                params![so_outlet_id],
                                |r| r.get::<_, String>(0),
                            )
                            .map_err(|e| e.to_string())
                        })?;
                    let expected_now: Satang = db
                        .query_row(
                            "SELECT expected_cash_satang FROM pos_shifts WHERE id = ?1",
                            params![active_shift_id],
                            |r| r.get(0),
                        )
                        .map_err(|e| e.to_string())?;
                    if expected_now < cash_paid_satang {
                        return Err(format!(
                            "HTTP 409 เงินสดในลิ้นชักกะปัจจุบัน ({expected_now}) ไม่เพียงพอจ่ายคืน Cross-Shift Void ({cash_paid_satang})"
                        ));
                    }
                    db.execute(
                        "INSERT INTO cash_drawer_movements (
                           id, shift_id, movement_type, amount_satang, reason, performed_by
                         ) VALUES (?1, ?2, 'PAID_OUT', ?3, ?4, ?5)",
                        params![
                            new_prefixed_id("CDM-VOID"),
                            active_shift_id,
                            cash_paid_satang,
                            format!("คืนเงินสดยกเลิกบิลข้ามกะ {receipt_number} ({void_reason})"),
                            mgr_id,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                    db.execute(
                        "UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ?1 WHERE id = ?2",
                        params![cash_paid_satang, active_shift_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            // Historical inventory reversal rows using `build_exact_void_reversal_entries`
            let orig_txs: Vec<HistoricalInventoryTxRow> = {
                let mut stmt = db
                    .prepare(
                        "SELECT variant_id, quantity_change_milli, unit_cost_micro_baht
                         FROM inventory_transactions
                         WHERE reference_type = 'SALES_ORDER' AND reference_id = ?1
                         ORDER BY rowid ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![so_id], |r| {
                        Ok(HistoricalInventoryTxRow {
                            variant_id: r.get(0)?,
                            quantity_change_milli: r.get(1)?,
                            unit_cost_micro_baht: r.get(2)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                let mut v = Vec::new();
                for r in rows {
                    v.push(r.map_err(|e| e.to_string())?);
                }
                v
            };

            let reversals = build_exact_void_reversal_entries(&orig_txs);
            let mut reversed_entries = Vec::with_capacity(reversals.len());
            for rev in reversals {
                let (stock_before, avg_cost_before): (MilliUnit, MicroBaht) = db
                    .query_row(
                        "SELECT COALESCE(in_stock_milli, 0), COALESCE(average_cost_micro_baht, 0)
                         FROM inventory_levels
                         WHERE outlet_id = ?1 AND variant_id = ?2",
                        params![so_outlet_id, rev.variant_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .unwrap_or((0, 0));
                let stock_after = stock_before
                    .checked_add(rev.quantity_change_milli)
                    .ok_or_else(|| "HTTP 400 Overflow while restoring voided inventory stock".to_string())?;
                let next_avg_cost = if rev.quantity_change_milli > 0 {
                    compute_new_mac(
                        stock_before,
                        avg_cost_before,
                        rev.quantity_change_milli,
                        rev.unit_cost_micro_baht.max(0),
                    )
                    .map_err(|e| format!("HTTP 400 {e:?}"))?
                } else {
                    avg_cost_before
                };
                db.execute(
                    "INSERT INTO inventory_levels (
                       id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, updated_at
                     ) VALUES (?1, ?2, ?3, ?4, ?5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                     ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                       in_stock_milli = excluded.in_stock_milli,
                       average_cost_micro_baht = excluded.average_cost_micro_baht,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                    params![
                        new_prefixed_id("INV"),
                        so_outlet_id,
                        rev.variant_id,
                        stock_after,
                        next_avg_cost,
                    ],
                )
                .map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO inventory_transactions (
                       id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                       stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                       reference_type, reference_id, performed_by
                     ) VALUES (?1, ?2, ?3, 'VOID_RETURN', ?4, ?5, ?6, ?7, 'ORDER_VOID', ?8, ?9)",
                    params![
                        new_prefixed_id("TX"),
                        so_outlet_id,
                        rev.variant_id,
                        rev.quantity_change_milli,
                        stock_before,
                        stock_after,
                        rev.unit_cost_micro_baht,
                        so_id,
                        mgr_id,
                    ],
                )
                .map_err(|e| e.to_string())?;

                reversed_entries.push(ReversedLedgerEntryDto {
                    variant_id: rev.variant_id,
                    restored_qty_milli: rev.quantity_change_milli,
                    historical_unit_cost_micro_baht: rev.unit_cost_micro_baht,
                    stock_after_milli: stock_after,
                });
            }

            // Void AR invoice & pending delivery/kitchen orders & restore any converted quotation
            db.execute(
                "UPDATE ar_invoices SET status = 'VOIDED', balance_satang = 0,
                                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE sales_order_id = ?1",
                params![so_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE delivery_orders SET status = 'CANCELLED'
                 WHERE sales_order_id = ?1 AND status = 'PENDING_PICKING'",
                params![so_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE kitchen_orders SET status = 'CANCELLED', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE sales_order_id = ?1 AND status IN ('QUEUED', 'PREPARING')",
                params![so_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE quotations
                 SET status = 'SENT', converted_sales_order_id = NULL,
                     updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE converted_sales_order_id = ?1",
                params![so_id],
            )
            .map_err(|e| e.to_string())?;

            if !released_slip_hashes.is_empty() {
                // Release UNIQUE slip_trans_ref_hash on VOIDED payment_transactions so customer's
                // valid transfer slip can be legitimately reused on a corrected replacement order
                // while retaining slip_trans_ref_last4 and audit history.
                db.execute(
                    "UPDATE payment_transactions
                     SET slip_trans_ref_hash = NULL
                     WHERE sales_order_id = ?1 AND slip_trans_ref_hash IS NOT NULL",
                    params![so_id],
                )
                .map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO security_audit_logs (
                       event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                     ) VALUES ('SLIP_HASH_RELEASED_ON_VOID', ?1, ?2, ?3, ?4, 'RELEASED')",
                    params![mgr_id, so_terminal_id, so_id, released_slip_hashes.join(",")],
                )
                .map_err(|e| e.to_string())?;
            }

            let voided_at = utc_now_iso();
            db.execute(
                "UPDATE sales_orders
                 SET status = 'VOIDED', voided_at = ?1, voided_by = ?2, void_reason = ?3
                 WHERE id = ?4",
                params![voided_at, mgr_id, void_reason, so_id],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('SALES_ORDER_VOIDED', ?1, ?2, ?3, ?4, ?5)",
                params![mgr_id, so_terminal_id, so_id, receipt_number, void_reason],
            )
            .map_err(|e| e.to_string())?;

            let payment_method = if pay_methods.is_empty() {
                "CREDIT_AR".to_string()
            } else {
                pay_methods.join(" + ")
            };

            Ok(VoidSalesOrderResult {
                sales_order_id: so_id,
                receipt_number,
                abb_tax_invoice_no: abb_opt.unwrap_or_default(),
                refunded_total_satang: total_satang,
                payment_method,
                reversed_ledger_entries: reversed_entries,
                released_slip_hashes,
            })
        })
    }

    pub fn list_recent_sales_orders(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<SalesOrderHistoryDto>, String> {
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT so.id, so.receipt_number, so.abb_tax_invoice_no, so.shift_id,
                            so.cashier_id, COALESCE(u.display_name, u.username, so.cashier_id),
                            so.order_type, so.table_or_queue_no, so.status, so.tax_mode,
                            so.subtotal_satang, so.discount_satang, so.tax_satang, so.total_satang,
                            so.total_cogs_micro_baht, so.void_reason, so.created_at
                     FROM sales_orders so
                     LEFT JOIN users u ON u.id = so.cashier_id
                     WHERE so.outlet_id = ?1 AND so.id NOT LIKE 'SO-QRKDS-%'
                     ORDER BY so.created_at DESC, so.rowid DESC LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet, clamped], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, String>(8)?,
                        r.get::<_, String>(9)?,
                        r.get::<_, Satang>(10)?,
                        r.get::<_, Satang>(11)?,
                        r.get::<_, Satang>(12)?,
                        r.get::<_, Satang>(13)?,
                        r.get::<_, MicroBaht>(14)?,
                        r.get::<_, Option<String>>(15)?,
                        r.get::<_, String>(16)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut out = Vec::new();
            for row_res in rows {
                let h = row_res.map_err(|e| e.to_string())?;
                let mut l_stmt = db
                    .prepare(
                        "SELECT soi.id, soi.variant_id, i.name, i.unit_name,
                                soi.quantity_milli, soi.unit_price_satang,
                                soi.modifiers_total_satang, soi.line_total_satang,
                                um.sold_uom_name, um.sold_qty_milli, um.sold_unit_price_satang,
                                um.cut_instructions, um.cutting_fee_satang,
                                um.serial_or_lot_tag, um.tint_formula_code
                         FROM sales_order_items soi
                         JOIN item_variants v ON v.id = soi.variant_id
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
                         WHERE soi.sales_order_id = ?1 ORDER BY soi.rowid ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let l_rows = l_stmt
                    .query_map(params![h.0], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                            r.get::<_, String>(3)?,
                            r.get::<_, MilliUnit>(4)?,
                            r.get::<_, Satang>(5)?,
                            r.get::<_, Satang>(6)?,
                            r.get::<_, Satang>(7)?,
                            r.get::<_, Option<String>>(8)?,
                            r.get::<_, Option<MilliUnit>>(9)?,
                            r.get::<_, Option<Satang>>(10)?,
                            r.get::<_, Option<String>>(11)?,
                            r.get::<_, Option<Satang>>(12)?,
                            r.get::<_, Option<String>>(13)?,
                            r.get::<_, Option<String>>(14)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                let mut lines = Vec::new();
                for lr in l_rows {
                    let l = lr.map_err(|e| e.to_string())?;
                    let mut m_stmt = db
                        .prepare(
                            "SELECT modifier_name_snapshot, price_delta_satang
                             FROM sales_order_item_modifiers
                             WHERE sales_order_item_id = ?1 ORDER BY rowid ASC",
                        )
                        .map_err(|e| e.to_string())?;
                    let m_rows = m_stmt
                        .query_map(params![l.0], |mr| {
                            Ok(SalesOrderHistoryModifierDto {
                                name: mr.get(0)?,
                                price_delta_satang: mr.get(1)?,
                            })
                        })
                        .map_err(|e| e.to_string())?;
                    let mut mods = Vec::new();
                    for mr in m_rows {
                        mods.push(mr.map_err(|e| e.to_string())?);
                    }
                    lines.push(SalesOrderHistoryLineDto {
                        sales_order_item_id: l.0,
                        variant_id: l.1,
                        item_name: l.2,
                        unit_name: l.3,
                        quantity_milli: l.4,
                        unit_price_satang: l.5,
                        modifiers_total_satang: l.6,
                        line_total_satang: l.7,
                        sold_uom_name: l.8,
                        sold_qty_milli: l.9,
                        sold_unit_price_satang: l.10,
                        cut_instructions: l.11.filter(|s| !s.is_empty()),
                        cutting_fee_satang: l.12.filter(|&v| v > 0),
                        serial_or_lot_tag: l.13.filter(|s| !s.is_empty()),
                        tint_formula_code: l.14.filter(|s| !s.is_empty()),
                        modifiers: mods,
                    });
                }

                let mut p_stmt = db
                    .prepare(
                        "SELECT payment_method, amount_satang, cash_tendered_satang, change_given_satang,
                                sender_bank_code, slip_trans_ref_last4
                         FROM payment_transactions WHERE sales_order_id = ?1 ORDER BY rowid ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let p_rows = p_stmt
                    .query_map(params![h.0], |r| {
                        let m: String = r.get(0)?;
                        Ok(CheckoutOrderPaymentSummary {
                            payment_method: parse_enum_str(&m)
                                .unwrap_or(CheckoutPaymentMethod::Cash),
                            amount_satang: r.get(1)?,
                            cash_tendered_satang: r.get(2)?,
                            change_given_satang: r.get(3)?,
                            sender_bank_code: r.get(4)?,
                            slip_trans_ref_last4: r.get(5)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                let mut payments = Vec::new();
                for pr in p_rows {
                    payments.push(pr.map_err(|e| e.to_string())?);
                }

                let construction_meta = self.load_construction_summary_on_db(db, &h.0)?;
                let ar_bal = construction_meta
                    .as_ref()
                    .and_then(|cm| cm.ar_balance_satang)
                    .unwrap_or(0);
                let first_pm = payments
                    .first()
                    .map(|p| p.payment_method)
                    .unwrap_or(CheckoutPaymentMethod::Cash);
                let cash_tendered_satang = payments.iter().find_map(|p| p.cash_tendered_satang);
                let change_given_satang = payments.iter().find_map(|p| p.change_given_satang);
                let sender_bank_code = payments.iter().find_map(|p| p.sender_bank_code.clone());
                let slip_trans_ref_last4 = payments
                    .iter()
                    .find_map(|p| p.slip_trans_ref_last4.clone());
                let fx_tender = db
                    .query_row(
                        "SELECT new_value_redacted FROM security_audit_logs
                         WHERE event_type = 'FX_CASH_TENDER' AND target_key = ?1
                         ORDER BY rowid DESC LIMIT 1",
                        params![h.0],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                    .and_then(|j| serde_json::from_str::<FxCashTenderDetailDto>(&j).ok());

                out.push(SalesOrderHistoryDto {
                    sales_order_id: h.0,
                    receipt_number: h.1,
                    abb_tax_invoice_no: h.2,
                    shift_id: h.3,
                    cashier_id: h.4,
                    cashier_name: h.5,
                    order_type: parse_enum_str(&h.6).unwrap_or(PosOrderType::Takeaway),
                    table_or_queue_no: h.7,
                    status: h.8,
                    tax_mode: parse_enum_str(&h.9).unwrap_or(TaxMode::Inclusive),
                    subtotal_satang: h.10,
                    discount_satang: h.11,
                    manual_discount_satang: None,
                    cash_rounding_discount_satang: None,
                    net_before_tax_satang: (h.13 - h.12).max(0),
                    tax_satang: h.12,
                    total_satang: h.13,
                    total_cogs_micro_baht: h.14,
                    total_cogs_micro_baht_string: Some(h.14.to_string()),
                    payment_method: first_pm,
                    payment_summary_label: format_payment_summary_label(&payments, ar_bal),
                    payments,
                    cash_tendered_satang,
                    change_given_satang,
                    fx_tender,
                    sender_bank_code,
                    slip_trans_ref_last4,
                    void_reason: h.15,
                    created_at: h.16,
                    construction_meta,
                    lines,
                });
            }
            Ok(out)
        })
    }
}
