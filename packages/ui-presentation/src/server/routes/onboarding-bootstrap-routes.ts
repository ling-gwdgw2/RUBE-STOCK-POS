/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: onboarding-bootstrap-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import * as os from 'node:os';
import { KeystoreEnvelopeManager } from '../../../../core-engine/src/runtime/keystore-envelope.ts';
import { DEV_SQLCIPHER_RAW_HEX_KEY_64, type FirstRunOnboardingInput } from '../../../../core-engine/src/runtime/sqlite-engine.ts';
import type { PrinterHardwareConfig } from '../../../../hal-drivers/src/printer/mod.ts';
import { CURRENT_RUBE_POS_VERSION } from '../../../../shared-contracts/src/cloud-companion.ts';
import type { BusinessProfile } from '../../../../shared-contracts/src/ipc-commands.ts';
import { resolveProfileFeatureFlags } from '../../profiles/profile-config.ts';
import { isServerKdsTicketInProfile } from '../server-profile-guard.ts';
import {
  sanitizeCatalogForRole,
  sanitizeDrawerMovementsForRole,
  sanitizeRecentOrdersForRole,
  sanitizeShiftForRole,
} from '../server-rbac-sanitizers.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandleOnboardingAndBootstrapRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 0. First-Run Setup Wizard & Production Clean-Start Onboarding
  // ----------------------------------------------------------------------
  if (method === 'POST' && url.pathname === '/api/onboarding/preview-wizard') {
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{ show: boolean }>(req);
    ctx.forceWizardPreview = Boolean(body.show);
    ctx.sendJson(res, 200, { ok: true, forceWizardPreview: ctx.forceWizardPreview });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/onboarding/complete') {
    if (ctx.ipc.isSystemOnboarded()) {
      ctx.requireRole(sessionUser, ['OWNER']);
    }
    const body = await ctx.readJsonBody<
      FirstRunOnboardingInput & {
        recoveryPassphrase: string;
        printerConfig?: Partial<PrinterHardwareConfig>;
      }
    >(req);

    const responsePayload = await ctx.enqueueOnboarding(async () => {
      if (ctx.ipc.isSystemOnboarded()) {
        ctx.requireRole(sessionUser, ['OWNER']);
      }
      const onboardRes = await ctx.ipc.initializeFirstRunOnboarding(body);
      ctx.forceWizardPreview = false;

      if (body.printerConfig) {
        await ctx.savePrinterConfig({
          ...ctx.getPrinterConfig(),
          ...body.printerConfig,
        });
      }

      await ctx.ensureSessionHmacSecretPersisted();
      const issuedSession = ctx.issueAuthToken(onboardRes.ownerUser.id, 'SESSION');

      const machineSecret = `WIN11-DPAPI-${os.hostname()}-POS-TERM-01`;
      const keystoreManifest = KeystoreEnvelopeManager.initializeDualKekManifest({
        manifestPath: ctx.keystoreManifestPath,
        rawHexKey64: DEV_SQLCIPHER_RAW_HEX_KEY_64,
        machineDpapiSecret: machineSecret,
        ownerRecoveryPassphrase: body.recoveryPassphrase,
      });

      const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const recoveryKitFilename = `RubePOS_RecoveryKit_${body.taxId.replace(/\D/g, '') || 'STORE'}_${dateTag}.recovery-kit`;
      const recoveryKitContent = JSON.stringify(
        {
          recoveryKitVersion: CURRENT_RUBE_POS_VERSION,
          product: 'RUBE-STOCK-POS',
          storeName: onboardRes.storeSettings.storeName,
          taxId: onboardRes.storeSettings.taxId,
          exportedAt: new Date().toISOString(),
          keyId: keystoreManifest.keyId,
          dekFingerprintSha256Hex: keystoreManifest.dekFingerprintSha256Hex,
          argon2RecoverySlot: keystoreManifest.argon2RecoverySlot,
        },
        null,
        2
      );

      return {
        ok: true,
        ...onboardRes,
        recoveryKitFilename,
        recoveryKitContent,
        sessionToken: issuedSession.token,
        expiresAt: issuedSession.expiresAt,
      };
    });

    ctx.sendJson(res, 200, responsePayload);
    return true;
  }

  // ----------------------------------------------------------------------
  // 1. Bootstrap & System State
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/bootstrap') {
    const isCurrentlyOnboarded = ctx.ipc.isSystemOnboarded();
    const isPreviewWizard = ctx.forceWizardPreview && isCurrentlyOnboarded;
    if ((ctx.requireFirstRunWizard && !isCurrentlyOnboarded) || ctx.forceWizardPreview) {
      const previewFiscalConfig = ctx.ipc.getFiscalConfig();
      const previewStoreSettings = isCurrentlyOnboarded
        ? ctx.ipc.getStoreIdentitySettings('OUTLET-HQ')
        : {
          outletId: 'OUTLET-HQ',
          outletCode: 'HQ-01',
          storeName: '',
          storeAddress: '',
          taxId: '',
          branchCode: '00000',
          rdPosRegNo: '',
          promptPayId: '',
          businessProfile: 'HYBRID' as BusinessProfile,
          fiscalConfig: previewFiscalConfig,
        };
      const previewProfile = previewStoreSettings.businessProfile;
      ctx.sendJson(res, 200, {
        onboarded: false,
        isSessionAuthenticated: Boolean(sessionUser) || !ctx.enforceApiSessionAuth,
        isPreviewWizard,
        profile: previewProfile,
        fiscalConfig: previewFiscalConfig,
        featureFlags: resolveProfileFeatureFlags(previewProfile),
        activeShift: null,
        catalog: [],
        catalogDetailed: [],
        categories: [],
        suppliers: [],
        outlets: [],
        bomEdges: [],
        modifiers: [],
        modifierGroups: [],
        kdsTickets: [],
        recentOrders: [],
        heldBills: [],
        shiftsHistory: [],
        drawerMovements: [],
        staffUsers: isCurrentlyOnboarded ? ctx.ipc.listStaffUsers() : [],
        storeSettings: previewStoreSettings,
        printerConfig: ctx.getPrinterConfig(),
        barcodeLabelConfig: ctx.getBarcodeLabelConfig(),
        usbBackupConfig: ctx.getUsbBackupConfigStatus(),
        usbBackups: ctx.listUsbBackupFiles(),
        ledgerInvariant: { valid: true, mismatches: [] },
        upsBanner: ctx.upsMonitor.getActiveUiAlertBanner(),
        printer: {
          ready: ctx.printerSpooler.isPrinterReady(),
          pendingQueueLength: ctx.printerSpooler.getPendingQueueLength(),
        },
        cluster: {
          operatingMode: ctx.clusterCoordinator.getOperatingMode(),
          roleState: ctx.clusterCoordinator.getRoleState(),
          currentEpoch: ctx.clusterCoordinator.getCurrentEpoch(),
          terminalId: ctx.clusterCoordinator.getTerminalId(),
          globalTxSeq: ctx.clusterCoordinator.getGlobalTxSeq(),
          ipcStats: {
            readsRouted: ctx.ipc.totalReadsRouted,
            writesRouted: ctx.ipc.totalWritesRouted,
          },
        },
      });
      return true;
    }

    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    if (ctx.enforceApiSessionAuth && isCurrentlyOnboarded && !sessionUser) {
      const { profile, featureFlags } =
        ctx.securityController.getActiveProfileWithFeatureFlags();
      const rawSettings = ctx.ipc.getStoreIdentitySettings(outletId);
      const lockedFiscal = ctx.ipc.getFiscalConfig();
      ctx.sendJson(res, 200, {
        onboarded: true,
        isSessionAuthenticated: false,
        profile,
        fiscalConfig: {
          ...lockedFiscal,
          laoQrStaticTemplate: lockedFiscal.laoQrStaticTemplate ? 'CONFIGURED' : '',
        },
        featureFlags,
        activeShift: null,
        catalog: [],
        catalogDetailed: [],
        categories: [],
        suppliers: [],
        outlets: ctx.ipc.listOutlets(),
        bomEdges: [],
        modifiers: [],
        modifierGroups: [],
        kdsTickets: [],
        recentOrders: [],
        heldBills: [],
        shiftsHistory: [],
        drawerMovements: [],
        staffUsers: ctx.ipc.listStaffUsers(),
        storeSettings: {
          ...rawSettings,
          promptPayId: '',
        },
        printerConfig: ctx.getPrinterConfig(),
        barcodeLabelConfig: ctx.getBarcodeLabelConfig(),
        usbBackupConfig: ctx.getUsbBackupConfigStatus(),
        usbBackups: [],
        ledgerInvariant: { valid: true, mismatches: [] },
        upsBanner: ctx.upsMonitor.getActiveUiAlertBanner(),
        printer: {
          ready: ctx.printerSpooler.isPrinterReady(),
          pendingQueueLength: ctx.printerSpooler.getPendingQueueLength(),
        },
        cluster: {
          operatingMode: ctx.clusterCoordinator.getOperatingMode(),
          roleState: ctx.clusterCoordinator.getRoleState(),
          currentEpoch: ctx.clusterCoordinator.getCurrentEpoch(),
          terminalId: ctx.clusterCoordinator.getTerminalId(),
          globalTxSeq: ctx.clusterCoordinator.getGlobalTxSeq(),
          ipcStats: {
            readsRouted: ctx.ipc.totalReadsRouted,
            writesRouted: ctx.ipc.totalWritesRouted,
          },
        },
      });
      return true;
    }

    const terminalId = ctx.resolveTerminalId(req, url.searchParams.get('terminalId'));
    const autoOpenShift = url.searchParams.get('autoOpenShift') !== 'false';
    if (autoOpenShift) {
      await ctx.ensureActiveShiftOpen(outletId, terminalId, sessionUser?.id);
    } else {
      await ctx.ensureSeededIfAppropriate();
    }

    const { profile, featureFlags } =
      ctx.securityController.getActiveProfileWithFeatureFlags();
    const rawActiveShift = ctx.ipc.getActiveShift(outletId, terminalId);
    const activeShift = sanitizeShiftForRole(rawActiveShift, sessionUser);
    const catalog = sanitizeCatalogForRole(ctx.ipc.getInventoryCatalog(outletId), sessionUser);
    const catalogDetailed = sanitizeCatalogForRole(
      ctx.hydrateCatalogVariantImages(ctx.ipc.listCatalogVariantsDetailed(outletId)),
      sessionUser
    );
    const categories = ctx.ipc.listCategories();
    const suppliers = ctx.ipc.listSuppliers();
    const outlets = ctx.ipc.listOutlets();
    const bomEdges = ctx.ipc.listBomEdges();
    const modifiers = ctx.ipc.listModifiers();
    const modifierGroups = ctx.ipc.listModifierGroupsWithModifiers();
    const kdsTickets = ctx.ipc
      .listKitchenOrdersAllStations(outletId, false)
      .filter((t) => isServerKdsTicketInProfile(t, profile));
    const recentOrders = sanitizeRecentOrdersForRole(
      ctx.ipc.listRecentSalesOrders(outletId, 100),
      sessionUser
    );
    const heldBills = ctx.getHeldBillsForOutlet(outletId);
    const shiftsHistory = ctx.ipc
      .listShiftsHistory(outletId, 15)
      .map((s) => sanitizeShiftForRole(s, sessionUser)!);
    const drawerMovements = rawActiveShift
      ? sanitizeDrawerMovementsForRole(
        ctx.ipc.listCashDrawerMovements(rawActiveShift.id),
        rawActiveShift.status === 'OPEN',
        sessionUser
      )
      : [];
    const staffUsers = ctx.ipc.listStaffUsers();
    const storeSettings = ctx.ipc.getStoreIdentitySettings(outletId);
    const fiscalConfig = ctx.ipc.getFiscalConfig();
    const qrOrderingConfig = featureFlags.enableGuestQrOrdering
      ? ctx.ipc.getQrOrderingConfig()
      : { ...ctx.ipc.getQrOrderingConfig(), enabled: false };
    const qrOrderingStatus = featureFlags.enableGuestQrOrdering
      ? ctx.guestQrServer.getRuntimeStatus(qrOrderingConfig)
      : { ...ctx.guestQrServer.getRuntimeStatus(qrOrderingConfig), running: false };
    const qrGuestOrders = featureFlags.enableGuestQrOrdering
      ? ctx.ipc.listGuestOrders(outletId)
      : [];
    const qrTableSessions = featureFlags.enableGuestQrOrdering
      ? ctx.ipc.listTableQrSessions(outletId, qrOrderingStatus.baseUrl)
      : [];
    const canViewWifiSecrets =
      !sessionUser ||
      sessionUser.role === 'OWNER' ||
      sessionUser.role === 'MANAGER' ||
      sessionUser.role === 'CASHIER';
    const safeQrOrderingConfig = canViewWifiSecrets
      ? qrOrderingConfig
      : { ...qrOrderingConfig, wifiPassword: '' };
    const safeQrTableSessions = canViewWifiSecrets
      ? qrTableSessions
      : qrTableSessions.map((s) => ({ ...s, wifiQrPayload: '' }));
    const canViewStaffPairingSecrets =
      !sessionUser ||
      sessionUser.role === 'OWNER' ||
      sessionUser.role === 'MANAGER' ||
      sessionUser.role === 'WAREHOUSE';
    const rawStaffScannerStatus = ctx.staffScannerServer.getRuntimeStatus();
    const safeStaffScannerStatus = canViewStaffPairingSecrets
      ? rawStaffScannerStatus
      : { ...rawStaffScannerStatus, pairingCode: '', pairingQrUrl: '' };
    const qrServiceCalls = featureFlags.enableGuestQrOrdering
      ? ctx.ipc.listGuestServiceCalls(outletId)
      : [];
    const ledgerInvariant = ctx.ipc.verifyLedgerConservationInvariant(outletId);
    const upsBanner = ctx.upsMonitor.getActiveUiAlertBanner();

    ctx.sendJson(res, 200, {
      onboarded: true,
      isSessionAuthenticated: true,
      profile,
      fiscalConfig,
      featureFlags,
      activeShift,
      catalog,
      catalogDetailed,
      categories,
      suppliers,
      outlets,
      bomEdges,
      modifiers,
      modifierGroups,
      kdsTickets,
      recentOrders,
      heldBills,
      shiftsHistory,
      drawerMovements,
      staffUsers,
      storeSettings,
      printerConfig: ctx.getPrinterConfig(),
      barcodeLabelConfig: ctx.getBarcodeLabelConfig(),
      qrOrderingConfig: safeQrOrderingConfig,
      qrOrderingStatus,
      qrGuestOrders,
      qrTableSessions: safeQrTableSessions,
      qrServiceCalls,
      staffPendingDraftsCount: ctx.staffScannerStore.getPendingDraftsCount(),
      staffScannerStatus: safeStaffScannerStatus,
      usbBackupConfig: ctx.getUsbBackupConfigStatus(),
      usbBackups: ctx.listUsbBackupFiles(),
      cloudCompanionStatus: ctx.cloudSyncWorker.getStatus(),
      ledgerInvariant,
      upsBanner,
      printer: {
        ready: ctx.printerSpooler.isPrinterReady(),
        pendingQueueLength: ctx.printerSpooler.getPendingQueueLength(),
      },
      cluster: {
        operatingMode: ctx.clusterCoordinator.getOperatingMode(),
        roleState: ctx.clusterCoordinator.getRoleState(),
        currentEpoch: ctx.clusterCoordinator.getCurrentEpoch(),
        terminalId: ctx.clusterCoordinator.getTerminalId(),
        globalTxSeq: ctx.clusterCoordinator.getGlobalTxSeq(),
        ipcStats: {
          readsRouted: ctx.ipc.totalReadsRouted,
          writesRouted: ctx.ipc.totalWritesRouted,
        },
      },
    });
    return true;
  }


  return false;
}
