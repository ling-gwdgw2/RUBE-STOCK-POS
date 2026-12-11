//! Strongly typed HTTP DTOs for `/api/health`, `/api/onboarding/*`, `/api/bootstrap`, and `/api/cluster/*`.

use crate::auth_rbac::ProfileFeatureFlags;
use crate::media_usb_reports::{
    BackupFileEntryDto, PrinterHardwareConfig, UsbBackupConfigStatusDto,
};
use rube_cluster_gateway::{ClusterNodeRoleState, NetworkOperatingMode};
use rube_core_engine::repositories::inventory_po_transfer::LedgerConservationMismatch;
use rube_core_engine::repositories::types::{
    CategoryDto, FirstRunOnboardingResult, KitchenOrderTicketDto, ModifierGroupWithItemsDto,
    OutletDto, StaffUserDto, StoreIdentitySettingsDto, SupplierDto,
};
use rube_hal_drivers::printer::DiscoveredSystemPrinter;
use rube_hal_drivers::ups::{UpsProtectionState, UpsUiAlertBannerDto};
use rube_shared_contracts::barcode_printing::BarcodeLabelPrinterConfigDto;
use rube_shared_contracts::cloud_companion::CloudCompanionStatusDto;
use rube_shared_contracts::currency::FiscalConfigDto;
use rube_shared_contracts::ipc_commands::{
    BomEdgeDto, BusinessProfile, HeldBillRecordDto, ModifierDto, PosShiftDto, UserRole,
};
use rube_shared_contracts::qr_ordering::{
    GuestOrderRecordDto, GuestServiceCallDto, QrOrderingConfigDto, QrOrderingRuntimeStatusDto,
    TableQrSessionDto,
};
use rube_shared_contracts::staff_scanner::{StaffScannerConfigDto, StaffScannerRuntimeStatusDto};
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponseDto {
    pub ok: bool,
    pub service: &'static str,
    pub version: String,
    pub cipher_version: String,
    pub onboarded: bool,
    pub ups_state: UpsProtectionState,
    pub terminal_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingStatusResponseDto {
    pub onboarded: bool,
    pub require_first_run_wizard: bool,
    pub force_wizard_preview: bool,
    pub should_show_wizard: bool,
    pub keystore_manifest_exists: bool,
    pub store_name: Option<String>,
    pub business_profile: Option<BusinessProfile>,
    pub fiscal_config: Option<FiscalConfigDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecoveryKitFileDto {
    pub format: &'static str,
    pub terminal_id: String,
    pub outlet_id: String,
    pub owner_user_id: String,
    pub key_id: String,
    pub dek_fingerprint_sha256_hex: String,
    pub recovery_passphrase: String,
    pub keystore_manifest_path: String,
    pub note: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingCompleteResponseDto {
    #[serde(flatten)]
    pub onboarding: FirstRunOnboardingResult,
    pub ok: bool,
    pub session_token: String,
    pub expires_at_ms: i64,
    pub expires_at: String,
    pub keystore_manifest_exists: bool,
    pub recovery_kit_filename: String,
    pub recovery_kit_content: String,
    pub owner_user: StaffUserDto,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_shift: Option<PosShiftDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_settings: Option<StoreIdentitySettingsDto>,
    pub recovery_key_formatted: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OnboardingPreviewModeResponseDto {
    pub ok: bool,
    pub force_wizard_preview: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPrinterSummaryDto {
    pub ready: bool,
    pub pending_queue_length: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapPrinterSpoolerSummaryDto {
    pub ready: bool,
    pub pending_queue_length: usize,
    pub completed_history_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapLockedStaffUserDto {
    pub id: String,
    pub display_name: String,
    pub role: UserRole,
    pub active: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapLockedStoreSettingsDto {
    pub store_name: String,
    pub branch_code: String,
    pub outlet_code: String,
    pub tax_id: String,
    pub business_profile: BusinessProfile,
    pub fiscal_config: FiscalConfigDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapLockedPrinterConfigDto {
    pub paper_width_mm: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapLedgerInvariantDto {
    pub valid: bool,
    pub mismatches: Vec<LedgerConservationMismatch>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapIpcStatsDto {
    pub reads_routed: u64,
    pub writes_routed: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapClusterStatusDto {
    pub operating_mode: NetworkOperatingMode,
    pub role_state: ClusterNodeRoleState,
    pub cluster_epoch: u64,
    pub current_epoch: u64,
    pub terminal_id: String,
    pub global_tx_seq: u64,
    pub should_bind_tcp_listener: bool,
    pub ipc_stats: BootstrapIpcStatsDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapQrOrderingSummaryDto {
    pub config: QrOrderingConfigDto,
    pub status: QrOrderingRuntimeStatusDto,
    pub pending_orders_count: usize,
    pub open_service_calls_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapStaffScannerSummaryDto {
    pub config: StaffScannerConfigDto,
    pub status: StaffScannerRuntimeStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapUnonboardedResponseDto {
    pub onboarded: bool,
    pub requires_onboarding: bool,
    pub is_session_authenticated: bool,
    pub is_preview_wizard: bool,
    pub require_first_run_wizard: bool,
    pub force_wizard_preview: bool,
    pub enforce_api_session_auth: bool,
    pub current_user: Option<StaffUserDto>,
    pub staff_users: Vec<StaffUserDto>,
    pub fiscal_config: FiscalConfigDto,
    pub profile: BusinessProfile,
    pub business_profile: BusinessProfile,
    pub feature_flags: ProfileFeatureFlags,
    pub active_shift: Option<serde_json::Value>,
    pub catalog: Vec<serde_json::Value>,
    pub catalog_detailed: Vec<serde_json::Value>,
    pub categories: Vec<CategoryDto>,
    pub suppliers: Vec<SupplierDto>,
    pub outlets: Vec<OutletDto>,
    pub bom_edges: Vec<BomEdgeDto>,
    pub modifiers: Vec<ModifierDto>,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
    pub kds_tickets: Vec<KitchenOrderTicketDto>,
    pub recent_orders: Vec<serde_json::Value>,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub shifts_history: Vec<serde_json::Value>,
    pub drawer_movements: Vec<serde_json::Value>,
    pub usb_backups: Vec<BackupFileEntryDto>,
    pub ups_banner: UpsUiAlertBannerDto,
    pub printer: BootstrapPrinterSummaryDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapLockedResponseDto {
    pub onboarded: bool,
    pub requires_onboarding: bool,
    pub authenticated: bool,
    pub is_session_authenticated: bool,
    pub is_preview_wizard: bool,
    pub enforce_api_session_auth: bool,
    pub current_user: Option<StaffUserDto>,
    pub outlet_id: String,
    pub terminal_id: String,
    pub store_settings: BootstrapLockedStoreSettingsDto,
    pub fiscal_config: FiscalConfigDto,
    pub printer_config: BootstrapLockedPrinterConfigDto,
    pub ledger_invariant: Option<BootstrapLedgerInvariantDto>,
    pub profile: BusinessProfile,
    pub business_profile: BusinessProfile,
    pub feature_flags: ProfileFeatureFlags,
    pub staff_users: Vec<BootstrapLockedStaffUserDto>,
    pub active_shift: Option<serde_json::Value>,
    pub catalog: Vec<serde_json::Value>,
    pub catalog_detailed: Vec<serde_json::Value>,
    pub categories: Vec<CategoryDto>,
    pub suppliers: Vec<SupplierDto>,
    pub outlets: Vec<OutletDto>,
    pub bom_edges: Vec<BomEdgeDto>,
    pub modifiers: Vec<ModifierDto>,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
    pub kds_tickets: Vec<KitchenOrderTicketDto>,
    pub recent_orders: Vec<serde_json::Value>,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub shifts_history: Vec<serde_json::Value>,
    pub drawer_movements: Vec<serde_json::Value>,
    pub usb_backups: Vec<BackupFileEntryDto>,
    pub ups_state: UpsProtectionState,
    pub ups_banner: UpsUiAlertBannerDto,
    pub ups_alert_banner: UpsUiAlertBannerDto,
    pub printer: BootstrapPrinterSummaryDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapFullResponseDto {
    pub onboarded: bool,
    pub requires_onboarding: bool,
    pub authenticated: bool,
    pub is_session_authenticated: bool,
    pub is_preview_wizard: bool,
    pub enforce_api_session_auth: bool,
    pub current_user: Option<StaffUserDto>,
    pub outlet_id: String,
    pub terminal_id: String,
    pub outlets: Vec<OutletDto>,
    pub store_settings: StoreIdentitySettingsDto,
    pub fiscal_config: FiscalConfigDto,
    pub profile: BusinessProfile,
    pub business_profile: BusinessProfile,
    pub feature_flags: ProfileFeatureFlags,
    pub staff_users: Vec<StaffUserDto>,
    pub categories: Vec<CategoryDto>,
    pub catalog: Vec<serde_json::Value>,
    pub catalog_detailed: Vec<serde_json::Value>,
    pub modifiers: Vec<ModifierDto>,
    pub modifier_groups: Vec<ModifierGroupWithItemsDto>,
    pub bom_edges: Vec<BomEdgeDto>,
    pub suppliers: Vec<SupplierDto>,
    pub active_shift: serde_json::Value,
    pub shifts_history: Vec<serde_json::Value>,
    pub drawer_movements: Vec<serde_json::Value>,
    pub z_report: serde_json::Value,
    pub recent_orders: serde_json::Value,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub kds_tickets: Vec<KitchenOrderTicketDto>,
    pub valuation_report: serde_json::Value,
    pub margin_report: serde_json::Value,
    pub abb_report: serde_json::Value,
    pub printer_config: PrinterHardwareConfig,
    pub barcode_label_config: BarcodeLabelPrinterConfigDto,
    pub system_printers: Vec<DiscoveredSystemPrinter>,
    pub printer: BootstrapPrinterSummaryDto,
    pub printer_spooler: BootstrapPrinterSpoolerSummaryDto,
    pub ups_state: UpsProtectionState,
    pub ups_banner: UpsUiAlertBannerDto,
    pub ups_alert_banner: UpsUiAlertBannerDto,
    pub ups_checkpoint_count: u64,
    pub cluster: BootstrapClusterStatusDto,
    pub cluster_status: BootstrapClusterStatusDto,
    pub ledger_invariant: BootstrapLedgerInvariantDto,
    pub usb_backup_config: Option<UsbBackupConfigStatusDto>,
    pub usb_backups: Vec<BackupFileEntryDto>,
    pub usb_backup_files: Vec<BackupFileEntryDto>,
    pub qr_ordering_config: QrOrderingConfigDto,
    pub qr_ordering_status: QrOrderingRuntimeStatusDto,
    pub qr_guest_orders: Vec<GuestOrderRecordDto>,
    pub qr_table_sessions: Vec<TableQrSessionDto>,
    pub qr_service_calls: Vec<GuestServiceCallDto>,
    pub qr_ordering: BootstrapQrOrderingSummaryDto,
    pub staff_pending_drafts_count: usize,
    pub staff_scanner_status: StaffScannerRuntimeStatusDto,
    pub staff_scanner: BootstrapStaffScannerSummaryDto,
    pub cloud_companion_status: Option<CloudCompanionStatusDto>,
    pub cloud_companion: Option<CloudCompanionStatusDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum BootstrapResponseDto {
    Unonboarded(Box<BootstrapUnonboardedResponseDto>),
    Locked(Box<BootstrapLockedResponseDto>),
    Full(Box<BootstrapFullResponseDto>),
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStatusInnerDto {
    pub operating_mode: NetworkOperatingMode,
    pub role_state: ClusterNodeRoleState,
    pub cluster_epoch: u64,
    pub terminal_id: String,
    pub global_tx_seq: u64,
    pub should_bind_tcp_listener: bool,
    pub listener_running: bool,
    pub bound_port: u16,
    pub mdns_active: bool,
    pub mdns_broadcast_count: u64,
    pub ca_fingerprint_sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStatusResponseDto {
    pub cluster: ClusterStatusInnerDto,
    pub ipc_reads_routed: u64,
    pub ipc_writes_routed: u64,
    pub cipher_version: String,
    pub status: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterMdnsAdvertisementDto {
    pub service_type: String,
    pub ip_address: String,
    pub port: u16,
    pub txt_records: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterOpenPinResponseDto {
    pub pairing_pin: String,
    pub operating_mode: NetworkOperatingMode,
    pub listener_running: bool,
    pub bound_port: u16,
    pub ca_cert_pem: Option<String>,
    pub ca_fingerprint_sha256: Option<String>,
    pub mdns_active: bool,
    pub mdns_advertisement: ClusterMdnsAdvertisementDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterStopResponseDto {
    pub ok: bool,
    pub operating_mode: NetworkOperatingMode,
    pub listener_running: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClusterRecoverQuarantineResponseDto {
    pub ok: bool,
    pub role_state: ClusterNodeRoleState,
    pub cluster_epoch: u64,
    pub leader_terminal_id: String,
}
