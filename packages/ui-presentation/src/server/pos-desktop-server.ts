/**
 * RUBE-STOCK-POS v3.1 Interactive Full-Stack POS & Warehouse Desktop/Web Application Server
 *
 * Supports:
 * - Production Clean-Start Mode (`requireFirstRunWizard: true`) + Dual-KEK `.recovery-kit` generation
 * - Real Thermal Printer Hardware Dispatch (`LAN TCP :9100`, `Windows Raw USB winspool.drv`, & `203-DPI HTML5 Canvas Raster`)
 * - Split-Tender Payments (`CASH` + `PROMPTPAY_QR` + `CARD`), Modifier Groups CRUD, Catalog CRUD, PIN Auth & Full WMS
 */

import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractHttpStatusCodeFromErrorMessage } from './http-error-status.ts';
import { tryServeOfflineFontAsset } from './offline-font-assets.ts';
import { localizeServerMessage, resolveRequestLocale } from './server-error-i18n.ts';
import {
  DEV_SQLCIPHER_RAW_HEX_KEY_64,
  SqliteReadWritePoolEngine,
  type AbbSalesTaxReportDto,
  type InventoryValuationReportDto,
  type MenuGrossMarginReportDto,
  type ShiftZReportDto,
  type StaffUserDto,
} from '../../../core-engine/src/runtime/sqlite-engine.ts';
import { LanClusterCoordinator } from '../../../cluster-gateway/src/lan-cluster-coordinator.ts';
import { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import {
  ThermalPrinterSpoolerQueue,
  type PrinterHardwareConfig,
} from '../../../hal-drivers/src/printer/mod.ts';
import { UpsPowerHidMonitor } from '../../../hal-drivers/src/ups/mod.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  formatMilliUnitsToQtyString,
  roundDivBigInt,
  SCALE_MILLI,
  type TaxMode,
} from '../../../shared-contracts/src/fixed-point.ts';
import {
  computeConstructionFinancialTotals,
  type CheckoutConstructionMetaInput,
  type CustomerPriceTier,
} from '../../../shared-contracts/src/construction.ts';
import {
  computeOrderFinancialTotals,
  formatMoney,
  getDefaultOpeningCashSatangForCountry,
} from '../../../shared-contracts/src/currency.ts';
import type { UserRole } from '../../../shared-contracts/src/ipc-commands.ts';
import {
  normalizeBarcodeLabelConfig,
  type BarcodeLabelPrinterConfigDto,
} from '../../../shared-contracts/src/barcode-printing.ts';
import { GuestQrOrderingServer } from './guest-qr-server.ts';
import { StaffMobileScannerServer } from './staff-scanner-server.ts';
import { StaffScannerStore } from './staff-scanner-store.ts';
import { CloudOutboxStore } from '../../../core-engine/src/runtime/cloud-outbox-store.ts';
import { AutoUpdateService } from './auto-update-service.ts';
import { CloudEventHookPublisher } from './cloud-event-hooks.ts';
import { CloudSyncWorker } from './cloud-sync-worker.ts';
import { PosTerminalViewController } from '../views/pos-terminal/PosTerminalView.ts';
import { resolveProfileFeatureFlags } from '../profiles/profile-config.ts';
import { FinancialAndBackupReportViewController } from '../views/reports/FinancialAndBackupReportView.ts';
import { SystemSecurityAndProfileViewController } from '../views/settings/SystemSecurityAndProfileView.ts';
import {
  formatAbbReportForUi,
  formatMarginReportForUi,
  formatValuationReportForUi,
  formatZReportForUi,
  ServerMediaStorageHelper,
  ServerUsbBackupHelper,
  type DiscoveredStorageDriveDto,
  type UsbBackupConfigStatusDto,
} from './server-media-usb-helpers.ts';
import type {
  HttpRouteRequestContext,
  ServerRouteContext,
} from './server-route-context.ts';
import { tryHandleCatalogAndKdsRoutes } from './routes/catalog-kds-routes.ts';
import { tryHandleConstructionRoutes } from './routes/construction-routes.ts';
import { tryHandleOnboardingAndBootstrapRoutes } from './routes/onboarding-bootstrap-routes.ts';
import { tryHandlePosCheckoutAndHeldRoutes } from './routes/pos-checkout-routes.ts';
import { tryHandlePrinterAndAuthRoutes } from './routes/printer-auth-routes.ts';
import { tryHandleQrCloudAndUpdateRoutes } from './routes/qr-cloud-update-routes.ts';
import { tryHandleStaffScannerRoutes } from './routes/staff-scanner-routes.ts';
import { tryHandleShiftReportsAndSettingsRoutes } from './routes/shift-reports-settings-routes.ts';
import { tryHandleWarehouseAndBarcodeRoutes } from './routes/warehouse-barcode-routes.ts';

export type { DiscoveredStorageDriveDto, UsbBackupConfigStatusDto };

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

const DEFAULT_PRINTER_CONFIG: PrinterHardwareConfig = {
  mode: 'SIMULATED_MEMORY',
  tcpHost: '192.168.1.200',
  tcpPort: 9100,
  windowsPrinterName: '',
  paperWidthMm: 80,
  autoKickDrawerOnCash: true,
};

export interface RubePosInteractiveServerOptions {
  dbPath: string;
  usbBackupDir?: string | undefined;
  /**
   * Optional logical POS terminal identifier (defaults to `'POS-TERM-01'`).
   * Requests may also override per-terminal context via `X-Rube-Terminal-Id` or body/query `terminalId`.
   */
  terminalId?: string | undefined;
  /**
   * When true (used in real production launches via `npm start` / Tauri desktop),
   * an empty database boots into the First-Run Setup Wizard instead of auto-seeding demo products.
   * Defaults to `false` so existing automated E2E suites remain 100% compatible.
   */
  requireFirstRunWizard?: boolean | undefined;
  /**
   * When true (enabled automatically in `scripts/start-pos-app.ts` / Desktop shell),
   * every `/api/*` endpoint requires a verified HMAC Bearer session token and enforces server-side RBAC.
   */
  enforceApiSessionAuth?: boolean | undefined;
  /**
   * Lockout duration in milliseconds after 5 consecutive failed PIN attempts (defaults to 30,000 ms).
   */
  pinLockoutDurationMs?: number | undefined;
  /**
   * Optional per-IP rate limit (orders/minute) for the isolated Guest LAN Server (default 10).
   */
  guestQrRateLimitPerMinute?: number | undefined;
  /**
   * Optional sliding-window duration (ms) for Guest LAN rate limiting (default 60,000 ms).
   */
  guestQrRateLimitWindowMs?: number | undefined;
  /**
   * Optional clock provider for deterministic rate-limiter tests.
   */
  guestQrNowProvider?: (() => number) | undefined;
  /**
   * Optional Cloud Companion / Auto-Update overrides for deterministic E2E & local emulator tests.
   */
  cloudFetchFn?: typeof fetch | undefined;
  cloudAllowLocalLoopback?: boolean | undefined;
  cloudMachineDpapiSecret?: string | undefined;
  cloudNowProvider?: (() => number) | undefined;
  cloudDailySummaryThrottleMs?: number | undefined;
  autoUpdatePublicKeyPem?: string | undefined;
  autoUpdateCurrentVersion?: string | undefined;
  autoUpdateSpawnInstallerFn?:
    | ((installerPath: string, args: string[]) => Promise<void> | void)
    | undefined;
  staffScannerFetchFn?: typeof fetch | undefined;
}

export class RubePosInteractiveAppServer {
  public readonly engine: SqliteReadWritePoolEngine;
  public readonly clusterCoordinator: LanClusterCoordinator;
  public readonly ipc: LocalIpcBridge;
  public readonly guestQrServer: GuestQrOrderingServer;
  public readonly staffScannerStore: StaffScannerStore;
  public readonly staffScannerServer: StaffMobileScannerServer;
  public readonly posController: PosTerminalViewController;
  public readonly reportsController: FinancialAndBackupReportViewController;
  public readonly securityController: SystemSecurityAndProfileViewController;
  public readonly printerSpooler: ThermalPrinterSpoolerQueue;
  public readonly upsMonitor: UpsPowerHidMonitor;
  public readonly cloudOutboxStore: CloudOutboxStore;
  public readonly cloudSyncWorker: CloudSyncWorker;
  public readonly cloudEventPublisher: CloudEventHookPublisher;
  public readonly autoUpdateService: AutoUpdateService;

  private readonly dbPath: string;
  private readonly defaultUsbBackupDir: string;
  private readonly productImagesDir: string;
  private readonly keystoreManifestPath: string;
  private readonly mediaHelper: ServerMediaStorageHelper;
  private readonly usbBackupHelper: ServerUsbBackupHelper;
  private readonly requireFirstRunWizard: boolean;
  private readonly enforceApiSessionAuth: boolean;
  private readonly pinLockoutDurationMs: number;
  private forceWizardPreview = false;

  private cachedSessionHmacSecret: string | null = null;
  private sessionHmacSecretPersisted = false;
  private persistSecretPromise: Promise<void> | null = null;
  private readonly fallbackProcessSessionSecret = randomBytes(32).toString('hex');
  /** Maps revoked token nonce -> token expiration timestamp (ms) so pruning never resurrects unexpired tokens (NEW-07) */
  private readonly revokedTokenNonces = new Map<string, number>();
  private readonly pinFailTrackers = new Map<
    string,
    { count: number; firstFailedAtMs: number; lockedUntilMs: number }
  >();
  private pinAuthQueue: Promise<unknown> = Promise.resolve();
  private onboardingQueue: Promise<unknown> = Promise.resolve();
  private hardwarePrintQueue: Promise<unknown> = Promise.resolve();
  private seedingPromise: Promise<void> | null = null;
  private readonly openingShiftByOutlet = new Map<string, Promise<void>>();
  private engineClosed = false;

  private readonly usedSlipHashes = new Set<string>();
  private shiftSequenceCounter = 1;
  private poSequenceCounter = 1;
  private transferSequenceCounter = 1;
  private countSequenceCounter = 1;
  private checkoutSequenceCounter = 1;
  private seeded = false;
  private server: http.Server | null = null;

  constructor(options: RubePosInteractiveServerOptions) {
    this.dbPath = options.dbPath;
    this.requireFirstRunWizard = options.requireFirstRunWizard === true;
    // R3-L03: Fail-closed default (`enforceApiSessionAuth = true`) outside automated `node --test` suites
    const isNodeTestProcess =
      process.execArgv.includes('--test') ||
      process.argv.some((arg) => arg.endsWith('.test.ts') || arg.endsWith('.test.mjs'));
    this.enforceApiSessionAuth =
      options.enforceApiSessionAuth !== undefined
        ? options.enforceApiSessionAuth === true
        : !isNodeTestProcess;
    this.pinLockoutDurationMs = Math.max(50, Number(options.pinLockoutDurationMs ?? 30_000));
    fs.mkdirSync(path.dirname(options.dbPath), { recursive: true });
    this.defaultUsbBackupDir =
      options.usbBackupDir ?? path.join(path.dirname(options.dbPath), 'usb-backups');
    this.productImagesDir = path.join(path.dirname(options.dbPath), 'product-images');
    this.keystoreManifestPath = path.join(path.dirname(options.dbPath), 'keystore.manifest.json');
    fs.mkdirSync(this.defaultUsbBackupDir, { recursive: true });
    fs.mkdirSync(this.productImagesDir, { recursive: true });

    this.engine = new SqliteReadWritePoolEngine(
      options.dbPath,
      DEV_SQLCIPHER_RAW_HEX_KEY_64,
      4
    );
    const defaultTerminalId = this.sanitizeTerminalId(options.terminalId) ?? 'POS-TERM-01';
    this.clusterCoordinator = new LanClusterCoordinator({
      engine: this.engine,
      outletId: 'OUTLET-HQ',
      terminalId: defaultTerminalId,
    });
    this.ipc = new LocalIpcBridge(this.engine, this.clusterCoordinator);
    this.mediaHelper = new ServerMediaStorageHelper({
      engine: this.engine,
      ipc: this.ipc,
      productImagesDir: this.productImagesDir,
    });
    this.usbBackupHelper = new ServerUsbBackupHelper({
      engine: this.engine,
      ipc: this.ipc,
      defaultUsbBackupDir: this.defaultUsbBackupDir,
    });
    this.guestQrServer = new GuestQrOrderingServer({
      ipc: this.ipc,
      outletId: 'OUTLET-HQ',
      productImagesDir: this.productImagesDir,
      getProductImagesMap: () => this.getProductImagesMap(),
      isWriteLockedByLowBattery: () => this.upsMonitor.isWriteLockedByLowBattery(),
      ...(options.guestQrRateLimitPerMinute !== undefined
        ? { rateLimitMaxOrdersPerMinute: options.guestQrRateLimitPerMinute }
        : {}),
      ...(options.guestQrRateLimitWindowMs !== undefined
        ? { rateLimitWindowMs: options.guestQrRateLimitWindowMs }
        : {}),
      ...(options.guestQrNowProvider !== undefined
        ? { nowProvider: options.guestQrNowProvider }
        : {}),
    });
    this.staffScannerStore = new StaffScannerStore({
      stateDir: path.dirname(options.dbPath),
      fetchFn: options.staffScannerFetchFn,
    });
    this.staffScannerServer = new StaffMobileScannerServer({
      ipc: this.ipc,
      store: this.staffScannerStore,
      outletId: 'OUTLET-HQ',
      productImagesDir: this.productImagesDir,
      tlsCertFilePath: path.join(path.dirname(options.dbPath), 'staff-scanner-tls.json'),
      getProductImagesMap: () => this.getProductImagesMap(),
      isWriteLockedByLowBattery: () => this.upsMonitor.isWriteLockedByLowBattery(),
    });
    this.posController = new PosTerminalViewController(this.ipc, 'OUTLET-HQ', defaultTerminalId);
    this.reportsController = new FinancialAndBackupReportViewController(this.ipc);
    this.securityController = new SystemSecurityAndProfileViewController(this.ipc);
    this.printerSpooler = new ThermalPrinterSpoolerQueue();
    this.upsMonitor = new UpsPowerHidMonitor({
      onTriggerEmergencyWalCheckpoint: async () => {
        await this.ipc.triggerEmergencyUpsWalCheckpoint(this.clusterCoordinator.getTerminalId());
      },
      onStateChanged: (newState, event) => {
        if (this.cloudEventPublisher) {
          void this.cloudEventPublisher
            .onUpsStateChanged({
              outletId: 'OUTLET-HQ',
              protectionState: newState,
              event,
            })
            .catch(() => {});
        }
      },
    });
    this.cloudOutboxStore = new CloudOutboxStore(this.engine, {
      machineDpapiSecret: options.cloudMachineDpapiSecret,
      dbPathHint: options.dbPath,
    });
    this.cloudSyncWorker = new CloudSyncWorker({
      store: this.cloudOutboxStore,
      isWriteLockedByLowBattery: () => this.upsMonitor.isWriteLockedByLowBattery(),
      fetchFn: options.cloudFetchFn,
      allowLocalLoopbackApi: options.cloudAllowLocalLoopback,
      nowProvider: options.cloudNowProvider,
    });
    this.cloudEventPublisher = new CloudEventHookPublisher({
      engine: this.engine,
      ipc: this.ipc,
      store: this.cloudOutboxStore,
      worker: this.cloudSyncWorker,
      getTerminalId: () => this.clusterCoordinator.getTerminalId(),
      nowProvider: options.cloudNowProvider,
      dailySummaryThrottleMs: options.cloudDailySummaryThrottleMs,
    });
    this.autoUpdateService = new AutoUpdateService({
      store: this.cloudOutboxStore,
      updatesTempDir: path.join(path.dirname(options.dbPath), 'pending-updates'),
      createPreUpdateBackupFn: async (backupLabel: string) => {
        const res = await this.executeResilientBackupForLabel(backupLabel);
        return res.usbBackup.writtenBackupPath;
      },
      currentVersion: options.autoUpdateCurrentVersion,
      trustedPublicKeyPem: options.autoUpdatePublicKeyPem,
      fetchFn: options.cloudFetchFn,
      allowLocalLoopback: options.cloudAllowLocalLoopback,
      spawnInstallerFn: options.autoUpdateSpawnInstallerFn,
    });

    try {
      const shiftRows = this.engine.executeRead((db) => {
        return db.prepare('SELECT shift_number AS docNo FROM pos_shifts').all() as Array<{
          docNo?: unknown;
        }>;
      });
      this.shiftSequenceCounter = this.computeNextSequenceCounter(
        shiftRows.map((r) => String(r.docNo ?? '')),
        'SHF-LIVE-'
      );

      const poRows = this.engine.executeRead((db) => {
        return db.prepare('SELECT po_number AS docNo FROM purchase_orders').all() as Array<{
          docNo?: unknown;
        }>;
      });
      this.poSequenceCounter = this.computeNextSequenceCounter(
        poRows.map((r) => String(r.docNo ?? '')),
        'PO-LIVE-'
      );

      const trRows = this.engine.executeRead((db) => {
        return db.prepare('SELECT transfer_number AS docNo FROM transfer_orders').all() as Array<{
          docNo?: unknown;
        }>;
      });
      this.transferSequenceCounter = this.computeNextSequenceCounter(
        trRows.map((r) => String(r.docNo ?? '')),
        'TRF-'
      );

      const cntRows = this.engine.executeRead((db) => {
        return db.prepare('SELECT count_number AS docNo FROM inventory_counts').all() as Array<{
          docNo?: unknown;
        }>;
      });
      this.countSequenceCounter = this.computeNextSequenceCounter(
        cntRows.map((r) => String(r.docNo ?? '')),
        'CNT-'
      );

      const slipRows = this.engine.executeRead((db) => {
        const payRows = db
          .prepare(
            `SELECT slip_trans_ref_hash AS h FROM payment_transactions WHERE slip_trans_ref_hash IS NOT NULL`
          )
          .all() as Array<{ h: string }>;
        let arRows: Array<{ h: string }> = [];
        try {
          arRows = db
            .prepare(
              `SELECT slip_trans_ref_hash AS h FROM ar_payment_legs WHERE slip_trans_ref_hash IS NOT NULL`
            )
            .all() as Array<{ h: string }>;
        } catch {
          arRows = [];
        }
        return [...payRows, ...arRows];
      });
      for (const r of slipRows) {
        if (r.h) this.usedSlipHashes.add(r.h);
      }
      const secRow = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'api_session_hmac_secret'`)
          .get() as { value?: string } | undefined;
      });
      if (secRow?.value) {
        this.cachedSessionHmacSecret = secRow.value;
        this.sessionHmacSecretPersisted = true;
      }
    } catch {
      // schema might be uninitialized
    }
  }

  private computeNextSequenceCounter(docNumbers: ReadonlyArray<string>, prefix: string): number {
    let maxSuffix = 0;
    for (const raw of docNumbers) {
      if (!raw.startsWith(prefix)) continue;
      const match = /(\d+)$/.exec(raw);
      if (match?.[1]) {
        const parsed = Number(match[1]);
        if (Number.isSafeInteger(parsed) && parsed > maxSuffix) {
          maxSuffix = parsed;
        }
      }
    }
    return Math.max(docNumbers.length + 1, maxSuffix + 1, 1);
  }

  private async executeWithUniqueDocRetry<T>(
    uniqueColumnHint: string,
    attemptFn: () => Promise<T>
  ): Promise<T> {
    for (let attempt = 0; attempt < 100; attempt++) {
      try {
        return await attemptFn();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if ((msg.includes('UNIQUE') || msg.includes(uniqueColumnHint)) && attempt < 99) {
          continue;
        }
        throw err;
      }
    }
    throw new Error(`Exceeded max sequence retry attempts (${uniqueColumnHint})`);
  }

  private enqueueSerialized<T>(
    getHead: () => Promise<unknown>,
    setHead: (next: Promise<unknown>) => void,
    fn: () => Promise<T>
  ): Promise<T> {
    const prev = getHead().catch(() => {});
    const current = prev.then(() => fn());
    setHead(current.catch(() => {}));
    return current;
  }

  private enqueuePinAuth<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueueSerialized(
      () => this.pinAuthQueue,
      (next) => {
        this.pinAuthQueue = next;
      },
      fn
    );
  }

  private enqueueOnboarding<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueueSerialized(
      () => this.onboardingQueue,
      (next) => {
        this.onboardingQueue = next;
      },
      fn
    );
  }

  private enqueueHardwarePrint<T>(fn: () => Promise<T>): Promise<T> {
    return this.enqueueSerialized(
      () => this.hardwarePrintQueue,
      (next) => {
        this.hardwarePrintQueue = next;
      },
      fn
    );
  }

  private getOrCreateSessionHmacSecret(): string {
    if (this.cachedSessionHmacSecret) {
      return this.cachedSessionHmacSecret;
    }
    try {
      const row = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'api_session_hmac_secret'`)
          .get() as { value?: string } | undefined;
      });
      if (row?.value) {
        this.cachedSessionHmacSecret = row.value;
        this.sessionHmacSecretPersisted = true;
        return row.value;
      }
    } catch {
      // ignore read failure
    }
    this.cachedSessionHmacSecret = this.fallbackProcessSessionSecret;
    return this.cachedSessionHmacSecret;
  }

  private async ensureSessionHmacSecretPersisted(): Promise<void> {
    if (this.sessionHmacSecretPersisted && this.cachedSessionHmacSecret) {
      return;
    }
    if (this.persistSecretPromise) {
      return this.persistSecretPromise;
    }
    this.persistSecretPromise = (async () => {
      try {
        const existing = this.engine.executeRead((db) => {
          return db
            .prepare(`SELECT value FROM store_config WHERE key = 'api_session_hmac_secret'`)
            .get() as { value?: string } | undefined;
        });
        if (existing?.value) {
          this.cachedSessionHmacSecret = existing.value;
          this.sessionHmacSecretPersisted = true;
          return;
        }
      } catch {
        this.cachedSessionHmacSecret =
          this.cachedSessionHmacSecret ?? this.fallbackProcessSessionSecret;
        return;
      }

      const candidate = this.cachedSessionHmacSecret ?? this.fallbackProcessSessionSecret;
      try {
        await this.engine.executeWriteImmediate((db) => {
          db.prepare(
            `INSERT OR IGNORE INTO store_config (key, value, is_protected, updated_by)
             VALUES ('api_session_hmac_secret', ?, 0, 'SYSTEM')`
          ).run(candidate);
        });
        const stored = this.engine.executeRead((db) => {
          return db
            .prepare(`SELECT value FROM store_config WHERE key = 'api_session_hmac_secret'`)
            .get() as { value?: string } | undefined;
        });
        this.cachedSessionHmacSecret = stored?.value ?? candidate;
        if (stored?.value) {
          this.sessionHmacSecretPersisted = true;
        }
      } catch {
        this.cachedSessionHmacSecret = candidate;
      }
    })();

    try {
      await this.persistSecretPromise;
    } finally {
      this.persistSecretPromise = null;
    }
  }

  private issueAuthToken(
    userId: string,
    purpose: 'SESSION' | 'OVERRIDE'
  ): { token: string; expiresAt: string } {
    const ttlMs = purpose === 'OVERRIDE' ? 3 * 60 * 1000 : 16 * 60 * 60 * 1000;
    const exp = Date.now() + ttlMs;
    const nonce = randomBytes(12).toString('hex');
    const payload = { uid: userId, purpose, exp, nonce };
    const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sigHex = createHmac('sha256', this.getOrCreateSessionHmacSecret())
      .update(payloadB64)
      .digest('hex');
    return {
      token: `${payloadB64}.${sigHex}`,
      expiresAt: new Date(exp).toISOString(),
    };
  }

  private sanitizeTerminalId(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length < 2 || trimmed.length > 64) return null;
    return /^[A-Za-z0-9._-]+$/.test(trimmed) ? trimmed : null;
  }

  private resolveTerminalId(
    req?: http.IncomingMessage,
    explicitTerminalId?: string | null
  ): string {
    const explicit = this.sanitizeTerminalId(explicitTerminalId);
    if (explicit) return explicit;
    if (req) {
      const headerRaw = req.headers['x-rube-terminal-id'];
      const headerVal = Array.isArray(headerRaw) ? headerRaw[0] : headerRaw;
      const fromHeader = this.sanitizeTerminalId(headerVal);
      if (fromHeader) return fromHeader;
    }
    return this.clusterCoordinator.getTerminalId();
  }

  private verifyAuthToken(rawToken: string, expectedPurpose: 'SESSION' | 'OVERRIDE'): StaffUserDto {
    // BUG-07: Override token failures return HTTP 403 (never HTTP 401) so the client never logs out an active cashier session!
    const statusPrefix =
      expectedPurpose === 'OVERRIDE' ? 'HTTP 403 Forbidden' : 'HTTP 401 Unauthorized';
    const tokenLabel = expectedPurpose === 'OVERRIDE' ? 'Override Token' : 'Session Token';
    const parts = rawToken.trim().split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(`${statusPrefix}: รูปแบบ ${tokenLabel} ไม่ถูกต้อง`);
    }
    const [payloadB64, providedSigHex] = parts;
    const expectedSigHex = createHmac('sha256', this.getOrCreateSessionHmacSecret())
      .update(payloadB64)
      .digest('hex');

    const providedBuf = Buffer.from(providedSigHex, 'hex');
    const expectedBuf = Buffer.from(expectedSigHex, 'hex');
    if (
      providedBuf.length === 0 ||
      providedBuf.length !== expectedBuf.length ||
      !timingSafeEqual(providedBuf, expectedBuf)
    ) {
      throw new Error(`${statusPrefix}: ลายเซ็น ${tokenLabel} ไม่ถูกต้อง`);
    }

    let parsed: { uid?: unknown; purpose?: unknown; exp?: unknown; nonce?: unknown };
    try {
      parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        uid?: unknown;
        purpose?: unknown;
        exp?: unknown;
        nonce?: unknown;
      };
    } catch {
      throw new Error(`${statusPrefix}: ไม่สามารถอ่าน ${tokenLabel} ได้`);
    }

    if (
      parsed.purpose !== expectedPurpose ||
      typeof parsed.uid !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.nonce !== 'string'
    ) {
      throw new Error(`${statusPrefix}: ข้อมูล ${tokenLabel} ไม่สมบูรณ์`);
    }
    if (Date.now() >= parsed.exp) {
      throw new Error(
        expectedPurpose === 'OVERRIDE'
          ? 'HTTP 403 Forbidden: รหัสอนุมัติผู้จัดการหมดอายุแล้ว กรุณากดรหัส PIN ผู้จัดการใหม่'
          : 'HTTP 401 Unauthorized: เซสชันหมดอายุแล้ว กรุณากดรหัส PIN ใหม่'
      );
    }
    if (this.revokedTokenNonces.has(parsed.nonce)) {
      throw new Error(`${statusPrefix}: เซสชันถูกออกจากระบบแล้ว`);
    }

    const activeUser = this.ipc
      .listStaffUsers()
      .find((u) => u.id === parsed.uid && u.active);
    if (!activeUser) {
      throw new Error(`${statusPrefix}: ไม่พบบัญชีพนักงานหรือบัญชีถูกระงับการใช้งาน`);
    }
    return activeUser;
  }

  private resolveRequestSessionUser(req: http.IncomingMessage): StaffUserDto | null {
    const authHeader = req.headers.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!raw || !raw.trim()) {
      return null;
    }
    const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
    if (!match?.[1]) {
      throw new Error('HTTP 401 Unauthorized: ต้องส่ง Bearer Token ในส่วนหัว Authorization');
    }
    return this.verifyAuthToken(match[1], 'SESSION');
  }

  private requireRole(
    sessionUser: StaffUserDto | null,
    allowedRoles: ReadonlyArray<UserRole>
  ): StaffUserDto | null {
    if (sessionUser === null) {
      if (this.enforceApiSessionAuth) {
        throw new Error('HTTP 401 Unauthorized: กรุณายืนยันรหัส PIN พนักงานก่อนทำรายการ');
      }
      return null;
    }
    if (!allowedRoles.includes(sessionUser.role)) {
      throw new Error(
        `HTTP 403 Forbidden: สิทธิ์การใช้งาน (${sessionUser.role}) ไม่ได้รับอนุญาตให้ทำรายการนี้`
      );
    }
    return sessionUser;
  }

  private revokeAuthTokenFromRequest(req: http.IncomingMessage): void {
    const authHeader = req.headers.authorization;
    const raw = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    if (!raw) return;
    const match = /^Bearer\s+(.+)$/i.exec(raw.trim());
    if (!match?.[1]) return;
    try {
      const payloadB64 = match[1].split('.')[0];
      if (!payloadB64) return;
      const parsed = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8')) as {
        nonce?: unknown;
        exp?: unknown;
      };
      if (typeof parsed.nonce === 'string' && parsed.nonce) {
        const now = Date.now();
        // NEW-07: Prune ONLY expired tokens instead of clearing unexpired revoked tokens!
        if (this.revokedTokenNonces.size >= 500) {
          for (const [n, expMs] of this.revokedTokenNonces.entries()) {
            if (expMs <= now) {
              this.revokedTokenNonces.delete(n);
            }
          }
        }
        const expMs =
          typeof parsed.exp === 'number' && Number.isFinite(parsed.exp)
            ? parsed.exp
            : now + 16 * 60 * 60 * 1000;
        if (expMs > now) {
          this.revokedTokenNonces.set(parsed.nonce, expMs);
        }
      }
    } catch {
      // ignore malformed token on logout
    }
  }

  private getPrinterConfig(): PrinterHardwareConfig {
    try {
      const row = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'printer_hardware_config'`)
          .get() as { value?: string } | undefined;
      });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as Partial<PrinterHardwareConfig>;
        return {
          mode: parsed.mode ?? DEFAULT_PRINTER_CONFIG.mode,
          tcpHost: parsed.tcpHost ?? DEFAULT_PRINTER_CONFIG.tcpHost,
          tcpPort: Number(parsed.tcpPort ?? DEFAULT_PRINTER_CONFIG.tcpPort),
          windowsPrinterName: parsed.windowsPrinterName ?? '',
          paperWidthMm: parsed.paperWidthMm === 58 ? 58 : 80,
          autoKickDrawerOnCash: parsed.autoKickDrawerOnCash !== false,
        };
      }
    } catch {
      // ignore fallback
    }
    return { ...DEFAULT_PRINTER_CONFIG };
  }

  private async savePrinterConfig(cfg: PrinterHardwareConfig): Promise<PrinterHardwareConfig> {
    const clean: PrinterHardwareConfig = {
      mode: cfg.mode,
      tcpHost: cfg.tcpHost.trim() || '192.168.1.200',
      tcpPort: Math.max(1, Math.min(65535, Number(cfg.tcpPort || 9100))),
      windowsPrinterName: cfg.windowsPrinterName.trim(),
      paperWidthMm: cfg.paperWidthMm === 58 ? 58 : 80,
      autoKickDrawerOnCash: cfg.autoKickDrawerOnCash !== false,
    };
    // NEW-07 #3: SSRF guard on receipt printer LAN_TCP_9100 target (matching saveBarcodeLabelConfig)
    if (clean.mode === 'LAN_TCP_9100') {
      this.validatePrinterTcpTarget(clean.tcpHost, clean.tcpPort);
    }
    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by)
         VALUES ('printer_hardware_config', ?, 0, 'USR-OWNER-01')
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ).run(JSON.stringify(clean));
    });
    return clean;
  }

  private getBarcodeLabelConfig(): BarcodeLabelPrinterConfigDto {
    try {
      const row = this.engine.executeRead((db) => {
        return db
          .prepare(`SELECT value FROM store_config WHERE key = 'barcode_label_config'`)
          .get() as { value?: string } | undefined;
      });
      if (row?.value) {
        const parsed = JSON.parse(row.value) as Partial<BarcodeLabelPrinterConfigDto>;
        return normalizeBarcodeLabelConfig(parsed);
      }
    } catch {
      // ignore fallback
    }
    return normalizeBarcodeLabelConfig(null);
  }

  private async saveBarcodeLabelConfig(
    cfg: Partial<BarcodeLabelPrinterConfigDto>,
    actorUserId = 'USR-OWNER-01'
  ): Promise<BarcodeLabelPrinterConfigDto> {
    const clean = normalizeBarcodeLabelConfig(cfg);
    if (clean.mode === 'TSPL_LAN_9100' || clean.mode === 'ZPL_LAN_9100') {
      this.validatePrinterTcpTarget(clean.tcpHost, clean.tcpPort);
    }
    await this.engine.executeWriteImmediate((db) => {
      db.prepare(
        `INSERT INTO store_config (key, value, is_protected, updated_by)
         VALUES ('barcode_label_config', ?, 0, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`
      ).run(JSON.stringify(clean), actorUserId);
    });
    return clean;
  }

  private validatePrinterTcpTarget(host: string, port: number): void {
    const cleanRaw = host.trim();
    if (!cleanRaw || /[\s\x00-\x1f]/.test(cleanRaw)) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target host '${host}': host must be a private RFC1918 LAN IPv4 address`
      );
    }
    const guestPort = this.guestQrServer.getRuntimeStatus().port;
    const staffPort = this.staffScannerServer.getRuntimeStatus().port;
    const staffCfgPort = this.staffScannerStore.getConfig().port;
    if (
      port === 4173 ||
      port === 4174 ||
      port === 4175 ||
      port === 4443 ||
      (guestPort > 0 && port === guestPort) ||
      (staffPort > 0 && port === staffPort) ||
      (staffCfgPort > 0 && port === staffCfgPort)
    ) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target port ${port}: reserved internal POS/Guest/Staff/Cluster port`
      );
    }
    const isStandardPrinterPort =
      (port >= 9100 && port <= 9109) || port === 515 || port === 631;
    if (!isStandardPrinterPort) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target port ${port}: only standard LAN printer ports (9100-9109, 515, 631) are allowed`
      );
    }

    const bare =
      cleanRaw.startsWith('[') && cleanRaw.endsWith(']')
        ? cleanRaw.slice(1, -1)
        : cleanRaw;
    const lower = bare.toLowerCase();
    if (
      lower === 'localhost' ||
      lower.endsWith('.localhost') ||
      lower === '::1' ||
      lower === '0.0.0.0'
    ) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target host '${host}': loopback and link-local hosts are not allowed`
      );
    }

    // Unwrap IPv4-mapped IPv6 (e.g. ::ffff:192.168.1.200) and require strict RFC1918 private IPv4
    const mappedV4 = lower.startsWith('::ffff:') ? lower.slice(7) : bare;
    const ipVer = net.isIP(mappedV4);
    if (ipVer === 4) {
      const octets = mappedV4.split('.').map((n) => Number.parseInt(n, 10));
      const isRfc1918 =
        octets.length === 4 &&
        (octets[0] === 10 ||
          (octets[0] === 172 && octets[1]! >= 16 && octets[1]! <= 31) ||
          (octets[0] === 192 && octets[1] === 168));
      if (!isRfc1918) {
        throw new Error(
          `HTTP 400 Invalid printer TCP target host '${host}': only RFC1918 private LAN IPv4 addresses (10/8, 172.16/12, 192.168/16) are permitted`
        );
      }
      return;
    }
    if (ipVer === 6 || net.isIP(bare) === 6) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target host '${host}': IPv6 targets are not allowed for LAN thermal printers`
      );
    }
    // Reject public/external hostnames; allow only single-label LAN hostnames or `.local` mDNS names
    if (lower.includes('.') && !lower.endsWith('.local')) {
      throw new Error(
        `HTTP 400 Invalid printer TCP target host '${host}': external DNS hostnames are blocked (SSRF protection); use a private LAN IPv4 or .local printer hostname`
      );
    }
  }

  private getHeldBillsForOutlet(outletId = 'OUTLET-HQ') {
    return this.ipc.listHeldBills(outletId);
  }

  private resolveManagerOverrideApprover(
    req: http.IncomingMessage,
    sessionUser: StaffUserDto | null,
    deniedMessage: string
  ): { enforced: boolean; approver: StaffUserDto | null } {
    const overrideHeader = req.headers['x-rube-override-token'];
    const overrideToken = Array.isArray(overrideHeader)
      ? overrideHeader[0]
      : overrideHeader;
    if (overrideToken && overrideToken.trim()) {
      const approver = this.verifyAuthToken(overrideToken.trim(), 'OVERRIDE');
      if (approver.role !== 'OWNER' && approver.role !== 'MANAGER') {
        throw new Error(
          'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น'
        );
      }
      return { enforced: true, approver };
    }
    if (sessionUser?.role === 'OWNER' || sessionUser?.role === 'MANAGER') {
      return { enforced: true, approver: sessionUser };
    }
    if (!this.enforceApiSessionAuth && sessionUser === null) {
      return { enforced: false, approver: null };
    }
    throw new Error(deniedMessage);
  }

  private resolveOptionalOverrideApprover(
    req: http.IncomingMessage,
    sessionUser: StaffUserDto | null
  ): { managerUserId?: string | undefined } {
    const overrideHeader = req.headers['x-rube-override-token'];
    const overrideToken = Array.isArray(overrideHeader)
      ? overrideHeader[0]
      : overrideHeader;
    if (overrideToken && overrideToken.trim()) {
      const approver = this.verifyAuthToken(overrideToken.trim(), 'OVERRIDE');
      if (approver.role !== 'OWNER' && approver.role !== 'MANAGER') {
        throw new Error(
          'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้น'
        );
      }
      return { managerUserId: approver.id };
    }
    if (sessionUser?.role === 'OWNER' || sessionUser?.role === 'MANAGER') {
      return { managerUserId: sessionUser.id };
    }
    if (!this.enforceApiSessionAuth && sessionUser === null) {
      return {};
    }
    return {};
  }

  private signStaffDraftImageToken(draftId: string): string {
    return createHmac('sha256', this.getOrCreateSessionHmacSecret())
      .update(`staff-draft-img:${draftId}`, 'utf8')
      .digest('hex')
      .slice(0, 32);
  }

  private verifyStaffDraftImageToken(draftId: string, sig: string): boolean {
    const cleanSig = String(sig ?? '').trim().toLowerCase();
    if (!draftId || !/^[0-9a-f]{32}$/.test(cleanSig)) return false;
    const expected = this.signStaffDraftImageToken(draftId);
    return timingSafeEqual(Buffer.from(cleanSig, 'utf8'), Buffer.from(expected, 'utf8'));
  }

  private getProductImagesMap(): Record<string, string> {
    return this.mediaHelper.getProductImagesMap();
  }

  private hydrateCatalogVariantImages<T extends { id: string }>(
    variants: T[]
  ): Array<T & { imageUrl: string | null }> {
    return this.mediaHelper.hydrateCatalogVariantImages(variants);
  }

  private async saveOrRemoveProductImage(
    variantId: string,
    dataUrl: string | null,
    actorUserId = 'USR-OWNER-01'
  ): Promise<string | null> {
    return this.mediaHelper.saveOrRemoveProductImage(variantId, dataUrl, actorUserId);
  }

  private async saveOrRemoveBrandAssetImage(
    kind: 'LOGO' | 'HERO',
    dataUrl: string | null,
    actorUserId = 'USR-OWNER-01'
  ) {
    return this.mediaHelper.saveOrRemoveBrandAssetImage(kind, dataUrl, actorUserId);
  }

  private async ensureSeededIfAppropriate(): Promise<void> {
    if (this.seeded) {
      return;
    }
    if (this.requireFirstRunWizard && !this.ipc.isSystemOnboarded()) {
      return;
    }
    if (this.seedingPromise) {
      return this.seedingPromise;
    }
    this.seedingPromise = (async () => {
      if (!this.seeded && !this.ipc.isSystemOnboarded()) {
        await this.engine.seedDefaultWarehouseAndCatalog('OUTLET-HQ');
      }
      if (this.ipc.isSystemOnboarded()) {
        const ownTerminalId = this.clusterCoordinator.getTerminalId();
        if (ownTerminalId !== 'POS-TERM-01') {
          await this.engine.executeWriteImmediate((db) => {
            const outlet = db
              .prepare(`SELECT id FROM outlets ORDER BY rowid ASC LIMIT 1`)
              .get() as { id?: string } | undefined;
            if (outlet?.id) {
              db.prepare(
                `INSERT OR IGNORE INTO pos_terminals (id, outlet_id, terminal_name, role, cluster_epoch)
                 VALUES (?, ?, ?, 'LEADER', 1)`
              ).run(ownTerminalId, outlet.id, `POS Terminal ${ownTerminalId}`);
            }
          });
        }
        this.seeded = true;
      }
    })();
    try {
      await this.seedingPromise;
    } finally {
      this.seedingPromise = null;
    }
  }

  private async ensureActiveShiftOpen(
    outletId = 'OUTLET-HQ',
    terminalId = this.clusterCoordinator.getTerminalId(),
    openerUserId?: string
  ): Promise<void> {
    if (this.requireFirstRunWizard && !this.ipc.isSystemOnboarded()) {
      return;
    }
    await this.ensureSeededIfAppropriate();
    if (!this.ipc.isSystemOnboarded()) {
      return;
    }
    const cleanTerminalId = this.sanitizeTerminalId(terminalId) ?? this.clusterCoordinator.getTerminalId();
    if (this.ipc.getActiveShift(outletId, cleanTerminalId)) {
      return;
    }
    const lockKey = `${outletId}::${cleanTerminalId}`;
    const inflight = this.openingShiftByOutlet.get(lockKey);
    if (inflight) {
      return inflight;
    }

    const openTask = (async () => {
      const active = this.ipc.getActiveShift(outletId, cleanTerminalId);
      if (active) {
        return;
      }
      const users = this.ipc.listStaffUsers();
      const openerId =
        (openerUserId && users.some((u) => u.id === openerUserId) ? openerUserId : undefined) ??
        users.find((u) => u.id === 'USR-CASHIER-01')?.id ??
        users[0]?.id ??
        'USR-OWNER-01';
      // BUG-09: Use country-appropriate default opening float (TH: ฿1,000 / LA: 500,000 ₭)
      const fiscal = this.ipc.getFiscalConfig();
      const defaultOpeningCash = getDefaultOpeningCashSatangForCountry(fiscal.countryCode);
      await this.executeWithUniqueDocRetry('shift_number', async () => {
        const shiftNo = `SHF-LIVE-${String(this.shiftSequenceCounter++).padStart(3, '0')}`;
        try {
          await this.ipc.openPosShift({
            outletId,
            terminalId: cleanTerminalId,
            shiftNumber: shiftNo,
            openedByUserId: openerId,
            openingCashSatang: defaultOpeningCash,
          });
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (msg.includes('already OPEN')) {
            return;
          }
          throw err;
        }
      });
    })();

    this.openingShiftByOutlet.set(lockKey, openTask);
    try {
      await openTask;
    } finally {
      this.openingShiftByOutlet.delete(lockKey);
    }
  }

  private getUsbBackupConfigStatus(runWriteProbe = false): UsbBackupConfigStatusDto {
    return this.usbBackupHelper.getUsbBackupConfigStatus(runWriteProbe);
  }

  private async saveUsbBackupConfig(params: {
    customBackupDir: string;
    mirrorToLocalFallback?: boolean | undefined;
    actorUserId?: string | undefined;
  }): Promise<UsbBackupConfigStatusDto> {
    return this.usbBackupHelper.saveUsbBackupConfig(params);
  }

  private async listWindowsStorageDrives(): Promise<DiscoveredStorageDriveDto[]> {
    return this.usbBackupHelper.listWindowsStorageDrives();
  }

  private async executeResilientBackupForLabel(shiftOrManualLabel: string) {
    return this.usbBackupHelper.executeResilientBackupForLabel(shiftOrManualLabel);
  }

  private listUsbBackupFiles(): Array<{ filename: string; sizeBytes: number; modifiedAt: string }> {
    return this.usbBackupHelper.listUsbBackupFiles();
  }

  private isValidOverrideLineTotalSatang(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
  }

  private computeCartTotals(
    lines: Array<{
      variantId: string;
      itemName?: string | undefined;
      unitName?: string | undefined;
      quantityMilli: number;
      unitPriceSatang: number;
      overrideLineTotalSatang?: number | undefined;
      selectedModifierIds?: string[] | undefined;
      uomPackId?: string | null | undefined;
      soldQtyMilli?: number | undefined;
      soldUnitPriceSatang?: number | undefined;
      cuttingFeeSatang?: number | undefined;
    }>,
    discountSatang: number,
    taxMode: TaxMode,
    options?: {
      applyCashRounding?: boolean | undefined;
      enforceCatalogPricing?: boolean | undefined;
      outletId?: string | undefined;
      constructionMeta?: CheckoutConstructionMetaInput | undefined;
    }
  ) {
    assertNonNegativeSafeInt(discountSatang, 'discountSatang');
    const outletId = options?.outletId ?? 'OUTLET-HQ';
    const fiscal = this.ipc.getFiscalConfig();
    const activeProfile = this.ipc.getVerifiedBusinessProfileMode();
    const isConstructionProfile = activeProfile === 'CONSTRUCTION';
    const modifiersMap = new Map(this.ipc.listModifiers().map((m) => [m.id, m]));
    const cMeta = isConstructionProfile ? options?.constructionMeta : undefined;
    const hasConstruction =
      isConstructionProfile &&
      (cMeta !== undefined ||
        lines.some(
          (l) =>
            Boolean(l.uomPackId) ||
            l.soldQtyMilli !== undefined ||
            l.soldUnitPriceSatang !== undefined ||
            (l.cuttingFeeSatang ?? 0) > 0
        ));
    const catalogById =
      options?.enforceCatalogPricing || hasConstruction
        ? new Map(this.ipc.getInventoryCatalog(outletId).map((v) => [v.id, v]))
        : null;

    let effectivePriceTier: CustomerPriceTier = cMeta?.requestedPriceTier ?? 'RETAIL';
    if (!cMeta?.requestedPriceTier && cMeta?.customerId?.trim()) {
      const cust = this.engine.executeRead((db) =>
        this.engine.constructionCatalogDomain.getCustomerByIdOnDb(db, cMeta.customerId!.trim())
      );
      if (cust) {
        effectivePriceTier = cust.priceTier;
      }
    }

    let subtotalSatang = 0;

    const formattedLines = lines.map((line) => {
      const catalogItem = catalogById?.get(line.variantId);
      let validatedOverride: number | undefined;
      if (line.overrideLineTotalSatang !== undefined) {
        validatedOverride = assertNonNegativeSafeInt(
          line.overrideLineTotalSatang,
          'lines[].overrideLineTotalSatang'
        );
      }
      const effectiveOverride =
        options?.enforceCatalogPricing && catalogItem && !catalogItem.isWeightedScale
          ? undefined
          : validatedOverride;

      const mods = (line.selectedModifierIds ?? [])
        .map((id) => modifiersMap.get(id))
        .filter((m): m is NonNullable<typeof m> => m !== undefined);
      const singleUnitModPriceSatang = mods.reduce((sum, m) => sum + m.priceDeltaSatang, 0);
      const defaultUnit =
        fiscal.receiptLocale === 'en' ? 'pcs' : fiscal.countryCode === 'LA' ? 'ອັນ' : 'ชิ้น';

      const lineHasConstruction =
        hasConstruction &&
        (Boolean(line.uomPackId) ||
          line.soldQtyMilli !== undefined ||
          line.soldUnitPriceSatang !== undefined ||
          (line.cuttingFeeSatang ?? 0) > 0 ||
          effectivePriceTier !== 'RETAIL');

      if (lineHasConstruction && catalogItem) {
        const soldQtyMilli =
          line.soldQtyMilli !== undefined
            ? assertPositiveSafeInt(line.soldQtyMilli, 'lines[].soldQtyMilli')
            : assertPositiveSafeInt(line.quantityMilli, 'lines[].quantityMilli');
        const resolved = this.engine.executeRead((db) =>
          this.engine.constructionCatalogDomain.resolveAuthoritativeConstructionLineOnDb(db, {
            outletId,
            variantId: catalogItem.id,
            baseVariantUnitName: catalogItem.unitName,
            baseVariantPriceSatang: catalogItem.priceSatang,
            uomPackId: line.uomPackId,
            soldQtyMilli,
            effectivePriceTier,
          })
        );
        const requestedSoldUnit =
          line.soldUnitPriceSatang !== undefined
            ? assertNonNegativeSafeInt(line.soldUnitPriceSatang, 'lines[].soldUnitPriceSatang')
            : line.uomPackId ||
                effectivePriceTier !== 'RETAIL' ||
                resolved.authoritativeSoldUnitPriceSatang !== catalogItem.priceSatang
              ? resolved.authoritativeSoldUnitPriceSatang
              : assertNonNegativeSafeInt(line.unitPriceSatang, 'lines[].unitPriceSatang');
        const effectiveSoldUnit = options?.enforceCatalogPricing
          ? resolved.authoritativeSoldUnitPriceSatang
          : requestedSoldUnit;
        const cuttingFeeSatang = assertNonNegativeSafeInt(
          line.cuttingFeeSatang ?? 0,
          'lines[].cuttingFeeSatang'
        );
        const baseMerchSatang = Number(
          roundDivBigInt(BigInt(soldQtyMilli) * BigInt(effectiveSoldUnit), SCALE_MILLI)
        );
        const modifiersTotalSatang = Number(
          roundDivBigInt(BigInt(resolved.baseQtyMilli) * BigInt(singleUnitModPriceSatang), SCALE_MILLI)
        );
        const baseOrOverrideSatang =
          effectiveOverride !== undefined ? effectiveOverride : baseMerchSatang;
        const lineTotalSatang = Math.max(0, baseOrOverrideSatang + cuttingFeeSatang + modifiersTotalSatang);
        subtotalSatang += lineTotalSatang;
        const modsJoined = mods.map((m) => m.name).join(', ');
        return {
          itemName: line.itemName ?? catalogItem.itemName,
          quantityFormatted: formatMilliUnitsToQtyString(soldQtyMilli, resolved.soldUomName || defaultUnit),
          lineTotalFormatted: formatMoney(lineTotalSatang, fiscal.currencyCode),
          ...(modsJoined ? { modifiersText: modsJoined } : {}),
        };
      }

      const qtyMilli = assertPositiveSafeInt(line.quantityMilli, 'lines[].quantityMilli');
      const requestedUnitPrice = assertNonNegativeSafeInt(
        line.unitPriceSatang,
        'lines[].unitPriceSatang'
      );
      const effectiveUnitPrice =
        options?.enforceCatalogPricing && catalogItem
          ? catalogItem.priceSatang
          : requestedUnitPrice;
      const cuttingFeeSatang = assertNonNegativeSafeInt(
        line.cuttingFeeSatang ?? 0,
        'lines[].cuttingFeeSatang'
      );
      const baseLinePriceSatang = Number(
        roundDivBigInt(BigInt(qtyMilli) * BigInt(effectiveUnitPrice), SCALE_MILLI)
      );
      const modifiersTotalSatang = Number(
        roundDivBigInt(
          BigInt(qtyMilli) * BigInt(singleUnitModPriceSatang),
          SCALE_MILLI
        )
      );
      // BUG-04: Always add modifiersTotalSatang onto overrideLineTotalSatang (matches Engine & UI!)
      const baseOrOverrideSatang =
        effectiveOverride !== undefined ? effectiveOverride : baseLinePriceSatang;
      const lineTotalSatang = Math.max(0, baseOrOverrideSatang + cuttingFeeSatang + modifiersTotalSatang);
      subtotalSatang += lineTotalSatang;
      const modsJoined = mods.map((m) => m.name).join(', ');
      return {
        itemName: line.itemName ?? catalogItem?.itemName ?? line.variantId,
        quantityFormatted: formatMilliUnitsToQtyString(
          qtyMilli,
          line.unitName ?? catalogItem?.unitName ?? defaultUnit
        ),
        lineTotalFormatted: formatMoney(lineTotalSatang, fiscal.currencyCode),
        ...(modsJoined ? { modifiersText: modsJoined } : {}),
      };
    });

    const deliveryFeeSatang = assertNonNegativeSafeInt(
      cMeta?.deliveryFeeSatang ?? 0,
      'constructionMeta.deliveryFeeSatang'
    );
    const deliveryFeeTaxable = Boolean(cMeta?.deliveryFeeTaxable);

    let finSubtotal: number;
    let finDiscount: number;
    let finCashRounding: number;
    let finTax: number;
    let finNetBeforeTax: number;
    let finTotal: number;

    if (deliveryFeeSatang > 0) {
      const cFin = computeConstructionFinancialTotals({
        merchandiseAndCutSubtotalSatang: subtotalSatang,
        discountSatang,
        deliveryFeeSatang,
        deliveryFeeTaxable,
        vatRateBps: fiscal.vatRateBps,
        taxMode,
        currencyCode: fiscal.currencyCode,
        applyCashRounding: Boolean(options?.applyCashRounding),
        cashRoundingStepMajor: fiscal.cashRoundingStepMajor,
      });
      finSubtotal = cFin.subtotalSatang;
      finDiscount = cFin.effectiveDiscountSatang;
      finCashRounding = cFin.cashRoundingDiscountSatang;
      finTax = cFin.taxSatang;
      finNetBeforeTax = cFin.netBeforeTaxSatang;
      finTotal = cFin.totalSatang;
    } else {
      const financials = computeOrderFinancialTotals({
        subtotalSatang,
        discountSatang,
        vatRateBps: fiscal.vatRateBps,
        taxMode,
        currencyCode: fiscal.currencyCode,
        applyCashRounding: Boolean(options?.applyCashRounding),
        cashRoundingStepMajor: fiscal.cashRoundingStepMajor,
      });
      finSubtotal = financials.subtotalSatang;
      finDiscount = financials.effectiveDiscountSatang;
      finCashRounding = financials.cashRoundingDiscountSatang;
      finTax = financials.taxSatang;
      finNetBeforeTax = financials.netBeforeTaxSatang;
      finTotal = financials.totalSatang;
    }

    const termsMode = cMeta?.paymentTermsMode ?? 'IMMEDIATE';
    const payableNowSatang =
      termsMode === 'CREDIT_AR' || termsMode === 'DEPOSIT'
        ? Math.min(
            finTotal,
            assertNonNegativeSafeInt(
              cMeta?.immediatePaidSatang ?? 0,
              'constructionMeta.immediatePaidSatang'
            )
          )
        : finTotal;

    return {
      subtotalSatang: finSubtotal,
      discountSatang: finDiscount,
      cashRoundingDiscountSatang: finCashRounding,
      taxSatang: finTax,
      netBeforeTaxSatang: finNetBeforeTax,
      totalSatang: finTotal,
      payableNowSatang,
      formattedLines,
      fiscal,
    };
  }

  private formatZReportForUi(z: ShiftZReportDto) {
    return formatZReportForUi(z, this.ipc.getFiscalConfig());
  }

  private formatAbbReportForUi(abb: AbbSalesTaxReportDto) {
    return formatAbbReportForUi(abb, this.ipc.getFiscalConfig());
  }

  private formatValuationReportForUi(val: InventoryValuationReportDto) {
    return formatValuationReportForUi(val, this.ipc.getFiscalConfig());
  }

  private formatMarginReportForUi(m: MenuGrossMarginReportDto) {
    return formatMarginReportForUi(m, this.ipc.getFiscalConfig());
  }

  private createRouteContext(): ServerRouteContext {
    const self = this;
    return {
      engine: self.engine,
      clusterCoordinator: self.clusterCoordinator,
      ipc: self.ipc,
      guestQrServer: self.guestQrServer,
      staffScannerStore: self.staffScannerStore,
      staffScannerServer: self.staffScannerServer,
      posController: self.posController,
      reportsController: self.reportsController,
      securityController: self.securityController,
      printerSpooler: self.printerSpooler,
      upsMonitor: self.upsMonitor,
      cloudOutboxStore: self.cloudOutboxStore,
      cloudSyncWorker: self.cloudSyncWorker,
      cloudEventPublisher: self.cloudEventPublisher,
      autoUpdateService: self.autoUpdateService,
      defaultUsbBackupDir: self.defaultUsbBackupDir,
      productImagesDir: self.productImagesDir,
      keystoreManifestPath: self.keystoreManifestPath,
      requireFirstRunWizard: self.requireFirstRunWizard,
      enforceApiSessionAuth: self.enforceApiSessionAuth,
      pinLockoutDurationMs: self.pinLockoutDurationMs,
      pinFailTrackers: self.pinFailTrackers,
      usedSlipHashes: self.usedSlipHashes,
      get forceWizardPreview() {
        return self.forceWizardPreview;
      },
      set forceWizardPreview(v: boolean) {
        self.forceWizardPreview = v;
      },
      get shiftSequenceCounter() {
        return self.shiftSequenceCounter;
      },
      set shiftSequenceCounter(v: number) {
        self.shiftSequenceCounter = v;
      },
      get poSequenceCounter() {
        return self.poSequenceCounter;
      },
      set poSequenceCounter(v: number) {
        self.poSequenceCounter = v;
      },
      get transferSequenceCounter() {
        return self.transferSequenceCounter;
      },
      set transferSequenceCounter(v: number) {
        self.transferSequenceCounter = v;
      },
      get countSequenceCounter() {
        return self.countSequenceCounter;
      },
      set countSequenceCounter(v: number) {
        self.countSequenceCounter = v;
      },
      get checkoutSequenceCounter() {
        return self.checkoutSequenceCounter;
      },
      set checkoutSequenceCounter(v: number) {
        self.checkoutSequenceCounter = v;
      },
      readJsonBody: (req) => self.readJsonBody(req),
      sendJson: (res, statusCode, payload) => self.sendJson(res, statusCode, payload),
      setCorsHeaders: (res, req) => self.setCorsHeaders(res, req),
      getSafeRequestLocale: (req) => self.getSafeRequestLocale(req),
      resolveTerminalId: (req, explicitTerminalId) =>
        self.resolveTerminalId(req, explicitTerminalId),
      requireRole: (sessionUser, allowedRoles) => self.requireRole(sessionUser, allowedRoles),
      issueAuthToken: (userId, purpose) => self.issueAuthToken(userId, purpose),
      signStaffDraftImageToken: (draftId) => self.signStaffDraftImageToken(draftId),
      verifyStaffDraftImageToken: (draftId, sig) => self.verifyStaffDraftImageToken(draftId, sig),
      revokeAuthTokenFromRequest: (req) => self.revokeAuthTokenFromRequest(req),
      ensureSessionHmacSecretPersisted: () => self.ensureSessionHmacSecretPersisted(),
      resolveManagerOverrideApprover: (req, sessionUser, deniedMessage) =>
        self.resolveManagerOverrideApprover(req, sessionUser, deniedMessage),
      resolveOptionalOverrideApprover: (req, sessionUser) =>
        self.resolveOptionalOverrideApprover(req, sessionUser),
      enqueuePinAuth: (fn) => self.enqueuePinAuth(fn),
      enqueueOnboarding: (fn) => self.enqueueOnboarding(fn),
      enqueueHardwarePrint: (fn) => self.enqueueHardwarePrint(fn),
      executeWithUniqueDocRetry: (uniqueColumnHint, attemptFn) =>
        self.executeWithUniqueDocRetry(uniqueColumnHint, attemptFn),
      ensureSeededIfAppropriate: () => self.ensureSeededIfAppropriate(),
      ensureActiveShiftOpen: (outletId, terminalId, openerUserId) =>
        self.ensureActiveShiftOpen(outletId, terminalId, openerUserId),
      getPrinterConfig: () => self.getPrinterConfig(),
      savePrinterConfig: (cfg) => self.savePrinterConfig(cfg),
      getBarcodeLabelConfig: () => self.getBarcodeLabelConfig(),
      saveBarcodeLabelConfig: (cfg, actorUserId) => self.saveBarcodeLabelConfig(cfg, actorUserId),
      validatePrinterTcpTarget: (host, port) => self.validatePrinterTcpTarget(host, port),
      getHeldBillsForOutlet: (outletId) => self.getHeldBillsForOutlet(outletId),
      getProductImagesMap: () => self.getProductImagesMap(),
      hydrateCatalogVariantImages: (variants) => self.hydrateCatalogVariantImages(variants),
      saveOrRemoveProductImage: (variantId, dataUrl, actorUserId) =>
        self.saveOrRemoveProductImage(variantId, dataUrl, actorUserId),
      saveOrRemoveBrandAssetImage: (kind, dataUrl, actorUserId) =>
        self.saveOrRemoveBrandAssetImage(kind, dataUrl, actorUserId),
      getUsbBackupConfigStatus: (runWriteProbe) => self.getUsbBackupConfigStatus(runWriteProbe),
      saveUsbBackupConfig: (params) => self.saveUsbBackupConfig(params),
      listWindowsStorageDrives: () => self.listWindowsStorageDrives(),
      executeResilientBackupForLabel: (label) => self.executeResilientBackupForLabel(label),
      listUsbBackupFiles: () => self.listUsbBackupFiles(),
      isValidOverrideLineTotalSatang: (v): v is number => self.isValidOverrideLineTotalSatang(v),
      computeCartTotals: (lines, discountSatang, taxMode, options) =>
        self.computeCartTotals(lines, discountSatang, taxMode, options),
      formatZReportForUi: (z) => self.formatZReportForUi(z),
      formatAbbReportForUi: (abb) => self.formatAbbReportForUi(abb),
      formatValuationReportForUi: (val) => self.formatValuationReportForUi(val),
      formatMarginReportForUi: (m) => self.formatMarginReportForUi(m),
    };
  }

  private async readJsonBody<T>(req: http.IncomingMessage): Promise<T> {
    const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB safety limit
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of req) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_BODY_BYTES) {
        throw new Error('HTTP 413 Payload Too Large: ขนาดคำขอเกินขีดจำกัด 5 MB');
      }
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    return (raw ? JSON.parse(raw) : {}) as T;
  }

  private isAllowedLocalOrigin(origin: string): boolean {
    const trimmed = origin.trim();
    if (!trimmed) return false;
    return (
      /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(trimmed) ||
      /^https?:\/\/([a-z0-9-]+\.)?tauri\.localhost(:\d+)?$/i.test(trimmed) ||
      /^tauri:\/\/localhost$/i.test(trimmed)
    );
  }

  private setCorsHeaders(res: http.ServerResponse, req?: http.IncomingMessage): void {
    const request = req ?? (res as unknown as { req?: http.IncomingMessage }).req;
    const originHeader = request?.headers?.origin;
    const origin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
    if (origin && this.isAllowedLocalOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Content-Type, Authorization, X-Rube-Override-Token, X-Rube-Locale, X-Rube-Terminal-Id'
      );
    }
  }

  private getSafeRequestLocale(req?: http.IncomingMessage): 'th' | 'lo' | 'en' {
    let fallback: 'th' | 'lo' | 'en' = 'th';
    try {
      fallback = this.ipc.getFiscalConfig().uiLocale;
    } catch {
      fallback = 'th';
    }
    return resolveRequestLocale(req, fallback);
  }

  private sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void {
    this.setCorsHeaders(res);
    const body = JSON.stringify(payload, (_key, val) =>
      typeof val === 'bigint' ? val.toString() : val
    );
    res.writeHead(statusCode, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  private tryServeStaticUi(
    pathname: string,
    res: http.ServerResponse,
    req?: http.IncomingMessage
  ): boolean {
    const distDir = path.resolve(__dirname, '../../dist');
    const distIndex = path.join(distDir, 'index.html');
    const fallbackHtml = path.resolve(__dirname, '../web/index.html');

    if (fs.existsSync(distIndex)) {
      if (pathname === '/' || pathname === '/index.html') {
        this.setCorsHeaders(res, req);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-cache',
        });
        res.end(fs.readFileSync(distIndex));
        return true;
      }

      const safeRel = path
        .normalize(pathname)
        .replace(/^(\.\.(\/|\\|$))+/, '')
        .replace(/^[/\\]+/, '');
      const candidate = path.join(distDir, safeRel);
      if (
        candidate.startsWith(distDir) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        const ext = path.extname(candidate).toLowerCase();
        const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream';
        this.setCorsHeaders(res, req);
        res.writeHead(200, {
          'Content-Type': mime,
          'Cache-Control': pathname.startsWith('/assets/')
            ? 'public, max-age=31536000, immutable'
            : 'no-cache',
        });
        res.end(fs.readFileSync(candidate));
        return true;
      }
    } else if (pathname === '/' || pathname === '/index.html') {
      this.setCorsHeaders(res, req);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(fs.readFileSync(fallbackHtml, 'utf8'));
      return true;
    }

    return false;
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    try {
      const hostHeader = req.headers.host;
      const requestHost = (Array.isArray(hostHeader) ? hostHeader[0] : hostHeader)?.trim() ?? '';
      if (requestHost && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(requestHost)) {
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({
            error: 'HTTP 403 Forbidden: Untrusted Host header blocked (DNS rebinding protection)',
          })
        );
        return;
      }

      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const method = req.method ?? 'GET';

      // Allow sandboxed Brand Studio srcDoc preview iframe (Origin: null / Sec-Fetch-Site: cross-site)
      // to load read-only allowlisted offline WOFF2 fonts cleanly after Host DNS-rebinding validation.
      if (method === 'GET' && tryServeOfflineFontAsset(url.pathname, res, __dirname)) {
        return;
      }

      const originHeader = req.headers.origin;
      const requestOrigin = Array.isArray(originHeader) ? originHeader[0] : originHeader;
      const fetchSite = req.headers['sec-fetch-site'];
      const isPublicPreviewImageRead =
        method === 'GET' &&
        url.pathname.startsWith('/api/catalog/image/') &&
        (!requestOrigin || requestOrigin === 'null') &&
        (!fetchSite || fetchSite === 'cross-site' || fetchSite === 'same-origin');

      if (!isPublicPreviewImageRead && requestOrigin && !this.isAllowedLocalOrigin(requestOrigin)) {
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(
          JSON.stringify({ error: 'HTTP 403 Forbidden: Untrusted cross-origin request blocked' })
        );
        return;
      }

      if (
        !isPublicPreviewImageRead &&
        fetchSite === 'cross-site' &&
        (!requestOrigin || !this.isAllowedLocalOrigin(requestOrigin))
      ) {
        res.writeHead(403, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify({ error: 'HTTP 403 Forbidden: Cross-site request blocked' }));
        return;
      }

      if (method === 'OPTIONS') {
        this.setCorsHeaders(res, req);
        res.writeHead(204);
        res.end();
        return;
      }

      if (method === 'GET' && !url.pathname.startsWith('/api/')) {
        if (this.tryServeStaticUi(url.pathname, res, req)) {
          return;
        }
      }

      const isSignedDraftImageRead =
        method === 'GET' &&
        url.pathname.startsWith('/api/staff-scanner/draft-image/') &&
        url.searchParams.has('sig');
      const sessionUser =
        url.pathname === '/api/auth/pin-login' ||
        url.pathname === '/api/auth/logout' ||
        url.pathname.startsWith('/api/catalog/image/') ||
        isSignedDraftImageRead
          ? null
          : this.resolveRequestSessionUser(req);

      if (
        (method === 'POST' || method === 'PUT' || method === 'DELETE') &&
        url.pathname !== '/api/hal/ups-state' &&
        url.pathname !== '/api/auth/pin-login' &&
        url.pathname !== '/api/auth/logout' &&
        this.upsMonitor.isWriteLockedByLowBattery()
      ) {
        throw new Error(
          'HTTP 423 Locked: ระบบอยู่ในโหมดป้องกันไฟดับ (แบตเตอรี่ UPS ต่ำมาก)'
        );
      }

      const routeCtx = this.createRouteContext();
      const reqCtx: HttpRouteRequestContext = { req, res, url, method, sessionUser };

      if (await tryHandleOnboardingAndBootstrapRoutes(routeCtx, reqCtx)) return;
      if (await tryHandlePrinterAndAuthRoutes(routeCtx, reqCtx)) return;
      if (await tryHandlePosCheckoutAndHeldRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleCatalogAndKdsRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleWarehouseAndBarcodeRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleShiftReportsAndSettingsRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleQrCloudAndUpdateRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleStaffScannerRoutes(routeCtx, reqCtx)) return;
      if (await tryHandleConstructionRoutes(routeCtx, reqCtx)) return;

      this.sendJson(res, 404, { error: `Route not found: ${method} ${url.pathname}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const statusCode = extractHttpStatusCodeFromErrorMessage(message);
      const reqLocale = this.getSafeRequestLocale(req);
      this.sendJson(res, statusCode, { error: localizeServerMessage(message, reqLocale) });
    }
  }

  public async start(
    port = 4173,
    host = '127.0.0.1'
  ): Promise<{ url: string; port: number }> {
    try {
      await this.ensureSessionHmacSecretPersisted();
      await this.ensureActiveShiftOpen();
      const qrCfg = this.ipc.getQrOrderingConfig();
      const bootProfile = this.ipc.getVerifiedBusinessProfileMode();
      if (qrCfg.enabled && resolveProfileFeatureFlags(bootProfile).enableGuestQrOrdering) {
        await this.guestQrServer.syncWithConfig(qrCfg);
      }
      const staffScanCfg = this.staffScannerStore.getConfig();
      if (staffScanCfg.enabled) {
        await this.staffScannerServer.syncWithConfig(staffScanCfg);
      }
      this.cloudSyncWorker.syncTimerWithConfig();

      return await new Promise<{ url: string; port: number }>((resolve, reject) => {
        const srv = http.createServer((req, res) => {
          void this.handleRequest(req, res);
        });
        const onError = (err: Error) => {
          try {
            srv.close();
          } catch {
            // ignore close error during failed startup
          }
          reject(err);
        };
        srv.once('error', onError);
        srv.listen(port, host, () => {
          srv.removeListener('error', onError);
          this.server = srv;
          const addr = srv.address();
          const boundPort = typeof addr === 'object' && addr ? addr.port : port;
          resolve({
            url: `http://${host}:${boundPort}`,
            port: boundPort,
          });
        });
      });
    } catch (err) {
      await this.stop().catch(() => {});
      throw err;
    }
  }

  public async stop(): Promise<void> {
    this.cloudSyncWorker.stop();
    await this.guestQrServer.stop().catch(() => {});
    await this.staffScannerServer.stop().catch(() => {});
    if (this.server) {
      const srv = this.server;
      this.server = null;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
    if (!this.engineClosed) {
      this.engineClosed = true;
      try {
        await this.engine.closeAsync();
      } catch {
        // ignore if already closed
      }
    }
  }
}
