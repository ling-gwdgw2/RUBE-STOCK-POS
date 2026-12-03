/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: SalesShiftDomain
 * Extracted from sqlite-engine.ts (Stage R3).
 */

import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  computeNewMovingAverageCost,
  type MicroBaht,
  type MilliUnit,
  type Satang,
  type TaxMode,
  roundDivBigInt,
  SCALE_MILLI,
} from '../../../../shared-contracts/src/fixed-point.ts';
import {
  type FxCashTenderDetailDto,
  computeOrderFinancialTotals,
  foreignMinorToBaseLakMinor,
  formatDateInTimeZoneYyyyMmDd,
  getFxRateForCurrency,
  getStoreTimeZone,
  normalizeForeignTenderCurrency,
} from '../../../../shared-contracts/src/currency.ts';
import { sanitizeGuestText } from '../../../../shared-contracts/src/qr-ordering.ts';
import {
  calculateOrderLineDeductions,
  type CheckoutOrderRequest,
  type ComponentRole,
  type HeldBillRecordDto,
  type ItemVariantDto,
  type ModifierDto,
  type PosShiftDto,
  type StockDeductionEntry,
} from '../../../../shared-contracts/src/ipc-commands.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';
import {
  type CashDrawerMovementRecord,
  type CheckoutOrderLineSummary,
  type CheckoutOrderResult,
  type ClosePosShiftBlindDropInput,
  type OpenPosShiftInput,
  type RecordCashDrawerMovementInput,
  type SalesOrderHistoryDto,
  type VoidSalesOrderInput,
  type VoidSalesOrderResult,
} from './engine-types.ts';

export class SalesShiftDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public insertOpenPosShiftOnDb(db: DatabaseSync, input: OpenPosShiftInput): PosShiftDto {
    const terminalExists = db
      .prepare(`SELECT id FROM pos_terminals WHERE id = ? LIMIT 1`)
      .get(input.terminalId) as { id?: string } | undefined;
    if (!terminalExists?.id) {
      throw new Error(
        `HTTP 400 Unknown terminalId '${input.terminalId}': terminal must be registered in pos_terminals before opening a shift`
      );
    }

    const shiftId = `SHIFT-${randomUUID()}`;
    const openedAt = new Date().toISOString();

    db.prepare(
      `INSERT INTO pos_shifts (
         id, shift_number, outlet_id, terminal_id, opened_by, status,
         opening_cash_satang, expected_cash_satang, notes, opened_at
       ) VALUES (?, ?, ?, ?, ?, 'OPEN', ?, ?, ?, ?)`
    ).run(
      shiftId,
      input.shiftNumber,
      input.outletId,
      input.terminalId,
      input.openedByUserId,
      input.openingCashSatang,
      input.openingCashSatang,
      input.notes ?? null,
      openedAt
    );

    if (input.openingCashSatang > 0) {
      db.prepare(
        `INSERT INTO cash_drawer_movements (
           id, shift_id, movement_type, amount_satang, reason, performed_by
         ) VALUES (?, ?, 'OPENING_FLOAT', ?, 'เงินทอนตั้งต้นเปิดกะ', ?)`
      ).run(`CDM-${randomUUID()}`, shiftId, input.openingCashSatang, input.openedByUserId);
    }

    return {
      id: shiftId,
      shiftNumber: input.shiftNumber,
      outletId: input.outletId,
      terminalId: input.terminalId,
      openedBy: input.openedByUserId,
      status: 'OPEN',
      openingCashSatang: input.openingCashSatang,
      expectedCashSatang: input.openingCashSatang,
      countedCashSatang: null,
      cashVarianceSatang: null,
      openedAt,
    };
  }

  public async openPosShift(input: OpenPosShiftInput): Promise<PosShiftDto> {
    assertNonNegativeSafeInt(input.openingCashSatang, 'openingCashSatang');

    return this.host.executeWriteImmediate((db) => {
      const existingOpen = db
        .prepare(
          `SELECT id FROM pos_shifts WHERE outlet_id = ? AND terminal_id = ? AND status = 'OPEN' LIMIT 1`
        )
        .get(input.outletId, input.terminalId) as { id?: string } | undefined;

      if (existingOpen?.id) {
        throw new Error(`Shift ${existingOpen.id} is already OPEN on terminal ${input.terminalId}`);
      }

      return this.insertOpenPosShiftOnDb(db, input);
    });
  }

  public getShiftById(shiftId: string): PosShiftDto | null {
    return this.host.executeRead((db) => {
      const row = db
        .prepare(
          `SELECT
             id, shift_number AS shiftNumber, outlet_id AS outletId, terminal_id AS terminalId,
             opened_by AS openedBy, status, opening_cash_satang AS openingCashSatang,
             expected_cash_satang AS expectedCashSatang, counted_cash_satang AS countedCashSatang,
             cash_variance_satang AS cashVarianceSatang, opened_at AS openedAt
           FROM pos_shifts WHERE id = ?`
        )
        .get(shiftId) as Record<string, unknown> | undefined;

      if (!row) return null;
      return {
        id: String(row.id),
        shiftNumber: String(row.shiftNumber),
        outletId: String(row.outletId),
        terminalId: String(row.terminalId),
        openedBy: String(row.openedBy),
        status: String(row.status) as 'OPEN' | 'CLOSED',
        openingCashSatang: Number(row.openingCashSatang),
        expectedCashSatang: Number(row.expectedCashSatang),
        countedCashSatang: row.countedCashSatang === null ? null : Number(row.countedCashSatang),
        cashVarianceSatang: row.cashVarianceSatang === null ? null : Number(row.cashVarianceSatang),
        openedAt: String(row.openedAt),
      };
    });
  }

  public getActiveShift(outletId = 'OUTLET-HQ', terminalId = 'POS-TERM-01'): PosShiftDto | null {
    return this.host.executeRead((db) => {
      const row = db
        .prepare(
          `SELECT id FROM pos_shifts
           WHERE outlet_id = ? AND terminal_id = ? AND status = 'OPEN'
           ORDER BY opened_at DESC LIMIT 1`
        )
        .get(outletId, terminalId) as { id?: string } | undefined;

      if (!row?.id) return null;
      return this.getShiftById(row.id);
    });
  }

  public async recordCashDrawerMovement(
    input: RecordCashDrawerMovementInput
  ): Promise<CashDrawerMovementRecord> {
    if (
      input.movementType !== 'PAID_IN' &&
      input.movementType !== 'PAID_OUT' &&
      input.movementType !== 'CASH_DROP'
    ) {
      throw new Error(
        `HTTP 400 Invalid cash drawer movementType '${String(input.movementType)}' (allowed: PAID_IN, PAID_OUT, CASH_DROP)`
      );
    }
    assertPositiveSafeInt(input.amountSatang, 'amountSatang');
    const cleanReason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (!cleanReason) {
      throw new Error('HTTP 400 กรุณาระบุเหตุผลสำหรับรายการเคลื่อนไหวเงินสดในลิ้นชัก');
    }

    return this.host.executeWriteImmediate((db) => {
      const shift = db
        .prepare(
          `SELECT status, outlet_id, terminal_id, expected_cash_satang FROM pos_shifts WHERE id = ?`
        )
        .get(input.shiftId) as
        | { status: string; outlet_id: string; terminal_id: string; expected_cash_satang: number }
        | undefined;

      if (!shift) {
        throw new Error(`HTTP 404 Shift not found: ${input.shiftId}`);
      }
      if (input.expectedOutletId && String(shift.outlet_id) !== input.expectedOutletId) {
        throw new Error(
          `HTTP 403 Forbidden: Shift ${input.shiftId} belongs to outlet ${String(shift.outlet_id)}, not ${input.expectedOutletId}`
        );
      }
      if (input.expectedTerminalId && String(shift.terminal_id) !== input.expectedTerminalId) {
        throw new Error(
          `HTTP 403 Forbidden: Shift ${input.shiftId} belongs to terminal ${String(shift.terminal_id)}, not ${input.expectedTerminalId}`
        );
      }
      if (shift.status !== 'OPEN') {
        throw new Error(
          `HTTP 409 Cannot record drawer movement on a CLOSED shift (${input.shiftId})`
        );
      }

      const delta =
        input.movementType === 'PAID_IN' ? input.amountSatang : -input.amountSatang;
      const expectedCashAfterSatang = Number(shift.expected_cash_satang) + delta;
      const movementId = `CDM-${randomUUID()}`;

      db.prepare(
        `INSERT INTO cash_drawer_movements (
           id, shift_id, movement_type, amount_satang, reason, performed_by
         ) VALUES (?, ?, ?, ?, ?, ?)`
      ).run(
        movementId,
        input.shiftId,
        input.movementType,
        input.amountSatang,
        cleanReason,
        input.performedByUserId
      );

      db.prepare(`UPDATE pos_shifts SET expected_cash_satang = ? WHERE id = ?`).run(
        expectedCashAfterSatang,
        input.shiftId
      );

      return {
        id: movementId,
        shiftId: input.shiftId,
        movementType: input.movementType,
        amountSatang: input.amountSatang,
        reason: cleanReason,
        performedByUserId: input.performedByUserId,
        expectedCashAfterSatang,
      };
    });
  }

  public async closePosShiftBlindDrop(input: ClosePosShiftBlindDropInput): Promise<PosShiftDto> {
    assertNonNegativeSafeInt(input.countedCashSatang, 'countedCashSatang');

    await this.host.executeWriteImmediate((db) => {
      const shift = db
        .prepare(
          `SELECT status, outlet_id, terminal_id, opening_cash_satang, expected_cash_satang
           FROM pos_shifts WHERE id = ?`
        )
        .get(input.shiftId) as
        | {
            status: string;
            outlet_id: string;
            terminal_id: string;
            opening_cash_satang: number;
            expected_cash_satang: number;
          }
        | undefined;

      if (!shift) {
        throw new Error(`HTTP 404 Shift not found: ${input.shiftId}`);
      }
      if (input.expectedOutletId && String(shift.outlet_id) !== input.expectedOutletId) {
        throw new Error(
          `HTTP 403 Forbidden: Shift ${input.shiftId} belongs to outlet ${String(shift.outlet_id)}, not ${input.expectedOutletId}`
        );
      }
      if (input.expectedTerminalId && String(shift.terminal_id) !== input.expectedTerminalId) {
        throw new Error(
          `HTTP 403 Forbidden: Shift ${input.shiftId} belongs to terminal ${String(shift.terminal_id)}, not ${input.expectedTerminalId}`
        );
      }
      if (shift.status !== 'OPEN') {
        throw new Error(`HTTP 409 Shift ${input.shiftId} is already CLOSED`);
      }

      // Re-verify expected cash directly from the ledger (Section 5.4.1 Cash Conservation Equation)
      // Sum exact payment_transactions.amount_satang for CASH legs so Split Payments reconcile cleanly.
      const cashSalesRow = db
        .prepare(
          `SELECT COALESCE(SUM(pt.amount_satang), 0) AS netCashSalesSatang
           FROM payment_transactions pt
           JOIN sales_orders so ON so.id = pt.sales_order_id
           WHERE so.shift_id = ? AND so.status = 'COMPLETED' AND pt.payment_method = 'CASH'`
        )
        .get(input.shiftId) as { netCashSalesSatang: number };

      const movementsRows = db
        .prepare(
          `SELECT movement_type, COALESCE(SUM(amount_satang), 0) AS sumSatang
           FROM cash_drawer_movements
           WHERE shift_id = ?
           GROUP BY movement_type`
        )
        .all(input.shiftId) as Array<{ movement_type: string; sumSatang: number }>;

      let paidInSatang = 0;
      let paidOutSatang = 0;
      let cashDropSatang = 0;
      for (const m of movementsRows) {
        if (m.movement_type === 'PAID_IN') paidInSatang += Number(m.sumSatang);
        if (m.movement_type === 'PAID_OUT') paidOutSatang += Number(m.sumSatang);
        if (m.movement_type === 'CASH_DROP') cashDropSatang += Number(m.sumSatang);
      }

      const computedExpectedCashSatang =
        Number(shift.opening_cash_satang) +
        Number(cashSalesRow.netCashSalesSatang) +
        paidInSatang -
        paidOutSatang -
        cashDropSatang;

      const cashVarianceSatang = input.countedCashSatang - computedExpectedCashSatang;

      db.prepare(
        `UPDATE pos_shifts
         SET status = 'CLOSED',
             closed_by = ?,
             expected_cash_satang = ?,
             counted_cash_satang = ?,
             cash_variance_satang = ?,
             notes = COALESCE(?, notes),
             closed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(
        input.closedByUserId,
        computedExpectedCashSatang,
        input.countedCashSatang,
        cashVarianceSatang,
        input.notes ?? null,
        input.shiftId
      );

      // BUG-10: Persist HMAC-protected immutable Z-Report snapshot at exact close moment
      // so future cross-shift voids NEVER corrupt this closed shift's historical Z-Report equation.
      this.host.saveClosedShiftZReportSnapshotOnDb(db, input.shiftId, input.closedByUserId);
    });

    return this.getShiftById(input.shiftId)!;
  }

  private parseCashRoundingAudit(
    rawValue: string | undefined,
    totalDiscountSatang: number
  ): { cashRoundingDiscountSatang: number; manualDiscountSatang: number } {
    if (!rawValue) {
      return { cashRoundingDiscountSatang: 0, manualDiscountSatang: totalDiscountSatang };
    }
    const trimmed = rawValue.trim();
    if (trimmed.startsWith('{')) {
      try {
        const parsed = JSON.parse(trimmed) as {
          cashRoundingDiscountSatang?: unknown;
          manualDiscountSatang?: unknown;
        };
        const rounding =
          typeof parsed.cashRoundingDiscountSatang === 'number' &&
          Number.isFinite(parsed.cashRoundingDiscountSatang) &&
          parsed.cashRoundingDiscountSatang > 0
            ? Math.trunc(parsed.cashRoundingDiscountSatang)
            : 0;
        const manual =
          typeof parsed.manualDiscountSatang === 'number' &&
          Number.isFinite(parsed.manualDiscountSatang) &&
          parsed.manualDiscountSatang >= 0
            ? Math.trunc(parsed.manualDiscountSatang)
            : Math.max(0, totalDiscountSatang - rounding);
        return { cashRoundingDiscountSatang: rounding, manualDiscountSatang: manual };
      } catch {
        return { cashRoundingDiscountSatang: 0, manualDiscountSatang: totalDiscountSatang };
      }
    }
    const raw = Number(trimmed);
    const rounding = Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
    return {
      cashRoundingDiscountSatang: rounding,
      manualDiscountSatang: Math.max(0, totalDiscountSatang - rounding),
    };
  }

  public async checkoutSalesOrder(request: CheckoutOrderRequest): Promise<CheckoutOrderResult> {
    if (!request.idempotencyKey || request.idempotencyKey.trim() === '') {
      throw new Error('HTTP 400 idempotencyKey is required for checkoutSalesOrder');
    }
    if (request.lines.length === 0) {
      throw new Error('HTTP 400 checkoutSalesOrder requires at least 1 order line');
    }
    assertNonNegativeSafeInt(request.discountSatang, 'discountSatang');

    return this.host.executeWriteImmediate((db) => {
      // 1. Check Idempotency-Key first
      const existingOrder = db
        .prepare(
          `SELECT
             so.id, so.idempotency_key, so.receipt_number, so.abb_tax_invoice_no,
             so.outlet_id, so.terminal_id, so.shift_id, so.cashier_id,
             so.order_type, so.table_or_queue_no, so.tax_mode, so.subtotal_satang, so.discount_satang,
             so.tax_satang, so.total_satang, so.total_cogs_micro_baht, so.created_at,
             (SELECT MIN(ko.sequence_id) FROM kitchen_orders ko WHERE ko.sales_order_id = so.id) AS kitchen_seq_id
           FROM sales_orders so
           WHERE so.idempotency_key = ?`
        )
        .get(request.idempotencyKey) as Record<string, unknown> | undefined;

      if (existingOrder) {
        const existingOrderId = String(existingOrder.id);
        const subtotalSatang = Number(existingOrder.subtotal_satang);
        const discountSatang = Number(existingOrder.discount_satang);
        const taxSatang = Number(existingOrder.tax_satang);
        const totalSatang = Number(existingOrder.total_satang);
        const taxMode = String(existingOrder.tax_mode) as TaxMode;
        const afterDiscount = Math.max(0, subtotalSatang - discountSatang);
        const netBeforeTaxSatang =
          taxMode === 'INCLUSIVE' ? afterDiscount - taxSatang : afterDiscount;

        const existingPaymentsRaw = db
          .prepare(
            `SELECT payment_method, amount_satang, cash_tendered_satang, change_given_satang,
                    sender_bank_code, slip_trans_ref_last4, slip_trans_ref_hash
             FROM payment_transactions
             WHERE sales_order_id = ?
             ORDER BY rowid ASC`
          )
          .all(existingOrderId) as Array<Record<string, unknown>>;

        const existingPayments = existingPaymentsRaw.map((p) => ({
          paymentMethod: String(p.payment_method) as CheckoutOrderRequest['paymentMethod'],
          amountSatang: Number(p.amount_satang),
          cashTenderedSatang:
            p.cash_tendered_satang === null ? null : Number(p.cash_tendered_satang),
          changeGivenSatang:
            p.change_given_satang === null ? null : Number(p.change_given_satang),
          senderBankCode: p.sender_bank_code === null ? null : String(p.sender_bank_code),
          slipTransRefLast4:
            p.slip_trans_ref_last4 === null ? null : String(p.slip_trans_ref_last4),
          slipTransRefHash:
            p.slip_trans_ref_hash === null ? null : String(p.slip_trans_ref_hash),
        }));
        const firstPay = existingPayments[0];
        const replayPaymentSummary =
          existingPayments.length === 0 && totalSatang === 0
            ? 'COMPLIMENTARY (0)'
            : existingPayments.length > 1
              ? existingPayments.map((p) => p.paymentMethod).join(' + ')
              : (firstPay?.paymentMethod ?? request.paymentMethod);

        // BUG-06: Aggregate cashTendered & changeGiven across ALL CASH legs (not just [0])
        const cashLegs = existingPayments.filter((p) => p.paymentMethod === 'CASH');
        const replayCashTendered =
          existingPayments.length === 0 && totalSatang === 0
            ? 0
            : cashLegs.length > 0 && cashLegs.some((p) => p.cashTenderedSatang !== null)
              ? cashLegs.reduce((s, p) => s + (p.cashTenderedSatang ?? 0), 0)
              : null;
        const replayChangeGiven =
          existingPayments.length === 0 && totalSatang === 0
            ? 0
            : cashLegs.length > 0 && cashLegs.some((p) => p.changeGivenSatang !== null)
              ? cashLegs.reduce((s, p) => s + (p.changeGivenSatang ?? 0), 0)
              : null;

        // BUG-06 / NEW-04: Hydrate committed order lines + modifiers + fxTender so replays return exact committed data
        const rawReplayLines = db
          .prepare(
            `SELECT
               soi.id AS salesOrderItemId,
               soi.variant_id AS variantId,
               i.name AS itemName,
               i.unit_name AS unitName,
               soi.quantity_milli AS quantityMilli,
               soi.unit_price_satang AS unitPriceSatang,
               soi.modifiers_total_satang AS modifiersTotalSatang,
               soi.line_total_satang AS lineTotalSatang,
               soi.line_cogs_micro_baht AS lineCogsMicroBaht,
               soi.notes AS notes
             FROM sales_order_items soi
             JOIN item_variants v ON v.id = soi.variant_id
             JOIN items i ON i.id = v.item_id
             WHERE soi.sales_order_id = ?
             ORDER BY soi.rowid ASC`
          )
          .all(existingOrderId) as Array<Record<string, unknown>>;
        const replayModStmt = db.prepare(
          `SELECT modifier_id AS modifierId, modifier_name_snapshot AS name, price_delta_satang AS priceDeltaSatang
           FROM sales_order_item_modifiers
           WHERE sales_order_item_id = ?
           ORDER BY rowid ASC`
        );
        const replayLines: CheckoutOrderLineSummary[] = rawReplayLines.map((l) => {
          const itemId = String(l.salesOrderItemId);
          const mods = (replayModStmt.all(itemId) as Array<Record<string, unknown>>).map((m) => ({
            modifierId: String(m.modifierId),
            name: String(m.name),
            priceDeltaSatang: Number(m.priceDeltaSatang),
          }));
          return {
            salesOrderItemId: itemId,
            variantId: String(l.variantId),
            itemName: String(l.itemName),
            unitName: String(l.unitName),
            quantityMilli: Number(l.quantityMilli),
            unitPriceSatang: Number(l.unitPriceSatang),
            modifiersTotalSatang: Number(l.modifiersTotalSatang),
            lineTotalSatang: Number(l.lineTotalSatang),
            lineCogsMicroBaht: Number(l.lineCogsMicroBaht),
            notes: l.notes === null || l.notes === undefined ? null : String(l.notes),
            selectedModifiers: mods,
          };
        });

        const fxAuditRow = db
          .prepare(
            `SELECT new_value_redacted AS fxJson
             FROM security_audit_logs
             WHERE event_type = 'FX_CASH_TENDER' AND target_key = ?
             ORDER BY id DESC LIMIT 1`
          )
          .get(existingOrderId) as { fxJson?: string } | undefined;
        let replayFxTender: FxCashTenderDetailDto | null = null;
        if (fxAuditRow?.fxJson) {
          try {
            replayFxTender = JSON.parse(fxAuditRow.fxJson) as FxCashTenderDetailDto;
          } catch {
            replayFxTender = null;
          }
        }

        const roundingAudit = this.parseCashRoundingAudit(
          (
            db
              .prepare(
                `SELECT new_value_redacted AS roundingSatangStr
                 FROM security_audit_logs
                 WHERE event_type = 'CASH_ROUNDING_DISCOUNT' AND target_key = ?
                 ORDER BY id DESC LIMIT 1`
              )
              .get(existingOrderId) as { roundingSatangStr?: string } | undefined
          )?.roundingSatangStr,
          discountSatang
        );
        const replaySlipHashes = existingPayments
          .map((p) => p.slipTransRefHash)
          .filter((h): h is string => Boolean(h));

        return {
          salesOrderId: existingOrderId,
          idempotencyKey: String(existingOrder.idempotency_key),
          replayedFromIdempotencyKey: true,
          receiptNumber: String(existingOrder.receipt_number),
          abbTaxInvoiceNo: String(existingOrder.abb_tax_invoice_no),
          outletId: String(existingOrder.outlet_id),
          terminalId: String(existingOrder.terminal_id),
          shiftId: String(existingOrder.shift_id),
          cashierId: String(existingOrder.cashier_id),
          orderType: String(existingOrder.order_type) as CheckoutOrderRequest['orderType'],
          tableOrQueueNo:
            existingOrder.table_or_queue_no === null || existingOrder.table_or_queue_no === undefined
              ? null
              : String(existingOrder.table_or_queue_no),
          taxMode,
          subtotalSatang,
          discountSatang,
          manualDiscountSatang: roundingAudit.manualDiscountSatang,
          cashRoundingDiscountSatang: roundingAudit.cashRoundingDiscountSatang,
          netBeforeTaxSatang,
          taxSatang,
          totalSatang,
          totalCogsMicroBaht: Number(existingOrder.total_cogs_micro_baht),
          paymentMethod: (firstPay?.paymentMethod ?? request.paymentMethod) as CheckoutOrderRequest['paymentMethod'],
          paymentSummaryLabel: replayPaymentSummary,
          payments: existingPayments.map((p) => ({
            paymentMethod: p.paymentMethod,
            amountSatang: p.amountSatang,
            cashTenderedSatang: p.cashTenderedSatang,
            changeGivenSatang: p.changeGivenSatang,
            senderBankCode: p.senderBankCode,
            slipTransRefLast4: p.slipTransRefLast4,
          })),
          cashTenderedSatang: replayCashTendered,
          changeGivenSatang: replayChangeGiven,
          fxTender: replayFxTender,
          senderBankCode:
            existingPayments.find((p) => p.senderBankCode)?.senderBankCode ?? null,
          slipTransRefLast4:
            existingPayments.find((p) => p.slipTransRefLast4)?.slipTransRefLast4 ?? null,
          slipTransRefHash: replaySlipHashes[0] ?? null,
          slipTransRefHashes: replaySlipHashes,
          kitchenOrderSequenceId:
            existingOrder.kitchen_seq_id === null || existingOrder.kitchen_seq_id === undefined
              ? null
              : Number(existingOrder.kitchen_seq_id),
          settledHeldBillTableLabel:
            existingOrder.table_or_queue_no === null || existingOrder.table_or_queue_no === undefined
              ? null
              : String(existingOrder.table_or_queue_no),
          lines: replayLines,
          stockDeductions: [],
          createdAt: String(existingOrder.created_at),
        };
      }

      // 2. Verify Shift is OPEN and belongs to the requested outlet & terminal (NEW-01)
      const shiftRow = db
        .prepare(
          `SELECT status, outlet_id, terminal_id, expected_cash_satang FROM pos_shifts WHERE id = ?`
        )
        .get(request.shiftId) as
        | { status: string; outlet_id: string; terminal_id: string; expected_cash_satang: number }
        | undefined;

      if (!shiftRow || shiftRow.status !== 'OPEN') {
        throw new Error(
          `HTTP 409 Active OPEN shift required for checkout (shiftId=${request.shiftId})`
        );
      }
      if (String(shiftRow.outlet_id) !== request.outletId) {
        throw new Error(
          `HTTP 400 Shift ${request.shiftId} belongs to outlet ${String(shiftRow.outlet_id)}, not ${request.outletId}`
        );
      }
      if (String(shiftRow.terminal_id) !== request.terminalId) {
        throw new Error(
          `HTTP 400 Shift ${request.shiftId} belongs to terminal ${String(shiftRow.terminal_id)}, not ${request.terminalId}`
        );
      }

      // 2.5. Validate Held Bill settlement constraints BEFORE inventory or ledger mutations
      let settledHeldBillTableLabel: string | null = null;
      let settledHeldBill: HeldBillRecordDto | null = null;
      const targetHeldBillId = request.heldBillId?.trim() || '';
      if (targetHeldBillId) {
        const currentHeldBills = this.host.readHeldBillsOnDb(db, request.outletId);
        const heldBill = currentHeldBills.find((b) => b.id === targetHeldBillId);
        if (!heldBill) {
          throw new Error(
            'HTTP 409 บิลพักที่ระบุถูกชำระเงินปิดบิลหรือถูกยกเลิกไปแล้ว'
          );
        }
        const incomingClaimToken = request.heldBillClaimToken?.trim() || '';
        if (heldBill.activeClaimToken && heldBill.activeClaimToken !== incomingClaimToken) {
          throw new Error(
            `HTTP 409 บิลพัก "${heldBill.referenceLabel}" กำลังถูกเรียกคิดเงินอยู่โดย ${heldBill.activeClaimedByName ?? 'เครื่องอื่น'}`
          );
        }
        if (
          request.expectedHeldBillVersion !== undefined &&
          Number(heldBill.version ?? 1) !== request.expectedHeldBillVersion
        ) {
          throw new Error(
            'HTTP 409 บิลพักมีการอัปเดตรายการใหม่ (เช่น ออเดอร์ QR สั่งเพิ่ม) กรุณากดอัปเดตยอดล่าสุดก่อนรับชำระ'
          );
        }
        const deficits = this.host.findHeldBillLineDeficits(heldBill.cart, request.lines);
        if (deficits.length > 0) {
          throw new Error(
            `HTTP 403 Forbidden: ห้ามลบหรือลดรายการในบิลพักขณะชำระเงิน ต้องขออนุมัติ PIN ผู้จัดการก่อน (${deficits.join(', ')})`
          );
        }
        settledHeldBill = heldBill;
        settledHeldBillTableLabel = heldBill.referenceLabel;
      }

      // 3. Load current Catalog, BOM edges, Modifier Groups, and Modifiers inside the transaction
      const deletedIds = this.host.readDeletedVariantIdSet(db);
      const catalogRows = db
        .prepare(
          `SELECT
             v.id, v.item_id AS itemId, i.name AS itemName, v.variant_name AS variantName,
             v.sku, v.barcode, i.unit_name AS unitName, v.price_satang AS priceSatang,
             COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht) AS averageCostMicroBaht,
             COALESCE(il.in_stock_milli, 0) AS inStockMilli,
             i.is_composite AS isComposite, i.use_production AS useProduction,
             i.is_weighted_scale AS isWeightedScale,
             COALESCE(i.track_stock, 1) AS trackStock,
             COALESCE(c.kitchen_station, 'NONE') AS kitchenStation,
             v.active AS active
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           LEFT JOIN categories c ON c.id = i.category_id
           LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?`
        )
        .all(request.outletId) as Array<Record<string, unknown>>;

      const catalogMap = new Map<
        string,
        ItemVariantDto & { kitchenStation: string; active: boolean; trackStock: boolean }
      >();
      for (const r of catalogRows) {
        catalogMap.set(String(r.id), {
          id: String(r.id),
          itemId: String(r.itemId),
          itemName: String(r.itemName),
          variantName: String(r.variantName),
          sku: String(r.sku),
          barcode: r.barcode === null ? null : String(r.barcode),
          unitName: String(r.unitName),
          priceSatang: Number(r.priceSatang),
          averageCostMicroBaht: Number(r.averageCostMicroBaht),
          inStockMilli: Number(r.inStockMilli),
          isComposite: Number(r.isComposite) === 1,
          useProduction: Number(r.useProduction) === 1,
          isWeightedScale: Number(r.isWeightedScale) === 1,
          trackStock: Number(r.trackStock) !== 0,
          kitchenStation: String(r.kitchenStation),
          active: Number(r.active) === 1,
        });
      }

      const bomEdges = (
        db
          .prepare(
            `SELECT
               composite_variant_id AS compositeVariantId,
               component_variant_id AS componentVariantId,
               component_role AS componentRole,
               quantity_milli AS quantityMilli,
               wastage_basis_points AS wastageBasisPoints
             FROM item_components`
          )
          .all() as Array<Record<string, unknown>>
      ).map((r) => ({
        compositeVariantId: String(r.compositeVariantId),
        componentVariantId: String(r.componentVariantId),
        componentRole: String(r.componentRole) as ComponentRole,
        quantityMilli: Number(r.quantityMilli),
        wastageBasisPoints: Number(r.wastageBasisPoints),
      }));

      const modifierGroupRows = db
        .prepare(
          `SELECT id, name, selection_type AS selectionType, min_selections AS minSelections, max_selections AS maxSelections
           FROM modifier_groups`
        )
        .all() as Array<Record<string, unknown>>;
      const modifierGroupMap = new Map<
        string,
        { id: string; name: string; selectionType: 'SINGLE' | 'MULTIPLE'; minSelections: number; maxSelections: number }
      >();
      for (const g of modifierGroupRows) {
        modifierGroupMap.set(String(g.id), {
          id: String(g.id),
          name: String(g.name),
          selectionType: String(g.selectionType) === 'SINGLE' ? 'SINGLE' : 'MULTIPLE',
          minSelections: Number(g.minSelections ?? 0),
          maxSelections: Number(g.maxSelections ?? 0),
        });
      }

      const modifierRows = (
        db
          .prepare(
            `SELECT
               id, modifier_group_id AS modifierGroupId, name,
               price_delta_satang AS priceDeltaSatang, modifier_mode AS modifierMode,
               component_variant_id AS componentVariantId, quantity_delta_milli AS quantityDeltaMilli,
               target_component_role AS targetComponentRole, scale_basis_points AS scaleBasisPoints
             FROM modifiers`
          )
          .all() as Array<Record<string, unknown>>
      ).map((r) => ({
        id: String(r.id),
        modifierGroupId: String(r.modifierGroupId),
        name: String(r.name),
        priceDeltaSatang: Number(r.priceDeltaSatang),
        modifierMode: String(r.modifierMode) as ModifierDto['modifierMode'],
        componentVariantId: r.componentVariantId === null ? null : String(r.componentVariantId),
        quantityDeltaMilli: Number(r.quantityDeltaMilli),
        targetComponentRole:
          r.targetComponentRole === null ? null : (String(r.targetComponentRole) as ComponentRole),
        scaleBasisPoints: Number(r.scaleBasisPoints),
      }));
      const modifierMap = new Map(modifierRows.map((m) => [m.id, m]));

      // 4. Calculate Line Totals, Modifiers, Stock Deductions, and COGS
      let subtotalSatang = 0;
      let totalCogsMicroBaht = 0;
      const lineSummaries: CheckoutOrderLineSummary[] = [];
      const allDeductions: StockDeductionEntry[] = [];
      const lineModifierRecords: Array<{
        salesOrderItemId: string;
        modifier: ModifierDto;
        deductedQtyMilli: MilliUnit;
        modifierCogsMicroBaht: MicroBaht;
      }> = [];

      for (const reqLine of request.lines) {
        const variant = catalogMap.get(reqLine.variantId);
        if (!variant) {
          throw new Error(`HTTP 404 Variant not found in catalog: ${reqLine.variantId}`);
        }
        if (deletedIds.has(reqLine.variantId) || !variant.active) {
          throw new Error(`HTTP 409 Variant ${reqLine.variantId} is inactive or deleted`);
        }

        // BUG-03: Strict integer validation on line quantities & prices
        const qtyMilli = assertPositiveSafeInt(reqLine.quantityMilli, 'lines[].quantityMilli');
        const requestedUnitPriceSatang = assertNonNegativeSafeInt(
          reqLine.unitPriceSatang,
          'lines[].unitPriceSatang'
        );
        const rawOverrideLineTotal = (reqLine as { overrideLineTotalSatang?: unknown })
          .overrideLineTotalSatang;
        let validatedOverrideLineTotal: number | undefined;
        if (rawOverrideLineTotal !== undefined) {
          validatedOverrideLineTotal = assertNonNegativeSafeInt(
            rawOverrideLineTotal,
            'lines[].overrideLineTotalSatang'
          );
        }

        // BUG-02: Enforce SQLite catalog pricing for CASHIER without Manager Override:
        // - Undercutting catalog price (`requestedUnitPriceSatang < variant.priceSatang`) is rejected with HTTP 403.
        // - Non-weighted manual line total override is rejected with HTTP 403.
        // - Server always authoritatively charges `variant.priceSatang` from SQLite (never trusts client price).
        if (request.enforceCatalogPricing && !request.authorizedByManagerId) {
          if (requestedUnitPriceSatang < variant.priceSatang) {
            throw new Error(
              `HTTP 403 Forbidden: ไม่อนุญาตให้ลดราคาสินค้า '${variant.itemName}' ต่ำกว่าราคาในระบบ (ราคาในระบบ=${variant.priceSatang}, ส่งมา=${requestedUnitPriceSatang})`
            );
          }
          if (validatedOverrideLineTotal !== undefined && !variant.isWeightedScale) {
            throw new Error(
              `HTTP 403 Forbidden: ไม่อนุญาตให้กำหนดราคารวมเองสำหรับสินค้าที่ไม่ใช่สินค้าชั่งน้ำหนัก (${variant.itemName})`
            );
          }
        }

        // BUG-02: Validate modifiers (no duplicate IDs, item group membership, SINGLE & maxSelections)
        const rawModIds = Array.isArray(reqLine.selectedModifierIds)
          ? reqLine.selectedModifierIds
          : [];
        const seenModIds = new Set<string>();
        for (const mId of rawModIds) {
          if (seenModIds.has(mId)) {
            throw new Error(`HTTP 400 Duplicate modifier ID '${mId}' on item '${variant.itemName}'`);
          }
          seenModIds.add(mId);
        }

        const selectedMods = rawModIds.map((mId) => {
          const mod = modifierMap.get(mId);
          if (!mod) throw new Error(`HTTP 400 Modifier not found: ${mId}`);
          return mod;
        });

        if (selectedMods.length > 0) {
          const explicitGroupIds = this.host.resolveItemModifierGroupIdsOnDb(db, variant.itemId);
          // Match QrGuestDomain modifier policy: enforce explicit item_modifier_groups bindings (including explicit empty [])
          const allowedGroupSet =
            explicitGroupIds !== undefined ? new Set<string>(explicitGroupIds) : null;
          const countByGroup = new Map<string, number>();
          for (const mod of selectedMods) {
            if (allowedGroupSet !== null && !allowedGroupSet.has(mod.modifierGroupId)) {
              throw new Error(
                `HTTP 400 Modifier '${mod.id}' (group '${mod.modifierGroupId}') is not allowed for item '${variant.itemName}'`
              );
            }
            const nextCount = (countByGroup.get(mod.modifierGroupId) ?? 0) + 1;
            countByGroup.set(mod.modifierGroupId, nextCount);
            const grp = modifierGroupMap.get(mod.modifierGroupId);
            if (grp) {
              if (grp.selectionType === 'SINGLE' && nextCount > 1) {
                throw new Error(
                  `HTTP 400 Modifier group '${grp.name}' allows only 1 selection`
                );
              }
              if (grp.maxSelections > 0 && nextCount > grp.maxSelections) {
                throw new Error(
                  `HTTP 400 Modifier group '${grp.name}' allows at most ${grp.maxSelections} selections`
                );
              }
            }
          }
        }

        const effectiveUnitPriceSatang =
          request.enforceCatalogPricing && !request.authorizedByManagerId
            ? variant.priceSatang
            : requestedUnitPriceSatang;

        const baseLinePriceSatang =
          validatedOverrideLineTotal !== undefined
            ? validatedOverrideLineTotal
            : Number(
                roundDivBigInt(
                  BigInt(qtyMilli) * BigInt(effectiveUnitPriceSatang),
                  SCALE_MILLI
                )
              );
        const singleUnitModPriceSatang = selectedMods.reduce(
          (acc, m) => acc + m.priceDeltaSatang,
          0
        );
        const modifiersTotalSatang = Number(
          roundDivBigInt(
            BigInt(qtyMilli) * BigInt(singleUnitModPriceSatang),
            SCALE_MILLI
          )
        );
        const lineTotalSatang = Math.max(0, baseLinePriceSatang + modifiersTotalSatang);
        subtotalSatang += lineTotalSatang;

        const hasBomEdges = bomEdges.some((e) => e.compositeVariantId === variant.id);
        const effectiveVariantForDeduction =
          variant.isComposite && !variant.useProduction && !hasBomEdges
            ? { ...variant, isComposite: false }
            : variant;
        const rawLineDeductions = calculateOrderLineDeductions(
          effectiveVariantForDeduction,
          qtyMilli,
          selectedMods,
          catalogMap,
          bomEdges
        );
        // NEW-07 #5: Respect `items.track_stock = 0` for non-inventory service items
        const lineDeductions = rawLineDeductions.filter((ded) => {
          const targetVar = catalogMap.get(ded.variantId);
          return !targetVar || targetVar.trackStock;
        });
        const lineCogsMicroBaht = Math.max(
          0,
          lineDeductions.reduce((acc, d) => acc + d.lineCogsMicroBaht, 0)
        );
        totalCogsMicroBaht += lineCogsMicroBaht;
        allDeductions.push(...lineDeductions);

        const salesOrderItemId = `SOI-${randomUUID()}`;
        for (const mod of selectedMods) {
          let deductedQtyMilli = 0;
          let modifierCogsMicroBaht = 0;
          if (mod.modifierMode === 'FIXED_QTY_DELTA' && mod.componentVariantId) {
            const matchingModDed = lineDeductions.find(
              (d) =>
                d.transactionType === 'SALE_MODIFIER' &&
                d.variantId === mod.componentVariantId
            );
            if (matchingModDed) {
              deductedQtyMilli = -matchingModDed.quantityChangeMilli;
              modifierCogsMicroBaht = matchingModDed.lineCogsMicroBaht;
            }
          }
          lineModifierRecords.push({
            salesOrderItemId,
            modifier: mod,
            deductedQtyMilli,
            modifierCogsMicroBaht,
          });
        }

        lineSummaries.push({
          salesOrderItemId,
          variantId: variant.id,
          itemName: variant.itemName,
          unitName: variant.unitName,
          quantityMilli: qtyMilli,
          unitPriceSatang: effectiveUnitPriceSatang,
          modifiersTotalSatang,
          lineTotalSatang,
          lineCogsMicroBaht,
          skipKds: Boolean(reqLine.skipKds),
          notes: reqLine.notes ? sanitizeGuestText(reqLine.notes, 160) || null : null,
          selectedModifiers: selectedMods.map((m) => ({
            modifierId: m.id,
            name: m.name,
            priceDeltaSatang: m.priceDeltaSatang,
          })),
        });
      }

      // NEW-03: Enforce Cashier Discount RBAC (normal bill <= 10%; kitchen-dispatched held bill = 0% increase without Manager PIN)
      const requestedManualDiscountSatang = Math.min(subtotalSatang, request.discountSatang);
      const isKitchenHeldBill =
        settledHeldBill !== null && this.host.isHeldBillKitchenDispatched(settledHeldBill);
      const existingHeldBillDiscountSatang = settledHeldBill
        ? this.host.computeHeldBillDiscountBreakdownOnDb(
            db,
            settledHeldBill.cart,
            settledHeldBill.discountMode,
            settledHeldBill.discountInput
          ).discountSatang
        : 0;
      const exceedsCashierCap =
        BigInt(requestedManualDiscountSatang) * 10_000n > BigInt(subtotalSatang) * 1_000n;
      const increasesKitchenHeldDiscount =
        isKitchenHeldBill && requestedManualDiscountSatang > existingHeldBillDiscountSatang;

      if (request.enforceCashierDiscountPolicy && !request.authorizedByManagerId) {
        if (increasesKitchenHeldDiscount) {
          throw new Error(
            'HTTP 403 Forbidden: ห้ามใส่หรือเพิ่มส่วนลดบนบิลพักที่ส่งครัวแล้วโดยไม่มีรหัสอนุมัติ PIN ผู้จัดการ'
          );
        }
        if (exceedsCashierCap) {
          throw new Error(
            'HTTP 403 Forbidden: สิทธิ์ CASHIER สามารถให้ส่วนลดได้สูงสุด 10% ต่อบิล หากเกินกว่านี้ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติ'
          );
        }
      }

      const fiscal = this.host.getFiscalConfigOnDb(db);
      const isPureCashOrder =
        (!request.splitPayments || request.splitPayments.length === 0) &&
        request.paymentMethod === 'CASH';
      const financials = computeOrderFinancialTotals({
        subtotalSatang,
        discountSatang: request.discountSatang,
        vatRateBps: fiscal.vatRateBps,
        taxMode: request.taxMode,
        currencyCode: fiscal.currencyCode,
        applyCashRounding: isPureCashOrder,
        cashRoundingStepMajor: fiscal.cashRoundingStepMajor,
      });
      const discountSatang = financials.effectiveDiscountSatang;
      const manualDiscountSatang = financials.discountSatang;
      const cashRoundingDiscountSatang = financials.cashRoundingDiscountSatang;
      const taxSatang = financials.taxSatang;
      const netBeforeTaxSatang = financials.netBeforeTaxSatang;
      const totalSatang = financials.totalSatang;

      // 5. Validate Payment Method (Single Tender or Multi-Leg Split Tender + Country-Aware Slip Anti-Fraud)
      const parseAndVerifySlip = (rawSlip: string, explicitBankCode?: string) => {
        if (fiscal.countryCode === 'LA') {
          const bankCode =
            (explicitBankCode || 'BCEL')
              .trim()
              .toUpperCase()
              .replace(/[^A-Z0-9_]/g, '') || 'BCEL';
          const cleanedRef = rawSlip.trim().replace(/\s+/g, '').toUpperCase();
          if (cleanedRef.length < 4 || cleanedRef.length > 160) {
            throw new Error('HTTP 422 Invalid Lao bank transfer slip reference');
          }
          const last4 = cleanedRef.slice(-4);
          const hash = createHash('sha256')
            .update(`LA:${bankCode}:${cleanedRef}`)
            .digest('hex');

          const dupRow = db
            .prepare(`SELECT id FROM payment_transactions WHERE slip_trans_ref_hash = ? LIMIT 1`)
            .get(hash) as { id?: string } | undefined;

          if (dupRow?.id) {
            throw new Error(
              `HTTP 409 Duplicate Slip TransRef detected (hash=${hash.slice(0, 12)}...)`
            );
          }
          return { bankCode, last4, hash };
        }

        const botMatch = /^00(\d{2})00060000010103(\d{3})02(\d{2})([A-Za-z0-9_-]+)$/.exec(
          rawSlip.trim()
        );
        if (!botMatch) {
          throw new Error('HTTP 422 Invalid BOT Slip Mini-QR format');
        }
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
        const transRef = tailPayload.slice(0, declaredLen);
        const last4 = transRef.slice(-4);
        const hash = createHash('sha256').update(`${bankCode}:${transRef}`).digest('hex');

        const dupRow = db
          .prepare(`SELECT id FROM payment_transactions WHERE slip_trans_ref_hash = ? LIMIT 1`)
          .get(hash) as { id?: string } | undefined;

        if (dupRow?.id) {
          throw new Error(
            `HTTP 409 Duplicate Slip TransRef detected (hash=${hash.slice(0, 12)}...)`
          );
        }
        return { bankCode, last4, hash };
      };

      interface ValidatedPaymentRow {
        paymentMethod: CheckoutOrderRequest['paymentMethod'];
        amountSatang: Satang;
        cashTenderedSatang: Satang | null;
        changeGivenSatang: Satang | null;
        senderBankCode: string | null;
        slipTransRefLast4: string | null;
        slipTransRefHash: string | null;
      }

      const validatedPaymentRows: ValidatedPaymentRow[] = [];
      const allSlipTransRefHashes: string[] = [];
      let cashTenderedSatang: Satang | null = null;
      let changeGivenSatang: Satang | null = null;
      let senderBankCode: string | null = null;
      let slipTransRefLast4: string | null = null;
      let slipTransRefHash: string | null = null;
      let netCashAddedToDrawerSatang = 0;
      let fxTender: FxCashTenderDetailDto | null = null;

      // BUG-05: Enforce server-side slip verification for TH PromptPay and LA STRICT_REF
      const requiresVerifiedSlip =
        fiscal.countryCode === 'TH' || fiscal.laoQrVerificationPolicy === 'STRICT_REF';

      if (totalSatang === 0) {
        // BUG-01: Zero-total / 100% discount complimentary checkout without violating CHECK (amount_satang > 0)
        if (request.splitPayments && request.splitPayments.length > 0) {
          throw new Error('HTTP 400 Split payment is not allowed when order totalSatang is 0');
        }
        if (request.paymentMethod === 'CASH') {
          const tendered =
            request.cashTenderedSatang !== undefined
              ? assertNonNegativeSafeInt(request.cashTenderedSatang, 'cashTenderedSatang')
              : 0;
          cashTenderedSatang = tendered;
          changeGivenSatang = tendered;
          netCashAddedToDrawerSatang = 0;
        }
      } else if (request.splitPayments && request.splitPayments.length > 0) {
        let sumLegs = 0;
        for (const leg of request.splitPayments) {
          sumLegs += assertPositiveSafeInt(leg.amountSatang, 'splitPayments[].amountSatang');
        }
        if (sumLegs !== totalSatang) {
          throw new Error(
            `HTTP 400 Split payment sum (${sumLegs}) must equal order totalSatang (${totalSatang})`
          );
        }
        const seenInOrderHashes = new Set<string>();
        for (const leg of request.splitPayments) {
          let legTendered: Satang | null = null;
          let legChange: Satang | null = null;
          let legBank: string | null = null;
          let legLast4: string | null = null;
          let legHash: string | null = null;

          if (leg.paymentMethod === 'CASH') {
            const t =
              leg.cashTenderedSatang !== undefined
                ? assertNonNegativeSafeInt(leg.cashTenderedSatang, 'splitPayments[].cashTenderedSatang')
                : leg.amountSatang;
            if (t < leg.amountSatang) {
              throw new Error(
                `HTTP 400 Insufficient cash tendered on split leg: tendered=${t}, required=${leg.amountSatang}`
              );
            }
            legTendered = t;
            legChange = t - leg.amountSatang;
            cashTenderedSatang = (cashTenderedSatang ?? 0) + legTendered;
            changeGivenSatang = (changeGivenSatang ?? 0) + legChange;
            netCashAddedToDrawerSatang += leg.amountSatang;
          } else if (leg.paymentMethod === 'PROMPTPAY_QR') {
            if (leg.slipTransRefRaw && leg.slipTransRefRaw.trim()) {
              const slip = parseAndVerifySlip(leg.slipTransRefRaw, leg.slipSenderBankCode);
              if (seenInOrderHashes.has(slip.hash)) {
                throw new Error('HTTP 409 Duplicate Slip TransRef within split payment legs');
              }
              seenInOrderHashes.add(slip.hash);
              allSlipTransRefHashes.push(slip.hash);
              legBank = slip.bankCode;
              legLast4 = slip.last4;
              legHash = slip.hash;
              senderBankCode = legBank;
              slipTransRefLast4 = legLast4;
              slipTransRefHash = legHash;
            } else if (requiresVerifiedSlip) {
              throw new Error(
                'HTTP 422 ต้องสแกนหรือระบุเลขอ้างอิงสลิปโอนเงินก่อนชำระผ่าน QR (slipTransRefRaw is required)'
              );
            } else if (fiscal.countryCode === 'LA' && leg.slipSenderBankCode) {
              legBank = leg.slipSenderBankCode.trim().toUpperCase().slice(0, 16) || null;
              senderBankCode = legBank;
            }
          }

          validatedPaymentRows.push({
            paymentMethod: leg.paymentMethod,
            amountSatang: leg.amountSatang,
            cashTenderedSatang: legTendered,
            changeGivenSatang: legChange,
            senderBankCode: legBank,
            slipTransRefLast4: legLast4,
            slipTransRefHash: legHash,
          });
        }
      } else {
        if (request.paymentMethod === 'CASH') {
          const requestedForeignCurr = normalizeForeignTenderCurrency(
            request.foreignTenderCurrency
          );
          if (requestedForeignCurr) {
            if (fiscal.countryCode !== 'LA' || !fiscal.fxRates.enabled) {
              throw new Error(
                'HTTP 400 Multi-Currency FX cash tender is disabled for this store'
              );
            }
            const foreignAmt = assertPositiveSafeInt(
              request.foreignTenderAmountSatang,
              'foreignTenderAmountSatang'
            );
            const exchangeRateWholeLak = getFxRateForCurrency(
              fiscal.fxRates,
              requestedForeignCurr
            );
            const equivalentBaseSatang = foreignMinorToBaseLakMinor(
              foreignAmt,
              exchangeRateWholeLak
            );
            if (equivalentBaseSatang < totalSatang) {
              throw new Error(
                `HTTP 400 Insufficient foreign cash tendered (${requestedForeignCurr}): converted=${equivalentBaseSatang}, required=${totalSatang}`
              );
            }
            cashTenderedSatang = equivalentBaseSatang;
            changeGivenSatang = equivalentBaseSatang - totalSatang;
            netCashAddedToDrawerSatang = totalSatang;
            fxTender = {
              currency: requestedForeignCurr,
              foreignAmountSatang: foreignAmt,
              exchangeRateWholeLak,
              equivalentBaseSatang,
              changeGivenBaseSatang: changeGivenSatang,
            };
          } else {
            const tendered =
              request.cashTenderedSatang !== undefined
                ? assertNonNegativeSafeInt(request.cashTenderedSatang, 'cashTenderedSatang')
                : totalSatang;
            if (tendered < totalSatang) {
              throw new Error(
                `HTTP 400 Insufficient cash tendered: tendered=${tendered}, total=${totalSatang}`
              );
            }
            cashTenderedSatang = tendered;
            changeGivenSatang = tendered - totalSatang;
            netCashAddedToDrawerSatang = totalSatang;
          }
        } else if (request.paymentMethod === 'PROMPTPAY_QR') {
          if (request.slipTransRefRaw && request.slipTransRefRaw.trim()) {
            const slip = parseAndVerifySlip(request.slipTransRefRaw, request.slipSenderBankCode);
            allSlipTransRefHashes.push(slip.hash);
            senderBankCode = slip.bankCode;
            slipTransRefLast4 = slip.last4;
            slipTransRefHash = slip.hash;
          } else if (requiresVerifiedSlip) {
            throw new Error(
              'HTTP 422 ต้องสแกนหรือระบุเลขอ้างอิงสลิปโอนเงินก่อนชำระผ่าน QR (slipTransRefRaw is required)'
            );
          } else if (fiscal.countryCode === 'LA' && request.slipSenderBankCode) {
            senderBankCode = request.slipSenderBankCode.trim().toUpperCase().slice(0, 16) || null;
          }
        }

        validatedPaymentRows.push({
          paymentMethod: request.paymentMethod,
          amountSatang: totalSatang,
          cashTenderedSatang,
          changeGivenSatang,
          senderBankCode,
          slipTransRefLast4,
          slipTransRefHash,
        });
      }

      // 6. Generate sequential Receipt Number & Country Tax Invoice Number (`ABB-` for TH, `INV-LA-` for LA)
      const orderCountRow = db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM sales_orders WHERE outlet_id = ? AND status != 'OPEN' AND id NOT LIKE 'SO-QRKDS-%'`
        )
        .get(request.outletId) as { cnt: number };
      let branchPrefix = '';
      if (request.outletId !== 'OUTLET-HQ') {
        const outletRow = db
          .prepare(`SELECT code FROM outlets WHERE id = ?`)
          .get(request.outletId) as { code?: string } | undefined;
        const rawCode =
          outletRow?.code ??
          request.outletId.replace(/^OUTLET-/i, '');
        branchPrefix = rawCode.replace(/[^A-Za-z0-9-]/g, '').toUpperCase() || 'BR';
      }

      // NEW-05: Use store local timezone (Asia/Bangkok or Asia/Vientiane, UTC+07:00) for invoice date
      const dateStr = formatDateInTimeZoneYyyyMmDd(
        new Date(),
        getStoreTimeZone(fiscal.countryCode)
      ).replace(/-/g, '');
      const invoiceSeriesPrefix = fiscal.countryCode === 'LA' ? 'INV-LA' : 'ABB';
      const checkDupReceipt = db.prepare(
        `SELECT 1 FROM sales_orders WHERE receipt_number = ? OR abb_tax_invoice_no = ? LIMIT 1`
      );
      let nextSeq = Number(orderCountRow.cnt) + 1;
      let receiptNumber = '';
      let abbTaxInvoiceNo = '';
      while (true) {
        const seqPadded = String(nextSeq).padStart(6, '0');
        receiptNumber = branchPrefix
          ? `RCP-${branchPrefix}-${dateStr}-${seqPadded}`
          : `RCP-${dateStr}-${seqPadded}`;
        abbTaxInvoiceNo = branchPrefix
          ? `${invoiceSeriesPrefix}-${branchPrefix}-${dateStr}-${seqPadded}`
          : `${invoiceSeriesPrefix}-${dateStr}-${seqPadded}`;
        if (!checkDupReceipt.get(receiptNumber, abbTaxInvoiceNo)) {
          break;
        }
        nextSeq += 1;
      }
      const salesOrderId = `SO-${randomUUID()}`;
      const createdAt = new Date().toISOString();

      // 7. Insert sales_orders, sales_order_items, sales_order_item_modifiers, payment_transactions
      const cleanTableOrQueue = request.tableOrQueueNo?.trim() || null;
      db.prepare(
        `INSERT INTO sales_orders (
           id, idempotency_key, receipt_number, abb_tax_invoice_no,
           outlet_id, terminal_id, shift_id, cashier_id, order_type, table_or_queue_no, status,
           tax_mode, subtotal_satang, discount_satang, tax_satang, total_satang,
           total_cogs_micro_baht, created_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'COMPLETED', ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        salesOrderId,
        request.idempotencyKey,
        receiptNumber,
        abbTaxInvoiceNo,
        request.outletId,
        request.terminalId,
        request.shiftId,
        request.cashierId,
        request.orderType,
        cleanTableOrQueue,
        request.taxMode,
        subtotalSatang,
        discountSatang,
        taxSatang,
        totalSatang,
        totalCogsMicroBaht,
        createdAt
      );

      const insertOrderItem = db.prepare(
        `INSERT INTO sales_order_items (
           id, sales_order_id, variant_id, quantity_milli, unit_price_satang,
           modifiers_total_satang, discount_satang, line_total_satang, line_cogs_micro_baht, notes
         ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`
      );
      for (const line of lineSummaries) {
        insertOrderItem.run(
          line.salesOrderItemId,
          salesOrderId,
          line.variantId,
          line.quantityMilli,
          line.unitPriceSatang,
          line.modifiersTotalSatang,
          line.lineTotalSatang,
          line.lineCogsMicroBaht,
          line.notes ?? null
        );
      }

      const insertOrderMod = db.prepare(
        `INSERT INTO sales_order_item_modifiers (
           id, sales_order_item_id, modifier_id, modifier_name_snapshot,
           price_delta_satang, component_variant_id, deducted_qty_milli, modifier_cogs_micro_baht
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const rec of lineModifierRecords) {
        insertOrderMod.run(
          `SOIM-${randomUUID()}`,
          rec.salesOrderItemId,
          rec.modifier.id,
          rec.modifier.name,
          rec.modifier.priceDeltaSatang,
          rec.modifier.componentVariantId,
          rec.deductedQtyMilli,
          rec.modifierCogsMicroBaht
        );
      }

      const insertPaymentTx = db.prepare(
        `INSERT INTO payment_transactions (
           id, sales_order_id, payment_method, amount_satang,
           cash_tendered_satang, change_given_satang,
           sender_bank_code, slip_trans_ref_last4, slip_trans_ref_hash, verified_by_user_id
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      for (const pRow of validatedPaymentRows) {
        insertPaymentTx.run(
          `PAY-${randomUUID()}`,
          salesOrderId,
          pRow.paymentMethod,
          pRow.amountSatang,
          pRow.cashTenderedSatang,
          pRow.changeGivenSatang,
          pRow.senderBankCode,
          pRow.slipTransRefLast4,
          pRow.slipTransRefHash,
          request.cashierId
        );
      }

      if (netCashAddedToDrawerSatang > 0) {
        db.prepare(
          `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang + ? WHERE id = ?`
        ).run(netCashAddedToDrawerSatang, request.shiftId);
      }

      if (fxTender) {
        db.prepare(
          `INSERT INTO security_audit_logs (
             event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
           ) VALUES ('FX_CASH_TENDER', ?, ?, ?, ?, ?)`
        ).run(
          request.cashierId,
          request.terminalId,
          salesOrderId,
          request.shiftId,
          JSON.stringify(fxTender)
        );
      }

      if (cashRoundingDiscountSatang > 0) {
        db.prepare(
          `INSERT INTO security_audit_logs (
             event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
           ) VALUES ('CASH_ROUNDING_DISCOUNT', ?, ?, ?, ?, ?)`
        ).run(
          request.cashierId,
          request.terminalId,
          salesOrderId,
          request.shiftId,
          JSON.stringify({ cashRoundingDiscountSatang, manualDiscountSatang })
        );
      }

      if (
        request.authorizedByManagerId &&
        manualDiscountSatang > 0 &&
        (increasesKitchenHeldDiscount || exceedsCashierCap)
      ) {
        db.prepare(
          `INSERT INTO security_audit_logs (
             event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
           ) VALUES ('CHECKOUT_DISCOUNT_AUTHORIZED', ?, ?, ?, ?, ?)`
        ).run(
          request.authorizedByManagerId,
          request.terminalId,
          salesOrderId,
          String(existingHeldBillDiscountSatang),
          String(manualDiscountSatang)
        );
      }

      // 8. Deduct Stock in inventory_levels and record immutable inventory_transactions
      const getLevel = db.prepare(
        `SELECT in_stock_milli, average_cost_micro_baht
         FROM inventory_levels WHERE outlet_id = ? AND variant_id = ?`
      );
      const upsertLevel = db.prepare(
        `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
           in_stock_milli = excluded.in_stock_milli,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );
      const insertInvTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'SALES_ORDER', ?, ?)`
      );

      for (const ded of allDeductions) {
        if (ded.quantityChangeMilli === 0) continue;
        const lvl = getLevel.get(request.outletId, ded.variantId) as
          | { in_stock_milli: number; average_cost_micro_baht: number }
          | undefined;
        const stockBefore = Number(lvl?.in_stock_milli ?? 0);
        const currentMac = Number(lvl?.average_cost_micro_baht ?? ded.unitCostMicroBaht);
        const stockAfter = stockBefore + ded.quantityChangeMilli;

        upsertLevel.run(
          `INV-${request.outletId}-${ded.variantId}`,
          request.outletId,
          ded.variantId,
          stockAfter,
          currentMac
        );

        insertInvTx.run(
          `TX-${randomUUID()}`,
          request.outletId,
          ded.variantId,
          ded.transactionType,
          ded.quantityChangeMilli,
          stockBefore,
          stockAfter,
          ded.unitCostMicroBaht,
          salesOrderId,
          request.cashierId
        );
      }

      // 9. Enqueue Kitchen Orders (KDS) split automatically per station (BAR / MAIN / etc.)
      let kitchenOrderSequenceId: number | null = null;
      const kitchenLines = lineSummaries.filter((l) => {
        if (l.skipKds) return false;
        const v = catalogMap.get(l.variantId);
        return v && v.kitchenStation !== 'NONE';
      });

      if (kitchenLines.length > 0 && !request.skipKdsEnqueue) {
        const queueNumber = cleanTableOrQueue || `Q-${String(nextSeq).padStart(3, '0')}`;
        const linesByStation = new Map<string, typeof kitchenLines>();
        for (const kl of kitchenLines) {
          const st = catalogMap.get(kl.variantId)?.kitchenStation;
          const station = st && st !== 'NONE' ? st : 'BAR';
          const bucket = linesByStation.get(station) ?? [];
          bucket.push(kl);
          linesByStation.set(station, bucket);
        }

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
          const koId = `KO-${randomUUID()}`;
          const koResult = insertKo.run(
            koId,
            salesOrderId,
            request.outletId,
            station,
            queueNumber
          );
          if (kitchenOrderSequenceId === null) {
            kitchenOrderSequenceId = Number(koResult.lastInsertRowid);
          }

          for (const kl of stationLines) {
            const modParts: string[] = [];
            if (kl.selectedModifiers.length > 0) {
              modParts.push(kl.selectedModifiers.map((m) => m.name).join(', '));
            }
            if (kl.notes) {
              modParts.push(`[Note: ${kl.notes}]`);
            }
            const modText = modParts.length > 0 ? modParts.join(' · ') : null;
            insertKoItem.run(
              `KOI-${randomUUID()}`,
              koId,
              kl.salesOrderItemId,
              kl.itemName,
              modText,
              kl.quantityMilli
            );
          }
        }
      }

      if (targetHeldBillId) {
        const currentHeldBills = this.host.readHeldBillsOnDb(db, request.outletId);
        const nextHeldBills = currentHeldBills.filter((b) => b.id !== targetHeldBillId);
        this.host.writeHeldBillsOnDb(db, request.outletId, nextHeldBills, request.cashierId);
      }

      return {
        salesOrderId,
        idempotencyKey: request.idempotencyKey,
        replayedFromIdempotencyKey: false,
        receiptNumber,
        abbTaxInvoiceNo,
        outletId: request.outletId,
        terminalId: request.terminalId,
        shiftId: request.shiftId,
        cashierId: request.cashierId,
        orderType: request.orderType,
        tableOrQueueNo: cleanTableOrQueue,
        taxMode: request.taxMode,
        subtotalSatang,
        discountSatang,
        manualDiscountSatang,
        cashRoundingDiscountSatang,
        netBeforeTaxSatang,
        taxSatang,
        totalSatang,
        totalCogsMicroBaht,
        paymentMethod: (validatedPaymentRows[0]?.paymentMethod ?? request.paymentMethod),
        paymentSummaryLabel:
          validatedPaymentRows.length === 0 && totalSatang === 0
            ? 'COMPLIMENTARY (0)'
            : validatedPaymentRows.length > 1
              ? validatedPaymentRows.map((p) => p.paymentMethod).join(' + ')
              : (validatedPaymentRows[0]?.paymentMethod ?? request.paymentMethod),
        payments: validatedPaymentRows.map((p) => ({
          paymentMethod: p.paymentMethod,
          amountSatang: p.amountSatang,
          cashTenderedSatang: p.cashTenderedSatang,
          changeGivenSatang: p.changeGivenSatang,
          senderBankCode: p.senderBankCode,
          slipTransRefLast4: p.slipTransRefLast4,
        })),
        cashTenderedSatang,
        changeGivenSatang,
        fxTender,
        senderBankCode,
        slipTransRefLast4,
        slipTransRefHash,
        slipTransRefHashes: allSlipTransRefHashes,
        kitchenOrderSequenceId,
        settledHeldBillTableLabel,
        lines: lineSummaries,
        stockDeductions: allDeductions,
        createdAt,
      };
    });
  }

  public async voidSalesOrder(input: VoidSalesOrderInput): Promise<VoidSalesOrderResult> {
    return this.host.executeWriteImmediate((db) => {
      const order = db
        .prepare(
          `SELECT
             so.id, so.outlet_id, so.terminal_id, so.shift_id, so.receipt_number, so.abb_tax_invoice_no,
             so.status, so.total_satang
           FROM sales_orders so
           WHERE so.id = ?`
        )
        .get(input.salesOrderId) as Record<string, unknown> | undefined;

      if (!order) {
        throw new Error(`HTTP 404 Sales order not found: ${input.salesOrderId}`);
      }
      if (String(order.status) === 'VOIDED') {
        throw new Error(`HTTP 409 Sales order ${input.salesOrderId} is already VOIDED`);
      }
      // NEW-02: Refuse voiding OPEN orders (such as KDS placeholder rows `SO-QRKDS-*`)
      if (String(order.status) !== 'COMPLETED') {
        throw new Error(
          `HTTP 409 Cannot void sales order ${input.salesOrderId} with status '${String(order.status)}' (only COMPLETED orders may be voided)`
        );
      }

      const outletId = String(order.outlet_id);
      const terminalId = String(order.terminal_id);
      const shiftId = String(order.shift_id);
      const totalSatang = Number(order.total_satang);
      const paymentRows = db
        .prepare(
          `SELECT payment_method
           FROM payment_transactions
           WHERE sales_order_id = ?
           ORDER BY rowid ASC`
        )
        .all(input.salesOrderId) as Array<{ payment_method: string }>;
      const paymentMethod =
        paymentRows.length === 0 && totalSatang === 0
          ? 'COMPLIMENTARY (0)'
          : paymentRows.map((r) => String(r.payment_method)).join(' + ') || 'CASH';

      // Query exact historical inventory_transactions for this sales order
      const origTxRows = db
        .prepare(
          `SELECT variant_id, quantity_change_milli, unit_cost_micro_baht
           FROM inventory_transactions
           WHERE reference_type = 'SALES_ORDER' AND reference_id = ?
           ORDER BY created_at ASC, id ASC`
        )
        .all(input.salesOrderId) as Array<{
          variant_id: string;
          quantity_change_milli: number;
          unit_cost_micro_baht: number;
        }>;

      const getLevel = db.prepare(
        `SELECT in_stock_milli, average_cost_micro_baht
         FROM inventory_levels WHERE outlet_id = ? AND variant_id = ?`
      );
      const upsertLevel = db.prepare(
        `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
           in_stock_milli = excluded.in_stock_milli,
           average_cost_micro_baht = excluded.average_cost_micro_baht,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );
      const insertVoidTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'VOID_RETURN', ?, ?, ?, ?, 'VOID_SALES_ORDER', ?, ?)`
      );

      const reversedLedgerEntries: Array<{
        variantId: string;
        restoredQtyMilli: MilliUnit;
        historicalUnitCostMicroBaht: MicroBaht;
        stockAfterMilli: MilliUnit;
      }> = [];

      // Aggregate net restored qty & weighted historical cost per variant so MAC updates once per variant without sub-step drift
      const aggByVariant = new Map<
        string,
        { netRestoredQtyMilli: number; weightedCostNum: bigint; fallbackUnitCostMicroBaht: number }
      >();
      for (const orig of origTxRows) {
        const restoredQtyMilli = -Number(orig.quantity_change_milli);
        if (restoredQtyMilli === 0) continue;
        const unitCost = Number(orig.unit_cost_micro_baht);
        const cur = aggByVariant.get(orig.variant_id) ?? {
          netRestoredQtyMilli: 0,
          weightedCostNum: 0n,
          fallbackUnitCostMicroBaht: unitCost,
        };
        cur.netRestoredQtyMilli += restoredQtyMilli;
        cur.weightedCostNum += BigInt(restoredQtyMilli) * BigInt(unitCost);
        aggByVariant.set(orig.variant_id, cur);
      }

      const runningStockByVariant = new Map<string, number>();
      for (const [variantId, agg] of aggByVariant.entries()) {
        const weightedUnitCostMicroBaht =
          agg.netRestoredQtyMilli > 0
            ? Math.max(
              0,
              Number(roundDivBigInt(agg.weightedCostNum, BigInt(agg.netRestoredQtyMilli)))
            )
            : agg.fallbackUnitCostMicroBaht;
        const lvl = getLevel.get(outletId, variantId) as
          | { in_stock_milli: number; average_cost_micro_baht: number }
          | undefined;
        const stockBefore = Number(lvl?.in_stock_milli ?? 0);
        const macBefore = Number(lvl?.average_cost_micro_baht ?? weightedUnitCostMicroBaht);
        const stockAfter = stockBefore + agg.netRestoredQtyMilli;
        const macAfter =
          agg.netRestoredQtyMilli > 0
            ? computeNewMovingAverageCost(
              stockBefore,
              macBefore,
              agg.netRestoredQtyMilli,
              weightedUnitCostMicroBaht
            )
            : macBefore;

        upsertLevel.run(
          `INV-${outletId}-${variantId}`,
          outletId,
          variantId,
          stockAfter,
          macAfter
        );
        runningStockByVariant.set(variantId, stockBefore);
      }

      // Emit exact individual VOID_RETURN ledger rows so the historical audit mirror invariant holds 100%
      for (const orig of origTxRows) {
        const restoredQtyMilli = -Number(orig.quantity_change_milli);
        if (restoredQtyMilli === 0) continue;

        const historicalUnitCostMicroBaht = Number(orig.unit_cost_micro_baht);
        const stockBefore = runningStockByVariant.get(orig.variant_id) ?? 0;
        const stockAfter = stockBefore + restoredQtyMilli;
        runningStockByVariant.set(orig.variant_id, stockAfter);

        insertVoidTx.run(
          `TX-${randomUUID()}`,
          outletId,
          orig.variant_id,
          restoredQtyMilli,
          stockBefore,
          stockAfter,
          historicalUnitCostMicroBaht,
          input.salesOrderId,
          input.voidedByUserId
        );

        reversedLedgerEntries.push({
          variantId: orig.variant_id,
          restoredQtyMilli,
          historicalUnitCostMicroBaht,
          stockAfterMilli: stockAfter,
        });
      }

      // Mark sales_orders as VOIDED
      db.prepare(
        `UPDATE sales_orders
         SET status = 'VOIDED',
             voided_by = ?,
             void_reason = ?,
             voided_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(input.voidedByUserId, input.voidReason, input.salesOrderId);

      // Cancel any associated kitchen_orders
      db.prepare(
        `UPDATE kitchen_orders
         SET status = 'CANCELLED', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE sales_order_id = ?`
      ).run(input.salesOrderId);

      // Decrement expected_cash_satang by exact CASH portion paid on this order (supports Split Payments)
      const cashLegSum = db
        .prepare(
          `SELECT COALESCE(SUM(amount_satang), 0) AS cashPaid
           FROM payment_transactions
           WHERE sales_order_id = ? AND payment_method = 'CASH'`
        )
        .get(input.salesOrderId) as { cashPaid: number };
      const cashToReverseSatang = Number(cashLegSum.cashPaid ?? 0);
      if (cashToReverseSatang > 0) {
        const origShift = db
          .prepare(`SELECT status FROM pos_shifts WHERE id = ?`)
          .get(shiftId) as { status?: string } | undefined;

        if (origShift?.status === 'OPEN') {
          db.prepare(
            `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ? WHERE id = ?`
          ).run(cashToReverseSatang, shiftId);
        } else {
          // BUG-10: Cross-shift void: never mutate historical CLOSED shift totals;
          // deduct from active OPEN drawer on the SAME outlet + terminal, or refuse HTTP 409 if no open shift exists.
          const currentOpenShift = db
            .prepare(
              `SELECT id FROM pos_shifts
               WHERE outlet_id = ? AND terminal_id = ? AND status = 'OPEN'
               ORDER BY opened_at DESC LIMIT 1`
            )
            .get(outletId, terminalId) as { id?: string } | undefined;

          if (!currentOpenShift?.id) {
            throw new Error(
              `HTTP 409 Cannot process cross-shift cash refund for ${String(order.receipt_number)}: no active OPEN shift found on terminal ${terminalId}. Please open a shift before voiding.`
            );
          }

          db.prepare(
            `INSERT INTO cash_drawer_movements (
               id, shift_id, movement_type, amount_satang, reason, performed_by
             ) VALUES (?, ?, 'PAID_OUT', ?, ?, ?)`
          ).run(
            `CDM-VOID-${randomUUID()}`,
            currentOpenShift.id,
            cashToReverseSatang,
            `คืนเงินสดยกเลิกบิลข้ามกะ ${String(order.receipt_number)} (${input.voidReason})`,
            input.voidedByUserId
          );
          db.prepare(
            `UPDATE pos_shifts SET expected_cash_satang = expected_cash_satang - ? WHERE id = ?`
          ).run(cashToReverseSatang, currentOpenShift.id);
        }
      }

      // Append immutable row to security_audit_logs
      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('SALES_ORDER_VOIDED', ?, ?, 'COMPLETED', ?)`
      ).run(input.voidedByUserId, input.salesOrderId, `VOIDED:${input.voidReason}`);

      return {
        salesOrderId: input.salesOrderId,
        receiptNumber: String(order.receipt_number),
        abbTaxInvoiceNo: String(order.abb_tax_invoice_no),
        refundedTotalSatang: totalSatang,
        paymentMethod,
        reversedLedgerEntries,
      };
    });
  }

  public listShiftsHistory(outletId = 'OUTLET-HQ', limit = 20): PosShiftDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT id, shift_number AS shiftNumber, outlet_id AS outletId, terminal_id AS terminalId,
                  opened_by AS openedBy, status, opening_cash_satang AS openingCashSatang,
                  expected_cash_satang AS expectedCashSatang, counted_cash_satang AS countedCashSatang,
                  cash_variance_satang AS cashVarianceSatang, opened_at AS openedAt
           FROM pos_shifts
           WHERE outlet_id = ?
           ORDER BY opened_at DESC, rowid DESC
           LIMIT ?`
        )
        .all(outletId, limit) as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        shiftNumber: String(r.shiftNumber),
        outletId: String(r.outletId),
        terminalId: String(r.terminalId),
        openedBy: String(r.openedBy),
        status: String(r.status) as 'OPEN' | 'CLOSED',
        openingCashSatang: Number(r.openingCashSatang),
        expectedCashSatang: Number(r.expectedCashSatang),
        countedCashSatang: r.countedCashSatang === null ? null : Number(r.countedCashSatang),
        cashVarianceSatang: r.cashVarianceSatang === null ? null : Number(r.cashVarianceSatang),
        openedAt: String(r.openedAt),
      }));
    });
  }

  public listCashDrawerMovements(shiftId: string): Array<
    CashDrawerMovementRecord & { createdAt: string; performedByName: string }
  > {
    return this.host.executeRead((db) => {
      const shiftMeta = db
        .prepare(`SELECT status, closed_at AS closedAt FROM pos_shifts WHERE id = ?`)
        .get(shiftId) as { status?: string; closedAt?: string | null } | undefined;
      const closedAt = shiftMeta?.closedAt ?? null;

      const rows = db
        .prepare(
          `SELECT m.id, m.shift_id AS shiftId, m.movement_type AS movementType,
                  m.amount_satang AS amountSatang, m.reason, m.performed_by AS performedByUserId,
                  COALESCE(u.display_name, m.performed_by) AS performedByName,
                  m.created_at AS createdAt
           FROM cash_drawer_movements m
           LEFT JOIN users u ON u.id = m.performed_by
           WHERE m.shift_id = ?
           ORDER BY m.created_at ASC, m.rowid ASC`
        )
        .all(shiftId) as Array<Record<string, unknown>>;

      // BUG-12: Interleave completed cash sales chronologically so CASH_DROP funded by cash sales never shows negative running balance
      const cashSales = db
        .prepare(
          `SELECT pt.amount_satang AS amountSatang, so.created_at AS createdAt
           FROM payment_transactions pt
           JOIN sales_orders so ON so.id = pt.sales_order_id
           WHERE so.shift_id = ?
             AND pt.payment_method = 'CASH'
             AND (
               so.status = 'COMPLETED'
               OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)
             )
           ORDER BY so.created_at ASC, pt.rowid ASC`
        )
        .all(shiftId, closedAt, closedAt) as Array<{ amountSatang: number; createdAt: string }>;

      let runningCash = 0;
      let cashSaleIdx = 0;
      return rows.map((r) => {
        const movementCreatedAt = String(r.createdAt);
        while (
          cashSaleIdx < cashSales.length &&
          cashSales[cashSaleIdx]!.createdAt <= movementCreatedAt
        ) {
          runningCash += Number(cashSales[cashSaleIdx]!.amountSatang);
          cashSaleIdx += 1;
        }
        const type = String(r.movementType) as CashDrawerMovementRecord['movementType'];
        const amt = Number(r.amountSatang);
        if (type === 'OPENING_FLOAT' || type === 'PAID_IN') {
          runningCash += amt;
        } else {
          runningCash -= amt;
        }
        return {
          id: String(r.id),
          shiftId: String(r.shiftId),
          movementType: type,
          amountSatang: amt,
          reason: String(r.reason),
          performedByUserId: String(r.performedByUserId),
          performedByName: String(r.performedByName),
          expectedCashAfterSatang: runningCash,
          createdAt: movementCreatedAt,
        };
      });
    });
  }

  public listRecentSalesOrders(outletId = 'OUTLET-HQ', limit = 40): SalesOrderHistoryDto[] {
    return this.host.executeRead((db) => {
      const orders = db
        .prepare(
          `SELECT
             so.id AS salesOrderId,
             so.receipt_number AS receiptNumber,
             so.abb_tax_invoice_no AS abbTaxInvoiceNo,
             so.shift_id AS shiftId,
             so.cashier_id AS cashierId,
             COALESCE(u.display_name, so.cashier_id) AS cashierName,
             so.order_type AS orderType,
             so.table_or_queue_no AS tableOrQueueNo,
             so.status,
             so.tax_mode AS taxMode,
             so.subtotal_satang AS subtotalSatang,
             so.discount_satang AS discountSatang,
             so.tax_satang AS taxSatang,
             so.total_satang AS totalSatang,
             so.total_cogs_micro_baht AS totalCogsMicroBaht,
             so.void_reason AS voidReason,
             so.created_at AS createdAt
           FROM sales_orders so
           LEFT JOIN users u ON u.id = so.cashier_id
           WHERE so.outlet_id = ?
             AND so.status != 'OPEN'
             AND so.id NOT LIKE 'SO-QRKDS-%'
           ORDER BY so.created_at DESC, so.rowid DESC
           LIMIT ?`
        )
        .all(outletId, limit) as Array<Record<string, unknown>>;

      const paymentStmt = db.prepare(
        `SELECT
           payment_method AS paymentMethod,
           amount_satang AS amountSatang,
           cash_tendered_satang AS cashTenderedSatang,
           change_given_satang AS changeGivenSatang,
           sender_bank_code AS senderBankCode,
           slip_trans_ref_last4 AS slipTransRefLast4
         FROM payment_transactions
         WHERE sales_order_id = ?
         ORDER BY rowid ASC`
      );

      const lineStmt = db.prepare(
        `SELECT
           soi.id AS salesOrderItemId,
           soi.variant_id AS variantId,
           i.name AS itemName,
           i.unit_name AS unitName,
           soi.quantity_milli AS quantityMilli,
           soi.unit_price_satang AS unitPriceSatang,
           soi.modifiers_total_satang AS modifiersTotalSatang,
           soi.line_total_satang AS lineTotalSatang
         FROM sales_order_items soi
         JOIN item_variants v ON v.id = soi.variant_id
         JOIN items i ON i.id = v.item_id
         WHERE soi.sales_order_id = ?
         ORDER BY soi.rowid ASC`
      );

      const modStmt = db.prepare(
        `SELECT modifier_name_snapshot AS name, price_delta_satang AS priceDeltaSatang
         FROM sales_order_item_modifiers
         WHERE sales_order_item_id = ?`
      );
      const fxAuditStmt = db.prepare(
        `SELECT new_value_redacted AS fxJson
         FROM security_audit_logs
         WHERE event_type = 'FX_CASH_TENDER' AND target_key = ?
         ORDER BY id DESC LIMIT 1`
      );
      const roundingAuditStmt = db.prepare(
        `SELECT new_value_redacted AS roundingSatangStr
         FROM security_audit_logs
         WHERE event_type = 'CASH_ROUNDING_DISCOUNT' AND target_key = ?
         ORDER BY id DESC LIMIT 1`
      );

      return orders.map((o) => {
        const orderId = String(o.salesOrderId);
        const subtotalSatang = Number(o.subtotalSatang);
        const discountSatang = Number(o.discountSatang);
        const taxSatang = Number(o.taxSatang);
        const totalSatang = Number(o.totalSatang);
        const taxMode = String(o.taxMode) as TaxMode;
        const afterDiscount = Math.max(0, subtotalSatang - discountSatang);
        const netBeforeTaxSatang =
          taxMode === 'INCLUSIVE' ? afterDiscount - taxSatang : afterDiscount;

        const rawPayments = paymentStmt.all(orderId) as Array<Record<string, unknown>>;
        const payments = rawPayments.map((p) => ({
          paymentMethod: String(p.paymentMethod) as CheckoutOrderRequest['paymentMethod'],
          amountSatang: Number(p.amountSatang),
          cashTenderedSatang:
            p.cashTenderedSatang === null ? null : Number(p.cashTenderedSatang),
          changeGivenSatang: p.changeGivenSatang === null ? null : Number(p.changeGivenSatang),
          senderBankCode: p.senderBankCode === null ? null : String(p.senderBankCode),
          slipTransRefLast4: p.slipTransRefLast4 === null ? null : String(p.slipTransRefLast4),
        }));

        const primaryPay = payments[0];
        const paymentSummaryLabel =
          payments.length === 0 && totalSatang === 0
            ? 'COMPLIMENTARY (0)'
            : payments.length > 1
              ? payments.map((p) => p.paymentMethod).join(' + ')
              : (primaryPay?.paymentMethod ?? 'CASH');

        // BUG-06: Aggregate cashTendered & changeGiven across ALL CASH legs (not just [0])
        const cashLegs = payments.filter((p) => p.paymentMethod === 'CASH');
        const historyCashTendered =
          payments.length === 0 && totalSatang === 0
            ? 0
            : cashLegs.length > 0 && cashLegs.some((p) => p.cashTenderedSatang !== null)
              ? cashLegs.reduce((s, p) => s + (p.cashTenderedSatang ?? 0), 0)
              : null;
        const historyChangeGiven =
          payments.length === 0 && totalSatang === 0
            ? 0
            : cashLegs.length > 0 && cashLegs.some((p) => p.changeGivenSatang !== null)
              ? cashLegs.reduce((s, p) => s + (p.changeGivenSatang ?? 0), 0)
              : null;

        const rawLines = lineStmt.all(orderId) as Array<Record<string, unknown>>;
        const lines = rawLines.map((l) => {
          const itemId = String(l.salesOrderItemId);
          const mods = (modStmt.all(itemId) as Array<Record<string, unknown>>).map((m) => ({
            name: String(m.name),
            priceDeltaSatang: Number(m.priceDeltaSatang),
          }));
          return {
            salesOrderItemId: itemId,
            variantId: String(l.variantId),
            itemName: String(l.itemName),
            unitName: String(l.unitName),
            quantityMilli: Number(l.quantityMilli),
            unitPriceSatang: Number(l.unitPriceSatang),
            modifiersTotalSatang: Number(l.modifiersTotalSatang),
            lineTotalSatang: Number(l.lineTotalSatang),
            modifiers: mods,
          };
        });

        const fxRow = fxAuditStmt.get(orderId) as { fxJson?: string } | undefined;
        let fxTender: FxCashTenderDetailDto | null = null;
        if (fxRow?.fxJson) {
          try {
            fxTender = JSON.parse(fxRow.fxJson) as FxCashTenderDetailDto;
          } catch {
            fxTender = null;
          }
        }

        const roundingAudit = this.parseCashRoundingAudit(
          (
            roundingAuditStmt.get(orderId) as { roundingSatangStr?: string } | undefined
          )?.roundingSatangStr,
          discountSatang
        );

        return {
          salesOrderId: orderId,
          receiptNumber: String(o.receiptNumber),
          abbTaxInvoiceNo: o.abbTaxInvoiceNo === null ? null : String(o.abbTaxInvoiceNo),
          shiftId: String(o.shiftId),
          cashierId: String(o.cashierId),
          cashierName: String(o.cashierName),
          orderType: String(o.orderType) as CheckoutOrderRequest['orderType'],
          tableOrQueueNo: o.tableOrQueueNo === null ? null : String(o.tableOrQueueNo),
          status: String(o.status) as 'OPEN' | 'COMPLETED' | 'VOIDED',
          taxMode,
          subtotalSatang,
          discountSatang,
          manualDiscountSatang: roundingAudit.manualDiscountSatang,
          cashRoundingDiscountSatang: roundingAudit.cashRoundingDiscountSatang,
          netBeforeTaxSatang,
          taxSatang,
          totalSatang,
          totalCogsMicroBaht: Number(o.totalCogsMicroBaht),
          paymentMethod: (primaryPay?.paymentMethod ?? 'CASH') as CheckoutOrderRequest['paymentMethod'],
          paymentSummaryLabel,
          payments,
          cashTenderedSatang: historyCashTendered,
          changeGivenSatang: historyChangeGiven,
          fxTender,
          senderBankCode:
            payments.find((p) => p.senderBankCode)?.senderBankCode ?? null,
          slipTransRefLast4:
            payments.find((p) => p.slipTransRefLast4)?.slipTransRefLast4 ?? null,
          voidReason: o.voidReason === null ? null : String(o.voidReason),
          createdAt: String(o.createdAt),
          lines,
        };
      });
    });
  }
}
