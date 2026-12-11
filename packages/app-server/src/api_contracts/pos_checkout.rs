//! Strongly typed HTTP DTOs for `/api/pos/*` and `/api/hal/simulate-scan` routes.

use rube_core_engine::repositories::held_bills::VoidHeldBillItemResult;
use rube_hal_drivers::printer::SubmitPrintJobResult;
use rube_shared_contracts::ipc_commands::{HeldBillRecordDto, ItemVariantDto};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateScanResponseDto {
    pub search_input_text_after: &'static str,
    pub first_char_rollback_count: u8,
    pub decoded_barcode: Option<String>,
    pub added_cart_line: Option<ItemVariantDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidateLaoQrResponseDto {
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normalized_template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merchant_account_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merchant_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub merchant_city: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub currency_numeric: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_payload: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_crc_hex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub preview_whole_lak_amount: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPayQrResponseDto {
    pub payload: String,
    pub crc_hex: String,
    pub qr_scheme: &'static str,
    pub prompt_pay_id: String,
    pub store_name: String,
    pub total_satang: i64,
    pub currency_code: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifySlipStep1ResponseDto {
    pub valid: bool,
    pub bank_code: String,
    pub bank_display_name_thai: String,
    pub trans_ref_last4: String,
    pub slip_trans_ref_hash: String,
    pub expected_amount_formatted: String,
    pub visual_prompt_thai: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message_thai: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutPrintJobSummaryDto {
    pub formatted_text_lines: Vec<String>,
    pub packets_count: usize,
    pub max_packet_byte_length: usize,
    pub width_px: u16,
    pub total_height_px: u32,
    pub kick_drawer_command_included: bool,
    pub cut_paper_command_included: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutResponseDto {
    pub order: serde_json::Value,
    pub print_job: CheckoutPrintJobSummaryDto,
    pub spool_result: SubmitPrintJobResult,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PosOrdersListResponseDto {
    pub orders: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBillsListResponseDto {
    pub held_bills: Vec<HeldBillRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBillsMutationResponseDto {
    pub ok: bool,
    pub held_bills: Vec<HeldBillRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimHeldBillResponseDto {
    pub ok: bool,
    pub held_bill: HeldBillRecordDto,
    pub held_bills: Vec<HeldBillRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillItemResponseDto {
    pub ok: bool,
    #[serde(flatten)]
    pub result: VoidHeldBillItemResult,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidHeldBillResponseDto {
    pub ok: bool,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub voided_bill_id: String,
    pub cancelled_kds_order_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReprintJobSummaryDto {
    pub formatted_text_lines: Vec<String>,
    pub packets_count: usize,
    pub max_packet_byte_length: usize,
    pub total_height_px: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReprintResponseDto {
    pub print_job: ReprintJobSummaryDto,
    pub spool_result: SubmitPrintJobResult,
}
