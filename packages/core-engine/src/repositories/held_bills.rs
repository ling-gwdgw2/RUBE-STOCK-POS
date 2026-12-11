//! Held Bills (Open Tabs / Split & KDS-Locked Table Bills) Repository (`held_bills.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/held-bills-domain.ts` with
//! HMAC-protected `store_config` persistence, line-shrink protection, and claim tokens.

use super::{
    new_prefixed_id, utc_now_iso, CoreEngine, MAX_HELD_BILLS_PER_OUTLET,
};
use rube_shared_contracts::currency::{compute_order_financial_totals, parse_money_input_to_minor, OrderFinancialComputationInput};
use rube_shared_contracts::fixed_point::{
    parse_decimal_string_to_scaled_int, round_div_i128, Satang, TaxMode, SCALE_BASIS_POINTS,
    SCALE_MILLI,
};
use rube_shared_contracts::ipc_commands::{
    DiscountInputMode, HeldBillCartLineDto, HeldBillRecordDto, PosOrderType,
};
use rube_shared_contracts::qr_ordering::{compute_guest_order_line_satang, sanitize_guest_text};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertHeldBillInput {
    pub outlet_id: Option<String>,
    pub actor_user_id: Option<String>,
    pub bill: HeldBillDraftInput,
    pub claim_token: Option<String>,
    pub keep_claim: Option<bool>,
    pub authorized_by_manager_id: Option<String>,
    pub enforce_cashier_discount_policy: Option<bool>,
    pub void_reason: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBillDraftInput {
    pub id: Option<String>,
    pub reference_label: Option<String>,
    pub order_type: Option<PosOrderType>,
    pub tax_mode: Option<TaxMode>,
    pub discount_mode: Option<DiscountInputMode>,
    pub discount_input: Option<String>,
    #[serde(default)]
    pub cart: Vec<HeldBillCartLineDto>,
    pub total_satang: Option<Satang>,
    pub held_by_name: Option<String>,
    pub held_at_iso: Option<String>,
    pub linked_guest_order_ids: Option<Vec<String>>,
    pub linked_kds_sales_order_ids: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimHeldBillInput {
    pub outlet_id: Option<String>,
    pub id: String,
    pub claim_token: Option<String>,
    pub claimed_by_user_id: Option<String>,
    pub claimed_by_name: Option<String>,
    pub force_takeover: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimHeldBillResult {
    pub held_bill: HeldBillRecordDto,
    pub held_bills: Vec<HeldBillRecordDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseHeldBillClaimInput {
    pub outlet_id: Option<String>,
    pub id: String,
    pub claim_token: Option<String>,
    pub actor_user_id: Option<String>,
    pub force: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillInput {
    pub outlet_id: Option<String>,
    pub id: String,
    pub voided_by_user_id: String,
    pub void_reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillResult {
    pub voided_bill_id: String,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub cancelled_kds_order_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillItemInput {
    pub outlet_id: Option<String>,
    pub id: String,
    pub expected_version: Option<i64>,
    pub target_cart_key: String,
    pub next_quantity_milli: i64,
    pub voided_by_user_id: String,
    pub void_reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillItemResult {
    pub held_bill: Option<HeldBillRecordDto>,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub bill_voided_completely: bool,
}

fn build_held_line_signature(
    variant_id: &str,
    selected_modifier_ids: &[String],
    override_line_total_satang: Option<Satang>,
) -> String {
    let mut mods: Vec<&str> = selected_modifier_ids.iter().map(String::as_str).collect();
    mods.sort();
    let ov = match override_line_total_satang {
        Some(v) if v >= 0 => v.to_string(),
        _ => String::new(),
    };
    format!("{variant_id}::{}::{ov}", mods.join(","))
}

impl CoreEngine {
    pub(crate) fn read_held_bills_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
    ) -> Result<Vec<HeldBillRecordDto>, String> {
        let cfg_key = format!("held_bills_{outlet_id}");
        let row: Option<(String, i64, Option<String>)> = db
            .query_row(
                "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?1",
                params![cfg_key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((value, is_protected, sig_opt)) = row else {
            return Ok(Vec::new());
        };
        if value.trim().is_empty() {
            return Ok(Vec::new());
        }
        if is_protected == 1 {
            let Some(sig_hex) = sig_opt.as_deref() else {
                return Err(format!(
                    "Security Tamper Alert: Missing HMAC-SHA256 signature on '{cfg_key}'"
                ));
            };
            if !self.verify_protected_config_hmac_hex(&cfg_key, &value, sig_hex) {
                return Err(format!(
                    "Security Tamper Alert: Held bills HMAC-SHA256 verification failed for '{cfg_key}'"
                ));
            }
        }
        serde_json::from_str::<Vec<HeldBillRecordDto>>(&value).map_err(|e| {
            format!(
                "Corrupted store_config JSON for key '{cfg_key}': {e} (refusing to overwrite held bills)"
            )
        })
    }

    pub(crate) fn assert_new_held_bill_capacity(&self, current_count: usize) -> Result<(), String> {
        if current_count >= MAX_HELD_BILLS_PER_OUTLET {
            return Err(format!(
                "HTTP 409 บิลพักเต็มจำนวนสูงสุด {MAX_HELD_BILLS_PER_OUTLET} บิลต่อสาขา กรุณาชำระเงินหรือยกเลิกบิลเก่าก่อน"
            ));
        }
        Ok(())
    }

    pub(crate) fn write_held_bills_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        bills: &[HeldBillRecordDto],
        actor_user_id: &str,
    ) -> Result<(), String> {
        let cfg_key = format!("held_bills_{outlet_id}");
        let serialized = serde_json::to_string(bills).map_err(|e| e.to_string())?;
        self.upsert_protected_store_config_on_db(db, &cfg_key, &serialized, actor_user_id)
    }

    pub(crate) fn normalize_held_cart_line(
        &self,
        raw: &HeldBillCartLineDto,
        bill_id: &str,
        lock_all: bool,
        preserve_shrink_from: Option<&HeldBillCartLineDto>,
    ) -> HeldBillCartLineDto {
        let variant_id = sanitize_guest_text(&raw.variant_id, 80);
        let mut selected_mods: Vec<String> = raw
            .selected_modifier_ids
            .iter()
            .map(|id| sanitize_guest_text(id, 80))
            .filter(|s| !s.is_empty())
            .collect();
        selected_mods.sort();
        let quantity_milli = raw.quantity_milli.max(1);
        let unit_price_satang = raw.unit_price_satang.max(0);
        let override_line_total_satang = raw.override_line_total_satang.filter(|&v| v >= 0);
        let is_kds = raw.kds_dispatched == Some(true);
        let locked = lock_all || raw.held_line_locked == Some(true) || is_kds;
        let raw_locked_min = raw.locked_min_qty_milli.unwrap_or(0).max(0);
        let prev_min = preserve_shrink_from
            .map(|p| p.locked_min_qty_milli.unwrap_or(p.quantity_milli).max(0))
            .unwrap_or(0);
        let locked_min_qty_milli = if locked {
            Some(quantity_milli.max(raw_locked_min).max(prev_min))
        } else {
            None
        };
        let raw_cart_key = sanitize_guest_text(&raw.cart_key, 180);
        let default_cart_key = format!("{variant_id}::{}", selected_mods.join(","));

        HeldBillCartLineDto {
            cart_key: if raw_cart_key.is_empty() {
                default_cart_key
            } else {
                raw_cart_key
            },
            variant_id: variant_id.clone(),
            item_name: {
                let s = sanitize_guest_text(&raw.item_name, 120);
                if s.is_empty() { variant_id } else { s }
            },
            variant_name: sanitize_guest_text(&raw.variant_name, 80),
            sku: sanitize_guest_text(&raw.sku, 64),
            unit_name: {
                let s = sanitize_guest_text(&raw.unit_name, 32);
                if s.is_empty() { "ชิ้น".to_string() } else { s }
            },
            quantity_milli,
            unit_price_satang,
            override_line_total_satang,
            selected_modifier_ids: selected_mods,
            is_weighted_scale: raw.is_weighted_scale,
            scale_badge_text: raw
                .scale_badge_text
                .as_deref()
                .map(|s| sanitize_guest_text(s, 80))
                .filter(|s| !s.is_empty()),
            kds_dispatched: if is_kds { Some(true) } else { None },
            guest_note: raw
                .guest_note
                .as_deref()
                .map(|s| sanitize_guest_text(s, 160))
                .filter(|s| !s.is_empty()),
            held_line_locked: if locked { Some(true) } else { None },
            locked_min_qty_milli,
            held_bill_origin_id: raw
                .held_bill_origin_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .or_else(|| Some(bill_id.to_string())),
            uom_pack_id: raw.uom_pack_id.clone(),
            sold_uom_name: raw.sold_uom_name.clone(),
            sold_qty_milli: raw.sold_qty_milli,
            sold_unit_price_satang: raw.sold_unit_price_satang,
            conversion_factor_milli: raw.conversion_factor_milli,
            cut_instructions: raw.cut_instructions.clone(),
            cutting_fee_satang: raw.cutting_fee_satang,
            serial_or_lot_tag: raw.serial_or_lot_tag.clone(),
            warranty_until_iso: raw.warranty_until_iso.clone(),
            tint_formula_code: raw.tint_formula_code.clone(),
        }
    }

    pub(crate) fn find_held_bill_line_deficits(
        &self,
        committed_cart: &[HeldBillCartLineDto],
        incoming_lines: &[HeldBillCartLineDto],
    ) -> Vec<String> {
        if committed_cart.is_empty() {
            return Vec::new();
        }
        struct Req {
            item_name: String,
            required_qty_milli: i64,
            min_unit_price_satang: Satang,
        }
        let mut req_order = Vec::new();
        let mut required_by_sig: HashMap<String, Req> = HashMap::new();
        for prev in committed_cart {
            if prev.held_line_locked == Some(false) {
                continue;
            }
            let committed_qty = prev
                .locked_min_qty_milli
                .unwrap_or(prev.quantity_milli)
                .max(0);
            if committed_qty <= 0 {
                continue;
            }
            let sig = build_held_line_signature(
                &prev.variant_id,
                &prev.selected_modifier_ids,
                prev.override_line_total_satang,
            );
            let prev_price = prev.unit_price_satang.max(0);
            if let Some(existing) = required_by_sig.get_mut(&sig) {
                existing.required_qty_milli += committed_qty;
                existing.min_unit_price_satang = existing.min_unit_price_satang.min(prev_price);
            } else {
                req_order.push(sig.clone());
                required_by_sig.insert(
                    sig,
                    Req {
                        item_name: prev.item_name.clone(),
                        required_qty_milli: committed_qty,
                        min_unit_price_satang: prev_price,
                    },
                );
            }
        }

        let mut incoming_by_sig: HashMap<String, (i64, Satang)> = HashMap::new();
        for next in incoming_lines {
            let sig = build_held_line_signature(
                &next.variant_id,
                &next.selected_modifier_ids,
                next.override_line_total_satang,
            );
            let qty = next.quantity_milli.max(0);
            let price = next.unit_price_satang.max(0);
            incoming_by_sig
                .entry(sig)
                .and_modify(|(tq, mp)| {
                    *tq += qty;
                    *mp = (*mp).min(price);
                })
                .or_insert((qty, price));
        }

        let mut deficits = Vec::new();
        for sig in req_order {
            if let Some(req) = required_by_sig.get(&sig) {
                match incoming_by_sig.get(&sig) {
                    None => deficits.push(format!("{} ({} -> 0)", req.item_name, req.required_qty_milli)),
                    Some(&(got_qty, _got_min_price)) if got_qty < req.required_qty_milli => {
                        deficits.push(format!(
                            "{} ({} -> {got_qty})",
                            req.item_name, req.required_qty_milli
                        ));
                    }
                    Some(&(_, got_min_price)) if got_min_price < req.min_unit_price_satang => {
                        deficits.push(format!(
                            "{} @{}->{got_min_price}",
                            req.item_name, req.min_unit_price_satang
                        ));
                    }
                    _ => {}
                }
            }
        }
        deficits
    }

    pub(crate) fn is_held_bill_kitchen_dispatched(&self, bill: &HeldBillRecordDto) -> bool {
        if bill
            .linked_kds_sales_order_ids
            .as_ref()
            .map(|ids| !ids.is_empty())
            .unwrap_or(false)
        {
            return true;
        }
        bill.cart.iter().any(|l| l.kds_dispatched == Some(true))
    }

    pub(crate) fn compute_held_bill_line_total_satang(
        &self,
        item: &HeldBillCartLineDto,
        mod_price_map: &HashMap<String, Satang>,
    ) -> Satang {
        let q_milli = item.quantity_milli.max(1);
        let unit_satang = item.unit_price_satang.max(0);
        if let Some(override_satang) = item.override_line_total_satang.filter(|&v| v >= 0) {
            let single_mod: i128 = item
                .selected_modifier_ids
                .iter()
                .map(|id| *mod_price_map.get(id).unwrap_or(&0) as i128)
                .sum();
            let mods_total =
                round_div_i128((q_milli as i128) * single_mod, SCALE_MILLI).unwrap_or(0) as Satang;
            return (override_satang + mods_total).max(0);
        }
        let deltas: Vec<Satang> = item
            .selected_modifier_ids
            .iter()
            .map(|id| *mod_price_map.get(id).unwrap_or(&0))
            .collect();
        compute_guest_order_line_satang(q_milli, unit_satang, &deltas).2
    }

    pub(crate) fn compute_held_bill_discount_breakdown_on_db(
        &self,
        db: &Connection,
        cart: &[HeldBillCartLineDto],
        discount_mode: Option<DiscountInputMode>,
        discount_input: Option<&str>,
    ) -> Result<(Satang, Satang), String> {
        let fiscal = self.get_fiscal_config_on_db(db)?;
        let mod_price_map: HashMap<String, Satang> = {
            let mut stmt = db
                .prepare("SELECT id, price_delta_satang FROM modifiers")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Satang>(1)?)))
                .map_err(|e| e.to_string())?;
            let mut map = HashMap::new();
            for row in rows {
                let (id, p) = row.map_err(|e| e.to_string())?;
                map.insert(id, p);
            }
            map
        };

        let mut subtotal_satang: Satang = 0;
        for item in cart {
            subtotal_satang += self.compute_held_bill_line_total_satang(item, &mod_price_map);
        }

        let mut discount_satang: Satang = 0;
        let raw_disc = discount_input.unwrap_or("").trim();
        if !raw_disc.is_empty() && raw_disc != "0" {
            if discount_mode == Some(DiscountInputMode::Percent) {
                if let Ok(raw_pct) = parse_decimal_string_to_scaled_int(raw_disc, 2) {
                    let pct_bps = raw_pct.clamp(0, 10_000);
                    discount_satang = round_div_i128(
                        (subtotal_satang as i128) * (pct_bps as i128),
                        SCALE_BASIS_POINTS,
                    )
                    .unwrap_or(0) as Satang;
                }
            } else if let Ok(minor) = parse_money_input_to_minor(raw_disc, fiscal.currency_code) {
                discount_satang = minor.max(0).min(subtotal_satang);
            }
        }

        Ok((subtotal_satang, discount_satang))
    }

    pub(crate) fn compute_held_bill_total_satang_on_db(
        &self,
        db: &Connection,
        cart: &[HeldBillCartLineDto],
        tax_mode: TaxMode,
        discount_mode: Option<DiscountInputMode>,
        discount_input: Option<&str>,
    ) -> Result<Satang, String> {
        let fiscal = self.get_fiscal_config_on_db(db)?;
        let (subtotal_satang, discount_satang) = self.compute_held_bill_discount_breakdown_on_db(
            db,
            cart,
            discount_mode,
            discount_input,
        )?;
        Ok(compute_order_financial_totals(&OrderFinancialComputationInput {
            subtotal_satang,
            discount_satang,
            vat_rate_bps: fiscal.vat_rate_bps,
            tax_mode,
            currency_code: fiscal.currency_code,
            apply_cash_rounding: false,
            cash_rounding_step_major: 0,
        })
        .total_satang)
    }

    fn void_and_cleanup_held_bill_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        held_bills: &[HeldBillRecordDto],
        target_idx: usize,
        voided_by_user_id: &str,
        void_reason: &str,
    ) -> Result<VoidHeldBillResult, String> {
        let target = &held_bills[target_idx];
        let remaining: Vec<HeldBillRecordDto> = held_bills
            .iter()
            .enumerate()
            .filter_map(|(i, b)| if i != target_idx { Some(b.clone()) } else { None })
            .collect();
        self.write_held_bills_on_db(db, outlet_id, &remaining, voided_by_user_id)?;

        let clean_reason = {
            let s = sanitize_guest_text(void_reason, 220);
            if s.is_empty() {
                "ยกเลิกบิลพักจาก POS".to_string()
            } else {
                s
            }
        };

        let mut kds_ids: HashSet<String> = target
            .linked_kds_sales_order_ids
            .clone()
            .unwrap_or_default()
            .into_iter()
            .collect();
        let linked_guest: HashSet<String> = target
            .linked_guest_order_ids
            .clone()
            .unwrap_or_default()
            .into_iter()
            .collect();

        // Sync QR orders status if linked
        let now_iso = utc_now_iso();
        let mut qr_orders = self.read_guest_orders_on_db(db, outlet_id)?;
        let mut qr_changed = false;
        for o in &mut qr_orders {
            let matched = o.held_bill_id.as_deref() == Some(&target.id)
                || linked_guest.contains(&o.id);
            if matched {
                if let Some(ref kds_id) = o.kds_sales_order_id {
                    kds_ids.insert(kds_id.clone());
                }
                if !matches!(
                    o.status,
                    rube_shared_contracts::qr_ordering::QrGuestOrderStatus::Settled
                        | rube_shared_contracts::qr_ordering::QrGuestOrderStatus::Rejected
                ) {
                    o.status = rube_shared_contracts::qr_ordering::QrGuestOrderStatus::Rejected;
                    o.rejection_reason = Some(clean_reason.clone());
                    o.updated_at_iso = now_iso.clone();
                    qr_changed = true;
                }
            }
        }
        if qr_changed {
            self.write_guest_orders_on_db(db, outlet_id, &qr_orders, voided_by_user_id)?;
        }

        let cancelled_kds_order_ids: Vec<String> = kds_ids.into_iter().collect();
        for kds_so_id in &cancelled_kds_order_ids {
            db.execute(
                "UPDATE sales_orders
                 SET status = 'VOIDED', voided_by = ?1, void_reason = ?2,
                     voided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?3 AND status = 'OPEN'",
                params![voided_by_user_id, clean_reason, kds_so_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE kitchen_orders
                 SET status = 'CANCELLED', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE sales_order_id = ?1 AND status != 'CANCELLED'",
                params![kds_so_id],
            )
            .map_err(|e| e.to_string())?;
        }

        let summary_json = serde_json::json!({
            "table": target.reference_label,
            "totalSatang": target.total_satang,
            "items": target.cart.iter().map(|c| format!("{}x{}", c.item_name, c.quantity_milli)).collect::<Vec<_>>(),
        })
        .to_string();
        let old_summary: String = summary_json.chars().take(400).collect();

        db.execute(
            "INSERT INTO security_audit_logs (
               event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
             ) VALUES ('HELD_BILL_VOIDED', ?1, ?2, ?3, ?4)",
            params![
                voided_by_user_id,
                format!("{} ({})", target.id, target.reference_label),
                old_summary,
                format!("VOIDED:{clean_reason}")
            ],
        )
        .map_err(|e| e.to_string())?;

        Ok(VoidHeldBillResult {
            voided_bill_id: target.id.clone(),
            held_bills: remaining,
            cancelled_kds_order_ids,
        })
    }

    pub fn list_held_bills(&self, outlet_id: &str) -> Result<Vec<HeldBillRecordDto>, String> {
        self.pool
            .execute_read(|db| self.read_held_bills_on_db(db, outlet_id))
    }

    pub fn upsert_held_bill(&self, input: UpsertHeldBillInput) -> Result<Vec<HeldBillRecordDto>, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let actor_user_id = input
            .actor_user_id
            .as_deref()
            .unwrap_or("USR-CASHIER-01")
            .to_string();

        self.pool.execute_write_immediate(|db| {
            let held_bills = self.read_held_bills_on_db(db, &outlet_id)?;
            let bill_id = input
                .bill
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| new_prefixed_id("HOLD"));
            let existing = held_bills.iter().find(|b| b.id == bill_id);
            if existing.is_none() {
                self.assert_new_held_bill_capacity(held_bills.len())?;
            }

            let incoming_claim = input.claim_token.as_deref().map(str::trim).unwrap_or("");
            if let Some(ex) = existing {
                if let Some(ref active_claim) = ex.active_claim_token {
                    if active_claim != incoming_claim {
                        return Err(format!(
                            "HTTP 409 บิลพัก \"{}\" กำลังถูกเรียกคิดเงินอยู่โดย {}",
                            ex.reference_label,
                            ex.active_claimed_by_name.as_deref().unwrap_or("เครื่องอื่น")
                        ));
                    }
                }
            }

            let mut allow_authorized_shrink = false;
            if let Some(ex) = existing {
                let prelim: Vec<HeldBillCartLineDto> = input
                    .bill
                    .cart
                    .iter()
                    .map(|item| self.normalize_held_cart_line(item, &bill_id, true, None))
                    .collect();
                let deficits = self.find_held_bill_line_deficits(&ex.cart, &prelim);
                if !deficits.is_empty() {
                    let clean_reason = sanitize_guest_text(input.void_reason.as_deref().unwrap_or(""), 220);
                    let Some(ref mgr_id) = input.authorized_by_manager_id else {
                        return Err(format!(
                            "HTTP 403 Forbidden: ห้ามลบหรือลดรายการในบิลพักโดยไม่มีรหัสอนุมัติ PIN ผู้จัดการ ({})",
                            deficits.join(", ")
                        ));
                    };
                    if clean_reason.is_empty() {
                        return Err(format!(
                            "HTTP 403 Forbidden: ห้ามลบหรือลดรายการในบิลพักโดยไม่มีเหตุผลและรหัสอนุมัติ PIN ผู้จัดการ ({})",
                            deficits.join(", ")
                        ));
                    }
                    allow_authorized_shrink = true;
                    let joined: String = deficits.join("; ").chars().take(400).collect();
                    db.execute(
                        "INSERT INTO security_audit_logs (
                           event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
                         ) VALUES ('HELD_BILL_ITEM_VOIDED', ?1, ?2, ?3, ?4)",
                        params![
                            mgr_id,
                            format!("{bill_id} ({})", ex.reference_label),
                            joined,
                            format!("AUTHORIZED:{clean_reason}")
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            let mut matched_prev: Vec<Option<&HeldBillCartLineDto>> =
                vec![None; input.bill.cart.len()];
            if let Some(ex) = existing {
                if !allow_authorized_shrink {
                    let mut used = HashSet::new();
                    for (idx, line) in input.bill.cart.iter().enumerate() {
                        let rk = sanitize_guest_text(&line.cart_key, 180);
                        if rk.is_empty() {
                            continue;
                        }
                        if let Some((pi, prev)) = ex
                            .cart
                            .iter()
                            .enumerate()
                            .find(|(pi, c)| !used.contains(pi) && c.cart_key == rk)
                        {
                            used.insert(pi);
                            matched_prev[idx] = Some(prev);
                        }
                    }
                    for (idx, line) in input.bill.cart.iter().enumerate() {
                        if matched_prev[idx].is_some() {
                            continue;
                        }
                        let sig = build_held_line_signature(
                            &line.variant_id,
                            &line.selected_modifier_ids,
                            line.override_line_total_satang,
                        );
                        let note = line
                            .guest_note
                            .as_deref()
                            .map(|s| sanitize_guest_text(s, 160))
                            .unwrap_or_default();
                        if let Some((pi, prev)) = ex.cart.iter().enumerate().find(|(pi, c)| {
                            !used.contains(pi)
                                && build_held_line_signature(
                                    &c.variant_id,
                                    &c.selected_modifier_ids,
                                    c.override_line_total_satang,
                                ) == sig
                                && c.guest_note.as_deref().unwrap_or("") == note
                        }) {
                            used.insert(pi);
                            matched_prev[idx] = Some(prev);
                        }
                    }
                }
            }

            let normalized_cart: Vec<HeldBillCartLineDto> = input
                .bill
                .cart
                .iter()
                .enumerate()
                .map(|(idx, line)| {
                    let mut norm = self.normalize_held_cart_line(
                        line,
                        &bill_id,
                        true,
                        matched_prev[idx],
                    );
                    if allow_authorized_shrink {
                        norm.locked_min_qty_milli = Some(norm.quantity_milli);
                    }
                    norm
                })
                .collect();

            let order_type = input
                .bill
                .order_type
                .or_else(|| existing.map(|e| e.order_type))
                .unwrap_or(PosOrderType::DineIn);
            let tax_mode = input
                .bill
                .tax_mode
                .or_else(|| existing.map(|e| e.tax_mode))
                .unwrap_or(TaxMode::Inclusive);
            let discount_mode = input
                .bill
                .discount_mode
                .or_else(|| existing.and_then(|e| e.discount_mode));
            let discount_input = input
                .bill
                .discount_input
                .clone()
                .or_else(|| existing.and_then(|e| e.discount_input.clone()));

            let mut guest_seen = HashSet::new();
            let mut merged_guest_ids = Vec::new();
            for id in existing
                .and_then(|e| e.linked_guest_order_ids.as_ref())
                .into_iter()
                .flatten()
                .chain(input.bill.linked_guest_order_ids.as_ref().into_iter().flatten())
            {
                if !id.is_empty() && guest_seen.insert(id.clone()) {
                    merged_guest_ids.push(id.clone());
                }
            }

            let mut kds_seen = HashSet::new();
            let mut merged_kds_ids = Vec::new();
            for id in existing
                .and_then(|e| e.linked_kds_sales_order_ids.as_ref())
                .into_iter()
                .flatten()
                .chain(input.bill.linked_kds_sales_order_ids.as_ref().into_iter().flatten())
            {
                if !id.is_empty() && kds_seen.insert(id.clone()) {
                    merged_kds_ids.push(id.clone());
                }
            }

            let (next_sub, next_disc) = self.compute_held_bill_discount_breakdown_on_db(
                db,
                &normalized_cart,
                discount_mode,
                discount_input.as_deref(),
            )?;

            let existing_is_kds = existing
                .map(|e| self.is_held_bill_kitchen_dispatched(e))
                .unwrap_or(false);
            let prev_disc = if let Some(ex) = existing {
                self.compute_held_bill_discount_breakdown_on_db(
                    db,
                    &ex.cart,
                    ex.discount_mode,
                    ex.discount_input.as_deref(),
                )?
                .1
            } else {
                0
            };

            if input.enforce_cashier_discount_policy == Some(true)
                && input.authorized_by_manager_id.is_none()
            {
                if existing_is_kds && next_disc > prev_disc {
                    return Err(
                        "HTTP 403 Forbidden: ห้ามใส่หรือเพิ่มส่วนลดบนบิลพักที่ส่งครัวแล้วโดยไม่มีรหัสอนุมัติ PIN ผู้จัดการ"
                            .to_string(),
                    );
                }
                if (next_disc as i128) * 10_000 > (next_sub as i128) * 1_000 {
                    return Err(
                        "HTTP 403 Forbidden: สิทธิ์ CASHIER สามารถให้ส่วนลดได้สูงสุด 10% ต่อบิล หากเกินกว่านี้ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติ"
                            .to_string(),
                    );
                }
            } else if existing_is_kds && next_disc > prev_disc {
                if let (Some(ref mgr_id), Some(ex)) = (&input.authorized_by_manager_id, existing) {
                    db.execute(
                        "INSERT INTO security_audit_logs (
                           event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
                         ) VALUES ('HELD_BILL_DISCOUNT_AUTHORIZED', ?1, ?2, ?3, ?4)",
                        params![
                            mgr_id,
                            format!("{bill_id} ({})", ex.reference_label),
                            prev_disc.to_string(),
                            next_disc.to_string()
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }

            let recomputed_total = if !normalized_cart.is_empty() {
                self.compute_held_bill_total_satang_on_db(
                    db,
                    &normalized_cart,
                    tax_mode,
                    discount_mode,
                    discount_input.as_deref(),
                )?
            } else {
                input.bill.total_satang.unwrap_or(0).max(0)
            };

            let keep_claim = input.keep_claim == Some(true)
                && existing.and_then(|e| e.active_claim_token.as_ref()).is_some();

            let next_bill = HeldBillRecordDto {
                id: bill_id.clone(),
                outlet_id: outlet_id.clone(),
                reference_label: {
                    let s = sanitize_guest_text(
                        input
                            .bill
                            .reference_label
                            .as_deref()
                            .or_else(|| existing.map(|e| e.reference_label.as_str()))
                            .unwrap_or("บิลพัก"),
                        60,
                    );
                    if s.is_empty() { "บิลพัก".to_string() } else { s }
                },
                order_type,
                tax_mode,
                discount_mode,
                discount_input,
                cart: normalized_cart,
                total_satang: recomputed_total,
                held_by_name: {
                    let s = sanitize_guest_text(
                        input
                            .bill
                            .held_by_name
                            .as_deref()
                            .or_else(|| existing.map(|e| e.held_by_name.as_str()))
                            .unwrap_or("Staff"),
                        60,
                    );
                    if s.is_empty() { "Staff".to_string() } else { s }
                },
                held_at_iso: input
                    .bill
                    .held_at_iso
                    .clone()
                    .filter(|s| !s.is_empty())
                    .or_else(|| existing.map(|e| e.held_at_iso.clone()))
                    .unwrap_or_else(utc_now_iso),
                version: Some(existing.and_then(|e| e.version).unwrap_or(0) + 1),
                active_claim_token: if keep_claim {
                    existing.and_then(|e| e.active_claim_token.clone())
                } else {
                    None
                },
                active_claimed_by_user_id: if keep_claim {
                    existing.and_then(|e| e.active_claimed_by_user_id.clone())
                } else {
                    None
                },
                active_claimed_by_name: if keep_claim {
                    existing.and_then(|e| e.active_claimed_by_name.clone())
                } else {
                    None
                },
                active_claimed_at_iso: if keep_claim {
                    existing.and_then(|e| e.active_claimed_at_iso.clone())
                } else {
                    None
                },
                linked_guest_order_ids: if merged_guest_ids.is_empty() {
                    None
                } else {
                    Some(merged_guest_ids)
                },
                linked_kds_sales_order_ids: if merged_kds_ids.is_empty() {
                    None
                } else {
                    Some(merged_kds_ids)
                },
            };

            let mut next_list = Vec::with_capacity(held_bills.len() + 1);
            next_list.push(next_bill);
            for b in held_bills {
                if b.id != bill_id {
                    next_list.push(b);
                }
            }
            self.write_held_bills_on_db(db, &outlet_id, &next_list, &actor_user_id)?;
            Ok(next_list)
        })
    }

    pub fn claim_held_bill(&self, input: ClaimHeldBillInput) -> Result<ClaimHeldBillResult, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let target_id = input.id.trim().to_string();
        let claimed_by_user_id = input
            .claimed_by_user_id
            .as_deref()
            .unwrap_or("USR-CASHIER-01")
            .to_string();
        let claimed_by_name = {
            let s = sanitize_guest_text(input.claimed_by_name.as_deref().unwrap_or("Cashier"), 60);
            if s.is_empty() { "Cashier".to_string() } else { s }
        };
        let claim_token = {
            let s = sanitize_guest_text(input.claim_token.as_deref().unwrap_or(""), 80);
            if s.is_empty() { new_prefixed_id("CLAIM") } else { s }
        };

        self.pool.execute_write_immediate(|db| {
            let mut held_bills = self.read_held_bills_on_db(db, &outlet_id)?;
            let Some(idx) = held_bills.iter().position(|b| b.id == target_id) else {
                return Err(
                    "HTTP 404 ไม่พบบิลพักที่ระบุ (อาจถูกชำระเงินหรือยกเลิกไปแล้ว)".to_string(),
                );
            };
            let target = &held_bills[idx];
            if let Some(ref existing_tok) = target.active_claim_token {
                if existing_tok != &claim_token && input.force_takeover != Some(true) {
                    return Err(format!(
                        "HTTP 409 บิลพัก \"{}\" กำลังถูกเรียกคิดเงินอยู่โดย {}",
                        target.reference_label,
                        target.active_claimed_by_name.as_deref().unwrap_or("เครื่องอื่น")
                    ));
                }
            }

            let mut claimed = target.clone();
            claimed.cart = target
                .cart
                .iter()
                .map(|c| self.normalize_held_cart_line(c, &target.id, true, None))
                .collect();
            claimed.version = Some(target.version.unwrap_or(1));
            claimed.active_claim_token = Some(claim_token);
            claimed.active_claimed_by_user_id = Some(claimed_by_user_id.clone());
            claimed.active_claimed_by_name = Some(claimed_by_name);
            claimed.active_claimed_at_iso = Some(utc_now_iso());

            held_bills[idx] = claimed.clone();
            self.write_held_bills_on_db(db, &outlet_id, &held_bills, &claimed_by_user_id)?;
            Ok(ClaimHeldBillResult {
                held_bill: claimed,
                held_bills,
            })
        })
    }

    pub fn release_held_bill_claim(
        &self,
        input: ReleaseHeldBillClaimInput,
    ) -> Result<Vec<HeldBillRecordDto>, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let target_id = input.id.trim().to_string();
        let actor_user_id = input
            .actor_user_id
            .as_deref()
            .unwrap_or("USR-CASHIER-01")
            .to_string();
        let incoming = input.claim_token.as_deref().map(str::trim).unwrap_or("");

        self.pool.execute_write_immediate(|db| {
            let mut held_bills = self.read_held_bills_on_db(db, &outlet_id)?;
            let Some(idx) = held_bills.iter().position(|b| b.id == target_id) else {
                return Ok(held_bills);
            };
            if let Some(ref active_tok) = held_bills[idx].active_claim_token {
                if active_tok != incoming && input.force != Some(true) {
                    return Err(format!(
                        "HTTP 409 บิลพัก \"{}\" ถูกเรียกใช้งานโดยเครื่องอื่นแล้ว",
                        held_bills[idx].reference_label
                    ));
                }
            } else {
                return Ok(held_bills);
            }
            held_bills[idx].active_claim_token = None;
            held_bills[idx].active_claimed_by_user_id = None;
            held_bills[idx].active_claimed_by_name = None;
            held_bills[idx].active_claimed_at_iso = None;
            self.write_held_bills_on_db(db, &outlet_id, &held_bills, &actor_user_id)?;
            Ok(held_bills)
        })
    }

    pub fn void_held_bill(&self, input: VoidHeldBillInput) -> Result<VoidHeldBillResult, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let target_id = input.id.trim().to_string();

        self.pool.execute_write_immediate(|db| {
            let held_bills = self.read_held_bills_on_db(db, &outlet_id)?;
            let Some(idx) = held_bills.iter().position(|b| b.id == target_id) else {
                return Err("HTTP 404 ไม่พบบิลพักที่ต้องการยกเลิก".to_string());
            };
            self.void_and_cleanup_held_bill_on_db(
                db,
                &outlet_id,
                &held_bills,
                idx,
                &input.voided_by_user_id,
                &input.void_reason,
            )
        })
    }

    pub fn void_held_bill_item(
        &self,
        input: VoidHeldBillItemInput,
    ) -> Result<VoidHeldBillItemResult, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let target_id = input.id.trim().to_string();
        let clean_reason = sanitize_guest_text(&input.void_reason, 220);
        if clean_reason.chars().count() < 2 {
            return Err("HTTP 400 กรุณาระบุเหตุผลการลดหรือลบรายการในบิลพัก".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let mut held_bills = self.read_held_bills_on_db(db, &outlet_id)?;
            let Some(idx) = held_bills.iter().position(|b| b.id == target_id) else {
                return Err("HTTP 404 ไม่พบบิลพักที่ระบุ".to_string());
            };
            let bill = held_bills[idx].clone();
            if let Some(exp_ver) = input.expected_version {
                if bill.version.unwrap_or(1) != exp_ver {
                    return Err(
                        "HTTP 409 บิลพักมีการอัปเดตรายการใหม่ กรุณารีเฟรชบิลก่อนแก้ไข"
                            .to_string(),
                    );
                }
            }
            let Some(line_idx) = bill.cart.iter().position(|c| c.cart_key == input.target_cart_key) else {
                return Err("HTTP 404 ไม่พบรายการสินค้าที่ต้องการลด/ลบในบิลพัก".to_string());
            };
            let target_line = bill.cart[line_idx].clone();
            let next_qty = input.next_quantity_milli.max(0);
            if next_qty >= target_line.quantity_milli {
                return Err("HTTP 400 จำนวนใหม่ต้องน้อยกว่าจำนวนเดิมในบิลพัก".to_string());
            }

            let mut next_cart = Vec::new();
            for (i, line) in bill.cart.iter().enumerate() {
                if i != line_idx {
                    next_cart.push(self.normalize_held_cart_line(line, &bill.id, true, None));
                } else if next_qty > 0 {
                    let mut updated = line.clone();
                    updated.override_line_total_satang = None;
                    updated.scale_badge_text = None;
                    updated.quantity_milli = next_qty;
                    updated.held_line_locked = Some(true);
                    updated.locked_min_qty_milli = Some(next_qty);
                    updated.held_bill_origin_id = Some(bill.id.clone());
                    next_cart.push(updated);
                }
            }

            if next_cart.is_empty() {
                let voided = self.void_and_cleanup_held_bill_on_db(
                    db,
                    &outlet_id,
                    &held_bills,
                    idx,
                    &input.voided_by_user_id,
                    &clean_reason,
                )?;
                return Ok(VoidHeldBillItemResult {
                    held_bill: None,
                    held_bills: voided.held_bills,
                    bill_voided_completely: true,
                });
            }

            let next_total = self.compute_held_bill_total_satang_on_db(
                db,
                &next_cart,
                bill.tax_mode,
                bill.discount_mode,
                bill.discount_input.as_deref(),
            )?;
            let mut updated_bill = bill.clone();
            updated_bill.cart = next_cart;
            updated_bill.total_satang = next_total;
            updated_bill.version = Some(bill.version.unwrap_or(1) + 1);

            held_bills[idx] = updated_bill.clone();
            self.write_held_bills_on_db(db, &outlet_id, &held_bills, &input.voided_by_user_id)?;

            let log_summary: String = format!(
                "{} qty {} -> {next_qty} ({} -> {next_total})",
                target_line.item_name, target_line.quantity_milli, bill.total_satang
            )
            .chars()
            .take(400)
            .collect();
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('HELD_BILL_ITEM_VOIDED', ?1, ?2, ?3, ?4)",
                params![
                    input.voided_by_user_id,
                    format!("{} ({})", bill.id, bill.reference_label),
                    log_summary,
                    format!("AUTHORIZED:{clean_reason}")
                ],
            )
            .map_err(|e| e.to_string())?;

            Ok(VoidHeldBillItemResult {
                held_bill: Some(updated_bill),
                held_bills,
                bill_voided_completely: false,
            })
        })
    }
}
