import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import {
  AlertTriangle,
  Bell,
  BellOff,
  CheckCircle2,
  Download,
  EyeOff,
  Laptop,
  LogOut,
  Plus,
  QrCode,
  ShieldCheck,
  Smartphone,
  Store,
  Trash2,
  Unlink,
  Zap,
} from 'lucide-react';
import { usePortalI18n, type PortalLocale } from '../i18n/portal-i18n.tsx';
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

export const OwnerPwaPage: React.FC = () => {
  const { locale, pick, formatMoneySatang, formatDateTime } = usePortalI18n();
  const uid = useId();
  const initialQuery = useMemo(() => readInitialPairParams(), []);

  // Auth state
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authTab, setAuthTab] = useState<'signin' | 'signup'>('signin');
  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  // PWA Install API state (Modern Web Guidance `install-web-app`)
  const supportsWebInstall = useMemo(
    () => typeof Navigator !== 'undefined' && typeof (Navigator.prototype as unknown as { install?: unknown }).install === 'function',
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

  // Pairing form
  const [pairCodeInput, setPairCodeInput] = useState(initialQuery.pairCode);
  const [pairTargetStoreId, setPairTargetStoreId] = useState<string>('');
  const [pairBusy, setPairBusy] = useState(false);

  // Filters, FCM, Toast & Revoke native <dialog>
  const [eventFilter, setEventFilter] = useState<string>('ALL');
  const [pushBusy, setPushBusy] = useState(false);
  const [toast, setToast] = useState<{ msg: string; tone: 'success' | 'error' | 'info' } | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<TerminalPublicRecord | null>(null);
  const revokeDialogRef = useRef<HTMLDialogElement | null>(null);

  const showToast = (msg: string, tone: 'success' | 'error' | 'info' = 'info') => {
    setToast({ msg, tone });
  };

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 5000);
    return () => clearTimeout(t);
  }, [toast]);

  // Capture beforeinstallprompt fallback per Modern Web Guidance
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

  // Foreground FCM push banner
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

  // Subscribe to selected store's dailySummaries, events & terminals
  useEffect(() => {
    if (!user || !selectedStoreId) {
      setSummaries([]);
      setEvents([]);
      setTerminals([]);
      return;
    }
    const unsubSum = subscribeStoreDailySummaries(selectedStoreId, setSummaries);
    const unsubEvt = subscribeStoreEvents(selectedStoreId, setEvents);
    const unsubTerm = subscribeStoreTerminals(selectedStoreId, setTerminals);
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

  const handleInstallPwaClick = async () => {
    if (installPending) return;
    setInstallPending(true);
    try {
      if (supportsWebInstall) {
        await (navigator as Navigator & { install: () => Promise<void> }).install();
        setInstallStatusMsg(
          pick('ຕິດຕັ້ງແອັບ Owner PWA ແລ້ວ', 'ติดตั้งแอป Owner PWA แล้ว', 'Owner PWA installed or opened.')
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
              `ລົງທະບຽນອຸປະກອນຮັບແຈ້ງເຕືອນ (Emulator Mode: ${res.tokenPreview})`,
              `ลงทะเบียนอุปกรณ์รับแจ้งเตือนแล้ว (Emulator Mode: ${res.tokenPreview})`,
              `Registered push device in Local Emulator mode (${res.tokenPreview})`
            )
          : pick(
              'ເປີດຮັບແຈ້ງເຕືອນ FCM Web Push ສຳເລັດແລ້ວ',
              'เปิดรับแจ้งเตือน FCM Web Push สำเร็จแล้ว',
              'FCM Web Push notifications enabled for this device'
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
    if (!user || !revokeTarget) return;
    const target = revokeTarget;
    setRevokeTarget(null);
    try {
      await revokeStoreTerminalWithCloud(user, {
        storeId: target.storeId,
        terminalId: target.terminalId,
      });
      showToast(
        pick(
          `ຍົກເລີກສິດເຄື່ອງ ${target.label} (${target.terminalId}) ແລ້ວ`,
          `เพิกถอนสิทธิ์เครื่อง ${target.label} (${target.terminalId}) เรียบร้อยแล้ว`,
          `Revoked terminal ${target.label} (${target.terminalId})`
        ),
        'success'
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), 'error');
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

  return (
    <div className="bg-surface-1/60 min-h-[calc(100vh-64px)] py-8">
      <div className="mx-auto max-w-[1120px] px-4 sm:px-6 space-y-6">
        {/* Top Banner: Title + Emulator Badge + Progressive PWA Install CTA */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="font-google-display text-2xl sm:text-3xl font-normal tracking-[-0.25px] text-ink">
                {pick('Owner Companion PWA', 'Owner Companion PWA', 'Owner Companion PWA')}
              </h1>
              <span className="rounded-[48px] bg-primary-soft px-2.5 py-0.5 text-xs font-medium text-primary-dark">
                Read-Only Cloud
              </span>
              {IS_EMULATOR_MODE && (
                <span className="rounded-[48px] border border-hairline bg-canvas px-2.5 py-0.5 text-xs font-medium text-ink-muted">
                  Firebase Local Emulator
                </span>
              )}
            </div>
            <p className="text-sm text-ink-muted">
              {pick(
                'ຕິດຕາມຍອດຂາຍ, ປິດກະ Z-Report ແລະ ຮັບແຈ້ງເຕືອນ FCM ຈາກເຄື່ອງ RUBE POS ໜ້າຮ້ານແບບປອດໄພ',
                'ติดตามยอดขาย ปิดกะ Z-Report และรับแจ้งเตือน FCM จากเครื่อง RUBE POS หน้าร้านแบบปลอดภัย',
                'Monitor live store sales, Z-Reports, and FCM alerts from your RUBE POS terminals (strictly read-only).'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {showInstallBtn && (
              <button
                type="button"
                aria-disabled={installPending ? 'true' : undefined}
                onClick={() => void handleInstallPwaClick()}
                className="inline-flex h-10 items-center gap-2 rounded-[48px] border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/50"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('ຕິດຕັ້ງແອັບ PWA', 'ติดตั้งแอป PWA', 'Install PWA App')}</span>
              </button>
            )}
            {user && (
              <button
                type="button"
                onClick={() => void signOutOwner()}
                className="inline-flex h-10 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 text-xs font-medium text-ink-soft hover:border-ink hover:text-ink"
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
            role="status"
            aria-live="polite"
            className={`rounded-[4px] border px-4 py-3 text-sm flex items-center justify-between gap-3 ${
              toast?.tone === 'error'
                ? 'border-danger/40 bg-danger-soft text-danger'
                : toast?.tone === 'success'
                  ? 'border-success/30 bg-success-soft text-success'
                  : 'border-primary/30 bg-primary-soft text-primary-dark'
            }`}
          >
            <span>{toast?.msg ?? installStatusMsg}</span>
            <button
              type="button"
              onClick={() => {
                setToast(null);
                setInstallStatusMsg(null);
              }}
              className="text-xs font-medium underline"
            >
              {pick('ປິດ', 'ปิด', 'Dismiss')}
            </button>
          </div>
        )}

        {/* iOS 16.4+ Safari Add-to-Home-Screen 2-Step Visual Guide */}
        {showIosInstallGuide && (
          <div className="rounded-[4px] border border-primary/35 bg-primary-soft/60 p-4 flex items-start gap-3">
            <Smartphone className="h-5 w-5 text-primary shrink-0 mt-0.5" aria-hidden="true" />
            <div className="space-y-1 text-xs sm:text-sm text-ink-soft">
              <div className="font-google-display font-medium text-ink">
                {pick(
                  'ວິທີເປີດແຈ້ງເຕືອນເທິງ iPhone / iPad (iOS 16.4+)',
                  'วิธีเปิดแจ้งเตือนบน iPhone / iPad (iOS 16.4+)',
                  'How to Enable Push Alerts on iPhone / iPad (iOS 16.4+)'
                )}
              </div>
              <ol className="list-decimal pl-5 space-y-1">
                <li>
                  {pick(
                    'ແຕະປຸ່ມ Share (ສີ່ຫຼ່ຽມລູກສອນຂຶ້ນ) ໃນ Safari ແລ້ວເລືອກ "Add to Home Screen"',
                    'แตะปุ่ม Share ใน Safari แล้วเลือก "Add to Home Screen" (เพิ่มไปยังหน้าจอโฮม)',
                    'Tap the Share icon in Safari and select "Add to Home Screen".'
                  )}
                </li>
                <li>
                  {pick(
                    'ເປີດແອັບ "RUBE Owner" ຈາກໜ້າຈໍຫຼັກ ແລ້ວກົດປຸ່ມ "ເປີດຮັບແຈ້ງເຕືອນ FCM"',
                    'เปิดแอป "RUBE Owner" จากหน้าจอโฮม แล้วกดปุ่ม "เปิดรับแจ้งเตือน FCM"',
                    'Open "RUBE Owner" from your Home Screen, then tap "Enable Push Notifications".'
                  )}
                </li>
              </ol>
            </div>
          </div>
        )}

        {/* =================================================================== */}
        {/* AUTHENTICATION SCREEN (Google Sign-In + Email/Password — Free 100%) */}
        {/* =================================================================== */}
        {!authReady ? (
          <div className="rounded-[4px] border border-hairline bg-canvas p-12 text-center text-sm text-ink-muted">
            {pick('ກຳລັງກວດສອບສະຖານະບັນຊີ...', 'กำลังตรวจสอบสถานะบัญชี...', 'Checking session...')}
          </div>
        ) : !user ? (
          <div className="mx-auto max-w-[460px] rounded-[4px] border border-hairline bg-canvas p-6 sm:p-8 space-y-6">
            <div className="space-y-1.5 text-center">
              <div className="mx-auto inline-flex h-12 w-12 items-center justify-center rounded-full bg-primary-soft text-primary">
                <ShieldCheck className="h-6 w-6" aria-hidden="true" />
              </div>
              <h2 className="font-google-display text-xl font-medium text-ink">
                {pick('ເຂົ້າສູ່ລະບົບບັນຊີເຈົ້າຂອງຮ້ານ', 'เข้าสู่ระบบบัญชีเจ้าของร้าน', 'Sign In to Owner Companion')}
              </h2>
              <p className="text-xs text-ink-muted">
                {pick(
                  'ໃຊ້ Google Sign-In ຫຼື ອີເມວ/ລະຫັດຜ່ານ (ຟຣີ 100% ບໍ່ມີຄ່າ SMS)',
                  'ใช้ Google Sign-In หรือ อีเมล/รหัสผ่าน (ฟรี 100% ไม่มีค่า SMS)',
                  'Sign in with Google or Email/Password (100% free).'
                )}
              </p>
            </div>

            <button
              type="button"
              disabled={authBusy}
              onClick={() => void handleGoogleSignIn()}
              className="inline-flex h-11 w-full items-center justify-center gap-2.5 rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-sm font-medium text-ink hover:border-primary hover:bg-surface-1 disabled:opacity-50"
            >
              <span className="font-bold text-primary" aria-hidden="true">G</span>
              <span>{pick('ເຂົ້າສູ່ລະບົບດ້ວຍ Google', 'เข้าสู่ระบบด้วย Google', 'Continue with Google')}</span>
            </button>

            <div className="relative flex items-center justify-center">
              <div className="flex-1 border-t border-hairline" />
              <span className="shrink-0 whitespace-nowrap bg-canvas px-3 text-xs text-ink-muted">
                {pick('ຫຼື ໃຊ້ອີເມວ', 'หรือใช้อีเมล', 'or use email')}
              </span>
              <div className="flex-1 border-t border-hairline" />
            </div>

            <div className="grid grid-cols-2 rounded-[48px] border border-hairline bg-surface-1 p-1 text-xs font-medium">
              <button
                type="button"
                aria-pressed={authTab === 'signin'}
                onClick={() => {
                  setAuthTab('signin');
                  setAuthError(null);
                }}
                className={`h-9 rounded-[48px] ${
                  authTab === 'signin' ? 'bg-canvas text-primary shadow-xs' : 'text-ink-muted'
                }`}
              >
                {pick('ເຂົ້າສູ່ລະບົບ', 'เข้าสู่ระบบ', 'Sign In')}
              </button>
              <button
                type="button"
                aria-pressed={authTab === 'signup'}
                onClick={() => {
                  setAuthTab('signup');
                  setAuthError(null);
                }}
                className={`h-9 rounded-[48px] ${
                  authTab === 'signup' ? 'bg-canvas text-primary shadow-xs' : 'text-ink-muted'
                }`}
              >
                {pick('ສ້າງບັນຊີໃໝ່', 'สร้างบัญชีใหม่', 'Create Account')}
              </button>
            </div>

            <form onSubmit={(e) => void handleEmailAuthSubmit(e)} className="space-y-4">
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-email`} className="block text-xs font-medium text-ink">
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
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="owner@shop.la"
                  className="h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-sm text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>

              <div className="space-y-1.5">
                <label htmlFor={`${uid}-password`} className="block text-xs font-medium text-ink">
                  {pick('ລະຫັດຜ່ານ', 'รหัสผ่าน', 'Password')}
                </label>
                <input
                  id={`${uid}-password`}
                  name="password"
                  type="password"
                  required
                  minLength={6}
                  autoComplete={authTab === 'signin' ? 'current-password' : 'new-password'}
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="••••••"
                  className="h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-sm text-ink focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>

              {authError && (
                <div role="alert" className="rounded-[4px] border border-danger/40 bg-danger-soft px-3 py-2 text-xs text-danger">
                  {authError}
                </div>
              )}

              <button
                type="submit"
                disabled={authBusy}
                className="h-11 w-full rounded-[48px] bg-primary font-google-display text-sm font-medium text-white hover:bg-primary-hover disabled:opacity-50"
              >
                {authTab === 'signin'
                  ? pick('ເຂົ້າສູ່ລະບົບດ້ວຍອີເມວ', 'เข้าสู่ระบบด้วยอีเมล', 'Sign In with Email')
                  : pick('ສ້າງບັນຊີເຈົ້າຂອງຮ້ານຟຣີ', 'สร้างบัญชีเจ้าของร้านฟรี', 'Create Free Owner Account')}
              </button>
            </form>
          </div>
        ) : (
          /* ================================================================= */
          /* AUTHENTICATED MULTI-STORE OWNER COMPANION DASHBOARD               */
          /* ================================================================= */
          <div className="space-y-6">
            {/* 1. Multi-Store Switcher + 6-Digit QR Pairing Card */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 rounded-[4px] border border-hairline bg-canvas p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Store className="h-4 w-4 text-primary" aria-hidden="true" />
                    <h2 className="font-google-display text-base font-medium text-ink">
                      {pick('ຮ້ານຄ້າທີ່ເຊື່ອມຕໍ່ແລ້ວ', 'ร้านค้าที่เชื่อมต่อแล้ว', 'Connected Stores')} ({stores.length})
                    </h2>
                  </div>
                  <span className="text-xs text-ink-muted">{user.email || user.uid}</span>
                </div>

                {stores.length === 0 ? (
                  <div className="rounded-[4px] border border-dashed border-hairline bg-surface-1 p-6 text-center text-sm text-ink-muted">
                    {pick(
                      'ຍັງບໍ່ມີເຄື່ອງ POS ເຊື່ອມຕໍ່ — ປ້ອນລະຫັດ QR 6 ຫຼັກຈາກໜ້າຕັ້ງຄ່າ RUBE POS ດ້ານຂວາ',
                      'ยังไม่มีเครื่อง POS เชื่อมต่อ — กรอกรหัส QR 6 หลักจากหน้าตั้งค่า RUBE POS ด้านขวา',
                      'No POS terminals linked yet — enter the 6-digit pairing code from your Windows POS settings.'
                    )}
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
                          className={`inline-flex min-h-[42px] items-center gap-2 rounded-[48px] border px-4 py-1.5 text-xs font-medium ${
                            active
                              ? 'border-primary bg-primary-soft text-primary-dark'
                              : 'border-hairline bg-canvas text-ink-soft hover:border-primary'
                          }`}
                        >
                          <span>{st.storeName}</span>
                          <span className="text-[11px] opacity-75 tabular-nums-google">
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
                className="lg:col-span-5 min-w-0 rounded-[4px] border border-hairline bg-canvas p-5 space-y-3"
              >
                <div className="flex items-center gap-2">
                  <QrCode className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                  <h2 className="font-google-display text-base font-medium text-ink">
                    {pick('ເຊື່ອມຕໍ່ເຄື່ອງ POS ໃໝ່ (ລະຫັດ 6 ຫຼັກ)', 'เชื่อมต่อเครื่อง POS ใหม่ (รหัส 6 หลัก)', 'Link New POS Terminal (6-Digit Code)')}
                  </h2>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 min-w-0">
                  <div className="flex-1 min-w-0">
                    <label htmlFor={`${uid}-pair-code`} className="sr-only">
                      {pick('ລະຫັດຈັບຄູ່ 6 ຫຼັກ', 'รหัสจับคู่ 6 หลัก', '6-digit pairing code')}
                    </label>
                    <input
                      id={`${uid}-pair-code`}
                      name="pairCode"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={pairCodeInput}
                      onChange={(e) => setPairCodeInput(e.target.value.replace(/[^0-9]/g, '').slice(0, 6))}
                      placeholder="123456"
                      className="h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3.5 text-center font-google-display text-lg tracking-[0.25em] text-ink tabular-nums-google focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={pairBusy}
                    className="inline-flex h-11 shrink-0 items-center justify-center gap-1.5 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    <span>{pick('ເຊື່ອມຕໍ່', 'เชื่อมต่อ', 'Link POS')}</span>
                  </button>
                </div>
                {stores.length > 0 && (
                  <div className="flex items-center gap-2 text-xs min-w-0">
                    <label htmlFor={`${uid}-target-store`} className="text-ink-muted shrink-0">
                      {pick('ເພີ່ມເຂົ້າ:', 'เพิ่มเข้า:', 'Attach to:')}
                    </label>
                    <select
                      id={`${uid}-target-store`}
                      value={pairTargetStoreId}
                      onChange={(e) => setPairTargetStoreId(e.target.value)}
                      className="h-9 min-w-0 flex-1 w-full max-w-full truncate rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink"
                    >
                      <option value="">
                        {pick('ສ້າງຮ້ານ / ສາຂາໃໝ່', 'สร้างร้าน / สาขาใหม่', 'Create new store / branch')}
                      </option>
                      {stores.map((st) => (
                        <option key={st.storeId} value={st.storeId}>
                          {st.storeName} ({st.storeId})
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </form>
            </div>

            {/* 2. Read-Only KPI Summary Cards for Active Store */}
            {activeStore && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-1.5">
                    <div className="text-xs text-ink-muted">
                      {pick('ຍອດຂາຍສຸດທິລ່າສຸດ', 'ยอดขายสุทธิล่าสุด', 'Latest Net Sales')} ({latestSummary?.businessDateYmd ?? '—'})
                    </div>
                    <div className="font-google-display text-2xl font-medium text-ink tabular-nums-google">
                      {formatMoneySatang(latestSummary?.netSalesSatang ?? 0, activeStore.currencyCode)}
                    </div>
                    <div className="text-xs text-ink-muted tabular-nums-google">
                      {pick('ຈຳນວນບິນ:', 'จำนวนบิล:', 'Orders:')} {latestSummary?.completedOrderCount ?? 0}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-1.5">
                    <div className="text-xs text-ink-muted">
                      {pick('ຍອດຍົກເລີກບິນ (Void)', 'ยอดยกเลิกบิล (Void)', 'Voided Sales')}
                    </div>
                    <div className="font-google-display text-2xl font-medium text-danger tabular-nums-google">
                      {formatMoneySatang(latestSummary?.totalVoidSatang ?? 0, activeStore.currencyCode)}
                    </div>
                    <div className="text-xs text-ink-muted tabular-nums-google">
                      {latestSummary?.voidOrderCount ?? 0} {pick('ບິນ', 'บิล', 'voided')}
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-1.5">
                    <div className="text-xs text-ink-muted">
                      {pick('ກະປັດຈຸບັນ & ສິນຄ້າໃກ້ໝົດ', 'กะปัจจุบันและสต็อกต่ำ', 'Active Shift & Low Stock')}
                    </div>
                    <div className="font-google-display text-xl font-medium text-ink tabular-nums-google">
                      {latestSummary?.activeShiftNumber ?? '—'}
                    </div>
                    <div className="text-xs text-ink-muted tabular-nums-google">
                      {pick('ສິນຄ້າຕ່ຳກວ່າເກນ:', 'สินค้าต่ำกว่าเกณฑ์:', 'Low stock items:')}{' '}
                      <strong>{latestSummary?.lowStockCount ?? 0}</strong>
                    </div>
                  </div>

                  <div className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-1.5">
                    <div className="text-xs text-ink-muted">
                      {pick('ອັບເດດຈາກ POS ລ່າສຸດ', 'อัปเดตจาก POS ล่าสุด', 'Last POS Heartbeat')}
                    </div>
                    <div className="font-google-display text-base font-medium text-primary-dark tabular-nums-google">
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
                  <section className="lg:col-span-7 rounded-[4px] border border-hairline bg-canvas overflow-hidden">
                    <div className="border-b border-hairline px-5 py-4 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
                        <h2 className="font-google-display text-base font-medium text-ink">
                          {pick('ຟີດແຈ້ງເຕືອນ & ເຫດການສຳຄັນ', 'ฟีดแจ้งเตือนและเหตุการณ์สำคัญ', 'Live Alerts & Z-Reports')}
                        </h2>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {[
                          { id: 'ALL', label: pick('ທັງໝົດ', 'ทั้งหมด', 'All') },
                          { id: 'VOID_ORDER', label: 'Void' },
                          { id: 'SHIFT_CLOSED', label: 'Z-Report' },
                          { id: 'LOW_STOCK', label: pick('ສະຕັອກຕ່ຳ', 'สต็อกต่ำ', 'Low Stock') },
                          { id: 'UPS_POWER_ALERT', label: 'UPS' },
                        ].map((tab) => (
                          <button
                            key={tab.id}
                            type="button"
                            aria-pressed={eventFilter === tab.id}
                            onClick={() => setEventFilter(tab.id)}
                            className={`h-7 rounded-[48px] px-2.5 text-[11px] font-medium ${
                              eventFilter === tab.id
                                ? 'bg-primary-soft text-primary-dark'
                                : 'text-ink-muted hover:bg-surface-1'
                            }`}
                          >
                            {tab.label}
                          </button>
                        ))}
                      </div>
                    </div>

                    {filteredEvents.length === 0 ? (
                      <div className="p-8 text-center text-sm text-ink-muted">
                        {pick('ຍັງບໍ່ມີເຫດການແຈ້ງເຕືອນ', 'ยังไม่มีเหตุการณ์แจ้งเตือน', 'No alert events yet')}
                      </div>
                    ) : (
                      <ul className="divide-y divide-hairline max-h-[420px] overflow-y-auto">
                        {filteredEvents.map((ev) => {
                          const highlighted = initialQuery.eventParam === ev.eventId;
                          const p = ev.payload ?? {};
                          const cur = String(p.currencyCode ?? activeStore.currencyCode);
                          return (
                            <li
                              key={ev.eventId}
                              className={`px-5 py-3.5 space-y-1 ${
                                highlighted ? 'bg-primary-soft/60' : 'hover:bg-surface-1/50'
                              }`}
                            >
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span
                                  className={`inline-flex items-center gap-1 rounded-[48px] px-2.5 py-0.5 text-[11px] font-medium ${
                                    ev.eventType === 'VOID_ORDER' || ev.eventType === 'UPS_POWER_ALERT'
                                      ? 'bg-danger-soft text-danger'
                                      : ev.eventType === 'SHIFT_CLOSED'
                                        ? 'bg-primary-soft text-primary-dark'
                                        : 'bg-surface-2 text-ink-soft'
                                  }`}
                                >
                                  {ev.eventType === 'UPS_POWER_ALERT' && (
                                    <Zap className="h-3 w-3" aria-hidden="true" />
                                  )}
                                  {ev.eventType}
                                </span>
                                <span className="text-[11px] text-ink-muted tabular-nums-google">
                                  {formatDateTime(ev.createdAtIso)}
                                </span>
                              </div>
                              <div className="text-sm text-ink">
                                {ev.eventType === 'VOID_ORDER' && (
                                  <>
                                    #{String(p.receiptNumber ?? '-')} ·{' '}
                                    <strong className="tabular-nums-google text-danger">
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
                    <section className="rounded-[4px] border border-hairline bg-canvas p-5 space-y-3">
                      <h2 className="font-google-display text-base font-medium text-ink">
                        {pick('ແຍກຕາມຊ່ອງທາງຊຳລະເງິນ', 'แยกตามช่องทางชำระเงิน', 'Payment Breakdown')}
                      </h2>
                      {!latestSummary || latestSummary.paymentBreakdown.length === 0 ? (
                        <p className="text-xs text-ink-muted">
                          {pick('ຍັງບໍ່ມີຂໍ້ມູນຍອດຊຳລະມື້ນີ້', 'ยังไม่มีข้อมูลยอดชำระวันนี้', 'No payment breakdown recorded today.')}
                        </p>
                      ) : (
                        <div className="space-y-2.5">
                          {latestSummary.paymentBreakdown.map((entry) => {
                            const total = Math.max(1, latestSummary.netSalesSatang);
                            const pct = Math.min(100, Math.round((entry.amountSatang * 100) / total));
                            return (
                              <div key={entry.method} className="space-y-1">
                                <div className="flex items-center justify-between text-xs">
                                  <span className="font-medium text-ink">{entry.method}</span>
                                  <span className="tabular-nums-google text-ink-soft">
                                    {formatMoneySatang(entry.amountSatang, activeStore.currencyCode)} ({pct}%)
                                  </span>
                                </div>
                                <div className="h-2 w-full rounded-full bg-surface-2 overflow-hidden">
                                  <div
                                    className="h-full rounded-full bg-primary"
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
                    <section className="rounded-[4px] border border-hairline bg-canvas overflow-hidden">
                      <div className="border-b border-hairline px-5 py-3.5 flex items-center gap-2">
                        <Laptop className="h-4 w-4 text-primary" aria-hidden="true" />
                        <h2 className="font-google-display text-base font-medium text-ink">
                          {pick('ເຄື່ອງ POS ທີ່ເຊື່ອມຕໍ່', 'เครื่อง POS ที่เชื่อมต่อ', 'Paired POS Terminals')} ({terminals.length})
                        </h2>
                      </div>
                      {terminals.length === 0 ? (
                        <div className="p-5 text-xs text-ink-muted">—</div>
                      ) : (
                        <ul className="divide-y divide-hairline">
                          {terminals.map((term) => (
                            <li key={term.terminalId} className="px-5 py-3.5 flex items-center justify-between gap-3">
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-sm font-medium text-ink truncate">
                                    {term.label}
                                  </span>
                                  <span
                                    className={`rounded-[48px] px-2 py-0.5 text-[11px] font-medium ${
                                      term.revoked
                                        ? 'bg-danger-soft text-danger'
                                        : 'bg-success-soft text-success'
                                    }`}
                                  >
                                    {term.revoked
                                      ? pick('ຍົກເລີກແລ້ວ', 'เพิกถอนแล้ว', 'Revoked')
                                      : pick('ອອນໄລນ໌', 'เชื่อมต่ออยู่', 'Active')}
                                  </span>
                                </div>
                                <div className="text-[11px] text-ink-muted tabular-nums-google">
                                  {term.terminalId} · v{term.appVersion} · {formatDateTime(term.lastSeenAtIso)}
                                </div>
                              </div>
                              {!term.revoked && (
                                <button
                                  type="button"
                                  onClick={() => setRevokeTarget(term)}
                                  className="inline-flex h-8 shrink-0 items-center gap-1 rounded-[48px] border border-danger/40 px-3 text-xs font-medium text-danger hover:bg-danger-soft/60"
                                >
                                  <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                                  <span>{pick('ຕັດສິດ', 'เพิกถอน', 'Revoke')}</span>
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
                  <section className="rounded-[4px] border border-hairline bg-canvas overflow-hidden">
                    <div className="border-b border-hairline px-5 py-3.5">
                      <h2 className="font-google-display text-base font-medium text-ink">
                        {pick('ປະຫວັດສະຫຼຸບຍອດຂາຍລາຍວັນ (14 ວັນລ່າສຸດ)', 'ประวัติสรุปยอดขายรายวัน (14 วันล่าสุด)', 'Daily Sales History (Last 14 Days)')}
                      </h2>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[520px] text-left border-collapse text-xs sm:text-sm">
                        <caption className="sr-only">Daily sales summary history</caption>
                        <thead>
                          <tr className="border-b border-hairline bg-surface-1 text-xs font-medium text-ink-muted whitespace-nowrap">
                            <th scope="col" className="px-4 sm:px-5 py-3">{pick('ວັນທີ', 'วันที่', 'Date')}</th>
                            <th scope="col" className="px-4 sm:px-5 py-3">{pick('ຍອດຂາຍສຸດທິ', 'ยอดขายสุทธิ', 'Net Sales')}</th>
                            <th scope="col" className="px-4 sm:px-5 py-3">{pick('ບິນສຳເລັດ', 'บิลสำเร็จ', 'Orders')}</th>
                            <th scope="col" className="px-4 sm:px-5 py-3">{pick('ຍົກເລີກ (Void)', 'ยกเลิก (Void)', 'Voided')}</th>
                            <th scope="col" className="px-4 sm:px-5 py-3">{pick('ສິນຄ້າໃກ້ໝົດ', 'สต็อกต่ำ', 'Low Stock')}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-hairline tabular-nums-google whitespace-nowrap">
                          {summaries.map((s) => (
                            <tr key={s.businessDateYmd}>
                              <th scope="row" className="px-4 sm:px-5 py-3 font-medium text-ink">{s.businessDateYmd}</th>
                              <td className="px-4 sm:px-5 py-3 font-medium text-ink">
                                {formatMoneySatang(s.netSalesSatang, s.currencyCode)}
                              </td>
                              <td className="px-4 sm:px-5 py-3 text-ink-soft">{s.completedOrderCount}</td>
                              <td className="px-4 sm:px-5 py-3 text-danger">
                                {s.voidOrderCount} ({formatMoneySatang(s.totalVoidSatang, s.currencyCode)})
                              </td>
                              <td className="px-4 sm:px-5 py-3 text-ink-soft">{s.lowStockCount}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </section>
                )}
              </>
            )}

            {/* 3. FCM Web Push Preferences & Lock-Screen Privacy Card */}
            <section className="rounded-[4px] border border-hairline bg-canvas p-5 sm:p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <Bell className="h-4 w-4 text-primary" aria-hidden="true" />
                    <h2 className="font-google-display text-base font-medium text-ink">
                      {pick('ການແຈ້ງເຕືອນ FCM Web Push & ຄວາມເປັນສ່ວນຕົວ', 'การแจ้งเตือน FCM Web Push และความเป็นส่วนตัว', 'FCM Web Push & Lock-Screen Privacy')}
                    </h2>
                  </div>
                  <p className="text-xs text-ink-muted">
                    {pick(
                      'ເປີດແຈ້ງເຕືອນເທິງອຸປະກອນນີ້ ແລະ ຕັ້ງຄ່າຊ່ອນຍອດເງິນເທິງໜ້າຈໍລັອກໄດ້ທຸກເວລາ',
                      'เปิดแจ้งเตือนบนอุปกรณ์นี้ และตั้งค่าซ่อนยอดเงินบนหน้าจอล็อกได้ทุกเมื่อ',
                      'Enable Web Push on this device and control lock-screen amount privacy.'
                    )}
                  </p>
                </div>

                <button
                  type="button"
                  disabled={pushBusy}
                  onClick={() => void handleEnablePushClick()}
                  className="inline-flex h-10 items-center gap-2 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50"
                >
                  <Bell className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {pick('ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້', 'เปิดรับแจ้งเตือนบนเครื่องนี้', 'Enable Push on This Device')}
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-hairline">
                {/* Lock-screen Privacy Toggle */}
                <label className="flex items-start justify-between gap-3 rounded-[4px] border border-hairline bg-surface-1 p-4 cursor-pointer">
                  <div className="space-y-1">
                    <div className="inline-flex items-center gap-1.5 text-sm font-medium text-ink">
                      <EyeOff className="h-4 w-4 text-primary" aria-hidden="true" />
                      <span>
                        {pick('ຊ່ອນຍອດເງິນເທິງໜ້າຈໍລັອກ', 'ซ่อนยอดเงินบนหน้าจอล็อก', 'Hide Amounts on Lock Screen')}
                      </span>
                    </div>
                    <p className="text-xs text-ink-muted">
                      {pick(
                        'ສະແດງສະເພາະເລກບິນ/ຊື່ກະໃນແຈ້ງເຕືອນ ໂດຍບໍ່ໂຊຈຳນວນເງິນຈົນກວ່າຈະແຕະເຂົ້າແອັບ',
                        'แสดงเฉพาะเลขบิล/ชื่อกะในข้อความแจ้งเตือน โดยไม่โชว์ตัวเลขยอดเงินจนกว่าจะแตะเข้าแอป',
                        'Shows receipt/shift ID only in push notifications until you unlock and open the app.'
                      )}
                    </p>
                  </div>
                  <input
                    type="checkbox"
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
                    className="mt-1 h-5 w-5 accent-primary"
                  />
                </label>

                {/* Push Notification Language */}
                <div className="rounded-[4px] border border-hairline bg-surface-1 p-4 flex items-center justify-between gap-3">
                  <div>
                    <label htmlFor={`${uid}-push-locale`} className="block text-sm font-medium text-ink">
                      {pick('ພາສາຂອງຂໍ້ຄວາມແຈ້ງເຕືອນ FCM', 'ภาษาของข้อความแจ้งเตือน FCM', 'FCM Push Notification Language')}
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
                            pick('ອັບເດດພາສາແຈ້ງເຕືອນແລ້ວ', 'อัปเดตภาษาแจ้งเตือนแล้ว', 'Push language updated'),
                            'success'
                          )
                        )
                        .catch((err) => showToast(String(err), 'error'));
                    }}
                    className="h-10 rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink"
                  >
                    <option value="lo">ພາສາລາວ (Lao)</option>
                    <option value="th">ภาษาไทย (Thai)</option>
                    <option value="en">English</option>
                  </select>
                </div>
              </div>

              {/* Registered Devices List */}
              <div className="space-y-2.5">
                <div className="text-xs font-medium text-ink-muted">
                  {pick('ອຸປະກອນທີ່ລົງທະບຽນຮັບແຈ້ງເຕືອນ', 'อุปกรณ์ที่ลงทะเบียนรับแจ้งเตือน', 'Registered Push Devices')} ({devices.length})
                </div>
                {devices.length === 0 ? (
                  <div className="rounded-[4px] border border-dashed border-hairline p-4 text-xs text-ink-muted flex items-center gap-2">
                    <BellOff className="h-4 w-4" aria-hidden="true" />
                    <span>
                      {pick(
                        'ຍັງບໍ່ມີອຸປະກອນລົງທະບຽນ — ກົດປຸ່ມ "ເປີດຮັບແຈ້ງເຕືອນເທິງເຄື່ອງນີ້" ດ້ານເທິງ',
                        'ยังไม่มีอุปกรณ์ลงทะเบียน — กดปุ่ม "เปิดรับแจ้งเตือนบนเครื่องนี้" ด้านบน',
                        'No registered devices yet — click "Enable Push on This Device" above.'
                      )}
                    </span>
                  </div>
                ) : (
                  <ul className="space-y-2.5">
                    {devices.map((dev) => (
                      <li
                        key={dev.deviceId}
                        className="rounded-[4px] border border-hairline bg-surface-1 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <CheckCircle2 className="h-4 w-4 text-success" aria-hidden="true" />
                            <span className="text-sm font-medium text-ink">{dev.deviceLabel}</span>
                            <span className="text-[11px] text-ink-muted">({dev.platform})</span>
                          </div>
                          <div className="flex flex-wrap gap-3 pt-1 text-xs text-ink-soft">
                            {(
                              [
                                ['voidOrder', 'Void'],
                                ['shiftClosed', 'Z-Report'],
                                ['lowStock', pick('ສະຕັອກຕ່ຳ', 'สต็อกต่ำ', 'Low Stock')],
                                ['upsPowerAlert', 'UPS'],
                              ] as const
                            ).map(([prefKey, prefLabel]) => (
                              <label key={prefKey} className="inline-flex items-center gap-1.5 cursor-pointer">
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
                                  className="h-4 w-4 accent-primary"
                                />
                                <span>{prefLabel}</span>
                              </label>
                            ))}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => {
                            if (!user) return;
                            void deleteOwnerDevice(user.uid, dev.deviceId)
                              .then(() =>
                                showToast(
                                  pick('ລຶບອຸປະກອນຮັບແຈ້ງເຕືອນແລ້ວ', 'ลบอุปกรณ์รับแจ้งเตือนแล้ว', 'Removed push device'),
                                  'success'
                                )
                              )
                              .catch((err) => showToast(String(err), 'error'));
                          }}
                          className="inline-flex h-9 items-center gap-1.5 self-start sm:self-center rounded-[48px] border border-hairline bg-canvas px-3 text-xs font-medium text-ink-muted hover:border-danger hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{pick('ລຶບອຸປະກອນ', 'ลบอุปกรณ์', 'Remove')}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </section>
          </div>
        )}
      </div>

      {/* Native <dialog> Revoke Terminal Confirmation (Modern Web Guidance) */}
      <dialog
        ref={revokeDialogRef}
        aria-labelledby={`${uid}-revoke-term-title`}
        onClose={() => setRevokeTarget(null)}
        className="m-auto w-[min(440px,calc(100vw-2rem))] rounded-[8px] border border-hairline bg-canvas p-0 text-ink shadow-xl"
      >
        <div className="p-6 space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h1 id={`${uid}-revoke-term-title`} className="font-google-display text-base font-medium text-ink">
                {pick(
                  `ຍົກເລີກສິດເຄື່ອງ ${revokeTarget?.label ?? ''}?`,
                  `เพิกถอนสิทธิ์เครื่อง ${revokeTarget?.label ?? ''}?`,
                  `Revoke terminal ${revokeTarget?.label ?? ''}?`
                )}
              </h1>
              <p className="text-xs text-ink-muted leading-relaxed">
                {pick(
                  'ເຄື່ອງ POS ນີ້ຈະບໍ່ສາມາດສົ່ງຍອດ ຫຼື ແຈ້ງເຕືອນຂຶ້ນ Cloud ໄດ້ອີກຈົນກວ່າຈະຈັບຄູ່ QR 6 ຫຼັກໃໝ່ (ການຂາຍອອບໄລນ໌ໜ້າຮ້ານຍັງໃຊ້ໄດ້ປົກກະຕິ)',
                  'เครื่อง POS นี้จะไม่สามารถส่งยอดหรือแจ้งเตือนขึ้น Cloud ได้อีกจนกว่าจะจับคู่ QR 6 หลักใหม่ (การขายออฟไลน์หน้าร้านยังใช้งานได้ปกติ)',
                  'This POS terminal will immediately stop syncing to Cloud until re-paired via 6-digit QR. Offline POS sales remain unaffected.'
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              autoFocus
              onClick={() => setRevokeTarget(null)}
              className="h-10 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink"
            >
              {pick('ຍົກເລີກ', 'ยกเลิก', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmRevokeTerminal()}
              className="h-10 rounded-[48px] bg-danger px-5 font-google-display text-xs font-medium text-white hover:opacity-90"
            >
              {pick('ຢືນຢັນຕັດສິດເຄື່ອງ', 'ยืนยันเพิกถอนสิทธิ์', 'Revoke Terminal')}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
};
