/**
 * RUBE-STOCK-POS v3.1.1 Modular HTTP Routes: staff-scanner-routes.ts
 * Desktop-only (loopback 127.0.0.1:4173) management & approval routes for
 * the Staff Mobile Barcode Scanner & Draft Product Intake workflow.
 */

import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type {
  StaffProductDraftDto,
  StaffScannerConfigDto,
} from '../../../../shared-contracts/src/staff-scanner.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

interface ApproveDraftOverrides {
  itemName?: string | undefined;
  sku?: string | undefined;
  categoryId?: string | null | undefined;
  categoryName?: string | undefined;
  unitName?: string | undefined;
  priceSatang?: number | undefined;
  costMicroBaht?: number | undefined;
  receiveQtyMilli?: number | undefined;
  notes?: string | undefined;
}

/**
 * In-flight approval guard: approval spans several awaited writes (catalog upsert, stock
 * adjustment, image save) before the draft is marked APPROVED. Without this lock a double-click
 * or a concurrent "approve all" could pass the PENDING check twice and receive stock twice.
 */
const approvalsInFlight = new Set<string>();

function normalizeKey(raw: string | null | undefined): string {
  return String(raw ?? '').trim().toUpperCase();
}

async function approveSingleDraft(
  ctx: ServerRouteContext,
  draft: StaffProductDraftDto,
  actorUserId: string,
  overrides?: ApproveDraftOverrides
) {
  if (approvalsInFlight.has(draft.draftId)) {
    throw new Error('HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่');
  }
  approvalsInFlight.add(draft.draftId);
  try {
    // Re-read the latest persisted state after acquiring the lock.
    const fresh = ctx.staffScannerStore.getDraftById(draft.draftId) ?? draft;
    return await approveSingleDraftLocked(ctx, fresh, actorUserId, overrides);
  } finally {
    approvalsInFlight.delete(draft.draftId);
  }
}

async function approveSingleDraftLocked(
  ctx: ServerRouteContext,
  draft: StaffProductDraftDto,
  actorUserId: string,
  overrides?: ApproveDraftOverrides
) {
  if (draft.status !== 'PENDING') {
    throw new Error('HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว');
  }

  const itemName = (overrides?.itemName ?? draft.itemName).trim();
  if (!itemName) {
    throw new Error('HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า');
  }
  const sku = (overrides?.sku ?? draft.sku).trim() || `SKU-${draft.barcode.slice(-10)}`;
  const categoryId = overrides?.categoryId !== undefined ? overrides.categoryId : draft.categoryId;
  const categoryName = (overrides?.categoryName ?? draft.categoryName).trim();
  const fiscal = ctx.ipc.getFiscalConfig();
  const fallbackUnit =
    fiscal.uiLocale === 'lo' ? 'ອັນ' : fiscal.uiLocale === 'en' ? 'pcs' : 'ชิ้น';
  const unitName = (overrides?.unitName ?? draft.unitName).trim() || fallbackUnit;
  const priceSatang = assertPositiveSafeInt(
    overrides?.priceSatang ?? draft.priceSatang,
    'priceSatang'
  );
  const costMicroBaht = assertNonNegativeSafeInt(
    overrides?.costMicroBaht ?? draft.costMicroBaht,
    'costMicroBaht'
  );
  const receiveQtyMilli = assertNonNegativeSafeInt(
    overrides?.receiveQtyMilli ?? draft.receiveQtyMilli,
    'receiveQtyMilli'
  );
  const notes = (overrides?.notes ?? draft.notes).trim();

  const existingVariants = ctx.ipc.listCatalogVariantsDetailed(draft.outletId);
  // Zero-trust: `existingVariantId` comes from the staff phone. Only honour it when that variant's
  // barcode or SKU actually matches the scanned barcode, so a paired phone cannot target (and
  // overwrite name/price/barcode of) an arbitrary product.
  const draftKey = normalizeKey(draft.barcode);
  const claimedVariant = draft.existingVariantId
    ? existingVariants.find((v) => v.id === draft.existingVariantId)
    : undefined;
  const claimedIsConsistent =
    claimedVariant !== undefined &&
    (normalizeKey(claimedVariant.barcode) === draftKey || normalizeKey(claimedVariant.sku) === draftKey);
  const matchedExisting =
    (claimedIsConsistent ? claimedVariant : undefined) ??
    existingVariants.find((v) => normalizeKey(v.barcode) === draftKey);

  const isUpdate = Boolean(matchedExisting);

  const upserted = await ctx.ipc.upsertCatalogVariant({
    outletId: draft.outletId,
    ...(isUpdate && matchedExisting ? { variantId: matchedExisting.id, itemId: matchedExisting.itemId } : {}),
    itemName,
    categoryId: categoryId ?? null,
    sku: isUpdate && matchedExisting ? matchedExisting.sku : sku,
    barcode: draft.barcode,
    unitName,
    priceSatang,
    defaultPurchaseCostMicroBaht: costMicroBaht,
    // For new products, `upsertCatalogVariant` writes opening stock directly into inventory_transactions.
    ...(!isUpdate && receiveQtyMilli > 0 ? { initialStockMilli: receiveQtyMilli } : {}),
    active: true,
    performedByUserId: actorUserId,
  });

  // For existing products with incoming stock qty > 0, append an explicit stock adjustment ledger entry.
  if (isUpdate && receiveQtyMilli > 0) {
    await ctx.ipc.adjustInventoryStock({
      outletId: draft.outletId,
      variantId: upserted.id,
      transactionType: 'ADJUSTMENT',
      quantityDeltaMilli: receiveQtyMilli,
      referenceType: 'STAFF_MOBILE_DRAFT',
      referenceId: draft.draftId,
      performedByUserId: actorUserId,
    });
  }

  // Persist captured product photo if provided on the draft.
  // Non-fatal after catalog + stock commit so a photo-write failure can never leave the draft
  // PENDING and cause stock doubling if the operator retries approval.
  let imageSaveWarning: string | undefined;
  if (draft.imageDataUrl) {
    try {
      await ctx.saveOrRemoveProductImage(upserted.id, draft.imageDataUrl, actorUserId);
    } catch (err) {
      imageSaveWarning = err instanceof Error ? err.message : String(err);
    }
  }

  const [hydrated] = ctx.hydrateCatalogVariantImages([upserted]);
  const updatedDraft = ctx.staffScannerStore.markDraftApproved(draft.draftId, {
    reviewedByUserId: actorUserId,
    approvedVariantId: upserted.id,
    approvedImageUrl: hydrated?.imageUrl ?? null,
    patch: {
      itemName,
      sku: upserted.sku,
      categoryId: categoryId ?? null,
      categoryName,
      unitName,
      priceSatang,
      costMicroBaht,
      receiveQtyMilli,
      notes,
    },
  });

  return {
    draft: updatedDraft,
    variant: hydrated ?? upserted,
    ...(imageSaveWarning ? { imageSaveWarning } : {}),
  };
}

function buildStateResponse(ctx: ServerRouteContext) {
  const config = ctx.staffScannerStore.getConfig();
  const status = ctx.staffScannerServer.getRuntimeStatus(config);
  const devices = ctx.staffScannerStore.listDevices();
  const drafts = ctx.staffScannerStore.listDrafts({ status: 'ALL' });
  const pendingCount = ctx.staffScannerStore.getPendingDraftsCount();
  const masterDictionaryCount = ctx.staffScannerStore.getMasterDictionaryCount();
  return {
    config,
    status,
    devices,
    drafts,
    pendingCount,
    masterDictionaryCount,
  };
}

export async function tryHandleStaffScannerRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  if (!url.pathname.startsWith('/api/staff-scanner')) {
    return false;
  }

  if (method === 'GET' && url.pathname === '/api/staff-scanner/state') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    ctx.sendJson(res, 200, buildStateResponse(ctx));
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<Partial<StaffScannerConfigDto>>(req);
    const config = ctx.staffScannerStore.updateConfig(body);
    await ctx.staffScannerServer.syncWithConfig(config);
    ctx.sendJson(res, 200, { ok: true, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/rotate-pairing') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    ctx.staffScannerStore.rotatePairingCode();
    ctx.sendJson(res, 200, { ok: true, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/devices/revoke') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<{ deviceId?: string }>(req);
    const device = ctx.staffScannerStore.revokeDevice(String(body.deviceId ?? ''));
    ctx.sendJson(res, 200, { ok: true, device, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/master-catalog/import') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{ csvText?: string }>(req);
    const csvText = String(body.csvText ?? '');
    if (!csvText.trim()) {
      throw new Error('HTTP 400 Bad Request: กรุณาเลือกไฟล์ CSV ที่มีข้อมูลสินค้า');
    }
    const importRes = ctx.staffScannerStore.importMasterCatalogCsv(csvText);
    ctx.sendJson(res, 200, { ok: true, ...importRes, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/master-catalog/clear') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    ctx.staffScannerStore.clearMasterCatalog();
    ctx.sendJson(res, 200, { ok: true, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/drafts/approve') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      draftId?: string;
      overrides?: ApproveDraftOverrides;
    }>(req);
    const draft = ctx.staffScannerStore.getDraftById(String(body.draftId ?? ''));
    if (!draft) {
      throw new Error('HTTP 404 Not Found: ไม่พบรายการร่างที่ต้องการอนุมัติ');
    }
    const actorId = sessionUser?.id ?? 'USR-OWNER-01';
    const approved = await approveSingleDraft(ctx, draft, actorId, body.overrides);
    ctx.sendJson(res, 200, { ok: true, ...approved, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/drafts/approve-all') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      overridesByDraftId?: Record<string, ApproveDraftOverrides> | undefined;
    }>(req);
    const overridesMap = body?.overridesByDraftId ?? {};
    const pending = ctx.staffScannerStore.listDrafts({ status: 'PENDING' });
    const actorId = sessionUser?.id ?? 'USR-OWNER-01';
    let approvedCount = 0;
    const errors: Array<{ draftId: string; error: string }> = [];
    // Process oldest-first so multi-draft sequences preserve chronological order
    for (const draft of [...pending].reverse()) {
      try {
        await approveSingleDraft(ctx, draft, actorId, overridesMap[draft.draftId]);
        approvedCount += 1;
      } catch (err) {
        errors.push({
          draftId: draft.draftId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    ctx.sendJson(res, 200, {
      ok: true,
      approvedCount,
      errors,
      ...buildStateResponse(ctx),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/staff-scanner/drafts/reject') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{ draftId?: string; reason?: string }>(req);
    const actorId = sessionUser?.id ?? 'USR-OWNER-01';
    const draft = ctx.staffScannerStore.markDraftRejected(String(body.draftId ?? ''), {
      reviewedByUserId: actorId,
      reason: body.reason,
    });
    ctx.sendJson(res, 200, { ok: true, draft, ...buildStateResponse(ctx) });
    return true;
  }

  if (method === 'DELETE' && url.pathname.startsWith('/api/staff-scanner/drafts/')) {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const draftId = decodeURIComponent(url.pathname.slice('/api/staff-scanner/drafts/'.length));
    const removed = ctx.staffScannerStore.deleteDraft(draftId);
    ctx.sendJson(res, 200, { ok: true, removed, ...buildStateResponse(ctx) });
    return true;
  }

  return false;
}
