//! Local QR Table Ordering, NFC NDEF/WSC & Captive Portal Contracts (`qr_ordering.rs`)

use crate::currency::{CountryCode, CurrencyCode, LocaleCode};
use crate::fixed_point::{round_div_i128, MilliUnit, Satang, TaxMode, SCALE_MILLI};
use crate::guest_brand_theme::{
    normalize_guest_brand_theme_config, GuestBrandThemeConfigDto, GuestResolvedPaletteDto,
};
use crate::ipc_commands::GuestMenuBadgeId;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QrOrderApprovalMode {
    CashierConfirm,
    AutoAcceptSignedTable,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QrWifiSecurityType {
    Wpa,
    Nopass,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestEntryChannel {
    Qr,
    Nfc,
    Captive,
    Direct,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NfcTagChipType {
    #[serde(rename = "NTAG213")]
    Ntag213,
    #[serde(rename = "NTAG215")]
    Ntag215,
    #[serde(rename = "NTAG216")]
    Ntag216,
}

impl NfcTagChipType {
    pub fn usable_ndef_bytes(self) -> usize {
        match self {
            Self::Ntag213 => 137,
            Self::Ntag215 => 492,
            Self::Ntag216 => 872,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NfcTagMode {
    StaticTable,
    SignedSession,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum NfcRecordLayout {
    UriOnly,
    WifiWscOnly,
    UriAndWifiWsc,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QrGuestOrderStatus {
    PendingConfirm,
    Accepted,
    Preparing,
    Ready,
    Served,
    Settled,
    Rejected,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestServiceCallType {
    CallStaff,
    RequestBill,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestServiceCallStatus {
    Pending,
    Acknowledged,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NfcTableTagPackageDto {
    pub table_label: String,
    pub outlet_id: String,
    pub tag_mode: NfcTagMode,
    pub record_layout: NfcRecordLayout,
    pub chip_type: NfcTagChipType,
    pub chip_capacity_bytes: usize,
    pub ndef_byte_length: usize,
    pub fits_selected_chip: bool,
    pub recommended_chip_type: Option<NfcTagChipType>,
    pub menu_url: String,
    pub signed_session_active: bool,
    pub wsc_base64: Option<String>,
    pub ndef_message_base64: String,
    pub ndef_type2_tlv_hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestServiceCallDto {
    pub id: String,
    pub outlet_id: String,
    pub table_label: String,
    pub call_type: GuestServiceCallType,
    pub note: String,
    pub is_signed_table_session: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_channel: Option<GuestEntryChannel>,
    pub status: GuestServiceCallStatus,
    pub created_at_iso: String,
    pub acknowledged_by_name: Option<String>,
    pub acknowledged_at_iso: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrOrderingConfigDto {
    pub enabled: bool,
    pub port: u16,
    pub wifi_ssid: String,
    pub wifi_password: String,
    pub wifi_security: QrWifiSecurityType,
    pub approval_mode: QrOrderApprovalMode,
    pub table_labels: Vec<String>,
    pub max_qty_per_item: i64,
    pub allow_open_table_selection: bool,
    pub custom_host_override: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_tag_mode: Option<NfcTagMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_record_layout: Option<NfcRecordLayout>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_chip_type: Option<NfcTagChipType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand_theme: Option<GuestBrandThemeConfigDto>,
}

pub fn default_qr_table_labels() -> Vec<String> {
    vec![
        "T01", "T02", "T03", "T04", "T05", "T06", "T07", "T08", "T09", "T10", "T11", "T12",
        "TAKEAWAY",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

impl Default for QrOrderingConfigDto {
    fn default() -> Self {
        Self {
            enabled: false,
            port: 4174,
            wifi_ssid: String::new(),
            wifi_password: String::new(),
            wifi_security: QrWifiSecurityType::Wpa,
            approval_mode: QrOrderApprovalMode::CashierConfirm,
            table_labels: default_qr_table_labels(),
            max_qty_per_item: 20,
            allow_open_table_selection: true,
            custom_host_override: String::new(),
            nfc_enabled: Some(false),
            nfc_tag_mode: Some(NfcTagMode::StaticTable),
            nfc_record_layout: Some(NfcRecordLayout::UriOnly),
            nfc_chip_type: Some(NfcTagChipType::Ntag215),
            brand_theme: Some(GuestBrandThemeConfigDto::default()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QrOrderingRuntimeStatusDto {
    pub running: bool,
    pub port: u16,
    pub detected_lan_ipv4s: Vec<String>,
    pub active_host: String,
    pub base_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TableQrSessionDto {
    pub outlet_id: String,
    pub table_label: String,
    pub session_nonce: String,
    pub token: String,
    pub menu_url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_menu_url: Option<String>,
    pub wifi_qr_payload: String,
    pub opened_by_name: String,
    pub opened_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuModifierItemDto {
    pub id: String,
    pub name: String,
    pub price_delta_satang: Satang,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ModifierSelectionType {
    Single,
    Multiple,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuModifierGroupDto {
    pub id: String,
    pub name: String,
    pub selection_type: ModifierSelectionType,
    pub min_selections: i64,
    pub max_selections: i64,
    pub modifiers: Vec<GuestMenuModifierItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuCategoryDto {
    pub id: String,
    pub name: String,
    pub display_color: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuItemDto {
    pub variant_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub category_id: Option<String>,
    pub category_name: String,
    pub unit_name: String,
    pub price_satang: Satang,
    pub image_url: Option<String>,
    pub is_available: bool,
    pub is_composite: bool,
    pub kitchen_station: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modifier_group_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badges: Option<Vec<GuestMenuBadgeId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestOrderLineInputDto {
    pub variant_id: String,
    pub quantity_count: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selected_modifier_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestOrderLineSnapshotDto {
    pub variant_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub sku: String,
    pub unit_name: String,
    pub quantity_milli: MilliUnit,
    pub unit_price_satang: Satang,
    pub modifiers_total_satang: Satang,
    pub line_total_satang: Satang,
    pub selected_modifier_ids: Vec<String>,
    pub modifier_names: Vec<String>,
    pub note: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestOrderType {
    DineIn,
    Takeaway,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestOrderRecordDto {
    pub id: String,
    pub order_code: String,
    pub outlet_id: String,
    pub table_label: String,
    pub order_type: GuestOrderType,
    pub customer_name: String,
    pub customer_note: String,
    pub is_signed_table_session: bool,
    pub table_session_nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_channel: Option<GuestEntryChannel>,
    pub status: QrGuestOrderStatus,
    pub lines: Vec<GuestOrderLineSnapshotDto>,
    pub subtotal_satang: Satang,
    pub estimated_total_satang: Satang,
    pub held_bill_id: Option<String>,
    pub kds_sales_order_id: Option<String>,
    pub kds_sequence_ids: Vec<i64>,
    pub accepted_by_name: Option<String>,
    pub accepted_at_iso: Option<String>,
    pub rejection_reason: Option<String>,
    pub created_at_iso: String,
    pub updated_at_iso: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tracking_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub client_submission_key: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settled_at_iso: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuBrandThemePayloadDto {
    #[serde(flatten)]
    pub theme: GuestBrandThemeConfigDto,
    pub logo_url: Option<String>,
    pub hero_image_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_palette: Option<GuestResolvedPaletteDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestTableBillLineDto {
    pub variant_id: String,
    pub item_name: String,
    pub unit_name: String,
    pub quantity_milli: MilliUnit,
    pub line_total_satang: Satang,
    pub modifier_names: Vec<String>,
    pub note: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestTableBillOrderDto {
    pub id: String,
    pub order_code: String,
    pub table_label: String,
    pub customer_name: String,
    pub customer_note: String,
    pub entry_channel: GuestEntryChannel,
    pub status: QrGuestOrderStatus,
    pub rejection_reason: Option<String>,
    pub estimated_total_satang: Satang,
    pub created_at_iso: String,
    pub updated_at_iso: String,
    pub lines: Vec<GuestOrderLineSnapshotDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestTableBillSummaryDto {
    pub outlet_id: String,
    pub table_label: String,
    pub held_bill_id: Option<String>,
    pub confirmed_held_total_satang: Satang,
    pub pending_confirm_total_satang: Satang,
    pub combined_estimated_total_satang: Satang,
    pub active_orders_count: i64,
    pub held_bill_lines: Vec<GuestTableBillLineDto>,
    pub orders: Vec<GuestTableBillOrderDto>,
    pub updated_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestMenuPayloadDto {
    pub store_name: String,
    pub store_address: String,
    pub outlet_id: String,
    pub country_code: CountryCode,
    pub currency_code: CurrencyCode,
    pub currency_symbol: String,
    pub currency_decimals: u8,
    pub default_locale: LocaleCode,
    pub tax_mode: TaxMode,
    pub vat_rate_bps: i64,
    pub wifi_ssid: String,
    pub max_qty_per_item: i64,
    pub allow_open_table_selection: bool,
    pub table_labels: Vec<String>,
    pub locked_table_label: Option<String>,
    pub signed_table_valid: bool,
    pub signed_table_expired: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nfc_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub entry_channel: Option<GuestEntryChannel>,
    pub categories: Vec<GuestMenuCategoryDto>,
    pub items: Vec<GuestMenuItemDto>,
    pub modifier_groups: Vec<GuestMenuModifierGroupDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_bill_summary: Option<GuestTableBillSummaryDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand_theme: Option<GuestMenuBrandThemePayloadDto>,
}

pub fn sanitize_guest_text(raw: &str, max_chars: usize) -> String {
    let normalized: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    normalized.chars().take(max_chars).collect()
}

pub fn normalize_table_labels(raw: &[String]) -> Vec<String> {
    let mut unique = Vec::new();
    let mut seen = HashSet::new();
    for item in raw {
        let label = sanitize_guest_text(item, 24);
        if label.is_empty() {
            continue;
        }
        let key = label.to_ascii_uppercase();
        if seen.insert(key) {
            unique.push(label);
            if unique.len() >= 60 {
                break;
            }
        }
    }
    if unique.is_empty() {
        default_qr_table_labels()
    } else {
        unique
    }
}

pub fn escape_wifi_qr_field(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '\\' | ';' | ',' | ':' | '"') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

pub fn build_wifi_qr_payload(ssid: &str, password: &str, security: QrWifiSecurityType) -> String {
    let clean_ssid = sanitize_guest_text(ssid, 64);
    if clean_ssid.is_empty() {
        return String::new();
    }
    if security == QrWifiSecurityType::Nopass {
        return format!("WIFI:T:nopass;S:{};;", escape_wifi_qr_field(&clean_ssid));
    }
    let clean_pass = sanitize_guest_text(password, 64);
    format!(
        "WIFI:T:WPA;S:{};P:{};;",
        escape_wifi_qr_field(&clean_ssid),
        escape_wifi_qr_field(&clean_pass)
    )
}

pub fn normalize_qr_ordering_config(raw: Option<&QrOrderingConfigDto>) -> QrOrderingConfigDto {
    let Some(src) = raw else {
        return QrOrderingConfigDto::default();
    };
    let port = if src.port >= 1024 && src.port != 4173 {
        src.port
    } else {
        4174
    };
    let max_qty_per_item = src.max_qty_per_item.clamp(1, 99);
    let wifi_password = if src.wifi_security == QrWifiSecurityType::Nopass {
        String::new()
    } else {
        sanitize_guest_text(&src.wifi_password, 64)
    };
    QrOrderingConfigDto {
        enabled: src.enabled,
        port,
        wifi_ssid: sanitize_guest_text(&src.wifi_ssid, 64),
        wifi_password,
        wifi_security: src.wifi_security,
        approval_mode: src.approval_mode,
        table_labels: normalize_table_labels(&src.table_labels),
        max_qty_per_item,
        allow_open_table_selection: src.allow_open_table_selection,
        custom_host_override: sanitize_guest_text(&src.custom_host_override, 64),
        nfc_enabled: Some(src.nfc_enabled.unwrap_or(false)),
        nfc_tag_mode: Some(src.nfc_tag_mode.unwrap_or(NfcTagMode::StaticTable)),
        nfc_record_layout: Some(src.nfc_record_layout.unwrap_or(NfcRecordLayout::UriOnly)),
        nfc_chip_type: Some(src.nfc_chip_type.unwrap_or(NfcTagChipType::Ntag215)),
        brand_theme: Some(normalize_guest_brand_theme_config(src.brand_theme.as_ref())),
    }
}

pub fn encode_utf8_truncated_at_char_boundary(text: &str, max_bytes: usize) -> Vec<u8> {
    if text.is_empty() || max_bytes == 0 {
        return Vec::new();
    }
    let mut out = Vec::with_capacity(max_bytes.min(text.len()));
    for ch in text.chars() {
        let mut buf = [0u8; 4];
        let encoded = ch.encode_utf8(&mut buf).as_bytes();
        if out.len() + encoded.len() > max_bytes {
            break;
        }
        out.extend_from_slice(encoded);
    }
    out
}

fn build_wsc_tlv(type_id: u16, value: &[u8]) -> Vec<u8> {
    let len = value.len() as u16;
    let mut out = Vec::with_capacity(4 + value.len());
    out.extend_from_slice(&type_id.to_be_bytes());
    out.extend_from_slice(&len.to_be_bytes());
    out.extend_from_slice(value);
    out
}

pub fn build_wifi_wsc_credential_bytes(
    ssid: &str,
    password: &str,
    security: QrWifiSecurityType,
) -> Vec<u8> {
    let clean_ssid = sanitize_guest_text(ssid, 64);
    if clean_ssid.is_empty() {
        return Vec::new();
    }
    let ssid_bytes = encode_utf8_truncated_at_char_boundary(&clean_ssid, 32);
    if ssid_bytes.is_empty() {
        return Vec::new();
    }
    let pass_bytes = if security == QrWifiSecurityType::Nopass {
        Vec::new()
    } else {
        let clean_pass = sanitize_guest_text(password, 64);
        if clean_pass.chars().count() < 8 {
            return Vec::new();
        }
        let bytes = encode_utf8_truncated_at_char_boundary(&clean_pass, 64);
        if bytes.len() < 8 {
            return Vec::new();
        }
        bytes
    };

    let (auth_bytes, enc_bytes) = if security == QrWifiSecurityType::Nopass {
        ([0x00u8, 0x01], [0x00u8, 0x01])
    } else {
        ([0x00u8, 0x20], [0x00u8, 0x08])
    };

    let mut inner = Vec::new();
    inner.extend_from_slice(&build_wsc_tlv(0x1026, &[0x01]));
    inner.extend_from_slice(&build_wsc_tlv(0x1045, &ssid_bytes));
    inner.extend_from_slice(&build_wsc_tlv(0x1003, &auth_bytes));
    inner.extend_from_slice(&build_wsc_tlv(0x100f, &enc_bytes));
    if !pass_bytes.is_empty() {
        inner.extend_from_slice(&build_wsc_tlv(0x1027, &pass_bytes));
    }
    inner.extend_from_slice(&build_wsc_tlv(0x1020, &[0xff; 6]));
    build_wsc_tlv(0x100e, &inner)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NdefRawRecordSpec {
    pub tnf: u8,
    pub type_bytes: Vec<u8>,
    pub payload_bytes: Vec<u8>,
}

pub fn encode_ndef_uri_record_spec(uri: &str) -> NdefRawRecordSpec {
    let clean_uri = uri.trim();
    let lower = clean_uri.to_ascii_lowercase();
    let (prefix_code, body) = if lower.starts_with("http://www.") {
        (0x01u8, &clean_uri["http://www.".len()..])
    } else if lower.starts_with("https://www.") {
        (0x02u8, &clean_uri["https://www.".len()..])
    } else if lower.starts_with("http://") {
        (0x03u8, &clean_uri["http://".len()..])
    } else if lower.starts_with("https://") {
        (0x04u8, &clean_uri["https://".len()..])
    } else {
        (0x00u8, clean_uri)
    };
    let mut payload = Vec::with_capacity(1 + body.len());
    payload.push(prefix_code);
    payload.extend_from_slice(body.as_bytes());
    NdefRawRecordSpec {
        tnf: 0x01,
        type_bytes: vec![0x55],
        payload_bytes: payload,
    }
}

pub fn encode_ndef_message_bytes(records: &[NdefRawRecordSpec]) -> Vec<u8> {
    if records.is_empty() {
        return Vec::new();
    }
    let mut out = Vec::new();
    for (i, rec) in records.iter().enumerate() {
        let is_first = i == 0;
        let is_last = i == records.len() - 1;
        let is_short = rec.payload_bytes.len() <= 255;
        let mut flags = rec.tnf & 0x07;
        if is_first {
            flags |= 0x80;
        }
        if is_last {
            flags |= 0x40;
        }
        if is_short {
            flags |= 0x10;
        }
        out.push(flags);
        out.push(rec.type_bytes.len() as u8);
        if is_short {
            out.push(rec.payload_bytes.len() as u8);
        } else {
            out.extend_from_slice(&(rec.payload_bytes.len() as u32).to_be_bytes());
        }
        out.extend_from_slice(&rec.type_bytes);
        out.extend_from_slice(&rec.payload_bytes);
    }
    out
}

pub fn compute_guest_order_line_satang(
    quantity_milli: MilliUnit,
    unit_price_satang: Satang,
    modifier_price_deltas_satang: &[Satang],
) -> (Satang, Satang, Satang) {
    let qty = quantity_milli.max(1) as i128;
    let unit_price = unit_price_satang.max(0) as i128;
    let single_unit_mod_delta: i128 = modifier_price_deltas_satang.iter().map(|&d| d as i128).sum();
    let base_line = round_div_i128(qty * unit_price, SCALE_MILLI).unwrap_or(0) as Satang;
    let mods_total = round_div_i128(qty * single_unit_mod_delta, SCALE_MILLI).unwrap_or(0) as Satang;
    let line_total = (base_line + mods_total).max(0);
    (base_line, mods_total, line_total)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wifi_wsc_and_ndef_encoding() {
        let wsc = build_wifi_wsc_credential_bytes("RubeGuest", "password123", QrWifiSecurityType::Wpa);
        assert!(!wsc.is_empty());
        assert_eq!(&wsc[0..2], &[0x10, 0x0e]);

        let rec = encode_ndef_uri_record_spec("http://192.168.1.10:4174/m?t=T01");
        let msg = encode_ndef_message_bytes(&[rec]);
        assert_eq!(msg[0], 0xD1); // MB | ME | SR | TNF=1
        assert_eq!(msg[3], 0x55); // 'U'
        assert_eq!(msg[4], 0x03); // http:// prefix compression
    }
}
