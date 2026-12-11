//! Staff Mobile Barcode Scanner & Product Draft Intake Repository (`staff_scanner.rs`).
//!
//! Mirrors `packages/ui-presentation/src/server/staff-scanner-store.ts`.
//! Backed by migration `0003` tables (`staff_scanner_kv`, `staff_master_catalog`)
//! and `<state_dir>/draft-images/` for pending draft product photos.

use super::{new_prefixed_id, sha256_hex_str, utc_now_iso, CoreEngine};
use crate::repositories::types::{CatalogVariantDetailDto, UpsertCatalogVariantInput};
use rube_shared_contracts::fixed_point::{MicroBaht, MilliUnit, Satang};
use rube_shared_contracts::ipc_commands::BusinessProfile;
use rube_shared_contracts::staff_scanner::{
    normalize_barcode_key, normalize_staff_scanner_config, parse_master_catalog_csv,
    BarcodeLookupExistingVariantDto, BarcodeLookupMatchedUomPackDto, BarcodeLookupResultDto,
    BarcodeLookupSuggestionDto, BarcodeLookupTier, StaffDraftLookupSource,
    StaffDraftMatchedUomPackDto, StaffPairedDeviceDto, StaffProductDraftDto,
    StaffProductDraftMode, StaffProductDraftStatus, StaffScannerConfigDto,
};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use subtle::ConstantTimeEq;

pub const MAX_DATA_URL_LENGTH: usize = 2_100_000;
pub const MAX_DECODED_IMAGE_BYTES: usize = 1_500_000;
pub const MAX_DEVICES: usize = 50;
pub const MAX_PENDING_DRAFTS: usize = 100;
pub const MAX_STORED_DRAFTS: usize = 400;

const PAIRING_ALPHABET: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const KV_CONFIG: &str = "config";
const KV_PAIRING_CODE: &str = "pairing_code";
const KV_DEVICES: &str = "devices";
const KV_DRAFTS: &str = "drafts";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedDeviceRecord {
    device_id: String,
    device_name: String,
    paired_at_iso: String,
    last_seen_at_iso: String,
    drafts_submitted_count: i64,
    revoked: bool,
    token_hash_hex: String,
}

impl PersistedDeviceRecord {
    fn to_public(&self) -> StaffPairedDeviceDto {
        StaffPairedDeviceDto {
            device_id: self.device_id.clone(),
            device_name: self.device_name.clone(),
            paired_at_iso: self.paired_at_iso.clone(),
            last_seen_at_iso: self.last_seen_at_iso.clone(),
            drafts_submitted_count: self.drafts_submitted_count,
            revoked: self.revoked,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedDraftRecord {
    draft_id: String,
    outlet_id: String,
    mode: StaffProductDraftMode,
    existing_variant_id: Option<String>,
    barcode: String,
    sku: String,
    item_name: String,
    category_id: Option<String>,
    category_name: String,
    unit_name: String,
    price_satang: Satang,
    cost_micro_baht: MicroBaht,
    receive_qty_milli: MilliUnit,
    notes: String,
    image_data_url: Option<String>,
    draft_image_file: Option<String>,
    approved_image_url: Option<String>,
    matched_uom_pack: Option<StaffDraftMatchedUomPackDto>,
    client_submission_key: Option<String>,
    lookup_source: StaffDraftLookupSource,
    submitted_by_device_id: String,
    submitted_by_device_name: String,
    submitted_by_staff_name: String,
    status: StaffProductDraftStatus,
    created_at_iso: String,
    updated_at_iso: String,
    reviewed_by_user_id: Option<String>,
    reviewed_at_iso: Option<String>,
    rejection_reason: Option<String>,
    approved_variant_id: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStaffScannerConfigInput {
    pub enabled: Option<bool>,
    pub port: Option<u16>,
    pub use_https: Option<bool>,
    pub custom_host_override: Option<String>,
    pub enable_online_open_food_facts_lookup: Option<bool>,
    pub default_outlet_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairStaffDeviceResult {
    pub device: StaffPairedDeviceDto,
    pub device_token: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMasterCsvResult {
    pub imported_count: usize,
    pub total_count: usize,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffDraftFilter {
    pub status: Option<StaffProductDraftStatus>,
    pub device_id: Option<String>,
    pub image_url_prefix: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubmitStaffDraftInput {
    pub outlet_id: Option<String>,
    pub mode: StaffProductDraftMode,
    pub existing_variant_id: Option<String>,
    pub barcode: String,
    pub sku: Option<String>,
    pub item_name: String,
    pub category_id: String,
    pub category_name: Option<String>,
    pub unit_name: String,
    pub price_satang: Satang,
    pub cost_micro_baht: MicroBaht,
    pub receive_qty_milli: MilliUnit,
    pub notes: Option<String>,
    pub image_data_url: Option<String>,
    pub matched_uom_pack: Option<StaffDraftMatchedUomPackDto>,
    pub client_submission_key: Option<String>,
    pub lookup_source: Option<StaffDraftLookupSource>,
    pub submitted_by_staff_name: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApproveStaffDraftPatch {
    pub outlet_id: Option<String>,
    pub item_name: Option<String>,
    pub sku: Option<String>,
    pub category_id: Option<String>,
    pub category_name: Option<String>,
    pub unit_name: Option<String>,
    pub price_satang: Option<Satang>,
    pub cost_micro_baht: Option<MicroBaht>,
    pub receive_qty_milli: Option<MilliUnit>,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DecodedDraftImage {
    pub mime: &'static str,
    pub ext: &'static str,
    pub bytes: Vec<u8>,
}

fn generate_pairing_code() -> Result<String, String> {
    let mut rand_bytes = [0u8; 8];
    getrandom::getrandom(&mut rand_bytes).map_err(|e| format!("CSPRNG error: {e}"))?;
    let mut out = String::with_capacity(8);
    for b in rand_bytes {
        out.push(PAIRING_ALPHABET[(b & 0x1f) as usize] as char);
    }
    Ok(out)
}

fn generate_device_token_hex() -> Result<String, String> {
    let mut rand_bytes = [0u8; 24];
    getrandom::getrandom(&mut rand_bytes).map_err(|e| format!("CSPRNG error: {e}"))?;
    Ok(format!("stf_{}", hex::encode(rand_bytes)))
}

fn decode_base64_standard(input: &str) -> Result<Vec<u8>, String> {
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if filtered.is_empty() || filtered.len() % 4 != 0 {
        return Err("HTTP 400 Bad Request: รูปภาพต้องเป็น Base64 ที่ถูกต้อง".to_string());
    }
    let decode_val = |c: u8| -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("HTTP 400 Bad Request: พบอักขระ Base64 ไม่ถูกต้อง".to_string()),
        }
    };

    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    let chunks = filtered.chunks_exact(4);
    let total_chunks = chunks.len();
    for (idx, ch) in chunks.enumerate() {
        let is_last = idx + 1 == total_chunks;
        let pad1 = ch[2] == b'=';
        let pad2 = ch[3] == b'=';
        if (pad1 || pad2) && !is_last {
            return Err("HTTP 400 Bad Request: Base64 padding ไม่ถูกต้อง".to_string());
        }
        if pad1 && !pad2 {
            return Err("HTTP 400 Bad Request: Base64 padding ไม่ถูกต้อง".to_string());
        }
        let a = decode_val(ch[0])?;
        let b = decode_val(ch[1])?;
        let c = if pad1 { 0 } else { decode_val(ch[2])? };
        let d = if pad2 { 0 } else { decode_val(ch[3])? };
        let triple = ((a as u32) << 18) | ((b as u32) << 12) | ((c as u32) << 6) | (d as u32);
        out.push(((triple >> 16) & 0xff) as u8);
        if !pad1 {
            out.push(((triple >> 8) & 0xff) as u8);
        }
        if !pad2 {
            out.push((triple & 0xff) as u8);
        }
        if out.len() > MAX_DECODED_IMAGE_BYTES {
            return Err(
                "HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)".to_string(),
            );
        }
    }
    Ok(out)
}

fn encode_base64_standard(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

pub fn decode_and_verify_draft_image_data_url(raw_url: &str) -> Result<DecodedDraftImage, String> {
    let trimmed = raw_url.trim();
    if trimmed.len() > MAX_DATA_URL_LENGTH {
        return Err(
            "HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)".to_string(),
        );
    }
    let Some((header, b64_payload)) = trimmed.split_once(";base64,") else {
        return Err("HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น".to_string());
    };
    let mime_raw = header
        .strip_prefix("data:")
        .or_else(|| header.strip_prefix("DATA:"))
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    let buf = decode_base64_standard(b64_payload)?;
    if buf.is_empty() {
        return Err("HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น".to_string());
    }

    let is_jpeg = buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff;
    let is_png = buf.len() >= 8
        && &buf[0..8] == &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
    let is_webp = buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP";

    match mime_raw.as_str() {
        "image/png" if is_png => Ok(DecodedDraftImage {
            mime: "image/png",
            ext: "png",
            bytes: buf,
        }),
        "image/webp" if is_webp => Ok(DecodedDraftImage {
            mime: "image/webp",
            ext: "webp",
            bytes: buf,
        }),
        "image/jpeg" | "image/jpg" if is_jpeg => Ok(DecodedDraftImage {
            mime: "image/jpeg",
            ext: "jpg",
            bytes: buf,
        }),
        _ => Err("HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น".to_string()),
    }
}

/// Strictly validates a draft image filename inside `draft_images_dir`, blocking `..`, `/` and `\`.
pub fn resolve_safe_draft_image_path(
    draft_images_dir: &Path,
    filename: &str,
) -> Result<PathBuf, String> {
    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!(
            "HTTP 400 Bad Request: ชื่อไฟล์รูปภาพไม่ปลอดภัย ({trimmed})"
        ));
    }
    let joined = draft_images_dir.join(trimmed);
    if joined.parent() != Some(draft_images_dir) {
        return Err("HTTP 400 Bad Request: Path traversal detected".to_string());
    }
    Ok(joined)
}

fn read_kv_on_db(db: &Connection, key: &str) -> Result<Option<String>, String> {
    db.query_row(
        "SELECT value_json FROM staff_scanner_kv WHERE key = ?1",
        params![key],
        |r| r.get(0),
    )
    .optional()
    .map_err(|e| e.to_string())
}

fn write_kv_on_db(db: &Connection, key: &str, value_json: &str) -> Result<(), String> {
    db.execute(
        "INSERT INTO staff_scanner_kv (key, value_json, updated_at)
         VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at",
        params![key, value_json],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn read_or_init_pairing_code_on_db(db: &Connection) -> Result<String, String> {
    if let Some(raw) = read_kv_on_db(db, KV_PAIRING_CODE)? {
        if let Ok(code) = serde_json::from_str::<String>(&raw) {
            let trimmed = code.trim();
            if trimmed.len() >= 6 {
                return Ok(trimmed.to_string());
            }
        }
    }
    let code = generate_pairing_code()?;
    write_kv_on_db(
        db,
        KV_PAIRING_CODE,
        &serde_json::to_string(&code).map_err(|e| e.to_string())?,
    )?;
    Ok(code)
}

fn read_devices_on_db(db: &Connection) -> Result<Vec<PersistedDeviceRecord>, String> {
    let Some(raw) = read_kv_on_db(db, KV_DEVICES)? else {
        return Ok(Vec::new());
    };
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    let parsed: Vec<PersistedDeviceRecord> = serde_json::from_str(&raw).map_err(|e| {
        format!("Corrupted store_config JSON for key '{KV_DEVICES}': {e}")
    })?;
    Ok(parsed
        .into_iter()
        .filter(|d| !d.device_id.trim().is_empty() && d.token_hash_hex.len() == 64)
        .collect())
}

fn write_devices_on_db(db: &Connection, devices: &[PersistedDeviceRecord]) -> Result<(), String> {
    let json = serde_json::to_string(devices).map_err(|e| e.to_string())?;
    write_kv_on_db(db, KV_DEVICES, &json)
}

fn read_drafts_on_db(db: &Connection) -> Result<Vec<PersistedDraftRecord>, String> {
    let Some(raw) = read_kv_on_db(db, KV_DRAFTS)? else {
        return Ok(Vec::new());
    };
    if raw.trim().is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(&raw)
        .map_err(|e| format!("Corrupted store_config JSON for key '{KV_DRAFTS}': {e}"))
}

fn write_drafts_on_db(db: &Connection, drafts: &[PersistedDraftRecord]) -> Result<(), String> {
    let json = serde_json::to_string(drafts).map_err(|e| e.to_string())?;
    write_kv_on_db(db, KV_DRAFTS, &json)
}

fn compute_pending_barcode_counts(drafts: &[PersistedDraftRecord]) -> HashMap<String, usize> {
    let mut map = HashMap::new();
    for d in drafts {
        if d.status == StaffProductDraftStatus::Pending {
            let k = normalize_barcode_key(&d.barcode).to_ascii_uppercase();
            *map.entry(k).or_insert(0) += 1;
        }
    }
    map
}

fn to_public_draft(
    rec: &PersistedDraftRecord,
    image_url_prefix: &str,
    pending_counts: &HashMap<String, usize>,
) -> StaffProductDraftDto {
    let has_pending_img = rec.status == StaffProductDraftStatus::Pending
        && (rec.draft_image_file.is_some() || rec.image_data_url.is_some());
    let key = normalize_barcode_key(&rec.barcode).to_ascii_uppercase();
    let dup = rec.status == StaffProductDraftStatus::Pending
        && pending_counts.get(&key).copied().unwrap_or(0) > 1;

    StaffProductDraftDto {
        draft_id: rec.draft_id.clone(),
        outlet_id: rec.outlet_id.clone(),
        mode: rec.mode,
        existing_variant_id: rec.existing_variant_id.clone(),
        barcode: rec.barcode.clone(),
        sku: rec.sku.clone(),
        item_name: rec.item_name.clone(),
        category_id: rec.category_id.clone(),
        category_name: rec.category_name.clone(),
        unit_name: rec.unit_name.clone(),
        price_satang: rec.price_satang,
        cost_micro_baht: rec.cost_micro_baht,
        receive_qty_milli: rec.receive_qty_milli,
        notes: rec.notes.clone(),
        image_data_url: if rec.status == StaffProductDraftStatus::Pending
            && rec.draft_image_file.is_none()
        {
            rec.image_data_url.clone()
        } else {
            None
        },
        draft_image_url: if has_pending_img {
            Some(format!("{image_url_prefix}{}", rec.draft_id))
        } else {
            None
        },
        approved_image_url: rec.approved_image_url.clone(),
        matched_uom_pack: rec.matched_uom_pack.clone(),
        client_submission_key: rec.client_submission_key.clone(),
        duplicate_pending_barcode: if dup { Some(true) } else { None },
        lookup_source: rec.lookup_source,
        submitted_by_device_id: rec.submitted_by_device_id.clone(),
        submitted_by_device_name: rec.submitted_by_device_name.clone(),
        submitted_by_staff_name: rec.submitted_by_staff_name.clone(),
        status: rec.status,
        created_at_iso: rec.created_at_iso.clone(),
        updated_at_iso: rec.updated_at_iso.clone(),
        reviewed_by_user_id: rec.reviewed_by_user_id.clone(),
        reviewed_at_iso: rec.reviewed_at_iso.clone(),
        rejection_reason: rec.rejection_reason.clone(),
        approved_variant_id: rec.approved_variant_id.clone(),
    }
}

impl CoreEngine {
    fn draft_images_dir(&self) -> PathBuf {
        self.state_dir.join("draft-images")
    }

    fn save_pending_draft_image_file(
        &self,
        draft_id: &str,
        decoded: &DecodedDraftImage,
    ) -> Result<String, String> {
        let dir = self.draft_images_dir();
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let clean_id: String = draft_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let file_name = format!("{clean_id}.{}", decoded.ext);
        let full_path = resolve_safe_draft_image_path(&dir, &file_name)?;
        let part_name = format!("{file_name}.{}.part", new_prefixed_id("TMP"));
        let part_path = resolve_safe_draft_image_path(&dir, &part_name)?;

        let write_res = (|| -> Result<(), String> {
            fs::write(&part_path, &decoded.bytes).map_err(|e| e.to_string())?;
            fs::rename(&part_path, &full_path).map_err(|e| e.to_string())?;
            Ok(())
        })();
        if write_res.is_err() {
            let _ = fs::remove_file(&part_path);
        }
        write_res?;
        Ok(file_name)
    }

    fn cleanup_draft_image_file(&self, draft: &mut PersistedDraftRecord) {
        if let Some(ref fname) = draft.draft_image_file {
            if let Ok(full_path) = resolve_safe_draft_image_path(&self.draft_images_dir(), fname) {
                if full_path.exists() {
                    let _ = fs::remove_file(&full_path);
                }
            }
        }
        draft.draft_image_file = None;
        draft.image_data_url = None;
    }

    pub fn get_staff_scanner_config(&self) -> Result<StaffScannerConfigDto, String> {
        self.pool.execute_read(|db| {
            let raw = read_kv_on_db(db, KV_CONFIG)?;
            let parsed = raw
                .as_deref()
                .and_then(|s| serde_json::from_str::<StaffScannerConfigDto>(s).ok());
            Ok(normalize_staff_scanner_config(parsed.as_ref()))
        })
    }

    pub fn update_staff_scanner_config(
        &self,
        input: UpdateStaffScannerConfigInput,
    ) -> Result<StaffScannerConfigDto, String> {
        self.pool.execute_write_immediate(|db| {
            let raw = read_kv_on_db(db, KV_CONFIG)?;
            let mut next = normalize_staff_scanner_config(
                raw.as_deref()
                    .and_then(|s| serde_json::from_str::<StaffScannerConfigDto>(s).ok())
                    .as_ref(),
            );
            if let Some(v) = input.enabled {
                next.enabled = v;
            }
            if let Some(v) = input.port {
                next.port = v;
            }
            if let Some(v) = input.use_https {
                next.use_https = v;
            }
            if let Some(v) = input.custom_host_override {
                next.custom_host_override = v;
            }
            if let Some(v) = input.enable_online_open_food_facts_lookup {
                next.enable_online_open_food_facts_lookup = v;
            }
            if let Some(v) = input.default_outlet_id {
                next.default_outlet_id = Some(v);
            }
            let normalized = normalize_staff_scanner_config(Some(&next));
            let json = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
            write_kv_on_db(db, KV_CONFIG, &json)?;
            Ok(normalized)
        })
    }

    pub fn get_staff_pairing_code(&self) -> Result<String, String> {
        self.pool
            .execute_write_immediate(read_or_init_pairing_code_on_db)
    }

    pub fn rotate_staff_pairing_code(&self) -> Result<String, String> {
        let new_code = generate_pairing_code()?;
        self.pool.execute_write_immediate(|db| {
            let json = serde_json::to_string(&new_code).map_err(|e| e.to_string())?;
            write_kv_on_db(db, KV_PAIRING_CODE, &json)?;
            Ok(new_code)
        })
    }

    pub fn list_staff_devices(&self) -> Result<Vec<StaffPairedDeviceDto>, String> {
        self.pool.execute_read(|db| {
            Ok(read_devices_on_db(db)?
                .iter()
                .map(PersistedDeviceRecord::to_public)
                .collect())
        })
    }

    pub fn get_active_staff_devices_count(&self) -> Result<usize, String> {
        self.pool.execute_read(|db| {
            Ok(read_devices_on_db(db)?.iter().filter(|d| !d.revoked).count())
        })
    }

    pub fn pair_staff_device(
        &self,
        pairing_code: &str,
        device_name: &str,
    ) -> Result<PairStaffDeviceResult, String> {
        let raw_token = generate_device_token_hex()?;
        let token_hash_hex = sha256_hex_str(&raw_token);
        let dev_id = new_prefixed_id("STF-DEV");
        let clean_name: String = {
            let t = device_name.trim();
            if t.is_empty() {
                "Staff Phone".to_string()
            } else {
                t.chars().take(60).collect()
            }
        };

        self.pool.execute_write_immediate(|db| {
            let expected = read_or_init_pairing_code_on_db(db)?.to_ascii_uppercase();
            let provided = pairing_code.trim().to_ascii_uppercase();
            let matches = provided.len() == expected.len()
                && bool::from(provided.as_bytes().ct_eq(expected.as_bytes()));
            if !matches {
                return Err(
                    "HTTP 401 Unauthorized: รหัสจับคู่มือถือไม่ถูกต้องหรือหมดอายุแล้ว กรุณาสแกน QR ใหม่จากหน้าจอ POS"
                        .to_string(),
                );
            }

            let now_iso = utc_now_iso();
            let rec = PersistedDeviceRecord {
                device_id: dev_id,
                device_name: clean_name,
                paired_at_iso: now_iso.clone(),
                last_seen_at_iso: now_iso,
                drafts_submitted_count: 0,
                revoked: false,
                token_hash_hex,
            };
            let pub_dev = rec.to_public();

            let mut devices = read_devices_on_db(db)?;
            devices.insert(0, rec);
            if devices.len() > MAX_DEVICES {
                let mut active: Vec<_> =
                    devices.iter().filter(|d| !d.revoked).cloned().collect();
                let mut revoked: Vec<_> =
                    devices.iter().filter(|d| d.revoked).cloned().collect();
                active.truncate(MAX_DEVICES);
                let rem = MAX_DEVICES.saturating_sub(active.len());
                revoked.truncate(rem);
                active.extend(revoked);
                devices = active;
            }
            write_devices_on_db(db, &devices)?;

            Ok(PairStaffDeviceResult {
                device: pub_dev,
                device_token: raw_token,
            })
        })
    }

    pub fn verify_staff_device_token(
        &self,
        raw_token: &str,
    ) -> Result<Option<StaffPairedDeviceDto>, String> {
        let clean = raw_token.trim();
        if clean.is_empty() {
            return Ok(None);
        }
        let cand_bytes = hex::decode(sha256_hex_str(clean)).map_err(|e| e.to_string())?;
        self.pool.execute_write_immediate(|db| {
            let mut devices = read_devices_on_db(db)?;
            let mut matched_idx: Option<usize> = None;
            for (idx, dev) in devices.iter().enumerate() {
                if dev.revoked {
                    continue;
                }
                if let Ok(stored_bytes) = hex::decode(&dev.token_hash_hex) {
                    if stored_bytes.len() == cand_bytes.len()
                        && bool::from(stored_bytes.as_slice().ct_eq(&cand_bytes))
                    {
                        matched_idx = Some(idx);
                        break;
                    }
                }
            }
            let Some(idx) = matched_idx else {
                return Ok(None);
            };
            devices[idx].last_seen_at_iso = utc_now_iso();
            let pub_dev = devices[idx].to_public();
            write_devices_on_db(db, &devices)?;
            Ok(Some(pub_dev))
        })
    }

    pub fn revoke_staff_device(&self, device_id: &str) -> Result<StaffPairedDeviceDto, String> {
        self.pool.execute_write_immediate(|db| {
            let mut devices = read_devices_on_db(db)?;
            let Some(dev) = devices.iter_mut().find(|d| d.device_id == device_id.trim()) else {
                return Err(format!("HTTP 404 Not Found: ไม่พบอุปกรณ์ {device_id}"));
            };
            dev.revoked = true;
            let pub_dev = dev.to_public();
            write_devices_on_db(db, &devices)?;
            Ok(pub_dev)
        })
    }

    pub fn get_staff_master_dictionary_count(&self) -> Result<usize, String> {
        self.pool.execute_read(|db| {
            let cnt: i64 = db
                .query_row("SELECT COUNT(*) FROM staff_master_catalog", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            Ok(cnt.max(0) as usize)
        })
    }

    pub fn import_staff_master_catalog_csv(
        &self,
        csv_text: &str,
    ) -> Result<ImportMasterCsvResult, String> {
        let entries = parse_master_catalog_csv(csv_text);
        self.pool.execute_write_immediate(|db| {
            for e in &entries {
                let key = normalize_barcode_key(&e.barcode).to_ascii_uppercase();
                db.execute(
                    "INSERT INTO staff_master_catalog (
                       barcode_upper, barcode, item_name, unit_name, brand, category_hint
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                     ON CONFLICT(barcode_upper) DO UPDATE SET
                       barcode = excluded.barcode,
                       item_name = excluded.item_name,
                       unit_name = excluded.unit_name,
                       brand = excluded.brand,
                       category_hint = excluded.category_hint",
                    params![
                        key,
                        e.barcode,
                        e.item_name,
                        e.unit_name.as_deref().unwrap_or(""),
                        e.brand.as_deref().unwrap_or(""),
                        e.category_hint.as_deref().unwrap_or(""),
                    ],
                )
                .map_err(|err| err.to_string())?;
            }
            let total: i64 = db
                .query_row("SELECT COUNT(*) FROM staff_master_catalog", [], |r| r.get(0))
                .map_err(|err| err.to_string())?;
            Ok(ImportMasterCsvResult {
                imported_count: entries.len(),
                total_count: total.max(0) as usize,
            })
        })
    }

    pub fn clear_staff_master_catalog(&self) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute("DELETE FROM staff_master_catalog", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn lookup_staff_barcode_offline(
        &self,
        barcode: &str,
        outlet_id: &str,
    ) -> Result<BarcodeLookupResultDto, String> {
        let clean = normalize_barcode_key(barcode);
        if clean.is_empty() {
            return Ok(BarcodeLookupResultDto {
                barcode: String::new(),
                tier: BarcodeLookupTier::NotFound,
                existing_variant: None,
                matched_uom_pack: None,
                suggestion: None,
            });
        }
        let clean_upper = clean.to_ascii_uppercase();
        let outlet = if outlet_id.trim().is_empty() {
            "OUTLET-HQ"
        } else {
            outlet_id.trim()
        };

        self.pool.execute_read(|db| {
            let deleted = self.read_deleted_variant_id_set(db)?;

            // Tier 1a: Local Store direct variant barcode or SKU (case-insensitive)
            let mut stmt = db
                .prepare(
                    "SELECT v.id, v.sku, COALESCE(v.barcode, ''), i.name, i.category_id,
                            COALESCE(c.name, ''), i.unit_name, v.price_satang,
                            COALESCE(NULLIF(il.average_cost_micro_baht, 0), v.default_purchase_cost_micro_baht, 0),
                            COALESCE(il.in_stock_milli, 0)
                     FROM item_variants v
                     JOIN items i ON i.id = v.item_id
                     LEFT JOIN categories c ON c.id = i.category_id
                     LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?1
                     WHERE v.active = 1 AND i.active = 1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![outlet], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, Satang>(7)?,
                        r.get::<_, MicroBaht>(8)?,
                        r.get::<_, MilliUnit>(9)?,
                    ))
                })
                .map_err(|e| e.to_string())?;

            let mut variant_by_id: HashMap<String, BarcodeLookupExistingVariantDto> =
                HashMap::new();
            let mut direct_hit: Option<BarcodeLookupExistingVariantDto> = None;

            for r in rows {
                let row = r.map_err(|e| e.to_string())?;
                if deleted.contains(&row.0) {
                    continue;
                }
                let dto = BarcodeLookupExistingVariantDto {
                    id: row.0.clone(),
                    sku: row.1.clone(),
                    barcode: if row.2.is_empty() {
                        clean.clone()
                    } else {
                        row.2.clone()
                    },
                    item_name: row.3,
                    category_id: row.4,
                    category_name: row.5,
                    unit_name: row.6,
                    price_satang: row.7,
                    cost_micro_baht: row.8,
                    in_stock_milli: row.9,
                    image_url: None,
                };
                let vb = normalize_barcode_key(&row.2).to_ascii_uppercase();
                let vs = normalize_barcode_key(&row.1).to_ascii_uppercase();
                if (!vb.is_empty() && vb == clean_upper) || (!vs.is_empty() && vs == clean_upper) {
                    direct_hit = Some(dto.clone());
                    break;
                }
                variant_by_id.insert(row.0, dto);
            }

            if let Some(ev) = direct_hit {
                return Ok(BarcodeLookupResultDto {
                    barcode: clean,
                    tier: BarcodeLookupTier::LocalStore,
                    existing_variant: Some(ev),
                    matched_uom_pack: None,
                    suggestion: None,
                });
            }

            // Tier 1b: Construction UOM Pack barcode (strictly gated to CONSTRUCTION profile)
            let profile = self.get_verified_business_profile_on_db(db)?;
            if profile == BusinessProfile::Construction {
                let pack_row: Option<(String, String, String, MilliUnit, String, Satang)> = db
                    .query_row(
                        "SELECT id, variant_id, uom_name, conversion_factor_milli,
                                COALESCE(barcode, ''), retail_price_satang
                         FROM variant_uom_packs
                         WHERE active = 1 AND UPPER(TRIM(COALESCE(barcode, ''))) = ?1
                         LIMIT 1",
                        params![clean_upper],
                        |r| {
                            Ok((
                                r.get(0)?,
                                r.get(1)?,
                                r.get(2)?,
                                r.get(3)?,
                                r.get(4)?,
                                r.get(5)?,
                            ))
                        },
                    )
                    .optional()
                    .map_err(|e| e.to_string())?;
                if let Some((pid, pvid, puom, pfac, pbar, pprice)) = pack_row {
                    if let Some(parent_dto) = variant_by_id.get(&pvid).cloned() {
                        return Ok(BarcodeLookupResultDto {
                            barcode: clean.clone(),
                            tier: BarcodeLookupTier::LocalStore,
                            existing_variant: Some(parent_dto),
                            matched_uom_pack: Some(BarcodeLookupMatchedUomPackDto {
                                id: pid,
                                uom_name: puom,
                                conversion_factor_milli: pfac,
                                barcode: if pbar.is_empty() { clean } else { pbar },
                                retail_price_satang: pprice,
                            }),
                            suggestion: None,
                        });
                    }
                }
            }

            // Tier 2: Offline Master Catalog CSV
            let master_hit: Option<(String, String, String, String)> = db
                .query_row(
                    "SELECT item_name, unit_name, brand, category_hint
                     FROM staff_master_catalog WHERE barcode_upper = ?1",
                    params![clean_upper],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if let Some((item_name, unit_name, brand, category_hint)) = master_hit {
                return Ok(BarcodeLookupResultDto {
                    barcode: clean,
                    tier: BarcodeLookupTier::OfflineMaster,
                    existing_variant: None,
                    matched_uom_pack: None,
                    suggestion: Some(BarcodeLookupSuggestionDto {
                        item_name,
                        brand: if brand.is_empty() { None } else { Some(brand) },
                        quantity_label: None,
                        unit_name: if unit_name.is_empty() {
                            None
                        } else {
                            Some(unit_name)
                        },
                        category_hint: if category_hint.is_empty() {
                            None
                        } else {
                            Some(category_hint)
                        },
                        image_url: None,
                    }),
                });
            }

            Ok(BarcodeLookupResultDto {
                barcode: clean,
                tier: BarcodeLookupTier::NotFound,
                existing_variant: None,
                matched_uom_pack: None,
                suggestion: None,
            })
        })
    }

    pub fn list_staff_drafts(
        &self,
        filter: Option<StaffDraftFilter>,
    ) -> Result<Vec<StaffProductDraftDto>, String> {
        let f = filter.unwrap_or_default();
        let prefix = f
            .image_url_prefix
            .as_deref()
            .unwrap_or("/api/staff-scanner/draft-image/");
        self.pool.execute_read(|db| {
            let drafts = read_drafts_on_db(db)?;
            let counts = compute_pending_barcode_counts(&drafts);
            Ok(drafts
                .iter()
                .filter(|d| f.status.map(|st| d.status == st).unwrap_or(true))
                .filter(|d| {
                    f.device_id
                        .as_deref()
                        .map(|id| d.submitted_by_device_id == id)
                        .unwrap_or(true)
                })
                .map(|d| to_public_draft(d, prefix, &counts))
                .collect())
        })
    }

    pub fn get_staff_pending_drafts_count(&self) -> Result<usize, String> {
        self.pool.execute_read(|db| {
            Ok(read_drafts_on_db(db)?
                .iter()
                .filter(|d| d.status == StaffProductDraftStatus::Pending)
                .count())
        })
    }

    pub fn get_staff_draft_by_id(
        &self,
        draft_id: &str,
        image_url_prefix: Option<&str>,
    ) -> Result<Option<StaffProductDraftDto>, String> {
        let prefix = image_url_prefix.unwrap_or("/api/staff-scanner/draft-image/");
        self.pool.execute_read(|db| {
            let drafts = read_drafts_on_db(db)?;
            let counts = compute_pending_barcode_counts(&drafts);
            Ok(drafts
                .iter()
                .find(|d| d.draft_id == draft_id.trim())
                .map(|d| to_public_draft(d, prefix, &counts)))
        })
    }

    pub fn submit_staff_draft(
        &self,
        device: &StaffPairedDeviceDto,
        input: SubmitStaffDraftInput,
    ) -> Result<StaffProductDraftDto, String> {
        let barcode = normalize_barcode_key(&input.barcode);
        let item_name: String = input.item_name.trim().chars().take(140).collect();
        let unit_name: String = input.unit_name.trim().chars().take(32).collect();
        let category_id: String = input.category_id.trim().chars().take(64).collect();
        let category_name: String = input
            .category_name
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(80)
            .collect();
        let notes: String = input
            .notes
            .as_deref()
            .unwrap_or("")
            .trim()
            .chars()
            .take(300)
            .collect();
        let staff_name: String = input
            .submitted_by_staff_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(60).collect())
            .unwrap_or_else(|| device.device_name.clone());
        let client_sub_key = input
            .client_submission_key
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(80).collect::<String>());

        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            // R1-M03: Idempotency check across ALL statuses so retries after approve/reject never duplicate drafts
            if let Some(ref ckey) = client_sub_key {
                if let Some(existing) = drafts.iter().find(|d| {
                    d.submitted_by_device_id == device.device_id
                        && d.client_submission_key.as_deref() == Some(ckey.as_str())
                }) {
                    let counts = compute_pending_barcode_counts(&drafts);
                    return Ok(to_public_draft(
                        existing,
                        "/staff-api/draft-image/",
                        &counts,
                    ));
                }
            }

            let pending_cnt = drafts
                .iter()
                .filter(|d| d.status == StaffProductDraftStatus::Pending)
                .count();
            if pending_cnt >= MAX_PENDING_DRAFTS {
                return Err(format!(
                    "HTTP 429 Too Many Requests: คิวรายการร่างรออนุมัติเต็มแล้ว (สูงสุด {MAX_PENDING_DRAFTS} รายการ) กรุณาให้แอดมินตรวจสอบก่อนส่งเพิ่ม"
                ));
            }

            if barcode.is_empty() {
                return Err("HTTP 400 Bad Request: กรุณาสแกนหรือกรอกรหัสบาร์โค้ดสินค้า".to_string());
            }
            if item_name.is_empty() {
                return Err("HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า".to_string());
            }
            if unit_name.is_empty() {
                return Err("HTTP 400 Bad Request: กรุณาระบุหน่วยนับสินค้า".to_string());
            }
            if category_id.is_empty() {
                return Err("HTTP 400 Bad Request: กรุณาเลือกหมวดหมู่สินค้า".to_string());
            }
            let cat_exists: Option<String> = db
                .query_row(
                    "SELECT id FROM categories WHERE id = ?1",
                    params![category_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if cat_exists.is_none() {
                return Err("HTTP 400 Bad Request: ไม่พบหมวดหมู่สินค้าที่เลือกในระบบ".to_string());
            }

            let mode = match (input.mode, input.existing_variant_id.as_deref()) {
                (StaffProductDraftMode::Update, Some(ev)) if !ev.trim().is_empty() => {
                    StaffProductDraftMode::Update
                }
                _ => StaffProductDraftMode::Create,
            };
            let existing_variant_id = if mode == StaffProductDraftMode::Update {
                let ev = input
                    .existing_variant_id
                    .as_deref()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if let Some(ref vid) = ev {
                    let exists: Option<String> = db
                        .query_row(
                            "SELECT id FROM item_variants WHERE id = ?1",
                            params![vid],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if exists.is_none() {
                        return Err(format!(
                            "HTTP 404 Not Found: ไม่พบสินค้าเดิมรหัส '{vid}' ในระบบ"
                        ));
                    }
                }
                ev
            } else {
                None
            };

            if input.price_satang <= 0 {
                return Err("HTTP 400 Bad Request: priceSatang must be > 0".to_string());
            }
            if input.cost_micro_baht < 0 {
                return Err("HTTP 400 Bad Request: costMicroBaht must be >= 0".to_string());
            }
            if mode == StaffProductDraftMode::Create && input.receive_qty_milli <= 0 {
                return Err("HTTP 400 Bad Request: receiveQtyMilli must be > 0".to_string());
            }
            if mode == StaffProductDraftMode::Update && input.receive_qty_milli < 0 {
                return Err("HTTP 400 Bad Request: receiveQtyMilli must be >= 0".to_string());
            }

            let decoded_photo = match input
                .image_data_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(raw_url) => Some(decode_and_verify_draft_image_data_url(raw_url)?),
                None => None,
            };
            if mode == StaffProductDraftMode::Create && decoded_photo.is_none() {
                return Err("HTTP 400 Bad Request: กรุณาถ่ายรูปหรือเลือกรูปสินค้าก่อนส่งรายการร่าง".to_string());
            }

            let draft_id = new_prefixed_id("DRF");
            let draft_image_file = match decoded_photo {
                Some(ref dec) => Some(self.save_pending_draft_image_file(&draft_id, dec)?),
                None => None,
            };

            let raw_sku: String = input
                .sku
                .as_deref()
                .unwrap_or("")
                .trim()
                .chars()
                .take(64)
                .collect();
            let sku = if raw_sku.is_empty() {
                let tail: String = barcode
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric())
                    .collect();
                let last10: String = tail.chars().rev().take(10).collect::<Vec<_>>().into_iter().rev().collect();
                format!("SKU-{}", if last10.is_empty() { "ITEM" } else { &last10 })
            } else {
                raw_sku
            };

            let now_iso = utc_now_iso();
            let outlet_id = input
                .outlet_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("OUTLET-HQ")
                .to_string();

            let record = PersistedDraftRecord {
                draft_id,
                outlet_id,
                mode,
                existing_variant_id,
                barcode,
                sku,
                item_name,
                category_id: Some(category_id),
                category_name,
                unit_name,
                price_satang: input.price_satang,
                cost_micro_baht: input.cost_micro_baht,
                receive_qty_milli: input.receive_qty_milli,
                notes,
                image_data_url: None,
                draft_image_file,
                approved_image_url: None,
                matched_uom_pack: input.matched_uom_pack,
                client_submission_key: client_sub_key,
                lookup_source: input.lookup_source.unwrap_or(StaffDraftLookupSource::Manual),
                submitted_by_device_id: device.device_id.clone(),
                submitted_by_device_name: device.device_name.clone(),
                submitted_by_staff_name: staff_name,
                status: StaffProductDraftStatus::Pending,
                created_at_iso: now_iso.clone(),
                updated_at_iso: now_iso.clone(),
                reviewed_by_user_id: None,
                reviewed_at_iso: None,
                rejection_reason: None,
                approved_variant_id: None,
            };

            drafts.insert(0, record);
            if drafts.len() > MAX_STORED_DRAFTS {
                let mut pending: Vec<_> = drafts
                    .iter()
                    .filter(|d| d.status == StaffProductDraftStatus::Pending)
                    .cloned()
                    .collect();
                let keep_rev = MAX_STORED_DRAFTS.saturating_sub(pending.len()).max(50);
                let mut reviewed: Vec<_> = drafts
                    .iter()
                    .filter(|d| d.status != StaffProductDraftStatus::Pending)
                    .take(keep_rev)
                    .cloned()
                    .collect();
                pending.append(&mut reviewed);
                drafts = pending;
            }
            write_drafts_on_db(db, &drafts)?;

            let mut devices = read_devices_on_db(db)?;
            if let Some(drec) = devices.iter_mut().find(|d| d.device_id == device.device_id) {
                drec.drafts_submitted_count += 1;
                drec.last_seen_at_iso = now_iso;
                write_devices_on_db(db, &devices)?;
            }

            let counts = compute_pending_barcode_counts(&drafts);
            Ok(to_public_draft(
                &drafts[0],
                "/staff-api/draft-image/",
                &counts,
            ))
        })
    }

    pub fn read_staff_pending_draft_image(
        &self,
        draft_id: &str,
    ) -> Result<Option<DecodedDraftImage>, String> {
        let draft_opt = self.pool.execute_read(|db| {
            let drafts = read_drafts_on_db(db)?;
            Ok(drafts.into_iter().find(|d| d.draft_id == draft_id.trim()))
        })?;
        let Some(draft) = draft_opt else {
            return Ok(None);
        };
        if draft.status != StaffProductDraftStatus::Pending {
            return Ok(None);
        }

        if let Some(ref fname) = draft.draft_image_file {
            let full_path = resolve_safe_draft_image_path(&self.draft_images_dir(), fname)?;
            if full_path.exists() {
                let bytes = fs::read(&full_path).map_err(|e| e.to_string())?;
                let ext_low = full_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                let (mime, ext) = match ext_low.as_str() {
                    "png" => ("image/png", "png"),
                    "webp" => ("image/webp", "webp"),
                    _ => ("image/jpeg", "jpg"),
                };
                return Ok(Some(DecodedDraftImage { mime, ext, bytes }));
            }
        }
        if let Some(ref raw_url) = draft.image_data_url {
            if let Ok(dec) = decode_and_verify_draft_image_data_url(raw_url) {
                return Ok(Some(dec));
            }
        }
        Ok(None)
    }

    pub fn read_staff_pending_draft_image_data_url(
        &self,
        draft_id: &str,
    ) -> Result<Option<String>, String> {
        let Some(img) = self.read_staff_pending_draft_image(draft_id)? else {
            return Ok(None);
        };
        Ok(Some(format!(
            "data:{};base64,{}",
            img.mime,
            encode_base64_standard(&img.bytes)
        )))
    }

    /// Atomically verifies `status == Pending`, executes `upsert_catalog_variant_on_db`
    /// (including MAC stock receipt & ledger), and marks the draft `Approved` inside a
    /// single SQLite `BEGIN IMMEDIATE` transaction so crashes or double-clicks can never
    /// double-receive stock.
    pub fn approve_staff_draft_atomic(
        &self,
        draft_id: &str,
        reviewed_by_user_id: &str,
        upsert_input: UpsertCatalogVariantInput,
        resolved_category_name: Option<String>,
        cost_micro_baht: Option<MicroBaht>,
        receive_qty_milli: Option<MilliUnit>,
        notes: Option<String>,
    ) -> Result<(StaffProductDraftDto, CatalogVariantDetailDto), String> {
        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            let Some(idx) = drafts.iter().position(|d| d.draft_id == draft_id.trim()) else {
                return Err(format!("HTTP 404 Not Found: ไม่พบรายการร่าง {draft_id}"));
            };
            if drafts[idx].status != StaffProductDraftStatus::Pending {
                return Err("HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว".to_string());
            }

            let target_outlet_id = upsert_input
                .outlet_id
                .clone()
                .unwrap_or_else(|| "OUTLET-HQ".to_string());
            let upserted = self.upsert_catalog_variant_on_db(db, upsert_input)?;

            drafts[idx].outlet_id = target_outlet_id;
            drafts[idx].item_name = upserted.base.item_name.clone();
            drafts[idx].sku = upserted.base.sku.clone();
            if let Some(ref cid) = upserted.category_id {
                drafts[idx].category_id = Some(cid.clone());
            }
            if let Some(cname) = resolved_category_name {
                drafts[idx].category_name = cname;
            }
            drafts[idx].unit_name = upserted.base.unit_name.clone();
            drafts[idx].price_satang = upserted.base.price_satang;
            if let Some(c) = cost_micro_baht {
                drafts[idx].cost_micro_baht = c;
            }
            if let Some(rq) = receive_qty_milli {
                drafts[idx].receive_qty_milli = rq;
            }
            if let Some(n) = notes {
                drafts[idx].notes = n;
            }

            let now_iso = utc_now_iso();
            drafts[idx].status = StaffProductDraftStatus::Approved;
            drafts[idx].reviewed_by_user_id = Some(reviewed_by_user_id.trim().to_string());
            drafts[idx].reviewed_at_iso = Some(now_iso.clone());
            drafts[idx].approved_variant_id = Some(upserted.base.id.clone());
            drafts[idx].updated_at_iso = now_iso;
            let pub_dto = {
                let counts = compute_pending_barcode_counts(&drafts);
                to_public_draft(&drafts[idx], "/api/staff-scanner/draft-image/", &counts)
            };
            write_drafts_on_db(db, &drafts)?;
            Ok((pub_dto, upserted))
        })
    }

    pub fn finalize_staff_draft_approved_image(
        &self,
        draft_id: &str,
        approved_image_url: Option<String>,
    ) -> Result<Option<StaffProductDraftDto>, String> {
        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            let Some(idx) = drafts.iter().position(|d| d.draft_id == draft_id.trim()) else {
                return Ok(None);
            };
            self.cleanup_draft_image_file(&mut drafts[idx]);
            if let Some(img) = approved_image_url {
                drafts[idx].approved_image_url = Some(img);
            }
            drafts[idx].updated_at_iso = utc_now_iso();
            let pub_dto = {
                let counts = compute_pending_barcode_counts(&drafts);
                to_public_draft(&drafts[idx], "/api/staff-scanner/draft-image/", &counts)
            };
            write_drafts_on_db(db, &drafts)?;
            Ok(Some(pub_dto))
        })
    }

    pub fn mark_staff_draft_approved(
        &self,
        draft_id: &str,
        reviewed_by_user_id: &str,
        approved_variant_id: &str,
        approved_image_url: Option<String>,
        patch: Option<ApproveStaffDraftPatch>,
    ) -> Result<StaffProductDraftDto, String> {
        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            let Some(idx) = drafts.iter().position(|d| d.draft_id == draft_id.trim()) else {
                return Err(format!("HTTP 404 Not Found: ไม่พบรายการร่าง {draft_id}"));
            };
            if drafts[idx].status != StaffProductDraftStatus::Pending {
                return Err("HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว".to_string());
            }

            if let Some(p) = patch {
                if let Some(v) = p.outlet_id {
                    drafts[idx].outlet_id = v;
                }
                if let Some(v) = p.item_name {
                    drafts[idx].item_name = v;
                }
                if let Some(v) = p.sku {
                    drafts[idx].sku = v;
                }
                if let Some(v) = p.category_id {
                    drafts[idx].category_id = Some(v);
                }
                if let Some(v) = p.category_name {
                    drafts[idx].category_name = v;
                }
                if let Some(v) = p.unit_name {
                    drafts[idx].unit_name = v;
                }
                if let Some(v) = p.price_satang {
                    drafts[idx].price_satang = v;
                }
                if let Some(v) = p.cost_micro_baht {
                    drafts[idx].cost_micro_baht = v;
                }
                if let Some(v) = p.receive_qty_milli {
                    drafts[idx].receive_qty_milli = v;
                }
                if let Some(v) = p.notes {
                    drafts[idx].notes = v;
                }
            }

            let now_iso = utc_now_iso();
            self.cleanup_draft_image_file(&mut drafts[idx]);
            drafts[idx].status = StaffProductDraftStatus::Approved;
            drafts[idx].reviewed_by_user_id = Some(reviewed_by_user_id.trim().to_string());
            drafts[idx].reviewed_at_iso = Some(now_iso.clone());
            drafts[idx].approved_variant_id = Some(approved_variant_id.trim().to_string());
            if let Some(img) = approved_image_url {
                drafts[idx].approved_image_url = Some(img);
            }
            drafts[idx].updated_at_iso = now_iso;
            let pub_dto = {
                let counts = compute_pending_barcode_counts(&drafts);
                to_public_draft(&drafts[idx], "/api/staff-scanner/draft-image/", &counts)
            };
            write_drafts_on_db(db, &drafts)?;
            Ok(pub_dto)
        })
    }

    pub fn mark_staff_draft_rejected(
        &self,
        draft_id: &str,
        reviewed_by_user_id: &str,
        reason: Option<&str>,
    ) -> Result<StaffProductDraftDto, String> {
        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            let Some(idx) = drafts.iter().position(|d| d.draft_id == draft_id.trim()) else {
                return Err(format!("HTTP 404 Not Found: ไม่พบรายการร่าง {draft_id}"));
            };
            if drafts[idx].status != StaffProductDraftStatus::Pending {
                return Err("HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว".to_string());
            }

            let now_iso = utc_now_iso();
            self.cleanup_draft_image_file(&mut drafts[idx]);
            drafts[idx].status = StaffProductDraftStatus::Rejected;
            drafts[idx].reviewed_by_user_id = Some(reviewed_by_user_id.trim().to_string());
            drafts[idx].reviewed_at_iso = Some(now_iso.clone());
            drafts[idx].rejection_reason = reason
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| s.chars().take(240).collect());
            drafts[idx].updated_at_iso = now_iso;
            let pub_dto = {
                let counts = compute_pending_barcode_counts(&drafts);
                to_public_draft(&drafts[idx], "/api/staff-scanner/draft-image/", &counts)
            };
            write_drafts_on_db(db, &drafts)?;
            Ok(pub_dto)
        })
    }

    pub fn delete_staff_draft(&self, draft_id: &str) -> Result<bool, String> {
        self.pool.execute_write_immediate(|db| {
            let mut drafts = read_drafts_on_db(db)?;
            let Some(idx) = drafts.iter().position(|d| d.draft_id == draft_id.trim()) else {
                return Ok(false);
            };
            self.cleanup_draft_image_file(&mut drafts[idx]);
            drafts.remove(idx);
            write_drafts_on_db(db, &drafts)?;
            Ok(true)
        })
    }
}
