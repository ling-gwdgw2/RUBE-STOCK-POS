/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: ReportsDomain
 * Extracted from sqlite-engine.ts (Stage R3).
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  scryptSync,
  timingSafeEqual,
} from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  allocateLandedCostExact,
  computeNewMovingAverageCost,
  type BasisPoints,
  type MicroBaht,
  type MilliUnit,
  type Satang,
  type TaxMode,
  parseDecimalStringToScaledInt,
  roundDivBigInt,
  SCALE_BASIS_POINTS,
  SCALE_MILLI,
} from '../../../../shared-contracts/src/fixed-point.ts';
import {
  type CashRoundingStepMajor,
  type CountryCode,
  type CurrencyCode,
  type FiscalConfigDto,
  type FxCashTenderDetailDto,
  type FxRatesConfigDto,
  type LaoQrVerificationPolicy,
  type LocaleCode,
  type ShiftFxCashSummaryDto,
  computeOrderFinancialTotals,
  foreignMinorToBaseLakMinor,
  getCurrencyDecimals,
  getCurrencySymbol,
  getDefaultFiscalConfigForCountry,
  getFxRateForCurrency,
  normalizeCashRoundingStepMajor,
  normalizeCountryCode,
  normalizeCurrencyCode,
  normalizeForeignTenderCurrency,
  normalizeFxRatesConfig,
  normalizeLaoQrVerificationPolicy,
  normalizeLocaleCode,
  normalizeScalePriceEmbeddedMultiplier,
  parseMoneyInputToMinor,
} from '../../../../shared-contracts/src/currency.ts';
import {
  type GuestEntryChannel,
  type GuestOrderLineInputDto,
  type GuestOrderLineSnapshotDto,
  type GuestOrderRecordDto,
  type GuestServiceCallDto,
  type GuestServiceCallType,
  type GuestTableBillLineDto,
  type GuestTableBillOrderDto,
  type GuestTableBillSummaryDto,
  type QrGuestOrderStatus,
  type QrOrderingConfigDto,
  type TableQrSessionDto,
  buildTableMenuUrl,
  buildTableNfcUrl,
  buildWifiQrPayload,
  computeGuestOrderLineSatang,
  normalizeGuestEntryChannel,
  normalizeGuestMenuBadges,
  normalizeQrOrderingConfig,
  sanitizeGuestText,
} from '../../../../shared-contracts/src/qr-ordering.ts';
import {
  calculateOrderLineDeductions,
  validateBomDagAcyclic,
  type BomEdgeDto,
  type BusinessProfile,
  type CheckoutOrderRequest,
  type ComponentRole,
  type GuestMenuBadgeId,
  type HeldBillCartLineDto,
  type HeldBillRecordDto,
  type ItemVariantDto,
  type ModifierDto,
  type PosShiftDto,
  type StockDeductionEntry,
  type UserRole,
} from '../../../../shared-contracts/src/ipc-commands.ts';
import {
  SEED_BOM_EDGES,
  SEED_MODIFIERS,
  SEED_VARIANTS,
} from '../../../../shared-contracts/src/mocks/mock-ipc-bridge.ts';
import { CloudOutboxStore } from '../cloud-outbox-store.ts';
import type { SqliteReadWritePoolEngine } from '../sqlite-engine.ts';
import {
  DEV_SQLCIPHER_RAW_HEX_KEY_64,
  type AbbSalesTaxReportDto,
  type CashDrawerMovementRecord,
  type CatalogVariantDetailDto,
  type CategoryDto,
  type CheckoutOrderLineSummary,
  type CheckoutOrderResult,
  type ClosePosShiftBlindDropInput,
  type CreatePurchaseOrderInput,
  type DispatchTransferOrderInput,
  type ExecuteInventoryCountInput,
  type FirstRunOnboardingInput,
  type InventoryCountResult,
  type InventoryLedgerEntryDto,
  type InventoryValuationReportDto,
  type KitchenOrderTicketDto,
  type MenuGrossMarginReportDto,
  type ModifierGroupWithItemsDto,
  type OpenPosShiftInput,
  type OutletDto,
  type PoReceivePreviewLine,
  type PoReceiveResult,
  type ProductionBuildResult,
  type PurchaseOrderHistoryDto,
  type ReceiveTransferOrderInput,
  type RecordCashDrawerMovementInput,
  type ReportDateRangeFilter,
  type SalesOrderHistoryDto,
  type SchemaUpgradeInput,
  type SchemaUpgradeResult,
  type SecurityAuditLogEntryDto,
  type ShiftZReportDto,
  type StaffUserDto,
  type StoreIdentitySettingsDto,
  type SupplierDto,
  type TransferOrderDispatchResult,
  type TransferOrderHistoryDto,
  type TransferOrderReceiveResult,
  type UpsertCatalogVariantInput,
  type VoidSalesOrderInput,
  type VoidSalesOrderResult,
} from './engine-types.ts';

export class ReportsDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public generateShiftZReport(shiftId: string): ShiftZReportDto {
    return this.host.executeRead((db) => {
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

      const orderSummary = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completedCount,
             COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN 1 ELSE 0 END), 0) AS voidedCount,
             COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN total_satang ELSE 0 END), 0) AS voidedTotalSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN subtotal_satang ELSE 0 END), 0) AS grossSalesSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN discount_satang ELSE 0 END), 0) AS discountTotalSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN tax_satang ELSE 0 END), 0) AS vatTotalSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN total_satang ELSE 0 END), 0) AS netSalesTotalSatang
           FROM sales_orders
           WHERE shift_id = ?
             AND id NOT LIKE 'SO-QRKDS-%'`
        )
        .get(shiftId) as Record<string, unknown>;

      const paymentSummary = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN pt.payment_method = 'CASH' AND so.status = 'COMPLETED' THEN pt.amount_satang ELSE 0 END), 0) AS cashSalesSatang,
             COALESCE(SUM(CASE WHEN pt.payment_method = 'PROMPTPAY_QR' AND so.status = 'COMPLETED' THEN pt.amount_satang ELSE 0 END), 0) AS promptPayQrSalesSatang,
             COALESCE(SUM(CASE WHEN pt.payment_method = 'CARD' AND so.status = 'COMPLETED' THEN pt.amount_satang ELSE 0 END), 0) AS cardSalesSatang,
             COALESCE(SUM(CASE WHEN pt.payment_method = 'VOUCHER' AND so.status = 'COMPLETED' THEN pt.amount_satang ELSE 0 END), 0) AS voucherSalesSatang
           FROM payment_transactions pt
           JOIN sales_orders so ON so.id = pt.sales_order_id
           WHERE so.shift_id = ?`
        )
        .get(shiftId) as Record<string, unknown>;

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

      const netSalesTotalSatang = Number(orderSummary.netSalesTotalSatang ?? 0);
      const vatTotalSatang = Number(orderSummary.vatTotalSatang ?? 0);
      const expectedCashSatang = Number(shiftRow.expected_cash_satang);

      // Phase 5: Multi-Currency FX Drawer Summary (joins sales_orders so VOIDED bills are excluded atomically)
      const fxRows = db
        .prepare(
          `SELECT sal.new_value_redacted AS fxJson
           FROM security_audit_logs sal
           JOIN sales_orders so ON so.id = sal.target_key
           WHERE sal.event_type = 'FX_CASH_TENDER'
             AND sal.old_value_redacted = ?
             AND so.status = 'COMPLETED'`
        )
        .all(shiftId) as Array<{ fxJson?: string }>;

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
        closedAt: shiftRow.closed_at === null ? null : String(shiftRow.closed_at),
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
        fxCashSummary,
      };
    });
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
      const rows = db
        .prepare(
          `SELECT
             id AS salesOrderId,
             COALESCE(abb_tax_invoice_no, receipt_number) AS abbTaxInvoiceNo,
             receipt_number AS receiptNumber,
             order_type AS orderType,
             tax_mode AS taxMode,
             status,
             subtotal_satang AS subtotalSatang,
             discount_satang AS discountSatang,
             tax_satang AS taxSatang,
             total_satang AS totalSatang,
             created_at AS createdAt
           FROM sales_orders
           WHERE outlet_id = ?
             AND status != 'OPEN'
             AND id NOT LIKE 'SO-QRKDS-%'
             AND (? IS NULL OR substr(created_at, 1, 10) >= ?)
             AND (? IS NULL OR substr(created_at, 1, 10) <= ?)
           ORDER BY created_at ASC, id ASC`
        )
        .all(outletId, startBound, startBound, endBound, endBound) as Array<Record<string, unknown>>;

      let activeInvoiceCount = 0;
      let voidedInvoiceCount = 0;
      let totalNetBeforeTaxSatang = 0;
      let totalVatSatang = 0;
      let totalGrossAmountSatang = 0;

      const invoices = rows.map((r) => {
        const status = String(r.status);
        const subtotalSatang = Number(r.subtotalSatang);
        const discountSatang = Number(r.discountSatang);
        const taxSatang = Number(r.taxSatang);
        const totalSatang = Number(r.totalSatang);
        const netBeforeTaxSatang = totalSatang - taxSatang;

        if (status === 'COMPLETED') {
          activeInvoiceCount++;
          totalNetBeforeTaxSatang += netBeforeTaxSatang;
          totalVatSatang += taxSatang;
          totalGrossAmountSatang += totalSatang;
        } else if (status === 'VOIDED') {
          voidedInvoiceCount++;
        }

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
          taxSatang,
          totalSatang,
          createdAt: String(r.createdAt),
        };
      });

      return {
        outletId,
        activeInvoiceCount,
        voidedInvoiceCount,
        totalNetBeforeTaxSatang,
        totalVatSatang,
        totalGrossAmountSatang,
        invoices,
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
      const rawItems = db
        .prepare(
          `SELECT
             so.id AS salesOrderId,
             so.subtotal_satang AS orderSubtotalSatang,
             so.discount_satang AS orderDiscountSatang,
             v.id AS variantId,
             i.name AS itemName,
             v.variant_name AS variantName,
             soi.quantity_milli AS quantityMilli,
             soi.line_total_satang AS lineTotalSatang,
             soi.line_cogs_micro_baht AS lineCogsMicroBaht
           FROM sales_order_items soi
           JOIN sales_orders so ON so.id = soi.sales_order_id
           JOIN item_variants v ON v.id = soi.variant_id
           JOIN items i ON i.id = v.item_id
           WHERE so.outlet_id = ? AND so.status = 'COMPLETED'
             AND (? IS NULL OR substr(so.created_at, 1, 10) >= ?)
             AND (? IS NULL OR substr(so.created_at, 1, 10) <= ?)
           ORDER BY so.id ASC, soi.rowid ASC`
        )
        .all(outletId, startBound, startBound, endBound, endBound) as Array<
          Record<string, unknown>
        >;

      // Group line items per sales order so order-level discount_satang is prorated with BigInt Largest Remainder
      const itemsByOrder = new Map<
        string,
        {
          orderSubtotalSatang: number;
          orderDiscountSatang: number;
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
          group = {
            orderSubtotalSatang: Number(r.orderSubtotalSatang),
            orderDiscountSatang: Number(r.orderDiscountSatang),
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
        const discounts =
          orderGroup.orderDiscountSatang > 0 && orderGroup.orderSubtotalSatang > 0
            ? this.prorateOrderDiscountSatang(
              orderGroup.orderDiscountSatang,
              orderGroup.items.map((it) => it.lineTotalSatang)
            )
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
