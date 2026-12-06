/**
 * RUBE-STOCK-POS v3.1 Shared HTTP Route Context (`server-route-context.ts`)
 * Connects `RubePosInteractiveAppServer` lifecycle/security primitives to modular domain route files.
 */

import type * as http from 'node:http';
import type { LanClusterCoordinator } from '../../../cluster-gateway/src/lan-cluster-coordinator.ts';
import type { LocalIpcBridge } from '../../../cluster-gateway/src/local-ipc-bridge.ts';
import type { CloudOutboxStore } from '../../../core-engine/src/runtime/cloud-outbox-store.ts';
import type {
  AbbSalesTaxReportDto,
  InventoryValuationReportDto,
  MenuGrossMarginReportDto,
  ShiftZReportDto,
  SqliteReadWritePoolEngine,
  StaffUserDto,
} from '../../../core-engine/src/runtime/sqlite-engine.ts';
import type {
  PrinterHardwareConfig,
  ThermalPrinterSpoolerQueue,
} from '../../../hal-drivers/src/printer/mod.ts';
import type { UpsPowerHidMonitor } from '../../../hal-drivers/src/ups/mod.ts';
import type { BarcodeLabelPrinterConfigDto } from '../../../shared-contracts/src/barcode-printing.ts';
import type { CheckoutConstructionMetaInput } from '../../../shared-contracts/src/construction.ts';
import type { TaxMode } from '../../../shared-contracts/src/fixed-point.ts';
import type { UserRole } from '../../../shared-contracts/src/ipc-commands.ts';
import type { FinancialAndBackupReportViewController } from '../views/reports/FinancialAndBackupReportView.ts';
import type { PosTerminalViewController } from '../views/pos-terminal/PosTerminalView.ts';
import type { SystemSecurityAndProfileViewController } from '../views/settings/SystemSecurityAndProfileView.ts';
import type { AutoUpdateService } from './auto-update-service.ts';
import type { CloudEventHookPublisher } from './cloud-event-hooks.ts';
import type { CloudSyncWorker } from './cloud-sync-worker.ts';
import type { GuestQrOrderingServer } from './guest-qr-server.ts';
import type { StaffMobileScannerServer } from './staff-scanner-server.ts';
import type { StaffScannerStore } from './staff-scanner-store.ts';
import type {
  DiscoveredStorageDriveDto,
  UsbBackupConfigStatusDto,
} from './server-media-usb-helpers.ts';

export interface HttpRouteRequestContext {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  method: string;
  sessionUser: StaffUserDto | null;
}

export interface ServerRouteContext {
  readonly engine: SqliteReadWritePoolEngine;
  readonly clusterCoordinator: LanClusterCoordinator;
  readonly ipc: LocalIpcBridge;
  readonly guestQrServer: GuestQrOrderingServer;
  readonly staffScannerStore: StaffScannerStore;
  readonly staffScannerServer: StaffMobileScannerServer;
  readonly posController: PosTerminalViewController;
  readonly reportsController: FinancialAndBackupReportViewController;
  readonly securityController: SystemSecurityAndProfileViewController;
  readonly printerSpooler: ThermalPrinterSpoolerQueue;
  readonly upsMonitor: UpsPowerHidMonitor;
  readonly cloudOutboxStore: CloudOutboxStore;
  readonly cloudSyncWorker: CloudSyncWorker;
  readonly cloudEventPublisher: CloudEventHookPublisher;
  readonly autoUpdateService: AutoUpdateService;

  readonly defaultUsbBackupDir: string;
  readonly productImagesDir: string;
  readonly keystoreManifestPath: string;
  readonly requireFirstRunWizard: boolean;
  readonly enforceApiSessionAuth: boolean;
  readonly pinLockoutDurationMs: number;
  readonly pinFailTrackers: Map<
    string,
    { count: number; firstFailedAtMs: number; lockedUntilMs: number }
  >;
  readonly usedSlipHashes: Set<string>;

  forceWizardPreview: boolean;
  shiftSequenceCounter: number;
  poSequenceCounter: number;
  transferSequenceCounter: number;
  countSequenceCounter: number;
  checkoutSequenceCounter: number;

  readJsonBody<T>(req: http.IncomingMessage): Promise<T>;
  sendJson(res: http.ServerResponse, statusCode: number, payload: unknown): void;
  setCorsHeaders(res: http.ServerResponse, req?: http.IncomingMessage): void;
  getSafeRequestLocale(req?: http.IncomingMessage): 'th' | 'lo' | 'en';
  resolveTerminalId(req?: http.IncomingMessage, explicitTerminalId?: string | null): string;

  requireRole(
    sessionUser: StaffUserDto | null,
    allowedRoles: ReadonlyArray<UserRole>
  ): StaffUserDto | null;
  issueAuthToken(
    userId: string,
    purpose: 'SESSION' | 'OVERRIDE'
  ): { token: string; expiresAt: string };
  signStaffDraftImageToken(draftId: string): string;
  verifyStaffDraftImageToken(draftId: string, sig: string): boolean;
  revokeAuthTokenFromRequest(req: http.IncomingMessage): void;
  ensureSessionHmacSecretPersisted(): Promise<void>;
  resolveManagerOverrideApprover(
    req: http.IncomingMessage,
    sessionUser: StaffUserDto | null,
    deniedMessage: string
  ): { enforced: boolean; approver: StaffUserDto | null };
  resolveOptionalOverrideApprover(
    req: http.IncomingMessage,
    sessionUser: StaffUserDto | null
  ): { managerUserId?: string | undefined };

  enqueuePinAuth<T>(fn: () => Promise<T>): Promise<T>;
  enqueueOnboarding<T>(fn: () => Promise<T>): Promise<T>;
  enqueueHardwarePrint<T>(fn: () => Promise<T>): Promise<T>;
  executeWithUniqueDocRetry<T>(uniqueColumnHint: string, attemptFn: () => Promise<T>): Promise<T>;

  ensureSeededIfAppropriate(): Promise<void>;
  ensureActiveShiftOpen(
    outletId?: string,
    terminalId?: string,
    openerUserId?: string
  ): Promise<void>;

  getPrinterConfig(): PrinterHardwareConfig;
  savePrinterConfig(cfg: PrinterHardwareConfig): Promise<PrinterHardwareConfig>;
  getBarcodeLabelConfig(): BarcodeLabelPrinterConfigDto;
  saveBarcodeLabelConfig(
    cfg: Partial<BarcodeLabelPrinterConfigDto>,
    actorUserId?: string
  ): Promise<BarcodeLabelPrinterConfigDto>;
  validatePrinterTcpTarget(host: string, port: number): void;

  getHeldBillsForOutlet(outletId?: string): ReturnType<LocalIpcBridge['listHeldBills']>;
  getProductImagesMap(): Record<string, string>;
  hydrateCatalogVariantImages<T extends { id: string }>(
    variants: T[]
  ): Array<T & { imageUrl: string | null }>;
  saveOrRemoveProductImage(
    variantId: string,
    dataUrl: string | null,
    actorUserId?: string
  ): Promise<string | null>;
  saveOrRemoveBrandAssetImage(
    kind: 'LOGO' | 'HERO',
    dataUrl: string | null,
    actorUserId?: string
  ): Promise<{
    filename: string | null;
    imageUrl: string | null;
    config: ReturnType<LocalIpcBridge['getQrOrderingConfig']>;
  }>;

  getUsbBackupConfigStatus(runWriteProbe?: boolean): UsbBackupConfigStatusDto;
  saveUsbBackupConfig(params: {
    customBackupDir: string;
    mirrorToLocalFallback?: boolean | undefined;
    actorUserId?: string | undefined;
  }): Promise<UsbBackupConfigStatusDto>;
  listWindowsStorageDrives(): Promise<DiscoveredStorageDriveDto[]>;
  executeResilientBackupForLabel(shiftOrManualLabel: string): Promise<{
    usbBackup: {
      writtenBackupPath: string;
      evictedOldestBackupPath: string | null;
      retainedBackupsCount: number;
      cleanedOrphanedPartFilesCount: number;
    };
    usedFallbackLocal: boolean;
    backupWarningThai?: string | undefined;
  }>;
  listUsbBackupFiles(): Array<{ filename: string; sizeBytes: number; modifiedAt: string }>;

  isValidOverrideLineTotalSatang(value: unknown): value is number;
  computeCartTotals(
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
  ): {
    subtotalSatang: number;
    discountSatang: number;
    cashRoundingDiscountSatang: number;
    taxSatang: number;
    netBeforeTaxSatang: number;
    totalSatang: number;
    payableNowSatang: number;
    formattedLines: Array<{
      itemName: string;
      quantityFormatted: string;
      lineTotalFormatted: string;
      modifiersText?: string | undefined;
    }>;
    fiscal: ReturnType<LocalIpcBridge['getFiscalConfig']>;
  };

  formatZReportForUi(z: ShiftZReportDto): Record<string, unknown>;
  formatAbbReportForUi(abb: AbbSalesTaxReportDto): Record<string, unknown>;
  formatValuationReportForUi(val: InventoryValuationReportDto): Record<string, unknown>;
  formatMarginReportForUi(m: MenuGrossMarginReportDto): Record<string, unknown>;
}
