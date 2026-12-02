/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: ProductVariantEditorModal
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { X, ImagePlus, Upload, Camera, Trash2, RefreshCw, Printer } from 'lucide-react';
import { generateValidInternalEan13 } from '../../../../../hal-drivers/src/barcode/mod.ts';
import { getDepartmentThaiLabel, getCategoryDepartment, type ShopCategoryDepartment } from '../../utils/profile-domain.ts';
import { GUEST_MENU_BADGE_IDS } from '../../../../../shared-contracts/src/qr-ordering.ts';
import { type BootstrapPayload, type CatalogVariantDetailDto, type CategoryDto, type GuestMenuBadgeId } from '../../types.ts';
import React, { type Dispatch, type SetStateAction, type RefObject, type ChangeEvent } from 'react';
import { useI18n } from '../../i18n/index.tsx';
import { MENU_BADGE_LABELS } from '../WarehouseWorkspace.tsx';

import type { CurrencyCode } from '../../../../../shared-contracts/src/currency.ts';

export interface ProductVariantEditorModalProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  cameraModal: { mode: "BARCODE" | "PHOTO"; target: "CATALOG_SCAN" | "MODAL_BARCODE" | "MODAL_PHOTO"; } | null;
  confirmDeleteVariant: CatalogVariantDetailDto | null;
  currencyCode: CurrencyCode;
  deletingVariant: boolean;
  editingVariantId: string | undefined;
  handleProductPhotoFileSelect: (e: ChangeEvent<HTMLInputElement, Element>) => Promise<void>;
  handleSaveCategory: (overrideName?: string | undefined, overrideDept?: ShopCategoryDepartment | undefined) => Promise<void>;
  handleSaveProduct: () => Promise<void>;
  inlineCatName: string;
  inlineCatOpen: boolean;
  prodActive: boolean;
  prodBarcode: string;
  prodCategoryId: string;
  prodCostBaht: string;
  prodImageFileInputRef: RefObject<HTMLInputElement | null>;
  prodImagePreviewUrl: string | null;
  prodInitStock: string;
  prodIsComposite: boolean;
  prodIsScale: boolean;
  prodLowStock: string;
  prodMenuBadges: GuestMenuBadgeId[];
  prodMenuDesc: string;
  prodModBindingMode: "AUTO" | "CUSTOM";
  prodModifierGroupIds: string[];
  prodName: string;
  prodNameInputRef: RefObject<HTMLInputElement | null>;
  prodPriceBaht: string;
  prodSku: string;
  productModalOpen: boolean;
  prodUnit: string;
  prodUseProduction: boolean;
  profileMeta: { shortBadge: string; titleThai: string; newItemButtonLabel: string; catalogTitleThai: string; defaultUnit: string; };
  profileWarehouseCategories: CategoryDto[];
  setCameraModal: Dispatch<SetStateAction<{ mode: "BARCODE" | "PHOTO"; target: "CATALOG_SCAN" | "MODAL_BARCODE" | "MODAL_PHOTO"; } | null>>;
  setConfirmDeleteVariant: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  setInlineCatName: Dispatch<SetStateAction<string>>;
  setInlineCatOpen: Dispatch<SetStateAction<boolean>>;
  setProdActive: Dispatch<SetStateAction<boolean>>;
  setProdBarcode: Dispatch<SetStateAction<string>>;
  setProdCategoryId: Dispatch<SetStateAction<string>>;
  setProdCostBaht: Dispatch<SetStateAction<string>>;
  setProdImagePendingDataUrl: Dispatch<SetStateAction<string | null | undefined>>;
  setProdImagePreviewUrl: Dispatch<SetStateAction<string | null>>;
  setProdInitStock: Dispatch<SetStateAction<string>>;
  setProdIsComposite: Dispatch<SetStateAction<boolean>>;
  setProdIsScale: Dispatch<SetStateAction<boolean>>;
  setProdLowStock: Dispatch<SetStateAction<string>>;
  setProdMenuBadges: Dispatch<SetStateAction<GuestMenuBadgeId[]>>;
  setProdMenuDesc: Dispatch<SetStateAction<string>>;
  setProdModBindingMode: Dispatch<SetStateAction<"AUTO" | "CUSTOM">>;
  setProdModifierGroupIds: Dispatch<SetStateAction<string[]>>;
  setProdName: Dispatch<SetStateAction<string>>;
  setProdPriceBaht: Dispatch<SetStateAction<string>>;
  setProdSku: Dispatch<SetStateAction<string>>;
  setProductModalOpen: Dispatch<SetStateAction<boolean>>;
  setProdUnit: Dispatch<SetStateAction<string>>;
  setProdUseProduction: Dispatch<SetStateAction<boolean>>;
  setQuickBarcodeTarget: Dispatch<SetStateAction<CatalogVariantDetailDto | null>>;
  uid: string;
}

export const ProductVariantEditorModal: React.FC<ProductVariantEditorModalProps> = ({
  bootstrap,
  busy,
  cameraModal,
  confirmDeleteVariant,
  currencyCode,
  deletingVariant,
  editingVariantId,
  handleProductPhotoFileSelect,
  handleSaveCategory,
  handleSaveProduct,
  inlineCatName,
  inlineCatOpen,
  prodActive,
  prodBarcode,
  prodCategoryId,
  prodCostBaht,
  prodImageFileInputRef,
  prodImagePreviewUrl,
  prodInitStock,
  prodIsComposite,
  prodIsScale,
  prodLowStock,
  prodMenuBadges,
  prodMenuDesc,
  prodModBindingMode,
  prodModifierGroupIds,
  prodName,
  prodNameInputRef,
  prodPriceBaht,
  prodSku,
  productModalOpen,
  prodUnit,
  prodUseProduction,
  profileMeta,
  profileWarehouseCategories,
  setCameraModal,
  setConfirmDeleteVariant,
  setInlineCatName,
  setInlineCatOpen,
  setProdActive,
  setProdBarcode,
  setProdCategoryId,
  setProdCostBaht,
  setProdImagePendingDataUrl,
  setProdImagePreviewUrl,
  setProdInitStock,
  setProdIsComposite,
  setProdIsScale,
  setProdLowStock,
  setProdMenuBadges,
  setProdMenuDesc,
  setProdModBindingMode,
  setProdModifierGroupIds,
  setProdName,
  setProdPriceBaht,
  setProdSku,
  setProductModalOpen,
  setProdUnit,
  setProdUseProduction,
  setQuickBarcodeTarget,
  uid,
}) => {
  const { locale, pick, t } = useI18n();
  return (
      <ModalDialog
        open={productModalOpen}
        canDismiss={!confirmDeleteVariant && !cameraModal && !busy && !deletingVariant}
        onClose={() => setProductModalOpen(false)}
        labelledBy={`${uid}-prod-modal-title`}
        maxWidthClass="max-w-xl"
      >
        <div className="flex items-center justify-between border-b border-hairline px-6 py-4 bg-canvas shrink-0">
          <h3 id={`${uid}-prod-modal-title`} className="font-google-display text-[20px] font-normal text-ink">
            {editingVariantId
              ? pick('แก้ไขข้อมูลสินค้า / วัตถุดิบ', 'ແກ້ໄຂຂໍ້ມູນສິນຄ້າ / ວັດຖຸດິບ', 'Edit Product / Material')
              : pick('เพิ่มสินค้า / วัตถุดิบใหม่เข้าคลัง', 'ເພີ່ມສິນຄ້າ / ວັດຖຸດິບໃໝ່ເຂົ້າສາງ', 'New Product / Material')}
          </h3>
          <button
            type="button"
            aria-label={pick('ปิดหน้าต่างสินค้า', 'ປິດໜ້າຕ່າງສິນຄ້າ', 'Close product modal')}
            onClick={() => setProductModalOpen(false)}
            className={`flex h-9 w-9 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs overflow-y-auto flex-1">
          {/* Product Photo Upload & Camera Capture */}
          <div className="sm:col-span-2 rounded-[8px] border border-hairline bg-surface-1 p-4 flex flex-wrap items-center gap-4">
            <div className="h-[84px] w-[112px] shrink-0 overflow-hidden rounded-[4px] border border-hairline bg-canvas flex items-center justify-center">
              {prodImagePreviewUrl ? (
                <img
                  src={prodImagePreviewUrl}
                  alt={pick('ตัวอย่างรูปสินค้า', 'ຕົວຢ່າງຮູບສິນຄ້າ', 'Product photo preview')}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="text-center text-[11px] text-ink-muted px-2">
                  <ImagePlus className="h-5 w-5 mx-auto mb-1 text-ink-muted" />
                  <span>{pick('ยังไม่มีรูป', 'ຍັງບໍ່ມີຮູບ', 'No Photo')}</span>
                </div>
              )}
            </div>

            <div className="flex-1 min-w-[200px] space-y-2">
              <div className="font-google-display text-sm font-medium text-ink">
                {pick(
                  'รูปภาพสินค้า / เมนู (แสดงบนหน้าจอขาย POS และคลังสินค้า)',
                  'ຮູບພາບສິນຄ້າ / ເມນູ (ສະແດງເທິງໜ້າຈໍຂາຍ POS ແລະ ສາງສິນຄ້າ)',
                  'Product / Menu Image (Shown on POS & Warehouse)'
                )}
              </div>
              <p className="text-[11px] text-ink-muted">
                {pick(
                  'รองรับ JPG / PNG / WebP บีบอัดขนาดอัตโนมัติและเก็บในเครื่องแบบออฟไลน์ 100%',
                  'ຮອງຮັບ JPG / PNG / WebP ບີບອັດຂະໜາດອັດຕະໂນມັດ ແລະ ເກັບໃນເຄື່ອງແບບອອບໄລນ໌ 100%',
                  'Supports JPG / PNG / WebP — compressed & stored 100% locally offline'
                )}
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  ref={prodImageFileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleProductPhotoFileSelect(e)}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => prodImageFileInputRef.current?.click()}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-[48px] border border-primary bg-canvas px-3.5 text-xs font-medium text-primary hover:bg-primary-soft/50 ${UI_INTERACTION.focusButton}`}
                >
                  <Upload className="h-3.5 w-3.5" />
                  <span>{pick('เลือกรูปภาพ', 'ເລືອກຮູບພາບ', 'Choose Image')}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setCameraModal({ mode: 'PHOTO', target: 'MODAL_PHOTO' })}
                  className={`inline-flex h-9 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3.5 text-xs font-medium text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                >
                  <Camera className="h-3.5 w-3.5" />
                  <span>{pick('ถ่ายรูปจากกล้อง', 'ຖ່າຍຮູບຈາກກ້ອງ', 'Take Photo')}</span>
                </button>
                {prodImagePreviewUrl && (
                  <button
                    type="button"
                    onClick={() => {
                      setProdImagePreviewUrl(null);
                      setProdImagePendingDataUrl(null);
                    }}
                    className={`inline-flex h-9 items-center gap-1 rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>{pick('ลบรูป', 'ລຶບຮູບ', 'Remove Photo')}</span>
                  </button>
                )}
              </div>
            </div>
          </div>

          <div className="sm:col-span-2">
            <label htmlFor={`${uid}-prod-name`} className="block text-ink-muted mb-1">
              {pick('ชื่อสินค้า / เมนู / วัตถุดิบ', 'ຊື່ສິນຄ້າ / ເມນູ / ວັດຖຸດິບ', 'Product / Menu / Material Name')}
            </label>
            <input
              ref={prodNameInputRef}
              id={`${uid}-prod-name`}
              type="text"
              value={prodName}
              onChange={(e) => setProdName(e.target.value)}
              placeholder={
                bootstrap.profile === 'HOSPITALITY'
                  ? pick('เช่น ลาเต้เย็น, ข้าวผัดกะเพรา, ผงชาไทย...', 'ເຊັ່ນ ລາເຕ້ເຢັນ, ເຂົ້າຜັດກະເພົາ, ຜົງຊາລາວ...', 'e.g. Iced Latte, Basil Rice, Tea Powder...')
                  : pick('เช่น น้ำดื่ม 600 มล., ขนมปังโฮลวีต...', 'ເຊັ່ນ ນ້ຳດື່ມ 600 ມລ., ເຂົ້າຈີ່...', 'e.g. Drinking Water 600ml, Whole Wheat Bread...')
              }
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div>
            <label htmlFor={`${uid}-prod-sku`} className="block text-ink-muted mb-1">
              {pick('รหัส SKU', 'ລະຫັດ SKU', 'SKU Code')}
            </label>
            <input
              id={`${uid}-prod-sku`}
              type="text"
              value={prodSku}
              onChange={(e) => setProdSku(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${uid}-prod-barcode`} className="block text-ink-muted">
                {pick('รหัสบาร์โค้ด (ยิงปืนสแกนที่ตัวสินค้าได้เลย)', 'ລະຫັດບາໂຄດ (ຍິງປືນສະແກນທີ່ສິນຄ້າໄດ້ເລີຍ)', 'Barcode (scan item directly)')}
              </label>
              <span className="text-[10px] font-medium text-primary-dark">
                {pick('พร้อมรับปืนสแกน', 'ພ້ອມຮັບປືນສະແກນ', 'Scanner Ready')}
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <input
                id={`${uid}-prod-barcode`}
                data-modal-barcode-input="true"
                type="text"
                value={prodBarcode}
                onChange={(e) => setProdBarcode(e.target.value)}
                placeholder={pick('ยิงปืนสแกน หรือเว้นว่างได้...', 'ຍິງປືນສະແກນ ຫຼື ປະວ່າງໄດ້...', 'Scan barcode or leave blank...')}
                className={`h-11 flex-1 min-w-0 rounded-[4px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
              />
              <button
                type="button"
                title={pick('สแกนบาร์โค้ดด้วยกล้อง', 'ສະແກນບາໂຄດດ້ວຍກ້ອງ', 'Scan barcode with camera')}
                aria-label={pick('สแกนบาร์โค้ดด้วยกล้อง', 'ສະແກນບາໂຄດດ້ວຍກ້ອງ', 'Scan barcode with camera')}
                onClick={() => setCameraModal({ mode: 'BARCODE', target: 'MODAL_BARCODE' })}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] border border-primary bg-primary-soft text-primary-dark hover:bg-primary-soft/80 ${UI_INTERACTION.focusButton}`}
              >
                <Camera className="h-4 w-4" />
              </button>
              <button
                type="button"
                title={pick(
                  'สุ่มรหัสบาร์โค้ด EAN-13 มาตรฐานสากลพร้อม Check Digit',
                  'ສຸ່ມລະຫັດບາໂຄດ EAN-13 ມາດຕະຖານສາກົນພ້ອມ Check Digit',
                  'Generate random valid EAN-13 barcode'
                )}
                aria-label={pick('สุ่มรหัสบาร์โค้ดอัตโนมัติ', 'ສຸ່ມລະຫັດບາໂຄດອັດຕະໂນມັດ', 'Generate random barcode')}
                onClick={() => {
                  const existingSet = new Set(
                    bootstrap.catalogDetailed.map((v) => v.barcode).filter((b): b is string => Boolean(b))
                  );
                  setProdBarcode(generateValidInternalEan13(existingSet));
                }}
                className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[4px] border border-hairline bg-surface-1 text-ink-muted hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className="h-4 w-4" />
              </button>
            </div>
          </div>
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor={`${uid}-prod-cat`} className="block text-ink-muted">
                {pick('หมวดหมู่', 'ໝວດໝູ່', 'Category')} ({profileMeta.shortBadge})
              </label>
              <button
                type="button"
                onClick={() => setInlineCatOpen((v) => !v)}
                className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
              >
                {inlineCatOpen
                  ? pick('ปิดฟอร์มเพิ่มหมวด', 'ປິດຟອມເພີ່ມໝວດ', 'Close Form')
                  : pick('+ เพิ่มหมวดหมู่ใหม่', '+ ເພີ່ມໝວດໝູ່ໃໝ່', '+ New Category')}
              </button>
            </div>
            <select
              id={`${uid}-prod-cat`}
              value={prodCategoryId}
              onChange={(e) => setProdCategoryId(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink ${UI_INTERACTION.focusSelect}`}
            >
              {(() => {
                const list = [...profileWarehouseCategories];
                // Keep currently selected category visible if editing an item from another mode
                if (prodCategoryId && !list.some((c) => c.id === prodCategoryId)) {
                  const found = bootstrap.categories.find((c) => c.id === prodCategoryId);
                  if (found) list.unshift(found);
                }
                return list.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name} · {getDepartmentThaiLabel(getCategoryDepartment(c), locale)}
                  </option>
                ));
              })()}
            </select>
            {inlineCatOpen && (
              <div className="mt-2 flex items-center gap-1.5">
                <input
                  id={`${uid}-inline-cat-name`}
                  type="text"
                  aria-label={pick('ชื่อหมวดหมู่ใหม่ด่วน', 'ຊື່ໝວດໝູ່ໃໝ່ດ່ວນ', 'Quick new category name')}
                  value={inlineCatName}
                  onChange={(e) => setInlineCatName(e.target.value)}
                  placeholder={pick('ชื่อหมวดหมู่ใหม่...', 'ຊື່ໝວດໝູ່ໃໝ່...', 'New category name...')}
                  className={`h-9 flex-1 rounded-[4px] border border-primary bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                />
                <button
                  type="button"
                  disabled={busy || !inlineCatName.trim()}
                  onClick={() =>
                    void handleSaveCategory(
                      inlineCatName,
                      bootstrap.profile === 'HOSPITALITY' ? 'HOSPITALITY' : 'RETAIL'
                    )
                  }
                  className={`h-9 rounded-[48px] bg-primary px-3 text-[11px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  {pick('สร้าง', 'ສ້າງ', 'Create')}
                </button>
              </div>
            )}
          </div>
          <div>
            <label htmlFor={`${uid}-prod-unit`} className="block text-ink-muted mb-1">
              {pick('หน่วยนับ (เช่น ชิ้น, แก้ว, กก., มล.)', 'ໜ່ວຍນັບ (ເຊັ່ນ ຊິ້ນ, ຈອກ, ກກ., ມລ.)', 'Unit (e.g. pcs, cup, kg, ml)')}
            </label>
            <input
              id={`${uid}-prod-unit`}
              type="text"
              value={prodUnit}
              onChange={(e) => setProdUnit(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div>
            <label htmlFor={`${uid}-prod-price`} className="block text-primary-hover font-medium mb-1">
              {pick('ราคาขายหน้าร้าน', 'ລາຄາຂາຍໜ້າຮ້ານ', 'Selling Price')} ({currencyCode})
            </label>
            <input
              id={`${uid}-prod-price`}
              type="text"
              value={prodPriceBaht}
              onChange={(e) => setProdPriceBaht(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div>
            <label htmlFor={`${uid}-prod-cost`} className="block text-ink-muted mb-1">
              {pick('ต้นทุนซื้อตั้งต้นต่อหน่วย', 'ຕົ້ນທຶນຊື້ຕໍ່ໜ່ວຍ', 'Default Unit Cost')} ({currencyCode})
            </label>
            <input
              id={`${uid}-prod-cost`}
              type="text"
              value={prodCostBaht}
              onChange={(e) => setProdCostBaht(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
            />
          </div>
          {!editingVariantId && (
            <div>
              <label htmlFor={`${uid}-prod-init`} className="block text-ink-muted mb-1">
                {pick('สต็อกยกมาเริ่มต้น', 'ສະຕັອກຍົກມາເລີ່ມຕົ້ນ', 'Opening Stock Qty')}
              </label>
              <input
                id={`${uid}-prod-init`}
                type="text"
                value={prodInitStock}
                onChange={(e) => setProdInitStock(e.target.value)}
                className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
              />
            </div>
          )}
          <div>
            <label htmlFor={`${uid}-prod-low`} className="block text-ink-muted mb-1">
              {pick('จุดเตือนสต็อกต่ำ (Low Stock)', 'ຈຸດເຕືອນສະຕັອກຕ່ຳ (Low Stock)', 'Low Stock Alert Threshold')}
            </label>
            <input
              id={`${uid}-prod-low`}
              type="text"
              value={prodLowStock}
              onChange={(e) => setProdLowStock(e.target.value)}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
            />
          </div>

          <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
            <label className="flex items-center gap-2 rounded-[4px] border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors duration-200 hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
              <input
                type="checkbox"
                checked={prodActive}
                onChange={(e) => setProdActive(e.target.checked)}
                className="accent-primary focus-visible:ring-2 focus-visible:ring-primary"
              />
              <span>{pick('เปิดจำหน่ายบนหน้าขาย POS', 'ເປີດຈຳໜ່າຍເທິງໜ້າຂາຍ POS', 'Active on POS Register')}</span>
            </label>
            {bootstrap.profile !== 'RETAIL' && (
              <>
                <label className="flex items-center gap-2 rounded-[4px] border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors duration-200 hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodIsComposite}
                    onChange={(e) => setProdIsComposite(e.target.checked)}
                    className="accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span>{pick('ผูกสูตร BOM (ตัดวัตถุดิบสด)', 'ຜູກສູດ BOM (ຕັດວັດຖຸດິບສົດ)', 'Use BOM Recipe (Live Deduction)')}</span>
                </label>
                <label className="flex items-center gap-2 rounded-[4px] border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors duration-200 hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodUseProduction}
                    onChange={(e) => {
                      setProdUseProduction(e.target.checked);
                      if (e.target.checked) setProdIsComposite(true);
                    }}
                    className="accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span>{pick('ต้มเตรียมล่วงหน้า (Pre-Built)', 'ຕົ້ມກຽມລ່ວງໜ້າ (Pre-Built)', 'Pre-Built Batch Item')}</span>
                </label>
              </>
            )}
            {bootstrap.profile !== 'HOSPITALITY' && (
              <label className="flex items-center gap-2 rounded-[4px] border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors duration-200 hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                <input
                  type="checkbox"
                  checked={prodIsScale}
                  onChange={(e) => setProdIsScale(e.target.checked)}
                  className="accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                />
                <span>{pick('สินค้าชั่งน้ำหนักสด (บาร์โค้ด กก.)', 'ສິນຄ້າຊັ່ງນ້ຳໜັກສົດ (ບາໂຄດ ກກ.)', 'Weighted Scale Item (EAN-13 kg/price)')}</span>
              </label>
            )}
          </div>

          {bootstrap.modifierGroups.length > 0 && (
            <div className="sm:col-span-2 rounded-[4px] border border-hairline bg-surface-1 p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink">
                  {pick(
                    'กลุ่มตัวเลือกเสริมประจำเมนูนี้ (Modifiers)',
                    'ກຸ່ມຕົວເລືອກເສີມປະຈຳເມນູນີ້ (Modifiers)',
                    'Item-Specific Modifier Groups'
                  )}
                </span>
                <div className="inline-flex rounded-[48px] border border-hairline bg-canvas p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => setProdModBindingMode('AUTO')}
                    className={`rounded-[48px] px-3 py-1 font-medium transition-colors ${UI_INTERACTION.focusButton} ${prodModBindingMode === 'AUTO'
                      ? 'bg-primary text-white'
                      : 'text-ink-muted hover:text-ink'
                      }`}
                  >
                    {pick('ค่าอัตโนมัติตามหมวด/สูตร', 'ຄ່າອັດຕະໂນມັດຕາມໝວດ/ສູດ', 'Auto by Recipe/Station')}
                  </button>
                  <button
                    type="button"
                    onClick={() => setProdModBindingMode('CUSTOM')}
                    className={`rounded-[48px] px-3 py-1 font-medium transition-colors ${UI_INTERACTION.focusButton} ${prodModBindingMode === 'CUSTOM'
                      ? 'bg-primary text-white'
                      : 'text-ink-muted hover:text-ink'
                      }`}
                  >
                    {pick('เลือกผูกเฉพาะเมนูนี้', 'ເລືອກຜູກສະເພາະເມນູນີ້', 'Custom Selection')}
                  </button>
                </div>
              </div>
              {prodModBindingMode === 'AUTO' ? (
                <p className="text-[11px] text-ink-muted">
                  {pick(
                    'ใช้กฎเดิมอัตโนมัติ (แสดงทุกกลุ่มตัวเลือกเฉพาะเมนูที่ผูกสูตร BOM หรืออยู่สถานีบาร์/ครัว)',
                    'ໃຊ້ກົດເດີມອັດຕະໂນມັດ (ສະແດງທຸກກຸ່ມຕົວເລືອກສະເພາະເມນູທີ່ຜູກສູດ BOM ຫຼື ສະຖານີບາ/ຄົວ)',
                    'Uses legacy rule (shows store modifier groups on BOM composite items and Bar/Kitchen dishes).'
                  )}
                </p>
              ) : (
                <div className="space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    {bootstrap.modifierGroups.map((grp) => {
                      const checked = prodModifierGroupIds.includes(grp.id);
                      return (
                        <label
                          key={grp.id}
                          className={`flex items-center justify-between gap-2 rounded-[4px] border p-2.5 text-xs cursor-pointer transition-colors ${checked
                            ? 'border-primary bg-primary-soft text-ink font-medium'
                            : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                            }`}
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setProdModifierGroupIds((prev) =>
                                    prev.includes(grp.id) ? prev : [...prev, grp.id]
                                  );
                                } else {
                                  setProdModifierGroupIds((prev) =>
                                    prev.filter((id) => id !== grp.id)
                                  );
                                }
                              }}
                              className="accent-primary"
                            />
                            <span>{grp.name}</span>
                          </span>
                          <span className="text-[10px] text-ink-muted">{grp.selectionType}</span>
                        </label>
                      );
                    })}
                  </div>
                  <p className="text-[11px] text-ink-muted">
                    {pick(
                      'หากไม่ติ๊กเลือกกลุ่มใดเลย ระบบจะซ่อนตัวเลือกเสริมสำหรับเมนูนี้ (กดสั่งได้ทันทีใน 1 คลิก)',
                      'ຫາກບໍ່ຕິກເລືອກກຸ່ມໃດເລີຍ ລະບົບຈະຊ່ອນຕົວເລືອກເສີມສຳລັບເມນູນີ້ (ສັ່ງໄດ້ທັນທີໃນ 1 ຄລິກ)',
                      'Leave all unchecked to hide all modifiers for this menu item (enables 1-tap quick-add).'
                    )}
                  </p>
                </div>
              )}
            </div>
          )}

          {bootstrap.profile !== 'RETAIL' && (
            <div className="sm:col-span-2 rounded-[4px] border border-hairline bg-surface-1 p-3.5 space-y-3">
              <div>
                <label
                  htmlFor={`${uid}-prod-menu-desc`}
                  className="block text-xs font-medium text-ink mb-1"
                >
                  {pick(
                    'คำอธิบายเมนูสำหรับหน้า Guest QR (ไม่บังคับ · สูงสุด 160 ตัวอักษร)',
                    'ຄຳອະທິບາຍເມນູສຳລັບໜ້າ Guest QR (ສູງສຸດ 160 ຕົວອັກສອນ)',
                    'Guest QR Dish Description (Optional · max 160 chars)'
                  )}
                </label>
                <textarea
                  id={`${uid}-prod-menu-desc`}
                  rows={2}
                  maxLength={160}
                  value={prodMenuDesc}
                  onChange={(e) => setProdMenuDesc(e.target.value)}
                  placeholder={pick(
                    'เช่น ซุปเคี่ยว 12 ชั่วโมง เสิร์ฟพร้อมเนื้อวากิวย่างเตาถ่าน...',
                    'ເຊັ່ນ ນ້ຳຊຸບຕົ້ມ 12 ຊົ່ວໂມງ ເສີບພ້ອມຊີ້ນຍ່າງ...',
                    'e.g. 12-hour slow simmered broth with charcoal-seared toppings...'
                  )}
                  className={`w-full rounded-[4px] border border-hairline bg-canvas p-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                />
                <div className="mt-1 flex justify-between text-[10px] text-ink-muted">
                  <span>
                    {pick(
                      'แสดงในโหมด Editorial Showcase และ Tasting List บนมือถือลูกค้า',
                      'ສະແດງໃນໂໝດ Editorial Showcase ແລະ Tasting List ເທິງມືຖືລູກຄ້າ',
                      'Shown in Editorial Showcase & Tasting List guest layouts'
                    )}
                  </span>
                  <span className="font-mono-num">{prodMenuDesc.length}/160</span>
                </div>
              </div>

              <div>
                <div className="text-xs font-medium text-ink mb-1.5">
                  {pick('แท็กจุดเด่นเมนู (Guest Menu Badges)', 'ແທັກຈຸດເດັ່ນເມນູ (Badges)', 'Guest Menu Badges')}
                </div>
                <div className="flex flex-wrap gap-2">
                  {GUEST_MENU_BADGE_IDS.map((badgeId) => {
                    const checked = prodMenuBadges.includes(badgeId);
                    const lbl = MENU_BADGE_LABELS[badgeId] ?? { th: badgeId, lo: badgeId, en: badgeId };
                    return (
                      <label
                        key={badgeId}
                        className={`inline-flex items-center gap-1.5 rounded-[48px] border px-3 py-1.5 text-xs cursor-pointer transition-colors ${
                          checked
                            ? 'border-primary bg-primary-soft text-primary-dark font-medium'
                            : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            if (e.target.checked) {
                              setProdMenuBadges((prev) =>
                                prev.includes(badgeId) ? prev : [...prev, badgeId]
                              );
                            } else {
                              setProdMenuBadges((prev) => prev.filter((id) => id !== badgeId));
                            }
                          }}
                          className="accent-primary"
                        />
                        <span>{pick(lbl.th, lbl.lo, lbl.en)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="border-t border-hairline bg-surface-1 px-6 py-4 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {editingVariantId && (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const target = bootstrap.catalogDetailed.find((v) => v.id === editingVariantId);
                    if (target) {
                      setProductModalOpen(false);
                      setQuickBarcodeTarget(target);
                    }
                  }}
                  className={`inline-flex h-[44px] items-center gap-1.5 rounded-[48px] border border-primary bg-primary-soft px-4 font-google-display text-xs font-medium text-primary-dark hover:bg-primary hover:text-white ${UI_INTERACTION.focusButton}`}
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>{pick('พิมพ์บาร์โค้ด', 'ພິມບາໂຄດ', 'Print Label')}</span>
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    const target = bootstrap.catalogDetailed.find((v) => v.id === editingVariantId);
                    if (target) {
                      setConfirmDeleteVariant(target);
                    }
                  }}
                  className={`inline-flex h-[44px] items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>{pick('ลบสินค้านี้', 'ລຶບສິນຄ້ານີ້', 'Delete Item')}</span>
                </button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setProductModalOpen(false)}
              className={`h-[46px] rounded-[48px] border border-hairline bg-canvas px-6 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={busy || !prodName.trim() || !prodSku.trim()}
              onClick={() => void handleSaveProduct()}
              className={`h-[46px] rounded-[48px] bg-primary px-7 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {pick('บันทึกรายการสินค้า', 'ບັນທຶກລາຍການສິນຄ້າ', 'Save Product')}
            </button>
          </div>
        </div>
      </ModalDialog>
  );
};
