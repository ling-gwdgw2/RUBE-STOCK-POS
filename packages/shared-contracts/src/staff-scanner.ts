/**
 * RUBE-STOCK-POS v3.1.1 Shared Contracts: Staff Mobile Barcode Scanner & Draft Intake (`staff-scanner.ts`)
 *
 * Zero floating-point (`parseFloat` forbidden): all prices use `Satang` (×10²),
 * unit costs use `MicroBaht` (×10⁶), and stock quantities use `MilliUnit` (×10³).
 */

import type { MicroBaht, MilliUnit, Satang } from './fixed-point.ts';

export type StaffProductDraftMode = 'CREATE' | 'UPDATE';
export type StaffProductDraftStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export type BarcodeLookupTier =
  | 'LOCAL_STORE'
  | 'OFFLINE_MASTER'
  | 'OPEN_FOOD_FACTS'
  | 'NOT_FOUND';

export interface StaffScannerConfigDto {
  /** Air-gapped safe default: OFF until Owner/Manager explicitly enables it. */
  enabled: boolean;
  /** Isolated Staff LAN Server port (separate from POS 4173 and Guest QR 4174). */
  port: number;
  /** Enables pure-Node Local Self-Signed HTTPS so mobile browsers allow live camera getUserMedia. */
  useHttps: boolean;
  /** Optional LAN IP/hostname override for QR URLs. */
  customHostOverride: string;
  /** Opt-In online Open Food Facts lookup (OFF by default for air-gapped safety). */
  enableOnlineOpenFoodFactsLookup: boolean;
}

export interface StaffScannerRuntimeStatusDto {
  running: boolean;
  protocol: 'https' | 'http';
  port: number;
  detectedLanIpv4s: string[];
  activeHost: string;
  baseUrl: string;
  pairingCode: string;
  pairingQrUrl: string;
  certFingerprintSha256: string | null;
  pairedDevicesCount: number;
  pendingDraftsCount: number;
  masterDictionaryCount: number;
  lastError?: string | undefined;
}

export interface StaffPairedDeviceDto {
  deviceId: string;
  deviceName: string;
  pairedAtIso: string;
  lastSeenAtIso: string;
  draftsSubmittedCount: number;
  revoked: boolean;
}

export interface StaffProductDraftDto {
  draftId: string;
  outletId: string;
  mode: StaffProductDraftMode;
  existingVariantId: string | null;
  barcode: string;
  sku: string;
  itemName: string;
  categoryId: string | null;
  categoryName: string;
  unitName: string;
  priceSatang: Satang;
  costMicroBaht: MicroBaht;
  receiveQtyMilli: MilliUnit;
  notes: string;
  /** Validated data URL (`data:image/jpeg;base64,...` etc.) while PENDING; stripped once reviewed. */
  imageDataUrl: string | null;
  /** Lightweight persisted image URL (e.g. `/api/catalog/image/...`) linked once APPROVED. */
  approvedImageUrl?: string | null | undefined;
  lookupSource: 'LOCAL_STORE' | 'OFFLINE_MASTER' | 'OPEN_FOOD_FACTS' | 'MANUAL';
  submittedByDeviceId: string;
  submittedByDeviceName: string;
  submittedByStaffName: string;
  status: StaffProductDraftStatus;
  createdAtIso: string;
  updatedAtIso: string;
  reviewedByUserId?: string | null | undefined;
  reviewedAtIso?: string | null | undefined;
  rejectionReason?: string | null | undefined;
  approvedVariantId?: string | null | undefined;
}

export interface OfflineMasterCatalogEntryDto {
  barcode: string;
  itemName: string;
  unitName?: string | undefined;
  brand?: string | undefined;
  categoryHint?: string | undefined;
}

export interface BarcodeLookupExistingVariantDto {
  id: string;
  sku: string;
  barcode: string;
  itemName: string;
  categoryId: string | null;
  categoryName: string;
  unitName: string;
  priceSatang: Satang;
  costMicroBaht: MicroBaht;
  inStockMilli: MilliUnit;
  imageUrl: string | null;
}

export interface BarcodeLookupSuggestionDto {
  itemName: string;
  brand?: string | undefined;
  quantityLabel?: string | undefined;
  unitName?: string | undefined;
  categoryHint?: string | undefined;
  imageUrl?: string | undefined;
}

export interface BarcodeLookupResultDto {
  barcode: string;
  tier: BarcodeLookupTier;
  existingVariant?: BarcodeLookupExistingVariantDto | undefined;
  suggestion?: BarcodeLookupSuggestionDto | undefined;
}

export interface StaffScannerStatePayloadDto {
  config: StaffScannerConfigDto;
  status: StaffScannerRuntimeStatusDto;
  devices: StaffPairedDeviceDto[];
  drafts: StaffProductDraftDto[];
  pendingCount: number;
  masterDictionaryCount: number;
}

export const DEFAULT_STAFF_SCANNER_CONFIG: StaffScannerConfigDto = {
  enabled: false,
  port: 4175,
  useHttps: true,
  customHostOverride: '',
  enableOnlineOpenFoodFactsLookup: false,
};

export function normalizeStaffScannerConfig(
  raw?: Partial<StaffScannerConfigDto> | null
): StaffScannerConfigDto {
  const rawPort = Number(raw?.port ?? DEFAULT_STAFF_SCANNER_CONFIG.port);
  const port =
    Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 && rawPort !== 4173 && rawPort !== 4174
      ? rawPort
      : DEFAULT_STAFF_SCANNER_CONFIG.port;
  return {
    enabled: Boolean(raw?.enabled ?? DEFAULT_STAFF_SCANNER_CONFIG.enabled),
    port,
    useHttps: raw?.useHttps !== undefined ? Boolean(raw.useHttps) : DEFAULT_STAFF_SCANNER_CONFIG.useHttps,
    customHostOverride: String(raw?.customHostOverride ?? '').trim().slice(0, 128),
    enableOnlineOpenFoodFactsLookup: Boolean(
      raw?.enableOnlineOpenFoodFactsLookup ?? DEFAULT_STAFF_SCANNER_CONFIG.enableOnlineOpenFoodFactsLookup
    ),
  };
}

export function normalizeBarcodeKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\r\n\t\s]+/g, '')
    .slice(0, 64);
}

/**
 * Splits a single CSV line respecting RFC 4180 double-quoted values.
 */
function parseCsvLineFields(line: string): string[] {
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current.trim());
  return fields;
}

/**
 * Parses an Offline Master Product Dictionary CSV (`barcode,name,unit,brand,category` or Thai/Lao headers).
 * Supports UTF-8 BOM, quoted fields, and header-less `barcode,name[,unit]` files.
 */
export function parseMasterCatalogCsv(csvText: string): OfflineMasterCatalogEntryDto[] {
  const cleaned = String(csvText ?? '').replace(/^\uFEFF/, '');
  const rawLines = cleaned
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (rawLines.length === 0) return [];

  const firstFields = parseCsvLineFields(rawLines[0]!).map((f) => f.toLowerCase());
  const looksLikeHeader = firstFields.some(
    (h) =>
      h.includes('barcode') ||
      h.includes('ean') ||
      h.includes('บาร์โค้ด') ||
      h.includes('ບາໂຄດ') ||
      h.includes('name') ||
      h.includes('ชื่อสินค้า') ||
      h.includes('ຊື່ສິນຄ້າ')
  );

  let colBarcode = 0;
  let colName = 1;
  let colUnit = 2;
  let colBrand = 3;
  let colCategory = 4;
  let startIdx = 0;

  if (looksLikeHeader) {
    startIdx = 1;
    const findIdx = (patterns: string[], fallback: number): number => {
      const idx = firstFields.findIndex((h) => patterns.some((p) => h.includes(p)));
      return idx >= 0 ? idx : fallback;
    };
    colBarcode = findIdx(['barcode', 'ean', 'gtin', 'บาร์โค้ด', 'ບາໂຄດ'], 0);
    colName = findIdx(['item_name', 'product_name', 'name', 'title', 'ชื่อสินค้า', 'ชื่อ', 'ຊື່ສິນຄ້າ', 'ຊື່'], 1);
    colUnit = findIdx(['unit', 'หน่วย', 'ໜ່ວຍ'], -1);
    colBrand = findIdx(['brand', 'ยี่ห้อ', 'ຍີ່ຫໍ້'], -1);
    colCategory = findIdx(['category', 'หมวด', 'ໝວດ'], -1);
  }

  const dedup = new Map<string, OfflineMasterCatalogEntryDto>();
  for (let i = startIdx; i < rawLines.length; i += 1) {
    const cols = parseCsvLineFields(rawLines[i]!);
    const barcode = normalizeBarcodeKey(cols[colBarcode] ?? '');
    const itemName = (cols[colName] ?? '').trim().slice(0, 140);
    if (!barcode || barcode.length < 4 || !itemName) continue;
    const unitName = colUnit >= 0 ? (cols[colUnit] ?? '').trim().slice(0, 32) : '';
    const brand = colBrand >= 0 ? (cols[colBrand] ?? '').trim().slice(0, 64) : '';
    const categoryHint = colCategory >= 0 ? (cols[colCategory] ?? '').trim().slice(0, 64) : '';
    dedup.set(barcode, {
      barcode,
      itemName,
      ...(unitName ? { unitName } : {}),
      ...(brand ? { brand } : {}),
      ...(categoryHint ? { categoryHint } : {}),
    });
  }
  return Array.from(dedup.values());
}
