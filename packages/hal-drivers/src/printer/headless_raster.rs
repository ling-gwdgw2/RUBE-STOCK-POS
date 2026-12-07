//! Pure-Rust Headless 203-DPI Monochrome Rasterizer (`headless_raster.rs`)
//!
//! Fallback receipt text-to-1-bit-bitmap renderer used in `--headless` server/CLI environments
//! (Linux servers, automated HIL/test runners) when WebView2 HTML5 `<canvas>` is unavailable.
//! On Desktop Tauri builds, the frontend renders crisp Thai/Lao shaped glyphs via HTML5 `<canvas>`
//! + `Intl.Segmenter` and streams the packed 1-bit bitmap directly into `build_esc_pos_wire_job_from_1bit_bitmap`.

/// Renders lines of receipt text into a packed 1-bit monochrome bitmap (`1` = black dot, `0` = white paper)
/// at 203 DPI (`384px` for 58mm or `576px` for 80mm), optionally inserting a 24-dot whitespace gap
/// before `section_gap_before_line_idx` so `encode_chunked_raster_gs_v0` emits a compact `ESC J n` feed.
pub fn render_headless_text_lines_to_1bit_bitmap(
    lines: &[String],
    width_px: u16,
    section_gap_before_line_idx: Option<usize>,
) -> Result<(Vec<u8>, u32), String> {
    if width_px != 384 && width_px != 576 {
        return Err(format!(
            "Unsupported headless raster widthPx ({width_px}): expected 384 or 576"
        ));
    }
    let width_bytes = (width_px / 8) as usize;
    let line_dots: u32 = 20;
    let gap_dots: u32 = if section_gap_before_line_idx.is_some() { 24 } else { 0 };
    let total_height_px = (lines.len() as u32) * line_dots + gap_dots;
    if total_height_px == 0 {
        return Ok((Vec::new(), 0));
    }

    let mut bitmap = vec![0u8; width_bytes * (total_height_px as usize)];
    let mut current_y: u32 = 0;

    for (line_idx, text) in lines.iter().enumerate() {
        if section_gap_before_line_idx == Some(line_idx) {
            current_y += gap_dots;
        }
        let mut cursor_x: usize = 8;
        let max_x = (width_px as usize).saturating_sub(8);
        let is_separator = !text.is_empty() && text.bytes().all(|b| b == b'-' || b == b'=');

        if is_separator {
            let row_y = (current_y + line_dots / 2) as usize;
            let row_start = row_y * width_bytes;
            for b in 1..width_bytes.saturating_sub(1) {
                bitmap[row_start + b] = 0b1110_1110;
            }
        } else {
            for ch in text.chars() {
                if cursor_x + 8 > max_x {
                    break;
                }
                if ch != ' ' {
                    draw_glyph_8x12(&mut bitmap, width_bytes, cursor_x, (current_y + 4) as usize, ch);
                }
                cursor_x += 8;
            }
        }
        current_y += line_dots;
    }

    Ok((bitmap, total_height_px))
}

fn draw_glyph_8x12(bitmap: &mut [u8], width_bytes: usize, x0: usize, y0: usize, ch: char) {
    // Minimal deterministic crisp 8x12 bitmap glyph synthesis (ASCII digits/letters/punctuation + Unicode hash stroke)
    let pattern = glyph_rows_5x7(ch);
    for (row_i, &bits5) in pattern.iter().enumerate() {
        let py = y0 + row_i;
        for col_i in 0..5usize {
            if (bits5 & (1 << (4 - col_i))) != 0 {
                set_pixel(bitmap, width_bytes, x0 + col_i, py);
                set_pixel(bitmap, width_bytes, x0 + col_i, py + 1);
            }
        }
    }
}

#[inline]
fn set_pixel(bitmap: &mut [u8], width_bytes: usize, x: usize, y: usize) {
    let byte_idx = y * width_bytes + (x / 8);
    if byte_idx < bitmap.len() {
        bitmap[byte_idx] |= 0x80 >> (x % 8);
    }
}

fn glyph_rows_5x7(ch: char) -> [u8; 7] {
    match ch.to_ascii_uppercase() {
        '0' => [0b01110, 0b10001, 0b10011, 0b10101, 0b11001, 0b10001, 0b01110],
        '1' => [0b00100, 0b01100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        '2' => [0b01110, 0b10001, 0b00001, 0b00110, 0b01000, 0b10000, 0b11111],
        '3' => [0b11110, 0b00001, 0b00001, 0b01110, 0b00001, 0b00001, 0b11110],
        '4' => [0b00010, 0b00110, 0b01010, 0b10010, 0b11111, 0b00010, 0b00010],
        '5' => [0b11111, 0b10000, 0b11110, 0b00001, 0b00001, 0b10001, 0b01110],
        '6' => [0b01110, 0b10000, 0b11110, 0b10001, 0b10001, 0b10001, 0b01110],
        '7' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b01000, 0b01000],
        '8' => [0b01110, 0b10001, 0b10001, 0b01110, 0b10001, 0b10001, 0b01110],
        '9' => [0b01110, 0b10001, 0b10001, 0b01111, 0b00001, 0b00001, 0b01110],
        'A' => [0b01110, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'B' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10001, 0b10001, 0b11110],
        'C' => [0b01110, 0b10001, 0b10000, 0b10000, 0b10000, 0b10001, 0b01110],
        'D' => [0b11110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b11110],
        'E' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b11111],
        'F' => [0b11111, 0b10000, 0b10000, 0b11110, 0b10000, 0b10000, 0b10000],
        'G' => [0b01110, 0b10001, 0b10000, 0b10111, 0b10001, 0b10001, 0b01110],
        'H' => [0b10001, 0b10001, 0b10001, 0b11111, 0b10001, 0b10001, 0b10001],
        'I' => [0b01110, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b01110],
        'J' => [0b00111, 0b00010, 0b00010, 0b00010, 0b10010, 0b10010, 0b01100],
        'K' => [0b10001, 0b10010, 0b10100, 0b11000, 0b10100, 0b10010, 0b10001],
        'L' => [0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b10000, 0b11111],
        'M' => [0b10001, 0b11011, 0b10101, 0b10001, 0b10001, 0b10001, 0b10001],
        'N' => [0b10001, 0b11001, 0b10101, 0b10011, 0b10001, 0b10001, 0b10001],
        'O' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'P' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10000, 0b10000, 0b10000],
        'Q' => [0b01110, 0b10001, 0b10001, 0b10001, 0b10101, 0b10010, 0b01101],
        'R' => [0b11110, 0b10001, 0b10001, 0b11110, 0b10100, 0b10010, 0b10001],
        'S' => [0b01111, 0b10000, 0b10000, 0b01110, 0b00001, 0b00001, 0b11110],
        'T' => [0b11111, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        'U' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01110],
        'V' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10001, 0b01010, 0b00100],
        'W' => [0b10001, 0b10001, 0b10001, 0b10001, 0b10101, 0b11011, 0b10001],
        'X' => [0b10001, 0b10001, 0b01010, 0b00100, 0b01010, 0b10001, 0b10001],
        'Y' => [0b10001, 0b10001, 0b01010, 0b00100, 0b00100, 0b00100, 0b00100],
        'Z' => [0b11111, 0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b11111],
        '.' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00000, 0b01100, 0b01100],
        ',' => [0b00000, 0b00000, 0b00000, 0b00000, 0b00100, 0b00100, 0b01000],
        ':' => [0b00000, 0b01100, 0b01100, 0b00000, 0b01100, 0b01100, 0b00000],
        '-' => [0b00000, 0b00000, 0b00000, 0b11111, 0b00000, 0b00000, 0b00000],
        '+' => [0b00000, 0b00100, 0b00100, 0b11111, 0b00100, 0b00100, 0b00000],
        '*' => [0b00000, 0b10101, 0b01110, 0b11111, 0b01110, 0b10101, 0b00000],
        '=' => [0b00000, 0b00000, 0b11111, 0b00000, 0b11111, 0b00000, 0b00000],
        '/' => [0b00001, 0b00010, 0b00100, 0b01000, 0b10000, 0b00000, 0b00000],
        '|' => [0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100, 0b00100],
        '(' => [0b00010, 0b00100, 0b01000, 0b01000, 0b01000, 0b00100, 0b00010],
        ')' => [0b01000, 0b00100, 0b00010, 0b00010, 0b00010, 0b00100, 0b01000],
        '%' => [0b11001, 0b11010, 0b00100, 0b01000, 0b10110, 0b00110, 0b00000],
        _ => {
            // Deterministic non-zero stroke signature for non-ASCII / Thai / Lao glyphs in headless fallback
            let cp = ch as u32;
            let b0 = ((cp & 0x1F) as u8) | 0b01010;
            let b1 = (((cp >> 3) & 0x1F) as u8) | 0b10001;
            let b2 = (((cp >> 5) & 0x1F) as u8) | 0b00100;
            [b0, b1, b2, b1, b0, b2, 0b01110]
        }
    }
}
