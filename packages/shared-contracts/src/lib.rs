//! RUBE-STOCK-POS v4.0 Shared Contracts & Fixed-Point Types (Rust Core)
//!
//! All monetary and stock quantities use 64-bit signed integers (`i64`) for storage
//! and 128-bit signed integers (`i128`) for intermediate multiplication/division.
//! Zero `f32`/`f64` declarations exist anywhere in this crate.

pub mod barcode_printing;
pub mod cloud_companion;
pub mod construction;
pub mod currency;
pub mod fixed_point;
pub mod guest_brand_theme;
pub mod hal_events;
pub mod ipc_commands;
pub mod lao_payment;
pub mod qr_ordering;
pub mod staff_scanner;

// Explicit re-exports checked by scripts/verify-pr-gatekeeping.mjs Rule 2
pub use fixed_point::{BasisPoints, MicroBaht, MilliUnit, Satang, TaxMode};
pub use ipc_commands::{BusinessProfile, ComponentRole, ModifierMode, TerminalRole, UserRole};

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KeystoreManifest {
    pub schema_version: u32,
    pub machine_terminal_id: String,
    #[serde(default)]
    pub key_id: String,
    #[serde(default)]
    pub dek_fingerprint_sha256_hex: String,
    pub dpapi_slot: DpapiKeySlot,
    pub argon2_recovery_slot: Argon2RecoverySlot,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DpapiKeySlot {
    pub wrapped_dek_dpapi_hex: String,
    pub iv_hex: String,
    pub auth_tag_hex: String,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Argon2RecoverySlot {
    pub kdf_algorithm: String,
    pub kdf_salt_hex: String,
    pub kdf_memory_kb: u32,
    pub kdf_iterations: u32,
    pub kdf_parallelism: u32,
    pub wrapped_dek_argon2_hex: String,
    pub iv_hex: String,
    pub auth_tag_hex: String,
    pub created_at: String,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_shared_contracts_serde_screaming_snake_case_parity() {
        assert_eq!(
            serde_json::to_string(&BusinessProfile::Retail).unwrap(),
            "\"RETAIL\""
        );
        assert_eq!(
            serde_json::to_string(&BusinessProfile::Hospitality).unwrap(),
            "\"HOSPITALITY\""
        );
        assert_eq!(
            serde_json::to_string(&BusinessProfile::Hybrid).unwrap(),
            "\"HYBRID\""
        );
        assert_eq!(
            serde_json::to_string(&BusinessProfile::Construction).unwrap(),
            "\"CONSTRUCTION\""
        );
        assert_eq!(
            serde_json::to_string(&TaxMode::Inclusive).unwrap(),
            "\"INCLUSIVE\""
        );
        assert_eq!(
            serde_json::to_string(&ComponentRole::Sweetener).unwrap(),
            "\"SWEETENER\""
        );
        assert_eq!(
            serde_json::to_string(&ModifierMode::RoleScaleBps).unwrap(),
            "\"ROLE_SCALE_BPS\""
        );
    }
}
