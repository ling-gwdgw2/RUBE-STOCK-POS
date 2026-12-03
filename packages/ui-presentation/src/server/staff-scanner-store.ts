/**
 * RUBE-STOCK-POS v3.1.1 Staff Mobile Scanner State Store & 3-Tier Barcode Auto-Fill (`staff-scanner-store.ts`)
 *
 * Persistence:
 * - Atomic JSON files adjacent to the SQLite DB (`staff-scanner-state.json`, `offline-master-catalog.json`)
 *   so `0001_initial_v3_1_schema.sql` (34 tables, 4 immutable audit triggers) remains 100% locked & untouched.
 * - Device tokens are stored ONLY as SHA-256 hashes (compared via timingSafeEqual).
 *
 * 3-Tier Barcode Auto-Fill:
 * 1. Local Store SQLite Catalog (exact barcode / normalized barcode / SKU) -> mode='UPDATE'
 * 2. Offline Master Dictionary (imported CSV / offline pack, O(1) Map lookup) -> mode='CREATE'
 * 3. Opt-In Online Open Food Facts API (ONLY when `enableOnlineOpenFoodFactsLookup === true`)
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
  type StaffPairedDeviceDto,
  type StaffProductDraftDto,
  type StaffScannerConfigDto,
} from '../../../shared-contracts/src/staff-scanner.ts';

interface PersistedStaffDeviceRecord extends StaffPairedDeviceDto {
  tokenHashHex: string;
}

interface PersistedStaffScannerState {
  version: 1;
  config: StaffScannerConfigDto;
  pairingCode: string;
  devices: PersistedStaffDeviceRecord[];
  drafts: StaffProductDraftDto[];
}

export interface SubmitStaffDraftInput {
  outletId: string;
  mode?: 'CREATE' | 'UPDATE' | undefined;
  existingVariantId?: string | null | undefined;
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
}

export interface StaffScannerStoreOptions {
  stateDir: string;
  ephemeral?: boolean | undefined;
  /** Optional custom fetch implementation for deterministic unit/E2E tests. */
  fetchFn?: typeof fetch | undefined;
}

const MAX_DATA_URL_LENGTH = 2_000_000; // ~1.4 MB binary image after base64 overhead
const VALID_IMAGE_DATA_URL_RE = /^data:image\/(jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=]+$/i;
const MAX_STORED_DRAFTS = 400;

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
  const tmpPath = `${filePath}.part`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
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

export class StaffScannerStore {
  private readonly stateFilePath: string;
  private readonly masterFilePath: string;
  private readonly ephemeral: boolean;
  private readonly fetchFn: typeof fetch;

  private state: PersistedStaffScannerState;
  private masterMap = new Map<string, OfflineMasterCatalogEntryDto>();
  private readonly onlineLookupCache = new Map<
    string,
    { expiresAtMs: number; suggestion: BarcodeLookupSuggestionDto | null }
  >();

  constructor(options: StaffScannerStoreOptions) {
    this.ephemeral = Boolean(options.ephemeral);
    this.stateFilePath = path.join(options.stateDir, 'staff-scanner-state.json');
    this.masterFilePath = path.join(options.stateDir, 'offline-master-catalog.json');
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
        this.state = {
          version: 1,
          config: normalizeStaffScannerConfig(parsed.config),
          pairingCode:
            typeof parsed.pairingCode === 'string' && parsed.pairingCode.trim().length >= 6
              ? parsed.pairingCode.trim()
              : generatePairingCode(),
          devices: Array.isArray(parsed.devices) ? parsed.devices : [],
          drafts: Array.isArray(parsed.drafts) ? parsed.drafts : [],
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
            const key = normalizeBarcodeKey(e?.barcode ?? '');
            if (key && e?.itemName) {
              this.masterMap.set(key, {
                barcode: key,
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
    try {
      atomicWriteJson(this.stateFilePath, this.state);
    } catch {
      // Non-fatal in read-only test sandboxes
    }
  }

  private persistMasterCatalog(): void {
    if (this.ephemeral) return;
    try {
      atomicWriteJson(this.masterFilePath, Array.from(this.masterMap.values()));
    } catch {
      // Non-fatal
    }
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
      this.state.devices = this.state.devices.slice(0, 50);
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
      this.masterMap.set(entry.barcode, entry);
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

    // Tier 1: Local Store Catalog (SQLite)
    const variants = params.ipc.listCatalogVariantsDetailed(params.outletId);
    const categories = params.ipc.listCategories();
    const catNameById = new Map(categories.map((c) => [c.id, c.name]));
    const imagesMap = params.getProductImagesMap();

    const matched = variants.find((v) => {
      const vb = normalizeBarcodeKey(v.barcode ?? '');
      const vs = normalizeBarcodeKey(v.sku ?? '');
      return (vb && vb === cleanBarcode) || (vs && vs.toUpperCase() === cleanBarcode.toUpperCase());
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
          costMicroBaht: matched.defaultPurchaseCostMicroBaht ?? 0,
          inStockMilli: matched.inStockMilli,
          imageUrl: imgFile ? `/staff-api/product-image/${encodeURIComponent(imgFile)}` : null,
        },
      };
    }

    // Tier 2: Offline Master Dictionary (Imported CSV)
    const masterHit = this.masterMap.get(cleanBarcode);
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

      const suggestion = await this.queryOpenFoodFacts(cleanBarcode, lookupLocale);
      this.onlineLookupCache.set(cacheKey, {
        expiresAtMs: Date.now() + 15 * 60 * 1000,
        suggestion,
      });
      if (this.onlineLookupCache.size > 300) {
        const oldestKey = this.onlineLookupCache.keys().next().value;
        if (oldestKey !== undefined) this.onlineLookupCache.delete(oldestKey);
      }

      if (suggestion) {
        return {
          barcode: cleanBarcode,
          tier: 'OPEN_FOOD_FACTS',
          suggestion,
        };
      }
    }

    return { barcode: cleanBarcode, tier: 'NOT_FOUND' };
  }

  private async queryOpenFoodFacts(
    barcode: string,
    locale: LocaleCode = 'th'
  ): Promise<BarcodeLookupSuggestionDto | null> {
    try {
      const endpoint = `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=product_name,product_name_th,brands,quantity,categories,image_front_small_url`;
      const res = await this.fetchFn(endpoint, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          'User-Agent': 'RUBE-STOCK-POS/3.3.0 (Offline-First Store Scanner)',
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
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
      if (!body || body.status !== 1 || !body.product) return null;
      const p = body.product;
      const baseName = (p.product_name_th || p.product_name || '').trim();
      if (!baseName) return null;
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
        itemName: combinedName,
        ...(brand ? { brand } : {}),
        ...(qty ? { quantityLabel: qty } : {}),
        ...(unitName ? { unitName } : {}),
        ...(categoryHint ? { categoryHint } : {}),
        ...(imageUrl ? { imageUrl } : {}),
      };
    } catch {
      // Offline / DNS / timeout -> degrade cleanly without interrupting store workflow
      return null;
    }
  }

  // ============================================================================
  // Draft Product Queue CRUD
  // ============================================================================

  public listDrafts(filter?: {
    status?: 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
    deviceId?: string;
  }): StaffProductDraftDto[] {
    let rows = this.state.drafts;
    if (filter?.status && filter.status !== 'ALL') {
      rows = rows.filter((d) => d.status === filter.status);
    }
    if (filter?.deviceId) {
      rows = rows.filter((d) => d.submittedByDeviceId === filter.deviceId);
    }
    return rows.map((d) => ({ ...d }));
  }

  public getPendingDraftsCount(): number {
    return this.state.drafts.filter((d) => d.status === 'PENDING').length;
  }

  public getDraftById(draftId: string): StaffProductDraftDto | null {
    const found = this.state.drafts.find((d) => d.draftId === draftId);
    return found ? { ...found } : null;
  }

  public submitDraft(
    device: StaffPairedDeviceDto,
    input: SubmitStaffDraftInput
  ): StaffProductDraftDto {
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

    const priceSatang = assertPositiveSafeInt(input.priceSatang, 'priceSatang');
    const costMicroBaht = assertNonNegativeSafeInt(input.costMicroBaht, 'costMicroBaht');
    const receiveQtyMilli = assertPositiveSafeInt(input.receiveQtyMilli, 'receiveQtyMilli');

    const mode: 'CREATE' | 'UPDATE' =
      input.mode === 'UPDATE' && input.existingVariantId ? 'UPDATE' : 'CREATE';
    const existingVariantId = mode === 'UPDATE' ? String(input.existingVariantId).trim() : null;

    let cleanImageDataUrl: string | null = null;
    if (input.imageDataUrl !== undefined && input.imageDataUrl !== null && input.imageDataUrl !== '') {
      const rawUrl = String(input.imageDataUrl).trim();
      if (rawUrl.length > MAX_DATA_URL_LENGTH) {
        throw new Error('HTTP 413 Payload Too Large: รูปภาพสินค้ามีขนาดใหญ่เกินไป (สูงสุด 1.4 MB)');
      }
      if (!VALID_IMAGE_DATA_URL_RE.test(rawUrl)) {
        throw new Error('HTTP 400 Bad Request: รูปภาพต้องเป็นไฟล์ JPEG, PNG หรือ WebP เท่านั้น');
      }
      cleanImageDataUrl = rawUrl;
    }

    if (mode === 'CREATE' && !cleanImageDataUrl) {
      throw new Error('HTTP 400 Bad Request: กรุณาถ่ายรูปหรือเลือกรูปสินค้าก่อนส่งรายการร่าง');
    }

    const rawSku = String(input.sku ?? '').trim().slice(0, 64);
    const sku = rawSku || `SKU-${barcode.replace(/[^A-Za-z0-9]/g, '').slice(-10) || Date.now()}`;
    const nowIso = new Date().toISOString();
    const draft: StaffProductDraftDto = {
      draftId: `DRF-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`,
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
      imageDataUrl: cleanImageDataUrl,
      lookupSource: input.lookupSource ?? 'MANUAL',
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
      // Keep all PENDING drafts first, trim oldest reviewed drafts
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
    return { ...draft };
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
          'itemName' | 'sku' | 'categoryId' | 'categoryName' | 'unitName' | 'priceSatang' | 'costMicroBaht' | 'receiveQtyMilli' | 'notes'
        >
      >;
    }
  ): StaffProductDraftDto {
    const draft = this.state.drafts.find((d) => d.draftId === draftId);
    if (!draft) {
      throw new Error(`HTTP 404 Not Found: ไม่พบรายการร่าง ${draftId}`);
    }
    const nowIso = new Date().toISOString();
    if (params.patch) {
      Object.assign(draft, params.patch);
    }
    draft.status = 'APPROVED';
    draft.reviewedByUserId = params.reviewedByUserId;
    draft.reviewedAtIso = nowIso;
    draft.approvedVariantId = params.approvedVariantId;
    // Strip heavy inline base64 payload once reviewed so state JSON & 8s polling stay lightweight.
    draft.imageDataUrl = null;
    if (params.approvedImageUrl !== undefined) {
      draft.approvedImageUrl = params.approvedImageUrl;
    }
    draft.updatedAtIso = nowIso;
    this.persistState();
    return { ...draft };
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
    // Free inline base64 photo memory/disk footprint once rejected.
    draft.imageDataUrl = null;
    draft.updatedAtIso = nowIso;
    this.persistState();
    return { ...draft };
  }

  public deleteDraft(draftId: string): boolean {
    const before = this.state.drafts.length;
    this.state.drafts = this.state.drafts.filter((d) => d.draftId !== draftId);
    if (this.state.drafts.length !== before) {
      this.persistState();
      return true;
    }
    return false;
  }
}
