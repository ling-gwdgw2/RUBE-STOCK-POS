/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosSupermarketScanLedger
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { ScanBarcode, Scale, Plus } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { resolveBackendAssetUrl } from '../../api/pos-transport.ts';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type BootstrapPayload, type CatalogVariantDetailDto } from '../../types.ts';
import { useI18n } from '../../i18n/index.tsx';
import React from 'react';

export interface PosSupermarketScanLedgerProps {
  bootstrap: BootstrapPayload;
  handleProductSelect: (variant: CatalogVariantDetailDto) => void;
  inCartQtyByVariant: Map<string, number>;
  isLaos: boolean;
  onScanBarcodeString: (barcode: string, multiplierCount?: number | undefined) => void;
  posSubView: "STUDIO_CARDS" | "SCAN_LEDGER" | "HELD_BILLS" | "QR_ORDERS" | "ORDER_HISTORY";
  scanMultiplier: number;
  searchQuery: string;
  selectedCategoryId: string;
  sellableCatalog: CatalogVariantDetailDto[];
  simulationModeEnabled: boolean;
}

export const PosSupermarketScanLedger: React.FC<PosSupermarketScanLedgerProps> = ({
  bootstrap,
  handleProductSelect,
  inCartQtyByVariant,
  isLaos,
  onScanBarcodeString,
  posSubView,
  scanMultiplier,
  searchQuery,
  selectedCategoryId,
  sellableCatalog,
  simulationModeEnabled,
}) => {
  const { money, pick } = useI18n();
  return (
<>
        {posSubView === 'SCAN_LEDGER' && (
          <div
            role="tabpanel"
            id="pos-panel-SCAN_LEDGER"
            aria-labelledby="pos-tab-SCAN_LEDGER"
            className="rube-card-elevated rounded-2xl overflow-hidden"
          >
            <div className="border-b border-hairline bg-surface-1 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm text-ink-soft">
                <ScanBarcode className="h-4 w-4 text-primary shrink-0" />
                <span>
                  {pick(
                    `คลิกแถวสินค้าเพื่อเพิ่มลงบิลทันที (×${scanMultiplier}) หรือยิงปืนบาร์โค้ดต่อเนื่อง`,
                    `ຄລິກແຖວສິນຄ້າເພື່ອເພີ່ມລົງບິນທັນທີ (×${scanMultiplier}) ຫຼື ຍິງບາໂຄດຕໍ່ເນື່ອງ`,
                    `Click a row to add immediately (×${scanMultiplier}) or scan continuously`
                  )}
                </span>
              </div>

              {simulationModeEnabled &&
                bootstrap.featureFlags.enableScaleBarcodeParser &&
                bootstrap.profile !== 'CONSTRUCTION' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onScanBarcodeString('2010045012505', 1)}
                    className={`min-h-[38px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('+ จำลองตราชั่ง 1.250 กก. (Prefix 20)', '+ ຈຳລອງຊິງຊັ່ງ 1.250 ກກ. (Prefix 20)', '+ Simulate Scale 1.250 kg (Prefix 20)')}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      onScanBarcodeString(isLaos ? '2500123015004' : '2510045225009', 1)
                    }
                    className={`min-h-[38px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                  >
                    {isLaos
                      ? pick('+ จำลองป้ายฝังราคา 150,000 ₭ (Prefix 25)', '+ ທົດລອງປ້າຍຝັງລາຄາ 150,000 ₭ (Prefix 25)', '+ Simulate Price-Embedded 150,000 ₭ (Prefix 25)')
                      : pick('+ จำลองป้ายฝังราคา ฿225 (Prefix 25)', '+ ທົດລອງປ້າຍຝັງລາຄາ ฿225 (Prefix 25)', '+ Simulate Price-Embedded ฿225 (Prefix 25)')}
                  </button>
                </div>
              )}
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-hairline bg-surface-1 text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="py-3.5 px-5">{pick('รหัสบาร์โค้ด / SKU', 'ລະຫັດບາໂຄດ / SKU', 'Barcode / SKU')}</th>
                    <th scope="col" className="py-3.5 px-5">{pick('ชื่อสินค้า', 'ຊື່ສິນຄ້າ', 'Item Name')}</th>
                    <th scope="col" className="py-3.5 px-5">{pick('หมวดหมู่', 'ໝວດໝູ່', 'Category')}</th>
                    <th scope="col" className="py-3.5 px-5 text-right">{pick('สต็อกคงเหลือ', 'ສະຕັອກຄົງເຫຼືອ', 'In Stock')}</th>
                    <th scope="col" className="py-3.5 px-5 text-right">{pick('ราคาขาย', 'ລາຄາຂາຍ', 'Price')}</th>
                    <th scope="col" className="py-3.5 px-5 text-right">{pick('เพิ่มลงบิล', 'ເພີ່ມລົງບິນ', 'Add')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {sellableCatalog.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-14 text-center text-sm text-ink-muted">
                        {searchQuery.trim() || selectedCategoryId !== 'ALL'
                          ? pick('ไม่พบรายการสินค้าที่ตรงกับคำค้นหา', 'ບໍ່ພົບສິນຄ້າທີ່ຕົງກັບຄຳຄົ້ນຫາ', 'No matching products found')
                          : pick('ยังไม่มีรายการสินค้าในระบบ — กรุณาเพิ่มสินค้าในแท็บ “คลังสินค้า & PO”', 'ຍັງບໍ່ມີສິນຄ້າໃນລະບົບ — ກະລຸນາເພີ່ມໃນແຖບ “ສາງສິນຄ້າ & PO”', 'No products yet — add items in Inventory & PO')}
                      </td>
                    </tr>
                  ) : (
                    sellableCatalog.map((item) => {
                      const inCartQty = inCartQtyByVariant.get(item.id) ?? 0;
                      const outOfStock = !item.isComposite && item.inStockMilli <= 0;
                      const lowStock =
                        !item.isComposite &&
                        item.inStockMilli > 0 &&
                        item.inStockMilli <= item.lowStockThresholdMilli;
                      return (
                        <tr
                          key={item.id}
                          tabIndex={0}
                          role="button"
                          onClick={() => handleProductSelect(item)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              handleProductSelect(item);
                            }
                          }}
                          className="hover:bg-surface-1 focus-visible:outline-2 focus-visible:outline-primary transition-colors duration-150 cursor-pointer"
                        >
                          <td className="py-3.5 px-5 tabular-nums-google">
                            <div className="text-sm text-ink">{item.barcode ?? '—'}</div>
                            <div className="text-xs text-ink-muted">{item.sku}</div>
                          </td>
                          <td className="py-3.5 px-5">
                            <div className="flex items-center gap-3">
                              {resolveBackendAssetUrl(item.imageUrl) && (
                                <img
                                  src={resolveBackendAssetUrl(item.imageUrl)!}
                                  alt={item.itemName}
                                  loading="lazy"
                                  className={`h-10 w-10 rounded-[4px] border border-hairline object-cover shrink-0 ${outOfStock ? 'opacity-55 grayscale' : ''}`}
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-google-display text-[16px] font-medium text-ink flex flex-wrap items-center gap-2">
                                  <span>{item.itemName}</span>
                                  {outOfStock && (
                                    <span className="rounded-[4px] bg-ink px-2 py-0.5 text-[11px] font-medium text-white">
                                      {pick('สินค้าหมด', 'ສິນຄ້າໝົດ', 'Out of Stock')}
                                    </span>
                                  )}
                                  {!outOfStock && lowStock && (
                                    <span className="rounded-[4px] border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink">
                                      {pick('ใกล้หมด', 'ໃກ້ໝົດ', 'Low Stock')}
                                    </span>
                                  )}
                                  {inCartQty > 0 && (
                                    <span className="rounded-[48px] bg-primary px-2.5 py-0.5 text-[11px] font-medium text-white tabular-nums-google">
                                      ×{item.isWeightedScale ? formatMilliUnitsToQtyString(inCartQty) : Math.round(inCartQty / 1000)}
                                    </span>
                                  )}
                                </div>
                                {item.isWeightedScale && (
                                  <div className="text-xs text-ink-muted flex items-center gap-1 mt-0.5">
                                    <Scale className="h-3 w-3 text-primary" />{' '}
                                    {bootstrap.profile === 'CONSTRUCTION'
                                      ? pick(
                                          'ขายแบบชั่งน้ำหนัก (รองรับบาร์โค้ดตราชั่ง EAN-13)',
                                          'ຂາຍແບບຊັ່ງນ້ຳໜັກ (ຮອງຮັບບາໂຄດຊິງຊັ່ງ EAN-13)',
                                          'Sold by weight (EAN-13 scale barcode)'
                                        )
                                      : pick(
                                          'รองรับบาร์โค้ดชั่งน้ำหนักสด EAN-13',
                                          'ຮອງຮັບບາໂຄດຊັ່ງນ້ຳໜັກ EAN-13',
                                          'Weighted EAN-13 scale barcode'
                                        )}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                          <td className="py-3.5 px-5 text-xs text-ink-muted">{item.categoryName}</td>
                          <td className="py-3.5 px-5 text-right text-sm text-ink-soft tabular-nums-google">
                            {item.isComposite && !item.useProduction
                              ? bootstrap.profile === 'CONSTRUCTION'
                                ? pick('ตัดตามชุดประกอบ', 'ຕັດຕາມຊຸດປະກອບ', 'Kit Auto')
                                : pick('ตัดตามสูตร', 'ຕັດຕາມສູດ', 'BOM Auto')
                              : formatMilliUnitsToQtyString(item.inStockMilli, item.unitName)}
                          </td>
                          <td className="py-3.5 px-5 text-right font-google-display text-[18px] font-normal text-ink tabular-nums-google">
                            {money(item.priceSatang)}
                          </td>
                          <td className="py-3.5 px-5 text-right">
                            <button
                              type="button"
                              aria-label={`${pick('เพิ่ม', 'ເພີ່ມ', 'Add')} ${item.itemName}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                handleProductSelect(item);
                              }}
                              className={`inline-flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-canvas text-primary hover:border-primary hover:bg-primary hover:text-white ${UI_INTERACTION.focusButton}`}
                            >
                              <Plus className="h-4 w-4" />
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </>
  );
};
