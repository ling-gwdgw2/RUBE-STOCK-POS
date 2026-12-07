//! Media Assets, Printer/Barcode Config, Resilient USB Backups & Report UI Formatters (`media_usb_reports.rs`).

use crate::network_util::percent_encode_uri_component;
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_cluster_gateway::LocalIpcBridge;
use rube_core_engine::repositories::types::{
    AbbSalesTaxReportDto, InventoryValuationReportDto, MenuGrossMarginReportDto, ShiftZReportDto,
    UsbBackupExportResult,
};
use rube_core_engine::repositories::{epoch_millis_now, epoch_millis_to_iso};
use rube_core_engine::CoreEngine;
use rube_hal_drivers::storage::discover_removable_usb_drives;
use rube_shared_contracts::barcode_printing::{
    normalize_barcode_label_config, BarcodeLabelPrinterConfigDto, BarcodeLabelTargetMode,
};
use rube_shared_contracts::currency::{
    format_foreign_money, format_micro_unit_cost, format_money, CashTenderCurrencyCode,
    FiscalConfigDto,
};
use rube_shared_contracts::fixed_point::{
    format_milli_units_to_qty_string, round_div_i128, SCALE_BASIS_POINTS,
};
use rube_shared_contracts::guest_brand_theme::GuestBrandThemeConfigDto;
use rube_shared_contracts::qr_ordering::QrOrderingConfigDto;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PrinterHardwareMode {
    #[serde(alias = "VIRTUAL_SPOOLER")]
    SimulatedMemory,
    #[serde(alias = "WINDOWS_SPOOLER")]
    WindowsRawUsb,
    LanTcp9100,
    BrowserPrintDialog,
}

impl Default for PrinterHardwareMode {
    fn default() -> Self {
        Self::SimulatedMemory
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct PrinterHardwareConfig {
    pub mode: PrinterHardwareMode,
    pub tcp_host: String,
    pub tcp_port: u16,
    pub windows_printer_name: String,
    pub paper_width_mm: u16,
    pub auto_kick_drawer_on_cash: bool,
}

impl Default for PrinterHardwareConfig {
    fn default() -> Self {
        Self {
            mode: PrinterHardwareMode::SimulatedMemory,
            tcp_host: "192.168.1.200".to_string(),
            tcp_port: 9100,
            windows_printer_name: String::new(),
            paper_width_mm: 80,
            auto_kick_drawer_on_cash: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBackupConfigStatusDto {
    pub custom_backup_dir: String,
    pub default_local_backup_dir: String,
    pub active_effective_dir: String,
    pub is_external_custom_dir: bool,
    pub target_writable: bool,
    pub mirror_to_local_fallback: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredStorageDriveDto {
    pub drive_letter: String,
    pub volume_name: String,
    pub drive_kind: &'static str,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub suggested_backup_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResilientBackupResult {
    pub usb_backup: UsbBackupExportResult,
    pub used_fallback_local: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub backup_warning_thai: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BackupFileEntryDto {
    pub filename: String,
    pub size_bytes: u64,
    pub modified_at: String,
}

pub fn read_store_config_json(engine: &CoreEngine, key: &str) -> Option<String> {
    engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT value FROM store_config WHERE key = ?1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(|e| e.to_string())
        })
        .ok()
        .flatten()
}

pub fn write_store_config_json(
    engine: &CoreEngine,
    key: &str,
    value: &str,
    is_protected: bool,
    actor_user_id: &str,
) -> Result<(), String> {
    let prot: i64 = if is_protected { 1 } else { 0 };
    engine.pool().execute_write_immediate(|db| {
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, updated_by)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![key, value, prot, actor_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    })
}

pub fn validate_printer_tcp_target(
    host: &str,
    port: u16,
    reserved_ports: &[u16],
) -> Result<(), String> {
    let clean_host = host.trim().to_ascii_lowercase();
    if clean_host.is_empty()
        || clean_host == "localhost"
        || clean_host == "::1"
        || clean_host == "0.0.0.0"
        || clean_host.starts_with("127.")
        || clean_host.starts_with("169.254.")
    {
        return Err(format!(
            "HTTP 400 Invalid printer TCP target host '{host}': loopback and link-local hosts are not allowed"
        ));
    }
    if port == 4173 || port == 4174 || port == 4175 || reserved_ports.contains(&port) {
        return Err(format!(
            "HTTP 400 Invalid printer TCP target port {port}: reserved internal POS/Guest/Staff port"
        ));
    }
    Ok(())
}

pub fn get_printer_config(engine: &CoreEngine) -> PrinterHardwareConfig {
    if let Some(raw) = read_store_config_json(engine, "printer_hardware_config") {
        if let Ok(mut parsed) = serde_json::from_str::<PrinterHardwareConfig>(&raw) {
            parsed.paper_width_mm = if parsed.paper_width_mm == 58 { 58 } else { 80 };
            if parsed.tcp_port == 0 {
                parsed.tcp_port = 9100;
            }
            return parsed;
        }
    }
    PrinterHardwareConfig::default()
}

pub fn save_printer_config(
    engine: &CoreEngine,
    cfg: PrinterHardwareConfig,
    reserved_ports: &[u16],
    actor_user_id: &str,
) -> Result<PrinterHardwareConfig, String> {
    let clean = PrinterHardwareConfig {
        mode: cfg.mode,
        tcp_host: if cfg.tcp_host.trim().is_empty() {
            "192.168.1.200".to_string()
        } else {
            cfg.tcp_host.trim().to_string()
        },
        tcp_port: if cfg.tcp_port == 0 { 9100 } else { cfg.tcp_port },
        windows_printer_name: cfg.windows_printer_name.trim().to_string(),
        paper_width_mm: if cfg.paper_width_mm == 58 { 58 } else { 80 },
        auto_kick_drawer_on_cash: cfg.auto_kick_drawer_on_cash,
    };
    if clean.mode == PrinterHardwareMode::LanTcp9100 {
        validate_printer_tcp_target(&clean.tcp_host, clean.tcp_port, reserved_ports)?;
    }
    let json = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
    write_store_config_json(engine, "printer_hardware_config", &json, false, actor_user_id)?;
    Ok(clean)
}

pub fn get_barcode_label_config(engine: &CoreEngine) -> BarcodeLabelPrinterConfigDto {
    if let Some(raw) = read_store_config_json(engine, "barcode_label_config") {
        if let Ok(parsed) = serde_json::from_str::<BarcodeLabelPrinterConfigDto>(&raw) {
            return normalize_barcode_label_config(Some(&parsed));
        }
    }
    normalize_barcode_label_config(None)
}

pub fn save_barcode_label_config(
    engine: &CoreEngine,
    cfg: &BarcodeLabelPrinterConfigDto,
    reserved_ports: &[u16],
    actor_user_id: &str,
) -> Result<BarcodeLabelPrinterConfigDto, String> {
    let clean = normalize_barcode_label_config(Some(cfg));
    if matches!(
        clean.mode,
        BarcodeLabelTargetMode::TsplLan9100 | BarcodeLabelTargetMode::ZplLan9100
    ) {
        validate_printer_tcp_target(&clean.tcp_host, clean.tcp_port, reserved_ports)?;
    }
    let json = serde_json::to_string(&clean).map_err(|e| e.to_string())?;
    write_store_config_json(engine, "barcode_label_config", &json, false, actor_user_id)?;
    Ok(clean)
}

// ---------------------------------------------------------------------------
// Media Asset Storage Helper
// ---------------------------------------------------------------------------

pub struct MediaStorageHelper {
    engine: Arc<CoreEngine>,
    ipc: Arc<LocalIpcBridge>,
    product_images_dir: PathBuf,
}

impl MediaStorageHelper {
    pub fn new(
        engine: Arc<CoreEngine>,
        ipc: Arc<LocalIpcBridge>,
        product_images_dir: PathBuf,
    ) -> Self {
        Self {
            engine,
            ipc,
            product_images_dir,
        }
    }

    pub fn product_images_dir(&self) -> &Path {
        &self.product_images_dir
    }

    pub fn get_product_images_map(&self) -> HashMap<String, String> {
        read_store_config_json(&self.engine, "catalog_product_images")
            .and_then(|raw| serde_json::from_str::<HashMap<String, String>>(&raw).ok())
            .unwrap_or_default()
    }

    pub fn hydrate_catalog_variant_values(&self, items: Vec<serde_json::Value>) -> Vec<serde_json::Value> {
        let img_map = self.get_product_images_map();
        items
            .into_iter()
            .map(|mut item| {
                if let Some(obj) = item.as_object_mut() {
                    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
                    let url_val = img_map.get(id).map(|fname| {
                        serde_json::Value::String(format!(
                            "/api/catalog/image/{}",
                            percent_encode_uri_component(fname)
                        ))
                    });
                    obj.insert("imageUrl".to_string(), url_val.unwrap_or(serde_json::Value::Null));
                }
                item
            })
            .collect()
    }

    pub fn decode_and_write_image_asset(&self, prefix: &str, data_url: &str) -> Result<String, String> {
        let trimmed = data_url.trim();
        let Some(rest) = trimmed.strip_prefix("data:") else {
            return Err("รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น".to_string());
        };
        let Some((header, b64)) = rest.split_once(";base64,") else {
            return Err("รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น".to_string());
        };
        let mime = header.trim().to_ascii_lowercase();
        if !matches!(mime.as_str(), "image/jpeg" | "image/jpg" | "image/png" | "image/webp") {
            return Err("รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น".to_string());
        }
        let cleaned_b64: String = b64.chars().filter(|c| !c.is_ascii_whitespace()).collect();
        let buf = STANDARD
            .decode(cleaned_b64.as_bytes())
            .map_err(|_| "รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น".to_string())?;
        if buf.is_empty() || buf.len() > 2 * 1024 * 1024 {
            return Err("ขนาดรูปภาพใหญ่เกิน 2 MB กรุณาเลือกรูปที่เล็กลง".to_string());
        }
        let is_jpeg = buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff;
        let is_png = buf.len() >= 8 && buf[0..8] == [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
        let is_webp = buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP";
        let matches = (mime == "image/png" && is_png)
            || (mime == "image/webp" && is_webp)
            || ((mime == "image/jpeg" || mime == "image/jpg") && is_jpeg);
        if !matches {
            return Err("รองรับเฉพาะไฟล์รูปภาพ JPEG, PNG หรือ WebP เท่านั้น".to_string());
        }

        let safe_prefix: String = prefix
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        let safe_prefix = if safe_prefix.is_empty() {
            "asset".to_string()
        } else {
            safe_prefix
        };
        let ext = match mime.as_str() {
            "image/png" => "png",
            "image/webp" => "webp",
            _ => "jpg",
        };
        let mut rnd = [0u8; 3];
        let _ = getrandom::getrandom(&mut rnd);
        let filename = format!("{safe_prefix}-{}-{}.{ext}", epoch_millis_now(), hex::encode(rnd));
        fs::create_dir_all(&self.product_images_dir).map_err(|e| e.to_string())?;
        fs::write(self.product_images_dir.join(&filename), &buf).map_err(|e| e.to_string())?;
        Ok(filename)
    }

    pub fn delete_stored_image_if_exists(&self, filename: Option<&str>) {
        let Some(fname) = filename else { return };
        let Some(base) = Path::new(fname).file_name().and_then(|s| s.to_str()) else {
            return;
        };
        let full = self.product_images_dir.join(base);
        if full.starts_with(&self.product_images_dir) && full.is_file() {
            let _ = fs::remove_file(&full);
        }
    }

    pub fn save_or_remove_product_image(
        &self,
        variant_id: &str,
        data_url: Option<&str>,
        actor_user_id: &str,
    ) -> Result<Option<String>, String> {
        let safe_vid: String = variant_id
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .collect();
        if safe_vid.is_empty() {
            return Err("Invalid variantId".to_string());
        }
        let next_filename = match data_url.map(str::trim).filter(|s| !s.is_empty()) {
            Some(url) => Some(self.decode_and_write_image_asset(&safe_vid, url)?),
            None => None,
        };

        let write_res = self.engine.pool().execute_write_immediate(|db| {
            let existing_raw: Option<String> = db
                .query_row(
                    "SELECT value FROM store_config WHERE key = 'catalog_product_images'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let mut img_map: HashMap<String, String> = existing_raw
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let prev = img_map.get(variant_id).cloned();
            if let Some(ref fname) = next_filename {
                img_map.insert(variant_id.to_string(), fname.clone());
            } else {
                img_map.remove(variant_id);
            }
            let encoded = serde_json::to_string(&img_map).map_err(|e| e.to_string())?;
            db.execute(
                "INSERT INTO store_config (key, value, is_protected, updated_by)
                 VALUES ('catalog_product_images', ?1, 0, ?2)
                 ON CONFLICT(key) DO UPDATE SET
                   value = excluded.value,
                   updated_by = excluded.updated_by,
                   updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                params![encoded, actor_user_id],
            )
            .map_err(|e| e.to_string())?;
            Ok(prev)
        });

        let prev_filename = match write_res {
            Ok(p) => p,
            Err(err) => {
                self.delete_stored_image_if_exists(next_filename.as_deref());
                return Err(err);
            }
        };

        if prev_filename.as_deref() != next_filename.as_deref() {
            self.delete_stored_image_if_exists(prev_filename.as_deref());
        }

        Ok(next_filename
            .map(|f| format!("/api/catalog/image/{}", percent_encode_uri_component(&f))))
    }

    pub fn save_or_remove_brand_asset_image(
        &self,
        kind: &str,
        data_url: Option<&str>,
        actor_user_id: &str,
    ) -> Result<(Option<String>, Option<String>, QrOrderingConfigDto), String> {
        let is_logo = kind.eq_ignore_ascii_case("LOGO");
        let prefix = if is_logo { "brand-logo" } else { "brand-hero" };
        let next_filename = match data_url.map(str::trim).filter(|s| !s.is_empty()) {
            Some(url) => Some(self.decode_and_write_image_asset(prefix, url)?),
            None => None,
        };
        let current_cfg = self.ipc.get_qr_ordering_config()?;
        let prev_theme = current_cfg.brand_theme.clone().unwrap_or_default();
        let prev_filename = if is_logo {
            prev_theme.logo_image_file.clone()
        } else {
            prev_theme.hero_image_file.clone()
        };

        let mut next_theme: GuestBrandThemeConfigDto = prev_theme;
        if is_logo {
            next_theme.logo_image_file = next_filename.clone();
        } else {
            next_theme.hero_image_file = next_filename.clone();
        }

        let mut next_cfg = current_cfg;
        next_cfg.brand_theme = Some(next_theme);

        let updated_cfg = match self.ipc.update_qr_ordering_config(next_cfg, actor_user_id) {
            Ok(c) => c,
            Err(err) => {
                self.delete_stored_image_if_exists(next_filename.as_deref());
                return Err(err);
            }
        };

        if prev_filename.as_deref() != next_filename.as_deref() {
            self.delete_stored_image_if_exists(prev_filename.as_deref());
        }

        let image_url = next_filename
            .as_deref()
            .map(|f| format!("/api/catalog/image/{}", percent_encode_uri_component(f)));
        Ok((next_filename, image_url, updated_cfg))
    }

    pub fn read_image_file_safely(&self, raw_name: &str) -> Result<(Vec<u8>, &'static str), String> {
        if raw_name.is_empty()
            || !raw_name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
            || raw_name.chars().all(|c| c == '.')
        {
            return Err("HTTP 400 Invalid image path".to_string());
        }
        let full_path = self.product_images_dir.join(raw_name);
        if !full_path.starts_with(&self.product_images_dir) || !full_path.is_file() {
            return Err("HTTP 404 Image not found".to_string());
        }
        let ext = full_path
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "webp" => "image/webp",
            "jpg" | "jpeg" => "image/jpeg",
            _ => return Err("HTTP 404 Image not found".to_string()),
        };
        let bytes = fs::read(&full_path).map_err(|_| "HTTP 404 Image not found".to_string())?;
        Ok((bytes, mime))
    }
}

// ---------------------------------------------------------------------------
// Resilient USB Backup Helper (Native Win32/Linux Drive Discovery, Zero PowerShell)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredUsbBackupConfig {
    #[serde(default)]
    custom_backup_dir: String,
    #[serde(default = "default_true")]
    mirror_to_local_fallback: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone)]
struct ProbeCacheEntry {
    dir: String,
    ok: bool,
}

pub struct UsbBackupHelper {
    engine: Arc<CoreEngine>,
    ipc: Arc<LocalIpcBridge>,
    default_usb_backup_dir: PathBuf,
    keystore_manifest_path: PathBuf,
    last_probe_cache: Mutex<Option<ProbeCacheEntry>>,
}

impl UsbBackupHelper {
    pub fn new(
        engine: Arc<CoreEngine>,
        ipc: Arc<LocalIpcBridge>,
        default_usb_backup_dir: PathBuf,
    ) -> Self {
        let default_manifest = engine.state_dir().join("keystore.manifest.json");
        Self {
            engine,
            ipc,
            default_usb_backup_dir,
            keystore_manifest_path: default_manifest,
            last_probe_cache: Mutex::new(None),
        }
    }

    pub fn with_keystore_manifest_path(mut self, keystore_manifest_path: PathBuf) -> Self {
        self.keystore_manifest_path = keystore_manifest_path;
        self
    }

    fn mirror_manifest_into(&self, target_dir: &Path) {
        let _ = self
            .engine
            .mirror_keystore_manifest_to_backup_dir(&self.keystore_manifest_path, target_dir);
    }

    pub fn probe_directory_writable(dir_path: &Path) -> Result<(), String> {
        fs::create_dir_all(dir_path).map_err(|e| e.to_string())?;
        let probe = dir_path.join(format!(
            ".rube_write_probe_{}_{}.tmp",
            std::process::id(),
            epoch_millis_now()
        ));
        fs::write(&probe, b"RUBE_PROBE").map_err(|e| e.to_string())?;
        let _ = fs::remove_file(&probe);
        Ok(())
    }

    fn read_stored_config(&self) -> StoredUsbBackupConfig {
        read_store_config_json(&self.engine, "usb_backup_config")
            .and_then(|s| serde_json::from_str::<StoredUsbBackupConfig>(&s).ok())
            .map(|mut c| {
                c.custom_backup_dir = c.custom_backup_dir.trim().to_string();
                c
            })
            .unwrap_or(StoredUsbBackupConfig {
                custom_backup_dir: String::new(),
                mirror_to_local_fallback: true,
            })
    }

    pub fn get_config_status(&self, run_write_probe: bool) -> UsbBackupConfigStatusDto {
        let stored = self.read_stored_config();
        let custom_dir = stored.custom_backup_dir.clone();
        let default_str = self.default_usb_backup_dir.to_string_lossy().to_string();

        let is_external_custom_dir = !custom_dir.is_empty()
            && Path::new(&custom_dir)
                .to_string_lossy()
                .to_ascii_lowercase()
                != default_str.to_ascii_lowercase();

        let mut target_writable = true;
        let mut active_effective_dir = default_str.clone();

        if !custom_dir.is_empty() {
            let p = Path::new(&custom_dir);
            if run_write_probe {
                let ok = Self::probe_directory_writable(p).is_ok();
                target_writable = ok;
                if let Ok(mut g) = self.last_probe_cache.lock() {
                    *g = Some(ProbeCacheEntry {
                        dir: custom_dir.clone(),
                        ok,
                    });
                }
            } else {
                let exists = p.exists();
                let cached_ok = self
                    .last_probe_cache
                    .lock()
                    .ok()
                    .and_then(|g| g.clone())
                    .filter(|c| c.dir == custom_dir)
                    .map(|c| c.ok);
                target_writable = match cached_ok {
                    Some(ok) => exists && ok,
                    None => exists,
                };
            }
            if target_writable {
                active_effective_dir = custom_dir.clone();
            }
        }

        UsbBackupConfigStatusDto {
            custom_backup_dir: custom_dir,
            default_local_backup_dir: default_str,
            active_effective_dir,
            is_external_custom_dir,
            target_writable,
            mirror_to_local_fallback: stored.mirror_to_local_fallback,
        }
    }

    pub fn save_config(
        &self,
        custom_backup_dir: &str,
        mirror_to_local_fallback: Option<bool>,
        actor_user_id: &str,
    ) -> Result<UsbBackupConfigStatusDto, String> {
        let trimmed = custom_backup_dir.trim();
        if !trimmed.is_empty() {
            let p = Path::new(trimmed);
            if !p.is_absolute() {
                return Err(
                    "พาธโฟลเดอร์สำรองข้อมูลต้องเป็นพาธเต็ม (Absolute Path เช่น E:\\RubePOS_Backups)"
                        .to_string(),
                );
            }
            let lower = trimmed.to_ascii_lowercase().replace('/', "\\");
            if lower.contains("\\windows\\")
                || lower.ends_with("\\windows")
                || lower.contains("\\system32")
                || lower.contains("\\program files")
            {
                return Err(
                    "ไม่อนุญาตให้เลือกโฟลเดอร์ระบบ Windows เป็นปลายทางสำรองข้อมูล".to_string(),
                );
            }
            if let Err(err) = Self::probe_directory_writable(p) {
                return Err(format!(
                    "ไม่สามารถเขียนไฟล์ลงโฟลเดอร์ \"{trimmed}\" ได้ ({err})"
                ));
            }
        }

        let cfg = StoredUsbBackupConfig {
            custom_backup_dir: trimmed.to_string(),
            mirror_to_local_fallback: mirror_to_local_fallback.unwrap_or(true),
        };
        let json = serde_json::to_string(&cfg).map_err(|e| e.to_string())?;
        write_store_config_json(&self.engine, "usb_backup_config", &json, false, actor_user_id)?;
        Ok(self.get_config_status(true))
    }

    pub fn list_storage_drives(&self) -> Vec<DiscoveredStorageDriveDto> {
        discover_removable_usb_drives()
            .into_iter()
            .map(|d| {
                let letter = d.drive_path.trim_end_matches(['\\', '/']).to_string();
                let sep = if cfg!(windows) { "\\" } else { "/" };
                let suggested = format!("{letter}{sep}RubePOS_Backups");
                DiscoveredStorageDriveDto {
                    drive_letter: letter,
                    volume_name: d.volume_label,
                    drive_kind: "REMOVABLE_USB",
                    free_bytes: d.free_bytes,
                    total_bytes: d.total_bytes,
                    suggested_backup_path: suggested,
                }
            })
            .collect()
    }

    pub fn execute_resilient_backup(&self, label: &str) -> Result<ResilientBackupResult, String> {
        let stored = self.read_stored_config();
        let custom_dir = stored.custom_backup_dir.trim();
        let default_str = self.default_usb_backup_dir.to_string_lossy().to_string();

        if !custom_dir.is_empty() {
            let custom_path = Path::new(custom_dir);
            match self
                .ipc
                .export_encrypted_usb_backup_with_ring_buffer(custom_path, label)
            {
                Ok(primary) => {
                    self.mirror_manifest_into(custom_path);
                    if let Ok(mut g) = self.last_probe_cache.lock() {
                        *g = Some(ProbeCacheEntry {
                            dir: custom_dir.to_string(),
                            ok: true,
                        });
                    }
                    if stored.mirror_to_local_fallback
                        && custom_dir.to_ascii_lowercase() != default_str.to_ascii_lowercase()
                    {
                        if self
                            .ipc
                            .export_encrypted_usb_backup_with_ring_buffer(
                                &self.default_usb_backup_dir,
                                label,
                            )
                            .is_ok()
                        {
                            self.mirror_manifest_into(&self.default_usb_backup_dir);
                        }
                    }
                    return Ok(ResilientBackupResult {
                        usb_backup: primary,
                        used_fallback_local: false,
                        backup_warning_thai: None,
                    });
                }
                Err(_) => {
                    if let Ok(mut g) = self.last_probe_cache.lock() {
                        *g = Some(ProbeCacheEntry {
                            dir: custom_dir.to_string(),
                            ok: false,
                        });
                    }
                    let fallback = self.ipc.export_encrypted_usb_backup_with_ring_buffer(
                        &self.default_usb_backup_dir,
                        label,
                    )?;
                    self.mirror_manifest_into(&self.default_usb_backup_dir);
                    return Ok(ResilientBackupResult {
                        usb_backup: fallback,
                        used_fallback_local: true,
                        backup_warning_thai: Some(format!(
                            "ไม่พบหรือเขียนข้อมูลลงไดรฟ์สำรองภายนอก ({custom_dir}) ไม่ได้ — ระบบสำรองข้อมูลลงโฟลเดอร์สำรองในเครื่องชั่วคราวแล้ว กรุณาตรวจสอบแฟลชไดรฟ์ USB"
                        )),
                    });
                }
            }
        }

        let usb_backup = self
            .ipc
            .export_encrypted_usb_backup_with_ring_buffer(&self.default_usb_backup_dir, label)?;
        self.mirror_manifest_into(&self.default_usb_backup_dir);
        Ok(ResilientBackupResult {
            usb_backup,
            used_fallback_local: false,
            backup_warning_thai: None,
        })
    }

    pub fn list_backup_files(&self) -> Vec<BackupFileEntryDto> {
        let status = self.get_config_status(false);
        let default_str = self.default_usb_backup_dir.to_string_lossy().to_string();
        let dirs: Vec<&str> = if status.active_effective_dir != default_str {
            vec![status.active_effective_dir.as_str(), default_str.as_str()]
        } else {
            vec![default_str.as_str()]
        };

        for dir in dirs {
            let Ok(entries) = fs::read_dir(dir) else {
                continue;
            };
            let mut files: Vec<BackupFileEntryDto> = entries
                .flatten()
                .filter_map(|entry| {
                    let fname = entry.file_name().to_string_lossy().to_string();
                    if !fname.starts_with("rube_backup_") {
                        return None;
                    }
                    let meta = entry.metadata().ok()?;
                    let mtime_ms = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    Some(BackupFileEntryDto {
                        filename: fname,
                        size_bytes: meta.len(),
                        modified_at: epoch_millis_to_iso(mtime_ms),
                    })
                })
                .collect();
            files.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
            return files;
        }
        Vec::new()
    }
}

// ---------------------------------------------------------------------------
// Pure-Integer UI Report Formatters (Zero Floating-Point!)
// ---------------------------------------------------------------------------

pub fn format_bps_as_percent_string(bps: i64) -> String {
    let sign = if bps < 0 { "-" } else { "" };
    let abs = bps.unsigned_abs();
    let whole = abs / 100;
    let frac = abs % 100;
    format!("{sign}{whole}.{frac:02}%")
}

pub fn format_z_report_for_ui(z: &ShiftZReportDto, fiscal: &FiscalConfigDto) -> serde_json::Value {
    let money = |satang: i64| format_money(satang, fiscal.currency_code);
    let mut val = serde_json::to_value(z).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("openingCashFormatted".into(), money(z.opening_cash_satang).into());
        obj.insert("grossSalesFormatted".into(), money(z.gross_sales_satang).into());
        obj.insert("discountsFormatted".into(), money(z.discount_total_satang).into());
        obj.insert("netBeforeTaxFormatted".into(), money(z.net_before_tax_satang).into());
        obj.insert("vat7PercentFormatted".into(), money(z.vat_total_satang).into());
        obj.insert("netSalesTotalFormatted".into(), money(z.net_sales_total_satang).into());
        obj.insert("cashSalesFormatted".into(), money(z.cash_sales_satang).into());
        obj.insert("promptPaySalesFormatted".into(), money(z.prompt_pay_qr_sales_satang).into());
        obj.insert("cardSalesFormatted".into(), money(z.card_sales_satang).into());
        obj.insert("voucherSalesFormatted".into(), money(z.voucher_sales_satang).into());
        obj.insert("paidInFormatted".into(), money(z.paid_in_satang).into());
        obj.insert("paidOutFormatted".into(), money(z.paid_out_satang).into());
        obj.insert("cashDropFormatted".into(), money(z.cash_drop_satang).into());
        obj.insert("voidedTotalFormatted".into(), money(z.voided_total_satang).into());
        obj.insert("expectedDrawerCashFormatted".into(), money(z.expected_cash_satang).into());
        obj.insert(
            "countedDrawerCashFormatted".into(),
            z.counted_cash_satang
                .map(money)
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
        );
        obj.insert(
            "cashVarianceFormatted".into(),
            z.cash_variance_satang
                .map(money)
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
        );
        if let Some(ref fx) = z.fx_cash_summary {
            let mut fx_val = serde_json::to_value(fx).unwrap_or_else(|_| serde_json::json!({}));
            if let Some(fobj) = fx_val.as_object_mut() {
                fobj.insert(
                    "thbCollectedFormatted".into(),
                    format_foreign_money(fx.thb_collected_satang, CashTenderCurrencyCode::Thb).into(),
                );
                fobj.insert(
                    "thbEquivalentFormatted".into(),
                    money(fx.thb_equivalent_base_satang).into(),
                );
                fobj.insert(
                    "usdCollectedFormatted".into(),
                    format_foreign_money(fx.usd_collected_satang, CashTenderCurrencyCode::Usd).into(),
                );
                fobj.insert(
                    "usdEquivalentFormatted".into(),
                    money(fx.usd_equivalent_base_satang).into(),
                );
                fobj.insert(
                    "totalForeignEquivalentFormatted".into(),
                    money(fx.total_foreign_equivalent_base_satang).into(),
                );
                fobj.insert(
                    "expectedNativeBaseCashFormatted".into(),
                    money(fx.expected_native_base_cash_in_drawer_satang).into(),
                );
            }
            obj.insert("fxCashSummaryFormatted".into(), fx_val);
        }
    }
    val
}

pub fn format_abb_report_for_ui(
    abb: &AbbSalesTaxReportDto,
    fiscal: &FiscalConfigDto,
) -> serde_json::Value {
    let money = |satang: i64| format_money(satang, fiscal.currency_code);
    let mut val = serde_json::to_value(abb).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("totalTaxableBaseFormatted".into(), money(abb.total_net_before_tax_satang).into());
        obj.insert("totalVatFormatted".into(), money(abb.total_vat_satang).into());
        obj.insert("totalGrossFormatted".into(), money(abb.total_gross_amount_satang).into());
        if let Some(arr) = obj.get_mut("invoices").and_then(|v| v.as_array_mut()) {
            for (idx, inv_val) in arr.iter_mut().enumerate() {
                if let (Some(inv), Some(iobj)) = (abb.invoices.get(idx), inv_val.as_object_mut()) {
                    iobj.insert("netBeforeTaxFormatted".into(), money(inv.net_before_tax_satang).into());
                    iobj.insert("taxFormatted".into(), money(inv.tax_satang).into());
                    iobj.insert("totalFormatted".into(), money(inv.total_satang).into());
                }
            }
        }
    }
    val
}

pub fn format_valuation_report_for_ui(
    val_rep: &InventoryValuationReportDto,
    fiscal: &FiscalConfigDto,
) -> serde_json::Value {
    let mut val = serde_json::to_value(val_rep).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert(
            "totalWarehouseValuationFormatted".into(),
            format_money(val_rep.total_warehouse_valuation_satang, fiscal.currency_code).into(),
        );
        if let Some(arr) = obj.get_mut("lines").and_then(|v| v.as_array_mut()) {
            for (idx, line_val) in arr.iter_mut().enumerate() {
                if let (Some(l), Some(lobj)) = (val_rep.lines.get(idx), line_val.as_object_mut()) {
                    lobj.insert(
                        "stockFormatted".into(),
                        format_milli_units_to_qty_string(l.in_stock_milli, &l.unit_name).into(),
                    );
                    lobj.insert(
                        "macFormatted".into(),
                        format_micro_unit_cost(l.average_cost_micro_baht, fiscal.currency_code)
                            .into(),
                    );
                    lobj.insert(
                        "valuationFormatted".into(),
                        format_money(l.total_valuation_satang, fiscal.currency_code).into(),
                    );
                }
            }
        }
    }
    val
}

pub fn format_margin_report_for_ui(
    m: &MenuGrossMarginReportDto,
    fiscal: &FiscalConfigDto,
) -> serde_json::Value {
    let money = |satang: i64| format_money(satang, fiscal.currency_code);
    let total_gp_bps: i64 = if m.total_revenue_satang > 0 {
        round_div_i128(
            (m.total_gross_profit_satang as i128) * (SCALE_BASIS_POINTS as i128),
            m.total_revenue_satang as i128,
        )
        .unwrap_or(0) as i64
    } else {
        0
    };
    let mut val = serde_json::to_value(m).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = val.as_object_mut() {
        obj.insert("totalRevenueFormatted".into(), money(m.total_revenue_satang).into());
        obj.insert("totalCogsFormatted".into(), money(m.total_cogs_satang).into());
        obj.insert("totalGrossProfitFormatted".into(), money(m.total_gross_profit_satang).into());
        obj.insert(
            "totalGrossMarginPercentFormatted".into(),
            format_bps_as_percent_string(total_gp_bps).into(),
        );
        if let Some(arr) = obj.get_mut("lines").and_then(|v| v.as_array_mut()) {
            for (idx, line_val) in arr.iter_mut().enumerate() {
                if let (Some(l), Some(lobj)) = (m.lines.get(idx), line_val.as_object_mut()) {
                    lobj.insert(
                        "soldQtyFormatted".into(),
                        format_milli_units_to_qty_string(l.sold_qty_milli, "").into(),
                    );
                    lobj.insert("revenueFormatted".into(), money(l.gross_revenue_satang).into());
                    lobj.insert("cogsFormatted".into(), money(l.total_cogs_satang).into());
                    lobj.insert("grossProfitFormatted".into(), money(l.gross_profit_satang).into());
                    lobj.insert(
                        "grossMarginPercentFormatted".into(),
                        format_bps_as_percent_string(l.gross_margin_basis_points).into(),
                    );
                }
            }
        }
    }
    val
}
