//! Strongly typed HTTP DTOs for `/api/printer/*`, `/api/hal/*` (printer), and `/api/auth/*` routes.

use crate::media_usb_reports::PrinterHardwareConfig;
use rube_core_engine::repositories::types::StaffUserDto;
use rube_hal_drivers::printer::{DiscoveredSystemPrinter, SubmitPrintJobResult};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterConfigResponseDto {
    pub printer_config: PrinterHardwareConfig,
    pub config: PrinterHardwareConfig,
    pub printers: Vec<DiscoveredSystemPrinter>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavePrinterConfigResponseDto {
    pub ok: bool,
    pub printer_config: PrinterHardwareConfig,
    pub config: PrinterHardwareConfig,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsPrintersListResponseDto {
    pub printers: Vec<DiscoveredSystemPrinter>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterDispatchResultDto {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub transport: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub printer_name: Option<String>,
    pub bytes_written: usize,
    pub dispatched: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintRawResponseDto {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
    pub result: PrinterDispatchResultDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwarePrintOutcomeDto {
    pub dispatched_to_hardware: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub queued: Option<bool>,
    pub transport_mode: &'static str,
    pub bytes_written: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintCanvasRasterResponseDto {
    pub packets_count: usize,
    pub max_packet_byte_length: usize,
    pub wire_byte_length: usize,
    pub spool_result: SubmitPrintJobResult,
    pub hardware_outcome: HardwarePrintOutcomeDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterStateResponseDto {
    pub ready: bool,
    pub auto_flushed_count: usize,
    pub requeued_count: usize,
    pub pending_queue_length: usize,
    pub flush_errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestPrintResponseDto {
    pub ok: bool,
    pub spool_result: SubmitPrintJobResult,
    pub dispatch: PrinterDispatchResultDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KickDrawerResponseDto {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dispatch: Option<PrinterDispatchResultDto>,
    pub outcome: HardwarePrintOutcomeDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthMeResponseDto {
    pub authenticated: bool,
    pub user: Option<StaffUserDto>,
    pub enforce_api_session_auth: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PinLoginResponseDto {
    pub ok: bool,
    pub user: StaffUserDto,
    pub token: String,
    pub session_token: String,
    pub override_token: Option<String>,
    pub override_scope: Option<String>,
    pub purpose: &'static str,
    pub expires_at_ms: i64,
    pub expires_at: String,
}
