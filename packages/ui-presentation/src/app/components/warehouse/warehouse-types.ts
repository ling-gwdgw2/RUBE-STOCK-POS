/**
 * Shared Warehouse types and display constants.
 * Kept in a leaf module so warehouse sub-components never create circular imports with WarehouseWorkspace.tsx.
 */

import type { GuestMenuBadgeId } from '../../types.ts';

export const MENU_BADGE_LABELS: Record<GuestMenuBadgeId, { th: string; lo: string; en: string }> = {
  SIGNATURE: { th: 'ซิกเนเจอร์', lo: 'ຊິກເນເຈີ', en: 'Signature' },
  CHEF_PICK: { th: 'เชฟแนะนำ', lo: 'ເຊຟແນະນຳ', en: "Chef's Pick" },
  SPICY: { th: 'รสเผ็ด', lo: 'ລົດເຜັດ', en: 'Spicy' },
  VEGETARIAN: { th: 'มังสวิรัติ', lo: 'ມັງສະວິລັດ', en: 'Vegetarian' },
  VEGAN: { th: 'วีแกน', lo: 'ວີແກນ', en: 'Vegan' },
  GLUTEN_FREE: { th: 'ปลอดกลูเตน', lo: 'ປອດກລູເຕັນ', en: 'Gluten-Free' },
};

export type WmsSubTab =
  | 'CATALOG'
  | 'MOBILE_DRAFTS'
  | 'CATEGORIES'
  | 'MODIFIERS'
  | 'PO_LANDED'
  | 'PREP_BUILD'
  | 'STOCKTAKE_TRANSFER'
  | 'BARCODE_PRINT'
  | 'LEDGER';
