/**
 * RUBE-STOCK-POS v3.1 Cloud Companion Firebase Functions v2 Types (`firebase/functions/src/types.ts`)
 *
 * Mirrors `packages/shared-contracts/src/cloud-companion.ts` using strict integer fixed-point
 * representation (`Satang` / `MilliUnit`) — zero floating-point money calculations.
 */

export type CloudLocaleCode = 'lo' | 'th' | 'en';

export type CloudOutboxEventType =
  | 'VOID_ORDER'
  | 'SHIFT_CLOSED'
  | 'LOW_STOCK'
  | 'UPS_POWER_ALERT'
  | 'DAILY_SUMMARY_SNAPSHOT'
  | 'TEST_ALERT';

export const ALLOWED_CLOUD_EVENT_TYPES: ReadonlySet<string> = new Set<CloudOutboxEventType>([
  'VOID_ORDER',
  'SHIFT_CLOSED',
  'LOW_STOCK',
  'UPS_POWER_ALERT',
  'DAILY_SUMMARY_SNAPSHOT',
  'TEST_ALERT',
]);

export interface CloudAlertPrefsDoc {
  voidOrder: boolean;
  shiftClosed: boolean;
  lowStock: boolean;
  upsPowerAlert: boolean;
}

export interface OwnerProfileDoc {
  ownerUid: string;
  displayName: string;
  email: string;
  preferredLocale: CloudLocaleCode;
  privacyHideAmountsOnLockScreen: boolean;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface OwnerDeviceDoc {
  deviceId: string;
  fcmToken: string;
  platform: 'ios_pwa' | 'android_pwa' | 'desktop_web';
  deviceLabel: string;
  alertPrefs: CloudAlertPrefsDoc;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface StoreSummaryDoc {
  storeId: string;
  ownerUid: string;
  storeName: string;
  countryCode: string;
  currencyCode: string;
  profile: string;
  activeTerminalCount: number;
  lastHeartbeatAtIso: string;
  createdAt: unknown;
  updatedAt: unknown;
}

export interface TerminalPublicDoc {
  storeId: string;
  terminalId: string;
  ownerUid: string;
  label: string;
  appVersion: string;
  revoked: boolean;
  pairedAtIso: string;
  lastSeenAtIso: string;
  revokedAtIso: string | null;
}

export interface TerminalSecretDoc {
  storeId: string;
  terminalId: string;
  ownerUid: string;
  tokenHashSha256: string;
  revoked: boolean;
  createdAtIso: string;
  revokedAtIso: string | null;
}

export interface PairingSessionDoc {
  code6: string;
  pollSecretHashSha256: string;
  storeName: string;
  countryCode: string;
  currencyCode: string;
  profile: string;
  terminalLabel: string;
  appVersion: string;
  status: 'PENDING' | 'CLAIMED';
  expiresAtMs: number;
  expiresAtIso: string;
  createdAtIso: string;
  storeId?: string;
  terminalId?: string;
  ownerUid?: string;
  ownerLabel?: string;
  oneTimeTerminalToken?: string;
}

export interface IncomingOutboxEventDto {
  id: string;
  idempotencyKey: string;
  eventType: CloudOutboxEventType;
  outletId: string;
  createdAtIso: string;
  payload: Record<string, unknown>;
}

export interface IngestOutboxBatchRequestDto {
  storeId: string;
  terminalId: string;
  appVersion?: string;
  events: IncomingOutboxEventDto[];
}

export interface CreatePairingRequestDto {
  storeName: string;
  countryCode?: string;
  currencyCode?: string;
  profile?: string;
  terminalLabel?: string;
  appVersion?: string;
}

export interface ClaimPairingRequestDto {
  code6: string;
  existingStoreId?: string;
  terminalLabelOverride?: string;
}

export interface PollPairingRequestDto {
  code6: string;
  pollSecret: string;
}

export interface RevokeTerminalRequestDto {
  storeId: string;
  terminalId: string;
}

export class CloudHttpError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly extra?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: string,
    message: string,
    extra?: Record<string, unknown>
  ) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.extra = extra;
  }
}
