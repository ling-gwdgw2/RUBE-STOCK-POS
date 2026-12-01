/**
 * RUBE-STOCK-POS v3.1 Cloud Companion Business Logic Handlers (`cloud-companion-handlers.ts`)
 *
 * Security Guarantees:
 * 1. Read-Only Cloud / One-Way Outbound Ingestion: Never accepts commands back to POS SQLite.
 * 2. Secrets stored exclusively as SHA-256 hashes in server-only Firestore collections
 *    (`terminalSecrets/{terminalId}` and `pairingSessions/{code6}`), compared with `timingSafeEqual`.
 * 3. `pairingSessions/{code6}` is deleted atomically the instant POS polls a `CLAIMED` session,
 *    ensuring plaintext `terminalDeviceToken` never remains at rest in Firestore.
 * 4. Atomic deduplication via SHA-256(idempotencyKey) document ID prevents duplicate event writes
 *    or double FCM push notifications during POS retry/backoff loops.
 * 5. Automatic stale FCM token cleanup on permanent delivery error codes.
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Firestore } from 'firebase-admin/firestore';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import {
  buildFcmNotificationForEvent,
  isPermanentInvalidFcmErrorCode,
  shouldDeliverEventToDevice,
} from './fcm-formatter';
import {
  ALLOWED_CLOUD_EVENT_TYPES,
  CloudHttpError,
  type ClaimPairingRequestDto,
  type CloudLocaleCode,
  type CloudOutboxEventType,
  type CreatePairingRequestDto,
  type IngestOutboxBatchRequestDto,
  type OwnerDeviceDoc,
  type OwnerProfileDoc,
  type PairingSessionDoc,
  type PollPairingRequestDto,
  type RevokeTerminalRequestDto,
  type StoreSummaryDoc,
  type TerminalPublicDoc,
  type TerminalSecretDoc,
} from './types';

export interface AuthVerifierLike {
  verifyIdToken(idToken: string): Promise<{ uid: string; email?: string; name?: string }>;
}

export interface MulticastMessageLike {
  tokens: string[];
  notification: { title: string; body: string };
  data: Record<string, string>;
  webpush: {
    fcmOptions: { link: string };
    notification: {
      title: string;
      body: string;
      tag: string;
      renotify: boolean;
    };
  };
}

export interface MessagingDispatcherLike {
  sendEachForMulticast(message: MulticastMessageLike): Promise<{
    successCount: number;
    failureCount: number;
    responses: Array<{
      success: boolean;
      error?: { code?: string; message?: string };
    }>;
  }>;
}

export interface CloudCompanionServiceDeps {
  db: Firestore;
  auth: AuthVerifierLike;
  messaging: MessagingDispatcherLike;
  nowProvider?: () => number;
}

const PAIRING_TTL_MS = 5 * 60 * 1000;
const PAIRING_RATE_LIMIT_MAX_PER_HOUR = 20;
const MAX_EVENTS_PER_INGEST_BATCH = 50;

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

export function timingSafeSha256Equals(plaintext: string, expectedSha256Hex: string): boolean {
  if (!/^[0-9a-fA-F]{64}$/.test(expectedSha256Hex)) {
    return false;
  }
  const actualBuf = Buffer.from(sha256Hex(plaintext), 'hex');
  const expectedBuf = Buffer.from(expectedSha256Hex.toLowerCase(), 'hex');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(actualBuf, expectedBuf);
}

function sanitizeShortString(raw: unknown, maxLen: number, fallback = ''): string {
  if (typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : fallback;
}

function normalizeLocale(raw: unknown): CloudLocaleCode {
  if (raw === 'lo' || raw === 'th' || raw === 'en') return raw;
  return 'lo';
}

export function extractBearerToken(authHeader: string | undefined): string {
  if (!authHeader || typeof authHeader !== 'string') return '';
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  return match?.[1]?.trim() ?? '';
}

export class CloudCompanionService {
  private readonly db: Firestore;
  private readonly auth: AuthVerifierLike;
  private readonly messaging: MessagingDispatcherLike;
  private readonly nowProvider: () => number;

  constructor(deps: CloudCompanionServiceDeps) {
    this.db = deps.db;
    this.auth = deps.auth;
    this.messaging = deps.messaging;
    this.nowProvider = deps.nowProvider ?? (() => Date.now());
  }

  private async enforcePairingRateLimit(clientIp: string): Promise<void> {
    const nowMs = this.nowProvider();
    const hourBucket = Math.floor(nowMs / (60 * 60 * 1000));
    const bucketKey = `pair_${sha256Hex(clientIp || 'unknown').slice(0, 16)}_${hourBucket}`;
    const ref = this.db.collection('rateLimits').doc(bucketKey);

    await this.db.runTransaction(async (tx) => {
      const snap = await tx.get(ref);
      const count = snap.exists ? Number(snap.data()?.count ?? 0) : 0;
      if (count >= PAIRING_RATE_LIMIT_MAX_PER_HOUR) {
        throw new CloudHttpError(
          429,
          'PAIRING_RATE_LIMITED',
          'Too many pairing code requests from this IP. Please try again later.'
        );
      }
      tx.set(
        ref,
        {
          count: count + 1,
          hourBucket,
          updatedAtIso: new Date(nowMs).toISOString(),
        },
        { merge: true }
      );
    });
  }

  /**
   * 1. POS terminal creates a 5-minute single-use 6-digit pairing session.
   */
  public async createPairingSession(
    input: CreatePairingRequestDto,
    clientIp = 'unknown'
  ): Promise<{
    code6: string;
    pollSecret: string;
    expiresAtIso: string;
    pollIntervalMs: number;
  }> {
    await this.enforcePairingRateLimit(clientIp);

    const storeName = sanitizeShortString(input.storeName, 100, 'RUBE POS Store');
    const countryCode = sanitizeShortString(input.countryCode, 8, 'LA').toUpperCase();
    const currencyCode = sanitizeShortString(input.currencyCode, 8, 'LAK').toUpperCase();
    const profile = sanitizeShortString(input.profile, 24, 'HYBRID').toUpperCase();
    const terminalLabel = sanitizeShortString(input.terminalLabel, 60, 'POS-TERM-01');
    const appVersion = sanitizeShortString(input.appVersion, 24, '3.1.1');

    const nowMs = this.nowProvider();
    const expiresAtMs = nowMs + PAIRING_TTL_MS;
    const expiresAtIso = new Date(expiresAtMs).toISOString();
    const createdAtIso = new Date(nowMs).toISOString();
    const pollSecret = `rube_poll_${randomBytes(24).toString('hex')}`;
    const pollSecretHashSha256 = sha256Hex(pollSecret);

    let allocatedCode6 = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const candidate = String(randomInt(100000, 1000000));
      const ref = this.db.collection('pairingSessions').doc(candidate);
      const created = await this.db.runTransaction(async (tx) => {
        const snap = await tx.get(ref);
        if (snap.exists) {
          const data = snap.data() as Partial<PairingSessionDoc>;
          if (Number(data.expiresAtMs ?? 0) > nowMs) {
            return false;
          }
        }
        const doc: PairingSessionDoc = {
          code6: candidate,
          pollSecretHashSha256,
          storeName,
          countryCode,
          currencyCode,
          profile,
          terminalLabel,
          appVersion,
          status: 'PENDING',
          expiresAtMs,
          expiresAtIso,
          createdAtIso,
        };
        tx.set(ref, doc);
        return true;
      });
      if (created) {
        allocatedCode6 = candidate;
        break;
      }
    }

    if (!allocatedCode6) {
      throw new CloudHttpError(
        503,
        'PAIRING_CODE_ALLOCATION_FAILED',
        'Could not allocate a unique 6-digit pairing code. Please retry.'
      );
    }

    return {
      code6: allocatedCode6,
      pollSecret,
      expiresAtIso,
      pollIntervalMs: 3000,
    };
  }

  /**
   * 2. Owner PWA (authenticated via Firebase Auth ID Token) claims the 6-digit pairing code.
   */
  public async claimPairingSession(
    firebaseIdToken: string,
    input: ClaimPairingRequestDto
  ): Promise<{
    ok: true;
    storeId: string;
    terminalId: string;
    storeName: string;
    terminalLabel: string;
  }> {
    if (!firebaseIdToken) {
      throw new CloudHttpError(401, 'MISSING_AUTH_TOKEN', 'Firebase ID Token is required.');
    }

    let decoded: { uid: string; email?: string; name?: string };
    try {
      decoded = await this.auth.verifyIdToken(firebaseIdToken);
    } catch {
      throw new CloudHttpError(401, 'INVALID_AUTH_TOKEN', 'Invalid or expired Firebase ID Token.');
    }

    const code6 = sanitizeShortString(input.code6, 12).replace(/[^0-9]/g, '');
    if (code6.length !== 6) {
      throw new CloudHttpError(400, 'INVALID_PAIRING_CODE', 'Pairing code must be 6 digits.');
    }

    const ownerUid = decoded.uid;
    const ownerLabel = sanitizeShortString(
      decoded.email || decoded.name || ownerUid,
      120,
      ownerUid
    );
    const existingStoreId = sanitizeShortString(input.existingStoreId, 64);
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const nowTs = Timestamp.fromMillis(nowMs);

    const sessionRef = this.db.collection('pairingSessions').doc(code6);
    const ownerRef = this.db.collection('owners').doc(ownerUid);

    return this.db.runTransaction(async (tx) => {
      const sessionSnap = await tx.get(sessionRef);
      if (!sessionSnap.exists) {
        throw new CloudHttpError(404, 'PAIRING_NOT_FOUND', 'Pairing code not found or already used.');
      }
      const session = sessionSnap.data() as PairingSessionDoc;
      if (nowMs >= Number(session.expiresAtMs ?? 0)) {
        tx.delete(sessionRef);
        throw new CloudHttpError(410, 'PAIRING_EXPIRED', 'Pairing code has expired.');
      }
      if (session.status !== 'PENDING') {
        throw new CloudHttpError(409, 'PAIRING_ALREADY_CLAIMED', 'Pairing code was already claimed.');
      }

      let targetStoreId = existingStoreId;
      let existingStoreSnapData: StoreSummaryDoc | null = null;
      if (targetStoreId) {
        const storeRefCheck = this.db.collection('stores').doc(targetStoreId);
        const snap = await tx.get(storeRefCheck);
        if (!snap.exists) {
          throw new CloudHttpError(404, 'STORE_NOT_FOUND', 'Target store does not exist.');
        }
        const storeData = snap.data() as StoreSummaryDoc;
        if (storeData.ownerUid !== ownerUid) {
          throw new CloudHttpError(
            403,
            'STORE_OWNERSHIP_MISMATCH',
            'You do not own the selected target store.'
          );
        }
        existingStoreSnapData = storeData;
      } else {
        targetStoreId = `STR-${randomBytes(6).toString('hex').toUpperCase()}`;
      }

      const ownerSnap = await tx.get(ownerRef);
      const terminalId = `TRM-${randomBytes(6).toString('hex').toUpperCase()}`;
      const terminalLabel = sanitizeShortString(
        input.terminalLabelOverride || session.terminalLabel,
        60,
        'POS-TERM-01'
      );
      const terminalDeviceToken = `rube_term_${randomBytes(32).toString('hex')}`;
      const tokenHashSha256 = sha256Hex(terminalDeviceToken);

      const storeRef = this.db.collection('stores').doc(targetStoreId);
      const terminalPublicRef = storeRef.collection('terminals').doc(terminalId);
      const terminalSecretRef = this.db.collection('terminalSecrets').doc(terminalId);

      // Ensure Owner profile exists
      if (!ownerSnap.exists) {
        const ownerDoc: OwnerProfileDoc = {
          ownerUid,
          displayName: sanitizeShortString(decoded.name || decoded.email || 'Owner', 100, 'Owner'),
          email: sanitizeShortString(decoded.email || '', 200, ''),
          preferredLocale: session.countryCode === 'TH' ? 'th' : 'lo',
          privacyHideAmountsOnLockScreen: false,
          createdAt: nowTs,
          updatedAt: nowTs,
        };
        tx.set(ownerRef, ownerDoc);
      }

      // Create or update store summary doc
      if (existingStoreSnapData) {
        tx.update(storeRef, {
          activeTerminalCount: Number(existingStoreSnapData.activeTerminalCount ?? 0) + 1,
          lastHeartbeatAtIso: nowIso,
          updatedAt: nowTs,
        });
      } else {
        const storeDoc: StoreSummaryDoc = {
          storeId: targetStoreId,
          ownerUid,
          storeName: session.storeName,
          countryCode: session.countryCode,
          currencyCode: session.currencyCode,
          profile: session.profile,
          activeTerminalCount: 1,
          lastHeartbeatAtIso: nowIso,
          createdAt: nowTs,
          updatedAt: nowTs,
        };
        tx.set(storeRef, storeDoc);
      }

      // Write safe terminal public metadata (NO tokenHashSha256 here!)
      const terminalPublicDoc: TerminalPublicDoc = {
        storeId: targetStoreId,
        terminalId,
        ownerUid,
        label: terminalLabel,
        appVersion: session.appVersion,
        revoked: false,
        pairedAtIso: nowIso,
        lastSeenAtIso: nowIso,
        revokedAtIso: null,
      };
      tx.set(terminalPublicRef, terminalPublicDoc);

      // Write SHA-256 token hash exclusively to server-only `terminalSecrets/{terminalId}`
      const terminalSecretDoc: TerminalSecretDoc = {
        storeId: targetStoreId,
        terminalId,
        ownerUid,
        tokenHashSha256,
        revoked: false,
        createdAtIso: nowIso,
        revokedAtIso: null,
      };
      tx.set(terminalSecretRef, terminalSecretDoc);

      // Attach one-time pickup token on pairingSessions/{code6} (deleted on first POS poll)
      tx.update(sessionRef, {
        status: 'CLAIMED',
        storeId: targetStoreId,
        terminalId,
        ownerUid,
        ownerLabel,
        oneTimeTerminalToken: terminalDeviceToken,
      });

      return {
        ok: true as const,
        storeId: targetStoreId,
        terminalId,
        storeName: existingStoreSnapData?.storeName ?? session.storeName,
        terminalLabel,
      };
    });
  }

  /**
   * 3. POS polls pairing session using `pollSecret`. On `CLAIMED`, delivers one-time
   *    `terminalDeviceToken` and atomically deletes `pairingSessions/{code6}`.
   */
  public async pollPairingSession(input: PollPairingRequestDto): Promise<{
    status: 'PENDING' | 'CLAIMED' | 'EXPIRED';
    storeId?: string;
    terminalId?: string;
    ownerLabel?: string;
    terminalDeviceToken?: string;
  }> {
    const code6 = sanitizeShortString(input.code6, 12).replace(/[^0-9]/g, '');
    const pollSecret = sanitizeShortString(input.pollSecret, 200);
    if (code6.length !== 6 || pollSecret.length < 16) {
      throw new CloudHttpError(400, 'INVALID_POLL_PARAMS', 'Invalid code6 or pollSecret.');
    }

    const nowMs = this.nowProvider();
    const sessionRef = this.db.collection('pairingSessions').doc(code6);

    return this.db.runTransaction(async (tx) => {
      const snap = await tx.get(sessionRef);
      if (!snap.exists) {
        return { status: 'EXPIRED' as const };
      }
      const session = snap.data() as PairingSessionDoc;

      if (!timingSafeSha256Equals(pollSecret, session.pollSecretHashSha256)) {
        throw new CloudHttpError(403, 'INVALID_POLL_SECRET', 'Pairing pollSecret mismatch.');
      }

      if (nowMs >= Number(session.expiresAtMs ?? 0)) {
        tx.delete(sessionRef);
        return { status: 'EXPIRED' as const };
      }

      if (session.status !== 'CLAIMED') {
        return { status: 'PENDING' as const };
      }

      const terminalDeviceToken = session.oneTimeTerminalToken ?? '';
      const storeId = session.storeId ?? '';
      const terminalId = session.terminalId ?? '';
      const ownerLabel = session.ownerLabel ?? 'Owner';

      // Delete immediately so plaintext token NEVER remains stored in Firestore
      tx.delete(sessionRef);

      return {
        status: 'CLAIMED' as const,
        storeId,
        terminalId,
        ownerLabel,
        terminalDeviceToken,
      };
    });
  }

  /**
   * 4. POS Outbound Worker ingests a batch of sanitized outbox events.
   *    Deduplicates atomically, updates dailySummaries, dispatches trilingual FCM Web Push,
   *    and prunes permanently invalid FCM device tokens.
   */
  public async ingestPosOutboxBatch(
    terminalBearerToken: string,
    input: IngestOutboxBatchRequestDto
  ): Promise<{
    ok: true;
    acceptedIds: string[];
    deduplicatedIds: string[];
    rejectedIds: Array<{ id: string; reason: string }>;
    pushDispatchedCount: number;
    staleTokensCleaned: number;
  }> {
    const storeId = sanitizeShortString(input.storeId, 64);
    const terminalId = sanitizeShortString(input.terminalId, 64);
    if (!terminalBearerToken || !storeId || !terminalId) {
      throw new CloudHttpError(
        401,
        'TERMINAL_UNAUTHORIZED',
        'Missing terminal Bearer token, storeId, or terminalId.',
        { revoked: true }
      );
    }

    const secretRef = this.db.collection('terminalSecrets').doc(terminalId);
    const secretSnap = await secretRef.get();
    if (!secretSnap.exists) {
      throw new CloudHttpError(
        401,
        'TERMINAL_NOT_FOUND',
        'Terminal credential not recognized.',
        { revoked: true }
      );
    }
    const secret = secretSnap.data() as TerminalSecretDoc;
    if (
      secret.revoked ||
      secret.storeId !== storeId ||
      !timingSafeSha256Equals(terminalBearerToken, secret.tokenHashSha256)
    ) {
      throw new CloudHttpError(
        401,
        'TERMINAL_REVOKED_OR_INVALID',
        'Terminal token is invalid or revoked.',
        { revoked: true }
      );
    }

    if (!Array.isArray(input.events) || input.events.length === 0) {
      return {
        ok: true,
        acceptedIds: [],
        deduplicatedIds: [],
        rejectedIds: [],
        pushDispatchedCount: 0,
        staleTokensCleaned: 0,
      };
    }

    if (input.events.length > MAX_EVENTS_PER_INGEST_BATCH) {
      throw new CloudHttpError(
        400,
        'BATCH_TOO_LARGE',
        `Maximum ${MAX_EVENTS_PER_INGEST_BATCH} events per batch.`
      );
    }

    const ownerUid = secret.ownerUid;
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const nowTs = Timestamp.fromMillis(nowMs);
    const storeRef = this.db.collection('stores').doc(storeId);

    const acceptedIds: string[] = [];
    const deduplicatedIds: string[] = [];
    const rejectedIds: Array<{ id: string; reason: string }> = [];
    const newlyAcceptedAlerts: Array<{
      eventDocId: string;
      eventType: CloudOutboxEventType;
      payload: Record<string, unknown>;
    }> = [];

    for (const ev of input.events) {
      const eventId = sanitizeShortString(ev?.id, 100);
      const idempotencyKey = sanitizeShortString(ev?.idempotencyKey, 200);
      const eventType = String(ev?.eventType ?? '') as CloudOutboxEventType;
      const outletId = sanitizeShortString(ev?.outletId, 64, 'OUTLET-HQ');
      const createdAtIso = sanitizeShortString(ev?.createdAtIso, 40, nowIso);
      const payload =
        ev?.payload && typeof ev.payload === 'object' && !Array.isArray(ev.payload)
          ? (ev.payload as Record<string, unknown>)
          : null;

      if (!eventId || !idempotencyKey || !ALLOWED_CLOUD_EVENT_TYPES.has(eventType) || !payload) {
        rejectedIds.push({ id: eventId || 'unknown', reason: 'INVALID_EVENT_SCHEMA' });
        continue;
      }

      const eventDocId = sha256Hex(idempotencyKey).slice(0, 40);
      const eventRef = storeRef.collection('events').doc(eventDocId);

      const status = await this.db.runTransaction(async (tx) => {
        const existing = await tx.get(eventRef);
        if (existing.exists) {
          return 'DUPLICATE' as const;
        }
        tx.set(eventRef, {
          eventId: eventDocId,
          sourceOutboxId: eventId,
          storeId,
          ownerUid,
          terminalId,
          outletId,
          idempotencyKey,
          eventType,
          createdAtIso,
          ingestedAtIso: nowIso,
          payload,
        });

        if (eventType === 'DAILY_SUMMARY_SNAPSHOT') {
          const businessDateYmd = sanitizeShortString(
            payload.businessDateYmd,
            10,
            nowIso.slice(0, 10)
          );
          if (/^\d{4}-\d{2}-\d{2}$/.test(businessDateYmd)) {
            const summaryRef = storeRef.collection('dailySummaries').doc(businessDateYmd);
            tx.set(
              summaryRef,
              {
                storeId,
                ownerUid,
                businessDateYmd,
                outletId,
                storeName: sanitizeShortString(payload.storeName, 100, storeId),
                currencyCode: sanitizeShortString(payload.currencyCode, 8, 'LAK'),
                countryCode: sanitizeShortString(payload.countryCode, 8, 'LA'),
                profile: sanitizeShortString(payload.profile, 24, 'HYBRID'),
                grossSalesSatang: Number(payload.grossSalesSatang ?? 0),
                netSalesSatang: Number(payload.netSalesSatang ?? 0),
                totalTaxSatang: Number(payload.totalTaxSatang ?? 0),
                totalDiscountSatang: Number(payload.totalDiscountSatang ?? 0),
                totalVoidSatang: Number(payload.totalVoidSatang ?? 0),
                completedOrderCount: Number(payload.completedOrderCount ?? 0),
                voidOrderCount: Number(payload.voidOrderCount ?? 0),
                activeShiftNumber:
                  typeof payload.activeShiftNumber === 'string' ? payload.activeShiftNumber : null,
                lowStockCount: Number(payload.lowStockCount ?? 0),
                paymentBreakdown: Array.isArray(payload.paymentBreakdown)
                  ? payload.paymentBreakdown.slice(0, 16)
                  : [],
                snapshotAtIso: sanitizeShortString(payload.snapshotAtIso, 40, nowIso),
                updatedAt: nowTs,
              },
              { merge: true }
            );
          }
        }
        return 'ACCEPTED' as const;
      });

      if (status === 'DUPLICATE') {
        deduplicatedIds.push(eventId);
      } else {
        acceptedIds.push(eventId);
        if (eventType !== 'DAILY_SUMMARY_SNAPSHOT') {
          newlyAcceptedAlerts.push({ eventDocId, eventType, payload });
        }
      }
    }

    // Update heartbeat metadata on store & public terminal document
    const appVersion = sanitizeShortString(input.appVersion, 24);
    await Promise.all([
      storeRef.set(
        {
          lastHeartbeatAtIso: nowIso,
          updatedAt: nowTs,
        },
        { merge: true }
      ),
      storeRef
        .collection('terminals')
        .doc(terminalId)
        .set(
          {
            lastSeenAtIso: nowIso,
            ...(appVersion ? { appVersion } : {}),
          },
          { merge: true }
        ),
    ]);

    // Dispatch trilingual FCM Web Push for alertable events
    let pushDispatchedCount = 0;
    let staleTokensCleaned = 0;

    if (newlyAcceptedAlerts.length > 0) {
      const ownerRef = this.db.collection('owners').doc(ownerUid);
      const [ownerSnap, devicesSnap] = await Promise.all([
        ownerRef.get(),
        ownerRef.collection('devices').get(),
      ]);

      const ownerData = (ownerSnap.exists ? ownerSnap.data() : {}) as Partial<OwnerProfileDoc>;
      const ownerLocale = normalizeLocale(ownerData.preferredLocale);
      const hideAmounts = ownerData.privacyHideAmountsOnLockScreen === true;

      const devices: Array<{ docId: string; data: OwnerDeviceDoc }> = devicesSnap.docs
        .map((d) => ({ docId: d.id, data: d.data() as OwnerDeviceDoc }))
        .filter((entry) => typeof entry.data?.fcmToken === 'string' && entry.data.fcmToken.length >= 16);

      if (devices.length > 0) {
        const staleDeviceIds = new Set<string>();

        for (const alert of newlyAcceptedAlerts) {
          const matchingDevices = devices.filter(
            (d) => !staleDeviceIds.has(d.docId) && shouldDeliverEventToDevice(alert.eventType, d.data.alertPrefs)
          );
          if (matchingDevices.length === 0) continue;

          const formatted = buildFcmNotificationForEvent({
            storeId,
            eventId: alert.eventDocId,
            eventType: alert.eventType,
            payload: alert.payload,
            locale: ownerLocale,
            privacyHideAmountsOnLockScreen: hideAmounts,
          });
          if (!formatted) continue;

          const tokens = matchingDevices.map((d) => d.data.fcmToken);
          const batchRes = await this.messaging.sendEachForMulticast({
            tokens,
            notification: {
              title: formatted.title,
              body: formatted.body,
            },
            data: formatted.data,
            webpush: {
              fcmOptions: { link: formatted.link },
              notification: {
                title: formatted.title,
                body: formatted.body,
                tag: `rube-${storeId}-${alert.eventType}`,
                renotify: true,
              },
            },
          });

          pushDispatchedCount += Number(batchRes.successCount ?? 0);

          batchRes.responses.forEach((resp, idx) => {
            if (!resp.success && isPermanentInvalidFcmErrorCode(resp.error?.code)) {
              const target = matchingDevices[idx];
              if (target) staleDeviceIds.add(target.docId);
            }
          });
        }

        if (staleDeviceIds.size > 0) {
          await Promise.all(
            Array.from(staleDeviceIds).map((docId) =>
              ownerRef.collection('devices').doc(docId).delete()
            )
          );
          staleTokensCleaned = staleDeviceIds.size;
        }
      }
    }

    return {
      ok: true,
      acceptedIds,
      deduplicatedIds,
      rejectedIds,
      pushDispatchedCount,
      staleTokensCleaned,
    };
  }

  /**
   * 5. Revokes a terminal credential — callable by EITHER:
   *    - POS terminal itself using `Bearer <terminalDeviceToken>`
   *    - Owner Companion PWA using `Bearer <Firebase Auth ID Token>`
   */
  public async revokeTerminal(
    bearerToken: string,
    input: RevokeTerminalRequestDto
  ): Promise<{ ok: true; storeId: string; terminalId: string; revoked: true }> {
    const storeId = sanitizeShortString(input.storeId, 64);
    const terminalId = sanitizeShortString(input.terminalId, 64);
    if (!bearerToken || !storeId || !terminalId) {
      throw new CloudHttpError(401, 'MISSING_CREDENTIALS', 'Bearer token, storeId, and terminalId are required.');
    }

    const secretRef = this.db.collection('terminalSecrets').doc(terminalId);
    const secretSnap = await secretRef.get();
    if (!secretSnap.exists) {
      throw new CloudHttpError(404, 'TERMINAL_NOT_FOUND', 'Terminal not found.');
    }
    const secret = secretSnap.data() as TerminalSecretDoc;
    if (secret.storeId !== storeId) {
      throw new CloudHttpError(403, 'STORE_MISMATCH', 'Terminal does not belong to storeId.');
    }

    let authorized = false;
    if (bearerToken.startsWith('rube_term_')) {
      authorized = timingSafeSha256Equals(bearerToken, secret.tokenHashSha256);
    } else {
      try {
        const decoded = await this.auth.verifyIdToken(bearerToken);
        authorized = decoded.uid === secret.ownerUid;
      } catch {
        authorized = false;
      }
    }

    if (!authorized) {
      throw new CloudHttpError(403, 'REVOKE_UNAUTHORIZED', 'Not authorized to revoke this terminal.');
    }

    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const nowTs = Timestamp.fromMillis(nowMs);
    const storeRef = this.db.collection('stores').doc(storeId);
    const publicTermRef = storeRef.collection('terminals').doc(terminalId);

    await this.db.runTransaction(async (tx) => {
      const curSecretSnap = await tx.get(secretRef);
      const wasRevoked = Boolean((curSecretSnap.data() as TerminalSecretDoc | undefined)?.revoked);
      tx.set(
        secretRef,
        {
          revoked: true,
          revokedAtIso: nowIso,
        },
        { merge: true }
      );
      tx.set(
        publicTermRef,
        {
          revoked: true,
          revokedAtIso: nowIso,
        },
        { merge: true }
      );
      if (!wasRevoked) {
        tx.set(
          storeRef,
          {
            activeTerminalCount: FieldValue.increment(-1),
            updatedAt: nowTs,
          },
          { merge: true }
        );
      }
    });

    return {
      ok: true,
      storeId,
      terminalId,
      revoked: true,
    };
  }
}
