import React, { useCallback, useEffect, useState } from 'react';
import {
  Boxes,
  Layers,
  PackageCheck,
  SlidersHorizontal,
  TrendingUp,
} from 'lucide-react';
import { parseMoneyInputToMinor } from '../../../../shared-contracts/src/currency.ts';
import { formatMilliUnitsToQtyString, SCALE_MILLI } from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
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
import { ModalDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';

function parseDecimalToMilli(raw: string): number {
  const cleaned = raw.trim().replace(/,/g, '');
  if (!cleaned) return 0;
  const parts = cleaned.split('.');
  const intPart = Number.parseInt(parts[0] || '0', 10);
  if (!Number.isSafeInteger(intPart) || intPart < 0) return 0;
  const fracRaw = (parts[1] || '').slice(0, 3).padEnd(3, '0');
  const fracPart = Number.parseInt(fracRaw || '0', 10);
  return intPart * Number(SCALE_MILLI) + (Number.isSafeInteger(fracPart) ? fracPart : 0);
}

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
  const { pick, money, currencyCode } = useI18n();
  const [specs, setSpecs] = useState<VariantConstructionSpecDto[]>([]);
  const [uomPacks, setUomPacks] = useState<VariantUomPackDto[]>([]);
  const [priceTiers, setPriceTiers] = useState<VariantPriceTierDto[]>([]);
  const [pendingPickups, setPendingPickups] = useState<VariantPendingCustomerPickupDto[]>([]);
  const [busy, setBusy] = useState(false);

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
  const [tierType, setTierType] = useState<CustomerPriceTier>('CONTRACTOR');
  const [tierMinQtyStr, setTierMinQtyStr] = useState('10');
  const [tierPriceStr, setTierPriceStr] = useState('0');

  // Bulk Price Update form
  const [bulkCategoryId, setBulkCategoryId] = useState('');
  const [bulkBrand, setBulkBrand] = useState('');
  const [bulkMode, setBulkMode] = useState<'DELTA_SATANG' | 'PERCENT_BPS'>('PERCENT_BPS');
  const [bulkValueStr, setBulkValueStr] = useState('5');
  const [bulkRoundingStr, setBulkRoundingStr] = useState('100');
  const [bulkPreview, setBulkPreview] = useState<BulkPriceUpdateResultDto | null>(null);

  const loadData = useCallback(async () => {
    try {
      const boot = await posTransport.getConstructionBootstrap(outletId);
      setSpecs(boot.specs);
      setUomPacks(boot.uomPacks);
      setPriceTiers(boot.priceTiers);
      setPendingPickups(boot.pendingPickups);
    } catch {
      // silent
    }
  }, [outletId]);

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
    setCutFeeStr(s?.cuttingFeePerCutSatang ? String(s.cuttingFeePerCutSatang / 100) : '0');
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
        coverageMilliPerUnit: parseDecimalToMilli(coverageStr),
        allowCutToLength: allowCut,
        cuttingFeePerCutSatang: parseMoneyInputToMinor(cutFeeStr || '0', currencyCode),
        minMarginBps: Math.max(0, (Number.parseInt(minMarginPctStr || '0', 10) || 0) * 100),
        blockBelowCost,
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
        conversionFactorMilli: Math.max(1, parseDecimalToMilli(uomFactorStr)),
        barcode: uomBarcode.trim() || null,
        retailPriceSatang: parseMoneyInputToMinor(uomRetailStr || '0', currencyCode),
        contractorPriceSatang: uomContractorStr.trim()
          ? parseMoneyInputToMinor(uomContractorStr, currencyCode)
          : null,
        wholesalePriceSatang: uomWholesaleStr.trim()
          ? parseMoneyInputToMinor(uomWholesaleStr, currencyCode)
          : null,
        canSell: true,
        canPurchase: true,
      });
      setUomName('');
      setUomBarcode('');
      await loadData();
      onToast(pick('เพิ่มหน่วยขาย (UOM Pack) เรียบร้อยแล้ว', 'ເພີ່ມໜ່ວຍຂາຍສຳເລັດແລ້ວ', 'Added UOM pack'), 'success');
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
        minQtyMilli: Math.max(1, parseDecimalToMilli(tierMinQtyStr)),
        unitPriceSatang: parseMoneyInputToMinor(tierPriceStr || '0', currencyCode),
      });
      await loadData();
      onToast(pick('เพิ่มเรทราคาขั้นบันไดเรียบร้อยแล้ว', 'ເພີ່ມເຣດລາຄາຂັ້ນບັນໄດສຳເລັດແລ້ວ', 'Added price tier rule'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleRunBulkPriceUpdate = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const value =
        bulkMode === 'PERCENT_BPS'
          ? Math.round((Number.parseInt(bulkValueStr || '0', 10) || 0) * 100)
          : parseMoneyInputToMinor(bulkValueStr.replace(/^-/, '') || '0', currencyCode) *
            (bulkValueStr.trim().startsWith('-') ? -1 : 1);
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
              const first = bootstrap.catalogDetailed[0]?.id ?? '';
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
              setTargetVariantId(bootstrap.catalogDetailed[0]?.id ?? '');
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
        onClose={() => setSpecModalOpen(false)}
        ariaLabel={pick('จัดการสเปกและพิกัดลานวัสดุ', 'ຈັດການສະເປັກ ແລະ ພິກັດລານ', 'Variant Specs')}
        maxWidthClass="max-w-2xl"
      >
        <div className="p-5 space-y-3.5 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('สเปกวัสดุก่อสร้าง · พิกัดลาน · น้ำหนัก · กฎคุมราคาขั้นต่ำ', 'ສະເປັກວັດສະດຸ · ພິກັດລານ · ນ້ຳໜັກ', 'Construction Specs, Yard Bins & Floor Margin')}
          </h1>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">{pick('เลือกสินค้า', 'ເລືອກສິນຄ້າ', 'Select Product')}</label>
              <select
                value={specVariantId}
                onChange={(e) => hydrateSpecForm(e.target.value)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
              >
                {bootstrap.catalogDetailed.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.itemName} ({v.unitName})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('ยี่ห้อ (Brand)', 'ຍີ່ຫໍ້ (Brand)', 'Brand')}</label>
              <input
                type="text"
                value={brand}
                onChange={(e) => setBrand(e.target.value)}
                placeholder="SCG / TOA / COTTO"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('ขนาด / มิติ', 'ຂະໜາດ / ມິຕິ', 'Dimensions')}</label>
              <input
                type="text"
                value={dimensionText}
                onChange={(e) => setDimensionText(e.target.value)}
                placeholder="60x60cm / 12mm x 10m"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('สถานีจัดของลานวัสดุ', 'ສະຖານີລານວັດສະດຸ', 'Yard Picking Station')}</label>
              <select
                value={yardStation}
                onChange={(e) => setYardStation(e.target.value as YardStationCode)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
              >
                <option value="CEMENT_SAND">CEMENT_SAND ({pick('ปูน/ทราย', 'ປູນ/ຊາຍ', 'Cement / Sand')})</option>
                <option value="STEEL_PIPE">STEEL_PIPE ({pick('เหล็ก/ท่อ', 'ເຫຼັກ/ທໍ່', 'Steel / Pipe')})</option>
                <option value="PAINT_HARDWARE">PAINT_HARDWARE ({pick('สี/ฮาร์ดแวร์', 'ສີ/ຮາດແວ', 'Paint / Hardware')})</option>
                <option value="TIMBER_ROOF">TIMBER_ROOF ({pick('ไม้/หลังคา', 'ໄມ້/ຫຼັງຄາ', 'Timber / Roof')})</option>
                <option value="NONE">NONE</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('พิกัดช่องเก็บ (Bin Location)', 'ພິກັດຊ່ອງເກັບ', 'Bin Location')}</label>
              <input
                type="text"
                value={binLocation}
                onChange={(e) => setBinLocation(e.target.value)}
                placeholder="YARD-A2-R03"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('น้ำหนักต่อหน่วยฐาน (กรัม)', 'ນ້ຳໜັກຕໍ່ໜ່ວຍ (ກຣາມ)', 'Weight per Base Unit (g)')}</label>
              <input
                type="text"
                value={weightGramsStr}
                onChange={(e) => setWeightGramsStr(e.target.value)}
                placeholder="50000"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('พื้นที่ครอบคลุมต่อหน่วย (ตร.ม.)', 'ພື້ນທີ່ຕໍ່ໜ່ວຍ (ຕມ.)', 'Coverage per Unit (sqm)')}</label>
              <input
                type="text"
                value={coverageStr}
                onChange={(e) => setCoverageStr(e.target.value)}
                placeholder="1.44"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('กำไรขั้นต่ำเหนือต้นทุน MAC (%)', 'ກຳໄລຂັ້ນຕ່ຳ (%)', 'Min Floor Margin (%)')}</label>
              <input
                type="text"
                value={minMarginPctStr}
                onChange={(e) => setMinMarginPctStr(e.target.value)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3 font-mono"
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 h-9 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={blockBelowCost}
                  onChange={(e) => setBlockBelowCost(e.target.checked)}
                />
                <span>{pick('บล็อกขายต่ำกว่าทุน (ต้องใช้ PIN ผู้จัดการ)', 'ບລັອກຂາຍຕ່ຳກວ່າທຶນ', 'Block below-cost sale (require Manager PIN)')}</span>
              </label>
            </div>
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setSpecModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleSaveSpec()}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('บันทึกสเปก', 'ບັນທຶກສະເປັກ', 'Save Specs')}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* MODAL 2: MULTI-UOM PACKS & 3-TIER QUANTITY-BREAK RULES */}
      <ModalDialog
        open={uomTierModalOpen}
        onClose={() => setUomTierModalOpen(false)}
        ariaLabel={pick('จัดการหลายหน่วยขายและราคา 3 ระดับ', 'ຈັດການຫຼາຍໜ່ວຍຂາຍ ແລະ ລາຄາ 3 ລະດັບ', 'Multi-UOM & Price Tiers')}
        maxWidthClass="max-w-3xl"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('หลายหน่วยขาย (Multi-UOM Packs) & ราคา 3 ระดับ / ขั้นบันไดจำนวน', 'ຫຼາຍໜ່ວຍຂາຍ & ລາຄາ 3 ລະດັບ', 'Multi-UOM Packs & 3-Tier Quantity Breaks')}
          </h1>
          <select
            value={targetVariantId}
            onChange={(e) => setTargetVariantId(e.target.value)}
            className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
          >
            {bootstrap.catalogDetailed.map((v) => (
              <option key={v.id} value={v.id}>
                {v.sku} — {v.itemName} ({v.unitName} · {money(v.priceSatang)})
              </option>
            ))}
          </select>

          {/* UOM Packs */}
          <div className="rounded-xl border border-hairline p-3 space-y-2">
            <div className="font-bold text-ink">{pick('1. หน่วยขาย/หน่วยรับเข้าเสริม (เช่น มัด, กล่อง, พาเลท)', '1. ໜ່ວຍຂາຍ/ຮັບເຂົ້າເສີມ', '1. UOM Packs')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
              <input
                type="text"
                value={uomName}
                onChange={(e) => setUomName(e.target.value)}
                placeholder={pick('ชื่อหน่วย (มัด/พาเลท)', 'ຊື່ໜ່ວຍ', 'UOM Name')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2"
              />
              <input
                type="text"
                value={uomFactorStr}
                onChange={(e) => setUomFactorStr(e.target.value)}
                placeholder={pick('ตัวคูณ (เช่น 40)', 'ຕົວຄູນ', 'Factor')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <input
                type="text"
                value={uomBarcode}
                onChange={(e) => setUomBarcode(e.target.value)}
                placeholder={pick('บาร์โค้ดแพ็ก', 'ບາໂຄດແພັກ', 'Pack Barcode')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <input
                type="text"
                value={uomRetailStr}
                onChange={(e) => setUomRetailStr(e.target.value)}
                placeholder={pick('ราคาปลีก', 'ລາຄາປີກ', 'Retail')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <input
                type="text"
                value={uomContractorStr}
                onChange={(e) => setUomContractorStr(e.target.value)}
                placeholder={pick('ราคาช่าง', 'ລາຄາຊ່າງ', 'Contractor')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAddUomPack()}
                className="h-8 rounded bg-primary text-white font-semibold"
              >
                + {pick('เพิ่มหน่วย', 'ເພີ່ມໜ່ວຍ', 'Add')}
              </button>
            </div>
            <div className="space-y-1">
              {uomPacks
                .filter((p) => p.variantId === targetVariantId)
                .map((p) => (
                  <div key={p.id} className="flex items-center justify-between rounded bg-surface-1 px-2.5 py-1.5">
                    <span>
                      <strong>{p.uomName}</strong> (×{p.conversionFactorMilli / 1000}) {p.barcode ? `· BC: ${p.barcode}` : ''}
                    </span>
                    <span className="font-mono">
                      R: {money(p.retailPriceSatang)}
                      {p.contractorPriceSatang !== null ? ` · C: ${money(p.contractorPriceSatang)}` : ''}
                      {p.wholesalePriceSatang !== null ? ` · W: ${money(p.wholesalePriceSatang)}` : ''}
                    </span>
                  </div>
                ))}
            </div>
          </div>

          {/* 3-Tier Qty Breaks */}
          <div className="rounded-xl border border-hairline p-3 space-y-2">
            <div className="font-bold text-ink">{pick('2. เรทราคา 3 ระดับ & ขั้นบันไดจำนวน (Quantity Breaks)', '2. ເຣດລາຄາ 3 ລະດັບ & ຂັ້ນບັນໄດຈຳນວນ', '2. Tier & Quantity-Break Rules')}</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                value={tierType}
                onChange={(e) => setTierType(e.target.value as CustomerPriceTier)}
                className="h-8 rounded border border-hairline bg-surface-1 px-2"
              >
                <option value="RETAIL">RETAIL</option>
                <option value="CONTRACTOR">CONTRACTOR</option>
                <option value="WHOLESALE">WHOLESALE</option>
              </select>
              <input
                type="text"
                value={tierMinQtyStr}
                onChange={(e) => setTierMinQtyStr(e.target.value)}
                placeholder={pick('ขั้นต่ำ (จำนวน)', 'ຂັ້ນຕ່ຳ', 'Min Qty')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <input
                type="text"
                value={tierPriceStr}
                onChange={(e) => setTierPriceStr(e.target.value)}
                placeholder={pick('ราคาต่อหน่วย', 'ລາຄາຕໍ່ໜ່ວຍ', 'Unit Price')}
                className="h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAddPriceTier()}
                className="h-8 rounded bg-primary text-white font-semibold"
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
                    <span className="font-mono font-bold text-primary">{money(t.unitPriceSatang)}</span>
                  </div>
                ))}
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={() => setUomTierModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-5 font-semibold"
            >
              {pick('ปิด', 'ປິດ', 'Close')}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* MODAL 3: BULK PRICE UPDATE */}
      <ModalDialog
        open={bulkModalOpen}
        onClose={() => setBulkModalOpen(false)}
        ariaLabel={pick('ปรับราคาสินค้าเป็นกลุ่ม', 'ປັບລາຄາສິນຄ້າເປັນກຸ່ມ', 'Bulk Price Update')}
        maxWidthClass="max-w-2xl"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink">
            {pick('ปรับราคาสินค้าเป็นกลุ่มตามหมวด / ยี่ห้อ (Bulk Price Update)', 'ປັບລາຄາສິນຄ້າເປັນກຸ່ມ (Bulk Price Update)', 'Bulk Price Update by Category / Brand')}
          </h1>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block font-semibold mb-1">{pick('กรองตามหมวดหมู่', 'ກັ່ນຕອງຕາມໝວດໝູ່', 'Category Filter')}</label>
              <select
                value={bulkCategoryId}
                onChange={(e) => setBulkCategoryId(e.target.value)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              >
                <option value="">{pick('ทุกหมวดหมู่', 'ທຸກໝວດໝູ່', 'All Categories')}</option>
                {bootstrap.categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('กรองตามยี่ห้อ (Brand)', 'ກັ່ນຕອງຕາມຍີ່ຫໍ້', 'Brand Filter (optional)')}</label>
              <input
                type="text"
                value={bulkBrand}
                onChange={(e) => setBulkBrand(e.target.value)}
                placeholder="SCG / TOA"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('รูปแบบการปรับราคา', 'ຮູບແບບການປັບລາຄາ', 'Adjustment Mode')}</label>
              <select
                value={bulkMode}
                onChange={(e) => setBulkMode(e.target.value as 'DELTA_SATANG' | 'PERCENT_BPS')}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              >
                <option value="PERCENT_BPS">{pick('ปรับเป็นเปอร์เซ็นต์ (%)', 'ປັບເປັນເປີເຊັນ (%)', 'Percentage (%)')}</option>
                <option value="DELTA_SATANG">{pick(`บวก/ลบ จำนวนเงิน (${currencyCode})`, `ບວກ/ລົບ ຈຳນວນເງິນ (${currencyCode})`, `Fixed Delta (${currencyCode})`)}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {bulkMode === 'PERCENT_BPS'
                  ? pick('ค่าเปอร์เซ็นต์ (เช่น 5 หรือ -3)', 'ຄ່າເປີເຊັນ (ເຊັ່ນ 5 ຫຼື -3)', 'Percent (e.g. 5 or -3)')
                  : pick(`ส่วนต่างราคา (${currencyCode})`, `ສ່ວນຕ່າງລາຄາ (${currencyCode})`, `Delta (${currencyCode})`)}
              </label>
              <input
                type="text"
                value={bulkValueStr}
                onChange={(e) => setBulkValueStr(e.target.value)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
              />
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

          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setBulkModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ปิด', 'ປິດ', 'Close')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunBulkPriceUpdate(true)}
              className="h-9 rounded-full border border-primary text-primary px-4 font-semibold"
            >
              {pick('จำลองตัวอย่าง (Dry-Run)', 'ຈຳລອງຕົວຢ່າງ (Dry-Run)', 'Preview Dry-Run')}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRunBulkPriceUpdate(false)}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('ยืนยันปรับราคาจริง', 'ຢືນຢັນປັບລາຄາຈິງ', 'Apply Bulk Update')}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
