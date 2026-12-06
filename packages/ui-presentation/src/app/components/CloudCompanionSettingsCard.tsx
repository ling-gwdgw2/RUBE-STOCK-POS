import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  Cloud,
  CloudOff,
  Download,
  Lock,
  QrCode,
  RefreshCw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Unlink,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import {
  CURRENT_RUBE_POS_VERSION,
  DEFAULT_CLOUD_COMPANION_CONFIG,
  type AutoUpdateCheckResultDto,
  type CloudAlertTogglesDto,
  type CloudCompanionStatusDto,
  type CloudPairingStartResponseDto,
} from '../../../../shared-contracts/src/cloud-companion.ts';
import type { BusinessProfile } from '../../../../shared-contracts/src/ipc-commands.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import { sanitizePinInput } from '../utils/keyboard-digits.ts';
import {
  GoogleSwitch,
  SettingsCard,
  SettingsRow,
  UI_INTERACTION,
} from './ui/UiPrimitives.tsx';

const FALLBACK_STATUS: CloudCompanionStatusDto = {
  config: {
    ...DEFAULT_CLOUD_COMPANION_CONFIG,
    alertToggles: { ...DEFAULT_CLOUD_COMPANION_CONFIG.alertToggles },
    allowedDownloadHosts: [...DEFAULT_CLOUD_COMPANION_CONFIG.allowedDownloadHosts],
  },
  hasTerminalToken: false,
  pendingOutboxCount: 0,
  deliveredOutboxCount: 0,
  failedOutboxCount: 0,
  workerRunning: false,
  pausedByUpsLowBattery: false,
  currentAppVersion: CURRENT_RUBE_POS_VERSION,
};

function formatCountdownMmSs(remainingSeconds: number): string {
  const clamped = Math.max(0, Math.floor(remainingSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function formatSizeMbIntegerMath(sizeBytes: number): string {
  const tenthsMb = Math.max(1, Math.round((sizeBytes * 10) / (1024 * 1024)));
  const whole = Math.floor(tenthsMb / 10);
  const frac = tenthsMb % 10;
  return `${whole}.${frac} MB`;
}

export interface CloudCompanionSettingsCardProps {
  outletId?: string;
  profile?: BusinessProfile | undefined;
  initialStatus?: CloudCompanionStatusDto | undefined;
  isOwner: boolean;
  categoryBreadcrumb?: string | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const CloudCompanionSettingsCard: React.FC<CloudCompanionSettingsCardProps> = ({
  outletId = 'OUTLET-HQ',
  profile,
  initialStatus,
  isOwner,
  categoryBreadcrumb,
  onRefreshState,
  onToast,
}) => {
  const { dateTime, pick } = useI18n();
  const uid = useId();
  const revokeDialogRef = useRef<HTMLDialogElement | null>(null);

  const [status, setStatus] = useState<CloudCompanionStatusDto>(initialStatus ?? FALLBACK_STATUS);
  const [enabled, setEnabled] = useState<boolean>(
    (initialStatus ?? FALLBACK_STATUS).config.enabled
  );
  const [apiBaseUrl, setApiBaseUrl] = useState<string>(
    (initialStatus ?? FALLBACK_STATUS).config.apiBaseUrl
  );
  const [webPortalBaseUrl, setWebPortalBaseUrl] = useState<string>(
    (initialStatus ?? FALLBACK_STATUS).config.webPortalBaseUrl
  );
  const [syncIntervalSeconds, setSyncIntervalSeconds] = useState<number>(
    (initialStatus ?? FALLBACK_STATUS).config.syncIntervalSeconds
  );
  const [alertToggles, setAlertToggles] = useState<CloudAlertTogglesDto>({
    ...(initialStatus ?? FALLBACK_STATUS).config.alertToggles,
  });

  const [busy, setBusy] = useState(false);
  const [pairing, setPairing] = useState<CloudPairingStartResponseDto | null>(null);
  const [pairingQrDataUrl, setPairingQrDataUrl] = useState<string | null>(null);
  const [remainingSeconds, setRemainingSeconds] = useState<number>(0);
  const [revokeDialogOpen, setRevokeDialogOpen] = useState(false);

  const applyStatusSnapshot = (next: CloudCompanionStatusDto) => {
    setStatus(next);
    setEnabled(next.config.enabled);
    setApiBaseUrl(next.config.apiBaseUrl);
    setWebPortalBaseUrl(next.config.webPortalBaseUrl);
    setSyncIntervalSeconds(next.config.syncIntervalSeconds);
    setAlertToggles({ ...next.config.alertToggles });
  };

  useEffect(() => {
    if (initialStatus) {
      applyStatusSnapshot(initialStatus);
    }
  }, [initialStatus]);

  // Render offline QR PNG whenever a 5-minute pairing session starts
  useEffect(() => {
    if (!pairing?.qrPayloadUrl) {
      setPairingQrDataUrl(null);
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(pairing.qrPayloadUrl, {
      width: 220,
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#202124', light: '#FFFFFF' },
    })
      .then((dataUrl) => {
        if (!cancelled) setPairingQrDataUrl(dataUrl);
      })
      .catch(() => {
        if (!cancelled) setPairingQrDataUrl(null);
      });
    return () => {
      cancelled = true;
    };
  }, [pairing]);

  // Countdown + automatic polling while 5-minute QR pairing session is active
  useEffect(() => {
    if (!pairing) {
      setRemainingSeconds(0);
      return;
    }
    const expiresMs = Date.parse(pairing.expiresAtIso);
    const updateRemaining = () => {
      const diffSec = Math.max(0, Math.ceil((expiresMs - Date.now()) / 1000));
      setRemainingSeconds(diffSec);
      if (diffSec <= 0) {
        setPairing(null);
      }
    };
    updateRemaining();
    const countdownTimer = setInterval(updateRemaining, 1000);
    const pollMs = Math.max(2000, Math.min(8000, pairing.pollIntervalMs || 3000));
    const pollTimer = setInterval(() => {
      void posTransport
        .pollCloudPairing()
        .then((res) => {
          applyStatusSnapshot(res.status);
          if (res.poll.status === 'CLAIMED') {
            setPairing(null);
            onToast(
              pick(
                `เชื่อมต่อมือถือเจ้าของร้านสำเร็จ (${res.poll.linkedOwnerLabel ?? res.poll.linkedStoreId ?? ''})`,
                `ເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານສຳເລັດ (${res.poll.linkedOwnerLabel ?? res.poll.linkedStoreId ?? ''})`,
                `Owner Companion PWA linked (${res.poll.linkedOwnerLabel ?? res.poll.linkedStoreId ?? ''})`
              ),
              'success'
            );
            void onRefreshState();
          } else if (res.poll.status === 'EXPIRED') {
            setPairing(null);
          }
        })
        .catch(() => {
          // Transient polling error; keep retrying until expiry
        });
    }, pollMs);

    return () => {
      clearInterval(countdownTimer);
      clearInterval(pollTimer);
    };
  }, [pairing, onRefreshState, onToast, pick]);

  // Sync native modal <dialog> for Disconnect / Revoke confirmation
  useEffect(() => {
    const dialog = revokeDialogRef.current;
    if (!dialog) return;
    if (revokeDialogOpen && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // Ignore in non-DOM/SSR environments
      }
    } else if (!revokeDialogOpen && dialog.open) {
      dialog.close();
    }
  }, [revokeDialogOpen]);

  const ownerLockBadge = !isOwner ? (
    <span className="inline-flex items-center gap-1 rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
      <Lock className="h-3 w-3" aria-hidden="true" /> OWNER
    </span>
  ) : undefined;

  const isLinked = status.hasTerminalToken && Boolean(status.config.linkedStoreId);

  const handleSaveConfig = async (overrideEnabled?: boolean) => {
    if (!isOwner) return;
    setBusy(true);
    try {
      const nextEnabled = overrideEnabled !== undefined ? overrideEnabled : enabled;
      const res = await posTransport.updateCloudCompanionConfig({
        enabled: nextEnabled,
        apiBaseUrl: apiBaseUrl.trim(),
        webPortalBaseUrl: webPortalBaseUrl.trim(),
        syncIntervalSeconds,
        alertToggles,
      });
      applyStatusSnapshot(res.status);
      onToast(
        nextEnabled
          ? pick(
              'บันทึกการตั้งค่าการเชื่อมต่อมือถือเจ้าของร้านแล้ว',
              'ບັນທຶກການຕັ້ງຄ່າການເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານແລ້ວ',
              'Saved Owner Companion PWA & FCM settings'
            )
          : pick(
              'ปิดการส่งข้อมูลออก Cloud แล้ว — อยู่ในโหมดออฟไลน์ 100%',
              'ປິດການສົ່ງຂໍ້ມູນອອກ Cloud ແລ້ວ — ຢູ່ໃນໂໝດອອບໄລນ໌ 100%',
              'Cloud Companion disabled — 100% air-gapped offline mode active'
            ),
        'success'
      );
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleStartPairing = async () => {
    if (!isOwner) return;
    const trimmedApi = apiBaseUrl.trim();
    if (!trimmedApi) {
      onToast(
        pick(
          'กรุณาระบุ Cloud API URL ก่อนสร้างรหัส QR จับคู่',
          'ກະລຸນາລະບຸ Cloud API URL ກ່ອນສ້າງລະຫັດ QR ຈັບຄູ່',
          'Please enter a Cloud API URL before generating a QR pairing code'
        ),
        'warn'
      );
      return;
    }
    setBusy(true);
    try {
      const trimmedPortal = webPortalBaseUrl.trim();
      const res = await posTransport.startCloudPairing({
        outletId,
        apiBaseUrl: trimmedApi,
        ...(trimmedPortal ? { webPortalBaseUrl: trimmedPortal } : {}),
      });
      applyStatusSnapshot(res.status);
      setPairing(res.pairing);
      onToast(
        pick(
          `สร้างรหัสจับคู่ 6 หลัก ${res.pairing.code6} แล้ว (อายุ 5 นาที)`,
          `ສ້າງລະຫັດຈັບຄູ່ 6 ຫຼັກ ${res.pairing.code6} ແລ້ວ (ອາຍຸ 5 ນາທີ)`,
          `Generated 6-digit pairing code ${res.pairing.code6} (valid 5 min)`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmRevoke = async () => {
    setRevokeDialogOpen(false);
    if (!isOwner) return;
    setBusy(true);
    try {
      const res = await posTransport.revokeCloudCompanion();
      applyStatusSnapshot(res.status);
      setPairing(null);
      onToast(
        pick(
          'ยกเลิกการเชื่อมต่อและลบ Token เครื่องเรียบร้อยแล้ว',
          'ຍົກເລີກການເຊື່ອມຕໍ່ ແລະ ລຶບ Token ເຄື່ອງຮຽບຮ້ອຍແລ້ວ',
          'Disconnected and wiped terminal token locally'
        ),
        'success'
      );
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleFlushNow = async () => {
    setBusy(true);
    try {
      const res = await posTransport.flushCloudOutbox();
      applyStatusSnapshot(res.status);
      if (res.flushResult.delivered > 0) {
        onToast(
          pick(
            `ส่งคิวแจ้งเตือนสำเร็จ ${res.flushResult.delivered} รายการ`,
            `ສົ່ງຄິວແຈ້ງເຕືອນສຳເລັດ ${res.flushResult.delivered} ລາຍການ`,
            `Delivered ${res.flushResult.delivered} queued outbox event(s)`
          ),
          'success'
        );
      } else {
        onToast(
          pick(
            `ไม่มีรายการค้างส่ง (${res.flushResult.skippedReason ?? '0 รายการ'})`,
            `ບໍ່ມີລາຍການຄ້າງສົ່ງ (${res.flushResult.skippedReason ?? '0 ລາຍການ'})`,
            `No pending events delivered (${res.flushResult.skippedReason ?? '0 items'})`
          ),
          'warn'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleSendTestAlert = async () => {
    if (!isOwner) return;
    setBusy(true);
    try {
      const res = await posTransport.sendCloudTestAlert(outletId);
      applyStatusSnapshot(res.status);
      onToast(
        res.flushResult.delivered > 0
          ? pick(
              'ส่งแจ้งเตือนทดสอบไปยังมือถือเจ้าของร้านเรียบร้อยแล้ว',
              'ສົ່ງແຈ້ງເຕືອນທົດສອບໄປຍັງມືຖືເຈົ້າຂອງຮ້ານຮຽບຮ້ອຍແລ້ວ',
              'Test alert delivered to Owner Companion PWA'
            )
          : pick(
              'เพิ่มแจ้งเตือนทดสอบเข้าคิว Outbox แล้ว (จะส่งทันทีเมื่อเชื่อมต่อ Cloud ได้)',
              'ເພີ່ມແຈ້ງເຕືອນທົດສອບເຂົ້າຄິວ Outbox ແລ້ວ (ຈະສົ່ງທັນທີເມື່ອເຊື່ອມຕໍ່ Cloud ໄດ້)',
              'Test alert queued in SQLite Outbox (will deliver automatically when online)'
            ),
        res.flushResult.delivered > 0 ? 'success' : 'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <SettingsCard
        categoryBreadcrumb={categoryBreadcrumb}
        icon={<Smartphone className="h-4 w-4" aria-hidden="true" />}
        title={pick(
          'ดูยอดขายผ่านมือถือเจ้าของร้าน',
          'ເບິ່ງຍອດຂາຍຜ່ານມືຖືເຈົ້າຂອງຮ້ານ',
          'Owner Mobile Dashboard & Alerts'
        )}
        description={pick(
          'ปิดเป็นค่าเริ่มต้นเพื่อทำงานแบบออฟไลน์ 100% — เมื่อเปิดใช้งาน ระบบจะส่งเฉพาะยอดสรุปและแจ้งเตือนไปยังมือถือเจ้าของร้าน (ไม่สามารถแก้ไขข้อมูลหน้าร้านจากระยะไกลได้)',
          'ປິດເປັນຄ່າເລີ່ມຕົ້ນເພື່ອເຮັດວຽກແບບອອບໄລນ໌ 100% — ເມື່ອເປີດໃຊ້ງານ ລະບົບຈະສົ່ງສະເພາະຍອດສະຫຼຸບ ແລະ ແຈ້ງເຕືອນໄປມືຖືເຈົ້າຂອງຮ້ານ',
          'Off by default for 100% offline use. When enabled, sends read-only sales summaries and alerts to the owner mobile app'
        )}
        headerBadge={ownerLockBadge}
        headerAction={
          isLinked && status.config.enabled ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-primary bg-primary-soft px-3 py-1 text-xs font-medium text-primary-dark">
              <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {pick('เชื่อมต่อแล้ว', 'ເຊື່ອມຕໍ່ແລ້ວ', 'Connected')}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink-muted">
              <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {pick('ออฟไลน์ 100%', 'ອອບໄລນ໌ 100%', '100% Offline')}
              </span>
            </span>
          )
        }
        footer={
          <>
            {isOwner && isLinked && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setRevokeDialogOpen(true)}
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-full border border-danger/40 bg-canvas px-4 font-google-display text-xs font-medium text-danger hover:bg-danger-soft/50 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('ยกเลิกการเชื่อมต่อ', 'ຍົກເລີກການເຊື່ອມຕໍ່', 'Disconnect')}</span>
              </button>
            )}
            {isLinked && (
              <button
                type="button"
                disabled={busy || !status.config.enabled}
                onClick={() => void handleFlushNow()}
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{pick('ซิงก์ยอดเดี๋ยวนี้', 'ຊິງຄ໌ຍອດດຽວນີ້', 'Sync Now')}</span>
              </button>
            )}
            {isOwner && isLinked && (
              <button
                type="button"
                disabled={busy || !status.config.enabled}
                onClick={() => void handleSendTestAlert()}
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-full border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/40 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                <Send className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('ส่งแจ้งเตือนทดสอบ', 'ສົ່ງແຈ້ງເຕືອນທົດສອບ', 'Send Test Alert')}</span>
              </button>
            )}
            {isOwner && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveConfig()}
                className={`h-[40px] rounded-full bg-primary px-5 font-google-display text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('บันทึกการตั้งค่า', 'ບັນທຶກການຕັ້ງຄ່າ', 'Save Settings')}
              </button>
            )}
          </>
        }
      >
        <SettingsRow
          labelId={`${uid}-cloud-optin-label`}
          label={pick(
            'เปิดส่งยอดขายและแจ้งเตือนไปยังมือถือเจ้าของร้าน',
            'ເປີດສົ່ງຍອດຂາຍ ແລະ ແຈ້ງເຕືອນໄປມືຖືເຈົ້າຂອງຮ້ານ',
            'Enable Owner Mobile Sync & Alerts'
          )}
          description={pick(
            'หากปิดไว้ เครื่องจะไม่ส่งข้อมูลใดๆ ออกอินเทอร์เน็ตเลย',
            'ຫາກປິດໄວ້ ເຄື່ອງຈະບໍ່ສົ່ງຂໍ້ມູນໃດໆ ອອກອິນເຕີເນັດເລີຍ',
            'When off, this register sends zero data to the internet'
          )}
          control={
            <GoogleSwitch
              checked={enabled}
              disabled={!isOwner || busy}
              ariaLabelledBy={`${uid}-cloud-optin-label`}
              onChange={(next) => {
                setEnabled(next);
                void handleSaveConfig(next);
              }}
            />
          }
        />

        <SettingsRow
          label={pick('การจับคู่กับมือถือเจ้าของร้าน', 'ການຈັບຄູ່ກັບມືຖືເຈົ້າຂອງຮ້ານ', 'Mobile Pairing Status')}
          description={
            isLinked
              ? `${pick('บัญชีที่เชื่อมอยู่:', 'ບັນຊີທີ່ເຊື່ອມຢູ່:', 'Linked account:')} ${status.config.linkedOwnerLabel || status.config.linkedStoreId} · ${status.config.linkedTerminalId}${status.config.linkedAtIso ? ` · ${dateTime(status.config.linkedAtIso)}` : ''}`
              : pick(
                  'ยังไม่ได้เชื่อมต่อ — กดสร้าง QR 6 หลักเพื่อสแกนเชื่อมจากมือถือเจ้าของร้าน',
                  'ຍັງບໍ່ໄດ້ເຊື່ອມຕໍ່ — ກົດສ້າງ QR 6 ຫຼັກເພື່ອສະແກນເຊື່ອມຈາກມືຖືເຈົ້າຂອງຮ້ານ',
                  'Not linked yet — generate a 6-digit QR code to scan from your phone'
                )
          }
          control={
            <button
              type="button"
              disabled={!isOwner || busy}
              onClick={() => void handleStartPairing()}
              className={`inline-flex h-[40px] items-center gap-2 rounded-full border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/50 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>
                {isLinked
                  ? pick('จับคู่มือถือใหม่', 'ຈັບຄູ່ມືຖືໃໝ່', 'Re-Pair Mobile')
                  : pick('สร้าง QR เชื่อมต่อมือถือ', 'ສ້າງ QR ເຊື່ອມຕໍ່ມືຖື', 'Pair Owner Phone')}
              </span>
            </button>
          }
        />

        {pairing && (
          <div className="p-5 bg-surface-1/60">
            <div
              role="status"
              aria-live="polite"
              className="rounded-[8px] border border-primary/35 bg-canvas p-5 flex flex-col sm:flex-row items-center gap-5"
            >
              {pairingQrDataUrl && (
                <img
                  src={pairingQrDataUrl}
                  alt={pick(
                    `คิวอาร์โค้ดจับคู่เครื่อง POS รหัส ${pairing.code6}`,
                    `ຄິວອາໂຄດຈັບຄູ່ເຄື່ອງ POS ລະຫັດ ${pairing.code6}`,
                    `POS terminal pairing QR code for code ${pairing.code6}`
                  )}
                  width={176}
                  height={176}
                  className="h-44 w-44 rounded-[8px] border border-hairline bg-canvas p-1.5 shrink-0"
                />
              )}
              <div className="flex-1 min-w-0 text-center sm:text-left space-y-2">
                <div className="text-xs font-medium text-primary-dark">
                  {pick(
                    'สแกน QR หรือกรอกรหัส 6 หลักนี้ในแอป Owner Companion PWA บนมือถือ',
                    'ສະແກນ QR ຫຼື ປ້ອນລະຫັດ 6 ຫຼັກນີ້ໃນແອັບ Owner Companion PWA ເທິງມືຖື',
                    'Scan this QR or enter the 6-digit code in your Owner Companion PWA'
                  )}
                </div>
                <div className="font-google-display text-[34px] font-medium tracking-[0.2em] text-ink tabular-nums-google">
                  {pairing.code6}
                </div>
                <div className="text-xs text-ink-muted tabular-nums-google">
                  {pick('หมดอายุใน', 'ໝົດອາຍຸໃນ', 'Expires in')} {formatCountdownMmSs(remainingSeconds)} ·{' '}
                  {pick('กำลังรอการยืนยันจากมือถือเจ้าของร้าน...', 'ກຳລັງລໍຖ້າການຢືນຢັນຈາກມືຖືເຈົ້າຂອງຮ້ານ...', 'Waiting for Owner PWA confirmation...')}
                </div>
                <div className="pt-1 flex flex-wrap justify-center sm:justify-start gap-2">
                  <button
                    type="button"
                    onClick={() => setPairing(null)}
                    className={`inline-flex h-9 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-3.5 text-xs font-medium text-ink-muted hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>{pick('ปิดรหัสจับคู่', 'ປິດລະຫັດຈັບຄູ່', 'Dismiss Code')}</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Alert Type Toggles (Plain Language) */}
        <div className="px-5 pt-4 pb-1 flex items-center gap-2 text-xs font-semibold text-ink-muted">
          <Bell className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>
            {pick(
              'เลือกเรื่องที่ต้องการให้แจ้งเตือนไปยังมือถือเจ้าของร้าน',
              'ເລືອກເຫດການທີ່ຕ້ອງການໃຫ້ແຈ້ງເຕືອນໄປມືຖືເຈົ້າຂອງຮ້ານ',
              'Choose alerts to send to the owner phone'
            )}
          </span>
        </div>

        <SettingsRow
          labelId={`${uid}-alert-void`}
          label={pick('แจ้งเตือนเมื่อมีการยกเลิกบิล', 'ແຈ້ງເຕືອນເມື່ອມີການຍົກເລີກບິນ', 'Voided bill alert')}
          description={pick(
            'แจ้งเลขที่ใบเสร็จ ยอดเงิน เหตุผล และชื่อผู้อนุมัติทันที',
            'ແຈ້ງເລກທີໃບບິນ, ຍອດເງິນ, ເຫດຜົນ ແລະ ຊື່ຜູ້ອະນຸມັດທັນທີ',
            'Notifies receipt number, amount, reason, and approver immediately'
          )}
          control={
            <GoogleSwitch
              checked={alertToggles.voidOrder}
              disabled={!isOwner}
              ariaLabelledBy={`${uid}-alert-void`}
              onChange={(v) => setAlertToggles((prev) => ({ ...prev, voidOrder: v }))}
            />
          }
        />

        <SettingsRow
          labelId={`${uid}-alert-shift`}
          label={pick('แจ้งเตือนสรุปยอดตอนปิดกะ', 'ແຈ້ງເຕືອນສະຫຼຸບຍອດຕອນປິດກະ', 'Shift close summary')}
          description={pick(
            'ส่งยอดขายสุทธิ เงินสด/โอน/บัตร และยอดเงินเกิน-ขาดเมื่อปิดกะ',
            'ສົ່ງຍອດຂາຍສຸດທິ, ເງິນສົດ/ໂອນ/ບັດ ແລະ ຍອດເງິນເກີນ-ຂາດເມື່ອປິດກະ',
            'Sends net sales, payment breakdown, and drawer variance on shift close'
          )}
          control={
            <GoogleSwitch
              checked={alertToggles.shiftClosed}
              disabled={!isOwner}
              ariaLabelledBy={`${uid}-alert-shift`}
              onChange={(v) => setAlertToggles((prev) => ({ ...prev, shiftClosed: v }))}
            />
          }
        />

        <SettingsRow
          labelId={`${uid}-alert-lowstock`}
          label={
            profile === 'RETAIL' || profile === 'CONSTRUCTION'
              ? pick('แจ้งเตือนเมื่อสินค้าใกล้หมด', 'ແຈ້ງເຕືອນເມື່ອສິນຄ້າໃກ້ໝົດ', 'Low stock alert')
              : pick(
                  'แจ้งเตือนเมื่อสินค้าหรือวัตถุดิบใกล้หมด',
                  'ແຈ້ງເຕືອນເມື່ອສິນຄ້າ ຫຼື ວັດຖຸດິບໃກ້ໝົດ',
                  'Low stock alert'
                )
          }
          description={pick(
            'แจ้งเตือนเมื่อยอดคงเหลือลดต่ำกว่าที่ตั้งไว้',
            'ແຈ້ງເຕືອນເມື່ອຍອດຄົງເຫຼືອຫຼຸດຕ່ຳກວ່າທີ່ຕັ້ງໄວ້',
            'Alerts when stock drops below your reorder level'
          )}
          control={
            <GoogleSwitch
              checked={alertToggles.lowStock}
              disabled={!isOwner}
              ariaLabelledBy={`${uid}-alert-lowstock`}
              onChange={(v) => setAlertToggles((prev) => ({ ...prev, lowStock: v }))}
            />
          }
        />

        <SettingsRow
          labelId={`${uid}-alert-ups`}
          label={pick('แจ้งเตือนเมื่อไฟดับและสลับใช้เครื่องสำรองไฟ', 'ແຈ້ງເຕືອນເມື່ອໄຟດັບ ແລະ ໃຊ້ເຄື່ອງສຳຮອງໄຟ', 'Power outage (UPS) alert')}
          description={pick(
            'แจ้งเตือนทันทีเมื่อไฟที่ร้านดับและเครื่องใช้แบตเตอรี่สำรอง',
            'ແຈ້ງເຕືອນທັນທີເມື່ອໄຟທີ່ຮ້ານດັບ ແລະ ເຄື່ອງໃຊ້ແບັດເຕີຣີສຳຮອງ',
            'Alerts immediately when store power fails and UPS battery takes over'
          )}
          control={
            <GoogleSwitch
              checked={alertToggles.upsPowerAlert}
              disabled={!isOwner}
              ariaLabelledBy={`${uid}-alert-ups`}
              onChange={(v) => setAlertToggles((prev) => ({ ...prev, upsPowerAlert: v }))}
            />
          }
        />

        {/* Advanced Server & Queue Details tucked cleanly for IT */}
        <div className="px-5 py-3">
          <details className="rube-disclosure">
            <summary className="flex items-center justify-between gap-2 py-1 text-xs font-medium text-ink-muted hover:text-ink">
              <span>{pick('ตั้งค่าเซิร์ฟเวอร์และคิวส่งข้อมูล (สำหรับช่าง)', 'ຕັ້ງຄ່າເຊີບເວີ ແລະ ຄິວສົ່ງຂໍ້ມູນ (ສຳລັບຊ່າງ)', 'Advanced server & sync queue (for IT)')}</span>
              <ChevronDown className="rube-disclosure-chevron h-4 w-4 shrink-0" aria-hidden="true" />
            </summary>
            <div className="mt-3 space-y-4 rounded-xl bg-surface-1/75 p-4 border border-hairline/70">
              <div className="space-y-1.5">
                <label htmlFor={`${uid}-cloud-api-url`} className="block text-xs font-medium text-ink">
                  Cloud API Endpoint (HTTPS)
                </label>
                <input
                  id={`${uid}-cloud-api-url`}
                  name="cloudApiBaseUrl"
                  type="url"
                  disabled={!isOwner}
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={apiBaseUrl}
                  onChange={(e) => setApiBaseUrl(e.target.value)}
                  placeholder="https://rubepos.com/api/cloud"
                  className={`h-10 w-full rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                {isOwner && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setApiBaseUrl('https://rubepos.com/api/cloud');
                        setWebPortalBaseUrl('https://rubepos.com');
                      }}
                      className={`h-8 rounded-full border border-hairline bg-canvas px-3 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                    >
                      {pick('ใช้เซิร์ฟเวอร์หลัก (rubepos.com)', 'ໃຊ້ເຊີບເວີຫຼັກ (rubepos.com)', 'Production Preset')}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setApiBaseUrl('http://127.0.0.1:5001/rube-stock-pos/asia-southeast1');
                        setWebPortalBaseUrl('http://127.0.0.1:5000');
                      }}
                      className={`h-8 rounded-full border border-hairline bg-canvas px-3 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                    >
                      {pick('ใช้เซิร์ฟเวอร์ทดสอบในเครื่อง', 'ໃຊ້ເຊີບເວີທົດສອບໃນເຄື່ອງ', 'Local Emulator Preset')}
                    </button>
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-cloud-portal-url`} className="block text-xs font-medium text-ink">
                    Web Portal URL
                  </label>
                  <input
                    id={`${uid}-cloud-portal-url`}
                    name="cloudWebPortalBaseUrl"
                    type="url"
                    disabled={!isOwner}
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    value={webPortalBaseUrl}
                    onChange={(e) => setWebPortalBaseUrl(e.target.value)}
                    placeholder="https://rubepos.com"
                    className={`h-10 w-full rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
                  />
                </div>
                <div className="space-y-1.5">
                  <label htmlFor={`${uid}-sync-interval`} className="block text-xs font-medium text-ink">
                    {pick('รอบเวลาซิงก์อัตโนมัติ', 'ຮອບເວລາຊິງຄ໌ອັດຕະໂນມັດ', 'Auto-sync interval')}
                  </label>
                  <select
                    id={`${uid}-sync-interval`}
                    name="syncIntervalSeconds"
                    disabled={!isOwner}
                    value={syncIntervalSeconds}
                    onChange={(e) => setSyncIntervalSeconds(Number(e.target.value) || 30)}
                    className={`h-10 w-full rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
                  >
                    <option value={15}>{pick('ทุก 15 วินาที', 'ທຸກ 15 ວິນາທີ', 'Every 15 seconds')}</option>
                    <option value={30}>{pick('ทุก 30 วินาที (แนะนำ)', 'ທຸກ 30 ວິນາທີ (ແນະນຳ)', 'Every 30 seconds (Recommended)')}</option>
                    <option value={60}>{pick('ทุก 1 นาที', 'ທຸກ 1 ນາທີ', 'Every 1 minute')}</option>
                    <option value={120}>{pick('ทุก 2 นาที', 'ທຸກ 2 ນາທີ', 'Every 2 minutes')}</option>
                    <option value={300}>{pick('ทุก 5 นาที', 'ທຸກ 5 ນາທີ', 'Every 5 minutes')}</option>
                  </select>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs text-ink-muted tabular-nums-google">
                <span>
                  {status.config.lastSyncError
                    ? `${pick('ข้อผิดพลาดล่าสุด:', 'ຂໍ້ຜິດພາດຫຼ້າສຸດ:', 'Last error:')} ${status.config.lastSyncError}`
                    : status.config.lastDeliveredAtIso
                      ? `${pick('ซิงก์ล่าสุด:', 'ຊິງຄ໌ຫຼ້າສຸດ:', 'Last synced:')} ${dateTime(status.config.lastDeliveredAtIso)}`
                      : pick('เก็บคิวอัตโนมัติเมื่ออินเทอร์เน็ตหลุด', 'ເກັບຄິວອັດຕະໂນມັດເມື່ອອິນເຕີເນັດຫຼຸດ', 'Automatically queues updates while offline')}
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="rounded-full border border-hairline bg-canvas px-2.5 py-0.5 text-ink">
                    {pick('รอส่ง', 'ລໍຖ້າສົ່ງ', 'Pending')}: <strong>{status.pendingOutboxCount}</strong>
                  </span>
                  <span className="rounded-full border border-hairline bg-canvas px-2.5 py-0.5 text-primary-dark">
                    {pick('ส่งแล้ว', 'ສົ່ງແລ້ວ', 'Delivered')}: <strong>{status.deliveredOutboxCount}</strong>
                  </span>
                  {status.pausedByUpsLowBattery && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-danger/40 bg-danger-soft px-2.5 py-0.5 text-danger font-medium">
                      <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{pick('พักส่ง (แบตสำรองต่ำ)', 'ພັກສົ່ງ (ແບັດສຳຮອງຕ່ຳ)', 'Paused (Low Battery)')}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </details>
        </div>
      </SettingsCard>

      {/* Native <dialog> Disconnect / Revoke Confirmation Modal (Modern Web Guidance) */}
      <dialog
        ref={revokeDialogRef}
        aria-labelledby={`${uid}-revoke-title`}
        onClose={() => setRevokeDialogOpen(false)}
        className="m-auto w-[min(440px,calc(100vw-2rem))] rounded-[12px] border border-hairline bg-canvas p-0 text-ink shadow-xl"
      >
        <div className="p-6 space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-danger-soft text-danger">
              <Unlink className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h1 id={`${uid}-revoke-title`} className="font-google-display text-base font-medium text-ink">
                {pick(
                  'ยืนยันการยกเลิกการเชื่อมต่อมือถือเจ้าของร้าน?',
                  'ຢືນຢັນການຍົກເລີກການເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານ?',
                  'Disconnect Owner Companion PWA?'
                )}
              </h1>
              <p className="text-xs text-ink-muted leading-relaxed">
                {pick(
                  'ระบบจะเพิกถอน Token เครื่อง POS นี้และกลับสู่โหมดออฟไลน์ 100% ข้อมูลยอดขายใน SQLite ในเครื่องจะไม่ถูกลบ',
                  'ລະບົບຈະຍົກເລີກ Token ເຄື່ອງ POS ນີ້ ແລະ ກັບສູ່ໂໝດອອບໄລນ໌ 100% ຂໍ້ມູນຍອດຂາຍໃນ SQLite ໃນເຄື່ອງຈະບໍ່ຖືກລຶບ',
                  'This revokes the terminal token and returns to 100% offline mode. Your local SQLite data stays untouched.'
                )}
              </p>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              autoFocus
              onClick={() => setRevokeDialogOpen(false)}
              className={`h-10 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              onClick={() => void handleConfirmRevoke()}
              className={`h-10 rounded-[48px] bg-danger px-5 font-google-display text-xs font-medium text-white hover:opacity-90 ${UI_INTERACTION.focusButton}`}
            >
              {pick('ยืนยันยกเลิกการเชื่อมต่อ', 'ຢືນຢັນຍົກເລີກການເຊື່ອມຕໍ່', 'Disconnect Terminal')}
            </button>
          </div>
        </div>
      </dialog>
    </>
  );
};

export interface AutoUpdateSettingsCardProps {
  initialStatus?: CloudCompanionStatusDto | undefined;
  isOwner: boolean;
  hasActiveCartItems?: boolean | undefined;
  categoryBreadcrumb?: string | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const AutoUpdateSettingsCard: React.FC<AutoUpdateSettingsCardProps> = ({
  initialStatus,
  isOwner,
  hasActiveCartItems = false,
  categoryBreadcrumb,
  onRefreshState,
  onToast,
}) => {
  const { dateTime, locale, pick } = useI18n();
  const uid = useId();
  const pinDialogRef = useRef<HTMLDialogElement | null>(null);

  const [status, setStatus] = useState<CloudCompanionStatusDto>(initialStatus ?? FALLBACK_STATUS);
  const [autoUpdateEnabled, setAutoUpdateEnabled] = useState<boolean>(
    (initialStatus ?? FALLBACK_STATUS).config.autoUpdateEnabled
  );
  const [releaseFeedUrl, setReleaseFeedUrl] = useState<string>(
    (initialStatus ?? FALLBACK_STATUS).config.releaseFeedUrl
  );
  const [checkResult, setCheckResult] = useState<AutoUpdateCheckResultDto | null>(null);
  const [busy, setBusy] = useState(false);

  // Owner PIN native <dialog> state
  const [pinDialogOpen, setPinDialogOpen] = useState(false);
  const [ownerPin, setOwnerPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    if (initialStatus) {
      setStatus(initialStatus);
      setAutoUpdateEnabled(initialStatus.config.autoUpdateEnabled);
      setReleaseFeedUrl(initialStatus.config.releaseFeedUrl);
    }
  }, [initialStatus]);

  useEffect(() => {
    const dialog = pinDialogRef.current;
    if (!dialog) return;
    if (pinDialogOpen && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        // Ignore in SSR/non-DOM environments
      }
    } else if (!pinDialogOpen && dialog.open) {
      dialog.close();
    }
  }, [pinDialogOpen]);

  const ownerLockBadge = !isOwner ? (
    <span className="inline-flex items-center gap-1 rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-0.5 text-[11px] font-medium text-ink-muted">
      <Lock className="h-3 w-3" aria-hidden="true" /> OWNER
    </span>
  ) : undefined;

  const localizedReleaseNotes = useMemo(() => {
    if (!checkResult?.manifest) return '';
    const notes = checkResult.manifest.releaseNotes;
    if (locale === 'lo') return notes.lo || notes.en;
    if (locale === 'en') return notes.en || notes.lo;
    return notes.th || notes.en;
  }, [checkResult, locale]);

  const handleSaveAutoUpdateConfig = async (overrideEnabled?: boolean) => {
    if (!isOwner) return;
    setBusy(true);
    try {
      const nextEnabled = overrideEnabled !== undefined ? overrideEnabled : autoUpdateEnabled;
      const res = await posTransport.updateCloudCompanionConfig({
        autoUpdateEnabled: nextEnabled,
        releaseFeedUrl: releaseFeedUrl.trim(),
      });
      setStatus(res.status);
      setAutoUpdateEnabled(res.status.config.autoUpdateEnabled);
      setReleaseFeedUrl(res.status.config.releaseFeedUrl);
      onToast(
        pick(
          'บันทึกการตั้งค่า Auto-Update เรียบร้อยแล้ว',
          'ບັນທຶກການຕັ້ງຄ່າ Auto-Update ຮຽບຮ້ອຍແລ້ວ',
          'Saved Auto-Update settings'
        ),
        'success'
      );
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckForUpdate = async () => {
    setBusy(true);
    try {
      // Save releaseFeedUrl first if owner edited it
      if (isOwner && releaseFeedUrl.trim() !== status.config.releaseFeedUrl) {
        const saved = await posTransport.updateCloudCompanionConfig({
          releaseFeedUrl: releaseFeedUrl.trim(),
        });
        setStatus(saved.status);
      }
      const res = await posTransport.checkAutoUpdate(true);
      setStatus(res.status);
      setCheckResult(res.checkResult);
      if (res.checkResult.verifiedSignature && res.checkResult.updateAvailable && res.checkResult.manifest) {
        onToast(
          pick(
            `พบเวอร์ชันใหม่ v${res.checkResult.manifest.version} (ยืนยันลายเซ็น Ed25519 ผ่านแล้ว)`,
            `ພົບເວີຊັນໃໝ່ v${res.checkResult.manifest.version} (ຢືນຢັນລາຍເຊັນ Ed25519 ຜ່ານແລ້ວ)`,
            `New update v${res.checkResult.manifest.version} verified via Ed25519`
          ),
          'success'
        );
      } else if (res.checkResult.verifiedSignature && !res.checkResult.updateAvailable) {
        onToast(
          pick(
            `RUBE POS v${res.checkResult.currentVersion} เป็นเวอร์ชันล่าสุดแล้ว`,
            `RUBE POS v${res.checkResult.currentVersion} ເປັນເວີຊັນຫຼ້າສຸດແລ້ວ`,
            `RUBE POS v${res.checkResult.currentVersion} is already up to date`
          ),
          'success'
        );
      } else if (res.checkResult.rejectedReason) {
        onToast(
          `${pick('ปฏิเสธไฟล์อัปเดต:', 'ປະຕິເສດໄຟລ໌ອັບເດດ:', 'Update rejected:')} ${res.checkResult.rejectedReason}`,
          'error'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleApplySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkResult?.manifest) return;
    if (ownerPin.trim().length < 4) {
      setPinError(
        pick(
          'กรุณากรอกรหัส PIN ของเจ้าของร้าน (OWNER)',
          'ກະລຸນາປ້ອນລະຫັດ PIN ຂອງເຈົ້າຂອງຮ້ານ (OWNER)',
          'Please enter the Owner PIN to authorize installation'
        )
      );
      return;
    }
    setApplying(true);
    setPinError(null);
    try {
      const res = await posTransport.applyAutoUpdate({
        ownerPin: ownerPin.trim(),
        expectedVersion: checkResult.manifest.version,
        hasActiveCartItems,
      });
      setStatus(res.status);
      setPinDialogOpen(false);
      setOwnerPin('');
      onToast(
        pick(
          `สำรองฐานข้อมูลและเริ่มติดตั้ง v${res.applyResult.targetVersion} แล้ว (SHA-256 ถูกต้อง)`,
          `ສຳຮອງຖານຂໍ້ມູນ ແລະ ເລີ່ມຕິດຕັ້ງ v${res.applyResult.targetVersion} ແລ້ວ (SHA-256 ຖືກຕ້ອງ)`,
          `SQLite backup created & v${res.applyResult.targetVersion} installer launched (SHA-256 verified)`
        ),
        'success'
      );
    } catch (err) {
      setPinError(err instanceof Error ? err.message : String(err));
    } finally {
      setApplying(false);
    }
  };

  return (
    <>
      <SettingsCard
        categoryBreadcrumb={categoryBreadcrumb}
        icon={<Download className="h-4 w-4" aria-hidden="true" />}
        title={pick(
          'อัปเดตโปรแกรมเป็นเวอร์ชันล่าสุด',
          'ອັບເດດໂປຣແກຣມເປັນເວີຊັນຫຼ້າສຸດ',
          'Software Updates'
        )}
        description={pick(
          'ตรวจสอบความปลอดภัยของไฟล์และสำรองข้อมูลร้านให้อัตโนมัติก่อนอัปเดตทุกครั้ง (ต้องใช้รหัส PIN เจ้าของร้าน)',
          'ກວດສອບຄວາມປອດໄພຂອງໄຟລ໌ ແລະ ສຳຮອງຂໍ້ມູນຮ້ານໃຫ້ອັດຕະໂນມັດກ່ອນອັບເດດທຸກຄັ້ງ (ຕ້ອງໃຊ້ລະຫັດ PIN ເຈົ້າຂອງຮ້ານ)',
          'Automatically verifies package authenticity and backs up your store data before upgrading (Owner PIN required)'
        )}
        headerBadge={ownerLockBadge}
        headerAction={
          <span className="inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink tabular-nums-google">
            <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>v{status.currentAppVersion}</span>
          </span>
        }
        footer={
          <>
            {isOwner && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveAutoUpdateConfig()}
                className={`h-[40px] rounded-full border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                {pick('บันทึกการตั้งค่า', 'ບັນທຶກການຕັ້ງຄ່າ', 'Save Settings')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCheckForUpdate()}
              className={`inline-flex h-[40px] items-center gap-1.5 rounded-full bg-primary px-5 font-google-display text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{pick('ตรวจสอบเวอร์ชันใหม่', 'ກວດສອບເວີຊັນໃໝ່', 'Check for Updates')}</span>
            </button>
          </>
        }
      >
        <SettingsRow
          labelId={`${uid}-autoupdate-toggle`}
          label={pick(
            'แจ้งเตือนอัตโนมัติเมื่อมีเวอร์ชันใหม่',
            'ແຈ້ງເຕືອນອັດຕະໂນມັດເມື່ອມີເວີຊັນໃໝ່',
            'Automatically check for new versions'
          )}
          description={
            status.config.lastCheckedUpdateAtIso
              ? `${pick('ตรวจสอบล่าสุด:', 'ກວດສອບຫຼ້າສຸດ:', 'Last checked:')} ${dateTime(status.config.lastCheckedUpdateAtIso)}`
              : pick(
                  'ปิดเป็นค่าเริ่มต้นเพื่อให้ร้านทำงานแบบออฟไลน์ 100%',
                  'ປິດເປັນຄ່າເລີ່ມຕົ້ນເພື່ອໃຫ້ຮ້ານເຮັດວຽກແບບອອບໄລນ໌ 100%',
                  'Off by default to keep your store 100% offline'
                )
          }
          control={
            <GoogleSwitch
              checked={autoUpdateEnabled}
              disabled={!isOwner || busy}
              ariaLabelledBy={`${uid}-autoupdate-toggle`}
              onChange={(next) => {
                setAutoUpdateEnabled(next);
                void handleSaveAutoUpdateConfig(next);
              }}
            />
          }
        />

        <div className="px-5 py-3">
          <details className="rube-disclosure">
            <summary className="flex items-center justify-between gap-2 py-1 text-xs font-medium text-ink-muted hover:text-ink">
              <span>{pick('ตั้งค่าลิงก์เซิร์ฟเวอร์อัปเดต (สำหรับช่าง)', 'ຕັ້ງຄ່າລິ້ງເຊີບເວີອັບເດດ (ສຳລັບຊ່າງ)', 'Update server address (for IT)')}</span>
              <ChevronDown className="rube-disclosure-chevron h-4 w-4 shrink-0" aria-hidden="true" />
            </summary>
            <div className="mt-3 space-y-1.5 rounded-xl bg-surface-1/75 p-4 border border-hairline/70">
              <label htmlFor={`${uid}-release-feed-url`} className="block text-xs font-medium text-ink">
                Release Feed URL (latest.json)
              </label>
              <input
                id={`${uid}-release-feed-url`}
                name="releaseFeedUrl"
                type="url"
                disabled={!isOwner}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={releaseFeedUrl}
                onChange={(e) => setReleaseFeedUrl(e.target.value)}
                placeholder="https://rubepos.com/releases/latest.json"
                className={`h-10 w-full rounded-xl border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </details>
        </div>

        {checkResult && (
          <div className="p-5 bg-surface-1/60">
            {checkResult.verifiedSignature && checkResult.updateAvailable && checkResult.manifest ? (
              <div
                role="status"
                aria-live="polite"
                className="rounded-[8px] border border-primary/40 bg-canvas p-4 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                    <span className="font-google-display text-sm font-medium text-ink">
                      {pick(
                        `พร้อมอัปเดตเป็น v${checkResult.manifest.version}`,
                        `ພ້ອມອັບເດດເປັນ v${checkResult.manifest.version}`,
                        `Update Available: v${checkResult.manifest.version}`
                      )}
                    </span>
                  </div>
                  <span className="rounded-[48px] bg-primary-soft px-2.5 py-0.5 text-[11px] font-medium text-primary-dark tabular-nums-google">
                    Ed25519 OK · {formatSizeMbIntegerMath(checkResult.manifest.sizeBytes)}
                  </span>
                </div>

                {localizedReleaseNotes && (
                  <p className="text-xs text-ink-soft leading-relaxed">{localizedReleaseNotes}</p>
                )}

                <div className="text-[11px] text-ink-muted tabular-nums-google break-all">
                  SHA-256: {checkResult.manifest.sha256Hex} · Key: {checkResult.manifest.keyId}
                </div>

                {hasActiveCartItems && (
                  <div className="rounded-[6px] border border-danger/30 bg-danger-soft/60 px-3 py-2 text-xs text-danger flex items-center gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
                    <span>
                      {pick(
                        'มีสินค้าค้างอยู่ในตะกร้า POS — กรุณาชำระเงินหรือพักบิลก่อนเริ่มติดตั้งอัปเดต',
                        'ມີສິນຄ້າຄ້າງຢູ່ໃນກະຕ່າ POS — ກະລຸນາຊຳລະເງິນ ຫຼື ພັກບິນກ່ອນເລີ່ມຕິດຕັ້ງອັບເດດ',
                        'Active items detected in POS cart — please settle or hold the bill before installing'
                      )}
                    </span>
                  </div>
                )}

                {isOwner && (
                  <div className="pt-1">
                    <button
                      type="button"
                      disabled={hasActiveCartItems || busy}
                      onClick={() => {
                        setOwnerPin('');
                        setPinError(null);
                        setPinDialogOpen(true);
                      }}
                      className={`inline-flex h-10 items-center gap-2 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
                    >
                      <Download className="h-4 w-4" aria-hidden="true" />
                      <span>
                        {pick(
                          'สำรองฐานข้อมูลและติดตั้งอัปเดต (Owner PIN)',
                          'ສຳຮອງຖານຂໍ້ມູນ ແລະ ຕິດຕັ້ງອັບເດດ (Owner PIN)',
                          'Back Up DB & Install Update (Owner PIN)'
                        )}
                      </span>
                    </button>
                  </div>
                )}
              </div>
            ) : checkResult.verifiedSignature && !checkResult.updateAvailable ? (
              <div
                role="status"
                aria-live="polite"
                className="rounded-[8px] border border-hairline bg-canvas px-4 py-3 flex items-center gap-2.5 text-xs text-ink-soft"
              >
                <ShieldCheck className="h-4 w-4 text-primary shrink-0" aria-hidden="true" />
                <span>
                  {pick(
                    `RUBE-STOCK-POS v${checkResult.currentVersion} เป็นเวอร์ชันล่าสุดแล้ว (ยืนยันลายเซ็น Ed25519 สำเร็จ)`,
                    `RUBE-STOCK-POS v${checkResult.currentVersion} ເປັນເວີຊັນຫຼ້າສຸດແລ້ວ (ຢືນຢັນລາຍເຊັນ Ed25519 ສຳເລັດ)`,
                    `RUBE-STOCK-POS v${checkResult.currentVersion} is up to date (Ed25519 signature verified)`
                  )}
                </span>
              </div>
            ) : (
              <div
                role="alert"
                className="rounded-[8px] border border-danger/40 bg-danger-soft/70 px-4 py-3 flex items-start gap-2.5 text-xs text-danger"
              >
                <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <div className="font-medium">
                    {pick(
                      'ระบบความปลอดภัยปฏิเสธไฟล์อัปเดตนี้',
                      'ລະບົບຄວາມປອດໄພປະຕິເສດໄຟລ໌ອັບເດດນີ້',
                      'Security check rejected this update feed'
                    )}
                  </div>
                  <div className="text-[11px] mt-0.5 tabular-nums-google">
                    {checkResult.rejectedReason ?? 'UNVERIFIED_MANIFEST'}
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </SettingsCard>

      {/* Native <dialog> Owner PIN Confirmation Modal (Modern Web Guidance) */}
      <dialog
        ref={pinDialogRef}
        aria-labelledby={`${uid}-pin-dialog-title`}
        onClose={() => {
          setPinDialogOpen(false);
          setOwnerPin('');
          setPinError(null);
        }}
        className="m-auto w-[min(460px,calc(100vw-2rem))] rounded-[12px] border border-hairline bg-canvas p-0 text-ink shadow-xl"
      >
        <form onSubmit={(e) => void handleApplySubmit(e)} className="p-6 space-y-4">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-soft text-primary">
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h1 id={`${uid}-pin-dialog-title`} className="font-google-display text-base font-medium text-ink">
                {pick(
                  `ยืนยันรหัส Owner PIN เพื่ออัปเดตเป็น v${checkResult?.manifest?.version ?? ''}`,
                  `ຢືນຢັນລະຫັດ Owner PIN ເພື່ອອັບເດດເປັນ v${checkResult?.manifest?.version ?? ''}`,
                  `Confirm Owner PIN to Install v${checkResult?.manifest?.version ?? ''}`
                )}
              </h1>
              <p className="text-xs text-ink-muted leading-relaxed">
                {pick(
                  'ระบบจะสำรองข้อมูลร้านไว้ให้อัตโนมัติก่อนเริ่มติดตั้งเวอร์ชันใหม่ ข้อมูลสินค้าและยอดขายทั้งหมดจะยังอยู่ครบ',
                  'ລະບົບຈະສຳຮອງຂໍ້ມູນຮ້ານໄວ້ໃຫ້ອັດຕະໂນມັດກ່ອນເລີ່ມຕິດຕັ້ງເວີຊັນໃໝ່ ຂໍ້ມູນສິນຄ້າ ແລະ ຍອດຂາຍທັງໝົດຈະຍັງຢູ່ຄົບ',
                  'Your store data will be backed up automatically before installing the update.'
                )}
              </p>
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${uid}-owner-pin-input`}
              className="block text-xs font-medium text-ink"
            >
              {pick('รหัส PIN เจ้าของร้าน (OWNER)', 'ລະຫັດ PIN ເຈົ້າຂອງຮ້ານ (OWNER)', 'Owner PIN')}
            </label>
            <input
              id={`${uid}-owner-pin-input`}
              name="ownerPin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              autoFocus
              required
              aria-invalid={pinError ? 'true' : undefined}
              aria-describedby={pinError ? `${uid}-owner-pin-error` : undefined}
              value={ownerPin}
              onChange={(e) => {
                setOwnerPin(sanitizePinInput(e.target.value));
                if (pinError) setPinError(null);
              }}
              placeholder="••••••"
              className={`h-11 w-full rounded-[6px] border bg-canvas px-3.5 text-sm tracking-widest text-ink tabular-nums-google ${
                pinError ? 'border-danger' : 'border-hairline'
              } ${UI_INTERACTION.focusControl}`}
            />
            {pinError && (
              <div
                id={`${uid}-owner-pin-error`}
                role="alert"
                className="text-xs text-danger font-medium"
              >
                {pinError}
              </div>
            )}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={applying}
              onClick={() => setPinDialogOpen(false)}
              className={`h-10 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="submit"
              disabled={applying}
              className={`h-10 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {applying
                ? pick('กำลังตรวจสอบและสำรองข้อมูล...', 'ກຳລັງກວດສອບ ແລະ ສຳຮອງຂໍ້ມູນ...', 'Verifying & Backing Up...')
                : pick('ยืนยันติดตั้งอัปเดต', 'ຢືນຢັນຕິດຕັ້ງອັບເດດ', 'Confirm & Install')}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
};
