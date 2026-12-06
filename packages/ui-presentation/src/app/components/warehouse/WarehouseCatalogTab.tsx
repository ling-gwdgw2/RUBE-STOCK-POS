/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseCatalogTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { Store, Search, ScanBarcode, Camera, ImagePlus, AlertCircle, Printer, Trash2 } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { resolveBackendAssetUrl } from '../../api/pos-transport.ts';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type BusinessProfile, type CatalogVariantDetailDto } from '../../types.ts';
import { getCategoryDepartment, getWarehouseProfileCopy } from '../../utils/profile-domain.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from './warehouse-types.ts';

export interface WarehouseCatalogTabProps {
  bootstrapProfile: BusinessProfile;
  busy: boolean;
  catalogFilterMode: "ALL" | "LOW_STOCK" | "PAUSED";
  catalogSearch: string;
  filteredCatalog: CatalogVariantDetailDto[];
  handleQuickToggleVariantActive: (v: CatalogVariantDetailDto) => Promise<void>;
  handleWarehouseBarcodeLookupOrCreate: (rawCode: string) => void;
  lowStockCount: number;
  openEditProductModal: (v: CatalogVariantDetailDto) => void;
  otherProfileItemsCount: number;
  outletId: string;
  pausedCount: number;
  profileMeta: { shortBadge: string; titleThai: string; newItemButtonLabel: string; catalogTitleThai: string; defaultUnit: string; };
  profileScopedCatalog: CatalogVariantDetailDto[];
  setAdjDeltaInput: Dispatch<SetStateAction<string>>;
  setAdjTarget: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  setCameraModal: Dispatch<SetStateAction<{ mode: "BARCODE" | "PHOTO"; target: "CATALOG_SCAN" | "MODAL_BARCODE" | "MODAL_PHOTO"; } | null>>;
  setCatalogFilterMode: Dispatch<SetStateAction<"ALL" | "LOW_STOCK" | "PAUSED">>;
  setCatalogSearch: Dispatch<SetStateAction<string>>;
  setConfirmDeleteVariant: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  setQuickBarcodeTarget: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  setShowOtherProfileItems: Dispatch<SetStateAction<boolean>>;
  setWarehouseScanInput: Dispatch<SetStateAction<string>>;
  showOtherProfileItems: boolean;
  subTab: WmsSubTab;
  uid: string;
  unitCost: (microUnits: number) => string;
  warehouseScanInput: string;
}

export const WarehouseCatalogTab: React.FC<WarehouseCatalogTabProps> = ({
  bootstrapProfile,
  busy,
  catalogFilterMode,
  catalogSearch,
  filteredCatalog,
  handleQuickToggleVariantActive,
  handleWarehouseBarcodeLookupOrCreate,
  lowStockCount,
  openEditProductModal,
  otherProfileItemsCount,
  outletId,
  pausedCount,
  profileMeta,
  profileScopedCatalog,
  setAdjDeltaInput,
  setAdjTarget,
  setCameraModal,
  setCatalogFilterMode,
  setCatalogSearch,
  setConfirmDeleteVariant,
  setQuickBarcodeTarget,
  setShowOtherProfileItems,
  setWarehouseScanInput,
  showOtherProfileItems,
  subTab,
  uid,
  unitCost,
  warehouseScanInput,
}) => {
  const { locale, money, pick } = useI18n();
  const profileCopy = getWarehouseProfileCopy(bootstrapProfile, locale);
  return (
<>
      {subTab === 'CATALOG' && (
        <div
          role="tabpanel"
          id="wms-panel-CATALOG"
          aria-labelledby="wms-tab-CATALOG"
          className="rube-card-elevated rounded-2xl overflow-hidden"
        >
          <div className="p-5 border-b border-hairline bg-surface-1 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <div className="inline-flex items-center gap-1.5 rounded-[48px] bg-primary-soft px-3 py-0.5 text-[11px] font-medium text-primary-dark mb-1.5">
                  <Store className="h-3.5 w-3.5" />
                  <span>{profileMeta.titleThai}</span>
                </div>
                <h3 className="font-google-display text-[20px] font-normal text-ink">
                  {profileMeta.catalogTitleThai} ({outletId})
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">{profileCopy.catalogSubtitle}</p>
              </div>
              <div className="relative w-full sm:w-80">
                <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-muted" />
                <input
                  id={`${uid}-catalog-search`}
                  data-wh-barcode-scan="catalog-search"
                  type="text"
                  aria-label={pick('ค้นหาชื่อสินค้า รหัส SKU หรือบาร์โค้ด', 'ຄົ້ນຫາຊື່ສິນຄ້າ, SKU ຫຼື ບາໂຄດ', 'Search name, SKU, or barcode')}
                  value={catalogSearch}
                  onChange={(e) => setCatalogSearch(e.target.value)}
                  placeholder={pick('ค้นหาชื่อสินค้า / SKU / บาร์โค้ด...', 'ຄົ້ນຫາຊື່ສິນຄ້າ / SKU / ບາໂຄດ...', 'Search name / SKU / barcode...')}
                  className={`h-11 w-full rounded-[48px] border border-hairline bg-canvas pl-10 pr-4 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              </div>
            </div>

            {/* Quick Barcode Scan-to-Add / Find Bar (USB Gun + Camera) */}
            <div className="rounded-[8px] border border-primary/25 bg-primary-soft/60 p-3 flex flex-wrap items-center gap-2.5">
              <div className="flex items-center gap-2 text-xs font-medium text-primary-dark shrink-0">
                <ScanBarcode className="h-4 w-4" />
                <span>
                  {pick('สแกนบาร์โค้ดเพื่อเพิ่ม/ค้นหาสินค้า:', 'ສະແກນບາໂຄດເພື່ອເພີ່ມ/ຄົ້ນຫາສິນຄ້າ:', 'Scan barcode to add or find:')}
                </span>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  handleWarehouseBarcodeLookupOrCreate(warehouseScanInput);
                }}
                className="flex flex-1 min-w-[220px] items-center gap-2"
              >
                <input
                  id={`${uid}-wh-scan`}
                  type="text"
                  data-wh-barcode-scan="true"
                  aria-label={pick(
                    'ยิงปืนบาร์โค้ดหรือกรอกบาร์โค้ดเพื่อเพิ่มหรือค้นหาสินค้า',
                    'ຍິງປືນບາໂຄດ ຫຼື ປ້ອນບາໂຄດເພື່ອເພີ່ມ ຫຼື ຄົ້ນຫາສິນຄ້າ',
                    'Scan or enter barcode to find or add item'
                  )}
                  value={warehouseScanInput}
                  onChange={(e) => setWarehouseScanInput(e.target.value)}
                  placeholder={pick(
                    'ยิงปืนบาร์โค้ดสินค้าทันที หรือพิมพ์รหัสแล้วกด Enter...',
                    'ຍິງປືນບາໂຄດສິນຄ້າທັນທີ ຫຼື ພິມລະຫັດແລ້ວກົດ Enter...',
                    'Scan item barcode or type code + Enter...'
                  )}
                  className={`h-10 flex-1 rounded-[48px] border border-hairline bg-canvas px-4 text-xs text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
                <button
                  type="submit"
                  disabled={!warehouseScanInput.trim()}
                  className={`h-10 rounded-[48px] bg-primary px-4 font-google-display text-xs font-medium text-white hover:bg-primary-hover whitespace-nowrap ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {pick('ค้นหา / เพิ่มเลย', 'ຄົ້ນຫາ / ເພີ່ມເລີຍ', 'Find / Add')}
                </button>
              </form>
              <button
                type="button"
                onClick={() => setCameraModal({ mode: 'BARCODE', target: 'CATALOG_SCAN' })}
                className={`inline-flex h-10 items-center gap-1.5 rounded-[48px] border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary-dark hover:bg-surface-1 whitespace-nowrap ${UI_INTERACTION.focusButton}`}
              >
                <Camera className="h-3.5 w-3.5" />
                <span>{pick('สแกนด้วยกล้อง', 'ສະແກນດ້ວຍກ້ອງ', 'Camera Scan')}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {(
                  [
                    { id: 'ALL', label: `${pick('ทั้งหมด', 'ທັງໝົດ', 'All')} (${profileScopedCatalog.length})` },
                    { id: 'LOW_STOCK', label: `${pick('ต่ำกว่าเกณฑ์ / ของหมด', 'ຕ່ຳກວ່າເກນ / ໝົດສະຕັອກ', 'Low / Out of Stock')} (${lowStockCount})` },
                    { id: 'PAUSED', label: `${pick('พักการขายชั่วคราว', 'ພັກການຂາຍຊົ່ວຄາວ', 'Paused')} (${pausedCount})` },
                  ] as const
                ).map((pill) => {
                  const active = catalogFilterMode === pill.id;
                  return (
                    <button
                      key={pill.id}
                      type="button"
                      onClick={() => setCatalogFilterMode(pill.id)}
                      className={`min-h-[36px] rounded-[48px] border px-4 font-google-display text-xs font-medium ${UI_INTERACTION.focusButton} ${active
                        ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                        : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                        }`}
                    >
                      {pill.label}
                    </button>
                  );
                })}
              </div>

              {otherProfileItemsCount > 0 && (
                <button
                  type="button"
                  onClick={() => setShowOtherProfileItems((v) => !v)}
                  className={`min-h-[36px] rounded-[48px] border px-3.5 text-xs font-medium ${UI_INTERACTION.focusButton} ${showOtherProfileItems
                    ? 'border-ink bg-ink text-white'
                    : 'border-hairline bg-canvas text-ink-muted hover:border-primary hover:text-primary'
                    }`}
                >
                  {showOtherProfileItems
                    ? pick('ซ่อนสินค้าต่างโหมดธุรกิจ', 'ຊ່ອນສິນຄ້າຕ່າງໂໝດທຸລະກິດ', 'Hide Other Profile Items')
                    : pick(
                      `มีสินค้าต่างโหมดธุรกิจซ่อนอยู่ ${otherProfileItemsCount} รายการ (คลิกดู)`,
                      `ມີສິນຄ້າຕ່າງໂໝດທຸລະກິດຊ່ອນຢູ່ ${otherProfileItemsCount} ລາຍການ (ຄລິກເບິ່ງ)`,
                      `${otherProfileItemsCount} items in other profiles hidden (Show)`
                    )}
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-1 text-ink-muted font-medium border-b border-hairline">
                <tr>
                  <th scope="col" className="py-3 px-4">{pick('SKU / บาร์โค้ด', 'SKU / ບາໂຄດ', 'SKU / Barcode')}</th>
                  <th scope="col" className="py-3 px-4">{pick('ชื่อรายการ', 'ຊື່ລາຍການ', 'Product Name')}</th>
                  <th scope="col" className="py-3 px-4">{pick('หมวด / ประเภทสต็อก', 'ໝວດ / ປະເພດສະຕັອກ', 'Category / Stock Type')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('คงเหลือจริง', 'ຄົງເຫຼືອຈິງ', 'Stock on Hand')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('ต้นทุนเฉลี่ย MAC', 'ຕົ້ນທຶນສະເລ່ຍ MAC', 'Avg Cost (MAC)')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('ราคาขาย', 'ລາຄາຂາຍ', 'Selling Price')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('จัดการ', 'ຈັດການ', 'Actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline bg-canvas">
                {filteredCatalog.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-12 text-center text-ink-muted">
                      {catalogSearch.trim()
                        ? profileCopy.catalogSearchNoMatch
                        : profileCopy.catalogEmptyHint}
                    </td>
                  </tr>
                ) : (
                  filteredCatalog.map((v) => {
                    const isLow =
                      (!v.isComposite || v.useProduction) &&
                      v.inStockMilli <= v.lowStockThresholdMilli;
                    return (
                      <tr key={v.id} className="hover:bg-surface-1 transition-colors duration-150">
                        <td className="py-3 px-4 tabular-nums-google">
                          <div className="font-medium text-ink">{v.sku}</div>
                          <div className="text-[11px] text-ink-muted">
                            {v.barcode ?? pick('ไม่มีบาร์โค้ด', 'ບໍ່ມີບາໂຄດ', 'No barcode')}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-3">
                            {resolveBackendAssetUrl(v.imageUrl) ? (
                              <img
                                src={resolveBackendAssetUrl(v.imageUrl)!}
                                alt={v.itemName}
                                loading="lazy"
                                className="h-11 w-11 rounded-[4px] border border-hairline object-cover shrink-0 bg-surface-1"
                              />
                            ) : (
                              <div
                                aria-hidden="true"
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] border border-hairline bg-surface-1 text-ink-muted"
                              >
                                <ImagePlus className="h-4 w-4" />
                              </div>
                            )}
                            <div className="min-w-0">
                              <div className="font-google-display text-sm font-medium text-ink flex flex-wrap items-center gap-1.5">
                                <span className={!v.active ? 'line-through text-ink-muted' : ''}>
                                  {v.itemName}
                                </span>
                                {!v.active && (
                                  <span className="rounded-[4px] bg-ink px-2 py-0.5 text-[10px] font-medium text-white">
                                    {pick('พักขายชั่วคราว', 'ພັກຂາຍຊົ່ວຄາວ', 'Paused')}
                                  </span>
                                )}
                              </div>
                              <div className="text-[11px] text-ink-muted">ID: {v.id}</div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-4 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] text-ink">
                              <span className="h-1.5 w-1.5 rounded-full bg-primary" />
                              {v.categoryName}
                            </span>
                            {(bootstrapProfile === 'HOSPITALITY' || bootstrapProfile === 'HYBRID') &&
                              getCategoryDepartment({
                                id: v.categoryId ?? '',
                                kitchenStation: v.kitchenStation,
                              }) === 'RAW_MATERIAL' && (
                                <span className="rounded-[4px] border border-hairline bg-canvas px-1.5 py-0.5 text-[10px] font-medium text-ink-muted">
                                  {pick('วัตถุดิบหลังร้าน', 'ວັດຖຸດິບຫຼັງຮ້ານ', 'Ingredient')}
                                </span>
                              )}
                          </div>
                          <div className="text-[11px] text-ink-muted">
                            {v.useProduction
                              ? pick('Pre-Built ต้มเตรียมขาย', 'Pre-Built ຕົ້ມກຽມຂາຍ', 'Pre-Built Prep Batch')
                              : v.isComposite
                                ? bootstrapProfile === 'CONSTRUCTION'
                                  ? pick('ชุดประกอบ / ผสมสี (BOM)', 'ຊຸດປະກອບ / ປະສົມສີ (BOM)', 'Kit / Assembly (BOM)')
                                  : pick('เมนูผูกสูตร BOM ตัดสด', 'ເມນູຜູກສູດ BOM ຕັດສົດ', 'Live BOM Recipe')
                                : v.isWeightedScale
                                  ? profileCopy.weightedScaleBadge
                                  : profileCopy.directStockLabel}
                          </div>
                        </td>
                        <td className="py-3 px-4 text-right tabular-nums-google">
                          {v.isComposite && !v.useProduction ? (
                            <span className="text-ink-muted">
                              {bootstrapProfile === 'CONSTRUCTION'
                                ? pick('ตามชิ้นส่วน', 'ຕາມຊິ້ນສ່ວນ', 'By Parts')
                                : pick('ตามวัตถุดิบ', 'ຕາມວັດຖຸດິບ', 'By Ingredients')}
                            </span>
                          ) : (
                            <div>
                              <span className="text-sm font-medium text-ink">
                                {formatMilliUnitsToQtyString(v.inStockMilli, v.unitName)}
                              </span>
                              {isLow && (
                                <div className="mt-0.5 inline-flex items-center justify-end gap-1 rounded-[4px] bg-ink px-1.5 py-0.5 text-[10px] text-white ml-1.5">
                                  <AlertCircle className="h-3 w-3" /> {pick('ต่ำกว่าเกณฑ์', 'ຕ່ຳກວ່າເກນ', 'Low Stock')}
                                </div>
                              )}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right text-ink-muted tabular-nums-google">
                          {v.averageCostMicroBaht !== null ? unitCost(v.averageCostMicroBaht) : '—'}
                        </td>
                        <td className="py-3 px-4 text-right font-medium text-primary-hover tabular-nums-google">
                          {v.priceSatang > 0 ? money(v.priceSatang) : '—'}
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleQuickToggleVariantActive(v)}
                            className={`rounded-[48px] border px-3 py-1.5 text-[11px] font-medium ${UI_INTERACTION.focusButton} ${v.active
                              ? 'border-hairline bg-surface-1 text-ink-soft hover:border-ink hover:text-ink'
                              : 'border-primary bg-primary-soft text-primary-dark hover:bg-primary-soft/80'
                              }`}
                          >
                            {v.active ? pick('พักขาย', 'ພັກຂາຍ', 'Pause') : pick('เปิดขาย', 'ເປີດຂາຍ', 'Activate')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setQuickBarcodeTarget(v)}
                            className={`inline-flex items-center gap-1 rounded-[48px] border border-hairline bg-canvas px-3 py-1.5 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                          >
                            <Printer className="h-3.5 w-3.5" />
                            <span>{pick('บาร์โค้ด', 'ບາໂຄດ', 'Label')}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditProductModal(v)}
                            className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1.5 text-[11px] font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                          >
                            {pick('แก้ไข', 'ແກ້ໄຂ', 'Edit')}
                          </button>
                          {(!v.isComposite || v.useProduction) && (
                            <button
                              type="button"
                              onClick={() => {
                                setAdjTarget(v);
                                setAdjDeltaInput('-1.000');
                              }}
                              className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1.5 text-[11px] font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                            >
                              {pick('ปรับสต็อก', 'ປັບສະຕັອກ', 'Adjust')}
                            </button>
                          )}
                          <button
                            type="button"
                            aria-label={pick(`ลบสินค้า ${v.itemName}`, `ລຶບສິນຄ້າ ${v.itemName}`, `Delete product ${v.itemName}`)}
                            onClick={() => setConfirmDeleteVariant(v)}
                            className={`inline-flex h-11 w-11 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-muted hover:border-ink hover:bg-surface-1 hover:text-ink align-middle ${UI_INTERACTION.focusButton}`}
                          >
                            <Trash2 className="h-4 w-4" />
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
