import type {
  ArPaymentAllocationInput,
  ArPaymentLegInput,
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelTargetMode,
  BomEdgeDto,
  BootstrapPayload,
  BulkPriceUpdateInput,
  BusinessProfile,
  CashRoundingStepMajor,
  CheckoutConstructionMetaInput,
  CheckoutOrderRequest,
  CloudCompanionConfigDto,
  ComponentRole,
  CountryCode,
  CustomerPriceTier,
  FiscalConfigDto,
  ForeignTenderCurrencyCode,
  FxRatesConfigDto,
  GuestBrandThemeConfigDto,
  GuestMenuBadgeId,
  HeldBillRecordDto,
  LaoQrVerificationPolicy,
  LocaleCode,
  PrinterHardwareConfigDto,
  QrOrderingConfigDto,
  QuotationItemInput,
  SalesReturnItemInput,
  SplitPaymentLegInput,
  StaffScannerConfigDto,
  StaffUserDto,
  TaxMode,
  UserRole,
  YardStationCode,
} from '../types.ts';
import type {
  PosApiEndpointKey,
  PosApiEndpointMap,
  ReportsBundleApiResponseDto,
  VerifySlipStep1ApiResponseDto,
} from '../../../../shared-contracts/src/api-routes.generated.ts';

export type { PosApiEndpointKey, PosApiEndpointMap };

const POS_SESSION_TOKEN_STORAGE_KEY = 'rube_pos_v3_session_token';
const POS_TERMINAL_ID_STORAGE_KEY = 'rube_pos_v3_terminal_id';
const DEFAULT_API_TIMEOUT_MS = 15_000;

let activeRequestLocale: LocaleCode = 'th';

export type OverrideActionScope =
  | 'VOID_ORDER'
  | 'VOID_HELD_BILL'
  | 'VOID_HELD_BILL_ITEM'
  | 'POS_CHECKOUT'
  | 'DISCOUNT'
  | 'PRICE_OVERRIDE'
  | 'CREDIT_LIMIT'
  | 'CUSTOMER_CREDIT_OVERRIDE'
  | 'QUOTATION_OVERRIDE'
  | 'DELIVERY_OVERRIDE'
  | 'AR_PAYMENT'
  | 'AR_PAYMENT_REVERSAL'
  | 'SALES_RETURN'
  | 'CREDIT_NOTE_REVERSAL'
  | 'CONSTRUCTION_OVERRIDE';

export function getPosRequestLocale(): LocaleCode {
  return activeRequestLocale;
}

export function setPosRequestLocale(locale: LocaleCode): void {
  activeRequestLocale = locale;
}

let activeTerminalId: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(POS_TERMINAL_ID_STORAGE_KEY);
  } catch {
    return null;
  }
})();

export function getPosTerminalId(): string | null {
  return activeTerminalId;
}

export function setPosTerminalId(terminalId: string | null): void {
  activeTerminalId = terminalId && terminalId.trim() ? terminalId.trim() : null;
  if (typeof window === 'undefined') return;
  try {
    if (activeTerminalId) {
      window.sessionStorage.setItem(POS_TERMINAL_ID_STORAGE_KEY, activeTerminalId);
    } else {
      window.sessionStorage.removeItem(POS_TERMINAL_ID_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

let activeSessionToken: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    return window.sessionStorage.getItem(POS_SESSION_TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
})();

export function getPosSessionToken(): string | null {
  return activeSessionToken;
}

export function setPosSessionToken(token: string | null): void {
  activeSessionToken = token && token.trim() ? token.trim() : null;
  if (typeof window === 'undefined') return;
  try {
    if (activeSessionToken) {
      window.sessionStorage.setItem(POS_SESSION_TOKEN_STORAGE_KEY, activeSessionToken);
    } else {
      window.sessionStorage.removeItem(POS_SESSION_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage restrictions
  }
}

function resolveApiBase(): string {
  if (typeof window === 'undefined') return '';
  const win = window as unknown as {
    __RUBE_API_BASE__?: string;
    __TAURI_INTERNALS__?: unknown;
  };
  if (win.__RUBE_API_BASE__) return win.__RUBE_API_BASE__;
  if (
    window.location.hostname === 'tauri.localhost' ||
    window.location.hostname.endsWith('.tauri.localhost') ||
    window.location.protocol === 'tauri:' ||
    window.location.protocol === 'file:' ||
    '__TAURI_INTERNALS__' in win
  ) {
    // v4.0 Tauri custom URI scheme (zero localhost TCP port 4173)
    const isWindows =
      typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent || '');
    return isWindows ? 'http://rubeipc.localhost' : 'rubeipc://localhost';
  }
  return '';
}

function resolveIpcNonce(): string | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as { __RUBE_IPC_NONCE__?: string };
  const raw = typeof win.__RUBE_IPC_NONCE__ === 'string' ? win.__RUBE_IPC_NONCE__.trim() : '';
  return raw.length > 0 ? raw : null;
}

export function resolveBackendAssetUrl(assetPath: string | null | undefined): string | null {
  if (!assetPath) return null;
  if (
    assetPath.startsWith('http://') ||
    assetPath.startsWith('https://') ||
    assetPath.startsWith('rubeipc://') ||
    assetPath.startsWith('data:')
  ) {
    return assetPath;
  }
  return `${resolveApiBase()}${assetPath}`;
}

async function requestJson<T>(
  path: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<T> {
  const url = path.startsWith('http') ? path : `${resolveApiBase()}${path}`;
  const timeoutMs = init?.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  const externalSignal = init?.signal;
  const onExternalAbort = () => controller.abort();
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }
  const timerId = setTimeout(() => controller.abort(), timeoutMs);
  const customHeaders = (init?.headers ?? {}) as Record<string, string>;
  const hasOverrideTokenHeader = Boolean(
    customHeaders['X-Rube-Override-Token'] || customHeaders['x-rube-override-token']
  );

  const ipcNonce = resolveIpcNonce();

  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'X-Rube-Locale': activeRequestLocale,
        ...(ipcNonce ? { 'X-Rube-Ipc-Nonce': ipcNonce } : {}),
        ...(activeTerminalId ? { 'X-Rube-Terminal-Id': activeTerminalId } : {}),
        ...(activeSessionToken ? { Authorization: `Bearer ${activeSessionToken}` } : {}),
        ...customHeaders,
      },
    });
    const rawText = await res.text().catch(() => '');
    let data = {} as T & { error?: string };
    if (rawText) {
      try {
        data = JSON.parse(rawText) as T & { error?: string };
      } catch {
        if (!res.ok) {
          data = { error: `HTTP ${res.status}: ${rawText.slice(0, 240)}` } as T & { error?: string };
        }
      }
    }
    if (!res.ok) {
      // BUG-07: Never wipe cashier session on Manager Override failures (server also returns HTTP 403)
      const isOverrideError =
        hasOverrideTokenHeader &&
        typeof data.error === 'string' &&
        /override|อนุมัติผู้จัดการ/i.test(data.error);
      if (res.status === 401 && !path.startsWith('/api/auth/pin-login') && !isOverrideError) {
        setPosSessionToken(null);
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('rube-pos-session-expired'));
        }
      }
      throw new Error(data.error || `HTTP ${res.status} Request failed on ${path}`);
    }
    return data;
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new Error(`HTTP 408 Request timed out after ${timeoutMs}ms on ${path}`);
    }
    throw err;
  } finally {
    clearTimeout(timerId);
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}

function requestTypedApi<K extends PosApiEndpointKey>(
  endpoint: K,
  pathOverride?: string,
  init?: RequestInit & { timeoutMs?: number }
): Promise<PosApiEndpointMap[K]['res']> {
  const spaceIdx = endpoint.indexOf(' ');
  const method = spaceIdx > 0 ? endpoint.slice(0, spaceIdx) : 'GET';
  const defaultPath = spaceIdx > 0 ? endpoint.slice(spaceIdx + 1) : endpoint;
  const resolvedPath = pathOverride ?? defaultPath;
  const resolvedInit: RequestInit & { timeoutMs?: number } = {
    ...(method !== 'GET' ? { method } : {}),
    ...init,
  };
  return requestJson<PosApiEndpointMap[K]['res']>(resolvedPath, resolvedInit);
}

export type SlipConfirmationModalDto = VerifySlipStep1ApiResponseDto;

export type ReportsBundleDto = ReportsBundleApiResponseDto;

export const posTransport = {
  getBootstrap(outletId = 'OUTLET-HQ', autoOpenShift = true): Promise<BootstrapPayload> {
    return requestJson<BootstrapPayload>(
      `/api/bootstrap?outletId=${encodeURIComponent(outletId)}&autoOpenShift=${autoOpenShift}`
    );
  },

  async completeFirstRunOnboarding(input: {
    businessProfile: BusinessProfile;
    countryCode?: CountryCode;
    uiLocale?: LocaleCode;
    receiptLocale?: LocaleCode;
    vatRateBps?: number;
    defaultTaxMode?: TaxMode;
    cashRoundingStepMajor?: CashRoundingStepMajor;
    scalePriceEmbeddedMultiplier?: number;
    storeName: string;
    storeAddress?: string;
    taxId: string;
    branchCode: string;
    rdPosRegNo: string;
    promptPayId: string;
    laoQrStaticTemplate?: string;
    laoQrVerificationPolicy?: LaoQrVerificationPolicy;
    fxRates?: Partial<FxRatesConfigDto>;
    ownerDisplayName: string;
    ownerUsername?: string;
    ownerPin: string;
    recoveryPassphrase: string;
    loadDemoSampleCatalog: boolean;
    openingCashSatang: number;
    printerConfig?: PrinterHardwareConfigDto;
  }): Promise<PosApiEndpointMap['POST /api/onboarding/complete']['res']> {
    const res = await requestTypedApi('POST /api/onboarding/complete', undefined, {
      body: JSON.stringify(input),
    });
    if (res.sessionToken) {
      setPosSessionToken(res.sessionToken);
    }
    return res;
  },

  setPreviewFirstRunWizard(
    show: boolean
  ): Promise<PosApiEndpointMap['POST /api/onboarding/preview-wizard']['res']> {
    return requestTypedApi('POST /api/onboarding/preview-wizard', undefined, {
      body: JSON.stringify({ show }),
    });
  },

  getPrinterConfig(): Promise<PosApiEndpointMap['GET /api/printer/config']['res']> {
    return requestTypedApi('GET /api/printer/config');
  },

  savePrinterConfig(
    config: PrinterHardwareConfigDto
  ): Promise<PosApiEndpointMap['POST /api/printer/config']['res']> {
    return requestTypedApi('POST /api/printer/config', undefined, {
      body: JSON.stringify(config),
    });
  },

  listWindowsPrinters(): Promise<PosApiEndpointMap['GET /api/printer/windows-list']['res']> {
    return requestTypedApi('GET /api/printer/windows-list');
  },

  kickCashDrawer(): Promise<PosApiEndpointMap['POST /api/hal/kick-drawer']['res']> {
    return requestTypedApi('POST /api/hal/kick-drawer');
  },

  printCanvasRaster(input: {
    packedBitmapBase64: string;
    widthPx: 384 | 576;
    heightPx: number;
    kickCashDrawer: boolean;
    salesOrderId?: string;
    receiptNumber?: string;
  }): Promise<PosApiEndpointMap['POST /api/hal/print-canvas-raster']['res']> {
    return requestTypedApi('POST /api/hal/print-canvas-raster', undefined, {
      body: JSON.stringify(input),
    });
  },

  async pinLogin(pin: string, userId?: string): Promise<{ user: StaffUserDto }> {
    const res = await requestTypedApi('POST /api/auth/pin-login', undefined, {
      body: JSON.stringify({ pin, ...(userId ? { userId } : {}) }),
    });
    if (res.sessionToken) {
      setPosSessionToken(res.sessionToken);
    }
    return { user: res.user };
  },

  async verifyManagerOverridePin(
    pin: string,
    overrideScope: OverrideActionScope
  ): Promise<{ user: StaffUserDto; overrideToken: string }> {
    const res = await requestTypedApi('POST /api/auth/pin-login', undefined, {
      body: JSON.stringify({
        pin,
        statelessOverride: true,
        purpose: 'OVERRIDE',
        overrideScope,
      }),
    });
    return { user: res.user, overrideToken: res.overrideToken ?? res.sessionToken ?? '' };
  },

  async logoutSession(): Promise<void> {
    try {
      await requestTypedApi('POST /api/auth/logout');
    } catch {
      // ignore network error on lock/logout
    } finally {
      setPosSessionToken(null);
    }
  },

  upsertStaffUser(input: {
    id?: string;
    username: string;
    displayName: string;
    role: UserRole;
    pin?: string;
    active?: boolean;
    actorUserId?: string;
  }): Promise<PosApiEndpointMap['POST /api/auth/users']['res']> {
    return requestTypedApi('POST /api/auth/users', undefined, {
      body: JSON.stringify(input),
    });
  },

  simulateHardwareScan(
    barcode: string
  ): Promise<PosApiEndpointMap['POST /api/hal/simulate-scan']['res']> {
    return requestTypedApi('POST /api/hal/simulate-scan', undefined, {
      body: JSON.stringify({ barcode }),
    });
  },

  validateLaoQrTemplate(input: {
    rawTemplate?: string;
    generateSample?: boolean;
    merchantName?: string;
    merchantCity?: string;
    previewAmountSatang?: number;
  }): Promise<PosApiEndpointMap['POST /api/pos/validate-laoqr-template']['res']> {
    return requestTypedApi('POST /api/pos/validate-laoqr-template', undefined, {
      body: JSON.stringify(input),
    });
  },

  generatePromptPayQr(input: {
    outletId?: string;
    overrideAmountSatang?: number;
    taxMode: TaxMode;
    discountSatang: number;
    constructionMeta?: CheckoutConstructionMetaInput | undefined;
    lines: Array<{
      variantId: string;
      quantityMilli: number;
      unitPriceSatang: number;
      overrideLineTotalSatang?: number | undefined;
      selectedModifierIds: string[];
      uomPackId?: string | null | undefined;
      soldQtyMilli?: number | undefined;
      soldUnitPriceSatang?: number | undefined;
      cuttingFeeSatang?: number | undefined;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/pos/promptpay-qr']['res']> {
    return requestTypedApi('POST /api/pos/promptpay-qr', undefined, {
      body: JSON.stringify(input),
    });
  },

  verifyBotSlipStep1(input: {
    outletId?: string;
    miniQrRaw: string;
    senderBankCode?: string;
    overrideAmountSatang?: number;
    taxMode: TaxMode;
    discountSatang: number;
    constructionMeta?: CheckoutConstructionMetaInput | undefined;
    lines: Array<{
      variantId: string;
      quantityMilli: number;
      unitPriceSatang: number;
      overrideLineTotalSatang?: number | undefined;
      selectedModifierIds: string[];
      uomPackId?: string | null | undefined;
      soldQtyMilli?: number | undefined;
      soldUnitPriceSatang?: number | undefined;
      cuttingFeeSatang?: number | undefined;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/pos/verify-slip-step1']['res']> {
    return requestTypedApi('POST /api/pos/verify-slip-step1', undefined, {
      body: JSON.stringify(input),
    });
  },

  checkoutOrder(input: {
    idempotencyKey?: string | undefined;
    outletId?: string;
    cashierId: string;
    orderType: CheckoutOrderRequest['orderType'];
    tableOrQueueNo?: string | undefined;
    paymentMethod: CheckoutOrderRequest['paymentMethod'];
    cashTenderedSatang?: number;
    foreignTenderCurrency?: ForeignTenderCurrencyCode;
    foreignTenderAmountSatang?: number;
    slipTransRefRaw?: string;
    slipSenderBankCode?: string;
    splitPayments?: SplitPaymentLegInput[];
    taxMode: TaxMode;
    discountSatang: number;
    paperWidthPx?: 384 | 576;
    skipKdsEnqueue?: boolean | undefined;
    heldBillId?: string | undefined;
    expectedHeldBillVersion?: number | undefined;
    heldBillClaimToken?: string | undefined;
    overrideToken?: string | undefined;
    constructionMeta?: CheckoutConstructionMetaInput | undefined;
    lines: Array<{
      variantId: string;
      itemName: string;
      unitName: string;
      quantityMilli: number;
      unitPriceSatang: number;
      overrideLineTotalSatang?: number | undefined;
      selectedModifierIds: string[];
      skipKds?: boolean | undefined;
      notes?: string | undefined;
      uomPackId?: string | null | undefined;
      soldQtyMilli?: number | undefined;
      soldUnitPriceSatang?: number | undefined;
      cutInstructions?: string | undefined;
      cuttingFeeSatang?: number | undefined;
      serialOrLotTag?: string | undefined;
      warrantyUntilIso?: string | undefined;
      tintFormulaCode?: string | undefined;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/pos/checkout']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/pos/checkout', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  listRecentOrders(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/pos/orders']['res']> {
    return requestTypedApi(
      'GET /api/pos/orders',
      `/api/pos/orders?outletId=${encodeURIComponent(outletId)}`
    );
  },

  listHeldBills(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/pos/held-bills']['res']> {
    return requestTypedApi(
      'GET /api/pos/held-bills',
      `/api/pos/held-bills?outletId=${encodeURIComponent(outletId)}`
    );
  },

  saveHeldBill(input: {
    outletId?: string;
    actorUserId?: string;
    claimToken?: string | undefined;
    keepClaim?: boolean | undefined;
    voidReason?: string | undefined;
    overrideToken?: string | undefined;
    bill: HeldBillRecordDto;
  }): Promise<PosApiEndpointMap['POST /api/pos/held-bills']['res']> {
    return requestTypedApi('POST /api/pos/held-bills', undefined, {
      ...(input.overrideToken
        ? { headers: { 'X-Rube-Override-Token': input.overrideToken } }
        : {}),
      body: JSON.stringify({
        outletId: input.outletId,
        actorUserId: input.actorUserId,
        ...(input.claimToken ? { claimToken: input.claimToken } : {}),
        ...(input.keepClaim ? { keepClaim: true } : {}),
        ...(input.voidReason ? { voidReason: input.voidReason } : {}),
        bill: input.bill,
      }),
    });
  },

  claimHeldBill(input: {
    outletId?: string;
    id: string;
    claimToken?: string | undefined;
    claimedByUserId?: string | undefined;
    claimedByName?: string | undefined;
    forceTakeover?: boolean | undefined;
  }): Promise<PosApiEndpointMap['POST /api/pos/held-bills/claim']['res']> {
    return requestTypedApi('POST /api/pos/held-bills/claim', undefined, {
      body: JSON.stringify(input),
    });
  },

  releaseHeldBillClaim(input: {
    outletId?: string;
    id: string;
    claimToken?: string | undefined;
    force?: boolean | undefined;
  }): Promise<PosApiEndpointMap['POST /api/pos/held-bills/release']['res']> {
    return requestTypedApi('POST /api/pos/held-bills/release', undefined, {
      body: JSON.stringify(input),
    });
  },

  voidHeldBill(input: {
    outletId?: string;
    id: string;
    actorUserId?: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/pos/held-bills/void']['res']> {
    return requestTypedApi('POST /api/pos/held-bills/void', undefined, {
      ...(input.overrideToken
        ? { headers: { 'X-Rube-Override-Token': input.overrideToken } }
        : {}),
      body: JSON.stringify({
        outletId: input.outletId,
        id: input.id,
        actorUserId: input.actorUserId,
        voidReason: input.voidReason,
      }),
    });
  },

  voidHeldBillItem(input: {
    outletId?: string;
    id: string;
    expectedVersion?: number | undefined;
    targetCartKey: string;
    nextQuantityMilli: number;
    voidReason: string;
    voidedByUserId?: string | undefined;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/pos/held-bills/void-item']['res']> {
    return requestTypedApi('POST /api/pos/held-bills/void-item', undefined, {
      ...(input.overrideToken
        ? { headers: { 'X-Rube-Override-Token': input.overrideToken } }
        : {}),
      body: JSON.stringify({
        outletId: input.outletId,
        id: input.id,
        ...(input.expectedVersion !== undefined
          ? { expectedVersion: input.expectedVersion }
          : {}),
        targetCartKey: input.targetCartKey,
        nextQuantityMilli: input.nextQuantityMilli,
        voidReason: input.voidReason,
        ...(input.voidedByUserId ? { voidedByUserId: input.voidedByUserId } : {}),
      }),
    });
  },

  deleteHeldBill(input: {
    outletId?: string;
    actorUserId?: string;
    id: string;
    voidReason?: string | undefined;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['DELETE /api/pos/held-bills']['res']> {
    return requestTypedApi('DELETE /api/pos/held-bills', undefined, {
      ...(input.overrideToken
        ? { headers: { 'X-Rube-Override-Token': input.overrideToken } }
        : {}),
      body: JSON.stringify({
        outletId: input.outletId,
        actorUserId: input.actorUserId,
        id: input.id,
        ...(input.voidReason ? { voidReason: input.voidReason } : {}),
      }),
    });
  },

  reprintOrder(
    salesOrderId: string,
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['POST /api/pos/reprint']['res']> {
    return requestTypedApi('POST /api/pos/reprint', undefined, {
      body: JSON.stringify({ salesOrderId, outletId }),
    });
  },

  voidOrder(input: {
    salesOrderId: string;
    outletId?: string | undefined;
    voidedByUserId: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/pos/void']['res']> {
    return requestTypedApi('POST /api/pos/void', undefined, {
      ...(input.overrideToken
        ? { headers: { 'X-Rube-Override-Token': input.overrideToken } }
        : {}),
      body: JSON.stringify({
        salesOrderId: input.salesOrderId,
        ...(input.outletId ? { outletId: input.outletId } : {}),
        voidedByUserId: input.voidedByUserId,
        voidReason: input.voidReason,
      }),
    });
  },

  getKdsTickets(
    outletId = 'OUTLET-HQ',
    includeServed = false
  ): Promise<PosApiEndpointMap['GET /api/kds/tickets']['res']> {
    return requestTypedApi(
      'GET /api/kds/tickets',
      `/api/kds/tickets?outletId=${encodeURIComponent(outletId)}&includeServed=${includeServed}`
    );
  },

  bumpKdsTicket(input: {
    kitchenOrderId: string;
    ackedSequenceId: number;
    newStatus: 'PREPARING' | 'READY' | 'SERVED';
  }): Promise<PosApiEndpointMap['POST /api/kds/bump']['res']> {
    return requestTypedApi('POST /api/kds/bump', undefined, {
      body: JSON.stringify(input),
    });
  },

  upsertCatalogVariant(input: {
    outletId?: string;
    variantId?: string;
    itemId?: string;
    itemName: string;
    variantName?: string;
    categoryId?: string | null;
    sku: string;
    barcode?: string | null;
    unitName: string;
    priceSatang: number;
    defaultPurchaseCostMicroBaht: number;
    initialStockMilli?: number;
    lowStockThresholdMilli?: number;
    optimalStockMilli?: number;
    isComposite?: boolean;
    useProduction?: boolean;
    isWeightedScale?: boolean;
    active?: boolean;
    modifierGroupIds?: string[];
    menuDescription?: string;
    menuBadges?: GuestMenuBadgeId[];
    performedByUserId?: string;
  }): Promise<PosApiEndpointMap['POST /api/catalog/variant']['res']> {
    return requestTypedApi('POST /api/catalog/variant', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteCatalogVariant(input: {
    variantId: string;
    performedByUserId?: string;
  }): Promise<PosApiEndpointMap['DELETE /api/catalog/variant']['res']> {
    return requestTypedApi('DELETE /api/catalog/variant', undefined, {
      body: JSON.stringify(input),
    });
  },

  uploadCatalogVariantImage(input: {
    variantId: string;
    dataUrl: string | null;
    actorUserId?: string;
  }): Promise<PosApiEndpointMap['POST /api/catalog/variant-image']['res']> {
    return requestTypedApi('POST /api/catalog/variant-image', undefined, {
      body: JSON.stringify(input),
    });
  },

  upsertCategory(input: {
    id?: string;
    name: string;
    displayColor: string;
    kitchenStation: string;
    sortOrder?: number;
  }): Promise<PosApiEndpointMap['POST /api/catalog/category']['res']> {
    return requestTypedApi('POST /api/catalog/category', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteCategory(id: string): Promise<PosApiEndpointMap['DELETE /api/catalog/category']['res']> {
    return requestTypedApi('DELETE /api/catalog/category', undefined, {
      body: JSON.stringify({ id }),
    });
  },

  upsertSupplier(input: {
    id?: string;
    code: string;
    name: string;
    taxId?: string | null;
    phone?: string | null;
  }): Promise<PosApiEndpointMap['POST /api/catalog/supplier']['res']> {
    return requestTypedApi('POST /api/catalog/supplier', undefined, {
      body: JSON.stringify(input),
    });
  },

  upsertModifierGroup(input: {
    id?: string;
    name: string;
    selectionType: 'SINGLE' | 'MULTIPLE';
    minSelections?: number;
    maxSelections?: number;
  }): Promise<PosApiEndpointMap['POST /api/catalog/modifier-group']['res']> {
    return requestTypedApi('POST /api/catalog/modifier-group', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteModifierGroup(
    id: string
  ): Promise<PosApiEndpointMap['DELETE /api/catalog/modifier-group']['res']> {
    return requestTypedApi('DELETE /api/catalog/modifier-group', undefined, {
      body: JSON.stringify({ id }),
    });
  },

  upsertModifierItem(input: {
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
  }): Promise<PosApiEndpointMap['POST /api/catalog/modifier']['res']> {
    return requestTypedApi('POST /api/catalog/modifier', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteModifierItem(
    id: string
  ): Promise<PosApiEndpointMap['DELETE /api/catalog/modifier']['res']> {
    return requestTypedApi('DELETE /api/catalog/modifier', undefined, {
      body: JSON.stringify({ id }),
    });
  },

  previewPurchaseOrder(input: {
    outletId?: string;
    supplierId: string;
    items: Array<{
      variantId: string;
      orderedQtyMilli: number;
      receivedQtyMilli: number;
      baseUnitCostMicroBaht: number;
      uomPackId?: string | null | undefined;
    }>;
    landedCosts: Array<{
      costType: 'FREIGHT' | 'CUSTOMS_DUTY' | 'INSURANCE' | 'HANDLING' | 'OTHER';
      description: string;
      amountSatang: number;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/po-preview']['res']> {
    return requestTypedApi('POST /api/warehouse/po-preview', undefined, {
      body: JSON.stringify(input),
    });
  },

  receivePurchaseOrder(input: {
    outletId?: string;
    supplierId: string;
    createdByUserId: string;
    items: Array<{
      variantId: string;
      orderedQtyMilli: number;
      receivedQtyMilli: number;
      baseUnitCostMicroBaht: number;
      uomPackId?: string | null | undefined;
    }>;
    landedCosts: Array<{
      costType: 'FREIGHT' | 'CUSTOMS_DUTY' | 'INSURANCE' | 'HANDLING' | 'OTHER';
      description: string;
      amountSatang: number;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/receive-po']['res']> {
    return requestTypedApi('POST /api/warehouse/receive-po', undefined, {
      body: JSON.stringify(input),
    });
  },

  listPoHistory(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/warehouse/po-history']['res']> {
    return requestTypedApi(
      'GET /api/warehouse/po-history',
      `/api/warehouse/po-history?outletId=${encodeURIComponent(outletId)}`
    );
  },

  executePrepBuild(input: {
    outletId?: string;
    compositeVariantId: string;
    builtQtyMilli: number;
    performedByUserId: string;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/build-prep']['res']> {
    return requestTypedApi('POST /api/warehouse/build-prep', undefined, {
      body: JSON.stringify(input),
    });
  },

  upsertBomEdge(
    edge: BomEdgeDto
  ): Promise<PosApiEndpointMap['POST /api/warehouse/bom-edge']['res']> {
    return requestTypedApi('POST /api/warehouse/bom-edge', undefined, {
      body: JSON.stringify(edge),
    });
  },

  deleteBomEdge(
    compositeVariantId: string,
    componentVariantId: string
  ): Promise<PosApiEndpointMap['DELETE /api/warehouse/bom-edge']['res']> {
    return requestTypedApi('DELETE /api/warehouse/bom-edge', undefined, {
      body: JSON.stringify({ compositeVariantId, componentVariantId }),
    });
  },

  previewBomRecipe(input: {
    outletId?: string;
    compositeVariantId: string;
    qtyMilli: number;
    selectedModifierIds: string[];
  }): Promise<PosApiEndpointMap['POST /api/warehouse/bom-preview']['res']> {
    return requestTypedApi('POST /api/warehouse/bom-preview', undefined, {
      body: JSON.stringify({
        ...input,
        quantityMilli: input.qtyMilli,
      }),
    });
  },

  adjustStock(input: {
    outletId?: string;
    variantId: string;
    quantityDeltaMilli: number;
    reason: string;
    performedByUserId: string;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/adjust-stock']['res']> {
    return requestTypedApi('POST /api/warehouse/adjust-stock', undefined, {
      body: JSON.stringify(input),
    });
  },

  executeStocktake(input: {
    outletId?: string;
    createdByUserId: string;
    items: Array<{ variantId: string; countedStockMilli: number }>;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/stocktake']['res']> {
    return requestTypedApi('POST /api/warehouse/stocktake', undefined, {
      body: JSON.stringify(input),
    });
  },

  registerOutlet(input: {
    code: string;
    name: string;
    isWarehouse?: boolean;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/outlet']['res']> {
    return requestTypedApi('POST /api/warehouse/outlet', undefined, {
      body: JSON.stringify(input),
    });
  },

  listTransfers(): Promise<PosApiEndpointMap['GET /api/warehouse/transfers']['res']> {
    return requestTypedApi('GET /api/warehouse/transfers');
  },

  dispatchTransfer(input: {
    sourceOutletId: string;
    destinationOutletId: string;
    dispatchedByUserId: string;
    items: Array<{ variantId: string; quantityMilli: number }>;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/transfer-dispatch']['res']> {
    return requestTypedApi('POST /api/warehouse/transfer-dispatch', undefined, {
      body: JSON.stringify(input),
    });
  },

  receiveTransfer(input: {
    transferOrderId: string;
    receivedByUserId: string;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/transfer-receive']['res']> {
    return requestTypedApi('POST /api/warehouse/transfer-receive', undefined, {
      body: JSON.stringify(input),
    });
  },

  listInventoryLedger(
    outletId = 'OUTLET-HQ',
    variantId?: string
  ): Promise<PosApiEndpointMap['GET /api/warehouse/ledger']['res']> {
    const q = variantId
      ? `/api/warehouse/ledger?outletId=${encodeURIComponent(outletId)}&variantId=${encodeURIComponent(variantId)}`
      : `/api/warehouse/ledger?outletId=${encodeURIComponent(outletId)}`;
    return requestTypedApi('GET /api/warehouse/ledger', q);
  },

  openShift(input: {
    outletId?: string;
    terminalId?: string;
    openedByUserId: string;
    openingCashSatang: number;
    notes?: string;
  }): Promise<PosApiEndpointMap['POST /api/shift/open']['res']> {
    return requestTypedApi('POST /api/shift/open', undefined, {
      body: JSON.stringify(input),
    });
  },

  recordCashMovement(input: {
    outletId?: string;
    terminalId?: string;
    shiftId?: string;
    movementType: 'PAID_IN' | 'PAID_OUT' | 'CASH_DROP';
    amountSatang: number;
    reason: string;
    performedByUserId: string;
  }): Promise<PosApiEndpointMap['POST /api/shift/cash-movement']['res']> {
    return requestTypedApi('POST /api/shift/cash-movement', undefined, {
      body: JSON.stringify(input),
    });
  },

  closeShiftAndBackup(input: {
    outletId?: string;
    terminalId?: string;
    shiftId?: string | undefined;
    countedCashSatang: number;
    countedForeignThbSatang?: number;
    countedForeignUsdSatang?: number;
    countedCashIsNativeOnly?: boolean;
    closedByUserId: string;
    reopenNextShift?: boolean;
    notes?: string;
  }): Promise<PosApiEndpointMap['POST /api/shift/close-and-reopen']['res']> {
    return requestTypedApi('POST /api/shift/close-and-reopen', undefined, {
      body: JSON.stringify(input),
    });
  },

  listUsbBackupDrives(): Promise<PosApiEndpointMap['GET /api/usb-backup/drives']['res']> {
    return requestTypedApi('GET /api/usb-backup/drives');
  },

  saveUsbBackupConfig(input: {
    customBackupDir: string;
    mirrorToLocalFallback: boolean;
  }): Promise<PosApiEndpointMap['POST /api/usb-backup/config']['res']> {
    return requestTypedApi('POST /api/usb-backup/config', undefined, {
      body: JSON.stringify(input),
    });
  },

  runUsbBackupNow(): Promise<PosApiEndpointMap['POST /api/usb-backup/run-now']['res']> {
    return requestTypedApi('POST /api/usb-backup/run-now', undefined, {
      body: JSON.stringify({}),
    });
  },

  simulateYankUsb(): Promise<PosApiEndpointMap['POST /api/shift/simulate-yank-usb']['res']> {
    return requestTypedApi('POST /api/shift/simulate-yank-usb');
  },

  getReports(
    outletId = 'OUTLET-HQ',
    shiftId?: string,
    dateRange?: { startDate?: string | undefined; endDate?: string | undefined }
  ): Promise<PosApiEndpointMap['GET /api/reports']['res']> {
    const params = new URLSearchParams({ outletId });
    if (shiftId) params.set('shiftId', shiftId);
    if (dateRange?.startDate) params.set('startDate', dateRange.startDate);
    if (dateRange?.endDate) params.set('endDate', dateRange.endDate);
    return requestTypedApi('GET /api/reports', `/api/reports?${params.toString()}`);
  },

  switchBusinessProfile(
    profile: BusinessProfile,
    updatedByUserId: string
  ): Promise<PosApiEndpointMap['POST /api/profile/switch']['res']> {
    return requestTypedApi('POST /api/profile/switch', undefined, {
      body: JSON.stringify({ profile, updatedByUserId }),
    });
  },

  updateStoreSettings(input: {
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
    updatedByUserId: string;
  }): Promise<PosApiEndpointMap['POST /api/settings/store']['res']> {
    return requestTypedApi('POST /api/settings/store', undefined, {
      body: JSON.stringify(input),
    });
  },

  updateFiscalConfig(
    input: Partial<FiscalConfigDto> & { updatedByUserId?: string }
  ): Promise<PosApiEndpointMap['POST /api/settings/fiscal']['res']> {
    return requestTypedApi('POST /api/settings/fiscal', undefined, {
      body: JSON.stringify(input),
    });
  },

  updateUiLocale(input: {
    uiLocale: LocaleCode;
    receiptLocale?: LocaleCode;
  }): Promise<PosApiEndpointMap['POST /api/settings/locale']['res']> {
    return requestTypedApi('POST /api/settings/locale', undefined, {
      body: JSON.stringify(input),
    });
  },

  listSecurityAuditLogs(
    limit = 60
  ): Promise<PosApiEndpointMap['GET /api/security/audit-logs']['res']> {
    return requestTypedApi(
      'GET /api/security/audit-logs',
      `/api/security/audit-logs?limit=${limit}`
    );
  },

  openClusterPairingPin(): Promise<PosApiEndpointMap['POST /api/cluster/open-pin']['res']> {
    return requestTypedApi('POST /api/cluster/open-pin');
  },

  setPrinterReadyState(
    ready: boolean
  ): Promise<PosApiEndpointMap['POST /api/hal/printer-state']['res']> {
    return requestTypedApi('POST /api/hal/printer-state', undefined, {
      body: JSON.stringify({ ready }),
    });
  },

  setUpsPowerState(input: {
    acPresent: boolean;
    batteryChargePercent: number;
  }): Promise<PosApiEndpointMap['POST /api/hal/ups-state']['res']> {
    return requestTypedApi('POST /api/hal/ups-state', undefined, {
      body: JSON.stringify(input),
    });
  },

  // Local QR Table Ordering & Captive Portal APIs (POS Loopback Port 4173)
  getQrOrderingConfig(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/qr-ordering/config']['res']> {
    return requestTypedApi(
      'GET /api/qr-ordering/config',
      `/api/qr-ordering/config?outletId=${encodeURIComponent(outletId)}`
    );
  },

  getQrNfcTagPackages(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/qr-ordering/nfc-tags']['res']> {
    return requestTypedApi(
      'GET /api/qr-ordering/nfc-tags',
      `/api/qr-ordering/nfc-tags?outletId=${encodeURIComponent(outletId)}`
    );
  },

  saveQrOrderingConfig(
    input: Partial<QrOrderingConfigDto> & { outletId?: string }
  ): Promise<PosApiEndpointMap['POST /api/qr-ordering/config']['res']> {
    return requestTypedApi('POST /api/qr-ordering/config', undefined, {
      body: JSON.stringify(input),
    });
  },

  uploadQrBrandImage(input: {
    kind: 'LOGO' | 'HERO';
    dataUrl: string | null;
    outletId?: string;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/brand-image']['res']> {
    return requestTypedApi('POST /api/qr-ordering/brand-image', undefined, {
      body: JSON.stringify(input),
    });
  },

  fetchQrBrandPreviewHtml(input: {
    outletId?: string;
    locale?: 'th' | 'lo' | 'en';
    brandTheme?: Partial<GuestBrandThemeConfigDto>;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/brand-preview']['res']> {
    return requestTypedApi('POST /api/qr-ordering/brand-preview', undefined, {
      body: JSON.stringify(input),
    });
  },

  openTableQrSession(input: {
    outletId?: string;
    tableLabel: string;
    openedByName?: string;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/table-session']['res']> {
    return requestTypedApi('POST /api/qr-ordering/table-session', undefined, {
      body: JSON.stringify(input),
    });
  },

  revokeTableQrSession(input: {
    outletId?: string;
    tableLabel: string;
  }): Promise<PosApiEndpointMap['DELETE /api/qr-ordering/table-session']['res']> {
    return requestTypedApi('DELETE /api/qr-ordering/table-session', undefined, {
      body: JSON.stringify(input),
    });
  },

  listQrGuestOrders(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/qr-ordering/orders']['res']> {
    return requestTypedApi(
      'GET /api/qr-ordering/orders',
      `/api/qr-ordering/orders?outletId=${encodeURIComponent(outletId)}`
    );
  },

  acceptQrGuestOrder(input: {
    outletId?: string;
    guestOrderId: string;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/orders/accept']['res']> {
    return requestTypedApi('POST /api/qr-ordering/orders/accept', undefined, {
      body: JSON.stringify(input),
    });
  },

  rejectQrGuestOrder(input: {
    outletId?: string;
    guestOrderId: string;
    reason: string;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/orders/reject']['res']> {
    return requestTypedApi('POST /api/qr-ordering/orders/reject', undefined, {
      body: JSON.stringify(input),
    });
  },

  acknowledgeQrServiceCall(input: {
    outletId?: string;
    callId: string;
  }): Promise<PosApiEndpointMap['POST /api/qr-ordering/service-calls/ack']['res']> {
    return requestTypedApi('POST /api/qr-ordering/service-calls/ack', undefined, {
      body: JSON.stringify(input),
    });
  },

  getBarcodeLabelConfig(): Promise<
    PosApiEndpointMap['GET /api/warehouse/barcode-label-config']['res']
  > {
    return requestTypedApi('GET /api/warehouse/barcode-label-config');
  },

  saveBarcodeLabelConfig(
    config: Partial<BarcodeLabelPrinterConfigDto>
  ): Promise<PosApiEndpointMap['POST /api/warehouse/barcode-label-config']['res']> {
    return requestTypedApi('POST /api/warehouse/barcode-label-config', undefined, {
      body: JSON.stringify(config),
    });
  },

  printBarcodeLabels(input: {
    targetMode?: BarcodeLabelTargetMode | undefined;
    tcpHost?: string | undefined;
    tcpPort?: number | undefined;
    windowsPrinterName?: string | undefined;
    gapMm?: number | undefined;
    dryRun?: boolean | undefined;
    frames: Array<{
      variantId?: string | undefined;
      sku?: string | undefined;
      barcodeValue?: string | undefined;
      packedBitmapBase64: string;
      widthPx: number;
      heightPx: number;
      labelWidthMm: number;
      labelHeightMm: number;
      copies: number;
    }>;
  }): Promise<PosApiEndpointMap['POST /api/warehouse/print-barcode-labels']['res']> {
    return requestTypedApi('POST /api/warehouse/print-barcode-labels', undefined, {
      body: JSON.stringify(input),
    });
  },

  getCloudCompanionStatus(): Promise<
    PosApiEndpointMap['GET /api/settings/cloud-companion']['res']
  > {
    return requestTypedApi('GET /api/settings/cloud-companion');
  },

  updateCloudCompanionConfig(
    patch: Partial<CloudCompanionConfigDto>
  ): Promise<PosApiEndpointMap['POST /api/settings/cloud-companion']['res']> {
    return requestTypedApi('POST /api/settings/cloud-companion', undefined, {
      body: JSON.stringify(patch),
    });
  },

  startCloudPairing(input: {
    outletId?: string;
    apiBaseUrl?: string;
    webPortalBaseUrl?: string;
    terminalLabel?: string;
  }): Promise<PosApiEndpointMap['POST /api/settings/cloud-companion/pair-start']['res']> {
    return requestTypedApi('POST /api/settings/cloud-companion/pair-start', undefined, {
      body: JSON.stringify(input),
    });
  },

  pollCloudPairing(): Promise<
    PosApiEndpointMap['POST /api/settings/cloud-companion/pair-poll']['res']
  > {
    return requestTypedApi('POST /api/settings/cloud-companion/pair-poll', undefined, {
      body: JSON.stringify({}),
    });
  },

  revokeCloudCompanion(): Promise<
    PosApiEndpointMap['POST /api/settings/cloud-companion/revoke']['res']
  > {
    return requestTypedApi('POST /api/settings/cloud-companion/revoke', undefined, {
      body: JSON.stringify({}),
    });
  },

  flushCloudOutbox(): Promise<
    PosApiEndpointMap['POST /api/settings/cloud-companion/flush']['res']
  > {
    return requestTypedApi('POST /api/settings/cloud-companion/flush', undefined, {
      body: JSON.stringify({}),
    });
  },

  sendCloudTestAlert(
    outletId?: string
  ): Promise<PosApiEndpointMap['POST /api/settings/cloud-companion/test-alert']['res']> {
    return requestTypedApi('POST /api/settings/cloud-companion/test-alert', undefined, {
      body: JSON.stringify({ ...(outletId ? { outletId } : {}) }),
    });
  },

  checkAutoUpdate(
    force = true
  ): Promise<PosApiEndpointMap['POST /api/settings/auto-update/check']['res']> {
    return requestTypedApi('POST /api/settings/auto-update/check', undefined, {
      body: JSON.stringify({ force }),
    });
  },

  applyAutoUpdate(input: {
    ownerPin: string;
    expectedVersion?: string;
    hasActiveCartItems?: boolean;
    dryRun?: boolean;
  }): Promise<PosApiEndpointMap['POST /api/settings/auto-update/apply']['res']> {
    return requestTypedApi('POST /api/settings/auto-update/apply', undefined, {
      body: JSON.stringify(input),
    });
  },

  // =========================================================================
  // Construction Materials Mode (`CONSTRUCTION`) APIs
  // =========================================================================

  getConstructionBootstrap(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/construction/bootstrap']['res']> {
    return requestTypedApi(
      'GET /api/construction/bootstrap',
      `/api/construction/bootstrap?outletId=${encodeURIComponent(outletId)}`
    );
  },

  upsertVariantConstructionSpec(input: {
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
  }): Promise<PosApiEndpointMap['POST /api/construction/specs']['res']> {
    return requestTypedApi('POST /api/construction/specs', undefined, {
      body: JSON.stringify(input),
    });
  },

  listVariantUomPacks(
    variantId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/uom-packs']['res']> {
    const q = variantId
      ? `/api/construction/uom-packs?variantId=${encodeURIComponent(variantId)}`
      : '/api/construction/uom-packs';
    return requestTypedApi('GET /api/construction/uom-packs', q);
  },

  findUomPackByBarcode(
    barcode: string
  ): Promise<PosApiEndpointMap['GET /api/construction/uom-packs?barcode']['res']> {
    return requestTypedApi(
      'GET /api/construction/uom-packs?barcode',
      `/api/construction/uom-packs?barcode=${encodeURIComponent(barcode)}`
    );
  },

  upsertVariantUomPack(input: {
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
  }): Promise<PosApiEndpointMap['POST /api/construction/uom-packs']['res']> {
    return requestTypedApi('POST /api/construction/uom-packs', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteVariantUomPack(
    id: string
  ): Promise<PosApiEndpointMap['DELETE /api/construction/uom-packs']['res']> {
    return requestTypedApi(
      'DELETE /api/construction/uom-packs',
      `/api/construction/uom-packs?id=${encodeURIComponent(id)}`
    );
  },

  listVariantPriceTiers(
    variantId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/price-tiers']['res']> {
    const q = variantId
      ? `/api/construction/price-tiers?variantId=${encodeURIComponent(variantId)}`
      : '/api/construction/price-tiers';
    return requestTypedApi('GET /api/construction/price-tiers', q);
  },

  upsertVariantPriceTier(input: {
    id?: string;
    variantId: string;
    uomPackId?: string | null;
    priceTier: CustomerPriceTier;
    minQtyMilli: number;
    unitPriceSatang: number;
  }): Promise<PosApiEndpointMap['POST /api/construction/price-tiers']['res']> {
    return requestTypedApi('POST /api/construction/price-tiers', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteVariantPriceTier(
    id: string
  ): Promise<PosApiEndpointMap['DELETE /api/construction/price-tiers']['res']> {
    return requestTypedApi(
      'DELETE /api/construction/price-tiers',
      `/api/construction/price-tiers?id=${encodeURIComponent(id)}`
    );
  },

  executeBulkPriceUpdate(
    input: Omit<BulkPriceUpdateInput, 'performedByUserId'> & { performedByUserId?: string }
  ): Promise<PosApiEndpointMap['POST /api/construction/bulk-price-update']['res']> {
    return requestTypedApi('POST /api/construction/bulk-price-update', undefined, {
      body: JSON.stringify(input),
    });
  },

  listCustomers(
    search?: string,
    includeInactive = false
  ): Promise<PosApiEndpointMap['GET /api/construction/customers']['res']> {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (includeInactive) params.set('includeInactive', '1');
    const qs = params.toString();
    return requestTypedApi(
      'GET /api/construction/customers',
      `/api/construction/customers${qs ? `?${qs}` : ''}`
    );
  },

  upsertCustomer(input: {
    id?: string;
    customerCode?: string;
    name: string;
    contactPerson?: string;
    priceTier?: CustomerPriceTier;
    taxId?: string;
    branchCode?: string;
    phone?: string;
    billingAddress?: string;
    defaultSiteAddress?: string;
    creditEnabled?: boolean;
    creditLimitSatang?: number;
    paymentTermDays?: number;
    notes?: string;
    active?: boolean;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/construction/customers']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/construction/customers', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  getCustomerArSummary(
    customerId: string
  ): Promise<PosApiEndpointMap['GET /api/construction/customers/ar-summary']['res']> {
    return requestTypedApi(
      'GET /api/construction/customers/ar-summary',
      `/api/construction/customers/ar-summary?customerId=${encodeURIComponent(customerId)}`
    );
  },

  listCustomerProjects(
    customerId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/projects']['res']> {
    const q = customerId
      ? `/api/construction/projects?customerId=${encodeURIComponent(customerId)}`
      : '/api/construction/projects';
    return requestTypedApi('GET /api/construction/projects', q);
  },

  upsertCustomerProject(input: {
    id?: string;
    customerId: string;
    projectCode?: string;
    projectName: string;
    siteAddress?: string;
    siteContactName?: string;
    siteContactPhone?: string;
    active?: boolean;
  }): Promise<PosApiEndpointMap['POST /api/construction/projects']['res']> {
    return requestTypedApi('POST /api/construction/projects', undefined, {
      body: JSON.stringify(input),
    });
  },

  estimateMaterialArea(input: {
    variantId: string;
    areaSqmMilli: number;
    wasteBps?: number;
    coverageMilliOverride?: number;
  }): Promise<PosApiEndpointMap['POST /api/construction/estimate-area']['res']> {
    return requestTypedApi('POST /api/construction/estimate-area', undefined, {
      body: JSON.stringify(input),
    });
  },

  searchSerialOrTintHistory(
    query: string,
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/construction/serial-tint-search']['res']> {
    return requestTypedApi(
      'GET /api/construction/serial-tint-search',
      `/api/construction/serial-tint-search?outletId=${encodeURIComponent(outletId)}&q=${encodeURIComponent(query)}`
    );
  },

  listPendingCustomerPickups(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/construction/pending-pickups']['res']> {
    return requestTypedApi(
      'GET /api/construction/pending-pickups',
      `/api/construction/pending-pickups?outletId=${encodeURIComponent(outletId)}`
    );
  },

  listQuotations(
    outletId = 'OUTLET-HQ'
  ): Promise<PosApiEndpointMap['GET /api/construction/quotations']['res']> {
    return requestTypedApi(
      'GET /api/construction/quotations',
      `/api/construction/quotations?outletId=${encodeURIComponent(outletId)}`
    );
  },

  upsertQuotation(input: {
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
  }): Promise<PosApiEndpointMap['POST /api/construction/quotations']['res']> {
    return requestTypedApi('POST /api/construction/quotations', undefined, {
      body: JSON.stringify(input),
    });
  },

  updateQuotationStatus(
    quotationId: string,
    status: 'DRAFT' | 'SENT' | 'EXPIRED' | 'CANCELLED'
  ): Promise<PosApiEndpointMap['POST /api/construction/quotations/status']['res']> {
    return requestTypedApi('POST /api/construction/quotations/status', undefined, {
      body: JSON.stringify({ quotationId, status }),
    });
  },

  listRemainingDeliveries(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/deliveries/remaining']['res']> {
    const params = new URLSearchParams({ outletId });
    if (salesOrderId) params.set('salesOrderId', salesOrderId);
    return requestTypedApi(
      'GET /api/construction/deliveries/remaining',
      `/api/construction/deliveries/remaining?${params.toString()}`
    );
  },

  listDeliveryOrders(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/deliveries']['res']> {
    const params = new URLSearchParams({ outletId });
    if (salesOrderId) params.set('salesOrderId', salesOrderId);
    return requestTypedApi(
      'GET /api/construction/deliveries',
      `/api/construction/deliveries?${params.toString()}`
    );
  },

  createPartialDelivery(input: {
    salesOrderId: string;
    siteAddress?: string;
    driverOrPlate?: string;
    receiverName?: string;
    status?: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED';
    enqueueYardPicking?: boolean;
    notes?: string;
    items: Array<{ salesOrderItemId: string; deliveredSoldQtyMilli: number }>;
  }): Promise<PosApiEndpointMap['POST /api/construction/deliveries']['res']> {
    return requestTypedApi('POST /api/construction/deliveries', undefined, {
      body: JSON.stringify(input),
    });
  },

  updateDeliveryOrderStatus(input: {
    deliveryOrderId: string;
    status: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
    receiverName?: string;
  }): Promise<PosApiEndpointMap['POST /api/construction/deliveries/status']['res']> {
    return requestTypedApi('POST /api/construction/deliveries/status', undefined, {
      body: JSON.stringify(input),
    });
  },

  listArInvoices(params?: {
    outletId?: string;
    customerId?: string;
    projectId?: string;
    openOnly?: boolean;
    overdueOnly?: boolean;
  }): Promise<PosApiEndpointMap['GET /api/construction/ar/invoices']['res']> {
    const qs = new URLSearchParams();
    qs.set('outletId', params?.outletId ?? 'OUTLET-HQ');
    if (params?.customerId) qs.set('customerId', params.customerId);
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.openOnly) qs.set('openOnly', '1');
    if (params?.overdueOnly) qs.set('overdueOnly', '1');
    return requestTypedApi(
      'GET /api/construction/ar/invoices',
      `/api/construction/ar/invoices?${qs.toString()}`
    );
  },

  listArPayments(
    outletId = 'OUTLET-HQ',
    customerId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/ar/payments']['res']> {
    const qs = new URLSearchParams({ outletId });
    if (customerId) qs.set('customerId', customerId);
    return requestTypedApi(
      'GET /api/construction/ar/payments',
      `/api/construction/ar/payments?${qs.toString()}`
    );
  },

  recordArPayment(input: {
    outletId?: string;
    terminalId?: string;
    shiftId?: string;
    customerId: string;
    legs: ArPaymentLegInput[];
    whtDeductedSatang?: number;
    whtCertificateRef?: string;
    settlementDiscountSatang?: number;
    allocations: ArPaymentAllocationInput[];
    notes?: string;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/construction/ar/payments']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/construction/ar/payments', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  reverseArPayment(input: {
    arPaymentId: string;
    outletId?: string;
    terminalId?: string;
    shiftId?: string;
    reason: string;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/construction/ar/payments/reverse']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/construction/ar/payments/reverse', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  listArBillingStatements(
    outletId = 'OUTLET-HQ',
    customerId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/ar/statements']['res']> {
    const qs = new URLSearchParams({ outletId });
    if (customerId) qs.set('customerId', customerId);
    return requestTypedApi(
      'GET /api/construction/ar/statements',
      `/api/construction/ar/statements?${qs.toString()}`
    );
  },

  createArBillingStatement(input: {
    outletId?: string;
    customerId: string;
    projectId?: string | null;
    arInvoiceIds?: string[];
    dueDateIso?: string;
    notes?: string;
  }): Promise<PosApiEndpointMap['POST /api/construction/ar/statements']['res']> {
    return requestTypedApi('POST /api/construction/ar/statements', undefined, {
      body: JSON.stringify(input),
    });
  },

  getArAgingReport(
    outletId = 'OUTLET-HQ',
    asOfDate?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/ar/aging']['res']> {
    const qs = new URLSearchParams({ outletId });
    if (asOfDate) qs.set('asOfDate', asOfDate);
    return requestTypedApi(
      'GET /api/construction/ar/aging',
      `/api/construction/ar/aging?${qs.toString()}`
    );
  },

  listSalesReturns(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<PosApiEndpointMap['GET /api/construction/returns']['res']> {
    const qs = new URLSearchParams({ outletId });
    if (salesOrderId) qs.set('salesOrderId', salesOrderId);
    return requestTypedApi(
      'GET /api/construction/returns',
      `/api/construction/returns?${qs.toString()}`
    );
  },

  createPartialSalesReturn(input: {
    salesOrderId: string;
    outletId?: string;
    terminalId?: string;
    shiftId?: string;
    refundMethod: 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET';
    restockingFeeSatang?: number;
    reason: string;
    items: SalesReturnItemInput[];
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/construction/returns']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/construction/returns', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  reverseSalesReturn(input: {
    salesReturnId: string;
    outletId?: string;
    terminalId?: string;
    shiftId?: string;
    reason: string;
    overrideToken?: string | undefined;
  }): Promise<PosApiEndpointMap['POST /api/construction/returns/reverse']['res']> {
    const { overrideToken, ...bodyPayload } = input;
    return requestTypedApi('POST /api/construction/returns/reverse', undefined, {
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  // ----------------------------------------------------------------------
  // Staff Mobile Barcode Scanner & Draft Product Intake Queue
  // ----------------------------------------------------------------------
  getStaffScannerState(): Promise<PosApiEndpointMap['GET /api/staff-scanner/state']['res']> {
    return requestTypedApi('GET /api/staff-scanner/state');
  },

  updateStaffScannerConfig(
    patch: Partial<StaffScannerConfigDto>
  ): Promise<PosApiEndpointMap['POST /api/staff-scanner/config']['res']> {
    return requestTypedApi('POST /api/staff-scanner/config', undefined, {
      body: JSON.stringify(patch),
    });
  },

  rotateStaffPairingCode(): Promise<
    PosApiEndpointMap['POST /api/staff-scanner/rotate-pairing']['res']
  > {
    return requestTypedApi('POST /api/staff-scanner/rotate-pairing', undefined, {
      body: JSON.stringify({}),
    });
  },

  revokeStaffDevice(
    deviceId: string
  ): Promise<PosApiEndpointMap['POST /api/staff-scanner/devices/revoke']['res']> {
    return requestTypedApi('POST /api/staff-scanner/devices/revoke', undefined, {
      body: JSON.stringify({ deviceId }),
    });
  },

  importStaffMasterCatalogCsv(
    csvText: string
  ): Promise<PosApiEndpointMap['POST /api/staff-scanner/master-catalog/import']['res']> {
    return requestTypedApi('POST /api/staff-scanner/master-catalog/import', undefined, {
      body: JSON.stringify({ csvText }),
    });
  },

  clearStaffMasterCatalog(): Promise<
    PosApiEndpointMap['POST /api/staff-scanner/master-catalog/clear']['res']
  > {
    return requestTypedApi('POST /api/staff-scanner/master-catalog/clear', undefined, {
      body: JSON.stringify({}),
    });
  },

  approveStaffDraft(input: {
    draftId: string;
    overrides?: {
      targetOutletId?: string;
      itemName?: string;
      sku?: string;
      categoryId?: string | null;
      categoryName?: string;
      unitName?: string;
      priceSatang?: number;
      costMicroBaht?: number;
      receiveQtyMilli?: number;
      notes?: string;
    };
  }): Promise<PosApiEndpointMap['POST /api/staff-scanner/drafts/approve']['res']> {
    return requestTypedApi('POST /api/staff-scanner/drafts/approve', undefined, {
      body: JSON.stringify(input),
    });
  },

  approveAllStaffDrafts(
    overridesByDraftId?: Record<
      string,
      {
        targetOutletId?: string;
        itemName?: string;
        sku?: string;
        categoryId?: string | null;
        categoryName?: string;
        unitName?: string;
        priceSatang?: number;
        costMicroBaht?: number;
        receiveQtyMilli?: number;
        notes?: string;
      }
    >
  ): Promise<PosApiEndpointMap['POST /api/staff-scanner/drafts/approve-all']['res']> {
    return requestTypedApi('POST /api/staff-scanner/drafts/approve-all', undefined, {
      body: JSON.stringify(overridesByDraftId ? { overridesByDraftId } : {}),
    });
  },

  rejectStaffDraft(input: {
    draftId: string;
    reason?: string;
  }): Promise<PosApiEndpointMap['POST /api/staff-scanner/drafts/reject']['res']> {
    return requestTypedApi('POST /api/staff-scanner/drafts/reject', undefined, {
      body: JSON.stringify(input),
    });
  },

  deleteStaffDraft(
    draftId: string
  ): Promise<PosApiEndpointMap['DELETE /api/staff-scanner/drafts/:draft_id']['res']> {
    return requestTypedApi(
      'DELETE /api/staff-scanner/drafts/:draft_id',
      `/api/staff-scanner/drafts/${encodeURIComponent(draftId)}`
    );
  },
};
