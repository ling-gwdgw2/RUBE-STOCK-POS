//! Cross-Platform Hardware/OS Secret Sealer (`platform_sealer.rs`)
//!
//! Provides native OS-bound sealing for Slot 1 of `keystore.manifest.json` so unattended
//! morning boot works offline without prompting for a password:
//! - Windows: Win32 `CryptProtectData` / `CryptUnprotectData` (`crypt32.dll`) FFI
//! - Linux: `/etc/machine-id` + `0o600` per-host `machine.seal` secret with AES-256-GCM

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
#[cfg(unix)]
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use thiserror::Error;
use zeroize::{Zeroize, Zeroizing};

#[derive(Debug, Error)]
pub enum KeystoreError {
    #[error("keystore I/O error: {0}")]
    Io(#[from] std::io::Error),
    #[error("keystore serialization error: {0}")]
    Serde(#[from] serde_json::Error),
    #[error("invalid DEK format: expected 64 hexadecimal characters")]
    InvalidDekFormat,
    #[error("owner recovery passphrase must be at least 12 characters")]
    PassphraseTooShort,
    #[error("unattended OS unseal failed (hardware changed or OS profile reset): {0}")]
    PlatformUnsealFailed(String),
    #[error("owner recovery passphrase unseal failed: invalid passphrase or corrupted slot")]
    RecoveryUnsealFailed,
    #[error("DEK fingerprint mismatch after unseal")]
    DekFingerprintMismatch,
    #[error("OS random generator error: {0}")]
    RandomFailure(String),
    #[error("cryptographic seal/kdf failure: {0}")]
    CryptoFailure(String),
}

pub trait PlatformSecretSealer: Send + Sync {
    fn provider_id(&self) -> &'static str;
    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError>;
    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError>;
}

/// Native OS sealer using Win32 DPAPI on Windows and machine-id + 0600 seal key on Linux.
#[derive(Debug, Clone)]
pub struct OsPlatformSecretSealer {
    seal_dir: PathBuf,
}

impl OsPlatformSecretSealer {
    pub fn new(seal_dir: impl Into<PathBuf>) -> Self {
        Self {
            seal_dir: seal_dir.into(),
        }
    }

    pub fn seal_dir(&self) -> &Path {
        &self.seal_dir
    }
}

#[cfg(target_os = "windows")]
mod win32_dpapi {
    use super::*;
    use core::ffi::c_void;
    use std::ptr;

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x01;

    #[repr(C)]
    struct DataBlob {
        cb_data: u32,
        pb_data: *mut u8,
    }

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            p_data_in: *const DataBlob,
            sz_data_descr: *const u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;

        fn CryptUnprotectData(
            p_data_in: *const DataBlob,
            ppsz_data_descr: *mut *mut u16,
            p_optional_entropy: *const DataBlob,
            pv_reserved: *mut c_void,
            p_prompt_struct: *mut c_void,
            dw_flags: u32,
            p_data_out: *mut DataBlob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(h_mem: *mut c_void) -> *mut c_void;
        fn GetLastError() -> u32;
    }

    fn dpapi_entropy_bytes() -> Zeroizing<Vec<u8>> {
        Zeroizing::new(obfstr::obfstr!("RUBE-POS-DPAPI-ENTROPY-V4.0").as_bytes().to_vec())
    }

    pub fn dpapi_protect(plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let mut pt_buf = Zeroizing::new(plaintext.to_vec());
        let entropy = dpapi_entropy_bytes();
        let mut in_blob = DataBlob {
            cb_data: u32::try_from(pt_buf.len())
                .map_err(|_| KeystoreError::CryptoFailure("plaintext exceeds u32".into()))?,
            pb_data: pt_buf.as_mut_ptr(),
        };
        let mut entropy_blob = DataBlob {
            cb_data: u32::try_from(entropy.len())
                .map_err(|_| KeystoreError::CryptoFailure("entropy exceeds u32".into()))?,
            pb_data: entropy.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        // SAFETY: All pointers reference valid stack/heap slices for the synchronous FFI call.
        let ok = unsafe {
            CryptProtectData(
                &in_blob,
                ptr::null(),
                &mut entropy_blob,
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        // Touch in_blob after call so compiler keeps lifetime across FFI.
        let _ = &mut in_blob;

        if ok == 0 || out_blob.pb_data.is_null() {
            // SAFETY: Win32 thread-local last error getter has no preconditions.
            let err = unsafe { GetLastError() };
            return Err(KeystoreError::CryptoFailure(format!(
                "CryptProtectData failed (Win32 error {err})"
            )));
        }

        // SAFETY: Win32 allocated out_blob.pb_data with LocalAlloc for cb_data bytes.
        let sealed = unsafe {
            let slice = std::slice::from_raw_parts(out_blob.pb_data, out_blob.cb_data as usize);
            let out = slice.to_vec();
            let _ = LocalFree(out_blob.pb_data.cast());
            out
        };
        Ok(sealed)
    }

    pub fn dpapi_unprotect(sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        let mut ct_buf = sealed.to_vec();
        let entropy = dpapi_entropy_bytes();
        let in_blob = DataBlob {
            cb_data: u32::try_from(ct_buf.len())
                .map_err(|_| KeystoreError::PlatformUnsealFailed("ciphertext exceeds u32".into()))?,
            pb_data: ct_buf.as_mut_ptr(),
        };
        let entropy_blob = DataBlob {
            cb_data: u32::try_from(entropy.len())
                .map_err(|_| KeystoreError::PlatformUnsealFailed("entropy exceeds u32".into()))?,
            pb_data: entropy.as_ptr() as *mut u8,
        };
        let mut out_blob = DataBlob {
            cb_data: 0,
            pb_data: ptr::null_mut(),
        };

        // SAFETY: All pointers reference valid stack/heap slices for the synchronous FFI call.
        let ok = unsafe {
            CryptUnprotectData(
                &in_blob,
                ptr::null_mut(),
                &entropy_blob,
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out_blob,
            )
        };
        if ok == 0 || out_blob.pb_data.is_null() {
            // SAFETY: Win32 thread-local last error getter has no preconditions.
            let err = unsafe { GetLastError() };
            return Err(KeystoreError::PlatformUnsealFailed(format!(
                "CryptUnprotectData failed (Win32 error {err})"
            )));
        }

        // SAFETY: Win32 allocated out_blob.pb_data with LocalAlloc for cb_data bytes; zeroize before LocalFree.
        let plaintext = unsafe {
            let slice =
                std::slice::from_raw_parts_mut(out_blob.pb_data, out_blob.cb_data as usize);
            let out = Zeroizing::new(slice.to_vec());
            slice.zeroize();
            let _ = LocalFree(out_blob.pb_data.cast());
            out
        };
        Ok(plaintext)
    }
}

#[cfg(unix)]
mod unix_seal {
    use super::*;
    use std::fs::{self, OpenOptions};
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};

    type HmacSha256 = Hmac<Sha256>;

    fn load_or_create_machine_seal_secret(seal_dir: &Path) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        fs::create_dir_all(seal_dir)?;
        let _ = fs::set_permissions(seal_dir, fs::Permissions::from_mode(0o700));
        let secret_path = seal_dir.join("machine.seal");
        if secret_path.exists() {
            let bytes = fs::read(&secret_path)?;
            if bytes.len() == 32 {
                return Ok(Zeroizing::new(bytes));
            }
            // R1-H02: NEVER silently overwrite an existing corrupted/truncated machine.seal file,
            // because replacing it permanently destroys access to all previously sealed blobs.
            return Err(KeystoreError::PlatformUnsealFailed(format!(
                "Corrupted machine.seal at {} (expected 32 bytes, found {} bytes); refusing to overwrite",
                secret_path.display(),
                bytes.len()
            )));
        }
        let mut secret = Zeroizing::new(vec![0u8; 32]);
        getrandom::getrandom(&mut secret)
            .map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;

        let part_path = seal_dir.join("machine.seal.part");
        {
            let mut file = OpenOptions::new()
                .create(true)
                .truncate(true)
                .write(true)
                .mode(0o600)
                .open(&part_path)?;
            file.write_all(&secret)?;
            file.sync_all()?;
        }
        fs::rename(&part_path, &secret_path)?;
        Ok(secret)
    }

    fn derive_unix_machine_kek(seal_dir: &Path) -> Result<Zeroizing<[u8; 32]>, KeystoreError> {
        let machine_id = fs::read_to_string("/etc/machine-id")
            .or_else(|_| fs::read_to_string("/var/lib/dbus/machine-id"))
            .or_else(|_| fs::read_to_string("/etc/hostid"))
            .or_else(|_| std::env::var("HOSTNAME"))
            .map(|s| s.trim().to_string())
            .ok()
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                KeystoreError::PlatformUnsealFailed(
                    "Unable to determine host machine identity (/etc/machine-id, /var/lib/dbus/machine-id, /etc/hostid, HOSTNAME all unavailable)".to_string(),
                )
            })?;
        let seal_secret = load_or_create_machine_seal_secret(seal_dir)?;
        let mut mac = <HmacSha256 as Mac>::new_from_slice(&seal_secret)
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        mac.update(obfstr::obfstr!("RUBE-LINUX-SEAL-V4:").as_bytes());
        mac.update(machine_id.as_bytes());
        let digest = mac.finalize().into_bytes();
        let mut kek = Zeroizing::new([0u8; 32]);
        kek.copy_from_slice(&digest);
        Ok(kek)
    }

    pub fn unix_protect(seal_dir: &Path, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let kek = derive_unix_machine_kek(seal_dir)?;
        let mut nonce_bytes = [0u8; 12];
        getrandom::getrandom(&mut nonce_bytes)
            .map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;
        let cipher = Aes256Gcm::new_from_slice(&*kek)
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: plaintext,
                    aad: obfstr::obfstr!("RUBE-KEYSTORE-V4:LINUX-SEAL").as_bytes(),
                },
            )
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let mut out = Vec::with_capacity(12 + ct.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    pub fn unix_unprotect(
        seal_dir: &Path,
        sealed: &[u8],
    ) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        if sealed.len() <= 12 {
            return Err(KeystoreError::PlatformUnsealFailed(
                "unix sealed payload truncated".into(),
            ));
        }
        let kek = derive_unix_machine_kek(seal_dir)?;
        let (nonce_bytes, ct) = sealed.split_at(12);
        let cipher = Aes256Gcm::new_from_slice(&*kek)
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let pt = cipher
            .decrypt(
                Nonce::from_slice(nonce_bytes),
                Payload {
                    msg: ct,
                    aad: obfstr::obfstr!("RUBE-KEYSTORE-V4:LINUX-SEAL").as_bytes(),
                },
            )
            .map_err(|_| {
                KeystoreError::PlatformUnsealFailed("machine-id or machine.seal mismatch".into())
            })?;
        Ok(Zeroizing::new(pt))
    }
}

impl PlatformSecretSealer for OsPlatformSecretSealer {
    fn provider_id(&self) -> &'static str {
        #[cfg(target_os = "windows")]
        {
            "DPAPI-WIN32-AES256-GCM"
        }
        #[cfg(unix)]
        {
            "LINUX-MACHINE-SEAL-AES256-GCM"
        }
        #[cfg(not(any(target_os = "windows", unix)))]
        {
            "UNSUPPORTED-OS-SEALER"
        }
    }

    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        #[cfg(target_os = "windows")]
        {
            let _ = &self.seal_dir;
            win32_dpapi::dpapi_protect(plaintext)
        }
        #[cfg(unix)]
        {
            unix_seal::unix_protect(&self.seal_dir, plaintext)
        }
        #[cfg(not(any(target_os = "windows", unix)))]
        {
            let _ = plaintext;
            Err(KeystoreError::CryptoFailure(
                "No native OS secret sealer available on this target platform".into(),
            ))
        }
    }

    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        #[cfg(target_os = "windows")]
        {
            let _ = &self.seal_dir;
            win32_dpapi::dpapi_unprotect(sealed)
        }
        #[cfg(unix)]
        {
            unix_seal::unix_unprotect(&self.seal_dir, sealed)
        }
        #[cfg(not(any(target_os = "windows", unix)))]
        {
            let _ = sealed;
            Err(KeystoreError::PlatformUnsealFailed(
                "No native OS secret sealer available on this target platform".into(),
            ))
        }
    }
}

/// Deterministic software sealer for tests simulating hardware replacement / OS reset.
#[derive(Debug, Clone)]
pub struct MockPlatformSecretSealer {
    kek: Zeroizing<[u8; 32]>,
}

impl MockPlatformSecretSealer {
    pub fn new(machine_secret: &str) -> Self {
        let mut hasher = Sha256::new();
        hasher.update(b"RUBE-MOCK-DPAPI-KEK-V4:");
        hasher.update(machine_secret.as_bytes());
        let digest = hasher.finalize();
        let mut kek = Zeroizing::new([0u8; 32]);
        kek.copy_from_slice(&digest);
        Self { kek }
    }
}

impl PlatformSecretSealer for MockPlatformSecretSealer {
    fn provider_id(&self) -> &'static str {
        "MOCK-DPAPI-AES256-GCM"
    }

    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let mut nonce_bytes = [0u8; 12];
        getrandom::getrandom(&mut nonce_bytes)
            .map_err(|e| KeystoreError::RandomFailure(e.to_string()))?;
        let cipher = Aes256Gcm::new_from_slice(&*self.kek)
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let ct = cipher
            .encrypt(
                Nonce::from_slice(&nonce_bytes),
                Payload {
                    msg: plaintext,
                    aad: b"RUBE-KEYSTORE-V4:MOCK",
                },
            )
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let mut out = Vec::with_capacity(12 + ct.len());
        out.extend_from_slice(&nonce_bytes);
        out.extend_from_slice(&ct);
        Ok(out)
    }

    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        if sealed.len() <= 12 {
            return Err(KeystoreError::PlatformUnsealFailed(
                "mock sealed payload truncated".into(),
            ));
        }
        let (nonce_bytes, ct) = sealed.split_at(12);
        let cipher = Aes256Gcm::new_from_slice(&*self.kek)
            .map_err(|e| KeystoreError::CryptoFailure(e.to_string()))?;
        let pt = cipher
            .decrypt(
                Nonce::from_slice(nonce_bytes),
                Payload {
                    msg: ct,
                    aad: b"RUBE-KEYSTORE-V4:MOCK",
                },
            )
            .map_err(|_| KeystoreError::PlatformUnsealFailed("machine secret mismatch".into()))?;
        Ok(Zeroizing::new(pt))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_os_platform_sealer_roundtrip_on_host() {
        let temp_dir = std::env::temp_dir().join(format!(
            "rube_platform_sealer_{}",
            uuid::Uuid::new_v4()
        ));
        let sealer = OsPlatformSecretSealer::new(&temp_dir);
        let secret = b"98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";
        let sealed = sealer.seal_bytes(secret).expect("OS seal_bytes must succeed");
        assert_ne!(sealed.as_slice(), secret);
        let unsealed = sealer
            .unseal_bytes(&sealed)
            .expect("OS unseal_bytes on same host must succeed");
        assert_eq!(unsealed.as_slice(), secret);
        let _ = std::fs::remove_dir_all(&temp_dir);
    }
}
