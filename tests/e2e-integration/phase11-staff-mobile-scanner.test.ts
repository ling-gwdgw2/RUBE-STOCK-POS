/**
 * RUBE-STOCK-POS v3.1.1 Phase 11 E2E Integration Tests:
 * Staff Mobile Barcode Scanner (Isolated Port 4175, Local HTTPS, QR Pairing, 3-Tier Auto-Fill, Draft Approval Queue)
 */

import { describe, it } from 'node:test';
import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import * as tls from 'node:tls';
import { RubePosInteractiveAppServer } from '../../packages/ui-presentation/src/server/pos-desktop-server.ts';
import { generateLocalSelfSignedTlsCert } from '../../packages/ui-presentation/src/server/local-tls-cert.ts';
import { parseMasterCatalogCsv } from '../../packages/shared-contracts/src/staff-scanner.ts';

// Minimal valid 1x1 PNG data URL for deterministic image upload tests
const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0ioAAAAASUVORK5CYII=';

function httpsRequestInsecure(
  urlStr: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  buffer: Buffer;
  text: string;
  json: () => unknown;
}> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: Number(u.port),
        path: `${u.pathname}${u.search}`,
        method: options?.method ?? 'GET',
        headers: options?.headers,
        rejectUnauthorized: false, // Self-signed Local LAN cert
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          const text = buffer.toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            buffer,
            text,
            json: () => JSON.parse(text),
          });
        });
      }
    );
    req.on('error', reject);
    if (options?.body) req.write(options.body);
    req.end();
  });
}

function fetchPeerCertPem(port: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      { host: '127.0.0.1', port, rejectUnauthorized: false },
      () => {
        const raw = socket.getPeerCertificate(false)?.raw;
        socket.end();
        if (!raw) {
          reject(new Error('No peer TLS certificate received'));
          return;
        }
        const b64 = raw.toString('base64').match(/.{1,64}/g)!.join('\n');
        resolve(`-----BEGIN CERTIFICATE-----\n${b64}\n-----END CERTIFICATE-----\n`);
      }
    );
    socket.on('error', reject);
  });
}

function sendRawTlsHttp(port: number, rawRequest: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const socket = tls.connect(
      { host: '127.0.0.1', port, rejectUnauthorized: false },
      () => {
        socket.write(rawRequest);
      }
    );
    const chunks: Buffer[] = [];
    socket.on('data', (c: Buffer) => chunks.push(c));
    socket.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    socket.on('error', reject);
    socket.setTimeout(3000, () => {
      socket.end();
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
  });
}

describe('Phase 11: Staff Mobile Barcode Scanner, Local HTTPS, 3-Tier Lookup & Draft Approval Queue', () => {
  it('11A. Generates valid pure-Node ECDSA P-256 X.509 v3 Local HTTPS cert with SAN IPs', () => {
    const bundle = generateLocalSelfSignedTlsCert({ lanIpv4s: ['192.168.10.25', '10.0.0.5'] });
    const x509 = new crypto.X509Certificate(bundle.certPem);
    assert.equal(x509.verify(x509.publicKey), true, 'Self-signed X.509 signature must verify');
    assert.equal(x509.fingerprint256, bundle.fingerprintSha256);
    assert.ok(x509.subjectAltName?.includes('IP Address:127.0.0.1'));
    assert.ok(x509.subjectAltName?.includes('IP Address:192.168.10.25'));
    assert.ok(x509.subjectAltName?.includes('DNS:localhost'));
  });

  it('11B. Parses Offline Master CSV with Thai/Lao/English headers and UTF-8 BOM', () => {
    const csv = [
      '\uFEFFบาร์โค้ด,ชื่อสินค้า,หน่วยนับ,ยี่ห้อ,หมวดหมู่',
      '8851952350161,"น้ำดื่มคริสตัล 600 มล.",ขวด,Crystal,เครื่องดื่ม',
      '8850123456789,ขนมเลย์รสดั้งเดิม 48 กรัม,ซอง,Lays,ขนม',
      'bad,skip-too-short,ชิ้น,,',
    ].join('\n');
    const entries = parseMasterCatalogCsv(csv);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]?.barcode, '8851952350161');
    assert.equal(entries[0]?.itemName, 'น้ำดื่มคริสตัล 600 มล.');
    assert.equal(entries[0]?.unitName, 'ขวด');
    assert.equal(entries[1]?.barcode, '8850123456789');
  });

  it('11C. Full E2E flow: Air-Gapped default -> Local HTTPS start -> Zero-Trust 403 -> QR Pair -> 3-Tier Lookup -> Draft Submit -> Desktop Approve & Revoke', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-staff-scan-'));
    const dbPath = path.join(tmpDir, 'test.db');

    let externalLookupCalls = 0;
    const mockFetch: typeof fetch = async (input) => {
      externalLookupCalls += 1;
      const urlStr = String(input);
      if (urlStr.includes('8850999888777')) {
        return new Response(
          JSON.stringify({
            status: 1,
            product: {
              product_name_th: 'ชาเขียวโออิชิ น้ำผึ้งมะนาว',
              brands: 'Oishi',
              quantity: '380 ml',
              categories: 'Beverages',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(JSON.stringify({ status: 0 }), { status: 200 });
    };

    const app = new RubePosInteractiveAppServer({
      dbPath,
      enforceApiSessionAuth: false,
      staffScannerFetchFn: mockFetch,
    });

    try {
      const started = await app.start(0, '127.0.0.1');
      const posBase = started.url;

      // 1. Air-gapped default: Staff Scanner Server MUST be OFF by default
      const initStateRes = await fetch(`${posBase}/api/staff-scanner/state`);
      assert.equal(initStateRes.status, 200);
      const initState = (await initStateRes.json()) as {
        config: { enabled: boolean; enableOnlineOpenFoodFactsLookup: boolean };
        status: { running: boolean; pendingDraftsCount: number };
      };
      assert.equal(initState.config.enabled, false);
      assert.equal(initState.config.enableOnlineOpenFoodFactsLookup, false);
      assert.equal(initState.status.running, false);

      // 2. Enable Staff LAN Server on an ephemeral high port with Local HTTPS enabled
      const staffPort = 44000 + Math.floor(Math.random() * 5000);
      const enableRes = await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          port: staffPort,
          useHttps: true,
          enableOnlineOpenFoodFactsLookup: false,
        }),
      });
      assert.equal(enableRes.status, 200);
      const enabledState = (await enableRes.json()) as {
        status: { running: boolean; protocol: string; port: number; pairingCode: string };
      };
      assert.equal(enabledState.status.running, true);
      assert.equal(enabledState.status.protocol, 'https');
      assert.equal(enabledState.status.port, staffPort);

      const staffBase = `https://127.0.0.1:${staffPort}`;

      // 3. Zero-Trust isolation: POS/Admin routes MUST return 403 on Staff LAN HTTPS port
      const forbiddenBootstrap = await httpsRequestInsecure(`${staffBase}/api/bootstrap`);
      assert.equal(forbiddenBootstrap.status, 403);
      const forbiddenCatalog = await httpsRequestInsecure(`${staffBase}/api/catalog/variant`, {
        method: 'POST',
        body: '{}',
      });
      assert.equal(forbiddenCatalog.status, 403);

      // 4. Staff HTML app & compiled offline scanner JS asset load cleanly over Local HTTPS
      const htmlRes = await httpsRequestInsecure(`${staffBase}/staff`);
      assert.equal(htmlRes.status, 200);
      assert.ok(htmlRes.text.includes('/staff-assets/staff-scanner.js'));
      const jsAssetRes = await httpsRequestInsecure(`${staffBase}/staff-assets/staff-scanner.js`);
      assert.equal(jsAssetRes.status, 200);
      assert.ok(jsAssetRes.text.length > 50_000, 'Offline bundled ZXing scanner JS should be served');

      // 5. Reject invalid pairing code, then pair cleanly with valid QR pairing code
      const badPair = await httpsRequestInsecure(`${staffBase}/staff-api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: 'WRONG999', deviceName: 'Rogue Phone' }),
      });
      assert.equal(badPair.status, 401);

      const goodPair = await httpsRequestInsecure(`${staffBase}/staff-api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pairingCode: enabledState.status.pairingCode,
          deviceName: 'มือถือแอน (คลัง)',
        }),
      });
      assert.equal(goodPair.status, 200);
      const pairBody = goodPair.json() as {
        device: { deviceId: string; deviceName: string };
        deviceToken: string;
      };
      assert.ok(pairBody.deviceToken.startsWith('stf_'));
      const staffHeaders = {
        'Content-Type': 'application/json',
        'X-Staff-Device-Token': pairBody.deviceToken,
      };

      // 6. Session fetch returns categories & store currency
      const sessRes = await httpsRequestInsecure(`${staffBase}/staff-api/session`, {
        headers: staffHeaders,
      });
      assert.equal(sessRes.status, 200);
      const sess = sessRes.json() as {
        categories: Array<{ id: string; name: string }>;
      };
      assert.ok(sess.categories.length > 0);
      const firstCategoryId = sess.categories[0]!.id;

      // 7. Import Offline Master CSV dictionary (Tier 2) and test 3-Tier Auto-Fill
      const importCsvRes = await fetch(`${posBase}/api/staff-scanner/master-catalog/import`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          csvText: 'barcode,name,unit\n8851112223334,นมจืดเมจิ 200 มล.,ขวด\n',
        }),
      });
      assert.equal(importCsvRes.status, 200);

      // Tier 2 hit (Offline Master CSV)
      const lookupTier2 = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8851112223334`,
        { headers: staffHeaders }
      );
      assert.equal(lookupTier2.status, 200);
      const t2Body = lookupTier2.json() as { tier: string; suggestion?: { itemName: string; unitName?: string } };
      assert.equal(t2Body.tier, 'OFFLINE_MASTER');
      assert.equal(t2Body.suggestion?.itemName, 'นมจืดเมจิ 200 มล.');
      assert.equal(t2Body.suggestion?.unitName, 'ขวด');

      // Tier 3 MUST NOT call network while opt-in is OFF
      const lookupOffDisabled = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8850999888777`,
        { headers: staffHeaders }
      );
      assert.equal((lookupOffDisabled.json() as { tier: string }).tier, 'NOT_FOUND');
      assert.equal(externalLookupCalls, 0);

      // Enable Opt-In Open Food Facts -> Tier 3 returns auto-fill suggestion
      await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enableOnlineOpenFoodFactsLookup: true }),
      });
      const lookupTier3 = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8850999888777`,
        { headers: staffHeaders }
      );
      const t3Body = lookupTier3.json() as { tier: string; suggestion?: { itemName: string; unitName?: string } };
      assert.equal(t3Body.tier, 'OPEN_FOOD_FACTS');
      assert.ok(t3Body.suggestion?.itemName.includes('ชาเขียวโออิชิ'));
      assert.equal(t3Body.suggestion?.unitName, 'ขวด');
      assert.equal(externalLookupCalls, 1);

      // 8. Submit Draft validation: missing photo on CREATE MUST be rejected (400)
      const missingPhotoDraft = await httpsRequestInsecure(`${staffBase}/staff-api/drafts`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          mode: 'CREATE',
          barcode: '8851112223334',
          itemName: 'นมจืดเมจิ 200 มล.',
          categoryId: firstCategoryId,
          unitName: 'ขวด',
          priceSatang: 1500,
          costMicroBaht: 10_000_000,
          receiveQtyMilli: 24_000,
        }),
      });
      assert.equal(missingPhotoDraft.status, 400);

      // 9. Submit valid full CREATE draft with photo
      const createDraftRes = await httpsRequestInsecure(`${staffBase}/staff-api/drafts`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          mode: 'CREATE',
          barcode: '8851112223334',
          itemName: 'นมจืดเมจิ 200 มล.',
          categoryId: firstCategoryId,
          categoryName: sess.categories[0]!.name,
          unitName: 'ขวด',
          priceSatang: 1500,
          costMicroBaht: 10_000_000,
          receiveQtyMilli: 24_000,
          notes: 'ล็อตเช้า ตู้แช่ A1',
          imageDataUrl: TINY_PNG_DATA_URL,
          lookupSource: 'OFFLINE_MASTER',
        }),
      });
      assert.equal(createDraftRes.status, 201);
      const createdDraft = (createDraftRes.json() as { draft: { draftId: string; status: string } }).draft;
      assert.equal(createdDraft.status, 'PENDING');

      // Bootstrap reflects pending badge count = 1
      const bootPending = (await (await fetch(`${posBase}/api/bootstrap`)).json()) as {
        staffPendingDraftsCount: number;
      };
      assert.equal(bootPending.staffPendingDraftsCount, 1);

      // 10. Desktop Owner approves draft (with price override ฿16.00) -> creates item, saves photo & opening stock
      const approveRes = await fetch(`${posBase}/api/staff-scanner/drafts/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          draftId: createdDraft.draftId,
          overrides: { priceSatang: 1600 },
        }),
      });
      assert.equal(approveRes.status, 200);
      const approveBody = (await approveRes.json()) as {
        variant: { id: string; barcode: string; priceSatang: number; inStockMilli: number; imageUrl: string | null };
        pendingCount: number;
      };
      assert.equal(approveBody.pendingCount, 0);
      assert.equal(approveBody.variant.barcode, '8851112223334');
      assert.equal(approveBody.variant.priceSatang, 1600);
      assert.equal(approveBody.variant.inStockMilli, 24_000);
      assert.ok(approveBody.variant.imageUrl, 'Approved draft photo should be persisted and linked');

      // 11. Now scanning the same barcode hits Tier 1 (LOCAL_STORE), and submitting an UPDATE draft adds stock on approval
      const lookupTier1 = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8851112223334`,
        { headers: staffHeaders }
      );
      const t1Body = lookupTier1.json() as { tier: string; existingVariant?: { id: string; inStockMilli: number } };
      assert.equal(t1Body.tier, 'LOCAL_STORE');
      assert.equal(t1Body.existingVariant?.id, approveBody.variant.id);
      assert.equal(t1Body.existingVariant?.inStockMilli, 24_000);

      const restockDraftRes = await httpsRequestInsecure(`${staffBase}/staff-api/drafts`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          mode: 'UPDATE',
          existingVariantId: approveBody.variant.id,
          barcode: '8851112223334',
          itemName: 'นมจืดเมจิ 200 มล.',
          categoryId: firstCategoryId,
          unitName: 'ขวด',
          priceSatang: 1600,
          costMicroBaht: 10_000_000,
          receiveQtyMilli: 12_000, // +12 bottles
          lookupSource: 'LOCAL_STORE',
        }),
      });
      assert.equal(restockDraftRes.status, 201);

      const approveAllRes = await fetch(`${posBase}/api/staff-scanner/drafts/approve-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      assert.equal(approveAllRes.status, 200);
      const approveAllBody = (await approveAllRes.json()) as { approvedCount: number; pendingCount: number };
      assert.equal(approveAllBody.approvedCount, 1);
      assert.equal(approveAllBody.pendingCount, 0);

      // Verify updated stock = 24 + 12 = 36 bottles AND ledger conservation invariant holds 100%
      const bootAfter = (await (await fetch(`${posBase}/api/bootstrap`)).json()) as {
        catalogDetailed: Array<{ id: string; inStockMilli: number }>;
        ledgerInvariant: { valid: boolean };
      };
      const updatedVar = bootAfter.catalogDetailed.find((v) => v.id === approveBody.variant.id);
      assert.equal(updatedVar?.inStockMilli, 36_000);
      assert.equal(bootAfter.ledgerInvariant.valid, true);

      // 12. Revoking staff phone immediately blocks future calls with 401
      const revokeRes = await fetch(`${posBase}/api/staff-scanner/devices/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ deviceId: pairBody.device.deviceId }),
      });
      assert.equal(revokeRes.status, 200);

      const blockedAfterRevoke = await httpsRequestInsecure(`${staffBase}/staff-api/session`, {
        headers: staffHeaders,
      });
      assert.equal(blockedAfterRevoke.status, 401);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('11D. Regression: Offline Lao font 200, CSP/X-Frame-Options, malformed Host DoS immunity & customHostOverride DNS SAN refresh', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-staff-reg-11d-'));
    const dbPath = path.join(tmpDir, 'test.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      enforceApiSessionAuth: false,
    });

    try {
      const started = await app.start(0, '127.0.0.1');
      const posBase = started.url;
      const staffPort = 44000 + Math.floor(Math.random() * 5000);

      const enableRes = await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, port: staffPort, useHttps: true }),
      });
      assert.equal(enableRes.status, 200);
      const staffBase = `https://127.0.0.1:${staffPort}`;

      // 1. Offline Lao font must serve HTTP 200 font/woff2 (regression for missing callerDir -> 500)
      const fontRes = await httpsRequestInsecure(`${staffBase}/fonts/noto-sans-lao-400.woff2`);
      assert.equal(fontRes.status, 200, 'Offline Noto Sans Lao WOFF2 font must return 200');
      assert.equal(fontRes.headers['content-type'], 'font/woff2');
      assert.equal(fontRes.buffer.subarray(0, 4).toString('ascii'), 'wOF2');

      // 2. HTML security headers + case-insensitive /API/ 403 isolation
      const htmlRes = await httpsRequestInsecure(`${staffBase}/staff`);
      assert.equal(htmlRes.status, 200);
      assert.equal(htmlRes.headers['x-frame-options'], 'DENY');
      assert.ok(String(htmlRes.headers['content-security-policy'] ?? '').includes("frame-ancestors 'none'"));

      const upperApiRes = await httpsRequestInsecure(`${staffBase}/API/bootstrap`);
      assert.equal(upperApiRes.status, 403);

      // 3. Malformed Host header over LAN must NOT crash the process with unhandledRejection
      let unhandledErr: unknown = null;
      const onUnhandled = (err: unknown) => {
        unhandledErr = err;
      };
      process.once('unhandledRejection', onUnhandled);
      try {
        const rawResp = await sendRawTlsHttp(
          staffPort,
          'GET /staff HTTP/1.1\r\nHost: bad host:99999\r\nConnection: close\r\n\r\n'
        );
        assert.ok(
          rawResp.startsWith('HTTP/1.1 200') || rawResp.startsWith('HTTP/1.1 400'),
          `Expected graceful HTTP response for malformed Host, got: ${rawResp.slice(0, 40)}`
        );
      } finally {
        process.removeListener('unhandledRejection', onUnhandled);
      }
      assert.equal(unhandledErr, null, 'Malformed Host header must not trigger unhandledRejection');

      // 4. Updating customHostOverride to a DNS hostname while running regenerates TLS cert with dNSName SAN
      const hostRes = await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ customHostOverride: 'pos-yard.local' }),
      });
      assert.equal(hostRes.status, 200);
      const updatedPem = await fetchPeerCertPem(staffPort);
      const x509 = new crypto.X509Certificate(updatedPem);
      assert.ok(
        x509.subjectAltName?.includes('DNS:pos-yard.local'),
        `Expected DNS:pos-yard.local in SAN, got: ${x509.subjectAltName}`
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('11E. Regression: /api/bootstrap redacts pairingCode & pairingQrUrl for CASHIER/KITCHEN roles under enforceApiSessionAuth', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-staff-reg-11e-'));
    const dbPath = path.join(tmpDir, 'test.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      enforceApiSessionAuth: true,
    });

    try {
      const started = await app.start(0, '127.0.0.1');
      const posBase = started.url;
      const staffPort = 44000 + Math.floor(Math.random() * 5000);

      const pinLogin = async (pin: string, userId: string) => {
        const res = await fetch(`${posBase}/api/auth/pin-login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ pin, userId }),
        });
        assert.equal(res.status, 200);
        const body = (await res.json()) as { sessionToken: string };
        return {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${body.sessionToken}`,
        };
      };

      const ownerHeaders = await pinLogin('999999', 'USR-OWNER-01');
      const createStaff = async (username: string, role: string, pin: string) => {
        const res = await fetch(`${posBase}/api/auth/users`, {
          method: 'POST',
          headers: ownerHeaders,
          body: JSON.stringify({ username, displayName: username, role, pin, active: true }),
        });
        assert.equal(res.status, 200);
        return ((await res.json()) as { user: { id: string } }).user.id;
      };

      const cashierId = await createStaff('cash11e', 'CASHIER', '222222');
      const kitchenId = await createStaff('kit11e', 'KITCHEN', '333333');
      const whId = await createStaff('wh11e', 'WAREHOUSE', '444444');

      const cashierHeaders = await pinLogin('222222', cashierId);
      const kitchenHeaders = await pinLogin('333333', kitchenId);
      const whHeaders = await pinLogin('444444', whId);

      const cfgRes = await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: ownerHeaders,
        body: JSON.stringify({ enabled: true, port: staffPort, useHttps: true }),
      });
      assert.equal(cfgRes.status, 200);

      // OWNER & WAREHOUSE can see live pairingCode and pairingQrUrl in /api/bootstrap
      for (const hdrs of [ownerHeaders, whHeaders]) {
        const b = (await (await fetch(`${posBase}/api/bootstrap`, { headers: hdrs })).json()) as {
          staffScannerStatus: { pairingCode: string; pairingQrUrl: string };
        };
        assert.ok(b.staffScannerStatus.pairingCode.length >= 8);
        assert.ok(b.staffScannerStatus.pairingQrUrl.includes(b.staffScannerStatus.pairingCode));
      }

      // CASHIER & KITCHEN MUST receive redacted pairingCode/pairingQrUrl AND 403 on /api/staff-scanner/state
      for (const hdrs of [cashierHeaders, kitchenHeaders]) {
        const b = (await (await fetch(`${posBase}/api/bootstrap`, { headers: hdrs })).json()) as {
          staffScannerStatus: { pairingCode: string; pairingQrUrl: string; running: boolean };
        };
        assert.equal(b.staffScannerStatus.running, true);
        assert.equal(b.staffScannerStatus.pairingCode, '');
        assert.equal(b.staffScannerStatus.pairingQrUrl, '');

        const stateRes = await fetch(`${posBase}/api/staff-scanner/state`, { headers: hdrs });
        assert.equal(stateRes.status, 403);
      }
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('11F. Regression: Base64 stripping on review, approve-all overrides, empty-name 400, zero-Thai lo/en errors & SPA guards', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-staff-reg-11f-'));
    const dbPath = path.join(tmpDir, 'test.db');

    const mockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          status: 1,
          product: {
            product_name: 'Sparkling Water',
            brands: 'Aqua',
            quantity: '500 ml',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );

    const app = new RubePosInteractiveAppServer({
      dbPath,
      enforceApiSessionAuth: false,
      staffScannerFetchFn: mockFetch,
    });

    try {
      const started = await app.start(0, '127.0.0.1');
      const posBase = started.url;
      const staffPort = 44000 + Math.floor(Math.random() * 5000);

      const cfgRes = await fetch(`${posBase}/api/staff-scanner/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          enabled: true,
          port: staffPort,
          useHttps: true,
          enableOnlineOpenFoodFactsLookup: true,
        }),
      });
      const cfgBody = (await cfgRes.json()) as { status: { pairingCode: string } };
      const staffBase = `https://127.0.0.1:${staffPort}`;

      // 1. Zero Thai leakage in Lao (`lo`) and English (`en`) error responses on port 4175
      const thaiCharRe = /[\u0E00-\u0E7F]/;
      for (const locale of ['lo', 'en'] as const) {
        const badPair = await httpsRequestInsecure(`${staffBase}/staff-api/pair`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Rube-Locale': locale },
          body: JSON.stringify({ pairingCode: 'NOPE9999', deviceName: 'Test' }),
        });
        assert.equal(badPair.status, 401);
        const errMsg = String((badPair.json() as { error: string }).error);
        assert.equal(thaiCharRe.test(errMsg), false, `Thai leaked in ${locale} pair error: ${errMsg}`);

        const noToken = await httpsRequestInsecure(`${staffBase}/staff-api/session`, {
          headers: { 'X-Rube-Locale': locale },
        });
        assert.equal(noToken.status, 401);
        const tokErr = String((noToken.json() as { error: string }).error);
        assert.equal(thaiCharRe.test(tokErr), false, `Thai leaked in ${locale} auth error: ${tokErr}`);
      }

      // Pair device
      const pairRes = await httpsRequestInsecure(`${staffBase}/staff-api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode: cfgBody.status.pairingCode, deviceName: 'Phone 11F' }),
      });
      const { deviceToken } = pairRes.json() as { deviceToken: string };
      const staffHeaders = {
        'Content-Type': 'application/json',
        'X-Staff-Device-Token': deviceToken,
      };

      // 2. Tier 3 unit inference respects request locale (lo -> ຕຸກ, en -> bottle)
      const loLookup = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8850111222333`,
        { headers: { ...staffHeaders, 'X-Rube-Locale': 'lo' } }
      );
      assert.equal(
        (loLookup.json() as { suggestion?: { unitName?: string } }).suggestion?.unitName,
        'ຕຸກ'
      );
      const enLookup = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8850111222333`,
        { headers: { ...staffHeaders, 'X-Rube-Locale': 'en' } }
      );
      assert.equal(
        (enLookup.json() as { suggestion?: { unitName?: string } }).suggestion?.unitName,
        'bottle'
      );

      // Fetch first category id
      const sess = (
        await httpsRequestInsecure(`${staffBase}/staff-api/session`, { headers: staffHeaders })
      ).json() as { categories: Array<{ id: string; name: string }> };
      const catId = sess.categories[0]!.id;

      // 3. Submit 2 drafts with base64 photos
      const submitOne = async (barcode: string, itemName: string) => {
        const res = await httpsRequestInsecure(`${staffBase}/staff-api/drafts`, {
          method: 'POST',
          headers: staffHeaders,
          body: JSON.stringify({
            mode: 'CREATE',
            barcode,
            itemName,
            categoryId: catId,
            unitName: 'ขวด',
            priceSatang: 2000,
            costMicroBaht: 12_000_000,
            receiveQtyMilli: 10_000,
            imageDataUrl: TINY_PNG_DATA_URL,
          }),
        });
        assert.equal(res.status, 201);
        return (res.json() as { draft: { draftId: string } }).draft.draftId;
      };

      const draftRejectId = await submitOne('8857770000001', 'Draft To Reject');
      const draftApproveAllId = await submitOne('8857770000002', 'Draft Inline Edited');

      // 4. Reject draft #1 -> imageDataUrl MUST be stripped from state & persisted JSON
      const rejRes = await fetch(`${posBase}/api/staff-scanner/drafts/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ draftId: draftRejectId, reason: 'Blurry photo' }),
      });
      assert.equal(rejRes.status, 200);
      const rejBody = (await rejRes.json()) as { draft: { imageDataUrl: string | null } };
      assert.equal(rejBody.draft.imageDataUrl, null, 'Rejected draft must strip base64 imageDataUrl');

      // 5. Empty itemName override MUST return 400 (and localized cleanly in lo/en)
      const emptyNameRes = await fetch(`${posBase}/api/staff-scanner/drafts/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Rube-Locale': 'en' },
        body: JSON.stringify({ draftId: draftApproveAllId, overrides: { itemName: '   ' } }),
      });
      assert.equal(emptyNameRes.status, 400);
      const emptyErr = String(((await emptyNameRes.json()) as { error: string }).error);
      assert.equal(thaiCharRe.test(emptyErr), false, `Thai leaked in EN approve error: ${emptyErr}`);

      // 6. Approve All honors inline overridesByDraftId & strips base64 while linking approvedImageUrl
      const approveAllRes = await fetch(`${posBase}/api/staff-scanner/drafts/approve-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          overridesByDraftId: {
            [draftApproveAllId]: {
              itemName: 'Edited Via Approve All',
              priceSatang: 2500,
              receiveQtyMilli: 15_000,
            },
          },
        }),
      });
      assert.equal(approveAllRes.status, 200);
      const approveAllBody = (await approveAllRes.json()) as {
        approvedCount: number;
        drafts: Array<{ draftId: string; status: string; imageDataUrl: string | null; approvedImageUrl?: string | null }>;
      };
      assert.equal(approveAllBody.approvedCount, 1);
      const approvedDraft = approveAllBody.drafts.find((d) => d.draftId === draftApproveAllId)!;
      assert.equal(approvedDraft.status, 'APPROVED');
      assert.equal(approvedDraft.imageDataUrl, null, 'Approved draft must strip base64 imageDataUrl');
      assert.ok(approvedDraft.approvedImageUrl?.startsWith('/api/catalog/image/'));

      // Verify persisted JSON file contains ZERO base64 `data:image/` strings after review
      const persistedRaw = fs.readFileSync(path.join(tmpDir, 'staff-scanner-state.json'), 'utf8');
      assert.equal(persistedRaw.includes('data:image/'), false, 'Reviewed drafts must not retain base64 in JSON');

      // Verify inline override applied in live catalog
      const boot = (await (await fetch(`${posBase}/api/bootstrap`)).json()) as {
        catalogDetailed: Array<{ barcode?: string | null; itemName: string; priceSatang: number; inStockMilli: number }>;
      };
      const savedItem = boot.catalogDetailed.find((v) => v.barcode === '8857770000002');
      assert.ok(savedItem);
      assert.equal(savedItem.itemName, 'Edited Via Approve All');
      assert.equal(savedItem.priceSatang, 2500);
      assert.equal(savedItem.inStockMilli, 15_000);

      // 7. Static regression guard on staff-app-main.ts UX fixes
      const spaSource = fs.readFileSync(
        path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/staff-app/staff-app-main.ts'),
        'utf8'
      );
      assert.ok(spaSource.includes('sharedBeepAudioCtx'), 'playBeep must reuse AudioContext');
      assert.ok(spaSource.includes('captureFormValues'), 'Language/tab switch must preserve form values');
      assert.ok(spaSource.includes('restoreFormValues'), 'render() must restore preserved form values');
      assert.ok(
        spaSource.includes('Always clear stale product fields from previous scan'),
        'performBarcodeLookup must clear stale fields before populating next scan'
      );
      assert.ok(
        spaSource.includes("tr('submitUpdateBtn')"),
        'Submit finally block must restore UPDATE button label when applicable'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
