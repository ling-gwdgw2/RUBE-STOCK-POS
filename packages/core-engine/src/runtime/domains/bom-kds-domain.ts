/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: BomKdsDomain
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

export class BomKdsDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  public async upsertBomComponentEdge(edge: BomEdgeDto): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      const existingRows = db
        .prepare(
          `SELECT
             composite_variant_id AS compositeVariantId,
             component_variant_id AS componentVariantId,
             component_role AS componentRole,
             quantity_milli AS quantityMilli,
             wastage_basis_points AS wastageBasisPoints
           FROM item_components`
        )
        .all() as unknown as BomEdgeDto[];

      const filtered = existingRows.filter(
        (e) =>
          !(
            e.compositeVariantId === edge.compositeVariantId &&
            e.componentVariantId === edge.componentVariantId
          )
      );
      filtered.push(edge);

      const dagCheck = validateBomDagAcyclic(filtered);
      if (!dagCheck.valid) {
        throw new Error(
          `HTTP 422 Circular BOM Dependency detected: ${dagCheck.cyclePath?.join(' -> ')}`
        );
      }

      db.prepare(
        `INSERT INTO item_components (
           id, composite_variant_id, component_variant_id, component_role, quantity_milli, wastage_basis_points
         ) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(composite_variant_id, component_variant_id) DO UPDATE SET
           component_role = excluded.component_role,
           quantity_milli = excluded.quantity_milli,
           wastage_basis_points = excluded.wastage_basis_points`
      ).run(
        `BOM-${edge.compositeVariantId}-${edge.componentVariantId}`,
        edge.compositeVariantId,
        edge.componentVariantId,
        edge.componentRole,
        edge.quantityMilli,
        edge.wastageBasisPoints
      );
    });
  }

  public async deleteBomComponentEdge(
    compositeVariantId: string,
    componentVariantId: string
  ): Promise<void> {
    await this.host.executeWriteImmediate((db) => {
      db.prepare(
        `DELETE FROM item_components WHERE composite_variant_id = ? AND component_variant_id = ?`
      ).run(compositeVariantId, componentVariantId);
    });
  }

  public async executeProductionBuildBatch(params: {
    outletId: string;
    compositeVariantId: string;
    buildQtyMilli: MilliUnit;
    performedByUserId: string;
  }): Promise<ProductionBuildResult> {
    if (params.buildQtyMilli <= 0) {
      throw new RangeError(
        `buildQtyMilli must be > 0 for PRODUCTION_BUILD, got ${params.buildQtyMilli}`
      );
    }

    return this.host.executeWriteImmediate((db) => {
      const targetMeta = db
        .prepare(
          `SELECT i.is_composite AS isComposite, i.use_production AS useProduction
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           WHERE v.id = ?`
        )
        .get(params.compositeVariantId) as
        | { isComposite: number; useProduction: number }
        | undefined;

      if (!targetMeta) {
        throw new Error(`Composite variant not found: ${params.compositeVariantId}`);
      }
      if (Number(targetMeta.isComposite) !== 1 || Number(targetMeta.useProduction) !== 1) {
        throw new Error(
          `Variant ${params.compositeVariantId} is not configured as a pre-built production item (is_composite=1, use_production=1)`
        );
      }

      const queryEdges = db.prepare(
        `SELECT
           ic.component_variant_id,
           ic.quantity_milli,
           ic.wastage_basis_points,
           i.is_composite AS child_is_composite,
           i.use_production AS child_use_production
         FROM item_components ic
         JOIN item_variants v ON v.id = ic.component_variant_id
         JOIN items i ON i.id = v.item_id
         WHERE ic.composite_variant_id = ?`
      );

      const leafConsumptions = new Map<string, bigint>();
      const collectComponents = (parentVariantId: string, parentQtyMilli: bigint): void => {
        const edges = queryEdges.all(parentVariantId) as Array<{
          component_variant_id: string;
          quantity_milli: number;
          wastage_basis_points: number;
          child_is_composite: number;
          child_use_production: number;
        }>;

        if (edges.length === 0 && parentVariantId === params.compositeVariantId) {
          throw new Error(`No BOM components defined for ${params.compositeVariantId}`);
        }

        for (const edge of edges) {
          const requiredMilli = roundDivBigInt(
            parentQtyMilli *
            BigInt(edge.quantity_milli) *
            (SCALE_BASIS_POINTS + BigInt(edge.wastage_basis_points)),
            SCALE_MILLI * SCALE_BASIS_POINTS
          );
          if (Number(edge.child_is_composite) === 1 && Number(edge.child_use_production) === 0) {
            collectComponents(edge.component_variant_id, requiredMilli);
          } else if (requiredMilli > 0n) {
            const prev = leafConsumptions.get(edge.component_variant_id) ?? 0n;
            leafConsumptions.set(edge.component_variant_id, prev + requiredMilli);
          }
        }
      };

      const qBuild = BigInt(params.buildQtyMilli);
      collectComponents(params.compositeVariantId, qBuild);

      const getLevel = db.prepare(
        `SELECT
           il.in_stock_milli,
           COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht, 0) AS average_cost_micro_baht
         FROM item_variants v
         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
         WHERE v.id = ?`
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
         ) VALUES (?, ?, ?, 'PRODUCTION_BUILD', ?, ?, ?, ?, 'PRODUCTION_BATCH', ?, ?)`
      );

      const batchId = `PROD-${randomUUID()}`;
      let totalBatchCostMicro = 0n;
      const consumedComponents: Array<{
        componentVariantId: string;
        consumedQtyMilli: MilliUnit;
        componentCostMicroBaht: MicroBaht;
      }> = [];

      for (const [componentVariantId, consumedMilliBig] of leafConsumptions.entries()) {
        const consumedMilli = Number(consumedMilliBig);

        const lvl = getLevel.get(params.outletId, componentVariantId) as
          | { in_stock_milli: number | null; average_cost_micro_baht: number }
          | undefined;
        const stockBefore = Number(lvl?.in_stock_milli ?? 0);
        const unitCostMicro = Number(lvl?.average_cost_micro_baht ?? 0);
        const stockAfter = stockBefore - consumedMilli;

        upsertLevel.run(
          `INV-${params.outletId}-${componentVariantId}`,
          params.outletId,
          componentVariantId,
          stockAfter,
          unitCostMicro
        );
        insertTx.run(
          `TX-${randomUUID()}`,
          params.outletId,
          componentVariantId,
          -consumedMilli,
          stockBefore,
          stockAfter,
          unitCostMicro,
          batchId,
          params.performedByUserId
        );

        const compTotalCostMicro = roundDivBigInt(
          consumedMilliBig * BigInt(unitCostMicro),
          SCALE_MILLI
        );
        totalBatchCostMicro += compTotalCostMicro;
        consumedComponents.push({
          componentVariantId,
          consumedQtyMilli: consumedMilli,
          componentCostMicroBaht: Number(compTotalCostMicro),
        });
      }

      // Compute unit cost per 1,000 milli of the newly built composite batch
      const batchUnitCostMicroBaht = Number(
        roundDivBigInt(totalBatchCostMicro * SCALE_MILLI, qBuild)
      );

      const parentLvl = getLevel.get(params.outletId, params.compositeVariantId) as
        | { in_stock_milli: number | null; average_cost_micro_baht: number }
        | undefined;
      const parentStockBefore = Number(parentLvl?.in_stock_milli ?? 0);
      const parentMacBefore = Number(parentLvl?.average_cost_micro_baht ?? 0);
      const parentStockAfter = parentStockBefore + params.buildQtyMilli;
      const parentMacAfter = computeNewMovingAverageCost(
        parentStockBefore,
        parentMacBefore,
        params.buildQtyMilli,
        batchUnitCostMicroBaht
      );

      upsertLevel.run(
        `INV-${params.outletId}-${params.compositeVariantId}`,
        params.outletId,
        params.compositeVariantId,
        parentStockAfter,
        parentMacAfter
      );
      insertTx.run(
        `TX-${randomUUID()}`,
        params.outletId,
        params.compositeVariantId,
        params.buildQtyMilli,
        parentStockBefore,
        parentStockAfter,
        batchUnitCostMicroBaht,
        batchId,
        params.performedByUserId
      );

      return {
        compositeVariantId: params.compositeVariantId,
        builtQtyMilli: params.buildQtyMilli,
        batchUnitCostMicroBaht,
        newCompositeStockMilli: parentStockAfter,
        newCompositeMacMicroBaht: parentMacAfter,
        consumedComponents,
      };
    });
  }

  public listBomEdges(): BomEdgeDto[] {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT
             composite_variant_id AS compositeVariantId,
             component_variant_id AS componentVariantId,
             component_role AS componentRole,
             quantity_milli AS quantityMilli,
             wastage_basis_points AS wastageBasisPoints
           FROM item_components
           ORDER BY composite_variant_id, component_variant_id`
        )
        .all() as Array<Record<string, unknown>>;

      return rows.map((r) => ({
        compositeVariantId: String(r.compositeVariantId),
        componentVariantId: String(r.componentVariantId),
        componentRole: String(r.componentRole) as ComponentRole,
        quantityMilli: Number(r.quantityMilli),
        wastageBasisPoints: Number(r.wastageBasisPoints) as BasisPoints,
      }));
    });
  }

  public computeLiveRecipePreview(
    outletId: string,
    compositeVariantId: string,
    qtyMilli: MilliUnit = 1_000,
    selectedModifierIds: readonly string[] = []
  ) {
    const catalog = new Map(this.host.listInventoryCatalog(outletId).map((v) => [v.id, v]));
    const rootVariant = catalog.get(compositeVariantId);
    if (!rootVariant) {
      throw new Error(`Variant not found: ${compositeVariantId}`);
    }
    const edges = this.listBomEdges();
    const persistedModifiers = this.host.listModifiers();
    const modifierSource = persistedModifiers.length > 0 ? persistedModifiers : SEED_MODIFIERS;
    const mods = modifierSource.filter((m) => selectedModifierIds.includes(m.id));
    const deductions = calculateOrderLineDeductions(rootVariant, qtyMilli, mods, catalog, edges);
    const totalCogsMicroBaht = deductions.reduce((sum, d) => sum + d.lineCogsMicroBaht, 0);

    return {
      compositeVariantId,
      itemName: rootVariant.itemName,
      priceSatang: rootVariant.priceSatang,
      totalCogsMicroBaht,
      grossMarginSatang:
        rootVariant.priceSatang - Number(roundDivBigInt(BigInt(totalCogsMicroBaht), 10_000n)),
      deductions,
    };
  }

  public getMissedKitchenOrders(
    outletId = 'OUTLET-HQ',
    station = 'BAR',
    lastAckedKdsSeq = 0
  ): KitchenOrderTicketDto[] {
    return this.host.executeRead((db) => {
      const orders = db
        .prepare(
          `SELECT
             sequence_id AS sequenceId, id AS kitchenOrderId, sales_order_id AS salesOrderId,
             outlet_id AS outletId, station, queue_number AS queueNumber,
             status, created_at AS createdAt
           FROM kitchen_orders
           WHERE outlet_id = ? AND station = ? AND sequence_id > ? AND status != 'CANCELLED'
           ORDER BY sequence_id ASC`
        )
        .all(outletId, station, lastAckedKdsSeq) as Array<Record<string, unknown>>;

      const getItems = db.prepare(
        `SELECT
           id, item_summary_text AS itemSummaryText,
           modifiers_summary_text AS modifiersSummaryText,
           quantity_milli AS quantityMilli, status
         FROM kitchen_order_items
         WHERE kitchen_order_id = ?
         ORDER BY id ASC`
      );

      return orders.map((o) => {
        const items = (getItems.all(String(o.kitchenOrderId)) as Array<Record<string, unknown>>).map(
          (it) => ({
            id: String(it.id),
            itemSummaryText: String(it.itemSummaryText),
            modifiersSummaryText:
              it.modifiersSummaryText === null ? null : String(it.modifiersSummaryText),
            quantityMilli: Number(it.quantityMilli),
            status: String(it.status) as 'PENDING' | 'DONE',
          })
        );

        return {
          sequenceId: Number(o.sequenceId),
          kitchenOrderId: String(o.kitchenOrderId),
          salesOrderId: String(o.salesOrderId),
          outletId: String(o.outletId),
          station: String(o.station),
          queueNumber: String(o.queueNumber),
          status: String(o.status) as KitchenOrderTicketDto['status'],
          createdAt: String(o.createdAt),
          items,
        };
      });
    });
  }

  public async acknowledgeAndAdvanceKdsOrder(input: {
    terminalId: string;
    kitchenOrderId: string;
    newStatus: 'PREPARING' | 'READY' | 'SERVED';
    ackedSequenceId: number;
  }): Promise<{ kitchenOrderId: string; newStatus: string; lastAckedKdsSeq: number }> {
    return this.host.executeWriteImmediate((db) => {
      const existing = db
        .prepare(`SELECT status FROM kitchen_orders WHERE id = ?`)
        .get(input.kitchenOrderId) as { status?: string } | undefined;

      if (!existing) {
        throw new Error('HTTP 404 Kitchen order not found');
      }

      const curStatus = String(existing.status);
      if (curStatus === 'CANCELLED') {
        throw new Error('HTTP 409 ออเดอร์ครัวนี้ถูกยกเลิกบิลแล้ว');
      }

      const statusRank: Record<string, number> = {
        QUEUED: 0,
        PREPARING: 1,
        READY: 2,
        SERVED: 3,
      };
      const curRank = statusRank[curStatus] ?? -1;
      const nextRank = statusRank[input.newStatus] ?? -1;

      if (nextRank > curRank) {
        db.prepare(
          `UPDATE kitchen_orders
           SET status = ?,
               updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
               completed_at = CASE WHEN ? = 'SERVED' THEN strftime('%Y-%m-%dT%H:%M:%fZ', 'now') ELSE completed_at END
           WHERE id = ?`
        ).run(input.newStatus, input.newStatus, input.kitchenOrderId);

        if (input.newStatus === 'READY' || input.newStatus === 'SERVED') {
          db.prepare(
            `UPDATE kitchen_order_items SET status = 'DONE' WHERE kitchen_order_id = ?`
          ).run(input.kitchenOrderId);
        }
      }

      db.prepare(
        `UPDATE pos_terminals
         SET last_acked_kds_seq = MAX(last_acked_kds_seq, ?),
             last_heartbeat_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
         WHERE id = ?`
      ).run(input.ackedSequenceId, input.terminalId);

      const termRow = db
        .prepare(`SELECT last_acked_kds_seq FROM pos_terminals WHERE id = ?`)
        .get(input.terminalId) as { last_acked_kds_seq?: number } | undefined;

      return {
        kitchenOrderId: input.kitchenOrderId,
        newStatus: nextRank > curRank ? input.newStatus : curStatus,
        lastAckedKdsSeq: Number(termRow?.last_acked_kds_seq ?? input.ackedSequenceId),
      };
    });
  }

  public listKitchenOrdersAllStations(
    outletId = 'OUTLET-HQ',
    includeServed = false
  ): KitchenOrderTicketDto[] {
    return this.host.executeRead((db) => {
      const sql = includeServed
        ? `SELECT sequence_id AS sequenceId, id AS kitchenOrderId, sales_order_id AS salesOrderId,
                  outlet_id AS outletId, station, queue_number AS queueNumber, status, created_at AS createdAt
           FROM kitchen_orders
           WHERE outlet_id = ? AND status != 'CANCELLED'
           ORDER BY sequence_id DESC LIMIT 60`
        : `SELECT sequence_id AS sequenceId, id AS kitchenOrderId, sales_order_id AS salesOrderId,
                  outlet_id AS outletId, station, queue_number AS queueNumber, status, created_at AS createdAt
           FROM kitchen_orders
           WHERE outlet_id = ? AND status NOT IN ('SERVED', 'CANCELLED')
           ORDER BY sequence_id ASC`;

      const orders = db.prepare(sql).all(outletId) as Array<Record<string, unknown>>;
      const getItems = db.prepare(
        `SELECT id, item_summary_text AS itemSummaryText, modifiers_summary_text AS modifiersSummaryText,
                quantity_milli AS quantityMilli, status
         FROM kitchen_order_items WHERE kitchen_order_id = ? ORDER BY id ASC`
      );

      return orders.map((o) => ({
        sequenceId: Number(o.sequenceId),
        kitchenOrderId: String(o.kitchenOrderId),
        salesOrderId: String(o.salesOrderId),
        outletId: String(o.outletId),
        station: String(o.station),
        queueNumber: String(o.queueNumber),
        status: String(o.status) as KitchenOrderTicketDto['status'],
        createdAt: String(o.createdAt),
        items: (getItems.all(String(o.kitchenOrderId)) as Array<Record<string, unknown>>).map(
          (it) => ({
            id: String(it.id),
            itemSummaryText: String(it.itemSummaryText),
            modifiersSummaryText:
              it.modifiersSummaryText === null ? null : String(it.modifiersSummaryText),
            quantityMilli: Number(it.quantityMilli),
            status: String(it.status) as 'PENDING' | 'DONE',
          })
        ),
      }));
    });
  }
}
