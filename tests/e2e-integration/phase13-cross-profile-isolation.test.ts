/**
 * RUBE-STOCK-POS v3.3 Phase 13: Cross-Profile Isolation E2E Regression Suite (13A–13D)
 *
 * Verifies strict domain isolation across all 4 Store Business Profiles
 * (`RETAIL`, `HOSPITALITY`, `HYBRID`, `CONSTRUCTION`):
 * - 13A: Clean-Start & Demo-Start First-Run Onboarding (TH & LA) — zero cross-profile category/variant pollution
 * - 13B: Profile-Switch auto-seeding (`CAT-CONST-*`), Guest QR auto-stop, and HTTP 403 backend feature guards + trilingual i18n
 * - 13C: Guest QR menu filtering (`:4174`), KDS vs Yard Picking ticket filtering, and Construction Bulk Price Update scope guard
 * - 13D: Warehouse Ledger, Inventory Valuation Report, and Staff Mobile Scanner (`:4175`) profile isolation
 */

import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { RubePosInteractiveAppServer } from '../../packages/ui-presentation/src/server/pos-desktop-server.ts';

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
    srv.on('error', reject);
  });
}

async function httpsRequestInsecure(
  urlStr: string,
  options: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<{ status: number; text: string; json: () => unknown }> {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: `${u.pathname}${u.search}`,
        method: options.method ?? 'GET',
        headers: options.headers,
        rejectUnauthorized: false,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode ?? 0,
            text,
            json: () => JSON.parse(text) as unknown,
          });
        });
      }
    );
    req.on('error', reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

describe('Phase 13: Whole-System Cross-Profile Isolation E2E Regression Suite', () => {
  it('13A. First-Run Onboarding (Clean-Start & Demo-Start × 4 Profiles × TH/LA) seeds strictly profile-scoped categories & variants', async () => {
    const cases = [
      {
        label: 'CONSTRUCTION clean TH',
        profile: 'CONSTRUCTION' as const,
        countryCode: 'TH' as const,
        demo: false,
        mustHaveCatPrefix: 'CAT-CONST-',
        forbidCats: ['CAT-RETAIL', 'CAT-CAFE', 'CAT-RAW'],
        expectVariantCount: 0,
      },
      {
        label: 'CONSTRUCTION demo LA',
        profile: 'CONSTRUCTION' as const,
        countryCode: 'LA' as const,
        demo: true,
        mustHaveCatPrefix: 'CAT-CONST-',
        forbidCats: ['CAT-RETAIL', 'CAT-CAFE', 'CAT-RAW'],
        mustHaveVariants: ['VAR-CONST-CEM', 'VAR-CONST-STL', 'VAR-CONST-PVC', 'VAR-CONST-NAIL'],
        forbidVariants: ['VAR-LA-WATER', 'VAR-LA-BEER', 'VAR-LA-PORK', 'VAR-LA-COFFEE', 'VAR-CAFE-MILKTEA', 'VAR-RET-001'],
      },
      {
        label: 'RETAIL clean TH',
        profile: 'RETAIL' as const,
        countryCode: 'TH' as const,
        demo: false,
        mustHaveCats: ['CAT-RETAIL'],
        forbidCats: ['CAT-CAFE', 'CAT-RAW', 'CAT-CONST-CEMENT'],
        expectVariantCount: 0,
      },
      {
        label: 'RETAIL demo TH',
        profile: 'RETAIL' as const,
        countryCode: 'TH' as const,
        demo: true,
        mustHaveCats: ['CAT-RETAIL'],
        forbidCats: ['CAT-CAFE', 'CAT-RAW', 'CAT-CONST-CEMENT'],
        mustHaveVariants: ['VAR-RET-001', 'VAR-RET-002'],
        forbidVariants: ['VAR-CAFE-MILKTEA', 'VAR-RAW-BOBA', 'VAR-CONST-CEM'],
      },
      {
        label: 'HOSPITALITY clean TH',
        profile: 'HOSPITALITY' as const,
        countryCode: 'TH' as const,
        demo: false,
        mustHaveCats: ['CAT-CAFE', 'CAT-RAW'],
        forbidCats: ['CAT-RETAIL', 'CAT-CONST-CEMENT'],
        expectVariantCount: 0,
      },
      {
        label: 'HOSPITALITY demo LA',
        profile: 'HOSPITALITY' as const,
        countryCode: 'LA' as const,
        demo: true,
        mustHaveCats: ['CAT-CAFE', 'CAT-RAW'],
        forbidCats: ['CAT-RETAIL', 'CAT-CONST-CEMENT'],
        mustHaveVariants: ['VAR-LA-COFFEE', 'VAR-LA-MILKTEA'],
        forbidVariants: ['VAR-LA-WATER', 'VAR-LA-BEER', 'VAR-LA-PORK', 'VAR-CONST-CEM'],
      },
    ];

    for (const tc of cases) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p13-13a-'));
      const app = new RubePosInteractiveAppServer({
        dbPath: path.join(tmpDir, 'pos.db'),
        requireFirstRunWizard: true,
        enforceApiSessionAuth: false,
      });
      try {
        const { url } = await app.start(0, '127.0.0.1');
        const initRes = await fetch(`${url}/api/onboarding/complete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            storeName: `Store ${tc.label}`,
            taxId: '0105567000123',
            branchCode: '00000',
            rdPosRegNo: 'E0100000001',
            promptPayId: '0812345678',
            businessProfile: tc.profile,
            countryCode: tc.countryCode,
            uiLocale: tc.countryCode === 'LA' ? 'lo' : 'th',
            receiptLocale: tc.countryCode === 'LA' ? 'lo' : 'th',
            ownerDisplayName: 'Owner',
            ownerUsername: 'owner',
            ownerPin: '1234',
            recoveryPassphrase: 'RecoveryPassphrase123!',
            openingCashSatang: 500_000,
            loadDemoSampleCatalog: tc.demo,
          }),
        });
        assert.equal(initRes.status, 200, `Onboarding failed for ${tc.label}: ${await initRes.clone().text()}`);

        const bootRes = await fetch(`${url}/api/bootstrap`);
        assert.equal(bootRes.status, 200);
        const boot = (await bootRes.json()) as {
          profile: string;
          categories: Array<{ id: string }>;
          catalogDetailed: Array<{ id: string; categoryId: string | null }>;
        };
        assert.equal(boot.profile, tc.profile, `${tc.label}: profile mismatch`);
        const catIds = new Set(boot.categories.map((c) => c.id));
        const varIds = new Set(boot.catalogDetailed.map((v) => v.id));

        if (tc.mustHaveCatPrefix) {
          assert.ok(
            [...catIds].some((id) => id.startsWith(tc.mustHaveCatPrefix!)),
            `${tc.label}: missing ${tc.mustHaveCatPrefix} category`
          );
        }
        for (const reqCat of tc.mustHaveCats ?? []) {
          assert.ok(catIds.has(reqCat), `${tc.label}: missing category ${reqCat}`);
        }
        for (const badCat of tc.forbidCats ?? []) {
          assert.ok(!catIds.has(badCat), `${tc.label}: forbidden cross-profile category ${badCat} leaked`);
        }
        if (tc.expectVariantCount !== undefined) {
          assert.equal(boot.catalogDetailed.length, tc.expectVariantCount, `${tc.label}: expected exact variant count`);
        }
        for (const reqVar of tc.mustHaveVariants ?? []) {
          assert.ok(varIds.has(reqVar), `${tc.label}: missing demo variant ${reqVar}`);
        }
        for (const badVar of tc.forbidVariants ?? []) {
          assert.ok(!varIds.has(badVar), `${tc.label}: forbidden cross-profile variant ${badVar} leaked`);
        }
      } finally {
        await app.stop();
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });

  it('13B. Profile Switch auto-seeds Construction categories, stops Guest QR server, and enforces HTTP 403 guards with trilingual i18n', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p13-13b-'));
    const app = new RubePosInteractiveAppServer({
      dbPath: path.join(tmpDir, 'pos.db'),
      requireFirstRunWizard: false,
      enforceApiSessionAuth: false,
    });
    try {
      const { url } = await app.start(0, '127.0.0.1');
      const qrPort = await getFreePort();

      // Switch to HOSPITALITY and start Guest QR Server
      const toHosp = await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'HOSPITALITY' }),
      });
      assert.equal(toHosp.status, 200);

      const startQr = await fetch(`${url}/api/qr-ordering/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, port: qrPort }),
      });
      assert.equal(startQr.status, 200);
      const startQrBody = (await startQr.json()) as { status: { running: boolean } };
      assert.equal(startQrBody.status.running, true);

      // Switch to CONSTRUCTION -> MUST auto-seed CAT-CONST-* AND stop Guest QR server
      const toConst = await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'CONSTRUCTION' }),
      });
      assert.equal(toConst.status, 200);

      const bootConst = (await (await fetch(`${url}/api/bootstrap`)).json()) as {
        categories: Array<{ id: string }>;
        qrOrderingConfig?: { enabled: boolean };
        qrOrderingStatus?: { running: boolean };
      };
      assert.ok(
        bootConst.categories.some((c) => c.id.startsWith('CAT-CONST-')),
        'Switching to CONSTRUCTION must auto-seed CAT-CONST-* categories'
      );
      assert.equal(bootConst.qrOrderingConfig?.enabled, false);
      assert.equal(bootConst.qrOrderingStatus?.running, false);

      // Blocked endpoints in CONSTRUCTION (verify HTTP 403 + EN i18n)
      const qrBlocked = await fetch(`${url}/api/qr-ordering/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Rube-Locale': 'en' },
        body: JSON.stringify({ enabled: true, port: qrPort }),
      });
      assert.equal(qrBlocked.status, 403);
      assert.match(((await qrBlocked.json()) as { error: string }).error, /Hospitality or Hybrid/i);

      const modBlocked = await fetch(`${url}/api/catalog/modifier-group`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Rube-Locale': 'lo' },
        body: JSON.stringify({ name: 'Sweetness', selectionType: 'SINGLE' }),
      });
      assert.equal(modBlocked.status, 403);
      assert.match(((await modBlocked.json()) as { error: string }).error, /Modifiers/);

      const prepBlocked = await fetch(`${url}/api/warehouse/build-prep`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ buildQtyMilli: 1_000 }),
      });
      assert.equal(prepBlocked.status, 403);

      // Switch to RETAIL -> block Construction, QR, KDS bump, Modifiers, Prep, BOM, and checkout constructionMeta
      const toRetail = await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'RETAIL' }),
      });
      assert.equal(toRetail.status, 200);

      for (const [method, endpoint, body] of [
        ['GET', '/api/construction/bootstrap', undefined],
        ['POST', '/api/construction/uom-packs', { variantId: 'VAR-RET-001', uomName: 'Pack', conversionFactorMilli: 12_000, retailPriceSatang: 10_000 }],
        ['POST', '/api/qr-ordering/config', { enabled: true }],
        ['POST', '/api/kds/bump', { kitchenOrderId: 'KO-1', ackedSequenceId: 1, newStatus: 'READY' }],
        ['POST', '/api/catalog/modifier-group', { name: 'Toppings', selectionType: 'MULTIPLE' }],
        ['POST', '/api/warehouse/build-prep', { buildQtyMilli: 1_000 }],
        ['POST', '/api/warehouse/bom-edge', { compositeVariantId: 'VAR-RET-001', componentVariantId: 'VAR-RET-002', componentRole: 'STANDARD', quantityMilli: 1_000, wastageBasisPoints: 0 }],
      ] as const) {
        const res = await fetch(`${url}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        assert.equal(res.status, 403, `Expected HTTP 403 in RETAIL for ${method} ${endpoint}`);
      }

      // Checkout with constructionMeta in RETAIL must fail HTTP 403
      const rogueCheckout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 2_000,
          constructionMeta: { documentType: 'FULL_TAX_INVOICE', paymentTermsMode: 'IMMEDIATE' },
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000 }],
        }),
      });
      assert.equal(rogueCheckout.status, 403, 'Checkout with constructionMeta outside CONSTRUCTION must fail HTTP 403');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('13C. Guest QR menu filtering, KDS vs Yard ticket isolation, and Construction Bulk Price Update scope guard', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p13-13c-'));
    const app = new RubePosInteractiveAppServer({
      dbPath: path.join(tmpDir, 'pos.db'),
      requireFirstRunWizard: false,
      enforceApiSessionAuth: false,
    });
    try {
      const { url } = await app.start(0, '127.0.0.1');

      // 1. Create a Construction item while in CONSTRUCTION mode & dispatch a Yard ticket via checkout
      await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'CONSTRUCTION' }),
      });

      const cementRes = await fetch(`${url}/api/catalog/variant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          itemName: 'ปูนโครงสร้าง Isolation 50 กก.',
          sku: 'ISO-CEM-50',
          barcode: '8859131300011',
          categoryId: 'CAT-CONST-CEMENT',
          unitName: 'ถุง',
          priceSatang: 15_000,
          defaultPurchaseCostMicroBaht: 110_000_000,
          initialStockMilli: 50_000,
        }),
      });
      assert.equal(cementRes.status, 200);
      const cementId = ((await cementRes.json()) as { variant: { id: string } }).variant.id;

      await fetch(`${url}/api/construction/specs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantId: cementId,
          brand: 'ISO-BRAND',
          yardStation: 'CEMENT_SAND',
          binLocation: 'Y-01',
        }),
      });

      // Dispatch a Yard ticket via HOLD_FOR_LATER checkout + partial delivery with enqueueYardPicking: true
      const yardCheckout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 30_000,
          constructionMeta: {
            documentType: 'ABB_RECEIPT',
            paymentTermsMode: 'IMMEDIATE',
            deliveryDispatchMode: 'HOLD_FOR_LATER',
          },
          lines: [{ variantId: cementId, quantityMilli: 2_000, unitPriceSatang: 15_000 }],
        }),
      });
      assert.equal(yardCheckout.status, 200);
      const yardOrder = ((await yardCheckout.json()) as {
        order: { salesOrderId: string; lines: Array<{ id?: string; salesOrderItemId?: string }> };
      }).order;
      const remRes = await fetch(
        `${url}/api/construction/deliveries/remaining?outletId=OUTLET-HQ&salesOrderId=${encodeURIComponent(yardOrder.salesOrderId)}`
      );
      assert.equal(remRes.status, 200);
      const remLines = ((await remRes.json()) as {
        remainingLines: Array<{ salesOrderItemId: string }>;
      }).remainingLines;
      assert.ok(remLines.length >= 1, 'Expected remaining delivery line');
      const dnRes = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          salesOrderId: yardOrder.salesOrderId,
          outletId: 'OUTLET-HQ',
          driverOrPlate: 'กข-9999',
          status: 'PENDING_PICKING',
          enqueueYardPicking: true,
          items: [{ salesOrderItemId: remLines[0]!.salesOrderItemId, deliveredSoldQtyMilli: 1_000 }],
        }),
      });
      assert.equal(dnRes.status, 200);

      // Run Bulk Price Update (+10%, categoryId = null) -> MUST update ONLY Construction item, NEVER touch VAR-CAFE-MILKTEA or VAR-RET-001
      const beforeBoot = (await (await fetch(`${url}/api/bootstrap`)).json()) as {
        catalogDetailed: Array<{ id: string; priceSatang: number }>;
      };
      const bobaPriceBefore = beforeBoot.catalogDetailed.find((v) => v.id === 'VAR-CAFE-MILKTEA')!.priceSatang;
      const waterPriceBefore = beforeBoot.catalogDetailed.find((v) => v.id === 'VAR-RET-001')!.priceSatang;

      const bulkRes = await fetch(`${url}/api/construction/bulk-price-update`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mode: 'PERCENT_BPS',
          deltaValue: 1000, // +10%
          roundToNearestSatang: 100,
          applyToTiers: ['RETAIL'],
          dryRun: false,
        }),
      });
      assert.equal(bulkRes.status, 200);
      const bulkBody = (await bulkRes.json()) as {
        result: { updatedVariantsCount: number; lines: Array<{ variantId: string }> };
      };
      assert.ok(
        bulkBody.result.lines.some((l) => l.variantId === cementId),
        'Bulk price update must include Construction item'
      );
      assert.ok(
        !bulkBody.result.lines.some(
          (l) => l.variantId === 'VAR-CAFE-MILKTEA' || l.variantId === 'VAR-RET-001' || l.variantId === 'VAR-RAW-BOBA'
        ),
        'Bulk price update must NEVER include café/retail/raw items'
      );

      const afterBoot = (await (await fetch(`${url}/api/bootstrap`)).json()) as {
        catalogDetailed: Array<{ id: string; priceSatang: number }>;
      };
      assert.equal(afterBoot.catalogDetailed.find((v) => v.id === 'VAR-CAFE-MILKTEA')!.priceSatang, bobaPriceBefore);
      assert.equal(afterBoot.catalogDetailed.find((v) => v.id === 'VAR-RET-001')!.priceSatang, waterPriceBefore);
      assert.equal(afterBoot.catalogDetailed.find((v) => v.id === cementId)!.priceSatang, 16_500);

      // 2. Switch to HOSPITALITY -> create a BAR KDS ticket & verify Guest QR Menu + KDS tickets isolation
      await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'HOSPITALITY' }),
      });

      const bobaCheckout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 10_000,
          lines: [{ variantId: 'VAR-CAFE-MILKTEA', quantityMilli: 1_000, unitPriceSatang: 6_500 }],
        }),
      });
      assert.equal(bobaCheckout.status, 200);

      // KDS tickets in HOSPITALITY must exclude YARD_*
      const hospKds = (await (await fetch(`${url}/api/kds/tickets`)).json()) as {
        tickets: Array<{ station: string }>;
      };
      assert.ok(hospKds.tickets.length >= 1);
      assert.ok(
        hospKds.tickets.every((tk) => !tk.station.toUpperCase().startsWith('YARD_')),
        'HOSPITALITY KDS tickets must exclude YARD_* tickets'
      );

      // Guest QR Menu in HOSPITALITY must exclude CAT-RETAIL, CAT-RAW, CAT-CONST-*
      const qrPort = await getFreePort();
      await fetch(`${url}/api/qr-ordering/config`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: true, port: qrPort }),
      });
      const sessRes = await fetch(`${url}/api/qr-ordering/table-session`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tableLabel: 'T-ISO-1' }),
      });
      assert.equal(sessRes.status, 200);
      const sessJson = (await sessRes.json()) as {
        session: { sessionToken?: string; qrToken?: string; token?: string };
      };
      const token = sessJson.session.sessionToken ?? sessJson.session.qrToken ?? sessJson.session.token ?? '';
      assert.ok(token.length > 0, 'Table QR session must return a valid token');

      const guestMenuRes = await fetch(`http://127.0.0.1:${qrPort}/api/guest/menu?token=${encodeURIComponent(token)}`);
      assert.equal(guestMenuRes.status, 200);
      const guestMenu = (await guestMenuRes.json()) as {
        categories: Array<{ id: string }>;
        items: Array<{ variantId: string; categoryId: string | null }>;
      };
      assert.ok(guestMenu.items.some((i) => i.variantId === 'VAR-CAFE-MILKTEA'), 'HOSPITALITY Guest QR must contain café menu');
      assert.ok(
        guestMenu.items.every((i) => i.variantId !== 'VAR-RET-001' && i.variantId !== cementId && i.categoryId !== 'CAT-RAW'),
        'HOSPITALITY Guest QR must exclude Retail, Raw, and Construction items'
      );

      // Switch back to CONSTRUCTION -> KDS tickets must ONLY show YARD_*
      await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'CONSTRUCTION' }),
      });
      const constKds = (await (await fetch(`${url}/api/kds/tickets`)).json()) as {
        tickets: Array<{ station: string }>;
      };
      assert.ok(constKds.tickets.length >= 1);
      assert.ok(
        constKds.tickets.every((tk) => tk.station.toUpperCase().startsWith('YARD_')),
        'CONSTRUCTION Yard Picking must ONLY return YARD_* tickets'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('13D. Warehouse Ledger, Inventory Valuation Report, and Staff Mobile Scanner (:4175) enforce strict profile isolation', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p13-13d-'));
    const app = new RubePosInteractiveAppServer({
      dbPath: path.join(tmpDir, 'pos.db'),
      requireFirstRunWizard: false,
      enforceApiSessionAuth: false,
    });
    try {
      const { url } = await app.start(0, '127.0.0.1');

      // Switch to CONSTRUCTION & add a construction product + UOM pack
      await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'CONSTRUCTION' }),
      });
      const cementRes = await fetch(`${url}/api/catalog/variant`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          itemName: 'เหล็กข้ออ้อย Isolation DB12',
          sku: 'ISO-DB12',
          barcode: '8859131300028',
          categoryId: 'CAT-CONST-STEEL',
          unitName: 'เส้น',
          priceSatang: 24_000,
          defaultPurchaseCostMicroBaht: 185_000_000,
          initialStockMilli: 30_000,
        }),
      });
      const steelId = ((await cementRes.json()) as { variant: { id: string } }).variant.id;

      await fetch(`${url}/api/construction/uom-packs`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          variantId: steelId,
          uomName: 'มัด',
          conversionFactorMilli: 10_000,
          barcode: '8859131399991',
          retailPriceSatang: 235_000,
          canSell: true,
          canPurchase: true,
        }),
      });

      // 1. Warehouse Ledger in CONSTRUCTION must exclude Retail/Café/Raw variants
      const ledgerRes = await fetch(`${url}/api/warehouse/ledger?outletId=OUTLET-HQ`);
      assert.equal(ledgerRes.status, 200);
      const ledgerBody = (await ledgerRes.json()) as {
        ledger: Array<{ variantId: string }>;
      };
      assert.ok(ledgerBody.ledger.some((r) => r.variantId === steelId));
      assert.ok(
        ledgerBody.ledger.every(
          (r) => !r.variantId.startsWith('VAR-RET-') && !r.variantId.startsWith('VAR-CAFE-') && !r.variantId.startsWith('VAR-RAW-')
        ),
        'CONSTRUCTION ledger must exclude Retail/Café/Raw entries'
      );

      // 2. Reports Valuation in CONSTRUCTION must include ONLY construction-domain items & sum accurately
      const repRes = await fetch(`${url}/api/reports?outletId=OUTLET-HQ`);
      assert.equal(repRes.status, 200);
      const repBody = (await repRes.json()) as {
        valuationReport: {
          totalWarehouseValuationSatang: number;
          lines: Array<{ variantId: string; totalValuationSatang: number }>;
        };
      };
      assert.ok(repBody.valuationReport.lines.some((l) => l.variantId === steelId));
      assert.ok(
        repBody.valuationReport.lines.every(
          (l) => !l.variantId.startsWith('VAR-RET-') && !l.variantId.startsWith('VAR-CAFE-') && !l.variantId.startsWith('VAR-RAW-')
        ),
        'CONSTRUCTION valuation report must exclude Retail/Café/Raw items'
      );
      const recomputedTotal = repBody.valuationReport.lines.reduce(
        (acc, l) => acc + l.totalValuationSatang,
        0
      );
      assert.equal(repBody.valuationReport.totalWarehouseValuationSatang, recomputedTotal);

      // 3. Staff Mobile Scanner (:4175) in CONSTRUCTION (retry ephemeral port on parallel EADDRINUSE)
      let staffPort = 0;
      let pairingCode = '';
      for (let attempt = 0; attempt < 5; attempt++) {
        const candidatePort = await getFreePort();
        const cfgRes = await fetch(`${url}/api/staff-scanner/config`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ enabled: true, port: candidatePort, useHttps: true }),
        });
        if (!cfgRes.ok) continue;
        const cfgJson = (await cfgRes.json()) as {
          status: { running?: boolean; port?: number; pairingCode: string };
        };
        if (cfgJson.status.running && cfgJson.status.pairingCode) {
          staffPort = cfgJson.status.port ?? candidatePort;
          pairingCode = cfgJson.status.pairingCode;
          break;
        }
      }
      assert.ok(staffPort > 0 && pairingCode.length > 0, 'Staff scanner server must start on a free port');
      const staffBase = `https://127.0.0.1:${staffPort}`;

      const pairRes = await httpsRequestInsecure(`${staffBase}/staff-api/pair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pairingCode, deviceName: 'Iso Yard Phone' }),
      });
      const { deviceToken } = pairRes.json() as { deviceToken: string };
      const staffHeaders = {
        'Content-Type': 'application/json',
        'X-Staff-Device-Token': deviceToken,
      };

      const sessRes = await httpsRequestInsecure(`${staffBase}/staff-api/session`, {
        headers: staffHeaders,
      });
      assert.equal(sessRes.status, 200);
      const sess = sessRes.json() as {
        businessProfile: string;
        unitPresets: string[];
        categories: Array<{ id: string }>;
      };
      assert.equal(sess.businessProfile, 'CONSTRUCTION');
      assert.ok(sess.unitPresets.includes('ถุง'), 'Staff session in CONSTRUCTION must expose construction unit presets');
      assert.ok(
        sess.categories.every(
          (c) => c.id !== 'CAT-CAFE' && c.id !== 'CAT-RAW' && c.id !== 'CAT-RETAIL'
        ),
        'Staff session categories in CONSTRUCTION must exclude CAT-CAFE, CAT-RAW, and CAT-RETAIL'
      );

      // Scanning Retail Water barcode in CONSTRUCTION must NOT hit Tier-1 LOCAL_STORE
      const waterLookup = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8851952350161`,
        { headers: staffHeaders }
      );
      assert.equal(waterLookup.status, 200);
      assert.equal(
        (waterLookup.json() as { tier: string }).tier,
        'NOT_FOUND',
        'Retail Water must NOT match LOCAL_STORE in CONSTRUCTION mode'
      );

      // Submitting a draft into CAT-CAFE while in CONSTRUCTION must be rejected with HTTP 400
      const badCatDraft = await httpsRequestInsecure(`${staffBase}/staff-api/drafts`, {
        method: 'POST',
        headers: staffHeaders,
        body: JSON.stringify({
          mode: 'CREATE',
          barcode: '8859131377777',
          itemName: 'Invalid Cross-Mode Draft',
          categoryId: 'CAT-CAFE',
          unitName: 'ถุง',
          priceSatang: 10_000,
          costMicroBaht: 50_000_000,
          receiveQtyMilli: 1_000,
          imageDataUrl:
            'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
          lookupSource: 'MANUAL',
        }),
      });
      assert.equal(badCatDraft.status, 400, 'Staff draft with cross-profile CAT-CAFE in CONSTRUCTION must fail HTTP 400');

      // Switch to RETAIL -> scanning Construction UOM pack barcode must NOT match Tier-1b
      await fetch(`${url}/api/profile/switch`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ profile: 'RETAIL' }),
      });
      const packInRetail = await httpsRequestInsecure(
        `${staffBase}/staff-api/lookup?barcode=8859131399991`,
        { headers: staffHeaders }
      );
      assert.equal(packInRetail.status, 200);
      assert.equal(
        (packInRetail.json() as { tier: string }).tier,
        'NOT_FOUND',
        'Construction UOM Pack barcode must NOT resolve in RETAIL mode'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('13E. React SSR 4-Mode UI Component & Compiled Staff Mobile SPA Isolation Audit', async () => {
    const esbuild = await import('esbuild');
    const React = await import('react');
    const { renderToStaticMarkup } = await import('react-dom/server');
    const { createRequire } = await import('node:module');

    const appDir = path.resolve(import.meta.dirname, '../../packages/ui-presentation/src/app');
    const toImport = (rel: string) => path.join(appDir, rel);

    const entrySource = [
      `export { I18nProvider } from ${JSON.stringify(toImport('i18n/index.tsx'))};`,
      `export { PosCatalogStudioGrid } from ${JSON.stringify(toImport('components/pos/PosCatalogStudioGrid.tsx'))};`,
      `export { PosHeldBillsView } from ${JSON.stringify(toImport('components/pos/PosHeldBillsView.tsx'))};`,
      `export { PosCompletedReceiptsView } from ${JSON.stringify(toImport('components/pos/PosCompletedReceiptsView.tsx'))};`,
      `export { VoidOrderAuthModal } from ${JSON.stringify(toImport('components/VoidOrderAuthModal.tsx'))};`,
      `export { KdsWorkspace } from ${JSON.stringify(toImport('components/KdsWorkspace.tsx'))};`,
      `export { BomStudioWorkspace } from ${JSON.stringify(toImport('components/BomStudioWorkspace.tsx'))};`,
      `export { SystemSettingsWorkspace } from ${JSON.stringify(toImport('components/SystemSettingsWorkspace.tsx'))};`,
      `export { HilSimulatorDrawer } from ${JSON.stringify(toImport('components/HilSimulatorDrawer.tsx'))};`,
      `export { getLocalizedRoleLabel } from ${JSON.stringify(toImport('utils/rbac.ts'))};`,
      `export { getReceiptReferenceLabel, formatOrderTypeLabel } from ${JSON.stringify(toImport('utils/profile-domain.ts'))};`,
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

    const cjsCode = built.outputFiles[0]!.text;
    const req = createRequire(import.meta.url);
    const cjsModule: { exports: Record<string, unknown> } = { exports: {} };
    new Function('exports', 'require', 'module', cjsCode)(cjsModule.exports, req, cjsModule);
    const mod = cjsModule.exports as Record<string, any>;

    const { DEFAULT_TH_FISCAL_CONFIG } = await import(
      '../../packages/shared-contracts/src/currency.ts'
    );
    const baseFiscal = {
      ...DEFAULT_TH_FISCAL_CONFIG,
      uiLocale: 'th' as const,
      receiptLocale: 'th' as const,
    };

    const renderTh = (el: React.ReactElement) =>
      renderToStaticMarkup(React.createElement(mod.I18nProvider, { fiscalConfig: baseFiscal }, el));

    // 1. Helpers: Role Label, Receipt Reference Label, OrderType Label
    assert.equal(mod.getLocalizedRoleLabel('KITCHEN', 'th', 'CONSTRUCTION'), 'ฝ่ายลานจัดวัสดุ (Yard)');
    assert.equal(mod.getLocalizedRoleLabel('KITCHEN', 'en', 'CONSTRUCTION'), 'Yard Picking');
    assert.ok(!mod.getReceiptReferenceLabel('CONSTRUCTION', 'th').includes('โต๊ะ'));
    assert.ok(!mod.getReceiptReferenceLabel('RETAIL', 'th').includes('โต๊ะ'));
    assert.ok(mod.getReceiptReferenceLabel('HOSPITALITY', 'th').includes('โต๊ะ'));
    assert.notEqual(mod.formatOrderTypeLabel('RETAIL', 'CONSTRUCTION', 'th'), 'RETAIL');

    // 2. PosCatalogStudioGrid + ProductEditorialArtwork: Construction SVG & Kit copy (zero Boba/Bottle/BOM Recipe)
    const constructionKitVariant = {
      id: 'VAR-CONST-KIT-1',
      itemId: 'ITM-CONST-KIT-1',
      itemName: 'ชุดประตูไม้สักพร้อมวงกบ',
      variantName: 'ชุด',
      sku: 'CON-DOOR-KIT',
      barcode: null,
      categoryId: 'CAT-CONST-TOOLS',
      categoryName: 'เครื่องมือช่าง',
      kitchenStation: 'NONE',
      unitName: 'ชุด',
      priceSatang: 350_000,
      averageCostMicroBaht: 250_000_000,
      defaultPurchaseCostMicroBaht: 250_000_000,
      inStockMilli: 0,
      lowStockThresholdMilli: 5_000,
      optimalStockMilli: 20_000,
      isComposite: true,
      useProduction: false,
      isWeightedScale: false,
      active: true,
      imageUrl: null,
    };
    const constGridHtml = renderTh(
      React.createElement(mod.PosCatalogStudioGrid, {
        categoriesById: new Map(),
        handleProductSelect: () => {},
        inCartQtyByVariant: new Map(),
        posSubView: 'STUDIO_CARDS',
        profile: 'CONSTRUCTION',
        searchQuery: '',
        selectedCategoryId: 'ALL',
        sellableCatalog: [constructionKitVariant],
        setSearchQuery: () => {},
        setSelectedCategoryId: () => {},
      })
    );
    assert.ok(constGridHtml.includes('cm-bag-'), 'CONSTRUCTION artwork must render Construction Materials SVG');
    assert.ok(constGridHtml.includes('ชุดประกอบ'), 'CONSTRUCTION composite card must say ชุดประกอบ');
    assert.ok(!constGridHtml.includes('boba-liq-'), 'CONSTRUCTION must never render boba cup SVG');
    assert.ok(!constGridHtml.includes('btl-body-'), 'CONSTRUCTION must never render chilled bottle SVG');
    assert.ok(!constGridHtml.includes('สูตร BOM'), 'CONSTRUCTION must never say สูตร BOM');

    // 3. VoidOrderAuthModal (HELD_BILL_VOID): zero kitchen/table copy in RETAIL & CONSTRUCTION
    const ownerUser = { id: 'USR-1', username: 'owner', displayName: 'Owner', role: 'OWNER', active: true };
    const voidSummary = {
      mode: 'HELD_BILL_VOID',
      salesOrderId: 'HB-1',
      receiptNumber: 'REF-01',
      abbTaxInvoiceNo: null,
      totalSatang: 10_000,
    };
    const voidRetailHtml = renderTh(
      React.createElement(mod.VoidOrderAuthModal, {
        open: true,
        order: voidSummary,
        currentUser: ownerUser,
        profile: 'RETAIL',
        onClose: () => {},
        onVoidAuthorized: async () => {},
      })
    );
    assert.ok(!voidRetailHtml.includes('ครัวแจ้งวัตถุดิบหมด'), 'RETAIL void presets must not mention kitchen');
    assert.ok(!voidRetailHtml.includes('เปิดโต๊ะผิด'), 'RETAIL void presets must not mention tables');

    const voidConstHtml = renderTh(
      React.createElement(mod.VoidOrderAuthModal, {
        open: true,
        order: voidSummary,
        currentUser: ownerUser,
        profile: 'CONSTRUCTION',
        onClose: () => {},
        onVoidAuthorized: async () => {},
      })
    );
    assert.ok(voidConstHtml.includes('ลานวัสดุแจ้งของหมด'), 'CONSTRUCTION void presets must use Yard terminology');
    assert.ok(!voidConstHtml.includes('ครัวแจ้งวัตถุดิบหมด'), 'CONSTRUCTION void presets must not mention kitchen');
    assert.ok(!voidConstHtml.includes('เปิดโต๊ะผิด'), 'CONSTRUCTION void presets must not mention tables');

    // 4. PosHeldBillsView: localized orderType & Yard/Held lock label (zero raw RETAIL / ส่งครัว KDS)
    const sampleHeld = {
      id: 'HB-99',
      outletId: 'OUTLET-HQ',
      referenceLabel: 'กข-4567',
      orderType: 'RETAIL',
      taxMode: 'INCLUSIVE',
      cart: [{ variantId: 'VAR-CONST-CEM', itemName: 'ปูนซีเมนต์ 50 กก.', kdsDispatched: true }],
      totalSatang: 14_500,
      heldByName: 'Cashier',
      heldAtIso: new Date().toISOString(),
    };
    const heldConstHtml = renderTh(
      React.createElement(mod.PosHeldBillsView, {
        currentUser: ownerUser,
        handleOpenVoidHeldBillModal: () => {},
        handleRecallHeldBill: async () => {},
        heldBills: [sampleHeld],
        outletId: 'OUTLET-HQ',
        posSubView: 'HELD_BILLS',
        profile: 'CONSTRUCTION',
        refreshServerHeldBills: async () => {},
        syncingHeldBills: false,
      })
    );
    assert.ok(heldConstHtml.includes('ส่งลานจัดวัสดุ (ล็อก)'), 'CONSTRUCTION held bill must say ส่งลานจัดวัสดุ (ล็อก)');
    assert.ok(!heldConstHtml.includes('ส่งครัว KDS'), 'CONSTRUCTION held bill must not say ส่งครัว KDS');

    // 5. KdsWorkspace: strict BAR vs YARD_CEMENT_SAND ticket & label isolation
    const mixedTickets = [
      {
        kitchenOrderId: 'KO-BAR-1',
        salesOrderId: 'SO-1',
        outletId: 'OUTLET-HQ',
        station: 'BAR',
        queueNumber: 'T-05',
        status: 'QUEUED',
        sequenceId: 1,
        createdAt: new Date().toISOString(),
        items: [{ id: 'KI-1', itemSummaryText: 'ชานมไต้หวันพ่นไฟ', quantityMilli: 1_000, modifiersSummaryText: '' }],
      },
      {
        kitchenOrderId: 'KO-YARD-1',
        salesOrderId: 'SO-2',
        outletId: 'OUTLET-HQ',
        station: 'YARD_CEMENT_SAND',
        queueNumber: 'YARD-01',
        status: 'QUEUED',
        sequenceId: 2,
        createdAt: new Date().toISOString(),
        items: [{ id: 'KI-2', itemSummaryText: 'ปูนซีเมนต์ 50 กก.', quantityMilli: 2_000, modifiersSummaryText: '' }],
      },
    ];
    const yardHtml = renderTh(
      React.createElement(mod.KdsWorkspace, {
        outletId: 'OUTLET-HQ',
        profile: 'CONSTRUCTION',
        initialTickets: mixedTickets,
        onRefreshBootstrap: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(yardHtml.includes('YARD-01'), 'Yard Picking must display YARD_* ticket');
    assert.ok(!yardHtml.includes('T-05'), 'Yard Picking must NEVER display café BAR ticket');
    assert.ok(yardHtml.includes('ทุกลานวัสดุ (All)'), 'Yard Picking must say ทุกลานวัสดุ (All)');
    assert.ok(yardHtml.includes('โซนลาน:'), 'Yard Picking ticket must say โซนลาน:');
    assert.ok(yardHtml.includes('เสียงแจ้งเตือน'), 'Yard Picking sound toggle must say เสียงแจ้งเตือน');
    assert.ok(!yardHtml.includes('เสียงกระดิ่ง'), 'Yard Picking must not say เสียงกระดิ่ง');

    const kdsHospHtml = renderTh(
      React.createElement(mod.KdsWorkspace, {
        outletId: 'OUTLET-HQ',
        profile: 'HOSPITALITY',
        initialTickets: mixedTickets,
        onRefreshBootstrap: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(kdsHospHtml.includes('T-05'), 'Hospitality KDS must display BAR ticket');
    assert.ok(!kdsHospHtml.includes('YARD-01'), 'Hospitality KDS must NEVER display YARD_* ticket');

    // 6. BomStudioWorkspace in CONSTRUCTION: Kit/Parts terminology, zero kitchen/recipe words
    const { resolveProfileFeatureFlags } = await import(
      '../../packages/ui-presentation/src/profiles/profile-config.ts'
    );
    const makeMockBootstrap = (profile: 'RETAIL' | 'HOSPITALITY' | 'HYBRID' | 'CONSTRUCTION') => ({
      profile,
      featureFlags: resolveProfileFeatureFlags(profile),
      fiscalConfig: baseFiscal,
      storeSettings: {
        storeName: 'Test Store',
        storeAddress: '',
        taxId: '0105567000123',
        branchCode: '00000',
        rdPosRegNo: 'E0100000001',
        promptPayId: '0812345678',
      },
      outlets: [{ id: 'OUTLET-HQ', code: 'HQ', name: 'HQ', isDefault: true }],
      categories: [],
      catalogDetailed: [constructionKitVariant],
      suppliers: [],
      modifierGroups: [],
      modifiers: [],
      bomEdges: [],
      staffUsers: [ownerUser],
      auditLogs: [],
      recentOrders: [],
      kdsTickets: [],
      drawerMovements: [],
      activeShift: null,
      printerConfig: { mode: 'SIMULATED_MEMORY', paperWidthMm: 80, autoKickDrawerOnCash: true },
      printer: { ready: true, pendingQueueLength: 0 },
      printerHealth: { paperReady: true, pendingSpoolCount: 0, printedCount: 0 },
      upsBanner: { severity: 'NONE', batteryChargePercent: 100, acPresent: true },
      cluster: { operatingMode: 'STANDALONE_IPC_ONLY', roleState: 'PRIMARY', currentEpoch: 1, ipcStats: { readsRouted: 0, writesRouted: 0 } },
      ledgerInvariant: { valid: true },
      usbBackups: [],
      usbBackupConfig: { configuredDir: '', mirrorLocalFallback: true },
    });

    const bomConstHtml = renderTh(
      React.createElement(mod.BomStudioWorkspace, {
        outletId: 'OUTLET-HQ',
        bootstrap: makeMockBootstrap('CONSTRUCTION'),
        currentUser: ownerUser,
        simulationModeEnabled: true,
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(bomConstHtml.includes('ชิ้นส่วน / วัสดุประกอบย่อย'), 'CONSTRUCTION BOM must say ชิ้นส่วน');
    assert.ok(bomConstHtml.includes('ต้นทุนชุดประกอบ (COGS)'), 'CONSTRUCTION BOM must say ต้นทุนชุดประกอบ (COGS)');
    assert.ok(!bomConstHtml.includes('วัตถุดิบ / ส่วนประกอบย่อย'), 'CONSTRUCTION BOM must not say วัตถุดิบ');

    // 7. SystemSettingsWorkspace: hide Guest QR tab in RETAIL & CONSTRUCTION; reveal in HOSPITALITY
    const settingsRetailHtml = renderTh(
      React.createElement(mod.SystemSettingsWorkspace, {
        outletId: 'OUTLET-HQ',
        bootstrap: makeMockBootstrap('RETAIL'),
        currentUser: ownerUser,
        simulationModeEnabled: false,
        onToggleSimulationMode: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(!settingsRetailHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'RETAIL Settings must hide Guest QR category');

    const settingsConstHtml = renderTh(
      React.createElement(mod.SystemSettingsWorkspace, {
        outletId: 'OUTLET-HQ',
        bootstrap: makeMockBootstrap('CONSTRUCTION'),
        currentUser: ownerUser,
        simulationModeEnabled: false,
        onToggleSimulationMode: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(!settingsConstHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'CONSTRUCTION Settings must hide Guest QR category');

    const settingsHospHtml = renderTh(
      React.createElement(mod.SystemSettingsWorkspace, {
        outletId: 'OUTLET-HQ',
        bootstrap: makeMockBootstrap('HOSPITALITY'),
        currentUser: ownerUser,
        simulationModeEnabled: false,
        onToggleSimulationMode: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(settingsHospHtml.includes('สั่งอาหารจากโต๊ะ (QR)'), 'HOSPITALITY Settings must show Guest QR category');

    // 8. HilSimulatorDrawer: profile-isolated scan presets
    const hilConstHtml = renderTh(
      React.createElement(mod.HilSimulatorDrawer, {
        open: true,
        onClose: () => {},
        bootstrap: makeMockBootstrap('CONSTRUCTION'),
        lastPrintedReceipt: null,
        onInjectScannedBarcodeToPos: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(hilConstHtml.includes('8859001000015'), 'CONSTRUCTION HIL must show cement barcode preset');
    assert.ok(!hilConstHtml.includes('หมูสามชั้น'), 'CONSTRUCTION HIL must not show fresh pork preset');

    const hilHospHtml = renderTh(
      React.createElement(mod.HilSimulatorDrawer, {
        open: true,
        onClose: () => {},
        bootstrap: makeMockBootstrap('HOSPITALITY'),
        lastPrintedReceipt: null,
        onInjectScannedBarcodeToPos: () => {},
        onRefreshState: async () => {},
        onToast: () => {},
      })
    );
    assert.ok(hilHospHtml.includes('CAFE-MT-16'), 'HOSPITALITY HIL must show café SKU preset');
    assert.ok(!hilHospHtml.includes('หมูสามชั้น'), 'HOSPITALITY HIL must not show fresh pork preset');
    assert.ok(!hilHospHtml.includes('ตราชั่ง'), 'HOSPITALITY HIL must not mention scale barcodes');

    // 9. Compiled Offline Staff Mobile Scanner SPA Bundle freshness check
    const staffBundlePath = path.resolve(
      import.meta.dirname,
      '../../packages/ui-presentation/src/server/staff-scanner/staff-scanner-client.bundle.js'
    );
    const staffBundleJs = fs.readFileSync(staffBundlePath, 'utf8');
    assert.ok(staffBundleJs.includes('businessProfile'), 'Staff SPA bundle must read session businessProfile');
    assert.ok(staffBundleJs.includes('unitPresets'), 'Staff SPA bundle must include profile unit preset definitions');
    assert.ok(staffBundleJs.includes('ปูนซีเมนต์ 50 กก.'), 'Staff SPA bundle must include Construction placeholder');
    assert.ok(staffBundleJs.includes('โซนลาน A-01'), 'Staff SPA bundle must include Construction yard notes placeholder');
    assert.ok(staffBundleJs.includes('ฐานข้อมูลออนไลน์'), 'Staff SPA bundle must include neutral online lookup label for Construction');
  });
});
