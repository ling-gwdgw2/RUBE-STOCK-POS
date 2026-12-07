//! Construction Catalog Specs, Multi-UOM Packs, 3-Tier Pricing, Bulk Price Updates,
//! Customers, Multi-Site Projects, Material Estimator & Pickup Summary
//! (`construction_catalog_customer.rs`).
//!
//! Mirrors `packages/core-engine/src/runtime/domains/construction-catalog-customer-domain.ts`.

use super::{
    add_days_to_ymd, bool_to_sqlite, enum_to_string, new_prefixed_id, parse_enum_str,
    store_local_date_ymd, CoreEngine,
};
use crate::domains::math_i128::round_div_to_i64;
use rube_shared_contracts::construction::{
    convert_sold_pack_to_base_milli, estimate_packs_for_area, is_below_floor_price,
    BulkPriceUpdateInput, BulkPriceUpdateLineDto, BulkPriceUpdateMode, BulkPriceUpdateResultDto,
    CustomerArSummaryDto, CustomerDto, CustomerPriceTier, CustomerProjectDto, FloorPriceCheckResult,
    MaterialEstimatorResultDto, VariantConstructionSpecDto, VariantPendingCustomerPickupDto,
    VariantPriceTierDto, VariantUomPackDto, YardStationCode,
};
use rube_shared_contracts::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, BasisPoints, MicroBaht, MilliUnit, Satang,
    SCALE_BASIS_POINTS, SCALE_MILLI,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertVariantUomPackInput {
    pub id: Option<String>,
    pub variant_id: String,
    pub uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub barcode: Option<String>,
    pub retail_price_satang: Satang,
    pub contractor_price_satang: Option<Satang>,
    pub wholesale_price_satang: Option<Satang>,
    pub can_sell: Option<bool>,
    pub can_purchase: Option<bool>,
    pub is_default_sell: Option<bool>,
    pub is_default_purchase: Option<bool>,
    pub sort_order: Option<i64>,
    pub active: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertVariantPriceTierInput {
    pub id: Option<String>,
    pub variant_id: String,
    pub uom_pack_id: Option<String>,
    pub price_tier: CustomerPriceTier,
    pub min_qty_milli: MilliUnit,
    pub unit_price_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCustomerInput {
    pub id: Option<String>,
    pub customer_code: Option<String>,
    pub name: String,
    pub contact_person: Option<String>,
    pub phone: Option<String>,
    pub tax_id: Option<String>,
    pub branch_code: Option<String>,
    pub billing_address: Option<String>,
    pub default_site_address: Option<String>,
    pub price_tier: Option<CustomerPriceTier>,
    pub credit_enabled: Option<bool>,
    pub credit_limit_satang: Option<Satang>,
    pub payment_term_days: Option<i64>,
    pub notes: Option<String>,
    pub active: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCustomerProjectInput {
    pub id: Option<String>,
    pub customer_id: String,
    pub project_code: Option<String>,
    pub project_name: String,
    pub site_address: Option<String>,
    pub site_contact_name: Option<String>,
    pub site_contact_phone: Option<String>,
    pub project_budget_satang: Option<Satang>,
    pub active: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SerialLotTintHistoryDto {
    pub sales_order_id: String,
    pub receipt_number: String,
    pub abb_tax_invoice_no: Option<String>,
    pub created_at: String,
    pub customer_name: String,
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub sold_uom_name: String,
    pub sold_qty_milli: MilliUnit,
    pub serial_or_lot_tag: String,
    pub warranty_until_iso: Option<String>,
    pub tint_formula_code: String,
    pub cut_instructions: String,
}

#[derive(Debug, Clone)]
pub struct ResolvedConstructionLine {
    pub uom_pack: Option<VariantUomPackDto>,
    pub sold_uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub base_qty_milli: MilliUnit,
    pub authoritative_sold_unit_price_satang: Satang,
    pub spec: Option<VariantConstructionSpecDto>,
    pub mac_micro_baht: MicroBaht,
    #[allow(dead_code)]
    pub floor_check: FloorPriceCheckResult,
}

fn apply_bulk_delta_satang(
    current_satang: Satang,
    mode: BulkPriceUpdateMode,
    delta_value: i64,
    round_to_nearest_satang: i64,
) -> Satang {
    let mut next: Satang = match mode {
        BulkPriceUpdateMode::DeltaSatang => (current_satang + delta_value).max(0),
        BulkPriceUpdateMode::PercentBps => round_div_to_i64(
            (current_satang as i128) * (SCALE_BASIS_POINTS + (delta_value as i128)),
            SCALE_BASIS_POINTS,
        )
        .unwrap_or(0)
        .max(0),
    };
    if round_to_nearest_satang > 1 && next > 0 {
        let step = round_to_nearest_satang as i128;
        let q = round_div_to_i64(next as i128, step).unwrap_or(0);
        next = (q * round_to_nearest_satang).max(0);
    }
    next
}

impl CoreEngine {
    pub(crate) fn get_variant_construction_spec_on_db(
        &self,
        db: &Connection,
        variant_id: &str,
    ) -> Result<Option<VariantConstructionSpecDto>, String> {
        let row = db
            .query_row(
                "SELECT variant_id, brand, spec_summary, dimension_text, yard_station, bin_location,
                        weight_grams_per_base_unit, coverage_milli_per_unit, allow_cut_to_length,
                        cutting_fee_per_cut_satang, require_serial_or_lot, default_warranty_days,
                        min_margin_bps, block_below_cost, updated_at
                 FROM variant_construction_specs WHERE variant_id = ?1",
                params![variant_id],
                |r| {
                    let station_str: String = r.get(4)?;
                    let yard_station =
                        parse_enum_str(&station_str).unwrap_or(YardStationCode::None);
                    Ok(VariantConstructionSpecDto {
                        variant_id: r.get(0)?,
                        brand: r.get::<_, Option<String>>(1)?.unwrap_or_default(),
                        spec_summary: r.get::<_, Option<String>>(2)?.unwrap_or_default(),
                        dimension_text: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        yard_station,
                        bin_location: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                        weight_grams_per_base_unit: r.get(6)?,
                        coverage_milli_per_unit: r.get(7)?,
                        allow_cut_to_length: r.get::<_, i64>(8)? == 1,
                        cutting_fee_per_cut_satang: r.get(9)?,
                        require_serial_or_lot: r.get::<_, i64>(10)? == 1,
                        default_warranty_days: r.get(11)?,
                        min_margin_bps: r.get(12)?,
                        block_below_cost: r.get::<_, i64>(13)? == 1,
                        updated_at: r.get(14)?,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(row)
    }

    pub fn list_variant_construction_specs(
        &self,
    ) -> Result<Vec<VariantConstructionSpecDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare("SELECT variant_id FROM variant_construction_specs ORDER BY variant_id ASC")
                .map_err(|e| e.to_string())?;
            let ids: Vec<String> = stmt
                .query_map([], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .collect();
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                if let Some(s) = self.get_variant_construction_spec_on_db(db, &id)? {
                    out.push(s);
                }
            }
            Ok(out)
        })
    }

    pub fn upsert_variant_construction_spec(
        &self,
        input: VariantConstructionSpecDto,
    ) -> Result<VariantConstructionSpecDto, String> {
        let vid = input.variant_id.trim().to_string();
        if vid.is_empty() {
            return Err("HTTP 400 variantId is required".to_string());
        }
        assert_non_negative_i64(input.weight_grams_per_base_unit, "weightGramsPerBaseUnit")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.coverage_milli_per_unit, "coverageMilliPerUnit")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.cutting_fee_per_cut_satang, "cuttingFeePerCutSatang")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.default_warranty_days, "defaultWarrantyDays")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.min_margin_bps, "minMarginBps")
            .map_err(|e| e.to_string())?;

        self.pool.execute_write_immediate(|db| {
            let exists: Option<String> = db
                .query_row("SELECT id FROM item_variants WHERE id = ?1", params![vid], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if exists.is_none() {
                return Err(format!("HTTP 404 Variant not found: {vid}"));
            }
            db.execute(
                "INSERT INTO variant_construction_specs (
                   variant_id, brand, spec_summary, dimension_text, yard_station, bin_location,
                   weight_grams_per_base_unit, coverage_milli_per_unit, allow_cut_to_length,
                   cutting_fee_per_cut_satang, require_serial_or_lot, default_warranty_days,
                   min_margin_bps, block_below_cost, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT(variant_id) DO UPDATE SET
                   brand = excluded.brand,
                   spec_summary = excluded.spec_summary,
                   dimension_text = excluded.dimension_text,
                   yard_station = excluded.yard_station,
                   bin_location = excluded.bin_location,
                   weight_grams_per_base_unit = excluded.weight_grams_per_base_unit,
                   coverage_milli_per_unit = excluded.coverage_milli_per_unit,
                   allow_cut_to_length = excluded.allow_cut_to_length,
                   cutting_fee_per_cut_satang = excluded.cutting_fee_per_cut_satang,
                   require_serial_or_lot = excluded.require_serial_or_lot,
                   default_warranty_days = excluded.default_warranty_days,
                   min_margin_bps = excluded.min_margin_bps,
                   block_below_cost = excluded.block_below_cost,
                   updated_at = excluded.updated_at",
                params![
                    vid,
                    input.brand.trim(),
                    input.spec_summary.trim(),
                    input.dimension_text.trim(),
                    enum_to_string(&input.yard_station),
                    input.bin_location.trim(),
                    input.weight_grams_per_base_unit,
                    input.coverage_milli_per_unit,
                    bool_to_sqlite(input.allow_cut_to_length),
                    input.cutting_fee_per_cut_satang,
                    bool_to_sqlite(input.require_serial_or_lot),
                    input.default_warranty_days,
                    input.min_margin_bps,
                    bool_to_sqlite(input.block_below_cost)
                ],
            )
            .map_err(|e| e.to_string())?;

            self.get_variant_construction_spec_on_db(db, &vid)?
                .ok_or_else(|| format!("Failed to reload construction spec for {vid}"))
        })
    }

    pub(crate) fn get_uom_pack_by_id_on_db(
        &self,
        db: &Connection,
        pack_id: &str,
    ) -> Result<Option<VariantUomPackDto>, String> {
        db.query_row(
            "SELECT id, variant_id, uom_name, conversion_factor_milli, barcode,
                    retail_price_satang, contractor_price_satang, wholesale_price_satang,
                    can_sell, can_purchase, is_default_sell, is_default_purchase, sort_order, active
             FROM variant_uom_packs WHERE id = ?1",
            params![pack_id],
            |r| {
                Ok(VariantUomPackDto {
                    id: r.get(0)?,
                    variant_id: r.get(1)?,
                    uom_name: r.get(2)?,
                    conversion_factor_milli: r.get(3)?,
                    barcode: r.get(4)?,
                    retail_price_satang: r.get(5)?,
                    contractor_price_satang: r.get(6)?,
                    wholesale_price_satang: r.get(7)?,
                    can_sell: r.get::<_, i64>(8)? == 1,
                    can_purchase: r.get::<_, i64>(9)? == 1,
                    is_default_sell: r.get::<_, i64>(10)? == 1,
                    is_default_purchase: r.get::<_, i64>(11)? == 1,
                    sort_order: r.get(12)?,
                    active: r.get::<_, i64>(13)? == 1,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_variant_uom_packs(
        &self,
        variant_id: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<VariantUomPackDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, variant_id, uom_name, conversion_factor_milli, barcode,
                            retail_price_satang, contractor_price_satang, wholesale_price_satang,
                            can_sell, can_purchase, is_default_sell, is_default_purchase, sort_order, active
                     FROM variant_uom_packs
                     WHERE (?1 IS NULL OR variant_id = ?1)
                       AND (?2 = 1 OR active = 1)
                     ORDER BY variant_id ASC, sort_order ASC, conversion_factor_milli ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![variant_id, bool_to_sqlite(include_inactive)], |r| {
                    Ok(VariantUomPackDto {
                        id: r.get(0)?,
                        variant_id: r.get(1)?,
                        uom_name: r.get(2)?,
                        conversion_factor_milli: r.get(3)?,
                        barcode: r.get(4)?,
                        retail_price_satang: r.get(5)?,
                        contractor_price_satang: r.get(6)?,
                        wholesale_price_satang: r.get(7)?,
                        can_sell: r.get::<_, i64>(8)? == 1,
                        can_purchase: r.get::<_, i64>(9)? == 1,
                        is_default_sell: r.get::<_, i64>(10)? == 1,
                        is_default_purchase: r.get::<_, i64>(11)? == 1,
                        sort_order: r.get(12)?,
                        active: r.get::<_, i64>(13)? == 1,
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

    pub fn find_uom_pack_by_barcode(
        &self,
        barcode: &str,
    ) -> Result<Option<VariantUomPackDto>, String> {
        let clean = barcode.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        self.pool.execute_read(|db| {
            db.query_row(
                "SELECT id, variant_id, uom_name, conversion_factor_milli, barcode,
                        retail_price_satang, contractor_price_satang, wholesale_price_satang,
                        can_sell, can_purchase, is_default_sell, is_default_purchase, sort_order, active
                 FROM variant_uom_packs
                 WHERE UPPER(TRIM(barcode)) = UPPER(?1) AND active = 1
                 LIMIT 1",
                params![clean],
                |r| {
                    Ok(VariantUomPackDto {
                        id: r.get(0)?,
                        variant_id: r.get(1)?,
                        uom_name: r.get(2)?,
                        conversion_factor_milli: r.get(3)?,
                        barcode: r.get(4)?,
                        retail_price_satang: r.get(5)?,
                        contractor_price_satang: r.get(6)?,
                        wholesale_price_satang: r.get(7)?,
                        can_sell: r.get::<_, i64>(8)? == 1,
                        can_purchase: r.get::<_, i64>(9)? == 1,
                        is_default_sell: r.get::<_, i64>(10)? == 1,
                        is_default_purchase: r.get::<_, i64>(11)? == 1,
                        sort_order: r.get(12)?,
                        active: r.get::<_, i64>(13)? == 1,
                    })
                },
            )
            .optional()
            .map_err(|e| e.to_string())
        })
    }

    pub fn upsert_variant_uom_pack(
        &self,
        input: UpsertVariantUomPackInput,
    ) -> Result<VariantUomPackDto, String> {
        let vid = input.variant_id.trim().to_string();
        let uom_name = input.uom_name.trim().to_string();
        if vid.is_empty() || uom_name.is_empty() {
            return Err("HTTP 400 variantId and uomName are required".to_string());
        }
        assert_positive_i64(input.conversion_factor_milli, "conversionFactorMilli")
            .map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.retail_price_satang, "retailPriceSatang")
            .map_err(|e| e.to_string())?;
        if let Some(c) = input.contractor_price_satang {
            assert_non_negative_i64(c, "contractorPriceSatang").map_err(|e| e.to_string())?;
        }
        if let Some(w) = input.wholesale_price_satang {
            assert_non_negative_i64(w, "wholesalePriceSatang").map_err(|e| e.to_string())?;
        }
        let barcode = input
            .barcode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        self.pool.execute_write_immediate(|db| {
            let v_exists: Option<String> = db
                .query_row("SELECT id FROM item_variants WHERE id = ?1", params![vid], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if v_exists.is_none() {
                return Err(format!("HTTP 404 Variant not found: {vid}"));
            }
            let pack_id = input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| new_prefixed_id("UOM"));

            if input.id.is_some() {
                let existing_owner: Option<String> = db
                    .query_row(
                        "SELECT variant_id FROM variant_uom_packs WHERE id = ?1",
                        params![pack_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(owner) = existing_owner {
                    if owner != vid {
                        return Err(format!(
                            "HTTP 403 Forbidden: UOM pack {pack_id} belongs to variant {owner}"
                        ));
                    }
                }
            }

            let dup_name: Option<String> = db
                .query_row(
                    "SELECT id FROM variant_uom_packs WHERE variant_id = ?1 AND uom_name = ?2 AND id != ?3 LIMIT 1",
                    params![vid, uom_name, pack_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if dup_name.is_some() {
                return Err(format!(
                    "HTTP 409 UOM pack name '{uom_name}' already exists for variant {vid}"
                ));
            }

            if let Some(ref bc) = barcode {
                let dup_var: Option<String> = db
                    .query_row(
                        "SELECT id FROM item_variants WHERE barcode = ?1 LIMIT 1",
                        params![bc],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(dvid) = dup_var {
                    return Err(format!(
                        "HTTP 409 Barcode '{bc}' is already assigned to variant {dvid}"
                    ));
                }
                let dup_pack: Option<String> = db
                    .query_row(
                        "SELECT id FROM variant_uom_packs WHERE barcode = ?1 AND id != ?2 LIMIT 1",
                        params![bc, pack_id],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some(dpid) = dup_pack {
                    return Err(format!(
                        "HTTP 409 Barcode '{bc}' is already assigned to UOM pack {dpid}"
                    ));
                }
            }

            if input.is_default_sell == Some(true) {
                db.execute(
                    "UPDATE variant_uom_packs SET is_default_sell = 0 WHERE variant_id = ?1",
                    params![vid],
                )
                .map_err(|e| e.to_string())?;
            }
            if input.is_default_purchase == Some(true) {
                db.execute(
                    "UPDATE variant_uom_packs SET is_default_purchase = 0 WHERE variant_id = ?1",
                    params![vid],
                )
                .map_err(|e| e.to_string())?;
            }

            db.execute(
                "INSERT INTO variant_uom_packs (
                   id, variant_id, uom_name, conversion_factor_milli, barcode,
                   retail_price_satang, contractor_price_satang, wholesale_price_satang,
                   can_sell, can_purchase, is_default_sell, is_default_purchase, sort_order, active
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14)
                 ON CONFLICT(id) DO UPDATE SET
                   uom_name = excluded.uom_name,
                   conversion_factor_milli = excluded.conversion_factor_milli,
                   barcode = excluded.barcode,
                   retail_price_satang = excluded.retail_price_satang,
                   contractor_price_satang = excluded.contractor_price_satang,
                   wholesale_price_satang = excluded.wholesale_price_satang,
                   can_sell = excluded.can_sell,
                   can_purchase = excluded.can_purchase,
                   is_default_sell = excluded.is_default_sell,
                   is_default_purchase = excluded.is_default_purchase,
                   sort_order = excluded.sort_order,
                   active = excluded.active",
                params![
                    pack_id,
                    vid,
                    uom_name,
                    input.conversion_factor_milli,
                    barcode,
                    input.retail_price_satang,
                    input.contractor_price_satang,
                    input.wholesale_price_satang,
                    bool_to_sqlite(input.can_sell != Some(false)),
                    bool_to_sqlite(input.can_purchase != Some(false)),
                    bool_to_sqlite(input.is_default_sell == Some(true)),
                    bool_to_sqlite(input.is_default_purchase == Some(true)),
                    input.sort_order.unwrap_or(0),
                    bool_to_sqlite(input.active != Some(false))
                ],
            )
            .map_err(|e| e.to_string())?;

            self.get_uom_pack_by_id_on_db(db, &pack_id)?
                .ok_or_else(|| format!("Failed to reload UOM pack {pack_id}"))
        })
    }

    pub fn delete_variant_uom_pack(&self, pack_id: &str) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "UPDATE variant_uom_packs SET active = 0 WHERE id = ?1",
                params![pack_id.trim()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn list_variant_price_tiers(
        &self,
        variant_id: Option<&str>,
    ) -> Result<Vec<VariantPriceTierDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, variant_id, uom_pack_id, price_tier, min_qty_milli, unit_price_satang, active
                     FROM variant_price_tiers
                     WHERE (?1 IS NULL OR variant_id = ?1) AND active = 1
                     ORDER BY variant_id ASC, price_tier ASC, min_qty_milli ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![variant_id], |r| {
                    let tier_str: String = r.get(3)?;
                    Ok(VariantPriceTierDto {
                        id: r.get(0)?,
                        variant_id: r.get(1)?,
                        uom_pack_id: r.get(2)?,
                        price_tier: parse_enum_str(&tier_str).unwrap_or(CustomerPriceTier::Retail),
                        min_qty_milli: r.get(4)?,
                        unit_price_satang: r.get(5)?,
                        active: r.get::<_, i64>(6)? == 1,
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

    pub fn upsert_variant_price_tier(
        &self,
        input: UpsertVariantPriceTierInput,
    ) -> Result<VariantPriceTierDto, String> {
        let vid = input.variant_id.trim().to_string();
        if vid.is_empty() {
            return Err("HTTP 400 variantId is required".to_string());
        }
        assert_positive_i64(input.min_qty_milli, "minQtyMilli").map_err(|e| e.to_string())?;
        assert_non_negative_i64(input.unit_price_satang, "unitPriceSatang")
            .map_err(|e| e.to_string())?;
        let pack_id = input
            .uom_pack_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let tier_str = enum_to_string(&input.price_tier);

        self.pool.execute_write_immediate(|db| {
            let v_exists: Option<String> = db
                .query_row("SELECT id FROM item_variants WHERE id = ?1", params![vid], |r| r.get(0))
                .optional()
                .map_err(|e| e.to_string())?;
            if v_exists.is_none() {
                return Err(format!("HTTP 404 Variant not found: {vid}"));
            }
            if let Some(ref pid) = pack_id {
                let p_owner: Option<String> = db
                    .query_row(
                        "SELECT variant_id FROM variant_uom_packs WHERE id = ?1",
                        params![pid],
                        |r| r.get(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                let Some(owner) = p_owner else {
                    return Err(format!("HTTP 404 UOM pack not found: {pid}"));
                };
                if owner != vid {
                    return Err(format!(
                        "HTTP 400 UOM pack {pid} does not belong to variant {vid}"
                    ));
                }
            }

            let req_id = input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned);
            let existing_by_key: Option<(String, String)> = db
                .query_row(
                    "SELECT id, variant_id FROM variant_price_tiers
                     WHERE variant_id = ?1 AND COALESCE(uom_pack_id, '') = COALESCE(?2, '')
                       AND price_tier = ?3 AND min_qty_milli = ?4 LIMIT 1",
                    params![vid, pack_id, tier_str, input.min_qty_milli],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let existing_by_id: Option<(String, String)> = if let Some(ref rid) = req_id {
                db.query_row(
                    "SELECT id, variant_id FROM variant_price_tiers WHERE id = ?1",
                    params![rid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                None
            };

            if let Some((_, ref owner)) = existing_by_id {
                if owner != &vid {
                    return Err(format!(
                        "HTTP 403 Forbidden: Price tier belongs to variant {owner}"
                    ));
                }
            }
            if let (Some((by_id, _)), Some((by_key, _))) = (&existing_by_id, &existing_by_key) {
                if by_id != by_key {
                    return Err(format!(
                        "HTTP 409 Price tier rule already exists for ({vid}, {}, {tier_str}, {})",
                        pack_id.as_deref().unwrap_or("BASE"),
                        input.min_qty_milli
                    ));
                }
            }

            let saved_id = if let Some((id_match, _)) = existing_by_id {
                db.execute(
                    "UPDATE variant_price_tiers
                     SET uom_pack_id = ?1, price_tier = ?2, min_qty_milli = ?3, unit_price_satang = ?4, active = 1
                     WHERE id = ?5",
                    params![pack_id, tier_str, input.min_qty_milli, input.unit_price_satang, id_match],
                )
                .map_err(|e| e.to_string())?;
                id_match
            } else if let Some((key_id, _)) = existing_by_key {
                db.execute(
                    "UPDATE variant_price_tiers SET unit_price_satang = ?1, active = 1 WHERE id = ?2",
                    params![input.unit_price_satang, key_id],
                )
                .map_err(|e| e.to_string())?;
                key_id
            } else {
                let nid = req_id.unwrap_or_else(|| new_prefixed_id("VPT"));
                db.execute(
                    "INSERT INTO variant_price_tiers (
                       id, variant_id, uom_pack_id, price_tier, min_qty_milli, unit_price_satang, active
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, 1)",
                    params![nid, vid, pack_id, tier_str, input.min_qty_milli, input.unit_price_satang],
                )
                .map_err(|e| e.to_string())?;
                nid
            };

            db.query_row(
                "SELECT id, variant_id, uom_pack_id, price_tier, min_qty_milli, unit_price_satang, active
                 FROM variant_price_tiers WHERE id = ?1",
                params![saved_id],
                |r| {
                    let ts: String = r.get(3)?;
                    Ok(VariantPriceTierDto {
                        id: r.get(0)?,
                        variant_id: r.get(1)?,
                        uom_pack_id: r.get(2)?,
                        price_tier: parse_enum_str(&ts).unwrap_or(CustomerPriceTier::Retail),
                        min_qty_milli: r.get(4)?,
                        unit_price_satang: r.get(5)?,
                        active: r.get::<_, i64>(6)? == 1,
                    })
                },
            )
            .map_err(|e| e.to_string())
        })
    }

    pub fn delete_variant_price_tier(&self, tier_rule_id: &str) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "DELETE FROM variant_price_tiers WHERE id = ?1",
                params![tier_rule_id.trim()],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn resolve_authoritative_construction_line(
        &self,
        outlet_id: &str,
        variant_id: &str,
        base_variant_unit_name: &str,
        base_variant_price_satang: Satang,
        uom_pack_id: Option<&str>,
        sold_qty_milli: MilliUnit,
        effective_price_tier: CustomerPriceTier,
    ) -> Result<ResolvedConstructionLine, String> {
        self.pool.execute_read(|db| {
            self.resolve_authoritative_construction_line_on_db(
                db,
                outlet_id,
                variant_id,
                base_variant_unit_name,
                base_variant_price_satang,
                uom_pack_id,
                sold_qty_milli,
                effective_price_tier,
            )
        })
    }

    pub(crate) fn resolve_authoritative_construction_line_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        variant_id: &str,
        base_variant_unit_name: &str,
        base_variant_price_satang: Satang,
        uom_pack_id: Option<&str>,
        sold_qty_milli: MilliUnit,
        effective_price_tier: CustomerPriceTier,
    ) -> Result<ResolvedConstructionLine, String> {
        assert_positive_i64(sold_qty_milli, "soldQtyMilli").map_err(|e| e.to_string())?;

        let uom_pack = if let Some(pid) = uom_pack_id.map(str::trim).filter(|s| !s.is_empty()) {
            let Some(pack) = self.get_uom_pack_by_id_on_db(db, pid)? else {
                return Err(format!(
                    "HTTP 400 UOM pack '{pid}' is invalid or inactive for variant {variant_id}"
                ));
            };
            if !pack.active || pack.variant_id != variant_id {
                return Err(format!(
                    "HTTP 400 UOM pack '{pid}' is invalid or inactive for variant {variant_id}"
                ));
            }
            if !pack.can_sell {
                return Err(format!(
                    "HTTP 400 UOM pack '{}' is configured for PO purchase only (canSell=false)",
                    pack.uom_name
                ));
            }
            Some(pack)
        } else {
            None
        };

        let conversion_factor_milli = uom_pack
            .as_ref()
            .map(|p| p.conversion_factor_milli)
            .unwrap_or(SCALE_MILLI as i64);
        let sold_uom_name = uom_pack
            .as_ref()
            .map(|p| p.uom_name.clone())
            .unwrap_or_else(|| base_variant_unit_name.to_string());
        let base_qty_milli =
            convert_sold_pack_to_base_milli(sold_qty_milli, conversion_factor_milli)
                .map_err(|e| e.to_string())?;

        let tier_str = enum_to_string(&effective_price_tier);
        let pack_id_opt = uom_pack.as_ref().map(|p| p.id.as_str());
        let tier_price: Option<Satang> = db
            .query_row(
                "SELECT unit_price_satang FROM variant_price_tiers
                 WHERE variant_id = ?1 AND COALESCE(uom_pack_id, '') = COALESCE(?2, '')
                   AND price_tier = ?3 AND min_qty_milli <= ?4 AND active = 1
                 ORDER BY min_qty_milli DESC LIMIT 1",
                params![variant_id, pack_id_opt, tier_str, sold_qty_milli],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let authoritative_sold_unit_price_satang = if let Some(tp) = tier_price {
            tp
        } else if let Some(ref pack) = uom_pack {
            match effective_price_tier {
                CustomerPriceTier::Wholesale => pack
                    .wholesale_price_satang
                    .or(pack.contractor_price_satang)
                    .unwrap_or(pack.retail_price_satang),
                CustomerPriceTier::Contractor => {
                    pack.contractor_price_satang.unwrap_or(pack.retail_price_satang)
                }
                CustomerPriceTier::Retail => pack.retail_price_satang,
            }
        } else {
            base_variant_price_satang
        };

        let spec = self.get_variant_construction_spec_on_db(db, variant_id)?;
        let mac_micro_baht: MicroBaht = db
            .query_row(
                "SELECT COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0)
                 FROM item_variants v
                 LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                 WHERE v.id = ?2",
                params![outlet_id, variant_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or(0);

        let floor_check = is_below_floor_price(
            authoritative_sold_unit_price_satang,
            conversion_factor_milli,
            mac_micro_baht,
            spec.as_ref().map(|s| s.min_margin_bps).unwrap_or(0),
        )
        .map_err(|e| e.to_string())?;

        Ok(ResolvedConstructionLine {
            uom_pack,
            sold_uom_name,
            conversion_factor_milli,
            base_qty_milli,
            authoritative_sold_unit_price_satang,
            spec,
            mac_micro_baht,
            floor_check,
        })
    }

    pub fn execute_bulk_price_update(
        &self,
        input: BulkPriceUpdateInput,
    ) -> Result<BulkPriceUpdateResultDto, String> {
        if input.mode == BulkPriceUpdateMode::PercentBps && input.delta_value <= -10_000 {
            return Err("HTTP 400 Percentage decrease cannot be <= -100% (-10000 bps)".to_string());
        }
        let round_step = input.round_to_nearest_satang.unwrap_or(0).max(0);
        let target_tiers: HashSet<CustomerPriceTier> = input
            .apply_to_tiers
            .clone()
            .filter(|v| !v.is_empty())
            .unwrap_or_else(|| {
                vec![
                    CustomerPriceTier::Retail,
                    CustomerPriceTier::Contractor,
                    CustomerPriceTier::Wholesale,
                ]
            })
            .into_iter()
            .collect();
        let dry_run = input.dry_run == Some(true);
        let clean_cat = input
            .category_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let clean_brand = input
            .brand
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);

        self.pool.execute_write_immediate(|db| {
            let variants: Vec<(String, String, String, Satang, String)> = {
                let mut stmt = db
                    .prepare(
                        "SELECT v.id, v.sku, v.variant_name, v.price_satang, i.name
                         FROM item_variants v
                         JOIN items i ON i.id = v.item_id
                         LEFT JOIN categories c ON c.id = i.category_id
                         LEFT JOIN variant_construction_specs cs ON cs.variant_id = v.id
                         WHERE v.active = 1 AND i.active = 1
                           AND COALESCE(i.category_id, '') NOT IN ('CAT-CAFE', 'CAT-RAW')
                           AND UPPER(COALESCE(c.kitchen_station, 'NONE')) NOT IN ('BAR', 'MAIN', 'PREP')
                           AND v.id NOT LIKE 'VAR-RET-%'
                           AND v.id NOT IN ('VAR-LA-WATER', 'VAR-LA-BEER', 'VAR-LA-PORK')
                           AND (?1 IS NULL OR i.category_id = ?1)
                           AND (?2 IS NULL OR LOWER(COALESCE(cs.brand, '')) = LOWER(?2))
                         ORDER BY i.name ASC, v.sku ASC",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map(params![clean_cat, clean_brand], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                    })
                    .map_err(|e| e.to_string())?;
                let mut list = Vec::new();
                for r in rows {
                    list.push(r.map_err(|e| e.to_string())?);
                }
                list
            };

            let mut lines = Vec::with_capacity(variants.len());
            for (vid, sku, var_name, old_retail, item_name) in variants {
                let new_retail = if target_tiers.contains(&CustomerPriceTier::Retail) {
                    apply_bulk_delta_satang(old_retail, input.mode, input.delta_value, round_step)
                } else {
                    old_retail
                };
                if !dry_run && target_tiers.contains(&CustomerPriceTier::Retail) {
                    db.execute(
                        "UPDATE item_variants SET price_satang = ?1 WHERE id = ?2",
                        params![new_retail, vid],
                    )
                    .map_err(|e| e.to_string())?;
                }

                let packs: Vec<(String, MilliUnit, Satang, Option<Satang>, Option<Satang>)> = {
                    let mut stmt = db
                        .prepare(
                            "SELECT id, conversion_factor_milli, retail_price_satang,
                                    contractor_price_satang, wholesale_price_satang
                             FROM variant_uom_packs WHERE variant_id = ?1 AND active = 1",
                        )
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map(params![vid], |r| {
                            Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
                        })
                        .map_err(|e| e.to_string())?;
                    let mut list = Vec::new();
                    for r in rows {
                        list.push(r.map_err(|e| e.to_string())?);
                    }
                    list
                };

                let packs_len = packs.len() as i64;
                for (pid, factor, p_ret, p_con, p_wh) in packs {
                    let pack_delta = match input.mode {
                        BulkPriceUpdateMode::DeltaSatang => round_div_to_i64(
                            (input.delta_value as i128) * (factor.max(1) as i128),
                            SCALE_MILLI,
                        )
                        .unwrap_or(0),
                        BulkPriceUpdateMode::PercentBps => input.delta_value,
                    };
                    let next_ret = if target_tiers.contains(&CustomerPriceTier::Retail) {
                        apply_bulk_delta_satang(p_ret, input.mode, pack_delta, round_step)
                    } else {
                        p_ret
                    };
                    let next_con = p_con.map(|val| {
                        if target_tiers.contains(&CustomerPriceTier::Contractor) {
                            apply_bulk_delta_satang(val, input.mode, pack_delta, round_step)
                        } else {
                            val
                        }
                    });
                    let next_wh = p_wh.map(|val| {
                        if target_tiers.contains(&CustomerPriceTier::Wholesale) {
                            apply_bulk_delta_satang(val, input.mode, pack_delta, round_step)
                        } else {
                            val
                        }
                    });
                    if !dry_run {
                        db.execute(
                            "UPDATE variant_uom_packs
                             SET retail_price_satang = ?1, contractor_price_satang = ?2, wholesale_price_satang = ?3
                             WHERE id = ?4",
                            params![next_ret, next_con, next_wh, pid],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }

                let tier_rules: Vec<(String, CustomerPriceTier, Satang, MilliUnit)> = {
                    let mut stmt = db
                        .prepare(
                            "SELECT vt.id, vt.price_tier, vt.unit_price_satang,
                                    COALESCE(p.conversion_factor_milli, 1000)
                             FROM variant_price_tiers vt
                             LEFT JOIN variant_uom_packs p ON p.id = vt.uom_pack_id
                             WHERE vt.variant_id = ?1 AND vt.active = 1",
                        )
                        .map_err(|e| e.to_string())?;
                    let rows = stmt
                        .query_map(params![vid], |r| {
                            let ts: String = r.get(1)?;
                            Ok((
                                r.get(0)?,
                                parse_enum_str(&ts).unwrap_or(CustomerPriceTier::Retail),
                                r.get(2)?,
                                r.get(3)?,
                            ))
                        })
                        .map_err(|e| e.to_string())?;
                    let mut list = Vec::new();
                    for r in rows {
                        list.push(r.map_err(|e| e.to_string())?);
                    }
                    list
                };

                let mut updated_tier_rules_count = 0i64;
                for (tr_id, tr_tier, tr_price, tr_factor) in tier_rules {
                    if !target_tiers.contains(&tr_tier) {
                        continue;
                    }
                    updated_tier_rules_count += 1;
                    if !dry_run {
                        let tier_delta = match input.mode {
                            BulkPriceUpdateMode::DeltaSatang => round_div_to_i64(
                                (input.delta_value as i128) * (tr_factor.max(1) as i128),
                                SCALE_MILLI,
                            )
                            .unwrap_or(0),
                            BulkPriceUpdateMode::PercentBps => input.delta_value,
                        };
                        let next_tp =
                            apply_bulk_delta_satang(tr_price, input.mode, tier_delta, round_step);
                        db.execute(
                            "UPDATE variant_price_tiers SET unit_price_satang = ?1 WHERE id = ?2",
                            params![next_tp, tr_id],
                        )
                        .map_err(|e| e.to_string())?;
                    }
                }

                lines.push(BulkPriceUpdateLineDto {
                    variant_id: vid,
                    sku,
                    item_name,
                    variant_name: var_name,
                    old_retail_satang: old_retail,
                    new_retail_satang: new_retail,
                    updated_packs_count: packs_len,
                    updated_tier_rules_count,
                });
            }

            if !dry_run && !lines.is_empty() {
                db.execute(
                    "INSERT INTO security_audit_logs (
                       event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
                     ) VALUES ('BULK_PRICE_UPDATED', ?1, ?2, ?3, ?4)",
                    params![
                        input.performed_by_user_id.as_deref().unwrap_or("USR-OWNER-01"),
                        clean_cat
                            .as_deref()
                            .or(clean_brand.as_deref())
                            .unwrap_or("ALL_CATALOG"),
                        format!("{}:{}", enum_to_string(&input.mode), input.delta_value),
                        format!("updatedVariants={}", lines.len())
                    ],
                )
                .map_err(|e| e.to_string())?;
            }

            Ok(BulkPriceUpdateResultDto {
                dry_run,
                updated_variants_count: lines.len() as i64,
                lines,
            })
        })
    }

    pub(crate) fn get_customer_by_id_on_db(
        &self,
        db: &Connection,
        customer_id: &str,
    ) -> Result<Option<CustomerDto>, String> {
        db.query_row(
            "SELECT id, customer_code, name, contact_person, phone, tax_id, branch_code,
                    billing_address, default_site_address, price_tier, credit_enabled,
                    credit_limit_satang, payment_term_days, notes, active, created_at, updated_at
             FROM customers WHERE id = ?1",
            params![customer_id],
            |r| {
                let tier_str: String = r.get(9)?;
                Ok(CustomerDto {
                    id: r.get(0)?,
                    customer_code: r.get(1)?,
                    name: r.get(2)?,
                    contact_person: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                    phone: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    tax_id: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    branch_code: r
                        .get::<_, Option<String>>(6)?
                        .unwrap_or_else(|| "00000".to_string()),
                    billing_address: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                    default_site_address: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                    price_tier: parse_enum_str(&tier_str).unwrap_or(CustomerPriceTier::Retail),
                    credit_enabled: r.get::<_, i64>(10)? == 1,
                    credit_limit_satang: r.get(11)?,
                    payment_term_days: r.get(12)?,
                    notes: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
                    active: r.get::<_, i64>(14)? == 1,
                    created_at: r.get(15)?,
                    updated_at: r.get(16)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_customers(
        &self,
        search: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<CustomerDto>, String> {
        let q = search
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| format!("%{s}%"));
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, customer_code, name, contact_person, phone, tax_id, branch_code,
                            billing_address, default_site_address, price_tier, credit_enabled,
                            credit_limit_satang, payment_term_days, notes, active, created_at, updated_at
                     FROM customers
                     WHERE (?1 = 1 OR active = 1)
                       AND (?2 IS NULL OR name LIKE ?2 OR customer_code LIKE ?2 OR phone LIKE ?2 OR tax_id LIKE ?2)
                     ORDER BY name ASC, customer_code ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![bool_to_sqlite(include_inactive), q], |r| {
                    let tier_str: String = r.get(9)?;
                    Ok(CustomerDto {
                        id: r.get(0)?,
                        customer_code: r.get(1)?,
                        name: r.get(2)?,
                        contact_person: r.get::<_, Option<String>>(3)?.unwrap_or_default(),
                        phone: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                        tax_id: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                        branch_code: r
                            .get::<_, Option<String>>(6)?
                            .unwrap_or_else(|| "00000".to_string()),
                        billing_address: r.get::<_, Option<String>>(7)?.unwrap_or_default(),
                        default_site_address: r.get::<_, Option<String>>(8)?.unwrap_or_default(),
                        price_tier: parse_enum_str(&tier_str).unwrap_or(CustomerPriceTier::Retail),
                        credit_enabled: r.get::<_, i64>(10)? == 1,
                        credit_limit_satang: r.get(11)?,
                        payment_term_days: r.get(12)?,
                        notes: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
                        active: r.get::<_, i64>(14)? == 1,
                        created_at: r.get(15)?,
                        updated_at: r.get(16)?,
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

    pub fn upsert_customer(&self, input: UpsertCustomerInput) -> Result<CustomerDto, String> {
        let clean_name = input.name.trim().to_string();
        if clean_name.is_empty() {
            return Err("HTTP 400 Customer name is required".to_string());
        }
        let price_tier = input.price_tier.unwrap_or(CustomerPriceTier::Retail);
        let credit_limit = input.credit_limit_satang.unwrap_or(0).max(0);
        let term_days = input.payment_term_days.unwrap_or(30).max(0);

        self.pool.execute_write_immediate(|db| {
            let id = input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| new_prefixed_id("CUST"));

            let mut code = input
                .customer_code
                .as_deref()
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            if code.is_empty() {
                if let Some(ex) = db
                    .query_row(
                        "SELECT customer_code FROM customers WHERE id = ?1",
                        params![id],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()
                    .map_err(|e| e.to_string())?
                {
                    code = ex;
                } else {
                    let cnt: i64 = db
                        .query_row("SELECT COUNT(*) FROM customers", [], |r| r.get(0))
                        .map_err(|e| e.to_string())?;
                    let mut seq = cnt + 1;
                    loop {
                        let cand = format!("C-{seq:04}");
                        let dup: Option<i64> = db
                            .query_row(
                                "SELECT 1 FROM customers WHERE customer_code = ?1 LIMIT 1",
                                params![cand],
                                |r| r.get(0),
                            )
                            .optional()
                            .map_err(|e| e.to_string())?;
                        if dup.is_none() {
                            code = cand;
                            break;
                        }
                        seq += 1;
                    }
                }
            }

            let branch_code = input
                .branch_code
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("00000")
                .to_string();

            db.execute(
                "INSERT INTO customers (
                   id, customer_code, name, contact_person, phone, tax_id, branch_code,
                   billing_address, default_site_address, price_tier, credit_enabled,
                   credit_limit_satang, payment_term_days, notes, active, updated_at
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                 ON CONFLICT(id) DO UPDATE SET
                   customer_code = excluded.customer_code,
                   name = excluded.name,
                   contact_person = excluded.contact_person,
                   phone = excluded.phone,
                   tax_id = excluded.tax_id,
                   branch_code = excluded.branch_code,
                   billing_address = excluded.billing_address,
                   default_site_address = excluded.default_site_address,
                   price_tier = excluded.price_tier,
                   credit_enabled = excluded.credit_enabled,
                   credit_limit_satang = excluded.credit_limit_satang,
                   payment_term_days = excluded.payment_term_days,
                   notes = excluded.notes,
                   active = excluded.active,
                   updated_at = excluded.updated_at",
                params![
                    id,
                    code,
                    clean_name,
                    input.contact_person.as_deref().unwrap_or("").trim(),
                    input.phone.as_deref().unwrap_or("").trim(),
                    input.tax_id.as_deref().unwrap_or("").trim(),
                    branch_code,
                    input.billing_address.as_deref().unwrap_or("").trim(),
                    input.default_site_address.as_deref().unwrap_or("").trim(),
                    enum_to_string(&price_tier),
                    bool_to_sqlite(input.credit_enabled == Some(true)),
                    credit_limit,
                    term_days,
                    input.notes.as_deref().unwrap_or("").trim(),
                    bool_to_sqlite(input.active != Some(false))
                ],
            )
            .map_err(|e| e.to_string())?;

            self.get_customer_by_id_on_db(db, &id)?
                .ok_or_else(|| format!("Failed to reload customer {id}"))
        })
    }

    pub(crate) fn get_customer_project_by_id_on_db(
        &self,
        db: &Connection,
        project_id: &str,
    ) -> Result<Option<CustomerProjectDto>, String> {
        db.query_row(
            "SELECT id, customer_id, project_code, project_name, site_address,
                    site_contact_name, site_contact_phone, project_budget_satang, active, created_at
             FROM customer_projects WHERE id = ?1",
            params![project_id],
            |r| {
                Ok(CustomerProjectDto {
                    id: r.get(0)?,
                    customer_id: r.get(1)?,
                    project_code: r.get(2)?,
                    project_name: r.get(3)?,
                    site_address: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                    site_contact_name: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                    site_contact_phone: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                    project_budget_satang: r.get(7)?,
                    active: r.get::<_, i64>(8)? == 1,
                    created_at: r.get(9)?,
                })
            },
        )
        .optional()
        .map_err(|e| e.to_string())
    }

    pub fn list_customer_projects(
        &self,
        customer_id: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<CustomerProjectDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, customer_id, project_code, project_name, site_address,
                            site_contact_name, site_contact_phone, project_budget_satang, active, created_at
                     FROM customer_projects
                     WHERE (?1 IS NULL OR customer_id = ?1)
                       AND (?2 = 1 OR active = 1)
                     ORDER BY project_code ASC, project_name ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![customer_id, bool_to_sqlite(include_inactive)], |r| {
                    Ok(CustomerProjectDto {
                        id: r.get(0)?,
                        customer_id: r.get(1)?,
                        project_code: r.get(2)?,
                        project_name: r.get(3)?,
                        site_address: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                        site_contact_name: r.get::<_, Option<String>>(5)?.unwrap_or_default(),
                        site_contact_phone: r.get::<_, Option<String>>(6)?.unwrap_or_default(),
                        project_budget_satang: r.get(7)?,
                        active: r.get::<_, i64>(8)? == 1,
                        created_at: r.get(9)?,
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

    pub fn upsert_customer_project(
        &self,
        input: UpsertCustomerProjectInput,
    ) -> Result<CustomerProjectDto, String> {
        let cid = input.customer_id.trim().to_string();
        let pname = input.project_name.trim().to_string();
        if cid.is_empty() || pname.is_empty() {
            return Err("HTTP 400 customerId and projectName are required".to_string());
        }
        let budget = input.project_budget_satang.unwrap_or(0).max(0);

        self.pool.execute_write_immediate(|db| {
            let Some(cust) = self.get_customer_by_id_on_db(db, &cid)? else {
                return Err(format!("HTTP 404 Customer not found: {cid}"));
            };
            let id = input
                .id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| new_prefixed_id("PRJ"));

            let existing_prj: Option<(String, String)> = if input.id.is_some() {
                db.query_row(
                    "SELECT customer_id, project_code FROM customer_projects WHERE id = ?1",
                    params![id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?
            } else {
                None
            };
            if let Some((ref owner_cid, _)) = existing_prj {
                if owner_cid != &cust.id {
                    return Err(format!(
                        "HTTP 403 Forbidden: Project {id} belongs to customer {owner_cid}"
                    ));
                }
            }

            let mut code = input
                .project_code
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or_else(|| existing_prj.as_ref().map(|x| x.1.as_str()))
                .unwrap_or("")
                .to_string();
            if code.is_empty() {
                let cnt: i64 = db
                    .query_row(
                        "SELECT COUNT(*) FROM customer_projects WHERE customer_id = ?1",
                        params![cust.id],
                        |r| r.get(0),
                    )
                    .map_err(|e| e.to_string())?;
                let mut seq = cnt + 1;
                while seq < 10_000 {
                    let cand = format!("SITE-{seq:02}");
                    let dup: Option<String> = db
                        .query_row(
                            "SELECT id FROM customer_projects WHERE customer_id = ?1 AND project_code = ?2 AND id != ?3 LIMIT 1",
                            params![cust.id, cand, id],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if dup.is_none() {
                        code = cand;
                        break;
                    }
                    seq += 1;
                }
                if code.is_empty() {
                    code = new_prefixed_id("SITE");
                }
            }

            let site_addr = input
                .site_address
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&cust.default_site_address);
            let site_contact = input
                .site_contact_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&cust.contact_person);
            let site_phone = input
                .site_contact_phone
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(&cust.phone);

            db.execute(
                "INSERT INTO customer_projects (
                   id, customer_id, project_code, project_name, site_address,
                   site_contact_name, site_contact_phone, project_budget_satang, active
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                 ON CONFLICT(id) DO UPDATE SET
                   project_code = excluded.project_code,
                   project_name = excluded.project_name,
                   site_address = excluded.site_address,
                   site_contact_name = excluded.site_contact_name,
                   site_contact_phone = excluded.site_contact_phone,
                   project_budget_satang = excluded.project_budget_satang,
                   active = excluded.active",
                params![
                    id,
                    cust.id,
                    code,
                    pname,
                    site_addr,
                    site_contact,
                    site_phone,
                    budget,
                    bool_to_sqlite(input.active != Some(false))
                ],
            )
            .map_err(|e| e.to_string())?;

            self.get_customer_project_by_id_on_db(db, &id)?
                .ok_or_else(|| format!("Failed to reload customer project {id}"))
        })
    }

    pub(crate) fn get_customer_ar_summary_on_db(
        &self,
        db: &Connection,
        customer_id: &str,
    ) -> Result<CustomerArSummaryDto, String> {
        let Some(customer) = self.get_customer_by_id_on_db(db, customer_id)? else {
            return Err(format!("HTTP 404 Customer not found: {customer_id}"));
        };
        let fiscal = self.get_fiscal_config_on_db(db)?;
        let today_ymd = store_local_date_ymd(fiscal.country_code);

        let project_ids: Vec<String> = {
            let mut stmt = db
                .prepare("SELECT id FROM customer_projects WHERE customer_id = ?1 AND active = 1 ORDER BY project_code ASC")
                .map_err(|e| e.to_string())?;
            let mapped = stmt
                .query_map(params![customer_id], |r| r.get::<_, String>(0))
                .map_err(|e| e.to_string())?;
            mapped.filter_map(Result::ok).collect()
        };
        let mut projects = Vec::new();
        for pid in project_ids {
            if let Some(p) = self.get_customer_project_by_id_on_db(db, &pid)? {
                projects.push(p);
            }
        }

        let (open_count, unpaid_balance, overdue_count, overdue_balance): (i64, Satang, i64, Satang) =
            db.query_row(
                "SELECT
                   COUNT(*),
                   COALESCE(SUM(balance_satang), 0),
                   COALESCE(SUM(CASE WHEN substr(due_date_iso, 1, 10) < ?1 THEN 1 ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN substr(due_date_iso, 1, 10) < ?1 THEN balance_satang ELSE 0 END), 0)
                 FROM ar_invoices
                 WHERE customer_id = ?2 AND status IN ('OPEN', 'PARTIAL') AND balance_satang > 0",
                params![today_ymd, customer_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .map_err(|e| e.to_string())?;

        let available_credit = (customer.credit_limit_satang - unpaid_balance).max(0);
        Ok(CustomerArSummaryDto {
            is_over_credit_limit: customer.credit_limit_satang > 0
                && unpaid_balance > customer.credit_limit_satang,
            customer,
            projects,
            open_invoices_count: open_count,
            overdue_invoices_count: overdue_count,
            total_unpaid_balance_satang: unpaid_balance,
            overdue_balance_satang: overdue_balance,
            available_credit_satang: available_credit,
        })
    }

    pub fn get_customer_ar_summary(&self, customer_id: &str) -> Result<CustomerArSummaryDto, String> {
        self.pool
            .execute_read(|db| self.get_customer_ar_summary_on_db(db, customer_id))
    }

    pub fn estimate_material_quantity(
        &self,
        variant_id: &str,
        area_sqm_milli: MilliUnit,
        waste_bps: Option<BasisPoints>,
        coverage_milli_override: Option<MilliUnit>,
    ) -> Result<MaterialEstimatorResultDto, String> {
        let vid = variant_id.trim();
        if vid.is_empty() {
            return Err("HTTP 400 variantId is required".to_string());
        }
        self.pool.execute_read(|db| {
            let cov = match coverage_milli_override {
                Some(v) => v,
                None => self
                    .get_variant_construction_spec_on_db(db, vid)?
                    .map(|s| s.coverage_milli_per_unit)
                    .unwrap_or(0),
            };
            if cov <= 0 {
                return Err(format!(
                    "HTTP 400 Variant {vid} has no coverageMilliPerUnit configured for area estimation"
                ));
            }
            estimate_packs_for_area(area_sqm_milli, waste_bps.unwrap_or(500), cov)
                .map_err(|e| e.to_string())
        })
    }

    pub fn search_serial_lot_or_tint_history(
        &self,
        outlet_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SerialLotTintHistoryDto>, String> {
        let clean = query.trim();
        let pattern = if clean.is_empty() {
            "%".to_string()
        } else {
            format!("%{clean}%")
        };
        let clamped = limit.clamp(1, 200) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT so.id, so.receipt_number,
                            COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no),
                            so.created_at, COALESCE(cm.customer_name_snapshot, ''),
                            soi.variant_id, v.sku, i.name, um.sold_uom_name, um.sold_qty_milli,
                            um.serial_or_lot_tag, um.warranty_until_iso,
                            um.tint_formula_code, um.cut_instructions
                     FROM sales_order_item_uom_meta um
                     JOIN sales_order_items soi ON soi.id = um.sales_order_item_id
                     JOIN sales_orders so ON so.id = soi.sales_order_id
                     JOIN item_variants v ON v.id = soi.variant_id
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     WHERE so.outlet_id = ?1
                       AND so.status = 'COMPLETED'
                       AND (um.serial_or_lot_tag != '' OR um.tint_formula_code != '')
                       AND (um.serial_or_lot_tag LIKE ?2
                            OR um.tint_formula_code LIKE ?2
                            OR COALESCE(cm.customer_name_snapshot, '') LIKE ?2
                            OR so.receipt_number LIKE ?2)
                     ORDER BY so.created_at DESC LIMIT ?3",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id, pattern, clamped], |r| {
                    Ok(SerialLotTintHistoryDto {
                        sales_order_id: r.get(0)?,
                        receipt_number: r.get(1)?,
                        abb_tax_invoice_no: r.get(2)?,
                        created_at: r.get(3)?,
                        customer_name: r.get::<_, Option<String>>(4)?.unwrap_or_default(),
                        variant_id: r.get(5)?,
                        sku: r.get(6)?,
                        item_name: r.get(7)?,
                        sold_uom_name: r.get(8)?,
                        sold_qty_milli: r.get(9)?,
                        serial_or_lot_tag: r.get::<_, Option<String>>(10)?.unwrap_or_default(),
                        warranty_until_iso: r.get(11)?,
                        tint_formula_code: r.get::<_, Option<String>>(12)?.unwrap_or_default(),
                        cut_instructions: r.get::<_, Option<String>>(13)?.unwrap_or_default(),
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

    pub fn list_pending_customer_pickups_by_variant(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<VariantPendingCustomerPickupDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT
                       soi.variant_id,
                       so.id,
                       soi.quantity_milli,
                       COALESCE((
                         SELECT SUM(CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_base_qty_milli ELSE sri.returned_base_qty_milli END)
                         FROM sales_return_items sri
                         JOIN sales_returns sr ON sr.id = sri.sales_return_id
                         WHERE sri.sales_order_item_id = soi.id
                       ), 0),
                       COALESCE((
                         SELECT SUM(doi.delivered_base_qty_milli)
                         FROM delivery_order_items doi
                         JOIN delivery_orders dord ON dord.id = doi.delivery_order_id
                         WHERE doi.sales_order_item_id = soi.id AND dord.status != 'CANCELLED'
                       ), 0)
                     FROM sales_order_items soi
                     JOIN sales_orders so ON so.id = soi.sales_order_id
                     JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
                     WHERE so.outlet_id = ?1 AND so.status = 'COMPLETED'",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet_id], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, MilliUnit>(2)?,
                        r.get::<_, MilliUnit>(3)?,
                        r.get::<_, MilliUnit>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut map: HashMap<String, (MilliUnit, HashSet<String>)> = HashMap::new();
            for r in rows {
                let (vid, so_id, ordered, returned, delivered) = r.map_err(|e| e.to_string())?;
                let rem = (ordered - returned - delivered).max(0);
                if rem <= 0 {
                    continue;
                }
                let entry = map.entry(vid).or_insert_with(|| (0, HashSet::new()));
                entry.0 += rem;
                entry.1.insert(so_id);
            }

            Ok(map
                .into_iter()
                .map(|(variant_id, (pending, orders))| VariantPendingCustomerPickupDto {
                    variant_id,
                    pending_base_qty_milli: pending,
                    orders_count: orders.len() as i64,
                })
                .collect())
        })
    }

    pub(crate) fn compute_warranty_until_ymd(&self, days: i64, country_code: rube_shared_contracts::currency::CountryCode) -> Option<String> {
        if days <= 0 {
            return None;
        }
        let today = store_local_date_ymd(country_code);
        Some(add_days_to_ymd(&today, days))
    }
}
