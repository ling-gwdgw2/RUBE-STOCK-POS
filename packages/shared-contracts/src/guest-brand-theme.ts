/**
 * RUBE-STOCK-POS v3.1.1 Token-Based Brand Studio & Offline WCAG Contrast Engine
 *
 * Pure browser-safe TypeScript (zero `node:*`, zero floating-point parsing, integer/BigInt WCAG math).
 */

import { roundDivBigInt } from './fixed-point.ts';
import type { GuestMenuBadgeId } from './ipc-commands.ts';

export type GuestThemePresetId =
  | 'EMERALD_BISTRO'
  | 'EDITORIAL_TRATTORIA'
  | 'MIDNIGHT_OMAKASE'
  | 'NORDIC_MATCHA';

export type GuestLayoutPresetId =
  | 'QUICK_GRID'
  | 'EDITORIAL_SHOWCASE'
  | 'TASTING_LIST';

export type GuestFontPairingId =
  | 'MODERN_CLEAN'
  | 'EDITORIAL_DISPLAY'
  | 'LUXURY_SERIF';

export type GuestCornerRadiusId = 'SHARP' | 'SOFT' | 'ROUNDED';

export const GUEST_MENU_BADGE_IDS: readonly GuestMenuBadgeId[] = [
  'SIGNATURE',
  'CHEF_PICK',
  'SPICY',
  'VEGETARIAN',
  'VEGAN',
  'GLUTEN_FREE',
] as const;

export interface GuestBrandThemeConfigDto {
  themePreset: GuestThemePresetId;
  layoutPreset: GuestLayoutPresetId;
  fontPairing: GuestFontPairingId;
  cornerRadius: GuestCornerRadiusId;
  /** Optional `#RRGGBB` override; `null` uses the chosen preset accent. */
  customAccentHex: string | null;
  heroTagline: string;
  /** Safe basename inside `productImagesDir` (served offline at `/api/guest/image/:file`). */
  logoImageFile: string | null;
  /** Safe basename inside `productImagesDir` (served offline at `/api/guest/image/:file`). */
  heroImageFile: string | null;
  showDishNumbers: boolean;
  /** Up to 4 short brand method / story highlights rendered beneath the menu. */
  methodHighlights: string[];
}

export interface GuestResolvedPaletteDto {
  preset: GuestThemePresetId;
  colorScheme: 'light' | 'dark';
  canvas: string;
  surface1: string;
  surface2: string;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  hairline: string;
  accent: string;
  accentHover: string;
  accentInk: string;
  accentText: string;
  accentSoft: string;
  badgeBg: string;
  badgeInk: string;
  ok: string;
  okSoft: string;
  okBorder: string;
  warn: string;
  warnSoft: string;
  warnBorder: string;
  danger: string;
  dangerSoft: string;
  dangerBorder: string;
  themeColor: string;
  borderWidthPx: number;
  cardRadiusPx: number;
  buttonRadiusPx: number;
  buttonContrastRatioX100: number;
  textContrastRatioX100: number;
}

export const DEFAULT_GUEST_BRAND_THEME: GuestBrandThemeConfigDto = {
  themePreset: 'EMERALD_BISTRO',
  layoutPreset: 'QUICK_GRID',
  fontPairing: 'MODERN_CLEAN',
  cornerRadius: 'SOFT',
  customAccentHex: null,
  heroTagline: '',
  logoImageFile: null,
  heroImageFile: null,
  showDishNumbers: true,
  methodHighlights: [],
};

// Precomputed exact integer sRGB linearization LUT (0..255 -> 0..1_000_000), byte-for-byte parity with Rust `guest_brand_theme.rs`
const SRGB_LINEAR_MICRO: readonly number[] = [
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

export function normalizeHexColor(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim().toUpperCase();
  if (!/^#[0-9A-F]{6}$/.test(trimmed)) return null;
  return trimmed;
}

function parseHexRgbTuple(hex: string): [number, number, number] {
  const clean = normalizeHexColor(hex) ?? '#000000';
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

function rgbTupleToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) =>
    Math.max(0, Math.min(255, Math.round(n)))
      .toString(16)
      .toUpperCase()
      .padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

export function mixHexColors(hexA: string, hexB: string, weightAPercent: number): string {
  const wA = BigInt(Math.max(0, Math.min(100, Math.round(weightAPercent))));
  const wB = 100n - wA;
  const [rA, gA, bA] = parseHexRgbTuple(hexA);
  const [rB, gB, bB] = parseHexRgbTuple(hexB);
  const r = Number(roundDivBigInt(BigInt(rA) * wA + BigInt(rB) * wB, 100n));
  const g = Number(roundDivBigInt(BigInt(gA) * wA + BigInt(gB) * wB, 100n));
  const b = Number(roundDivBigInt(BigInt(bA) * wA + BigInt(bB) * wB, 100n));
  return rgbTupleToHex(r, g, b);
}

export function computeRelativeLuminanceMicro(hex: string): number {
  const [r, g, b] = parseHexRgbTuple(hex);
  const lr = BigInt(SRGB_LINEAR_MICRO[r] ?? 0);
  const lg = BigInt(SRGB_LINEAR_MICRO[g] ?? 0);
  const lb = BigInt(SRGB_LINEAR_MICRO[b] ?? 0);
  return Number(roundDivBigInt(2126n * lr + 7152n * lg + 722n * lb, 10000n));
}

/**
 * Returns scaled integer WCAG 2.1 contrast ratio (`450` === `4.50:1`, `2100` === `21.00:1`).
 */
export function computeWcagContrastRatioX100(hexA: string, hexB: string): number {
  const yA = computeRelativeLuminanceMicro(hexA);
  const yB = computeRelativeLuminanceMicro(hexB);
  const lighter = BigInt(Math.max(yA, yB) + 50_000);
  const darker = BigInt(Math.min(yA, yB) + 50_000);
  return Number(roundDivBigInt(lighter * 100n, darker));
}

export function pickReadableInkHex(bgHex: string, lightInk = '#FFFFFF', darkInk = '#141210'): string {
  const cLight = computeWcagContrastRatioX100(bgHex, lightInk);
  const cDark = computeWcagContrastRatioX100(bgHex, darkInk);
  return cLight >= cDark ? (normalizeHexColor(lightInk) ?? '#FFFFFF') : (normalizeHexColor(darkInk) ?? '#141210');
}

/**
 * Adjusts an accent color toward dark (`light` theme) or white (`dark` theme) until BOTH
 * button ink contrast and canvas text contrast satisfy `targetRatioX100` (default WCAG AA `450`).
 */
export function autoAdjustAccentForContrast(
  canvasHex: string,
  colorScheme: 'light' | 'dark',
  candidateHex: string,
  targetRatioX100 = 450
): {
  buttonAccentHex: string;
  accentInkHex: string;
  accentTextHex: string;
  buttonContrastRatioX100: number;
  textContrastRatioX100: number;
} {
  const base = normalizeHexColor(candidateHex) ?? (colorScheme === 'dark' ? '#D4AF37' : '#0F766E');
  const pullTarget = colorScheme === 'dark' ? '#FFFFFF' : '#141210';

  const measureButton = (hex: string) => {
    const ink = pickReadableInkHex(hex, '#FFFFFF', '#141210');
    return { ink, ratio: computeWcagContrastRatioX100(hex, ink) };
  };

  let buttonHex = base;
  let btnEval = measureButton(buttonHex);
  if (btnEval.ratio < targetRatioX100) {
    for (let step = 4; step <= 92; step += 4) {
      const darkCand = mixHexColors(base, '#141210', 100 - step);
      const darkEval = measureButton(darkCand);
      if (darkEval.ratio >= targetRatioX100) {
        buttonHex = darkCand;
        btnEval = darkEval;
        break;
      }
      const lightCand = mixHexColors(base, '#FFFFFF', 100 - step);
      const lightEval = measureButton(lightCand);
      if (lightEval.ratio >= targetRatioX100) {
        buttonHex = lightCand;
        btnEval = lightEval;
        break;
      }
    }
  }

  let textHex = base;
  let textRatio = computeWcagContrastRatioX100(textHex, canvasHex);
  if (textRatio < targetRatioX100) {
    for (let step = 4; step <= 96; step += 4) {
      const cand = mixHexColors(base, pullTarget, 100 - step);
      const r = computeWcagContrastRatioX100(cand, canvasHex);
      if (r >= targetRatioX100) {
        textHex = cand;
        textRatio = r;
        break;
      }
    }
  }

  return {
    buttonAccentHex: buttonHex,
    accentInkHex: btnEval.ink,
    accentTextHex: textHex,
    buttonContrastRatioX100: btnEval.ratio,
    textContrastRatioX100: textRatio,
  };
}

interface PresetSeedTokens {
  colorScheme: 'light' | 'dark';
  canvas: string;
  surface1: string;
  surface2: string;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  hairline: string;
  accent: string;
  accentHover: string;
  accentInk: string;
  accentSoft: string;
  badgeBg: string;
  badgeInk: string;
  themeColor: string;
  defaultBorderWidthPx: number;
}

export const GUEST_THEME_PRESET_TOKENS: Readonly<Record<GuestThemePresetId, PresetSeedTokens>> = {
  EMERALD_BISTRO: {
    colorScheme: 'light',
    canvas: '#FFFFFF',
    surface1: '#F7FBFA',
    surface2: '#E9F5F3',
    ink: '#0F2926',
    inkSoft: '#284743',
    inkMuted: '#476662',
    hairline: '#D4E3E0',
    accent: '#0F766E',
    accentHover: '#0D9488',
    accentInk: '#FFFFFF',
    accentSoft: '#E6F7F5',
    badgeBg: '#E6F7F5',
    badgeInk: '#0F766E',
    themeColor: '#0F766E',
    defaultBorderWidthPx: 1,
  },
  EDITORIAL_TRATTORIA: {
    colorScheme: 'light',
    canvas: '#F7EBD4',
    surface1: '#EFE0C4',
    surface2: '#E5D2AE',
    ink: '#25211D',
    inkSoft: '#3A332D',
    inkMuted: '#594F46',
    hairline: '#25211D',
    accent: '#B93220',
    accentHover: '#9B2718',
    accentInk: '#F7EBD4',
    accentSoft: '#F2DDD1',
    badgeBg: '#2F6A48',
    badgeInk: '#F7EBD4',
    themeColor: '#25211D',
    defaultBorderWidthPx: 1.5,
  },
  MIDNIGHT_OMAKASE: {
    colorScheme: 'dark',
    canvas: '#141210',
    surface1: '#1E1B18',
    surface2: '#292520',
    ink: '#F5EFE6',
    inkSoft: '#DCD3C6',
    inkMuted: '#B5AA9A',
    hairline: '#685E52',
    accent: '#D4AF37',
    accentHover: '#E2C15A',
    accentInk: '#141210',
    accentSoft: '#2E2716',
    badgeBg: '#2A3C31',
    badgeInk: '#D7EFE0',
    themeColor: '#141210',
    defaultBorderWidthPx: 1,
  },
  NORDIC_MATCHA: {
    colorScheme: 'light',
    canvas: '#FAF8F5',
    surface1: '#F1ECE3',
    surface2: '#E5DDD0',
    ink: '#1F2421',
    inkSoft: '#353D38',
    inkMuted: '#525D56',
    hairline: '#888C86',
    accent: '#2F5239',
    accentHover: '#23402B',
    accentInk: '#FAF8F5',
    accentSoft: '#E2EBE4',
    badgeBg: '#E2EBE4',
    badgeInk: '#23402B',
    themeColor: '#2F5239',
    defaultBorderWidthPx: 1,
  },
};

export function resolveGuestThemePalette(
  theme?: Partial<GuestBrandThemeConfigDto> | null
): GuestResolvedPaletteDto {
  const norm = normalizeGuestBrandThemeConfig(theme);
  const seed = GUEST_THEME_PRESET_TOKENS[norm.themePreset];
  const isDark = seed.colorScheme === 'dark';

  let accent = seed.accent;
  let accentHover = seed.accentHover;
  let accentInk = seed.accentInk;
  let accentText = seed.accent;
  let accentSoft = seed.accentSoft;

  if (norm.customAccentHex) {
    const adjusted = autoAdjustAccentForContrast(
      seed.canvas,
      seed.colorScheme,
      norm.customAccentHex,
      450
    );
    accent = adjusted.buttonAccentHex;
    accentInk = adjusted.accentInkHex;
    accentText = adjusted.accentTextHex;
    accentHover = mixHexColors(accent, isDark ? '#FFFFFF' : '#141210', 86);
    accentSoft = mixHexColors(seed.canvas, norm.customAccentHex, 85);
  }

  const cardRadiusPx =
    norm.cornerRadius === 'SHARP' ? 2 : norm.cornerRadius === 'ROUNDED' ? 16 : 10;
  const buttonRadiusPx =
    norm.cornerRadius === 'SHARP' ? 3 : norm.cornerRadius === 'ROUNDED' ? 48 : 48;

  const semantic = isDark
    ? {
        ok: '#86EFAC',
        okSoft: '#113820',
        okBorder: '#22C55E',
        warn: '#FCD34D',
        warnSoft: '#422706',
        warnBorder: '#F59E0B',
        danger: '#FCA5A5',
        dangerSoft: '#451212',
        dangerBorder: '#EF4444',
      }
    : {
        ok: '#15803D',
        okSoft: '#DCFCE7',
        okBorder: '#86EFAC',
        warn: '#B45309',
        warnSoft: '#FEF3C7',
        warnBorder: '#FCD34D',
        danger: '#B91C1C',
        dangerSoft: '#FEE2E2',
        dangerBorder: '#FCA5A5',
      };

  return {
    preset: norm.themePreset,
    colorScheme: seed.colorScheme,
    canvas: seed.canvas,
    surface1: seed.surface1,
    surface2: seed.surface2,
    ink: seed.ink,
    inkSoft: seed.inkSoft,
    inkMuted: seed.inkMuted,
    hairline: seed.hairline,
    accent,
    accentHover,
    accentInk,
    accentText,
    accentSoft,
    badgeBg: seed.badgeBg,
    badgeInk: seed.badgeInk,
    ...semantic,
    themeColor: seed.themeColor,
    borderWidthPx: seed.defaultBorderWidthPx,
    cardRadiusPx,
    buttonRadiusPx,
    buttonContrastRatioX100: computeWcagContrastRatioX100(accent, accentInk),
    textContrastRatioX100: computeWcagContrastRatioX100(accentText, seed.canvas),
  };
}

function cleanThemeText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim();
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

export function sanitizeBrandImageFilename(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  return /^(?:brand-logo|brand-hero)-[A-Za-z0-9_-]{4,64}\.(?:jpg|jpeg|png|webp)$/.test(trimmed)
    ? trimmed
    : null;
}

export function normalizeGuestMenuBadges(raw: unknown): GuestMenuBadgeId[] {
  if (!Array.isArray(raw)) return [];
  const valid = new Set<string>(GUEST_MENU_BADGE_IDS);
  const out: GuestMenuBadgeId[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim().toUpperCase() : '';
    if (valid.has(id) && !out.includes(id as GuestMenuBadgeId)) {
      out.push(id as GuestMenuBadgeId);
      if (out.length >= 4) break;
    }
  }
  return out;
}

export function normalizeGuestBrandThemeConfig(
  raw?: unknown
): GuestBrandThemeConfigDto {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  const themePreset: GuestThemePresetId =
    src.themePreset === 'EDITORIAL_TRATTORIA' ||
    src.themePreset === 'MIDNIGHT_OMAKASE' ||
    src.themePreset === 'NORDIC_MATCHA'
      ? src.themePreset
      : 'EMERALD_BISTRO';

  const layoutPreset: GuestLayoutPresetId =
    src.layoutPreset === 'EDITORIAL_SHOWCASE' || src.layoutPreset === 'TASTING_LIST'
      ? src.layoutPreset
      : 'QUICK_GRID';

  const fontPairing: GuestFontPairingId =
    src.fontPairing === 'EDITORIAL_DISPLAY' || src.fontPairing === 'LUXURY_SERIF'
      ? src.fontPairing
      : 'MODERN_CLEAN';

  const cornerRadius: GuestCornerRadiusId =
    src.cornerRadius === 'SHARP' || src.cornerRadius === 'ROUNDED'
      ? src.cornerRadius
      : 'SOFT';

  const methodHighlights = Array.isArray(src.methodHighlights)
    ? src.methodHighlights
        .map((x) => cleanThemeText(x, 60))
        .filter((x) => x.length > 0)
        .slice(0, 4)
    : [];

  return {
    themePreset,
    layoutPreset,
    fontPairing,
    cornerRadius,
    customAccentHex: normalizeHexColor(src.customAccentHex),
    heroTagline: cleanThemeText(src.heroTagline, 120),
    logoImageFile: sanitizeBrandImageFilename(src.logoImageFile),
    heroImageFile: sanitizeBrandImageFilename(src.heroImageFile),
    showDishNumbers: src.showDishNumbers !== false,
    methodHighlights,
  };
}
