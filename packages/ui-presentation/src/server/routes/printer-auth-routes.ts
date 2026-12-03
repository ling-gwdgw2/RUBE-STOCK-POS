/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: printer-auth-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import {
  buildEscPosWireJobFrom1BitBitmap,
  dispatchEscPosPayloadToHardware,
  ESC_POS_KICK_DRAWER_BYTES,
  listWindowsInstalledPrinters,
  type PrinterHardwareConfig,
} from '../../../../hal-drivers/src/printer/mod.ts';
import type { UserRole } from '../../../../shared-contracts/src/ipc-commands.ts';
import { extractHttpStatusCodeFromErrorMessage } from '../http-error-status.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandlePrinterAndAuthRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 2. Physical Printer Config, Windows Printer Discovery, Canvas Raster & Kick Drawer
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/printer/config') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    ctx.sendJson(res, 200, { printerConfig: ctx.getPrinterConfig() });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/printer/config') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<PrinterHardwareConfig>(req);
    const saved = await ctx.savePrinterConfig(body);
    ctx.sendJson(res, 200, { printerConfig: saved });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/printer/windows-list') {
    if (ctx.ipc.isSystemOnboarded()) {
      ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    }
    const printers = await listWindowsInstalledPrinters();
    ctx.sendJson(res, 200, { printers });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/hal/kick-drawer') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const cfg = ctx.getPrinterConfig();
    const outcome = await ctx.enqueueHardwarePrint(() =>
      dispatchEscPosPayloadToHardware(
        cfg,
        ESC_POS_KICK_DRAWER_BYTES,
        'RUBE-POS Cash Drawer Kick'
      )
    );
    ctx.sendJson(res, 200, { ok: true, outcome });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/hal/print-canvas-raster') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      packedBitmapBase64: string;
      widthPx: 384 | 576;
      heightPx: number;
      kickCashDrawer?: boolean;
      salesOrderId?: string;
      receiptNumber?: string;
    }>(req);

    const bitmapBytes = new Uint8Array(Buffer.from(body.packedBitmapBase64, 'base64'));
    const cfg = ctx.getPrinterConfig();
    const renderedJob = buildEscPosWireJobFrom1BitBitmap({
      packedMonochromeBitmap: bitmapBytes,
      widthPx: body.widthPx,
      heightPx: body.heightPx,
      kickCashDrawer: Boolean(body.kickCashDrawer && cfg.autoKickDrawerOnCash),
      cutPaper: true,
    });

    let hardwareOutcome: Awaited<ReturnType<typeof dispatchEscPosPayloadToHardware>> = {
      dispatchedToHardware: false,
      transportMode: cfg.mode,
      bytesWritten: renderedJob.wirePayloadBytes.byteLength,
    };

    if (ctx.printerSpooler.isPrinterReady()) {
      try {
        hardwareOutcome = await ctx.enqueueHardwarePrint(() =>
          dispatchEscPosPayloadToHardware(
            cfg,
            renderedJob.wirePayloadBytes,
            `RUBE-POS ${body.receiptNumber ?? 'Receipt'}`
          )
        );
      } catch (hwErr) {
        // Hardware port unreachable -> mark spooler offline and queue receipt automatically!
        ctx.printerSpooler.setHardwareReadyState(false);
        hardwareOutcome.errorMessage =
          hwErr instanceof Error ? hwErr.message : String(hwErr);
      }
    }

    const spoolResult = ctx.printerSpooler.submitPrintJob({
      salesOrderId: body.salesOrderId ?? `MANUAL-${Date.now()}`,
      receiptNumber: body.receiptNumber ?? `RCP-CANVAS-${Date.now()}`,
      renderedJob,
    });

    ctx.sendJson(res, 200, {
      packetsCount: renderedJob.packets.length,
      maxPacketByteLength: renderedJob.maxPacketByteLength,
      wireByteLength: renderedJob.wirePayloadBytes.byteLength,
      spoolResult,
      hardwareOutcome,
    });
    return true;
  }

  // ----------------------------------------------------------------------
  // 3. Staff PIN Authentication & RBAC Management
  // ----------------------------------------------------------------------
  if (method === 'POST' && url.pathname === '/api/auth/pin-login') {
    await ctx.ensureSeededIfAppropriate();
    await ctx.ensureSessionHmacSecretPersisted();
    const body = await ctx.readJsonBody<{
      pin: string;
      userId?: string;
      statelessOverride?: boolean;
    }>(req);

    const explicitUserId = typeof body.userId === 'string' ? body.userId.trim() : '';
    const targetKey = explicitUserId || '__ANY__';
    const GLOBAL_LOCK_KEY = '__GLOBAL__';
    const PIN_WINDOW_MS = 5 * 60 * 1000;

    const user = await ctx.enqueuePinAuth(async () => {
      const now = Date.now();
      const pruneBucket = (key: string) => {
        const entry = ctx.pinFailTrackers.get(key);
        if (!entry) return undefined;
        if (entry.lockedUntilMs > 0 && now >= entry.lockedUntilMs) {
          ctx.pinFailTrackers.delete(key);
          return undefined;
        }
        if (entry.lockedUntilMs === 0 && now - entry.firstFailedAtMs > PIN_WINDOW_MS) {
          ctx.pinFailTrackers.delete(key);
          return undefined;
        }
        return entry;
      };

      const targetEntry = pruneBucket(targetKey);
      const globalEntry = pruneBucket(GLOBAL_LOCK_KEY);
      const activeLockUntil = Math.max(
        targetEntry && now < targetEntry.lockedUntilMs ? targetEntry.lockedUntilMs : 0,
        globalEntry && now < globalEntry.lockedUntilMs ? globalEntry.lockedUntilMs : 0
      );
      if (activeLockUntil > now) {
        const remainSec = Math.max(1, Math.ceil((activeLockUntil - now) / 1000));
        throw new Error(
          `HTTP 429 Too Many Requests: กดรหัส PIN ผิดเกิน 5 ครั้ง ระบบล็อกหน้าจอชั่วคราว (รออีก ${remainSec} วินาที)`
        );
      }

      try {
        const authed = await ctx.ipc.authenticateStaffByPin({
          pin: String(body.pin ?? ''),
          ...(explicitUserId ? { userId: explicitUserId } : {}),
          terminalId: ctx.resolveTerminalId(req),
        });
        if (explicitUserId) {
          const clearedExplicitCount = ctx.pinFailTrackers.get(explicitUserId)?.count ?? 0;
          if (clearedExplicitCount > 0) {
            const g = ctx.pinFailTrackers.get(GLOBAL_LOCK_KEY);
            if (g && g.lockedUntilMs === 0) {
              g.count = Math.max(0, g.count - clearedExplicitCount);
              if (g.count === 0) {
                ctx.pinFailTrackers.delete(GLOBAL_LOCK_KEY);
              }
            }
          }
        }
        ctx.pinFailTrackers.delete(authed.id);
        ctx.pinFailTrackers.delete(targetKey);
        return authed;
      } catch (authErr) {
        const errMsg = authErr instanceof Error ? authErr.message : String(authErr);
        if (extractHttpStatusCodeFromErrorMessage(errMsg) === 401) {
          const recordFailure = (key: string): boolean => {
            const cur = ctx.pinFailTrackers.get(key) ?? {
              count: 0,
              firstFailedAtMs: now,
              lockedUntilMs: 0,
            };
            if (now - cur.firstFailedAtMs > PIN_WINDOW_MS) {
              cur.count = 0;
              cur.firstFailedAtMs = now;
            }
            if (cur.count === 0) {
              cur.firstFailedAtMs = now;
            }
            cur.count += 1;
            let triggeredLock = false;
            if (cur.count >= 5) {
              cur.lockedUntilMs = now + ctx.pinLockoutDurationMs;
              triggeredLock = true;
            }
            ctx.pinFailTrackers.set(key, cur);
            return triggeredLock;
          };

          const targetLocked = recordFailure(targetKey);
          const globalLocked = recordFailure(GLOBAL_LOCK_KEY);
          if (targetLocked || globalLocked) {
            const lockSec = Math.max(1, Math.ceil(ctx.pinLockoutDurationMs / 1000));
            throw new Error(
              `HTTP 429 Too Many Requests: กดรหัส PIN ผิดครบ 5 ครั้ง ระบบล็อกหน้าจอชั่วคราว ${lockSec} วินาที`
            );
          }
        }
        throw authErr;
      }
    });

    const issued = ctx.issueAuthToken(
      user.id,
      body.statelessOverride ? 'OVERRIDE' : 'SESSION'
    );
    ctx.sendJson(res, 200, {
      user,
      sessionToken: issued.token,
      expiresAt: issued.expiresAt,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/auth/logout') {
    ctx.revokeAuthTokenFromRequest(req);
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/auth/users') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    ctx.sendJson(res, 200, { users: ctx.ipc.listStaffUsers() });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/auth/users') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<{
      id?: string;
      username: string;
      displayName: string;
      role: UserRole;
      pin?: string;
      active?: boolean;
      actorUserId?: string;
    }>(req);
    if (sessionUser && sessionUser.role !== 'OWNER') {
      if (body.role === 'OWNER') {
        throw new Error('HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถสร้างบัญชี OWNER ได้');
      }
      if (body.id) {
        const targetUser = ctx.ipc.listStaffUsers().find((u) => u.id === body.id);
        if (targetUser?.role === 'OWNER') {
          throw new Error('HTTP 403 Forbidden: เฉพาะ OWNER เท่านั้นที่สามารถแก้ไขบัญชี OWNER ได้');
        }
      }
    }
    const user = await ctx.ipc.upsertStaffUser({
      ...body,
      actorUserId: sessionUser?.id ?? body.actorUserId ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, { user });
    return true;
  }


  return false;
}
