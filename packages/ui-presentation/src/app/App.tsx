import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Lock,
  Printer,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import {
  matchesScaleBarcodePlu,
  parseScaleBarcodeEan13,
} from '../../../hal-drivers/src/scanner/mod.ts';
import { formatMilliUnitsToQtyString } from '../../../shared-contracts/src/fixed-point.ts';
import { convertSoldPackToBaseMilli } from '../../../shared-contracts/src/construction.ts';
import {
  DEFAULT_TH_FISCAL_CONFIG,
  formatMoney,
  normalizeLocaleCode,
  type LocaleCode,
} from '../../../shared-contracts/src/currency.ts';
import type { CheckoutOrderRequest } from '../../../shared-contracts/src/ipc-commands.ts';
import { posTransport, setPosRequestLocale, setPosSessionToken } from './api/pos-transport.ts';
import { I18nProvider, pickLocaleText, translateKey } from './i18n/index.tsx';
import { AppSidebar } from './components/AppSidebar.tsx';
import {
  DEFAULT_CONSTRUCTION_POS_DRAFT,
  type ConstructionPosDraftState,
} from './components/ConstructionPosPanel.tsx';
import { PinLockModal } from './components/PinLockModal.tsx';
import { PosRegisterWorkspace } from './components/PosRegisterWorkspace.tsx';
import { UI_INTERACTION, WorkspaceSkeleton } from './components/ui/UiPrimitives.tsx';
import { ensureThermalFontsReady } from './utils/thai-canvas-rasterizer.ts';

const FirstRunWizardModal = lazy(() =>
  import('./components/FirstRunWizardModal.tsx').then((m) => ({ default: m.FirstRunWizardModal }))
);
const HilSimulatorDrawer = lazy(() =>
  import('./components/HilSimulatorDrawer.tsx').then((m) => ({ default: m.HilSimulatorDrawer }))
);
const KdsWorkspace = lazy(() =>
  import('./components/KdsWorkspace.tsx').then((m) => ({ default: m.KdsWorkspace }))
);
const WarehouseWorkspace = lazy(() =>
  import('./components/WarehouseWorkspace.tsx').then((m) => ({ default: m.WarehouseWorkspace }))
);
const BomStudioWorkspace = lazy(() =>
  import('./components/BomStudioWorkspace.tsx').then((m) => ({ default: m.BomStudioWorkspace }))
);
const ShiftAndReportsWorkspace = lazy(() =>
  import('./components/ShiftAndReportsWorkspace.tsx').then((m) => ({
    default: m.ShiftAndReportsWorkspace,
  }))
);
const SystemSettingsWorkspace = lazy(() =>
  import('./components/SystemSettingsWorkspace.tsx').then((m) => ({
    default: m.SystemSettingsWorkspace,
  }))
);
const ConstructionDocsWorkspace = lazy(() =>
  import('./components/ConstructionDocsWorkspace.tsx').then((m) => ({
    default: m.ConstructionDocsWorkspace,
  }))
);
const ConstructionArWorkspace = lazy(() =>
  import('./components/ConstructionArWorkspace.tsx').then((m) => ({
    default: m.ConstructionArWorkspace,
  }))
);
import {
  type GlobalScannerRoutingMode,
  useGlobalBarcodeScanner,
} from './hooks/useGlobalBarcodeScanner.ts';
import type {
  ActiveHeldBillMeta,
  BootstrapPayload,
  CartItem,
  PrintedReceiptPreview,
  QuotationDto,
  StaffUserDto,
  TaxMode,
  WorkspaceTabId,
} from './types.ts';
import {
  isKdsTicketInProfileDomain,
  isVariantInProfileDomain,
} from './utils/profile-domain.ts';
import {
  ACTIVE_SESSION_USER_STORAGE_KEY,
  canViewExpectedDrawerCash,
  getAllowedTabsForRole,
  getDefaultTabForRole,
  SIMULATION_MODE_STORAGE_KEY,
} from './utils/rbac.ts';

interface ToastNotification {
  id: number;
  message: string;
  tone: 'success' | 'warn' | 'error';
}

const ACTIVE_OUTLET_STORAGE_KEY = 'rube_pos_v3_active_outlet_id';
const LAST_UI_LOCALE_STORAGE_KEY = 'rube_pos_v3_last_ui_locale';
const SIDEBAR_EXPANDED_STORAGE_KEY = 'rube_pos_v3_sidebar_expanded';

const LOCKED_TERMINAL_FALLBACK_USER: StaffUserDto = {
  id: 'LOCKED-TERMINAL',
  username: 'locked',
  displayName: 'LOCKED',
  role: 'CASHIER',
  active: false,
  createdAt: '',
};

interface PreBurstInputSnapshot {
  el: HTMLInputElement | null;
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
}

function captureInputSnapshot(
  el: Element | null,
  attrName: 'scannerAllow' | 'scannerSlipAllow',
  fallbackValue: string
): PreBurstInputSnapshot {
  if (el instanceof HTMLInputElement && el.dataset[attrName] === 'true') {
    return {
      el,
      value: el.value,
      selectionStart: el.selectionStart,
      selectionEnd: el.selectionEnd,
    };
  }
  return {
    el: null,
    value: fallbackValue,
    selectionStart: null,
    selectionEnd: null,
  };
}

function restoreInputSnapshotDom(snap: PreBurstInputSnapshot): void {
  const { el, value, selectionStart, selectionEnd } = snap;
  if (!el || !document.contains(el)) return;
  el.value = value;
  if (selectionStart !== null && selectionEnd !== null) {
    try {
      el.setSelectionRange(selectionStart, selectionEnd);
    } catch {
      // ignore selection errors on unsupported input types
    }
    window.setTimeout(() => {
      if (
        document.contains(el) &&
        document.activeElement === el &&
        el.value === value
      ) {
        try {
          el.setSelectionRange(selectionStart, selectionEnd);
        } catch {
          // ignore
        }
      }
    }, 0);
  }
}

export const App: React.FC = () => {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null);
  const [activeOutletId, setActiveOutletId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(ACTIVE_OUTLET_STORAGE_KEY) || 'OUTLET-HQ';
    } catch {
      return 'OUTLET-HQ';
    }
  });
  const [activeTab, setActiveTab] = useState<WorkspaceTabId>('POS');
  const [pendingQuotationToLoad, setPendingQuotationToLoad] = useState<QuotationDto | null>(null);
  const [sidebarExpanded, setSidebarExpanded] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_EXPANDED_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState<boolean>(false);
  const [currentUser, setCurrentUser] = useState<StaffUserDto | null>(null);
  const [isTerminalLocked, setIsTerminalLocked] = useState<boolean>(true);
  const [pinModalOpen, setPinModalOpen] = useState<boolean>(false);
  const [hilDrawerOpen, setHilDrawerOpen] = useState<boolean>(false);
  const [hilDrawerLoaded, setHilDrawerLoaded] = useState<boolean>(false);
  const [overrideLocale, setOverrideLocale] = useState<LocaleCode | undefined>(undefined);

  const [simulationModeEnabled, setSimulationModeEnabled] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(SIMULATION_MODE_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });

  const [cart, setCart] = useState<CartItem[]>([]);
  const [constructionDraft, setConstructionDraft] = useState<ConstructionPosDraftState>(
    DEFAULT_CONSTRUCTION_POS_DRAFT
  );
  const [activeHeldBillMeta, setActiveHeldBillMeta] = useState<ActiveHeldBillMeta | null>(null);
  const [posOrderType, setPosOrderType] = useState<CheckoutOrderRequest['orderType']>('TAKEAWAY');
  const [posQueueOrTableLabel, setPosQueueOrTableLabel] = useState<string>('');
  const [posTaxMode, setPosTaxMode] = useState<TaxMode>(DEFAULT_TH_FISCAL_CONFIG.defaultTaxMode);
  const [posDiscountMode, setPosDiscountMode] = useState<'BAHT' | 'PERCENT'>('BAHT');
  const [posDiscountInput, setPosDiscountInput] = useState<string>('0');
  const [searchQuery, setSearchQuery] = useState('');
  const [rollbackCount, setRollbackCount] = useState(0);
  const [liveStaffPendingDraftsCount, setLiveStaffPendingDraftsCount] = useState<number>(0);
  const [lastPrintedReceipt, setLastPrintedReceipt] = useState<PrintedReceiptPreview | null>(null);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [bootError, setBootError] = useState<string | null>(null);

  // Context-aware 2D scanner routing bridge for POS Checkout Slip Mini-QR
  const [posScannerRoutingMode, setPosScannerRoutingMode] =
    useState<GlobalScannerRoutingMode>('POS_CART');
  const slipQrScannedHandlerRef = useRef<((qrRaw: string) => void) | null>(null);
  const slipFirstCharRollbackRef = useRef<(() => void) | null>(null);
  const slipBeforeSnapshotRef = useRef<(() => void) | null>(null);

  const scaleScanSeqRef = useRef(0);
  const bootstrapSeqRef = useRef(0);
  const localeSwitchSeqRef = useRef(0);
  const skipNextBootstrapEffectRef = useRef(false);
  const preLoginLocaleDirtyRef = useRef(false);
  const currentUserRef = useRef<StaffUserDto | null>(null);
  currentUserRef.current = currentUser;
  const lastAuthenticatedUserIdRef = useRef<string | null>(null);
  const bootstrapRef = useRef<BootstrapPayload | null>(null);
  bootstrapRef.current = bootstrap;
  const cartRef = useRef<CartItem[]>([]);
  cartRef.current = cart;
  const constructionDraftRef = useRef<ConstructionPosDraftState>(constructionDraft);
  constructionDraftRef.current = constructionDraft;
  const activeHeldBillMetaRef = useRef<ActiveHeldBillMeta | null>(null);
  activeHeldBillMetaRef.current = activeHeldBillMeta;
  const posOrderTypeRef = useRef<CheckoutOrderRequest['orderType']>(posOrderType);
  posOrderTypeRef.current = posOrderType;
  const posQueueOrTableLabelRef = useRef<string>(posQueueOrTableLabel);
  posQueueOrTableLabelRef.current = posQueueOrTableLabel;
  const posTaxModeRef = useRef<TaxMode>(posTaxMode);
  posTaxModeRef.current = posTaxMode;
  const posDiscountModeRef = useRef<'BAHT' | 'PERCENT'>(posDiscountMode);
  posDiscountModeRef.current = posDiscountMode;
  const posDiscountInputRef = useRef<string>(posDiscountInput);
  posDiscountInputRef.current = posDiscountInput;
  const prevProfileInitRef = useRef<string | null>(null);
  const prevFiscalDefaultKeyRef = useRef<string | null>(null);
  const searchQueryRef = useRef(searchQuery);
  searchQueryRef.current = searchQuery;

  // Keep live staff pending drafts badge synced from bootstrap
  useEffect(() => {
    if (bootstrap) {
      setLiveStaffPendingDraftsCount(bootstrap.staffPendingDraftsCount ?? 0);
    }
  }, [bootstrap]);

  // Background badge polling (every 12s) when Staff Mobile Scanner is running and user has Warehouse access
  const staffScannerRunning = Boolean(bootstrap?.staffScannerStatus?.running);
  const canPollStaffDrafts =
    !isTerminalLocked &&
    staffScannerRunning &&
    (currentUser?.role === 'OWNER' ||
      currentUser?.role === 'MANAGER' ||
      currentUser?.role === 'WAREHOUSE');

  useEffect(() => {
    if (!canPollStaffDrafts) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void posTransport
        .getStaffScannerState()
        .then((res) => {
          if (!cancelled) {
            setLiveStaffPendingDraftsCount(res.pendingCount);
          }
        })
        .catch(() => {
          // Silent background poll — ignore transient errors
        });
    }, 12_000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [canPollStaffDrafts]);
  const searchPreBurstSnapshotRef = useRef<PreBurstInputSnapshot | null>(null);

  const [cachedStartupLocale] = useState<LocaleCode>(() => {
    try {
      return normalizeLocaleCode(window.localStorage.getItem(LAST_UI_LOCALE_STORAGE_KEY), 'th');
    } catch {
      return 'th';
    }
  });
  const activeFiscalConfig = bootstrap?.fiscalConfig ?? DEFAULT_TH_FISCAL_CONFIG;
  const activeUiLocale: LocaleCode =
    overrideLocale ?? (bootstrap ? activeFiscalConfig.uiLocale : cachedStartupLocale);

  useEffect(() => {
    setPosRequestLocale(activeUiLocale);
    try {
      window.localStorage.setItem(LAST_UI_LOCALE_STORAGE_KEY, activeUiLocale);
    } catch {
      // ignore storage restrictions
    }
  }, [activeUiLocale]);

  // Synchronize SPA document.title with active workspace tab (WCAG 2.4.2)
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const tabKeyMap: Record<WorkspaceTabId, Parameters<typeof translateKey>[0]> = {
      POS: 'nav.pos',
      KDS: bootstrap?.profile === 'CONSTRUCTION' ? 'nav.yardPicking' : 'nav.kds',
      WAREHOUSE: 'nav.warehouse',
      BOM: bootstrap?.profile === 'CONSTRUCTION' ? 'nav.constructionAssemblies' : 'nav.bom',
      CONSTRUCTION_DOCS: 'nav.constructionDocs',
      CONSTRUCTION_AR: 'nav.constructionAr',
      SHIFTS_REPORTS: 'nav.shifts',
      SETTINGS: 'nav.settings',
    };
    const tabTitle = translateKey(tabKeyMap[activeTab], activeUiLocale);
    const appTitle = translateKey('app.windowTitle', activeUiLocale);
    document.title = `${tabTitle} — ${appTitle}`;
  }, [activeTab, activeUiLocale, bootstrap?.profile]);

  useEffect(() => {
    if (!bootstrap) return;
    if (prevProfileInitRef.current !== bootstrap.profile) {
      prevProfileInitRef.current = bootstrap.profile;
      if (!activeHeldBillMetaRef.current && cartRef.current.length === 0) {
        setPosOrderType(
          bootstrap.profile === 'RETAIL' || bootstrap.profile === 'CONSTRUCTION'
            ? 'RETAIL'
            : bootstrap.profile === 'HOSPITALITY'
              ? 'DINE_IN'
              : 'TAKEAWAY'
        );
      }
    }
    const fiscalKey = `${activeFiscalConfig.countryCode}:${activeFiscalConfig.defaultTaxMode}`;
    if (prevFiscalDefaultKeyRef.current !== fiscalKey) {
      prevFiscalDefaultKeyRef.current = fiscalKey;
      if (!activeHeldBillMetaRef.current) {
        setPosTaxMode(activeFiscalConfig.defaultTaxMode);
      }
    }
  }, [activeFiscalConfig.countryCode, activeFiscalConfig.defaultTaxMode, bootstrap]);

  const resetActiveDraftBillState = useCallback((clearCartLines: boolean) => {
    setActiveHeldBillMeta(null);
    setConstructionDraft(DEFAULT_CONSTRUCTION_POS_DRAFT);
    setPosQueueOrTableLabel('');
    setPosDiscountInput('0');
    setPosDiscountMode('BAHT');
    const curBoot = bootstrapRef.current;
    if (curBoot) {
      setPosOrderType(
        curBoot.profile === 'RETAIL' || curBoot.profile === 'CONSTRUCTION'
          ? 'RETAIL'
          : curBoot.profile === 'HOSPITALITY'
            ? 'DINE_IN'
            : 'TAKEAWAY'
      );
      setPosTaxMode((curBoot.fiscalConfig ?? DEFAULT_TH_FISCAL_CONFIG).defaultTaxMode);
    }
    if (clearCartLines) {
      setCart([]);
    }
  }, []);

  const parkOrReleaseHeldBillOnServer = useCallback(
    async (
      targetOutletId: string,
      meta: ActiveHeldBillMeta,
      actorUserId?: string,
      actorDisplayName?: string
    ) => {
      const curBoot = bootstrapRef.current;
      const curCart = cartRef.current;
      const serverBill = curBoot?.heldBills?.find((b) => b.id === meta.id);
      const hasAdditions =
        !serverBill ||
        curCart.some(
          (c) =>
            !c.heldLineLocked ||
            c.quantityMilli > Math.max(1, c.lockedMinQtyMilli ?? c.quantityMilli)
        ) ||
        posDiscountInputRef.current !== (serverBill.discountInput ?? '0') ||
        posTaxModeRef.current !== serverBill.taxMode;

      try {
        if (hasAdditions && curCart.length > 0) {
          const cleanCart = curCart.map(({ unavailableReason: _omit, ...rest }) => rest);
          await posTransport.saveHeldBill({
            outletId: targetOutletId,
            actorUserId: actorUserId ?? 'USR-CASHIER-01',
            claimToken: meta.claimToken,
            bill: {
              id: meta.id,
              outletId: targetOutletId,
              referenceLabel: posQueueOrTableLabelRef.current.trim() || meta.referenceLabel,
              orderType: posOrderTypeRef.current,
              taxMode: posTaxModeRef.current,
              discountMode: posDiscountModeRef.current,
              discountInput: posDiscountInputRef.current,
              cart: cleanCart,
              totalSatang: serverBill?.totalSatang ?? 0,
              heldByName: serverBill?.heldByName ?? actorDisplayName ?? 'Staff',
              heldAtIso: serverBill?.heldAtIso ?? new Date().toISOString(),
            },
          });
          return;
        }
      } catch {
        // Fall through to claim release so claim is never orphaned on version mismatch
      }
      await posTransport
        .releaseHeldBillClaim({
          outletId: targetOutletId,
          id: meta.id,
          claimToken: meta.claimToken,
        })
        .catch(() => {});
    },
    []
  );

  const tNav = useCallback(
    (key: Parameters<typeof translateKey>[0]) => translateKey(key, activeUiLocale),
    [activeUiLocale]
  );

  const pickApp = useCallback(
    (thText: string, loText: string, enText: string) =>
      pickLocaleText(activeUiLocale, thText, loText, enText),
    [activeUiLocale]
  );

  const handleToggleSidebarExpanded = useCallback(() => {
    setSidebarExpanded((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_EXPANDED_STORAGE_KEY, next ? 'true' : 'false');
      } catch {
        // ignore storage restrictions
      }
      return next;
    });
  }, []);

  const handleToggleSimulationMode = useCallback((enabled: boolean) => {
    setSimulationModeEnabled(enabled);
    if (!enabled) {
      setHilDrawerOpen(false);
    }
    try {
      window.localStorage.setItem(SIMULATION_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // ignore storage restrictions
    }
  }, []);

  const pushToast = useCallback(
    (message: string, tone: 'success' | 'warn' | 'error' = 'success') => {
      const id = Date.now() + Math.floor(Math.random() * 1000);
      setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4200);
    },
    []
  );

  const refreshBootstrap = useCallback(
    async (overrideOutletId?: string): Promise<void> => {
      const mySeq = ++bootstrapSeqRef.current;
      const requestedOutlet = overrideOutletId ?? activeOutletId;
      const maxAttempts = 5;
      let lastError: unknown = null;
      for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        if (mySeq !== bootstrapSeqRef.current) return;
        try {
          let data = await posTransport.getBootstrap(requestedOutlet, true);
          if (mySeq !== bootstrapSeqRef.current) return;
          if (
            data.onboarded &&
            data.outlets.length > 0 &&
            !data.outlets.some((o) => o.id === requestedOutlet)
          ) {
            const fallbackId =
              data.outlets.find((o) => o.id === 'OUTLET-HQ')?.id ?? data.outlets[0]!.id;
            if (fallbackId !== activeOutletId) {
              skipNextBootstrapEffectRef.current = true;
            }
            setActiveOutletId(fallbackId);
            try {
              window.localStorage.setItem(ACTIVE_OUTLET_STORAGE_KEY, fallbackId);
            } catch {
              // ignore
            }
            data = await posTransport.getBootstrap(fallbackId, true);
            if (mySeq !== bootstrapSeqRef.current) return;
          }
          bootstrapRef.current = data;
          setBootstrap(data);
          setBootError(null);
          if (data.isSessionAuthenticated === false) {
            setPosSessionToken(null);
            try {
              window.sessionStorage.removeItem(ACTIVE_SESSION_USER_STORAGE_KEY);
            } catch {
              // ignore
            }
            currentUserRef.current = null;
            setIsTerminalLocked(true);
            setCurrentUser(null);
            return;
          }
          const prevUser = currentUserRef.current;
          if (prevUser) {
            const refreshed = data.staffUsers.find((u) => u.id === prevUser.id && u.active);
            if (refreshed) {
              currentUserRef.current = refreshed;
              setCurrentUser(refreshed);
            } else {
              currentUserRef.current = null;
              setCurrentUser(null);
              setIsTerminalLocked(true);
              try {
                window.sessionStorage.removeItem(ACTIVE_SESSION_USER_STORAGE_KEY);
              } catch {
                // ignore
              }
            }
          } else {
            let matchedSessionUser: StaffUserDto | null = null;
            try {
              const storedId = window.sessionStorage.getItem(ACTIVE_SESSION_USER_STORAGE_KEY);
              if (storedId) {
                matchedSessionUser =
                  data.staffUsers.find((u) => u.id === storedId && u.active) ?? null;
              }
            } catch {
              // ignore sessionStorage restrictions
            }
            if (matchedSessionUser) {
              currentUserRef.current = matchedSessionUser;
              lastAuthenticatedUserIdRef.current = matchedSessionUser.id;
              setCurrentUser(matchedSessionUser);
              setIsTerminalLocked(false);
            } else {
              currentUserRef.current = null;
              setCurrentUser(null);
            }
          }
          return;
        } catch (err) {
          if (mySeq !== bootstrapSeqRef.current) return;
          lastError = err;
          if (attempt < maxAttempts) {
            await new Promise((resolve) => window.setTimeout(resolve, 600));
            if (mySeq !== bootstrapSeqRef.current) return;
          }
        }
      }
      if (mySeq !== bootstrapSeqRef.current) return;
      setBootError(lastError instanceof Error ? lastError.message : String(lastError));
    },
    [activeOutletId]
  );

  useEffect(() => {
    void ensureThermalFontsReady();
  }, []);

  useEffect(() => {
    if (skipNextBootstrapEffectRef.current) {
      skipNextBootstrapEffectRef.current = false;
      return;
    }
    void refreshBootstrap();
  }, [refreshBootstrap]);

  useEffect(() => {
    const onSessionExpired = () => {
      const hadHeldBill = activeHeldBillMetaRef.current !== null;
      bootstrapSeqRef.current += 1;
      currentUserRef.current = null;
      try {
        window.sessionStorage.removeItem(ACTIVE_SESSION_USER_STORAGE_KEY);
      } catch {
        // ignore
      }
      if (hadHeldBill) {
        resetActiveDraftBillState(true);
      }
      setCurrentUser(null);
      setPinModalOpen(false);
      setHilDrawerOpen(false);
      setIsTerminalLocked(true);
      pushToast(
        pickApp(
          'เซสชันหมดอายุหรือถูกยกเลิก กรุณากดรหัส PIN เข้าใช้งานใหม่',
          'ເຊສຊັນໝົດອາຍຸ ຫຼື ຖືກຍົກເລີກ ກະລຸນາປ້ອນລະຫັດ PIN ເຂົ້າໃຊ້ງານໃໝ່',
          'Session expired or revoked. Please enter your PIN to sign in again.'
        ),
        'warn'
      );
    };
    window.addEventListener('rube-pos-session-expired', onSessionExpired);
    return () => window.removeEventListener('rube-pos-session-expired', onSessionExpired);
  }, [pickApp, pushToast, resetActiveDraftBillState]);

  const handleSwitchOutlet = useCallback(
    async (nextOutletId: string) => {
      if (!nextOutletId || nextOutletId === activeOutletId) return;
      const switchEpoch = ++bootstrapSeqRef.current;
      const prevOutletId = activeOutletId;
      const prevMeta = activeHeldBillMetaRef.current;
      const prevActor = currentUserRef.current;
      const releasePromise = prevMeta
        ? parkOrReleaseHeldBillOnServer(
            prevOutletId,
            prevMeta,
            prevActor?.id,
            prevActor?.displayName
          )
        : Promise.resolve();
      skipNextBootstrapEffectRef.current = true;
      setActiveOutletId(nextOutletId);
      resetActiveDraftBillState(true);
      try {
        window.localStorage.setItem(ACTIVE_OUTLET_STORAGE_KEY, nextOutletId);
      } catch {
        // ignore
      }
      await releasePromise;
      await refreshBootstrap(nextOutletId);
      if (bootstrapSeqRef.current !== switchEpoch + 1) return;
      const outletList = bootstrapRef.current?.outlets ?? [];
      const outletName =
        outletList.find((o) => o.id === nextOutletId)?.name ?? nextOutletId;
      pushToast(
        pickApp(
          `สลับสาขาประจำเครื่องเป็น "${outletName}" เรียบร้อยแล้ว`,
          `ປ່ຽນສາຂາປະຈຳເຄື່ອງເປັນ "${outletName}" ສຳເລັດແລ້ວ`,
          `Switched active outlet to "${outletName}"`
        ),
        'success'
      );
    },
    [
      activeOutletId,
      bootstrap?.outlets,
      parkOrReleaseHeldBillOnServer,
      pickApp,
      pushToast,
      refreshBootstrap,
      resetActiveDraftBillState,
    ]
  );

  const handleLockTerminal = useCallback(async () => {
    const prevMeta = activeHeldBillMetaRef.current;
    const prevOutletId = activeOutletId;
    const prevActor = currentUserRef.current;
    const parkPromise = prevMeta
      ? parkOrReleaseHeldBillOnServer(
          prevOutletId,
          prevMeta,
          prevActor?.id,
          prevActor?.displayName
        )
      : Promise.resolve();
    bootstrapSeqRef.current += 1;
    currentUserRef.current = null;
    try {
      window.sessionStorage.removeItem(ACTIVE_SESSION_USER_STORAGE_KEY);
    } catch {
      // ignore
    }
    if (prevMeta) {
      resetActiveDraftBillState(true);
    }
    setCurrentUser(null);
    setPinModalOpen(false);
    setHilDrawerOpen(false);
    setIsTerminalLocked(true);
    await parkPromise;
    void posTransport.logoutSession();
  }, [activeOutletId, parkOrReleaseHeldBillOnServer, resetActiveDraftBillState]);

  const handleUserAuthenticated = useCallback(
    async (user: StaffUserDto) => {
      const prevAuthedUserId = lastAuthenticatedUserIdRef.current;
      const switchedStaff = Boolean(prevAuthedUserId && prevAuthedUserId !== user.id);
      lastAuthenticatedUserIdRef.current = user.id;
      const prevMeta = switchedStaff ? activeHeldBillMetaRef.current : null;
      const releasePromise = prevMeta
        ? parkOrReleaseHeldBillOnServer(activeOutletId, prevMeta, user.id, user.displayName)
        : Promise.resolve();

      bootstrapSeqRef.current += 1;
      currentUserRef.current = user;
      if (switchedStaff) {
        resetActiveDraftBillState(true);
      }
      setCurrentUser(user);
      setIsTerminalLocked(false);
      setPinModalOpen(false);
      try {
        window.sessionStorage.setItem(ACTIVE_SESSION_USER_STORAGE_KEY, user.id);
      } catch {
        // ignore
      }
      if (bootstrap) {
        const allowed = getAllowedTabsForRole(user.role, bootstrap.featureFlags);
        setActiveTab((curTab) =>
          allowed.includes(curTab)
            ? curTab
            : getDefaultTabForRole(user.role, bootstrap.featureFlags)
        );
      }
      await releasePromise;
      const pendingPreLoginLocale = preLoginLocaleDirtyRef.current ? overrideLocale : undefined;
      if (pendingPreLoginLocale && bootstrap?.onboarded) {
        setPosRequestLocale(pendingPreLoginLocale);
        void posTransport
          .updateUiLocale({ uiLocale: pendingPreLoginLocale })
          .then(() => {
            preLoginLocaleDirtyRef.current = false;
            setOverrideLocale(undefined);
            return refreshBootstrap();
          })
          .catch(() => {
            void refreshBootstrap();
          });
      } else {
        void refreshBootstrap();
      }
      pushToast(
        pickApp(
          `เข้าใช้งานในชื่อ ${user.displayName} (${user.role})`,
          `ເຂົ້າໃຊ້ງານໃນຊື່ ${user.displayName} (${user.role})`,
          `Signed in as ${user.displayName} (${user.role})`
        ),
        'success'
      );
    },
    [
      activeOutletId,
      bootstrap,
      overrideLocale,
      parkOrReleaseHeldBillOnServer,
      pickApp,
      pushToast,
      refreshBootstrap,
      resetActiveDraftBillState,
    ]
  );

  const handleScanBarcodeIntoCart = useCallback(
    (barcode: string, multiplierCount = 1) => {
      if (!bootstrap) return;
      const trimmed = barcode.trim();
      if (!trimmed) return;
      const mult = Math.max(1, multiplierCount);

      // 1. Supermarket Scale Barcode (Prefix 20-29) — strictly profile-scoped POS domain
      const activeFiscal = bootstrap.fiscalConfig ?? DEFAULT_TH_FISCAL_CONFIG;
      const posDomainCatalog = bootstrap.catalogDetailed.filter((v) =>
        isVariantInProfileDomain(v, bootstrap.profile, 'POS')
      );
      if (bootstrap.featureFlags.enableScaleBarcodeParser && /^\d{13}$/.test(trimmed)) {
        const prefixCheck = parseScaleBarcodeEan13(trimmed, undefined, {
          enforceCheckDigit: true,
          priceEmbeddedMultiplier: activeFiscal.scalePriceEmbeddedMultiplier,
        });
        if (prefixCheck.checkDigitValid === false && /^2[0-9]/.test(trimmed)) {
          pushToast(
            pickApp(
              `บาร์โค้ดตราชั่ง "${trimmed}" มีเลขตรวจสอบ (Check Digit) ไม่ถูกต้อง — กรุณาสแกนใหม่`,
              `ບາໂຄ້ດຊິງຊັ່ງ "${trimmed}" ມີ Check Digit ບໍ່ຖືກຕ້ອງ — ກະລຸນາສະແກນໃໝ່`,
              `Scale barcode "${trimmed}" failed EAN-13 check digit validation`
            ),
            'error'
          );
          return;
        }
        if (prefixCheck.isScaleBarcode && prefixCheck.sku) {
          const matchedScaleItem = posDomainCatalog.find(
            (v) => v.isWeightedScale && matchesScaleBarcodePlu(v, prefixCheck.sku!)
          );
          if (matchedScaleItem) {
            if (!matchedScaleItem.active) {
              pushToast(
                pickApp(
                  `รายการ "${matchedScaleItem.itemName}" ถูกพักการขายชั่วคราว — ไม่สามารถเพิ่มลงบิลได้`,
                  `ລາຍການ "${matchedScaleItem.itemName}" ຖືກພັກການຂາຍຊົ່ວຄາວ`,
                  `Item "${matchedScaleItem.itemName}" is currently paused`
                ),
                'warn'
              );
              return;
            }
            const fullParsed = parseScaleBarcodeEan13(trimmed, matchedScaleItem.priceSatang, {
              enforceCheckDigit: true,
              priceEmbeddedMultiplier: activeFiscal.scalePriceEmbeddedMultiplier,
            });
            const singleQtyMilli =
              fullParsed.mode === 'WEIGHT_EMBEDDED'
                ? (fullParsed.weightMilliKg ?? 0)
                : (fullParsed.computedWeightMilliFromPrice ?? 0);
            const singleOverrideSatang =
              fullParsed.mode === 'PRICE_EMBEDDED' ? (fullParsed.totalPriceSatang ?? 0) : undefined;
            if (
              singleQtyMilli <= 0 ||
              (singleOverrideSatang !== undefined && singleOverrideSatang <= 0)
            ) {
              pushToast(
                pickApp(
                  `ป้ายตราชั่ง "${matchedScaleItem.itemName}" มีน้ำหนักหรือราคาเป็น 0 — กรุณาชั่งใหม่`,
                  `ປ້າຍຊິງຊັ່ງ "${matchedScaleItem.itemName}" ມີນ້ຳໜັກ ຫຼື ລາຄາເປັນ 0`,
                  `Scale label for "${matchedScaleItem.itemName}" has zero weight or price`
                ),
                'error'
              );
              return;
            }
            const qtyMilli = singleQtyMilli * mult;
            const overrideLineTotalSatang =
              singleOverrideSatang !== undefined ? singleOverrideSatang * mult : undefined;
            const multSuffix = mult > 1 ? ` ×${mult}` : '';
            const badge =
              fullParsed.mode === 'WEIGHT_EMBEDDED'
                ? `Prefix ${fullParsed.prefix} · ${formatMilliUnitsToQtyString(qtyMilli, matchedScaleItem.unitName)}${multSuffix}`
                : `Prefix ${fullParsed.prefix} · ${formatMoney(overrideLineTotalSatang ?? 0, activeFiscal.currencyCode)}${multSuffix}`;

            const cartKey = `${matchedScaleItem.id}::SCALE-${Date.now()}-${++scaleScanSeqRef.current}`;
            setCart((prev) => [
              ...prev,
              {
                cartKey,
                variantId: matchedScaleItem.id,
                itemName: matchedScaleItem.itemName,
                variantName: matchedScaleItem.variantName,
                sku: matchedScaleItem.sku,
                unitName: matchedScaleItem.unitName,
                quantityMilli: qtyMilli,
                unitPriceSatang: matchedScaleItem.priceSatang,
                selectedModifierIds: [],
                isWeightedScale: true,
                scaleBadgeText: badge,
                ...(overrideLineTotalSatang !== undefined ? { overrideLineTotalSatang } : {}),
              },
            ]);
            const qtyLabel = formatMilliUnitsToQtyString(qtyMilli, matchedScaleItem.unitName);
            pushToast(
              pickApp(
                `สแกนตราชั่ง: ${matchedScaleItem.itemName} (${qtyLabel})`,
                `ສະແກນຊິງຊັ່ງ: ${matchedScaleItem.itemName} (${qtyLabel})`,
                `Scale scanned: ${matchedScaleItem.itemName} (${qtyLabel})`
              ),
              !matchedScaleItem.isComposite && matchedScaleItem.inStockMilli <= 0
                ? 'warn'
                : 'success'
            );
            return;
          }
        }
      }

      // 2. Standard EAN/UPC/SKU Lookup — strictly profile-scoped POS domain (blocks cross-mode & CAT-RAW items)
      const matched = posDomainCatalog.find(
        (v) => v.barcode === trimmed || v.sku.toLowerCase() === trimmed.toLowerCase()
      );
      if (!matched) {
        if (bootstrap.profile === 'CONSTRUCTION') {
          void posTransport
            .findUomPackByBarcode(trimmed)
            .then((packRes) => {
              const pack = packRes.pack;
              if (!pack) {
                pushToast(
                  pickApp(
                    `ไม่พบรหัสบาร์โค้ด "${trimmed}" ในทะเบียนสินค้าหรือหน่วยแพ็ก`,
                    `ບໍ່ພົບລະຫັດບາໂຄດ "${trimmed}" ໃນທະບຽນສິນຄ້າ`,
                    `Barcode "${trimmed}" was not found in catalog or UOM packs`
                  ),
                  'warn'
                );
                return;
              }
              if (!pack.active || !pack.canSell) {
                pushToast(
                  pickApp(
                    `หน่วยแพ็ก "${pack.uomName}" ปิดการขายหรือไม่เปิดขายหน้าร้าน`,
                    `ໜ່ວຍແພັກ "${pack.uomName}" ປິດການຂາຍໜ້າຮ້ານ`,
                    `UOM pack "${pack.uomName}" is not enabled for POS sales`
                  ),
                  'warn'
                );
                return;
              }
              const baseVar = posDomainCatalog.find((v) => v.id === pack.variantId);
              if (!baseVar || !baseVar.active) {
                pushToast(
                  pickApp(
                    `สินค้าหลักของแพ็ก "${pack.uomName}" ถูกพักการขายชั่วคราว`,
                    `ສິນຄ້າຫຼັກຂອງແພັກ "${pack.uomName}" ຖືກພັກການຂາຍ`,
                    `Base product for UOM pack "${pack.uomName}" is currently paused`
                  ),
                  'warn'
                );
                return;
              }
              const activeTier = constructionDraftRef.current.requestedPriceTier;
              const packTierPrice =
                activeTier === 'WHOLESALE' && pack.wholesalePriceSatang !== null
                  ? pack.wholesalePriceSatang
                  : activeTier === 'CONTRACTOR' && pack.contractorPriceSatang !== null
                    ? pack.contractorPriceSatang
                    : pack.retailPriceSatang;
              const soldQtyMilli = mult * 1_000;
              const baseQtyMilli = convertSoldPackToBaseMilli(soldQtyMilli, pack.conversionFactorMilli);
              const cartKey = `${baseVar.id}::PACK-${pack.id}`;
              setCart((prev) => {
                const idx = prev.findIndex((c) => c.cartKey === cartKey);
                if (idx >= 0) {
                  const copy = [...prev];
                  const cur = copy[idx]!;
                  const nextSoldQty = (cur.soldQtyMilli ?? cur.quantityMilli) + soldQtyMilli;
                  copy[idx] = {
                    ...cur,
                    soldQtyMilli: nextSoldQty,
                    quantityMilli: convertSoldPackToBaseMilli(nextSoldQty, pack.conversionFactorMilli),
                  };
                  return copy;
                }
                return [
                  ...prev,
                  {
                    cartKey,
                    variantId: baseVar.id,
                    itemName: baseVar.itemName,
                    variantName: baseVar.variantName,
                    sku: baseVar.sku,
                    unitName: pack.uomName,
                    quantityMilli: baseQtyMilli,
                    unitPriceSatang: packTierPrice,
                    selectedModifierIds: [],
                    isWeightedScale: false,
                    uomPackId: pack.id,
                    soldUomName: pack.uomName,
                    soldQtyMilli,
                    soldUnitPriceSatang: packTierPrice,
                    conversionFactorMilli: pack.conversionFactorMilli,
                  },
                ];
              });
              pushToast(
                pickApp(
                  `สแกนหน่วยแพ็ก: ${baseVar.itemName} (${mult} ${pack.uomName})`,
                  `ສະແກນໜ່ວຍແພັກ: ${baseVar.itemName} (${mult} ${pack.uomName})`,
                  `Scanned UOM pack: ${baseVar.itemName} (${mult} ${pack.uomName})`
                ),
                'success'
              );
            })
            .catch((err) => {
              pushToast(
                err instanceof Error ? err.message : String(err),
                'error'
              );
            });
          return;
        }
        pushToast(
          pickApp(
            `ไม่พบรหัสบาร์โค้ด "${trimmed}" ในทะเบียนสินค้า`,
            `ບໍ່ພົບລະຫັດບາໂຄດ "${trimmed}" ໃນທະບຽນສິນຄ້າ`,
            `Barcode "${trimmed}" was not found in the catalog`
          ),
          'warn'
        );
        return;
      }
      if (!matched.active) {
        pushToast(
          pickApp(
            `รายการ "${matched.itemName}" ถูกพักการขายชั่วคราว — ไม่สามารถเพิ่มลงบิลได้`,
            `ລາຍການ "${matched.itemName}" ຖືກພັກການຂາຍຊົ່ວຄາວ — ບໍ່ສາມາດເພີ່ມລົງບິນໄດ້`,
            `Item "${matched.itemName}" is currently paused and cannot be added`
          ),
          'warn'
        );
        return;
      }

      const addedQtyMilli = mult * 1_000;
      const cartKey = `${matched.id}::`;
      setCart((prev) => {
        const idx = prev.findIndex((c) => c.cartKey === cartKey);
        if (idx >= 0) {
          const copy = [...prev];
          const cur = copy[idx]!;
          copy[idx] = { ...cur, quantityMilli: cur.quantityMilli + addedQtyMilli };
          return copy;
        }
        return [
          ...prev,
          {
            cartKey,
            variantId: matched.id,
            itemName: matched.itemName,
            variantName: matched.variantName,
            sku: matched.sku,
            unitName: matched.unitName,
            quantityMilli: addedQtyMilli,
            unitPriceSatang: matched.priceSatang,
            selectedModifierIds: [],
            isWeightedScale: matched.isWeightedScale,
          },
        ];
      });

      if (!matched.isComposite && matched.inStockMilli <= 0) {
        pushToast(
          pickApp(
            `"${matched.itemName}" สต็อกในระบบเหลือ 0 — เพิ่มลงบิลแล้ว (โปรดตรวจสอบสินค้าหน้าร้าน)`,
            `"${matched.itemName}" ສະຕັອກໃນລະບົບເຫຼືອ 0 — ເພີ່ມລົງບິນແລ້ວ (ກະລຸນາກວດສອບສິນຄ້າໜ້າຮ້ານ)`,
            `"${matched.itemName}" has 0 stock recorded — added to bill (please verify physical shelf)`
          ),
          'warn'
        );
      } else {
        pushToast(
          pickApp(
            `เพิ่ม "${matched.itemName}" ×${mult} ลงบิลขายแล้ว`,
            `ເພີ່ມ "${matched.itemName}" ×${mult} ລົງບິນຂາຍແລ້ວ`,
            `Added "${matched.itemName}" ×${mult} to bill`
          ),
          'success'
        );
      }
    },
    [bootstrap, pickApp, pushToast]
  );

  const activeUser: StaffUserDto = useMemo(() => {
    if (isTerminalLocked) {
      return LOCKED_TERMINAL_FALLBACK_USER;
    }
    if (currentUser) {
      return currentUser;
    }
    return (
      bootstrap?.staffUsers.find((u) => u.id === 'USR-CASHIER-01' && u.active) ??
      bootstrap?.staffUsers.find((u) => u.role === 'CASHIER' && u.active) ??
      LOCKED_TERMINAL_FALLBACK_USER
    );
  }, [bootstrap?.staffUsers, currentUser, isTerminalLocked]);

  const allowedTabs = useMemo(
    () =>
      bootstrap
        ? getAllowedTabsForRole(activeUser.role, bootstrap.featureFlags)
        : (['POS'] as WorkspaceTabId[]),
    [activeUser.role, bootstrap]
  );

  useEffect(() => {
    if (!bootstrap) return;
    if (!allowedTabs.includes(activeTab)) {
      setActiveTab(getDefaultTabForRole(activeUser.role, bootstrap.featureFlags));
    }
  }, [activeTab, activeUser.role, allowedTabs, bootstrap]);

  const effectiveScannerMode: GlobalScannerRoutingMode = useMemo(() => {
    if (
      !bootstrap?.onboarded ||
      isTerminalLocked ||
      pinModalOpen ||
      hilDrawerOpen ||
      !allowedTabs.includes('POS') ||
      activeTab !== 'POS'
    ) {
      return 'BLOCKED';
    }
    return posScannerRoutingMode;
  }, [
    activeTab,
    allowedTabs,
    bootstrap?.onboarded,
    hilDrawerOpen,
    isTerminalLocked,
    pinModalOpen,
    posScannerRoutingMode,
  ]);

  useGlobalBarcodeScanner({
    enabled: Boolean(bootstrap?.featureFlags.enableGlobalBarcodeScanner),
    scannerMode: effectiveScannerMode,
    onBarcodeScanned: (code) => {
      if (!allowedTabs.includes('POS')) return;
      setActiveTab('POS');
      handleScanBarcodeIntoCart(code, 1);
    },
    onSlipQrScanned: (qrRaw) => {
      slipQrScannedHandlerRef.current?.(qrRaw);
    },
    onBeforeFirstCharSnapshot: () => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      searchPreBurstSnapshotRef.current = captureInputSnapshot(
        activeEl,
        'scannerAllow',
        searchQueryRef.current
      );
    },
    onFirstCharRollback: () => {
      const snap = searchPreBurstSnapshotRef.current;
      searchPreBurstSnapshotRef.current = null;
      if (snap) {
        restoreInputSnapshotDom(snap);
        setSearchQuery(snap.value);
      } else {
        setSearchQuery(searchQueryRef.current);
      }
      setRollbackCount((c) => c + 1);
    },
    onBeforeSlipFirstCharSnapshot: () => {
      slipBeforeSnapshotRef.current?.();
    },
    onSlipFirstCharRollback: () => {
      slipFirstCharRollbackRef.current?.();
      setRollbackCount((c) => c + 1);
    },
  });

  if (bootError) {
    return (
      <div className="min-h-screen bg-canvas text-ink flex items-center justify-center p-6">
        <div className="max-w-md w-full rounded-[8px] border border-hairline bg-canvas p-8 space-y-4 text-center">
          <AlertTriangle className="h-10 w-10 text-primary mx-auto" />
          <h1 className="font-google-display text-[24px] font-normal">
            {tNav('nav.bootErrorTitle')}
          </h1>
          <p className="text-sm text-ink-muted">{bootError}</p>
          <button
            type="button"
            onClick={() => void refreshBootstrap()}
            className={`h-[50px] rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {tNav('nav.retryConnect')}
          </button>
        </div>
      </div>
    );
  }

  if (!bootstrap) {
    return (
      <div className="min-h-screen bg-canvas text-ink-muted flex items-center justify-center">
        <div className="flex items-center gap-3 font-google-display text-base">
          <RefreshCw className="h-5 w-5 animate-spin text-primary" />
          {tNav('nav.loading')}
        </div>
      </div>
    );
  }

  const handleChangeUiLocale = async (nextLocale: LocaleCode) => {
    const seq = ++localeSwitchSeqRef.current;
    setPosRequestLocale(nextLocale);
    setOverrideLocale(nextLocale);
    try {
      if (bootstrap.onboarded && !isTerminalLocked) {
        preLoginLocaleDirtyRef.current = false;
        await posTransport.updateUiLocale({ uiLocale: nextLocale });
        if (seq !== localeSwitchSeqRef.current) return;
        await refreshBootstrap();
        if (seq !== localeSwitchSeqRef.current) return;
        setOverrideLocale(undefined);
      } else {
        preLoginLocaleDirtyRef.current = true;
      }
    } catch {
      if (seq === localeSwitchSeqRef.current) {
        preLoginLocaleDirtyRef.current = true;
      }
    }
  };

  if (!bootstrap.onboarded || bootstrap.isPreviewWizard) {
    return (
      <I18nProvider
        fiscalConfig={activeFiscalConfig}
        overrideLocale={overrideLocale}
        onChangeLocale={handleChangeUiLocale}
      >
        <Suspense
          fallback={
            <div className="min-h-dvh flex items-center justify-center bg-canvas text-sm text-ink-muted">
              {pickApp('กำลังโหลดตัวช่วยตั้งค่าเริ่มต้น...', 'ກຳລັງໂຫຼດຕົວຊ່ວຍຕັ້ງຄ່າເລີ່ມຕົ້ນ...', 'Loading setup wizard...')}
            </div>
          }
        >
          <FirstRunWizardModal
          open={true}
          isPreviewMode={Boolean(bootstrap.isPreviewWizard)}
          initialStoreSettings={bootstrap.storeSettings}
          initialPrinterConfig={bootstrap.printerConfig}
          onCompleted={async (ownerUser) => {
            bootstrapSeqRef.current += 1;
            currentUserRef.current = ownerUser;
            preLoginLocaleDirtyRef.current = false;
            setOverrideLocale(undefined);
            try {
              window.sessionStorage.setItem(ACTIVE_SESSION_USER_STORAGE_KEY, ownerUser.id);
            } catch {
              // ignore
            }
            await refreshBootstrap();
            setCurrentUser(ownerUser);
            setIsTerminalLocked(false);
            pushToast(
              pickLocaleText(
                bootstrapRef.current?.fiscalConfig?.uiLocale ?? activeUiLocale,
                'ตั้งค่าเครื่องจุดขายเสร็จสมบูรณ์ พร้อมใช้งานจริง!',
                'ຕັ້ງຄ່າເຄື່ອງ POS ສຳເລັດແລ້ວ ພ້ອມໃຊ້ງານຈິງ!',
                'POS setup completed and ready for production!'
              ),
              'success'
            );
          }}
          onCancelPreview={
            bootstrap.isPreviewWizard || bootstrap.staffUsers.length > 0
              ? async () => {
                  await posTransport.setPreviewFirstRunWizard(false);
                  await refreshBootstrap();
                }
              : undefined
          }
        />
        </Suspense>
      </I18nProvider>
    );
  }

  const showExpectedDrawerInHeader =
    !isTerminalLocked && canViewExpectedDrawerCash(activeUser.role);
  const showHilBenchButton =
    !isTerminalLocked && simulationModeEnabled && activeUser.role === 'OWNER';
  const canSwitchOutlet =
    !isTerminalLocked &&
    (activeUser.role === 'OWNER' || activeUser.role === 'MANAGER' || activeUser.role === 'WAREHOUSE');
  const isBackgroundInert = isTerminalLocked || pinModalOpen || hilDrawerOpen;

  const navItems: Array<{
    id: WorkspaceTabId;
    label: string;
    badge?: string | number | undefined;
    hidden?: boolean | undefined;
  }> = [
    {
      id: 'POS',
      label: tNav('nav.pos'),
      badge: !isTerminalLocked && cart.length > 0 ? cart.length : undefined,
      hidden: !allowedTabs.includes('POS'),
    },
    {
      id: 'KDS',
      label: bootstrap.profile === 'CONSTRUCTION' ? tNav('nav.yardPicking') : tNav('nav.kds'),
      badge: (() => {
        if (isTerminalLocked) return undefined;
        const scopedCount = (bootstrap.kdsTickets ?? []).filter((tk) =>
          isKdsTicketInProfileDomain(tk, bootstrap.profile)
        ).length;
        return scopedCount > 0 ? scopedCount : undefined;
      })(),
      hidden: !allowedTabs.includes('KDS'),
    },
    {
      id: 'CONSTRUCTION_DOCS',
      label: tNav('nav.constructionDocs'),
      hidden: !allowedTabs.includes('CONSTRUCTION_DOCS'),
    },
    {
      id: 'CONSTRUCTION_AR',
      label: tNav('nav.constructionAr'),
      hidden: !allowedTabs.includes('CONSTRUCTION_AR'),
    },
    {
      id: 'WAREHOUSE',
      label: tNav('nav.warehouse'),
      badge:
        !isTerminalLocked && liveStaffPendingDraftsCount > 0
          ? liveStaffPendingDraftsCount
          : undefined,
      hidden: !allowedTabs.includes('WAREHOUSE'),
    },
    {
      id: 'BOM',
      label:
        bootstrap.profile === 'CONSTRUCTION'
          ? tNav('nav.constructionAssemblies')
          : tNav('nav.bom'),
      hidden: !allowedTabs.includes('BOM'),
    },
    {
      id: 'SHIFTS_REPORTS',
      label: tNav('nav.shifts'),
      hidden: !allowedTabs.includes('SHIFTS_REPORTS'),
    },
    {
      id: 'SETTINGS',
      label: tNav('nav.settings'),
      hidden: !allowedTabs.includes('SETTINGS'),
    },
  ];

  const handlePrinterQueueClick = () => {
    if (allowedTabs.includes('SETTINGS')) {
      setActiveTab('SETTINGS');
    } else {
      pushToast(
        pickApp(
          `เครื่องพิมพ์ค้างคิว ${bootstrap.printer?.pendingQueueLength ?? 0} ใบ — กรุณาตรวจสอบกระดาษความร้อนหรือฝาเครื่องพิมพ์`,
          `ເຄື່ອງພິມຄ້າງຄິວ ${bootstrap.printer?.pendingQueueLength ?? 0} ໃບ — ກະລຸນາກວດສອບເຈ້ຍຄວາມຮ້ອນ ຫຼື ຝາເຄື່ອງພິມ`,
          `Printer has ${bootstrap.printer?.pendingQueueLength ?? 0} queued receipt(s) — check paper roll or printer cover`
        ),
        'warn'
      );
    }
  };

  return (
    <I18nProvider
      fiscalConfig={activeFiscalConfig}
      overrideLocale={overrideLocale}
      onChangeLocale={handleChangeUiLocale}
    >
    <div
      style={
        {
          '--rube-sticky-top': bootstrap.upsBanner?.visible ? '54px' : '16px',
        } as React.CSSProperties
      }
      className="min-h-dvh flex flex-col bg-app-bg text-ink"
    >
      {/* Keyboard Skip Link to Main Workspace */}
      <a
        href="#rube-main-content"
        className="visually-hidden fixed top-3 left-3 z-50 rounded-[48px] bg-primary px-4 py-2 font-google-display text-xs font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
      >
        {tNav('nav.skipToContent')}
      </a>

      {/* Optional Full-Width Sticky UPS Power-Loss Alert Banner */}
      {bootstrap.upsBanner?.visible && (
        <div
          role="alert"
          inert={isBackgroundInert ? true : undefined}
          className="sticky top-0 z-40 bg-hero text-white px-4 lg:px-6 py-2.5 text-xs font-medium flex items-center justify-center gap-2 border-b border-hairline"
        >
          <AlertTriangle className="h-4 w-4 text-primary shrink-0" />
          <span>
            {bootstrap.upsBanner.severity === 'CRITICAL_LOW_BATTERY_LOCK'
              ? pickApp(
                  `วิกฤต: แบตเตอรี่ UPS เหลือ ${bootstrap.upsBanner.batteryChargePercent}% — ล็อกการบันทึกข้อมูลชั่วคราว (Read-Only) เพื่อป้องกันฐานข้อมูลเสียหาย`,
                  `ວິກິດ: ແບັດເຕີຣີ UPS ເຫຼືອ ${bootstrap.upsBanner.batteryChargePercent}% — ລັອກການບັນທຶກຂໍ້ມູນຊົ່ວຄາວ (Read-Only) ເພື່ອປ້ອງກັນຖານຂໍ້ມູນເສຍຫາຍ`,
                  `CRITICAL: UPS battery at ${bootstrap.upsBanner.batteryChargePercent}% — writes locked (Read-Only) to protect database integrity.`
                )
              : bootstrap.upsBanner.severity === 'WARNING_ON_BATTERY'
                ? pickApp(
                    `แจ้งเตือนไฟดับ: กำลังใช้ไฟสำรองจาก UPS (${bootstrap.upsBanner.batteryChargePercent}%) — บันทึก WAL Checkpoint ลงดิสก์เรียบร้อยแล้ว`,
                    `ແຈ້ງເຕືອນໄຟດັບ: ກຳລັງໃຊ້ໄຟສຳຮອງຈາກ UPS (${bootstrap.upsBanner.batteryChargePercent}%) — ບັນທຶກ WAL Checkpoint ລົງດິສກ໌ຮຽບຮ້ອຍແລ້ວ`,
                    `Power Alert: Running on UPS battery (${bootstrap.upsBanner.batteryChargePercent}%) — WAL checkpoint flushed to disk.`
                  )
                : bootstrap.upsBanner.headlineThai}
          </span>
        </div>
      )}

      {/* Main Horizontal App Shell: Left Vertical Sidebar (Icon Rail / Expanded) + Right Workspace Column */}
      <div className="flex flex-1 min-w-0 flex-col md:flex-row">
        <AppSidebar
          expanded={sidebarExpanded}
          onToggleExpanded={handleToggleSidebarExpanded}
          mobileOpen={mobileDrawerOpen}
          onSetMobileOpen={setMobileDrawerOpen}
          hasUpsBanner={Boolean(bootstrap.upsBanner?.visible)}
          inert={isBackgroundInert}
          bootstrap={bootstrap}
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          onSelectHome={() =>
            setActiveTab(getDefaultTabForRole(activeUser.role, bootstrap.featureFlags))
          }
          navItems={navItems}
          activeOutletId={activeOutletId}
          canSwitchOutlet={canSwitchOutlet}
          onSwitchOutlet={(nextId) => void handleSwitchOutlet(nextId)}
          activeUiLocale={activeUiLocale}
          onChangeUiLocale={(nextLoc) => void handleChangeUiLocale(nextLoc)}
          isTerminalLocked={isTerminalLocked}
          activeUser={activeUser}
          showExpectedDrawer={showExpectedDrawerInHeader}
          canAccessShifts={allowedTabs.includes('SHIFTS_REPORTS')}
          canAccessSettings={allowedTabs.includes('SETTINGS')}
          showHilBenchButton={showHilBenchButton}
          onOpenHilDrawer={() => {
            setHilDrawerLoaded(true);
            setHilDrawerOpen(true);
          }}
          onOpenPinModal={() => setPinModalOpen(true)}
          onLockTerminal={() => void handleLockTerminal()}
          onPrinterQueueClick={handlePrinterQueueClick}
        />

        {/* Right Content Column: Workspace Main Canvas + Compact Status Footer */}
        <div className="flex-1 min-w-0 flex flex-col">
          {/* Main Content Canvas: Soft #f6f8fa 3-Tier Workspace Backdrop so white elevated cards pop cleanly */}
          <main
            id="rube-main-content"
            tabIndex={-1}
            inert={isBackgroundInert ? true : undefined}
            className="flex-1 w-full bg-app-bg text-ink focus:outline-none flex flex-col"
          >
            <div
              className={
                !isTerminalLocked && activeTab === 'SETTINGS' && allowedTabs.includes('SETTINGS')
                  ? 'w-full flex-1 flex flex-col'
                  : 'max-w-[1680px] w-full mx-auto px-4 lg:px-5 py-4'
              }
            >
              {isTerminalLocked ? (
                <div className="rounded-[8px] border border-hairline bg-surface-1 py-20 px-6 text-center space-y-4">
                  <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-full bg-primary-soft text-primary-dark">
                    <Lock className="h-7 w-7" aria-hidden="true" />
                  </div>
                  <div className="space-y-1.5">
                    <h1 className="font-google-display text-[22px] font-normal text-ink">
                      {tNav('nav.lockedBannerTitle')}
                    </h1>
                    <p className="text-sm text-ink-muted">
                      {tNav('nav.lockedBannerHint')}
                    </p>
                  </div>
                </div>
              ) : (
                <>
                  {activeTab === 'POS' && allowedTabs.includes('POS') && (
                    <PosRegisterWorkspace
                      outletId={activeOutletId}
                      bootstrap={bootstrap}
                      currentUser={activeUser}
                      cart={cart}
                      setCart={setCart}
                      activeHeldBillMeta={activeHeldBillMeta}
                      setActiveHeldBillMeta={setActiveHeldBillMeta}
                      orderType={posOrderType}
                      setOrderType={setPosOrderType}
                      queueOrTableLabel={posQueueOrTableLabel}
                      setQueueOrTableLabel={setPosQueueOrTableLabel}
                      taxMode={posTaxMode}
                      setTaxMode={setPosTaxMode}
                      discountMode={posDiscountMode}
                      setDiscountMode={setPosDiscountMode}
                      discountInput={posDiscountInput}
                      setDiscountInput={setPosDiscountInput}
                      searchQuery={searchQuery}
                      setSearchQuery={setSearchQuery}
                      rollbackCount={rollbackCount}
                      onScanBarcodeString={handleScanBarcodeIntoCart}
                      lastPrintedReceipt={lastPrintedReceipt}
                      setLastPrintedReceipt={setLastPrintedReceipt}
                      simulationModeEnabled={simulationModeEnabled}
                      onScannerRoutingModeChange={setPosScannerRoutingMode}
                      onRegisterSlipScannerHandlers={(onSlipQr, onSlipRollback, onSlipBeforeSnapshot) => {
                        slipQrScannedHandlerRef.current = onSlipQr;
                        slipFirstCharRollbackRef.current = onSlipRollback;
                        slipBeforeSnapshotRef.current = onSlipBeforeSnapshot ?? null;
                      }}
                      onRefreshState={() => refreshBootstrap()}
                      onToast={pushToast}
                      constructionDraft={constructionDraft}
                      setConstructionDraft={setConstructionDraft}
                      pendingQuotationToLoad={pendingQuotationToLoad}
                      onClearPendingQuotation={() => setPendingQuotationToLoad(null)}
                    />
                  )}

                  {activeTab !== 'POS' && (
                    <Suspense fallback={<WorkspaceSkeleton tab={activeTab} />}>
                      {activeTab === 'KDS' && allowedTabs.includes('KDS') && (
                        <KdsWorkspace
                          outletId={activeOutletId}
                          profile={bootstrap.profile}
                          initialTickets={bootstrap.kdsTickets}
                          onRefreshBootstrap={() => refreshBootstrap()}
                          onToast={pushToast}
                        />
                      )}

                      {activeTab === 'CONSTRUCTION_DOCS' && allowedTabs.includes('CONSTRUCTION_DOCS') && (
                        <ConstructionDocsWorkspace
                          bootstrap={bootstrap}
                          activeUser={activeUser}
                          activeOutletId={activeOutletId}
                          onRefresh={() => refreshBootstrap()}
                          onNotify={pushToast}
                          onConvertQuotationToPosCart={(quotation) => {
                            setPendingQuotationToLoad(quotation);
                            setActiveTab('POS');
                          }}
                        />
                      )}

                      {activeTab === 'CONSTRUCTION_AR' && allowedTabs.includes('CONSTRUCTION_AR') && (
                        <ConstructionArWorkspace
                          bootstrap={bootstrap}
                          activeUser={activeUser}
                          activeOutletId={activeOutletId}
                          onRefresh={() => refreshBootstrap()}
                          onNotify={pushToast}
                        />
                      )}

                      {activeTab === 'WAREHOUSE' && allowedTabs.includes('WAREHOUSE') && (
                        <WarehouseWorkspace
                          outletId={activeOutletId}
                          bootstrap={bootstrap}
                          currentUser={activeUser}
                          pendingStaffDraftsCount={liveStaffPendingDraftsCount}
                          onPendingStaffDraftsCountChange={setLiveStaffPendingDraftsCount}
                          onRefreshState={() => refreshBootstrap()}
                          onToast={pushToast}
                        />
                      )}

                      {activeTab === 'BOM' && allowedTabs.includes('BOM') && (
                        <BomStudioWorkspace
                          outletId={activeOutletId}
                          bootstrap={bootstrap}
                          currentUser={activeUser}
                          simulationModeEnabled={simulationModeEnabled}
                          onRefreshState={() => refreshBootstrap()}
                          onToast={pushToast}
                        />
                      )}

                      {activeTab === 'SHIFTS_REPORTS' && allowedTabs.includes('SHIFTS_REPORTS') && (
                        <ShiftAndReportsWorkspace
                          outletId={activeOutletId}
                          bootstrap={bootstrap}
                          currentUser={activeUser}
                          onRefreshState={() => refreshBootstrap()}
                          onToast={pushToast}
                        />
                      )}

                      {activeTab === 'SETTINGS' && allowedTabs.includes('SETTINGS') && (
                        <SystemSettingsWorkspace
                          outletId={activeOutletId}
                          bootstrap={bootstrap}
                          currentUser={activeUser}
                          hasActiveCartItems={cart.length > 0}
                          simulationModeEnabled={simulationModeEnabled}
                          onToggleSimulationMode={handleToggleSimulationMode}
                          onClearLocaleOverride={() => {
                            preLoginLocaleDirtyRef.current = false;
                            setOverrideLocale(undefined);
                          }}
                          onRefreshState={() => refreshBootstrap()}
                          onToast={pushToast}
                        />
                      )}
                    </Suspense>
                  )}
                </>
              )}
            </div>
          </main>

          {/* Compact Crisp Status Footer */}
          <footer
            inert={isBackgroundInert ? true : undefined}
            className="border-t border-hairline/80 bg-canvas px-4 lg:px-5 py-2.5 text-[11px] text-ink-muted"
          >
            <div className="max-w-[1680px] mx-auto flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-4">
                <span className="font-semibold text-ink">{bootstrap.storeSettings?.storeName ?? ''}</span>
                <span>
                  {activeFiscalConfig.countryCode === 'LA'
                    ? `LA · ${activeFiscalConfig.currencyCode} (${activeFiscalConfig.currencySymbol})`
                    : `${tNav('nav.branchPrefix')} ${bootstrap.storeSettings?.outletCode ?? activeOutletId} (${bootstrap.storeSettings?.branchCode ?? '00000'})`}
                </span>
                <span>
                  {activeFiscalConfig.countryCode === 'LA'
                    ? tNav('nav.taxIdPrefix.LA')
                    : tNav('nav.taxIdPrefix.TH')}{' '}
                  {bootstrap.storeSettings?.taxId || '-'}
                </span>
                {!isTerminalLocked && bootstrap.ledgerInvariant && (
                  <span
                    className={`inline-flex items-center gap-1 font-medium ${
                      bootstrap.ledgerInvariant.valid ? 'text-success' : 'text-danger'
                    }`}
                  >
                    <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    {bootstrap.ledgerInvariant.valid ? tNav('nav.ledgerOk') : tNav('nav.ledgerErr')}
                  </span>
                )}
                <span className="inline-flex items-center gap-1 text-ink-soft">
                  <Printer className="h-3.5 w-3.5 text-primary" />
                  {tNav('nav.printerLabel')} ({bootstrap.printerConfig?.paperWidthMm ?? 80}mm):{' '}
                  {bootstrap.printer?.ready !== false
                    ? tNav('nav.printerReady')
                    : `${tNav('nav.printerOffline')} (${bootstrap.printer?.pendingQueueLength ?? 0})`}
                </span>
              </div>
              {allowedTabs.includes('POS') && (
                <div className="hidden lg:block text-ink-muted">{tNav('nav.shortcuts')}</div>
              )}
            </div>
          </footer>
        </div>
      </div>

      {/* Modals & Drawers */}
      <PinLockModal
        open={isTerminalLocked || pinModalOpen}
        canDismiss={!isTerminalLocked}
        staffUsers={bootstrap.staffUsers}
        currentUser={isTerminalLocked ? null : activeUser}
        simulationModeEnabled={simulationModeEnabled}
        onAuthenticated={handleUserAuthenticated}
        onClose={() => {
          if (!isTerminalLocked) {
            setPinModalOpen(false);
          }
        }}
      />

      {showHilBenchButton && (hilDrawerLoaded || hilDrawerOpen) && (
        <Suspense fallback={null}>
          <HilSimulatorDrawer
            open={hilDrawerOpen}
            onClose={() => setHilDrawerOpen(false)}
            bootstrap={bootstrap}
            lastPrintedReceipt={lastPrintedReceipt}
            onInjectScannedBarcodeToPos={(barcode) => {
              setRollbackCount((c) => c + 1);
              handleScanBarcodeIntoCart(barcode, 1);
            }}
            onRefreshState={() => refreshBootstrap()}
            onToast={pushToast}
          />
        </Suspense>
      )}

      {/* Non-Blocking Semantic Toast Stack (Bottom-Center of Left Workspace on POS — NEVER collides with Cart CTA Dock or Tabs!) */}
      <div
        role="region"
        aria-label={tNav('toast.regionAria')}
        aria-live="polite"
        className={`fixed bottom-12 z-[120] flex flex-col items-center gap-2 w-[min(92vw,28rem)] pointer-events-none ${
          activeTab === 'POS'
            ? 'left-1/2 -translate-x-1/2 lg:left-[calc(72px+((100vw-72px)*0.33))]'
            : 'left-1/2 -translate-x-1/2'
        }`}
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'error' ? 'alert' : 'status'}
            className={`pointer-events-auto w-full rounded-xl border px-4 py-2.5 text-xs sm:text-sm font-medium shadow-lg backdrop-blur-md transition-all duration-200 ${
              t.tone === 'error'
                ? 'border-danger/30 bg-danger-soft/95 text-danger'
                : t.tone === 'warn'
                  ? 'border-warning/35 bg-warning-soft/95 text-warning'
                  : 'border-success/25 bg-canvas/95 text-ink'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {t.tone === 'error' ? (
                <XCircle className="h-4 w-4 text-danger shrink-0 mt-0.5" aria-hidden="true" />
              ) : t.tone === 'warn' ? (
                <AlertTriangle
                  className="h-4 w-4 text-warning shrink-0 mt-0.5"
                  aria-hidden="true"
                />
              ) : (
                <CheckCircle2 className="h-4 w-4 text-success shrink-0 mt-0.5" aria-hidden="true" />
              )}
              <span className="leading-snug">
                {t.tone === 'warn' && (
                  <strong className="font-semibold mr-1">{tNav('toast.warnPrefix')}</strong>
                )}
                {t.tone === 'error' && (
                  <strong className="font-semibold mr-1">{tNav('toast.errorPrefix')}</strong>
                )}
                {t.message}
              </span>
            </div>
          </div>
        ))}
      </div>
    </div>
    </I18nProvider>
  );
};
