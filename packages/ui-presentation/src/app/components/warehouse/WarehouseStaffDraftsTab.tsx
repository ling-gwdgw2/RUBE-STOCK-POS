import React, { useCallback, useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Check,
  CheckCheck,
  FileUp,
  Globe,
  Loader2,
  Lock,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Unlink,
  Wifi,
  X,
} from 'lucide-react';
import { formatMicroUnitCostForInput } from '../../../../../shared-contracts/src/currency.ts';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
} from '../../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../../api/pos-transport.ts';
import { useI18n } from '../../i18n/index.tsx';
import type {
  BootstrapPayload,
  StaffProductDraftDto,
  StaffScannerStatePayloadDto,
  StaffUserDto,
} from '../../types.ts';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';

interface WarehouseStaffDraftsTabProps {
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

interface DraftEditBuffer {
  itemName: string;
  categoryId: string;
  unitName: string;
  priceInput: string;
  costInput: string;
  qtyInput: string;
  notes: string;
}

export const WarehouseStaffDraftsTab: React.FC<WarehouseStaffDraftsTabProps> = ({
  bootstrap,
  currentUser,
  onRefreshState,
  onToast,
}) => {
  const { currencyCode, money, moneyInput, pick } = useI18n();
  const canManageConfig = currentUser.role === 'OWNER' || currentUser.role === 'MANAGER';

  const [state, setState] = useState<StaffScannerStatePayloadDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL'>('PENDING');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [editsByDraftId, setEditsByDraftId] = useState<Record<string, DraftEditBuffer>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const csvFileInputRef = useRef<HTMLInputElement | null>(null);

  const loadScannerState = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const next = await posTransport.getStaffScannerState();
      setState(next);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [onToast]);

  useEffect(() => {
    void loadScannerState();
    const timer = window.setInterval(() => {
      void loadScannerState(true);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [loadScannerState]);

  useEffect(() => {
    const qrUrl = state?.status.pairingQrUrl;
    if (!qrUrl) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    void QRCode.toDataURL(qrUrl, { width: 220, margin: 1 })
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [state?.status.pairingQrUrl]);

  const getEditBuffer = (draft: StaffProductDraftDto): DraftEditBuffer => {
    const existing = editsByDraftId[draft.draftId];
    if (existing) return existing;
    return {
      itemName: draft.itemName,
      categoryId: draft.categoryId ?? bootstrap.categories[0]?.id ?? '',
      unitName: draft.unitName,
      priceInput: moneyInput(draft.priceSatang),
      costInput: formatMicroUnitCostForInput(draft.costMicroBaht, currencyCode),
      qtyInput: formatMilliUnitsToQtyString(draft.receiveQtyMilli),
      notes: draft.notes,
    };
  };

  const patchEditBuffer = (draft: StaffProductDraftDto, patch: Partial<DraftEditBuffer>) => {
    setEditsByDraftId((prev) => ({
      ...prev,
      [draft.draftId]: {
        ...getEditBuffer(draft),
        ...patch,
      },
    }));
  };

  const handleToggleConfig = async (patch: Parameters<typeof posTransport.updateStaffScannerConfig>[0]) => {
    if (!canManageConfig) return;
    setBusyAction('config');
    try {
      const next = await posTransport.updateStaffScannerConfig(patch);
      setState(next);
      await onRefreshState();
      onToast(
        pick('อัปเดตการตั้งค่าเซิร์ฟเวอร์มือถือพนักงานแล้ว', 'ອັບເດດການຕັ້ງຄ່າມືຖືພະນັກງານແລ້ວ', 'Staff mobile scanner settings updated'),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRotatePairing = async () => {
    if (!canManageConfig) return;
    setBusyAction('rotate');
    try {
      const next = await posTransport.rotateStaffPairingCode();
      setState(next);
      onToast(
        pick('สร้างรหัส QR จับคู่ใหม่เรียบร้อยแล้ว', 'ສ້າງລະຫັດ QR ຈັບຄູ່ໃໝ່ແລ້ວ', 'Pairing QR code rotated'),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    if (!canManageConfig) return;
    setBusyAction(`revoke-${deviceId}`);
    try {
      const next = await posTransport.revokeStaffDevice(deviceId);
      setState(next);
      onToast(
        pick('ยกเลิกสิทธิ์มือถือเครื่องนี้แล้ว', 'ຍົກເລີກສິດມືຖືເຄື່ອງນີ້ແລ້ວ', 'Staff phone access revoked'),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCsvUpload = async (file: File) => {
    setBusyAction('csv');
    try {
      const csvText = await file.text();
      const res = await posTransport.importStaffMasterCatalogCsv(csvText);
      setState(res);
      onToast(
        pick(
          `นำเข้าฐานข้อมูลบาร์โค้ดออฟไลน์สำเร็จ ${res.importedCount} รายการ (รวม ${res.totalCount} รายการ)`,
          `ນຳເຂົ້າຖານຂໍ້ມູນບາໂຄດອອບໄລນ໌ສຳເລັດ ${res.importedCount} ລາຍການ (ລວມ ${res.totalCount})`,
          `Imported ${res.importedCount} offline barcode records (${res.totalCount} total)`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveOne = async (draft: StaffProductDraftDto) => {
    const edit = getEditBuffer(draft);
    let priceSatang = draft.priceSatang;
    let costMicroBaht = draft.costMicroBaht;
    let receiveQtyMilli = draft.receiveQtyMilli;
    try {
      priceSatang = parseDecimalStringToScaledInt(edit.priceInput.replace(/,/g, ''), 2);
      costMicroBaht = parseDecimalStringToScaledInt(edit.costInput.replace(/,/g, ''), 6);
      receiveQtyMilli = parseDecimalStringToScaledInt(edit.qtyInput.replace(/,/g, ''), 3);
    } catch {
      onToast(
        pick('รูปแบบตัวเลขราคา/จำนวนไม่ถูกต้อง', 'ຮູບແບບຕົວເລກລາຄາ/ຈຳນວນບໍ່ຖືກຕ້ອງ', 'Invalid numeric price or quantity format'),
        'error'
      );
      return;
    }

    const catName =
      bootstrap.categories.find((c) => c.id === edit.categoryId)?.name ?? draft.categoryName;

    setBusyAction(`approve-${draft.draftId}`);
    try {
      const res = await posTransport.approveStaffDraft({
        draftId: draft.draftId,
        overrides: {
          itemName: edit.itemName,
          categoryId: edit.categoryId || null,
          categoryName: catName,
          unitName: edit.unitName,
          priceSatang,
          costMicroBaht,
          receiveQtyMilli,
          notes: edit.notes,
        },
      });
      setState(res);
      setEditsByDraftId((prev) => {
        if (!(draft.draftId in prev)) return prev;
        const next = { ...prev };
        delete next[draft.draftId];
        return next;
      });
      await onRefreshState();
      if (res.imageSaveWarning) {
        onToast(
          pick(
            `อนุมัติ "${edit.itemName}" เข้าคลังแล้ว แต่บันทึกรูปภาพไม่สำเร็จ (${res.imageSaveWarning})`,
            `ອະນຸມັດ "${edit.itemName}" ເຂົ້າສາງແລ້ວ ແຕ່ບັນທຶກຮູບພາບບໍ່ສຳເລັດ (${res.imageSaveWarning})`,
            `Approved "${edit.itemName}", but saving product image failed (${res.imageSaveWarning})`
          ),
          'warn'
        );
      } else {
        onToast(
          pick(
            `อนุมัติ "${edit.itemName}" เข้าคลังสินค้าเรียบร้อยแล้ว`,
            `ອະນຸມັດ "${edit.itemName}" ເຂົ້າສາງສິນຄ້າສຳເລັດແລ້ວ`,
            `Approved "${edit.itemName}" into live inventory`
          ),
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleApproveAll = async () => {
    const overridesByDraftId: NonNullable<Parameters<typeof posTransport.approveAllStaffDrafts>[0]> = {};
    const pendingDrafts = state?.drafts.filter((d) => d.status === 'PENDING') ?? [];
    for (const draft of pendingDrafts) {
      const edit = editsByDraftId[draft.draftId];
      if (!edit) continue;
      try {
        const priceSatang = parseDecimalStringToScaledInt(edit.priceInput.replace(/,/g, ''), 2);
        const costMicroBaht = parseDecimalStringToScaledInt(edit.costInput.replace(/,/g, ''), 6);
        const receiveQtyMilli = parseDecimalStringToScaledInt(edit.qtyInput.replace(/,/g, ''), 3);
        const catName =
          bootstrap.categories.find((c) => c.id === edit.categoryId)?.name ?? draft.categoryName;
        overridesByDraftId[draft.draftId] = {
          itemName: edit.itemName,
          categoryId: edit.categoryId || null,
          categoryName: catName,
          unitName: edit.unitName,
          priceSatang,
          costMicroBaht,
          receiveQtyMilli,
          notes: edit.notes,
        };
      } catch {
        onToast(
          pick(
            `รูปแบบตัวเลขราคา/จำนวนของ "${edit.itemName || draft.itemName}" ไม่ถูกต้อง`,
            `ຮູບແບບຕົວເລກລາຄາ/ຈຳນວນຂອງ "${edit.itemName || draft.itemName}" ບໍ່ຖືກຕ້ອງ`,
            `Invalid numeric price or quantity for "${edit.itemName || draft.itemName}"`
          ),
          'error'
        );
        return;
      }
    }

    setBusyAction('approve-all');
    try {
      const res = await posTransport.approveAllStaffDrafts(
        Object.keys(overridesByDraftId).length > 0 ? overridesByDraftId : undefined
      );
      setState(res);
      setEditsByDraftId((prev) => {
        const remainingPending = new Set(
          res.drafts.filter((d) => d.status === 'PENDING').map((d) => d.draftId)
        );
        const next: Record<string, DraftEditBuffer> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (remainingPending.has(k)) next[k] = v;
        }
        return next;
      });
      await onRefreshState();
      if (res.errors.length > 0) {
        onToast(
          pick(
            `อนุมัติสำเร็จ ${res.approvedCount} รายการ, มีข้อผิดพลาด ${res.errors.length} รายการ`,
            `ອະນຸມັດສຳເລັດ ${res.approvedCount} ລາຍການ, ຜິດພາດ ${res.errors.length} ລາຍການ`,
            `Approved ${res.approvedCount} draft(s), ${res.errors.length} failed`
          ),
          'warn'
        );
      } else {
        onToast(
          pick(
            `อนุมัติรายการร่างทั้งหมด ${res.approvedCount} รายการเข้าคลังเรียบร้อยแล้ว`,
            `ອະນຸມັດທັງໝົດ ${res.approvedCount} ລາຍການເຂົ້າສາງແລ້ວ`,
            `Approved all ${res.approvedCount} pending drafts into inventory`
          ),
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleReject = async (draftId: string) => {
    setBusyAction(`reject-${draftId}`);
    try {
      const res = await posTransport.rejectStaffDraft({ draftId, reason: rejectReason });
      setState(res);
      setRejectingId(null);
      setRejectReason('');
      await onRefreshState();
      onToast(
        pick('ปฏิเสธรายการร่างแล้ว (แจ้งกลับไปยังมือถือพนักงาน)', 'ປະຕິເສດລາຍການຮ່າງແລ້ວ', 'Draft rejected'),
        'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDeleteDraft = async (draftId: string) => {
    setBusyAction(`del-${draftId}`);
    try {
      const res = await posTransport.deleteStaffDraft(draftId);
      setState(res);
      await onRefreshState();
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  if (loading || !state) {
    return (
      <div className="rounded-xl border border-hairline bg-canvas p-8 text-center text-sm text-ink-muted">
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary mb-2" aria-hidden="true" />
        {pick('กำลังโหลดข้อมูลมือถือพนักงานและรายการร่าง...', 'ກຳລັງໂຫຼດຂໍ້ມູນມືຖືພະນັກງານ...', 'Loading staff mobile scanner queue...')}
      </div>
    );
  }

  const filteredDrafts = state.drafts.filter((d) =>
    statusFilter === 'ALL' ? true : d.status === statusFilter
  );
  const activeDevices = state.devices.filter((d) => !d.revoked);

  return (
    <div id="wms-panel-MOBILE_DRAFTS" role="tabpanel" className="space-y-5">
      {/* =================================================================== */}
      {/* 1. STAFF MOBILE LAN SERVER + QR PAIRING + 3-TIER AUTO-FILL PANEL   */}
      {/* =================================================================== */}
      <section className="rounded-xl border border-hairline bg-canvas p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <Smartphone className="h-4 w-4 text-primary" aria-hidden="true" />
              <h2 className="font-google-display text-base font-semibold text-ink">
                {pick(
                  'มือถือพนักงานสแกนบาร์โค้ด & เพิ่มสินค้า (Wi-Fi LAN แยกพอร์ต)',
                  'ມືຖືພະນັກງານສະແກນບາໂຄດ & ເພີ່ມສິນຄ້າ (Wi-Fi LAN ແຍກພອດ)',
                  'Staff Mobile Barcode Scanner & Draft Intake (Isolated LAN)'
                )}
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                  state.status.running
                    ? 'bg-success-soft text-success'
                    : 'bg-surface-2 text-ink-muted'
                }`}
              >
                <Wifi className="h-3 w-3" aria-hidden="true" />
                {state.status.running
                  ? `${state.status.protocol.toUpperCase()} :${state.status.port}`
                  : pick('ปิดอยู่ (Air-Gapped Safe)', 'ປິດຢູ່', 'Off (Air-Gapped Safe)')}
              </span>
            </div>
            <p className="text-xs text-ink-muted">
              {pick(
                'พนักงานสแกน QR จับคู่ครั้งเดียวไม่ต้องกรอก PIN แล้วเดินยิงบาร์โค้ด + ถ่ายรูปส่งเข้ารายการร่างให้คุณกดอนุมัติที่นี่อย่างปลอดภัย',
                'ພະນັກງານສະແກນ QR ຈັບຄູ່ຄັ້ງດຽວບໍ່ຕ້ອງປ້ອນ PIN ແລ້ວຍິງບາໂຄດ + ຖ່າຍຮູບສົ່ງເຂົ້າລາຍການຮ່າງໃຫ້ອະນຸມັດທີ່ນີ້',
                'Staff pair once via QR (no PIN required) to scan barcodes, capture photos, and submit product drafts for your approval here.'
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canManageConfig || busyAction === 'config'}
              onClick={() => void handleToggleConfig({ enabled: !state.config.enabled })}
              className={`inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold transition-colors ${UI_INTERACTION.focusButton} ${
                state.config.enabled
                  ? 'bg-danger-soft text-danger hover:bg-danger/15'
                  : 'bg-primary text-white hover:bg-primary-hover'
              }`}
            >
              {busyAction === 'config' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>
                {state.config.enabled
                  ? pick('ปิดเซิร์ฟเวอร์มือถือพนักงาน', 'ປິດເຊີບເວີມືຖືພະນັກງານ', 'Stop Staff Server')
                  : pick('เปิดรับมือถือพนักงาน (พอร์ต 4175)', 'ເປີດຮັບມືຖືພະນັກງານ (ພອດ 4175)', 'Enable Staff Scanner (Port 4175)')}
              </span>
            </button>
          </div>
        </div>

        {/* Settings Strip: Local HTTPS + Opt-In Open Food Facts + Offline Master CSV */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3 pt-1">
          <label className="flex items-start justify-between gap-3 rounded-lg border border-hairline bg-surface-1 p-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Lock className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>{pick('Local HTTPS (สแกนกล้องสด)', 'Local HTTPS (ກ້ອງສະແກນສົດ)', 'Local HTTPS (Live Camera)')}</span>
              </div>
              <p className="text-[11px] text-ink-muted leading-snug">
                {pick(
                  'เปิดกล้องสแกนสดบน iPhone/Android (กดยอมรับใบรับรองครั้งแรกครั้งเดียว)',
                  'ເປີດກ້ອງສະແກນສົດເທິງ iPhone/Android ໄດ້ທັນທີ',
                  'Enables live continuous camera scanning on iOS/Android over store Wi-Fi.'
                )}
              </p>
            </div>
            <input
              type="checkbox"
              disabled={!canManageConfig || busyAction === 'config'}
              checked={state.config.useHttps}
              onChange={(e) => void handleToggleConfig({ useHttps: e.target.checked })}
              className="mt-0.5 h-4 w-4 accent-primary"
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-lg border border-hairline bg-surface-1 p-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Globe className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>{pick('Auto-Fill ออนไลน์ (Open Food Facts)', 'Auto-Fill ອອນໄລນ໌ (Open Food Facts)', 'Online Auto-Fill (Open Food Facts)')}</span>
              </div>
              <p className="text-[11px] text-ink-muted leading-snug">
                {pick(
                  'Opt-In ฟรี: ดึงชื่อสินค้าอัตโนมัติเมื่อร้านต่อเน็ตและไม่เจอบาร์โค้ดในเครื่อง',
                  'Opt-In ຟຣີ: ດຶງຊື່ສິນຄ້າອັດຕະໂນມັດເມື່ອມີເນັດ',
                  'Opt-in free lookup for product names when barcode is not found locally.'
                )}
              </p>
            </div>
            <input
              type="checkbox"
              disabled={!canManageConfig || busyAction === 'config'}
              checked={state.config.enableOnlineOpenFoodFactsLookup}
              onChange={(e) =>
                void handleToggleConfig({ enableOnlineOpenFoodFactsLookup: e.target.checked })
              }
              className="mt-0.5 h-4 w-4 accent-primary"
            />
          </label>

          <div className="flex items-center justify-between gap-3 rounded-lg border border-hairline bg-surface-1 p-3">
            <div className="space-y-0.5 min-w-0">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Sparkles className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>{pick('ฐานข้อมูลบาร์โค้ดออฟไลน์ (CSV)', 'ຖານຂໍ້ມູນບາໂຄດອອບໄລນ໌ (CSV)', 'Offline Master CSV')}</span>
              </div>
              <p className="text-[11px] text-ink-muted tabular-nums-google">
                {pick(
                  `พร้อมใช้งาน ${state.masterDictionaryCount.toLocaleString()} รายการ`,
                  `ພ້ອມໃຊ້ງານ ${state.masterDictionaryCount.toLocaleString()} ລາຍການ`,
                  `${state.masterDictionaryCount.toLocaleString()} barcode(s) loaded`
                )}
              </p>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <input
                ref={csvFileInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleCsvUpload(f);
                  e.target.value = '';
                }}
              />
              <button
                type="button"
                disabled={busyAction === 'csv'}
                onClick={() => csvFileInputRef.current?.click()}
                className="inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-canvas px-3 text-[11px] font-semibold text-primary hover:border-primary"
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('นำเข้า CSV', 'ນຳເຂົ້າ CSV', 'Import CSV')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Active QR Pairing & Connected Phones */}
        {state.status.running && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-2 border-t border-hairline">
            <div className="lg:col-span-5 flex items-center gap-4 rounded-xl border border-primary/25 bg-primary-soft/35 p-4">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={pick('QR สำหรับจับคู่มือถือพนักงาน', 'QR ຈັບຄູ່ມືຖືພະນັກງານ', 'Staff phone pairing QR code')}
                  className="h-28 w-28 shrink-0 rounded-lg border border-hairline bg-white p-1.5"
                />
              ) : (
                <div className="flex h-28 w-28 shrink-0 items-center justify-center rounded-lg border border-hairline bg-white">
                  <QrCode className="h-8 w-8 text-ink-muted" aria-hidden="true" />
                </div>
              )}
              <div className="min-w-0 space-y-1.5 text-xs">
                <div className="font-semibold text-primary-dark">
                  {pick('สแกน QR นี้ด้วยมือถือพนักงาน (เชื่อม Wi-Fi ร้านเดียวกัน)', 'ສະແກນ QR ນີ້ດ້ວຍມືຖືພະນັກງານ', 'Scan with Staff Phone (Same Store Wi-Fi)')}
                </div>
                <div className="font-mono text-base font-bold tracking-widest text-ink">
                  {state.status.pairingCode}
                </div>
                <div className="truncate font-mono text-[11px] text-ink-muted">
                  {state.status.pairingQrUrl}
                </div>
                {canManageConfig && (
                  <button
                    type="button"
                    disabled={busyAction === 'rotate'}
                    onClick={() => void handleRotatePairing()}
                    className="inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-canvas px-2.5 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary"
                  >
                    <RefreshCw className="h-3 w-3" aria-hidden="true" />
                    <span>{pick('เปลี่ยนรหัส QR ใหม่', 'ປ່ຽນລະຫັດ QR ໃໝ່', 'Rotate QR')}</span>
                  </button>
                )}
              </div>
            </div>

            <div className="lg:col-span-7 rounded-xl border border-hairline bg-surface-1/60 p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                  <ShieldCheck className="h-4 w-4 text-primary" aria-hidden="true" />
                  <span>
                    {pick('มือถือพนักงานที่จับคู่แล้ว', 'ມືຖືພະນັກງານທີ່ຈັບຄູ່ແລ້ວ', 'Paired Staff Phones')} ({activeDevices.length})
                  </span>
                </div>
                {state.status.lastError && (
                  <span className="text-[11px] text-danger">{state.status.lastError}</span>
                )}
              </div>
              {activeDevices.length === 0 ? (
                <p className="text-xs text-ink-muted py-2">
                  {pick(
                    'ยังไม่มีมือถือเชื่อมต่อ — ให้พนักงานเปิดกล้องสแกน QR ด้านซ้ายได้เลย',
                    'ຍັງບໍ່ມີມືຖືເຊື່ອມຕໍ່ — ໃຫ້ພະນັກງານສະແກນ QR ດ້ານຊ້າຍ',
                    'No paired staff phones yet — scan the QR code on the left to connect.'
                  )}
                </p>
              ) : (
                <ul className="divide-y divide-hairline max-h-36 overflow-y-auto">
                  {activeDevices.map((dev) => (
                    <li key={dev.deviceId} className="py-2 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-semibold text-ink">{dev.deviceName}</span>{' '}
                        <span className="text-ink-muted tabular-nums-google">
                          · {pick('ส่งแล้ว', 'ສົ່ງແລ້ວ', 'Submitted')} {dev.draftsSubmittedCount}
                        </span>
                      </div>
                      {canManageConfig && (
                        <button
                          type="button"
                          disabled={busyAction === `revoke-${dev.deviceId}`}
                          onClick={() => void handleRevokeDevice(dev.deviceId)}
                          className="inline-flex h-7 items-center gap-1 rounded-full border border-danger/40 bg-canvas px-2.5 text-[11px] font-medium text-danger hover:bg-danger-soft"
                        >
                          <Unlink className="h-3 w-3" aria-hidden="true" />
                          <span>{pick('ยกเลิกสิทธิ์', 'ຍົກເລີກສິດ', 'Revoke')}</span>
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </section>

      {/* =================================================================== */}
      {/* 2. DRAFT APPROVAL QUEUE                                             */}
      {/* =================================================================== */}
      <section className="rounded-xl border border-hairline bg-canvas overflow-hidden">
        <div className="border-b border-hairline px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {(
              [
                ['PENDING', `${pick('รออนุมัติ', 'ລໍຖ້າອະນຸມັດ', 'Pending')} (${state.pendingCount})`],
                ['APPROVED', pick('อนุมัติแล้ว', 'ອະນຸມັດແລ້ວ', 'Approved')],
                ['REJECTED', pick('ปฏิเสธแล้ว', 'ປະຕິເສດແລ້ວ', 'Rejected')],
                ['ALL', pick('ทั้งหมด', 'ທັງໝົດ', 'All')],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setStatusFilter(key)}
                className={`h-8 rounded-full px-3.5 text-xs font-semibold transition-colors ${
                  statusFilter === key
                    ? 'bg-primary-soft text-primary-dark'
                    : 'text-ink-muted hover:bg-surface-1 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadScannerState()}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3 text-xs font-medium text-ink-soft hover:border-primary hover:text-primary"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{pick('รีเฟรช', 'ໂຫຼດໃໝ່', 'Refresh')}</span>
            </button>
            {state.pendingCount > 0 && (
              <button
                type="button"
                disabled={busyAction === 'approve-all'}
                onClick={() => void handleApproveAll()}
                className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-55"
              >
                {busyAction === 'approve-all' ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                ) : (
                  <CheckCheck className="h-4 w-4" aria-hidden="true" />
                )}
                <span>
                  {pick(
                    `อนุมัติทั้งหมด (${state.pendingCount})`,
                    `ອະນຸມັດທັງໝົດ (${state.pendingCount})`,
                    `Approve All (${state.pendingCount})`
                  )}
                </span>
              </button>
            )}
          </div>
        </div>

        {filteredDrafts.length === 0 ? (
          <div className="p-10 text-center space-y-1.5">
            <div className="text-sm font-semibold text-ink">
              {pick('ไม่มีรายการร่างในหมวดนี้', 'ບໍ່ມີລາຍການຮ່າງໃນໝວດນີ້', 'No product drafts in this view')}
            </div>
            <p className="text-xs text-ink-muted">
              {pick(
                'เมื่อพนักงานสแกนบาร์โค้ดและส่งข้อมูลสินค้าจากมือถือ รายการจะเข้ามาแสดงที่นี่เพื่อให้คุณตรวจทานและกดอนุมัติเข้าคลัง',
                'ເມື່ອພະນັກງານສະແກນບາໂຄດ ແລະ ສົ່ງຂໍ້ມູນສິນຄ້າຈາກມືຖື ລາຍການຈະປາກົດທີ່ນີ້',
                'Product drafts submitted from staff phones will appear here for review and one-click approval.'
              )}
            </p>
          </div>
        ) : (
          <div className="divide-y divide-hairline">
            {filteredDrafts.map((draft) => {
              const edit = getEditBuffer(draft);
              const isPending = draft.status === 'PENDING';
              const isApproving = busyAction === `approve-${draft.draftId}`;
              return (
                <div key={draft.draftId} className="p-5 flex flex-col lg:flex-row gap-4">
                  {/* Product Photo Thumbnail */}
                  <div className="w-24 h-24 shrink-0 rounded-xl border border-hairline bg-surface-1 overflow-hidden flex items-center justify-center">
                    {draft.imageDataUrl || draft.approvedImageUrl ? (
                      <img
                        src={draft.imageDataUrl || draft.approvedImageUrl || ''}
                        alt={draft.itemName}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <Smartphone className="h-6 w-6 text-ink-muted" aria-hidden="true" />
                    )}
                  </div>

                  {/* Draft Details / Inline Editable Fields */}
                  <div className="flex-1 min-w-0 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            draft.mode === 'UPDATE'
                              ? 'bg-primary-soft text-primary-dark'
                              : 'bg-success-soft text-success'
                          }`}
                        >
                          {draft.mode === 'UPDATE'
                            ? pick('อัปเดต/รับเพิ่ม', 'ອັບເດດ/ຮັບເພີ່ມ', 'Update / Restock')
                            : pick('สินค้าใหม่', 'ສິນຄ້າໃໝ່', 'New Product')}
                        </span>
                        <code className="rounded bg-surface-1 border border-hairline px-2 py-0.5 text-xs text-ink">
                          {draft.barcode}
                        </code>
                        {draft.lookupSource !== 'MANUAL' && (
                          <span className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] font-medium text-ink-soft">
                            {draft.lookupSource === 'OPEN_FOOD_FACTS'
                              ? 'Auto-Fill Online'
                              : draft.lookupSource === 'OFFLINE_MASTER'
                                ? 'Auto-Fill CSV'
                                : 'Store Match'}
                          </span>
                        )}
                      </div>
                      <span className="text-[11px] text-ink-muted">
                        {draft.submittedByStaffName} · {new Date(draft.createdAtIso).toLocaleString()}
                      </span>
                    </div>

                    {isPending ? (
                      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
                        <label className="lg:col-span-2 space-y-1">
                          <span className="text-ink-muted">{pick('ชื่อสินค้า', 'ຊື່ສິນຄ້າ', 'Product Name')}</span>
                          <input
                            type="text"
                            value={edit.itemName}
                            onChange={(e) => patchEditBuffer(draft, { itemName: e.target.value })}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs font-medium text-ink"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-ink-muted">{pick('หมวดหมู่', 'ໝວດໝູ່', 'Category')}</span>
                          <select
                            value={edit.categoryId}
                            onChange={(e) => patchEditBuffer(draft, { categoryId: e.target.value })}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2 text-xs text-ink"
                          >
                            {bootstrap.categories.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
                              </option>
                            ))}
                          </select>
                        </label>
                        <label className="space-y-1">
                          <span className="text-ink-muted">{pick('ราคาขาย', 'ລາຄາຂາຍ', 'Price')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={edit.priceInput}
                            onChange={(e) => patchEditBuffer(draft, { priceInput: e.target.value })}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-ink-muted">{pick('ราคาทุน', 'ລາຄາທຶນ', 'Cost')}</span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={edit.costInput}
                            onChange={(e) => patchEditBuffer(draft, { costInput: e.target.value })}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink"
                          />
                        </label>
                        <label className="space-y-1">
                          <span className="text-ink-muted">
                            {pick('รับเข้า', 'ຮັບເຂົ້າ', 'Receive')} ({edit.unitName})
                          </span>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={edit.qtyInput}
                            onChange={(e) => patchEditBuffer(draft, { qtyInput: e.target.value })}
                            className="h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink"
                          />
                        </label>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink">
                        <span className="font-semibold">{draft.itemName}</span>
                        <span className="text-xs text-ink-muted tabular-nums-google">
                          {money(draft.priceSatang)} · +{formatMilliUnitsToQtyString(draft.receiveQtyMilli)} {draft.unitName}
                        </span>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                            draft.status === 'APPROVED'
                              ? 'bg-success-soft text-success'
                              : 'bg-danger-soft text-danger'
                          }`}
                        >
                          {draft.status === 'APPROVED'
                            ? pick('อนุมัติแล้ว', 'ອະນຸມັດແລ້ວ', 'Approved')
                            : pick('ปฏิเสธแล้ว', 'ປະຕິເສດແລ້ວ', 'Rejected')}
                        </span>
                        {draft.rejectionReason && (
                          <span className="text-xs text-danger">({draft.rejectionReason})</span>
                        )}
                      </div>
                    )}

                    {/* Action Bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                      <div className="text-xs text-ink-muted">
                        {draft.notes ? `${pick('หมายเหตุ:', 'ໝາຍເຫດ:', 'Notes:')} ${draft.notes}` : ''}
                      </div>

                      {isPending ? (
                        rejectingId === draft.draftId ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder={pick('ระบุเหตุผลส่งกลับ (ไม่บังคับ)', 'ເຫດຜົນສົ່ງກັບ', 'Optional reason...')}
                              className="h-8 rounded-lg border border-hairline px-2.5 text-xs"
                            />
                            <button
                              type="button"
                              onClick={() => void handleReject(draft.draftId)}
                              className="inline-flex h-8 items-center gap-1 rounded-full bg-danger px-3 text-xs font-semibold text-white"
                            >
                              {pick('ยืนยันปฏิเสธ', 'ຢືນຢັນປະຕິເສດ', 'Confirm Reject')}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(null);
                                setRejectReason('');
                              }}
                              className="inline-flex h-8 items-center rounded-full border border-hairline px-3 text-xs text-ink-muted"
                            >
                              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setRejectingId(draft.draftId)}
                              className="inline-flex h-9 items-center gap-1 rounded-full border border-danger/40 bg-canvas px-3.5 text-xs font-semibold text-danger hover:bg-danger-soft"
                            >
                              <X className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{pick('ปฏิเสธ', 'ປະຕິເສດ', 'Reject')}</span>
                            </button>
                            <button
                              type="button"
                              disabled={isApproving}
                              onClick={() => void handleApproveOne(draft)}
                              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-55"
                            >
                              {isApproving ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                              ) : (
                                <Check className="h-3.5 w-3.5" aria-hidden="true" />
                              )}
                              <span>{pick('อนุมัติเข้าคลัง', 'ອະນຸມັດເຂົ້າສາງ', 'Approve & Save')}</span>
                            </button>
                          </div>
                        )
                      ) : (
                        <button
                          type="button"
                          onClick={() => void handleDeleteDraft(draft.draftId)}
                          className="inline-flex h-8 items-center gap-1 rounded-full border border-hairline px-3 text-xs text-ink-muted hover:border-danger hover:text-danger"
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>{pick('ลบประวัติ', 'ລຶບປະຫວັດ', 'Remove')}</span>
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};
