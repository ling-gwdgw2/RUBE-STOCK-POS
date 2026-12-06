/**
 * RUBE-STOCK-POS v3.1 Floating Cutout Product Stage Artwork
 * Renders user photos or clean floating studio cutout illustrations with
 * soft ambient aura, elliptical ground shadow, bottom white feathering fade,
 * and LCP-aware image fetch priority.
 */

import React, { useId } from 'react';
import type { BusinessProfile } from '../../../../../shared-contracts/src/ipc-commands.ts';
import { resolveBackendAssetUrl } from '../../api/pos-transport.ts';
import type { CatalogVariantDetailDto } from '../../types.ts';

function detectIllustrationKind(
  item: CatalogVariantDetailDto,
  profile?: BusinessProfile
): 'CONSTRUCTION_MATERIAL' | 'MATCHA_TEA' | 'BOBA_LATTE' | 'FRESH_PLATE' | 'BOTTLE_RETAIL' {
  if (profile === 'CONSTRUCTION' || item.categoryId?.startsWith('CAT-CONST-')) {
    return 'CONSTRUCTION_MATERIAL';
  }
  if (item.isWeightedScale) return 'FRESH_PLATE';
  const nameAndSku = `${item.itemName} ${item.sku}`.toLowerCase();
  const isCafe =
    item.categoryId === 'CAT-CAFE' ||
    item.isComposite ||
    item.kitchenStation === 'BAR' ||
    item.kitchenStation === 'MAIN';
  if (isCafe) {
    if (
      nameAndSku.includes('matcha') ||
      nameAndSku.includes('green') ||
      nameAndSku.includes('jasmine') ||
      nameAndSku.includes('greentea') ||
      nameAndSku.includes('honey') ||
      nameAndSku.includes('-ht-') ||
      nameAndSku.includes('-gt-') ||
      nameAndSku.includes('sencha') ||
      nameAndSku.includes('mint') ||
      item.id === 'VAR-CAFE-HONEYTEA'
    ) {
      return 'MATCHA_TEA';
    }
    return 'BOBA_LATTE';
  }
  return 'BOTTLE_RETAIL';
}

function isTransparentCutoutPhotoUrl(url: string): boolean {
  const clean = url.trim().toLowerCase();
  if (clean.startsWith('data:image/png') || clean.startsWith('data:image/webp')) {
    return true;
  }
  const pathOnly = clean.split('?')[0] ?? clean;
  return pathOnly.endsWith('.png') || pathOnly.endsWith('.webp');
}

export const ProductEditorialArtwork: React.FC<{
  item: CatalogVariantDetailDto;
  inCartQtyMilli: number;
  profile?: BusinessProfile | undefined;
  priority?: boolean | undefined;
}> = React.memo(({ item, profile, priority = false }) => {
  const uid = useId().replace(/:/g, '');
  const outOfStock = !item.isComposite && item.inStockMilli <= 0;
  const photoUrl = resolveBackendAssetUrl(item.imageUrl);
  const isTransparentPhoto = photoUrl ? isTransparentCutoutPhotoUrl(photoUrl) : false;
  const kind = detectIllustrationKind(item, profile);

  const auraGradient =
    kind === 'CONSTRUCTION_MATERIAL'
      ? 'radial-gradient(circle at 50% 58%, rgba(217, 119, 6, 0.18) 0%, rgba(100, 116, 139, 0.08) 48%, rgba(255,255,255,0) 76%)'
      : kind === 'MATCHA_TEA'
        ? 'radial-gradient(circle at 50% 56%, rgba(134, 197, 132, 0.24) 0%, rgba(134, 197, 132, 0.06) 46%, rgba(255,255,255,0) 74%)'
        : kind === 'BOBA_LATTE'
          ? 'radial-gradient(circle at 50% 56%, rgba(186, 134, 86, 0.24) 0%, rgba(186, 134, 86, 0.06) 46%, rgba(255,255,255,0) 74%)'
          : kind === 'FRESH_PLATE'
            ? 'radial-gradient(circle at 50% 58%, rgba(196, 108, 118, 0.20) 0%, rgba(196, 108, 118, 0.05) 48%, rgba(255,255,255,0) 74%)'
            : 'radial-gradient(circle at 50% 56%, rgba(56, 146, 224, 0.20) 0%, rgba(56, 146, 224, 0.05) 48%, rgba(255,255,255,0) 74%)';

  if (photoUrl && !isTransparentPhoto) {
    /* Opaque full-background photo (e.g. restaurant JPG): wide rounded inset studio frame */
    return (
      <div className="relative h-[136px] w-full px-3.5 pt-1 pb-2.5 select-none">
        <div className="relative h-full w-full overflow-hidden rounded-xl bg-surface-1 shadow-[0_6px_16px_-6px_rgba(16,24,40,0.16)]">
          <img
            src={photoUrl}
            alt={item.itemName}
            width={320}
            height={136}
            loading={priority ? 'eager' : 'lazy'}
            fetchPriority={priority ? 'high' : 'auto'}
            decoding={priority ? 'sync' : 'async'}
            className={`h-full w-full object-cover transition-transform duration-200 group-hover:scale-[1.04] ${
              outOfStock ? 'opacity-45 grayscale' : ''
            }`}
          />
        </div>
      </div>
    );
  }

  return (
    <div
      className="relative h-[132px] w-full flex items-center justify-center px-4 overflow-hidden select-none"
      style={{ background: auraGradient }}
    >
      {photoUrl ? (
        /* Genuine transparent PNG/WebP cutout photo: floats seamlessly with drop shadow + white mist fade */
        <img
          src={photoUrl}
          alt={item.itemName}
          width={240}
          height={132}
          loading={priority ? 'eager' : 'lazy'}
          fetchPriority={priority ? 'high' : 'auto'}
          decoding={priority ? 'sync' : 'async'}
          className={`relative z-0 h-[126px] w-auto max-w-[88%] object-contain transition-transform duration-200 group-hover:scale-[1.04] drop-shadow-[0_14px_18px_rgba(16,24,40,0.16)] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
        />
      ) : kind === 'CONSTRUCTION_MATERIAL' ? (
        /* Floating Construction Materials Cutout (Cement Sack + Steel Bar Stack) */
        <svg
          viewBox="0 0 180 132"
          className={`relative z-0 h-[126px] w-[160px] transition-transform duration-200 group-hover:scale-[1.04] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`cm-bag-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#f3e8d8" />
              <stop offset="55%" stopColor="#d6c2a8" />
              <stop offset="100%" stopColor="#a89176" />
            </linearGradient>
            <linearGradient id={`cm-steel-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#64748b" />
              <stop offset="50%" stopColor="#94a3b8" />
              <stop offset="100%" stopColor="#475569" />
            </linearGradient>
            <radialGradient id={`cm-shd-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#334155" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#334155" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="90" cy="117" rx="54" ry="10" fill={`url(#cm-shd-${uid})`} />
          {/* Steel beams / PVC pipes behind sack */}
          <rect x="96" y="34" width="44" height="10" rx="4" transform="rotate(-12 118 39)" fill={`url(#cm-steel-${uid})`} />
          <rect x="98" y="48" width="44" height="10" rx="4" transform="rotate(-12 120 53)" fill={`url(#cm-steel-${uid})`} />
          {/* Heavy kraft cement/material bag */}
          <path
            d="M46 32 C46 27 52 24 62 24 L110 24 C120 24 126 27 126 32 L130 105 C130 112 122 116 112 116 L60 116 C50 116 42 112 42 105 Z"
            fill={`url(#cm-bag-${uid})`}
            stroke="#b59d82"
            strokeWidth="1.2"
          />
          {/* Safety amber & slate industrial band */}
          <rect x="44" y="54" width="84" height="26" fill="#d97706" fillOpacity="0.88" />
          <rect x="54" y="61" width="48" height="4.5" rx="2" fill="#ffffff" fillOpacity="0.92" />
          <rect x="54" y="69" width="32" height="3" rx="1.5" fill="#fef3c7" fillOpacity="0.85" />
          {/* Fold crease highlight */}
          <path d="M52 29 L120 29" stroke="#ffffff" strokeOpacity="0.55" strokeWidth="2" strokeLinecap="round" />
        </svg>
      ) : kind === 'BOBA_LATTE' ? (
        /* Floating Iced Boba / Milk Tea Cup Cutout Illustration */
        <svg
          viewBox="0 0 180 132"
          className={`relative z-0 h-[126px] w-[160px] transition-transform duration-200 group-hover:scale-[1.04] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`boba-liq-${uid}`} x1="0" y1="0" x2="0.15" y2="1">
              <stop offset="0%" stopColor="#e8c8a2" />
              <stop offset="45%" stopColor="#b87e4b" />
              <stop offset="100%" stopColor="#6a3d20" />
            </linearGradient>
            <linearGradient id={`boba-rim-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#f3f4f6" />
              <stop offset="50%" stopColor="#ffffff" />
              <stop offset="100%" stopColor="#e5e7eb" />
            </linearGradient>
            <linearGradient id={`boba-shine-${uid}`} x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#ffffff" stopOpacity="0.48" />
              <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
            </linearGradient>
            <radialGradient id={`boba-shd-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#5c361d" stopOpacity="0.34" />
              <stop offset="100%" stopColor="#5c361d" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="90" cy="118" rx="46" ry="10" fill={`url(#boba-shd-${uid})`} />
          {/* Cup body */}
          <path
            d="M52 28 L128 28 L119 112 C118 117 107 120 90 120 C73 120 62 117 61 112 Z"
            fill={`url(#boba-liq-${uid})`}
          />
          {/* Ice cubes floating near top */}
          <rect x="64" y="31" width="17" height="14" rx="4" transform="rotate(-8 72 38)" fill="#fff6eb" fillOpacity="0.62" />
          <rect x="85" y="29" width="18" height="15" rx="4" transform="rotate(10 94 36)" fill="#fff6eb" fillOpacity="0.56" />
          <rect x="103" y="34" width="14" height="13" rx="3.5" transform="rotate(-12 110 40)" fill="#fff6eb" fillOpacity="0.48" />
          {/* Tapioca pearls at base */}
          <g fill="#231209" fillOpacity="0.82">
            <circle cx="72" cy="107" r="5.2" />
            <circle cx="84" cy="110" r="5.5" />
            <circle cx="96" cy="109" r="5.3" />
            <circle cx="107" cy="106" r="5.0" />
            <circle cx="78" cy="99" r="4.6" />
            <circle cx="91" cy="101" r="4.8" />
            <circle cx="103" cy="98" r="4.5" />
          </g>
          {/* Specular glass reflection */}
          <path d="M58 34 L70 34 L67 110 L62 110 Z" fill={`url(#boba-shine-${uid})`} />
          {/* Cup rim ellipse */}
          <ellipse cx="90" cy="28" rx="40" ry="7.5" fill={`url(#boba-rim-${uid})`} stroke="#d1d5db" strokeWidth="1.2" />
          <ellipse cx="90" cy="28" rx="35" ry="5" fill="#d9ad7c" fillOpacity="0.5" />
        </svg>
      ) : kind === 'MATCHA_TEA' ? (
        /* Floating Iced Matcha / Honey Jasmine Green Tea Cup Cutout */
        <svg
          viewBox="0 0 180 132"
          className={`relative z-0 h-[126px] w-[160px] transition-transform duration-200 group-hover:scale-[1.04] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`matcha-liq-${uid}`} x1="0" y1="0" x2="0.1" y2="1">
              <stop offset="0%" stopColor="#d9ecc4" />
              <stop offset="48%" stopColor="#8ebf74" />
              <stop offset="100%" stopColor="#4f7f3e" />
            </linearGradient>
            <radialGradient id={`matcha-shd-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#3c662e" stopOpacity="0.32" />
              <stop offset="100%" stopColor="#3c662e" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="90" cy="118" rx="46" ry="10" fill={`url(#matcha-shd-${uid})`} />
          <path
            d="M52 28 L128 28 L119 112 C118 117 107 120 90 120 C73 120 62 117 61 112 Z"
            fill={`url(#matcha-liq-${uid})`}
          />
          {/* Soft cream/honey swirl */}
          <path d="M58 68 Q78 58 95 70 T122 65 L119 112 C118 117 107 120 90 120 C73 120 62 117 61 112 Z" fill="#f6f9ec" fillOpacity="0.22" />
          {/* Ice cubes */}
          <rect x="65" y="31" width="16" height="14" rx="4" transform="rotate(-10 73 38)" fill="#f4fce3" fillOpacity="0.7" />
          <rect x="86" y="29" width="18" height="15" rx="4" transform="rotate(8 95 36)" fill="#f4fce3" fillOpacity="0.62" />
          <rect x="103" y="34" width="14" height="12" rx="3.5" transform="rotate(-14 110 40)" fill="#f4fce3" fillOpacity="0.52" />
          {/* Glass highlight */}
          <path d="M59 34 L70 34 L67 108 L62 108 Z" fill="#ffffff" fillOpacity="0.42" />
          {/* Cup rim */}
          <ellipse cx="90" cy="28" rx="40" ry="7.5" fill="#ffffff" stroke="#d1d5db" strokeWidth="1.2" />
          <ellipse cx="90" cy="28" rx="35" ry="5" fill="#a8d18d" fillOpacity="0.48" />
        </svg>
      ) : kind === 'FRESH_PLATE' ? (
        /* Floating Porcelain Ceramic Plate Fresh Cut Cutout */
        <svg
          viewBox="0 0 180 132"
          className={`relative z-0 h-[124px] w-[166px] transition-transform duration-200 group-hover:scale-[1.04] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`meat-grad-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#d46872" />
              <stop offset="55%" stopColor="#a83e49" />
              <stop offset="100%" stopColor="#7a242d" />
            </linearGradient>
            <radialGradient id={`plate-shd-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#181a1f" stopOpacity="0.22" />
              <stop offset="100%" stopColor="#181a1f" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="90" cy="108" rx="66" ry="13" fill={`url(#plate-shd-${uid})`} />
          {/* White ceramic plate */}
          <ellipse cx="90" cy="90" rx="64" ry="22" fill="#f9fafb" stroke="#e5e7eb" strokeWidth="1.5" />
          <ellipse cx="90" cy="89" rx="48" ry="14" fill="#f3f4f6" stroke="#e5e7eb" strokeWidth="1" />
          {/* Layered fresh marbled slices */}
          <path d="M52 78 C54 58 78 48 106 52 C125 55 134 68 128 82 C122 93 96 97 72 93 C58 91 50 86 52 78 Z" fill={`url(#meat-grad-${uid})`} />
          <path d="M64 72 C76 62 96 60 116 66" stroke="#fde8e8" strokeWidth="3.5" strokeLinecap="round" fill="none" strokeOpacity="0.72" />
          <path d="M68 82 C84 74 102 74 118 79" stroke="#fde8e8" strokeWidth="2.5" strokeLinecap="round" fill="none" strokeOpacity="0.6" />
          {/* Fresh herb garnish */}
          <ellipse cx="116" cy="54" rx="10" ry="5" transform="rotate(-24 116 54)" fill="#2e7d32" />
          <ellipse cx="123" cy="59" rx="8" ry="4" transform="rotate(14 123 59)" fill="#43a047" />
        </svg>
      ) : (
        /* Floating Chilled Glacier Beverage Bottle Cutout */
        <svg
          viewBox="0 0 180 132"
          className={`relative z-0 h-[126px] w-[160px] transition-transform duration-200 group-hover:scale-[1.04] ${
            outOfStock ? 'opacity-45 grayscale' : ''
          }`}
          aria-hidden="true"
        >
          <defs>
            <linearGradient id={`btl-body-${uid}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#e0f2fe" />
              <stop offset="48%" stopColor="#7dd3fc" />
              <stop offset="100%" stopColor="#0284c7" />
            </linearGradient>
            <radialGradient id={`btl-shd-${uid}`} cx="50%" cy="50%" r="50%">
              <stop offset="0%" stopColor="#0369a1" stopOpacity="0.28" />
              <stop offset="100%" stopColor="#0369a1" stopOpacity="0" />
            </radialGradient>
          </defs>
          <ellipse cx="90" cy="118" rx="34" ry="8.5" fill={`url(#btl-shd-${uid})`} />
          {/* Bottle cap */}
          <rect x="81" y="14" width="18" height="10" rx="2.5" fill="#1a73e8" />
          <rect x="80" y="23" width="20" height="3.5" rx="1.5" fill="#174ea6" />
          {/* Bottle shoulders & body */}
          <path
            d="M82 26 L98 26 L108 42 C110 45 111 49 111 54 L111 108 C111 114 105 118 90 118 C75 118 69 114 69 108 L69 54 C69 49 70 45 72 42 Z"
            fill={`url(#btl-body-${uid})`}
            stroke="#bae6fd"
            strokeWidth="1.2"
          />
          {/* Minimalist label band */}
          <rect x="69.5" y="62" width="41" height="24" fill="#ffffff" fillOpacity="0.88" />
          <rect x="76" y="70" width="28" height="3.5" rx="1.75" fill="#1a73e8" fillOpacity="0.8" />
          <rect x="81" y="76.5" width="18" height="2.5" rx="1.25" fill="#94a3b8" fillOpacity="0.7" />
          {/* Vertical specular reflection */}
          <path d="M75 46 L81 46 L81 110 L75 110 Z" fill="#ffffff" fillOpacity="0.45" />
        </svg>
      )}

      {/* Signature Floating Cutout bottom white mist fade (blends product base into pure white footer) */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 bottom-0 h-11 z-[1]"
        style={{
          background:
            'linear-gradient(to top, #ffffff 10%, rgba(255,255,255,0.72) 48%, rgba(255,255,255,0) 100%)',
        }}
      />
    </div>
  );
});
ProductEditorialArtwork.displayName = 'ProductEditorialArtwork';
