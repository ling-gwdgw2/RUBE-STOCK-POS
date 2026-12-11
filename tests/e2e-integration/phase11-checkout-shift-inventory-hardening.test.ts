/**
 * RUBE-STOCK-POS v3.1 Phase 11: Deep Audit Hardening Verification Suite (T1–T6)
 *
 * Covers all 26 verified findings (BUG-01..19, NEW-01..07) + Dynamic `terminalId` across routes:
 * - T1: Zero-Total Complimentary Bills, Server-Side Pricing/Modifiers & Cashier Discount RBAC (<=10% normal, 0% kitchen held bill)
 * - T2: Fixed-Point Safe Integer Fortress (zero NaN/NULL/REAL across Checkout, Shift, Cash Drawer & Warehouse APIs)
 * - T3: Override+Mod Parity, Server Slip Enforcement, Multi-QR Split, Replay Integrity, ESC/POS Split Raster & LAK/TH Receipt Formats
 * - T4: True Blind Drop (5 Endpoints + Orders), Phantom Shift Guard, Dynamic `terminalId`, Cross-Outlet Isolation & Cross-Shift Void
 * - T5: BOM Clamp + Empty Sub-Recipe Parity, Quarantine (All 10 Bridge Methods), Cost Fallback, Orphan Ledger, `closeAsync` & HMAC Tamper Alert
 * - T6: Override Token HTTP 403 (No Session Wipe), Printer SSRF Guard, Token Nonce Revocation & Local Timezone Date Filtering
 */

import assert from 'node:assert/strict';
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
import {
  buildSampleStaticLaoQrTemplate,
  computeCrc16CcittHex,
} from '../../packages/hal-drivers/src/payment/mod.ts';
import {
  calculateOrderLineDeductions,
  type BomEdgeDto,
  type ItemVariantDto,
  type ModifierDto,
} from '../../packages/shared-contracts/src/ipc-commands.ts';
import { RubePosInteractiveAppServer } from '../../packages/ui-presentation/src/server/pos-desktop-server.ts';

function makeBotMiniQr(bankCode: string, transRef: string): string {
  const outerLen = String(21 + transRef.length).padStart(2, '0');
  const refLen = String(transRef.length).padStart(2, '0');
  const body = `00${outerLen}00060000010103${bankCode}02${refLen}${transRef}9104`;
  return `${body}${computeCrc16CcittHex(body)}`;
}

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

describe('Phase 11: Checkout Split-Tender, Shift Close & Inventory Deduction Hardening (T1–T6)', () => {
  it('T1: Zero-Total Complimentary Checkout, Server Pricing/Modifier Guards & Cashier Discount RBAC (BUG-01, BUG-02, NEW-03)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t1-'));
    const dbPath = path.join(tmpDir, 't1.db');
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

      // 1. BUG-01: 100% discount complimentary bill (totalSatang === 0) succeeds HTTP 200,
      //    inserts 0 payment_transactions rows, issues ABB-, counts in Z-Report, replays cleanly & voids cleanly!
      const stockBefore = app.ipc
        .getInventoryCatalog('OUTLET-HQ')
        .find((v) => v.id === 'VAR-RET-001')!.inStockMilli;
      const compIdemKey = 'IDEM-P11-COMP-0001';
      const compRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: compIdemKey,
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 1_000,
          lines: [
            {
              variantId: 'VAR-RET-001',
              quantityMilli: 1_000,
              unitPriceSatang: 1_000,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(compRes.status, 200, await compRes.clone().text());
      const compData = (await compRes.json()) as {
        order: {
          salesOrderId: string;
          totalSatang: number;
          abbTaxInvoiceNo: string;
          paymentSummaryLabel: string;
          payments: unknown[];
          lines: unknown[];
        };
      };
      assert.equal(compData.order.totalSatang, 0);
      assert.match(compData.order.abbTaxInvoiceNo, /^ABB-\d{8}-000001$/);
      assert.equal(compData.order.paymentSummaryLabel, 'COMPLIMENTARY (0)');
      assert.equal(compData.order.payments.length, 0);
      assert.equal(compData.order.lines.length, 1);

      const payRowsCount = app.engine.executeRead((db) =>
        db
          .prepare(`SELECT COUNT(*) AS cnt FROM payment_transactions WHERE sales_order_id = ?`)
          .get(compData.order.salesOrderId)
      ) as { cnt: number };
      assert.equal(payRowsCount.cnt, 0, 'Zero-total bill must insert 0 rows into payment_transactions');

      // Counts in Z-Report completedOrdersCount & ABB report
      const reportsAfterComp = (await (
        await fetch(`${url}/api/reports?outletId=OUTLET-HQ`, { headers: authHeaders(owner.token) })
      ).json()) as {
        zReport: { completedOrdersCount: number };
        abbReport: { activeInvoiceCount: number };
      };
      assert.equal(reportsAfterComp.zReport.completedOrdersCount, 1);
      assert.equal(reportsAfterComp.abbReport.activeInvoiceCount, 1);

      // Replay of zero-total order succeeds with lines intact
      const compReplay = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: compIdemKey,
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 1_000,
          lines: [
            {
              variantId: 'VAR-RET-001',
              quantityMilli: 1_000,
              unitPriceSatang: 1_000,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(compReplay.status, 200);
      const compReplayData = (await compReplay.json()) as {
        order: { replayedFromIdempotencyKey: boolean; paymentSummaryLabel: string; lines: unknown[] };
      };
      assert.equal(compReplayData.order.replayedFromIdempotencyKey, true);
      assert.equal(compReplayData.order.paymentSummaryLabel, 'COMPLIMENTARY (0)');
      assert.equal(compReplayData.order.lines.length, 1);

      // Stock deducted & Void restores exact stock
      const stockAfterComp = app.ipc
        .getInventoryCatalog('OUTLET-HQ')
        .find((v) => v.id === 'VAR-RET-001')!.inStockMilli;
      assert.equal(stockAfterComp, stockBefore - 1_000);

      const voidCompRes = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          salesOrderId: compData.order.salesOrderId,
          voidReason: 'Test void complimentary order',
        }),
      });
      assert.equal(voidCompRes.status, 200);
      const stockAfterVoid = app.ipc
        .getInventoryCatalog('OUTLET-HQ')
        .find((v) => v.id === 'VAR-RET-001')!.inStockMilli;
      assert.equal(stockAfterVoid, stockBefore);

      // Split payment on zero-total order must be rejected HTTP 400
      const zeroSplitRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 1_000,
          splitPayments: [{ paymentMethod: 'CASH', amountSatang: 100 }],
          lines: [
            {
              variantId: 'VAR-RET-001',
              quantityMilli: 1_000,
              unitPriceSatang: 1_000,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(zeroSplitRes.status, 400);

      // 2. BUG-02: Server-side pricing & modifier validation for CASHIER
      // Undercutting unitPriceSatang -> HTTP 403
      const undercutRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 1,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(undercutRes.status, 403);

      // Non-weighted overrideLineTotalSatang by CASHIER -> HTTP 403
      const fakeOverrideRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              overrideLineTotalSatang: 100,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(fakeOverrideRes.status, 403);

      // Inflated unitPriceSatang by CASHIER -> server authoritatively charges SQLite catalog price (6,500)
      const inflatedRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 99_900,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(inflatedRes.status, 200);
      const inflatedJson = (await inflatedRes.json()) as { order: { totalSatang: number } };
      assert.equal(inflatedJson.order.totalSatang, 6_500);

      // Duplicate modifier ID -> HTTP 400
      const dupModRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: ['MOD-EXTRA-BOBA', 'MOD-EXTRA-BOBA'],
            },
          ],
        }),
      });
      assert.equal(dupModRes.status, 400);

      // Two selections in SINGLE modifier group (`GRP-SWEETNESS`) -> HTTP 400
      const twoSingleRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: ['MOD-SWEET-50', 'MOD-SWEET-100'],
            },
          ],
        }),
      });
      assert.equal(twoSingleRes.status, 400);

      // Explicitly bound item with modifierGroupIds: [] rejects any modifier -> HTTP 400
      const strictItemRes = await fetch(`${url}/api/catalog/variant`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          itemName: 'Strict No-Mod Snack',
          sku: 'SKU-STRICT-NOMOD',
          unitName: 'ซอง',
          priceSatang: 3_000,
          defaultPurchaseCostMicroBaht: 10_000_000,
          initialStockMilli: 10_000,
          modifierGroupIds: [],
        }),
      });
      assert.equal(strictItemRes.status, 200);
      const strictItem = (await strictItemRes.json()) as { variant: { id: string } };
      const disallowedModRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: strictItem.variant.id,
              quantityMilli: 1_000,
              unitPriceSatang: 3_000,
              selectedModifierIds: ['MOD-EXTRA-BOBA'],
            },
          ],
        }),
      });
      assert.equal(disallowedModRes.status, 400);

      // 3. NEW-03: Cashier Discount RBAC (Decision #1: <=10% on normal bill OK; >10% requires PIN; kitchen held bill = 0% increase without PIN)
      // 10% on normal bill (650 of 6,500) -> HTTP 200
      const disc10Res = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 650,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(disc10Res.status, 200);

      // 11% on normal bill (715 of 6,500) without Override Token -> HTTP 403
      const disc11Blocked = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 715,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(disc11Blocked.status, 403);

      // 11% on normal bill WITH Manager Override Token -> HTTP 200
      const disc11Approved = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': mgrOverride.token }),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 715,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(disc11Approved.status, 200);

      // Create kitchen-dispatched Held Bill (`kdsDispatched: true`)
      const createHeldRes = await fetch(`${url}/api/pos/held-bills`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          bill: {
            id: 'HOLD-KDS-LOCKED-1',
            referenceLabel: 'Table K1',
            orderType: 'DINE_IN',
            taxMode: 'INCLUSIVE',
            cart: [
              {
                cartKey: 'VAR-CAFE-MILKTEA::',
                variantId: 'VAR-CAFE-MILKTEA',
                itemName: 'Iced Milk Tea',
                variantName: 'Default',
                sku: 'CAFE-MT-01',
                unitName: 'แก้ว',
                quantityMilli: 1_000,
                unitPriceSatang: 6_500,
                selectedModifierIds: [],
                isWeightedScale: false,
                kdsDispatched: true,
                heldLineLocked: true,
                lockedMinQtyMilli: 1_000,
              },
            ],
          },
        }),
      });
      assert.equal(createHeldRes.status, 200);

      // Cashier trying to add 5% discount on kitchen-dispatched held bill via upsertHeldBill -> HTTP 403
      const heldUpsertDiscBlocked = await fetch(`${url}/api/pos/held-bills`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          bill: {
            id: 'HOLD-KDS-LOCKED-1',
            referenceLabel: 'Table K1',
            orderType: 'DINE_IN',
            taxMode: 'INCLUSIVE',
            discountMode: 'PERCENT',
            discountInput: '5',
            cart: [
              {
                cartKey: 'VAR-CAFE-MILKTEA::',
                variantId: 'VAR-CAFE-MILKTEA',
                itemName: 'Iced Milk Tea',
                variantName: 'Default',
                sku: 'CAFE-MT-01',
                unitName: 'แก้ว',
                quantityMilli: 1_000,
                unitPriceSatang: 6_500,
                selectedModifierIds: [],
                isWeightedScale: false,
                kdsDispatched: true,
              },
            ],
          },
        }),
      });
      assert.equal(heldUpsertDiscBlocked.status, 403);

      // Cashier trying to add 5% (325 satang) discount at checkout of kitchen-dispatched held bill without PIN -> HTTP 403
      const heldCheckoutDiscBlocked = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          heldBillId: 'HOLD-KDS-LOCKED-1',
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 325,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(heldCheckoutDiscBlocked.status, 403);

      // Same held bill checkout WITH Manager Override Token -> HTTP 200
      const heldCheckoutDiscApproved = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': mgrOverride.token }),
        body: JSON.stringify({
          heldBillId: 'HOLD-KDS-LOCKED-1',
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 325,
          lines: [
            {
              variantId: 'VAR-CAFE-MILKTEA',
              quantityMilli: 1_000,
              unitPriceSatang: 6_500,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(heldCheckoutDiscApproved.status, 200);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T2: Fixed-Point Safe Integer Fortress — blocks NaN, floats, strings & insufficient cashTendered across all APIs (BUG-03, BUG-11, NEW-07)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t2-'));
    const dbPath = path.join(tmpDir, 't2.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      await app.ipc.registerOutlet({ id: 'OUTLET-BR2', code: 'BR2', name: 'Branch 2' });

      // 1. Float discountSatang in taxMode: NONE -> HTTP 400
      const floatDisc = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'NONE',
          discountSatang: 100.5,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(floatDisc.status, 400);

      // 2. Non-numeric cashTenderedSatang ("not-a-number") -> HTTP 400 (no NaN->NULL!)
      const nanTender = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 'not-a-number',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(nanTender.status, 400);

      // 3. Insufficient cashTenderedSatang (500 < 1,000) -> HTTP 400 (Math.max auto-tender removed!)
      const shortTender = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 500,
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(shortTender.status, 400);

      // 4. Float splitPayments leg -> HTTP 400
      const floatSplit = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          splitPayments: [
            { paymentMethod: 'CASH', amountSatang: 500.5 },
            { paymentMethod: 'CARD', amountSatang: 499.5 },
          ],
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(floatSplit.status, 400);

      // 5. Shift open with float or negative openingCashSatang -> HTTP 400
      const floatShift = await fetch(`${url}/api/shift/open`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ outletId: 'OUTLET-BR2', openingCashSatang: 1000.5 }),
      });
      assert.equal(floatShift.status, 400);

      const negShift = await fetch(`${url}/api/shift/open`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ outletId: 'OUTLET-BR2', openingCashSatang: -100 }),
      });
      assert.equal(negShift.status, 400);

      // 6. Cash movement: float amount, OPENING_FLOAT movementType, missing reason -> all HTTP 400
      const floatMv = await fetch(`${url}/api/shift/cash-movement`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ movementType: 'PAID_IN', amountSatang: 250.5, reason: 'Float test' }),
      });
      assert.equal(floatMv.status, 400);

      const badMvType = await fetch(`${url}/api/shift/cash-movement`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ movementType: 'OPENING_FLOAT', amountSatang: 1_000, reason: 'Forbidden type' }),
      });
      assert.equal(badMvType.status, 400);

      const noReasonMv = await fetch(`${url}/api/shift/cash-movement`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ movementType: 'PAID_OUT', amountSatang: 1_000 }),
      });
      assert.equal(noReasonMv.status, 400);

      // 7. Shift close with float countedCashSatang -> HTTP 400
      const floatClose = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ countedCashSatang: 100_000.5 }),
      });
      assert.equal(floatClose.status, 400);

      // 8. Warehouse APIs: float adjust-stock, float transfer-dispatch, float/negative stocktake -> HTTP 400
      const floatAdj = await fetch(`${url}/api/warehouse/adjust-stock`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ variantId: 'VAR-RET-001', quantityDeltaMilli: 123.45, reason: 'Bad float' }),
      });
      assert.equal(floatAdj.status, 400);

      const floatTrf = await fetch(`${url}/api/warehouse/transfer-dispatch`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          sourceOutletId: 'OUTLET-HQ',
          destinationOutletId: 'OUTLET-BR2',
          items: [{ variantId: 'VAR-RET-001', quantityMilli: 500.5 }],
        }),
      });
      assert.equal(floatTrf.status, 400);

      const floatStocktake = await fetch(`${url}/api/warehouse/stocktake`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          items: [{ variantId: 'VAR-RET-001', countedStockMilli: 500.5 }],
        }),
      });
      assert.equal(floatStocktake.status, 400);

      const negStocktake = await fetch(`${url}/api/warehouse/stocktake`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          items: [{ variantId: 'VAR-RET-001', countedStockMilli: -100 }],
        }),
      });
      assert.equal(negStocktake.status, 400);

      // Verify zero REAL columns leaked into SQLite
      const realCheck = app.engine.executeRead((db) =>
        db
          .prepare(
            `SELECT
               (SELECT COUNT(*) FROM sales_orders WHERE typeof(total_satang) = 'real' OR typeof(discount_satang) = 'real') +
               (SELECT COUNT(*) FROM pos_shifts WHERE typeof(opening_cash_satang) = 'real' OR typeof(expected_cash_satang) = 'real') +
               (SELECT COUNT(*) FROM inventory_transactions WHERE typeof(quantity_change_milli) = 'real') AS realCount`
          )
          .get()
      ) as { realCount: number };
      assert.equal(realCheck.realCount, 0);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T3: Override+Mod Parity, Slip Enforcement, Multi-QR Split, Replay Integrity, ESC/POS Split Raster & LAK/TH Receipt Formats (BUG-04, BUG-05, BUG-06, NEW-04, NEW-07)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t3-'));
    const dbPath = path.join(tmpDir, 't3.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');

      // 1. BUG-04: overrideLineTotalSatang + modifier matches across /promptpay-qr, /verify-slip-step1, /checkout & receipt
      const ovLine = {
        variantId: 'VAR-CAFE-MILKTEA',
        quantityMilli: 1_000,
        unitPriceSatang: 6_500,
        overrideLineTotalSatang: 4_000,
        selectedModifierIds: ['MOD-EXTRA-BOBA'], // +1,500 => exact 5,500!
      };
      const qrParityRes = await fetch(`${url}/api/pos/promptpay-qr`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ taxMode: 'INCLUSIVE', discountSatang: 0, lines: [ovLine] }),
      });
      assert.equal(qrParityRes.status, 200);
      const qrParity = (await qrParityRes.json()) as { totalSatang: number };
      assert.equal(qrParity.totalSatang, 5_500);

      // 2. BUG-05: PROMPTPAY_QR without slipTransRefRaw -> HTTP 422 (single & split)
      const noSlipSingle = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'PROMPTPAY_QR',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [ovLine],
        }),
      });
      assert.equal(noSlipSingle.status, 422);

      const noSlipSplit = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          splitPayments: [
            { paymentMethod: 'CASH', amountSatang: 2_500 },
            { paymentMethod: 'PROMPTPAY_QR', amountSatang: 3_000 },
          ],
          lines: [ovLine],
        }),
      });
      assert.equal(noSlipSplit.status, 422);

      // 3. BUG-05: Multi-QR Split commits BOTH slip hashes (neither Leg 1 nor Leg 2 can be reused)
      const slipLeg1 = makeBotMiniQr('004', '20261202P11LEG001');
      const slipLeg2 = makeBotMiniQr('014', '20261202P11LEG002');
      const multiQrRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'PROMPTPAY_QR',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          splitPayments: [
            { paymentMethod: 'PROMPTPAY_QR', amountSatang: 2_500, slipTransRefRaw: slipLeg1 },
            { paymentMethod: 'PROMPTPAY_QR', amountSatang: 3_000, slipTransRefRaw: slipLeg2 },
          ],
          lines: [ovLine],
        }),
      });
      assert.equal(multiQrRes.status, 200, await multiQrRes.clone().text());
      const multiQr = (await multiQrRes.json()) as {
        order: { totalSatang: number; slipTransRefHashes: string[] };
      };
      assert.equal(multiQr.order.totalSatang, 5_500);
      assert.equal(multiQr.order.slipTransRefHashes.length, 2);

      // Step 1 verify must block BOTH Leg 1 and Leg 2 as DUPLICATE_SLIP
      for (const reusedSlip of [slipLeg1, slipLeg2]) {
        const dupStep1 = (await (
          await fetch(`${url}/api/pos/verify-slip-step1`, {
            method: 'POST',
            headers: authHeaders(owner.token),
            body: JSON.stringify({ miniQrRaw: reusedSlip, overrideAmountSatang: 1_000 }),
          })
        ).json()) as { valid: boolean; errorCode?: string };
        assert.equal(dupStep1.valid, false);
        assert.equal(dupStep1.errorCode, 'DUPLICATE_SLIP');
      }

      // 4. BUG-06 + NEW-04: Split (CARD Leg 1 + CASH Leg 2 with change), Replay with FAKE body.lines,
      //    ESC/POS bitmap height genuinely includes split lines, and Thai EXCLUSIVE footer
      const singleBaselineRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          cashTenderedSatang: 2_000,
          taxMode: 'EXCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(singleBaselineRes.status, 200);
      const singleBaseline = (await singleBaselineRes.json()) as {
        printJob: { formattedTextLines: string[]; totalHeightPx: number };
      };
      const singleText = singleBaseline.printJob.formattedTextLines.join('\n');
      // NEW-07 #2: Thai EXCLUSIVE receipt must NOT print "VAT INCLUDED"
      assert.ok(singleText.includes('VAT 7% EXCLUDED'), `Expected EXCLUSIVE footer, got:\n${singleText}`);
      assert.equal(singleText.includes('VAT INCLUDED'), false);

      const splitIdemKey = 'IDEM-P11-SPLIT-REPLAY-1';
      const splitInitRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: splitIdemKey,
          paymentMethod: 'CASH', // Intentionally differs from Leg 1 ('CARD') to verify consistency!
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          splitPayments: [
            { paymentMethod: 'CARD', amountSatang: 4_000 },
            { paymentMethod: 'CASH', amountSatang: 2_500, cashTenderedSatang: 3_000 },
          ],
          lines: [
            { variantId: 'VAR-CAFE-MILKTEA', quantityMilli: 1_000, unitPriceSatang: 6_500, selectedModifierIds: [] },
          ],
        }),
      });
      assert.equal(splitInitRes.status, 200);
      const splitInit = (await splitInitRes.json()) as {
        order: {
          salesOrderId: string;
          paymentMethod: string;
          cashTenderedSatang: number;
          changeGivenSatang: number;
          lines: Array<{ itemName: string }>;
        };
        printJob: { formattedTextLines: string[]; totalHeightPx: number };
      };
      assert.equal(splitInit.order.paymentMethod, 'CARD');
      assert.equal(splitInit.order.cashTenderedSatang, 3_000);
      assert.equal(splitInit.order.changeGivenSatang, 500);
      assert.ok(
        splitInit.printJob.totalHeightPx > singleBaseline.printJob.totalHeightPx,
        `Split receipt bitmap height (${splitInit.printJob.totalHeightPx}) must include rasterized split lines (> ${singleBaseline.printJob.totalHeightPx})`
      );
      assert.ok(splitInit.printJob.formattedTextLines.some((l) => l.includes('แยกจ่าย CARD')));
      assert.ok(splitInit.printJob.formattedTextLines.some((l) => l.includes('แยกจ่าย CASH')));

      // Replay with completely FAKE body.lines -> must return committed lines & print committed receipt!
      const splitReplayRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          idempotencyKey: splitIdemKey,
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [
            {
              variantId: 'VAR-RET-001',
              itemName: 'FAKE REPLAY ITEM',
              quantityMilli: 1_000,
              unitPriceSatang: 1_000,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(splitReplayRes.status, 200);
      const splitReplay = (await splitReplayRes.json()) as {
        order: {
          replayedFromIdempotencyKey: boolean;
          paymentMethod: string;
          cashTenderedSatang: number;
          changeGivenSatang: number;
          lines: Array<{ itemName: string }>;
        };
        printJob: { formattedTextLines: string[] };
      };
      assert.equal(splitReplay.order.replayedFromIdempotencyKey, true);
      assert.equal(splitReplay.order.paymentMethod, splitInit.order.paymentMethod);
      assert.equal(splitReplay.order.cashTenderedSatang, 3_000);
      assert.equal(splitReplay.order.changeGivenSatang, 500);
      assert.equal(splitReplay.order.lines.length, 1);
      assert.equal(splitReplay.order.lines[0]!.itemName, splitInit.order.lines[0]!.itemName);
      assert.equal(
        splitReplay.printJob.formattedTextLines.join('\n').includes('FAKE REPLAY ITEM'),
        false
      );

      // History also sums multi-leg CASH tendered/change even when CASH is Leg 2
      const ordersList = (await (
        await fetch(`${url}/api/pos/orders?outletId=OUTLET-HQ`, { headers: authHeaders(owner.token) })
      ).json()) as {
        orders: Array<{
          salesOrderId: string;
          paymentMethod: string;
          cashTenderedSatang: number | null;
          changeGivenSatang: number | null;
        }>;
      };
      const histSplit = ordersList.orders.find((o) => o.salesOrderId === splitInit.order.salesOrderId)!;
      assert.equal(histSplit.paymentMethod, 'CARD');
      assert.equal(histSplit.cashTenderedSatang, 3_000);
      assert.equal(histSplit.changeGivenSatang, 500);

      // 5. BUG-06: Laos (LA) EXCLUSIVE cash rounding receipt separates manualDiscountSatang without double deduction or underflow
      const laoTpl = buildSampleStaticLaoQrTemplate('LAO TEST', 'VIENTIANE');
      const switchLaRes = await fetch(`${url}/api/settings/store`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          storeName: 'RUBE LAO SHOP',
          taxId: '123456789012',
          branchCode: '00000',
          rdPosRegNo: 'LA-POS-01',
          promptPayId: '',
          countryCode: 'LA',
          uiLocale: 'lo',
          receiptLocale: 'lo',
          vatRateBps: 1000,
          defaultTaxMode: 'EXCLUSIVE',
          cashRoundingStepMajor: 500,
          laoQrStaticTemplate: laoTpl,
          laoQrVerificationPolicy: 'STRICT_REF',
        }),
      });
      assert.equal(switchLaRes.status, 200);

      // Subtotal 35,250 ₭ (3,525,000), manual discount 1,000 ₭ (100,000) -> net 34,250 ₭, VAT 10% = 3,425 ₭ -> raw 37,675 ₭ -> rounded 37,500 ₭ (cash rounding = 175 ₭)
      const laExcRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'EXCLUSIVE',
          discountSatang: 100_000,
          lines: [
            {
              variantId: 'VAR-RET-001',
              quantityMilli: 1_000,
              unitPriceSatang: 3_525_000,
              selectedModifierIds: [],
            },
          ],
        }),
      });
      assert.equal(laExcRes.status, 200);
      const laExc = (await laExcRes.json()) as {
        order: {
          salesOrderId: string;
          manualDiscountSatang: number;
          cashRoundingDiscountSatang: number;
          totalSatang: number;
        };
        printJob: { formattedTextLines: string[] };
      };
      assert.equal(laExc.order.manualDiscountSatang, 100_000);
      assert.equal(laExc.order.cashRoundingDiscountSatang, 17_500);
      assert.equal(laExc.order.totalSatang, 3_750_000);
      const initLaText = laExc.printJob.formattedTextLines.join('\n');
      assert.ok(initLaText.includes('ສ່ວນຫຼຸດ: 1,000 ₭'), `Manual discount must be exact 1,000 ₭:\n${initLaText}`);
      assert.ok(initLaText.includes('ປັດເສດເງິນສົດ: -175 ₭'), `Rounding must be exact -175 ₭:\n${initLaText}`);

      const laReprintRes = await fetch(`${url}/api/pos/reprint`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ salesOrderId: laExc.order.salesOrderId }),
      });
      assert.equal(laReprintRes.status, 200);
      const laReprintText = (
        (await laReprintRes.json()) as { printJob: { formattedTextLines: string[] } }
      ).printJob.formattedTextLines.join('\n');
      assert.ok(
        laReprintText.includes('ສ່ວນຫຼຸດ: 1,000 ₭'),
        `Reprint manual discount must not underflow in EXCLUSIVE mode:\n${laReprintText}`
      );
      assert.ok(laReprintText.includes('ປັດເສດເງິນສົດ: -175 ₭'));

      // Laos STRICT_REF also blocks LAOQR checkout without slipTransRefRaw (HTTP 422)
      const laNoSlipRes = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          paymentMethod: 'PROMPTPAY_QR',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 100_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(laNoSlipRes.status, 422);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T4: Blind Drop RBAC (5 Endpoints), Phantom Shift Guard, Dynamic terminalId, Cross-Outlet Isolation & Cross-Shift Void (BUG-08..12, NEW-01, NEW-02)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t4-'));
    const dbPath = path.join(tmpDir, 't4.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');
      await app.ipc.registerOutlet({ id: 'OUTLET-BR4', code: 'BR4', name: 'Branch 4' });

      // 1. Complete a cash sale of 6,500 so expectedCash > openingCash & recentOrders has COGS
      const sale1Res = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-CAFE-MILKTEA', quantityMilli: 1_000, unitPriceSatang: 6_500, selectedModifierIds: [] }],
        }),
      });
      assert.equal(sale1Res.status, 200);
      const sale1 = (await sale1Res.json()) as {
        order: { salesOrderId: string; shiftId: string; totalSatang: number };
      };

      // 2. BUG-08: Verify True Blind Drop & MAC/COGS Redaction for CASHIER across ALL 5 endpoints + /api/pos/orders
      const cashierBoot = (await (
        await fetch(`${url}/api/bootstrap?outletId=OUTLET-HQ`, { headers: authHeaders(cashier.token) })
      ).json()) as {
        activeShift: { id: string; expectedCashSatang: number | null; expectedCashRedacted?: boolean };
        drawerMovements: Array<{ expectedCashAfterSatang: number | null }>;
        catalog: Array<{ averageCostMicroBaht: number | null }>;
        catalogDetailed: Array<{ averageCostMicroBaht: number | null; defaultPurchaseCostMicroBaht: number | null }>;
        recentOrders: Array<{ totalCogsMicroBaht: number | null }>;
      };
      assert.equal(cashierBoot.activeShift.expectedCashSatang, null);
      assert.equal(cashierBoot.activeShift.expectedCashRedacted, true);
      assert.ok(cashierBoot.drawerMovements.every((m) => m.expectedCashAfterSatang === null));
      assert.ok(cashierBoot.catalog.every((c) => c.averageCostMicroBaht === null));
      assert.ok(
        cashierBoot.catalogDetailed.every(
          (c) => c.averageCostMicroBaht === null && c.defaultPurchaseCostMicroBaht === null
        )
      );
      assert.ok(cashierBoot.recentOrders.every((o) => o.totalCogsMicroBaht === null));

      const cashierReports = (await (
        await fetch(`${url}/api/reports?outletId=OUTLET-HQ`, { headers: authHeaders(cashier.token) })
      ).json()) as {
        zReport: { expectedCashSatang: number | null; cashSalesSatang: number | null };
        valuationReport: unknown;
        marginReport: unknown;
      };
      assert.equal(cashierReports.zReport.expectedCashSatang, null);
      assert.equal(cashierReports.zReport.cashSalesSatang, null);
      assert.equal(cashierReports.valuationReport, null);
      assert.equal(cashierReports.marginReport, null);

      const cashierMvPost = (await (
        await fetch(`${url}/api/shift/cash-movement`, {
          method: 'POST',
          headers: authHeaders(cashier.token),
          body: JSON.stringify({ movementType: 'CASH_DROP', amountSatang: 102_000, reason: 'Safe drop funded by sales' }),
        })
      ).json()) as {
        movement: { expectedCashAfterSatang: number | null };
        activeShift: { expectedCashSatang: number | null };
        drawerMovements: Array<{ expectedCashAfterSatang: number | null }>;
      };
      assert.equal(cashierMvPost.movement.expectedCashAfterSatang, null);
      assert.equal(cashierMvPost.activeShift.expectedCashSatang, null);
      assert.ok(cashierMvPost.drawerMovements.every((m) => m.expectedCashAfterSatang === null));

      const cashierMvGet = (await (
        await fetch(`${url}/api/shift/movements?shiftId=${sale1.order.shiftId}`, {
          headers: authHeaders(cashier.token),
        })
      ).json()) as { movements: Array<{ expectedCashAfterSatang: number | null }> };
      assert.ok(cashierMvGet.movements.every((m) => m.expectedCashAfterSatang === null));

      const cashierOrdersGet = (await (
        await fetch(`${url}/api/pos/orders?outletId=OUTLET-HQ`, { headers: authHeaders(cashier.token) })
      ).json()) as { orders: Array<{ totalCogsMicroBaht: number | null }> };
      assert.ok(cashierOrdersGet.orders.every((o) => o.totalCogsMicroBaht === null));

      // Cashier close-and-reopen with `{}` -> HTTP 400; with `cashVarianceOffsetSatang` -> HTTP 403
      const emptyClose = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({}),
      });
      assert.equal(emptyClose.status, 400);

      const offsetClose = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
        body: JSON.stringify({ cashVarianceOffsetSatang: 0 }),
      });
      assert.equal(offsetClose.status, 403);

      // 3. BUG-12: Owner's listCashDrawerMovements includes chronological cash sales (100,000 + 6,500 - 102,000 = +4,500, NOT -2,000!)
      const ownerMvGet = (await (
        await fetch(`${url}/api/shift/movements?shiftId=${sale1.order.shiftId}`, {
          headers: authHeaders(owner.token),
        })
      ).json()) as { movements: Array<{ movementType: string; expectedCashAfterSatang: number }> };
      const dropRow = ownerMvGet.movements.find((m) => m.movementType === 'CASH_DROP')!;
      assert.equal(dropRow.expectedCashAfterSatang, 4_500);

      // 4. BUG-09 + NEW-01: GET /api/reports & close-and-reopen on OUTLET-BR4 (no open shift) create ZERO phantom shifts
      const br4Reports = await fetch(`${url}/api/reports?outletId=OUTLET-BR4`, {
        headers: authHeaders(owner.token),
      });
      assert.equal(br4Reports.status, 200);
      assert.equal(app.ipc.getActiveShift('OUTLET-BR4', 'POS-TERM-01'), null);

      const br4CloseNoShift = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ outletId: 'OUTLET-BR4', countedCashSatang: 0 }),
      });
      assert.equal(br4CloseNoShift.status, 409);
      assert.equal(app.ipc.getActiveShift('OUTLET-BR4', 'POS-TERM-01'), null);

      // Cross-outlet hijack in cash-movement & checkout -> rejected HTTP 403 / 400
      const crossOutletMv = await fetch(`${url}/api/shift/cash-movement`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-BR4',
          shiftId: sale1.order.shiftId,
          movementType: 'PAID_OUT',
          amountSatang: 1_000,
          reason: 'Cross-outlet attack',
        }),
      });
      assert.equal(crossOutletMv.status, 403);

      const crossOutletCheckout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-BR4',
          shiftId: sale1.order.shiftId,
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(crossOutletCheckout.status, 400);

      // 5. Dynamic `terminalId` (Decision #4): unregistered terminal rejected (FK guard); paired POS-TERM-02 gets independent shift lifecycle!
      const openUnregistered = await fetch(`${url}/api/shift/open`, {
        method: 'POST',
        headers: authHeaders(owner.token, { 'X-Rube-Terminal-Id': 'POS-UNREGISTERED-99' }),
        body: JSON.stringify({ outletId: 'OUTLET-HQ', openingCashSatang: 200_000 }),
      });
      assert.equal(openUnregistered.status, 400);

      const pairPin = app.clusterCoordinator.openPairingWindowWith6DigitPin('654321');
      await app.clusterCoordinator.pairFollowerTerminalWithPin({
        submittedPin: pairPin,
        followerTerminalId: 'POS-TERM-02',
        terminalName: 'Counter 2 Follower POS',
        role: 'FOLLOWER_POS',
        ipAddress: '192.168.1.52',
      });

      const openTerm2 = await fetch(`${url}/api/shift/open`, {
        method: 'POST',
        headers: authHeaders(owner.token, { 'X-Rube-Terminal-Id': 'POS-TERM-02' }),
        body: JSON.stringify({ outletId: 'OUTLET-HQ', openingCashSatang: 200_000 }),
      });
      assert.equal(openTerm2.status, 200);
      const term2Shift = (await openTerm2.json()) as {
        shift: { id: string; terminalId: string; openingCashSatang: number };
      };
      assert.equal(term2Shift.shift.terminalId, 'POS-TERM-02');
      assert.notEqual(term2Shift.shift.id, sale1.order.shiftId);

      // Checkout on POS-TERM-02 attaches strictly to POS-TERM-02's shift
      const term2Checkout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token, { 'X-Rube-Terminal-Id': 'POS-TERM-02' }),
        body: JSON.stringify({
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(term2Checkout.status, 200);
      const term2Order = (await term2Checkout.json()) as {
        order: { terminalId: string; shiftId: string };
      };
      assert.equal(term2Order.order.terminalId, 'POS-TERM-02');
      assert.equal(term2Order.order.shiftId, term2Shift.shift.id);

      // Cross-terminal mismatch (POS-TERM-02 trying to use POS-TERM-01's shiftId) -> HTTP 400
      const crossTermCheckout = await fetch(`${url}/api/pos/checkout`, {
        method: 'POST',
        headers: authHeaders(owner.token, { 'X-Rube-Terminal-Id': 'POS-TERM-02' }),
        body: JSON.stringify({
          shiftId: sale1.order.shiftId,
          paymentMethod: 'CASH',
          taxMode: 'INCLUSIVE',
          discountSatang: 0,
          lines: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000, unitPriceSatang: 1_000, selectedModifierIds: [] }],
        }),
      });
      assert.equal(crossTermCheckout.status, 400);

      // 6. NEW-02: voidSalesOrder MUST reject OPEN KDS placeholder orders (`SO-QRKDS-*`) with HTTP 409
      await app.engine.executeWriteImmediate((db) => {
        db.prepare(
          `INSERT INTO sales_orders (
             id, idempotency_key, receipt_number, abb_tax_invoice_no,
             outlet_id, terminal_id, shift_id, cashier_id, order_type, status,
             tax_mode, subtotal_satang, discount_satang, tax_satang, total_satang, total_cogs_micro_baht
           ) VALUES ('SO-QRKDS-OPEN-1', 'IDEM-QRKDS-1', 'QRKDS-001', NULL,
             'OUTLET-HQ', 'POS-TERM-01', ?, 'USR-OWNER-01', 'DINE_IN', 'OPEN',
             'INCLUSIVE', 6500, 0, 425, 6500, 0)`
        ).run(sale1.order.shiftId);
      });
      const voidOpenRes = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ salesOrderId: 'SO-QRKDS-OPEN-1', voidReason: 'Attempt void OPEN' }),
      });
      assert.equal(voidOpenRes.status, 409);

      // 7. BUG-10: Cross-Shift Void preserves Shift 1 Z-Report equation 100% AND rejects if no OPEN shift on terminal
      // Close Shift 1 WITHOUT auto-reopen
      const closeS1 = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          shiftId: sale1.order.shiftId,
          countedCashSatang: 4_500,
          reopenNextShift: false,
        }),
      });
      assert.equal(closeS1.status, 200);
      const s1BeforeVoid = (await closeS1.json()) as {
        zReport: {
          openingCashSatang: number;
          cashSalesSatang: number;
          paidInSatang: number;
          paidOutSatang: number;
          cashDropSatang: number;
          expectedCashSatang: number;
          completedOrdersCount: number;
        };
      };
      assert.equal(s1BeforeVoid.zReport.cashSalesSatang, 6_500);
      assert.equal(s1BeforeVoid.zReport.expectedCashSatang, 4_500);

      // While POS-TERM-01 has NO open shift (even though POS-TERM-02 IS open!), cross-shift cash void MUST return HTTP 409!
      const voidNoOpenShift = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ salesOrderId: sale1.order.salesOrderId, voidReason: 'No open shift on TERM-01' }),
      });
      assert.equal(voidNoOpenShift.status, 409);

      // Open Shift 2 on POS-TERM-01 -> cross-shift void now succeeds, Shift 1 Z-Report equation stays 100% intact!
      const openS2 = await fetch(`${url}/api/shift/open`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ openingCashSatang: 100_000 }),
      });
      assert.equal(openS2.status, 200);

      const crossVoidOk = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ salesOrderId: sale1.order.salesOrderId, voidReason: 'Valid cross-shift void' }),
      });
      assert.equal(crossVoidOk.status, 200);

      const s1AfterVoid = (await (
        await fetch(`${url}/api/reports?outletId=OUTLET-HQ&shiftId=${sale1.order.shiftId}`, {
          headers: authHeaders(owner.token),
        })
      ).json()) as {
        zReport: {
          openingCashSatang: number;
          cashSalesSatang: number;
          paidInSatang: number;
          paidOutSatang: number;
          cashDropSatang: number;
          expectedCashSatang: number;
          completedOrdersCount: number;
        };
      };
      assert.equal(s1AfterVoid.zReport.cashSalesSatang, 6_500);
      assert.equal(s1AfterVoid.zReport.completedOrdersCount, 1);
      assert.equal(
        s1AfterVoid.zReport.openingCashSatang +
          s1AfterVoid.zReport.cashSalesSatang +
          s1AfterVoid.zReport.paidInSatang -
          s1AfterVoid.zReport.paidOutSatang -
          s1AfterVoid.zReport.cashDropSatang,
        s1AfterVoid.zReport.expectedCashSatang
      );

      // 8. BUG-09: Laos auto-reopen uses 50,000,000 (500,000 ₭), NOT 100,000 (1,000 ₭)
      await fetch(`${url}/api/settings/store`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({
          outletId: 'OUTLET-HQ',
          storeName: 'LAO SHIFT TEST',
          taxId: '123456789012',
          branchCode: '00000',
          rdPosRegNo: 'LA-01',
          promptPayId: '',
          countryCode: 'LA',
          uiLocale: 'lo',
          receiptLocale: 'lo',
        }),
      });
      const closeLaShift = await fetch(`${url}/api/shift/close-and-reopen`, {
        method: 'POST',
        headers: authHeaders(owner.token),
        body: JSON.stringify({ countedCashSatang: 93_500, reopenNextShift: true }),
      });
      assert.equal(closeLaShift.status, 200);
      const nextLaShift = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!;
      assert.equal(nextLaShift.openingCashSatang, 50_000_000);
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T5: BOM Clamp + Empty Sub-Recipe, Quarantine (All 10 Methods), Cost Fallback, Orphan Ledger, closeAsync & HMAC Tamper (BUG-14..19, NEW-06, NEW-07)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t5-'));
    const dbPath = path.join(tmpDir, 't5.db');
    const engine = new SqliteReadWritePoolEngine(dbPath, DEV_SQLCIPHER_RAW_HEX_KEY_64, 4);

    try {
      // 1. BUG-19 Transparency metadata
      assert.equal(engine.liveDatabaseAtRestEncrypted, false);
      assert.ok(engine.atRestEncryptionNotice.includes('node:sqlite'));
      assert.ok(engine.atRestEncryptionNotice.includes('RUBE-ENC-V1'));

      // 2. BUG-14 + BUG-15 (TS BOM Engine Parity with Rust bom_dag.rs)
      const bomCatalog = new Map<string, ItemVariantDto>([
        [
          'COMBO',
          {
            id: 'COMBO',
            itemId: 'ITEM-COMBO',
            itemName: 'Combo',
            variantName: 'Default',
            sku: 'COMBO',
            barcode: null,
            unitName: 'set',
            priceSatang: 10_000,
            averageCostMicroBaht: 0,
            inStockMilli: 0,
            isComposite: true,
            useProduction: false,
            isWeightedScale: false,
          },
        ],
        [
          'EMPTY_SUB',
          {
            id: 'EMPTY_SUB',
            itemId: 'ITEM-SUB',
            itemName: 'Empty Sub',
            variantName: 'Default',
            sku: 'SUB',
            barcode: null,
            unitName: 'unit',
            priceSatang: 0,
            averageCostMicroBaht: 12_000_000,
            inStockMilli: 10_000,
            isComposite: true,
            useProduction: false,
            isWeightedScale: false,
          },
        ],
        [
          'ICE',
          {
            id: 'ICE',
            itemId: 'ITEM-ICE',
            itemName: 'Ice',
            variantName: 'Default',
            sku: 'ICE',
            barcode: null,
            unitName: 'g',
            priceSatang: 0,
            averageCostMicroBaht: 100_000,
            inStockMilli: 50_000,
            isComposite: false,
            useProduction: false,
            isWeightedScale: false,
          },
        ],
      ]);
      const bomEdges: BomEdgeDto[] = [
        {
          compositeVariantId: 'COMBO',
          componentVariantId: 'EMPTY_SUB',
          componentRole: 'STANDARD',
          quantityMilli: 2_000,
          wastageBasisPoints: 0,
        },
      ];
      const negIceMod: ModifierDto = {
        id: 'MOD-NO-ICE',
        modifierGroupId: 'GRP-1',
        name: 'No Ice',
        priceDeltaSatang: 0,
        modifierMode: 'FIXED_QTY_DELTA',
        componentVariantId: 'ICE',
        quantityDeltaMilli: -30_000,
        targetComponentRole: null,
        scaleBasisPoints: 0,
      };
      const deds = calculateOrderLineDeductions(
        bomCatalog.get('COMBO')!,
        1_000,
        [negIceMod],
        bomCatalog,
        bomEdges
      );
      assert.equal(deds.some((d) => d.variantId === 'ICE'), false, 'Negative modifier on non-BOM ingredient must never create stock');
      assert.equal(deds.length, 1);
      assert.equal(deds[0]!.variantId, 'EMPTY_SUB');
      assert.equal(deds[0]!.quantityChangeMilli, -2_000);
      assert.equal(deds[0]!.lineCogsMicroBaht, 24_000_000);

      // 3. Seed base warehouse & verify NEW-07 #5 (track_stock = 0) + NEW-07 #7 (clean-start BOM preview no SEED_MODIFIERS)
      await engine.seedDefaultWarehouseAndCatalog('OUTLET-HQ');
      await engine.registerOutlet({ id: 'OUTLET-EMPTY', code: 'EMP', name: 'Empty Branch' });

      // BUG-17: Transfer & Stocktake on outlet with NO inventory_levels row use default_purchase_cost_micro_baht (NOT 0!)
      const expectedDefaultCost = engine.executeRead((db) =>
        db
          .prepare(`SELECT default_purchase_cost_micro_baht AS c FROM item_variants WHERE id = 'VAR-RET-001'`)
          .get()
      ) as { c: number };
      assert.ok(expectedDefaultCost.c > 0);

      const trfRes = await engine.dispatchTransferOrder({
        transferNumber: 'TRF-P11-001',
        sourceOutletId: 'OUTLET-EMPTY',
        destinationOutletId: 'OUTLET-HQ',
        performedByUserId: 'USR-OWNER-01',
        items: [{ variantId: 'VAR-RET-001', quantityMilli: 1_000 }],
      });
      assert.equal(trfRes.dispatchedItems[0]!.transferUnitCostMicroBaht, expectedDefaultCost.c);

      await engine.registerOutlet({ id: 'OUTLET-CNT', code: 'CNT', name: 'Count Branch' });
      const cntRes = await engine.executePhysicalInventoryCount({
        countNumber: 'CNT-P11-001',
        outletId: 'OUTLET-CNT',
        createdByUserId: 'USR-OWNER-01',
        items: [{ variantId: 'VAR-RET-001', countedStockMilli: 5_000 }],
      });
      assert.equal(cntRes.lines[0]!.snapshotUnitCostMicroBaht, expectedDefaultCost.c);

      // BUG-18: verifyLedgerConservationInvariant detects orphan inventory_transactions row
      await engine.registerOutlet({ id: 'OUTLET-ORPHAN', code: 'ORP', name: 'Orphan Branch' });
      await engine.executeWriteImmediate((db) => {
        db.prepare(
          `INSERT INTO inventory_transactions (
             id, outlet_id, variant_id, transaction_type, quantity_change_milli,
             stock_before_milli, stock_after_milli, unit_cost_micro_baht,
             reference_type, reference_id, performed_by
           ) VALUES ('TX-ORPHAN-1', 'OUTLET-ORPHAN', 'VAR-RET-001', 'ADJUSTMENT', -1000, 0, -1000, 5000000, 'TEST', 'ORPHAN', 'USR-OWNER-01')`
        ).run();
      });
      const invCheck = engine.verifyLedgerConservationInvariant('OUTLET-ORPHAN');
      assert.equal(invCheck.valid, false);
      assert.equal(invCheck.checkedVariantsCount, 1);
      assert.equal(invCheck.mismatches[0]!.variantId, 'VAR-RET-001');
      assert.equal(invCheck.mismatches[0]!.ledgerSumMilli, -1_000);
      assert.equal(invCheck.mismatches[0]!.levelStockMilli, 0);

      // NEW-07 #5: items.track_stock = 0 skips inventory_transactions on checkout
      await engine.executeWriteImmediate((db) => {
        db.prepare(
          `INSERT INTO items (id, name, unit_name, track_stock, is_composite, use_production, is_weighted_scale, active)
           VALUES ('ITEM-SERVICE-FEE', 'Delivery Fee', 'ครั้ง', 0, 0, 0, 0, 1)`
        ).run();
        db.prepare(
          `INSERT INTO item_variants (id, item_id, variant_name, sku, price_satang, default_purchase_cost_micro_baht, active)
           VALUES ('VAR-SERVICE-FEE', 'ITEM-SERVICE-FEE', 'Default', 'SVC-001', 5000, 0, 1)`
        ).run();
      });
      const shift = await engine.openPosShift({
        outletId: 'OUTLET-HQ',
        terminalId: 'POS-TERM-01',
        shiftNumber: 'SHF-P11-SVC',
        openedByUserId: 'USR-OWNER-01',
        openingCashSatang: 100_000,
      });
      const svcOrder = await engine.checkoutSalesOrder({
        idempotencyKey: 'IDEM-P11-SVC-1',
        outletId: 'OUTLET-HQ',
        terminalId: 'POS-TERM-01',
        shiftId: shift.id,
        cashierId: 'USR-OWNER-01',
        orderType: 'DELIVERY',
        taxMode: 'INCLUSIVE',
        discountSatang: 0,
        paymentMethod: 'CASH',
        lines: [{ variantId: 'VAR-SERVICE-FEE', quantityMilli: 1_000, unitPriceSatang: 5_000, selectedModifierIds: [] }],
      });
      assert.equal(svcOrder.stockDeductions.length, 0);

      // NEW-07 #7: computeLiveRecipePreview on clean DB with 0 modifiers must NOT pull SEED_MODIFIERS
      const cleanPath = path.join(tmpDir, 'clean_bom.db');
      const cleanEngine = new SqliteReadWritePoolEngine(cleanPath, DEV_SQLCIPHER_RAW_HEX_KEY_64, 4);
      try {
        await cleanEngine.executeWriteImmediate((db) => {
          db.prepare(`INSERT INTO outlets (id, code, name) VALUES ('OUTLET-HQ', 'HQ', 'HQ')`).run();
          db.prepare(
            `INSERT INTO items (id, name, unit_name, is_composite, use_production, active) VALUES ('I1', 'Tea', 'cup', 1, 0, 1)`
          ).run();
          db.prepare(
            `INSERT INTO item_variants (id, item_id, variant_name, sku, price_satang, default_purchase_cost_micro_baht, active)
             VALUES ('V1', 'I1', 'Std', 'T1', 5000, 10000000, 1)`
          ).run();
        });
        const cleanPreview = cleanEngine.computeLiveRecipePreview('OUTLET-HQ', 'V1', 1_000, ['MOD-EXTRA-BOBA']);
        assert.equal(
          cleanPreview.deductions.some((d) => d.transactionType === 'SALE_MODIFIER'),
          false,
          'Clean-start preview must not fall back to SEED_MODIFIERS'
        );
      } finally {
        await cleanEngine.closeAsync();
      }

      // 4. BUG-16: READ_ONLY_QUARANTINE blocks ALL 10 previously unguarded LocalIpcBridge write methods with HTTP 423
      const coord = new LanClusterCoordinator({
        engine,
        outletId: 'OUTLET-HQ',
        terminalId: 'POS-TERM-01',
      });
      await coord.observePeerLeaderEpoch('POS-TERM-02', coord.getCurrentEpoch() + 1);
      assert.equal(coord.getRoleState(), 'READ_ONLY_QUARANTINE');
      const qBridge = new LocalIpcBridge(engine, coord);

      const quarantineChecks: Array<[string, () => Promise<unknown>]> = [
        [
          'adjustInventoryStock',
          () =>
            qBridge.adjustInventoryStock({
              variantId: 'VAR-RET-001',
              transactionType: 'ADJUSTMENT',
              quantityDeltaMilli: 1_000,
              referenceType: 'TEST',
              referenceId: 'Q1',
              performedByUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'receivePurchaseOrderWithLandedCosts',
          () =>
            qBridge.receivePurchaseOrderWithLandedCosts({
              poNumber: 'PO-Q1',
              outletId: 'OUTLET-HQ',
              supplierId: 'SUP-001',
              createdByUserId: 'USR-OWNER-01',
              items: [{ variantId: 'VAR-RET-001', orderedQtyMilli: 1_000, receivedQtyMilli: 1_000, baseUnitCostMicroBaht: 1_000_000 }],
              landedCosts: [],
            }),
        ],
        [
          'upsertBomComponentEdge',
          () =>
            qBridge.upsertBomComponentEdge({
              compositeVariantId: 'VAR-CAFE-MILKTEA',
              componentVariantId: 'VAR-RAW-TEA',
              componentRole: 'TEA_BASE',
              quantityMilli: 10_000,
              wastageBasisPoints: 0,
            }),
        ],
        [
          'executeProductionBuildBatch',
          () =>
            qBridge.executeProductionBuildBatch({
              compositeVariantId: 'VAR-RAW-BOBA',
              buildQtyMilli: 1_000,
              performedByUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'openPosShift',
          () =>
            qBridge.openPosShift({
              outletId: 'OUTLET-HQ',
              terminalId: 'POS-TERM-99',
              shiftNumber: 'SHF-Q1',
              openedByUserId: 'USR-OWNER-01',
              openingCashSatang: 100_000,
            }),
        ],
        [
          'recordCashDrawerMovement',
          () =>
            qBridge.recordCashDrawerMovement({
              shiftId: shift.id,
              movementType: 'PAID_IN',
              amountSatang: 1_000,
              reason: 'Quarantine test',
              performedByUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'closePosShiftBlindDrop',
          () =>
            qBridge.closePosShiftBlindDrop({
              shiftId: shift.id,
              closedByUserId: 'USR-OWNER-01',
              countedCashSatang: 100_000,
            }),
        ],
        [
          'settleTableQrOrdersAndSessions',
          () =>
            qBridge.settleTableQrOrdersAndSessions({
              outletId: 'OUTLET-HQ',
              tableLabel: 'T01',
              actorUserId: 'USR-OWNER-01',
            }),
        ],
        [
          'submitGuestServiceCall',
          () =>
            qBridge.submitGuestServiceCall({
              outletId: 'OUTLET-HQ',
              tableLabel: 'T01',
              callType: 'CALL_STAFF',
            }),
        ],
        [
          'acknowledgeGuestServiceCall',
          () =>
            qBridge.acknowledgeGuestServiceCall({
              outletId: 'OUTLET-HQ',
              callId: 'CALL-1',
              actorUserId: 'USR-OWNER-01',
            }),
        ],
      ];

      for (const [name, fn] of quarantineChecks) {
        await assert.rejects(fn, /HTTP 423 Locked/, `${name} must be blocked in READ_ONLY_QUARANTINE`);
      }

      // 5. NEW-06: Direct SQL tamper on protected `country_code` MUST throw Security Tamper Alert (not silently downgrade LA -> TH!)
      await engine.updateStoreIdentitySettings({
        outletId: 'OUTLET-HQ',
        storeName: 'Tamper Check LA',
        taxId: '123456789012',
        branchCode: '00000',
        rdPosRegNo: 'LA-01',
        promptPayId: '',
        countryCode: 'LA',
        updatedByUserId: 'USR-OWNER-01',
      });
      await engine.executeWriteImmediate((db) => {
        db.prepare(`UPDATE store_config SET value = 'TH' WHERE key = 'country_code'`).run();
      });
      assert.throws(
        () => engine.getFiscalConfig(),
        /Security Tamper Alert/,
        'Tampered protected country_code must throw Security Tamper Alert'
      );

      // 6. BUG-19: closeAsync() drains queued writes cleanly without throwing `database is not open` and rejects post-close writes
      const queuedWrite = engine.executeWriteImmediate((db) => {
        db.prepare(`SELECT 1`).get();
        return 'drained-ok';
      });
      const closePromise = engine.closeAsync();
      assert.equal(await queuedWrite, 'drained-ok');
      await closePromise;
      await assert.rejects(
        () => engine.executeWriteImmediate((db) => db.prepare(`SELECT 1`).get()),
        /HTTP 503/
      );
    } finally {
      await engine.closeAsync().catch(() => {});
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('T6: Override Token HTTP 403 (No Session Logout), Printer SSRF Guard, Token Revocation & Local Timezone Report Bounds (BUG-07, NEW-05, NEW-07)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rube-p11-t6-'));
    const dbPath = path.join(tmpDir, 't6.db');
    const app = new RubePosInteractiveAppServer({
      dbPath,
      requireFirstRunWizard: false,
      enforceApiSessionAuth: true,
    });
    const { url } = await app.start(0, '127.0.0.1');

    try {
      const owner = await loginPin(url, '999999');
      const cashier = await loginPin(url, '111111');

      // 1. BUG-07: Invalid/expired X-Rube-Override-Token returns HTTP 403 (NEVER 401!) and Cashier session remains valid
      const badOverrideRes = await fetch(`${url}/api/pos/void`, {
        method: 'POST',
        headers: authHeaders(cashier.token, { 'X-Rube-Override-Token': 'bad.token.override' }),
        body: JSON.stringify({ salesOrderId: 'SO-NONEXISTENT', voidReason: 'Test override 403' }),
      });
      assert.equal(badOverrideRes.status, 403, 'Invalid override token must return HTTP 403, not 401');

      // Cashier's session token is still 100% valid
      const stillAuthed = await fetch(`${url}/api/pos/orders?outletId=OUTLET-HQ`, {
        headers: authHeaders(cashier.token),
      });
      assert.equal(stillAuthed.status, 200);

      // 2. NEW-07 #3: SSRF guard on POST /api/printer/config blocks loopback & link-local LAN_TCP_9100 targets
      for (const badHost of ['127.0.0.1', 'localhost', '169.254.169.254']) {
        const ssrfRes = await fetch(`${url}/api/printer/config`, {
          method: 'POST',
          headers: authHeaders(owner.token),
          body: JSON.stringify({
            mode: 'LAN_TCP_9100',
            tcpHost: badHost,
            tcpPort: 9100,
            windowsPrinterName: '',
            paperWidthMm: 80,
            autoKickDrawerOnCash: true,
          }),
        });
        assert.equal(ssrfRes.status, 400, `Printer SSRF guard must block ${badHost}`);
      }

      // 3. NEW-07 #4: Logout revokes token nonce and keeps it rejected
      const logoutRes = await fetch(`${url}/api/auth/logout`, {
        method: 'POST',
        headers: authHeaders(cashier.token),
      });
      assert.equal(logoutRes.status, 200);
      const afterLogout = await fetch(`${url}/api/pos/orders?outletId=OUTLET-HQ`, {
        headers: authHeaders(cashier.token),
      });
      assert.equal(afterLogout.status, 401);

      // 4. NEW-05: Local Timezone (UTC+07:00) Date Bounds for ABB & Margin Reports
      // Insert a completed order at 2026-12-02T18:30:00.000Z (= 2026-12-03 01:30:00 ICT)
      const shiftId = app.ipc.getActiveShift('OUTLET-HQ', 'POS-TERM-01')!.id;
      await app.engine.executeWriteImmediate((db) => {
        db.prepare(
          `INSERT INTO sales_orders (
             id, idempotency_key, receipt_number, abb_tax_invoice_no,
             outlet_id, terminal_id, shift_id, cashier_id, order_type, status,
             tax_mode, subtotal_satang, discount_satang, tax_satang, total_satang,
             total_cogs_micro_baht, created_at
           ) VALUES ('SO-TZ-NIGHT-1', 'IDEM-TZ-1', 'RCP-20261203-000099', 'ABB-20261203-000099',
             'OUTLET-HQ', 'POS-TERM-01', ?, 'USR-OWNER-01', 'TAKEAWAY', 'COMPLETED',
             'INCLUSIVE', 6500, 0, 425, 6500, 15000000, '2026-12-02T18:30:00.000Z')`
        ).run(shiftId);
        db.prepare(
          `INSERT INTO sales_order_items (
             id, sales_order_id, variant_id, quantity_milli, unit_price_satang,
             modifiers_total_satang, discount_satang, line_total_satang, line_cogs_micro_baht
           ) VALUES ('SOI-TZ-1', 'SO-TZ-NIGHT-1', 'VAR-CAFE-MILKTEA', 1000, 6500, 0, 0, 6500, 15000000)`
        ).run();
      });

      const dec2Rep = (await (
        await fetch(
          `${url}/api/reports?outletId=OUTLET-HQ&startDate=2026-12-02&endDate=2026-12-02`,
          { headers: authHeaders(owner.token) }
        )
      ).json()) as {
        abbReport: { invoices: Array<{ salesOrderId: string }> };
        marginReport: { lines: unknown[] };
      };
      assert.equal(
        dec2Rep.abbReport.invoices.some((i) => i.salesOrderId === 'SO-TZ-NIGHT-1'),
        false,
        '01:30 ICT order must NOT appear under Dec 2 local date'
      );

      const dec3Rep = (await (
        await fetch(
          `${url}/api/reports?outletId=OUTLET-HQ&startDate=2026-12-03&endDate=2026-12-03`,
          { headers: authHeaders(owner.token) }
        )
      ).json()) as {
        abbReport: { invoices: Array<{ salesOrderId: string }> };
        marginReport: { lines: Array<{ variantId: string }> };
      };
      assert.equal(
        dec3Rep.abbReport.invoices.some((i) => i.salesOrderId === 'SO-TZ-NIGHT-1'),
        true,
        '01:30 ICT order MUST appear under Dec 3 local date in ABB report'
      );
      assert.equal(
        dec3Rep.marginReport.lines.some((l) => l.variantId === 'VAR-CAFE-MILKTEA'),
        true,
        '01:30 ICT order MUST appear under Dec 3 local date in Margin report'
      );
    } finally {
      await app.stop();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
