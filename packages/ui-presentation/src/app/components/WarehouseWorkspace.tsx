import React, { Suspense, lazy, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  Boxes,
  Factory,
  FileSpreadsheet,
  PackagePlus,
  Printer,
  SlidersHorizontal,
  Smartphone,
  Tag,
  Truck,
} from 'lucide-react';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
} from '../../../../shared-contracts/src/fixed-point.ts';
import { formatMicroUnitCostForInput } from '../../../../shared-contracts/src/currency.ts';
import { PhysicalScannerStreamBuffer } from '../../hooks/usePhysicalScanner.ts';
import { posTransport, resolveBackendAssetUrl } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type {
  BootstrapPayload,
  CatalogVariantDetailDto,
  CategoryDto,
  ComponentRole,
  GuestMenuBadgeId,
  StaffUserDto,
  VariantUomPackDto,
} from '../types.ts';
import { compressImageFileToDataUrl } from '../utils/image-helper.ts';
import {
  getCategoriesForProfile,
  getCategoryDepartment,
  getDefaultCategoryForProfile,
  getDepartmentStationPreset,
  getProfileMeta,
  getWarehouseProfileCopy,
  isVariantInProfileDomain,
  type ShopCategoryDepartment,
  type WarehouseEditorItemKind,
} from '../utils/profile-domain.ts';
import {
  BarcodeLabelPrintWorkspace,
  QuickBarcodePrintModal,
  upsertBarcodeQueueEntry,
  type BarcodeQueueEntry,
} from './BarcodeLabelPrintWorkspace.tsx';
import { ConfirmDialog, handleTabListKeyDown, UI_INTERACTION } from './ui/UiPrimitives.tsx';
import { ConstructionWarehousePanel } from './ConstructionWarehousePanel.tsx';
import { WarehouseCatalogTab } from './warehouse/WarehouseCatalogTab.tsx';
import { WarehouseCategoriesTab } from './warehouse/WarehouseCategoriesTab.tsx';
import { WarehouseModifiersTab } from './warehouse/WarehouseModifiersTab.tsx';
import { WarehousePurchaseOrderTab } from './warehouse/WarehousePurchaseOrderTab.tsx';
import { WarehousePrepBuildTab } from './warehouse/WarehousePrepBuildTab.tsx';
import { WarehouseStocktakeTransferTab } from './warehouse/WarehouseStocktakeTransferTab.tsx';
import { WarehouseLedgerTab } from './warehouse/WarehouseLedgerTab.tsx';
import { WarehouseStaffDraftsTab } from './warehouse/WarehouseStaffDraftsTab.tsx';
import { ProductVariantEditorModal } from './warehouse/ProductVariantEditorModal.tsx';
import { QuickStockAdjustModal } from './warehouse/QuickStockAdjustModal.tsx';
import { MENU_BADGE_LABELS, type WmsSubTab } from './warehouse/warehouse-types.ts';

export { MENU_BADGE_LABELS, type WmsSubTab };

const BarcodeCameraScannerModal = lazy(() =>
  import('./BarcodeCameraScannerModal.tsx').then((m) => ({
    default: m.BarcodeCameraScannerModal,
  }))
);

interface WarehouseWorkspaceProps {
  outletId?: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  pendingStaffDraftsCount?: number | undefined;
  onPendingStaffDraftsCountChange?: ((count: number) => void) | undefined;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const WarehouseWorkspace: React.FC<WarehouseWorkspaceProps> = ({
  outletId = 'OUTLET-HQ',
  bootstrap,
  currentUser,
  pendingStaffDraftsCount,
  onPendingStaffDraftsCountChange,
  onRefreshState,
  onToast,
}) => {
  const uid = useId();
  const {
    countryCode,
    currencyCode,
    locale,
    money,
    moneyInput,
    parseMoney,
    unitCost,
    t,
    pick,
  } = useI18n();
  const isLaos = countryCode === 'LA';
  const [subTab, setSubTab] = useState<WmsSubTab>('CATALOG');
  const [catalogSearch, setCatalogSearch] = useState('');
  const [warehouseScanInput, setWarehouseScanInput] = useState('');
  const [catalogFilterMode, setCatalogFilterMode] = useState<'ALL' | 'LOW_STOCK' | 'PAUSED'>(
    'ALL'
  );
  const [showOtherProfileItems, setShowOtherProfileItems] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDeleteMod, setConfirmDeleteMod] = useState<{
    kind: 'group' | 'item';
    id: string;
    name: string;
  } | null>(null);
  const [deletingMod, setDeletingMod] = useState(false);
  const [confirmDeleteVariant, setConfirmDeleteVariant] = useState<CatalogVariantDetailDto | null>(
    null
  );
  const [deletingVariant, setDeletingVariant] = useState(false);
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<CategoryDto | null>(null);
  const [deletingCategory, setDeletingCategory] = useState(false);

  // Camera Scanner Modal (shared for Barcode scanning & Product Photo capture)
  const [cameraModal, setCameraModal] = useState<{
    mode: 'BARCODE' | 'PHOTO';
    target: 'CATALOG_SCAN' | 'MODAL_BARCODE' | 'MODAL_PHOTO';
  } | null>(null);

  // Category CRUD Form State
  const [catEditingId, setCatEditingId] = useState<string | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catDeptInput, setCatDeptInput] = useState<ShopCategoryDepartment>(
    bootstrap.profile === 'HOSPITALITY' ? 'HOSPITALITY' : 'RETAIL'
  );
  const [inlineCatOpen, setInlineCatOpen] = useState(false);
  const [inlineCatName, setInlineCatName] = useState('');

  // Catalog Create/Edit Modal
  const [productModalOpen, setProductModalOpen] = useState(false);
  const [editingVariantId, setEditingVariantId] = useState<string | undefined>(undefined);
  const [prodItemKind, setProdItemKind] = useState<WarehouseEditorItemKind>(() =>
    bootstrap.profile === 'CONSTRUCTION'
      ? 'CONSTRUCTION'
      : bootstrap.profile === 'HOSPITALITY'
        ? 'MENU'
        : 'RETAIL'
  );
  const [prodName, setProdName] = useState('');
  const [prodSku, setProdSku] = useState('');
  const [prodBarcode, setProdBarcode] = useState('');
  const [prodCategoryId, setProdCategoryId] = useState(
    getDefaultCategoryForProfile(bootstrap.categories, bootstrap.profile)?.id ?? 'CAT-RETAIL'
  );
  const [prodUnit, setProdUnit] = useState(
    () =>
      getWarehouseProfileCopy(bootstrap.profile, locale).defaultUnitByKind[
        bootstrap.profile === 'CONSTRUCTION'
          ? 'CONSTRUCTION'
          : bootstrap.profile === 'HOSPITALITY'
            ? 'MENU'
            : 'RETAIL'
      ]
  );
  const [prodPriceBaht, setProdPriceBaht] = useState(() => (isLaos ? '35000' : '45.00'));
  const [prodCostBaht, setProdCostBaht] = useState(() => (isLaos ? '18000' : '22.0000'));
  const [prodInitStock, setProdInitStock] = useState('20.000');
  const [prodLowStock, setProdLowStock] = useState('5.000');
  const [prodIsComposite, setProdIsComposite] = useState(false);
  const [prodUseProduction, setProdUseProduction] = useState(false);
  const [prodIsScale, setProdIsScale] = useState(false);
  const [prodActive, setProdActive] = useState(true);
  const [prodModBindingMode, setProdModBindingMode] = useState<'AUTO' | 'CUSTOM'>('AUTO');
  const [prodModifierGroupIds, setProdModifierGroupIds] = useState<string[]>([]);
  const [prodMenuDesc, setProdMenuDesc] = useState('');
  const [prodMenuBadges, setProdMenuBadges] = useState<GuestMenuBadgeId[]>([]);
  const [prodImagePreviewUrl, setProdImagePreviewUrl] = useState<string | null>(null);
  const [prodImagePendingDataUrl, setProdImagePendingDataUrl] = useState<
    string | null | undefined
  >(undefined);
  const prodNameInputRef = useRef<HTMLInputElement | null>(null);
  const prodImageFileInputRef = useRef<HTMLInputElement | null>(null);
  const whScannerBufferRef = useRef<PhysicalScannerStreamBuffer>(
    new PhysicalScannerStreamBuffer(50, 5)
  );
  const whFirstKeySnapshotRef = useRef<{
    el: HTMLInputElement;
    value: string;
    selStart: number | null;
    selEnd: number | null;
  } | null>(null);

  // Quick Stock Adjustment Modal
  const [adjTarget, setAdjTarget] = useState<CatalogVariantDetailDto | null>(null);
  const [adjDeltaInput, setAdjDeltaInput] = useState('-1.000');
  const [adjReason, setAdjReason] = useState(
    pick('DAMAGED / ตัดของชำรุด', 'DAMAGED / ຕັດສິນຄ້າເປ່ເພ', 'DAMAGED / Write-off')
  );

  // Product Barcode Label Printing Queue & Quick Print Modal
  const [barcodeQueue, setBarcodeQueue] = useState<BarcodeQueueEntry[]>([]);
  const [quickBarcodeTarget, setQuickBarcodeTarget] = useState<CatalogVariantDetailDto | null>(
    null
  );
  const [lastReceivedPoBatch, setLastReceivedPoBatch] = useState<{
    poNumber: string;
    items: BarcodeQueueEntry[];
  } | null>(null);

  // Purchase Order Builder
  const initialProfileCopy = getWarehouseProfileCopy(bootstrap.profile, locale);
  const [poSupplierId, setPoSupplierId] = useState(bootstrap.suppliers[0]?.id ?? 'SUP-001');
  const [poLines, setPoLines] = useState<
    Array<{ variantId: string; uomPackId?: string | undefined; qtyInput: string; unitCostBahtInput: string }>
  >([]);
  const [constructionUomPacks, setConstructionUomPacks] = useState<VariantUomPackDto[]>([]);
  const [poLandedCosts, setPoLandedCosts] = useState<
    Array<{
      costType: 'FREIGHT' | 'CUSTOMS_DUTY' | 'INSURANCE' | 'HANDLING' | 'OTHER';
      description: string;
      amountBahtInput: string;
    }>
  >(() => [
    {
      costType: 'FREIGHT',
      description: initialProfileCopy.poDefaultFreightDesc,
      amountBahtInput: isLaos ? '50000' : '250.00',
    },
  ]);
  const [poPreviewLines, setPoPreviewLines] = useState<
    Awaited<ReturnType<typeof posTransport.previewPurchaseOrder>>['lines'] | null
  >(null);
  const [poHistory, setPoHistory] = useState<
    Awaited<ReturnType<typeof posTransport.listPoHistory>>['purchaseOrders']
  >([]);

  // Prep Production Build & Purchasable Variants (strictly scoped to active store profile!)
  const profileWarehouseVariants = useMemo(
    () =>
      bootstrap.catalogDetailed.filter((v) =>
        isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
      ),
    [bootstrap.catalogDetailed, bootstrap.profile]
  );
  const prepCandidates = useMemo(
    () => profileWarehouseVariants.filter((v) => v.useProduction),
    [profileWarehouseVariants]
  );
  const purchasableVariants = useMemo(
    () => profileWarehouseVariants.filter((v) => !v.isComposite || v.useProduction),
    [profileWarehouseVariants]
  );
  const [prepVariantId, setPrepVariantId] = useState(prepCandidates[0]?.id ?? '');
  const [prepQtyInput, setPrepQtyInput] = useState('5.000');

  // Stocktake & Inter-Outlet Transfer
  const [stocktakeInputs, setStocktakeInputs] = useState<Record<string, string>>({});
  const [newOutletCode, setNewOutletCode] = useState('BR-02');
  const [newOutletName, setNewOutletName] = useState(() => initialProfileCopy.defaultBranchName);
  const [trDestOutletId, setTrDestOutletId] = useState('');
  const [trVariantId, setTrVariantId] = useState(purchasableVariants[0]?.id ?? '');
  const [trQtyInput, setTrQtyInput] = useState('5.000');
  const [transfersList, setTransfersList] = useState<
    Awaited<ReturnType<typeof posTransport.listTransfers>>['transfers']
  >([]);

  // Immutable Ledger
  const [ledgerVariantFilter, setLedgerVariantFilter] = useState('');
  const [ledgerRows, setLedgerRows] = useState<
    Awaited<ReturnType<typeof posTransport.listInventoryLedger>>['ledger']
  >([]);

  // Modifier Groups & Items CRUD State
  const [modGroupName, setModGroupName] = useState('');
  const [modGroupType, setModGroupType] = useState<'SINGLE' | 'MULTIPLE'>('MULTIPLE');
  const [modGroupRequired, setModGroupRequired] = useState(false);
  const [modTargetGroupId, setModTargetGroupId] = useState(
    bootstrap.modifierGroups[0]?.id ?? 'GRP-TOPPING'
  );
  const [modItemName, setModItemName] = useState('');
  const [modPriceDeltaBaht, setModPriceDeltaBaht] = useState(() => (isLaos ? '5000' : '15.00'));
  const [modMode, setModMode] = useState<'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS'>('FIXED_QTY_DELTA');
  const [modCompVariantId, setModCompVariantId] = useState('VAR-RAW-BOBA');
  const [modQtyDeltaInput, setModQtyDeltaInput] = useState('40.000');
  const [modRoleTarget, setModRoleTarget] = useState<ComponentRole>('SWEETENER');
  const [modScalePctInput, setModScalePctInput] = useState('-75.00');

  useEffect(() => {
    if (
      bootstrap.suppliers.length > 0 &&
      !bootstrap.suppliers.some((s) => s.id === poSupplierId)
    ) {
      setPoSupplierId(bootstrap.suppliers[0]!.id);
    }
    if (
      bootstrap.modifierGroups.length > 0 &&
      !bootstrap.modifierGroups.some((g) => g.id === modTargetGroupId)
    ) {
      setModTargetGroupId(bootstrap.modifierGroups[0]!.id);
    } else if (bootstrap.modifierGroups.length === 0 && modTargetGroupId) {
      setModTargetGroupId('');
    }
    if (
      profileWarehouseVariants.length > 0 &&
      modCompVariantId &&
      !profileWarehouseVariants.some((v) => v.id === modCompVariantId)
    ) {
      setModCompVariantId(profileWarehouseVariants[0]!.id);
    } else if (profileWarehouseVariants.length === 0 && modCompVariantId) {
      setModCompVariantId('');
    }
    if (prepCandidates.length > 0 && !prepCandidates.some((v) => v.id === prepVariantId)) {
      setPrepVariantId(prepCandidates[0]!.id);
    }
    if (purchasableVariants.length > 0 && !purchasableVariants.some((v) => v.id === trVariantId)) {
      setTrVariantId(purchasableVariants[0]!.id);
    }
    if (purchasableVariants.length > 0) {
      setPoLines((prev) => {
        if (prev.length === 0) {
          const first = purchasableVariants[0]!;
          return [
            {
              variantId: first.id,
              qtyInput: '10.000',
              unitCostBahtInput: formatMicroUnitCostForInput(first.defaultPurchaseCostMicroBaht ?? 0, currencyCode),
            },
          ];
        }
        const validSet = new Set(purchasableVariants.map((v) => v.id));
        const needsFix = prev.some((line) => !validSet.has(line.variantId));
        if (!needsFix) return prev;
        const first = purchasableVariants[0]!;
        return prev.map((line) =>
          validSet.has(line.variantId)
            ? line
            : {
              ...line,
              variantId: first.id,
            }
        );
      });
    } else if (poLines.length > 0) {
      setPoLines([]);
    }
  }, [
    bootstrap.catalogDetailed,
    bootstrap.modifierGroups,
    bootstrap.suppliers,
    currencyCode,
    modCompVariantId,
    modTargetGroupId,
    poLines.length,
    poSupplierId,
    prepCandidates,
    prepVariantId,
    purchasableVariants,
    trVariantId,
  ]);

  const handleCreateModifierGroup = async () => {
    if (!modGroupName.trim()) return;
    setBusy(true);
    try {
      const res = await posTransport.upsertModifierGroup({
        name: modGroupName,
        selectionType: modGroupType,
        minSelections: modGroupRequired ? 1 : 0,
      });
      setModGroupName('');
      setModGroupRequired(false);
      setModTargetGroupId(res.group.id);
      await onRefreshState();
      onToast(
        pick(
          `สร้างกลุ่มตัวเลือก "${res.group.name}" สำเร็จ`,
          `ສ້າງກຸ່ມຕົວເລືອກ "${res.group.name}" ສຳເລັດ`,
          `Created modifier group "${res.group.name}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateModifierItem = async () => {
    if (!modItemName.trim() || !modTargetGroupId) return;
    setBusy(true);
    try {
      const priceDeltaSatang = parseMoney(modPriceDeltaBaht || '0');
      const quantityDeltaMilli = parseDecimalStringToScaledInt(modQtyDeltaInput || '0', 3);
      const scaleBasisPoints = parseDecimalStringToScaledInt(modScalePctInput || '0', 2);

      await posTransport.upsertModifierItem({
        modifierGroupId: modTargetGroupId,
        name: modItemName,
        priceDeltaSatang,
        modifierMode: modMode,
        componentVariantId: modMode === 'FIXED_QTY_DELTA' ? (modCompVariantId || null) : null,
        quantityDeltaMilli,
        targetComponentRole: modMode === 'ROLE_SCALE_BPS' ? modRoleTarget : null,
        scaleBasisPoints,
      });
      setModItemName('');
      await onRefreshState();
      onToast(
        pick(
          `เพิ่มตัวเลือกเสริม "${modItemName}" สำเร็จ`,
          `ເພີ່ມຕົວເລືອກເສີມ "${modItemName}" ສຳເລັດ`,
          `Added modifier "${modItemName}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    if (subTab === 'PO_LANDED') {
      void posTransport
        .listPoHistory(outletId)
        .then((r) => {
          if (!cancelled) setPoHistory(r.purchaseOrders);
        })
        .catch(() => {});
      if (bootstrap.profile === 'CONSTRUCTION') {
        void posTransport
          .listVariantUomPacks()
          .then((r) => {
            if (!cancelled) setConstructionUomPacks(r.uomPacks);
          })
          .catch(() => {
            if (!cancelled) setConstructionUomPacks([]);
          });
      }
    } else if (subTab === 'STOCKTAKE_TRANSFER') {
      void posTransport
        .listTransfers()
        .then((r) => {
          if (cancelled) return;
          setTransfersList(r.transfers);
          const secondary = r.outlets.find((o) => o.id !== outletId);
          if (secondary) {
            setTrDestOutletId((prev) => (!prev || prev === outletId ? secondary.id : prev));
          }
        })
        .catch(() => {});
    } else if (subTab === 'LEDGER') {
      void posTransport
        .listInventoryLedger(outletId, ledgerVariantFilter || undefined)
        .then((r) => {
          if (!cancelled) setLedgerRows(r.ledger);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [bootstrap.profile, subTab, ledgerVariantFilter, outletId]);

  const profileMeta = useMemo(
    () => getProfileMeta(bootstrap.profile, locale),
    [bootstrap.profile, locale]
  );
  const profileCopy = useMemo(
    () => getWarehouseProfileCopy(bootstrap.profile, locale),
    [bootstrap.profile, locale]
  );
  const profileWarehouseCategories = useMemo(
    () => getCategoriesForProfile(bootstrap.categories, bootstrap.profile, 'WAREHOUSE'),
    [bootstrap.categories, bootstrap.profile]
  );

  // Ensure sub-tab and category department stay strictly valid for the active store profile
  useEffect(() => {
    const modifiersAllowed = Boolean(bootstrap.featureFlags.enableRoleBasedModifiers);
    const prepAllowed =
      bootstrap.profile === 'HOSPITALITY' || bootstrap.profile === 'HYBRID';
    if (
      (subTab === 'MODIFIERS' && !modifiersAllowed) ||
      (subTab === 'PREP_BUILD' && !prepAllowed)
    ) {
      setSubTab('CATALOG');
    }
    setCatDeptInput(bootstrap.profile === 'HOSPITALITY' ? 'HOSPITALITY' : 'RETAIL');
  }, [bootstrap.featureFlags.enableRoleBasedModifiers, bootstrap.profile, subTab]);

  const handleSelectItemKind = useCallback(
    (nextKind: WarehouseEditorItemKind) => {
      setProdItemKind(nextKind);
      const targetDept: ShopCategoryDepartment =
        nextKind === 'RAW_MATERIAL'
          ? 'RAW_MATERIAL'
          : nextKind === 'MENU'
            ? 'HOSPITALITY'
            : 'RETAIL';
      const matchingCat = getDefaultCategoryForProfile(
        bootstrap.categories,
        bootstrap.profile,
        targetDept
      );
      if (matchingCat) {
        setProdCategoryId(matchingCat.id);
      }

      const allDefaultUnits = new Set(Object.values(profileCopy.defaultUnitByKind));
      if (!prodUnit.trim() || allDefaultUnits.has(prodUnit.trim())) {
        setProdUnit(profileCopy.defaultUnitByKind[nextKind]);
      }

      if (nextKind === 'RAW_MATERIAL') {
        setProdPriceBaht('0');
        setProdIsScale(false);
        setProdActive(true);
        setProdModBindingMode('AUTO');
        setProdModifierGroupIds([]);
        setProdMenuDesc('');
        setProdMenuBadges([]);
        if (!prodUseProduction) {
          setProdIsComposite(false);
        }
      } else if (nextKind === 'RETAIL') {
        if (!prodPriceBaht.trim() || prodPriceBaht.trim() === '0') {
          setProdPriceBaht(isLaos ? '35000' : '55.00');
        }
        setProdIsComposite(false);
        setProdUseProduction(false);
        setProdModBindingMode('AUTO');
        setProdModifierGroupIds([]);
        setProdMenuDesc('');
        setProdMenuBadges([]);
      } else if (nextKind === 'MENU') {
        if (!prodPriceBaht.trim() || prodPriceBaht.trim() === '0') {
          setProdPriceBaht(isLaos ? '35000' : '55.00');
        }
        setProdIsScale(false);
      }
    },
    [
      bootstrap.categories,
      bootstrap.profile,
      isLaos,
      prodPriceBaht,
      prodUnit,
      prodUseProduction,
      profileCopy.defaultUnitByKind,
    ]
  );

  const openCreateProductModal = useCallback(
    (prefillBarcode = '') => {
      const initKind: WarehouseEditorItemKind =
        bootstrap.profile === 'CONSTRUCTION'
          ? 'CONSTRUCTION'
          : bootstrap.profile === 'HOSPITALITY'
            ? 'MENU'
            : 'RETAIL';
      const defaultCat = getDefaultCategoryForProfile(bootstrap.categories, bootstrap.profile);
      const cleanBarcode = prefillBarcode.trim();
      setEditingVariantId(undefined);
      setProdItemKind(initKind);
      setProdName('');
      setProdSku(
        cleanBarcode
          ? `SKU-${cleanBarcode.slice(-6)}`
          : `SKU-${Date.now().toString().slice(-5)}`
      );
      setProdBarcode(cleanBarcode);
      setProdCategoryId(defaultCat?.id ?? bootstrap.categories[0]?.id ?? 'CAT-RETAIL');
      setProdUnit(profileCopy.defaultUnitByKind[initKind]);
      setProdPriceBaht(isLaos ? '35000' : '55.00');
      setProdCostBaht(isLaos ? '18000' : '25.0000');
      setProdInitStock('20.000');
      setProdLowStock('5.000');
      setProdIsComposite(false);
      setProdUseProduction(false);
      setProdIsScale(false);
      setProdActive(true);
      setProdModBindingMode('AUTO');
      setProdModifierGroupIds([]);
      setProdMenuDesc('');
      setProdMenuBadges([]);
      setProdImagePreviewUrl(null);
      setProdImagePendingDataUrl(undefined);
      setInlineCatOpen(false);
      setInlineCatName('');
      setProductModalOpen(true);
      window.setTimeout(() => prodNameInputRef.current?.focus(), 60);
    },
    [bootstrap.categories, bootstrap.profile, isLaos, profileCopy.defaultUnitByKind]
  );

  const openEditProductModal = useCallback(
    (v: CatalogVariantDetailDto) => {
      const dept = getCategoryDepartment({
        id: v.categoryId ?? '',
        kitchenStation: v.kitchenStation,
      });
      const derivedKind: WarehouseEditorItemKind =
        bootstrap.profile === 'CONSTRUCTION'
          ? 'CONSTRUCTION'
          : dept === 'RAW_MATERIAL'
            ? 'RAW_MATERIAL'
            : dept === 'HOSPITALITY' || bootstrap.profile === 'HOSPITALITY'
              ? 'MENU'
              : 'RETAIL';
      setEditingVariantId(v.id);
      setProdItemKind(derivedKind);
      setProdName(v.itemName);
      setProdSku(v.sku);
      setProdBarcode(v.barcode ?? '');
      setProdCategoryId(v.categoryId ?? 'CAT-RETAIL');
      setProdUnit(v.unitName);
      setProdPriceBaht(derivedKind === 'RAW_MATERIAL' ? '0' : moneyInput(v.priceSatang));
      setProdCostBaht(formatMicroUnitCostForInput(v.averageCostMicroBaht ?? 0, currencyCode));
      setProdInitStock('0');
      setProdLowStock(formatMilliUnitsToQtyString(v.lowStockThresholdMilli));
      setProdIsComposite(v.isComposite);
      setProdUseProduction(v.useProduction);
      setProdIsScale(v.isWeightedScale);
      setProdActive(v.active);
      if (Array.isArray(v.modifierGroupIds)) {
        setProdModBindingMode('CUSTOM');
        setProdModifierGroupIds([...v.modifierGroupIds]);
      } else {
        setProdModBindingMode('AUTO');
        setProdModifierGroupIds([]);
      }
      setProdMenuDesc(v.menuDescription ?? '');
      setProdMenuBadges(Array.isArray(v.menuBadges) ? [...v.menuBadges] : []);
      setProdImagePreviewUrl(resolveBackendAssetUrl(v.imageUrl));
      setProdImagePendingDataUrl(undefined);
      setInlineCatOpen(false);
      setInlineCatName('');
      setProductModalOpen(true);
    },
    [bootstrap.profile, currencyCode, moneyInput]
  );

  const handleWarehouseBarcodeLookupOrCreate = useCallback(
    (rawCode: string) => {
      const code = rawCode.trim();
      if (!code) return;
      const matchedInProfile = profileWarehouseVariants.find(
        (v) => v.barcode === code || v.sku.toLowerCase() === code.toLowerCase()
      );
      if (matchedInProfile) {
        openEditProductModal(matchedInProfile);
        onToast(
          pick(
            `พบบาร์โค้ด "${code}" (${matchedInProfile.itemName}) — เปิดหน้าแก้ไขสินค้าแล้ว`,
            `ພົບບາໂຄດ "${code}" (${matchedInProfile.itemName}) — ເປີດໜ້າແກ້ໄຂສິນຄ້າແລ້ວ`,
            `Matched barcode "${code}" (${matchedInProfile.itemName}) — editing item`
          ),
          'success'
        );
      } else {
        const matchedOtherProfile = bootstrap.catalogDetailed.find(
          (v) => v.barcode === code || v.sku.toLowerCase() === code.toLowerCase()
        );
        if (matchedOtherProfile) {
          onToast(
            pick(
              `บาร์โค้ด "${code}" (${matchedOtherProfile.itemName}) อยู่ในโหมดร้านค้าอื่น — สลับโหมดร้านหรือเปิด "รวมทุกโหมด" เพื่อแก้ไข`,
              `ບາໂຄດ "${code}" (${matchedOtherProfile.itemName}) ຢູ່ໃນໂໝດຮ້ານຄ້າອື່ນ`,
              `Barcode "${code}" (${matchedOtherProfile.itemName}) belongs to another store mode`
            ),
            'warn'
          );
          setWarehouseScanInput('');
          return;
        }
        openCreateProductModal(code);
        onToast(
          pick(
            `ยังไม่พบบาร์โค้ด "${code}" ในระบบ — เปิดฟอร์มเพิ่มสินค้าใหม่พร้อมใส่บาร์โค้ดให้แล้ว`,
            `ຍັງບໍ່ພົບບາໂຄດ "${code}" ໃນລະບົບ — ເປີດຟອມເພີ່ມສິນຄ້າໃໝ່ພ້ອມໃສ່ບາໂຄດໃຫ້ແລ້ວ`,
            `Barcode "${code}" not found — opened New Product form with prefilled barcode`
          ),
          'success'
        );
      }
      setWarehouseScanInput('');
    },
    [
      bootstrap.catalogDetailed,
      onToast,
      openCreateProductModal,
      openEditProductModal,
      pick,
      profileWarehouseVariants,
    ]
  );

  // Dedicated USB/Bluetooth Physical Barcode Gun Listener inside Warehouse Catalog & Add/Edit Product Modal
  useEffect(() => {
    whFirstKeySnapshotRef.current = null;
    if (
      cameraModal ||
      confirmDeleteVariant ||
      confirmDeleteCategory ||
      confirmDeleteMod ||
      adjTarget ||
      quickBarcodeTarget
    ) {
      return;
    }
    const listenInModal = productModalOpen;
    const listenInCatalog = !productModalOpen && subTab === 'CATALOG';
    if (!listenInModal && !listenInCatalog) return;

    const settersById: Record<string, React.Dispatch<React.SetStateAction<string>>> = {
      [`${uid}-wh-scan`]: setWarehouseScanInput,
      [`${uid}-catalog-search`]: setCatalogSearch,
      [`${uid}-prod-name`]: setProdName,
      [`${uid}-prod-sku`]: setProdSku,
      [`${uid}-prod-barcode`]: setProdBarcode,
      [`${uid}-prod-price`]: setProdPriceBaht,
      [`${uid}-prod-cost`]: setProdCostBaht,
      [`${uid}-prod-unit`]: setProdUnit,
      [`${uid}-prod-init`]: setProdInitStock,
      [`${uid}-prod-low`]: setProdLowStock,
      [`${uid}-inline-cat-name`]: setInlineCatName,
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) {
        return;
      }

      const activeDialogs =
        typeof document !== 'undefined'
          ? document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')
          : null;
      if (listenInCatalog && activeDialogs && activeDialogs.length > 0) {
        return;
      }
      if (listenInModal && activeDialogs && activeDialogs.length > 1) {
        return;
      }

      const target = e.target as HTMLElement | null;
      const scanAttr = target?.dataset.whBarcodeScan;
      const isAnyCatalogScanTarget =
        scanAttr === 'true' || scanAttr === 'catalog-search';

      // Never intercept typing inside <textarea> or <select> (both catalog tab & product modal)
      if (target && (target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }

      // Inside catalog tab (not modal): ignore typing in normal inputs unless it's the scan bar or catalog search
      if (
        listenInCatalog &&
        target &&
        target.tagName === 'INPUT' &&
        !isAnyCatalogScanTarget
      ) {
        return;
      }

      // Inside ProductVariantEditorModal: never hijack fast keystrokes or Playwright fill() on normal form inputs
      // (only intercept direct barcode scans when focus is on the barcode field or outside inputs).
      if (
        listenInModal &&
        target &&
        target.tagName === 'INPUT' &&
        target.id !== `${uid}-prod-barcode` &&
        !isAnyCatalogScanTarget
      ) {
        return;
      }

      const prePushSnap =
        target instanceof HTMLInputElement
          ? {
            el: target,
            value: target.value,
            selStart: target.selectionStart,
            selEnd: target.selectionEnd,
          }
          : null;

      const buf = whScannerBufferRef.current;
      const { completedBarcode, shouldPreventDefault } = buf.pushKeystroke(
        {
          code: e.code,
          shiftKey: e.shiftKey,
          timestampMs: e.timeStamp || performance.now(),
        },
        () => {
          const snap = whFirstKeySnapshotRef.current;
          whFirstKeySnapshotRef.current = null;
          if (!snap) return;
          const { el, value, selStart, selEnd } = snap;
          if (document.contains(el)) {
            el.value = value;
            if (selStart !== null && selEnd !== null) {
              try {
                el.setSelectionRange(selStart, selEnd);
              } catch {
                // ignore selection errors
              }
              window.setTimeout(() => {
                if (
                  document.contains(el) &&
                  document.activeElement === el &&
                  el.value === value
                ) {
                  try {
                    el.setSelectionRange(selStart, selEnd);
                  } catch {
                    // ignore
                  }
                }
              }, 0);
            }
          }
          const setter = settersById[el.id];
          setter?.(value);
        },
        () => {
          whFirstKeySnapshotRef.current = prePushSnap;
        }
      );

      if (shouldPreventDefault) {
        e.preventDefault();
        e.stopPropagation();
      }

      if (completedBarcode) {
        whFirstKeySnapshotRef.current = null;
        if (listenInModal) {
          setProdBarcode(completedBarcode);
          onToast(
            pick(
              `รับรหัสบาร์โค้ด "${completedBarcode}" จากปืนสแกนเรียบร้อยแล้ว`,
              `ຮັບລະຫັດບາໂຄດ "${completedBarcode}" ຈາກປືນສະແກນຮຽບຮ້ອຍແລ້ວ`,
              `Captured barcode "${completedBarcode}" from scanner`
            ),
            'success'
          );
        } else if (listenInCatalog) {
          handleWarehouseBarcodeLookupOrCreate(completedBarcode);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', handleKeyDown, { capture: true });
  }, [
    adjTarget,
    cameraModal,
    confirmDeleteCategory,
    confirmDeleteMod,
    confirmDeleteVariant,
    handleWarehouseBarcodeLookupOrCreate,
    onToast,
    productModalOpen,
    quickBarcodeTarget,
    subTab,
    uid,
  ]);

  const handleSaveProduct = async () => {
    setBusy(true);
    try {
      const isRaw = prodItemKind === 'RAW_MATERIAL';
      const isMenu = prodItemKind === 'MENU';
      const isConstruction = bootstrap.profile === 'CONSTRUCTION' || prodItemKind === 'CONSTRUCTION';
      const priceSatang = isRaw ? 0 : parseMoney(prodPriceBaht);
      const defaultPurchaseCostMicroBaht = parseDecimalStringToScaledInt(prodCostBaht || '0', 6);
      const initialStockMilli = parseDecimalStringToScaledInt(prodInitStock || '0', 3);
      const lowStockThresholdMilli = parseDecimalStringToScaledInt(prodLowStock || '0', 3);

      const allowPreBuilt =
        Boolean(bootstrap.featureFlags.enableMultiLevelBom) &&
        (bootstrap.profile === 'HOSPITALITY' || bootstrap.profile === 'HYBRID') &&
        (isMenu || isRaw);
      const effectiveUseProduction = allowPreBuilt ? prodUseProduction : false;
      const allowComposite =
        Boolean(bootstrap.featureFlags.enableMultiLevelBom) &&
        (isMenu || isConstruction || (isRaw && effectiveUseProduction));
      const effectiveIsComposite = allowComposite
        ? effectiveUseProduction || prodIsComposite
        : false;
      const effectiveIsWeightedScale =
        Boolean(bootstrap.featureFlags.enableScaleBarcodeParser) &&
        (prodItemKind === 'RETAIL' || isConstruction)
          ? prodIsScale
          : false;
      const allowModifiers =
        Boolean(bootstrap.featureFlags.enableRoleBasedModifiers) && isMenu;
      const allowGuestQr =
        Boolean(bootstrap.featureFlags.enableGuestQrOrdering) && isMenu;

      const saved = await posTransport.upsertCatalogVariant({
        outletId,
        ...(editingVariantId ? { variantId: editingVariantId } : {}),
        itemName: prodName,
        sku: prodSku,
        barcode: prodBarcode || null,
        categoryId: prodCategoryId,
        unitName: prodUnit,
        priceSatang,
        defaultPurchaseCostMicroBaht,
        initialStockMilli,
        lowStockThresholdMilli,
        isComposite: effectiveIsComposite,
        useProduction: effectiveUseProduction,
        isWeightedScale: effectiveIsWeightedScale,
        active: prodActive,
        ...(allowModifiers && prodModBindingMode === 'CUSTOM'
          ? { modifierGroupIds: prodModifierGroupIds }
          : {}),
        ...(allowGuestQr
          ? {
              menuDescription: prodMenuDesc.trim(),
              menuBadges: prodMenuBadges,
            }
          : {}),
        performedByUserId: currentUser.id,
      });

      if (prodImagePendingDataUrl !== undefined) {
        await posTransport.uploadCatalogVariantImage({
          variantId: saved.variant.id,
          dataUrl: prodImagePendingDataUrl,
          actorUserId: currentUser.id,
        });
      }

      setProductModalOpen(false);
      await onRefreshState();
      onToast(
        pick(
          `บันทึกข้อมูลสินค้า "${prodName}" สำเร็จ`,
          `ບັນທຶກຂໍ້ມູນສິນຄ້າ "${prodName}" ສຳເລັດ`,
          `Saved product "${prodName}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleProductPhotoFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressImageFileToDataUrl(file, locale);
      setProdImagePreviewUrl(compressed);
      setProdImagePendingDataUrl(compressed);
      onToast(
        pick(
          'เตรียมรูปภาพสินค้าเรียบร้อย กดบันทึกเพื่อยืนยัน',
          'ກຽມຮູບພາບສິນຄ້າຮຽບຮ້ອຍ ກົດບັນທຶກເພື່ອຢືນຢັນ',
          'Product photo ready — click Save to confirm'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleSaveCategory = async (overrideName?: string, overrideDept?: ShopCategoryDepartment) => {
    const cleanName = (overrideName ?? catNameInput).trim();
    if (!cleanName) {
      onToast(
        pick('กรุณากรอกชื่อหมวดหมู่', 'ກະລຸນາປ້ອນຊື່ໝວດໝູ່', 'Please enter category name'),
        'warn'
      );
      return;
    }
    const targetDept = overrideDept ?? catDeptInput;
    setBusy(true);
    try {
      const res = await posTransport.upsertCategory({
        ...(catEditingId && !overrideName ? { id: catEditingId } : {}),
        name: cleanName,
        displayColor: targetDept === 'RAW_MATERIAL' ? '#5f6368' : '#1a73e8',
        kitchenStation: getDepartmentStationPreset(targetDept),
        sortOrder: targetDept === 'RAW_MATERIAL' ? 50 : 10,
      });
      await onRefreshState();
      if (overrideName) {
        setProdCategoryId(res.category.id);
        setInlineCatName('');
        setInlineCatOpen(false);
      } else {
        setCatEditingId(null);
        setCatNameInput('');
      }
      onToast(
        pick(
          `บันทึกหมวดหมู่ "${res.category.name}" เรียบร้อยแล้ว`,
          `ບັນທຶກໝວດໝູ່ "${res.category.name}" ຮຽບຮ້ອຍແລ້ວ`,
          `Saved category "${res.category.name}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleQuickToggleVariantActive = async (v: CatalogVariantDetailDto) => {
    setBusy(true);
    try {
      const nextActive = !v.active;
      await posTransport.upsertCatalogVariant({
        outletId,
        variantId: v.id,
        itemId: v.itemId,
        itemName: v.itemName,
        variantName: v.variantName,
        categoryId: v.categoryId,
        sku: v.sku,
        barcode: v.barcode,
        unitName: v.unitName,
        priceSatang: v.priceSatang,
        defaultPurchaseCostMicroBaht: v.defaultPurchaseCostMicroBaht ?? 0,
        initialStockMilli: 0,
        lowStockThresholdMilli: v.lowStockThresholdMilli,
        optimalStockMilli: v.optimalStockMilli,
        isComposite: v.isComposite,
        useProduction: v.useProduction,
        isWeightedScale: v.isWeightedScale,
        active: nextActive,
        performedByUserId: currentUser.id,
      });
      await onRefreshState();
      onToast(
        nextActive
          ? pick(
            `เปิดขาย "${v.itemName}" บนหน้าจอ POS อีกครั้งแล้ว`,
            `ເປີດຂາຍ "${v.itemName}" ເທິງໜ້າຈໍ POS ອີກຄັ້ງແລ້ວ`,
            `Re-enabled "${v.itemName}" on POS register`
          )
          : pick(
            `พักการขาย "${v.itemName}" ชั่วคราวแล้ว (ซ่อนจากหน้าขาย POS)`,
            `ພັກການຂາຍ "${v.itemName}" ຊົ່ວຄາວແລ້ວ (ຊ່ອນຈາກໜ້າຂາຍ POS)`,
            `Paused "${v.itemName}" (hidden from POS register)`
          ),
        nextActive ? 'success' : 'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmAdjustment = async () => {
    if (!adjTarget) return;
    setBusy(true);
    try {
      const deltaMilli = parseDecimalStringToScaledInt(adjDeltaInput, 3);
      await posTransport.adjustStock({
        outletId,
        variantId: adjTarget.id,
        quantityDeltaMilli: deltaMilli,
        reason: adjReason,
        performedByUserId: currentUser.id,
      });
      setAdjTarget(null);
      await onRefreshState();
      onToast(
        pick(
          `ปรับปรุงสต็อก ${adjTarget.itemName} บันทึกลงสมุดบัญชีสำเร็จ`,
          `ປັບປຸງສະຕັອກ ${adjTarget.itemName} ບັນທຶກລົງປຶ້ມບັນຊີສຳເລັດ`,
          `Adjusted stock for ${adjTarget.itemName} in ledger`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const buildParsedPoPayload = () => {
    const items = poLines.map((l) => {
      const qtyMilli = parseDecimalStringToScaledInt(l.qtyInput, 3);
      const costMicro = parseDecimalStringToScaledInt(l.unitCostBahtInput, 6);
      return {
        variantId: l.variantId,
        ...(l.uomPackId ? { uomPackId: l.uomPackId } : {}),
        orderedQtyMilli: qtyMilli,
        receivedQtyMilli: qtyMilli,
        baseUnitCostMicroBaht: costMicro,
      };
    });
    const landedCosts = poLandedCosts
      .map((c) => ({
        costType: c.costType,
        description: c.description,
        amountSatang: parseMoney(c.amountBahtInput || '0'),
      }))
      .filter((c) => c.amountSatang > 0);
    return { items, landedCosts };
  };

  const handlePreviewPo = async () => {
    setBusy(true);
    try {
      const { items, landedCosts } = buildParsedPoPayload();
      const res = await posTransport.previewPurchaseOrder({
        outletId,
        supplierId: poSupplierId,
        items,
        landedCosts,
      });
      setPoPreviewLines(res.lines);
      onToast(
        pick(
          'คำนวณปันส่วนค่าขนส่งแฝง (Largest Remainder i128) สำเร็จ',
          'ຄຳນວນປັນສ່ວນຄ່າຂົນສົ່ງແຝງ (Largest Remainder i128) ສຳເລັດ',
          'Calculated landed cost allocation (Largest Remainder i128)'
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReceivePo = async () => {
    setBusy(true);
    try {
      const { items, landedCosts } = buildParsedPoPayload();
      const res = await posTransport.receivePurchaseOrder({
        outletId,
        supplierId: poSupplierId,
        createdByUserId: currentUser.id,
        items,
        landedCosts,
      });
      setPoPreviewLines(null);
      const poBarcodeItems: BarcodeQueueEntry[] = items
        .map((it) => ({
          variantId: it.variantId,
          copies: Math.max(1, Math.min(200, Math.round(it.receivedQtyMilli / 1_000) || 1)),
        }))
        .filter((it) => it.copies > 0);
      setLastReceivedPoBatch({
        poNumber: res.poNumber,
        items: poBarcodeItems,
      });
      const hist = await posTransport.listPoHistory(outletId);
      setPoHistory(hist.purchaseOrders);
      await onRefreshState();
      onToast(
        pick(
          `รับสินค้าเข้าคลังเลขที่ ${res.poNumber} พร้อมคำนวณ MAC ใหม่สำเร็จ`,
          `ຮັບສິນຄ້າເຂົ້າສາງເລກທີ ${res.poNumber} ພ້ອມຄຳນວນ MAC ໃໝ່ສຳເລັດ`,
          `Received PO ${res.poNumber} & recalculated MAC`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handlePrepBuild = async () => {
    setBusy(true);
    try {
      const qtyMilli = parseDecimalStringToScaledInt(prepQtyInput, 3);
      const res = await posTransport.executePrepBuild({
        outletId,
        compositeVariantId: prepVariantId,
        builtQtyMilli: qtyMilli,
        performedByUserId: currentUser.id,
      });
      await onRefreshState();
      onToast(
        `${pick('ต้ม/ผลิตชุดเตรียมขายสำเร็จ', 'ຜະລິດຊຸດກຽມຂາຍສຳເລັດ', 'Prep batch built')} (+${formatMilliUnitsToQtyString(res.builtQtyMilli)} · MAC ${unitCost(res.batchUnitCostMicroBaht)})`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleExecuteStocktake = async () => {
    const entries = Object.entries(stocktakeInputs).filter(([, v]) => v.trim() !== '');
    if (entries.length === 0) {
      onToast(
        pick(
          'กรุณากรอกยอดนับจริงอย่างน้อย 1 รายการในตารางตรวจนับสต็อก',
          'ກະລຸນາປ້ອນຍອດນັບຈິງຢ່າງໜ້ອຍ 1 ລາຍການໃນຕາຕະລາງກວດນັບສະຕັອກ',
          'Enter counted quantity for at least 1 stocktake row'
        ),
        'warn'
      );
      return;
    }
    setBusy(true);
    try {
      const items = entries.map(([variantId, val]) => ({
        variantId,
        countedStockMilli: parseDecimalStringToScaledInt(val, 3),
      }));
      const res = await posTransport.executeStocktake({
        outletId,
        createdByUserId: currentUser.id,
        items,
      });
      setStocktakeInputs({});
      await onRefreshState();
      onToast(
        `${pick('บันทึกใบตรวจนับสต็อก', 'ບັນທຶກໃບກວດນັບສະຕັອກ', 'Saved stocktake')} ${res.countNumber} (${pick('ผลต่างรวม', 'ຜົນຕ່າງລວມ', 'Variance')} ${money(res.totalVarianceSatang)})`,
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateBranchOutlet = async () => {
    if (!newOutletCode.trim() || !newOutletName.trim()) return;
    setBusy(true);
    try {
      const res = await posTransport.registerOutlet({
        code: newOutletCode,
        name: newOutletName,
        isWarehouse: false,
      });
      await onRefreshState();
      const created = res.outlets.find((o) => o.id !== 'OUTLET-HQ');
      if (created) setTrDestOutletId(created.id);
      onToast(
        pick(
          `เปิดสาขาปลายทาง ${newOutletName} สำเร็จ`,
          `ເປີດສາຂາປາຍທາງ ${newOutletName} ສຳເລັດ`,
          `Created destination branch "${newOutletName}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDispatchTransfer = async () => {
    if (!trDestOutletId) {
      onToast(
        pick(
          'กรุณาสร้างหรือเลือกสาขาปลายทางก่อนส่งโอนสต็อก',
          'ກະລຸນາສ້າງ ຫຼື ເລືອກສາຂາປາຍທາງກ່ອນສົ່ງໂອນສະຕັອກ',
          'Create or select a destination branch before transferring stock'
        ),
        'warn'
      );
      return;
    }
    setBusy(true);
    try {
      const qtyMilli = parseDecimalStringToScaledInt(trQtyInput, 3);
      const res = await posTransport.dispatchTransfer({
        sourceOutletId: outletId,
        destinationOutletId: trDestOutletId,
        dispatchedByUserId: currentUser.id,
        items: [{ variantId: trVariantId, quantityMilli: qtyMilli }],
      });
      const trData = await posTransport.listTransfers();
      setTransfersList(trData.transfers);
      await onRefreshState();
      onToast(
        pick(
          `ตัดจ่ายใบโอนย้ายสาขา ${res.transferNumber} (IN_TRANSIT) สำเร็จ`,
          `ຕັດຈ່າຍໃບໂອນຍ້າຍສາຂາ ${res.transferNumber} (IN_TRANSIT) ສຳເລັດ`,
          `Dispatched inter-branch transfer ${res.transferNumber} (IN_TRANSIT)`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleReceiveTransfer = async (transferOrderId: string, transferNo: string) => {
    setBusy(true);
    try {
      await posTransport.receiveTransfer({
        transferOrderId,
        receivedByUserId: currentUser.id,
      });
      const trData = await posTransport.listTransfers();
      setTransfersList(trData.transfers);
      await onRefreshState();
      onToast(
        pick(
          `สาขาปลายทางกดรับสต็อกใบโอน ${transferNo} (COMPLETED) สำเร็จ`,
          `ສາຂາປາຍທາງກົດຮັບສະຕັອກໃບໂອນ ${transferNo} (COMPLETED) ສຳເລັດ`,
          `Destination branch received transfer ${transferNo} (COMPLETED)`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const profileScopedCatalog = useMemo(
    () =>
      showOtherProfileItems
        ? bootstrap.catalogDetailed
        : bootstrap.catalogDetailed.filter((v) =>
          isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
        ),
    [bootstrap.catalogDetailed, bootstrap.profile, showOtherProfileItems]
  );

  const otherProfileItemsCount = useMemo(
    () =>
      bootstrap.catalogDetailed.filter(
        (v) => !isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE')
      ).length,
    [bootstrap.catalogDetailed, bootstrap.profile]
  );

  const lowStockCount = profileScopedCatalog.filter(
    (v) => (!v.isComposite || v.useProduction) && v.inStockMilli <= v.lowStockThresholdMilli
  ).length;
  const pausedCount = profileScopedCatalog.filter((v) => !v.active).length;

  const filteredCatalog = profileScopedCatalog.filter((item) => {
    if (catalogFilterMode === 'LOW_STOCK') {
      const isLow =
        (!item.isComposite || item.useProduction) &&
        item.inStockMilli <= item.lowStockThresholdMilli;
      if (!isLow) return false;
    } else if (catalogFilterMode === 'PAUSED') {
      if (item.active) return false;
    }

    if (!catalogSearch.trim()) return true;
    const q = catalogSearch.trim().toLowerCase();
    return (
      item.itemName.toLowerCase().includes(q) ||
      item.sku.toLowerCase().includes(q) ||
      (item.barcode ?? '').toLowerCase().includes(q)
    );
  });

  const pendingMobileDraftsCount = pendingStaffDraftsCount ?? bootstrap.staffPendingDraftsCount ?? 0;

  const visibleWarehouseTabs = [
    { id: 'CATALOG' as const, label: t('wms.tab.catalog'), icon: Boxes, visible: true, badge: undefined as number | undefined },
    {
      id: 'MOBILE_DRAFTS' as const,
      label: pick('รายการร่างจากมือถือ', 'ລາຍການຮ່າງຈາກມືຖື', 'Mobile Drafts'),
      icon: Smartphone,
      visible: true,
      badge: pendingMobileDraftsCount > 0 ? pendingMobileDraftsCount : undefined,
    },
    {
      id: 'CATEGORIES' as const,
      label: t('wms.tab.categories'),
      icon: Tag,
      visible: true,
      badge: undefined as number | undefined,
    },
    {
      id: 'MODIFIERS' as const,
      label: t('wms.tab.modifiers'),
      icon: SlidersHorizontal,
      visible: Boolean(bootstrap.featureFlags.enableRoleBasedModifiers),
      badge: undefined as number | undefined,
    },
    { id: 'PO_LANDED' as const, label: t('wms.tab.po'), icon: Truck, visible: true, badge: undefined as number | undefined },
    {
      id: 'PREP_BUILD' as const,
      label: t('wms.tab.prep'),
      icon: Factory,
      visible: bootstrap.profile === 'HOSPITALITY' || bootstrap.profile === 'HYBRID',
      badge: undefined as number | undefined,
    },
    {
      id: 'STOCKTAKE_TRANSFER' as const,
      label: t('wms.tab.stocktake'),
      icon: ArrowLeftRight,
      visible: true,
      badge: undefined as number | undefined,
    },
    {
      id: 'BARCODE_PRINT' as const,
      label: t('wms.tab.barcodes'),
      icon: Printer,
      visible: true,
      badge: undefined as number | undefined,
    },
    {
      id: 'LEDGER' as const,
      label: t('wms.tab.ledger'),
      icon: FileSpreadsheet,
      visible: true,
      badge: undefined as number | undefined,
    },
  ].filter((tab) => tab.visible);

  const visibleWarehouseTabIds = visibleWarehouseTabs.map((tab) => tab.id);

  return (
    <div className="space-y-5">
      {/* Dedicated Workspace Header Row (<h1> Landmark + Contextual CTA — never wraps awkwardly below 8 tabs!) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-google-display text-[20px] font-semibold tracking-[-0.2px] text-ink">
            {t('nav.warehouse')}
          </h1>
          <p className="text-xs text-ink-muted mt-0.5">{profileCopy.workspaceSubtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {subTab === 'LEDGER' ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-xs font-semibold ${bootstrap.ledgerInvariant.valid
                  ? 'border-success/25 bg-success-soft text-success'
                  : 'border-danger/30 bg-danger-soft text-danger'
                }`}
            >
              {bootstrap.ledgerInvariant.valid
                ? pick('Ledger Conservation: 100% ตรงกัน', 'Ledger Conservation: 100% ຕົງກັນ', 'Ledger Conservation: 100% Exact')
                : pick(
                  `พบส่วนต่าง ${bootstrap.ledgerInvariant.mismatches.length} รายการ`,
                  `ພົບສ່ວນຕ່າງ ${bootstrap.ledgerInvariant.mismatches.length} ລາຍການ`,
                  `${bootstrap.ledgerInvariant.mismatches.length} ledger mismatch(es)`
                )}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => openCreateProductModal('')}
              className={`flex h-10 items-center gap-2 rounded-full bg-primary px-5 font-google-display text-xs font-semibold tracking-[0.2px] text-white shadow-xs hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <PackagePlus className="h-4 w-4" aria-hidden="true" />
              <span>{profileMeta.newItemButtonLabel}</span>
            </button>
          )}
        </div>
      </div>

      {/* Clean Full-Width Single-Row WAI-ARIA WMS Sub-Navigation */}
      <div className="border-b border-hairline/80">
        <div
          className="flex items-center gap-1 overflow-x-auto no-scrollbar"
          role="tablist"
          aria-label={pick('หมวดหมู่คลังสินค้าและจัดซื้อ', 'ໝວດໝູ່ສາງສິນຄ້າ ແລະ ຈັດຊື້', 'Warehouse & Purchasing Tabs')}
          onKeyDown={(e) =>
            handleTabListKeyDown(e, visibleWarehouseTabIds, subTab, setSubTab, 'wms')
          }
        >
          {visibleWarehouseTabs.map((tab) => {
            const Icon = tab.icon;
            const active = subTab === tab.id;
            return (
              <button
                key={tab.id}
                id={`wms-tab-${tab.id}`}
                type="button"
                role="tab"
                aria-selected={active}
                aria-controls={`wms-panel-${tab.id}`}
                tabIndex={active ? 0 : -1}
                onClick={() => setSubTab(tab.id)}
                className={`relative flex h-11 items-center gap-1.5 px-3 font-google-display text-[13.5px] font-semibold tracking-[0.1px] whitespace-nowrap ${UI_INTERACTION.focusButton} ${active ? 'text-primary' : 'text-ink-muted hover:text-ink'
                  }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-primary' : ''}`} aria-hidden="true" />
                <span>{tab.label}</span>
                {tab.badge !== undefined && (
                  <span className="inline-flex min-w-[20px] items-center justify-center rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold leading-none text-white tabular-nums-google">
                    {tab.badge}
                  </span>
                )}
                {active && (
                  <span className="absolute bottom-0 left-0 right-0 h-[3px] rounded-t-full bg-primary" />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* CONSTRUCTION MODE TOOLS: Specs, Yard Bins, Multi-UOM, 3-Tier, Bulk Pricing & Pending Pickup Helper */}
      {bootstrap.profile === 'CONSTRUCTION' && (
        <ConstructionWarehousePanel
          outletId={outletId}
          bootstrap={bootstrap}
          currentUser={currentUser}
          showStocktakePendingBanner={subTab === 'STOCKTAKE_TRANSFER'}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      {/* TAB 1: MASTER CATALOG & STOCK LEVELS (SHOP-SEPARATED + SCAN-TO-ADD + PHOTOS + DELETE) */}
      <WarehouseCatalogTab
        bootstrapProfile={bootstrap.profile}
        busy={busy}
        catalogFilterMode={catalogFilterMode}
        catalogSearch={catalogSearch}
        filteredCatalog={filteredCatalog}
        handleQuickToggleVariantActive={handleQuickToggleVariantActive}
        handleWarehouseBarcodeLookupOrCreate={handleWarehouseBarcodeLookupOrCreate}
        lowStockCount={lowStockCount}
        openEditProductModal={openEditProductModal}
        otherProfileItemsCount={otherProfileItemsCount}
        outletId={outletId}
        pausedCount={pausedCount}
        profileMeta={profileMeta}
        profileScopedCatalog={profileScopedCatalog}
        setAdjDeltaInput={setAdjDeltaInput}
        setAdjTarget={setAdjTarget}
        setCameraModal={setCameraModal}
        setCatalogFilterMode={setCatalogFilterMode}
        setCatalogSearch={setCatalogSearch}
        setConfirmDeleteVariant={setConfirmDeleteVariant}
        setQuickBarcodeTarget={setQuickBarcodeTarget}
        setShowOtherProfileItems={setShowOtherProfileItems}
        setWarehouseScanInput={setWarehouseScanInput}
        showOtherProfileItems={showOtherProfileItems}
        subTab={subTab}
        uid={uid}
        unitCost={unitCost}
        warehouseScanInput={warehouseScanInput}
      />

      {/* TAB 1.2: CUSTOM CATEGORY MANAGER (SEPARATED BY SHOP DEPARTMENT) */}
      <WarehouseCategoriesTab
        bootstrap={bootstrap}
        busy={busy}
        catDeptInput={catDeptInput}
        catEditingId={catEditingId}
        catNameInput={catNameInput}
        handleSaveCategory={handleSaveCategory}
        profileWarehouseCategories={profileWarehouseCategories}
        setCatDeptInput={setCatDeptInput}
        setCatEditingId={setCatEditingId}
        setCatNameInput={setCatNameInput}
        setConfirmDeleteCategory={setConfirmDeleteCategory}
        subTab={subTab}
        uid={uid}
      />

      {/* TAB 1.5: MODIFIER GROUPS & ITEMS CRUD */}
      <WarehouseModifiersTab
        bootstrap={bootstrap}
        busy={busy}
        currencyCode={currencyCode}
        handleCreateModifierGroup={handleCreateModifierGroup}
        handleCreateModifierItem={handleCreateModifierItem}
        modCompVariantId={modCompVariantId}
        modGroupName={modGroupName}
        modGroupRequired={modGroupRequired}
        modGroupType={modGroupType}
        modItemName={modItemName}
        modMode={modMode}
        modPriceDeltaBaht={modPriceDeltaBaht}
        modQtyDeltaInput={modQtyDeltaInput}
        modRoleTarget={modRoleTarget}
        modScalePctInput={modScalePctInput}
        modTargetGroupId={modTargetGroupId}
        setConfirmDeleteMod={setConfirmDeleteMod}
        setModCompVariantId={setModCompVariantId}
        setModGroupName={setModGroupName}
        setModGroupRequired={setModGroupRequired}
        setModGroupType={setModGroupType}
        setModItemName={setModItemName}
        setModMode={setModMode}
        setModPriceDeltaBaht={setModPriceDeltaBaht}
        setModQtyDeltaInput={setModQtyDeltaInput}
        setModRoleTarget={setModRoleTarget}
        setModScalePctInput={setModScalePctInput}
        setModTargetGroupId={setModTargetGroupId}
        subTab={subTab}
        uid={uid}
      />

      {/* TAB 2: PURCHASE ORDER & EXACT LANDED COST APPORTIONMENT */}
      <WarehousePurchaseOrderTab
        bootstrap={bootstrap}
        busy={busy}
        constructionUomPacks={constructionUomPacks}
        currencyCode={currencyCode}
        handlePreviewPo={handlePreviewPo}
        handleReceivePo={handleReceivePo}
        isLaos={isLaos}
        lastReceivedPoBatch={lastReceivedPoBatch}
        onRefreshState={onRefreshState}
        onToast={onToast}
        poHistory={poHistory}
        poLandedCosts={poLandedCosts}
        poLines={poLines}
        poPreviewLines={poPreviewLines}
        poSupplierId={poSupplierId}
        purchasableVariants={purchasableVariants}
        setBarcodeQueue={setBarcodeQueue}
        setPoLandedCosts={setPoLandedCosts}
        setPoLines={setPoLines}
        setPoSupplierId={setPoSupplierId}
        setSubTab={setSubTab}
        subTab={subTab}
        unitCost={unitCost}
      />

      {/* TAB 3: BATCH PREP PRODUCTION */}
      <WarehousePrepBuildTab
        busy={busy}
        handlePrepBuild={handlePrepBuild}
        prepCandidates={prepCandidates}
        prepQtyInput={prepQtyInput}
        prepVariantId={prepVariantId}
        setPrepQtyInput={setPrepQtyInput}
        setPrepVariantId={setPrepVariantId}
        subTab={subTab}
        uid={uid}
      />

      {/* TAB 4: PHYSICAL STOCKTAKE & INTER-OUTLET TRANSFERS */}
      <WarehouseStocktakeTransferTab
        bootstrap={bootstrap}
        busy={busy}
        handleCreateBranchOutlet={handleCreateBranchOutlet}
        handleDispatchTransfer={handleDispatchTransfer}
        handleExecuteStocktake={handleExecuteStocktake}
        handleReceiveTransfer={handleReceiveTransfer}
        newOutletCode={newOutletCode}
        newOutletName={newOutletName}
        outletId={outletId}
        purchasableVariants={purchasableVariants}
        setNewOutletCode={setNewOutletCode}
        setNewOutletName={setNewOutletName}
        setStocktakeInputs={setStocktakeInputs}
        setTrDestOutletId={setTrDestOutletId}
        setTrQtyInput={setTrQtyInput}
        setTrVariantId={setTrVariantId}
        stocktakeInputs={stocktakeInputs}
        subTab={subTab}
        transfersList={transfersList}
        trDestOutletId={trDestOutletId}
        trQtyInput={trQtyInput}
        trVariantId={trVariantId}
        uid={uid}
      />

      {/* TAB 5: BARCODE LABEL PRINTING WORKSPACE */}
      {subTab === 'BARCODE_PRINT' && (
        <BarcodeLabelPrintWorkspace
          outletId={outletId}
          bootstrap={bootstrap}
          currentUser={currentUser}
          queueEntries={barcodeQueue}
          setQueueEntries={setBarcodeQueue}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      {/* TAB: STAFF MOBILE BARCODE DRAFTS & QR PAIRING */}
      {subTab === 'MOBILE_DRAFTS' && (
        <WarehouseStaffDraftsTab
          bootstrap={bootstrap}
          currentUser={currentUser}
          onPendingCountChange={onPendingStaffDraftsCountChange}
          onRefreshState={onRefreshState}
          onToast={onToast}
        />
      )}

      {/* TAB 6: IMMUTABLE DOUBLE-ENTRY AUDIT LEDGER */}
      <WarehouseLedgerTab
        bootstrap={bootstrap}
        ledgerRows={ledgerRows}
        ledgerVariantFilter={ledgerVariantFilter}
        setLedgerVariantFilter={setLedgerVariantFilter}
        subTab={subTab}
        unitCost={unitCost}
      />

      {/* MODAL: CREATE / EDIT PRODUCT VARIANT */}
      <ProductVariantEditorModal
        bootstrap={bootstrap}
        busy={busy}
        cameraModal={cameraModal}
        confirmDeleteVariant={confirmDeleteVariant}
        currencyCode={currencyCode}
        deletingVariant={deletingVariant}
        editingVariantId={editingVariantId}
        handleProductPhotoFileSelect={handleProductPhotoFileSelect}
        handleSaveCategory={handleSaveCategory}
        handleSaveProduct={handleSaveProduct}
        handleSelectItemKind={handleSelectItemKind}
        inlineCatName={inlineCatName}
        inlineCatOpen={inlineCatOpen}
        prodActive={prodActive}
        prodBarcode={prodBarcode}
        prodCategoryId={prodCategoryId}
        prodCostBaht={prodCostBaht}
        prodImageFileInputRef={prodImageFileInputRef}
        prodImagePreviewUrl={prodImagePreviewUrl}
        prodInitStock={prodInitStock}
        prodIsComposite={prodIsComposite}
        prodIsScale={prodIsScale}
        prodItemKind={prodItemKind}
        prodLowStock={prodLowStock}
        prodMenuBadges={prodMenuBadges}
        prodMenuDesc={prodMenuDesc}
        prodModBindingMode={prodModBindingMode}
        prodModifierGroupIds={prodModifierGroupIds}
        prodName={prodName}
        prodNameInputRef={prodNameInputRef}
        prodPriceBaht={prodPriceBaht}
        prodSku={prodSku}
        productModalOpen={productModalOpen}
        prodUnit={prodUnit}
        prodUseProduction={prodUseProduction}
        profileMeta={profileMeta}
        profileWarehouseCategories={profileWarehouseCategories}
        setCameraModal={setCameraModal}
        setConfirmDeleteVariant={setConfirmDeleteVariant}
        setInlineCatName={setInlineCatName}
        setInlineCatOpen={setInlineCatOpen}
        setProdActive={setProdActive}
        setProdBarcode={setProdBarcode}
        setProdCategoryId={setProdCategoryId}
        setProdCostBaht={setProdCostBaht}
        setProdImagePendingDataUrl={setProdImagePendingDataUrl}
        setProdImagePreviewUrl={setProdImagePreviewUrl}
        setProdInitStock={setProdInitStock}
        setProdIsComposite={setProdIsComposite}
        setProdIsScale={setProdIsScale}
        setProdLowStock={setProdLowStock}
        setProdMenuBadges={setProdMenuBadges}
        setProdMenuDesc={setProdMenuDesc}
        setProdModBindingMode={setProdModBindingMode}
        setProdModifierGroupIds={setProdModifierGroupIds}
        setProdName={setProdName}
        setProdPriceBaht={setProdPriceBaht}
        setProdSku={setProdSku}
        setProductModalOpen={setProductModalOpen}
        setProdUnit={setProdUnit}
        setProdUseProduction={setProdUseProduction}
        setQuickBarcodeTarget={setQuickBarcodeTarget}
        uid={uid}
      />

      {/* MODAL: QUICK STOCK ADJUSTMENT */}
      <QuickStockAdjustModal
        adjDeltaInput={adjDeltaInput}
        adjReason={adjReason}
        adjTarget={adjTarget}
        busy={busy}
        handleConfirmAdjustment={handleConfirmAdjustment}
        setAdjDeltaInput={setAdjDeltaInput}
        setAdjReason={setAdjReason}
        setAdjTarget={setAdjTarget}
        uid={uid}
      />

      <QuickBarcodePrintModal
        open={Boolean(quickBarcodeTarget)}
        outletId={outletId}
        variant={
          quickBarcodeTarget
            ? bootstrap.catalogDetailed.find((v) => v.id === quickBarcodeTarget.id) ??
            quickBarcodeTarget
            : null
        }
        bootstrap={bootstrap}
        currentUser={currentUser}
        onClose={() => setQuickBarcodeTarget(null)}
        onAddToBatchQueue={(entry) => {
          setBarcodeQueue((prev) => upsertBarcodeQueueEntry(prev, entry));
        }}
        onRefreshState={onRefreshState}
        onToast={onToast}
      />

      {cameraModal && (
        <Suspense fallback={null}>
          <BarcodeCameraScannerModal
            open={true}
            mode={cameraModal.mode}
            onClose={() => setCameraModal(null)}
            onBarcodeDetected={(code) => {
              if (cameraModal.target === 'MODAL_BARCODE') {
                setProdBarcode(code);
                onToast(
                  pick(`สแกนบาร์โค้ด "${code}" จากกล้องสำเร็จ`, `ສະແກນບາໂຄດ "${code}" ຈາກກ້ອງສຳເລັດ`, `Scanned barcode "${code}"`),
                  'success'
                );
              } else {
                handleWarehouseBarcodeLookupOrCreate(code);
              }
            }}
            onPhotoCaptured={(dataUrl) => {
              setProdImagePreviewUrl(dataUrl);
              setProdImagePendingDataUrl(dataUrl);
              onToast(
                pick('ถ่ายรูปภาพสินค้าสำเร็จ กดบันทึกเพื่อยืนยัน', 'ຖ່າຍຮູບສິນຄ້າສຳເລັດ ກົດບັນທຶກເພື່ອຢືນຢັນ', 'Photo captured — click Save to confirm'),
                'success'
              );
            }}
          />
        </Suspense>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteVariant)}
        title={pick(
          `ยืนยันลบสินค้า "${confirmDeleteVariant?.itemName ?? ''}" ออกจากระบบ?`,
          `ຢືນຢັນລຶບສິນຄ້າ "${confirmDeleteVariant?.itemName ?? ''}" ອອກຈາກລະບົບ?`,
          `Delete product "${confirmDeleteVariant?.itemName ?? ''}"?`
        )}
        description={pick(
          'ระบบจะลบสินค้านี้ออกจากหน้าขาย POS และทะเบียนคลังทันที ปลดล็อกรหัสบาร์โค้ด/SKU ให้ใช้งานใหม่ได้ และปรับสมดุลสมุดบัญชีสต็อกให้ตรงตามมาตรฐาน 100%',
          'ລະບົບຈະລຶບສິນຄ້ານີ້ອອກຈາກໜ້າຂາຍ POS ແລະ ທະບຽນສາງທັນທີ, ປົດລັອກລະຫັດບາໂຄດ/SKU ແລະ ປັບສົມດຸນປຶ້ມບັນຊີສະຕັອກ 100%',
          'Removes this item from POS and Warehouse, frees its SKU/barcode for reuse, and keeps ledger conservation intact'
        )}
        confirmLabel={pick('ยืนยันลบสินค้า', 'ຢືນຢັນລຶບສິນຄ້າ', 'Delete Product')}
        tone="danger"
        busy={deletingVariant}
        onCancel={() => {
          if (!deletingVariant) setConfirmDeleteVariant(null);
        }}
        onConfirm={() => {
          if (!confirmDeleteVariant) return;
          setDeletingVariant(true);
          void posTransport
            .deleteCatalogVariant({
              variantId: confirmDeleteVariant.id,
              performedByUserId: currentUser.id,
            })
            .then(async (res) => {
              setProductModalOpen(false);
              setEditingVariantId(undefined);
              await onRefreshState();
              onToast(
                res.mode === 'HARD_DELETED'
                  ? pick(
                    `ลบสินค้า "${confirmDeleteVariant.itemName}" ออกจากฐานข้อมูลเรียบร้อยแล้ว`,
                    `ລຶບສິນຄ້າ "${confirmDeleteVariant.itemName}" ອອກຈາກຖານຂໍ້ມູນຮຽບຮ້ອຍແລ້ວ`,
                    `Deleted "${confirmDeleteVariant.itemName}" from catalog`
                  )
                  : pick(
                    `ลบสินค้า "${confirmDeleteVariant.itemName}" ออกจากคลังและปลดล็อกบาร์โค้ดแล้ว (คงประวัติบัญชีเดิมไว้ 100%)`,
                    `ລຶບສິນຄ້າ "${confirmDeleteVariant.itemName}" ອອກຈາກສາງ ແລະ ປົດລັອກບາໂຄດແລ້ວ (ຮັກສາປະຫວັດບັນຊີເດີມໄວ້ 100%)`,
                    `Archived "${confirmDeleteVariant.itemName}" and freed barcode (historical ledger preserved)`
                  ),
                'warn'
              );
            })
            .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'))
            .finally(() => {
              setDeletingVariant(false);
              setConfirmDeleteVariant(null);
            });
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteCategory)}
        title={pick(
          `ยืนยันลบหมวดหมู่ "${confirmDeleteCategory?.name ?? ''}"?`,
          `ຢືນຢັນລຶບໝວດໝູ່ "${confirmDeleteCategory?.name ?? ''}"?`,
          `Delete category "${confirmDeleteCategory?.name ?? ''}"?`
        )}
        description={pick(
          'หมวดหมู่ที่ไม่มีสินค้าใช้งานอยู่จะถูกลบออกทันที หากยังมีสินค้าอยู่ในหมวดหมู่นี้กรุณาย้ายหรือลบสินค้าก่อน',
          'ໝວດໝູ່ທີ່ບໍ່ມີສິນຄ້າໃຊ້ງານຢູ່ຈະຖືກລຶບອອກທັນທີ ຫາກຍັງມີສິນຄ້າຢູ່ກະລຸນາຍ້າຍ ຫຼື ລຶບສິນຄ້າກ່ອນ',
          'Empty categories will be permanently deleted; move or delete assigned items first if any remain'
        )}
        confirmLabel={pick('ยืนยันลบหมวดหมู่', 'ຢືນຢັນລຶບໝວດໝູ່', 'Delete Category')}
        tone="danger"
        busy={deletingCategory}
        onCancel={() => {
          if (!deletingCategory) setConfirmDeleteCategory(null);
        }}
        onConfirm={() => {
          if (!confirmDeleteCategory) return;
          setDeletingCategory(true);
          void posTransport
            .deleteCategory(confirmDeleteCategory.id)
            .then(async () => {
              await onRefreshState();
              onToast(
                pick(
                  `ลบหมวดหมู่ "${confirmDeleteCategory.name}" เรียบร้อยแล้ว`,
                  `ລຶບໝວດໝູ່ "${confirmDeleteCategory.name}" ຮຽບຮ້ອຍແລ້ວ`,
                  `Deleted category "${confirmDeleteCategory.name}"`
                ),
                'warn'
              );
            })
            .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'))
            .finally(() => {
              setDeletingCategory(false);
              setConfirmDeleteCategory(null);
            });
        }}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteMod)}
        title={
          confirmDeleteMod?.kind === 'group'
            ? pick(
              `ยืนยันลบกลุ่มตัวเลือก "${confirmDeleteMod.name}"?`,
              `ຢືນຢັນລຶບກຸ່ມຕົວເລືອກ "${confirmDeleteMod.name}"?`,
              `Delete modifier group "${confirmDeleteMod.name}"?`
            )
            : pick(
              `ยืนยันลบตัวเลือก "${confirmDeleteMod?.name ?? ''}"?`,
              `ຢືນຢັນລຶບຕົວເລືອກ "${confirmDeleteMod?.name ?? ''}"?`,
              `Delete modifier option "${confirmDeleteMod?.name ?? ''}"?`
            )
        }
        description={
          confirmDeleteMod?.kind === 'group'
            ? pick(
              'ตัวเลือกย่อยทั้งหมดภายในกลุ่มนี้จะถูกลบออกจากหน้าจอขาย POS ด้วย',
              'ຕົວເລືອກຍ່ອຍທັງໝົດພາຍໃນກຸ່ມນີ້ຈະຖືກລຶບອອກຈາກໜ້າຈໍຂາຍ POS ນຳ',
              'All options inside this group will also be removed from the POS register'
            )
            : pick(
              'ตัวเลือกนี้จะไม่สามารถเลือกใช้จากหน้าจอขาย POS ได้อีกต่อไป',
              'ຕົວເລືອກນີ້ຈະບໍ່ສາມາດເລືອກໃຊ້ຈາກໜ້າຈໍຂາຍ POS ໄດ້ອີກຕໍ່ໄປ',
              'This option will no longer be selectable at checkout'
            )
        }
        confirmLabel={pick('ยืนยันการลบ', 'ຢືນຢັນການລຶບ', 'Confirm Delete')}
        tone="danger"
        busy={deletingMod}
        onCancel={() => {
          if (!deletingMod) setConfirmDeleteMod(null);
        }}
        onConfirm={() => {
          if (!confirmDeleteMod) return;
          setDeletingMod(true);
          const task =
            confirmDeleteMod.kind === 'group'
              ? posTransport.deleteModifierGroup(confirmDeleteMod.id)
              : posTransport.deleteModifierItem(confirmDeleteMod.id);
          void task
            .then(async () => {
              await onRefreshState();
              onToast(
                confirmDeleteMod.kind === 'group'
                  ? pick(
                    `ลบกลุ่มตัวเลือก "${confirmDeleteMod.name}" แล้ว`,
                    `ລຶບກຸ່ມຕົວເລືອກ "${confirmDeleteMod.name}" ແລ້ວ`,
                    `Deleted modifier group "${confirmDeleteMod.name}"`
                  )
                  : pick(
                    `ลบตัวเลือก "${confirmDeleteMod.name}" แล้ว`,
                    `ລຶບຕົວເລືອກ "${confirmDeleteMod.name}" ແລ້ວ`,
                    `Deleted modifier option "${confirmDeleteMod.name}"`
                  ),
                'warn'
              );
            })
            .catch((err) => onToast(err instanceof Error ? err.message : String(err), 'error'))
            .finally(() => {
              setDeletingMod(false);
              setConfirmDeleteMod(null);
            });
        }}
      />
    </div>
  );
};
