/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: warehouse-barcode-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import type {
  CreatePurchaseOrderInput,
  DispatchTransferOrderInput,
  ExecuteInventoryCountInput,
  ReceiveTransferOrderInput,
} from '../../../../core-engine/src/runtime/sqlite-engine.ts';
import {
  buildEscPosLabelBatchWirePayload,
  buildTsplLabelBatchWirePayload,
  buildZplLabelBatchWirePayload,
  dispatchEscPosPayloadToHardware,
  sendEscPosOverTcp9100,
  sendEscPosOverWindowsRawSpooler,
  type BitmapLabelFrameInput,
} from '../../../../hal-drivers/src/printer/mod.ts';
import type {
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelTargetMode,
} from '../../../../shared-contracts/src/barcode-printing.ts';
import {
  assertPositiveSafeInt,
  assertSafeInt,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type { BomEdgeDto } from '../../../../shared-contracts/src/ipc-commands.ts';
import {
  assertServerProfileFeature,
  isServerVariantInProfile,
} from '../server-profile-guard.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandleWarehouseAndBarcodeRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 7. Warehouse: Purchase Orders (Landed Cost), Prep Build, BOM DAG, Transfers, Stocktake & Ledger
  // ----------------------------------------------------------------------
  if (method === 'POST' && url.pathname === '/api/warehouse/po-preview') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      supplierId?: string;
      items: CreatePurchaseOrderInput['items'];
      landedCosts?: CreatePurchaseOrderInput['landedCosts'];
    }>(req);
    const preview = ctx.ipc.previewPurchaseOrderCosting({
      poNumber: 'PO-PREVIEW',
      outletId: body.outletId ?? 'OUTLET-HQ',
      supplierId: body.supplierId ?? 'SUP-001',
      createdByUserId: sessionUser?.id ?? 'USR-WH-01',
      items: body.items ?? [],
      landedCosts: body.landedCosts ?? [],
    });
    ctx.sendJson(res, 200, { lines: preview });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/receive-po') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      supplierId?: string;
      createdByUserId?: string;
      items?: CreatePurchaseOrderInput['items'];
      landedCosts?: CreatePurchaseOrderInput['landedCosts'];
      porkKg?: number;
      freightBaht?: number;
    }>(req);

    const items: CreatePurchaseOrderInput['items'] =
      body.items && body.items.length > 0
        ? body.items
        : [
            {
              variantId: 'VAR-RET-002',
              orderedQtyMilli: Math.max(1, Math.round(Number(body.porkKg ?? 10) * 1_000)),
              receivedQtyMilli: Math.max(1, Math.round(Number(body.porkKg ?? 10) * 1_000)),
              baseUnitCostMicroBaht: 125_000_000,
            },
            {
              variantId: 'VAR-RAW-TEA',
              orderedQtyMilli: 5_000,
              receivedQtyMilli: 5_000,
              baseUnitCostMicroBaht: 300_000,
            },
          ];

    const landedCosts: CreatePurchaseOrderInput['landedCosts'] =
      body.landedCosts !== undefined
        ? body.landedCosts
        : [
            {
              costType: 'FREIGHT' as const,
              description: 'Freight & Cold-Chain Delivery',
              amountSatang: Math.max(0, Math.round(Number(body.freightBaht ?? 250) * 100)),
            },
          ].filter((c) => c.amountSatang > 0);

    const actorId =
      sessionUser?.id ??
      body.createdByUserId ??
      ctx.ipc.listStaffUsers()[0]?.id ??
      'USR-OWNER-01';

    const poRes = await ctx.executeWithUniqueDocRetry('po_number', () => {
      const poNumber = `PO-LIVE-${String(ctx.poSequenceCounter++).padStart(4, '0')}`;
      return ctx.ipc.receivePurchaseOrderWithLandedCosts({
        poNumber,
        outletId: body.outletId ?? 'OUTLET-HQ',
        supplierId: body.supplierId ?? 'SUP-001',
        createdByUserId: actorId,
        items,
        landedCosts,
      });
    });
    ctx.sendJson(res, 200, poRes);
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/warehouse/po-history') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    ctx.sendJson(res, 200, {
      purchaseOrders: ctx.ipc.listPurchaseOrdersHistory(outletId, 40),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/build-prep') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
    if (activeProfile === 'RETAIL' || activeProfile === 'CONSTRUCTION') {
      throw new Error(
        'HTTP 403 Forbidden: ระบบผลิตเตรียมขายล่วงหน้า (Prep Batch) ใช้ได้เฉพาะโหมดคาเฟ่/ร้านอาหาร หรือโหมดผสมเท่านั้น'
      );
    }
    const body = await ctx.readJsonBody<{
      outletId?: string;
      compositeVariantId?: string;
      buildQtyMilli?: number;
      performedByUserId?: string;
    }>(req);
    const buildQtyMilli =
      body.buildQtyMilli === undefined
        ? 5_000
        : assertPositiveSafeInt(body.buildQtyMilli, 'buildQtyMilli');
    const buildRes = await ctx.ipc.executeProductionBuildBatch({
      outletId: body.outletId ?? 'OUTLET-HQ',
      compositeVariantId: body.compositeVariantId ?? 'VAR-RAW-BOBA',
      buildQtyMilli,
      performedByUserId:
        sessionUser?.id ??
        body.performedByUserId ??
        ctx.ipc.listStaffUsers()[0]?.id ??
        'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, {
      ...buildRes,
      CompositeStockAfterMilli: buildRes.newCompositeStockMilli,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/bom-edge') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableMultiLevelBom',
      'ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน'
    );
    const body = await ctx.readJsonBody<BomEdgeDto>(req);
    await ctx.ipc.upsertBomComponentEdge(body);
    ctx.sendJson(res, 200, { ok: true, bomEdges: ctx.ipc.listBomEdges() });
    return true;
  }

  if (method === 'DELETE' && url.pathname === '/api/warehouse/bom-edge') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableMultiLevelBom',
      'ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน'
    );
    const body = await ctx.readJsonBody<{
      compositeVariantId: string;
      componentVariantId: string;
    }>(req);
    await ctx.ipc.deleteBomComponentEdge(body.compositeVariantId, body.componentVariantId);
    ctx.sendJson(res, 200, { ok: true, bomEdges: ctx.ipc.listBomEdges() });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/bom-preview') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    assertServerProfileFeature(
      ctx.ipc.getVerifiedBusinessProfileMode(),
      'enableMultiLevelBom',
      'ระบบสูตร/ชุดประกอบ (BOM) ไม่ได้เปิดใช้งานในโหมดร้านค้าปัจจุบัน'
    );
    const body = await ctx.readJsonBody<{
      outletId?: string;
      compositeVariantId: string;
      qtyMilli?: number;
      selectedModifierIds?: string[];
    }>(req);
    const previewQtyMilli =
      body.qtyMilli === undefined ? 1_000 : assertPositiveSafeInt(body.qtyMilli, 'qtyMilli');
    const preview = ctx.ipc.computeLiveRecipePreview(
      body.outletId ?? 'OUTLET-HQ',
      body.compositeVariantId,
      previewQtyMilli,
      body.selectedModifierIds ?? []
    );
    ctx.sendJson(res, 200, {
      ...preview,
      totalRecipeCogsMicroBaht: preview.totalCogsMicroBaht,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/adjust-stock') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      variantId: string;
      quantityDeltaMilli: number;
      reason: string;
      performedByUserId?: string;
    }>(req);
    const quantityDeltaMilli = assertSafeInt(body.quantityDeltaMilli, 'quantityDeltaMilli');
    const resDelta = await ctx.ipc.adjustInventoryStock({
      outletId: body.outletId ?? 'OUTLET-HQ',
      variantId: body.variantId,
      transactionType: 'ADJUSTMENT',
      quantityDeltaMilli,
      referenceType: 'MANUAL_ADJUSTMENT',
      referenceId: body.reason?.trim() || `ADJ-${Date.now()}`,
      performedByUserId:
        sessionUser?.id ??
        body.performedByUserId ??
        ctx.ipc.listStaffUsers()[0]?.id ??
        'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, resDelta);
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/stocktake') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      createdByUserId?: string;
      items: ExecuteInventoryCountInput['items'];
    }>(req);
    const actorId =
      sessionUser?.id ??
      body.createdByUserId ??
      ctx.ipc.listStaffUsers()[0]?.id ??
      'USR-OWNER-01';
    const countRes = await ctx.executeWithUniqueDocRetry('count_number', () => {
      const countNumber = `CNT-${String(ctx.countSequenceCounter++).padStart(4, '0')}`;
      return ctx.ipc.executePhysicalInventoryCount({
        countNumber,
        outletId: body.outletId ?? 'OUTLET-HQ',
        createdByUserId: actorId,
        items: body.items ?? [],
      });
    });
    ctx.sendJson(res, 200, countRes);
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/outlet') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    const body = await ctx.readJsonBody<{
      id?: string;
      code: string;
      name: string;
      isWarehouse?: boolean;
    }>(req);
    const id = body.id?.trim() || `OUTLET-${body.code.trim().toUpperCase()}`;
    await ctx.ipc.registerOutlet({
      id,
      code: body.code.trim().toUpperCase(),
      name: body.name.trim(),
      ...(body.isWarehouse !== undefined ? { isWarehouse: body.isWarehouse } : {}),
    });
    ctx.sendJson(res, 200, { outlets: ctx.ipc.listOutlets() });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/warehouse/transfers') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    ctx.sendJson(res, 200, {
      transfers: ctx.ipc.listTransferOrdersHistory(40),
      outlets: ctx.ipc.listOutlets(),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/transfer-dispatch') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      sourceOutletId: string;
      destinationOutletId: string;
      performedByUserId?: string;
      dispatchedByUserId?: string;
      items: DispatchTransferOrderInput['items'];
    }>(req);
    const actorId =
      sessionUser?.id ??
      body.performedByUserId ??
      body.dispatchedByUserId ??
      ctx.ipc.listStaffUsers()[0]?.id ??
      'USR-OWNER-01';
    const dispatchRes = await ctx.executeWithUniqueDocRetry('transfer_number', () => {
      const transferNumber = `TRF-${String(ctx.transferSequenceCounter++).padStart(4, '0')}`;
      return ctx.ipc.dispatchTransferOrder({
        transferNumber,
        sourceOutletId: body.sourceOutletId,
        destinationOutletId: body.destinationOutletId,
        performedByUserId: actorId,
        items: body.items ?? [],
      });
    });
    ctx.sendJson(res, 200, dispatchRes);
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/transfer-receive') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<ReceiveTransferOrderInput>(req);
    const recvRes = await ctx.ipc.receiveTransferOrder({
      transferOrderId: body.transferOrderId,
      receivedByUserId:
        sessionUser?.id ??
        body.receivedByUserId ??
        ctx.ipc.listStaffUsers()[0]?.id ??
        'USR-OWNER-01',
    });
    ctx.sendJson(res, 200, recvRes);
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/warehouse/ledger') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const variantId = url.searchParams.get('variantId') ?? undefined;
    const limit = Number(url.searchParams.get('limit') ?? 100);
    const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
    const rawLedger = ctx.ipc.listInventoryTransactions(outletId, limit, variantId);
    const ledger = variantId
      ? rawLedger
      : (() => {
          const allowedIds = new Set(
            ctx.ipc
              .listCatalogVariantsDetailed(outletId)
              .filter((v) => isServerVariantInProfile(v, activeProfile, 'WAREHOUSE'))
              .map((v) => v.id)
          );
          return rawLedger.filter((row) => allowedIds.has(row.variantId));
        })();
    ctx.sendJson(res, 200, {
      ledger,
      invariant: ctx.ipc.verifyLedgerConservationInvariant(outletId),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/warehouse/barcode-label-config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    ctx.sendJson(res, 200, { barcodeLabelConfig: ctx.getBarcodeLabelConfig() });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/barcode-label-config') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<Partial<BarcodeLabelPrinterConfigDto>>(req);
    const saved = await ctx.saveBarcodeLabelConfig(
      body,
      sessionUser?.id ?? 'USR-OWNER-01'
    );
    ctx.sendJson(res, 200, { barcodeLabelConfig: saved });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/warehouse/print-barcode-labels') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'WAREHOUSE']);
    const body = await ctx.readJsonBody<{
      targetMode?: BarcodeLabelTargetMode;
      tcpHost?: string;
      tcpPort?: number;
      windowsPrinterName?: string;
      gapMm?: number | string | null;
      dryRun?: boolean;
      frames: Array<{
        variantId?: string;
        sku?: string;
        barcodeValue?: string;
        packedBitmapBase64: string;
        widthPx: number;
        heightPx: number;
        labelWidthMm: number;
        labelHeightMm: number;
        copies: number;
      }>;
    }>(req);

    const storedCfg = ctx.getBarcodeLabelConfig();
    const targetMode: BarcodeLabelTargetMode = body.targetMode ?? storedCfg.mode;
    const tcpHost = (body.tcpHost ?? storedCfg.tcpHost).trim();
    const tcpPort = Math.max(
      1,
      Math.min(65535, Math.trunc(Number(body.tcpPort ?? storedCfg.tcpPort) || 9100))
    );
    const windowsPrinterName = (
      body.windowsPrinterName ?? storedCfg.windowsPrinterName
    ).trim();
    const gapCandidate =
      body.gapMm === undefined ||
      body.gapMm === null ||
      (typeof body.gapMm === 'string' && body.gapMm.trim() === '')
        ? storedCfg.gapMm
        : Number(body.gapMm);
    const gapMm = Number.isFinite(gapCandidate)
      ? Math.max(0, Math.min(15, Math.trunc(gapCandidate)))
      : storedCfg.gapMm;
    if (targetMode === 'TSPL_LAN_9100' || targetMode === 'ZPL_LAN_9100') {
      ctx.validatePrinterTcpTarget(tcpHost, tcpPort);
    }

    const rawFrames = Array.isArray(body.frames) ? body.frames : [];
    if (rawFrames.length === 0) {
      throw new Error('กรุณาเลือกสินค้าอย่างน้อย 1 รายการก่อนสั่งพิมพ์บาร์โค้ด');
    }
    if (rawFrames.length > 500) {
      throw new Error('จำกัดจำนวนรายการต่อชุดพิมพ์ไม่เกิน 500 รายการต่อครั้ง');
    }

    const bitmapFrames: BitmapLabelFrameInput[] = rawFrames.map((f) => {
      const rawCopies = Number(f.copies ?? 1);
      if (!Number.isFinite(rawCopies) || rawCopies < 1) {
        throw new Error('HTTP 400 จำนวนดวงสติกเกอร์ต้องเป็นตัวเลขตั้งแต่ 1 ขึ้นไป');
      }
      return {
        packedMonochromeBitmap: new Uint8Array(Buffer.from(String(f.packedBitmapBase64 ?? ''), 'base64')),
        widthPx: Math.trunc(Number(f.widthPx ?? 0)),
        heightPx: Math.trunc(Number(f.heightPx ?? 0)),
        labelWidthMm: Math.trunc(Number(f.labelWidthMm ?? 50)),
        labelHeightMm: Math.trunc(Number(f.labelHeightMm ?? 30)),
        gapMm,
        copies: Math.max(1, Math.min(999, Math.trunc(rawCopies))),
      };
    });

    const totalLabelsCount = bitmapFrames.reduce((sum, f) => sum + f.copies, 0);
    if (targetMode === 'ESCPOS_RECEIPT_PRINTER' && totalLabelsCount > 500) {
      throw new Error(
        'HTTP 400 จำกัดจำนวนสติกเกอร์รวมต่อครั้งสำหรับเครื่องพิมพ์ใบเสร็จ ESC/POS ไม่เกิน 500 ดวง'
      );
    }
    let protocol: 'TSPL' | 'ZPL' | 'ESC_POS' = 'TSPL';
    let wirePayloadBytes: Uint8Array;
    let packetsCount = bitmapFrames.length;
    let maxPacketByteLength = 0;

    if (targetMode === 'ZPL_RAW_USB' || targetMode === 'ZPL_LAN_9100') {
      protocol = 'ZPL';
      wirePayloadBytes = buildZplLabelBatchWirePayload(bitmapFrames);
      maxPacketByteLength = wirePayloadBytes.byteLength;
    } else if (targetMode === 'ESCPOS_RECEIPT_PRINTER') {
      protocol = 'ESC_POS';
      const escRes = buildEscPosLabelBatchWirePayload(bitmapFrames);
      wirePayloadBytes = escRes.wirePayloadBytes;
      packetsCount = escRes.packetsCount;
      maxPacketByteLength = escRes.maxPacketByteLength;
    } else if (targetMode === 'TSPL_RAW_USB' || targetMode === 'TSPL_LAN_9100') {
      protocol = 'TSPL';
      wirePayloadBytes = buildTsplLabelBatchWirePayload(bitmapFrames);
      maxPacketByteLength = wirePayloadBytes.byteLength;
    } else {
      throw new Error(
        `โหมด "${targetMode}" พิมพ์ผ่านหน้าต่างเบราว์เซอร์โดยตรง ไม่ต้องส่งคำสั่ง RAW มายังเซิร์ฟเวอร์`
      );
    }

    let dispatchedToHardware = false;
    let bytesWritten = wirePayloadBytes.byteLength;
    let transportMode: string = targetMode;

    if (!body.dryRun) {
      if (targetMode === 'ESCPOS_RECEIPT_PRINTER') {
        const receiptCfg = ctx.getPrinterConfig();
        transportMode = receiptCfg.mode;
        if (
          receiptCfg.mode !== 'SIMULATED_MEMORY' &&
          receiptCfg.mode !== 'BROWSER_PRINT_DIALOG'
        ) {
          const outcome = await ctx.enqueueHardwarePrint(() =>
            dispatchEscPosPayloadToHardware(
              receiptCfg,
              wirePayloadBytes,
              `RUBE-POS Barcode Labels (${totalLabelsCount})`
            )
          );
          dispatchedToHardware = outcome.dispatchedToHardware;
          bytesWritten = outcome.bytesWritten;
        }
      } else if (targetMode === 'TSPL_LAN_9100' || targetMode === 'ZPL_LAN_9100') {
        const tcpRes = await ctx.enqueueHardwarePrint(() =>
          sendEscPosOverTcp9100(tcpHost, tcpPort, wirePayloadBytes)
        );
        dispatchedToHardware = true;
        bytesWritten = tcpRes.bytesWritten;
      } else {
        const usbRes = await ctx.enqueueHardwarePrint(() =>
          sendEscPosOverWindowsRawSpooler(
            windowsPrinterName,
            wirePayloadBytes,
            `RUBE-POS ${protocol} Labels (${totalLabelsCount})`
          )
        );
        dispatchedToHardware = true;
        bytesWritten = usbRes.bytesWritten;
      }
    }

    ctx.sendJson(res, 200, {
      ok: true,
      protocol,
      targetMode,
      transportMode,
      totalItemsCount: bitmapFrames.length,
      totalLabelsCount,
      packetsCount,
      maxPacketByteLength,
      wireByteLength: wirePayloadBytes.byteLength,
      bytesWritten,
      dispatchedToHardware,
    });
    return true;
  }


  return false;
}
