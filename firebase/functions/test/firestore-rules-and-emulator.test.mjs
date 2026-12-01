/**
 * RUBE-STOCK-POS v3.1 Phase 3 Live Firebase Local Emulator Integration & Red-Team Rules Tests
 *
 * Requires Firestore Emulator running (default `127.0.0.1:8080`, auto-provided by `firebase emulators:exec`).
 * Verifies:
 * 1. Strict Tenant Isolation & Read-Only Cloud enforcement in `firebase/firestore.rules`
 *    (unauthenticated denial, cross-tenant denial, server-only collection lockouts for
 *    `terminalSecrets`, `pairingSessions`, `rateLimits`, field allowlists, size limits, immutability).
 * 2. Full E2E flow between REAL Phase 1 `RubePosInteractiveAppServer` (`CloudSyncWorker` + DPAPI store)
 *    and Phase 3 `CloudCompanionService` backed by live Firestore Emulator + FCM multicast spy.
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  Timestamp as ClientTimestamp,
  updateDoc,
  where,
} from 'firebase/firestore';
import { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp as AdminTimestamp } from 'firebase-admin/firestore';
import {
  CloudCompanionService,
  extractBearerToken,
} from '../lib/cloud-companion-handlers.js';
import { CloudHttpError } from '../lib/types.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '../../..');
const RULES_PATH = path.join(REPO_ROOT, 'firebase', 'firestore.rules');
const PROJECT_ID = 'rube-stock-pos';

const [EMULATOR_HOST, EMULATOR_PORT_STR] = (
  process.env.FIRESTORE_EMULATOR_HOST || '127.0.0.1:8080'
).split(':');
const EMULATOR_PORT = Number(EMULATOR_PORT_STR || '8080');

let testEnv;
let adminApp;
let adminDb;

describe('Phase 3 Live Firestore Emulator: Security Rules Red-Team & POS-to-Cloud E2E', () => {
  before(async () => {
    process.env.FIRESTORE_EMULATOR_HOST = `${EMULATOR_HOST}:${EMULATOR_PORT}`;
    const rules = fs.readFileSync(RULES_PATH, 'utf8');
    testEnv = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host: EMULATOR_HOST,
        port: EMULATOR_PORT,
        rules,
      },
    });
    if (getApps().length === 0) {
      adminApp = initializeApp({ projectId: PROJECT_ID });
    } else {
      adminApp = getApps()[0];
    }
    adminDb = getFirestore(adminApp);
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
  });

  after(async () => {
    if (testEnv) await testEnv.cleanup();
    if (adminApp) await deleteApp(adminApp).catch(() => {});
  });

  it('3A. Red-Team Firestore Rules: blocks unauthenticated, cross-tenant reads, client writes to stores/events, and all access to terminalSecrets/pairingSessions/rateLimits', async () => {
    // Seed realistic tenant A & tenant B documents via Admin SDK (bypassing rules)
    const nowTs = AdminTimestamp.now();
    await adminDb.collection('stores').doc('STR-A').set({
      storeId: 'STR-A',
      ownerUid: 'ownerA',
      storeName: 'RUBE Café Vientiane',
      countryCode: 'LA',
      currencyCode: 'LAK',
      profile: 'HYBRID',
      activeTerminalCount: 1,
      lastHeartbeatAtIso: '2026-12-01T10:00:00.000Z',
      createdAt: nowTs,
      updatedAt: nowTs,
    });
    await adminDb.collection('stores').doc('STR-A').collection('terminals').doc('TRM-A1').set({
      storeId: 'STR-A',
      terminalId: 'TRM-A1',
      ownerUid: 'ownerA',
      label: 'Front Counter',
      appVersion: '3.1.1',
      revoked: false,
      pairedAtIso: '2026-12-01T08:00:00.000Z',
      lastSeenAtIso: '2026-12-01T10:00:00.000Z',
      revokedAtIso: null,
    });
    await adminDb.collection('stores').doc('STR-A').collection('dailySummaries').doc('2026-12-01').set({
      storeId: 'STR-A',
      ownerUid: 'ownerA',
      businessDateYmd: '2026-12-01',
      netSalesSatang: 12000000,
      completedOrderCount: 12,
      updatedAt: nowTs,
    });
    await adminDb.collection('stores').doc('STR-A').collection('events').doc('EVT-A1').set({
      eventId: 'EVT-A1',
      storeId: 'STR-A',
      ownerUid: 'ownerA',
      eventType: 'VOID_ORDER',
      createdAtIso: '2026-12-01T09:55:00.000Z',
      payload: { receiptNumber: 'RCP-001', totalSatang: 3500000 },
    });
    await adminDb.collection('terminalSecrets').doc('TRM-A1').set({
      storeId: 'STR-A',
      terminalId: 'TRM-A1',
      ownerUid: 'ownerA',
      tokenHashSha256: 'a'.repeat(64),
      revoked: false,
    });
    await adminDb.collection('pairingSessions').doc('123456').set({
      code6: '123456',
      pollSecretHashSha256: 'b'.repeat(64),
      status: 'PENDING',
      expiresAtMs: Date.now() + 300_000,
    });
    await adminDb.collection('rateLimits').doc('pair_bucket_1').set({ count: 1 });

    const unauthDb = testEnv.unauthenticatedContext().firestore();
    const ownerADb = testEnv.authenticatedContext('ownerA', { email: 'a@rubepos.la' }).firestore();
    const ownerBDb = testEnv.authenticatedContext('ownerB', { email: 'b@rubepos.la' }).firestore();

    // 1. Unauthenticated denied everywhere
    await assertFails(getDoc(doc(unauthDb, 'stores/STR-A')));
    await assertFails(getDoc(doc(unauthDb, 'stores/STR-A/dailySummaries/2026-12-01')));
    await assertFails(getDoc(doc(unauthDb, 'terminalSecrets/TRM-A1')));
    await assertFails(getDoc(doc(unauthDb, 'pairingSessions/123456')));

    // 2. Owner A can manage own profile with strict schema, type, size & immutability validation
    const clientNow = ClientTimestamp.now();
    const validOwnerProfile = {
      ownerUid: 'ownerA',
      displayName: 'Owner A',
      email: 'a@rubepos.la',
      preferredLocale: 'lo',
      privacyHideAmountsOnLockScreen: false,
      createdAt: clientNow,
      updatedAt: clientNow,
    };
    await assertSucceeds(setDoc(doc(ownerADb, 'owners/ownerA'), validOwnerProfile));
    await assertSucceeds(getDoc(doc(ownerADb, 'owners/ownerA')));

    // Owner A cannot enumerate owners collection or delete profile or inject unknown fields / corrupt locale / exceed lengths
    await assertFails(getDocs(collection(ownerADb, 'owners')));
    await assertFails(deleteDoc(doc(ownerADb, 'owners/ownerA')));
    await assertFails(
      updateDoc(doc(ownerADb, 'owners/ownerA'), {
        isAdmin: true,
        updatedAt: ClientTimestamp.now(),
      })
    );
    await assertFails(
      updateDoc(doc(ownerADb, 'owners/ownerA'), {
        ownerUid: 'ownerB',
        updatedAt: ClientTimestamp.now(),
      })
    );
    await assertFails(
      updateDoc(doc(ownerADb, 'owners/ownerA'), {
        preferredLocale: 'fr',
        updatedAt: ClientTimestamp.now(),
      })
    );
    await assertFails(
      updateDoc(doc(ownerADb, 'owners/ownerA'), {
        displayName: 'X'.repeat(120),
        updatedAt: ClientTimestamp.now(),
      })
    );
    // Valid update toggling lock-screen privacy succeeds
    await assertSucceeds(
      updateDoc(doc(ownerADb, 'owners/ownerA'), {
        privacyHideAmountsOnLockScreen: true,
        updatedAt: ClientTimestamp.now(),
      })
    );
    // Owner B cannot read or modify Owner A profile
    await assertFails(getDoc(doc(ownerBDb, 'owners/ownerA')));
    await assertFails(
      updateDoc(doc(ownerBDb, 'owners/ownerA'), {
        displayName: 'Hacked',
        updatedAt: ClientTimestamp.now(),
      })
    );

    // 3. Owner A devices CRUD + validation + isolation
    const validDevice = {
      deviceId: 'dev-ios-1',
      fcmToken: 'fcm_valid_token_0123456789abcdef',
      platform: 'ios_pwa',
      deviceLabel: 'iPhone 15 Owner',
      alertPrefs: {
        voidOrder: true,
        shiftClosed: true,
        lowStock: true,
        upsPowerAlert: true,
      },
      createdAt: clientNow,
      updatedAt: clientNow,
    };
    await assertSucceeds(setDoc(doc(ownerADb, 'owners/ownerA/devices/dev-ios-1'), validDevice));
    await assertSucceeds(getDocs(collection(ownerADb, 'owners/ownerA/devices')));
    // Reject extra alertPrefs key or short token or wrong deviceId
    await assertFails(
      setDoc(doc(ownerADb, 'owners/ownerA/devices/dev-bad'), {
        ...validDevice,
        deviceId: 'dev-bad',
        alertPrefs: { ...validDevice.alertPrefs, extraKey: true },
      })
    );
    await assertFails(
      setDoc(doc(ownerADb, 'owners/ownerA/devices/dev-short'), {
        ...validDevice,
        deviceId: 'dev-short',
        fcmToken: 'short',
      })
    );
    // Owner B cannot touch Owner A devices
    await assertFails(getDocs(collection(ownerBDb, 'owners/ownerA/devices')));
    await assertFails(deleteDoc(doc(ownerBDb, 'owners/ownerA/devices/dev-ios-1')));
    // Owner A can delete own device
    await assertSucceeds(deleteDoc(doc(ownerADb, 'owners/ownerA/devices/dev-ios-1')));

    // 4. Owner A CAN read own store, terminals, dailySummaries & events (Read-Only!)
    await assertSucceeds(getDoc(doc(ownerADb, 'stores/STR-A')));
    await assertSucceeds(
      getDocs(query(collection(ownerADb, 'stores'), where('ownerUid', '==', 'ownerA')))
    );
    await assertSucceeds(getDocs(collection(ownerADb, 'stores/STR-A/terminals')));
    await assertSucceeds(
      getDocs(
        query(collection(ownerADb, 'stores/STR-A/dailySummaries'), orderBy('businessDateYmd', 'desc'))
      )
    );
    await assertSucceeds(
      getDocs(query(collection(ownerADb, 'stores/STR-A/events'), orderBy('createdAtIso', 'desc')))
    );

    // Owner A CANNOT mutate any store/terminal/summary/event (strict Read-Only Cloud!)
    await assertFails(updateDoc(doc(ownerADb, 'stores/STR-A'), { storeName: 'Tampered' }));
    await assertFails(
      setDoc(doc(ownerADb, 'stores/STR-A/dailySummaries/2026-12-02'), {
        ownerUid: 'ownerA',
        netSalesSatang: 999999,
      })
    );
    await assertFails(
      setDoc(doc(ownerADb, 'stores/STR-A/events/EVT-FAKE'), {
        ownerUid: 'ownerA',
        eventType: 'VOID_ORDER',
      })
    );
    await assertFails(
      updateDoc(doc(ownerADb, 'stores/STR-A/terminals/TRM-A1'), { revoked: false })
    );

    // 5. Tenant B CANNOT read Tenant A's store or ANY subcollection
    await assertFails(getDoc(doc(ownerBDb, 'stores/STR-A')));
    await assertFails(getDocs(collection(ownerBDb, 'stores/STR-A/terminals')));
    await assertFails(getDocs(collection(ownerBDb, 'stores/STR-A/dailySummaries')));
    await assertFails(getDocs(collection(ownerBDb, 'stores/STR-A/events')));

    // 6. Server-only secrets collections are 100% inaccessible even to legitimate Owner A
    await assertFails(getDoc(doc(ownerADb, 'terminalSecrets/TRM-A1')));
    await assertFails(getDocs(collection(ownerADb, 'terminalSecrets')));
    await assertFails(setDoc(doc(ownerADb, 'terminalSecrets/TRM-NEW'), { ownerUid: 'ownerA' }));
    await assertFails(getDoc(doc(ownerADb, 'pairingSessions/123456')));
    await assertFails(getDoc(doc(ownerADb, 'rateLimits/pair_bucket_1')));
  });

  it('3B. Full E2E POS Server (Phase 1) <-> CloudCompanionService (Phase 3) on Live Firestore Emulator with Pairing, Outbox Ingest, Dedup, Privacy FCM Push, Stale Token Cleanup & Revoke', async () => {
    const { RubePosInteractiveAppServer } = await import(
      pathToFileURL(
        path.join(REPO_ROOT, 'packages/ui-presentation/src/server/pos-desktop-server.ts')
      ).href
    );

    const sentMulticasts = [];
    const cloudService = new CloudCompanionService({
      db: adminDb,
      auth: {
        async verifyIdToken(token) {
          if (token === 'valid-owner-a-id-token') {
            return { uid: 'ownerA', email: 'ownerA@rubepos.la', name: 'Owner A' };
          }
          throw new Error('Invalid token');
        },
      },
      messaging: {
        async sendEachForMulticast(msg) {
          sentMulticasts.push(msg);
          return {
            successCount: msg.tokens.filter((t) => !t.includes('stale')).length,
            failureCount: msg.tokens.filter((t) => t.includes('stale')).length,
            responses: msg.tokens.map((t) =>
              t.includes('stale')
                ? {
                    success: false,
                    error: { code: 'messaging/registration-token-not-registered' },
                  }
                : { success: true }
            ),
          };
        },
      },
    });

    // Bridge POS outbound fetch() directly into CloudCompanionService (exact HTTP contract)
    const emulatorCloudFetch = async (input, init) => {
      const urlStr = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const headers = new Headers(init?.headers);
      const bearer = extractBearerToken(headers.get('authorization') ?? undefined);

      try {
        let data;
        if (urlStr.endsWith('/createPairingSession')) {
          data = await cloudService.createPairingSession(body, '127.0.0.1');
        } else if (urlStr.endsWith('/pollPairingSession')) {
          data = await cloudService.pollPairingSession(body);
        } else if (urlStr.endsWith('/ingestPosOutboxBatch')) {
          data = await cloudService.ingestPosOutboxBatch(bearer, body);
        } else if (urlStr.endsWith('/revokeTerminal')) {
          data = await cloudService.revokeTerminal(bearer, body);
        } else {
          return new Response(JSON.stringify({ error: 'NOT_FOUND' }), { status: 404 });
        }
        return new Response(JSON.stringify(data), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      } catch (err) {
        if (err instanceof CloudHttpError) {
          return new Response(
            JSON.stringify({ error: err.code, message: err.message, ...(err.extra ?? {}) }),
            { status: err.statusCode, headers: { 'Content-Type': 'application/json' } }
          );
        }
        throw err;
      }
    };

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-phase3-e2e-'));
    const dbPath = path.join(tmpDir, 'pos.db');
    const posApp = new RubePosInteractiveAppServer({
      dbPath,
      cloudFetchFn: emulatorCloudFetch,
      cloudAllowLocalLoopback: true,
      cloudDailySummaryThrottleMs: 0,
    });

    const { url: posUrl } = await posApp.start(0, '127.0.0.1');
    try {
      // 1. Register Owner A profile (Lao + privacyHideAmountsOnLockScreen = true) & 2 devices (1 healthy + 1 stale)
      const ownerADb = testEnv.authenticatedContext('ownerA', { email: 'ownerA@rubepos.la' }).firestore();
      const nowClient = ClientTimestamp.now();
      await assertSucceeds(
        setDoc(doc(ownerADb, 'owners/ownerA'), {
          ownerUid: 'ownerA',
          displayName: 'Owner A',
          email: 'ownerA@rubepos.la',
          preferredLocale: 'lo',
          privacyHideAmountsOnLockScreen: true,
          createdAt: nowClient,
          updatedAt: nowClient,
        })
      );
      await assertSucceeds(
        setDoc(doc(ownerADb, 'owners/ownerA/devices/dev-good'), {
          deviceId: 'dev-good',
          fcmToken: 'fcm_good_token_0123456789abcdef',
          platform: 'ios_pwa',
          deviceLabel: 'Owner iPhone',
          alertPrefs: { voidOrder: true, shiftClosed: true, lowStock: true, upsPowerAlert: true },
          createdAt: nowClient,
          updatedAt: nowClient,
        })
      );
      await assertSucceeds(
        setDoc(doc(ownerADb, 'owners/ownerA/devices/dev-stale'), {
          deviceId: 'dev-stale',
          fcmToken: 'fcm_stale_token_0123456789abcdef',
          platform: 'android_pwa',
          deviceLabel: 'Old Android',
          alertPrefs: { voidOrder: true, shiftClosed: true, lowStock: true, upsPowerAlert: true },
          createdAt: nowClient,
          updatedAt: nowClient,
        })
      );

      // 2. POS starts 5-min QR pairing -> Owner PWA claims -> POS polls & seals DPAPI token
      const startRes = await (
        await fetch(`${posUrl}/api/settings/cloud-companion/pair-start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            apiBaseUrl: 'http://127.0.0.1:5001/rube-stock-pos/asia-southeast1',
            webPortalBaseUrl: 'http://127.0.0.1:5000',
          }),
        })
      ).json();
      const code6 = startRes.pairing.code6;
      assert.match(code6, /^\d{6}$/);

      // Owner claims via Firebase ID Token
      const claimRes = await cloudService.claimPairingSession('valid-owner-a-id-token', { code6 });
      assert.equal(claimRes.ok, true);
      assert.ok(claimRes.storeId.startsWith('STR-'));
      assert.ok(claimRes.terminalId.startsWith('TRM-'));

      // POS polls -> receives one-time token -> pairingSessions/{code6} MUST be deleted immediately!
      const pollRes = await (
        await fetch(`${posUrl}/api/settings/cloud-companion/pair-poll`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        })
      ).json();
      assert.equal(pollRes.poll.status, 'CLAIMED');
      assert.equal(pollRes.status.hasTerminalToken, true);

      const deletedSession = await adminDb.collection('pairingSessions').doc(code6).get();
      assert.equal(deletedSession.exists, false, 'pairingSessions doc must be deleted after POS pickup');

      // Verify public terminal doc contains NO tokenHashSha256
      const pubTerminal = (
        await getDoc(doc(ownerADb, `stores/${claimRes.storeId}/terminals/${claimRes.terminalId}`))
      ).data();
      assert.ok(pubTerminal);
      assert.equal('tokenHashSha256' in pubTerminal, false);

      // 3. POS performs Checkout + Void + Shift Close -> Outbox ingests into Live Firestore Emulator
      const boot = await (await fetch(`${posUrl}/api/bootstrap`)).json();
      const item = boot.catalog[0];
      const chk = await (
        await fetch(`${posUrl}/api/pos/checkout`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            idempotencyKey: 'p3-e2e-chk-1',
            orderType: 'TAKEAWAY',
            taxMode: 'INCLUSIVE',
            discountSatang: 0,
            paymentMethod: 'CASH',
            cashTenderedSatang: item.priceSatang + 10000,
            lines: [
              {
                variantId: item.id,
                itemName: item.itemName,
                unitName: item.unitName,
                quantityMilli: 1000,
                unitPriceSatang: item.priceSatang,
                selectedModifierIds: [],
              },
            ],
          }),
        })
      ).json();

      await fetch(`${posUrl}/api/pos/void`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesOrderId: chk.order.salesOrderId,
          voidReason: 'Phase 3 E2E Void',
        }),
      });

      await fetch(`${posUrl}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });

      // Flush explicitly so all outbox items finish ingesting
      const flushRes = await posApp.cloudSyncWorker.flushPendingOnce();
      const statsAfterFlush = posApp.cloudOutboxStore.getOutboxStats();
      assert.equal(
        statsAfterFlush.pending,
        0,
        `Expected 0 pending, got ${JSON.stringify(statsAfterFlush)}, flushRes=${JSON.stringify(flushRes)}, lastErr=${posApp.cloudOutboxStore.getConfig().lastSyncError}`
      );

      // 4. Verify Owner A reads live dailySummaries & events from Firestore Emulator (Read-Only)
      const summariesSnap = await getDocs(
        collection(ownerADb, `stores/${claimRes.storeId}/dailySummaries`)
      );
      assert.ok(summariesSnap.size >= 1, 'Expected dailySummary doc written to Firestore');

      const eventsSnap = await getDocs(collection(ownerADb, `stores/${claimRes.storeId}/events`));
      const eventTypes = new Set(eventsSnap.docs.map((d) => d.data().eventType));
      assert.ok(eventTypes.has('VOID_ORDER'));
      assert.ok(eventTypes.has('SHIFT_CLOSED'));
      assert.ok(eventTypes.has('DAILY_SUMMARY_SNAPSHOT'));

      // 5. Verify FCM push respected Lao locale + privacyHideAmountsOnLockScreen + deleted stale token!
      assert.ok(sentMulticasts.length >= 2, `Expected >=2 FCM pushes, got ${sentMulticasts.length}`);
      const voidPush = sentMulticasts.find((m) => m.data.eventType === 'VOID_ORDER');
      assert.ok(voidPush);
      assert.equal(/[\u0E00-\u0E7F]/.test(voidPush.notification.title + voidPush.notification.body), false);
      assert.equal(voidPush.notification.body.includes('₭'), false, 'Privacy lock-screen must hide amount');

      // Stale Android device token must have been pruned automatically
      const remainingDevices = await getDocs(collection(ownerADb, 'owners/ownerA/devices'));
      assert.deepEqual(
        remainingDevices.docs.map((d) => d.id),
        ['dev-good']
      );

      // 6. Re-ingesting an already delivered event deduplicates cleanly with 0 extra pushes
      const rawToken = posApp.cloudOutboxStore.getUnsealedTerminalToken();
      const beforePushCount = sentMulticasts.length;
      const dupIngest = await cloudService.ingestPosOutboxBatch(rawToken, {
        storeId: claimRes.storeId,
        terminalId: claimRes.terminalId,
        events: [
          {
            id: 'COB-DUP-RETRY',
            idempotencyKey: `void:${chk.order.salesOrderId}`,
            eventType: 'VOID_ORDER',
            outletId: 'OUTLET-HQ',
            createdAtIso: new Date().toISOString(),
            payload: { receiptNumber: 'DUP', totalSatang: 100 },
          },
        ],
      });
      assert.deepEqual(dupIngest.deduplicatedIds, ['COB-DUP-RETRY']);
      assert.equal(dupIngest.acceptedIds.length, 0);
      assert.equal(sentMulticasts.length, beforePushCount);

      // 7. Owner revokes terminal via Firebase ID Token -> subsequent POS ingest rejected with HTTP 401!
      const revokeRes = await cloudService.revokeTerminal('valid-owner-a-id-token', {
        storeId: claimRes.storeId,
        terminalId: claimRes.terminalId,
      });
      assert.equal(revokeRes.revoked, true);

      await assert.rejects(
        () =>
          cloudService.ingestPosOutboxBatch(rawToken, {
            storeId: claimRes.storeId,
            terminalId: claimRes.terminalId,
            events: [
              {
                id: 'COB-AFTER-REVOKE',
                idempotencyKey: 'after-revoke-key',
                eventType: 'TEST_ALERT',
                outletId: 'OUTLET-HQ',
                createdAtIso: new Date().toISOString(),
                payload: { storeName: 'Test' },
              },
            ],
          }),
        (err) => err instanceof CloudHttpError && err.statusCode === 401
      );
    } finally {
      await posApp.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
