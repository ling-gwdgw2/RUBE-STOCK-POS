/**
 * RUBE-STOCK-POS v3.1 Phase 10 Integration Tests:
 * Opt-In Cloud Companion (Outbox + DPAPI Token + Pairing + UPS Pause) & Ed25519 Auto-Update
 */

import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { CloudOutboxStore } from '../../packages/core-engine/src/runtime/cloud-outbox-store.ts';
import {
  DEV_SQLCIPHER_RAW_HEX_KEY_64,
  SqliteReadWritePoolEngine,
} from '../../packages/core-engine/src/runtime/sqlite-engine.ts';
import {
  canonicalizeReleaseManifestForSigning,
  compareSemver,
  isAllowedCloudApiUrl,
  isAllowedHttpsDownloadUrl,
  type SignedReleaseManifestDto,
} from '../../packages/shared-contracts/src/cloud-companion.ts';
import { RubePosInteractiveAppServer } from '../../packages/ui-presentation/src/server/pos-desktop-server.ts';
import {
  buildSignedReleaseManifestFromFile,
  generateEd25519ReleaseKeypair,
  signReleaseManifest,
  verifySignedReleaseManifest,
} from '../../scripts/sign-release-manifest.ts';

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function apiJson<T = Record<string, unknown>>(
  baseUrl: string,
  route: string,
  init: RequestInit = {}
): Promise<{ status: number; body: T }> {
  const res = await fetch(`${baseUrl}${route}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

describe('Phase 10: Opt-In Cloud Companion Outbox, DPAPI Security & Ed25519 Auto-Update', () => {
  it('10A. Enforces Air-Gapped Default (0 outbound requests, 0 outbox writes, schema_migrations untouched)', async () => {
    const tmpDir = makeTempDir('rube-phase10-airgap-');
    const dbPath = path.join(tmpDir, 'pos.db');
    let outboundFetchCount = 0;

    const app = new RubePosInteractiveAppServer({
      dbPath,
      cloudFetchFn: async () => {
        outboundFetchCount++;
        throw new Error('Outbound network call must NEVER happen when Cloud Companion is disabled!');
      },
      cloudAllowLocalLoopback: true,
    });

    const { url } = await app.start(0, '127.0.0.1');
    try {
      const boot = await apiJson<Record<string, unknown>>(url, '/api/bootstrap');
      assert.equal(boot.status, 200);
      const status = boot.body.cloudCompanionStatus as Record<string, unknown>;
      const cfg = status.config as Record<string, unknown>;
      assert.equal(cfg.enabled, false);
      assert.equal(cfg.autoUpdateEnabled, false);
      assert.equal(status.hasTerminalToken, false);
      assert.equal(status.workerRunning, false);

      // Verify schema_migrations still contains ONLY version 1 (PR Gatekeeping Rule 3 compatibility)
      const migrationVersions = app.engine.executeRead((db) =>
        (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: number }>).map(
          (r) => r.version
        )
      );
      assert.deepEqual(migrationVersions, [1]);

      // Run normal POS operations (checkout, void, shift close, UPS on-battery, non-forced update check)
      const catalog = boot.body.catalog as Array<{
        id: string;
        itemName: string;
        unitName: string;
        priceSatang: number;
      }>;
      const firstItem = catalog[0]!;
      const checkout = await apiJson<{ order: { salesOrderId: string } }>(url, '/api/pos/checkout', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: 'airgap-chk-1',
          orderType: 'TAKEAWAY',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          paymentMethod: 'CASH',
          cashTenderedSatang: firstItem.priceSatang + 10000,
          lines: [
            {
              variantId: firstItem.id,
              itemName: firstItem.itemName,
              unitName: firstItem.unitName,
              quantityMilli: 1000,
              unitPriceSatang: firstItem.priceSatang,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(checkout.status, 200);

      const voided = await apiJson(url, '/api/pos/void', {
        method: 'POST',
        body: JSON.stringify({
          salesOrderId: checkout.body.order.salesOrderId,
          voidReason: 'Air-gapped void test',
        }),
      });
      assert.equal(voided.status, 200);

      const closed = await apiJson(url, '/api/shift/close-and-reopen', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      assert.equal(closed.status, 200);

      await app.upsMonitor.handleHidPowerReport({
        acPresent: false,
        batteryChargePercent: 60,
        estimatedRuntimeSeconds: 900,
      });

      const nonForcedUpdateCheck = await apiJson<{
        checkResult: { updateAvailable: boolean; rejectedReason?: string };
      }>(url, '/api/settings/auto-update/check', {
        method: 'POST',
        body: JSON.stringify({ force: false }),
      });
      assert.equal(nonForcedUpdateCheck.status, 200);
      assert.equal(nonForcedUpdateCheck.body.checkResult.updateAvailable, false);
      assert.equal(nonForcedUpdateCheck.body.checkResult.rejectedReason, 'AUTO_UPDATE_DISABLED');

      const flushRes = await app.cloudSyncWorker.flushPendingOnce();
      assert.equal(flushRes.skippedReason, 'DISABLED');

      // Guarantee ZERO outbound HTTP calls and ZERO queued outbox rows
      assert.equal(outboundFetchCount, 0);
      assert.deepEqual(app.cloudOutboxStore.getOutboxStats(), {
        pending: 0,
        delivered: 0,
        failed: 0,
      });
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10B. Pairs via 6-digit QR, seals terminalDeviceToken with DPAPI-AES256-GCM, and leaks zero secrets', async () => {
    const tmpDir = makeTempDir('rube-phase10-pair-');
    const dbPath = path.join(tmpDir, 'pos.db');
    const issuedTerminalToken = `rube_term_live_${randomBytes(24).toString('hex')}`;
    const issuedPollSecret = `poll_secret_${randomBytes(16).toString('hex')}`;
    let claimed = false;
    let revokeCalledWithBearer = '';

    const mockFetch: typeof fetch = async (input, init) => {
      const urlStr = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (urlStr.endsWith('/createPairingSession')) {
        return new Response(
          JSON.stringify({
            code6: '842915',
            pollSecret: issuedPollSecret,
            expiresAtIso: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
            pollIntervalMs: 2500,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.endsWith('/pollPairingSession')) {
        assert.equal(body.code6, '842915');
        assert.equal(body.pollSecret, issuedPollSecret);
        if (!claimed) {
          return new Response(JSON.stringify({ status: 'PENDING' }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            status: 'CLAIMED',
            storeId: 'STORE-VT-001',
            terminalId: 'TERM-HQ-01',
            ownerLabel: 'owner@rubeshop.la',
            terminalDeviceToken: issuedTerminalToken,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (urlStr.endsWith('/revokeTerminal')) {
        const headers = new Headers(init?.headers);
        revokeCalledWithBearer = headers.get('authorization') ?? '';
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const machineSecret = 'test-machine-dpapi-secret-v31-hostA';
    const app = new RubePosInteractiveAppServer({
      dbPath,
      cloudFetchFn: mockFetch,
      cloudAllowLocalLoopback: true,
      cloudMachineDpapiSecret: machineSecret,
    });

    const { url } = await app.start(0, '127.0.0.1');
    try {
      // 1. Reject untrusted non-HTTPS non-loopback Cloud API URL
      assert.equal(isAllowedCloudApiUrl('http://evil.example.com/api', true).ok, false);
      assert.equal(isAllowedCloudApiUrl('https://rubepos.com/api/cloud', false).ok, true);

      // 2. Start pairing session — ensure pollSecret is NEVER returned to UI
      const startRes = await apiJson<{
        pairing: { code6: string; qrPayloadUrl: string };
      }>(url, '/api/settings/cloud-companion/pair-start', {
        method: 'POST',
        body: JSON.stringify({
          apiBaseUrl: 'https://rubepos.com/api/cloud',
          webPortalBaseUrl: 'https://rubepos.com',
        }),
      });
      assert.equal(startRes.status, 200);
      assert.equal(startRes.body.pairing.code6, '842915');
      assert.equal(startRes.body.pairing.qrPayloadUrl, 'https://rubepos.com/owner?pair=842915');
      assert.equal(JSON.stringify(startRes.body).includes(issuedPollSecret), false);

      // 3. Poll while PENDING
      const poll1 = await apiJson<{ poll: { status: string } }>(
        url,
        '/api/settings/cloud-companion/pair-poll',
        { method: 'POST', body: JSON.stringify({}) }
      );
      assert.equal(poll1.status, 200);
      assert.equal(poll1.body.poll.status, 'PENDING');

      // 4. Owner claims on PWA -> POS poll stores DPAPI-sealed token
      claimed = true;
      const poll2 = await apiJson<{
        poll: { status: string; linkedStoreId?: string; linkedOwnerLabel?: string };
        status: { hasTerminalToken: boolean; config: { enabled: boolean } };
      }>(url, '/api/settings/cloud-companion/pair-poll', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      assert.equal(poll2.status, 200);
      assert.equal(poll2.body.poll.status, 'CLAIMED');
      assert.equal(poll2.body.poll.linkedStoreId, 'STORE-VT-001');
      assert.equal(poll2.body.status.hasTerminalToken, true);
      assert.equal(poll2.body.status.config.enabled, true);

      // 5. Verify raw terminalDeviceToken NEVER leaks anywhere in HTTP responses, audit logs, or raw SQLite
      assert.equal(JSON.stringify(poll2.body).includes(issuedTerminalToken), false);

      const settingsGet = await apiJson(url, '/api/settings/cloud-companion');
      assert.equal(settingsGet.status, 200);
      assert.equal(JSON.stringify(settingsGet.body).includes(issuedTerminalToken), false);

      const bootstrap = await apiJson(url, '/api/bootstrap');
      assert.equal(bootstrap.status, 200);
      assert.equal(JSON.stringify(bootstrap.body).includes(issuedTerminalToken), false);

      const audits = await apiJson(url, '/api/security/audit-logs?limit=50');
      assert.equal(audits.status, 200);
      assert.equal(JSON.stringify(audits.body).includes(issuedTerminalToken), false);
      assert.equal(JSON.stringify(audits.body).includes('CLOUD_TERMINAL_PAIRED'), true);

      // Raw DPAPI envelope in SQLite must contain ciphertext (NOT plaintext token)
      const rawEnvelope = app.cloudOutboxStore.getRawTokenEnvelopeJsonForDiagnostics();
      assert.ok(rawEnvelope && rawEnvelope.includes('DPAPI-AES256-GCM'));
      assert.equal(rawEnvelope.includes(issuedTerminalToken), false);
      assert.equal(app.cloudOutboxStore.getUnsealedTerminalToken(), issuedTerminalToken);

      // Unsealing with a different machine DPAPI secret MUST fail GCM authentication
      const wrongHostStore = new CloudOutboxStore(app.engine, {
        machineDpapiSecret: 'attacker-copied-db-to-different-pc',
      });
      assert.throws(() => wrongHostStore.getUnsealedTerminalToken());

      // 6. Revoke / Disconnect sends bearer revoke & clears local token + disables sync
      const revokeRes = await apiJson<{
        status: { hasTerminalToken: boolean; config: { enabled: boolean; linkedStoreId: string } };
      }>(url, '/api/settings/cloud-companion/revoke', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      assert.equal(revokeRes.status, 200);
      assert.equal(revokeCalledWithBearer, `Bearer ${issuedTerminalToken}`);
      assert.equal(revokeRes.body.status.hasTerminalToken, false);
      assert.equal(revokeRes.body.status.config.enabled, false);
      assert.equal(revokeRes.body.status.config.linkedStoreId, '');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10C. Queues offline events durably, pauses on UPS low-battery lock, retries with backoff, and deduplicates', async () => {
    const tmpDir = makeTempDir('rube-phase10-outbox-');
    const dbPath = path.join(tmpDir, 'pos.db');
    let nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    let cloudOnline = false;
    const deliveredBatches: Array<{ authHeader: string; events: Array<{ id: string; idempotencyKey: string; eventType: string }> }> = [];
    const token = `rube_term_outbox_${randomBytes(16).toString('hex')}`;

    const mockFetch: typeof fetch = async (input, init) => {
      if (!cloudOnline) {
        throw new Error('ECONNREFUSED simulated offline WAN');
      }
      const headers = new Headers(init?.headers);
      const parsed = JSON.parse(String(init?.body ?? '{}')) as {
        events: Array<{ id: string; idempotencyKey: string; eventType: string }>;
      };
      deliveredBatches.push({
        authHeader: headers.get('authorization') ?? '',
        events: parsed.events,
      });
      return new Response(
        JSON.stringify({
          ok: true,
          acceptedIds: parsed.events.map((e) => e.id),
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    };

    const app = new RubePosInteractiveAppServer({
      dbPath,
      cloudFetchFn: mockFetch,
      cloudAllowLocalLoopback: true,
      cloudNowProvider: () => nowMs,
      cloudDailySummaryThrottleMs: 0,
    });

    const { url } = await app.start(0, '127.0.0.1');
    try {
      await app.cloudOutboxStore.updateConfig({
        apiBaseUrl: 'https://rubepos.com/api/cloud',
        webPortalBaseUrl: 'https://rubepos.com',
      });
      await app.cloudOutboxStore.savePairedTerminal({
        linkedStoreId: 'STORE-OFFLINE-01',
        linkedTerminalId: 'POS-TERM-01',
        linkedOwnerLabel: 'owner@offline.la',
        terminalDeviceToken: token,
        enableCloudSync: true,
      });

      // Perform checkout, void, shift close, and UPS on-battery while WAN is OFFLINE
      const boot = await apiJson<{
        catalog: Array<{ id: string; itemName: string; unitName: string; priceSatang: number }>;
      }>(url, '/api/bootstrap');
      const firstItem = boot.body.catalog[0]!;

      const checkout = await apiJson<{ order: { salesOrderId: string } }>(url, '/api/pos/checkout', {
        method: 'POST',
        body: JSON.stringify({
          idempotencyKey: 'outbox-chk-1',
          orderType: 'TAKEAWAY',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          paymentMethod: 'CASH',
          cashTenderedSatang: firstItem.priceSatang + 5000,
          lines: [
            {
              variantId: firstItem.id,
              itemName: firstItem.itemName,
              unitName: firstItem.unitName,
              quantityMilli: 1000,
              unitPriceSatang: firstItem.priceSatang,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(checkout.status, 200);

      const voided = await apiJson(url, '/api/pos/void', {
        method: 'POST',
        body: JSON.stringify({
          salesOrderId: checkout.body.order.salesOrderId,
          voidReason: 'Customer changed order',
        }),
      });
      assert.equal(voided.status, 200);

      const closed = await apiJson(url, '/api/shift/close-and-reopen', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      assert.equal(closed.status, 200);

      await app.upsMonitor.handleHidPowerReport({
        acPresent: false,
        batteryChargePercent: 55,
        estimatedRuntimeSeconds: 600,
      });

      // Allow non-blocking microtasks to settle
      await new Promise((r) => setTimeout(r, 80));

      // Verify idempotency dedup on identical key
      const dupRes = await app.cloudOutboxStore.enqueueEvent({
        idempotencyKey: `void:${checkout.body.order.salesOrderId}`,
        eventType: 'VOID_ORDER',
        outletId: 'OUTLET-HQ',
        payload: {
          outletId: 'OUTLET-HQ',
          storeName: 'Dup',
          salesOrderId: checkout.body.order.salesOrderId,
          receiptNumber: 'DUP',
          totalSatang: 100,
          currencyCode: 'LAK',
          voidReason: 'Dup',
          voidedByName: 'Owner',
          voidedAtIso: new Date(nowMs).toISOString(),
        },
        nowIso: new Date(nowMs).toISOString(),
      });
      assert.equal(dupRes.enqueued, false);

      const statsOffline = app.cloudOutboxStore.getOutboxStats();
      assert.ok(statsOffline.pending >= 4, `Expected >=4 pending outbox rows, got ${statsOffline.pending}`);
      assert.equal(statsOffline.delivered, 0);

      // Simulate UPS LOW_POWER_READ_ONLY_LOCK -> Worker must pause flush even if WAN comes online
      cloudOnline = true;
      nowMs += 60 * 60 * 1000;
      await app.upsMonitor.handleHidPowerReport({
        acPresent: false,
        batteryChargePercent: 15,
        estimatedRuntimeSeconds: 90,
      });
      const pausedFlush = await app.cloudSyncWorker.flushPendingOnce();
      assert.equal(pausedFlush.skippedReason, 'UPS_LOW_BATTERY_LOCK');
      assert.equal(deliveredBatches.length, 0);

      // Restore AC online -> Flush succeeds with exact Bearer token and all event types
      await app.upsMonitor.handleHidPowerReport({
        acPresent: true,
        batteryChargePercent: 95,
        estimatedRuntimeSeconds: 3600,
      });
      const flushRes = await app.cloudSyncWorker.flushPendingOnce();
      assert.ok(
        flushRes.delivered >= 4,
        `Expected >=4 delivered, got flushRes=${JSON.stringify(flushRes)}, batches=${deliveredBatches.length}, stats=${JSON.stringify(app.cloudOutboxStore.getOutboxStats())}`
      );
      assert.equal(flushRes.failed, 0);
      assert.equal(deliveredBatches.length, 1);
      assert.equal(deliveredBatches[0]!.authHeader, `Bearer ${token}`);

      const eventTypes = new Set(deliveredBatches[0]!.events.map((e) => e.eventType));
      assert.ok(eventTypes.has('DAILY_SUMMARY_SNAPSHOT'));
      assert.ok(eventTypes.has('VOID_ORDER'));
      assert.ok(eventTypes.has('SHIFT_CLOSED'));
      assert.ok(eventTypes.has('UPS_POWER_ALERT'));

      const statsAfter = app.cloudOutboxStore.getOutboxStats();
      assert.equal(statsAfter.pending, 0);
      assert.ok(statsAfter.delivered >= 4);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10D. Verifies Ed25519 signature, blocks tampered/downgrade/untrusted updates, enforces Owner PIN & creates Pre-Update SQLite Snapshot', async () => {
    const tmpDir = makeTempDir('rube-phase10-update-');
    const dbPath = path.join(tmpDir, 'pos.db');
    const keypair = generateEd25519ReleaseKeypair('rube-ed25519-test-key');

    // Create a mock Setup.exe installer payload
    const validInstallerBytes = Buffer.from('MZ-MOCK-RUBE-POS-3.1.2-INSTALLER-PAYLOAD-' + 'A'.repeat(2048));
    const mockInstallerPath = path.join(tmpDir, 'RubeStockPOS_3.1.2_x64_Setup.exe');
    fs.writeFileSync(mockInstallerPath, validInstallerBytes);

    const validManifest = buildSignedReleaseManifestFromFile({
      installerPath: mockInstallerPath,
      version: '3.1.2',
      downloadUrl: 'https://rubepos.com/releases/RubeStockPOS_3.1.2_x64_Setup.exe',
      privateKeyPem: keypair.privateKeyPem,
      keyId: keypair.keyId,
      releaseNotes: {
        lo: 'ປັບປຸງຄວາມໄວ ແລະ ຮອງຮັບ FCM',
        th: 'ปรับปรุงความเร็วและรองรับ FCM',
        en: 'Performance improvements and FCM companion support',
      },
    });
    assert.equal(verifySignedReleaseManifest(validManifest, keypair.publicKeyPem), true);
    assert.equal(compareSemver('3.1.2', '3.1.1'), 1);
    assert.equal(compareSemver('3.1.0', '3.1.1'), -1);
    assert.equal(
      isAllowedHttpsDownloadUrl('http://rubepos.com/setup.exe', ['rubepos.com'], false).ok,
      false
    );
    assert.equal(
      isAllowedHttpsDownloadUrl('https://evil.invalid/setup.exe', ['rubepos.com'], false).ok,
      false
    );

    // Canonical JSON must be independent of key ordering
    const canonical1 = canonicalizeReleaseManifestForSigning(validManifest);
    const reordered = {
      keyId: validManifest.keyId,
      publishedAtIso: validManifest.publishedAtIso,
      releaseNotes: {
        en: validManifest.releaseNotes.en,
        th: validManifest.releaseNotes.th,
        lo: validManifest.releaseNotes.lo,
      },
      minSchemaVersion: validManifest.minSchemaVersion,
      sizeBytes: validManifest.sizeBytes,
      sha256Hex: validManifest.sha256Hex.toUpperCase(),
      downloadUrl: validManifest.downloadUrl,
      version: validManifest.version,
      product: validManifest.product,
      ed25519SignatureBase64: validManifest.ed25519SignatureBase64,
    };
    assert.equal(canonical1, canonicalizeReleaseManifestForSigning(reordered));

    let servedManifest: SignedReleaseManifestDto = validManifest;
    let servedBinary: Buffer = validInstallerBytes;
    const spawnedCalls: Array<{ installerPath: string; args: string[] }> = [];

    const mockFetch: typeof fetch = async (input) => {
      const urlStr = String(input);
      if (urlStr.endsWith('/latest.json')) {
        return new Response(JSON.stringify(servedManifest), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (urlStr.endsWith('.exe')) {
        return new Response(new Uint8Array(servedBinary), {
          status: 200,
          headers: { 'Content-Type': 'application/octet-stream' },
        });
      }
      return new Response('Not Found', { status: 404 });
    };

    const app = new RubePosInteractiveAppServer({
      dbPath,
      cloudFetchFn: mockFetch,
      autoUpdatePublicKeyPem: keypair.publicKeyPem,
      autoUpdateCurrentVersion: '3.1.1',
      autoUpdateSpawnInstallerFn: (installerPath, args) => {
        spawnedCalls.push({ installerPath, args });
      },
    });

    const { url } = await app.start(0, '127.0.0.1');
    try {
      await apiJson(url, '/api/settings/cloud-companion', {
        method: 'POST',
        body: JSON.stringify({
          autoUpdateEnabled: true,
          releaseFeedUrl: 'https://rubepos.com/releases/latest.json',
          allowedDownloadHosts: ['rubepos.com'],
        }),
      });

      // 1. Valid signed 3.1.2 manifest -> verified & available
      const okCheck = await apiJson<{
        checkResult: { updateAvailable: boolean; verifiedSignature: boolean; manifest: SignedReleaseManifestDto | null };
      }>(url, '/api/settings/auto-update/check', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      });
      assert.equal(okCheck.status, 200);
      assert.equal(okCheck.body.checkResult.verifiedSignature, true);
      assert.equal(okCheck.body.checkResult.updateAvailable, true);
      assert.equal(okCheck.body.checkResult.manifest?.version, '3.1.2');

      // 2. Tampered manifest field (version changed without re-signing) -> INVALID_ED25519_SIGNATURE
      servedManifest = { ...validManifest, version: '3.1.9' };
      const tamperedCheck = await apiJson<{
        checkResult: { updateAvailable: boolean; verifiedSignature: boolean; rejectedReason?: string };
      }>(url, '/api/settings/auto-update/check', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      });
      assert.equal(tamperedCheck.body.checkResult.verifiedSignature, false);
      assert.equal(tamperedCheck.body.checkResult.updateAvailable, false);
      assert.equal(tamperedCheck.body.checkResult.rejectedReason, 'INVALID_ED25519_SIGNATURE');

      // 3. Validly signed downgrade (3.1.0 < 3.1.1) -> DOWNGRADE_BLOCKED
      servedManifest = signReleaseManifest(
        {
          product: 'RUBE-STOCK-POS',
          version: '3.1.0',
          downloadUrl: 'https://rubepos.com/releases/RubeStockPOS_3.1.0_x64_Setup.exe',
          sha256Hex: validManifest.sha256Hex,
          sizeBytes: validManifest.sizeBytes,
          minSchemaVersion: 1,
          releaseNotes: validManifest.releaseNotes,
          publishedAtIso: validManifest.publishedAtIso,
          keyId: keypair.keyId,
        },
        keypair.privateKeyPem
      );
      const downgradeCheck = await apiJson<{
        checkResult: { updateAvailable: boolean; rejectedReason?: string };
      }>(url, '/api/settings/auto-update/check', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      });
      assert.equal(downgradeCheck.body.checkResult.updateAvailable, false);
      assert.equal(downgradeCheck.body.checkResult.rejectedReason, 'DOWNGRADE_BLOCKED');

      // 4. Validly signed manifest pointing to untrusted download host -> UNTRUSTED_DOWNLOAD_URL
      servedManifest = signReleaseManifest(
        {
          product: 'RUBE-STOCK-POS',
          version: '3.1.3',
          downloadUrl: 'https://evil-cdn.attacker.invalid/setup.exe',
          sha256Hex: validManifest.sha256Hex,
          sizeBytes: validManifest.sizeBytes,
          minSchemaVersion: 1,
          releaseNotes: validManifest.releaseNotes,
          publishedAtIso: validManifest.publishedAtIso,
          keyId: keypair.keyId,
        },
        keypair.privateKeyPem
      );
      const untrustedHostCheck = await apiJson<{
        checkResult: { updateAvailable: boolean; rejectedReason?: string };
      }>(url, '/api/settings/auto-update/check', {
        method: 'POST',
        body: JSON.stringify({ force: true }),
      });
      assert.equal(untrustedHostCheck.body.checkResult.updateAvailable, false);
      assert.ok(untrustedHostCheck.body.checkResult.rejectedReason?.startsWith('UNTRUSTED_DOWNLOAD_URL'));

      // Restore valid manifest for apply tests
      servedManifest = validManifest;

      // 5. Apply without Owner PIN -> HTTP 403
      const noPinRes = await apiJson(url, '/api/settings/auto-update/apply', {
        method: 'POST',
        body: JSON.stringify({ expectedVersion: '3.1.2' }),
      });
      assert.equal(noPinRes.status, 403);

      // 6. Apply with Cashier PIN ('111111') -> HTTP 403 (must be OWNER)
      const cashierPinRes = await apiJson(url, '/api/settings/auto-update/apply', {
        method: 'POST',
        body: JSON.stringify({ ownerPin: '111111', expectedVersion: '3.1.2' }),
      });
      assert.equal(cashierPinRes.status, 403);

      // 7. Apply while cart has active items -> HTTP 409
      const cartBlockedRes = await apiJson(url, '/api/settings/auto-update/apply', {
        method: 'POST',
        body: JSON.stringify({
          ownerPin: '999999',
          expectedVersion: '3.1.2',
          hasActiveCartItems: true,
        }),
      });
      assert.equal(cartBlockedRes.status, 409);

      // 8. Apply when Setup.exe binary was tampered on CDN (same byte length, corrupted byte -> SHA-256 mismatch)
      const corruptedBytes = Buffer.from(validInstallerBytes);
      corruptedBytes[corruptedBytes.length - 1] = corruptedBytes[corruptedBytes.length - 1]! ^ 0xff;
      servedBinary = corruptedBytes;
      const shaMismatchRes = await apiJson<{ error: string }>(url, '/api/settings/auto-update/apply', {
        method: 'POST',
        body: JSON.stringify({ ownerPin: '999999', expectedVersion: '3.1.2' }),
      });
      assert.equal(shaMismatchRes.status, 422);
      assert.ok(shaMismatchRes.body.error.includes('UPDATE_SHA256_MISMATCH'));
      assert.equal(spawnedCalls.length, 0);

      // 9. Apply with genuine binary + Owner PIN ('999999') -> creates encrypted Pre-Update Snapshot & launches Setup.exe --silent
      servedBinary = validInstallerBytes;
      const applyOk = await apiJson<{
        applyResult: {
          ok: boolean;
          targetVersion: string;
          verifiedSha256Hex: string;
          preUpdateBackupPath: string;
          downloadedInstallerPath: string;
          installerLaunched: boolean;
        };
      }>(url, '/api/settings/auto-update/apply', {
        method: 'POST',
        body: JSON.stringify({ ownerPin: '999999', expectedVersion: '3.1.2' }),
      });
      assert.equal(applyOk.status, 200);
      assert.equal(applyOk.body.applyResult.ok, true);
      assert.equal(applyOk.body.applyResult.targetVersion, '3.1.2');
      assert.equal(
        applyOk.body.applyResult.verifiedSha256Hex,
        createHash('sha256').update(validInstallerBytes).digest('hex')
      );
      assert.equal(applyOk.body.applyResult.installerLaunched, true);
      assert.ok(fs.existsSync(applyOk.body.applyResult.preUpdateBackupPath));
      assert.ok(fs.existsSync(applyOk.body.applyResult.downloadedInstallerPath));
      assert.equal(spawnedCalls.length, 1);
      assert.deepEqual(spawnedCalls[0]!.args, ['--silent']);

      // Verify Pre-Update backup decrypts cleanly with SQLCipher key
      const encBackupBytes = fs.readFileSync(applyOk.body.applyResult.preUpdateBackupPath);
      const plainBackup = SqliteReadWritePoolEngine.decryptUsbBackupPayload(
        encBackupBytes,
        DEV_SQLCIPHER_RAW_HEX_KEY_64
      );
      assert.ok(plainBackup.byteLength > 100);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10E. Enforces strict RBAC on Cloud Companion & Auto-Update API routes when enforceApiSessionAuth is enabled', async () => {
    const tmpDir = makeTempDir('rube-phase10-rbac-');
    const dbPath = path.join(tmpDir, 'pos.db');

    const app = new RubePosInteractiveAppServer({
      dbPath,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');
    try {
      // Unauthenticated request -> 401
      const unauth = await apiJson(url, '/api/settings/cloud-companion');
      assert.equal(unauth.status, 401);

      // Login as CASHIER (PIN 111111) -> 403 on cloud settings
      const cashierLogin = await apiJson<{ sessionToken: string }>(url, '/api/auth/pin-login', {
        method: 'POST',
        body: JSON.stringify({ pin: '111111' }),
      });
      assert.equal(cashierLogin.status, 200);
      const cashierAuth = { Authorization: `Bearer ${cashierLogin.body.sessionToken}` };

      const cashierGet = await apiJson(url, '/api/settings/cloud-companion', {
        headers: cashierAuth,
      });
      assert.equal(cashierGet.status, 403);

      const cashierPost = await apiJson(url, '/api/settings/cloud-companion', {
        method: 'POST',
        headers: cashierAuth,
        body: JSON.stringify({ enabled: true }),
      });
      assert.equal(cashierPost.status, 403);

      // Login as OWNER (PIN 999999) -> 200
      const ownerLogin = await apiJson<{ sessionToken: string }>(url, '/api/auth/pin-login', {
        method: 'POST',
        body: JSON.stringify({ pin: '999999' }),
      });
      assert.equal(ownerLogin.status, 200);
      const ownerAuth = { Authorization: `Bearer ${ownerLogin.body.sessionToken}` };

      const ownerGet = await apiJson(url, '/api/settings/cloud-companion', {
        headers: ownerAuth,
      });
      assert.equal(ownerGet.status, 200);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10F. CLI sign-release-manifest refuses in-repo private keygen and signs valid verifiable latest.json outside repo', async () => {
    const { execFileSync } = await import('node:child_process');
    const tmpDir = makeTempDir('rube-phase10-cli-');
    const keysDir = path.join(tmpDir, 'offline-keys');
    const fakeInstaller = path.join(tmpDir, 'RubeStockPOS_3.2.0_x64_Setup.exe');
    const outManifest = path.join(tmpDir, 'latest.json');
    fs.writeFileSync(fakeInstaller, Buffer.from('MOCK-INSTALLER-3.2.0-BYTES'));

    try {
      // Must refuse writing Ed25519 private key inside repo directory
      assert.throws(() => {
        execFileSync(
          process.execPath,
          ['scripts/sign-release-manifest.ts', 'keygen', '--out-dir', path.resolve('release-keys-test')],
          { stdio: 'pipe' }
        );
      });

      // Keygen outside repo succeeds
      execFileSync(
        process.execPath,
        ['scripts/sign-release-manifest.ts', 'keygen', '--out-dir', keysDir],
        { stdio: 'pipe' }
      );
      const privKeyPath = path.join(keysDir, 'rube-release-ed25519.private.pem');
      const pubKeyPath = path.join(keysDir, 'rube-release-ed25519.public.pem');
      assert.ok(fs.existsSync(privKeyPath));
      assert.ok(fs.existsSync(pubKeyPath));

      // Sign installer -> latest.json verifies against public key
      execFileSync(
        process.execPath,
        [
          'scripts/sign-release-manifest.ts',
          'sign',
          '--installer',
          fakeInstaller,
          '--version',
          '3.2.0',
          '--download-url',
          'https://rubepos.com/releases/RubeStockPOS_3.2.0_x64_Setup.exe',
          '--private-key',
          privKeyPath,
          '--out',
          outManifest,
        ],
        { stdio: 'pipe' }
      );
      assert.ok(fs.existsSync(outManifest));
      const signed = JSON.parse(fs.readFileSync(outManifest, 'utf8')) as SignedReleaseManifestDto;
      const pubKeyPem = fs.readFileSync(pubKeyPath, 'utf8');
      assert.equal(signed.version, '3.2.0');
      assert.equal(verifySignedReleaseManifest(signed, pubKeyPem), true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('10G. React SSR renders CloudCompanionSettingsCard & AutoUpdateSettingsCard across lo/th/en with zero Thai leakage, valid search keywords & localized server errors', async () => {
    const esbuild = await import('esbuild');
    const React = (await import('react')).default;
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createRequire } = await import('node:module');
    const { DEFAULT_LA_FISCAL_CONFIG, DEFAULT_TH_FISCAL_CONFIG } = await import(
      '../../packages/shared-contracts/src/currency.ts'
    );
    const { getSettingsSearchHaystack } = await import(
      '../../packages/ui-presentation/src/app/i18n/translations.ts'
    );
    const { localizeServerMessage } = await import(
      '../../packages/ui-presentation/src/server/server-error-i18n.ts'
    );

    // 1. Verify trilingual Settings search haystacks find Cloud Companion & Auto-Update in lo, th, and en
    const cloudHay = getSettingsSearchHaystack('cloud_companion');
    assert.ok(cloudHay.includes('fcm') && cloudHay.includes('pwa') && cloudHay.includes('ມືຖື') && cloudHay.includes('มือถือ'));
    const updateHay = getSettingsSearchHaystack('auto_update');
    assert.ok(updateHay.includes('ed25519') && updateHay.includes('ອັບເດດ') && updateHay.includes('อัปเดต'));

    // 2. Verify all Phase 1 server error messages localize cleanly to lo & en with zero Thai characters
    const thaiRegex = /[\u0E00-\u0E7F]/;
    const sampleErrors = [
      'HTTP 403 Forbidden: ต้องกรอกรหัส PIN ของเจ้าของร้าน (OWNER) เพื่อยืนยันการติดตั้งอัปเดต',
      'HTTP 403 Forbidden: ต้องใช้รหัส PIN ของเจ้าของร้าน (OWNER) เท่านั้นในการติดตั้งอัปเดตโปรแกรม',
      'HTTP 409 Conflict: กรุณาชำระเงินหรือพักบิลที่ค้างในตะกร้าก่อนเริ่มอัปเดตโปรแกรม',
      'HTTP 422 Unprocessable Entity: UPDATE_SHA256_MISMATCH — ไฟล์ติดตั้งไม่ตรงกับลายเซ็น Ed25519 ยกเลิกการติดตั้งเพื่อความปลอดภัย',
      'HTTP 400 Bad Request: Cloud API URL ไม่ถูกต้องหรือต้องใช้ HTTPS (HTTPS_REQUIRED_FOR_CLOUD_API)',
      'HTTP 502 Bad Gateway: ไม่สามารถโหลด Release Feed ได้ (HTTP 503)',
      'HTTP 422 Unprocessable Entity: ไม่สามารถอัปเดตได้ (DOWNGRADE_BLOCKED)',
    ];
    for (const msg of sampleErrors) {
      for (const loc of ['lo', 'en'] as const) {
        const localized = localizeServerMessage(msg, loc);
        assert.equal(
          thaiRegex.test(localized),
          false,
          `Thai script leaked in localized server error (${loc}): ${localized}`
        );
      }
    }

    // 3. Bundle and SSR-render CloudCompanionSettingsCard + AutoUpdateSettingsCard across lo / en / th
    const appDir = path.resolve('packages/ui-presentation/src/app');
    const entrySource = [
      `export { I18nProvider } from ${JSON.stringify(path.join(appDir, 'i18n/index.tsx'))};`,
      `export { CloudCompanionSettingsCard, AutoUpdateSettingsCard } from ${JSON.stringify(path.join(appDir, 'components/CloudCompanionSettingsCard.tsx'))};`,
    ].join('\n');

    const built = await esbuild.build({
      stdin: { contents: entrySource, resolveDir: appDir, loader: 'tsx' },
      bundle: true,
      write: false,
      platform: 'node',
      format: 'cjs',
      jsx: 'automatic',
      packages: 'external',
      logLevel: 'silent',
    });

    const req = createRequire(import.meta.url);
    const mod: { exports: Record<string, unknown> } = { exports: {} };
    new Function('exports', 'require', 'module', built.outputFiles[0]!.text)(mod.exports, req, mod);

    const I18nProvider = mod.exports.I18nProvider as React.FC<{
      fiscalConfig?: unknown;
      overrideLocale?: 'th' | 'lo' | 'en';
      children?: React.ReactNode;
    }>;
    const CloudCompanionSettingsCard = mod.exports.CloudCompanionSettingsCard as React.FC<Record<string, unknown>>;
    const AutoUpdateSettingsCard = mod.exports.AutoUpdateSettingsCard as React.FC<Record<string, unknown>>;

    const linkedStatus = {
      config: {
        enabled: true,
        apiBaseUrl: 'https://rubepos.com/api/cloud',
        webPortalBaseUrl: 'https://rubepos.com',
        linkedStoreId: 'STORE-VT-01',
        linkedTerminalId: 'POS-TERM-01',
        linkedOwnerLabel: 'owner@rubepos.la',
        linkedAtIso: '2026-12-01T08:00:00.000Z',
        syncIntervalSeconds: 30,
        alertToggles: {
          voidOrder: true,
          shiftClosed: true,
          lowStock: true,
          upsPowerAlert: true,
        },
        autoUpdateEnabled: true,
        releaseFeedUrl: 'https://rubepos.com/releases/latest.json',
        allowedDownloadHosts: ['rubepos.com'],
        lastCheckedUpdateAtIso: '2026-12-01T09:00:00.000Z',
        lastDeliveredAtIso: '2026-12-01T09:05:00.000Z',
        lastSyncError: null,
      },
      hasTerminalToken: true,
      pendingOutboxCount: 2,
      deliveredOutboxCount: 14,
      failedOutboxCount: 0,
      workerRunning: true,
      pausedByUpsLowBattery: true,
      currentAppVersion: '3.1.1',
    };

    for (const loc of ['lo', 'en', 'th'] as const) {
      const fiscalConfig = loc === 'lo' ? DEFAULT_LA_FISCAL_CONFIG : DEFAULT_TH_FISCAL_CONFIG;

      const htmlCloudOffline = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { fiscalConfig, overrideLocale: loc },
          React.createElement(CloudCompanionSettingsCard, {
            outletId: 'OUTLET-HQ',
            isOwner: true,
            onRefreshState: async () => {},
            onToast: () => {},
          })
        )
      );

      const htmlCloudLinked = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { fiscalConfig, overrideLocale: loc },
          React.createElement(CloudCompanionSettingsCard, {
            outletId: 'OUTLET-HQ',
            initialStatus: linkedStatus,
            isOwner: true,
            onRefreshState: async () => {},
            onToast: () => {},
          })
        )
      );

      const htmlAutoUpdate = renderToStaticMarkup(
        React.createElement(
          I18nProvider,
          { fiscalConfig, overrideLocale: loc },
          React.createElement(AutoUpdateSettingsCard, {
            initialStatus: linkedStatus,
            isOwner: false,
            hasActiveCartItems: true,
            onRefreshState: async () => {},
            onToast: () => {},
          })
        )
      );

      for (const [label, html] of [
        ['CloudCompanion(offline)', htmlCloudOffline],
        ['CloudCompanion(linked)', htmlCloudLinked],
        ['AutoUpdate', htmlAutoUpdate],
      ] as const) {
        assert.ok(html.length > 200, `Expected non-empty SSR HTML for ${label}`);
        // Native <dialog> must not carry redundant role="dialog" or aria-modal
        assert.equal(html.includes('role="dialog"'), false, `Redundant role="dialog" found in ${label}`);
        assert.equal(html.includes('aria-modal='), false, `Redundant aria-modal found in ${label}`);
        if (loc === 'lo' || loc === 'en') {
          assert.equal(
            thaiRegex.test(html),
            false,
            `Thai script leaked into ${label} under locale=${loc}`
          );
        }
      }

      assert.ok(htmlCloudLinked.includes('owner@rubepos.la'));
      assert.ok(htmlAutoUpdate.includes('v3.1.1'));
      assert.ok(htmlAutoUpdate.includes('OWNER'));
    }
  });
});
