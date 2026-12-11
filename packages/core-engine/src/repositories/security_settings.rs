//! Security, Keystore-Backed Config Integrity, Staff PIN Auth, Fiscal Config,
//! First-Run Onboarding & Encrypted USB Backup Ring Buffer (`security_settings.rs`).

use super::{
    bool_to_sqlite, enum_to_string, new_prefixed_id, parse_enum_str, store_local_yyyymmdd,
    CoreEngine,
};
use crate::db::keyring::copy_keystore_manifest_atomic;
use crate::db::pool::{
    checkpoint_wal_truncate_on_conn, open_configured_connection, verify_active_sqlcipher_connection,
};
use crate::domains::backup::{compare_backup_filenames_natural, MAX_RING_BUFFER_SHIFTS};
use crate::repositories::types::{
    FirstRunOnboardingInput, FirstRunOnboardingResult, SecurityAuditLogEntryDto, StaffUserDto,
    StoreIdentitySettingsDto, UsbBackupExportResult,
};
use argon2::password_hash::SaltString;
use argon2::{Algorithm, Argon2, Params, PasswordHash, PasswordHasher, PasswordVerifier, Version};
use rube_shared_contracts::currency::{
    default_la_fiscal_config, default_th_fiscal_config, get_currency_decimals,
    get_currency_symbol, normalize_cash_rounding_step_major, normalize_country_code,
    normalize_currency_code, normalize_fx_rates_config, normalize_lao_qr_verification_policy,
    normalize_locale_code, normalize_scale_price_embedded_multiplier, CashRoundingStepMajor,
    CountryCode, FiscalConfigDto, FxRatesConfigDto, LaoQrVerificationPolicy, LocaleCode,
};
use rube_shared_contracts::fixed_point::{BasisPoints, TaxMode};
use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
use rube_shared_contracts::lao_payment::validate_lao_qr_static_template;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertStaffUserInput {
    pub id: Option<String>,
    pub username: String,
    pub display_name: String,
    pub role: UserRole,
    pub pin: Option<String>,
    pub active: Option<bool>,
    pub actor_user_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateFiscalConfigInput {
    pub country_code: Option<CountryCode>,
    pub ui_locale: Option<LocaleCode>,
    pub receipt_locale: Option<LocaleCode>,
    pub vat_rate_bps: Option<BasisPoints>,
    pub default_tax_mode: Option<TaxMode>,
    pub cash_rounding_step_major: Option<CashRoundingStepMajor>,
    pub scale_price_embedded_multiplier: Option<i64>,
    pub store_address: Option<String>,
    pub lao_qr_static_template: Option<String>,
    pub lao_qr_verification_policy: Option<LaoQrVerificationPolicy>,
    pub fx_rates: Option<FxRatesConfigDto>,
    pub updated_by_user_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStoreIdentitySettingsInput {
    pub outlet_id: Option<String>,
    pub store_name: String,
    pub store_address: Option<String>,
    pub tax_id: String,
    pub branch_code: String,
    pub rd_pos_reg_no: String,
    pub prompt_pay_id: String,
    pub business_profile: Option<BusinessProfile>,
    pub country_code: Option<CountryCode>,
    pub ui_locale: Option<LocaleCode>,
    pub receipt_locale: Option<LocaleCode>,
    pub vat_rate_bps: Option<BasisPoints>,
    pub default_tax_mode: Option<TaxMode>,
    pub cash_rounding_step_major: Option<CashRoundingStepMajor>,
    pub scale_price_embedded_multiplier: Option<i64>,
    pub lao_qr_static_template: Option<String>,
    pub lao_qr_verification_policy: Option<LaoQrVerificationPolicy>,
    pub fx_rates: Option<FxRatesConfigDto>,
    pub updated_by_user_id: String,
}

struct SeedVariantDef {
    id: &'static str,
    item_id: &'static str,
    item_name: &'static str,
    variant_name: &'static str,
    sku: &'static str,
    barcode: Option<&'static str>,
    unit_name: &'static str,
    price_satang: i64,
    cost_micro: i64,
    stock_milli: i64,
    is_composite: bool,
    use_production: bool,
    is_weighted_scale: bool,
}

const TH_SEED_VARIANTS: &[SeedVariantDef] = &[
    SeedVariantDef {
        id: "VAR-RET-001",
        item_id: "ITM-RET-001",
        item_name: "น้ำดื่มคริสตัล 600 มล.",
        variant_name: "ขวดเดี่ยว",
        sku: "8851952350161",
        barcode: Some("8851952350161"),
        unit_name: "ขวด",
        price_satang: 700,
        cost_micro: 4_250_000,
        stock_milli: 120_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-RET-002",
        item_id: "ITM-RET-002",
        item_name: "สันคอหมูสไลซ์สด (ชั่งน้ำหนัก)",
        variant_name: "กิโลกรัม",
        sku: "10045",
        barcode: None,
        unit_name: "กก.",
        price_satang: 18_000,
        cost_micro: 135_000_000,
        stock_milli: 25_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: true,
    },
    SeedVariantDef {
        id: "VAR-RAW-TEA",
        item_id: "ITM-RAW-TEA",
        item_name: "ใบชาอัสสัมคัดพิเศษ",
        variant_name: "กรัม",
        sku: "RAW-TEA-01",
        barcode: None,
        unit_name: "กรัม",
        price_satang: 0,
        cost_micro: 450_000,
        stock_milli: 5_000_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-RAW-SYRUP",
        item_id: "ITM-RAW-SYRUP",
        item_name: "น้ำเชื่อมมิตรผล (Rich Syrup)",
        variant_name: "มล.",
        sku: "RAW-SYR-01",
        barcode: None,
        unit_name: "มล.",
        price_satang: 0,
        cost_micro: 85_000,
        stock_milli: 10_000_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-RAW-HONEY",
        item_id: "ITM-RAW-HONEY",
        item_name: "น้ำผึ้งดอกลำไยแท้ 100%",
        variant_name: "มล.",
        sku: "RAW-HON-01",
        barcode: None,
        unit_name: "มล.",
        price_satang: 0,
        cost_micro: 250_000,
        stock_milli: 3_000_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-RAW-BOBA",
        item_id: "ITM-RAW-BOBA",
        item_name: "ไข่มุกไต้หวันต้มสุก (Pre-built Batch)",
        variant_name: "กรัม",
        sku: "PRE-BOBA-01",
        barcode: None,
        unit_name: "กรัม",
        price_satang: 0,
        cost_micro: 120_000,
        stock_milli: 2_000_000,
        is_composite: true,
        use_production: true,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-RAW-DRY-BOBA",
        item_id: "ITM-RAW-DRY-BOBA",
        item_name: "เม็ดไข่มุกดิบ (ก่อนต้ม)",
        variant_name: "กรัม",
        sku: "RAW-DBOB-01",
        barcode: None,
        unit_name: "กรัม",
        price_satang: 0,
        cost_micro: 60_000,
        stock_milli: 10_000_000,
        is_composite: false,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-CAFE-MILKTEA",
        item_id: "ITM-CAFE-001",
        item_name: "ชานมไต้หวันพ่นไฟ",
        variant_name: "แก้ว 16oz",
        sku: "CAFE-MT-16",
        barcode: None,
        unit_name: "แก้ว",
        price_satang: 6_500,
        cost_micro: 0,
        stock_milli: 0,
        is_composite: true,
        use_production: false,
        is_weighted_scale: false,
    },
    SeedVariantDef {
        id: "VAR-CAFE-HONEYTEA",
        item_id: "ITM-CAFE-002",
        item_name: "ชาเขียวมะลิผสมน้ำผึ้งแท้",
        variant_name: "แก้ว 16oz",
        sku: "CAFE-HT-16",
        barcode: None,
        unit_name: "แก้ว",
        price_satang: 7_500,
        cost_micro: 0,
        stock_milli: 0,
        is_composite: true,
        use_production: false,
        is_weighted_scale: false,
    },
];

impl CoreEngine {
    pub fn trigger_emergency_ups_wal_checkpoint(&self) -> Result<(), String> {
        self.pool.checkpoint_wal_truncate()
    }

    /// Exports an encrypted SQLCipher backup snapshot into `usb_backup_dir` using atomic
    /// `.part` write -> `sync_all()` -> rename, preserving a natural-ordered 14-shift ring buffer.
    pub fn export_encrypted_usb_backup_with_ring_buffer(
        &self,
        usb_backup_dir: impl AsRef<Path>,
        shift_id_or_label: &str,
    ) -> Result<UsbBackupExportResult, String> {
        let dir = usb_backup_dir.as_ref();
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;

        // Clean orphaned partial files from prior interrupted UPS outages
        let mut cleaned_orphans = 0usize;
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let p = entry.path();
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if name.ends_with(".part")
                        || name.ends_with(".part-wal")
                        || name.ends_with(".part-shm")
                    {
                        if fs::remove_file(&p).is_ok() {
                            cleaned_orphans += 1;
                        }
                    }
                }
            }
        }

        let clean_label: String = shift_id_or_label
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let shift_token = if clean_label.trim_matches('_').is_empty() {
            "manual".to_string()
        } else {
            clean_label
        };

        let country_code = self
            .get_fiscal_config()
            .map(|f| f.country_code)
            .unwrap_or(CountryCode::Th);
        let date_str = store_local_yyyymmdd(country_code);
        let final_filename = format!("rube_backup_{date_str}_{shift_token}.rube.db");
        let final_path = dir.join(&final_filename);
        let part_path = dir.join(format!("{final_filename}.part"));
        let _ = fs::remove_file(&part_path);

        // Execute live online SQLCipher backup while checkpointing source WAL
        self.pool.with_writer_raw(|writer_db| {
            checkpoint_wal_truncate_on_conn(writer_db)?;

            {
                let mut dst_conn = open_configured_connection(&part_path, &self.raw_hex_key_64, false)
                    .map_err(|e| e.to_string())?;
                dst_conn
                    .execute_batch("PRAGMA journal_mode = DELETE;")
                    .map_err(|e| e.to_string())?;
                {
                    let backup = rusqlite::backup::Backup::new(writer_db, &mut dst_conn)
                        .map_err(|e| e.to_string())?;
                    backup
                        .run_to_completion(128, Duration::from_millis(0), None)
                        .map_err(|e| e.to_string())?;
                }
                verify_active_sqlcipher_connection(&dst_conn, &part_path)
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })?;

        // Clean any sidecar files if SQLite touched journal during open before switching to DELETE
        let _ = fs::remove_file(format!("{}-wal", part_path.display()));
        let _ = fs::remove_file(format!("{}-shm", part_path.display()));

        {
            let file = fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&part_path)
                .map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
        }
        if final_path.exists() {
            let _ = fs::remove_file(&final_path);
        }
        fs::rename(&part_path, &final_path).map_err(|e| e.to_string())?;

        // Atomically mirror `keystore.manifest.json` alongside the encrypted `.rube.db` snapshot
        // so disaster recovery on a replacement machine has both the encrypted DB and Dual-KEK slots.
        let default_manifest = self.state_dir.join("keystore.manifest.json");
        copy_keystore_manifest_atomic(&default_manifest, dir)
            .map_err(|e| format!("Failed to mirror keystore.manifest.json into backup dir: {e}"))?;

        // Rotate 14-shift natural ring buffer
        let mut completed: Vec<PathBuf> = fs::read_dir(dir)
            .map_err(|e| e.to_string())?
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|s| {
                        s.starts_with("rube_backup_")
                            && (s.ends_with(".rube.db") || s.ends_with(".db.enc"))
                    })
                    .unwrap_or(false)
            })
            .collect();

        completed.sort_by(|a, b| {
            let an = a.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            let bn = b.file_name().and_then(|n| n.to_str()).unwrap_or_default();
            compare_backup_filenames_natural(an, bn)
        });

        let mut evicted_oldest_backup_path: Option<String> = None;
        if completed.len() > MAX_RING_BUFFER_SHIFTS {
            let to_remove = completed.len() - MAX_RING_BUFFER_SHIFTS;
            for old in completed.iter().take(to_remove) {
                let _ = fs::remove_file(old);
                evicted_oldest_backup_path = Some(old.display().to_string());
            }
            completed.drain(0..to_remove);
        }

        Ok(UsbBackupExportResult {
            written_backup_path: final_path.display().to_string(),
            evicted_oldest_backup_path,
            retained_backups_count: completed.len(),
            cleaned_orphaned_part_files_count: cleaned_orphans,
        })
    }

    pub fn compute_protected_config_hmac_hex(&self, key: &str, value: &str) -> String {
        crate::db::keyring::compute_protected_config_hmac_hex(
            self.raw_hex_key_64.as_bytes(),
            key,
            value,
        )
    }

    pub fn verify_protected_config_hmac_hex(&self, key: &str, value: &str, sig_hex: &str) -> bool {
        crate::db::keyring::verify_protected_config_hmac(
            self.raw_hex_key_64.as_bytes(),
            key,
            value,
            sig_hex,
        )
    }

    pub(crate) fn upsert_protected_store_config_on_db(
        &self,
        db: &Connection,
        key: &str,
        value: &str,
        updated_by_user_id: &str,
    ) -> Result<(), String> {
        let hmac_hex = self.compute_protected_config_hmac_hex(key, value);
        db.execute(
            "INSERT INTO store_config (key, value, is_protected, hmac_signature_hex, updated_by, updated_at)
             VALUES (?1, ?2, 1, ?3, ?4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
             ON CONFLICT(key) DO UPDATE SET
               value = excluded.value,
               is_protected = 1,
               hmac_signature_hex = excluded.hmac_signature_hex,
               updated_by = excluded.updated_by,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
            params![key, value, hmac_hex, updated_by_user_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn upsert_protected_store_config(
        &self,
        key: &str,
        value: &str,
        updated_by_user_id: &str,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            self.upsert_protected_store_config_on_db(db, key, value, updated_by_user_id)
        })
    }

    pub fn set_protected_store_config(
        &self,
        key: &str,
        value: &str,
        actor_user_id: &str,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            self.upsert_protected_store_config_on_db(db, key, value, actor_user_id)?;
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('PROTECTED_CONFIG_UPDATED', ?1, 'POS-TERM-01', ?2, '[PROTECTED]', ?3)",
                params![actor_user_id, key, value],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn get_verified_protected_store_config(&self, key: &str) -> Result<Option<String>, String> {
        self.pool.execute_read(|db| {
            let row: Option<(String, i64, Option<String>)> = db
                .query_row(
                    "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?1",
                    params![key],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((value, is_protected, sig_opt)) = row else {
                return Ok(None);
            };
            if is_protected == 1 {
                let Some(sig_hex) = sig_opt.as_deref() else {
                    return Err(format!(
                        "CRITICAL SECURITY ERROR: Protected store_config key '{key}' is missing HMAC signature"
                    ));
                };
                if !self.verify_protected_config_hmac_hex(key, &value, sig_hex) {
                    return Err(format!(
                        "CRITICAL SECURITY ERROR: Protected store_config key '{key}' failed HMAC integrity verification"
                    ));
                }
            }
            Ok(Some(value))
        })
    }

    pub fn set_business_profile_mode(
        &self,
        profile: BusinessProfile,
        actor_user_id: &str,
    ) -> Result<(), String> {
        let profile_str = enum_to_string(&profile);
        self.pool.execute_write_immediate(|db| {
            let prev: Option<String> = db
                .query_row(
                    "SELECT value FROM store_config WHERE key = 'business_profile'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            self.upsert_protected_store_config_on_db(db, "business_profile", &profile_str, actor_user_id)?;
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('BUSINESS_PROFILE_CHANGED', ?1, 'POS-TERM-01', 'business_profile', ?2, ?3)",
                params![actor_user_id, prev, profile_str],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub(crate) fn get_verified_business_profile_on_db(
        &self,
        db: &Connection,
    ) -> Result<BusinessProfile, String> {
        let row: Option<(String, i64, Option<String>)> = db
            .query_row(
                "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = 'business_profile'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((value, is_protected, sig_opt)) = row else {
            return Ok(BusinessProfile::Hybrid);
        };
        if is_protected == 1 {
            let Some(sig_hex) = sig_opt.as_deref() else {
                return Err("SECURITY TAMPER DETECTED: Protected business_profile missing HMAC signature".to_string());
            };
            if !self.verify_protected_config_hmac_hex("business_profile", &value, sig_hex) {
                return Err("SECURITY TAMPER DETECTED: HMAC verification failed for business_profile".to_string());
            }
        }
        parse_enum_str(&value)
            .ok_or_else(|| format!("Invalid BusinessProfile '{value}' in store_config"))
    }

    pub fn get_verified_business_profile_mode(&self) -> Result<BusinessProfile, String> {
        let Some(raw) = self.get_verified_protected_store_config("business_profile")? else {
            return Ok(BusinessProfile::Hybrid);
        };
        parse_enum_str(&raw).ok_or_else(|| format!("Invalid BusinessProfile '{raw}' in store_config"))
    }

    pub fn hash_staff_pin(&self, raw_pin: &str) -> Result<String, String> {
        let pin = raw_pin.trim();
        if pin.len() < 4 || !pin.chars().all(|c| c.is_ascii_digit()) {
            return Err("PIN must be at least 4 numeric digits".to_string());
        }
        let mut salt_bytes = [0u8; 16];
        getrandom::getrandom(&mut salt_bytes).map_err(|e| e.to_string())?;
        let salt = SaltString::encode_b64(&salt_bytes).map_err(|e| e.to_string())?;
        let params = Params::new(8192, 2, 1, Some(32)).map_err(|e| e.to_string())?;
        let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
        let hash = argon2
            .hash_password(pin.as_bytes(), &salt)
            .map_err(|e| e.to_string())?
            .to_string();
        Ok(hash)
    }

    fn matches_pin_hash(&self, raw_pin: &str, stored_hash: &str) -> bool {
        let trimmed = raw_pin.trim();
        if stored_hash.starts_with("$argon2") {
            let Ok(parsed) = PasswordHash::new(stored_hash) else {
                return false;
            };
            return Argon2::default()
                .verify_password(trimmed.as_bytes(), &parsed)
                .is_ok();
        }
        if let Some(hex_digest) = stored_hash.strip_prefix("sha256:") {
            let mut h = Sha256::new();
            h.update(trimmed.as_bytes());
            let actual = hex::encode(h.finalize());
            return bool::from(actual.as_bytes().ct_eq(hex_digest.to_ascii_lowercase().as_bytes()));
        }
        false
    }

    fn demo_seed_pin_hashes(&self) -> Result<&'static (String, String, String), String> {
        static DEMO_HASHES: std::sync::OnceLock<(String, String, String)> =
            std::sync::OnceLock::new();
        if let Some(existing) = DEMO_HASHES.get() {
            return Ok(existing);
        }
        let owner = self.hash_staff_pin("999999")?;
        let cashier = self.hash_staff_pin("111111")?;
        let wh = self.hash_staff_pin("222222")?;
        let _ = DEMO_HASHES.set((owner, cashier, wh));
        Ok(DEMO_HASHES.get().expect("demo hashes initialized"))
    }

    /// R3-H05: Updates a variant's barcode atomically on the serialized SQLCipher writer pool.
    pub fn update_variant_barcode(&self, variant_id: &str, barcode: &str) -> Result<(), String> {
        let clean_vid = variant_id.trim();
        let clean_bc = barcode.trim();
        if clean_vid.is_empty() || clean_bc.is_empty() {
            return Err("HTTP 400 Bad Request: variantId and barcode are required".to_string());
        }
        self.pool.execute_write_immediate(|db| {
            let changed = db
                .execute(
                    "UPDATE item_variants SET barcode = ?1 WHERE id = ?2",
                    params![clean_bc, clean_vid],
                )
                .map_err(|e| format!("HTTP 409 Conflict: ไม่สามารถบันทึกบาร์โค้ดได้ ({e})"))?;
            if changed == 0 {
                return Err(format!("HTTP 404 Not Found: ไม่พบรหัสสินค้า {clean_vid}"));
            }
            Ok(())
        })
    }

    pub fn list_staff_users(&self) -> Result<Vec<StaffUserDto>, String> {
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, username, display_name, role, active, created_at
                     FROM users
                     ORDER BY CASE role
                       WHEN 'OWNER' THEN 1
                       WHEN 'MANAGER' THEN 2
                       WHEN 'CASHIER' THEN 3
                       WHEN 'WAREHOUSE' THEN 4
                       ELSE 5
                     END ASC, username ASC",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let role_str: String = r.get(3)?;
                    let role = parse_enum_str(&role_str).unwrap_or(UserRole::Cashier);
                    Ok(StaffUserDto {
                        id: r.get(0)?,
                        username: r.get(1)?,
                        display_name: r.get(2)?,
                        role,
                        active: r.get::<_, i64>(4)? == 1,
                        created_at: r.get(5)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn authenticate_staff_by_pin(
        &self,
        pin: &str,
        required_roles: Option<&[UserRole]>,
        user_id: Option<&str>,
    ) -> Result<StaffUserDto, String> {
        self.authenticate_staff_by_pin_with_options(pin, required_roles, user_id, true)
    }

    pub fn authenticate_staff_by_pin_with_options(
        &self,
        pin: &str,
        required_roles: Option<&[UserRole]>,
        user_id: Option<&str>,
        write_audit_log: bool,
    ) -> Result<StaffUserDto, String> {
        let trimmed_pin = pin.trim();
        if trimmed_pin.len() < 4 {
            return Err("HTTP 401 รหัส PIN ไม่ถูกต้อง (PIN ต้องมีอย่างน้อย 4 หลัก)".to_string());
        }

        let candidates: Vec<(StaffUserDto, String)> = self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, username, display_name, role, pin_hash, active, created_at
                     FROM users
                     WHERE active = 1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| {
                    let role_str: String = r.get(3)?;
                    let role = parse_enum_str(&role_str).unwrap_or(UserRole::Cashier);
                    Ok((
                        StaffUserDto {
                            id: r.get(0)?,
                            username: r.get(1)?,
                            display_name: r.get(2)?,
                            role,
                            active: r.get::<_, i64>(5)? == 1,
                            created_at: r.get(6)?,
                        },
                        r.get::<_, String>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut list = Vec::new();
            for row in rows {
                list.push(row.map_err(|e| e.to_string())?);
            }
            Ok(list)
        })?;

        let target_uid = user_id.map(str::trim).filter(|s| !s.is_empty());
        let mut matched: Option<StaffUserDto> = None;
        for (user, pin_hash) in &candidates {
            if let Some(uid) = target_uid {
                if user.id != uid {
                    continue;
                }
            }
            if self.matches_pin_hash(trimmed_pin, pin_hash) {
                matched = Some(user.clone());
                break;
            }
        }

        let Some(user) = matched else {
            if write_audit_log {
                let _ = self.pool.execute_write_immediate(|db| {
                    db.execute(
                        "INSERT INTO security_audit_logs (
                           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                         ) VALUES ('STAFF_PIN_AUTH_FAILED', ?1, 'POS-TERM-01', 'PIN_VERIFY', NULL, 'FAILED')",
                        params![target_uid],
                    )
                    .map_err(|e| e.to_string())?;
                    Ok(())
                });
            }
            return Err("HTTP 401 รหัส PIN ไม่ถูกต้อง หรือบัญชีถูกระงับ".to_string());
        };

        if let Some(allowed) = required_roles {
            if !allowed.is_empty() && !allowed.contains(&user.role) {
                return Err(format!(
                    "HTTP 403 สิทธิ์ '{}' ไม่เพียงพอสำหรับการดำเนินการนี้",
                    enum_to_string(&user.role)
                ));
            }
        }

        if write_audit_log {
            let _ = self.pool.execute_write_immediate(|db| {
                db.execute(
                    "INSERT INTO security_audit_logs (
                       event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                     ) VALUES ('STAFF_PIN_AUTH_SUCCESS', ?1, 'POS-TERM-01', 'PIN_VERIFY', NULL, ?2)",
                    params![user.id, enum_to_string(&user.role)],
                )
                .map_err(|e| e.to_string())?;
                Ok(())
            });
        }

        Ok(user)
    }

    pub fn upsert_staff_user(&self, input: UpsertStaffUserInput) -> Result<StaffUserDto, String> {
        let user_id = input
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(|| new_prefixed_id("USR"));
        let username = input.username.trim().to_string();
        let display_name = input.display_name.trim().to_string();
        if username.is_empty() || display_name.is_empty() {
            return Err("username and displayName are required".to_string());
        }

        let computed_pin_hash = match input.pin.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(pin) => Some(self.hash_staff_pin(pin)?),
            None => None,
        };
        let active_int = if input.active == Some(false) { 0 } else { 1 };
        let role_str = enum_to_string(&input.role);

        self.pool.execute_write_immediate(|db| {
            let existing: Option<(String,)> = db
                .query_row("SELECT id FROM users WHERE id = ?1", params![user_id], |r| Ok((r.get(0)?,)))
                .optional()
                .map_err(|e| e.to_string())?;

            if existing.is_some() {
                if let Some(ref new_hash) = computed_pin_hash {
                    db.execute(
                        "UPDATE users SET username = ?1, display_name = ?2, role = ?3, pin_hash = ?4, active = ?5 WHERE id = ?6",
                        params![username, display_name, role_str, new_hash, active_int, user_id],
                    )
                    .map_err(|e| e.to_string())?;
                } else {
                    db.execute(
                        "UPDATE users SET username = ?1, display_name = ?2, role = ?3, active = ?4 WHERE id = ?5",
                        params![username, display_name, role_str, active_int, user_id],
                    )
                    .map_err(|e| e.to_string())?;
                }
            } else {
                let Some(ref new_hash) = computed_pin_hash else {
                    return Err("PIN (at least 4 digits) is required when creating a new staff user".to_string());
                };
                db.execute(
                    "INSERT INTO users (id, username, display_name, role, pin_hash, active)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![user_id, username, display_name, role_str, new_hash, active_int],
                )
                .map_err(|e| e.to_string())?;
            }

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('STAFF_USER_UPSERTED', ?1, 'POS-TERM-01', ?2, NULL, ?3)",
                params![input.actor_user_id, user_id, role_str],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.list_staff_users()?
            .into_iter()
            .find(|u| u.id == user_id)
            .ok_or_else(|| format!("Failed to reload staff user {user_id}"))
    }

    pub(crate) fn read_verified_store_config_on_db(
        &self,
        db: &Connection,
        key: &str,
    ) -> Result<Option<String>, String> {
        let row: Option<(String, i64, Option<String>)> = db
            .query_row(
                "SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?1",
                params![key],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((value, is_protected, sig_opt)) = row else {
            return Ok(None);
        };
        if is_protected == 1 {
            let Some(sig_hex) = sig_opt.as_deref() else {
                return Err(format!(
                    "CRITICAL SECURITY ERROR: Protected store_config key '{key}' is missing HMAC signature"
                ));
            };
            if !self.verify_protected_config_hmac_hex(key, &value, sig_hex) {
                return Err(format!(
                    "CRITICAL SECURITY ERROR: Protected store_config key '{key}' failed HMAC integrity verification"
                ));
            }
        }
        Ok(Some(value))
    }

    pub(crate) fn get_fiscal_config_on_db(&self, db: &Connection) -> Result<FiscalConfigDto, String> {
        let country_raw = self.read_verified_store_config_on_db(db, "country_code")?;
        let country_code = normalize_country_code(country_raw.as_deref().unwrap_or("TH"));
        let defaults = match country_code {
            CountryCode::La => default_la_fiscal_config(),
            CountryCode::Th => default_th_fiscal_config(),
        };

        let currency_raw = self.read_verified_store_config_on_db(db, "currency_code")?;
        let currency_code = normalize_currency_code(
            currency_raw.as_deref().unwrap_or(""),
            country_code,
        );

        let ui_locale_raw = self.read_verified_store_config_on_db(db, "ui_locale")?;
        let ui_locale = normalize_locale_code(
            ui_locale_raw.as_deref().unwrap_or(""),
            defaults.ui_locale,
        );
        let receipt_locale_raw = self.read_verified_store_config_on_db(db, "receipt_locale")?;
        let receipt_locale = normalize_locale_code(
            receipt_locale_raw.as_deref().unwrap_or(""),
            defaults.receipt_locale,
        );

        let vat_rate_bps = self
            .read_verified_store_config_on_db(db, "vat_rate_bps")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .map(|n| n.clamp(0, 5_000))
            .unwrap_or(defaults.vat_rate_bps);

        let default_tax_mode = self
            .read_verified_store_config_on_db(db, "default_tax_mode")?
            .and_then(|s| parse_enum_str::<TaxMode>(&s))
            .unwrap_or(defaults.default_tax_mode);

        let cash_rounding_step_major = if currency_code == rube_shared_contracts::currency::CurrencyCode::Lak {
            self.read_verified_store_config_on_db(db, "cash_rounding_step_major")?
                .and_then(|s| s.trim().parse::<i64>().ok())
                .map(normalize_cash_rounding_step_major)
                .unwrap_or(defaults.cash_rounding_step_major)
        } else {
            0
        };

        let scale_price_embedded_multiplier = self
            .read_verified_store_config_on_db(db, "scale_price_embedded_multiplier")?
            .and_then(|s| s.trim().parse::<i64>().ok())
            .map(|v| normalize_scale_price_embedded_multiplier(v, country_code))
            .unwrap_or(defaults.scale_price_embedded_multiplier);

        let store_address = self
            .read_verified_store_config_on_db(db, "store_address")?
            .unwrap_or_default();
        let lao_qr_static_template = self
            .read_verified_store_config_on_db(db, "lao_qr_static_template")?
            .unwrap_or_default();
        let lao_qr_verification_policy = self
            .read_verified_store_config_on_db(db, "lao_qr_verification_policy")?
            .map(|s| normalize_lao_qr_verification_policy(&s))
            .unwrap_or(defaults.lao_qr_verification_policy);

        let parsed_fx = self
            .read_verified_store_config_on_db(db, "fx_rates_json")?
            .and_then(|raw| serde_json::from_str::<FxRatesConfigDto>(&raw).ok());
        let fx_rates = normalize_fx_rates_config(parsed_fx.as_ref(), country_code);

        Ok(FiscalConfigDto {
            country_code,
            currency_code,
            currency_symbol: get_currency_symbol(currency_code).to_string(),
            currency_decimals: get_currency_decimals(currency_code),
            ui_locale,
            receipt_locale,
            vat_rate_bps,
            default_tax_mode,
            cash_rounding_step_major,
            scale_price_embedded_multiplier,
            store_address,
            lao_qr_static_template,
            lao_qr_verification_policy,
            fx_rates,
        })
    }

    pub fn get_fiscal_config(&self) -> Result<FiscalConfigDto, String> {
        self.pool.execute_read(|db| self.get_fiscal_config_on_db(db))
    }

    fn assert_valid_lao_qr_static_template_if_non_empty(&self, raw: &str) -> Result<String, String> {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Ok(String::new());
        }
        let validated = validate_lao_qr_static_template(trimmed);
        if !validated.valid {
            return Err(format!(
                "HTTP 400 LAOQR template invalid: {}",
                validated
                    .error_reason
                    .unwrap_or_else(|| "CRC-16 or EMVCo format mismatch".to_string())
            ));
        }
        Ok(trimmed.to_string())
    }

    pub fn update_ui_locale(
        &self,
        ui_locale: Option<LocaleCode>,
        receipt_locale: Option<LocaleCode>,
        updated_by_user_id: &str,
    ) -> Result<FiscalConfigDto, String> {
        let prev = self.get_fiscal_config()?;
        let next_ui = ui_locale.unwrap_or(prev.ui_locale);
        let next_rcpt = receipt_locale.unwrap_or(prev.receipt_locale);

        self.pool.execute_write_immediate(|db| {
            let mut stmt = db
                .prepare(
                    "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
                     VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                     ON CONFLICT(key) DO UPDATE SET
                       value = excluded.value,
                       updated_by = excluded.updated_by,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                )
                .map_err(|e| e.to_string())?;
            stmt.execute(params!["ui_locale", enum_to_string(&next_ui), updated_by_user_id])
                .map_err(|e| e.to_string())?;
            stmt.execute(params![
                "receipt_locale",
                enum_to_string(&next_rcpt),
                updated_by_user_id
            ])
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.get_fiscal_config()
    }

    pub fn update_fiscal_config(&self, input: UpdateFiscalConfigInput) -> Result<FiscalConfigDto, String> {
        let prev = self.get_fiscal_config()?;
        let country_code = input.country_code.unwrap_or(prev.country_code);
        let defaults = match country_code {
            CountryCode::La => default_la_fiscal_config(),
            CountryCode::Th => default_th_fiscal_config(),
        };
        let currency_code = defaults.currency_code;
        let ui_locale = input.ui_locale.unwrap_or(prev.ui_locale);
        let receipt_locale = input.receipt_locale.unwrap_or(prev.receipt_locale);
        let vat_rate_bps = input
            .vat_rate_bps
            .map(|v| v.clamp(0, 5_000))
            .unwrap_or(prev.vat_rate_bps);
        let default_tax_mode = input.default_tax_mode.unwrap_or_else(|| {
            if vat_rate_bps == 0 {
                TaxMode::None
            } else {
                prev.default_tax_mode
            }
        });
        let cash_rounding_step_major =
            if currency_code == rube_shared_contracts::currency::CurrencyCode::Lak {
                normalize_cash_rounding_step_major(
                    input
                        .cash_rounding_step_major
                        .unwrap_or(prev.cash_rounding_step_major),
                )
            } else {
                0
            };
        let scale_price_embedded_multiplier = normalize_scale_price_embedded_multiplier(
            input
                .scale_price_embedded_multiplier
                .unwrap_or(prev.scale_price_embedded_multiplier),
            country_code,
        );
        let store_address = input
            .store_address
            .as_deref()
            .map(str::trim)
            .map(ToOwned::to_owned)
            .unwrap_or(prev.store_address);
        let lao_qr_static_template = if let Some(ref tpl) = input.lao_qr_static_template {
            self.assert_valid_lao_qr_static_template_if_non_empty(tpl)?
        } else {
            prev.lao_qr_static_template
        };
        let lao_qr_verification_policy = input
            .lao_qr_verification_policy
            .unwrap_or(prev.lao_qr_verification_policy);
        let fx_rates = normalize_fx_rates_config(
            input.fx_rates.as_ref().or(Some(&prev.fx_rates)),
            country_code,
        );
        let fx_json = serde_json::to_string(&fx_rates).map_err(|e| e.to_string())?;

        self.pool.execute_write_immediate(|db| {
            let mut plain = db
                .prepare(
                    "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
                     VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                     ON CONFLICT(key) DO UPDATE SET
                       value = excluded.value,
                       updated_by = excluded.updated_by,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                )
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["ui_locale", enum_to_string(&ui_locale), input.updated_by_user_id])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params![
                    "receipt_locale",
                    enum_to_string(&receipt_locale),
                    input.updated_by_user_id
                ])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["store_address", store_address, input.updated_by_user_id])
                .map_err(|e| e.to_string())?;

            let entries = [
                ("country_code", enum_to_string(&country_code)),
                ("currency_code", enum_to_string(&currency_code)),
                ("vat_rate_bps", vat_rate_bps.to_string()),
                ("default_tax_mode", enum_to_string(&default_tax_mode)),
                ("cash_rounding_step_major", cash_rounding_step_major.to_string()),
                (
                    "scale_price_embedded_multiplier",
                    scale_price_embedded_multiplier.to_string(),
                ),
                ("lao_qr_static_template", lao_qr_static_template),
                (
                    "lao_qr_verification_policy",
                    enum_to_string(&lao_qr_verification_policy),
                ),
                ("fx_rates_json", fx_json),
            ];
            for (k, v) in entries {
                self.upsert_protected_store_config_on_db(db, k, &v, &input.updated_by_user_id)?;
            }

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('FISCAL_CONFIG_UPDATED', ?1, 'POS-TERM-01', 'FISCAL_CONFIG', NULL, ?2)",
                params![
                    input.updated_by_user_id,
                    format!(
                        "{}:{}:vat={}bps:rounding={}",
                        enum_to_string(&country_code),
                        enum_to_string(&currency_code),
                        vat_rate_bps,
                        cash_rounding_step_major
                    )
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.get_fiscal_config()
    }

    pub fn get_store_identity_settings(
        &self,
        outlet_id: &str,
    ) -> Result<StoreIdentitySettingsDto, String> {
        let profile = self.get_verified_business_profile_mode()?;
        let fiscal = self.get_fiscal_config()?;
        let prompt_pay_id = self
            .get_verified_protected_store_config("promptpay_merchant_id")?
            .unwrap_or_default();

        self.pool.execute_read(|db| {
            let row: Option<(String, String, Option<String>, Option<String>, Option<String>)> = db
                .query_row(
                    "SELECT code, name, tax_id, branch_code, rd_pos_reg_no FROM outlets WHERE id = ?1",
                    params![outlet_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let (code, name, tax_id, branch_code, rd_pos_reg_no) = row.unwrap_or_else(|| {
                (
                    "HQ-01".to_string(),
                    "RUBE Store".to_string(),
                    Some(String::new()),
                    Some("00000".to_string()),
                    Some(String::new()),
                )
            });

            Ok(StoreIdentitySettingsDto {
                outlet_id: outlet_id.to_string(),
                outlet_code: code,
                store_name: name,
                store_address: Some(fiscal.store_address.clone()),
                tax_id: tax_id.unwrap_or_default(),
                branch_code: branch_code.unwrap_or_else(|| "00000".to_string()),
                rd_pos_reg_no: rd_pos_reg_no.unwrap_or_default(),
                prompt_pay_id,
                business_profile: profile,
                fiscal_config: Some(fiscal),
            })
        })
    }

    pub fn update_store_identity_settings(
        &self,
        input: UpdateStoreIdentitySettingsInput,
    ) -> Result<StoreIdentitySettingsDto, String> {
        let outlet_id = input
            .outlet_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("OUTLET-HQ")
            .to_string();
        let store_name = input.store_name.trim().to_string();
        if store_name.is_empty() {
            return Err("storeName is required".to_string());
        }

        let prev_fiscal = self.get_fiscal_config()?;
        let country_code = input.country_code.unwrap_or(prev_fiscal.country_code);
        let clean_prompt_pay: String = input
            .prompt_pay_id
            .chars()
            .filter(|c| c.is_ascii_digit())
            .collect();
        if country_code == CountryCode::Th
            && !clean_prompt_pay.is_empty()
            && !matches!(clean_prompt_pay.len(), 10 | 13 | 15)
        {
            return Err("PromptPay ID must be 10, 13, or 15 digits".to_string());
        }

        let defaults = match country_code {
            CountryCode::La => default_la_fiscal_config(),
            CountryCode::Th => default_th_fiscal_config(),
        };
        let currency_code = defaults.currency_code;
        let ui_locale = input.ui_locale.unwrap_or(prev_fiscal.ui_locale);
        let receipt_locale = input.receipt_locale.unwrap_or(prev_fiscal.receipt_locale);
        let vat_rate_bps = input
            .vat_rate_bps
            .map(|v| v.clamp(0, 5_000))
            .unwrap_or(prev_fiscal.vat_rate_bps);
        let default_tax_mode = input.default_tax_mode.unwrap_or(prev_fiscal.default_tax_mode);
        let cash_rounding_step_major =
            if currency_code == rube_shared_contracts::currency::CurrencyCode::Lak {
                normalize_cash_rounding_step_major(
                    input
                        .cash_rounding_step_major
                        .unwrap_or(prev_fiscal.cash_rounding_step_major),
                )
            } else {
                0
            };
        let scale_price_embedded_multiplier = normalize_scale_price_embedded_multiplier(
            input
                .scale_price_embedded_multiplier
                .unwrap_or(prev_fiscal.scale_price_embedded_multiplier),
            country_code,
        );
        let store_address = input
            .store_address
            .as_deref()
            .map(str::trim)
            .map(ToOwned::to_owned)
            .unwrap_or(prev_fiscal.store_address);
        let lao_qr_static_template = if let Some(ref tpl) = input.lao_qr_static_template {
            self.assert_valid_lao_qr_static_template_if_non_empty(tpl)?
        } else {
            prev_fiscal.lao_qr_static_template
        };
        let lao_qr_verification_policy = input
            .lao_qr_verification_policy
            .unwrap_or(prev_fiscal.lao_qr_verification_policy);
        let fx_rates = normalize_fx_rates_config(
            input.fx_rates.as_ref().or(Some(&prev_fiscal.fx_rates)),
            country_code,
        );
        let fx_json = serde_json::to_string(&fx_rates).map_err(|e| e.to_string())?;

        let tax_id = input.tax_id.trim().to_string();
        let branch_code = {
            let b = input.branch_code.trim();
            if b.is_empty() { "00000".to_string() } else { b.to_string() }
        };
        let rd_pos_reg_no = input.rd_pos_reg_no.trim().to_string();

        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO outlets (id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse, active)
                 VALUES (?1, 'HQ-01', ?2, ?3, ?4, ?5, 1, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   tax_id = excluded.tax_id,
                   branch_code = excluded.branch_code,
                   rd_pos_reg_no = excluded.rd_pos_reg_no",
                params![outlet_id, store_name, tax_id, branch_code, rd_pos_reg_no],
            )
            .map_err(|e| e.to_string())?;

            let mut plain = db
                .prepare(
                    "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
                     VALUES (?1, ?2, 0, ?3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                     ON CONFLICT(key) DO UPDATE SET
                       value = excluded.value,
                       updated_by = excluded.updated_by,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                )
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["ui_locale", enum_to_string(&ui_locale), input.updated_by_user_id])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params![
                    "receipt_locale",
                    enum_to_string(&receipt_locale),
                    input.updated_by_user_id
                ])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["store_address", store_address, input.updated_by_user_id])
                .map_err(|e| e.to_string())?;

            if !clean_prompt_pay.is_empty() {
                self.upsert_protected_store_config_on_db(
                    db,
                    "promptpay_merchant_id",
                    &clean_prompt_pay,
                    &input.updated_by_user_id,
                )?;
            }
            if let Some(profile) = input.business_profile {
                let profile_str = enum_to_string(&profile);
                self.upsert_protected_store_config_on_db(
                    db,
                    "business_profile",
                    &profile_str,
                    &input.updated_by_user_id,
                )?;
            }

            let fiscal_entries = [
                ("country_code", enum_to_string(&country_code)),
                ("currency_code", enum_to_string(&currency_code)),
                ("vat_rate_bps", vat_rate_bps.to_string()),
                ("default_tax_mode", enum_to_string(&default_tax_mode)),
                ("cash_rounding_step_major", cash_rounding_step_major.to_string()),
                (
                    "scale_price_embedded_multiplier",
                    scale_price_embedded_multiplier.to_string(),
                ),
                ("lao_qr_static_template", lao_qr_static_template),
                (
                    "lao_qr_verification_policy",
                    enum_to_string(&lao_qr_verification_policy),
                ),
                ("fx_rates_json", fx_json),
            ];
            for (k, v) in fiscal_entries {
                self.upsert_protected_store_config_on_db(db, k, &v, &input.updated_by_user_id)?;
            }

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('STORE_IDENTITY_UPDATED', ?1, 'POS-TERM-01', ?2, NULL, ?3)",
                params![input.updated_by_user_id, outlet_id, store_name],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })?;

        self.get_store_identity_settings(&outlet_id)
    }

    pub fn list_security_audit_logs(
        &self,
        limit: usize,
    ) -> Result<Vec<SecurityAuditLogEntryDto>, String> {
        let clamped = limit.clamp(1, 500) as i64;
        self.pool.execute_read(|db| {
            let mut stmt = db
                .prepare(
                    "SELECT id, event_type, actor_user_id, terminal_id, target_key,
                            old_value_redacted, new_value_redacted, created_at
                     FROM security_audit_logs
                     ORDER BY id DESC
                     LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![clamped], |r| {
                    Ok(SecurityAuditLogEntryDto {
                        id: r.get(0)?,
                        event_type: r.get(1)?,
                        actor_user_id: r.get(2)?,
                        terminal_id: r.get(3)?,
                        target_key: r.get(4)?,
                        old_value_redacted: r.get(5)?,
                        new_value_redacted: r.get(6)?,
                        created_at: r.get(7)?,
                    })
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                out.push(row.map_err(|e| e.to_string())?);
            }
            Ok(out)
        })
    }

    pub fn is_system_onboarded(&self) -> Result<bool, String> {
        self.pool.execute_read(|db| {
            let cfg = self.read_verified_store_config_on_db(db, "first_run_onboarded")?;
            Ok(cfg.as_deref() == Some("1"))
        })
    }

    pub fn ensure_baseline_categories_for_profile_on_db(
        &self,
        db: &Connection,
        profile: BusinessProfile,
        country_code: CountryCode,
    ) -> Result<(), String> {
        let is_la = country_code == CountryCode::La;
        if profile == BusinessProfile::Construction {
            let cats = [
                (
                    "CAT-CONST-CEMENT",
                    if is_la { "ຊີມັງ & ດິນຊາຍ" } else { "ปูนซีเมนต์ & หิน-ทราย" },
                    "#64748B",
                    "NONE",
                    1i64,
                ),
                (
                    "CAT-CONST-STEEL",
                    if is_la { "ເຫຼັກເສັ້ນ & ເຫຼັກຮູບ" } else { "เหล็กเส้น & เหล็กรูปพรรณ" },
                    "#0F172A",
                    "NONE",
                    2,
                ),
                (
                    "CAT-CONST-PIPE",
                    if is_la { "ທໍ່ PVC & ອຸປະກອນປະປາ" } else { "ท่อประปา PVC & ข้อต่อ" },
                    "#0284C7",
                    "NONE",
                    3,
                ),
                (
                    "CAT-CONST-TOOLS",
                    if is_la { "ສີທາ & ເຄື່ອງມືຊ່າງ" } else { "สีทาอาคาร & ฮาร์ดแวร์" },
                    "#D97706",
                    "NONE",
                    4,
                ),
            ];
            for (id, name, color, station, sort) in cats {
                db.execute(
                    "INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![id, name, color, station, sort],
                )
                .map_err(|e| e.to_string())?;
            }
            return Ok(());
        }

        if matches!(profile, BusinessProfile::Retail | BusinessProfile::Hybrid) {
            db.execute(
                "INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
                 VALUES ('CAT-RETAIL', ?1, '#2563EB', 'NONE', 1)",
                params![if is_la {
                    "ສິນຄ້າຂາຍຍ່ອຍ & ອາຫານສົດ"
                } else {
                    "สินค้าค้าปลีก & อาหารสด"
                }],
            )
            .map_err(|e| e.to_string())?;
        }
        if matches!(profile, BusinessProfile::Hospitality | BusinessProfile::Hybrid) {
            db.execute(
                "INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
                 VALUES ('CAT-CAFE', ?1, '#D97706', 'BAR', 2)",
                params![if is_la { "ກາເຟ & ເຄື່ອງດື່ມຄາເຟ່" } else { "เครื่องดื่มคาเฟ่" }],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO categories (id, name, display_color, kitchen_station, sort_order)
                 VALUES ('CAT-RAW', ?1, '#059669', 'PREP', 3)",
                params![if is_la { "ວັດຖຸດິບຫຼັງຮ້ານ" } else { "วัตถุดิบและของกึ่งสำเร็จรูป" }],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub(crate) fn seed_construction_demo_catalog_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        country_code: CountryCode,
    ) -> Result<(), String> {
        self.ensure_baseline_categories_for_profile_on_db(
            db,
            BusinessProfile::Construction,
            country_code,
        )?;
        db.execute(
            "INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
             VALUES ('SUP-CONST-01', 'SUP-SCG-DIST', 'Siam Cement Building Materials Co., Ltd.', '0105559001122', '02-586-3333')",
            [],
        )
        .map_err(|e| e.to_string())?;

        let is_la = country_code == CountryCode::La;
        struct ConstSeed<'a> {
            item_id: &'a str,
            var_id: &'a str,
            name: &'a str,
            cat_id: &'a str,
            unit: &'a str,
            sku: &'a str,
            barcode: Option<&'a str>,
            price_satang: i64,
            cost_micro: i64,
            stock_milli: i64,
            is_weighted: i64,
            brand: &'a str,
            spec: &'a str,
            dim: &'a str,
            station: &'a str,
            bin: &'a str,
            grams: i64,
            allow_cut: i64,
            cut_fee: i64,
        }

        let items = [
            ConstSeed {
                item_id: "ITM-CONST-CEM",
                var_id: "VAR-CONST-CEM",
                name: if is_la { "ຊີມັງປອດແລນ 50 ກກ. (Portland Cement 50kg)" } else { "ปูนซีเมนต์ปอร์ตแลนด์ 50 กก." },
                cat_id: "CAT-CONST-CEMENT",
                unit: if is_la { "ຖົງ" } else { "ถุง" },
                sku: "CON-CEM-50",
                barcode: Some("8859001000015"),
                price_satang: if is_la { 95_000 * 100 } else { 15_500 },
                cost_micro: if is_la { 78_000 * 1_000_000 } else { 125_000_000 },
                stock_milli: 240_000,
                is_weighted: 0,
                brand: "SCG",
                spec: if is_la { "50kg Type 1" } else { "ปูนโครงสร้างประเภท 1 (50 กก.)" },
                dim: if is_la { "50 kg/bag" } else { "50 กก./ถุง" },
                station: "CEMENT_SAND",
                bin: "A-01",
                grams: 50_000,
                allow_cut: 0,
                cut_fee: 0,
            },
            ConstSeed {
                item_id: "ITM-CONST-STL",
                var_id: "VAR-CONST-STL",
                name: if is_la { "ເຫຼັກຂໍ້ອ້ອຍ DB12 x 10 ມ. (Rebar DB12)" } else { "เหล็กข้ออ้อย DB12 ยาว 10 ม." },
                cat_id: "CAT-CONST-STEEL",
                unit: if is_la { "ເສັ້ນ" } else { "เส้น" },
                sku: "CON-STL-12",
                barcode: Some("8859001000022"),
                price_satang: if is_la { 115_000 * 100 } else { 19_500 },
                cost_micro: if is_la { 92_000 * 1_000_000 } else { 162_000_000 },
                stock_milli: 150_000,
                is_weighted: 0,
                brand: "TATA",
                spec: if is_la { "SD40 DB12" } else { "SD40 เต็มเส้น มอก." },
                dim: if is_la { "12mm x 10m" } else { "12 มม. × 10 ม." },
                station: "STEEL_PIPE",
                bin: "B-02",
                grams: 8_880,
                allow_cut: 1,
                cut_fee: if is_la { 5_000 * 100 } else { 1_000 },
            },
            ConstSeed {
                item_id: "ITM-CONST-PVC",
                var_id: "VAR-CONST-PVC",
                name: if is_la { "ທໍ່ PVC 4 ນິ້ວ ຊັ້ນ 8.5 x 4 ມ. (PVC Pipe 4\")" } else { "ท่อ PVC 4 นิ้ว ชั้น 8.5 ยาว 4 ม." },
                cat_id: "CAT-CONST-PIPE",
                unit: if is_la { "ເສັ້ນ" } else { "เส้น" },
                sku: "CON-PVC-04",
                barcode: Some("8859001000039"),
                price_satang: if is_la { 185_000 * 100 } else { 31_000 },
                cost_micro: if is_la { 145_000 * 1_000_000 } else { 248_000_000 },
                stock_milli: 80_000,
                is_weighted: 0,
                brand: "SCG",
                spec: if is_la { "Class 8.5" } else { "ท่อน้ำทิ้ง/ประปา ชั้น 8.5" },
                dim: if is_la { "4\" x 4m" } else { "4 นิ้ว × 4 ม." },
                station: "STEEL_PIPE",
                bin: "B-05",
                grams: 5_200,
                allow_cut: 1,
                cut_fee: if is_la { 3_000 * 100 } else { 500 },
            },
            ConstSeed {
                item_id: "ITM-CONST-NAIL",
                var_id: "VAR-CONST-NAIL",
                name: if is_la { "ຕະປູຕອກໄມ້ 3 ນິ້ວ ຊັ່ງກິໂລ (Wood Nails 3\" / kg)" } else { "ตะปูตอกไม้ 3 นิ้ว (ชั่ง กก.)" },
                cat_id: "CAT-CONST-TOOLS",
                unit: if is_la { "ກກ." } else { "กก." },
                sku: "CON-HW-03",
                barcode: None,
                price_satang: if is_la { 42_000 * 100 } else { 6_500 },
                cost_micro: if is_la { 31_000 * 1_000_000 } else { 48_000_000 },
                stock_milli: 120_000,
                is_weighted: 1,
                brand: "Hardware",
                spec: "3-inch Steel Nail",
                dim: "3 inch",
                station: "PAINT_HARDWARE",
                bin: "C-01",
                grams: 1_000,
                allow_cut: 0,
                cut_fee: 0,
            },
        ];

        for p in &items {
            db.execute(
                "INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
                 VALUES (?1, ?2, ?3, ?4, 1, 0, 0, ?5)",
                params![p.item_id, p.name, p.cat_id, p.unit, p.is_weighted],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO item_variants (id, item_id, sku, barcode, variant_name, price_satang, default_purchase_cost_micro_baht)
                 VALUES (?1, ?2, ?3, ?4, 'Standard', ?5, ?6)",
                params![p.var_id, p.item_id, p.sku, p.barcode, p.price_satang, p.cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
                 VALUES (?1, ?2, ?3, ?4, ?5, 200000, 20000)",
                params![format!("INV-{outlet_id}-{}", p.var_id), outlet_id, p.var_id, p.stock_milli, p.cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO inventory_transactions (
                   id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                   stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                   reference_type, reference_id, performed_by
                 ) VALUES (?1, ?2, ?3, 'PO_RECEIVE', ?4, 0, ?5, ?6, 'INITIAL_SEED', 'CONST-SEED-001', 'USR-OWNER-01')",
                params![format!("TX-SEED-{}", p.var_id), outlet_id, p.var_id, p.stock_milli, p.stock_milli, p.cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO variant_construction_specs (
                   variant_id, brand, spec_summary, dimension_text, yard_station, bin_location,
                   weight_grams_per_base_unit, allow_cut_to_length, cutting_fee_per_cut_satang,
                   min_margin_bps, block_below_cost
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 500, 1)",
                params![p.var_id, p.brand, p.spec, p.dim, p.station, p.bin, p.grams, p.allow_cut, p.cut_fee],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub(crate) fn seed_default_warehouse_and_catalog_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        profile: BusinessProfile,
    ) -> Result<(), String> {
        db.execute(
            "INSERT OR IGNORE INTO outlets (id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse)
             VALUES (?1, 'HQ-01', 'RUBE Flagship Store & Warehouse', '0105566001234', '00000', 'RD-POS-2026-001', 1)",
            params![outlet_id],
        )
        .map_err(|e| e.to_string())?;
        db.execute(
            "INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
             VALUES ('POS-TERM-01', ?1, 'Main Counter Leader POS', 'LEADER', 1)",
            params![outlet_id],
        )
        .map_err(|e| e.to_string())?;
        let (owner_demo_hash, cashier_demo_hash, wh_demo_hash) = self.demo_seed_pin_hashes()?;
        db.execute(
            "INSERT OR IGNORE INTO users (id, username, display_name, role, pin_hash)
             VALUES
               ('USR-OWNER-01', 'owner', 'เจ้าของร้าน (Owner)', 'OWNER', ?1),
               ('USR-CASHIER-01', 'cashier1', 'แคชเชียร์กะเช้า', 'CASHIER', ?2),
               ('USR-WH-01', 'warehouse1', 'หัวหน้าคลังสินค้า', 'WAREHOUSE', ?3)",
            params![owner_demo_hash, cashier_demo_hash, wh_demo_hash],
        )
        .map_err(|e| e.to_string())?;

        self.upsert_protected_store_config_on_db(
            db,
            "business_profile",
            &enum_to_string(&profile),
            "USR-OWNER-01",
        )?;

        if profile == BusinessProfile::Construction {
            return self.seed_construction_demo_catalog_on_db(db, outlet_id, CountryCode::Th);
        }

        let include_retail = matches!(profile, BusinessProfile::Retail | BusinessProfile::Hybrid);
        let include_hosp = matches!(profile, BusinessProfile::Hospitality | BusinessProfile::Hybrid);

        db.execute(
            "INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
             VALUES ('SUP-001', ?1, ?2, '0105559998887', '02-123-4567')",
            params![
                if include_hosp { "SUP-THAI-FOODS" } else { "SUP-GENERAL" },
                if include_hosp {
                    "บริษัท ไทยฟู้ดส์ แอนด์ เบฟเวอเรจ จำกัด"
                } else {
                    "ผู้จำหน่ายสินค้าค้าปลีกทั่วไป (General Retail Supplier)"
                }
            ],
        )
        .map_err(|e| e.to_string())?;

        self.ensure_baseline_categories_for_profile_on_db(db, profile, CountryCode::Th)?;

        for v in TH_SEED_VARIANTS {
            let is_ret = v.id.contains("RET");
            if (is_ret && !include_retail) || (!is_ret && !include_hosp) {
                continue;
            }
            let cat_id = if is_ret {
                "CAT-RETAIL"
            } else if v.id.contains("CAFE") {
                "CAT-CAFE"
            } else {
                "CAT-RAW"
            };
            db.execute(
                "INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
                 VALUES (?1, ?2, ?3, ?4, 1, ?5, ?6, ?7)",
                params![
                    v.item_id,
                    v.item_name,
                    cat_id,
                    v.unit_name,
                    bool_to_sqlite(v.is_composite),
                    bool_to_sqlite(v.use_production),
                    bool_to_sqlite(v.is_weighted_scale),
                ],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO item_variants (id, item_id, variant_name, sku, barcode, price_satang, default_purchase_cost_micro_baht)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![v.id, v.item_id, v.variant_name, v.sku, v.barcode, v.price_satang, v.cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
                 VALUES (?1, ?2, ?3, ?4, ?5, 200000, 10000)",
                params![format!("INV-{outlet_id}-{}", v.id), outlet_id, v.id, v.stock_milli, v.cost_micro],
            )
            .map_err(|e| e.to_string())?;
            if v.stock_milli != 0 {
                db.execute(
                    "INSERT OR IGNORE INTO inventory_transactions (
                       id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                       stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                       reference_type, reference_id, performed_by
                     ) VALUES (?1, ?2, ?3, 'PO_RECEIVE', ?4, 0, ?5, ?6, 'INITIAL_SEED', 'SEED-001', 'USR-WH-01')",
                    params![
                        format!("TX-SEED-{}", v.id),
                        outlet_id,
                        v.id,
                        v.stock_milli,
                        v.stock_milli,
                        v.cost_micro
                    ],
                )
                .map_err(|e| e.to_string())?;
            }
        }

        if include_hosp {
            let bom_edges = [
                ("VAR-RAW-BOBA", "VAR-RAW-DRY-BOBA", "STANDARD", 600i64, 500i64),
                ("VAR-CAFE-MILKTEA", "VAR-RAW-TEA", "TEA_BASE", 18_000, 200),
                ("VAR-CAFE-MILKTEA", "VAR-RAW-SYRUP", "SWEETENER", 30_000, 0),
                ("VAR-CAFE-MILKTEA", "VAR-RAW-BOBA", "TOPPING", 40_000, 0),
                ("VAR-CAFE-HONEYTEA", "VAR-RAW-TEA", "TEA_BASE", 15_000, 0),
                ("VAR-CAFE-HONEYTEA", "VAR-RAW-HONEY", "SWEETENER", 25_000, 0),
            ];
            for (comp, part, role, qty, waste) in bom_edges {
                db.execute(
                    "INSERT OR IGNORE INTO item_components (id, composite_variant_id, component_variant_id, component_role, quantity_milli, wastage_basis_points)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![format!("BOM-{comp}-{part}"), comp, part, role, qty, waste],
                )
                .map_err(|e| e.to_string())?;
            }
            db.execute(
                "INSERT OR IGNORE INTO modifier_groups (id, name, selection_type, min_selections, max_selections)
                 VALUES
                   ('GRP-SWEETNESS', 'ระดับความหวาน', 'SINGLE', 1, 1),
                   ('GRP-TOPPING', 'ท็อปปิ้งเพิ่มเติม', 'MULTIPLE', 0, 3)",
                [],
            )
            .map_err(|e| e.to_string())?;

            let mods: &[(&str, &str, &str, i64, &str, Option<&str>, i64, Option<&str>, i64)] = &[
                ("MOD-SWEET-50", "GRP-SWEETNESS", "หวานน้อย (50%)", 0, "ROLE_SCALE_BPS", None, 0, Some("SWEETENER"), -5_000),
                ("MOD-SWEET-0", "GRP-SWEETNESS", "ไม่หวาน (0%)", 0, "ROLE_SCALE_BPS", None, 0, Some("SWEETENER"), -10_000),
                ("MOD-EXTRA-BOBA", "GRP-TOPPING", "เพิ่มไข่มุกไต้หวัน (+15฿)", 1_500, "FIXED_QTY_DELTA", Some("VAR-RAW-BOBA"), 50_000, None, 0),
            ];
            for (id, grp, name, delta, mode, comp, q_delta, role, scale) in mods {
                db.execute(
                    "INSERT OR IGNORE INTO modifiers (
                       id, modifier_group_id, name, price_delta_satang, modifier_mode,
                       component_variant_id, quantity_delta_milli, target_component_role, scale_basis_points
                     ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                    params![id, grp, name, delta, mode, comp, q_delta, role, scale],
                )
                .map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    fn seed_lao_demo_catalog_on_db(
        &self,
        db: &Connection,
        outlet_id: &str,
        profile: BusinessProfile,
    ) -> Result<(), String> {
        if profile == BusinessProfile::Construction {
            return self.seed_construction_demo_catalog_on_db(db, outlet_id, CountryCode::La);
        }
        self.ensure_baseline_categories_for_profile_on_db(db, profile, CountryCode::La)?;
        db.execute(
            "INSERT OR IGNORE INTO suppliers (id, code, name, tax_id, phone)
             VALUES ('SUP-001', 'SUP-LAO-GEN', 'ຜູ້ສະໜອງສິນຄ້າທົ່ວໄປ (Vientiane Wholesale)', '123456789012', '020-5555-8888')",
            [],
        )
        .map_err(|e| e.to_string())?;

        let include_retail = matches!(profile, BusinessProfile::Retail | BusinessProfile::Hybrid);
        let include_hosp = matches!(profile, BusinessProfile::Hospitality | BusinessProfile::Hybrid);

        let demo: &[(&str, &str, &str, &str, &str, &str, Option<&str>, i64, i64, i64, i64, bool)] = &[
            ("ITM-LA-WATER", "VAR-LA-WATER", "ນ້ຳດື່ມ 600ml (Water 600ml)", "CAT-RETAIL", "ຂວດ", "LA-RET-001", Some("8850123456789"), 8_000, 4_500, 100_000, 0, include_retail),
            ("ITM-LA-BEER", "VAR-LA-BEER", "ເບຍລາວ 640ml (Beerlao Lager)", "CAT-RETAIL", "ຂວດ", "LA-RET-002", Some("8851234000012"), 25_000, 18_000, 60_000, 0, include_retail),
            ("ITM-LA-PORK", "VAR-LA-PORK", "ຊີ້ນໝູສາມຊັ້ນສົດ (Fresh Pork Belly)", "CAT-RETAIL", "ກກ.", "00123", None, 120_000, 95_000, 25_000, 1, include_retail),
            ("ITM-LA-COFFEE", "VAR-LA-COFFEE", "ກາເຟເຢັນລາວ (Iced Lao Coffee)", "CAT-CAFE", "ຈອກ", "LA-CAF-001", None, 35_000, 12_000, 80_000, 0, include_hosp),
            ("ITM-LA-MILKTEA", "VAR-LA-MILKTEA", "ຊານົມໄຂ່ມຸກ (Brown Sugar Milk Tea)", "CAT-CAFE", "ຈອກ", "LA-CAF-002", None, 40_000, 15_000, 80_000, 0, include_hosp),
        ];

        for (item_id, var_id, name, cat_id, unit, sku, barcode, price_lak, cost_lak, stock_milli, is_weighted, enabled) in demo {
            if !*enabled {
                continue;
            }
            let price_minor = price_lak * 100;
            let cost_micro = cost_lak * 1_000_000;
            db.execute(
                "INSERT OR IGNORE INTO items (id, name, category_id, unit_name, track_stock, is_composite, use_production, is_weighted_scale)
                 VALUES (?1, ?2, ?3, ?4, 1, 0, 0, ?5)",
                params![item_id, name, cat_id, unit, is_weighted],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO item_variants (id, item_id, sku, barcode, variant_name, price_satang, default_purchase_cost_micro_baht)
                 VALUES (?1, ?2, ?3, ?4, 'Standard', ?5, ?6)",
                params![var_id, item_id, sku, barcode, price_minor, cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht, optimal_stock_milli, low_stock_threshold_milli)
                 VALUES (?1, ?2, ?3, ?4, ?5, 50000, 10000)",
                params![format!("INV-{outlet_id}-{var_id}"), outlet_id, var_id, stock_milli, cost_micro],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "INSERT OR IGNORE INTO inventory_transactions (
                   id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                   stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                   reference_type, reference_id, performed_by
                 ) VALUES (?1, ?2, ?3, 'ADJUSTMENT', ?4, 0, ?5, ?6, 'DEMO_SEED', 'LAO-SEED-INIT', 'USR-OWNER-01')",
                params![format!("TX-SEED-{var_id}"), outlet_id, var_id, stock_milli, stock_milli, cost_micro],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn seed_default_warehouse_and_catalog(&self, outlet_id: &str) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            self.seed_default_warehouse_and_catalog_on_db(db, outlet_id, BusinessProfile::Hybrid)
        })
    }

    pub fn initialize_first_run_onboarding(
        &self,
        input: FirstRunOnboardingInput,
    ) -> Result<FirstRunOnboardingResult, String> {
        let outlet_id = "OUTLET-HQ".to_string();
        let country_code = input.country_code.unwrap_or(CountryCode::Th);
        let defaults = match country_code {
            CountryCode::La => default_la_fiscal_config(),
            CountryCode::Th => default_th_fiscal_config(),
        };
        let currency_code = defaults.currency_code;
        let ui_locale = input.ui_locale.unwrap_or(defaults.ui_locale);
        let receipt_locale = input.receipt_locale.unwrap_or(defaults.receipt_locale);
        let vat_rate_bps = input
            .vat_rate_bps
            .map(|v| v.clamp(0, 5_000))
            .unwrap_or(defaults.vat_rate_bps);
        let default_tax_mode = input.default_tax_mode.unwrap_or_else(|| {
            if vat_rate_bps == 0 {
                TaxMode::None
            } else {
                defaults.default_tax_mode
            }
        });
        let cash_rounding_step_major =
            if currency_code == rube_shared_contracts::currency::CurrencyCode::Lak {
                normalize_cash_rounding_step_major(input.cash_rounding_step_major.unwrap_or(0))
            } else {
                0
            };
        let scale_price_embedded_multiplier = normalize_scale_price_embedded_multiplier(
            input
                .scale_price_embedded_multiplier
                .unwrap_or(defaults.scale_price_embedded_multiplier),
            country_code,
        );
        let store_address = input.store_address.as_deref().unwrap_or("").trim().to_string();
        let lao_qr_static_template = if country_code == CountryCode::La {
            self.assert_valid_lao_qr_static_template_if_non_empty(
                input.lao_qr_static_template.as_deref().unwrap_or(""),
            )?
        } else {
            String::new()
        };
        let lao_qr_verification_policy = input
            .lao_qr_verification_policy
            .unwrap_or(LaoQrVerificationPolicy::StrictRef);
        let fx_rates = normalize_fx_rates_config(input.fx_rates.as_ref(), country_code);
        let fx_json = serde_json::to_string(&fx_rates).map_err(|e| e.to_string())?;

        let clean_prompt_pay: String = input
            .prompt_pay_id
            .chars()
            .filter(|c| c.is_ascii_digit())
            .collect();
        if country_code == CountryCode::Th && !matches!(clean_prompt_pay.len(), 10 | 13 | 15) {
            return Err("PromptPay ID must be 10, 13, or 15 digits".to_string());
        }

        let owner_pin_hash = self.hash_staff_pin(&input.owner_pin)?;
        let opening_cash_satang = input.opening_cash_satang.max(0);
        let store_name = input.store_name.trim().to_string();
        let tax_id = input.tax_id.trim().to_string();
        let branch_code = {
            let b = input.branch_code.trim();
            if b.is_empty() { "00000".to_string() } else { b.to_string() }
        };
        let rd_pos_reg_no = {
            let r = input.rd_pos_reg_no.trim();
            if r.is_empty() {
                if country_code == CountryCode::La {
                    "LA-POS-0001".to_string()
                } else {
                    "RD-POS-0001".to_string()
                }
            } else {
                r.to_string()
            }
        };
        let owner_username = input
            .owner_username
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("owner")
            .to_string();
        let owner_display_name = {
            let d = input.owner_display_name.trim();
            if d.is_empty() {
                if country_code == CountryCode::La {
                    "ເຈົ້າຂອງຮ້ານ (Owner)".to_string()
                } else {
                    "เจ้าของร้าน".to_string()
                }
            } else {
                d.to_string()
            }
        };

        let (shift_id, seeded_count) = self.pool.execute_write_immediate(|db| {
            if input.load_demo_sample_catalog && country_code == CountryCode::Th {
                self.seed_default_warehouse_and_catalog_on_db(
                    db,
                    &outlet_id,
                    input.business_profile,
                )?;
                // R1-H04: Deactivate demo staff accounts with well-known demo PINs (111111/222222)
                // after real production first-run onboarding so only the owner's custom PIN is active.
                db.execute(
                    "UPDATE users SET active = 0 WHERE id IN ('USR-CASHIER-01', 'USR-WH-01')",
                    [],
                )
                .map_err(|e| e.to_string())?;
            }

            db.execute(
                "INSERT INTO outlets (id, code, name, tax_id, branch_code, rd_pos_reg_no, is_warehouse, active)
                 VALUES (?1, 'HQ-01', ?2, ?3, ?4, ?5, 1, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   name = excluded.name,
                   tax_id = excluded.tax_id,
                   branch_code = excluded.branch_code,
                   rd_pos_reg_no = excluded.rd_pos_reg_no",
                params![outlet_id, store_name, tax_id, branch_code, rd_pos_reg_no],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
                 VALUES ('POS-TERM-01', ?1, 'Main Counter Leader POS', 'LEADER', 1)",
                params![outlet_id],
            )
            .map_err(|e| e.to_string())?;

            db.execute(
                "INSERT INTO users (id, username, display_name, role, pin_hash, active)
                 VALUES ('USR-OWNER-01', ?1, ?2, 'OWNER', ?3, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   username = excluded.username,
                   display_name = excluded.display_name,
                   pin_hash = excluded.pin_hash,
                   active = 1",
                params![owner_username, owner_display_name, owner_pin_hash],
            )
            .map_err(|e| e.to_string())?;

            if input.load_demo_sample_catalog && country_code == CountryCode::La {
                self.seed_lao_demo_catalog_on_db(db, &outlet_id, input.business_profile)?;
            } else if !input.load_demo_sample_catalog {
                self.ensure_baseline_categories_for_profile_on_db(
                    db,
                    input.business_profile,
                    country_code,
                )?;
                db.execute(
                    "INSERT OR IGNORE INTO suppliers (id, code, name)
                     VALUES ('SUP-001', 'SUP-GENERAL', ?1)",
                    params![if country_code == CountryCode::La {
                        "ຜູ້ສະໜອງສິນຄ້າທົ່ວໄປ (General Supplier)"
                    } else {
                        "ผู้จำหน่ายทั่วไป (General Supplier)"
                    }],
                )
                .map_err(|e| e.to_string())?;
            }

            let mut plain = db
                .prepare(
                    "INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
                     VALUES (?1, ?2, 0, 'USR-OWNER-01', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
                     ON CONFLICT(key) DO UPDATE SET
                       value = excluded.value,
                       updated_by = excluded.updated_by,
                       updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')",
                )
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["ui_locale", enum_to_string(&ui_locale)])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["receipt_locale", enum_to_string(&receipt_locale)])
                .map_err(|e| e.to_string())?;
            plain
                .execute(params!["store_address", store_address])
                .map_err(|e| e.to_string())?;

            let mut signed = vec![
                ("first_run_onboarded", "1".to_string()),
                ("business_profile", enum_to_string(&input.business_profile)),
                ("country_code", enum_to_string(&country_code)),
                ("currency_code", enum_to_string(&currency_code)),
                ("vat_rate_bps", vat_rate_bps.to_string()),
                ("default_tax_mode", enum_to_string(&default_tax_mode)),
                ("cash_rounding_step_major", cash_rounding_step_major.to_string()),
                (
                    "scale_price_embedded_multiplier",
                    scale_price_embedded_multiplier.to_string(),
                ),
                ("lao_qr_static_template", lao_qr_static_template),
                (
                    "lao_qr_verification_policy",
                    enum_to_string(&lao_qr_verification_policy),
                ),
                ("fx_rates_json", fx_json),
            ];
            if !clean_prompt_pay.is_empty() {
                signed.push(("promptpay_merchant_id", clean_prompt_pay));
            }
            for (k, v) in signed {
                self.upsert_protected_store_config_on_db(db, k, &v, "USR-OWNER-01")?;
            }

            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('FIRST_RUN_ONBOARDING_COMPLETED', 'USR-OWNER-01', 'POS-TERM-01', 'SYSTEM_BOOTSTRAP', NULL, ?1)",
                params![format!(
                    "country={}:currency={}:vat={}:profile={}:cleanStart={}",
                    enum_to_string(&country_code),
                    enum_to_string(&currency_code),
                    vat_rate_bps,
                    enum_to_string(&input.business_profile),
                    !input.load_demo_sample_catalog
                )],
            )
            .map_err(|e| e.to_string())?;

            let existing_shift_id: Option<String> = db
                .query_row(
                    "SELECT id FROM pos_shifts
                     WHERE outlet_id = ?1 AND terminal_id = 'POS-TERM-01' AND status = 'OPEN'
                     ORDER BY opened_at DESC LIMIT 1",
                    params![outlet_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            let shift_id = if let Some(eid) = existing_shift_id {
                eid
            } else {
                let date_str = store_local_yyyymmdd(country_code);
                let mut seq = 1usize;
                let shift_number = loop {
                    let candidate = format!("SHF-{date_str}-{seq:03}");
                    let exists: Option<i64> = db
                        .query_row(
                            "SELECT 1 FROM pos_shifts WHERE shift_number = ?1 LIMIT 1",
                            params![candidate],
                            |r| r.get(0),
                        )
                        .optional()
                        .map_err(|e| e.to_string())?;
                    if exists.is_none() {
                        break candidate;
                    }
                    seq += 1;
                };
                let sid = new_prefixed_id("SHF");
                db.execute(
                    "INSERT INTO pos_shifts (
                       id, shift_number, outlet_id, terminal_id, opened_by, status,
                       opening_cash_satang, expected_cash_satang, notes
                     ) VALUES (?1, ?2, ?3, 'POS-TERM-01', 'USR-OWNER-01', 'OPEN', ?4, ?4, 'Initial shift opened via First-Run Setup Wizard')",
                    params![sid, shift_number, outlet_id, opening_cash_satang],
                )
                .map_err(|e| e.to_string())?;
                db.execute(
                    "INSERT INTO cash_drawer_movements (
                       id, shift_id, movement_type, amount_satang, reason, performed_by
                     ) VALUES (?1, ?2, 'OPENING_FLOAT', ?3, 'Opening float', 'USR-OWNER-01')",
                    params![new_prefixed_id("CDM"), sid, opening_cash_satang],
                )
                .map_err(|e| e.to_string())?;
                sid
            };

            let seeded_count: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM item_variants WHERE active = 1",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;

            Ok((shift_id, seeded_count as usize))
        })?;

        Ok(FirstRunOnboardingResult {
            onboarded: true,
            outlet_id,
            terminal_id: "POS-TERM-01".to_string(),
            owner_user_id: "USR-OWNER-01".to_string(),
            shift_id,
            seeded_catalog_count: seeded_count,
        })
    }

    pub fn upsert_paired_cluster_terminal(
        &self,
        terminal_id: &str,
        outlet_id: &str,
        terminal_name: &str,
        role: &str,
        cluster_epoch: u64,
        client_cert_fingerprint: &str,
        ip_address: &str,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO pos_terminals (
                   id, outlet_id, terminal_name, role, cluster_epoch,
                   client_cert_fingerprint, ip_address, last_heartbeat_at,
                   last_replicated_tx_seq, last_acked_kds_seq, active
                 ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0, 0, 1)
                 ON CONFLICT(id) DO UPDATE SET
                   terminal_name = excluded.terminal_name,
                   role = excluded.role,
                   cluster_epoch = excluded.cluster_epoch,
                   client_cert_fingerprint = excluded.client_cert_fingerprint,
                   ip_address = excluded.ip_address,
                   last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
                   active = 1",
                params![
                    terminal_id,
                    outlet_id,
                    terminal_name,
                    role,
                    cluster_epoch as i64,
                    client_cert_fingerprint,
                    ip_address,
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn lookup_paired_cluster_terminal_by_fingerprint(
        &self,
        outlet_id: &str,
        client_cert_fingerprint: &str,
    ) -> Result<Option<(String, String)>, String> {
        let fp = client_cert_fingerprint.trim();
        if fp.is_empty() {
            return Ok(None);
        }
        self.pool.execute_read(|db| {
            db.query_row(
                "SELECT id, role FROM pos_terminals
                 WHERE outlet_id = ?1 AND client_cert_fingerprint = ?2 AND active = 1
                 LIMIT 1",
                params![outlet_id, fp],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())
        })
    }

    pub fn record_follower_replicated_tx_seq(
        &self,
        follower_ids: &[String],
        global_tx_seq: u64,
    ) -> Result<(), String> {
        if follower_ids.is_empty() {
            return Ok(());
        }
        self.pool.execute_write_immediate(|db| {
            let mut stmt = db
                .prepare(
                    "UPDATE pos_terminals
                     SET last_replicated_tx_seq = MAX(last_replicated_tx_seq, ?1),
                         last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                     WHERE id = ?2",
                )
                .map_err(|e| e.to_string())?;
            for f_id in follower_ids {
                stmt.execute(params![global_tx_seq as i64, f_id])
                    .map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    pub fn promote_cluster_leader_terminal(
        &self,
        outlet_id: &str,
        leader_terminal_id: &str,
        new_cluster_epoch: u64,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "UPDATE pos_terminals
                 SET role = 'FOLLOWER_POS'
                 WHERE outlet_id = ?1 AND role = 'LEADER' AND id != ?2",
                params![outlet_id, leader_terminal_id],
            )
            .map_err(|e| e.to_string())?;
            db.execute(
                "UPDATE pos_terminals
                 SET role = 'LEADER',
                     cluster_epoch = ?1,
                     last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
                 WHERE id = ?2",
                params![new_cluster_epoch as i64, leader_terminal_id],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn record_split_brain_quarantine_audit(
        &self,
        terminal_id: &str,
        previous_epoch: u64,
        peer_leader_id: &str,
        peer_epoch: u64,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('SPLIT_BRAIN_EPOCH_QUARANTINE', 'USR-OWNER-01', ?1, 'CLUSTER_EPOCH', ?2, ?3)",
                params![
                    terminal_id,
                    format!("ACTIVE_LEADER:epoch={previous_epoch}"),
                    format!("READ_ONLY_QUARANTINE:peer={peer_leader_id}:epoch={peer_epoch}"),
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }

    pub fn record_split_brain_quarantine_recovery_audit(
        &self,
        actor_user_id: &str,
        terminal_id: &str,
        previous_epoch: u64,
        new_epoch: u64,
    ) -> Result<(), String> {
        self.pool.execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO security_audit_logs (
                   event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
                 ) VALUES ('SPLIT_BRAIN_QUARANTINE_RECOVERED', ?1, ?2, 'CLUSTER_EPOCH', ?3, ?4)",
                params![
                    actor_user_id,
                    terminal_id,
                    format!("READ_ONLY_QUARANTINE:epoch={previous_epoch}"),
                    format!("ACTIVE_LEADER:epoch={new_epoch}"),
                ],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
    }
}
