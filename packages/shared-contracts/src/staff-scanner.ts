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
  /** Target outlet ID for stock lookup & incoming mobile drafts (defaults to OUTLET-HQ). */
  defaultOutletId?: string | undefined;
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

export interface StaffDraftMatchedUomPackDto {
  id: string;
  uomName: string;
  conversionFactorMilli: MilliUnit;
  barcode: string;
  retailPriceSatang?: Satang | undefined;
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
  /** Validated data URL (`data:image/jpeg;base64,...` etc.) when inline; null when stored as external draft file or after review. */
  imageDataUrl: string | null;
  /** Lightweight URL to pending draft photo stored in `draft-images/` (cleared once approved/rejected). */
  draftImageUrl?: string | null | undefined;
  /** Lightweight persisted image URL (e.g. `/api/catalog/image/...`) linked once APPROVED. */
  approvedImageUrl?: string | null | undefined;
  /** Cross-mode Construction UOM pack matched when scanning a pack barcode (e.g., 1 Pallet = 40 Bags). */
  matchedUomPack?: StaffDraftMatchedUomPackDto | null | undefined;
  /** Optional idempotency key sent by the mobile client to prevent duplicate submissions on flaky Wi-Fi. */
  clientSubmissionKey?: string | null | undefined;
  /** Informational flag when another PENDING draft already shares the same normalized barcode. */
  duplicatePendingBarcode?: boolean | undefined;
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

export interface BarcodeLookupMatchedUomPackDto {
  id: string;
  uomName: string;
  conversionFactorMilli: MilliUnit;
  barcode: string;
  retailPriceSatang: Satang;
}

export interface BarcodeLookupResultDto {
  barcode: string;
  tier: BarcodeLookupTier;
  existingVariant?: BarcodeLookupExistingVariantDto | undefined;
  matchedUomPack?: BarcodeLookupMatchedUomPackDto | undefined;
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
  defaultOutletId: 'OUTLET-HQ',
};

function isStrictIpv4Address(raw: string): boolean {
  const parts = raw.split('.');
  if (parts.length !== 4) return false;
  return parts.every((p) => /^(?:0|[1-9]\d{0,2})$/.test(p) && Number(p) <= 255);
}

function isStrictIpv6Address(raw: string): boolean {
  if (!raw.includes(':')) return false;
  if (!/^[0-9a-fA-F:.]+$/.test(raw)) return false;
  const doubleColonParts = raw.split('::');
  if (doubleColonParts.length > 2) return false;
  const left = doubleColonParts[0] ? doubleColonParts[0].split(':') : [];
  const right = doubleColonParts[1] ? doubleColonParts[1].split(':') : [];
  const all = [...left, ...right];
  if (all.length === 0) return raw === '::';
  let groups = 0;
  for (let i = 0; i < all.length; i += 1) {
    const part = all[i]!;
    if (i === all.length - 1 && part.includes('.')) {
      if (!isStrictIpv4Address(part)) return false;
      groups += 2;
    } else if (/^[0-9a-fA-F]{1,4}$/.test(part)) {
      groups += 1;
    } else {
      return false;
    }
  }
  return doubleColonParts.length === 2 ? groups < 8 : groups === 8;
}

function isValidRfc1123Hostname(raw: string): boolean {
  const host = raw.toLowerCase().replace(/\.+$/, '');
  if (!host || host.length > 253) return false;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*$/.test(
    host
  );
}

/**
 * Cleans user-entered `customHostOverride` (strips URL scheme, path/query/hash, and `:port`)
 * and validates it as a strict IPv4, IPv6, or RFC-1123 hostname.
 */
export function sanitizeStaffScannerHostOverride(raw: unknown): string {
  let host = String(raw ?? '').trim().slice(0, 256);
  if (!host) return '';
  host = host.replace(/^https?:\/\//i, '');
  host = host.split(/[/?#]/, 1)[0] ?? '';
  host = host.trim();
  if (!host) return '';

  if (host.startsWith('[')) {
    const closeIdx = host.indexOf(']');
    if (closeIdx <= 1) return '';
    const inner = host.slice(1, closeIdx).trim();
    return isStrictIpv6Address(inner) ? inner.toLowerCase() : '';
  }

  // Strip `:port` for host:port or ipv4:port (leave bare IPv6 with >=2 colons intact)
  const firstColon = host.indexOf(':');
  const lastColon = host.lastIndexOf(':');
  if (firstColon > 0 && firstColon === lastColon) {
    host = host.slice(0, firstColon).trim();
  }

  if (isStrictIpv4Address(host)) return host;
  if (isStrictIpv6Address(host)) return host.toLowerCase();
  const normalizedHost = host.toLowerCase().replace(/\.+$/, '');
  if (isValidRfc1123Hostname(normalizedHost)) return normalizedHost.slice(0, 128);
  return '';
}

export function normalizeStaffScannerConfig(
  raw?: Partial<StaffScannerConfigDto> | null
): StaffScannerConfigDto {
  const rawPort = Number(raw?.port ?? DEFAULT_STAFF_SCANNER_CONFIG.port);
  const port =
    Number.isInteger(rawPort) && rawPort >= 1024 && rawPort <= 65535 && rawPort !== 4173 && rawPort !== 4174
      ? rawPort
      : DEFAULT_STAFF_SCANNER_CONFIG.port;
  const rawOutlet = String(raw?.defaultOutletId ?? DEFAULT_STAFF_SCANNER_CONFIG.defaultOutletId ?? 'OUTLET-HQ')
    .trim()
    .slice(0, 64);
  return {
    enabled: Boolean(raw?.enabled ?? DEFAULT_STAFF_SCANNER_CONFIG.enabled),
    port,
    useHttps: raw?.useHttps !== undefined ? Boolean(raw.useHttps) : DEFAULT_STAFF_SCANNER_CONFIG.useHttps,
    customHostOverride: sanitizeStaffScannerHostOverride(raw?.customHostOverride ?? ''),
    enableOnlineOpenFoodFactsLookup: Boolean(
      raw?.enableOnlineOpenFoodFactsLookup ?? DEFAULT_STAFF_SCANNER_CONFIG.enableOnlineOpenFoodFactsLookup
    ),
    defaultOutletId: rawOutlet || 'OUTLET-HQ',
  };
}

export function normalizeBarcodeKey(raw: string): string {
  return String(raw ?? '')
    .trim()
    .replace(/[\r\n\t\s]+/g, '')
    .slice(0, 64);
}

/**
 * Auto-detects CSV field delimiter (`,`, `;`, or `\t`) outside quoted values across the first few lines.
 */
function detectCsvDelimiter(csvText: string): ',' | ';' | '\t' {
  const counts: Record<',' | ';' | '\t', number> = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  let atFieldStart = true;
  let linesSeen = 0;

  for (let i = 0; i < csvText.length && linesSeen < 5; i += 1) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      continue;
    }
    if (atFieldStart && ch === '"') {
      inQuotes = true;
      atFieldStart = false;
    } else if (ch === ',' || ch === ';' || ch === '\t') {
      counts[ch] += 1;
      atFieldStart = true;
    } else if (ch === '\n') {
      linesSeen += 1;
      atFieldStart = true;
    } else if (ch !== ' ' && ch !== '\r') {
      atFieldStart = false;
    }
  }

  if (counts[';'] > counts[','] && counts[';'] >= counts['\t']) return ';';
  if (counts['\t'] > counts[','] && counts['\t'] > counts[';']) return '\t';
  return ',';
}

/**
 * RFC 4180 CSV record parser:
 * - Supports multi-line quoted fields (`"Line 1\nLine 2"`).
 * - Enters quote mode ONLY at field start so unquoted inch marks like `ท่อ PVC 4"` do not break parsing.
 * - Supports `,`, `;`, and `\t` delimiters.
 */
function parseCsvRecords(csvText: string, delimiter: ',' | ';' | '\t'): string[][] {
  const records: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let atFieldStart = true;
  let pendingLeadingSpaces = '';

  const pushField = () => {
    row.push((pendingLeadingSpaces + field).trim());
    field = '';
    pendingLeadingSpaces = '';
    atFieldStart = true;
  };

  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.length > 0)) {
      records.push(row);
    }
    row = [];
  };

  for (let i = 0; i < csvText.length; i += 1) {
    const ch = csvText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (csvText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (atFieldStart && ch === ' ') {
      pendingLeadingSpaces += ch;
      continue;
    }
    if (atFieldStart && ch === '"') {
      pendingLeadingSpaces = '';
      inQuotes = true;
      atFieldStart = false;
      continue;
    }
    if (ch === delimiter) {
      pushField();
      continue;
    }
    if (ch === '\r') {
      if (csvText[i + 1] === '\n') i += 1;
      pushRow();
      continue;
    }
    if (ch === '\n') {
      pushRow();
      continue;
    }

    if (pendingLeadingSpaces) {
      field += pendingLeadingSpaces;
      pendingLeadingSpaces = '';
    }
    field += ch;
    atFieldStart = false;
  }

  if (field.length > 0 || pendingLeadingSpaces.length > 0 || row.length > 0) {
    pushRow();
  }
  return records;
}

const CSV_HEADER_WORD_RE =
  /(?:^|[\s_\-/])(barcode|bar[_ ]?code|ean|ean-?13|ean-?8|gtin|upc|sku|product[_ ]?name|item[_ ]?name|name|title|unit|uom|brand|category)(?:$|[\s_\-/])/i;
const CSV_HEADER_TH_LO_RE = /(บาร์โค้ด|ບາໂຄດ|ชื่อสินค้า|ຊື່ສິນຄ້າ|หน่วยนับ|หน่วย|ໜ່ວຍ|ยี่ห้อ|ຍີ່ຫໍ້|หมวดหมู่|หมวด|ໝວດ)/;

function headerMatchesAny(headerCell: string, matchers: ReadonlyArray<RegExp>): boolean {
  return matchers.some((re) => re.test(headerCell));
}

/**
 * Parses an Offline Master Product Dictionary CSV (`barcode,name,unit,brand,category` or Thai/Lao headers).
 * Supports UTF-8 BOM, `,`/`;`/`\t` delimiters, multi-line quoted fields, unquoted inch marks (`PVC Pipe 4"`),
 * and header-less `barcode,name[,unit]` files (without false header positives like `"Green Bean"` matching `ean`).
 */
export function parseMasterCatalogCsv(csvText: string): OfflineMasterCatalogEntryDto[] {
  const cleaned = String(csvText ?? '').replace(/^\uFEFF/, '');
  if (!cleaned.trim()) return [];

  const delimiter = detectCsvDelimiter(cleaned);
  const records = parseCsvRecords(cleaned, delimiter);
  if (records.length === 0) return [];

  const firstCols = records[0]!;
  const firstLower = firstCols.map((f) => f.trim().toLowerCase());
  const firstColIsNumericBarcode = /^\d{4,}$/.test(normalizeBarcodeKey(firstCols[0] ?? ''));
  const looksLikeHeader =
    !firstColIsNumericBarcode &&
    firstLower.some((h) => CSV_HEADER_WORD_RE.test(h) || CSV_HEADER_TH_LO_RE.test(h));

  let colBarcode = 0;
  let colName = 1;
  let colUnit = 2;
  let colBrand = 3;
  let colCategory = 4;
  let startIdx = 0;

  if (looksLikeHeader) {
    startIdx = 1;
    const findPriorityIdx = (
      groups: ReadonlyArray<ReadonlyArray<RegExp>>,
      fallback: number,
      excludeIdx?: number
    ): number => {
      for (const group of groups) {
        const idx = firstLower.findIndex(
          (h, i) => i !== excludeIdx && headerMatchesAny(h, group)
        );
        if (idx >= 0) return idx;
      }
      return fallback;
    };

    colBarcode = findPriorityIdx(
      [[/(?:^|[\s_\-/])(barcode|bar[_ ]?code|ean|ean-?13|ean-?8|gtin|upc)(?:$|[\s_\-/])/i, /(บาร์โค้ด|ບາໂຄດ)/]],
      0
    );
    colName = findPriorityIdx(
      [
        [/(?:^|[\s_\-/])(product[_ ]?name|item[_ ]?name)(?:$|[\s_\-/])/i, /(ชื่อสินค้า|ຊື່ສິນຄ້າ)/],
        [/^(name|title|description|ชื่อ|ຊື່)$/i, /(?:^|[\s_\-/])(title)(?:$|[\s_\-/])/i],
      ],
      1,
      colBarcode
    );
    colUnit = findPriorityIdx(
      [[/(?:^|[\s_\-/])(unit|unit[_ ]?name|uom)(?:$|[\s_\-/])/i, /(หน่วย|ໜ່ວຍ)/]],
      -1,
      colBarcode
    );
    colBrand = findPriorityIdx(
      [[/(?:^|[\s_\-/])(brand|brand[_ ]?name)(?:$|[\s_\-/])/i, /(ยี่ห้อ|ຍີ່ຫໍ້)/]],
      -1,
      colBarcode
    );
    colCategory = findPriorityIdx(
      [[/(?:^|[\s_\-/])(category|category[_ ]?name|cat)(?:$|[\s_\-/])/i, /(หมวด|ໝວດ)/]],
      -1,
      colBarcode
    );
  }

  const dedup = new Map<string, OfflineMasterCatalogEntryDto>();
  for (let i = startIdx; i < records.length; i += 1) {
    const cols = records[i]!;
    const barcode = normalizeBarcodeKey(cols[colBarcode] ?? '');
    const itemName = (cols[colName] ?? '').replace(/\s+/g, ' ').trim().slice(0, 140);
    if (!barcode || barcode.length < 4 || !itemName) continue;
    const unitName = colUnit >= 0 ? (cols[colUnit] ?? '').replace(/\s+/g, ' ').trim().slice(0, 32) : '';
    const brand = colBrand >= 0 ? (cols[colBrand] ?? '').replace(/\s+/g, ' ').trim().slice(0, 64) : '';
    const categoryHint =
      colCategory >= 0 ? (cols[colCategory] ?? '').replace(/\s+/g, ' ').trim().slice(0, 64) : '';
    dedup.set(barcode.toUpperCase(), {
      barcode,
      itemName,
      ...(unitName ? { unitName } : {}),
      ...(brand ? { brand } : {}),
      ...(categoryHint ? { categoryHint } : {}),
    });
  }
  return Array.from(dedup.values());
}
