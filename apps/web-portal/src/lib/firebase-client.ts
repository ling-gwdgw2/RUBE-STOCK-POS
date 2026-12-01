import { getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  connectAuthEmulator,
  createUserWithEmailAndPassword,
  getAuth,
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  type Auth,
  type User,
} from 'firebase/auth';
import {
  collection,
  connectFirestoreEmulator,
  deleteDoc,
  doc,
  getFirestore,
  limit,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { getMessaging, getToken, isSupported as isMessagingSupported, onMessage } from 'firebase/messaging';
import type { PortalLocale } from '../i18n/portal-i18n.tsx';

export interface OwnerAlertPrefs {
  voidOrder: boolean;
  shiftClosed: boolean;
  lowStock: boolean;
  upsPowerAlert: boolean;
}

export interface OwnerProfileRecord {
  ownerUid: string;
  displayName: string;
  email: string;
  preferredLocale: PortalLocale;
  privacyHideAmountsOnLockScreen: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface OwnerDeviceRecord {
  deviceId: string;
  fcmToken: string;
  platform: 'ios_pwa' | 'android_pwa' | 'desktop_web';
  deviceLabel: string;
  alertPrefs: OwnerAlertPrefs;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StoreSummaryRecord {
  storeId: string;
  ownerUid: string;
  storeName: string;
  countryCode: string;
  currencyCode: string;
  profile: string;
  activeTerminalCount: number;
  lastHeartbeatAtIso: string;
}

export interface TerminalPublicRecord {
  storeId: string;
  terminalId: string;
  ownerUid: string;
  label: string;
  appVersion: string;
  revoked: boolean;
  pairedAtIso: string;
  lastSeenAtIso: string;
  revokedAtIso: string | null;
}

export interface DailySummaryRecord {
  storeId: string;
  ownerUid: string;
  businessDateYmd: string;
  outletId: string;
  storeName: string;
  currencyCode: string;
  countryCode: string;
  profile: string;
  grossSalesSatang: number;
  netSalesSatang: number;
  totalTaxSatang: number;
  totalDiscountSatang: number;
  totalVoidSatang: number;
  completedOrderCount: number;
  voidOrderCount: number;
  activeShiftNumber: string | null;
  lowStockCount: number;
  paymentBreakdown: Array<{ method: string; amountSatang: number }>;
  snapshotAtIso: string;
}

export interface StoreEventRecord {
  eventId: string;
  storeId: string;
  ownerUid: string;
  terminalId: string;
  outletId: string;
  idempotencyKey: string;
  eventType:
    | 'VOID_ORDER'
    | 'SHIFT_CLOSED'
    | 'LOW_STOCK'
    | 'UPS_POWER_ALERT'
    | 'DAILY_SUMMARY_SNAPSHOT'
    | 'TEST_ALERT';
  createdAtIso: string;
  ingestedAtIso: string;
  payload: Record<string, unknown>;
}

const env = import.meta.env;

export const CONTACT_EMAIL =
  (typeof env.VITE_CONTACT_EMAIL === 'string' && env.VITE_CONTACT_EMAIL.trim()) ||
  'support@rubepos.com';

function detectUseEmulators(): boolean {
  if (env.VITE_USE_FIREBASE_EMULATORS === 'true') return true;
  if (env.VITE_USE_FIREBASE_EMULATORS === 'false') return false;
  if (typeof window === 'undefined') return false;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export const IS_EMULATOR_MODE = detectUseEmulators();

export const CLOUD_API_BASE_URL = (() => {
  const custom = typeof env.VITE_CLOUD_API_BASE_URL === 'string' ? env.VITE_CLOUD_API_BASE_URL.trim() : '';
  if (custom) return custom.replace(/\/+$/, '');
  if (IS_EMULATOR_MODE) {
    return 'http://127.0.0.1:5001/rube-stock-pos/asia-southeast1';
  }
  return '/api/cloud';
})();

const firebaseConfig = {
  apiKey: env.VITE_FIREBASE_API_KEY || 'demo-rube-pos-api-key',
  authDomain: env.VITE_FIREBASE_AUTH_DOMAIN || 'rube-stock-pos.firebaseapp.com',
  projectId: env.VITE_FIREBASE_PROJECT_ID || 'rube-stock-pos',
  storageBucket: env.VITE_FIREBASE_STORAGE_BUCKET || 'rube-stock-pos.firebasestorage.app',
  messagingSenderId: env.VITE_FIREBASE_MESSAGING_SENDER_ID || '000000000000',
  appId: env.VITE_FIREBASE_APP_ID || '1:000000000000:web:rubeownerpwa',
};

let appInstance: FirebaseApp | null = null;
let authInstance: Auth | null = null;
let dbInstance: Firestore | null = null;
let emulatorsConnected = false;

export function getFirebaseServices(): { app: FirebaseApp; auth: Auth; db: Firestore } {
  if (!appInstance) {
    appInstance = getApps().length > 0 ? getApps()[0]! : initializeApp(firebaseConfig);
  }
  if (!authInstance) {
    authInstance = getAuth(appInstance);
  }
  if (!dbInstance) {
    dbInstance = getFirestore(appInstance);
  }
  if (IS_EMULATOR_MODE && !emulatorsConnected) {
    emulatorsConnected = true;
    try {
      connectAuthEmulator(authInstance, 'http://127.0.0.1:9099', { disableWarnings: true });
    } catch {
      // already connected
    }
    try {
      connectFirestoreEmulator(dbInstance, '127.0.0.1', 8080);
    } catch {
      // already connected
    }
  }
  return { app: appInstance, auth: authInstance, db: dbInstance };
}

export function subscribeAuthState(cb: (user: User | null) => void): Unsubscribe {
  const { auth } = getFirebaseServices();
  return onAuthStateChanged(auth, cb);
}

export async function signInWithGooglePopup(): Promise<User> {
  const { auth } = getFirebaseServices();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  const cred = await signInWithPopup(auth, provider);
  return cred.user;
}

export async function signInWithEmailPassword(email: string, password: string): Promise<User> {
  const { auth } = getFirebaseServices();
  const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function registerWithEmailPassword(email: string, password: string): Promise<User> {
  const { auth } = getFirebaseServices();
  const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
  return cred.user;
}

export async function signOutOwner(): Promise<void> {
  const { auth } = getFirebaseServices();
  await signOut(auth);
}

export async function ensureOwnerProfileDoc(
  user: User,
  preferredLocale: PortalLocale
): Promise<void> {
  const { db } = getFirebaseServices();
  const ref = doc(db, 'owners', user.uid);
  const now = Timestamp.now();
  await setDoc(
    ref,
    {
      ownerUid: user.uid,
      displayName: (user.displayName || user.email?.split('@')[0] || 'Owner').slice(0, 100),
      email: (user.email || '').slice(0, 200),
      preferredLocale,
      privacyHideAmountsOnLockScreen: false,
      createdAt: now,
      updatedAt: now,
    },
    { merge: false }
  ).catch(() => {
    // Profile already exists; skip overwrite so createdAt & user settings stay intact
  });
}

export async function updateOwnerPreferences(
  ownerUid: string,
  patch: {
    preferredLocale?: PortalLocale;
    privacyHideAmountsOnLockScreen?: boolean;
    displayName?: string;
  }
): Promise<void> {
  const { db } = getFirebaseServices();
  const ref = doc(db, 'owners', ownerUid);
  await updateDoc(ref, {
    ...(patch.preferredLocale ? { preferredLocale: patch.preferredLocale } : {}),
    ...(typeof patch.privacyHideAmountsOnLockScreen === 'boolean'
      ? { privacyHideAmountsOnLockScreen: patch.privacyHideAmountsOnLockScreen }
      : {}),
    ...(typeof patch.displayName === 'string'
      ? { displayName: patch.displayName.trim().slice(0, 100) }
      : {}),
    updatedAt: Timestamp.now(),
  });
}

export function subscribeOwnerProfile(
  ownerUid: string,
  cb: (profile: OwnerProfileRecord | null) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  return onSnapshot(doc(db, 'owners', ownerUid), (snap) => {
    cb(snap.exists() ? (snap.data() as OwnerProfileRecord) : null);
  });
}

export function subscribeOwnerDevices(
  ownerUid: string,
  cb: (devices: OwnerDeviceRecord[]) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  return onSnapshot(collection(db, 'owners', ownerUid, 'devices'), (snap) => {
    cb(snap.docs.map((d) => d.data() as OwnerDeviceRecord));
  });
}

export function subscribeOwnerStores(
  ownerUid: string,
  cb: (stores: StoreSummaryRecord[]) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  const q = query(collection(db, 'stores'), where('ownerUid', '==', ownerUid));
  return onSnapshot(q, (snap) => {
    const list = snap.docs
      .map((d) => d.data() as StoreSummaryRecord)
      .sort((a, b) => (b.lastHeartbeatAtIso || '').localeCompare(a.lastHeartbeatAtIso || ''));
    cb(list);
  });
}

export function subscribeStoreDailySummaries(
  storeId: string,
  cb: (summaries: DailySummaryRecord[]) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  const q = query(
    collection(db, 'stores', storeId, 'dailySummaries'),
    orderBy('businessDateYmd', 'desc'),
    limit(14)
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => d.data() as DailySummaryRecord));
  });
}

export function subscribeStoreEvents(
  storeId: string,
  cb: (events: StoreEventRecord[]) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  const q = query(
    collection(db, 'stores', storeId, 'events'),
    orderBy('createdAtIso', 'desc'),
    limit(40)
  );
  return onSnapshot(q, (snap) => {
    cb(snap.docs.map((d) => d.data() as StoreEventRecord));
  });
}

export function subscribeStoreTerminals(
  storeId: string,
  cb: (terminals: TerminalPublicRecord[]) => void
): Unsubscribe {
  const { db } = getFirebaseServices();
  return onSnapshot(collection(db, 'stores', storeId, 'terminals'), (snap) => {
    const list = snap.docs
      .map((d) => d.data() as TerminalPublicRecord)
      .sort((a, b) => (b.lastSeenAtIso || '').localeCompare(a.lastSeenAtIso || ''));
    cb(list);
  });
}

export async function claimPairingCodeWithCloud(
  user: User,
  params: { code6: string; existingStoreId?: string; terminalLabelOverride?: string }
): Promise<{
  ok: true;
  storeId: string;
  terminalId: string;
  storeName: string;
  terminalLabel: string;
}> {
  const idToken = await user.getIdToken();
  const res = await fetch(`${CLOUD_API_BASE_URL}/claimPairingSession`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      code6: params.code6.replace(/[^0-9]/g, ''),
      ...(params.existingStoreId ? { existingStoreId: params.existingStoreId } : {}),
      ...(params.terminalLabelOverride
        ? { terminalLabelOverride: params.terminalLabelOverride }
        : {}),
    }),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.message || data.error || `HTTP ${res.status}`));
  }
  return data as {
    ok: true;
    storeId: string;
    terminalId: string;
    storeName: string;
    terminalLabel: string;
  };
}

export async function revokeStoreTerminalWithCloud(
  user: User,
  params: { storeId: string; terminalId: string }
): Promise<{ ok: true; storeId: string; terminalId: string; revoked: true }> {
  const idToken = await user.getIdToken();
  const res = await fetch(`${CLOUD_API_BASE_URL}/revokeTerminal`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify(params),
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new Error(String(data.message || data.error || `HTTP ${res.status}`));
  }
  return data as { ok: true; storeId: string; terminalId: string; revoked: true };
}

function getOrCreateStableDeviceId(): string {
  const key = 'rube_owner_pwa_device_id_v1';
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && existing.length >= 8 && existing.length <= 64) return existing;
    const generated = `dev-${crypto.randomUUID().slice(0, 18)}`;
    window.localStorage.setItem(key, generated);
    return generated;
  } catch {
    return `dev-${Date.now()}`;
  }
}

export function detectDevicePlatform(): 'ios_pwa' | 'android_pwa' | 'desktop_web' {
  if (typeof navigator === 'undefined') return 'desktop_web';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios_pwa';
  if (/Android/i.test(ua)) return 'android_pwa';
  return 'desktop_web';
}

export function isIosSafariBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const isIos = /iPhone|iPad|iPod/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS/i.test(ua);
  return isIos && isSafari;
}

export function isRunningStandalonePwa(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone)
  );
}

/**
 * MUST be invoked inside a direct user click handler (iOS 16.4+ & modern browser requirement).
 */
export async function enableWebPushForOwnerDevice(
  user: User,
  alertPrefs: OwnerAlertPrefs
): Promise<{ deviceId: string; tokenPreview: string; simulatedInEmulator: boolean }> {
  if (typeof Notification === 'undefined') {
    throw new Error('Web Push Notifications are not supported in this browser.');
  }

  const permission = await Notification.requestPermission();
  if (permission !== 'granted') {
    throw new Error('Notification permission was not granted.');
  }

  const deviceId = getOrCreateStableDeviceId();
  const platform = detectDevicePlatform();
  const deviceLabel =
    platform === 'ios_pwa'
      ? 'iPhone / iPad PWA'
      : platform === 'android_pwa'
        ? 'Android PWA'
        : 'Desktop Web Browser';

  const { app, db } = getFirebaseServices();
  let fcmToken = '';
  let simulatedInEmulator = false;

  const vapidKey = typeof env.VITE_FIREBASE_VAPID_KEY === 'string' ? env.VITE_FIREBASE_VAPID_KEY.trim() : '';
  const supported = await isMessagingSupported().catch(() => false);

  if (supported && vapidKey && 'serviceWorker' in navigator) {
    const swReg = await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const messaging = getMessaging(app);
    fcmToken = await getToken(messaging, {
      vapidKey,
      serviceWorkerRegistration: swReg,
    });
  } else if (IS_EMULATOR_MODE) {
    // In Local Emulator mode without a live VAPID key, register a deterministic local emulator token
    // so Owner PWA device management & alertPrefs rules can be tested 100% locally.
    if ('serviceWorker' in navigator) {
      await navigator.serviceWorker.register('/firebase-messaging-sw.js').catch(() => {});
    }
    fcmToken = `emulator_fcm_${deviceId}_${user.uid.slice(0, 12)}`;
    simulatedInEmulator = true;
  } else {
    throw new Error('Missing VITE_FIREBASE_VAPID_KEY or unsupported messaging environment.');
  }

  const now = Timestamp.now();
  await setDoc(doc(db, 'owners', user.uid, 'devices', deviceId), {
    deviceId,
    fcmToken,
    platform,
    deviceLabel,
    alertPrefs: {
      voidOrder: alertPrefs.voidOrder,
      shiftClosed: alertPrefs.shiftClosed,
      lowStock: alertPrefs.lowStock,
      upsPowerAlert: alertPrefs.upsPowerAlert,
    },
    createdAt: now,
    updatedAt: now,
  });

  return {
    deviceId,
    tokenPreview: `${fcmToken.slice(0, 14)}…`,
    simulatedInEmulator,
  };
}

export async function updateDeviceAlertPrefs(
  ownerUid: string,
  device: OwnerDeviceRecord,
  nextPrefs: OwnerAlertPrefs
): Promise<void> {
  const { db } = getFirebaseServices();
  await updateDoc(doc(db, 'owners', ownerUid, 'devices', device.deviceId), {
    alertPrefs: {
      voidOrder: nextPrefs.voidOrder,
      shiftClosed: nextPrefs.shiftClosed,
      lowStock: nextPrefs.lowStock,
      upsPowerAlert: nextPrefs.upsPowerAlert,
    },
    updatedAt: Timestamp.now(),
  });
}

export async function deleteOwnerDevice(ownerUid: string, deviceId: string): Promise<void> {
  const { db } = getFirebaseServices();
  await deleteDoc(doc(db, 'owners', ownerUid, 'devices', deviceId));
}

export async function subscribeForegroundPushMessages(
  onPayload: (title: string, body: string) => void
): Promise<Unsubscribe> {
  const supported = await isMessagingSupported().catch(() => false);
  if (!supported || IS_EMULATOR_MODE) return () => {};
  try {
    const { app } = getFirebaseServices();
    const messaging = getMessaging(app);
    return onMessage(messaging, (payload) => {
      const title = payload.notification?.title || 'RUBE POS';
      const body = payload.notification?.body || '';
      onPayload(title, body);
    });
  } catch {
    return () => {};
  }
}
