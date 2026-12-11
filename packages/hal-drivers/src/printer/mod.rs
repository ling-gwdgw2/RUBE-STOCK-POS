//! Thermal Receipt & Barcode Label Printer HAL (`printer/mod.rs`)

pub mod barcode_label;
pub mod escpos_chunker;
pub mod headless_raster;
#[cfg(not(target_os = "windows"))]
pub mod linux_raw;
pub mod spooler_queue;
pub mod tcp_9100;
#[cfg(target_os = "windows")]
pub mod win32_spooler;

pub use barcode_label::{
    build_esc_pos_label_batch_wire_payload, build_tspl_label_batch_wire_payload,
    build_zpl_label_batch_wire_payload, BitmapLabelFrameInput, EscPosLabelBatchResult,
    MAX_ESCPOS_BATCH_LABELS,
};
pub use escpos_chunker::{
    build_esc_pos_wire_job_from_1bit_bitmap, encode_chunked_raster_gs_v0,
    render_thai_receipt_abb_esc_pos_job, RasterBandPacket, RasterBandPacketType,
    RenderedThaiAbbPrintJob, ThaiAbbReceiptLineInput, ThaiAbbReceiptPrintInput, ESC_POS_CUT_PAPER,
    ESC_POS_FEED_4_LINES, ESC_POS_INIT, ESC_POS_KICK_DRAWER,
};
pub use headless_raster::render_headless_text_lines_to_1bit_bitmap;
#[cfg(not(target_os = "windows"))]
pub use linux_raw::{list_installed_system_printers, send_raw_bytes_to_usb_spooler};
pub use spooler_queue::{
    HardwareReadyChangeResult, SpooledPrintJobRecord, SubmitPrintJobResult, SubmitPrintJobStatus,
    ThermalPrinterSpoolerQueue,
};
pub use tcp_9100::{send_raw_bytes_over_tcp_9100, TcpPrintOutcome};
#[cfg(target_os = "windows")]
pub use win32_spooler::{list_installed_system_printers, send_raw_bytes_to_usb_spooler};

use serde::{Deserialize, Serialize};

/// Validated Linux raw USB printer device or CUPS queue target.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ValidatedLinuxPrinterTarget {
    DirectUsbDevice(String),
    CupsQueue(String),
}

/// Strictly validates a Linux printer target against path traversal (`..`), arbitrary `/dev/*`
/// writes, and CUPS option injection (`-foo`):
/// - Device paths MUST match `^/dev/usb/lp[0-7]$`
/// - CUPS queue names MUST match `^[A-Za-z0-9._-]+$` (1..=127 chars, not starting with `-` or `.`)
pub fn validate_linux_printer_target(raw_target: &str) -> Result<ValidatedLinuxPrinterTarget, String> {
    let target = raw_target.trim();
    if target.is_empty() {
        return Err("HTTP 400 Printer device path or CUPS queue name is required".to_string());
    }
    if target.contains('\0') || target.contains('\n') || target.contains('\r') {
        return Err("HTTP 400 Invalid control character in printer target".to_string());
    }
    if target.starts_with('/') || target.contains('/') || target.contains('\\') || target.contains("..") {
        let bytes = target.as_bytes();
        let is_valid_usb_lp = bytes.len() == 12
            && &bytes[0..11] == b"/dev/usb/lp"
            && (b'0'..=b'7').contains(&bytes[11]);
        if !is_valid_usb_lp {
            return Err(format!(
                "HTTP 400 Invalid Linux raw printer path '{target}': only /dev/usb/lp0 through /dev/usb/lp7 are permitted"
            ));
        }
        return Ok(ValidatedLinuxPrinterTarget::DirectUsbDevice(target.to_string()));
    }
    if target.len() > 127
        || target.starts_with('-')
        || target.starts_with('.')
        || !target
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!(
            "HTTP 400 Invalid CUPS printer queue name '{target}': allowed pattern ^[A-Za-z0-9][A-Za-z0-9._-]{{0,126}}$"
        ));
    }
    Ok(ValidatedLinuxPrinterTarget::CupsQueue(target.to_string()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PrinterTransportMode {
    SimulatedMemory,
    #[serde(rename = "LAN_TCP_9100")]
    LanTcp9100,
    WindowsRawUsb,
    BrowserPrintDialog,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterHardwareConfig {
    pub mode: PrinterTransportMode,
    pub tcp_host: String,
    pub tcp_port: u16,
    pub windows_printer_name: String,
    pub paper_width_mm: u16,
    pub auto_kick_drawer_on_cash: bool,
}

impl Default for PrinterHardwareConfig {
    fn default() -> Self {
        Self {
            mode: PrinterTransportMode::SimulatedMemory,
            tcp_host: "192.168.1.200".to_string(),
            tcp_port: 9100,
            windows_printer_name: String::new(),
            paper_width_mm: 80,
            auto_kick_drawer_on_cash: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredSystemPrinter {
    pub name: String,
    pub port_name: String,
    pub is_default: bool,
    pub printer_status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareDispatchOutcome {
    pub dispatched_to_hardware: bool,
    pub transport_mode: PrinterTransportMode,
    pub bytes_written: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_message: Option<String>,
}

/// Dispatches an ESC/POS byte payload according to the configured transport mode.
pub fn dispatch_esc_pos_payload_to_hardware(
    config: &PrinterHardwareConfig,
    payload: &[u8],
    doc_name: &str,
) -> Result<HardwareDispatchOutcome, String> {
    match config.mode {
        PrinterTransportMode::SimulatedMemory | PrinterTransportMode::BrowserPrintDialog => {
            Ok(HardwareDispatchOutcome {
                dispatched_to_hardware: false,
                transport_mode: config.mode,
                bytes_written: payload.len(),
                error_message: None,
            })
        }
        PrinterTransportMode::LanTcp9100 => {
            let outcome =
                send_raw_bytes_over_tcp_9100(&config.tcp_host, config.tcp_port, payload, 4_000)?;
            Ok(HardwareDispatchOutcome {
                dispatched_to_hardware: true,
                transport_mode: PrinterTransportMode::LanTcp9100,
                bytes_written: outcome.bytes_written,
                error_message: None,
            })
        }
        PrinterTransportMode::WindowsRawUsb => {
            let written =
                send_raw_bytes_to_usb_spooler(&config.windows_printer_name, payload, doc_name)?;
            Ok(HardwareDispatchOutcome {
                dispatched_to_hardware: true,
                transport_mode: PrinterTransportMode::WindowsRawUsb,
                bytes_written: written,
                error_message: None,
            })
        }
    }
}
