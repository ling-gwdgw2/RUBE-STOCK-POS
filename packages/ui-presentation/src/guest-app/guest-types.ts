/**
 * RUBE-STOCK-POS v3.1.1 Guest Mobile Self-Ordering SPA — Client Type Definitions
 * Checked by `npm run typecheck:guest` and bundled offline by `scripts/build-guest-menu-bundle.mjs`.
 */

import type {
  GuestBrandThemeConfigDto,
  GuestMenuPayloadDto,
  GuestOrderRecordDto,
  GuestTableBillSummaryDto,
} from '../../../shared-contracts/src/qr-ordering.ts';

export type GuestLocale = 'th' | 'lo' | 'en';

export interface GuestResolvedPalette {
  colorScheme: 'light' | 'dark';
  themeColor: string;
  canvas: string;
  surface1: string;
  surface2: string;
  ink: string;
  inkSoft: string;
  inkMuted: string;
  hairline: string;
  accent: string;
  accentHover: string;
  accentSoft: string;
  accentInk: string;
  onAccent: string;
  heroBg: string;
  heroInk: string;
  heroMuted: string;
  [key: string]: string;
}

export interface GuestBootBrandTheme extends GuestBrandThemeConfigDto {
  logoUrl: string | null;
  heroImageUrl: string | null;
  resolvedPalette: GuestResolvedPalette;
}

export interface GuestBootPayload {
  outletId: string;
  initialTable: string;
  initialToken: string;
  isCaptiveMode: boolean;
  entryChannel: 'QR' | 'NFC' | 'CAPTIVE' | 'DIRECT';
  defaultLocale: GuestLocale;
  brandTheme: GuestBootBrandTheme;
  previewMode: boolean;
  previewMenu: GuestMenuPayloadDto | null;
}

export interface GuestCartLine {
  lineKey: string;
  variantId: string;
  itemName: string;
  unitPriceSatang: number;
  selectedModifierIds: string[];
  modifiers: Array<{ id: string; name: string; priceDeltaSatang: number }>;
  quantityCount: number;
  note: string;
  unavailable?: boolean;
}

export interface GuestAppState {
  lang: GuestLocale;
  tab: 'menu' | 'orders';
  menu: GuestMenuPayloadDto | null;
  brandTheme: GuestBootBrandTheme | null;
  selectedCategoryId: string;
  search: string;
  searchOpen: boolean;
  cart: GuestCartLine[];
  selectedTable: string;
  customerName: string;
  customerNote: string;
  submitting: boolean;
  activeItem: GuestMenuPayloadDto['items'][number] | null;
  itemQty: number;
  itemMods: Record<string, string[]>;
  itemNote: string;
  itemValidationAttempted: boolean;
  itemError: string;
  itemGroupHint: string;
  cartError: string;
  trackedOrderIds: string[];
  trackedOrderTokens: Record<string, string>;
  cartSubmissionKey: string;
  trackedOrders: Record<string, GuestOrderRecordDto>;
  tableBillSummary: GuestTableBillSummaryDto | null;
  bannerText: string;
  bannerTone: string;
  lockBannerMode: string;
  servicePendingConfirm: string;
  serviceCooldownUntil: Record<string, number>;
  lastOrdersSyncIso: string;
}

declare global {
  interface Window {
    __RUBE_GUEST_BOOT__?: GuestBootPayload;
  }
}
