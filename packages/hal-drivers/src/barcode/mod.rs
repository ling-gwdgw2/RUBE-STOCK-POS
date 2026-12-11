//! Pure Offline 1D Barcode Encoders (`BARCODE_HAL`)
//!
//! Deterministic binary module generators:
//! - GS1 EAN-13 (95 modules + Modulo-10 check digit)
//! - GS1 EAN-8 (67 modules + Modulo-10 check digit)
//! - Code 128 Auto (Code C 2-digit compression + Code B printable ASCII 32..126 + Modulo-103)
//! - Dual-Mode Scale EAN-13 Label Builder (Prefix 20–24 Weight, Prefix 25–29 Price)

use crate::scanner::{compute_ean13_check_digit, verify_ean13_check_digit};
use rube_shared_contracts::barcode_printing::BarcodeSymbology;
use rube_shared_contracts::currency::CountryCode;
use rube_shared_contracts::fixed_point::{round_div_i128, MilliUnit, Satang};
use rube_shared_contracts::hal_events::ScaleBarcodeMode;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum Resolved1DBarcodeFormat {
    #[serde(rename = "EAN_13")]
    Ean13,
    #[serde(rename = "EAN_8")]
    Ean8,
    #[serde(rename = "CODE_128")]
    Code128,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeModuleEncoding {
    pub format: Resolved1DBarcodeFormat,
    pub normalized_value: String,
    pub display_digits: String,
    /// `1` = black bar, `0` = white space. Excludes leading/trailing quiet zones.
    pub modules: Vec<u8>,
    /// Same length as `modules`: `true` for EAN start/center/end guard bars.
    pub guard_mask: Vec<bool>,
    pub quiet_zone_modules: usize,
}

const EAN_L_CODES: [&str; 10] = [
    "0001101", "0011001", "0010011", "0111101", "0100011",
    "0110001", "0101111", "0111011", "0110111", "0001011",
];

const EAN_G_CODES: [&str; 10] = [
    "0100111", "0110011", "0011011", "0100001", "0011101",
    "0111001", "0000101", "0010001", "0001001", "0010111",
];

const EAN_R_CODES: [&str; 10] = [
    "1110010", "1100110", "1101100", "1000010", "1011100",
    "1001110", "1010000", "1000100", "1001000", "1110100",
];

const EAN13_PARITY_PATTERNS: [&str; 10] = [
    "LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG",
    "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL",
];

const CODE128_WIDTH_PATTERNS: [&str; 107] = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312", "132212", "221213",
    "221312", "231212", "112232", "122132", "122231", "113222", "123122", "123221", "223211", "221132",
    "221231", "213212", "223112", "312131", "311222", "321122", "321221", "312212", "322112", "322211",
    "212123", "212321", "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121", "313121", "211331",
    "231131", "213113", "213311", "213131", "311123", "311321", "331121", "312113", "312311", "332111",
    "314111", "221411", "431111", "111224", "111422", "121124", "121421", "141122", "141221", "112214",
    "112412", "122114", "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112", "421211", "212141",
    "214121", "412121", "111143", "111341", "131141", "114113", "114311", "411113", "411311", "113141",
    "114131", "311141", "411131", "211412", "211214", "211232", "2331112",
];

fn append_bit_string(
    bits: &str,
    is_guard: bool,
    modules_out: &mut Vec<u8>,
    guard_mask_out: &mut Vec<bool>,
) {
    for b in bits.bytes() {
        modules_out.push(if b == b'1' { 1 } else { 0 });
        guard_mask_out.push(is_guard);
    }
}

fn expand_width_pattern_to_bits(width_pattern: &str) -> String {
    let mut out = String::with_capacity(14);
    for (i, b) in width_pattern.bytes().enumerate() {
        let count = (b - b'0') as usize;
        let bit_char = if i % 2 == 0 { '1' } else { '0' };
        for _ in 0..count {
            out.push(bit_char);
        }
    }
    out
}

/// Computes the standard GS1 EAN-8 Modulo-10 check digit from the first 7 digits.
pub fn compute_ean8_check_digit(first_7_digits: &str) -> Result<u8, String> {
    let b = first_7_digits.as_bytes();
    if b.len() != 7 || !b.iter().all(u8::is_ascii_digit) {
        return Err(format!(
            "E_INVALID_EAN8_PAYLOAD: expected 7 digits, got '{first_7_digits}'"
        ));
    }
    let mut sum: u32 = 0;
    for (i, &ch) in b.iter().enumerate() {
        let digit = (ch - b'0') as u32;
        sum += if i % 2 == 0 { digit * 3 } else { digit };
    }
    Ok(((10 - (sum % 10)) % 10) as u8)
}

pub fn verify_ean8_check_digit(barcode_8: &str) -> bool {
    let b = barcode_8.as_bytes();
    if b.len() != 8 || !b.iter().all(u8::is_ascii_digit) {
        return false;
    }
    match compute_ean8_check_digit(&barcode_8[0..7]) {
        Ok(exp) => (b[7] - b'0') == exp,
        Err(_) => false,
    }
}

/// Encodes a 12- or 13-digit numeric value as a standard 95-module GS1 EAN-13 barcode.
pub fn encode_ean13_modules(raw: &str) -> Result<BarcodeModuleEncoding, String> {
    let digits = raw.trim();
    let b = digits.as_bytes();
    let normalized = if b.len() == 12 && b.iter().all(u8::is_ascii_digit) {
        format!("{digits}{}", compute_ean13_check_digit(digits)?)
    } else if b.len() == 13 && b.iter().all(u8::is_ascii_digit) {
        if !verify_ean13_check_digit(digits) {
            return Err(format!(
                "E_INVALID_EAN13_CHECKDIGIT: barcode '{digits}' failed GS1 Modulo-10 check digit"
            ));
        }
        digits.to_string()
    } else {
        return Err(format!(
            "E_INVALID_EAN13_LENGTH: expected 12 or 13 digits, got '{raw}'"
        ));
    };

    let nb = normalized.as_bytes();
    let first_digit = (nb[0] - b'0') as usize;
    let parity = EAN13_PARITY_PATTERNS[first_digit].as_bytes();
    let mut modules = Vec::with_capacity(95);
    let mut guard_mask = Vec::with_capacity(95);

    append_bit_string("101", true, &mut modules, &mut guard_mask);
    for i in 1..=6 {
        let d = (nb[i] - b'0') as usize;
        let pat = if parity[i - 1] == b'G' {
            EAN_G_CODES[d]
        } else {
            EAN_L_CODES[d]
        };
        append_bit_string(pat, false, &mut modules, &mut guard_mask);
    }
    append_bit_string("01010", true, &mut modules, &mut guard_mask);
    for i in 7..=12 {
        let d = (nb[i] - b'0') as usize;
        append_bit_string(EAN_R_CODES[d], false, &mut modules, &mut guard_mask);
    }
    append_bit_string("101", true, &mut modules, &mut guard_mask);

    Ok(BarcodeModuleEncoding {
        format: Resolved1DBarcodeFormat::Ean13,
        display_digits: normalized.clone(),
        normalized_value: normalized,
        modules,
        guard_mask,
        quiet_zone_modules: 11,
    })
}

/// Encodes a 7- or 8-digit numeric value as a standard 67-module GS1 EAN-8 barcode.
pub fn encode_ean8_modules(raw: &str) -> Result<BarcodeModuleEncoding, String> {
    let digits = raw.trim();
    let b = digits.as_bytes();
    let normalized = if b.len() == 7 && b.iter().all(u8::is_ascii_digit) {
        format!("{digits}{}", compute_ean8_check_digit(digits)?)
    } else if b.len() == 8 && b.iter().all(u8::is_ascii_digit) {
        if !verify_ean8_check_digit(digits) {
            return Err(format!(
                "E_INVALID_EAN8_CHECKDIGIT: barcode '{digits}' failed GS1 Modulo-10 check digit"
            ));
        }
        digits.to_string()
    } else {
        return Err(format!(
            "E_INVALID_EAN8_LENGTH: expected 7 or 8 digits, got '{raw}'"
        ));
    };

    let nb = normalized.as_bytes();
    let mut modules = Vec::with_capacity(67);
    let mut guard_mask = Vec::with_capacity(67);

    append_bit_string("101", true, &mut modules, &mut guard_mask);
    for i in 0..4 {
        let d = (nb[i] - b'0') as usize;
        append_bit_string(EAN_L_CODES[d], false, &mut modules, &mut guard_mask);
    }
    append_bit_string("01010", true, &mut modules, &mut guard_mask);
    for i in 4..8 {
        let d = (nb[i] - b'0') as usize;
        append_bit_string(EAN_R_CODES[d], false, &mut modules, &mut guard_mask);
    }
    append_bit_string("101", true, &mut modules, &mut guard_mask);

    Ok(BarcodeModuleEncoding {
        format: Resolved1DBarcodeFormat::Ean8,
        display_digits: normalized.clone(),
        normalized_value: normalized,
        modules,
        guard_mask,
        quiet_zone_modules: 7,
    })
}

fn count_leading_digits(bytes: &[u8], start_idx: usize) -> usize {
    let mut count = 0usize;
    for &b in &bytes[start_idx..] {
        if b.is_ascii_digit() {
            count += 1;
        } else {
            break;
        }
    }
    count
}

/// Encodes any printable ASCII string (`32..=126`) into Code 128 Auto (B + C subsets).
pub fn encode_code128_modules(raw_value: &str) -> Result<BarcodeModuleEncoding, String> {
    let trimmed = raw_value.trim();
    if trimmed.is_empty() {
        return Err("E_EMPTY_CODE128_VALUE: barcode value cannot be empty".to_string());
    }
    for ch in trimmed.chars() {
        let code = ch as u32;
        if !(32..=126).contains(&code) {
            return Err(format!(
                "E_INVALID_CODE128_CHAR: character '{ch}' is outside printable ASCII (32..126)"
            ));
        }
    }

    let bytes = trimmed.as_bytes();
    let mut symbol_codes: Vec<usize> = Vec::with_capacity(bytes.len() + 4);
    let mut idx = 0usize;
    let initial_digits = count_leading_digits(bytes, 0);
    let start_in_c = initial_digits >= 4 || (initial_digits >= 2 && initial_digits == bytes.len());
    let mut mode_c = start_in_c;
    symbol_codes.push(if mode_c { 105 } else { 104 });

    while idx < bytes.len() {
        if mode_c {
            let rem_digits = count_leading_digits(bytes, idx);
            if rem_digits >= 2 {
                let pair_val = ((bytes[idx] - b'0') as usize) * 10 + ((bytes[idx + 1] - b'0') as usize);
                symbol_codes.push(pair_val);
                idx += 2;
            } else {
                symbol_codes.push(100); // Switch to Code B
                mode_c = false;
            }
            continue;
        }

        let run_digits = count_leading_digits(bytes, idx);
        if run_digits >= 4 && run_digits % 2 == 0 {
            symbol_codes.push(99); // Switch to Code C
            mode_c = true;
            continue;
        }
        if run_digits >= 5 {
            symbol_codes.push((bytes[idx] - 32) as usize);
            idx += 1;
            symbol_codes.push(99);
            mode_c = true;
            continue;
        }

        symbol_codes.push((bytes[idx] - 32) as usize);
        idx += 1;
    }

    let mut checksum = symbol_codes[0];
    for (pos, &sym) in symbol_codes.iter().enumerate().skip(1) {
        checksum += sym * pos;
    }
    symbol_codes.push(checksum % 103);
    symbol_codes.push(106); // STOP

    let mut modules = Vec::with_capacity(symbol_codes.len() * 11 + 2);
    let mut guard_mask = Vec::with_capacity(symbol_codes.len() * 11 + 2);
    for sym in symbol_codes {
        let bit_str = expand_width_pattern_to_bits(CODE128_WIDTH_PATTERNS[sym]);
        append_bit_string(&bit_str, false, &mut modules, &mut guard_mask);
    }

    Ok(BarcodeModuleEncoding {
        format: Resolved1DBarcodeFormat::Code128,
        normalized_value: trimmed.to_string(),
        display_digits: trimmed.to_string(),
        modules,
        guard_mask,
        quiet_zone_modules: 10,
    })
}

/// Resolves a product barcode or SKU into an encoded 1D module pattern.
pub fn resolve_barcode_encoding(
    raw_value: &str,
    preferred_symbology: BarcodeSymbology,
) -> Result<BarcodeModuleEncoding, String> {
    let clean = raw_value.trim();
    if clean.is_empty() {
        return Err("E_EMPTY_BARCODE: no barcode or SKU provided".to_string());
    }
    match preferred_symbology {
        BarcodeSymbology::Ean13 => return encode_ean13_modules(clean),
        BarcodeSymbology::Ean8 => return encode_ean8_modules(clean),
        BarcodeSymbology::Code128 | BarcodeSymbology::QrCode => return encode_code128_modules(clean),
        BarcodeSymbology::Auto => {}
    }

    let b = clean.as_bytes();
    if b.len() == 13 && b.iter().all(u8::is_ascii_digit) && verify_ean13_check_digit(clean) {
        return encode_ean13_modules(clean);
    }
    if b.len() == 12 && b.iter().all(u8::is_ascii_digit) {
        return encode_ean13_modules(clean);
    }
    if b.len() == 8 && b.iter().all(u8::is_ascii_digit) && verify_ean8_check_digit(clean) {
        return encode_ean8_modules(clean);
    }

    encode_code128_modules(clean)
}

static INTERNAL_EAN13_SEQ: AtomicU64 = AtomicU64::new(0);

/// Returns the store's internal EAN-13 prefix by country (`TH`: `"885999"`, `LA`: `"029999"`).
pub const fn get_internal_ean13_prefix_for_country(country_code: CountryCode) -> &'static str {
    match country_code {
        CountryCode::La => "029999",
        CountryCode::Th => "885999",
    }
}

/// Generates a collision-free valid GS1 internal EAN-13 barcode with a true Modulo-10 check digit.
pub fn generate_valid_internal_ean13(
    existing_barcodes: Option<&HashSet<String>>,
    prefix: Option<&str>,
) -> String {
    let raw_prefix = prefix.unwrap_or("885999");
    let mut clean_prefix: String = raw_prefix
        .chars()
        .filter(char::is_ascii_digit)
        .take(6)
        .collect();
    while clean_prefix.len() < 6 {
        clean_prefix.push('9');
    }

    for attempt in 0u64..50 {
        let seq = INTERNAL_EAN13_SEQ.fetch_add(1, Ordering::Relaxed) % 1_000_000;
        let mut rnd = [0u8; 4];
        getrandom::getrandom(&mut rnd)
            .expect("OS CSPRNG failure while generating internal EAN-13 barcode");
        let rand_val = u32::from_le_bytes(rnd) as u64;
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let mixed = now_ms
            .wrapping_add(seq.wrapping_mul(7_919))
            .wrapping_add(rand_val % 1_000_000)
            .wrapping_add(attempt);
        let body = format!("{:06}", mixed % 1_000_000);
        let first12 = format!("{clean_prefix}{body}");
        let cd = compute_ean13_check_digit(&first12).unwrap_or(0);
        let candidate = format!("{first12}{cd}");
        if existing_barcodes.map(|s| !s.contains(&candidate)).unwrap_or(true) {
            return candidate;
        }
    }

    let seq = INTERNAL_EAN13_SEQ.fetch_add(1, Ordering::Relaxed) % 1_000_000;
    let first12 = format!("{clean_prefix}{seq:06}");
    let cd = compute_ean13_check_digit(&first12).unwrap_or(0);
    format!("{first12}{cd}")
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildScaleBarcodeInput {
    pub mode: ScaleBarcodeMode,
    pub sku_or_plu: String,
    pub weight_milli_kg: Option<MilliUnit>,
    pub total_price_satang: Option<Satang>,
    pub price_embedded_multiplier: Option<i64>,
    pub prefix: Option<String>,
}

/// Builds a valid 13-digit GS1 Scale EAN-13 barcode (`PP IIIII VVVVV C`) with Modulo-10 check digit.
pub fn build_scale_barcode_ean13(input: &BuildScaleBarcodeInput) -> Result<String, String> {
    let raw_digits: String = input
        .sku_or_plu
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    if raw_digits.is_empty() {
        return Err(format!(
            "E_INVALID_SCALE_PLU: SKU '{}' must contain at least 1 digit for Scale EAN-13",
            input.sku_or_plu
        ));
    }
    let tail = if raw_digits.len() > 5 {
        &raw_digits[raw_digits.len() - 5..]
    } else {
        raw_digits.as_str()
    };
    let plu_digits = format!("{tail:0>5}");

    let prefix = match input.prefix.as_deref() {
        Some(p) if p.len() == 2 && p.bytes().all(|b| b.is_ascii_digit()) => p.to_string(),
        _ => match input.mode {
            ScaleBarcodeMode::WeightEmbedded => "20".to_string(),
            ScaleBarcodeMode::PriceEmbedded => "25".to_string(),
        },
    };

    let embedded_value: i64 = match input.mode {
        ScaleBarcodeMode::WeightEmbedded => {
            let w = input.weight_milli_kg.unwrap_or(0);
            if !(1..=99_999).contains(&w) {
                return Err(format!(
                    "E_SCALE_WEIGHT_OUT_OF_RANGE: weightMilliKg ({w}) must be between 1 and 99999 (0.001–99.999 kg)"
                ));
            }
            w
        }
        ScaleBarcodeMode::PriceEmbedded => {
            let mult = input
                .price_embedded_multiplier
                .filter(|&m| m > 0)
                .unwrap_or(1);
            let total_satang = input.total_price_satang.unwrap_or(0).max(0);
            let units = round_div_i128(total_satang as i128, mult as i128)
                .map_err(|e| e.to_string())?;
            if !(1..=99_999).contains(&units) {
                return Err(format!(
                    "E_SCALE_PRICE_OUT_OF_RANGE: embedded price units ({units}) must be between 1 and 99999"
                ));
            }
            units as i64
        }
    };

    let first12 = format!("{prefix}{plu_digits}{embedded_value:05}");
    let cd = compute_ean13_check_digit(&first12)?;
    Ok(format!("{first12}{cd}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::scanner::{parse_scale_barcode_ean13, ParseScaleBarcodeOptions};

    #[test]
    fn test_ean13_ean8_and_code128_encoding_lengths() {
        let ean13 = encode_ean13_modules("885195235016").unwrap();
        assert_eq!(ean13.modules.len(), 95);
        assert_eq!(ean13.normalized_value.len(), 13);
        assert!(verify_ean13_check_digit(&ean13.normalized_value));

        let ean8 = encode_ean8_modules("9638507").unwrap();
        assert_eq!(ean8.modules.len(), 67);
        assert_eq!(ean8.normalized_value, "96385074");

        let c128 = encode_code128_modules("SKU-123456").unwrap();
        assert_eq!(c128.format, Resolved1DBarcodeFormat::Code128);
        assert!(!c128.modules.is_empty());
        assert_eq!(c128.modules.len() % 11, 2); // STOP symbol is 13 modules (11 + 2)
    }

    #[test]
    fn test_internal_ean13_and_scale_roundtrip() {
        let generated = generate_valid_internal_ean13(None, Some(get_internal_ean13_prefix_for_country(CountryCode::La)));
        assert!(generated.starts_with("029999"));
        assert!(verify_ean13_check_digit(&generated));

        let scale_bc = build_scale_barcode_ean13(&BuildScaleBarcodeInput {
            mode: ScaleBarcodeMode::WeightEmbedded,
            sku_or_plu: "SKU-45".to_string(),
            weight_milli_kg: Some(2_350),
            total_price_satang: None,
            price_embedded_multiplier: None,
            prefix: None,
        })
        .unwrap();
        let parsed = parse_scale_barcode_ean13(
            &scale_bc,
            None,
            ParseScaleBarcodeOptions {
                enforce_check_digit: true,
                price_embedded_multiplier: None,
            },
        );
        assert!(parsed.is_scale_barcode);
        assert_eq!(parsed.sku.as_deref(), Some("00045"));
        assert_eq!(parsed.weight_milli_kg, Some(2_350));
    }
}
