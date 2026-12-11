//! Chunked 203-DPI Monochrome Raster Printer Driver (`escpos_chunker.rs`)
//!
//! Solves:
//! 1. Floating Thai/Lao vowels & tone marks across all thermal printers by emitting 1-bit `GS v 0` raster bands.
//! 2. 4KB/8KB receive buffer overflows on budget thermal printers by slicing bitmaps into horizontal bands
//!    (`max_band_height_dots` 64–128 dots) and replacing `>= 16` consecutive pure-white rows with compact `ESC J n`.

use crate::printer::headless_raster::render_headless_text_lines_to_1bit_bitmap;
use rube_shared_contracts::currency::{CountryCode, LocaleCode};
use rube_shared_contracts::fixed_point::TaxMode;
use rube_shared_contracts::ipc_commands::CheckoutPaymentMethod;
use serde::{Deserialize, Serialize};

/// ESC/POS Printer Initialize (`ESC @`)
pub const ESC_POS_INIT: [u8; 2] = [0x1B, 0x40];

/// ESC/POS RJ11 Cash Drawer Kick Command (`ESC p 0 25 250` -> Pin 2, 50ms pulse)
pub const ESC_POS_KICK_DRAWER: [u8; 5] = [0x1B, 0x70, 0x00, 0x19, 0xFA];

/// ESC/POS Partial Cut Command (`GS V 66 0`)
pub const ESC_POS_CUT_PAPER: [u8; 4] = [0x1D, 0x56, 0x42, 0x00];

/// ESC/POS Feed 4 Lines (`ESC d 4`)
pub const ESC_POS_FEED_4_LINES: [u8; 3] = [0x1B, 0x64, 0x04];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RasterBandPacketType {
    #[serde(rename = "GS_V_0_RASTER_BAND")]
    GsV0RasterBand,
    #[serde(rename = "ESC_J_WHITESPACE_FEED")]
    EscJWhitespaceFeed,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RasterBandPacket {
    #[serde(rename = "type")]
    pub packet_type: RasterBandPacketType,
    pub y_offset_dots: u32,
    pub height_dots: u32,
    pub raw_bytes: Vec<u8>,
}

/// Encodes a 1-bit packed monochrome bitmap (`1` = black dot, `0` = white paper) into chunked `GS v 0`
/// horizontal band commands and replaces `>= 16` pure-white rows with compact `ESC J n` (`0x1B 0x4A n`).
pub fn encode_chunked_raster_gs_v0(
    packed_monochrome_bitmap: &[u8],
    width_px: u16,
    total_height_px: u32,
    max_band_height_dots: u32,
) -> Result<Vec<RasterBandPacket>, String> {
    if width_px != 384 && width_px != 576 {
        return Err(format!(
            "Invalid thermal raster widthPx ({width_px}): expected 384 (58mm) or 576 (80mm)"
        ));
    }
    let width_bytes = (width_px / 8) as usize;
    let expected_len = width_bytes
        .checked_mul(total_height_px as usize)
        .ok_or_else(|| "Bitmap dimensions overflow".to_string())?;
    if packed_monochrome_bitmap.len() != expected_len {
        return Err(format!(
            "Invalid bitmap buffer length: expected {expected_len}, got {}",
            packed_monochrome_bitmap.len()
        ));
    }
    let safe_max_band = max_band_height_dots.clamp(1, 255);

    let is_row_all_white = |row_idx: u32| -> bool {
        let start = (row_idx as usize) * width_bytes;
        packed_monochrome_bitmap[start..start + width_bytes]
            .iter()
            .all(|&b| b == 0)
    };

    let count_white_rows = |start_y: u32, max_rows: u32| -> u32 {
        let mut count = 0u32;
        while start_y + count < total_height_px && count < max_rows && is_row_all_white(start_y + count) {
            count += 1;
        }
        count
    };

    let mut packets = Vec::new();
    let mut y = 0u32;

    while y < total_height_px {
        let white_at_y = count_white_rows(y, 255);
        if white_at_y >= 16 {
            packets.push(RasterBandPacket {
                packet_type: RasterBandPacketType::EscJWhitespaceFeed,
                y_offset_dots: y,
                height_dots: white_at_y,
                raw_bytes: vec![0x1B, 0x4A, white_at_y as u8],
            });
            y += white_at_y;
            continue;
        }

        let max_candidate = safe_max_band.min(total_height_px - y);
        let mut band_height = max_candidate;
        for offset in 1..max_candidate {
            if count_white_rows(y + offset, 16) >= 16 {
                band_height = offset;
                break;
            }
        }

        let data_len = width_bytes * (band_height as usize);
        let mut raw_bytes = Vec::with_capacity(8 + data_len);
        // GS v 0 m xL xH yL yH d1...dk
        raw_bytes.extend_from_slice(&[
            0x1D,
            0x76,
            0x30,
            0x00,
            (width_bytes & 0xFF) as u8,
            ((width_bytes >> 8) & 0xFF) as u8,
            (band_height & 0xFF) as u8,
            ((band_height >> 8) & 0xFF) as u8,
        ]);
        let slice_start = (y as usize) * width_bytes;
        raw_bytes.extend_from_slice(&packed_monochrome_bitmap[slice_start..slice_start + data_len]);

        packets.push(RasterBandPacket {
            packet_type: RasterBandPacketType::GsV0RasterBand,
            y_offset_dots: y,
            height_dots: band_height,
            raw_bytes,
        });
        y += band_height;
    }

    Ok(packets)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThaiAbbReceiptLineInput {
    pub item_name: String,
    pub quantity_formatted: String,
    pub line_total_formatted: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modifiers_text: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThaiAbbReceiptPrintInput {
    pub store_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_address: Option<String>,
    pub tax_id: String,
    pub branch_code: String,
    pub pos_reg_no: String,
    pub receipt_number: String,
    pub abb_tax_invoice_no: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country_code: Option<CountryCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receipt_locale: Option<LocaleCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vat_rate_percent_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tax_mode: Option<TaxMode>,
    pub lines: Vec<ThaiAbbReceiptLineInput>,
    pub subtotal_formatted: String,
    pub discount_formatted: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_rounding_discount_formatted: Option<String>,
    pub net_before_tax_formatted: String,
    pub tax_formatted: String,
    pub total_formatted: String,
    pub payment_method: CheckoutPaymentMethod,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payment_summary_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split_payment_lines: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_tendered_formatted: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_given_formatted: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx_tender_summary_line: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_ref_last4: Option<String>,
    pub kick_cash_drawer: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width_px: Option<u16>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedThaiAbbPrintJob {
    pub formatted_text_lines: Vec<String>,
    pub width_px: u16,
    pub total_height_px: u32,
    pub packets: Vec<RasterBandPacket>,
    pub max_packet_byte_length: usize,
    pub kick_drawer_command_included: bool,
    pub cut_paper_command_included: bool,
    pub wire_payload_bytes: Vec<u8>,
}

/// Converts a real 1-bit monochrome packed bitmap (rendered from WebView2 HTML5 `<canvas>` OR headless Rust raster)
/// into chunked `GS v 0` bands (`<= 4 KB`, max 48 dots/band on 80mm = 3,464 bytes), `ESC J` whitespace feeds,
/// `ESC p` drawer kick, and `GS V` cut.
pub fn build_esc_pos_wire_job_from_1bit_bitmap(
    packed_monochrome_bitmap: &[u8],
    width_px: u16,
    height_px: u32,
    kick_cash_drawer: bool,
    cut_paper: bool,
    formatted_text_lines: Vec<String>,
) -> Result<RenderedThaiAbbPrintJob, String> {
    let packets = encode_chunked_raster_gs_v0(packed_monochrome_bitmap, width_px, height_px, 48)?;
    let max_packet_byte_length = packets.iter().map(|p| p.raw_bytes.len()).max().unwrap_or(0);

    let mut wire = Vec::new();
    wire.extend_from_slice(&ESC_POS_INIT);
    if kick_cash_drawer {
        wire.extend_from_slice(&ESC_POS_KICK_DRAWER);
    }
    for pkt in &packets {
        wire.extend_from_slice(&pkt.raw_bytes);
    }
    if cut_paper {
        wire.extend_from_slice(&ESC_POS_FEED_4_LINES);
        wire.extend_from_slice(&ESC_POS_CUT_PAPER);
    }

    Ok(RenderedThaiAbbPrintJob {
        formatted_text_lines,
        width_px,
        total_height_px: height_px,
        packets,
        max_packet_byte_length,
        kick_drawer_command_included: kick_cash_drawer,
        cut_paper_command_included: cut_paper,
        wire_payload_bytes: wire,
    })
}

/// Renders a Thai ABB or Lao VAT/Receipt invoice into formatted receipt lines + 203-DPI headless monochrome raster
/// sliced into safe `GS v 0` bands (`<= 8 KB`) with `ESC J n` whitespace skipping + Drawer Kick + Paper Cut.
pub fn render_thai_receipt_abb_esc_pos_job(
    input: &ThaiAbbReceiptPrintInput,
) -> Result<RenderedThaiAbbPrintJob, String> {
    let width_px = input.width_px.unwrap_or(576);
    let is_laos = input.country_code == Some(CountryCode::La);
    let locale = input
        .receipt_locale
        .unwrap_or(if is_laos { LocaleCode::Lo } else { LocaleCode::Th });
    let vat_pct = input
        .vat_rate_percent_label
        .as_deref()
        .unwrap_or(if is_laos { "10" } else { "7" });
    let tax_mode = input.tax_mode.unwrap_or(TaxMode::Inclusive);

    let has_split = input
        .split_payment_lines
        .as_ref()
        .map(|v| !v.is_empty())
        .unwrap_or(false);
    let payment_label = match input.payment_summary_label.as_deref() {
        Some(lbl) if has_split || lbl == "COMPLIMENTARY (0)" => lbl.to_string(),
        _ => match input.payment_method {
            CheckoutPaymentMethod::PromptpayQr => {
                if is_laos {
                    "LAOQR / OnePay".to_string()
                } else {
                    "PROMPTPAY_QR".to_string()
                }
            }
            CheckoutPaymentMethod::Cash => "CASH".to_string(),
            CheckoutPaymentMethod::Card => "CARD".to_string(),
            CheckoutPaymentMethod::Voucher => "VOUCHER".to_string(),
        },
    };
    let show_cash_details = input.payment_method == CheckoutPaymentMethod::Cash || has_split;
    let addr = input
        .store_address
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let mut lines: Vec<String> = Vec::new();
    if is_laos && locale == LocaleCode::Lo {
        let title = if tax_mode == TaxMode::None {
            "*** ໃບບິນຮັບເງິນ (RECEIPT) ***".to_string()
        } else {
            format!("*** ໃບບິນຮັບເງິນ / ໃບອາກອນມູນຄ່າເພີ່ມ (ອມພ {vat_pct}%) ***")
        };
        lines.push(title);
        lines.push(input.store_name.clone());
        if let Some(a) = addr {
            lines.push(a.to_string());
        }
        lines.push(format!(
            "TIN: {} | POS: {}",
            if input.tax_id.is_empty() { "-" } else { &input.tax_id },
            if input.pos_reg_no.is_empty() { "-" } else { &input.pos_reg_no }
        ));
        lines.push(format!(
            "ເລກທີບິນ: {} | Ref: {}",
            input.abb_tax_invoice_no, input.receipt_number
        ));
        lines.push("------------------------------------------------".to_string());
        for l in &input.lines {
            lines.push(format!(
                "{} x{} = {}",
                l.item_name, l.quantity_formatted, l.line_total_formatted
            ));
            if let Some(ref m) = l.modifiers_text {
                if !m.is_empty() {
                    lines.push(format!("  + {m}"));
                }
            }
        }
        lines.push("------------------------------------------------".to_string());
        lines.push(format!(
            "ລວມລາຄາສິນຄ້າ: {} | ສ່ວນຫຼຸດ: {}",
            input.subtotal_formatted, input.discount_formatted
        ));
        if let Some(ref cr) = input.cash_rounding_discount_formatted {
            lines.push(format!("ປັດເສດເງິນສົດ: -{cr}"));
        }
        lines.push(format!(
            "ມູນຄ່າກ່ອນອາກອນ: {} | ອມພ {vat_pct}%: {}",
            input.net_before_tax_formatted, input.tax_formatted
        ));
        lines.push(format!("ຍອດສຸດທິ (TOTAL): {}", input.total_formatted));
        let ref_suffix = if !has_split {
            input
                .slip_ref_last4
                .as_deref()
                .map(|r| format!(" (Ref *{r})"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        lines.push(format!("ຊຳລະໂດຍ: {payment_label}{ref_suffix}"));
        if show_cash_details {
            if let Some(ref fx) = input.fx_tender_summary_line {
                lines.push(fx.clone());
                lines.push(format!(
                    "ເງິນທອນ (LAK): {}",
                    input.change_given_formatted.as_deref().unwrap_or("0 ₭")
                ));
            } else if let Some(ref ct) = input.cash_tendered_formatted {
                lines.push(format!(
                    "ຮັບເງິນສົດ: {ct} | ເງິນທອນ: {}",
                    input.change_given_formatted.as_deref().unwrap_or("0 ₭")
                ));
            }
        }
        if let Some(ref splits) = input.split_payment_lines {
            lines.extend(splits.iter().cloned());
        }
        lines.push(if tax_mode == TaxMode::None {
            "*** ຂອບໃຈທີ່ໃຊ້ບໍລິການ ***".to_string()
        } else {
            format!(
                "*** VAT {vat_pct}% {} - ຂອບໃຈທີ່ໃຊ້ບໍລິການ ***",
                if tax_mode == TaxMode::Exclusive { "(ແຍກນອກ)" } else { "(ລວມໃນ)" }
            )
        });
    } else if locale == LocaleCode::En {
        let title = if is_laos {
            if tax_mode == TaxMode::None {
                "*** OFFICIAL RECEIPT ***".to_string()
            } else {
                format!("*** RECEIPT / TAX INVOICE (VAT {vat_pct}%) ***")
            }
        } else {
            "*** RECEIPT / TAX INVOICE (ABB) ***".to_string()
        };
        lines.push(title);
        lines.push(input.store_name.clone());
        if let Some(a) = addr {
            lines.push(a.to_string());
        }
        lines.push(format!(
            "{}: {} | POS: {}",
            if is_laos { "TIN" } else { "TAX ID" },
            if input.tax_id.is_empty() { "-" } else { &input.tax_id },
            if input.pos_reg_no.is_empty() { "-" } else { &input.pos_reg_no }
        ));
        lines.push(format!(
            "INVOICE: {} | BILL: {}",
            input.abb_tax_invoice_no, input.receipt_number
        ));
        lines.push("------------------------------------------------".to_string());
        for l in &input.lines {
            lines.push(format!(
                "{} x{} = {}",
                l.item_name, l.quantity_formatted, l.line_total_formatted
            ));
            if let Some(ref m) = l.modifiers_text {
                if !m.is_empty() {
                    lines.push(format!("  + {m}"));
                }
            }
        }
        lines.push("------------------------------------------------".to_string());
        lines.push(format!(
            "Subtotal: {} | Discount: {}",
            input.subtotal_formatted, input.discount_formatted
        ));
        if let Some(ref cr) = input.cash_rounding_discount_formatted {
            lines.push(format!("Cash Rounding: -{cr}"));
        }
        lines.push(format!(
            "Net Before Tax: {} | VAT {vat_pct}%: {}",
            input.net_before_tax_formatted, input.tax_formatted
        ));
        lines.push(format!("GRAND TOTAL: {}", input.total_formatted));
        let ref_suffix = if !has_split {
            input
                .slip_ref_last4
                .as_deref()
                .map(|r| format!(" (Ref *{r})"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        lines.push(format!("Paid via: {payment_label}{ref_suffix}"));
        if show_cash_details {
            let zero_lbl = if is_laos { "0 ₭" } else { "฿0.00" };
            if let Some(ref fx) = input.fx_tender_summary_line {
                lines.push(fx.clone());
                lines.push(format!(
                    "Change ({}): {}",
                    if is_laos { "LAK" } else { "THB" },
                    input.change_given_formatted.as_deref().unwrap_or(zero_lbl)
                ));
            } else if let Some(ref ct) = input.cash_tendered_formatted {
                lines.push(format!(
                    "Cash Tendered: {ct} | Change: {}",
                    input.change_given_formatted.as_deref().unwrap_or(zero_lbl)
                ));
            }
        }
        if let Some(ref splits) = input.split_payment_lines {
            lines.extend(splits.iter().cloned());
        }
        lines.push("*** THANK YOU ***".to_string());
    } else {
        let title = if is_laos {
            if tax_mode == TaxMode::None {
                "*** ใบเสร็จรับเงิน ***".to_string()
            } else {
                format!("*** ใบเสร็จรับเงิน / ใบกำกับภาษี (VAT {vat_pct}% สปป.ลาว) ***")
            }
        } else {
            "*** ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ (ABB) ***".to_string()
        };
        lines.push(title);
        lines.push(if !is_laos && !input.branch_code.is_empty() {
            format!("{} (สาขา {})", input.store_name, input.branch_code)
        } else {
            input.store_name.clone()
        });
        if let Some(a) = addr {
            lines.push(a.to_string());
        }
        lines.push(format!(
            "{}: {} | POS REG: {}",
            if is_laos { "TIN" } else { "TAX ID" },
            input.tax_id,
            input.pos_reg_no
        ));
        lines.push(format!(
            "เลขที่ใบกำกับภาษี: {} | เลขที่บิล: {}",
            input.abb_tax_invoice_no, input.receipt_number
        ));
        lines.push("------------------------------------------------".to_string());
        for l in &input.lines {
            lines.push(format!(
                "{} x{} = {}",
                l.item_name, l.quantity_formatted, l.line_total_formatted
            ));
            if let Some(ref m) = l.modifiers_text {
                if !m.is_empty() {
                    lines.push(format!("  + {m}"));
                }
            }
        }
        lines.push("------------------------------------------------".to_string());
        lines.push(format!(
            "รวมเป็นเงิน: {} | ส่วนลด: {}",
            input.subtotal_formatted, input.discount_formatted
        ));
        if let Some(ref cr) = input.cash_rounding_discount_formatted {
            lines.push(format!("ปัดเศษเงินสด: -{cr}"));
        }
        lines.push(format!(
            "มูลค่าก่อนภาษี: {} | VAT {vat_pct}%: {}",
            input.net_before_tax_formatted, input.tax_formatted
        ));
        lines.push(format!("ยอดสุทธิ (GRAND TOTAL): {}", input.total_formatted));
        let ref_suffix = if !has_split {
            input
                .slip_ref_last4
                .as_deref()
                .map(|r| format!(" (Ref *{r})"))
                .unwrap_or_default()
        } else {
            String::new()
        };
        lines.push(format!("ชำระโดย: {payment_label}{ref_suffix}"));
        if show_cash_details {
            let zero_lbl = if is_laos { "0 ₭" } else { "฿0.00" };
            if let Some(ref fx) = input.fx_tender_summary_line {
                lines.push(fx.clone());
                lines.push(format!(
                    "เงินทอน ({}): {}",
                    if is_laos { "กีบ LAK" } else { "บาท" },
                    input.change_given_formatted.as_deref().unwrap_or(zero_lbl)
                ));
            } else if let Some(ref ct) = input.cash_tendered_formatted {
                lines.push(format!(
                    "รับเงินสด: {ct} | เงินทอน: {}",
                    input.change_given_formatted.as_deref().unwrap_or(zero_lbl)
                ));
            }
        }
        if let Some(ref splits) = input.split_payment_lines {
            lines.extend(splits.iter().cloned());
        }
        lines.push(match tax_mode {
            TaxMode::None => "*** ขอบคุณที่ใช้บริการ ***".to_string(),
            TaxMode::Exclusive => format!("*** VAT {vat_pct}% EXCLUDED - ขอบคุณที่ใช้บริการ ***"),
            TaxMode::Inclusive => "*** VAT INCLUDED - ขอบคุณที่ใช้บริการ ***".to_string(),
        });
    }

    let gap_before_idx = lines.len().saturating_sub(5);
    let (bitmap, total_height_px) =
        render_headless_text_lines_to_1bit_bitmap(&lines, width_px, Some(gap_before_idx))?;
    // Max 48 dots/band: on 80mm (72 bytes/row) -> 8 + 72*48 = 3,464 bytes (< 4,096 byte printer RAM limit)
    let packets = encode_chunked_raster_gs_v0(&bitmap, width_px, total_height_px, 48)?;
    let max_packet_byte_length = packets.iter().map(|p| p.raw_bytes.len()).max().unwrap_or(0);

    let mut wire = Vec::new();
    wire.extend_from_slice(&ESC_POS_INIT);
    if input.kick_cash_drawer {
        wire.extend_from_slice(&ESC_POS_KICK_DRAWER);
    }
    for pkt in &packets {
        wire.extend_from_slice(&pkt.raw_bytes);
    }
    wire.extend_from_slice(&ESC_POS_FEED_4_LINES);
    wire.extend_from_slice(&ESC_POS_CUT_PAPER);

    Ok(RenderedThaiAbbPrintJob {
        formatted_text_lines: lines,
        width_px,
        total_height_px,
        packets,
        max_packet_byte_length,
        kick_drawer_command_included: input.kick_cash_drawer,
        cut_paper_command_included: true,
        wire_payload_bytes: wire,
    })
}
