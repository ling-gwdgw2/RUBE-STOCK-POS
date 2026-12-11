//! External Keystore Manifest, Dual-KEK Envelope Encryption & Protected Config HMAC Service (`keyring.rs`)
//!
//! Solves the SQLCipher Bootstrap Paradox (`ARCHITECTURE.md` Section 4.4.1 & 8.1):
//! 1. Stores wrapped DEK slots in `keystore.manifest.json` outside the encrypted `.db` file
//!    so the system can unwrap the 256-bit DEK via native OS sealing (Win32 DPAPI / Linux Seal)
//!    for unattended morning boot OR Argon2id (owner disaster recovery passphrase) BEFORE opening SQLCipher.
//! 2. Protects critical `store_config` rows (`BUSINESS_PROFILE_MODE`, `TAX_ID`, `CLUSTER_MODE`) with
//!    HMAC-SHA256 using constant-time verification (`subtle::ConstantTimeEq`).

use crate::db::platform_sealer::{KeystoreError, PlatformSecretSealer};
use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use hmac::{Hmac, Mac};
use rube_shared_contracts::{Argon2RecoverySlot, DpapiKeySlot, KeystoreManifest};
use sha2::{Digest, Sha256};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

type HmacSha256 = Hmac<Sha256>;

const RECOVERY_KDF_MEM_KB: u32 = 32_768;
const RECOVERY_KDF_ITERATIONS: u32 = 3;
const RECOVERY_KDF_PARALLELISM: u32 = 2;

pub fn load_external_keystore_manifest(manifest_path: &Path) -> io::Result<KeystoreManifest> {
    let content = fs::read_to_string(manifest_path)?;
    let manifest: KeystoreManifest = serde_json::from_str(&content)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    Ok(manifest)
}

pub fn save_external_keystore_manifest_atomic(
    manifest_path: &Path,
    manifest: &KeystoreManifest,
) -> io::Result<()> {
    if let Some(parent) = manifest_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }
    let part_path = manifest_path.with_extension("json.part");
    let serialized = serde_json::to_string_pretty(manifest)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;

    {
        use std::io::Write;
        let mut file = fs::File::create(&part_path)?;
        file.write_all(serialized.as_bytes())?;
        file.sync_all()?;
    }

    fs::rename(&part_path, manifest_path)?;
    Ok(())
}

/// Atomically mirrors an existing `keystore.manifest.json` into `backup_dir`
/// (`.part` + `sync_all()` + `rename`) so 14-shift USB backups remain recoverable
/// after total hardware loss.
pub fn copy_keystore_manifest_atomic(
    src_manifest_path: &Path,
    backup_dir: &Path,
) -> io::Result<Option<PathBuf>> {
    if !src_manifest_path.exists() {
        return Ok(None);
    }
    fs::create_dir_all(backup_dir)?;
    let bytes = fs::read(src_manifest_path)?;
    // Validate JSON structure before mirroring so we never overwrite a good backup copy with garbage.
    let _manifest: KeystoreManifest = serde_json::from_slice(&bytes)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;

    let dst_path = backup_dir.join("keystore.manifest.json");
    let part_path = backup_dir.join("keystore.manifest.json.part");
    {
        use std::io::Write;
        let mut file = fs::File::create(&part_path)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
    }
    if dst_path.exists() {
        let _ = fs::remove_file(&dst_path);
    }
    fs::rename(&part_path, &dst_path)?;
    Ok(Some(dst_path))
}

/// Computes an HMAC-SHA256 signature over `"RUBE-PROTECTED-CONFIG-V1:{config_key}:{config_value}"`
/// using the store's secret key (`R1-M01` unified domain separator).
pub fn compute_protected_config_hmac_hex(
    secret_key: &[u8],
    config_key: &str,
    config_value: &str,
) -> String {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret_key)
        .expect("HMAC-SHA256 accepts keys of any size");
    mac.update(obfstr::obfstr!("RUBE-PROTECTED-CONFIG-V1").as_bytes());
    mac.update(b":");
    mac.update(config_key.as_bytes());
    mac.update(b":");
    mac.update(config_value.as_bytes());
    hex::encode(mac.finalize().into_bytes())
}

/// Verifies an HMAC-SHA256 signature from `store_config.hmac_signature_hex` in constant time.
pub fn verify_protected_config_hmac(
    secret_key: &[u8],
    config_key: &str,
    config_value: &str,
    expected_hmac_hex: &str,
) -> bool {
    let mut mac = <HmacSha256 as Mac>::new_from_slice(secret_key)
        .expect("HMAC-SHA256 accepts keys of any size");
    mac.update(obfstr::obfstr!("RUBE-PROTECTED-CONFIG-V1").as_bytes());
    mac.update(b":");
    mac.update(config_key.as_bytes());
    mac.update(b":");
    mac.update(config_value.as_bytes());
    let Ok(expected_bytes) = hex::decode(expected_hmac_hex.trim()) else {
        return false;
    };
    mac.verify_slice(&expected_bytes).is_ok()
}

fn validate_raw_hex_dek(raw_hex_key_64: &str) -> Result<Zeroizing<String>, KeystoreError> {
    let trimmed = raw_hex_key_64.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(KeystoreError::InvalidDekFormat);
    }
    Ok(Zeroizing::new(trimmed.to_ascii_uppercase()))
}

fn compute_dek_fingerprint_sha256_hex(normalized_dek_upper: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(normalized_dek_upper.as_bytes());
    hex::encode(hasher.finalize())
}

fn derive_recovery_kek(
    passphrase: &str,
    salt: &[u8],
    mem_kb: u32,
    iterations: u32,
    parallelism: u32,
) -> Result<Zeroizing<[u8; 32]>, KeystoreError> {
    let trimmed = passphrase.trim();
    if trimmed.chars().count() < 12 {
        return Err(KeystoreError::PassphraseTooShort);
    }
    let params = Params::new(mem_kb, iterations, parallelism, Some(32))
        .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut kek = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(trimmed.as_bytes(), salt, &mut *kek)
        .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
    Ok(kek)
}

fn seal_dek_with_argon2_slot(
    normalized_dek_upper: &str,
    owner_recovery_passphrase: &str,
) -> Result<Argon2RecoverySlot, KeystoreError> {
    let mut salt = [0u8; 16];
    getrandom::getrandom(&mut salt).map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;
    let kek = derive_recovery_kek(
        owner_recovery_passphrase,
        &salt,
        RECOVERY_KDF_MEM_KB,
        RECOVERY_KDF_ITERATIONS,
        RECOVERY_KDF_PARALLELISM,
    )?;

    let mut nonce_bytes = [0u8; 12];
    getrandom::getrandom(&mut nonce_bytes)
        .map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;
    let cipher = Aes256Gcm::new_from_slice(&*kek)
        .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
    let aad_str = obfstr::obfstr!("RUBE-KEYSTORE-V4:ARGON2ID").to_string();
    let sealed = cipher
        .encrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: normalized_dek_upper.as_bytes(),
                aad: aad_str.as_bytes(),
            },
        )
        .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;

    if sealed.len() <= 16 {
        return Err(KeystoreError::CryptoFailure(
            "unexpected AES-GCM output length".into(),
        ));
    }
    let (ciphertext, tag) = sealed.split_at(sealed.len() - 16);

    Ok(Argon2RecoverySlot {
        kdf_algorithm: "ARGON2ID".to_string(),
        kdf_salt_hex: hex::encode(salt),
        kdf_memory_kb: RECOVERY_KDF_MEM_KB,
        kdf_iterations: RECOVERY_KDF_ITERATIONS,
        kdf_parallelism: RECOVERY_KDF_PARALLELISM,
        wrapped_dek_argon2_hex: hex::encode(ciphertext),
        iv_hex: hex::encode(nonce_bytes),
        auth_tag_hex: hex::encode(tag),
        created_at: current_epoch_timestamp_label(),
    })
}

fn unseal_dek_from_argon2_slot(
    slot: &Argon2RecoverySlot,
    owner_recovery_passphrase: &str,
) -> Result<Zeroizing<String>, KeystoreError> {
    let salt = hex::decode(slot.kdf_salt_hex.trim()).map_err(|_| KeystoreError::RecoveryUnsealFailed)?;
    let nonce_bytes = hex::decode(slot.iv_hex.trim()).map_err(|_| KeystoreError::RecoveryUnsealFailed)?;
    let ciphertext =
        hex::decode(slot.wrapped_dek_argon2_hex.trim()).map_err(|_| KeystoreError::RecoveryUnsealFailed)?;
    let tag = hex::decode(slot.auth_tag_hex.trim()).map_err(|_| KeystoreError::RecoveryUnsealFailed)?;

    if nonce_bytes.len() != 12 || tag.len() != 16 {
        return Err(KeystoreError::RecoveryUnsealFailed);
    }

    let kek = derive_recovery_kek(
        owner_recovery_passphrase,
        &salt,
        slot.kdf_memory_kb.max(8_192),
        slot.kdf_iterations.max(1),
        slot.kdf_parallelism.max(1),
    )
    .map_err(|_| KeystoreError::RecoveryUnsealFailed)?;

    let mut combined = Vec::with_capacity(ciphertext.len() + tag.len());
    combined.extend_from_slice(&ciphertext);
    combined.extend_from_slice(&tag);

    let cipher = Aes256Gcm::new_from_slice(&*kek)
        .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
    let aad_str = obfstr::obfstr!("RUBE-KEYSTORE-V4:ARGON2ID").to_string();
    let plaintext = cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &combined,
                aad: aad_str.as_bytes(),
            },
        )
        .map_err(|_| KeystoreError::RecoveryUnsealFailed)?;

    let pt_zero = Zeroizing::new(plaintext);
    let dek_str = std::str::from_utf8(&pt_zero).map_err(|_| KeystoreError::InvalidDekFormat)?;
    validate_raw_hex_dek(dek_str)
}

fn seal_dek_with_platform_slot(
    normalized_dek_upper: &str,
    sealer: &dyn PlatformSecretSealer,
) -> Result<DpapiKeySlot, KeystoreError> {
    let sealed_bytes = sealer.seal_bytes(normalized_dek_upper.as_bytes())?;
    Ok(DpapiKeySlot {
        wrapped_dek_dpapi_hex: hex::encode(sealed_bytes),
        iv_hex: sealer.provider_id().to_string(),
        auth_tag_hex: String::new(),
        created_at: current_epoch_timestamp_label(),
    })
}

fn verify_dek_fingerprint_if_present(
    manifest: &KeystoreManifest,
    dek: &str,
) -> Result<(), KeystoreError> {
    if manifest.dek_fingerprint_sha256_hex.trim().is_empty() {
        return Ok(());
    }
    let actual_fp = compute_dek_fingerprint_sha256_hex(dek);
    let expected_bytes = manifest.dek_fingerprint_sha256_hex.trim().as_bytes();
    let actual_bytes = actual_fp.as_bytes();
    if actual_bytes.len() != expected_bytes.len() || !bool::from(actual_bytes.ct_eq(expected_bytes))
    {
        return Err(KeystoreError::DekFingerprintMismatch);
    }
    Ok(())
}

fn current_epoch_timestamp_label() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

/// Manages v4.0 Dual-KEK External Keystore Manifests (`DPAPI / Linux Seal` + `Argon2id Recovery`).
pub struct DualKekKeystoreManager;

impl DualKekKeystoreManager {
    /// Generates a cryptographically random 256-bit (64 uppercase hex) SQLCipher DEK.
    pub fn generate_random_dek_hex_64() -> Result<Zeroizing<String>, KeystoreError> {
        let mut raw = Zeroizing::new([0u8; 32]);
        getrandom::getrandom(&mut *raw)
            .map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;
        Ok(Zeroizing::new(hex::encode_upper(*raw)))
    }

    /// Initializes a brand-new `keystore.manifest.json` with a fresh 256-bit DEK wrapped in both slots.
    pub fn initialize_dual_kek_manifest(
        manifest_path: &Path,
        machine_terminal_id: &str,
        owner_recovery_passphrase: &str,
        sealer: &dyn PlatformSecretSealer,
    ) -> Result<(Zeroizing<String>, KeystoreManifest), KeystoreError> {
        let dek = Self::generate_random_dek_hex_64()?;
        let fingerprint = compute_dek_fingerprint_sha256_hex(&dek);
        let dpapi_slot = seal_dek_with_platform_slot(&dek, sealer)?;
        let argon2_recovery_slot =
            seal_dek_with_argon2_slot(&dek, owner_recovery_passphrase)?;
        let now_label = current_epoch_timestamp_label();

        let manifest = KeystoreManifest {
            schema_version: 1,
            machine_terminal_id: machine_terminal_id.to_string(),
            key_id: format!("KEY-{}", &fingerprint[..12]),
            dek_fingerprint_sha256_hex: fingerprint,
            dpapi_slot,
            argon2_recovery_slot,
            updated_at: now_label,
        };

        save_external_keystore_manifest_atomic(manifest_path, &manifest)?;
        Ok((dek, manifest))
    }

    /// Primary Boot Path (Slot 1): Unattended Morning Boot via native OS platform sealer.
    pub fn unlock_unattended_boot(
        manifest_path: &Path,
        sealer: &dyn PlatformSecretSealer,
    ) -> Result<Zeroizing<String>, KeystoreError> {
        let manifest = load_external_keystore_manifest(manifest_path)?;
        let sealed = hex::decode(manifest.dpapi_slot.wrapped_dek_dpapi_hex.trim())
            .map_err(|e| KeystoreError::PlatformUnsealFailed(e.to_string()))?;
        let unsealed = sealer.unseal_bytes(&sealed)?;
        let dek_str =
            std::str::from_utf8(&unsealed).map_err(|_| KeystoreError::InvalidDekFormat)?;
        let dek = validate_raw_hex_dek(dek_str)?;
        verify_dek_fingerprint_if_present(&manifest, &dek)?;
        Ok(dek)
    }

    /// Re-wraps Slot 2 (`argon2_recovery_slot`) using the EXACT live SQLCipher DEK
    /// (`current_raw_hex_dek_64`) and a new owner recovery passphrase (`>= 12` chars),
    /// then self-verifies that Slot 2 decrypts back to the identical DEK before writing
    /// `keystore.manifest.json` atomically.
    ///
    /// If `manifest_path` does not exist yet, creates both Slot 1 (OS sealer) and Slot 2
    /// wrapping `current_raw_hex_dek_64` (never generating a divergent DEK).
    pub fn rewrap_recovery_passphrase(
        manifest_path: &Path,
        machine_terminal_id: &str,
        current_raw_hex_dek_64: &str,
        new_owner_recovery_passphrase: &str,
        sealer: &dyn PlatformSecretSealer,
    ) -> Result<KeystoreManifest, KeystoreError> {
        let dek = validate_raw_hex_dek(current_raw_hex_dek_64)?;
        let expected_fingerprint = compute_dek_fingerprint_sha256_hex(&dek);
        let new_argon2_slot = seal_dek_with_argon2_slot(&dek, new_owner_recovery_passphrase)?;

        // Cryptographic self-check: verify the newly wrapped Argon2id slot decrypts back
        // to the exact same live DEK before touching the manifest on disk.
        let verified_dek =
            unseal_dek_from_argon2_slot(&new_argon2_slot, new_owner_recovery_passphrase)?;
        if verified_dek.len() != dek.len()
            || !bool::from(verified_dek.as_bytes().ct_eq(dek.as_bytes()))
        {
            return Err(KeystoreError::DekFingerprintMismatch);
        }

        let now_label = current_epoch_timestamp_label();
        let manifest = if manifest_path.exists() {
            let mut existing = load_external_keystore_manifest(manifest_path)?;
            verify_dek_fingerprint_if_present(&existing, &dek)?;
            if existing.dek_fingerprint_sha256_hex.trim().is_empty() {
                existing.dek_fingerprint_sha256_hex = expected_fingerprint.clone();
            }
            if !machine_terminal_id.trim().is_empty() {
                existing.machine_terminal_id = machine_terminal_id.trim().to_string();
            }
            existing.argon2_recovery_slot = new_argon2_slot;
            existing.updated_at = now_label;
            existing
        } else {
            let dpapi_slot = seal_dek_with_platform_slot(&dek, sealer)?;
            KeystoreManifest {
                schema_version: 1,
                machine_terminal_id: machine_terminal_id.trim().to_string(),
                key_id: format!("KEY-{}", &expected_fingerprint[..12]),
                dek_fingerprint_sha256_hex: expected_fingerprint,
                dpapi_slot,
                argon2_recovery_slot: new_argon2_slot,
                updated_at: now_label,
            }
        };

        save_external_keystore_manifest_atomic(manifest_path, &manifest)?;
        Ok(manifest)
    }

    /// Read-only verification that `owner_recovery_passphrase` unlocks Slot 2 (`argon2_recovery_slot`)
    /// and matches `dek_fingerprint_sha256_hex`, without modifying `keystore.manifest.json`.
    pub fn verify_recovery_passphrase(
        manifest_path: &Path,
        owner_recovery_passphrase: &str,
    ) -> Result<Zeroizing<String>, KeystoreError> {
        let manifest = load_external_keystore_manifest(manifest_path)?;
        let dek =
            unseal_dek_from_argon2_slot(&manifest.argon2_recovery_slot, owner_recovery_passphrase)?;
        verify_dek_fingerprint_if_present(&manifest, &dek)?;
        Ok(dek)
    }

    /// Disaster Recovery Path (Slot 2): Unlocks DEK with Owner Recovery Passphrase and
    /// automatically re-seals Slot 1 (`dpapi_slot`) to the replacement hardware / OS profile.
    pub fn unlock_with_recovery_passphrase_and_reseal(
        manifest_path: &Path,
        owner_recovery_passphrase: &str,
        new_sealer: &dyn PlatformSecretSealer,
    ) -> Result<Zeroizing<String>, KeystoreError> {
        let mut manifest = load_external_keystore_manifest(manifest_path)?;
        let dek =
            unseal_dek_from_argon2_slot(&manifest.argon2_recovery_slot, owner_recovery_passphrase)?;
        verify_dek_fingerprint_if_present(&manifest, &dek)?;

        manifest.dpapi_slot = seal_dek_with_platform_slot(&dek, new_sealer)?;
        manifest.updated_at = current_epoch_timestamp_label();
        save_external_keystore_manifest_atomic(manifest_path, &manifest)?;

        Ok(dek)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::platform_sealer::{MockPlatformSecretSealer, OsPlatformSecretSealer};

    #[test]
    fn test_protected_config_hmac_detects_tampering() {
        let key = b"98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";
        let sig = compute_protected_config_hmac_hex(key, "BUSINESS_PROFILE_MODE", "HYBRID");
        assert!(verify_protected_config_hmac(
            key,
            "BUSINESS_PROFILE_MODE",
            "HYBRID",
            &sig
        ));
        assert!(!verify_protected_config_hmac(
            key,
            "BUSINESS_PROFILE_MODE",
            "RETAIL",
            &sig
        ));
    }

    #[test]
    fn test_keystore_manifest_atomic_roundtrip() {
        let temp_dir = std::env::temp_dir().join("rube_pos_keyring_test");
        let _ = fs::create_dir_all(&temp_dir);
        let manifest_path = temp_dir.join("keystore.manifest.json");

        let manifest = KeystoreManifest {
            schema_version: 1,
            machine_terminal_id: "POS-TERM-01".to_string(),
            key_id: "KEY-LEGACY".to_string(),
            dek_fingerprint_sha256_hex: String::new(),
            dpapi_slot: DpapiKeySlot {
                wrapped_dek_dpapi_hex: "d3JhcHBlZF9kZWs=".to_string(),
                iv_hex: "00112233445566778899aabb".to_string(),
                auth_tag_hex: "00112233445566778899aabbccddeeff".to_string(),
                created_at: "2026-11-05T12:00:00Z".to_string(),
            },
            argon2_recovery_slot: Argon2RecoverySlot {
                kdf_algorithm: "ARGON2ID".to_string(),
                kdf_salt_hex: "deadbeefcafebabe0011223344556677".to_string(),
                kdf_memory_kb: 32768,
                kdf_iterations: 3,
                kdf_parallelism: 2,
                wrapped_dek_argon2_hex: "aabbccdd".to_string(),
                iv_hex: "00112233445566778899aabb".to_string(),
                auth_tag_hex: "00112233445566778899aabbccddeeff".to_string(),
                created_at: "2026-11-05T12:00:00Z".to_string(),
            },
            updated_at: "2026-11-05T12:00:00Z".to_string(),
        };

        save_external_keystore_manifest_atomic(&manifest_path, &manifest).unwrap();
        let loaded = load_external_keystore_manifest(&manifest_path).unwrap();
        assert_eq!(loaded.schema_version, 1);
        assert_eq!(loaded.machine_terminal_id, "POS-TERM-01");
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_dual_kek_unattended_boot_and_hardware_swap_recovery() {
        let temp_dir = std::env::temp_dir().join(format!(
            "rube_dual_kek_{}",
            uuid::Uuid::new_v4()
        ));
        let manifest_path = temp_dir.join("keystore.manifest.json");
        let old_board_sealer = MockPlatformSecretSealer::new("MOTHERBOARD-SERIAL-OLD-001");
        let new_board_sealer = MockPlatformSecretSealer::new("MOTHERBOARD-SERIAL-NEW-002");
        let recovery_phrase = "RubeOwner-24Word-Disaster-Kit-2026";

        let (initial_dek, _manifest) = DualKekKeystoreManager::initialize_dual_kek_manifest(
            &manifest_path,
            "POS-TERM-01",
            recovery_phrase,
            &old_board_sealer,
        )
        .expect("Dual-KEK init must succeed");
        assert_eq!(initial_dek.len(), 64);

        // Slot 1 unattended morning boot succeeds on original hardware
        let boot_dek = DualKekKeystoreManager::unlock_unattended_boot(&manifest_path, &old_board_sealer)
            .expect("Unattended boot on same hardware must succeed");
        assert_eq!(*boot_dek, *initial_dek);

        // Simulate motherboard swap -> Slot 1 must fail on new hardware
        let failed =
            DualKekKeystoreManager::unlock_unattended_boot(&manifest_path, &new_board_sealer);
        assert!(matches!(failed, Err(KeystoreError::PlatformUnsealFailed(_))));

        // Wrong recovery passphrase must be rejected
        let wrong_recovery = DualKekKeystoreManager::unlock_with_recovery_passphrase_and_reseal(
            &manifest_path,
            "Wrong-Passphrase-Attempt",
            &new_board_sealer,
        );
        assert!(matches!(
            wrong_recovery,
            Err(KeystoreError::RecoveryUnsealFailed)
        ));

        // Valid Owner Recovery Passphrase unlocks DEK & auto-reseals Slot 1 for new motherboard
        let recovered_dek = DualKekKeystoreManager::unlock_with_recovery_passphrase_and_reseal(
            &manifest_path,
            recovery_phrase,
            &new_board_sealer,
        )
        .expect("Disaster recovery unlock & reseal must succeed");
        assert_eq!(*recovered_dek, *initial_dek);

        // Next morning unattended boot on new motherboard works via re-sealed Slot 1!
        let next_boot_dek =
            DualKekKeystoreManager::unlock_unattended_boot(&manifest_path, &new_board_sealer)
                .expect("Unattended boot on new hardware after reseal must succeed");
        assert_eq!(*next_boot_dek, *initial_dek);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_dual_kek_real_os_sealer_end_to_end() {
        let temp_dir = std::env::temp_dir().join(format!(
            "rube_dual_kek_os_{}",
            uuid::Uuid::new_v4()
        ));
        let manifest_path = temp_dir.join("keystore.manifest.json");
        let os_sealer = OsPlatformSecretSealer::new(&temp_dir);
        let recovery_phrase = "StoreOwner-Recovery-Passphrase-99";

        let (dek, manifest) = DualKekKeystoreManager::initialize_dual_kek_manifest(
            &manifest_path,
            "POS-TERM-REAL-OS",
            recovery_phrase,
            &os_sealer,
        )
        .unwrap();
        assert!(!manifest.dek_fingerprint_sha256_hex.is_empty());

        let unlocked =
            DualKekKeystoreManager::unlock_unattended_boot(&manifest_path, &os_sealer).unwrap();
        assert_eq!(*unlocked, *dek);

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_c1_rewrap_recovery_passphrase_and_atomic_backup_mirror() {
        let temp_dir = std::env::temp_dir().join(format!(
            "rube_c1_rewrap_{}",
            uuid::Uuid::new_v4()
        ));
        let manifest_path = temp_dir.join("keystore.manifest.json");
        let backup_dir = temp_dir.join("usb_backup");
        let old_board = MockPlatformSecretSealer::new("BOARD-A");
        let new_board = MockPlatformSecretSealer::new("BOARD-B");

        let (initial_dek, _) = DualKekKeystoreManager::initialize_dual_kek_manifest(
            &manifest_path,
            "POS-TERM-01",
            "Initial-Auto-Boot-Passphrase-01",
            &old_board,
        )
        .unwrap();

        // Short (< 12 chars) passphrase MUST be rejected without mutating manifest.
        let short_err = DualKekKeystoreManager::rewrap_recovery_passphrase(
            &manifest_path,
            "POS-TERM-01",
            initial_dek.as_str(),
            "short123",
            &old_board,
        );
        assert!(matches!(short_err, Err(KeystoreError::PassphraseTooShort)));

        // Mismatched DEK MUST be rejected (prevents DEK split-brain).
        let wrong_dek = "1".repeat(64);
        let split_err = DualKekKeystoreManager::rewrap_recovery_passphrase(
            &manifest_path,
            "POS-TERM-01",
            &wrong_dek,
            "Owner-New-Recovery-Passphrase-2026",
            &old_board,
        );
        assert!(matches!(split_err, Err(KeystoreError::DekFingerprintMismatch)));

        // Re-wrap Slot 2 with owner's chosen passphrase using live DEK
        let updated = DualKekKeystoreManager::rewrap_recovery_passphrase(
            &manifest_path,
            "POS-TERM-01",
            initial_dek.as_str(),
            "Owner-New-Recovery-Passphrase-2026",
            &old_board,
        )
        .expect("rewrap_recovery_passphrase must succeed");
        assert!(!updated.dek_fingerprint_sha256_hex.is_empty());

        // Old passphrase no longer works; new passphrase unlocks exact same DEK
        assert!(matches!(
            DualKekKeystoreManager::verify_recovery_passphrase(
                &manifest_path,
                "Initial-Auto-Boot-Passphrase-01"
            ),
            Err(KeystoreError::RecoveryUnsealFailed)
        ));
        let verified_dek = DualKekKeystoreManager::verify_recovery_passphrase(
            &manifest_path,
            "Owner-New-Recovery-Passphrase-2026",
        )
        .unwrap();
        assert_eq!(*verified_dek, *initial_dek);

        // Atomic mirror into USB backup folder & recover on replacement hardware from backup copy
        let mirrored = copy_keystore_manifest_atomic(&manifest_path, &backup_dir)
            .unwrap()
            .expect("manifest must be mirrored");
        assert!(mirrored.exists());
        // Second mirror atomically overwrites existing copy
        let mirrored_again = copy_keystore_manifest_atomic(&manifest_path, &backup_dir)
            .unwrap()
            .expect("second atomic mirror must succeed");
        assert_eq!(mirrored_again, mirrored);

        let recovered_from_usb = DualKekKeystoreManager::unlock_with_recovery_passphrase_and_reseal(
            &mirrored,
            "Owner-New-Recovery-Passphrase-2026",
            &new_board,
        )
        .expect("USB mirrored manifest must recover on new hardware");
        assert_eq!(*recovered_from_usb, *initial_dek);

        let _ = fs::remove_dir_all(&temp_dir);
    }
}
