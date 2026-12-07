//! Token-Based Brand Studio & Offline Integer WCAG Contrast Engine (`guest_brand_theme.rs`)
//!
//! Uses a precomputed 256-entry sRGB linear micro-unit lookup table so WCAG 2.1 contrast
//! ratios are evaluated with 100% deterministic `i128` integer math (zero `f32`/`f64`).

use crate::fixed_point::round_div_i128;
use crate::ipc_commands::GuestMenuBadgeId;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestThemePresetId {
    EmeraldBistro,
    EditorialTrattoria,
    MidnightOmakase,
    NordicMatcha,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestLayoutPresetId {
    QuickGrid,
    EditorialShowcase,
    TastingList,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestFontPairingId {
    ModernClean,
    EditorialDisplay,
    LuxurySerif,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestCornerRadiusId {
    Sharp,
    Soft,
    Rounded,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum GuestColorScheme {
    Light,
    Dark,
}

pub const GUEST_MENU_BADGE_IDS: &[GuestMenuBadgeId] = &[
    GuestMenuBadgeId::Signature,
    GuestMenuBadgeId::ChefPick,
    GuestMenuBadgeId::Spicy,
    GuestMenuBadgeId::Vegetarian,
    GuestMenuBadgeId::Vegan,
    GuestMenuBadgeId::GlutenFree,
];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestBrandThemeConfigDto {
    pub theme_preset: GuestThemePresetId,
    pub layout_preset: GuestLayoutPresetId,
    pub font_pairing: GuestFontPairingId,
    pub corner_radius: GuestCornerRadiusId,
    pub custom_accent_hex: Option<String>,
    pub hero_tagline: String,
    pub logo_image_file: Option<String>,
    pub hero_image_file: Option<String>,
    pub show_dish_numbers: bool,
    pub method_highlights: Vec<String>,
}

impl Default for GuestBrandThemeConfigDto {
    fn default() -> Self {
        Self {
            theme_preset: GuestThemePresetId::EmeraldBistro,
            layout_preset: GuestLayoutPresetId::QuickGrid,
            font_pairing: GuestFontPairingId::ModernClean,
            corner_radius: GuestCornerRadiusId::Soft,
            custom_accent_hex: None,
            hero_tagline: String::new(),
            logo_image_file: None,
            hero_image_file: None,
            show_dish_numbers: true,
            method_highlights: Vec::new(),
        }
    }
}

fn serialize_border_width_tenths<S: Serializer>(tenths: &u32, s: S) -> Result<S::Ok, S::Error> {
    if tenths % 10 == 0 {
        s.serialize_u32(tenths / 10)
    } else {
        let formatted = format!("{}.{}", tenths / 10, tenths % 10);
        let num: serde_json::Number = formatted
            .parse()
            .map_err(serde::ser::Error::custom)?;
        num.serialize(s)
    }
}

fn deserialize_border_width_tenths<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let val = serde_json::Value::deserialize(d)?;
    if let Some(n) = val.as_u64() {
        return Ok((n as u32).saturating_mul(10));
    }
    if let Some(num) = val.as_number() {
        let s = num.to_string();
        if let Some((whole, frac)) = s.split_once('.') {
            let w: u32 = whole.parse().unwrap_or(1);
            let f: u32 = frac.chars().next().and_then(|c| c.to_digit(10)).unwrap_or(0);
            return Ok(w.saturating_mul(10).saturating_add(f));
        }
    }
    Ok(10)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GuestResolvedPaletteDto {
    pub preset: GuestThemePresetId,
    pub color_scheme: GuestColorScheme,
    pub canvas: String,
    pub surface1: String,
    pub surface2: String,
    pub ink: String,
    pub ink_soft: String,
    pub ink_muted: String,
    pub hairline: String,
    pub accent: String,
    pub accent_hover: String,
    pub accent_ink: String,
    pub accent_text: String,
    pub accent_soft: String,
    pub badge_bg: String,
    pub badge_ink: String,
    pub ok: String,
    pub ok_soft: String,
    pub ok_border: String,
    pub warn: String,
    pub warn_soft: String,
    pub warn_border: String,
    pub danger: String,
    pub danger_soft: String,
    pub danger_border: String,
    pub theme_color: String,
    #[serde(
        rename = "borderWidthPx",
        serialize_with = "serialize_border_width_tenths",
        deserialize_with = "deserialize_border_width_tenths"
    )]
    pub border_width_tenths_px: u32,
    pub card_radius_px: u32,
    pub button_radius_px: u32,
    pub button_contrast_ratio_x100: i64,
    pub text_contrast_ratio_x100: i64,
}

const SRGB_LINEAR_MICRO: [i64; 256] = [
    0, 304, 607, 911, 1214, 1518, 1821, 2125, 2428, 2732, 3035, 3347, 3677, 4025, 4391, 4777,
    5182, 5605, 6049, 6512, 6995, 7499, 8023, 8568, 9134, 9721, 10330, 10960, 11612, 12286, 12983,
    13702, 14444, 15209, 15996, 16807, 17642, 18500, 19382, 20289, 21219, 22174, 23153, 24158,
    25187, 26241, 27321, 28426, 29557, 30713, 31896, 33105, 34340, 35601, 36889, 38204, 39546,
    40915, 42311, 43735, 45186, 46665, 48172, 49707, 51269, 52861, 54480, 56128, 57805, 59511,
    61246, 63010, 64803, 66626, 68478, 70360, 72272, 74214, 76185, 78187, 80220, 82283, 84376,
    86500, 88656, 90842, 93059, 95307, 97587, 99899, 102242, 104616, 107023, 109462, 111932,
    114435, 116971, 119538, 122139, 124772, 127438, 130136, 132868, 135633, 138432, 141263,
    144128, 147027, 149960, 152926, 155926, 158961, 162029, 165132, 168269, 171441, 174647,
    177888, 181164, 184475, 187821, 191202, 194618, 198069, 201556, 205079, 208637, 212231,
    215861, 219526, 223228, 226966, 230740, 234551, 238398, 242281, 246201, 250158, 254152,
    258183, 262251, 266356, 270498, 274677, 278894, 283149, 287441, 291771, 296138, 300544,
    304987, 309469, 313989, 318547, 323143, 327778, 332452, 337164, 341914, 346704, 351533,
    356400, 361307, 366253, 371238, 376262, 381326, 386429, 391572, 396755, 401978, 407240,
    412543, 417885, 423268, 428690, 434154, 439657, 445201, 450786, 456411, 462077, 467784,
    473531, 479320, 485150, 491021, 496933, 502886, 508881, 514918, 520996, 527115, 533276,
    539479, 545724, 552011, 558340, 564712, 571125, 577580, 584078, 590619, 597202, 603827,
    610496, 617207, 623960, 630757, 637597, 644480, 651406, 658375, 665387, 672443, 679542,
    686685, 693872, 701102, 708376, 715694, 723055, 730461, 737910, 745404, 752942, 760525,
    768151, 775822, 783538, 791298, 799103, 806952, 814847, 822786, 830770, 838799, 846873,
    854993, 863157, 871367, 879622, 887923, 896269, 904661, 913099, 921582, 930111, 938686,
    947307, 955973, 964686, 973445, 982251, 991102, 1000000,
];

pub fn normalize_hex_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim().to_ascii_uppercase();
    if trimmed.len() == 7
        && trimmed.starts_with('#')
        && trimmed.as_bytes()[1..].iter().all(u8::is_ascii_hexdigit)
    {
        Some(trimmed)
    } else {
        None
    }
}

fn parse_hex_rgb_tuple(hex: &str) -> (i64, i64, i64) {
    let clean = normalize_hex_color(hex).unwrap_or_else(|| "#000000".to_string());
    let r = i64::from_str_radix(&clean[1..3], 16).unwrap_or(0);
    let g = i64::from_str_radix(&clean[3..5], 16).unwrap_or(0);
    let b = i64::from_str_radix(&clean[5..7], 16).unwrap_or(0);
    (r, g, b)
}

fn rgb_tuple_to_hex(r: i64, g: i64, b: i64) -> String {
    let r_u = r.clamp(0, 255) as u8;
    let g_u = g.clamp(0, 255) as u8;
    let b_u = b.clamp(0, 255) as u8;
    format!("#{r_u:02X}{g_u:02X}{b_u:02X}")
}

pub fn mix_hex_colors(hex_a: &str, hex_b: &str, weight_a_percent: i64) -> String {
    let w_a = weight_a_percent.clamp(0, 100) as i128;
    let w_b = 100 - w_a;
    let (ra, ga, ba) = parse_hex_rgb_tuple(hex_a);
    let (rb, gb, bb) = parse_hex_rgb_tuple(hex_b);
    let r = round_div_i128((ra as i128) * w_a + (rb as i128) * w_b, 100).unwrap_or(0) as i64;
    let g = round_div_i128((ga as i128) * w_a + (gb as i128) * w_b, 100).unwrap_or(0) as i64;
    let b = round_div_i128((ba as i128) * w_a + (bb as i128) * w_b, 100).unwrap_or(0) as i64;
    rgb_tuple_to_hex(r, g, b)
}

pub fn compute_relative_luminance_micro(hex: &str) -> i64 {
    let (r, g, b) = parse_hex_rgb_tuple(hex);
    let lr = SRGB_LINEAR_MICRO[r.clamp(0, 255) as usize] as i128;
    let lg = SRGB_LINEAR_MICRO[g.clamp(0, 255) as usize] as i128;
    let lb = SRGB_LINEAR_MICRO[b.clamp(0, 255) as usize] as i128;
    round_div_i128(2126 * lr + 7152 * lg + 722 * lb, 10_000).unwrap_or(0) as i64
}

pub fn compute_wcag_contrast_ratio_x100(hex_a: &str, hex_b: &str) -> i64 {
    let ya = compute_relative_luminance_micro(hex_a) as i128;
    let yb = compute_relative_luminance_micro(hex_b) as i128;
    let lighter = ya.max(yb) + 50_000;
    let darker = ya.min(yb) + 50_000;
    round_div_i128(lighter * 100, darker).unwrap_or(100) as i64
}

pub fn pick_readable_ink_hex(bg_hex: &str, light_ink: &str, dark_ink: &str) -> String {
    let c_light = compute_wcag_contrast_ratio_x100(bg_hex, light_ink);
    let c_dark = compute_wcag_contrast_ratio_x100(bg_hex, dark_ink);
    if c_light >= c_dark {
        normalize_hex_color(light_ink).unwrap_or_else(|| "#FFFFFF".to_string())
    } else {
        normalize_hex_color(dark_ink).unwrap_or_else(|| "#141210".to_string())
    }
}

pub struct AdjustedAccentResult {
    pub button_accent_hex: String,
    pub accent_ink_hex: String,
    pub accent_text_hex: String,
    pub button_contrast_ratio_x100: i64,
    pub text_contrast_ratio_x100: i64,
}

pub fn auto_adjust_accent_for_contrast(
    canvas_hex: &str,
    color_scheme: GuestColorScheme,
    candidate_hex: &str,
    target_ratio_x100: i64,
) -> AdjustedAccentResult {
    let base = normalize_hex_color(candidate_hex).unwrap_or_else(|| match color_scheme {
        GuestColorScheme::Dark => "#D4AF37".to_string(),
        GuestColorScheme::Light => "#0F766E".to_string(),
    });
    let pull_target = match color_scheme {
        GuestColorScheme::Dark => "#FFFFFF",
        GuestColorScheme::Light => "#141210",
    };

    let measure_button = |hex: &str| -> (String, i64) {
        let ink = pick_readable_ink_hex(hex, "#FFFFFF", "#141210");
        let ratio = compute_wcag_contrast_ratio_x100(hex, &ink);
        (ink, ratio)
    };

    let mut button_hex = base.clone();
    let (mut accent_ink, mut btn_ratio) = measure_button(&button_hex);
    if btn_ratio < target_ratio_x100 {
        for step in (4..=92).step_by(4) {
            let dark_cand = mix_hex_colors(&base, "#141210", 100 - step);
            let (d_ink, d_ratio) = measure_button(&dark_cand);
            if d_ratio >= target_ratio_x100 {
                button_hex = dark_cand;
                accent_ink = d_ink;
                btn_ratio = d_ratio;
                break;
            }
            let light_cand = mix_hex_colors(&base, "#FFFFFF", 100 - step);
            let (l_ink, l_ratio) = measure_button(&light_cand);
            if l_ratio >= target_ratio_x100 {
                button_hex = light_cand;
                accent_ink = l_ink;
                btn_ratio = l_ratio;
                break;
            }
        }
    }

    let mut text_hex = base.clone();
    let mut text_ratio = compute_wcag_contrast_ratio_x100(&text_hex, canvas_hex);
    if text_ratio < target_ratio_x100 {
        for step in (4..=96).step_by(4) {
            let cand = mix_hex_colors(&base, pull_target, 100 - step);
            let r = compute_wcag_contrast_ratio_x100(&cand, canvas_hex);
            if r >= target_ratio_x100 {
                text_hex = cand;
                text_ratio = r;
                break;
            }
        }
    }

    AdjustedAccentResult {
        button_accent_hex: button_hex,
        accent_ink_hex: accent_ink,
        accent_text_hex: text_hex,
        button_contrast_ratio_x100: btn_ratio,
        text_contrast_ratio_x100: text_ratio,
    }
}

struct PresetSeedTokens {
    color_scheme: GuestColorScheme,
    canvas: &'static str,
    surface1: &'static str,
    surface2: &'static str,
    ink: &'static str,
    ink_soft: &'static str,
    ink_muted: &'static str,
    hairline: &'static str,
    accent: &'static str,
    accent_hover: &'static str,
    accent_ink: &'static str,
    accent_soft: &'static str,
    badge_bg: &'static str,
    badge_ink: &'static str,
    theme_color: &'static str,
    border_width_tenths_px: u32,
}

fn preset_seed(id: GuestThemePresetId) -> PresetSeedTokens {
    match id {
        GuestThemePresetId::EmeraldBistro => PresetSeedTokens {
            color_scheme: GuestColorScheme::Light,
            canvas: "#FFFFFF",
            surface1: "#F7FBFA",
            surface2: "#E9F5F3",
            ink: "#0F2926",
            ink_soft: "#284743",
            ink_muted: "#476662",
            hairline: "#D4E3E0",
            accent: "#0F766E",
            accent_hover: "#0D9488",
            accent_ink: "#FFFFFF",
            accent_soft: "#E6F7F5",
            badge_bg: "#E6F7F5",
            badge_ink: "#0F766E",
            theme_color: "#0F766E",
            border_width_tenths_px: 10,
        },
        GuestThemePresetId::EditorialTrattoria => PresetSeedTokens {
            color_scheme: GuestColorScheme::Light,
            canvas: "#F7EBD4",
            surface1: "#EFE0C4",
            surface2: "#E5D2AE",
            ink: "#25211D",
            ink_soft: "#3A332D",
            ink_muted: "#594F46",
            hairline: "#25211D",
            accent: "#B93220",
            accent_hover: "#9B2718",
            accent_ink: "#F7EBD4",
            accent_soft: "#F2DDD1",
            badge_bg: "#2F6A48",
            badge_ink: "#F7EBD4",
            theme_color: "#25211D",
            border_width_tenths_px: 15,
        },
        GuestThemePresetId::MidnightOmakase => PresetSeedTokens {
            color_scheme: GuestColorScheme::Dark,
            canvas: "#141210",
            surface1: "#1E1B18",
            surface2: "#292520",
            ink: "#F5EFE6",
            ink_soft: "#DCD3C6",
            ink_muted: "#B5AA9A",
            hairline: "#685E52",
            accent: "#D4AF37",
            accent_hover: "#E2C15A",
            accent_ink: "#141210",
            accent_soft: "#2E2716",
            badge_bg: "#2A3C31",
            badge_ink: "#D7EFE0",
            theme_color: "#141210",
            border_width_tenths_px: 10,
        },
        GuestThemePresetId::NordicMatcha => PresetSeedTokens {
            color_scheme: GuestColorScheme::Light,
            canvas: "#FAF8F5",
            surface1: "#F1ECE3",
            surface2: "#E5DDD0",
            ink: "#1F2421",
            ink_soft: "#353D38",
            ink_muted: "#525D56",
            hairline: "#888C86",
            accent: "#2F5239",
            accent_hover: "#23402B",
            accent_ink: "#FAF8F5",
            accent_soft: "#E2EBE4",
            badge_bg: "#E2EBE4",
            badge_ink: "#23402B",
            theme_color: "#2F5239",
            border_width_tenths_px: 10,
        },
    }
}

pub fn sanitize_brand_image_filename(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if !(trimmed.starts_with("brand-logo-") || trimmed.starts_with("brand-hero-")) {
        return None;
    }
    let (stem, ext) = trimmed.rsplit_once('.')?;
    let valid_ext = matches!(ext, "jpg" | "jpeg" | "png" | "webp");
    if !valid_ext {
        return None;
    }
    let suffix = stem
        .strip_prefix("brand-logo-")
        .or_else(|| stem.strip_prefix("brand-hero-"))?;
    if suffix.len() >= 4
        && suffix.len() <= 64
        && suffix
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn clean_theme_text(raw: &str, max_chars: usize) -> String {
    let normalized: String = raw
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    normalized.chars().take(max_chars).collect()
}

pub fn normalize_guest_brand_theme_config(
    raw: Option<&GuestBrandThemeConfigDto>,
) -> GuestBrandThemeConfigDto {
    let Some(src) = raw else {
        return GuestBrandThemeConfigDto::default();
    };
    let custom_accent_hex = src
        .custom_accent_hex
        .as_deref()
        .and_then(normalize_hex_color);
    let logo_image_file = src
        .logo_image_file
        .as_deref()
        .and_then(sanitize_brand_image_filename);
    let hero_image_file = src
        .hero_image_file
        .as_deref()
        .and_then(sanitize_brand_image_filename);
    let method_highlights = src
        .method_highlights
        .iter()
        .map(|s| clean_theme_text(s, 60))
        .filter(|s| !s.is_empty())
        .take(4)
        .collect();

    GuestBrandThemeConfigDto {
        theme_preset: src.theme_preset,
        layout_preset: src.layout_preset,
        font_pairing: src.font_pairing,
        corner_radius: src.corner_radius,
        custom_accent_hex,
        hero_tagline: clean_theme_text(&src.hero_tagline, 120),
        logo_image_file,
        hero_image_file,
        show_dish_numbers: src.show_dish_numbers,
        method_highlights,
    }
}

pub fn resolve_guest_theme_palette(
    theme: Option<&GuestBrandThemeConfigDto>,
) -> GuestResolvedPaletteDto {
    let norm = normalize_guest_brand_theme_config(theme);
    let seed = preset_seed(norm.theme_preset);
    let is_dark = seed.color_scheme == GuestColorScheme::Dark;

    let mut accent = seed.accent.to_string();
    let mut accent_hover = seed.accent_hover.to_string();
    let mut accent_ink = seed.accent_ink.to_string();
    let mut accent_text = seed.accent.to_string();
    let mut accent_soft = seed.accent_soft.to_string();

    if let Some(ref custom_hex) = norm.custom_accent_hex {
        let adjusted = auto_adjust_accent_for_contrast(seed.canvas, seed.color_scheme, custom_hex, 450);
        accent = adjusted.button_accent_hex;
        accent_ink = adjusted.accent_ink_hex;
        accent_text = adjusted.accent_text_hex;
        accent_hover = mix_hex_colors(&accent, if is_dark { "#FFFFFF" } else { "#141210" }, 86);
        accent_soft = mix_hex_colors(seed.canvas, custom_hex, 85);
    }

    let card_radius_px = match norm.corner_radius {
        GuestCornerRadiusId::Sharp => 2,
        GuestCornerRadiusId::Rounded => 16,
        GuestCornerRadiusId::Soft => 10,
    };
    let button_radius_px = match norm.corner_radius {
        GuestCornerRadiusId::Sharp => 3,
        GuestCornerRadiusId::Rounded | GuestCornerRadiusId::Soft => 48,
    };

    let (ok, ok_soft, ok_border, warn, warn_soft, warn_border, danger, danger_soft, danger_border) =
        if is_dark {
            (
                "#86EFAC", "#113820", "#22C55E", "#FCD34D", "#422706", "#F59E0B", "#FCA5A5",
                "#451212", "#EF4444",
            )
        } else {
            (
                "#15803D", "#DCFCE7", "#86EFAC", "#B45309", "#FEF3C7", "#FCD34D", "#B91C1C",
                "#FEE2E2", "#FCA5A5",
            )
        };

    let button_contrast_ratio_x100 = compute_wcag_contrast_ratio_x100(&accent, &accent_ink);
    let text_contrast_ratio_x100 = compute_wcag_contrast_ratio_x100(&accent_text, seed.canvas);

    GuestResolvedPaletteDto {
        preset: norm.theme_preset,
        color_scheme: seed.color_scheme,
        canvas: seed.canvas.into(),
        surface1: seed.surface1.into(),
        surface2: seed.surface2.into(),
        ink: seed.ink.into(),
        ink_soft: seed.ink_soft.into(),
        ink_muted: seed.ink_muted.into(),
        hairline: seed.hairline.into(),
        accent,
        accent_hover,
        accent_ink,
        accent_text,
        accent_soft,
        badge_bg: seed.badge_bg.into(),
        badge_ink: seed.badge_ink.into(),
        ok: ok.into(),
        ok_soft: ok_soft.into(),
        ok_border: ok_border.into(),
        warn: warn.into(),
        warn_soft: warn_soft.into(),
        warn_border: warn_border.into(),
        danger: danger.into(),
        danger_soft: danger_soft.into(),
        danger_border: danger_border.into(),
        theme_color: seed.theme_color.into(),
        border_width_tenths_px: seed.border_width_tenths_px,
        card_radius_px,
        button_radius_px,
        button_contrast_ratio_x100,
        text_contrast_ratio_x100,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_wcag_contrast_and_editorial_border_serialization() {
        assert_eq!(compute_wcag_contrast_ratio_x100("#FFFFFF", "#000000"), 2100);
        let cfg = GuestBrandThemeConfigDto {
            theme_preset: GuestThemePresetId::EditorialTrattoria,
            custom_accent_hex: Some("#FFFF00".into()), // poor contrast on cream; must auto-adjust
            ..Default::default()
        };
        let palette = resolve_guest_theme_palette(Some(&cfg));
        assert!(palette.button_contrast_ratio_x100 >= 450);
        assert!(palette.text_contrast_ratio_x100 >= 450);
        let json = serde_json::to_string(&palette).unwrap();
        assert!(json.contains("\"borderWidthPx\":1.5"));
    }
}
