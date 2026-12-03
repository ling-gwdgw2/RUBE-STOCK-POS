/**
 * RUBE-STOCK-POS v3.1 Cloud Companion (Owner PWA + FCM) & Ed25519 Auto-Update Shared Contracts
 *
 * Security & Design Invariants:
 * 1. Isomorphic pure TypeScript (zero `node:*` imports, safe for POS server, POS browser UI,
 *    Firebase Functions, and Owner Companion PWA).
 * 2. Opt-In & Air-Gapped Safe by Default (`enabled = false`, `autoUpdateEnabled = false`).
 * 3. Outbound-Only & Read-Only Cloud model: POS only pushes sanitized summaries/alerts and never
 *    accepts remote SQLite mutations or transmits PINs, Wi-Fi secrets, Recovery Keys, or full DBs.
 * 4. Integer Fixed-Point Math Only (`Satang` / `MilliUnit`, zero `parseFloat`).
 */

export const CURRENT_RUBE_POS_VERSION = '3.2.0';

export type CloudOutboxEventType =
  | 'VOID_ORDER'
  | 'SHIFT_CLOSED'
  | 'LOW_STOCK'
  | 'UPS_POWER_ALERT'
  | 'DAILY_SUMMARY_SNAPSHOT'
  | 'TEST_ALERT';

export type CloudOutboxStatus = 'PENDING' | 'DELIVERED' | 'FAILED_PERMANENT';

export interface CloudAlertTogglesDto {
  voidOrder: boolean;
  shiftClosed: boolean;
  lowStock: boolean;
  upsPowerAlert: boolean;
}

export interface CloudCompanionConfigDto {
  /** Strictly false by default so air-gapped POS installations emit 0 outbound requests. */
  enabled: boolean;
  /** Outbound HTTPS endpoint base URL for Cloud Companion API (e.g. https://rubepos.com/api/cloud). */
  apiBaseUrl: string;
  /** Public Web Portal base URL used to compose QR Pairing links (e.g. https://rubepos.com). */
  webPortalBaseUrl: string;
  linkedStoreId: string;
  linkedTerminalId: string;
  linkedOwnerLabel: string;
  linkedAtIso: string | null;
  /** Outbox worker polling interval in seconds (clamped 5..300). */
  syncIntervalSeconds: number;
  alertToggles: CloudAlertTogglesDto;
  /** Strictly false by default (Opt-In auto-update checks). */
  autoUpdateEnabled: boolean;
  /** Signed release manifest URL (e.g. https://rubepos.com/releases/latest.json). */
  releaseFeedUrl: string;
  /** Explicit HTTPS host allowlist for installer downloads (anti-SSRF / redirect protection). */
  allowedDownloadHosts: string[];
  lastCheckedUpdateAtIso: string | null;
  lastDeliveredAtIso: string | null;
  lastSyncError: string | null;
}

export interface CloudCompanionStatusDto {
  config: CloudCompanionConfigDto;
  /** Boolean indicator only — raw terminalDeviceToken is NEVER returned to UI or logs. */
  hasTerminalToken: boolean;
  pendingOutboxCount: number;
  deliveredOutboxCount: number;
  failedOutboxCount: number;
  workerRunning: boolean;
  pausedByUpsLowBattery: boolean;
  currentAppVersion: string;
}

export interface CloudOutboxRecordDto {
  id: string;
  idempotencyKey: string;
  eventType: CloudOutboxEventType;
  outletId: string;
  payloadJson: string;
  status: CloudOutboxStatus;
  attempts: number;
  nextRetryAtIso: string;
  lastError: string | null;
  createdAtIso: string;
  deliveredAtIso: string | null;
}

export interface CloudPaymentBreakdownEntryDto {
  method: string;
  amountSatang: number;
}

export interface CloudVoidOrderPayloadDto {
  outletId: string;
  storeName: string;
  salesOrderId: string;
  receiptNumber: string;
  totalSatang: number;
  currencyCode: string;
  voidReason: string;
  voidedByName: string;
  voidedAtIso: string;
}

export interface CloudShiftClosedPayloadDto {
  outletId: string;
  storeName: string;
  shiftId: string;
  shiftNumber: string;
  closedByName: string;
  closedAtIso: string;
  currencyCode: string;
  grossSalesSatang: number;
  netSalesSatang: number;
  totalVoidSatang: number;
  transactionCount: number;
  voidCount: number;
  expectedCashSatang: number;
  countedCashSatang: number;
  cashVarianceSatang: number;
  paymentBreakdown: CloudPaymentBreakdownEntryDto[];
}

export interface CloudLowStockItemDto {
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  unitName: string;
  inStockMilli: number;
  lowStockThresholdMilli: number;
}

export interface CloudLowStockPayloadDto {
  outletId: string;
  storeName: string;
  items: CloudLowStockItemDto[];
  checkedAtIso: string;
}

export interface CloudUpsPowerAlertPayloadDto {
  outletId: string;
  storeName: string;
  protectionState: string;
  acPresent: boolean;
  batteryChargePercent: number;
  estimatedRuntimeSeconds: number;
  walCheckpointFlushed: boolean;
  occurredAtIso: string;
}

export interface CloudDailySummarySnapshotPayloadDto {
  outletId: string;
  storeName: string;
  businessDateYmd: string;
  currencyCode: string;
  countryCode: string;
  profile: string;
  grossSalesSatang: number;
  netSalesSatang: number;
  totalTaxSatang: number;
  totalDiscountSatang: number;
  totalVoidSatang: number;
  completedOrderCount: number;
  voidOrderCount: number;
  activeShiftNumber: string | null;
  lowStockCount: number;
  paymentBreakdown: CloudPaymentBreakdownEntryDto[];
  snapshotAtIso: string;
}

export interface CloudTestAlertPayloadDto {
  outletId: string;
  storeName: string;
  requestedByName: string;
  sentAtIso: string;
}

export type CloudOutboxEventPayloadDto =
  | CloudVoidOrderPayloadDto
  | CloudShiftClosedPayloadDto
  | CloudLowStockPayloadDto
  | CloudUpsPowerAlertPayloadDto
  | CloudDailySummarySnapshotPayloadDto
  | CloudTestAlertPayloadDto;

export interface CloudPairingStartResponseDto {
  code6: string;
  qrPayloadUrl: string;
  expiresAtIso: string;
  pollIntervalMs: number;
}

export interface CloudPairingPollResponseDto {
  status: 'PENDING' | 'CLAIMED' | 'EXPIRED';
  linkedStoreId?: string;
  linkedTerminalId?: string;
  linkedOwnerLabel?: string;
}

export interface SignedReleaseNotesDto {
  lo: string;
  th: string;
  en: string;
}

export interface UnsignedReleaseManifestDto {
  product: 'RUBE-STOCK-POS';
  version: string;
  downloadUrl: string;
  sha256Hex: string;
  sizeBytes: number;
  minSchemaVersion: number;
  releaseNotes: SignedReleaseNotesDto;
  publishedAtIso: string;
  keyId: string;
}

export interface SignedReleaseManifestDto extends UnsignedReleaseManifestDto {
  ed25519SignatureBase64: string;
}

export interface AutoUpdateCheckResultDto {
  currentVersion: string;
  updateAvailable: boolean;
  verifiedSignature: boolean;
  manifest: SignedReleaseManifestDto | null;
  checkedAtIso: string;
  rejectedReason?: string;
}

export interface AutoUpdateApplyResultDto {
  ok: true;
  targetVersion: string;
  downloadedInstallerPath: string;
  verifiedSha256Hex: string;
  preUpdateBackupPath: string;
  installerLaunched: boolean;
  dryRun: boolean;
}

export const DEFAULT_ALLOWED_DOWNLOAD_HOSTS: ReadonlyArray<string> = [
  'rubepos.com',
  'www.rubepos.com',
  'rube-pos-app.web.app',
  'rube-pos-app.firebaseapp.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'firebasestorage.googleapis.com',
  'storage.googleapis.com',
];

export const DEFAULT_CLOUD_ALERT_TOGGLES: CloudAlertTogglesDto = {
  voidOrder: true,
  shiftClosed: true,
  lowStock: true,
  upsPowerAlert: true,
};

export const DEFAULT_CLOUD_COMPANION_CONFIG: CloudCompanionConfigDto = {
  enabled: false,
  apiBaseUrl: 'https://asia-southeast1-rube-pos-app.cloudfunctions.net',
  webPortalBaseUrl: 'https://rube-pos-app.firebaseapp.com',
  linkedStoreId: '',
  linkedTerminalId: '',
  linkedOwnerLabel: '',
  linkedAtIso: null,
  syncIntervalSeconds: 30,
  alertToggles: { ...DEFAULT_CLOUD_ALERT_TOGGLES },
  autoUpdateEnabled: false,
  releaseFeedUrl: 'https://rube-pos-app.firebaseapp.com/releases/latest.json',
  allowedDownloadHosts: [...DEFAULT_ALLOWED_DOWNLOAD_HOSTS],
  lastCheckedUpdateAtIso: null,
  lastDeliveredAtIso: null,
  lastSyncError: null,
};

function sanitizeUrlBase(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.trim().replace(/\/+$/, '');
}

function sanitizeOptionalIso(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function normalizeCloudCompanionConfig(
  raw: Partial<CloudCompanionConfigDto> | null | undefined
): CloudCompanionConfigDto {
  const input = raw ?? {};
  const rawInterval = Number(input.syncIntervalSeconds);
  const syncIntervalSeconds = Number.isInteger(rawInterval)
    ? Math.max(5, Math.min(300, rawInterval))
    : DEFAULT_CLOUD_COMPANION_CONFIG.syncIntervalSeconds;

  const rawHosts = Array.isArray(input.allowedDownloadHosts)
    ? input.allowedDownloadHosts
        .map((h) => String(h ?? '').trim().toLowerCase())
        .filter((h) => h.length > 0)
    : [];

  const allowedDownloadHosts =
    rawHosts.length > 0
      ? Array.from(new Set(rawHosts))
      : [...DEFAULT_ALLOWED_DOWNLOAD_HOSTS];

  const togglesInput = input.alertToggles ?? DEFAULT_CLOUD_ALERT_TOGGLES;

  return {
    enabled: input.enabled === true,
    apiBaseUrl: sanitizeUrlBase(input.apiBaseUrl),
    webPortalBaseUrl: sanitizeUrlBase(input.webPortalBaseUrl),
    linkedStoreId: typeof input.linkedStoreId === 'string' ? input.linkedStoreId.trim() : '',
    linkedTerminalId:
      typeof input.linkedTerminalId === 'string' ? input.linkedTerminalId.trim() : '',
    linkedOwnerLabel:
      typeof input.linkedOwnerLabel === 'string' ? input.linkedOwnerLabel.trim() : '',
    linkedAtIso: sanitizeOptionalIso(input.linkedAtIso),
    syncIntervalSeconds,
    alertToggles: {
      voidOrder: togglesInput.voidOrder !== false,
      shiftClosed: togglesInput.shiftClosed !== false,
      lowStock: togglesInput.lowStock !== false,
      upsPowerAlert: togglesInput.upsPowerAlert !== false,
    },
    autoUpdateEnabled: input.autoUpdateEnabled === true,
    releaseFeedUrl: typeof input.releaseFeedUrl === 'string' ? input.releaseFeedUrl.trim() : '',
    allowedDownloadHosts,
    lastCheckedUpdateAtIso: sanitizeOptionalIso(input.lastCheckedUpdateAtIso),
    lastDeliveredAtIso: sanitizeOptionalIso(input.lastDeliveredAtIso),
    lastSyncError:
      typeof input.lastSyncError === 'string' && input.lastSyncError.trim().length > 0
        ? input.lastSyncError.trim().slice(0, 400)
        : null,
  };
}

/**
 * Parses a strict semantic version triplet (`major.minor.patch`, optional leading `v`).
 * Uses strict integer validation (zero `parseFloat`).
 */
export function parseSemverTriplet(version: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (
    !Number.isSafeInteger(major) ||
    !Number.isSafeInteger(minor) ||
    !Number.isSafeInteger(patch)
  ) {
    return null;
  }
  return [major, minor, patch];
}

/**
 * Compares two strict semver triplets. Returns -1 if a < b, 0 if a === b, 1 if a > b.
 * Throws if either version string is malformed.
 */
export function compareSemver(a: string, b: string): -1 | 0 | 1 {
  const pa = parseSemverTriplet(a);
  const pb = parseSemverTriplet(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semantic version comparison: "${a}" vs "${b}"`);
  }
  for (let i = 0; i < 3; i++) {
    if (pa[i]! < pb[i]!) return -1;
    if (pa[i]! > pb[i]!) return 1;
  }
  return 0;
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const sortedKeys = Object.keys(record).sort();
    const out: Record<string, unknown> = {};
    for (const key of sortedKeys) {
      if (record[key] !== undefined) {
        out[key] = canonicalizeJsonValue(record[key]);
      }
    }
    return out;
  }
  return value;
}

/**
 * Produces deterministic UTF-8 canonical JSON for Ed25519 signing and verification.
 * Excludes `ed25519SignatureBase64` so the signature covers every security-relevant manifest field.
 */
export function canonicalizeReleaseManifestForSigning(
  manifest: UnsignedReleaseManifestDto | SignedReleaseManifestDto
): string {
  const unsigned: UnsignedReleaseManifestDto = {
    product: manifest.product,
    version: manifest.version,
    downloadUrl: manifest.downloadUrl,
    sha256Hex: manifest.sha256Hex.toLowerCase(),
    sizeBytes: manifest.sizeBytes,
    minSchemaVersion: manifest.minSchemaVersion,
    releaseNotes: {
      lo: manifest.releaseNotes.lo,
      th: manifest.releaseNotes.th,
      en: manifest.releaseNotes.en,
    },
    publishedAtIso: manifest.publishedAtIso,
    keyId: manifest.keyId,
  };
  return JSON.stringify(canonicalizeJsonValue(unsigned));
}

/**
 * Validates that an outbound URL uses HTTPS and targets an explicitly allowlisted host
 * (with optional loopback exception strictly for local emulator / automated integration tests).
 */
export function isAllowedHttpsDownloadUrl(
  urlStr: string,
  allowedHosts: ReadonlyArray<string>,
  allowLocalLoopbackForTest = false
): { ok: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, reason: 'MALFORMED_URL' };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL_CREDENTIALS_FORBIDDEN' };
  }

  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';

  if (parsed.protocol !== 'https:') {
    if (!(allowLocalLoopbackForTest && parsed.protocol === 'http:' && isLoopback)) {
      return { ok: false, reason: 'HTTPS_REQUIRED' };
    }
  }

  if (allowLocalLoopbackForTest && isLoopback) {
    return { ok: true };
  }

  const normalizedAllowlist = allowedHosts
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h.length > 0);
  if (!normalizedAllowlist.includes(host)) {
    return { ok: false, reason: `HOST_NOT_ALLOWLISTED:${host}` };
  }

  return { ok: true };
}

/**
 * Validates an outbound Cloud Companion API URL (HTTPS in production, loopback HTTP allowed only
 * when explicitly enabled for Firebase Local Emulator / integration testing).
 */
export function isAllowedCloudApiUrl(
  urlStr: string,
  allowLocalLoopback = false
): { ok: boolean; reason?: string } {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { ok: false, reason: 'MALFORMED_API_URL' };
  }
  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL_CREDENTIALS_FORBIDDEN' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1';
  if (parsed.protocol === 'https:') {
    return { ok: true };
  }
  if (allowLocalLoopback && parsed.protocol === 'http:' && isLoopback) {
    return { ok: true };
  }
  return { ok: false, reason: 'HTTPS_REQUIRED_FOR_CLOUD_API' };
}

export function buildCloudPairingQrUrl(webPortalBaseUrl: string, code6: string): string {
  const cleanCode = code6.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  const cleanBase = sanitizeUrlBase(webPortalBaseUrl) || 'https://rubepos.com';
  return `${cleanBase}/owner?pair=${encodeURIComponent(cleanCode)}`;
}
