/**
 * RUBE-STOCK-POS v3.1 Product Editorial Studio Artwork Card
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import React from 'react';
import { AlertTriangle } from 'lucide-react';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { resolveBackendAssetUrl } from '../../api/pos-transport.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { CatalogVariantDetailDto } from '../../types.ts';

export const ProductEditorialArtwork: React.FC<{
  item: CatalogVariantDetailDto;
  inCartQtyMilli: number;
}> = React.memo(({ item, inCartQtyMilli }) => {
  const { pick } = useI18n();
  const isCafe = item.categoryId === 'CAT-CAFE' || item.isComposite || item.kitchenStation === 'BAR' || item.kitchenStation === 'MAIN';
  const isScale = item.isWeightedScale;
  const outOfStock = !item.isComposite && item.inStockMilli <= 0;
  const lowStock =
    !item.isComposite && item.inStockMilli > 0 && item.inStockMilli <= item.lowStockThresholdMilli;
  const photoUrl = resolveBackendAssetUrl(item.imageUrl);

  // Deterministic visual offset per SKU so items within a category remain distinct at a glance
  let hash = 0;
  for (let i = 0; i < item.id.length; i++) {
    hash = (hash * 31 + item.id.charCodeAt(i)) | 0;
  }
  const shiftX = Math.abs(hash % 56);
  const shiftR = 46 + Math.abs((hash >> 3) % 32);

  return (
    <div className="relative h-[132px] w-full overflow-hidden bg-[#f8f9fa] border-b border-[#dadce0]">
      {photoUrl ? (
        <img
          src={photoUrl}
          alt={item.itemName}
          loading="lazy"
          className={`h-full w-full object-cover ${outOfStock ? 'opacity-55 grayscale' : ''}`}
        />
      ) : isCafe ? (
        /* Warm editorial espresso / tea botanical studio composition */
        <svg
          viewBox="0 0 360 132"
          className={`h-full w-full object-cover ${outOfStock ? 'opacity-55 grayscale' : ''}`}
          aria-hidden="true"
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <linearGradient id={`cafe-${item.id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#2b1d16" />
              <stop offset="55%" stopColor="#6f4730" />
              <stop offset="100%" stopColor="#d7b490" />
            </linearGradient>
          </defs>
          <rect width="360" height="132" fill={`url(#cafe-${item.id})`} />
          <circle cx={260 + shiftX} cy="104" r={shiftR} fill="#f3dfc6" fillOpacity="0.2" />
          <circle cx={230 + shiftX} cy="38" r="32" fill="#ffffff" fillOpacity="0.12" />
          <circle cx={72 + (shiftX >> 1)} cy="100" r="8" fill="#1b110c" fillOpacity="0.55" />
          <circle cx={92 + (shiftX >> 1)} cy="106" r="7" fill="#1b110c" fillOpacity="0.55" />
          <circle cx={110 + (shiftX >> 1)} cy="98" r="8" fill="#1b110c" fillOpacity="0.55" />
        </svg>
      ) : isScale ? (
        /* Crisp butcher / fresh-market architectural composition */
        <svg
          viewBox="0 0 360 132"
          className={`h-full w-full object-cover ${outOfStock ? 'opacity-55 grayscale' : ''}`}
          aria-hidden="true"
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <linearGradient id={`scale-${item.id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#3c1f23" />
              <stop offset="60%" stopColor="#8f4049" />
              <stop offset="100%" stopColor="#e8b8be" />
            </linearGradient>
          </defs>
          <rect width="360" height="132" fill={`url(#scale-${item.id})`} />
          <path
            d="M0 94 Q110 68 210 96 T360 82 L360 132 L0 132 Z"
            fill="#ffffff"
            fillOpacity="0.16"
          />
          <rect
            x={224 + (shiftX >> 1)}
            y="22"
            width="88"
            height="44"
            rx="2"
            fill="#ffffff"
            fillOpacity="0.14"
          />
        </svg>
      ) : (
        /* Clean architectural retail / glacial hydration composition */
        <svg
          viewBox="0 0 360 132"
          className={`h-full w-full object-cover ${outOfStock ? 'opacity-55 grayscale' : ''}`}
          aria-hidden="true"
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <linearGradient id={`ret-${item.id}`} x1="0" y1="0" x2="1" y2="1">
              <stop offset="0%" stopColor="#13293d" />
              <stop offset="55%" stopColor="#2b5876" />
              <stop offset="100%" stopColor="#9bc1dc" />
            </linearGradient>
          </defs>
          <rect width="360" height="132" fill={`url(#ret-${item.id})`} />
          <circle cx={265 + shiftX} cy="30" r={shiftR} fill="#ffffff" fillOpacity="0.14" />
          <path
            d="M0 102 C90 80 180 118 360 86 L360 132 L0 132 Z"
            fill="#ffffff"
            fillOpacity="0.18"
          />
        </svg>
      )}

      {/* Subtle top-left monochrome metadata + stock alert tags */}
      <div className="absolute left-3 top-3 flex flex-wrap items-center gap-1.5">
        <span className="rounded-[4px] bg-white/95 px-2 py-0.5 text-[11px] font-medium text-ink">
          {item.isComposite
            ? pick('สูตร BOM', 'ສູດ BOM', 'BOM Recipe')
            : item.isWeightedScale
              ? pick('ชั่งน้ำหนัก กก.', 'ຊັ່ງນ້ຳໜັກ ກກ.', 'Weighted kg')
              : item.sku}
        </span>
        {outOfStock ? (
          <span className="rounded-[4px] bg-ink px-2 py-0.5 text-[11px] font-medium text-white">
            {pick('สินค้าหมด', 'ສິນຄ້າໝົດ', 'Out of Stock')}
          </span>
        ) : lowStock ? (
          <span className="rounded-[4px] border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink">
            {pick('ใกล้หมด', 'ໃກ້ໝົດ', 'Low Stock')}
          </span>
        ) : null}
      </div>

      {/* Active In-Cart Counter Pill (Google Blue #1a73e8 48px pill) */}
      {inCartQtyMilli > 0 && (
        <div className="absolute right-3 top-3 rounded-[48px] bg-primary px-3 py-1 text-xs font-medium text-white tabular-nums-google">
          {pick('ในบิล', 'ໃນບິນ', 'In Bill')}{' '}
          {item.isWeightedScale
            ? formatMilliUnitsToQtyString(inCartQtyMilli, item.unitName)
            : `${Math.round(inCartQtyMilli / 1000)} ${item.unitName}`}
        </div>
      )}
    </div>
  );
});
ProductEditorialArtwork.displayName = 'ProductEditorialArtwork';
