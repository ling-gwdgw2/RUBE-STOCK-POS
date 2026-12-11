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

    #[test]
    fn test_golden_json_all_11_modules_round_trip_parity() {
        let raw = include_str!("../golden-contracts.json");
        let root: serde_json::Value = serde_json::from_str(raw).expect("valid golden-contracts.json");

        // 1. fixed_point
        let tax_modes: Vec<TaxMode> = serde_json::from_value(root["fixedPoint"]["taxModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&tax_modes).unwrap(), root["fixedPoint"]["taxModes"]);
        for vec in root["fixedPoint"]["roundDivVectors"].as_array().unwrap() {
            let num = vec["numerator"].as_i64().unwrap() as i128;
            let den = vec["denominator"].as_i64().unwrap() as i128;
            let exp = vec["expected"].as_i64().unwrap() as i128;
            assert_eq!(fixed_point::round_div_i128(num, den).unwrap(), exp);
        }
        let vat_case = &root["fixedPoint"]["vatInclusiveCase"];
        let vat_satang = fixed_point::compute_vat_satang(
            vat_case["baseSatang"].as_i64().unwrap(),
            vat_case["vatRateBps"].as_i64().unwrap(),
            serde_json::from_value(vat_case["taxMode"].clone()).unwrap(),
        );
        assert_eq!(vat_satang, vat_case["expectedTaxSatang"].as_i64().unwrap());

        // 2. currency
        let countries: Vec<currency::CountryCode> = serde_json::from_value(root["currency"]["countryCodes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&countries).unwrap(), root["currency"]["countryCodes"]);
        let currencies: Vec<currency::CurrencyCode> = serde_json::from_value(root["currency"]["currencyCodes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&currencies).unwrap(), root["currency"]["currencyCodes"]);
        let locales: Vec<currency::LocaleCode> = serde_json::from_value(root["currency"]["localeCodes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&locales).unwrap(), root["currency"]["localeCodes"]);
        let qr_policies: Vec<currency::LaoQrVerificationPolicy> = serde_json::from_value(root["currency"]["laoQrPolicies"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&qr_policies).unwrap(), root["currency"]["laoQrPolicies"]);
        let fx_cfg: currency::FxRatesConfigDto = serde_json::from_value(root["currency"]["fxRatesConfig"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&fx_cfg).unwrap(), root["currency"]["fxRatesConfig"]);
        let fx_tender: currency::FxCashTenderDetailDto = serde_json::from_value(root["currency"]["fxCashTender"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&fx_tender).unwrap(), root["currency"]["fxCashTender"]);

        // 3. lao_payment (UTF-8 CRC16 & bank directory parity)
        let utf8_crc_in = root["laoPayment"]["utf8CrcInput"].as_str().unwrap();
        let crc_hex = lao_payment::compute_crc16_ccitt_hex(utf8_crc_in);
        assert_eq!(crc_hex.len(), 4);
        assert!(crc_hex.chars().all(|c| c.is_ascii_hexdigit()));
        for code in root["laoPayment"]["knownBankCodes"].as_array().unwrap() {
            let code_s = code.as_str().unwrap();
            assert!(lao_payment::LAO_BANKS.iter().any(|b| b.code == code_s));
        }

        // 4. qr_ordering
        let approvals: Vec<qr_ordering::QrOrderApprovalMode> = serde_json::from_value(root["qrOrdering"]["approvalModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&approvals).unwrap(), root["qrOrdering"]["approvalModes"]);
        let channels: Vec<qr_ordering::GuestEntryChannel> = serde_json::from_value(root["qrOrdering"]["entryChannels"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&channels).unwrap(), root["qrOrdering"]["entryChannels"]);
        let chips: Vec<qr_ordering::NfcTagChipType> = serde_json::from_value(root["qrOrdering"]["nfcChipTypes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&chips).unwrap(), root["qrOrdering"]["nfcChipTypes"]);
        let statuses: Vec<qr_ordering::QrGuestOrderStatus> = serde_json::from_value(root["qrOrdering"]["guestOrderStatuses"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&statuses).unwrap(), root["qrOrdering"]["guestOrderStatuses"]);
        let call_types: Vec<qr_ordering::GuestServiceCallType> = serde_json::from_value(root["qrOrdering"]["serviceCallTypes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&call_types).unwrap(), root["qrOrdering"]["serviceCallTypes"]);
        let call_statuses: Vec<qr_ordering::GuestServiceCallStatus> = serde_json::from_value(root["qrOrdering"]["serviceCallStatuses"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&call_statuses).unwrap(), root["qrOrdering"]["serviceCallStatuses"]);

        // 5. guest_brand_theme
        let theme_cfg: guest_brand_theme::GuestBrandThemeConfigDto = serde_json::from_value(root["guestBrandTheme"]["config"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&theme_cfg).unwrap(), root["guestBrandTheme"]["config"]);
        for pair in root["guestBrandTheme"]["contrastPairs"].as_array().unwrap() {
            let ratio = guest_brand_theme::compute_wcag_contrast_ratio_x100(
                pair["fg"].as_str().unwrap(),
                pair["bg"].as_str().unwrap(),
            );
            assert!(ratio >= 450, "golden pair must pass AA contrast (>= 4.50x), got {ratio}");
        }

        // 6. staff_scanner
        let staff_cfg: staff_scanner::StaffScannerConfigDto = serde_json::from_value(root["staffScanner"]["config"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&staff_cfg).unwrap(), root["staffScanner"]["config"]);
        let paired_dev: staff_scanner::StaffPairedDeviceDto = serde_json::from_value(root["staffScanner"]["pairedDevice"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&paired_dev).unwrap(), root["staffScanner"]["pairedDevice"]);
        let draft_modes: Vec<staff_scanner::StaffProductDraftMode> = serde_json::from_value(root["staffScanner"]["draftModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&draft_modes).unwrap(), root["staffScanner"]["draftModes"]);
        let draft_statuses: Vec<staff_scanner::StaffProductDraftStatus> = serde_json::from_value(root["staffScanner"]["draftStatuses"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&draft_statuses).unwrap(), root["staffScanner"]["draftStatuses"]);
        let lookup_tiers: Vec<staff_scanner::BarcodeLookupTier> = serde_json::from_value(root["staffScanner"]["lookupTiers"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&lookup_tiers).unwrap(), root["staffScanner"]["lookupTiers"]);

        // 7. barcode_printing
        let syms: Vec<barcode_printing::BarcodeSymbology> = serde_json::from_value(root["barcodePrinting"]["symbologies"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&syms).unwrap(), root["barcodePrinting"]["symbologies"]);
        let targets: Vec<barcode_printing::BarcodeLabelTargetMode> = serde_json::from_value(root["barcodePrinting"]["targetModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&targets).unwrap(), root["barcodePrinting"]["targetModes"]);
        let presets: Vec<barcode_printing::BarcodeLabelSizePresetId> = serde_json::from_value(root["barcodePrinting"]["sizePresets"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&presets).unwrap(), root["barcodePrinting"]["sizePresets"]);

        // 8. cloud_companion
        assert_eq!(
            cloud_companion::CURRENT_RUBE_POS_VERSION,
            root["cloudCompanion"]["currentAppVersion"].as_str().unwrap()
        );
        let cloud_events: Vec<cloud_companion::CloudOutboxEventType> = serde_json::from_value(root["cloudCompanion"]["eventTypes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&cloud_events).unwrap(), root["cloudCompanion"]["eventTypes"]);
        let cloud_statuses: Vec<cloud_companion::CloudOutboxStatus> = serde_json::from_value(root["cloudCompanion"]["outboxStatuses"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&cloud_statuses).unwrap(), root["cloudCompanion"]["outboxStatuses"]);
        let cloud_status_dto: cloud_companion::CloudCompanionStatusDto = serde_json::from_value(root["cloudCompanion"]["status"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&cloud_status_dto).unwrap(), root["cloudCompanion"]["status"]);

        // 9. construction
        let tiers: Vec<construction::CustomerPriceTier> = serde_json::from_value(root["construction"]["priceTiers"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&tiers).unwrap(), root["construction"]["priceTiers"]);
        let yards: Vec<construction::YardStationCode> = serde_json::from_value(root["construction"]["yardStations"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&yards).unwrap(), root["construction"]["yardStations"]);
        let doc_types: Vec<construction::ConstructionDocumentType> = serde_json::from_value(root["construction"]["documentTypes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&doc_types).unwrap(), root["construction"]["documentTypes"]);
        let terms: Vec<construction::ConstructionPaymentTermsMode> = serde_json::from_value(root["construction"]["paymentTermsModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&terms).unwrap(), root["construction"]["paymentTermsModes"]);
        let dispatches: Vec<construction::DeliveryDispatchMode> = serde_json::from_value(root["construction"]["deliveryDispatchModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&dispatches).unwrap(), root["construction"]["deliveryDispatchModes"]);
        let conds: Vec<construction::ReturnItemCondition> = serde_json::from_value(root["construction"]["returnConditions"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&conds).unwrap(), root["construction"]["returnConditions"]);
        let forms: Vec<construction::ConstructionA4FormKind> = serde_json::from_value(root["construction"]["a4FormKinds"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&forms).unwrap(), root["construction"]["a4FormKinds"]);
        let prc = &root["construction"]["proratedReturnCase"];
        let pr_res = construction::compute_prorated_return_refund(
            prc["grossItemsReturnSatang"].as_i64().unwrap(),
            prc["orderMerchandiseSubtotalSatang"].as_i64().unwrap(),
            prc["orderManualDiscountSatang"].as_i64().unwrap(),
            prc["restockingFeeSatang"].as_i64().unwrap(),
            prc["vatRateBps"].as_i64().unwrap(),
            serde_json::from_value(prc["taxMode"].clone()).unwrap(),
            serde_json::from_value(prc["currencyCode"].clone()).unwrap(),
        )
        .unwrap();
        assert_eq!(pr_res.prorated_bill_discount_satang, prc["expectedProratedBillDiscountSatang"].as_i64().unwrap());
        assert_eq!(pr_res.total_refund_satang, prc["expectedTotalRefundSatang"].as_i64().unwrap());

        // 10. ipc_commands
        let profiles: Vec<BusinessProfile> = serde_json::from_value(root["ipcCommands"]["businessProfiles"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&profiles).unwrap(), root["ipcCommands"]["businessProfiles"]);
        let roles: Vec<ComponentRole> = serde_json::from_value(root["ipcCommands"]["componentRoles"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&roles).unwrap(), root["ipcCommands"]["componentRoles"]);
        let mod_modes: Vec<ModifierMode> = serde_json::from_value(root["ipcCommands"]["modifierModes"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&mod_modes).unwrap(), root["ipcCommands"]["modifierModes"]);
        let term_roles: Vec<TerminalRole> = serde_json::from_value(root["ipcCommands"]["terminalRoles"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&term_roles).unwrap(), root["ipcCommands"]["terminalRoles"]);
        let user_roles: Vec<UserRole> = serde_json::from_value(root["ipcCommands"]["userRoles"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&user_roles).unwrap(), root["ipcCommands"]["userRoles"]);

        // 11. hal_events
        let scan_ev: hal_events::BarcodeScanEvent = serde_json::from_value(root["halEvents"]["barcodeScanEvent"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&scan_ev).unwrap(), root["halEvents"]["barcodeScanEvent"]);
        let ups_ev: hal_events::UpsPowerEvent = serde_json::from_value(root["halEvents"]["upsPowerEvent"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&ups_ev).unwrap(), root["halEvents"]["upsPowerEvent"]);
        let usb_ev: hal_events::UsbBackupRingEvent = serde_json::from_value(root["halEvents"]["usbBackupRingEvent"].clone()).unwrap();
        assert_eq!(serde_json::to_value(&usb_ev).unwrap(), root["halEvents"]["usbBackupRingEvent"]);
    }
}
