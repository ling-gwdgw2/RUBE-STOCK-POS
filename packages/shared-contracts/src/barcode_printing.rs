//! Product Barcode Label Printing Contracts & Presets (`barcode_printing.rs`)

use crate::fixed_point::Satang;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BarcodeSymbology {
    Auto,
    #[serde(rename = "EAN_13")]
    Ean13,
    #[serde(rename = "EAN_8")]
    Ean8,
    #[serde(rename = "CODE_128")]
    Code128,
    QrCode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BarcodeLabelTargetMode {
    A4Sheet,
    ThermalLabelDialog,
    TsplRawUsb,
    #[serde(rename = "TSPL_LAN_9100")]
    TsplLan9100,
    ZplRawUsb,
    #[serde(rename = "ZPL_LAN_9100")]
    ZplLan9100,
    EscposReceiptPrinter,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum BarcodeLabelSizePresetId {
    #[serde(rename = "50x30mm")]
    Label50x30mm,
    #[serde(rename = "40x30mm")]
    Label40x30mm,
    #[serde(rename = "32x25mm")]
    Label32x25mm,
    #[serde(rename = "60x40mm")]
    Label60x40mm,
    #[serde(rename = "A4_30UP")]
    A4_30Up,
    #[serde(rename = "A4_24UP")]
    A4_24Up,
    #[serde(rename = "A4_44UP")]
    A4_44Up,
    #[serde(rename = "RECEIPT_80MM")]
    Receipt80mm,
    #[serde(rename = "RECEIPT_58MM")]
    Receipt58mm,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BarcodeLabelPresetKind {
    ThermalLabel,
    A4Sheet,
    ReceiptStrip,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct BarcodeLabelSizePreset {
    pub id: BarcodeLabelSizePresetId,
    pub kind: BarcodeLabelPresetKind,
    pub label_th: &'static str,
    pub label_lo: &'static str,
    pub label_en: &'static str,
    pub width_mm: u32,
    pub height_mm: u32,
    pub width_px_203dpi: u32,
    pub height_px_203dpi: u32,
    pub a4_columns: Option<u32>,
    pub a4_rows: Option<u32>,
    pub a4_margin_top_mm: Option<u32>,
    pub a4_margin_left_mm: Option<u32>,
    pub a4_gap_x_mm: Option<u32>,
    pub a4_gap_y_mm: Option<u32>,
}

pub const BARCODE_LABEL_SIZE_PRESETS: &[BarcodeLabelSizePreset] = &[
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Label50x30mm,
        kind: BarcodeLabelPresetKind::ThermalLabel,
        label_th: "สติกเกอร์ความร้อน 50×30 มม. (ขนาดมาตรฐานทั่วไป)",
        label_lo: "ສະຕິກເກີຄວາມຮ້ອນ 50×30 ມມ. (ມາດຕະຖານ)",
        label_en: "Thermal Label 50×30mm (Standard)",
        width_mm: 50,
        height_mm: 30,
        width_px_203dpi: 400,
        height_px_203dpi: 240,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Label40x30mm,
        kind: BarcodeLabelPresetKind::ThermalLabel,
        label_th: "สติกเกอร์ความร้อน 40×30 มม. (ขนาดกะทัดรัด)",
        label_lo: "ສະຕິກເກີຄວາມຮ້ອນ 40×30 ມມ.",
        label_en: "Thermal Label 40×30mm (Compact)",
        width_mm: 40,
        height_mm: 30,
        width_px_203dpi: 320,
        height_px_203dpi: 240,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Label32x25mm,
        kind: BarcodeLabelPresetKind::ThermalLabel,
        label_th: "สติกเกอร์ความร้อน 32×25 มม. (ป้ายราคาเล็ก)",
        label_lo: "ສະຕິກເກີຄວາມຮ້ອນ 32×25 ມມ. (ປ້າຍນ້ອຍ)",
        label_en: "Thermal Label 32×25mm (Mini Price Tag)",
        width_mm: 32,
        height_mm: 25,
        width_px_203dpi: 256,
        height_px_203dpi: 200,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Label60x40mm,
        kind: BarcodeLabelPresetKind::ThermalLabel,
        label_th: "สติกเกอร์ความร้อน 60×40 มม. (ป้ายคลังสินค้า / สินค้าขนาดใหญ่)",
        label_lo: "ສະຕິກເກີຄວາມຮ້ອນ 60×40 ມມ. (ປ້າຍສາງ / ຂະໜາດໃຫຍ່)",
        label_en: "Thermal Label 60×40mm (Warehouse / Large)",
        width_mm: 60,
        height_mm: 40,
        width_px_203dpi: 480,
        height_px_203dpi: 320,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::A4_30Up,
        kind: BarcodeLabelPresetKind::A4Sheet,
        label_th: "กระดาษสติกเกอร์ A4 — 30 ดวง/แผ่น (3×10 · 64×26 มม.)",
        label_lo: "ເຈ້ຍສະຕິກເກີ A4 — 30 ດວງ/ແຜ່ນ (3×10 · 64×26 ມມ.)",
        label_en: "A4 Sticker Sheet — 30 Labels (3×10 · 64×26mm)",
        width_mm: 64,
        height_mm: 26,
        width_px_203dpi: 512,
        height_px_203dpi: 208,
        a4_columns: Some(3),
        a4_rows: Some(10),
        a4_margin_top_mm: Some(12),
        a4_margin_left_mm: Some(6),
        a4_gap_x_mm: Some(3),
        a4_gap_y_mm: Some(1),
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::A4_24Up,
        kind: BarcodeLabelPresetKind::A4Sheet,
        label_th: "กระดาษสติกเกอร์ A4 — 24 ดวง/แผ่น (3×8 · 64×34 มม.)",
        label_lo: "ເຈ້ຍສະຕິກເກີ A4 — 24 ດວງ/ແຜ່ນ (3×8 · 64×34 ມມ.)",
        label_en: "A4 Sticker Sheet — 24 Labels (3×8 · 64×34mm)",
        width_mm: 64,
        height_mm: 34,
        width_px_203dpi: 512,
        height_px_203dpi: 272,
        a4_columns: Some(3),
        a4_rows: Some(8),
        a4_margin_top_mm: Some(10),
        a4_margin_left_mm: Some(6),
        a4_gap_x_mm: Some(3),
        a4_gap_y_mm: Some(1),
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::A4_44Up,
        kind: BarcodeLabelPresetKind::A4Sheet,
        label_th: "กระดาษสติกเกอร์ A4 — 44 ดวง/แผ่น (4×11 · 48×24 มม.)",
        label_lo: "ເຈ້ຍສະຕິກເກີ A4 — 44 ດວງ/ແຜ່ນ (4×11 · 48×24 ມມ.)",
        label_en: "A4 Sticker Sheet — 44 Labels (4×11 · 48×24mm)",
        width_mm: 48,
        height_mm: 24,
        width_px_203dpi: 384,
        height_px_203dpi: 192,
        a4_columns: Some(4),
        a4_rows: Some(11),
        a4_margin_top_mm: Some(11),
        a4_margin_left_mm: Some(6),
        a4_gap_x_mm: Some(2),
        a4_gap_y_mm: Some(1),
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Receipt80mm,
        kind: BarcodeLabelPresetKind::ReceiptStrip,
        label_th: "เครื่องพิมพ์ใบเสร็จความร้อน 80 มม. (576 dots)",
        label_lo: "ເຄື່ອງພິມໃບບິນຄວາມຮ້ອນ 80 ມມ. (576 dots)",
        label_en: "80mm Thermal Receipt Roll (576 dots)",
        width_mm: 72,
        height_mm: 35,
        width_px_203dpi: 576,
        height_px_203dpi: 280,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
    BarcodeLabelSizePreset {
        id: BarcodeLabelSizePresetId::Receipt58mm,
        kind: BarcodeLabelPresetKind::ReceiptStrip,
        label_th: "เครื่องพิมพ์ใบเสร็จความร้อน 58 มม. (384 dots)",
        label_lo: "ເຄື່ອງພິມໃບບິນຄວາມຮ້ອນ 58 ມມ. (384 dots)",
        label_en: "58mm Thermal Receipt Roll (384 dots)",
        width_mm: 48,
        height_mm: 30,
        width_px_203dpi: 384,
        height_px_203dpi: 240,
        a4_columns: None,
        a4_rows: None,
        a4_margin_top_mm: None,
        a4_margin_left_mm: None,
        a4_gap_x_mm: None,
        a4_gap_y_mm: None,
    },
];

pub fn get_barcode_label_size_preset(id: BarcodeLabelSizePresetId) -> &'static BarcodeLabelSizePreset {
    BARCODE_LABEL_SIZE_PRESETS
        .iter()
        .find(|p| p.id == id)
        .unwrap_or(&BARCODE_LABEL_SIZE_PRESETS[0])
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLabelTemplateOptions {
    pub show_store_name: bool,
    pub show_item_name: bool,
    pub show_variant_name: bool,
    pub show_price: bool,
    pub show_sku: bool,
    pub show_unit: bool,
    pub show_barcode_text: bool,
    pub symbology: BarcodeSymbology,
}

impl Default for BarcodeLabelTemplateOptions {
    fn default() -> Self {
        Self {
            show_store_name: true,
            show_item_name: true,
            show_variant_name: false,
            show_price: true,
            show_sku: true,
            show_unit: true,
            show_barcode_text: true,
            symbology: BarcodeSymbology::Auto,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLabelPrinterConfigDto {
    pub mode: BarcodeLabelTargetMode,
    pub tcp_host: String,
    pub tcp_port: u16,
    pub windows_printer_name: String,
    pub default_preset_id: BarcodeLabelSizePresetId,
    pub gap_mm: u16,
    pub template: BarcodeLabelTemplateOptions,
}

impl Default for BarcodeLabelPrinterConfigDto {
    fn default() -> Self {
        Self {
            mode: BarcodeLabelTargetMode::A4Sheet,
            tcp_host: "192.168.1.201".to_string(),
            tcp_port: 9100,
            windows_printer_name: String::new(),
            default_preset_id: BarcodeLabelSizePresetId::A4_30Up,
            gap_mm: 2,
            template: BarcodeLabelTemplateOptions::default(),
        }
    }
}

pub fn normalize_barcode_label_config(
    raw: Option<&BarcodeLabelPrinterConfigDto>,
) -> BarcodeLabelPrinterConfigDto {
    let Some(src) = raw else {
        return BarcodeLabelPrinterConfigDto::default();
    };
    let tcp_port = if src.tcp_port >= 1 { src.tcp_port } else { 9100 };
    let gap_mm = src.gap_mm.min(15);
    let tcp_host = if src.tcp_host.trim().is_empty() {
        "192.168.1.201".to_string()
    } else {
        src.tcp_host.trim().to_string()
    };
    BarcodeLabelPrinterConfigDto {
        mode: src.mode,
        tcp_host,
        tcp_port,
        windows_printer_name: src.windows_printer_name.trim().to_string(),
        default_preset_id: src.default_preset_id,
        gap_mm,
        template: src.template.clone(),
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLabelPrintItemDto {
    pub variant_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub sku: String,
    pub barcode_value: String,
    pub unit_name: String,
    pub price_satang: Satang,
    pub price_formatted: String,
    pub copies: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub custom_sub_label: Option<String>,
}
