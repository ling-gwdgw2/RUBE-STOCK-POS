import type { LocaleCode } from '../../../../shared-contracts/src/currency.ts';
import { pickLocaleText } from '../i18n/translations.ts';
import type {
  BusinessProfile,
  CatalogVariantDetailDto,
  CategoryDto,
  CheckoutOrderRequest,
} from '../types.ts';

export type ShopCategoryDepartment = 'RETAIL' | 'HOSPITALITY' | 'RAW_MATERIAL';

export type WarehouseEditorItemKind = 'RETAIL' | 'MENU' | 'RAW_MATERIAL' | 'CONSTRUCTION';

export const SEEDED_RETAIL_DEMO_VARIANT_IDS: ReadonlySet<string> = new Set([
  'VAR-LA-WATER',
  'VAR-LA-BEER',
  'VAR-LA-PORK',
]);

export function isSeededRetailDemoVariantId(variantId: string | null | undefined): boolean {
  if (typeof variantId !== 'string') return false;
  return variantId.startsWith('VAR-RET-') || SEEDED_RETAIL_DEMO_VARIANT_IDS.has(variantId);
}

export function isSeededConstructionCategoryId(categoryId: string | null | undefined): boolean {
  return typeof categoryId === 'string' && categoryId.startsWith('CAT-CONST-');
}

export function isYardStation(station: string | null | undefined): boolean {
  if (typeof station !== 'string') return false;
  const upper = station.trim().toUpperCase();
  return upper === 'YARD' || upper.startsWith('YARD_');
}

export function isKdsTicketInProfileDomain(
  ticket: { station?: string | null | undefined },
  profile: BusinessProfile
): boolean {
  if (profile === 'RETAIL') return false;
  const yard = isYardStation(ticket.station);
  return profile === 'CONSTRUCTION' ? yard : !yard;
}

/**
 * Classifies any category (seeded or user-created) into a clear operational department
 * based on its ID and `kitchenStation` so RETAIL, HOSPITALITY, and CONSTRUCTION never intermingle.
 */
export function getCategoryDepartment(
  category: Pick<CategoryDto, 'id' | 'kitchenStation'>
): ShopCategoryDepartment {
  const station = (category.kitchenStation || 'NONE').toUpperCase();
  if (category.id === 'CAT-RAW' || station === 'PREP') {
    return 'RAW_MATERIAL';
  }
  if (category.id === 'CAT-CAFE' || station === 'BAR' || station === 'MAIN') {
    return 'HOSPITALITY';
  }
  return 'RETAIL';
}

export function getDepartmentLabel(
  dept: ShopCategoryDepartment,
  locale: LocaleCode = 'th',
  profile?: BusinessProfile
): string {
  if (profile === 'CONSTRUCTION') {
    if (dept === 'RAW_MATERIAL') {
      return pickLocaleText(
        locale,
        'ชิ้นส่วน / แม่สีหลังร้าน',
        'ຊິ້ນສ່ວນ / ແມ່ສີຫຼັງຮ້ານ',
        'Backroom Parts / Tint Base'
      );
    }
    return pickLocaleText(
      locale,
      'วัสดุก่อสร้าง / สินค้าหน้าร้าน',
      'ວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າໜ້າຮ້ານ',
      'Construction & Hardware'
    );
  }
  if (profile === 'RETAIL' && dept === 'RETAIL') {
    return pickLocaleText(
      locale,
      'สินค้าปลีกหน้าร้าน',
      'ສິນຄ້າຂາຍຍ່ອຍໜ້າຮ້ານ',
      'Retail Products'
    );
  }
  switch (dept) {
    case 'RETAIL':
      return pickLocaleText(
        locale,
        'สินค้าปลีก / ซูเปอร์มาร์เก็ต',
        'ສິນຄ້າຂາຍຍ່ອຍ / ຊຸບເປີມາເກັດ',
        'Retail / Supermarket'
      );
    case 'HOSPITALITY':
      return pickLocaleText(
        locale,
        'เมนูอาหาร / เครื่องดื่ม',
        'ເມນູອາຫານ / ເຄື່ອງດື່ມ',
        'Food & Drink Menu'
      );
    case 'RAW_MATERIAL':
      return pickLocaleText(
        locale,
        'วัตถุดิบครัว / ของเตรียม',
        'ວັດຖຸດິບຄົວ / ຂອງກຽມ',
        'Kitchen Ingredients / Prep'
      );
  }
}

export function getDepartmentThaiLabel(
  dept: ShopCategoryDepartment,
  locale: LocaleCode = 'th',
  profile?: BusinessProfile
): string {
  return getDepartmentLabel(dept, locale, profile);
}

export function getDepartmentStationPreset(dept: ShopCategoryDepartment): string {
  switch (dept) {
    case 'RETAIL':
      return 'NONE';
    case 'HOSPITALITY':
      return 'BAR';
    case 'RAW_MATERIAL':
      return 'PREP';
  }
}

/**
 * Filters categories strictly by active `BusinessProfile` and screen context:
 * - `POS`: Never displays `RAW_MATERIAL`; each profile sees only its own storefront categories.
 * - `WAREHOUSE`:
 *   - `RETAIL`: only retail categories (no cafe, no raw kitchen ingredients, no seeded construction categories).
 *   - `CONSTRUCTION`: construction & general hardware categories (sorted with `CAT-CONST-*` first; no cafe or kitchen raw-material categories).
 *   - `HOSPITALITY`: `HOSPITALITY` + `RAW_MATERIAL` (no retail/construction).
 *   - `HYBRID`: `RETAIL` + `HOSPITALITY` + `RAW_MATERIAL` (no seeded construction categories).
 */
export function getCategoriesForProfile(
  categories: readonly CategoryDto[],
  profile: BusinessProfile,
  context: 'POS' | 'WAREHOUSE'
): CategoryDto[] {
  const filtered = categories.filter((cat) => {
    const dept = getCategoryDepartment(cat);
    if (context === 'POS' && dept === 'RAW_MATERIAL') {
      return false;
    }
    if (profile === 'CONSTRUCTION') {
      return dept === 'RETAIL';
    }
    if (profile === 'RETAIL') {
      return dept === 'RETAIL' && !isSeededConstructionCategoryId(cat.id);
    }
    if (profile === 'HOSPITALITY') {
      return dept === 'HOSPITALITY' || (context === 'WAREHOUSE' && dept === 'RAW_MATERIAL');
    }
    return !isSeededConstructionCategoryId(cat.id);
  });

  if (profile === 'CONSTRUCTION') {
    const hasConstSeed = filtered.some((c) => isSeededConstructionCategoryId(c.id));
    if (hasConstSeed) {
      return filtered
        .filter((c) => c.id !== 'CAT-RETAIL')
        .sort((a, b) => {
          const rank = (c: CategoryDto) => (isSeededConstructionCategoryId(c.id) ? 0 : 1);
          return rank(a) - rank(b);
        });
    }
  }
  return filtered;
}

/**
 * Picks the correct default category when adding a new product under the active shop profile
 * (with optional explicit department override for Hospitality/Hybrid item-kind toggles).
 */
export function getDefaultCategoryForProfile(
  categories: readonly CategoryDto[],
  profile: BusinessProfile,
  preferredDeptOverride?: ShopCategoryDepartment
): CategoryDto | undefined {
  const scoped = getCategoriesForProfile(categories, profile, 'WAREHOUSE');
  if (preferredDeptOverride) {
    const matched = scoped.find((c) => getCategoryDepartment(c) === preferredDeptOverride);
    if (matched) return matched;
  }
  if (profile === 'CONSTRUCTION') {
    return (
      scoped.find((c) => isSeededConstructionCategoryId(c.id)) ??
      scoped.find((c) => c.id !== 'CAT-RETAIL') ??
      scoped[0] ??
      categories[0]
    );
  }
  const preferredDept: ShopCategoryDepartment =
    profile === 'HOSPITALITY' ? 'HOSPITALITY' : 'RETAIL';
  return (
    scoped.find((c) => getCategoryDepartment(c) === preferredDept) ??
    scoped[0] ??
    categories[0]
  );
}

/**
 * Determines whether a catalog variant belongs to the active shop profile.
 */
export function isVariantInProfileDomain(
  variant: Pick<CatalogVariantDetailDto, 'categoryId' | 'kitchenStation'> & { id?: string | undefined },
  profile: BusinessProfile,
  context: 'POS' | 'WAREHOUSE'
): boolean {
  const dept = getCategoryDepartment({
    id: variant.categoryId ?? '',
    kitchenStation: variant.kitchenStation,
  });
  if (context === 'POS' && dept === 'RAW_MATERIAL') {
    return false;
  }
  if (profile === 'CONSTRUCTION') {
    if (isSeededRetailDemoVariantId(variant.id)) {
      return false;
    }
    return dept === 'RETAIL';
  }
  if (profile === 'RETAIL') {
    return dept === 'RETAIL' && !isSeededConstructionCategoryId(variant.categoryId);
  }
  if (profile === 'HOSPITALITY') {
    return dept === 'HOSPITALITY' || (context === 'WAREHOUSE' && dept === 'RAW_MATERIAL');
  }
  return !isSeededConstructionCategoryId(variant.categoryId);
}

export interface OrderTypeOption {
  value: CheckoutOrderRequest['orderType'];
  label: string;
}

/**
 * Returns only the order types that belong to the active business profile:
 * - RETAIL: Retail Counter + Delivery (NO Dine-In / Takeaway)
 * - HOSPITALITY: Dine-In + Takeaway + Delivery (NO Retail)
 * - HYBRID: All 4 order types
 */
export function getAllowedOrderTypesForProfile(
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): OrderTypeOption[] {
  const retailOpt: OrderTypeOption = {
    value: 'RETAIL',
    label: pickLocaleText(locale, 'ขายปลีกหน้าร้าน (Retail)', 'ຂາຍຍ່ອຍໜ້າຮ້ານ (Retail)', 'Retail Counter'),
  };
  const dineInOpt: OrderTypeOption = {
    value: 'DINE_IN',
    label: pickLocaleText(locale, 'ทานที่ร้าน (Dine-In)', 'ທານທີ່ຮ້ານ (Dine-In)', 'Dine-In'),
  };
  const takeawayOpt: OrderTypeOption = {
    value: 'TAKEAWAY',
    label: pickLocaleText(locale, 'สั่งกลับบ้าน (Takeaway)', 'ສັ່ງກັບບ້ານ (Takeaway)', 'Takeaway'),
  };
  const deliveryOpt: OrderTypeOption = {
    value: 'DELIVERY',
    label: pickLocaleText(locale, 'เดลิเวอรี (Delivery)', 'ສົ່ງເຖິງທີ່ (Delivery)', 'Delivery'),
  };

  if (profile === 'CONSTRUCTION') {
    return [
      {
        value: 'RETAIL',
        label: pickLocaleText(
          locale,
          'รับของหน้าร้าน / ลานวัสดุ (Counter / Yard Pickup)',
          'ຮັບເຄື່ອງໜ້າຮ້ານ / ລານວັດສະດຸ (Yard Pickup)',
          'Counter / Yard Pickup'
        ),
      },
      {
        value: 'DELIVERY',
        label: pickLocaleText(
          locale,
          'จัดส่งหน้างานก่อสร้าง (Site Delivery)',
          'ຈັດສົ່ງໜ້າວຽກກໍ່ສ້າງ (Site Delivery)',
          'Construction Site Delivery'
        ),
      },
    ];
  }
  if (profile === 'RETAIL') {
    return [retailOpt, deliveryOpt];
  }
  if (profile === 'HOSPITALITY') {
    return [dineInOpt, takeawayOpt, deliveryOpt];
  }
  return [takeawayOpt, dineInOpt, retailOpt, deliveryOpt];
}

export function formatOrderTypeLabel(
  orderType: string,
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): string {
  const normalized = (orderType || '').toUpperCase();
  if (profile === 'CONSTRUCTION') {
    if (normalized === 'DELIVERY') {
      return pickLocaleText(locale, 'จัดส่งหน้างาน', 'ຈັດສົ່ງໜ້າວຽກ', 'Site Delivery');
    }
    return pickLocaleText(locale, 'รับหน้าร้าน/ลานวัสดุ', 'ຮັບໜ້າຮ້ານ/ລານວັດສະດຸ', 'Counter / Yard');
  }
  if (normalized === 'DINE_IN') {
    return pickLocaleText(locale, 'ทานที่ร้าน', 'ທານທີ່ຮ້ານ', 'Dine-In');
  }
  if (normalized === 'TAKEAWAY') {
    return pickLocaleText(locale, 'กลับบ้าน', 'ກັບບ້ານ', 'Takeaway');
  }
  if (normalized === 'DELIVERY') {
    return pickLocaleText(locale, 'เดลิเวอรี', 'ສົ່ງເຖິງທີ່', 'Delivery');
  }
  return pickLocaleText(locale, 'ขายปลีกหน้าร้าน', 'ຂາຍຍ່ອຍໜ້າຮ້ານ', 'Retail');
}

export function getReceiptReferenceLabel(
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): string {
  if (profile === 'CONSTRUCTION') {
    return pickLocaleText(locale, 'ทะเบียนรถ/หน้างาน', 'ທະບຽນລົດ/ໜ້າວຽກ', 'Plate/Site');
  }
  if (profile === 'RETAIL') {
    return pickLocaleText(locale, 'รหัสสมาชิก/หมายเหตุ', 'ລະຫັດສະມາຊິກ/ໝາຍເຫດ', 'Member/Note');
  }
  return pickLocaleText(locale, 'ป้ายคิว/โต๊ะ', 'ເລກຄິວ/ໂຕະ', 'Queue/Table');
}

export function getOrderReferenceFieldMeta(
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): {
  ariaLabel: string;
  placeholder: string;
} {
  if (profile === 'CONSTRUCTION') {
    return {
      ariaLabel: pickLocaleText(
        locale,
        'เลขทะเบียนรถ โครงการ หรือหมายเหตุหน้างาน',
        'ປ້າຍທະບຽນລົດ, ໂຄງການ ຫຼື ໝາຍເຫດໜ້າວຽກ',
        'Vehicle plate, project or site note'
      ),
      placeholder: pickLocaleText(
        locale,
        'ทะเบียนรถ / ชื่อช่าง / หน้างาน (ถ้ามี)',
        'ທະບຽນລົດ / ຊື່ຊ່າງ / ໜ້າວຽກ (ຖ້າມີ)',
        'Plate / Contractor / Site note (optional)'
      ),
    };
  }
  if (profile === 'RETAIL') {
    return {
      ariaLabel: pickLocaleText(
        locale,
        'รหัสสมาชิกหรือหมายเหตุบิลขายปลีก',
        'ລະຫັດສະມາຊິກ ຫຼື ໝາຍເຫດບິນຂາຍຍ່ອຍ',
        'Member ID or retail order note'
      ),
      placeholder: pickLocaleText(
        locale,
        'รหัสสมาชิก / หมายเหตุบิล (ถ้ามี)',
        'ລະຫັດສະມາຊິກ / ໝາຍເຫດບິນ (ຖ້າມີ)',
        'Member ID / Order note (optional)'
      ),
    };
  }
  return {
    ariaLabel: pickLocaleText(
      locale,
      'หมายเลขโต๊ะหรือป้ายคิว',
      'ເລກໂຕະ ຫຼື ເລກຄິວ',
      'Table or queue reference'
    ),
    placeholder: pickLocaleText(
      locale,
      'ป้ายคิว / โต๊ะ (เช่น โต๊ะ 4, A-04)',
      'ເລກຄິວ / ໂຕະ (ເຊັ່ນ ໂຕະ 4, A-04)',
      'Queue / Table (e.g. T04, A-04)'
    ),
  };
}

export function getProfileMeta(
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): {
  shortBadge: string;
  titleThai: string;
  newItemButtonLabel: string;
  catalogTitleThai: string;
  defaultUnit: string;
} {
  if (profile === 'CONSTRUCTION') {
    return {
      shortBadge: pickLocaleText(
        locale,
        'วัสดุก่อสร้าง · CONSTRUCTION',
        'ວັດສະດຸກໍ່ສ້າງ · CONSTRUCTION',
        'CONSTRUCTION'
      ),
      titleThai: pickLocaleText(
        locale,
        'โหมดร้านวัสดุก่อสร้าง / ฮาร์ดแวร์และลานวัสดุ',
        'ໂໝດຮ້ານວັດສະດຸກໍ່ສ້າງ / ຮາດແວ ແລະ ລານວັດສະດຸ',
        'Construction Materials & Hardware Store Mode'
      ),
      newItemButtonLabel: pickLocaleText(
        locale,
        'เพิ่มวัสดุก่อสร้าง / สินค้าใหม่',
        'ເພີ່ມວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າໃໝ່',
        'Add Construction Material'
      ),
      catalogTitleThai: pickLocaleText(
        locale,
        'ทะเบียนวัสดุก่อสร้าง หลายหน่วยนับ (Multi-UOM) พิกัดลาน และต้นทุนเฉลี่ย (MAC)',
        'ທະບຽນວັດສະດຸກໍ່ສ້າງ, ຫຼາຍໜ່ວຍນັບ (Multi-UOM), ຈຸດເກັບລານ ແລະ ຕົ້ນທຶນສະເລ່ຍ (MAC)',
        'Construction Materials, Multi-UOM, Yard Bins & MAC Costing'
      ),
      defaultUnit: pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
    };
  }
  if (profile === 'RETAIL') {
    return {
      shortBadge: pickLocaleText(locale, 'ค้าปลีก · RETAIL', 'ຂາຍຍ່ອຍ · RETAIL', 'RETAIL'),
      titleThai: pickLocaleText(
        locale,
        'โหมดร้านค้าปลีก / ซูเปอร์มาร์เก็ต',
        'ໂໝດຮ້ານຂາຍຍ່ອຍ / ຊຸບເປີມາເກັດ',
        'Retail / Supermarket Mode'
      ),
      newItemButtonLabel: pickLocaleText(
        locale,
        'เพิ่มสินค้าปลีกใหม่',
        'ເພີ່ມສິນຄ້າຂາຍຍ່ອຍໃໝ່',
        'Add Retail Product'
      ),
      catalogTitleThai: pickLocaleText(
        locale,
        'ทะเบียนสินค้าปลีก สต็อก และต้นทุนเฉลี่ย (MAC)',
        'ທະບຽນສິນຄ້າຂາຍຍ່ອຍ, ສະຕັອກ ແລະ ຕົ້ນທຶນສະເລ່ຍ (MAC)',
        'Retail Catalog, Stock Levels & Moving Average Cost (MAC)'
      ),
      defaultUnit: pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
    };
  }
  if (profile === 'HOSPITALITY') {
    return {
      shortBadge: pickLocaleText(locale, 'คาเฟ่/อาหาร · HOSPITALITY', 'ຄາເຟ່/ອາຫານ · HOSPITALITY', 'HOSPITALITY'),
      titleThai: pickLocaleText(
        locale,
        'โหมดคาเฟ่ / ร้านอาหาร',
        'ໂໝດຄາເຟ່ / ຮ້ານອາຫານ',
        'Cafe & Restaurant Mode'
      ),
      newItemButtonLabel: pickLocaleText(
        locale,
        'เพิ่มเมนู / วัตถุดิบใหม่',
        'ເພີ່ມເມນູ / ວັດຖຸດິບໃໝ່',
        'Add Menu / Ingredient'
      ),
      catalogTitleThai: pickLocaleText(
        locale,
        'ทะเบียนเมนูอาหาร เครื่องดื่ม และวัตถุดิบหลังร้าน',
        'ທະບຽນເມນູອາຫານ, ເຄື່ອງດື່ມ ແລະ ວັດຖຸດິບຫຼັງຮ້ານ',
        'Food/Beverage Menu & Kitchen Ingredient Catalog'
      ),
      defaultUnit: pickLocaleText(locale, 'แก้ว', 'ຈອກ', 'cup'),
    };
  }
  return {
    shortBadge: pickLocaleText(locale, 'ผสมครบวงจร · HYBRID', 'ຄົບວົງຈອນ · HYBRID', 'HYBRID'),
    titleThai: pickLocaleText(
      locale,
      'โหมดร้านค้าผสมครบวงจร (ค้าปลีก + คาเฟ่)',
      'ໂໝດຮ້ານຄົບວົງຈອນ (ຂາຍຍ່ອຍ + ຄາເຟ່)',
      'Hybrid Mode (Retail + Hospitality)'
    ),
    newItemButtonLabel: pickLocaleText(
      locale,
      'เพิ่มสินค้า / เมนูใหม่',
      'ເພີ່ມສິນຄ້າ / ເມນູໃໝ່',
      'Add Product / Menu Item'
    ),
    catalogTitleThai: pickLocaleText(
      locale,
      'ทะเบียนสินค้าปลีก เมนูคาเฟ่ และวัตถุดิบ (แยกตามแผนก)',
      'ທະບຽນສິນຄ້າຂາຍຍ່ອຍ, ເມນູຄາເຟ່ ແລະ ວັດຖຸດິບ (ແຍກຕາມພະແນກ)',
      'Unified Retail, Menu & Ingredient Catalog (Department-Scoped)'
    ),
    defaultUnit: pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
  };
}

export interface WarehouseProfileCopy {
  readonly itemNoun: string;
  readonly workspaceSubtitle: string;
  readonly catalogSubtitle: string;
  readonly catalogEmptyHint: string;
  readonly catalogSearchNoMatch: string;
  readonly categoryFormCreateTitle: string;
  readonly categoryFormEditTitle: string;
  readonly categoryFormSubtitle: string;
  readonly categoryNameLabel: string;
  readonly categoryNamePlaceholder: string;
  readonly poDefaultFreightDesc: string;
  readonly poDefaultHandlingDesc: string;
  readonly poEmptyCatalogHint: string;
  readonly stocktakeEmptyHint: string;
  readonly ledgerItemColumn: string;
  readonly ledgerFilterAria: string;
  readonly directStockLabel: string;
  readonly weightedScaleBadge: string;
  readonly weightedScaleCheckboxLabel: string;
  readonly weightedScaleCheckboxHelp: string;
  readonly compositeCheckboxLabel: string;
  readonly compositeCheckboxHelp: string;
  readonly preBuiltCheckboxLabel: string;
  readonly preBuiltCheckboxHelp: string;
  readonly defaultBranchName: string;
  readonly defaultUnitByKind: Record<WarehouseEditorItemKind, string>;
  readonly unitPresetsByKind: Record<WarehouseEditorItemKind, readonly string[]>;
}

/**
 * Returns strictly profile-scoped Warehouse copy so Retail, Hospitality, Hybrid,
 * and Construction modes never display misleading labels or examples from other store types.
 */
export function getWarehouseProfileCopy(
  profile: BusinessProfile,
  locale: LocaleCode = 'th'
): WarehouseProfileCopy {
  const retailUnits = [
    pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
    pickLocaleText(locale, 'ขวด', 'ຂວດ', 'btl'),
    pickLocaleText(locale, 'กล่อง', 'ກ່ອງ', 'box'),
    pickLocaleText(locale, 'แพ็ก', 'ແພັກ', 'pack'),
    pickLocaleText(locale, 'ซอง', 'ຊອງ', 'sachet'),
    pickLocaleText(locale, 'กก.', 'ກກ.', 'kg'),
  ];
  const menuUnits = [
    pickLocaleText(locale, 'แก้ว', 'ຈອກ', 'cup'),
    pickLocaleText(locale, 'จาน', 'ຈານ', 'plate'),
    pickLocaleText(locale, 'ชาม', 'ຖ້ວຍ', 'bowl'),
    pickLocaleText(locale, 'ชุด', 'ຊຸດ', 'set'),
    pickLocaleText(locale, 'ขวด', 'ຂວດ', 'btl'),
    pickLocaleText(locale, 'ชิ้น', 'ຊິ້ນ', 'pcs'),
  ];
  const rawUnits = [
    pickLocaleText(locale, 'กรัม', 'ກຣາມ', 'g'),
    pickLocaleText(locale, 'มล.', 'ມລ.', 'ml'),
    pickLocaleText(locale, 'กก.', 'ກກ.', 'kg'),
    pickLocaleText(locale, 'ลิตร', 'ລິດ', 'L'),
    pickLocaleText(locale, 'ถุง', 'ຖົງ', 'bag'),
    pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
  ];
  const constructionUnits = [
    pickLocaleText(locale, 'ถุง', 'ຖົງ', 'bag'),
    pickLocaleText(locale, 'เส้น', 'ເສັ້ນ', 'bar'),
    pickLocaleText(locale, 'แผ่น', 'ແຜ່ນ', 'sheet'),
    pickLocaleText(locale, 'ชิ้น', 'ອັນ', 'pcs'),
    pickLocaleText(locale, 'กล่อง', 'ກ່ອງ', 'box'),
    pickLocaleText(locale, 'กก.', 'ກກ.', 'kg'),
    pickLocaleText(locale, 'ม.', 'ມ.', 'm'),
  ];

  const defaultUnitByKind: Record<WarehouseEditorItemKind, string> = {
    RETAIL: retailUnits[0]!,
    MENU: menuUnits[0]!,
    RAW_MATERIAL: rawUnits[0]!,
    CONSTRUCTION: constructionUnits[0]!,
  };
  const unitPresetsByKind: Record<WarehouseEditorItemKind, readonly string[]> = {
    RETAIL: retailUnits,
    MENU: menuUnits,
    RAW_MATERIAL: rawUnits,
    CONSTRUCTION: constructionUnits,
  };

  if (profile === 'CONSTRUCTION') {
    return {
      itemNoun: pickLocaleText(locale, 'วัสดุก่อสร้าง / สินค้า', 'ວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າ', 'material / product'),
      workspaceSubtitle: pickLocaleText(
        locale,
        'จัดการทะเบียนวัสดุก่อสร้าง หน่วยนับย่อย-แพ็ก พิกัดลาน ใบรับของ PO และต้นทุนเฉลี่ย (MAC)',
        'ຈັດການທະບຽນວັດສະດຸກໍ່ສ້າງ, ໜ່ວຍນັບຍ່ອຍ-ແພັກ, ຈຸດເກັບລານ, ໃບຮັບເຄື່ອງ PO ແລະ ຕົ້ນທຶນສະເລ່ຍ (MAC)',
        'Manage construction materials, multi-UOM packs, yard bins, PO receiving & Moving Average Cost (MAC)'
      ),
      catalogSubtitle: pickLocaleText(
        locale,
        'ยิงปืนบาร์โค้ดที่สินค้าเพื่อแก้ไข หรือเพิ่มวัสดุก่อสร้างใหม่พร้อมรูปภาพและสต็อกเริ่มต้น',
        'ຍິງປືນບາໂຄດທີ່ສິນຄ້າເພື່ອແກ້ໄຂ ຫຼື ເພີ່ມວັດສະດຸກໍ່ສ້າງໃໝ່ພ້ອມຮູບພາບ ແລະ ສະຕັອກເລີ່ມຕົ້ນ',
        'Scan any material barcode to edit, or add new construction materials with photos and opening stock'
      ),
      catalogEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีวัสดุก่อสร้างในคลัง — กดปุ่ม "+ เพิ่มวัสดุก่อสร้าง / สินค้าใหม่" มุมขวาบนเพื่อเริ่มต้น',
        'ຍັງບໍ່ມີວັດສະດຸກໍ່ສ້າງໃນສາງ — ກົດປຸ່ມ "+ ເພີ່ມວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າໃໝ່" ມຸມຂວາເທິງເພື່ອເລີ່ມຕົ້ນ',
        'No construction materials yet — click "+ Add Construction Material" at top right to get started'
      ),
      catalogSearchNoMatch: pickLocaleText(
        locale,
        'ไม่พบวัสดุก่อสร้างหรือรหัสสินค้าที่ตรงกับคำค้นหา',
        'ບໍ່ພົບວັດສະດຸກໍ່ສ້າງ ຫຼື ລະຫັດສິນຄ້າທີ່ກົງກັບຄຳຄົ້ນຫາ',
        'No matching construction materials or SKUs found'
      ),
      categoryFormCreateTitle: pickLocaleText(locale, 'เพิ่มหมวดหมู่วัสดุก่อสร้างใหม่', 'ເພີ່ມໝວດໝູ່ວັດສະດຸກໍ່ສ້າງໃໝ່', 'Create Construction Category'),
      categoryFormEditTitle: pickLocaleText(locale, 'แก้ไขหมวดหมู่วัสดุก่อสร้าง', 'ແກ້ໄຂໝວດໝູ່ວັດສະດຸກໍ່ສ້າງ', 'Edit Construction Category'),
      categoryFormSubtitle: pickLocaleText(
        locale,
        'จัดกลุ่มวัสดุตามโซนร้านและลานวัสดุ เช่น ปูน เหล็ก ท่อ สี และฮาร์ดแวร์ เพื่อค้นหาไวทั้งหน้าร้านและคลัง',
        'ຈັດກຸ່ມວັດສະດຸຕາມໂຊນຮ້ານ ແລະ ລານວັດສະດຸ ເຊັ່ນ ຊີມັງ, ເຫຼັກ, ທໍ່, ສີ ແລະ ຮາດແວ',
        'Organize materials by store and yard zones (cement, steel, piping, paint, hardware) for fast lookup'
      ),
      categoryNameLabel: pickLocaleText(
        locale,
        'ชื่อหมวดหมู่ (เช่น ปูนซีเมนต์, เหล็กเส้น, ท่อ PVC, สีทาบ้าน, น็อตสกรู)',
        'ຊື່ໝວດໝູ່ (ເຊັ່ນ ຊີມັງ, ເຫຼັກເສັ້ນ, ທໍ່ PVC, ສີທາບ້ານ, ນັອດສະກູ)',
        'Category Name (e.g. Cement, Steel Bars, PVC Pipes, Paint, Fasteners)'
      ),
      categoryNamePlaceholder: pickLocaleText(locale, 'เช่น ปูนซีเมนต์ / หิน / ทราย...', 'ເຊັ່ນ ຊີມັງ / ຫີນ / ຊາຍ...', 'e.g. Cement & Aggregates...'),
      poDefaultFreightDesc: pickLocaleText(locale, 'ค่ารถขนส่งวัสดุ / รถบรรทุก', 'ຄ່າລົດຂົນສົ່ງວັດສະດຸ / ລົດບັນທຸກ', 'Material Freight / Truck Delivery'),
      poDefaultHandlingDesc: pickLocaleText(locale, 'ค่าแรงยกของ / รถโฟล์คลิฟท์', 'ຄ່າແຮງຍົກເຄື່ອງ / ລົດຍົກ', 'Unloading / Forklift Handling'),
      poEmptyCatalogHint: pickLocaleText(
        locale,
        'ยังไม่มีวัสดุก่อสร้างที่รับเข้าสต็อกได้ กรุณาเพิ่มรายการในแท็บ "ทะเบียนสินค้า & คลัง" ก่อนออกใบ PO',
        'ຍັງບໍ່ມີວັດສະດຸກໍ່ສ້າງທີ່ຮັບເຂົ້າສະຕັອກໄດ້ ກະລຸນາເພີ່ມໃນແທັບ "ທະບຽນສິນຄ້າ & ສາງ" ກ່ອນອອກໃບ PO',
        'No stockable materials yet — add items in "Catalog & Stock" before creating a PO'
      ),
      stocktakeEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีรายการวัสดุก่อสร้างสำหรับตรวจนับสต็อก',
        'ຍັງບໍ່ມີລາຍການວັດສະດຸກໍ່ສ້າງສຳລັບກວດນັບສະຕັອກ',
        'No construction materials available to count'
      ),
      ledgerItemColumn: pickLocaleText(locale, 'วัสดุก่อสร้าง / สินค้า', 'ວັດສະດຸກໍ່ສ້າງ / ສິນຄ້າ', 'Material / Product'),
      ledgerFilterAria: pickLocaleText(locale, 'กรองสมุดบัญชีตามวัสดุก่อสร้าง', 'ກັ່ນຕອງປຶ້ມບັນຊີຕາມວັດສະດຸກໍ່ສ້າງ', 'Filter ledger by material'),
      directStockLabel: pickLocaleText(locale, 'ตัดสต็อกตามหน่วยนับฐาน', 'ຕັດສະຕັອກຕາມໜ່ວຍນັບຖານ', 'Base Unit Stock'),
      weightedScaleBadge: pickLocaleText(locale, 'ขายแบบชั่งน้ำหนัก (กก.)', 'ຂາຍແບບຊັ່ງນ້ຳໜັກ (ກກ.)', 'Sold by Weight (kg)'),
      weightedScaleCheckboxLabel: pickLocaleText(locale, 'ขายแบบชั่งน้ำหนัก (เช่น ตะปู, ลวดผูกเหล็ก, ทราย)', 'ຂາຍແບບຊັ່ງນ້ຳໜັກ (ເຊັ່ນ ຕະປູ, ລວດ, ຊາຍ)', 'Sold by Weight (e.g. Nails, Wire, Sand)'),
      weightedScaleCheckboxHelp: pickLocaleText(locale, 'รองรับการกรอกน้ำหนักจริงหรือสแกนบาร์โค้ดน้ำหนัก (กก.) ตอนคิดเงิน', 'ຮອງຮັບການປ້ອນນ້ຳໜັກຈິງ ຫຼື ສະແກນບາໂຄດນ້ຳໜັກ (ກກ.) ຕອນຄິດເງິນ', 'Supports weight entry or weight-encoded barcode at checkout'),
      compositeCheckboxLabel: pickLocaleText(locale, 'ขายเป็นชุดประกอบ (ตัดสต็อกชิ้นส่วนอัตโนมัติ)', 'ຂາຍເປັນຊຸດປະກອບ (ຕັດສະຕັອກຊິ້ນສ່ວນອັດຕະໂນມັດ)', 'Kit / Assembly Bundle (Auto-Deduct Parts)'),
      compositeCheckboxHelp: pickLocaleText(locale, 'เช่น ชุดประตูพร้อมวงกบ+ลูกบิด หรือสีผสมแม่สี — ไปกำหนดรายการชิ้นส่วนต่อที่เมนู "ชุดประกอบ / ผสมสี"', 'ເຊັ່ນ ຊຸດປະຕູພ້ອມວົງກົບ+ລູກບິດ ຫຼື ສີປະສົມ — ໄປກຳນົດລາຍການຊິ້ນສ່ວນຕໍ່ທີ່ເມນູ "ຊຸດປະກອບ"', 'e.g. Door + Frame + Lock set — configure parts in the Kits & Assemblies workspace'),
      preBuiltCheckboxLabel: pickLocaleText(locale, 'ประกอบเป็นชุดเก็บสต็อกล่วงหน้า', 'ປະກອບເປັນຊຸດເກັບສະຕັອກລ່ວງໜ້າ', 'Pre-Assembled Stock Kit'),
      preBuiltCheckboxHelp: pickLocaleText(locale, 'ตัดชิ้นส่วนเมื่อประกอบชุดเก็บเข้าคลัง', 'ຕັດຊິ້ນສ່ວນເມື່ອປະກອບຊຸດເກັບເຂົ້າສາງ', 'Deducts parts when assembling kits into stock'),
      defaultBranchName: pickLocaleText(locale, 'คลัง / สาขา 2 (Branch 02)', 'ສາງ / ສາຂາ 2 (Branch 02)', 'Yard / Branch 02'),
      defaultUnitByKind,
      unitPresetsByKind,
    };
  }

  if (profile === 'RETAIL') {
    return {
      itemNoun: pickLocaleText(locale, 'สินค้าปลีก', 'ສິນຄ້າຂາຍຍ່ອຍ', 'retail product'),
      workspaceSubtitle: pickLocaleText(
        locale,
        'จัดการรายการสินค้า บาร์โค้ด สต็อกคงเหลือ ใบรับของ PO และต้นทุนเฉลี่ย (MAC)',
        'ຈັດການລາຍການສິນຄ້າ, ບາໂຄດ, ສະຕັອກຄົງເຫຼືອ, ໃບຮັບເຄື່ອງ PO ແລະ ຕົ້ນທຶນສະເລ່ຍ (MAC)',
        'Manage retail catalog, barcodes, stock levels, PO receiving & Moving Average Cost (MAC)'
      ),
      catalogSubtitle: pickLocaleText(
        locale,
        'ยิงปืนบาร์โค้ดที่ตัวสินค้าได้เลยเพื่อเปิดแก้ไข หรือเพิ่มสินค้าปลีกใหม่พร้อมรูปภาพและสต็อกเริ่มต้น',
        'ຍິງປືນບາໂຄດທີ່ສິນຄ້າໄດ້ເລີຍເພື່ອແກ້ໄຂ ຫຼື ເພີ່ມສິນຄ້າຂາຍຍ່ອຍໃໝ່ພ້ອມຮູບພາບ',
        'Scan any barcode to edit directly, or add new retail products with photos and opening stock'
      ),
      catalogEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีสินค้าปลีกในคลัง — กดปุ่ม "+ เพิ่มสินค้าปลีกใหม่" มุมขวาบน หรือยิงบาร์โค้ดสินค้าเพื่อเริ่มต้น',
        'ຍັງບໍ່ມີສິນຄ້າຂາຍຍ່ອຍໃນສາງ — ກົດປຸ່ມ "+ ເພີ່ມສິນຄ້າຂາຍຍ່ອຍໃໝ່" ມຸມຂວາເທິງເພື່ອເລີ່ມຕົ້ນ',
        'No retail products yet — click "+ Add Retail Product" at top right or scan a barcode to start'
      ),
      catalogSearchNoMatch: pickLocaleText(
        locale,
        'ไม่พบสินค้าปลีกที่ตรงกับคำค้นหา',
        'ບໍ່ພົບສິນຄ້າຂາຍຍ່ອຍທີ່ກົງກັບຄຳຄົ້ນຫາ',
        'No matching retail products found'
      ),
      categoryFormCreateTitle: pickLocaleText(locale, 'เพิ่มหมวดหมู่สินค้าปลีกใหม่', 'ເພີ່ມໝວດໝູ່ສິນຄ້າຂາຍຍ່ອຍໃໝ່', 'Create Retail Category'),
      categoryFormEditTitle: pickLocaleText(locale, 'แก้ไขหมวดหมู่สินค้าปลีก', 'ແກ້ໄຂໝວດໝູ່ສິນຄ້າຂາຍຍ່ອຍ', 'Edit Retail Category'),
      categoryFormSubtitle: pickLocaleText(
        locale,
        'แบ่งหมวดหมู่สินค้าตามชั้นวางเพื่อให้ค้นหาง่ายทั้งหน้าขาย POS และในคลังสินค้า',
        'ແບ່ງໝວດໝູ່ສິນຄ້າຕາມຊັ້ນວາງເພື່ອໃຫ້ຄົ້ນຫາງ່າຍທັງໜ້າຂາຍ POS ແລະ ໃນສາງ',
        'Group retail items by aisle or shelf for fast browsing on POS and in inventory'
      ),
      categoryNameLabel: pickLocaleText(
        locale,
        'ชื่อหมวดหมู่ (เช่น เครื่องดื่มแช่เย็น, ขนมขบเคี้ยว, ของใช้ในบ้าน, อาหารแห้ง)',
        'ຊື່ໝວດໝູ່ (ເຊັ່ນ ເຄື່ອງດື່ມແຊ່ເຢັນ, ຂະໜົມ, ຂອງໃຊ້ໃນເຮືອນ, ອາຫານແຫ້ງ)',
        'Category Name (e.g. Chilled Drinks, Snacks, Household Goods, Dry Food)'
      ),
      categoryNamePlaceholder: pickLocaleText(locale, 'เช่น เครื่องดื่มแช่เย็น, ของใช้ในบ้าน...', 'ເຊັ່ນ ເຄື່ອງດື່ມແຊ່ເຢັນ, ຂອງໃຊ້ໃນເຮືອນ...', 'e.g. Chilled Drinks, Snacks...'),
      poDefaultFreightDesc: pickLocaleText(locale, 'ค่าขนส่งสินค้าเข้าคลัง', 'ຄ່າຂົນສົ່ງສິນຄ້າເຂົ້າສາງ', 'Inbound Delivery Freight'),
      poDefaultHandlingDesc: pickLocaleText(locale, 'ค่าจัดเรียง / ขนถ่ายสินค้า', 'ຄ່າຈັດການ / ຂົນຖ່າຍສິນຄ້າ', 'Handling / Receiving Fee'),
      poEmptyCatalogHint: pickLocaleText(
        locale,
        'ยังไม่มีสินค้าปลีกที่รับเข้าสต็อกได้ กรุณาเพิ่มสินค้าในแท็บ "ทะเบียนสินค้า & คลัง" ก่อนออกใบ PO',
        'ຍັງບໍ່ມີສິນຄ້າຂາຍຍ່ອຍທີ່ຮັບເຂົ້າສະຕັອກໄດ້ ກະລຸນາເພີ່ມໃນແທັບ "ທະບຽນສິນຄ້າ & ສາງ" ກ່ອນອອກໃບ PO',
        'No stockable retail products yet — add products in "Catalog & Stock" before creating a PO'
      ),
      stocktakeEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีรายการสินค้าปลีกสำหรับตรวจนับสต็อก',
        'ຍັງບໍ່ມີລາຍການສິນຄ້າຂາຍຍ່ອຍສຳລັບກວດນັບສະຕັອກ',
        'No retail products available to count'
      ),
      ledgerItemColumn: pickLocaleText(locale, 'สินค้า', 'ສິນຄ້າ', 'Product'),
      ledgerFilterAria: pickLocaleText(locale, 'กรองสมุดบัญชีตามสินค้า', 'ກັ່ນຕອງປຶ້ມບັນຊີຕາມສິນຄ້າ', 'Filter ledger by product'),
      directStockLabel: pickLocaleText(locale, 'ตัดสต็อกรายชิ้นโดยตรง', 'ຕັດສະຕັອກລາຍຊິ້ນໂດຍກົງ', 'Direct Unit Deduction'),
      weightedScaleBadge: pickLocaleText(locale, 'สินค้าชั่งน้ำหนักสด EAN-13', 'ສິນຄ້າຊັ່ງນ້ຳໜັກສົດ EAN-13', 'Weighted Scale EAN-13'),
      weightedScaleCheckboxLabel: pickLocaleText(locale, 'สินค้าชั่งน้ำหนักสด (สแกนบาร์โค้ดจากตาชั่ง)', 'ສິນຄ້າຊັ່ງນ້ຳໜັກສົດ (ສະແກນບາໂຄດຈາກຕາຊັ່ງ)', 'Weighted Scale Item (Price/Weight Barcode)'),
      weightedScaleCheckboxHelp: pickLocaleText(locale, 'สำหรับเนื้อสัตว์ ผัก ผลไม้ ที่ติดป้ายบาร์โค้ดน้ำหนัก EAN-13 จากเครื่องชั่ง', 'ສຳລັບຊີ້ນສັດ ຜັກ ໝາກໄມ້ ທີ່ຕິດປ້າຍບາໂຄດນ້ຳໜັກ EAN-13 ຈາກເຄື່ອງຊັ່ງ', 'For fresh produce or meat with EAN-13 weight/price scale stickers'),
      compositeCheckboxLabel: pickLocaleText(locale, 'ผูกสูตร BOM', 'ຜູກສູດ BOM', 'BOM Composite'),
      compositeCheckboxHelp: '',
      preBuiltCheckboxLabel: pickLocaleText(locale, 'เตรียมล่วงหน้า', 'ກຽມລ່ວງໜ້າ', 'Pre-Built'),
      preBuiltCheckboxHelp: '',
      defaultBranchName: pickLocaleText(locale, 'สาขา 2 (Branch 02)', 'ສາຂາ 2 (Branch 02)', 'Branch 02'),
      defaultUnitByKind,
      unitPresetsByKind,
    };
  }

  if (profile === 'HOSPITALITY') {
    return {
      itemNoun: pickLocaleText(locale, 'เมนู / วัตถุดิบ', 'ເມນູ / ວັດຖຸດິບ', 'menu item / ingredient'),
      workspaceSubtitle: pickLocaleText(
        locale,
        'จัดการเมนูขายหน้าร้าน วัตถุดิบหลังร้าน ตัวเลือกเสริม (ความหวาน/ท็อปปิ้ง) การผลิตเตรียมขาย และต้นทุน MAC',
        'ຈັດການເມນູຂາຍໜ້າຮ້ານ, ວັດຖຸດິບຫຼັງຮ້ານ, ຕົວເລືອກເສີມ, ການຜະລິດກຽມຂາຍ ແລະ ຕົ້ນທຶນ MAC',
        'Manage storefront menus, kitchen ingredients, modifiers, prep batches & Moving Average Cost (MAC)'
      ),
      catalogSubtitle: pickLocaleText(
        locale,
        'แยกชัดเจนระหว่าง "เมนูขายหน้าร้าน" และ "วัตถุดิบหลังร้าน" พร้อมจัดการสต็อกและต้นทุนเฉลี่ย',
        'ແຍກຊັດເຈນລະຫວ່າງ "ເມນູຂາຍໜ້າຮ້ານ" ແລະ "ວັດຖຸດິບຫຼັງຮ້ານ" ພ້ອມຈັດການສະຕັອກ ແລະ ຕົ້ນທຶນສະເລ່ຍ',
        'Cleanly manages storefront menu items and back-of-house kitchen ingredients with live MAC costing'
      ),
      catalogEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีเมนูหรือวัตถุดิบในคลัง — กดปุ่ม "+ เพิ่มเมนู / วัตถุดิบใหม่" มุมขวาบนเพื่อเริ่มต้น',
        'ຍັງບໍ່ມີເມນູ ຫຼື ວັດຖຸດິບໃນສາງ — ກົດປຸ່ມ "+ ເພີ່ມເມນູ / ວັດຖຸດິບໃໝ່" ມຸມຂວາເທິງເພື່ອເລີ່ມຕົ້ນ',
        'No menu items or ingredients yet — click "+ Add Menu / Ingredient" at top right to start'
      ),
      catalogSearchNoMatch: pickLocaleText(
        locale,
        'ไม่พบเมนูหรือวัตถุดิบที่ตรงกับคำค้นหา',
        'ບໍ່ພົບເມນູ ຫຼື ວັດຖຸດິບທີ່ກົງກັບຄຳຄົ້ນຫາ',
        'No matching menu items or ingredients found'
      ),
      categoryFormCreateTitle: pickLocaleText(locale, 'เพิ่มหมวดหมู่เมนู / วัตถุดิบใหม่', 'ເພີ່ມໝວດໝູ່ເມນູ / ວັດຖຸດິບໃໝ່', 'Create Menu / Ingredient Category'),
      categoryFormEditTitle: pickLocaleText(locale, 'แก้ไขหมวดหมู่เมนู / วัตถุดิบ', 'ແກ້ໄຂໝວດໝູ່ເມນູ / ວັດຖຸດິບ', 'Edit Menu / Ingredient Category'),
      categoryFormSubtitle: pickLocaleText(
        locale,
        'แยกระหว่าง "หมวดเมนูขายหน้าร้าน" (ส่งจอครัว/บาร์) และ "หมวดวัตถุดิบหลังร้าน" (ซ่อนจากหน้าขาย)',
        'ແຍກລະຫວ່າງ "ໝວດເມນູຂາຍໜ້າຮ້ານ" (ສົ່ງຈໍຄົວ/ບາ) ແລະ "ໝວດວັດຖຸດິບຫຼັງຮ້ານ" (ຊ່ອນຈາກໜ້າຂາຍ)',
        'Separates storefront menu groups (routed to Kitchen/Bar KDS) from back-of-house ingredient groups'
      ),
      categoryNameLabel: pickLocaleText(
        locale,
        'ชื่อหมวดหมู่ (เช่น กาแฟสด, เบเกอรี่, อาหารจานเดียว, วัตถุดิบเครื่องดื่ม)',
        'ຊື່ໝວດໝູ່ (ເຊັ່ນ ກາເຟສົດ, ເບເກີຣີ, ອາຫານຈານດຽວ, ວັດຖຸດິບເຄື່ອງດື່ມ)',
        'Category Name (e.g. Fresh Coffee, Bakery, Main Dishes, Kitchen Ingredients)'
      ),
      categoryNamePlaceholder: pickLocaleText(locale, 'เช่น กาแฟสด, อาหารจานเดียว, วัตถุดิบครัว...', 'ເຊັ່ນ ກາເຟສົດ, ອາຫານຈານດຽວ, ວັດຖຸດິບຄົວ...', 'e.g. Fresh Coffee, Main Dishes...'),
      poDefaultFreightDesc: pickLocaleText(locale, 'ค่าขนส่งวัตถุดิบ / ห้องเย็น', 'ຄ່າຂົນສົ່ງວັດຖຸດິບ / ຫ້ອງເຢັນ', 'Ingredient / Cold-Chain Freight'),
      poDefaultHandlingDesc: pickLocaleText(locale, 'ค่ายกของ / จัดเก็บห้องเย็น', 'ຄ່າຈັດການ / ແຊ່ເຢັນ', 'Handling / Cold Storage'),
      poEmptyCatalogHint: pickLocaleText(
        locale,
        'ยังไม่มีวัตถุดิบหรือเมนูที่รับเข้าสต็อกได้ กรุณาเพิ่มรายการในแท็บ "ทะเบียนสินค้า & คลัง" ก่อนออกใบ PO',
        'ຍັງບໍ່ມີວັດຖຸດິບ ຫຼື ເມນູທີ່ຮັບເຂົ້າສະຕັອກໄດ້ ກະລຸນາເພີ່ມໃນແທັບ "ທະບຽນສິນຄ້າ & ສາງ" ກ່ອນອອກໃບ PO',
        'No stockable ingredients or items yet — add them in "Catalog & Stock" before creating a PO'
      ),
      stocktakeEmptyHint: pickLocaleText(
        locale,
        'ยังไม่มีรายการวัตถุดิบหรือสินค้าสำหรับตรวจนับสต็อก',
        'ຍັງບໍ່ມີລາຍການວັດຖຸດິບ ຫຼື ສິນຄ້າສຳລັບກວດນັບສະຕັອກ',
        'No ingredients or items available to count'
      ),
      ledgerItemColumn: pickLocaleText(locale, 'เมนู / วัตถุดิบ', 'ເມນູ / ວັດຖຸດິບ', 'Menu / Ingredient'),
      ledgerFilterAria: pickLocaleText(locale, 'กรองสมุดบัญชีตามเมนูหรือวัตถุดิบ', 'ກັ່ນຕອງປຶ້ມບັນຊີຕາມເມນູ ຫຼື ວັດຖຸດິບ', 'Filter ledger by menu or ingredient'),
      directStockLabel: pickLocaleText(locale, 'ตัดสต็อกตามหน่วยนับ', 'ຕັດສະຕັອກຕາມໜ່ວຍນັບ', 'Direct Unit Stock'),
      weightedScaleBadge: pickLocaleText(locale, 'ชั่งน้ำหนัก', 'ຊັ່ງນ້ຳໜັກ', 'Weighted'),
      weightedScaleCheckboxLabel: pickLocaleText(locale, 'ชั่งน้ำหนัก', 'ຊັ່ງນ້ຳໜັກ', 'Weighted'),
      weightedScaleCheckboxHelp: '',
      compositeCheckboxLabel: pickLocaleText(locale, 'ผูกสูตร BOM (ตัดสต็อกวัตถุดิบอัตโนมัติเมื่อขาย)', 'ຜູກສູດ BOM (ຕັດສະຕັອກວັດຖຸດິບອັດຕະໂນມັດເມື່ອຂາຍ)', 'Use Recipe BOM (Auto-Deduct Ingredients)'),
      compositeCheckboxHelp: pickLocaleText(locale, 'เหมาะกับเมนูชง/ปรุงสด (เช่น ลาเต้เย็น ตัดเมล็ดกาแฟ+นมสดอัตโนมัติ) — ตั้งสูตรต่อที่เมนู "สูตรวัตถุดิบ"', 'ເໝາະກັບເມນູຊົງ/ປຸງສົດ — ຕັ້ງສູດຕໍ່ທີ່ເມນູ "ສູດວັດຖຸດິບ"', 'Best for made-to-order dishes/drinks — configure ingredient quantities in Recipes'),
      preBuiltCheckboxLabel: pickLocaleText(locale, 'เป็นของต้ม/เตรียมล่วงหน้าเป็นล็อต (Pre-Built)', 'ເປັນຂອງຕົ້ມ/ກຽມລ່ວງໜ້າເປັນລັອດ (Pre-Built)', 'Pre-Built Prep Batch Item'),
      preBuiltCheckboxHelp: pickLocaleText(locale, 'เช่น ไข่มุกต้มสุก น้ำซุป หรือซอสปรุงสำเร็จ ที่ผลิตเก็บไว้ก่อนแล้วค่อยตัดใช้ในเมนู', 'ເຊັ່ນ ໄຂ່ມຸກຕົ້ມສຸກ, ນ້ຳຊຸບ ຫຼື ຊອສປຸງສຳເລັດ ທີ່ຜະລິດເກັບໄວ້ກ່ອນ', 'e.g. Cooked boba, broth, or house sauce made in batches before service'),
      defaultBranchName: pickLocaleText(locale, 'สาขา 2 (Branch 02)', 'ສາຂາ 2 (Branch 02)', 'Branch 02'),
      defaultUnitByKind,
      unitPresetsByKind,
    };
  }

  // HYBRID (Retail + Hospitality)
  return {
    itemNoun: pickLocaleText(locale, 'สินค้า / เมนู / วัตถุดิบ', 'ສິນຄ້າ / ເມນູ / ວັດຖຸດິບ', 'product / menu / ingredient'),
    workspaceSubtitle: pickLocaleText(
      locale,
      'จัดการทั้งสินค้าปลีก เมนูคาเฟ่/อาหาร วัตถุดิบหลังร้าน ตัวเลือกเสริม PO และต้นทุนเฉลี่ย (MAC)',
      'ຈັດການທັງສິນຄ້າຂາຍຍ່ອຍ, ເມນູຄາເຟ່/ອາຫານ, ວັດຖຸດິບຫຼັງຮ້ານ, ຕົວເລືອກເສີມ, PO ແລະ ຕົ້ນທຶນ MAC',
      'Manage retail products, cafe/restaurant menus, kitchen ingredients, modifiers, PO & MAC costing'
    ),
    catalogSubtitle: pickLocaleText(
      locale,
      'ยิงปืนบาร์โค้ดเพื่อค้นหา/แก้ไข หรือกดเพิ่มรายการใหม่โดยเลือกประเภท (สินค้าปลีก / เมนู / วัตถุดิบ) ได้ชัดเจน',
      'ຍິງປືນບາໂຄດເພື່ອຄົ້ນຫາ/ແກ້ໄຂ ຫຼື ກົດເພີ່ມລາຍການໃໝ່ໂດຍເລືອກປະເພດໄດ້ຊັດເຈນ',
      'Scan barcodes to edit, or add new items by choosing Retail, Menu, or Kitchen Ingredient'
    ),
    catalogEmptyHint: pickLocaleText(
      locale,
      'ยังไม่มีรายการในคลัง — กดปุ่ม "+ เพิ่มสินค้า / เมนูใหม่" มุมขวาบนเพื่อเริ่มต้น',
      'ຍັງບໍ່ມີລາຍການໃນສາງ — ກົດປຸ່ມ "+ ເພີ່ມສິນຄ້າ / ເມນູໃໝ່" ມຸມຂວາເທິງເພື່ອເລີ່ມຕົ້ນ',
      'Catalog is empty — click "+ Add Product / Menu Item" at top right to start'
    ),
    catalogSearchNoMatch: pickLocaleText(
      locale,
      'ไม่พบสินค้า เมนู หรือวัตถุดิบที่ตรงกับคำค้นหา',
      'ບໍ່ພົບສິນຄ້າ, ເມນູ ຫຼື ວັດຖຸດິບທີ່ກົງກັບຄຳຄົ້ນຫາ',
      'No matching products, menus, or ingredients found'
    ),
    categoryFormCreateTitle: pickLocaleText(locale, 'เพิ่มหมวดหมู่สินค้า / เมนูใหม่', 'ເພີ່ມໝວດໝູ່ສິນຄ້າ / ເມນູໃໝ່', 'Create Category'),
    categoryFormEditTitle: pickLocaleText(locale, 'แก้ไขหมวดหมู่', 'ແກ້ໄຂໝວດໝູ່', 'Edit Category'),
    categoryFormSubtitle: pickLocaleText(
      locale,
      'แยกแผนกหมวดหมู่ชัดเจนระหว่างสินค้าปลีก เมนูคาเฟ่/อาหาร และวัตถุดิบหลังร้าน',
      'ແຍກພະແນກໝວດໝູ່ຊັດເຈນລະຫວ່າງສິນຄ້າຂາຍຍ່ອຍ, ເມນູຄາເຟ່/ອາຫານ ແລະ ວັດຖຸດິບຫຼັງຮ້ານ',
      'Clearly separates Retail items, Café/Restaurant menus, and Back-of-House ingredients'
    ),
    categoryNameLabel: pickLocaleText(
      locale,
      'ชื่อหมวดหมู่ (เช่น กาแฟสด, เบเกอรี่, เครื่องดื่มแช่เย็น, ของใช้ในบ้าน)',
      'ຊື່ໝວດໝູ່ (ເຊັ່ນ ກາເຟສົດ, ເບເກີຣີ, ເຄື່ອງດື່ມແຊ່ເຢັນ, ຂອງໃຊ້ໃນເຮືອນ)',
      'Category Name (e.g. Fresh Coffee, Bakery, Chilled Drinks, Retail Goods)'
    ),
    categoryNamePlaceholder: pickLocaleText(locale, 'พิมพ์ชื่อหมวดหมู่...', 'ພິມຊື່ໝວດໝູ່...', 'Enter category name...'),
    poDefaultFreightDesc: pickLocaleText(locale, 'ค่าขนส่งสินค้า / วัตถุดิบ', 'ຄ່າຂົນສົ່ງສິນຄ້າ / ວັດຖຸດິບ', 'Inbound Delivery Freight'),
    poDefaultHandlingDesc: pickLocaleText(locale, 'ค่าจัดส่ง / ขนถ่ายสินค้า', 'ຄ່າຈັດການ / ຂົນຖ່າຍສິນຄ້າ', 'Handling / Receiving Fee'),
    poEmptyCatalogHint: pickLocaleText(
      locale,
      'ยังไม่มีสินค้าหรือวัตถุดิบที่รับเข้าสต็อกได้ กรุณาเพิ่มรายการในแท็บ "ทะเบียนสินค้า & คลัง" ก่อนออกใบ PO',
      'ຍັງບໍ່ມີສິນຄ້າ ຫຼື ວັດຖຸດິບທີ່ຮັບເຂົ້າສະຕັອກໄດ້ ກະລຸນາເພີ່ມໃນແທັບ "ທະບຽນສິນຄ້າ & ສາງ" ກ່ອນອອກໃບ PO',
      'No stockable items yet — add items in "Catalog & Stock" before creating a PO'
    ),
    stocktakeEmptyHint: pickLocaleText(
      locale,
      'ยังไม่มีรายการสินค้าหรือวัตถุดิบสำหรับตรวจนับสต็อก',
      'ຍັງບໍ່ມີລາຍການສິນຄ້າ ຫຼື ວັດຖຸດິບສຳລັບກວດນັບສະຕັອກ',
      'No inventory items available to count'
    ),
    ledgerItemColumn: pickLocaleText(locale, 'สินค้า / เมนู / วัตถุดิบ', 'ສິນຄ້າ / ເມນູ / ວັດຖຸດິບ', 'Item / Material'),
    ledgerFilterAria: pickLocaleText(locale, 'กรองสมุดบัญชีตามสินค้าหรือวัตถุดิบ', 'ກັ່ນຕອງປຶ້ມບັນຊີຕາມສິນຄ້າ ຫຼື ວັດຖຸດິບ', 'Filter ledger by item'),
    directStockLabel: pickLocaleText(locale, 'ตัดสต็อกรายชิ้นโดยตรง', 'ຕັດສະຕັອກລາຍຊິ້ນໂດຍກົງ', 'Direct Unit Deduction'),
    weightedScaleBadge: pickLocaleText(locale, 'สินค้าชั่งน้ำหนักสด EAN-13', 'ສິນຄ້າຊັ່ງນ້ຳໜັກສົດ EAN-13', 'Weighted Scale EAN-13'),
    weightedScaleCheckboxLabel: pickLocaleText(locale, 'สินค้าชั่งน้ำหนักสด (สแกนบาร์โค้ดจากตาชั่ง)', 'ສິນຄ້າຊັ່ງນ້ຳໜັກສົດ (ສະແກນບາໂຄດຈາກຕາຊັ່ງ)', 'Weighted Scale Item (Price/Weight Barcode)'),
    weightedScaleCheckboxHelp: pickLocaleText(locale, 'สำหรับสินค้าขายปลีกชั่งน้ำหนักที่ติดป้ายบาร์โค้ด EAN-13 จากเครื่องชั่ง', 'ສຳລັບສິນຄ້າຂາຍຍ່ອຍຊັ່ງນ້ຳໜັກທີ່ຕິດປ້າຍບາໂຄດ EAN-13', 'For retail weighted items with EAN-13 weight/price stickers'),
    compositeCheckboxLabel: pickLocaleText(locale, 'ผูกสูตร BOM (ตัดสต็อกวัตถุดิบอัตโนมัติเมื่อขาย)', 'ຜູກສູດ BOM (ຕັດສະຕັອກວັດຖຸດິບອັດຕະໂນມັດເມື່ອຂາຍ)', 'Use Recipe BOM (Auto-Deduct Ingredients)'),
    compositeCheckboxHelp: pickLocaleText(locale, 'เหมาะกับเมนูชง/ปรุงสด — ตั้งสูตรวัตถุดิบต่อที่เมนู "สูตรวัตถุดิบ"', 'ເໝາະກັບເມນູຊົງ/ປຸງສົດ — ຕັ້ງສູດຕໍ່ທີ່ເມນູ "ສູດວັດຖຸດິບ"', 'Best for made-to-order dishes/drinks — configure ingredients in Recipes'),
    preBuiltCheckboxLabel: pickLocaleText(locale, 'เป็นของต้ม/เตรียมล่วงหน้าเป็นล็อต (Pre-Built)', 'ເປັນຂອງຕົ້ມ/ກຽມລ່ວງໜ້າເປັນລັອດ (Pre-Built)', 'Pre-Built Prep Batch Item'),
    preBuiltCheckboxHelp: pickLocaleText(locale, 'เช่น ไข่มุกต้มสุก น้ำซุป หรือซอสปรุงสำเร็จ ที่ผลิตเก็บไว้ก่อนแล้วค่อยตัดใช้', 'ເຊັ່ນ ໄຂ່ມຸກຕົ້ມສຸກ, ນ້ຳຊຸບ ຫຼື ຊອສປຸງສຳເລັດ ທີ່ຜະລິດເກັບໄວ້ກ່ອນ', 'e.g. Cooked boba, broth, or house sauce made in batches before service'),
    defaultBranchName: pickLocaleText(locale, 'สาขา 2 (Branch 02)', 'ສາຂາ 2 (Branch 02)', 'Branch 02'),
    defaultUnitByKind,
    unitPresetsByKind,
  };
}
