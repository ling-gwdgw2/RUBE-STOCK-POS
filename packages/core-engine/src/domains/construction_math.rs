//! Construction Materials Fixed-Point Arithmetic Engine (`construction_math.rs`)
//!
//! 100% integer `i128` intermediate math mirroring `packages/shared-contracts/src/construction.ts`:
//! - Multi-UOM pack quantity & pack cost conversions (`MilliUnit`, `MicroBaht`)
//! - MAC + minimum margin floor-price verification
//! - Material area estimator (`area_sqm_milli` + `waste_bps` -> ceiling whole packs)
//! - Payload weight calculation in integer grams
//! - Prorated partial-return Credit Note (`CN-`) refund & VAT reversal

use crate::domains::math_i128::{
    round_div_to_i64, FixedPointError, SATANG_TO_MICRO_BAHT, SCALE_BASIS_POINTS, SCALE_MILLI,
};
use rube_shared_contracts::{BasisPoints, MicroBaht, MilliUnit, Satang, TaxMode};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MaterialEstimatorResult {
    pub required_area_with_waste_milli: MilliUnit,
    pub recommended_units_count: i64,
    pub recommended_qty_milli: MilliUnit,
    pub covered_area_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProratedReturnRefundBreakdown {
    pub gross_items_return_satang: Satang,
    pub prorated_bill_discount_satang: Satang,
    pub restocking_fee_satang: Satang,
    pub subtotal_refund_satang: Satang,
    pub tax_refund_satang: Satang,
    pub total_refund_satang: Satang,
}

/// Converts a sold/purchased pack quantity (`MilliUnit`) into base `MilliUnit`s:
/// `base_qty_milli = round_div(sold_qty_milli * conversion_factor_milli, 1_000)`
pub fn convert_sold_pack_to_base_milli(
    sold_qty_milli: MilliUnit,
    conversion_factor_milli: MilliUnit,
) -> Result<MilliUnit, FixedPointError> {
    if sold_qty_milli <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(sold_qty_milli));
    }
    if conversion_factor_milli <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(conversion_factor_milli));
    }
    let res = round_div_to_i64(
        (sold_qty_milli as i128) * (conversion_factor_milli as i128),
        SCALE_MILLI,
    )?;
    if res <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(res));
    }
    Ok(res)
}

/// Converts a purchase pack unit cost (`MicroBaht` per pack) into base-unit cost (`MicroBaht` per base unit).
pub fn convert_pack_cost_to_base_unit_micro(
    pack_unit_cost_micro_baht: MicroBaht,
    conversion_factor_milli: MilliUnit,
) -> Result<MicroBaht, FixedPointError> {
    if pack_unit_cost_micro_baht < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(pack_unit_cost_micro_baht));
    }
    if conversion_factor_milli <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(conversion_factor_milli));
    }
    round_div_to_i64(
        (pack_unit_cost_micro_baht as i128) * SCALE_MILLI,
        conversion_factor_milli as i128,
    )
}

/// Returns `(below_floor, effective_base_price_micro, min_required_base_price_micro)`.
pub fn check_floor_price_against_mac(
    sold_unit_price_satang: Satang,
    conversion_factor_milli: MilliUnit,
    mac_micro_baht: MicroBaht,
    min_margin_bps: BasisPoints,
) -> Result<(bool, MicroBaht, MicroBaht), FixedPointError> {
    if sold_unit_price_satang < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(sold_unit_price_satang));
    }
    if conversion_factor_milli <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(conversion_factor_milli));
    }
    if mac_micro_baht < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(mac_micro_baht));
    }
    if min_margin_bps < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(min_margin_bps));
    }
    let effective_base_micro = round_div_to_i64(
        (sold_unit_price_satang as i128) * SATANG_TO_MICRO_BAHT * SCALE_MILLI,
        conversion_factor_milli as i128,
    )?;
    if mac_micro_baht == 0 {
        return Ok((false, effective_base_micro, 0));
    }
    let min_required_micro = round_div_to_i64(
        (mac_micro_baht as i128) * (SCALE_BASIS_POINTS + (min_margin_bps as i128)),
        SCALE_BASIS_POINTS,
    )?;
    Ok((
        effective_base_micro < min_required_micro,
        effective_base_micro,
        min_required_micro,
    ))
}

/// Computes whole packs/boxes required to cover `area_sqm_milli` with `waste_bps` wastage allowance.
pub fn estimate_packs_for_area(
    area_sqm_milli: MilliUnit,
    waste_bps: BasisPoints,
    coverage_milli_per_unit: MilliUnit,
) -> Result<MaterialEstimatorResult, FixedPointError> {
    if area_sqm_milli <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(area_sqm_milli));
    }
    if waste_bps < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(waste_bps));
    }
    if coverage_milli_per_unit <= 0 {
        return Err(FixedPointError::NonPositiveQuantity(coverage_milli_per_unit));
    }
    let required_area_with_waste_milli = round_div_to_i64(
        (area_sqm_milli as i128) * (SCALE_BASIS_POINTS + (waste_bps as i128)),
        SCALE_BASIS_POINTS,
    )?;
    let cov = coverage_milli_per_unit as i128;
    let req = required_area_with_waste_milli as i128;
    let units = (req + cov - 1) / cov;
    let recommended_units_count =
        i64::try_from(units).map_err(|_| FixedPointError::OverflowI64(units))?;
    let qty_milli_i128 = units * SCALE_MILLI;
    let recommended_qty_milli =
        i64::try_from(qty_milli_i128).map_err(|_| FixedPointError::OverflowI64(qty_milli_i128))?;
    let covered_i128 = units * cov;
    let covered_area_milli =
        i64::try_from(covered_i128).map_err(|_| FixedPointError::OverflowI64(covered_i128))?;

    Ok(MaterialEstimatorResult {
        required_area_with_waste_milli,
        recommended_units_count,
        recommended_qty_milli,
        covered_area_milli,
    })
}

/// Computes payload weight in integer grams for a line (`base_qty_milli * weight_grams_per_base_unit / 1000`).
pub fn compute_line_weight_grams(
    base_qty_milli: MilliUnit,
    weight_grams_per_base_unit: i64,
) -> Result<i64, FixedPointError> {
    if base_qty_milli < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(base_qty_milli));
    }
    if weight_grams_per_base_unit < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(weight_grams_per_base_unit));
    }
    if base_qty_milli == 0 || weight_grams_per_base_unit == 0 {
        return Ok(0);
    }
    round_div_to_i64(
        (base_qty_milli as i128) * (weight_grams_per_base_unit as i128),
        SCALE_MILLI,
    )
}

/// Computes Prorated Partial-Return Credit Note (`CN-`) totals with order-level discount proration & restocking fee.
pub fn compute_prorated_return_refund(
    gross_items_return_satang: Satang,
    order_merchandise_subtotal_satang: Satang,
    order_manual_discount_satang: Satang,
    restocking_fee_satang: Satang,
    vat_rate_bps: BasisPoints,
    tax_mode: TaxMode,
) -> Result<ProratedReturnRefundBreakdown, FixedPointError> {
    if gross_items_return_satang < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(gross_items_return_satang));
    }
    if order_merchandise_subtotal_satang < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(
            order_merchandise_subtotal_satang,
        ));
    }
    if order_manual_discount_satang < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(
            order_manual_discount_satang,
        ));
    }
    if restocking_fee_satang < 0 {
        return Err(FixedPointError::NegativeCostOrAmount(restocking_fee_satang));
    }

    let prorated_bill_discount_satang =
        if order_merchandise_subtotal_satang > 0 && order_manual_discount_satang > 0 {
            let p = round_div_to_i64(
                (gross_items_return_satang as i128) * (order_manual_discount_satang as i128),
                order_merchandise_subtotal_satang as i128,
            )?;
            p.min(gross_items_return_satang)
        } else {
            0
        };

    let after_discount =
        (gross_items_return_satang - prorated_bill_discount_satang - restocking_fee_satang).max(0);
    if after_discount == 0 {
        return Ok(ProratedReturnRefundBreakdown {
            gross_items_return_satang,
            prorated_bill_discount_satang,
            restocking_fee_satang,
            subtotal_refund_satang: 0,
            tax_refund_satang: 0,
            total_refund_satang: 0,
        });
    }

    let rate = vat_rate_bps.max(0) as i128;
    match tax_mode {
        TaxMode::None if true => Ok(ProratedReturnRefundBreakdown {
            gross_items_return_satang,
            prorated_bill_discount_satang,
            restocking_fee_satang,
            subtotal_refund_satang: after_discount,
            tax_refund_satang: 0,
            total_refund_satang: after_discount,
        }),
        _ if rate == 0 => Ok(ProratedReturnRefundBreakdown {
            gross_items_return_satang,
            prorated_bill_discount_satang,
            restocking_fee_satang,
            subtotal_refund_satang: after_discount,
            tax_refund_satang: 0,
            total_refund_satang: after_discount,
        }),
        TaxMode::Inclusive => {
            let tax_refund_satang =
                round_div_to_i64((after_discount as i128) * rate, SCALE_BASIS_POINTS + rate)?;
            Ok(ProratedReturnRefundBreakdown {
                gross_items_return_satang,
                prorated_bill_discount_satang,
                restocking_fee_satang,
                subtotal_refund_satang: after_discount - tax_refund_satang,
                tax_refund_satang,
                total_refund_satang: after_discount,
            })
        }
        TaxMode::Exclusive => {
            let tax_refund_satang =
                round_div_to_i64((after_discount as i128) * rate, SCALE_BASIS_POINTS)?;
            Ok(ProratedReturnRefundBreakdown {
                gross_items_return_satang,
                prorated_bill_discount_satang,
                restocking_fee_satang,
                subtotal_refund_satang: after_discount,
                tax_refund_satang,
                total_refund_satang: after_discount + tax_refund_satang,
            })
        }
        TaxMode::None => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_multi_uom_pack_and_cost_conversion_exact() {
        // 2.5 bundles of rebar (2_500 milli) * 10 bars/bundle (10_000 milli) = 25_000 milli (25 bars)
        assert_eq!(convert_sold_pack_to_base_milli(2_500, 10_000).unwrap(), 25_000);

        // 1 pallet = 40 bags (40_000 milli), pallet cost = 5,600 THB (5_600_000_000 micro-baht)
        // -> 140 THB/bag = 140_000_000 micro-baht
        assert_eq!(
            convert_pack_cost_to_base_unit_micro(5_600_000_000, 40_000).unwrap(),
            140_000_000
        );
    }

    #[test]
    fn test_floor_price_mac_and_margin_guard() {
        // MAC = 140 THB/bag (140_000_000 micro), min_margin = 5% (500 bps) -> min = 147 THB/bag (147_000_000 micro)
        // Selling a 40-bag pallet at 5,800 THB (580_000 satang) -> 145 THB/bag -> BELOW FLOOR!
        let (below, eff, min_req) =
            check_floor_price_against_mac(580_000, 40_000, 140_000_000, 500).unwrap();
        assert!(below);
        assert_eq!(eff, 145_000_000);
        assert_eq!(min_req, 147_000_000);

        // Selling pallet at 5,920 THB (592_000 satang) -> 148 THB/bag -> ALLOWED!
        let (below_ok, eff_ok, _) =
            check_floor_price_against_mac(592_000, 40_000, 140_000_000, 500).unwrap();
        assert!(!below_ok);
        assert_eq!(eff_ok, 148_000_000);
    }

    #[test]
    fn test_material_area_estimator_with_wastage_ceiling() {
        // 25.000 sqm + 10% wastage (1_000 bps) = 27.500 sqm; 1.440 sqm/box -> ceil(27.5 / 1.44) = 20 boxes!
        let est = estimate_packs_for_area(25_000, 1_000, 1_440).unwrap();
        assert_eq!(est.required_area_with_waste_milli, 27_500);
        assert_eq!(est.recommended_units_count, 20);
        assert_eq!(est.recommended_qty_milli, 20_000);
        assert_eq!(est.covered_area_milli, 28_800);
    }

    #[test]
    fn test_payload_weight_grams_no_overflow() {
        // 60 bags of cement (60_000 milli) * 50 kg/bag (50_000 g) = 3_000_000 g (3.00 tons)
        assert_eq!(compute_line_weight_grams(60_000, 50_000).unwrap(), 3_000_000);
    }

    #[test]
    fn test_prorated_return_refund_prevents_over_refund_on_discounted_order() {
        // Order merchandise subtotal = 10,000 THB (1_000_000 satang), order discount = 1,000 THB (100_000 satang = 10%)
        // Customer returns item worth 2,000 THB gross (200_000 satang), restocking fee = 50 THB (5_000 satang), VAT 7% INCLUSIVE:
        // Prorated discount = 200 THB (20_000 satang) -> net total refund = 200_000 - 20_000 - 5_000 = 175_000 satang (1,750 THB)
        let res = compute_prorated_return_refund(
            200_000,
            1_000_000,
            100_000,
            5_000,
            700,
            TaxMode::Inclusive,
        )
        .unwrap();
        assert_eq!(res.prorated_bill_discount_satang, 20_000);
        assert_eq!(res.total_refund_satang, 175_000);
        assert_eq!(res.tax_refund_satang, 11_449);
        assert_eq!(res.subtotal_refund_satang, 163_551);
    }
}
