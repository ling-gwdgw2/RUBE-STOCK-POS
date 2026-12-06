/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: ReportsDomain
 * Extracted from sqlite-engine.ts (Stage R3).
 */

import { timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { roundDivBigInt, SCALE_BASIS_POINTS } from '../../../../shared-contracts/src/fixed-point.ts';
import type {
  ArAgingCustomerRowDto,
  ArAgingReportDto,
} from '../../../../shared-contracts/src/construction.ts';
import {
  formatDateInTimeZoneYyyyMmDd,
  getStoreTimeZone,
  localDateBoundToUtcIso,
  type FxCashTenderDetailDto,
  type ShiftFxCashSummaryDto,
} from '../../../../shared-contracts/src/currency.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';
import {
  type AbbSalesTaxReportDto,
  type InventoryValuationReportDto,
  type MenuGrossMarginReportDto,
  type ReportDateRangeFilter,
  type ShiftZReportDto,
} from './engine-types.ts';

export class ReportsDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  private readClosedShiftZReportSnapshotOnDb(
    db: DatabaseSync,
    shiftId: string
  ): ShiftZReportDto | null {
    const cfgKey = `z_report_snapshot_${shiftId}`;
    const row = db
      .prepare(`SELECT value, is_protected, hmac_signature_hex FROM store_config WHERE key = ?`)
      .get(cfgKey) as
      | { value?: string; is_protected?: number; hmac_signature_hex?: string | null }
      | undefined;
    if (!row?.value) return null;
    if (Number(row.is_protected ?? 0) === 1) {
      if (!row.hmac_signature_hex) {
        throw new Error(`Security Tamper Alert: Missing HMAC-SHA256 signature on '${cfgKey}'`);
      }
      const expectedHex = this.host.computeProtectedConfigHmacHex(cfgKey, row.value);
      const actualBuf = Buffer.from(row.hmac_signature_hex, 'hex');
      const expectedBuf = Buffer.from(expectedHex, 'hex');
      if (
        actualBuf.length === 0 ||
        actualBuf.length !== expectedBuf.length ||
        !timingSafeEqual(actualBuf, expectedBuf)
      ) {
        throw new Error(
          `Security Tamper Alert: Z-Report snapshot HMAC verification failed for '${cfgKey}'`
        );
      }
    }
    try {
      return JSON.parse(row.value) as ShiftZReportDto;
    } catch {
      return null;
    }
  }

  public saveClosedShiftZReportSnapshotOnDb(
    db: DatabaseSync,
    shiftId: string,
    actorUserId: string
  ): ShiftZReportDto {
    const snapshot = this.computeShiftZReportOnDb(db, shiftId, true);
    const cfgKey = `z_report_snapshot_${shiftId}`;
    const serialized = JSON.stringify(snapshot);
    const hmacHex = this.host.computeProtectedConfigHmacHex(cfgKey, serialized);
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, hmac_signature_hex, updated_by, updated_at)
       VALUES (?, ?, 1, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         is_protected = 1,
         hmac_signature_hex = excluded.hmac_signature_hex,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(cfgKey, serialized, hmacHex, actorUserId);
    return snapshot;
  }

  public computeShiftZReportOnDb(
    db: DatabaseSync,
    shiftId: string,
    skipSnapshotLookup = false
  ): ShiftZReportDto {
    const shiftRow = db
      .prepare(
        `SELECT
           id, shift_number, outlet_id, terminal_id, status,
           opening_cash_satang, expected_cash_satang, counted_cash_satang,
           cash_variance_satang, opened_at, closed_at
         FROM pos_shifts
         WHERE id = ?`
      )
      .get(shiftId) as Record<string, unknown> | undefined;

    if (!shiftRow) {
      throw new Error(`Shift not found: ${shiftId}`);
    }

    const isClosed = String(shiftRow.status) === 'CLOSED';
    const closedAt = shiftRow.closed_at === null ? null : String(shiftRow.closed_at);
    if (isClosed && !skipSnapshotLookup) {
      const snap = this.readClosedShiftZReportSnapshotOnDb(db, shiftId);
      if (snap) {
        return snap;
      }
    }

    // For CLOSED shifts without a stored snapshot (legacy rows), preserve shift-close accounting
    // by treating orders voided AFTER closed_at (cross-shift voids) as completed at close time.
    const orderSummary = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ? IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?) THEN 1 ELSE 0 END), 0) AS completedCount,
           COALESCE(SUM(CASE WHEN status = 'VOIDED' AND (? IS NULL OR voided_at IS NULL OR voided_at <= ?) THEN 1 ELSE 0 END), 0) AS voidedCount,
           COALESCE(SUM(CASE WHEN status = 'VOIDED' AND (? IS NULL OR voided_at IS NULL OR voided_at <= ?) THEN total_satang ELSE 0 END), 0) AS voidedTotalSatang,
           COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ? IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?) THEN subtotal_satang ELSE 0 END), 0) AS grossSalesSatang,
           COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ? IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?) THEN discount_satang ELSE 0 END), 0) AS discountTotalSatang,
           COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ? IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?) THEN tax_satang ELSE 0 END), 0) AS vatTotalSatang,
           COALESCE(SUM(CASE WHEN status = 'COMPLETED' OR (status = 'VOIDED' AND ? IS NOT NULL AND voided_at IS NOT NULL AND voided_at > ?) THEN total_satang ELSE 0 END), 0) AS netSalesTotalSatang
         FROM sales_orders
         WHERE shift_id = ?
           AND id NOT LIKE 'SO-QRKDS-%'`
      )
      .get(
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        shiftId
      ) as Record<string, unknown>;

    const paymentSummary = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN pt.payment_method = 'CASH' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)) THEN pt.amount_satang ELSE 0 END), 0) AS cashSalesSatang,
           COALESCE(SUM(CASE WHEN pt.payment_method = 'PROMPTPAY_QR' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)) THEN pt.amount_satang ELSE 0 END), 0) AS promptPayQrSalesSatang,
           COALESCE(SUM(CASE WHEN pt.payment_method = 'CARD' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)) THEN pt.amount_satang ELSE 0 END), 0) AS cardSalesSatang,
           COALESCE(SUM(CASE WHEN pt.payment_method = 'VOUCHER' AND (so.status = 'COMPLETED' OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)) THEN pt.amount_satang ELSE 0 END), 0) AS voucherSalesSatang
         FROM payment_transactions pt
         JOIN sales_orders so ON so.id = pt.sales_order_id
         WHERE so.shift_id = ?`
      )
      .get(
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        closedAt, closedAt,
        shiftId
      ) as Record<string, unknown>;

    const drawerSummary = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN movement_type = 'PAID_IN' THEN amount_satang ELSE 0 END), 0) AS paidInSatang,
           COALESCE(SUM(CASE WHEN movement_type = 'PAID_OUT' THEN amount_satang ELSE 0 END), 0) AS paidOutSatang,
           COALESCE(SUM(CASE WHEN movement_type = 'CASH_DROP' THEN amount_satang ELSE 0 END), 0) AS cashDropSatang
         FROM cash_drawer_movements
         WHERE shift_id = ?`
      )
      .get(shiftId) as Record<string, unknown>;

    // Construction AR & Credit Note Shift Reconciliation
    const arBilledRow = db
      .prepare(
        `SELECT COALESCE(SUM(
           MAX(0, so.total_satang - COALESCE((SELECT SUM(pt.amount_satang) FROM payment_transactions pt WHERE pt.sales_order_id = so.id), 0))
         ), 0) AS arBilledSatang
         FROM ar_invoices ai
         JOIN sales_orders so ON so.id = ai.sales_order_id
         WHERE so.shift_id = ?
           AND (
             so.status = 'COMPLETED'
             OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)
           )`
      )
      .get(shiftId, closedAt, closedAt) as { arBilledSatang?: number } | undefined;

    const arLegsRow = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN apl.payment_method = 'CASH' THEN (CASE WHEN ap.entry_kind = 'REVERSAL' THEN -apl.amount_satang ELSE apl.amount_satang END) ELSE 0 END), 0) AS arCashSatang,
           COALESCE(SUM(CASE WHEN apl.payment_method != 'CASH' THEN (CASE WHEN ap.entry_kind = 'REVERSAL' THEN -apl.amount_satang ELSE apl.amount_satang END) ELSE 0 END), 0) AS arNonCashSatang
         FROM ar_payment_legs apl
         JOIN ar_payments ap ON ap.id = apl.ar_payment_id
         WHERE ap.shift_id = ?`
      )
      .get(shiftId) as { arCashSatang?: number; arNonCashSatang?: number } | undefined;

    const arWhtRow = db
      .prepare(
        `SELECT COALESCE(SUM(CASE WHEN entry_kind = 'REVERSAL' THEN -wht_deducted_satang ELSE wht_deducted_satang END), 0) AS arWhtSatang
         FROM ar_payments
         WHERE shift_id = ?`
      )
      .get(shiftId) as { arWhtSatang?: number } | undefined;

    const cnShiftRow = db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN refund_method = 'CASH' THEN (CASE WHEN entry_kind = 'REVERSAL' THEN -total_refund_satang ELSE total_refund_satang END) ELSE 0 END), 0) AS cnCashSatang,
           COALESCE(SUM(CASE WHEN refund_method != 'CASH' THEN (CASE WHEN entry_kind = 'REVERSAL' THEN -total_refund_satang ELSE total_refund_satang END) ELSE 0 END), 0) AS cnNonCashSatang
         FROM sales_returns
         WHERE shift_id = ?`
      )
      .get(shiftId) as { cnCashSatang?: number; cnNonCashSatang?: number } | undefined;

    const netSalesTotalSatang = Number(orderSummary.netSalesTotalSatang ?? 0);
    const vatTotalSatang = Number(orderSummary.vatTotalSatang ?? 0);
    const expectedCashSatang = Number(shiftRow.expected_cash_satang);

    // Phase 5: Multi-Currency FX Drawer Summary (joins sales_orders so same-shift VOIDED bills are excluded,
    // while cross-shift voids after closed_at preserve closed shift's FX drawer balance)
    const fxRows = db
      .prepare(
        `SELECT sal.new_value_redacted AS fxJson
         FROM security_audit_logs sal
         JOIN sales_orders so ON so.id = sal.target_key
         WHERE sal.event_type = 'FX_CASH_TENDER'
           AND sal.old_value_redacted = ?
           AND (
             so.status = 'COMPLETED'
             OR (so.status = 'VOIDED' AND ? IS NOT NULL AND so.voided_at IS NOT NULL AND so.voided_at > ?)
           )`
      )
      .all(shiftId, closedAt, closedAt) as Array<{ fxJson?: string }>;

    let fxTransactionsCount = 0;
    let thbCollectedSatang = 0;
    let thbEquivalentBaseSatang = 0;
    let usdCollectedSatang = 0;
    let usdEquivalentBaseSatang = 0;
    for (const row of fxRows) {
      if (!row.fxJson) continue;
      try {
        const parsed = JSON.parse(row.fxJson) as Partial<FxCashTenderDetailDto>;
        if (parsed.currency === 'THB') {
          fxTransactionsCount += 1;
          thbCollectedSatang += Number(parsed.foreignAmountSatang ?? 0);
          thbEquivalentBaseSatang += Number(parsed.equivalentBaseSatang ?? 0);
        } else if (parsed.currency === 'USD') {
          fxTransactionsCount += 1;
          usdCollectedSatang += Number(parsed.foreignAmountSatang ?? 0);
          usdEquivalentBaseSatang += Number(parsed.equivalentBaseSatang ?? 0);
        }
      } catch {
        // ignore malformed historical row
      }
    }
    const totalForeignEquivalentBaseSatang = thbEquivalentBaseSatang + usdEquivalentBaseSatang;
    const fxCashSummary: ShiftFxCashSummaryDto = {
      fxTransactionsCount,
      thbCollectedSatang,
      thbEquivalentBaseSatang,
      usdCollectedSatang,
      usdEquivalentBaseSatang,
      totalForeignEquivalentBaseSatang,
      expectedNativeBaseCashInDrawerSatang: expectedCashSatang - totalForeignEquivalentBaseSatang,
    };

    return {
      shiftId: String(shiftRow.id),
      shiftNumber: String(shiftRow.shift_number),
      outletId: String(shiftRow.outlet_id),
      terminalId: String(shiftRow.terminal_id),
      status: String(shiftRow.status) as 'OPEN' | 'CLOSED',
      openedAt: String(shiftRow.opened_at),
      closedAt,
      openingCashSatang: Number(shiftRow.opening_cash_satang),
      cashSalesSatang: Number(paymentSummary.cashSalesSatang ?? 0),
      promptPayQrSalesSatang: Number(paymentSummary.promptPayQrSalesSatang ?? 0),
      cardSalesSatang: Number(paymentSummary.cardSalesSatang ?? 0),
      voucherSalesSatang: Number(paymentSummary.voucherSalesSatang ?? 0),
      paidInSatang: Number(drawerSummary.paidInSatang ?? 0),
      paidOutSatang: Number(drawerSummary.paidOutSatang ?? 0),
      cashDropSatang: Number(drawerSummary.cashDropSatang ?? 0),
      voidedOrdersCount: Number(orderSummary.voidedCount ?? 0),
      voidedTotalSatang: Number(orderSummary.voidedTotalSatang ?? 0),
      completedOrdersCount: Number(orderSummary.completedCount ?? 0),
      grossSalesSatang: Number(orderSummary.grossSalesSatang ?? 0),
      discountTotalSatang: Number(orderSummary.discountTotalSatang ?? 0),
      netBeforeTaxSatang: netSalesTotalSatang - vatTotalSatang,
      vatTotalSatang,
      netSalesTotalSatang,
      expectedCashSatang,
      countedCashSatang:
        shiftRow.counted_cash_satang === null ? null : Number(shiftRow.counted_cash_satang),
      cashVarianceSatang:
        shiftRow.cash_variance_satang === null ? null : Number(shiftRow.cash_variance_satang),
      arBilledInShiftSatang: Number(arBilledRow?.arBilledSatang ?? 0),
      arCollectedCashSatang: Number(arLegsRow?.arCashSatang ?? 0),
      arCollectedNonCashSatang: Number(arLegsRow?.arNonCashSatang ?? 0),
      arWhtDeductedSatang: Number(arWhtRow?.arWhtSatang ?? 0),
      creditNoteCashRefundSatang: Number(cnShiftRow?.cnCashSatang ?? 0),
      creditNoteNonCashRefundSatang: Number(cnShiftRow?.cnNonCashSatang ?? 0),
      fxCashSummary,
    };
  }

  public generateShiftZReport(shiftId: string): ShiftZReportDto {
    return this.host.executeRead((db) => this.computeShiftZReportOnDb(db, shiftId, false));
  }

  private normalizeDateBound(dateStr?: string): string | null {
    const trimmed = dateStr?.trim();
    if (!trimmed) return null;
    return /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? trimmed : null;
  }

  public generateAbbSalesTaxReport(
    outletId = 'OUTLET-HQ',
    dateRange?: ReportDateRangeFilter
  ): AbbSalesTaxReportDto {
    const startBound = this.normalizeDateBound(dateRange?.startDate);
    const endBound = this.normalizeDateBound(dateRange?.endDate);
    return this.host.executeRead((db) => {
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const startUtcIso = startBound
        ? localDateBoundToUtcIso(startBound, 'START', fiscal.countryCode)
        : null;
      const endUtcIso = endBound
        ? localDateBoundToUtcIso(endBound, 'END', fiscal.countryCode)
        : null;
      const rows = db
        .prepare(
          `SELECT
             so.id AS salesOrderId,
             COALESCE(cm.full_tax_invoice_no, so.abb_tax_invoice_no, so.receipt_number) AS abbTaxInvoiceNo,
             so.receipt_number AS receiptNumber,
             so.order_type AS orderType,
             so.tax_mode AS taxMode,
             so.status,
             so.subtotal_satang AS subtotalSatang,
             so.discount_satang AS discountSatang,
             so.tax_satang AS taxSatang,
             so.total_satang AS totalSatang,
             so.created_at AS createdAt,
             COALESCE(cm.document_type, 'ABB_RECEIPT') AS documentType,
             COALESCE(cm.delivery_fee_satang, 0) AS deliveryFeeSatang,
             COALESCE(cm.delivery_fee_taxable, 0) AS deliveryFeeTaxable,
             COALESCE(cm.customer_name_snapshot, '') AS customerName,
             COALESCE(cm.customer_tax_id_snapshot, '') AS customerTaxId,
             COALESCE(cm.customer_branch_code_snapshot, '00000') AS customerBranchCode
           FROM sales_orders so
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           WHERE so.outlet_id = ?
             AND so.status != 'OPEN'
             AND so.id NOT LIKE 'SO-QRKDS-%'
             AND (? IS NULL OR so.created_at >= ?)
             AND (? IS NULL OR so.created_at <= ?)
           ORDER BY so.created_at ASC, so.id ASC`
        )
        .all(outletId, startUtcIso, startUtcIso, endUtcIso, endUtcIso) as Array<Record<string, unknown>>;

      let activeInvoiceCount = 0;
      let voidedInvoiceCount = 0;
      let totalNetBeforeTaxSatang = 0;
      let totalExemptDeliverySatang = 0;
      let totalVatSatang = 0;
      let totalGrossAmountSatang = 0;

      const invoices: Array<AbbSalesTaxReportDto['invoices'][number]> = rows.map((r) => {
        const status = String(r.status);
        const subtotalSatang = Number(r.subtotalSatang);
        const discountSatang = Number(r.discountSatang);
        const taxSatang = Number(r.taxSatang);
        const totalSatang = Number(r.totalSatang);
        const deliveryFeeSatang = Number(r.deliveryFeeSatang ?? 0);
        const deliveryFeeTaxable = Number(r.deliveryFeeTaxable ?? 0) === 1;
        const exemptDeliverySatang =
          deliveryFeeSatang > 0 && !deliveryFeeTaxable
            ? Math.min(deliveryFeeSatang, Math.max(0, totalSatang - taxSatang))
            : 0;
        const netBeforeTaxSatang = Math.max(0, totalSatang - taxSatang - exemptDeliverySatang);

        if (status === 'COMPLETED') {
          activeInvoiceCount++;
          totalNetBeforeTaxSatang += netBeforeTaxSatang;
          totalExemptDeliverySatang += exemptDeliverySatang;
          totalVatSatang += taxSatang;
          totalGrossAmountSatang += totalSatang;
        } else if (status === 'VOIDED') {
          voidedInvoiceCount++;
        }

        const docKind: 'ABB' | 'FULL_TAX_INVOICE' =
          String(r.documentType) === 'FULL_TAX_INVOICE' ? 'FULL_TAX_INVOICE' : 'ABB';
        return {
          salesOrderId: String(r.salesOrderId),
          abbTaxInvoiceNo: String(r.abbTaxInvoiceNo),
          receiptNumber: String(r.receiptNumber),
          orderType: String(r.orderType),
          taxMode: String(r.taxMode),
          status,
          subtotalSatang,
          discountSatang,
          netBeforeTaxSatang,
          ...(exemptDeliverySatang > 0 ? { exemptDeliverySatang } : {}),
          taxSatang,
          totalSatang,
          createdAt: String(r.createdAt),
          docKind,
          ...(r.customerName ? { customerName: String(r.customerName) } : {}),
          ...(r.customerTaxId ? { customerTaxId: String(r.customerTaxId) } : {}),
          ...(r.customerTaxId ? { customerBranchCode: String(r.customerBranchCode) } : {}),
        };
      });

      // Apply Credit Notes (`ORIGINAL` = negative) and Credit Note Reversals (`REVERSAL` = positive)
      // in their respective creation periods so closed monthly VAT periods remain immutable!
      const cnRows = db
        .prepare(
          `SELECT
             sr.id AS returnId,
             sr.credit_note_number AS creditNoteNumber,
             sr.entry_kind AS entryKind,
             sr.sales_order_id AS salesOrderId,
             so.receipt_number AS receiptNumber,
             so.order_type AS orderType,
             so.tax_mode AS taxMode,
             sr.subtotal_refund_satang AS subtotalRefundSatang,
             sr.prorated_bill_discount_satang AS proratedDiscountSatang,
             sr.tax_refund_satang AS taxRefundSatang,
             sr.total_refund_satang AS totalRefundSatang,
             sr.created_at AS createdAt,
             COALESCE(c.name, cm.customer_name_snapshot, '') AS customerName,
             COALESCE(c.tax_id, cm.customer_tax_id_snapshot, '') AS customerTaxId,
             COALESCE(c.branch_code, cm.customer_branch_code_snapshot, '00000') AS customerBranchCode
           FROM sales_returns sr
           JOIN sales_orders so ON so.id = sr.sales_order_id
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           LEFT JOIN customers c ON c.id = sr.customer_id
           WHERE sr.outlet_id = ?
             AND (? IS NULL OR sr.created_at >= ?)
             AND (? IS NULL OR sr.created_at <= ?)
           ORDER BY sr.created_at ASC, sr.id ASC`
        )
        .all(outletId, startUtcIso, startUtcIso, endUtcIso, endUtcIso) as Array<Record<string, unknown>>;

      for (const cn of cnRows) {
        const isReversal = String(cn.entryKind) === 'REVERSAL';
        const sign = isReversal ? 1 : -1;
        const netBefore = sign * Number(cn.subtotalRefundSatang ?? 0);
        const tax = sign * Number(cn.taxRefundSatang ?? 0);
        const total = sign * Number(cn.totalRefundSatang ?? 0);
        totalNetBeforeTaxSatang += netBefore;
        totalVatSatang += tax;
        totalGrossAmountSatang += total;

        invoices.push({
          salesOrderId: String(cn.salesOrderId),
          abbTaxInvoiceNo: String(cn.creditNoteNumber),
          receiptNumber: String(cn.receiptNumber),
          orderType: String(cn.orderType),
          taxMode: String(cn.taxMode),
          status: isReversal ? 'CREDIT_NOTE_REVERSAL' : 'CREDIT_NOTE',
          subtotalSatang: netBefore,
          discountSatang: Number(cn.proratedDiscountSatang ?? 0),
          netBeforeTaxSatang: netBefore,
          taxSatang: tax,
          totalSatang: total,
          createdAt: String(cn.createdAt),
          docKind: isReversal ? 'CREDIT_NOTE_REVERSAL' : 'CREDIT_NOTE',
          ...(cn.customerName ? { customerName: String(cn.customerName) } : {}),
          ...(cn.customerTaxId ? { customerTaxId: String(cn.customerTaxId) } : {}),
          ...(cn.customerTaxId ? { customerBranchCode: String(cn.customerBranchCode) } : {}),
        });
      }

      invoices.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

      return {
        outletId,
        activeInvoiceCount,
        voidedInvoiceCount,
        totalNetBeforeTaxSatang,
        totalExemptDeliverySatang,
        totalVatSatang,
        totalGrossAmountSatang,
        invoices,
      };
    });
  }

  public generateArAgingReport(
    outletId = 'OUTLET-HQ',
    asOfLocalDate?: string
  ): ArAgingReportDto {
    return this.host.executeRead((db) => {
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const asOfYmd =
        this.normalizeDateBound(asOfLocalDate) ??
        formatDateInTimeZoneYyyyMmDd(new Date(), getStoreTimeZone(fiscal.countryCode));
      const asOfMs = Date.parse(`${asOfYmd}T00:00:00Z`);

      const openRows = db
        .prepare(
          `SELECT
             ai.customer_id AS customerId,
             c.customer_code AS customerCode,
             c.name AS customerName,
             c.phone,
             c.credit_limit_satang AS creditLimitSatang,
             ai.balance_satang AS balanceSatang,
             ai.due_date_iso AS dueDateIso
           FROM ar_invoices ai
           JOIN customers c ON c.id = ai.customer_id
           WHERE ai.outlet_id = ?
             AND ai.status IN ('OPEN', 'PARTIAL')
             AND ai.balance_satang > 0
           ORDER BY c.name ASC, ai.due_date_iso ASC`
        )
        .all(outletId) as Array<Record<string, unknown>>;

      const map = new Map<string, ArAgingCustomerRowDto>();
      let totalCurrentNotDueSatang = 0;
      let totalDays1To30Satang = 0;
      let totalDays31To60Satang = 0;
      let totalDays61To90Satang = 0;
      let totalOver90DaysSatang = 0;

      for (const r of openRows) {
        const custId = String(r.customerId);
        const bal = Number(r.balanceSatang ?? 0);
        const dueYmd = String(r.dueDateIso ?? '').slice(0, 10);
        const dueMs = Date.parse(`${dueYmd}T00:00:00Z`);
        const daysOverdue =
          Number.isFinite(dueMs) && Number.isFinite(asOfMs) && asOfMs > dueMs
            ? Math.floor((asOfMs - dueMs) / 86_400_000)
            : 0;

        let entry = map.get(custId);
        if (!entry) {
          entry = {
            customerId: custId,
            customerCode: String(r.customerCode ?? ''),
            customerName: String(r.customerName ?? ''),
            phone: String(r.phone ?? ''),
            creditLimitSatang: Number(r.creditLimitSatang ?? 0),
            currentNotDueSatang: 0,
            days1To30Satang: 0,
            days31To60Satang: 0,
            days61To90Satang: 0,
            over90DaysSatang: 0,
            totalBalanceSatang: 0,
            openInvoicesCount: 0,
          };
          map.set(custId, entry);
        }
        entry.openInvoicesCount += 1;
        entry.totalBalanceSatang += bal;

        if (daysOverdue <= 0) {
          entry.currentNotDueSatang += bal;
          totalCurrentNotDueSatang += bal;
        } else if (daysOverdue <= 30) {
          entry.days1To30Satang += bal;
          totalDays1To30Satang += bal;
        } else if (daysOverdue <= 60) {
          entry.days31To60Satang += bal;
          totalDays31To60Satang += bal;
        } else if (daysOverdue <= 90) {
          entry.days61To90Satang += bal;
          totalDays61To90Satang += bal;
        } else {
          entry.over90DaysSatang += bal;
          totalOver90DaysSatang += bal;
        }
      }

      const rows = Array.from(map.values()).sort(
        (a, b) => b.totalBalanceSatang - a.totalBalanceSatang
      );
      const grandTotalBalanceSatang =
        totalCurrentNotDueSatang +
        totalDays1To30Satang +
        totalDays31To60Satang +
        totalDays61To90Satang +
        totalOver90DaysSatang;

      return {
        outletId,
        asOfLocalDate: asOfYmd,
        totalCurrentNotDueSatang,
        totalDays1To30Satang,
        totalDays31To60Satang,
        totalDays61To90Satang,
        totalOver90DaysSatang,
        grandTotalBalanceSatang,
        rows,
      };
    });
  }

  public generateInventoryValuationReport(outletId = 'OUTLET-HQ'): InventoryValuationReportDto {
    const catalog = this.host.listInventoryCatalog(outletId);
    let totalWarehouseValuationSatang = 0;

    const lines = catalog.map((v) => {
      const valuationSatang = Number(
        roundDivBigInt(BigInt(v.inStockMilli) * BigInt(v.averageCostMicroBaht), 10_000_000n)
      );
      totalWarehouseValuationSatang += valuationSatang;

      return {
        variantId: v.id,
        sku: v.sku,
        itemName: v.itemName,
        variantName: v.variantName,
        unitName: v.unitName,
        inStockMilli: v.inStockMilli,
        averageCostMicroBaht: v.averageCostMicroBaht,
        totalValuationSatang: valuationSatang,
      };
    });

    return {
      outletId,
      totalWarehouseValuationSatang,
      lines,
    };
  }

  private prorateOrderDiscountSatang(
    orderDiscountSatang: number,
    lineTotalsSatang: readonly number[]
  ): number[] {
    if (orderDiscountSatang <= 0 || lineTotalsSatang.length === 0) {
      return lineTotalsSatang.map(() => 0);
    }
    const sumLines = lineTotalsSatang.reduce((acc, v) => acc + BigInt(Math.max(0, v)), 0n);
    if (sumLines <= 0n) {
      return lineTotalsSatang.map(() => 0);
    }
    const rawDiscount = BigInt(orderDiscountSatang);
    const effectiveDiscount = rawDiscount > sumLines ? sumLines : rawDiscount;

    const provisional = lineTotalsSatang.map((val, idx) => {
      const lineAmt = BigInt(Math.max(0, val));
      const prod = effectiveDiscount * lineAmt;
      return {
        idx,
        share: prod / sumLines,
        remainder: prod % sumLines,
      };
    });

    let remaining = effectiveDiscount - provisional.reduce((acc, p) => acc + p.share, 0n);
    if (remaining > 0n) {
      const byRem = [...provisional].sort((a, b) => {
        if (b.remainder !== a.remainder) {
          return b.remainder > a.remainder ? 1 : -1;
        }
        return a.idx - b.idx;
      });
      for (const entry of byRem) {
        if (remaining <= 0n) break;
        entry.share += 1n;
        remaining -= 1n;
      }
    }

    return provisional.map((p) => Number(p.share));
  }

  public generateMenuGrossMarginAndCogsReport(
    outletId = 'OUTLET-HQ',
    dateRange?: ReportDateRangeFilter
  ): MenuGrossMarginReportDto {
    const startBound = this.normalizeDateBound(dateRange?.startDate);
    const endBound = this.normalizeDateBound(dateRange?.endDate);
    return this.host.executeRead((db) => {
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const startUtcIso = startBound
        ? localDateBoundToUtcIso(startBound, 'START', fiscal.countryCode)
        : null;
      const endUtcIso = endBound
        ? localDateBoundToUtcIso(endBound, 'END', fiscal.countryCode)
        : null;
      const rawItems = db
        .prepare(
          `SELECT
             so.id AS salesOrderId,
             so.subtotal_satang AS orderSubtotalSatang,
             so.discount_satang AS orderDiscountSatang,
             COALESCE(cm.delivery_fee_satang, 0) AS deliveryFeeSatang,
             COALESCE(cm.delivery_fee_taxable, 0) AS deliveryFeeTaxable,
             v.id AS variantId,
             i.name AS itemName,
             v.variant_name AS variantName,
             soi.quantity_milli AS quantityMilli,
             soi.line_total_satang AS lineTotalSatang,
             soi.line_cogs_micro_baht AS lineCogsMicroBaht
           FROM sales_order_items soi
           JOIN sales_orders so ON so.id = soi.sales_order_id
           LEFT JOIN sales_order_construction_meta cm ON cm.sales_order_id = so.id
           JOIN item_variants v ON v.id = soi.variant_id
           JOIN items i ON i.id = v.item_id
           WHERE so.outlet_id = ? AND so.status = 'COMPLETED'
             AND (? IS NULL OR so.created_at >= ?)
             AND (? IS NULL OR so.created_at <= ?)
           ORDER BY so.id ASC, soi.rowid ASC`
        )
        .all(outletId, startUtcIso, startUtcIso, endUtcIso, endUtcIso) as Array<
          Record<string, unknown>
        >;

      // Group line items per sales order so order-level discount_satang is prorated with BigInt Largest Remainder
      const itemsByOrder = new Map<
        string,
        {
          orderSubtotalSatang: number;
          orderDiscountSatang: number;
          taxableDeliveryFeeSatang: number;
          items: Array<{
            variantId: string;
            itemName: string;
            variantName: string;
            quantityMilli: number;
            lineTotalSatang: number;
            lineCogsMicroBaht: number;
          }>;
        }
      >();

      for (const r of rawItems) {
        const orderId = String(r.salesOrderId);
        let group = itemsByOrder.get(orderId);
        if (!group) {
          const deliveryFeeSatang = Number(r.deliveryFeeSatang ?? 0);
          const deliveryFeeTaxable = Number(r.deliveryFeeTaxable ?? 0) === 1;
          group = {
            orderSubtotalSatang: Number(r.orderSubtotalSatang),
            orderDiscountSatang: Number(r.orderDiscountSatang),
            taxableDeliveryFeeSatang: deliveryFeeTaxable && deliveryFeeSatang > 0 ? deliveryFeeSatang : 0,
            items: [],
          };
          itemsByOrder.set(orderId, group);
        }
        group.items.push({
          variantId: String(r.variantId),
          itemName: String(r.itemName),
          variantName: String(r.variantName),
          quantityMilli: Number(r.quantityMilli),
          lineTotalSatang: Number(r.lineTotalSatang),
          lineCogsMicroBaht: Number(r.lineCogsMicroBaht),
        });
      }

      const aggByVariant = new Map<
        string,
        {
          variantId: string;
          itemName: string;
          variantName: string;
          soldQtyMilli: number;
          grossRevenueSatang: number;
          totalCogsMicroBaht: number;
        }
      >();

      for (const orderGroup of itemsByOrder.values()) {
        const baseTotals = orderGroup.items.map((it) => it.lineTotalSatang);
        const prorateInput =
          orderGroup.taxableDeliveryFeeSatang > 0
            ? [...baseTotals, orderGroup.taxableDeliveryFeeSatang]
            : baseTotals;
        const discounts =
          orderGroup.orderDiscountSatang > 0 && orderGroup.orderSubtotalSatang > 0
            ? this.prorateOrderDiscountSatang(orderGroup.orderDiscountSatang, prorateInput)
            : orderGroup.items.map(() => 0);

        for (let i = 0; i < orderGroup.items.length; i++) {
          const it = orderGroup.items[i]!;
          const netLineSatang = Math.max(0, it.lineTotalSatang - (discounts[i] ?? 0));
          const existing = aggByVariant.get(it.variantId);
          if (existing) {
            existing.soldQtyMilli += it.quantityMilli;
            existing.grossRevenueSatang += netLineSatang;
            existing.totalCogsMicroBaht += it.lineCogsMicroBaht;
          } else {
            aggByVariant.set(it.variantId, {
              variantId: it.variantId,
              itemName: it.itemName,
              variantName: it.variantName,
              soldQtyMilli: it.quantityMilli,
              grossRevenueSatang: netLineSatang,
              totalCogsMicroBaht: it.lineCogsMicroBaht,
            });
          }
        }
      }

      // Subtract Credit Notes (`ORIGINAL` = negative, `REVERSAL` = positive) in the reporting window.
      // Only `RESELLABLE` returns recover COGS; `DAMAGED` returns are scrapped so COGS remains expensed.
      const returnRows = db
        .prepare(
          `SELECT
             sr.entry_kind AS entryKind,
             sri.variant_id AS variantId,
             i.name AS itemName,
             v.variant_name AS variantName,
             sri.return_condition AS returnCondition,
             sri.returned_base_qty_milli AS returnedBaseQtyMilli,
             sri.net_refund_line_satang AS netRefundLineSatang,
             sri.restored_cogs_micro_baht AS restoredCogsMicroBaht
           FROM sales_return_items sri
           JOIN sales_returns sr ON sr.id = sri.sales_return_id
           JOIN item_variants v ON v.id = sri.variant_id
           JOIN items i ON i.id = v.item_id
           WHERE sr.outlet_id = ?
             AND (? IS NULL OR sr.created_at >= ?)
             AND (? IS NULL OR sr.created_at <= ?)
           ORDER BY sr.created_at ASC, sri.rowid ASC`
        )
        .all(outletId, startUtcIso, startUtcIso, endUtcIso, endUtcIso) as Array<
          Record<string, unknown>
        >;

      for (const rr of returnRows) {
        const sign = String(rr.entryKind) === 'REVERSAL' ? 1 : -1;
        const variantId = String(rr.variantId);
        const qtyDelta = sign * Number(rr.returnedBaseQtyMilli ?? 0);
        const revDelta = sign * Number(rr.netRefundLineSatang ?? 0);
        const cogsDelta =
          String(rr.returnCondition) === 'RESELLABLE'
            ? sign * Number(rr.restoredCogsMicroBaht ?? 0)
            : 0;
        const existing = aggByVariant.get(variantId);
        if (existing) {
          existing.soldQtyMilli += qtyDelta;
          existing.grossRevenueSatang += revDelta;
          existing.totalCogsMicroBaht += cogsDelta;
        } else {
          aggByVariant.set(variantId, {
            variantId,
            itemName: String(rr.itemName),
            variantName: String(rr.variantName),
            soldQtyMilli: qtyDelta,
            grossRevenueSatang: revDelta,
            totalCogsMicroBaht: cogsDelta,
          });
        }
      }

      const rows = Array.from(aggByVariant.values()).sort((a, b) => {
        if (b.grossRevenueSatang !== a.grossRevenueSatang) {
          return b.grossRevenueSatang - a.grossRevenueSatang;
        }
        return a.variantId < b.variantId ? -1 : a.variantId > b.variantId ? 1 : 0;
      });

      let totalRevenueSatang = 0;
      let totalCogsSatang = 0;
      let totalGrossProfitSatang = 0;

      const lines = rows.map((r) => {
        const soldQtyMilli = r.soldQtyMilli;
        const grossRevenueSatang = r.grossRevenueSatang;
        const totalCogsMicroBaht = r.totalCogsMicroBaht;
        const lineCogsSatang = Number(roundDivBigInt(BigInt(totalCogsMicroBaht), 10_000n));
        const grossProfitSatang = grossRevenueSatang - lineCogsSatang;
        const grossMarginBasisPoints =
          grossRevenueSatang > 0
            ? Number(
              roundDivBigInt(
                BigInt(grossProfitSatang) * SCALE_BASIS_POINTS,
                BigInt(grossRevenueSatang)
              )
            )
            : 0;

        totalRevenueSatang += grossRevenueSatang;
        totalCogsSatang += lineCogsSatang;
        totalGrossProfitSatang += grossProfitSatang;

        return {
          variantId: r.variantId,
          itemName: r.itemName,
          variantName: r.variantName,
          soldQtyMilli,
          grossRevenueSatang,
          totalCogsMicroBaht,
          totalCogsSatang: lineCogsSatang,
          grossProfitSatang,
          grossMarginBasisPoints,
        };
      });

      return {
        outletId,
        totalRevenueSatang,
        totalCogsSatang,
        totalGrossProfitSatang,
        lines,
      };
    });
  }
}
