//! Embedded Offline Guest QR, Staff Mobile Scanner & WOFF2 Font Assets (`assets.rs`).
//!
//! Zero loose `.js`, `.css`, or `.woff2` files on customer disk: everything is compiled
//! straight into the native binary for 100% air-gapped LAN operation and IP protection.

use crate::network_util::{
    escape_html_attr, percent_encode_uri_component, safe_json_for_inline_script,
};
use rube_shared_contracts::currency::LocaleCode;
use rube_shared_contracts::guest_brand_theme::{
    normalize_guest_brand_theme_config, resolve_guest_theme_palette, GuestBrandThemeConfigDto,
};
use rube_shared_contracts::qr_ordering::{GuestEntryChannel, GuestMenuPayloadDto};
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

pub const GUEST_MENU_CLIENT_JS: &str = include_str!("../assets/guest-menu-client.js");
pub const GUEST_MENU_CSS: &str = include_str!("../assets/guest-menu-styles.css");
pub const STAFF_SCANNER_BUNDLE_JS: &[u8] = include_bytes!("../assets/staff-scanner-client.bundle.js");

const FONT_NOTO_LAO_400: &[u8] = include_bytes!("../assets/fonts/noto-sans-lao-400.woff2");
const FONT_NOTO_LAO_700: &[u8] = include_bytes!("../assets/fonts/noto-sans-lao-700.woff2");
const FONT_ARCHIVO_BLACK_400: &[u8] = include_bytes!("../assets/fonts/archivo-black-400.woff2");
const FONT_SPACE_GROTESK_400: &[u8] = include_bytes!("../assets/fonts/space-grotesk-400.woff2");
const FONT_SPACE_GROTESK_700: &[u8] = include_bytes!("../assets/fonts/space-grotesk-700.woff2");
const FONT_COURIER_PRIME_400: &[u8] = include_bytes!("../assets/fonts/courier-prime-400.woff2");
const FONT_COURIER_PRIME_700: &[u8] = include_bytes!("../assets/fonts/courier-prime-700.woff2");
const FONT_PLAYFAIR_400: &[u8] = include_bytes!("../assets/fonts/playfair-display-400.woff2");
const FONT_PLAYFAIR_700: &[u8] = include_bytes!("../assets/fonts/playfair-display-700.woff2");
const FONT_NOTO_THAI_400: &[u8] = include_bytes!("../assets/fonts/noto-sans-thai-400.woff2");
const FONT_NOTO_THAI_700: &[u8] = include_bytes!("../assets/fonts/noto-sans-thai-700.woff2");
const FONT_NOTO_SERIF_THAI_400: &[u8] = include_bytes!("../assets/fonts/noto-serif-thai-400.woff2");
const FONT_NOTO_SERIF_THAI_700: &[u8] = include_bytes!("../assets/fonts/noto-serif-thai-700.woff2");

pub fn lookup_offline_font(pathname: &str) -> Option<&'static [u8]> {
    match pathname {
        "/fonts/noto-sans-lao-400.woff2" => Some(FONT_NOTO_LAO_400),
        "/fonts/noto-sans-lao-700.woff2" => Some(FONT_NOTO_LAO_700),
        "/fonts/archivo-black-400.woff2" => Some(FONT_ARCHIVO_BLACK_400),
        "/fonts/space-grotesk-400.woff2" => Some(FONT_SPACE_GROTESK_400),
        "/fonts/space-grotesk-700.woff2" => Some(FONT_SPACE_GROTESK_700),
        "/fonts/courier-prime-400.woff2" => Some(FONT_COURIER_PRIME_400),
        "/fonts/courier-prime-700.woff2" => Some(FONT_COURIER_PRIME_700),
        "/fonts/playfair-display-400.woff2" => Some(FONT_PLAYFAIR_400),
        "/fonts/playfair-display-700.woff2" => Some(FONT_PLAYFAIR_700),
        "/fonts/noto-sans-thai-400.woff2" => Some(FONT_NOTO_THAI_400),
        "/fonts/noto-sans-thai-700.woff2" => Some(FONT_NOTO_THAI_700),
        "/fonts/noto-serif-thai-400.woff2" => Some(FONT_NOTO_SERIF_THAI_400),
        "/fonts/noto-serif-thai-700.woff2" => Some(FONT_NOTO_SERIF_THAI_700),
        _ => None,
    }
}

pub fn staff_scanner_bundle_version_hash() -> &'static str {
    static HASH: OnceLock<String> = OnceLock::new();
    HASH.get_or_init(|| {
        let digest = Sha256::digest(STAFF_SCANNER_BUNDLE_JS);
        let hex_full = hex::encode(digest);
        hex_full.chars().take(12).collect()
    })
}

pub fn staff_scanner_bundle_etag() -> String {
    format!("\"staff-spa-{}\"", staff_scanner_bundle_version_hash())
}

pub struct GuestHtmlRenderOptions<'a> {
    pub store_name: &'a str,
    pub initial_outlet_id: &'a str,
    pub initial_table_label: &'a str,
    pub initial_signed_token: &'a str,
    pub is_captive_mode: bool,
    pub entry_channel: GuestEntryChannel,
    pub default_locale: LocaleCode,
    pub brand_theme: Option<&'a GuestBrandThemeConfigDto>,
    pub preview_menu_payload: Option<&'a GuestMenuPayloadDto>,
}

fn locale_str(locale: LocaleCode) -> &'static str {
    match locale {
        LocaleCode::Th => "th",
        LocaleCode::Lo => "lo",
        LocaleCode::En => "en",
    }
}

pub fn render_guest_menu_html(options: GuestHtmlRenderOptions<'_>) -> String {
    let title_src = if options.store_name.trim().is_empty() {
        "RUBE-STOCK-POS Menu"
    } else {
        options.store_name
    };
    let safe_title = escape_html_attr(title_src);
    let norm_theme = normalize_guest_brand_theme_config(options.brand_theme);
    let palette = resolve_guest_theme_palette(Some(&norm_theme));
    let img_prefix = if options.preview_menu_payload.is_some() {
        "/api/catalog/image"
    } else {
        "/api/guest/image"
    };

    let logo_url = norm_theme
        .logo_image_file
        .as_deref()
        .map(|f| format!("{img_prefix}/{}", percent_encode_uri_component(f)));
    let hero_url = norm_theme
        .hero_image_file
        .as_deref()
        .map(|f| format!("{img_prefix}/{}", percent_encode_uri_component(f)));

    let mut brand_val = serde_json::to_value(&norm_theme).unwrap_or_else(|_| serde_json::json!({}));
    if let Some(obj) = brand_val.as_object_mut() {
        obj.insert(
            "logoUrl".to_string(),
            logo_url
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
        );
        obj.insert(
            "heroImageUrl".to_string(),
            hero_url
                .map(serde_json::Value::String)
                .unwrap_or(serde_json::Value::Null),
        );
        obj.insert(
            "resolvedPalette".to_string(),
            serde_json::to_value(&palette).unwrap_or(serde_json::Value::Null),
        );
    }

    let boot_obj = serde_json::json!({
        "outletId": if options.initial_outlet_id.trim().is_empty() { "OUTLET-HQ" } else { options.initial_outlet_id },
        "initialTable": options.initial_table_label,
        "initialToken": options.initial_signed_token,
        "isCaptiveMode": options.is_captive_mode,
        "entryChannel": options.entry_channel,
        "defaultLocale": options.default_locale,
        "brandTheme": brand_val,
        "previewMode": options.preview_menu_payload.is_some(),
        "previewMenu": options.preview_menu_payload,
    });
    let boot_json = safe_json_for_inline_script(&boot_obj);

    let theme_preset_str = serde_json::to_value(&norm_theme.theme_preset)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "EMERALD_BISTRO".to_string());
    let layout_preset_str = serde_json::to_value(&norm_theme.layout_preset)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "QUICK_GRID".to_string());
    let font_pairing_str = serde_json::to_value(&norm_theme.font_pairing)
        .ok()
        .and_then(|v| v.as_str().map(str::to_string))
        .unwrap_or_else(|| "MODERN_CLEAN".to_string());

    let lang = locale_str(options.default_locale);

    format!(
        r#"<!DOCTYPE html>
<html lang="{lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover" />
  <meta name="color-scheme" content="light dark" />
  <meta name="theme-color" id="themeColorMeta" content="{theme_color}" />
  <link rel="icon" href="data:," />
  <title>{safe_title}</title>
  <style>{css}</style>
</head>
<body data-theme="{theme_preset}" data-scheme="{color_scheme}" data-fonts="{font_pairing}">
  <header class="topbar">
    <div class="topbar-row">
      <div>
        <span class="brand-mark" id="brandMarkEl">R</span>
        <div style="min-width:0;">
          <h1 class="store-title" id="storeNameEl">{safe_title}</h1>
          <div class="store-sub" id="storeSubEl"></div>
        </div>
      </div>
      <div class="topbar-actions">
        <button type="button" id="openServiceBtn" class="topbar-service-btn" style="display:none;" aria-label="Service">
          <svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
        </button>
        <div class="lang-bar" role="group" aria-label="Language">
          <button type="button" class="lang-btn" data-lang="lo">ລາວ</button>
          <button type="button" class="lang-btn" data-lang="th">ไทย</button>
          <button type="button" class="lang-btn" data-lang="en">EN</button>
        </div>
      </div>
    </div>
  </header>

  <main class="wrap" id="mainContent" data-layout="{layout_preset}" data-theme="{theme_preset}" data-fonts="{font_pairing}">
    <div id="captiveBanner" class="banner" style="display:none;"></div>
    <div id="alertBanner" class="banner" role="alert" style="display:none;"></div>
    <section id="brandHero" class="brand-hero" style="display:none;"></section>

    <div class="tabs" role="tablist" aria-label="Navigation">
      <button type="button" id="tabMenuBtn" class="tab-btn active" role="tab" aria-selected="true"></button>
      <button type="button" id="tabOrdersBtn" class="tab-btn" role="tab" aria-selected="false"></button>
    </div>

    <div class="sticky-nav" id="stickyNavBand">
      <div id="menuControls">
        <div class="sticky-row">
          <button type="button" id="searchToggleBtn" class="search-toggle-btn" aria-expanded="false" aria-controls="searchWrap" aria-label="Search">
            <svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          </button>
          <div id="catStrip" class="cat-strip"></div>
        </div>
        <div class="search-wrap" id="searchWrap" style="display:none;">
          <svg class="icon-svg search-icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <label for="searchInput" id="searchInputLabel" class="visually-hidden">Search</label>
          <input type="search" id="searchInput" class="search-box" autocomplete="off" />
          <button type="button" id="searchClearBtn" class="search-clear" aria-label="Clear">
            <svg class="icon-sm" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>
          </button>
        </div>
      </div>
    </div>

    <section id="menuSection" role="tabpanel" aria-labelledby="tabMenuBtn">
      <div id="menuGrid" class="grid"></div>
      <section id="brandStory" class="craft-band" style="display:none;"></section>
    </section>

    <section id="ordersSection" role="tabpanel" aria-labelledby="tabOrdersBtn" style="display:none;" hidden></section>
  </main>

  <div id="toastPill" class="toast-pill" aria-live="polite"></div>
  <div id="liveAnnouncer" class="visually-hidden" aria-live="polite"></div>

  <div id="cartDock" class="cart-dock" style="display:none;">
    <div class="cart-dock-inner">
      <button type="button" id="openCartBtn" class="cart-dock-btn">
        <span id="cartDockLabel" style="display:inline-flex;align-items:center;gap:8px;"></span>
        <span id="cartDockTotal" class="tnum"></span>
      </button>
    </div>
  </div>

  <dialog id="itemSheetBackdrop" class="sheet-dialog" closedby="any" aria-labelledby="itemSheetTitle">
    <div class="sheet" id="itemSheetContent"></div>
  </dialog>

  <dialog id="cartSheetBackdrop" class="sheet-dialog" closedby="any" aria-labelledby="cartSheetTitle">
    <div class="sheet" id="cartSheetContent"></div>
  </dialog>

  <dialog id="serviceSheetBackdrop" class="sheet-dialog" closedby="any" aria-labelledby="serviceSheetTitle">
    <div class="sheet">
      <div class="sheet-header" style="align-items:center;">
        <h2 class="sheet-title" id="serviceSheetTitle"></h2>
        <button type="button" id="closeServiceSheetBtn" class="close-btn" aria-label="Close">
          <svg class="icon-svg" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div id="serviceBar" class="service-bar" style="display:none;"></div>
    </div>
  </dialog>

  <script>
    window.__RUBE_GUEST_BOOT__ = {boot_json};
    {client_js}
  </script>
</body>
</html>"#,
        lang = escape_html_attr(lang),
        theme_color = escape_html_attr(&palette.theme_color),
        safe_title = safe_title,
        css = GUEST_MENU_CSS,
        theme_preset = escape_html_attr(&theme_preset_str),
        color_scheme = match palette.color_scheme {
            rube_shared_contracts::guest_brand_theme::GuestColorScheme::Dark => "dark",
            rube_shared_contracts::guest_brand_theme::GuestColorScheme::Light => "light",
        },
        font_pairing = escape_html_attr(&font_pairing_str),
        layout_preset = escape_html_attr(&layout_preset_str),
        boot_json = boot_json,
        client_js = GUEST_MENU_CLIENT_JS,
    )
}

pub fn render_staff_scanner_html(store_name: &str, locale: LocaleCode) -> String {
    let safe_store = escape_html_attr(if store_name.trim().is_empty() {
        "RUBE POS"
    } else {
        store_name
    });
    let lang = locale_str(locale);
    let version = staff_scanner_bundle_version_hash();
    let asset_src = format!(
        "/staff-assets/staff-scanner.js?v={}",
        percent_encode_uri_component(version)
    );

    format!(
        r##"<!doctype html>
<html lang="{lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="#1a73e8" />
  <link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%231a73e8'/%3E%3Ctext x='16' y='22' font-family='sans-serif' font-size='18' font-weight='700' fill='white' text-anchor='middle'%3ER%3C/text%3E%3C/svg%3E" />
  <title>{safe_store} — Staff Barcode Scanner</title>
  <style>
    @font-face {{ font-family: 'Noto Sans Lao'; src: url('/fonts/noto-sans-lao-400.woff2') format('woff2'); font-weight: 400; font-display: swap; }}
    @font-face {{ font-family: 'Noto Sans Lao'; src: url('/fonts/noto-sans-lao-700.woff2') format('woff2'); font-weight: 600 700; font-display: swap; }}
    :root {{
      --primary: #1a73e8; --primary-hover: #1557b0; --primary-soft: #e8f0fe; --primary-dark: #174ea6;
      --ink: #1f2328; --ink-soft: #3c4043; --ink-muted: #5f6368;
      --bg: #f4f6f9; --card: #ffffff; --border: #dadce0; --control-border: #747775;
      --success-bg: #e6f4ea; --success-ink: #137333;
      --danger-bg: #fce8e6; --danger-ink: #b3261e;
      --warn-bg: #fef7e0; --warn-ink: #7a4f00;
    }}
    * {{ box-sizing: border-box; }}
    html {{ scroll-padding-bottom: 120px; }}
    body {{ margin: 0; padding-bottom: env(safe-area-inset-bottom, 0px); font-family: 'Noto Sans Lao', 'Leelawadee UI', system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.5; -webkit-font-smoothing: antialiased; }}
    button:focus-visible, input:focus-visible, select:focus-visible, label.btn:focus-within {{ outline: 2px solid var(--primary); outline-offset: 2px; }}
    .top-bar {{ position: sticky; top: 0; z-index: 20; display: flex; align-items: center; justify-content: space-between; gap: 10px; background: rgba(255,255,255,0.96); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border); padding: calc(10px + env(safe-area-inset-top, 0px)) 14px 10px; }}
    .brand {{ display: flex; align-items: center; gap: 10px; min-width: 0; flex: 1; }}
    .brand > div {{ min-width: 0; overflow: hidden; }}
    .brand-dot {{ width: 34px; height: 34px; border-radius: 10px; flex-shrink: 0; background: var(--primary); color: #fff; font-weight: 700; display: inline-flex; align-items: center; justify-content: center; font-size: 16px; }}
    .brand-title {{ font-weight: 600; font-size: 14px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .brand-sub {{ font-size: 11px; color: var(--ink-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }}
    .lang-group {{ display: inline-flex; background: #f1f3f4; border: 1px solid var(--border); border-radius: 999px; padding: 2px; flex-shrink: 0; }}
    .lang-btn {{ border: 0; background: transparent; color: var(--ink-muted); font: inherit; font-size: 12px; font-weight: 600; min-height: 36px; min-width: 40px; padding: 6px 10px; border-radius: 999px; cursor: pointer; }}
    .lang-btn.active {{ background: #fff; color: var(--primary-dark); box-shadow: 0 1px 2px rgba(0,0,0,0.08); }}
    .tab-bar {{ display: grid; grid-template-columns: 1fr 1fr; background: #fff; border-bottom: 1px solid var(--border); }}
    .tab-btn {{ min-height: 46px; border: 0; border-bottom: 2px solid transparent; background: transparent; padding: 12px 10px; font: inherit; font-size: 13px; font-weight: 600; color: var(--ink-muted); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; }}
    .tab-btn.active {{ color: var(--primary-dark); border-bottom-color: var(--primary); background: #f8fbff; }}
    .count-pill {{ background: var(--primary-soft); color: var(--primary-dark); font-size: 11px; padding: 1px 7px; border-radius: 999px; }}
    .wrap {{ max-width: 560px; margin: 0 auto; padding: 14px 14px calc(24px + env(safe-area-inset-bottom, 0px)); display: flex; flex-direction: column; gap: 12px; }}
    .card {{ background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 16px; box-shadow: 0 1px 2px rgba(0,0,0,0.03); }}
    .pair-card h1, .reconnect-card h1 {{ margin: 0 0 6px; font-size: 20px; }}
    .muted {{ margin: 0 0 16px; font-size: 13px; color: var(--ink-muted); }}
    .banner {{ border-radius: 12px; padding: 11px 14px; font-size: 13px; font-weight: 500; }}
    .banner-success {{ background: var(--success-bg); color: var(--success-ink); border: 1px solid rgba(24,128,56,0.28); }}
    .banner-error {{ background: var(--danger-bg); color: var(--danger-ink); border: 1px solid rgba(217,48,37,0.28); }}
    .banner-info {{ background: var(--primary-soft); color: var(--primary-dark); border: 1px solid rgba(26,115,232,0.25); }}
    .scanner-card {{ display: flex; flex-direction: column; gap: 10px; }}
    .scanner-actions {{ display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }}
    .camera-box {{ position: relative; border-radius: 12px; overflow: hidden; background: #000; }}
    .camera-video {{ width: 100%; max-height: 240px; object-fit: cover; display: block; }}
    .camera-reticle {{ position: absolute; left: 10%; right: 10%; top: 34%; height: 32%; border: 2px solid #8ab4f8; border-radius: 10px; box-shadow: 0 0 0 999px rgba(0,0,0,0.35); pointer-events: none; }}
    .camera-overlay-top {{ position: absolute; top: 8px; right: 8px; z-index: 2; display: flex; gap: 6px; }}
    .camera-torch-btn {{ min-height: 36px; border: 1px solid rgba(255,255,255,0.45); background: rgba(0,0,0,0.58); color: #fff; border-radius: 999px; padding: 4px 12px; font: inherit; font-size: 12px; font-weight: 600; cursor: pointer; }}
    .camera-torch-btn.active {{ background: #fbbc04; color: #1f2328; border-color: #fbbc04; }}
    .camera-caption {{ position: absolute; bottom: 8px; left: 0; right: 0; text-align: center; color: #fff; font-size: 11px; text-shadow: 0 1px 2px #000; padding: 0 8px; }}
    .barcode-field {{ display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--ink-soft); }}
    .barcode-row {{ display: flex; gap: 8px; }}
    .lookup-card {{ border-radius: 12px; padding: 10px 12px; font-size: 12px; }}
    .lookup-local {{ background: var(--primary-soft); color: var(--primary-dark); border: 1px solid rgba(26,115,232,0.25); }}
    .lookup-auto {{ background: var(--success-bg); color: var(--success-ink); border: 1px solid rgba(24,128,56,0.25); }}
    .lookup-new {{ background: #f8f9fa; color: var(--ink-soft); border: 1px solid var(--border); }}
    .lookup-title {{ font-weight: 600; margin-bottom: 4px; }}
    .lookup-body {{ display: flex; align-items: center; gap: 10px; }}
    .lookup-thumb {{ width: 46px; height: 46px; border-radius: 8px; object-fit: cover; border: 1px solid rgba(0,0,0,0.1); }}
    .lookup-name {{ font-weight: 600; font-size: 13px; color: var(--ink); }}
    .lookup-meta {{ font-size: 12px; }}
    .uom-pack-pill {{ display: inline-block; margin-top: 4px; padding: 2px 8px; border-radius: 999px; background: #fff; color: var(--primary-dark); border: 1px solid rgba(26,115,232,0.35); font-size: 11px; font-weight: 700; }}
    .form-stack {{ display: flex; flex-direction: column; gap: 12px; }}
    .field {{ display: flex; flex-direction: column; gap: 5px; font-size: 12px; font-weight: 600; color: var(--ink-soft); }}
    .field-hint {{ font-size: 11px; font-weight: 400; color: var(--ink-muted); }}
    .input {{ min-height: 44px; width: 100%; border-radius: 10px; border: 1px solid var(--control-border); background: #fff; padding: 9px 12px; font: inherit; font-size: 15px; color: var(--ink); }}
    .input:focus {{ outline: 2px solid var(--primary); outline-offset: 0; border-color: var(--primary); }}
    .mono {{ font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 14px; }}
    .mono-upper {{ font-family: ui-monospace, SFMono-Regular, Consolas, monospace; text-transform: uppercase; letter-spacing: 0.12em; text-align: center; font-weight: 700; }}
    .num {{ font-variant-numeric: tabular-nums; }}
    .grid-2 {{ display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }}
    .grid-3 {{ display: grid; grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); gap: 8px; }}
    .chips-row {{ display: flex; flex-wrap: wrap; gap: 6px; margin-top: -4px; }}
    .chip {{ min-height: 36px; border: 1px solid var(--border); background: #f8f9fa; color: var(--ink-soft); border-radius: 999px; padding: 6px 12px; font: inherit; font-size: 12px; font-weight: 500; cursor: pointer; }}
    .chip:active {{ background: var(--primary-soft); color: var(--primary-dark); }}
    .photo-box {{ display: flex; flex-direction: column; gap: 8px; }}
    .photo-preview {{ width: 100%; max-height: 220px; object-fit: cover; border-radius: 12px; border: 1px solid var(--border); }}
    .photo-actions-row {{ display: flex; gap: 8px; }}
    .btn {{ min-height: 44px; border-radius: 999px; padding: 10px 16px; font: inherit; font-size: 13px; font-weight: 600; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border: 1px solid transparent; transition: transform 120ms ease, background-color 120ms ease; }}
    .btn:active {{ transform: scale(0.98); }}
    .btn:disabled {{ opacity: 0.55; pointer-events: none; }}
    .btn-primary {{ background: var(--primary); color: #fff; }}
    .btn-primary:hover {{ background: var(--primary-hover); }}
    .btn-secondary {{ background: #fff; color: var(--primary-dark); border-color: var(--control-border); }}
    .btn-danger-soft {{ background: var(--danger-bg); color: var(--danger-ink); border-color: rgba(179,38,30,0.3); }}
    .btn-ghost {{ background: #f1f3f4; color: var(--ink-soft); }}
    .btn-sm {{ min-height: 36px; padding: 6px 12px; font-size: 12px; }}
    .btn-full {{ width: 100%; }}
    .btn-grow {{ flex: 1; }}
    .submit-row {{ display: flex; gap: 8px; padding-top: 4px; }}
    .footer-tools {{ text-align: center; padding: 6px 0 18px; }}
    .link-btn {{ min-height: 44px; padding: 10px 14px; border: 0; background: transparent; color: var(--ink-muted); font: inherit; font-size: 12px; text-decoration: underline; cursor: pointer; }}
    .drafts-toolbar {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }}
    .drafts-toolbar-title {{ font-size: 13px; font-weight: 600; color: var(--ink-soft); }}
    .drafts-list {{ display: flex; flex-direction: column; gap: 10px; }}
    .draft-row {{ background: #fff; border: 1px solid var(--border); border-radius: 14px; padding: 12px; }}
    .draft-row-top {{ display: flex; gap: 10px; align-items: flex-start; }}
    .draft-thumb {{ width: 52px; height: 52px; border-radius: 10px; object-fit: cover; flex-shrink: 0; border: 1px solid var(--border); }}
    .draft-thumb-empty {{ display: flex; align-items: center; justify-content: center; background: #f1f3f4; font-size: 20px; }}
    .draft-info {{ flex: 1; min-width: 0; }}
    .draft-title-line {{ display: flex; justify-content: space-between; align-items: center; gap: 8px; }}
    .draft-name {{ font-weight: 600; font-size: 14px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }}
    .draft-sub {{ font-size: 12px; color: var(--ink-muted); margin-top: 3px; }}
    .draft-reject {{ margin-top: 4px; font-size: 12px; color: var(--danger-ink); }}
    .draft-actions {{ margin-top: 8px; display: flex; justify-content: flex-end; }}
    .status-pill {{ font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; flex-shrink: 0; }}
    .badge-pending {{ background: var(--warn-bg); color: var(--warn-ink); }}
    .badge-approved {{ background: var(--success-bg); color: var(--success-ink); }}
    .badge-rejected {{ background: var(--danger-bg); color: var(--danger-ink); }}
    .empty-box {{ text-align: center; padding: 36px 16px; color: var(--ink-muted); background: #fff; border: 1px dashed var(--border); border-radius: 16px; font-size: 13px; }}
    .reconnect-actions {{ display: flex; flex-direction: column; gap: 8px; }}
  </style>
</head>
<body>
  <div id="staffAppRoot"></div>
  <script defer src="{asset_src}"></script>
</body>
</html>"##
    )
}
