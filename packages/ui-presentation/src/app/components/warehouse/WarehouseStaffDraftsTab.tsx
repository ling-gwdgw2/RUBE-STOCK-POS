import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  AlertTriangle,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Copy,
  FileUp,
  Globe,
  Info,
  Loader2,
  Lock,
  Network,
  QrCode,
  RefreshCw,
  Search,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Trash2,
  Unlink,
  Wifi,
  X,
  ZoomIn,
} from 'lucide-react';
import { formatMicroUnitCostForInput } from '../../../../../shared-contracts/src/currency.ts';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
} from '../../../../../shared-contracts/src/fixed-point.ts';
import { posTransport, resolveBackendAssetUrl } from '../../api/pos-transport.ts';
import { useI18n } from '../../i18n/index.tsx';
import type {
  BootstrapPayload,
  StaffProductDraftDto,
  StaffScannerStatePayloadDto,
  StaffUserDto,
} from '../../types.ts';
import {
  getCategoriesForProfile,
  getDefaultCategoryForProfile,
} from '../../utils/profile-domain.ts';
import {
  ConfirmDialog,
  handleTabListKeyDown,
  ModalDialog,
  UI_INTERACTION,
} from '../ui/UiPrimitives.tsx';

interface WarehouseStaffDraftsTabProps {
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  onPendingCountChange?: ((count: number) => void) | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

interface DraftEditBuffer {
  itemName: string;
  sku: string;
  categoryId: string;
  unitName: string;
  priceInput: string;
  costInput: string;
  qtyInput: string;
  notes: string;
}

type StatusFilterKey = 'PENDING' | 'APPROVED' | 'REJECTED' | 'ALL';
const STATUS_FILTER_KEYS: readonly StatusFilterKey[] = ['PENDING', 'APPROVED', 'REJECTED', 'ALL'];

type PendingConfirmAction =
  | { kind: 'APPROVE_ALL' }
  | { kind: 'DELETE_DRAFT'; draftId: string; itemName: string }
  | { kind: 'REVOKE_DEVICE'; deviceId: string; deviceName: string }
  | { kind: 'ROTATE_QR' }
  | { kind: 'CLEAR_CSV' }
  | { kind: 'STOP_SERVER' };

function resolveDraftThumbSrc(draft: StaffProductDraftDto): string | null {
  const raw = draft.draftImageUrl || draft.imageDataUrl || draft.approvedImageUrl || null;
  if (!raw) return null;
  if (raw.startsWith('data:')) return raw;
  return resolveBackendAssetUrl(raw);
}

export const WarehouseStaffDraftsTab: React.FC<WarehouseStaffDraftsTabProps> = ({
  bootstrap,
  currentUser,
  onPendingCountChange,
  onRefreshState,
  onToast,
}) => {
  const uid = useId();
  const { currencyCode, dateTime, money, moneyInput, parseMoney, pick } = useI18n();
  const canManageConfig = currentUser.role === 'OWNER' || currentUser.role === 'MANAGER';

  const [state, setState] = useState<StaffScannerStatePayloadDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<StatusFilterKey>('PENDING');
  const [searchQuery, setSearchQuery] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [editsByDraftId, setEditsByDraftId] = useState<Record<string, DraftEditBuffer>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [confirmAction, setConfirmAction] = useState<PendingConfirmAction | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string; subtitle: string } | null>(
    null
  );

  // Advanced network panel state
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [netPortInput, setNetPortInput] = useState('4175');
  const [netHostInput, setNetHostInput] = useState('');
  const [netOutletInput, setNetOutletInput] = useState('OUTLET-HQ');

  const csvFileInputRef = useRef<HTMLInputElement | null>(null);
  const stateSeqRef = useRef<number>(0);
  const busyActionRef = useRef<string | null>(null);
  busyActionRef.current = busyAction;
  const networkFieldsDirtyRef = useRef<boolean>(false);

  const profileCategories = useMemo(
    () => getCategoriesForProfile(bootstrap.categories, bootstrap.profile, 'WAREHOUSE'),
    [bootstrap.categories, bootstrap.profile]
  );

  const buildDefaultEditBuffer = useCallback(
    (draft: StaffProductDraftDto): DraftEditBuffer => ({
      itemName: draft.itemName,
      sku: draft.sku,
      categoryId:
        draft.categoryId ??
        getDefaultCategoryForProfile(bootstrap.categories, bootstrap.profile)?.id ??
        bootstrap.categories[0]?.id ??
        '',
      unitName: draft.unitName,
      priceInput: moneyInput(draft.priceSatang),
      costInput: formatMicroUnitCostForInput(draft.costMicroBaht, currencyCode),
      qtyInput: formatMilliUnitsToQtyString(draft.receiveQtyMilli),
      notes: draft.notes,
    }),
    [bootstrap.categories, bootstrap.profile, currencyCode, moneyInput]
  );

  const applyLatestState = useCallback(
    (next: StaffScannerStatePayloadDto) => {
      setState(next);
      onPendingCountChange?.(next.pendingCount);

      // Sync network form defaults only when user is not actively editing them
      if (!networkFieldsDirtyRef.current) {
        setNetPortInput(String(next.config.port));
        setNetHostInput(next.config.customHostOverride);
        setNetOutletInput(next.config.defaultOutletId || 'OUTLET-HQ');
      }

      // Prune stale edit buffers for drafts that are no longer PENDING
      const pendingIds = new Set(
        next.drafts.filter((d) => d.status === 'PENDING').map((d) => d.draftId)
      );
      setEditsByDraftId((prev) => {
        let changed = false;
        const cleaned: Record<string, DraftEditBuffer> = {};
        for (const [k, v] of Object.entries(prev)) {
          if (pendingIds.has(k)) {
            cleaned[k] = v;
          } else {
            changed = true;
          }
        }
        return changed ? cleaned : prev;
      });
    },
    [onPendingCountChange]
  );

  const loadScannerState = useCallback(
    async (silent = false) => {
      const reqSeq = ++stateSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const next = await posTransport.getStaffScannerState();
        if (reqSeq !== stateSeqRef.current) return;
        applyLatestState(next);
      } catch (err) {
        if (reqSeq !== stateSeqRef.current) return;
        if (!silent) {
          onToast(err instanceof Error ? err.message : String(err), 'error');
        }
      } finally {
        if (!silent && reqSeq === stateSeqRef.current) setLoading(false);
      }
    },
    [applyLatestState, onToast]
  );

  useEffect(() => {
    void loadScannerState(false);
    const timer = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (busyActionRef.current !== null) return;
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
    return editsByDraftId[draft.draftId] ?? buildDefaultEditBuffer(draft);
  };

  const patchEditBuffer = (draft: StaffProductDraftDto, patch: Partial<DraftEditBuffer>) => {
    setEditsByDraftId((prev) => ({
      ...prev,
      [draft.draftId]: {
        ...(prev[draft.draftId] ?? buildDefaultEditBuffer(draft)),
        ...patch,
      },
    }));
  };

  const handleToggleConfig = async (
    patch: Parameters<typeof posTransport.updateStaffScannerConfig>[0]
  ) => {
    if (!canManageConfig) return;
    setBusyAction('config');
    const reqSeq = ++stateSeqRef.current;
    try {
      const next = await posTransport.updateStaffScannerConfig(patch);
      if (reqSeq === stateSeqRef.current) {
        networkFieldsDirtyRef.current = false;
        applyLatestState(next);
      }
      await onRefreshState();
      if (next.status.lastError || (next.config.enabled && !next.status.running)) {
        onToast(
          next.status.lastError ||
            pick(
              'ไม่สามารถเปิดเซิร์ฟเวอร์มือถือพนักงานได้ กรุณาตรวจสอบพอร์ตหรือไฟร์วอลล์',
              'ບໍ່ສາມາດເປີດເຊີບເວີມືຖືພະນັກງານໄດ້ ກະລຸນາກວດສອບພອດ',
              'Failed to start Staff Scanner server — check port availability'
            ),
          'error'
        );
      } else {
        onToast(
          pick(
            'อัปเดตการตั้งค่าเซิร์ฟเวอร์มือถือพนักงานแล้ว',
            'ອັບເດດການຕັ້ງຄ່າມືຖືພະນັກງານແລ້ວ',
            'Staff mobile scanner settings updated'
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

  const handleSaveNetworkConfig = async () => {
    const parsedPort = Number.parseInt(netPortInput.trim(), 10);
    if (
      !Number.isInteger(parsedPort) ||
      parsedPort < 1024 ||
      parsedPort > 65535 ||
      parsedPort === 4173 ||
      parsedPort === 4174
    ) {
      onToast(
        pick(
          'พอร์ตต้องเป็นตัวเลข 1024–65535 และต้องไม่ซ้ำกับ 4173 หรือ 4174',
          'ພອດຕ້ອງເປັນຕົວເລກ 1024–65535 ແລະ ບໍ່ຊ້ຳກັບ 4173 ຫຼື 4174',
          'Port must be 1024–65535 and cannot be 4173 or 4174'
        ),
        'error'
      );
      return;
    }
    await handleToggleConfig({
      port: parsedPort,
      customHostOverride: netHostInput.trim(),
      defaultOutletId: netOutletInput || 'OUTLET-HQ',
    });
  };

  const handleRotatePairing = async () => {
    if (!canManageConfig) return;
    setBusyAction('rotate');
    const reqSeq = ++stateSeqRef.current;
    try {
      const next = await posTransport.rotateStaffPairingCode();
      if (reqSeq === stateSeqRef.current) applyLatestState(next);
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
    const reqSeq = ++stateSeqRef.current;
    try {
      const next = await posTransport.revokeStaffDevice(deviceId);
      if (reqSeq === stateSeqRef.current) applyLatestState(next);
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
    const reqSeq = ++stateSeqRef.current;
    try {
      const csvText = await file.text();
      const res = await posTransport.importStaffMasterCatalogCsv(csvText);
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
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

  const handleClearMasterCsv = async () => {
    if (!canManageConfig) return;
    setBusyAction('clear-csv');
    const reqSeq = ++stateSeqRef.current;
    try {
      const res = await posTransport.clearStaffMasterCatalog();
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
      onToast(
        pick(
          'ล้างฐานข้อมูลบาร์โค้ดออฟไลน์ (CSV) เรียบร้อยแล้ว',
          'ລ້າງຖານຂໍ້ມູນບາໂຄດອອບໄລນ໌ (CSV) ແລ້ວ',
          'Cleared offline master barcode dictionary'
        ),
        'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const parseAndValidateDraftEdit = (
    draft: StaffProductDraftDto,
    edit: DraftEditBuffer
  ): {
    itemName: string;
    sku?: string;
    categoryId: string | null;
    categoryName: string;
    unitName: string;
    priceSatang: number;
    costMicroBaht: number;
    receiveQtyMilli: number;
    notes: string;
  } | null => {
    const cleanName = edit.itemName.trim();
    if (!cleanName) {
      onToast(
        pick('กรุณากรอกชื่อสินค้าก่อนอนุมัติ', 'ກະລຸນາປ້ອນຊື່ສິນຄ້າກ່ອນອະນຸມັດ', 'Product name is required'),
        'error'
      );
      return null;
    }
    const cleanUnit = edit.unitName.trim();
    if (!cleanUnit) {
      onToast(
        pick('กรุณาระบุหน่วยนับสินค้า', 'ກະລຸນາລະບຸໜ່ວຍນັບສິນຄ້າ', 'Unit name is required'),
        'error'
      );
      return null;
    }
    let priceSatang = 0;
    let costMicroBaht = 0;
    let receiveQtyMilli = 0;
    try {
      priceSatang = parseMoney(edit.priceInput.replace(/,/g, ''));
      costMicroBaht = parseDecimalStringToScaledInt(edit.costInput.replace(/,/g, ''), 6);
      receiveQtyMilli = parseDecimalStringToScaledInt(edit.qtyInput.replace(/,/g, ''), 3);
    } catch {
      onToast(
        pick(
          `รูปแบบตัวเลขราคา/จำนวนของ "${cleanName}" ไม่ถูกต้อง`,
          `ຮູບແບບຕົວເລກລາຄາ/ຈຳນວນຂອງ "${cleanName}" ບໍ່ຖືກຕ້ອງ`,
          `Invalid numeric price or quantity for "${cleanName}"`
        ),
        'error'
      );
      return null;
    }
    if (priceSatang <= 0) {
      onToast(
        pick(
          `ราคาขายของ "${cleanName}" ต้องมากกว่า 0`,
          `ລາຄາຂາຍຂອງ "${cleanName}" ຕ້ອງຫຼາຍກວ່າ 0`,
          `Selling price for "${cleanName}" must be greater than 0`
        ),
        'error'
      );
      return null;
    }
    if (costMicroBaht < 0) {
      onToast(
        pick(
          `ราคาทุนของ "${cleanName}" ต้องไม่ติดลบ`,
          `ລາຄາທຶນຂອງ "${cleanName}" ຕ້ອງບໍ່ຕິດລົບ`,
          `Unit cost for "${cleanName}" cannot be negative`
        ),
        'error'
      );
      return null;
    }
    if (draft.mode === 'CREATE' ? receiveQtyMilli <= 0 : receiveQtyMilli < 0) {
      onToast(
        draft.mode === 'CREATE'
          ? pick(
              `จำนวนรับเข้าของสินค้าใหม่ "${cleanName}" ต้องมากกว่า 0`,
              `ຈຳນວນຮັບເຂົ້າຂອງສິນຄ້າໃໝ່ "${cleanName}" ຕ້ອງຫຼາຍກວ່າ 0`,
              `Opening receive qty for "${cleanName}" must be greater than 0`
            )
          : pick(
              `จำนวนรับเข้าของ "${cleanName}" ต้องไม่ติดลบ`,
              `ຈຳນວນຮັບເຂົ້າຂອງ "${cleanName}" ຕ້ອງບໍ່ຕິດລົບ`,
              `Receive qty for "${cleanName}" cannot be negative`
            ),
        'error'
      );
      return null;
    }

    const catName =
      bootstrap.categories.find((c) => c.id === edit.categoryId)?.name ?? draft.categoryName;
    const cleanSku = edit.sku.trim();
    return {
      itemName: cleanName,
      ...(draft.mode === 'CREATE' && cleanSku ? { sku: cleanSku } : {}),
      categoryId: edit.categoryId || null,
      categoryName: catName,
      unitName: cleanUnit,
      priceSatang,
      costMicroBaht,
      receiveQtyMilli,
      notes: edit.notes.trim(),
    };
  };

  const handleApproveOne = async (draft: StaffProductDraftDto) => {
    const edit = getEditBuffer(draft);
    const parsed = parseAndValidateDraftEdit(draft, edit);
    if (!parsed) return;

    setBusyAction(`approve-${draft.draftId}`);
    const reqSeq = ++stateSeqRef.current;
    try {
      const res = await posTransport.approveStaffDraft({
        draftId: draft.draftId,
        overrides: parsed,
      });
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
      await onRefreshState();
      if (res.imageSaveWarning) {
        onToast(
          pick(
            `อนุมัติ "${parsed.itemName}" เข้าคลังแล้ว แต่บันทึกรูปภาพไม่สำเร็จ (${res.imageSaveWarning})`,
            `ອະນຸມັດ "${parsed.itemName}" ເຂົ້າສາງແລ້ວ ແຕ່ບັນທຶກຮູບພາບບໍ່ສຳເລັດ (${res.imageSaveWarning})`,
            `Approved "${parsed.itemName}", but saving product image failed (${res.imageSaveWarning})`
          ),
          'warn'
        );
      } else {
        onToast(
          pick(
            `อนุมัติ "${parsed.itemName}" เข้าคลังสินค้าเรียบร้อยแล้ว`,
            `ອະນຸມັດ "${parsed.itemName}" ເຂົ້າສາງສິນຄ້າສຳເລັດແລ້ວ`,
            `Approved "${parsed.itemName}" into live inventory`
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
    const overridesByDraftId: NonNullable<Parameters<typeof posTransport.approveAllStaffDrafts>[0]> =
      {};
    const pendingDrafts = state?.drafts.filter((d) => d.status === 'PENDING') ?? [];
    for (const draft of pendingDrafts) {
      const edit = editsByDraftId[draft.draftId];
      if (!edit) continue;
      const parsed = parseAndValidateDraftEdit(draft, edit);
      if (!parsed) return;
      overridesByDraftId[draft.draftId] = parsed;
    }

    setBusyAction('approve-all');
    const reqSeq = ++stateSeqRef.current;
    try {
      const res = await posTransport.approveAllStaffDrafts(
        Object.keys(overridesByDraftId).length > 0 ? overridesByDraftId : undefined
      );
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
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
    const reqSeq = ++stateSeqRef.current;
    try {
      const res = await posTransport.rejectStaffDraft({ draftId, reason: rejectReason });
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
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
    const reqSeq = ++stateSeqRef.current;
    try {
      const res = await posTransport.deleteStaffDraft(draftId);
      if (reqSeq === stateSeqRef.current) applyLatestState(res);
      await onRefreshState();
      onToast(
        pick('ลบประวัติรายการร่างแล้ว', 'ລຶບປະຫວັດລາຍການຮ່າງແລ້ວ', 'Removed draft history entry'),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopyPairingUrl = async (urlText: string) => {
    try {
      await navigator.clipboard.writeText(urlText);
      onToast(
        pick('คัดลอกลิงก์เชื่อมต่อแล้ว', 'ຄັດລອກລິ້ງເຊື່ອມຕໍ່ແລ້ວ', 'Copied pairing URL to clipboard'),
        'success'
      );
    } catch {
      onToast(
        pick('ไม่สามารถคัดลอกอัตโนมัติได้ กรุณาคัดลอกจากช่อง URL', 'ບໍ່ສາມາດຄັດລອກອັດຕະໂນມັດໄດ້', 'Clipboard unavailable'),
        'warn'
      );
    }
  };

  const handleConfirmDialogAccept = () => {
    const action = confirmAction;
    setConfirmAction(null);
    if (!action) return;
    if (action.kind === 'APPROVE_ALL') void handleApproveAll();
    else if (action.kind === 'DELETE_DRAFT') void handleDeleteDraft(action.draftId);
    else if (action.kind === 'REVOKE_DEVICE') void handleRevokeDevice(action.deviceId);
    else if (action.kind === 'ROTATE_QR') void handleRotatePairing();
    else if (action.kind === 'CLEAR_CSV') void handleClearMasterCsv();
    else if (action.kind === 'STOP_SERVER') void handleToggleConfig({ enabled: false });
  };

  const filteredDrafts = useMemo(() => {
    if (!state) return [];
    const q = searchQuery.trim().toLowerCase();
    return state.drafts.filter((d) => {
      if (statusFilter !== 'ALL' && d.status !== statusFilter) return false;
      if (!q) return true;
      return (
        d.barcode.toLowerCase().includes(q) ||
        d.sku.toLowerCase().includes(q) ||
        d.itemName.toLowerCase().includes(q) ||
        d.submittedByStaffName.toLowerCase().includes(q) ||
        d.notes.toLowerCase().includes(q)
      );
    });
  }, [searchQuery, state, statusFilter]);

  const anyBusy = busyAction !== null;

  if (loading || !state) {
    return (
      <div className="rounded-xl border border-hairline bg-canvas p-8 text-center text-sm text-ink-muted">
        <Loader2 className="mx-auto h-5 w-5 animate-spin text-primary mb-2" aria-hidden="true" />
        {pick('กำลังโหลดข้อมูลมือถือพนักงานและรายการร่าง...', 'ກຳລັງໂຫຼດຂໍ້ມູນມືຖືພະນັກງານ...', 'Loading staff mobile scanner queue...')}
      </div>
    );
  }

  const activeDevices = state.devices.filter((d) => !d.revoked);

  const confirmCopy = (() => {
    if (!confirmAction) return { title: '', description: '', confirmLabel: '', tone: 'primary' as const };
    switch (confirmAction.kind) {
      case 'APPROVE_ALL':
        return {
          title: pick(
            `ยืนยันอนุมัติรายการร่างทั้งหมด ${state.pendingCount} รายการ?`,
            `ຢືນຢັນອະນຸມັດລາຍການຮ່າງທັງໝົດ ${state.pendingCount} ລາຍການ?`,
            `Approve all ${state.pendingCount} pending drafts?`
          ),
          description: pick(
            'ระบบจะสร้าง/อัปเดตสินค้า ปรับต้นทุนเฉลี่ย (MAC) และบันทึกรับสต็อกเข้าคลังจริงทันทีทุกรายการ',
            'ລະບົບຈະສ້າງ/ອັບເດດສິນຄ້າ ປັບຕົ້ນທຶນສະເລ່ຍ (MAC) ແລະ ບັນທຶກຮັບສະຕັອກເຂົ້າສາງທັນທີ',
            'This will create/update catalog items, recalculate moving average cost (MAC), and post stock receipts to the live ledger.'
          ),
          confirmLabel: pick('อนุมัติทั้งหมดเข้าคลัง', 'ອະນຸມັດທັງໝົດເຂົ້າສາງ', 'Approve All'),
          tone: 'primary' as const,
        };
      case 'DELETE_DRAFT':
        return {
          title: pick(
            `ลบประวัติรายการ "${confirmAction.itemName}"?`,
            `ລຶບປະຫວັດລາຍການ "${confirmAction.itemName}"?`,
            `Remove draft history "${confirmAction.itemName}"?`
          ),
          description: pick(
            'การลบประวัติรายการร่างไม่มีผลต่อสินค้าหรือสต็อกที่อนุมัติเข้าคลังไปแล้ว',
            'ການລຶບປະຫວັດລາຍການຮ່າງບໍ່ມີຜົນຕໍ່ສິນຄ້າ ຫຼື ສະຕັອກທີ່ອະນຸມັດແລ້ວ',
            'Removing this history entry does not affect any catalog items or stock already committed.'
          ),
          confirmLabel: pick('ยืนยันลบประวัติ', 'ຢືນຢັນລຶບປະຫວັດ', 'Remove'),
          tone: 'danger' as const,
        };
      case 'REVOKE_DEVICE':
        return {
          title: pick(
            `ยกเลิกสิทธิ์มือถือ "${confirmAction.deviceName}"?`,
            `ຍົກເລີກສິດມືຖື "${confirmAction.deviceName}"?`,
            `Revoke access for "${confirmAction.deviceName}"?`
          ),
          description: pick(
            'มือถือเครื่องนี้จะถูกตัดการเชื่อมต่อทันทีและต้องสแกน QR ใหม่หากต้องการใช้งานอีกครั้ง',
            'ມືຖືເຄື່ອງນີ້ຈະຖືກຕັດການເຊື່ອມຕໍ່ທັນທີ ແລະ ຕ້ອງສະແກນ QR ໃໝ່ເພື່ອໃຊ້ງານອີກຄັ້ງ',
            'This phone will be disconnected immediately and must scan a fresh QR code to pair again.'
          ),
          confirmLabel: pick('ยกเลิกสิทธิ์', 'ຍົກເລີກສິດ', 'Revoke Phone'),
          tone: 'danger' as const,
        };
      case 'ROTATE_QR':
        return {
          title: pick('เปลี่ยนรหัสจับคู่ QR ใหม่?', 'ປ່ຽນລະຫັດຈັບຄູ່ QR ໃໝ່?', 'Rotate Pairing QR Code?'),
          description: pick(
            'รหัส QR เดิมจะหมดอายุทันที (มือถือที่จับคู่ไปแล้วจะยังใช้งานต่อได้จนกว่าจะกดยกเลิกสิทธิ์)',
            'ລະຫັດ QR ເດີມຈະໝົດອາຍຸທັນທີ (ມືຖືທີ່ຈັບຄູ່ແລ້ວຍັງໃຊ້ຕໍ່ໄດ້)',
            'The previous pairing QR code will stop working immediately. Already paired phones remain connected.'
          ),
          confirmLabel: pick('สร้าง QR ใหม่', 'ສ້າງ QR ໃໝ່', 'Rotate QR'),
          tone: 'primary' as const,
        };
      case 'CLEAR_CSV':
        return {
          title: pick(
            `ล้างฐานข้อมูลบาร์โค้ดออฟไลน์ทั้ง ${state.masterDictionaryCount.toLocaleString()} รายการ?`,
            `ລ້າງຖານຂໍ້ມູນບາໂຄດອອບໄລນ໌ທັງໝົດ ${state.masterDictionaryCount.toLocaleString()} ລາຍການ?`,
            `Clear all ${state.masterDictionaryCount.toLocaleString()} offline CSV records?`
          ),
          description: pick(
            'จะลบเฉพาะพจนานุกรม Auto-Fill ออฟไลน์ ไม่กระทบสินค้าในคลังของร้าน',
            'ຈະລຶບສະເພາະຖານຂໍ້ມູນ Auto-Fill ອອບໄລນ໌ ບໍ່ກະທົບສິນຄ້າໃນສາງຂອງຮ້ານ',
            'Only the offline Auto-Fill lookup dictionary is cleared; your store catalog is unaffected.'
          ),
          confirmLabel: pick('ล้างข้อมูล CSV', 'ລ້າງຂໍ້ມູນ CSV', 'Clear CSV'),
          tone: 'danger' as const,
        };
      case 'STOP_SERVER':
        return {
          title: pick('ปิดเซิร์ฟเวอร์มือถือพนักงาน?', 'ປິດເຊີບເວີມືຖືພະນັກງານ?', 'Stop Staff Scanner Server?'),
          description: pick(
            'มือถือพนักงานจะไม่สามารถสแกนหรือส่งรายการร่างใหม่ได้จนกว่าจะเปิดเซิร์ฟเวอร์อีกครั้ง',
            'ມືຖືພະນັກງານຈະບໍ່ສາມາດສະແກນ ຫຼື ສົ່ງລາຍການຮ່າງໃໝ່ໄດ້ຈົນກວ່າຈະເປີດເຊີບເວີອີກຄັ້ງ',
            'Staff phones will not be able to look up barcodes or submit new drafts until the server is re-enabled.'
          ),
          confirmLabel: pick('ปิดเซิร์ฟเวอร์', 'ປິດເຊີບເວີ', 'Stop Server'),
          tone: 'danger' as const,
        };
    }
  })();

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
            {!canManageConfig && (
              <div className="inline-flex items-center gap-1.5 rounded-lg border border-hairline bg-surface-1 px-2.5 py-1 text-[11px] text-ink-soft">
                <Info className="h-3.5 w-3.5 text-primary shrink-0" aria-hidden="true" />
                <span>
                  {pick(
                    'สิทธิ์คลังสินค้า (WAREHOUSE): นำเข้า CSV และตรวจสอบ/อนุมัติรายการร่างได้ — การเปิดปิดเซิร์ฟเวอร์และตั้งค่าเครือข่ายสงวนสิทธิ์เฉพาะ OWNER/MANAGER',
                    'ສິດສາງ (WAREHOUSE): ນຳເຂົ້າ CSV ແລະ ກວດສອບ/ອະນຸມັດລາຍການຮ່າງໄດ້ — ການເປີດປິດເຊີບເວີສະຫງວນໃຫ້ OWNER/MANAGER',
                    'WAREHOUSE role: you can import CSV and review/approve drafts. Server toggle & network settings require OWNER or MANAGER.'
                  )}
                </span>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canManageConfig || anyBusy}
              onClick={() => {
                if (state.config.enabled) {
                  setConfirmAction({ kind: 'STOP_SERVER' });
                } else {
                  void handleToggleConfig({ enabled: true });
                }
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-xs font-semibold transition-colors disabled:opacity-55 ${UI_INTERACTION.focusButton} ${
                state.config.enabled
                  ? 'bg-danger-soft text-danger hover:bg-danger/15'
                  : 'bg-primary text-white hover:bg-primary-hover'
              }`}
            >
              {busyAction === 'config' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              <span>
                {state.config.enabled
                  ? pick('ปิดเซิร์ฟเวอร์มือถือพนักงาน', 'ປິດເຊີບເວີມືຖືພະນັກງານ', 'Stop Staff Server')
                  : pick(
                      `เปิดรับมือถือพนักงาน (พอร์ต ${state.config.port})`,
                      `ເປີດຮັບມືຖືພະນັກງານ (ພອດ ${state.config.port})`,
                      `Enable Staff Scanner (Port ${state.config.port})`
                    )}
              </span>
            </button>
          </div>
        </div>

        {/* Always-visible server error banner (even when server failed to start / running === false) */}
        {state.status.lastError && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-danger/35 bg-danger-soft px-3.5 py-2.5 text-xs text-danger"
          >
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <div className="font-semibold">
                {pick('เซิร์ฟเวอร์มือถือพนักงานแจ้งข้อผิดพลาด', 'ເຊີບເວີມືຖືພະນັກງານແຈ້ງຂໍ້ຜິດພາດ', 'Staff Scanner Server Error')}
              </div>
              <div className="break-words">{state.status.lastError}</div>
            </div>
          </div>
        )}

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
              disabled={!canManageConfig || anyBusy}
              checked={state.config.useHttps}
              onChange={(e) => void handleToggleConfig({ useHttps: e.target.checked })}
              className={`mt-0.5 h-4 w-4 accent-primary ${UI_INTERACTION.focusControl}`}
            />
          </label>

          <label className="flex items-start justify-between gap-3 rounded-lg border border-hairline bg-surface-1 p-3 cursor-pointer">
            <div className="space-y-0.5">
              <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Globe className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                <span>
                  {bootstrap.profile === 'CONSTRUCTION'
                    ? pick(
                        'Auto-Fill ข้อมูลบาร์โค้ดออนไลน์ (Opt-In)',
                        'Auto-Fill ຂໍ້ມູນບາໂຄດອອນໄລນ໌ (Opt-In)',
                        'Online Barcode Auto-Fill (Opt-In)'
                      )
                    : pick(
                        'Auto-Fill ออนไลน์ (Open Food Facts)',
                        'Auto-Fill ອອນໄລນ໌ (Open Food Facts)',
                        'Online Auto-Fill (Open Food Facts)'
                      )}
                </span>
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
              disabled={!canManageConfig || anyBusy}
              checked={state.config.enableOnlineOpenFoodFactsLookup}
              onChange={(e) =>
                void handleToggleConfig({ enableOnlineOpenFoodFactsLookup: e.target.checked })
              }
              className={`mt-0.5 h-4 w-4 accent-primary ${UI_INTERACTION.focusControl}`}
            />
          </label>

          <div className="flex items-center justify-between gap-2 rounded-lg border border-hairline bg-surface-1 p-3">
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
                disabled={anyBusy}
                onClick={() => csvFileInputRef.current?.click()}
                className={`inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-canvas px-3 text-[11px] font-semibold text-primary hover:border-primary disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
              >
                <FileUp className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{pick('นำเข้า CSV', 'ນຳເຂົ້າ CSV', 'Import CSV')}</span>
              </button>
              {canManageConfig && state.masterDictionaryCount > 0 && (
                <button
                  type="button"
                  disabled={anyBusy}
                  onClick={() => setConfirmAction({ kind: 'CLEAR_CSV' })}
                  title={pick('ล้างฐานข้อมูล CSV', 'ລ້າງຖານຂໍ້ມູນ CSV', 'Clear offline CSV')}
                  aria-label={pick('ล้างฐานข้อมูล CSV', 'ລ້າງຖານຂໍ້ມູນ CSV', 'Clear offline CSV')}
                  className={`inline-flex h-8 w-8 items-center justify-center rounded-full border border-danger/35 bg-canvas text-danger hover:bg-danger-soft disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Advanced Network, Multi-Outlet & Firewall/HTTPS Setup Guide */}
        <div className="rounded-lg border border-hairline bg-surface-1/50">
          <button
            type="button"
            aria-expanded={advancedOpen}
            onClick={() => setAdvancedOpen((v) => !v)}
            className={`flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-xs font-semibold text-ink-soft hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <span className="inline-flex items-center gap-1.5">
              <Network className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              <span>
                {pick(
                  'ตั้งค่าเครือข่ายขั้นสูง, สาขาปลายทาง & คู่มือ Firewall / Local HTTPS',
                  'ຕັ້ງຄ່າເຄືອຂ່າຍຂັ້ນສູງ, ສາຂາປາຍທາງ & ຄູ່ມື Firewall / Local HTTPS',
                  'Advanced Network, Target Outlet & Firewall / Local HTTPS Guide'
                )}
              </span>
            </span>
            {advancedOpen ? (
              <ChevronUp className="h-4 w-4 shrink-0" aria-hidden="true" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0" aria-hidden="true" />
            )}
          </button>

          {advancedOpen && (
            <div className="border-t border-hairline p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <label className="space-y-1">
                  <span className="text-ink-muted font-medium">
                    {pick('พอร์ต LAN', 'ພອດ LAN', 'LAN Port')}
                  </span>
                  <input
                    type="number"
                    min={1024}
                    max={65535}
                    disabled={!canManageConfig || anyBusy}
                    value={netPortInput}
                    onChange={(e) => {
                      networkFieldsDirtyRef.current = true;
                      setNetPortInput(e.target.value);
                    }}
                    className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono text-ink ${UI_INTERACTION.focusControl}`}
                  />
                </label>

                <label className="sm:col-span-2 space-y-1">
                  <span className="text-ink-muted font-medium">
                    {pick(
                      'IP / Hostname กำหนดเอง (เว้นว่างเพื่อใช้ IP วงแลนอัตโนมัติ)',
                      'IP / Hostname ກຳນົດເອງ (ປະວ່າງເພື່ອໃຊ້ອັດຕະໂນມັດ)',
                      'Custom Host/IP Override (blank = auto LAN IP)'
                    )}
                  </span>
                  <input
                    type="text"
                    disabled={!canManageConfig || anyBusy}
                    value={netHostInput}
                    onChange={(e) => {
                      networkFieldsDirtyRef.current = true;
                      setNetHostInput(e.target.value);
                    }}
                    placeholder={state.status.detectedLanIpv4s[0] || '192.168.1.50'}
                    className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono text-ink ${UI_INTERACTION.focusControl}`}
                  />
                </label>

                <label className="space-y-1">
                  <span className="text-ink-muted font-medium">
                    {pick('สาขา/คลังปลายทาง', 'ສາຂາ/ສາງປາຍທາງ', 'Target Outlet')}
                  </span>
                  <select
                    disabled={!canManageConfig || anyBusy}
                    value={netOutletInput}
                    onChange={(e) => {
                      networkFieldsDirtyRef.current = true;
                      setNetOutletInput(e.target.value);
                    }}
                    className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2 text-ink ${UI_INTERACTION.focusSelect}`}
                  >
                    {bootstrap.outlets.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code} · {o.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {state.status.detectedLanIpv4s.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-ink-muted">
                    {pick('IP Wi-Fi/LAN ที่ตรวจพบ:', 'IP Wi-Fi/LAN ທີ່ກວດພົບ:', 'Detected LAN IPs:')}
                  </span>
                  {state.status.detectedLanIpv4s.map((ip) => (
                    <button
                      key={ip}
                      type="button"
                      disabled={!canManageConfig || anyBusy}
                      onClick={() => {
                        networkFieldsDirtyRef.current = true;
                        setNetHostInput(ip);
                      }}
                      className={`rounded-full border border-hairline bg-canvas px-2.5 py-0.5 font-mono text-[11px] text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                    >
                      {ip}
                    </button>
                  ))}
                  {netHostInput && canManageConfig && (
                    <button
                      type="button"
                      onClick={() => {
                        networkFieldsDirtyRef.current = true;
                        setNetHostInput('');
                      }}
                      className="text-[11px] text-primary hover:underline"
                    >
                      {pick('ใช้อัตโนมัติ', 'ໃຊ້ອັດຕະໂນມັດ', 'Auto')}
                    </button>
                  )}
                </div>
              )}

              {canManageConfig && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={anyBusy}
                    onClick={() => void handleSaveNetworkConfig()}
                    className={`inline-flex h-8 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
                  >
                    {busyAction === 'config' && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                    <span>{pick('บันทึกการตั้งค่าเครือข่าย', 'ບັນທຶກການຕັ້ງຄ່າເຄືອຂ່າຍ', 'Save Network Settings')}</span>
                  </button>
                </div>
              )}

              {/* Windows Firewall & Local HTTPS First-Time Trust Instructions */}
              <div className="rounded-lg border border-hairline bg-canvas p-3 space-y-1.5 text-[11px] text-ink-soft">
                <div className="font-semibold text-ink">
                  {pick(
                    'คู่มือเชื่อมต่อครั้งแรกบน iPhone / Android & Windows Firewall',
                    'ຄູ່ມືເຊື່ອມຕໍ່ຄັ້ງທຳອິດເທິງ iPhone / Android & Windows Firewall',
                    'First-Time Mobile HTTPS & Windows Firewall Checklist'
                  )}
                </div>
                <ul className="list-disc pl-4 space-y-1">
                  <li>
                    {pick(
                      `Windows Firewall: อนุญาตขาเข้า TCP พอร์ต ${state.status.port} บนโปรไฟล์ Private Wi-Fi หากมือถือเปิดหน้าเว็บไม่ได้`,
                      `Windows Firewall: ອະນຸຍາດຂາເຂົ້າ TCP ພອດ ${state.status.port} ໃນ Private Wi-Fi ຖ້າມືຖືເປີດບໍ່ໄດ້`,
                      `Windows Firewall: Allow inbound TCP port ${state.status.port} on Private network if phones cannot reach the page.`
                    )}
                  </li>
                  <li>
                    {pick(
                      'Local HTTPS บน Safari (iOS) / Chrome (Android): ครั้งแรกจะขึ้นหน้าเตือนใบรับรองในร้าน ให้กด "ขั้นสูง / Show Details" → "ดำเนินการต่อ / Visit this website" ครั้งเดียวเพื่อเปิดสิทธิ์กล้องสแกนสด',
                      'Local HTTPS ໃນ Safari / Chrome: ຄັ້ງທຳອິດຈະແຈ້ງເຕືອນໃບຮັບຮອງພາຍໃນຮ້ານ ໃຫ້ກົດ Advanced → Proceed ຄັ້ງດຽວເພື່ອເປີດກ້ອງສົດ',
                      'Local HTTPS on iOS Safari / Android Chrome: On first open, tap "Advanced / Show Details" -> "Proceed / Visit this website" once to unlock live camera scanning.'
                    )}
                  </li>
                </ul>
                {state.status.certFingerprintSha256 && (
                  <div className="pt-1 font-mono text-[10px] text-ink-muted break-all">
                    <span className="font-semibold text-ink-soft">TLS SHA-256: </span>
                    {state.status.certFingerprintSha256}
                  </div>
                )}
              </div>
            </div>
          )}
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
                <div className="truncate font-mono text-[11px] text-ink-muted" title={state.status.pairingQrUrl}>
                  {state.status.pairingQrUrl}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyPairingUrl(state.status.pairingQrUrl)}
                    className={`inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-canvas px-2.5 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    <span>{pick('คัดลอกลิงก์', 'ຄັດລອກລິ້ງ', 'Copy URL')}</span>
                  </button>
                  {canManageConfig && (
                    <button
                      type="button"
                      disabled={anyBusy}
                      onClick={() => setConfirmAction({ kind: 'ROTATE_QR' })}
                      className={`inline-flex h-7 items-center gap-1 rounded-full border border-hairline bg-canvas px-2.5 text-[11px] font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
                    >
                      <RefreshCw className="h-3 w-3" aria-hidden="true" />
                      <span>{pick('เปลี่ยนรหัส QR ใหม่', 'ປ່ຽນລະຫັດ QR ໃໝ່', 'Rotate QR')}</span>
                    </button>
                  )}
                </div>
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
                          · {pick('ส่งแล้ว', 'ສົ່ງແລ້ວ', 'Submitted')} {dev.draftsSubmittedCount} ·{' '}
                          {dateTime(dev.lastSeenAtIso)}
                        </span>
                      </div>
                      {canManageConfig && (
                        <button
                          type="button"
                          disabled={anyBusy}
                          onClick={() =>
                            setConfirmAction({
                              kind: 'REVOKE_DEVICE',
                              deviceId: dev.deviceId,
                              deviceName: dev.deviceName,
                            })
                          }
                          className={`inline-flex h-7 items-center gap-1 rounded-full border border-danger/40 bg-canvas px-2.5 text-[11px] font-medium text-danger hover:bg-danger-soft disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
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
          <div
            role="tablist"
            aria-label={pick('ตัวกรองสถานะรายการร่าง', 'ຕົວກອງສະຖານະລາຍການຮ່າງ', 'Draft status filter')}
            className="flex flex-wrap items-center gap-1.5"
            onKeyDown={(e) =>
              handleTabListKeyDown(e, STATUS_FILTER_KEYS, statusFilter, setStatusFilter, uid)
            }
          >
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
                id={`${uid}-tab-${key}`}
                type="button"
                role="tab"
                aria-selected={statusFilter === key}
                aria-controls={`${uid}-draft-panel`}
                tabIndex={statusFilter === key ? 0 : -1}
                onClick={() => setStatusFilter(key)}
                className={`h-8 rounded-full px-3.5 text-xs font-semibold transition-colors ${UI_INTERACTION.focusButton} ${
                  statusFilter === key
                    ? 'bg-primary-soft text-primary-dark'
                    : 'text-ink-muted hover:bg-surface-1 hover:text-ink'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted"
                aria-hidden="true"
              />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                aria-label={pick('ค้นหาบาร์โค้ด/ชื่อสินค้า', 'ຄົ້ນຫາບາໂຄດ/ຊື່ສິນຄ້າ', 'Search drafts')}
                placeholder={pick('ค้นหาบาร์โค้ด / ชื่อ...', 'ຄົ້ນຫາບາໂຄດ / ຊື່...', 'Search barcode / name...')}
                className={`h-8 w-44 sm:w-52 rounded-full border border-hairline bg-surface-1 pl-8 pr-3 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
              />
            </div>

            <button
              type="button"
              disabled={anyBusy}
              onClick={() => void loadScannerState(false)}
              className={`inline-flex h-8 items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3 text-xs font-medium text-ink-soft hover:border-primary hover:text-primary disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{pick('รีเฟรช', 'ໂຫຼດໃໝ່', 'Refresh')}</span>
            </button>
            {state.pendingCount > 0 && (
              <button
                type="button"
                disabled={anyBusy}
                onClick={() => setConfirmAction({ kind: 'APPROVE_ALL' })}
                className={`inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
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

        <div id={`${uid}-draft-panel`} role="tabpanel" aria-labelledby={`${uid}-tab-${statusFilter}`}>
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
                const thumbSrc = resolveDraftThumbSrc(draft);
                return (
                  <div key={draft.draftId} className="p-5 flex flex-col lg:flex-row gap-4">
                    {/* Product Photo Thumbnail (Click to open Lightbox) */}
                    {thumbSrc ? (
                      <button
                        type="button"
                        onClick={() =>
                          setLightboxImage({
                            src: thumbSrc,
                            title: draft.itemName,
                            subtitle: `${draft.barcode} · ${draft.submittedByStaffName}`,
                          })
                        }
                        aria-label={pick(
                          `ขยายดูรูปภาพ ${draft.itemName}`,
                          `ຂະຫຍາຍເບິ່ງຮູບ ${draft.itemName}`,
                          `Zoom photo of ${draft.itemName}`
                        )}
                        className={`group relative w-24 h-24 shrink-0 rounded-xl border border-hairline bg-surface-1 overflow-hidden flex items-center justify-center ${UI_INTERACTION.focusButton}`}
                      >
                        <img
                          src={thumbSrc}
                          alt={draft.itemName}
                          className="h-full w-full object-cover"
                        />
                        <span className="absolute inset-0 flex items-center justify-center bg-black/0 group-hover:bg-black/35 transition-colors">
                          <ZoomIn
                            className="h-5 w-5 text-white opacity-0 group-hover:opacity-100 transition-opacity"
                            aria-hidden="true"
                          />
                        </span>
                      </button>
                    ) : (
                      <div className="w-24 h-24 shrink-0 rounded-xl border border-hairline bg-surface-1 overflow-hidden flex items-center justify-center">
                        <Smartphone className="h-6 w-6 text-ink-muted" aria-hidden="true" />
                      </div>
                    )}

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
                          {draft.matchedUomPack && (
                            <span className="rounded-full border border-primary/35 bg-primary-soft px-2 py-0.5 text-[10px] font-semibold text-primary-dark">
                              {pick('แพ็ก UOM:', 'ແພັກ UOM:', 'UOM Pack:')} 1{' '}
                              {draft.matchedUomPack.uomName} ={' '}
                              {formatMilliUnitsToQtyString(
                                draft.matchedUomPack.conversionFactorMilli
                              )}
                            </span>
                          )}
                          {draft.duplicatePendingBarcode && isPending && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-danger-soft px-2 py-0.5 text-[10px] font-semibold text-danger">
                              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                              <span>
                                {pick('บาร์โค้ดซ้ำในคิว', 'ບາໂຄດຊ້ຳໃນຄິວ', 'Duplicate barcode in queue')}
                              </span>
                            </span>
                          )}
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
                          {draft.submittedByStaffName} · {dateTime(draft.createdAtIso)}
                        </span>
                      </div>

                      {isPending ? (
                        <div className="space-y-2.5">
                          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 text-xs">
                            <label className="lg:col-span-2 space-y-1">
                              <span className="text-ink-muted">
                                {pick('ชื่อสินค้า', 'ຊື່ສິນຄ້າ', 'Product Name')}
                              </span>
                              <input
                                type="text"
                                value={edit.itemName}
                                onChange={(e) => patchEditBuffer(draft, { itemName: e.target.value })}
                                className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs font-medium text-ink ${UI_INTERACTION.focusControl}`}
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="text-ink-muted">
                                {pick('หมวดหมู่', 'ໝວດໝູ່', 'Category')}
                              </span>
                              <select
                                value={edit.categoryId}
                                onChange={(e) => patchEditBuffer(draft, { categoryId: e.target.value })}
                                className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                              >
                                {(() => {
                                  const cats = [...profileCategories];
                                  if (edit.categoryId && !cats.some((c) => c.id === edit.categoryId)) {
                                    const found = bootstrap.categories.find(
                                      (c) => c.id === edit.categoryId
                                    );
                                    if (found) cats.unshift(found);
                                  }
                                  return cats.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name}
                                    </option>
                                  ));
                                })()}
                              </select>
                            </label>
                            <label className="space-y-1">
                              <span className="text-ink-muted">
                                {pick('ราคาขาย', 'ລາຄາຂາຍ', 'Price')}
                              </span>
                              <input
                                type="text"
                                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                                value={edit.priceInput}
                                onChange={(e) => patchEditBuffer(draft, { priceInput: e.target.value })}
                                className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink ${UI_INTERACTION.focusControl}`}
                              />
                            </label>
                            <label className="space-y-1">
                              <span className="text-ink-muted">
                                {pick('ราคาทุน', 'ລາຄາທຶນ', 'Cost')}
                              </span>
                              <input
                                type="text"
                                inputMode="decimal"
                                value={edit.costInput}
                                onChange={(e) => patchEditBuffer(draft, { costInput: e.target.value })}
                                className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink ${UI_INTERACTION.focusControl}`}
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
                                className={`h-9 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs tabular-nums-google text-ink ${UI_INTERACTION.focusControl}`}
                              />
                            </label>
                          </div>

                          {/* Row 2: Unit Name, Optional SKU (for CREATE), and Editable Notes */}
                          <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 text-xs">
                            <label className="sm:col-span-1 space-y-1">
                              <span className="text-ink-muted">
                                {pick('หน่วยนับ', 'ໜ່ວຍນັບ', 'Unit')}
                              </span>
                              <input
                                type="text"
                                value={edit.unitName}
                                onChange={(e) => patchEditBuffer(draft, { unitName: e.target.value })}
                                className={`h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                              />
                            </label>
                            {draft.mode === 'CREATE' && (
                              <label className="sm:col-span-2 space-y-1">
                                <span className="text-ink-muted">SKU</span>
                                <input
                                  type="text"
                                  value={edit.sku}
                                  onChange={(e) => patchEditBuffer(draft, { sku: e.target.value })}
                                  className={`h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 font-mono text-xs text-ink ${UI_INTERACTION.focusControl}`}
                                />
                              </label>
                            )}
                            <label
                              className={`${draft.mode === 'CREATE' ? 'sm:col-span-3' : 'sm:col-span-5'} space-y-1`}
                            >
                              <span className="text-ink-muted">
                                {pick('หมายเหตุ', 'ໝາຍເຫດ', 'Notes')}
                              </span>
                              <input
                                type="text"
                                value={edit.notes}
                                onChange={(e) => patchEditBuffer(draft, { notes: e.target.value })}
                                placeholder={pick('หมายเหตุเพิ่มเติม...', 'ໝາຍເຫດເພີ່ມເຕີມ...', 'Optional notes...')}
                                className={`h-8 w-full rounded-lg border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                              />
                            </label>
                          </div>
                        </div>
                      ) : (
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-ink">
                          <span className="font-semibold">{draft.itemName}</span>
                          <span className="text-xs text-ink-muted tabular-nums-google">
                            {money(draft.priceSatang)} · +{formatMilliUnitsToQtyString(draft.receiveQtyMilli)}{' '}
                            {draft.unitName}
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
                          {!isPending && draft.notes
                            ? `${pick('หมายเหตุ:', 'ໝາຍເຫດ:', 'Notes:')} ${draft.notes}`
                            : ''}
                        </div>

                        {isPending ? (
                          rejectingId === draft.draftId ? (
                            <div className="flex flex-wrap items-center gap-2">
                              <input
                                type="text"
                                value={rejectReason}
                                onChange={(e) => setRejectReason(e.target.value)}
                                placeholder={pick('ระบุเหตุผลส่งกลับ (ไม่บังคับ)', 'ເຫດຜົນສົ່ງກັບ', 'Optional reason...')}
                                className={`h-8 rounded-lg border border-hairline px-2.5 text-xs ${UI_INTERACTION.focusControl}`}
                              />
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => void handleReject(draft.draftId)}
                                className={`inline-flex h-8 items-center gap-1 rounded-full bg-danger px-3 text-xs font-semibold text-white disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
                              >
                                {pick('ยืนยันปฏิเสธ', 'ຢືນຢັນປະຕິເສດ', 'Confirm Reject')}
                              </button>
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => {
                                  setRejectingId(null);
                                  setRejectReason('');
                                }}
                                className={`inline-flex h-8 items-center rounded-full border border-hairline px-3 text-xs text-ink-muted ${UI_INTERACTION.focusButton}`}
                              >
                                {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
                              </button>
                            </div>
                          ) : (
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => {
                                  setRejectingId(draft.draftId);
                                  setRejectReason('');
                                }}
                                className={`inline-flex h-9 items-center gap-1 rounded-full border border-danger/40 bg-canvas px-3.5 text-xs font-semibold text-danger hover:bg-danger-soft disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
                              >
                                <X className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{pick('ปฏิเสธ', 'ປະຕິເສດ', 'Reject')}</span>
                              </button>
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => void handleApproveOne(draft)}
                                className={`inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-4 text-xs font-semibold text-white hover:bg-primary-hover disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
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
                            disabled={anyBusy}
                            onClick={() =>
                              setConfirmAction({
                                kind: 'DELETE_DRAFT',
                                draftId: draft.draftId,
                                itemName: draft.itemName,
                              })
                            }
                            className={`inline-flex h-8 items-center gap-1 rounded-full border border-hairline px-3 text-xs text-ink-muted hover:border-danger hover:text-danger disabled:opacity-55 ${UI_INTERACTION.focusButton}`}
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
        </div>
      </section>

      {/* Photo Lightbox Modal */}
      <ModalDialog
        open={Boolean(lightboxImage)}
        onClose={() => setLightboxImage(null)}
        ariaLabel={lightboxImage?.title || pick('ดูรูปภาพสินค้า', 'ເບິ່ງຮູບສິນຄ້າ', 'Product photo preview')}
        maxWidthClass="max-w-2xl"
      >
        {lightboxImage && (
          <>
            <div className="shrink-0 flex items-center justify-between gap-3 border-b border-hairline px-5 py-3.5">
              <div className="min-w-0">
                <h3 className="font-google-display text-sm font-semibold text-ink truncate">
                  {lightboxImage.title}
                </h3>
                <p className="text-[11px] text-ink-muted font-mono truncate">
                  {lightboxImage.subtitle}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setLightboxImage(null)}
                aria-label={pick('ปิด', 'ປິດ', 'Close')}
                className={`inline-flex h-8 w-8 items-center justify-center rounded-full border border-hairline text-ink-muted hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-4 bg-surface-1 flex items-center justify-center">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.title}
                className="max-h-[70vh] w-auto max-w-full rounded-xl border border-hairline bg-white object-contain"
              />
            </div>
          </>
        )}
      </ModalDialog>

      {/* Confirmation Dialog for Destructive / Bulk Actions */}
      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmCopy.title}
        description={confirmCopy.description}
        confirmLabel={confirmCopy.confirmLabel}
        tone={confirmCopy.tone}
        busy={anyBusy}
        onCancel={() => {
          if (!anyBusy) setConfirmAction(null);
        }}
        onConfirm={handleConfirmDialogAccept}
      />
    </div>
  );
};
