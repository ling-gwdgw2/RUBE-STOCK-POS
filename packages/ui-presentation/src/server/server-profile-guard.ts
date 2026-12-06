/**
 * RUBE-STOCK-POS v3.3 Server-Side Business Profile Domain Isolation Guards (`server-profile-guard.ts`)
 *
 * Single source of truth for backend HTTP routes, Guest QR LAN Server (:4174),
 * Staff Mobile Scanner LAN Server (:4175), KDS/Yard Picking filtering, and Ledger/Bootstrap isolation.
 */

import type { BusinessProfile } from '../../../shared-contracts/src/ipc-commands.ts';
import {
  resolveProfileFeatureFlags,
  type ProfileFeatureFlags,
} from '../profiles/profile-config.ts';

const SEEDED_LAO_RETAIL_DEMO_IDS = new Set([
  'VAR-LA-WATER',
  'VAR-LA-BEER',
  'VAR-LA-PORK',
]);

export function isSeededConstructionCategoryId(categoryId: string | null | undefined): boolean {
  return typeof categoryId === 'string' && categoryId.startsWith('CAT-CONST-');
}

export function isSeededRetailDemoVariantId(variantId: string | null | undefined): boolean {
  if (typeof variantId !== 'string') return false;
  return variantId.startsWith('VAR-RET-') || SEEDED_LAO_RETAIL_DEMO_IDS.has(variantId);
}

export function classifyServerCategoryDepartment(cat: {
  id?: string | null | undefined;
  kitchenStation?: string | null | undefined;
}): 'RETAIL' | 'HOSPITALITY' | 'RAW_MATERIAL' {
  const station = (cat.kitchenStation || 'NONE').toUpperCase();
  if (cat.id === 'CAT-RAW' || station === 'PREP') {
    return 'RAW_MATERIAL';
  }
  if (cat.id === 'CAT-CAFE' || station === 'BAR' || station === 'MAIN') {
    return 'HOSPITALITY';
  }
  return 'RETAIL';
}

export function isServerCategoryInProfile(
  cat: { id: string; kitchenStation?: string | null | undefined },
  profile: BusinessProfile,
  context: 'POS' | 'WAREHOUSE',
  hasConstructionSeedCategories = false
): boolean {
  const dept = classifyServerCategoryDepartment(cat);
  if (context === 'POS' && dept === 'RAW_MATERIAL') {
    return false;
  }
  if (profile === 'CONSTRUCTION') {
    if (hasConstructionSeedCategories && cat.id === 'CAT-RETAIL') {
      return false;
    }
    return dept === 'RETAIL';
  }
  if (profile === 'RETAIL') {
    return dept === 'RETAIL' && !isSeededConstructionCategoryId(cat.id);
  }
  if (profile === 'HOSPITALITY') {
    return dept === 'HOSPITALITY' || (context === 'WAREHOUSE' && dept === 'RAW_MATERIAL');
  }
  // HYBRID: Retail + Hospitality (+ Raw in Warehouse), never seeded Construction categories
  return !isSeededConstructionCategoryId(cat.id);
}

export function isServerVariantInProfile(
  variant: {
    id?: string | null | undefined;
    categoryId?: string | null | undefined;
    kitchenStation?: string | null | undefined;
  },
  profile: BusinessProfile,
  context: 'POS' | 'WAREHOUSE'
): boolean {
  const dept = classifyServerCategoryDepartment({
    id: variant.categoryId,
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

export function isServerYardStation(station: string | null | undefined): boolean {
  return typeof station === 'string' && station.trim().toUpperCase().startsWith('YARD_');
}

export function isServerKdsTicketInProfile(
  ticket: { station?: string | null | undefined },
  profile: BusinessProfile
): boolean {
  if (profile === 'RETAIL') return false;
  const yard = isServerYardStation(ticket.station);
  return profile === 'CONSTRUCTION' ? yard : !yard;
}

export function getServerDefaultOrderTypeForProfile(
  profile: BusinessProfile
): 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' {
  if (profile === 'RETAIL' || profile === 'CONSTRUCTION') return 'RETAIL';
  if (profile === 'HOSPITALITY') return 'DINE_IN';
  return 'TAKEAWAY';
}

export function assertServerProfileFeature(
  profile: BusinessProfile,
  flag: keyof Pick<
    ProfileFeatureFlags,
    | 'enableGuestQrOrdering'
    | 'enableConstructionSuite'
    | 'enableKitchenDisplaySystem'
    | 'enableRoleBasedModifiers'
    | 'enableMultiLevelBom'
  >,
  deniedMessage: string
): void {
  const flags = resolveProfileFeatureFlags(profile);
  if (!flags[flag]) {
    throw new Error(`HTTP 403 Forbidden: ${deniedMessage}`);
  }
}
