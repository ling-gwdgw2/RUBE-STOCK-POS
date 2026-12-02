/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: InventoryPoTransferDomain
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

export class InventoryPoTransferDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public previewPurchaseOrderCosting(input: CreatePurchaseOrderInput): PoReceivePreviewLine[] {
    const catalogMap = new Map(
      this.host.listInventoryCatalog(input.outletId).map((item) => [item.id, item])
    );

    const totalLandedSatang = input.landedCosts.reduce((sum, lc) => sum + lc.amountSatang, 0);
    const allocated = allocateLandedCostExact(
      input.items.map((i) => ({
        id: i.variantId,
        receivedQtyMilli: i.receivedQtyMilli,
        baseUnitCostMicroBaht: i.baseUnitCostMicroBaht,
      })),
      totalLandedSatang
    );

    const rollingLevels = new Map<string, { stockMilli: number; macMicro: number }>();

    return input.items.map((line, idx) => {
      const alloc = allocated[idx]!;
      const existing = catalogMap.get(line.variantId);
      const current = rollingLevels.get(line.variantId) ?? {
        stockMilli: existing?.inStockMilli ?? 0,
        macMicro: existing?.averageCostMicroBaht ?? 0,
      };
      const stockBeforeMilli = current.stockMilli;
      const macBeforeMicroBaht = current.macMicro;
      const stockAfterMilli = stockBeforeMilli + line.receivedQtyMilli;
      const macAfterMicroBaht = computeNewMovingAverageCost(
        stockBeforeMilli,
        macBeforeMicroBaht,
        line.receivedQtyMilli,
        alloc.effectiveUnitCostMicroBaht
      );
      rollingLevels.set(line.variantId, {
        stockMilli: stockAfterMilli,
        macMicro: macAfterMicroBaht,
      });

      return {
        variantId: line.variantId,
        itemName: existing?.itemName ?? line.variantId,
        receivedQtyMilli: line.receivedQtyMilli,
        baseUnitCostMicroBaht: line.baseUnitCostMicroBaht,
        allocatedLandedCostMicroBaht: alloc.allocatedLandedCostMicroBaht,
        effectiveUnitCostMicroBaht: alloc.effectiveUnitCostMicroBaht,
        stockBeforeMilli,
        stockAfterMilli,
        macBeforeMicroBaht,
        macAfterMicroBaht,
        triggeredNegativeStockGuard: stockBeforeMilli <= 0,
      };
    });
  }

  public async receivePurchaseOrderWithLandedCosts(
    input: CreatePurchaseOrderInput
  ): Promise<PoReceiveResult> {
    return this.host.executeWriteImmediate((db) => {
      const poId = `PO-${randomUUID()}`;
      const totalLandedCostSatang = input.landedCosts.reduce((s, c) => s + c.amountSatang, 0);

      const allocated = allocateLandedCostExact(
        input.items.map((i) => ({
          id: i.variantId,
          receivedQtyMilli: i.receivedQtyMilli,
          baseUnitCostMicroBaht: i.baseUnitCostMicroBaht,
        })),
        totalLandedCostSatang
      );

      // Compute subtotal in satang from base Value micro-baht
      const sumBaseMicro = allocated.reduce((acc, a) => acc + a.baseValueMicroBaht, 0n);
      const subtotalSatang = Number(roundDivBigInt(sumBaseMicro, 10_000n));
      const grandTotalSatang = subtotalSatang + totalLandedCostSatang;

      db.prepare(
        `INSERT INTO purchase_orders (
           id, po_number, outlet_id, supplier_id, status,
           subtotal_satang, total_landed_cost_satang, grand_total_satang,
           received_at, created_by
         ) VALUES (?, ?, ?, ?, 'RECEIVED', ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), ?)`
      ).run(
        poId,
        input.poNumber,
        input.outletId,
        input.supplierId,
        subtotalSatang,
        totalLandedCostSatang,
        grandTotalSatang,
        input.createdByUserId
      );

      const insertLanded = db.prepare(
        `INSERT INTO purchase_order_landed_costs (id, purchase_order_id, cost_type, description, amount_satang)
         VALUES (?, ?, ?, ?, ?)`
      );
      for (const lc of input.landedCosts) {
        insertLanded.run(`LC-${randomUUID()}`, poId, lc.costType, lc.description, lc.amountSatang);
      }

      const insertPoItem = db.prepare(
        `INSERT INTO purchase_order_items (
           id, purchase_order_id, variant_id, ordered_qty_milli, received_qty_milli,
           base_unit_cost_micro_baht, allocated_landed_cost_micro_baht, effective_unit_cost_micro_baht
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      const getInvLevel = db.prepare(
        `SELECT in_stock_milli, average_cost_micro_baht, i.name AS item_name
         FROM item_variants v
         JOIN items i ON i.id = v.item_id
         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
         WHERE v.id = ?`
      );

      const upsertInvLevel = db.prepare(
        `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
           in_stock_milli = excluded.in_stock_milli,
           average_cost_micro_baht = excluded.average_cost_micro_baht,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      );

      const insertTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'PO_RECEIVE', ?, ?, ?, ?, 'PURCHASE_ORDER', ?, ?)`
      );

      const resultLines: PoReceivePreviewLine[] = [];
      let totalAllocatedLandedMicroBaht = 0n;

      for (let idx = 0; idx < input.items.length; idx++) {
        const line = input.items[idx]!;
        const alloc = allocated[idx]!;
        totalAllocatedLandedMicroBaht += alloc.allocatedLandedCostMicroBaht;

        insertPoItem.run(
          `POI-${randomUUID()}`,
          poId,
          line.variantId,
          line.orderedQtyMilli,
          line.receivedQtyMilli,
          line.baseUnitCostMicroBaht,
          Number(alloc.allocatedLandedCostMicroBaht),
          alloc.effectiveUnitCostMicroBaht
        );

        const row = getInvLevel.get(input.outletId, line.variantId) as
          | { in_stock_milli: number | null; average_cost_micro_baht: number | null; item_name: string }
          | undefined;

        const stockBefore = Number(row?.in_stock_milli ?? 0);
        const macBefore = Number(row?.average_cost_micro_baht ?? 0);
        const stockAfter = stockBefore + line.receivedQtyMilli;
        const macAfter = computeNewMovingAverageCost(
          stockBefore,
          macBefore,
          line.receivedQtyMilli,
          alloc.effectiveUnitCostMicroBaht
        );

        upsertInvLevel.run(
          `INV-${input.outletId}-${line.variantId}`,
          input.outletId,
          line.variantId,
          stockAfter,
          macAfter
        );

        insertTx.run(
          `TX-${randomUUID()}`,
          input.outletId,
          line.variantId,
          line.receivedQtyMilli,
          stockBefore,
          stockAfter,
          alloc.effectiveUnitCostMicroBaht,
          poId,
          input.createdByUserId
        );

        resultLines.push({
          variantId: line.variantId,
          itemName: row?.item_name ?? line.variantId,
          receivedQtyMilli: line.receivedQtyMilli,
          baseUnitCostMicroBaht: line.baseUnitCostMicroBaht,
          allocatedLandedCostMicroBaht: alloc.allocatedLandedCostMicroBaht,
          effectiveUnitCostMicroBaht: alloc.effectiveUnitCostMicroBaht,
          stockBeforeMilli: stockBefore,
          stockAfterMilli: stockAfter,
          macBeforeMicroBaht: macBefore,
          macAfterMicroBaht: macAfter,
          triggeredNegativeStockGuard: stockBefore <= 0,
        });
      }

      return {
        purchaseOrderId: poId,
        poNumber: input.poNumber,
        totalLandedCostSatang,
        totalAllocatedLandedMicroBaht,
        lines: resultLines,
      };
    });
  }

  public async recordStockDelta(params: {
    outletId: string;
    variantId: string;
    transactionType: 'SALE_DIRECT' | 'SALE_BOM' | 'SALE_MODIFIER' | 'ADJUSTMENT';
    quantityDeltaMilli: MilliUnit;
    referenceType: string;
    referenceId: string;
    performedByUserId: string;
  }): Promise<{ stockBeforeMilli: MilliUnit; stockAfterMilli: MilliUnit; unitCostMicroBaht: MicroBaht }> {
    return this.host.executeWriteImmediate((db) => {
      const lvl = db
        .prepare(
          `SELECT
             il.in_stock_milli,
             COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0) AS average_cost_micro_baht
           FROM item_variants v
           LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
           WHERE v.id = ?`
        )
        .get(params.outletId, params.variantId) as
        | { in_stock_milli: number | null; average_cost_micro_baht: number }
        | undefined;

      if (!lvl) {
        throw new Error(`Variant not found: ${params.variantId}`);
      }

      const stockBeforeMilli = Number(lvl.in_stock_milli ?? 0);
      const unitCostMicroBaht = Number(lvl.average_cost_micro_baht ?? 0);
      const stockAfterMilli = stockBeforeMilli + params.quantityDeltaMilli;

      db.prepare(
        `INSERT INTO inventory_levels (id, outlet_id, variant_id, in_stock_milli, average_cost_micro_baht)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(outlet_id, variant_id) DO UPDATE SET
           in_stock_milli = excluded.in_stock_milli,
           updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ).run(
        `INV-${params.outletId}-${params.variantId}`,
        params.outletId,
        params.variantId,
        stockAfterMilli,
        unitCostMicroBaht
      );

      db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        `TX-${randomUUID()}`,
        params.outletId,
        params.variantId,
        params.transactionType,
        params.quantityDeltaMilli,
        stockBeforeMilli,
        stockAfterMilli,
        unitCostMicroBaht,
        params.referenceType,
        params.referenceId,
        params.performedByUserId
      );

      return { stockBeforeMilli, stockAfterMilli, unitCostMicroBaht };
    });
  }

  public verifyLedgerConservationInvariant(outletId: string = 'OUTLET-HQ'): {
    valid: boolean;
    checkedVariantsCount: number;
    mismatches: Array<{ variantId: string; ledgerSumMilli: number; levelStockMilli: number }>;
  } {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             il.variant_id AS variantId,
             il.in_stock_milli AS levelStockMilli,
             COALESCE(SUM(tx.quantity_change_milli), 0) AS ledgerSumMilli
           FROM inventory_levels il
           LEFT JOIN inventory_transactions tx
             ON tx.outlet_id = il.outlet_id AND tx.variant_id = il.variant_id
           WHERE il.outlet_id = ?
           GROUP BY il.variant_id, il.in_stock_milli`
        )
        .all(outletId) as Array<{
          variantId: string;
          levelStockMilli: number;
          ledgerSumMilli: number;
        }>;

      const mismatches = rows.filter(
        (r) => Number(r.levelStockMilli) !== Number(r.ledgerSumMilli)
      );

      return {
        valid: mismatches.length === 0,
        checkedVariantsCount: rows.length,
        mismatches,
      };
    });
  }

  public async registerOutlet(input: {
    id: string;
    code: string;
    name: string;
    isWarehouse?: boolean;
  }): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT OR IGNORE INTO outlets (id, code, name, is_warehouse)
         VALUES (?, ?, ?, ?)`
      ).run(input.id, input.code, input.name, input.isWarehouse ? 1 : 0);
    });
  }

  public async dispatchTransferOrder(
    input: DispatchTransferOrderInput
  ): Promise<TransferOrderDispatchResult> {
    if (input.sourceOutletId === input.destinationOutletId) {
      throw new Error('sourceOutletId and destinationOutletId must be different');
    }
    if (input.items.length === 0) {
      throw new Error('dispatchTransferOrder requires at least 1 item');
    }

    return this.host.executeWriteImmediate((db) => {
      const transferOrderId = `TO-${randomUUID()}`;
      db.prepare(
        `INSERT INTO transfer_orders (
           id, transfer_number, source_outlet_id, destination_outlet_id, status, dispatched_at
         ) VALUES (?, ?, ?, ?, 'IN_TRANSIT', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`
      ).run(
        transferOrderId,
        input.transferNumber,
        input.sourceOutletId,
        input.destinationOutletId
      );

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
      const insertTransferItem = db.prepare(
        `INSERT INTO transfer_order_items (
           id, transfer_order_id, variant_id, quantity_milli, transfer_unit_cost_micro_baht
         ) VALUES (?, ?, ?, ?, ?)`
      );
      const insertTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'TRANSFER_OUT', ?, ?, ?, ?, 'TRANSFER_ORDER', ?, ?)`
      );

      const dispatchedItems: Array<{
        variantId: string;
        quantityMilli: MilliUnit;
        transferUnitCostMicroBaht: MicroBaht;
        sourceStockAfterMilli: MilliUnit;
      }> = [];

      for (const item of input.items) {
        if (item.quantityMilli <= 0) {
          throw new RangeError(`Transfer quantityMilli must be > 0 for ${item.variantId}`);
        }
        const lvl = getLevel.get(input.sourceOutletId, item.variantId) as
          | { in_stock_milli: number; average_cost_micro_baht: number }
          | undefined;
        const stockBefore = Number(lvl?.in_stock_milli ?? 0);
        const unitCostMicro = Number(lvl?.average_cost_micro_baht ?? 0);
        const stockAfter = stockBefore - item.quantityMilli;

        insertTransferItem.run(
          `TOI-${randomUUID()}`,
          transferOrderId,
          item.variantId,
          item.quantityMilli,
          unitCostMicro
        );

        upsertLevel.run(
          `INV-${input.sourceOutletId}-${item.variantId}`,
          input.sourceOutletId,
          item.variantId,
          stockAfter,
          unitCostMicro
        );

        insertTx.run(
          `TX-${randomUUID()}`,
          input.sourceOutletId,
          item.variantId,
          -item.quantityMilli,
          stockBefore,
          stockAfter,
          unitCostMicro,
          transferOrderId,
          input.performedByUserId
        );

        dispatchedItems.push({
          variantId: item.variantId,
          quantityMilli: item.quantityMilli,
          transferUnitCostMicroBaht: unitCostMicro,
          sourceStockAfterMilli: stockAfter,
        });
      }

      return {
        transferOrderId,
        transferNumber: input.transferNumber,
        sourceOutletId: input.sourceOutletId,
        destinationOutletId: input.destinationOutletId,
        status: 'IN_TRANSIT',
        dispatchedItems,
      };
    });
  }

  public async receiveTransferOrder(
    input: ReceiveTransferOrderInput
  ): Promise<TransferOrderReceiveResult> {
    return this.host.executeWriteImmediate((db) => {
      const toRow = db
        .prepare(
          `SELECT id, transfer_number, destination_outlet_id, status
           FROM transfer_orders WHERE id = ?`
        )
        .get(input.transferOrderId) as
        | { id: string; transfer_number: string; destination_outlet_id: string; status: string }
        | undefined;

      if (!toRow) {
        throw new Error(`Transfer order not found: ${input.transferOrderId}`);
      }
      if (toRow.status !== 'IN_TRANSIT') {
        throw new Error(
          `Transfer order ${input.transferOrderId} must be IN_TRANSIT (got ${toRow.status})`
        );
      }

      const items = db
        .prepare(
          `SELECT variant_id, quantity_milli, transfer_unit_cost_micro_baht
           FROM transfer_order_items WHERE transfer_order_id = ?`
        )
        .all(input.transferOrderId) as Array<{
          variant_id: string;
          quantity_milli: number;
          transfer_unit_cost_micro_baht: number;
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
      const insertTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'TRANSFER_IN', ?, ?, ?, ?, 'TRANSFER_ORDER', ?, ?)`
      );

      const receivedItems: Array<{
        variantId: string;
        quantityMilli: MilliUnit;
        transferUnitCostMicroBaht: MicroBaht;
        destinationStockAfterMilli: MilliUnit;
        destinationMacAfterMicroBaht: MicroBaht;
      }> = [];

      for (const item of items) {
        const lvl = getLevel.get(toRow.destination_outlet_id, item.variant_id) as
          | { in_stock_milli: number; average_cost_micro_baht: number }
          | undefined;
        const stockBefore = Number(lvl?.in_stock_milli ?? 0);
        const macBefore = Number(lvl?.average_cost_micro_baht ?? 0);
        const stockAfter = stockBefore + Number(item.quantity_milli);
        const macAfter = computeNewMovingAverageCost(
          stockBefore,
          macBefore,
          Number(item.quantity_milli),
          Number(item.transfer_unit_cost_micro_baht)
        );

        upsertLevel.run(
          `INV-${toRow.destination_outlet_id}-${item.variant_id}`,
          toRow.destination_outlet_id,
          item.variant_id,
          stockAfter,
          macAfter
        );

        insertTx.run(
          `TX-${randomUUID()}`,
          toRow.destination_outlet_id,
          item.variant_id,
          Number(item.quantity_milli),
          stockBefore,
          stockAfter,
          Number(item.transfer_unit_cost_micro_baht),
          input.transferOrderId,
          input.receivedByUserId
        );

        receivedItems.push({
          variantId: item.variant_id,
          quantityMilli: Number(item.quantity_milli),
          transferUnitCostMicroBaht: Number(item.transfer_unit_cost_micro_baht),
          destinationStockAfterMilli: stockAfter,
          destinationMacAfterMicroBaht: macAfter,
        });
      }

      db.prepare(
        `UPDATE transfer_orders
         SET status = 'COMPLETED', received_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(input.transferOrderId);

      return {
        transferOrderId: input.transferOrderId,
        transferNumber: toRow.transfer_number,
        destinationOutletId: toRow.destination_outlet_id,
        status: 'COMPLETED',
        receivedItems,
      };
    });
  }

  public async executePhysicalInventoryCount(
    input: ExecuteInventoryCountInput
  ): Promise<InventoryCountResult> {
    if (input.items.length === 0) {
      throw new Error('executePhysicalInventoryCount requires at least 1 item');
    }

    return this.host.executeWriteImmediate((db) => {
      const inventoryCountId = `CNT-${randomUUID()}`;
      db.prepare(
        `INSERT INTO inventory_counts (
           id, count_number, outlet_id, status, total_variance_satang, created_by
         ) VALUES (?, ?, ?, 'IN_PROGRESS', 0, ?)`
      ).run(inventoryCountId, input.countNumber, input.outletId, input.createdByUserId);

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
      const insertCountItem = db.prepare(
        `INSERT INTO inventory_count_items (
           id, inventory_count_id, variant_id, expected_stock_milli,
           counted_stock_milli, variance_milli, snapshot_unit_cost_micro_baht, variance_cost_satang
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );
      const insertTx = db.prepare(
        `INSERT INTO inventory_transactions (
           id, outlet_id, variant_id, transaction_type, quantity_change_milli,
           stock_before_milli, stock_after_milli, unit_cost_micro_baht,
           reference_type, reference_id, performed_by
         ) VALUES (?, ?, ?, 'RE_COUNT', ?, ?, ?, ?, 'INVENTORY_COUNT', ?, ?)`
      );

      let totalVarianceSatang = 0;
      const lines: Array<{
        variantId: string;
        expectedStockMilli: MilliUnit;
        countedStockMilli: MilliUnit;
        varianceMilli: MilliUnit;
        snapshotUnitCostMicroBaht: MicroBaht;
        varianceCostSatang: Satang;
      }> = [];

      for (const item of input.items) {
        const lvl = getLevel.get(input.outletId, item.variantId) as
          | { in_stock_milli: number; average_cost_micro_baht: number }
          | undefined;
        const expectedStockMilli = Number(lvl?.in_stock_milli ?? 0);
        const snapshotUnitCostMicroBaht = Number(lvl?.average_cost_micro_baht ?? 0);
        const varianceMilli = item.countedStockMilli - expectedStockMilli;

        // varianceCostSatang = round(varianceMilli * snapshotUnitCostMicroBaht / 10,000,000)
        const varianceCostSatang = Number(
          roundDivBigInt(
            BigInt(varianceMilli) * BigInt(snapshotUnitCostMicroBaht),
            10_000_000n
          )
        );
        totalVarianceSatang += varianceCostSatang;

        insertCountItem.run(
          `CNTI-${randomUUID()}`,
          inventoryCountId,
          item.variantId,
          expectedStockMilli,
          item.countedStockMilli,
          varianceMilli,
          snapshotUnitCostMicroBaht,
          varianceCostSatang
        );

        if (varianceMilli !== 0) {
          upsertLevel.run(
            `INV-${input.outletId}-${item.variantId}`,
            input.outletId,
            item.variantId,
            item.countedStockMilli,
            snapshotUnitCostMicroBaht
          );

          insertTx.run(
            `TX-${randomUUID()}`,
            input.outletId,
            item.variantId,
            varianceMilli,
            expectedStockMilli,
            item.countedStockMilli,
            snapshotUnitCostMicroBaht,
            inventoryCountId,
            input.createdByUserId
          );
        }

        lines.push({
          variantId: item.variantId,
          expectedStockMilli,
          countedStockMilli: item.countedStockMilli,
          varianceMilli,
          snapshotUnitCostMicroBaht,
          varianceCostSatang,
        });
      }

      db.prepare(
        `UPDATE inventory_counts
         SET status = 'COMPLETED',
             total_variance_satang = ?,
             completed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(totalVarianceSatang, inventoryCountId);

      return {
        inventoryCountId,
        countNumber: input.countNumber,
        outletId: input.outletId,
        totalVarianceSatang,
        lines,
      };
    });
  }

  public listInventoryTransactions(
    outletId = 'OUTLET-HQ',
    limit = 80,
    variantId?: string | undefined
  ): InventoryLedgerEntryDto[] {
    return this.host.executeRead((db) => {
      const sql = variantId
        ? `SELECT t.id, t.outlet_id AS outletId, t.variant_id AS variantId,
                  i.name AS itemName, v.sku, i.unit_name AS unitName,
                  t.transaction_type AS transactionType, t.quantity_change_milli AS quantityChangeMilli,
                  t.stock_before_milli AS stockBeforeMilli, t.stock_after_milli AS stockAfterMilli,
                  t.unit_cost_micro_baht AS unitCostMicroBaht, t.reference_type AS referenceType,
                  t.reference_id AS referenceId, COALESCE(u.display_name, t.performed_by, 'System') AS performedByName,
                  t.created_at AS createdAt
           FROM inventory_transactions t
           JOIN item_variants v ON v.id = t.variant_id
           JOIN items i ON i.id = v.item_id
           LEFT JOIN users u ON u.id = t.performed_by
           WHERE t.outlet_id = ? AND t.variant_id = ?
           ORDER BY t.rowid DESC LIMIT ?`
        : `SELECT t.id, t.outlet_id AS outletId, t.variant_id AS variantId,
                  i.name AS itemName, v.sku, i.unit_name AS unitName,
                  t.transaction_type AS transactionType, t.quantity_change_milli AS quantityChangeMilli,
                  t.stock_before_milli AS stockBeforeMilli, t.stock_after_milli AS stockAfterMilli,
                  t.unit_cost_micro_baht AS unitCostMicroBaht, t.reference_type AS referenceType,
                  t.reference_id AS referenceId, COALESCE(u.display_name, t.performed_by, 'System') AS performedByName,
                  t.created_at AS createdAt
           FROM inventory_transactions t
           JOIN item_variants v ON v.id = t.variant_id
           JOIN items i ON i.id = v.item_id
           LEFT JOIN users u ON u.id = t.performed_by
           WHERE t.outlet_id = ?
           ORDER BY t.rowid DESC LIMIT ?`;

      const rows = (
        variantId ? db.prepare(sql).all(outletId, variantId, limit) : db.prepare(sql).all(outletId, limit)
      ) as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        outletId: String(r.outletId),
        variantId: String(r.variantId),
        itemName: String(r.itemName),
        sku: String(r.sku),
        unitName: String(r.unitName),
        transactionType: String(r.transactionType),
        quantityChangeMilli: Number(r.quantityChangeMilli),
        stockBeforeMilli: Number(r.stockBeforeMilli),
        stockAfterMilli: Number(r.stockAfterMilli),
        unitCostMicroBaht: Number(r.unitCostMicroBaht),
        referenceType: String(r.referenceType),
        referenceId: String(r.referenceId),
        performedByName: String(r.performedByName),
        createdAt: String(r.createdAt),
      }));
    });
  }

  public listPurchaseOrdersHistory(outletId = 'OUTLET-HQ', limit = 30): PurchaseOrderHistoryDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT po.id, po.po_number AS poNumber, po.outlet_id AS outletId,
                  po.supplier_id AS supplierId, COALESCE(s.name, po.supplier_id) AS supplierName,
                  po.status, po.subtotal_satang AS subtotalSatang,
                  po.total_landed_cost_satang AS totalLandedCostSatang,
                  po.grand_total_satang AS grandTotalSatang,
                  po.received_at AS receivedAt, po.created_at AS createdAt,
                  (SELECT COUNT(*) FROM purchase_order_items poi WHERE poi.purchase_order_id = po.id) AS lineCount
           FROM purchase_orders po
           LEFT JOIN suppliers s ON s.id = po.supplier_id
           WHERE po.outlet_id = ?
           ORDER BY po.created_at DESC, po.rowid DESC
           LIMIT ?`
        )
        .all(outletId, limit) as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        id: String(r.id),
        poNumber: String(r.poNumber),
        outletId: String(r.outletId),
        supplierId: String(r.supplierId),
        supplierName: String(r.supplierName),
        status: String(r.status),
        subtotalSatang: Number(r.subtotalSatang),
        totalLandedCostSatang: Number(r.totalLandedCostSatang),
        grandTotalSatang: Number(r.grandTotalSatang),
        lineCount: Number(r.lineCount),
        receivedAt: r.receivedAt === null ? null : String(r.receivedAt),
        createdAt: String(r.createdAt),
      }));
    });
  }

  public listTransferOrdersHistory(limit = 30): TransferOrderHistoryDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT tr.id, tr.transfer_number AS transferNumber,
                  tr.source_outlet_id AS sourceOutletId, COALESCE(os.name, tr.source_outlet_id) AS sourceOutletName,
                  tr.destination_outlet_id AS destinationOutletId, COALESCE(od.name, tr.destination_outlet_id) AS destinationOutletName,
                  tr.status, tr.dispatched_at AS dispatchedAt, tr.received_at AS receivedAt, tr.created_at AS createdAt
           FROM transfer_orders tr
           LEFT JOIN outlets os ON os.id = tr.source_outlet_id
           LEFT JOIN outlets od ON od.id = tr.destination_outlet_id
           ORDER BY tr.created_at DESC, tr.rowid DESC
           LIMIT ?`
        )
        .all(limit) as Array<Record<string, unknown>>;

      const itemsStmt = db.prepare(
        `SELECT toi.variant_id AS variantId, i.name AS itemName, i.unit_name AS unitName,
                toi.quantity_milli AS quantityMilli, toi.transfer_unit_cost_micro_baht AS transferUnitCostMicroBaht
         FROM transfer_order_items toi
         JOIN item_variants v ON v.id = toi.variant_id
         JOIN items i ON i.id = v.item_id
         WHERE toi.transfer_order_id = ?`
      );

      return rows.map((r) => {
        const id = String(r.id);
        const items = (itemsStmt.all(id) as Array<Record<string, unknown>>).map((it) => ({
          variantId: String(it.variantId),
          itemName: String(it.itemName),
          unitName: String(it.unitName),
          quantityMilli: Number(it.quantityMilli),
          transferUnitCostMicroBaht: Number(it.transferUnitCostMicroBaht),
        }));
        return {
          id,
          transferNumber: String(r.transferNumber),
          sourceOutletId: String(r.sourceOutletId),
          sourceOutletName: String(r.sourceOutletName),
          destinationOutletId: String(r.destinationOutletId),
          destinationOutletName: String(r.destinationOutletName),
          status: String(r.status) as 'PENDING' | 'IN_TRANSIT' | 'COMPLETED' | 'CANCELLED',
          dispatchedAt: r.dispatchedAt === null ? null : String(r.dispatchedAt),
          receivedAt: r.receivedAt === null ? null : String(r.receivedAt),
          createdAt: String(r.createdAt),
          items,
        };
      });
    });
  }
}
