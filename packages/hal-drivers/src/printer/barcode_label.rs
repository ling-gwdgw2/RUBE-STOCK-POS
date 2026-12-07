//! Thermal Barcode Label Wire Encoders (`TSPL2`, `ZPL II`, `ESC/POS`)
//!
//! Converts 203-DPI 1-bit packed monochrome bitmaps (`1` = black dot, `0` = white paper)
//! into native hardware payloads for:
//! 1. TSPL / TSPL2 printers (Xprinter XP-365B / XP-420B / TSC / Gprinter) — active-low (`b ^ 0xFF`)!
//! 2. ZPL II printers (Zebra ZD220 / ZD420 / GK420t) — active-high `^GFA` uppercase hex
//! 3. ESC/POS 80mm / 58mm thermal receipt printers (chunked `GS v 0`, max 500 labels per batch)

use crate::printer::escpos_chunker::{
    encode_chunked_raster_gs_v0, ESC_POS_CUT_PAPER, ESC_POS_FEED_4_LINES, ESC_POS_INIT,
};
use serde::{Deserialize, Serialize};

pub const MAX_ESCPOS_BATCH_LABELS: u32 = 500;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BitmapLabelFrameInput {
    pub packed_monochrome_bitmap: Vec<u8>,
    pub width_px: u32,
    pub height_px: u32,
    pub label_width_mm: u32,
    pub label_height_mm: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gap_mm: Option<u32>,
    pub copies: u32,
}

fn validate_bitmap_dimensions(frame: &BitmapLabelFrameInput) -> Result<usize, String> {
    if frame.width_px == 0 || frame.width_px % 8 != 0 {
        return Err(format!(
            "Invalid label bitmap widthPx ({}): must be positive multiple of 8",
            frame.width_px
        ));
    }
    if frame.height_px == 0 {
        return Err(format!(
            "Invalid label bitmap heightPx ({}): must be positive",
            frame.height_px
        ));
    }
    let width_bytes = (frame.width_px / 8) as usize;
    let expected_len = width_bytes
        .checked_mul(frame.height_px as usize)
        .ok_or_else(|| "Label bitmap byte size overflow".to_string())?;
    if frame.packed_monochrome_bitmap.len() != expected_len {
        return Err(format!(
            "Invalid label bitmap length: expected {expected_len} bytes ({width_bytes}x{}), got {}",
            frame.height_px,
            frame.packed_monochrome_bitmap.len()
        ));
    }
    Ok(width_bytes)
}

/// Encodes one or more 1-bit monochrome product label bitmaps into a TSPL2 batch payload.
/// CRITICAL polarity rule: TSPL `BITMAP` uses active-low dots (`0` = black burned, `1` = white),
/// so canonical `1 = black` bitmaps MUST be bitwise-inverted (`b ^ 0xFF`) on the wire.
pub fn build_tspl_label_batch_wire_payload(
    frames: &[BitmapLabelFrameInput],
) -> Result<Vec<u8>, String> {
    if frames.is_empty() {
        return Err("At least one label frame is required for TSPL output".to_string());
    }
    let mut out = Vec::new();
    for frame in frames {
        let width_bytes = validate_bitmap_dimensions(frame)?;
        let copies = frame.copies.clamp(1, 999);
        let gap_mm = frame.gap_mm.unwrap_or(2).min(15);

        let header = format!(
            "SIZE {} mm,{} mm\r\nGAP {} mm,0 mm\r\nDIRECTION 1,0\r\nREFERENCE 0,0\r\nSET TEAR ON\r\nCLS\r\nBITMAP 0,0,{},{},0,",
            frame.label_width_mm, frame.label_height_mm, gap_mm, width_bytes, frame.height_px
        );
        out.extend_from_slice(header.as_bytes());
        out.reserve(frame.packed_monochrome_bitmap.len() + 24);
        for &b in &frame.packed_monochrome_bitmap {
            out.push(b ^ 0xFF);
        }
        out.extend_from_slice(format!("\r\nPRINT {copies},1\r\n").as_bytes());
    }
    Ok(out)
}

/// Encodes one or more 1-bit monochrome product label bitmaps into a ZPL II (`^XA ... ^GFA ... ^XZ`) batch payload.
/// ZPL `^GFA` uses `1` = black dot, `0` = white paper (matches canonical bitmap directly).
pub fn build_zpl_label_batch_wire_payload(
    frames: &[BitmapLabelFrameInput],
) -> Result<Vec<u8>, String> {
    if frames.is_empty() {
        return Err("At least one label frame is required for ZPL output".to_string());
    }
    let mut out = Vec::new();
    for frame in frames {
        let width_bytes = validate_bitmap_dimensions(frame)?;
        let total_bytes = width_bytes * (frame.height_px as usize);
        let copies = frame.copies.clamp(1, 999);
        let hex_data = hex::encode_upper(&frame.packed_monochrome_bitmap);
        let zpl = format!(
            "^XA\r\n^PW{}\r\n^LL{}\r\n^LH0,0\r\n^FO0,0^GFA,{total_bytes},{total_bytes},{width_bytes},{hex_data}^FS\r\n^PQ{copies},0,1,Y\r\n^XZ\r\n",
            frame.width_px, frame.height_px
        );
        out.extend_from_slice(zpl.as_bytes());
    }
    Ok(out)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EscPosLabelBatchResult {
    pub wire_payload_bytes: Vec<u8>,
    pub packets_count: usize,
    pub max_packet_byte_length: usize,
}

/// Encodes a batch of 203-DPI label bitmaps for 80mm (`576px`) or 58mm (`384px`) ESC/POS receipt printers.
pub fn build_esc_pos_label_batch_wire_payload(
    frames: &[BitmapLabelFrameInput],
) -> Result<EscPosLabelBatchResult, String> {
    if frames.is_empty() {
        return Err("At least one label frame is required for ESC/POS output".to_string());
    }

    let normalized_copies: Vec<u32> = frames
        .iter()
        .map(|f| f.copies.clamp(1, MAX_ESCPOS_BATCH_LABELS))
        .collect();
    let total_copies: u64 = normalized_copies.iter().map(|&c| c as u64).sum();
    if total_copies > (MAX_ESCPOS_BATCH_LABELS as u64) {
        return Err(
            "จำกัดจำนวนสติกเกอร์รวมต่อครั้งสำหรับเครื่องพิมพ์ใบเสร็จ ESC/POS ไม่เกิน 500 ดวง"
                .to_string(),
        );
    }

    let mut out = Vec::new();
    out.extend_from_slice(&ESC_POS_INIT);
    let feed_gap: [u8; 3] = [0x1B, 0x4A, 24];
    let mut packets_count = 0usize;
    let mut max_packet_byte_length = 0usize;

    for (f_idx, frame) in frames.iter().enumerate() {
        validate_bitmap_dimensions(frame)?;
        if frame.width_px != 384 && frame.width_px != 576 {
            return Err(format!(
                "ESC/POS receipt printer requires 384px (58mm) or 576px (80mm) label width, got {}px",
                frame.width_px
            ));
        }

        let packets = encode_chunked_raster_gs_v0(
            &frame.packed_monochrome_bitmap,
            frame.width_px as u16,
            frame.height_px,
            96,
        )?;
        let mut single_body = Vec::new();
        for p in &packets {
            if p.raw_bytes.len() > max_packet_byte_length {
                max_packet_byte_length = p.raw_bytes.len();
            }
            single_body.extend_from_slice(&p.raw_bytes);
        }

        let copies = normalized_copies[f_idx];
        packets_count += packets.len() * (copies as usize);
        for c in 0..copies {
            out.extend_from_slice(&single_body);
            let is_last = f_idx == frames.len() - 1 && c == copies - 1;
            if !is_last {
                out.extend_from_slice(&feed_gap);
            }
        }
    }

    out.extend_from_slice(&ESC_POS_FEED_4_LINES);
    out.extend_from_slice(&ESC_POS_CUT_PAPER);

    Ok(EscPosLabelBatchResult {
        wire_payload_bytes: out,
        packets_count,
        max_packet_byte_length,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_tspl_active_low_inversion_and_zpl_hex_parity() {
        let frame = BitmapLabelFrameInput {
            packed_monochrome_bitmap: vec![0xAA, 0x00, 0xFF, 0x0F],
            width_px: 16,
            height_px: 2,
            label_width_mm: 50,
            label_height_mm: 30,
            gap_mm: Some(2),
            copies: 2,
        };
        let tspl = build_tspl_label_batch_wire_payload(&[frame.clone()]).unwrap();
        let needle = b"BITMAP 0,0,2,2,0,";
        let pos = tspl
            .windows(needle.len())
            .position(|w| w == needle)
            .expect("BITMAP header present");
        let inverted = &tspl[pos + needle.len()..pos + needle.len() + 4];
        assert_eq!(inverted, &[0x55, 0xFF, 0x00, 0xF0]);

        let zpl = String::from_utf8(build_zpl_label_batch_wire_payload(&[frame]).unwrap()).unwrap();
        assert!(zpl.contains("^FO0,0^GFA,4,4,2,AA00FF0F^FS"));
        assert!(zpl.contains("^PQ2,0,1,Y"));
    }
}
