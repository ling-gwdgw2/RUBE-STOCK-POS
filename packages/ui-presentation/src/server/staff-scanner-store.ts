/**
 * RUBE-STOCK-POS v3.3 Staff Mobile Scanner State Store & 3-Tier Barcode Auto-Fill (`staff-scanner-store.ts`)
 *
 * Persistence:
 * - Atomic JSON files adjacent to the SQLite DB (`staff-scanner-state.json`, `offline-master-catalog.json`)
 *   so `0001_initial_v3_1_schema.sql` (34 tables, 4 immutable audit triggers) remains 100% locked & untouched.
 * - Pending draft photos are persisted as binary files in `<stateDir>/draft-images/` (never bloated base64
 *   inside JSON) and cleaned up automatically once APPROVED, REJECTED, or DELETED.
 * - Device tokens are stored ONLY as SHA-256 hashes (compared via timingSafeEqual).
 *
 * 3-Tier Barcode Auto-Fill:
 * 1. Local Store SQLite Catalog (exact barcode / normalized barcode / SKU / Construction `variant_uom_packs.barcode`) -> mode='UPDATE'
 * 2. Offline Master Dictionary (imported CSV / offline pack, O(1) case-insensitive Map lookup) -> mode='CREATE'
 * 3. Opt-In Online Open Food Facts API (ONLY when `enableOnlineOpenFoodFactsLookup === true`, guarded by global semaphore)
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import type { LocaleCode } from '../../../shared-contracts/src/currency.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  type MicroBaht,
  type MilliUnit,
  type Satang,
} from '../../../shared-contracts/src/fixed-point.ts';
import {
  DEFAULT_STAFF_SCANNER_CONFIG,
  normalizeBarcodeKey,
  normalizeStaffScannerConfig,
  parseMasterCatalogCsv,
  type BarcodeLookupResultDto,
  type BarcodeLookupSuggestionDto,
  type OfflineMasterCatalogEntryDto,
  type StaffDraftMatchedUomPackDto,
  type StaffPairedDeviceDto,
  type StaffProductDraftDto,
  type StaffScannerConfigDto,
} from '../../../shared-contracts/src/staff-scanner.ts';
import { isServerVariantInProfile } from './server-profile-guard.ts';

interface PersistedStaffDeviceRecord extends StaffPairedDeviceDto {
  tokenHashHex: string;
}

interface PersistedStaffProductDraftRecord extends StaffProductDraftDto {
  draftImageFile?: string | null | undefined;
}

interface PersistedStaffScannerState {
  version: 1;
  config: StaffScannerConfigDto;
  pairingCode: string;
  devices: PersistedStaffDeviceRecord[];
  drafts: PersistedStaffProductDraftRecord[];
}

export interface SubmitStaffDraftInput {
  outletId: string;
  mode?: 'CREATE' | 'UPDATE' | undefined;
  existingVariantId?: string | null | undefined;
  matchedUomPack?: StaffDraftMatchedUomPackDto | null | undefined;
  barcode: string;
  sku?: string | undefined;
  itemName: string;
  categoryId?: string | null | undefined;
  categoryName?: string | undefined;
  unitName: string;
  priceSatang: Satang;
  costMicroBaht: MicroBaht;
  receiveQtyMilli: MilliUnit;
  notes?: string | undefined;
  imageDataUrl?: string | null | undefined;
  lookupSource?: 'LOCAL_STORE' | 'OFFLINE_MASTER' | 'OPEN_FOOD_FACTS' | 'MANUAL' | undefined;
  submittedByStaffName?: string | undefined;
  clientSubmissionKey?: string | null | undefined;
  validCategoryIds?: ReadonlySet<string> | undefined;
}

export interface StaffScannerStoreOptions {
  stateDir: string;
  ephemeral?: boolean | undefined;
  /** Optional custom fetch implementation for deterministic unit/E2E tests. */
  fetchFn?: typeof fetch | undefined;
}

const MAX_DATA_URL_LENGTH = 2_000_000; // ~1.4 MB binary image after base64 overhead
const MAX_DECODED_IMAGE_BYTES = 1_500_000;
const VALID_IMAGE_DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=]+)$/i;
const MAX_STORED_DRAFTS = 400;
const MAX_PENDING_DRAFTS = 100;
const ALLOWED_LOOKUP_SOURCES = new Set<StaffProductDraftDto['lookupSource']>([
  'LOCAL_STORE',
  'OFFLINE_MASTER',
  'OPEN_FOOD_FACTS',
  'MANUAL',
]);

type OffQueryOutcome =
  | { kind: 'FOUND'; suggestion: BarcodeLookupSuggestionDto }
  | { kind: 'NOT_FOUND' }
  | { kind: 'TRANSIENT_ERROR' };

function sha256Hex(raw: string): string {
  return crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
}

function generatePairingCode(): string {
  // 8-char human-readable base32-ish code (excludes ambiguous 0/O/1/I)
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(8);
  let out = '';
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[bytes[i]! % alphabet.length]!;
  }
  return out;
}

function atomicWriteJson(filePath: string, payload: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`;
  const serialized = JSON.stringify(payload, null, 2);
  try {
    fs.writeFileSync(tmpPath, serialized, 'utf8');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        fs.renameSync(tmpPath, filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        lastErr = err;
        if (code !== 'EPERM' && code !== 'EBUSY' && code !== 'EACCES') {
          throw err;
        }
        const waitUntil = Date.now() + 15 * (attempt + 1);
        while (Date.now() < waitUntil) {
          // Short Windows AV file-lock retry spin
        }
      }
    }
    throw lastErr;
  } finally {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup failure
    }
  }
}

function decodeAndVerifyDraftImageDataUrl(rawUrl: string): {
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
  buf: Buffer;
} {
  const trimmed = rawUrl.trim();
  if (trimmed.length > MAX_DATA_URL_LENGTH) {
    throw new Error('HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)');
  }
  const match = VALID_IMAGE_DATA_URL_RE.exec(trimmed);
  if (!match) {
    throw new Error('HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น');
  }
  const rawMime = match[1]!.toLowerCase();
  const buf = Buffer.from(match[2]!, 'base64');
  if (buf.byteLength === 0) {
    throw new Error('HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น');
  }
  if (buf.byteLength > MAX_DECODED_IMAGE_BYTES) {
    throw new Error('HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)');
  }

  const isJpeg = buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng =
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a;
  const isWebp =
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP';

  if (rawMime === 'image/png' && isPng) {
    return { mime: 'image/png', ext: 'png', buf };
  }
  if (rawMime === 'image/webp' && isWebp) {
    return { mime: 'image/webp', ext: 'webp', buf };
  }
  if ((rawMime === 'image/jpeg' || rawMime === 'image/jpg') && isJpeg) {
    return { mime: 'image/jpeg', ext: 'jpg', buf };
  }
  throw new Error('HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น');
}

function inferUnitFromQuantityLabel(
  quantityLabel?: string,
  locale: LocaleCode = 'th'
): string | undefined {
  const q = (quantityLabel ?? '').toLowerCase();
  if (!q) return undefined;
  if (/\b(ml|l|ลิตร|มล)\b/i.test(q)) {
    return locale === 'lo' ? 'ຕຸກ' : locale === 'en' ? 'bottle' : 'ขวด';
  }
  if (/\b(g|kg|กรัม|กก)\b/i.test(q)) {
    return locale === 'lo' ? 'ຊອງ' : locale === 'en' ? 'bag' : 'ซอง';
  }
  if (/\b(pack|แพ็ค|แพ็ก)\b/i.test(q)) {
    return locale === 'lo' ? 'ແພັກ' : locale === 'en' ? 'pack' : 'แพ็ค';
  }
  return undefined;
}

function sanitizeLookupSource(raw: unknown): StaffProductDraftDto['lookupSource'] {
  const s = String(raw ?? 'MANUAL') as StaffProductDraftDto['lookupSource'];
  return ALLOWED_LOOKUP_SOURCES.has(s) ? s : 'MANUAL';
}

function sanitizePersistedDevice(raw: unknown): PersistedStaffDeviceRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const deviceId = typeof r.deviceId === 'string' ? r.deviceId.trim() : '';
  const tokenHashHex = typeof r.tokenHashHex === 'string' ? r.tokenHashHex.trim().toLowerCase() : '';
  if (!deviceId || !/^[0-9a-f]{64}$/.test(tokenHashHex)) return null;
  const nowIso = new Date().toISOString();
  return {
    deviceId,
    deviceName: typeof r.deviceName === 'string' && r.deviceName.trim() ? r.deviceName.trim().slice(0, 60) : 'Staff Phone',
    pairedAtIso: typeof r.pairedAtIso === 'string' ? r.pairedAtIso : nowIso,
    lastSeenAtIso: typeof r.lastSeenAtIso === 'string' ? r.lastSeenAtIso : nowIso,
    draftsSubmittedCount:
      typeof r.draftsSubmittedCount === 'number' && Number.isSafeInteger(r.draftsSubmittedCount) && r.draftsSubmittedCount >= 0
        ? r.draftsSubmittedCount
        : 0,
    revoked: Boolean(r.revoked),
    tokenHashHex,
  };
}

function sanitizePersistedDraft(raw: unknown): PersistedStaffProductDraftRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const draftId = typeof r.draftId === 'string' ? r.draftId.trim() : '';
  const barcode = normalizeBarcodeKey(typeof r.barcode === 'string' ? r.barcode : '');
  const status = r.status;
  if (!draftId || !barcode || (status !== 'PENDING' && status !== 'APPROVED' && status !== 'REJECTED')) {
    return null;
  }
  const priceSatang = Number(r.priceSatang);
  const costMicroBaht = Number(r.costMicroBaht);
  const receiveQtyMilli = Number(r.receiveQtyMilli);
  if (
    !Number.isSafeInteger(priceSatang) ||
    priceSatang <= 0 ||
    !Number.isSafeInteger(costMicroBaht) ||
    costMicroBaht < 0 ||
    !Number.isSafeInteger(receiveQtyMilli) ||
    receiveQtyMilli < 0
  ) {
    return null;
  }
  const nowIso = new Date().toISOString();
  const mode = r.mode === 'UPDATE' ? 'UPDATE' : 'CREATE';
  const rawPack = r.matchedUomPack && typeof r.matchedUomPack === 'object' ? (r.matchedUomPack as Record<string, unknown>) : null;
  const matchedUomPack: StaffDraftMatchedUomPackDto | null =
    rawPack &&
    typeof rawPack.id === 'string' &&
    typeof rawPack.uomName === 'string' &&
    Number.isSafeInteger(Number(rawPack.conversionFactorMilli)) &&
    Number(rawPack.conversionFactorMilli) > 0
      ? {
          id: rawPack.id.trim(),
          uomName: rawPack.uomName.trim().slice(0, 32),
          conversionFactorMilli: Number(rawPack.conversionFactorMilli),
          barcode: normalizeBarcodeKey(typeof rawPack.barcode === 'string' ? rawPack.barcode : barcode),
          ...(Number.isSafeInteger(Number(rawPack.retailPriceSatang)) && Number(rawPack.retailPriceSatang) >= 0
            ? { retailPriceSatang: Number(rawPack.retailPriceSatang) }
            : {}),
        }
      : null;

  return {
    draftId,
    outletId: typeof r.outletId === 'string' && r.outletId.trim() ? r.outletId.trim() : 'OUTLET-HQ',
    mode,
    existingVariantId: typeof r.existingVariantId === 'string' && r.existingVariantId.trim() ? r.existingVariantId.trim() : null,
    barcode,
    sku: typeof r.sku === 'string' ? r.sku.trim().slice(0, 64) : '',
    itemName: typeof r.itemName === 'string' ? r.itemName.trim().slice(0, 140) : '',
    categoryId: typeof r.categoryId === 'string' && r.categoryId.trim() ? r.categoryId.trim().slice(0, 64) : null,
    categoryName: typeof r.categoryName === 'string' ? r.categoryName.trim().slice(0, 80) : '',
    unitName: typeof r.unitName === 'string' ? r.unitName.trim().slice(0, 32) : '',
    priceSatang,
    costMicroBaht,
    receiveQtyMilli,
    notes: typeof r.notes === 'string' ? r.notes.trim().slice(0, 300) : '',
    imageDataUrl: typeof r.imageDataUrl === 'string' && status === 'PENDING' ? r.imageDataUrl : null,
    draftImageFile:
      typeof r.draftImageFile === 'string' && status === 'PENDING' && /^[A-Za-z0-9._-]+$/.test(r.draftImageFile)
        ? r.draftImageFile
        : null,
    approvedImageUrl: typeof r.approvedImageUrl === 'string' ? r.approvedImageUrl : null,
    matchedUomPack,
    clientSubmissionKey: typeof r.clientSubmissionKey === 'string' ? r.clientSubmissionKey.trim().slice(0, 80) : null,
    lookupSource: sanitizeLookupSource(r.lookupSource),
    submittedByDeviceId: typeof r.submittedByDeviceId === 'string' ? r.submittedByDeviceId : '',
    submittedByDeviceName: typeof r.submittedByDeviceName === 'string' ? r.submittedByDeviceName : 'Staff Phone',
    submittedByStaffName: typeof r.submittedByStaffName === 'string' ? r.submittedByStaffName : 'Staff',
    status,
    createdAtIso: typeof r.createdAtIso === 'string' ? r.createdAtIso : nowIso,
    updatedAtIso: typeof r.updatedAtIso === 'string' ? r.updatedAtIso : nowIso,
    reviewedByUserId: typeof r.reviewedByUserId === 'string' ? r.reviewedByUserId : null,
    reviewedAtIso: typeof r.reviewedAtIso === 'string' ? r.reviewedAtIso : null,
    rejectionReason: typeof r.rejectionReason === 'string' ? r.rejectionReason : null,
    approvedVariantId: typeof r.approvedVariantId === 'string' ? r.approvedVariantId : null,
  };
}

export class StaffScannerStore {
  private readonly stateFilePath: string;
  private readonly masterFilePath: string;
  private readonly draftImagesDir: string;
  private readonly ephemeral: boolean;
  private readonly fetchFn: typeof fetch;

  private state: PersistedStaffScannerState;
  private masterMap = new Map<string, OfflineMasterCatalogEntryDto>();
  private readonly ephemeralDraftImages = new Map<string, { mime: 'image/jpeg' | 'image/png' | 'image/webp'; buf: Buffer }>();
  private readonly onlineLookupCache = new Map<
    string,
    { expiresAtMs: number; suggestion: BarcodeLookupSuggestionDto | null }
  >();
  private readonly offInFlight = new Map<string, Promise<OffQueryOutcome>>();
  private readonly offRequestTimestamps: number[] = [];
  private offConcurrentCount = 0;

  constructor(options: StaffScannerStoreOptions) {
    this.ephemeral = Boolean(options.ephemeral);
    this.stateFilePath = path.join(options.stateDir, 'staff-scanner-state.json');
    this.masterFilePath = path.join(options.stateDir, 'offline-master-catalog.json');
    this.draftImagesDir = path.join(options.stateDir, 'draft-images');
    this.fetchFn = options.fetchFn ?? fetch;

    this.state = {
      version: 1,
      config: { ...DEFAULT_STAFF_SCANNER_CONFIG },
      pairingCode: generatePairingCode(),
      devices: [],
      drafts: [],
    };

    if (!this.ephemeral) {
      this.loadFromDisk();
    }
  }

  private loadFromDisk(): void {
    try {
      if (fs.existsSync(this.stateFilePath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.stateFilePath, 'utf8')
        ) as Partial<PersistedStaffScannerState>;
        const validDevices = Array.isArray(parsed.devices)
          ? parsed.devices
              .map((d) => sanitizePersistedDevice(d))
              .filter((d): d is PersistedStaffDeviceRecord => d !== null)
          : [];
        const validDrafts = Array.isArray(parsed.drafts)
          ? parsed.drafts
              .map((d) => sanitizePersistedDraft(d))
              .filter((d): d is PersistedStaffProductDraftRecord => d !== null)
          : [];
        this.state = {
          version: 1,
          config: normalizeStaffScannerConfig(parsed.config),
          pairingCode:
            typeof parsed.pairingCode === 'string' && parsed.pairingCode.trim().length >= 6
              ? parsed.pairingCode.trim()
              : generatePairingCode(),
          devices: validDevices,
          drafts: validDrafts,
        };
      }
    } catch {
      // Keep clean defaults if file is missing or unreadable
    }

    try {
      if (fs.existsSync(this.masterFilePath)) {
        const entries = JSON.parse(
          fs.readFileSync(this.masterFilePath, 'utf8')
        ) as OfflineMasterCatalogEntryDto[];
        if (Array.isArray(entries)) {
          this.masterMap.clear();
          for (const e of entries) {
            const barcode = normalizeBarcodeKey(e?.barcode ?? '');
            if (barcode && e?.itemName) {
              this.masterMap.set(barcode.toUpperCase(), {
                barcode,
                itemName: String(e.itemName).trim().slice(0, 140),
                ...(e.unitName ? { unitName: String(e.unitName).trim().slice(0, 32) } : {}),
                ...(e.brand ? { brand: String(e.brand).trim().slice(0, 64) } : {}),
                ...(e.categoryHint ? { categoryHint: String(e.categoryHint).trim().slice(0, 64) } : {}),
              });
            }
          }
        }
      }
    } catch {
      // Ignore corrupt optional master dictionary
    }
  }

  private persistState(): void {
    if (this.ephemeral) return;
    atomicWriteJson(this.stateFilePath, this.state);
  }

  private persistMasterCatalog(): void {
    if (this.ephemeral) return;
    atomicWriteJson(this.masterFilePath, Array.from(this.masterMap.values()));
  }

  private savePendingDraftImage(
    draftId: string,
    decoded: { mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: 'jpg' | 'png' | 'webp'; buf: Buffer }
  ): string {
    const safeId = draftId.replace(/[^A-Za-z0-9_-]/g, '');
    const fileName = `${safeId}.${decoded.ext}`;
    if (this.ephemeral) {
      this.ephemeralDraftImages.set(draftId, { mime: decoded.mime, buf: decoded.buf });
      return fileName;
    }
    fs.mkdirSync(this.draftImagesDir, { recursive: true });
    const fullPath = path.join(this.draftImagesDir, fileName);
    const tmpPath = `${fullPath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.part`;
    try {
      fs.writeFileSync(tmpPath, decoded.buf);
      fs.renameSync(tmpPath, fullPath);
    } finally {
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {
        // ignore
      }
    }
    return fileName;
  }

  private cleanupDraftImage(draft: PersistedStaffProductDraftRecord): void {
    this.ephemeralDraftImages.delete(draft.draftId);
    if (draft.draftImageFile && !this.ephemeral) {
      try {
        const resolvedBase = path.resolve(this.draftImagesDir);
        const fullPath = path.resolve(resolvedBase, path.basename(draft.draftImageFile));
        if (fullPath.startsWith(`${resolvedBase}${path.sep}`) && fs.existsSync(fullPath)) {
          fs.unlinkSync(fullPath);
        }
      } catch {
        // Non-fatal cleanup error
      }
    }
    draft.draftImageFile = null;
    draft.imageDataUrl = null;
  }

  public readPendingDraftImage(
    draftId: string
  ): { mime: 'image/jpeg' | 'image/png' | 'image/webp'; buf: Buffer } | null {
    const draft = this.state.drafts.find((d) => d.draftId === draftId);
    if (!draft || draft.status !== 'PENDING') return null;

    const mem = this.ephemeralDraftImages.get(draftId);
    if (mem) return mem;

    if (draft.draftImageFile && !this.ephemeral) {
      const resolvedBase = path.resolve(this.draftImagesDir);
      const fullPath = path.resolve(resolvedBase, path.basename(draft.draftImageFile));
      if (fullPath.startsWith(`${resolvedBase}${path.sep}`) && fs.existsSync(fullPath)) {
        const ext = path.extname(fullPath).toLowerCase();
        const mime: 'image/jpeg' | 'image/png' | 'image/webp' =
          ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
        return { mime, buf: fs.readFileSync(fullPath) };
      }
    }

    if (draft.imageDataUrl) {
      try {
        const dec = decodeAndVerifyDraftImageDataUrl(draft.imageDataUrl);
        return { mime: dec.mime, buf: dec.buf };
      } catch {
        return null;
      }
    }
    return null;
  }

  public readPendingDraftImageDataUrl(draftId: string): string | null {
    const bin = this.readPendingDraftImage(draftId);
    if (!bin) return null;
    return `data:${bin.mime};base64,${bin.buf.toString('base64')}`;
  }

  private toPublicDraft(
    rec: PersistedStaffProductDraftRecord,
    imageUrlPrefix: '/api/staff-scanner/draft-image/' | '/staff-api/draft-image/' = '/api/staff-scanner/draft-image/',
    pendingBarcodeCounts?: ReadonlyMap<string, number>
  ): StaffProductDraftDto {
    const { draftImageFile, ...rest } = rec;
    const hasPendingImage =
      rec.status === 'PENDING' && Boolean(draftImageFile || rec.imageDataUrl || this.ephemeralDraftImages.has(rec.draftId));
    const normKey = normalizeBarcodeKey(rec.barcode).toUpperCase();
    const dupCount =
      rec.status === 'PENDING' && pendingBarcodeCounts ? (pendingBarcodeCounts.get(normKey) ?? 0) : 0;
    return {
      ...rest,
      imageDataUrl: rec.status === 'PENDING' && !draftImageFile ? rec.imageDataUrl : null,
      draftImageUrl: hasPendingImage ? `${imageUrlPrefix}${encodeURIComponent(rec.draftId)}` : null,
      ...(dupCount > 1 ? { duplicatePendingBarcode: true } : {}),
    };
  }

  private computePendingBarcodeCounts(): Map<string, number> {
    const counts = new Map<string, number>();
    for (const d of this.state.drafts) {
      if (d.status !== 'PENDING') continue;
      const key = normalizeBarcodeKey(d.barcode).toUpperCase();
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    return counts;
  }

  public getConfig(): StaffScannerConfigDto {
    return { ...this.state.config };
  }

  public updateConfig(patch: Partial<StaffScannerConfigDto>): StaffScannerConfigDto {
    this.state.config = normalizeStaffScannerConfig({
      ...this.state.config,
      ...patch,
    });
    this.persistState();
    return this.getConfig();
  }

  public getPairingCode(): string {
    return this.state.pairingCode;
  }

  public rotatePairingCode(): string {
    this.state.pairingCode = generatePairingCode();
    this.persistState();
    return this.state.pairingCode;
  }

  public listDevices(): StaffPairedDeviceDto[] {
    return this.state.devices.map(({ tokenHashHex: _ignored, ...pub }) => ({ ...pub }));
  }

  public getActiveDevicesCount(): number {
    return this.state.devices.filter((d) => !d.revoked).length;
  }

  public pairDevice(params: {
    pairingCode: string;
    deviceName: string;
  }): { device: StaffPairedDeviceDto; deviceToken: string } {
    const provided = String(params.pairingCode ?? '').trim().toUpperCase();
    const expected = this.state.pairingCode.toUpperCase();
    const providedBuf = Buffer.from(provided, 'utf8');
    const expectedBuf = Buffer.from(expected, 'utf8');
    const valid =
      providedBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(providedBuf, expectedBuf);
    if (!valid) {
      throw new Error('HTTP 401 Unauthorized: รหัสจับคู่มือถือไม่ถูกต้องหรือหมดอายุแล้ว กรุณาสแกน QR ใหม่จากหน้าจอ POS');
    }

    const cleanName = String(params.deviceName ?? '').trim().slice(0, 60) || 'Staff Phone';
    const rawToken = `stf_${crypto.randomBytes(24).toString('hex')}`;
    const nowIso = new Date().toISOString();
    const record: PersistedStaffDeviceRecord = {
      deviceId: `STF-DEV-${crypto.randomBytes(4).toString('hex').toUpperCase()}`,
      deviceName: cleanName,
      pairedAtIso: nowIso,
      lastSeenAtIso: nowIso,
      draftsSubmittedCount: 0,
      revoked: false,
      tokenHashHex: sha256Hex(rawToken),
    };

    this.state.devices.unshift(record);
    if (this.state.devices.length > 50) {
      // Evict revoked devices first so active paired phones are never dropped prematurely.
      const active = this.state.devices.filter((d) => !d.revoked);
      const revoked = this.state.devices.filter((d) => d.revoked);
      const keepActive = active.slice(0, 50);
      const keepRevoked = revoked.slice(0, Math.max(0, 50 - keepActive.length));
      this.state.devices = [...keepActive, ...keepRevoked];
    }
    this.persistState();

    const { tokenHashHex: _ignored, ...publicDevice } = record;
    return { device: publicDevice, deviceToken: rawToken };
  }

  public verifyDeviceToken(rawToken: string | null | undefined): StaffPairedDeviceDto | null {
    const clean = String(rawToken ?? '').trim();
    if (!clean) return null;
    const candidateHash = Buffer.from(sha256Hex(clean), 'hex');
    for (const dev of this.state.devices) {
      if (dev.revoked) continue;
      const storedHash = Buffer.from(dev.tokenHashHex, 'hex');
      if (storedHash.length === candidateHash.length && crypto.timingSafeEqual(storedHash, candidateHash)) {
        dev.lastSeenAtIso = new Date().toISOString();
        const { tokenHashHex: _ignored, ...pub } = dev;
        return { ...pub };
      }
    }
    return null;
  }

  public revokeDevice(deviceId: string): StaffPairedDeviceDto {
    const target = this.state.devices.find((d) => d.deviceId === deviceId);
    if (!target) {
      throw new Error(`HTTP 404 Not Found: ไม่พบอุปกรณ์ ${deviceId}`);
    }
    target.revoked = true;
    this.persistState();
    const { tokenHashHex: _ignored, ...pub } = target;
    return { ...pub };
  }

  // ============================================================================
  // Offline Master Catalog Dictionary (Tier 2)
  // ============================================================================

  public getMasterDictionaryCount(): number {
    return this.masterMap.size;
  }

  public importMasterCatalogCsv(csvText: string): { importedCount: number; totalCount: number } {
    const entries = parseMasterCatalogCsv(csvText);
    for (const entry of entries) {
      this.masterMap.set(normalizeBarcodeKey(entry.barcode).toUpperCase(), entry);
    }
    this.persistMasterCatalog();
    return {
      importedCount: entries.length,
      totalCount: this.masterMap.size,
    };
  }

  public clearMasterCatalog(): void {
    this.masterMap.clear();
    this.persistMasterCatalog();
  }

  // ============================================================================
  // 3-Tier Barcode Auto-Fill Lookup
  // ============================================================================

  public async lookupBarcode3Tier(params: {
    barcode: string;
    outletId: string;
    ipc: LocalIpcBridge;
    getProductImagesMap: () => Record<string, string>;
    locale?: LocaleCode | undefined;
  }): Promise<BarcodeLookupResultDto> {
    const cleanBarcode = normalizeBarcodeKey(params.barcode);
    if (!cleanBarcode) {
      return { barcode: '', tier: 'NOT_FOUND' };
    }
    const cleanKey = cleanBarcode.toUpperCase();

    // Tier 1a: Local Store Catalog (SQLite direct variant barcode or SKU, case-insensitive, profile-scoped)
    const activeProfile = params.ipc.getVerifiedBusinessProfileMode();
    const variants = params.ipc
      .listCatalogVariantsDetailed(params.outletId)
      .filter((v) => isServerVariantInProfile(v, activeProfile, 'WAREHOUSE'));
    const categories = params.ipc.listCategories();
    const catNameById = new Map(categories.map((c) => [c.id, c.name]));
    const imagesMap = params.getProductImagesMap();

    const matched = variants.find((v) => {
      const vb = normalizeBarcodeKey(v.barcode ?? '').toUpperCase();
      const vs = normalizeBarcodeKey(v.sku ?? '').toUpperCase();
      return (vb && vb === cleanKey) || (vs && vs === cleanKey);
    });

    if (matched) {
      const imgFile = imagesMap[matched.id] ?? null;
      return {
        barcode: cleanBarcode,
        tier: 'LOCAL_STORE',
        existingVariant: {
          id: matched.id,
          sku: matched.sku,
          barcode: matched.barcode ?? cleanBarcode,
          itemName: matched.itemName,
          categoryId: matched.categoryId ?? null,
          categoryName: matched.categoryId ? catNameById.get(matched.categoryId) ?? '' : '',
          unitName: matched.unitName,
          priceSatang: matched.priceSatang,
          costMicroBaht: matched.averageCostMicroBaht || matched.defaultPurchaseCostMicroBaht || 0,
          inStockMilli: matched.inStockMilli,
          imageUrl: imgFile ? `/staff-api/product-image/${encodeURIComponent(imgFile)}` : null,
        },
      };
    }

    // Tier 1b: Construction UOM Pack Barcode (`variant_uom_packs.barcode`) — strictly gated to CONSTRUCTION profile
    const uomPack =
      activeProfile === 'CONSTRUCTION' ? params.ipc.findUomPackByBarcode(cleanBarcode) : null;
    if (uomPack) {
      const parentVariant = variants.find((v) => v.id === uomPack.variantId);
      if (parentVariant) {
        const imgFile = imagesMap[parentVariant.id] ?? null;
        return {
          barcode: cleanBarcode,
          tier: 'LOCAL_STORE',
          existingVariant: {
            id: parentVariant.id,
            sku: parentVariant.sku,
            barcode: parentVariant.barcode ?? cleanBarcode,
            itemName: parentVariant.itemName,
            categoryId: parentVariant.categoryId ?? null,
            categoryName: parentVariant.categoryId ? catNameById.get(parentVariant.categoryId) ?? '' : '',
            unitName: parentVariant.unitName,
            priceSatang: parentVariant.priceSatang,
            costMicroBaht:
              parentVariant.averageCostMicroBaht || parentVariant.defaultPurchaseCostMicroBaht || 0,
            inStockMilli: parentVariant.inStockMilli,
            imageUrl: imgFile ? `/staff-api/product-image/${encodeURIComponent(imgFile)}` : null,
          },
          matchedUomPack: {
            id: uomPack.id,
            uomName: uomPack.uomName,
            conversionFactorMilli: uomPack.conversionFactorMilli,
            barcode: uomPack.barcode ?? cleanBarcode,
            retailPriceSatang: uomPack.retailPriceSatang,
          },
        };
      }
    }

    // Tier 2: Offline Master Dictionary (Imported CSV, case-insensitive)
    const masterHit = this.masterMap.get(cleanKey);
    if (masterHit) {
      return {
        barcode: cleanBarcode,
        tier: 'OFFLINE_MASTER',
        suggestion: {
          itemName: masterHit.itemName,
          ...(masterHit.brand ? { brand: masterHit.brand } : {}),
          ...(masterHit.unitName ? { unitName: masterHit.unitName } : {}),
          ...(masterHit.categoryHint ? { categoryHint: masterHit.categoryHint } : {}),
        },
      };
    }

    // Tier 3: Opt-In Online Open Food Facts API (ONLY if explicitly enabled by Owner)
    if (this.state.config.enableOnlineOpenFoodFactsLookup && /^\d{8,14}$/.test(cleanBarcode)) {
      const lookupLocale: LocaleCode = params.locale ?? 'th';
      const cacheKey = `${lookupLocale}:${cleanBarcode}`;
      const cached = this.onlineLookupCache.get(cacheKey);
      if (cached && cached.expiresAtMs > Date.now()) {
        if (cached.suggestion) {
          return {
            barcode: cleanBarcode,
            tier: 'OPEN_FOOD_FACTS',
            suggestion: cached.suggestion,
          };
        }
        return { barcode: cleanBarcode, tier: 'NOT_FOUND' };
      }

      const outcome = await this.queryOpenFoodFactsGuarded(cacheKey, cleanBarcode, lookupLocale);
      if (outcome.kind === 'FOUND') {
        this.putOnlineLookupCache(cacheKey, outcome.suggestion, 15 * 60 * 1000);
        return {
          barcode: cleanBarcode,
          tier: 'OPEN_FOOD_FACTS',
          suggestion: outcome.suggestion,
        };
      }
      if (outcome.kind === 'NOT_FOUND') {
        // Cache authoritative 404/not-found briefly; NEVER negative-cache TRANSIENT_ERROR.
        this.putOnlineLookupCache(cacheKey, null, 5 * 60 * 1000);
      }
    }

    return { barcode: cleanBarcode, tier: 'NOT_FOUND' };
  }

  private putOnlineLookupCache(
    cacheKey: string,
    suggestion: BarcodeLookupSuggestionDto | null,
    ttlMs: number
  ): void {
    this.onlineLookupCache.set(cacheKey, {
      expiresAtMs: Date.now() + ttlMs,
      suggestion,
    });
    if (this.onlineLookupCache.size > 300) {
      const oldestKey = this.onlineLookupCache.keys().next().value;
      if (oldestKey !== undefined) this.onlineLookupCache.delete(oldestKey);
    }
  }

  private async queryOpenFoodFactsGuarded(
    cacheKey: string,
    barcode: string,
    locale: LocaleCode
  ): Promise<OffQueryOutcome> {
    const existing = this.offInFlight.get(cacheKey);
    if (existing) {
      return existing;
    }

    const now = Date.now();
    while (this.offRequestTimestamps.length > 0 && now - this.offRequestTimestamps[0]! >= 60_000) {
      this.offRequestTimestamps.shift();
    }
    if (this.offRequestTimestamps.length >= 20 || this.offConcurrentCount >= 2) {
      return { kind: 'TRANSIENT_ERROR' };
    }

    this.offRequestTimestamps.push(now);
    this.offConcurrentCount += 1;
    const promise = this.queryOpenFoodFacts(barcode, locale).finally(() => {
      this.offConcurrentCount = Math.max(0, this.offConcurrentCount - 1);
      this.offInFlight.delete(cacheKey);
    });
    this.offInFlight.set(cacheKey, promise);
    return promise;
  }

  private async queryOpenFoodFacts(
    barcode: string,
    locale: LocaleCode = 'th'
  ): Promise<OffQueryOutcome> {
    try {
      const endpoint = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=product_name,product_name_th,brands,quantity,categories,image_front_small_url`;
      const res = await this.fetchFn(endpoint, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'RUBE-STOCK-POS/3.3.1 (Offline-First Store Scanner)',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (res.status === 404) return { kind: 'NOT_FOUND' };
      if (!res.ok) return { kind: 'TRANSIENT_ERROR' };
      const body = (await res.json()) as {
        status?: number;
        product?: {
          product_name_th?: string;
          product_name?: string;
          brands?: string;
          quantity?: string;
          categories?: string;
          image_front_small_url?: string;
        };
      };
      if (!body || body.status !== 1 || !body.product) return { kind: 'NOT_FOUND' };
      const p = body.product;
      const baseName = (p.product_name_th || p.product_name || '').trim();
      if (!baseName) return { kind: 'NOT_FOUND' };
      const brand = (p.brands || '').split(',')[0]?.trim() || '';
      const qty = (p.quantity || '').trim();
      const combinedName = [
        brand && !baseName.toLowerCase().includes(brand.toLowerCase()) ? brand : '',
        baseName,
        qty && !baseName.toLowerCase().includes(qty.toLowerCase()) ? qty : '',
      ]
        .filter(Boolean)
        .join(' ')
        .slice(0, 140);

      const categoryHint = (p.categories || '').split(',')[0]?.trim().slice(0, 64) || undefined;
      const unitName = inferUnitFromQuantityLabel(qty, locale);
      const imageUrl =
        typeof p.image_front_small_url === 'string' && p.image_front_small_url.startsWith('https://')
          ? p.image_front_small_url
          : undefined;

      return {
        kind: 'FOUND',
        suggestion: {
          itemName: combinedName,
          ...(brand ? { brand } : {}),
          ...(qty ? { quantityLabel: qty } : {}),
          ...(unitName ? { unitName } : {}),
          ...(categoryHint ? { categoryHint } : {}),
          ...(imageUrl ? { imageUrl } : {}),
        },
      };
    } catch {
      // Offline / DNS / timeout -> transient error (never negative-cached)
      return { kind: 'TRANSIENT_ERROR' };
    }
  }

  // ============================================================================
  // Draft Product Queue CRUD
  // ============================================================================

  public listDrafts(filter?: {
    status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
    deviceId?: string;
    imageUrlPrefix?: '/api/staff-scanner/draft-image/' | '/staff-api/draft-image/';
  }): StaffProductDraftDto[] {
    let rows = this.state.drafts;
    if (filter?.status && filter.status !== 'ALL') {
      rows = rows.filter((d) => d.status === filter.status);
    }
    if (filter?.deviceId) {
      rows = rows.filter((d) => d.submittedByDeviceId === filter.deviceId);
    }
    const counts = this.computePendingBarcodeCounts();
    const prefix = filter?.imageUrlPrefix ?? '/api/staff-scanner/draft-image/';
    return rows.map((d) => this.toPublicDraft(d, prefix, counts));
  }

  public getPendingDraftsCount(): number {
    return this.state.drafts.filter((d) => d.status === 'PENDING').length;
  }

  public getDraftById(
    draftId: string,
    imageUrlPrefix: '/api/staff-scanner/draft-image/' | '/staff-api/draft-image/' = '/api/staff-scanner/draft-image/'
  ): StaffProductDraftDto | null {
    const found = this.state.drafts.find((d) => d.draftId === draftId);
    if (!found) return null;
    return this.toPublicDraft(found, imageUrlPrefix, this.computePendingBarcodeCounts());
  }

  public submitDraft(
    device: StaffPairedDeviceDto,
    input: SubmitStaffDraftInput
  ): StaffProductDraftDto {
    const clientSubmissionKey = input.clientSubmissionKey
      ? String(input.clientSubmissionKey).trim().slice(0, 80)
      : null;
    if (clientSubmissionKey) {
      const existingByKey = this.state.drafts.find(
        (d) =>
          d.status === 'PENDING' &&
          d.submittedByDeviceId === device.deviceId &&
          d.clientSubmissionKey === clientSubmissionKey
      );
      if (existingByKey) {
        return this.toPublicDraft(existingByKey, '/staff-api/draft-image/', this.computePendingBarcodeCounts());
      }
    }

    if (this.getPendingDraftsCount() >= MAX_PENDING_DRAFTS) {
      throw new Error(
        `HTTP 429 Too Many Requests: คิวรายการร่างรออนุมัติเต็มแล้ว (สูงสุด ${MAX_PENDING_DRAFTS} รายการ) กรุณาให้แอดมินตรวจสอบก่อนส่งเพิ่ม`
      );
    }

    const barcode = normalizeBarcodeKey(input.barcode);
    const itemName = String(input.itemName ?? '').trim().slice(0, 140);
    const unitName = String(input.unitName ?? '').trim().slice(0, 32);
    const categoryId = input.categoryId ? String(input.categoryId).trim().slice(0, 64) : null;
    const categoryName = String(input.categoryName ?? '').trim().slice(0, 80);
    const notes = String(input.notes ?? '').trim().slice(0, 300);
    const submittedByStaffName =
      String(input.submittedByStaffName ?? '').trim().slice(0, 60) || device.deviceName;

    if (!barcode) {
      throw new Error('HTTP 400 Bad Request: กรุณาสแกนหรือกรอกรหัสบาร์โค้ดสินค้า');
    }
    if (!itemName) {
      throw new Error('HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า');
    }
    if (!unitName) {
      throw new Error('HTTP 400 Bad Request: กรุณาระบุหน่วยนับสินค้า');
    }
    if (!categoryId) {
      throw new Error('HTTP 400 Bad Request: กรุณาเลือกหมวดหมู่สินค้า');
    }
    if (input.validCategoryIds && input.validCategoryIds.size > 0 && !input.validCategoryIds.has(categoryId)) {
      throw new Error('HTTP 400 Bad Request: ไม่พบหมวดหมู่สินค้าที่เลือกในระบบ');
    }

    const mode: 'CREATE' | 'UPDATE' =
      input.mode === 'UPDATE' && input.existingVariantId ? 'UPDATE' : 'CREATE';
    const existingVariantId = mode === 'UPDATE' ? String(input.existingVariantId).trim() : null;

    const priceSatang = assertPositiveSafeInt(input.priceSatang, 'priceSatang');
    const costMicroBaht = assertNonNegativeSafeInt(input.costMicroBaht, 'costMicroBaht');
    // Allow 0 receive qty on UPDATE mode (metadata/price/photo updates without stock receipt); CREATE requires > 0.
    const receiveQtyMilli =
      mode === 'UPDATE'
        ? assertNonNegativeSafeInt(input.receiveQtyMilli, 'receiveQtyMilli')
        : assertPositiveSafeInt(input.receiveQtyMilli, 'receiveQtyMilli');

    let decodedPhoto: ReturnType<typeof decodeAndVerifyDraftImageDataUrl> | null = null;
    if (input.imageDataUrl !== undefined && input.imageDataUrl !== null && input.imageDataUrl !== '') {
      decodedPhoto = decodeAndVerifyDraftImageDataUrl(String(input.imageDataUrl));
    }

    if (mode === 'CREATE' && !decodedPhoto) {
      throw new Error('HTTP 400 Bad Request: กรุณาถ่ายรูปหรือเลือกรูปสินค้าก่อนส่งรายการร่าง');
    }

    let matchedUomPack: StaffDraftMatchedUomPackDto | null = null;
    if (
      mode === 'UPDATE' &&
      input.matchedUomPack &&
      typeof input.matchedUomPack.id === 'string' &&
      input.matchedUomPack.id.trim() &&
      typeof input.matchedUomPack.uomName === 'string' &&
      input.matchedUomPack.uomName.trim() &&
      Number.isSafeInteger(input.matchedUomPack.conversionFactorMilli) &&
      input.matchedUomPack.conversionFactorMilli > 0
    ) {
      matchedUomPack = {
        id: input.matchedUomPack.id.trim(),
        uomName: input.matchedUomPack.uomName.trim().slice(0, 32),
        conversionFactorMilli: input.matchedUomPack.conversionFactorMilli,
        barcode: normalizeBarcodeKey(input.matchedUomPack.barcode || barcode),
        ...(input.matchedUomPack.retailPriceSatang !== undefined &&
        Number.isSafeInteger(input.matchedUomPack.retailPriceSatang) &&
        input.matchedUomPack.retailPriceSatang >= 0
          ? { retailPriceSatang: input.matchedUomPack.retailPriceSatang }
          : {}),
      };
    }

    const rawSku = String(input.sku ?? '').trim().slice(0, 64);
    const sku = rawSku || `SKU-${barcode.replace(/[^A-Za-z0-9]/g, '').slice(-10) || Date.now()}`;
    const nowIso = new Date().toISOString();
    const draftId = `DRF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    let draftImageFile: string | null = null;
    if (decodedPhoto) {
      draftImageFile = this.savePendingDraftImage(draftId, decodedPhoto);
    }

    const draft: PersistedStaffProductDraftRecord = {
      draftId,
      outletId: (input.outletId || 'OUTLET-HQ').trim(),
      mode,
      existingVariantId,
      barcode,
      sku,
      itemName,
      categoryId,
      categoryName,
      unitName,
      priceSatang,
      costMicroBaht,
      receiveQtyMilli,
      notes,
      imageDataUrl: null,
      draftImageFile,
      matchedUomPack,
      clientSubmissionKey,
      lookupSource: sanitizeLookupSource(input.lookupSource),
      submittedByDeviceId: device.deviceId,
      submittedByDeviceName: device.deviceName,
      submittedByStaffName,
      status: 'PENDING',
      createdAtIso: nowIso,
      updatedAtIso: nowIso,
      reviewedByUserId: null,
      reviewedAtIso: null,
      rejectionReason: null,
      approvedVariantId: null,
    };

    this.state.drafts.unshift(draft);
    if (this.state.drafts.length > MAX_STORED_DRAFTS) {
      const pending = this.state.drafts.filter((d) => d.status === 'PENDING');
      const reviewed = this.state.drafts
        .filter((d) => d.status !== 'PENDING')
        .slice(0, Math.max(50, MAX_STORED_DRAFTS - pending.length));
      this.state.drafts = [...pending, ...reviewed];
    }

    const devRec = this.state.devices.find((d) => d.deviceId === device.deviceId);
    if (devRec) {
      devRec.draftsSubmittedCount += 1;
      devRec.lastSeenAtIso = nowIso;
    }
    this.persistState();
    return this.toPublicDraft(draft, '/staff-api/draft-image/', this.computePendingBarcodeCounts());
  }

  public markDraftApproved(
    draftId: string,
    params: {
      reviewedByUserId: string;
      approvedVariantId: string;
      approvedImageUrl?: string | null | undefined;
      patch?: Partial<
        Pick<
          StaffProductDraftDto,
          'outletId' | 'itemName' | 'sku' | 'categoryId' | 'categoryName' | 'unitName' | 'priceSatang' | 'costMicroBaht' | 'receiveQtyMilli' | 'notes'
        >
      >;
    }
  ): StaffProductDraftDto {
    const draft = this.state.drafts.find((d) => d.draftId === draftId);
    if (!draft) {
      throw new Error(`HTTP 404 Not Found: ไม่พบรายการร่าง ${draftId}`);
    }
    if (draft.status !== 'PENDING') {
      throw new Error('HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว');
    }
    const nowIso = new Date().toISOString();
    if (params.patch) {
      Object.assign(draft, params.patch);
    }
    draft.status = 'APPROVED';
    draft.reviewedByUserId = params.reviewedByUserId;
    draft.reviewedAtIso = nowIso;
    draft.approvedVariantId = params.approvedVariantId;
    this.cleanupDraftImage(draft);
    if (params.approvedImageUrl !== undefined) {
      draft.approvedImageUrl = params.approvedImageUrl;
    }
    draft.updatedAtIso = nowIso;
    this.persistState();
    return this.toPublicDraft(draft, '/api/staff-scanner/draft-image/');
  }

  public markDraftRejected(
    draftId: string,
    params: { reviewedByUserId: string; reason?: string }
  ): StaffProductDraftDto {
    const draft = this.state.drafts.find((d) => d.draftId === draftId);
    if (!draft) {
      throw new Error(`HTTP 404 Not Found: ไม่พบรายการร่าง ${draftId}`);
    }
    if (draft.status !== 'PENDING') {
      throw new Error('HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว');
    }
    const nowIso = new Date().toISOString();
    draft.status = 'REJECTED';
    draft.reviewedByUserId = params.reviewedByUserId;
    draft.reviewedAtIso = nowIso;
    draft.rejectionReason = String(params.reason ?? '').trim().slice(0, 240) || null;
    this.cleanupDraftImage(draft);
    draft.updatedAtIso = nowIso;
    this.persistState();
    return this.toPublicDraft(draft, '/api/staff-scanner/draft-image/');
  }

  public deleteDraft(draftId: string): boolean {
    const target = this.state.drafts.find((d) => d.draftId === draftId);
    if (!target) return false;
    this.cleanupDraftImage(target);
    this.state.drafts = this.state.drafts.filter((d) => d.draftId !== draftId);
    this.persistState();
    return true;
  }
}
