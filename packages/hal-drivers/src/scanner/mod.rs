//! Physical Scancode Mapper & Dual-Mode Scale Barcode Parser (`SCANNER_HAL`)
//!
//! Solves:
//! 1. Thai Keyboard Layout Interference (`_-ๅ/-ภถุึคตจข` -> `8850123456789` via `KeyboardEvent.code`)
//! 2. Mixed-case 2D BOT Slip Mini-QR preservation (`shiftKey` + `Minus` -> `'_'`)
//! 3. Supermarket Scale Barcodes (Prefix `20`–`24` Weight-Embedded `MilliUnit` vs Prefix `25`–`29` Price-Embedded `Satang`)

use rube_shared_contracts::fixed_point::{round_div_i128, MilliUnit, Satang};
use rube_shared_contracts::hal_events::ScaleBarcodeMode;
use serde::{Deserialize, Serialize};

fn lookup_physical_code(code: &str) -> Option<(char, char)> {
    // (unshifted_ascii, shifted_ascii) covering all US-ANSI printable ASCII (32..=126)
    match code {
        "Digit0" => Some(('0', ')')),
        "Digit1" => Some(('1', '!')),
        "Digit2" => Some(('2', '@')),
        "Digit3" => Some(('3', '#')),
        "Digit4" => Some(('4', '$')),
        "Digit5" => Some(('5', '%')),
        "Digit6" => Some(('6', '^')),
        "Digit7" => Some(('7', '&')),
        "Digit8" => Some(('8', '*')),
        "Digit9" => Some(('9', '(')),
        "Numpad0" => Some(('0', '0')),
        "Numpad1" => Some(('1', '1')),
        "Numpad2" => Some(('2', '2')),
        "Numpad3" => Some(('3', '3')),
        "Numpad4" => Some(('4', '4')),
        "Numpad5" => Some(('5', '5')),
        "Numpad6" => Some(('6', '6')),
        "Numpad7" => Some(('7', '7')),
        "Numpad8" => Some(('8', '8')),
        "Numpad9" => Some(('9', '9')),
        "NumpadSubtract" => Some(('-', '-')),
        "NumpadAdd" => Some(('+', '+')),
        "NumpadMultiply" => Some(('*', '*')),
        "NumpadDivide" => Some(('/', '/')),
        "NumpadDecimal" => Some(('.', '.')),
        "NumpadEqual" => Some(('=', '=')),
        "Space" => Some((' ', ' ')),
        "Backquote" => Some(('`', '~')),
        "Minus" => Some(('-', '_')),
        "Equal" => Some(('=', '+')),
        "BracketLeft" => Some(('[', '{')),
        "BracketRight" => Some((']', '}')),
        "Backslash" | "IntlBackslash" => Some(('\\', '|')),
        "Semicolon" => Some((';', ':')),
        "Quote" => Some(('\'', '"')),
        "Comma" => Some((',', '<')),
        "Period" => Some(('.', '>')),
        "Slash" => Some(('/', '?')),
        "KeyA" => Some(('a', 'A')),
        "KeyB" => Some(('b', 'B')),
        "KeyC" => Some(('c', 'C')),
        "KeyD" => Some(('d', 'D')),
        "KeyE" => Some(('e', 'E')),
        "KeyF" => Some(('f', 'F')),
        "KeyG" => Some(('g', 'G')),
        "KeyH" => Some(('h', 'H')),
        "KeyI" => Some(('i', 'I')),
        "KeyJ" => Some(('j', 'J')),
        "KeyK" => Some(('k', 'K')),
        "KeyL" => Some(('l', 'L')),
        "KeyM" => Some(('m', 'M')),
        "KeyN" => Some(('n', 'N')),
        "KeyO" => Some(('o', 'O')),
        "KeyP" => Some(('p', 'P')),
        "KeyQ" => Some(('q', 'Q')),
        "KeyR" => Some(('r', 'R')),
        "KeyS" => Some(('s', 'S')),
        "KeyT" => Some(('t', 'T')),
        "KeyU" => Some(('u', 'U')),
        "KeyV" => Some(('v', 'V')),
        "KeyW" => Some(('w', 'W')),
        "KeyX" => Some(('x', 'X')),
        "KeyY" => Some(('y', 'Y')),
        "KeyZ" => Some(('z', 'Z')),
        _ => None,
    }
}

pub fn is_physical_barcode_key_code(code: &str) -> bool {
    lookup_physical_code(code).is_some()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum PhysicalKeyCodeEntry {
    Code(String),
    WithShift {
        code: String,
        #[serde(rename = "shiftKey", default)]
        shift_key: Option<bool>,
        #[serde(rename = "capsLock", default)]
        caps_lock: Option<bool>,
    },
}

impl PhysicalKeyCodeEntry {
    pub fn code_only(code: impl Into<String>) -> Self {
        Self::Code(code.into())
    }

    pub fn with_shift(code: impl Into<String>, shift_key: bool) -> Self {
        Self::WithShift {
            code: code.into(),
            shift_key: Some(shift_key),
            caps_lock: None,
        }
    }

    pub fn with_modifiers(code: impl Into<String>, shift_key: bool, caps_lock: bool) -> Self {
        Self::WithShift {
            code: code.into(),
            shift_key: Some(shift_key),
            caps_lock: Some(caps_lock),
        }
    }
}

/// Maps a sequence of physical `KeyboardEvent.code` values to an ASCII barcode/2D QR string,
/// completely immune to Windows Thai Kedmanee/Pattachote and Lao keyboard layouts across all ASCII 32..=126.
pub fn decode_physical_key_codes_to_barcode(codes: &[PhysicalKeyCodeEntry]) -> String {
    let mut result = String::with_capacity(codes.len());
    for entry in codes {
        let (code, shift_key, caps_lock) = match entry {
            PhysicalKeyCodeEntry::Code(c) => (c.as_str(), None, false),
            PhysicalKeyCodeEntry::WithShift {
                code,
                shift_key,
                caps_lock,
            } => (code.as_str(), *shift_key, caps_lock.unwrap_or(false)),
        };
        if code == "Enter" || code == "NumpadEnter" {
            break;
        }
        let Some((unshifted, shifted)) = lookup_physical_code(code) else {
            continue;
        };
        if code.starts_with("Key") {
            match shift_key {
                None => result.push(shifted), // Backward-compatible uppercase 1D barcode mode
                Some(shift) => {
                    let is_upper = shift ^ caps_lock;
                    result.push(if is_upper { shifted } else { unshifted });
                }
            }
        } else if shift_key == Some(true) {
            result.push(shifted);
        } else {
            result.push(unshifted);
        }
    }
    result
}

/// Convenience helper for plain `&str` code slices (1D barcode uppercase compatibility).
pub fn decode_physical_key_code_strs(codes: &[&str]) -> String {
    let entries: Vec<PhysicalKeyCodeEntry> = codes
        .iter()
        .map(|&c| PhysicalKeyCodeEntry::Code(c.to_string()))
        .collect();
    decode_physical_key_codes_to_barcode(&entries)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedScaleBarcode {
    pub is_scale_barcode: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mode: Option<ScaleBarcodeMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub prefix: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sku: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weight_milli_kg: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_price_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub computed_weight_milli_from_price: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub check_digit_valid: Option<bool>,
}

impl ParsedScaleBarcode {
    fn not_scale(check_digit_valid: Option<bool>) -> Self {
        Self {
            is_scale_barcode: false,
            mode: None,
            prefix: None,
            sku: None,
            weight_milli_kg: None,
            total_price_satang: None,
            computed_weight_milli_from_price: None,
            check_digit_valid,
        }
    }
}

/// Computes the standard GS1 EAN-13 Modulo-10 Check Digit from the first 12 digits.
pub fn compute_ean13_check_digit(first_12_digits: &str) -> Result<u8, String> {
    let b = first_12_digits.as_bytes();
    if b.len() != 12 || !b.iter().all(u8::is_ascii_digit) {
        return Err(format!(
            "E_INVALID_EAN13_PAYLOAD: expected 12 digits, got '{first_12_digits}'"
        ));
    }
    let mut sum: u32 = 0;
    for (idx, &ch) in b.iter().enumerate() {
        let digit = (ch - b'0') as u32;
        sum += if idx % 2 == 0 { digit } else { digit * 3 };
    }
    Ok(((10 - (sum % 10)) % 10) as u8)
}

/// Verifies a 13-digit EAN-13 barcode against its Modulo-10 Check Digit.
pub fn verify_ean13_check_digit(barcode_13: &str) -> bool {
    let b = barcode_13.as_bytes();
    if b.len() != 13 || !b.iter().all(u8::is_ascii_digit) {
        return false;
    }
    match compute_ean13_check_digit(&barcode_13[0..12]) {
        Ok(expected) => (b[12] - b'0') == expected,
        Err(_) => false,
    }
}

/// Extracts the 5-digit PLU key encoded into Scale EAN-13 barcodes (`PP IIIII VVVVV C`)
/// from an arbitrary SKU string (e.g., `'SKU-45'` -> `'00045'`, `'SKU-1234'` -> `'01234'`).
pub fn extract_scale_plu5_from_sku(sku_or_plu: &str) -> String {
    let digits: String = sku_or_plu.chars().filter(char::is_ascii_digit).collect();
    if digits.is_empty() {
        return String::new();
    }
    let tail = if digits.len() > 5 {
        &digits[digits.len() - 5..]
    } else {
        digits.as_str()
    };
    format!("{tail:0>5}")
}

/// Matches a catalog variant against the 5-digit PLU parsed from a Scale EAN-13 barcode
/// using strict PLU / padded SKU equality (never arbitrary mid-barcode substring `.contains()`).
pub fn matches_scale_barcode_plu(sku: &str, barcode: Option<&str>, parsed_plu5: &str) -> bool {
    if parsed_plu5.len() != 5 || !parsed_plu5.bytes().all(|b| b.is_ascii_digit()) {
        return false;
    }
    let clean_sku = sku.trim();
    if clean_sku == parsed_plu5 {
        return true;
    }
    if let Some(bc) = barcode.map(str::trim).filter(|s| !s.is_empty()) {
        if bc == parsed_plu5 {
            return true;
        }
        // Match explicit 13-digit scale barcode templates (`20..29` + 5-digit PLU)
        if bc.len() == 13
            && bc.bytes().all(|b| b.is_ascii_digit())
            && matches!(bc[0..2].parse::<u32>(), Ok(20..=29))
            && &bc[2..7] == parsed_plu5
        {
            return true;
        }
        // Match short internal PLU barcodes (<= 8 digits) ending with the exact 5-digit PLU
        if bc.len() <= 8 && bc.bytes().all(|b| b.is_ascii_digit()) && bc.ends_with(parsed_plu5) {
            return true;
        }
    }
    let derived = extract_scale_plu5_from_sku(clean_sku);
    !derived.is_empty() && derived == parsed_plu5
}

#[derive(Debug, Clone, Copy, Default)]
pub struct ParseScaleBarcodeOptions {
    pub enforce_check_digit: bool,
    pub price_embedded_multiplier: Option<i64>,
}

/// Parses 13-digit EAN-13 Supermarket Scale Barcodes (`PP IIIII VVVVV C`):
/// - Prefix `20`–`24`: `VVVVV` is Weight in Grams (`MilliUnit`, e.g., `01250` = 1.250 kg)
/// - Prefix `25`–`29`: `VVVVV` is Total Sticker Price scaled by `price_embedded_multiplier` minor units.
pub fn parse_scale_barcode_ean13(
    barcode: &str,
    unit_price_satang_per_kg: Option<Satang>,
    options: ParseScaleBarcodeOptions,
) -> ParsedScaleBarcode {
    let b = barcode.as_bytes();
    if b.len() != 13 || !b.iter().all(u8::is_ascii_digit) {
        return ParsedScaleBarcode::not_scale(None);
    }

    let check_digit_valid = verify_ean13_check_digit(barcode);
    if options.enforce_check_digit && !check_digit_valid {
        return ParsedScaleBarcode::not_scale(Some(false));
    }

    let prefix_num: u32 = barcode[0..2].parse().unwrap_or(0);
    if !(20..=29).contains(&prefix_num) {
        return ParsedScaleBarcode::not_scale(Some(check_digit_valid));
    }

    let prefix = barcode[0..2].to_string();
    let sku = barcode[2..7].to_string();
    let embedded_value: i64 = barcode[7..12].parse().unwrap_or(0);

    if (20..=24).contains(&prefix_num) {
        return ParsedScaleBarcode {
            is_scale_barcode: true,
            mode: Some(ScaleBarcodeMode::WeightEmbedded),
            prefix: Some(prefix),
            sku: Some(sku),
            weight_milli_kg: Some(embedded_value),
            total_price_satang: None,
            computed_weight_milli_from_price: None,
            check_digit_valid: Some(check_digit_valid),
        };
    }

    let multiplier = options
        .price_embedded_multiplier
        .filter(|&m| m > 0)
        .unwrap_or(1);
    let total_price_satang = embedded_value.saturating_mul(multiplier);
    let computed_weight_milli_from_price = unit_price_satang_per_kg
        .filter(|&p| p > 0)
        .and_then(|unit_p| {
            round_div_i128((total_price_satang as i128) * 1_000i128, unit_p as i128)
                .ok()
                .and_then(|v| i64::try_from(v).ok())
        });

    ParsedScaleBarcode {
        is_scale_barcode: true,
        mode: Some(ScaleBarcodeMode::PriceEmbedded),
        prefix: Some(prefix),
        sku: Some(sku),
        weight_milli_kg: None,
        total_price_satang: Some(total_price_satang),
        computed_weight_milli_from_price,
        check_digit_valid: Some(check_digit_valid),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_physical_keycode_thai_layout_immunity_and_2d_case() {
        let codes = [
            "Digit8", "Digit8", "Digit5", "Digit0", "Digit1", "Digit2", "Digit3", "Digit4",
            "Digit5", "Digit6", "Digit7", "Digit8", "Digit9", "Enter",
        ];
        assert_eq!(decode_physical_key_code_strs(&codes), "8850123456789");

        let bot_mixed = [
            PhysicalKeyCodeEntry::with_shift("KeyA", true),
            PhysicalKeyCodeEntry::with_shift("KeyB", false),
            PhysicalKeyCodeEntry::with_shift("Minus", true),
            PhysicalKeyCodeEntry::with_shift("Minus", false),
        ];
        assert_eq!(decode_physical_key_codes_to_barcode(&bot_mixed), "Ab_-");
    }

    #[test]
    fn test_scale_barcode_weight_and_price_modes() {
        let weight_12 = "201004501250";
        let cd = compute_ean13_check_digit(weight_12).unwrap();
        let full = format!("{weight_12}{cd}");
        let parsed = parse_scale_barcode_ean13(
            &full,
            None,
            ParseScaleBarcodeOptions {
                enforce_check_digit: true,
                price_embedded_multiplier: None,
            },
        );
        assert!(parsed.is_scale_barcode);
        assert_eq!(parsed.mode, Some(ScaleBarcodeMode::WeightEmbedded));
        assert_eq!(parsed.sku.as_deref(), Some("10045"));
        assert_eq!(parsed.weight_milli_kg, Some(1_250));

        let price_12 = "251004522500";
        let pcd = compute_ean13_check_digit(price_12).unwrap();
        let pfull = format!("{price_12}{pcd}");
        let parsed_p = parse_scale_barcode_ean13(
            &pfull,
            Some(18_000),
            ParseScaleBarcodeOptions {
                enforce_check_digit: true,
                price_embedded_multiplier: Some(1),
            },
        );
        assert!(parsed_p.is_scale_barcode);
        assert_eq!(parsed_p.mode, Some(ScaleBarcodeMode::PriceEmbedded));
        assert_eq!(parsed_p.total_price_satang, Some(22_500));
        assert_eq!(parsed_p.computed_weight_milli_from_price, Some(1_250));
    }
}
