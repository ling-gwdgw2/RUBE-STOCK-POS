import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  CheckCircle2,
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
  initialStatus?: CloudCompanionStatusDto | undefined;
  isOwner: boolean;
  categoryBreadcrumb?: string | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const CloudCompanionSettingsCard: React.FC<CloudCompanionSettingsCardProps> = ({
  outletId = 'OUTLET-HQ',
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
          'เชื่อมต่อมือถือเจ้าของร้าน & แจ้งเตือน FCM (Owner Companion PWA)',
          'ເຊື່ອມຕໍ່ມືຖືເຈົ້າຂອງຮ້ານ & ແຈ້ງເຕືອນ FCM (Owner Companion PWA)',
          'Owner Companion PWA & FCM Push Alerts'
        )}
        description={pick(
          'ปิดเป็นค่าเริ่มต้น (Opt-In) ส่งสรุปยอดขายและแจ้งเตือนออกทางเดียวผ่าน HTTPS เท่านั้น — Cloud อ่านได้อย่างเดียวและไม่สามารถแก้ไข SQLite หน้าร้านได้',
          'ປິດເປັນຄ່າເລີ່ມຕົ້ນ (Opt-In) ສົ່ງສະຫຼຸບຍອດຂາຍ ແລະ ແຈ້ງເຕືອນອອກທາງດຽວຜ່ານ HTTPS ເທົ່ານັ້ນ — Cloud ອ່ານໄດ້ຢ່າງດຽວ ແລະ ບໍ່ສາມາດແກ້ໄຂ SQLite ໜ້າຮ້ານໄດ້',
          'Disabled by default (Opt-In). One-way outbound HTTPS only — Cloud is strictly Read-Only and can never mutate local POS SQLite data'
        )}
        headerBadge={ownerLockBadge}
        headerAction={
          isLinked && status.config.enabled ? (
            <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-primary bg-primary-soft px-3 py-1 text-xs font-medium text-primary-dark">
              <Cloud className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {pick('เชื่อมต่อแล้ว · ส่งออกทางเดียว', 'ເຊື່ອມຕໍ່ແລ້ວ · ສົ່ງອອກທາງດຽວ', 'Linked · Outbound Only')}
              </span>
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink-muted">
              <CloudOff className="h-3.5 w-3.5" aria-hidden="true" />
              <span>
                {pick('ออฟไลน์ 100% (Air-Gapped)', 'ອອບໄລນ໌ 100% (Air-Gapped)', 'Air-Gapped Offline (0 Traffic)')}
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
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-[48px] border border-danger/40 bg-canvas px-4 font-google-display text-xs font-medium text-danger hover:bg-danger-soft/50 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                <Unlink className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('ยกเลิกการเชื่อมต่อ (Revoke)', 'ຍົກເລີກການເຊື່ອມຕໍ່ (Revoke)', 'Disconnect & Revoke')}</span>
              </button>
            )}
            {isLinked && (
              <button
                type="button"
                disabled={busy || !status.config.enabled}
                onClick={() => void handleFlushNow()}
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
                <span>{pick('ซิงก์คิวเดี๋ยวนี้', 'ຊິງຄ໌ຄິວດຽວນີ້', 'Flush Outbox')}</span>
              </button>
            )}
            {isOwner && isLinked && (
              <button
                type="button"
                disabled={busy || !status.config.enabled}
                onClick={() => void handleSendTestAlert()}
                className={`inline-flex h-[40px] items-center gap-1.5 rounded-[48px] border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/40 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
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
                className={`h-[40px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('บันทึกการตั้งค่า Cloud', 'ບັນທຶກການຕັ້ງຄ່າ Cloud', 'Save Cloud Settings')}
              </button>
            )}
          </>
        }
      >
        <SettingsRow
          labelId={`${uid}-cloud-optin-label`}
          label={pick(
            'เปิดใช้งานการซิงก์และแจ้งเตือนมือถือเจ้าของร้าน (Opt-In)',
            'ເປີດໃຊ້ງານການຊິງຄ໌ ແລະ ແຈ້ງເຕືອນມືຖືເຈົ້າຂອງຮ້ານ (Opt-In)',
            'Enable Owner Mobile Sync & FCM Push (Opt-In)'
          )}
          description={pick(
            'หากปิดไว้ เครื่อง POS จะไม่ยิงข้อมูลออกอินเทอร์เน็ตเลยแม้แต่แพ็กเก็ตเดียว (DPAPI Token ปลอดภัย)',
            'ຫາກປິດໄວ້ ເຄື່ອງ POS ຈະບໍ່ສົ່ງຂໍ້ມູນອອກອິນເຕີເນັດເລີຍແມ້ແຕ່ແພັກເກັດດຽວ (DPAPI Token ປອດໄພ)',
            'When off, POS emits zero outbound internet packets. Paired tokens are sealed with DPAPI-AES256-GCM.'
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
          label={pick('สถานะการจับคู่เครื่อง POS', 'ສະຖານະການຈັບຄູ່ເຄື່ອງ POS', 'POS Terminal Pairing Status')}
          description={
            isLinked
              ? `${pick('บัญชีเจ้าของร้าน:', 'ບັນຊີເຈົ້າຂອງຮ້ານ:', 'Owner account:')} ${status.config.linkedOwnerLabel || status.config.linkedStoreId} · ${status.config.linkedTerminalId}${status.config.linkedAtIso ? ` · ${dateTime(status.config.linkedAtIso)}` : ''}`
              : pick(
                  'ยังไม่ได้จับคู่กับบัญชีเจ้าของร้าน — กดสร้าง QR 6 หลักเพื่อสแกนจากหน้า /owner บนมือถือ',
                  'ຍັງບໍ່ໄດ້ຈັບຄູ່ກັບບັນຊີເຈົ້າຂອງຮ້ານ — ກົດສ້າງ QR 6 ຫຼັກເພື່ອສະແກນຈາກໜ້າ /owner ເທິງມືຖື',
                  'Not paired yet — generate a 6-digit QR code and scan it from the Owner Companion PWA (/owner)'
                )
          }
          control={
            <button
              type="button"
              disabled={!isOwner || busy}
              onClick={() => void handleStartPairing()}
              className={`inline-flex h-[40px] items-center gap-2 rounded-[48px] border border-primary bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:bg-primary-soft/50 disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
            >
              <QrCode className="h-4 w-4" aria-hidden="true" />
              <span>
                {isLinked
                  ? pick('จับคู่ใหม่ (QR 6 หลัก)', 'ຈັບຄູ່ໃໝ່ (QR 6 ຫຼັກ)', 'Re-Pair (6-Digit QR)')
                  : pick('สร้าง QR จับคู่มือถือ (อายุ 5 นาที)', 'ສ້າງ QR ຈັບຄູ່ມືຖື (ອາຍຸ 5 ນາທີ)', 'Generate QR Pairing (5 min)')}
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

        <SettingsRow
          labelFor={`${uid}-cloud-api-url`}
          label={pick('Cloud API Endpoint (HTTPS)', 'Cloud API Endpoint (HTTPS)', 'Cloud API Endpoint (HTTPS)')}
          description={pick(
            'ระบุ URL ของ Firebase Functions หรือใช้ Local Emulator เพื่อทดสอบในเครื่อง',
            'ລະບຸ URL ຂອງ Firebase Functions ຫຼື ໃຊ້ Local Emulator ເພື່ອທົດສອບໃນເຄື່ອງ',
            'Firebase Functions base URL (HTTPS required in production; loopback HTTP supported for Local Emulator)'
          )}
          vertical
          control={
            <div className="space-y-2">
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
                className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
              />
              {isOwner && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setApiBaseUrl('https://rubepos.com/api/cloud');
                      setWebPortalBaseUrl('https://rubepos.com');
                    }}
                    className={`h-8 rounded-[48px] border border-hairline bg-surface-1 px-3 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('ใช้ค่า Production (rubepos.com)', 'ໃຊ້ຄ່າ Production (rubepos.com)', 'Production Preset')}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setApiBaseUrl('http://127.0.0.1:5001/rube-stock-pos/asia-southeast1');
                      setWebPortalBaseUrl('http://127.0.0.1:5000');
                    }}
                    className={`h-8 rounded-[48px] border border-hairline bg-surface-1 px-3 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    {pick('ใช้ Firebase Local Emulator', 'ໃຊ້ Firebase Local Emulator', 'Firebase Local Emulator Preset')}
                  </button>
                </div>
              )}
            </div>
          }
        />

        <SettingsRow
          labelFor={`${uid}-cloud-portal-url`}
          label={pick('Web Portal URL สำหรับสร้างลิงก์ QR', 'Web Portal URL ສຳລັບສ້າງລິ້ງ QR', 'Web Portal Base URL (for QR Link)')}
          control={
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
              className={`h-10 w-full sm:w-[280px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
            />
          }
        />

        <SettingsRow
          labelFor={`${uid}-sync-interval`}
          label={pick('ความถี่ซิงก์คิว Outbox อัตโนมัติ', 'ຄວາມຖີ່ຊິງຄ໌ຄິວ Outbox ອັດຕະໂນມັດ', 'Outbox Sync Polling Interval')}
          control={
            <select
              id={`${uid}-sync-interval`}
              name="syncIntervalSeconds"
              disabled={!isOwner}
              value={syncIntervalSeconds}
              onChange={(e) => setSyncIntervalSeconds(Number(e.target.value) || 30)}
              className={`h-10 w-full sm:w-[200px] rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink disabled:bg-surface-1 ${UI_INTERACTION.focusSelect}`}
            >
              <option value={15}>{pick('ทุก 15 วินาที', 'ທຸກ 15 ວິນາທີ', 'Every 15 seconds')}</option>
              <option value={30}>{pick('ทุก 30 วินาที (แนะนำ)', 'ທຸກ 30 ວິນາທີ (ແນະນຳ)', 'Every 30 seconds (Recommended)')}</option>
              <option value={60}>{pick('ทุก 1 นาที', 'ທຸກ 1 ນາທີ', 'Every 1 minute')}</option>
              <option value={120}>{pick('ทุก 2 นาที', 'ທຸກ 2 ນາທີ', 'Every 2 minutes')}</option>
              <option value={300}>{pick('ทุก 5 นาที', 'ທຸກ 5 ນາທີ', 'Every 5 minutes')}</option>
            </select>
          }
        />

        <SettingsRow
          label={pick('คิวรอส่งใน SQLite Outbox', 'ຄິວລໍຖ້າສົ່ງໃນ SQLite Outbox', 'SQLite Durable Outbox Queue')}
          description={
            status.config.lastSyncError
              ? `${pick('ข้อผิดพลาดล่าสุด:', 'ຂໍ້ຜິດພາດຫຼ້າສຸດ:', 'Last error:')} ${status.config.lastSyncError}`
              : status.config.lastDeliveredAtIso
                ? `${pick('ส่งสำเร็จล่าสุด:', 'ສົ່ງສຳເລັດຫຼ້າສຸດ:', 'Last delivered:')} ${dateTime(status.config.lastDeliveredAtIso)}`
                : pick(
                    'ทนอินเทอร์เน็ตหลุด 100% — ระบบจะพักคิวใน SQLite และส่งซ้ำอัตโนมัติพร้อม Idempotency Key',
                    'ທົນອິນເຕີເນັດຫຼຸດ 100% — ລະບົບຈະພັກຄິວໃນ SQLite ແລະ ສົ່ງຊ້ຳອັດຕະໂນມັດພ້ອມ Idempotency Key',
                    '100% offline resilient — events stay queued in SQLite and retry automatically with idempotency keys'
                  )
          }
          control={
            <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums-google">
              <span className="rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-1 text-ink">
                {pick('รอส่ง', 'ລໍຖ້າສົ່ງ', 'Pending')}: <strong>{status.pendingOutboxCount}</strong>
              </span>
              <span className="rounded-[48px] border border-hairline bg-surface-1 px-2.5 py-1 text-primary-dark">
                {pick('ส่งแล้ว', 'ສົ່ງແລ້ວ', 'Delivered')}: <strong>{status.deliveredOutboxCount}</strong>
              </span>
              {status.pausedByUpsLowBattery && (
                <span className="inline-flex items-center gap-1 rounded-[48px] border border-danger/40 bg-danger-soft px-2.5 py-1 text-danger font-medium">
                  <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('พักส่ง (UPS แบตต่ำ)', 'ພັກສົ່ງ (UPS ແບັດຕ່ຳ)', 'Paused (UPS Low Battery)')}</span>
                </span>
              )}
            </div>
          }
        />

        {/* FCM Alert Type Toggles */}
        <div className="px-5 pt-4 pb-1 flex items-center gap-2 text-xs font-medium text-ink-muted">
          <Bell className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          <span>
            {pick(
              'เลือกเหตุการณ์ที่ต้องการส่งแจ้งเตือนไปมือถือเจ้าของร้าน (FCM Web Push)',
              'ເລືອກເຫດການທີ່ຕ້ອງການສົ່ງແຈ້ງເຕືອນໄປມືຖືເຈົ້າຂອງຮ້ານ (FCM Web Push)',
              'Select Events to Push to Owner Mobile (FCM Web Push)'
            )}
          </span>
        </div>

        <SettingsRow
          labelId={`${uid}-alert-void`}
          label={pick('แจ้งเตือนเมื่อมีการยกเลิกบิล (Void Order)', 'ແຈ້ງເຕືອນເມື່ອມີການຍົກເລີກບິນ (Void Order)', 'Voided Order Alert')}
          description={pick(
            'ส่งเลขที่ใบเสร็จ ยอดเงิน เหตุผล และชื่อผู้อนุมัติทันทีที่ยกเลิกบิล',
            'ສົ່ງເລກທີໃບບິນ, ຍອດເງິນ, ເຫດຜົນ ແລະ ຊື່ຜູ້ອະນຸມັດທັນທີທີ່ຍົກເລີກບິນ',
            'Notifies receipt number, amount, reason, and approver immediately on void'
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
          label={pick('แจ้งเตือนสรุปยอดปิดกะ (Z-Report)', 'ແຈ້ງເຕືອນສະຫຼຸບຍອດປິດກະ (Z-Report)', 'Shift Closed Z-Report Alert')}
          description={pick(
            'ส่งยอดขายสุทธิ เงินสด/QR/บัตร และส่วนต่างเงินทอน Blind Drop เมื่อปิดกะ',
            'ສົ່ງຍອດຂາຍສຸດທິ, ເງິນສົດ/QR/ບັດ ແລະ ສ່ວນຕ່າງເງິນສົດ Blind Drop ເມື່ອປິດກະ',
            'Sends net sales, payment breakdown, and Blind Drop cash variance on shift close'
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
          label={pick('แจ้งเตือนสต็อกสินค้า / วัตถุดิบต่ำกว่าเกณฑ์', 'ແຈ້ງເຕືອນສະຕັອກສິນຄ້າ / ວັດຖຸດິບຕ່ຳກວ່າເກນ', 'Low Stock Threshold Alert')}
          description={pick(
            'แจ้งเตือนเมื่อยอดคงเหลือลดต่ำกว่าจุดสั่งซื้อ (ไม่ส่งซ้ำถี่ภายใน 6 ชั่วโมง)',
            'ແຈ້ງເຕືອນເມື່ອຍອດຄົງເຫຼືອຫຼຸດຕ່ຳກວ່າຈຸດສັ່ງຊື້ (ບໍ່ສົ່ງຊ້ຳຖີ່ພາຍໃນ 6 ຊົ່ວໂມງ)',
            'Alerts when inventory drops below threshold (throttled per variant every 6 hours)'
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
          label={pick('แจ้งเตือนไฟดับเข้าแบตเตอรี่สำรอง (UPS)', 'ແຈ້ງເຕືອນໄຟດັບເຂົ້າແບັດເຕີຣີສຳຮອງ (UPS)', 'UPS Power Loss Alert')}
          description={pick(
            'แจ้งเตือนทันทีเมื่อไฟหลักดับและเครื่องสำรองไฟ UPS สลับมาใช้แบตเตอรี่',
            'ແຈ້ງເຕືອນທັນທີເມື່ອໄຟຫຼັກດັບ ແລະ ເຄື່ອງສຳຮອງໄຟ UPS ສະຫຼັບມາໃຊ້ແບັດເຕີຣີ',
            'Alerts immediately when AC power fails and UPS switches to battery backup'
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
          'การอัปเดตโปรแกรมอัตโนมัติ (Auto-Update · Ed25519 Verified)',
          'ການອັບເດດໂປຣແກຣມອັດຕະໂນມັດ (Auto-Update · Ed25519 Verified)',
          'Signed Auto-Update (Ed25519 + SHA-256 Verified)'
        )}
        description={pick(
          'ตรวจสอบลายเซ็น Ed25519 ออฟไลน์ + SHA-256 ของตัวติดตั้ง และสำรองฐานข้อมูล SQLite อัตโนมัติก่อนอัปเดตทุกครั้ง (ต้องยืนยัน Owner PIN)',
          'ກວດສອບລາຍເຊັນ Ed25519 ອອບໄລນ໌ + SHA-256 ຂອງຕົວຕິດຕັ້ງ ແລະ ສຳຮອງຖານຂໍ້ມູນ SQLite ອັດຕະໂນມັດກ່ອນອັບເດດທຸກຄັ້ງ (ຕ້ອງຢືນຢັນ Owner PIN)',
          'Verifies offline Ed25519 signature + byte-exact SHA-256 and creates an encrypted SQLite snapshot before upgrading (Owner PIN required)'
        )}
        headerBadge={ownerLockBadge}
        headerAction={
          <span className="inline-flex items-center gap-1.5 rounded-[48px] border border-hairline bg-surface-1 px-3 py-1 text-xs font-medium text-ink tabular-nums-google">
            <ShieldCheck className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span>v{status.currentAppVersion} · Ed25519</span>
          </span>
        }
        footer={
          <>
            {isOwner && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveAutoUpdateConfig()}
                className={`h-[40px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-50 ${UI_INTERACTION.focusButton}`}
              >
                {pick('บันทึก URL อัปเดต', 'ບັນທຶກ URL ອັບເດດ', 'Save Feed Settings')}
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCheckForUpdate()}
              className={`inline-flex h-[40px] items-center gap-1.5 rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium text-white hover:bg-primary-hover disabled:opacity-50 ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} aria-hidden="true" />
              <span>{pick('ตรวจสอบอัปเดต', 'ກວດສອບອັບເດດ', 'Check for Updates')}</span>
            </button>
          </>
        }
      >
        <SettingsRow
          labelId={`${uid}-autoupdate-toggle`}
          label={pick(
            'เปิดตรวจสอบเวอร์ชันใหม่อัตโนมัติ (Opt-In)',
            'ເປີດກວດສອບເວີຊັນໃໝ່ອັດຕະໂນມັດ (Opt-In)',
            'Enable Opt-In Automatic Update Checks'
          )}
          description={
            status.config.lastCheckedUpdateAtIso
              ? `${pick('ตรวจสอบล่าสุด:', 'ກວດສອບຫຼ້າສຸດ:', 'Last checked:')} ${dateTime(status.config.lastCheckedUpdateAtIso)}`
              : pick(
                  'ปิดเป็นค่าเริ่มต้นเพื่อคงความปลอดภัยโหมดออฟไลน์ 100%',
                  'ປິດເປັນຄ່າເລີ່ມຕົ້ນເພື່ອຄົງຄວາມປອດໄພໂໝດອອບໄລນ໌ 100%',
                  'Disabled by default to preserve 100% air-gapped operation'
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

        <SettingsRow
          labelFor={`${uid}-release-feed-url`}
          label={pick('Release Feed URL (latest.json)', 'Release Feed URL (latest.json)', 'Signed Release Feed URL (latest.json)')}
          description={pick(
            'อนุญาตเฉพาะ HTTPS จากโดเมนที่เชื่อถือได้ (Host Allowlist) และปฏิเสธการ Redirect ข้ามโดเมน',
            'ອະນຸຍາດສະເພາະ HTTPS ຈາກໂດເມນທີ່ເຊື່ອຖືໄດ້ (Host Allowlist) ແລະ ປະຕິເສດການ Redirect ຂ້າມໂດເມນ',
            'HTTPS host allowlist enforced with redirect blocking and anti-downgrade verification'
          )}
          vertical
          control={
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
              className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink placeholder:text-ink-muted disabled:bg-surface-1 disabled:text-ink-muted ${UI_INTERACTION.focusControl}`}
            />
          }
        />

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
                  'ระบบจะสำรองฐานข้อมูล SQLite เข้ารหัสลง usb-backups/ ตรวจสอบ SHA-256 ของไฟล์ Setup.exe แล้วเริ่มติดตั้งอัตโนมัติ',
                  'ລະບົບຈະສຳຮອງຖານຂໍ້ມູນ SQLite ເຂົ້າລະຫັດລົງ usb-backups/, ກວດສອບ SHA-256 ຂອງໄຟລ໌ Setup.exe ແລ້ວເລີ່ມຕິດຕັ້ງອັດຕະໂນມັດ',
                  'Creates an encrypted SQLite snapshot in usb-backups/, verifies Setup.exe SHA-256 byte-for-byte, and launches the silent updater.'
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
