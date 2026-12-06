/**
 * RUBE-STOCK-POS v3.3 Modular Warehouse Sub-Component: ProductVariantEditorModal
 * Profile-adaptive Product / Menu / Ingredient / Construction Material editor.
 */

import React, { type ChangeEvent, type Dispatch, type RefObject, type SetStateAction } from 'react';
import {
  Camera,
  Check,
  ChevronDown,
  Coffee,
  HardHat,
  ImagePlus,
  Package,
  Printer,
  RefreshCw,
  ShoppingBag,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { generateValidInternalEan13 } from '../../../../../hal-drivers/src/barcode/mod.ts';
import type { CurrencyCode } from '../../../../../shared-contracts/src/currency.ts';
import { GUEST_MENU_BADGE_IDS } from '../../../../../shared-contracts/src/qr-ordering.ts';
import { useI18n } from '../../i18n/index.tsx';
import {
  type BootstrapPayload,
  type CatalogVariantDetailDto,
  type CategoryDto,
  type GuestMenuBadgeId,
} from '../../types.ts';
import {
  getCategoryDepartment,
  getDepartmentLabel,
  getWarehouseProfileCopy,
  type ShopCategoryDepartment,
  type WarehouseEditorItemKind,
} from '../../utils/profile-domain.ts';
import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { MENU_BADGE_LABELS } from './warehouse-types.ts';

export interface ProductVariantEditorModalProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  cameraModal: { mode: 'BARCODE' | 'PHOTO'; target: 'CATALOG_SCAN' | 'MODAL_BARCODE' | 'MODAL_PHOTO' } | null;
  confirmDeleteVariant: CatalogVariantDetailDto | null;
  currencyCode: CurrencyCode;
  deletingVariant: boolean;
  editingVariantId: string | undefined;
  handleProductPhotoFileSelect: (e: ChangeEvent<HTMLInputElement, Element>) => Promise<void>;
  handleSaveCategory: (
    overrideName?: string | undefined,
    overrideDept?: ShopCategoryDepartment | undefined
  ) => Promise<void>;
  handleSaveProduct: () => Promise<void>;
  handleSelectItemKind: (nextKind: WarehouseEditorItemKind) => void;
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
  prodItemKind: WarehouseEditorItemKind;
  prodLowStock: string;
  prodMenuBadges: GuestMenuBadgeId[];
  prodMenuDesc: string;
  prodModBindingMode: 'AUTO' | 'CUSTOM';
  prodModifierGroupIds: string[];
  prodName: string;
  prodNameInputRef: RefObject<HTMLInputElement | null>;
  prodPriceBaht: string;
  prodSku: string;
  productModalOpen: boolean;
  prodUnit: string;
  prodUseProduction: boolean;
  profileMeta: {
    shortBadge: string;
    titleThai: string;
    newItemButtonLabel: string;
    catalogTitleThai: string;
    defaultUnit: string;
  };
  profileWarehouseCategories: CategoryDto[];
  setCameraModal: Dispatch<
    SetStateAction<{ mode: 'BARCODE' | 'PHOTO'; target: 'CATALOG_SCAN' | 'MODAL_BARCODE' | 'MODAL_PHOTO' } | null>
  >;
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
  setProdModBindingMode: Dispatch<SetStateAction<'AUTO' | 'CUSTOM'>>;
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
  handleSelectItemKind,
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
  prodItemKind,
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
  const profile = bootstrap.profile;
  const profileCopy = getWarehouseProfileCopy(profile, locale);

  const isRawMaterial = prodItemKind === 'RAW_MATERIAL';
  const isMenuKind = prodItemKind === 'MENU';
  const isConstructionKind = profile === 'CONSTRUCTION' || prodItemKind === 'CONSTRUCTION';
  const isRetailKind = prodItemKind === 'RETAIL';

  const showItemKindSelector = profile === 'HOSPITALITY' || profile === 'HYBRID';
  const showModifiersSection =
    isMenuKind &&
    Boolean(bootstrap.featureFlags.enableRoleBasedModifiers) &&
    bootstrap.modifierGroups.length > 0;
  const showGuestQrSection = isMenuKind && Boolean(bootstrap.featureFlags.enableGuestQrOrdering);
  const showBomCompositeToggle =
    (isMenuKind && Boolean(bootstrap.featureFlags.enableMultiLevelBom)) ||
    (isConstructionKind && Boolean(bootstrap.featureFlags.enableMultiLevelBom));
  const showPreBuiltToggle =
    (isMenuKind || isRawMaterial) &&
    (profile === 'HOSPITALITY' || profile === 'HYBRID') &&
    Boolean(bootstrap.featureFlags.enableMultiLevelBom);
  const showWeightedScaleToggle =
    (isRetailKind || isConstructionKind) && Boolean(bootstrap.featureFlags.enableScaleBarcodeParser);

  const inlineCategoryDept: ShopCategoryDepartment = isRawMaterial
    ? 'RAW_MATERIAL'
    : isMenuKind
      ? 'HOSPITALITY'
      : 'RETAIL';

  const modalTitle = editingVariantId
    ? isConstructionKind
      ? pick('แก้ไขข้อมูลวัสดุก่อสร้าง / สินค้า', 'ແກ້ໄຂຂໍ້ມູນວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າ', 'Edit Construction Material')
      : isRawMaterial
        ? pick('แก้ไขข้อมูลวัตถุดิบหลังร้าน', 'ແກ້ໄຂຂໍ້ມູນວັດຖຸດິບຫຼັງຮ້ານ', 'Edit Kitchen Ingredient')
        : isMenuKind
          ? pick('แก้ไขข้อมูลเมนูอาหาร / เครื่องดื่ม', 'ແກ້ໄຂຂໍ້ມູນເມນູອາຫານ / ເຄື່ອງດື່ມ', 'Edit Menu Item')
          : pick('แก้ไขข้อมูลสินค้าปลีก', 'ແກ້ໄຂຂໍ້ມູນສິນຄ້າຂາຍຍ່ອຍ', 'Edit Retail Product')
    : isConstructionKind
      ? pick('เพิ่มวัสดุก่อสร้าง / สินค้าใหม่เข้าคลัง', 'ເພີ່ມວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າໃໝ່ເຂົ້າສາງ', 'New Construction Material')
      : isRawMaterial
        ? pick('เพิ่มวัตถุดิบหลังร้าน / ของเตรียมใหม่', 'ເພີ່ມວັດຖຸດິບຫຼັງຮ້ານ / ຂອງກຽມໃໝ່', 'New Kitchen Ingredient')
        : isMenuKind
          ? pick('เพิ่มเมนูอาหาร / เครื่องดื่มใหม่', 'ເພີ່ມເມນູອາຫານ / ເຄື່ອງດື່ມໃໝ່', 'New Menu Item')
          : pick('เพิ่มสินค้าปลีกใหม่เข้าคลัง', 'ເພີ່ມສິນຄ້າຂາຍຍ່ອຍໃໝ່ເຂົ້າສາງ', 'New Retail Product');

  const photoTitle = isConstructionKind
    ? pick('รูปภาพวัสดุก่อสร้าง / สินค้า', 'ຮູບພາບວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າ', 'Material / Product Photo')
    : isRawMaterial
      ? pick('รูปอ้างอิงวัตถุดิบ (ไม่บังคับ)', 'ຮູບອ້າງອີງວັດຖຸດິບ (ບໍ່ບັງຄັບ)', 'Ingredient Reference Photo (Optional)')
      : isMenuKind
        ? pick('รูปภาพเมนู (แสดงบนหน้าขาย POS และเมนู QR)', 'ຮູບພາບເມນູ (ສະແດງເທິງໜ້າຂາຍ POS ແລະ ເມນູ QR)', 'Menu Photo (Shown on POS & Guest QR)')
        : pick('รูปภาพสินค้า (แสดงบนหน้าขาย POS และคลัง)', 'ຮູບພາບສິນຄ້າ (ສະແດງເທິງໜ້າຂາຍ POS ແລະ ສາງ)', 'Product Photo (Shown on POS & Inventory)');

  const nameLabel = isConstructionKind
    ? pick('ชื่อวัสดุก่อสร้าง / สินค้า', 'ຊື່ວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າ', 'Material / Product Name')
    : isRawMaterial
      ? pick('ชื่อวัตถุดิบ / ของเตรียม', 'ຊື່ວັດຖຸດິບ / ຂອງກຽມ', 'Ingredient / Prep Name')
      : isMenuKind
        ? pick('ชื่อเมนูอาหาร / เครื่องดื่ม', 'ຊື່ເມນູອາຫານ / ເຄື່ອງດື່ມ', 'Menu Item Name')
        : pick('ชื่อสินค้าปลีก', 'ຊື່ສິນຄ້າຂາຍຍ່ອຍ', 'Product Name');

  const namePlaceholder = isConstructionKind
    ? pick(
        'เช่น ปูนซีเมนต์ปอร์ตแลนด์ 50 กก., เหล็กข้ออ้อย DB12, ท่อ PVC 4 นิ้ว...',
        'ເຊັ່ນ ຊີມັງ 50 ກກ., ເຫຼັກຂໍ້ອ້ອຍ DB12, ທໍ່ PVC 4 ນິ້ວ...',
        'e.g. Portland Cement 50kg, Rebar DB12, PVC Pipe 4-inch...'
      )
    : isRawMaterial
      ? pick(
          'เช่น เมล็ดกาแฟคั่ว, นมสดจืด, ผงชาไทย, ไข่มุกดิบ, น้ำเชื่อม...',
          'ເຊັ່ນ ແກ່ນກາເຟຄົ້ວ, ນົມສົດ, ຜົງຊາ, ໄຂ່ມຸກດິບ, ນ້ຳເຊື່ອມ...',
          'e.g. Roasted Coffee Beans, Fresh Milk, Tea Powder, Raw Boba...'
        )
      : isMenuKind
        ? pick(
            'เช่น ลาเต้เย็น, ชาไทยเย็น, ข้าวผัดกะเพราหมูสับ...',
            'ເຊັ່ນ ລາເຕ້ເຢັນ, ຊາເຢັນ, ເຂົ້າຜັດກະເພົາ...',
            'e.g. Iced Latte, Thai Iced Tea, Stir-Fried Basil Rice...'
          )
        : pick(
            'เช่น น้ำดื่ม 600 มล., ขนมปังโฮลวีต, สบู่ก้อน...',
            'ເຊັ່ນ ນ້ຳດື່ມ 600 ມລ., ເຂົ້າຈີ່, ສະບູກ້ອນ...',
            'e.g. Drinking Water 600ml, Whole Wheat Bread, Soap Bar...'
          );

  const unitLabel = isConstructionKind
    ? pick('หน่วยฐานที่เก็บสต็อก', 'ໜ່ວຍຖານທີ່ເກັບສະຕັອກ', 'Base Stock Unit')
    : isRawMaterial
      ? pick('หน่วยวัดวัตถุดิบ (ใช้ตัดสูตร)', 'ໜ່ວຍວັດວັດຖຸດິບ (ໃຊ້ຕັດສູດ)', 'Ingredient Stock Unit')
      : isMenuKind
        ? pick('หน่วยขาย', 'ໜ່ວຍຂາຍ', 'Serving Unit')
        : pick('หน่วยนับสินค้า', 'ໜ່ວຍນັບສິນຄ້າ', 'Product Unit');

  const unitPresets = profileCopy.unitPresetsByKind[prodItemKind];

  const scopedCategoriesForKind = (() => {
    const matching = profileWarehouseCategories.filter((c) => {
      const dept = getCategoryDepartment(c);
      if (isRawMaterial) return dept === 'RAW_MATERIAL';
      if (isMenuKind) return dept === 'HOSPITALITY';
      return dept === 'RETAIL';
    });
    const list = matching.length > 0 ? [...matching] : [...profileWarehouseCategories];
    if (prodCategoryId && !list.some((c) => c.id === prodCategoryId)) {
      const found = bootstrap.categories.find((c) => c.id === prodCategoryId);
      if (found) list.unshift(found);
    }
    return list;
  })();

  const itemKindChoices: ReadonlyArray<{
    kind: WarehouseEditorItemKind;
    title: string;
    desc: string;
    icon: React.ComponentType<{ className?: string }>;
  }> =
    profile === 'HOSPITALITY'
      ? [
          {
            kind: 'MENU',
            title: pick('เมนูขายหน้าร้าน', 'ເມນູຂາຍໜ້າຮ້ານ', 'Storefront Menu Item'),
            desc: pick(
              'แสดงบนหน้าขาย POS และเมนู QR ส่งออเดอร์เข้าจอครัว/บาร์ได้',
              'ສະແດງເທິງໜ້າຂາຍ POS ແລະ ເມນູ QR ສົ່ງອໍເດີເຂົ້າຈໍຄົວ/ບາໄດ້',
              'Sold on POS & Guest QR menu, routed to Kitchen/Bar display'
            ),
            icon: Coffee,
          },
          {
            kind: 'RAW_MATERIAL',
            title: pick('วัตถุดิบหลังร้าน / ของเตรียม', 'ວັດຖຸດິບຫຼັງຮ້ານ / ຂອງກຽມ', 'Kitchen Ingredient / Prep'),
            desc: pick(
              'ซ่อนจากหน้าขาย ไม่ต้องตั้งราคาขาย ใช้ตัดสต็อกตามสูตร BOM และรับเข้า PO',
              'ຊ່ອນຈາກໜ້າຂາຍ ບໍ່ຕ້ອງຕັ້ງລາຄາຂາຍ ໃຊ້ຕັດສະຕັອກຕາມສູດ BOM ແລະ ຮັບເຂົ້າ PO',
              'Hidden from POS with no selling price — tracked for recipes & PO receiving'
            ),
            icon: Package,
          },
        ]
      : [
          {
            kind: 'RETAIL',
            title: pick('สินค้าปลีก', 'ສິນຄ້າຂາຍຍ່ອຍ', 'Retail Product'),
            desc: pick(
              'ขายเป็นชิ้น/แพ็กหน้าร้าน สแกนบาร์โค้ดไว ไม่ส่งจอครัว',
              'ຂາຍເປັນຊິ້ນ/ແພັກໜ້າຮ້ານ ສະແກນບາໂຄດໄວ ບໍ່ສົ່ງຈໍຄົວ',
              'Sold by barcode/unit at counter, skips kitchen display'
            ),
            icon: ShoppingBag,
          },
          {
            kind: 'MENU',
            title: pick('เมนูอาหาร / เครื่องดื่ม', 'ເມນູອາຫານ / ເຄື່ອງດື່ມ', 'Café / Kitchen Menu'),
            desc: pick(
              'ส่งจอครัว/บาร์ รองรับสูตร BOM, ท็อปปิ้ง และเมนู QR ลูกค้า',
              'ສົ່ງຈໍຄົວ/ບາ ຮອງຮັບສູດ BOM, ທັອບປິ້ງ ແລະ ເມນູ QR ລູກຄ້າ',
              'Kitchen/Bar item supporting BOM recipes, modifiers & Guest QR'
            ),
            icon: Coffee,
          },
          {
            kind: 'RAW_MATERIAL',
            title: pick('วัตถุดิบหลังร้าน', 'ວັດຖຸດິບຫຼັງຮ້ານ', 'Kitchen Ingredient'),
            desc: pick(
              'ซ่อนจากหน้าขาย ไม่ต้องกรอกราคาขาย ใช้ตัดสต็อกในสูตรและรับของ PO',
              'ຊ່ອນຈາກໜ້າຂາຍ ບໍ່ຕ້ອງປ້ອນລາຄາຂາຍ ໃຊ້ຕັດສະຕັອກໃນສູດ ແລະ ຮັບເຄື່ອງ PO',
              'Hidden from POS — tracks back-of-house ingredient stock & cost'
            ),
            icon: Package,
          },
        ];

  const hasCustomMenuExtras =
    prodModBindingMode === 'CUSTOM' || prodMenuDesc.trim().length > 0 || prodMenuBadges.length > 0;

  const saveButtonLabel = isConstructionKind
    ? pick('บันทึกวัสดุก่อสร้าง', 'ບັນທຶກວັດສະດຸກໍ່ສ້າງ', 'Save Material')
    : isRawMaterial
      ? pick('บันทึกวัตถุดิบ', 'ບັນທຶກວັດຖຸດິບ', 'Save Ingredient')
      : isMenuKind
        ? pick('บันทึกเมนู', 'ບັນທຶກເມນູ', 'Save Menu Item')
        : pick('บันทึกสินค้าปลีก', 'ບັນທຶກສິນຄ້າຂາຍຍ່ອຍ', 'Save Retail Product');

  const deleteButtonLabel = isConstructionKind
    ? pick('ลบรายการนี้', 'ລຶບລາຍການນີ້', 'Delete Material')
    : isRawMaterial
      ? pick('ลบวัตถุดิบนี้', 'ລຶບວັດຖຸດິບນີ້', 'Delete Ingredient')
      : isMenuKind
        ? pick('ลบเมนูนี้', 'ລຶບເມນູນີ້', 'Delete Menu')
        : pick('ลบสินค้านี้', 'ລຶບສິນຄ້ານີ້', 'Delete Product');

  return (
    <ModalDialog
      open={productModalOpen}
      canDismiss={!confirmDeleteVariant && !cameraModal && !busy && !deletingVariant}
      onClose={() => setProductModalOpen(false)}
      labelledBy={`${uid}-prod-modal-title`}
      maxWidthClass="max-w-2xl"
    >
      <form
        aria-labelledby={`${uid}-prod-modal-title`}
        onSubmit={(e) => {
          e.preventDefault();
          if (!busy && prodName.trim() && prodSku.trim()) {
            void handleSaveProduct();
          }
        }}
        className="flex flex-col flex-1 min-h-0 overflow-hidden"
      >
        <div className="flex items-start justify-between gap-3 border-b border-hairline px-6 py-4 bg-canvas shrink-0">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full bg-primary-soft px-2.5 py-0.5 text-[11px] font-medium text-primary-dark mb-1">
              {isConstructionKind ? (
                <HardHat className="h-3.5 w-3.5" aria-hidden="true" />
              ) : isMenuKind ? (
                <Coffee className="h-3.5 w-3.5" aria-hidden="true" />
              ) : isRawMaterial ? (
                <Package className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ShoppingBag className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{profileMeta.shortBadge}</span>
            </div>
            <h3 id={`${uid}-prod-modal-title`} className="font-google-display text-[20px] font-normal text-ink">
              {modalTitle}
            </h3>
          </div>
          <button
            type="button"
            aria-label={pick('ปิดหน้าต่าง', 'ປິດໜ້າຕ່າງ', 'Close dialog')}
            onClick={() => setProductModalOpen(false)}
            className={`flex h-9 w-9 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink shrink-0 ${UI_INTERACTION.focusButton}`}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-6 space-y-5 text-xs overflow-y-auto flex-1">
          {/* Step 1 (Hospitality / Hybrid): Explicit Item Kind Radio Cards */}
          {showItemKindSelector && (
            <fieldset className="space-y-2.5">
              <legend className="font-google-display text-xs font-semibold text-ink mb-2">
                {pick(
                  '1. เลือกประเภทรายการที่ต้องการบันทึก',
                  '1. ເລືອກປະເພດລາຍການທີ່ຕ້ອງການບັນທຶກ',
                  '1. Choose what type of item you are adding'
                )}
              </legend>
              <div
                className={`grid grid-cols-1 gap-2.5 ${
                  itemKindChoices.length === 2 ? 'sm:grid-cols-2' : 'sm:grid-cols-3'
                }`}
              >
                {itemKindChoices.map((choice) => {
                  const Icon = choice.icon;
                  const selected = prodItemKind === choice.kind;
                  return (
                    <label
                      key={choice.kind}
                      className={`relative flex items-start gap-2.5 rounded-xl border p-3 cursor-pointer transition-colors ${
                        selected
                          ? 'border-primary bg-primary-soft/65 ring-1 ring-primary/30'
                          : 'border-hairline bg-canvas hover:border-primary/60 hover:bg-surface-1'
                      }`}
                    >
                      <input
                        type="radio"
                        name={`${uid}-item-kind`}
                        value={choice.kind}
                        checked={selected}
                        onChange={() => handleSelectItemKind(choice.kind)}
                        className="sr-only"
                      />
                      <span
                        className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                          selected ? 'bg-primary text-white' : 'bg-surface-1 text-ink-muted'
                        }`}
                      >
                        <Icon className="h-4 w-4" aria-hidden="true" />
                      </span>
                      <span className="min-w-0 flex-1 space-y-0.5">
                        <span className="flex items-center justify-between gap-1 font-google-display text-xs font-semibold text-ink">
                          <span>{choice.title}</span>
                          {selected && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
                          )}
                        </span>
                        <span className="block text-[11px] leading-snug text-ink-muted">
                          {choice.desc}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          )}

          {/* Section: Core Identity, Photo, Category & Unit */}
          <fieldset className="rounded-xl border border-hairline bg-canvas p-4 space-y-4">
            <legend className="px-1.5 font-google-display text-xs font-semibold text-ink">
              {showItemKindSelector
                ? pick('2. ข้อมูลหลัก หมวดหมู่ และหน่วยนับ', '2. ຂໍ້ມູນຫຼັກ ໝວດໝູ່ ແລະ ໜ່ວຍນັບ', '2. Basic Details, Category & Unit')
                : pick('ข้อมูลหลัก หมวดหมู่ และหน่วยนับ', 'ຂໍ້ມູນຫຼັກ ໝວດໝູ່ ແລະ ໜ່ວຍນັບ', 'Basic Details, Category & Unit')}
            </legend>

            {/* Photo Upload & Camera Capture */}
            <div className="rounded-lg border border-hairline bg-surface-1 p-3.5 flex flex-wrap items-center gap-3.5">
              <div className="h-[76px] w-[100px] shrink-0 overflow-hidden rounded-[6px] border border-hairline bg-canvas flex items-center justify-center">
                {prodImagePreviewUrl ? (
                  <img
                    src={prodImagePreviewUrl}
                    alt={photoTitle}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="text-center text-[11px] text-ink-muted px-2">
                    <ImagePlus className="h-4 w-4 mx-auto mb-1 text-ink-muted" aria-hidden="true" />
                    <span>{pick('ยังไม่มีรูป', 'ຍັງບໍ່ມີຮູບ', 'No Photo')}</span>
                  </div>
                )}
              </div>

              <div className="flex-1 min-w-[200px] space-y-2">
                <div className="font-google-display text-xs font-semibold text-ink">{photoTitle}</div>
                <p className="text-[11px] text-ink-muted">
                  {pick(
                    'รองรับ JPG / PNG / WebP ย่อขนาดอัตโนมัติและเก็บในเครื่องแบบออฟไลน์ 100%',
                    'ຮອງຮັບ JPG / PNG / WebP ຫຍໍ້ຂະໜາດອັດຕະໂນມັດ ແລະ ເກັບໃນເຄື່ອງແບບອອບໄລນ໌ 100%',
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
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-primary bg-canvas px-3 text-xs font-medium text-primary hover:bg-primary-soft/50 ${UI_INTERACTION.focusButton}`}
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('เลือกรูปภาพ', 'ເລືອກຮູບພາບ', 'Choose Image')}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCameraModal({ mode: 'PHOTO', target: 'MODAL_PHOTO' })}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3 text-xs font-medium text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('ถ่ายรูปจากกล้อง', 'ຖ່າຍຮູບຈາກກ້ອງ', 'Take Photo')}</span>
                  </button>
                  {prodImagePreviewUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setProdImagePreviewUrl(null);
                        setProdImagePendingDataUrl(null);
                      }}
                      className={`inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-canvas px-3 text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{pick('ลบรูป', 'ລຶບຮູບ', 'Remove')}</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="sm:col-span-2">
                <label htmlFor={`${uid}-prod-name`} className="block font-medium text-ink mb-1">
                  {nameLabel} <span className="text-danger" aria-hidden="true">*</span>
                </label>
                <input
                  ref={prodNameInputRef}
                  id={`${uid}-prod-name`}
                  name="itemName"
                  type="text"
                  required
                  value={prodName}
                  onChange={(e) => setProdName(e.target.value)}
                  placeholder={namePlaceholder}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor={`${uid}-prod-cat`} className="block font-medium text-ink">
                    {pick('หมวดหมู่', 'ໝວດໝູ່', 'Category')}
                  </label>
                  <button
                    type="button"
                    onClick={() => setInlineCatOpen((v) => !v)}
                    className="text-[11px] font-medium text-primary hover:underline cursor-pointer"
                  >
                    {inlineCatOpen
                      ? pick('ปิดฟอร์มเพิ่มหมวด', 'ປິດຟອມເພີ່ມໝວດ', 'Close')
                      : pick('+ เพิ่มหมวดหมู่ใหม่', '+ ເພີ່ມໝວດໝູ່ໃໝ່', '+ New Category')}
                  </button>
                </div>
                <select
                  id={`${uid}-prod-cat`}
                  name="categoryId"
                  value={prodCategoryId}
                  onChange={(e) => setProdCategoryId(e.target.value)}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  {scopedCategoriesForKind.map((c) => (
                    <option key={c.id} value={c.id}>
                      {showItemKindSelector
                        ? `${c.name} · ${getDepartmentLabel(getCategoryDepartment(c), locale, profile)}`
                        : c.name}
                    </option>
                  ))}
                </select>
                {inlineCatOpen && (
                  <div className="mt-2 flex items-center gap-1.5">
                    <input
                      id={`${uid}-inline-cat-name`}
                      type="text"
                      aria-label={pick('ชื่อหมวดหมู่ใหม่ด่วน', 'ຊື່ໝວດໝູ່ໃໝ່ດ່ວນ', 'Quick new category name')}
                      value={inlineCatName}
                      onChange={(e) => setInlineCatName(e.target.value)}
                      placeholder={profileCopy.categoryNamePlaceholder}
                      className={`h-9 flex-1 rounded-[6px] border border-primary bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                    />
                    <button
                      type="button"
                      disabled={busy || !inlineCatName.trim()}
                      onClick={() => void handleSaveCategory(inlineCatName, inlineCategoryDept)}
                      className={`h-9 rounded-full bg-primary px-3.5 text-[11px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      {pick('สร้าง', 'ສ້າງ', 'Create')}
                    </button>
                  </div>
                )}
              </div>

              <div>
                <label htmlFor={`${uid}-prod-unit`} className="block font-medium text-ink mb-1">
                  {unitLabel}
                </label>
                <input
                  id={`${uid}-prod-unit`}
                  name="unitName"
                  type="text"
                  required
                  value={prodUnit}
                  onChange={(e) => setProdUnit(e.target.value)}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink ${UI_INTERACTION.focusControl}`}
                />
                <div className="mt-1.5 flex flex-wrap gap-1" role="group" aria-label={pick('หน่วยนับด่วน', 'ໜ່ວຍນັບດ່ວນ', 'Quick unit presets')}>
                  {unitPresets.map((preset) => {
                    const active = prodUnit.trim() === preset;
                    return (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setProdUnit(preset)}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] transition-colors ${UI_INTERACTION.focusButton} ${
                          active
                            ? 'border-primary bg-primary-soft text-primary-dark font-medium'
                            : 'border-hairline bg-surface-1 text-ink-muted hover:border-primary hover:text-primary'
                        }`}
                      >
                        {preset}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </fieldset>

          {/* Section: Pricing & Inventory */}
          <fieldset className="rounded-xl border border-hairline bg-canvas p-4 space-y-3.5">
            <legend className="px-1.5 font-google-display text-xs font-semibold text-ink">
              {isRawMaterial
                ? showItemKindSelector
                  ? pick('3. ต้นทุนและสต็อกวัตถุดิบ', '3. ຕົ້ນທຶນ ແລະ ສະຕັອກວັດຖຸດິບ', '3. Ingredient Cost & Stock')
                  : pick('ต้นทุนและสต็อกวัตถุดิบ', 'ຕົ້ນທຶນ ແລະ ສະຕັອກວັດຖຸດິບ', 'Ingredient Cost & Stock')
                : showItemKindSelector
                  ? pick('3. ราคาขาย ต้นทุน และสต็อกเริ่มต้น', '3. ລາຄາຂາຍ, ຕົ້ນທຶນ ແລະ ສະຕັອກເລີ່ມຕົ້ນ', '3. Pricing & Opening Stock')
                  : pick('ราคาขาย ต้นทุน และสต็อกเริ่มต้น', 'ລາຄາຂາຍ, ຕົ້ນທຶນ ແລະ ສະຕັອກເລີ່ມຕົ້ນ', 'Pricing & Opening Stock')}
            </legend>

            {isRawMaterial && (
              <div className="rounded-lg border border-primary/25 bg-primary-soft/55 px-3.5 py-2.5 text-[11px] text-primary-dark">
                {pick(
                  'วัตถุดิบหลังร้านจะถูกซ่อนจากหน้าขาย POS อัตโนมัติ ไม่ต้องตั้งราคาขายหน้าร้าน — ใช้สำหรับรับเข้าคลัง (PO) และตัดสต็อกตามสูตร BOM',
                  'ວັດຖຸດິບຫຼັງຮ້ານຈະຖືກຊ່ອນຈາກໜ້າຂາຍ POS ອັດຕະໂນມັດ ບໍ່ຕ້ອງຕັ້ງລາຄາຂາຍ — ໃຊ້ສຳລັບຮັບເຂົ້າສາງ (PO) ແລະ ຕັດສະຕັອກຕາມສູດ BOM',
                  'Ingredients are automatically hidden from POS checkout with no selling price — tracked for PO receiving and BOM recipe deduction.'
                )}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {!isRawMaterial && (
                <div>
                  <label htmlFor={`${uid}-prod-price`} className="block text-primary-hover font-medium mb-1">
                    {isConstructionKind
                      ? pick('ราคาขายปลีกต่อหน่วยฐาน', 'ລາຄາຂາຍຍ່ອຍຕໍ່ໜ່ວຍຖານ', 'Retail Price per Base Unit')
                      : pick('ราคาขายหน้าร้าน', 'ລາຄາຂາຍໜ້າຮ້ານ', 'Selling Price')}{' '}
                    ({currencyCode}) <span className="text-danger" aria-hidden="true">*</span>
                  </label>
                  <input
                    id={`${uid}-prod-price`}
                    name="price"
                    type="text"
                    inputMode="decimal"
                    required
                    value={prodPriceBaht}
                    onChange={(e) => setProdPriceBaht(e.target.value)}
                    className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 font-medium text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              )}

              <div>
                <label htmlFor={`${uid}-prod-cost`} className="block font-medium text-ink mb-1">
                  {isRawMaterial
                    ? pick(`ต้นทุนซื้อต่อหน่วย (${prodUnit || 'หน่วย'})`, `ຕົ້ນທຶນຊື້ຕໍ່ໜ່ວຍ (${prodUnit || 'ໜ່ວຍ'})`, `Unit Cost (${prodUnit || 'unit'})`)
                    : pick('ต้นทุนซื้อตั้งต้นต่อหน่วย', 'ຕົ້ນທຶນຊື້ຕໍ່ໜ່ວຍ', 'Default Unit Cost')}{' '}
                  ({currencyCode})
                </label>
                <input
                  id={`${uid}-prod-cost`}
                  name="cost"
                  type="text"
                  inputMode="decimal"
                  value={prodCostBaht}
                  onChange={(e) => setProdCostBaht(e.target.value)}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>

              {!editingVariantId && (
                <div>
                  <label htmlFor={`${uid}-prod-init`} className="block font-medium text-ink mb-1">
                    {pick('สต็อกยกมาเริ่มต้น', 'ສະຕັອກຍົກມາເລີ່ມຕົ້ນ', 'Opening Stock Qty')}
                  </label>
                  <input
                    id={`${uid}-prod-init`}
                    name="initialStock"
                    type="text"
                    inputMode="decimal"
                    value={prodInitStock}
                    onChange={(e) => setProdInitStock(e.target.value)}
                    className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                </div>
              )}

              <div>
                <label htmlFor={`${uid}-prod-low`} className="block font-medium text-ink mb-1">
                  {pick('จุดเตือนสต็อกต่ำ (Low Stock)', 'ຈຸດເຕືອນສະຕັອກຕ່ຳ (Low Stock)', 'Low Stock Alert Threshold')}
                </label>
                <input
                  id={`${uid}-prod-low`}
                  name="lowStock"
                  type="text"
                  inputMode="decimal"
                  value={prodLowStock}
                  onChange={(e) => setProdLowStock(e.target.value)}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>
            </div>

            {isConstructionKind && (
              <p className="text-[11px] text-ink-muted rounded-lg bg-surface-1 px-3 py-2 border border-hairline">
                {pick(
                  'หมายเหตุโหมดวัสดุก่อสร้าง: ราคาและสต็อกในหน้านี้คือ "หน่วยฐาน" (เช่น ถุง/เส้น) — หลังบันทึกสามารถตั้งหลายหน่วยนับ (แพ็ก/พาเลต), เรทราคาช่าง/ขายส่ง และพิกัดลานวัสดุได้ที่แผง "เครื่องมือวัสดุก่อสร้าง" ด้านบนตาราง',
                  'ໝາຍເຫດໂໝດວັດສະດຸກໍ່ສ້າງ: ລາຄາ ແລະ ສະຕັອກໃນໜ້ານີ້ແມ່ນ "ໜ່ວຍຖານ" — ຫຼັງບັນທຶກສາມາດຕັ້ງຫຼາຍໜ່ວຍນັບ (ແພັກ/ພາເລັດ), ລາຄາຊ່າງ ແລະ ຈຸດເກັບລານໄດ້ໃນແຜງເຄື່ອງມືວັດສະດຸກໍ່ສ້າງ',
                  'Construction tip: price & stock here represent the base unit (e.g. bag/bar). Configure Multi-UOM packs (pallet/box), contractor price tiers & yard bins in the Construction Tools panel after saving.'
                )}
              </p>
            )}
          </fieldset>

          {/* Section: SKU & Barcode */}
          <fieldset className="rounded-xl border border-hairline bg-canvas p-4 space-y-3">
            <legend className="px-1.5 font-google-display text-xs font-semibold text-ink">
              {pick('รหัส SKU และบาร์โค้ด', 'ລະຫັດ SKU ແລະ ບາໂຄດ', 'SKU & Barcode')}
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor={`${uid}-prod-sku`} className="block font-medium text-ink mb-1">
                  {pick('รหัส SKU', 'ລະຫັດ SKU', 'SKU Code')}{' '}
                  <span className="text-danger" aria-hidden="true">*</span>
                </label>
                <input
                  id={`${uid}-prod-sku`}
                  name="sku"
                  type="text"
                  required
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={prodSku}
                  onChange={(e) => setProdSku(e.target.value)}
                  className={`h-11 w-full rounded-[6px] border border-hairline bg-canvas px-3.5 text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor={`${uid}-prod-barcode`} className="block font-medium text-ink">
                    {isRawMaterial
                      ? pick('รหัสบาร์โค้ด (ไม่บังคับ)', 'ລະຫັດບາໂຄດ (ບໍ່ບັງຄັບ)', 'Barcode (Optional)')
                      : pick('รหัสบาร์โค้ด', 'ລະຫັດບາໂຄດ', 'Barcode')}
                  </label>
                  <span className="text-[10px] font-medium text-primary-dark">
                    {pick('พร้อมรับปืนสแกน', 'ພ້ອມຮັບປືນສະແກນ', 'Scanner Ready')}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <input
                    id={`${uid}-prod-barcode`}
                    name="barcode"
                    data-modal-barcode-input="true"
                    type="text"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={prodBarcode}
                    onChange={(e) => setProdBarcode(e.target.value)}
                    placeholder={pick(
                      'ยิงปืนสแกน หรือเว้นว่างได้...',
                      'ຍິງປືນສະແກນ ຫຼື ປະວ່າງໄດ້...',
                      'Scan barcode or leave blank...'
                    )}
                    className={`h-11 flex-1 min-w-0 rounded-[6px] border border-hairline bg-canvas px-3 text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                  <button
                    type="button"
                    title={pick('สแกนบาร์โค้ดด้วยกล้อง', 'ສະແກນບາໂຄດດ້ວຍກ້ອງ', 'Scan barcode with camera')}
                    aria-label={pick('สแกนบาร์โค้ดด้วยกล้อง', 'ສະແກນບາໂຄດດ້ວຍກ້ອງ', 'Scan barcode with camera')}
                    onClick={() => setCameraModal({ mode: 'BARCODE', target: 'MODAL_BARCODE' })}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] border border-primary bg-primary-soft text-primary-dark hover:bg-primary-soft/80 ${UI_INTERACTION.focusButton}`}
                  >
                    <Camera className="h-4 w-4" aria-hidden="true" />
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
                        bootstrap.catalogDetailed
                          .map((v) => v.barcode)
                          .filter((b): b is string => Boolean(b))
                      );
                      setProdBarcode(generateValidInternalEan13(existingSet));
                    }}
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-[6px] border border-hairline bg-surface-1 text-ink-muted hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    <RefreshCw className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>
          </fieldset>

          {/* Section: Profile-Specific Behavior & Stock Options */}
          <fieldset className="rounded-xl border border-hairline bg-canvas p-4 space-y-2.5">
            <legend className="px-1.5 font-google-display text-xs font-semibold text-ink">
              {pick('การจำหน่ายและการตัดสต็อก', 'ການຈຳໜ່າຍ ແລະ ການຕັດສະຕັອກ', 'Sales & Stock Behavior')}
            </legend>

            <div className="grid grid-cols-1 gap-2.5">
              {!isRawMaterial ? (
                <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodActive}
                    onChange={(e) => setProdActive(e.target.checked)}
                    className="mt-0.5 accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-ink">
                      {pick('เปิดจำหน่ายบนหน้าขาย POS', 'ເປີດຈຳໜ່າຍເທິງໜ້າຂາຍ POS', 'Active on POS Register')}
                    </span>
                    <span className="block text-[11px] text-ink-muted">
                      {pick(
                        'หากเอาออก รายการนี้จะถูกพักขายชั่วคราวโดยไม่ลบประวัติสต็อก',
                        'ຫາກເອົາອອກ ລາຍການນີ້ຈະຖືກພັກຂາຍຊົ່ວຄາວໂດຍບໍ່ລຶບປະຫວັດສະຕັອກ',
                        'Uncheck to pause selling temporarily without deleting stock history'
                      )}
                    </span>
                  </span>
                </label>
              ) : (
                <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodActive}
                    onChange={(e) => setProdActive(e.target.checked)}
                    className="mt-0.5 accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-ink">
                      {pick('เปิดใช้งานวัตถุดิบนี้ในคลังและสูตร BOM', 'ເປີດໃຊ້ງານວັດຖຸດິບນີ້ໃນສາງ ແລະ ສູດ BOM', 'Active in Inventory & BOM Recipes')}
                    </span>
                    <span className="block text-[11px] text-ink-muted">
                      {pick(
                        'รายการนี้จะไม่แสดงบนหน้าขาย POS แต่พร้อมให้เลือกผูกสูตรและรับเข้า PO',
                        'ລາຍການນີ້ຈະບໍ່ສະແດງເທິງໜ້າຂາຍ POS ແຕ່ພ້ອມໃຫ້ເລືອກຜູກສູດ ແລະ ຮັບເຂົ້າ PO',
                        'Stays hidden from POS checkout while remaining available for recipes and PO receiving'
                      )}
                    </span>
                  </span>
                </label>
              )}

              {showBomCompositeToggle && (
                <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodIsComposite}
                    onChange={(e) => {
                      setProdIsComposite(e.target.checked);
                      if (!e.target.checked) setProdUseProduction(false);
                    }}
                    className="mt-0.5 accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-ink">{profileCopy.compositeCheckboxLabel}</span>
                    {profileCopy.compositeCheckboxHelp && (
                      <span className="block text-[11px] text-ink-muted">
                        {profileCopy.compositeCheckboxHelp}
                      </span>
                    )}
                  </span>
                </label>
              )}

              {showPreBuiltToggle && (
                <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodUseProduction}
                    onChange={(e) => {
                      setProdUseProduction(e.target.checked);
                      if (e.target.checked) setProdIsComposite(true);
                      else if (isRawMaterial) setProdIsComposite(false);
                    }}
                    className="mt-0.5 accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-ink">{profileCopy.preBuiltCheckboxLabel}</span>
                    {profileCopy.preBuiltCheckboxHelp && (
                      <span className="block text-[11px] text-ink-muted">
                        {profileCopy.preBuiltCheckboxHelp}
                      </span>
                    )}
                  </span>
                </label>
              )}

              {showWeightedScaleToggle && (
                <label className="flex items-start gap-2.5 rounded-lg border border-hairline bg-surface-1 p-3 text-ink cursor-pointer transition-colors hover:border-primary focus-within:ring-2 focus-within:ring-primary/25">
                  <input
                    type="checkbox"
                    checked={prodIsScale}
                    onChange={(e) => setProdIsScale(e.target.checked)}
                    className="mt-0.5 accent-primary focus-visible:ring-2 focus-visible:ring-primary"
                  />
                  <span className="space-y-0.5">
                    <span className="block font-medium text-ink">{profileCopy.weightedScaleCheckboxLabel}</span>
                    {profileCopy.weightedScaleCheckboxHelp && (
                      <span className="block text-[11px] text-ink-muted">
                        {profileCopy.weightedScaleCheckboxHelp}
                      </span>
                    )}
                  </span>
                </label>
              )}
            </div>
          </fieldset>

          {/* Optional Progressive Disclosure: Menu Modifiers & Guest QR (ONLY on Hospitality/Hybrid Menu items) */}
          {(showModifiersSection || showGuestQrSection) && (
            <details
              open={hasCustomMenuExtras}
              className="group rounded-xl border border-hairline bg-surface-1"
            >
              <summary className="flex items-center justify-between gap-2 px-4 py-3 cursor-pointer select-none font-google-display text-xs font-semibold text-ink list-none">
                <span>
                  {pick(
                    'ตั้งค่าเสริมสำหรับเมนู (ตัวเลือกเสริม / คำอธิบายเมนู QR ลูกค้า)',
                    'ຕັ້ງຄ່າເສີມສຳລັບເມນູ (ຕົວເລືອກເສີມ / ຄຳອະທິບາຍເມນູ QR ລູກຄ້າ)',
                    'Optional Menu Settings (Modifiers & Guest QR Showcase)'
                  )}
                </span>
                <ChevronDown
                  className="h-4 w-4 text-ink-muted transition-transform group-open:rotate-180"
                  aria-hidden="true"
                />
              </summary>

              <div className="px-4 pb-4 pt-1 space-y-4 border-t border-hairline/70">
                {showModifiersSection && (
                  <div className="space-y-2.5 pt-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink">
                        {pick(
                          'กลุ่มตัวเลือกเสริมประจำเมนูนี้ (เช่น ความหวาน / ท็อปปิ้ง)',
                          'ກຸ່ມຕົວເລືອກເສີມປະຈຳເມນູນີ້ (ເຊັ່ນ ຄວາມຫວານ / ທັອບປິ້ງ)',
                          'Item-Specific Modifier Groups (e.g. Sweetness / Toppings)'
                        )}
                      </span>
                      <div className="inline-flex rounded-full border border-hairline bg-canvas p-0.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setProdModBindingMode('AUTO')}
                          className={`rounded-full px-3 py-1 font-medium transition-colors ${UI_INTERACTION.focusButton} ${
                            prodModBindingMode === 'AUTO'
                              ? 'bg-primary text-white'
                              : 'text-ink-muted hover:text-ink'
                          }`}
                        >
                          {pick('อัตโนมัติตามหมวดเมนู', 'ອັດຕະໂນມັດຕາມໝວດເມນູ', 'Auto by Menu Category')}
                        </button>
                        <button
                          type="button"
                          onClick={() => setProdModBindingMode('CUSTOM')}
                          className={`rounded-full px-3 py-1 font-medium transition-colors ${UI_INTERACTION.focusButton} ${
                            prodModBindingMode === 'CUSTOM'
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
                          'แสดงกลุ่มตัวเลือกเสริมของร้านอัตโนมัติสำหรับเมนูที่ผูกสูตร BOM หรืออยู่ในหมวดครัว/บาร์',
                          'ສະແດງກຸ່ມຕົວເລືອກເສີມຂອງຮ້ານອັດຕະໂນມັດສຳລັບເມນູທີ່ຜູກສູດ BOM ຫຼື ຢູ່ໝວດຄົວ/ບາ',
                          'Automatically shows store modifier groups on BOM composite items and Kitchen/Bar dishes.'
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
                                className={`flex items-center justify-between gap-2 rounded-lg border p-2.5 text-xs cursor-pointer transition-colors ${
                                  checked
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

                {showGuestQrSection && (
                  <div className="space-y-3 pt-2 border-t border-hairline/60">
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
                        name="menuDescription"
                        rows={2}
                        maxLength={160}
                        value={prodMenuDesc}
                        onChange={(e) => setProdMenuDesc(e.target.value)}
                        placeholder={pick(
                          'เช่น กาแฟอาราบิก้าคั่วกลาง หอมกลิ่นคาราเมล เสิร์ฟพร้อมฟองนมเนียนนุ่ม...',
                          'ເຊັ່ນ ກາເຟອາຣາບິກ້າຄົ້ວກາງ ຫອມກິ່ນຄາຣາເມລ ເສີບພ້ອມຟອງນົມ...',
                          'e.g. Medium-roast Arabica with caramel notes topped with velvety microfoam...'
                        )}
                        className={`w-full rounded-[6px] border border-hairline bg-canvas p-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                      />
                      <div className="mt-1 flex justify-between text-[10px] text-ink-muted">
                        <span>
                          {pick(
                            'แสดงบนหน้าสแกนสั่งอาหาร QR ของลูกค้า',
                            'ສະແດງເທິງໜ້າສະແກນສັ່ງອາຫານ QR ຂອງລູກຄ້າ',
                            'Shown on the customer QR ordering menu'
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
                          const lbl = MENU_BADGE_LABELS[badgeId] ?? {
                            th: badgeId,
                            lo: badgeId,
                            en: badgeId,
                          };
                          return (
                            <label
                              key={badgeId}
                              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs cursor-pointer transition-colors ${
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
                                    setProdMenuBadges((prev) =>
                                      prev.filter((id) => id !== badgeId)
                                    );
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
            </details>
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
                  className={`inline-flex h-[44px] items-center gap-1.5 rounded-full border border-primary bg-primary-soft px-4 font-google-display text-xs font-medium text-primary-dark hover:bg-primary hover:text-white ${UI_INTERACTION.focusButton}`}
                >
                  <Printer className="h-3.5 w-3.5" aria-hidden="true" />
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
                  className={`inline-flex h-[44px] items-center gap-1.5 rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{deleteButtonLabel}</span>
                </button>
              </>
            )}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={() => setProductModalOpen(false)}
              className={`h-[44px] rounded-full border border-hairline bg-canvas px-6 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
            >
              {t('common.cancel')}
            </button>
            <button
              type="submit"
              disabled={busy || !prodName.trim() || !prodSku.trim()}
              className={`h-[44px] rounded-full bg-primary px-7 font-google-display text-xs font-medium tracking-[0.3px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {saveButtonLabel}
            </button>
          </div>
        </div>
      </form>
    </ModalDialog>
  );
};
