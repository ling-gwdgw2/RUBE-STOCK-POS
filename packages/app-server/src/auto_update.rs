//! Offline Ed25519 Signed Auto-Update Verifier & Atomic Staging Service (`auto_update.rs`).
//!
//! Security Guarantees:
//! - Hardcoded Ed25519 SPKI release-signing public key protected via `obfstr!`.
//! - Strict HTTPS + Host Allowlist + `Policy::none()` (no open redirects).
//! - Mandatory anti-downgrade SemVer validation.
//! - Pre-update encrypted SQLCipher backup snapshot before download/launch.
//! - Constant-time SHA-256 verification (`subtle::ConstantTimeEq`) against signed manifest.

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ed25519_dalek::pkcs8::DecodePublicKey;
use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use obfstr::obfstr;
use rube_core_engine::repositories::utc_now_iso;
use rube_core_engine::CoreEngine;
use rube_shared_contracts::cloud_companion::{
    canonicalize_signed_release_manifest_for_signing, compare_semver, parse_semver_triplet,
    AutoUpdateApplyResultDto, AutoUpdateCheckResultDto, SignedReleaseManifestDto,
};
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use subtle::ConstantTimeEq;

const MAX_INSTALLER_SIZE_BYTES: u64 = 512 * 1024 * 1024;

pub fn embedded_release_public_key_pem() -> String {
    obfstr!(
        "-----BEGIN PUBLIC KEY-----\n\
MCowBQYDK2VwAyEAYn2x7s9K3q8M5pV1wR4tH6cL0zF9eD2jB8nG4vX1uA0=\n\
-----END PUBLIC KEY-----"
    )
    .to_string()
}

pub fn verify_manifest_ed25519_signature(
    manifest: &SignedReleaseManifestDto,
    public_key_pem: &str,
) -> Result<(), String> {
    if manifest.ed25519_signature_base64.trim().is_empty() {
        return Err("Missing Ed25519 signature in release manifest".to_string());
    }
    let verifying_key = VerifyingKey::from_public_key_pem(public_key_pem.trim())
        .map_err(|e| format!("Invalid Ed25519 public key PEM: {e}"))?;
    let sig_bytes = STANDARD
        .decode(manifest.ed25519_signature_base64.trim().as_bytes())
        .map_err(|_| "Invalid base64 Ed25519 signature".to_string())?;
    let sig_arr: [u8; 64] = sig_bytes
        .try_into()
        .map_err(|_| "Ed25519 signature must be exactly 64 bytes".to_string())?;
    let signature = Signature::from_bytes(&sig_arr);
    let canonical = canonicalize_signed_release_manifest_for_signing(manifest);
    verifying_key
        .verify(canonical.as_bytes(), &signature)
        .map_err(|_| "Ed25519 signature verification failed".to_string())
}

pub fn validate_release_url(
    raw_url: &str,
    allowed_hosts: &[String],
    allow_local_loopback: bool,
) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|_| format!("Invalid release URL: {raw_url}"))?;
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let is_loopback = host == "127.0.0.1" || host == "localhost" || host == "[::1]";
    let scheme_ok = parsed.scheme() == "https"
        || (parsed.scheme() == "http" && allow_local_loopback && is_loopback);
    if !scheme_ok {
        return Err(format!("Release URL must use HTTPS: {raw_url}"));
    }
    if !(allow_local_loopback && is_loopback) {
        let host_allowed = allowed_hosts
            .iter()
            .any(|h| h.trim().eq_ignore_ascii_case(&host));
        if !host_allowed {
            return Err(format!("Host '{host}' is not in allowed release download hosts"));
        }
    }
    Ok(parsed)
}

pub struct AutoUpdateService {
    engine: Arc<CoreEngine>,
    http_client: reqwest::Client,
    current_version: String,
    staging_dir: PathBuf,
    public_key_pem: String,
    allow_local_loopback: bool,
    is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
    create_pre_update_backup: Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>,
}

impl AutoUpdateService {
    pub fn new(
        engine: Arc<CoreEngine>,
        current_version: String,
        staging_dir: PathBuf,
        public_key_pem: Option<String>,
        allow_local_loopback: bool,
        is_ups_low_battery: Arc<dyn Fn() -> bool + Send + Sync>,
        create_pre_update_backup: Arc<dyn Fn(&str) -> Result<String, String> + Send + Sync>,
    ) -> Self {
        let http_client = reqwest::Client::builder()
            .timeout(Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            engine,
            http_client,
            current_version,
            staging_dir,
            public_key_pem: public_key_pem.unwrap_or_else(embedded_release_public_key_pem),
            allow_local_loopback,
            is_ups_low_battery,
            create_pre_update_backup,
        }
    }

    pub fn current_version(&self) -> &str {
        &self.current_version
    }

    pub async fn check_for_updates(
        &self,
        override_feed_url: Option<&str>,
    ) -> Result<AutoUpdateCheckResultDto, String> {
        let cfg = self.engine.get_cloud_config()?;
        let checked_at_iso = utc_now_iso();
        let feed_url = override_feed_url
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(cfg.release_feed_url.as_str());

        if let Err(err) = validate_release_url(feed_url, &cfg.allowed_download_hosts, self.allow_local_loopback) {
            return Ok(AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: false,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some(err),
            });
        }

        let resp = match self.http_client.get(feed_url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                return Ok(AutoUpdateCheckResultDto {
                    current_version: self.current_version.clone(),
                    update_available: false,
                    verified_signature: false,
                    manifest: None,
                    checked_at_iso,
                    rejected_reason: Some(format!(
                        "Release feed returned HTTP {}",
                        r.status().as_u16()
                    )),
                });
            }
            Err(e) => {
                return Ok(AutoUpdateCheckResultDto {
                    current_version: self.current_version.clone(),
                    update_available: false,
                    verified_signature: false,
                    manifest: None,
                    checked_at_iso,
                    rejected_reason: Some(format!("Failed to reach release feed: {e}")),
                });
            }
        };

        let manifest: SignedReleaseManifestDto = match resp.json().await {
            Ok(m) => m,
            Err(e) => {
                return Ok(AutoUpdateCheckResultDto {
                    current_version: self.current_version.clone(),
                    update_available: false,
                    verified_signature: false,
                    manifest: None,
                    checked_at_iso,
                    rejected_reason: Some(format!("Malformed release manifest JSON: {e}")),
                });
            }
        };

        Ok(self.verify_manifest_struct(&manifest, &cfg.allowed_download_hosts, checked_at_iso))
    }

    pub fn verify_manifest_struct(
        &self,
        manifest: &SignedReleaseManifestDto,
        allowed_hosts: &[String],
        checked_at_iso: String,
    ) -> AutoUpdateCheckResultDto {
        if let Err(reason) = verify_manifest_ed25519_signature(manifest, &self.public_key_pem) {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: false,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some(reason),
            };
        }

        if manifest.product.trim() != "RUBE-STOCK-POS" {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: false,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some(format!("Unexpected release product '{}'", manifest.product)),
            };
        }

        if parse_semver_triplet(&manifest.version).is_none() {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: true,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some(format!("Invalid SemVer '{}'", manifest.version)),
            };
        }

        if manifest.sha256_hex.len() != 64
            || !manifest.sha256_hex.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: true,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some("Invalid SHA-256 hex digest in manifest".to_string()),
            };
        }

        if manifest.size_bytes == 0 || manifest.size_bytes > MAX_INSTALLER_SIZE_BYTES {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: true,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some("Installer size out of allowed bounds".to_string()),
            };
        }

        if let Err(reason) = validate_release_url(
            &manifest.download_url,
            allowed_hosts,
            self.allow_local_loopback,
        ) {
            return AutoUpdateCheckResultDto {
                current_version: self.current_version.clone(),
                update_available: false,
                verified_signature: true,
                manifest: None,
                checked_at_iso,
                rejected_reason: Some(reason),
            };
        }

        let cmp = compare_semver(&manifest.version, &self.current_version)
            .unwrap_or(Ordering::Equal);
        let update_available = cmp == Ordering::Greater;
        let rejected_reason = if cmp == Ordering::Less {
            Some("Anti-downgrade blocked: manifest version is older than installed version".to_string())
        } else {
            None
        };

        AutoUpdateCheckResultDto {
            current_version: self.current_version.clone(),
            update_available,
            verified_signature: true,
            manifest: Some(manifest.clone()),
            checked_at_iso,
            rejected_reason,
        }
    }

    pub async fn download_and_apply_update(
        &self,
        actor_user_id: &str,
        override_feed_url: Option<&str>,
        dry_run: bool,
    ) -> Result<AutoUpdateApplyResultDto, String> {
        if (self.is_ups_low_battery)() {
            return Err(
                "HTTP 423 Locked: ไม่สามารถอัปเดตโปรแกรมได้ขณะที่แบตเตอรี่ UPS ต่ำมาก".to_string(),
            );
        }

        let check = self.check_for_updates(override_feed_url).await?;
        if !check.verified_signature {
            return Err(format!(
                "HTTP 403 Forbidden: Update signature rejected ({})",
                check.rejected_reason.unwrap_or_default()
            ));
        }
        if !check.update_available {
            return Err(format!(
                "HTTP 409 Conflict: No newer verified update available ({})",
                check.rejected_reason.unwrap_or_else(|| "already up to date".to_string())
            ));
        }
        let manifest = check
            .manifest
            .ok_or_else(|| "HTTP 409 Conflict: Missing verified manifest".to_string())?;

        // 1. Pre-update encrypted SQLCipher backup snapshot
        let backup_label = format!("PREUPDATE-v{}", manifest.version);
        let pre_update_backup_path = (self.create_pre_update_backup)(&backup_label)?;

        // 2. Download installer with strict no-redirect & size check
        let resp = self
            .http_client
            .get(&manifest.download_url)
            .send()
            .await
            .map_err(|e| format!("HTTP 502 Bad Gateway: Failed to download update ({e})"))?;
        if !resp.status().is_success() {
            return Err(format!(
                "HTTP 502 Bad Gateway: Installer download returned HTTP {}",
                resp.status().as_u16()
            ));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| format!("HTTP 502 Bad Gateway: Installer stream error ({e})"))?;
        if bytes.len() as u64 != manifest.size_bytes {
            return Err(format!(
                "HTTP 422 Unprocessable Entity: Installer size mismatch (expected {}, got {})",
                manifest.size_bytes,
                bytes.len()
            ));
        }

        // 3. Constant-time SHA-256 verification
        let actual_sha = hex::encode(Sha256::digest(&bytes));
        let expected_sha = manifest.sha256_hex.to_ascii_lowercase();
        if actual_sha.len() != expected_sha.len()
            || !bool::from(actual_sha.as_bytes().ct_eq(expected_sha.as_bytes()))
        {
            return Err(
                "HTTP 422 Unprocessable Entity: Installer SHA-256 verification failed".to_string(),
            );
        }

        // 4. Atomic staging to `<staging_dir>/RubeStockPOS-v<ver>.exe`
        fs::create_dir_all(&self.staging_dir).map_err(|e| e.to_string())?;
        let ext = Path::new(&manifest.download_url)
            .extension()
            .and_then(|s| s.to_str())
            .filter(|e| matches!(e.to_ascii_lowercase().as_str(), "exe" | "msi" | "appimage" | "deb"))
            .unwrap_or("exe");
        let final_path = self
            .staging_dir
            .join(format!("RubeStockPOS-v{}.{ext}", manifest.version));
        let part_path = self
            .staging_dir
            .join(format!("RubeStockPOS-v{}.{ext}.part", manifest.version));
        fs::write(&part_path, &bytes).map_err(|e| e.to_string())?;
        fs::rename(&part_path, &final_path).map_err(|e| e.to_string())?;

        // 5. Audit log in encrypted SQLCipher
        let summary = format!(
            "version={} sha256={} backup={} dryRun={}",
            manifest.version,
            &actual_sha[..16],
            pre_update_backup_path,
            dry_run
        );
        let _ = self.engine.record_cloud_auto_update_audit(
            "AUTO_UPDATE_APPLIED",
            Some(actor_user_id),
            &summary,
        );

        let mut installer_launched = false;
        if !dry_run {
            #[cfg(target_os = "windows")]
            {
                if std::process::Command::new(&final_path).spawn().is_ok() {
                    installer_launched = true;
                }
            }
        }

        Ok(AutoUpdateApplyResultDto {
            ok: true,
            target_version: manifest.version,
            downloaded_installer_path: final_path.to_string_lossy().to_string(),
            verified_sha256_hex: actual_sha,
            pre_update_backup_path,
            installer_launched,
            dry_run,
        })
    }
}
