//! Strongly typed HTTP DTOs for `/api/staff-scanner/*` routes.

use crate::media_usb_reports::HydratedCatalogVariantDto;
use rube_shared_contracts::staff_scanner::{
    StaffPairedDeviceDto, StaffProductDraftDto, StaffScannerConfigDto,
    StaffScannerRuntimeStatusDto,
};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerStateResponseDto {
    pub config: StaffScannerConfigDto,
    pub status: StaffScannerRuntimeStatusDto,
    pub devices: Vec<StaffPairedDeviceDto>,
    pub drafts: Vec<StaffProductDraftDto>,
    pub pending_count: usize,
    pub master_dictionary_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerOkStateResponseDto {
    pub ok: bool,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerRevokeDeviceResponseDto {
    pub ok: bool,
    pub device: StaffPairedDeviceDto,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerImportCsvResponseDto {
    pub ok: bool,
    pub imported_count: usize,
    pub total_count: usize,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerApproveDraftResultDto {
    pub draft: StaffProductDraftDto,
    pub variant: HydratedCatalogVariantDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_save_warning: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerApproveDraftResponseDto {
    pub ok: bool,
    pub draft: StaffProductDraftDto,
    pub variant: HydratedCatalogVariantDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub image_save_warning: Option<String>,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerDraftErrorDto {
    pub draft_id: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerApproveAllResponseDto {
    pub ok: bool,
    pub approved_count: usize,
    pub errors: Vec<StaffScannerDraftErrorDto>,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerRejectDraftResponseDto {
    pub ok: bool,
    pub draft: StaffProductDraftDto,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffScannerDeleteDraftResponseDto {
    pub ok: bool,
    pub removed: bool,
    #[serde(flatten)]
    pub state: StaffScannerStateResponseDto,
}
