//! Lao PDR Bank Directory & Offline EMVCo LAOQR / BCEL OnePay Utilities (`lao_payment.rs`)

use crate::currency::LocaleCode;
use crate::fixed_point::{round_div_i128, Satang};
use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Error, PartialEq, Eq)]
pub enum LaoQrError {
    #[error("amountSatang must be a positive integer, got {0}")]
    InvalidAmount(Satang),
    #[error("LAK dynamic QR amount must be >= 1 LAK")]
    AmountTooSmall,
    #[error("{0}")]
    InvalidTemplate(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LaoBankOption {
    pub code: &'static str,
    pub short_name: &'static str,
    pub display_name_lao: &'static str,
    pub display_name_thai: &'static str,
    pub display_name_en: &'static str,
}

pub const LAO_BANKS: &[LaoBankOption] = &[
    LaoBankOption {
        code: "BCEL",
        short_name: "BCEL One",
        display_name_lao: "ທະນາຄານການຄ້າຕ່າງປະເທດລາວ (BCEL One)",
        display_name_thai: "ธนาคารการค้าต่างประเทศลาว (BCEL One)",
        display_name_en: "BCEL (BCEL OnePay)",
    },
    LaoBankOption {
        code: "LDB",
        short_name: "LDB Trust",
        display_name_lao: "ທະນາຄານພັດທະນາລາວ (LDB Trust)",
        display_name_thai: "ธนาคารพัฒนาลาว (LDB Trust)",
        display_name_en: "Lao Development Bank (LDB)",
    },
    LaoBankOption {
        code: "JDB",
        short_name: "JDB Yes",
        display_name_lao: "ທະນາຄານຮ່ວມພັດທະນາ (JDB Yes)",
        display_name_thai: "ธนาคารร่วมพัฒนา (JDB Yes)",
        display_name_en: "Joint Development Bank (JDB)",
    },
    LaoBankOption {
        code: "APB",
        short_name: "APB",
        display_name_lao: "ທະນາຄານສົ່ງເສີມກະສິກຳ (APB)",
        display_name_thai: "ธนาคารส่งเสริมกสิกรรม (APB)",
        display_name_en: "Agricultural Promotion Bank (APB)",
    },
    LaoBankOption {
        code: "PSV",
        short_name: "Phongsavanh",
        display_name_lao: "ທະນາຄານພົງສະຫວັນ (Phongsavanh)",
        display_name_thai: "ธนาคารพงสะหวัน (Phongsavanh)",
        display_name_en: "Phongsavanh Bank (PSV)",
    },
    LaoBankOption {
        code: "MJB",
        short_name: "Maruhan",
        display_name_lao: "ທະນາຄານມາຣູຮານ ເຈແປນ ລາວ (MJB)",
        display_name_thai: "ธนาคารมารูฮาน เจแปน ลาว (MJB)",
        display_name_en: "Maruhan Japan Bank Lao (MJB)",
    },
    LaoBankOption {
        code: "STB",
        short_name: "ST Bank",
        display_name_lao: "ທະນາຄານ ເອັສທີ (ST Bank)",
        display_name_thai: "ธนาคารเอสที (ST Bank)",
        display_name_en: "ST Bank (STB)",
    },
    LaoBankOption {
        code: "VTB",
        short_name: "VietinBank",
        display_name_lao: "ທະນາຄານ ຫວຽດຕິນແບັງ ລາວ (VietinBank)",
        display_name_thai: "ธนาคารเวียตตินแบงก์ ลาว (VietinBank)",
        display_name_en: "VietinBank Lao (VTB)",
    },
    LaoBankOption {
        code: "OTHER",
        short_name: "LAOQR / Other",
        display_name_lao: "ທະນາຄານອື່ນ / ຂ້າມປະເທດ (LAPNet / Cross-Border)",
        display_name_thai: "ธนาคารอื่น / โอนข้ามประเทศ (LAPNet / Thai QR)",
        display_name_en: "Other Bank / Cross-Border LAOQR",
    },
];

pub fn get_lao_bank_display_name(bank_code: &str, locale: LocaleCode) -> String {
    let normalized = bank_code.trim().to_ascii_uppercase();
    if let Some(found) = LAO_BANKS.iter().find(|b| b.code == normalized) {
        return match locale {
            LocaleCode::Th => found.display_name_thai.to_string(),
            LocaleCode::En => found.display_name_en.to_string(),
            LocaleCode::Lo => found.display_name_lao.to_string(),
        };
    }
    if normalized.is_empty() {
        "LAOQR".to_string()
    } else {
        normalized
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EmvCoTlvNode {
    pub tag: String,
    pub value: String,
}

pub fn compute_crc16_ccitt_hex(payload: &str) -> String {
    let mut crc: u16 = 0xffff;
    for byte in payload.bytes() {
        crc ^= (byte as u16) << 8;
        for _ in 0..8 {
            if (crc & 0x8000) != 0 {
                crc = (crc << 1) ^ 0x1021;
            } else {
                crc <<= 1;
            }
        }
    }
    format!("{crc:04X}")
}

/// Formats an EMVCo TLV node enforcing the 2-digit length specification (`<= 99` bytes).
/// If `value` exceeds 99 bytes, safely truncates at a valid UTF-8 boundary to avoid malformed 3-digit lengths.
pub fn format_emv_tlv(tag: &str, value: &str) -> String {
    let mut end = value.len().min(99);
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    let bounded = &value[..end];
    format!("{tag}{:02}{bounded}", bounded.len())
}

/// Strictly validates EMVCo TLV value length (`<= 99` bytes) before formatting.
pub fn try_format_emv_tlv(tag: &str, value: &str) -> Result<String, String> {
    if tag.len() != 2 || !tag.bytes().all(|b| b.is_ascii_digit()) {
        return Err(format!("Invalid EMVCo TLV tag '{tag}': expected 2 ASCII digits"));
    }
    if value.len() > 99 {
        return Err(format!(
            "EMVCo TLV tag '{tag}' value length {} exceeds maximum 99 bytes",
            value.len()
        ));
    }
    Ok(format!("{tag}{:02}{value}", value.len()))
}

pub fn parse_emvco_tlv(raw_payload: &str) -> Option<Vec<EmvCoTlvNode>> {
    let trimmed = raw_payload.trim();
    if trimmed.len() < 12 {
        return None;
    }
    let bytes = trimmed.as_bytes();
    let mut nodes = Vec::new();
    let mut idx = 0usize;
    while idx < bytes.len() {
        if idx + 4 > bytes.len() {
            return None;
        }
        let tag_bytes = &bytes[idx..idx + 2];
        let len_bytes = &bytes[idx + 2..idx + 4];
        if !tag_bytes.iter().all(u8::is_ascii_digit) || !len_bytes.iter().all(u8::is_ascii_digit)
        {
            return None;
        }
        let tag = std::str::from_utf8(tag_bytes).ok()?.to_string();
        let len_str = std::str::from_utf8(len_bytes).ok()?;
        let len: usize = len_str.parse().ok()?;
        let val_start = idx + 4;
        let val_end = val_start + len;
        if val_end > trimmed.len() || !trimmed.is_char_boundary(val_start) || !trimmed.is_char_boundary(val_end) {
            return None;
        }
        nodes.push(EmvCoTlvNode {
            tag,
            value: trimmed[val_start..val_end].to_string(),
        });
        idx = val_end;
    }
    Some(nodes)
}

pub fn try_serialize_emvco_tlv_with_crc(
    nodes: &[EmvCoTlvNode],
) -> Result<(String, String), String> {
    let mut body = String::new();
    for node in nodes {
        if node.tag == "63" {
            continue;
        }
        body.push_str(&try_format_emv_tlv(&node.tag, &node.value)?);
    }
    body.push_str("6304");
    let crc_hex = compute_crc16_ccitt_hex(&body);
    let payload = format!("{body}{crc_hex}");
    Ok((payload, crc_hex))
}

pub fn serialize_emvco_tlv_with_crc(nodes: &[EmvCoTlvNode]) -> (String, String) {
    let mut body = String::new();
    for node in nodes {
        if node.tag == "63" {
            continue;
        }
        body.push_str(&format_emv_tlv(&node.tag, &node.value));
    }
    body.push_str("6304");
    let crc_hex = compute_crc16_ccitt_hex(&body);
    let payload = format!("{body}{crc_hex}");
    (payload, crc_hex)
}

/// Validates optional trailing EMVCo/BOT TLV tags after Tag `00` on a BOT Slip Mini-QR
/// (for example `5102TH`, `9104XXXX`, or `5102TH9104XXXX`).
/// - Empty remainder is allowed (minimal BOT Mini-QR without trailing tags).
/// - Non-empty remainder MUST parse strictly as 2-digit Tag + 2-digit Length + Value TLVs.
/// - When Tag `91` (CRC16-CCITT) appears, it MUST be the final 4-hex-char tag and match
///   `compute_crc16_ccitt_hex(&full_trimmed_payload[..full_trimmed_payload.len() - 4])`.
pub fn validate_bot_mini_qr_trailing_tlvs(
    full_trimmed_payload: &str,
    remainder_after_tag00: &str,
) -> Result<(), String> {
    if remainder_after_tag00.is_empty() {
        return Ok(());
    }
    let bytes = remainder_after_tag00.as_bytes();
    let mut idx = 0usize;
    while idx < bytes.len() {
        if idx + 4 > bytes.len() {
            return Err("โครงสร้าง TLV ต่อท้ายของสลิป BOT Mini-QR ไม่สมบูรณ์".to_string());
        }
        let tag_bytes = &bytes[idx..idx + 2];
        let len_bytes = &bytes[idx + 2..idx + 4];
        if !tag_bytes.iter().all(u8::is_ascii_digit) || !len_bytes.iter().all(u8::is_ascii_digit) {
            return Err("โครงสร้าง TLV ต่อท้ายของสลิป BOT Mini-QR ไม่สมบูรณ์".to_string());
        }
        let len: usize = std::str::from_utf8(len_bytes)
            .ok()
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| "โครงสร้าง TLV ต่อท้ายของสลิป BOT Mini-QR ไม่สมบูรณ์".to_string())?;
        let val_start = idx + 4;
        let val_end = val_start + len;
        if val_end > bytes.len()
            || !remainder_after_tag00.is_char_boundary(val_start)
            || !remainder_after_tag00.is_char_boundary(val_end)
        {
            return Err("โครงสร้าง TLV ต่อท้ายของสลิป BOT Mini-QR ไม่สมบูรณ์".to_string());
        }
        if tag_bytes == b"91" {
            let crc_hex = &remainder_after_tag00[val_start..val_end];
            let valid_crc = val_end == bytes.len()
                && crc_hex.len() == 4
                && crc_hex.bytes().all(|c| c.is_ascii_hexdigit())
                && full_trimmed_payload.len() >= 4
                && compute_crc16_ccitt_hex(&full_trimmed_payload[..full_trimmed_payload.len() - 4])
                    .eq_ignore_ascii_case(crc_hex);
            if !valid_crc {
                return Err(
                    "รหัสตรวจสอบความถูกต้อง CRC16 (Tag 91) ของสลิป BOT Mini-QR ไม่ถูกต้อง"
                        .to_string(),
                );
            }
        }
        idx = val_end;
    }
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedLaoQrTemplate {
    pub valid: bool,
    pub normalized_template: String,
    pub merchant_account_tag: String,
    pub merchant_name: String,
    pub merchant_city: String,
    pub country_code: String,
    pub currency_numeric: String,
    pub crc_valid: bool,
    pub error_reason: Option<String>,
}

fn invalid_template_result(reason: String, country_code: String, currency_numeric: String, crc_valid: bool) -> ValidatedLaoQrTemplate {
    ValidatedLaoQrTemplate {
        valid: false,
        normalized_template: String::new(),
        merchant_account_tag: String::new(),
        merchant_name: String::new(),
        merchant_city: String::new(),
        country_code,
        currency_numeric,
        crc_valid,
        error_reason: Some(reason),
    }
}

pub fn validate_lao_qr_static_template(raw_qr: &str) -> ValidatedLaoQrTemplate {
    let trimmed = raw_qr.trim();
    let Some(nodes) = parse_emvco_tlv(trimmed) else {
        return invalid_template_result(
            "รูปแบบข้อมูลไม่ใช่มาตรฐาน EMVCo QR (Invalid EMVCo TLV)".into(),
            String::new(),
            String::new(),
            false,
        );
    };
    if nodes.is_empty() {
        return invalid_template_result(
            "รูปแบบข้อมูลไม่ใช่มาตรฐาน EMVCo QR (Invalid EMVCo TLV)".into(),
            String::new(),
            String::new(),
            false,
        );
    }

    let tag00 = nodes.iter().find(|n| n.tag == "00");
    if tag00.map(|n| n.value.as_str()) != Some("01") {
        return invalid_template_result(
            "ไม่พบ Payload Format Indicator (Tag 00 = 01)".into(),
            String::new(),
            String::new(),
            false,
        );
    }

    let tag63 = nodes.last();
    let Some(last) = tag63.filter(|n| n.tag == "63" && n.value.len() == 4) else {
        return invalid_template_result(
            "ไม่พบรหัสตรวจสอบ CRC16 (Tag 63)".into(),
            String::new(),
            String::new(),
            false,
        );
    };

    let expected_crc = compute_crc16_ccitt_hex(&trimmed[..trimmed.len() - 4]);
    if !expected_crc.eq_ignore_ascii_case(&last.value) {
        return invalid_template_result(
            format!("รหัส CRC16 ไม่ตรงกัน (คาดหวัง {expected_crc}, พบ {})", last.value),
            String::new(),
            String::new(),
            false,
        );
    }

    let country_code = nodes
        .iter()
        .find(|n| n.tag == "58")
        .map(|n| n.value.to_ascii_uppercase())
        .unwrap_or_default();
    let currency_numeric = nodes
        .iter()
        .find(|n| n.tag == "53")
        .map(|n| n.value.clone())
        .unwrap_or_else(|| "418".to_string());

    if country_code != "LA" {
        return invalid_template_result(
            format!("QR นี้ไม่ใช่ประเทศ สปป.ลาว (Tag 58 = '{}' ต้องเป็น 'LA')", if country_code.is_empty() { "NONE" } else { &country_code }),
            country_code,
            currency_numeric,
            true,
        );
    }

    let merchant_node = nodes
        .iter()
        .find(|n| n.tag == "38")
        .or_else(|| {
            nodes.iter().find(|n| {
                n.tag
                    .parse::<u32>()
                    .map(|num| (26..=51).contains(&num))
                    .unwrap_or(false)
            })
        });

    let Some(merchant) = merchant_node else {
        return invalid_template_result(
            "ไม่พบข้อมูลบัญชีร้านค้า LAOQR / BCEL OnePay (Tag 26–51 / Tag 38)".into(),
            country_code,
            currency_numeric,
            true,
        );
    };

    let merchant_name = nodes
        .iter()
        .find(|n| n.tag == "59")
        .map(|n| n.value.clone())
        .unwrap_or_default();
    let merchant_city = nodes
        .iter()
        .find(|n| n.tag == "60")
        .map(|n| n.value.clone())
        .unwrap_or_default();

    ValidatedLaoQrTemplate {
        valid: true,
        normalized_template: trimmed.to_string(),
        merchant_account_tag: merchant.tag.clone(),
        merchant_name,
        merchant_city,
        country_code,
        currency_numeric,
        crc_valid: true,
        error_reason: None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedLaoQrPayload {
    pub payload: String,
    pub crc_hex: String,
    pub whole_lak_amount: i64,
    pub merchant_name: String,
}

pub fn generate_offline_lao_qr_dynamic_qr(
    static_template_raw: &str,
    amount_satang: Satang,
    bill_reference: Option<&str>,
) -> Result<GeneratedLaoQrPayload, LaoQrError> {
    if amount_satang <= 0 {
        return Err(LaoQrError::InvalidAmount(amount_satang));
    }
    let validated = validate_lao_qr_static_template(static_template_raw);
    if !validated.valid {
        return Err(LaoQrError::InvalidTemplate(
            validated
                .error_reason
                .unwrap_or_else(|| "รูปแบบ LAOQR ไม่ถูกต้อง".into()),
        ));
    }

    let whole_lak_amount = round_div_i128(amount_satang as i128, 100).unwrap_or(0) as i64;
    if whole_lak_amount <= 0 {
        return Err(LaoQrError::AmountTooSmall);
    }

    let base_nodes = parse_emvco_tlv(&validated.normalized_template).unwrap_or_default();
    let mut filtered = Vec::with_capacity(base_nodes.len() + 2);
    let mut has_tag01 = false;
    let mut has_tag53 = false;
    let mut has_tag54 = false;

    for node in base_nodes {
        if node.tag == "63" {
            continue;
        }
        if node.tag == "01" {
            filtered.push(EmvCoTlvNode {
                tag: "01".into(),
                value: "12".into(),
            });
            has_tag01 = true;
        } else if node.tag == "53" {
            filtered.push(EmvCoTlvNode {
                tag: "53".into(),
                value: "418".into(),
            });
            has_tag53 = true;
        } else if node.tag == "54" {
            filtered.push(EmvCoTlvNode {
                tag: "54".into(),
                value: whole_lak_amount.to_string(),
            });
            has_tag54 = true;
        } else {
            filtered.push(node);
        }
    }

    if !has_tag01 {
        let pos = 1.min(filtered.len());
        filtered.insert(
            pos,
            EmvCoTlvNode {
                tag: "01".into(),
                value: "12".into(),
            },
        );
    }
    if !has_tag53 {
        let idx58 = filtered.iter().position(|n| n.tag == "58").unwrap_or(filtered.len());
        filtered.insert(
            idx58,
            EmvCoTlvNode {
                tag: "53".into(),
                value: "418".into(),
            },
        );
    }
    if !has_tag54 {
        let idx53 = filtered
            .iter()
            .position(|n| n.tag == "53")
            .map(|i| i + 1)
            .unwrap_or(filtered.len());
        filtered.insert(
            idx53,
            EmvCoTlvNode {
                tag: "54".into(),
                value: whole_lak_amount.to_string(),
            },
        );
    }

    if let Some(raw_ref) = bill_reference {
        let clean_ref: String = raw_ref
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(20)
            .collect();
        if !clean_ref.is_empty() && !filtered.iter().any(|n| n.tag == "62") {
            filtered.push(EmvCoTlvNode {
                tag: "62".into(),
                value: try_format_emv_tlv("01", &clean_ref).map_err(LaoQrError::InvalidTemplate)?,
            });
        }
    }

    let (payload, crc_hex) =
        try_serialize_emvco_tlv_with_crc(&filtered).map_err(LaoQrError::InvalidTemplate)?;
    Ok(GeneratedLaoQrPayload {
        payload,
        crc_hex,
        whole_lak_amount,
        merchant_name: validated.merchant_name,
    })
}

pub fn build_sample_static_lao_qr_template(
    merchant_name: &str,
    merchant_city: &str,
    merchant_id: &str,
) -> String {
    let clean_name: String = merchant_name
        .chars()
        .filter(|&c| (' '..='~').contains(&c))
        .collect::<String>()
        .trim()
        .chars()
        .take(25)
        .collect();
    let clean_name = if clean_name.is_empty() {
        "RUBE LAO SHOP"
    } else {
        &clean_name
    };

    let clean_city: String = merchant_city
        .chars()
        .filter(|&c| (' '..='~').contains(&c))
        .collect::<String>()
        .trim()
        .chars()
        .take(15)
        .collect();
    let clean_city = if clean_city.is_empty() {
        "VIENTIANE"
    } else {
        &clean_city
    };

    let clean_mid: String = merchant_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(24)
        .collect();
    let clean_mid = if clean_mid.is_empty() {
        "MCH-LAO-00001"
    } else {
        &clean_mid
    };

    let tag38_val = format!(
        "{}{}{}",
        format_emv_tlv("00", "A0000005241010"),
        format_emv_tlv("01", "BCEL"),
        format_emv_tlv("02", clean_mid)
    );
    let (payload, _) = serialize_emvco_tlv_with_crc(&[
        EmvCoTlvNode { tag: "00".into(), value: "01".into() },
        EmvCoTlvNode { tag: "01".into(), value: "11".into() },
        EmvCoTlvNode { tag: "38".into(), value: tag38_val },
        EmvCoTlvNode { tag: "52".into(), value: "5999".into() },
        EmvCoTlvNode { tag: "53".into(), value: "418".into() },
        EmvCoTlvNode { tag: "58".into(), value: "LA".into() },
        EmvCoTlvNode { tag: "59".into(), value: clean_name.into() },
        EmvCoTlvNode { tag: "60".into(), value: clean_city.into() },
    ]);
    payload
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lao_qr_static_to_dynamic_roundtrip() {
        let static_qr = build_sample_static_lao_qr_template("RUBE COFFEE", "VIENTIANE", "MCH-01");
        let valid = validate_lao_qr_static_template(&static_qr);
        assert!(valid.valid);
        assert_eq!(valid.country_code, "LA");

        let dyn_qr = generate_offline_lao_qr_dynamic_qr(&static_qr, 3_500_000, Some("INV-001")).unwrap();
        assert_eq!(dyn_qr.whole_lak_amount, 35_000);
        assert!(dyn_qr.payload.contains("010212"));
        assert!(dyn_qr.payload.contains("540535000"));
        let dyn_valid = validate_lao_qr_static_template(&dyn_qr.payload);
        assert!(dyn_valid.valid);
        assert!(dyn_valid.crc_valid);
    }
}
