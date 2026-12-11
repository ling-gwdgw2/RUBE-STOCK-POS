//! Strongly typed HTTP DTOs for `/api/qr-ordering/*`, `/api/cloud/*`, and `/api/update/*` routes.

use crate::cloud_sync::FlushOutboxResultDto;
use rube_core_engine::repositories::qr_guest::AcceptGuestOrderResult;
use rube_core_engine::repositories::types::KitchenOrderTicketDto;
use rube_shared_contracts::cloud_companion::{
    AutoUpdateApplyResultDto, AutoUpdateCheckResultDto, CloudCompanionConfigDto,
    CloudCompanionStatusDto, CloudOutboxRecordDto, CloudPairingPollResponseDto,
    CloudPairingStartResponseDto,
};
use rube_shared_contracts::ipc_commands::HeldBillRecordDto;
use rube_shared_contracts::qr_ordering::{
    GuestOrderRecordDto, GuestServiceCallDto, NfcRecordLayout, NfcTagChipType, NfcTagMode,
    QrOrderingConfigDto, QrOrderingRuntimeStatusDto, TableQrSessionDto,
};
use serde::Serialize;

/// Merges a partial JSON config patch into the persisted `QrOrderingConfigDto`, extracting any optional `outletId`.
pub fn merge_qr_ordering_config_patch(
    current: &QrOrderingConfigDto,
    patch: &serde_json::Value,
    default_outlet_id: &str,
) -> Result<(QrOrderingConfigDto, String), String> {
    let mut outlet_id = default_outlet_id.to_string();
    let mut merged = serde_json::to_value(current).map_err(|e| e.to_string())?;
    if let (Some(dst), Some(src)) = (merged.as_object_mut(), patch.as_object()) {
        for (k, v) in src {
            if k == "outletId" {
                if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                    outlet_id = s.to_string();
                }
                continue;
            }
            dst.insert(k.clone(), v.clone());
        }
    }
    let parsed: QrOrderingConfigDto =
        serde_json::from_value(merged).map_err(|e| format!("HTTP 400 Invalid QR config patch: {e}"))?;
    Ok((parsed, outlet_id))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrOrderingStatusResponseDto {
    pub config: QrOrderingConfigDto,
    pub status: QrOrderingRuntimeStatusDto,
    pub wifi_qr_payload: String,
    pub table_sessions: Vec<TableQrSessionDto>,
    pub orders: Vec<GuestOrderRecordDto>,
    pub service_calls: Vec<GuestServiceCallDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrOrderingConfigUpdateResponseDto {
    pub ok: bool,
    pub config: QrOrderingConfigDto,
    pub status: QrOrderingRuntimeStatusDto,
    pub table_sessions: Vec<TableQrSessionDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrNfcTagEntryDto {
    pub table_label: String,
    pub nfc_menu_url: String,
    pub nfc_tag_mode: NfcTagMode,
    pub nfc_record_layout: NfcRecordLayout,
    pub nfc_chip_type: NfcTagChipType,
    pub has_active_signed_session: bool,
    pub ndef_bytes_length: usize,
    pub usable_chip_bytes: usize,
    pub fits_selected_chip: bool,
    pub ndef_message_base64: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrNfcTagsResponseDto {
    pub config: QrOrderingConfigDto,
    pub status: QrOrderingRuntimeStatusDto,
    pub wifi_only_wsc_base64: Option<String>,
    pub tags: Vec<QrNfcTagEntryDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrBrandAssetResponseDto {
    pub ok: bool,
    pub kind: String,
    pub filename: Option<String>,
    pub image_url: Option<String>,
    pub config: QrOrderingConfigDto,
    pub status: QrOrderingRuntimeStatusDto,
    pub table_sessions: Vec<TableQrSessionDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrBrandPreviewResponseDto {
    pub ok: bool,
    pub html: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrTableSessionsListResponseDto {
    pub sessions: Vec<TableQrSessionDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrOpenTableSessionResponseDto {
    pub ok: bool,
    pub session: TableQrSessionDto,
    pub table_sessions: Vec<TableQrSessionDto>,
    pub qr_url: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrRevokeTableSessionResponseDto {
    pub ok: bool,
    pub revoked: bool,
    pub revoked_count: usize,
    pub table_sessions: Vec<TableQrSessionDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrGuestOrdersListResponseDto {
    pub orders: Vec<GuestOrderRecordDto>,
    pub pending_count: usize,
    pub table_sessions: Vec<TableQrSessionDto>,
    pub status: QrOrderingRuntimeStatusDto,
    pub service_calls: Vec<GuestServiceCallDto>,
    pub pending_service_calls_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrAcceptGuestOrderResponseDto {
    pub ok: bool,
    pub orders: Vec<GuestOrderRecordDto>,
    pub held_bills: Vec<HeldBillRecordDto>,
    pub kds_tickets: Vec<KitchenOrderTicketDto>,
    pub result: AcceptGuestOrderResult,
    #[serde(flatten)]
    pub flattened: AcceptGuestOrderResult,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrRejectGuestOrderResponseDto {
    pub ok: bool,
    pub order: GuestOrderRecordDto,
    pub orders: Vec<GuestOrderRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrServiceCallsListResponseDto {
    pub service_calls: Vec<GuestServiceCallDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QrAckServiceCallResponseDto {
    pub ok: bool,
    pub call: GuestServiceCallDto,
    pub service_calls: Vec<GuestServiceCallDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudStatusResponseDto {
    pub status: CloudCompanionStatusDto,
    pub recent_outbox: Vec<CloudOutboxRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudConfigUpdateResponseDto {
    pub ok: bool,
    pub config: CloudCompanionConfigDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOutboxListResponseDto {
    pub records: Vec<CloudOutboxRecordDto>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPairingStartApiResponseDto {
    pub ok: bool,
    pub pairing: CloudPairingStartResponseDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPairingPollApiResponseDto {
    pub ok: bool,
    pub poll: CloudPairingPollResponseDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudFlushApiResponseDto {
    pub ok: bool,
    pub result: FlushOutboxResultDto,
    pub flush_result: FlushOutboxResultDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTestAlertApiResponseDto {
    pub ok: bool,
    pub enqueued: bool,
    pub flush_result: FlushOutboxResultDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudDisconnectApiResponseDto {
    pub ok: bool,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckApiResponseDto {
    pub ok: bool,
    pub check_result: AutoUpdateCheckResultDto,
    pub result: AutoUpdateCheckResultDto,
    pub status: CloudCompanionStatusDto,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateApplyApiResponseDto {
    pub ok: bool,
    pub apply_result: AutoUpdateApplyResultDto,
    pub result: AutoUpdateApplyResultDto,
    pub status: CloudCompanionStatusDto,
}
