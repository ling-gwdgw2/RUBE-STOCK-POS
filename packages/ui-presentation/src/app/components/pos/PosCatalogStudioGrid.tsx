/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCatalogStudioGrid
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { Search, ArrowUpRight, Plus } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type CatalogVariantDetailDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { ProductEditorialArtwork } from './ProductEditorialArtwork.tsx';

export interface PosCatalogStudioGridProps {
  handleProductSelect: (variant: CatalogVariantDetailDto) => void;
  inCartQtyByVariant: Map<string, number>;
  posSubView: "STUDIO_CARDS" | "SCAN_LEDGER" | "HELD_BILLS" | "QR_ORDERS" | "ORDER_HISTORY";
  searchQuery: string;
  selectedCategoryId: string;
  sellableCatalog: CatalogVariantDetailDto[];
  setSearchQuery: Dispatch<SetStateAction<string>>;
  setSelectedCategoryId: Dispatch<SetStateAction<string>>;
}

export const PosCatalogStudioGrid: React.FC<PosCatalogStudioGridProps> = ({
  handleProductSelect,
  inCartQtyByVariant,
  posSubView,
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
            <div className="rounded-[4px] border border-hairline bg-canvas py-16 px-6 text-center space-y-3">
              <Search className="h-9 w-9 text-ink-muted mx-auto" />
              <p className="font-google-display text-[20px] font-normal text-ink">
                {searchQuery.trim() || selectedCategoryId !== 'ALL'
                  ? pick('ไม่พบสินค้าที่ตรงกับคำค้นหาหรือหมวดหมู่นี้', 'ບໍ່ພົບສິນຄ້າທີ່ຕົງກັບຄຳຄົ້ນຫາ ຫຼື ໝວດໝູ່ນີ້', 'No products match your search or category')
                  : pick('ยังไม่มีรายการสินค้าในระบบ', 'ຍັງບໍ່ມີລາຍການສິນຄ້າໃນລະບົບ', 'No products in catalog yet')}
              </p>
              <p className="text-sm text-ink-muted">
                {searchQuery.trim() || selectedCategoryId !== 'ALL'
                  ? pick('ลองล้างคำค้นหาหรือเลือกดูรายการขายทั้งหมด', 'ລອງລ້າງຄຳຄົ້ນຫາ ຫຼື ເລືອກເບິ່ງສິນຄ້າທັງໝົດ', 'Try clearing your search filter or viewing all items')
                  : pick('ไปที่แท็บ “คลังสินค้า & PO” ด้านบนเพื่อเพิ่มสินค้าใหม่เข้าหน้าร้าน', 'ໄປທີ່ແຖບ “ສາງສິນຄ້າ & PO” ດ້ານເທິງເພື່ອເພີ່ມສິນຄ້າໃໝ່', 'Go to "Inventory & PO" above to add new products')}
              </p>
              {(searchQuery.trim() || selectedCategoryId !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedCategoryId('ALL');
                  }}
                  className={`h-[44px] rounded-[48px] border border-hairline bg-canvas px-6 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  {pick('ล้างคำค้นหา / ตัวกรอง', 'ລ້າງຄຳຄົ້ນຫາ / ຕົວກອງ', 'Clear Search / Filter')}
                </button>
              )}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-6">
              {sellableCatalog.map((item) => {
                const outOfStock = !item.isComposite && item.inStockMilli <= 0;
                const lowStock =
                  !item.isComposite &&
                  item.inStockMilli > 0 &&
                  item.inStockMilli <= item.lowStockThresholdMilli;
                const inCartQty = inCartQtyByVariant.get(item.id) ?? 0;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleProductSelect(item)}
                    className={`group flex flex-col justify-between overflow-hidden rounded-[4px] border bg-canvas text-left ${UI_INTERACTION.focusButton} ${inCartQty > 0 ? 'border-primary' : 'border-hairline hover:border-primary'
                      }`}
                  >
                    <div className="w-full">
                      <ProductEditorialArtwork item={item} inCartQtyMilli={inCartQty} />

                      {/* Canonical 24px (p-6) card-photo content padding */}
                      <div className="p-6 pb-4">
                        <h3 className="font-google-display text-[20px] font-normal leading-[28px] tracking-normal text-ink line-clamp-2">
                          {item.itemName}
                        </h3>
                        <p
                          className={`mt-1 text-[14px] leading-[20px] ${outOfStock ? 'font-medium text-ink' : 'text-ink-muted'
                            }`}
                        >
                          {item.isComposite && !item.useProduction
                            ? pick('ตัดวัตถุดิบสดตามสูตร Multi-Level BOM', 'ຕັດວັດຖຸດິບສົດຕາມສູດ Multi-Level BOM', 'Auto-deducts BOM ingredients')
                            : outOfStock
                              ? pick(`สินค้าหมดสต็อก (0 ${item.unitName})`, `ສິນຄ້າໝົດສະຕັອກ (0 ${item.unitName})`, `Out of stock (0 ${item.unitName})`)
                              : lowStock
                                ? pick(
                                  `สต็อกใกล้หมด · เหลือ ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}`,
                                  `ສະຕັອກໃກ້ໝົດ · ເຫຼືອ ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}`,
                                  `Low stock · ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)} left`
                                )
                                : pick(
                                  `คงเหลือ ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}`,
                                  `ຄົງເຫຼືອ ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}`,
                                  `In stock ${formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}`
                                )}
                        </p>
                      </div>
                    </div>

                    <div className="px-6 pb-5 pt-2 flex items-center justify-between w-full">
                      <span className="font-google-display text-[22px] sm:text-[24px] font-normal tracking-[-0.25px] text-ink tabular-nums-google">
                        {money(item.priceSatang)}
                        {item.isWeightedScale && (
                          <span className="text-sm text-ink-muted ml-1">/ {item.unitName}</span>
                        )}
                      </span>
                      <span className="flex h-10 w-10 items-center justify-center rounded-full border border-hairline text-primary transition-colors duration-200 group-hover:border-primary group-hover:bg-primary group-hover:text-white">
                        {item.isComposite ? (
                          <ArrowUpRight className="h-5 w-5" />
                        ) : (
                          <Plus className="h-5 w-5" />
                        )}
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
