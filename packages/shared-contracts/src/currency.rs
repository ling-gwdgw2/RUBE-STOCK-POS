//! Multi-Country Fiscal, Currency & Cash-Rounding Core (`TH` | `LA`) (`currency.rs`)
//!
//! Mirrors `packages/shared-contracts/src/currency.ts` using pure integer arithmetic.

use crate::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, compute_vat_satang, format_i64_with_commas,
    format_micro_baht_to_thb_string, format_satang_to_thb_string,
    parse_decimal_string_to_scaled_int, round_div_i128, to_safe_i64, BasisPoints, FixedPointError,
    MicroBaht, Satang, TaxMode, SCALE_BASIS_POINTS,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum CountryCode {
    Th,
    La,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum CurrencyCode {
    Thb,
    Lak,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum ForeignTenderCurrencyCode {
    Thb,
    Usd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "UPPERCASE")]
pub enum CashTenderCurrencyCode {
    Lak,
    Thb,
    Usd,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum LocaleCode {
    Th,
    Lo,
    En,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LaoQrVerificationPolicy {
    StrictRef,
    VisualConfirmAllowed,
}

pub type CashRoundingStepMajor = i64; // 0 | 500 | 1000

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct FxRatesConfigDto {
    pub enabled: bool,
    pub thb_to_lak_rate: i64,
    pub usd_to_lak_rate: i64,
}

impl Default for FxRatesConfigDto {
    fn default() -> Self {
        Self {
            enabled: false,
            thb_to_lak_rate: 640,
            usd_to_lak_rate: 21_500,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FxCashTenderDetailDto {
    pub currency: ForeignTenderCurrencyCode,
    pub foreign_amount_satang: Satang,
    pub exchange_rate_whole_lak: i64,
    pub equivalent_base_satang: Satang,
    pub change_given_base_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShiftFxCashSummaryDto {
    pub fx_transactions_count: i64,
    pub thb_collected_satang: Satang,
    pub thb_equivalent_base_satang: Satang,
    pub usd_collected_satang: Satang,
    pub usd_equivalent_base_satang: Satang,
    pub total_foreign_equivalent_base_satang: Satang,
    pub expected_native_base_cash_in_drawer_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiscalConfigDto {
    pub country_code: CountryCode,
    pub currency_code: CurrencyCode,
    pub currency_symbol: String,
    pub currency_decimals: u8,
    pub ui_locale: LocaleCode,
    pub receipt_locale: LocaleCode,
    pub vat_rate_bps: BasisPoints,
    pub default_tax_mode: TaxMode,
    pub cash_rounding_step_major: CashRoundingStepMajor,
    pub scale_price_embedded_multiplier: i64,
    pub store_address: String,
    pub lao_qr_static_template: String,
    pub lao_qr_verification_policy: LaoQrVerificationPolicy,
    pub fx_rates: FxRatesConfigDto,
}

pub fn default_th_fiscal_config() -> FiscalConfigDto {
    FiscalConfigDto {
        country_code: CountryCode::Th,
        currency_code: CurrencyCode::Thb,
        currency_symbol: "฿".to_string(),
        currency_decimals: 2,
        ui_locale: LocaleCode::Th,
        receipt_locale: LocaleCode::Th,
        vat_rate_bps: 700,
        default_tax_mode: TaxMode::Inclusive,
        cash_rounding_step_major: 0,
        scale_price_embedded_multiplier: 1,
        store_address: String::new(),
        lao_qr_static_template: String::new(),
        lao_qr_verification_policy: LaoQrVerificationPolicy::StrictRef,
        fx_rates: FxRatesConfigDto::default(),
    }
}

pub fn default_la_fiscal_config() -> FiscalConfigDto {
    FiscalConfigDto {
        country_code: CountryCode::La,
        currency_code: CurrencyCode::Lak,
        currency_symbol: "₭".to_string(),
        currency_decimals: 0,
        ui_locale: LocaleCode::Lo,
        receipt_locale: LocaleCode::Lo,
        vat_rate_bps: 1_000,
        default_tax_mode: TaxMode::Inclusive,
        cash_rounding_step_major: 0,
        scale_price_embedded_multiplier: 10_000,
        store_address: String::new(),
        lao_qr_static_template: String::new(),
        lao_qr_verification_policy: LaoQrVerificationPolicy::StrictRef,
        fx_rates: FxRatesConfigDto::default(),
    }
}

pub fn normalize_country_code(raw: &str) -> CountryCode {
    if raw.trim().eq_ignore_ascii_case("LA") {
        CountryCode::La
    } else {
        CountryCode::Th
    }
}

pub fn get_default_opening_cash_satang_for_country(country_code: CountryCode) -> Satang {
    match country_code {
        CountryCode::La => 50_000_000,
        CountryCode::Th => 100_000,
    }
}

pub fn get_store_timezone(country_code: CountryCode) -> &'static str {
    match country_code {
        CountryCode::La => "Asia/Vientiane",
        CountryCode::Th => "Asia/Bangkok",
    }
}

pub fn normalize_currency_code(raw: &str, country_code: CountryCode) -> CurrencyCode {
    let up = raw.trim().to_ascii_uppercase();
    if up == "LAK" {
        CurrencyCode::Lak
    } else if up == "THB" {
        CurrencyCode::Thb
    } else {
        match country_code {
            CountryCode::La => CurrencyCode::Lak,
            CountryCode::Th => CurrencyCode::Thb,
        }
    }
}

pub fn normalize_locale_code(raw: &str, fallback: LocaleCode) -> LocaleCode {
    let low = raw.trim().to_ascii_lowercase();
    match low.as_str() {
        "lo" | "lo-la" => LocaleCode::Lo,
        "en" | "en-us" | "en-gb" => LocaleCode::En,
        "th" | "th-th" => LocaleCode::Th,
        _ => fallback,
    }
}

pub fn normalize_cash_rounding_step_major(raw: i64) -> CashRoundingStepMajor {
    match raw {
        500 => 500,
        1000 => 1000,
        _ => 0,
    }
}

pub fn normalize_lao_qr_verification_policy(raw: &str) -> LaoQrVerificationPolicy {
    if raw.trim().eq_ignore_ascii_case("VISUAL_CONFIRM_ALLOWED") {
        LaoQrVerificationPolicy::VisualConfirmAllowed
    } else {
        LaoQrVerificationPolicy::StrictRef
    }
}

pub fn normalize_scale_price_embedded_multiplier(raw: i64, country_code: CountryCode) -> i64 {
    if matches!(raw, 1 | 100 | 10_000 | 100_000) {
        raw
    } else if country_code == CountryCode::La {
        10_000
    } else {
        1
    }
}

pub fn get_currency_symbol(currency_code: CurrencyCode) -> &'static str {
    match currency_code {
        CurrencyCode::Lak => "₭",
        CurrencyCode::Thb => "฿",
    }
}

pub fn get_currency_decimals(currency_code: CurrencyCode) -> u8 {
    match currency_code {
        CurrencyCode::Lak => 0,
        CurrencyCode::Thb => 2,
    }
}

pub fn round_minor_to_currency_unit(minor_satang: Satang, currency_code: CurrencyCode) -> Satang {
    if currency_code != CurrencyCode::Lak {
        return minor_satang;
    }
    let whole_major = round_div_i128(minor_satang as i128, 100).unwrap_or(0);
    to_safe_i64(whole_major * 100, "round_minor_to_currency_unit").unwrap_or(minor_satang)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFinancialComputationInput {
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    pub vat_rate_bps: BasisPoints,
    pub tax_mode: TaxMode,
    pub currency_code: CurrencyCode,
    #[serde(default)]
    pub apply_cash_rounding: bool,
    #[serde(default)]
    pub cash_rounding_step_major: CashRoundingStepMajor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFinancialComputationResult {
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    pub effective_discount_satang: Satang,
    pub cash_rounding_discount_satang: Satang,
    pub net_before_tax_satang: Satang,
    pub tax_satang: Satang,
    pub raw_total_satang: Satang,
    pub total_satang: Satang,
}

pub fn compute_order_financial_totals(
    input: &OrderFinancialComputationInput,
) -> OrderFinancialComputationResult {
    let subtotal_satang = round_minor_to_currency_unit(input.subtotal_satang, input.currency_code).max(0);
    let base_discount_satang = round_minor_to_currency_unit(input.discount_satang, input.currency_code)
        .max(0)
        .min(subtotal_satang);
    let after_discount = (subtotal_satang - base_discount_satang).max(0);
    let effective_vat_bps = input.vat_rate_bps.max(0);

    let raw_tax = compute_vat_satang(after_discount, effective_vat_bps, input.tax_mode);
    let tax_satang = round_minor_to_currency_unit(raw_tax, input.currency_code);
    let net_before_tax_satang = if input.tax_mode == TaxMode::Inclusive {
        (after_discount - tax_satang).max(0)
    } else {
        after_discount
    };
    let raw_total_satang = if input.tax_mode == TaxMode::Exclusive {
        after_discount + tax_satang
    } else {
        after_discount
    };

    let step_major = normalize_cash_rounding_step_major(input.cash_rounding_step_major);
    let should_round_cash = input.apply_cash_rounding
        && input.currency_code == CurrencyCode::Lak
        && step_major > 0
        && raw_total_satang > 0;

    if !should_round_cash {
        return OrderFinancialComputationResult {
            subtotal_satang,
            discount_satang: base_discount_satang,
            effective_discount_satang: base_discount_satang,
            cash_rounding_discount_satang: 0,
            net_before_tax_satang,
            tax_satang,
            raw_total_satang,
            total_satang: raw_total_satang,
        };
    }

    let step_minor = (step_major as i128) * 100;
    let raw_total_big = raw_total_satang as i128;
    if raw_total_big < step_minor {
        return OrderFinancialComputationResult {
            subtotal_satang,
            discount_satang: base_discount_satang,
            effective_discount_satang: base_discount_satang,
            cash_rounding_discount_satang: 0,
            net_before_tax_satang,
            tax_satang,
            raw_total_satang,
            total_satang: raw_total_satang,
        };
    }

    let remainder_minor = raw_total_big % step_minor;
    if remainder_minor == 0 {
        return OrderFinancialComputationResult {
            subtotal_satang,
            discount_satang: base_discount_satang,
            effective_discount_satang: base_discount_satang,
            cash_rounding_discount_satang: 0,
            net_before_tax_satang,
            tax_satang,
            raw_total_satang,
            total_satang: raw_total_satang,
        };
    }

    let rounded_total_satang = (raw_total_big - remainder_minor) as Satang;
    let cash_rounding_discount_satang = raw_total_satang - rounded_total_satang;

    if input.tax_mode == TaxMode::Exclusive && effective_vat_bps > 0 {
        let rate_big = effective_vat_bps as i128;
        let derived_net_raw = round_div_i128(
            (rounded_total_satang as i128) * SCALE_BASIS_POINTS,
            SCALE_BASIS_POINTS + rate_big,
        )
        .unwrap_or(0) as Satang;
        let derived_net = round_minor_to_currency_unit(derived_net_raw, input.currency_code);
        let derived_tax = (rounded_total_satang - derived_net).max(0);
        let effective_discount_satang = base_discount_satang.max(subtotal_satang - derived_net);
        return OrderFinancialComputationResult {
            subtotal_satang,
            discount_satang: base_discount_satang,
            effective_discount_satang,
            cash_rounding_discount_satang,
            net_before_tax_satang: derived_net,
            tax_satang: derived_tax,
            raw_total_satang,
            total_satang: rounded_total_satang,
        };
    }

    let effective_discount_satang = (base_discount_satang + cash_rounding_discount_satang).min(subtotal_satang);
    let adjusted_after_discount = (subtotal_satang - effective_discount_satang).max(0);
    let adjusted_tax = round_minor_to_currency_unit(
        compute_vat_satang(adjusted_after_discount, effective_vat_bps, input.tax_mode),
        input.currency_code,
    );
    let adjusted_net = if input.tax_mode == TaxMode::Inclusive {
        (adjusted_after_discount - adjusted_tax).max(0)
    } else {
        adjusted_after_discount
    };

    OrderFinancialComputationResult {
        subtotal_satang,
        discount_satang: base_discount_satang,
        effective_discount_satang,
        cash_rounding_discount_satang,
        net_before_tax_satang: adjusted_net,
        tax_satang: adjusted_tax,
        raw_total_satang,
        total_satang: adjusted_after_discount,
    }
}

pub fn format_minor_amount_plain(minor_satang: Satang, currency_code: CurrencyCode) -> String {
    if currency_code == CurrencyCode::Lak {
        let rounded_major = round_div_i128(minor_satang as i128, 100).unwrap_or(0) as i64;
        return format_i64_with_commas(rounded_major);
    }
    format_satang_to_thb_string(minor_satang)
}

pub fn format_money(minor_satang: Satang, currency_code: CurrencyCode) -> String {
    if currency_code == CurrencyCode::Lak {
        let rounded_major = round_div_i128(minor_satang as i128, 100).unwrap_or(0) as i64;
        let sign = if rounded_major < 0 { "-" } else { "" };
        return format!("{sign}{} ₭", format_i64_with_commas(rounded_major.abs()));
    }
    let sign = if minor_satang < 0 { "-" } else { "" };
    format!(
        "{sign}฿{}",
        format_satang_to_thb_string(minor_satang.saturating_abs())
    )
}

pub fn format_micro_unit_cost(micro_units: MicroBaht, currency_code: CurrencyCode) -> String {
    if currency_code == CurrencyCode::Lak {
        let sign = if micro_units < 0 { "-" } else { "" };
        let abs = micro_units.unsigned_abs() as i128;
        let scaled2 = round_div_i128(abs, 10_000).unwrap_or(0) as i64;
        let whole = scaled2 / 100;
        let frac = scaled2 % 100;
        if frac == 0 {
            return format!("{sign}{} ₭", format_i64_with_commas(whole));
        }
        return format!("{sign}{}.{frac:02} ₭", format_i64_with_commas(whole));
    }
    let sign = if micro_units < 0 { "-" } else { "" };
    format!(
        "{sign}฿{}",
        format_micro_baht_to_thb_string(micro_units.saturating_abs())
    )
}

pub fn parse_money_input_to_minor(
    raw_input: &str,
    currency_code: CurrencyCode,
) -> Result<Satang, FixedPointError> {
    let parsed_minor = parse_decimal_string_to_scaled_int(raw_input, 2)?;
    Ok(round_minor_to_currency_unit(parsed_minor, currency_code))
}

pub fn format_vat_rate_percent(vat_rate_bps: BasisPoints) -> String {
    let abs = vat_rate_bps.max(0);
    let whole = abs / 100;
    let rem = abs % 100;
    if rem == 0 {
        whole.to_string()
    } else {
        let frac = format!("{rem:02}").trim_end_matches('0').to_string();
        format!("{whole}.{frac}")
    }
}

pub fn normalize_fx_rates_config(
    raw: Option<&FxRatesConfigDto>,
    country_code: CountryCode,
) -> FxRatesConfigDto {
    let mut cfg = FxRatesConfigDto::default();
    if let Some(src) = raw {
        if src.thb_to_lak_rate >= 1 && src.thb_to_lak_rate <= 10_000_000 {
            cfg.thb_to_lak_rate = src.thb_to_lak_rate;
        }
        if src.usd_to_lak_rate >= 1 && src.usd_to_lak_rate <= 100_000_000 {
            cfg.usd_to_lak_rate = src.usd_to_lak_rate;
        }
        cfg.enabled = country_code == CountryCode::La && src.enabled;
    }
    if country_code != CountryCode::La {
        cfg.enabled = false;
    }
    cfg
}

pub fn foreign_minor_to_base_lak_minor(
    foreign_minor: Satang,
    rate_whole_lak_per_unit: i64,
) -> Result<Satang, FixedPointError> {
    assert_non_negative_i64(foreign_minor, "foreignMinor")?;
    assert_positive_i64(rate_whole_lak_per_unit, "rateWholeLakPerUnit")?;
    if foreign_minor == 0 {
        return Ok(0);
    }
    let whole_lak = round_div_i128((foreign_minor as i128) * (rate_whole_lak_per_unit as i128), 100)?;
    to_safe_i64(whole_lak * 100, "foreign_minor_to_base_lak_minor")
}

pub fn base_lak_minor_to_required_foreign_minor(
    lak_minor: Satang,
    rate_whole_lak_per_unit: i64,
) -> Result<Satang, FixedPointError> {
    assert_positive_i64(rate_whole_lak_per_unit, "rateWholeLakPerUnit")?;
    if lak_minor <= 0 {
        return Ok(0);
    }
    let lak_whole = ((lak_minor as i128) + 99) / 100;
    let rate = rate_whole_lak_per_unit as i128;
    let foreign_minor = (lak_whole * 100 + rate - 1) / rate;
    to_safe_i64(foreign_minor, "base_lak_minor_to_required_foreign_minor")
}

pub fn format_foreign_money(minor_satang: Satang, currency: CashTenderCurrencyCode) -> String {
    match currency {
        CashTenderCurrencyCode::Lak => format_money(minor_satang, CurrencyCode::Lak),
        CashTenderCurrencyCode::Thb => format_money(minor_satang, CurrencyCode::Thb),
        CashTenderCurrencyCode::Usd => {
            let sign = if minor_satang < 0 { "-" } else { "" };
            format!(
                "{sign}${}",
                format_satang_to_thb_string(minor_satang.saturating_abs())
            )
        }
    }
}

/// Converts a store-local `YYYY-MM-DD` date bound into UTC ISO-8601 (`+07:00` ICT/LA -> UTC).
/// Uses pure integer calendar math (`Howard Hinnant civil-from-days`) — zero external chrono bloat.
pub fn local_date_bound_to_utc_iso(date_yyyy_mm_dd: &str, is_end_bound: bool) -> Option<String> {
    let parts: Vec<&str> = date_yyyy_mm_dd.trim().split('-').collect();
    if parts.len() != 3 {
        return None;
    }
    let year: i64 = parts[0].parse().ok()?;
    let month: u32 = parts[1].parse().ok()?;
    let day: u32 = parts[2].parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
        return None;
    }

    let (hh, mm, ss, ms, offset_sec): (i64, i64, i64, i64, i64) = if is_end_bound {
        (23, 59, 59, 999, 7 * 3600)
    } else {
        (0, 0, 0, 0, 7 * 3600)
    };
    let days = days_from_civil(year, month, day);
    let local_sec = days * 86_400 + hh * 3600 + mm * 60 + ss;
    let utc_sec = local_sec - offset_sec;
    let utc_days = utc_sec.div_euclid(86_400);
    let rem_sec = utc_sec.rem_euclid(86_400);
    let (uy, um, ud) = civil_from_days(utc_days);
    let uh = rem_sec / 3600;
    let umi = (rem_sec % 3600) / 60;
    let us = rem_sec % 60;
    Some(format!(
        "{uy:04}-{um:02}-{ud:02}T{uh:02}:{umi:02}:{us:02}.{ms:03}Z"
    ))
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_i = m as i64;
    let doy = (153 * (m_i + if m_i > 2 { -3 } else { 9 }) + 2) / 5 + (d as i64) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = mp + if mp < 10 { 3 } else { -9 };
    let final_y = y + if m <= 2 { 1 } else { 0 };
    (final_y, m as u32, d as u32)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lao_cash_rounding_and_fx_math() {
        let res = compute_order_financial_totals(&OrderFinancialComputationInput {
            subtotal_satang: 3_575_000, // 35,750 LAK
            discount_satang: 0,
            vat_rate_bps: 1_000,
            tax_mode: TaxMode::Inclusive,
            currency_code: CurrencyCode::Lak,
            apply_cash_rounding: true,
            cash_rounding_step_major: 500,
        });
        assert_eq!(res.total_satang, 3_550_000); // 35,500 LAK
        assert_eq!(res.cash_rounding_discount_satang, 25_000); // 250 LAK
        assert_eq!(res.net_before_tax_satang + res.tax_satang, res.total_satang);

        // 100.00 THB @ 640 LAK = 64,000 LAK (6,400,000 minor units)
        assert_eq!(foreign_minor_to_base_lak_minor(10_000, 640).unwrap(), 6_400_000);
        assert_eq!(format_money(3_500_000, CurrencyCode::Lak), "35,000 ₭");
        assert_eq!(format_money(12_550, CurrencyCode::Thb), "฿125.50");
        assert_eq!(
            local_date_bound_to_utc_iso("2026-11-05", false).as_deref(),
            Some("2026-11-04T17:00:00.000Z")
        );
    }
}
