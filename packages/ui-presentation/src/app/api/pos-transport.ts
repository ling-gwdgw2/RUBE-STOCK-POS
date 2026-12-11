import type {
  ArAgingReportDto,
  ArBillingStatementDto,
  ArInvoiceDto,
  ArPaymentAllocationInput,
  ArPaymentDto,
  ArPaymentLegInput,
  AutoUpdateApplyResultDto,
  AutoUpdateCheckResultDto,
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelTargetMode,
  BomEdgeDto,
  BootstrapPayload,
  StaffPairedDeviceDto,
  StaffProductDraftDto,
  StaffScannerConfigDto,
  StaffScannerStatePayloadDto,
  BulkPriceUpdateInput,
  BulkPriceUpdateResultDto,
  BusinessProfile,
  CashRoundingStepMajor,
  CatalogVariantDetailDto,
  CategoryDto,
  CheckoutConstructionMetaInput,
  CheckoutOrderRequest,
  CloudCompanionConfigDto,
  CloudCompanionStatusDto,
  CloudOutboxRecordDto,
  CloudPairingPollResponseDto,
  CloudPairingStartResponseDto,
  ComponentRole,
  CountryCode,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerPriceTier,
  CustomerProjectDto,
  DeliveryOrderDto,
  DiscoveredStorageDriveDto,
  FiscalConfigDto,
  ForeignTenderCurrencyCode,
  FxCashTenderDetailDto,
  FxRatesConfigDto,
  GuestBrandThemeConfigDto,
  GuestMenuBadgeId,
  GuestOrderRecordDto,
  GuestServiceCallDto,
  HeldBillRecordDto,
  KdsTicketDto,
  LaoQrVerificationPolicy,
  LocaleCode,
  MaterialEstimatorResultDto,
  ModifierDto,
  ModifierGroupWithItemsDto,
  NfcTableTagPackageDto,
  OrderLineRemainingDeliveryDto,
  PosShiftDto,
  PrintedReceiptPreview,
  PrinterHardwareConfigDto,
  QrOrderingConfigDto,
  QrOrderingRuntimeStatusDto,
  QuotationDto,
  QuotationItemInput,
  SalesOrderConstructionSummaryDto,
  SalesOrderHistoryDto,
  SalesReturnDto,
  SalesReturnItemInput,
  SplitPaymentLegInput,
  StaffUserDto,
  StoreIdentitySettingsDto,
  SupplierDto,
  TableQrSessionDto,
  TaxMode,
  UpsAlertBannerDto,
  UsbBackupConfigStatusDto,
  UsbBackupFileDto,
  UserRole,
  VariantConstructionSpecDto,
  VariantPendingCustomerPickupDto,
  VariantPriceTierDto,
  VariantUomPackDto,
  YardStationCode,
} from '../types.ts';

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
    const data = (await res.json().catch(() => ({}))) as T & { error?: string };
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

export interface SlipConfirmationModalDto {
  valid: boolean;
  errorCode?: string;
  errorMessageThai?: string;
  bankCode?: string;
  bankDisplayNameThai?: string;
  transRefLast4?: string;
  slipTransRefHash?: string;
  expectedAmountFormatted?: string;
  visualPromptThai?: string;
}

export interface ReportsBundleDto {
  zReport: {
    shiftId: string;
    shiftNumber: string;
    status: string;
    openedAt: string;
    closedAt: string | null;
    completedOrdersCount: number;
    voidedOrdersCount: number;
    openingCashSatang: number;
    openingCashFormatted: string;
    grossSalesSatang: number;
    grossSalesFormatted: string;
    discountTotalSatang: number;
    discountsFormatted: string;
    netBeforeTaxSatang: number;
    netBeforeTaxFormatted: string;
    vatTotalSatang: number;
    vat7PercentFormatted: string;
    netSalesTotalSatang: number;
    netSalesTotalFormatted: string;
    cashSalesSatang: number | null;
    cashSalesFormatted: string | null;
    promptPayQrSalesSatang: number;
    promptPaySalesFormatted: string;
    cardSalesSatang: number;
    cardSalesFormatted: string;
    voucherSalesSatang: number;
    voucherSalesFormatted: string;
    paidInSatang: number;
    paidInFormatted: string;
    paidOutSatang: number;
    paidOutFormatted: string;
    cashDropSatang: number;
    cashDropFormatted: string;
    voidedTotalSatang: number;
    voidedTotalFormatted: string;
    expectedCashSatang: number | null;
    expectedDrawerCashFormatted: string | null;
    expectedCashRedacted?: boolean | undefined;
    countedCashSatang: number | null;
    countedDrawerCashFormatted: string | null;
    cashVarianceSatang: number | null;
    cashVarianceFormatted: string | null;
    fxCashSummaryFormatted?: {
      fxTransactionsCount: number;
      thbCollectedSatang: number;
      thbEquivalentBaseSatang: number;
      usdCollectedSatang: number;
      usdEquivalentBaseSatang: number;
      totalForeignEquivalentBaseSatang: number;
      expectedNativeBaseCashInDrawerSatang: number;
      thbCollectedFormatted: string;
      thbEquivalentFormatted: string;
      usdCollectedFormatted: string;
      usdEquivalentFormatted: string;
      totalForeignEquivalentFormatted: string;
      expectedNativeBaseCashFormatted: string;
    } | undefined;
  } | null;
  abbReport: {
    outletId: string;
    activeInvoiceCount: number;
    voidedInvoiceCount: number;
    totalTaxableBaseFormatted: string;
    totalVatFormatted: string;
    totalGrossFormatted: string;
    invoices: Array<{
      salesOrderId: string;
      abbTaxInvoiceNo: string;
      receiptNumber: string;
      orderType: string;
      status: string;
      netBeforeTaxFormatted: string;
      taxFormatted: string;
      totalFormatted: string;
      createdAt: string;
    }>;
  } | null;
  valuationReport: {
    outletId: string;
    totalWarehouseValuationFormatted: string;
    lines: Array<{
      variantId: string;
      sku: string;
      itemName: string;
      stockFormatted: string;
      macFormatted: string;
      valuationFormatted: string;
    }>;
  } | null;
  marginReport: {
    outletId: string;
    totalRevenueFormatted: string;
    totalCogsFormatted: string;
    totalGrossProfitFormatted: string;
    totalGrossMarginPercentFormatted: string;
    lines: Array<{
      variantId: string;
      itemName: string;
      soldQtyMilli: number;
      soldQtyFormatted: string;
      revenueFormatted: string;
      cogsFormatted: string;
      grossProfitFormatted: string;
      grossMarginPercentFormatted: string;
    }>;
  } | null;
  shiftsHistory: BootstrapPayload['shiftsHistory'];
  usbBackups: UsbBackupFileDto[];
}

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
  }): Promise<{
    ok: boolean;
    ownerUser: StaffUserDto;
    activeShift: PosShiftDto;
    storeSettings: StoreIdentitySettingsDto;
    recoveryKitFilename: string;
    recoveryKitContent: string;
    sessionToken?: string;
    expiresAt?: string;
  }> {
    const res = await requestJson<{
      ok: boolean;
      ownerUser: StaffUserDto;
      activeShift: PosShiftDto;
      storeSettings: StoreIdentitySettingsDto;
      recoveryKitFilename: string;
      recoveryKitContent: string;
      sessionToken?: string;
      expiresAt?: string;
    }>('/api/onboarding/complete', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    if (res.sessionToken) {
      setPosSessionToken(res.sessionToken);
    }
    return res;
  },

  setPreviewFirstRunWizard(show: boolean): Promise<{ ok: boolean }> {
    return requestJson('/api/onboarding/preview-wizard', {
      method: 'POST',
      body: JSON.stringify({ show }),
    });
  },

  getPrinterConfig(): Promise<{ printerConfig: PrinterHardwareConfigDto }> {
    return requestJson('/api/printer/config');
  },

  savePrinterConfig(
    config: PrinterHardwareConfigDto
  ): Promise<{ printerConfig: PrinterHardwareConfigDto }> {
    return requestJson('/api/printer/config', {
      method: 'POST',
      body: JSON.stringify(config),
    });
  },

  listWindowsPrinters(): Promise<{
    printers: Array<{
      name: string;
      portName: string;
      isDefault: boolean;
      printerStatus: string;
    }>;
  }> {
    return requestJson('/api/printer/windows-list');
  },

  kickCashDrawer(): Promise<{
    ok: boolean;
    outcome: {
      dispatchedToHardware: boolean;
      transportMode: string;
      bytesWritten: number;
      errorMessage?: string;
    };
  }> {
    return requestJson('/api/hal/kick-drawer', { method: 'POST' });
  },

  printCanvasRaster(input: {
    packedBitmapBase64: string;
    widthPx: 384 | 576;
    heightPx: number;
    kickCashDrawer: boolean;
    salesOrderId?: string;
    receiptNumber?: string;
  }): Promise<{
    packetsCount: number;
    maxPacketByteLength: number;
    wireByteLength: number;
    spoolResult: { status: string; pendingQueueLength: number };
    hardwareOutcome: {
      dispatchedToHardware: boolean;
      transportMode: string;
      bytesWritten: number;
      errorMessage?: string;
    };
  }> {
    return requestJson('/api/hal/print-canvas-raster', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  async pinLogin(pin: string, userId?: string): Promise<{ user: StaffUserDto }> {
    const res = await requestJson<{
      user: StaffUserDto;
      sessionToken?: string;
      expiresAt?: string;
    }>('/api/auth/pin-login', {
      method: 'POST',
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
    const res = await requestJson<{
      user: StaffUserDto;
      overrideToken?: string | null;
      sessionToken?: string;
    }>('/api/auth/pin-login', {
      method: 'POST',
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
      await requestJson<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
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
  }): Promise<{ user: StaffUserDto }> {
    return requestJson('/api/auth/users', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  simulateHardwareScan(barcode: string): Promise<{
    searchInputTextAfter: string;
    firstCharRollbackCount: number;
    addedCartLine?: {
      variantId: string;
      itemName: string;
      unitName: string;
      quantityMilli: number;
      unitPriceSatang: number;
    };
  }> {
    return requestJson('/api/hal/simulate-scan', {
      method: 'POST',
      body: JSON.stringify({ barcode }),
    });
  },

  validateLaoQrTemplate(input: {
    rawTemplate?: string;
    generateSample?: boolean;
    merchantName?: string;
    merchantCity?: string;
    previewAmountSatang?: number;
  }): Promise<{
    valid: boolean;
    errorReason?: string;
    normalizedTemplate?: string;
    merchantAccountTag?: string;
    merchantName?: string;
    merchantCity?: string;
    currencyNumeric?: string;
    previewPayload?: string;
    previewCrcHex?: string;
    previewWholeLakAmount?: number;
  }> {
    return requestJson('/api/pos/validate-laoqr-template', {
      method: 'POST',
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
  }): Promise<{
    payload: string;
    crcHex: string;
    qrScheme?: 'PROMPTPAY' | 'LAOQR';
    currencyCode?: 'THB' | 'LAK';
    promptPayId: string;
    storeName: string;
    totalSatang: number;
  }> {
    return requestJson('/api/pos/promptpay-qr', {
      method: 'POST',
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
  }): Promise<SlipConfirmationModalDto> {
    return requestJson('/api/pos/verify-slip-step1', {
      method: 'POST',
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
  }): Promise<{
    order: {
      salesOrderId: string;
      receiptNumber: string;
      abbTaxInvoiceNo: string;
      tableOrQueueNo: string | null;
      subtotalSatang: number;
      discountSatang: number;
      cashRoundingDiscountSatang?: number | undefined;
      netBeforeTaxSatang: number;
      taxSatang: number;
      totalSatang: number;
      paymentSummaryLabel: string;
      payments: Array<{
        paymentMethod: CheckoutOrderRequest['paymentMethod'];
        amountSatang: number;
        cashTenderedSatang: number | null;
        changeGivenSatang: number | null;
        slipTransRefLast4: string | null;
      }>;
      changeGivenSatang: number | null;
      fxTender?: FxCashTenderDetailDto | null | undefined;
      kitchenOrderSequenceId: number | null;
      createdAt: string;
      constructionMeta?: SalesOrderConstructionSummaryDto | null | undefined;
      initialDeliveryOrder?: DeliveryOrderDto | null | undefined;
      arInvoice?: ArInvoiceDto | null | undefined;
      creditWarningMessage?: string | null | undefined;
      lines?: Array<{
        salesOrderItemId: string;
        variantId: string;
        itemName: string;
        unitName?: string | undefined;
        quantityMilli: number;
        unitPriceSatang: number;
        modifiersTotalSatang: number;
        lineTotalSatang: number;
        uomPackId?: string | null | undefined;
        soldUomName?: string | undefined;
        soldQtyMilli?: number | undefined;
        conversionFactorMilli?: number | undefined;
        soldUnitPriceSatang?: number | undefined;
        cutInstructions?: string | undefined;
        cuttingFeeSatang?: number | undefined;
        serialOrLotTag?: string | undefined;
        warrantyUntilIso?: string | null | undefined;
        tintFormulaCode?: string | undefined;
        notes?: string | null | undefined;
        selectedModifiers: Array<{
          modifierId: string;
          name: string;
          priceDeltaSatang: number;
        }>;
      }> | undefined;
    };
    printJob: Omit<
      PrintedReceiptPreview,
      'receiptNumber' | 'abbTaxInvoiceNo' | 'spoolStatus' | 'pendingQueueLength'
    >;
    spoolResult: {
      status: string;
      pendingQueueLength: number;
    };
  }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/pos/checkout', {
      method: 'POST',
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  listRecentOrders(outletId = 'OUTLET-HQ'): Promise<{ orders: SalesOrderHistoryDto[] }> {
    return requestJson(`/api/pos/orders?outletId=${encodeURIComponent(outletId)}`);
  },

  listHeldBills(outletId = 'OUTLET-HQ'): Promise<{ heldBills: HeldBillRecordDto[] }> {
    return requestJson(`/api/pos/held-bills?outletId=${encodeURIComponent(outletId)}`);
  },

  saveHeldBill(input: {
    outletId?: string;
    actorUserId?: string;
    claimToken?: string | undefined;
    keepClaim?: boolean | undefined;
    voidReason?: string | undefined;
    overrideToken?: string | undefined;
    bill: HeldBillRecordDto;
  }): Promise<{ ok: boolean; heldBills: HeldBillRecordDto[] }> {
    return requestJson('/api/pos/held-bills', {
      method: 'POST',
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
  }): Promise<{ ok: boolean; heldBill: HeldBillRecordDto; heldBills: HeldBillRecordDto[] }> {
    return requestJson('/api/pos/held-bills/claim', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  releaseHeldBillClaim(input: {
    outletId?: string;
    id: string;
    claimToken?: string | undefined;
    force?: boolean | undefined;
  }): Promise<{ ok: boolean; heldBills: HeldBillRecordDto[] }> {
    return requestJson('/api/pos/held-bills/release', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  voidHeldBill(input: {
    outletId?: string;
    id: string;
    actorUserId?: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }): Promise<{
    ok: boolean;
    heldBills: HeldBillRecordDto[];
    voidedBillId: string;
    cancelledKdsOrderIds: string[];
  }> {
    return requestJson('/api/pos/held-bills/void', {
      method: 'POST',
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
  }): Promise<{
    ok: boolean;
    heldBill: HeldBillRecordDto | null;
    heldBills: HeldBillRecordDto[];
    billVoidedCompletely: boolean;
  }> {
    return requestJson('/api/pos/held-bills/void-item', {
      method: 'POST',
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
  }): Promise<{ ok: boolean; heldBills: HeldBillRecordDto[] }> {
    return requestJson('/api/pos/held-bills', {
      method: 'DELETE',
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
  ): Promise<{
    printJob: {
      formattedTextLines: string[];
      packetsCount: number;
      maxPacketByteLength: number;
    };
    spoolResult: { status: string; pendingQueueLength: number };
  }> {
    return requestJson('/api/pos/reprint', {
      method: 'POST',
      body: JSON.stringify({ salesOrderId, outletId }),
    });
  },

  voidOrder(input: {
    salesOrderId: string;
    outletId?: string | undefined;
    voidedByUserId: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }): Promise<{
    salesOrderId: string;
    receiptNumber: string;
    refundedTotalSatang: number;
    reversedLedgerEntries: Array<{
      variantId: string;
      restoredQtyMilli: number;
      historicalUnitCostMicroBaht: number;
    }>;
  }> {
    return requestJson('/api/pos/void', {
      method: 'POST',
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
  ): Promise<{ tickets: KdsTicketDto[] }> {
    return requestJson(
      `/api/kds/tickets?outletId=${encodeURIComponent(outletId)}&includeServed=${includeServed}`
    );
  },

  bumpKdsTicket(input: {
    kitchenOrderId: string;
    ackedSequenceId: number;
    newStatus: 'PREPARING' | 'READY' | 'SERVED';
  }): Promise<{ kitchenOrderId: string; newStatus: string; lastAckedKdsSeq: number }> {
    return requestJson('/api/kds/bump', {
      method: 'POST',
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
  }): Promise<{ variant: CatalogVariantDetailDto }> {
    return requestJson('/api/catalog/variant', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteCatalogVariant(input: {
    variantId: string;
    performedByUserId?: string;
  }): Promise<{ ok: boolean; variantId: string; mode: 'HARD_DELETED' | 'ARCHIVED_SAFE' }> {
    return requestJson('/api/catalog/variant', {
      method: 'DELETE',
      body: JSON.stringify(input),
    });
  },

  uploadCatalogVariantImage(input: {
    variantId: string;
    dataUrl: string | null;
    actorUserId?: string;
  }): Promise<{ ok: boolean; variantId: string; imageUrl: string | null }> {
    return requestJson('/api/catalog/variant-image', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  upsertCategory(input: {
    id?: string;
    name: string;
    displayColor: string;
    kitchenStation: string;
    sortOrder?: number;
  }): Promise<{ category: CategoryDto; categories?: CategoryDto[] }> {
    return requestJson('/api/catalog/category', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteCategory(id: string): Promise<{ ok: boolean; deletedCategoryId: string; categories: CategoryDto[] }> {
    return requestJson('/api/catalog/category', {
      method: 'DELETE',
      body: JSON.stringify({ id }),
    });
  },

  upsertSupplier(input: {
    id?: string;
    code: string;
    name: string;
    taxId?: string | null;
    phone?: string | null;
  }): Promise<{ supplier: SupplierDto }> {
    return requestJson('/api/catalog/supplier', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  upsertModifierGroup(input: {
    id?: string;
    name: string;
    selectionType: 'SINGLE' | 'MULTIPLE';
    minSelections?: number;
    maxSelections?: number;
  }): Promise<{
    group: ModifierGroupWithItemsDto;
    modifierGroups: ModifierGroupWithItemsDto[];
  }> {
    return requestJson('/api/catalog/modifier-group', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteModifierGroup(
    id: string
  ): Promise<{ ok: boolean; modifierGroups: ModifierGroupWithItemsDto[] }> {
    return requestJson('/api/catalog/modifier-group', {
      method: 'DELETE',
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
  }): Promise<{
    modifier: ModifierDto;
    modifierGroups: ModifierGroupWithItemsDto[];
  }> {
    return requestJson('/api/catalog/modifier', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteModifierItem(
    id: string
  ): Promise<{ ok: boolean; modifierGroups: ModifierGroupWithItemsDto[] }> {
    return requestJson('/api/catalog/modifier', {
      method: 'DELETE',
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
  }): Promise<{
    lines: Array<{
      variantId: string;
      itemName: string;
      receivedQtyMilli: number;
      baseUnitCostMicroBaht: number;
      allocatedLandedCostMicroBaht: string;
      effectiveUnitCostMicroBaht: number;
      stockBeforeMilli: number;
      stockAfterMilli: number;
      macBeforeMicroBaht: number;
      macAfterMicroBaht: number;
      triggeredNegativeStockGuard: boolean;
    }>;
  }> {
    return requestJson('/api/warehouse/po-preview', {
      method: 'POST',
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
  }): Promise<{
    purchaseOrderId: string;
    poNumber: string;
    totalLandedCostSatang: number;
    lines: Array<{
      variantId: string;
      itemName: string;
      effectiveUnitCostMicroBaht: number;
      macAfterMicroBaht: number;
      stockAfterMilli: number;
    }>;
  }> {
    return requestJson('/api/warehouse/receive-po', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listPoHistory(outletId = 'OUTLET-HQ'): Promise<{
    purchaseOrders: Array<{
      id: string;
      poNumber: string;
      supplierName: string;
      status: string;
      subtotalSatang: number;
      totalLandedCostSatang: number;
      grandTotalSatang: number;
      lineCount: number;
      receivedAt: string | null;
      createdAt: string;
    }>;
  }> {
    return requestJson(`/api/warehouse/po-history?outletId=${encodeURIComponent(outletId)}`);
  },

  executePrepBuild(input: {
    outletId?: string;
    compositeVariantId: string;
    buildQtyMilli: number;
    performedByUserId: string;
  }): Promise<{
    compositeVariantId: string;
    builtQtyMilli: number;
    batchUnitCostMicroBaht: number;
    newCompositeStockMilli: number;
    newCompositeMacMicroBaht: number;
    consumedComponents: Array<{
      componentVariantId: string;
      consumedQtyMilli: number;
      componentCostMicroBaht: number;
    }>;
  }> {
    return requestJson('/api/warehouse/build-prep', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  upsertBomEdge(edge: BomEdgeDto): Promise<{ ok: boolean; bomEdges: BomEdgeDto[] }> {
    return requestJson('/api/warehouse/bom-edge', {
      method: 'POST',
      body: JSON.stringify(edge),
    });
  },

  deleteBomEdge(
    compositeVariantId: string,
    componentVariantId: string
  ): Promise<{ ok: boolean; bomEdges: BomEdgeDto[] }> {
    return requestJson('/api/warehouse/bom-edge', {
      method: 'DELETE',
      body: JSON.stringify({ compositeVariantId, componentVariantId }),
    });
  },

  previewBomRecipe(input: {
    outletId?: string;
    compositeVariantId: string;
    qtyMilli: number;
    selectedModifierIds: string[];
  }): Promise<{
    compositeVariantId: string;
    itemName: string;
    priceSatang: number;
    totalCogsMicroBaht: number;
    totalRecipeCogsMicroBaht: number;
    grossMarginSatang: number;
    deductions: Array<{
      variantId: string;
      transactionType: string;
      quantityChangeMilli: number;
      unitCostMicroBaht: number;
      lineCogsMicroBaht: number;
    }>;
  }> {
    return requestJson('/api/warehouse/bom-preview', {
      method: 'POST',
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
  }): Promise<{ stockBeforeMilli: number; stockAfterMilli: number }> {
    return requestJson('/api/warehouse/adjust-stock', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  executeStocktake(input: {
    outletId?: string;
    createdByUserId: string;
    items: Array<{ variantId: string; countedStockMilli: number }>;
  }): Promise<{
    inventoryCountId: string;
    countNumber: string;
    totalVarianceSatang: number;
    lines: Array<{
      variantId: string;
      expectedStockMilli: number;
      countedStockMilli: number;
      varianceMilli: number;
      varianceCostSatang: number;
    }>;
  }> {
    return requestJson('/api/warehouse/stocktake', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  registerOutlet(input: {
    code: string;
    name: string;
    isWarehouse?: boolean;
  }): Promise<{ outlets: BootstrapPayload['outlets'] }> {
    return requestJson('/api/warehouse/outlet', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listTransfers(): Promise<{
    transfers: Array<{
      id: string;
      transferNumber: string;
      sourceOutletId: string;
      sourceOutletName: string;
      destinationOutletId: string;
      destinationOutletName: string;
      status: 'PENDING' | 'IN_TRANSIT' | 'COMPLETED' | 'CANCELLED';
      dispatchedAt: string | null;
      receivedAt: string | null;
      createdAt: string;
      items: Array<{
        variantId: string;
        itemName: string;
        unitName: string;
        quantityMilli: number;
        transferUnitCostMicroBaht: number;
      }>;
    }>;
    outlets: BootstrapPayload['outlets'];
  }> {
    return requestJson('/api/warehouse/transfers');
  },

  dispatchTransfer(input: {
    sourceOutletId: string;
    destinationOutletId: string;
    dispatchedByUserId: string;
    items: Array<{ variantId: string; quantityMilli: number }>;
  }): Promise<{ transferOrderId: string; transferNumber: string; status: string }> {
    return requestJson('/api/warehouse/transfer-dispatch', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  receiveTransfer(input: {
    transferOrderId: string;
    receivedByUserId: string;
  }): Promise<{ transferOrderId: string; status: string }> {
    return requestJson('/api/warehouse/transfer-receive', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listInventoryLedger(
    outletId = 'OUTLET-HQ',
    variantId?: string
  ): Promise<{
    ledger: Array<{
      id: string;
      variantId: string;
      itemName: string;
      sku: string;
      unitName: string;
      transactionType: string;
      quantityChangeMilli: number;
      stockBeforeMilli: number;
      stockAfterMilli: number;
      unitCostMicroBaht: number;
      referenceType: string;
      referenceId: string;
      performedByName: string;
      createdAt: string;
    }>;
    invariant: BootstrapPayload['ledgerInvariant'];
  }> {
    const q = variantId
      ? `/api/warehouse/ledger?outletId=${encodeURIComponent(outletId)}&variantId=${encodeURIComponent(variantId)}`
      : `/api/warehouse/ledger?outletId=${encodeURIComponent(outletId)}`;
    return requestJson(q);
  },

  openShift(input: {
    outletId?: string;
    terminalId?: string;
    openedByUserId: string;
    openingCashSatang: number;
    notes?: string;
  }): Promise<{ shift: BootstrapPayload['activeShift'] }> {
    return requestJson('/api/shift/open', {
      method: 'POST',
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
  }): Promise<{
    activeShift: BootstrapPayload['activeShift'];
    drawerMovements: BootstrapPayload['drawerMovements'];
  }> {
    return requestJson('/api/shift/cash-movement', {
      method: 'POST',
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
  }): Promise<{
    closedShift: NonNullable<BootstrapPayload['activeShift']>;
    zReport: NonNullable<ReportsBundleDto['zReport']>;
    usbBackup: {
      writtenBackupPath: string;
      evictedOldestBackupPath: string | null;
      retainedBackupsCount: number;
      cleanedOrphanedPartFilesCount: number;
    };
    backupWarningThai?: string | undefined;
    usbBackupConfig?: UsbBackupConfigStatusDto | undefined;
    usbBackups: UsbBackupFileDto[];
  }> {
    return requestJson('/api/shift/close-and-reopen', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listUsbBackupDrives(): Promise<{
    drives: DiscoveredStorageDriveDto[];
    usbBackupConfig: UsbBackupConfigStatusDto;
  }> {
    return requestJson('/api/usb-backup/drives');
  },

  saveUsbBackupConfig(input: {
    customBackupDir: string;
    mirrorToLocalFallback: boolean;
  }): Promise<{
    ok: boolean;
    usbBackupConfig: UsbBackupConfigStatusDto;
    usbBackups: UsbBackupFileDto[];
  }> {
    return requestJson('/api/usb-backup/config', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  runUsbBackupNow(): Promise<{
    ok: boolean;
    usbBackup: {
      writtenBackupPath: string;
      evictedOldestBackupPath: string | null;
      retainedBackupsCount: number;
      cleanedOrphanedPartFilesCount: number;
    };
    backupWarningThai?: string | undefined;
    usbBackupConfig: UsbBackupConfigStatusDto;
    usbBackups: UsbBackupFileDto[];
  }> {
    return requestJson('/api/usb-backup/run-now', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  simulateYankUsb(): Promise<{
    ok: boolean;
    corruptFilename: string;
    usbBackups: UsbBackupFileDto[];
    message: string;
  }> {
    return requestJson('/api/shift/simulate-yank-usb', { method: 'POST' });
  },

  getReports(
    outletId = 'OUTLET-HQ',
    shiftId?: string,
    dateRange?: { startDate?: string | undefined; endDate?: string | undefined }
  ): Promise<ReportsBundleDto> {
    const params = new URLSearchParams({ outletId });
    if (shiftId) params.set('shiftId', shiftId);
    if (dateRange?.startDate) params.set('startDate', dateRange.startDate);
    if (dateRange?.endDate) params.set('endDate', dateRange.endDate);
    return requestJson<ReportsBundleDto>(`/api/reports?${params.toString()}`);
  },

  switchBusinessProfile(
    profile: BusinessProfile,
    updatedByUserId: string
  ): Promise<{ activeProfile: BusinessProfile; hmacSignatureHex: string }> {
    return requestJson('/api/profile/switch', {
      method: 'POST',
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
  }): Promise<{ storeSettings: StoreIdentitySettingsDto; fiscalConfig?: FiscalConfigDto }> {
    return requestJson('/api/settings/store', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateFiscalConfig(
    input: Partial<FiscalConfigDto> & { updatedByUserId?: string }
  ): Promise<{ fiscalConfig: FiscalConfigDto }> {
    return requestJson('/api/settings/fiscal', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateUiLocale(input: {
    uiLocale: LocaleCode;
    receiptLocale?: LocaleCode;
  }): Promise<{ fiscalConfig: FiscalConfigDto }> {
    return requestJson('/api/settings/locale', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listSecurityAuditLogs(limit = 60): Promise<{
    auditLogs: Array<{
      id: number;
      eventType: string;
      actorUserId: string | null;
      terminalId: string | null;
      targetKey: string | null;
      oldValueRedacted: string | null;
      newValueRedacted: string | null;
      createdAt: string;
    }>;
  }> {
    return requestJson(`/api/security/audit-logs?limit=${limit}`);
  },

  openClusterPairingPin(): Promise<{
    pairingPin: string;
    operatingMode: string;
    mdnsAdvertisement: {
      serviceType: string;
      ipAddress: string;
      port: number;
      txtRecords: string[];
    };
  }> {
    return requestJson('/api/cluster/open-pin', { method: 'POST' });
  },

  setPrinterReadyState(ready: boolean): Promise<{ ready: boolean; autoFlushedCount: number }> {
    return requestJson('/api/hal/printer-state', {
      method: 'POST',
      body: JSON.stringify({ ready }),
    });
  },

  setUpsPowerState(input: {
    acPresent: boolean;
    batteryChargePercent: number;
  }): Promise<{ protectionState: string; upsBanner: UpsAlertBannerDto }> {
    return requestJson('/api/hal/ups-state', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // Local QR Table Ordering & Captive Portal APIs (POS Loopback Port 4173)
  getQrOrderingConfig(outletId = 'OUTLET-HQ'): Promise<{
    config: QrOrderingConfigDto;
    status: QrOrderingRuntimeStatusDto;
    tableSessions: TableQrSessionDto[];
  }> {
    return requestJson(`/api/qr-ordering/config?outletId=${encodeURIComponent(outletId)}`);
  },

  getQrNfcTagPackages(outletId = 'OUTLET-HQ'): Promise<{
    config: QrOrderingConfigDto;
    status: QrOrderingRuntimeStatusDto;
    wifiOnlyWscBase64: string | null;
    tags: NfcTableTagPackageDto[];
  }> {
    return requestJson(`/api/qr-ordering/nfc-tags?outletId=${encodeURIComponent(outletId)}`);
  },

  saveQrOrderingConfig(
    input: Partial<QrOrderingConfigDto> & { outletId?: string }
  ): Promise<{
    ok: boolean;
    config: QrOrderingConfigDto;
    status: QrOrderingRuntimeStatusDto;
    tableSessions: TableQrSessionDto[];
  }> {
    return requestJson('/api/qr-ordering/config', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  uploadQrBrandImage(input: {
    kind: 'LOGO' | 'HERO';
    dataUrl: string | null;
    outletId?: string;
  }): Promise<{
    ok: boolean;
    kind: 'LOGO' | 'HERO';
    filename: string | null;
    imageUrl: string | null;
    config: QrOrderingConfigDto;
    status: QrOrderingRuntimeStatusDto;
    tableSessions: TableQrSessionDto[];
  }> {
    return requestJson('/api/qr-ordering/brand-image', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  fetchQrBrandPreviewHtml(input: {
    outletId?: string;
    locale?: 'th' | 'lo' | 'en';
    brandTheme?: Partial<GuestBrandThemeConfigDto>;
  }): Promise<{ html: string }> {
    return requestJson('/api/qr-ordering/brand-preview', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  openTableQrSession(input: {
    outletId?: string;
    tableLabel: string;
    openedByName?: string;
  }): Promise<{
    ok: boolean;
    session: TableQrSessionDto;
    tableSessions: TableQrSessionDto[];
  }> {
    return requestJson('/api/qr-ordering/table-session', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  revokeTableQrSession(input: {
    outletId?: string;
    tableLabel: string;
  }): Promise<{
    ok: boolean;
    revoked: boolean;
    tableSessions: TableQrSessionDto[];
  }> {
    return requestJson('/api/qr-ordering/table-session', {
      method: 'DELETE',
      body: JSON.stringify(input),
    });
  },

  listQrGuestOrders(outletId = 'OUTLET-HQ'): Promise<{
    orders: GuestOrderRecordDto[];
    pendingCount: number;
    tableSessions: TableQrSessionDto[];
    status: QrOrderingRuntimeStatusDto;
    serviceCalls?: GuestServiceCallDto[];
    pendingServiceCallsCount?: number;
  }> {
    return requestJson(`/api/qr-ordering/orders?outletId=${encodeURIComponent(outletId)}`);
  },

  acceptQrGuestOrder(input: {
    outletId?: string;
    guestOrderId: string;
  }): Promise<{
    ok: boolean;
    order: GuestOrderRecordDto;
    heldBillId: string;
    kdsSequenceIds: number[];
    orders: GuestOrderRecordDto[];
    heldBills: HeldBillRecordDto[];
    kdsTickets: KdsTicketDto[];
  }> {
    return requestJson('/api/qr-ordering/orders/accept', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  rejectQrGuestOrder(input: {
    outletId?: string;
    guestOrderId: string;
    reason: string;
  }): Promise<{
    ok: boolean;
    order: GuestOrderRecordDto;
    orders: GuestOrderRecordDto[];
  }> {
    return requestJson('/api/qr-ordering/orders/reject', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  acknowledgeQrServiceCall(input: {
    outletId?: string;
    callId: string;
  }): Promise<{
    ok: boolean;
    call: GuestServiceCallDto;
    serviceCalls: GuestServiceCallDto[];
  }> {
    return requestJson('/api/qr-ordering/service-calls/ack', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getBarcodeLabelConfig(): Promise<{ barcodeLabelConfig: BarcodeLabelPrinterConfigDto }> {
    return requestJson('/api/warehouse/barcode-label-config');
  },

  saveBarcodeLabelConfig(
    config: Partial<BarcodeLabelPrinterConfigDto>
  ): Promise<{ barcodeLabelConfig: BarcodeLabelPrinterConfigDto }> {
    return requestJson('/api/warehouse/barcode-label-config', {
      method: 'POST',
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
  }): Promise<{
    ok: boolean;
    protocol: 'TSPL' | 'ZPL' | 'ESC_POS';
    targetMode: BarcodeLabelTargetMode;
    transportMode: string;
    totalItemsCount: number;
    totalLabelsCount: number;
    packetsCount: number;
    maxPacketByteLength: number;
    wireByteLength: number;
    bytesWritten: number;
    dispatchedToHardware: boolean;
  }> {
    return requestJson('/api/warehouse/print-barcode-labels', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getCloudCompanionStatus(): Promise<{
    status: CloudCompanionStatusDto;
    recentOutbox: CloudOutboxRecordDto[];
  }> {
    return requestJson('/api/settings/cloud-companion');
  },

  updateCloudCompanionConfig(
    patch: Partial<CloudCompanionConfigDto>
  ): Promise<{ status: CloudCompanionStatusDto }> {
    return requestJson('/api/settings/cloud-companion', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },

  startCloudPairing(input: {
    outletId?: string;
    apiBaseUrl?: string;
    webPortalBaseUrl?: string;
    terminalLabel?: string;
  }): Promise<{
    pairing: CloudPairingStartResponseDto;
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/cloud-companion/pair-start', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  pollCloudPairing(): Promise<{
    poll: CloudPairingPollResponseDto;
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/cloud-companion/pair-poll', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  revokeCloudCompanion(): Promise<{ status: CloudCompanionStatusDto }> {
    return requestJson('/api/settings/cloud-companion/revoke', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  flushCloudOutbox(): Promise<{
    flushResult: {
      attempted: number;
      delivered: number;
      failed: number;
      skippedReason?: string;
    };
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/cloud-companion/flush', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  sendCloudTestAlert(outletId?: string): Promise<{
    enqueued: boolean;
    flushResult: {
      attempted: number;
      delivered: number;
      failed: number;
      skippedReason?: string;
    };
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/cloud-companion/test-alert', {
      method: 'POST',
      body: JSON.stringify({ ...(outletId ? { outletId } : {}) }),
    });
  },

  checkAutoUpdate(force = true): Promise<{
    checkResult: AutoUpdateCheckResultDto;
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/auto-update/check', {
      method: 'POST',
      body: JSON.stringify({ force }),
    });
  },

  applyAutoUpdate(input: {
    ownerPin: string;
    expectedVersion?: string;
    hasActiveCartItems?: boolean;
    dryRun?: boolean;
  }): Promise<{
    applyResult: AutoUpdateApplyResultDto;
    status: CloudCompanionStatusDto;
  }> {
    return requestJson('/api/settings/auto-update/apply', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  // =========================================================================
  // Construction Materials Mode (`CONSTRUCTION`) APIs
  // =========================================================================

  getConstructionBootstrap(outletId = 'OUTLET-HQ'): Promise<{
    specs: VariantConstructionSpecDto[];
    uomPacks: VariantUomPackDto[];
    priceTiers: VariantPriceTierDto[];
    customers: CustomerDto[];
    projects: CustomerProjectDto[];
    pendingPickups: VariantPendingCustomerPickupDto[];
  }> {
    return requestJson(`/api/construction/bootstrap?outletId=${encodeURIComponent(outletId)}`);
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
  }): Promise<{ spec: VariantConstructionSpecDto }> {
    return requestJson('/api/construction/specs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listVariantUomPacks(variantId?: string): Promise<{ uomPacks: VariantUomPackDto[] }> {
    const q = variantId
      ? `/api/construction/uom-packs?variantId=${encodeURIComponent(variantId)}`
      : '/api/construction/uom-packs';
    return requestJson(q);
  },

  findUomPackByBarcode(barcode: string): Promise<{ pack: VariantUomPackDto | null }> {
    return requestJson(`/api/construction/uom-packs?barcode=${encodeURIComponent(barcode)}`);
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
  }): Promise<{ pack: VariantUomPackDto; uomPacks: VariantUomPackDto[] }> {
    return requestJson('/api/construction/uom-packs', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteVariantUomPack(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/construction/uom-packs?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  listVariantPriceTiers(variantId?: string): Promise<{ priceTiers: VariantPriceTierDto[] }> {
    const q = variantId
      ? `/api/construction/price-tiers?variantId=${encodeURIComponent(variantId)}`
      : '/api/construction/price-tiers';
    return requestJson(q);
  },

  upsertVariantPriceTier(input: {
    id?: string;
    variantId: string;
    uomPackId?: string | null;
    priceTier: CustomerPriceTier;
    minQtyMilli: number;
    unitPriceSatang: number;
  }): Promise<{ tier: VariantPriceTierDto; priceTiers: VariantPriceTierDto[] }> {
    return requestJson('/api/construction/price-tiers', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteVariantPriceTier(id: string): Promise<{ ok: boolean }> {
    return requestJson(`/api/construction/price-tiers?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  executeBulkPriceUpdate(
    input: Omit<BulkPriceUpdateInput, 'performedByUserId'> & { performedByUserId?: string }
  ): Promise<{ result: BulkPriceUpdateResultDto }> {
    return requestJson('/api/construction/bulk-price-update', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listCustomers(
    search?: string,
    includeInactive = false
  ): Promise<{ customers: CustomerDto[] }> {
    const params = new URLSearchParams();
    if (search) params.set('search', search);
    if (includeInactive) params.set('includeInactive', '1');
    const qs = params.toString();
    return requestJson(`/api/construction/customers${qs ? `?${qs}` : ''}`);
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
  }): Promise<{ customer: CustomerDto; customers: CustomerDto[] }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/construction/customers', {
      method: 'POST',
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  getCustomerArSummary(customerId: string): Promise<{ summary: CustomerArSummaryDto }> {
    return requestJson(
      `/api/construction/customers/ar-summary?customerId=${encodeURIComponent(customerId)}`
    );
  },

  listCustomerProjects(customerId?: string): Promise<{ projects: CustomerProjectDto[] }> {
    const q = customerId
      ? `/api/construction/projects?customerId=${encodeURIComponent(customerId)}`
      : '/api/construction/projects';
    return requestJson(q);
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
  }): Promise<{ project: CustomerProjectDto; projects: CustomerProjectDto[] }> {
    return requestJson('/api/construction/projects', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  estimateMaterialArea(input: {
    variantId: string;
    areaSqmMilli: number;
    wasteBps?: number;
    coverageMilliOverride?: number;
  }): Promise<{ estimate: MaterialEstimatorResultDto }> {
    return requestJson('/api/construction/estimate-area', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  searchSerialOrTintHistory(
    query: string,
    outletId = 'OUTLET-HQ'
  ): Promise<{
    matches: Array<{
      salesOrderId: string;
      receiptNumber: string;
      abbTaxInvoiceNo: string | null;
      createdAt: string;
      customerName: string | null;
      variantId: string;
      itemName: string;
      sku: string;
      soldUomName: string;
      soldQtyMilli: number;
      serialOrLotTag: string | null;
      warrantyUntilIso: string | null;
      tintFormulaCode: string | null;
      cutInstructions: string | null;
    }>;
  }> {
    return requestJson(
      `/api/construction/serial-tint-search?outletId=${encodeURIComponent(outletId)}&q=${encodeURIComponent(query)}`
    );
  },

  listPendingCustomerPickups(
    outletId = 'OUTLET-HQ'
  ): Promise<{ pendingPickups: VariantPendingCustomerPickupDto[] }> {
    return requestJson(
      `/api/construction/pending-pickups?outletId=${encodeURIComponent(outletId)}`
    );
  },

  listQuotations(outletId = 'OUTLET-HQ'): Promise<{ quotations: QuotationDto[] }> {
    return requestJson(`/api/construction/quotations?outletId=${encodeURIComponent(outletId)}`);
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
  }): Promise<{ quotation: QuotationDto }> {
    return requestJson('/api/construction/quotations', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateQuotationStatus(
    quotationId: string,
    status: 'DRAFT' | 'SENT' | 'EXPIRED' | 'CANCELLED'
  ): Promise<{ quotation: QuotationDto }> {
    return requestJson('/api/construction/quotations/status', {
      method: 'POST',
      body: JSON.stringify({ quotationId, status }),
    });
  },

  listRemainingDeliveries(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<{ remainingLines: OrderLineRemainingDeliveryDto[] }> {
    const params = new URLSearchParams({ outletId });
    if (salesOrderId) params.set('salesOrderId', salesOrderId);
    return requestJson(`/api/construction/deliveries/remaining?${params.toString()}`);
  },

  listDeliveryOrders(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<{ deliveries: DeliveryOrderDto[] }> {
    const params = new URLSearchParams({ outletId });
    if (salesOrderId) params.set('salesOrderId', salesOrderId);
    return requestJson(`/api/construction/deliveries?${params.toString()}`);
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
  }): Promise<{ delivery: DeliveryOrderDto }> {
    return requestJson('/api/construction/deliveries', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateDeliveryOrderStatus(input: {
    deliveryOrderId: string;
    status: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
    receiverName?: string;
  }): Promise<{ delivery: DeliveryOrderDto }> {
    return requestJson('/api/construction/deliveries/status', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  listArInvoices(params?: {
    outletId?: string;
    customerId?: string;
    projectId?: string;
    openOnly?: boolean;
    overdueOnly?: boolean;
  }): Promise<{ invoices: ArInvoiceDto[] }> {
    const qs = new URLSearchParams();
    qs.set('outletId', params?.outletId ?? 'OUTLET-HQ');
    if (params?.customerId) qs.set('customerId', params.customerId);
    if (params?.projectId) qs.set('projectId', params.projectId);
    if (params?.openOnly) qs.set('openOnly', '1');
    if (params?.overdueOnly) qs.set('overdueOnly', '1');
    return requestJson(`/api/construction/ar/invoices?${qs.toString()}`);
  },

  listArPayments(
    outletId = 'OUTLET-HQ',
    customerId?: string
  ): Promise<{ payments: ArPaymentDto[] }> {
    const qs = new URLSearchParams({ outletId });
    if (customerId) qs.set('customerId', customerId);
    return requestJson(`/api/construction/ar/payments?${qs.toString()}`);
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
  }): Promise<{ payment: ArPaymentDto }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/construction/ar/payments', {
      method: 'POST',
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
  }): Promise<{ reversal: ArPaymentDto }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/construction/ar/payments/reverse', {
      method: 'POST',
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  listArBillingStatements(
    outletId = 'OUTLET-HQ',
    customerId?: string
  ): Promise<{ statements: ArBillingStatementDto[] }> {
    const qs = new URLSearchParams({ outletId });
    if (customerId) qs.set('customerId', customerId);
    return requestJson(`/api/construction/ar/statements?${qs.toString()}`);
  },

  createArBillingStatement(input: {
    outletId?: string;
    customerId: string;
    projectId?: string | null;
    arInvoiceIds?: string[];
    dueDateIso?: string;
    notes?: string;
  }): Promise<{ statement: ArBillingStatementDto }> {
    return requestJson('/api/construction/ar/statements', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  getArAgingReport(
    outletId = 'OUTLET-HQ',
    asOfDate?: string
  ): Promise<{ aging: ArAgingReportDto }> {
    const qs = new URLSearchParams({ outletId });
    if (asOfDate) qs.set('asOfDate', asOfDate);
    return requestJson(`/api/construction/ar/aging?${qs.toString()}`);
  },

  listSalesReturns(
    outletId = 'OUTLET-HQ',
    salesOrderId?: string
  ): Promise<{ salesReturns: SalesReturnDto[] }> {
    const qs = new URLSearchParams({ outletId });
    if (salesOrderId) qs.set('salesOrderId', salesOrderId);
    return requestJson(`/api/construction/returns?${qs.toString()}`);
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
  }): Promise<{ salesReturn: SalesReturnDto }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/construction/returns', {
      method: 'POST',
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
  }): Promise<{ reversal: SalesReturnDto }> {
    const { overrideToken, ...bodyPayload } = input;
    return requestJson('/api/construction/returns/reverse', {
      method: 'POST',
      ...(overrideToken ? { headers: { 'X-Rube-Override-Token': overrideToken } } : {}),
      body: JSON.stringify(bodyPayload),
    });
  },

  // ----------------------------------------------------------------------
  // Staff Mobile Barcode Scanner & Draft Product Intake Queue
  // ----------------------------------------------------------------------
  getStaffScannerState(): Promise<StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/state');
  },

  updateStaffScannerConfig(
    patch: Partial<StaffScannerConfigDto>
  ): Promise<{ ok: true } & StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/config', {
      method: 'POST',
      body: JSON.stringify(patch),
    });
  },

  rotateStaffPairingCode(): Promise<{ ok: true } & StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/rotate-pairing', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  revokeStaffDevice(
    deviceId: string
  ): Promise<{ ok: true; device: StaffPairedDeviceDto } & StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/devices/revoke', {
      method: 'POST',
      body: JSON.stringify({ deviceId }),
    });
  },

  importStaffMasterCatalogCsv(
    csvText: string
  ): Promise<
    { ok: true; importedCount: number; totalCount: number } & StaffScannerStatePayloadDto
  > {
    return requestJson('/api/staff-scanner/master-catalog/import', {
      method: 'POST',
      body: JSON.stringify({ csvText }),
    });
  },

  clearStaffMasterCatalog(): Promise<{ ok: true } & StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/master-catalog/clear', {
      method: 'POST',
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
  }): Promise<
    {
      ok: true;
      draft: StaffProductDraftDto;
      variant: CatalogVariantDetailDto;
      imageSaveWarning?: string;
    } & StaffScannerStatePayloadDto
  > {
    return requestJson('/api/staff-scanner/drafts/approve', {
      method: 'POST',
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
  ): Promise<
    {
      ok: true;
      approvedCount: number;
      errors: Array<{ draftId: string; error: string }>;
    } & StaffScannerStatePayloadDto
  > {
    return requestJson('/api/staff-scanner/drafts/approve-all', {
      method: 'POST',
      body: JSON.stringify(overridesByDraftId ? { overridesByDraftId } : {}),
    });
  },

  rejectStaffDraft(input: {
    draftId: string;
    reason?: string;
  }): Promise<{ ok: true; draft: StaffProductDraftDto } & StaffScannerStatePayloadDto> {
    return requestJson('/api/staff-scanner/drafts/reject', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  deleteStaffDraft(
    draftId: string
  ): Promise<{ ok: true; removed: boolean } & StaffScannerStatePayloadDto> {
    return requestJson(`/api/staff-scanner/drafts/${encodeURIComponent(draftId)}`, {
      method: 'DELETE',
    });
  },
};
