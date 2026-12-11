/**
 * RUBE-STOCK-POS v3.1 Modular HTTP Routes: pos-checkout-routes.ts
 * Extracted from pos-desktop-server.ts (Stage R2).
 */

import {
  buildSampleStaticLaoQrTemplate,
  buildTwoPhaseLaoSlipConfirmationModal,
  buildTwoPhaseSlipConfirmationModal,
  commitVerifiedBotSlipHash,
  generateOfflineLaoQrDynamicQr,
  generateOfflinePromptPayDynamicQr,
  validateLaoQrStaticTemplate,
} from '../../../../hal-drivers/src/payment/mod.ts';
import { renderThaiReceiptAbbEscPosJob } from '../../../../hal-drivers/src/printer/mod.ts';
import {
  formatFxTenderReceiptLine,
  formatMoney,
  formatVatRatePercent,
  type ForeignTenderCurrencyCode,
} from '../../../../shared-contracts/src/currency.ts';
import {
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  formatMilliUnitsToQtyString,
  type TaxMode,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type {
  CheckoutOrderRequest,
  SplitPaymentLegInput,
} from '../../../../shared-contracts/src/ipc-commands.ts';
import { localizeServerMessage } from '../server-error-i18n.ts';
import { resolveProfileFeatureFlags } from '../../profiles/profile-config.ts';
import { getServerDefaultOrderTypeForProfile } from '../server-profile-guard.ts';
import {
  sanitizeRecentOrdersForRole,
  sanitizeSalesOrderForRole,
} from '../server-rbac-sanitizers.ts';
import type { HttpRouteRequestContext, ServerRouteContext } from '../server-route-context.ts';

export async function tryHandlePosCheckoutAndHeldRoutes(
  ctx: ServerRouteContext,
  reqCtx: HttpRouteRequestContext
): Promise<boolean> {
  const { req, res, url, method, sessionUser } = reqCtx;

  // ----------------------------------------------------------------------
  // 4. Hardware Simulator & POS Checkout (with Split Payment) / Void / Reprint
  // ----------------------------------------------------------------------
  if (method === 'POST' && url.pathname === '/api/hal/simulate-scan') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER']);
    const body = await ctx.readJsonBody<{ barcode: string }>(req);
    const barcode = String(body.barcode ?? '8851952350161');

    ctx.posController.clearCart();
    ctx.posController.searchInputText = '';
    let t = 5_000;
    for (let i = 0; i < barcode.length; i++) {
      const digit = barcode[i]!;
      const leakedThaiChar = i === 0 ? 'ค' : digit;
      ctx.posController.handleKeyDownWithFocusedSearchInput(
        `Digit${digit}`,
        leakedThaiChar,
        t
      );
      t += 12;
    }
    ctx.posController.handleKeyDownWithFocusedSearchInput('Enter', '\n', t);

    const summary = ctx.posController.getCartSummaryViewModel();
    const addedCartLine = summary.lines[summary.lines.length - 1];
    ctx.sendJson(res, 200, {
      searchInputTextAfter: ctx.posController.searchInputText,
      firstCharRollbackCount: ctx.posController.firstCharRollbackCount,
      addedCartLine,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/validate-laoqr-template') {
    if (ctx.ipc.isSystemOnboarded()) {
      ctx.requireRole(sessionUser, ['OWNER', 'MANAGER']);
    }
    const body = await ctx.readJsonBody<{
      rawTemplate?: string;
      generateSample?: boolean;
      merchantName?: string;
      merchantCity?: string;
      previewAmountSatang?: number;
    }>(req);

    const candidateTemplate = body.generateSample
      ? buildSampleStaticLaoQrTemplate(
          body.merchantName || 'RUBE LAO SHOP',
          body.merchantCity || 'VIENTIANE'
        )
      : String(body.rawTemplate ?? '').trim();

    const validation = validateLaoQrStaticTemplate(candidateTemplate);
    if (!validation.valid) {
      ctx.sendJson(res, 200, {
        valid: false,
        errorReason: validation.errorReason ?? 'Invalid LAOQR template',
      });
      return true;
    }
    const previewAmount =
      body.previewAmountSatang && body.previewAmountSatang > 0
        ? Number(body.previewAmountSatang)
        : 3_500_000; // 35,000 LAK sample
    const dynamicPreview = generateOfflineLaoQrDynamicQr(
      validation.normalizedTemplate,
      previewAmount
    );
    ctx.sendJson(res, 200, {
      valid: true,
      normalizedTemplate: validation.normalizedTemplate,
      merchantAccountTag: validation.merchantAccountTag,
      merchantName: validation.merchantName,
      merchantCity: validation.merchantCity,
      currencyNumeric: validation.currencyNumeric,
      previewPayload: dynamicPreview.payload,
      previewCrcHex: dynamicPreview.crcHex,
      previewWholeLakAmount: dynamicPreview.wholeLakAmount,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/promptpay-qr') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      overrideAmountSatang?: number;
      taxMode?: TaxMode;
      discountSatang?: number;
      constructionMeta?: CheckoutOrderRequest['constructionMeta'];
      lines?: Array<{
        variantId: string;
        quantityMilli: number;
        unitPriceSatang: number;
        overrideLineTotalSatang?: number;
        selectedModifierIds?: string[];
        uomPackId?: string | null;
        soldQtyMilli?: number;
        soldUnitPriceSatang?: number;
        cuttingFeeSatang?: number;
      }>;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const settings = ctx.ipc.getStoreIdentitySettings(outletId);
    const fiscal = ctx.ipc.getFiscalConfig();
    const discountSatang =
      body.discountSatang === undefined
        ? 0
        : assertNonNegativeSafeInt(body.discountSatang, 'discountSatang');
    const totals = ctx.computeCartTotals(
      body.lines ?? [],
      discountSatang,
      body.taxMode ?? fiscal.defaultTaxMode,
      {
        enforceCatalogPricing: sessionUser?.role === 'CASHIER',
        outletId,
        ...(body.constructionMeta ? { constructionMeta: body.constructionMeta } : {}),
      }
    );
    const targetAmountSatang =
      body.overrideAmountSatang !== undefined
        ? assertPositiveSafeInt(body.overrideAmountSatang, 'overrideAmountSatang')
        : totals.payableNowSatang;

    if (fiscal.countryCode === 'LA') {
      if (!fiscal.laoQrStaticTemplate) {
        throw new Error(
          'HTTP 422 ຍັງບໍ່ໄດ້ຕັ້ງຄ່າ LAOQR / BCEL OnePay ຂອງຮ້ານ — ກະລຸນານຳເຂົ້າ QR ໃນໜ້າຕັ້ງຄ່າລະບົບ (LAOQR static template not configured)'
        );
      }
      const qr = generateOfflineLaoQrDynamicQr(
        fiscal.laoQrStaticTemplate,
        targetAmountSatang
      );
      ctx.sendJson(res, 200, {
        payload: qr.payload,
        crcHex: qr.crcHex,
        qrScheme: 'LAOQR',
        promptPayId: qr.merchantName || settings.storeName,
        storeName: settings.storeName,
        totalSatang: targetAmountSatang,
        currencyCode: 'LAK',
      });
      return true;
    }

    const qr = generateOfflinePromptPayDynamicQr(settings.promptPayId, targetAmountSatang);
    ctx.sendJson(res, 200, {
      ...qr,
      qrScheme: 'PROMPTPAY',
      promptPayId: settings.promptPayId,
      storeName: settings.storeName,
      totalSatang: targetAmountSatang,
      currencyCode: 'THB',
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/verify-slip-step1') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      miniQrRaw: string;
      senderBankCode?: string;
      overrideAmountSatang?: number;
      taxMode?: TaxMode;
      discountSatang?: number;
      constructionMeta?: CheckoutOrderRequest['constructionMeta'];
      lines?: Array<{
        variantId: string;
        quantityMilli: number;
        unitPriceSatang: number;
        overrideLineTotalSatang?: number;
        selectedModifierIds?: string[];
        uomPackId?: string | null;
        soldQtyMilli?: number;
        soldUnitPriceSatang?: number;
        cuttingFeeSatang?: number;
      }>;
    }>(req);
    const fiscal = ctx.ipc.getFiscalConfig();
    const discountSatang =
      body.discountSatang === undefined
        ? 0
        : assertNonNegativeSafeInt(body.discountSatang, 'discountSatang');
    const totals = ctx.computeCartTotals(
      body.lines ?? [],
      discountSatang,
      body.taxMode ?? fiscal.defaultTaxMode,
      {
        enforceCatalogPricing: sessionUser?.role === 'CASHIER',
        ...(body.outletId ? { outletId: body.outletId } : {}),
        ...(body.constructionMeta ? { constructionMeta: body.constructionMeta } : {}),
      }
    );
    const expectedSatang =
      body.overrideAmountSatang !== undefined
        ? assertPositiveSafeInt(body.overrideAmountSatang, 'overrideAmountSatang')
        : totals.payableNowSatang;

    const reqLocale = ctx.getSafeRequestLocale(req);
    const modal =
      fiscal.countryCode === 'LA'
        ? buildTwoPhaseLaoSlipConfirmationModal(
            String(body.miniQrRaw ?? ''),
            String(body.senderBankCode ?? 'BCEL'),
            expectedSatang,
            ctx.usedSlipHashes,
            reqLocale
          )
        : buildTwoPhaseSlipConfirmationModal(
            String(body.miniQrRaw ?? ''),
            expectedSatang,
            ctx.usedSlipHashes
          );

    let isDuplicateInDb = false;
    if (modal.verification.validFormat && modal.verification.transRefSha256Hex) {
      const hashToCheck = modal.verification.transRefSha256Hex;
      const dupRow = ctx.engine.executeRead((db) => {
        const payDup = db
          .prepare(
            `SELECT 1 AS found FROM payment_transactions WHERE slip_trans_ref_hash = ? LIMIT 1`
          )
          .get(hashToCheck) as { found?: number } | undefined;
        if (payDup) return payDup;
        return db
          .prepare(
            `SELECT 1 AS found FROM ar_payment_legs WHERE slip_trans_ref_hash = ? LIMIT 1`
          )
          .get(hashToCheck) as { found?: number } | undefined;
      });
      if (dupRow) {
        isDuplicateInDb = true;
        ctx.usedSlipHashes.add(hashToCheck);
      }
    }

    const isDuplicate = modal.verification.isDuplicate || isDuplicateInDb;
    const valid = modal.canProceedToStep2Confirm && !isDuplicateInDb;
    const dupMsg = localizeServerMessage(
      'ตรวจพบการใช้สลิปโอนเงินซ้ำ! (Duplicate Slip Fraud Alert)',
      reqLocale
    );
    const errorMessageThai = isDuplicateInDb ? dupMsg : modal.verification.errorReason;

    ctx.sendJson(res, 200, {
      valid,
      ...(!valid
        ? {
            errorCode: isDuplicate
              ? 'DUPLICATE_SLIP'
              : fiscal.countryCode === 'LA'
                ? 'INVALID_LAO_SLIP'
                : 'INVALID_BOT_QR',
            errorMessageThai: localizeServerMessage(
              errorMessageThai ?? 'ข้อมูลสลิปไม่ถูกต้อง',
              reqLocale
            ),
          }
        : {}),
      bankCode: modal.senderBankCode,
      bankDisplayNameThai: localizeServerMessage(modal.senderBankNameThai, reqLocale),
      transRefLast4: modal.transRefLast4,
      slipTransRefHash: modal.verification.transRefSha256Hex,
      expectedAmountFormatted: modal.expectedAmountFormatted,
      visualPromptThai: localizeServerMessage(modal.antiFraudWarningBannerThai, reqLocale),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/checkout') {
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      idempotencyKey?: string;
      outletId?: string;
      terminalId?: string;
      shiftId?: string;
      cashierId?: string;
      orderType?: CheckoutOrderRequest['orderType'];
      tableOrQueueNo?: string;
      paymentMethod: CheckoutOrderRequest['paymentMethod'];
      cashTenderedSatang?: number;
      foreignTenderCurrency?: ForeignTenderCurrencyCode;
      foreignTenderAmountSatang?: number;
      slipTransRefRaw?: string;
      slipSenderBankCode?: string;
      splitPayments?: SplitPaymentLegInput[];
      taxMode?: TaxMode;
      discountSatang?: number;
      paperWidthPx?: 384 | 576;
      skipKdsEnqueue?: boolean;
      heldBillId?: string;
      expectedHeldBillVersion?: number;
      heldBillClaimToken?: string;
      constructionMeta?: CheckoutOrderRequest['constructionMeta'];
      lines: Array<{
        variantId: string;
        itemName?: string;
        unitName?: string;
        quantityMilli: number;
        unitPriceSatang: number;
        overrideLineTotalSatang?: number;
        selectedModifierIds?: string[];
        skipKds?: boolean;
        notes?: string;
        uomPackId?: string | null;
        soldQtyMilli?: number;
        soldUnitPriceSatang?: number;
        cutInstructions?: string;
        cuttingFeeSatang?: number;
        serialOrLotTag?: string;
        warrantyUntilIso?: string;
        tintFormulaCode?: string;
      }>;
    }>(req);

    const outletId = body.outletId ?? 'OUTLET-HQ';
    const terminalId = ctx.resolveTerminalId(req, body.terminalId);
    const explicitShiftId =
      typeof body.shiftId === 'string' && body.shiftId.trim() ? body.shiftId.trim() : undefined;
    if (!explicitShiftId) {
      await ctx.ensureActiveShiftOpen(outletId, terminalId, sessionUser?.id ?? body.cashierId);
    }
    const activeShift = explicitShiftId
      ? null
      : ctx.ipc.getActiveShift(outletId, terminalId);
    const resolvedShiftId = explicitShiftId ?? activeShift?.id;
    if (!resolvedShiftId) {
      throw new Error(
        `HTTP 409 No active OPEN cashier shift found for terminal ${terminalId}. Please open a shift before checkout.`
      );
    }

    const fiscal = ctx.ipc.getFiscalConfig();
    const taxMode: TaxMode = body.taxMode ?? fiscal.defaultTaxMode;
    // BUG-03: Strict safe-integer validation (reject NaN, strings, floats, negative values)
    const discountSatang =
      body.discountSatang === undefined
        ? 0
        : assertNonNegativeSafeInt(body.discountSatang, 'discountSatang');
    const hasSplit = Boolean(body.splitPayments && body.splitPayments.length > 0);
    const isPureCash = !hasSplit && body.paymentMethod === 'CASH';
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    const isCashierWithoutOverride =
      (sessionUser?.role === 'CASHIER' || (ctx.enforceApiSessionAuth && !sessionUser)) &&
      !managerUserId;

    const checkoutLines = (body.lines ?? []).map((l) => {
      const qtyMilli = assertPositiveSafeInt(l.quantityMilli, 'lines[].quantityMilli');
      const unitPriceSatang = assertNonNegativeSafeInt(l.unitPriceSatang, 'lines[].unitPriceSatang');
      let overrideLineTotalSatang: number | undefined;
      if (l.overrideLineTotalSatang !== undefined) {
        overrideLineTotalSatang = assertNonNegativeSafeInt(
          l.overrideLineTotalSatang,
          'lines[].overrideLineTotalSatang'
        );
      }
      return {
        variantId: l.variantId,
        quantityMilli: qtyMilli,
        unitPriceSatang,
        ...(overrideLineTotalSatang !== undefined ? { overrideLineTotalSatang } : {}),
        selectedModifierIds: l.selectedModifierIds ?? [],
        ...(l.skipKds ? { skipKds: true } : {}),
        ...(typeof l.notes === 'string' && l.notes.trim() ? { notes: l.notes.trim() } : {}),
        ...(l.uomPackId !== undefined ? { uomPackId: l.uomPackId } : {}),
        ...(l.soldQtyMilli !== undefined
          ? { soldQtyMilli: assertPositiveSafeInt(l.soldQtyMilli, 'lines[].soldQtyMilli') }
          : {}),
        ...(l.soldUnitPriceSatang !== undefined
          ? {
              soldUnitPriceSatang: assertNonNegativeSafeInt(
                l.soldUnitPriceSatang,
                'lines[].soldUnitPriceSatang'
              ),
            }
          : {}),
        ...(typeof l.cutInstructions === 'string' && l.cutInstructions.trim()
          ? { cutInstructions: l.cutInstructions.trim() }
          : {}),
        ...(l.cuttingFeeSatang !== undefined
          ? {
              cuttingFeeSatang: assertNonNegativeSafeInt(
                l.cuttingFeeSatang,
                'lines[].cuttingFeeSatang'
              ),
            }
          : {}),
        ...(typeof l.serialOrLotTag === 'string' && l.serialOrLotTag.trim()
          ? { serialOrLotTag: l.serialOrLotTag.trim() }
          : {}),
        ...(typeof l.warrantyUntilIso === 'string' && l.warrantyUntilIso.trim()
          ? { warrantyUntilIso: l.warrantyUntilIso.trim() }
          : {}),
        ...(typeof l.tintFormulaCode === 'string' && l.tintFormulaCode.trim()
          ? { tintFormulaCode: l.tintFormulaCode.trim() }
          : {}),
      };
    });

    let validatedSplitPayments: SplitPaymentLegInput[] | undefined;
    if (hasSplit && body.splitPayments) {
      validatedSplitPayments = body.splitPayments.map((leg) => ({
        ...leg,
        amountSatang: assertPositiveSafeInt(leg.amountSatang, 'splitPayments[].amountSatang'),
        ...(leg.cashTenderedSatang !== undefined
          ? {
              cashTenderedSatang: assertNonNegativeSafeInt(
                leg.cashTenderedSatang,
                'splitPayments[].cashTenderedSatang'
              ),
            }
          : {}),
      }));
    }

    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim().length >= 8
        ? body.idempotencyKey.trim()
        : `IDEM-UI-${Date.now()}-${ctx.checkoutSequenceCounter++}`;
    const hasForeignCashTender = isPureCash && Boolean(body.foreignTenderCurrency);
    // BUG-03: NEVER silently round up insufficient cashTenderedSatang with Math.max(); pass validated integer directly to Engine!
    let cashTendered: number | undefined;
    if (isPureCash && !hasForeignCashTender && body.cashTenderedSatang !== undefined) {
      cashTendered = assertNonNegativeSafeInt(body.cashTenderedSatang, 'cashTenderedSatang');
    }
    let validatedForeignAmount: number | undefined;
    if (hasForeignCashTender && body.foreignTenderCurrency) {
      validatedForeignAmount = assertPositiveSafeInt(
        body.foreignTenderAmountSatang,
        'foreignTenderAmountSatang'
      );
    }

    const activeProfile = ctx.ipc.getVerifiedBusinessProfileMode();
    const activeFeatureFlags = resolveProfileFeatureFlags(activeProfile);
    if (body.constructionMeta && activeProfile !== 'CONSTRUCTION') {
      throw new Error(
        'HTTP 403 Forbidden: ฟีเจอร์วัสดุก่อสร้างใช้ได้เฉพาะเมื่อเปิดโหมดร้านวัสดุก่อสร้าง (CONSTRUCTION) เท่านั้น'
      );
    }

    const order = await ctx.ipc.checkoutSalesOrder({
      idempotencyKey,
      outletId,
      terminalId,
      shiftId: resolvedShiftId,
      cashierId: sessionUser?.id ?? body.cashierId ?? 'USR-CASHIER-01',
      orderType: body.orderType ?? getServerDefaultOrderTypeForProfile(activeProfile),
      ...(body.tableOrQueueNo !== undefined ? { tableOrQueueNo: body.tableOrQueueNo } : {}),
      taxMode,
      discountSatang,
      paymentMethod: body.paymentMethod,
      ...(cashTendered !== undefined ? { cashTenderedSatang: cashTendered } : {}),
      ...(hasForeignCashTender && body.foreignTenderCurrency && validatedForeignAmount !== undefined
        ? {
            foreignTenderCurrency: body.foreignTenderCurrency,
            foreignTenderAmountSatang: validatedForeignAmount,
          }
        : {}),
      ...(body.slipTransRefRaw !== undefined ? { slipTransRefRaw: body.slipTransRefRaw } : {}),
      ...(body.slipSenderBankCode !== undefined
        ? { slipSenderBankCode: body.slipSenderBankCode }
        : {}),
      ...(validatedSplitPayments ? { splitPayments: validatedSplitPayments } : {}),
      ...(body.skipKdsEnqueue ? { skipKdsEnqueue: true } : {}),
      ...(body.heldBillId?.trim() ? { heldBillId: body.heldBillId.trim() } : {}),
      ...(body.expectedHeldBillVersion !== undefined
        ? {
            expectedHeldBillVersion: assertPositiveSafeInt(
              body.expectedHeldBillVersion,
              'expectedHeldBillVersion'
            ),
          }
        : {}),
      ...(body.heldBillClaimToken?.trim()
        ? { heldBillClaimToken: body.heldBillClaimToken.trim() }
        : {}),
      enforceCatalogPricing: isCashierWithoutOverride,
      enforceCashierDiscountPolicy: isCashierWithoutOverride,
      ...(managerUserId ? { authorizedByManagerId: managerUserId } : {}),
      ...(body.constructionMeta ? { constructionMeta: body.constructionMeta } : {}),
      lines: checkoutLines,
    });

    // BUG-05: Commit ALL verified QR slip hashes across single & multi-QR split legs
    const slipHashesToCommit =
      order.slipTransRefHashes && order.slipTransRefHashes.length > 0
        ? order.slipTransRefHashes
        : order.slipTransRefHash
          ? [order.slipTransRefHash]
          : [];
    for (const h of slipHashesToCommit) {
      commitVerifiedBotSlipHash(h, ctx.usedSlipHashes);
    }

    // Automatically settle table QR orders/service calls only when Guest QR Ordering is enabled for the active profile
    if (activeFeatureFlags.enableGuestQrOrdering) {
      const settledTableLabel =
        body.tableOrQueueNo?.trim() || order.settledHeldBillTableLabel?.trim() || '';
      if (settledTableLabel) {
        await ctx.ipc
          .settleTableQrOrdersAndSessions({
            outletId,
            tableLabel: settledTableLabel,
            actorUserId: sessionUser?.id ?? body.cashierId ?? 'USR-CASHIER-01',
          })
          .catch(() => {});
      }
    }

    const settings = ctx.ipc.getStoreIdentitySettings(outletId);
    const printerCfg = ctx.getPrinterConfig();
    const widthPx: 384 | 576 =
      body.paperWidthPx ?? (printerCfg.paperWidthMm === 58 ? 384 : 576);
    const hasCashLeg = order.payments.some((p) => p.paymentMethod === 'CASH');
    const fmt = (satang: number) => formatMoney(satang, fiscal.currencyCode);
    const vatPctLabel = formatVatRatePercent(fiscal.vatRateBps);
    const defaultUnit =
      fiscal.receiptLocale === 'en' ? 'pcs' : fiscal.countryCode === 'LA' ? 'ອັນ' : 'ชิ้น';

    // NEW-04: Always construct receipt lines from committed `order.lines` (NEVER from incoming request body!)
    const receiptLines = order.lines.map((l) => {
      const detailParts: string[] = [];
      if (l.selectedModifiers.length > 0) {
        detailParts.push(l.selectedModifiers.map((m) => m.name).join(', '));
      }
      if (l.cutInstructions) {
        detailParts.push(l.cutInstructions);
      }
      if (l.serialOrLotTag) {
        detailParts.push(`S/N·Lot: ${l.serialOrLotTag}`);
      }
      if (l.tintFormulaCode) {
        detailParts.push(`Shade: ${l.tintFormulaCode}`);
      }
      const modsText = detailParts.join(' · ');
      const displayQtyMilli = l.soldQtyMilli ?? l.quantityMilli;
      const displayUnitName = l.soldUomName ?? l.unitName ?? defaultUnit;
      return {
        itemName: l.itemName,
        quantityFormatted: formatMilliUnitsToQtyString(displayQtyMilli, displayUnitName),
        lineTotalFormatted: fmt(l.lineTotalSatang),
        ...(modsText ? { modifiersText: modsText } : {}),
      };
    });

    // BUG-06: Pass splitPaymentLines BEFORE rasterization so split legs are encoded into 203-DPI ESC/POS bitmap
    const splitPaymentLines =
      order.payments.length > 1
        ? (() => {
            const splitPrefix =
              fiscal.receiptLocale === 'lo'
                ? '  • ແຍກຈ່າຍ'
                : fiscal.receiptLocale === 'en'
                  ? '  • Split'
                  : '  • แยกจ่าย';
            return order.payments.map((p) => {
              const methodDisplay =
                p.paymentMethod === 'PROMPTPAY_QR' && fiscal.countryCode === 'LA'
                  ? 'LAOQR / OnePay'
                  : p.paymentMethod;
              return `${splitPrefix} ${methodDisplay}: ${fmt(p.amountSatang)}${p.slipTransRefLast4 ? ` (Ref *${p.slipTransRefLast4})` : ''}`;
            });
          })()
        : undefined;

    const displayedManualDiscountSatang =
      order.manualDiscountSatang ??
      Math.max(0, order.discountSatang - (order.cashRoundingDiscountSatang ?? 0));

    const renderedJob = renderThaiReceiptAbbEscPosJob({
      storeName: settings.storeName,
      storeAddress: fiscal.storeAddress,
      taxId: settings.taxId,
      branchCode: settings.branchCode,
      posRegNo: settings.rdPosRegNo,
      receiptNumber: order.receiptNumber,
      abbTaxInvoiceNo: order.abbTaxInvoiceNo,
      countryCode: fiscal.countryCode,
      receiptLocale: fiscal.receiptLocale,
      vatRatePercentLabel: vatPctLabel,
      taxMode: order.taxMode,
      lines: receiptLines,
      subtotalFormatted: fmt(order.subtotalSatang),
      discountFormatted: fmt(displayedManualDiscountSatang),
      ...(order.cashRoundingDiscountSatang && order.cashRoundingDiscountSatang > 0
        ? { cashRoundingDiscountFormatted: fmt(order.cashRoundingDiscountSatang) }
        : {}),
      netBeforeTaxFormatted: fmt(order.netBeforeTaxSatang),
      taxFormatted: fmt(order.taxSatang),
      totalFormatted: fmt(order.totalSatang),
      paymentMethod: order.paymentMethod,
      paymentSummaryLabel: order.paymentSummaryLabel,
      ...(splitPaymentLines ? { splitPaymentLines } : {}),
      ...(order.cashTenderedSatang !== null
        ? { cashTenderedFormatted: fmt(order.cashTenderedSatang) }
        : {}),
      ...(order.changeGivenSatang !== null
        ? { changeGivenFormatted: fmt(order.changeGivenSatang) }
        : {}),
      ...(order.fxTender
        ? { fxTenderSummaryLine: formatFxTenderReceiptLine(order.fxTender, fiscal.receiptLocale) }
        : {}),
      ...(order.slipTransRefLast4 ? { slipRefLast4: order.slipTransRefLast4 } : {}),
      kickCashDrawer: hasCashLeg && printerCfg.autoKickDrawerOnCash,
      widthPx,
    });

    const spoolResult = ctx.printerSpooler.submitPrintJob({
      salesOrderId: order.salesOrderId,
      receiptNumber: order.receiptNumber,
      renderedJob,
    });

    try {
      await ctx.cloudEventPublisher.onOrderCompleted(outletId);
    } catch {
      // Non-blocking: cloud outbox hook must never fail a completed POS checkout
    }

    ctx.sendJson(res, 200, {
      order: sanitizeSalesOrderForRole(order, sessionUser),
      printJob: {
        formattedTextLines: renderedJob.formattedTextLines,
        packetsCount: renderedJob.packets.length,
        maxPacketByteLength: renderedJob.maxPacketByteLength,
        widthPx: renderedJob.widthPx,
        totalHeightPx: renderedJob.totalHeightPx,
        kickDrawerCommandIncluded: renderedJob.kickDrawerCommandIncluded,
        cutPaperCommandIncluded: renderedJob.cutPaperCommandIncluded,
      },
      spoolResult,
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/pos/orders') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    const limit = Number(url.searchParams.get('limit') ?? 100);
    ctx.sendJson(res, 200, {
      orders: sanitizeRecentOrdersForRole(
        ctx.ipc.listRecentSalesOrders(outletId, limit),
        sessionUser
      ),
    });
    return true;
  }

  if (method === 'GET' && url.pathname === '/api/pos/held-bills') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const outletId = url.searchParams.get('outletId') ?? 'OUTLET-HQ';
    ctx.sendJson(res, 200, {
      heldBills: ctx.getHeldBillsForOutlet(outletId),
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/held-bills') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      actorUserId?: string;
      claimToken?: string;
      keepClaim?: boolean;
      voidReason?: string;
      bill: Record<string, unknown>;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const { managerUserId } = ctx.resolveOptionalOverrideApprover(req, sessionUser);
    const enforceCashierDiscountPolicy =
      (sessionUser?.role === 'CASHIER' || (ctx.enforceApiSessionAuth && !sessionUser)) &&
      !managerUserId;
    const heldBills = await ctx.ipc.upsertHeldBill({
      outletId,
      actorUserId: sessionUser?.id ?? body.actorUserId ?? 'USR-CASHIER-01',
      bill: body.bill ?? {},
      ...(body.claimToken ? { claimToken: body.claimToken } : {}),
      ...(body.keepClaim ? { keepClaim: true } : {}),
      ...(managerUserId ? { authorizedByManagerId: managerUserId } : {}),
      enforceCashierDiscountPolicy,
      ...(body.voidReason ? { voidReason: body.voidReason } : {}),
    });
    ctx.sendJson(res, 200, { ok: true, heldBills });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/held-bills/claim') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      id: string;
      claimToken?: string;
      claimedByUserId?: string;
      claimedByName?: string;
      forceTakeover?: boolean;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const claimed = await ctx.ipc.claimHeldBill({
      outletId,
      id: String(body.id ?? ''),
      ...(body.claimToken ? { claimToken: body.claimToken } : {}),
      claimedByUserId: sessionUser?.id ?? body.claimedByUserId ?? 'USR-CASHIER-01',
      claimedByName: sessionUser?.displayName ?? body.claimedByName ?? 'Cashier',
      forceTakeover: body.forceTakeover === true,
    });
    ctx.sendJson(res, 200, {
      ok: true,
      heldBill: claimed.heldBill,
      heldBills: claimed.heldBills,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/held-bills/release') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      id: string;
      claimToken?: string;
      force?: boolean;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const heldBills = await ctx.ipc.releaseHeldBillClaim({
      outletId,
      id: String(body.id ?? ''),
      ...(body.claimToken ? { claimToken: body.claimToken } : {}),
      ...(sessionUser?.id ? { actorUserId: sessionUser.id } : {}),
      force: body.force === true,
    });
    ctx.sendJson(res, 200, { ok: true, heldBills });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/held-bills/void-item') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      id: string;
      expectedVersion?: number;
      targetCartKey: string;
      nextQuantityMilli: number;
      voidReason?: string;
      voidedByUserId?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const { approver } = ctx.resolveManagerOverrideApprover(
      req,
      sessionUser,
      'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติลบ/ลดรายการในบิลพัก'
    );
    const reasonText = String(body.voidReason ?? '').trim();
    if (reasonText.length < 2) {
      throw new Error('HTTP 400 กรุณาระบุเหตุผลการลดหรือยกเลิกรายการในบิลพัก');
    }
    const effectiveActorId = approver?.id ?? sessionUser?.id ?? body.voidedByUserId ?? 'USR-OWNER-01';
    const resVoid = await ctx.ipc.voidHeldBillItem({
      outletId,
      id: String(body.id ?? ''),
      ...(body.expectedVersion !== undefined
        ? { expectedVersion: Number(body.expectedVersion) }
        : {}),
      targetCartKey: String(body.targetCartKey ?? ''),
      nextQuantityMilli: Number(body.nextQuantityMilli ?? 0),
      voidedByUserId: effectiveActorId,
      voidReason: reasonText,
    });
    ctx.sendJson(res, 200, { ok: true, ...resVoid });
    return true;
  }

  if (
    (method === 'DELETE' && url.pathname === '/api/pos/held-bills') ||
    (method === 'POST' && url.pathname === '/api/pos/held-bills/void')
  ) {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      outletId?: string;
      actorUserId?: string;
      id: string;
      voidReason?: string;
    }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const { enforced, approver } = ctx.resolveManagerOverrideApprover(
      req,
      sessionUser,
      'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิลพัก'
    );
    const rawReason = String(body.voidReason ?? '').trim();
    if (enforced && rawReason.length < 2) {
      throw new Error('HTTP 400 กรุณาระบุเหตุผลการยกเลิกบิลพัก');
    }
    const effectiveVoidedById =
      approver?.id ?? sessionUser?.id ?? body.actorUserId ?? 'USR-OWNER-01';
    const voidRes = await ctx.ipc.voidHeldBill({
      outletId,
      id: String(body.id ?? ''),
      voidedByUserId: effectiveVoidedById,
      voidReason: rawReason || 'Voided via POS API',
    });
    ctx.sendJson(res, 200, {
      ok: true,
      heldBills: voidRes.heldBills,
      voidedBillId: voidRes.voidedBillId,
      cancelledKdsOrderIds: voidRes.cancelledKdsOrderIds,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/reprint') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{ salesOrderId: string; outletId?: string }>(req);
    const outletId = body.outletId ?? 'OUTLET-HQ';
    const target = ctx.ipc
      .listRecentSalesOrders(outletId, 200)
      .find((o) => o.salesOrderId === body.salesOrderId);
    if (!target) {
      throw new Error(`Sales order ${body.salesOrderId} not found`);
    }

    const settings = ctx.ipc.getStoreIdentitySettings(outletId);
    const fiscal = ctx.ipc.getFiscalConfig();
    const printerCfg = ctx.getPrinterConfig();
    const fmt = (satang: number) => formatMoney(satang, fiscal.currencyCode);
    const copyTag =
      fiscal.receiptLocale === 'lo'
        ? '[ສຳເນົາ/REPRINT]'
        : fiscal.receiptLocale === 'en'
          ? '[COPY/REPRINT]'
          : '[สำเนา/REPRINT]';
    const reprintSplitPaymentLines =
      target.payments && target.payments.length > 1
        ? (() => {
            const splitPrefix =
              fiscal.receiptLocale === 'lo'
                ? '  • ແຍກຈ່າຍ'
                : fiscal.receiptLocale === 'en'
                  ? '  • Split'
                  : '  • แยกจ่าย';
            return target.payments.map(
              (p) =>
                `${splitPrefix} ${p.paymentMethod === 'PROMPTPAY_QR' && fiscal.countryCode === 'LA' ? 'LAOQR / OnePay' : p.paymentMethod}: ${fmt(p.amountSatang)}${p.slipTransRefLast4 ? ` (Ref *${p.slipTransRefLast4})` : ''}`
            );
          })()
        : undefined;
    const reprintManualDiscountSatang =
      target.manualDiscountSatang ??
      Math.max(0, target.discountSatang - (target.cashRoundingDiscountSatang ?? 0));

    const renderedJob = renderThaiReceiptAbbEscPosJob({
      storeName: `${settings.storeName} ${copyTag}`,
      storeAddress: fiscal.storeAddress,
      taxId: settings.taxId,
      branchCode: settings.branchCode,
      posRegNo: settings.rdPosRegNo,
      receiptNumber: target.receiptNumber,
      abbTaxInvoiceNo: target.abbTaxInvoiceNo ?? '-',
      countryCode: fiscal.countryCode,
      receiptLocale: fiscal.receiptLocale,
      vatRatePercentLabel: formatVatRatePercent(fiscal.vatRateBps),
      taxMode: target.taxMode,
      lines: target.lines.map((l) => {
        const detailParts: string[] = [];
        if (l.modifiers.length > 0) {
          detailParts.push(l.modifiers.map((m) => m.name).join(', '));
        }
        if (l.cutInstructions) {
          detailParts.push(l.cutInstructions);
        }
        if (l.serialOrLotTag) {
          detailParts.push(`S/N·Lot: ${l.serialOrLotTag}`);
        }
        if (l.tintFormulaCode) {
          detailParts.push(`Shade: ${l.tintFormulaCode}`);
        }
        const modsText = detailParts.join(' · ');
        const displayQtyMilli = l.soldQtyMilli ?? l.quantityMilli;
        const displayUnitName = l.soldUomName ?? l.unitName;
        return {
          itemName: l.itemName,
          quantityFormatted: formatMilliUnitsToQtyString(displayQtyMilli, displayUnitName),
          lineTotalFormatted: fmt(l.lineTotalSatang),
          ...(modsText ? { modifiersText: modsText } : {}),
        };
      }),
      subtotalFormatted: fmt(target.subtotalSatang),
      discountFormatted: fmt(reprintManualDiscountSatang),
      ...(target.cashRoundingDiscountSatang && target.cashRoundingDiscountSatang > 0
        ? { cashRoundingDiscountFormatted: fmt(target.cashRoundingDiscountSatang) }
        : {}),
      netBeforeTaxFormatted: fmt(target.netBeforeTaxSatang),
      taxFormatted: fmt(target.taxSatang),
      totalFormatted: fmt(target.totalSatang),
      paymentMethod: target.paymentMethod,
      paymentSummaryLabel: target.paymentSummaryLabel,
      ...(reprintSplitPaymentLines ? { splitPaymentLines: reprintSplitPaymentLines } : {}),
      ...(target.cashTenderedSatang !== null
        ? { cashTenderedFormatted: fmt(target.cashTenderedSatang) }
        : {}),
      ...(target.changeGivenSatang !== null
        ? { changeGivenFormatted: fmt(target.changeGivenSatang) }
        : {}),
      ...(target.fxTender
        ? { fxTenderSummaryLine: formatFxTenderReceiptLine(target.fxTender, fiscal.receiptLocale) }
        : {}),
      ...(target.slipTransRefLast4 ? { slipRefLast4: target.slipTransRefLast4 } : {}),
      kickCashDrawer: false,
      widthPx: printerCfg.paperWidthMm === 58 ? 384 : 576,
    });

    const spoolResult = ctx.printerSpooler.submitPrintJob({
      salesOrderId: target.salesOrderId,
      receiptNumber: `${target.receiptNumber}-COPY`,
      renderedJob,
    });

    ctx.sendJson(res, 200, {
      printJob: {
        formattedTextLines: renderedJob.formattedTextLines,
        packetsCount: renderedJob.packets.length,
        maxPacketByteLength: renderedJob.maxPacketByteLength,
        totalHeightPx: renderedJob.totalHeightPx,
      },
      spoolResult,
    });
    return true;
  }

  if (method === 'POST' && url.pathname === '/api/pos/void') {
    await ctx.ensureSeededIfAppropriate();
    ctx.requireRole(sessionUser, ['OWNER', 'MANAGER', 'CASHIER']);
    const body = await ctx.readJsonBody<{
      salesOrderId: string;
      outletId?: string;
      voidedByUserId?: string;
      voidReason?: string;
    }>(req);

    const { approver } = ctx.resolveManagerOverrideApprover(
      req,
      sessionUser,
      'HTTP 403 Forbidden: สิทธิ์ CASHIER ต้องให้ MANAGER หรือ OWNER กดรหัส PIN อนุมัติยกเลิกบิล'
    );
    const effectiveVoidedByUserId =
      approver?.id ?? sessionUser?.id ?? body.voidedByUserId ?? 'USR-OWNER-01';

    // BUG-07: Look up the order's real outletId instead of hardcoding 'OUTLET-HQ' for cloud event hooks
    const orderOutletRow = ctx.engine.executeRead((db) =>
      db
        .prepare(`SELECT outlet_id AS outletId FROM sales_orders WHERE id = ?`)
        .get(String(body.salesOrderId))
    ) as { outletId?: string } | undefined;
    const resolvedVoidOutletId = body.outletId?.trim() || orderOutletRow?.outletId || 'OUTLET-HQ';

    const voidRes = await ctx.ipc.voidSalesOrder({
      salesOrderId: String(body.salesOrderId),
      voidedByUserId: effectiveVoidedByUserId,
      voidReason: body.voidReason?.trim() || 'Voided from POS UI',
    });

    try {
      await ctx.cloudEventPublisher.onOrderVoided({
        outletId: resolvedVoidOutletId,
        salesOrderId: voidRes.salesOrderId,
        receiptNumber: voidRes.receiptNumber,
        totalSatang: voidRes.refundedTotalSatang,
        voidReason: body.voidReason?.trim() || 'Voided from POS UI',
        voidedByName: approver?.displayName ?? sessionUser?.displayName ?? effectiveVoidedByUserId,
      });
    } catch {
      // Non-blocking: cloud outbox hook must never fail a completed void
    }

    ctx.sendJson(res, 200, voidRes);
    return true;
  }


  return false;
}
