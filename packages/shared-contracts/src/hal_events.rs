//! Hardware Abstraction Layer (HAL) Event Contracts (`hal_events.rs`)

use crate::fixed_point::{MilliUnit, Satang};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BarcodeSourceTier {
    WmInputUsbRaw,
    PhysicalKeycodeFallback,
    VirtualSimulator,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ScaleBarcodeMode {
    WeightEmbedded,
    PriceEmbedded,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedScaleBarcodeData {
    pub mode: ScaleBarcodeMode,
    pub prefix: String,
    pub item_sku: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weight_milli_kg: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_price_satang: Option<Satang>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeScanEvent {
    pub raw_barcode: String,
    pub source_tier: BarcodeSourceTier,
    pub had_thai_keyboard_layout_interference: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parsed_scale_data: Option<ParsedScaleBarcodeData>,
    pub timestamp_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThermalPrintBandCommand {
    pub band_index: u32,
    pub y_offset_dots: u32,
    pub height_dots: u32,
    pub width_bytes: u32,
    pub gs_v0_payload: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThermalReceiptJobEvent {
    pub job_id: String,
    pub paper_width_mm: u16,
    pub width_px: u16,
    pub total_height_px: u32,
    pub bands: Vec<ThermalPrintBandCommand>,
    pub skipped_whitespace_dots: u32,
    pub kick_drawer_command_hex: String,
    pub cut_paper_command_hex: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BotSlipVerificationResult {
    pub valid_format: bool,
    pub is_duplicate: bool,
    pub sender_bank_code: String,
    pub sender_bank_name_thai: String,
    pub trans_ref: String,
    pub trans_ref_last4: String,
    pub trans_ref_sha256_hex: String,
    pub expected_amount_satang: Satang,
    pub requires_visual_amount_confirmation: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsPowerEvent {
    pub ac_present: bool,
    pub battery_percent: u8,
    pub triggered_wal_checkpoint: bool,
    pub triggered_emergency_usb_backup: bool,
    pub timestamp_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsPowerStateEvent {
    pub ac_present: bool,
    pub battery_charge_percent: u8,
    pub estimated_runtime_seconds: u32,
    pub triggered_wal_checkpoint: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBackupRingEvent {
    pub shift_number: String,
    pub temp_part_filename: String,
    pub final_encrypted_filename: String,
    pub fsync_completed: bool,
    pub retained_ring_files_count: u32,
    pub evicted_oldest_filename: Option<String>,
}
