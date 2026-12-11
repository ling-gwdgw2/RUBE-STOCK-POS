/**
 * RUBE-STOCK-POS v3.1 Embedded SQLite Read/Write Split Pool & Domain Facade
 *
 * Core Pool Infrastructure (1 Serialized Writer + 4-8 Concurrent Readers, WAL + PRAGMA query_only)
 * delegating domain SQL logic cleanly to 8 cohesive repositories under `./domains/` (Stage R3).
 */

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  type BasisPoints,
  type MicroBaht,
  type MilliUnit,
  type Satang,
  type TaxMode,
} from '../../../shared-contracts/src/fixed-point.ts';
import {
  type CashRoundingStepMajor,
  type CountryCode,
  type CurrencyCode,
  type FiscalConfigDto,
  type FxRatesConfigDto,
  type LaoQrVerificationPolicy,
  type LocaleCode,
} from '../../../shared-contracts/src/currency.ts';
import {
  type GuestEntryChannel,
  type GuestOrderLineInputDto,
  type GuestOrderRecordDto,
  type GuestServiceCallDto,
  type GuestServiceCallType,
  type GuestTableBillSummaryDto,
  type QrOrderingConfigDto,
  type TableQrSessionDto,
} from '../../../shared-contracts/src/qr-ordering.ts';
import {
  type BomEdgeDto,
  type BusinessProfile,
  type CheckoutOrderRequest,
  type ComponentRole,
  type HeldBillCartLineDto,
  type HeldBillRecordDto,
  type ItemVariantDto,
  type ModifierDto,
  type PosShiftDto,
  type UserRole,
} from '../../../shared-contracts/src/ipc-commands.ts';
import type {
  ArAgingReportDto,
} from '../../../shared-contracts/src/construction.ts';
import { CloudOutboxStore } from './cloud-outbox-store.ts';
import { ConstructionSchemaExtension } from './construction-schema-extension.ts';
export * from './domains/engine-types.ts';
import { DEV_SQLCIPHER_RAW_HEX_KEY_64 } from './domains/engine-types.ts';
import type {
  AbbSalesTaxReportDto,
  CashDrawerMovementRecord,
  CatalogVariantDetailDto,
  CategoryDto,
  CheckoutOrderResult,
  ClosePosShiftBlindDropInput,
  CreatePurchaseOrderInput,
  DispatchTransferOrderInput,
  ExecuteInventoryCountInput,
  FirstRunOnboardingInput,
  InventoryCountResult,
  InventoryLedgerEntryDto,
  InventoryValuationReportDto,
  KitchenOrderTicketDto,
  MenuGrossMarginReportDto,
  ModifierGroupWithItemsDto,
  OpenPosShiftInput,
  OutletDto,
  PoReceivePreviewLine,
  PoReceiveResult,
  ProductionBuildResult,
  PurchaseOrderHistoryDto,
  ReceiveTransferOrderInput,
  RecordCashDrawerMovementInput,
  ReportDateRangeFilter,
  SalesOrderHistoryDto,
  SchemaUpgradeInput,
  SchemaUpgradeResult,
  SecurityAuditLogEntryDto,
  ShiftZReportDto,
  StaffUserDto,
  StoreIdentitySettingsDto,
  SupplierDto,
  TransferOrderDispatchResult,
  TransferOrderHistoryDto,
  TransferOrderReceiveResult,
  UpsertCatalogVariantInput,
  VoidSalesOrderInput,
  VoidSalesOrderResult,
} from './domains/engine-types.ts';
import { InventoryPoTransferDomain } from './domains/inventory-po-transfer-domain.ts';
import { BomKdsDomain } from './domains/bom-kds-domain.ts';
import { SalesShiftDomain } from './domains/sales-shift-domain.ts';
import { ReportsDomain } from './domains/reports-domain.ts';
import { SecuritySettingsDomain } from './domains/security-settings-domain.ts';
import { CatalogModifiersDomain } from './domains/catalog-modifiers-domain.ts';
import { HeldBillsDomain } from './domains/held-bills-domain.ts';
import { QrGuestDomain } from './domains/qr-guest-domain.ts';
import { ConstructionCatalogCustomerDomain } from './domains/construction-catalog-customer-domain.ts';
import { ConstructionDocsArDomain } from './domains/construction-docs-ar-domain.ts';

export class SqliteReadWritePoolEngine {
  private readonly inventoryDomain: InventoryPoTransferDomain;
  private readonly bomKdsDomain: BomKdsDomain;
  private readonly salesShiftDomain: SalesShiftDomain;
  private readonly reportsDomain: ReportsDomain;
  private readonly securityDomain: SecuritySettingsDomain;
  private readonly catalogDomain: CatalogModifiersDomain;
  private readonly heldBillsDomain: HeldBillsDomain;
  /** @internal cross-domain */ public readonly constructionCatalogDomain: ConstructionCatalogCustomerDomain;
  /** @internal cross-domain */ public readonly constructionDocsArDomain: ConstructionDocsArDomain;
  private readonly qrGuestDomain: QrGuestDomain;

  // Instance aliases for static USB backup crypto helpers used by SecuritySettingsDomain
  /** @internal */ public encryptUsbBackupPayload(plainBytes: Buffer, rawHexKey64: string): Buffer {
    return SqliteReadWritePoolEngine.encryptUsbBackupPayload(plainBytes, rawHexKey64);
  }
  /** @internal */ public decryptUsbBackupPayload(encBytes: Buffer, rawHexKey64: string): Buffer {
    return SqliteReadWritePoolEngine.decryptUsbBackupPayload(encBytes, rawHexKey64);
  }

  /** @internal */ public readonly dbPath: string;

  /** @internal */ public readonly rawHexKey64: string;

  /** @internal */ public readonly writerConn: DatabaseSync;

  private readonly readerConns: DatabaseSync[] = [];

  private nextReaderIndex = 0;

  private writerQueue: Promise<unknown> = Promise.resolve();

  private closing = false;

  private closed = false;

  /**
   * LEGACY NODE/TS TEST & PARITY RUNTIME ONLY (`R1-L01`):
   * Production RUBE-STOCK-POS v4.0 runs Pure Native Rust (`packages/core-engine`) with static SQLCipher 4.x.
   * Node.js built-in `node:sqlite` does not bundle SQLCipher, so `PRAGMA key` is ignored on the live `.db`
   * file while automated backups ARE encrypted with AES-256-GCM (`RUBE-ENC-V1`).
   */
  public readonly liveDatabaseAtRestEncrypted = false;

  public readonly atRestEncryptionNotice: string;

  constructor(
    dbPath: string,
    rawHexKey64: string = DEV_SQLCIPHER_RAW_HEX_KEY_64,
    readerPoolSize: number = 4
  ) {
    if (rawHexKey64.length !== 64 || !/^[0-9a-fA-F]{64}$/.test(rawHexKey64)) {
      throw new Error('SQLCipher Raw Hex Key must be exactly 64 hexadecimal characters');
    }
    this.dbPath = dbPath;
    this.rawHexKey64 = rawHexKey64.toUpperCase();
    this.atRestEncryptionNotice =
      `[RUBE-STOCK-POS][Security Notice] Live SQLite DB (${dbPath}) uses built-in node:sqlite (plaintext on disk; PRAGMA key is ignored). ` +
      `Automated shift/USB backups are AES-256-GCM encrypted (RUBE-ENC-V1). Protect OS folder permissions/BitLocker accordingly.`;
    if (dbPath !== ':memory:' && process.env.RUBE_SILENCE_DB_ENCRYPTION_NOTICE !== '1') {
      console.warn(this.atRestEncryptionNotice);
    }

    // 1. Open Dedicated Single-Writer Connection
    this.writerConn = new DatabaseSync(dbPath);
    this.configureConnectionPragmas(this.writerConn, rawHexKey64, false);

    // 2. Run 5-Step FK-Safe Initial Migration on Writer before opening Readers
    this.runInitialSchemaMigrationIfNeeded();

    // 2b. Ensure additive Cloud Companion, Staff Scanner (0003) & Construction Materials extension tables exist without mutating locked v3.1 DDL or schema_migrations
    CloudOutboxStore.ensureTablesOnWriter(this.writerConn);
    ConstructionSchemaExtension.ensureTablesOnWriter(this.writerConn);
    const migration0003Path = resolve(
      dirname(fileURLToPath(import.meta.url)),
      '../../migrations/0003_cloud_outbox_and_staff_scanner.sql'
    );
    if (existsSync(migration0003Path)) {
      this.writerConn.exec(readFileSync(migration0003Path, 'utf8'));
    }
    const hasArSlipLocks = this.writerConn
      .prepare(
        `SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name = 'ar_active_slip_locks'`
      )
      .get() as { cnt?: number } | undefined;
    if (!hasArSlipLocks?.cnt) {
      const migration0004Path = resolve(
        dirname(fileURLToPath(import.meta.url)),
        '../../migrations/0004_ar_active_slip_locks.sql'
      );
      if (existsSync(migration0004Path)) {
        this.writerConn.exec('PRAGMA foreign_keys = OFF;');
        try {
          this.writerConn.exec('BEGIN IMMEDIATE;');
          this.writerConn.exec(readFileSync(migration0004Path, 'utf8'));
          this.writerConn.exec('COMMIT;');
        } catch (err) {
          try {
            this.writerConn.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        } finally {
          this.writerConn.exec('PRAGMA foreign_keys = ON;');
        }
      }
    }

    // 3. Open 4–8 Concurrent Reader Connections (`query_only = ON`)
    // For `:memory:`, avoid spinning up empty isolated in-memory databases; route reads through writerConn safely.
    if (dbPath !== ':memory:') {
      const clampedReaders = Math.max(4, Math.min(8, readerPoolSize));
      for (let i = 0; i < clampedReaders; i++) {
        const reader = new DatabaseSync(dbPath);
        this.configureConnectionPragmas(reader, rawHexKey64, true);
        this.readerConns.push(reader);
      }
    }
  
    // Instantiate cohesive domain repositories (Stage R3)
    this.inventoryDomain = new InventoryPoTransferDomain(this);
    this.bomKdsDomain = new BomKdsDomain(this);
    this.salesShiftDomain = new SalesShiftDomain(this);
    this.reportsDomain = new ReportsDomain(this);
    this.securityDomain = new SecuritySettingsDomain(this);
    this.catalogDomain = new CatalogModifiersDomain(this);
    this.heldBillsDomain = new HeldBillsDomain(this);
    this.qrGuestDomain = new QrGuestDomain(this);
    this.constructionCatalogDomain = new ConstructionCatalogCustomerDomain(this);
    this.constructionDocsArDomain = new ConstructionDocsArDomain(this);
  }

  private configureConnectionPragmas(
    conn: DatabaseSync,
    rawHexKey64: string,
    queryOnly: boolean
  ): void {
    conn.exec(`
      PRAGMA key = "x'${rawHexKey64}'";
      PRAGMA cipher_page_size = 4096;
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA wal_autocheckpoint = 1000;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
      PRAGMA query_only = ${queryOnly ? 'ON' : 'OFF'};
    `);
  }

  private runInitialSchemaMigrationIfNeeded(): void {
    const existingTable = this.writerConn
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='schema_migrations'")
      .get() as { name?: string } | undefined;

    if (existingTable?.name === 'schema_migrations') {
      return;
    }

    const sqlPath = resolve(
      import.meta.dirname ?? resolve('packages/core-engine/src/runtime'),
      '../../migrations/0001_initial_v3_1_schema.sql'
    );
    const sqlContent = readFileSync(sqlPath, 'utf8').replace(/\r\n/g, '\n');
    const checksum = createHash('sha256').update(sqlContent).digest('hex');
    const startMs = Date.now();

    // Strip connection-level PRAGMA statements (journal_mode, synchronous, foreign_keys)
    // because SQLite prohibits changing safety level (PRAGMA synchronous/journal_mode) inside a transaction.
    const transactionalDdl = sqlContent.replace(/^\s*PRAGMA\s+[^;]+;\s*$/gim, '');

    // Step 2: Disable Foreign Keys OUTSIDE transaction
    this.writerConn.exec('PRAGMA foreign_keys = OFF;');

    try {
      // Step 3: Execute Transactional DDL & Foreign Key Check
      this.writerConn.exec('BEGIN EXCLUSIVE TRANSACTION;');
      this.writerConn.exec(transactionalDdl);

      const fkViolations = this.writerConn.prepare('PRAGMA foreign_key_check;').all();
      if (fkViolations.length > 0) {
        throw new Error(`Foreign key check failed during migration: ${JSON.stringify(fkViolations)}`);
      }

      const elapsedMs = Date.now() - startMs;
      this.writerConn
        .prepare(
          'INSERT INTO schema_migrations (version, name, checksum, execution_ms) VALUES (?, ?, ?, ?)'
        )
        .run(1, '0001_initial_v3_1_schema.sql', checksum, elapsedMs);

      this.writerConn.exec('COMMIT;');
    } catch (err) {
      this.writerConn.exec('ROLLBACK;');
      throw err;
    } finally {
      // Step 4: Re-enable Foreign Keys
      this.writerConn.exec('PRAGMA foreign_keys = ON;');
    }
  }

  /** @internal */ public enqueueWriterTask<T>(fn: () => T): Promise<T> {
    if (this.closing || this.closed) {
      return Promise.reject(new Error('HTTP 503 SqliteReadWritePoolEngine is closing; write rejected'));
    }
    const nextTask = this.writerQueue.then(() => {
      if (this.closed) {
        throw new Error('HTTP 503 SqliteReadWritePoolEngine is closed; write rejected');
      }
      return fn();
    });
    // Keep queue alive even if a task throws
    this.writerQueue = nextTask.catch(() => undefined);
    return nextTask;
  }

  public executeWriteImmediate<T>(fn: (writer: DatabaseSync) => T): Promise<T> {
    return this.enqueueWriterTask(() => {
      this.writerConn.exec('BEGIN IMMEDIATE TRANSACTION;');
      try {
        const result = fn(this.writerConn);
        this.writerConn.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          this.writerConn.exec('ROLLBACK;');
        } catch {
          // ignore rollback error if already rolled back by RAISE(ABORT)
        }
        throw err;
      }
    });
  }

  public executeRead<T>(fn: (reader: DatabaseSync) => T): T {
    if (this.dbPath === ':memory:') {
      return fn(this.writerConn);
    }
    const reader = this.readerConns[this.nextReaderIndex % this.readerConns.length]!;
    this.nextReaderIndex = (this.nextReaderIndex + 1) % this.readerConns.length;
    return fn(reader);
  }

  public getReaderConnectionForTest(index: number = 0): DatabaseSync {
    if (this.readerConns.length === 0) {
      return this.writerConn;
    }
    return this.readerConns[index % this.readerConns.length]!;
  }

  public close(): void {
    if (this.closed) return;
    this.closing = true;
    this.closed = true;
    for (const r of this.readerConns) {
      try {
        r.close();
      } catch {
        // ignore if already closed
      }
    }
    try {
      this.writerConn.close();
    } catch {
      // ignore if already closed
    }
  }

  /**
   * BUG-19: Gracefully rejects new writes, drains all in-flight serialized `writerQueue` tasks,
   * checkpoints WAL safely, and closes reader + writer connections without throwing `database is not open`.
   */
  public async closeAsync(): Promise<void> {
    if (this.closed) return;
    this.closing = true;
    try {
      await this.writerQueue;
    } catch {
      // ignore settled task rejections
    }
    if (this.closed) return;
    try {
      if (this.dbPath !== ':memory:') {
        this.writerConn.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      }
    } catch {
      // best-effort checkpoint
    }
    this.close();
  }

  private static readonly USB_BACKUP_MAGIC = Buffer.from('RUBE-ENC-V1\n', 'utf8');

  private static readonly USB_BACKUP_AAD = Buffer.from('RUBE-USB-BACKUP-AES256GCM-V3.1', 'utf8');

  public static encryptUsbBackupPayload(plainDbBytes: Buffer, rawHexKey64: string): Buffer {
    const key32 = Buffer.from(rawHexKey64, 'hex');
    if (key32.byteLength !== 32) {
      throw new Error('SQLCipher Raw Hex Key must decode to 32 bytes for AES-256-GCM backup');
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key32, iv);
    cipher.setAAD(SqliteReadWritePoolEngine.USB_BACKUP_AAD);
    const ciphertext = Buffer.concat([cipher.update(plainDbBytes), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return Buffer.concat([SqliteReadWritePoolEngine.USB_BACKUP_MAGIC, iv, authTag, ciphertext]);
  }

  public static decryptUsbBackupPayload(
    encryptedBytes: Buffer,
    rawHexKey64: string = DEV_SQLCIPHER_RAW_HEX_KEY_64
  ): Buffer {
    if (
      encryptedBytes.byteLength < 40 ||
      !encryptedBytes.subarray(0, 12).equals(SqliteReadWritePoolEngine.USB_BACKUP_MAGIC)
    ) {
      throw new Error('Invalid or corrupted RUBE-ENC-V1 USB backup envelope');
    }
    const key32 = Buffer.from(rawHexKey64, 'hex');
    if (key32.byteLength !== 32) {
      throw new Error('Decryption key must be 64 hexadecimal characters (256 bits)');
    }
    const iv = encryptedBytes.subarray(12, 24);
    const authTag = encryptedBytes.subarray(24, 40);
    const ciphertext = encryptedBytes.subarray(40);
    const decipher = createDecipheriv('aes-256-gcm', key32, iv);
    decipher.setAAD(SqliteReadWritePoolEngine.USB_BACKUP_AAD);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  }

  public readonly MAX_HELD_BILLS_PER_OUTLET = 100;

  // --------------------------------------------------------------------------
  // Domain Repository Delegations (100% backward-compatible public API surface)
  // --------------------------------------------------------------------------
  public seedDefaultWarehouseAndCatalog(outletId: string = 'OUTLET-HQ'): Promise<void> {
    return this.securityDomain.seedDefaultWarehouseAndCatalog(outletId);
  }

  /** @internal cross-domain */ public readDeletedVariantIdSet(db: DatabaseSync): Set<string> {
    return this.catalogDomain.readDeletedVariantIdSet(db);
  }

  public listInventoryCatalog(outletId: string = 'OUTLET-HQ'): ItemVariantDto[] {
    return this.catalogDomain.listInventoryCatalog(outletId);
  }

  public previewPurchaseOrderCosting(input: CreatePurchaseOrderInput): PoReceivePreviewLine[] {
    return this.inventoryDomain.previewPurchaseOrderCosting(input);
  }

  public receivePurchaseOrderWithLandedCosts(input: CreatePurchaseOrderInput): Promise<PoReceiveResult> {
    return this.inventoryDomain.receivePurchaseOrderWithLandedCosts(input);
  }

  public upsertBomComponentEdge(edge: BomEdgeDto): Promise<void> {
    return this.bomKdsDomain.upsertBomComponentEdge(edge);
  }

  public executeProductionBuildBatch(params: {
    outletId: string;
    compositeVariantId: string;
    buildQtyMilli: MilliUnit;
    performedByUserId: string;
  }): Promise<ProductionBuildResult> {
    return this.bomKdsDomain.executeProductionBuildBatch(params);
  }

  public recordStockDelta(params: {
    outletId: string;
    variantId: string;
    transactionType: 'SALE_DIRECT' | 'SALE_BOM' | 'SALE_MODIFIER' | 'ADJUSTMENT';
    quantityDeltaMilli: MilliUnit;
    referenceType: string;
    referenceId: string;
    performedByUserId: string;
  }): Promise<{ stockBeforeMilli: MilliUnit; stockAfterMilli: MilliUnit; unitCostMicroBaht: MicroBaht }> {
    return this.inventoryDomain.recordStockDelta(params);
  }

  public verifyLedgerConservationInvariant(outletId: string = 'OUTLET-HQ'): {
    valid: boolean;
    checkedVariantsCount: number;
    mismatches: Array<{ variantId: string; ledgerSumMilli: number; levelStockMilli: number }>;
  } {
    return this.inventoryDomain.verifyLedgerConservationInvariant(outletId);
  }

  public listBomEdges(): BomEdgeDto[] {
    return this.bomKdsDomain.listBomEdges();
  }

  public listModifiers(): ModifierDto[] {
    return this.catalogDomain.listModifiers();
  }

  public computeLiveRecipePreview(outletId: string, compositeVariantId: string, qtyMilli: MilliUnit = 1_000, selectedModifierIds: readonly string[] = []) {
    return this.bomKdsDomain.computeLiveRecipePreview(outletId, compositeVariantId, qtyMilli, selectedModifierIds);
  }

  /** @internal cross-domain */ public insertOpenPosShiftOnDb(db: DatabaseSync, input: OpenPosShiftInput): PosShiftDto {
    return this.salesShiftDomain.insertOpenPosShiftOnDb(db, input);
  }

  public openPosShift(input: OpenPosShiftInput): Promise<PosShiftDto> {
    return this.salesShiftDomain.openPosShift(input);
  }

  public getShiftById(shiftId: string): PosShiftDto | null {
    return this.salesShiftDomain.getShiftById(shiftId);
  }

  public getActiveShift(outletId = 'OUTLET-HQ', terminalId = 'POS-TERM-01'): PosShiftDto | null {
    return this.salesShiftDomain.getActiveShift(outletId, terminalId);
  }

  public recordCashDrawerMovement(input: RecordCashDrawerMovementInput): Promise<CashDrawerMovementRecord> {
    return this.salesShiftDomain.recordCashDrawerMovement(input);
  }

  public closePosShiftBlindDrop(input: ClosePosShiftBlindDropInput): Promise<PosShiftDto> {
    return this.salesShiftDomain.closePosShiftBlindDrop(input);
  }

  public checkoutSalesOrder(request: CheckoutOrderRequest): Promise<CheckoutOrderResult> {
    return this.salesShiftDomain.checkoutSalesOrder(request);
  }

  public voidSalesOrder(input: VoidSalesOrderInput): Promise<VoidSalesOrderResult> {
    return this.salesShiftDomain.voidSalesOrder(input);
  }

  public registerOutlet(input: {
    id: string;
    code: string;
    name: string;
    isWarehouse?: boolean;
  }): Promise<void> {
    return this.inventoryDomain.registerOutlet(input);
  }

  public dispatchTransferOrder(input: DispatchTransferOrderInput): Promise<TransferOrderDispatchResult> {
    return this.inventoryDomain.dispatchTransferOrder(input);
  }

  public receiveTransferOrder(input: ReceiveTransferOrderInput): Promise<TransferOrderReceiveResult> {
    return this.inventoryDomain.receiveTransferOrder(input);
  }

  public executePhysicalInventoryCount(input: ExecuteInventoryCountInput): Promise<InventoryCountResult> {
    return this.inventoryDomain.executePhysicalInventoryCount(input);
  }

  public getMissedKitchenOrders(outletId = 'OUTLET-HQ', station = 'BAR', lastAckedKdsSeq = 0): KitchenOrderTicketDto[] {
    return this.bomKdsDomain.getMissedKitchenOrders(outletId, station, lastAckedKdsSeq);
  }

  public acknowledgeAndAdvanceKdsOrder(input: {
    terminalId: string;
    kitchenOrderId: string;
    newStatus: 'PREPARING' | 'READY' | 'SERVED';
    ackedSequenceId: number;
  }): Promise<{ kitchenOrderId: string; newStatus: string; lastAckedKdsSeq: number }> {
    return this.bomKdsDomain.acknowledgeAndAdvanceKdsOrder(input);
  }

  public triggerEmergencyUpsWalCheckpoint(terminalId = 'POS-TERM-01'): Promise<{ walCheckpointed: true; auditLogId: number }> {
    return this.securityDomain.triggerEmergencyUpsWalCheckpoint(terminalId);
  }

  public exportEncryptedUsbBackupWithRingBuffer(usbBackupDir: string, shiftNumber: string): Promise<{
    writtenBackupPath: string;
    evictedOldestBackupPath: string | null;
    retainedBackupsCount: number;
    cleanedOrphanedPartFilesCount: number;
  }> {
    return this.securityDomain.exportEncryptedUsbBackupWithRingBuffer(usbBackupDir, shiftNumber);
  }

  public computeProtectedConfigHmacHex(key: string, value: string): string {
    return this.securityDomain.computeProtectedConfigHmacHex(key, value);
  }

  /** @internal cross-domain */ public upsertProtectedStoreConfigOnDb(db: DatabaseSync, input: {
      key: string;
      value: string;
      hmacSignatureHex: string;
      updatedByUserId: string;
      terminalId?: string;
    }): { key: string; value: string; hmacSignatureHex: string; auditLogId: number } {
    return this.securityDomain.upsertProtectedStoreConfigOnDb(db, input);
  }

  public setProtectedStoreConfig(input: {
    key: string;
    value: string;
    updatedByUserId: string;
    terminalId?: string;
  }): Promise<{ key: string; value: string; hmacSignatureHex: string; auditLogId: number }> {
    return this.securityDomain.setProtectedStoreConfig(input);
  }

  public getVerifiedProtectedStoreConfig(key: string): string | null {
    return this.securityDomain.getVerifiedProtectedStoreConfig(key);
  }

  public setBusinessProfileMode(profile: BusinessProfile, updatedByUserId = 'USR-OWNER-01'): Promise<{ profile: BusinessProfile; hmacSignatureHex: string; auditLogId: number }> {
    return this.securityDomain.setBusinessProfileMode(profile, updatedByUserId);
  }

  public getVerifiedBusinessProfileMode(): BusinessProfile {
    return this.securityDomain.getVerifiedBusinessProfileMode();
  }

  public executeFiveStepSchemaUpgrade(input: SchemaUpgradeInput): Promise<SchemaUpgradeResult> {
    return this.securityDomain.executeFiveStepSchemaUpgrade(input);
  }

  /** @internal cross-domain */ public saveClosedShiftZReportSnapshotOnDb(db: DatabaseSync, shiftId: string, actorUserId: string): ShiftZReportDto {
    return this.reportsDomain.saveClosedShiftZReportSnapshotOnDb(db, shiftId, actorUserId);
  }

  public generateShiftZReport(shiftId: string): ShiftZReportDto {
    return this.reportsDomain.generateShiftZReport(shiftId);
  }

  public generateAbbSalesTaxReport(outletId = 'OUTLET-HQ', dateRange?: ReportDateRangeFilter): AbbSalesTaxReportDto {
    return this.reportsDomain.generateAbbSalesTaxReport(outletId, dateRange);
  }

  public generateInventoryValuationReport(outletId = 'OUTLET-HQ'): InventoryValuationReportDto {
    return this.reportsDomain.generateInventoryValuationReport(outletId);
  }

  public generateMenuGrossMarginAndCogsReport(outletId = 'OUTLET-HQ', dateRange?: ReportDateRangeFilter): MenuGrossMarginReportDto {
    return this.reportsDomain.generateMenuGrossMarginAndCogsReport(outletId, dateRange);
  }

  public generateArAgingReport(outletId = 'OUTLET-HQ', asOfLocalDate?: string): ArAgingReportDto {
    return this.reportsDomain.generateArAgingReport(outletId, asOfLocalDate);
  }

  public hashStaffPin(rawPin: string): string {
    return this.securityDomain.hashStaffPin(rawPin);
  }

  public listStaffUsers(): StaffUserDto[] {
    return this.securityDomain.listStaffUsers();
  }

  public authenticateStaffByPin(input: {
    pin: string;
    userId?: string | undefined;
    terminalId?: string | undefined;
  }): Promise<StaffUserDto> {
    return this.securityDomain.authenticateStaffByPin(input);
  }

  public upsertStaffUser(input: {
    id?: string | undefined;
    username: string;
    displayName: string;
    role: UserRole;
    pin?: string | undefined;
    active?: boolean | undefined;
    actorUserId?: string | undefined;
  }): Promise<StaffUserDto> {
    return this.securityDomain.upsertStaffUser(input);
  }

  /** @internal cross-domain */ public readRawStoreConfigOnDb(db: DatabaseSync, key: string): string | null {
    return this.securityDomain.readRawStoreConfigOnDb(db, key);
  }

  /** @internal cross-domain */ public getFiscalConfigOnDb(db: DatabaseSync): FiscalConfigDto {
    return this.securityDomain.getFiscalConfigOnDb(db);
  }

  public getFiscalConfig(): FiscalConfigDto {
    return this.securityDomain.getFiscalConfig();
  }

  public updateUiLocale(input: {
    uiLocale: LocaleCode;
    receiptLocale?: LocaleCode | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<FiscalConfigDto> {
    return this.securityDomain.updateUiLocale(input);
  }

  public updateFiscalConfig(input: {
    countryCode?: CountryCode | undefined;
    currencyCode?: CurrencyCode | undefined;
    uiLocale?: LocaleCode | undefined;
    receiptLocale?: LocaleCode | undefined;
    vatRateBps?: BasisPoints | undefined;
    defaultTaxMode?: TaxMode | undefined;
    cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
    scalePriceEmbeddedMultiplier?: number | undefined;
    storeAddress?: string | undefined;
    laoQrStaticTemplate?: string | undefined;
    laoQrVerificationPolicy?: LaoQrVerificationPolicy | undefined;
    fxRates?: Partial<FxRatesConfigDto> | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<FiscalConfigDto> {
    return this.securityDomain.updateFiscalConfig(input);
  }

  public getStoreIdentitySettings(outletId = 'OUTLET-HQ'): StoreIdentitySettingsDto {
    return this.securityDomain.getStoreIdentitySettings(outletId);
  }

  public updateStoreIdentitySettings(input: {
    outletId?: string | undefined;
    storeName: string;
    storeAddress?: string | undefined;
    taxId: string;
    branchCode: string;
    rdPosRegNo: string;
    promptPayId: string;
    countryCode?: CountryCode | undefined;
    uiLocale?: LocaleCode | undefined;
    receiptLocale?: LocaleCode | undefined;
    vatRateBps?: BasisPoints | undefined;
    defaultTaxMode?: TaxMode | undefined;
    cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
    scalePriceEmbeddedMultiplier?: number | undefined;
    laoQrStaticTemplate?: string | undefined;
    laoQrVerificationPolicy?: LaoQrVerificationPolicy | undefined;
    fxRates?: Partial<FxRatesConfigDto> | undefined;
    updatedByUserId?: string | undefined;
  }): Promise<StoreIdentitySettingsDto> {
    return this.securityDomain.updateStoreIdentitySettings(input);
  }

  public listOutlets(): OutletDto[] {
    return this.catalogDomain.listOutlets();
  }

  public listCategories(): CategoryDto[] {
    return this.catalogDomain.listCategories();
  }

  public upsertCategory(input: {
    id?: string | undefined;
    name: string;
    displayColor?: string | undefined;
    kitchenStation?: string | undefined;
    sortOrder?: number | undefined;
  }): Promise<CategoryDto> {
    return this.catalogDomain.upsertCategory(input);
  }

  public deleteCategory(categoryId: string): Promise<{ deletedCategoryId: string }> {
    return this.catalogDomain.deleteCategory(categoryId);
  }

  public listSuppliers(): SupplierDto[] {
    return this.catalogDomain.listSuppliers();
  }

  public upsertSupplier(input: {
    id?: string | undefined;
    code: string;
    name: string;
    taxId?: string | null | undefined;
    phone?: string | null | undefined;
  }): Promise<SupplierDto> {
    return this.catalogDomain.upsertSupplier(input);
  }

  /** @internal cross-domain */ public resolveItemModifierGroupIdsOnDb(db: DatabaseSync, itemId: string, bindingsMap?: Map<string, string[]>, explicitSet?: Set<string>): string[] | undefined {
    return this.catalogDomain.resolveItemModifierGroupIdsOnDb(db, itemId, bindingsMap, explicitSet);
  }

  public listCatalogVariantsDetailed(outletId = 'OUTLET-HQ'): CatalogVariantDetailDto[] {
    return this.catalogDomain.listCatalogVariantsDetailed(outletId);
  }

  public upsertCatalogVariant(input: UpsertCatalogVariantInput): Promise<CatalogVariantDetailDto> {
    return this.catalogDomain.upsertCatalogVariant(input);
  }

  public deleteCatalogVariant(variantId: string, performedByUserId = 'USR-OWNER-01'): Promise<{ variantId: string; mode: 'HARD_DELETED' | 'ARCHIVED_SAFE' }> {
    return this.catalogDomain.deleteCatalogVariant(variantId, performedByUserId);
  }

  public deleteBomComponentEdge(compositeVariantId: string, componentVariantId: string): Promise<void> {
    return this.bomKdsDomain.deleteBomComponentEdge(compositeVariantId, componentVariantId);
  }

  public listModifierGroupsWithModifiers(): ModifierGroupWithItemsDto[] {
    return this.catalogDomain.listModifierGroupsWithModifiers();
  }

  public listKitchenOrdersAllStations(outletId = 'OUTLET-HQ', includeServed = false): KitchenOrderTicketDto[] {
    return this.bomKdsDomain.listKitchenOrdersAllStations(outletId, includeServed);
  }

  public listShiftsHistory(outletId = 'OUTLET-HQ', limit = 20): PosShiftDto[] {
    return this.salesShiftDomain.listShiftsHistory(outletId, limit);
  }

  public listCashDrawerMovements(shiftId: string): Array<
    CashDrawerMovementRecord & { createdAt: string; performedByName: string }
  > {
    return this.salesShiftDomain.listCashDrawerMovements(shiftId);
  }

  public listRecentSalesOrders(outletId = 'OUTLET-HQ', limit = 40): SalesOrderHistoryDto[] {
    return this.salesShiftDomain.listRecentSalesOrders(outletId, limit);
  }

  public listInventoryTransactions(outletId = 'OUTLET-HQ', limit = 80, variantId?: string | undefined): InventoryLedgerEntryDto[] {
    return this.inventoryDomain.listInventoryTransactions(outletId, limit, variantId);
  }

  public listPurchaseOrdersHistory(outletId = 'OUTLET-HQ', limit = 30): PurchaseOrderHistoryDto[] {
    return this.inventoryDomain.listPurchaseOrdersHistory(outletId, limit);
  }

  public listTransferOrdersHistory(limit = 30): TransferOrderHistoryDto[] {
    return this.inventoryDomain.listTransferOrdersHistory(limit);
  }

  public listSecurityAuditLogs(limit = 50): SecurityAuditLogEntryDto[] {
    return this.securityDomain.listSecurityAuditLogs(limit);
  }

  public upsertModifierGroup(input: {
    id?: string | undefined;
    name: string;
    selectionType: 'SINGLE' | 'MULTIPLE';
    minSelections?: number | undefined;
    maxSelections?: number | undefined;
  }): Promise<ModifierGroupWithItemsDto> {
    return this.catalogDomain.upsertModifierGroup(input);
  }

  public deleteModifierGroup(groupId: string): Promise<void> {
    return this.catalogDomain.deleteModifierGroup(groupId);
  }

  public upsertModifierItem(input: {
    id?: string | undefined;
    modifierGroupId: string;
    name: string;
    priceDeltaSatang: Satang;
    modifierMode: 'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS';
    componentVariantId?: string | null | undefined;
    quantityDeltaMilli?: MilliUnit | undefined;
    targetComponentRole?: ComponentRole | null | undefined;
    scaleBasisPoints?: BasisPoints | undefined;
    sortOrder?: number | undefined;
  }): Promise<ModifierDto> {
    return this.catalogDomain.upsertModifierItem(input);
  }

  public deleteModifierItem(modifierId: string): Promise<void> {
    return this.catalogDomain.deleteModifierItem(modifierId);
  }

  public isSystemOnboarded(): boolean {
    return this.securityDomain.isSystemOnboarded();
  }

  public initializeFirstRunOnboarding(input: FirstRunOnboardingInput): Promise<{
    ownerUser: StaffUserDto;
    activeShift: PosShiftDto;
    storeSettings: StoreIdentitySettingsDto;
  }> {
    return this.securityDomain.initializeFirstRunOnboarding(input);
  }

  public getQrOrderingConfig(): QrOrderingConfigDto {
    return this.qrGuestDomain.getQrOrderingConfig();
  }

  public updateQrOrderingConfig(input: Partial<QrOrderingConfigDto> & { updatedByUserId?: string | undefined }): Promise<QrOrderingConfigDto> {
    return this.qrGuestDomain.updateQrOrderingConfig(input);
  }

  public openTableQrSession(input: {
    outletId?: string | undefined;
    tableLabel: string;
    openedByName?: string | undefined;
    baseUrl?: string | undefined;
    actorUserId?: string | undefined;
  }): Promise<TableQrSessionDto> {
    return this.qrGuestDomain.openTableQrSession(input);
  }

  public listTableQrSessions(outletId = 'OUTLET-HQ', baseUrl?: string | undefined): TableQrSessionDto[] {
    return this.qrGuestDomain.listTableQrSessions(outletId, baseUrl);
  }

  public revokeTableQrSession(input: {
    outletId?: string | undefined;
    tableLabel: string;
    actorUserId?: string | undefined;
  }): Promise<{ revoked: boolean; tableLabel: string }> {
    return this.qrGuestDomain.revokeTableQrSession(input);
  }

  public verifyTableQrToken(outletId: string, tableLabel: string, rawToken: string): { valid: boolean; expired: boolean; sessionNonce: string | null } {
    return this.qrGuestDomain.verifyTableQrToken(outletId, tableLabel, rawToken);
  }

  /** @internal cross-domain */ public readGuestOrdersOnDb(db: DatabaseSync, outletId: string): GuestOrderRecordDto[] {
    return this.qrGuestDomain.readGuestOrdersOnDb(db, outletId);
  }

  /** @internal cross-domain */ public writeGuestOrdersOnDb(db: DatabaseSync, outletId: string, orders: GuestOrderRecordDto[], actorUserId: string): void {
    return this.qrGuestDomain.writeGuestOrdersOnDb(db, outletId, orders, actorUserId);
  }

  /** @internal cross-domain */ public readHeldBillsOnDb(db: DatabaseSync, outletId: string): HeldBillRecordDto[] {
    return this.heldBillsDomain.readHeldBillsOnDb(db, outletId);
  }

  /** @internal cross-domain */ public assertNewHeldBillCapacity(currentCount: number): void {
    return this.heldBillsDomain.assertNewHeldBillCapacity(currentCount);
  }

  /** @internal cross-domain */ public writeHeldBillsOnDb(db: DatabaseSync, outletId: string, bills: HeldBillRecordDto[], actorUserId: string): void {
    return this.heldBillsDomain.writeHeldBillsOnDb(db, outletId, bills, actorUserId);
  }

  /** @internal cross-domain */ public normalizeHeldCartLine(raw: Partial<HeldBillCartLineDto> | Record<string, unknown>, billId: string, lockAll: boolean, preserveShrinkFrom?: HeldBillCartLineDto | null): HeldBillCartLineDto {
    return this.heldBillsDomain.normalizeHeldCartLine(raw, billId, lockAll, preserveShrinkFrom);
  }

  /** @internal cross-domain */ public findHeldBillLineDeficits(committedCart: ReadonlyArray<HeldBillCartLineDto>, incomingLines: ReadonlyArray<{
      variantId: string;
      quantityMilli: number;
      unitPriceSatang: number;
      overrideLineTotalSatang?: number | undefined;
      selectedModifierIds?: readonly string[] | undefined;
      heldLineLocked?: boolean | undefined;
      lockedMinQtyMilli?: number | undefined;
      itemName?: string | undefined;
    }>): string[] {
    return this.heldBillsDomain.findHeldBillLineDeficits(committedCart, incomingLines);
  }

  /** @internal cross-domain */ public isHeldBillKitchenDispatched(bill: HeldBillRecordDto): boolean {
    return this.heldBillsDomain.isHeldBillKitchenDispatched(bill);
  }

  /** @internal cross-domain */ public computeHeldBillLineTotalSatang(item: HeldBillCartLineDto, modPriceMap: ReadonlyMap<string, number>): Satang {
    return this.heldBillsDomain.computeHeldBillLineTotalSatang(item, modPriceMap);
  }

  /** @internal cross-domain */ public computeHeldBillDiscountBreakdownOnDb(db: DatabaseSync, cart: ReadonlyArray<HeldBillCartLineDto>, discountMode?: 'BAHT' | 'PERCENT' | undefined, discountInput?: string | undefined): { subtotalSatang: Satang; discountSatang: Satang } {
    return this.heldBillsDomain.computeHeldBillDiscountBreakdownOnDb(db, cart, discountMode, discountInput);
  }

  /** @internal cross-domain */ public computeHeldBillTotalSatangOnDb(db: DatabaseSync, cart: ReadonlyArray<HeldBillCartLineDto>, taxMode: TaxMode, discountMode?: 'BAHT' | 'PERCENT' | undefined, discountInput?: string | undefined): Satang {
    return this.heldBillsDomain.computeHeldBillTotalSatangOnDb(db, cart, taxMode, discountMode, discountInput);
  }

  public listHeldBills(outletId = 'OUTLET-HQ'): HeldBillRecordDto[] {
    return this.heldBillsDomain.listHeldBills(outletId);
  }

  public upsertHeldBill(input: {
    outletId?: string | undefined;
    actorUserId?: string | undefined;
    bill: Record<string, unknown>;
    claimToken?: string | undefined;
    keepClaim?: boolean | undefined;
    authorizedByManagerId?: string | undefined;
    enforceCashierDiscountPolicy?: boolean | undefined;
    voidReason?: string | undefined;
  }): Promise<HeldBillRecordDto[]> {
    return this.heldBillsDomain.upsertHeldBill(input);
  }

  public claimHeldBill(input: {
    outletId?: string | undefined;
    id: string;
    claimToken?: string | undefined;
    claimedByUserId?: string | undefined;
    claimedByName?: string | undefined;
    forceTakeover?: boolean | undefined;
  }): Promise<{ heldBill: HeldBillRecordDto; heldBills: HeldBillRecordDto[] }> {
    return this.heldBillsDomain.claimHeldBill(input);
  }

  public releaseHeldBillClaim(input: {
    outletId?: string | undefined;
    id: string;
    claimToken?: string | undefined;
    actorUserId?: string | undefined;
    force?: boolean | undefined;
  }): Promise<HeldBillRecordDto[]> {
    return this.heldBillsDomain.releaseHeldBillClaim(input);
  }

  public voidHeldBill(input: {
    outletId?: string | undefined;
    id: string;
    voidedByUserId: string;
    voidReason: string;
  }): Promise<{
    voidedBillId: string;
    heldBills: HeldBillRecordDto[];
    cancelledKdsOrderIds: string[];
  }> {
    return this.heldBillsDomain.voidHeldBill(input);
  }

  public voidHeldBillItem(input: {
    outletId?: string | undefined;
    id: string;
    expectedVersion?: number | undefined;
    targetCartKey: string;
    nextQuantityMilli: number;
    voidedByUserId: string;
    voidReason: string;
  }): Promise<{
    heldBill: HeldBillRecordDto | null;
    heldBills: HeldBillRecordDto[];
    billVoidedCompletely: boolean;
  }> {
    return this.heldBillsDomain.voidHeldBillItem(input);
  }

  public computeGuestMenuAvailabilityMap(outletId = 'OUTLET-HQ'): Record<string, boolean> {
    return this.qrGuestDomain.computeGuestMenuAvailabilityMap(outletId);
  }

  public submitGuestOrder(input: {
    outletId?: string | undefined;
    tableLabel: string;
    signedToken?: string | null | undefined;
    customerName?: string | undefined;
    customerNote?: string | undefined;
    clientSubmissionKey?: string | undefined;
    entryChannel?: GuestEntryChannel | undefined;
    lines: GuestOrderLineInputDto[];
  }): Promise<GuestOrderRecordDto> {
    return this.qrGuestDomain.submitGuestOrder(input);
  }

  public listGuestOrders(outletId = 'OUTLET-HQ'): GuestOrderRecordDto[] {
    return this.qrGuestDomain.listGuestOrders(outletId);
  }

  public getGuestOrderStatusById(outletId: string, guestOrderId: string, trackingToken?: string | undefined): GuestOrderRecordDto | null {
    return this.qrGuestDomain.getGuestOrderStatusById(outletId, guestOrderId, trackingToken);
  }

  public getGuestTableBillSummary(outletId: string, tableLabel: string, rawToken: string): GuestTableBillSummaryDto | null {
    return this.qrGuestDomain.getGuestTableBillSummary(outletId, tableLabel, rawToken);
  }

  public settleTableQrOrdersAndSessions(input: {
    outletId?: string | undefined;
    tableLabel: string;
    actorUserId?: string | undefined;
  }): Promise<{ revokedSession: boolean; settledOrdersCount: number }> {
    return this.qrGuestDomain.settleTableQrOrdersAndSessions(input);
  }

  public listGuestServiceCalls(outletId = 'OUTLET-HQ'): GuestServiceCallDto[] {
    return this.qrGuestDomain.listGuestServiceCalls(outletId);
  }

  public submitGuestServiceCall(input: {
    outletId?: string | undefined;
    tableLabel: string;
    signedToken?: string | null | undefined;
    callType: GuestServiceCallType;
    note?: string | undefined;
    entryChannel?: GuestEntryChannel | undefined;
  }): Promise<GuestServiceCallDto> {
    return this.qrGuestDomain.submitGuestServiceCall(input);
  }

  public acknowledgeGuestServiceCall(input: {
    outletId?: string | undefined;
    callId: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<GuestServiceCallDto> {
    return this.qrGuestDomain.acknowledgeGuestServiceCall(input);
  }

  public acceptGuestOrderToHeldBillAndKds(input: {
    outletId?: string | undefined;
    guestOrderId: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<{ order: GuestOrderRecordDto; heldBillId: string; kdsSequenceIds: number[] }> {
    return this.qrGuestDomain.acceptGuestOrderToHeldBillAndKds(input);
  }

  public rejectGuestOrder(input: {
    outletId?: string | undefined;
    guestOrderId: string;
    reason: string;
    actorUserId?: string | undefined;
    actorDisplayName?: string | undefined;
  }): Promise<GuestOrderRecordDto> {
    return this.qrGuestDomain.rejectGuestOrder(input);
  }

  // --------------------------------------------------------------------------
  // Construction Materials Mode (`CONSTRUCTION`) Delegators
  // --------------------------------------------------------------------------
  public listVariantConstructionSpecs() {
    return this.constructionCatalogDomain.listVariantConstructionSpecs();
  }

  public upsertVariantConstructionSpec(
    input: Parameters<ConstructionCatalogCustomerDomain['upsertVariantConstructionSpec']>[0]
  ) {
    return this.constructionCatalogDomain.upsertVariantConstructionSpec(input);
  }

  public listVariantUomPacks(variantId?: string, includeInactive = false) {
    return this.constructionCatalogDomain.listVariantUomPacks(variantId, includeInactive);
  }

  public findUomPackByBarcode(barcode: string) {
    return this.constructionCatalogDomain.findUomPackByBarcode(barcode);
  }

  public upsertVariantUomPack(
    input: Parameters<ConstructionCatalogCustomerDomain['upsertVariantUomPack']>[0]
  ) {
    return this.constructionCatalogDomain.upsertVariantUomPack(input);
  }

  public deleteVariantUomPack(packId: string) {
    return this.constructionCatalogDomain.deleteVariantUomPack(packId);
  }

  public listVariantPriceTiers(variantId?: string) {
    return this.constructionCatalogDomain.listVariantPriceTiers(variantId);
  }

  public upsertVariantPriceTier(
    input: Parameters<ConstructionCatalogCustomerDomain['upsertVariantPriceTier']>[0]
  ) {
    return this.constructionCatalogDomain.upsertVariantPriceTier(input);
  }

  public deleteVariantPriceTier(tierRuleId: string) {
    return this.constructionCatalogDomain.deleteVariantPriceTier(tierRuleId);
  }

  public executeBulkPriceUpdate(
    input: Parameters<ConstructionCatalogCustomerDomain['executeBulkPriceUpdate']>[0]
  ) {
    return this.constructionCatalogDomain.executeBulkPriceUpdate(input);
  }

  public listCustomers(search?: string, includeInactive = false) {
    return this.constructionCatalogDomain.listCustomers(search, includeInactive);
  }

  public upsertCustomer(input: Parameters<ConstructionCatalogCustomerDomain['upsertCustomer']>[0]) {
    return this.constructionCatalogDomain.upsertCustomer(input);
  }

  public listCustomerProjects(customerId?: string, includeInactive = false) {
    return this.constructionCatalogDomain.listCustomerProjects(customerId, includeInactive);
  }

  public upsertCustomerProject(
    input: Parameters<ConstructionCatalogCustomerDomain['upsertCustomerProject']>[0]
  ) {
    return this.constructionCatalogDomain.upsertCustomerProject(input);
  }

  public getCustomerArSummary(customerId: string) {
    return this.constructionCatalogDomain.getCustomerArSummary(customerId);
  }

  public estimateMaterialQuantity(
    params: Parameters<ConstructionCatalogCustomerDomain['estimateMaterialQuantity']>[0]
  ) {
    return this.constructionCatalogDomain.estimateMaterialQuantity(params);
  }

  public searchSerialLotOrTintHistory(outletId = 'OUTLET-HQ', query = '', limit = 50) {
    return this.constructionCatalogDomain.searchSerialLotOrTintHistory(outletId, query, limit);
  }

  public listPendingCustomerPickupsByVariant(outletId = 'OUTLET-HQ') {
    return this.constructionCatalogDomain.listPendingCustomerPickupsByVariant(outletId);
  }

  public listQuotations(outletId = 'OUTLET-HQ', limit = 50) {
    return this.constructionDocsArDomain.listQuotations(outletId, limit);
  }

  public getQuotationById(quotationId: string) {
    return this.constructionDocsArDomain.getQuotationById(quotationId);
  }

  public upsertQuotation(input: Parameters<ConstructionDocsArDomain['upsertQuotation']>[0]) {
    return this.constructionDocsArDomain.upsertQuotation(input);
  }

  public updateQuotationStatus(
    quotationId: string,
    status: Parameters<ConstructionDocsArDomain['updateQuotationStatus']>[1],
    outletId?: string
  ) {
    return this.constructionDocsArDomain.updateQuotationStatus(quotationId, status, outletId);
  }

  public listOrderRemainingDeliveries(outletId = 'OUTLET-HQ', salesOrderId?: string) {
    return this.constructionDocsArDomain.listOrderRemainingDeliveries(outletId, salesOrderId);
  }

  public listDeliveryOrders(outletId = 'OUTLET-HQ', salesOrderId?: string, limit = 50) {
    return this.constructionDocsArDomain.listDeliveryOrders(outletId, salesOrderId, limit);
  }

  public getDeliveryOrderById(deliveryOrderId: string) {
    return this.constructionDocsArDomain.getDeliveryOrderById(deliveryOrderId);
  }

  public createPartialDelivery(
    input: Parameters<ConstructionDocsArDomain['createPartialDelivery']>[0]
  ) {
    return this.constructionDocsArDomain.createPartialDelivery(input);
  }

  public updateDeliveryOrderStatus(
    input: Parameters<ConstructionDocsArDomain['updateDeliveryOrderStatus']>[0]
  ) {
    return this.constructionDocsArDomain.updateDeliveryOrderStatus(input);
  }

  public listArInvoices(params?: Parameters<ConstructionDocsArDomain['listArInvoices']>[0]) {
    return this.constructionDocsArDomain.listArInvoices(params);
  }

  public listArPayments(outletId = 'OUTLET-HQ', customerId?: string, limit = 50) {
    return this.constructionDocsArDomain.listArPayments(outletId, customerId, limit);
  }

  public recordArPayment(input: Parameters<ConstructionDocsArDomain['recordArPayment']>[0]) {
    return this.constructionDocsArDomain.recordArPayment(input);
  }

  public reverseArPayment(input: Parameters<ConstructionDocsArDomain['reverseArPayment']>[0]) {
    return this.constructionDocsArDomain.reverseArPayment(input);
  }

  public listArBillingStatements(outletId = 'OUTLET-HQ', customerId?: string, limit = 50) {
    return this.constructionDocsArDomain.listArBillingStatements(outletId, customerId, limit);
  }

  public createArBillingStatement(
    input: Parameters<ConstructionDocsArDomain['createArBillingStatement']>[0]
  ) {
    return this.constructionDocsArDomain.createArBillingStatement(input);
  }

  public listSalesReturns(outletId = 'OUTLET-HQ', salesOrderId?: string, limit = 50) {
    return this.constructionDocsArDomain.listSalesReturns(outletId, salesOrderId, limit);
  }

  public getSalesReturnById(salesReturnId: string) {
    return this.constructionDocsArDomain.getSalesReturnById(salesReturnId);
  }

  public createPartialSalesReturn(
    input: Parameters<ConstructionDocsArDomain['createPartialSalesReturn']>[0]
  ) {
    return this.constructionDocsArDomain.createPartialSalesReturn(input);
  }

  public reverseSalesReturn(input: Parameters<ConstructionDocsArDomain['reverseSalesReturn']>[0]) {
    return this.constructionDocsArDomain.reverseSalesReturn(input);
  }
}
