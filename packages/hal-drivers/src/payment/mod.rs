//! Offline EMVCo PromptPay QR Generator & BOT / Lao Transfer Slip Verifier (`PAYMENT_HAL`)
//!
//! Enforces:
//! 1. Offline Dynamic PromptPay QR (Tag `01` = `12`, Tag `54` Exact Bill Amount, CRC16-CCITT `0x1021`)
//! 2. BOT Slip Mini-QR TLV Structural Verification + SHA-256 Deduplication + Mandatory Visual Confirmation
//! 3. Lao QR Static-to-Dynamic EMVCo generator + Lao transfer slip offline deduplication

use rube_shared_contracts::currency::{format_money, CurrencyCode, LocaleCode};
use rube_shared_contracts::fixed_point::Satang;
use rube_shared_contracts::hal_events::BotSlipVerificationResult;
use rube_shared_contracts::lao_payment::{
    compute_crc16_ccitt_hex, format_emv_tlv, get_lao_bank_display_name,
    validate_bot_mini_qr_trailing_tlvs,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub use rube_shared_contracts::lao_payment::{
    build_sample_static_lao_qr_template, compute_crc16_ccitt_hex as payment_crc16_ccitt_hex,
    generate_offline_lao_qr_dynamic_qr, get_lao_bank_display_name as lao_bank_display_name,
    parse_emvco_tlv, serialize_emvco_tlv_with_crc, validate_lao_qr_static_template, EmvCoTlvNode,
    GeneratedLaoQrPayload, LaoBankOption, ValidatedLaoQrTemplate, LAO_BANKS,
};

fn thai_bank_name(bank_code: &str) -> String {
    match bank_code {
        "002" => "ธนาคารกรุงเทพ (BBL)".to_string(),
        "004" => "ธนาคารกสิกรไทย (KBANK)".to_string(),
        "006" => "ธนาคารกรุงไทย (KTB)".to_string(),
        "011" => "ธนาคารทหารไทยธนชาต (ttb)".to_string(),
        "014" => "ธนาคารไทยพาณิชย์ (SCB)".to_string(),
        "025" => "ธนาคารกรุงศรีอยุธยา (BAY)".to_string(),
        "030" => "ธนาคารออมสิน (GSB)".to_string(),
        other => format!("รหัสธนาคาร {other}"),
    }
}

fn sha256_hex(input: &str) -> String {
    let mut h = Sha256::new();
    h.update(input.as_bytes());
    hex::encode(h.finalize())
}

fn tail_last4(s: &str) -> String {
    let chars: Vec<char> = s.chars().collect();
    if chars.len() <= 4 {
        s.to_string()
    } else {
        chars[chars.len() - 4..].iter().collect()
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptPayDynamicQrResult {
    pub payload: String,
    pub crc_hex: String,
}

/// Generates an Offline Dynamic EMVCo PromptPay QR Payload string for a Merchant ID
/// (10-digit Mobile Phone, 13-digit National/Tax ID, or 15-digit e-Wallet ID) and exact amount in Satang.
pub fn generate_offline_prompt_pay_dynamic_qr(
    merchant_prompt_pay_id: &str,
    amount_satang: Satang,
) -> Result<PromptPayDynamicQrResult, String> {
    if amount_satang <= 0 {
        return Err(format!(
            "amountSatang must be a positive integer, got {amount_satang}"
        ));
    }
    let clean_id: String = merchant_prompt_pay_id
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    let sub_tag_account = match clean_id.len() {
        10 => format_emv_tlv("01", &format!("0066{}", &clean_id[1..])),
        13 => format_emv_tlv("02", &clean_id),
        15 => format_emv_tlv("03", &clean_id),
        len => return Err(format!("Invalid PromptPay Merchant ID length: {len}")),
    };

    let merchant_account_info = format!(
        "{}{}",
        format_emv_tlv("00", "A000000677010111"),
        sub_tag_account
    );
    let whole_baht = amount_satang / 100;
    let satang_part = amount_satang % 100;
    let amount_baht_formatted = format!("{whole_baht}.{satang_part:02}");

    let body_without_crc = format!(
        "{}{}{}{}{}{}6304",
        format_emv_tlv("00", "01"),
        format_emv_tlv("01", "12"),
        format_emv_tlv("29", &merchant_account_info),
        format_emv_tlv("53", "764"),
        format_emv_tlv("54", &amount_baht_formatted),
        format_emv_tlv("58", "TH"),
    );
    let crc_hex = compute_crc16_ccitt_hex(&body_without_crc);
    Ok(PromptPayDynamicQrResult {
        payload: format!("{body_without_crc}{crc_hex}"),
        crc_hex,
    })
}

#[derive(Debug, Clone, Copy)]
pub struct VerifyBotSlipOptions {
    pub commit_slip_hash: bool,
    pub locale: Option<LocaleCode>,
}

impl Default for VerifyBotSlipOptions {
    fn default() -> Self {
        Self {
            commit_slip_hash: true,
            locale: None,
        }
    }
}

pub fn commit_verified_bot_slip_hash(
    trans_ref_sha256_hex: &str,
    used_slip_hashes: &mut HashSet<String>,
) -> bool {
    if trans_ref_sha256_hex.is_empty() || used_slip_hashes.contains(trans_ref_sha256_hex) {
        return false;
    }
    used_slip_hashes.insert(trans_ref_sha256_hex.to_string());
    true
}

/// Verifies a scanned 2D Mini-QR from a Thai bank transfer slip in 100% Offline Mode:
/// `^00(\d{2})00060000010103(\d{3})02(\d{2})([A-Za-z0-9_-]+)$`
pub fn verify_offline_bot_slip_mini_qr(
    mini_qr_raw: &str,
    expected_amount_satang: Satang,
    used_slip_hashes: &mut HashSet<String>,
    options: VerifyBotSlipOptions,
) -> BotSlipVerificationResult {
    let trimmed = mini_qr_raw.trim();
    let b = trimmed.as_bytes();

    let matches_header = b.len() > 25
        && &b[0..2] == b"00"
        && b[2..4].iter().all(u8::is_ascii_digit)
        && &b[4..18] == b"00060000010103"
        && b[18..21].iter().all(u8::is_ascii_digit)
        && &b[21..23] == b"02"
        && b[23..25].iter().all(u8::is_ascii_digit)
        && b[25..]
            .iter()
            .all(|&c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-');

    if !matches_header {
        return BotSlipVerificationResult {
            valid_format: false,
            is_duplicate: false,
            sender_bank_code: String::new(),
            sender_bank_name_thai: "ไม่ทราบธนาคาร".to_string(),
            trans_ref: String::new(),
            trans_ref_last4: String::new(),
            trans_ref_sha256_hex: String::new(),
            expected_amount_satang,
            requires_visual_amount_confirmation: true,
            error_reason: Some(
                "รูปแบบ QR ไม่ใช่สลิปโอนเงินมาตรฐานธนาคารแห่งประเทศไทย (Invalid BOT Slip Mini-QR)"
                    .to_string(),
            ),
        };
    }

    let outer_tlv_len: usize = trimmed[2..4].parse().unwrap_or(0);
    let sender_bank_code = trimmed[18..21].to_string();
    let declared_len: usize = trimmed[23..25].parse().unwrap_or(0);
    let tail_payload = &trimmed[25..];

    if !(8..=64).contains(&declared_len)
        || tail_payload.len() < declared_len
        || outer_tlv_len != 21 + declared_len
    {
        return BotSlipVerificationResult {
            valid_format: false,
            is_duplicate: false,
            sender_bank_name_thai: thai_bank_name(&sender_bank_code),
            sender_bank_code,
            trans_ref: tail_payload.chars().take(declared_len).collect(),
            trans_ref_last4: String::new(),
            trans_ref_sha256_hex: String::new(),
            expected_amount_satang,
            requires_visual_amount_confirmation: true,
            error_reason: Some(
                "ความยาว TLV หรือรหัสอ้างอิงธุรกรรม (TransRef) ใน Mini-QR ไม่สมบูรณ์".to_string(),
            ),
        };
    }

    // Validate all optional trailing BOT TLV tags after Tag `00` (e.g. `5102TH`, `9104XXXX`,
    // or `5102TH9104XXXX`) and strictly verify Tag `91` CRC16-CCITT whenever present.
    let remainder_after_tag00 = &tail_payload[declared_len..];
    if let Err(err_reason) = validate_bot_mini_qr_trailing_tlvs(trimmed, remainder_after_tag00) {
        return BotSlipVerificationResult {
            valid_format: false,
            is_duplicate: false,
            sender_bank_name_thai: thai_bank_name(&sender_bank_code),
            sender_bank_code,
            trans_ref: tail_payload[..declared_len].to_string(),
            trans_ref_last4: String::new(),
            trans_ref_sha256_hex: String::new(),
            expected_amount_satang,
            requires_visual_amount_confirmation: true,
            error_reason: Some(err_reason),
        };
    }

    let trans_ref = tail_payload[..declared_len].to_string();
    let trans_ref_sha256_hex = sha256_hex(&format!("{sender_bank_code}:{trans_ref}"));
    let is_duplicate = used_slip_hashes.contains(&trans_ref_sha256_hex);
    if !is_duplicate && options.commit_slip_hash {
        used_slip_hashes.insert(trans_ref_sha256_hex.clone());
    }

    BotSlipVerificationResult {
        valid_format: true,
        is_duplicate,
        sender_bank_name_thai: thai_bank_name(&sender_bank_code),
        sender_bank_code,
        trans_ref_last4: tail_last4(&trans_ref),
        trans_ref,
        trans_ref_sha256_hex,
        expected_amount_satang,
        requires_visual_amount_confirmation: true,
        error_reason: if is_duplicate {
            Some("ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)".to_string())
        } else {
            None
        },
    }
}

/// Verifies a Lao Bank Transfer Slip Reference / QR payload in 100% Offline Mode.
pub fn verify_offline_lao_transfer_slip(
    raw_ref_or_qr: &str,
    sender_bank_code_raw: &str,
    expected_amount_satang: Satang,
    used_slip_hashes: &mut HashSet<String>,
    options: VerifyBotSlipOptions,
) -> BotSlipVerificationResult {
    let bank_code: String = sender_bank_code_raw
        .trim()
        .to_ascii_uppercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_')
        .collect();
    let bank_code = if bank_code.is_empty() {
        "BCEL".to_string()
    } else {
        bank_code
    };
    let locale = options.locale.unwrap_or(LocaleCode::Lo);
    let bank_display_name = get_lao_bank_display_name(&bank_code, locale);
    let cleaned: String = raw_ref_or_qr
        .trim()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();

    if cleaned.len() < 4 || cleaned.len() > 160 {
        let err = match locale {
            LocaleCode::Lo => "ກະລຸນາປ້ອນ ຫຼື ສະແກນເລກອ້າງອີງສະລິບໂອນເງິນ (ຢ່າງໜ້ອຍ 4 ຕົວອັກສອນ)",
            LocaleCode::En => "Please enter or scan the bank transfer reference / ticket ID (at least 4 characters)",
            LocaleCode::Th => "กรุณากรอกหรือสแกนเลขที่อ้างอิงสลิปโอนเงิน (อย่างน้อย 4 ตัวอักษร)",
        };
        return BotSlipVerificationResult {
            valid_format: false,
            is_duplicate: false,
            sender_bank_code: bank_code,
            sender_bank_name_thai: bank_display_name,
            trans_ref: String::new(),
            trans_ref_last4: String::new(),
            trans_ref_sha256_hex: String::new(),
            expected_amount_satang,
            requires_visual_amount_confirmation: true,
            error_reason: Some(err.to_string()),
        };
    }

    let canonical_ref = cleaned.to_ascii_uppercase();
    let trans_ref_sha256_hex = sha256_hex(&format!("LA:{bank_code}:{canonical_ref}"));
    let is_duplicate = used_slip_hashes.contains(&trans_ref_sha256_hex);
    if !is_duplicate && options.commit_slip_hash {
        used_slip_hashes.insert(trans_ref_sha256_hex.clone());
    }

    let dup_err = match locale {
        LocaleCode::Lo => "ກວດພົບການໃຊ້ສະລິບໂອນເງິນຊ້ຳ! (Duplicate Slip Fraud Alert)",
        LocaleCode::En => "Duplicate transfer slip reference detected! (Duplicate Slip Fraud Alert)",
        LocaleCode::Th => "ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)",
    };

    BotSlipVerificationResult {
        valid_format: true,
        is_duplicate,
        sender_bank_code: bank_code,
        sender_bank_name_thai: bank_display_name,
        trans_ref_last4: tail_last4(&canonical_ref),
        trans_ref: canonical_ref,
        trans_ref_sha256_hex,
        expected_amount_satang,
        requires_visual_amount_confirmation: true,
        error_reason: if is_duplicate {
            Some(dup_err.to_string())
        } else {
            None
        },
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TwoPhaseSlipConfirmationModalModel {
    pub can_proceed_to_step2_confirm: bool,
    pub verification: BotSlipVerificationResult,
    pub expected_amount_satang: Satang,
    pub expected_amount_formatted: String,
    pub sender_bank_code: String,
    pub sender_bank_name_thai: String,
    pub trans_ref_last4: String,
    pub anti_fraud_warning_banner_thai: String,
}

pub fn build_two_phase_slip_confirmation_modal(
    mini_qr_raw: &str,
    expected_amount_satang: Satang,
    used_slip_hashes: &mut HashSet<String>,
) -> TwoPhaseSlipConfirmationModalModel {
    let verification = verify_offline_bot_slip_mini_qr(
        mini_qr_raw,
        expected_amount_satang,
        used_slip_hashes,
        VerifyBotSlipOptions {
            commit_slip_hash: false,
            locale: Some(LocaleCode::Th),
        },
    );
    let expected_amount_formatted = format_money(expected_amount_satang, CurrencyCode::Thb);
    TwoPhaseSlipConfirmationModalModel {
        can_proceed_to_step2_confirm: verification.valid_format && !verification.is_duplicate,
        sender_bank_code: verification.sender_bank_code.clone(),
        sender_bank_name_thai: verification.sender_bank_name_thai.clone(),
        trans_ref_last4: verification.trans_ref_last4.clone(),
        expected_amount_satang,
        expected_amount_formatted,
        anti_fraud_warning_banner_thai:
            "โปรดตรวจสอบยอดเงินบนสลิป/แจ้งเตือนเงินเข้าให้ตรงกับยอดสุทธิขนาดใหญ่ด้านบน (ป้องกันสลิปโอน 1 บาทตัดต่อตัวเลข)"
                .to_string(),
        verification,
    }
}

pub fn build_two_phase_lao_slip_confirmation_modal(
    raw_ref_or_qr: &str,
    sender_bank_code: &str,
    expected_amount_satang: Satang,
    used_slip_hashes: &mut HashSet<String>,
    locale: LocaleCode,
) -> TwoPhaseSlipConfirmationModalModel {
    let verification = verify_offline_lao_transfer_slip(
        raw_ref_or_qr,
        sender_bank_code,
        expected_amount_satang,
        used_slip_hashes,
        VerifyBotSlipOptions {
            commit_slip_hash: false,
            locale: Some(locale),
        },
    );
    let expected_amount_formatted = format_money(expected_amount_satang, CurrencyCode::Lak);
    let warning = match locale {
        LocaleCode::Lo => "ກະລຸນາກວດສອບຍອດເງິນໃນແອັບທະນາຄານ/ສຽງແຈ້ງເຕືອນ OnePay ໃຫ້ຕົງກັບຍອດສຸດທິຂ້າງເທິງກ່ອນກົດຢືນຢັນ",
        LocaleCode::En => "Please verify the exact LAK amount received in your bank app / OnePay notification before confirming",
        LocaleCode::Th => "โปรดตรวจสอบยอดเงินกีบในแอปธนาคาร/เสียงแจ้งเตือน OnePay ให้ตรงกับยอดสุทธิขนาดใหญ่ด้านบนก่อนกดยืนยัน",
    };
    TwoPhaseSlipConfirmationModalModel {
        can_proceed_to_step2_confirm: verification.valid_format && !verification.is_duplicate,
        sender_bank_code: verification.sender_bank_code.clone(),
        sender_bank_name_thai: verification.sender_bank_name_thai.clone(),
        trans_ref_last4: verification.trans_ref_last4.clone(),
        expected_amount_satang,
        expected_amount_formatted,
        anti_fraud_warning_banner_thai: warning.to_string(),
        verification,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_promptpay_dynamic_qr_and_bot_slip_deduplication() {
        let qr = generate_offline_prompt_pay_dynamic_qr("081-234-5678", 12_550).unwrap();
        assert!(qr.payload.starts_with("000201010212"));
        assert!(qr.payload.contains("5406125.50"));
        assert_eq!(qr.crc_hex.len(), 4);
        let recomputed = compute_crc16_ccitt_hex(&qr.payload[..qr.payload.len() - 4]);
        assert_eq!(recomputed, qr.crc_hex);

        let mut used = HashSet::new();
        // outerLen = 21 + 12 = 33
        let raw_slip = "0033000600000101030040212BOTREF123456";
        let modal = build_two_phase_slip_confirmation_modal(raw_slip, 12_550, &mut used);
        assert!(modal.can_proceed_to_step2_confirm);
        assert_eq!(modal.sender_bank_code, "004");
        assert_eq!(modal.trans_ref_last4, "3456");
        assert!(used.is_empty(), "two-phase step 1 must not commit hash yet");

        assert!(commit_verified_bot_slip_hash(
            &modal.verification.trans_ref_sha256_hex,
            &mut used
        ));
        let dup = verify_offline_bot_slip_mini_qr(
            raw_slip,
            12_550,
            &mut used,
            VerifyBotSlipOptions::default(),
        );
        assert!(dup.valid_format);
        assert!(dup.is_duplicate);
    }
}
