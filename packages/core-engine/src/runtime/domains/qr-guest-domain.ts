/**
 * RUBE-STOCK-POS v3.1 SQLite Domain Repository: QrGuestDomain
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

export class QrGuestDomain {
  private readonly host: SqliteReadWritePoolEngine;

  constructor(host: SqliteReadWritePoolEngine) {
    this.host = host;
  }

  private getQrOrderingConfigOnDb(db: DatabaseSync): QrOrderingConfigDto {
    const rawJson = this.host.readRawStoreConfigOnDb(db, 'qr_ordering_config');
    if (!rawJson) {
      return normalizeQrOrderingConfig(null);
    }
    try {
      const parsed = JSON.parse(rawJson) as Record<string, unknown>;
      return normalizeQrOrderingConfig(parsed);
    } catch {
      return normalizeQrOrderingConfig(null);
    }
  }

  public getQrOrderingConfig(): QrOrderingConfigDto {
    return this.host.executeRead((db) => this.getQrOrderingConfigOnDb(db));
  }

  public async updateQrOrderingConfig(
    input: Partial<QrOrderingConfigDto> & { updatedByUserId?: string | undefined }
  ): Promise<QrOrderingConfigDto> {
    const actor = input.updatedByUserId ?? 'USR-OWNER-01';
    const current = this.getQrOrderingConfig();
    const merged = normalizeQrOrderingConfig({
      ...current,
      ...input,
    });
    const serialized = JSON.stringify(merged);
    const hmacSignatureHex = this.host.computeProtectedConfigHmacHex('qr_ordering_config', serialized);

    await this.host.executeWriteImmediate((db) => {
      this.host.upsertProtectedStoreConfigOnDb(db, {
        key: 'qr_ordering_config',
        value: serialized,
        hmacSignatureHex,
        updatedByUserId: actor,
      });
      db.prepare(
        `INSERT INTO security_audit_logs (
           event_type, actor_user_id, terminal_id, target_key, old_value_redacted, new_value_redacted
         ) VALUES ('QR_ORDERING_CONFIG_UPDATED', ?, 'POS-TERM-01', 'qr_ordering_config', ?, ?)`
      ).run(
        actor,
        `enabled=${current.enabled}:port=${current.port}:mode=${current.approvalMode}:nfc=${Boolean(current.nfcEnabled)}`,
        `enabled=${merged.enabled}:port=${merged.port}:mode=${merged.approvalMode}:nfc=${Boolean(merged.nfcEnabled)}:ssid=${merged.wifiSsid || '-'}:tables=${merged.tableLabels.length}`
      );
    });

    return merged;
  }

  private computeTableQrToken(outletId: string, tableLabel: string, sessionNonce: string): string {
    const sig = createHmac('sha256', Buffer.from(this.host.rawHexKey64, 'utf8'))
      .update(
        `RUBE-QR-TABLE-V1:${outletId}:${tableLabel.trim().toUpperCase()}:${sessionNonce}`,
        'utf8'
      )
      .digest('hex')
      .slice(0, 24);
    return `${sessionNonce}.${sig}`;
  }

  private readTableSessionsMapOnDb(
    db: DatabaseSync,
    outletId: string
  ): Record<
    string,
    { tableLabel: string; sessionNonce: string; openedByName: string; openedAtIso: string }
  > {
    const key = `qr_table_sessions_${outletId}`;
    const row = db.prepare(`SELECT value FROM store_config WHERE key = ?`).get(key) as
      | { value?: string }
      | undefined;
    if (!row?.value) return {};
    try {
      const parsed = JSON.parse(row.value) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<
          string,
          { tableLabel: string; sessionNonce: string; openedByName: string; openedAtIso: string }
        >;
      }
    } catch {
      // ignore corrupted fallback
    }
    return {};
  }

  private writeTableSessionsMapOnDb(
    db: DatabaseSync,
    outletId: string,
    map: Record<
      string,
      { tableLabel: string; sessionNonce: string; openedByName: string; openedAtIso: string }
    >,
    actorUserId: string
  ): void {
    const key = `qr_table_sessions_${outletId}`;
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
       VALUES (?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(key, JSON.stringify(map), actorUserId);
  }

  public async openTableQrSession(input: {
    outletId?: string | undefined;
    tableLabel: string;
    openedByName?: string | undefined;
    baseUrl?: string | undefined;
    actorUserId?: string | undefined;
  }): Promise<TableQrSessionDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const cleanTable = sanitizeGuestText(input.tableLabel, 24);
    if (!cleanTable) {
      throw new Error('HTTP 400 กรุณาระบุหมายเลขโต๊ะสำหรับสร้าง QR Session');
    }
    const actor = input.actorUserId ?? 'USR-CASHIER-01';
    const openedByName = sanitizeGuestText(input.openedByName ?? 'Staff', 60) || 'Staff';
    const sessionNonce = randomBytes(8).toString('hex');
    const openedAtIso = new Date().toISOString();

    const cfg = await this.host.executeWriteImmediate((db) => {
      const qrCfg = this.getQrOrderingConfigOnDb(db);
      const map = this.readTableSessionsMapOnDb(db, outletId);
      const mapKey = cleanTable.toUpperCase();
      map[mapKey] = {
        tableLabel: cleanTable,
        sessionNonce,
        openedByName,
        openedAtIso,
      };
      this.writeTableSessionsMapOnDb(db, outletId, map, actor);
      return qrCfg;
    });

    const token = this.computeTableQrToken(outletId, cleanTable, sessionNonce);
    const effectiveBase = (input.baseUrl ?? `http://127.0.0.1:${cfg.port}`).replace(/\/+$/, '');
    return {
      outletId,
      tableLabel: cleanTable,
      sessionNonce,
      token,
      menuUrl: buildTableMenuUrl(effectiveBase, cleanTable, token, outletId),
      nfcMenuUrl: buildTableNfcUrl(effectiveBase, cleanTable, token, outletId),
      wifiQrPayload: buildWifiQrPayload(cfg.wifiSsid, cfg.wifiPassword, cfg.wifiSecurity),
      openedByName,
      openedAtIso,
    };
  }

  public listTableQrSessions(
    outletId = 'OUTLET-HQ',
    baseUrl?: string | undefined
  ): TableQrSessionDto[] {
    return this.host.executeRead((db) => {
      const cfg = this.getQrOrderingConfigOnDb(db);
      const map = this.readTableSessionsMapOnDb(db, outletId);
      const effectiveBase = (baseUrl ?? `http://127.0.0.1:${cfg.port}`).replace(/\/+$/, '');
      const wifiQrPayload = buildWifiQrPayload(cfg.wifiSsid, cfg.wifiPassword, cfg.wifiSecurity);
      return Object.values(map)
        .map((entry) => {
          const token = this.computeTableQrToken(outletId, entry.tableLabel, entry.sessionNonce);
          return {
            outletId,
            tableLabel: entry.tableLabel,
            sessionNonce: entry.sessionNonce,
            token,
            menuUrl: buildTableMenuUrl(effectiveBase, entry.tableLabel, token, outletId),
            nfcMenuUrl: buildTableNfcUrl(effectiveBase, entry.tableLabel, token, outletId),
            wifiQrPayload,
            openedByName: entry.openedByName,
            openedAtIso: entry.openedAtIso,
          } satisfies TableQrSessionDto;
        })
        .sort((a, b) => a.tableLabel.localeCompare(b.tableLabel));
    });
  }

  public async revokeTableQrSession(input: {
    outletId?: string | undefined;
    tableLabel: string;
    actorUserId?: string | undefined;
  }): Promise<{ revoked: boolean; tableLabel: string }> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const cleanTable = sanitizeGuestText(input.tableLabel, 24);
    if (!cleanTable) {
      return { revoked: false, tableLabel: '' };
    }
    const actor = input.actorUserId ?? 'USR-CASHIER-01';
    const revoked = await this.host.executeWriteImmediate((db) => {
      const map = this.readTableSessionsMapOnDb(db, outletId);
      const mapKey = cleanTable.toUpperCase();
      if (!(mapKey in map)) {
        return false;
      }
      delete map[mapKey];
      this.writeTableSessionsMapOnDb(db, outletId, map, actor);
      return true;
    });
    return { revoked, tableLabel: cleanTable };
  }

  private verifyTableQrTokenOnDb(
    db: DatabaseSync,
    outletId: string,
    tableLabel: string,
    rawToken: string
  ): { valid: boolean; expired: boolean; sessionNonce: string | null } {
    const cleanTable = sanitizeGuestText(tableLabel, 24);
    const cleanToken = rawToken.trim();
    if (!cleanTable || !cleanToken) {
      return { valid: false, expired: false, sessionNonce: null };
    }
    const parts = cleanToken.split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { valid: false, expired: true, sessionNonce: null };
    }
    const [nonce] = parts;
    const expectedToken = this.computeTableQrToken(outletId, cleanTable, nonce);
    const a = Buffer.from(cleanToken, 'utf8');
    const b = Buffer.from(expectedToken, 'utf8');
    if (a.length !== b.length || !timingSafeEqual(a, b)) {
      return { valid: false, expired: true, sessionNonce: null };
    }
    const map = this.readTableSessionsMapOnDb(db, outletId);
    const activeSession = map[cleanTable.toUpperCase()];
    if (!activeSession || activeSession.sessionNonce !== nonce) {
      return { valid: false, expired: true, sessionNonce: null };
    }
    return { valid: true, expired: false, sessionNonce: nonce };
  }

  public verifyTableQrToken(
    outletId: string,
    tableLabel: string,
    rawToken: string
  ): { valid: boolean; expired: boolean; sessionNonce: string | null } {
    return this.host.executeRead((db) =>
      this.verifyTableQrTokenOnDb(db, outletId, tableLabel, rawToken)
    );
  }

  public readGuestOrdersOnDb(db: DatabaseSync, outletId: string): GuestOrderRecordDto[] {
    const key = `qr_guest_orders_${outletId}`;
    const row = db.prepare(`SELECT value FROM store_config WHERE key = ?`).get(key) as
      | { value?: string }
      | undefined;
    if (!row?.value) return [];
    try {
      const parsed = JSON.parse(row.value) as unknown;
      return Array.isArray(parsed) ? (parsed as GuestOrderRecordDto[]) : [];
    } catch {
      return [];
    }
  }

  public writeGuestOrdersOnDb(
    db: DatabaseSync,
    outletId: string,
    orders: GuestOrderRecordDto[],
    actorUserId: string
  ): void {
    const key = `qr_guest_orders_${outletId}`;
    const trimmed = orders.slice(0, 200);
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
       VALUES (?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(key, JSON.stringify(trimmed), actorUserId);
  }

  private hydrateGuestOrderKdsStatusOnDb(
    db: DatabaseSync,
    order: GuestOrderRecordDto
  ): GuestOrderRecordDto {
    if (order.settledAtIso && order.status !== 'REJECTED') {
      return { ...order, status: 'SETTLED' };
    }
    if (
      !order.kdsSalesOrderId ||
      order.status === 'PENDING_CONFIRM' ||
      order.status === 'REJECTED'
    ) {
      return order;
    }
    const rows = db
      .prepare(
        `SELECT status FROM kitchen_orders WHERE sales_order_id = ? AND status != 'CANCELLED'`
      )
      .all(order.kdsSalesOrderId) as Array<{ status?: unknown }>;
    if (rows.length === 0) {
      return order;
    }
    const statuses = rows.map((r) => String(r.status ?? 'QUEUED'));
    let derived: QrGuestOrderStatus = 'ACCEPTED';
    if (statuses.every((s) => s === 'SERVED')) {
      derived = 'SERVED';
    } else if (statuses.every((s) => s === 'READY' || s === 'SERVED')) {
      derived = 'READY';
    } else if (statuses.some((s) => s === 'PREPARING' || s === 'READY' || s === 'SERVED')) {
      derived = 'PREPARING';
    } else {
      derived = 'ACCEPTED';
    }
    return derived === order.status ? order : { ...order, status: derived };
  }

  private mergeGuestOrderIntoHeldBillOnDb(
    db: DatabaseSync,
    outletId: string,
    guestOrder: GuestOrderRecordDto,
    fiscal: FiscalConfigDto,
    actorUserId: string,
    actorDisplayName: string,
    links?: { guestOrderId?: string | undefined; kdsSalesOrderId?: string | undefined }
  ): string {
    const heldBills = this.host.readHeldBillsOnDb(db, outletId);

    const targetLabelUpper = guestOrder.tableLabel.trim().toUpperCase();
    const existingIdx = heldBills.findIndex(
      (b) => String(b.referenceLabel ?? '').trim().toUpperCase() === targetLabelUpper
    );

    const existingBill = existingIdx >= 0 ? heldBills[existingIdx]! : null;
    if (!existingBill) {
      this.host.assertNewHeldBillCapacity(heldBills.length);
    }
    const heldBillId = existingBill
      ? existingBill.id
      : `HOLD-QR-${Date.now()}-${randomBytes(3).toString('hex')}`;
    const existingCart: HeldBillCartLineDto[] =
      existingBill && Array.isArray(existingBill.cart)
        ? existingBill.cart.map((c) => this.host.normalizeHeldCartLine(c, heldBillId, true))
        : [];

    for (const line of guestOrder.lines) {
      const sortedMods = [...line.selectedModifierIds].sort();
      const noteTag = line.note ? `::note:${line.note}` : '';
      const cartKey = `${line.variantId}::${sortedMods.join(',')}${noteTag}::kds`;
      const existingLineIdx = existingCart.findIndex((c) => c.cartKey === cartKey);
      if (existingLineIdx >= 0) {
        const prev = existingCart[existingLineIdx]!;
        const nextQty = prev.quantityMilli + line.quantityMilli;
        existingCart[existingLineIdx] = {
          ...prev,
          quantityMilli: nextQty,
          kdsDispatched: true,
          heldLineLocked: true,
          lockedMinQtyMilli: Math.max(prev.lockedMinQtyMilli ?? prev.quantityMilli, nextQty),
          heldBillOriginId: heldBillId,
        };
      } else {
        existingCart.push({
          cartKey,
          variantId: line.variantId,
          itemName: line.itemName,
          variantName: line.variantName,
          sku: line.sku,
          unitName: line.unitName,
          quantityMilli: line.quantityMilli,
          unitPriceSatang: line.unitPriceSatang,
          selectedModifierIds: sortedMods,
          isWeightedScale: false,
          kdsDispatched: true,
          heldLineLocked: true,
          lockedMinQtyMilli: line.quantityMilli,
          heldBillOriginId: heldBillId,
          ...(line.note ? { guestNote: line.note } : {}),
        });
      }
    }

    const billTaxMode: TaxMode =
      existingBill &&
        (existingBill.taxMode === 'NONE' ||
          existingBill.taxMode === 'INCLUSIVE' ||
          existingBill.taxMode === 'EXCLUSIVE')
        ? existingBill.taxMode
        : fiscal.defaultTaxMode;

    const mergedTotalSatang = this.host.computeHeldBillTotalSatangOnDb(
      db,
      existingCart,
      billTaxMode,
      existingBill?.discountMode,
      existingBill?.discountInput
    );

    const linkedGuestOrderIds = Array.from(
      new Set([
        ...(existingBill?.linkedGuestOrderIds ?? []),
        ...(links?.guestOrderId ? [links.guestOrderId] : [guestOrder.id]),
      ])
    );
    const linkedKdsSalesOrderIds = Array.from(
      new Set([
        ...(existingBill?.linkedKdsSalesOrderIds ?? []),
        ...(links?.kdsSalesOrderId ? [links.kdsSalesOrderId] : []),
      ])
    );

    const updatedBill: HeldBillRecordDto = {
      ...(existingBill ?? {}),
      id: heldBillId,
      outletId,
      referenceLabel: guestOrder.tableLabel,
      orderType: guestOrder.orderType,
      taxMode: billTaxMode,
      cart: existingCart,
      totalSatang: mergedTotalSatang,
      heldByName: existingBill
        ? String(existingBill.heldByName ?? actorDisplayName)
        : `QR · ${actorDisplayName}`,
      heldAtIso: existingBill
        ? String(existingBill.heldAtIso ?? new Date().toISOString())
        : new Date().toISOString(),
      version: Number(existingBill?.version ?? 0) + 1,
      linkedGuestOrderIds,
      ...(linkedKdsSalesOrderIds.length > 0 ? { linkedKdsSalesOrderIds } : {}),
    };

    const nextList = [
      updatedBill,
      ...heldBills.filter((b) => b.id !== heldBillId),
    ];

    this.host.writeHeldBillsOnDb(db, outletId, nextList, actorUserId);

    return heldBillId;
  }

  private dispatchGuestOrderToKdsOnDb(
    db: DatabaseSync,
    outletId: string,
    guestOrder: GuestOrderRecordDto,
    actorUserId: string
  ): { kdsSalesOrderId: string; kdsSequenceIds: number[] } {
    const shiftRow = db
      .prepare(
        `SELECT id FROM pos_shifts
         WHERE outlet_id = ?
         ORDER BY CASE WHEN status = 'OPEN' THEN 0 ELSE 1 END ASC, opened_at DESC
         LIMIT 1`
      )
      .get(outletId) as { id?: string } | undefined;
    if (!shiftRow?.id) {
      throw new Error('HTTP 409 กรุณาเปิดกะการขายก่อนรับออเดอร์เข้าจอครัว KDS');
    }

    const userRow =
      (db.prepare(`SELECT id FROM users WHERE id = ? LIMIT 1`).get(actorUserId) as
        | { id?: string }
        | undefined) ??
      (db.prepare(`SELECT id FROM users ORDER BY rowid ASC LIMIT 1`).get() as
        | { id?: string }
        | undefined);
    const validCashierId = userRow?.id ?? 'USR-OWNER-01';

    const terminalRow =
      (db
        .prepare(`SELECT id FROM pos_terminals WHERE outlet_id = ? ORDER BY rowid ASC LIMIT 1`)
        .get(outletId) as { id?: string } | undefined) ??
      (db.prepare(`SELECT id FROM pos_terminals ORDER BY rowid ASC LIMIT 1`).get() as
        | { id?: string }
        | undefined);
    const terminalId = terminalRow?.id ?? 'POS-TERM-01';

    const kdsSalesOrderId = `SO-QRKDS-${randomUUID()}`;
    const kdsReceiptNo = `QRKDS-${guestOrder.orderCode}-${randomBytes(3).toString('hex').toUpperCase()}`;

    db.prepare(
      `INSERT INTO sales_orders (
         id, idempotency_key, receipt_number, abb_tax_invoice_no,
         outlet_id, terminal_id, shift_id, cashier_id,
         order_type, table_or_queue_no, status, tax_mode,
         subtotal_satang, discount_satang, tax_satang, total_satang, total_cogs_micro_baht
       ) VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, 'OPEN', 'NONE', 0, 0, 0, 0, 0)`
    ).run(
      kdsSalesOrderId,
      `QR-KDS-${guestOrder.id}`,
      kdsReceiptNo,
      outletId,
      terminalId,
      shiftRow.id,
      validCashierId,
      guestOrder.orderType,
      guestOrder.tableLabel
    );

    const stationLookup = db.prepare(
      `SELECT COALESCE(c.kitchen_station, 'MAIN') AS kitchenStation
       FROM item_variants v
       JOIN items i ON i.id = v.item_id
       LEFT JOIN categories c ON c.id = i.category_id
       WHERE v.id = ?`
    );
    const insertSoItem = db.prepare(
      `INSERT INTO sales_order_items (
         id, sales_order_id, variant_id, quantity_milli, unit_price_satang,
         modifiers_total_satang, discount_satang, line_total_satang, line_cogs_micro_baht, notes
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?)`
    );

    const linesByStation = new Map<
      string,
      Array<{
        salesOrderItemId: string;
        itemName: string;
        modifiersSummary: string | null;
        quantityMilli: number;
      }>
    >();

    for (const line of guestOrder.lines) {
      const soiId = `SOI-QR-${randomUUID()}`;
      const combinedNotes = [line.note, guestOrder.customerNote].filter(Boolean).join(' | ') || null;
      insertSoItem.run(
        soiId,
        kdsSalesOrderId,
        line.variantId,
        line.quantityMilli,
        line.unitPriceSatang,
        line.modifiersTotalSatang,
        line.lineTotalSatang,
        combinedNotes
      );

      const stRow = stationLookup.get(line.variantId) as { kitchenStation?: string } | undefined;
      const rawStation = String(stRow?.kitchenStation ?? 'MAIN').trim().toUpperCase();
      const station = rawStation && rawStation !== 'NONE' && rawStation !== 'PREP' ? rawStation : 'MAIN';

      const summaryParts: string[] = [];
      if (line.modifierNames.length > 0) {
        summaryParts.push(line.modifierNames.join(', '));
      }
      if (line.note) {
        summaryParts.push(`[Note: ${line.note}]`);
      }
      if (guestOrder.customerNote) {
        summaryParts.push(`[${guestOrder.customerNote}]`);
      }

      const bucket = linesByStation.get(station) ?? [];
      bucket.push({
        salesOrderItemId: soiId,
        itemName: line.itemName,
        modifiersSummary: summaryParts.length > 0 ? summaryParts.join(' · ') : null,
        quantityMilli: line.quantityMilli,
      });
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

    const kdsSequenceIds: number[] = [];
    const queueLabel = `${guestOrder.tableLabel} · ${guestOrder.orderCode}`;

    for (const [station, stationLines] of linesByStation.entries()) {
      const koId = `KO-QR-${randomUUID()}`;
      const koRes = insertKo.run(koId, kdsSalesOrderId, outletId, station, queueLabel);
      kdsSequenceIds.push(Number(koRes.lastInsertRowid));
      for (const sl of stationLines) {
        insertKoItem.run(
          `KOI-QR-${randomUUID()}`,
          koId,
          sl.salesOrderItemId,
          sl.itemName,
          sl.modifiersSummary,
          sl.quantityMilli
        );
      }
    }

    return { kdsSalesOrderId, kdsSequenceIds };
  }

  private computeRequiredDeductionsForLinesOnDb(
    db: DatabaseSync,
    outletId: string,
    lines: ReadonlyArray<{
      variantId: string;
      quantityMilli: number;
      selectedModifierIds: readonly string[];
    }>
  ): Map<string, { itemName: string; requiredMilli: number; availableMilli: number }> {
    const catalogRows = db
      .prepare(
        `SELECT
           v.id, v.item_id AS itemId, i.name AS itemName, v.variant_name AS variantName,
           v.sku, v.barcode, i.unit_name AS unitName, v.price_satang AS priceSatang,
           COALESCE(il.average_cost_micro_baht, v.default_purchase_cost_micro_baht) AS averageCostMicroBaht,
           COALESCE(il.in_stock_milli, 0) AS inStockMilli,
           i.is_composite AS isComposite, i.use_production AS useProduction,
           i.is_weighted_scale AS isWeightedScale
         FROM item_variants v
         JOIN items i ON i.id = v.item_id
         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?`
      )
      .all(outletId) as Array<Record<string, unknown>>;
    const catalogMap = new Map<string, ItemVariantDto>();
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
    const modifierMap = new Map<string, ModifierDto>(
      (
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
      ).map((r) => [
        String(r.id),
        {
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
        } satisfies ModifierDto,
      ])
    );

    const result = new Map<string, { itemName: string; requiredMilli: number; availableMilli: number }>();
    for (const line of lines) {
      const variant = catalogMap.get(line.variantId);
      if (!variant) {
        throw new Error(`HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย (${line.variantId})`);
      }
      const selectedMods = line.selectedModifierIds
        .map((id) => modifierMap.get(id))
        .filter((m): m is ModifierDto => m !== undefined);
      const hasBomEdges = bomEdges.some((e) => e.compositeVariantId === variant.id);
      const noBomComposite = variant.isComposite && !variant.useProduction && !hasBomEdges;
      let deductions: StockDeductionEntry[];
      if (noBomComposite) {
        // Composite parent without wired BOM: only modifier components can be checked
        deductions = calculateOrderLineDeductions(
          { ...variant, isComposite: false },
          line.quantityMilli,
          selectedMods,
          catalogMap,
          bomEdges
        ).filter((d) => d.variantId !== variant.id);
      } else {
        deductions = calculateOrderLineDeductions(
          variant,
          line.quantityMilli,
          selectedMods,
          catalogMap,
          bomEdges
        );
      }
      for (const d of deductions) {
        if (d.quantityChangeMilli >= 0) continue;
        const target = catalogMap.get(d.variantId);
        const prev = result.get(d.variantId);
        result.set(d.variantId, {
          itemName: target?.itemName ?? d.variantId,
          requiredMilli: (prev?.requiredMilli ?? 0) + -d.quantityChangeMilli,
          availableMilli: target?.inStockMilli ?? 0,
        });
      }
    }
    return result;
  }

  public computeGuestMenuAvailabilityMap(outletId = 'OUTLET-HQ'): Record<string, boolean> {
    return this.host.executeRead((db) => {
      const rows = db
        .prepare(
          `SELECT v.id AS id
           FROM item_variants v
           JOIN items i ON i.id = v.item_id
           WHERE v.active = 1 AND i.active = 1 AND i.is_weighted_scale = 0`
        )
        .all() as Array<{ id: string }>;
      const map: Record<string, boolean> = {};
      for (const row of rows) {
        const vid = String(row.id);
        try {
          const req = this.computeRequiredDeductionsForLinesOnDb(db, outletId, [
            { variantId: vid, quantityMilli: 1_000, selectedModifierIds: [] },
          ]);
          let ok = true;
          for (const entry of req.values()) {
            if (entry.availableMilli < entry.requiredMilli) {
              ok = false;
              break;
            }
          }
          map[vid] = ok;
        } catch {
          map[vid] = false;
        }
      }
      return map;
    });
  }

  private validateModifierSelectionsOnDb(
    db: DatabaseSync,
    isHospitalityItem: boolean,
    selectedModifierIds: readonly string[],
    itemId?: string | undefined
  ): Array<{ id: string; name: string; priceDeltaSatang: number }> {
    const groups = db
      .prepare(
        `SELECT g.id AS id, g.name AS name, g.selection_type AS selectionType,
                g.min_selections AS minSelections, g.max_selections AS maxSelections,
                (SELECT COUNT(*) FROM modifiers m WHERE m.modifier_group_id = g.id) AS modifiersCount
         FROM modifier_groups g`
      )
      .all() as Array<Record<string, unknown>>;
    const modRows = db
      .prepare(
        `SELECT id, modifier_group_id AS groupId, name, price_delta_satang AS priceDeltaSatang FROM modifiers`
      )
      .all() as Array<Record<string, unknown>>;
    const modMap = new Map(modRows.map((m) => [String(m.id), m]));

    const explicitGroupIds = itemId
      ? this.host.resolveItemModifierGroupIdsOnDb(db, itemId)
      : undefined;
    const allowedGroupSet = explicitGroupIds !== undefined ? new Set(explicitGroupIds) : null;

    const picked: Array<{ id: string; name: string; priceDeltaSatang: number }> = [];
    const selectedByGroup = new Map<string, number>();
    for (const modId of selectedModifierIds) {
      const m = modMap.get(modId);
      if (!m) {
        throw new Error(`HTTP 400 ไม่พบตัวเลือกเสริมที่เลือก (${modId})`);
      }
      const gid = String(m.groupId);
      if (allowedGroupSet !== null && !allowedGroupSet.has(gid)) {
        throw new Error(`HTTP 400 ตัวเลือกเสริม "${String(m.name)}" ไม่ได้ผูกไว้กับเมนูนี้`);
      }
      picked.push({
        id: String(m.id),
        name: String(m.name),
        priceDeltaSatang: Number(m.priceDeltaSatang),
      });
      selectedByGroup.set(gid, (selectedByGroup.get(gid) ?? 0) + 1);
    }

    for (const g of groups) {
      const gid = String(g.id);
      if (allowedGroupSet !== null && !allowedGroupSet.has(gid)) {
        continue;
      }
      const count = selectedByGroup.get(gid) ?? 0;
      const gName = String(g.name);
      if (count > 0) {
        if (String(g.selectionType) === 'SINGLE' && count > 1) {
          throw new Error(`HTTP 400 กลุ่มตัวเลือก "${gName}" เลือกได้เพียง 1 รายการ`);
        }
        if (count > Number(g.maxSelections)) {
          throw new Error(
            `HTTP 400 กลุ่มตัวเลือก "${gName}" เลือกได้ไม่เกิน ${Number(g.maxSelections)} รายการ`
          );
        }
      }
      const enforceRequired = allowedGroupSet !== null || isHospitalityItem;
      if (enforceRequired && Number(g.minSelections) > 0 && Number(g.modifiersCount) > 0) {
        if (count < Number(g.minSelections)) {
          throw new Error(
            `HTTP 400 กรุณาเลือก "${gName}" อย่างน้อย ${Number(g.minSelections)} รายการ`
          );
        }
      }
    }
    return picked;
  }

  public async submitGuestOrder(input: {
    outletId?: string | undefined;
    tableLabel: string;
    signedToken?: string | null | undefined;
    customerName?: string | undefined;
    customerNote?: string | undefined;
    clientSubmissionKey?: string | undefined;
    entryChannel?: GuestEntryChannel | undefined;
    lines: GuestOrderLineInputDto[];
  }): Promise<GuestOrderRecordDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const rawLines = Array.isArray(input.lines) ? input.lines : [];
    if (rawLines.length === 0) {
      throw new Error('HTTP 400 กรุณาเลือกเมนูอย่างน้อย 1 รายการก่อนส่งออเดอร์');
    }
    if (rawLines.length > 50) {
      throw new Error('HTTP 400 จำนวนรายการต่อคำสั่งซื้อเกินขีดจำกัด 50 รายการ');
    }

    return this.host.executeWriteImmediate((db) => {
      const qrCfg = this.getQrOrderingConfigOnDb(db);
      if (!qrCfg.enabled) {
        throw new Error('HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับออเดอร์ชั่วคราว');
      }
      const fiscal = this.host.getFiscalConfigOnDb(db);
      const requestedTable = sanitizeGuestText(input.tableLabel, 24);
      if (!requestedTable) {
        throw new Error('HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนส่งออเดอร์');
      }

      const providedToken = typeof input.signedToken === 'string' ? input.signedToken.trim() : '';
      let isSignedTableSession = false;
      let tableSessionNonce: string | null = null;

      if (providedToken) {
        const verified = this.verifyTableQrTokenOnDb(db, outletId, requestedTable, providedToken);
        if (!verified.valid) {
          throw new Error(
            'HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน'
          );
        }
        isSignedTableSession = true;
        tableSessionNonce = verified.sessionNonce;
      } else if (!qrCfg.allowOpenTableSelection) {
        throw new Error(
          'HTTP 403 ร้านนี้เปิดรับเฉพาะออเดอร์ที่สแกนจากใบ QR ประจำโต๊ะเท่านั้น'
        );
      }

      const matchedCanonicalTable = qrCfg.tableLabels.find(
        (lbl) => lbl.trim().toUpperCase() === requestedTable.toUpperCase()
      );
      if (!isSignedTableSession && !matchedCanonicalTable) {
        throw new Error(`HTTP 400 ไม่พบหมายเลขโต๊ะ "${requestedTable}" ในรายการโต๊ะของร้าน`);
      }
      const canonicalTable = matchedCanonicalTable ?? requestedTable;
      const orderType: 'DINE_IN' | 'TAKEAWAY' =
        canonicalTable.toUpperCase() === 'TAKEAWAY' || canonicalTable.includes('กลับบ้าน')
          ? 'TAKEAWAY'
          : 'DINE_IN';

      const existingOrders = this.readGuestOrdersOnDb(db, outletId);
      const cleanSubKey = sanitizeGuestText(input.clientSubmissionKey ?? '', 64);
      if (cleanSubKey) {
        const dup = existingOrders.find(
          (o) =>
            o.clientSubmissionKey === cleanSubKey &&
            o.tableLabel.toUpperCase() === canonicalTable.toUpperCase()
        );
        if (dup) {
          return this.hydrateGuestOrderKdsStatusOnDb(db, dup);
        }
      }

      const variantStmt = db.prepare(
        `SELECT
           v.id,
           v.item_id AS itemId,
           v.sku,
           v.variant_name AS variantName,
           v.price_satang AS priceSatang,
           v.active AS variantActive,
           i.name AS itemName,
           i.unit_name AS unitName,
           i.is_composite AS isComposite,
           i.is_weighted_scale AS isWeightedScale,
           i.active AS itemActive,
           i.category_id AS categoryId,
           COALESCE(c.kitchen_station, 'MAIN') AS kitchenStation,
           COALESCE(il.in_stock_milli, 0) AS inStockMilli
         FROM item_variants v
         JOIN items i ON i.id = v.item_id
         LEFT JOIN categories c ON c.id = i.category_id
         LEFT JOIN inventory_levels il ON il.variant_id = v.id AND il.outlet_id = ?
         WHERE v.id = ?`
      );
      const snapshots: GuestOrderLineSnapshotDto[] = [];
      let subtotalSatang = 0;

      for (const reqLine of rawLines) {
        const variantId = sanitizeGuestText(reqLine.variantId, 80);
        const qtyCount = Math.floor(Number(reqLine.quantityCount));
        if (!variantId || !Number.isSafeInteger(qtyCount) || qtyCount < 1) {
          throw new Error('HTTP 400 ข้อมูลจำนวนเมนูไม่ถูกต้อง');
        }
        if (qtyCount > qrCfg.maxQtyPerItem) {
          throw new Error(
            `HTTP 400 สั่งได้สูงสุด ${qrCfg.maxQtyPerItem} ที่ต่อเมนูในหนึ่งครั้ง`
          );
        }

        const vRow = variantStmt.get(outletId, variantId) as Record<string, unknown> | undefined;
        if (!vRow || Number(vRow.variantActive) !== 1 || Number(vRow.itemActive) !== 1) {
          throw new Error(`HTTP 400 เมนูที่เลือกไม่พร้อมจำหน่าย (${variantId})`);
        }
        const catId = String(vRow.categoryId ?? '');
        const kStation = String(vRow.kitchenStation ?? '').toUpperCase();
        if (catId === 'CAT-RAW' || kStation === 'PREP') {
          throw new Error('HTTP 403 ไม่อนุญาตให้สั่งรายการวัตถุดิบหลังร้าน');
        }

        const quantityMilli = qtyCount * 1_000;
        const isComposite = Number(vRow.isComposite) === 1;
        if (Number(vRow.isWeightedScale) === 1) {
          throw new Error('HTTP 400 สินค้าชั่งน้ำหนักตามจริงไม่สามารถสั่งผ่าน QR ประจำโต๊ะได้');
        }

        const uniqueModIds = Array.from(
          new Set(
            (Array.isArray(reqLine.selectedModifierIds) ? reqLine.selectedModifierIds : [])
              .map((id) => sanitizeGuestText(id, 80))
              .filter(Boolean)
          )
        );
        const validatedMods = this.validateModifierSelectionsOnDb(
          db,
          isComposite,
          uniqueModIds,
          String(vRow.itemId ?? '')
        );
        const modNames: string[] = validatedMods.map((m) => m.name);
        const modDeltas: Satang[] = validatedMods.map((m) => m.priceDeltaSatang);

        const unitPriceSatang = Number(vRow.priceSatang);
        const calc = computeGuestOrderLineSatang({
          quantityMilli,
          unitPriceSatang,
          modifierPriceDeltasSatang: modDeltas,
        });
        subtotalSatang += calc.lineTotalSatang;

        snapshots.push({
          variantId,
          itemName: String(vRow.itemName),
          variantName: String(vRow.variantName ?? ''),
          sku: String(vRow.sku),
          unitName: String(vRow.unitName ?? 'ชิ้น'),
          quantityMilli,
          unitPriceSatang,
          modifiersTotalSatang: calc.modifiersTotalSatang,
          lineTotalSatang: calc.lineTotalSatang,
          selectedModifierIds: uniqueModIds,
          modifierNames: modNames,
          note: sanitizeGuestText(reqLine.note ?? '', 120),
        });
      }

      const stockCheck = this.computeRequiredDeductionsForLinesOnDb(
        db,
        outletId,
        snapshots.map((s) => ({
          variantId: s.variantId,
          quantityMilli: s.quantityMilli,
          selectedModifierIds: s.selectedModifierIds,
        }))
      );
      for (const entry of stockCheck.values()) {
        if (entry.availableMilli < entry.requiredMilli) {
          throw new Error(`HTTP 409 สินค้าหรือวัตถุดิบ "${entry.itemName}" คงเหลือไม่เพียงพอ`);
        }
      }

      const financials = computeOrderFinancialTotals({
        subtotalSatang,
        discountSatang: 0,
        vatRateBps: fiscal.vatRateBps,
        taxMode: fiscal.defaultTaxMode,
        currencyCode: fiscal.currencyCode,
        applyCashRounding: false,
        cashRoundingStepMajor: 0,
      });

      let maxOrderNum = existingOrders.length;
      for (const ord of existingOrders) {
        const m = /^QR-(\d+)$/.exec(ord.orderCode);
        if (m?.[1]) {
          const n = Number(m[1]);
          if (Number.isSafeInteger(n) && n > maxOrderNum) {
            maxOrderNum = n;
          }
        }
      }
      const orderCode = `QR-${String(maxOrderNum + 1).padStart(3, '0')}`;
      const nowIso = new Date().toISOString();

      const record: GuestOrderRecordDto = {
        id: `GORD-${randomUUID()}`,
        orderCode,
        outletId,
        tableLabel: canonicalTable,
        orderType,
        customerName: sanitizeGuestText(input.customerName ?? '', 50),
        customerNote: sanitizeGuestText(input.customerNote ?? '', 160),
        isSignedTableSession,
        tableSessionNonce,
        entryChannel: normalizeGuestEntryChannel(
          input.entryChannel,
          isSignedTableSession ? 'QR' : 'DIRECT'
        ),
        status: 'PENDING_CONFIRM',
        lines: snapshots,
        subtotalSatang,
        estimatedTotalSatang: financials.totalSatang,
        heldBillId: null,
        kdsSalesOrderId: null,
        kdsSequenceIds: [],
        acceptedByName: null,
        acceptedAtIso: null,
        rejectionReason: null,
        createdAtIso: nowIso,
        updatedAtIso: nowIso,
        trackingToken: randomBytes(8).toString('hex'),
        clientSubmissionKey: cleanSubKey || null,
        settledAtIso: null,
      };

      // Auto-Accept ONLY when store enabled AUTO_ACCEPT_SIGNED_TABLE AND guest has valid HMAC-signed Table QR
      if (qrCfg.approvalMode === 'AUTO_ACCEPT_SIGNED_TABLE' && isSignedTableSession) {
        const kdsRes = this.dispatchGuestOrderToKdsOnDb(db, outletId, record, 'USR-OWNER-01');
        const heldBillId = this.mergeGuestOrderIntoHeldBillOnDb(
          db,
          outletId,
          record,
          fiscal,
          'USR-OWNER-01',
          'Auto-QR',
          { guestOrderId: record.id, kdsSalesOrderId: kdsRes.kdsSalesOrderId }
        );
        record.status = 'ACCEPTED';
        record.heldBillId = heldBillId;
        record.kdsSalesOrderId = kdsRes.kdsSalesOrderId;
        record.kdsSequenceIds = kdsRes.kdsSequenceIds;
        record.acceptedByName = 'Auto-Accept (Signed QR)';
        record.acceptedAtIso = nowIso;
      }

      this.writeGuestOrdersOnDb(db, outletId, [record, ...existingOrders], 'GUEST-QR');
      return record;
    });
  }

  public listGuestOrders(outletId = 'OUTLET-HQ'): GuestOrderRecordDto[] {
    return this.host.executeRead((db) => {
      const orders = this.readGuestOrdersOnDb(db, outletId);
      return orders.map((ord) => this.hydrateGuestOrderKdsStatusOnDb(db, ord));
    });
  }

  public getGuestOrderStatusById(
    outletId: string,
    guestOrderId: string,
    trackingToken?: string | undefined
  ): GuestOrderRecordDto | null {
    return this.host.executeRead((db) => {
      const orders = this.readGuestOrdersOnDb(db, outletId);
      const found = orders.find((o) => o.id === guestOrderId);
      if (!found) return null;
      if (found.trackingToken && (!trackingToken || trackingToken.trim() !== found.trackingToken)) {
        return null;
      }
      return this.hydrateGuestOrderKdsStatusOnDb(db, found);
    });
  }

  public getGuestTableBillSummary(
    outletId: string,
    tableLabel: string,
    rawToken: string
  ): GuestTableBillSummaryDto | null {
    const cleanTable = sanitizeGuestText(tableLabel, 24);
    const cleanToken = rawToken.trim();
    if (!cleanTable || !cleanToken) {
      return null;
    }
    return this.host.executeRead((db) => {
      const verified = this.verifyTableQrTokenOnDb(db, outletId, cleanTable, cleanToken);
      if (!verified.valid || !verified.sessionNonce) {
        return null;
      }

      const targetUpper = cleanTable.toUpperCase();
      const heldBills = this.host.readHeldBillsOnDb(db, outletId);
      const activeHeldBill =
        heldBills.find(
          (b) => String(b.referenceLabel ?? '').trim().toUpperCase() === targetUpper
        ) ?? null;

      const ordersRaw = this.readGuestOrdersOnDb(db, outletId);
      const sessionOrders = ordersRaw
        .filter((o) => {
          if (o.tableLabel.toUpperCase() !== targetUpper) return false;
          if (o.status === 'SETTLED' || o.status === 'REJECTED') return false;
          const matchesNonce = o.tableSessionNonce === verified.sessionNonce;
          const matchesHeld = Boolean(activeHeldBill && o.heldBillId === activeHeldBill.id);
          return matchesNonce || matchesHeld;
        })
        .map((o) => this.hydrateGuestOrderKdsStatusOnDb(db, o))
        .filter((o) => o.status !== 'SETTLED' && o.status !== 'REJECTED');

      const pendingConfirmTotalSatang = sessionOrders
        .filter((o) => o.status === 'PENDING_CONFIRM')
        .reduce((sum, o) => sum + Math.max(0, Number(o.estimatedTotalSatang ?? 0)), 0);

      let confirmedHeldTotalSatang = 0;
      const heldBillLines: GuestTableBillLineDto[] = [];
      if (activeHeldBill) {
        confirmedHeldTotalSatang = Math.max(0, Number(activeHeldBill.totalSatang ?? 0));
        const modRows = db
          .prepare(`SELECT id, name, price_delta_satang AS priceDeltaSatang FROM modifiers`)
          .all() as Array<{ id: string; name: string; priceDeltaSatang: number }>;
        const modPriceMap = new Map<string, number>();
        const modNameMap = new Map<string, string>();
        for (const mr of modRows) {
          const mid = String(mr.id);
          modPriceMap.set(mid, Number(mr.priceDeltaSatang));
          modNameMap.set(mid, String(mr.name));
        }
        for (const line of activeHeldBill.cart ?? []) {
          const modIds = Array.isArray(line.selectedModifierIds) ? line.selectedModifierIds : [];
          heldBillLines.push({
            variantId: line.variantId,
            itemName: line.itemName,
            unitName: line.unitName,
            quantityMilli: Number(line.quantityMilli ?? 1_000),
            lineTotalSatang: this.host.computeHeldBillLineTotalSatang(line, modPriceMap),
            modifierNames: modIds.map((id) => modNameMap.get(id) ?? id),
            note: line.guestNote ?? '',
            source: String(line.cartKey ?? '').endsWith('::kds') ? 'GUEST_QR' : 'POS_STAFF',
          });
        }
      } else {
        confirmedHeldTotalSatang = sessionOrders
          .filter((o) => o.status !== 'PENDING_CONFIRM')
          .reduce((sum, o) => sum + Math.max(0, Number(o.estimatedTotalSatang ?? 0)), 0);
      }

      const publicOrders: GuestTableBillOrderDto[] = sessionOrders.map((o) => ({
        id: o.id,
        orderCode: o.orderCode,
        tableLabel: o.tableLabel,
        customerName: o.customerName,
        customerNote: o.customerNote,
        entryChannel: o.entryChannel ?? 'QR',
        status: o.status,
        rejectionReason: o.rejectionReason ?? null,
        estimatedTotalSatang: o.estimatedTotalSatang,
        createdAtIso: o.createdAtIso,
        updatedAtIso: o.updatedAtIso,
        lines: o.lines,
      }));

      return {
        outletId,
        tableLabel: cleanTable,
        heldBillId: activeHeldBill?.id ?? null,
        confirmedHeldTotalSatang,
        pendingConfirmTotalSatang,
        combinedEstimatedTotalSatang: confirmedHeldTotalSatang + pendingConfirmTotalSatang,
        activeOrdersCount: publicOrders.length,
        heldBillLines,
        orders: publicOrders,
        updatedAtIso: new Date().toISOString(),
      };
    });
  }

  public async settleTableQrOrdersAndSessions(input: {
    outletId?: string | undefined;
    tableLabel: string;
    actorUserId?: string | undefined;
  }): Promise<{ revokedSession: boolean; settledOrdersCount: number }> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const cleanTable = sanitizeGuestText(input.tableLabel, 24);
    if (!cleanTable) return { revokedSession: false, settledOrdersCount: 0 };
    const actor = input.actorUserId ?? 'USR-CASHIER-01';
    const upper = cleanTable.toUpperCase();

    return this.host.executeWriteImmediate((db) => {
      const map = this.readTableSessionsMapOnDb(db, outletId);
      let revokedSession = false;
      if (upper in map) {
        delete map[upper];
        this.writeTableSessionsMapOnDb(db, outletId, map, actor);
        revokedSession = true;
      }

      const nowIso = new Date().toISOString();
      const orders = this.readGuestOrdersOnDb(db, outletId);
      let settledOrdersCount = 0;
      const nextOrders = orders.map((o) => {
        if (
          o.tableLabel.toUpperCase() === upper &&
          !o.settledAtIso &&
          (o.status === 'ACCEPTED' ||
            o.status === 'PREPARING' ||
            o.status === 'READY' ||
            o.status === 'SERVED')
        ) {
          settledOrdersCount += 1;
          return { ...o, status: 'SETTLED' as const, settledAtIso: nowIso, updatedAtIso: nowIso };
        }
        return o;
      });
      if (settledOrdersCount > 0) {
        this.writeGuestOrdersOnDb(db, outletId, nextOrders, actor);
      }

      const calls = this.readServiceCallsOnDb(db, outletId);
      let callsChanged = false;
      const nextCalls = calls.map((c) => {
        if (c.tableLabel.toUpperCase() === upper && c.status === 'PENDING') {
          callsChanged = true;
          return {
            ...c,
            status: 'ACKNOWLEDGED' as const,
            acknowledgedByName: 'Auto (Bill Settled)',
            acknowledgedAtIso: nowIso,
          };
        }
        return c;
      });
      if (callsChanged) {
        this.writeServiceCallsOnDb(db, outletId, nextCalls, actor);
      }
      return { revokedSession, settledOrdersCount };
    });
  }

  private readServiceCallsOnDb(db: DatabaseSync, outletId: string): GuestServiceCallDto[] {
    const key = `qr_service_calls_${outletId}`;
    const row = db.prepare(`SELECT value FROM store_config WHERE key = ?`).get(key) as
      | { value?: string }
      | undefined;
    if (!row?.value) return [];
    try {
      const parsed = JSON.parse(row.value) as unknown;
      return Array.isArray(parsed) ? (parsed as GuestServiceCallDto[]) : [];
    } catch {
      return [];
    }
  }

  private writeServiceCallsOnDb(
    db: DatabaseSync,
    outletId: string,
    calls: GuestServiceCallDto[],
    actorUserId: string
  ): void {
    const key = `qr_service_calls_${outletId}`;
    db.prepare(
      `INSERT INTO store_config (key, value, is_protected, updated_by, updated_at)
       VALUES (?, ?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
       ON CONFLICT(key) DO UPDATE SET
         value = excluded.value,
         updated_by = excluded.updated_by,
         updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
    ).run(key, JSON.stringify(calls.slice(0, 50)), actorUserId);
  }

  public listGuestServiceCalls(outletId = 'OUTLET-HQ'): GuestServiceCallDto[] {
    return this.host.executeRead((db) => this.readServiceCallsOnDb(db, outletId));
  }

  public async submitGuestServiceCall(input: {
    outletId?: string | undefined;
    tableLabel: string;
    signedToken?: string | null | undefined;
    callType: GuestServiceCallType;
    note?: string | undefined;
    entryChannel?: GuestEntryChannel | undefined;
  }): Promise<GuestServiceCallDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const callType: GuestServiceCallType =
      input.callType === 'REQUEST_BILL' ? 'REQUEST_BILL' : 'CALL_STAFF';

    return this.host.executeWriteImmediate((db) => {
      const qrCfg = this.getQrOrderingConfigOnDb(db);
      if (!qrCfg.enabled) {
        throw new Error('HTTP 503 ระบบสั่งอาหารผ่าน QR ปิดรับชั่วคราว');
      }
      const requestedTable = sanitizeGuestText(input.tableLabel, 24);
      if (!requestedTable) {
        throw new Error('HTTP 400 กรุณาเลือกหมายเลขโต๊ะก่อนเรียกพนักงาน');
      }
      const providedToken = typeof input.signedToken === 'string' ? input.signedToken.trim() : '';
      let isSigned = false;
      if (providedToken) {
        const verified = this.verifyTableQrTokenOnDb(db, outletId, requestedTable, providedToken);
        if (!verified.valid) {
          throw new Error('HTTP 403 QR โต๊ะนี้หมดอายุหรือถูกปิดบิลแล้ว กรุณาขอใบ QR ใหม่จากพนักงาน');
        }
        isSigned = true;
      } else if (!qrCfg.allowOpenTableSelection) {
        throw new Error('HTTP 403 ร้านนี้เปิดรับเฉพาะการสแกนจากใบ QR ประจำโต๊ะเท่านั้น');
      }
      const canonical = qrCfg.tableLabels.find(
        (l) => l.trim().toUpperCase() === requestedTable.toUpperCase()
      );
      if (!isSigned && !canonical) {
        throw new Error(`HTTP 400 ไม่พบหมายเลขโต๊ะ "${requestedTable}" ในรายการโต๊ะของร้าน`);
      }
      const tableLabel = canonical ?? requestedTable;

      const calls = this.readServiceCallsOnDb(db, outletId);
      const nowMs = Date.now();
      const existing = calls.find(
        (c) =>
          c.status === 'PENDING' &&
          c.callType === callType &&
          c.tableLabel.toUpperCase() === tableLabel.toUpperCase() &&
          nowMs - Date.parse(c.createdAtIso) < 120_000
      );
      if (existing) return existing;

      const record: GuestServiceCallDto = {
        id: `SCALL-${randomUUID()}`,
        outletId,
        tableLabel,
        callType,
        note: sanitizeGuestText(input.note ?? '', 120),
        isSignedTableSession: isSigned,
        entryChannel: normalizeGuestEntryChannel(
          input.entryChannel,
          isSigned ? 'QR' : 'DIRECT'
        ),
        status: 'PENDING',
        createdAtIso: new Date(nowMs).toISOString(),
        acknowledgedByName: null,
        acknowledgedAtIso: null,
      };
      this.writeServiceCallsOnDb(db, outletId, [record, ...calls], 'GUEST-QR');
      return record;
    });
  }

  public async acknowledgeGuestServiceCall(input: {
    outletId?: string | undefined;
    callId: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<GuestServiceCallDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const actor = input.actorUserId ?? 'USR-CASHIER-01';
    const actorName = sanitizeGuestText(input.actorDisplayName ?? 'Cashier', 60) || 'Cashier';
    return this.host.executeWriteImmediate((db) => {
      const calls = this.readServiceCallsOnDb(db, outletId);
      const idx = calls.findIndex((c) => c.id === input.callId);
      if (idx < 0) {
        throw new Error('HTTP 404 ไม่พบรายการเรียกพนักงานที่ระบุ');
      }
      const target = calls[idx]!;
      if (target.status === 'ACKNOWLEDGED') return target;
      const updated: GuestServiceCallDto = {
        ...target,
        status: 'ACKNOWLEDGED',
        acknowledgedByName: actorName,
        acknowledgedAtIso: new Date().toISOString(),
      };
      calls[idx] = updated;
      this.writeServiceCallsOnDb(db, outletId, calls, actor);
      return updated;
    });
  }

  public async acceptGuestOrderToHeldBillAndKds(input: {
    outletId?: string | undefined;
    guestOrderId: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<{ order: GuestOrderRecordDto; heldBillId: string; kdsSequenceIds: number[] }> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const actorUserId = input.actorUserId ?? 'USR-CASHIER-01';
    const actorDisplayName = sanitizeGuestText(input.actorDisplayName ?? 'Cashier', 60) || 'Cashier';

    return this.host.executeWriteImmediate((db) => {
      const orders = this.readGuestOrdersOnDb(db, outletId);
      const idx = orders.findIndex((o) => o.id === input.guestOrderId);
      if (idx < 0) {
        throw new Error('HTTP 404 ไม่พบออเดอร์ QR ที่ระบุ');
      }
      const target = orders[idx]!;
      if (target.status !== 'PENDING_CONFIRM') {
        throw new Error(
          `HTTP 409 ออเดอร์ ${target.orderCode} ถูกดำเนินการไปแล้ว (สถานะ: ${target.status})`
        );
      }

      const fiscal = this.host.getFiscalConfigOnDb(db);
      const acceptStock = this.computeRequiredDeductionsForLinesOnDb(
        db,
        outletId,
        target.lines.map((l) => ({
          variantId: l.variantId,
          quantityMilli: l.quantityMilli,
          selectedModifierIds: l.selectedModifierIds,
        }))
      );
      for (const entry of acceptStock.values()) {
        if (entry.availableMilli < entry.requiredMilli) {
          throw new Error(
            `HTTP 409 สินค้าหรือวัตถุดิบ "${entry.itemName}" คงเหลือไม่เพียงพอสำหรับการรับออเดอร์นี้`
          );
        }
      }
      const kdsRes = this.dispatchGuestOrderToKdsOnDb(db, outletId, target, actorUserId);
      const heldBillId = this.mergeGuestOrderIntoHeldBillOnDb(
        db,
        outletId,
        target,
        fiscal,
        actorUserId,
        actorDisplayName,
        { guestOrderId: target.id, kdsSalesOrderId: kdsRes.kdsSalesOrderId }
      );

      const nowIso = new Date().toISOString();
      const updated: GuestOrderRecordDto = {
        ...target,
        status: 'ACCEPTED',
        heldBillId,
        kdsSalesOrderId: kdsRes.kdsSalesOrderId,
        kdsSequenceIds: kdsRes.kdsSequenceIds,
        acceptedByName: actorDisplayName,
        acceptedAtIso: nowIso,
        updatedAtIso: nowIso,
      };
      orders[idx] = updated;
      this.writeGuestOrdersOnDb(db, outletId, orders, actorUserId);
      return {
        order: updated,
        heldBillId,
        kdsSequenceIds: kdsRes.kdsSequenceIds,
      };
    });
  }

  public async rejectGuestOrder(input: {
    outletId?: string | undefined;
    guestOrderId: string;
    reason: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<GuestOrderRecordDto> {
    const outletId = input.outletId ?? 'OUTLET-HQ';
    const actorUserId = input.actorUserId ?? 'USR-CASHIER-01';
    const cleanReason =
      sanitizeGuestText(input.reason, 160) || 'ร้านไม่สามารถรับออเดอร์รายการนี้ได้ในขณะนี้';

    return this.host.executeWriteImmediate((db) => {
      const orders = this.readGuestOrdersOnDb(db, outletId);
      const idx = orders.findIndex((o) => o.id === input.guestOrderId);
      if (idx < 0) {
        throw new Error('HTTP 404 ไม่พบออเดอร์ QR ที่ระบุ');
      }
      const target = orders[idx]!;
      if (target.status !== 'PENDING_CONFIRM') {
        throw new Error(
          `HTTP 409 ออเดอร์ ${target.orderCode} ถูกดำเนินการไปแล้ว (สถานะ: ${target.status})`
        );
      }
      const nowIso = new Date().toISOString();
      const updated: GuestOrderRecordDto = {
        ...target,
        status: 'REJECTED',
        rejectionReason: cleanReason,
        updatedAtIso: nowIso,
      };
      orders[idx] = updated;
      this.writeGuestOrdersOnDb(db, outletId, orders, actorUserId);
      return updated;
    });
  }
}
