import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ImagePlus,
  Palette,
  RefreshCw,
  Smartphone,
  Sparkles,
  Trash2,
  Wand2,
} from 'lucide-react';
import {
  autoAdjustAccentForContrast,
  computeWcagContrastRatioX100,
  GUEST_THEME_PRESET_TOKENS,
  normalizeHexColor,
  pickReadableInkHex,
  resolveGuestThemePalette,
} from '../../../../shared-contracts/src/qr-ordering.ts';
import { posTransport, resolveBackendAssetUrl } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type {
  GuestBrandThemeConfigDto,
  GuestCornerRadiusId,
  GuestFontPairingId,
  GuestLayoutPresetId,
  GuestThemePresetId,
  LocaleCode,
} from '../types.ts';
import { compressImageFileToDataUrl } from '../utils/image-helper.ts';
import { GoogleSwitch, UI_INTERACTION } from './ui/UiPrimitives.tsx';

interface GuestBrandStudioPanelProps {
  outletId: string;
  value: GuestBrandThemeConfigDto;
  canManage: boolean;
  busy: boolean;
  onChange: (next: GuestBrandThemeConfigDto) => void;
  onUploadBrandImage: (kind: 'LOGO' | 'HERO', dataUrl: string | null) => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

const THEME_PRESET_ORDER: readonly GuestThemePresetId[] = [
  'EMERALD_BISTRO',
  'EDITORIAL_TRATTORIA',
  'MIDNIGHT_OMAKASE',
  'NORDIC_MATCHA',
];

const LAYOUT_PRESET_ORDER: readonly GuestLayoutPresetId[] = [
  'QUICK_GRID',
  'EDITORIAL_SHOWCASE',
  'TASTING_LIST',
];

const FONT_PAIRING_ORDER: readonly GuestFontPairingId[] = [
  'MODERN_CLEAN',
  'EDITORIAL_DISPLAY',
  'LUXURY_SERIF',
];

const CORNER_RADIUS_ORDER: readonly GuestCornerRadiusId[] = [
  'SHARP',
  'SOFT',
  'ROUNDED',
];

function formatRatio(ratioX100: number): string {
  const whole = Math.floor(ratioX100 / 100);
  const rem = Math.abs(ratioX100 % 100);
  return `${whole}.${String(rem).padStart(2, '0')}:1`;
}

export const GuestBrandStudioPanel: React.FC<GuestBrandStudioPanelProps> = ({
  outletId,
  value,
  canManage,
  busy,
  onChange,
  onUploadBrandImage,
  onToast,
}) => {
  const { locale, pick } = useI18n();
  const uid = useId();

  // Lazily emit & load Brand Studio decorative offline fonts on client only (zero POS startup overhead, Node SSR safe)
  useEffect(() => {
    void import('../offline-fonts.ts');
  }, []);

  const [previewLocale, setPreviewLocale] = useState<LocaleCode>(locale);
  const [previewHtml, setPreviewHtml] = useState<string>('');
  const [previewLoading, setPreviewLoading] = useState<boolean>(false);
  const [hexInput, setHexInput] = useState<string>(value.customAccentHex ?? '');
  const [highlightDrafts, setHighlightDrafts] = useState<[string, string, string, string]>(() => [
    value.methodHighlights[0] ?? '',
    value.methodHighlights[1] ?? '',
    value.methodHighlights[2] ?? '',
    value.methodHighlights[3] ?? '',
  ]);
  const logoInputRef = useRef<HTMLInputElement | null>(null);
  const heroInputRef = useRef<HTMLInputElement | null>(null);
  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    setHexInput(value.customAccentHex ?? '');
  }, [value.customAccentHex]);

  const externalHighlightsKey = JSON.stringify(value.methodHighlights);
  useEffect(() => {
    setHighlightDrafts((prev) => {
      const prevNorm = prev.map((x) => x.trim()).filter((x) => x.length > 0);
      if (JSON.stringify(prevNorm) === externalHighlightsKey) {
        return prev;
      }
      return [
        value.methodHighlights[0] ?? '',
        value.methodHighlights[1] ?? '',
        value.methodHighlights[2] ?? '',
        value.methodHighlights[3] ?? '',
      ];
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [externalHighlightsKey]);

  useEffect(() => {
    setPreviewLocale(locale);
  }, [locale]);

  const resolvedPalette = useMemo(() => resolveGuestThemePalette(value), [value]);
  const presetSeed = GUEST_THEME_PRESET_TOKENS[value.themePreset];
  const rawCustomHex = normalizeHexColor(value.customAccentHex);
  const rawButtonContrast = rawCustomHex
    ? computeWcagContrastRatioX100(rawCustomHex, pickReadableInkHex(rawCustomHex))
    : resolvedPalette.buttonContrastRatioX100;
  const rawCanvasContrast = rawCustomHex
    ? computeWcagContrastRatioX100(rawCustomHex, presetSeed.canvas)
    : resolvedPalette.textContrastRatioX100;
  const customNeedsWcagFix = Boolean(
    rawCustomHex && (rawButtonContrast < 450 || rawCanvasContrast < 450)
  );

  const fetchPreview = async (themeSnapshot: GuestBrandThemeConfigDto, lang: LocaleCode) => {
    if (typeof window === 'undefined') return;
    setPreviewLoading(true);
    try {
      const res = await posTransport.fetchQrBrandPreviewHtml({
        outletId,
        locale: lang,
        brandTheme: themeSnapshot,
      });
      if (isMountedRef.current && res.html) {
        const backendRoot = resolveBackendAssetUrl('/');
        const baseHref =
          backendRoot && backendRoot.startsWith('http')
            ? backendRoot
            : `${window.location.origin}/`;
        const safeBase = baseHref.replace(/"/g, '&quot;');
        const withBase = res.html.includes('<base ')
          ? res.html
          : res.html.replace('<head>', `<head>\n  <base href="${safeBase}" />`);
        setPreviewHtml(withBase);
      }
    } catch {
      // ignore preview errors in unauthenticated/SSR states
    } finally {
      if (isMountedRef.current) {
        setPreviewLoading(false);
      }
    }
  };

  const previewDepsKey = JSON.stringify(value);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const timer = window.setTimeout(() => {
      void fetchPreview(value, previewLocale);
    }, 220);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [outletId, previewLocale, previewDepsKey]);

  const presetMeta = (id: GuestThemePresetId) => {
    switch (id) {
      case 'EDITORIAL_TRATTORIA':
        return {
          title: pick('Editorial Trattoria', 'Editorial Trattoria', 'Editorial Trattoria'),
          sub: pick(
            'ครีมวินเทจ เส้นกรอบคม คอนทราสต์สูงแบบนิตยสาร',
            'ສີຄຣີມວິນເທດ ຂອບຄົມ ຄອນທຣາສສູງແບບວາລະສານ',
            'Warm cream, crisp borders & editorial terracotta'
          ),
        };
      case 'MIDNIGHT_OMAKASE':
        return {
          title: pick('Midnight Omakase (Dark)', 'Midnight Omakase (Dark)', 'Midnight Omakase (Dark)'),
          sub: pick(
            'โหมดมืดถ่าน Obsidian + ทอง Fine-Dining',
            'ໂໝດມືດ Obsidian + ທອງ Fine-Dining',
            'Obsidian dark mode with luxury gold accent'
          ),
        };
      case 'NORDIC_MATCHA':
        return {
          title: pick('Nordic Matcha', 'Nordic Matcha', 'Nordic Matcha'),
          sub: pick(
            'กระดาษ Linen มินิมอล + เขียวมัทฉะสงบตา',
            'ກະດາດ Linen ມິນິມອລ + ຂຽວມັດຊະສະບາຍຕາ',
            'Warm linen paper & deep botanical matcha'
          ),
        };
      case 'EMERALD_BISTRO':
      default:
        return {
          title: pick('Emerald Bistro (Default)', 'Emerald Bistro (Default)', 'Emerald Bistro (Default)'),
          sub: pick(
            'สว่าง สดใส สไตล์คาเฟ่/บิสโทรสั่งไว',
            'ສະຫວ່າງ ສົດໃສ ສະໄຕລ໌ຄາເຟ່ສັ່ງໄວ',
            'Crisp white & hospitable teal for fast cafe service'
          ),
        };
    }
  };

  const layoutLabel = (id: GuestLayoutPresetId) => {
    if (id === 'EDITORIAL_SHOWCASE') {
      return {
        title: pick('Editorial Showcase (1 คอลัมน์ภาพเด่น)', 'Editorial Showcase (1 ຖັນພາບເດັ່ນ)', 'Editorial Showcase (1-Col Magazine)'),
        desc: pick(
          'ภาพใหญ่ คัดลำดับ 01–99 คำอธิบายจาน & Badges',
          'ພາບໃຫຍ່ ເລກລຳດັບ 01–99 ຄຳອະທິບາຍ ແລະ Badges',
          'Large photos, 01-99 indices, story & badges'
        ),
      };
    }
    if (id === 'TASTING_LIST') {
      return {
        title: pick('Tasting / Bar List (แถวแนวนอน)', 'Tasting / Bar List (ແຖວແນວນອນ)', 'Tasting / Bar List (Horizontal)'),
        desc: pick(
          'เน้นชื่อเมนู โน้ตรสชาติ และสั่งต่อเนื่องรวดเร็ว',
          'ເນັ້ນຊື່ເມນູ ໂນ້ດລົດຊາດ ແລະ ສັ່ງຕໍ່ເນື່ອງໄວ',
          'Sleek typographic rows for courses, wine & drinks'
        ),
      };
    }
    return {
      title: pick('Quick Grid (2 คอลัมน์สั่งไว)', 'Quick Grid (2 ຖັນສັ່ງໄວ)', 'Quick Grid (2-Col Fast Order)'),
      desc: pick(
        'แสดงจำนวนมากบนจอเดียว กด + เพิ่มลงตะกร้าในคลิกเดียว',
        'ສະແດງຫຼາຍເມນູໃນໜ້າຈໍດຽວ ກົດ + ເພີ່ມລົງກະຕ່າທັນທີ',
        'Dense 2-column grid built for speed'
      ),
    };
  };

  const fontLabel = (id: GuestFontPairingId) => {
    if (id === 'EDITORIAL_DISPLAY') {
      return pick('Editorial Bold (Archivo Black + Space Grotesk + Mono)', 'Editorial Bold (Archivo Black + Space Grotesk + Mono)', 'Editorial Bold (Archivo Black + Space Grotesk + Mono)');
    }
    if (id === 'LUXURY_SERIF') {
      return pick('Luxury Serif (Playfair Display + Noto Serif Thai/Lao)', 'Luxury Serif (Playfair Display + Noto Serif)', 'Luxury Serif (Playfair Display + Noto Serif)');
    }
    return pick('Modern Clean (Space Grotesk + Noto Sans Thai/Lao)', 'Modern Clean (Space Grotesk + Noto Sans)', 'Modern Clean (Space Grotesk + Noto Sans)');
  };

  const cornerLabel = (id: GuestCornerRadiusId) => {
    if (id === 'SHARP') return pick('คมเหลี่ยม (2px — Editorial)', 'ຂອບຄົມ (2px — Editorial)', 'Sharp (2px — Editorial)');
    if (id === 'ROUNDED') return pick('โค้งนุ่ม (16px — Soft Pill)', 'ໂຄ້ງມົນ (16px — Soft Pill)', 'Rounded (16px — Soft Pill)');
    return pick('มาตรฐาน (10px — Balanced)', 'ມາດຕະຖານ (10px — Balanced)', 'Balanced (10px)');
  };

  const handleFilePick = async (kind: 'LOGO' | 'HERO', file: File | undefined) => {
    if (!file) return;
    try {
      const dataUrl = await compressImageFileToDataUrl(file);
      await onUploadBrandImage(kind, dataUrl);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAutoFixAccentContrast = () => {
    if (!rawCustomHex) return;
    const adjusted = autoAdjustAccentForContrast(
      presetSeed.canvas,
      presetSeed.colorScheme,
      rawCustomHex,
      450
    );
    const chosen =
      computeWcagContrastRatioX100(adjusted.textContrastRatioX100 >= adjusted.buttonContrastRatioX100 ? adjusted.buttonAccentHex : adjusted.accentTextHex, presetSeed.canvas) >= 450
        ? adjusted.accentTextHex
        : adjusted.buttonAccentHex;
    onChange({ ...value, customAccentHex: chosen });
    setHexInput(chosen);
  };

  const updateHighlight = (index: number, nextVal: string) => {
    const nextDrafts: [string, string, string, string] = [...highlightDrafts];
    nextDrafts[index] = nextVal;
    setHighlightDrafts(nextDrafts);
    onChange({
      ...value,
      methodHighlights: nextDrafts.map((x) => x.trim()).filter((x) => x.length > 0),
    });
  };

  const logoPreviewUrl = value.logoImageFile
    ? resolveBackendAssetUrl(`/api/catalog/image/${encodeURIComponent(value.logoImageFile)}`)
    : null;
  const heroPreviewUrl = value.heroImageFile
    ? resolveBackendAssetUrl(`/api/catalog/image/${encodeURIComponent(value.heroImageFile)}`)
    : null;

  return (
    <div className="rounded-[8px] border border-hairline bg-surface-1/75 p-5 space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-hairline pb-4">
        <div className="flex items-start gap-2.5">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
            <Palette className="h-[18px] w-[18px]" aria-hidden="true" />
          </div>
          <div>
            <h4 className="font-google-display text-[15px] font-medium text-ink">
              {pick(
                'Token-Based Brand Studio & Curated Presets — ปรับแต่งอัตลักษณ์หน้าเมนูมือถือ',
                'Token-Based Brand Studio & Curated Presets — ປັບແຕ່ງເອກະລັກໜ້າເມນູມືຖື',
                'Token-Based Brand Studio & Curated Presets — Mobile Menu Customizer'
              )}
            </h4>
            <p className="text-xs text-ink-muted mt-0.5 leading-relaxed">
              {pick(
                'เลือกชุดธีมมาตรฐาน เลย์เอาต์ ฟอนต์ออฟไลน์ และภาพแบรนด์ร้านพร้อมตรวจ WCAG Contrast >= 4.5:1 อัตโนมัติ (ทำงานบน Wi-Fi ร้าน 100%)',
                'ເລືອກຊຸດທີມມາດຕະຖານ ເລເອົາຕ໌ ຟອນຕ໌ອອບໄລນ໌ ແລະ ພາບແບຣນຮ້ານພ້ອມກວດ WCAG Contrast >= 4.5:1 ອັດຕະໂນມັດ',
                'Customize curated palettes, layouts, bundled offline fonts & hero imagery with automated WCAG AA contrast checks.'
              )}
            </p>
          </div>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-primary/40 bg-primary-soft px-3 py-1 text-[11px] font-medium text-primary-dark">
          <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
          <span>
            {pick(
              `WCAG Button ${formatRatio(resolvedPalette.buttonContrastRatioX100)} · Text ${formatRatio(resolvedPalette.textContrastRatioX100)}`,
              `WCAG Button ${formatRatio(resolvedPalette.buttonContrastRatioX100)} · Text ${formatRatio(resolvedPalette.textContrastRatioX100)}`,
              `WCAG Button ${formatRatio(resolvedPalette.buttonContrastRatioX100)} · Text ${formatRatio(resolvedPalette.textContrastRatioX100)}`
            )}
          </span>
        </span>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
        {/* Controls Column */}
        <div className="xl:col-span-7 space-y-5">
          {/* 1. Theme Palettes */}
          <div className="space-y-2">
            <label className="block text-xs font-medium text-ink">
              {pick('1. ชุดสีและบรรยากาศร้าน (Curated Brand Palettes)', '1. ຊຸດສີ ແລະ ບັນຍາກາດຮ້ານ (Curated Brand Palettes)', '1. Brand Palette')}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {THEME_PRESET_ORDER.map((presetId) => {
                const seed = GUEST_THEME_PRESET_TOKENS[presetId];
                const meta = presetMeta(presetId);
                const selected = value.themePreset === presetId;
                return (
                  <button
                    key={presetId}
                    type="button"
                    disabled={!canManage || busy}
                    onClick={() => onChange({ ...value, themePreset: presetId })}
                    className={`rounded-[4px] border p-3 text-left transition-colors ${UI_INTERACTION.focusButton} ${
                      selected
                        ? 'border-primary bg-primary-soft/60 ring-1 ring-primary'
                        : 'border-hairline bg-canvas hover:border-primary'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-xs font-medium text-ink">{meta.title}</span>
                      <span className="inline-flex items-center gap-1 shrink-0">
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-hairline"
                          style={{ backgroundColor: seed.canvas }}
                        />
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-hairline"
                          style={{ backgroundColor: seed.accent }}
                        />
                        <span
                          className="h-3.5 w-3.5 rounded-full border border-hairline"
                          style={{ backgroundColor: seed.ink }}
                        />
                      </span>
                    </div>
                    <p className="text-[11px] text-ink-muted leading-snug">{meta.sub}</p>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 2. Layout Preset & Dish Numbers */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="text-xs font-medium text-ink">
                {pick('2. โครงสร้างการ์ดเมนู (Layout Preset)', '2. ໂຄງສ້າງກາດເມນູ (Layout Preset)', '2. Menu Layout Preset')}
              </label>
              <div className="inline-flex items-center gap-2 text-xs text-ink-soft">
                <span id={`${uid}-dish-num-label`}>
                  {pick('แสดงเลขลำดับจาน 01, 02...', 'ສະແດງເລກລຳດັບຈານ 01, 02...', 'Show dish numbers (01, 02...)')}
                </span>
                <GoogleSwitch
                  checked={value.showDishNumbers}
                  disabled={!canManage || busy}
                  ariaLabelledBy={`${uid}-dish-num-label`}
                  onChange={(next) => onChange({ ...value, showDishNumbers: next })}
                />
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {LAYOUT_PRESET_ORDER.map((lid) => {
                const lMeta = layoutLabel(lid);
                const selected = value.layoutPreset === lid;
                return (
                  <button
                    key={lid}
                    type="button"
                    disabled={!canManage || busy}
                    onClick={() => onChange({ ...value, layoutPreset: lid })}
                    className={`rounded-[4px] border p-2.5 text-left transition-colors ${UI_INTERACTION.focusButton} ${
                      selected
                        ? 'border-primary bg-primary-soft/60 ring-1 ring-primary'
                        : 'border-hairline bg-canvas hover:border-primary'
                    }`}
                  >
                    <div className="text-xs font-medium text-ink">{lMeta.title}</div>
                    <div className="text-[11px] text-ink-muted mt-0.5 leading-snug">{lMeta.desc}</div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 3. Typography & Corner Style */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor={`${uid}-font-pairing`} className="block text-xs font-medium text-ink mb-1">
                {pick('3. คู่ฟอนต์ออฟไลน์ (Typography)', '3. ຄູ່ຟອນຕ໌ອອບໄລນ໌ (Typography)', '3. Offline Font Pairing')}
              </label>
              <select
                id={`${uid}-font-pairing`}
                disabled={!canManage || busy}
                value={value.fontPairing}
                onChange={(e) =>
                  onChange({ ...value, fontPairing: e.target.value as GuestFontPairingId })
                }
                className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
              >
                {FONT_PAIRING_ORDER.map((fid) => (
                  <option key={fid} value={fid}>
                    {fontLabel(fid)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-corner-radius`} className="block text-xs font-medium text-ink mb-1">
                {pick('ความโค้งมุมการ์ดและปุ่ม (Corner Geometry)', 'ຄວາມໂຄ້ງມຸມກາດ ແລະ ປຸ່ມ', 'Corner Geometry')}
              </label>
              <select
                id={`${uid}-corner-radius`}
                disabled={!canManage || busy}
                value={value.cornerRadius}
                onChange={(e) =>
                  onChange({ ...value, cornerRadius: e.target.value as GuestCornerRadiusId })
                }
                className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
              >
                {CORNER_RADIUS_ORDER.map((cid) => (
                  <option key={cid} value={cid}>
                    {cornerLabel(cid)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {/* 4. Custom Accent Override + WCAG AA Contrast Guard */}
          <div className="rounded-[4px] border border-hairline bg-canvas p-3.5 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor={`${uid}-accent-hex`} className="text-xs font-medium text-ink">
                {pick(
                  '4. สีแบรนด์หลักกำหนดเอง (Custom Accent Override)',
                  '4. ສີແບຣນຫຼັກກຳນົດເອງ (Custom Accent Override)',
                  '4. Custom Brand Accent Color (Optional)'
                )}
              </label>
              {value.customAccentHex && (
                <button
                  type="button"
                  disabled={!canManage || busy}
                  onClick={() => {
                    onChange({ ...value, customAccentHex: null });
                    setHexInput('');
                  }}
                  className="text-[11px] font-medium text-primary hover:underline"
                >
                  {pick('คืนค่าสีตามธีม', 'ຄືນຄ່າສີຕາມທີມ', 'Reset to theme default')}
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <input
                type="color"
                aria-label={pick('เลือกสีแบรนด์หลัก', 'ເລືອກສີແບຣນຫຼັກ', 'Pick accent color')}
                disabled={!canManage || busy}
                value={rawCustomHex ?? presetSeed.accent}
                onChange={(e) => {
                  const next = normalizeHexColor(e.target.value);
                  setHexInput(next ?? '');
                  onChange({ ...value, customAccentHex: next });
                }}
                className="h-10 w-12 cursor-pointer rounded-[4px] border border-hairline bg-canvas p-1"
              />
              <input
                id={`${uid}-accent-hex`}
                type="text"
                maxLength={7}
                disabled={!canManage || busy}
                placeholder={presetSeed.accent}
                value={hexInput}
                onChange={(e) => {
                  const raw = e.target.value;
                  setHexInput(raw);
                  const valid = normalizeHexColor(raw);
                  if (!raw.trim()) {
                    onChange({ ...value, customAccentHex: null });
                  } else if (valid) {
                    onChange({ ...value, customAccentHex: valid });
                  }
                }}
                className={`h-10 w-36 rounded-[4px] border border-hairline bg-canvas px-3 font-mono-num text-xs uppercase text-ink ${UI_INTERACTION.focusControl}`}
              />
              {rawCustomHex ? (
                customNeedsWcagFix ? (
                  <div className="flex flex-wrap items-center gap-2 text-[11px] text-amber-800 bg-amber-50 border border-amber-300 rounded-[4px] px-2.5 py-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                    <span>
                      {pick(
                        `สีที่เลือก (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))}) ต่ำกว่า AA 4.5:1 — ระบบจะปรับอัตโนมัติในเมนูจริง`,
                        `ສີທີ່ເລືອກ (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))}) ຕ່ຳກວ່າ AA 4.5:1 — ລະບົບຈະປັບອັດຕະໂນມັດ`,
                        `Selected color (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))}) is below WCAG AA 4.5:1`
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={!canManage || busy}
                      onClick={handleAutoFixAccentContrast}
                      className={`inline-flex items-center gap-1 rounded-[48px] border border-amber-700 bg-canvas px-2.5 py-0.5 font-medium text-amber-900 hover:bg-amber-100 ${UI_INTERACTION.focusButton}`}
                    >
                      <Wand2 className="h-3 w-3" />
                      <span>{pick('ปรับสีให้ผ่าน 4.5:1', 'ປັບສີໃຫ້ຜ່ານ 4.5:1', 'Auto-Fix >= 4.5:1')}</span>
                    </button>
                  </div>
                ) : (
                  <span className="inline-flex items-center gap-1 rounded-[48px] border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[11px] font-medium text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>
                      {pick(
                        `ผ่านเกณฑ์ WCAG AA (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))})`,
                        `ຜ່ານເກນ WCAG AA (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))})`,
                        `WCAG AA Passed (${formatRatio(Math.min(rawButtonContrast, rawCanvasContrast))})`
                      )}
                    </span>
                  </span>
                )
              ) : (
                <span className="text-[11px] text-ink-muted">
                  {pick('กำลังใช้สีมาตรฐานของธีมที่เลือก', 'ກຳລັງໃຊ້ສີມາດຕະຖານຂອງທີມທີ່ເລືອກ', 'Using curated theme palette color')}
                </span>
              )}
            </div>
          </div>

          {/* 5. Logo, Hero Banner & Tagline */}
          <div className="rounded-[4px] border border-hairline bg-canvas p-3.5 space-y-3">
            <div className="text-xs font-medium text-ink">
              {pick('5. โลโก้ร้าน ภาพ Hero Banner และคำโปรยแบรนด์', '5. ໂລໂກ້ຮ້ານ ພາບ Hero Banner ແລະ ຄຳຂວັນແບຣນ', '5. Brand Logo, Hero Banner & Tagline')}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Logo Upload */}
              <div className="rounded-[4px] border border-hairline bg-surface-1 p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-medium text-ink">
                  <span>{pick('โลโก้ร้าน (สี่เหลี่ยมจัตุรัส)', 'ໂລໂກ້ຮ້ານ', 'Store Logo')}</span>
                  {value.logoImageFile && (
                    <button
                      type="button"
                      disabled={!canManage || busy}
                      onClick={() => void onUploadBrandImage('LOGO', null)}
                      className="inline-flex items-center gap-1 text-danger hover:underline"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{pick('ลบ', 'ລຶບ', 'Remove')}</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2.5">
                  {logoPreviewUrl ? (
                    <img
                      src={logoPreviewUrl}
                      alt="Brand Logo"
                      className="h-12 w-12 rounded-full border border-hairline object-cover shrink-0 bg-canvas"
                    />
                  ) : (
                    <div className="h-12 w-12 rounded-full border border-dashed border-hairline bg-canvas flex items-center justify-center text-ink-muted shrink-0">
                      <ImagePlus className="h-4 w-4" />
                    </div>
                  )}
                  <input
                    ref={logoInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleFilePick('LOGO', e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={!canManage || busy}
                    onClick={() => logoInputRef.current?.click()}
                    className={`h-9 rounded-[48px] border border-hairline bg-canvas px-3 text-[11px] font-medium text-ink hover:border-primary ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('อัปโหลดโลโก้', 'ອັບໂຫຼດໂລໂກ້', 'Upload Logo')}
                  </button>
                </div>
              </div>

              {/* Hero Image Upload */}
              <div className="rounded-[4px] border border-hairline bg-surface-1 p-2.5 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-medium text-ink">
                  <span>{pick('ภาพ Hero Banner แนวนอน', 'ພາບ Hero Banner ແນວນອນ', 'Hero Cover Banner')}</span>
                  {value.heroImageFile && (
                    <button
                      type="button"
                      disabled={!canManage || busy}
                      onClick={() => void onUploadBrandImage('HERO', null)}
                      className="inline-flex items-center gap-1 text-danger hover:underline"
                    >
                      <Trash2 className="h-3 w-3" />
                      <span>{pick('ลบ', 'ລຶບ', 'Remove')}</span>
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2.5">
                  {heroPreviewUrl ? (
                    <img
                      src={heroPreviewUrl}
                      alt="Hero Banner"
                      className="h-12 w-20 rounded-[4px] border border-hairline object-cover shrink-0 bg-canvas"
                    />
                  ) : (
                    <div className="h-12 w-20 rounded-[4px] border border-dashed border-hairline bg-canvas flex items-center justify-center text-ink-muted shrink-0">
                      <ImagePlus className="h-4 w-4" />
                    </div>
                  )}
                  <input
                    ref={heroInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="hidden"
                    onChange={(e) => {
                      void handleFilePick('HERO', e.target.files?.[0]);
                      e.target.value = '';
                    }}
                  />
                  <button
                    type="button"
                    disabled={!canManage || busy}
                    onClick={() => heroInputRef.current?.click()}
                    className={`h-9 rounded-[48px] border border-hairline bg-canvas px-3 text-[11px] font-medium text-ink hover:border-primary ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('อัปโหลดภาพปก', 'ອັບໂຫຼດພາບປົກ', 'Upload Cover')}
                  </button>
                </div>
              </div>
            </div>

            <div>
              <label htmlFor={`${uid}-tagline`} className="block text-[11px] text-ink-muted mb-1">
                {pick(
                  'คำโปรย / สโลแกนต้อนรับลูกค้า (สูงสุด 120 ตัวอักษร)',
                  'ຄຳຂວັນຕ້ອນຮັບລູກຄ້າ (ສູງສຸດ 120 ຕົວອັກສອນ)',
                  'Hero Welcome Tagline (max 120 chars)'
                )}
              </label>
              <input
                id={`${uid}-tagline`}
                type="text"
                maxLength={120}
                disabled={!canManage || busy}
                placeholder={pick(
                  'เช่น คั่วสดทุกเช้า หมักแป้ง 48 ชั่วโมง ปรุงจานต่อจาน',
                  'ເຊັ່ນ ຂົ້ວສົດທຸກເຊົ້າ ປຸງແຕ່ງສົດຈານຕໍ່ຈານ',
                  'e.g. Small-batch roasted coffee & slow-fermented sourdough daily'
                )}
                value={value.heroTagline}
                onChange={(e) => onChange({ ...value, heroTagline: e.target.value })}
                className={`h-10 w-full rounded-[4px] border border-hairline bg-surface-1 px-3 text-xs text-ink ${UI_INTERACTION.focusControl}`}
              />
            </div>

            <div>
              <div className="text-[11px] text-ink-muted mb-1">
                {pick(
                  'จุดเด่น / มาตรฐานความพิถีพิถันของร้าน (แสดงท้ายเมนูสูงสุด 4 ข้อ)',
                  'ຈຸດເດັ່ນ / ມາດຕະຖານຂອງຮ້ານ (ສະແດງທ້າຍເມນູສູງສຸດ 4 ຂໍ້)',
                  'Brand Craft Highlights (optional footer cards, max 4)'
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {[0, 1, 2, 3].map((idx) => (
                  <input
                    key={idx}
                    type="text"
                    maxLength={60}
                    disabled={!canManage || busy}
                    aria-label={pick(`จุดเด่นข้อที่ ${idx + 1}`, `ຈຸດເດັ່ນຂໍ້ທີ ${idx + 1}`, `Highlight ${idx + 1}`)}
                    placeholder={pick(`จุดเด่น #${idx + 1}`, `ຈຸດເດັ່ນ #${idx + 1}`, `Highlight #${idx + 1}`)}
                    value={highlightDrafts[idx] ?? ''}
                    onChange={(e) => updateHighlight(idx, e.target.value)}
                    className={`h-9 rounded-[4px] border border-hairline bg-surface-1 px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                  />
                ))}
              </div>
            </div>
          </div>
        </div>

        {/* Live 375px Mobile Preview Column */}
        <div className="xl:col-span-5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
              <Smartphone className="h-4 w-4 text-primary" />
              <span>{pick('ตัวอย่างจอมือถือจริง (375px)', 'ຕົວຢ່າງຈໍມືຖືຈິງ (375px)', 'Live 375px Mobile Preview')}</span>
            </span>
            <div className="flex items-center gap-1.5">
              <div className="inline-flex rounded-[48px] border border-hairline bg-canvas p-0.5 text-[11px]">
                {(['lo', 'th', 'en'] as const).map((langOpt) => (
                  <button
                    key={langOpt}
                    type="button"
                    onClick={() => setPreviewLocale(langOpt)}
                    className={`rounded-[48px] px-2.5 py-0.5 font-medium ${
                      previewLocale === langOpt
                        ? 'bg-primary text-white'
                        : 'text-ink-muted hover:text-ink'
                    }`}
                  >
                    {langOpt === 'lo' ? 'ລາວ' : langOpt === 'th' ? 'ไทย' : 'EN'}
                  </button>
                ))}
              </div>
              <button
                type="button"
                disabled={previewLoading}
                onClick={() => void fetchPreview(value, previewLocale)}
                title={pick('รีเฟรชตัวอย่าง', 'ໂຫຼດຕົວຢ່າງໃໝ່', 'Refresh preview')}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-muted hover:text-primary ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${previewLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          <div className="rounded-[24px] border-2 border-hairline bg-canvas p-2 shadow-sm max-w-[395px] mx-auto">
            {previewHtml ? (
              <iframe
                title={pick(
                  'ตัวอย่างหน้าสั่งอาหารบนมือถือ 375px',
                  'ຕົວຢ່າງໜ້າສັ່ງອາຫານເທິງມືຖື 375px',
                  'Guest Mobile Menu Live Preview (375px)'
                )}
                srcDoc={previewHtml}
                sandbox="allow-scripts"
                className="w-full h-[640px] rounded-[16px] border border-hairline bg-canvas block"
              />
            ) : (
              <div className="h-[640px] rounded-[16px] border border-dashed border-hairline bg-surface-1 flex items-center justify-center p-6 text-center text-xs text-ink-muted">
                {pick(
                  'กำลังโหลดตัวอย่างหน้าเมนูมือถือ...',
                  'ກຳລັງໂຫຼດຕົວຢ່າງໜ້າເມນູມືຖື...',
                  'Loading live mobile menu preview...'
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
