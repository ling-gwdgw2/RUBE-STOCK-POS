/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: catalog-kds-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UpsertCatalogVariantInput } from '../../../../core-engine/src/runtime/sqlite-engine.ts';
import type { ComponentRole } from '../../../../shared-contracts/src/ipc-commands.ts';
import {
  assertServerProfileFeature,
  isServerKdsTicketInProfile,
} from '../server-profile-guard.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandleCatalogAndKdsRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 5. Kitchen Display System (KDS)
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname === '/api/kds/tickets') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const includeServed = url.searchParams.get('includeServed') === 'true';
    const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
    const tickets = ctx.ipc
      .listKitchenOrdersAllStations(outletId, includeServed)
      .filter((t) => isServerKdsTicketInProfile(t, activeProfile));
    ctx.sendJson(res, 200, { tickets });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/kds/bump') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableKitchenDisplaySystem',
      'ระบบจอครัว/จอลานจัดวัสดุไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน'
    );
    const body = await ctx.readJsonBody<{
      kitchenOrderId: string;
      ackedSequenceId: number;
      newStatus: 'PREPARING' | 'READY' | 'SERVED';
    }>(req);
    const kdsRes = await ctx.ipc.acknowledgeAndAdvanceKdsOrder({
      terminalId: ctx.resolveTerminalId(req),
      kitchenOrderId: String(body.kitchenOrderId),
      ackedSequenceId: Number(body.ackedSequenceId),
      newStatus: body.newStatus,
    });
    ctx.sendJson(res, 200, kdsRes);
    return true;
  }

  // ----------------------------------------------------------------------
  // 6. Master Catalog, Product Images, Categories, Suppliers & Modifier Groups CRUD
  // ----------------------------------------------------------------------
  if (method === 'GET' && url.pathname.startsWith('/api/catalog/image/')) {
    const rawName = decodeURIComponent(url.pathname.slice('/api/catalog/image/'.length));
    if (!/^[A-Za-z0-9._-]+$/.test(rawName) || /^\.+$/.test(rawName)) {
      ctx.sendJson(res, 400, { error: 'Invalid image filename' });
      return true;
    }
    const resolvedBase = path.resolve(ctx.productImagesDir);
    const fullPath = path.resolve(resolvedBase, rawName);
    if (!fullPath.startsWith(`${resolvedBase}${path.sep}`) || !fs.existsSync(fullPath)) {
      ctx.sendJson(res, 404, { error: 'Image not found' });
      return true;
    }
    const ext = path.extname(fullPath).toLowerCase();
    if (ext !== '.jpg' && ext !== '.jpeg' && ext !== '.png' && ext !== '.webp') {
      ctx.sendJson(res, 404, { error: 'Image not found' });
      return true;
    }
    const mime =
      ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg';
    ctx.setCorsHeaders(res, req);
    res.writeHead(200, {
      'Content-Type': mime,
      'Cache-Control': 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(fs.readFileSync(fullPath));
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/catalog') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    ctx.sendJson(res, 200, {
      variants: ctx.hydrateCatalogVariantImages(
        ctx.ipc.listCatalogVariantsDetailed(outletId)
      ),
      categories: ctx.ipc.listCategories(),
      suppliers: ctx.ipc.listSuppliers(),
      modifierGroups: ctx.ipc.listModifierGroupsWithModifiers(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/variant') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<UpsertCatalogVariantInput>(req);
    const variant = await ctx.ipc.upsertCatalogVariant({
      ...body,
      performedByUserId: sessionUser?.id ?? body.performedByUserId ?? 'USR-OWNER-01',
    });
    const [hydrated] = ctx.hydrateCatalogVariantImages([variant]);
    ctx.sendJson(res, 200, { variant: hydrated ?? variant });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/catalog/variant') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      variantId: string;
      performedByUserId?: string;
    }>(req);
    const actorId = sessionUser?.id ?? body.performedByUserId ?? 'USR-OWNER-01';
    const delRes = await ctx.ipc.deleteCatalogVariant(String(body.variantId ?? ''), actorId);
    await ctx.saveOrRemoveProductImage(delRes.variantId, null, actorId).catch(() => {});
    ctx.sendJson(res, 200, { ok: true, ...delRes });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/variant-image') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      variantId: string;
      dataUrl: string | null;
      actorUserId?: string;
    }>(req);
    const imageUrl = await ctx.saveOrRemoveProductImage(
      String(body.variantId ?? ''),
      body.dataUrl ?? null,
      sessionUser?.id ?? body.actorUserId ?? 'USR-OWNER-01'
    );
    ctx.sendJson(res, 200, { ok: true, variantId: body.variantId, imageUrl });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/category') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      id?: string;
      name: string;
      displayColor?: string;
      kitchenStation?: string;
      sortOrder?: number;
    }>(req);
    const category = await ctx.ipc.upsertCategory(body);
    ctx.sendJson(res, 200, { category, categories: ctx.ipc.listCategories() });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/catalog/category') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{ id: string }>(req);
    const delRes = await ctx.ipc.deleteCategory(String(body.id ?? ''));
    ctx.sendJson(res, 200, {
      ok: true,
      ...delRes,
      categories: ctx.ipc.listCategories(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/supplier') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      id?: string;
      code: string;
      name: string;
      taxId?: string | null;
      phone?: string | null;
    }>(req);
    const supplier = await ctx.ipc.upsertSupplier(body);
    ctx.sendJson(res, 200, { supplier });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/modifier-group') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableRoleBasedModifiers',
      'ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
    );
    const body = await ctx.readJsonBody<{
      id?: string;
      name: string;
      selectionType: 'SINGLE' | 'MULTIPLE';
      minSelections?: number;
      maxSelections?: number;
    }>(req);
    const group = await ctx.ipc.upsertModifierGroup(body);
    ctx.sendJson(res, 200, {
      group,
      modifierGroups: ctx.ipc.listModifierGroupsWithModifiers(),
    });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/catalog/modifier-group') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableRoleBasedModifiers',
      'ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
    );
    const body = await ctx.readJsonBody<{ id: string }>(req);
    await ctx.ipc.deleteModifierGroup(body.id);
    ctx.sendJson(res, 200, {
      ok: true,
      modifierGroups: ctx.ipc.listModifierGroupsWithModifiers(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/catalog/modifier') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableRoleBasedModifiers',
      'ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
    );
    const body = await ctx.readJsonBody<{
      id?: string;
      modifierGroupId: string;
      name: string;
      priceDeltaSatang: number;
      modifierMode: 'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS';
      componentVariantId?: string | null;
      quantityDeltaMilli?: number;
      targetComponentRole?: ComponentRole | null;
      scaleBasisPoints?: number;
      sortOrder?: number;
    }>(req);
    const modifier = await ctx.ipc.upsertModifierItem(body);
    ctx.sendJson(res, 200, {
      modifier,
      modifierGroups: ctx.ipc.listModifierGroupsWithModifiers(),
    });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/catalog/modifier') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableRoleBasedModifiers',
      'ระบบตัวเลือกเสริม (Modifiers) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
    );
    const body = await ctx.readJsonBody<{ id: string }>(req);
    await ctx.ipc.deleteModifierItem(body.id);
    ctx.sendJson(res, 200, {
      ok: true,
      modifierGroups: ctx.ipc.listModifierGroupsWithModifiers(),
    });
    return true;
  }


  return false;
}
