/**
 * RUBE-STOCK-POS v3.3 Modular HTTP Routes: staff-scanner-routes.ts
 * Desktop-only (loopback 127.0.0.1:4173) management & approval routes for
 * the Staff Mobile Barcode Scanner & Draft Product Intake workflow.
 */

import {
  convertPackCostToBaseUnitMicro,
  convertSoldPackToBaseMilli,
} from '../../../../shared-contracts/src/construction.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
} from '../../../../shared-contracts/src/fixed-point.ts';
import {
  normalizeBarcodeKey,
  type StaffProductDraftDto,
  type StaffScannerConfigDto,
} from '../../../../shared-contracts/src/staff-scanner.ts';
import { localizeServerMessage } from '../server-error-i18n.ts';
import { isServerVariantInProfile } from '../server-profile-guard.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

interface ApproveDraftOverrides {
  targetOutletId?: string | undefined;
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
 * In-flight approval guard: tracks BOTH `draftId` and normalized barcode key so double-clicks,
 * concurrent "approve all", or simultaneous approvals of two drafts sharing the same barcode
 * can never race or receive stock twice, and reject/delete are blocked mid-approval.
 */
const approvalsInFlightByDraftId = new Set<string>();
const approvalsInFlightByBarcode = new Set<string>();

function normalizeKey(raw: string | null | undefined): string {
  return normalizeBarcodeKey(raw ?? '').toUpperCase();
}

function assertValidOutletId(ctx: ServerRouteContext, outletId: string): string {
  const clean = outletId.trim();
  const outlets = ctx.ipc.listOutlets();
  if (!clean || !outlets.some((o) => o.id === clean)) {
    throw new Error(`HTTP 400 Bad Request: ไม่พบสาขา/คลังสินค้า '${clean}' ในระบบ`);
  }
  return clean;
}

async function approveSingleDraft(
  ctx: ServerRouteContext,
  draft: StaffProductDraftDto,
  actorUserId: string,
  reqLocale: 'th' | 'lo' | 'en',
  overrides?: ApproveDraftOverrides
) {
  const barcodeLockKey = normalizeKey(draft.barcode);
  if (
    approvalsInFlightByDraftId.has(draft.draftId) ||
    (barcodeLockKey && approvalsInFlightByBarcode.has(barcodeLockKey))
  ) {
    throw new Error('HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่');
  }
  approvalsInFlightByDraftId.add(draft.draftId);
  if (barcodeLockKey) approvalsInFlightByBarcode.add(barcodeLockKey);
  try {
    // Re-read the latest persisted state after acquiring the lock.
    const fresh = ctx.staffScannerStore.getDraftById(draft.draftId) ?? draft;
    return await approveSingleDraftLocked(ctx, fresh, actorUserId, reqLocale, overrides);
  } finally {
    approvalsInFlightByDraftId.delete(draft.draftId);
    if (barcodeLockKey) approvalsInFlightByBarcode.delete(barcodeLockKey);
  }
}

function disambiguateAutoSku(baseSku: string, existingSkusUpper: ReadonlySet<string>): string {
  const trimmed = baseSku.trim().slice(0, 56) || `SKU-${Date.now().toString(36).toUpperCase()}`;
  if (!existingSkusUpper.has(trimmed.toUpperCase())) return trimmed;
  for (let suffix = 2; suffix <= 99; suffix += 1) {
    const candidate = `${trimmed}-${suffix}`;
    if (!existingSkusUpper.has(candidate.toUpperCase())) return candidate;
  }
  return `${trimmed}-${Date.now().toString(36).slice(-4).toUpperCase()}`;
}

async function approveSingleDraftLocked(
  ctx: ServerRouteContext,
  draft: StaffProductDraftDto,
  actorUserId: string,
  reqLocale: 'th' | 'lo' | 'en',
  overrides?: ApproveDraftOverrides
) {
  if (draft.status !== 'PENDING') {
    throw new Error('HTTP 409 Conflict: รายการร่างนี้ถูกตรวจสอบไปแล้ว');
  }

  const targetOutletId = overrides?.targetOutletId?.trim()
    ? assertValidOutletId(ctx, overrides.targetOutletId)
    : draft.outletId || 'OUTLET-HQ';

  const itemName = (overrides?.itemName ?? draft.itemName).trim();
  if (!itemName) {
    throw new Error('HTTP 400 Bad Request: กรุณากรอกชื่อสินค้า');
  }
  const explicitOverrideSku = overrides?.sku !== undefined ? overrides.sku.trim() : '';
  const requestedSku = explicitOverrideSku || draft.sku.trim() || `SKU-${draft.barcode.slice(-10)}`;

  const categoryId = overrides?.categoryId !== undefined ? overrides.categoryId : draft.categoryId;
  const allCategories = ctx.ipc.listCategories();
  if (categoryId && !allCategories.some((c) => c.id === categoryId)) {
    throw new Error('HTTP 400 Bad Request: ไม่พบหมวดหมู่สินค้าที่เลือกในระบบ');
  }
  const resolvedCategoryName =
    (overrides?.categoryName ?? draft.categoryName).trim() ||
    (categoryId ? allCategories.find((c) => c.id === categoryId)?.name ?? '' : '');

  const fiscal = ctx.ipc.getFiscalConfig();
  const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
  const fallbackUnit =
    activeProfile === 'CONSTRUCTION'
      ? fiscal.uiLocale === 'lo'
        ? 'ຖົງ'
        : fiscal.uiLocale === 'en'
          ? 'bag'
          : 'ถุง'
      : activeProfile === 'HOSPITALITY'
        ? fiscal.uiLocale === 'lo'
          ? 'ຈອກ'
          : fiscal.uiLocale === 'en'
            ? 'cup'
            : 'แก้ว'
        : fiscal.uiLocale === 'lo'
          ? 'ອັນ'
          : fiscal.uiLocale === 'en'
            ? 'pcs'
            : 'ชิ้น';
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

  const existingVariants = ctx.ipc.listCatalogVariantsDetailed(targetOutletId);
  const profileScopedVariants = existingVariants.filter((v) =>
    isServerVariantInProfile(v, activeProfile, 'WAREHOUSE')
  );
  const draftKey = normalizeKey(draft.barcode);

  // Construction UOM Pack Barcode check (`variant_uom_packs.barcode`) — strictly gated to CONSTRUCTION profile:
  const matchedUomPackRecord =
    activeProfile === 'CONSTRUCTION' ? ctx.ipc.findUomPackByBarcode(draft.barcode) : null;
  const uomPackParentVariant = matchedUomPackRecord
    ? profileScopedVariants.find((v) => v.id === matchedUomPackRecord.variantId)
    : undefined;

  if (matchedUomPackRecord && draft.mode === 'CREATE' && !draft.matchedUomPack) {
    throw new Error(
      'HTTP 409 Conflict: บาร์โค้ดนี้ถูกใช้งานเป็นบาร์โค้ดแพ็ก (UOM Pack) ของสินค้าอื่นแล้ว ไม่สามารถสร้างสินค้าใหม่ซ้ำได้'
    );
  }

  // Zero-trust: `existingVariantId` comes from the staff phone. Only honour it when that variant's
  // barcode, SKU, or UOM pack barcode actually matches the scanned barcode.
  const claimedVariant = draft.existingVariantId
    ? profileScopedVariants.find((v) => v.id === draft.existingVariantId)
    : undefined;
  const claimedIsConsistent =
    claimedVariant !== undefined &&
    (normalizeKey(claimedVariant.barcode) === draftKey ||
      normalizeKey(claimedVariant.sku) === draftKey ||
      (uomPackParentVariant !== undefined && uomPackParentVariant.id === claimedVariant.id));

  const isUomPackReceive = Boolean(matchedUomPackRecord && uomPackParentVariant);
  const matchedExisting = isUomPackReceive
    ? uomPackParentVariant
    : (claimedIsConsistent ? claimedVariant : undefined) ??
      profileScopedVariants.find((v) => normalizeKey(v.barcode) === draftKey) ??
      profileScopedVariants.find((v) => normalizeKey(v.sku) === draftKey);

  const isUpdate = Boolean(matchedExisting);

  // Resolve SKU safely: preserve existing SKU on UPDATE; validate/disambiguate on CREATE.
  let finalSku: string;
  if (isUpdate && matchedExisting) {
    finalSku = matchedExisting.sku;
  } else {
    const existingSkusUpper = new Set(existingVariants.map((v) => v.sku.trim().toUpperCase()));
    if (explicitOverrideSku && existingSkusUpper.has(explicitOverrideSku.toUpperCase())) {
      throw new Error('HTTP 409 Conflict: รหัส SKU นี้มีอยู่ในระบบแล้ว กรุณาระบุรหัส SKU อื่น');
    }
    finalSku = disambiguateAutoSku(requestedSku, existingSkusUpper);
  }

  // Preserve existing barcode when matched by SKU or UOM Pack so UPDATE never overwrites it.
  let finalBarcode: string | null = draft.barcode;
  if (isUpdate && matchedExisting) {
    if (isUomPackReceive) {
      finalBarcode = matchedExisting.barcode ?? null;
    } else if (
      normalizeKey(matchedExisting.sku) === draftKey &&
      normalizeKey(matchedExisting.barcode) !== draftKey
    ) {
      finalBarcode = matchedExisting.barcode ?? null;
    }
  }

  // Convert UOM pack receive quantity & unit cost into base-unit MilliUnit & MicroBaht.
  let effectiveReceiveBaseQtyMilli = receiveQtyMilli;
  let effectiveReceiveBaseUnitCostMicroBaht = costMicroBaht;
  if (isUomPackReceive && matchedUomPackRecord && matchedExisting) {
    effectiveReceiveBaseQtyMilli =
      receiveQtyMilli > 0
        ? convertSoldPackToBaseMilli(receiveQtyMilli, matchedUomPackRecord.conversionFactorMilli)
        : 0;
    effectiveReceiveBaseUnitCostMicroBaht =
      costMicroBaht > 0
        ? convertPackCostToBaseUnitMicro(
            costMicroBaht,
            matchedUomPackRecord.conversionFactorMilli
          )
        : matchedExisting.averageCostMicroBaht || matchedExisting.defaultPurchaseCostMicroBaht || 0;
  }

  // Atomic 1-transaction Catalog Upsert + MAC recalculation + PO_RECEIVE stock receipt (`C-1` + `C-2`).
  const upserted = await ctx.ipc.upsertCatalogVariant({
    outletId: targetOutletId,
    ...(isUpdate && matchedExisting
      ? {
          variantId: matchedExisting.id,
          itemId: matchedExisting.itemId,
          variantName: matchedExisting.variantName,
          isComposite: matchedExisting.isComposite,
          useProduction: matchedExisting.useProduction,
          isWeightedScale: matchedExisting.isWeightedScale,
          lowStockThresholdMilli: matchedExisting.lowStockThresholdMilli,
          optimalStockMilli: matchedExisting.optimalStockMilli,
          active: matchedExisting.active,
        }
      : { active: true }),
    itemName: isUomPackReceive && matchedExisting ? matchedExisting.itemName : itemName,
    categoryId:
      isUomPackReceive && matchedExisting ? (matchedExisting.categoryId ?? null) : (categoryId ?? null),
    sku: finalSku,
    barcode: finalBarcode,
    unitName: isUomPackReceive && matchedExisting ? matchedExisting.unitName : unitName,
    priceSatang: isUomPackReceive && matchedExisting ? matchedExisting.priceSatang : priceSatang,
    defaultPurchaseCostMicroBaht:
      isUomPackReceive && matchedExisting
        ? matchedExisting.defaultPurchaseCostMicroBaht
        : costMicroBaht,
    ...(effectiveReceiveBaseQtyMilli > 0
      ? {
          receiveStockDeltaMilli: effectiveReceiveBaseQtyMilli,
          receiveStockUnitCostMicroBaht: effectiveReceiveBaseUnitCostMicroBaht,
          receiveStockReferenceType: 'STAFF_MOBILE_DRAFT',
          receiveStockReferenceId: draft.draftId,
        }
      : {}),
    performedByUserId: actorUserId,
  });

  // Persist captured product photo if provided on the draft (stored as binary in `draft-images/`).
  // Non-fatal after catalog + stock commit so a photo-write failure can never leave the draft
  // PENDING and cause stock doubling if the operator retries approval.
  let imageSaveWarning: string | undefined;
  const pendingPhotoDataUrl = ctx.staffScannerStore.readPendingDraftImageDataUrl(draft.draftId);
  if (pendingPhotoDataUrl) {
    try {
      await ctx.saveOrRemoveProductImage(upserted.id, pendingPhotoDataUrl, actorUserId);
    } catch (err) {
      const rawWarn = err instanceof Error ? err.message : String(err);
      imageSaveWarning = localizeServerMessage(rawWarn, reqLocale);
    }
  }

  const [hydrated] = ctx.hydrateCatalogVariantImages([upserted]);
  const updatedDraft = ctx.staffScannerStore.markDraftApproved(draft.draftId, {
    reviewedByUserId: actorUserId,
    approvedVariantId: upserted.id,
    approvedImageUrl: hydrated?.imageUrl ?? null,
    patch: {
      outletId: targetOutletId,
      itemName: upserted.itemName,
      sku: upserted.sku,
      categoryId: upserted.categoryId ?? null,
      categoryName: resolvedCategoryName,
      unitName: upserted.unitName,
      priceSatang: upserted.priceSatang,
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
  const imagesMap = ctx.getProductImagesMap();
  // Dynamically hydrate `approvedImageUrl` from live catalog images map and sign `draftImageUrl`
  // with an HMAC token so `<img src="...">` works cleanly under `enforceApiSessionAuth` and Tauri.
  const drafts = ctx.staffScannerStore
    .listDrafts({ status: 'ALL', imageUrlPrefix: '/api/staff-scanner/draft-image/' })
    .map((d) => {
      if (d.status === 'PENDING' && d.draftImageUrl) {
        const sig = ctx.signStaffDraftImageToken(d.draftId);
        return {
          ...d,
          draftImageUrl: `${d.draftImageUrl}?sig=${sig}`,
        };
      }
      if (d.status === 'APPROVED' && d.approvedVariantId) {
        const fname = imagesMap[d.approvedVariantId];
        return {
          ...d,
          approvedImageUrl: fname ? `/api/catalog/image/${encodeURIComponent(fname)}` : null,
        };
      }
      return d;
    });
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

  const reqLocale = ctx.getSafeRequestLocale(req);

  if (method === 'GET' && url.pathname.startsWith('/api/staff-scanner/draft-image/')) {
    await ctx.ensureSeededIfAppropriate();
    let draftId = '';
    try {
      draftId = decodeURIComponent(url.pathname.slice('/api/staff-scanner/draft-image/'.length));
    } catch {
      draftId = '';
    }
    const sig = url.searchParams.get('sig') ?? '';
    const hasValidSig = Boolean(draftId && sig && ctx.verifyStaffDraftImageToken(draftId, sig));
    if (!hasValidSig) {
      ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    }
    const img = draftId ? ctx.staffScannerStore.readPendingDraftImage(draftId) : null;
    if (!img) {
      ctx.sendJson(res, 404, { error: 'Draft image not found' });
      return true;
    }
    ctx.setCorsHeaders(res, req);
    res.writeHead(200, {
      'Content-Type': img.mime,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(img.buf);
    return true;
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
    if (body.defaultOutletId !== undefined && body.defaultOutletId.trim()) {
      body.defaultOutletId = assertValidOutletId(ctx, body.defaultOutletId);
    }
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
    const approved = await approveSingleDraft(ctx, draft, actorId, reqLocale, body.overrides);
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
        await approveSingleDraft(ctx, draft, actorId, reqLocale, overridesMap[draft.draftId]);
        approvedCount += 1;
      } catch (err) {
        const rawErr = err instanceof Error ? err.message : String(err);
        errors.push({
          draftId: draft.draftId,
          error: localizeServerMessage(rawErr, reqLocale),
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
    const draftId = String(body.draftId ?? '');
    if (approvalsInFlightByDraftId.has(draftId)) {
      throw new Error('HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่');
    }
    const actorId = sessionUser?.id ?? 'USR-OWNER-01';
    const draft = ctx.staffScannerStore.markDraftRejected(draftId, {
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
    if (approvalsInFlightByDraftId.has(draftId)) {
      throw new Error('HTTP 409 Conflict: รายการร่างนี้กำลังถูกอนุมัติอยู่');
    }
    const removed = ctx.staffScannerStore.deleteDraft(draftId);
    ctx.sendJson(res, 200, { ok: true, removed, ...buildStateResponse(ctx) });
    return true;
  }

  return false;
}
