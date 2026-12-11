//! Strongly typed HTTP DTOs for `/api/shift/*`, `/api/reports/*`, `/api/settings/*`, `/api/usb-backup/*`, and `/api/hal/ups-state`.

use crate::auth_rbac::ProfileFeatureFlags;
use crate::media_usb_reports::{
    BackupFileEntryDto, DiscoveredStorageDriveDto, UsbBackupConfigStatusDto,
};
use rube_core_engine::repositories::types::{
    SecurityAuditLogEntryDto, StaffUserDto, StoreIdentitySettingsDto, UsbBackupExportResult,
};
use rube_hal_drivers::ups::{UpsProtectionState, UpsUiAlertBannerDto};
use rube_shared_contracts::currency::FiscalConfigDto;
use rube_shared_contracts::ipc_commands::{BusinessProfile, PosShiftDto};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenShiftResponseDto {
    pub ok: bool,
    pub shift: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActiveShiftResponseDto {
    pub shift: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShiftHistoryResponseDto {
    pub shifts: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashMovementResponseDto {
    pub ok: bool,
    pub movement: serde_json::Value,
    pub active_shift: serde_json::Value,
    pub drawer_movements: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CashMovementsListResponseDto {
    pub movements: Vec<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseBlindDropResponseDto {
    pub ok: bool,
    pub shift: PosShiftDto,
    pub closed_shift: PosShiftDto,
    pub z_report: serde_json::Value,
    pub usb_backup: Option<UsbBackupExportResult>,
    pub used_fallback_local: bool,
    pub backup_warning_thai: Option<String>,
    pub usb_backup_config: Option<UsbBackupConfigStatusDto>,
    pub usb_backups: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseAndReopenShiftResponseDto {
    pub ok: bool,
    pub closed_shift: PosShiftDto,
    pub z_report: serde_json::Value,
    pub usb_backup: Option<UsbBackupExportResult>,
    pub backup_warning_thai: Option<String>,
    pub usb_backup_config: UsbBackupConfigStatusDto,
    pub usb_backups: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulateYankUsbResponseDto {
    pub ok: bool,
    pub corrupt_filename: String,
    pub usb_backups: Vec<BackupFileEntryDto>,
    pub message: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportsBundleResponseDto {
    pub z_report: Option<serde_json::Value>,
    pub abb_report: Option<serde_json::Value>,
    pub valuation_report: Option<serde_json::Value>,
    pub margin_report: Option<serde_json::Value>,
    pub shifts_history: Vec<serde_json::Value>,
    pub usb_backups: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ZReportResponseDto {
    pub z_report: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AbbTaxReportResponseDto {
    pub abb_report: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValuationReportResponseDto {
    pub valuation_report: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarginReportResponseDto {
    pub margin_report: serde_json::Value,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogsResponseDto {
    pub audit_logs: Vec<SecurityAuditLogEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreSettingsResponseDto {
    pub settings: StoreIdentitySettingsDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStoreSettingsResponseDto {
    pub ok: bool,
    pub store_settings: StoreIdentitySettingsDto,
    pub settings: StoreIdentitySettingsDto,
    pub fiscal_config: Option<FiscalConfigDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FiscalConfigResponseDto {
    pub fiscal_config: FiscalConfigDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFiscalConfigResponseDto {
    pub ok: bool,
    pub fiscal_config: FiscalConfigDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SwitchProfileResponseDto {
    pub ok: bool,
    pub active_profile: BusinessProfile,
    pub business_profile: BusinessProfile,
    pub hmac_signature_hex: Option<String>,
    pub feature_flags: ProfileFeatureFlags,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffUsersListResponseDto {
    pub staff_users: Vec<StaffUserDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertStaffUserResponseDto {
    pub ok: bool,
    pub user: StaffUserDto,
    pub staff_users: Vec<StaffUserDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBackupConfigAndFilesResponseDto {
    pub config: UsbBackupConfigStatusDto,
    pub files: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveUsbBackupConfigResponseDto {
    pub ok: bool,
    pub config: UsbBackupConfigStatusDto,
    pub usb_backup_config: UsbBackupConfigStatusDto,
    pub usb_backups: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbDrivesListResponseDto {
    pub drives: Vec<DiscoveredStorageDriveDto>,
    pub usb_backup_config: UsbBackupConfigStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportUsbBackupResponseDto {
    pub ok: bool,
    pub usb_backup: UsbBackupExportResult,
    pub used_fallback_local: bool,
    pub backup_warning_thai: Option<String>,
    pub usb_backup_config: UsbBackupConfigStatusDto,
    pub usb_backups: Vec<BackupFileEntryDto>,
    pub files: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBackupFilesListResponseDto {
    pub files: Vec<BackupFileEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsStateGetResponseDto {
    pub protection_state: UpsProtectionState,
    pub is_write_locked: bool,
    pub checkpoint_count: u64,
    pub alert_banner: UpsUiAlertBannerDto,
    pub ups_banner: UpsUiAlertBannerDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsStatePostResponseDto {
    pub ok: bool,
    pub protection_state: UpsProtectionState,
    pub is_write_locked: bool,
    pub checkpoint_count: u64,
    pub alert_banner: UpsUiAlertBannerDto,
    pub ups_banner: UpsUiAlertBannerDto,
}
