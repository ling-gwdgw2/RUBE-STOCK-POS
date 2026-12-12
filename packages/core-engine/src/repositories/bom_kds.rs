//! Multi-Level BOM DAG, Production Batch Build & KDS Dispatch Repository (`bom_kds.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/bom-kds-domain.ts`.

use super::{enum_to_string, new_prefixed_id, parse_enum_str, CoreEngine};
use crate::domains::bom_dag::{
    compute_multilevel_bom_deductions, validate_bom_dag_acyclic, AppliedModifierInput,
    BomComponentEdge, VariantStockSnapshot,
};
use crate::domains::costing_mac::compute_new_mac;
use crate::domains::math_i128::round_div_to_i64;
use crate::repositories::types::{
    ConsumedComponentDto, KitchenOrderItemDto, KitchenOrderTicketDto, ProductionBuildResult,
};
use rube_shared_contracts::fixed_point::{
    assert_positive_i64, MicroBaht, MilliUnit, Satang, SCALE_MILLI,
};
use rube_shared_contracts::ipc_commands::{BomEdgeDto, ComponentRole};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteProductionBuildInput {
    pub outlet_id: Option<String>,
    pub composite_variant_id: String,
    #[serde(alias = "buildQtyMilli")]
    pub built_qty_milli: MilliUnit,
    pub performed_by_user_id: String,
    pub batch_reference: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveRecipeComponentDto {
    pub variant_id: String,
    pub transaction_type: String,
    pub quantity_change_milli: MilliUnit,
    pub unit_cost_micro_baht: MicroBaht,
    pub line_cogs_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveRecipePreviewResult {
    pub composite_variant_id: String,
    pub item_name: String,
    pub price_satang: Satang,
    pub total_cogs_micro_baht: MicroBaht,
    pub gross_margin_satang: Satang,
    pub deductions: Vec<LiveRecipeComponentDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgeKdsOrderInput {
    #[serde(default)]
    pub terminal_id: String,
    pub kitchen_order_id: String,
    pub new_status: String, // "PREPARING" | "READY" | "SERVED"
    pub acked_sequence_id: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AcknowledgeKdsOrderResult {
    pub kitchen_order_id: String,
    pub new_status: String,
    pub last_acked_kds_seq: i64,
}

impl CoreEngine {
    pub(crate) fn list_bom_edges_on_db(&self, db: &Connection) -> Result<Vec<BomComponentEdge>, String> {
        let mut stmt = db
            .prepare(
                "SELECT composite_variant_id, component_variant_id, component_role, quantity_milli, wastage_basis_points
                 FROM item_components
                 ORDER BY composite_variant_id, id",
            )
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let role_str: String = r.get(2)?;
                let component_role =
                    parse_enum_str(&role_str).unwrap_or(ComponentRole::Standard);
                Ok(BomComponentEdge {
                    composite_variant_id: r.get(0)?,
                    component_variant_id: r.get(1)?,
                    component_role,
                    quantity_milli: r.get(3)?,
                    wastage_basis_points: r.get(4)?,
                })
            })
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row.map_err(|e| e.to_string())?);
        }
        Ok(out)
    }

    pub fn upsert_bom_component_edge(&self, edge: BomEdgeDto) -> Result<(), String> {
        assert_positive_i64(edge.quantity_milli, "edge.quantityMilli")
            .map_err(|e| e.to_string())?;
        if edge.wastage_basis_points < 0 {
            return Err("edge.wastageBasisPoints must be >= 0".to_string());
        }
        if edge.composite_variant_id == edge.component_variant_id {
            return Err("HTTP 422 Cannot reference self in BOM recipe".to_string());
        }

        self.pool.execute_write_immediate(|db| {
            let existing = self.list_bom_edges_on_db(db)?;
            let mut next_edges: Vec<BomComponentEdge> = existing
                .into_iter()
                .filter(|e| {
                    !(e.composite_variant_id == edge.composite_variant_id
                        && e.component_variant_id == edge.component_variant_id)
                })
                .collect();
            next_edges.push(BomComponentEdge {
                composite_variant_id: edge.composite_variant_id.clone(),
                component_variant_id: edge.component_variant_id.clone(),
                component_role: edge.component_role,
                quantity_milli: edge.quantity_milli,
                wastage_basis_points: edge.wastage_basis_points,
            });

            if let Err(cycle_path) = validate_bom_dag_acyclic(&next_edges) {
                return Err(format!(
                    "HTTP 422 Circular BOM dependency rejected: {}",
                    cycle_path.join(" -> ")
                ));
            }

            let role_str = enum_to_string(&edge.component_role);
            db.execute(
                "INSERT INTO item_components (
                   id, composite_variant_id, component_variant_id, component_role, quantity_milli, wastage_basis_points
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                 ON CONFLICT(composite_variant_id, component_variant_id) DO UPDATE SET
                   component_role = excluded.component_role,
                   quantity_milli = excluded.quantity_milli,
                   wastage_basis_points = excluded.wastage_basis_points",
                params![
                    new_prefixed_id("BOM"),
                    edge.composite_variant_id,
                    edge.component_variant_id,
                    role_str,
                    edge.quantity_milli,
                    edge.wastage_basis_points
                ],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "UPDATE items
                 SET is_composite = 1
                 WHERE id = (SELECT item_id FROM item_variants WHERE id = ?1)",
                params![edge.composite_variant_id],
            )
            .map_err(|e| e.to_string())?;

            Ok(())
        })
    }

    pub fn delete_bom_component_edge(
        &self,
        composite_variant_id: &str,
        component_variant_id: &str,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            let parent_item_id: Option<String> = db
                .query_row(
                    "SELECT item_id FROM item_variants WHERE id = ?1",
                    params![composite_variant_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            db.execute(
                "DELETE FROM item_components WHERE composite_variant_id = ?1 AND component_variant_id = ?2",
                params![composite_variant_id, component_variant_id],
            )
            .map_err(|e| e.to_string())?;

            if let Some(item_id) = parent_item_id {
                let remaining_edges: i64 = db
                    .query_row(
                        "SELECT COUNT(*)
                         FROM item_components ic
                         JOIN item_variants v ON v.id = ic.composite_variant_id
                         WHERE v.item_id = ?1",
                        params![item_id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                if remaining_edges == 0 {
                    db.execute(
                        "UPDATE items SET is_composite = 0 WHERE id = ?1",
                        params![item_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            }
            Ok(())
        })
    }

    pub fn execute_production_build_batch(
        &self,
        input: ExecuteProductionBuildInput,
    ) -> Result<ProductionBuildResult, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        assert_positive_i64(input.built_qty_milli, "builtQtyMilli").map_err(|e| e.to_string())?;
        let batch_ref = input
            .batch_reference
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("BATCH"));

        self.pool.execute_write_immediate(|db| {
            let target_meta: Option<(String, bool)> = db
                .query_row(
                    "SELECT i.name, i.use_production
                     FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     WHERE v.id = ?1",
                    params![input.composite_variant_id],
                    |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? == 1)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((target_name, target_use_production)) = target_meta else {
                return Err(format!(
                    "HTTP 404 Pre-built composite variant not found: {}",
                    input.composite_variant_id
                ));
            };
            if !target_use_production {
                return Err(format!(
                    "HTTP 400 Variant '{}' ({}) is not configured as a pre-built production item (use_production = 1 required)",
                    input.composite_variant_id, target_name
                ));
            }

            let all_edges = self.list_bom_edges_on_db(db)?;
            let has_direct_edges = all_edges
                .iter()
                .any(|e| e.composite_variant_id == input.composite_variant_id);
            if !has_direct_edges {
                return Err(format!(
                    "HTTP 400 No BOM recipe edges defined for pre-built item '{}'",
                    input.composite_variant_id
                ));
            }

            let mut snap_map: HashMap<String, VariantStockSnapshot> = HashMap::new();
            let mut stock_info_map: HashMap<String, (String, MilliUnit, MicroBaht, bool)> =
                HashMap::new();
            {
                let mut stmt = db
                    .prepare(
                        "SELECT v.id, i.name, i.is_composite, i.use_production, COALESCE(i.track_stock, 1),
                                COALESCE(il.in_stock_milli, 0),
                                COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0)
                         FROM item_variants v
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![outlet_id], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)? == 1,
                            r.get::<_, i64>(3)? == 1,
                            r.get::<_, i64>(4)? == 1,
                            r.get::<_, MilliUnit>(5)?,
                            r.get::<_, MicroBaht>(6)?,
                        ))
                    })
                    .map_err(|e| e.to_string())?;
                for r in rows {
                    let (vid, name, is_comp, use_prod, track_stock, in_stock, mac) =
                        r.map_err(|e| e.to_string())?;
                    snap_map.insert(
                        vid.clone(),
                        VariantStockSnapshot {
                            variant_id: vid.clone(),
                            is_composite: is_comp,
                            use_production: use_prod,
                            average_cost_micro_baht: mac,
                        },
                    );
                    stock_info_map.insert(vid, (name, in_stock, mac, track_stock));
                }
            }

            // Expand recursively starting from target (setting use_production = false on root ONLY so
            // multi-level sub-recipes expand while stopping at any child sub-node with use_production = true).
            let root_for_build = VariantStockSnapshot {
                variant_id: input.composite_variant_id.clone(),
                is_composite: true,
                use_production: false,
                average_cost_micro_baht: snap_map
                    .get(&input.composite_variant_id)
                    .map(|s| s.average_cost_micro_baht)
                    .unwrap_or(0),
            };
            let deds = compute_multilevel_bom_deductions(
                &root_for_build,
                input.built_qty_milli,
                &[],
                &snap_map,
                &all_edges,
            )
            .map_err(|e| format!("HTTP 400 {e:?}"))?;

            // Consolidate required quantities and enforce negative-stock guard BEFORE any mutation
            let mut ordered_components: Vec<(String, MilliUnit, MicroBaht, bool)> = Vec::new();
            for d in deds {
                let consumed_qty_milli = -d.quantity_change_milli;
                if consumed_qty_milli <= 0 {
                    continue;
                }
                let Some((comp_name, stock_before, mac_micro, track_stock)) =
                    stock_info_map.get(&d.variant_id)
                else {
                    return Err(format!("HTTP 404 Component variant not found: {}", d.variant_id));
                };
                if *track_stock && *stock_before < consumed_qty_milli {
                    return Err(format!(
                        "HTTP 409 Insufficient stock for component '{}' ({}): needed {}, available {}",
                        comp_name, d.variant_id, consumed_qty_milli, stock_before
                    ));
                }
                ordered_components.push((d.variant_id, consumed_qty_milli, *mac_micro, *track_stock));
            }
            if ordered_components.is_empty() {
                return Err(format!(
                    "HTTP 400 Production build for '{}' resolved to zero component consumption",
                    input.composite_variant_id
                ));
            }

            let mut total_batch_cost_micro_times_milli: i128 = 0;
            let mut consumed_components = Vec::with_capacity(ordered_components.len());

            for (comp_id, consumed_qty_milli, mac_micro, track_stock) in ordered_components {
                if track_stock {
                    let stock_before = stock_info_map
                        .get(&comp_id)
                        .map(|(_, s, _, _)| *s)
                        .unwrap_or(0);
                    let stock_after = stock_before
                        .checked_sub(consumed_qty_milli)
                        .ok_or_else(|| "HTTP 400 Stock subtraction underflow".to_string())?;
                    if stock_after < 0 {
                        return Err(format!(
                            "HTTP 409 Insufficient stock for component '{comp_id}'"
                        ));
                    }

                    db.execute(
                        "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                         VALUES (?1, ?2, ?3, ?4, ?5)
                         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                           in_stock_milli = excluded.in_stock_milli,
                           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                        params![
                            format!("INV-{outlet_id}-{comp_id}"),
                            outlet_id,
                            comp_id,
                            stock_after,
                            mac_micro
                        ],
                    )
                    .map_err(|e| e.to_string())?;

                    db.execute(
                        "INSERT INTO inventory_transactions (
                           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                           reference_type, reference_id, performed_by
                         ) VALUES (?1, ?2, ?3, 'PRODUCTION_BUILD', ?4, ?5, ?6, ?7, 'PRODUCTION_BATCH', ?8, ?9)",
                        params![
                            new_prefixed_id("TX"),
                            outlet_id,
                            comp_id,
                            -consumed_qty_milli,
                            stock_before,
                            stock_after,
                            mac_micro,
                            batch_ref,
                            input.performed_by_user_id
                        ],
                    )
                    .map_err(|e| e.to_string())?;
                }

                let prod_cost = (consumed_qty_milli as i128)
                    .checked_mul(mac_micro as i128)
                    .ok_or_else(|| "HTTP 400 Production cost overflow".to_string())?;
                let component_cost_micro =
                    round_div_to_i64(prod_cost, SCALE_MILLI).map_err(|e| e.to_string())?;
                total_batch_cost_micro_times_milli = total_batch_cost_micro_times_milli
                    .checked_add(prod_cost)
                    .ok_or_else(|| "HTTP 400 Total batch cost overflow".to_string())?;

                consumed_components.push(ConsumedComponentDto {
                    component_variant_id: comp_id,
                    consumed_qty_milli,
                    component_cost_micro_baht: component_cost_micro,
                });
            }

            let batch_unit_cost_micro_baht = round_div_to_i64(
                total_batch_cost_micro_times_milli,
                input.built_qty_milli as i128,
            )
            .map_err(|e| e.to_string())?;

            let comp_lvl: Option<(i64, i64)> = db
                .query_row(
                    "SELECT in_stock_milli, average_cost_micro_baht
                     FROM inventory_levels WHERE outlet_id = ?1 AND variant_id = ?2",
                    params![outlet_id, input.composite_variant_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (comp_before, comp_mac_before) = comp_lvl.unwrap_or((0, 0));
            let new_composite_stock_milli = comp_before
                .checked_add(input.built_qty_milli)
                .ok_or_else(|| "HTTP 400 Composite stock overflow".to_string())?;
            let new_composite_mac_micro_baht = compute_new_mac(
                comp_before,
                comp_mac_before,
                input.built_qty_milli,
                batch_unit_cost_micro_baht,
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                   in_stock_milli = excluded.in_stock_milli,
                   average_cost_micro_baht = excluded.average_cost_micro_baht,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                params![
                    format!("INV-{outlet_id}-{}", input.composite_variant_id),
                    outlet_id,
                    input.composite_variant_id,
                    new_composite_stock_milli,
                    new_composite_mac_micro_baht
                ],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO inventory_transactions (
                   id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                   stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                   reference_type, reference_id, performed_by
                 ) VALUES (?1, ?2, ?3, 'PRODUCTION_BUILD', ?4, ?5, ?6, ?7, 'PRODUCTION_BATCH', ?8, ?9)",
                params![
                    new_prefixed_id("TX"),
                    outlet_id,
                    input.composite_variant_id,
                    input.built_qty_milli,
                    comp_before,
                    new_composite_stock_milli,
                    batch_unit_cost_micro_baht,
                    batch_ref,
                    input.performed_by_user_id
                ],
            )
            .map_err(|e| e.to_string())?;

            Ok(ProductionBuildResult {
                composite_variant_id: input.composite_variant_id,
                built_qty_milli: input.built_qty_milli,
                batch_unit_cost_micro_baht,
                new_composite_stock_milli,
                new_composite_mac_micro_baht,
                consumed_components,
            })
        })
    }

    pub fn list_bom_edges(&self) -> Result<Vec<BomEdgeDto>, String> {
        self.pool.execute_read(|db| {
            let edges = self.list_bom_edges_on_db(db)?;
            Ok(edges
                .into_iter()
                .map(|e| BomEdgeDto {
                    composite_variant_id: e.composite_variant_id,
                    component_variant_id: e.component_variant_id,
                    component_role: e.component_role,
                    quantity_milli: e.quantity_milli,
                    wastage_basis_points: e.wastage_basis_points,
                })
                .collect())
        })
    }

    pub fn compute_live_recipe_preview(
        &self,
        outlet_id: &str,
        composite_variant_id: &str,
        qty_milli: MilliUnit,
        selected_modifier_ids: &[String],
    ) -> Result<LiveRecipePreviewResult, String> {
        assert_positive_i64(qty_milli, "qtyMilli").map_err(|e| e.to_string())?;
        // Read catalog, BOM edges, and modifiers inside a single consistent WAL read snapshot.
        let (catalog_items, edges, mods) = self.pool.execute_read(|db| {
            let catalog_items = self.list_inventory_catalog_on_db(db, outlet_id)?;
            let edges = self.list_bom_edges_on_db(db)?;
            let mods = self.list_modifiers_on_db(db)?;
            Ok((catalog_items, edges, mods))
        })?;

        let root_item = catalog_items
            .iter()
            .find(|v| v.id == composite_variant_id)
            .cloned()
            .ok_or_else(|| format!("Variant not found: {composite_variant_id}"))?;

        let snap_map: HashMap<String, VariantStockSnapshot> = catalog_items
            .iter()
            .map(|v| {
                (
                    v.id.clone(),
                    VariantStockSnapshot {
                        variant_id: v.id.clone(),
                        is_composite: v.is_composite,
                        use_production: v.use_production,
                        average_cost_micro_baht: v.average_cost_micro_baht,
                    },
                )
            })
            .collect();
        let root_snap = snap_map
            .get(composite_variant_id)
            .ok_or_else(|| format!("Variant snapshot missing: {composite_variant_id}"))?;

        let applied: Vec<AppliedModifierInput> = mods
            .into_iter()
            .filter(|m| selected_modifier_ids.iter().any(|id| id == &m.id))
            .map(|m| AppliedModifierInput {
                modifier_mode: m.modifier_mode,
                component_variant_id: m.component_variant_id,
                quantity_delta_milli: m.quantity_delta_milli,
                target_component_role: m.target_component_role,
                scale_basis_points: m.scale_basis_points,
            })
            .collect();

        let raw_deductions =
            compute_multilevel_bom_deductions(root_snap, qty_milli, &applied, &snap_map, &edges)
                .map_err(|e| e.to_string())?;
        let total_cogs_micro_baht: MicroBaht =
            raw_deductions.iter().map(|d| d.line_cogs_micro_baht).sum();
        let cogs_satang = round_div_to_i64(total_cogs_micro_baht as i128, 10_000)
            .map_err(|e| e.to_string())?;
        let deductions: Vec<LiveRecipeComponentDto> = raw_deductions
            .into_iter()
            .map(|d| {
                let qty_abs = d.quantity_change_milli.unsigned_abs() as i128;
                let unit_cost = if qty_abs > 0 {
                    round_div_to_i64((d.line_cogs_micro_baht as i128) * SCALE_MILLI, qty_abs)
                        .unwrap_or(0)
                } else {
                    0
                };
                LiveRecipeComponentDto {
                    variant_id: d.variant_id,
                    transaction_type: d.transaction_type.to_string(),
                    quantity_change_milli: d.quantity_change_milli,
                    unit_cost_micro_baht: unit_cost,
                    line_cogs_micro_baht: d.line_cogs_micro_baht,
                }
            })
            .collect();

        Ok(LiveRecipePreviewResult {
            composite_variant_id: composite_variant_id.to_string(),
            item_name: root_item.item_name,
            price_satang: root_item.price_satang,
            total_cogs_micro_baht,
            gross_margin_satang: root_item.price_satang - cogs_satang,
            deductions,
        })
    }

    pub fn get_missed_kitchen_orders(
        &self,
        outlet_id: &str,
        station: &str,
        last_acked_kds_seq: i64,
    ) -> Result<Vec<KitchenOrderTicketDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT sequence_id, id, sales_order_id, outlet_id, station, queue_number, status, created_at
                     FROM kitchen_orders
                     WHERE outlet_id = ?1 AND station = ?2 AND sequence_id > ?3 AND status != 'CANCELLED'
                     ORDER BY sequence_id ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id, station, last_acked_kds_seq], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut item_stmt = db
                .prepare(
                    "SELECT id, item_summary_text, modifiers_summary_text, quantity_milli, status
                     FROM kitchen_order_items
                     WHERE kitchen_order_id = ?1
                     ORDER BY id ASC",
                )
                .map_err(|e| e.to_string())?;

            let mut out = Vec::new();
            for row in rows {
                let (
                    sequence_id,
                    kitchen_order_id,
                    sales_order_id,
                    out_id,
                    st,
                    queue_number,
                    status,
                    created_at,
                ) = row.map_err(|e| e.to_string())?;
                let items_iter = item_stmt
                    .query_map(params![kitchen_order_id], |ir| {
                        Ok(KitchenOrderItemDto {
                            id: ir.get(0)?,
                            item_summary_text: ir.get(1)?,
                            modifiers_summary_text: ir.get(2)?,
                            quantity_milli: ir.get(3)?,
                            status: ir.get(4)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                let mut items = Vec::new();
                for it in items_iter {
                    items.push(it.map_err(|e| e.to_string())?);
                }
                out.push(KitchenOrderTicketDto {
                    sequence_id,
                    kitchen_order_id,
                    sales_order_id,
                    outlet_id: out_id,
                    station: st,
                    queue_number,
                    status,
                    created_at,
                    items,
                });
            }
            Ok(out)
        })
    }

    pub fn acknowledge_and_advance_kds_order(
        &self,
        input: AcknowledgeKdsOrderInput,
    ) -> Result<AcknowledgeKdsOrderResult, String> {
        let next_status = input.new_status.trim().to_ascii_uppercase();
        if !matches!(next_status.as_str(), "PREPARING" | "READY" | "SERVED") {
            return Err(format!("HTTP 400 Invalid KDS target status: {next_status}"));
        }

        self.pool.execute_write_immediate(|db| {
            let cur_opt: Option<String> = db
                .query_row(
                    "SELECT status FROM kitchen_orders WHERE id = ?1",
                    params![input.kitchen_order_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some(cur_status) = cur_opt else {
                return Err("HTTP 404 Kitchen order not found".to_string());
            };
            if cur_status == "CANCELLED" {
                return Err("HTTP 409 ใบสั่งจัดเตรียมนี้ถูกยกเลิกบิลแล้ว".to_string());
            }

            let rank = |s: &str| -> i32 {
                match s {
                    "QUEUED" => 0,
                    "PREPARING" => 1,
                    "READY" => 2,
                    "SERVED" => 3,
                    _ => -1,
                }
            };
            let cur_rank = rank(&cur_status);
            let next_rank = rank(&next_status);
            let final_status = if next_rank > cur_rank {
                db.execute(
                    "UPDATE kitchen_orders
                     SET status = ?1,
                         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                         completed_at = CASE WHEN ?1 = 'SERVED' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE completed_at END
                     WHERE id = ?2",
                    params![next_status, input.kitchen_order_id],
                )
                .map_err(|e| e.to_string())?;

                if next_status == "READY" || next_status == "SERVED" {
                    db.execute(
                        "UPDATE kitchen_order_items SET status = 'DONE' WHERE kitchen_order_id = ?1",
                        params![input.kitchen_order_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
                next_status
            } else {
                cur_status
            };

            db.execute(
                "UPDATE pos_terminals
                 SET last_acked_kds_seq = MAX(last_acked_kds_seq, ?1),
                     last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?2",
                params![input.acked_sequence_id, input.terminal_id],
            )
            .map_err(|e| e.to_string())?;

            let acked: i64 = db
                .query_row(
                    "SELECT last_acked_kds_seq FROM pos_terminals WHERE id = ?1",
                    params![input.terminal_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?
                .unwrap_or(input.acked_sequence_id);

            Ok(AcknowledgeKdsOrderResult {
                kitchen_order_id: input.kitchen_order_id,
                new_status: final_status,
                last_acked_kds_seq: acked,
            })
        })
    }

    pub fn list_kitchen_orders_all_stations(
        &self,
        outlet_id: &str,
        include_served: bool,
    ) -> Result<Vec<KitchenOrderTicketDto>, String> {
        self.pool.execute_read(|db| {
            let sql = if include_served {
                "SELECT sequence_id, id, sales_order_id, outlet_id, station, queue_number, status, created_at
                 FROM kitchen_orders
                 WHERE outlet_id = ?1 AND status != 'CANCELLED'
                 ORDER BY sequence_id DESC LIMIT 60"
            } else {
                "SELECT sequence_id, id, sales_order_id, outlet_id, station, queue_number, status, created_at
                 FROM kitchen_orders
                 WHERE outlet_id = ?1 AND status NOT IN ('SERVED', 'CANCELLED')
                 ORDER BY sequence_id ASC"
            };
            let mut stmt = db.prepare(sql).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut item_stmt = db
                .prepare(
                    "SELECT id, item_summary_text, modifiers_summary_text, quantity_milli, status
                     FROM kitchen_order_items WHERE kitchen_order_id = ?1 ORDER BY id ASC",
                )
                .map_err(|e| e.to_string())?;

            let mut out = Vec::new();
            for row in rows {
                let (
                    sequence_id,
                    kitchen_order_id,
                    sales_order_id,
                    out_id,
                    st,
                    queue_number,
                    status,
                    created_at,
                ) = row.map_err(|e| e.to_string())?;
                let items_iter = item_stmt
                    .query_map(params![kitchen_order_id], |ir| {
                        Ok(KitchenOrderItemDto {
                            id: ir.get(0)?,
                            item_summary_text: ir.get(1)?,
                            modifiers_summary_text: ir.get(2)?,
                            quantity_milli: ir.get(3)?,
                            status: ir.get(4)?,
                        })
                    })
                    .map_err(|e| e.to_string())?;
                let mut items = Vec::new();
                for it in items_iter {
                    items.push(it.map_err(|e| e.to_string())?);
                }
                out.push(KitchenOrderTicketDto {
                    sequence_id,
                    kitchen_order_id,
                    sales_order_id,
                    outlet_id: out_id,
                    station: st,
                    queue_number,
                    status,
                    created_at,
                    items,
                });
            }
            Ok(out)
        })
    }
}
