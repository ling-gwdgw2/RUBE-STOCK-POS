/**
 * RUBE-STOCK-POS v3.2 Modular HTTP Routes: construction-routes.ts
 *
 * Exposes REST endpoints for Construction Materials Mode (`CONSTRUCTION`):
 * - Variant Specs, Multi-UOM Packs, 3-Tier & Quantity-Break Pricing, Bulk Price Updates
 * - Customers & Multi-Site Contractor Projects + Live AR Summaries
 * - Material Area Estimator & Serial / Tile Lot / Paint-Tint Lookup
 * - Quotations (`QT-`), Partial Deliveries (`DN-` + Yard Picking), AR Invoices / Multi-Invoice Split+WHT Payments (`AR-RCP-`) / Billing Statements (`BL-`) / Aging Report
 * - Partial Returns & Credit Notes (`CN-`) with Mandatory Manager Override
 */

import type {
  ArPaymentAllocationInput,
  ArPaymentLegInput,
  BulkPriceUpdateInput,
  CustomerPriceTier,
  QuotationItemInput,
  SalesReturnItemInput,
  YardStationCode,
} from '../../../../shared-contracts/src/construction.ts';
import type { TaxMode } from '../../../../shared-contracts/src/fixed-point.ts';
import {
  sanitizeSalesReturnForRole,
  sanitizeSalesReturnsForRole,
} from '../server-rbac-sanitizers.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';
import { assertServerProfileFeature } from '../server-profile-guard.ts';

export async function tryHandleConstructionRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;
  if (!url.pathname.startsWith('/api/construction/')) {
    return false;
  }

  await ctx.ensureSeededIfAppropriate();
  assertServerProfileFeature(
    ctx.ipc.getVerifiedBusinessProfileMode(),
    'enableConstructionSuite',
    'ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น'
  );

  // 1. Unified Construction Bootstrap Bundle
  if (method === 'GET' && url.pathname === '/api/construction/bootstrap') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const isKitchenOnly = sessionUser?.role === 'KITCHEN';
    ctx.sendJson(res, 200, {
      specs: ctx.ipc.listVariantConstructionSpecs(),
      uomPacks: ctx.ipc.listVariantUomPacks(),
      priceTiers: isKitchenOnly ? [] : ctx.ipc.listVariantPriceTiers(),
      customers: isKitchenOnly ? [] : ctx.ipc.listCustomers(),
      projects: isKitchenOnly ? [] : ctx.ipc.listCustomerProjects(),
      pendingPickups: ctx.ipc.listPendingCustomerPickupsByVariant(outletId),
    });
    return true;
  }

  // 2. Variant Construction Specs
  if (method === 'POST' && url.pathname === '/api/construction/specs') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      variantId: string;
      brand?: string;
      specSummary?: string;
      dimensionText?: string;
      yardStation?: YardStationCode;
      binLocation?: string;
      weightGramsPerBaseUnit?: number;
      coverageMilliPerUnit?: number;
      allowCutToLength?: boolean;
      cuttingFeePerCutSatang?: number;
      requireSerialOrLot?: boolean;
      defaultWarrantyDays?: number;
      minMarginBps?: number;
      blockBelowCost?: boolean;
    }>(req);
    const variantId = String(body.variantId ?? '');
    let minMarginBps = Number(body.minMarginBps ?? 0);
    let blockBelowCost = body.blockBelowCost !== false;
    if (sessionUser?.role === 'WAREHOUSE') {
      const existingSpec = ctx.ipc
        .listVariantConstructionSpecs()
        .find((s) => s.variantId === variantId);
      const baseMinMargin = existingSpec?.minMarginBps ?? 0;
      const baseBlockBelow = existingSpec?.blockBelowCost ?? true;
      const attemptedMarginChange =
        body.minMarginBps !== undefined && Number(body.minMarginBps) !== baseMinMargin;
      const attemptedFloorChange =
        body.blockBelowCost !== undefined && Boolean(body.blockBelowCost) !== baseBlockBelow;
      if (attemptedMarginChange || attemptedFloorChange) {
        throw new Error(
          'HTTP 403 Forbidden: เฉพาะผู้จัดการหรือเจ้าของร้านเท่านั้นที่สามารถแก้ไขเพดานราคาขั้นต่ำ (minMarginBps / blockBelowCost)'
        );
      }
      minMarginBps = baseMinMargin;
      blockBelowCost = baseBlockBelow;
    }
    const spec = await ctx.ipc.upsertVariantConstructionSpec({
      variantId,
      brand: String(body.brand ?? ''),
      specSummary: String(body.specSummary ?? ''),
      dimensionText: String(body.dimensionText ?? ''),
      yardStation: body.yardStation ?? 'NONE',
      binLocation: String(body.binLocation ?? ''),
      weightGramsPerBaseUnit: Number(body.weightGramsPerBaseUnit ?? 0),
      coverageMilliPerUnit: Number(body.coverageMilliPerUnit ?? 0),
      allowCutToLength: Boolean(body.allowCutToLength),
      cuttingFeePerCutSatang: Number(body.cuttingFeePerCutSatang ?? 0),
      requireSerialOrLot: Boolean(body.requireSerialOrLot),
      defaultWarrantyDays: Number(body.defaultWarrantyDays ?? 0),
      minMarginBps,
      blockBelowCost,
      actorUserId: sessionUser?.id ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, { spec });
    return true;
  }

  // 3. Multi-UOM Packs
  if (method === 'GET' && url.pathname === '/api/construction/uom-packs') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const variantId = url.searchParams.get('variantId') || undefined;
    const barcode = url.searchParams.get('barcode') || undefined;
    if (barcode) {
      ctx.sendJson(res, 200, { pack: ctx.ipc.findUomPackByBarcode(barcode) });
      return true;
    }
    ctx.sendJson(res, 200, { uomPacks: ctx.ipc.listVariantUomPacks(variantId) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/uom-packs') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      id?: string;
      variantId: string;
      uomName: string;
      conversionFactorMilli: number;
      barcode?: string | null;
      retailPriceSatang: number;
      contractorPriceSatang?: number | null;
      wholesalePriceSatang?: number | null;
      canSell?: boolean;
      canPurchase?: boolean;
      isDefaultSell?: boolean;
      isDefaultPurchase?: boolean;
      sortOrder?: number;
      active?: boolean;
    }>(req);
    const pack = await ctx.ipc.upsertVariantUomPack(body);
    ctx.sendJson(res, 200, { pack, uomPacks: ctx.ipc.listVariantUomPacks(body.variantId) });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/construction/uom-packs') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const packId = url.searchParams.get('id') ?? '';
    if (!packId.trim()) {
      throw new Error('HTTP 400 UOM pack id is required');
    }
    await ctx.ipc.deleteVariantUomPack(packId);
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  // 4. 3-Tier & Quantity-Break Pricing + Bulk Price Update
  if (method === 'GET' && url.pathname === '/api/construction/price-tiers') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const variantId = url.searchParams.get('variantId') || undefined;
    ctx.sendJson(res, 200, { priceTiers: ctx.ipc.listVariantPriceTiers(variantId) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/price-tiers') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      id?: string;
      variantId: string;
      uomPackId?: string | null;
      priceTier: CustomerPriceTier;
      minQtyMilli: number;
      unitPriceSatang: number;
    }>(req);
    const tier = await ctx.ipc.upsertVariantPriceTier(body);
    ctx.sendJson(res, 200, {
      tier,
      priceTiers: ctx.ipc.listVariantPriceTiers(body.variantId),
    });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/construction/price-tiers') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const id = url.searchParams.get('id') ?? '';
    if (!id.trim()) {
      throw new Error('HTTP 400 Price tier rule id is required');
    }
    await ctx.ipc.deleteVariantPriceTier(id);
    ctx.sendJson(res, 200, { ok: true });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/bulk-price-update') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<BulkPriceUpdateInput>(req);
    const result = await ctx.ipc.executeBulkPriceUpdate({
      ...body,
      performedByUserId: sessionUser?.id ?? body.performedByUserId ?? 'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, { result });
    return true;
  }

  // 5. Customers & Multi-Site Contractor Projects
  if (method === 'GET' && url.pathname === '/api/construction/customers') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const search = url.searchParams.get('search') || undefined;
    const includeInactive = url.searchParams.get('includeInactive') === '1';
    ctx.sendJson(res, 200, { customers: ctx.ipc.listCustomers(search, includeInactive) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/customers') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<Parameters<typeof ctx.ipc.upsertCustomer>[0]>(req);
    // CASHIER cannot grant, modify, downgrade, or deactivate credit/tier/term fields without Manager Override
    if (sessionUser?.role === 'CASHIER') {
      const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
      if (!managerUserId) {
        const existingCustomer = body.id?.trim()
          ? ctx.ipc.listCustomers(undefined, true).find((c) => c.id === body.id!.trim())
          : undefined;
        if (existingCustomer) {
          const changedCreditEnabled =
            body.creditEnabled !== undefined &&
            Boolean(body.creditEnabled) !== existingCustomer.creditEnabled;
          const changedCreditLimit =
            body.creditLimitSatang !== undefined &&
            Number(body.creditLimitSatang) !== existingCustomer.creditLimitSatang;
          const changedTermDays =
            body.paymentTermDays !== undefined &&
            Number(body.paymentTermDays) !== existingCustomer.paymentTermDays;
          const changedTier =
            body.priceTier !== undefined && body.priceTier !== existingCustomer.priceTier;
          const deactivated = body.active === false && existingCustomer.active;
          if (
            changedCreditEnabled ||
            changedCreditLimit ||
            changedTermDays ||
            changedTier ||
            deactivated
          ) {
            throw new Error(
              'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อแก้ไขวงเงินเครดิต เงื่อนไขชำระ เรทราคา หรือปิดใช้งานลูกค้า'
            );
          }
          // Preserve sensitive fields on cashier contact-only edits so omitted fields cannot wipe credit/tier
          body.creditEnabled = existingCustomer.creditEnabled;
          body.creditLimitSatang = existingCustomer.creditLimitSatang;
          body.paymentTermDays = existingCustomer.paymentTermDays;
          body.priceTier = existingCustomer.priceTier;
          body.active = existingCustomer.active;
        } else if (
          body.creditEnabled ||
          (body.creditLimitSatang ?? 0) > 0 ||
          (body.paymentTermDays !== undefined && body.paymentTermDays > 0) ||
          (body.priceTier && body.priceTier !== 'RETAIL') ||
          body.active === false
        ) {
          throw new Error(
            'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องขอรหัสอนุมัติ PIN ผู้จัดการเมื่อเปิดวงเงินเครดิตหรือตั้งเรทราคาช่าง/ขายส่ง'
          );
        }
      }
    }
    const customer = await ctx.ipc.upsertCustomer(body);
    ctx.sendJson(res, 200, { customer, customers: ctx.ipc.listCustomers() });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/customers/ar-summary') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const customerId = url.searchParams.get('customerId') ?? '';
    if (!customerId.trim()) {
      throw new Error('HTTP 400 customerId is required');
    }
    ctx.sendJson(res, 200, { summary: ctx.ipc.getCustomerArSummary(customerId.trim()) });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/projects') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const customerId = url.searchParams.get('customerId') || undefined;
    ctx.sendJson(res, 200, { projects: ctx.ipc.listCustomerProjects(customerId) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/projects') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<Parameters<typeof ctx.ipc.upsertCustomerProject>[0]>(req);
    const project = await ctx.ipc.upsertCustomerProject(body);
    ctx.sendJson(res, 200, {
      project,
      projects: ctx.ipc.listCustomerProjects(body.customerId),
    });
    return true;
  }

  // 6. Material Estimator, Serial/Lot/Tint Search & Pending Pickups
  if (method === 'POST' && url.pathname === '/api/construction/estimate-area') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      variantId: string;
      areaSqmMilli: number;
      wasteBps?: number;
      coverageMilliOverride?: number;
    }>(req);
    const estimate = ctx.ipc.estimateMaterialQuantity(body);
    ctx.sendJson(res, 200, { estimate });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/serial-tint-search') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const query = url.searchParams.get('q') ?? '';
    ctx.sendJson(res, 200, {
      matches: ctx.ipc.searchSerialLotOrTintHistory(outletId, query, 50),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/pending-pickups') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    ctx.sendJson(res, 200, {
      pendingPickups: ctx.ipc.listPendingCustomerPickupsByVariant(outletId),
    });
    return true;
  }

  // 7. Quotations (`QT-`)
  if (method === 'GET' && url.pathname === '/api/construction/quotations') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const quotationId = url.searchParams.get('id');
    if (quotationId) {
      ctx.sendJson(res, 200, { quotation: ctx.ipc.getQuotationById(quotationId) });
      return true;
    }
    ctx.sendJson(res, 200, { quotations: ctx.ipc.listQuotations(outletId, 50) });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/quotations') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      id?: string;
      outletId?: string;
      customerId?: string | null;
      projectId?: string | null;
      customerNameOverride?: string;
      siteAddress?: string;
      priceTier?: CustomerPriceTier;
      taxMode?: TaxMode;
      discountSatang?: number;
      deliveryFeeSatang?: number;
      deliveryFeeTaxable?: boolean;
      validDays?: number;
      validUntilIso?: string;
      status?: 'DRAFT' | 'SENT' | 'CANCELLED';
      notes?: string;
      items: QuotationItemInput[];
    }>(req);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    const isCashierWithoutOverride =
      (sessionUser?.role === 'CASHIER' || (ctx.enforceApiSessionAuth && !sessionUser)) &&
      !managerUserId;
    const quotation = await ctx.ipc.upsertQuotation({
      ...body,
      createdByUserId: sessionUser?.id ?? 'USR-CASHIER-01',
      ...(managerUserId ? { authorizedByManagerId: managerUserId } : {}),
      enforceCashierQuotationPolicy: isCashierWithoutOverride,
    });
    ctx.sendJson(res, 200, { quotation });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/quotations/status') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      quotationId: string;
      outletId?: string;
      status: 'DRAFT' | 'SENT' | 'EXPIRED' | 'CANCELLED';
    }>(req);
    const quotation = await ctx.ipc.updateQuotationStatus(
      body.quotationId,
      body.status,
      body.outletId
    );
    ctx.sendJson(res, 200, { quotation });
    return true;
  }

  // 8. Partial Deliveries (`DN-`) & Remaining Order Deliveries
  if (method === 'GET' && url.pathname === '/api/construction/deliveries/remaining') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const salesOrderId = url.searchParams.get('salesOrderId') || undefined;
    ctx.sendJson(res, 200, {
      remainingLines: ctx.ipc.listOrderRemainingDeliveries(outletId, salesOrderId),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/deliveries') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const salesOrderId = url.searchParams.get('salesOrderId') || undefined;
    const deliveryId = url.searchParams.get('id');
    if (deliveryId) {
      ctx.sendJson(res, 200, { delivery: ctx.ipc.getDeliveryOrderById(deliveryId) });
      return true;
    }
    ctx.sendJson(res, 200, {
      deliveries: ctx.ipc.listDeliveryOrders(outletId, salesOrderId, 50),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/deliveries') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      salesOrderId: string;
      outletId?: string;
      idempotencyKey?: string;
      siteAddress?: string;
      driverOrPlate?: string;
      receiverName?: string;
      status?: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED';
      enqueueYardPicking?: boolean;
      notes?: string;
      items: Array<{ salesOrderItemId: string; deliveredSoldQtyMilli: number }>;
    }>(req);
    const delivery = await ctx.ipc.createPartialDelivery({
      ...body,
      createdByUserId: sessionUser?.id ?? 'USR-CASHIER-01',
    });
    ctx.sendJson(res, 200, { delivery });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/deliveries/status') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER', 'WAREHOUSE', 'KITCHEN']);
    const body = await ctx.readJsonBody<{
      deliveryOrderId: string;
      outletId?: string;
      status: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
      receiverName?: string;
    }>(req);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    const allowCancel =
      !sessionUser ||
      sessionUser.role === 'OWNER' ||
      sessionUser.role === 'MANAGER' ||
      Boolean(managerUserId);
    const delivery = await ctx.ipc.updateDeliveryOrderStatus({
      ...body,
      allowCancel,
    });
    ctx.sendJson(res, 200, { delivery });
    return true;
  }

  // 9. Accounts Receivable (`ar_invoices`, `ar_payments`, `ar_billing_statements`, `ar/aging`)
  if (method === 'GET' && url.pathname === '/api/construction/ar/invoices') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const customerId = url.searchParams.get('customerId') || undefined;
    const projectId = url.searchParams.get('projectId') || undefined;
    const openOnly = url.searchParams.get('openOnly') === '1';
    const overdueOnly = url.searchParams.get('overdueOnly') === '1';
    ctx.sendJson(res, 200, {
      invoices: ctx.ipc.listArInvoices({
        outletId,
        customerId,
        projectId,
        openOnly,
        overdueOnly,
      }),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/ar/payments') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const customerId = url.searchParams.get('customerId') || undefined;
    ctx.sendJson(res, 200, {
      payments: ctx.ipc.listArPayments(outletId, customerId, 50),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/ar/payments') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      terminalId?: string;
      shiftId?: string;
      idempotencyKey?: string;
      customerId: string;
      legs: ArPaymentLegInput[];
      whtDeductedSatang?: number;
      whtCertificateRef?: string;
      settlementDiscountSatang?: number;
      allocations: ArPaymentAllocationInput[];
      notes?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const terminalId = ctx.resolveTerminalId(req, body.terminalId);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    const isCashierWithoutOverride =
      (sessionUser?.role === 'CASHIER' || (ctx.enforceApiSessionAuth && !sessionUser)) &&
      !managerUserId;

    if (!body.shiftId) {
      await ctx.ensureActiveShiftOpen(outletId, terminalId, sessionUser?.id);
    }

    const payment = await ctx.ipc.recordArPayment({
      outletId,
      terminalId,
      ...(body.shiftId ? { shiftId: body.shiftId } : {}),
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      customerId: body.customerId,
      legs: body.legs ?? [],
      whtDeductedSatang: body.whtDeductedSatang ?? 0,
      ...(body.whtCertificateRef !== undefined
        ? { whtCertificateRef: body.whtCertificateRef }
        : {}),
      settlementDiscountSatang: body.settlementDiscountSatang ?? 0,
      allocations: body.allocations ?? [],
      ...(body.notes !== undefined ? { notes: body.notes } : {}),
      receivedByUserId: sessionUser?.id ?? 'USR-CASHIER-01',
      ...(managerUserId ? { authorizedByManagerId: managerUserId } : {}),
      enforceCashierDiscountPolicy: isCashierWithoutOverride,
    });
    // Also record any AR transfer slip hashes into in-memory anti-fraud cache
    const arSlipRows = ctx.engine.executeRead((db) =>
      db
        .prepare(
          `SELECT slip_trans_ref_hash AS h FROM ar_payment_legs WHERE ar_payment_id = ? AND slip_trans_ref_hash IS NOT NULL`
        )
        .all(payment.id)
    ) as Array<{ h?: string }>;
    for (const row of arSlipRows) {
      if (row.h) ctx.usedSlipHashes.add(row.h);
    }
    ctx.sendJson(res, 200, { payment });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/ar/payments/reverse') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    if (!managerUserId) {
      throw new Error(
        'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบรับชำระหนี้ AR'
      );
    }
    const body = await ctx.readJsonBody<{
      arPaymentId: string;
      outletId?: string;
      terminalId?: string;
      shiftId?: string;
      reason: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const terminalId = ctx.resolveTerminalId(req, body.terminalId);
    const reversal = await ctx.ipc.reverseArPayment({
      arPaymentId: body.arPaymentId,
      outletId,
      terminalId,
      ...(body.shiftId ? { shiftId: body.shiftId } : {}),
      reason: body.reason,
      performedByUserId: sessionUser?.id ?? managerUserId,
      authorizedByManagerId: managerUserId,
    });
    ctx.sendJson(res, 200, { reversal });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/ar/statements') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const customerId = url.searchParams.get('customerId') || undefined;
    ctx.sendJson(res, 200, {
      statements: ctx.ipc.listArBillingStatements(outletId, customerId, 50),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/ar/statements') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      customerId: string;
      projectId?: string | null;
      arInvoiceIds?: string[];
      dueDateIso?: string;
      notes?: string;
    }>(req);
    const statement = await ctx.ipc.createArBillingStatement({
      ...body,
      createdByUserId: sessionUser?.id ?? 'USR-CASHIER-01',
    });
    ctx.sendJson(res, 200, { statement });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/construction/ar/aging') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const asOfDate = url.searchParams.get('asOfDate') || undefined;
    ctx.sendJson(res, 200, {
      aging: ctx.ipc.generateArAgingReport(outletId, asOfDate),
    });
    return true;
  }

  // 10. Partial Sales Returns & Credit Notes (`CN-`)
  if (method === 'GET' && url.pathname === '/api/construction/returns') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const salesOrderId = url.searchParams.get('salesOrderId') || undefined;
    const returnId = url.searchParams.get('id');
    if (returnId) {
      ctx.sendJson(res, 200, {
        salesReturn: sanitizeSalesReturnForRole(ctx.ipc.getSalesReturnById(returnId), sessionUser),
      });
      return true;
    }
    ctx.sendJson(res, 200, {
      salesReturns: sanitizeSalesReturnsForRole(
        ctx.ipc.listSalesReturns(outletId, salesOrderId, 50),
        sessionUser
      ),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/returns') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    if (!managerUserId) {
      throw new Error(
        'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการออกใบลดหนี้รับคืนวัสดุ (CN)'
      );
    }
    const body = await ctx.readJsonBody<{
      salesOrderId: string;
      outletId?: string;
      terminalId?: string;
      shiftId?: string;
      idempotencyKey?: string;
      refundMethod: 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET';
      restockingFeeSatang?: number;
      reason: string;
      items: SalesReturnItemInput[];
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const terminalId = ctx.resolveTerminalId(req, body.terminalId);
    if (!body.shiftId) {
      await ctx.ensureActiveShiftOpen(outletId, terminalId, sessionUser?.id ?? managerUserId);
    }
    const salesReturn = await ctx.ipc.createPartialSalesReturn({
      salesOrderId: body.salesOrderId,
      outletId,
      terminalId,
      ...(body.shiftId ? { shiftId: body.shiftId } : {}),
      ...(body.idempotencyKey ? { idempotencyKey: body.idempotencyKey } : {}),
      refundMethod: body.refundMethod,
      restockingFeeSatang: body.restockingFeeSatang ?? 0,
      reason: body.reason,
      performedByUserId: sessionUser?.id ?? managerUserId,
      authorizedByManagerId: managerUserId,
      items: body.items ?? [],
    });
    ctx.sendJson(res, 200, {
      salesReturn: sanitizeSalesReturnForRole(salesReturn, sessionUser),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/construction/returns/reverse') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    if (!managerUserId) {
      throw new Error(
        'HTTP 403 Forbidden: ต้องใช้รหัสอนุมัติของ MANAGER หรือ OWNER เท่านั้นในการยกเลิกใบลดหนี้ (CN)'
      );
    }
    const body = await ctx.readJsonBody<{
      salesReturnId: string;
      outletId?: string;
      terminalId?: string;
      shiftId?: string;
      reason: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const terminalId = ctx.resolveTerminalId(req, body.terminalId);
    const reversal = await ctx.ipc.reverseSalesReturn({
      salesReturnId: body.salesReturnId,
      outletId,
      terminalId,
      ...(body.shiftId ? { shiftId: body.shiftId } : {}),
      reason: body.reason,
      performedByUserId: sessionUser?.id ?? managerUserId,
      authorizedByManagerId: managerUserId,
    });
    ctx.sendJson(res, 200, {
      reversal: sanitizeSalesReturnForRole(reversal, sessionUser),
    });
    return true;
  }

  return false;
}
