//! Inventory, Purchase Order Landed Cost (LRM), Transfer Orders, Physical Count &
//! Ledger Conservation Repository (`inventory_po_transfer.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/inventory-po-transfer-domain.ts`.

use super::{bool_to_sqlite, new_prefixed_id, CoreEngine};
use crate::domains::costing_mac::{allocate_landed_cost_exact, compute_new_mac, PoLineInput};
use crate::domains::math_i128::round_div_to_i64;
use crate::repositories::types::{
    CreatePurchaseOrderInput, DispatchTransferOrderInput, ExecuteInventoryCountInput,
    InventoryCountLineDto, InventoryCountResult, InventoryLedgerEntryDto, PoReceivePreviewLine,
    PoReceiveResult, PurchaseOrderHistoryDto, ReceiveTransferOrderInput,
    TransferDispatchedItemDto, TransferOrderDispatchResult, TransferOrderHistoryDto,
    TransferOrderHistoryItemDto, TransferOrderReceiveResult, TransferReceivedItemDto,
};
use rube_shared_contracts::construction::{
    convert_pack_cost_to_base_unit_micro, convert_sold_pack_to_base_milli,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, MicroBaht, MilliUnit, Satang,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStockDeltaInput {
    #[serde(default)]
    pub outlet_id: String,
    pub variant_id: String,
    #[serde(default)]
    pub transaction_type: String, // 'SALE_DIRECT' | 'SALE_BOM' | 'SALE_MODIFIER' | 'ADJUSTMENT'
    pub quantity_delta_milli: MilliUnit,
    #[serde(default)]
    pub reference_type: String,
    #[serde(default)]
    pub reference_id: String,
    #[serde(default)]
    pub performed_by_user_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_negative_stock: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordStockDeltaResult {
    pub stock_before_milli: MilliUnit,
    pub stock_after_milli: MilliUnit,
    pub unit_cost_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerConservationMismatch {
    pub variant_id: String,
    pub ledger_sum_milli: MilliUnit,
    pub level_stock_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerConservationResult {
    pub valid: bool,
    pub checked_variants_count: usize,
    pub mismatches: Vec<LedgerConservationMismatch>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterOutletInput {
    #[serde(default)]
    pub id: String,
    pub code: String,
    pub name: String,
    #[serde(default)]
    pub is_warehouse: Option<bool>,
}

struct NormalizedPoLine {
    variant_id: String,
    item_name: String,
    ordered_qty_milli: MilliUnit,
    received_qty_milli: MilliUnit,
    base_unit_cost_micro_baht: MicroBaht,
}

fn normalize_po_lines_on_db(
    db: &Connection,
    outlet_id: &str,
    input: &CreatePurchaseOrderInput,
) -> Result<(Vec<NormalizedPoLine>, HashMap<String, (MilliUnit, MicroBaht)>), String> {
    if input.items.is_empty() {
        return Ok((Vec::new(), HashMap::new()));
    }
    for lc in &input.landed_costs {
        assert_non_negative_i64(lc.amount_satang, "landedCosts[].amountSatang")
            .map_err(|e| e.to_string())?;
    }

    let mut level_map: HashMap<String, (MilliUnit, MicroBaht, String)> = HashMap::new();
    let mut normalized = Vec::with_capacity(input.items.len());

    for item in &input.items {
        assert_positive_i64(item.ordered_qty_milli, "items[].orderedQtyMilli")
            .map_err(|e| e.to_string())?;
        assert_positive_i64(item.received_qty_milli, "items[].receivedQtyMilli")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(item.base_unit_cost_micro_baht, "items[].baseUnitCostMicroBaht")
            .map_err(|e| e.to_string())?;

        if !level_map.contains_key(&item.variant_id) {
            let row: Option<(MilliUnit, MicroBaht, String)> = db
                .query_row(
                    "SELECT COALESCE(il.in_stock_milli, 0),
                            COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0),
                            i.name
                     FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                     WHERE v.id = ?2",
                    params![outlet_id, item.variant_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((stock, mac, name)) = row else {
                return Err(format!("HTTP 404 Variant not found: {}", item.variant_id));
            };
            level_map.insert(item.variant_id.clone(), (stock, mac, name));
        }

        let item_name = level_map
            .get(&item.variant_id)
            .map(|v| v.2.clone())
            .unwrap_or_else(|| item.variant_id.clone());

        if let Some(pack_id) = item.uom_pack_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
        {
            let pack: Option<(String, MilliUnit, i64, i64)> = db
                .query_row(
                    "SELECT variant_id, conversion_factor_milli, can_purchase, active
                     FROM variant_uom_packs WHERE id = ?1",
                    params![pack_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((pack_var, factor, can_purchase, active)) = pack else {
                return Err(format!(
                    "HTTP 400 Invalid or non-purchasable UOM pack '{pack_id}' for variant {}",
                    item.variant_id
                ));
            };
            if active != 1 || pack_var != item.variant_id || can_purchase != 1 {
                return Err(format!(
                    "HTTP 400 Invalid or non-purchasable UOM pack '{pack_id}' for variant {}",
                    item.variant_id
                ));
            }
            let ord = convert_sold_pack_to_base_milli(item.ordered_qty_milli, factor)
                .map_err(|e| e.to_string())?;
            let rec = convert_sold_pack_to_base_milli(item.received_qty_milli, factor)
                .map_err(|e| e.to_string())?;
            let base_cost = convert_pack_cost_to_base_unit_micro(item.base_unit_cost_micro_baht, factor)
                .map_err(|e| e.to_string())?;
            normalized.push(NormalizedPoLine {
                variant_id: item.variant_id.clone(),
                item_name,
                ordered_qty_milli: ord,
                received_qty_milli: rec,
                base_unit_cost_micro_baht: base_cost,
            });
        } else {
            normalized.push(NormalizedPoLine {
                variant_id: item.variant_id.clone(),
                item_name,
                ordered_qty_milli: item.ordered_qty_milli,
                received_qty_milli: item.received_qty_milli,
                base_unit_cost_micro_baht: item.base_unit_cost_micro_baht,
            });
        }
    }

    let snap_map: HashMap<String, (MilliUnit, MicroBaht)> = level_map
        .into_iter()
        .map(|(k, (s, m, _))| (k, (s, m)))
        .collect();
    Ok((normalized, snap_map))
}

impl CoreEngine {
    pub fn preview_purchase_order_costing(
        &self,
        input: &CreatePurchaseOrderInput,
    ) -> Result<Vec<PoReceivePreviewLine>, String> {
        if input.items.is_empty() {
            return Ok(Vec::new());
        }
        self.pool.execute_read(|db| {
            let (normalized, mut rolling) =
                normalize_po_lines_on_db(db, &input.outlet_id, input)?;
            let total_landed_satang: Satang = input.landed_costs.iter().map(|lc| lc.amount_satang).sum();
            let po_inputs: Vec<PoLineInput> = normalized
                .iter()
                .map(|l| PoLineInput {
                    item_id: l.variant_id.clone(),
                    received_qty_milli: l.received_qty_milli,
                    base_unit_cost_micro_baht: l.base_unit_cost_micro_baht,
                })
                .collect();
            let allocated = allocate_landed_cost_exact(&po_inputs, total_landed_satang)
                .map_err(|e| e.to_string())?;

            let mut out = Vec::with_capacity(normalized.len());
            for (line, alloc) in normalized.iter().zip(allocated.iter()) {
                let (stock_before, mac_before) =
                    rolling.get(&line.variant_id).copied().unwrap_or((0, 0));
                let stock_after = stock_before
                    .checked_add(line.received_qty_milli)
                    .ok_or_else(|| "HTTP 400 Stock receive overflow".to_string())?;
                let mac_after = compute_new_mac(
                    stock_before,
                    mac_before,
                    line.received_qty_milli,
                    alloc.effective_unit_cost_micro_baht,
                )
                .map_err(|e| e.to_string())?;
                rolling.insert(line.variant_id.clone(), (stock_after, mac_after));

                out.push(PoReceivePreviewLine {
                    variant_id: line.variant_id.clone(),
                    item_name: line.item_name.clone(),
                    received_qty_milli: line.received_qty_milli,
                    base_unit_cost_micro_baht: line.base_unit_cost_micro_baht,
                    allocated_landed_cost_micro_baht: alloc.allocated_landed_cost_micro_baht,
                    effective_unit_cost_micro_baht: alloc.effective_unit_cost_micro_baht,
                    stock_before_milli: stock_before,
                    stock_after_milli: stock_after,
                    mac_before_micro_baht: mac_before,
                    mac_after_micro_baht: mac_after,
                    triggered_negative_stock_guard: stock_before <= 0,
                });
            }
            Ok(out)
        })
    }

    pub fn receive_purchase_order_with_landed_costs(
        &self,
        input: CreatePurchaseOrderInput,
    ) -> Result<PoReceiveResult, String> {
        if input.items.is_empty() {
            return Err("Purchase order must have at least 1 line item".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let (normalized, mut rolling) =
                normalize_po_lines_on_db(db, &input.outlet_id, &input)?;
            let total_landed_cost_satang: Satang =
                input.landed_costs.iter().map(|lc| lc.amount_satang).sum();
            let po_inputs: Vec<PoLineInput> = normalized
                .iter()
                .map(|l| PoLineInput {
                    item_id: l.variant_id.clone(),
                    received_qty_milli: l.received_qty_milli,
                    base_unit_cost_micro_baht: l.base_unit_cost_micro_baht,
                })
                .collect();
            let allocated = allocate_landed_cost_exact(&po_inputs, total_landed_cost_satang)
                .map_err(|e| e.to_string())?;

            let mut total_merch_micro_times_milli: i128 = 0;
            for line in &normalized {
                total_merch_micro_times_milli +=
                    (line.received_qty_milli as i128) * (line.base_unit_cost_micro_baht as i128);
            }
            // Subtotal satang = round((sum rec_milli * base_micro) / 10_000_000)
            let subtotal_satang = round_div_to_i64(total_merch_micro_times_milli, 10_000_000)
                .map_err(|e| e.to_string())?;
            let grand_total_satang = subtotal_satang + total_landed_cost_satang;

            let po_id = new_prefixed_id("PO");
            db.execute(
                "INSERT INTO purchase_orders (
                   id, po_number, outlet_id, supplier_id, status,
                   subtotal_satang, total_landed_cost_satang, grand_total_satang,
                   received_at, created_by
                 ) VALUES (?1, ?2, ?3, ?4, 'RECEIVED', ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?8)",
                params![
                    po_id,
                    input.po_number,
                    input.outlet_id,
                    input.supplier_id,
                    subtotal_satang,
                    total_landed_cost_satang,
                    grand_total_satang,
                    input.created_by_user_id
                ],
            )
            .map_err(|e| e.to_string())?;

            for lc in &input.landed_costs {
                db.execute(
                    "INSERT INTO purchase_order_landed_costs (
                       id, purchase_order_id, cost_type, description, amount_satang
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        new_prefixed_id("LC"),
                        po_id,
                        lc.cost_type.as_str(),
                        lc.description,
                        lc.amount_satang
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            let mut total_allocated_landed_micro_baht: i64 = 0;
            let mut preview_lines = Vec::with_capacity(normalized.len());

            for (line, alloc) in normalized.iter().zip(allocated.iter()) {
                total_allocated_landed_micro_baht += alloc.allocated_landed_cost_micro_baht;
                db.execute(
                    "INSERT INTO purchase_order_items (
                       id, purchase_order_id, variant_id, ordered_qty_milli, received_qty_milli,
                       base_unit_cost_micro_baht, allocated_landed_cost_micro_baht, effective_unit_cost_micro_baht
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        new_prefixed_id("POI"),
                        po_id,
                        line.variant_id,
                        line.ordered_qty_milli,
                        line.received_qty_milli,
                        line.base_unit_cost_micro_baht,
                        alloc.allocated_landed_cost_micro_baht,
                        alloc.effective_unit_cost_micro_baht
                    ],
                )
                .map_err(|e| e.to_string())?;

                let (stock_before, mac_before) =
                    rolling.get(&line.variant_id).copied().unwrap_or((0, 0));
                let stock_after = stock_before
                    .checked_add(line.received_qty_milli)
                    .ok_or_else(|| "HTTP 400 Stock receive overflow".to_string())?;
                let mac_after = compute_new_mac(
                    stock_before,
                    mac_before,
                    line.received_qty_milli,
                    alloc.effective_unit_cost_micro_baht,
                )
                .map_err(|e| e.to_string())?;
                rolling.insert(line.variant_id.clone(), (stock_after, mac_after));

                db.execute(
                    "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                       in_stock_milli = excluded.in_stock_milli,
                       average_cost_micro_baht = excluded.average_cost_micro_baht,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                    params![
                        format!("INV-{}-{}", input.outlet_id, line.variant_id),
                        input.outlet_id,
                        line.variant_id,
                        stock_after,
                        mac_after
                    ],
                )
                .map_err(|e| e.to_string())?;

                db.execute(
                    "INSERT INTO inventory_transactions (
                       id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                       stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                       reference_type, reference_id, performed_by
                     ) VALUES (?1, ?2, ?3, 'PO_RECEIVE', ?4, ?5, ?6, ?7, 'PURCHASE_ORDER', ?8, ?9)",
                    params![
                        new_prefixed_id("TX"),
                        input.outlet_id,
                        line.variant_id,
                        line.received_qty_milli,
                        stock_before,
                        stock_after,
                        alloc.effective_unit_cost_micro_baht,
                        po_id,
                        input.created_by_user_id
                    ],
                )
                .map_err(|e| e.to_string())?;

                preview_lines.push(PoReceivePreviewLine {
                    variant_id: line.variant_id.clone(),
                    item_name: line.item_name.clone(),
                    received_qty_milli: line.received_qty_milli,
                    base_unit_cost_micro_baht: line.base_unit_cost_micro_baht,
                    allocated_landed_cost_micro_baht: alloc.allocated_landed_cost_micro_baht,
                    effective_unit_cost_micro_baht: alloc.effective_unit_cost_micro_baht,
                    stock_before_milli: stock_before,
                    stock_after_milli: stock_after,
                    mac_before_micro_baht: mac_before,
                    mac_after_micro_baht: mac_after,
                    triggered_negative_stock_guard: stock_before <= 0,
                });
            }

            Ok(PoReceiveResult {
                purchase_order_id: po_id,
                po_number: input.po_number,
                total_landed_cost_satang,
                total_allocated_landed_micro_baht,
                lines: preview_lines,
            })
        })
    }

    pub fn record_stock_delta(
        &self,
        input: RecordStockDeltaInput,
    ) -> Result<RecordStockDeltaResult, String> {
        let tx_type = if input.transaction_type.trim().is_empty() {
            "ADJUSTMENT".to_string()
        } else {
            input.transaction_type.trim().to_ascii_uppercase()
        };
        if !matches!(
            tx_type.as_str(),
            "SALE_DIRECT" | "SALE_BOM" | "SALE_MODIFIER" | "ADJUSTMENT"
        ) {
            return Err(format!("HTTP 400 Invalid transaction_type: {tx_type}"));
        }
        if input.quantity_delta_milli == 0 {
            return Err("quantityDeltaMilli cannot be 0".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let lvl: Option<(Option<MilliUnit>, MicroBaht)> = db
                .query_row(
                    "SELECT il.in_stock_milli,
                            COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0)
                     FROM item_variants v
                     LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                     WHERE v.id = ?2",
                    params![input.outlet_id, input.variant_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((cur_stock_opt, unit_cost_micro_baht)) = lvl else {
                return Err(format!("HTTP 404 Variant not found: {}", input.variant_id));
            };
            let stock_before_milli = cur_stock_opt.unwrap_or(0);
            let stock_after_milli = stock_before_milli
                .checked_add(input.quantity_delta_milli)
                .ok_or_else(|| "HTTP 400 Stock adjustment overflow".to_string())?;
            if stock_after_milli < 0 && input.allow_negative_stock != Some(true) {
                return Err(format!(
                    "HTTP 409 Insufficient stock for variant {}: available {}, delta {}",
                    input.variant_id, stock_before_milli, input.quantity_delta_milli
                ));
            }

            let mut effective_ref_type = input.reference_type.clone();
            let mut effective_ref_id = input.reference_id.clone();
            if tx_type == "ADJUSTMENT" {
                let raw_reason = input
                    .reason_code
                    .as_deref()
                    .unwrap_or(&input.reference_type)
                    .trim()
                    .to_ascii_uppercase();
                let normalized_reason = match raw_reason.as_str() {
                    "DAMAGED" | "EXPIRED" | "INTERNAL_USE" | "THEFT_LOSS" | "FOUND_SURPLUS"
                    | "RE_COUNT" => raw_reason,
                    _ => {
                        if input.quantity_delta_milli > 0 {
                            "FOUND_SURPLUS".to_string()
                        } else {
                            "INTERNAL_USE".to_string()
                        }
                    }
                };
                let adj_id = new_prefixed_id("ADJ");
                let adj_num = format!("ADJ-{}", &adj_id[4..adj_id.len().min(16)]);
                let adj_notes = input
                    .notes
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned)
                    .or_else(|| {
                        let ref_combined =
                            format!("{}:{}", input.reference_type.trim(), input.reference_id.trim());
                        if ref_combined == ":" {
                            None
                        } else {
                            Some(ref_combined)
                        }
                    });
                db.execute(
                    "INSERT INTO stock_adjustments (
                       id, adjustment_number, outlet_id, reason_code, notes, created_by
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![
                        adj_id,
                        adj_num,
                        input.outlet_id,
                        normalized_reason,
                        adj_notes,
                        input.performed_by_user_id,
                    ],
                )
                .map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO stock_adjustment_items (
                       id, stock_adjustment_id, variant_id, quantity_delta_milli, unit_cost_micro_baht
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        new_prefixed_id("ADJI"),
                        adj_id,
                        input.variant_id,
                        input.quantity_delta_milli,
                        unit_cost_micro_baht,
                    ],
                )
                .map_err(|e| e.to_string())?;
                if effective_ref_type.trim().is_empty() {
                    effective_ref_type = "STOCK_ADJUSTMENT".to_string();
                }
                if effective_ref_id.trim().is_empty() {
                    effective_ref_id = adj_id;
                }
            }

            db.execute(
                "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                   in_stock_milli = excluded.in_stock_milli,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                params![
                    format!("INV-{}-{}", input.outlet_id, input.variant_id),
                    input.outlet_id,
                    input.variant_id,
                    stock_after_milli,
                    unit_cost_micro_baht
                ],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO inventory_transactions (
                   id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                   stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                   reference_type, reference_id, performed_by
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
                params![
                    new_prefixed_id("TX"),
                    input.outlet_id,
                    input.variant_id,
                    tx_type,
                    input.quantity_delta_milli,
                    stock_before_milli,
                    stock_after_milli,
                    unit_cost_micro_baht,
                    effective_ref_type,
                    effective_ref_id,
                    input.performed_by_user_id
                ],
            )
            .map_err(|e| e.to_string())?;

            Ok(RecordStockDeltaResult {
                stock_before_milli,
                stock_after_milli,
                unit_cost_micro_baht,
            })
        })
    }

    pub fn verify_ledger_conservation_invariant(
        &self,
        outlet_id: &str,
    ) -> Result<LedgerConservationResult, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT v.variant_id,
                            COALESCE((
                              SELECT SUM(t.quantity_change_milli)
                              FROM inventory_transactions t
                              WHERE t.outlet_id = ?1 AND t.variant_id = v.variant_id
                            ), 0) AS ledger_sum,
                            COALESCE((
                              SELECT il.in_stock_milli
                              FROM inventory_levels il
                              WHERE il.outlet_id = ?1 AND il.variant_id = v.variant_id
                            ), 0) AS level_stock
                     FROM (
                       SELECT variant_id FROM inventory_levels WHERE outlet_id = ?1
                       UNION
                       SELECT variant_id FROM inventory_transactions WHERE outlet_id = ?1
                     ) v
                     ORDER BY v.variant_id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, MilliUnit>(1)?,
                        r.get::<_, MilliUnit>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut checked = 0usize;
            let mut mismatches = Vec::new();
            for row in rows {
                let (variant_id, ledger_sum_milli, level_stock_milli) =
                    row.map_err(|e| e.to_string())?;
                checked += 1;
                if ledger_sum_milli != level_stock_milli {
                    mismatches.push(LedgerConservationMismatch {
                        variant_id,
                        ledger_sum_milli,
                        level_stock_milli,
                    });
                }
            }
            Ok(LedgerConservationResult {
                valid: mismatches.is_empty(),
                checked_variants_count: checked,
                mismatches,
            })
        })
    }

    pub fn register_outlet(&self, input: RegisterOutletInput) -> Result<(), String> {
        let eff_code = input.code.trim().to_ascii_uppercase();
        let eff_name = input.name.trim().to_string();
        if eff_code.is_empty() || eff_name.is_empty() {
            return Err("HTTP 400 Outlet code and name are required".to_string());
        }
        let eff_id = if input.id.trim().is_empty() {
            format!("OUTLET-{eff_code}")
        } else {
            input.id.trim().to_string()
        };
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT OR IGNORE INTO outlets (id, code, name, is_warehouse)
                 VALUES (?1, ?2, ?3, ?4)",
                params![
                    eff_id,
                    eff_code,
                    eff_name,
                    bool_to_sqlite(input.is_warehouse == Some(true))
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn dispatch_transfer_order(
        &self,
        input: DispatchTransferOrderInput,
    ) -> Result<TransferOrderDispatchResult, String> {
        if input.source_outlet_id == input.destination_outlet_id {
            return Err("HTTP 400 Source and destination outlets must differ".to_string());
        }
        if input.items.is_empty() {
            return Err("Transfer order must include at least 1 item".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            // Pre-validate duplicate variants & sufficient stock at source outlet BEFORE any DB mutation
            let mut seen_variants: HashSet<String> = HashSet::new();
            let mut validated_items: Vec<(String, MilliUnit, MilliUnit, MilliUnit, MicroBaht)> =
                Vec::with_capacity(input.items.len());
            for item in &input.items {
                assert_positive_i64(item.quantity_milli, "items[].quantityMilli")
                    .map_err(|e| format!("HTTP 400 {e}"))?;
                if !seen_variants.insert(item.variant_id.clone()) {
                    return Err(format!(
                        "HTTP 400 Duplicate variantId in transfer order: {}",
                        item.variant_id
                    ));
                }
                let lvl: Option<(Option<MilliUnit>, MicroBaht)> = db
                    .query_row(
                        "SELECT il.in_stock_milli,
                                COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0)
                         FROM item_variants v
                         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                         WHERE v.id = ?2",
                        params![input.source_outlet_id, item.variant_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((stock_opt, unit_cost_micro)) = lvl else {
                    return Err(format!("HTTP 404 Variant not found: {}", item.variant_id));
                };
                let stock_before = stock_opt.unwrap_or(0);
                let stock_after = stock_before
                    .checked_sub(item.quantity_milli)
                    .ok_or_else(|| "HTTP 400 Transfer stock subtraction overflow".to_string())?;
                if stock_after < 0 {
                    return Err(format!(
                        "HTTP 409 Insufficient stock at source outlet {} for variant {}: available {}, requested {}",
                        input.source_outlet_id, item.variant_id, stock_before, item.quantity_milli
                    ));
                }
                validated_items.push((
                    item.variant_id.clone(),
                    item.quantity_milli,
                    stock_before,
                    stock_after,
                    unit_cost_micro,
                ));
            }

            let transfer_order_id = new_prefixed_id("TR");
            db.execute(
                "INSERT INTO transfer_orders (
                   id, transfer_number, source_outlet_id, destination_outlet_id, status, dispatched_at
                 ) VALUES (?1, ?2, ?3, ?4, 'IN_TRANSIT', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))",
                params![
                    transfer_order_id,
                    input.transfer_number,
                    input.source_outlet_id,
                    input.destination_outlet_id
                ],
            )
            .map_err(|e| e.to_string())?;

            let mut dispatched_items = Vec::with_capacity(validated_items.len());
            for (variant_id, quantity_milli, stock_before, stock_after, unit_cost_micro) in validated_items {
                db.execute(
                    "INSERT INTO transfer_order_items (
                       id, transfer_order_id, variant_id, quantity_milli, transfer_unit_cost_micro_baht
                     ) VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        new_prefixed_id("TOI"),
                        transfer_order_id,
                        variant_id,
                        quantity_milli,
                        unit_cost_micro
                    ],
                )
                .map_err(|e| e.to_string())?;

                db.execute(
                    "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                       in_stock_milli = excluded.in_stock_milli,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                    params![
                        format!("INV-{}-{}", input.source_outlet_id, variant_id),
                        input.source_outlet_id,
                        variant_id,
                        stock_after,
                        unit_cost_micro
                    ],
                )
                .map_err(|e| e.to_string())?;

                db.execute(
                    "INSERT INTO inventory_transactions (
                       id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                       stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                       reference_type, reference_id, performed_by
                     ) VALUES (?1, ?2, ?3, 'TRANSFER_OUT', ?4, ?5, ?6, ?7, 'TRANSFER_ORDER', ?8, ?9)",
                    params![
                        new_prefixed_id("TX"),
                        input.source_outlet_id,
                        variant_id,
                        -quantity_milli,
                        stock_before,
                        stock_after,
                        unit_cost_micro,
                        transfer_order_id,
                        input.performed_by_user_id
                    ],
                )
                .map_err(|e| e.to_string())?;

                dispatched_items.push(TransferDispatchedItemDto {
                    variant_id,
                    quantity_milli,
                    transfer_unit_cost_micro_baht: unit_cost_micro,
                    source_stock_after_milli: stock_after,
                });
            }

            Ok(TransferOrderDispatchResult {
                transfer_order_id,
                transfer_number: input.transfer_number,
                source_outlet_id: input.source_outlet_id,
                destination_outlet_id: input.destination_outlet_id,
                status: "IN_TRANSIT".to_string(),
                dispatched_items,
            })
        })
    }

    pub fn receive_transfer_order(
        &self,
        input: ReceiveTransferOrderInput,
    ) -> Result<TransferOrderReceiveResult, String> {
        self.pool.execute_write_immediate(|db| {
            let row: Option<(String, String, String)> = db
                .query_row(
                    "SELECT transfer_number, destination_outlet_id, status
                     FROM transfer_orders WHERE id = ?1",
                    params![input.transfer_order_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((transfer_number, destination_outlet_id, status)) = row else {
                return Err(format!(
                    "HTTP 404 Transfer order not found: {}",
                    input.transfer_order_id
                ));
            };
            if status != "IN_TRANSIT" {
                return Err(format!(
                    "HTTP 409 Transfer order {} must be IN_TRANSIT (got {status})",
                    input.transfer_order_id
                ));
            }

            let items: Vec<(String, MilliUnit, MicroBaht)> = {
                let mut stmt = db
                    .prepare(
                        "SELECT variant_id, quantity_milli, transfer_unit_cost_micro_baht
                         FROM transfer_order_items WHERE transfer_order_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![input.transfer_order_id], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut list = Vec::new();
                for r in rows {
                    list.push(r.map_err(|e| e.to_string())?);
                }
                list
            };

            let mut received_items = Vec::with_capacity(items.len());
            for (variant_id, qty_milli, unit_cost_micro) in items {
                let dst_lvl: Option<(MilliUnit, MicroBaht)> = db
                    .query_row(
                        "SELECT in_stock_milli, average_cost_micro_baht
                         FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                        params![destination_outlet_id, variant_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let (stock_before, mac_before) = dst_lvl.unwrap_or((0, 0));
                let stock_after = stock_before
                    .checked_add(qty_milli)
                    .ok_or_else(|| "HTTP 400 Transfer receive stock overflow".to_string())?;
                let mac_after = compute_new_mac(stock_before, mac_before, qty_milli, unit_cost_micro)
                    .map_err(|e| e.to_string())?;

                db.execute(
                    "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                       in_stock_milli = excluded.in_stock_milli,
                       average_cost_micro_baht = excluded.average_cost_micro_baht,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                    params![
                        format!("INV-{destination_outlet_id}-{variant_id}"),
                        destination_outlet_id,
                        variant_id,
                        stock_after,
                        mac_after
                    ],
                )
                .map_err(|e| e.to_string())?;

                db.execute(
                    "INSERT INTO inventory_transactions (
                       id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                       stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                       reference_type, reference_id, performed_by
                     ) VALUES (?1, ?2, ?3, 'TRANSFER_IN', ?4, ?5, ?6, ?7, 'TRANSFER_ORDER', ?8, ?9)",
                    params![
                        new_prefixed_id("TX"),
                        destination_outlet_id,
                        variant_id,
                        qty_milli,
                        stock_before,
                        stock_after,
                        unit_cost_micro,
                        input.transfer_order_id,
                        input.received_by_user_id
                    ],
                )
                .map_err(|e| e.to_string())?;

                received_items.push(TransferReceivedItemDto {
                    variant_id,
                    quantity_milli: qty_milli,
                    transfer_unit_cost_micro_baht: unit_cost_micro,
                    destination_stock_after_milli: stock_after,
                    destination_mac_after_micro_baht: mac_after,
                });
            }

            db.execute(
                "UPDATE transfer_orders
                 SET status = 'COMPLETED', received_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?1",
                params![input.transfer_order_id],
            )
            .map_err(|e| e.to_string())?;

            Ok(TransferOrderReceiveResult {
                transfer_order_id: input.transfer_order_id,
                transfer_number,
                destination_outlet_id,
                status: "COMPLETED".to_string(),
                received_items,
            })
        })
    }

    pub fn execute_physical_inventory_count(
        &self,
        input: ExecuteInventoryCountInput,
    ) -> Result<InventoryCountResult, String> {
        if input.items.is_empty() {
            return Err("executePhysicalInventoryCount requires at least 1 item".to_string());
        }
        let mut seen_count_variants: HashSet<&str> = HashSet::new();
        for item in &input.items {
            assert_non_negative_i64(item.counted_stock_milli, "items[].countedStockMilli")
                .map_err(|e| format!("HTTP 400 {e}"))?;
            if !seen_count_variants.insert(item.variant_id.trim()) {
                return Err(format!(
                    "HTTP 400 Duplicate variantId in inventory count: {}",
                    item.variant_id
                ));
            }
        }

        self.pool.execute_write_immediate(|db| {
            let count_id = new_prefixed_id("CNT");
            db.execute(
                "INSERT INTO inventory_counts (
                   id, count_number, outlet_id, status, total_variance_satang, created_by
                 ) VALUES (?1, ?2, ?3, 'IN_PROGRESS', 0, ?4)",
                params![
                    count_id,
                    input.count_number,
                    input.outlet_id,
                    input.created_by_user_id
                ],
            )
            .map_err(|e| e.to_string())?;

            let mut total_variance_satang: Satang = 0;
            let mut lines = Vec::with_capacity(input.items.len());

            for item in &input.items {
                assert_non_negative_i64(item.counted_stock_milli, "items[].countedStockMilli")
                    .map_err(|e| e.to_string())?;

                let lvl: Option<(Option<MilliUnit>, MicroBaht)> = db
                    .query_row(
                        "SELECT il.in_stock_milli,
                                COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0)
                         FROM item_variants v
                         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                         WHERE v.id = ?2",
                        params![input.outlet_id, item.variant_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some((expected_opt, snapshot_mac)) = lvl else {
                    return Err(format!("HTTP 404 Variant not found: {}", item.variant_id));
                };
                let expected_stock_milli = expected_opt.unwrap_or(0);
                let variance_milli = item.counted_stock_milli - expected_stock_milli;
                let variance_cost_satang = round_div_to_i64(
                    (variance_milli as i128) * (snapshot_mac as i128),
                    10_000_000,
                )
                .map_err(|e| e.to_string())?;
                total_variance_satang += variance_cost_satang;

                db.execute(
                    "INSERT INTO inventory_count_items (
                       id, inventory_count_id, variant_id, expected_stock_milli,
                       counted_stock_milli, variance_milli, snapshot_unit_cost_micro_baht, variance_cost_satang
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                    params![
                        new_prefixed_id("CNTI"),
                        count_id,
                        item.variant_id,
                        expected_stock_milli,
                        item.counted_stock_milli,
                        variance_milli,
                        snapshot_mac,
                        variance_cost_satang
                    ],
                )
                .map_err(|e| e.to_string())?;

                if variance_milli != 0 {
                    db.execute(
                        "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                         VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                           in_stock_milli = excluded.in_stock_milli,
                           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                        params![
                            format!("INV-{}-{}", input.outlet_id, item.variant_id),
                            input.outlet_id,
                            item.variant_id,
                            item.counted_stock_milli,
                            snapshot_mac
                        ],
                    )
                    .map_err(|e| e.to_string())?;

                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'RE_COUNT', ?4, ?5, ?6, ?7, 'INVENTORY_COUNT', ?8, ?9)",
                        params![
                            new_prefixed_id("TX"),
                            input.outlet_id,
                            item.variant_id,
                            variance_milli,
                            expected_stock_milli,
                            item.counted_stock_milli,
                            snapshot_mac,
                            count_id,
                            input.created_by_user_id
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                lines.push(InventoryCountLineDto {
                    variant_id: item.variant_id.clone(),
                    expected_stock_milli,
                    counted_stock_milli: item.counted_stock_milli,
                    variance_milli,
                    snapshot_unit_cost_micro_baht: snapshot_mac,
                    variance_cost_satang,
                });
            }

            db.execute(
                "UPDATE inventory_counts
                 SET status = 'COMPLETED',
                     total_variance_satang = ?1,
                     completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?2",
                params![total_variance_satang, count_id],
            )
            .map_err(|e| e.to_string())?;

            Ok(InventoryCountResult {
                inventory_count_id: count_id,
                count_number: input.count_number,
                outlet_id: input.outlet_id,
                total_variance_satang,
                lines,
            })
        })
    }

    pub fn list_inventory_transactions(
        &self,
        outlet_id: &str,
        limit: usize,
        variant_id: Option<&str>,
    ) -> Result<Vec<InventoryLedgerEntryDto>, String> {
        let clamped = limit.clamp(1, 500) as i64;
        self.pool.execute_read(|db| {
            let mut out = Vec::new();
            if let Some(vid) = variant_id.filter(|s| !s.trim().is_empty()) {
                let mut stmt = db
                    .prepare(
                        "SELECT t.id, t.outlet_id, t.variant_id,
                                i.name, v.sku, i.unit_name,
                                t.transaction_type, t.quantity_change_milli,
                                t.stock_before_milli, t.stock_after_milli,
                                t.unit_cost_micro_baht, t.reference_type, t.reference_id,
                                COALESCE(u.display_name, t.performed_by, 'System'),
                                t.created_at
                         FROM inventory_transactions t
                         JOIN item_variants v ON v.id = t.variant_id
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN users u ON u.id = t.performed_by
                         WHERE t.outlet_id = ?1 AND t.variant_id = ?2
                         ORDER BY t.rowid DESC LIMIT ?3",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![outlet_id, vid, clamped], |r| {
                        Ok(InventoryLedgerEntryDto {
                            id: r.get(0)?,
                            outlet_id: r.get(1)?,
                            variant_id: r.get(2)?,
                            item_name: r.get(3)?,
                            sku: r.get(4)?,
                            unit_name: r.get(5)?,
                            transaction_type: r.get(6)?,
                            quantity_change_milli: r.get(7)?,
                            stock_before_milli: r.get(8)?,
                            stock_after_milli: r.get(9)?,
                            unit_cost_micro_baht: r.get(10)?,
                            reference_type: r.get(11)?,
                            reference_id: r.get(12)?,
                            performed_by_name: r.get(13)?,
                            created_at: r.get(14)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    out.push(r.map_err(|e| e.to_string())?);
                }
            } else {
                let mut stmt = db
                    .prepare(
                        "SELECT t.id, t.outlet_id, t.variant_id,
                                i.name, v.sku, i.unit_name,
                                t.transaction_type, t.quantity_change_milli,
                                t.stock_before_milli, t.stock_after_milli,
                                t.unit_cost_micro_baht, t.reference_type, t.reference_id,
                                COALESCE(u.display_name, t.performed_by, 'System'),
                                t.created_at
                         FROM inventory_transactions t
                         JOIN item_variants v ON v.id = t.variant_id
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN users u ON u.id = t.performed_by
                         WHERE t.outlet_id = ?1
                         ORDER BY t.rowid DESC LIMIT ?2",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![outlet_id, clamped], |r| {
                        Ok(InventoryLedgerEntryDto {
                            id: r.get(0)?,
                            outlet_id: r.get(1)?,
                            variant_id: r.get(2)?,
                            item_name: r.get(3)?,
                            sku: r.get(4)?,
                            unit_name: r.get(5)?,
                            transaction_type: r.get(6)?,
                            quantity_change_milli: r.get(7)?,
                            stock_before_milli: r.get(8)?,
                            stock_after_milli: r.get(9)?,
                            unit_cost_micro_baht: r.get(10)?,
                            reference_type: r.get(11)?,
                            reference_id: r.get(12)?,
                            performed_by_name: r.get(13)?,
                            created_at: r.get(14)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    out.push(r.map_err(|e| e.to_string())?);
                }
            }
            Ok(out)
        })
    }

    pub fn list_purchase_orders_history(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<PurchaseOrderHistoryDto>, String> {
        let clamped = limit.clamp(1, 300) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT po.id, po.po_number, po.outlet_id, po.supplier_id,
                            COALESCE(s.name, po.supplier_id), po.status, po.subtotal_satang,
                            po.total_landed_cost_satang, po.grand_total_satang,
                            (SELECT COUNT(*) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id),
                            po.received_at, po.created_at
                     FROM purchase_orders po
                     LEFT JOIN suppliers s ON s.id = po.supplier_id
                     WHERE po.outlet_id = ?1
                     ORDER BY po.created_at DESC, po.rowid DESC
                     LIMIT ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id, clamped], |r| {
                    Ok(PurchaseOrderHistoryDto {
                        id: r.get(0)?,
                        po_number: r.get(1)?,
                        outlet_id: r.get(2)?,
                        supplier_id: r.get(3)?,
                        supplier_name: r.get(4)?,
                        status: r.get(5)?,
                        subtotal_satang: r.get(6)?,
                        total_landed_cost_satang: r.get(7)?,
                        grand_total_satang: r.get(8)?,
                        line_count: r.get(9)?,
                        received_at: r.get(10)?,
                        created_at: r.get(11)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for r in rows {
                out.push(r.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn list_transfer_orders_history(
        &self,
        limit: usize,
    ) -> Result<Vec<TransferOrderHistoryDto>, String> {
        let clamped = limit.clamp(1, 300) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT tr.id, tr.transfer_number,
                            tr.source_outlet_id, COALESCE(os.name, tr.source_outlet_id),
                            tr.destination_outlet_id, COALESCE(od.name, tr.destination_outlet_id),
                            tr.status, tr.dispatched_at, tr.received_at, tr.created_at
                     FROM transfer_orders tr
                     LEFT JOIN outlets os ON os.id = tr.source_outlet_id
                     LEFT JOIN outlets od ON od.id = tr.destination_outlet_id
                     ORDER BY tr.created_at DESC, tr.rowid DESC
                     LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![clamped], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Option<String>>(7)?,
                        r.get::<_, Option<String>>(8)?,
                        r.get::<_, String>(9)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut item_stmt = db
                .prepare(
                    "SELECT toi.variant_id, i.name, i.unit_name, toi.quantity_milli, toi.transfer_unit_cost_micro_baht
                     FROM transfer_order_items toi
                     JOIN item_variants v ON v.id = toi.variant_id
                     JOIN items i ON i.id = v.item_id
                     WHERE toi.transfer_order_id = ?1",
                )
                .map_err(|e| e.to_string())?;

            let mut out = Vec::new();
            for r in rows {
                let (
                    id,
                    transfer_number,
                    source_outlet_id,
                    source_outlet_name,
                    destination_outlet_id,
                    destination_outlet_name,
                    status,
                    dispatched_at,
                    received_at,
                    created_at,
                ) = r.map_err(|e| e.to_string())?;
                let items_iter = item_stmt
                    .query_map(params![id], |ir| {
                        Ok(TransferOrderHistoryItemDto {
                            variant_id: ir.get(0)?,
                            item_name: ir.get(1)?,
                            unit_name: ir.get(2)?,
                            quantity_milli: ir.get(3)?,
                            transfer_unit_cost_micro_baht: ir.get(4)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                let mut items = Vec::new();
                for it in items_iter {
                    items.push(it.map_err(|e| e.to_string())?);
                }
                out.push(TransferOrderHistoryDto {
                    id,
                    transfer_number,
                    source_outlet_id,
                    source_outlet_name,
                    destination_outlet_id,
                    destination_outlet_name,
                    status,
                    dispatched_at,
                    received_at,
                    created_at,
                    items,
                });
            }
            Ok(out)
        })
    }
}
