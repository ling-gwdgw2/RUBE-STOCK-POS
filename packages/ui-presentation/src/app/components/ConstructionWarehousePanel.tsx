import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  Boxes,
  Layers,
  PackageCheck,
  SlidersHorizontal,
  Trash2,
  TrendingUp,
  X,
} from 'lucide-react';
import { formatMinorAmountForInput } from '../../../../shared-contracts/src/currency.ts';
import {
  formatMilliUnitsToQtyString,
  parseDecimalStringToScaledInt,
} from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import {
  getCategoriesForProfile,
  isVariantInProfileDomain,
} from '../utils/profile-domain.ts';
import type {
  BootstrapPayload,
  BulkPriceUpdateResultDto,
  CustomerPriceTier,
  StaffUserDto,
  VariantConstructionSpecDto,
  VariantPendingCustomerPickupDto,
  VariantPriceTierDto,
  VariantUomPackDto,
  YardStationCode,
} from '../types.ts';
import {
  parseSafeDecimalToMilli,
  tryParseNonNegativeMoneyToMinor,
} from './ConstructionPosPanel.tsx';
import { ConfirmDialog, ModalDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';

export interface ConstructionWarehousePanelProps {
  outletId: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  showStocktakePendingBanner?: boolean;
  onRefreshState: () => Promise<void>;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const ConstructionWarehousePanel: React.FC<ConstructionWarehousePanelProps> = ({
  outletId,
  bootstrap,
  currentUser,
  showStocktakePendingBanner = false,
  onRefreshState,
  onToast,
}) => {
  const uid = useId();
  const { pick, money, currencyCode } = useI18n();
  const [specs, setSpecs] = useState<VariantConstructionSpecDto[]>([]);
  const [uomPacks, setUomPacks] = useState<VariantUomPackDto[]>([]);
  const [priceTiers, setPriceTiers] = useState<VariantPriceTierDto[]>([]);
  const [pendingPickups, setPendingPickups] = useState<VariantPendingCustomerPickupDto[]>([]);
  const [busy, setBusy] = useState(false);

  // Confirm Dialog state
  const [confirmAction, setConfirmAction] = useState<{
    title: string;
    description: string;
    confirmLabel: string;
    tone: 'danger' | 'primary';
    onConfirm: () => Promise<void>;
  } | null>(null);

  // Modals
  const [specModalOpen, setSpecModalOpen] = useState(false);
  const [uomTierModalOpen, setUomTierModalOpen] = useState(false);
  const [bulkModalOpen, setBulkModalOpen] = useState(false);

  // Spec form
  const [specVariantId, setSpecVariantId] = useState('');
  const [brand, setBrand] = useState('');
  const [specSummary, setSpecSummary] = useState('');
  const [dimensionText, setDimensionText] = useState('');
  const [yardStation, setYardStation] = useState<YardStationCode>('CEMENT_SAND');
  const [binLocation, setBinLocation] = useState('');
  const [weightGramsStr, setWeightGramsStr] = useState('0');
  const [coverageStr, setCoverageStr] = useState('0');
  const [allowCut, setAllowCut] = useState(false);
  const [cutFeeStr, setCutFeeStr] = useState('0');
  const [requireSerialOrLot, setRequireSerialOrLot] = useState(false);
  const [defaultWarrantyDaysStr, setDefaultWarrantyDaysStr] = useState('0');
  const [minMarginPctStr, setMinMarginPctStr] = useState('5');
  const [blockBelowCost, setBlockBelowCost] = useState(true);

  // UOM + Tier form
  const [targetVariantId, setTargetVariantId] = useState('');
  const [uomName, setUomName] = useState('');
  const [uomFactorStr, setUomFactorStr] = useState('10');
  const [uomBarcode, setUomBarcode] = useState('');
  const [uomRetailStr, setUomRetailStr] = useState('0');
  const [uomContractorStr, setUomContractorStr] = useState('');
  const [uomWholesaleStr, setUomWholesaleStr] = useState('');
  const [uomCanSell, setUomCanSell] = useState(true);
  const [uomCanPurchase, setUomCanPurchase] = useState(true);
  const [tierType, setTierType] = useState<CustomerPriceTier>('CONTRACTOR');
  const [tierMinQtyStr, setTierMinQtyStr] = useState('10');
  const [tierPriceStr, setTierPriceStr] = useState('0');

  // Bulk Price Update form
  const [bulkCategoryId, setBulkCategoryId] = useState('');
  const [bulkBrand, setBulkBrand] = useState('');
  const [bulkMode, setBulkMode] = useState<'DELTA_SATANG' | 'PERCENT_BPS'>('PERCENT_BPS');
  const [bulkValueStr, setBulkValueStr] = useState('5');
  const [bulkRoundingStr, setBulkRoundingStr] = useState(() =>
    currencyCode === 'LAK' ? '50000' : '100'
  );
  const [bulkPreview, setBulkPreview] = useState<BulkPriceUpdateResultDto | null>(null);

  const canManageFloorMargin = currentUser.role === 'OWNER' || currentUser.role === 'MANAGER';

  const constructionVariants = useMemo(
    () =>
      bootstrap.catalogDetailed.filter((v) =>
        isVariantInProfileDomain(v, 'CONSTRUCTION', 'WAREHOUSE')
      ),
    [bootstrap.catalogDetailed]
  );

  const constructionCategories = useMemo(
    () => getCategoriesForProfile(bootstrap.categories, 'CONSTRUCTION', 'WAREHOUSE'),
    [bootstrap.categories]
  );

  const loadSeqRef = useRef(0);

  const loadData = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    try {
      const boot = await posTransport.getConstructionBootstrap(outletId);
      if (seq !== loadSeqRef.current) return;
      setSpecs(boot.specs);
      setUomPacks(boot.uomPacks);
      setPriceTiers(boot.priceTiers);
      setPendingPickups(boot.pendingPickups);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  }, [onToast, outletId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const hydrateSpecForm = (variantId: string) => {
    setSpecVariantId(variantId);
    const s = specs.find((x) => x.variantId === variantId);
    setBrand(s?.brand ?? '');
    setSpecSummary(s?.specSummary ?? '');
    setDimensionText(s?.dimensionText ?? '');
    setYardStation(s?.yardStation ?? 'CEMENT_SAND');
    setBinLocation(s?.binLocation ?? '');
    setWeightGramsStr(String(s?.weightGramsPerBaseUnit ?? 0));
    setCoverageStr(s?.coverageMilliPerUnit ? String(s.coverageMilliPerUnit / 1000) : '0');
    setAllowCut(Boolean(s?.allowCutToLength));
    setCutFeeStr(formatMinorAmountForInput(s?.cuttingFeePerCutSatang ?? 0, currencyCode));
    setRequireSerialOrLot(Boolean(s?.requireSerialOrLot));
    setDefaultWarrantyDaysStr(String(s?.defaultWarrantyDays ?? 0));
    setMinMarginPctStr(String(Math.floor((s?.minMarginBps ?? 0) / 100)));
    setBlockBelowCost(s ? s.blockBelowCost : true);
  };

  const handleSaveSpec = async () => {
    if (!specVariantId) return;
    setBusy(true);
    try {
      await posTransport.upsertVariantConstructionSpec({
        variantId: specVariantId,
        brand: brand.trim(),
        specSummary: specSummary.trim(),
        dimensionText: dimensionText.trim(),
        yardStation,
        binLocation: binLocation.trim(),
        weightGramsPerBaseUnit: Math.max(0, Number.parseInt(weightGramsStr || '0', 10) || 0),
        coverageMilliPerUnit: parseSafeDecimalToMilli(coverageStr),
        allowCutToLength: allowCut,
        cuttingFeePerCutSatang: tryParseNonNegativeMoneyToMinor(cutFeeStr, currencyCode),
        requireSerialOrLot,
        defaultWarrantyDays: Math.max(0, Number.parseInt(defaultWarrantyDaysStr || '0', 10) || 0),
        ...(canManageFloorMargin
          ? {
              minMarginBps: Math.max(0, (Number.parseInt(minMarginPctStr || '0', 10) || 0) * 100),
              blockBelowCost,
            }
          : {}),
      });
      await loadData();
      setSpecModalOpen(false);
      onToast(
        pick('บันทึกสเปก / พิกัดลาน / กฎคุมต้นทุนเรียบร้อยแล้ว', 'ບັນທຶກສະເປັກ / ພິກັດລານສຳເລັດແລ້ວ', 'Saved construction spec & floor margin'),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAddUomPack = async () => {
    if (!targetVariantId || !uomName.trim()) return;
    setBusy(true);
    try {
      await posTransport.upsertVariantUomPack({
        variantId: targetVariantId,
        uomName: uomName.trim(),
        conversionFactorMilli: Math.max(1, parseSafeDecimalToMilli(uomFactorStr)),
        barcode: uomBarcode.trim() || null,
        retailPriceSatang: tryParseNonNegativeMoneyToMinor(uomRetailStr, currencyCode),
        contractorPriceSatang: uomContractorStr.trim()
          ? tryParseNonNegativeMoneyToMinor(uomContractorStr, currencyCode)
          : null,
        wholesalePriceSatang: uomWholesaleStr.trim()
          ? tryParseNonNegativeMoneyToMinor(uomWholesaleStr, currencyCode)
          : null,
        canSell: uomCanSell,
        canPurchase: uomCanPurchase,
      });
      setUomName('');
      setUomBarcode('');
      setUomWholesaleStr('');
      await loadData();
      onToast(pick('เพิ่มหน่วยขาย (UOM Pack) เรียบร้อยแล้ว', 'ເພີ່ມໜ່ວຍຂາຍສຳເລັດແລ້ວ', 'Added UOM pack'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteUomPack = async (pack: VariantUomPackDto) => {
    setBusy(true);
    try {
      await posTransport.deleteVariantUomPack(pack.id);
      await loadData();
      onToast(
        pick(`ลบหน่วยแพ็ก "${pack.uomName}" แล้ว`, `ລຶບໜ່ວຍແພັກ "${pack.uomName}" ແລ້ວ`, `Deleted UOM pack "${pack.uomName}"`),
        'warn'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAddPriceTier = async () => {
    if (!targetVariantId) return;
    setBusy(true);
    try {
      await posTransport.upsertVariantPriceTier({
        variantId: targetVariantId,
        priceTier: tierType,
        minQtyMilli: Math.max(1, parseSafeDecimalToMilli(tierMinQtyStr)),
        unitPriceSatang: tryParseNonNegativeMoneyToMinor(tierPriceStr, currencyCode),
      });
      await loadData();
      onToast(pick('เพิ่มเรทราคาขั้นบันไดเรียบร้อยแล้ว', 'ເພີ່ມເຣດລາຄາຂັ້ນບັນໄດສຳເລັດແລ້ວ', 'Added price tier rule'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePriceTier = async (tier: VariantPriceTierDto) => {
    setBusy(true);
    try {
      await posTransport.deleteVariantPriceTier(tier.id);
      await loadData();
      onToast(pick('ลบเรทราคาขั้นบันไดแล้ว', 'ລຶບເຣດລາຄາຂັ້ນບັນໄດແລ້ວ', 'Deleted price tier rule'), 'warn');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRunBulkPriceUpdate = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const cleanedVal = bulkValueStr.trim().replace(/,/g, '');
      const isNegative = cleanedVal.startsWith('-');
      const unsignedStr = cleanedVal.replace(/^[+-]/, '');
      let value = 0;
      if (bulkMode === 'PERCENT_BPS') {
        const bpsAbs = parseDecimalStringToScaledInt(unsignedStr || '0', 2);
        value = isNegative ? -bpsAbs : bpsAbs;
      } else {
        const minorAbs = tryParseNonNegativeMoneyToMinor(unsignedStr, currencyCode);
        value = isNegative ? -minorAbs : minorAbs;
      }
      const res = await posTransport.executeBulkPriceUpdate({
        ...(bulkCategoryId ? { categoryId: bulkCategoryId } : {}),
        ...(bulkBrand.trim() ? { brand: bulkBrand.trim() } : {}),
        mode: bulkMode,
        deltaValue: value,
        roundToNearestSatang: Math.max(0, Number.parseInt(bulkRoundingStr || '0', 10) || 0),
        applyToTiers: ['RETAIL', 'CONTRACTOR', 'WHOLESALE'],
        dryRun,
      });
      setBulkPreview(res.result);
      if (!dryRun) {
        await Promise.all([loadData(), onRefreshState()]);
        onToast(
          pick(
            `ปรับราคาสินค้าเป็นกลุ่มสำเร็จ ${res.result.updatedVariantsCount} รายการ`,
            `ປັບລາຄາສິນຄ້າເປັນກຸ່ມສຳເລັດ ${res.result.updatedVariantsCount} ລາຍການ`,
            `Updated prices for ${res.result.updatedVariantsCount} items`
          ),
          'success'
        );
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const canBulkUpdate = currentUser.role === 'OWNER' || currentUser.role === 'MANAGER';

  return (
    <div className="space-y-3 mb-4">
      {/* Construction Warehouse Action Strip */}
      <div className="rube-card-elevated rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 font-semibold text-ink">
          <Boxes className="w-4 h-4 text-primary" />
          <span>
            {pick(
              'เครื่องมือคลังวัสดุก่อสร้าง (Specs · Multi-UOM · ราคา 3 ระดับ · ปรับราคาเป็นกลุ่ม)',
              'ເຄື່ອງມືສາງວັດສະດຸກໍ່ສ້າງ (Specs · Multi-UOM · ລາຄາ 3 ລະດັບ)',
              'Construction Inventory Tools (Specs · Multi-UOM · Price Tiers · Bulk Pricing)'
            )}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              const first = constructionVariants[0]?.id ?? '';
              hydrateSpecForm(first);
              setSpecModalOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3.5 py-1.5 font-semibold text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>{pick('สเปก / พิกัดลาน / น้ำหนัก', 'ສະເປັກ / ພິກັດລານ', 'Specs & Yard Bins')}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setTargetVariantId(constructionVariants[0]?.id ?? '');
              setUomTierModalOpen(true);
            }}
            className={`inline-flex items-center gap-1.5 rounded-full border border-hairline bg-canvas px-3.5 py-1.5 font-semibold text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
          >
            <Layers className="w-3.5 h-3.5" />
            <span>{pick('Multi-UOM & ราคา 3 ระดับ', 'Multi-UOM & ລາຄາ 3 ລະດັບ', 'Multi-UOM & Tiers')}</span>
          </button>
          {canBulkUpdate && (
            <button
              type="button"
              onClick={() => {
                setBulkPreview(null);
                setBulkModalOpen(true);
              }}
              className={`inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              <span>{pick('ปรับราคาเป็นกลุ่ม (Bulk)', 'ປັບລາຄາເປັນກຸ່ມ (Bulk)', 'Bulk Price Update')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Read-only Pending Customer Pickup Helper on Physical Stocktake */}
      {showStocktakePendingBanner && pendingPickups.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3.5 space-y-2 text-xs">
          <div className="font-bold text-amber-950 flex items-center gap-2">
            <PackageCheck className="w-4 h-4 text-amber-700" />
            <span>
              {pick(
                `ของฝากลูกค้ารอรับหน้าลาน (Pending Customer Pickup — ข้อมูลช่วยเทียบการนับสต็อกจริง ${pendingPickups.length} รายการ)`,
                `ເຄື່ອງຝາກລູກຄ້າລໍຮັບໜ້າລານ (Pending Customer Pickup — ${pendingPickups.length} ລາຍການ)`,
                `Pending Customer Pickup Helper (${pendingPickups.length} items — already deducted from system stock)`
              )}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {pendingPickups.map((pp) => {
              const v = bootstrap.catalogDetailed.find((x) => x.id === pp.variantId);
              return (
                <div key={pp.variantId} className="rounded-lg bg-white border border-amber-200 px-3 py-2 flex items-center justify-between">
                  <div className="font-semibold text-ink truncate">{v?.itemName ?? pp.variantId}</div>
                  <span className="font-mono font-bold text-amber-800 shrink-0 ml-2">
                    {formatMilliUnitsToQtyString(pp.pendingBaseQtyMilli, v?.unitName ?? '')} ({pp.ordersCount})
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MODAL 1: VARIANT SPECS, YARD BINS & FLOOR MARGIN */}
      <ModalDialog
        open={specModalOpen}
        canDismiss={!busy}
        onClose={() => setSpecModalOpen(false)}
        ariaLabel={pick('จัดการสเปกและพิกัดลานวัสดุ', 'ຈັດການສະເປັກ ແລະ ພິກັດລານ', 'Variant Specs')}
        maxWidthClass="max-w-2xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สเปกวัสดุก่อสร้าง · พิกัดลาน · น้ำหนัก · กฎคุมราคาขั้นต่ำ', 'ສະເປັກວັດສະດຸ · ພິກັດລານ · ນ້ຳໜັກ', 'Construction Specs, Yard Bins & Floor Margin')}
          </h1>
          <button
            type="button"
            disabled={busy}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setSpecModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-3.5 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-sp-var`} className="block font-semibold mb-1">{pick('เลือกสินค้า', 'ເລືອກສິນຄ້າ', 'Select Product')}</label>
              <select
                id={`${uid}-sp-var`}
                value={specVariantId}
                onChange={(e) => hydrateSpecForm(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusSelect}`}
              >
                {constructionVariants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.itemName} ({v.unitName})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-sp-brand`} className="block font-semibold mb-1">{pick('ยี่ห้อ (Brand)', 'ຍີ່ຫໍ້ (Brand)', 'Brand')}</label>
              <input
                id={`${uid}-sp-brand`}
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="SCG / TOA / COTTO"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-sp-dim`} className="block font-semibold mb-1">{pick('ขนาด / มิติ', 'ຂະໜາດ / ມິຕິ', 'Dimensions')}</label>
              <input
                id={`${uid}-sp-dim`}
                type="text"
                value={dimensionText}
                onChange={(e) => setDimensionText(e.target.value)}
                placeholder="60x60cm / 12mm x 10m"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-sp-summary`} className="block font-semibold mb-1">{pick('สรุปสเปก / รุ่น / มาตรฐาน (มอก.)', 'ສະຫຼຸບສະເປັກ / ມາດຕະຖານ', 'Spec Summary / Standard')}</label>
              <input
                id={`${uid}-sp-summary`}
                type="text"
                value={specSummary}
                onChange={(e) => setSpecSummary(e.target.value)}
                placeholder={pick('เช่น เหล็กข้ออ้อย SD40 มอก. 24-2559', 'ສະເປັກສິນຄ້າ', 'e.g. Grade SD40 deformed rebar')}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-sp-station`} className="block font-semibold mb-1">{pick('สถานีจัดของลานวัสดุ', 'ສະຖານີລານວັດສະດຸ', 'Yard Picking Station')}</label>
              <select
                id={`${uid}-sp-station`}
                value={yardStation}
                onChange={(e) => setYardStation(e.target.value as YardStationCode)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="CEMENT_SAND">CEMENT_SAND ({pick('ปูน/ทราย', 'ປູນ/ຊາຍ', 'Cement / Sand')})</option>
                <option value="STEEL_PIPE">STEEL_PIPE ({pick('เหล็ก/ท่อ', 'ເຫຼັກ/ທໍ່', 'Steel / Pipe')})</option>
                <option value="PAINT_HARDWARE">PAINT_HARDWARE ({pick('สี/ฮาร์ดแวร์', 'ສີ/ຮາດແວ', 'Paint / Hardware')})</option>
                <option value="TIMBER_ROOF">TIMBER_ROOF ({pick('ไม้/หลังคา', 'ໄມ້/ຫຼັງຄາ', 'Timber / Roof')})</option>
                <option value="NONE">NONE</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-sp-bin`} className="block font-semibold mb-1">{pick('พิกัดช่องเก็บ (Bin Location)', 'ພິກັດຊ່ອງເກັບ', 'Bin Location')}</label>
              <input
                id={`${uid}-sp-bin`}
                type="text"
                value={binLocation}
                onChange={(e) => setBinLocation(e.target.value)}
                placeholder="YARD-A2-R03"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-sp-wt`} className="block font-semibold mb-1">{pick('น้ำหนักต่อหน่วยฐาน (กรัม)', 'ນ້ຳໜັກຕໍ່ໜ່ວຍ (ກຣາມ)', 'Weight per Base Unit (g)')}</label>
              <input
                id={`${uid}-sp-wt`}
                type="text"
                inputMode="numeric"
                value={weightGramsStr}
                onChange={(e) => setWeightGramsStr(e.target.value)}
                placeholder="50000"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-sp-cov`} className="block font-semibold mb-1">{pick('พื้นที่ครอบคลุมต่อหน่วย (ตร.ม.)', 'ພື້ນທີ່ຕໍ່ໜ່ວຍ (ຕມ.)', 'Coverage per Unit (sqm)')}</label>
              <input
                id={`${uid}-sp-cov`}
                type="text"
                inputMode="decimal"
                value={coverageStr}
                onChange={(e) => setCoverageStr(e.target.value)}
                placeholder="1.44"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 min-h-[36px] cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={allowCut}
                  onChange={(e) => setAllowCut(e.target.checked)}
                />
                <span>{pick('รองรับบริการสั่งตัดตามความยาว', 'ຮອງຮັບບໍລິການສັ່ງຕັດ', 'Allow Cut-to-Length Service')}</span>
              </label>
            </div>
            <div>
              <label htmlFor={`${uid}-sp-cutfee`} className="block font-semibold mb-1">{pick('ค่าบริการตัดเริ่มต้นต่อครั้ง', 'ຄ່າບໍລິການຕັດເລີ່ມຕົ້ນ', 'Default Cutting Fee')} ({currencyCode})</label>
              <input
                id={`${uid}-sp-cutfee`}
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                value={cutFeeStr}
                onChange={(e) => setCutFeeStr(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 min-h-[36px] cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={requireSerialOrLot}
                  onChange={(e) => setRequireSerialOrLot(e.target.checked)}
                />
                <span>{pick('บังคับกรอก Serial / ล็อต เมื่อขายหน้าร้าน', 'ບັງຄັບປ້ອນ Serial / Lot ເມື່ອຂາຍ', 'Require Serial / Lot on POS Sale')}</span>
              </label>
            </div>
            <div>
              <label htmlFor={`${uid}-sp-war`} className="block font-semibold mb-1">{pick('ระยะเวลารับประกันเริ่มต้น (วัน)', 'ໄລຍະປະກັນເລີ່ມຕົ້ນ (ວັນ)', 'Default Warranty (Days)')}</label>
              <input
                id={`${uid}-sp-war`}
                type="text"
                inputMode="numeric"
                value={defaultWarrantyDaysStr}
                onChange={(e) => setDefaultWarrantyDaysStr(e.target.value)}
                placeholder="365"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-sp-margin`} className="block font-semibold mb-1">
                {pick('กำไรขั้นต่ำเหนือต้นทุน MAC (%)', 'ກຳໄລຂັ້ນຕ່ຳ (%)', 'Min Floor Margin (%)')}
              </label>
              <input
                id={`${uid}-sp-margin`}
                type="text"
                inputMode="numeric"
                disabled={!canManageFloorMargin}
                value={minMarginPctStr}
                onChange={(e) => setMinMarginPctStr(e.target.value)}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono disabled:opacity-55 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 min-h-[36px] cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  disabled={!canManageFloorMargin}
                  checked={blockBelowCost}
                  onChange={(e) => setBlockBelowCost(e.target.checked)}
                />
                <span>{pick('บล็อกขายต่ำกว่าทุน (ต้องใช้ PIN ผู้จัดการ)', 'ບລັອກຂາຍຕ່ຳກວ່າທຶນ', 'Block below-cost sale (require Manager PIN)')}</span>
              </label>
            </div>
            {!canManageFloorMargin && (
              <div className="sm:col-span-2 text-[11px] text-ink-muted">
                {pick(
                  'หมายเหตุ: การตั้งค่ากำไรขั้นต่ำและกฎบล็อกขายต่ำกว่าทุนสงวนสิทธิ์เฉพาะผู้จัดการ (MANAGER) และเจ้าของร้าน (OWNER)',
                  'ໝາຍເຫດ: ການຕັ້ງຄ່າກຳໄລຂັ້ນຕ່ຳສະຫງວນສິດໃຫ້ MANAGER ແລະ OWNER ເທົ່ານັ້ນ',
                  'Note: Floor margin and below-cost guard policies can only be modified by MANAGER or OWNER.'
                )}
              </div>
            )}
          </div>
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={() => setSpecModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleSaveSpec()}
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('บันทึกสเปก', 'ບັນທຶກສະເປັກ', 'Save Specs')}
          </button>
        </div>
      </ModalDialog>

      {/* MODAL 2: MULTI-UOM PACKS & 3-TIER QUANTITY-BREAK RULES */}
      <ModalDialog
        open={uomTierModalOpen}
        canDismiss={!busy}
        onClose={() => setUomTierModalOpen(false)}
        ariaLabel={pick('จัดการหลายหน่วยขายและราคา 3 ระดับ', 'ຈັດການຫຼາຍໜ່ວຍຂາຍ ແລະ ລາຄາ 3 ລະດັບ', 'Multi-UOM & Price Tiers')}
        maxWidthClass="max-w-3xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('หลายหน่วยขาย (Multi-UOM Packs) & ราคา 3 ระดับ / ขั้นบันไดจำนวน', 'ຫຼາຍໜ່ວຍຂາຍ & ລາຄາ 3 ລະດັບ', 'Multi-UOM Packs & 3-Tier Quantity Breaks')}
          </h1>
          <button
            type="button"
            disabled={busy}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setUomTierModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          <div>
            <label htmlFor={`${uid}-ut-var`} className="block font-semibold mb-1">
              {pick('เลือกสินค้า', 'ເລືອກສິນຄ້າ', 'Select Product')}
            </label>
            <select
              id={`${uid}-ut-var`}
              value={targetVariantId}
              onChange={(e) => setTargetVariantId(e.target.value)}
              className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 ${UI_INTERACTION.focusSelect}`}
            >
              {constructionVariants.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.sku} — {v.itemName} ({v.unitName} · {money(v.priceSatang)})
                </option>
              ))}
            </select>
          </div>

          {/* UOM Packs */}
          <div className="rounded-xl border border-hairline p-3 space-y-2.5">
            <div className="font-bold text-ink">{pick('1. หน่วยขาย/หน่วยรับเข้าเสริม (เช่น มัด, กล่อง, พาเลท)', '1. ໜ່ວຍຂາຍ/ຮັບເຂົ້າເສີມ', '1. UOM Packs')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <input
                type="text"
                aria-label={pick('ชื่อหน่วยแพ็ก', 'ຊື່ໜ່ວຍແພັກ', 'Pack UOM name')}
                value={uomName}
                onChange={(e) => setUomName(e.target.value)}
                placeholder={pick('ชื่อหน่วย (มัด/พาเลท)', 'ຊື່ໜ່ວຍ', 'UOM Name')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                inputMode="decimal"
                aria-label={pick('ตัวคูณเทียบหน่วยฐาน', 'ຕົວຄູນທຽບໜ່ວຍຖານ', 'Conversion factor')}
                value={uomFactorStr}
                onChange={(e) => setUomFactorStr(e.target.value)}
                placeholder={pick('ตัวคูณ (เช่น 40)', 'ຕົວຄູນ', 'Factor')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                aria-label={pick('บาร์โค้ดแพ็ก', 'ບາໂຄດແພັກ', 'Pack barcode')}
                value={uomBarcode}
                onChange={(e) => setUomBarcode(e.target.value)}
                placeholder={pick('บาร์โค้ดแพ็ก', 'ບາໂຄດແພັກ', 'Pack Barcode')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                aria-label={pick('ราคาปลีกแพ็ก', 'ລາຄາປີກແພັກ', 'Pack retail price')}
                value={uomRetailStr}
                onChange={(e) => setUomRetailStr(e.target.value)}
                placeholder={pick('ราคาปลีก', 'ລາຄາປີກ', 'Retail')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                aria-label={pick('ราคาช่างแพ็ก', 'ລາຄາຊ່າງແພັກ', 'Pack contractor price')}
                value={uomContractorStr}
                onChange={(e) => setUomContractorStr(e.target.value)}
                placeholder={pick('ราคาช่าง (ไม่บังคับ)', 'ລາຄາຊ່າງ', 'Contractor')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                aria-label={pick('ราคาขายส่งแพ็ก', 'ລາຄາຂາຍສົ່ງແພັກ', 'Pack wholesale price')}
                value={uomWholesaleStr}
                onChange={(e) => setUomWholesaleStr(e.target.value)}
                placeholder={pick('ราคาขายส่ง (ไม่บังคับ)', 'ລາຄາສົ່ງ', 'Wholesale')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-4">
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uomCanSell}
                    onChange={(e) => setUomCanSell(e.target.checked)}
                  />
                  <span>{pick('เปิดขายหน้าร้าน (POS)', 'ເປີດຂາຍໜ້າຮ້ານ (POS)', 'Sellable on POS')}</span>
                </label>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={uomCanPurchase}
                    onChange={(e) => setUomCanPurchase(e.target.checked)}
                  />
                  <span>{pick('เปิดรับเข้าใบ PO', 'ເປີດຮັບເຂົ້າໃບ PO', 'Purchasable on PO')}</span>
                </label>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAddUomPack()}
                className={`h-8 rounded-full bg-primary px-4 text-white font-semibold hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                + {pick('เพิ่มหน่วยแพ็ก', 'ເພີ່ມໜ່ວຍແພັກ', 'Add Pack')}
              </button>
            </div>
            <div className="space-y-1">
              {uomPacks
                .filter((p) => p.variantId === targetVariantId)
                .map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 rounded bg-surface-1 px-2.5 py-1.5">
                    <span>
                      <strong>{p.uomName}</strong> (×{p.conversionFactorMilli / 1000}){' '}
                      {p.barcode ? `· BC: ${p.barcode}` : ''}
                      {!p.canSell ? ` · [${pick('ไม่ขาย POS', 'ບໍ່ຂາຍ POS', 'No POS')}]` : ''}
                      {!p.canPurchase ? ` · [${pick('ไม่รับ PO', 'ບໍ່ຮັບ PO', 'No PO')}]` : ''}
                    </span>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono">
                        R: {money(p.retailPriceSatang)}
                        {p.contractorPriceSatang !== null ? ` · C: ${money(p.contractorPriceSatang)}` : ''}
                        {p.wholesalePriceSatang !== null ? ` · W: ${money(p.wholesalePriceSatang)}` : ''}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={pick(`ลบหน่วยแพ็ก ${p.uomName}`, `ລຶບໜ່ວຍແພັກ ${p.uomName}`, `Delete UOM pack ${p.uomName}`)}
                        onClick={() =>
                          setConfirmAction({
                            title: pick(`ลบหน่วยแพ็ก "${p.uomName}"?`, `ລຶບໜ່ວຍແພັກ "${p.uomName}"?`, `Delete UOM pack "${p.uomName}"?`),
                            description: pick(
                              'หน่วยแพ็กนี้จะไม่สามารถสแกนหรือเลือกในหน้าขายได้อีกต่อไป (บิลเก่ายังคงเดิม)',
                              'ໜ່ວຍແພັກນີ້ຈະຖືກລຶບອອກຈາກໜ້າຂາຍ',
                              'This UOM pack will no longer be selectable on POS (historical orders remain intact).'
                            ),
                            confirmLabel: pick('ยืนยันลบ', 'ຢືນຢັນລຶບ', 'Delete'),
                            tone: 'danger',
                            onConfirm: () => handleDeleteUomPack(p),
                          })
                        }
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-danger hover:bg-danger-soft ${UI_INTERACTION.focusButton}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>

          {/* 3-Tier Qty Breaks */}
          <div className="rounded-xl border border-hairline p-3 space-y-2">
            <div className="font-bold text-ink">{pick('2. เรทราคา 3 ระดับ & ขั้นบันไดจำนวน (Quantity Breaks)', '2. ເຣດລາຄາ 3 ລະດັບ & ຂັ້ນບັນໄດຈຳນວນ', '2. Tier & Quantity-Break Rules')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                aria-label={pick('ระดับราคา', 'ລະດັບລາຄາ', 'Price tier')}
                value={tierType}
                onChange={(e) => setTierType(e.target.value as CustomerPriceTier)}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="RETAIL">{pick('เรทปลีก (RETAIL)', 'ລາຄາປີກ (RETAIL)', 'RETAIL')}</option>
                <option value="CONTRACTOR">{pick('เรทช่าง (CONTRACTOR)', 'ລາຄາຊ່າງ (CONTRACTOR)', 'CONTRACTOR')}</option>
                <option value="WHOLESALE">{pick('เรทส่ง (WHOLESALE)', 'ລາຄາສົ່ງ (WHOLESALE)', 'WHOLESALE')}</option>
              </select>
              <input
                type="text"
                inputMode="decimal"
                aria-label={pick('จำนวนขั้นต่ำ', 'ຈຳນວນຂັ້ນຕ່ຳ', 'Min quantity')}
                value={tierMinQtyStr}
                onChange={(e) => setTierMinQtyStr(e.target.value)}
                placeholder={pick('ขั้นต่ำ (จำนวน)', 'ຂັ້ນຕ່ຳ', 'Min Qty')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <input
                type="text"
                inputMode={currencyCode === 'LAK' ? 'numeric' : 'decimal'}
                aria-label={pick('ราคาต่อหน่วย', 'ລາຄາຕໍ່ໜ່ວຍ', 'Unit price')}
                value={tierPriceStr}
                onChange={(e) => setTierPriceStr(e.target.value)}
                placeholder={pick('ราคาต่อหน่วย', 'ລາຄາຕໍ່ໜ່ວຍ', 'Unit Price')}
                className={`h-8 rounded border border-hairline bg-surface-1 px-2 font-mono ${UI_INTERACTION.focusControl}`}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAddPriceTier()}
                className={`h-8 rounded-full bg-primary text-white font-semibold hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                + {pick('เพิ่มเรท', 'ເພີ່ມເຣດ', 'Add Rule')}
              </button>
            </div>
            <div className="space-y-1">
              {priceTiers
                .filter((t) => t.variantId === targetVariantId)
                .map((t) => (
                  <div key={t.id} className="flex items-center justify-between rounded bg-surface-1 px-2.5 py-1.5">
                    <span className="font-semibold">
                      {t.priceTier} (≥ {t.minQtyMilli / 1000})
                    </span>
                    <div className="flex items-center gap-2.5">
                      <span className="font-mono font-bold text-primary">{money(t.unitPriceSatang)}</span>
                      <button
                        type="button"
                        disabled={busy}
                        aria-label={pick(`ลบเรทราคา ${t.priceTier}`, `ລຶບເຣດລາຄາ ${t.priceTier}`, `Delete price tier ${t.priceTier}`)}
                        onClick={() =>
                          setConfirmAction({
                            title: pick(`ลบกฎราคาขั้นบันได ${t.priceTier}?`, `ລຶບກົດລາຄາ ${t.priceTier}?`, `Delete ${t.priceTier} price rule?`),
                            description: `${t.priceTier} ≥ ${t.minQtyMilli / 1000} → ${money(t.unitPriceSatang)}`,
                            confirmLabel: pick('ยืนยันลบ', 'ຢືນຢັນລຶບ', 'Delete'),
                            tone: 'danger',
                            onConfirm: () => handleDeletePriceTier(t),
                          })
                        }
                        className={`inline-flex h-7 w-7 items-center justify-center rounded-full text-danger hover:bg-danger-soft ${UI_INTERACTION.focusButton}`}
                      >
                        <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex justify-end text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={() => setUomTierModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-5 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ปิด', 'ປິດ', 'Close')}
          </button>
        </div>
      </ModalDialog>

      {/* MODAL 3: BULK PRICE UPDATE */}
      <ModalDialog
        open={bulkModalOpen}
        canDismiss={!busy}
        onClose={() => setBulkModalOpen(false)}
        ariaLabel={pick('ปรับราคาสินค้าเป็นกลุ่ม', 'ປັບລາຄາສິນຄ້າເປັນກຸ່ມ', 'Bulk Price Update')}
        maxWidthClass="max-w-2xl"
      >
        <div className="shrink-0 border-b border-hairline px-5 py-3.5 flex items-center justify-between gap-2">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('ปรับราคาสินค้าเป็นกลุ่มตามหมวด / ยี่ห้อ (Bulk Price Update)', 'ປັບລາຄາສິນຄ້າເປັນກຸ່ມ (Bulk Price Update)', 'Bulk Price Update by Category / Brand')}
          </h1>
          <button
            type="button"
            disabled={busy}
            aria-label={pick('ปิด', 'ປິດ', 'Close')}
            onClick={() => setBulkModalOpen(false)}
            className={`flex h-8 w-8 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 min-h-0 overflow-y-auto p-5 space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label htmlFor={`${uid}-bk-cat`} className="block font-semibold mb-1">{pick('กรองตามหมวดหมู่', 'ກັ່ນຕອງຕາມໝວດໝູ່', 'Category Filter')}</label>
              <select
                id={`${uid}-bk-cat`}
                value={bulkCategoryId}
                onChange={(e) => {
                  setBulkCategoryId(e.target.value);
                  setBulkPreview(null);
                }}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="">{pick('ทุกหมวดหมู่', 'ທຸກໝວດໝູ່', 'All Categories')}</option>
                {constructionCategories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-bk-brand`} className="block font-semibold mb-1">{pick('กรองตามยี่ห้อ (Brand)', 'ກັ່ນຕອງຕາມຍີ່ຫໍ້', 'Brand Filter (optional)')}</label>
              <input
                id={`${uid}-bk-brand`}
                type="text"
                value={bulkBrand}
                onChange={(e) => {
                  setBulkBrand(e.target.value);
                  setBulkPreview(null);
                }}
                placeholder="SCG / TOA"
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor={`${uid}-bk-mode`} className="block font-semibold mb-1">{pick('รูปแบบการปรับราคา', 'ຮູບແບບການປັບລາຄາ', 'Adjustment Mode')}</label>
              <select
                id={`${uid}-bk-mode`}
                value={bulkMode}
                onChange={(e) => {
                  setBulkMode(e.target.value as 'DELTA_SATANG' | 'PERCENT_BPS');
                  setBulkPreview(null);
                }}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="PERCENT_BPS">{pick('ปรับเป็นเปอร์เซ็นต์ (%)', 'ປັບເປັນເປີເຊັນ (%)', 'Percentage (%)')}</option>
                <option value="DELTA_SATANG">{pick(`บวก/ลบ จำนวนเงิน (${currencyCode})`, `ບວກ/ລົບ ຈຳນວນເງິນ (${currencyCode})`, `Fixed Delta (${currencyCode})`)}</option>
              </select>
            </div>
            <div>
              <label htmlFor={`${uid}-bk-val`} className="block font-semibold mb-1">
                {bulkMode === 'PERCENT_BPS'
                  ? pick('ค่าเปอร์เซ็นต์ (เช่น 5 หรือ -2.5)', 'ຄ່າເປີເຊັນ (ເຊັ່ນ 5 ຫຼື -2.5)', 'Percent (e.g. 5 or -2.5)')
                  : pick(`ส่วนต่างราคา (${currencyCode})`, `ສ່ວນຕ່າງລາຄາ (${currencyCode})`, `Delta (${currencyCode})`)}
              </label>
              <input
                id={`${uid}-bk-val`}
                type="text"
                value={bulkValueStr}
                onChange={(e) => {
                  setBulkValueStr(e.target.value);
                  setBulkPreview(null);
                }}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div className="sm:col-span-2">
              <label htmlFor={`${uid}-bk-round`} className="block font-semibold mb-1">
                {pick('การปัดเศษราคาใหม่', 'ການປັດເສດລາຄາໃໝ່', 'Price Rounding Step')}
              </label>
              <select
                id={`${uid}-bk-round`}
                value={bulkRoundingStr}
                onChange={(e) => {
                  setBulkRoundingStr(e.target.value);
                  setBulkPreview(null);
                }}
                className={`w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 ${UI_INTERACTION.focusSelect}`}
              >
                <option value="0">{pick('ไม่ปัดเศษ', 'ບໍ່ປັດເສດ', 'No rounding')}</option>
                {currencyCode === 'LAK' ? (
                  <>
                    <option value="50000">{pick('ปัดเต็ม 500 ₭', 'ປັດເຕັມ 500 ₭', 'Nearest 500 ₭')}</option>
                    <option value="100000">{pick('ปัดเต็ม 1,000 ₭', 'ປັດເຕັມ 1,000 ₭', 'Nearest 1,000 ₭')}</option>
                    <option value="500000">{pick('ปัดเต็ม 5,000 ₭', 'ປັດເຕັມ 5,000 ₭', 'Nearest 5,000 ₭')}</option>
                  </>
                ) : (
                  <>
                    <option value="100">{pick('ปัดเต็ม 1 บาท', 'ປັດເຕັມ 1 ບາດ', 'Nearest 1 THB')}</option>
                    <option value="500">{pick('ปัดเต็ม 5 บาท', 'ປັດເຕັມ 5 ບາດ', 'Nearest 5 THB')}</option>
                    <option value="1000">{pick('ปัดเต็ม 10 บาท', 'ປັດເຕັມ 10 ບາດ', 'Nearest 10 THB')}</option>
                  </>
                )}
              </select>
            </div>
          </div>

          {bulkPreview && (
            <div className="rounded-lg border border-hairline max-h-48 overflow-auto">
              <table className="w-full text-xs text-left border-collapse">
                <thead className="sticky top-0 bg-surface-1 border-b border-hairline">
                  <tr>
                    <th className="px-2.5 py-1.5">{pick('สินค้า', 'ສິນຄ້າ', 'Item')}</th>
                    <th className="px-2.5 py-1.5 text-right">{pick('ราคาเดิม', 'ລາຄາເດີມ', 'Old')}</th>
                    <th className="px-2.5 py-1.5 text-right">{pick('ราคาใหม่', 'ລາຄາໃໝ່', 'New')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline/60">
                  {bulkPreview.lines.map((line) => (
                    <tr key={line.variantId}>
                      <td className="px-2.5 py-1.5">{line.itemName}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono">{money(line.oldRetailSatang)}</td>
                      <td className="px-2.5 py-1.5 text-right font-mono font-bold text-primary">
                        {money(line.newRetailSatang)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="shrink-0 border-t border-hairline bg-surface-1/60 px-5 py-3 flex flex-wrap justify-end gap-2 text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={() => setBulkModalOpen(false)}
            className={`h-9 rounded-full border border-hairline bg-canvas px-4 font-semibold ${UI_INTERACTION.focusButton}`}
          >
            {pick('ปิด', 'ປິດ', 'Close')}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRunBulkPriceUpdate(true)}
            className={`h-9 rounded-full border border-primary bg-canvas text-primary px-4 font-semibold hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
          >
            {pick('จำลองตัวอย่าง (Dry-Run)', 'ຈຳລອງຕົວຢ່າງ (Dry-Run)', 'Preview Dry-Run')}
          </button>
          <button
            type="button"
            disabled={busy || !bulkPreview || bulkPreview.updatedVariantsCount === 0}
            onClick={() =>
              setConfirmAction({
                title: pick(
                  `ยืนยันปรับราคาสินค้าจริง ${bulkPreview?.updatedVariantsCount ?? 0} รายการ?`,
                  `ຢືນຢັນປັບລາຄາສິນຄ້າຈິງ ${bulkPreview?.updatedVariantsCount ?? 0} ລາຍການ?`,
                  `Apply bulk price update to ${bulkPreview?.updatedVariantsCount ?? 0} items?`
                ),
                description: pick(
                  'ราคาปลีก แพ็ก และเรทราคา 3 ระดับของสินค้าในตัวอย่างจะถูกอัปเดตทันที',
                  'ລາຄາປີກ ແພັກ ແລະ ເຣດລາຄາ 3 ລະດັບຈະຖືກອັບເດດທັນທີ',
                  'Retail, UOM pack, and 3-tier prices for all previewed items will be updated immediately.'
                ),
                confirmLabel: pick('ยืนยันปรับราคาจริง', 'ຢືນຢັນປັບລາຄາຈິງ', 'Apply Prices'),
                tone: 'primary',
                onConfirm: () => handleRunBulkPriceUpdate(false),
              })
            }
            className={`h-9 rounded-full bg-primary px-5 font-semibold text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
          >
            {pick('ยืนยันปรับราคาจริง', 'ຢືນຢັນປັບລາຄາຈິງ', 'Apply Bulk Update')}
          </button>
        </div>
      </ModalDialog>

      <ConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.title ?? ''}
        description={confirmAction?.description ?? ''}
        confirmLabel={confirmAction?.confirmLabel ?? pick('ยืนยัน', 'ຢືນຢັນ', 'Confirm')}
        tone={confirmAction?.tone ?? 'primary'}
        busy={busy}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          const action = confirmAction;
          setConfirmAction(null);
          if (action) void action.onConfirm();
        }}
      />
    </div>
  );
};
