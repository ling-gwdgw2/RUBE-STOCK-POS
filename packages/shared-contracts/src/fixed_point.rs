//! Fixed-Point Scaled Integer Types & 128-bit Safe Math (`fixed_point.rs`)
//!
//! Mirrors `packages/shared-contracts/src/fixed-point.ts` with 100% deterministic
//! integer arithmetic (`i64` storage, `i128` intermediate math, zero `f32`/`f64`).

use serde::{Deserialize, Serialize};
use thiserror::Error;

/// Stock & BOM recipe quantity in Milli-Units (× 10^3). E.g. 1.5 kg = 1_500.
pub type MilliUnit = i64;

/// Retail price & invoice amounts in Satang (× 10^2). E.g. 65.00 THB = 6_500.
pub type Satang = i64;

/// Unit cost & Moving Average Cost (MAC) in Micro-Baht (× 10^6). E.g. 0.0125 THB = 12_500.
pub type MicroBaht = i64;

/// Tax rates, discounts & wastage in Basis Points (× 10^4). E.g. 7.00% = 700.
pub type BasisPoints = i64;

pub const SCALE_MILLI: i128 = 1_000;
pub const SCALE_SATANG: i128 = 100;
pub const SCALE_MICRO_BAHT: i128 = 1_000_000;
pub const SCALE_BASIS_POINTS: i128 = 10_000;
pub const SATANG_TO_MICRO_BAHT: i128 = 10_000;
pub const JS_MAX_SAFE_INT: i64 = 9_007_199_254_740_991;
pub const JS_MIN_SAFE_INT: i64 = -9_007_199_254_740_991;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum FixedPointError {
    #[error("HTTP 400 {field} must be >= 0, got {value}")]
    NegativeNotAllowed { field: &'static str, value: i64 },
    #[error("HTTP 400 {field} must be > 0, got {value}")]
    PositiveRequired { field: &'static str, value: i64 },
    #[error("Division by zero in fixed-point arithmetic")]
    DivisionByZero,
    #[error("{context} overflow: {value} exceeds i64 bounds")]
    I64Overflow { context: &'static str, value: i128 },
    #[error("Invalid fixed-point numeric input: \"{0}\"")]
    InvalidDecimalInput(String),
    #[error("Unsupported decimal scale {0}; expected 2, 3, 4, or 6")]
    UnsupportedScale(u32),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TaxMode {
    None,
    Inclusive,
    Exclusive,
}

impl Default for TaxMode {
    fn default() -> Self {
        Self::Inclusive
    }
}

pub fn assert_non_negative_i64(value: i64, field: &'static str) -> Result<i64, FixedPointError> {
    if value < 0 {
        return Err(FixedPointError::NegativeNotAllowed { field, value });
    }
    Ok(value)
}

pub fn assert_positive_i64(value: i64, field: &'static str) -> Result<i64, FixedPointError> {
    if value <= 0 {
        return Err(FixedPointError::PositiveRequired { field, value });
    }
    Ok(value)
}

/// 128-bit Intermediate Round-Half-Away-From-Zero Division.
pub fn round_div_i128(numerator: i128, denominator: i128) -> Result<i128, FixedPointError> {
    if denominator == 0 {
        return Err(FixedPointError::DivisionByZero);
    }
    let sign: i128 = if (numerator < 0) != (denominator < 0) { -1 } else { 1 };
    let abs_num = numerator.unsigned_abs();
    let abs_den = denominator.unsigned_abs();
    let quotient = (abs_num + (abs_den / 2)) / abs_den;
    let q_i128 = i128::try_from(quotient).map_err(|_| FixedPointError::I64Overflow {
        context: "round_div_i128",
        value: numerator,
    })?;
    Ok(sign * q_i128)
}

pub fn to_safe_i64(value: i128, context: &'static str) -> Result<i64, FixedPointError> {
    i64::try_from(value).map_err(|_| FixedPointError::I64Overflow { context, value })
}

pub fn round_div_to_i64(
    numerator: i128,
    denominator: i128,
    context: &'static str,
) -> Result<i64, FixedPointError> {
    let q = round_div_i128(numerator, denominator)?;
    to_safe_i64(q, context)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoItemForCosting {
    pub id: String,
    pub received_qty_milli: MilliUnit,
    pub base_unit_cost_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AllocatedPoItemCost {
    pub id: String,
    pub base_value_micro_baht: i128,
    pub allocated_landed_cost_micro_baht: i128,
    pub effective_unit_cost_micro_baht: MicroBaht,
}

/// Exact Landed Cost Allocation via Largest Remainder Method (sum(L_i) == total_landed_satang * 10^4).
pub fn allocate_landed_cost_exact(
    items: &[PoItemForCosting],
    total_landed_cost_satang: Satang,
) -> Result<Vec<AllocatedPoItemCost>, FixedPointError> {
    assert_non_negative_i64(total_landed_cost_satang, "totalLandedCostSatang")?;
    let total_landed_micro = (total_landed_cost_satang as i128) * SATANG_TO_MICRO_BAHT;
    if items.is_empty() {
        return Ok(Vec::new());
    }

    struct Valuation<'a> {
        index: usize,
        item: &'a PoItemForCosting,
        q_rec: i128,
        c_base: i128,
        base_value_micro: i128,
        floor_share: i128,
        remainder: i128,
    }

    let mut valuations = Vec::with_capacity(items.len());
    for (index, item) in items.iter().enumerate() {
        assert_positive_i64(item.received_qty_milli, "receivedQtyMilli")?;
        assert_non_negative_i64(item.base_unit_cost_micro_baht, "baseUnitCostMicroBaht")?;
        let q_rec = item.received_qty_milli as i128;
        let c_base = item.base_unit_cost_micro_baht as i128;
        let base_value_micro = round_div_i128(q_rec * c_base, SCALE_MILLI)?;
        valuations.push(Valuation {
            index,
            item,
            q_rec,
            c_base,
            base_value_micro,
            floor_share: 0,
            remainder: 0,
        });
    }

    if total_landed_micro == 0 {
        return valuations
            .into_iter()
            .map(|v| {
                Ok(AllocatedPoItemCost {
                    id: v.item.id.clone(),
                    base_value_micro_baht: v.base_value_micro,
                    allocated_landed_cost_micro_baht: 0,
                    effective_unit_cost_micro_baht: to_safe_i64(v.c_base, "baseUnitCostMicroBaht")?,
                })
            })
            .collect();
    }

    let sum_base_value: i128 = valuations.iter().map(|v| v.base_value_micro).sum();
    let use_qty_weights = sum_base_value == 0;
    let weight_sum: i128 = if use_qty_weights {
        valuations.iter().map(|v| v.q_rec).sum()
    } else {
        sum_base_value
    };

    for v in &mut valuations {
        let weight = if use_qty_weights {
            v.q_rec
        } else {
            v.base_value_micro
        };
        let prod = total_landed_micro * weight;
        v.floor_share = prod / weight_sum;
        v.remainder = prod % weight_sum;
    }

    let sum_floor: i128 = valuations.iter().map(|v| v.floor_share).sum();
    let mut remainder_micro = total_landed_micro - sum_floor;

    let mut order: Vec<usize> = (0..valuations.len()).collect();
    order.sort_by(|&a, &b| {
        valuations[b]
            .remainder
            .cmp(&valuations[a].remainder)
            .then_with(|| valuations[a].index.cmp(&valuations[b].index))
    });

    for idx in order {
        if remainder_micro <= 0 {
            break;
        }
        valuations[idx].floor_share += 1;
        remainder_micro -= 1;
    }

    valuations
        .into_iter()
        .map(|v| {
            let unit_landed = round_div_i128(v.floor_share * SCALE_MILLI, v.q_rec)?;
            let eff = v.c_base + unit_landed;
            Ok(AllocatedPoItemCost {
                id: v.item.id.clone(),
                base_value_micro_baht: v.base_value_micro,
                allocated_landed_cost_micro_baht: v.floor_share,
                effective_unit_cost_micro_baht: to_safe_i64(eff, "effectiveUnitCostMicroBaht")?,
            })
        })
        .collect()
}

/// Moving Weighted Average Cost (MAC) with Negative/Zero Stock Guard (`q_curr <= 0` resets MAC).
pub fn compute_new_moving_average_cost(
    current_stock_milli: MilliUnit,
    current_avg_cost_micro_baht: MicroBaht,
    received_qty_milli: MilliUnit,
    received_unit_cost_micro_baht: MicroBaht,
) -> Result<MicroBaht, FixedPointError> {
    assert_positive_i64(received_qty_milli, "receivedQtyMilli")?;
    assert_non_negative_i64(received_unit_cost_micro_baht, "receivedUnitCostMicroBaht")?;

    if current_stock_milli <= 0 {
        return Ok(received_unit_cost_micro_baht);
    }

    let q_curr = current_stock_milli as i128;
    let c_curr = current_avg_cost_micro_baht as i128;
    let q_rec = received_qty_milli as i128;
    let c_rec = received_unit_cost_micro_baht as i128;

    let numerator = q_curr * c_curr + q_rec * c_rec;
    let denominator = q_curr + q_rec;
    round_div_to_i64(numerator, denominator, "compute_new_moving_average_cost")
}

/// VAT calculation (`NONE`, `INCLUSIVE`, `EXCLUSIVE`) using 128-bit integer division.
pub fn compute_vat_satang(
    net_amount_satang: Satang,
    tax_rate_basis_points: BasisPoints,
    tax_mode: TaxMode,
) -> Satang {
    if tax_mode == TaxMode::None || tax_rate_basis_points <= 0 || net_amount_satang <= 0 {
        return 0;
    }
    let net = net_amount_satang as i128;
    let rate = tax_rate_basis_points as i128;
    match tax_mode {
        TaxMode::None => 0,
        TaxMode::Inclusive => {
            round_div_to_i64(net * rate, SCALE_BASIS_POINTS + rate, "compute_vat_satang")
                .unwrap_or(0)
        }
        TaxMode::Exclusive => {
            round_div_to_i64(net * rate, SCALE_BASIS_POINTS, "compute_vat_satang").unwrap_or(0)
        }
    }
}

pub fn format_u128_with_commas(value: u128) -> String {
    let digits = value.to_string();
    let len = digits.len();
    if len <= 3 {
        return digits;
    }
    let mut out = String::with_capacity(len + len / 3);
    for (i, ch) in digits.bytes().enumerate() {
        if i > 0 && (len - i) % 3 == 0 {
            out.push(',');
        }
        out.push(ch as char);
    }
    out
}

pub fn format_i64_with_commas(value: i64) -> String {
    let sign = if value < 0 { "-" } else { "" };
    format!("{sign}{}", format_u128_with_commas(value.unsigned_abs() as u128))
}

pub fn format_milli_units_to_qty_string(milli: MilliUnit, unit_name: &str) -> String {
    let sign = if milli < 0 { "-" } else { "" };
    let abs = milli.unsigned_abs();
    let whole = abs / 1_000;
    let frac = abs % 1_000;
    if unit_name.is_empty() {
        format!("{sign}{whole}.{frac:03}")
    } else {
        format!("{sign}{whole}.{frac:03} {unit_name}")
    }
}

pub fn format_satang_to_thb_string(satang: Satang) -> String {
    let sign = if satang < 0 { "-" } else { "" };
    let abs = satang.unsigned_abs() as u128;
    let whole = abs / 100;
    let frac = abs % 100;
    format!("{sign}{}.{frac:02}", format_u128_with_commas(whole))
}

pub fn format_micro_baht_to_thb_string(micro_baht: MicroBaht) -> String {
    let sign = if micro_baht < 0 { "-" } else { "" };
    let abs = micro_baht.unsigned_abs() as i128;
    let scaled4 = round_div_i128(abs, 100).unwrap_or(0) as u128;
    let whole = scaled4 / 10_000;
    let frac = scaled4 % 10_000;
    format!("{sign}{}.{frac:04}", format_u128_with_commas(whole))
}

/// Exact string-to-scaled-integer parser (Zero IEEE-754 floating-point math).
pub fn parse_decimal_string_to_scaled_int(
    raw_input: &str,
    scale_decimals: u32,
) -> Result<i64, FixedPointError> {
    let scale_factor: i128 = match scale_decimals {
        2 => 100,
        3 => 1_000,
        4 => 10_000,
        6 => 1_000_000,
        other => return Err(FixedPointError::UnsupportedScale(other)),
    };

    let cleaned: String = raw_input.trim().chars().filter(|&c| c != ',').collect();
    if cleaned.is_empty() || cleaned == "-" || cleaned == "+" {
        return Ok(0);
    }

    let (sign, unsigned_str): (i128, &str) = if let Some(rest) = cleaned.strip_prefix('-') {
        (-1, rest)
    } else if let Some(rest) = cleaned.strip_prefix('+') {
        (1, rest)
    } else {
        (1, &cleaned)
    };

    let (int_part, raw_frac) = match unsigned_str.split_once('.') {
        Some((i, f)) => (i, f),
        None => (unsigned_str, ""),
    };

    if int_part.is_empty()
        || !int_part.bytes().all(|b| b.is_ascii_digit())
        || !raw_frac.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(FixedPointError::InvalidDecimalInput(raw_input.to_string()));
    }

    let int_val: i128 = int_part
        .parse()
        .map_err(|_| FixedPointError::InvalidDecimalInput(raw_input.to_string()))?;

    let sd = scale_decimals as usize;
    let mut padded = String::with_capacity(sd + 1);
    for ch in raw_frac.chars().take(sd + 1) {
        padded.push(ch);
    }
    while padded.len() < sd + 1 {
        padded.push('0');
    }

    let main_frac_str = &padded[..sd];
    let next_digit = padded.as_bytes()[sd] - b'0';
    let main_frac_val: i128 = if main_frac_str.is_empty() {
        0
    } else {
        main_frac_str
            .parse()
            .map_err(|_| FixedPointError::InvalidDecimalInput(raw_input.to_string()))?
    };

    let mut scaled_abs = int_val
        .checked_mul(scale_factor)
        .and_then(|v| v.checked_add(main_frac_val))
        .ok_or_else(|| FixedPointError::InvalidDecimalInput(raw_input.to_string()))?;

    if next_digit >= 5 {
        scaled_abs += 1;
    }

    to_safe_i64(sign * scaled_abs, "parse_decimal_string_to_scaled_int")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_decimal_and_formatting_parity() {
        assert_eq!(parse_decimal_string_to_scaled_int("65.50", 2).unwrap(), 6_550);
        assert_eq!(parse_decimal_string_to_scaled_int("1,250.5", 2).unwrap(), 125_050);
        assert_eq!(parse_decimal_string_to_scaled_int("-1.2505", 3).unwrap(), -1_251);
        assert_eq!(parse_decimal_string_to_scaled_int("0.0125", 6).unwrap(), 12_500);
        assert_eq!(format_satang_to_thb_string(125_050), "1,250.50");
        assert_eq!(format_micro_baht_to_thb_string(12_500), "0.0125");
        assert_eq!(format_milli_units_to_qty_string(1_500, "kg"), "1.500 kg");
    }

    #[test]
    fn test_vat_and_landed_cost_exactness() {
        assert_eq!(compute_vat_satang(10_700, 700, TaxMode::Inclusive), 700);
        assert_eq!(compute_vat_satang(10_000, 700, TaxMode::Exclusive), 700);
        assert_eq!(compute_vat_satang(10_000, 700, TaxMode::None), 0);

        let items = vec![
            PoItemForCosting {
                id: "A".into(),
                received_qty_milli: 1_000,
                base_unit_cost_micro_baht: 100_000_000,
            },
            PoItemForCosting {
                id: "B".into(),
                received_qty_milli: 2_000,
                base_unit_cost_micro_baht: 100_000_000,
            },
        ];
        let alloc = allocate_landed_cost_exact(&items, 100).unwrap();
        let sum_alloc: i128 = alloc.iter().map(|a| a.allocated_landed_cost_micro_baht).sum();
        assert_eq!(sum_alloc, 100 * SATANG_TO_MICRO_BAHT);
    }
}
