//! Strongly typed HTTP DTOs for `/api/warehouse/*` and barcode label routes.

use rube_core_engine::repositories::inventory_po_transfer::LedgerConservationResult;
use rube_core_engine::repositories::types::{
    InventoryLedgerEntryDto, OutletDto, PoReceivePreviewLine, PurchaseOrderHistoryDto,
    TransferOrderHistoryDto,
};
use rube_shared_contracts::barcode_printing::{
    BarcodeLabelPrinterConfigDto, BarcodeLabelTargetMode,
};
use rube_shared_contracts::currency::CountryCode;
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoPreviewResponseDto {
    pub lines: Vec<PoReceivePreviewLine>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PoHistoryResponseDto {
    pub purchase_orders: Vec<PurchaseOrderHistoryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OutletsListResponseDto {
    pub outlets: Vec<OutletDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RegisterOutletResponseDto {
    pub ok: bool,
    pub outlets: Vec<OutletDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferHistoryResponseDto {
    pub transfers: Vec<TransferOrderHistoryDto>,
    pub outlets: Vec<OutletDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WarehouseLedgerResponseDto {
    pub ledger: Vec<InventoryLedgerEntryDto>,
    pub transactions: Vec<InventoryLedgerEntryDto>,
    pub invariant: Option<LedgerConservationResult>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BarcodeLabelConfigResponseDto {
    pub barcode_label_config: BarcodeLabelPrinterConfigDto,
    pub config: BarcodeLabelPrinterConfigDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveBarcodeLabelConfigResponseDto {
    pub ok: bool,
    pub barcode_label_config: BarcodeLabelPrinterConfigDto,
    pub config: BarcodeLabelPrinterConfigDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateEan13ResponseDto {
    pub ok: bool,
    pub barcode: String,
    pub country_code: CountryCode,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintBarcodeLabelsResponseDto {
    pub ok: bool,
    pub protocol: &'static str,
    pub target_mode: BarcodeLabelTargetMode,
    pub mode: BarcodeLabelTargetMode,
    pub transport_mode: &'static str,
    pub total_items_count: usize,
    pub total_labels_count: u64,
    pub frames_count: usize,
    pub packets_count: usize,
    pub max_packet_byte_length: usize,
    pub wire_byte_length: usize,
    pub bytes_written: usize,
    pub bytes_sent: usize,
    pub dispatched_to_hardware: bool,
}
