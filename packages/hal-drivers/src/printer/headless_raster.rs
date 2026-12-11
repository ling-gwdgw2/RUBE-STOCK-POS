//! Pure-Rust Headless 203-DPI Monochrome Rasterizer (`headless_raster.rs`)
//!
//! Renders Thai, Lao, and Latin receipt lines directly into a 1-bit monochrome bitmap
//! (`1` = black dot, `0` = white paper) at 203 DPI (`384px` for 58mm or `576px` for 80mm)
//! using:
//! 1. Embedded SIL-OFL TrueType fonts (`Noto Sans Thai`, `Noto Sans Lao`, `Noto Sans Latin`)
//! 2. Pure-Rust OpenType GSUB/GPOS shaping via `rustybuzz` (prevents Thai/Lao floating vowels `สระลอย`)
//! 3. Pure-integer (`i64`) TrueType `glyf`/`loca` quadratic Bezier scanline rasterization
//!    (zero `f32`/`f64`, zero OS font dependency, 100% deterministic for `--headless` & test print).

use rustybuzz::{Face, UnicodeBuffer};
use std::sync::OnceLock;

const FONT_THAI_TTF: &[u8] = include_bytes!("../../assets/fonts/noto-sans-thai.ttf");
const FONT_LAO_TTF: &[u8] = include_bytes!("../../assets/fonts/noto-sans-lao.ttf");
const FONT_LATIN_TTF: &[u8] = include_bytes!("../../assets/fonts/noto-sans-latin.ttf");

const FONT_SIZE_PX: i64 = 20;
const LINE_HEIGHT_PX: u32 = 34;
const BASELINE_OFFSET_PX: i64 = 23;
const SUBPIXEL_SCALE: i64 = 16;
const BEZIER_SUBDIVISIONS: i64 = 6;
const HORIZONTAL_MARGIN_PX: i64 = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FontScript {
    Thai,
    Lao,
    Latin,
}

#[derive(Debug, Clone)]
struct ParsedTtfFont {
    data: &'static [u8],
    units_per_em: i64,
    index_to_loc_format: i16,
    loca_offset: usize,
    loca_len: usize,
    glyf_offset: usize,
    glyf_len: usize,
    num_glyphs: u16,
}

struct FontBundle {
    thai: ParsedTtfFont,
    lao: ParsedTtfFont,
    latin: ParsedTtfFont,
}

static FONT_BUNDLE: OnceLock<FontBundle> = OnceLock::new();

fn font_bundle() -> &'static FontBundle {
    FONT_BUNDLE.get_or_init(|| FontBundle {
        thai: ParsedTtfFont::parse(FONT_THAI_TTF).expect("valid embedded Noto Sans Thai TTF"),
        lao: ParsedTtfFont::parse(FONT_LAO_TTF).expect("valid embedded Noto Sans Lao TTF"),
        latin: ParsedTtfFont::parse(FONT_LATIN_TTF).expect("valid embedded Noto Sans Latin TTF"),
    })
}

#[inline]
fn read_u16_be(data: &[u8], off: usize) -> Option<u16> {
    let b = data.get(off..off + 2)?;
    Some(u16::from_be_bytes([b[0], b[1]]))
}

#[inline]
fn read_i16_be(data: &[u8], off: usize) -> Option<i16> {
    let b = data.get(off..off + 2)?;
    Some(i16::from_be_bytes([b[0], b[1]]))
}

#[inline]
fn read_u32_be(data: &[u8], off: usize) -> Option<u32> {
    let b = data.get(off..off + 4)?;
    Some(u32::from_be_bytes([b[0], b[1], b[2], b[3]]))
}

impl ParsedTtfFont {
    fn parse(data: &'static [u8]) -> Result<Self, String> {
        let num_tables = read_u16_be(data, 4).ok_or("TTF header truncated")? as usize;
        let mut head_off = None;
        let mut loca_entry = None;
        let mut glyf_entry = None;
        let mut maxp_off = None;

        for i in 0..num_tables {
            let rec = 12 + i * 16;
            let tag = data.get(rec..rec + 4).ok_or("TTF table record truncated")?;
            let off = read_u32_be(data, rec + 8).ok_or("TTF offset truncated")? as usize;
            let len = read_u32_be(data, rec + 12).ok_or("TTF length truncated")? as usize;
            match tag {
                b"head" => head_off = Some(off),
                b"loca" => loca_entry = Some((off, len)),
                b"glyf" => glyf_entry = Some((off, len)),
                b"maxp" => maxp_off = Some(off),
                _ => {}
            }
        }

        let head = head_off.ok_or("Missing TTF head table")?;
        let (loca_offset, loca_len) = loca_entry.ok_or("Missing TTF loca table")?;
        let (glyf_offset, glyf_len) = glyf_entry.ok_or("Missing TTF glyf table")?;
        let maxp = maxp_off.ok_or("Missing TTF maxp table")?;

        let units_per_em = read_u16_be(data, head + 18).ok_or("Missing unitsPerEm")? as i64;
        let index_to_loc_format =
            read_i16_be(data, head + 50).ok_or("Missing indexToLocFormat")?;
        let num_glyphs = read_u16_be(data, maxp + 4).ok_or("Missing numGlyphs")?;

        if units_per_em <= 0 {
            return Err("Invalid TTF unitsPerEm".to_string());
        }

        Ok(Self {
            data,
            units_per_em,
            index_to_loc_format,
            loca_offset,
            loca_len,
            glyf_offset,
            glyf_len,
            num_glyphs,
        })
    }

    fn glyph_byte_range(&self, glyph_id: u16) -> Option<(usize, usize)> {
        if glyph_id >= self.num_glyphs {
            return None;
        }
        let gid = glyph_id as usize;
        let (start, end) = if self.index_to_loc_format == 0 {
            let off = self.loca_offset + gid * 2;
            if gid * 2 + 4 > self.loca_len {
                return None;
            }
            let a = (read_u16_be(self.data, off)? as usize) * 2;
            let b = (read_u16_be(self.data, off + 2)? as usize) * 2;
            (a, b)
        } else {
            let off = self.loca_offset + gid * 4;
            if gid * 4 + 8 > self.loca_len {
                return None;
            }
            let a = read_u32_be(self.data, off)? as usize;
            let b = read_u32_be(self.data, off + 4)? as usize;
            (a, b)
        };
        if end <= start || end > self.glyf_len {
            return None;
        }
        Some((self.glyf_offset + start, self.glyf_offset + end))
    }

    /// Extracts closed outline contours (as line segments in font-unit coordinates)
    /// for a simple or composite TrueType glyph, applying optional affine transform (2.14 fixed-point).
    fn extract_edges(
        &self,
        glyph_id: u16,
        edges_out: &mut Vec<EdgeFu>,
        tx: i64,
        ty: i64,
        m00: i64,
        m01: i64,
        m10: i64,
        m11: i64,
        depth: u8,
    ) {
        if depth > 8 {
            return;
        }
        let Some((g_start, g_end)) = self.glyph_byte_range(glyph_id) else {
            return;
        };
        let Some(num_contours) = read_i16_be(self.data, g_start) else {
            return;
        };
        if num_contours == 0 {
            return;
        }

        if num_contours > 0 {
            self.extract_simple_glyph(
                g_start,
                g_end,
                num_contours as usize,
                edges_out,
                tx,
                ty,
                m00,
                m01,
                m10,
                m11,
            );
        } else {
            self.extract_composite_glyph(
                g_start,
                g_end,
                edges_out,
                tx,
                ty,
                m00,
                m01,
                m10,
                m11,
                depth + 1,
            );
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn extract_simple_glyph(
        &self,
        g_start: usize,
        g_end: usize,
        num_contours: usize,
        edges_out: &mut Vec<EdgeFu>,
        tx: i64,
        ty: i64,
        m00: i64,
        m01: i64,
        m10: i64,
        m11: i64,
    ) {
        let mut cursor = g_start + 10;
        let mut end_pts = Vec::with_capacity(num_contours);
        for _ in 0..num_contours {
            let Some(ep) = read_u16_be(self.data, cursor) else {
                return;
            };
            end_pts.push(ep as usize);
            cursor += 2;
        }
        let Some(&last_pt) = end_pts.last() else {
            return;
        };
        let num_points = last_pt + 1;
        let Some(instr_len) = read_u16_be(self.data, cursor) else {
            return;
        };
        cursor += 2 + instr_len as usize;
        if cursor > g_end {
            return;
        }

        let mut flags = Vec::with_capacity(num_points);
        while flags.len() < num_points {
            let Some(&f) = self.data.get(cursor) else {
                return;
            };
            cursor += 1;
            flags.push(f);
            if (f & 0x08) != 0 {
                let Some(&rep) = self.data.get(cursor) else {
                    return;
                };
                cursor += 1;
                for _ in 0..rep {
                    if flags.len() < num_points {
                        flags.push(f);
                    }
                }
            }
        }

        let mut xs = Vec::with_capacity(num_points);
        let mut cur_x: i64 = 0;
        for &f in &flags {
            let x_short = (f & 0x02) != 0;
            let x_same_or_pos = (f & 0x10) != 0;
            let dx: i64 = if x_short {
                let Some(&b) = self.data.get(cursor) else {
                    return;
                };
                cursor += 1;
                if x_same_or_pos { b as i64 } else { -(b as i64) }
            } else if x_same_or_pos {
                0
            } else {
                let Some(v) = read_i16_be(self.data, cursor) else {
                    return;
                };
                cursor += 2;
                v as i64
            };
            cur_x += dx;
            xs.push(cur_x);
        }

        let mut ys = Vec::with_capacity(num_points);
        let mut cur_y: i64 = 0;
        for &f in &flags {
            let y_short = (f & 0x04) != 0;
            let y_same_or_pos = (f & 0x20) != 0;
            let dy: i64 = if y_short {
                let Some(&b) = self.data.get(cursor) else {
                    return;
                };
                cursor += 1;
                if y_same_or_pos { b as i64 } else { -(b as i64) }
            } else if y_same_or_pos {
                0
            } else {
                let Some(v) = read_i16_be(self.data, cursor) else {
                    return;
                };
                cursor += 2;
                v as i64
            };
            cur_y += dy;
            ys.push(cur_y);
        }

        let transform = |x: i64, y: i64| -> (i64, i64) {
            let nx = ((m00 * x + m01 * y) >> 14) + tx;
            let ny = ((m10 * x + m11 * y) >> 14) + ty;
            (nx, ny)
        };

        let mut contour_start = 0usize;
        for &contour_end in &end_pts {
            if contour_end < contour_start || contour_end >= num_points {
                break;
            }
            let pts_count = contour_end - contour_start + 1;
            if pts_count >= 2 {
                // Build explicit contour starting on an on-curve point
                let mut pts: Vec<(i64, i64, bool)> = Vec::with_capacity(pts_count + 2);
                for idx in contour_start..=contour_end {
                    let (px, py) = transform(xs[idx], ys[idx]);
                    pts.push((px, py, (flags[idx] & 0x01) != 0));
                }

                // Determine starting on-curve point
                let first_on = pts.iter().position(|p| p.2);
                let (start_pt, ordered_indices): ((i64, i64), Vec<usize>) =
                    if let Some(first_idx) = first_on {
                        let mut idxs = Vec::with_capacity(pts.len());
                        for k in 1..=pts.len() {
                            idxs.push((first_idx + k) % pts.len());
                        }
                        ((pts[first_idx].0, pts[first_idx].1), idxs)
                    } else {
                        // All points off-curve: start at midpoint between last and first
                        let last = pts[pts.len() - 1];
                        let first = pts[0];
                        let mid = ((last.0 + first.0) / 2, (last.1 + first.1) / 2);
                        let idxs: Vec<usize> = (0..pts.len()).collect();
                        (mid, idxs)
                    };

                let mut prev = start_pt;
                let mut pending_ctrl: Option<(i64, i64)> = None;

                for idx in ordered_indices {
                    let (px, py, on_curve) = pts[idx];
                    if on_curve {
                        if let Some(ctrl) = pending_ctrl.take() {
                            push_quad_bezier_edges(prev, ctrl, (px, py), edges_out);
                        } else {
                            push_line_edge(prev, (px, py), edges_out);
                        }
                        prev = (px, py);
                    } else if let Some(ctrl) = pending_ctrl {
                        // Two consecutive off-curve points -> implied on-curve midpoint
                        let mid = ((ctrl.0 + px) / 2, (ctrl.1 + py) / 2);
                        push_quad_bezier_edges(prev, ctrl, mid, edges_out);
                        prev = mid;
                        pending_ctrl = Some((px, py));
                    } else {
                        pending_ctrl = Some((px, py));
                    }
                }
                if let Some(ctrl) = pending_ctrl {
                    push_quad_bezier_edges(prev, ctrl, start_pt, edges_out);
                } else if prev != start_pt {
                    push_line_edge(prev, start_pt, edges_out);
                }
            }
            contour_start = contour_end + 1;
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn extract_composite_glyph(
        &self,
        g_start: usize,
        g_end: usize,
        edges_out: &mut Vec<EdgeFu>,
        parent_tx: i64,
        parent_ty: i64,
        pm00: i64,
        pm01: i64,
        pm10: i64,
        pm11: i64,
        depth: u8,
    ) {
        const ARG_1_AND_2_ARE_WORDS: u16 = 0x0001;
        const ARGS_ARE_XY_VALUES: u16 = 0x0002;
        const WE_HAVE_A_SCALE: u16 = 0x0008;
        const MORE_COMPONENTS: u16 = 0x0020;
        const WE_HAVE_AN_X_AND_Y_SCALE: u16 = 0x0040;
        const WE_HAVE_A_TWO_BY_TWO: u16 = 0x0080;

        let mut cursor = g_start + 10;
        loop {
            if cursor + 4 > g_end {
                break;
            }
            let Some(flags) = read_u16_be(self.data, cursor) else {
                break;
            };
            let Some(comp_gid) = read_u16_be(self.data, cursor + 2) else {
                break;
            };
            cursor += 4;

            let (arg1, arg2): (i64, i64) = if (flags & ARG_1_AND_2_ARE_WORDS) != 0 {
                let Some(a) = read_i16_be(self.data, cursor) else {
                    break;
                };
                let Some(b) = read_i16_be(self.data, cursor + 2) else {
                    break;
                };
                cursor += 4;
                (a as i64, b as i64)
            } else {
                let Some(&a) = self.data.get(cursor) else {
                    break;
                };
                let Some(&b) = self.data.get(cursor + 1) else {
                    break;
                };
                cursor += 2;
                (a as i8 as i64, b as i8 as i64)
            };

            let (dx, dy) = if (flags & ARGS_ARE_XY_VALUES) != 0 {
                (arg1, arg2)
            } else {
                (0, 0)
            };

            let (mut cm00, mut cm01, mut cm10, mut cm11) = (16384i64, 0i64, 0i64, 16384i64);
            if (flags & WE_HAVE_A_SCALE) != 0 {
                let Some(s) = read_i16_be(self.data, cursor) else {
                    break;
                };
                cursor += 2;
                cm00 = s as i64;
                cm11 = s as i64;
            } else if (flags & WE_HAVE_AN_X_AND_Y_SCALE) != 0 {
                let Some(sx) = read_i16_be(self.data, cursor) else {
                    break;
                };
                let Some(sy) = read_i16_be(self.data, cursor + 2) else {
                    break;
                };
                cursor += 4;
                cm00 = sx as i64;
                cm11 = sy as i64;
            } else if (flags & WE_HAVE_A_TWO_BY_TWO) != 0 {
                let Some(a) = read_i16_be(self.data, cursor) else {
                    break;
                };
                let Some(b) = read_i16_be(self.data, cursor + 2) else {
                    break;
                };
                let Some(c) = read_i16_be(self.data, cursor + 4) else {
                    break;
                };
                let Some(d) = read_i16_be(self.data, cursor + 6) else {
                    break;
                };
                cursor += 8;
                cm00 = a as i64;
                cm01 = b as i64;
                cm10 = c as i64;
                cm11 = d as i64;
            }

            let nm00 = (pm00 * cm00 + pm01 * cm10) >> 14;
            let nm01 = (pm00 * cm01 + pm01 * cm11) >> 14;
            let nm10 = (pm10 * cm00 + pm11 * cm10) >> 14;
            let nm11 = (pm10 * cm01 + pm11 * cm11) >> 14;
            let ntx = ((pm00 * dx + pm01 * dy) >> 14) + parent_tx;
            let nty = ((pm10 * dx + pm11 * dy) >> 14) + parent_ty;

            self.extract_edges(comp_gid, edges_out, ntx, nty, nm00, nm01, nm10, nm11, depth);

            if (flags & MORE_COMPONENTS) == 0 {
                break;
            }
        }
    }
}

#[derive(Debug, Clone, Copy)]
struct EdgeFu {
    x0: i64,
    y0: i64,
    x1: i64,
    y1: i64,
}

#[inline]
fn push_line_edge(p0: (i64, i64), p1: (i64, i64), out: &mut Vec<EdgeFu>) {
    if p0.1 != p1.1 {
        out.push(EdgeFu {
            x0: p0.0,
            y0: p0.1,
            x1: p1.0,
            y1: p1.1,
        });
    }
}

fn push_quad_bezier_edges(p0: (i64, i64), ctrl: (i64, i64), p2: (i64, i64), out: &mut Vec<EdgeFu>) {
    let n = BEZIER_SUBDIVISIONS;
    let denom = n * n;
    let mut prev = p0;
    for step in 1..=n {
        let u = n - step;
        let w0 = u * u;
        let w1 = 2 * u * step;
        let w2 = step * step;
        let nx = (w0 * p0.0 + w1 * ctrl.0 + w2 * p2.0) / denom;
        let ny = (w0 * p0.1 + w1 * ctrl.1 + w2 * p2.1) / denom;
        push_line_edge(prev, (nx, ny), out);
        prev = (nx, ny);
    }
}

#[derive(Debug, Clone, Copy)]
struct PositionedGlyph {
    script: FontScript,
    glyph_id: u16,
    x_sub: i64,
    y_sub: i64,
    fallback_char: Option<char>,
}

#[derive(Debug, Clone)]
struct ShapedLine {
    glyphs: Vec<PositionedGlyph>,
    width_sub: i64,
}

fn classify_char_script(ch: char) -> Option<FontScript> {
    match ch {
        '\u{0E00}'..='\u{0E7F}' => Some(FontScript::Thai),
        '\u{0E80}'..='\u{0EFF}' | '\u{20AD}' => Some(FontScript::Lao),
        ' ' => None,
        _ => Some(FontScript::Latin),
    }
}

fn segment_script_runs(text: &str) -> Vec<(FontScript, String)> {
    let mut runs: Vec<(FontScript, String)> = Vec::new();
    let mut cur_script: Option<FontScript> = None;
    let mut cur_buf = String::new();

    for ch in text.chars() {
        let next_script = classify_char_script(ch).unwrap_or_else(|| cur_script.unwrap_or(FontScript::Latin));
        match cur_script {
            Some(s) if s == next_script => cur_buf.push(ch),
            Some(s) => {
                if !cur_buf.is_empty() {
                    runs.push((s, std::mem::take(&mut cur_buf)));
                }
                cur_script = Some(next_script);
                cur_buf.push(ch);
            }
            None => {
                cur_script = Some(next_script);
                cur_buf.push(ch);
            }
        }
    }
    if let Some(s) = cur_script {
        if !cur_buf.is_empty() {
            runs.push((s, cur_buf));
        }
    }
    runs
}

fn shape_text_to_line(text: &str, bundle: &FontBundle) -> ShapedLine {
    let mut glyphs = Vec::new();
    let mut pen_x_sub: i64 = 0;

    for (script, run_text) in segment_script_runs(text) {
        let font = match script {
            FontScript::Thai => &bundle.thai,
            FontScript::Lao => &bundle.lao,
            FontScript::Latin => &bundle.latin,
        };
        let Some(face) = Face::from_slice(font.data, 0) else {
            continue;
        };
        let mut buf = UnicodeBuffer::new();
        buf.push_str(&run_text);
        let output = rustybuzz::shape(&face, &[], buf);
        let infos = output.glyph_infos();
        let positions = output.glyph_positions();
        let upem = font.units_per_em;

        for (info, pos) in infos.iter().zip(positions.iter()) {
            let gid = info.glyph_id as u16;
            let x_off_sub = (pos.x_offset as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE) / upem;
            let y_off_sub = (pos.y_offset as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE) / upem;
            let x_adv_sub = (pos.x_advance as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE) / upem;

            // If a symbol (such as ₭ or rare punctuation) isn't present in this font subset (gid == 0),
            // attempt Latin font lookup before falling back to compact ASCII stroke.
            if gid == 0 {
                let cluster_ch = run_text
                    .get(info.cluster as usize..)
                    .and_then(|s| s.chars().next());
                if let Some(ch) = cluster_ch {
                    if ch == ' ' {
                        pen_x_sub += (FONT_SIZE_PX * SUBPIXEL_SCALE) / 3;
                        continue;
                    }
                    if script != FontScript::Latin {
                        if let Some(latin_face) = Face::from_slice(bundle.latin.data, 0) {
                            let mut lbuf = UnicodeBuffer::new();
                            let s = ch.to_string();
                            lbuf.push_str(&s);
                            let lout = rustybuzz::shape(&latin_face, &[], lbuf);
                            if let (Some(li), Some(lp)) = (
                                lout.glyph_infos().first(),
                                lout.glyph_positions().first(),
                            ) {
                                if li.glyph_id != 0 {
                                    let l_upem = bundle.latin.units_per_em;
                                    let lx_off =
                                        (lp.x_offset as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE)
                                            / l_upem;
                                    let ly_off =
                                        (lp.y_offset as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE)
                                            / l_upem;
                                    let lx_adv =
                                        (lp.x_advance as i64 * FONT_SIZE_PX * SUBPIXEL_SCALE)
                                            / l_upem;
                                    glyphs.push(PositionedGlyph {
                                        script: FontScript::Latin,
                                        glyph_id: li.glyph_id as u16,
                                        x_sub: pen_x_sub + lx_off,
                                        y_sub: ly_off,
                                        fallback_char: None,
                                    });
                                    pen_x_sub += lx_adv;
                                    continue;
                                }
                            }
                        }
                    }
                    glyphs.push(PositionedGlyph {
                        script: FontScript::Latin,
                        glyph_id: 0,
                        x_sub: pen_x_sub,
                        y_sub: 0,
                        fallback_char: Some(ch),
                    });
                    pen_x_sub += 10 * SUBPIXEL_SCALE;
                    continue;
                }
            }

            glyphs.push(PositionedGlyph {
                script,
                glyph_id: gid,
                x_sub: pen_x_sub + x_off_sub,
                y_sub: y_off_sub,
                fallback_char: None,
            });
            pen_x_sub += x_adv_sub;
        }
    }

    ShapedLine {
        glyphs,
        width_sub: pen_x_sub,
    }
}

fn is_combining_mark(ch: char) -> bool {
    matches!(
        ch,
        '\u{0E31}'
            | '\u{0E33}'
            | '\u{0E34}'..='\u{0E3A}'
            | '\u{0E47}'..='\u{0E4E}'
            | '\u{0EB1}'
            | '\u{0EB3}'
            | '\u{0EB4}'..='\u{0EBC}'
            | '\u{0EC8}'..='\u{0ECD}'
    )
}

/// Splits text into grapheme clusters (keeping Thai/Lao combining vowels & tone marks
/// attached to their base consonant) so line wrapping never separates marks from base glyphs.
fn split_grapheme_clusters(text: &str) -> Vec<String> {
    let mut clusters: Vec<String> = Vec::new();
    for ch in text.chars() {
        if is_combining_mark(ch) {
            if let Some(last) = clusters.last_mut() {
                last.push(ch);
                continue;
            }
        }
        clusters.push(ch.to_string());
    }
    clusters
}

/// Wraps an input receipt line so its shaped width fits within `max_width_sub`,
/// preferring whitespace boundaries and falling back to grapheme-cluster breaks.
fn wrap_text_to_shaped_lines(text: &str, max_width_sub: i64, bundle: &FontBundle) -> Vec<ShapedLine> {
    if text.is_empty() {
        return vec![ShapedLine {
            glyphs: Vec::new(),
            width_sub: 0,
        }];
    }
    let full = shape_text_to_line(text, bundle);
    if full.width_sub <= max_width_sub {
        return vec![full];
    }

    let mut out = Vec::new();
    let mut current = String::new();
    for token in text.split_inclusive(' ') {
        let candidate = if current.is_empty() {
            token.to_string()
        } else {
            format!("{current}{token}")
        };
        if shape_text_to_line(candidate.trim_end(), bundle).width_sub <= max_width_sub {
            current = candidate;
            continue;
        }
        if !current.is_empty() {
            out.push(shape_text_to_line(current.trim_end(), bundle));
            current.clear();
        }
        let clean_token = token.trim_end();
        if shape_text_to_line(clean_token, bundle).width_sub <= max_width_sub {
            current = token.to_string();
        } else {
            // Single long word/Thai/Lao phrase without spaces -> wrap by grapheme cluster
            for cluster in split_grapheme_clusters(clean_token) {
                let next_cand = format!("{current}{cluster}");
                if !current.is_empty()
                    && shape_text_to_line(&next_cand, bundle).width_sub > max_width_sub
                {
                    out.push(shape_text_to_line(&current, bundle));
                    current = cluster;
                } else {
                    current = next_cand;
                }
            }
            if token.ends_with(' ') && !current.is_empty() {
                current.push(' ');
            }
        }
    }
    if !current.trim_end().is_empty() {
        out.push(shape_text_to_line(current.trim_end(), bundle));
    }
    if out.is_empty() {
        out.push(full);
    }
    out
}

#[derive(Debug, Clone, Copy)]
struct SubpixelEdge {
    x0: i64,
    y0: i64,
    x1: i64,
    y1: i64,
}

#[allow(clippy::too_many_arguments)]
fn rasterize_glyph_into_bitmap(
    bitmap: &mut [u8],
    width_px: usize,
    width_bytes: usize,
    total_height_px: usize,
    font: &ParsedTtfFont,
    glyph_id: u16,
    origin_x_sub: i64,
    baseline_y_sub: i64,
) {
    let mut fu_edges = Vec::new();
    font.extract_edges(glyph_id, &mut fu_edges, 0, 0, 16384, 0, 0, 16384, 0);
    if fu_edges.is_empty() {
        return;
    }

    let upem = font.units_per_em;
    let scale_num = FONT_SIZE_PX * SUBPIXEL_SCALE;

    let mut min_y_sub = i64::MAX;
    let mut max_y_sub = i64::MIN;
    let mut sub_edges = Vec::with_capacity(fu_edges.len());

    for e in fu_edges {
        let sx0 = origin_x_sub + (e.x0 * scale_num) / upem;
        let sy0 = baseline_y_sub - (e.y0 * scale_num) / upem;
        let sx1 = origin_x_sub + (e.x1 * scale_num) / upem;
        let sy1 = baseline_y_sub - (e.y1 * scale_num) / upem;
        if sy0 == sy1 {
            continue;
        }
        min_y_sub = min_y_sub.min(sy0.min(sy1));
        max_y_sub = max_y_sub.max(sy0.max(sy1));
        sub_edges.push(SubpixelEdge {
            x0: sx0,
            y0: sy0,
            x1: sx1,
            y1: sy1,
        });
    }
    if sub_edges.is_empty() {
        return;
    }

    let row_start = (min_y_sub.div_euclid(SUBPIXEL_SCALE)).max(0) as usize;
    let row_end = ((max_y_sub.div_euclid(SUBPIXEL_SCALE)) + 1)
        .min(total_height_px as i64)
        .max(0) as usize;
    if row_start >= row_end {
        return;
    }

    let mut crossings: Vec<(i64, i32)> = Vec::with_capacity(16);
    for py in row_start..row_end {
        let sample_y = (py as i64) * SUBPIXEL_SCALE + (SUBPIXEL_SCALE / 2);
        crossings.clear();
        for e in &sub_edges {
            if e.y0 <= sample_y && e.y1 > sample_y {
                let x = e.x0 + ((sample_y - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0);
                crossings.push((x, 1));
            } else if e.y1 <= sample_y && e.y0 > sample_y {
                let x = e.x0 + ((sample_y - e.y0) * (e.x1 - e.x0)) / (e.y1 - e.y0);
                crossings.push((x, -1));
            }
        }
        if crossings.is_empty() {
            continue;
        }
        crossings.sort_unstable_by_key(|&(x, _)| x);

        let mut winding: i32 = 0;
        let mut span_start_x: i64 = 0;
        for &(cx, dir) in &crossings {
            let prev_w = winding;
            winding += dir;
            if prev_w == 0 && winding != 0 {
                span_start_x = cx;
            } else if prev_w != 0 && winding == 0 {
                // Fill pixels whose horizontal centers fall inside [span_start_x, cx)
                let px_start = ((span_start_x + SUBPIXEL_SCALE / 2 - 1)
                    .div_euclid(SUBPIXEL_SCALE))
                .max(0) as usize;
                let px_end = ((cx + SUBPIXEL_SCALE / 2)
                    .div_euclid(SUBPIXEL_SCALE))
                .min(width_px as i64)
                .max(0) as usize;
                for px in px_start..px_end {
                    set_pixel(bitmap, width_bytes, px, py);
                }
            }
        }
    }
}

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
    if lines.is_empty() {
        return Ok((Vec::new(), 0));
    }

    let bundle = font_bundle();
    let width_bytes = (width_px / 8) as usize;
    let max_content_width_sub = ((width_px as i64) - 2 * HORIZONTAL_MARGIN_PX) * SUBPIXEL_SCALE;

    enum LayoutRow {
        Gap(u32),
        Separator,
        Text(ShapedLine),
    }

    let mut rows: Vec<LayoutRow> = Vec::with_capacity(lines.len() + 4);
    for (idx, line) in lines.iter().enumerate() {
        if section_gap_before_line_idx == Some(idx) {
            rows.push(LayoutRow::Gap(24));
        }
        let is_separator = !line.is_empty() && line.bytes().all(|b| b == b'-' || b == b'=');
        if is_separator {
            rows.push(LayoutRow::Separator);
        } else {
            for shaped in wrap_text_to_shaped_lines(line, max_content_width_sub, bundle) {
                rows.push(LayoutRow::Text(shaped));
            }
        }
    }

    let total_height_px: u32 = rows
        .iter()
        .map(|r| match r {
            LayoutRow::Gap(dots) => *dots,
            LayoutRow::Separator => 14,
            LayoutRow::Text(_) => LINE_HEIGHT_PX,
        })
        .sum();

    if total_height_px == 0 {
        return Ok((Vec::new(), 0));
    }

    let mut bitmap = vec![0u8; width_bytes * (total_height_px as usize)];
    let mut current_y: u32 = 0;

    for row in rows {
        match row {
            LayoutRow::Gap(dots) => {
                current_y += dots;
            }
            LayoutRow::Separator => {
                let row_y = (current_y + 7) as usize;
                let row_start = row_y * width_bytes;
                for b in 1..width_bytes.saturating_sub(1) {
                    bitmap[row_start + b] = 0b1110_1110;
                }
                current_y += 14;
            }
            LayoutRow::Text(shaped) => {
                let origin_x_base_sub = HORIZONTAL_MARGIN_PX * SUBPIXEL_SCALE;
                let baseline_y_base_sub = ((current_y as i64) + BASELINE_OFFSET_PX) * SUBPIXEL_SCALE;
                for g in shaped.glyphs {
                    if let Some(ch) = g.fallback_char {
                        let px_x = ((origin_x_base_sub + g.x_sub) / SUBPIXEL_SCALE).max(0) as usize;
                        draw_ascii_fallback_glyph(
                            &mut bitmap,
                            width_bytes,
                            px_x,
                            (current_y + 10) as usize,
                            ch,
                        );
                        continue;
                    }
                    let font = match g.script {
                        FontScript::Thai => &bundle.thai,
                        FontScript::Lao => &bundle.lao,
                        FontScript::Latin => &bundle.latin,
                    };
                    rasterize_glyph_into_bitmap(
                        &mut bitmap,
                        width_px as usize,
                        width_bytes,
                        total_height_px as usize,
                        font,
                        g.glyph_id,
                        origin_x_base_sub + g.x_sub,
                        baseline_y_base_sub - g.y_sub,
                    );
                }
                current_y += LINE_HEIGHT_PX;
            }
        }
    }

    Ok((bitmap, total_height_px))
}

#[inline]
fn set_pixel(bitmap: &mut [u8], width_bytes: usize, x: usize, y: usize) {
    let byte_idx = y * width_bytes + (x / 8);
    if byte_idx < bitmap.len() {
        bitmap[byte_idx] |= 0x80 >> (x % 8);
    }
}

fn draw_ascii_fallback_glyph(
    bitmap: &mut [u8],
    width_bytes: usize,
    x0: usize,
    y0: usize,
    ch: char,
) {
    // Used ONLY for symbols outside embedded Latin/Thai/Lao subsets (e.g. U+20AD Kip sign '₭')
    let pattern: [u8; 7] = match ch {
        '₭' => [
            0b10010, 0b10100, 0b11000, 0b11111, 0b11000, 0b10100, 0b10010,
        ],
        '฿' => [
            0b01100, 0b11110, 0b10101, 0b11110, 0b10101, 0b11110, 0b01100,
        ],
        _ => [
            0b01110, 0b10001, 0b00010, 0b00100, 0b00100, 0b00000, 0b00100,
        ],
    };
    for (row_i, &bits5) in pattern.iter().enumerate() {
        let py = y0 + row_i * 2;
        for col_i in 0..5usize {
            if (bits5 & (1 << (4 - col_i))) != 0 {
                set_pixel(bitmap, width_bytes, x0 + col_i, py);
                set_pixel(bitmap, width_bytes, x0 + col_i, py + 1);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn count_black_dots(bitmap: &[u8]) -> u32 {
        bitmap.iter().map(|b| b.count_ones()).sum()
    }

    #[test]
    fn test_headless_thai_lao_opentype_shaping_and_wrapping() {
        // 1. Multi-tier Thai ('ปุ๋ย', 'น้ำ') & Lao ('ຜູ້', 'ທົດສອບເຄື່ອງພິມ') render real TrueType glyphs
        let lines = vec![
            "ทดสอบเครื่องพิมพ์ความร้อน 203-DPI / ທົດສອບເຄື່ອງພິມ".to_string(),
            "ปุ๋ยน้ำผู้ ຜູ້ກຸ້ງ ฿125.00 / 35,000 ₭".to_string(),
            "------------------------------------------------".to_string(),
        ];
        let (bmp_80, h_80) = render_headless_text_lines_to_1bit_bitmap(&lines, 576, Some(2))
            .expect("render 80mm headless bitmap");
        assert!(h_80 >= LINE_HEIGHT_PX * 2 + 24);
        assert_eq!(bmp_80.len(), (576 / 8) * (h_80 as usize));
        let black_80 = count_black_dots(&bmp_80);
        assert!(
            black_80 > 800,
            "Expected crisp TrueType Thai/Lao dots (>800), got {black_80}"
        );

        // 2. Verify Thai combining mark attachment ('ปุ๋ย' width MUST be much narrower than 4 independent cells)
        let bundle = font_bundle();
        let pui = shape_text_to_line("ปุ๋ย", bundle);
        let four_base = shape_text_to_line("ปปปป", bundle);
        assert!(
            pui.width_sub < four_base.width_sub,
            "Thai combining vowels/tones in 'ปุ๋ย' must stack over base consonant rather than advancing as separate boxes ({} vs {})",
            pui.width_sub,
            four_base.width_sub
        );

        // 3. Verify Lao combining mark attachment ('ຜູ້' width MUST be narrower than 3 base consonants)
        let lao_phoo = shape_text_to_line("ຜູ້", bundle);
        let lao_three = shape_text_to_line("ຜຜຜ", bundle);
        assert!(
            lao_phoo.width_sub < lao_three.width_sub,
            "Lao combining marks in 'ຜູ້' must stack over base consonant ({} vs {})",
            lao_phoo.width_sub,
            lao_three.width_sub
        );

        // 4. Verify narrow 58mm width wraps long Thai/Lao line into multiple rows rather than clipping
        let (bmp_58, h_58) = render_headless_text_lines_to_1bit_bitmap(
            &["ทดสอบเครื่องพิมพ์ความร้อน 203-DPI / ທົດສອບເຄື່ອງພິມ 58mm".to_string()],
            384,
            None,
        )
        .expect("render 58mm wrapped");
        assert!(
            h_58 >= LINE_HEIGHT_PX * 2,
            "Long line on 58mm must wrap to >= 2 rows, got height {h_58}"
        );
        assert!(count_black_dots(&bmp_58) > 400);
    }
}
