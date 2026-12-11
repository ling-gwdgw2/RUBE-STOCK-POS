/**
 * RUBE-STOCK-POS v3.2 SQLite Domain Repository: ConstructionDocsArDomain
 *
 * Manages:
 * 1. Quotations (`quotations`, `quotation_items`: `QT-YYYYMMDD-XXXX` + 1-click conversion)
 * 2. Partial Delivery Notes (`delivery_orders`, `delivery_order_items`: `DN-YYYYMMDD-XXXX` + Yard Picking tickets)
 * 3. Accounts Receivable (`ar_invoices`, `ar_payments`, `ar_payment_legs`, `ar_payment_allocations`, `ar_billing_statements`:
 *    Deposit + Contractor Credit AR + Multi-Invoice Split Payments + WHT 3% + Immutable Reversals)
 * 4. Partial Returns & Credit Notes (`sales_returns`, `sales_return_items`: `CN-YYYYMMDD-XXXX` with
 *    exact BigInt Bill-Discount Proration, Restocking Fee, `RESELLABLE` vs `DAMAGED` double-entry stock, & Immutable Reversals)
 */

import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  formatDateInTimeZoneYyyyMmDd,
  getStoreTimeZone,
  roundMinorToCurrencyUnit,
} from '../../../../shared-contracts/src/currency.ts';
import { validateBotMiniQrTrailingTlvs } from '../../../../shared-contracts/src/lao-payment.ts';
import {
  type ArBillingStatementDto,
  type ArInvoiceDto,
  type ArPaymentAllocationInput,
  type ArPaymentDto,
  type ArPaymentLegInput,
  type CustomerPriceTier,
  type DeliveryOrderDto,
  type OrderLineRemainingDeliveryDto,
  type QuotationDto,
  type QuotationItemDto,
  type QuotationItemInput,
  type ReturnItemCondition,
  type SalesReturnDto,
  type SalesReturnItemDto,
  type SalesReturnItemInput,
  computeConstructionFinancialTotals,
  computeLineWeightGrams,
  computeProratedReturnRefund,
  convertSoldPackToBaseMilli,
} from '../../../../shared-contracts/src/construction.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  computeNewMovingAverageCost,
  roundDivBigInt,
  SCALE_MILLI,
  type TaxMode,
  toSafeFixedPointNumber,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';

const VALID_PRICE_TIERS = new Set<string>(['RETAIL', 'CONTRACTOR', 'WHOLESALE']);
const PRICE_TIER_RANK: Record<CustomerPriceTier, number> = {
  RETAIL: 0,
  CONTRACTOR: 1,
  WHOLESALE: 2,
};
const VALID_TAX_MODES = new Set<string>(['INCLUSIVE', 'EXCLUSIVE', 'NONE']);
const VALID_QUOTE_UPSERT_STATUSES = new Set<string>(['DRAFT', 'SENT', 'CANCELLED']);
const VALID_QUOTE_UPDATE_STATUSES = new Set<string>(['DRAFT', 'SENT', 'EXPIRED', 'CANCELLED']);
const VALID_DN_CREATE_STATUSES = new Set<string>(['PENDING_PICKING', 'DISPATCHED', 'DELIVERED']);
const VALID_DN_UPDATE_STATUSES = new Set<string>([
  'PENDING_PICKING',
  'DISPATCHED',
  'DELIVERED',
  'CANCELLED',
]);
const VALID_REFUND_METHODS = new Set<string>(['CASH', 'BANK_TRANSFER', 'AR_CREDIT_OFFSET']);
const ISO_YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Canonical transfer slip anti-fraud hash shared across POS Checkout (`payment_transactions`)
 * and AR Debt Collection (`ar_payment_legs`) so the same slip/reference cannot be replayed
 * across checkout and AR payments or across different payment methods.
 */
export function computeCanonicalTransferSlipHash(
  rawSlip: string,
  options: {
    countryCode: 'TH' | 'LA';
    bankCode?: string | undefined;
    allowManualNonBotRef?: boolean | undefined;
  }
): { bankCode: string; last4: string; hash: string } {
  const trimmed = rawSlip.trim();
  const botMatch = /^00(\d{2})00060000010103(\d{3})02(\d{2})([A-Za-z0-9_-]+)$/.exec(trimmed);
  if (botMatch) {
    const outerTlvLen = Number(botMatch[1]!);
    const bankCode = botMatch[2]!;
    const declaredLen = Number(botMatch[3]!);
    const tailPayload = botMatch[4]!;
    if (
      declaredLen < 8 ||
      declaredLen > 64 ||
      tailPayload.length < declaredLen ||
      outerTlvLen !== 21 + declaredLen
    ) {
      throw new Error('HTTP 422 Invalid BOT Slip Mini-QR TLV length');
    }
    const remainderAfterTag00 = tailPayload.slice(declaredLen);
    const trailingCheck = validateBotMiniQrTrailingTlvs(trimmed, remainderAfterTag00);
    if (!trailingCheck.valid) {
      throw new Error(`HTTP 422 ${trailingCheck.errorReason ?? 'Invalid BOT Slip Mini-QR trailing TLV/CRC16'}`);
    }
    const transRef = tailPayload.slice(0, declaredLen);
    const last4 = transRef.slice(-4);
    const hash = createHash('sha256').update(`${bankCode}:${transRef}`).digest('hex');
    return { bankCode, last4, hash };
  }

  if (options.countryCode === 'LA') {
    const bankCode =
      (options.bankCode || 'BCEL')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, '') || 'BCEL';
    const cleanedRef = trimmed.replace(/\s+/g, '').toUpperCase();
    if (cleanedRef.length < 4 || cleanedRef.length > 160) {
      throw new Error('HTTP 422 Invalid Lao bank transfer slip reference');
    }
    const last4 = cleanedRef.slice(-4);
    const hash = createHash('sha256').update(`LA:${bankCode}:${cleanedRef}`).digest('hex');
    return { bankCode, last4, hash };
  }

  if (options.allowManualNonBotRef) {
    const cleanedRef = trimmed.replace(/\s+/g, '').toUpperCase();
    if (cleanedRef.length < 4 || cleanedRef.length > 160) {
      throw new Error('HTTP 422 Invalid bank transfer slip reference');
    }
    const bankCode =
      (options.bankCode || 'BANK')
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_]/g, '') || 'BANK';
    const last4 = cleanedRef.slice(-4);
    const hash = createHash('sha256').update(`REF:${cleanedRef}`).digest('hex');
    return { bankCode, last4, hash };
  }

  throw new Error('HTTP 422 Invalid BOT Slip Mini-QR format');
}

/**
 * Exact BigInt bounded Largest-Remainder integer allocator.
 * Guarantees `sum(result) === total` and `0 <= result[i] <= caps[i]` for every slot,
 * optionally aligned to `stepMinor` (e.g., 100 minor = 1 whole Kip in LAK) when divisible.
 */
export function distributeBoundedIntegerShares(
  total: number,
  weights: ReadonlyArray<number>,
  caps: ReadonlyArray<number>,
  stepMinor = 1
): number[] {
  const n = weights.length;
  if (n === 0) return [];
  if (total <= 0) return new Array<number>(n).fill(0);

  let totalCap = 0;
  for (let i = 0; i < n; i += 1) {
    totalCap += Math.max(0, caps[i] ?? 0);
  }
  if (total > totalCap) {
    throw new Error(`HTTP 400 Total amount (${total}) exceeds combined allocation capacity (${totalCap})`);
  }

  let unit = 1;
  if (stepMinor > 1 && total % stepMinor === 0) {
    let alignedCap = 0;
    for (let i = 0; i < n; i += 1) {
      alignedCap += Math.floor(Math.max(0, caps[i] ?? 0) / stepMinor) * stepMinor;
    }
    if (alignedCap >= total) {
      unit = stepMinor;
    }
  }

  let remainingUnits = Math.floor(total / unit);
  const capUnits = caps.map((c) => Math.floor(Math.max(0, c) / unit));
  const allocated = new Array<number>(n).fill(0);

  while (remainingUnits > 0) {
    const openIndices: number[] = [];
    for (let i = 0; i < n; i += 1) {
      if (allocated[i]! < capUnits[i]!) {
        openIndices.push(i);
      }
    }
    if (openIndices.length === 0) break;

    let totalWeightBig = 0n;
    for (const idx of openIndices) {
      totalWeightBig += BigInt(Math.max(0, weights[idx] ?? 0));
    }
    const useUniform = totalWeightBig === 0n;
    const denom = useUniform ? BigInt(openIndices.length) : totalWeightBig;

    const remainders: Array<{ idx: number; rem: bigint; weight: number }> = [];
    let assignedThisPass = 0;

    for (const idx of openIndices) {
      const wBig = useUniform ? 1n : BigInt(Math.max(0, weights[idx] ?? 0));
      const num = BigInt(remainingUnits) * wBig;
      const floorVal = Number(num / denom);
      const rem = num % denom;
      const room = capUnits[idx]! - allocated[idx]!;
      const add = Math.min(floorVal, room);
      if (add > 0) {
        allocated[idx] = allocated[idx]! + add;
        assignedThisPass += add;
      }
      if (allocated[idx]! < capUnits[idx]!) {
        remainders.push({ idx, rem, weight: Math.max(0, weights[idx] ?? 0) });
      }
    }

    remainingUnits -= assignedThisPass;
    if (remainingUnits <= 0) break;

    if (assignedThisPass === 0 || remainders.length > 0) {
      remainders.sort((a, b) => {
        if (b.rem !== a.rem) return b.rem > a.rem ? 1 : -1;
        if (b.weight !== a.weight) return b.weight - a.weight;
        return a.idx - b.idx;
      });
      let gaveOne = false;
      for (const r of remainders) {
        if (remainingUnits <= 0) break;
        if (allocated[r.idx]! < capUnits[r.idx]!) {
          allocated[r.idx] = allocated[r.idx]! + 1;
          remainingUnits -= 1;
          gaveOne = true;
        }
      }
      if (!gaveOne) break;
    }
  }

  return allocated.map((u) => u * unit);
}

function nextSequentialDocNumberOnDb(
  db: DatabaseSync,
  table: string,
  column: string,
  prefix: string,
  dateYyyymmddCompact: string
): string {
  const cntRow = db.prepare(`SELECT COUNT(*) AS cnt FROM ${table}`).get() as { cnt: number };
  const checkStmt = db.prepare(`SELECT 1 FROM ${table} WHERE ${column} = ? LIMIT 1`);
  let seq = Number(cntRow.cnt) + 1;
  while (true) {
    const candidate = `${prefix}-${dateYyyymmddCompact}-${String(seq).padStart(4, '0')}`;
    if (!checkStmt.get(candidate)) {
      return candidate;
    }
    seq += 1;
  }
}

export class ConstructionDocsArDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  private getLocalDateCompactOnDb(db: DatabaseSync): { ymd: string; compact: string } {
    const fiscal = this.host.getFiscalConfigOnDb(db);
    const ymd = formatDateInTimeZoneYyyyMmDd(new Date(), getStoreTimeZone(fiscal.countryCode));
    return { ymd, compact: ymd.replace(/-/g, '') };
  }

  private requireActiveOpenShiftOnDb(
    db: DatabaseSync,
    outletId: string,
    terminalId: string,
    explicitShiftId?: string
  ): string {
    if (explicitShiftId?.trim()) {
      const sh = db
        .prepare(`SELECT id, status, outlet_id, terminal_id FROM pos_shifts WHERE id = ?`)
        .get(explicitShiftId.trim()) as
        | { id: string; status: string; outlet_id: string; terminal_id: string }
        | undefined;
      if (!sh) {
        throw new Error(`HTTP 404 Shift not found: ${explicitShiftId}`);
      }
      if (sh.outlet_id !== outletId || sh.terminal_id !== terminalId) {
        throw new Error(
          `HTTP 403 Forbidden: Shift ${sh.id} belongs to ${sh.outlet_id}/${sh.terminal_id}, not ${outletId}/${terminalId}`
        );
      }
      if (sh.status !== 'OPEN') {
        throw new Error(`HTTP 409 Shift ${sh.id} is already CLOSED`);
      }
      return sh.id;
    }
    const open = db
      .prepare(
        `SELECT id FROM pos_shifts
         WHERE outlet_id = ? AND terminal_id = ? AND status = 'OPEN'
         ORDER BY opened_at DESC LIMIT 1`
      )
      .get(outletId, terminalId) as { id?: string } | undefined;
    if (!open?.id) {
      throw new Error(
        `HTTP 409 No active OPEN shift found on outlet ${outletId} / terminal ${terminalId}`
      );
    }
    return open.id;
  }

  // --------------------------------------------------------------------------
  // 1. Quotations (`QT-YYYYMMDD-XXXX`)
  // --------------------------------------------------------------------------
  public getQuotationByIdOnDb(db: DatabaseSync, quotationId: string): QuotationDto | null {
    const row = db
      .prepare(
        `SELECT
           q.id, q.quote_number AS quoteNumber, q.outlet_id AS outletId,
           q.customer_id AS customerId, q.project_id AS projectId,
           q.customer_name_snapshot AS customerNameSnapshot,
           q.project_name_snapshot AS projectNameSnapshot,
           q.site_address AS siteAddress,
           q.price_tier_applied AS priceTierApplied,
           q.tax_mode AS taxMode,
           q.subtotal_satang AS subtotalSatang,
           q.discount_satang AS discountSatang,
           q.cutting_fee_total_satang AS cuttingFeeTotalSatang,
           q.delivery_fee_satang AS deliveryFeeSatang,
           q.delivery_fee_taxable AS deliveryFeeTaxable,
           q.tax_satang AS taxSatang,
           q.total_satang AS totalSatang,
           q.estimated_weight_grams AS estimatedWeightGrams,
           q.valid_until_iso AS validUntilIso,
           q.status,
           q.converted_sales_order_id AS convertedSalesOrderId,
           q.notes,
           q.created_by AS createdBy,
           q.created_at AS createdAt,
           q.updated_at AS updatedAt
         FROM quotations q
         WHERE q.id = ?`
      )
      .get(quotationId) as Record<string, unknown> | undefined;

    if (!row) return null;

    const itemRows = db
      .prepare(
        `SELECT
           qi.id, qi.quotation_id AS quotationId, qi.variant_id AS variantId,
           v.sku, i.name AS itemName, v.variant_name AS variantName,
           qi.uom_pack_id AS uomPackId, qi.sold_uom_name AS soldUomName,
           qi.sold_qty_milli AS soldQtyMilli,
           qi.conversion_factor_milli AS conversionFactorMilli,
           qi.base_qty_milli AS baseQtyMilli,
           qi.sold_unit_price_satang AS soldUnitPriceSatang,
           qi.cut_instructions AS cutInstructions,
           qi.cutting_fee_satang AS cuttingFeeSatang,
           qi.line_total_satang AS lineTotalSatang,
           qi.notes
         FROM quotation_items qi
         JOIN item_variants v ON v.id = qi.variant_id
         JOIN items i ON i.id = v.item_id
         WHERE qi.quotation_id = ?
         ORDER BY qi.rowid ASC`
      )
      .all(quotationId) as Array<Record<string, unknown>>;

    const items: QuotationItemDto[] = itemRows.map((ir) => ({
      id: String(ir.id),
      quotationId: String(ir.quotationId),
      variantId: String(ir.variantId),
      sku: String(ir.sku),
      itemName: String(ir.itemName),
      variantName: String(ir.variantName),
      uomPackId: ir.uomPackId === null || ir.uomPackId === undefined ? null : String(ir.uomPackId),
      soldUomName: String(ir.soldUomName),
      soldQtyMilli: Number(ir.soldQtyMilli),
      conversionFactorMilli: Number(ir.conversionFactorMilli),
      baseQtyMilli: Number(ir.baseQtyMilli),
      soldUnitPriceSatang: Number(ir.soldUnitPriceSatang),
      cutInstructions: String(ir.cutInstructions ?? ''),
      cuttingFeeSatang: Number(ir.cuttingFeeSatang ?? 0),
      lineTotalSatang: Number(ir.lineTotalSatang),
      notes: String(ir.notes ?? ''),
    }));

    return {
      id: String(row.id),
      quoteNumber: String(row.quoteNumber),
      outletId: String(row.outletId),
      customerId:
        row.customerId === null || row.customerId === undefined ? null : String(row.customerId),
      projectId:
        row.projectId === null || row.projectId === undefined ? null : String(row.projectId),
      customerNameSnapshot: String(row.customerNameSnapshot ?? ''),
      projectNameSnapshot: String(row.projectNameSnapshot ?? ''),
      siteAddress: String(row.siteAddress ?? ''),
      priceTierApplied: String(row.priceTierApplied) as CustomerPriceTier,
      taxMode: String(row.taxMode) as TaxMode,
      subtotalSatang: Number(row.subtotalSatang),
      discountSatang: Number(row.discountSatang),
      cuttingFeeTotalSatang: Number(row.cuttingFeeTotalSatang ?? 0),
      deliveryFeeSatang: Number(row.deliveryFeeSatang ?? 0),
      deliveryFeeTaxable: Number(row.deliveryFeeTaxable ?? 0) === 1,
      taxSatang: Number(row.taxSatang),
      totalSatang: Number(row.totalSatang),
      estimatedWeightGrams: Number(row.estimatedWeightGrams ?? 0),
      validUntilIso: String(row.validUntilIso),
      status: String(row.status) as QuotationDto['status'],
      convertedSalesOrderId:
        row.convertedSalesOrderId === null || row.convertedSalesOrderId === undefined
          ? null
          : String(row.convertedSalesOrderId),
      notes: String(row.notes ?? ''),
      createdBy: String(row.createdBy),
      createdAt: String(row.createdAt),
      updatedAt: String(row.updatedAt),
      items,
    };
  }

  public getQuotationById(quotationId: string): QuotationDto | null {
    return this.host.executeRead((db) => this.getQuotationByIdOnDb(db, quotationId));
  }

  public listQuotations(outletId = 'OUTLET-HQ', limit = 50): QuotationDto[] {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const ids = db
        .prepare(
          `SELECT id FROM quotations WHERE outlet_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(outletId, clamped) as Array<{ id: string }>;
      return ids
        .map((r) => this.getQuotationByIdOnDb(db, r.id))
        .filter((q): q is QuotationDto => q !== null);
    });
  }

  public async upsertQuotation(input: {
    id?: string | undefined;
    outletId?: string | undefined;
    customerId?: string | null | undefined;
    projectId?: string | null | undefined;
    customerNameOverride?: string | undefined;
    siteAddress?: string | undefined;
    priceTier?: CustomerPriceTier | undefined;
    taxMode?: TaxMode | undefined;
    discountSatang?: number | undefined;
    deliveryFeeSatang?: number | undefined;
    deliveryFeeTaxable?: boolean | undefined;
    validDays?: number | undefined;
    validUntilIso?: string | undefined;
    status?: 'DRAFT' | 'SENT' | 'CANCELLED' | undefined;
    notes?: string | undefined;
    createdByUserId: string;
    authorizedByManagerId?: string | undefined;
    enforceCashierQuotationPolicy?: boolean | undefined;
    items: ReadonlyArray<QuotationItemInput>;
  }): Promise<QuotationDto> {
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new Error('HTTP 400 Quotation must contain at least 1 item');
    }
    if (input.priceTier !== undefined && !VALID_PRICE_TIERS.has(String(input.priceTier))) {
      throw new Error(`HTTP 400 Invalid quotation priceTier: ${String(input.priceTier)}`);
    }
    if (input.taxMode !== undefined && !VALID_TAX_MODES.has(String(input.taxMode))) {
      throw new Error(`HTTP 400 Invalid quotation taxMode: ${String(input.taxMode)}`);
    }
    if (input.status !== undefined && !VALID_QUOTE_UPSERT_STATUSES.has(String(input.status))) {
      throw new Error(`HTTP 400 Invalid quotation status: ${String(input.status)}`);
    }
    if (input.validDays !== undefined) {
      const vd = assertPositiveSafeInt(input.validDays, 'validDays');
      if (vd > 3650) {
        throw new Error('HTTP 400 validDays must be <= 3650');
      }
    }
    if (input.validUntilIso !== undefined && input.validUntilIso.trim() !== '') {
      if (!ISO_YMD_REGEX.test(input.validUntilIso.trim())) {
        throw new Error(`HTTP 400 validUntilIso must be YYYY-MM-DD: ${input.validUntilIso}`);
      }
    }

    const outletId = input.outletId?.trim() || 'OUTLET-HQ';
    const discountSatang = assertNonNegativeSafeInt(input.discountSatang ?? 0, 'discountSatang');
    const deliveryFeeSatang = assertNonNegativeSafeInt(
      input.deliveryFeeSatang ?? 0,
      'deliveryFeeSatang'
    );
    const deliveryFeeTaxable = Boolean(input.deliveryFeeTaxable);

    return this.host.executeWriteImmediate((db) => {
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const taxMode = input.taxMode ?? fiscal.defaultTaxMode;
      const customerIdTrimmed = input.customerId?.trim() || '';
      const projectIdTrimmed = input.projectId?.trim() || '';
      if (projectIdTrimmed && !customerIdTrimmed) {
        throw new Error('HTTP 400 Project requires a customerId on quotation');
      }
      const customer = customerIdTrimmed
        ? this.host.constructionCatalogDomain.getCustomerByIdOnDb(db, customerIdTrimmed)
        : null;
      if (customerIdTrimmed && !customer) {
        throw new Error(`HTTP 404 Customer not found: ${customerIdTrimmed}`);
      }
      if (customer && !customer.active) {
        throw new Error(`HTTP 409 Customer ${customer.name} is inactive`);
      }
      const project = projectIdTrimmed
        ? this.host.constructionCatalogDomain.getCustomerProjectByIdOnDb(db, projectIdTrimmed)
        : null;
      if (projectIdTrimmed && !project) {
        throw new Error(`HTTP 404 Customer project not found: ${projectIdTrimmed}`);
      }
      if (project && !project.active) {
        throw new Error(`HTTP 409 Project ${project.projectName} is inactive`);
      }
      if (project && customer && project.customerId !== customer.id) {
        throw new Error(
          `HTTP 400 Project ${project.id} does not belong to customer ${customer.id}`
        );
      }

      const customerBaseTier: CustomerPriceTier = customer?.priceTier ?? 'RETAIL';
      const priceTierApplied: CustomerPriceTier = input.priceTier ?? customerBaseTier;
      const enforceCashierPolicy =
        Boolean(input.enforceCashierQuotationPolicy) && !input.authorizedByManagerId;

      if (enforceCashierPolicy && PRICE_TIER_RANK[priceTierApplied] > PRICE_TIER_RANK[customerBaseTier]) {
        throw new Error(
          `HTTP 403 Forbidden: แคชเชียร์ไม่สามารถปรับระดับราคาใบเสนอราคาเป็น ${priceTierApplied} สูงกว่าสิทธิ์ลูกค้า (${customerBaseTier}) โดยไม่มี PIN ผู้จัดการ`
        );
      }

      let merchandiseAndCutSubtotalSatang = 0;
      let cuttingFeeTotalSatang = 0;
      let estimatedWeightGrams = 0;

      const preparedItems: Array<{
        variantId: string;
        uomPackId: string | null;
        soldUomName: string;
        soldQtyMilli: number;
        conversionFactorMilli: number;
        baseQtyMilli: number;
        soldUnitPriceSatang: number;
        cutInstructions: string;
        cuttingFeeSatang: number;
        lineTotalSatang: number;
        notes: string;
      }> = [];

      for (const line of input.items) {
        const vRow = db
          .prepare(
            `SELECT v.id, v.price_satang AS priceSatang, i.unit_name AS unitName
             FROM item_variants v JOIN items i ON i.id = v.item_id
             WHERE v.id = ? AND v.active = 1 AND i.active = 1`
          )
          .get(line.variantId) as
          | { id: string; priceSatang: number; unitName: string }
          | undefined;
        if (!vRow) {
          throw new Error(`HTTP 404 Active variant not found: ${line.variantId}`);
        }
        const resolved = this.host.constructionCatalogDomain.resolveAuthoritativeConstructionLineOnDb(
          db,
          {
            outletId,
            variantId: vRow.id,
            baseVariantUnitName: vRow.unitName,
            baseVariantPriceSatang: Number(vRow.priceSatang),
            uomPackId: line.uomPackId,
            soldQtyMilli: line.soldQtyMilli,
            effectivePriceTier: priceTierApplied,
          }
        );

        const soldUnitPriceSatang =
          line.soldUnitPriceSatang !== undefined
            ? assertNonNegativeSafeInt(line.soldUnitPriceSatang, 'items[].soldUnitPriceSatang')
            : resolved.authoritativeSoldUnitPriceSatang;
        if (
          enforceCashierPolicy &&
          soldUnitPriceSatang < resolved.authoritativeSoldUnitPriceSatang
        ) {
          throw new Error(
            `HTTP 403 Forbidden: แคชเชียร์ไม่สามารถลดราคาต่อหน่วยใบเสนอราคาต่ำกว่าราคาตั้งขาย (${resolved.authoritativeSoldUnitPriceSatang}) โดยไม่มี PIN ผู้จัดการ`
          );
        }
        const cuttingFeeSatang = assertNonNegativeSafeInt(
          line.cuttingFeeSatang ?? 0,
          'items[].cuttingFeeSatang'
        );

        const baseMerchSatang = toSafeFixedPointNumber(
          roundDivBigInt(BigInt(line.soldQtyMilli) * BigInt(soldUnitPriceSatang), SCALE_MILLI)
        );
        const lineTotalSatang = baseMerchSatang + cuttingFeeSatang;
        merchandiseAndCutSubtotalSatang += lineTotalSatang;
        cuttingFeeTotalSatang += cuttingFeeSatang;
        estimatedWeightGrams += computeLineWeightGrams(
          resolved.baseQtyMilli,
          resolved.spec?.weightGramsPerBaseUnit ?? 0
        );

        preparedItems.push({
          variantId: vRow.id,
          uomPackId: resolved.uomPack?.id ?? null,
          soldUomName: line.soldUomName?.trim() || resolved.soldUomName,
          soldQtyMilli: line.soldQtyMilli,
          conversionFactorMilli: resolved.conversionFactorMilli,
          baseQtyMilli: resolved.baseQtyMilli,
          soldUnitPriceSatang,
          cutInstructions: line.cutInstructions?.trim() ?? '',
          cuttingFeeSatang,
          lineTotalSatang,
          notes: line.notes?.trim() ?? '',
        });
      }

      if (enforceCashierPolicy && discountSatang > 0) {
        const maxCashierDiscountSatang = toSafeFixedPointNumber(
          roundDivBigInt(BigInt(merchandiseAndCutSubtotalSatang) * 1000n, 10_000n)
        );
        if (discountSatang > maxCashierDiscountSatang) {
          throw new Error(
            'HTTP 403 Forbidden: ส่วนลดท้ายใบเสนอราคาเกิน 10% ต้องได้รับการอนุมัติจากผู้จัดการ (Manager PIN)'
          );
        }
      }

      const fin = computeConstructionFinancialTotals({
        merchandiseAndCutSubtotalSatang,
        discountSatang,
        deliveryFeeSatang,
        deliveryFeeTaxable,
        vatRateBps: fiscal.vatRateBps,
        taxMode,
        currencyCode: fiscal.currencyCode,
        applyCashRounding: false,
      });

      const { compact } = this.getLocalDateCompactOnDb(db);
      const existingQuote = input.id?.trim() ? this.getQuotationByIdOnDb(db, input.id.trim()) : null;
      if (existingQuote && existingQuote.outletId !== outletId) {
        throw new Error(`HTTP 403 Forbidden: Quotation ${existingQuote.quoteNumber} belongs to another outlet`);
      }
      if (existingQuote && existingQuote.status === 'CONVERTED') {
        throw new Error(`HTTP 409 Quotation ${existingQuote.quoteNumber} has already been converted`);
      }

      const quotationId = existingQuote?.id ?? `QT-${randomUUID()}`;
      const quoteNumber =
        existingQuote?.quoteNumber ??
        nextSequentialDocNumberOnDb(db, 'quotations', 'quote_number', 'QT', compact);
      const validDays = Math.max(1, input.validDays ?? 15);
      const validUntilIso =
        input.validUntilIso?.trim() ||
        formatDateInTimeZoneYyyyMmDd(
          new Date(Date.now() + validDays * 86_400_000),
          getStoreTimeZone(fiscal.countryCode)
        );

      const siteAddress =
        input.siteAddress?.trim() ||
        project?.siteAddress ||
        customer?.defaultSiteAddress ||
        '';
      const customerNameSnapshot =
        input.customerNameOverride?.trim() || customer?.name || '';
      const projectNameSnapshot = project?.projectName ?? '';

      db.prepare(
        `INSERT INTO quotations (
           id, quote_number, outlet_id, customer_id, project_id,
           customer_name_snapshot, project_name_snapshot, site_address,
           price_tier_applied, tax_mode, subtotal_satang, discount_satang,
           cutting_fee_total_satang, delivery_fee_satang, delivery_fee_taxable,
           tax_satang, total_satang, estimated_weight_grams, valid_until_iso,
           status, notes, created_by, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
         ON CONFLICT(id) DO UPDATE SET
           customer_id = excluded.customer_id,
           project_id = excluded.project_id,
           customer_name_snapshot = excluded.customer_name_snapshot,
           project_name_snapshot = excluded.project_name_snapshot,
           site_address = excluded.site_address,
           price_tier_applied = excluded.price_tier_applied,
           tax_mode = excluded.tax_mode,
           subtotal_satang = excluded.subtotal_satang,
           discount_satang = excluded.discount_satang,
           cutting_fee_total_satang = excluded.cutting_fee_total_satang,
           delivery_fee_satang = excluded.delivery_fee_satang,
           delivery_fee_taxable = excluded.delivery_fee_taxable,
           tax_satang = excluded.tax_satang,
           total_satang = excluded.total_satang,
           estimated_weight_grams = excluded.estimated_weight_grams,
           valid_until_iso = excluded.valid_until_iso,
           status = excluded.status,
           notes = excluded.notes,
           updated_at = excluded.updated_at`
      ).run(
        quotationId,
        quoteNumber,
        outletId,
        customer?.id ?? null,
        project?.id ?? null,
        customerNameSnapshot,
        projectNameSnapshot,
        siteAddress,
        priceTierApplied,
        taxMode,
        fin.subtotalSatang,
        fin.effectiveDiscountSatang,
        cuttingFeeTotalSatang,
        deliveryFeeSatang,
        deliveryFeeTaxable ? 1 : 0,
        fin.taxSatang,
        fin.totalSatang,
        estimatedWeightGrams,
        validUntilIso,
        input.status ?? existingQuote?.status ?? 'DRAFT',
        input.notes?.trim() ?? '',
        input.createdByUserId
      );

      db.prepare(`DELETE FROM quotation_items WHERE quotation_id = ?`).run(quotationId);
      const insertItem = db.prepare(
        `INSERT INTO quotation_items (
           id, quotation_id, variant_id, uom_pack_id, sold_uom_name,
           sold_qty_milli, conversion_factor_milli, base_qty_milli,
           sold_unit_price_satang, cut_instructions, cutting_fee_satang,
           line_total_satang, notes
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const pi of preparedItems) {
        insertItem.run(
          `QTI-${randomUUID()}`,
          quotationId,
          pi.variantId,
          pi.uomPackId,
          pi.soldUomName,
          pi.soldQtyMilli,
          pi.conversionFactorMilli,
          pi.baseQtyMilli,
          pi.soldUnitPriceSatang,
          pi.cutInstructions,
          pi.cuttingFeeSatang,
          pi.lineTotalSatang,
          pi.notes
        );
      }

      return this.getQuotationByIdOnDb(db, quotationId)!;
    });
  }

  public async updateQuotationStatus(
    quotationId: string,
    status: 'DRAFT' | 'SENT' | 'EXPIRED' | 'CANCELLED',
    outletId?: string
  ): Promise<QuotationDto> {
    if (!VALID_QUOTE_UPDATE_STATUSES.has(String(status))) {
      throw new Error(`HTTP 400 Invalid quotation status: ${String(status)}`);
    }
    return this.host.executeWriteImmediate((db) => {
      const q = this.getQuotationByIdOnDb(db, quotationId.trim());
      if (!q) {
        throw new Error(`HTTP 404 Quotation not found: ${quotationId}`);
      }
      if (outletId?.trim() && q.outletId !== outletId.trim()) {
        throw new Error(`HTTP 403 Forbidden: Quotation ${q.quoteNumber} belongs to another outlet`);
      }
      if (q.status === 'CONVERTED') {
        throw new Error(`HTTP 409 Cannot change status of CONVERTED quotation ${q.quoteNumber}`);
      }
      db.prepare(
        `UPDATE quotations SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = ?`
      ).run(status, q.id);
      return this.getQuotationByIdOnDb(db, q.id)!;
    });
  }

  // --------------------------------------------------------------------------
  // 2. Partial Deliveries (`DN-YYYYMMDD-XXXX`) & Yard Picking Queue
  // --------------------------------------------------------------------------
  public listOrderRemainingDeliveriesOnDb(
    db: DatabaseSync,
    outletId: string,
    salesOrderId?: string
  ): OrderLineRemainingDeliveryDto[] {
    const rows = db
      .prepare(
        `SELECT
           soi.id AS salesOrderItemId,
           so.id AS salesOrderId,
           so.receipt_number AS receiptNumber,
           COALESCE(cm.customer_name_snapshot, '') AS customerName,
           COALESCE(cm.project_name_snapshot, '') AS projectName,
           COALESCE(cm.site_address, '') AS siteAddress,
           soi.variant_id AS variantId,
           v.sku,
           i.name AS itemName,
           v.variant_name AS variantName,
           COALESCE(um.sold_uom_name, i.unit_name) AS soldUomName,
           COALESCE(um.conversion_factor_milli, 1000) AS conversionFactorMilli,
           COALESCE(um.sold_qty_milli, soi.quantity_milli) AS orderedSoldQtyMilli,
           soi.quantity_milli AS orderedBaseQtyMilli,
           COALESCE(um.cut_instructions, '') AS cutInstructions,
           COALESCE(um.bin_location_snapshot, cs.bin_location, '') AS binLocation,
           COALESCE((
             SELECT SUM(CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_sold_qty_milli ELSE sri.returned_sold_qty_milli END)
             FROM sales_return_items sri
             JOIN sales_returns sr ON sr.id = sri.sales_return_id
             WHERE sri.sales_order_item_id = soi.id
           ), 0) AS returnedSoldQtyMilli,
           COALESCE((
             SELECT SUM(doi.delivered_sold_qty_milli)
             FROM delivery_order_items doi
             JOIN delivery_orders dord ON dord.id = doi.delivery_order_id
             WHERE doi.sales_order_item_id = soi.id
               AND dord.status != 'CANCELLED'
           ), 0) AS deliveredSoldQtyMilli
         FROM sales_order_items soi
         JOIN sales_orders so ON so.id = soi.sales_order_id
         JOIN item_variants v ON v.id = soi.variant_id
         JOIN items i ON i.id = v.item_id
         LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
         LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
         LEFT JOIN variant_construction_specs cs ON cs.variant_id = v.id
         WHERE so.outlet_id = ?
           AND so.status = 'COMPLETED'
           AND (? IS NULL OR so.id = ?)
         ORDER BY so.created_at DESC, soi.rowid ASC`
      )
      .all(outletId, salesOrderId ?? null, salesOrderId ?? null) as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const orderedSold = Number(r.orderedSoldQtyMilli);
      const returnedSold = Math.max(0, Number(r.returnedSoldQtyMilli));
      const deliveredSold = Math.max(0, Number(r.deliveredSoldQtyMilli));
      const factor = Number(r.conversionFactorMilli || 1_000);
      const remainingSold = Math.max(0, orderedSold - returnedSold - deliveredSold);
      const remainingBase =
        remainingSold > 0 ? convertSoldPackToBaseMilli(remainingSold, factor) : 0;

      return {
        salesOrderItemId: String(r.salesOrderItemId),
        salesOrderId: String(r.salesOrderId),
        receiptNumber: String(r.receiptNumber),
        customerName: String(r.customerName ?? ''),
        projectName: String(r.projectName ?? ''),
        siteAddress: String(r.siteAddress ?? ''),
        variantId: String(r.variantId),
        sku: String(r.sku),
        itemName: String(r.itemName),
        variantName: String(r.variantName),
        soldUomName: String(r.soldUomName),
        conversionFactorMilli: factor,
        orderedSoldQtyMilli: orderedSold,
        returnedSoldQtyMilli: returnedSold,
        deliveredSoldQtyMilli: deliveredSold,
        remainingSoldQtyMilli: remainingSold,
        remainingBaseQtyMilli: remainingBase,
        cutInstructions: String(r.cutInstructions ?? ''),
        binLocation: String(r.binLocation ?? ''),
      };
    });
  }

  public listOrderRemainingDeliveries(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): OrderLineRemainingDeliveryDto[] {
    return this.host.executeRead((db) =>
      this.listOrderRemainingDeliveriesOnDb(db, outletId, salesOrderId)
    );
  }

  public getDeliveryOrderByIdOnDb(
    db: DatabaseSync,
    deliveryOrderId: string
  ): DeliveryOrderDto | null {
    const row = db
      .prepare(
        `SELECT
           d.id, d.delivery_number AS deliveryNumber, d.sales_order_id AS salesOrderId,
           so.receipt_number AS receiptNumber, d.outlet_id AS outletId,
           d.customer_id AS customerId, COALESCE(c.name, cm.customer_name_snapshot, '') AS customerName,
           d.project_id AS projectId, COALESCE(p.project_name, cm.project_name_snapshot, '') AS projectName,
           d.trip_sequence AS tripSequence, d.site_address AS siteAddress,
           d.driver_or_plate AS driverOrPlate, d.receiver_name AS receiverName,
           d.trip_weight_grams AS tripWeightGrams, d.status,
           d.linked_yard_ticket_id AS linkedYardTicketId, d.notes,
           d.created_by AS createdBy, d.created_at AS createdAt, d.delivered_at AS deliveredAt
         FROM delivery_orders d
         JOIN sales_orders so ON so.id = d.sales_order_id
         LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
         LEFT JOIN customers c ON c.id = d.customer_id
         LEFT JOIN customer_projects p ON p.id = d.project_id
         WHERE d.id = ?`
      )
      .get(deliveryOrderId) as Record<string, unknown> | undefined;
    if (!row) return null;

    const itemRows = db
      .prepare(
        `SELECT
           doi.id, doi.delivery_order_id AS deliveryOrderId,
           doi.sales_order_item_id AS salesOrderItemId, doi.variant_id AS variantId,
           v.sku, i.name AS itemName, v.variant_name AS variantName,
           doi.sold_uom_name AS soldUomName,
           doi.delivered_sold_qty_milli AS deliveredSoldQtyMilli,
           doi.delivered_base_qty_milli AS deliveredBaseQtyMilli,
           doi.cut_instructions_snapshot AS cutInstructionsSnapshot,
           doi.bin_location_snapshot AS binLocationSnapshot
         FROM delivery_order_items doi
         JOIN item_variants v ON v.id = doi.variant_id
         JOIN items i ON i.id = v.item_id
         WHERE doi.delivery_order_id = ?
         ORDER BY doi.rowid ASC`
      )
      .all(deliveryOrderId) as Array<Record<string, unknown>>;

    return {
      id: String(row.id),
      deliveryNumber: String(row.deliveryNumber),
      salesOrderId: String(row.salesOrderId),
      receiptNumber: String(row.receiptNumber),
      outletId: String(row.outletId),
      customerId:
        row.customerId === null || row.customerId === undefined ? null : String(row.customerId),
      customerName: String(row.customerName ?? ''),
      projectId:
        row.projectId === null || row.projectId === undefined ? null : String(row.projectId),
      projectName: String(row.projectName ?? ''),
      tripSequence: Number(row.tripSequence),
      siteAddress: String(row.siteAddress ?? ''),
      driverOrPlate: String(row.driverOrPlate ?? ''),
      receiverName: String(row.receiverName ?? ''),
      tripWeightGrams: Number(row.tripWeightGrams ?? 0),
      status: String(row.status) as DeliveryOrderDto['status'],
      linkedYardTicketId:
        row.linkedYardTicketId === null || row.linkedYardTicketId === undefined
          ? null
          : String(row.linkedYardTicketId),
      notes: String(row.notes ?? ''),
      createdBy: String(row.createdBy),
      createdAt: String(row.createdAt),
      deliveredAt:
        row.deliveredAt === null || row.deliveredAt === undefined ? null : String(row.deliveredAt),
      items: itemRows.map((ir) => ({
        id: String(ir.id),
        deliveryOrderId: String(ir.deliveryOrderId),
        salesOrderItemId: String(ir.salesOrderItemId),
        variantId: String(ir.variantId),
        sku: String(ir.sku),
        itemName: String(ir.itemName),
        variantName: String(ir.variantName),
        soldUomName: String(ir.soldUomName),
        deliveredSoldQtyMilli: Number(ir.deliveredSoldQtyMilli),
        deliveredBaseQtyMilli: Number(ir.deliveredBaseQtyMilli),
        cutInstructionsSnapshot: String(ir.cutInstructionsSnapshot ?? ''),
        binLocationSnapshot: String(ir.binLocationSnapshot ?? ''),
      })),
    };
  }

  public getDeliveryOrderById(deliveryOrderId: string): DeliveryOrderDto | null {
    return this.host.executeRead((db) => this.getDeliveryOrderByIdOnDb(db, deliveryOrderId));
  }

  public listDeliveryOrders(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string,
    limit = 50
  ): DeliveryOrderDto[] {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const ids = db
        .prepare(
          `SELECT id FROM delivery_orders
           WHERE outlet_id = ? AND (? IS NULL OR sales_order_id = ?)
           ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(outletId, salesOrderId ?? null, salesOrderId ?? null, clamped) as Array<{ id: string }>;
      return ids
        .map((r) => this.getDeliveryOrderByIdOnDb(db, r.id))
        .filter((d): d is DeliveryOrderDto => d !== null);
    });
  }

  public createPartialDeliveryOnDb(
    db: DatabaseSync,
    input: {
      salesOrderId: string;
      outletId?: string | undefined;
      idempotencyKey?: string | undefined;
      siteAddress?: string | undefined;
      driverOrPlate?: string | undefined;
      receiverName?: string | undefined;
      status?: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | undefined;
      enqueueYardPicking?: boolean | undefined;
      notes?: string | undefined;
      createdByUserId: string;
      items: ReadonlyArray<{
        salesOrderItemId: string;
        deliveredSoldQtyMilli: number;
      }>;
    }
  ): DeliveryOrderDto {
    const cleanIdem = input.idempotencyKey?.trim() || null;
    if (cleanIdem) {
      const existingByIdem = db
        .prepare(`SELECT id, sales_order_id AS salesOrderId, outlet_id AS outletId FROM delivery_orders WHERE idempotency_key = ?`)
        .get(cleanIdem) as { id?: string; salesOrderId?: string; outletId?: string } | undefined;
      if (existingByIdem?.id) {
        if (input.outletId?.trim() && existingByIdem.outletId !== input.outletId.trim()) {
          throw new Error('HTTP 403 Forbidden: Idempotency key belongs to another outlet');
        }
        return this.getDeliveryOrderByIdOnDb(db, existingByIdem.id)!;
      }
    }

    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new Error('HTTP 400 Delivery order must contain at least 1 item');
    }
    if (input.status !== undefined && !VALID_DN_CREATE_STATUSES.has(String(input.status))) {
      throw new Error(`HTTP 400 Invalid delivery order status: ${String(input.status)}`);
    }
    const orderRow = db
      .prepare(
        `SELECT so.id, so.outlet_id AS outletId, so.status, so.receipt_number AS receiptNumber,
                cm.customer_id AS customerId, cm.project_id AS projectId,
                cm.site_address AS siteAddress, cm.truck_driver_note AS truckDriverNote,
                cm.customer_name_snapshot AS customerName
         FROM sales_orders so
         LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
         WHERE so.id = ?`
      )
      .get(input.salesOrderId) as Record<string, unknown> | undefined;
    if (!orderRow) {
      throw new Error(`HTTP 404 Sales order not found: ${input.salesOrderId}`);
    }
    if (input.outletId?.trim() && String(orderRow.outletId) !== input.outletId.trim()) {
      throw new Error('HTTP 403 Forbidden: Sales order belongs to another outlet');
    }
    if (String(orderRow.status) !== 'COMPLETED') {
      throw new Error(
        `HTTP 409 Cannot create delivery order for sales order with status '${String(orderRow.status)}'`
      );
    }

    const outletId = String(orderRow.outletId);
    const remainingList = this.listOrderRemainingDeliveriesOnDb(db, outletId, input.salesOrderId);
    const remByItemId = new Map(remainingList.map((r) => [r.salesOrderItemId, r]));
    const requestedCumulativeByItemId = new Map<string, number>();

    let tripWeightGrams = 0;
    const preparedLines: Array<{
      rem: OrderLineRemainingDeliveryDto;
      deliveredSoldQtyMilli: number;
      deliveredBaseQtyMilli: number;
      yardStation: string;
    }> = [];

    for (const reqItem of input.items) {
      const qtySold = assertPositiveSafeInt(
        reqItem.deliveredSoldQtyMilli,
        'items[].deliveredSoldQtyMilli'
      );
      const rem = remByItemId.get(reqItem.salesOrderItemId);
      if (!rem) {
        throw new Error(
          `HTTP 404 Sales order item '${reqItem.salesOrderItemId}' not found on order ${input.salesOrderId}`
        );
      }
      const nextCumulative = (requestedCumulativeByItemId.get(reqItem.salesOrderItemId) ?? 0) + qtySold;
      if (nextCumulative > rem.remainingSoldQtyMilli) {
        throw new Error(
          `HTTP 409 Delivery quantity (${nextCumulative}) exceeds remaining undelivered quantity (${rem.remainingSoldQtyMilli}) for '${rem.itemName}'`
        );
      }
      requestedCumulativeByItemId.set(reqItem.salesOrderItemId, nextCumulative);
      const deliveredBaseQtyMilli = convertSoldPackToBaseMilli(qtySold, rem.conversionFactorMilli);
      const spec = this.host.constructionCatalogDomain.getVariantConstructionSpecOnDb(
        db,
        rem.variantId
      );
      tripWeightGrams += computeLineWeightGrams(
        deliveredBaseQtyMilli,
        spec?.weightGramsPerBaseUnit ?? 0
      );

      preparedLines.push({
        rem,
        deliveredSoldQtyMilli: qtySold,
        deliveredBaseQtyMilli,
        yardStation:
          spec?.yardStation && spec.yardStation !== 'NONE'
            ? `YARD_${spec.yardStation}`
            : 'YARD_MAIN',
      });
    }

    const tripSeqRow = db
      .prepare(`SELECT COALESCE(MAX(trip_sequence), 0) AS maxSeq FROM delivery_orders WHERE sales_order_id = ?`)
      .get(input.salesOrderId) as { maxSeq: number };
    const tripSequence = Number(tripSeqRow.maxSeq) + 1;
    const { compact } = this.getLocalDateCompactOnDb(db);
    const deliveryId = `DN-${randomUUID()}`;
    const deliveryNumber = nextSequentialDocNumberOnDb(
      db,
      'delivery_orders',
      'delivery_number',
      'DN',
      compact
    );
    const status =
      input.status ?? (input.enqueueYardPicking ? 'PENDING_PICKING' : 'DISPATCHED');
    const deliveredAt = status === 'DELIVERED' ? new Date().toISOString() : null;
    const siteAddress = input.siteAddress?.trim() || String(orderRow.siteAddress ?? '');
    const driverOrPlate = input.driverOrPlate?.trim() || String(orderRow.truckDriverNote ?? '');

    let linkedYardTicketId: string | null = null;
    if (input.enqueueYardPicking) {
      // Split Yard Picking tickets per distinct yard station so every yard zone gets its own picking ticket!
      const linesByStation = new Map<string, typeof preparedLines>();
      for (const pl of preparedLines) {
        const list = linesByStation.get(pl.yardStation);
        if (list) list.push(pl);
        else linesByStation.set(pl.yardStation, [pl]);
      }

      const baseLabel =
        driverOrPlate || String(orderRow.customerName ?? '').slice(0, 18);
      const queueLabel = baseLabel ? `${baseLabel} · ${deliveryNumber}` : deliveryNumber;

      const insertKo = db.prepare(
        `INSERT INTO kitchen_orders (id, sales_order_id, outlet_id, station, queue_number, status)
         VALUES (?, ?, ?, ?, ?, 'QUEUED')`
      );
      const insertKoItem = db.prepare(
        `INSERT INTO kitchen_order_items (
           id, kitchen_order_id, sales_order_item_id, item_summary_text,
           modifiers_summary_text, quantity_milli, status
         ) VALUES (?, ?, ?, ?, ?, ?, 'PENDING')`
      );

      for (const [station, stationLines] of linesByStation.entries()) {
        const koId = `KO-YARD-${randomUUID()}`;
        insertKo.run(koId, input.salesOrderId, outletId, station, queueLabel);
        if (!linkedYardTicketId) {
          linkedYardTicketId = koId;
        }
        for (const pl of stationLines) {
          const metaParts: string[] = [`หน่วย: ${pl.rem.soldUomName}`];
          if (pl.rem.binLocation) metaParts.push(`ช่องเก็บ: ${pl.rem.binLocation}`);
          if (pl.rem.cutInstructions) metaParts.push(`สั่งตัด: ${pl.rem.cutInstructions}`);
          insertKoItem.run(
            `KOI-${randomUUID()}`,
            koId,
            pl.rem.salesOrderItemId,
            pl.rem.itemName,
            metaParts.join(' · '),
            pl.deliveredSoldQtyMilli
          );
        }
      }
    }

    db.prepare(
      `INSERT INTO delivery_orders (
         id, delivery_number, sales_order_id, outlet_id, customer_id, project_id,
         trip_sequence, site_address, driver_or_plate, receiver_name,
         trip_weight_grams, status, linked_yard_ticket_id, notes, created_by, delivered_at,
         idempotency_key
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      deliveryId,
      deliveryNumber,
      input.salesOrderId,
      outletId,
      orderRow.customerId === null || orderRow.customerId === undefined
        ? null
        : String(orderRow.customerId),
      orderRow.projectId === null || orderRow.projectId === undefined
        ? null
        : String(orderRow.projectId),
      tripSequence,
      siteAddress,
      driverOrPlate,
      input.receiverName?.trim() ?? '',
      tripWeightGrams,
      status,
      linkedYardTicketId,
      input.notes?.trim() ?? '',
      input.createdByUserId,
      deliveredAt,
      cleanIdem
    );

    const insertDoi = db.prepare(
      `INSERT INTO delivery_order_items (
         id, delivery_order_id, sales_order_item_id, variant_id,
         sold_uom_name, delivered_sold_qty_milli, delivered_base_qty_milli,
         cut_instructions_snapshot, bin_location_snapshot
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const pl of preparedLines) {
      insertDoi.run(
        `DOI-${randomUUID()}`,
        deliveryId,
        pl.rem.salesOrderItemId,
        pl.rem.variantId,
        pl.rem.soldUomName,
        pl.deliveredSoldQtyMilli,
        pl.deliveredBaseQtyMilli,
        pl.rem.cutInstructions,
        pl.rem.binLocation
      );
    }

    return this.getDeliveryOrderByIdOnDb(db, deliveryId)!;
  }

  public async createPartialDelivery(input: {
    salesOrderId: string;
    outletId?: string | undefined;
    idempotencyKey?: string | undefined;
    siteAddress?: string | undefined;
    driverOrPlate?: string | undefined;
    receiverName?: string | undefined;
    status?: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | undefined;
    enqueueYardPicking?: boolean | undefined;
    notes?: string | undefined;
    createdByUserId: string;
    items: ReadonlyArray<{
      salesOrderItemId: string;
      deliveredSoldQtyMilli: number;
    }>;
  }): Promise<DeliveryOrderDto> {
    return this.host.executeWriteImmediate((db) => this.createPartialDeliveryOnDb(db, input));
  }

  public async updateDeliveryOrderStatus(input: {
    deliveryOrderId: string;
    outletId?: string | undefined;
    allowCancel?: boolean | undefined;
    status: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
    receiverName?: string | undefined;
  }): Promise<DeliveryOrderDto> {
    if (!VALID_DN_UPDATE_STATUSES.has(String(input.status))) {
      throw new Error(`HTTP 400 Invalid delivery order status: ${String(input.status)}`);
    }
    return this.host.executeWriteImmediate((db) => {
      const existing = this.getDeliveryOrderByIdOnDb(db, input.deliveryOrderId.trim());
      if (!existing) {
        throw new Error(`HTTP 404 Delivery order not found: ${input.deliveryOrderId}`);
      }
      if (input.outletId?.trim() && existing.outletId !== input.outletId.trim()) {
        throw new Error(
          `HTTP 403 Forbidden: Delivery order ${existing.deliveryNumber} belongs to another outlet`
        );
      }
      if (existing.status === 'CANCELLED' && input.status !== 'CANCELLED') {
        throw new Error(
          `HTTP 409 Delivery order ${existing.deliveryNumber} is CANCELLED and cannot be reopened`
        );
      }
      if (existing.status === 'DELIVERED' && input.status !== 'DELIVERED') {
        throw new Error(
          `HTTP 409 Delivery order ${existing.deliveryNumber} is already DELIVERED and cannot transition to ${input.status}`
        );
      }
      if (input.status === 'CANCELLED' && input.allowCancel === false) {
        throw new Error(
          'HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถยกเลิกใบส่งของได้'
        );
      }
      if (input.status !== 'CANCELLED') {
        const parentOrder = db
          .prepare(`SELECT status FROM sales_orders WHERE id = ?`)
          .get(existing.salesOrderId) as { status?: string } | undefined;
        if (!parentOrder || parentOrder.status !== 'COMPLETED') {
          throw new Error(
            `HTTP 409 Cannot advance delivery order because parent sales order status is '${String(parentOrder?.status ?? 'UNKNOWN')}'`
          );
        }
      }

      const deliveredAt =
        input.status === 'DELIVERED'
          ? existing.deliveredAt ?? new Date().toISOString()
          : existing.deliveredAt;
      const receiverName =
        input.receiverName !== undefined ? input.receiverName.trim() : existing.receiverName;

      db.prepare(
        `UPDATE delivery_orders SET status = ?, receiver_name = ?, delivered_at = ? WHERE id = ?`
      ).run(input.status, receiverName, deliveredAt, existing.id);

      if (existing.linkedYardTicketId) {
        const nextKoStatus =
          input.status === 'CANCELLED'
            ? 'CANCELLED'
            : input.status === 'DELIVERED'
              ? 'SERVED'
              : input.status === 'DISPATCHED'
                ? 'READY'
                : 'QUEUED';
        db.prepare(
          `UPDATE kitchen_orders
           SET status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ? OR (sales_order_id = ? AND queue_number LIKE ?)`
        ).run(
          nextKoStatus,
          existing.linkedYardTicketId,
          existing.salesOrderId,
          `%${existing.deliveryNumber}%`
        );
      }

      return this.getDeliveryOrderByIdOnDb(db, existing.id)!;
    });
  }

  // --------------------------------------------------------------------------
  // 3. Accounts Receivable (`ar_invoices`, `ar_payments`, `ar_billing_statements`)
  // --------------------------------------------------------------------------
  public mapArInvoiceRow(r: Record<string, unknown>, todayYmd: string): ArInvoiceDto {
    const dueYmd = String(r.dueDateIso ?? '').slice(0, 10);
    const balanceSatang = Number(r.balanceSatang ?? 0);
    const status = String(r.status) as ArInvoiceDto['status'];
    let daysPastDue = 0;
    if (balanceSatang > 0 && status !== 'VOIDED' && dueYmd && dueYmd < todayYmd) {
      const dueMs = Date.parse(`${dueYmd}T00:00:00Z`);
      const todayMs = Date.parse(`${todayYmd}T00:00:00Z`);
      if (Number.isFinite(dueMs) && Number.isFinite(todayMs) && todayMs > dueMs) {
        daysPastDue = Math.floor((todayMs - dueMs) / 86_400_000);
      }
    }
    const orderTotalSatang =
      r.orderTotalSatang !== undefined && r.orderTotalSatang !== null
        ? Number(r.orderTotalSatang)
        : undefined;
    const orderTaxSatang =
      r.orderTaxSatang !== undefined && r.orderTaxSatang !== null
        ? Number(r.orderTaxSatang)
        : undefined;
    const orderNetBeforeTaxSatang =
      orderTotalSatang !== undefined && orderTaxSatang !== undefined
        ? Math.max(0, orderTotalSatang - orderTaxSatang)
        : undefined;

    return {
      id: String(r.id),
      salesOrderId: String(r.salesOrderId),
      receiptNumber: String(r.receiptNumber ?? ''),
      fullTaxInvoiceNo:
        r.fullTaxInvoiceNo === null || r.fullTaxInvoiceNo === undefined
          ? null
          : String(r.fullTaxInvoiceNo),
      outletId: String(r.outletId),
      customerId: String(r.customerId),
      customerName: String(r.customerName ?? ''),
      projectId:
        r.projectId === null || r.projectId === undefined ? null : String(r.projectId),
      projectName: String(r.projectName ?? ''),
      invoiceNumber: String(r.invoiceNumber),
      invoiceKind: String(r.invoiceKind) as ArInvoiceDto['invoiceKind'],
      billedSatang: Number(r.billedSatang),
      paidSatang: Number(r.paidSatang ?? 0),
      whtSettledSatang: Number(r.whtSettledSatang ?? 0),
      discountSettledSatang: Number(r.discountSettledSatang ?? 0),
      creditNoteSatang: Number(r.creditNoteSatang ?? 0),
      balanceSatang,
      dueDateIso: String(r.dueDateIso),
      isOverdue: daysPastDue > 0,
      daysPastDue,
      status,
      ...(r.taxMode ? { taxMode: String(r.taxMode) as TaxMode } : {}),
      ...(orderTotalSatang !== undefined ? { orderTotalSatang } : {}),
      ...(orderTaxSatang !== undefined ? { orderTaxSatang } : {}),
      ...(orderNetBeforeTaxSatang !== undefined ? { orderNetBeforeTaxSatang } : {}),
      createdAt: String(r.createdAt),
      updatedAt: String(r.updatedAt),
    };
  }

  public listArInvoices(params?: {
    outletId?: string | undefined;
    customerId?: string | undefined;
    projectId?: string | undefined;
    openOnly?: boolean | undefined;
    overdueOnly?: boolean | undefined;
  }): ArInvoiceDto[] {
    const outletId = params?.outletId?.trim() || 'OUTLET-HQ';
    return this.host.executeRead((db) => {
      const { ymd: todayYmd } = this.getLocalDateCompactOnDb(db);
      const rows = db
        .prepare(
          `SELECT
             ai.id, ai.sales_order_id AS salesOrderId, so.receipt_number AS receiptNumber,
             cm.full_tax_invoice_no AS fullTaxInvoiceNo, ai.outlet_id AS outletId,
             ai.customer_id AS customerId, c.name AS customerName,
             ai.project_id AS projectId, COALESCE(p.project_name, '') AS projectName,
             ai.invoice_number AS invoiceNumber, ai.invoice_kind AS invoiceKind,
             ai.billed_satang AS billedSatang, ai.paid_satang AS paidSatang,
             ai.wht_settled_satang AS whtSettledSatang,
             ai.discount_settled_satang AS discountSettledSatang,
             ai.credit_note_satang AS creditNoteSatang,
             ai.balance_satang AS balanceSatang, ai.due_date_iso AS dueDateIso,
             so.tax_mode AS taxMode, so.total_satang AS orderTotalSatang, so.tax_satang AS orderTaxSatang,
             ai.status, ai.created_at AS createdAt, ai.updated_at AS updatedAt
           FROM ar_invoices ai
           JOIN sales_orders so ON so.id = ai.sales_order_id
           JOIN customers c ON c.id = ai.customer_id
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = ai.sales_order_id
           LEFT JOIN customer_projects p ON p.id = ai.project_id
           WHERE ai.outlet_id = ?
             AND (? IS NULL OR ai.customer_id = ?)
             AND (? IS NULL OR ai.project_id = ?)
             AND (? = 0 OR (ai.status IN ('OPEN', 'PARTIAL') AND ai.balance_satang > 0))
           ORDER BY ai.due_date_iso ASC, ai.created_at DESC`
        )
        .all(
          outletId,
          params?.customerId ?? null,
          params?.customerId ?? null,
          params?.projectId ?? null,
          params?.projectId ?? null,
          params?.openOnly || params?.overdueOnly ? 1 : 0
        ) as Array<Record<string, unknown>>;

      const mapped = rows.map((r) => this.mapArInvoiceRow(r, todayYmd));
      return params?.overdueOnly ? mapped.filter((m) => m.isOverdue) : mapped;
    });
  }

  public getArPaymentByIdOnDb(db: DatabaseSync, arPaymentId: string): ArPaymentDto | null {
    const r = db
      .prepare(
        `SELECT
           ap.id, ap.ar_receipt_number AS arReceiptNumber, ap.entry_kind AS entryKind,
           ap.reversal_of_payment_id AS reversalOfPaymentId,
           EXISTS(SELECT 1 FROM ar_payments rev WHERE rev.reversal_of_payment_id = ap.id) AS isReversed,
           ap.customer_id AS customerId, c.name AS customerName,
           ap.outlet_id AS outletId, ap.terminal_id AS terminalId, ap.shift_id AS shiftId,
           ap.cash_or_bank_received_satang AS cashOrBankReceivedSatang,
           ap.wht_deducted_satang AS whtDeductedSatang,
           ap.wht_certificate_ref AS whtCertificateRef,
           ap.settlement_discount_satang AS settlementDiscountSatang,
           ap.total_settled_satang AS totalSettledSatang,
           ap.notes, ap.received_by AS receivedBy,
           ap.authorized_by_manager_id AS authorizedByManagerId,
           ap.created_at AS createdAt
         FROM ar_payments ap
         JOIN customers c ON c.id = ap.customer_id
         WHERE ap.id = ?`
      )
      .get(arPaymentId) as Record<string, unknown> | undefined;
    if (!r) return null;

    const legs = db
      .prepare(
        `SELECT id, payment_method AS paymentMethod, amount_satang AS amountSatang,
                linked_cash_movement_id AS linkedCashMovementId
         FROM ar_payment_legs WHERE ar_payment_id = ? ORDER BY rowid ASC`
      )
      .all(arPaymentId) as Array<Record<string, unknown>>;

    const allocations = db
      .prepare(
        `SELECT apa.ar_invoice_id AS arInvoiceId, ai.invoice_number AS invoiceNumber,
                apa.allocated_satang AS allocatedSatang,
                apa.wht_share_satang AS whtShareSatang,
                apa.discount_share_satang AS discountShareSatang
         FROM ar_payment_allocations apa
         JOIN ar_invoices ai ON ai.id = apa.ar_invoice_id
         WHERE apa.ar_payment_id = ?
         ORDER BY apa.rowid ASC`
      )
      .all(arPaymentId) as Array<Record<string, unknown>>;

    return {
      id: String(r.id),
      arReceiptNumber: String(r.arReceiptNumber),
      entryKind: String(r.entryKind) as 'ORIGINAL' | 'REVERSAL',
      reversalOfPaymentId:
        r.reversalOfPaymentId === null || r.reversalOfPaymentId === undefined
          ? null
          : String(r.reversalOfPaymentId),
      isReversed: Number(r.isReversed ?? 0) === 1,
      customerId: String(r.customerId),
      customerName: String(r.customerName ?? ''),
      outletId: String(r.outletId),
      terminalId: String(r.terminalId),
      shiftId: String(r.shiftId),
      cashOrBankReceivedSatang: Number(r.cashOrBankReceivedSatang),
      whtDeductedSatang: Number(r.whtDeductedSatang ?? 0),
      whtCertificateRef: String(r.whtCertificateRef ?? ''),
      settlementDiscountSatang: Number(r.settlementDiscountSatang ?? 0),
      totalSettledSatang: Number(r.totalSettledSatang),
      notes: String(r.notes ?? ''),
      receivedBy: String(r.receivedBy),
      authorizedByManagerId:
        r.authorizedByManagerId === null || r.authorizedByManagerId === undefined
          ? null
          : String(r.authorizedByManagerId),
      createdAt: String(r.createdAt),
      legs: legs.map((l) => ({
        id: String(l.id),
        paymentMethod: String(l.paymentMethod) as ArPaymentDto['legs'][number]['paymentMethod'],
        amountSatang: Number(l.amountSatang),
        linkedCashMovementId:
          l.linkedCashMovementId === null || l.linkedCashMovementId === undefined
            ? null
            : String(l.linkedCashMovementId),
      })),
      allocations: allocations.map((a) => ({
        arInvoiceId: String(a.arInvoiceId),
        invoiceNumber: String(a.invoiceNumber),
        allocatedSatang: Number(a.allocatedSatang),
        whtShareSatang: Number(a.whtShareSatang ?? 0),
        discountShareSatang: Number(a.discountShareSatang ?? 0),
      })),
    };
  }

  public listArPayments(outletId = 'OUTLET-HQ', customerId?: string, limit = 50): ArPaymentDto[] {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const ids = db
        .prepare(
          `SELECT id FROM ar_payments
           WHERE outlet_id = ? AND (? IS NULL OR customer_id = ?)
           ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(outletId, customerId ?? null, customerId ?? null, clamped) as Array<{ id: string }>;
      return ids
        .map((r) => this.getArPaymentByIdOnDb(db, r.id))
        .filter((p): p is ArPaymentDto => p !== null);
    });
  }

  /**
   * Records a Multi-Invoice AR Debt Collection Receipt (`AR-RCP-YYYYMMDD-XXXX`) supporting:
   * - Multiple payment legs (`CASH` + `PROMPTPAY_QR` / `BANK_TRANSFER` / `CARD`)
   * - Withholding Tax 3% (`whtDeductedSatang`) + `settlementDiscountSatang`
   * - Automatic `PAID_IN` cash drawer reconciliation on the active OPEN shift for `CASH` legs!
   */
  public async recordArPayment(input: {
    outletId: string;
    terminalId: string;
    shiftId?: string | undefined;
    idempotencyKey?: string | undefined;
    customerId: string;
    legs: ReadonlyArray<ArPaymentLegInput>;
    whtDeductedSatang?: number | undefined;
    whtCertificateRef?: string | undefined;
    settlementDiscountSatang?: number | undefined;
    allocations: ReadonlyArray<ArPaymentAllocationInput>;
    notes?: string | undefined;
    receivedByUserId: string;
    authorizedByManagerId?: string | undefined;
    enforceCashierDiscountPolicy?: boolean | undefined;
  }): Promise<ArPaymentDto> {
    if (!Array.isArray(input.legs)) {
      throw new Error('HTTP 400 AR payment legs must be an array');
    }
    if (!Array.isArray(input.allocations) || input.allocations.length === 0) {
      throw new Error('HTTP 400 AR payment requires at least 1 invoice allocation');
    }
    const whtDeductedSatang = assertNonNegativeSafeInt(
      input.whtDeductedSatang ?? 0,
      'whtDeductedSatang'
    );
    const whtCertificateRef = input.whtCertificateRef?.trim() ?? '';
    if (whtDeductedSatang > 0 && !whtCertificateRef) {
      throw new Error(
        'HTTP 400 กรุณาระบุเลขที่หนังสือรับรองหัก ณ ที่จ่าย (50 ทวิ / whtCertificateRef) เมื่อมีการหักภาษี ณ ที่จ่าย'
      );
    }
    const settlementDiscountSatang = assertNonNegativeSafeInt(
      input.settlementDiscountSatang ?? 0,
      'settlementDiscountSatang'
    );
    if (
      settlementDiscountSatang > 0 &&
      input.enforceCashierDiscountPolicy &&
      !input.authorizedByManagerId
    ) {
      throw new Error(
        'HTTP 403 Forbidden: ส่วนลดปิดยอดลูกหนี้ (settlementDiscountSatang) ต้องได้รับการอนุมัติจากผู้จัดการ (Manager PIN)'
      );
    }

    let sumLegs = 0;
    for (const leg of input.legs) {
      if (
        leg.paymentMethod !== 'CASH' &&
        leg.paymentMethod !== 'PROMPTPAY_QR' &&
        leg.paymentMethod !== 'CARD' &&
        leg.paymentMethod !== 'BANK_TRANSFER'
      ) {
        throw new Error(`HTTP 400 Invalid AR leg paymentMethod: ${String(leg.paymentMethod)}`);
      }
      sumLegs += assertPositiveSafeInt(leg.amountSatang, 'legs[].amountSatang');
    }

    if (sumLegs === 0 && input.enforceCashierDiscountPolicy && !input.authorizedByManagerId) {
      throw new Error(
        'HTTP 403 Forbidden: การตัดยอดลูกหนี้โดยไม่รับเงินสดหรือเงินโอนต้องได้รับการอนุมัติจากผู้จัดการ (Manager PIN)'
      );
    }

    const totalSettledSatang = sumLegs + whtDeductedSatang + settlementDiscountSatang;
    if (totalSettledSatang <= 0) {
      throw new Error('HTTP 400 totalSettledSatang must be > 0');
    }

    let sumAllocated = 0;
    const seenInvIds = new Set<string>();
    for (const al of input.allocations) {
      if (seenInvIds.has(al.arInvoiceId)) {
        throw new Error(`HTTP 400 Duplicate arInvoiceId in allocations: ${al.arInvoiceId}`);
      }
      seenInvIds.add(al.arInvoiceId);
      sumAllocated += assertPositiveSafeInt(al.allocatedSatang, 'allocations[].allocatedSatang');
    }
    if (sumAllocated !== totalSettledSatang) {
      throw new Error(
        `HTTP 400 Sum of allocations (${sumAllocated}) must equal legs + WHT + discount (${totalSettledSatang})`
      );
    }

    return this.host.executeWriteImmediate((db) => {
      const cleanIdem = input.idempotencyKey?.trim() || null;
      if (cleanIdem) {
        const existingByIdem = db
          .prepare(`SELECT id, outlet_id AS outletId FROM ar_payments WHERE idempotency_key = ?`)
          .get(cleanIdem) as { id?: string; outletId?: string } | undefined;
        if (existingByIdem?.id) {
          if (existingByIdem.outletId !== input.outletId) {
            throw new Error('HTTP 403 Forbidden: Idempotency key belongs to another outlet');
          }
          return this.getArPaymentByIdOnDb(db, existingByIdem.id)!;
        }
      }

      const fiscal = this.host.getFiscalConfigOnDb(db);
      const shiftId = this.requireActiveOpenShiftOnDb(
        db,
        input.outletId,
        input.terminalId,
        input.shiftId
      );
      const cust = this.host.constructionCatalogDomain.getCustomerByIdOnDb(db, input.customerId);
      if (!cust) {
        throw new Error(`HTTP 404 Customer not found: ${input.customerId}`);
      }

      // Validate all target AR invoices belong to this customer and have enough balance
      const invRows = new Map<
        string,
        {
          id: string;
          invoiceNumber: string;
          billedSatang: number;
          paidSatang: number;
          whtSettledSatang: number;
          discountSettledSatang: number;
          creditNoteSatang: number;
          balanceSatang: number;
          orderTotalSatang: number;
          orderNetBeforeTaxSatang: number;
          status: string;
        }
      >();
      let aggregatePreVatBaseSatang = 0;
      for (const al of input.allocations) {
        const inv = db
          .prepare(
            `SELECT ai.id, ai.customer_id AS customerId, ai.outlet_id AS outletId, ai.invoice_number AS invoiceNumber,
                    ai.billed_satang AS billedSatang, ai.paid_satang AS paidSatang,
                    ai.wht_settled_satang AS whtSettledSatang,
                    ai.discount_settled_satang AS discountSettledSatang,
                    ai.credit_note_satang AS creditNoteSatang,
                    ai.balance_satang AS balanceSatang, ai.status,
                    so.total_satang AS orderTotalSatang, so.tax_satang AS orderTaxSatang
             FROM ar_invoices ai
             JOIN sales_orders so ON so.id = ai.sales_order_id
             WHERE ai.id = ?`
          )
          .get(al.arInvoiceId) as Record<string, unknown> | undefined;
        if (!inv) {
          throw new Error(`HTTP 404 AR invoice not found: ${al.arInvoiceId}`);
        }
        if (String(inv.customerId) !== cust.id || String(inv.outletId) !== input.outletId) {
          throw new Error(
            `HTTP 400 AR invoice ${String(inv.invoiceNumber)} does not belong to customer ${cust.name} / outlet ${input.outletId}`
          );
        }
        if (String(inv.status) === 'VOIDED' || Number(inv.balanceSatang) < al.allocatedSatang) {
          throw new Error(
            `HTTP 409 Allocation (${al.allocatedSatang}) exceeds remaining balance (${Number(inv.balanceSatang)}) on ${String(inv.invoiceNumber)}`
          );
        }
        const orderTotalSatang = Number(inv.orderTotalSatang ?? 0);
        const orderTaxSatang = Number(inv.orderTaxSatang ?? 0);
        const orderNetBeforeTaxSatang = Math.max(0, orderTotalSatang - orderTaxSatang);
        const preVatShare =
          orderTotalSatang > 0
            ? toSafeFixedPointNumber(
                roundDivBigInt(
                  BigInt(al.allocatedSatang) * BigInt(orderNetBeforeTaxSatang),
                  BigInt(orderTotalSatang)
                )
              )
            : al.allocatedSatang;
        aggregatePreVatBaseSatang += preVatShare;

        invRows.set(al.arInvoiceId, {
          id: String(inv.id),
          invoiceNumber: String(inv.invoiceNumber),
          billedSatang: Number(inv.billedSatang),
          paidSatang: Number(inv.paidSatang),
          whtSettledSatang: Number(inv.whtSettledSatang),
          discountSettledSatang: Number(inv.discountSettledSatang),
          creditNoteSatang: Number(inv.creditNoteSatang),
          balanceSatang: Number(inv.balanceSatang),
          orderTotalSatang,
          orderNetBeforeTaxSatang,
          status: String(inv.status),
        });
      }

      if (whtDeductedSatang > 0) {
        const roundingTol = fiscal.currencyCode === 'LAK' ? 100 : 100;
        const maxLegalWht5Pct =
          toSafeFixedPointNumber(
            roundDivBigInt(BigInt(aggregatePreVatBaseSatang) * 500n, 10_000n)
          ) + roundingTol;
        if (whtDeductedSatang > maxLegalWht5Pct) {
          throw new Error(
            `HTTP 400 ภาษีหัก ณ ที่จ่าย (${whtDeductedSatang}) เกินเพดานกฎหมาย 5% ของฐานก่อน VAT (${aggregatePreVatBaseSatang})`
          );
        }
        if (input.enforceCashierDiscountPolicy && !input.authorizedByManagerId) {
          const maxCashierWht3Pct =
            toSafeFixedPointNumber(
              roundDivBigInt(BigInt(aggregatePreVatBaseSatang) * 300n, 10_000n)
            ) + roundingTol;
          if (whtDeductedSatang > maxCashierWht3Pct) {
            throw new Error(
              'HTTP 403 Forbidden: ภาษีหัก ณ ที่จ่ายเกิน 3% ของฐานก่อน VAT ต้องได้รับการอนุมัติจากผู้จัดการ (Manager PIN)'
            );
          }
        }
      }

      // Compute exact bounded WHT and settlement discount shares across allocations BEFORE writing rows
      const allocCount = input.allocations.length;
      const stepMinor = fiscal.currencyCode === 'LAK' ? 100 : 1;
      const whtShares = new Array<number>(allocCount).fill(0);
      const discShares = new Array<number>(allocCount).fill(0);

      // 1) WHT shares
      let explicitWhtSum = 0;
      const unspecWhtIdx: number[] = [];
      for (let i = 0; i < allocCount; i += 1) {
        const al = input.allocations[i]!;
        if (al.whtShareSatang !== undefined) {
          const v = assertNonNegativeSafeInt(al.whtShareSatang, 'allocations[].whtShareSatang');
          if (v > al.allocatedSatang) {
            throw new Error(
              `HTTP 400 whtShareSatang (${v}) exceeds allocatedSatang (${al.allocatedSatang})`
            );
          }
          whtShares[i] = v;
          explicitWhtSum += v;
        } else {
          unspecWhtIdx.push(i);
        }
      }
      if (explicitWhtSum > whtDeductedSatang) {
        throw new Error(
          `HTTP 400 Sum of explicit whtShareSatang (${explicitWhtSum}) exceeds whtDeductedSatang (${whtDeductedSatang})`
        );
      }
      const remWhtToDist = whtDeductedSatang - explicitWhtSum;
      if (unspecWhtIdx.length === 0) {
        if (remWhtToDist !== 0) {
          throw new Error(
            `HTTP 400 Sum of explicit whtShareSatang (${explicitWhtSum}) must equal whtDeductedSatang (${whtDeductedSatang})`
          );
        }
      } else if (remWhtToDist > 0) {
        const distributed = distributeBoundedIntegerShares(
          remWhtToDist,
          unspecWhtIdx.map((i) => input.allocations[i]!.allocatedSatang),
          unspecWhtIdx.map((i) => input.allocations[i]!.allocatedSatang),
          stepMinor
        );
        unspecWhtIdx.forEach((slotIdx, j) => {
          whtShares[slotIdx] = distributed[j]!;
        });
      }

      // 2) Settlement discount shares (bounded by allocatedSatang - whtShare)
      let explicitDiscSum = 0;
      const unspecDiscIdx: number[] = [];
      for (let i = 0; i < allocCount; i += 1) {
        const al = input.allocations[i]!;
        const maxForDisc = al.allocatedSatang - whtShares[i]!;
        if (al.discountShareSatang !== undefined) {
          const v = assertNonNegativeSafeInt(
            al.discountShareSatang,
            'allocations[].discountShareSatang'
          );
          if (v > maxForDisc) {
            throw new Error(
              `HTTP 400 whtShareSatang + discountShareSatang (${whtShares[i]! + v}) exceeds allocatedSatang (${al.allocatedSatang})`
            );
          }
          discShares[i] = v;
          explicitDiscSum += v;
        } else {
          unspecDiscIdx.push(i);
        }
      }
      if (explicitDiscSum > settlementDiscountSatang) {
        throw new Error(
          `HTTP 400 Sum of explicit discountShareSatang (${explicitDiscSum}) exceeds settlementDiscountSatang (${settlementDiscountSatang})`
        );
      }
      const remDiscToDist = settlementDiscountSatang - explicitDiscSum;
      if (unspecDiscIdx.length === 0) {
        if (remDiscToDist !== 0) {
          throw new Error(
            `HTTP 400 Sum of explicit discountShareSatang (${explicitDiscSum}) must equal settlementDiscountSatang (${settlementDiscountSatang})`
          );
        }
      } else if (remDiscToDist > 0) {
        const distributed = distributeBoundedIntegerShares(
          remDiscToDist,
          unspecDiscIdx.map((i) => input.allocations[i]!.allocatedSatang),
          unspecDiscIdx.map((i) => Math.max(0, input.allocations[i]!.allocatedSatang - whtShares[i]!)),
          stepMinor
        );
        unspecDiscIdx.forEach((slotIdx, j) => {
          discShares[slotIdx] = distributed[j]!;
        });
      }

      const { compact } = this.getLocalDateCompactOnDb(db);
      const paymentId = `ARP-${randomUUID()}`;
      const arReceiptNumber = nextSequentialDocNumberOnDb(
        db,
        'ar_payments',
        'ar_receipt_number',
        'AR-RCP',
        compact
      );

      // Pre-validate transfer slip anti-fraud hashes before inserting parent rows
      const legHashes: Array<string | null> = [];
      const seenLegHashes = new Set<string>();
      for (const leg of input.legs) {
        let slipHash: string | null = null;
        if (leg.slipTransRefRaw && leg.slipTransRefRaw.trim()) {
          const parsedSlip = computeCanonicalTransferSlipHash(leg.slipTransRefRaw, {
            countryCode: fiscal.countryCode,
            allowManualNonBotRef: true,
          });
          slipHash = parsedSlip.hash;
          if (seenLegHashes.has(slipHash)) {
            throw new Error(`HTTP 409 Duplicate transfer slip reference within AR payment legs`);
          }
          seenLegHashes.add(slipHash);
          const dupPayment = db
            .prepare(
              `SELECT pt.id FROM payment_transactions pt
               JOIN sales_orders so ON so.id = pt.sales_order_id
               WHERE pt.slip_trans_ref_hash = ? AND so.status = 'COMPLETED'
               LIMIT 1`
            )
            .get(slipHash) as { id?: string } | undefined;
          const dupAr = db
            .prepare(`SELECT ar_payment_id AS id FROM ar_active_slip_locks WHERE slip_trans_ref_hash = ? LIMIT 1`)
            .get(slipHash) as { id?: string } | undefined;
          if (dupPayment?.id || dupAr?.id) {
            throw new Error(`HTTP 409 Duplicate transfer slip reference on AR payment`);
          }
        }
        legHashes.push(slipHash);
      }

      db.prepare(
        `INSERT INTO ar_payments (
           id, ar_receipt_number, entry_kind, reversal_of_payment_id,
           customer_id, outlet_id, terminal_id, shift_id,
           cash_or_bank_received_satang, wht_deducted_satang, wht_certificate_ref,
           settlement_discount_satang, total_settled_satang, notes,
           received_by, authorized_by_manager_id, idempotency_key
         ) VALUES (?, ?, 'ORIGINAL', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        paymentId,
        arReceiptNumber,
        cust.id,
        input.outletId,
        input.terminalId,
        shiftId,
        sumLegs,
        whtDeductedSatang,
        whtCertificateRef,
        settlementDiscountSatang,
        totalSettledSatang,
        input.notes?.trim() ?? '',
        input.receivedByUserId,
        input.authorizedByManagerId ?? null,
        cleanIdem
      );

      const insertLeg = db.prepare(
        `INSERT INTO ar_payment_legs (
           id, ar_payment_id, payment_method, amount_satang, slip_trans_ref_hash, linked_cash_movement_id
         ) VALUES (?, ?, ?, ?, ?, ?)`
      );
      const insertCdm = db.prepare(
        `INSERT INTO cash_drawer_movements (
           id, shift_id, movement_type, amount_satang, reason, performed_by
         ) VALUES (?, ?, 'PAID_IN', ?, ?, ?)`
      );
      const updateShiftCash = db.prepare(
        `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ? WHERE id = ?`
      );

      input.legs.forEach((leg, legIdx) => {
        const slipHash = legHashes[legIdx] ?? null;

        let cashMvId: string | null = null;
        if (leg.paymentMethod === 'CASH') {
          cashMvId = `CDM-AR-${randomUUID()}`;
          insertCdm.run(
            cashMvId,
            shiftId,
            leg.amountSatang,
            `รับชำระหนี้ลูกหนี้ AR ${arReceiptNumber} (${cust.name})`,
            input.receivedByUserId
          );
          updateShiftCash.run(leg.amountSatang, shiftId);
        }

        insertLeg.run(
          `ARPL-${randomUUID()}`,
          paymentId,
          leg.paymentMethod,
          leg.amountSatang,
          slipHash,
          cashMvId
        );
        if (slipHash) {
          db.prepare(
            `INSERT INTO ar_active_slip_locks (slip_trans_ref_hash, ar_payment_id, ar_receipt_number)
             VALUES (?, ?, ?)`
          ).run(slipHash, paymentId, arReceiptNumber);
        }
      });

      const insertAlloc = db.prepare(
        `INSERT INTO ar_payment_allocations (
           ar_payment_id, ar_invoice_id, allocated_satang, wht_share_satang, discount_share_satang
         ) VALUES (?, ?, ?, ?, ?)`
      );
      const updateInv = db.prepare(
        `UPDATE ar_invoices
         SET paid_satang = ?, wht_settled_satang = ?, discount_settled_satang = ?,
             balance_satang = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      );

      input.allocations.forEach((al, idx) => {
        const whtShare = whtShares[idx]!;
        const discShare = discShares[idx]!;
        const cashOrBankShare = al.allocatedSatang - whtShare - discShare;
        insertAlloc.run(paymentId, al.arInvoiceId, al.allocatedSatang, whtShare, discShare);

        const inv = invRows.get(al.arInvoiceId)!;
        const nextPaid = inv.paidSatang + cashOrBankShare;
        const nextWht = inv.whtSettledSatang + whtShare;
        const nextDisc = inv.discountSettledSatang + discShare;
        const nextBal = Math.max(0, inv.balanceSatang - al.allocatedSatang);
        const nextStatus = nextBal === 0 ? 'PAID' : 'PARTIAL';
        updateInv.run(nextPaid, nextWht, nextDisc, nextBal, nextStatus, inv.id);
      });

      // Mark any billing statements whose bundled invoices are now all PAID as SETTLED
      db.prepare(
        `UPDATE ar_billing_statements
         SET status = 'SETTLED'
         WHERE customer_id = ? AND status = 'ISSUED'
           AND NOT EXISTS (
             SELECT 1 FROM ar_billing_statement_items si
             JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
             WHERE si.statement_id = ar_billing_statements.id
               AND ai.balance_satang > 0
           )`
      ).run(cust.id);

      return this.getArPaymentByIdOnDb(db, paymentId)!;
    });
  }

  /**
   * Appends an immutable `REVERSAL` entry in `ar_payments` without mutating or deleting historical payment rows.
   */
  public async reverseArPayment(input: {
    arPaymentId: string;
    outletId: string;
    terminalId: string;
    shiftId?: string | undefined;
    reason: string;
    performedByUserId: string;
    authorizedByManagerId: string;
  }): Promise<ArPaymentDto> {
    if (!input.authorizedByManagerId?.trim()) {
      throw new Error('HTTP 403 AR payment reversal requires Manager/Owner authorization');
    }
    const cleanReason = input.reason?.trim() ?? '';
    if (!cleanReason) {
      throw new Error('HTTP 400 Reversal reason is required');
    }

    return this.host.executeWriteImmediate((db) => {
      const orig = this.getArPaymentByIdOnDb(db, input.arPaymentId.trim());
      if (!orig) {
        throw new Error(`HTTP 404 AR payment not found: ${input.arPaymentId}`);
      }
      if (orig.outletId !== input.outletId) {
        throw new Error(
          `HTTP 403 Forbidden: AR payment ${orig.arReceiptNumber} belongs to another outlet`
        );
      }
      if (orig.entryKind === 'REVERSAL') {
        throw new Error('HTTP 409 Cannot reverse a REVERSAL entry');
      }
      if (orig.isReversed) {
        throw new Error(`HTTP 409 AR payment ${orig.arReceiptNumber} has already been reversed`);
      }

      // Guard: refuse reversing payment linked to a VOIDED invoice
      for (const al of orig.allocations) {
        const invCheck = db
          .prepare(`SELECT status, invoice_number AS invoiceNumber FROM ar_invoices WHERE id = ?`)
          .get(al.arInvoiceId) as { status?: string; invoiceNumber?: string } | undefined;
        if (!invCheck || invCheck.status === 'VOIDED') {
          throw new Error(
            `HTTP 409 Cannot reverse AR payment ${orig.arReceiptNumber} because invoice ${String(invCheck?.invoiceNumber ?? al.arInvoiceId)} is VOIDED`
          );
        }
      }

      const shiftId = this.requireActiveOpenShiftOnDb(
        db,
        input.outletId,
        input.terminalId,
        input.shiftId
      );
      const { compact } = this.getLocalDateCompactOnDb(db);
      const revId = `ARP-REV-${randomUUID()}`;
      const revReceiptNo = nextSequentialDocNumberOnDb(
        db,
        'ar_payments',
        'ar_receipt_number',
        'AR-REV',
        compact
      );

      db.prepare(
        `INSERT INTO ar_payments (
           id, ar_receipt_number, entry_kind, reversal_of_payment_id,
           customer_id, outlet_id, terminal_id, shift_id,
           cash_or_bank_received_satang, wht_deducted_satang, wht_certificate_ref,
           settlement_discount_satang, total_settled_satang, notes,
           received_by, authorized_by_manager_id
         ) VALUES (?, ?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        revId,
        revReceiptNo,
        orig.id,
        orig.customerId,
        input.outletId,
        input.terminalId,
        shiftId,
        orig.cashOrBankReceivedSatang,
        orig.whtDeductedSatang,
        orig.whtCertificateRef,
        orig.settlementDiscountSatang,
        orig.totalSettledSatang,
        `REVERSAL of ${orig.arReceiptNumber}: ${cleanReason}`,
        input.performedByUserId,
        input.authorizedByManagerId
      );

      for (const leg of orig.legs) {
        let revCashMvId: string | null = null;
        if (leg.paymentMethod === 'CASH') {
          revCashMvId = `CDM-ARREV-${randomUUID()}`;
          db.prepare(
            `INSERT INTO cash_drawer_movements (
               id, shift_id, movement_type, amount_satang, reason, performed_by
             ) VALUES (?, ?, 'PAID_OUT', ?, ?, ?)`
          ).run(
            revCashMvId,
            shiftId,
            leg.amountSatang,
            `ยกเลิกใบรับชำระหนี้ AR ${orig.arReceiptNumber} (${cleanReason})`,
            input.performedByUserId
          );
          db.prepare(
            `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ? WHERE id = ?`
          ).run(leg.amountSatang, shiftId);
        }
        db.prepare(
          `INSERT INTO ar_payment_legs (
             id, ar_payment_id, payment_method, amount_satang, slip_trans_ref_hash, linked_cash_movement_id
           ) VALUES (?, ?, ?, ?, NULL, ?)`
        ).run(`ARPL-${randomUUID()}`, revId, leg.paymentMethod, leg.amountSatang, revCashMvId);
      }

      // R2-M05: Release active slip locks for the reversed AR payment
      db.prepare(`DELETE FROM ar_active_slip_locks WHERE ar_payment_id = ?`).run(orig.id);

      for (const al of orig.allocations) {
        db.prepare(
          `INSERT INTO ar_payment_allocations (
             ar_payment_id, ar_invoice_id, allocated_satang, wht_share_satang, discount_share_satang
           ) VALUES (?, ?, ?, ?, ?)`
        ).run(revId, al.arInvoiceId, al.allocatedSatang, al.whtShareSatang, al.discountShareSatang);

        const cashShare = Math.max(0, al.allocatedSatang - al.whtShareSatang - al.discountShareSatang);
        const inv = db
          .prepare(
            `SELECT billed_satang AS billed, paid_satang AS paid, wht_settled_satang AS wht,
                    discount_settled_satang AS disc, credit_note_satang AS cn, balance_satang AS bal
             FROM ar_invoices WHERE id = ?`
          )
          .get(al.arInvoiceId) as {
          billed: number;
          paid: number;
          wht: number;
          disc: number;
          cn: number;
          bal: number;
        };
        const nextPaid = Math.max(0, Number(inv.paid) - cashShare);
        const nextWht = Math.max(0, Number(inv.wht) - al.whtShareSatang);
        const nextDisc = Math.max(0, Number(inv.disc) - al.discountShareSatang);
        const nextBal = Number(inv.bal) + al.allocatedSatang;
        const nextStatus =
          nextPaid + nextWht + nextDisc + Number(inv.cn ?? 0) > 0 ? 'PARTIAL' : 'OPEN';

        db.prepare(
          `UPDATE ar_invoices
           SET paid_satang = ?, wht_settled_satang = ?, discount_settled_satang = ?,
               balance_satang = ?, status = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`
        ).run(nextPaid, nextWht, nextDisc, nextBal, nextStatus, al.arInvoiceId);
      }

      // Reopen any SETTLED billing statements whose invoices now have a positive balance again
      db.prepare(
        `UPDATE ar_billing_statements
         SET status = 'ISSUED'
         WHERE customer_id = ? AND status = 'SETTLED'
           AND EXISTS (
             SELECT 1 FROM ar_billing_statement_items si
             JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
             WHERE si.statement_id = ar_billing_statements.id
               AND ai.balance_satang > 0
           )`
      ).run(orig.customerId);

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('AR_PAYMENT_REVERSED', ?, ?, ?, ?, ?)`
      ).run(
        input.authorizedByManagerId,
        input.terminalId,
        orig.id,
        orig.arReceiptNumber,
        `${revReceiptNo}:${cleanReason}`
      );

      return this.getArPaymentByIdOnDb(db, revId)!;
    });
  }

  public getArBillingStatementByIdOnDb(
    db: DatabaseSync,
    statementId: string
  ): ArBillingStatementDto | null {
    const r = db
      .prepare(
        `SELECT
           bs.id, bs.statement_number AS statementNumber, bs.outlet_id AS outletId,
           bs.customer_id AS customerId, c.name AS customerName,
           c.tax_id AS customerTaxId, c.billing_address AS customerAddress,
           bs.project_id AS projectId, COALESCE(p.project_name, '') AS projectName,
           bs.issue_date_iso AS issueDateIso, bs.due_date_iso AS dueDateIso,
           bs.total_balance_satang AS totalBalanceSatang, bs.status,
           bs.notes, bs.created_by AS createdBy, bs.created_at AS createdAt
         FROM ar_billing_statements bs
         JOIN customers c ON c.id = bs.customer_id
         LEFT JOIN customer_projects p ON p.id = bs.project_id
         WHERE bs.id = ?`
      )
      .get(statementId) as Record<string, unknown> | undefined;
    if (!r) return null;

    const itemRows = db
      .prepare(
        `SELECT
           si.ar_invoice_id AS arInvoiceId, ai.invoice_number AS invoiceNumber,
           so.receipt_number AS salesOrderReceiptNo, ai.due_date_iso AS dueDateIso,
           ai.billed_satang AS billedSatang, si.snapshot_balance_satang AS snapshotBalanceSatang,
           ai.balance_satang AS currentBalanceSatang
         FROM ar_billing_statement_items si
         JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
         JOIN sales_orders so ON so.id = ai.sales_order_id
         WHERE si.statement_id = ?
         ORDER BY ai.due_date_iso ASC, ai.created_at ASC`
      )
      .all(statementId) as Array<Record<string, unknown>>;

    return {
      id: String(r.id),
      statementNumber: String(r.statementNumber),
      outletId: String(r.outletId),
      customerId: String(r.customerId),
      customerName: String(r.customerName),
      customerTaxId: String(r.customerTaxId ?? ''),
      customerAddress: String(r.customerAddress ?? ''),
      projectId:
        r.projectId === null || r.projectId === undefined ? null : String(r.projectId),
      projectName: String(r.projectName ?? ''),
      issueDateIso: String(r.issueDateIso),
      dueDateIso: String(r.dueDateIso),
      totalBalanceSatang: Number(r.totalBalanceSatang),
      status: String(r.status) as ArBillingStatementDto['status'],
      notes: String(r.notes ?? ''),
      createdBy: String(r.createdBy),
      createdAt: String(r.createdAt),
      items: itemRows.map((ir) => ({
        arInvoiceId: String(ir.arInvoiceId),
        invoiceNumber: String(ir.invoiceNumber),
        salesOrderReceiptNo: String(ir.salesOrderReceiptNo),
        dueDateIso: String(ir.dueDateIso),
        billedSatang: Number(ir.billedSatang),
        snapshotBalanceSatang: Number(ir.snapshotBalanceSatang),
        currentBalanceSatang: Number(ir.currentBalanceSatang),
      })),
    };
  }

  public listArBillingStatements(
    outletId = 'OUTLET-HQ',
    customerId?: string,
    limit = 50
  ): ArBillingStatementDto[] {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const ids = db
        .prepare(
          `SELECT id FROM ar_billing_statements
           WHERE outlet_id = ? AND (? IS NULL OR customer_id = ?)
           ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(outletId, customerId ?? null, customerId ?? null, clamped) as Array<{ id: string }>;
      return ids
        .map((r) => this.getArBillingStatementByIdOnDb(db, r.id))
        .filter((s): s is ArBillingStatementDto => s !== null);
    });
  }

  public async createArBillingStatement(input: {
    outletId?: string | undefined;
    customerId: string;
    projectId?: string | null | undefined;
    arInvoiceIds?: ReadonlyArray<string> | undefined;
    dueDateIso?: string | undefined;
    notes?: string | undefined;
    createdByUserId: string;
  }): Promise<ArBillingStatementDto> {
    const outletId = input.outletId?.trim() || 'OUTLET-HQ';
    return this.host.executeWriteImmediate((db) => {
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const cust = this.host.constructionCatalogDomain.getCustomerByIdOnDb(db, input.customerId);
      if (!cust) {
        throw new Error(`HTTP 404 Customer not found: ${input.customerId}`);
      }
      const projectId = input.projectId?.trim() || null;
      if (projectId) {
        const proj = this.host.constructionCatalogDomain.getCustomerProjectByIdOnDb(db, projectId);
        if (!proj || proj.customerId !== cust.id) {
          throw new Error(`HTTP 400 Project '${projectId}' does not belong to customer ${cust.id}`);
        }
      }
      if (input.dueDateIso !== undefined && input.dueDateIso.trim() !== '') {
        if (!ISO_YMD_REGEX.test(input.dueDateIso.trim())) {
          throw new Error(`HTTP 400 dueDateIso must be YYYY-MM-DD: ${input.dueDateIso}`);
        }
      }

      let candidateRows: Array<{ id: string; balanceSatang: number }>;
      if (input.arInvoiceIds && input.arInvoiceIds.length > 0) {
        const seenStatementInvIds = new Set<string>();
        candidateRows = input.arInvoiceIds.map((invId) => {
          if (seenStatementInvIds.has(invId)) {
            throw new Error(`HTTP 400 Duplicate arInvoiceId in billing statement: ${invId}`);
          }
          seenStatementInvIds.add(invId);
          const r = db
            .prepare(
              `SELECT id, outlet_id AS outletId, customer_id AS customerId, balance_satang AS balanceSatang, status
               FROM ar_invoices WHERE id = ?`
            )
            .get(invId) as Record<string, unknown> | undefined;
          if (
            !r ||
            String(r.outletId) !== outletId ||
            String(r.customerId) !== cust.id ||
            Number(r.balanceSatang) <= 0 ||
            String(r.status) === 'VOIDED'
          ) {
            throw new Error(`HTTP 400 AR invoice '${invId}' is not eligible for billing statement`);
          }
          return { id: String(r.id), balanceSatang: Number(r.balanceSatang) };
        });
      } else {
        candidateRows = db
          .prepare(
            `SELECT id, balance_satang AS balanceSatang
             FROM ar_invoices
             WHERE outlet_id = ? AND customer_id = ?
               AND (? IS NULL OR project_id = ?)
               AND status IN ('OPEN', 'PARTIAL') AND balance_satang > 0
             ORDER BY due_date_iso ASC, created_at ASC`
          )
          .all(outletId, cust.id, projectId, projectId) as Array<{
          id: string;
          balanceSatang: number;
        }>;
      }

      if (candidateRows.length === 0) {
        throw new Error('HTTP 400 No unpaid AR invoices found to include in billing statement');
      }

      const totalBalanceSatang = candidateRows.reduce(
        (sum, r) => sum + Number(r.balanceSatang),
        0
      );
      const { ymd, compact } = this.getLocalDateCompactOnDb(db);
      const statementId = `BLS-${randomUUID()}`;
      const statementNumber = nextSequentialDocNumberOnDb(
        db,
        'ar_billing_statements',
        'statement_number',
        'BL',
        compact
      );
      const dueDateIso =
        input.dueDateIso?.trim() ||
        formatDateInTimeZoneYyyyMmDd(
          new Date(Date.now() + cust.paymentTermDays * 86_400_000),
          getStoreTimeZone(fiscal.countryCode)
        );

      db.prepare(
        `INSERT INTO ar_billing_statements (
           id, statement_number, outlet_id, customer_id, project_id,
           issue_date_iso, due_date_iso, total_balance_satang, status, notes, created_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ISSUED', ?, ?)`
      ).run(
        statementId,
        statementNumber,
        outletId,
        cust.id,
        projectId,
        ymd,
        dueDateIso,
        totalBalanceSatang,
        input.notes?.trim() ?? '',
        input.createdByUserId
      );

      const insertItem = db.prepare(
        `INSERT INTO ar_billing_statement_items (statement_id, ar_invoice_id, snapshot_balance_satang)
         VALUES (?, ?, ?)`
      );
      for (const cr of candidateRows) {
        insertItem.run(statementId, cr.id, Number(cr.balanceSatang));
      }

      return this.getArBillingStatementByIdOnDb(db, statementId)!;
    });
  }

  // --------------------------------------------------------------------------
  // 4. Partial Returns & Credit Notes (`CN-YYYYMMDD-XXXX`)
  // --------------------------------------------------------------------------
  public getSalesReturnByIdOnDb(db: DatabaseSync, salesReturnId: string): SalesReturnDto | null {
    const r = db
      .prepare(
        `SELECT
           sr.id, sr.credit_note_number AS creditNoteNumber, sr.entry_kind AS entryKind,
           sr.reversal_of_return_id AS reversalOfReturnId,
           EXISTS(SELECT 1 FROM sales_returns rev WHERE rev.reversal_of_return_id = sr.id) AS isReversed,
           sr.sales_order_id AS salesOrderId, so.receipt_number AS originalReceiptNumber,
           COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no) AS originalTaxInvoiceNo,
           sr.outlet_id AS outletId, sr.terminal_id AS terminalId, sr.shift_id AS shiftId,
           sr.customer_id AS customerId,
           COALESCE(c.name, cm.customer_name_snapshot, '') AS customerName,
           sr.refund_method AS refundMethod,
           sr.gross_items_return_satang AS grossItemsReturnSatang,
           sr.prorated_bill_discount_satang AS proratedBillDiscountSatang,
           sr.restocking_fee_satang AS restockingFeeSatang,
           sr.subtotal_refund_satang AS subtotalRefundSatang,
           sr.tax_refund_satang AS taxRefundSatang,
           sr.total_refund_satang AS totalRefundSatang,
           sr.reason, sr.linked_cash_movement_id AS linkedCashMovementId,
           sr.authorized_by_manager_id AS authorizedByManagerId,
           sr.performed_by AS performedBy, sr.created_at AS createdAt
         FROM sales_returns sr
         JOIN sales_orders so ON so.id = sr.sales_order_id
         LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
         LEFT JOIN customers c ON c.id = sr.customer_id
         WHERE sr.id = ?`
      )
      .get(salesReturnId) as Record<string, unknown> | undefined;
    if (!r) return null;

    const itemRows = db
      .prepare(
        `SELECT
           sri.id, sri.sales_return_id AS salesReturnId,
           sri.sales_order_item_id AS salesOrderItemId, sri.variant_id AS variantId,
           v.sku, i.name AS itemName, v.variant_name AS variantName,
           sri.sold_uom_name AS soldUomName, sri.return_condition AS returnCondition,
           sri.returned_sold_qty_milli AS returnedSoldQtyMilli,
           sri.returned_base_qty_milli AS returnedBaseQtyMilli,
           sri.gross_line_return_satang AS grossLineReturnSatang,
           sri.prorated_discount_satang AS proratedDiscountSatang,
           sri.net_refund_line_satang AS netRefundLineSatang,
           sri.restored_cogs_micro_baht AS restoredCogsMicroBaht
         FROM sales_return_items sri
         JOIN item_variants v ON v.id = sri.variant_id
         JOIN items i ON i.id = v.item_id
         WHERE sri.sales_return_id = ?
         ORDER BY sri.rowid ASC`
      )
      .all(salesReturnId) as Array<Record<string, unknown>>;

    const items: SalesReturnItemDto[] = itemRows.map((ir) => ({
      id: String(ir.id),
      salesReturnId: String(ir.salesReturnId),
      salesOrderItemId: String(ir.salesOrderItemId),
      variantId: String(ir.variantId),
      sku: String(ir.sku),
      itemName: String(ir.itemName),
      variantName: String(ir.variantName),
      soldUomName: String(ir.soldUomName),
      returnCondition: String(ir.returnCondition) as ReturnItemCondition,
      returnedSoldQtyMilli: Number(ir.returnedSoldQtyMilli),
      returnedBaseQtyMilli: Number(ir.returnedBaseQtyMilli),
      grossLineReturnSatang: Number(ir.grossLineReturnSatang),
      proratedDiscountSatang: Number(ir.proratedDiscountSatang),
      netRefundLineSatang: Number(ir.netRefundLineSatang),
      restoredCogsMicroBaht: Number(ir.restoredCogsMicroBaht),
    }));

    return {
      id: String(r.id),
      creditNoteNumber: String(r.creditNoteNumber),
      entryKind: String(r.entryKind) as 'ORIGINAL' | 'REVERSAL',
      reversalOfReturnId:
        r.reversalOfReturnId === null || r.reversalOfReturnId === undefined
          ? null
          : String(r.reversalOfReturnId),
      isReversed: Number(r.isReversed ?? 0) === 1,
      salesOrderId: String(r.salesOrderId),
      originalReceiptNumber: String(r.originalReceiptNumber),
      originalTaxInvoiceNo:
        r.originalTaxInvoiceNo === null || r.originalTaxInvoiceNo === undefined
          ? null
          : String(r.originalTaxInvoiceNo),
      outletId: String(r.outletId),
      terminalId: String(r.terminalId),
      shiftId: String(r.shiftId),
      customerId:
        r.customerId === null || r.customerId === undefined ? null : String(r.customerId),
      customerName: String(r.customerName ?? ''),
      refundMethod: String(r.refundMethod) as SalesReturnDto['refundMethod'],
      grossItemsReturnSatang: Number(r.grossItemsReturnSatang),
      proratedBillDiscountSatang: Number(r.proratedBillDiscountSatang),
      restockingFeeSatang: Number(r.restockingFeeSatang),
      subtotalRefundSatang: Number(r.subtotalRefundSatang),
      taxRefundSatang: Number(r.taxRefundSatang),
      totalRefundSatang: Number(r.totalRefundSatang),
      reason: String(r.reason),
      linkedCashMovementId:
        r.linkedCashMovementId === null || r.linkedCashMovementId === undefined
          ? null
          : String(r.linkedCashMovementId),
      authorizedByManagerId: String(r.authorizedByManagerId),
      performedBy: String(r.performedBy),
      createdAt: String(r.createdAt),
      items,
    };
  }

  public getSalesReturnById(salesReturnId: string): SalesReturnDto | null {
    return this.host.executeRead((db) => this.getSalesReturnByIdOnDb(db, salesReturnId));
  }

  public listSalesReturns(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string,
    limit = 50
  ): SalesReturnDto[] {
    const clamped = Math.max(1, Math.min(200, limit));
    return this.host.executeRead((db) => {
      const ids = db
        .prepare(
          `SELECT id FROM sales_returns
           WHERE outlet_id = ? AND (? IS NULL OR sales_order_id = ?)
           ORDER BY created_at DESC, rowid DESC LIMIT ?`
        )
        .all(outletId, salesOrderId ?? null, salesOrderId ?? null, clamped) as Array<{ id: string }>;
      return ids
        .map((r) => this.getSalesReturnByIdOnDb(db, r.id))
        .filter((sr): sr is SalesReturnDto => sr !== null);
    });
  }

  /**
   * Executes a Partial Return + Credit Note (`CN-YYYYMMDD-XXXX`) with:
   * - Mandatory Manager/Owner authorization
   * - Exact `BigInt` Bill-Discount Proration + Restocking Fee
   * - Double-entry `RESELLABLE` vs `DAMAGED` inventory ledger accounting
   * - Cash Drawer `PAID_OUT` OR `AR_CREDIT_OFFSET` OR `BANK_TRANSFER`
   */
  public async createPartialSalesReturn(input: {
    salesOrderId: string;
    outletId: string;
    terminalId: string;
    shiftId?: string | undefined;
    idempotencyKey?: string | undefined;
    refundMethod: 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET';
    restockingFeeSatang?: number | undefined;
    reason: string;
    performedByUserId: string;
    authorizedByManagerId: string;
    items: ReadonlyArray<SalesReturnItemInput>;
  }): Promise<SalesReturnDto> {
    if (!input.authorizedByManagerId?.trim()) {
      throw new Error('HTTP 403 Partial sales return requires Manager/Owner authorization');
    }
    if (!VALID_REFUND_METHODS.has(String(input.refundMethod))) {
      throw new Error(`HTTP 400 Invalid refundMethod: ${String(input.refundMethod)}`);
    }
    const cleanReason = input.reason?.trim() ?? '';
    if (!cleanReason) {
      throw new Error('HTTP 400 Return reason is required');
    }
    if (!Array.isArray(input.items) || input.items.length === 0) {
      throw new Error('HTTP 400 Partial sales return requires at least 1 item');
    }
    const restockingFeeSatang = assertNonNegativeSafeInt(
      input.restockingFeeSatang ?? 0,
      'restockingFeeSatang'
    );

    return this.host.executeWriteImmediate((db) => {
      const cleanIdem = input.idempotencyKey?.trim() || null;
      if (cleanIdem) {
        const existingByIdem = db
          .prepare(`SELECT id, outlet_id AS outletId FROM sales_returns WHERE idempotency_key = ?`)
          .get(cleanIdem) as { id?: string; outletId?: string } | undefined;
        if (existingByIdem?.id) {
          if (existingByIdem.outletId !== input.outletId) {
            throw new Error('HTTP 403 Forbidden: Idempotency key belongs to another outlet');
          }
          return this.getSalesReturnByIdOnDb(db, existingByIdem.id)!;
        }
      }

      const shiftId = this.requireActiveOpenShiftOnDb(
        db,
        input.outletId,
        input.terminalId,
        input.shiftId
      );
      const fiscal = this.host.getFiscalConfigOnDb(db);

      const orderRow = db
        .prepare(
          `SELECT so.id, so.outlet_id AS outletId, so.status, so.receipt_number AS receiptNumber,
                  so.tax_mode AS taxMode, so.subtotal_satang AS subtotalSatang,
                  so.discount_satang AS discountSatang, so.total_satang AS totalSatang,
                  cm.customer_id AS customerId,
                  cm.merchandise_subtotal_satang AS merchandiseSubtotalSatang,
                  cm.cutting_fee_total_satang AS cuttingFeeTotalSatang,
                  cm.delivery_fee_satang AS deliveryFeeSatang,
                  cm.delivery_fee_taxable AS deliveryFeeTaxable
           FROM sales_orders so
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           WHERE so.id = ?`
        )
        .get(input.salesOrderId) as Record<string, unknown> | undefined;
      if (!orderRow) {
        throw new Error(`HTTP 404 Sales order not found: ${input.salesOrderId}`);
      }
      if (String(orderRow.outletId) !== input.outletId) {
        throw new Error(`HTTP 403 Sales order belongs to another outlet`);
      }
      if (String(orderRow.status) !== 'COMPLETED') {
        throw new Error(
          `HTTP 409 Cannot create partial return on order with status '${String(orderRow.status)}'`
        );
      }

      // Retrieve manual discount (excluding LAK cash rounding discount if logged)
      const roundingRow = db
        .prepare(
          `SELECT new_value_redacted AS payload
           FROM security_audit_logs
           WHERE event_type = 'CASH_ROUNDING_DISCOUNT' AND target_key = ?
           ORDER BY id DESC LIMIT 1`
        )
        .get(input.salesOrderId) as { payload?: string } | undefined;
      let orderManualDiscountSatang = Number(orderRow.discountSatang ?? 0);
      if (roundingRow?.payload) {
        try {
          const parsed = JSON.parse(roundingRow.payload) as { manualDiscountSatang?: number };
          if (typeof parsed.manualDiscountSatang === 'number') {
            orderManualDiscountSatang = parsed.manualDiscountSatang;
          }
        } catch {
          // ignore legacy format
        }
      }

      const sumItemsSubRow = db
        .prepare(
          `SELECT COALESCE(SUM(line_total_satang), 0) AS itemsSub
           FROM sales_order_items WHERE sales_order_id = ?`
        )
        .get(input.salesOrderId) as { itemsSub: number };
      const orderMerchSub =
        Number(orderRow.merchandiseSubtotalSatang ?? 0) > 0
          ? Number(orderRow.merchandiseSubtotalSatang)
          : Number(sumItemsSubRow.itemsSub);
      const orderCutTotal = Number(orderRow.cuttingFeeTotalSatang ?? 0);
      const orderDeliveryTaxable = Number(orderRow.deliveryFeeTaxable ?? 0) === 1;
      const orderSubtotalSatang = Number(orderRow.subtotalSatang ?? 0);
      // True discount denominator: match what the bill-level manual discount was originally applied against
      const orderDiscountBaseSatang = orderDeliveryTaxable
        ? orderSubtotalSatang > 0
          ? orderSubtotalSatang
          : orderMerchSub + orderCutTotal
        : orderMerchSub + orderCutTotal > 0
          ? orderMerchSub + orderCutTotal
          : orderSubtotalSatang;

      let grossItemsReturnSatang = 0;
      const requestedCumulativeByItemId = new Map<string, number>();
      const preparedReturnLines: Array<{
        salesOrderItemId: string;
        variantId: string;
        trackStock: boolean;
        soldUomName: string;
        returnCondition: ReturnItemCondition;
        returnedSoldQtyMilli: number;
        returnedBaseQtyMilli: number;
        grossLineReturnSatang: number;
        unitCostMicroBaht: number;
        restoredCogsMicroBaht: number;
      }> = [];

      for (const reqItem of input.items) {
        const retSoldQty = assertPositiveSafeInt(
          reqItem.returnedSoldQtyMilli,
          'items[].returnedSoldQtyMilli'
        );
        const condition: ReturnItemCondition = reqItem.returnCondition ?? 'RESELLABLE';
        if (condition !== 'RESELLABLE' && condition !== 'DAMAGED') {
          throw new Error(`HTTP 400 Invalid returnCondition: ${String(condition)}`);
        }

        const soi = db
          .prepare(
            `SELECT soi.id, soi.variant_id AS variantId, soi.quantity_milli AS orderedBaseQtyMilli,
                    soi.line_total_satang AS lineTotalSatang, soi.line_cogs_micro_baht AS lineCogsMicroBaht,
                    i.is_composite AS isComposite, i.use_production AS useProduction,
                    i.unit_name AS baseUnitName, i.track_stock AS trackStock, i.name AS itemName,
                    um.sold_uom_name AS soldUomName,
                    um.sold_qty_milli AS orderedSoldQtyMilli,
                    um.conversion_factor_milli AS conversionFactorMilli,
                    um.cutting_fee_satang AS cuttingFeeSatang
             FROM sales_order_items soi
             JOIN item_variants v ON v.id = soi.variant_id
             JOIN items i ON i.id = v.item_id
             LEFT JOIN sales_order_item_uom_meta um ON um.sales_order_item_id = soi.id
             WHERE soi.id = ? AND soi.sales_order_id = ?`
          )
          .get(reqItem.salesOrderItemId, input.salesOrderId) as Record<string, unknown> | undefined;
        if (!soi) {
          throw new Error(
            `HTTP 404 Sales order item '${reqItem.salesOrderItemId}' not found on order ${input.salesOrderId}`
          );
        }
        if (Number(soi.isComposite ?? 0) === 1 && Number(soi.useProduction ?? 0) === 0) {
          throw new Error(
            `HTTP 409 Cannot partially return unproduced composite BOM item '${String(soi.itemName)}'; void the full order instead`
          );
        }

        const orderedSoldQty = Number(soi.orderedSoldQtyMilli ?? soi.orderedBaseQtyMilli);
        const orderedBaseQty = Number(soi.orderedBaseQtyMilli);
        const factor = Number(soi.conversionFactorMilli ?? 1_000);
        const soldUomName = String(soi.soldUomName ?? soi.baseUnitName);

        const prevRetRow = db
          .prepare(
            `SELECT COALESCE(SUM(
               CASE WHEN sr.entry_kind = 'REVERSAL' THEN -sri.returned_sold_qty_milli ELSE sri.returned_sold_qty_milli END
             ), 0) AS netRetSold
             FROM sales_return_items sri
             JOIN sales_returns sr ON sr.id = sri.sales_return_id
             WHERE sri.sales_order_item_id = ?`
          )
          .get(reqItem.salesOrderItemId) as { netRetSold: number };
        const alreadyReturnedSold = Math.max(0, Number(prevRetRow.netRetSold ?? 0));
        const nextCumulativeReq =
          (requestedCumulativeByItemId.get(reqItem.salesOrderItemId) ?? 0) + retSoldQty;
        if (alreadyReturnedSold + nextCumulativeReq > orderedSoldQty) {
          throw new Error(
            `HTTP 409 Return quantity (${nextCumulativeReq}) exceeds remaining returnable quantity (${orderedSoldQty - alreadyReturnedSold}) for '${String(soi.itemName)}'`
          );
        }
        requestedCumulativeByItemId.set(reqItem.salesOrderItemId, nextCumulativeReq);

        const returnedBaseQtyMilli = convertSoldPackToBaseMilli(retSoldQty, factor);
        // Gross return excludes non-refundable cutting fee already performed
        const refundableLineGross = Math.max(
          0,
          Number(soi.lineTotalSatang) - Number(soi.cuttingFeeSatang ?? 0)
        );
        const grossLineReturnSatang = roundMinorToCurrencyUnit(
          toSafeFixedPointNumber(
            roundDivBigInt(
              BigInt(refundableLineGross) * BigInt(retSoldQty),
              BigInt(orderedSoldQty)
            )
          ),
          fiscal.currencyCode
        );
        grossItemsReturnSatang += grossLineReturnSatang;

        const restoredCogsMicroBaht = toSafeFixedPointNumber(
          roundDivBigInt(
            BigInt(Number(soi.lineCogsMicroBaht ?? 0)) * BigInt(returnedBaseQtyMilli),
            BigInt(orderedBaseQty)
          )
        );
        const unitCostMicroBaht =
          returnedBaseQtyMilli > 0
            ? toSafeFixedPointNumber(
                roundDivBigInt(
                  BigInt(restoredCogsMicroBaht) * SCALE_MILLI,
                  BigInt(returnedBaseQtyMilli)
                )
              )
            : 0;

        preparedReturnLines.push({
          salesOrderItemId: String(soi.id),
          variantId: String(soi.variantId),
          trackStock: Number(soi.trackStock ?? 1) === 1,
          soldUomName,
          returnCondition: condition,
          returnedSoldQtyMilli: retSoldQty,
          returnedBaseQtyMilli,
          grossLineReturnSatang,
          unitCostMicroBaht,
          restoredCogsMicroBaht,
        });
      }

      const refundBreakdown = computeProratedReturnRefund({
        grossItemsReturnSatang,
        orderMerchandiseSubtotalSatang: orderDiscountBaseSatang,
        orderManualDiscountSatang,
        restockingFeeSatang,
        vatRateBps: fiscal.vatRateBps,
        taxMode: String(orderRow.taxMode) as TaxMode,
        currencyCode: fiscal.currencyCode,
      });
      if (refundBreakdown.totalRefundSatang <= 0) {
        throw new Error(
          'HTTP 400 Net totalRefundSatang after prorated discount and restocking fee must be > 0'
        );
      }

      // Guard cumulative net refunded amount across all CNs on this order <= original order totalSatang
      const prevRefundRow = db
        .prepare(
          `SELECT COALESCE(SUM(
             CASE WHEN entry_kind = 'REVERSAL' THEN -total_refund_satang ELSE total_refund_satang END
           ), 0) AS netRefunded
           FROM sales_returns
           WHERE sales_order_id = ?`
        )
        .get(input.salesOrderId) as { netRefunded: number };
      const prevNetRefunded = Math.max(0, Number(prevRefundRow.netRefunded ?? 0));
      const orderTotalSatang = Number(orderRow.totalSatang ?? 0);
      if (prevNetRefunded + refundBreakdown.totalRefundSatang > orderTotalSatang) {
        throw new Error(
          `HTTP 409 Cumulative refund (${prevNetRefunded + refundBreakdown.totalRefundSatang}) exceeds original order total (${orderTotalSatang})`
        );
      }

      const { compact } = this.getLocalDateCompactOnDb(db);
      const returnId = `SRN-${randomUUID()}`;
      const creditNoteNumber = nextSequentialDocNumberOnDb(
        db,
        'sales_returns',
        'credit_note_number',
        'CN',
        compact
      );

      // Handle financial refund leg (`CASH` vs `AR_CREDIT_OFFSET` vs `BANK_TRANSFER`)
      let linkedCashMovementId: string | null = null;
      if (input.refundMethod === 'CASH') {
        linkedCashMovementId = `CDM-CN-${randomUUID()}`;
        db.prepare(
          `INSERT INTO cash_drawer_movements (
             id, shift_id, movement_type, amount_satang, reason, performed_by
           ) VALUES (?, ?, 'PAID_OUT', ?, ?, ?)`
        ).run(
          linkedCashMovementId,
          shiftId,
          refundBreakdown.totalRefundSatang,
          `คืนเงินสดใบลดหนี้ ${creditNoteNumber} อ้างอิง ${String(orderRow.receiptNumber)} (${cleanReason})`,
          input.performedByUserId
        );
        db.prepare(
          `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ? WHERE id = ?`
        ).run(refundBreakdown.totalRefundSatang, shiftId);
      } else if (input.refundMethod === 'AR_CREDIT_OFFSET') {
        const arInv = db
          .prepare(
            `SELECT id, customer_id AS customerId, balance_satang AS balanceSatang, credit_note_satang AS creditNoteSatang,
                    paid_satang AS paidSatang, wht_settled_satang AS wht, discount_settled_satang AS disc,
                    status
             FROM ar_invoices WHERE sales_order_id = ?`
          )
          .get(input.salesOrderId) as Record<string, unknown> | undefined;
        if (!arInv || String(arInv.status) === 'VOIDED') {
          throw new Error(
            'HTTP 400 Sales order has no active AR invoice for AR_CREDIT_OFFSET; use CASH or BANK_TRANSFER refund'
          );
        }
        const curBal = Number(arInv.balanceSatang);
        if (refundBreakdown.totalRefundSatang > curBal) {
          throw new Error(
            `HTTP 409 Credit Note refund (${refundBreakdown.totalRefundSatang}) exceeds remaining AR balance (${curBal})`
          );
        }
        const nextBal = curBal - refundBreakdown.totalRefundSatang;
        const nextCn = Number(arInv.creditNoteSatang ?? 0) + refundBreakdown.totalRefundSatang;
        const nextStatus = nextBal === 0 ? 'PAID' : 'PARTIAL';
        db.prepare(
          `UPDATE ar_invoices
           SET credit_note_satang = ?, balance_satang = ?, status = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`
        ).run(nextCn, nextBal, nextStatus, String(arInv.id));

        if (nextBal === 0) {
          db.prepare(
            `UPDATE ar_billing_statements
             SET status = 'SETTLED'
             WHERE customer_id = ? AND status = 'ISSUED'
               AND NOT EXISTS (
                 SELECT 1 FROM ar_billing_statement_items si
                 JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
                 WHERE si.statement_id = ar_billing_statements.id
                   AND ai.balance_satang > 0
               )`
          ).run(String(arInv.customerId));
        }
      }

      db.prepare(
        `INSERT INTO sales_returns (
           id, credit_note_number, entry_kind, reversal_of_return_id,
           sales_order_id, outlet_id, terminal_id, shift_id, customer_id,
           refund_method, gross_items_return_satang, prorated_bill_discount_satang,
           restocking_fee_satang, subtotal_refund_satang, tax_refund_satang,
           total_refund_satang, reason, linked_cash_movement_id,
           authorized_by_manager_id, performed_by, idempotency_key
         ) VALUES (?, ?, 'ORIGINAL', NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        returnId,
        creditNoteNumber,
        input.salesOrderId,
        input.outletId,
        input.terminalId,
        shiftId,
        orderRow.customerId === null || orderRow.customerId === undefined
          ? null
          : String(orderRow.customerId),
        input.refundMethod,
        refundBreakdown.grossItemsReturnSatang,
        refundBreakdown.proratedBillDiscountSatang,
        refundBreakdown.restockingFeeSatang,
        refundBreakdown.subtotalRefundSatang,
        refundBreakdown.taxRefundSatang,
        refundBreakdown.totalRefundSatang,
        cleanReason,
        linkedCashMovementId,
        input.authorizedByManagerId,
        input.performedByUserId,
        cleanIdem
      );

      // Insert return lines & execute double-entry inventory restoration (`RESELLABLE` vs `DAMAGED`)
      const insertSri = db.prepare(
        `INSERT INTO sales_return_items (
           id, sales_return_id, sales_order_item_id, variant_id, sold_uom_name,
           return_condition, returned_sold_qty_milli, returned_base_qty_milli,
           gross_line_return_satang, prorated_discount_satang, net_refund_line_satang,
           restored_cogs_micro_baht
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const getLevel = db.prepare(
        `SELECT in_stock_milli, average_cost_micro_baht FROM inventory_levels WHERE outlet_id = ? AND variant_id = ?`
      );
      const upsertLevel = db.prepare(
        `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
           in_stock_milli = excluded.in_stock_milli,
           average_cost_micro_baht = excluded.average_cost_micro_baht,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );
      const insertInvTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );

      // Create ONE shared DAMAGED stock_adjustments header for the entire Credit Note if any tracked item is DAMAGED
      let sharedDamagedAdjId: string | null = null;
      const hasTrackedDamaged = preparedReturnLines.some(
        (pl) => pl.trackStock && pl.returnedBaseQtyMilli > 0 && pl.returnCondition === 'DAMAGED'
      );
      if (hasTrackedDamaged) {
        sharedDamagedAdjId = `ADJ-DMG-${randomUUID()}`;
        db.prepare(
          `INSERT INTO stock_adjustments (
             id, adjustment_number, outlet_id, reason_code, notes, created_by
           ) VALUES (?, ?, ?, 'DAMAGED', ?, ?)`
        ).run(
          sharedDamagedAdjId,
          `DMG-${creditNoteNumber}`,
          input.outletId,
          `รับคืนของชำรุดจาก ${creditNoteNumber}`,
          input.performedByUserId
        );
      }

      const lineDiscShares = distributeBoundedIntegerShares(
        refundBreakdown.proratedBillDiscountSatang,
        preparedReturnLines.map((pl) => pl.grossLineReturnSatang),
        preparedReturnLines.map((pl) => pl.grossLineReturnSatang),
        fiscal.currencyCode === 'LAK' ? 100 : 1
      );

      preparedReturnLines.forEach((pl, idx) => {
        const lineProratedDisc = lineDiscShares[idx] ?? 0;
        const netRefundLineSatang = Math.max(0, pl.grossLineReturnSatang - lineProratedDisc);

        insertSri.run(
          `SRI-${randomUUID()}`,
          returnId,
          pl.salesOrderItemId,
          pl.variantId,
          pl.soldUomName,
          pl.returnCondition,
          pl.returnedSoldQtyMilli,
          pl.returnedBaseQtyMilli,
          pl.grossLineReturnSatang,
          lineProratedDisc,
          netRefundLineSatang,
          pl.restoredCogsMicroBaht
        );

        if (pl.trackStock && pl.returnedBaseQtyMilli > 0) {
          const lvl = getLevel.get(input.outletId, pl.variantId) as
            | { in_stock_milli: number; average_cost_micro_baht: number }
            | undefined;
          const stockBefore = Number(lvl?.in_stock_milli ?? 0);
          const macBefore = Number(lvl?.average_cost_micro_baht ?? pl.unitCostMicroBaht);
          const stockAfterReturn = stockBefore + pl.returnedBaseQtyMilli;

          insertInvTx.run(
            `TX-${randomUUID()}`,
            input.outletId,
            pl.variantId,
            'VOID_RETURN',
            pl.returnedBaseQtyMilli,
            stockBefore,
            stockAfterReturn,
            pl.unitCostMicroBaht,
            'SALES_RETURN',
            returnId,
            input.performedByUserId
          );

          if (pl.returnCondition === 'DAMAGED' && sharedDamagedAdjId) {
            // Double-entry scrap write-off: keep sellable stock AND sellable MAC completely intact!
            db.prepare(
              `INSERT INTO stock_adjustment_items (
                 id, stock_adjustment_id, variant_id, quantity_delta_milli, unit_cost_micro_baht
               ) VALUES (?, ?, ?, ?, ?)`
            ).run(
              `ADJI-${randomUUID()}`,
              sharedDamagedAdjId,
              pl.variantId,
              -pl.returnedBaseQtyMilli,
              pl.unitCostMicroBaht
            );
            insertInvTx.run(
              `TX-${randomUUID()}`,
              input.outletId,
              pl.variantId,
              'ADJUSTMENT',
              -pl.returnedBaseQtyMilli,
              stockAfterReturn,
              stockBefore,
              pl.unitCostMicroBaht,
              'STOCK_ADJUSTMENT',
              sharedDamagedAdjId,
              input.performedByUserId
            );
            upsertLevel.run(
              `INV-${input.outletId}-${pl.variantId}`,
              input.outletId,
              pl.variantId,
              stockBefore,
              macBefore
            );
          } else {
            const macAfterReturn = computeNewMovingAverageCost(
              stockBefore,
              macBefore,
              pl.returnedBaseQtyMilli,
              pl.unitCostMicroBaht
            );
            upsertLevel.run(
              `INV-${input.outletId}-${pl.variantId}`,
              input.outletId,
              pl.variantId,
              stockAfterReturn,
              macAfterReturn
            );
          }
        }
      });

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('PARTIAL_RETURN_CN_ISSUED', ?, ?, ?, ?, ?)`
      ).run(
        input.authorizedByManagerId,
        input.terminalId,
        input.salesOrderId,
        String(orderRow.receiptNumber),
        `${creditNoteNumber}:refund=${refundBreakdown.totalRefundSatang}`
      );

      return this.getSalesReturnByIdOnDb(db, returnId)!;
    });
  }

  /**
   * Appends an immutable `REVERSAL` entry in `sales_returns` to cancel a mistakenly issued Credit Note (`CN-`).
   */
  public async reverseSalesReturn(input: {
    salesReturnId: string;
    outletId: string;
    terminalId: string;
    shiftId?: string | undefined;
    reason: string;
    performedByUserId: string;
    authorizedByManagerId: string;
  }): Promise<SalesReturnDto> {
    if (!input.authorizedByManagerId?.trim()) {
      throw new Error('HTTP 403 Credit note reversal requires Manager/Owner authorization');
    }
    const cleanReason = input.reason?.trim() ?? '';
    if (!cleanReason) {
      throw new Error('HTTP 400 Reversal reason is required');
    }
    return this.host.executeWriteImmediate((db) => {
      const orig = this.getSalesReturnByIdOnDb(db, input.salesReturnId.trim());
      if (!orig) {
        throw new Error(`HTTP 404 Sales return not found: ${input.salesReturnId}`);
      }
      if (orig.outletId !== input.outletId) {
        throw new Error(
          `HTTP 403 Forbidden: Credit note ${orig.creditNoteNumber} belongs to another outlet`
        );
      }
      if (orig.entryKind === 'REVERSAL') {
        throw new Error('HTTP 409 Cannot reverse a REVERSAL credit note');
      }
      if (orig.isReversed) {
        throw new Error(`HTTP 409 Credit note ${orig.creditNoteNumber} has already been reversed`);
      }

      const shiftId = this.requireActiveOpenShiftOnDb(
        db,
        input.outletId,
        input.terminalId,
        input.shiftId
      );
      const { compact } = this.getLocalDateCompactOnDb(db);
      const revId = `SRN-REV-${randomUUID()}`;
      const revCnNumber = nextSequentialDocNumberOnDb(
        db,
        'sales_returns',
        'credit_note_number',
        'CN-REV',
        compact
      );

      let linkedCashMovementId: string | null = null;
      if (orig.refundMethod === 'CASH') {
        linkedCashMovementId = `CDM-CNREV-${randomUUID()}`;
        db.prepare(
          `INSERT INTO cash_drawer_movements (
             id, shift_id, movement_type, amount_satang, reason, performed_by
           ) VALUES (?, ?, 'PAID_IN', ?, ?, ?)`
        ).run(
          linkedCashMovementId,
          shiftId,
          orig.totalRefundSatang,
          `ยกเลิกใบลดหนี้ ${orig.creditNoteNumber} (${cleanReason})`,
          input.performedByUserId
        );
        db.prepare(
          `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ? WHERE id = ?`
        ).run(orig.totalRefundSatang, shiftId);
      } else if (orig.refundMethod === 'AR_CREDIT_OFFSET') {
        const arInv = db
          .prepare(
            `SELECT id, customer_id AS customerId, status, balance_satang AS bal, credit_note_satang AS cn, paid_satang AS paid,
                    wht_settled_satang AS wht, discount_settled_satang AS disc
             FROM ar_invoices WHERE sales_order_id = ?`
          )
          .get(orig.salesOrderId) as
          | {
              id: string;
              customerId: string;
              status: string;
              bal: number;
              cn: number;
              paid: number;
              wht: number;
              disc: number;
            }
          | undefined;
        if (!arInv || arInv.status === 'VOIDED') {
          throw new Error(
            `HTTP 409 Cannot reverse AR_CREDIT_OFFSET credit note ${orig.creditNoteNumber} because linked AR invoice is VOIDED or missing`
          );
        }
        const nextCn = Math.max(0, Number(arInv.cn) - orig.totalRefundSatang);
        const nextBal = Number(arInv.bal) + orig.totalRefundSatang;
        const nextStatus =
          Number(arInv.paid) + Number(arInv.wht) + Number(arInv.disc) + nextCn > 0
            ? 'PARTIAL'
            : 'OPEN';
        db.prepare(
          `UPDATE ar_invoices
           SET credit_note_satang = ?, balance_satang = ?, status = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
           WHERE id = ?`
        ).run(nextCn, nextBal, nextStatus, arInv.id);

        db.prepare(
          `UPDATE ar_billing_statements
           SET status = 'ISSUED'
           WHERE customer_id = ? AND status = 'SETTLED'
             AND EXISTS (
               SELECT 1 FROM ar_billing_statement_items si
               JOIN ar_invoices ai ON ai.id = si.ar_invoice_id
               WHERE si.statement_id = ar_billing_statements.id
                 AND ai.balance_satang > 0
             )`
        ).run(arInv.customerId);
      }

      db.prepare(
        `INSERT INTO sales_returns (
           id, credit_note_number, entry_kind, reversal_of_return_id,
           sales_order_id, outlet_id, terminal_id, shift_id, customer_id,
           refund_method, gross_items_return_satang, prorated_bill_discount_satang,
           restocking_fee_satang, subtotal_refund_satang, tax_refund_satang,
           total_refund_satang, reason, linked_cash_movement_id,
           authorized_by_manager_id, performed_by
         ) VALUES (?, ?, 'REVERSAL', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        revId,
        revCnNumber,
        orig.id,
        orig.salesOrderId,
        input.outletId,
        input.terminalId,
        shiftId,
        orig.customerId,
        orig.refundMethod,
        orig.grossItemsReturnSatang,
        orig.proratedBillDiscountSatang,
        orig.restockingFeeSatang,
        orig.subtotalRefundSatang,
        orig.taxRefundSatang,
        orig.totalRefundSatang,
        `REVERSAL of ${orig.creditNoteNumber}: ${cleanReason}`,
        linkedCashMovementId,
        input.authorizedByManagerId,
        input.performedByUserId
      );

      for (const item of orig.items) {
        db.prepare(
          `INSERT INTO sales_return_items (
             id, sales_return_id, sales_order_item_id, variant_id, sold_uom_name,
             return_condition, returned_sold_qty_milli, returned_base_qty_milli,
             gross_line_return_satang, prorated_discount_satang, net_refund_line_satang,
             restored_cogs_micro_baht
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          `SRI-${randomUUID()}`,
          revId,
          item.salesOrderItemId,
          item.variantId,
          item.soldUomName,
          item.returnCondition,
          item.returnedSoldQtyMilli,
          item.returnedBaseQtyMilli,
          item.grossLineReturnSatang,
          item.proratedDiscountSatang,
          item.netRefundLineSatang,
          item.restoredCogsMicroBaht
        );

        // If original return was RESELLABLE, re-deduct restored sellable stock
        if (item.returnCondition === 'RESELLABLE' && item.returnedBaseQtyMilli > 0) {
          const trackRow = db
            .prepare(
              `SELECT i.track_stock AS trackStock FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?`
            )
            .get(item.variantId) as { trackStock?: number } | undefined;
          if (Number(trackRow?.trackStock ?? 1) === 1) {
            const lvl = db
              .prepare(
                `SELECT in_stock_milli, average_cost_micro_baht FROM inventory_levels WHERE outlet_id = ? AND variant_id = ?`
              )
              .get(input.outletId, item.variantId) as
              | { in_stock_milli: number; average_cost_micro_baht: number }
              | undefined;
            const stockBefore = Number(lvl?.in_stock_milli ?? 0);
            const mac = Number(lvl?.average_cost_micro_baht ?? 0);
            const stockAfter = stockBefore - item.returnedBaseQtyMilli;
            db.prepare(
              `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
                 in_stock_milli = excluded.in_stock_milli,
                 updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
            ).run(`INV-${input.outletId}-${item.variantId}`, input.outletId, item.variantId, stockAfter, mac);
            db.prepare(
              `INSERT INTO inventory_transactions (
                 id, outlet_id, variant_id, transaction_type, quantity_change_milli,
                 stock_before_milli, stock_after_milli, unit_cost_micro_baht,
                 reference_type, reference_id, performed_by
               ) VALUES (?, ?, ?, 'SALE_DIRECT', ?, ?, ?, ?, 'SALES_RETURN_REVERSAL', ?, ?)`
            ).run(
              `TX-${randomUUID()}`,
              input.outletId,
              item.variantId,
              -item.returnedBaseQtyMilli,
              stockBefore,
              stockAfter,
              mac,
              revId,
              input.performedByUserId
            );
          }
        }
      }

      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('SALES_RETURN_REVERSED', ?, ?, ?, ?, ?)`
      ).run(
        input.authorizedByManagerId,
        input.terminalId,
        orig.id,
        orig.creditNoteNumber,
        `${revCnNumber}:${cleanReason}`
      );

      return this.getSalesReturnByIdOnDb(db, revId)!;
    });
  }
}
