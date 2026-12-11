//! Cloud Companion (Owner PWA + FCM) & Ed25519 Auto-Update Shared Contracts (`cloud_companion.rs`)

use crate::fixed_point::{MilliUnit, Satang};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub const CURRENT_RUBE_POS_VERSION: &str = "4.0.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CloudOutboxEventType {
    VoidOrder,
    ShiftClosed,
    LowStock,
    UpsPowerAlert,
    DailySummarySnapshot,
    TestAlert,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CloudOutboxStatus {
    Pending,
    Delivered,
    FailedPermanent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudAlertTogglesDto {
    pub void_order: bool,
    pub shift_closed: bool,
    pub low_stock: bool,
    pub ups_power_alert: bool,
}

impl Default for CloudAlertTogglesDto {
    fn default() -> Self {
        Self {
            void_order: true,
            shift_closed: true,
            low_stock: true,
            ups_power_alert: true,
        }
    }
}

pub const DEFAULT_ALLOWED_DOWNLOAD_HOSTS: &[&str] = &[
    "rubepos.com",
    "www.rubepos.com",
    "rube-pos-app.web.app",
    "rube-pos-app.firebaseapp.com",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
    "firebasestorage.googleapis.com",
    "storage.googleapis.com",
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCompanionConfigDto {
    pub enabled: bool,
    pub api_base_url: String,
    pub web_portal_base_url: String,
    pub linked_store_id: String,
    pub linked_terminal_id: String,
    pub linked_owner_label: String,
    pub linked_at_iso: Option<String>,
    pub sync_interval_seconds: i64,
    pub alert_toggles: CloudAlertTogglesDto,
    pub auto_update_enabled: bool,
    pub release_feed_url: String,
    pub allowed_download_hosts: Vec<String>,
    pub last_checked_update_at_iso: Option<String>,
    pub last_delivered_at_iso: Option<String>,
    pub last_sync_error: Option<String>,
}

impl Default for CloudCompanionConfigDto {
    fn default() -> Self {
        Self {
            enabled: false,
            api_base_url: "https://asia-southeast1-rube-pos-app.cloudfunctions.net".into(),
            web_portal_base_url: "https://rube-pos-app.firebaseapp.com".into(),
            linked_store_id: String::new(),
            linked_terminal_id: String::new(),
            linked_owner_label: String::new(),
            linked_at_iso: None,
            sync_interval_seconds: 30,
            alert_toggles: CloudAlertTogglesDto::default(),
            auto_update_enabled: false,
            release_feed_url: "https://rube-pos-app.firebaseapp.com/releases/latest.json".into(),
            allowed_download_hosts: DEFAULT_ALLOWED_DOWNLOAD_HOSTS
                .iter()
                .map(|s| (*s).to_string())
                .collect(),
            last_checked_update_at_iso: None,
            last_delivered_at_iso: None,
            last_sync_error: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudCompanionStatusDto {
    pub config: CloudCompanionConfigDto,
    pub has_terminal_token: bool,
    pub pending_outbox_count: i64,
    pub delivered_outbox_count: i64,
    pub failed_outbox_count: i64,
    pub worker_running: bool,
    pub paused_by_ups_low_battery: bool,
    pub current_app_version: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudOutboxRecordDto {
    pub id: String,
    pub idempotency_key: String,
    pub event_type: CloudOutboxEventType,
    pub outlet_id: String,
    pub payload_json: String,
    pub status: CloudOutboxStatus,
    pub attempts: i64,
    pub next_retry_at_iso: String,
    pub last_error: Option<String>,
    pub created_at_iso: String,
    pub delivered_at_iso: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPaymentBreakdownEntryDto {
    pub method: String,
    pub amount_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudVoidOrderPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub total_satang: Satang,
    pub currency_code: String,
    pub void_reason: String,
    pub voided_by_name: String,
    pub voided_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudShiftClosedPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub shift_id: String,
    pub shift_number: String,
    pub closed_by_name: String,
    pub closed_at_iso: String,
    pub currency_code: String,
    pub gross_sales_satang: Satang,
    pub net_sales_satang: Satang,
    pub total_void_satang: Satang,
    pub transaction_count: i64,
    pub void_count: i64,
    pub expected_cash_satang: Satang,
    pub counted_cash_satang: Satang,
    pub cash_variance_satang: Satang,
    pub payment_breakdown: Vec<CloudPaymentBreakdownEntryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLowStockItemDto {
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub unit_name: String,
    pub in_stock_milli: MilliUnit,
    pub low_stock_threshold_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudLowStockPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub items: Vec<CloudLowStockItemDto>,
    pub checked_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudUpsPowerAlertPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub protection_state: String,
    pub ac_present: bool,
    pub battery_charge_percent: u8,
    pub estimated_runtime_seconds: u32,
    pub wal_checkpoint_flushed: bool,
    pub occurred_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudDailySummarySnapshotPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub business_date_ymd: String,
    pub currency_code: String,
    pub country_code: String,
    pub profile: String,
    pub gross_sales_satang: Satang,
    pub net_sales_satang: Satang,
    pub total_tax_satang: Satang,
    pub total_discount_satang: Satang,
    pub total_void_satang: Satang,
    pub completed_order_count: i64,
    pub void_order_count: i64,
    pub active_shift_number: Option<String>,
    pub low_stock_count: i64,
    pub payment_breakdown: Vec<CloudPaymentBreakdownEntryDto>,
    pub snapshot_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudTestAlertPayloadDto {
    pub outlet_id: String,
    pub store_name: String,
    pub requested_by_name: String,
    pub sent_at_iso: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPairingStartResponseDto {
    pub code6: String,
    pub qr_payload_url: String,
    pub expires_at_iso: String,
    pub poll_interval_ms: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CloudPairingPollStatus {
    Pending,
    Claimed,
    Expired,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudPairingPollResponseDto {
    pub status: CloudPairingPollStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_store_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_terminal_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_owner_label: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedReleaseNotesDto {
    pub lo: String,
    pub th: String,
    pub en: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UnsignedReleaseManifestDto {
    pub product: String,
    pub version: String,
    pub download_url: String,
    pub sha256_hex: String,
    pub size_bytes: u64,
    pub min_schema_version: u32,
    pub release_notes: SignedReleaseNotesDto,
    pub published_at_iso: String,
    pub key_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignedReleaseManifestDto {
    pub product: String,
    pub version: String,
    pub download_url: String,
    pub sha256_hex: String,
    pub size_bytes: u64,
    pub min_schema_version: u32,
    pub release_notes: SignedReleaseNotesDto,
    pub published_at_iso: String,
    pub key_id: String,
    pub ed25519_signature_base64: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoUpdateCheckResultDto {
    pub current_version: String,
    pub update_available: bool,
    pub verified_signature: bool,
    pub manifest: Option<SignedReleaseManifestDto>,
    pub checked_at_iso: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rejected_reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoUpdateApplyResultDto {
    pub ok: bool,
    pub target_version: String,
    pub downloaded_installer_path: String,
    pub verified_sha256_hex: String,
    pub pre_update_backup_path: String,
    pub installer_launched: bool,
    pub dry_run: bool,
}

pub fn normalize_cloud_companion_config(
    raw: Option<&CloudCompanionConfigDto>,
) -> CloudCompanionConfigDto {
    let Some(src) = raw else {
        return CloudCompanionConfigDto::default();
    };
    let mut seen_hosts = HashSet::new();
    let mut allowed_hosts = Vec::new();
    for h in &src.allowed_download_hosts {
        let low = h.trim().to_ascii_lowercase();
        if !low.is_empty() && seen_hosts.insert(low.clone()) {
            allowed_hosts.push(low);
        }
    }
    if allowed_hosts.is_empty() {
        allowed_hosts = DEFAULT_ALLOWED_DOWNLOAD_HOSTS
            .iter()
            .map(|s| (*s).to_string())
            .collect();
    }

    CloudCompanionConfigDto {
        enabled: src.enabled,
        api_base_url: src.api_base_url.trim().trim_end_matches('/').to_string(),
        web_portal_base_url: src
            .web_portal_base_url
            .trim()
            .trim_end_matches('/')
            .to_string(),
        linked_store_id: src.linked_store_id.trim().to_string(),
        linked_terminal_id: src.linked_terminal_id.trim().to_string(),
        linked_owner_label: src.linked_owner_label.trim().to_string(),
        linked_at_iso: src
            .linked_at_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from),
        sync_interval_seconds: src.sync_interval_seconds.clamp(5, 300),
        alert_toggles: src.alert_toggles.clone(),
        auto_update_enabled: src.auto_update_enabled,
        release_feed_url: src.release_feed_url.trim().to_string(),
        allowed_download_hosts: allowed_hosts,
        last_checked_update_at_iso: src
            .last_checked_update_at_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from),
        last_delivered_at_iso: src
            .last_delivered_at_iso
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from),
        last_sync_error: src
            .last_sync_error
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(400).collect()),
    }
}

pub fn parse_semver_triplet(version: &str) -> Option<(u64, u64, u64)> {
    let trimmed = version.trim();
    let stripped = trimmed.strip_prefix('v').unwrap_or(trimmed);
    let mut parts = stripped.split('.');
    let major: u64 = parts.next()?.parse().ok()?;
    let minor: u64 = parts.next()?.parse().ok()?;
    let patch: u64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn compare_semver(a: &str, b: &str) -> Result<std::cmp::Ordering, String> {
    let pa = parse_semver_triplet(a)
        .ok_or_else(|| format!("Invalid semantic version comparison: \"{a}\" vs \"{b}\""))?;
    let pb = parse_semver_triplet(b)
        .ok_or_else(|| format!("Invalid semantic version comparison: \"{a}\" vs \"{b}\""))?;
    Ok(pa.cmp(&pb))
}

fn canonicalize_json_value(value: serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Array(arr) => {
            serde_json::Value::Array(arr.into_iter().map(canonicalize_json_value).collect())
        }
        serde_json::Value::Object(map) => {
            let mut sorted: BTreeMap<String, serde_json::Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k, canonicalize_json_value(v));
            }
            let out: serde_json::Map<String, serde_json::Value> = sorted.into_iter().collect();
            serde_json::Value::Object(out)
        }
        other => other,
    }
}

/// Produces deterministic UTF-8 canonical JSON byte-for-byte identical to TypeScript `canonicalizeReleaseManifestForSigning`.
pub fn canonicalize_release_manifest_for_signing(manifest: &UnsignedReleaseManifestDto) -> String {
    let normalized = UnsignedReleaseManifestDto {
        product: manifest.product.clone(),
        version: manifest.version.clone(),
        download_url: manifest.download_url.clone(),
        sha256_hex: manifest.sha256_hex.to_ascii_lowercase(),
        size_bytes: manifest.size_bytes,
        min_schema_version: manifest.min_schema_version,
        release_notes: manifest.release_notes.clone(),
        published_at_iso: manifest.published_at_iso.clone(),
        key_id: manifest.key_id.clone(),
    };
    let val = serde_json::to_value(normalized).unwrap_or(serde_json::Value::Null);
    serde_json::to_string(&canonicalize_json_value(val)).unwrap_or_default()
}

pub fn canonicalize_signed_release_manifest_for_signing(
    manifest: &SignedReleaseManifestDto,
) -> String {
    let unsigned = UnsignedReleaseManifestDto {
        product: manifest.product.clone(),
        version: manifest.version.clone(),
        download_url: manifest.download_url.clone(),
        sha256_hex: manifest.sha256_hex.clone(),
        size_bytes: manifest.size_bytes,
        min_schema_version: manifest.min_schema_version,
        release_notes: manifest.release_notes.clone(),
        published_at_iso: manifest.published_at_iso.clone(),
        key_id: manifest.key_id.clone(),
    };
    canonicalize_release_manifest_for_signing(&unsigned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cmp::Ordering;

    #[test]
    fn test_semver_and_canonical_manifest_json_order() {
        assert_eq!(compare_semver("v3.3.1", "3.4.0").unwrap(), Ordering::Less);
        assert_eq!(compare_semver("4.0.0", "3.3.1").unwrap(), Ordering::Greater);

        let manifest = UnsignedReleaseManifestDto {
            product: "RUBE-STOCK-POS".into(),
            version: "4.0.0".into(),
            download_url: "https://rubepos.com/releases/Setup.exe".into(),
            sha256_hex: "ABCDEF0123456789".into(),
            size_bytes: 12_345_678,
            min_schema_version: 2,
            release_notes: SignedReleaseNotesDto {
                lo: "L".into(),
                th: "T".into(),
                en: "E".into(),
            },
            published_at_iso: "2026-12-07T00:00:00Z".into(),
            key_id: "rube-ed25519-test".into(),
        };
        let canonical = canonicalize_release_manifest_for_signing(&manifest);
        assert_eq!(
            canonical,
            r#"{"downloadUrl":"https://rubepos.com/releases/Setup.exe","keyId":"rube-ed25519-test","minSchemaVersion":2,"product":"RUBE-STOCK-POS","publishedAtIso":"2026-12-07T00:00:00Z","releaseNotes":{"en":"E","lo":"L","th":"T"},"sha256Hex":"abcdef0123456789","sizeBytes":12345678,"version":"4.0.0"}"#
        );
    }
}
