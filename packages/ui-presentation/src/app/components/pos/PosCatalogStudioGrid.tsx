/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCatalogStudioGrid
 * Floating Cutout Product Card Grid — clean white rounded cards on soft workspace backdrop,
 * muted top-left category label, subtle top-right expand/in-cart indicator,
 * floating center product stage with feathered bottom mist, and bottom-right squircle `+` action.
 */

import React, { type Dispatch, type SetStateAction } from 'react';
import { Maximize2, Plus, Search } from 'lucide-react';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import type { BusinessProfile } from '../../../../../shared-contracts/src/ipc-commands.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { CatalogVariantDetailDto } from '../../types.ts';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { ProductEditorialArtwork } from './ProductEditorialArtwork.tsx';

export interface PosCatalogStudioGridProps {
  categoriesById?: Map<string, string> | undefined;
  handleProductSelect: (variant: CatalogVariantDetailDto) => void;
  inCartQtyByVariant: Map<string, number>;
  posSubView: 'STUDIO_CARDS' | 'SCAN_LEDGER' | 'HELD_BILLS' | 'QR_ORDERS' | 'ORDER_HISTORY';
  profile?: BusinessProfile | undefined;
  searchQuery: string;
  selectedCategoryId: string;
  sellableCatalog: CatalogVariantDetailDto[];
  setSearchQuery: Dispatch<SetStateAction<string>>;
  setSelectedCategoryId: Dispatch<SetStateAction<string>>;
}

export const PosCatalogStudioGrid: React.FC<PosCatalogStudioGridProps> = ({
  categoriesById,
  handleProductSelect,
  inCartQtyByVariant,
  posSubView,
  profile,
  searchQuery,
  selectedCategoryId,
  sellableCatalog,
  setSearchQuery,
  setSelectedCategoryId,
}) => {
  const { money, pick } = useI18n();
  return (
    <>
      {posSubView === 'STUDIO_CARDS' &&
        (sellableCatalog.length === 0 ? (
          <div className="rube-card-elevated rounded-2xl py-16 px-6 text-center space-y-3">
            <Search className="h-9 w-9 text-ink-muted mx-auto" aria-hidden="true" />
            <p className="font-google-display text-[18px] font-semibold text-ink">
              {searchQuery.trim() || selectedCategoryId !== 'ALL'
                ? pick(
                    'ไม่พบสินค้าที่ตรงกับคำค้นหาหรือหมวดหมู่นี้',
                    'ບໍ່ພົບສິນຄ້າທີ່ຕົງກັບຄຳຄົ້ນຫາ ຫຼື ໝວດໝູ່ນີ້',
                    'No products match your search or category'
                  )
                : pick(
                    'ยังไม่มีรายการสินค้าในระบบ',
                    'ຍັງບໍ່ມີລາຍການສິນຄ້າໃນລະບົບ',
                    'No products in catalog yet'
                  )}
            </p>
            <p className="text-sm text-ink-muted">
              {searchQuery.trim() || selectedCategoryId !== 'ALL'
                ? pick(
                    'ลองล้างคำค้นหาหรือเลือกดูรายการขายทั้งหมด',
                    'ລອງລ້າງຄຳຄົ້ນຫາ ຫຼື ເລືອກເບິ່ງສິນຄ້າທັງໝົດ',
                    'Try clearing your search filter or viewing all items'
                  )
                : pick(
                    'ไปที่แท็บ “คลังสินค้า & PO” ด้านซ้ายเพื่อเพิ่มสินค้าใหม่เข้าหน้าร้าน',
                    'ໄປທີ່ແຖບ “ສາງສິນຄ້າ & PO” ດ້ານຊ້າຍເພື່ອເພີ່ມສິນຄ້າໃໝ່',
                    'Go to "Inventory & PO" on the sidebar to add new products'
                  )}
            </p>
            {(searchQuery.trim() || selectedCategoryId !== 'ALL') && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedCategoryId('ALL');
                }}
                className={`h-[42px] rounded-full border border-hairline bg-canvas px-6 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                {pick('ล้างคำค้นหา / ตัวกรอง', 'ລ້າງຄຳຄົ້ນຫາ / ຕົວກອງ', 'Clear Search / Filter')}
              </button>
            )}
          </div>
        ) : (
          <div
            role="tabpanel"
            id="pos-panel-STUDIO_CARDS"
            aria-labelledby="pos-tab-STUDIO_CARDS"
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4"
          >
            {sellableCatalog.map((item, idx) => {
              const outOfStock = !item.isComposite && item.inStockMilli <= 0;
              const lowStock =
                !item.isComposite &&
                item.inStockMilli > 0 &&
                item.inStockMilli <= item.lowStockThresholdMilli;
              const inCartQty = inCartQtyByVariant.get(item.id) ?? 0;

              const topCategoryLabel =
                (item.categoryId ? categoriesById?.get(item.categoryId) : undefined) ??
                (item.isComposite
                  ? profile === 'CONSTRUCTION'
                    ? pick('ชุดประกอบ', 'ຊຸດປະກອບ', 'Kit')
                    : pick('สูตร BOM', 'ສູດ BOM', 'BOM Recipe')
                  : item.isWeightedScale
                    ? pick('ชั่งน้ำหนัก', 'ຊັ່ງນ້ຳໜັກ', 'Weighted')
                    : item.sku);

              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => handleProductSelect(item)}
                  className={`group rube-cutout-card relative flex flex-col justify-between overflow-hidden rounded-2xl text-left ${UI_INTERACTION.focusButton} ${
                    idx >= 12 ? 'rube-deferred-card' : ''
                  } ${
                    inCartQty > 0
                      ? 'ring-2 ring-primary border-primary/50'
                      : outOfStock
                        ? 'opacity-80'
                        : ''
                  }`}
                >
                  {/* TOP META HEADER: Quiet Category Label (Left) + Expand / In-Cart Pill (Right) */}
                  <div className="flex items-center justify-between gap-2 px-4 pt-3.5 pb-0.5 w-full">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="truncate text-[11px] font-medium text-ink-muted">
                        {topCategoryLabel}
                      </span>
                      {outOfStock ? (
                        <span className="shrink-0 rounded-full border border-danger/30 bg-danger-soft px-2 py-0.5 text-[10px] font-semibold text-danger">
                          {pick('สินค้าหมด', 'ສິນຄ້າໝົດ', 'Out of stock')}
                        </span>
                      ) : lowStock ? (
                        <span className="shrink-0 rounded-full border border-warning/35 bg-warning-soft px-2 py-0.5 text-[10px] font-semibold text-warning">
                          {pick('ใกล้หมด', 'ໃກ້ໝົດ', 'Low stock')}
                        </span>
                      ) : null}
                    </div>

                    {inCartQty > 0 ? (
                      <span className="shrink-0 rounded-full bg-primary px-2.5 py-0.5 text-[11px] font-semibold text-white tabular-nums-google shadow-xs">
                        {item.isWeightedScale
                          ? formatMilliUnitsToQtyString(inCartQty, item.unitName)
                          : `${Math.round(inCartQty / 1000)} ${item.unitName}`}
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        className="shrink-0 text-ink-muted/65 transition-colors duration-150 group-hover:text-primary"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </span>
                    )}
                  </div>

                  {/* CENTER FLOATING CUTOUT STAGE */}
                  <div className="w-full -mt-1">
                    <ProductEditorialArtwork
                      item={item}
                      inCartQtyMilli={inCartQty}
                      profile={profile}
                      priority={idx < 6}
                    />
                  </div>

                  {/* BOTTOM FOOTER: Bold Title + Price/Stock (Left) & Squircle `+` Action (Right) */}
                  <div className="relative z-[2] -mt-2 px-4 pb-4 pt-1 flex items-end justify-between gap-2.5 w-full">
                    <div className="min-w-0 flex-1">
                      <h3 className="font-google-display text-[15px] font-semibold leading-snug tracking-[-0.15px] text-ink line-clamp-2">
                        {item.itemName}
                      </h3>
                      <div className="mt-0.5 flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                        <span className="font-google-display text-[15px] font-semibold tracking-[-0.2px] text-ink-soft tabular-nums-google">
                          {money(item.priceSatang)}
                          {item.isWeightedScale && (
                            <span className="text-[11px] font-normal text-ink-muted ml-0.5">
                              /{item.unitName}
                            </span>
                          )}
                        </span>
                        <span
                          className={`text-[11px] truncate ${
                            outOfStock
                              ? 'font-medium text-danger'
                              : lowStock
                                ? 'font-medium text-warning'
                                : 'text-ink-muted'
                          }`}
                        >
                          {item.isComposite && !item.useProduction
                            ? profile === 'CONSTRUCTION'
                              ? pick('· ชุดประกอบ', '· ຊຸດປະກອບ', '· Kit')
                              : pick('· สูตร BOM', '· ສູດ BOM', '· BOM')
                            : outOfStock
                              ? pick('· หมดสต็อก', '· ໝົດສະຕັອກ', '· 0 left')
                              : `· ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName).replace(/\.000 /, ' ')}`}
                        </span>
                      </div>
                    </div>

                    <span
                      aria-hidden="true"
                      className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border transition-all duration-150 ${
                        inCartQty > 0
                          ? 'border-primary bg-primary text-white shadow-xs'
                          : 'border-hairline/90 bg-canvas text-ink shadow-[0_1px_2px_rgba(16,24,40,0.05)] group-hover:border-primary group-hover:bg-primary group-hover:text-white'
                      }`}
                    >
                      <Plus className="h-4 w-4 stroke-[2.25]" />
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        ))}
    </>
  );
};
