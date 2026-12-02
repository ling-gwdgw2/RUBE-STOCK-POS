/**
 * RUBE-STOCK-POS v3.1.1 Offline-First Mobile Customer Self-Ordering Web App (Port 4174)
 *
 * Thin HTML Shell Assembler (Stage R5):
 * - Stylesheet extracted to `./guest-menu/guest-menu-styles.ts`
 * - Client SPA typed in `../guest-app/*.ts` (`npm run typecheck:guest`) and compiled offline into
 *   `./guest-menu/guest-menu-bundle.generated.ts` via `npm run build:guest`
 * - Zero external CDN dependencies, synchronous execution, 100% LAN offline compatible.
 */

import {
  normalizeGuestBrandThemeConfig,
  resolveGuestThemePalette,
  type GuestBrandThemeConfigDto,
  type GuestMenuPayloadDto,
} from '../../../shared-contracts/src/qr-ordering.ts';
import { GUEST_MENU_CLIENT_JS } from './guest-menu/guest-menu-bundle.generated.ts';
import { GUEST_MENU_CSS } from './guest-menu/guest-menu-styles.ts';

export interface GuestHtmlRenderOptions {
  storeName: string;
  initialOutletId?: string | undefined;
  initialTableLabel: string;
  initialSignedToken: string;
  isCaptiveMode: boolean;
  entryChannel?: 'QR' | 'NFC' | 'CAPTIVE' | 'DIRECT' | undefined;
  defaultLocale: 'th' | 'lo' | 'en';
  brandTheme?: Partial<GuestBrandThemeConfigDto> | undefined;
  previewMenuPayload?: GuestMenuPayloadDto | undefined;
}

function escapeHtmlAttr(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeJsonForInlineScript(obj: unknown): string {
  return JSON.stringify(obj)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
}

export function renderGuestMenuHtml(options: GuestHtmlRenderOptions): string {
  const safeTitle = escapeHtmlAttr(options.storeName || 'RUBE-STOCK-POS Menu');
  const normTheme = normalizeGuestBrandThemeConfig(options.brandTheme);
  const palette = resolveGuestThemePalette(normTheme);
  const imgRoutePrefix = options.previewMenuPayload ? '/api/catalog/image' : '/api/guest/image';

  const initialBrandPayload = {
    ...normTheme,
    logoUrl: normTheme.logoImageFile
      ? `${imgRoutePrefix}/${encodeURIComponent(normTheme.logoImageFile)}`
      : null,
    heroImageUrl: normTheme.heroImageFile
      ? `${imgRoutePrefix}/${encodeURIComponent(normTheme.heroImageFile)}`
      : null,
    resolvedPalette: palette,
  };

  const bootJson = safeJsonForInlineScript({
    outletId: options.initialOutletId || 'OUTLET-HQ',
    initialTable: options.initialTableLabel,
    initialToken: options.initialSignedToken,
    isCaptiveMode: options.isCaptiveMode,
    entryChannel: options.entryChannel || (options.isCaptiveMode ? 'CAPTIVE' : 'QR'),
    defaultLocale: options.defaultLocale,
    brandTheme: initialBrandPayload,
    previewMode: Boolean(options.previewMenuPayload),
    previewMenu: options.previewMenuPayload ?? null,
  });

  return `<!DOCTYPE html>
<html lang="${escapeHtmlAttr(options.defaultLocale)}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=5, viewport-fit=cover" />
  <meta name="color-scheme" content="light dark" />
  <meta name="theme-color" id="themeColorMeta" content="${escapeHtmlAttr(palette.themeColor)}" />
  <link rel="icon" href="data:," />
  <title>${safeTitle}</title>
  <style>${GUEST_MENU_CSS}</style>
</head>
<body data-theme="${escapeHtmlAttr(normTheme.themePreset)}" data-scheme="${escapeHtmlAttr(palette.colorScheme)}" data-fonts="${escapeHtmlAttr(normTheme.fontPairing)}">
  <header class="topbar">
    <div class="topbar-row">
      <div>
        <span class="brand-mark" id="brandMarkEl">R</span>
        <div style="min-width:0;">
          <h1 class="store-title" id="storeNameEl">${safeTitle}</h1>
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

  <main class="wrap" id="mainContent" data-layout="${escapeHtmlAttr(normTheme.layoutPreset)}" data-theme="${escapeHtmlAttr(normTheme.themePreset)}" data-fonts="${escapeHtmlAttr(normTheme.fontPairing)}">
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

  <!-- Item Detail & Modifiers Native Dialog Bottom Sheet -->
  <dialog id="itemSheetBackdrop" class="sheet-dialog" closedby="any" aria-labelledby="itemSheetTitle">
    <div class="sheet" id="itemSheetContent"></div>
  </dialog>

  <!-- Cart & Submit Order Native Dialog Bottom Sheet -->
  <dialog id="cartSheetBackdrop" class="sheet-dialog" closedby="any" aria-labelledby="cartSheetTitle">
    <div class="sheet" id="cartSheetContent"></div>
  </dialog>

  <!-- Table Service (Call Staff / Request Bill) Native Dialog Bottom Sheet -->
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
    window.__RUBE_GUEST_BOOT__ = ${bootJson};
    ${GUEST_MENU_CLIENT_JS}
  </script>
</body>
</html>`;
}
