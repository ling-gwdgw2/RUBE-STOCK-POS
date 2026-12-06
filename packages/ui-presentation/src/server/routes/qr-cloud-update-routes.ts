/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: qr-cloud-update-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import type { CloudCompanionConfigDto } from '../../../../shared-contracts/src/cloud-companion.ts';
import {
  buildNfcTableTagPackage,
  buildWifiWscCredentialBytes,
  uint8ArrayToBase64,
  type GuestBrandThemeConfigDto,
  type NfcTableTagPackageDto,
  type QrOrderingConfigDto,
} from '../../../../shared-contracts/src/qr-ordering.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';
import { resolveProfileFeatureFlags } from '../../profiles/profile-config.ts';
import { assertServerProfileFeature } from '../server-profile-guard.ts';

export async function tryHandleQrCloudAndUpdateRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 10. Local QR Table Ordering & Captive Portal Management (POS Port 4173)
  // ----------------------------------------------------------------------
  if (url.pathname.startsWith('/api/qr-ordering/')) {
    await ctx.ensureSeededIfAppropriate();
    const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
    const qrAllowed = resolveProfileFeatureFlags(activeProfile).enableGuestQrOrdering;
    if (!qrAllowed) {
      if (method === 'GET' && url.pathname === '/api/qr-ordering/config') {
        ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
        const config = ctx.ipc.getQrOrderingConfig();
        const status = ctx.guestQrServer.getRuntimeStatus({ ...config, enabled: false });
        ctx.sendJson(res, 200, {
          config: { ...config, enabled: false },
          status: { ...status, running: false },
          tableSessions: [],
        });
        return true;
      }
      if (method === 'GET' && url.pathname === '/api/qr-ordering/orders') {
        ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
        ctx.sendJson(res, 200, { orders: [], serviceCalls: [], pendingCount: 0 });
        return true;
      }
      assertServerProfileFeature(
        activeProfile,
        'enableGuestQrOrdering',
        'ระบบสั่งอาหารจากโต๊ะ (Guest QR) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
      );
    }
  }
  if (method === 'GET' && url.pathname === '/api/qr-ordering/config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const config = ctx.ipc.getQrOrderingConfig();
    const status = ctx.guestQrServer.getRuntimeStatus(config);
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    ctx.sendJson(res, 200, { config, status, tableSessions });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/qr-ordering/nfc-tags') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const config = ctx.ipc.getQrOrderingConfig();
    const status = ctx.guestQrServer.getRuntimeStatus(config);
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    const sessionByUpper = new Map(
      tableSessions.map((s) => [s.tableLabel.trim().toUpperCase(), s])
    );
    const wscOnly = buildWifiWscCredentialBytes(
      config.wifiSsid,
      config.wifiPassword,
      config.wifiSecurity
    );
    const tags: NfcTableTagPackageDto[] = config.tableLabels.map((tableLabel) => {
      const sess = sessionByUpper.get(tableLabel.trim().toUpperCase());
      return buildNfcTableTagPackage({
        baseUrl: status.baseUrl,
        tableLabel,
        outletId,
        signedToken: sess?.token ?? null,
        config,
      });
    });
    ctx.sendJson(res, 200, {
      config,
      status,
      wifiOnlyWscBase64: wscOnly.length > 0 ? uint8ArrayToBase64(wscOnly) : null,
      tags,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<
      Partial<QrOrderingConfigDto> & { outletId?: string }
    >(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const config = await ctx.ipc.updateQrOrderingConfig({
      ...body,
      updatedByUserId: sessionUser?.id ?? 'USR-OWNER-01',
    });
    const status = await ctx.guestQrServer.syncWithConfig(config);
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    ctx.sendJson(res, 200, { ok: true, config, status, tableSessions });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/brand-image') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<{
      kind: 'LOGO' | 'HERO';
      dataUrl: string | null;
      outletId?: string;
    }>(req);
    if (body.kind !== 'LOGO' && body.kind !== 'HERO') {
      throw new Error('HTTP 400 Invalid brand image kind');
    }
    const actorId = sessionUser?.id ?? 'USR-OWNER-01';
    const saved = await ctx.saveOrRemoveBrandAssetImage(
      body.kind,
      body.dataUrl ?? null,
      actorId
    );
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const status = ctx.guestQrServer.getRuntimeStatus(saved.config);
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    ctx.sendJson(res, 200, {
      ok: true,
      kind: body.kind,
      filename: saved.filename,
      imageUrl: saved.imageUrl,
      config: saved.config,
      status,
      tableSessions,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/brand-preview') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      locale?: 'th' | 'lo' | 'en';
      brandTheme?: Partial<GuestBrandThemeConfigDto>;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const fiscal = ctx.ipc.getFiscalConfig();
    const previewLocale =
      body.locale === 'th' || body.locale === 'lo' || body.locale === 'en'
        ? body.locale
        : fiscal.uiLocale;
    const html = ctx.guestQrServer.buildBrandPreviewHtml({
      outletId,
      locale: previewLocale,
      brandTheme: body.brandTheme,
    });
    ctx.sendJson(res, 200, { html });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/table-session') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      tableLabel: string;
      openedByName?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const status = ctx.guestQrServer.getRuntimeStatus();
    const session = await ctx.ipc.openTableQrSession({
      outletId,
      tableLabel: String(body.tableLabel ?? ''),
      openedByName:
        sessionUser?.displayName ?? body.openedByName ?? 'Staff',
      baseUrl: status.baseUrl,
      actorUserId: sessionUser?.id ?? 'USR-CASHIER-01',
    });
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    ctx.sendJson(res, 200, { ok: true, session, tableSessions });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/qr-ordering/table-session') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      tableLabel: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const resRevoke = await ctx.ipc.revokeTableQrSession({
      outletId,
      tableLabel: String(body.tableLabel ?? ''),
      actorUserId: sessionUser?.id ?? 'USR-CASHIER-01',
    });
    const status = ctx.guestQrServer.getRuntimeStatus();
    const tableSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    ctx.sendJson(res, 200, { ok: true, revoked: resRevoke.revoked, tableSessions });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/qr-ordering/orders') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'KITCHEN']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const orders = ctx.ipc.listGuestOrders(outletId);
    const pendingCount = orders.filter((o) => o.status === 'PENDING_CONFIRM').length;
    const status = ctx.guestQrServer.getRuntimeStatus();
    const rawSessions = ctx.ipc.listTableQrSessions(outletId, status.baseUrl);
    const canViewWifiSecrets =
      !sessionUser ||
      sessionUser.role === 'OWNER' ||
      sessionUser.role === 'MANAGER' ||
      sessionUser.role === 'CASHIER';
    const tableSessions = canViewWifiSecrets
      ? rawSessions
      : rawSessions.map((s) => ({ ...s, wifiQrPayload: '' }));
    const serviceCalls = ctx.ipc.listGuestServiceCalls(outletId);
    const pendingServiceCallsCount = serviceCalls.filter((c) => c.status === 'PENDING').length;
    ctx.sendJson(res, 200, {
      orders,
      pendingCount,
      tableSessions,
      status,
      serviceCalls,
      pendingServiceCallsCount,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/service-calls/ack') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'KITCHEN']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      callId: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const call = await ctx.ipc.acknowledgeGuestServiceCall({
      outletId,
      callId: String(body.callId ?? ''),
      actorUserId: sessionUser?.id ?? 'USR-CASHIER-01',
      actorDisplayName: sessionUser?.displayName ?? 'Cashier',
    });
    ctx.sendJson(res, 200, {
      ok: true,
      call,
      serviceCalls: ctx.ipc.listGuestServiceCalls(outletId),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/orders/accept') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      guestOrderId: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    await ctx.ensureActiveShiftOpen(outletId);
    const accepted = await ctx.ipc.acceptGuestOrderToHeldBillAndKds({
      outletId,
      guestOrderId: String(body.guestOrderId ?? ''),
      actorUserId: sessionUser?.id ?? 'USR-CASHIER-01',
      actorDisplayName: sessionUser?.displayName ?? 'Cashier',
    });
    ctx.sendJson(res, 200, {
      ok: true,
      ...accepted,
      orders: ctx.ipc.listGuestOrders(outletId),
      heldBills: ctx.getHeldBillsForOutlet(outletId),
      kdsTickets: ctx.ipc.listKitchenOrdersAllStations(outletId, false),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/qr-ordering/orders/reject') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      guestOrderId: string;
      reason?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const order = await ctx.ipc.rejectGuestOrder({
      outletId,
      guestOrderId: String(body.guestOrderId ?? ''),
      reason: String(body.reason ?? ''),
      actorUserId: sessionUser?.id ?? 'USR-CASHIER-01',
      actorDisplayName: sessionUser?.displayName ?? 'Cashier',
    });
    ctx.sendJson(res, 200, {
      ok: true,
      order,
      orders: ctx.ipc.listGuestOrders(outletId),
    });
    return true;
  }

  // ----------------------------------------------------------------------
  // 11. Opt-In Cloud Companion (Owner PWA + FCM) & Ed25519 Auto-Update
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/settings/cloud-companion') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    ctx.sendJson(res, 200, {
      status: ctx.cloudSyncWorker.getStatus(),
      recentOutbox: ctx.cloudOutboxStore.listRecentOutbox(20),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<Partial<CloudCompanionConfigDto>>(req);
    const safePatch: Partial<CloudCompanionConfigDto> = {};
    if (typeof body.enabled === 'boolean') safePatch.enabled = body.enabled;
    if (typeof body.apiBaseUrl === 'string') safePatch.apiBaseUrl = body.apiBaseUrl;
    if (typeof body.webPortalBaseUrl === 'string') {
      safePatch.webPortalBaseUrl = body.webPortalBaseUrl;
    }
    if (typeof body.syncIntervalSeconds === 'number') {
      safePatch.syncIntervalSeconds = body.syncIntervalSeconds;
    }
    if (body.alertToggles && typeof body.alertToggles === 'object') {
      safePatch.alertToggles = {
        voidOrder: body.alertToggles.voidOrder !== false,
        shiftClosed: body.alertToggles.shiftClosed !== false,
        lowStock: body.alertToggles.lowStock !== false,
        upsPowerAlert: body.alertToggles.upsPowerAlert !== false,
      };
    }
    if (typeof body.autoUpdateEnabled === 'boolean') {
      safePatch.autoUpdateEnabled = body.autoUpdateEnabled;
    }
    if (typeof body.releaseFeedUrl === 'string') safePatch.releaseFeedUrl = body.releaseFeedUrl;
    if (Array.isArray(body.allowedDownloadHosts)) {
      safePatch.allowedDownloadHosts = body.allowedDownloadHosts.map((h) => String(h ?? ''));
    }
    await ctx.cloudOutboxStore.updateConfig(safePatch, sessionUser?.id ?? 'USR-OWNER-01');
    ctx.cloudSyncWorker.syncTimerWithConfig();
    ctx.sendJson(res, 200, {
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion/pair-start') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      apiBaseUrl?: string;
      webPortalBaseUrl?: string;
      terminalLabel?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const storeSettings = ctx.ipc.getStoreIdentitySettings(outletId);
    const fiscal = ctx.ipc.getFiscalConfig();
    const pairing = await ctx.cloudSyncWorker.startPairingSession({
      storeName: storeSettings.storeName || outletId,
      countryCode: fiscal.countryCode,
      currencyCode: fiscal.currencyCode,
      profile: storeSettings.businessProfile,
      terminalLabel: body.terminalLabel?.trim() || ctx.resolveTerminalId(req),
      ...(body.apiBaseUrl ? { apiBaseUrlOverride: body.apiBaseUrl } : {}),
      ...(body.webPortalBaseUrl ? { webPortalBaseUrlOverride: body.webPortalBaseUrl } : {}),
    });
    ctx.sendJson(res, 200, {
      pairing,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion/pair-poll') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const poll = await ctx.cloudSyncWorker.pollPairingSession(
      sessionUser?.id ?? 'USR-OWNER-01'
    );
    ctx.sendJson(res, 200, {
      poll,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion/revoke') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const status = await ctx.cloudSyncWorker.disconnectAndRevoke(
      sessionUser?.id ?? 'USR-OWNER-01'
    );
    ctx.sendJson(res, 200, { status });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion/flush') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const flushResult = await ctx.cloudSyncWorker.flushPendingOnce();
    ctx.sendJson(res, 200, {
      flushResult,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/cloud-companion/test-alert') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{ outletId?: string }>(req);
    const result = await ctx.cloudEventPublisher.sendTestAlert({
      outletId: body.outletId ?? 'OUTLET-HQ',
      requestedByName: sessionUser?.displayName ?? 'Owner',
    });
    ctx.sendJson(res, 200, {
      ...result,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/auto-update/check') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<{ force?: boolean }>(req);
    const checkResult = await ctx.autoUpdateService.checkForUpdate({
      force: body.force === true,
      actorUserId: sessionUser?.id ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, {
      checkResult,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/settings/auto-update/apply') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{
      ownerPin?: string;
      expectedVersion?: string;
      hasActiveCartItems?: boolean;
      dryRun?: boolean;
    }>(req);
    const rawPin = typeof body.ownerPin === 'string' ? body.ownerPin.trim() : '';
    if (!rawPin) {
      throw new Error(
        'HTTP 403 Forbidden: ต้องกรอกรหัส PIN ของเจ้าของร้าน (OWNER) เพื่อยืนยันการติดตั้งอัปเดต'
      );
    }
    const authed = await ctx.ipc.authenticateStaffByPin({ pin: rawPin });
    if (authed.role !== 'OWNER') {
      throw new Error(
        'HTTP 403 Forbidden: ต้องใช้รหัส PIN ของเจ้าของร้าน (OWNER) เท่านั้นในการติดตั้งอัปเดตโปรแกรม'
      );
    }
    const applyResult = await ctx.autoUpdateService.applyVerifiedUpdate({
      expectedVersion: body.expectedVersion,
      actorUserId: authed.id,
      hasActiveCartItems: body.hasActiveCartItems === true,
      dryRun: body.dryRun === true,
    });
    ctx.sendJson(res, 200, {
      applyResult,
      status: ctx.cloudSyncWorker.getStatus(),
    });
    return true;
  }


  return false;
}
