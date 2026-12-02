/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: shift-reports-settings-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { dispatchEscPosPayloadToHardware } from '../../../../hal-drivers/src/printer/mod.ts';
import type {
  CashRoundingStepMajor,
  CountryCode,
  FiscalConfigDto,
  FxRatesConfigDto,
  LaoQrVerificationPolicy,
  LocaleCode,
} from '../../../../shared-contracts/src/currency.ts';
import type { TaxMode } from '../../../../shared-contracts/src/fixed-point.ts';
import type { BusinessProfile } from '../../../../shared-contracts/src/ipc-commands.ts';
import { localizeServerMessage } from '../server-error-i18n.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandleShiftReportsAndSettingsRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 8. Shift Management, Cash Drawer & Resilient External USB Ring-Buffer Backup
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/usb-backup/drives') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const drives = await ctx.listWindowsStorageDrives();
    ctx.sendJson(res, 200, {
      drives,
      usbBackupConfig: ctx.getUsbBackupConfigStatus(true),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/usb-backup/config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      customBackupDir: string;
      mirrorToLocalFallback?: boolean;
    }>(req);
    const usbBackupConfig = await ctx.saveUsbBackupConfig({
      customBackupDir: String(body.customBackupDir ?? ''),
      ...(body.mirrorToLocalFallback !== undefined
        ? { mirrorToLocalFallback: body.mirrorToLocalFallback }
        : {}),
      actorUserId: sessionUser?.id ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, {
      ok: true,
      usbBackupConfig,
      usbBackups: ctx.listUsbBackupFiles(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/usb-backup/run-now') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const label = `MANUAL-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(Date.now()).slice(-4)}`;
    const backupRes = await ctx.executeResilientBackupForLabel(label);
    const reqLocale = ctx.getSafeRequestLocale(req);
    ctx.sendJson(res, 200, {
      ok: true,
      usbBackup: backupRes.usbBackup,
      ...(backupRes.backupWarningThai
        ? { backupWarningThai: localizeServerMessage(backupRes.backupWarningThai, reqLocale) }
        : {}),
      usbBackupConfig: ctx.getUsbBackupConfigStatus(),
      usbBackups: ctx.listUsbBackupFiles(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/shift/open') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      openedByUserId?: string;
      openingCashSatang: number;
      notes?: string;
    }>(req);
    const actorId =
      sessionUser?.id ??
      body.openedByUserId ??
      ctx.ipc.listStaffUsers()[0]?.id ??
      'USR-OWNER-01';
    const shift = await ctx.executeWithUniqueDocRetry('shift_number', () => {
      const shiftNo = `SHF-LIVE-${String(ctx.shiftSequenceCounter++).padStart(3, '0')}`;
      return ctx.ipc.openPosShift({
        outletId: body.outletId ?? 'OUTLET-HQ',
        terminalId: 'POS-TERM-01',
        shiftNumber: shiftNo,
        openedByUserId: actorId,
        openingCashSatang: Math.max(0, Number(body.openingCashSatang ?? 100_000)),
        ...(body.notes ? { notes: body.notes } : {}),
      });
    });
    ctx.sendJson(res, 200, { shift });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/shift/cash-movement') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      shiftId?: string;
      movementType: 'PAID_IN' | 'PAID_OUT' | 'CASH_DROP';
      amountSatang: number;
      reason: string;
      performedByUserId?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    await ctx.ensureActiveShiftOpen(outletId);
    const activeShift = ctx.ipc.getActiveShift(outletId, 'POS-TERM-01');
    const shiftId = body.shiftId ?? activeShift?.id;
    if (!shiftId) {
      throw new Error('No active OPEN shift found for cash drawer movement');
    }
    const movement = await ctx.ipc.recordCashDrawerMovement({
      shiftId,
      movementType: body.movementType,
      amountSatang: Number(body.amountSatang),
      reason: body.reason.trim(),
      performedByUserId:
        sessionUser?.id ??
        body.performedByUserId ??
        ctx.ipc.listStaffUsers()[0]?.id ??
        'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, {
      movement,
      activeShift: ctx.ipc.getActiveShift(outletId, 'POS-TERM-01'),
      drawerMovements: ctx.ipc.listCashDrawerMovements(shiftId),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/shift/movements') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const shiftId = url.searchParams.get('shiftId') ?? '';
    ctx.sendJson(res, 200, {
      movements: shiftId ? ctx.ipc.listCashDrawerMovements(shiftId) : [],
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/shift/simulate-yank-usb') {
    ctx.requireRole(sessionUser, ['OWNER']);
    const corruptPartPath = path.join(
      ctx.defaultUsbBackupDir,
      `rube_backup_SHF-LIVE-YANKED-${Date.now()}.db.enc.part`
    );
    fs.writeFileSync(corruptPartPath, 'CORRUPT_BYTES_FROM_YANKED_USB_FLASH_DRIVE_SIMULATION');
    const reqLocale = ctx.getSafeRequestLocale(req);
    ctx.sendJson(res, 200, {
      ok: true,
      corruptFilename: path.basename(corruptPartPath),
      usbBackups: ctx.listUsbBackupFiles(),
      message: localizeServerMessage(
        'จำลองการดึงแฟลชไดรฟ์ USB ออกกลางคันสำเร็จ (ทิ้งไฟล์ .part ชำรุดไว้ในไดเรกทอรีสำรองข้อมูล)',
        reqLocale
      ),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/shift/close-and-reopen') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      countedCashSatang?: number;
      cashVarianceOffsetSatang?: number;
      closedByUserId?: string;
      reopenNextShift?: boolean;
      notes?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    await ctx.ensureActiveShiftOpen(outletId);
    const activeShift = ctx.ipc.getActiveShift(outletId, 'POS-TERM-01')!;
    let countedCashSatang = activeShift.expectedCashSatang;
    if (typeof body.countedCashSatang === 'number') {
      countedCashSatang = body.countedCashSatang;
    } else if (typeof body.cashVarianceOffsetSatang === 'number') {
      countedCashSatang = Math.max(
        0,
        activeShift.expectedCashSatang + Number(body.cashVarianceOffsetSatang)
      );
    }
    const closedShift = await ctx.ipc.closePosShiftBlindDrop({
      shiftId: activeShift.id,
      closedByUserId:
        sessionUser?.id ??
        body.closedByUserId ??
        ctx.ipc.listStaffUsers()[0]?.id ??
        'USR-OWNER-01',
      countedCashSatang,
      notes: body.notes ?? 'Closed from POS Shift Drawer',
    });
    const zReport = ctx.reportsController.getShiftZReportView(activeShift.id);
    const backupRes = await ctx.executeResilientBackupForLabel(closedShift.shiftNumber);
    try {
      await ctx.cloudEventPublisher.onShiftClosed({
        outletId,
        zReport,
        closedByName: sessionUser?.displayName ?? body.closedByUserId ?? 'Owner',
      });
    } catch {
      // Non-blocking: cloud outbox hook must never fail a shift closure
    }
    const reqLocale = ctx.getSafeRequestLocale(req);
    if (body.reopenNextShift !== false) {
      await ctx.ensureActiveShiftOpen(outletId);
    }
    ctx.sendJson(res, 200, {
      closedShift,
      zReport: ctx.formatZReportForUi(zReport),
      usbBackup: backupRes.usbBackup,
      ...(backupRes.backupWarningThai
        ? { backupWarningThai: localizeServerMessage(backupRes.backupWarningThai, reqLocale) }
        : {}),
      usbBackupConfig: ctx.getUsbBackupConfigStatus(),
      usbBackups: ctx.listUsbBackupFiles(),
    });
    return true;
  }

  // ----------------------------------------------------------------------
  // 9. Financial Reports, Store Settings, Security Audit & Cluster Mode
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/reports') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    await ctx.ensureActiveShiftOpen(outletId);
    const requestedShiftId = url.searchParams.get('shiftId');
    const startDate = url.searchParams.get('startDate') || undefined;
    const endDate = url.searchParams.get('endDate') || undefined;
    const dateRangeFilter = {
      ...(startDate ? { startDate } : {}),
      ...(endDate ? { endDate } : {}),
    };
    const activeShift = ctx.ipc.getActiveShift(outletId, 'POS-TERM-01');
    const shiftsHistory = ctx.ipc.listShiftsHistory(outletId, 20);
    const targetShiftId = requestedShiftId || activeShift?.id || shiftsHistory[0]?.id;

    const zReport = targetShiftId
      ? ctx.formatZReportForUi(ctx.reportsController.getShiftZReportView(targetShiftId))
      : null;
    const abbReport = ctx.formatAbbReportForUi(
      ctx.reportsController.getAbbSalesTaxReportView(outletId, dateRangeFilter)
    );
    const valuationReport = ctx.formatValuationReportForUi(
      ctx.reportsController.getInventoryValuationReportView(outletId)
    );
    const marginReport = ctx.formatMarginReportForUi(
      ctx.reportsController.getMenuCogsAndMarginReportView(outletId, dateRangeFilter)
    );
    ctx.sendJson(res, 200, {
      zReport,
      abbReport,
      valuationReport,
      marginReport,
      shiftsHistory,
      usbBackups: ctx.listUsbBackupFiles(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/profile/switch') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      profile: BusinessProfile;
      updatedByUserId?: string;
    }>(req);
    const switchRes = await ctx.securityController.switchBusinessProfile(
      body.profile,
      sessionUser?.id ?? body.updatedByUserId ?? 'USR-OWNER-01'
    );
    ctx.sendJson(res, 200, switchRes);
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/store') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      storeName: string;
      storeAddress?: string;
      taxId: string;
      branchCode: string;
      rdPosRegNo: string;
      promptPayId: string;
      countryCode?: CountryCode;
      uiLocale?: LocaleCode;
      receiptLocale?: LocaleCode;
      vatRateBps?: number;
      defaultTaxMode?: TaxMode;
      cashRoundingStepMajor?: CashRoundingStepMajor;
      scalePriceEmbeddedMultiplier?: number;
      laoQrStaticTemplate?: string;
      laoQrVerificationPolicy?: LaoQrVerificationPolicy;
      fxRates?: Partial<FxRatesConfigDto>;
      updatedByUserId?: string;
    }>(req);
    const storeSettings = await ctx.ipc.updateStoreIdentitySettings({
      ...body,
      updatedByUserId: sessionUser?.id ?? body.updatedByUserId ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, {
      storeSettings,
      fiscalConfig: ctx.ipc.getFiscalConfig(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/fiscal') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<
      Partial<FiscalConfigDto> & { updatedByUserId?: string }
    >(req);
    const fiscalConfig = await ctx.ipc.updateFiscalConfig({
      ...body,
      updatedByUserId: sessionUser?.id ?? body.updatedByUserId ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, { fiscalConfig });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/locale') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const body = await ctx.readJsonBody<{
      uiLocale: LocaleCode;
      receiptLocale?: LocaleCode;
    }>(req);
    const fiscalConfig = await ctx.ipc.updateUiLocale({
      uiLocale: body.uiLocale,
      ...(body.receiptLocale !== undefined ? { receiptLocale: body.receiptLocale } : {}),
      updatedByUserId: sessionUser?.id ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, { fiscalConfig });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/security/audit-logs') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const limit = Number(url.searchParams.get('limit') ?? 60);
    ctx.sendJson(res, 200, {
      auditLogs: ctx.ipc.listSecurityAuditLogs(limit),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/cluster/open-pin') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    ctx.clusterCoordinator.enableMultiTerminalLanCluster();
    const pin = ctx.clusterCoordinator.openPairingWindowWith6DigitPin();
    const mdns = ctx.clusterCoordinator.buildMdnsLeaderAdvertisement('192.168.1.10', 3001);
    ctx.sendJson(res, 200, {
      pairingPin: pin,
      operatingMode: ctx.clusterCoordinator.getOperatingMode(),
      mdnsAdvertisement: mdns,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/hal/printer-state') {
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{ ready: boolean }>(req);
    const stateRes = ctx.printerSpooler.setHardwareReadyState(Boolean(body.ready));
    const cfg = ctx.getPrinterConfig();
    if (stateRes.printerReady && stateRes.autoFlushedJobs.length > 0) {
      await ctx.enqueueHardwarePrint(async () => {
        for (const flushed of stateRes.autoFlushedJobs) {
          try {
            await dispatchEscPosPayloadToHardware(
              cfg,
              flushed.renderedJob.wirePayloadBytes,
              `RUBE-POS Flushed ${flushed.receiptNumber}`
            );
          } catch {
            // ignore flush transport errors in simulation
          }
        }
      });
    }
    ctx.sendJson(res, 200, {
      ready: stateRes.printerReady,
      autoFlushedCount: stateRes.autoFlushedJobs.length,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/hal/ups-state') {
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      acPresent: boolean;
      batteryChargePercent: number;
    }>(req);
    const state = await ctx.upsMonitor.handleHidPowerReport({
      acPresent: Boolean(body.acPresent),
      batteryChargePercent: Number(body.batteryChargePercent ?? 100),
      estimatedRuntimeSeconds: Boolean(body.acPresent) ? 3600 : 900,
    });
    ctx.sendJson(res, 200, {
      protectionState: state,
      upsBanner: ctx.upsMonitor.getActiveUiAlertBanner(),
    });
    return true;
  }


  return false;
}
