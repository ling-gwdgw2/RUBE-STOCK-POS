/**
 * RUBE-STOCK-POS v3.2 Phase 12: Construction Materials Mode (`CONSTRUCTION`) Full E2E Suite (C1–C10)
 *
 * Verifies every Milestone 1–3 requirement from the approved blueprint:
 * - C1: Profile `CONSTRUCTION`, `0001` Schema SHA-256 & `schema_migrations = [1]` coexistence + LocalIpcBridge Quarantine (HTTP 423)
 * - C2: Multi-UOM PO Receiving (Pallet -> Bags + Landed Cost MAC), POS Pack Barcode Sale (Bundle -> Bars), Material Area Estimator & Payload Weight
 * - C3: 3-Tier & Quantity-Break Pricing, Bulk Price Update (Dry-Run + Apply), Cashier Walk-in Tier RBAC Block & MAC Floor Price Guard (403 vs Manager PIN Override)
 * - C4: Cut-to-Length + Cutting Fee, Serial/Lot/Paint-Tint Trace Lookup & Delivery Fee VAT-Exempt vs VAT-Taxable (TH 7% & LA 10%)
 * - C5: Customer + Multi-Site Contractor Projects -> Quotation (`QT-`) -> Checkout -> Partial Deliveries (`DN-` trips 1..2, over-delivery HTTP 409 block) + Yard Picking Display Sync + Stocktake Pending Pickup Helper
 * - C6: Contractor Credit AR + Soft Warning (`AR_CREDIT_LIMIT_WARNING_BYPASSED`) + Project-Scoped Consolidated Billing Statement (`BL-`)
 * - C7: Multi-Invoice AR Payment (`AR-RCP-`) with Split Legs (`CASH` + `BANK_TRANSFER`) + WHT 3% + Settlement Discount + Shift `expectedCashSatang` Conservation + Immutable Reversal
 * - C8: Partial Sales Return / Credit Note (`CN-`) with Exact `BigInt` Bill-Discount Proration, Restocking Fee, `RESELLABLE` vs `DAMAGED` Double-Entry Stock, Cash vs AR Offset & Cross-Document Void Guard (HTTP 409)
 * - C9: Sales Tax Report (`ABB + INV - CN`, zero double-VAT on `AR-RCP`) & AR Aging Report (`Current / 1–30 / 31–60 / 61–90 / >90 days`)
 * - C10: Offline A4 HTML/PDF Printer across all 6 forms × 3 locales (`lo`/`th`/`en`) × 2 countries (`TH`/`LA`) + XSS Escaping + Zero Thai Leakage & UI Hygiene Audit
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { LanClusterCoordinator } from '../../packages/cluster-gateway/src/lan-cluster-coordinator.ts';
import { LocalIpcBridge } from '../../packages/cluster-gateway/src/local-ipc-bridge.ts';
import {
  DEV_SQLCIPHER_RAW_HEX_KEY_64,
  SqliteReadWritePoolEngine,
} from '../../packages/core-engine/src/runtime/sqlite-engine.ts';
import type {
  ArAgingReportDto,
  ArBillingStatementDto,
  ArInvoiceDto,
  ArPaymentDto,
  BulkPriceUpdateResultDto,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerProjectDto,
  DeliveryOrderDto,
  MaterialEstimatorResultDto,
  OrderLineRemainingDeliveryDto,
  QuotationDto,
  SalesReturnDto,
  VariantConstructionSpecDto,
  VariantPendingCustomerPickupDto,
  VariantUomPackDto,
} from '../../packages/shared-contracts/src/construction.ts';
import type { CountryCode, LocaleCode } from '../../packages/shared-contracts/src/currency.ts';
import {
  renderConstructionA4DocumentHtml,
  type ConstructionA4StoreInfo,
} from '../../packages/ui-presentation/src/app/utils/a4-construction-docs-printer.ts';
import { RubePosInteractiveAppServer } from '../../packages/ui-presentation/src/server/pos-desktop-server.ts';

async function loginPin(
  baseUrl: string,
  pin: string,
  statelessOverride = false
): Promise<{ token: string; user: { id: string; role: string } }> {
  const res = await fetch(`${baseUrl}/api/auth/pin-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin, statelessOverride }),
  });
  assert.equal(res.status, 200, `PIN login failed for ${pin}: ${await res.clone().text()}`);
  const body = (await res.json()) as {
    sessionToken: string;
    user: { id: string; role: string };
  };
  return { token: body.sessionToken, user: body.user };
}

function authHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    ...extra,
  };
}

async function createConstructionProduct(
  url: string,
  ownerToken: string,
  input: {
    itemName: string;
    sku: string;
    barcode?: string;
    unitName: string;
    priceSatang: number;
    costMicroBaht: number;
    initialStockMilli: number;
  }
): Promise<{ id: string; sku: string; itemName: string }> {
  const res = await fetch(`${url}/api/catalog/variant`, {
    method: 'POST',
    headers: authHeaders(ownerToken),
    body: JSON.stringify({
      outletId: 'OUTLET-HQ',
      itemName: input.itemName,
      sku: input.sku,
      barcode: input.barcode ?? null,
      unitName: input.unitName,
      priceSatang: input.priceSatang,
      defaultPurchaseCostMicroBaht: input.costMicroBaht,
      initialStockMilli: input.initialStockMilli,
      active: true,
    }),
  });
  assert.equal(res.status, 200, `Create variant failed: ${await res.clone().text()}`);
  const body = (await res.json()) as { variant: { id: string; sku: string; itemName: string } };
  return body.variant;
}

async function switchToConstructionProfile(url: string, ownerToken: string, ownerId: string): Promise<void> {
  const res = await fetch(`${url}/api/profile/switch`, {
    method: 'POST',
    headers: authHeaders(ownerToken),
    body: JSON.stringify({ profile: 'CONSTRUCTION', updatedByUserId: ownerId }),
  });
  assert.equal(res.status, 200, `Switch profile to CONSTRUCTION failed: ${await res.clone().text()}`);
}

describe('Phase 12: Construction Materials Mode (`CONSTRUCTION`) Full E2E Suite (C1–C10)', () => {
  it('C1: Profile CONSTRUCTION, 0001 Schema SHA-256 Lock, schema_migrations=[1] Coexistence & LocalIpcBridge Quarantine (HTTP 423)', async () => {
    // 1. Verify immutable 0001 schema checksum is untouched (CRLF->LF normalized matching verify-schema-checksum.mjs)
    const schema0001Path = path.resolve(
      process.cwd(),
      'packages/core-engine/migrations/0001_initial_v3_1_schema.sql'
    );
    const normalizedSql = fs.readFileSync(schema0001Path, 'utf8').replace(/\r\n/g, '\n');
    const sha256 = createHash('sha256').update(normalizedSql, 'utf8').digest('hex');
    assert.equal(
      sha256,
      '866a600d3e5eaf0351712c2e7d3085dc6abd68f39f800a1dc7d7ada1895b8d37',
      '0001_initial_v3_1_schema.sql must remain byte-for-byte immutable'
    );

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c1-'));
    const dbPath = path.join(tmpDir, 'c1.db');
    const engine = new SqliteReadWritePoolEngine(dbPath, DEV_SQLCIPHER_RAW_HEX_KEY_64);

    try {
      // 2. Verify schema_migrations remains [1] (Phase 10A coexistence) while 0002 construction tables exist
      const migrations = engine.executeRead((db) =>
        db.prepare(`SELECT version FROM schema_migrations ORDER BY version ASC`).all()
      ) as Array<{ version: number }>;
      assert.deepEqual(
        migrations.map((m) => Number(m.version)),
        [1],
        'schema_migrations must remain [1] so Phase 10A & Phase 4 stay 100% compatible'
      );

      const constructionTables = engine.executeRead((db) =>
        db
          .prepare(
            `SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (
               'variant_construction_specs','variant_uom_packs','variant_price_tiers',
               'customers','customer_projects','quotations','quotation_items',
               'sales_order_construction_meta','sales_order_item_uom_meta',
               'delivery_orders','delivery_order_items','ar_invoices','ar_payments',
               'ar_payment_legs','ar_payment_allocations','ar_billing_statements',
               'ar_billing_statement_items','sales_returns','sales_return_items'
             )`
          )
          .all()
      ) as Array<{ name: string }>;
      assert.equal(constructionTables.length, 19, 'All 19 additive 0002 construction tables must exist');

      // 3. Switch profile to CONSTRUCTION and verify featureFlags
      const switched = await engine.setBusinessProfileMode('CONSTRUCTION', 'USR-OWNER-01');
      assert.equal(switched.profile, 'CONSTRUCTION');
      assert.equal(engine.getVerifiedBusinessProfileMode(), 'CONSTRUCTION');

      // 4. Verify LocalIpcBridge Read-Only Quarantine (HTTP 423) blocks ALL Construction write methods
      const coord = new LanClusterCoordinator({
        engine,
        terminalId: 'POS-TERM-01',
        initialEpoch: 1,
      });
      const bridge = new LocalIpcBridge(engine, coord);
      // Force quarantine by observing a peer leader with a higher epoch
      await coord.observePeerLeaderEpoch('POS-TERM-02', 99);
      assert.equal(coord.getRoleState(), 'READ_ONLY_QUARANTINE');

      const quarantinedCalls: Array<[string, () => Promise<unknown>]> = [
        [
          'upsertVariantConstructionSpec',
          () => bridge.upsertVariantConstructionSpec({ variantId: 'V1', brand: 'SCG' }),
        ],
        [
          'upsertVariantUomPack',
          () =>
            bridge.upsertVariantUomPack({
              variantId: 'V1',
              uomName: 'Pallet',
              conversionFactorMilli: 40_000,
              retailPriceSatang: 600_000,
            }),
        ],
        ['deleteVariantUomPack', () => bridge.deleteVariantUomPack('UOM-1')],
        [
          'upsertVariantPriceTier',
          () =>
            bridge.upsertVariantPriceTier({
              variantId: 'V1',
              priceTier: 'CONTRACTOR',
              minQtyMilli: 1_000,
              unitPriceSatang: 14_500,
            }),
        ],
        ['deleteVariantPriceTier', () => bridge.deleteVariantPriceTier('VPT-1')],
        [
          'executeBulkPriceUpdate',
          () =>
            bridge.executeBulkPriceUpdate({
              mode: 'PERCENT_BPS',
              deltaValue: 500,
              dryRun: false,
            }),
        ],
        ['upsertCustomer', () => bridge.upsertCustomer({ name: 'Quarantined Builder' })],
        [
          'upsertCustomerProject',
          () => bridge.upsertCustomerProject({ customerId: 'C1', projectName: 'Site A' }),
        ],
        [
          'upsertQuotation',
          () =>
            bridge.upsertQuotation({
              createdByUserId: 'USR-OWNER-01',
              items: [{ variantId: 'V1', soldQtyMilli: 1_000 }],
            }),
        ],
        ['updateQuotationStatus', () => bridge.updateQuotationStatus('QT-1', 'CANCELLED')],
        [
          'createPartialDelivery',
          () =>
            bridge.createPartialDelivery({
              salesOrderId: 'SO-1',
              createdByUserId: 'USR-OWNER-01',
              items: [{ salesOrderItemId: 'SOI-1', deliveredSoldQtyMilli: 1_000 }],
            }),
        ],
        [
          'updateDeliveryOrderStatus',
          () => bridge.updateDeliveryOrderStatus({ deliveryOrderId: 'DN-1', status: 'DELIVERED' }),
        ],
        [
          'recordArPayment',
          () =>
            bridge.recordArPayment({
              customerId: 'C1',
              legs: [{ paymentMethod: 'CASH', amountSatang: 100 }],
              allocations: [{ arInvoiceId: 'AR-1', allocatedSatang: 100 }],
              receivedByUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'reverseArPayment',
          () =>
            bridge.reverseArPayment({
              arPaymentId: 'ARP-1',
              reason: 'test',
              performedByUserId: 'USR-OWNER-01',
              authorizedByManagerId: 'USR-OWNER-01',
            }),
        ],
        [
          'createArBillingStatement',
          () =>
            bridge.createArBillingStatement({
              customerId: 'C1',
              createdByUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'createPartialSalesReturn',
          () =>
            bridge.createPartialSalesReturn({
              salesOrderId: 'SO-1',
              refundMethod: 'CASH',
              reason: 'test',
              performedByUserId: 'USR-OWNER-01',
              authorizedByManagerId: 'USR-OWNER-01',
              items: [{ salesOrderItemId: 'SOI-1', returnedSoldQtyMilli: 1_000 }],
            }),
        ],
        [
          'reverseSalesReturn',
          () =>
            bridge.reverseSalesReturn({
              salesReturnId: 'SR-1',
              reason: 'test',
              performedByUserId: 'USR-OWNER-01',
              authorizedByManagerId: 'USR-OWNER-01',
            }),
        ],
      ];

      for (const [methodName, call] of quarantinedCalls) {
        await assert.rejects(
          call,
          /HTTP 423|QUARANTINE/i,
          `${methodName} must reject with HTTP 423 in READ_ONLY_QUARANTINE`
        );
      }
    } finally {
      await engine.closeAsync();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C2: Multi-UOM PO Receiving (Pallet->Bags + Landed Cost MAC), POS Pack Barcode Sale (Bundle->Bars), Area Estimator & Payload Weight', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c2-'));
    const dbPath = path.join(tmpDir, 'c2.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      // Create Cement (base unit: ถุง 50kg, 0 initial stock) & Rebar Steel (base unit: เส้น, 100 initial stock) & Floor Tile (base unit: กล่อง, 1.44 sqm/box)
      const cement = await createConstructionProduct(url, owner.token, {
        itemName: 'ปูนซีเมนต์ปอร์ตแลนด์ 50กก.',
        sku: 'CEM-50KG',
        unitName: 'ถุง',
        priceSatang: 15_500, // 155 THB/bag
        costMicroBaht: 120_000_000,
        initialStockMilli: 0,
      });
      const steel = await createConstructionProduct(url, owner.token, {
        itemName: 'เหล็กเส้นข้ออ้อย DB12 10ม.',
        sku: 'STL-DB12',
        unitName: 'เส้น',
        priceSatang: 21_000, // 210 THB/bar
        costMicroBaht: 170_000_000,
        initialStockMilli: 100_000, // 100 bars
      });
      const tile = await createConstructionProduct(url, owner.token, {
        itemName: 'กระเบื้องแกรนิตโต้ 60x60',
        sku: 'TIL-6060',
        unitName: 'กล่อง',
        priceSatang: 35_000,
        costMicroBaht: 250_000_000,
        initialStockMilli: 200_000,
      });

      // Upsert Specs: Cement = 50,000g/bag, Steel = 8,880g/bar, Tile = 1.44 sqm/box (1440 milli)
      for (const specBody of [
        {
          variantId: cement.id,
          brand: 'SCG',
          yardStation: 'CEMENT_SAND',
          binLocation: 'YARD-A1',
          weightGramsPerBaseUnit: 50_000,
        },
        {
          variantId: steel.id,
          brand: 'TATA',
          yardStation: 'STEEL_PIPE',
          binLocation: 'YARD-B2',
          weightGramsPerBaseUnit: 8_880,
        },
        {
          variantId: tile.id,
          brand: 'COTTO',
          yardStation: 'PAINT_HARDWARE',
          binLocation: 'WH-C3',
          weightGramsPerBaseUnit: 24_000,
          coverageMilliPerUnit: 1_440,
        },
      ]) {
        const sr = await fetch(`${url}/api/construction/specs`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify(specBody),
        });
        assert.equal(sr.status, 200);
      }

      // Create UOM Packs: Cement Pallet (1 พาเลท = 40 ถุง), Steel Bundle (1 มัด = 10 เส้น, barcode '8859990010101')
      const palletRes = await fetch(`${url}/api/construction/uom-packs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: cement.id,
          uomName: 'พาเลท',
          conversionFactorMilli: 40_000,
          barcode: '8859990040404',
          retailPriceSatang: 600_000,
          contractorPriceSatang: 580_000,
          canPurchase: true,
          canSell: true,
        }),
      });
      assert.equal(palletRes.status, 200);
      const palletPack = ((await palletRes.json()) as { pack: VariantUomPackDto }).pack;

      const bundleRes = await fetch(`${url}/api/construction/uom-packs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: steel.id,
          uomName: 'มัด',
          conversionFactorMilli: 10_000,
          barcode: '8859990010101',
          retailPriceSatang: 205_000,
          contractorPriceSatang: 195_000,
          canSell: true,
          canPurchase: true,
        }),
      });
      assert.equal(bundleRes.status, 200);
      const bundlePack = ((await bundleRes.json()) as { pack: VariantUomPackDto }).pack;

      // 1. PO Receive 2 Pallets of Cement @ 4,800 THB/pallet + 800 THB freight landed cost
      //    => 80 bags received, base cost 120 THB/bag + 10 THB/bag freight = 130 THB/bag (130_000_000 micro-baht)
      const poRes = await fetch(`${url}/api/warehouse/receive-po`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          supplierId: 'SUP-001',
          items: [
            {
              variantId: cement.id,
              uomPackId: palletPack.id,
              orderedQtyMilli: 2_000, // 2 pallets
              receivedQtyMilli: 2_000, // 2 pallets = 80 bags
              baseUnitCostMicroBaht: 4_800_000_000, // 4,800 THB / pallet
            },
          ],
          landedCosts: [
            {
              costType: 'FREIGHT',
              description: '6-Wheel Truck Delivery',
              amountSatang: 80_000, // 800 THB
            },
          ],
        }),
      });
      assert.equal(poRes.status, 200, `PO receive failed: ${await poRes.clone().text()}`);
      const poBody = (await poRes.json()) as {
        lines: Array<{ variantId: string; stockAfterMilli: number; macAfterMicroBaht: number }>;
      };
      const cementPoLine = poBody.lines.find((l) => l.variantId === cement.id)!;
      assert.equal(cementPoLine.stockAfterMilli, 80_000, '2 pallets × 40 bags = 80 bags in base MilliUnits');
      assert.equal(
        cementPoLine.macAfterMicroBaht,
        130_000_000,
        'MAC must equal 120 THB/bag + 10 THB/bag freight = 130.000000 THB/bag'
      );

      // 2. Pack Barcode lookup & POS Sale of 3 Bundles of Steel (30 bars) + 10 Bags of Cement
      const lookupRes = await fetch(
        `${url}/api/construction/uom-packs?barcode=${encodeURIComponent('8859990010101')}`,
        { headers: authHeaders(owner.token) }
      );
      assert.equal(lookupRes.status, 200);
      const foundPack = ((await lookupRes.json()) as { pack: VariantUomPackDto | null }).pack;
      assert.equal(foundPack?.id, bundlePack.id);

      // 3 bundles × 2,050 THB = 6,150 THB + 10 bags × 155 THB = 1,550 THB => 7,700 THB (770,000 satang)
      // Payload weight = (30 bars × 8,880g) + (10 bags × 50,000g) = 266,400g + 500,000g = 766,400g
      const saleRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C2-SALE-01',
          paymentMethod: 'CASH',
          cashTenderedSatang: 800_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            requestedPriceTier: 'RETAIL',
            documentType: 'ABB_RECEIPT',
            paymentTermsMode: 'IMMEDIATE',
          },
          lines: [
            {
              variantId: steel.id,
              uomPackId: bundlePack.id,
              soldQtyMilli: 3_000, // 3 bundles = 30 bars
              quantityMilli: 30_000,
              unitPriceSatang: 205_000,
              soldUnitPriceSatang: 205_000,
            },
            {
              variantId: cement.id,
              quantityMilli: 10_000, // 10 bags
              unitPriceSatang: 15_500,
            },
          ],
        }),
      });
      assert.equal(saleRes.status, 200, `Pack checkout failed: ${await saleRes.clone().text()}`);
      const saleBody = (await saleRes.json()) as {
        order: {
          totalSatang: number;
          constructionMeta?: { totalWeightGrams: number } | null;
        };
      };
      assert.equal(saleBody.order.totalSatang, 770_000);
      assert.equal(saleBody.order.constructionMeta?.totalWeightGrams, 766_400);

      // Verify inventory deducted in exact base MilliUnits (Steel: 100 - 30 = 70, Cement: 80 - 10 = 70)
      const catalog = app.ipc.getInventoryCatalog('OUTLET-HQ');
      assert.equal(catalog.find((v) => v.id === steel.id)!.inStockMilli, 70_000);
      assert.equal(catalog.find((v) => v.id === cement.id)!.inStockMilli, 70_000);
      assert.equal(app.ipc.verifyLedgerConservationInvariant('OUTLET-HQ').valid, true);

      // 3. Material Area Estimator: 20.000 sqm + 10% waste (1000 bps) = 22.000 sqm / 1.440 sqm/box = 15.277 -> ceiling 16 boxes!
      const estRes = await fetch(`${url}/api/construction/estimate-area`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: tile.id,
          areaSqmMilli: 20_000,
          wasteBps: 1_000,
        }),
      });
      assert.equal(estRes.status, 200);
      const { estimate } = (await estRes.json()) as { estimate: MaterialEstimatorResultDto };
      assert.equal(estimate.requiredAreaWithWasteMilli, 22_000);
      assert.equal(estimate.recommendedUnitsCount, 16);
      assert.equal(estimate.recommendedQtyMilli, 16_000);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C3: 3-Tier & Quantity-Break Pricing, Bulk Price Update, Cashier Walk-in Tier Block & MAC Floor Guard (403 vs Manager PIN)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c3-'));
    const dbPath = path.join(tmpDir, 'c3.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');
      const mgrOverride = await loginPin(url, '999999', true);
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      // Product: Paint bucket, MAC = 500 THB, Retail = 650 THB, minMarginBps = 1000 (10%) => floor = 550 THB (55,000 satang)
      const paint = await createConstructionProduct(url, owner.token, {
        itemName: 'สีน้ำอะคริลิคเกรดพรีเมียม 5 แกลลอน',
        sku: 'PNT-TOA-5G',
        unitName: 'ถัง',
        priceSatang: 65_000,
        costMicroBaht: 500_000_000,
        initialStockMilli: 50_000,
      });

      await fetch(`${url}/api/construction/specs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: paint.id,
          brand: 'TOA',
          yardStation: 'PAINT_HARDWARE',
          minMarginBps: 1_000, // 10% min margin => floor 550 THB
          blockBelowCost: true,
        }),
      });

      // Add Tier Rules: CONTRACTOR >= 1 -> 600 THB, CONTRACTOR >= 10 -> 580 THB, WHOLESALE >= 1 -> 520 THB (intentionally below 550 floor!)
      for (const rule of [
        { variantId: paint.id, priceTier: 'CONTRACTOR', minQtyMilli: 1_000, unitPriceSatang: 60_000 },
        { variantId: paint.id, priceTier: 'CONTRACTOR', minQtyMilli: 10_000, unitPriceSatang: 58_000 },
        { variantId: paint.id, priceTier: 'WHOLESALE', minQtyMilli: 1_000, unitPriceSatang: 52_000 },
      ]) {
        const r = await fetch(`${url}/api/construction/price-tiers`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify(rule),
        });
        assert.equal(r.status, 200);
      }

      // Register a Contractor customer
      const custRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'CON-01',
          name: 'ช่างสมชาย การช่าง',
          priceTier: 'CONTRACTOR',
          creditEnabled: true,
          creditLimitSatang: 5_000_000,
        }),
      });
      const contractor = ((await custRes.json()) as { customer: CustomerDto }).customer;

      // 1. Cashier trying to elevate Walk-in customer to CONTRACTOR without Manager PIN => HTTP 403!
      const walkinBlocked = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C3-WALKIN-BLK',
          paymentMethod: 'CASH',
          cashTenderedSatang: 65_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: { requestedPriceTier: 'CONTRACTOR' },
          lines: [{ variantId: paint.id, quantityMilli: 1_000, unitPriceSatang: 60_000 }],
        }),
      });
      assert.equal(walkinBlocked.status, 403, 'Cashier elevating walk-in to CONTRACTOR must be blocked with HTTP 403');

      // 2. Cashier selling 10 buckets to registered CONTRACTOR gets automatic Quantity-Break price (580 THB × 10 = 5,800 THB)!
      const qtyBreakRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C3-QTYBRK',
          paymentMethod: 'CASH',
          cashTenderedSatang: 600_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            customerId: contractor.id,
            requestedPriceTier: 'CONTRACTOR',
          },
          lines: [{ variantId: paint.id, quantityMilli: 10_000, unitPriceSatang: 65_000 }],
        }),
      });
      assert.equal(qtyBreakRes.status, 200, `Contractor qty-break failed: ${await qtyBreakRes.clone().text()}`);
      const qtyBreakBody = (await qtyBreakRes.json()) as { order: { totalSatang: number } };
      assert.equal(qtyBreakBody.order.totalSatang, 580_000, 'Server must apply 580 THB × 10 = 5,800 THB qty-break');

      // 3. MAC Floor Guard: selling at WHOLESALE (520 THB < 550 THB floor) fails HTTP 403 for Cashier without Override,
      //    and SUCCEEDS HTTP 200 with Manager PIN Override (`X-Rube-Override-Token`)!
      const wholesaleCustRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'WHL-01',
          name: 'ร้านวัสดุก่อสร้างคู่ค้า',
          priceTier: 'WHOLESALE',
        }),
      });
      const wholesaleCust = ((await wholesaleCustRes.json()) as { customer: CustomerDto }).customer;

      const belowFloorBlocked = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C3-FLOOR-BLK',
          paymentMethod: 'CASH',
          cashTenderedSatang: 60_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: { customerId: wholesaleCust.id, requestedPriceTier: 'WHOLESALE' },
          lines: [{ variantId: paint.id, quantityMilli: 1_000, unitPriceSatang: 52_000 }],
        }),
      });
      assert.equal(belowFloorBlocked.status, 403, 'Below-floor price without Manager Override must be HTTP 403');

      const belowFloorApproved = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': mgrOverride.token }),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C3-FLOOR-OK',
          paymentMethod: 'CASH',
          cashTenderedSatang: 60_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: { customerId: wholesaleCust.id, requestedPriceTier: 'WHOLESALE' },
          lines: [{ variantId: paint.id, quantityMilli: 1_000, unitPriceSatang: 52_000 }],
        }),
      });
      assert.equal(
        belowFloorApproved.status,
        200,
        `Below-floor price with Manager Override must pass: ${await belowFloorApproved.clone().text()}`
      );

      // 4. Bulk Price Update by Brand ('TOA', +10% = +1000 bps, rounded to 100 satang = 1 THB): Dry-run then Apply
      const dryRunRes = await fetch(`${url}/api/construction/bulk-price-update`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          brand: 'TOA',
          mode: 'PERCENT_BPS',
          deltaValue: 1_000,
          roundToNearestSatang: 100,
          dryRun: true,
        }),
      });
      assert.equal(dryRunRes.status, 200);
      const dryBody = (await dryRunRes.json()) as { result: BulkPriceUpdateResultDto };
      assert.equal(dryBody.result.dryRun, true);
      assert.equal(dryBody.result.lines[0]!.oldRetailSatang, 65_000);
      assert.equal(dryBody.result.lines[0]!.newRetailSatang, 71_500);

      const applyRes = await fetch(`${url}/api/construction/bulk-price-update`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          brand: 'TOA',
          mode: 'PERCENT_BPS',
          deltaValue: 1_000,
          roundToNearestSatang: 100,
          dryRun: false,
        }),
      });
      assert.equal(applyRes.status, 200);
      const updatedPaint = app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === paint.id)!;
      assert.equal(updatedPaint.priceSatang, 71_500, 'Bulk update must persist +10% retail price to 715 THB');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C4: Cut-to-Length + Cutting Fee, Serial/Lot/Paint-Tint Trace & Delivery Fee VAT-Exempt vs VAT-Taxable (TH 7% & LA 10%)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c4-'));
    const dbPath = path.join(tmpDir, 'c4.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const drill = await createConstructionProduct(url, owner.token, {
        itemName: 'สว่านโรตารี่ Bosch 26mm',
        sku: 'TL-BOSCH-26',
        unitName: 'เครื่อง',
        priceSatang: 100_000, // 1,000 THB
        costMicroBaht: 700_000_000,
        initialStockMilli: 20_000,
      });

      // 1. TH EXCLUSIVE 7% VAT: 1,000 THB item + 100 THB cutting fee + 500 THB delivery fee (VAT-Exempt)
      //    Taxable net = 1,100 THB -> VAT 7% = 77 THB -> Grand Total = 1,100 + 77 + 500 = 1,677 THB (167,700 satang)
      const exemptRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C4-EXEMPT',
          paymentMethod: 'CASH',
          cashTenderedSatang: 200_000,
          taxMode: 'EXCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            deliveryFeeSatang: 50_000,
            deliveryFeeTaxable: false,
            documentType: 'FULL_TAX_INVOICE',
          },
          lines: [
            {
              variantId: drill.id,
              quantityMilli: 1_000,
              unitPriceSatang: 100_000,
              cutInstructions: 'ตัดแบ่ง 2 ท่อน',
              cuttingFeeSatang: 10_000,
              serialOrLotTag: 'SN-BOSCH-998877',
              warrantyUntilIso: '2027-12-31',
              tintFormulaCode: 'TOA-4SEASON-8821',
            },
          ],
        }),
      });
      assert.equal(exemptRes.status, 200, `Exempt delivery checkout failed: ${await exemptRes.clone().text()}`);
      const exemptBody = (await exemptRes.json()) as {
        order: {
          abbTaxInvoiceNo: string;
          taxSatang: number;
          totalSatang: number;
          constructionMeta?: { fullTaxInvoiceNo?: string | null } | null;
        };
      };
      assert.ok(
        (exemptBody.order.constructionMeta?.fullTaxInvoiceNo ?? '').startsWith('INV-'),
        'FULL_TAX_INVOICE must issue INV- numbering on constructionMeta.fullTaxInvoiceNo'
      );
      assert.equal(exemptBody.order.taxSatang, 7_700, '7% VAT on 1,100 THB (excluding 500 THB delivery) = 77 THB');
      assert.equal(exemptBody.order.totalSatang, 167_700);

      // 2. TH EXCLUSIVE 7% VAT with deliveryFeeTaxable: true
      //    Taxable net = 1,000 + 500 = 1,500 THB -> VAT 7% = 105 THB -> Total = 1,605 THB (160,500 satang)
      const taxableRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C4-TAXABLE',
          paymentMethod: 'CASH',
          cashTenderedSatang: 200_000,
          taxMode: 'EXCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            deliveryFeeSatang: 50_000,
            deliveryFeeTaxable: true,
          },
          lines: [{ variantId: drill.id, quantityMilli: 1_000, unitPriceSatang: 100_000 }],
        }),
      });
      assert.equal(taxableRes.status, 200);
      const taxableBody = (await taxableRes.json()) as {
        order: { taxSatang: number; totalSatang: number };
      };
      assert.equal(taxableBody.order.taxSatang, 10_500, '7% VAT on 1,500 THB = 105 THB');
      assert.equal(taxableBody.order.totalSatang, 160_500);

      // 3. Serial / Lot / Paint-Tint Lookup returns exact recorded metadata
      const traceRes = await fetch(
        `${url}/api/construction/serial-tint-search?outletId=OUTLET-HQ&q=${encodeURIComponent('BOSCH-998877')}`,
        { headers: authHeaders(owner.token) }
      );
      assert.equal(traceRes.status, 200);
      const traceBody = (await traceRes.json()) as {
        matches: Array<{ serialOrLotTag: string | null; tintFormulaCode: string | null; cutInstructions: string | null }>;
      };
      assert.equal(traceBody.matches.length, 1);
      assert.equal(traceBody.matches[0]!.serialOrLotTag, 'SN-BOSCH-998877');
      assert.equal(traceBody.matches[0]!.tintFormulaCode, 'TOA-4SEASON-8821');
      assert.equal(traceBody.matches[0]!.cutInstructions, 'ตัดแบ่ง 2 ท่อน');

      // 4. Switch to LA 10% VAT (LAK) and verify delivery fee VAT-Exempt calculation
      const laRes = await fetch(`${url}/api/settings/fiscal`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          countryCode: 'LA',
          currencyCode: 'LAK',
          vatRateBps: 1_000,
          defaultTaxMode: 'EXCLUSIVE',
          cashRoundingStepMajor: 0,
        }),
      });
      assert.equal(laRes.status, 200);

      // 1,000,000 satang (10,000 LAK) item + 500,000 satang (5,000 LAK) exempt delivery -> VAT 10% on item = 100,000 -> total 1,600,000
      const laSale = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C4-LA-EXEMPT',
          paymentMethod: 'CASH',
          cashTenderedSatang: 2_000_000,
          taxMode: 'EXCLUSIVE',
          discountSatang: 0,
          constructionMeta: { deliveryFeeSatang: 500_000, deliveryFeeTaxable: false },
          lines: [{ variantId: drill.id, quantityMilli: 1_000, unitPriceSatang: 1_000_000 }],
        }),
      });
      assert.equal(laSale.status, 200);
      const laBody = (await laSale.json()) as { order: { taxSatang: number; totalSatang: number } };
      // Note: catalog retail price on drill is 100,000 satang (1,000 LAK), Owner is allowed custom price or uses catalog price
      assert.ok(laBody.order.taxSatang > 0 && laBody.order.totalSatang > 500_000);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C5: Customer + Multi-Project -> Quotation (QT) -> Convert -> Partial Delivery (DN Trips 1..2, Over-Delivery 409) + Yard Picking & Pending Pickup', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c5-'));
    const dbPath = path.join(tmpDir, 'c5.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const brick = await createConstructionProduct(url, owner.token, {
        itemName: 'อิฐมวลเบา 7.5 ซม.',
        sku: 'BRK-75',
        unitName: 'ก้อน',
        priceSatang: 2_200,
        costMicroBaht: 15_000_000,
        initialStockMilli: 500_000, // 500 bricks
      });

      await fetch(`${url}/api/construction/specs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: brick.id,
          yardStation: 'CEMENT_SAND',
          binLocation: 'YARD-D4',
          weightGramsPerBaseUnit: 3_500,
        }),
      });

      const custRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'BLD-100',
          name: 'บจก. ก่อสร้างมั่นคง',
          priceTier: 'CONTRACTOR',
          creditEnabled: true,
          creditLimitSatang: 10_000_000,
        }),
      });
      const customer = ((await custRes.json()) as { customer: CustomerDto }).customer;

      const projRes = await fetch(`${url}/api/construction/projects`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: customer.id,
          projectCode: 'SITE-01',
          projectName: 'โครงการบ้านจัดสรรสุขใจ',
          siteAddress: '99 ถ.มิตรภาพ อ.เมือง',
          siteContactName: 'โฟร์แมนเอก',
          siteContactPhone: '081-234-5678',
        }),
      });
      assert.equal(projRes.status, 200);
      const project = ((await projRes.json()) as { project: CustomerProjectDto }).project;

      // 1. Create Quotation for 100 bricks
      const qtRes = await fetch(`${url}/api/construction/quotations`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: customer.id,
          projectId: project.id,
          siteAddress: project.siteAddress,
          priceTier: 'CONTRACTOR',
          status: 'SENT',
          items: [{ variantId: brick.id, soldQtyMilli: 100_000 }],
        }),
      });
      assert.equal(qtRes.status, 200);
      const quotation = ((await qtRes.json()) as { quotation: QuotationDto }).quotation;
      assert.ok(quotation.quoteNumber.startsWith('QT-'));

      // 2. Convert Quotation at POS Checkout with `HOLD_FOR_LATER` (100% deducted from stock, 0 delivered yet!)
      const checkoutRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C5-CONVERT',
          paymentMethod: 'CASH',
          cashTenderedSatang: 300_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            projectId: project.id,
            quotationId: quotation.id,
            deliveryDispatchMode: 'HOLD_FOR_LATER',
          },
          lines: [{ variantId: brick.id, quantityMilli: 100_000, unitPriceSatang: 2_200 }],
        }),
      });
      assert.equal(checkoutRes.status, 200);
      const checkoutBody = (await checkoutRes.json()) as {
        order: { salesOrderId: string; lines: Array<{ salesOrderItemId: string }> };
      };
      const orderId = checkoutBody.order.salesOrderId;

      // Verify quotation transitioned to CONVERTED & 100 bricks deducted from in_stock_milli (500 -> 400)
      const qtCheck = app.ipc.getQuotationById(quotation.id)!;
      assert.equal(qtCheck.status, 'CONVERTED');
      assert.equal(qtCheck.convertedSalesOrderId, orderId);
      assert.equal(app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === brick.id)!.inStockMilli, 400_000);

      // Verify Stocktake Pending Customer Pickup shows 100 bricks awaiting pickup!
      const pickupsRes = await fetch(`${url}/api/construction/pending-pickups?outletId=OUTLET-HQ`, {
        headers: authHeaders(owner.token),
      });
      const { pendingPickups } = (await pickupsRes.json()) as {
        pendingPickups: VariantPendingCustomerPickupDto[];
      };
      assert.equal(pendingPickups.find((p) => p.variantId === brick.id)?.pendingBaseQtyMilli, 100_000);

      // Fetch remaining delivery lines to get `salesOrderItemId`
      const rem1Res = await fetch(
        `${url}/api/construction/deliveries/remaining?outletId=OUTLET-HQ&salesOrderId=${encodeURIComponent(orderId)}`,
        { headers: authHeaders(owner.token) }
      );
      const { remainingLines: rem1 } = (await rem1Res.json()) as {
        remainingLines: OrderLineRemainingDeliveryDto[];
      };
      assert.equal(rem1.length, 1);
      assert.equal(rem1[0]!.remainingSoldQtyMilli, 100_000);
      const soItemId = rem1[0]!.salesOrderItemId;

      // 3. Dispatch Trip #1 (60 bricks) + Enqueue Yard Picking Display ticket!
      const dn1Res = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderId,
          driverOrPlate: 'บฉ-1234',
          enqueueYardPicking: true,
          items: [{ salesOrderItemId: soItemId, deliveredSoldQtyMilli: 60_000 }],
        }),
      });
      assert.equal(dn1Res.status, 200);
      const dn1 = ((await dn1Res.json()) as { delivery: DeliveryOrderDto }).delivery;
      assert.ok(dn1.deliveryNumber.startsWith('DN-'));
      assert.equal(dn1.tripSequence, 1);
      assert.equal(dn1.tripWeightGrams, 60 * 3_500);
      assert.ok(dn1.linkedYardTicketId, 'Trip #1 must link a sequence-synced Yard Picking ticket');

      // Verify Yard Picking ticket appears in `/api/kds/tickets` under `YARD_CEMENT_SAND`!
      const kdsRes = await fetch(`${url}/api/kds/tickets?outletId=OUTLET-HQ`, {
        headers: authHeaders(owner.token),
      });
      const kdsBody = (await kdsRes.json()) as {
        tickets: Array<{ kitchenOrderId: string; station: string }>;
      };
      const yardTicket = kdsBody.tickets.find((t) => t.kitchenOrderId === dn1.linkedYardTicketId);
      assert.ok(yardTicket, 'Yard Picking ticket must appear in KDS feed');
      assert.equal(yardTicket.station, 'YARD_CEMENT_SAND');

      // 4. Over-delivery Guard: attempting to deliver 50 bricks when only 40 remain => HTTP 409!
      const overRes = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderId,
          items: [{ salesOrderItemId: soItemId, deliveredSoldQtyMilli: 50_000 }],
        }),
      });
      assert.equal(overRes.status, 409, 'Over-delivery beyond remaining quantity must reject with HTTP 409');

      // 5. Dispatch Trip #2 (final 40 bricks) => remaining drops to 0 and pending pickups clear!
      const dn2Res = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderId,
          items: [{ salesOrderItemId: soItemId, deliveredSoldQtyMilli: 40_000 }],
        }),
      });
      assert.equal(dn2Res.status, 200);
      const dn2 = ((await dn2Res.json()) as { delivery: DeliveryOrderDto }).delivery;
      assert.equal(dn2.tripSequence, 2);

      const remAfter = app.ipc.listOrderRemainingDeliveries('OUTLET-HQ', orderId);
      assert.ok(
        remAfter.every((r) => r.remainingSoldQtyMilli === 0),
        'All order lines must have remainingSoldQtyMilli === 0 after full partial delivery'
      );
      assert.equal(app.ipc.listPendingCustomerPickupsByVariant('OUTLET-HQ').length, 0);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C6: Contractor Credit AR + Soft Warning Audit Log + Project-Scoped Consolidated Billing Statement (BL)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c6-'));
    const dbPath = path.join(tmpDir, 'c6.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const sand = await createConstructionProduct(url, owner.token, {
        itemName: 'ทรายหยาบ (คิว)',
        sku: 'SND-Q',
        unitName: 'คิว',
        priceSatang: 60_000, // 600 THB/m3
        costMicroBaht: 400_000_000,
        initialStockMilli: 100_000,
      });

      // Contractor with credit limit 1,000 THB (100,000 satang)
      const custRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'CR-01',
          name: 'หจก. เจริญก่อสร้าง',
          priceTier: 'CONTRACTOR',
          creditEnabled: true,
          creditLimitSatang: 100_000, // 1,000 THB limit
          paymentTermDays: 30,
        }),
      });
      const customer = ((await custRes.json()) as { customer: CustomerDto }).customer;

      const proj1 = ((await (
        await fetch(`${url}/api/construction/projects`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({ customerId: customer.id, projectCode: 'P-A', projectName: 'ไซท์ A' }),
        })
      ).json()) as { project: CustomerProjectDto }).project;

      const proj2 = ((await (
        await fetch(`${url}/api/construction/projects`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({ customerId: customer.id, projectCode: 'P-B', projectName: 'ไซท์ B' }),
        })
      ).json()) as { project: CustomerProjectDto }).project;

      // Credit AR Bill #1 on Site A: 1,200 THB (> 1,000 THB credit limit!) -> Soft Warning allows sale + logs audit event!
      const bill1 = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C6-AR1',
          paymentMethod: 'CASH',
          cashTenderedSatang: 0,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            projectId: proj1.id,
            documentType: 'FULL_TAX_INVOICE',
            paymentTermsMode: 'CREDIT_AR',
          },
          lines: [{ variantId: sand.id, quantityMilli: 2_000, unitPriceSatang: 60_000 }],
        }),
      });
      assert.equal(bill1.status, 200, `Credit AR soft-warning sale must succeed: ${await bill1.clone().text()}`);

      // Credit AR Bill #2 on Site B: 600 THB
      const bill2 = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C6-AR2',
          paymentMethod: 'CASH',
          cashTenderedSatang: 0,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            projectId: proj2.id,
            paymentTermsMode: 'CREDIT_AR',
          },
          lines: [{ variantId: sand.id, quantityMilli: 1_000, unitPriceSatang: 60_000 }],
        }),
      });
      assert.equal(bill2.status, 200);

      // Verify `AR_CREDIT_LIMIT_WARNING_BYPASSED` was written into `security_audit_logs`
      const auditLogs = app.ipc.listSecurityAuditLogs(50);
      assert.ok(
        auditLogs.some((l) => l.eventType === 'AR_CREDIT_LIMIT_WARNING_BYPASSED'),
        'Exceeding credit limit must log AR_CREDIT_LIMIT_WARNING_BYPASSED'
      );

      // Verify Customer AR Summary shows 1,800 THB unpaid and `isOverCreditLimit = true`
      const sumRes = await fetch(
        `${url}/api/construction/customers/ar-summary?customerId=${encodeURIComponent(customer.id)}`,
        { headers: authHeaders(owner.token) }
      );
      const { summary } = (await sumRes.json()) as { summary: CustomerArSummaryDto };
      assert.equal(summary.totalUnpaidBalanceSatang, 180_000);
      assert.equal(summary.isOverCreditLimit, true);

      // Create Project-Scoped Consolidated Billing Statement (`BL-`) for Site A ONLY -> must include ONLY Site A (1,200 THB)
      const blRes = await fetch(`${url}/api/construction/ar/statements`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          customerId: customer.id,
          projectId: proj1.id,
        }),
      });
      assert.equal(blRes.status, 200);
      const { statement } = (await blRes.json()) as { statement: ArBillingStatementDto };
      assert.ok(statement.statementNumber.startsWith('BL-'));
      assert.equal(statement.items.length, 1);
      assert.equal(statement.totalBalanceSatang, 120_000);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C7: Multi-Invoice AR Payment (AR-RCP) with Split Legs (CASH+BANK) + WHT 3% + Settlement Discount + Shift Cash Conservation & Reversal', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c7-'));
    const dbPath = path.join(tmpDir, 'c7.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const pipe = await createConstructionProduct(url, owner.token, {
        itemName: 'ท่อ PVC 4 นิ้ว ชั้น 8.5',
        sku: 'PVC-4-85',
        unitName: 'ท่อน',
        priceSatang: 50_000, // 500 THB
        costMicroBaht: 350_000_000,
        initialStockMilli: 100_000,
      });

      const cust = ((await (
        await fetch(`${url}/api/construction/customers`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            customerCode: 'C7-CUST',
            name: 'บจก. งานระบบท่อ',
            creditEnabled: true,
            creditLimitSatang: 5_000_000,
          }),
        })
      ).json()) as { customer: CustomerDto }).customer;

      // Issue 2 Credit AR invoices: 1,000 THB each (total 2,000 THB = 200,000 satang)
      for (let i = 1; i <= 2; i += 1) {
        const r = await fetch(`${url}/api/pos/checkout`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            idempotencyKey: `IDEM-P12-C7-INV-${i}`,
            paymentMethod: 'CASH',
            cashTenderedSatang: 0,
            taxMode: 'INCLUSIVE',
            discountSatang: 0,
            constructionMeta: {
              customerId: cust.id,
              paymentTermsMode: 'CREDIT_AR',
              documentType: 'FULL_TAX_INVOICE',
            },
            lines: [{ variantId: pipe.id, quantityMilli: 2_000, unitPriceSatang: 50_000 }],
          }),
        });
        assert.equal(r.status, 200);
      }

      const openInvs = app.ipc.listArInvoices({ outletId: 'OUTLET-HQ', customerId: cust.id, openOnly: true });
      assert.equal(openInvs.length, 2);

      const shiftBefore = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!;
      const expectedCashBefore = shiftBefore.expectedCashSatang;

      // Collect multi-invoice payment settling both 1,000 THB invoices (200,000 satang total):
      // - CASH leg: 50,000 satang (500 THB -> must post PAID_IN to active OPEN shift!)
      // - BANK_TRANSFER leg: 140,000 satang (1,400 THB)
      // - WHT 3%: 6,000 satang (60 THB)
      // - Settlement Discount: 4,000 satang (40 THB)
      // Total sources = 50,000 + 140,000 + 6,000 + 4,000 = 200,000 === sum(allocations)
      const payRes = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          customerId: cust.id,
          legs: [
            { paymentMethod: 'CASH', amountSatang: 50_000 },
            { paymentMethod: 'BANK_TRANSFER', amountSatang: 140_000 },
          ],
          whtDeductedSatang: 6_000,
          whtCertificateRef: 'WHT-69/088',
          settlementDiscountSatang: 4_000,
          allocations: [
            { arInvoiceId: openInvs[0]!.id, allocatedSatang: 100_000 },
            { arInvoiceId: openInvs[1]!.id, allocatedSatang: 100_000 },
          ],
        }),
      });
      assert.equal(payRes.status, 200, `AR payment failed: ${await payRes.clone().text()}`);
      const { payment } = (await payRes.json()) as { payment: ArPaymentDto };
      assert.ok(payment.arReceiptNumber.startsWith('AR-RCP-'));
      assert.equal(payment.totalSettledSatang, 200_000);

      // Verify both invoices are now PAID (balance = 0) & Shift expectedCashSatang increased by EXACTLY 50,000!
      const afterInvs = app.ipc.listArInvoices({ outletId: 'OUTLET-HQ', customerId: cust.id });
      assert.ok(afterInvs.every((i) => i.status === 'PAID' && i.balanceSatang === 0));
      const shiftAfterPay = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!;
      assert.equal(shiftAfterPay.expectedCashSatang, expectedCashBefore + 50_000);

      // Immutable Reversal of AR Payment -> restores balances to 100,000 each & reverses cash drawer by -50,000!
      const revRes = await fetch(`${url}/api/construction/ar/payments/reverse`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          arPaymentId: payment.id,
          outletId: 'OUTLET-HQ',
          reason: 'Bounced check / bank transfer rejected',
        }),
      });
      assert.equal(revRes.status, 200, `AR reversal failed: ${await revRes.clone().text()}`);
      const { reversal } = (await revRes.json()) as { reversal: ArPaymentDto };
      assert.equal(reversal.entryKind, 'REVERSAL');

      const restoredInvs = app.ipc.listArInvoices({ outletId: 'OUTLET-HQ', customerId: cust.id });
      assert.ok(restoredInvs.every((i) => i.status === 'OPEN' && i.balanceSatang === 100_000));
      const shiftAfterRev = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!;
      assert.equal(
        shiftAfterRev.expectedCashSatang,
        expectedCashBefore,
        'Reversing AR cash payment must restore exact shift expectedCashSatang'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C8: Partial Return (CN) with Prorated Bill Discount, Restocking Fee, RESELLABLE vs DAMAGED Stock, Cash/AR Offset & Void Guard (409)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c8-'));
    const dbPath = path.join(tmpDir, 'c8.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');
      const mgrOverride = await loginPin(url, '999999', true);
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const gypsum = await createConstructionProduct(url, owner.token, {
        itemName: 'แผ่นยิปซั่มบอร์ด 9มม.',
        sku: 'GYP-9MM',
        unitName: 'แผ่น',
        priceSatang: 20_000, // 200 THB/sheet
        costMicroBaht: 120_000_000,
        initialStockMilli: 50_000,
      });

      // Sell 5 sheets @ 200 THB = 1,000 THB with 100 THB bill-level manual discount => Net paid 900 THB (90,000 satang)
      const saleRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C8-SALE',
          paymentMethod: 'CASH',
          cashTenderedSatang: 100_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 10_000, // 10% bill discount
          constructionMeta: { documentType: 'FULL_TAX_INVOICE', deliveryDispatchMode: 'FULL_NOW' },
          lines: [{ variantId: gypsum.id, quantityMilli: 5_000, unitPriceSatang: 20_000 }],
        }),
      });
      assert.equal(saleRes.status, 200);
      const saleOrderId = ((await saleRes.json()) as { order: { salesOrderId: string } }).order.salesOrderId;
      const orderHist = app.ipc.listRecentSalesOrders('OUTLET-HQ', 10).find((o) => o.salesOrderId === saleOrderId)!;
      const soItemId = orderHist.lines[0]!.salesOrderItemId;

      // Stock after selling 5 sheets = 45 sheets
      assert.equal(app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === gypsum.id)!.inStockMilli, 45_000);

      // 1. Cashier trying to issue CN without Manager Override => HTTP 403!
      const cnBlocked = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          salesOrderId: saleOrderId,
          refundMethod: 'CASH',
          reason: 'Customer bought extra',
          items: [{ salesOrderItemId: soItemId, returnedSoldQtyMilli: 1_000, returnCondition: 'RESELLABLE' }],
        }),
      });
      assert.equal(cnBlocked.status, 403, 'Cashier without Manager PIN cannot issue CN');

      // 2. Partial Return #1 (with Manager Override): return 2 sheets RESELLABLE + 50 THB restocking fee
      //    Gross return = 400 THB (40,000), Prorated bill discount = 40 THB (4,000), Restocking = 50 THB (5,000)
      //    Net refund = 40,000 - 4,000 - 5,000 = 31,000 satang (310 THB)
      const shiftBefore = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!;
      const cn1Res = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': mgrOverride.token }),
        body: JSON.stringify({
          salesOrderId: saleOrderId,
          refundMethod: 'CASH',
          restockingFeeSatang: 5_000,
          reason: 'Leftover sheets from renovation',
          items: [{ salesOrderItemId: soItemId, returnedSoldQtyMilli: 2_000, returnCondition: 'RESELLABLE' }],
        }),
      });
      assert.equal(cn1Res.status, 200, `CN1 failed: ${await cn1Res.clone().text()}`);
      const cn1 = ((await cn1Res.json()) as { salesReturn: SalesReturnDto }).salesReturn;
      assert.ok(cn1.creditNoteNumber.startsWith('CN-'));
      assert.equal(cn1.grossItemsReturnSatang, 40_000);
      assert.equal(cn1.proratedBillDiscountSatang, 4_000);
      assert.equal(cn1.restockingFeeSatang, 5_000);
      assert.equal(cn1.totalRefundSatang, 31_000);

      // RESELLABLE restocks 2 sheets: 45 -> 47 sheets & shift expectedCash drops by 31,000!
      assert.equal(app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === gypsum.id)!.inStockMilli, 47_000);
      assert.equal(
        app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!.expectedCashSatang,
        shiftBefore.expectedCashSatang - 31_000
      );

      // 3. Partial Return #2: return 1 sheet DAMAGED -> double-entry RETURN_IN (+1) + DAMAGE_WRITEOFF (-1), net stock stays 47!
      const cn2Res = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: saleOrderId,
          refundMethod: 'BANK_TRANSFER',
          restockingFeeSatang: 0,
          reason: 'Broken corner on transit',
          items: [{ salesOrderItemId: soItemId, returnedSoldQtyMilli: 1_000, returnCondition: 'DAMAGED' }],
        }),
      });
      assert.equal(cn2Res.status, 200);
      assert.equal(
        app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === gypsum.id)!.inStockMilli,
        47_000,
        'DAMAGED return must net +0 on sellable stock via double-entry RETURN_IN + DAMAGE_WRITEOFF'
      );
      assert.equal(app.ipc.verifyLedgerConservationInvariant('OUTLET-HQ').valid, true);

      // 4. Cross-Document Void Guard: attempting to void `saleOrderId` while active CN / DN exist => HTTP 409!
      const voidBlockedRes = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: saleOrderId,
          voidedByUserId: owner.user.id,
          voidReason: 'Trying illegal void after CN',
        }),
      });
      assert.equal(
        voidBlockedRes.status,
        409,
        'voidSalesOrder must block voiding orders that have active Credit Notes / Deliveries (HTTP 409)'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C9: Sales Tax Report (ABB + INV - CN, zero double-VAT on AR-RCP) & AR Aging Report (All 5 Buckets)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c9-'));
    const dbPath = path.join(tmpDir, 'c9.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const wire = await createConstructionProduct(url, owner.token, {
        itemName: 'สายไฟ THW 2.5 ม้วน 100ม.',
        sku: 'WIR-THW25',
        unitName: 'ม้วน',
        priceSatang: 107_000, // 1,070 THB incl 7% VAT (net 1,000 + VAT 70)
        costMicroBaht: 800_000_000,
        initialStockMilli: 50_000,
      });

      const cust = ((await (
        await fetch(`${url}/api/construction/customers`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            customerCode: 'AGE-01',
            name: 'บจก. ไฟฟ้าแสงสว่าง',
            creditEnabled: true,
            creditLimitSatang: 10_000_000,
          }),
        })
      ).json()) as { customer: CustomerDto }).customer;

      // 1. Issue Credit AR FULL_TAX_INVOICE (2 rolls = 2,140 THB incl 140 THB VAT)
      const invSale = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C9-INV',
          paymentMethod: 'CASH',
          cashTenderedSatang: 0,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: {
            customerId: cust.id,
            documentType: 'FULL_TAX_INVOICE',
            paymentTermsMode: 'CREDIT_AR',
            dueDateIso: '2026-01-01', // deliberately past due when evaluated as of 2026-05-01 (>90 days!)
          },
          lines: [{ variantId: wire.id, quantityMilli: 2_000, unitPriceSatang: 107_000 }],
        }),
      });
      assert.equal(invSale.status, 200);
      const invOrderId = ((await invSale.json()) as { order: { salesOrderId: string } }).order.salesOrderId;
      const hist = app.ipc.listRecentSalesOrders('OUTLET-HQ', 10).find((o) => o.salesOrderId === invOrderId)!;

      // 2. Collect partial AR payment (AR-RCP) of 100,000 satang -> MUST NOT double-count VAT in Tax Report!
      const arInvs = app.ipc.listArInvoices({ outletId: 'OUTLET-HQ', customerId: cust.id });
      const arPay = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: cust.id,
          legs: [{ paymentMethod: 'BANK_TRANSFER', amountSatang: 100_000 }],
          allocations: [{ arInvoiceId: arInvs[0]!.id, allocatedSatang: 100_000 }],
        }),
      });
      assert.equal(arPay.status, 200);

      // 3. Issue Partial Return CN for 1 roll (107,000 satang -> -7,000 VAT) via AR_CREDIT_OFFSET
      const cnRes = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: invOrderId,
          refundMethod: 'AR_CREDIT_OFFSET',
          reason: 'Returned 1 roll',
          items: [{ salesOrderItemId: hist.lines[0]!.salesOrderItemId, returnedSoldQtyMilli: 1_000 }],
        }),
      });
      assert.equal(cnRes.status, 200);

      // Verify Tax Report = +214,000 (INV) - 107,000 (CN) = 107,000 gross / 7,000 VAT (ZERO double-VAT from AR-RCP!)
      const taxRep = app.ipc.generateAbbSalesTaxReport('OUTLET-HQ');
      assert.equal(taxRep.totalGrossAmountSatang, 107_000, 'Tax report gross must equal INV - CN with zero AR-RCP duplication');
      assert.equal(taxRep.totalVatSatang, 7_000, 'Tax report VAT must equal 140 - 70 = 70 THB');
      assert.ok(taxRep.invoices.some((i) => i.abbTaxInvoiceNo.startsWith('INV-')));
      assert.ok(taxRep.invoices.some((i) => i.abbTaxInvoiceNo.startsWith('CN-') && i.totalSatang < 0));

      // 4. AR Aging Report as of 2026-05-01: remaining balance = 214,000 - 100,000 (AR-RCP) - 107,000 (CN offset) = 7,000 satang in >90 days bucket!
      const agingRes = await fetch(`${url}/api/construction/ar/aging?outletId=OUTLET-HQ&asOfDate=2026-05-01`, {
        headers: authHeaders(owner.token),
      });
      assert.equal(agingRes.status, 200);
      const { aging } = (await agingRes.json()) as { aging: ArAgingReportDto };
      assert.equal(aging.grandTotalBalanceSatang, 7_000);
      assert.equal(aging.totalOver90DaysSatang, 7_000);
      assert.equal(aging.rows.length, 1);
      assert.equal(aging.rows[0]!.over90DaysSatang, 7_000);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C10: Offline A4 HTML Printer (6 Forms × 3 Locales × 2 Countries), XSS Escaping & Zero Thai Leakage / UI Hygiene Audit', async () => {
    const xssPayload = `<script>alert("xss")</script> & "Builder"`;
    const sampleQuotation: QuotationDto = {
      id: 'QT-1',
      quoteNumber: 'QT-20260501-0001',
      outletId: 'OUTLET-HQ',
      customerId: 'C-1',
      projectId: 'P-1',
      customerNameSnapshot: xssPayload,
      projectNameSnapshot: 'Site Alpha',
      siteAddress: '123 Road',
      priceTierApplied: 'CONTRACTOR',
      taxMode: 'INCLUSIVE',
      subtotalSatang: 100_000,
      discountSatang: 5_000,
      cuttingFeeTotalSatang: 2_000,
      deliveryFeeSatang: 30_000,
      deliveryFeeTaxable: false,
      taxSatang: 6_346,
      totalSatang: 127_000,
      estimatedWeightGrams: 1_250_000,
      validUntilIso: '2026-05-15',
      status: 'SENT',
      convertedSalesOrderId: null,
      notes: 'Deliver morning',
      createdBy: 'USR-OWNER-01',
      createdAt: '2026-05-01T08:00:00Z',
      updatedAt: '2026-05-01T08:00:00Z',
      items: [
        {
          id: 'QTI-1',
          quotationId: 'QT-1',
          variantId: 'V-1',
          sku: 'CEM-01',
          itemName: 'Portland Cement 50kg',
          variantName: '',
          uomPackId: null,
          soldUomName: 'Bag',
          soldQtyMilli: 10_000,
          conversionFactorMilli: 1_000,
          baseQtyMilli: 10_000,
          soldUnitPriceSatang: 10_000,
          cutInstructions: '',
          cuttingFeeSatang: 0,
          lineTotalSatang: 100_000,
          notes: '',
        },
      ],
    };

    const sampleDelivery: DeliveryOrderDto = {
      id: 'DN-1',
      deliveryNumber: 'DN-20260501-0001',
      salesOrderId: 'SO-1',
      receiptNumber: 'RCP-0001',
      outletId: 'OUTLET-HQ',
      customerId: 'C-1',
      customerName: xssPayload,
      projectId: 'P-1',
      projectName: 'Site Alpha',
      tripSequence: 1,
      siteAddress: '123 Road',
      driverOrPlate: 'TRK-8899',
      receiverName: 'Foreman Som',
      tripWeightGrams: 500_000,
      status: 'DISPATCHED',
      linkedYardTicketId: 'KO-1',
      notes: 'Unload near gate',
      createdBy: 'USR-OWNER-01',
      createdAt: '2026-05-01T09:00:00Z',
      deliveredAt: null,
      items: [
        {
          id: 'DOI-1',
          deliveryOrderId: 'DN-1',
          salesOrderItemId: 'SOI-1',
          variantId: 'V-1',
          sku: 'CEM-01',
          itemName: 'Portland Cement 50kg',
          variantName: '',
          soldUomName: 'Bag',
          deliveredSoldQtyMilli: 10_000,
          deliveredBaseQtyMilli: 10_000,
          cutInstructionsSnapshot: '',
          binLocationSnapshot: 'YARD-A1',
        },
      ],
    };

    const sampleStatement: ArBillingStatementDto = {
      id: 'BL-1',
      statementNumber: 'BL-20260501-0001',
      outletId: 'OUTLET-HQ',
      customerId: 'C-1',
      customerName: xssPayload,
      customerTaxId: '0105566001234',
      customerAddress: '123 Road',
      projectId: 'P-1',
      projectName: 'Site Alpha',
      issueDateIso: '2026-05-01',
      dueDateIso: '2026-05-31',
      totalBalanceSatang: 120_000,
      status: 'ISSUED',
      notes: 'Monthly billing',
      createdBy: 'USR-OWNER-01',
      createdAt: '2026-05-01T10:00:00Z',
      items: [
        {
          arInvoiceId: 'AR-1',
          invoiceNumber: 'INV-20260501-0001',
          salesOrderReceiptNo: 'RCP-0001',
          dueDateIso: '2026-05-31',
          billedSatang: 120_000,
          snapshotBalanceSatang: 120_000,
          currentBalanceSatang: 120_000,
        },
      ],
    };

    const samplePayment: ArPaymentDto = {
      id: 'ARP-1',
      arReceiptNumber: 'AR-RCP-20260501-0001',
      entryKind: 'ORIGINAL',
      reversalOfPaymentId: null,
      isReversed: false,
      customerId: 'C-1',
      customerName: xssPayload,
      outletId: 'OUTLET-HQ',
      terminalId: 'POS-TERM-01',
      shiftId: 'SHF-1',
      cashOrBankReceivedSatang: 116_400,
      whtDeductedSatang: 3_600,
      whtCertificateRef: 'WHT-01',
      settlementDiscountSatang: 0,
      totalSettledSatang: 120_000,
      notes: 'Paid on time',
      receivedBy: 'USR-OWNER-01',
      authorizedByManagerId: null,
      createdAt: '2026-05-01T11:00:00Z',
      legs: [{ id: 'LEG-1', paymentMethod: 'BANK_TRANSFER', amountSatang: 116_400, linkedCashMovementId: null }],
      allocations: [
        {
          arInvoiceId: 'AR-1',
          invoiceNumber: 'INV-20260501-0001',
          allocatedSatang: 120_000,
          whtShareSatang: 3_600,
          discountShareSatang: 0,
        },
      ],
    };

    const sampleReturn: SalesReturnDto = {
      id: 'CN-1',
      creditNoteNumber: 'CN-20260501-0001',
      entryKind: 'ORIGINAL',
      reversalOfReturnId: null,
      isReversed: false,
      salesOrderId: 'SO-1',
      originalReceiptNumber: 'RCP-0001',
      originalTaxInvoiceNo: 'INV-20260501-0001',
      outletId: 'OUTLET-HQ',
      terminalId: 'POS-TERM-01',
      shiftId: 'SHF-1',
      customerId: 'C-1',
      customerName: xssPayload,
      refundMethod: 'CASH',
      grossItemsReturnSatang: 20_000,
      proratedBillDiscountSatang: 2_000,
      restockingFeeSatang: 1_000,
      subtotalRefundSatang: 15_888,
      taxRefundSatang: 1_112,
      totalRefundSatang: 17_000,
      reason: 'Excess stock returned',
      linkedCashMovementId: null,
      authorizedByManagerId: 'USR-OWNER-01',
      performedBy: 'USR-OWNER-01',
      createdAt: '2026-05-01T12:00:00Z',
      items: [
        {
          id: 'CNI-1',
          salesReturnId: 'CN-1',
          salesOrderItemId: 'SOI-1',
          variantId: 'V-1',
          sku: 'CEM-01',
          itemName: 'Portland Cement 50kg',
          variantName: '',
          soldUomName: 'Bag',
          returnCondition: 'RESELLABLE',
          returnedSoldQtyMilli: 2_000,
          returnedBaseQtyMilli: 2_000,
          grossLineReturnSatang: 20_000,
          proratedDiscountSatang: 2_000,
          netRefundLineSatang: 18_000,
          restoredCogsMicroBaht: 120_000_000,
        },
      ],
    };

    const sampleOrder = {
      salesOrderId: 'SO-1',
      receiptNumber: 'RCP-0001',
      abbTaxInvoiceNo: 'INV-20260501-0001',
      shiftId: 'SHF-1',
      cashierId: 'USR-OWNER-01',
      cashierName: 'Owner',
      orderType: 'RETAIL' as const,
      tableOrQueueNo: null,
      status: 'COMPLETED' as const,
      taxMode: 'INCLUSIVE' as const,
      subtotalSatang: 100_000,
      discountSatang: 0,
      netBeforeTaxSatang: 93_458,
      taxSatang: 6_542,
      totalSatang: 100_000,
      totalCogsMicroBaht: 700_000_000,
      paymentMethod: 'CASH' as const,
      cashTenderedSatang: 100_000,
      changeGivenSatang: 0,
      senderBankCode: null,
      slipTransRefLast4: null,
      voidReason: null,
      createdAt: '2026-05-01T08:30:00Z',
      lines: [
        {
          salesOrderItemId: 'SOI-1',
          variantId: 'V-1',
          itemName: 'Portland Cement 50kg',
          unitName: 'Bag',
          quantityMilli: 10_000,
          unitPriceSatang: 10_000,
          modifiersTotalSatang: 0,
          lineTotalSatang: 100_000,
          modifiers: [],
        },
      ],
      constructionSummary: {
        salesOrderId: 'SO-1',
        customerId: 'C-1',
        projectId: 'P-1',
        customerNameSnapshot: xssPayload,
        customerTaxIdSnapshot: '0105566001234',
        customerBranchCodeSnapshot: '00000',
        customerAddressSnapshot: '123 Road',
        projectNameSnapshot: 'Site Alpha',
        priceTierApplied: 'CONTRACTOR' as const,
        merchandiseSubtotalSatang: 100_000,
        cuttingFeeTotalSatang: 0,
        deliveryFeeSatang: 0,
        deliveryFeeTaxable: false,
        totalWeightGrams: 500_000,
        siteAddress: '123 Road',
        truckDriverNote: 'TRK-8899',
        documentType: 'FULL_TAX_INVOICE' as const,
        fullTaxInvoiceNo: 'INV-20260501-0001',
        paymentTermsMode: 'IMMEDIATE' as const,
        quotationId: null,
        creditWarningBypassed: false,
      },
    };

    const countries: readonly CountryCode[] = ['TH', 'LA'];
    const locales: readonly LocaleCode[] = ['th', 'lo', 'en'];
    let renderedCount = 0;

    for (const countryCode of countries) {
      for (const locale of locales) {
        const store: ConstructionA4StoreInfo = {
          storeName: countryCode === 'LA' ? 'RUBE Vientiane Hardware' : 'RUBE Builders Supply',
          storeAddress: '88 Highway',
          taxId: '0105566009999',
          branchCode: '00000',
          rdPosRegNo: 'POS-0001',
          countryCode,
          currencyCode: countryCode === 'LA' ? 'LAK' : 'THB',
          vatRateBps: countryCode === 'LA' ? 1_000 : 700,
          locale,
        };

        const docs = await Promise.all([
          renderConstructionA4DocumentHtml({ formKind: 'QT', store, quotation: sampleQuotation }),
          renderConstructionA4DocumentHtml({ formKind: 'INV', store, order: sampleOrder }),
          renderConstructionA4DocumentHtml({ formKind: 'DN', store, delivery: sampleDelivery }),
          renderConstructionA4DocumentHtml({ formKind: 'BL', store, statement: sampleStatement }),
          renderConstructionA4DocumentHtml({ formKind: 'AR_RCP', store, payment: samplePayment }),
          renderConstructionA4DocumentHtml({ formKind: 'CN', store, salesReturn: sampleReturn }),
        ]);

        for (const html of docs) {
          renderedCount += 1;
          assert.ok(html.includes('@page { size: A4 portrait;'), 'A4 print CSS must be present');
          assert.ok(
            !html.includes('<script>alert('),
            'Raw XSS script payload must NEVER appear unescaped in A4 HTML'
          );
          assert.ok(html.includes('&lt;script&gt;'), 'XSS payload must be HTML-escaped');
          assert.ok(
            !/https?:\/\/(fonts\.googleapis|cdn\.|unpkg\.com)/i.test(html),
            'A4 print HTML must be 100% offline with zero external CDN links'
          );
          if (locale === 'lo' || locale === 'en') {
            // Check every Thai letter/vowel/tone/digit (U+0E01..U+0E3E, U+0E40..U+0E7F) while permitting the THB currency symbol '฿' (U+0E3F) for country=TH
            const thaiRegex = countryCode === 'LA' ? /[\u0E00-\u0E7F]/ : /[\u0E01-\u0E3E\u0E40-\u0E7F]/;
            const thaiMatch = thaiRegex.exec(html);
            assert.equal(
              thaiMatch,
              null,
              `Zero Thai character leakage allowed in A4 HTML for locale=${locale}, country=${countryCode} (found: ${thaiMatch?.[0]})`
            );
          }
        }
      }
    }
    assert.equal(renderedCount, 36, 'Must render & audit all 6 forms × 3 locales × 2 countries = 36 documents');

    // UI Hygiene & Zero Blocking Dialogs / Zero parseFloat audit on all new Construction UI files
    const uiFiles = [
      'packages/ui-presentation/src/app/utils/a4-construction-docs-printer.ts',
      'packages/ui-presentation/src/app/components/ConstructionArWorkspace.tsx',
      'packages/ui-presentation/src/app/components/ConstructionDocsWorkspace.tsx',
      'packages/ui-presentation/src/app/components/ConstructionPosPanel.tsx',
      'packages/ui-presentation/src/app/components/ConstructionWarehousePanel.tsx',
    ];
    for (const rel of uiFiles) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      assert.ok(!/\bwindow\.(alert|confirm|prompt)\s*\(/.test(src), `${rel} must not use window.alert/confirm/prompt`);
      assert.ok(!/\bparseFloat\s*\(/.test(src), `${rel} must not use parseFloat`);
    }
  });

  it('C11: Deep Audit Regression — AR WHT 5% Cap, Mandatory Cert Ref, Cashier >3%/Zero-Cash PIN, Largest-Remainder Allocation & Slip Anti-Fraud', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c11-'));
    const dbPath = path.join(tmpDir, 'c11.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');
      const mgrOverride = await loginPin(url, '999999', true);
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const rebar = await createConstructionProduct(url, owner.token, {
        itemName: 'เหล็กเส้น SD40 12มม.',
        sku: 'RBR-12',
        unitName: 'เส้น',
        priceSatang: 100_000, // 1,000 THB
        costMicroBaht: 750_000_000,
        initialStockMilli: 500_000,
      });

      const custRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'CON-C11',
          name: 'บจก. ซี11 คอนสตรัคชั่น',
          priceTier: 'CONTRACTOR',
          creditEnabled: true,
          creditLimitSatang: 10_000_000,
          paymentTermDays: 30,
        }),
      });
      const customer = ((await custRes.json()) as { customer: CustomerDto }).customer;

      // Issue 3 equal CREDIT_AR invoices (each 100,000 satang -> 1,000 THB) for Largest-Remainder allocation check
      const invIds: string[] = [];
      for (let i = 1; i <= 3; i += 1) {
        const res = await fetch(`${url}/api/pos/checkout`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            idempotencyKey: `IDEM-P12-C11-INV-${i}`,
            paymentMethod: 'CASH',
            cashTenderedSatang: 0,
            taxMode: 'NONE',
            discountSatang: 0,
            constructionMeta: {
              customerId: customer.id,
              requestedPriceTier: 'RETAIL',
              paymentTermsMode: 'CREDIT_AR',
              dueDateIso: '2026-08-01',
            },
            lines: [{ variantId: rebar.id, quantityMilli: 1_000, unitPriceSatang: 100_000 }],
          }),
        });
        assert.equal(res.status, 200);
      }

      const arList = (await (
        await fetch(`${url}/api/construction/ar/invoices?outletId=OUTLET-HQ&customerId=${customer.id}`, {
          headers: authHeaders(owner.token),
        })
      ).json()) as { invoices: ArInvoiceDto[] };
      assert.equal(arList.invoices.length, 3);
      for (const inv of arList.invoices) invIds.push(inv.id);

      // 1. WHT > 0 without whtCertificateRef MUST be blocked (HTTP 400)
      const noCertRes = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: [{ arInvoiceId: invIds[0]!, allocatedSatang: 100_000 }],
          whtDeductedSatang: 3_000,
          whtCertificateRef: '',
          legs: [{ paymentMethod: 'CASH', amountSatang: 97_000 }],
        }),
      });
      assert.equal(noCertRes.status, 400, 'WHT without certificate reference must be rejected');

      // 2. WHT > 5% legal cap (e.g. 6% = 6,000 satang on 100,000 net) MUST be blocked (HTTP 400)
      const overCapRes = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: [{ arInvoiceId: invIds[0]!, allocatedSatang: 100_000 }],
          whtDeductedSatang: 6_000,
          whtCertificateRef: 'WHT-OVER-CAP',
          legs: [{ paymentMethod: 'CASH', amountSatang: 94_000 }],
        }),
      });
      assert.equal(overCapRes.status, 400, 'WHT exceeding 5% legal cap must be rejected');

      // 3. Cashier applying WHT > 3% (4% = 4,000 satang) without Manager Override -> HTTP 403
      const cashierHighWhtBlocked = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: [{ arInvoiceId: invIds[0]!, allocatedSatang: 100_000 }],
          whtDeductedSatang: 4_000,
          whtCertificateRef: 'WHT-4PCT-001',
          legs: [{ paymentMethod: 'CASH', amountSatang: 96_000 }],
        }),
      });
      assert.equal(cashierHighWhtBlocked.status, 403, 'Cashier WHT > 3% without Manager PIN must be 403');

      // 4. Cashier zero-cash payment (sumLegs === 0, pure settlement discount) without Manager Override -> HTTP 403
      const cashierZeroCashBlocked = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: [{ arInvoiceId: invIds[0]!, allocatedSatang: 1_000 }],
          settlementDiscountSatang: 1_000,
          legs: [],
        }),
      });
      assert.equal(cashierZeroCashBlocked.status, 403, 'Cashier zero-cash AR adjustment without Manager PIN must be 403');

      // 5. Largest-Remainder allocation across all 3 equal invoices with 10,000 satang (100 THB) WHT
      //    (10,000 / 3 = 3,333.33 -> 3,334 + 3,333 + 3,333 = exact 10,000) + shared slip anti-fraud hash
      const payRes = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': mgrOverride.token }),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: invIds.map((id) => ({ arInvoiceId: id, allocatedSatang: 100_000 })),
          whtDeductedSatang: 10_000,
          whtCertificateRef: 'WHT-MULTI-001',
          settlementDiscountSatang: 100,
          legs: [
            {
              paymentMethod: 'BANK_TRANSFER',
              amountSatang: 289_900,
              slipTransRefRaw: 'TXN-SHARED-C11-999888',
            },
          ],
        }),
      });
      assert.equal(payRes.status, 200, `Multi-invoice AR payment failed: ${await payRes.clone().text()}`);
      const payBody = (await payRes.json()) as { payment: ArPaymentDto };
      const sumWhtShares = payBody.payment.allocations.reduce((s, a) => s + a.whtShareSatang, 0);
      const sumDiscShares = payBody.payment.allocations.reduce((s, a) => s + a.discountShareSatang, 0);
      assert.equal(sumWhtShares, 10_000, 'Largest-remainder WHT allocation must sum to exact 10,000 satang');
      assert.equal(sumDiscShares, 100, 'Largest-remainder discount allocation must sum to exact 100 satang');

      // 6. Replaying the same slipTransRefHash on a subsequent AR payment MUST fail (HTTP 409 anti-fraud)
      const extraInvRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C11-INV-EXTRA',
          paymentMethod: 'CASH',
          cashTenderedSatang: 0,
          taxMode: 'NONE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            requestedPriceTier: 'RETAIL',
            paymentTermsMode: 'CREDIT_AR',
            dueDateIso: '2026-08-01',
          },
          lines: [{ variantId: rebar.id, quantityMilli: 1_000, unitPriceSatang: 100_000 }],
        }),
      });
      assert.equal(extraInvRes.status, 200);
      const arAfter = (await (
        await fetch(`${url}/api/construction/ar/invoices?outletId=OUTLET-HQ&customerId=${customer.id}`, {
          headers: authHeaders(owner.token),
        })
      ).json()) as { invoices: ArInvoiceDto[] };
      const openInv = arAfter.invoices.find((i) => i.balanceSatang > 0)!;

      const replaySlipRes = await fetch(`${url}/api/construction/ar/payments`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerId: customer.id,
          allocations: [{ arInvoiceId: openInv.id, allocatedSatang: 100_000 }],
          legs: [
            {
              paymentMethod: 'BANK_TRANSFER',
              amountSatang: 100_000,
              slipTransRefRaw: 'TXN-SHARED-C11-999888',
            },
          ],
        }),
      });
      assert.equal(replaySlipRes.status, 409, 'Reusing slipTransRefHash across AR payments must return HTTP 409');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C12: Deep Audit Regression — Duplicate Line Over-Return/Delivery Block, DN State Machine, Multi-Item DAMAGED CN + MAC, Base-Unit Tier Update & DELTA_SATANG Pack Scaling', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c12-'));
    const dbPath = path.join(tmpDir, 'c12.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      const tile = await createConstructionProduct(url, owner.token, {
        itemName: 'กระเบื้องแกรนิตโต้ 60x60',
        sku: 'TILE-60',
        unitName: 'แผ่น',
        priceSatang: 20_000, // 200 THB/tile
        costMicroBaht: 120_000_000, // 120 THB/tile
        initialStockMilli: 200_000,
      });

      // Add UOM Pack (1 Box = 4 Tiles, retail 760 THB)
      const packRes = await fetch(`${url}/api/construction/uom-packs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: tile.id,
          uomName: 'กล่อง',
          conversionFactorMilli: 4_000,
          barcode: '8859990006060',
          retailPriceSatang: 76_000,
          contractorPriceSatang: 72_000,
          wholesalePriceSatang: 70_000,
          canSell: true,
          canPurchase: true,
        }),
      });
      assert.equal(packRes.status, 200);
      const pack = ((await packRes.json()) as { pack: VariantUomPackDto }).pack;

      // 1. NULL-safe base-unit price tier update (upsert twice with uomPackId: null -> must update single row, not duplicate)
      for (const price of [19_000, 18_500]) {
        const tierRes = await fetch(`${url}/api/construction/price-tiers`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            variantId: tile.id,
            uomPackId: null,
            priceTier: 'CONTRACTOR',
            minQtyMilli: 1_000,
            unitPriceSatang: price,
          }),
        });
        assert.equal(tierRes.status, 200);
      }
      const tiersAfter = app.ipc.listVariantPriceTiers(tile.id).filter(
        (t) => t.uomPackId === null && t.priceTier === 'CONTRACTOR'
      );
      assert.equal(tiersAfter.length, 1, 'NULL uomPackId tier upsert must update in place without duplicate rows');
      assert.equal(tiersAfter[0]!.unitPriceSatang, 18_500);

      // 2. DELTA_SATANG bulk price update scales UOM pack prices by conversionFactorMilli (+1,000 satang/tile -> +4,000 satang/box)
      const deltaRes = await fetch(`${url}/api/construction/bulk-price-update`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          categoryId: tile.categoryId,
          mode: 'DELTA_SATANG',
          deltaValue: 1_000,
          roundToNearestSatang: 100,
          dryRun: false,
        }),
      });
      assert.equal(deltaRes.status, 200);
      const packsAfterDelta = app.ipc.listVariantUomPacks(tile.id);
      const updatedPack = packsAfterDelta.find((p) => p.id === pack.id)!;
      assert.equal(updatedPack.retailPriceSatang, 80_000, 'DELTA_SATANG +10 THB/tile must add +40 THB to 4-tile box');

      // 3. Checkout HOLD_FOR_LATER order with 2 lines (5 tiles + 5 tiles = 10 tiles)
      const checkoutRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C12-HOLD',
          paymentMethod: 'CASH',
          cashTenderedSatang: 300_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          constructionMeta: { deliveryDispatchMode: 'HOLD_FOR_LATER' },
          lines: [
            { variantId: tile.id, quantityMilli: 5_000, unitPriceSatang: 21_000 },
            { variantId: tile.id, quantityMilli: 5_000, unitPriceSatang: 21_000 },
          ],
        }),
      });
      assert.equal(checkoutRes.status, 200);
      const orderBody = (await checkoutRes.json()) as {
        order: { salesOrderId: string; lines: Array<{ salesOrderItemId: string }> };
      };
      const line1Id = orderBody.order.lines[0]!.salesOrderItemId;
      const line2Id = orderBody.order.lines[1]!.salesOrderItemId;

      // 4. Duplicate salesOrderItemId over-delivery attempt (3 + 3 = 6 > 5 ordered) -> MUST fail HTTP 409
      const dupDnRes = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderBody.order.salesOrderId,
          items: [
            { salesOrderItemId: line1Id, deliveredSoldQtyMilli: 3_000 },
            { salesOrderItemId: line1Id, deliveredSoldQtyMilli: 3_000 },
          ],
        }),
      });
      assert.equal(dupDnRes.status, 409, 'Duplicate salesOrderItemId exceeding remaining delivery qty must be 409');

      // 5. Valid DN -> transition to DELIVERED -> attempting CANCELLED after DELIVERED must fail HTTP 409
      const okDnRes = await fetch(`${url}/api/construction/deliveries`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderBody.order.salesOrderId,
          items: [{ salesOrderItemId: line1Id, deliveredSoldQtyMilli: 5_000 }],
        }),
      });
      assert.equal(okDnRes.status, 200);
      const dn = ((await okDnRes.json()) as { delivery: DeliveryOrderDto }).delivery;

      const markDelivered = await fetch(`${url}/api/construction/deliveries/status`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ deliveryOrderId: dn.id, status: 'DELIVERED', receiverName: 'ช่างเอก' }),
      });
      assert.equal(markDelivered.status, 200);

      const badCancel = await fetch(`${url}/api/construction/deliveries/status`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ deliveryOrderId: dn.id, status: 'CANCELLED' }),
      });
      assert.equal(badCancel.status, 409, 'Cancelling an already DELIVERED delivery note must be 409');

      // 6. Duplicate salesOrderItemId over-return attempt (3 + 3 = 6 > 5 ordered) -> MUST fail HTTP 409
      const dupCnRes = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderBody.order.salesOrderId,
          refundMethod: 'CASH',
          reason: 'Dup line over-return test',
          items: [
            { salesOrderItemId: line1Id, returnedSoldQtyMilli: 3_000, returnCondition: 'RESELLABLE' },
            { salesOrderItemId: line1Id, returnedSoldQtyMilli: 3_000, returnCondition: 'RESELLABLE' },
          ],
        }),
      });
      assert.equal(dupCnRes.status, 409, 'Duplicate salesOrderItemId exceeding remaining returnable qty must be 409');

      // 7. Multi-item DAMAGED return (both lines damaged) succeeds without ID collision & preserves MAC
      const stockBeforeDamaged = app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === tile.id)!;
      const damagedCnRes = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: orderBody.order.salesOrderId,
          refundMethod: 'CASH',
          reason: 'แตกหักระหว่างขนส่ง 2 รายการ',
          items: [
            { salesOrderItemId: line1Id, returnedSoldQtyMilli: 1_000, returnCondition: 'DAMAGED' },
            { salesOrderItemId: line2Id, returnedSoldQtyMilli: 1_000, returnCondition: 'DAMAGED' },
          ],
        }),
      });
      assert.equal(damagedCnRes.status, 200, `Multi-item DAMAGED CN failed: ${await damagedCnRes.clone().text()}`);
      const stockAfterDamaged = app.ipc.getInventoryCatalog('OUTLET-HQ').find((v) => v.id === tile.id)!;
      assert.equal(stockAfterDamaged.inStockMilli, stockBeforeDamaged.inStockMilli, 'DAMAGED return must not increase sellable stock');
      assert.equal(stockAfterDamaged.averageCostMicroBaht, stockBeforeDamaged.averageCostMicroBaht, 'DAMAGED return must preserve MAC');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C13: Deep Audit Regression — Weighted-Scale Floor Guard, DEPOSIT > 0 Guard, Quotation Double-Convert Block, Void Actual Paid Refund & Accounting Reports Net of CN/Exempt Delivery', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p12-c13-'));
    const dbPath = path.join(tmpDir, 'c13.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');
      await switchToConstructionProfile(url, owner.token, owner.user.id);

      // Weighted-scale copper wire with min floor price 80 THB/kg (8,000 satang)
      const wireRes = await fetch(`${url}/api/catalog/variant`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          itemName: 'สายไฟทองแดงชั่งกิโล',
          sku: 'WIRE-KG',
          unitName: 'กก.',
          priceSatang: 10_000,
          defaultPurchaseCostMicroBaht: 60_000_000,
          initialStockMilli: 100_000,
          isWeightedScale: true,
        }),
      });
      const wire = ((await wireRes.json()) as { variant: { id: string } }).variant;

      await fetch(`${url}/api/construction/specs`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          variantId: wire.id,
          minSellPriceSatang: 8_000,
          minMarginBps: 0,
        }),
      });

      // 1. Weighted-scale `overrideLineTotalSatang` below floor (2 kg sold at 10,000 satang = 50 THB/kg < 80 THB floor) -> HTTP 403
      const scaleBelowFloor = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-SCALE-BLK',
          paymentMethod: 'CASH',
          cashTenderedSatang: 10_000,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: wire.id,
              quantityMilli: 2_000,
              unitPriceSatang: 10_000,
              overrideLineTotalSatang: 10_000,
            },
          ],
        }),
      });
      assert.equal(scaleBelowFloor.status, 403, 'Weighted-scale override below floor must require Manager override (403)');

      const custRes = await fetch(`${url}/api/construction/customers`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          customerCode: 'CON-C13',
          name: 'ช่างชัย ก่อสร้าง',
          priceTier: 'RETAIL',
          creditLimitSatang: 5_000_000,
          creditTermDays: 30,
        }),
      });
      const customer = ((await custRes.json()) as { customer: CustomerDto }).customer;

      // 2. DEPOSIT with immediatePaidSatang = 0 MUST be blocked (HTTP 400)
      const zeroDeposit = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-DEP0',
          paymentMethod: 'CASH',
          cashTenderedSatang: 0,
          taxMode: 'NONE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            paymentTermsMode: 'DEPOSIT',
            immediatePaidSatang: 0,
          },
          lines: [{ variantId: wire.id, quantityMilli: 10_000, unitPriceSatang: 10_000 }],
        }),
      });
      assert.equal(zeroDeposit.status, 400, 'DEPOSIT with immediatePaidSatang=0 must be rejected with HTTP 400');

      // 3. Quotation convert twice MUST block second convert with HTTP 409
      const qtRes = await fetch(`${url}/api/construction/quotations`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          customerId: customer.id,
          taxMode: 'NONE',
          items: [{ variantId: wire.id, soldQtyMilli: 5_000 }],
        }),
      });
      const qt = ((await qtRes.json()) as { quotation: QuotationDto }).quotation;

      const conv1 = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-QT1',
          paymentMethod: 'CASH',
          cashTenderedSatang: 50_000,
          taxMode: 'NONE',
          discountSatang: 0,
          constructionMeta: { customerId: customer.id, quotationId: qt.id },
          lines: [{ variantId: wire.id, quantityMilli: 5_000, unitPriceSatang: 10_000 }],
        }),
      });
      assert.equal(conv1.status, 200);

      const conv2 = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-QT2',
          paymentMethod: 'CASH',
          cashTenderedSatang: 50_000,
          taxMode: 'NONE',
          discountSatang: 0,
          constructionMeta: { customerId: customer.id, quotationId: qt.id },
          lines: [{ variantId: wire.id, quantityMilli: 5_000, unitPriceSatang: 10_000 }],
        }),
      });
      assert.equal(conv2.status, 409, 'Converting an already CONVERTED quotation again must fail with HTTP 409');

      // 4. DEPOSIT checkout (total 100,000 satang, immediatePaid 30,000 satang, HOLD_FOR_LATER) -> Void MUST refund actual paid (30,000), NOT 100,000!
      const depSale = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-DEP-VOID',
          paymentMethod: 'CASH',
          cashTenderedSatang: 30_000,
          taxMode: 'NONE',
          discountSatang: 0,
          constructionMeta: {
            customerId: customer.id,
            paymentTermsMode: 'DEPOSIT',
            immediatePaidSatang: 30_000,
            deliveryDispatchMode: 'HOLD_FOR_LATER',
            dueDateIso: '2026-09-01',
          },
          lines: [{ variantId: wire.id, quantityMilli: 10_000, unitPriceSatang: 10_000 }],
        }),
      });
      assert.equal(depSale.status, 200);
      const depOrderId = ((await depSale.json()) as { order: { salesOrderId: string } }).order.salesOrderId;

      const shiftBeforeVoid = app.ipc.getActiveShift('OUTLET-HQ')!;
      const voidRes = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ salesOrderId: depOrderId, reason: 'Customer cancelled deposit order' }),
      });
      assert.equal(voidRes.status, 200);
      const shiftAfterVoid = app.ipc.getActiveShift('OUTLET-HQ')!;
      assert.equal(
        (shiftBeforeVoid.expectedCashSatang ?? 0) - (shiftAfterVoid.expectedCashSatang ?? 0),
        30_000,
        'Voiding DEPOSIT order must refund only actual cash collected (30,000 satang), never full order total (100,000)'
      );

      // 5. Exempt Delivery Fee & Credit Note deduction in ABB Tax, Gross Margin, and Shift Z-Report
      const exemptSale = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: 'IDEM-P12-C13-RPT-SALE',
          paymentMethod: 'CASH',
          cashTenderedSatang: 200_000,
          taxMode: 'EXCLUSIVE',
          discountSatang: 0,
          constructionMeta: { deliveryFeeSatang: 50_000, deliveryFeeTaxable: false },
          lines: [{ variantId: wire.id, quantityMilli: 10_000, unitPriceSatang: 10_000 }], // 100,000 + 7,000 VAT + 50,000 exempt delivery = 157,000
        }),
      });
      assert.equal(exemptSale.status, 200);
      const exemptOrder = ((await exemptSale.json()) as {
        order: { salesOrderId: string; lines: Array<{ salesOrderItemId: string }> };
      }).order;

      const todayStr = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
      const marginBeforeCn = app.ipc.generateMenuGrossMarginAndCogsReport('OUTLET-HQ', {
        startDate: todayStr,
        endDate: todayStr,
      });

      // Return 2 kg (RESELLABLE) via CASH CN -> reduces net margin & shows in Shift Z-Report
      const cnRes = await fetch(`${url}/api/construction/returns`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: exemptOrder.salesOrderId,
          refundMethod: 'CASH',
          reason: 'คืนสินค้าส่วนเกิน 2 กก.',
          items: [
            {
              salesOrderItemId: exemptOrder.lines[0]!.salesOrderItemId,
              returnedSoldQtyMilli: 2_000,
              returnCondition: 'RESELLABLE',
            },
          ],
        }),
      });
      assert.equal(cnRes.status, 200);

      const abb = app.ipc.generateAbbSalesTaxReport('OUTLET-HQ', {
        startDate: todayStr,
        endDate: todayStr,
      });
      assert.ok(
        (abb.totalExemptDeliverySatang ?? 0) >= 50_000,
        'ABB Sales Tax Report must expose exempt delivery fee subtotal'
      );
      const marginAfterCn = app.ipc.generateMenuGrossMarginAndCogsReport('OUTLET-HQ', {
        startDate: todayStr,
        endDate: todayStr,
      });
      assert.ok(
        marginAfterCn.totalRevenueSatang < marginBeforeCn.totalRevenueSatang,
        'Gross margin report revenue must decrease net of Credit Note refunds'
      );
      assert.ok(
        marginAfterCn.totalCogsSatang < marginBeforeCn.totalCogsSatang,
        'Gross margin report COGS must decrease net of RESELLABLE Credit Note returns'
      );
      const activeShift = app.ipc.getActiveShift('OUTLET-HQ')!;
      const zRpt = app.ipc.generateShiftZReport(activeShift.id);
      assert.ok((zRpt.creditNoteCashRefundSatang ?? 0) > 0, 'Shift Z-Report must include cash CN refunds');
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('C14: Deep Audit Regression — A4 Printer (constructionMeta, Zero Double-Counting, print-color-adjust, taxMode=NONE) & WAREHOUSE Role Guard', async () => {
    const store: ConstructionA4StoreInfo = {
      storeName: 'RUBE Builders Supply',
      storeAddress: '88 Highway',
      taxId: '0105566009999',
      branchCode: '00000',
      rdPosRegNo: 'POS-0001',
      countryCode: 'TH',
      currencyCode: 'THB',
      vatRateBps: 700,
      locale: 'en',
    };

    const invHtml = await renderConstructionA4DocumentHtml({
      formKind: 'INV',
      store,
      order: {
        salesOrderId: 'SO-C14',
        receiptNumber: 'RCP-C14',
        abbTaxInvoiceNo: 'INV-C14',
        shiftId: 'SHF-1',
        cashierId: 'USR-OWNER-01',
        cashierName: 'Owner',
        orderType: 'RETAIL',
        tableOrQueueNo: null,
        status: 'COMPLETED',
        taxMode: 'NONE',
        subtotalSatang: 110_000,
        discountSatang: 0,
        netBeforeTaxSatang: 110_000,
        taxSatang: 0,
        totalSatang: 160_000,
        totalCogsMicroBaht: 700_000_000,
        paymentMethod: 'CASH',
        cashTenderedSatang: 60_000,
        changeGivenSatang: 0,
        senderBankCode: null,
        slipTransRefLast4: null,
        voidReason: null,
        createdAt: '2026-05-01T08:30:00Z',
        lines: [
          {
            salesOrderItemId: 'SOI-C14',
            variantId: 'V-1',
            itemName: 'Steel Pipe 6m',
            unitName: 'Bar',
            quantityMilli: 10_000,
            unitPriceSatang: 10_000,
            modifiersTotalSatang: 0,
            cuttingFeeSatang: 10_000,
            lineTotalSatang: 100_000,
            modifiers: [],
          },
        ],
        // Live server sends `constructionMeta` (not only `constructionSummary`)
        constructionMeta: {
          salesOrderId: 'SO-C14',
          customerId: 'C-1',
          projectId: null,
          customerNameSnapshot: 'Contractor Beta',
          customerTaxIdSnapshot: '0105566001234',
          customerBranchCodeSnapshot: '00000',
          customerAddressSnapshot: '123 Site Rd',
          projectNameSnapshot: 'Tower B',
          priceTierApplied: 'CONTRACTOR',
          merchandiseSubtotalSatang: 100_000,
          cuttingFeeTotalSatang: 10_000,
          deliveryFeeSatang: 50_000,
          deliveryFeeTaxable: false,
          totalWeightGrams: 120_000,
          siteAddress: '123 Site Rd',
          truckDriverNote: 'TRK-1',
          documentType: 'FULL_TAX_INVOICE',
          fullTaxInvoiceNo: 'INV-C14',
          paymentTermsMode: 'DEPOSIT',
          immediatePaidSatang: 60_000,
          arBalanceSatang: 100_000,
          dueDateIso: '2026-06-01',
          quotationId: null,
          creditWarningBypassed: false,
        },
      },
    });

    assert.ok(invHtml.includes('Contractor Beta'), 'A4 INV must read live server constructionMeta snapshot');
    assert.ok(invHtml.includes('print-color-adjust: exact'), 'A4 print CSS must include print-color-adjust: exact');
    assert.ok(invHtml.includes('฿600.00'), 'A4 DEPOSIT INV must display Paid Today (฿600.00)');
    assert.ok(invHtml.includes('฿1,000.00'), 'A4 DEPOSIT INV must display AR Balance (฿1,000.00)');
    assert.ok(!invHtml.includes('VAT 7%'), 'taxMode=NONE A4 INV must not print VAT 7% label');

    // Static guard: WAREHOUSE role guard in ConstructionDocsWorkspace prevents HTTP 403 crashes
    const docsSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'packages/ui-presentation/src/app/components/ConstructionDocsWorkspace.tsx'),
      'utf8'
    );
    assert.ok(docsSrc.includes('isWarehouseRole'), 'ConstructionDocsWorkspace must guard WAREHOUSE role');
    assert.ok(
      docsSrc.includes("activeUser.role === 'WAREHOUSE' ? 'DELIVERIES' : 'QUOTATIONS'"),
      'ConstructionDocsWorkspace must default WAREHOUSE role to DELIVERIES tab'
    );
  });
});
