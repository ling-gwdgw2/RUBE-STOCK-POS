//! Staff Mobile Barcode Scanner & Draft Intake Shared Contracts (`staff_scanner.rs`)

use crate::fixed_point::{MicroBaht, MilliUnit, Satang};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::net::{Ipv4Addr, Ipv6Addr};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum StaffProductDraftMode {
    Create,
    Update,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum StaffProductDraftStatus {
    Pending,
    Approved,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BarcodeLookupTier {
    LocalStore,
    OfflineMaster,
    OpenFoodFacts,
    NotFound,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum StaffDraftLookupSource {
    LocalStore,
    OfflineMaster,
    OpenFoodFacts,
    Manual,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerConfigDto {
    pub enabled: bool,
    pub port: u16,
    pub use_https: bool,
    pub custom_host_override: String,
    pub enable_online_open_food_facts_lookup: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_outlet_id: Option<String>,
}

impl Default for StaffScannerConfigDto {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 4175,
            use_https: true,
            custom_host_override: String::new(),
            enable_online_open_food_facts_lookup: false,
            default_outlet_id: Some("OUTLET-HQ".to_string()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerRuntimeStatusDto {
    pub running: bool,
    pub protocol: String,
    pub port: u16,
    pub detected_lan_ipv4s: Vec<String>,
    pub active_host: String,
    pub base_url: String,
    pub pairing_code: String,
    pub pairing_qr_url: String,
    pub cert_fingerprint_sha256: Option<String>,
    pub paired_devices_count: usize,
    pub pending_drafts_count: usize,
    pub master_dictionary_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffPairedDeviceDto {
    pub device_id: String,
    pub device_name: String,
    pub paired_at_iso: String,
    pub last_seen_at_iso: String,
    pub drafts_submitted_count: i64,
    pub revoked: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffDraftMatchedUomPackDto {
    pub id: String,
    pub uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub barcode: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub retail_price_satang: Option<Satang>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffProductDraftDto {
    pub draft_id: String,
    pub outlet_id: String,
    pub mode: StaffProductDraftMode,
    pub existing_variant_id: Option<String>,
    pub barcode: String,
    pub sku: String,
    pub item_name: String,
    pub category_id: Option<String>,
    pub category_name: String,
    pub unit_name: String,
    pub price_satang: Satang,
    pub cost_micro_baht: MicroBaht,
    pub receive_qty_milli: MilliUnit,
    pub notes: String,
    pub image_data_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub draft_image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approved_image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_uom_pack: Option<StaffDraftMatchedUomPackDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_submission_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duplicate_pending_barcode: Option<bool>,
    pub lookup_source: StaffDraftLookupSource,
    pub submitted_by_device_id: String,
    pub submitted_by_device_name: String,
    pub submitted_by_staff_name: String,
    pub status: StaffProductDraftStatus,
    pub created_at_iso: String,
    pub updated_at_iso: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviewed_by_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reviewed_at_iso: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejection_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub approved_variant_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfflineMasterCatalogEntryDto {
    pub barcode: String,
    pub item_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_hint: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLookupExistingVariantDto {
    pub id: String,
    pub sku: String,
    pub barcode: String,
    pub item_name: String,
    pub category_id: Option<String>,
    pub category_name: String,
    pub unit_name: String,
    pub price_satang: Satang,
    pub cost_micro_baht: MicroBaht,
    pub in_stock_milli: MilliUnit,
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLookupSuggestionDto {
    pub item_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantity_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_hint: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_url: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLookupMatchedUomPackDto {
    pub id: String,
    pub uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub barcode: String,
    pub retail_price_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLookupResultDto {
    pub barcode: String,
    pub tier: BarcodeLookupTier,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub existing_variant: Option<BarcodeLookupExistingVariantDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matched_uom_pack: Option<BarcodeLookupMatchedUomPackDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<BarcodeLookupSuggestionDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerStatePayloadDto {
    pub config: StaffScannerConfigDto,
    pub status: StaffScannerRuntimeStatusDto,
    pub devices: Vec<StaffPairedDeviceDto>,
    pub drafts: Vec<StaffProductDraftDto>,
    pub pending_count: usize,
    pub master_dictionary_count: usize,
}

fn is_valid_rfc1123_hostname(raw: &str) -> bool {
    let host = raw.to_ascii_lowercase();
    let host = host.trim_end_matches('.');
    if host.is_empty() || host.len() > 253 {
        return false;
    }
    host.split('.').all(|label| {
        !label.is_empty()
            && label.len() <= 63
            && label.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && label.as_bytes().last().is_some_and(u8::is_ascii_alphanumeric)
            && label
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
    })
}

pub fn sanitize_staff_scanner_host_override(raw: &str) -> String {
    let mut host: String = raw.trim().chars().take(256).collect();
    if host.is_empty() {
        return String::new();
    }
    if host.len() >= 8 && host[..8].eq_ignore_ascii_case("https://") {
        host = host[8..].to_string();
    } else if host.len() >= 7 && host[..7].eq_ignore_ascii_case("http://") {
        host = host[7..].to_string();
    }
    if let Some(idx) = host.find(['/', '?', '#']) {
        host.truncate(idx);
    }
    let mut host = host.trim().to_string();
    if host.is_empty() {
        return String::new();
    }

    if host.starts_with('[') {
        if let Some(close) = host.find(']') {
            let inner = host[1..close].trim();
            if inner.parse::<Ipv6Addr>().is_ok() {
                return inner.to_ascii_lowercase();
            }
        }
        return String::new();
    }

    if let (Some(first), Some(last)) = (host.find(':'), host.rfind(':')) {
        if first > 0 && first == last {
            host = host[..first].trim().to_string();
        }
    }

    if host.parse::<Ipv4Addr>().is_ok() {
        return host;
    }
    if host.parse::<Ipv6Addr>().is_ok() {
        return host.to_ascii_lowercase();
    }
    let norm = host.to_ascii_lowercase().trim_end_matches('.').to_string();
    if is_valid_rfc1123_hostname(&norm) {
        norm.chars().take(128).collect()
    } else {
        String::new()
    }
}

pub fn normalize_staff_scanner_config(raw: Option<&StaffScannerConfigDto>) -> StaffScannerConfigDto {
    let Some(src) = raw else {
        return StaffScannerConfigDto::default();
    };
    let port = if src.port >= 1024 && src.port != 4173 && src.port != 4174 {
        src.port
    } else {
        4175
    };
    let outlet = src
        .default_outlet_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("OUTLET-HQ")
        .chars()
        .take(64)
        .collect();
    StaffScannerConfigDto {
        enabled: src.enabled,
        port,
        use_https: src.use_https,
        custom_host_override: sanitize_staff_scanner_host_override(&src.custom_host_override),
        enable_online_open_food_facts_lookup: src.enable_online_open_food_facts_lookup,
        default_outlet_id: Some(outlet),
    }
}

pub fn normalize_barcode_key(raw: &str) -> String {
    raw.trim()
        .chars()
        .filter(|c| !c.is_whitespace())
        .take(64)
        .collect()
}

fn detect_csv_delimiter(csv_text: &str) -> char {
    let mut comma = 0usize;
    let mut semi = 0usize;
    let mut tab = 0usize;
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut lines_seen = 0usize;
    let chars: Vec<char> = csv_text.chars().collect();
    let mut i = 0usize;
    while i < chars.len() && lines_seen < 5 {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    i += 1;
                } else {
                    in_quotes = false;
                }
            }
            i += 1;
            continue;
        }
        if at_field_start && ch == '"' {
            in_quotes = true;
            at_field_start = false;
        } else if ch == ',' {
            comma += 1;
            at_field_start = true;
        } else if ch == ';' {
            semi += 1;
            at_field_start = true;
        } else if ch == '\t' {
            tab += 1;
            at_field_start = true;
        } else if ch == '\n' {
            lines_seen += 1;
            at_field_start = true;
        } else if ch != ' ' && ch != '\r' {
            at_field_start = false;
        }
        i += 1;
    }
    if semi > comma && semi >= tab {
        ';'
    } else if tab > comma && tab > semi {
        '\t'
    } else {
        ','
    }
}

fn parse_csv_records(csv_text: &str, delimiter: char) -> Vec<Vec<String>> {
    let mut records = Vec::new();
    let mut row = Vec::new();
    let mut field = String::new();
    let mut in_quotes = false;
    let mut at_field_start = true;
    let mut pending_leading_spaces = String::new();
    let chars: Vec<char> = csv_text.chars().collect();
    let mut i = 0usize;

    let push_field = |row: &mut Vec<String>,
                      field: &mut String,
                      pending: &mut String,
                      at_start: &mut bool| {
        let mut combined = String::with_capacity(pending.len() + field.len());
        combined.push_str(pending);
        combined.push_str(field);
        row.push(combined.trim().to_string());
        field.clear();
        pending.clear();
        *at_start = true;
    };

    while i < chars.len() {
        let ch = chars[i];
        if in_quotes {
            if ch == '"' {
                if i + 1 < chars.len() && chars[i + 1] == '"' {
                    field.push('"');
                    i += 1;
                } else {
                    in_quotes = false;
                }
            } else {
                field.push(ch);
            }
            i += 1;
            continue;
        }

        if at_field_start && ch == ' ' {
            pending_leading_spaces.push(ch);
            i += 1;
            continue;
        }
        if at_field_start && ch == '"' {
            pending_leading_spaces.clear();
            in_quotes = true;
            at_field_start = false;
            i += 1;
            continue;
        }
        if ch == delimiter {
            push_field(&mut row, &mut field, &mut pending_leading_spaces, &mut at_field_start);
            i += 1;
            continue;
        }
        if ch == '\r' {
            if i + 1 < chars.len() && chars[i + 1] == '\n' {
                i += 1;
            }
            push_field(&mut row, &mut field, &mut pending_leading_spaces, &mut at_field_start);
            if row.iter().any(|c| !c.is_empty()) {
                records.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
            i += 1;
            continue;
        }
        if ch == '\n' {
            push_field(&mut row, &mut field, &mut pending_leading_spaces, &mut at_field_start);
            if row.iter().any(|c| !c.is_empty()) {
                records.push(std::mem::take(&mut row));
            } else {
                row.clear();
            }
            i += 1;
            continue;
        }

        if !pending_leading_spaces.is_empty() {
            field.push_str(&pending_leading_spaces);
            pending_leading_spaces.clear();
        }
        field.push(ch);
        at_field_start = false;
        i += 1;
    }

    if !field.is_empty() || !pending_leading_spaces.is_empty() || !row.is_empty() {
        push_field(&mut row, &mut field, &mut pending_leading_spaces, &mut at_field_start);
        if row.iter().any(|c| !c.is_empty()) {
            records.push(row);
        }
    }

    records
}

fn contains_header_token(cell_lower: &str, tokens: &[&str]) -> bool {
    let words: Vec<&str> = cell_lower
        .split(|c: char| !c.is_alphanumeric() && !c.is_alphabetic())
        .filter(|w| !w.is_empty())
        .collect();
    tokens.iter().any(|tok| {
        words.iter().any(|w| w == tok) || cell_lower == *tok || (!tok.is_ascii() && cell_lower.contains(tok))
    })
}

pub fn parse_master_catalog_csv(csv_text: &str) -> Vec<OfflineMasterCatalogEntryDto> {
    let cleaned = csv_text.strip_prefix('\u{feff}').unwrap_or(csv_text);
    if cleaned.trim().is_empty() {
        return Vec::new();
    }
    let delimiter = detect_csv_delimiter(cleaned);
    let records = parse_csv_records(cleaned, delimiter);
    if records.is_empty() {
        return Vec::new();
    }

    let first_cols = &records[0];
    let first_lower: Vec<String> = first_cols.iter().map(|f| f.trim().to_ascii_lowercase()).collect();
    let first_bar = normalize_barcode_key(first_cols.first().map(String::as_str).unwrap_or(""));
    let first_is_numeric_barcode = first_bar.len() >= 4 && first_bar.bytes().all(|b| b.is_ascii_digit());

    let header_keywords = [
        "barcode", "bar_code", "ean", "ean13", "ean8", "gtin", "upc", "sku",
        "product", "item", "name", "title", "unit", "uom", "brand", "category",
        "บาร์โค้ด", "ບາໂຄດ", "ชื่อสินค้า", "ຊື່ສິນຄ້າ", "หน่วยนับ", "หน่วย", "ໜ່ວຍ",
        "ยี่ห้อ", "ຍີ່ຫໍ້", "หมวดหมู่", "หมวด", "ໝວດ",
    ];
    let looks_like_header = !first_is_numeric_barcode
        && first_lower
            .iter()
            .any(|h| contains_header_token(h, &header_keywords));

    let mut col_barcode = 0isize;
    let mut col_name = 1isize;
    let mut col_unit = 2isize;
    let mut col_brand = 3isize;
    let mut col_category = 4isize;
    let mut start_idx = 0usize;

    if looks_like_header {
        start_idx = 1;
        let find_idx = |toks: &[&str], fallback: isize, exclude: Option<isize>| -> isize {
            for (i, h) in first_lower.iter().enumerate() {
                if Some(i as isize) != exclude && contains_header_token(h, toks) {
                    return i as isize;
                }
            }
            fallback
        };
        col_barcode = find_idx(
            &["barcode", "bar_code", "ean", "ean13", "ean8", "gtin", "upc", "บาร์โค้ด", "ບາໂຄດ"],
            0,
            None,
        );
        col_name = find_idx(
            &["product_name", "item_name", "ชื่อสินค้า", "ຊື່ສິນຄ້າ", "name", "title", "ชื่อ", "ຊື່"],
            1,
            Some(col_barcode),
        );
        col_unit = find_idx(&["unit", "unit_name", "uom", "หน่วย", "ໜ່ວຍ"], -1, Some(col_barcode));
        col_brand = find_idx(&["brand", "brand_name", "ยี่ห้อ", "ຍີ່ຫໍ້"], -1, Some(col_barcode));
        col_category = find_idx(&["category", "category_name", "cat", "หมวด", "ໝວດ"], -1, Some(col_barcode));
    }

    let mut order = Vec::new();
    let mut dedup: HashMap<String, OfflineMasterCatalogEntryDto> = HashMap::new();

    for cols in records.iter().skip(start_idx) {
        let get_col = |idx: isize| -> &str {
            if idx >= 0 {
                cols.get(idx as usize).map(String::as_str).unwrap_or("")
            } else {
                ""
            }
        };
        let barcode = normalize_barcode_key(get_col(col_barcode));
        let item_name: String = get_col(col_name)
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .take(140)
            .collect();
        if barcode.len() < 4 || item_name.is_empty() {
            continue;
        }
        let clean_opt = |idx: isize, max_len: usize| -> Option<String> {
            let s: String = get_col(idx)
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(max_len)
                .collect();
            if s.is_empty() { None } else { Some(s) }
        };

        let key = barcode.to_ascii_uppercase();
        if !dedup.contains_key(&key) {
            order.push(key.clone());
        }
        dedup.insert(
            key,
            OfflineMasterCatalogEntryDto {
                barcode,
                item_name,
                unit_name: clean_opt(col_unit, 32),
                brand: clean_opt(col_brand, 64),
                category_hint: clean_opt(col_category, 64),
            },
        );
    }

    order
        .into_iter()
        .filter_map(|k| dedup.remove(&k))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_staff_scanner_host_sanitize_and_csv_parser() {
        assert_eq!(
            sanitize_staff_scanner_host_override("https://192.168.1.50:4175/scan"),
            "192.168.1.50"
        );
        let csv = "\u{FEFF}barcode;name;unit\n8850123456789;ท่อ PVC 4\";เส้น\n";
        let entries = parse_master_catalog_csv(csv);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].barcode, "8850123456789");
        assert_eq!(entries[0].item_name, "ท่อ PVC 4\"");
        assert_eq!(entries[0].unit_name.as_deref(), Some("เส้น"));
    }
}
