/**
 * RUBE-STOCK-POS v4.0 Pure-Rust Headless Binary Black-Box HTTP E2E Test (`R5-04`)
 *
 * Spawns the real compiled `rube-pos-headless` binary on an ephemeral loopback port (`127.0.0.1:0`)
 * with an isolated temporary SQLCipher database and verifies end-to-end live HTTP contracts:
 *  1. First-run onboarding wizard completion (`POST /api/onboarding/complete`)
 *  2. Scoped manager override fail-closed (`CRIT-01`: missing scope -> 400; valid scope -> 200)
 *  3. Live POS checkout (`POST /api/pos/checkout`) & KDS ticket lifecycle + `includeServed` filter (`R4-H02`)
 *  4. Barcode label flat payload + full UI telemetry contract (`CRIT-04`)
 *  5. BOM preview `qtyMilli` contract (`R4-H01`)
 */

import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '../..');

function resolveHeadlessBinary(): string {
  const override = process.env.RUBE_HEADLESS_BIN?.trim();
  if (override && fs.existsSync(override)) {
    return override;
  }
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const candidates = [
    path.join(ROOT_DIR, 'target', 'release', `rube-pos-headless${suffix}`),
    path.join(ROOT_DIR, 'target', 'debug', `rube-pos-headless${suffix}`),
  ].filter((p) => fs.existsSync(p));

  if (candidates.length > 0) {
    // Pick the most recently built binary so local cargo edits are always exercised
    candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    return candidates[0]!;
  }

  execFileSync('cargo', ['build', '--bin', 'rube-pos-headless'], {
    cwd: ROOT_DIR,
    stdio: 'inherit',
  });
  const built = path.join(ROOT_DIR, 'target', 'debug', `rube-pos-headless${suffix}`);
  assert.ok(fs.existsSync(built), `Expected rube-pos-headless binary at ${built}`);
  return built;
}

async function waitForListeningUrl(
  child: ReturnType<typeof spawn>,
  timeoutMs = 20_000
): Promise<{ baseUrl: string; stderrLines: string[] }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const stderrLines: string[] = [];
    let stderrAccum = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        rejectPromise(
          new Error(
            `Timed out waiting for rube-pos-headless to start.\nStderr:\n${stderrAccum}`
          )
        );
      }
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      stderrAccum += chunk.toString('utf8');
      const lines = stderrAccum.split(/\r?\n/);
      stderrLines.length = 0;
      for (const line of lines) {
        if (line) stderrLines.push(line);
      }
      const match = stderrAccum.match(/listening on (http:\/\/127\.0\.0\.1:\d+)/);
      if (match && match[1] && !settled) {
        settled = true;
        clearTimeout(timer);
        resolvePromise({ baseUrl: match[1], stderrLines });
      }
    });

    child.on('exit', (code, signal) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        rejectPromise(
          new Error(
            `rube-pos-headless exited prematurely (code=${code}, signal=${signal}).\nStderr:\n${stderrLines.join('\n')}`
          )
        );
      }
    });
  });
}

describe('Pure-Rust Headless Binary Black-Box HTTP E2E (R5-04)', () => {
  it('boots rube-pos-headless over live HTTP and verifies onboarding, CRIT-01, checkout, KDS includeServed, CRIT-04 barcode labels & R4-H01 BOM preview', async () => {
    const binaryPath = resolveHeadlessBinary();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-rust-blackbox-'));
    const dbPath = path.join(tmpDir, 'blackbox.db');

    const child = spawn(
      binaryPath,
      ['--db', dbPath, '--listen', '127.0.0.1:0', '--require-wizard'],
      {
        cwd: ROOT_DIR,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    );

    try {
      const { baseUrl } = await waitForListeningUrl(child);

      // 1. Pre-onboarding bootstrap requires wizard & allows pre-onboarding windows printer discovery (Bug #1)
      const preBootRes = await fetch(`${baseUrl}/api/bootstrap`);
      assert.equal(preBootRes.status, 200);
      const preBoot = (await preBootRes.json()) as Record<string, unknown>;
      assert.equal(preBoot.requiresOnboarding, true);
      assert.equal(preBoot.onboarded, false);

      const prePrintersRes = await fetch(`${baseUrl}/api/printer/windows-list`);
      assert.equal(
        prePrintersRes.status,
        200,
        'Pre-onboarding wizard must be able to fetch /api/printer/windows-list without 401'
      );

      // Verify static offline fonts allow srcdoc `Origin: null` CORS while /api/* still blocks `Origin: null`
      const fontCorsRes = await fetch(`${baseUrl}/fonts/noto-sans-lao-400.woff2`, {
        headers: { Origin: 'null' },
      });
      assert.equal(fontCorsRes.status, 200, 'Static /fonts/*.woff2 must serve to srcdoc iframe (Origin: null)');
      assert.equal(fontCorsRes.headers.get('access-control-allow-origin'), '*');
      const apiNullOriginRes = await fetch(`${baseUrl}/api/bootstrap`, {
        headers: { Origin: 'null' },
      });
      assert.equal(apiNullOriginRes.status, 403, '/api/* must still reject Origin: null');

      // 2. Complete First-Run Onboarding Wizard (CAFE profile with sample catalog)
      const onboardRes = await fetch(`${baseUrl}/api/onboarding/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          storeName: 'RUBE Blackbox Hybrid Cafe',
          businessProfile: 'HYBRID',
          countryCode: 'TH',
          uiLocale: 'th',
          promptPayId: '0812345678',
          ownerDisplayName: 'Owner Blackbox',
          ownerUsername: 'owner_bb',
          ownerPin: '246810',
          recoveryPassphrase: 'RUBE-BLACKBOX-RECOVERY-2026',
          openingCashSatang: 50000,
          loadDemoSampleCatalog: true,
        }),
      });
      const onboardText = await onboardRes.text();
      assert.equal(onboardRes.status, 200, `Onboarding must succeed over live Rust HTTP: ${onboardText}`);
      const onboardJson = JSON.parse(onboardText) as {
        sessionToken?: string;
        recoveryKit?: { recoveryPassphrase?: string };
      };
      assert.ok(onboardJson.sessionToken, 'Onboarding must return Owner sessionToken');
      const authHeaders = {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${onboardJson.sessionToken}`,
      };

      // 3. CRIT-01: Unscoped OVERRIDE pin-login rejected with HTTP 400; scoped succeeds
      const unscopedOverride = await fetch(`${baseUrl}/api/auth/pin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: '246810',
          statelessOverride: true,
          purpose: 'OVERRIDE',
        }),
      });
      assert.equal(unscopedOverride.status, 400, 'Unscoped OVERRIDE token request must return 400');

      const scopedOverride = await fetch(`${baseUrl}/api/auth/pin-login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pin: '246810',
          statelessOverride: true,
          purpose: 'OVERRIDE',
          overrideScope: 'VOID_ORDER',
        }),
      });
      assert.equal(scopedOverride.status, 200, 'Scoped OVERRIDE token request must return 200');
      const scopedJson = (await scopedOverride.json()) as { sessionToken?: string };
      assert.ok(scopedJson.sessionToken);

      // 4. Fetch bootstrap to locate a real sellable Cafe variant + BOM variant
      const bootRes = await fetch(`${baseUrl}/api/bootstrap`, { headers: authHeaders });
      assert.equal(bootRes.status, 200);
      const bootJson = (await bootRes.json()) as {
        catalogDetailed: Array<{ id: string; itemName: string; priceSatang: number; active: boolean }>;
        bomEdges?: Array<{ parentVariantId?: string; compositeVariantId?: string }>;
      };
      assert.ok(bootJson.catalogDetailed.length > 0, 'Demo cafe catalog must be populated');
      const sellable =
        bootJson.catalogDetailed.find((v) => v.id === 'VAR-CAFE-MILKTEA') ??
        bootJson.catalogDetailed.find((v) => v.active && v.priceSatang > 0)!;
      assert.ok(sellable, 'Expected at least one active sellable variant');

      // 5. Execute live POS checkout
      const checkoutRes = await fetch(`${baseUrl}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          paymentMethod: 'CASH',
          cashTenderedSatang: sellable.priceSatang + 10000,
          lines: [
            {
              variantId: sellable.id,
              quantityMilli: 1000,
              unitPriceSatang: sellable.priceSatang,
            },
          ],
        }),
      });
      assert.equal(checkoutRes.status, 200, 'POS checkout must succeed');
      const checkoutJson = (await checkoutRes.json()) as {
        order: { salesOrderId?: string; id?: string; receiptNumber: string };
      };
      assert.ok(
        checkoutJson.order?.salesOrderId ?? checkoutJson.order?.id,
        'Checkout must return created salesOrderId'
      );

      // 6. R4-H02: KDS includeServed query parameter parity
      const kdsActiveRes = await fetch(`${baseUrl}/api/kds/orders?outletId=OUTLET-HQ`, {
        headers: authHeaders,
      });
      assert.equal(kdsActiveRes.status, 200);
      const kdsActive = (await kdsActiveRes.json()) as {
        tickets: Array<{ kitchenOrderId: string; status: string; sequenceId?: number }>;
      };
      assert.ok(kdsActive.tickets.length >= 1, 'Cafe checkout must emit a KDS ticket');
      const ticket = kdsActive.tickets[0]!;

      // Verify KDS bump works WITHOUT terminalId (matches KdsWorkspace.tsx payload — Bug #2)
      const bumpRes = await fetch(`${baseUrl}/api/kds/bump`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          kitchenOrderId: ticket.kitchenOrderId,
          newStatus: 'SERVED',
          ackedSequenceId: ticket.sequenceId ?? 1,
        }),
      });
      const bumpText = await bumpRes.text();
      assert.equal(bumpRes.status, 200, `KDS bump to SERVED without terminalId must succeed: ${bumpText}`);

      const kdsDefaultAfter = (await (
        await fetch(`${baseUrl}/api/kds/orders?outletId=OUTLET-HQ`, { headers: authHeaders })
      ).json()) as { tickets: Array<{ kitchenOrderId: string }> };
      assert.equal(
        kdsDefaultAfter.tickets.some((o) => o.kitchenOrderId === ticket.kitchenOrderId),
        false,
        'Default /api/kds/orders must exclude SERVED tickets'
      );

      const kdsWithServed = (await (
        await fetch(`${baseUrl}/api/kds/orders?outletId=OUTLET-HQ&includeServed=true`, {
          headers: authHeaders,
        })
      ).json()) as { tickets: Array<{ kitchenOrderId: string }> };
      assert.equal(
        kdsWithServed.tickets.some((o) => o.kitchenOrderId === ticket.kitchenOrderId),
        true,
        'includeServed=true must return SERVED KDS tickets'
      );

      // 7. CRIT-04: Barcode Label Print contract parity (packedBitmapBase64 + flat overrides + UI telemetry)
      const bmpBytes = Buffer.alloc(16 * 8, 0xaa).toString('base64');
      const labelRes = await fetch(`${baseUrl}/api/warehouse/barcode-labels/print`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          targetMode: 'TSPL_RAW_USB',
          gapMm: 2,
          dryRun: true,
          frames: [
            {
              copies: 2,
              widthPx: 128,
              heightPx: 8,
              labelWidthMm: 40,
              labelHeightMm: 30,
              packedBitmapBase64: bmpBytes,
            },
          ],
        }),
      });
      const labelText = await labelRes.text();
      assert.equal(labelRes.status, 200, `Barcode label print dryRun must succeed: ${labelText}`);
      const labelJson = JSON.parse(labelText) as Record<string, unknown>;
      assert.equal(labelJson.protocol, 'TSPL');
      assert.equal(labelJson.targetMode, 'TSPL_RAW_USB');
      assert.equal(labelJson.totalItemsCount, 1);
      assert.equal(labelJson.totalLabelsCount, 2);
      assert.equal(typeof labelJson.packetsCount, 'number');
      assert.equal(typeof labelJson.maxPacketByteLength, 'number');
      assert.equal(typeof labelJson.wireByteLength, 'number');
      assert.equal(typeof labelJson.bytesWritten, 'number');
      assert.equal(labelJson.dispatchedToHardware, false);

      // 8. R4-H01: BOM preview accepts BOTH qtyMilli and quantityMilli simultaneously (Bug #3) and scales 2x
      const bomParentId =
        bootJson.bomEdges?.[0]?.compositeVariantId ??
        bootJson.bomEdges?.[0]?.parentVariantId ??
        sellable.id;
      const bom1xRes = await fetch(`${baseUrl}/api/warehouse/bom-preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          compositeVariantId: bomParentId,
          qtyMilli: 1000,
          quantityMilli: 1000,
        }),
      });
      const bom1xText = await bom1xRes.text();
      assert.equal(bom1xRes.status, 200, `BOM 1x preview must return 200: ${bom1xText}`);
      const bom1x = JSON.parse(bom1xText) as { totalCogsMicroBaht?: number; totalCostMicroBaht?: number };

      const bom2xRes = await fetch(`${baseUrl}/api/warehouse/bom-preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          compositeVariantId: bomParentId,
          qtyMilli: 2000,
          quantityMilli: 2000,
        }),
      });
      const bom2xText = await bom2xRes.text();
      assert.equal(bom2xRes.status, 200, `BOM 2x preview must return 200: ${bom2xText}`);
      const bom2x = JSON.parse(bom2xText) as { totalCogsMicroBaht?: number; totalCostMicroBaht?: number };
      const cost1x = bom1x.totalCogsMicroBaht ?? bom1x.totalCostMicroBaht ?? 0;
      const cost2x = bom2x.totalCogsMicroBaht ?? bom2x.totalCostMicroBaht ?? 0;
      assert.ok(cost1x > 0, `BOM 1x preview must compute positive COGS (got ${bom1xText})`);
      assert.equal(cost2x, cost1x * 2, 'R4-H01: qtyMilli=2000 must scale BOM preview COGS to exactly 2x');

      // 9. Deep Pass 2 Regressions: unauthenticated cold bootstrap & /api/shift/cash-movement without shiftId
      const coldBootRes = await fetch(`${baseUrl}/api/bootstrap?outletId=OUTLET-HQ&autoOpenShift=true`, {
        headers: { origin: baseUrl },
      });
      assert.equal(coldBootRes.status, 200);
      const coldBoot = (await coldBootRes.json()) as {
        authenticated: boolean;
        onboarded: boolean;
        printerConfig?: { paperWidthMm?: number };
        ledgerInvariant?: unknown;
      };
      assert.equal(coldBoot.onboarded, true);
      assert.equal(coldBoot.authenticated, false);
      assert.equal(coldBoot.printerConfig?.paperWidthMm, 80, 'Unauthenticated bootstrap must supply printerConfig default');
      assert.ok('ledgerInvariant' in coldBoot, 'Unauthenticated bootstrap must include ledgerInvariant key');

      const cashMvRes = await fetch(`${baseUrl}/api/shift/cash-movement`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          movementType: 'PAID_IN',
          amountSatang: 5000,
          reason: 'Replenish coins',
          performedByUserId: onboardJson.ownerUserId,
        }),
      });
      const cashMvText = await cashMvRes.text();
      assert.equal(cashMvRes.status, 200, `cash-movement without explicit shiftId must resolve active shift: ${cashMvText}`);

      // 10. Verify Guest QR config save + polling order endpoints return complete arrays (`tableSessions`, `serviceCalls`, `pendingCount`, `status`)
      const qrCfgRes = await fetch(`${baseUrl}/api/qr-ordering/config`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          enabled: false,
          wifiSsid: 'RUBE-BB-WIFI',
        }),
      });
      const qrCfgText = await qrCfgRes.text();
      assert.equal(qrCfgRes.status, 200, `POST /api/qr-ordering/config failed: ${qrCfgText}`);
      const qrCfgJson = JSON.parse(qrCfgText) as {
        ok?: boolean;
        tableSessions?: unknown[];
        status?: { baseUrl?: string };
      };
      assert.equal(qrCfgJson.ok, true);
      assert.ok(Array.isArray(qrCfgJson.tableSessions), 'qr-ordering/config must return tableSessions array');
      assert.ok(qrCfgJson.status && typeof qrCfgJson.status === 'object', 'qr-ordering/config must return status');

      const qrOrdersRes = await fetch(`${baseUrl}/api/qr-ordering/orders?outletId=OUTLET-HQ`, {
        headers: authHeaders,
      });
      const qrOrdersText = await qrOrdersRes.text();
      assert.equal(qrOrdersRes.status, 200, `GET /api/qr-ordering/orders failed: ${qrOrdersText}`);
      const qrOrdersJson = JSON.parse(qrOrdersText) as {
        orders?: unknown[];
        pendingCount?: number;
        tableSessions?: unknown[];
        serviceCalls?: unknown[];
        status?: object;
      };
      assert.ok(Array.isArray(qrOrdersJson.orders));
      assert.equal(typeof qrOrdersJson.pendingCount, 'number');
      assert.ok(Array.isArray(qrOrdersJson.tableSessions));
      assert.ok(Array.isArray(qrOrdersJson.serviceCalls));
      assert.ok(qrOrdersJson.status && typeof qrOrdersJson.status === 'object');

      // 11. Verify Warehouse HTTP schema compatibility (no explicit id / poNumber / countNumber / transactionType)
      const whBootRes = await fetch(`${baseUrl}/api/bootstrap`, { headers: authHeaders });
      assert.equal(whBootRes.status, 200);
      const whBootJson = (await whBootRes.json()) as {
        suppliers?: Array<{ id: string }>;
        catalogDetailed?: Array<{ id: string; inStockMilli: number }>;
      };
      const supplierId = whBootJson.suppliers?.[0]?.id;
      if (supplierId) {
        const poPrevRes = await fetch(`${baseUrl}/api/warehouse/po-preview`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            outletId: 'OUTLET-HQ',
            supplierId,
            items: [
              {
                variantId: sellable.id,
                orderedQtyMilli: 2000,
                receivedQtyMilli: 2000,
                baseUnitCostMicroBaht: 10_000_000,
              },
            ],
            landedCosts: [
              {
                costType: 'FREIGHT',
                description: 'Blackbox freight',
                amountSatang: 500,
              },
            ],
          }),
        });
        assert.equal(poPrevRes.status, 200, `PO preview without poNumber failed: ${await poPrevRes.text()}`);

        const poRecvRes = await fetch(`${baseUrl}/api/warehouse/receive-po`, {
          method: 'POST',
          headers: authHeaders,
          body: JSON.stringify({
            outletId: 'OUTLET-HQ',
            supplierId,
            items: [
              {
                variantId: sellable.id,
                orderedQtyMilli: 2000,
                receivedQtyMilli: 2000,
                baseUnitCostMicroBaht: 10_000_000,
              },
            ],
            landedCosts: [],
          }),
        });
        assert.equal(poRecvRes.status, 200, `Receive PO without poNumber failed: ${await poRecvRes.text()}`);
      }

      const regOutletRes = await fetch(`${baseUrl}/api/warehouse/outlet`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          code: 'BR02',
          name: 'Blackbox Branch 02',
          isWarehouse: false,
        }),
      });
      const regOutletText = await regOutletRes.text();
      assert.equal(regOutletRes.status, 200, `Register outlet without id failed: ${regOutletText}`);
      const regOutletJson = JSON.parse(regOutletText) as { outlets?: Array<{ id: string }> };
      assert.ok(regOutletJson.outlets?.some((o) => o.id === 'OUTLET-BR02'));

      // Transfer dispatch UI shape (without transferNumber, using dispatchedByUserId) + transfer-receive
      const trDispatchRes = await fetch(`${baseUrl}/api/warehouse/transfer-dispatch`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          sourceOutletId: 'OUTLET-HQ',
          destinationOutletId: 'OUTLET-BR02',
          dispatchedByUserId: 'USR-OWNER-01',
          items: [{ variantId: sellable.id, quantityMilli: 1000 }],
        }),
      });
      const trDispatchText = await trDispatchRes.text();
      assert.equal(trDispatchRes.status, 200, `Transfer dispatch UI shape failed: ${trDispatchText}`);
      const trDispatchJson = JSON.parse(trDispatchText) as {
        transferOrderId: string;
        transferNumber: string;
      };
      assert.ok(trDispatchJson.transferOrderId);
      assert.ok(trDispatchJson.transferNumber.startsWith('TRF-LIVE-'));

      const trReceiveRes = await fetch(`${baseUrl}/api/warehouse/transfer-receive`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          transferOrderId: trDispatchJson.transferOrderId,
        }),
      });
      assert.equal(
        trReceiveRes.status,
        200,
        `Transfer receive without receivedByUserId failed: ${await trReceiveRes.text()}`
      );

      const adjRes = await fetch(`${baseUrl}/api/warehouse/adjust-stock`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          variantId: sellable.id,
          quantityDeltaMilli: 2000,
          reason: 'Blackbox count surplus',
        }),
      });
      assert.equal(adjRes.status, 200, `Adjust stock with reason only failed: ${await adjRes.text()}`);

      const curStockMilli =
        whBootJson.catalogDetailed?.find((v) => v.id === sellable.id)?.inStockMilli ?? 10000;
      const stkRes = await fetch(`${baseUrl}/api/warehouse/stocktake`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          items: [
            {
              variantId: sellable.id,
              countedStockMilli: curStockMilli + 1000,
            },
          ],
        }),
      });
      assert.equal(stkRes.status, 200, `Stocktake without countNumber failed: ${await stkRes.text()}`);

      // 12. Verify SQLCipher DB on disk does NOT start with plaintext SQLite header
      const dbHeader = fs.readFileSync(dbPath).subarray(0, 16).toString('utf8');
      assert.notEqual(
        dbHeader,
        'SQLite format 3\0',
        'Live headless SQLCipher DB must be ciphertext on disk'
      );
    } finally {
      child.kill();
      await new Promise<void>((r) => {
        if (child.exitCode !== null || child.killed) {
          setTimeout(r, 150);
        } else {
          child.once('exit', () => r());
          setTimeout(r, 1500);
        }
      });
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      } catch {
        // Windows handle release delay tolerance
      }
    }
  });
});
