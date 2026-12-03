/**
 * RUBE-STOCK-POS v3.1 Non-Blocking Cloud Companion Event Hooks (`cloud-event-hooks.ts`)
 *
 * Isolates POS domain event aggregation (checkout summary, low-stock threshold scan, void bill,
 * shift close Z-report, UPS power loss) from `pos-desktop-server.ts` so:
 * 1. When `cloudSync.enabled === false` (Air-Gapped default), hooks exit immediately with 0 DB writes
 *    and 0 network activity.
 * 2. When `cloudSync.enabled === true`, events are enqueued transactionally into `cloud_sync_outbox`
 *    with deterministic `idempotencyKey`s and never transmit sensitive secrets (PINs, Wi-Fi passwords,
 *    recovery keys, or raw database rows).
 * 3. Failures in hooks are caught cleanly and NEVER block or fail a POS sale, void, or shift closure.
 */

import { randomUUID } from 'node:crypto';
import type { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import type { CloudOutboxStore } from '../../../core-engine/src/runtime/cloud-outbox-store.ts';
import type {
  ShiftZReportDto,
  SqliteReadWritePoolEngine,
} from '../../../core-engine/src/runtime/sqlite-engine.ts';
import type { UpsProtectionState } from '../../../hal-drivers/src/ups/mod.ts';
import type {
  CloudDailySummarySnapshotPayloadDto,
  CloudLowStockItemDto,
  CloudLowStockPayloadDto,
  CloudPaymentBreakdownEntryDto,
  CloudShiftClosedPayloadDto,
  CloudTestAlertPayloadDto,
  CloudUpsPowerAlertPayloadDto,
  CloudVoidOrderPayloadDto,
} from '../../../shared-contracts/src/cloud-companion.ts';
import type { UpsPowerStateEvent } from '../../../shared-contracts/src/hal-events.ts';
import type { CloudSyncWorker, FlushOutboxResultDto } from './cloud-sync-worker.ts';

export interface CloudEventHookPublisherOptions {
  engine: SqliteReadWritePoolEngine;
  ipc: LocalIpcBridge;
  store: CloudOutboxStore;
  worker: CloudSyncWorker;
  getTerminalId?: (() => string) | undefined;
  nowProvider?: (() => number) | undefined;
  dailySummaryThrottleMs?: number | undefined;
  lowStockThrottleMs?: number | undefined;
}

export class CloudEventHookPublisher {
  private readonly engine: SqliteReadWritePoolEngine;
  private readonly ipc: LocalIpcBridge;
  private readonly store: CloudOutboxStore;
  private readonly worker: CloudSyncWorker;
  private readonly getTerminalId: () => string;
  private readonly nowProvider: () => number;
  private readonly dailySummaryThrottleMs: number;
  private readonly lowStockThrottleMs: number;

  private lastDailySummaryAtMs = 0;
  private readonly lastLowStockAlertByVariant = new Map<string, number>();

  constructor(options: CloudEventHookPublisherOptions) {
    this.engine = options.engine;
    this.ipc = options.ipc;
    this.store = options.store;
    this.worker = options.worker;
    this.getTerminalId = options.getTerminalId ?? (() => 'POS-TERM-01');
    this.nowProvider = options.nowProvider ?? (() => Date.now());
    this.dailySummaryThrottleMs = Math.max(0, options.dailySummaryThrottleMs ?? 5 * 60 * 1000);
    this.lowStockThrottleMs = Math.max(0, options.lowStockThrottleMs ?? 6 * 60 * 60 * 1000);
  }

  public async onOrderCompleted(outletId = 'OUTLET-HQ'): Promise<void> {
    const cfg = this.store.getConfig();
    if (!cfg.enabled) return;

    const nowMs = this.nowProvider();
    let enqueuedAny = false;

    // 1. Throttled daily sales summary snapshot (at most every 5 min, always on first checkout)
    if (
      this.lastDailySummaryAtMs === 0 ||
      nowMs - this.lastDailySummaryAtMs >= this.dailySummaryThrottleMs
    ) {
      await this.enqueueDailySummarySnapshot(outletId, nowMs, false);
      this.lastDailySummaryAtMs = nowMs;
      enqueuedAny = true;
    }

    // 2. Low-stock threshold scan (non-composite active variants only, per-variant cooldown)
    if (cfg.alertToggles.lowStock) {
      const lowItems = this.findNewlyTriggeredLowStockItems(outletId, nowMs);
      if (lowItems.length > 0) {
        const settings = this.ipc.getStoreIdentitySettings(outletId);
        const nowIso = new Date(nowMs).toISOString();
        const dateBucket = nowIso.slice(0, 10);
        const variantKeyPart = lowItems
          .map((i) => i.variantId)
          .sort()
          .join(',')
          .slice(0, 80);
        const payload: CloudLowStockPayloadDto = {
          outletId,
          storeName: settings.storeName || outletId,
          items: lowItems,
          checkedAtIso: nowIso,
        };
        await this.store.enqueueEvent({
          idempotencyKey: `low_stock:${outletId}:${dateBucket}:${Math.floor(nowMs / 60_000)}:${variantKeyPart}`,
          eventType: 'LOW_STOCK',
          outletId,
          payload,
          nowIso,
        });
        for (const item of lowItems) {
          this.lastLowStockAlertByVariant.set(item.variantId, nowMs);
        }
        enqueuedAny = true;
      }
    }

    if (enqueuedAny) {
      this.triggerBackgroundFlush();
    }
  }

  public async onOrderVoided(params: {
    outletId?: string;
    salesOrderId: string;
    receiptNumber: string;
    totalSatang: number;
    voidReason: string;
    voidedByName: string;
  }): Promise<void> {
    const cfg = this.store.getConfig();
    if (!cfg.enabled) return;

    const outletId = params.outletId ?? 'OUTLET-HQ';
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const settings = this.ipc.getStoreIdentitySettings(outletId);
    const fiscal = this.ipc.getFiscalConfig();

    if (cfg.alertToggles.voidOrder) {
      const payload: CloudVoidOrderPayloadDto = {
        outletId,
        storeName: settings.storeName || outletId,
        salesOrderId: params.salesOrderId,
        receiptNumber: params.receiptNumber,
        totalSatang: params.totalSatang,
        currencyCode: fiscal.currencyCode,
        voidReason: params.voidReason.slice(0, 200),
        voidedByName: params.voidedByName.slice(0, 100),
        voidedAtIso: nowIso,
      };
      await this.store.enqueueEvent({
        idempotencyKey: `void:${params.salesOrderId}`,
        eventType: 'VOID_ORDER',
        outletId,
        payload,
        nowIso,
      });
    }

    // Immediately refresh daily summary so Owner PWA reflects the void right away
    await this.enqueueDailySummarySnapshot(outletId, nowMs, true);
    this.lastDailySummaryAtMs = nowMs;
    this.triggerBackgroundFlush();
  }

  public async onShiftClosed(params: {
    outletId?: string;
    zReport: ShiftZReportDto;
    closedByName: string;
  }): Promise<void> {
    const cfg = this.store.getConfig();
    if (!cfg.enabled) return;

    const outletId = params.outletId ?? params.zReport.outletId ?? 'OUTLET-HQ';
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const settings = this.ipc.getStoreIdentitySettings(outletId);
    const fiscal = this.ipc.getFiscalConfig();
    const z = params.zReport;

    if (cfg.alertToggles.shiftClosed) {
      const paymentBreakdown: CloudPaymentBreakdownEntryDto[] = [
        { method: 'CASH', amountSatang: z.cashSalesSatang },
        {
          method: fiscal.countryCode === 'LA' ? 'LAOQR' : 'PROMPTPAY_QR',
          amountSatang: z.promptPayQrSalesSatang,
        },
        { method: 'CARD', amountSatang: z.cardSalesSatang },
        { method: 'VOUCHER', amountSatang: z.voucherSalesSatang },
      ].filter((p) => p.amountSatang > 0);

      const payload: CloudShiftClosedPayloadDto = {
        outletId,
        storeName: settings.storeName || outletId,
        shiftId: z.shiftId,
        shiftNumber: z.shiftNumber,
        closedByName: params.closedByName.slice(0, 100),
        closedAtIso: z.closedAt ?? nowIso,
        currencyCode: fiscal.currencyCode,
        grossSalesSatang: z.grossSalesSatang,
        netSalesSatang: z.netSalesTotalSatang,
        totalVoidSatang: z.voidedTotalSatang,
        transactionCount: z.completedOrdersCount,
        voidCount: z.voidedOrdersCount,
        expectedCashSatang: z.expectedCashSatang,
        countedCashSatang: z.countedCashSatang ?? z.expectedCashSatang,
        cashVarianceSatang: z.cashVarianceSatang ?? 0,
        paymentBreakdown,
      };
      await this.store.enqueueEvent({
        idempotencyKey: `shift_closed:${z.shiftId}`,
        eventType: 'SHIFT_CLOSED',
        outletId,
        payload,
        nowIso,
      });
    }

    await this.enqueueDailySummarySnapshot(outletId, nowMs, true);
    this.lastDailySummaryAtMs = nowMs;
    this.triggerBackgroundFlush();
  }

  public async onUpsStateChanged(params: {
    outletId?: string;
    protectionState: UpsProtectionState;
    event: UpsPowerStateEvent;
  }): Promise<void> {
    // Respect LOW_POWER_READ_ONLY_LOCK: never write to SQLite when battery is critically low
    if (
      params.protectionState === 'NORMAL_AC_ONLINE' ||
      params.protectionState === 'LOW_POWER_READ_ONLY_LOCK'
    ) {
      return;
    }
    const cfg = this.store.getConfig();
    if (!cfg.enabled || !cfg.alertToggles.upsPowerAlert) return;

    const outletId = params.outletId ?? 'OUTLET-HQ';
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const settings = this.ipc.getStoreIdentitySettings(outletId);
    const bucket5Min = Math.floor(nowMs / (5 * 60 * 1000));

    const payload: CloudUpsPowerAlertPayloadDto = {
      outletId,
      storeName: settings.storeName || outletId,
      protectionState: params.protectionState,
      acPresent: params.event.acPresent,
      batteryChargePercent: params.event.batteryChargePercent,
      estimatedRuntimeSeconds: params.event.estimatedRuntimeSeconds,
      walCheckpointFlushed: params.event.triggeredWalCheckpoint,
      occurredAtIso: nowIso,
    };

    await this.store.enqueueEvent({
      idempotencyKey: `ups:${outletId}:${params.protectionState}:${bucket5Min}`,
      eventType: 'UPS_POWER_ALERT',
      outletId,
      payload,
      nowIso,
    });
    this.triggerBackgroundFlush();
  }

  public async sendTestAlert(params: {
    outletId?: string;
    requestedByName: string;
  }): Promise<{ enqueued: boolean; flushResult: FlushOutboxResultDto }> {
    const outletId = params.outletId ?? 'OUTLET-HQ';
    const nowMs = this.nowProvider();
    const nowIso = new Date(nowMs).toISOString();
    const settings = this.ipc.getStoreIdentitySettings(outletId);
    const payload: CloudTestAlertPayloadDto = {
      outletId,
      storeName: settings.storeName || outletId,
      requestedByName: params.requestedByName.slice(0, 100),
      sentAtIso: nowIso,
    };
    const { enqueued } = await this.store.enqueueEvent({
      idempotencyKey: `test_alert:${randomUUID()}`,
      eventType: 'TEST_ALERT',
      outletId,
      payload,
      nowIso,
    });
    const flushResult = await this.worker.flushPendingOnce();
    return { enqueued, flushResult };
  }

  public buildDailySummaryPayload(
    outletId: string,
    nowMs = this.nowProvider()
  ): CloudDailySummarySnapshotPayloadDto {
    const nowIso = new Date(nowMs).toISOString();
    const businessDateYmd = nowIso.slice(0, 10);
    const settings = this.ipc.getStoreIdentitySettings(outletId);
    const fiscal = this.ipc.getFiscalConfig();
    const activeShift = this.ipc.getActiveShift(outletId, this.getTerminalId());
    const detailed = this.ipc.listCatalogVariantsDetailed(outletId);
    const lowStockCount = detailed.filter(
      (v) => v.active && !v.isComposite && v.inStockMilli <= v.lowStockThresholdMilli
    ).length;

    const { orderAgg, paymentBreakdown } = this.engine.executeRead((db) => {
      const ord = db
        .prepare(
          `SELECT
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN 1 ELSE 0 END), 0) AS completedOrderCount,
             COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN 1 ELSE 0 END), 0) AS voidOrderCount,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN subtotal_satang ELSE 0 END), 0) AS grossSalesSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN total_satang ELSE 0 END), 0) AS netSalesSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN tax_satang ELSE 0 END), 0) AS totalTaxSatang,
             COALESCE(SUM(CASE WHEN status = 'COMPLETED' THEN discount_satang ELSE 0 END), 0) AS totalDiscountSatang,
             COALESCE(SUM(CASE WHEN status = 'VOIDED' THEN total_satang ELSE 0 END), 0) AS totalVoidSatang
           FROM sales_orders
           WHERE outlet_id = ?
             AND substr(created_at, 1, 10) = ?
             AND id NOT LIKE 'SO-QRKDS-%'`
        )
        .get(outletId, businessDateYmd) as Record<string, unknown>;

      const payRows = db
        .prepare(
          `SELECT
             pt.payment_method AS method,
             COALESCE(SUM(pt.amount_satang), 0) AS amountSatang
           FROM payment_transactions pt
           JOIN sales_orders so ON so.id = pt.sales_order_id
           WHERE so.outlet_id = ?
             AND substr(so.created_at, 1, 10) = ?
             AND so.status = 'COMPLETED'
             AND so.id NOT LIKE 'SO-QRKDS-%'
           GROUP BY pt.payment_method`
        )
        .all(outletId, businessDateYmd) as Array<{ method?: string; amountSatang?: number }>;

      const mappedPayments: CloudPaymentBreakdownEntryDto[] = payRows
        .map((r) => ({
          method:
            String(r.method) === 'PROMPTPAY_QR' && fiscal.countryCode === 'LA'
              ? 'LAOQR'
              : String(r.method),
          amountSatang: Number(r.amountSatang ?? 0),
        }))
        .filter((p) => p.amountSatang > 0);

      return { orderAgg: ord, paymentBreakdown: mappedPayments };
    });

    return {
      outletId,
      storeName: settings.storeName || outletId,
      businessDateYmd,
      currencyCode: fiscal.currencyCode,
      countryCode: fiscal.countryCode,
      profile: settings.businessProfile,
      grossSalesSatang: Number(orderAgg.grossSalesSatang ?? 0),
      netSalesSatang: Number(orderAgg.netSalesSatang ?? 0),
      totalTaxSatang: Number(orderAgg.totalTaxSatang ?? 0),
      totalDiscountSatang: Number(orderAgg.totalDiscountSatang ?? 0),
      totalVoidSatang: Number(orderAgg.totalVoidSatang ?? 0),
      completedOrderCount: Number(orderAgg.completedOrderCount ?? 0),
      voidOrderCount: Number(orderAgg.voidOrderCount ?? 0),
      activeShiftNumber: activeShift?.shiftNumber ?? null,
      lowStockCount,
      paymentBreakdown,
      snapshotAtIso: nowIso,
    };
  }

  private async enqueueDailySummarySnapshot(
    outletId: string,
    nowMs: number,
    immediate: boolean
  ): Promise<void> {
    const payload = this.buildDailySummaryPayload(outletId, nowMs);
    const keySuffix = immediate
      ? `imm:${nowMs}:${randomUUID().slice(0, 8)}`
      : `bucket:${Math.floor(nowMs / Math.max(1000, this.dailySummaryThrottleMs || 60_000))}`;
    await this.store.enqueueEvent({
      idempotencyKey: `daily_summary:${outletId}:${payload.businessDateYmd}:${keySuffix}`,
      eventType: 'DAILY_SUMMARY_SNAPSHOT',
      outletId,
      payload,
      nowIso: payload.snapshotAtIso,
    });
  }

  private findNewlyTriggeredLowStockItems(
    outletId: string,
    nowMs: number
  ): CloudLowStockItemDto[] {
    const detailed = this.ipc.listCatalogVariantsDetailed(outletId);
    const triggered: CloudLowStockItemDto[] = [];
    for (const v of detailed) {
      if (!v.active || v.isComposite) continue;
      if (v.inStockMilli > v.lowStockThresholdMilli) {
        // Stock recovered above threshold: reset cooldown so next drop alerts promptly
        this.lastLowStockAlertByVariant.delete(v.id);
        continue;
      }
      const lastAlertedAt = this.lastLowStockAlertByVariant.get(v.id) ?? 0;
      if (lastAlertedAt > 0 && nowMs - lastAlertedAt < this.lowStockThrottleMs) {
        continue;
      }
      triggered.push({
        variantId: v.id,
        sku: v.sku,
        itemName: v.itemName,
        variantName: v.variantName,
        unitName: v.unitName,
        inStockMilli: v.inStockMilli,
        lowStockThresholdMilli: v.lowStockThresholdMilli,
      });
    }
    return triggered.slice(0, 25);
  }

  private triggerBackgroundFlush(): void {
    void this.worker.flushPendingOnce().catch(() => {
      // Errors are persisted into outbox backoff state by CloudSyncWorker
    });
  }
}
