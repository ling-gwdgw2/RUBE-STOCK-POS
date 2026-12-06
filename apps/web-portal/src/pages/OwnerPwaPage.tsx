import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  EyeOff,
  Laptop,
  Loader2,
  LogOut,
  PackageOpen,
  Plus,
  QrCode,
  Receipt,
  ShieldCheck,
  Smartphone,
  Store,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react';
import { usePortalI18n, type PortalLocale } from '../i18n/portal-i18n.tsx';
import {
  LOCALE_OPTIONS,
  RubeFourColorMark,
} from '../components/PortalHeaderFooter.tsx';
import {
  BUTTON_BASE,
  BUTTON_VARIANTS,
  GoogleBrandGlyph,
  INPUT_CONTROL_CLASS,
  SELECT_CONTROL_CLASS,
} from '../components/ui.tsx';
import {
  claimPairingCodeWithCloud,
  deleteOwnerDevice,
  enableWebPushForOwnerDevice,
  ensureOwnerProfileDoc,
  IS_EMULATOR_MODE,
  isIosSafariBrowser,
  isRunningStandalonePwa,
  registerWithEmailPassword,
  revokeStoreTerminalWithCloud,
  signInWithEmailPassword,
  signInWithGooglePopup,
  signOutOwner,
  subscribeAuthState,
  subscribeForegroundPushMessages,
  subscribeOwnerDevices,
  subscribeOwnerProfile,
  subscribeOwnerStores,
  subscribeStoreDailySummaries,
  subscribeStoreEvents,
  subscribeStoreTerminals,
  updateDeviceAlertPrefs,
  updateOwnerPreferences,
  type DailySummaryRecord,
  type OwnerAlertPrefs,
  type OwnerDeviceRecord,
  type OwnerProfileRecord,
  type StoreEventRecord,
  type StoreSummaryRecord,
  type TerminalPublicRecord,
} from '../lib/firebase-client.ts';

interface BeforeInstallPromptEventLike extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface OwnerPwaPageProps {
  isStandaloneShell?: boolean;
}

const DEFAULT_ALERT_PREFS: OwnerAlertPrefs = {
  voidOrder: true,
  shiftClosed: true,
  lowStock: true,
  upsPowerAlert: true,
};

function readInitialPairParams(): { pairCode: string; storeParam: string; eventParam: string } {
  if (typeof window === 'undefined') return { pairCode: '', storeParam: '', eventParam: '' };
  const params = new URLSearchParams(window.location.search);
  return {
    pairCode: (params.get('pair') || '').replace(/[^0-9]/g, '').slice(0, 6),
    storeParam: params.get('store') || '',
    eventParam: params.get('event') || '',
  };
}

const AuthCheckSkeleton: React.FC<{ label: string }> = ({ label }) => (
  <div
    role="status"
    aria-busy="true"
    aria-label={label}
    className="mx-auto max-w-[460px] rounded-2xl border border-hairline bg-canvas p-6 sm:p-8 space-y-5 shadow-2xs animate-pulse"
  >
    <div className="flex flex-col items-center gap-3">
      <div className="h-12 w-12 rounded-full bg-surface-2" />
      <div className="h-6 w-56 rounded-lg bg-surface-2" />
      <div className="h-4 w-64 rounded bg-surface-1" />
    </div>
    <div className="h-11 w-full rounded-full bg-surface-2" />
    <div className="h-10 w-full rounded-full bg-surface-1" />
    <div className="space-y-3 pt-1">
      <div className="h-11 w-full rounded-lg bg-surface-1" />
      <div className="h-11 w-full rounded-lg bg-surface-1" />
      <div className="h-11 w-full rounded-full bg-surface-2" />
    </div>
  </div>
);

const StoreDataSkeleton: React.FC<{ label: string }> = ({ label }) => (
  <div role="status" aria-busy="true" aria-label={label} className="space-y-6 animate-pulse">
    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="rounded-2xl border border-hairline bg-canvas p-5 space-y-3">
          <div className="h-3.5 w-28 rounded bg-surface-2" />
          <div className="h-7 w-36 rounded-lg bg-surface-2" />
          <div className="h-3.5 w-24 rounded bg-surface-1" />
        </div>
      ))}
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <div className="lg:col-span-7 h-64 rounded-2xl border border-hairline bg-canvas" />
      <div className="lg:col-span-5 h-64 rounded-2xl border border-hairline bg-canvas" />
    </div>
  </div>
);

export const OwnerPwaPage: React.FC<OwnerPwaPageProps> = ({ isStandaloneShell = false }) => {
  const { locale, setLocale, pick, formatMoneySatang, formatDateTime } = usePortalI18n();
  const uid = useId();
  const initialQuery = useMemo(() => readInitialPairParams(), []);
  const pairInputRef = useRef<HTMLInputElement | null>(null);

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authTab, setAuthTab] = useState<'signin' | 'signup'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // PWA Install API state
  const supportsWebInstall = useMemo(
    () =>
      typeof Navigator !== 'undefined' &&
      typeof (Navigator.prototype as unknown as { install?: unknown }).install === 'function',
    []
  );
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEventLike | null>(null);
  const [installPending, setInstallPending] = useState(false);
  const [installStatusMsg, setInstallStatusMsg] = useState<string | null>(null);
  const showIosInstallGuide = useMemo(
    () => isIosSafariBrowser() && !isRunningStandalonePwa(),
    []
  );

  // Owner Firestore subscriptions
  const [ownerProfile, setOwnerProfile] = useState<OwnerProfileRecord | null>(null);
  const [devices, setDevices] = useState<OwnerDeviceRecord[]>([]);
  const [stores, setStores] = useState<StoreSummaryRecord[]>([]);
  const [selectedStoreId, setSelectedStoreId] = useState<string>(initialQuery.storeParam);
  const [summaries, setSummaries] = useState<DailySummaryRecord[]>([]);
  const [events, setEvents] = useState<StoreEventRecord[]>([]);
  const [terminals, setTerminals] = useState<TerminalPublicRecord[]>([]);
  const [storeDataLoading, setStoreDataLoading] = useState(false);

  // Pairing form
  const [pairCodeInput, setPairCodeInput] = useState(initialQuery.pairCode);
  const [pairTargetStoreId, setPairTargetStoreId] = useState<string>('');
  const [pairBusy, setPairBusy] = useState(false);

  // Filters, Push, Toast & Revoke native <dialog>
  const [eventFilter, setEventFilter] = useState<string>('ALL');
  const [pushBusy, setPushBusy] = useState(false);
  const [deletingDeviceId, setDeletingDeviceId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(
    null
  );
  const [revokeTarget, setRevokeTarget] = useState<TerminalPublicRecord | null>(null);
  const [revokeBusy, setRevokeBusy] = useState(false);
  const revokeDialogRef = useRef<HTMLDialogElement | null>(null);

  const showToast = (msg: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setToast({ msg, tone });
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Capture beforeinstallprompt fallback
  useEffect(() => {
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEventLike);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    return () => window.removeEventListener('beforeinstallprompt', onBeforeInstall);
  }, []);

  // Auth listener
  useEffect(() => {
    const unsub = subscribeAuthState((u) => {
      setUser(u);
      setAuthReady(true);
      if (u) {
        void ensureOwnerProfileDoc(u, locale);
      }
    });
    return () => unsub();
  }, [locale]);

  // Foreground push banner
  useEffect(() => {
    let cleanup = () => {};
    void subscribeForegroundPushMessages((title, body) => {
      showToast(`${title}: ${body}`, 'info');
    }).then((unsub) => {
      cleanup = unsub;
    });
    return () => cleanup();
  }, []);

  // Subscribe to owner profile, devices, and stores
  useEffect(() => {
    if (!user) {
      setOwnerProfile(null);
      setDevices([]);
      setStores([]);
      setSummaries([]);
      setEvents([]);
      setTerminals([]);
      setStoreDataLoading(false);
      return;
    }
    const unsubProfile = subscribeOwnerProfile(user.uid, setOwnerProfile);
    const unsubDevices = subscribeOwnerDevices(user.uid, setDevices);
    const unsubStores = subscribeOwnerStores(user.uid, (list) => {
      setStores(list);
      setSelectedStoreId((prev) => {
        if (prev && list.some((s) => s.storeId === prev)) return prev;
        return list[0]?.storeId ?? '';
      });
    });
    return () => {
      unsubProfile();
      unsubDevices();
      unsubStores();
    };
  }, [user]);

  // Subscribe to selected store's dailySummaries, events & terminals with loading guard
  useEffect(() => {
    if (!user || !selectedStoreId) {
      setSummaries([]);
      setEvents([]);
      setTerminals([]);
      setStoreDataLoading(false);
      return;
    }
    setStoreDataLoading(true);
    let gotSummaries = false;
    let gotEvents = false;
    let gotTerminals = false;
    const maybeReady = () => {
      if (gotSummaries && gotEvents && gotTerminals) {
        setStoreDataLoading(false);
      }
    };

    const unsubSum = subscribeStoreDailySummaries(selectedStoreId, (data) => {
      setSummaries(data);
      gotSummaries = true;
      maybeReady();
    });
    const unsubEvt = subscribeStoreEvents(selectedStoreId, (data) => {
      setEvents(data);
      gotEvents = true;
      maybeReady();
    });
    const unsubTerm = subscribeStoreTerminals(selectedStoreId, (data) => {
      setTerminals(data);
      gotTerminals = true;
      maybeReady();
    });
    return () => {
      unsubSum();
      unsubEvt();
      unsubTerm();
    };
  }, [user, selectedStoreId]);

  // Native <dialog> open/close synchronization for Revoke Terminal confirmation
  useEffect(() => {
    const dialog = revokeDialogRef.current;
    if (!dialog) return;
    if (revokeTarget && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // ignore in non-DOM environments
      }
    } else if (!revokeTarget && dialog.open) {
      dialog.close();
    }
  }, [revokeTarget]);

  const formatEventBadge = (type: StoreEventRecord['eventType']): string => {
    switch (type) {
      case 'VOID_ORDER':
        return pick('ຍົກເລີກບິນ', 'ยกเลิกบิล', 'Voided Bill');
      case 'SHIFT_CLOSED':
        return pick('ສະຫຼຸບປິດກະ', 'สรุปปิดกะ', 'Shift Closed');
      case 'LOW_STOCK':
        return pick('ສິນຄ້າໃກ້ໝົດ', 'สินค้าใกล้หมด', 'Low Stock');
      case 'UPS_POWER_ALERT':
        return pick('ແຈ້ງເຕືອນໄຟດັບ', 'แจ้งเตือนไฟดับ', 'Power / UPS');
      case 'TEST_ALERT':
        return pick('ທົດສອບແຈ້ງເຕືອນ', 'ทดสอบแจ้งเตือน', 'Test Alert');
      default:
        return pick('ອັບເດດຍອດ', 'อัปเดตยอด', 'Summary');
    }
  };

  const handleInstallPwaClick = async () => {
    if (installPending) return;
    setInstallPending(true);
    try {
      if (supportsWebInstall) {
        await (navigator as Navigator & { install: () => Promise<void> }).install();
        setInstallStatusMsg(
          pick('ຕິດຕັ້ງແອັບເຈົ້າຂອງຮ້ານແລ້ວ', 'ติดตั้งแอปเจ้าของร้านแล้ว', 'Owner app installed.')
        );
      } else if (deferredPrompt) {
        const promptEv = deferredPrompt;
        setDeferredPrompt(null);
        await promptEv.prompt();
        const { outcome } = await promptEv.userChoice;
        setInstallStatusMsg(
          outcome === 'accepted'
            ? pick('ຕິດຕັ້ງແອັບສຳເລັດ', 'ติดตั้งแอปสำเร็จ', 'App installed.')
            : pick('ຍົກເລີກການຕິດຕັ້ງ', 'ยกเลิกการติดตั้ง', 'Installation canceled.')
        );
      }
    } catch (err) {
      if ((err as Error)?.name === 'AbortError') {
        setInstallStatusMsg(pick('ຍົກເລີກການຕິດຕັ້ງ', 'ยกเลิกการติดตั้ง', 'Installation canceled.'));
      } else {
        setInstallStatusMsg(
          pick('ບໍ່ສາມາດເລີ່ມການຕິດຕັ້ງໄດ້', 'ไม่สามารถเริ่มติดตั้งได้', 'Installation could not start.')
        );
      }
    } finally {
      setInstallPending(false);
    }
  };

  const handleEmailAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthBusy(true);
    setAuthError(null);
    try {
      if (authTab === 'signin') {
        await signInWithEmailPassword(emailInput, passwordInput);
      } else {
        await registerWithEmailPassword(emailInput, passwordInput);
      }
      setPasswordInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setAuthError(null);
    try {
      await signInWithGooglePopup();
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : String(err));
    } finally {
      setAuthBusy(false);
    }
  };

  const handleClaimPairing = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const cleanCode = pairCodeInput.replace(/[^0-9]/g, '');
    if (cleanCode.length !== 6) {
      showToast(
        pick('ກະລຸນາປ້ອນລະຫັດຈັບຄູ່ 6 ຫຼັກ', 'กรุณากรอกรหัสจับคู่ 6 หลัก', 'Please enter a 6-digit pairing code.'),
        'error'
      );
      pairInputRef.current?.focus();
      return;
    }
    setPairBusy(true);
    try {
      const res = await claimPairingCodeWithCloud(user, {
        code6: cleanCode,
        ...(pairTargetStoreId ? { existingStoreId: pairTargetStoreId } : {}),
      });
      setPairCodeInput('');
      setSelectedStoreId(res.storeId);
      showToast(
        pick(
          `ເຊື່ອມຕໍ່ຮ້ານ "${res.storeName}" (${res.terminalLabel}) ສຳເລັດແລ້ວ!`,
          `เชื่อมต่อร้าน "${res.storeName}" (${res.terminalLabel}) สำเร็จแล้ว!`,
          `Linked "${res.storeName}" (${res.terminalLabel}) successfully!`
        ),
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPairBusy(false);
    }
  };

  const handleEnablePushClick = async () => {
    if (!user) return;
    setPushBusy(true);
    try {
      const res = await enableWebPushForOwnerDevice(user, DEFAULT_ALERT_PREFS);
      showToast(
        res.simulatedInEmulator
          ? pick(
              `ລົງທະບຽນອຸປະກອນຮັບແຈ້ງເຕືອນແລ້ວ (ໂໝດທົດສອບ: ${res.tokenPreview})`,
              `ลงทะเบียนอุปกรณ์รับแจ้งเตือนแล้ว (โหมดทดสอบ: ${res.tokenPreview})`,
              `Registered push device in test mode (${res.tokenPreview})`
            )
          : pick(
              'ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້ສຳເລັດແລ້ວ',
              'เปิดรับแจ้งเตือนบนเครื่องนี้สำเร็จแล้ว',
              'Push notifications enabled for this device'
            ),
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setPushBusy(false);
    }
  };

  const handleConfirmRevokeTerminal = async () => {
    if (!user || !revokeTarget || revokeBusy) return;
    const target = revokeTarget;
    setRevokeBusy(true);
    try {
      await revokeStoreTerminalWithCloud(user, {
        storeId: target.storeId,
        terminalId: target.terminalId,
      });
      setRevokeTarget(null);
      showToast(
        pick(
          `ຍົກເລີກການເຊື່ອມຕໍ່ເຄື່ອງ ${target.label} ແລ້ວ`,
          `ยกเลิกการเชื่อมต่อเครื่อง ${target.label} เรียบร้อยแล้ว`,
          `Disconnected terminal ${target.label}`
        ),
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setRevokeBusy(false);
    }
  };

  const activeStore = stores.find((s) => s.storeId === selectedStoreId) ?? stores[0] ?? null;
  const latestSummary = summaries[0] ?? null;
  const filteredEvents = useMemo(() => {
    const visible = events.filter((e) => e.eventType !== 'DAILY_SUMMARY_SNAPSHOT');
    if (eventFilter === 'ALL') return visible;
    return visible.filter((e) => e.eventType === eventFilter);
  }, [events, eventFilter]);

  const showInstallBtn = !isRunningStandalonePwa() && (supportsWebInstall || deferredPrompt !== null);
  const authErrorId = `${uid}-auth-error`;
  const privacyId = `${uid}-privacy-toggle`;
  const privacyDescId = `${uid}-privacy-desc`;

  return (
    <div className="bg-surface-1/70 min-h-[calc(100vh-64px)] py-6 sm:py-8">
      {/* Compact native-style top bar when launched as an installed standalone mobile PWA */}
      {isStandaloneShell && (
        <div className="sticky top-0 z-20 -mt-6 mb-6 border-b border-hairline bg-canvas/95 backdrop-blur-md">
          <div className="mx-auto flex max-w-[1120px] items-center justify-between gap-3 px-4 py-3">
            <div className="inline-flex items-center gap-2">
              <RubeFourColorMark size={26} />
              <span className="font-google-display text-sm font-semibold text-ink">RUBE Owner</span>
            </div>
            <div className="flex items-center gap-2">
              <div
                role="group"
                aria-label={pick('ເລືອກພາສາ', 'เลือกภาษา', 'Language')}
                className="inline-flex rounded-full border border-hairline bg-surface-1 p-0.5"
              >
                {LOCALE_OPTIONS.map((opt) => (
                  <button
                    key={opt.code}
                    type="button"
                    aria-pressed={locale === opt.code}
                    onClick={() => setLocale(opt.code)}
                    className={`min-h-7 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors ${
                      locale === opt.code ? 'bg-canvas text-primary-dark shadow-xs' : 'text-ink-muted'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
              {user && (
                <button
                  type="button"
                  aria-label={pick('ອອກຈາກລະບົບ', 'ออกจากระบบ', 'Sign Out')}
                  onClick={() => void signOutOwner()}
                  className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-full border border-hairline bg-canvas text-ink-soft hover:border-ink hover:text-ink"
                >
                  <LogOut className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="mx-auto max-w-[1120px] px-4 sm:px-6 space-y-6">
        {/* Top Banner: Title + Safe Read-Only Badge + Install / Sign-Out Controls */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-google-display text-2xl sm:text-3xl font-semibold text-ink">
                {pick('ແດຊບອດເຈົ້າຂອງຮ້ານ', 'แดชบอร์ดเจ้าของร้าน', 'Owner Dashboard')}
              </h1>
              <span className="inline-flex items-center gap-1 rounded-full bg-primary-soft px-3 py-0.5 text-xs font-semibold text-primary-dark">
                <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                {pick('ໂໝດເບິ່ງຢ່າງດຽວ (ປອດໄພ)', 'โหมดดูอย่างเดียว (ปลอดภัย)', 'Safe Read-Only View')}
              </span>
              {IS_EMULATOR_MODE && (
                <span className="rounded-full border border-hairline bg-canvas px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
                  Local Emulator
                </span>
              )}
            </div>
            <p className="text-sm text-ink-muted leading-relaxed">
              {pick(
                'ຕິດຕາມຍອດຂາຍປະຈຳວັນ, ສະຫຼຸບປິດກະ ແລະ ຮັບແຈ້ງເຕືອນຈາກເຄື່ອງ RUBE POS ໜ້າຮ້ານໄດ້ທຸກທີ່',
                'ติดตามยอดขายประจำวัน สรุปปิดกะ และรับแจ้งเตือนจากเครื่อง RUBE POS หน้าร้านได้ทุกที่',
                'Monitor live daily sales, shift summaries, and store alerts from your RUBE POS terminals.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showInstallBtn && (
              <button
                type="button"
                disabled={installPending}
                onClick={() => void handleInstallPwaClick()}
                className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-10 px-4 py-2 text-xs`}
              >
                {installPending ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{pick('ເພີ່ມໄອຄອນແອັບລົງໜ້າຈໍ', 'เพิ่มแอปลงหน้าจอมือถือ', 'Install Home App')}</span>
              </button>
            )}
            {user && !isStandaloneShell && (
              <button
                type="button"
                onClick={() => void signOutOwner()}
                className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondary} min-h-10 px-4 py-2 text-xs`}
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('ອອກຈາກລະບົບ', 'ออกจากระบบ', 'Sign Out')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Live Status & Toast Region */}
        {(installStatusMsg || toast) && (
          <div
            role={toast?.tone === 'error' ? 'alert' : 'status'}
            aria-live={toast?.tone === 'error' ? 'assertive' : 'polite'}
            className={`rounded-xl border px-4 py-3 text-sm flex items-center justify-between gap-3 shadow-2xs ${
              toast?.tone === 'error'
                ? 'border-danger/35 bg-danger-soft text-danger-ink'
                : toast?.tone === 'success'
                  ? 'border-success/30 bg-success-soft text-success-ink'
                  : 'border-primary/30 bg-primary-soft text-primary-dark'
            }`}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              {toast?.tone === 'error' ? (
                <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
              )}
              <span className="font-medium break-words">{toast?.msg ?? installStatusMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => {
                setToast(null);
                setInstallStatusMsg(null);
              }}
              className="shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold underline hover:no-underline"
            >
              {pick('ປິດ', 'ปิด', 'Dismiss')}
            </button>
          </div>
        )}

        {/* iOS 16.4+ Safari Add-to-Home-Screen 2-Step Visual Guide */}
        {showIosInstallGuide && (
          <div className="rounded-2xl border border-primary/25 bg-primary-soft/65 p-4 sm:p-5 flex items-start gap-3">
            <Smartphone className="h-5 w-5 text-primary-dark shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1.5 text-xs sm:text-sm text-ink-soft">
              <div className="font-google-display font-semibold text-ink">
                {pick(
                  'ວິທີເປີດແຈ້ງເຕືອນເທິງ iPhone / iPad',
                  'วิธีเปิดแจ้งเตือนบน iPhone / iPad (ทำครั้งเดียว)',
                  'How to Enable Push Alerts on iPhone / iPad'
                )}
              </div>
              <ol className="list-decimal pl-5 space-y-1 leading-relaxed">
                <li>
                  {pick(
                    'ແຕະປຸ່ມ Share (ສີ່ຫຼ່ຽມລູກສອນຂຶ້ນ) ໃນ Safari ແລ້ວເລືອກ "Add to Home Screen"',
                    'แตะปุ่ม Share ใน Safari แล้วเลือก "เพิ่มไปยังหน้าจอโฮม (Add to Home Screen)"',
                    'Tap the Share icon in Safari and select "Add to Home Screen".'
                  )}
                </li>
                <li>
                  {pick(
                    'ເປີດໄອຄອນ "RUBE Owner" ຈາກໜ້າຈໍຫຼັກ ແລ້ວກົດປຸ່ມ "ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້"',
                    'เปิดไอคอน "RUBE Owner" จากหน้าจอโฮม แล้วกดปุ่ม "เปิดรับแจ้งเตือนบนเครื่องนี้"',
                    'Open "RUBE Owner" from your Home Screen, then tap "Enable Alerts on This Device".'
                  )}
                </li>
              </ol>
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* AUTHENTICATION SCREEN OR SKELETON                                   */}
        {/* =================================================================== */}
        {!authReady ? (
          <AuthCheckSkeleton
            label={pick('ກຳລັງກວດສອບສະຖານະບັນຊີ...', 'กำลังตรวจสอบสถานะบัญชี...', 'Checking session...')}
          />
        ) : !user ? (
          <div className="mx-auto max-w-[460px] rounded-2xl border border-hairline bg-canvas p-6 sm:p-8 space-y-6 shadow-xs">
            <div className="space-y-2 text-center">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-primary-soft text-primary-dark">
                <ShieldCheck className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="font-google-display text-xl font-semibold text-ink">
                {pick('ເຂົ້າສູ່ລະບົບບັນຊີເຈົ້າຂອງຮ້ານ', 'เข้าสู่ระบบบัญชีเจ้าของร้าน', 'Sign In to Owner Dashboard')}
              </h2>
              <p className="text-xs sm:text-sm text-ink-muted leading-relaxed">
                {pick(
                  'ເຂົ້າໃຊ້ດ້ວຍບັນຊີ Google ຫຼື ອີເມວ (ຟຣີ 100% ບໍ່ມີຄ່າ SMS)',
                  'เข้าใช้งานด้วยบัญชี Google หรืออีเมล (ฟรี 100% ไม่มีค่าบริการ)',
                  'Sign in with Google or Email/Password — 100% free.'
                )}
              </p>
            </div>

            <button
              type="button"
              disabled={authBusy}
              onClick={() => void handleGoogleSignIn()}
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondary} min-h-11 w-full px-5 py-2.5 text-sm`}
            >
              {authBusy ? (
                <Loader2 className="h-4 w-4 animate-spin text-primary-dark" aria-hidden="true" />
              ) : (
                <GoogleBrandGlyph className="h-4 w-4" />
              )}
              <span>{pick('ເຂົ້າສູ່ລະບົບດ້ວຍ Google', 'ดำเนินการต่อด้วย Google', 'Continue with Google')}</span>
            </button>

            <div className="relative flex items-center justify-center">
              <div className="flex-1 border-t border-hairline" />
              <span className="shrink-0 whitespace-nowrap bg-canvas px-3 text-xs text-ink-muted">
                {pick('ຫຼື ໃຊ້ອີເມວ', 'หรือใช้อีเมล', 'or use email')}
              </span>
              <div className="flex-1 border-t border-hairline" />
            </div>

            <div
              role="tablist"
              aria-label={pick('ວິທີເຂົ້າລະບົບດ້ວຍອີເມວ', 'ตัวเลือกบัญชีอีเมล', 'Email account mode')}
              className="grid grid-cols-2 rounded-full border border-hairline bg-surface-1 p-1 text-xs font-medium"
            >
              <button
                type="button"
                role="tab"
                aria-selected={authTab === 'signin'}
                onClick={() => {
                  setAuthTab('signin');
                  setAuthError(null);
                }}
                className={`min-h-9 rounded-full px-3 py-1.5 transition-all duration-150 ${
                  authTab === 'signin'
                    ? 'bg-canvas text-primary-dark shadow-xs font-semibold'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {pick('ເຂົ້າສູ່ລະບົບ', 'เข้าสู่ระบบ', 'Sign In')}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={authTab === 'signup'}
                onClick={() => {
                  setAuthTab('signup');
                  setAuthError(null);
                }}
                className={`min-h-9 rounded-full px-3 py-1.5 transition-all duration-150 ${
                  authTab === 'signup'
                    ? 'bg-canvas text-primary-dark shadow-xs font-semibold'
                    : 'text-ink-muted hover:text-ink'
                }`}
              >
                {pick('ສ້າງບັນຊີໃໝ່', 'สร้างบัญชีใหม่', 'Create Account')}
              </button>
            </div>

            <form onSubmit={(e) => void handleEmailAuthSubmit(e)} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-email`} className="block text-xs font-semibold text-ink">
                  {pick('ອີເມວ', 'อีเมล', 'Email address')}
                </label>
                <input
                  id={`${uid}-email`}
                  name="email"
                  type="email"
                  required
                  autoComplete="username"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={authError ? 'true' : undefined}
                  aria-describedby={authError ? authErrorId : undefined}
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="owner@shop.la"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${uid}-password`} className="block text-xs font-semibold text-ink">
                  {pick('ລະຫັດຜ່ານ', 'รหัสผ่าน', 'Password')}
                </label>
                <input
                  id={`${uid}-password`}
                  name="password"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                  aria-invalid={authError ? 'true' : undefined}
                  aria-describedby={authError ? authErrorId : undefined}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••"
                  className={INPUT_CONTROL_CLASS}
                />
              </div>

              {authError && (
                <div
                  id={authErrorId}
                  role="alert"
                  className="rounded-xl border border-danger/35 bg-danger-soft px-3.5 py-2.5 text-xs font-medium text-danger-ink flex items-start gap-2"
                >
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                  <span>{authError}</span>
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-11 w-full px-5 py-2.5 text-sm`}
              >
                {authBusy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                <span>
                  {authBusy
                    ? pick('ກຳລັງດຳເນີນການ...', 'กำลังดำเนินการ...', 'Please wait...')
                    : authTab === 'signin'
                      ? pick('ເຂົ້າສູ່ລະບົບດ້ວຍອີເມວ', 'เข้าสู่ระบบด้วยอีเมล', 'Sign In with Email')
                      : pick('ສ້າງບັນຊີເຈົ້າຂອງຮ້ານຟຣີ', 'สร้างบัญชีเจ้าของร้านฟรี', 'Create Free Owner Account')}
                </span>
              </button>
            </form>
          </div>
        ) : (
          /* ================================================================= */
          /* AUTHENTICATED MULTI-STORE OWNER DASHBOARD                         */
          /* ================================================================= */
          <div className="space-y-6">
            {/* 1. Multi-Store Switcher + 6-Digit QR Pairing Card */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 rounded-2xl border border-hairline bg-canvas p-5 sm:p-6 space-y-4 shadow-2xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Store className="h-4 w-4 text-primary-dark" aria-hidden="true" />
                    <h2 className="font-google-display text-base font-semibold text-ink">
                      {pick('ຮ້ານຄ້າທີ່ເຊື່ອມຕໍ່ແລ້ວ', 'ร้านค้าที่เชื่อมต่อแล้ว', 'Connected Stores')} ({stores.length})
                    </h2>
                  </div>
                  <span className="text-xs text-ink-muted truncate max-w-[220px]">
                    {user.email || user.uid}
                  </span>
                </div>

                {stores.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-hairline bg-surface-1 p-6 text-center space-y-3">
                    <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-full bg-primary-soft text-primary-dark">
                      <QrCode className="h-5 w-5" aria-hidden="true" />
                    </div>
                    <div className="space-y-1">
                      <div className="text-sm font-semibold text-ink">
                        {pick('ຍັງບໍ່ມີເຄື່ອງ POS ເຊື່ອມຕໍ່', 'ยังไม่มีเครื่อง POS เชื่อมต่อ', 'No POS terminals linked yet')}
                      </div>
                      <p className="text-xs text-ink-muted max-w-[380px] mx-auto leading-relaxed">
                        {pick(
                          'ເປີດໜ້າຕັ້ງຄ່າເທິງຄອມ POS ໜ້າຮ້ານ → ກົດສ້າງລະຫັດ 6 ຫຼັກ ແລ້ວນຳມາປ້ອນໃນກ່ອງດ້ານຂວາ',
                          'เปิดหน้าตั้งค่าบนคอม POS หน้าร้าน → กดสร้างรหัส 6 หลัก แล้วนำมากรอกในช่องด้านขวาได้เลย',
                          'Generate a 6-digit pairing code in your Windows POS settings and enter it on the right.'
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => pairInputRef.current?.focus()}
                      className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondaryPrimaryText} min-h-9 px-4 py-1.5 text-xs`}
                    >
                      <span>{pick('ໄປປ້ອນລະຫັດ 6 ຫຼັກ', 'ไปกรอกรหัส 6 หลัก', 'Enter 6-digit code')}</span>
                    </button>
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {stores.map((st) => {
                      const active = st.storeId === activeStore?.storeId;
                      return (
                        <button
                          key={st.storeId}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setSelectedStoreId(st.storeId)}
                          className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 py-2 text-xs font-medium transition-all duration-150 active:scale-[0.98] ${
                            active
                              ? 'border-primary bg-primary-soft text-primary-dark shadow-2xs font-semibold'
                              : 'border-hairline bg-canvas text-ink-soft hover:border-primary/60 hover:bg-surface-1'
                          }`}
                        >
                          <span>{st.storeName}</span>
                          <span className="text-[11px] opacity-80 tabular-nums-google">
                            {st.currencyCode} · {st.activeTerminalCount} POS
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              <form
                onSubmit={(e) => void handleClaimPairing(e)}
                className="lg:col-span-5 min-w-0 rounded-2xl border border-hairline bg-canvas p-5 sm:p-6 space-y-3.5 shadow-2xs"
              >
                <div className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                  <h2 className="font-google-display text-base font-semibold text-ink">
                    {pick('ເຊື່ອມຕໍ່ເຄື່ອງ POS ໃໝ່ (ລະຫັດ 6 ຫຼັກ)', 'เชื่อมต่อเครื่อง POS ใหม่ (รหัส 6 หลัก)', 'Link New POS Terminal (6-Digit Code)')}
                  </h2>
                </div>
                <div className="flex flex-col sm:flex-row gap-2.5 min-w-0">
                  <div className="flex-1 min-w-0">
                    <label htmlFor={`${uid}-pair-code`} className="sr-only">
                      {pick('ລະຫັດຈັບຄູ່ 6 ຫຼັກ', 'รหัสจับคู่ 6 หลัก', '6-digit pairing code')}
                    </label>
                    <input
                      ref={pairInputRef}
                      id={`${uid}-pair-code`}
                      name="pairCode"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={pairCodeInput}
                      onChange={(e) =>
                        setPairCodeInput(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))
                      }
                      placeholder="123456"
                      className={`${INPUT_CONTROL_CLASS} text-center font-google-display text-lg font-semibold tracking-[0.25em] tabular-nums-google`}
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={pairBusy}
                    className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-11 shrink-0 px-5 py-2.5 text-xs`}
                  >
                    {pairBusy ? (
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    ) : (
                      <Plus className="h-4 w-4" aria-hidden="true" />
                    )}
                    <span>
                      {pairBusy
                        ? pick('ກຳລັງເຊື່ອມຕໍ່...', 'กำลังเชื่อมต่อ...', 'Linking...')
                        : pick('ເຊື່ອມຕໍ່', 'เชื่อมต่อ', 'Link POS')}
                    </span>
                  </button>
                </div>
                {stores.length > 0 && (
                  <div className="flex items-center gap-2 text-xs min-w-0">
                    <label htmlFor={`${uid}-target-store`} className="text-ink-muted shrink-0 font-medium">
                      {pick('ເພີ່ມເຂົ້າ:', 'เพิ่มเข้า:', 'Attach to:')}
                    </label>
                    <select
                      id={`${uid}-target-store`}
                      value={pairTargetStoreId}
                      onChange={(e) => setPairTargetStoreId(e.target.value)}
                      className={`${SELECT_CONTROL_CLASS} min-w-0 flex-1 w-full max-w-full truncate`}
                    >
                      <option value="">
                        {pick('ສ້າງຮ້ານ / ສາຂາໃໝ່', 'สร้างร้าน / สาขาใหม่', 'Create new store / branch')}
                      </option>
                      {stores.map((st) => (
                        <option key={st.storeId} value={st.storeId}>
                          {st.storeName} ({st.currencyCode})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </form>
            </div>

            {/* 2. Read-Only KPI Summary Cards & Feeds for Active Store */}
            {activeStore &&
              (storeDataLoading ? (
                <StoreDataSkeleton
                  label={pick('ກຳລັງໂຫຼດຂໍ້ມູນຮ້ານ...', 'กำลังโหลดข้อมูลร้าน...', 'Loading store metrics...')}
                />
              ) : (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="rounded-2xl border border-hairline bg-canvas p-5 space-y-1.5 shadow-2xs">
                      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                        <span>
                          {pick('ຍອດຂາຍສຸດທິລ່າສຸດ', 'ยอดขายสุทธิล่าสุด', 'Latest Net Sales')} (
                          {latestSummary?.businessDateYmd ?? '—'})
                        </span>
                        <Receipt className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                      </div>
                      <div className="font-google-display text-2xl font-semibold text-ink tabular-nums-google">
                        {formatMoneySatang(latestSummary?.netSalesSatang ?? 0, activeStore.currencyCode)}
                      </div>
                      <div className="text-xs text-ink-muted tabular-nums-google">
                        {pick('ຈຳນວນບິນ:', 'จำนวนบิล:', 'Orders:')} {latestSummary?.completedOrderCount ?? 0}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-hairline bg-canvas p-5 space-y-1.5 shadow-2xs">
                      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                        <span>{pick('ຍອດຍົກເລີກບິນ', 'ยอดยกเลิกบิล', 'Voided Sales')}</span>
                        <AlertTriangle className="h-4 w-4 text-danger-ink shrink-0" aria-hidden="true" />
                      </div>
                      <div className="font-google-display text-2xl font-semibold text-danger-ink tabular-nums-google">
                        {formatMoneySatang(latestSummary?.totalVoidSatang ?? 0, activeStore.currencyCode)}
                      </div>
                      <div className="text-xs text-ink-muted tabular-nums-google">
                        {latestSummary?.voidOrderCount ?? 0} {pick('ບິນ', 'บิล', 'voided')}
                      </div>
                    </div>

                    <div className="rounded-2xl border border-hairline bg-canvas p-5 space-y-1.5 shadow-2xs">
                      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                        <span>{pick('ກະປັດຈຸບັນ & ສິນຄ້າໃກ້ໝົດ', 'กะปัจจุบันและสินค้าใกล้หมด', 'Active Shift & Low Stock')}</span>
                        <PackageOpen className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                      </div>
                      <div className="font-google-display text-xl font-semibold text-ink tabular-nums-google">
                        {latestSummary?.activeShiftNumber ?? '—'}
                      </div>
                      <div className="text-xs text-ink-muted tabular-nums-google">
                        {pick('ສິນຄ້າໃກ້ໝົດ:', 'สินค้าใกล้หมด:', 'Low stock items:')}{' '}
                        <strong className="text-ink">{latestSummary?.lowStockCount ?? 0}</strong>
                      </div>
                    </div>

                    <div className="rounded-2xl border border-hairline bg-canvas p-5 space-y-1.5 shadow-2xs">
                      <div className="flex items-center justify-between gap-2 text-xs text-ink-muted">
                        <span>{pick('ອັບເດດຈາກ POS ລ່າສຸດ', 'อัปเดตจากหน้าร้านล่าสุด', 'Last Store Update')}</span>
                        <Clock className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                      </div>
                      <div className="font-google-display text-base font-semibold text-primary-dark tabular-nums-google">
                        {formatDateTime(activeStore.lastHeartbeatAtIso)}
                      </div>
                      <div className="text-xs text-ink-muted">
                        {activeStore.profile} · {activeStore.countryCode} ({activeStore.currencyCode})
                      </div>
                    </div>
                  </div>

                  {/* Payment Breakdown + Live Alerts Feed */}
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                    {/* Live Alerts Feed */}
                    <section className="lg:col-span-7 rounded-2xl border border-hairline bg-canvas overflow-hidden shadow-2xs">
                      <div className="border-b border-hairline px-5 py-4 flex flex-wrap items-center justify-between gap-3">
                        <div className="flex items-center gap-2">
                          <Bell className="h-4 w-4 text-primary-dark" aria-hidden="true" />
                          <h2 className="font-google-display text-base font-semibold text-ink">
                            {pick('ຟີດແຈ້ງເຕືອນ & ເຫດການສຳຄັນ', 'ฟีดแจ้งเตือนและเหตุการณ์สำคัญ', 'Live Alerts & Shift Summaries')}
                          </h2>
                        </div>
                        <div
                          role="group"
                          aria-label={pick('ກັ່ນຕອງປະເພດແຈ້ງເຕືອນ', 'กรองประเภทแจ้งเตือน', 'Filter alert type')}
                          className="flex flex-wrap gap-1.5"
                        >
                          {[
                            { id: 'ALL', label: pick('ທັງໝົດ', 'ทั้งหมด', 'All') },
                            { id: 'VOID_ORDER', label: pick('ຍົກເລີກບິນ', 'ยกเลิกบิล', 'Voids') },
                            { id: 'SHIFT_CLOSED', label: pick('ປິດກະ', 'ปิดกะ', 'Shifts') },
                            { id: 'LOW_STOCK', label: pick('ສະຕັອກຕ່ຳ', 'สต็อกต่ำ', 'Low Stock') },
                            { id: 'UPS_POWER_ALERT', label: pick('ໄຟດັບ', 'ไฟดับ', 'Power') },
                          ].map((tab) => (
                            <button
                              key={tab.id}
                              type="button"
                              aria-pressed={eventFilter === tab.id}
                              onClick={() => setEventFilter(tab.id)}
                              className={`min-h-9 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                                eventFilter === tab.id
                                  ? 'bg-primary-soft text-primary-dark font-semibold'
                                  : 'text-ink-muted hover:bg-surface-1 hover:text-ink'
                              }`}
                            >
                              {tab.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {filteredEvents.length === 0 ? (
                        <div className="p-10 text-center space-y-2">
                          <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-full bg-surface-1 text-ink-muted">
                            <Bell className="h-5 w-5" aria-hidden="true" />
                          </div>
                          <div className="text-sm font-medium text-ink">
                            {pick('ຍັງບໍ່ມີເຫດການແຈ້ງເຕືອນ', 'ยังไม่มีเหตุการณ์แจ้งเตือนในหมวดนี้', 'No alert events yet')}
                          </div>
                          <p className="text-xs text-ink-muted">
                            {pick(
                              'ເມື່ອໜ້າຮ້ານມີການປິດກະ, ຍົກເລີກບິນ ຫຼື ສິນຄ້າໃກ້ໝົດ ລາຍການຈະປາກົດຂຶ້ນທີ່ນີ້ທັນທີ',
                              'เมื่อหน้าร้านมีการปิดกะ ยกเลิกบิล หรือสินค้าใกล้หมด รายการจะปรากฏขึ้นที่นี่ทันที',
                              'Shift closures, voided bills, and low-stock events will appear here automatically.'
                            )}
                          </p>
                        </div>
                      ) : (
                        <ul className="divide-y divide-hairline max-h-[420px] overflow-y-auto">
                          {filteredEvents.map((ev) => {
                            const highlighted = initialQuery.eventParam === ev.eventId;
                            const p = ev.payload ?? {};
                            const cur = String(p.currencyCode ?? activeStore.currencyCode);
                            const isUrgent =
                              ev.eventType === 'VOID_ORDER' || ev.eventType === 'UPS_POWER_ALERT';
                            return (
                              <li
                                key={ev.eventId}
                                className={`px-5 py-3.5 space-y-1.5 transition-colors ${
                                  highlighted ? 'bg-primary-soft/60' : 'hover:bg-surface-1/60'
                                }`}
                              >
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span
                                    className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                      isUrgent
                                        ? 'bg-danger-soft text-danger-ink'
                                        : ev.eventType === 'SHIFT_CLOSED'
                                          ? 'bg-primary-soft text-primary-dark'
                                          : 'bg-surface-2 text-ink-soft'
                                    }`}
                                  >
                                    {ev.eventType === 'UPS_POWER_ALERT' && (
                                      <Zap className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    {ev.eventType === 'VOID_ORDER' && (
                                      <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                                    )}
                                    <span>{formatEventBadge(ev.eventType)}</span>
                                  </span>
                                  <span className="text-[11px] text-ink-muted tabular-nums-google">
                                    {formatDateTime(ev.createdAtIso)}
                                  </span>
                                </div>
                                <div className="text-sm text-ink leading-relaxed">
                                  {ev.eventType === 'VOID_ORDER' && (
                                    <>
                                      #{String(p.receiptNumber ?? '-')} ·{' '}
                                      <strong className="tabular-nums-google text-danger-ink">
                                        {formatMoneySatang(Number(p.totalSatang ?? 0), cur)}
                                      </strong>{' '}
                                      — {String(p.voidReason ?? '-')} ({String(p.voidedByName ?? '-')})
                                    </>
                                  )}
                                  {ev.eventType === 'SHIFT_CLOSED' && (
                                    <>
                                      {String(p.shiftNumber ?? '-')} ·{' '}
                                      <strong className="tabular-nums-google">
                                        {formatMoneySatang(Number(p.netSalesSatang ?? 0), cur)}
                                      </strong>{' '}
                                      · {pick('ສ່ວນຕ່າງເງິນສົດ:', 'ส่วนต่างเงินสด:', 'Variance:')}{' '}
                                      <span className="tabular-nums-google">
                                        {formatMoneySatang(Number(p.cashVarianceSatang ?? 0), cur)}
                                      </span>
                                    </>
                                  )}
                                  {ev.eventType === 'LOW_STOCK' && (
                                    <>
                                      {Array.isArray(p.items) ? p.items.length : 0}{' '}
                                      {pick('ລາຍການຕ່ຳກວ່າເກນສັ່ງຊື້', 'รายการต่ำกว่าเกณฑ์สั่งซื้อ', 'item(s) below threshold')}
                                    </>
                                  )}
                                  {ev.eventType === 'UPS_POWER_ALERT' && (
                                    <>
                                      UPS {String(p.batteryChargePercent ?? 0)}% · {String(p.protectionState ?? '')}
                                    </>
                                  )}
                                  {ev.eventType === 'TEST_ALERT' && (
                                    <>
                                      {pick('ແຈ້ງເຕືອນທົດສອບຈາກ', 'แจ้งเตือนทดสอบจาก', 'Test alert from')}{' '}
                                      {String(p.requestedByName ?? 'Owner')}
                                    </>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </section>

                    {/* Right Column: Payment Breakdown + Paired Terminals */}
                    <div className="lg:col-span-5 space-y-6">
                      {/* Payment Breakdown */}
                      <section className="rounded-2xl border border-hairline bg-canvas p-5 space-y-3.5 shadow-2xs">
                        <div className="flex items-center gap-2">
                          <CreditCard className="h-4 w-4 text-primary-dark" aria-hidden="true" />
                          <h2 className="font-google-display text-base font-semibold text-ink">
                            {pick('ແຍກຕາມຊ່ອງທາງຊຳລະເງິນ', 'แยกตามช่องทางชำระเงิน', 'Payment Breakdown')}
                          </h2>
                        </div>
                        {!latestSummary || latestSummary.paymentBreakdown.length === 0 ? (
                          <div className="rounded-xl border border-dashed border-hairline bg-surface-1 p-5 text-center text-xs text-ink-muted">
                            {pick('ຍັງບໍ່ມີຂໍ້ມູນຍອດຊຳລະມື້ນີ້', 'ยังไม่มีข้อมูลยอดชำระของวันนี้', 'No payment breakdown recorded today.')}
                          </div>
                        ) : (
                          <div className="space-y-3">
                            {latestSummary.paymentBreakdown.map((entry) => {
                              const total = Math.max(1, latestSummary.netSalesSatang);
                              const pct = Math.min(100, Math.round((entry.amountSatang * 100) / total));
                              return (
                                <div key={entry.method} className="space-y-1.5">
                                  <div className="flex items-center justify-between text-xs">
                                    <span className="font-semibold text-ink">{entry.method}</span>
                                    <span className="tabular-nums-google text-ink-soft">
                                      {formatMoneySatang(entry.amountSatang, activeStore.currencyCode)} ({pct}%)
                                    </span>
                                  </div>
                                  <div className="h-2 w-full rounded-full bg-surface-2 overflow-hidden">
                                    <div
                                      className="h-full rounded-full bg-primary transition-all duration-300"
                                      style={{ width: `${pct}%` }}
                                    />
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </section>

                      {/* Paired POS Terminals (with Revoke Modal) */}
                      <section className="rounded-2xl border border-hairline bg-canvas overflow-hidden shadow-2xs">
                        <div className="border-b border-hairline px-5 py-3.5 flex items-center gap-2">
                          <Laptop className="h-4 w-4 text-primary-dark" aria-hidden="true" />
                          <h2 className="font-google-display text-base font-semibold text-ink">
                            {pick('ເຄື່ອງ POS ທີ່ເຊື່ອມຕໍ່', 'เครื่อง POS ที่เชื่อมต่อ', 'Paired POS Terminals')} ({terminals.length})
                          </h2>
                        </div>
                        {terminals.length === 0 ? (
                          <div className="p-6 text-center space-y-1.5">
                            <div className="text-xs font-medium text-ink">
                              {pick('ຍັງບໍ່ມີເຄື່ອງ POS ໃນສາຂານີ້', 'ยังไม่มีเครื่อง POS ในสาขานี้', 'No terminals in this store yet')}
                            </div>
                            <p className="text-xs text-ink-muted">
                              {pick(
                                'ໃຊ້ລະຫັດ 6 ຫຼັກເທິງຄອມ POS ເພື່ອເຊື່ອມຕໍ່ເຄື່ອງໃໝ່',
                                'ใช้รหัส 6 หลักบนคอม POS เพื่อเพิ่มเครื่องหน้าร้าน',
                                'Use a 6-digit code from your POS PC to link a terminal.'
                              )}
                            </p>
                          </div>
                        ) : (
                          <ul className="divide-y divide-hairline">
                            {terminals.map((term) => (
                              <li
                                key={term.terminalId}
                                className="px-5 py-3.5 flex items-center justify-between gap-3"
                              >
                                <div className="min-w-0">
                                  <div className="flex items-center gap-2">
                                    <span className="text-sm font-semibold text-ink truncate">
                                      {term.label}
                                    </span>
                                    <span
                                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                                        term.revoked
                                          ? 'bg-danger-soft text-danger-ink'
                                          : 'bg-success-soft text-success-ink'
                                      }`}
                                    >
                                      {term.revoked
                                        ? pick('ຍົກເລີກແລ້ວ', 'ยกเลิกแล้ว', 'Disconnected')
                                        : pick('ເຊື່ອມຕໍ່ຢູ່', 'เชื่อมต่ออยู่', 'Active')}
                                    </span>
                                  </div>
                                  <div className="text-[11px] text-ink-muted tabular-nums-google">
                                    v{term.appVersion} · {formatDateTime(term.lastSeenAtIso)}
                                  </div>
                                </div>
                                {!term.revoked && (
                                  <button
                                    type="button"
                                    aria-label={pick(
                                      `ຍົກເລີກການເຊື່ອມຕໍ່ເຄື່ອງ ${term.label}`,
                                      `ยกเลิกการเชื่อมต่อเครื่อง ${term.label}`,
                                      `Disconnect terminal ${term.label}`
                                    )}
                                    onClick={() => setRevokeTarget(term)}
                                    className={`${BUTTON_BASE} ${BUTTON_VARIANTS.dangerOutline} min-h-9 shrink-0 px-3 py-1.5 text-xs`}
                                  >
                                    <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                                    <span>{pick('ຕັດສິດ', 'ยกเลิกเชื่อมต่อ', 'Disconnect')}</span>
                                  </button>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </section>
                    </div>
                  </div>

                  {/* 14-Day History Table */}
                  {summaries.length > 0 && (
                    <section className="rounded-2xl border border-hairline bg-canvas overflow-hidden shadow-2xs">
                      <div className="border-b border-hairline px-5 py-4">
                        <h2 className="font-google-display text-base font-semibold text-ink">
                          {pick(
                            'ປະຫວັດສະຫຼຸບຍອດຂາຍລາຍວັນ (14 ວັນລ່າສຸດ)',
                            'ประวัติสรุปยอดขายรายวัน (14 วันล่าสุด)',
                            'Daily Sales History (Last 14 Days)'
                          )}
                        </h2>
                      </div>
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[540px] text-left border-collapse text-xs sm:text-sm">
                          <caption className="sr-only">
                            {pick(
                              'ປະຫວັດສະຫຼຸບຍອດຂາຍລາຍວັນ 14 ວັນລ່າສຸດ',
                              'ประวัติสรุปยอดขายรายวัน 14 วันล่าสุด',
                              'Daily sales summary history for the last 14 days'
                            )}
                          </caption>
                          <thead>
                            <tr className="border-b border-hairline bg-surface-1 text-xs font-semibold text-ink-muted whitespace-nowrap">
                              <th scope="col" className="px-4 sm:px-5 py-3">
                                {pick('ວັນທີ', 'วันที่', 'Date')}
                              </th>
                              <th scope="col" className="px-4 sm:px-5 py-3">
                                {pick('ຍອດຂາຍສຸດທິ', 'ยอดขายสุทธิ', 'Net Sales')}
                              </th>
                              <th scope="col" className="px-4 sm:px-5 py-3">
                                {pick('ບິນສຳເລັດ', 'บิลสำเร็จ', 'Orders')}
                              </th>
                              <th scope="col" className="px-4 sm:px-5 py-3">
                                {pick('ຍົກເລີກບິນ', 'ยกเลิกบิล', 'Voided')}
                              </th>
                              <th scope="col" className="px-4 sm:px-5 py-3">
                                {pick('ສິນຄ້າໃກ້ໝົດ', 'สินค้าใกล้หมด', 'Low Stock')}
                              </th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-hairline tabular-nums-google whitespace-nowrap">
                            {summaries.map((s) => (
                              <tr key={s.businessDateYmd} className="transition-colors hover:bg-surface-1/50">
                                <th scope="row" className="px-4 sm:px-5 py-3.5 font-semibold text-ink">
                                  {s.businessDateYmd}
                                </th>
                                <td className="px-4 sm:px-5 py-3.5 font-semibold text-ink">
                                  {formatMoneySatang(s.netSalesSatang, s.currencyCode)}
                                </td>
                                <td className="px-4 sm:px-5 py-3.5 text-ink-soft">
                                  {s.completedOrderCount}
                                </td>
                                <td className="px-4 sm:px-5 py-3.5 text-danger-ink font-medium">
                                  {s.voidOrderCount} ({formatMoneySatang(s.totalVoidSatang, s.currencyCode)})
                                </td>
                                <td className="px-4 sm:px-5 py-3.5 text-ink-soft">{s.lowStockCount}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </section>
                  )}
                </>
              ))}

            {/* 3. Mobile Push Notifications & Lock-Screen Privacy Card */}
            <section className="rounded-2xl border border-hairline bg-canvas p-5 sm:p-6 space-y-5 shadow-2xs">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-primary-dark" aria-hidden="true" />
                    <h2 className="font-google-display text-base font-semibold text-ink">
                      {pick(
                        'ການແຈ້ງເຕືອນເຂົ້າມືຖື & ຄວາມເປັນສ່ວນຕົວ',
                        'การแจ้งเตือนเข้ามือถือและความเป็นส่วนตัว',
                        'Mobile Alerts & Lock-Screen Privacy'
                      )}
                    </h2>
                  </div>
                  <p className="text-xs text-ink-muted leading-relaxed">
                    {pick(
                      'ເປີດຮັບແຈ້ງເຕືອນເທິງອຸປະກອນນີ້ ແລະ ຕັ້ງຊ່ອນຕົວເລກຍອດເງິນເທິງໜ້າຈໍລັອກໄດ້ທຸກເວລາ',
                      'เปิดรับแจ้งเตือนบนอุปกรณ์นี้ และตั้งซ่อนตัวเลขยอดเงินบนหน้าจอล็อกได้ทุกเมื่อ',
                      'Enable instant alerts on this device and control lock-screen amount privacy.'
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void handleEnablePushClick()}
                  className={`${BUTTON_BASE} ${BUTTON_VARIANTS.primary} min-h-10 px-5 py-2 text-xs`}
                >
                  {pushBusy ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {pushBusy
                      ? pick('ກຳລັງເປີດແຈ້ງເຕືອນ...', 'กำลังเปิดแจ้งเตือน...', 'Enabling...')
                      : pick('ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້', 'เปิดรับแจ้งเตือนบนเครื่องนี้', 'Enable Alerts on This Device')}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-hairline">
                {/* Lock-screen Privacy Toggle (Proper htmlFor + aria-describedby) */}
                <div className="flex items-start justify-between gap-3 rounded-xl border border-hairline bg-surface-1 p-4">
                  <div className="space-y-1">
                    <label
                      htmlFor={privacyId}
                      className="inline-flex items-center gap-1.5 text-sm font-semibold text-ink cursor-pointer"
                    >
                      <EyeOff className="h-4 w-4 text-primary-dark shrink-0" aria-hidden="true" />
                      <span>
                        {pick('ຊ່ອນຍອດເງິນເທິງໜ້າຈໍລັອກ', 'ซ่อนยอดเงินบนหน้าจอล็อก', 'Hide Amounts on Lock Screen')}
                      </span>
                    </label>
                    <p id={privacyDescId} className="text-xs text-ink-muted leading-relaxed">
                      {pick(
                        'ສະແດງສະເພາະເລກບິນ/ຊື່ກະໃນແຈ້ງເຕືອນ ໂດຍບໍ່ໂຊຈຳນວນເງິນຈົນກວ່າຈະແຕະເຂົ້າແອັບ',
                        'แสดงเฉพาะเลขบิล/ชื่อกะในข้อความแจ้งเตือน โดยไม่โชว์ตัวเลขยอดเงินจนกว่าจะแตะเข้าแอป',
                        'Shows receipt/shift ID only in notifications until you unlock and open the app.'
                      )}
                    </p>
                  </div>
                  <input
                    id={privacyId}
                    type="checkbox"
                    aria-describedby={privacyDescId}
                    checked={ownerProfile?.privacyHideAmountsOnLockScreen === true}
                    onChange={(e) => {
                      if (!user) return;
                      void updateOwnerPreferences(user.uid, {
                        privacyHideAmountsOnLockScreen: e.target.checked,
                      })
                        .then(() =>
                          showToast(
                            pick('ບັນທຶກຄວາມເປັນສ່ວນຕົວແລ້ວ', 'บันทึกการตั้งค่าความเป็นส่วนตัวแล้ว', 'Privacy setting saved'),
                            'success'
                          )
                        )
                        .catch((err) => showToast(String(err), 'error'));
                    }}
                    className="mt-1 h-5 w-5 shrink-0 accent-primary cursor-pointer"
                  />
                </div>

                {/* Push Notification Language */}
                <div className="rounded-xl border border-hairline bg-surface-1 p-4 flex items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <label htmlFor={`${uid}-push-locale`} className="block text-sm font-semibold text-ink">
                      {pick('ພາສາຂອງຂໍ້ຄວາມແຈ້ງເຕືອນ', 'ภาษาของข้อความแจ้งเตือน', 'Alert Message Language')}
                    </label>
                    <p className="text-xs text-ink-muted">
                      {pick('ໃຊ້ກັບແຈ້ງເຕືອນທຸກເຄື່ອງໃນບັນຊີນີ້', 'ใช้กับแจ้งเตือนทุกเครื่องในบัญชีนี้', 'Applies to all devices in this owner account')}
                    </p>
                  </div>
                  <select
                    id={`${uid}-push-locale`}
                    value={ownerProfile?.preferredLocale ?? locale}
                    onChange={(e) => {
                      if (!user) return;
                      const nextLoc = e.target.value as PortalLocale;
                      void updateOwnerPreferences(user.uid, { preferredLocale: nextLoc })
                        .then(() =>
                          showToast(
                            pick('ອັບເດດພາສາແຈ້ງເຕືອນແລ້ວ', 'อัปเดตภาษาแจ้งเตือนแล้ว', 'Alert language updated'),
                            'success'
                          )
                        )
                        .catch((err) => showToast(String(err), 'error'));
                    }}
                    className={SELECT_CONTROL_CLASS}
                  >
                    <option value="lo">ພາສາລາວ (Lao)</option>
                    <option value="th">ภาษาไทย (Thai)</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              {/* Registered Devices List */}
              <div className="space-y-2.5">
                <div className="text-xs font-semibold text-ink-muted">
                  {pick('ອຸປະກອນທີ່ລົງທະບຽນຮັບແຈ້ງເຕືອນ', 'อุปกรณ์ที่ลงทะเบียนรับแจ้งเตือน', 'Registered Alert Devices')} ({devices.length})
                </div>
                {devices.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-hairline bg-surface-1/60 p-5 text-xs text-ink-muted flex items-center gap-3">
                    <BellOff className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {pick(
                        'ຍັງບໍ່ມີອຸປະກອນລົງທະບຽນ — ກົດປຸ່ມ "ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້" ດ້ານເທິງ',
                        'ยังไม่มีอุปกรณ์ลงทะเบียน — กดปุ่ม "เปิดรับแจ้งเตือนบนเครื่องนี้" ด้านบนเพื่อเริ่มรับแจ้งเตือน',
                        'No registered devices yet — click "Enable Alerts on This Device" above.'
                      )}
                    </span>
                  </div>
                ) : (
                  <ul className="space-y-2.5">
                    {devices.map((dev) => {
                      const isDeleting = deletingDeviceId === dev.deviceId;
                      return (
                        <li
                          key={dev.deviceId}
                          className="rounded-xl border border-hairline bg-surface-1 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                        >
                          <div className="space-y-1.5">
                            <div className="flex items-center gap-2">
                              <CheckCircle2 className="h-4 w-4 text-success-ink shrink-0" aria-hidden="true" />
                              <span className="text-sm font-semibold text-ink">{dev.deviceLabel}</span>
                              <span className="text-[11px] text-ink-muted">({dev.platform})</span>
                            </div>
                            <div className="flex flex-wrap gap-3.5 pt-1 text-xs text-ink-soft">
                              {(
                                [
                                  ['voidOrder', pick('ຍົກເລີກບິນ', 'ยกเลิกบิล', 'Voids')],
                                  ['shiftClosed', pick('ສະຫຼຸບປິດກະ', 'สรุปปิดกะ', 'Shift Close')],
                                  ['lowStock', pick('ສະຕັອກຕ່ຳ', 'สต็อกต่ำ', 'Low Stock')],
                                  ['upsPowerAlert', pick('ໄຟດັບ (UPS)', 'ไฟดับ (UPS)', 'Power / UPS')],
                                ] as const
                              ).map(([prefKey, prefLabel]) => (
                                <label
                                  key={prefKey}
                                  className="inline-flex min-h-7 items-center gap-1.5 cursor-pointer"
                                >
                                  <input
                                    type="checkbox"
                                    checked={dev.alertPrefs[prefKey]}
                                    onChange={(e) => {
                                      if (!user) return;
                                      void updateDeviceAlertPrefs(user.uid, dev, {
                                        ...dev.alertPrefs,
                                        [prefKey]: e.target.checked,
                                      }).catch((err) => showToast(String(err), 'error'));
                                    }}
                                    className="h-4 w-4 accent-primary cursor-pointer"
                                  />
                                  <span>{prefLabel}</span>
                                </label>
                              ))}
                            </div>
                          </div>

                          <button
                            type="button"
                            disabled={isDeleting}
                            aria-label={pick(
                              `ລຶບອຸປະກອນ ${dev.deviceLabel}`,
                              `ลบอุปกรณ์ ${dev.deviceLabel}`,
                              `Remove device ${dev.deviceLabel}`
                            )}
                            onClick={() => {
                              if (!user || isDeleting) return;
                              setDeletingDeviceId(dev.deviceId);
                              void deleteOwnerDevice(user.uid, dev.deviceId)
                                .then(() =>
                                  showToast(
                                    pick('ລຶບອຸປະກອນຮັບແຈ້ງເຕືອນແລ້ວ', 'ลบอุปกรณ์รับแจ้งเตือนแล้ว', 'Removed alert device'),
                                    'success'
                                  )
                                )
                                .catch((err) => showToast(String(err), 'error'))
                                .finally(() => setDeletingDeviceId(null));
                            }}
                            className={`${BUTTON_BASE} ${BUTTON_VARIANTS.dangerOutline} min-h-9 self-start sm:self-center px-3.5 py-1.5 text-xs`}
                          >
                            {isDeleting ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            ) : (
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            )}
                            <span>{pick('ລຶບອຸປະກອນ', 'ลบอุปกรณ์', 'Remove')}</span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Native <dialog> Disconnect Terminal Confirmation (click backdrop or Esc to close) */}
      <dialog
        ref={revokeDialogRef}
        aria-labelledby={`${uid}-revoke-term-title`}
        onClose={() => {
          if (!revokeBusy) setRevokeTarget(null);
        }}
        onClick={(e) => {
          if (e.target === e.currentTarget && !revokeBusy) {
            setRevokeTarget(null);
          }
        }}
        className="m-auto w-[min(440px,calc(100vw-2rem))] rounded-2xl border border-hairline bg-canvas p-0 text-ink shadow-2xl"
      >
        <div className="p-6 space-y-5">
          <div className="flex items-start gap-3.5">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger-ink">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1.5">
              <h2 id={`${uid}-revoke-term-title`} className="font-google-display text-base font-semibold text-ink">
                {pick(
                  `ຍົກເລີກການເຊື່ອມຕໍ່ເຄື່ອງ ${revokeTarget?.label ?? ''}?`,
                  `ยกเลิกการเชื่อมต่อเครื่อง ${revokeTarget?.label ?? ''}?`,
                  `Disconnect terminal ${revokeTarget?.label ?? ''}?`
                )}
              </h2>
              <p className="text-xs text-ink-muted leading-relaxed">
                {pick(
                  'ເຄື່ອງ POS ນີ້ຈະຢຸດສົ່ງຍອດ ແລະ ແຈ້ງເຕືອນມາຍັງມືຖືທັນທີ ຈົນກວ່າຈະຈັບຄູ່ລະຫັດ 6 ຫຼັກໃໝ່ (ການຂາຍໜ້າຮ້ານຍັງໃຊ້ໄດ້ປົກກະຕິ 100%)',
                  'เครื่อง POS นี้จะหยุดส่งยอดและแจ้งเตือนมายังมือถือทันที จนกว่าจะเชื่อมต่อด้วยรหัส 6 หลักใหม่ (การขายหน้าร้านยังคงใช้งานได้ปกติ 100%)',
                  'This POS terminal will stop sending mobile summaries and alerts until re-paired with a 6-digit code. Counter sales remain 100% unaffected.'
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2.5 pt-1">
            <button
              type="button"
              autoFocus
              disabled={revokeBusy}
              onClick={() => setRevokeTarget(null)}
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.secondary} min-h-10 px-4 py-2 text-xs`}
            >
              {pick('ຍົກເລີກ', 'ยกเลิก', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={revokeBusy}
              onClick={() => void handleConfirmRevokeTerminal()}
              className={`${BUTTON_BASE} ${BUTTON_VARIANTS.danger} min-h-10 px-5 py-2 text-xs`}
            >
              {revokeBusy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>
                {revokeBusy
                  ? pick('ກຳລັງຍົກເລີກ...', 'กำลังดำเนินการ...', 'Disconnecting...')
                  : pick('ຢືນຢັນຍົກເລີກ', 'ยืนยันยกเลิกเชื่อมต่อ', 'Disconnect Terminal')}
              </span>
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
};
