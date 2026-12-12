import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  History,
  LayoutGrid,
  List,
  PauseCircle,
  QrCode,
  Search,
  X,
} from 'lucide-react';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
  roundDivBigInt,
  SCALE_BASIS_POINTS,
  SCALE_MILLI,
} from '../../../../shared-contracts/src/fixed-point.ts';
import {
  type CashTenderCurrencyCode,
  baseLakMinorToRequiredForeignMinor,
  computeOrderFinancialTotals,
  foreignMinorToBaseLakMinor,
  formatForeignAmountForInput,
  formatFxTenderReceiptLine,
  formatMinorAmountForInput,
  getFxRateForCurrency,
} from '../../../../shared-contracts/src/currency.ts';
import {
  computeConstructionFinancialTotals,
  convertSoldPackToBaseMilli,
} from '../../../../shared-contracts/src/construction.ts';
import { openConstructionA4PrintWindow } from '../utils/a4-construction-docs-printer.ts';
import {
  posTransport,
  type SlipConfirmationModalDto,
} from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type { GlobalScannerRoutingMode } from '../hooks/useGlobalBarcodeScanner.ts';
import {
  getAllowedOrderTypesForProfile,
  getCategoriesForProfile,
  getOrderReferenceFieldMeta,
  getReceiptReferenceLabel,
  isVariantInProfileDomain,
} from '../utils/profile-domain.ts';
import {
  ensureThermalFontsReady,
  renderThaiReceiptTo203DpiCanvasRaster,
} from '../utils/thai-canvas-rasterizer.ts';
import type {
  ActiveHeldBillMeta,
  BootstrapPayload,
  CartItem,
  CatalogVariantDetailDto,
  CheckoutOrderRequest,
  GuestOrderRecordDto,
  GuestServiceCallDto,
  HeldBillCartLineDto,
  HeldBillRecordDto,
  ModifierDto,
  PrintedReceiptPreview,
  QrOrderingRuntimeStatusDto,
  QuotationDto,
  SplitPaymentLegInput,
  StaffUserDto,
  TableQrSessionDto,
  TaxMode,
} from '../types.ts';
import {
  buildCheckoutConstructionMetaFromDraft,
  ConstructionPosPanel,
  DEFAULT_CONSTRUCTION_POS_DRAFT,
  tryParseNonNegativeMoneyToMinor,
  type ConstructionPosDraftState,
} from './ConstructionPosPanel.tsx';
import {
  playNewQrOrderChime,
  QrOrderingInboxPanel,
  TableQrSlipModal,
} from './QrOrderingInboxPanel.tsx';
import { ConfirmDialog, handleTabListKeyDown, ModalDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';
import { VoidOrderAuthModal, type VoidTargetOrderSummary } from './VoidOrderAuthModal.tsx';
import {
  applyManualQtyToCartLines,
  captureSlipInputSnapshot,
  HELD_BILLS_LEGACY_STORAGE_KEY,
  mergeReconciledCartWithLocalAdditions,
  MULTIPLIER_PRESETS,
  restoreSlipInputSnapshotDom,
  toPersistedHeldBillCart,
  withManualCartLineQty,
  type PreBurstSlipSnapshot,
} from './pos/pos-cart-helpers.ts';
import {
  PosCartSidebar,
  type LastCompletedSaleSummaryDto,
} from './pos/PosCartSidebar.tsx';
import { PosCatalogStudioGrid } from './pos/PosCatalogStudioGrid.tsx';
import { PosCheckoutModal } from './pos/PosCheckoutModal.tsx';
import { PosCompletedReceiptsView } from './pos/PosCompletedReceiptsView.tsx';
import { PosHeldBillsView } from './pos/PosHeldBillsView.tsx';
import { PosModifierModal } from './pos/PosModifierModal.tsx';
import { PosReceiptPreviewModal } from './pos/PosReceiptPreviewModal.tsx';
import { PosSupermarketScanLedger } from './pos/PosSupermarketScanLedger.tsx';

interface PosRegisterWorkspaceProps {
  outletId?: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  activeHeldBillMeta?: ActiveHeldBillMeta | null | undefined;
  setActiveHeldBillMeta?: React.Dispatch<React.SetStateAction<ActiveHeldBillMeta | null>> | undefined;
  orderType?: CheckoutOrderRequest['orderType'] | undefined;
  setOrderType?: React.Dispatch<React.SetStateAction<CheckoutOrderRequest['orderType']>> | undefined;
  queueOrTableLabel?: string | undefined;
  setQueueOrTableLabel?: React.Dispatch<React.SetStateAction<string>> | undefined;
  taxMode?: TaxMode | undefined;
  setTaxMode?: React.Dispatch<React.SetStateAction<TaxMode>> | undefined;
  discountMode?: 'BAHT' | 'PERCENT' | undefined;
  setDiscountMode?: React.Dispatch<React.SetStateAction<'BAHT' | 'PERCENT'>> | undefined;
  discountInput?: string | undefined;
  setDiscountInput?: React.Dispatch<React.SetStateAction<string>> | undefined;
  searchQuery: string;
  setSearchQuery: React.Dispatch<React.SetStateAction<string>>;
  rollbackCount: number;
  onScanBarcodeString: (barcode: string, multiplierCount?: number) => void;
  lastPrintedReceipt: PrintedReceiptPreview | null;
  setLastPrintedReceipt: (r: PrintedReceiptPreview | null) => void;
  simulationModeEnabled?: boolean;
  onScannerRoutingModeChange?: (mode: GlobalScannerRoutingMode) => void;
  onRegisterSlipScannerHandlers?: (
    onSlipQr: ((qrRaw: string) => void) | null,
    onSlipRollback: (() => void) | null,
    onSlipBeforeSnapshot?: (() => void) | null
  ) => void;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
  constructionDraft?: ConstructionPosDraftState | undefined;
  setConstructionDraft?: React.Dispatch<React.SetStateAction<ConstructionPosDraftState>> | undefined;
  pendingQuotationToLoad?: QuotationDto | null | undefined;
  onClearPendingQuotation?: (() => void) | undefined;
}

// Helpers & ProductEditorialArtwork extracted to ./pos/ (Stage R4)

export const PosRegisterWorkspace: React.FC<PosRegisterWorkspaceProps> = ({
  outletId = 'OUTLET-HQ',
  bootstrap,
  currentUser,
  cart,
  setCart,
  activeHeldBillMeta: controlledActiveHeldBillMeta,
  setActiveHeldBillMeta: setControlledActiveHeldBillMeta,
  orderType: controlledOrderType,
  setOrderType: setControlledOrderType,
  queueOrTableLabel: controlledQueueOrTableLabel,
  setQueueOrTableLabel: setControlledQueueOrTableLabel,
  taxMode: controlledTaxMode,
  setTaxMode: setControlledTaxMode,
  discountMode: controlledDiscountMode,
  setDiscountMode: setControlledDiscountMode,
  discountInput: controlledDiscountInput,
  setDiscountInput: setControlledDiscountInput,
  searchQuery,
  setSearchQuery,
  rollbackCount,
  onScanBarcodeString,
  lastPrintedReceipt,
  setLastPrintedReceipt,
  simulationModeEnabled = false,
  onScannerRoutingModeChange,
  onRegisterSlipScannerHandlers,
  onRefreshState,
  onToast,
  constructionDraft: controlledConstructionDraft,
  setConstructionDraft: setControlledConstructionDraft,
  pendingQuotationToLoad,
  onClearPendingQuotation,
}) => {
  const {
    fiscal,
    countryCode,
    currencyCode,
    locale,
    receiptLocale,
    vatRatePercentLabel,
    t,
    pick,
    money,
    moneyInput,
    parseMoney,
    dateTime,
  } = useI18n();
  const isLaos = countryCode === 'LA';
  const qrMethodLabel = isLaos ? t('pos.qrLabel.LA') : t('pos.qrLabel.TH');
  const vatDisplayName =
    locale === 'lo'
      ? `ອມພ ${vatRatePercentLabel}%`
      : `VAT ${vatRatePercentLabel}%`;

  const defaultLayout =
    bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION'
      ? 'SCAN_LEDGER'
      : 'STUDIO_CARDS';
  const [posSubView, setPosSubView] = useState<
    'STUDIO_CARDS' | 'SCAN_LEDGER' | 'HELD_BILLS' | 'QR_ORDERS' | 'ORDER_HISTORY'
  >(defaultLayout);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('ALL');
  const [scanMultiplier, setScanMultiplier] = useState<number>(1);
  const [localOrderType, setLocalOrderType] = useState<CheckoutOrderRequest['orderType']>(
    bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION' ? 'RETAIL' : 'TAKEAWAY'
  );
  const orderType = controlledOrderType ?? localOrderType;
  const setOrderType = setControlledOrderType ?? setLocalOrderType;

  const [localQueueOrTableLabel, setLocalQueueOrTableLabel] = useState<string>('');
  const queueOrTableLabel = controlledQueueOrTableLabel ?? localQueueOrTableLabel;
  const setQueueOrTableLabel = setControlledQueueOrTableLabel ?? setLocalQueueOrTableLabel;

  const [localTaxMode, setLocalTaxMode] = useState<TaxMode>(fiscal.defaultTaxMode);
  const taxMode = controlledTaxMode ?? localTaxMode;
  const setTaxMode = setControlledTaxMode ?? setLocalTaxMode;
  const [laoSenderBankCode, setLaoSenderBankCode] = useState<string>('BCEL');

  // Discount supports either Baht (THB) or Percentage (%)
  const [localDiscountMode, setLocalDiscountMode] = useState<'BAHT' | 'PERCENT'>('BAHT');
  const discountMode = controlledDiscountMode ?? localDiscountMode;
  const setDiscountMode = setControlledDiscountMode ?? setLocalDiscountMode;

  const [localDiscountInput, setLocalDiscountInput] = useState<string>('0');
  const discountInput = controlledDiscountInput ?? localDiscountInput;
  const setDiscountInput = setControlledDiscountInput ?? setLocalDiscountInput;

  // Active selected cart line for inline exact quantity editing
  const [editingCartKey, setEditingCartKey] = useState<string | null>(null);
  const [editingQtyInput, setEditingQtyInput] = useState<string>('');
  const [localConstructionDraft, setLocalConstructionDraft] = useState<ConstructionPosDraftState>(
    DEFAULT_CONSTRUCTION_POS_DRAFT
  );
  const constructionDraft = controlledConstructionDraft ?? localConstructionDraft;
  const setConstructionDraft = setControlledConstructionDraft ?? setLocalConstructionDraft;

  // Server-Synced Held Bills (shared across POS terminals on the same SQLite Leader DB)
  const [heldBills, setHeldBills] = useState<HeldBillRecordDto[]>(
    () => bootstrap.heldBills ?? []
  );
  const [syncingHeldBills, setSyncingHeldBills] = useState<boolean>(false);
  const [localActiveHeldBillMeta, setLocalActiveHeldBillMeta] = useState<ActiveHeldBillMeta | null>(
    null
  );
  const activeHeldBillMeta =
    controlledActiveHeldBillMeta !== undefined ? controlledActiveHeldBillMeta : localActiveHeldBillMeta;
  const setActiveHeldBillMeta = setControlledActiveHeldBillMeta ?? setLocalActiveHeldBillMeta;

  const prevFiscalKeyRef = useRef<string>(`${fiscal.countryCode}:${fiscal.defaultTaxMode}`);
  useEffect(() => {
    const nextFiscalKey = `${fiscal.countryCode}:${fiscal.defaultTaxMode}`;
    if (prevFiscalKeyRef.current !== nextFiscalKey) {
      prevFiscalKeyRef.current = nextFiscalKey;
      if (!setControlledTaxMode && !activeHeldBillMeta) {
        setTaxMode(fiscal.defaultTaxMode);
      }
    }
  }, [activeHeldBillMeta, fiscal.countryCode, fiscal.defaultTaxMode, setControlledTaxMode, setTaxMode]);

  const prevOutletIdRef = useRef<string>(outletId);
  useEffect(() => {
    if (prevOutletIdRef.current !== outletId) {
      prevOutletIdRef.current = outletId;
      if (!setControlledActiveHeldBillMeta) {
        setActiveHeldBillMeta(null);
      }
    }
  }, [outletId, setActiveHeldBillMeta, setControlledActiveHeldBillMeta]);

  // Local LAN QR Table Ordering Inbox & Table QR Slip Modal
  const [qrGuestOrders, setQrGuestOrders] = useState<GuestOrderRecordDto[]>(
    () => bootstrap.qrGuestOrders ?? []
  );
  const [qrTableSessions, setQrTableSessions] = useState<TableQrSessionDto[]>(
    () => bootstrap.qrTableSessions ?? []
  );
  const [qrServiceCalls, setQrServiceCalls] = useState<GuestServiceCallDto[]>(
    () => bootstrap.qrServiceCalls ?? []
  );
  const [qrStatus, setQrStatus] = useState<QrOrderingRuntimeStatusDto | undefined>(
    () => bootstrap.qrOrderingStatus
  );
  const [syncingQrOrders, setSyncingQrOrders] = useState<boolean>(false);
  const [tableQrModalOpen, setTableQrModalOpen] = useState<boolean>(false);
  const prevPendingQrCountRef = useRef<number>(
    (bootstrap.qrGuestOrders ?? []).filter((o) => o.status === 'PENDING_CONFIRM').length
  );
  const prevPendingServiceCallsRef = useRef<number>(
    (bootstrap.qrServiceCalls ?? []).filter((c) => c.status === 'PENDING').length
  );
  const qrPollInFlightRef = useRef<boolean>(false);
  const qrPollSeqRef = useRef<number>(0);
  const heldBillsPollInFlightRef = useRef<boolean>(false);
  const heldBillsSeqRef = useRef<number>(0);

  useEffect(() => {
    if (bootstrap.qrGuestOrders) {
      setQrGuestOrders(bootstrap.qrGuestOrders);
    }
    if (bootstrap.qrTableSessions) {
      setQrTableSessions(bootstrap.qrTableSessions);
    }
    if (bootstrap.qrServiceCalls) {
      setQrServiceCalls(bootstrap.qrServiceCalls);
    }
    if (bootstrap.qrOrderingStatus) {
      setQrStatus(bootstrap.qrOrderingStatus);
    }
  }, [
    bootstrap.qrGuestOrders,
    bootstrap.qrTableSessions,
    bootstrap.qrServiceCalls,
    bootstrap.qrOrderingStatus,
  ]);

  const refreshQrGuestOrders = useCallback(
    async (silent = false) => {
      if (silent && qrPollInFlightRef.current) return;
      qrPollInFlightRef.current = true;
      const seq = ++qrPollSeqRef.current;
      if (!silent) setSyncingQrOrders(true);
      try {
        const res = await posTransport.listQrGuestOrders(outletId);
        if (seq !== qrPollSeqRef.current) return;
        const nextOrders = Array.isArray(res.orders) ? res.orders : [];
        const nextCalls = Array.isArray(res.serviceCalls) ? res.serviceCalls : [];
        const nextSessions = Array.isArray(res.tableSessions) ? res.tableSessions : [];
        const nextPendingCount =
          typeof res.pendingCount === 'number'
            ? res.pendingCount
            : nextOrders.filter((o) => o.status === 'PENDING_CONFIRM').length;
        const nextPendingCalls = nextCalls.filter((c) => c.status === 'PENDING');
        setQrGuestOrders(nextOrders);
        setQrTableSessions(nextSessions);
        setQrServiceCalls(nextCalls);
        if (res.status) {
          setQrStatus(res.status);
        }
        if (nextPendingCount > prevPendingQrCountRef.current) {
          playNewQrOrderChime();
          const newest = nextOrders.find((o) => o.status === 'PENDING_CONFIRM');
          if (newest) {
            onToast(
              pick(
                `ออเดอร์ QR ใหม่เข้า! ${newest.orderCode} (โต๊ะ ${newest.tableLabel}) — ${newest.lines.length} รายการ`,
                `ອໍເດີ QR ໃໝ່ເຂົ້າ! ${newest.orderCode} (ໂຕະ ${newest.tableLabel})`,
                `New QR Order ${newest.orderCode} (Table ${newest.tableLabel})`
              ),
              'warn'
            );
          }
        } else if (nextPendingCalls.length > prevPendingServiceCallsRef.current) {
          playNewQrOrderChime();
          const newestCall = nextPendingCalls[0];
          if (newestCall) {
            onToast(
              newestCall.callType === 'REQUEST_BILL'
                ? pick(
                  `โต๊ะ ${newestCall.tableLabel} ขอเช็กบิล / ชำระเงิน`,
                  `ໂຕະ ${newestCall.tableLabel} ຂໍເຊັກບິນ / ຊຳລະເງິນ`,
                  `Table ${newestCall.tableLabel} requested the bill`
                )
                : pick(
                  `โต๊ะ ${newestCall.tableLabel} กดเรียกพนักงาน`,
                  `ໂຕະ ${newestCall.tableLabel} ກົດເອີ້ນພະນັກງານ`,
                  `Table ${newestCall.tableLabel} called staff`
                ),
              'warn'
            );
          }
        }
        prevPendingQrCountRef.current = nextPendingCount;
        prevPendingServiceCallsRef.current = nextPendingCalls.length;
      } catch {
        // ignore transient polling error
      } finally {
        qrPollInFlightRef.current = false;
        if (!silent) setSyncingQrOrders(false);
      }
    },
    [onToast, outletId, pick]
  );

  useEffect(() => {
    if (posSubView === 'QR_ORDERS' && bootstrap.featureFlags.enableGuestQrOrdering) {
      void refreshQrGuestOrders(false);
    }
  }, [bootstrap.featureFlags.enableGuestQrOrdering, posSubView, refreshQrGuestOrders]);

  useEffect(() => {
    if (!bootstrap.featureFlags.enableGuestQrOrdering || !bootstrap.qrOrderingConfig?.enabled) return;
    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void refreshQrGuestOrders(true);
    }, 5_000);
    return () => window.clearInterval(timer);
  }, [bootstrap.featureFlags.enableGuestQrOrdering, bootstrap.qrOrderingConfig?.enabled, refreshQrGuestOrders]);

  const pendingQrOrdersCount = useMemo(
    () => qrGuestOrders.filter((o) => o.status === 'PENDING_CONFIRM').length,
    [qrGuestOrders]
  );
  const pendingServiceCallsCount = useMemo(
    () => qrServiceCalls.filter((c) => c.status === 'PENDING').length,
    [qrServiceCalls]
  );

  // Order History Search & Status Filter (P3.1)
  const [orderHistoryQuery, setOrderHistoryQuery] = useState<string>('');
  const [orderStatusFilter, setOrderStatusFilter] = useState<'ALL' | 'COMPLETED' | 'VOIDED'>(
    'ALL'
  );

  useEffect(() => {
    if (bootstrap.heldBills) {
      setHeldBills(bootstrap.heldBills);
    }
  }, [bootstrap.heldBills]);

  // One-time seamless migration of any legacy localStorage held bills into server SQLite `store_config`
  useEffect(() => {
    try {
      const legacyRaw = window.localStorage.getItem(HELD_BILLS_LEGACY_STORAGE_KEY);
      if (!legacyRaw) return;
      const legacyList = JSON.parse(legacyRaw) as Array<Omit<HeldBillRecordDto, 'outletId'>>;
      window.localStorage.removeItem(HELD_BILLS_LEGACY_STORAGE_KEY);
      if (Array.isArray(legacyList) && legacyList.length > 0) {
        void (async () => {
          for (const item of legacyList.reverse()) {
            const res = await posTransport.saveHeldBill({
              outletId,
              actorUserId: currentUser.id,
              bill: { ...item, outletId },
            });
            setHeldBills(res.heldBills);
          }
        })().catch(() => { });
      }
    } catch {
      // ignore storage errors
    }
  }, [currentUser.id, outletId]);

  const refreshServerHeldBills = useCallback(async () => {
    const seq = ++heldBillsSeqRef.current;
    heldBillsPollInFlightRef.current = true;
    setSyncingHeldBills(true);
    try {
      const res = await posTransport.listHeldBills(outletId);
      if (seq === heldBillsSeqRef.current) {
        setHeldBills(res.heldBills);
      }
    } catch {
      // ignore transient network errors
    } finally {
      heldBillsPollInFlightRef.current = false;
      setSyncingHeldBills(false);
    }
  }, [outletId]);

  useEffect(() => {
    if (posSubView === 'HELD_BILLS') {
      void refreshServerHeldBills();
    }
  }, [posSubView, refreshServerHeldBills]);

  useEffect(() => {
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (document.hidden || heldBillsPollInFlightRef.current) return;
      heldBillsPollInFlightRef.current = true;
      const seq = ++heldBillsSeqRef.current;
      void posTransport
        .listHeldBills(outletId)
        .then((res) => {
          if (!cancelled && seq === heldBillsSeqRef.current) {
            setHeldBills(res.heldBills);
          }
        })
        .catch(() => {
          // ignore transient network errors
        })
        .finally(() => {
          heldBillsPollInFlightRef.current = false;
        });
    }, 5_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [outletId]);

  // Modifier customization dialog state (supports both new item and editing an existing cart line)
  const [customizingVariant, setCustomizingVariant] = useState<CatalogVariantDetailDto | null>(
    null
  );
  const [editingModifierCartKey, setEditingModifierCartKey] = useState<string | null>(null);
  const [draftModIds, setDraftModIds] = useState<string[]>(['MOD-SWEET-100']);
  const [draftQtyInput, setDraftQtyInput] = useState<string>('1');

  // Checkout Dialog state
  const [checkoutModalOpen, setCheckoutModalOpen] = useState(false);
  const [paymentTab, setPaymentTab] = useState<'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'SPLIT'>('CASH');
  const [splitSecondMethod, setSplitSecondMethod] = useState<'PROMPTPAY_QR' | 'CARD'>(
    'PROMPTPAY_QR'
  );
  const [splitCashBahtInput, setSplitCashBahtInput] = useState<string>('100');
  const [splitCashTenderedBahtInput, setSplitCashTenderedBahtInput] = useState<string>('');
  const slipVerifySeqRef = useRef<number>(0);
  const [cashTenderCurrency, setCashTenderCurrency] = useState<CashTenderCurrencyCode>(() =>
    isLaos ? 'LAK' : 'THB'
  );
  useEffect(() => {
    setCashTenderCurrency(isLaos ? 'LAK' : 'THB');
  }, [isLaos]);
  const [cashTenderedBahtInput, setCashTenderedBahtInput] = useState<string>('');
  const [cashNumpadPristine, setCashNumpadPristine] = useState<boolean>(true);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrPayloadText, setQrPayloadText] = useState<string>('');
  const [qrCrcHex, setQrCrcHex] = useState<string>('');
  const [slipMiniQrInput, setSlipMiniQrInput] = useState<string>('');
  const [slipVerificationModal, setSlipVerificationModal] =
    useState<SlipConfirmationModalDto | null>(null);
  const [processingCheckout, setProcessingCheckout] = useState(false);

  // Manager/Owner Override PIN modal when Cashier requests >10% bill discount (works across ALL business profiles)
  const [discountOverridePending, setDiscountOverridePending] = useState<{
    method: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'SPLIT';
    verifiedSlipRaw?: string | undefined;
    instantExactCash: boolean;
    discountSatang: number;
    subtotalSatang: number;
  } | null>(null);
  const [discountOverridePin, setDiscountOverridePin] = useState('');
  const [discountOverrideError, setDiscountOverrideError] = useState<string | null>(null);
  const [discountOverrideBusy, setDiscountOverrideBusy] = useState(false);

  // Non-blocking Post-Checkout Change & Last Sale Banner (auto-dismisses when next customer item enters cart)
  const [lastCompletedSaleSummary, setLastCompletedSaleSummary] =
    useState<LastCompletedSaleSummaryDto | null>(null);

  // Void Authorization Modal state (Mandatory Reason + Stateless Manager PIN Override)
  const [voidAuthContext, setVoidAuthContext] = useState<{
    summary: VoidTargetOrderSummary;
    onConfirmVoid: (params: {
      salesOrderId: string;
      receiptNumber: string;
      voidedByUserId: string;
      voidReason: string;
      overrideToken?: string | undefined;
    }) => Promise<void>;
  } | null>(null);
  const voidTargetOrder = voidAuthContext?.summary ?? null;

  // Receipt Preview Dialog & 203-DPI Canvas Rasterizer
  const [receiptModalOpen, setReceiptModalOpen] = useState(false);
  const [receiptViewMode, setReceiptViewMode] = useState<'CANVAS_203DPI' | 'TEXT'>('CANVAS_203DPI');
  const [printPaperWidthMm, setPrintPaperWidthMm] = useState<80 | 58>(
    bootstrap.printerConfig?.paperWidthMm === 58 ? 58 : 80
  );
  const [canvasRasterStats, setCanvasRasterStats] = useState<{
    widthPx: number;
    heightPx: number;
    transportMode?: string | undefined;
    bytesSent?: number | undefined;
  } | null>(null);

  const uid = useId();
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    tone: 'danger' | 'primary';
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const discountInputRef = useRef<HTMLInputElement | null>(null);

  const allowedOrderTypes = useMemo(
    () => getAllowedOrderTypesForProfile(bootstrap.profile, locale),
    [bootstrap.profile, locale]
  );
  const orderRefMeta = useMemo(
    () => getOrderReferenceFieldMeta(bootstrap.profile, locale),
    [bootstrap.profile, locale]
  );

  const prevProfileRef = useRef(bootstrap.profile);
  useEffect(() => {
    const profileChanged = prevProfileRef.current !== bootstrap.profile;
    prevProfileRef.current = bootstrap.profile;
    if (profileChanged) {
      if (bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION') {
        setPosSubView('SCAN_LEDGER');
        if (!activeHeldBillMeta) setOrderType('RETAIL');
      } else if (bootstrap.profile === 'HOSPITALITY') {
        setPosSubView('STUDIO_CARDS');
        if (!activeHeldBillMeta) setOrderType('DINE_IN');
      } else if (!activeHeldBillMeta && !allowedOrderTypes.some((o) => o.value === orderType)) {
        setOrderType(allowedOrderTypes[0]?.value ?? 'TAKEAWAY');
      }
    } else if (!activeHeldBillMeta && !allowedOrderTypes.some((o) => o.value === orderType)) {
      setOrderType(allowedOrderTypes[0]?.value ?? 'TAKEAWAY');
    }
    if (!bootstrap.featureFlags.enableGuestQrOrdering && posSubView === 'QR_ORDERS') {
      setPosSubView(
        bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION'
          ? 'SCAN_LEDGER'
          : 'STUDIO_CARDS'
      );
    }
  }, [
    activeHeldBillMeta,
    allowedOrderTypes,
    bootstrap.featureFlags.enableGuestQrOrdering,
    bootstrap.profile,
    orderType,
    posSubView,
    setOrderType,
  ]);

  const modifiersById = useMemo(() => {
    return new Map<string, ModifierDto>(bootstrap.modifiers.map((m) => [m.id, m]));
  }, [bootstrap.modifiers]);

  const inCartQtyByVariant = useMemo(() => {
    const map = new Map<string, number>();
    for (const c of cart) {
      map.set(c.variantId, (map.get(c.variantId) ?? 0) + c.quantityMilli);
    }
    return map;
  }, [cart]);

  // Auto-clear previous customer's change banner as soon as the next customer's first item enters the cart
  useEffect(() => {
    if (cart.length > 0 && lastCompletedSaleSummary) {
      setLastCompletedSaleSummary(null);
    }
  }, [cart.length, lastCompletedSaleSummary]);

  const visibleCategories = useMemo(
    () => getCategoriesForProfile(bootstrap.categories, bootstrap.profile, 'POS'),
    [bootstrap.categories, bootstrap.profile]
  );

  useEffect(() => {
    if (
      selectedCategoryId !== 'ALL' &&
      !visibleCategories.some((c) => c.id === selectedCategoryId)
    ) {
      setSelectedCategoryId('ALL');
    }
  }, [selectedCategoryId, visibleCategories]);

  // Sellable items strictly separated by active shop profile, category, and search query
  const sellableCatalog = useMemo(() => {
    return bootstrap.catalogDetailed.filter((item) => {
      if (!item.active) return false;
      if (!isVariantInProfileDomain(item, bootstrap.profile, 'POS')) return false;
      if (selectedCategoryId !== 'ALL' && item.categoryId !== selectedCategoryId) {
        return false;
      }
      if (searchQuery.trim()) {
        const q = searchQuery.trim().toLowerCase();
        return (
          item.itemName.toLowerCase().includes(q) ||
          item.sku.toLowerCase().includes(q) ||
          (item.barcode ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [bootstrap.catalogDetailed, bootstrap.profile, selectedCategoryId, searchQuery]);

  // Derived Fixed-Point Cart Summary (Zero IEEE-754 float drift + Multi-UOM + Construction Fees/Terms)
  const cartSummary = useMemo(() => {
    let merchandiseAndCuttingSubtotalSatang = 0;
    let cuttingFeeTotalSatang = 0;
    const computedLines = cart.map((line) => {
      const mods = line.selectedModifierIds
        .map((id) => modifiersById.get(id))
        .filter((m): m is ModifierDto => m !== undefined);
      const modDeltaSatang = mods.reduce((s, m) => s + m.priceDeltaSatang, 0);
      const billingQtyMilli = line.uomPackId
        ? (line.soldQtyMilli ?? Number(SCALE_MILLI))
        : line.quantityMilli;
      const billingUnitSatang = line.uomPackId
        ? (line.soldUnitPriceSatang ?? line.unitPriceSatang)
        : line.unitPriceSatang;
      const effectiveUnitSatang = billingUnitSatang + modDeltaSatang;
      const baseLineSatang =
        line.overrideLineTotalSatang ??
        Number(
          roundDivBigInt(BigInt(billingQtyMilli) * BigInt(billingUnitSatang), SCALE_MILLI)
        );
      const modsSatang = Number(
        roundDivBigInt(BigInt(billingQtyMilli) * BigInt(modDeltaSatang), SCALE_MILLI)
      );
      const cutFeeSatang = Math.max(0, line.cuttingFeeSatang ?? 0);
      cuttingFeeTotalSatang += cutFeeSatang;
      const lineTotalSatang = Math.max(0, baseLineSatang + modsSatang + cutFeeSatang);
      merchandiseAndCuttingSubtotalSatang += lineTotalSatang;
      return {
        ...line,
        mods,
        effectiveUnitSatang,
        lineTotalSatang,
      };
    });

    const isConstructionProfile = bootstrap.profile === 'CONSTRUCTION';
    const deliveryFeeSatang = isConstructionProfile
      ? tryParseNonNegativeMoneyToMinor(constructionDraft.deliveryFeeStr, currencyCode)
      : 0;
    const deliveryFeeTaxable = isConstructionProfile && constructionDraft.deliveryFeeTaxable;
    const discountBaseSatang =
      merchandiseAndCuttingSubtotalSatang + (deliveryFeeTaxable ? deliveryFeeSatang : 0);

    let discountSatang = 0;
    try {
      if (discountMode === 'BAHT') {
        discountSatang = Math.min(discountBaseSatang, Math.max(0, parseMoney(discountInput || '0')));
      } else {
        const pctBps = Math.min(
          10_000,
          Math.max(0, parseDecimalStringToScaledInt(discountInput || '0', 2))
        );
        discountSatang = Number(
          roundDivBigInt(BigInt(discountBaseSatang) * BigInt(pctBps), SCALE_BASIS_POINTS)
        );
      }
    } catch {
      discountSatang = 0;
    }

    const useConstructionTotals = isConstructionProfile && deliveryFeeSatang > 0;
    const baseFinancials = useConstructionTotals
      ? computeConstructionFinancialTotals({
          merchandiseAndCutSubtotalSatang: merchandiseAndCuttingSubtotalSatang,
          deliveryFeeSatang,
          deliveryFeeTaxable,
          discountSatang,
          vatRateBps: fiscal.vatRateBps,
          taxMode,
          currencyCode,
          applyCashRounding: false,
        })
      : computeOrderFinancialTotals({
          subtotalSatang: merchandiseAndCuttingSubtotalSatang,
          discountSatang,
          vatRateBps: fiscal.vatRateBps,
          taxMode,
          currencyCode,
          applyCashRounding: false,
        });
    const cashFinancials = useConstructionTotals
      ? computeConstructionFinancialTotals({
          merchandiseAndCutSubtotalSatang: merchandiseAndCuttingSubtotalSatang,
          deliveryFeeSatang,
          deliveryFeeTaxable,
          discountSatang,
          vatRateBps: fiscal.vatRateBps,
          taxMode,
          currencyCode,
          applyCashRounding: true,
          cashRoundingStepMajor: fiscal.cashRoundingStepMajor,
        })
      : computeOrderFinancialTotals({
          subtotalSatang: merchandiseAndCuttingSubtotalSatang,
          discountSatang,
          vatRateBps: fiscal.vatRateBps,
          taxMode,
          currencyCode,
          applyCashRounding: true,
          cashRoundingStepMajor: fiscal.cashRoundingStepMajor,
        });

    const paymentTermsMode = isConstructionProfile
      ? constructionDraft.paymentTermsMode
      : ('IMMEDIATE' as const);
    const depositInputSatang =
      paymentTermsMode === 'DEPOSIT'
        ? tryParseNonNegativeMoneyToMinor(constructionDraft.immediatePaidStr, currencyCode)
        : 0;
    const payableNowSatang =
      paymentTermsMode === 'CREDIT_AR'
        ? 0
        : paymentTermsMode === 'DEPOSIT'
          ? depositInputSatang
          : baseFinancials.totalSatang;
    const cashPayableNowSatang =
      paymentTermsMode === 'CREDIT_AR'
        ? 0
        : paymentTermsMode === 'DEPOSIT'
          ? depositInputSatang
          : cashFinancials.totalSatang;
    const arBalanceSatang =
      paymentTermsMode === 'IMMEDIATE'
        ? 0
        : Math.max(0, baseFinancials.totalSatang - payableNowSatang);

    const totalItemUnitsCount = computedLines.reduce((acc, l) => {
      const displayQty = l.uomPackId ? (l.soldQtyMilli ?? Number(SCALE_MILLI)) : l.quantityMilli;
      return acc + (l.isWeightedScale ? 1 : Math.max(1, Math.round(displayQty / 1000)));
    }, 0);

    return {
      lines: computedLines,
      totalItemUnitsCount,
      subtotalSatang: baseFinancials.subtotalSatang,
      cuttingFeeTotalSatang,
      deliveryFeeSatang,
      deliveryFeeTaxable,
      discountSatang: baseFinancials.effectiveDiscountSatang,
      netBeforeTaxSatang: baseFinancials.netBeforeTaxSatang,
      taxSatang: baseFinancials.taxSatang,
      totalSatang: baseFinancials.totalSatang,
      paymentTermsMode,
      payableNowSatang,
      cashPayableTotalSatang: cashFinancials.totalSatang,
      cashPayableNowSatang,
      cashRoundingDiscountSatang: cashFinancials.cashRoundingDiscountSatang,
      cashNetBeforeTaxSatang: cashFinancials.netBeforeTaxSatang,
      cashTaxSatang: cashFinancials.taxSatang,
      arBalanceSatang,
    };
  }, [
    bootstrap.profile,
    cart,
    constructionDraft.deliveryFeeStr,
    constructionDraft.deliveryFeeTaxable,
    constructionDraft.immediatePaidStr,
    constructionDraft.paymentTermsMode,
    currencyCode,
    discountInput,
    discountMode,
    fiscal.cashRoundingStepMajor,
    fiscal.vatRateBps,
    modifiersById,
    parseMoney,
    taxMode,
  ]);

  const addVariantToCartDirect = useCallback(
    (variant: CatalogVariantDetailDto, qtyMilli: number, modifierIds: string[] = []) => {
      const sortedMods = [...modifierIds].sort();
      const cartKey = `${variant.id}::${sortedMods.join(',')}`;
      setCart((prev) => {
        const idx = prev.findIndex((c) => c.cartKey === cartKey);
        if (idx >= 0) {
          const updated = [...prev];
          const existing = updated[idx]!;
          updated[idx] = {
            ...existing,
            quantityMilli: existing.quantityMilli + qtyMilli,
          };
          return updated;
        }
        return [
          ...prev,
          {
            cartKey,
            variantId: variant.id,
            itemName: variant.itemName,
            variantName: variant.variantName,
            sku: variant.sku,
            unitName: variant.unitName,
            quantityMilli: qtyMilli,
            unitPriceSatang: variant.priceSatang,
            selectedModifierIds: sortedMods,
            isWeightedScale: variant.isWeightedScale,
          },
        ];
      });
    },
    [setCart]
  );

  const resolveVariantModifierGroups = useCallback(
    (variant: CatalogVariantDetailDto | undefined | null) => {
      if (!variant) return [];
      if (Array.isArray(variant.modifierGroupIds)) {
        const byId = new Map(bootstrap.modifierGroups.map((g) => [g.id, g]));
        return variant.modifierGroupIds
          .map((id) => byId.get(id))
          .filter((g): g is (typeof bootstrap.modifierGroups)[number] => Boolean(g));
      }
      return variant.isComposite ? bootstrap.modifierGroups : [];
    },
    [bootstrap.modifierGroups]
  );

  const handleProductSelect = (variant: CatalogVariantDetailDto) => {
    const qtyMilli = scanMultiplier * 1_000;
    const itemGroups = resolveVariantModifierGroups(variant);
    if (bootstrap.featureFlags.enableRoleBasedModifiers && itemGroups.length > 0) {
      const defaultSingleMods: string[] = [];
      for (const group of itemGroups) {
        if (group.selectionType === 'SINGLE' && group.modifiers.length > 0) {
          const preferred =
            group.modifiers.find((m) => m.id === 'MOD-SWEET-100') ?? group.modifiers[0];
          if (preferred) defaultSingleMods.push(preferred.id);
        }
      }
      setEditingModifierCartKey(null);
      setCustomizingVariant(variant);
      setDraftModIds(defaultSingleMods);
      setDraftQtyInput(String(scanMultiplier));
      setScanMultiplier(1);
      return;
    }
    addVariantToCartDirect(variant, qtyMilli, []);
    if (!variant.isComposite && variant.inStockMilli <= 0) {
      onToast(
        pick(
          `"${variant.itemName}" สต็อกในระบบเหลือ 0 — เพิ่มลงบิลแล้ว (โปรดตรวจสอบสินค้าหน้าร้าน)`,
          `"${variant.itemName}" ສະຕັອກໃນລະບົບເຫຼືອ 0 — ເພີ່ມລົງບິນແລ້ວ (ກະລຸນາກວດສອບສິນຄ້າໜ້າຮ້ານ)`,
          `"${variant.itemName}" has 0 recorded stock — added to bill (please verify physical shelf)`
        ),
        'warn'
      );
    }
    if (scanMultiplier > 1) {
      setScanMultiplier(1);
    }
  };

  const handleOpenCartLineModifierEditor = (line: CartItem) => {
    const matchedVariant = bootstrap.catalogDetailed.find((v) => v.id === line.variantId);
    if (!matchedVariant) return;
    setEditingModifierCartKey(line.cartKey);
    setCustomizingVariant(matchedVariant);
    setDraftModIds([...line.selectedModifierIds]);
    setDraftQtyInput(
      line.isWeightedScale
        ? formatMilliUnitsToQtyString(line.quantityMilli)
        : String(Math.max(1, Math.round(line.quantityMilli / 1000)))
    );
  };

  const holdRecallInFlightRef = useRef(false);
  const checkoutInFlightRef = useRef(false);
  const cartCheckoutIdemKeyRef = useRef<string | null>(null);
  const cartCheckoutIdemSigRef = useRef<string>('');
  const qrReqSeqRef = useRef(0);
  const lastQrSigRef = useRef<string>('');
  const prevModalAmountsRef = useRef<{ open: boolean; total: number; splitRem: number }>({
    open: false,
    total: 0,
    splitRem: 0,
  });
  const slipPreBurstSnapshotRef = useRef<PreBurstSlipSnapshot | null>(null);
  const slipMiniQrInputRef = useRef(slipMiniQrInput);
  slipMiniQrInputRef.current = slipMiniQrInput;

  const cartSignature = useMemo(() => {
    const linesSig = cartSummary.lines
      .map(
        (l) =>
          `${l.cartKey}:${l.quantityMilli}:${l.unitPriceSatang}:${l.overrideLineTotalSatang ?? ''}:${l.selectedModifierIds.join('+')}:${l.uomPackId ?? ''}:${l.soldQtyMilli ?? ''}:${l.soldUnitPriceSatang ?? ''}:${l.cuttingFeeSatang ?? ''}:${l.cutInstructions ?? ''}:${l.serialOrLotTag ?? ''}:${l.tintFormulaCode ?? ''}:${l.warrantyUntilIso ?? ''}`
      )
      .join('|');
    const cSig =
      bootstrap.profile === 'CONSTRUCTION'
        ? `|${constructionDraft.customerId}|${constructionDraft.projectId}|${constructionDraft.requestedPriceTier}|${constructionDraft.deliveryFeeStr}|${constructionDraft.deliveryFeeTaxable}|${constructionDraft.paymentTermsMode}|${constructionDraft.immediatePaidStr}|${constructionDraft.documentType}|${constructionDraft.deliveryDispatchMode}|${constructionDraft.quotationId ?? ''}`
        : '';
    return `${outletId}|${taxMode}|${cartSummary.discountSatang}|${paymentTab}|${linesSig}${cSig}`;
  }, [
    bootstrap.profile,
    cartSummary.discountSatang,
    cartSummary.lines,
    constructionDraft.customerId,
    constructionDraft.deliveryDispatchMode,
    constructionDraft.deliveryFeeStr,
    constructionDraft.deliveryFeeTaxable,
    constructionDraft.documentType,
    constructionDraft.immediatePaidStr,
    constructionDraft.paymentTermsMode,
    constructionDraft.projectId,
    constructionDraft.quotationId,
    constructionDraft.requestedPriceTier,
    outletId,
    paymentTab,
    taxMode,
  ]);

  useEffect(() => {
    if (cartSignature !== cartCheckoutIdemSigRef.current) {
      cartCheckoutIdemKeyRef.current = null;
      cartCheckoutIdemSigRef.current = cartSignature;
    }
  }, [cartSignature]);

  const hasLockedHeldLines = useMemo(
    () => cart.some((c) => Boolean(c.heldLineLocked || c.kdsDispatched)),
    [cart]
  );

  const latestActiveHeldBill = useMemo(
    () =>
      activeHeldBillMeta
        ? (heldBills.find((b) => b.id === activeHeldBillMeta.id) ?? null)
        : null,
    [activeHeldBillMeta, heldBills]
  );

  const heldBillHasNewerServerVersion = Boolean(
    activeHeldBillMeta &&
    latestActiveHeldBill &&
    Number(latestActiveHeldBill.version ?? 1) > activeHeldBillMeta.version
  );

  const getLineLockedMinMilli = useCallback((line: CartItem): number => {
    if (!line.heldLineLocked && !line.kdsDispatched) return 0;
    return Math.max(1, line.lockedMinQtyMilli ?? line.quantityMilli);
  }, []);

  const reconcileCartFromHeldBill = useCallback(
    (held: HeldBillRecordDto) => {
      const unavailableNames: string[] = [];
      const droppedNames: string[] = [];
      const repricedNames: string[] = [];
      let droppedModifiersCount = 0;
      const reconciledCart: CartItem[] = [];

      for (const line of held.cart) {
        const isLockedLine = Boolean(line.heldLineLocked ?? true);
        const variant = bootstrap.catalogDetailed.find((v) => v.id === line.variantId);
        const isVariantUnavailable =
          !variant ||
          !variant.active ||
          !isVariantInProfileDomain(variant, bootstrap.profile, 'POS');
        if (isVariantUnavailable && !isLockedLine) {
          droppedNames.push(line.itemName);
          continue;
        }
        const validModIds = line.selectedModifierIds.filter((id) => modifiersById.has(id));
        const hasMissingMods = validModIds.length < line.selectedModifierIds.length;
        if (hasMissingMods) {
          droppedModifiersCount += line.selectedModifierIds.length - validModIds.length;
        }
        const finalModIds = isLockedLine
          ? [...line.selectedModifierIds].sort()
          : [...validModIds].sort();
        const hasScaleOverride = line.overrideLineTotalSatang !== undefined;
        const hasUomPack = Boolean(line.uomPackId);
        const nextUnitPriceSatang =
          isVariantUnavailable || hasScaleOverride || hasUomPack || isLockedLine || line.kdsDispatched
            ? line.unitPriceSatang
            : variant.priceSatang;
        if (
          variant &&
          !isVariantUnavailable &&
          !hasScaleOverride &&
          !hasUomPack &&
          !isLockedLine &&
          line.unitPriceSatang !== variant.priceSatang
        ) {
          repricedNames.push(variant.itemName);
        }
        const nextCartKey =
          hasScaleOverride || hasUomPack || line.scaleBadgeText || line.kdsDispatched || line.guestNote || line.cartKey
            ? line.cartKey
            : `${line.variantId}::${finalModIds.join(',')}`;

        const unavailableReason: CartItem['unavailableReason'] = isVariantUnavailable
          ? 'ITEM_INACTIVE'
          : isLockedLine && hasMissingMods
            ? 'MODIFIER_DELETED'
            : undefined;
        if (isVariantUnavailable) {
          unavailableNames.push(line.itemName);
        }

        const reconciledLine: CartItem = {
          cartKey: nextCartKey,
          variantId: variant?.id ?? line.variantId,
          itemName: variant?.itemName ?? line.itemName,
          variantName: variant?.variantName ?? line.variantName,
          sku: variant?.sku ?? line.sku,
          unitName: hasUomPack ? line.unitName : (variant?.unitName ?? line.unitName),
          quantityMilli: line.quantityMilli,
          unitPriceSatang: nextUnitPriceSatang,
          selectedModifierIds: finalModIds,
          isWeightedScale: variant?.isWeightedScale ?? line.isWeightedScale,
          ...(line.scaleBadgeText !== undefined ? { scaleBadgeText: line.scaleBadgeText } : {}),
          ...(line.overrideLineTotalSatang !== undefined
            ? { overrideLineTotalSatang: line.overrideLineTotalSatang }
            : {}),
          ...(line.kdsDispatched === true ? { kdsDispatched: true } : {}),
          ...(line.guestNote !== undefined ? { guestNote: line.guestNote } : {}),
          ...(line.uomPackId !== undefined ? { uomPackId: line.uomPackId } : {}),
          ...(line.soldUomName !== undefined ? { soldUomName: line.soldUomName } : {}),
          ...(line.soldQtyMilli !== undefined ? { soldQtyMilli: line.soldQtyMilli } : {}),
          ...(line.soldUnitPriceSatang !== undefined ? { soldUnitPriceSatang: line.soldUnitPriceSatang } : {}),
          ...(line.conversionFactorMilli !== undefined ? { conversionFactorMilli: line.conversionFactorMilli } : {}),
          ...(line.cutInstructions !== undefined ? { cutInstructions: line.cutInstructions } : {}),
          ...(line.cuttingFeeSatang !== undefined ? { cuttingFeeSatang: line.cuttingFeeSatang } : {}),
          ...(line.serialOrLotTag !== undefined ? { serialOrLotTag: line.serialOrLotTag } : {}),
          ...(line.warrantyUntilIso !== undefined ? { warrantyUntilIso: line.warrantyUntilIso } : {}),
          ...(line.tintFormulaCode !== undefined ? { tintFormulaCode: line.tintFormulaCode } : {}),
          heldLineLocked: isLockedLine,
          lockedMinQtyMilli: Math.max(1, line.lockedMinQtyMilli ?? line.quantityMilli),
          heldBillOriginId: held.id,
          ...(unavailableReason ? { unavailableReason } : {}),
        };
        reconciledCart.push(reconciledLine);
      }

      const warnings: string[] = [];
      if (unavailableNames.length > 0) {
        warnings.push(
          pick(
            `มีรายการที่พักขาย/ถูกลบ ${unavailableNames.length} รายการ (ต้องใช้ PIN ผู้จัดการยกเลิก: ${unavailableNames.join(', ')})`,
            `ມີລາຍການທີ່ພັກຂາຍ/ຖືກລຶບ ${unavailableNames.length} ລາຍການ (ຕ້ອງໃຊ້ PIN ຜູ້ຈັດການຍົກເລີກ: ${unavailableNames.join(', ')})`,
            `${unavailableNames.length} paused/deleted item(s) require Manager PIN void (${unavailableNames.join(', ')})`
          )
        );
      }
      if (droppedNames.length > 0) {
        warnings.push(
          pick(
            `ตัดสินค้าที่ลบ/พักขาย ${droppedNames.length} รายการ (${droppedNames.join(', ')})`,
            `ຕັດສິນຄ້າທີ່ລຶບ/ພັກຂາຍ ${droppedNames.length} ລາຍການ (${droppedNames.join(', ')})`,
            `Removed ${droppedNames.length} discontinued/paused item(s) (${droppedNames.join(', ')})`
          )
        );
      }
      if (repricedNames.length > 0) {
        warnings.push(
          pick(
            `ปรับราคาตามปัจจุบัน ${repricedNames.length} รายการ`,
            `ປັບລາຄາຕາມປັດຈຸບັນ ${repricedNames.length} ລາຍການ`,
            `Updated current price for ${repricedNames.length} item(s)`
          )
        );
      }
      if (droppedModifiersCount > 0) {
        warnings.push(
          pick(
            `พบตัวเลือกเสริมที่ถูกลบ ${droppedModifiersCount} รายการ`,
            `ພົບຕົວເລືອກເສີມທີ່ຖືກລຶບ ${droppedModifiersCount} ລາຍການ`,
            `Found ${droppedModifiersCount} deleted modifier(s)`
          )
        );
      }
      return { reconciledCart, warnings };
    },
    [bootstrap.catalogDetailed, modifiersById, pick]
  );

  // Re-evaluate cart line availability reactively whenever fresh bootstrap catalog/modifiers arrive
  // (e.g., async refresh triggered during Recall or cross-terminal product deactivation).
  useEffect(() => {
    if (!bootstrap.isSessionAuthenticated || bootstrap.catalogDetailed.length === 0) return;
    const variantsById = new Map(bootstrap.catalogDetailed.map((v) => [v.id, v]));
    setCart((prev) => {
      if (prev.length === 0) return prev;
      let changed = false;
      const next: CartItem[] = [];
      for (const line of prev) {
        const variant = variantsById.get(line.variantId);
        const isVariantUnavailable = !variant || !variant.active;
        const isLockedLine = Boolean(line.heldLineLocked || line.kdsDispatched);
        if (isVariantUnavailable && !isLockedLine) {
          changed = true;
          continue;
        }
        const hasMissingMods = line.selectedModifierIds.some((id) => !modifiersById.has(id));
        const nextReason: CartItem['unavailableReason'] = isVariantUnavailable
          ? 'ITEM_INACTIVE'
          : isLockedLine && hasMissingMods
            ? 'MODIFIER_DELETED'
            : undefined;
        if (line.unavailableReason !== nextReason) {
          changed = true;
          if (nextReason) {
            next.push({ ...line, unavailableReason: nextReason });
          } else {
            const { unavailableReason: _cleared, ...rest } = line;
            next.push(rest);
          }
        } else {
          next.push(line);
        }
      }
      return changed ? next : prev;
    });
  }, [bootstrap.catalogDetailed, bootstrap.isSessionAuthenticated, modifiersById, setCart]);

  const parkActiveHeldBillBackToQueue = useCallback(
    async (meta: ActiveHeldBillMeta) => {
      const serverBill = heldBills.find((b) => b.id === meta.id);
      const hasAdditions =
        !serverBill ||
        cart.some((c) => !c.heldLineLocked || c.quantityMilli > getLineLockedMinMilli(c)) ||
        discountInput !== (serverBill.discountInput ?? '0') ||
        taxMode !== serverBill.taxMode;
      if (hasAdditions && cart.length > 0) {
        const res = await posTransport.saveHeldBill({
          outletId,
          actorUserId: currentUser.id,
          claimToken: meta.claimToken,
          bill: {
            id: meta.id,
            outletId,
            referenceLabel: queueOrTableLabel.trim() || meta.referenceLabel,
            orderType,
            taxMode,
            discountMode,
            discountInput,
            cart: toPersistedHeldBillCart(cart),
            totalSatang: cartSummary.totalSatang,
            heldByName: serverBill?.heldByName ?? currentUser.displayName,
            heldAtIso: serverBill?.heldAtIso ?? new Date().toISOString(),
          },
        });
        setHeldBills(res.heldBills);
      } else {
        const rel = await posTransport.releaseHeldBillClaim({
          outletId,
          id: meta.id,
          claimToken: meta.claimToken,
        });
        setHeldBills(rel.heldBills);
      }
    },
    [
      cart,
      cartSummary.totalSatang,
      currentUser.displayName,
      currentUser.id,
      discountInput,
      discountMode,
      getLineLockedMinMilli,
      heldBills,
      orderType,
      outletId,
      queueOrTableLabel,
      taxMode,
    ]
  );

  const applyQuotationToPosCart = useCallback(
    (q: QuotationDto) => {
      setConstructionDraft({
        ...DEFAULT_CONSTRUCTION_POS_DRAFT,
        customerId: q.customerId ?? '',
        customerNameOverride: !q.customerId ? (q.customerNameSnapshot ?? '') : '',
        projectId: q.projectId ?? '',
        requestedPriceTier: q.priceTierApplied,
        deliveryFeeStr: formatMinorAmountForInput(q.deliveryFeeSatang, currencyCode),
        deliveryFeeTaxable: q.deliveryFeeTaxable,
        siteAddress: q.siteAddress,
        quotationId: q.id,
        quotationNumber: q.quoteNumber,
      });
      setTaxMode(q.taxMode);
      setDiscountMode('BAHT');
      setDiscountInput(formatMinorAmountForInput(q.discountSatang, currencyCode));
      const convertedCart: CartItem[] = q.items.map((item, idx) => ({
        cartKey: `${item.variantId}::QT-${q.id}-${idx}`,
        variantId: item.variantId,
        itemName: item.itemName,
        variantName: item.variantName,
        sku: item.sku,
        unitName: item.soldUomName,
        quantityMilli: item.baseQtyMilli,
        unitPriceSatang: item.soldUnitPriceSatang,
        selectedModifierIds: [],
        isWeightedScale: false,
        uomPackId: item.uomPackId,
        soldUomName: item.soldUomName,
        soldQtyMilli: item.soldQtyMilli,
        soldUnitPriceSatang: item.soldUnitPriceSatang,
        conversionFactorMilli: item.conversionFactorMilli,
        cutInstructions: item.cutInstructions || undefined,
        cuttingFeeSatang: item.cuttingFeeSatang || undefined,
      }));
      setCart(convertedCart);
      setPosSubView(
        bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION'
          ? 'SCAN_LEDGER'
          : 'STUDIO_CARDS'
      );
      onToast(
        pick(
          `ดึงใบเสนอราคา ${q.quoteNumber} (${q.items.length} รายการ) เข้าตะกร้าขายแล้ว`,
          `ດຶງໃບສະເໜີລາຄາ ${q.quoteNumber} ເຂົ້າກະຕ່າຂາຍແລ້ວ`,
          `Loaded quotation ${q.quoteNumber} (${q.items.length} lines) into POS cart`
        ),
        'success'
      );
    },
    [
      bootstrap.profile,
      currencyCode,
      onToast,
      pick,
      setCart,
      setConstructionDraft,
      setDiscountInput,
      setDiscountMode,
      setTaxMode,
    ]
  );

  useEffect(() => {
    if (!pendingQuotationToLoad) return;
    const q = pendingQuotationToLoad;
    onClearPendingQuotation?.();
    if (activeHeldBillMeta || cart.length > 0) {
      setConfirmAction({
        title: pick(
          `แทนที่ตะกร้าปัจจุบันด้วยใบเสนอราคา ${q.quoteNumber}?`,
          `ແທນທີ່ກະຕ່າປັດຈຸບັນດ້ວຍໃບສະເໜີລາຄາ ${q.quoteNumber}?`,
          `Replace current cart with quotation ${q.quoteNumber}?`
        ),
        description: activeHeldBillMeta
          ? pick(
              `บิลพัก "${activeHeldBillMeta.referenceLabel}" จะถูกวางกลับเข้าคิวอย่างปลอดภัยก่อนโหลดใบเสนอราคา`,
              `ບິນພັກ "${activeHeldBillMeta.referenceLabel}" ຈະຖືກວາງກັບຄືນຄິວຢ່າງປອດໄພກ່ອນໂຫຼດໃບສະເໜີລາຄາ`,
              `Held bill "${activeHeldBillMeta.referenceLabel}" will be returned safely to the held queue first.`
            )
          : `${cartSummary.totalItemUnitsCount} ${t('pos.itemsUnit')} (${money(cartSummary.totalSatang)})`,
        confirmLabel: pick('โหลดใบเสนอราคาเข้า POS', 'ໂຫຼດໃບສະເໜີລາຄາເຂົ້າ POS', 'Load Quotation'),
        tone: 'primary',
        onConfirm: async () => {
          if (activeHeldBillMeta) {
            await parkActiveHeldBillBackToQueue(activeHeldBillMeta);
            setActiveHeldBillMeta(null);
            setQueueOrTableLabel('');
          }
          applyQuotationToPosCart(q);
        },
      });
      return;
    }
    applyQuotationToPosCart(q);
  }, [
    activeHeldBillMeta,
    applyQuotationToPosCart,
    cart.length,
    cartSummary.totalItemUnitsCount,
    cartSummary.totalSatang,
    money,
    onClearPendingQuotation,
    parkActiveHeldBillBackToQueue,
    pendingQuotationToLoad,
    pick,
    setActiveHeldBillMeta,
    setQueueOrTableLabel,
    t,
  ]);

  const handleReleaseActiveHeldBill = useCallback(async () => {
    if (!activeHeldBillMeta || holdRecallInFlightRef.current) return;
    holdRecallInFlightRef.current = true;
    try {
      await parkActiveHeldBillBackToQueue(activeHeldBillMeta);
      setActiveHeldBillMeta(null);
      setCart([]);
      setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
      setQueueOrTableLabel('');
      setDiscountInput('0');
      void onRefreshState();
      onToast(
        pick(
          `วางบิล "${activeHeldBillMeta.referenceLabel}" กลับเข้าคิวบิลพักเรียบร้อย (ข้อมูลครบถ้วน)`,
          `ວາງບິນ "${activeHeldBillMeta.referenceLabel}" ກັບຄືນຄິວບິນພັກແລ້ວ`,
          `Returned "${activeHeldBillMeta.referenceLabel}" back to held bills safely`
        ),
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();
      if (/^HTTP\s+409\b/.test(msg) || msg.includes('บิลพัก') || msg.includes('ບິນພັກ') || lowerMsg.includes('held bill') || lowerMsg.includes('held-bill')) {
        void refreshServerHeldBills();
      }
      if (/^HTTP\s+409\b/.test(msg) || lowerMsg.includes('inactive or deleted')) {
        void onRefreshState();
      }
      onToast(msg, 'error');
    } finally {
      holdRecallInFlightRef.current = false;
    }
  }, [activeHeldBillMeta, onRefreshState, onToast, parkActiveHeldBillBackToQueue, pick, refreshServerHeldBills, setActiveHeldBillMeta, setCart, setDiscountInput, setQueueOrTableLabel]);

  const handleSyncUpdatedHeldBillFromServer = useCallback(() => {
    if (!activeHeldBillMeta || !latestActiveHeldBill) return;
    const { reconciledCart, warnings } = reconcileCartFromHeldBill(latestActiveHeldBill);
    setCart(mergeReconciledCartWithLocalAdditions(reconciledCart, cart));
    setActiveHeldBillMeta({
      ...activeHeldBillMeta,
      version: Number(latestActiveHeldBill.version ?? activeHeldBillMeta.version + 1),
    });
    onToast(
      warnings.length > 0
        ? pick(
          `อัปเดตรายการล่าสุดของ "${latestActiveHeldBill.referenceLabel}" แล้ว (${warnings.join(' · ')})`,
          `ອັບເດດລາຍການຫຼ້າສຸດຂອງ "${latestActiveHeldBill.referenceLabel}" ແລ້ວ (${warnings.join(' · ')})`,
          `Synced latest items for "${latestActiveHeldBill.referenceLabel}" (${warnings.join(' · ')})`
        )
        : pick(
          `อัปเดตรายการสั่งเพิ่มล่าสุดของ "${latestActiveHeldBill.referenceLabel}" เข้ารวมในบิลแล้ว`,
          `ອັບເດດລາຍການສັ່ງເພີ່ມຫຼ້າສຸດຂອງ "${latestActiveHeldBill.referenceLabel}" ເຂົ້າລວມໃນບິນແລ້ວ`,
          `Synced latest add-on items for "${latestActiveHeldBill.referenceLabel}" into the bill`
        ),
      'success'
    );
  }, [activeHeldBillMeta, cart, latestActiveHeldBill, onToast, pick, reconcileCartFromHeldBill, setActiveHeldBillMeta, setCart]);

  const handleOpenVoidHeldBillModal = useCallback(
    (held: HeldBillRecordDto) => {
      const voidHeldSuffix =
        bootstrap.profile === 'RETAIL'
          ? pick(
              'ยกเลิกบิลพักทั้งหมดในคิว',
              'ຍົກເລີກບິນພັກທັງໝົດໃນຄິວ',
              'Void full held bill'
            )
          : bootstrap.profile === 'CONSTRUCTION'
            ? pick(
                'ยกเลิกบิลพักและใบจัดวัสดุลานที่เชื่อมอยู่',
                'ຍົກເລີກບິນພັກ ແລະ ໃບຈັດວັດສະດຸລານທີ່ເຊື່ອມຢູ່',
                'Void held bill & cancel linked yard picking tickets'
              )
            : pick(
                'ยกเลิกบิลพักทั้งหมดและตั๋วครัวที่เชื่อมอยู่',
                'ຍົກເລີກບິນພັກທັງໝົດ ແລະ ປີ້ຄົວທີ່ເຊື່ອມຢູ່',
                'Void full held bill & cancel linked kitchen tickets'
              );
      setVoidAuthContext({
        summary: {
          mode: 'HELD_BILL_VOID',
          salesOrderId: held.id,
          receiptNumber: held.referenceLabel,
          abbTaxInvoiceNo: null,
          totalSatang: held.totalSatang,
          subtitle: `${held.cart.length} ${t('pos.itemsUnit')} (${money(held.totalSatang)}) · ${voidHeldSuffix}`,
        },
        onConfirmVoid: async (params) => {
          const res = await posTransport.voidHeldBill({
            outletId,
            id: held.id,
            actorUserId: params.voidedByUserId,
            voidReason: params.voidReason,
            ...(params.overrideToken ? { overrideToken: params.overrideToken } : {}),
          });
          setHeldBills(res.heldBills);
          if (activeHeldBillMeta?.id === held.id) {
            setActiveHeldBillMeta(null);
            setCart([]);
            setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
            setQueueOrTableLabel('');
            setDiscountInput('0');
          }
          await onRefreshState();
          const cancelledTicketsSuffix =
            res.cancelledKdsOrderIds.length > 0
              ? bootstrap.profile === 'CONSTRUCTION'
                ? pick(
                    ` (ยกเลิกใบจัดลานวัสดุ ${res.cancelledKdsOrderIds.length} ใบ)`,
                    ` (ຍົກເລີກໃບຈັດລານວັດສະດຸ ${res.cancelledKdsOrderIds.length} ໃບ)`,
                    ` (${res.cancelledKdsOrderIds.length} yard ticket(s) cancelled)`
                  )
                : pick(
                    ` (ยกเลิกตั๋วครัว ${res.cancelledKdsOrderIds.length} ใบ)`,
                    ` (ຍົກເລີກປີ້ຄົວ ${res.cancelledKdsOrderIds.length} ໃບ)`,
                    ` (${res.cancelledKdsOrderIds.length} KDS ticket(s) cancelled)`
                  )
              : '';
          onToast(
            `${pick(
              `ยกเลิกบิลพัก "${held.referenceLabel}" และบันทึก Audit Log เรียบร้อย`,
              `ຍົກເລີກບິນພັກ "${held.referenceLabel}" ແລະ ບັນທຶກ Audit Log ແລ້ວ`,
              `Voided held bill "${held.referenceLabel}" and recorded to Audit Log`
            )}${cancelledTicketsSuffix}`,
            'warn'
          );
        },
      });
    },
    [activeHeldBillMeta?.id, bootstrap.profile, money, onRefreshState, onToast, outletId, pick, setActiveHeldBillMeta, setCart, setDiscountInput, setQueueOrTableLabel, t]
  );

  const handleRequestReduceOrRemoveCartLine = useCallback(
    (line: CartItem, nextQuantityMilli: number) => {
      const clampedNext = Math.max(0, nextQuantityMilli);
      const nextBaseQtyMilli = line.uomPackId
        ? clampedNext > 0
          ? convertSoldPackToBaseMilli(
              clampedNext,
              line.conversionFactorMilli && line.conversionFactorMilli > 0
                ? line.conversionFactorMilli
                : Number(SCALE_MILLI)
            )
          : 0
        : clampedNext;
      const minLocked = getLineLockedMinMilli(line);
      if (minLocked <= 0 || nextBaseQtyMilli >= minLocked) {
        setCart((prev) => applyManualQtyToCartLines(prev, line, clampedNext, getLineLockedMinMilli));
        return;
      }

      const displayUom = line.uomPackId ? (line.soldUomName || line.unitName) : line.unitName;
      const curDisplayQty = line.uomPackId ? (line.soldQtyMilli ?? Number(SCALE_MILLI)) : line.quantityMilli;
      const curQtyLabel = line.isWeightedScale || curDisplayQty % 1000 !== 0
        ? formatMilliUnitsToQtyString(curDisplayQty, displayUom)
        : `${Math.round(curDisplayQty / 1000)} ${displayUom}`;
      const nextQtyLabel =
        clampedNext <= 0
          ? pick('ลบออกจากบิล', 'ລຶບອອກຈາກບິນ', 'Remove from bill')
          : line.isWeightedScale || clampedNext % 1000 !== 0
            ? formatMilliUnitsToQtyString(clampedNext, displayUom)
            : `${Math.round(clampedNext / 1000)} ${displayUom}`;

      setVoidAuthContext({
        summary: {
          mode: 'HELD_BILL_ITEM_VOID',
          salesOrderId: activeHeldBillMeta?.id ?? line.cartKey,
          receiptNumber: activeHeldBillMeta?.referenceLabel || queueOrTableLabel.trim() || line.itemName,
          abbTaxInvoiceNo: null,
          totalSatang: cartSummary.totalSatang,
          subtitle: `${line.itemName}: ${curQtyLabel} -> ${nextQtyLabel}${
            line.kdsDispatched && bootstrap.featureFlags.enableKitchenDisplaySystem
              ? bootstrap.profile === 'CONSTRUCTION'
                ? pick(' (ส่งลานจัดวัสดุแล้ว)', ' (ສົ່ງລານຈັດວັດສະດຸແລ້ວ)', ' (Dispatched to Yard)')
                : pick(' (ส่งเข้าครัว KDS แล้ว)', ' (ສົ່ງເຂົ້າຄົວ KDS ແລ້ວ)', ' (Dispatched to KDS)')
              : pick(' (รายการบิลพัก)', ' (ລາຍການບິນພັກ)', ' (Held bill item)')
          }`,
        },
        onConfirmVoid: async (params) => {
          if (activeHeldBillMeta) {
            const res = await posTransport.voidHeldBillItem({
              outletId,
              id: activeHeldBillMeta.id,
              expectedVersion: activeHeldBillMeta.version,
              targetCartKey: line.cartKey,
              nextQuantityMilli: nextBaseQtyMilli,
              voidReason: params.voidReason,
              voidedByUserId: params.voidedByUserId,
              ...(params.overrideToken ? { overrideToken: params.overrideToken } : {}),
            });
            setHeldBills(res.heldBills);
            if (res.billVoidedCompletely || !res.heldBill) {
              setActiveHeldBillMeta(null);
              setCart([]);
              setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
              setQueueOrTableLabel('');
              setDiscountInput('0');
              await onRefreshState();
              onToast(
                pick(
                  `ยกเลิกรายการสุดท้ายของบิล "${activeHeldBillMeta.referenceLabel}" และปิดบิลพักพร้อม Audit Log แล้ว`,
                  `ຍົກເລີກລາຍການສຸດທ້າຍຂອງບິນ "${activeHeldBillMeta.referenceLabel}" ແລະ ປິດບິນພັກພ້ອມ Audit Log ແລ້ວ`,
                  `Voided last item of "${activeHeldBillMeta.referenceLabel}" and closed held bill (logged to Audit Log)`
                ),
                'warn'
              );
            } else {
              const { reconciledCart } = reconcileCartFromHeldBill(res.heldBill);
              setCart((prevCart) => mergeReconciledCartWithLocalAdditions(reconciledCart, prevCart));
              setActiveHeldBillMeta({
                ...activeHeldBillMeta,
                version: Number(res.heldBill.version ?? activeHeldBillMeta.version + 1),
              });
              await onRefreshState();
              onToast(
                pick(
                  `อนุมัติลด/ลบ "${line.itemName}" และบันทึกลง Audit Log แล้ว`,
                  `ອະນຸມັດຫຼຸດ/ລຶບ "${line.itemName}" ແລະ ບັນທຶກລົງ Audit Log ແລ້ວ`,
                  `Authorized reduction/removal of "${line.itemName}" (logged to Audit Log)`
                ),
                'warn'
              );
            }
            return;
          }

          if (clampedNext <= 0) {
            setCart((prev) => prev.filter((c) => c.cartKey !== line.cartKey));
          } else {
            setCart((prev) =>
              prev.map((c) => (c.cartKey === line.cartKey ? withManualCartLineQty(c, clampedNext) : c))
            );
          }
          onToast(
            pick(
              `อนุมัติปรับแก้ "${line.itemName}" เรียบร้อย`,
              `ອະນຸມັດປັບແກ້ "${line.itemName}" ສຳເລັດ`,
              `Authorized adjustment for "${line.itemName}"`
            ),
            'warn'
          );
        },
      });
    },
    [
      activeHeldBillMeta,
      cart,
      cartSummary.totalSatang,
      getLineLockedMinMilli,
      onRefreshState,
      onToast,
      outletId,
      pick,
      queueOrTableLabel,
      reconcileCartFromHeldBill,
      setActiveHeldBillMeta,
      setCart,
      setDiscountInput,
      setQueueOrTableLabel,
    ]
  );

  const handleHoldCurrentBill = useCallback(async () => {
    if (holdRecallInFlightRef.current) return;
    if (cart.length === 0) {
      if (heldBills.length > 0) {
        setPosSubView('HELD_BILLS');
      } else {
        onToast(
          pick(
            'ยังไม่มีรายการในบิลสำหรับพักบิล',
            'ຍັງບໍ່ມີລາຍການໃນບິນສຳລັບພັກບິນ',
            'No items in cart to hold'
          ),
          'warn'
        );
      }
      return;
    }
    holdRecallInFlightRef.current = true;
    const isExistingHeld = activeHeldBillMeta !== null;
    const refLabel =
      queueOrTableLabel.trim() ||
      activeHeldBillMeta?.referenceLabel ||
      `${pick('คิวพัก', 'ຄິວພັກ', 'Hold')} #${String(heldBills.length + 1).padStart(2, '0')}`;
    const recordId =
      activeHeldBillMeta?.id ?? `HOLD-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const lockedCart: HeldBillCartLineDto[] = toPersistedHeldBillCart(cart).map((c) => ({
      ...c,
      heldLineLocked: true,
      lockedMinQtyMilli: Math.max(c.lockedMinQtyMilli ?? 0, c.quantityMilli),
      heldBillOriginId: recordId,
    }));
    const existingServer = isExistingHeld
      ? heldBills.find((b) => b.id === activeHeldBillMeta.id)
      : undefined;
    const record: HeldBillRecordDto = {
      id: recordId,
      outletId,
      referenceLabel: refLabel,
      orderType,
      taxMode,
      discountMode,
      discountInput,
      cart: lockedCart,
      totalSatang: cartSummary.totalSatang,
      heldByName: existingServer?.heldByName ?? currentUser.displayName,
      heldAtIso: existingServer?.heldAtIso ?? new Date().toISOString(),
    };
    try {
      const saved = await posTransport.saveHeldBill({
        outletId,
        actorUserId: currentUser.id,
        ...(activeHeldBillMeta?.claimToken ? { claimToken: activeHeldBillMeta.claimToken } : {}),
        bill: record,
      });
      setHeldBills(saved.heldBills);
      setActiveHeldBillMeta(null);
      setCart([]);
      setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
      setQueueOrTableLabel('');
      setDiscountInput('0');
      void onRefreshState();
      onToast(
        isExistingHeld
          ? pick(
            `บันทึกอัปเดตบิลพัก "${refLabel}" กลับเข้าคิวแล้ว (ข้อมูลถูกล็อกป้องกันการลบ)`,
            `ບັນທຶກອັບເດດບິນພັກ "${refLabel}" ກັບເຂົ້າຄິວແລ້ວ (ຂໍ້ມູນຖືກລັອກປ້ອງກັນການລຶບ)`,
            `Updated held bill "${refLabel}" and returned to queue (lines locked)`
          )
          : pick(
            `พักบิล "${refLabel}" ลงเซิร์ฟเวอร์เรียบร้อยแล้ว (เรียกข้ามเครื่องได้ · F8)`,
            `ພັກບິນ "${refLabel}" ລົງເຊີບເວີສຳເລັດແລ້ວ (ເອີ້ນຂ້າມເຄື່ອງໄດ້ · F8)`,
            `Held bill "${refLabel}" synced to server (F8)`
          ),
        'success'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();
      if (/^HTTP\s+409\b/.test(msg) || msg.includes('บิลพัก') || msg.includes('ບິນພັກ') || lowerMsg.includes('held bill') || lowerMsg.includes('held-bill')) {
        void refreshServerHeldBills();
      }
      if (/^HTTP\s+409\b/.test(msg) || lowerMsg.includes('inactive or deleted')) {
        void onRefreshState();
      }
      onToast(msg, 'error');
    } finally {
      holdRecallInFlightRef.current = false;
    }
  }, [
    activeHeldBillMeta,
    cart,
    cartSummary.totalSatang,
    currentUser.displayName,
    currentUser.id,
    discountInput,
    discountMode,
    heldBills,
    onRefreshState,
    onToast,
    orderType,
    outletId,
    pick,
    queueOrTableLabel,
    refreshServerHeldBills,
    setActiveHeldBillMeta,
    setCart,
    setDiscountInput,
    setQueueOrTableLabel,
    taxMode,
  ]);

  const executeRecallHeldBill = async (
    held: HeldBillRecordDto,
    forceTakeover = false
  ) => {
    if (holdRecallInFlightRef.current) return;
    holdRecallInFlightRef.current = true;
    const claimToken =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `CLAIM-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    try {
      if (activeHeldBillMeta && activeHeldBillMeta.id !== held.id) {
        await parkActiveHeldBillBackToQueue(activeHeldBillMeta);
      }
      const claimed = await posTransport.claimHeldBill({
        outletId,
        id: held.id,
        claimToken,
        claimedByUserId: currentUser.id,
        claimedByName: currentUser.displayName,
        forceTakeover,
      });
      const targetHeld = claimed.heldBill;
      const { reconciledCart, warnings } = reconcileCartFromHeldBill(targetHeld);
      if (reconciledCart.length === 0) {
        await posTransport
          .releaseHeldBillClaim({ outletId, id: targetHeld.id, claimToken })
          .catch(() => { });
        onToast(
          pick(
            `ไม่สามารถเรียกบิล "${targetHeld.referenceLabel}" ได้ เนื่องจากสินค้าทั้งหมดถูกลบหรือพักการขายไปแล้ว`,
            `ບໍ່ສາມາດເອີ້ນບິນ "${targetHeld.referenceLabel}" ໄດ້ ເນື່ອງຈາກສິນຄ້າທັງໝົດຖືກລຶບ ຫຼື ພັກຂາຍແລ້ວ`,
            `Cannot recall bill "${targetHeld.referenceLabel}" because all items were deleted or paused.`
          ),
          'warn'
        );
        return;
      }

      setHeldBills(claimed.heldBills);
      setActiveHeldBillMeta({
        id: targetHeld.id,
        referenceLabel: targetHeld.referenceLabel,
        version: Number(targetHeld.version ?? 1),
        claimToken,
      });
      setCart(reconciledCart);
      const safeOrderType = allowedOrderTypes.some((o) => o.value === targetHeld.orderType)
        ? targetHeld.orderType
        : (allowedOrderTypes[0]?.value ?? 'RETAIL');
      setOrderType(safeOrderType);
      setTaxMode(targetHeld.taxMode);
      if (targetHeld.discountMode) setDiscountMode(targetHeld.discountMode);
      setDiscountInput(targetHeld.discountInput ?? '0');
      setQueueOrTableLabel(targetHeld.referenceLabel);
      setPosSubView(
        bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION'
          ? 'SCAN_LEDGER'
          : 'STUDIO_CARDS'
      );
      void onRefreshState();
      if (warnings.length > 0) {
        onToast(
          pick(
            `เรียกบิล "${targetHeld.referenceLabel}" แล้ว (${warnings.join(' · ')})`,
            `ເອີ້ນບິນ "${targetHeld.referenceLabel}" ແລ້ວ (${warnings.join(' · ')})`,
            `Recalled "${targetHeld.referenceLabel}" (${warnings.join(' · ')})`
          ),
          'warn'
        );
      } else {
        onToast(
          pick(
            `เรียกบิล "${targetHeld.referenceLabel}" มาคิดเงินแล้ว (บิลพักยังคงอยู่จนกว่าจะชำระเงินสำเร็จ)`,
            `ເອີ້ນບິນ "${targetHeld.referenceLabel}" ມາຄິດເງິນແລ້ວ (ບິນພັກຍັງຄົງຢູ່ຈົນກວ່າຈະຊຳລະສຳເລັດ)`,
            `Recalled "${targetHeld.referenceLabel}" for checkout (held bill remains protected until paid)`
          ),
          'success'
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      void refreshServerHeldBills();
      if (!forceTakeover && /^HTTP\s+409\b/.test(msg)) {
        setConfirmAction({
          title: pick(
            `บิลพัก "${held.referenceLabel}" กำลังค้างสถานะเรียกคิดเงิน`,
            `ບິນພັກ "${held.referenceLabel}" ກຳລັງຄ້າງສະຖານະເອີ້ນຄິດເງິນ`,
            `Held bill "${held.referenceLabel}" is currently claimed`
          ),
          description: `${msg} · ${pick(
            'หากเครื่องเดิมรีเฟรชหรือปิดหน้าจอก่อนชำระเงิน กดยืนยันเพื่อเรียกบิลมาคิดเงินต่อ (Takeover)',
            'ຖ້າເຄື່ອງເດີມໂຫຼດໜ້າໃໝ່ ຫຼື ປິດກ່ອນຊຳລະ ກົດຢືນຢັນເພື່ອດຶງບິນມາຄິດເງິນຕໍ່ (Takeover)',
            'If the previous terminal refreshed or closed before checkout, confirm to take over the bill.'
          )}`,
          confirmLabel: pick('เรียกคิดเงินต่อ (Takeover)', 'ດຶງບິນມາຄິດເງິນຕໍ່ (Takeover)', 'Force Takeover'),
          tone: 'primary',
          onConfirm: async () => {
            await executeRecallHeldBill(held, true);
          },
        });
      } else {
        onToast(msg, 'error');
      }
    } finally {
      holdRecallInFlightRef.current = false;
    }
  };

  const handleRecallHeldBill = async (held: HeldBillRecordDto) => {
    if (holdRecallInFlightRef.current) return;

    const { reconciledCart } = reconcileCartFromHeldBill(held);
    if (reconciledCart.length === 0) {
      onToast(
        pick(
          `ไม่สามารถเรียกบิล "${held.referenceLabel}" ได้ เนื่องจากสินค้าทั้งหมดถูกลบหรือพักการขายไปแล้ว`,
          `ບໍ່ສາມາດເອີ້ນບິນ "${held.referenceLabel}" ໄດ້ ເນື່ອງຈາກສິນຄ້າທັງໝົດຖືກລຶບ ຫຼື ພັກຂາຍແລ້ວ`,
          `Cannot recall bill "${held.referenceLabel}" because all items were deleted or paused.`
        ),
        'warn'
      );
      return;
    }

    if (activeHeldBillMeta?.id === held.id) {
      await executeRecallHeldBill(held, true);
      return;
    }

    if (activeHeldBillMeta && cart.length > 0) {
      setConfirmAction({
        title: pick(
          `สลับจากบิลพัก "${activeHeldBillMeta.referenceLabel}" ไปยัง "${held.referenceLabel}"?`,
          `ປ່ຽນຈາກບິນພັກ "${activeHeldBillMeta.referenceLabel}" ໄປຫາ "${held.referenceLabel}"?`,
          `Switch from held bill "${activeHeldBillMeta.referenceLabel}" to "${held.referenceLabel}"?`
        ),
        description: pick(
          `ระบบจะเก็บบิล "${activeHeldBillMeta.referenceLabel}" ไว้ในคิวบิลพักอย่างปลอดภัย (ไม่ถูกลบทิ้ง)`,
          `ລະບົບຈະເກັບບິນ "${activeHeldBillMeta.referenceLabel}" ໄວ້ໃນຄິວບິນພັກຢ່າງປອດໄພ`,
          `"${activeHeldBillMeta.referenceLabel}" will be safely kept in held bills.`
        ),
        confirmLabel: pick('สลับและเก็บยอดเดิมไว้', 'ປ່ຽນ ແລະ ເກັບຍອດເດີມໄວ້', 'Switch & Keep Current'),
        tone: 'primary',
        onConfirm: async () => {
          await executeRecallHeldBill(held, false);
        },
      });
      return;
    }

    if (cart.length > 0) {
      if (hasLockedHeldLines) {
        onToast(
          bootstrap.profile === 'RETAIL'
            ? pick(
                'มีรายการบิลพักที่ล็อกอยู่ในตะกร้า กรุณาพักบิลหรือขอ PIN ก่อนสลับบิล',
                'ມີລາຍການບິນພັກທີ່ລັອກຢູ່ໃນກະຕ່າ ກະລຸນາພັກບິນ ຫຼື ຂໍ PIN ກ່ອນປ່ຽນບິນ',
                'Cart contains locked held-bill items — hold or authorize with PIN before switching'
              )
            : bootstrap.profile === 'CONSTRUCTION'
              ? pick(
                  'มีรายการที่ส่งลานจัดวัสดุ/ล็อกอยู่ในตะกร้า กรุณาพักบิลหรือขอ PIN ก่อนสลับบิล',
                  'ມີລາຍການທີ່ສົ່ງລານຈັດວັດສະດຸ/ລັອກຢູ່ໃນກະຕ່າ ກະລຸນາພັກບິນ ຫຼື ຂໍ PIN ກ່ອນປ່ຽນບິນ',
                  'Cart contains locked/yard-dispatched items — hold or authorize with PIN before switching'
                )
              : pick(
                  'มีรายการที่ส่งครัว/ล็อกอยู่ในตะกร้า กรุณาพักบิลหรือขอ PIN ก่อนสลับบิล',
                  'ມີລາຍການທີ່ສົ່ງຄົວ/ລັອກຢູ່ໃນກະຕ່າ ກະລຸນາພັກບິນ ຫຼື ຂໍ PIN ກ່ອນປ່ຽນບິນ',
                  'Cart contains locked/kitchen-dispatched items — hold or authorize with PIN before switching'
                ),
          'warn'
        );
        return;
      }
      setConfirmAction({
        title: `${pick('แทนที่บิลปัจจุบันด้วย', 'ແທນທີ່ບິນປັດຈຸບັນດ້ວຍ', 'Replace current bill with')} "${held.referenceLabel}"?`,
        description: `${cartSummary.totalItemUnitsCount} ${t('pos.itemsUnit')} (${money(cartSummary.totalSatang)})`,
        confirmLabel: t('common.confirm'),
        tone: 'primary',
        onConfirm: async () => {
          await executeRecallHeldBill(held, false);
        },
      });
      return;
    }

    await executeRecallHeldBill(held, false);
  };

  const splitCashSatang = useMemo(() => {
    try {
      const parsed = parseMoney(splitCashBahtInput || '0');
      return Math.max(0, Math.min(cartSummary.payableNowSatang, parsed));
    } catch {
      return 0;
    }
  }, [cartSummary.payableNowSatang, parseMoney, splitCashBahtInput]);

  const splitRemainingSatang = Math.max(0, cartSummary.payableNowSatang - splitCashSatang);

  const splitCashTenderedSatang = useMemo(() => {
    const trimmed = splitCashTenderedBahtInput.trim();
    if (!trimmed) return splitCashSatang;
    try {
      return parseMoney(trimmed);
    } catch {
      return 0;
    }
  }, [parseMoney, splitCashSatang, splitCashTenderedBahtInput]);

  const splitCashChangeSatang = Math.max(0, splitCashTenderedSatang - splitCashSatang);

  const clearPromptPayQrState = useCallback(() => {
    qrReqSeqRef.current += 1;
    slipVerifySeqRef.current += 1;
    lastQrSigRef.current = '';
    setQrDataUrl(null);
    setQrPayloadText('');
    setQrCrcHex('');
  }, []);

  const loadPromptPayQr = useCallback(
    async (overrideAmountSatang?: number) => {
      const effectiveTargetSatang = overrideAmountSatang ?? cartSummary.payableNowSatang;
      if (cart.length === 0 || effectiveTargetSatang <= 0) {
        clearPromptPayQrState();
        return;
      }
      const reqSeq = ++qrReqSeqRef.current;
      const qrSig = `${outletId}|${taxMode}|${cartSummary.discountSatang}|${cartSummary.payableNowSatang}|${effectiveTargetSatang}`;
      lastQrSigRef.current = qrSig;
      setQrDataUrl(null);
      setQrPayloadText('');
      setQrCrcHex('');
      try {
        const cMeta =
          bootstrap.profile === 'CONSTRUCTION'
            ? buildCheckoutConstructionMetaFromDraft(constructionDraft, currencyCode)
            : undefined;
        const qr = await posTransport.generatePromptPayQr({
          outletId,
          taxMode,
          discountSatang: cartSummary.discountSatang,
          ...(overrideAmountSatang !== undefined ? { overrideAmountSatang } : {}),
          ...(cMeta ? { constructionMeta: cMeta } : {}),
          lines: cart.map((l) => ({
            variantId: l.variantId,
            quantityMilli: l.quantityMilli,
            unitPriceSatang: l.unitPriceSatang,
            selectedModifierIds: l.selectedModifierIds,
            ...(l.overrideLineTotalSatang !== undefined
              ? { overrideLineTotalSatang: l.overrideLineTotalSatang }
              : {}),
            ...(l.uomPackId !== undefined ? { uomPackId: l.uomPackId } : {}),
            ...(l.soldQtyMilli !== undefined ? { soldQtyMilli: l.soldQtyMilli } : {}),
            ...(l.soldUnitPriceSatang !== undefined
              ? { soldUnitPriceSatang: l.soldUnitPriceSatang }
              : {}),
            ...(l.cuttingFeeSatang !== undefined ? { cuttingFeeSatang: l.cuttingFeeSatang } : {}),
          })),
        });
        if (reqSeq !== qrReqSeqRef.current) return;
        const url = await QRCode.toDataURL(qr.payload, {
          width: 224,
          margin: 1,
          color: { dark: '#202124', light: '#ffffff' },
        });
        if (reqSeq !== qrReqSeqRef.current) return;
        setQrPayloadText(qr.payload);
        setQrCrcHex(qr.crcHex);
        setQrDataUrl(url);
      } catch (err) {
        if (reqSeq !== qrReqSeqRef.current) return;
        lastQrSigRef.current = '';
        setQrDataUrl(null);
        setQrPayloadText('');
        setQrCrcHex('');
        onToast(err instanceof Error ? err.message : String(err), 'error');
      }
    },
    [
      bootstrap.profile,
      cart,
      cartSummary.discountSatang,
      cartSummary.payableNowSatang,
      clearPromptPayQrState,
      constructionDraft,
      currencyCode,
      onToast,
      outletId,
      taxMode,
    ]
  );

  // Reset stale slip verification & QR whenever payable total or split remainder changes while Checkout modal is open
  useEffect(() => {
    const prev = prevModalAmountsRef.current;
    if (
      checkoutModalOpen &&
      prev.open &&
      (prev.total !== cartSummary.payableNowSatang || prev.splitRem !== splitRemainingSatang)
    ) {
      setSlipVerificationModal(null);
      clearPromptPayQrState();
    }
    prevModalAmountsRef.current = {
      open: checkoutModalOpen,
      total: cartSummary.payableNowSatang,
      splitRem: splitRemainingSatang,
    };
  }, [cartSummary.payableNowSatang, checkoutModalOpen, clearPromptPayQrState, splitRemainingSatang]);

  // Debounced (250ms) auto-regeneration of Split PromptPay QR when cash split amount changes
  useEffect(() => {
    if (
      !checkoutModalOpen ||
      paymentTab !== 'SPLIT' ||
      splitSecondMethod !== 'PROMPTPAY_QR' ||
      splitRemainingSatang <= 0 ||
      cartSummary.payableNowSatang <= 0
    ) {
      return;
    }
    const targetSig = `${outletId}|${taxMode}|${cartSummary.discountSatang}|${cartSummary.payableNowSatang}|${splitRemainingSatang}`;
    if (lastQrSigRef.current === targetSig) {
      return;
    }
    const timer = window.setTimeout(() => {
      void loadPromptPayQr(splitRemainingSatang);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [
    cartSummary.discountSatang,
    cartSummary.payableNowSatang,
    checkoutModalOpen,
    loadPromptPayQr,
    outletId,
    paymentTab,
    splitRemainingSatang,
    splitSecondMethod,
    taxMode,
  ]);

  const dispatch203DpiThaiCanvasPrint = useCallback(
    async (input: {
      salesOrderId?: string | undefined;
      receiptNumber: string;
      abbTaxInvoiceNo: string;
      createdAtIso: string;
      cashierName: string;
      taxMode?: TaxMode | undefined;
      lines: Array<{
        itemName: string;
        qtyText: string;
        totalText: string;
        modifiersText?: string | undefined;
      }>;
      subtotalSatang: number;
      discountSatang: number;
      cashRoundingDiscountSatang?: number | undefined;
      netBeforeTaxSatang: number;
      taxSatang: number;
      totalSatang: number;
      paymentSummaryLines: string[];
      paperWidthMm?: 80 | 58;
      kickCashDrawer: boolean;
    }) => {
      const widthMm = input.paperWidthMm ?? printPaperWidthMm;
      await ensureThermalFontsReady();
      const raster = renderThaiReceiptTo203DpiCanvasRaster({
        paperWidthMm: widthMm,
        countryCode,
        receiptLocale,
        vatRatePercentLabel,
        storeName: bootstrap.storeSettings.storeName,
        storeAddress: fiscal.storeAddress,
        taxId: bootstrap.storeSettings.taxId,
        branchCode: bootstrap.storeSettings.branchCode,
        posRegNo: bootstrap.storeSettings.rdPosRegNo,
        receiptNumber: input.receiptNumber,
        abbTaxInvoiceNo: input.abbTaxInvoiceNo,
        createdAtText: dateTime(input.createdAtIso),
        cashierName: input.cashierName,
        taxMode: input.taxMode ?? taxMode,
        lines: input.lines,
        subtotalText: money(input.subtotalSatang),
        discountSatang: input.discountSatang,
        discountText: money(input.discountSatang),
        ...(input.cashRoundingDiscountSatang && input.cashRoundingDiscountSatang > 0
          ? { cashRoundingDiscountText: money(input.cashRoundingDiscountSatang) }
          : {}),
        netBeforeTaxText: money(input.netBeforeTaxSatang),
        vatText: money(input.taxSatang),
        grandTotalText: money(input.totalSatang),
        paymentSummaryLines: input.paymentSummaryLines,
      });

      const hwRes = await posTransport.printCanvasRaster({
        packedBitmapBase64: raster.packedBitmapBase64,
        widthPx: raster.widthPx,
        heightPx: raster.heightPx,
        kickCashDrawer: input.kickCashDrawer,
        ...(input.salesOrderId ? { salesOrderId: input.salesOrderId } : {}),
        receiptNumber: input.receiptNumber,
      });

      setCanvasRasterStats({
        widthPx: raster.widthPx,
        heightPx: raster.heightPx,
        transportMode: hwRes.hardwareOutcome.transportMode,
        bytesSent: hwRes.hardwareOutcome.bytesWritten,
      });

      return { raster, hwRes };
    },
    [
      bootstrap.storeSettings.branchCode,
      bootstrap.storeSettings.rdPosRegNo,
      bootstrap.storeSettings.storeName,
      bootstrap.storeSettings.taxId,
      countryCode,
      dateTime,
      fiscal.storeAddress,
      money,
      printPaperWidthMm,
      receiptLocale,
      taxMode,
      vatRatePercentLabel,
    ]
  );

  const getUnavailableCartWarning = useCallback((): string | null => {
    const unavailableItem = cart.find((l) => Boolean(l.unavailableReason));
    if (!unavailableItem) return null;
    if (!bootstrap.featureFlags.enableRoleBasedModifiers) {
      return pick(
        `รายการ "${unavailableItem.itemName}" ถูกพักขายหรือถูกลบแล้ว กรุณากดปุ่มแม่กุญแจรายบรรทัดเพื่อขอ PIN ผู้จัดการยกเลิกก่อนชำระเงิน`,
        `ລາຍການ "${unavailableItem.itemName}" ຖືກພັກຂາຍ ຫຼື ຖືກລຶບແລ້ວ ກະລຸນາກົດປຸ່ມກະແຈແຕ່ລະແຖວເພື່ອຂໍ PIN ຜູ້ຈັດການຍົກເລີກກ່ອນຊຳລະ`,
        `Item "${unavailableItem.itemName}" is paused or deleted — please void it with Manager PIN before checkout`
      );
    }
    return pick(
      `รายการ "${unavailableItem.itemName}" ถูกพักขายหรือลบตัวเลือกเสริมแล้ว กรุณากดปุ่มแม่กุญแจรายบรรทัดเพื่อขอ PIN ผู้จัดการยกเลิกก่อนชำระเงิน`,
      `ລາຍການ "${unavailableItem.itemName}" ຖືກພັກຂາຍ ຫຼື ລຶບຕົວເລືອກເສີມແລ້ວ ກະລຸນາກົດປຸ່ມກະແຈແຕ່ລະແຖວເພື່ອຂໍ PIN ຜູ້ຈັດການຍົກເລີກກ່ອນຊຳລະ`,
      `Item "${unavailableItem.itemName}" is paused or has a deleted modifier — please void it with Manager PIN before checkout`
    );
  }, [bootstrap.featureFlags.enableRoleBasedModifiers, cart, pick]);

  const openCheckoutModal = useCallback(
    async (initialTab: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'SPLIT') => {
      if (cart.length === 0) {
        onToast(
          pick('กรุณาเลือกรายการสินค้าก่อนรับชำระเงิน', 'ກະລຸນາເລືອກລາຍການສິນຄ້າກ່ອນຮັບຊຳລະເງິນ', 'Please add items before checkout'),
          'warn'
        );
        return;
      }
      const unavailableWarn = getUnavailableCartWarning();
      if (unavailableWarn) {
        onToast(unavailableWarn, 'warn');
        return;
      }
      clearPromptPayQrState();
      if (
        cartSummary.paymentTermsMode === 'DEPOSIT' &&
        cartSummary.totalSatang > 0 &&
        (cartSummary.payableNowSatang <= 0 || cartSummary.payableNowSatang >= cartSummary.totalSatang)
      ) {
        onToast(
          pick(
            'โหมดมัดจำ (DEPOSIT) ต้องกรอกยอดมัดจำวันนี้มากกว่า 0 และน้อยกว่ายอดรวมบิล',
            'ໂໝດມັດຈຳ (DEPOSIT) ຕ້ອງປ້ອນຍອດມັດຈຳຫຼາຍກວ່າ 0 ແລະ ໜ້ອຍກວ່າຍອດລວມບິນ',
            'DEPOSIT mode requires immediate deposit > 0 and < order total'
          ),
          'warn'
        );
        return;
      }
      const dueNowSatang = cartSummary.payableNowSatang;
      const cashDueNowSatang = cartSummary.cashPayableNowSatang;
      const resolvedTab =
        dueNowSatang <= 0 && (initialTab === 'PROMPTPAY_QR' || initialTab === 'SPLIT' || initialTab === 'CARD')
          ? 'CASH'
          : initialTab;
      if (resolvedTab !== initialTab && cartSummary.paymentTermsMode !== 'CREDIT_AR') {
        onToast(
          pick(
            `ยอดชำระสุทธิเป็น ${money(0)} กรุณารับชำระผ่านช่องทางเงินสด`,
            `ຍອດຊຳລະສຸດທິເປັນ ${money(0)} ກະລຸນາຮັບຊຳລະຜ່ານເງິນສົດ`,
            `Net total is ${money(0)}; please complete via Cash`
          ),
          'warn'
        );
      }
      setPaymentTab(resolvedTab);
      setCashTenderCurrency(isLaos ? 'LAK' : 'THB');
      setCashTenderedBahtInput(moneyInput(cashDueNowSatang));
      const computedHalf =
        dueNowSatang > 200
          ? Math.floor(dueNowSatang / 200) * 100
          : Math.floor(dueNowSatang / 2);
      const initialSplitCash =
        dueNowSatang > 100 ? Math.max(100, computedHalf) : computedHalf;
      if (resolvedTab === 'SPLIT' || dueNowSatang > 200) {
        setSplitCashBahtInput(moneyInput(initialSplitCash));
      }
      setSplitCashTenderedBahtInput('');
      setCashNumpadPristine(true);
      setSlipMiniQrInput('');
      setSlipVerificationModal(null);
      setCheckoutModalOpen(true);

      if (resolvedTab === 'PROMPTPAY_QR' && dueNowSatang > 0) {
        await loadPromptPayQr();
      } else if (
        resolvedTab === 'SPLIT' &&
        splitSecondMethod === 'PROMPTPAY_QR' &&
        dueNowSatang > 0
      ) {
        const rem = Math.max(0, dueNowSatang - initialSplitCash);
        if (rem > 0) await loadPromptPayQr(rem);
      }
    },
    [
      cart.length,
      cartSummary.cashPayableNowSatang,
      cartSummary.payableNowSatang,
      cartSummary.paymentTermsMode,
      cartSummary.totalSatang,
      clearPromptPayQrState,
      getUnavailableCartWarning,
      isLaos,
      loadPromptPayQr,
      money,
      moneyInput,
      onToast,
      pick,
      splitSecondMethod,
    ]
  );

  const instantExactCashCheckoutRef = useRef<(() => void) | null>(null);

  // Cashier Function-Key Ergonomics (F2, F4, F8, F9, F10, F12, Escape)
  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (
        document.querySelector('dialog[open], [role="dialog"], [role="alertdialog"]') !== null ||
        checkoutModalOpen ||
        Boolean(customizingVariant) ||
        receiptModalOpen ||
        Boolean(confirmAction) ||
        Boolean(voidTargetOrder)
      ) {
        return;
      }
      if (e.repeat) {
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (e.key === 'F4') {
        e.preventDefault();
        setScanMultiplier((cur) => {
          const idx = MULTIPLIER_PRESETS.indexOf(cur as (typeof MULTIPLIER_PRESETS)[number]);
          return MULTIPLIER_PRESETS[(idx + 1) % MULTIPLIER_PRESETS.length]!;
        });
      } else if (e.key === 'F8') {
        e.preventDefault();
        void handleHoldCurrentBill();
      } else if (e.key === 'F9') {
        e.preventDefault();
        discountInputRef.current?.focus();
        discountInputRef.current?.select();
      } else if (e.key === 'F10') {
        e.preventDefault();
        if (cart.length > 0) {
          void openCheckoutModal('CASH');
        }
      } else if (e.key === 'F12') {
        e.preventDefault();
        if (cart.length > 0) {
          instantExactCashCheckoutRef.current?.();
        }
      } else if (e.key === 'Escape') {
        if (editingCartKey) {
          setEditingCartKey(null);
        }
      }
    };
    window.addEventListener('keydown', onWindowKeyDown);
    return () => window.removeEventListener('keydown', onWindowKeyDown);
  }, [
    cart.length,
    checkoutModalOpen,
    confirmAction,
    customizingVariant,
    editingCartKey,
    handleHoldCurrentBill,
    openCheckoutModal,
    receiptModalOpen,
    voidTargetOrder,
  ]);

  const handleVerifySlipStep1 = useCallback(
    async (overrideAmountSatang?: number, explicitQrRaw?: string) => {
      const rawQr = (explicitQrRaw ?? slipMiniQrInput).trim();
      if (!rawQr) {
        onToast(
          isLaos
            ? pick(
              'กรุณาสแกนหรือกรอกเลข Ref / Ticket สลิปโอนเงินลูกค้า',
              'ກະລຸນາສະແກນ ຫຼື ປ້ອນເລກອ້າງອີງ Ref / Ticket ສະລິບໂອນເງິນ',
              'Please scan or enter the transfer slip reference ID'
            )
            : pick(
              'กรุณาสแกนหรือวางข้อมูล BOT Mini-QR จากสลิปธนาคารลูกค้า',
              'ກະລຸນາສະແກນ ຫຼື ວາງຂໍ້ມູນ BOT Mini-QR ຈາກສະລິບທະນາຄານ',
              'Please scan or paste BOT Mini-QR data from the transfer slip'
            ),
          'warn'
        );
        return;
      }
      const verifySeq = ++slipVerifySeqRef.current;
      setProcessingCheckout(true);
      try {
        const cMeta =
          bootstrap.profile === 'CONSTRUCTION'
            ? buildCheckoutConstructionMetaFromDraft(constructionDraft, currencyCode)
            : undefined;
        const modal = await posTransport.verifyBotSlipStep1({
          outletId,
          miniQrRaw: rawQr,
          ...(isLaos ? { senderBankCode: laoSenderBankCode } : {}),
          taxMode,
          discountSatang: cartSummary.discountSatang,
          ...(overrideAmountSatang !== undefined ? { overrideAmountSatang } : {}),
          ...(cMeta ? { constructionMeta: cMeta } : {}),
          lines: cart.map((l) => ({
            variantId: l.variantId,
            quantityMilli: l.quantityMilli,
            unitPriceSatang: l.unitPriceSatang,
            selectedModifierIds: l.selectedModifierIds,
            ...(l.overrideLineTotalSatang !== undefined
              ? { overrideLineTotalSatang: l.overrideLineTotalSatang }
              : {}),
            ...(l.uomPackId !== undefined ? { uomPackId: l.uomPackId } : {}),
            ...(l.soldQtyMilli !== undefined ? { soldQtyMilli: l.soldQtyMilli } : {}),
            ...(l.soldUnitPriceSatang !== undefined
              ? { soldUnitPriceSatang: l.soldUnitPriceSatang }
              : {}),
            ...(l.cuttingFeeSatang !== undefined ? { cuttingFeeSatang: l.cuttingFeeSatang } : {}),
          })),
        });
        // BUG-05: Ignore stale async verification response if user changed amount/tab or triggered a newer check
        if (verifySeq !== slipVerifySeqRef.current) return;
        setSlipVerificationModal(modal);
        if (!modal.valid) {
          onToast(
            modal.errorMessageThai ||
            pick('สลิปไม่ผ่านการตรวจสอบ', 'ສະລິບບໍ່ຜ່ານການກວດສອບ', 'Transfer slip verification failed'),
            'error'
          );
        }
      } catch (err) {
        if (verifySeq !== slipVerifySeqRef.current) return;
        onToast(err instanceof Error ? err.message : String(err), 'error');
      } finally {
        if (verifySeq === slipVerifySeqRef.current) {
          setProcessingCheckout(false);
        }
      }
    },
    [
      bootstrap.profile,
      cart,
      cartSummary.discountSatang,
      constructionDraft,
      currencyCode,
      isLaos,
      laoSenderBankCode,
      onToast,
      outletId,
      pick,
      slipMiniQrInput,
      taxMode,
    ]
  );

  // Sync context-aware 2D scanner mode with App-level global scanner listener
  useEffect(() => {
    const isAwaitingSlipQr =
      checkoutModalOpen &&
      !processingCheckout &&
      !slipVerificationModal?.valid &&
      cartSummary.payableNowSatang > 0 &&
      (paymentTab === 'PROMPTPAY_QR' ||
        (paymentTab === 'SPLIT' &&
          splitSecondMethod === 'PROMPTPAY_QR' &&
          splitCashSatang > 0 &&
          splitRemainingSatang > 0));

    if (isAwaitingSlipQr) {
      onScannerRoutingModeChange?.('SLIP_QR');
    } else if (
      checkoutModalOpen ||
      Boolean(customizingVariant) ||
      receiptModalOpen ||
      Boolean(confirmAction) ||
      Boolean(voidTargetOrder)
    ) {
      onScannerRoutingModeChange?.('BLOCKED');
    } else {
      onScannerRoutingModeChange?.('POS_CART');
    }

    return () => {
      onScannerRoutingModeChange?.('POS_CART');
    };
  }, [
    cartSummary.payableNowSatang,
    checkoutModalOpen,
    confirmAction,
    customizingVariant,
    onScannerRoutingModeChange,
    paymentTab,
    processingCheckout,
    receiptModalOpen,
    slipVerificationModal?.valid,
    splitCashSatang,
    splitRemainingSatang,
    splitSecondMethod,
    voidTargetOrder,
  ]);

  useEffect(() => {
    if (!onRegisterSlipScannerHandlers) return;
    onRegisterSlipScannerHandlers(
      (qrRaw: string) => {
        slipPreBurstSnapshotRef.current = null;
        setSlipMiniQrInput(qrRaw);
        setSlipVerificationModal(null);
        const overrideAmt = paymentTab === 'SPLIT' ? splitRemainingSatang : undefined;
        void handleVerifySlipStep1(overrideAmt, qrRaw);
      },
      () => {
        const snap = slipPreBurstSnapshotRef.current;
        slipPreBurstSnapshotRef.current = null;
        if (snap) {
          restoreSlipInputSnapshotDom(snap);
          setSlipMiniQrInput(snap.value);
        } else {
          setSlipMiniQrInput((prev) => prev.slice(0, -1));
        }
      },
      () => {
        const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
        slipPreBurstSnapshotRef.current = captureSlipInputSnapshot(
          activeEl,
          slipMiniQrInputRef.current
        );
      }
    );
    return () => {
      onRegisterSlipScannerHandlers(null, null, null);
    };
  }, [
    handleVerifySlipStep1,
    onRegisterSlipScannerHandlers,
    paymentTab,
    splitRemainingSatang,
  ]);

  const executeFinalCheckout = async (
    method: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'SPLIT',
    verifiedSlipRaw?: string,
    instantExactCash = false,
    explicitOverrideToken?: string
  ) => {
    if (bootstrap.upsBanner?.severity === 'CRITICAL_LOW_BATTERY_LOCK') {
      onToast(
        pick(
          'ระบบเข้าสู่โหมดอ่านอย่างเดียวเนื่องจากแบตเตอรี่ UPS ต่ำมาก (Low-Battery Write Lock) — ไม่สามารถบันทึกบิลขายได้จนกว่าไฟจะกลับมาปกติ',
          'ລະບົບເຂົ້າສູ່ໂໝດອ່ານຢ່າງດຽວເນື່ອງຈາກແບັດເຕີຣີ UPS ຕ່ຳຫຼາຍ — ບໍ່ສາມາດບັນທຶກບິນຂາຍໄດ້ຈົນກວ່າໄຟຈະກັບມາປົກກະຕິ',
          'System is in Read-Only Lock due to critically low UPS battery — sales checkout is disabled until AC power returns.'
        ),
        'error'
      );
      return;
    }
    if (checkoutInFlightRef.current || processingCheckout || cart.length === 0) return;
    checkoutInFlightRef.current = true;

    try {
      const unavailableWarn = getUnavailableCartWarning();
      if (unavailableWarn) {
        onToast(unavailableWarn, 'warn');
        return;
      }
      const isCreditArCheckout = cartSummary.paymentTermsMode === 'CREDIT_AR';
      if (
        cartSummary.paymentTermsMode === 'DEPOSIT' &&
        cartSummary.totalSatang > 0 &&
        (cartSummary.payableNowSatang <= 0 || cartSummary.payableNowSatang >= cartSummary.totalSatang)
      ) {
        onToast(
          pick(
            'โหมดมัดจำ (DEPOSIT) ต้องกรอกยอดมัดจำวันนี้มากกว่า 0 และน้อยกว่ายอดรวมบิล',
            'ໂໝດມັດຈຳ (DEPOSIT) ຕ້ອງປ້ອນຍອດມັດຈຳຫຼາຍກວ່າ 0 ແລະ ໜ້ອຍກວ່າຍອດລວມບິນ',
            'DEPOSIT mode requires immediate deposit > 0 and < order total'
          ),
          'warn'
        );
        return;
      }
      if (
        !isCreditArCheckout &&
        (method === 'PROMPTPAY_QR' || method === 'CARD' || method === 'SPLIT') &&
        cartSummary.payableNowSatang <= 0
      ) {
        onToast(
          pick(
            `ยอดสุทธิเป็น ${money(0)} กรุณารับชำระผ่านช่องทางเงินสด`,
            `ຍອດສຸດທິເປັນ ${money(0)} ກະລຸນາຮັບຊຳລະຜ່ານເງິນສົດ`,
            `Total is ${money(0)}; please complete via Cash`
          ),
          'warn'
        );
        return;
      }

      const requiredCashTotalSatang = cartSummary.cashPayableNowSatang;
      const useForeignCash =
        !isCreditArCheckout &&
        method === 'CASH' &&
        !instantExactCash &&
        isLaos &&
        fiscal.fxRates.enabled &&
        (cashTenderCurrency === 'THB' || cashTenderCurrency === 'USD');
      let tenderedSatang = isCreditArCheckout
        ? 0
        : method === 'CASH'
          ? requiredCashTotalSatang
          : cartSummary.payableNowSatang;
      let foreignTenderAmountSatang: number | undefined;
      let splitPaymentsPayload: SplitPaymentLegInput[] | undefined;

      if (!isCreditArCheckout && method === 'CASH') {
        if (!instantExactCash) {
          if (useForeignCash) {
            try {
              foreignTenderAmountSatang = parseDecimalStringToScaledInt(
                cashTenderedBahtInput || '0',
                2
              );
            } catch {
              onToast(
                pick('จำนวนเงินสดต่างประเทศไม่ถูกต้อง', 'ຈຳນວນເງິນສົດຕ່າງປະເທດບໍ່ຖືກຕ້ອງ', 'Invalid foreign cash amount'),
                'error'
              );
              return;
            }
            const rateWholeLak = getFxRateForCurrency(
              fiscal.fxRates,
              cashTenderCurrency as 'THB' | 'USD'
            );
            tenderedSatang = foreignMinorToBaseLakMinor(foreignTenderAmountSatang, rateWholeLak);
          } else {
            try {
              tenderedSatang = parseMoney(cashTenderedBahtInput || '0');
            } catch {
              onToast(pick('จำนวนเงินสดที่รับมาไม่ถูกต้อง', 'ຈຳນວນເງິນສົດທີ່ຮັບມາບໍ່ຖືກຕ້ອງ', 'Invalid cash amount'), 'error');
              return;
            }
          }
          if (tenderedSatang < requiredCashTotalSatang) {
            onToast(
              pick('จำนวนเงินสดที่รับมาน้อยกว่ายอดสุทธิที่ต้องชำระ', 'ຈຳນວນເງິນສົດທີ່ຮັບມາໜ້ອຍກວ່າຍອດຊຳລະ', 'Cash tendered is less than total due'),
              'warn'
            );
            return;
          }
        }
      } else if (!isCreditArCheckout && method === 'SPLIT') {
        if (splitCashSatang <= 0 || splitRemainingSatang <= 0) {
          onToast(
            pick(
              'สำหรับการแยกจ่าย กรุณาระบุยอดเงินสดให้มากกว่า 0 และน้อยกว่ายอดสุทธิ',
              'ສຳລັບການແຍກຈ່າຍ ກະລຸນາລະບຸຍອດເງິນສົດໃຫ້ຫຼາຍກວ່າ 0 ແລະ ໜ້ອຍກວ່າຍອດສຸດທິ',
              'For split payment, cash portion must be > 0 and < total'
            ),
            'warn'
          );
          return;
        }
        if (splitCashTenderedSatang < splitCashSatang) {
          onToast(
            pick(
              'จำนวนเงินสดที่ลูกค้ายื่นให้ในส่วนที่ 1 น้อยกว่ายอดเงินสดที่ต้องรับ',
              'ຈຳນວນເງິນສົດທີ່ລູກຄ້າຍື່ນໃຫ້ໃນສ່ວນທີ 1 ໜ້ອຍກວ່າຍອດເງິນສົດທີ່ຕ້ອງຮັບ',
              'Cash tendered for Part 1 is less than the cash split amount'
            ),
            'warn'
          );
          return;
        }
        const splitSlipRaw =
          verifiedSlipRaw !== undefined ? verifiedSlipRaw.trim() : '';
        splitPaymentsPayload = [
          {
            paymentMethod: 'CASH',
            amountSatang: splitCashSatang,
            cashTenderedSatang: splitCashTenderedSatang,
          },
          {
            paymentMethod: splitSecondMethod,
            amountSatang: splitRemainingSatang,
            ...(splitSecondMethod === 'PROMPTPAY_QR' && splitSlipRaw
              ? { slipTransRefRaw: splitSlipRaw }
              : {}),
            ...(splitSecondMethod === 'PROMPTPAY_QR' && isLaos
              ? { slipSenderBankCode: laoSenderBankCode }
              : {}),
          },
        ];
      }

      const effectiveIdemSig = `${cartSignature}|${method}`;
      if (cartCheckoutIdemSigRef.current !== effectiveIdemSig || !cartCheckoutIdemKeyRef.current) {
        cartCheckoutIdemSigRef.current = effectiveIdemSig;
        const randomPart =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID()
            : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        cartCheckoutIdemKeyRef.current = `POS-IDEM-${randomPart}`;
      }
      const idempotencyKey = cartCheckoutIdemKeyRef.current;

      const cartSnapshotLines = cartSummary.lines.map((l) => {
        const modParts: string[] = [];
        if (l.mods.length > 0) {
          modParts.push(l.mods.map((m) => m.name).join(', '));
        }
        if (l.cutInstructions && l.cutInstructions.trim().length > 0) {
          modParts.push(l.cutInstructions.trim());
        }
        if (l.serialOrLotTag && l.serialOrLotTag.trim().length > 0) {
          modParts.push(`S/N:${l.serialOrLotTag.trim()}`);
        }
        if (l.tintFormulaCode && l.tintFormulaCode.trim().length > 0) {
          modParts.push(`Tint:${l.tintFormulaCode.trim()}`);
        }
        if (l.guestNote && l.guestNote.trim().length > 0) {
          modParts.push(l.guestNote.trim());
        }
        const modifiersText = modParts.join(' · ');
        const displayQty = l.uomPackId ? (l.soldQtyMilli ?? Number(SCALE_MILLI)) : l.quantityMilli;
        const displayUom = l.uomPackId ? (l.soldUomName || l.unitName) : l.unitName;
        return {
          itemName: l.itemName,
          qtyText:
            l.isWeightedScale || displayQty % 1000 !== 0
              ? formatMilliUnitsToQtyString(displayQty, displayUom)
              : `${Math.round(displayQty / 1000)} ${displayUom}`,
          totalText: money(l.lineTotalSatang),
          ...(modifiersText ? { modifiersText } : {}),
        };
      });
      const snapshotSubtotal = cartSummary.subtotalSatang;
      const snapshotDiscount = cartSummary.discountSatang;
      const snapshotQueueOrTable = queueOrTableLabel.trim();

      const hasInlineConstructionPin =
        bootstrap.profile === 'CONSTRUCTION' &&
        Boolean(constructionDraft.managerOverridePin.trim());
      const requiresDiscountOverrideModal =
        currentUser.role === 'CASHIER' &&
        !explicitOverrideToken &&
        !hasInlineConstructionPin &&
        snapshotSubtotal > 0 &&
        BigInt(snapshotDiscount) * 10n > BigInt(snapshotSubtotal);

      if (requiresDiscountOverrideModal) {
        setDiscountOverridePin('');
        setDiscountOverrideError(null);
        setDiscountOverridePending({
          method,
          ...(verifiedSlipRaw ? { verifiedSlipRaw } : {}),
          instantExactCash,
          discountSatang: snapshotDiscount,
          subtotalSatang: snapshotSubtotal,
        });
        return;
      }

      setProcessingCheckout(true);
      let resolvedOverrideToken: string | undefined = explicitOverrideToken;
      if (
        !resolvedOverrideToken &&
        bootstrap.profile === 'CONSTRUCTION' &&
        currentUser.role === 'CASHIER' &&
        constructionDraft.managerOverridePin.trim()
      ) {
        const verified = await posTransport.verifyManagerOverridePin(
          constructionDraft.managerOverridePin.trim(),
          'POS_CHECKOUT'
        );
        resolvedOverrideToken = verified.overrideToken;
      }

      const constructionMetaPayload =
        bootstrap.profile === 'CONSTRUCTION'
          ? buildCheckoutConstructionMetaFromDraft(constructionDraft, currencyCode)
          : undefined;

      const res = await posTransport.checkoutOrder({
        outletId,
        cashierId: currentUser.id,
        idempotencyKey,
        orderType,
        ...(snapshotQueueOrTable ? { tableOrQueueNo: snapshotQueueOrTable } : {}),
        paymentMethod: method === 'SPLIT' ? 'CASH' : method,
        ...(method === 'CASH' && !useForeignCash ? { cashTenderedSatang: tenderedSatang } : {}),
        ...(useForeignCash && foreignTenderAmountSatang !== undefined
          ? {
            foreignTenderCurrency: cashTenderCurrency as 'THB' | 'USD',
            foreignTenderAmountSatang,
          }
          : {}),
        ...(method === 'PROMPTPAY_QR' && verifiedSlipRaw
          ? { slipTransRefRaw: verifiedSlipRaw }
          : {}),
        ...(method === 'PROMPTPAY_QR' && isLaos ? { slipSenderBankCode: laoSenderBankCode } : {}),
        ...(splitPaymentsPayload ? { splitPayments: splitPaymentsPayload } : {}),
        taxMode,
        discountSatang: snapshotDiscount,
        paperWidthPx: printPaperWidthMm === 58 ? 384 : 576,
        ...(cart.length > 0 && cart.every((l) => l.kdsDispatched === true)
          ? { skipKdsEnqueue: true }
          : {}),
        ...(activeHeldBillMeta
          ? {
            heldBillId: activeHeldBillMeta.id,
            expectedHeldBillVersion: activeHeldBillMeta.version,
            heldBillClaimToken: activeHeldBillMeta.claimToken,
          }
          : {}),
        ...(resolvedOverrideToken ? { overrideToken: resolvedOverrideToken } : {}),
        ...(constructionMetaPayload ? { constructionMeta: constructionMetaPayload } : {}),
        lines: cart.map((l) => ({
          variantId: l.variantId,
          itemName: l.itemName,
          unitName: l.unitName,
          quantityMilli: l.quantityMilli,
          unitPriceSatang: l.unitPriceSatang,
          selectedModifierIds: l.selectedModifierIds,
          ...(l.overrideLineTotalSatang !== undefined
            ? { overrideLineTotalSatang: l.overrideLineTotalSatang }
            : {}),
          ...(l.kdsDispatched === true ? { skipKds: true } : {}),
          ...(l.guestNote && l.guestNote.trim().length > 0 ? { notes: l.guestNote.trim() } : {}),
          ...(l.uomPackId !== undefined ? { uomPackId: l.uomPackId } : {}),
          ...(l.soldQtyMilli !== undefined ? { soldQtyMilli: l.soldQtyMilli } : {}),
          ...(l.soldUnitPriceSatang !== undefined
            ? { soldUnitPriceSatang: l.soldUnitPriceSatang }
            : {}),
          ...(l.cutInstructions ? { cutInstructions: l.cutInstructions } : {}),
          ...(l.cuttingFeeSatang !== undefined ? { cuttingFeeSatang: l.cuttingFeeSatang } : {}),
          ...(l.serialOrLotTag ? { serialOrLotTag: l.serialOrLotTag } : {}),
          ...(l.warrantyUntilIso ? { warrantyUntilIso: l.warrantyUntilIso } : {}),
          ...(l.tintFormulaCode ? { tintFormulaCode: l.tintFormulaCode } : {}),
        })),
      });

      const formatPaymentMethodName = (m: string) =>
        m === 'PROMPTPAY_QR' ? qrMethodLabel : m;

      const paymentSummaryLines = res.order.payments.map(
        (p) =>
          `${formatPaymentMethodName(p.paymentMethod)}: ${money(p.amountSatang)}${p.slipTransRefLast4 ? ` (Ref *${p.slipTransRefLast4})` : ''
          }`
      );
      if (snapshotQueueOrTable) {
        paymentSummaryLines.unshift(
          `${getReceiptReferenceLabel(bootstrap.profile, receiptLocale)}: ${snapshotQueueOrTable}`
        );
      }
      if (res.order.fxTender) {
        paymentSummaryLines.push(formatFxTenderReceiptLine(res.order.fxTender, receiptLocale));
      }
      if (res.order.changeGivenSatang && res.order.changeGivenSatang > 0) {
        paymentSummaryLines.push(`${t('pos.changeLabel')}: ${money(res.order.changeGivenSatang)}`);
      }

      const shouldKickDrawer =
        (bootstrap.printerConfig?.autoKickDrawerOnCash ?? true) &&
        (method === 'CASH' || method === 'SPLIT') &&
        cartSummary.payableNowSatang > 0;

      const authoritativeCanvasLines =
        res.order.lines && res.order.lines.length > 0
          ? res.order.lines.map((ol) => {
              const extraParts: string[] = [];
              if (ol.selectedModifiers.length > 0) {
                extraParts.push(ol.selectedModifiers.map((m) => m.name).join(', '));
              }
              if (ol.cutInstructions) extraParts.push(ol.cutInstructions);
              if (ol.serialOrLotTag) extraParts.push(`S/N:${ol.serialOrLotTag}`);
              if (ol.tintFormulaCode) extraParts.push(`Tint:${ol.tintFormulaCode}`);
              const qMilli = ol.soldQtyMilli ?? ol.quantityMilli;
              const uom = ol.soldUomName || ol.unitName;
              return {
                itemName: ol.itemName,
                qtyText:
                  qMilli % 1000 !== 0
                    ? formatMilliUnitsToQtyString(qMilli, uom)
                    : `${Math.round(qMilli / 1000)} ${uom}`,
                totalText: money(ol.lineTotalSatang),
                ...(extraParts.length > 0 ? { modifiersText: extraParts.join(' · ') } : {}),
              };
            })
          : cartSnapshotLines;

      let rasterPreviewUrl: string | undefined;
      let hardwareDispatched: boolean | undefined;
      let hardwareError: string | undefined;

      try {
        const printed = await dispatch203DpiThaiCanvasPrint({
          salesOrderId: res.order.salesOrderId,
          receiptNumber: res.order.receiptNumber,
          abbTaxInvoiceNo: res.order.abbTaxInvoiceNo,
          createdAtIso: res.order.createdAt,
          cashierName: currentUser.displayName,
          taxMode,
          lines: authoritativeCanvasLines,
          subtotalSatang: res.order.subtotalSatang ?? snapshotSubtotal,
          discountSatang:
            Math.max(0, (res.order.discountSatang ?? snapshotDiscount) - (res.order.cashRoundingDiscountSatang ?? 0)),
          cashRoundingDiscountSatang: res.order.cashRoundingDiscountSatang,
          netBeforeTaxSatang: res.order.netBeforeTaxSatang,
          taxSatang: res.order.taxSatang,
          totalSatang: res.order.totalSatang,
          paymentSummaryLines,
          kickCashDrawer: shouldKickDrawer,
        });
        rasterPreviewUrl = printed.raster.previewDataUrl;
        hardwareDispatched = printed.hwRes.hardwareOutcome.dispatchedToHardware;
        hardwareError = printed.hwRes.hardwareOutcome.errorMessage;
      } catch (printErr) {
        onToast(
          pick(
            'ไม่สามารถส่งคำสั่งพิมพ์แบบ Canvas 203-DPI ได้ — ใช้ข้อมูลใบเสร็จสำรองแทน',
            'ບໍ່ສາມາດສົ່ງຄຳສັ່ງພິມ Canvas 203-DPI ໄດ້ — ໃຊ້ຂໍ້ມູນໃບບິນສຳຮອງແທນ',
            'Unable to render 203-DPI Canvas print — using fallback receipt text'
          ),
          'warn'
        );
        hardwareDispatched = false;
        hardwareError = printErr instanceof Error ? printErr.message : String(printErr);
        if (shouldKickDrawer) {
          await posTransport.kickCashDrawer().catch(() => { });
        }
      }

      const receiptPreview: PrintedReceiptPreview = {
        salesOrderId: res.order.salesOrderId,
        receiptNumber: res.order.receiptNumber,
        abbTaxInvoiceNo: res.order.abbTaxInvoiceNo,
        formattedTextLines: res.printJob.formattedTextLines,
        ...(rasterPreviewUrl ? { canvasRasterPreviewUrl: rasterPreviewUrl } : {}),
        paperWidthMm: printPaperWidthMm,
        packetsCount: res.printJob.packetsCount,
        maxPacketByteLength: res.printJob.maxPacketByteLength,
        spoolStatus: res.spoolResult.status,
        pendingQueueLength: res.spoolResult.pendingQueueLength,
        ...(hardwareDispatched !== undefined ? { hardwareDispatched } : {}),
        ...(hardwareError ? { hardwareError } : {}),
      };
      const wasFullTaxInvoice =
        bootstrap.profile === 'CONSTRUCTION' &&
        constructionDraft.documentType === 'FULL_TAX_INVOICE';
      setLastPrintedReceipt(receiptPreview);
      setLastCompletedSaleSummary({
        salesOrderId: res.order.salesOrderId,
        receiptNumber: res.order.receiptNumber,
        abbTaxInvoiceNo: res.order.abbTaxInvoiceNo,
        totalSatang: res.order.totalSatang,
        ...(!isCreditArCheckout && method === 'CASH' ? { tenderedSatang } : {}),
        changeGivenSatang: res.order.changeGivenSatang ?? 0,
        paymentLabel: isCreditArCheckout
          ? pick('เครดิตผู้รับเหมา (AR)', 'ເຄຣດິດຜູ້ຮັບເໝົາ (AR)', 'Contractor Credit AR')
          : method === 'SPLIT'
            ? `${t('pos.splitTab')} (${t('pos.cashTab')} + ${splitSecondMethod === 'PROMPTPAY_QR' ? qrMethodLabel : t('pos.cardTab')})`
            : method === 'PROMPTPAY_QR'
              ? qrMethodLabel
              : method === 'CARD'
                ? t('pos.cardTab')
                : t('pos.cashTab'),
        spoolStatus: res.spoolResult.status,
        isFullTaxInvoice: wasFullTaxInvoice,
      });

      cartCheckoutIdemKeyRef.current = null;
      cartCheckoutIdemSigRef.current = '';
      setActiveHeldBillMeta(null);
      setCart([]);
      setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
      setQueueOrTableLabel('');
      setDiscountInput('0');
      setCheckoutModalOpen(false);
      setSlipVerificationModal(null);
      setSlipMiniQrInput('');
      void refreshServerHeldBills();
      await onRefreshState();

      // Only open blocking modal automatically when OS print dialog mode explicitly requires user action
      if (bootstrap.printerConfig?.mode === 'BROWSER_PRINT_DIALOG') {
        setReceiptModalOpen(true);
      }

      const changeText =
        res.order.changeGivenSatang && res.order.changeGivenSatang > 0
          ? ` · ${t('pos.changeLabel')} ${money(res.order.changeGivenSatang)}`
          : '';
      onToast(
        `${instantExactCash ? '[F12] ' : ''}${pick('บันทึกการขายสำเร็จ', 'ບັນທຶກການຂາຍສຳເລັດ', 'Sale completed')} ${res.order.abbTaxInvoiceNo}${changeText}`,
        res.spoolResult.status === 'PRINTED_IMMEDIATELY' ? 'success' : 'warn'
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const lowerMsg = msg.toLowerCase();
      if (/^HTTP\s+409\b/.test(msg) || msg.includes('บิลพัก') || msg.includes('ບິນພັກ') || lowerMsg.includes('held bill') || lowerMsg.includes('held-bill')) {
        void refreshServerHeldBills();
      }
      if (/^HTTP\s+409\b/.test(msg) || lowerMsg.includes('inactive or deleted')) {
        void onRefreshState();
      }
      onToast(msg, 'error');
    } finally {
      checkoutInFlightRef.current = false;
      setProcessingCheckout(false);
    }
  };

  instantExactCashCheckoutRef.current = () => {
    void executeFinalCheckout('CASH', undefined, true);
  };

  const handlePrintLastA4Inv = useCallback(
    async (salesOrderId: string) => {
      const targetOrder = bootstrap.recentOrders.find((o) => o.salesOrderId === salesOrderId);
      if (!targetOrder) {
        onToast(
          pick('กำลังโหลดข้อมูลใบกำกับภาษี กรุณาลองกดอีกครั้ง', 'ກຳລັງໂຫຼດຂໍ້ມູນໃບກຳກັບອາກອນ', 'Loading invoice data, please try again'),
          'warn'
        );
        return;
      }
      const opened = await openConstructionA4PrintWindow({
        formKind: 'INV',
        store: {
          storeName: bootstrap.storeSettings.storeName,
          storeAddress: bootstrap.storeSettings.storeAddress || fiscal.storeAddress || '',
          taxId: bootstrap.storeSettings.taxId,
          branchCode: bootstrap.storeSettings.branchCode,
          rdPosRegNo: bootstrap.storeSettings.rdPosRegNo,
          countryCode,
          currencyCode,
          vatRateBps: fiscal.vatRateBps,
          locale,
        },
        order: targetOrder,
      });
      if (!opened) {
        onToast(
          pick(
            'เบราว์เซอร์บล็อกหน้าต่างพิมพ์ A4 กรุณาอนุญาตป๊อปอัป',
            'ເບຣົາເຊີບລັອກໜ້າຕ່າງພິມ A4 ກະລຸນາອະນຸຍາດປັອບອັບ',
            'A4 print window blocked by browser popup blocker'
          ),
          'warn'
        );
      }
    },
    [
      bootstrap.recentOrders,
      bootstrap.storeSettings,
      countryCode,
      currencyCode,
      fiscal.storeAddress,
      fiscal.vatRateBps,
      locale,
      onToast,
      pick,
    ]
  );

  const handleAuthorizedVoidOrder = async (params: {
    salesOrderId: string;
    receiptNumber: string;
    voidedByUserId: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }) => {
    const res = await posTransport.voidOrder({
      salesOrderId: params.salesOrderId,
      outletId,
      voidedByUserId: params.voidedByUserId,
      voidReason: params.voidReason,
      ...(params.overrideToken ? { overrideToken: params.overrideToken } : {}),
    });
    await onRefreshState();
    onToast(
      pick(
        `ยกเลิกบิล ${params.receiptNumber} และคืนสต็อกต้นทุนเดิม (${res.reversedLedgerEntries.length} รายการ) สำเร็จ`,
        `ຍົກເລີກບິນ ${params.receiptNumber} ແລະ ຄືນສະຕັອກຕົ້ນທຶນເດີມ (${res.reversedLedgerEntries.length} ລາຍການ) ສຳເລັດ`,
        `Voided bill ${params.receiptNumber} and reversed historical stock (${res.reversedLedgerEntries.length} entry/entries)`
      ),
      'warn'
    );
  };

  const handleReprintOrder = async (
    salesOrderId: string,
    receiptNo: string,
    abbNo: string | null,
    overridePaperWidthMm?: 80 | 58
  ) => {
    try {
      const res = await posTransport.reprintOrder(salesOrderId, outletId);
      const matched = bootstrap.recentOrders.find((o) => o.salesOrderId === salesOrderId);
      const targetWidth = overridePaperWidthMm ?? printPaperWidthMm;

      let rasterPreviewUrl: string | undefined;
      if (matched) {
        try {
          const paymentLines =
            matched.payments && matched.payments.length > 0
              ? matched.payments.map(
                (p) =>
                  `${p.paymentMethod === 'PROMPTPAY_QR' ? qrMethodLabel : p.paymentMethod}: ${money(p.amountSatang)}${p.slipTransRefLast4 ? ` (Ref *${p.slipTransRefLast4})` : ''
                  }`
              )
              : [`${matched.paymentSummaryLabel ?? matched.paymentMethod}: ${money(matched.totalSatang)}`];
          if (matched.fxTender) {
            paymentLines.push(formatFxTenderReceiptLine(matched.fxTender, receiptLocale));
          }
          if (matched.changeGivenSatang && matched.changeGivenSatang > 0) {
            paymentLines.push(`${t('pos.changeLabel')}: ${money(matched.changeGivenSatang)}`);
          }
          const printed = await dispatch203DpiThaiCanvasPrint({
            salesOrderId: matched.salesOrderId,
            receiptNumber: matched.receiptNumber,
            abbTaxInvoiceNo: matched.abbTaxInvoiceNo ?? '-',
            createdAtIso: matched.createdAt,
            cashierName: matched.cashierName,
            taxMode: matched.taxMode,
            lines: matched.lines.map((l) => {
              const extraParts: string[] = [];
              if (l.modifiers.length > 0) {
                extraParts.push(l.modifiers.map((m) => m.name).join(', '));
              }
              if (l.cutInstructions) extraParts.push(l.cutInstructions);
              if (l.serialOrLotTag) extraParts.push(`S/N:${l.serialOrLotTag}`);
              if (l.tintFormulaCode) extraParts.push(`Tint:${l.tintFormulaCode}`);
              const qMilli = l.soldQtyMilli ?? l.quantityMilli;
              const uom = l.soldUomName || l.unitName;
              return {
                itemName: l.itemName,
                qtyText: formatMilliUnitsToQtyString(qMilli, uom),
                totalText: money(l.lineTotalSatang),
                ...(extraParts.length > 0 ? { modifiersText: extraParts.join(' · ') } : {}),
              };
            }),
            subtotalSatang: matched.subtotalSatang,
            discountSatang: Math.max(
              0,
              matched.discountSatang - (matched.cashRoundingDiscountSatang ?? 0)
            ),
            cashRoundingDiscountSatang: matched.cashRoundingDiscountSatang,
            netBeforeTaxSatang: matched.netBeforeTaxSatang,
            taxSatang: matched.taxSatang,
            totalSatang: matched.totalSatang,
            paymentSummaryLines: paymentLines,
            paperWidthMm: targetWidth,
            kickCashDrawer: false,
          });
          rasterPreviewUrl = printed.raster.previewDataUrl;
        } catch {
          // fallback to text lines
        }
      }

      setLastPrintedReceipt({
        salesOrderId,
        receiptNumber: receiptNo,
        abbTaxInvoiceNo: abbNo ?? '-',
        formattedTextLines: res.printJob.formattedTextLines,
        ...(rasterPreviewUrl ? { canvasRasterPreviewUrl: rasterPreviewUrl } : {}),
        paperWidthMm: targetWidth,
        packetsCount: res.printJob.packetsCount,
        maxPacketByteLength: res.printJob.maxPacketByteLength,
        spoolStatus: res.spoolResult.status,
        pendingQueueLength: res.spoolResult.pendingQueueLength,
      });
      setReceiptModalOpen(true);
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const fxTenderEnabled = isLaos && fiscal.fxRates.enabled;
  const activeForeignCurrency: 'THB' | 'USD' | null =
    fxTenderEnabled && (cashTenderCurrency === 'THB' || cashTenderCurrency === 'USD')
      ? cashTenderCurrency
      : null;
  const activeFxRateWholeLak = activeForeignCurrency
    ? getFxRateForCurrency(fiscal.fxRates, activeForeignCurrency)
    : 1;

  const handleSelectCashTenderCurrency = (nextCurr: CashTenderCurrencyCode) => {
    setCashTenderCurrency(nextCurr);
    if (nextCurr === 'THB' || nextCurr === 'USD') {
      const rate = getFxRateForCurrency(fiscal.fxRates, nextCurr);
      const reqForeign = baseLakMinorToRequiredForeignMinor(
        cartSummary.cashPayableNowSatang,
        rate
      );
      setCashTenderedBahtInput(formatForeignAmountForInput(reqForeign, nextCurr));
    } else {
      setCashTenderedBahtInput(moneyInput(cartSummary.cashPayableNowSatang));
    }
    setCashNumpadPristine(true);
  };

  const handleCashNumpadPress = (key: string) => {
    if (key === 'EXACT') {
      if (activeForeignCurrency) {
        const reqForeign = baseLakMinorToRequiredForeignMinor(
          cartSummary.cashPayableNowSatang,
          activeFxRateWholeLak
        );
        setCashTenderedBahtInput(formatForeignAmountForInput(reqForeign, activeForeignCurrency));
      } else {
        setCashTenderedBahtInput(moneyInput(cartSummary.cashPayableNowSatang));
      }
      setCashNumpadPristine(false);
      return;
    }
    if (key === 'CLEAR') {
      setCashTenderedBahtInput('0');
      setCashNumpadPristine(false);
      return;
    }
    if (key === 'BACKSPACE') {
      setCashTenderedBahtInput((prev) => (prev.length <= 1 ? '0' : prev.slice(0, -1)));
      setCashNumpadPristine(false);
      return;
    }
    if (cashNumpadPristine) {
      setCashTenderedBahtInput(
        key === '.' ? '0.' : key === '00' || key === '000' ? '0' : key
      );
      setCashNumpadPristine(false);
      return;
    }
    const allowDecimal = activeForeignCurrency !== null || currencyCode !== 'LAK';
    setCashTenderedBahtInput((prev) => {
      if (key === '.' && (!allowDecimal || prev.includes('.'))) return prev;
      if (prev.includes('.')) {
        const [, decimals = ''] = prev.split('.');
        if (decimals.length >= 2) return prev;
        if (key === '00' || key === '000') {
          return decimals.length === 1 ? `${prev}0` : prev;
        }
      }
      if (prev === '0' && key !== '.') {
        return key === '00' || key === '000' ? '0' : key;
      }
      return prev + key;
    });
  };

  const filteredOrderHistory = useMemo(() => {
    const q = orderHistoryQuery.trim().toLowerCase();
    return bootstrap.recentOrders.filter((ord) => {
      if (orderStatusFilter !== 'ALL' && ord.status !== orderStatusFilter) {
        return false;
      }
      if (!q) return true;
      if (ord.receiptNumber.toLowerCase().includes(q)) return true;
      if ((ord.abbTaxInvoiceNo ?? '').toLowerCase().includes(q)) return true;
      if ((ord.tableOrQueueNo ?? '').toLowerCase().includes(q)) return true;
      if (ord.cashierName.toLowerCase().includes(q)) return true;
      if ((ord.slipTransRefLast4 ?? '').toLowerCase().includes(q)) return true;
      return ord.lines.some((l) => l.itemName.toLowerCase().includes(q));
    });
  }, [bootstrap.recentOrders, orderHistoryQuery, orderStatusFilter]);

  const cashTenderedForeignSatangPreview = useMemo(() => {
    if (!activeForeignCurrency) return 0;
    try {
      return Math.max(0, parseDecimalStringToScaledInt(cashTenderedBahtInput || '0', 2));
    } catch {
      return 0;
    }
  }, [activeForeignCurrency, cashTenderedBahtInput]);

  const cashTenderedSatangPreview = useMemo(() => {
    try {
      if (activeForeignCurrency) {
        return foreignMinorToBaseLakMinor(cashTenderedForeignSatangPreview, activeFxRateWholeLak);
      }
      return parseMoney(cashTenderedBahtInput || '0');
    } catch {
      return 0;
    }
  }, [
    activeForeignCurrency,
    activeFxRateWholeLak,
    cashTenderedBahtInput,
    cashTenderedForeignSatangPreview,
    parseMoney,
  ]);

  const categoriesById = useMemo(
    () => new Map(bootstrap.categories.map((c) => [c.id, c.name])),
    [bootstrap.categories]
  );

  const posVisibleTabIds = useMemo(() => {
    const list: Array<'STUDIO_CARDS' | 'SCAN_LEDGER' | 'HELD_BILLS' | 'QR_ORDERS' | 'ORDER_HISTORY'> = [
      'STUDIO_CARDS',
    ];
    if (bootstrap.profile !== 'HOSPITALITY') list.push('SCAN_LEDGER');
    list.push('HELD_BILLS');
    if (bootstrap.featureFlags.enableGuestQrOrdering) list.push('QR_ORDERS');
    list.push('ORDER_HISTORY');
    return list;
  }, [bootstrap.featureFlags.enableGuestQrOrdering, bootstrap.profile]);

  const isSellingCatalogView = posSubView === 'STUDIO_CARDS' || posSubView === 'SCAN_LEDGER';

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
      <h1 className="visually-hidden">{t('nav.pos')}</h1>
      {/* ==================================================================== */}
      {/* LEFT WORKSPACE (8 COLS): SEARCH, VIEW TABS & PRODUCT CANVAS          */}
      {/* ==================================================================== */}
      <div className="lg:col-span-7 xl:col-span-8 space-y-4">
        {/* Top Register Control Strip: Full-Width WAI-ARIA Underline Sub-Tabs */}
        <div className="border-b border-hairline/80">
          <div
            className="flex items-center gap-1 overflow-x-auto no-scrollbar"
            role="tablist"
            aria-label={pick('มุมมองหน้าขาย POS', 'ມຸມມອງໜ້າຂາຍ POS', 'POS register views')}
            onKeyDown={(e) =>
              handleTabListKeyDown(e, posVisibleTabIds, posSubView, setPosSubView, 'pos')
            }
          >
            <button
              id="pos-tab-STUDIO_CARDS"
              type="button"
              role="tab"
              aria-selected={posSubView === 'STUDIO_CARDS'}
              aria-controls="pos-panel-STUDIO_CARDS"
              tabIndex={posSubView === 'STUDIO_CARDS' ? 0 : -1}
              onClick={() => setPosSubView('STUDIO_CARDS')}
              className={`relative flex h-11 items-center gap-2 px-3 font-google-display text-[14px] font-semibold tracking-[0.15px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${posSubView === 'STUDIO_CARDS' ? 'text-primary' : 'text-ink-muted hover:text-ink'
                }`}
            >
              <LayoutGrid className="h-4 w-4" aria-hidden="true" />
              <span>{t('pos.tab.catalog')}</span>
              {posSubView === 'STUDIO_CARDS' && (
                <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
              )}
            </button>

            {bootstrap.profile !== 'HOSPITALITY' && (
              <button
                id="pos-tab-SCAN_LEDGER"
                type="button"
                role="tab"
                aria-selected={posSubView === 'SCAN_LEDGER'}
                aria-controls="pos-panel-SCAN_LEDGER"
                tabIndex={posSubView === 'SCAN_LEDGER' ? 0 : -1}
                onClick={() => setPosSubView('SCAN_LEDGER')}
                className={`relative flex h-11 items-center gap-2 px-3 font-google-display text-[14px] font-semibold tracking-[0.15px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${posSubView === 'SCAN_LEDGER' ? 'text-primary' : 'text-ink-muted hover:text-ink'
                  }`}
              >
                <List className="h-4 w-4" aria-hidden="true" />
                <span>{t('pos.tab.retailTable')}</span>
                {posSubView === 'SCAN_LEDGER' && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
                )}
              </button>
            )}

            <button
              id="pos-tab-HELD_BILLS"
              type="button"
              role="tab"
              aria-selected={posSubView === 'HELD_BILLS'}
              aria-controls="pos-panel-HELD_BILLS"
              tabIndex={posSubView === 'HELD_BILLS' ? 0 : -1}
              onClick={() => setPosSubView('HELD_BILLS')}
              className={`relative flex h-11 items-center gap-2 px-3 font-google-display text-[14px] font-semibold tracking-[0.15px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${posSubView === 'HELD_BILLS' ? 'text-primary' : 'text-ink-muted hover:text-ink'
                }`}
            >
              <PauseCircle className="h-4 w-4" aria-hidden="true" />
              <span>{t('pos.tab.heldBills')}</span>
              {heldBills.length > 0 && (
                <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-semibold text-primary-dark tabular-nums-google">
                  {heldBills.length}
                </span>
              )}
              {posSubView === 'HELD_BILLS' && (
                <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
              )}
            </button>

            {bootstrap.featureFlags.enableGuestQrOrdering && (
              <button
                id="pos-tab-QR_ORDERS"
                type="button"
                role="tab"
                aria-selected={posSubView === 'QR_ORDERS'}
                aria-controls="pos-panel-QR_ORDERS"
                tabIndex={posSubView === 'QR_ORDERS' ? 0 : -1}
                onClick={() => setPosSubView('QR_ORDERS')}
                className={`relative flex h-11 items-center gap-2 px-3 font-google-display text-[14px] font-semibold tracking-[0.15px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${posSubView === 'QR_ORDERS' ? 'text-primary' : 'text-ink-muted hover:text-ink'
                  }`}
              >
                <QrCode className="h-4 w-4" aria-hidden="true" />
                <span>{pick('ออเดอร์ QR', 'ອໍເດີ QR', 'QR Orders')}</span>
                {pendingQrOrdersCount + pendingServiceCallsCount > 0 && (
                  <span className="rounded-full bg-primary px-2 py-0.5 text-[11px] font-semibold text-white tabular-nums-google">
                    {pendingQrOrdersCount + pendingServiceCallsCount}
                  </span>
                )}
                {posSubView === 'QR_ORDERS' && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
                )}
              </button>
            )}

            <button
              id="pos-tab-ORDER_HISTORY"
              type="button"
              role="tab"
              aria-selected={posSubView === 'ORDER_HISTORY'}
              aria-controls="pos-panel-ORDER_HISTORY"
              tabIndex={posSubView === 'ORDER_HISTORY' ? 0 : -1}
              onClick={() => setPosSubView('ORDER_HISTORY')}
              className={`relative flex h-11 items-center gap-2 px-3 font-google-display text-[14px] font-semibold tracking-[0.15px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${posSubView === 'ORDER_HISTORY' ? 'text-primary' : 'text-ink-muted hover:text-ink'
                }`}
            >
              <History className="h-4 w-4" aria-hidden="true" />
              <span>{t('pos.tab.history')} ({bootstrap.recentOrders.length})</span>
              {posSubView === 'ORDER_HISTORY' && (
                <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
              )}
            </button>
          </div>
        </div>

        {/* Construction Materials Mode Strip (Customer, Project, Tier, Weight, Estimator & Delivery/AR) */}
        {bootstrap.profile === 'CONSTRUCTION' && isSellingCatalogView && (
          <ConstructionPosPanel
            outletId={outletId}
            bootstrap={bootstrap}
            currentUser={currentUser}
            cart={cart}
            setCart={setCart}
            cartTotalSatang={cartSummary.totalSatang}
            draft={constructionDraft}
            setDraft={setConstructionDraft}
            onToast={onToast}
          />
        )}

        {/* Context-Scoped Search Input + Category Filter Pills + Right-Aligned Scan Multiplier (F4) */}
        {isSellingCatalogView && (
          <div className="space-y-2.5">
            <div className="relative flex items-center">
              <Search className="pointer-events-none absolute left-4 h-4 w-4 text-ink-muted" aria-hidden="true" />
              <input
                ref={searchInputRef}
                data-scanner-allow="true"
                type="text"
                aria-label={pick('ค้นหาสินค้าหรือยิงบาร์โค้ด', 'ຄົ້ນຫາສິນຄ້າ ຫຼື ຍິງບາໂຄດ', 'Search catalog or scan barcode')}
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && searchQuery.trim()) {
                    const q = searchQuery.trim();
                    if (/^\d{8,14}$/.test(q) || sellableCatalog.length === 1) {
                      const targetCode =
                        /^\d{8,14}$/.test(q)
                          ? q
                          : (sellableCatalog[0]?.barcode ?? sellableCatalog[0]?.sku ?? q);
                      onScanBarcodeString(targetCode, scanMultiplier);
                      setScanMultiplier(1);
                      setSearchQuery('');
                    }
                  }
                }}
                placeholder={t('pos.searchPlaceholder')}
                className={`h-11 w-full rounded-full border border-hairline/90 bg-canvas pl-11 pr-36 sm:pr-52 text-[14px] sm:text-[15px] text-ink placeholder:text-ink-muted shadow-[0_1px_2px_rgba(16,24,40,0.03)] ${UI_INTERACTION.focusControl}`}
              />
              <div className="absolute right-2 flex items-center gap-1.5">
                {searchQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => setSearchQuery('')}
                    className={`flex h-9 w-9 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                )}
                <kbd className="hidden sm:inline-block rounded-md border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink-muted">
                  F2
                </kbd>
                <span
                  title={pick(
                    'จำนวนครั้งที่ระบบกันคีย์ไทย/ลาวหลุดจากปืนบาร์โค้ดอัตโนมัติ',
                    'ຈຳນວນຄັ້ງທີ່ລະບົບປ້ອງກັນຄີລາວ/ໄທຫຼຸດຈາກເຄື່ອງສະແກນ',
                    'Keyboard layout interference rollback count'
                  )}
                  className="rounded-full border border-hairline bg-surface-1 px-2.5 py-1 text-[11px] font-medium text-ink-muted tabular-nums-google"
                >
                  <span className="hidden sm:inline">
                    {pick('กันคีย์ไทย/ลาว ', 'ກັນຄີລາວ/ໄທ ', 'Layout Guard ')}
                  </span>
                  <span className="sm:hidden">{countryCode} </span>
                  {rollbackCount}
                </span>
              </div>
            </div>

            {/* Category Filter Pills (Left) + Scan Multiplier F4 (Right) — zero clipping! */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 overflow-x-auto no-scrollbar pb-0.5">
                <button
                  type="button"
                  onClick={() => setSelectedCategoryId('ALL')}
                  className={`min-h-[38px] shrink-0 rounded-full border px-4 font-google-display text-xs font-semibold tracking-[0.15px] ${UI_INTERACTION.focusButton} ${selectedCategoryId === 'ALL'
                    ? 'border-ink bg-ink text-white hover:bg-hero'
                    : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                    }`}
                >
                  {t('pos.allItems')}
                </button>
                {visibleCategories.map((cat) => {
                  const active = selectedCategoryId === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      onClick={() => setSelectedCategoryId(cat.id)}
                      className={`min-h-[38px] shrink-0 rounded-full border px-4 font-google-display text-xs font-medium tracking-[0.15px] ${UI_INTERACTION.focusButton} ${active
                        ? 'border-ink bg-ink text-white hover:bg-hero'
                        : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                        }`}
                    >
                      {cat.name}
                    </button>
                  );
                })}
              </div>

              {/* Pre-Scan Quantity Multiplier Pills (F4) — Right-aligned on Category Bar */}
              <div className="flex flex-wrap items-center gap-1 shrink-0">
                <span className="text-[11px] font-medium text-ink-muted mr-1">{t('pos.qtyMultiplier')}</span>
                {MULTIPLIER_PRESETS.map((mult) => {
                  const active = scanMultiplier === mult;
                  return (
                    <button
                      key={mult}
                      type="button"
                      onClick={() => setScanMultiplier(mult)}
                      className={`min-h-[32px] min-w-[38px] rounded-full border px-2.5 font-google-display text-xs font-semibold tabular-nums-google ${UI_INTERACTION.focusButton} ${active
                        ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                        : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                        }`}
                    >
                      ×{mult}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* ================================================================== */}
        {/* SUB-VIEW 1: FLOATING CUTOUT PRODUCT STUDIO GRID                    */}
        {/* ================================================================== */}
        <PosCatalogStudioGrid
          categoriesById={categoriesById}
          handleProductSelect={handleProductSelect}
          inCartQtyByVariant={inCartQtyByVariant}
          posSubView={posSubView}
          profile={bootstrap.profile}
          searchQuery={searchQuery}
          selectedCategoryId={selectedCategoryId}
          sellableCatalog={sellableCatalog}
          setSearchQuery={setSearchQuery}
          setSelectedCategoryId={setSelectedCategoryId}
        />

        {/* ================================================================== */}
        {/* SUB-VIEW 2: SUPERMARKET HIGH-SPEED SCAN LEDGER                     */}
        {/* ================================================================== */}
        <PosSupermarketScanLedger
          bootstrap={bootstrap}
          handleProductSelect={handleProductSelect}
          inCartQtyByVariant={inCartQtyByVariant}
          isLaos={isLaos}
          onScanBarcodeString={onScanBarcodeString}
          posSubView={posSubView}
          scanMultiplier={scanMultiplier}
          searchQuery={searchQuery}
          selectedCategoryId={selectedCategoryId}
          sellableCatalog={sellableCatalog}
          simulationModeEnabled={simulationModeEnabled}
        />

        {/* ================================================================== */}
        {/* SUB-VIEW 3: HELD BILLS (พักบิล / เรียกบิลคืน)                        */}
        {/* ================================================================== */}
        <PosHeldBillsView
          currentUser={currentUser}
          handleOpenVoidHeldBillModal={handleOpenVoidHeldBillModal}
          handleRecallHeldBill={handleRecallHeldBill}
          heldBills={heldBills}
          outletId={outletId}
          posSubView={posSubView}
          profile={bootstrap.profile}
          refreshServerHeldBills={refreshServerHeldBills}
          syncingHeldBills={syncingHeldBills}
        />

        {/* ================================================================== */}
        {/* SUB-VIEW 3B: LOCAL LAN QR TABLE ORDERING INBOX                      */}
        {/* ================================================================== */}
        {bootstrap.featureFlags.enableGuestQrOrdering && posSubView === 'QR_ORDERS' && (
          <QrOrderingInboxPanel
            outletId={outletId}
            bootstrap={bootstrap}
            guestOrders={qrGuestOrders}
            tableSessions={qrTableSessions}
            serviceCalls={qrServiceCalls}
            qrStatus={qrStatus}
            syncing={syncingQrOrders}
            onRefreshOrders={() => refreshQrGuestOrders(false)}
            onOpenTableQrModal={() => setTableQrModalOpen(true)}
            onAcceptedOrder={async () => {
              await Promise.all([
                refreshQrGuestOrders(false),
                refreshServerHeldBills(),
                onRefreshState(),
              ]);
            }}
            onToast={onToast}
          />
        )}

        {/* ================================================================== */}
        {/* SUB-VIEW 4: COMPLETED RECEIPTS, REPRINT & HISTORICAL-COST VOID      */}
        {/* ================================================================== */}
        <PosCompletedReceiptsView
          bootstrap={bootstrap}
          filteredOrderHistory={filteredOrderHistory}
          handleAuthorizedVoidOrder={handleAuthorizedVoidOrder}
          handleReprintOrder={handleReprintOrder}
          orderHistoryQuery={orderHistoryQuery}
          orderStatusFilter={orderStatusFilter}
          onToast={onToast}
          posSubView={posSubView}
          qrMethodLabel={qrMethodLabel}
          setOrderHistoryQuery={setOrderHistoryQuery}
          setOrderStatusFilter={setOrderStatusFilter}
          setVoidAuthContext={setVoidAuthContext}
        />
      </div>

      {/* ==================================================================== */}
      {/* RIGHT COLUMN (4 COLS): STICKY CUSTOMER DISPLAY HERO + REGISTER BILL  */}
      {/* ==================================================================== */}
        <PosCartSidebar
          activeHeldBillMeta={activeHeldBillMeta}
          allowedOrderTypes={allowedOrderTypes}
          bootstrap={bootstrap}
          cart={cart}
          cartSummary={cartSummary}
          currentUser={currentUser}
          discountInput={discountInput}
          discountInputRef={discountInputRef}
          discountMode={discountMode}
          editingCartKey={editingCartKey}
          editingQtyInput={editingQtyInput}
          executeFinalCheckout={executeFinalCheckout}
          fiscal={fiscal}
          getLineLockedMinMilli={getLineLockedMinMilli}
          handleHoldCurrentBill={handleHoldCurrentBill}
          handleOpenCartLineModifierEditor={handleOpenCartLineModifierEditor}
          handleOpenVoidHeldBillModal={handleOpenVoidHeldBillModal}
          handleReleaseActiveHeldBill={handleReleaseActiveHeldBill}
          handleRequestReduceOrRemoveCartLine={handleRequestReduceOrRemoveCartLine}
          handleSyncUpdatedHeldBillFromServer={handleSyncUpdatedHeldBillFromServer}
          hasLockedHeldLines={hasLockedHeldLines}
          heldBillHasNewerServerVersion={heldBillHasNewerServerVersion}
          heldBills={heldBills}
          isLaos={isLaos}
          lastCompletedSaleSummary={lastCompletedSaleSummary}
          lastPrintedReceipt={lastPrintedReceipt}
          onPrintLastA4Inv={(id) => void handlePrintLastA4Inv(id)}
          onResetConstructionDraft={() => setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT)}
          onToast={onToast}
          openCheckoutModal={openCheckoutModal}
          orderRefMeta={orderRefMeta}
          orderType={orderType}
          outletId={outletId}
          processingCheckout={processingCheckout}
          queueOrTableLabel={queueOrTableLabel}
          resolveVariantModifierGroups={resolveVariantModifierGroups}
          setCart={setCart}
          setConfirmAction={setConfirmAction}
          setDiscountInput={setDiscountInput}
          setDiscountMode={setDiscountMode}
          setEditingCartKey={setEditingCartKey}
          setEditingQtyInput={setEditingQtyInput}
          setLastCompletedSaleSummary={setLastCompletedSaleSummary}
          setOrderType={setOrderType}
          setQueueOrTableLabel={setQueueOrTableLabel}
          setReceiptModalOpen={setReceiptModalOpen}
          setTaxMode={setTaxMode}
          taxMode={taxMode}
          uid={uid}
          vatDisplayName={vatDisplayName}
        />

      {/* ==================================================================== */}
      {/* DIALOG 1: CAFE ROLE-BASED MODIFIER CUSTOMIZER (Google Clean Spec)    */}
      {/* ==================================================================== */}
        <PosModifierModal
          addVariantToCartDirect={addVariantToCartDirect}
          customizingVariant={customizingVariant}
          draftModIds={draftModIds}
          draftQtyInput={draftQtyInput}
          editingModifierCartKey={editingModifierCartKey}
          modifiersById={modifiersById}
          onToast={onToast}
          resolveVariantModifierGroups={resolveVariantModifierGroups}
          setCart={setCart}
          setCustomizingVariant={setCustomizingVariant}
          setDraftModIds={setDraftModIds}
          setDraftQtyInput={setDraftQtyInput}
          setEditingModifierCartKey={setEditingModifierCartKey}
          uid={uid}
        />

      {/* ==================================================================== */}
      {/* DIALOG 2: GOOGLE-SPEC TOUCH CASH NUMPAD + EMVCO QR + SPLIT PAYMENT   */}
      {/* ==================================================================== */}
        <PosCheckoutModal
          activeForeignCurrency={activeForeignCurrency}
          activeFxRateWholeLak={activeFxRateWholeLak}
          cartSummary={cartSummary}
          cashTenderCurrency={cashTenderCurrency}
          cashTenderedBahtInput={cashTenderedBahtInput}
          cashTenderedForeignSatangPreview={cashTenderedForeignSatangPreview}
          cashTenderedSatangPreview={cashTenderedSatangPreview}
          checkoutModalOpen={checkoutModalOpen}
          clearPromptPayQrState={clearPromptPayQrState}
          countryCode={countryCode}
          currencyCode={currencyCode}
          executeFinalCheckout={executeFinalCheckout}
          fiscal={fiscal}
          fxTenderEnabled={fxTenderEnabled}
          handleCashNumpadPress={handleCashNumpadPress}
          handleSelectCashTenderCurrency={handleSelectCashTenderCurrency}
          handleVerifySlipStep1={handleVerifySlipStep1}
          isLaos={isLaos}
          laoSenderBankCode={laoSenderBankCode}
          loadPromptPayQr={loadPromptPayQr}
          moneyInput={moneyInput}
          paymentTab={paymentTab}
          processingCheckout={processingCheckout}
          qrCrcHex={qrCrcHex}
          qrDataUrl={qrDataUrl}
          qrMethodLabel={qrMethodLabel}
          qrPayloadText={qrPayloadText}
          setCashNumpadPristine={setCashNumpadPristine}
          setCashTenderedBahtInput={setCashTenderedBahtInput}
          setCheckoutModalOpen={setCheckoutModalOpen}
          setLaoSenderBankCode={setLaoSenderBankCode}
          setPaymentTab={setPaymentTab}
          setSlipMiniQrInput={setSlipMiniQrInput}
          setSlipVerificationModal={setSlipVerificationModal}
          setSplitCashBahtInput={setSplitCashBahtInput}
          setSplitCashTenderedBahtInput={setSplitCashTenderedBahtInput}
          setSplitSecondMethod={setSplitSecondMethod}
          simulationModeEnabled={simulationModeEnabled}
          slipMiniQrInput={slipMiniQrInput}
          slipVerificationModal={slipVerificationModal}
          splitCashBahtInput={splitCashBahtInput}
          splitCashTenderedBahtInput={splitCashTenderedBahtInput}
          splitCashSatang={splitCashSatang}
          splitCashTenderedSatang={splitCashTenderedSatang}
          splitCashChangeSatang={splitCashChangeSatang}
          splitRemainingSatang={splitRemainingSatang}
          splitSecondMethod={splitSecondMethod}
          taxMode={taxMode}
          uid={uid}
          vatDisplayName={vatDisplayName}
        />

      {/* ==================================================================== */}
      {/* DIALOG 3: 203-DPI CANVAS THAI RASTER & 80mm/58mm RECEIPT MODAL       */}
      {/* ==================================================================== */}
        <PosReceiptPreviewModal
          canvasRasterStats={canvasRasterStats}
          handleReprintOrder={handleReprintOrder}
          lastPrintedReceipt={lastPrintedReceipt}
          onToast={onToast}
          printPaperWidthMm={printPaperWidthMm}
          receiptModalOpen={receiptModalOpen}
          receiptViewMode={receiptViewMode}
          setPrintPaperWidthMm={setPrintPaperWidthMm}
          setReceiptModalOpen={setReceiptModalOpen}
          setReceiptViewMode={setReceiptViewMode}
          uid={uid}
        />

      <VoidOrderAuthModal
        open={Boolean(voidAuthContext)}
        order={voidAuthContext?.summary ?? null}
        currentUser={currentUser}
        profile={bootstrap.profile}
        onClose={() => setVoidAuthContext(null)}
        onVoidAuthorized={async (params) => {
          if (!voidAuthContext) return;
          await voidAuthContext.onConfirmVoid(params);
        }}
      />

      <ModalDialog
        open={Boolean(discountOverridePending)}
        canDismiss={!discountOverrideBusy}
        onClose={() => {
          if (!discountOverrideBusy) {
            setDiscountOverridePending(null);
            setDiscountOverridePin('');
            setDiscountOverrideError(null);
          }
        }}
        labelledBy={`${uid}-discount-override-title`}
        maxWidthClass="max-w-md"
      >
        <div className="border-b border-hairline px-5 py-4">
          <h2
            id={`${uid}-discount-override-title`}
            className="font-google-display text-[17px] font-medium text-ink"
          >
            {pick(
              'อนุมัติส่วนลดเกิน 10% (Manager PIN)',
              'ອະນຸມັດສ່ວນຫຼຸດເກີນ 10% (Manager PIN)',
              'Approve >10% Bill Discount (Manager PIN)'
            )}
          </h2>
        </div>
        <form
          className="p-5 space-y-4 text-xs"
          onSubmit={(e) => {
            e.preventDefault();
            if (!discountOverridePending || discountOverrideBusy) return;
            const pin = discountOverridePin.trim();
            if (!pin) {
              setDiscountOverrideError(
                pick(
                  'กรุณากรอกรหัส PIN ผู้จัดการหรือเจ้าของร้าน',
                  'ກະລຸນາປ້ອນລະຫັດ PIN ຜູ້ຈັດການ ຫຼື ເຈົ້າຂອງຮ້ານ',
                  'Please enter Manager or Owner PIN'
                )
              );
              return;
            }
            setDiscountOverrideBusy(true);
            setDiscountOverrideError(null);
            const pending = discountOverridePending;
            void posTransport
              .verifyManagerOverridePin(pin, 'POS_CHECKOUT')
              .then(async (verified) => {
                setDiscountOverridePending(null);
                setDiscountOverridePin('');
                setDiscountOverrideError(null);
                setDiscountOverrideBusy(false);
                await executeFinalCheckout(
                  pending.method,
                  pending.verifiedSlipRaw,
                  pending.instantExactCash,
                  verified.overrideToken
                );
              })
              .catch((err) => {
                setDiscountOverrideError(err instanceof Error ? err.message : String(err));
                setDiscountOverrideBusy(false);
              });
          }}
        >
          <div className="rounded-[4px] border border-hairline bg-surface-1 p-3.5 space-y-1">
            <div className="font-medium text-ink">
              {pick(
                'ส่วนลดท้ายบิลเกินสิทธิ์แคชเชียร์ (10%) ต้องได้รับอนุมัติจากผู้จัดการ/เจ้าของร้าน',
                'ສ່ວນຫຼຸດທ້າຍບິນເກີນສິດແຄັດເຊຍ (10%) ຕ້ອງໄດ້ຮັບອະນຸມັດຈາກຜູ້ຈັດການ/ເຈົ້າຂອງຮ້ານ',
                'Bill discount exceeds the 10% cashier limit and requires Manager/Owner approval.'
              )}
            </div>
            {discountOverridePending && (
              <div className="text-ink-muted tabular-nums-google">
                {pick('ส่วนลด', 'ສ່ວນຫຼຸດ', 'Discount')}:{' '}
                <strong className="text-ink">{money(discountOverridePending.discountSatang)}</strong>{' '}
                / {pick('ยอดก่อนลด', 'ຍອດກ່ອນຫຼຸດ', 'Subtotal')}{' '}
                <strong className="text-ink">{money(discountOverridePending.subtotalSatang)}</strong>
              </div>
            )}
          </div>
          <div>
            <label htmlFor={`${uid}-discount-override-pin`} className="block font-medium text-ink-muted mb-1">
              {pick('รหัส PIN ผู้จัดการ / เจ้าของร้าน', 'ລະຫັດ PIN ຜູ້ຈັດການ / ເຈົ້າຂອງຮ້ານ', 'Manager / Owner PIN')}
            </label>
            <input
              id={`${uid}-discount-override-pin`}
              type="password"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={discountOverridePin}
              onChange={(e) => {
                setDiscountOverridePin(e.target.value);
                if (discountOverrideError) setDiscountOverrideError(null);
              }}
              placeholder="••••••"
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-base tracking-[0.25em] text-ink ${UI_INTERACTION.focusControl}`}
            />
          </div>
          {discountOverrideError && (
            <div role="alert" className="rounded-[4px] border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {discountOverrideError}
            </div>
          )}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={discountOverrideBusy}
              onClick={() => {
                setDiscountOverridePending(null);
                setDiscountOverridePin('');
                setDiscountOverrideError(null);
              }}
              className={`h-10 rounded-[48px] border border-hairline bg-canvas px-4 text-xs font-medium text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={discountOverrideBusy || !discountOverridePin.trim()}
              className={`h-10 rounded-[48px] bg-primary px-5 text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {discountOverrideBusy
                ? pick('กำลังตรวจสอบ PIN...', 'ກຳລັງກວດສອບ PIN...', 'Verifying PIN...')
                : pick('อนุมัติ & ชำระเงิน', 'ອະນຸມັດ & ຊຳລະເງິນ', 'Approve & Checkout')}
            </button>
          </div>
        </form>
      </ModalDialog>

      <TableQrSlipModal
        open={tableQrModalOpen}
        outletId={outletId}
        bootstrap={bootstrap}
        currentUser={currentUser}
        tableSessions={qrTableSessions}
        onClose={() => setTableQrModalOpen(false)}
        onSessionsChanged={() => refreshQrGuestOrders(false)}
        onToast={onToast}
      />

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title ?? ''}
        description={confirmAction?.description ?? ''}
        confirmLabel={confirmAction?.confirmLabel ?? t('common.confirm')}
        tone={confirmAction?.tone ?? 'danger'}
        busy={confirmBusy}
        onCancel={() => {
          if (!confirmBusy) setConfirmAction(null);
        }}
        onConfirm={() => {
          if (!confirmAction) return;
          setConfirmBusy(true);
          Promise.resolve(confirmAction.onConfirm())
            .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'))
            .finally(() => {
              setConfirmBusy(false);
              setConfirmAction(null);
            });
        }}
      />
    </div>
  );
};
