import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  FileText,
  Layers,
  Scale,
  Scissors,
  Truck,
  UserCheck,
} from 'lucide-react';
import { parseMoneyInputToMinor } from '../../../../shared-contracts/src/currency.ts';
import { computeLineWeightGrams, convertSoldPackToBaseMilli } from '../../../../shared-contracts/src/construction.ts';
import { formatMilliUnitsToQtyString, SCALE_MILLI } from '../../../../shared-contracts/src/fixed-point.ts';
import { posTransport } from '../api/pos-transport.ts';
import { useI18n } from '../i18n/index.tsx';
import type {
  BootstrapPayload,
  CartItem,
  CheckoutConstructionMetaInput,
  ConstructionDocumentType,
  ConstructionPaymentTermsMode,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerPriceTier,
  CustomerProjectDto,
  MaterialEstimatorResultDto,
  QuotationDto,
  StaffUserDto,
  VariantConstructionSpecDto,
  VariantPriceTierDto,
  VariantUomPackDto,
} from '../types.ts';
import { ModalDialog, UI_INTERACTION } from './ui/UiPrimitives.tsx';

export interface ConstructionPosDraftState {
  customerId: string;
  projectId: string;
  requestedPriceTier: CustomerPriceTier;
  deliveryFeeStr: string;
  deliveryFeeTaxable: boolean;
  siteAddress: string;
  truckDriverNote: string;
  documentType: ConstructionDocumentType;
  paymentTermsMode: ConstructionPaymentTermsMode;
  immediatePaidStr: string;
  dueDateIso: string;
  deliveryDispatchMode: 'FULL_NOW' | 'HOLD_FOR_LATER';
  enqueueYardPicking: boolean;
  quotationId: string | null;
  managerOverridePin: string;
}

export const DEFAULT_CONSTRUCTION_POS_DRAFT: ConstructionPosDraftState = {
  customerId: '',
  projectId: '',
  requestedPriceTier: 'RETAIL',
  deliveryFeeStr: '0',
  deliveryFeeTaxable: false,
  siteAddress: '',
  truckDriverNote: '',
  documentType: 'ABB_RECEIPT',
  paymentTermsMode: 'IMMEDIATE',
  immediatePaidStr: '0',
  dueDateIso: '',
  deliveryDispatchMode: 'FULL_NOW',
  enqueueYardPicking: false,
  quotationId: null,
  managerOverridePin: '',
};

export function buildCheckoutConstructionMetaFromDraft(
  draft: ConstructionPosDraftState,
  currencyCode: 'THB' | 'LAK'
): CheckoutConstructionMetaInput {
  const deliveryFeeSatang = parseMoneyInputToMinor(draft.deliveryFeeStr || '0', currencyCode);
  const immediatePaidSatang = parseMoneyInputToMinor(draft.immediatePaidStr || '0', currencyCode);
  return {
    customerId: draft.customerId || null,
    projectId: draft.projectId || null,
    requestedPriceTier: draft.requestedPriceTier,
    deliveryFeeSatang,
    deliveryFeeTaxable: draft.deliveryFeeTaxable,
    siteAddress: draft.siteAddress.trim(),
    truckDriverNote: draft.truckDriverNote.trim(),
    documentType: draft.documentType,
    paymentTermsMode: draft.paymentTermsMode,
    ...(draft.paymentTermsMode === 'DEPOSIT' || draft.paymentTermsMode === 'CREDIT_AR'
      ? { immediatePaidSatang }
      : {}),
    ...(draft.dueDateIso ? { dueDateIso: draft.dueDateIso } : {}),
    ...(draft.quotationId ? { quotationId: draft.quotationId } : {}),
    deliveryDispatchMode: draft.deliveryDispatchMode,
    enqueueYardPicking: draft.enqueueYardPicking,
  };
}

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

export interface ConstructionPosPanelProps {
  outletId: string;
  bootstrap: BootstrapPayload;
  currentUser: StaffUserDto;
  cart: CartItem[];
  setCart: React.Dispatch<React.SetStateAction<CartItem[]>>;
  cartTotalSatang: number;
  draft: ConstructionPosDraftState;
  setDraft: React.Dispatch<React.SetStateAction<ConstructionPosDraftState>>;
  pendingQuotationToLoad?: QuotationDto | null | undefined;
  onClearPendingQuotation?: (() => void) | undefined;
  onToast: (msg: string, tone?: 'success' | 'warn' | 'error') => void;
}

export const ConstructionPosPanel: React.FC<ConstructionPosPanelProps> = ({
  outletId,
  bootstrap,
  currentUser,
  cart,
  setCart,
  cartTotalSatang,
  draft,
  setDraft,
  pendingQuotationToLoad,
  onClearPendingQuotation,
  onToast,
}) => {
  const { pick, money, currencyCode } = useI18n();
  const [specs, setSpecs] = useState<VariantConstructionSpecDto[]>([]);
  const [uomPacks, setUomPacks] = useState<VariantUomPackDto[]>([]);
  const [priceTiers, setPriceTiers] = useState<VariantPriceTierDto[]>([]);
  const [customers, setCustomers] = useState<CustomerDto[]>([]);
  const [projects, setProjects] = useState<CustomerProjectDto[]>([]);
  const [arSummary, setArSummary] = useState<CustomerArSummaryDto | null>(null);

  // Modals
  const [optionsModalOpen, setOptionsModalOpen] = useState(false);
  const [estimatorModalOpen, setEstimatorModalOpen] = useState(false);
  const [lineEditorModalOpen, setLineEditorModalOpen] = useState(false);

  // Area estimator form
  const [estVariantId, setEstVariantId] = useState('');
  const [estWidthStr, setEstWidthStr] = useState('4');
  const [estLengthStr, setEstLengthStr] = useState('5');
  const [estWastePctStr, setEstWastePctStr] = useState('10');
  const [estCoverageOverrideStr, setEstCoverageOverrideStr] = useState('');
  const [estResult, setEstResult] = useState<MaterialEstimatorResultDto | null>(null);

  const loadConstructionBoot = useCallback(async () => {
    try {
      const boot = await posTransport.getConstructionBootstrap(outletId);
      setSpecs(boot.specs);
      setUomPacks(boot.uomPacks);
      setPriceTiers(boot.priceTiers);
      setCustomers(boot.customers);
      setProjects(boot.projects);
    } catch {
      // keep silent during initial boot
    }
  }, [outletId]);

  useEffect(() => {
    void loadConstructionBoot();
  }, [loadConstructionBoot]);

  useEffect(() => {
    if (!draft.customerId) {
      setArSummary(null);
      return;
    }
    posTransport
      .getCustomerArSummary(draft.customerId)
      .then((res) => setArSummary(res.summary))
      .catch(() => setArSummary(null));
  }, [draft.customerId]);

  // Apply 1-click Quotation -> POS cart conversion when triggered from ConstructionDocsWorkspace
  useEffect(() => {
    if (!pendingQuotationToLoad) return;
    const q = pendingQuotationToLoad;
    setDraft((prev) => ({
      ...prev,
      customerId: q.customerId ?? '',
      projectId: q.projectId ?? '',
      requestedPriceTier: q.priceTierApplied,
      deliveryFeeStr:
        currencyCode === 'LAK'
          ? String(Math.floor(q.deliveryFeeSatang / 100))
          : (q.deliveryFeeSatang / 100).toFixed(2),
      deliveryFeeTaxable: q.deliveryFeeTaxable,
      siteAddress: q.siteAddress,
      quotationId: q.id,
    }));
    const convertedCart: CartItem[] = q.items.map((item, idx) => ({
      cartKey: `${item.variantId}::QT-${q.id}-${idx}`,
      variantId: item.variantId,
      itemName: item.itemName,
      variantName: item.variantName,
      sku: item.sku,
      unitName: item.soldUomName,
      quantityMilli: item.baseQtyMilli,
      unitPriceSatang: item.soldUnitPriceSatang,
      selectedModifierIds: [],
      isWeightedScale: false,
      uomPackId: item.uomPackId,
      soldUomName: item.soldUomName,
      soldQtyMilli: item.soldQtyMilli,
      soldUnitPriceSatang: item.soldUnitPriceSatang,
      conversionFactorMilli: item.conversionFactorMilli,
      cutInstructions: item.cutInstructions || undefined,
      cuttingFeeSatang: item.cuttingFeeSatang || undefined,
    }));
    setCart(convertedCart);
    onClearPendingQuotation?.();
    onToast(
      pick(
        `ดึงใบเสนอราคา ${q.quoteNumber} (${q.items.length} รายการ) เข้าตะกร้าขายแล้ว`,
        `ດຶງໃບສະເໜີລາຄາ ${q.quoteNumber} ເຂົ້າກະຕ່າຂາຍແລ້ວ`,
        `Loaded quotation ${q.quoteNumber} (${q.items.length} lines) into POS cart`
      ),
      'success'
    );
  }, [currencyCode, onClearPendingQuotation, onToast, pendingQuotationToLoad, pick, setCart, setDraft]);

  const specsByVariantId = useMemo(
    () => new Map(specs.map((s) => [s.variantId, s])),
    [specs]
  );

  // Total payload weight in grams across cart
  const totalWeightGrams = useMemo(() => {
    let total = 0;
    for (const item of cart) {
      const spec = specsByVariantId.get(item.variantId);
      if (!spec || spec.weightGramsPerBaseUnit <= 0) continue;
      total += computeLineWeightGrams(item.quantityMilli, spec.weightGramsPerBaseUnit);
    }
    return total;
  }, [cart, specsByVariantId]);

  const selectedCustomer = useMemo(
    () => customers.find((c) => c.id === draft.customerId) ?? null,
    [customers, draft.customerId]
  );

  const creditSoftWarning = useMemo(() => {
    if (!selectedCustomer || !arSummary) return null;
    const isCreditOrDeposit =
      draft.paymentTermsMode === 'CREDIT_AR' || draft.paymentTermsMode === 'DEPOSIT';
    const immediatePaid = parseMoneyInputToMinor(draft.immediatePaidStr || '0', currencyCode);
    const projectedNewAr = isCreditOrDeposit
      ? Math.max(0, cartTotalSatang - (draft.paymentTermsMode === 'DEPOSIT' ? immediatePaid : 0))
      : 0;
    const projectedTotal = arSummary.totalUnpaidBalanceSatang + projectedNewAr;
    const overLimit =
      selectedCustomer.creditEnabled &&
      selectedCustomer.creditLimitSatang > 0 &&
      projectedTotal > selectedCustomer.creditLimitSatang;
    const hasOverdue = arSummary.overdueBalanceSatang > 0;
    if (!overLimit && !hasOverdue) return null;
    return {
      overLimit,
      hasOverdue,
      projectedTotal,
      limit: selectedCustomer.creditLimitSatang,
      overdue: arSummary.overdueBalanceSatang,
    };
  }, [arSummary, cartTotalSatang, currencyCode, draft.immediatePaidStr, draft.paymentTermsMode, selectedCustomer]);

  const weightLabel = useMemo(() => {
    const kgInt = Math.floor(totalWeightGrams / 1000);
    const kgFrac = String(Math.floor((totalWeightGrams % 1000) / 10)).padStart(2, '0');
    if (totalWeightGrams >= 1_000_000) {
      const tonsInt = Math.floor(totalWeightGrams / 1_000_000);
      const tonsRem = Math.floor((totalWeightGrams % 1_000_000) / 10_000);
      return `${kgInt.toLocaleString('en-US')}.${kgFrac} ${pick('กก.', 'ກກ.', 'kg')} (${tonsInt}.${String(tonsRem).padStart(2, '0')} ${pick('ตัน', 'ໂຕນ', 't')})`;
    }
    return `${kgInt.toLocaleString('en-US')}.${kgFrac} ${pick('กก.', 'ກກ.', 'kg')}`;
  }, [pick, totalWeightGrams]);

  const handleRunAreaEstimate = async () => {
    const targetVar = estVariantId || bootstrap.catalogDetailed[0]?.id || '';
    if (!targetVar) return;
    const wMilli = parseDecimalToMilli(estWidthStr);
    const lMilli = parseDecimalToMilli(estLengthStr);
    const areaSqmMilli = Math.round((wMilli * lMilli) / Number(SCALE_MILLI));
    const wastePctInt = Math.max(0, Number.parseInt(estWastePctStr || '0', 10) || 0);
    const covOverride = parseDecimalToMilli(estCoverageOverrideStr);
    if (areaSqmMilli <= 0) {
      onToast(pick('กรุณากรอกความกว้างและยาวมากกว่า 0', 'ກະລຸນາປ້ອນຄວາມກວ້າງ ແລະ ຍາວ', 'Width and length must be > 0'), 'warn');
      return;
    }
    try {
      const res = await posTransport.estimateMaterialArea({
        variantId: targetVar,
        areaSqmMilli,
        wasteBps: wastePctInt * 100,
        ...(covOverride > 0 ? { coverageMilliOverride: covOverride } : {}),
      });
      setEstResult(res.estimate);
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    }
  };

  const handleAddEstimatedToCart = () => {
    if (!estResult) return;
    const targetVar = bootstrap.catalogDetailed.find(
      (v) => v.id === (estVariantId || bootstrap.catalogDetailed[0]?.id)
    );
    if (!targetVar) return;
    const cartKey = `${targetVar.id}::EST-${Date.now()}`;
    setCart((prev) => [
      ...prev,
      {
        cartKey,
        variantId: targetVar.id,
        itemName: targetVar.itemName,
        variantName: targetVar.variantName,
        sku: targetVar.sku,
        unitName: targetVar.unitName,
        quantityMilli: estResult.recommendedQtyMilli,
        unitPriceSatang: targetVar.priceSatang,
        selectedModifierIds: [],
        isWeightedScale: false,
      },
    ]);
    setEstimatorModalOpen(false);
    onToast(
      pick(
        `เพิ่ม "${targetVar.itemName}" จำนวน ${estResult.recommendedUnitsCount} ${targetVar.unitName} เข้าตะกร้าแล้ว`,
        `ເພີ່ມ "${targetVar.itemName}" ຈຳນວນ ${estResult.recommendedUnitsCount} ${targetVar.unitName} ແລ້ວ`,
        `Added ${estResult.recommendedUnitsCount} ${targetVar.unitName} of "${targetVar.itemName}" to cart`
      ),
      'success'
    );
  };

  const handleChangeCartLineUom = (cartKey: string, packId: string) => {
    setCart((prev) =>
      prev.map((item) => {
        if (item.cartKey !== cartKey) return item;
        if (!packId) {
          const baseVar = bootstrap.catalogDetailed.find((v) => v.id === item.variantId);
          return {
            ...item,
            uomPackId: null,
            soldUomName: baseVar?.unitName ?? item.unitName,
            soldQtyMilli: item.soldQtyMilli ?? item.quantityMilli,
            soldUnitPriceSatang: baseVar?.priceSatang ?? item.unitPriceSatang,
            conversionFactorMilli: Number(SCALE_MILLI),
            unitPriceSatang: baseVar?.priceSatang ?? item.unitPriceSatang,
          };
        }
        const pack = uomPacks.find((p) => p.id === packId);
        if (!pack) return item;
        const soldQty = item.soldQtyMilli ?? Number(SCALE_MILLI);
        const baseQty = convertSoldPackToBaseMilli(soldQty, pack.conversionFactorMilli);
        const tierPrice =
          draft.requestedPriceTier === 'WHOLESALE' && pack.wholesalePriceSatang !== null
            ? pack.wholesalePriceSatang
            : draft.requestedPriceTier === 'CONTRACTOR' && pack.contractorPriceSatang !== null
              ? pack.contractorPriceSatang
              : pack.retailPriceSatang;
        return {
          ...item,
          uomPackId: pack.id,
          soldUomName: pack.uomName,
          soldQtyMilli: soldQty,
          conversionFactorMilli: pack.conversionFactorMilli,
          quantityMilli: baseQty,
          soldUnitPriceSatang: tierPrice,
          unitPriceSatang: tierPrice,
        };
      })
    );
  };

  return (
    <div className="space-y-2 mb-3">
      {/* Compact Construction Contractor & Logistics Strip */}
      <div className="rube-card-elevated rounded-xl p-2.5 flex flex-wrap items-center gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-[180px] flex-1">
          <UserCheck className="w-4 h-4 text-primary shrink-0" />
          <select
            aria-label={pick('เลือกลูกค้า / ผู้รับเหมา', 'ເລືອກລູກຄ້າ / ຜູ້ຮັບເໝົາ', 'Select customer')}
            value={draft.customerId}
            onChange={(e) => {
              const id = e.target.value;
              const c = customers.find((x) => x.id === id);
              setDraft((prev) => ({
                ...prev,
                customerId: id,
                projectId: '',
                requestedPriceTier: c ? c.priceTier : 'RETAIL',
                siteAddress: c?.defaultSiteAddress || prev.siteAddress,
              }));
            }}
            className={`flex-1 h-8 rounded-lg border border-hairline bg-surface-1 px-2 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
          >
            <option value="">{pick('ลูกค้าหน้าร้าน (Walk-in)', 'ລູກຄ້າໜ້າຮ້ານ (Walk-in)', 'Walk-in Customer')}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.customerCode} · {c.name} ({c.priceTier})
              </option>
            ))}
          </select>
        </div>

        {draft.customerId && (
          <select
            aria-label={pick('เลือกโครงการหน้างาน', 'ເລືອກໂຄງການໜ້າງານ', 'Select project site')}
            value={draft.projectId}
            onChange={(e) => {
              const pid = e.target.value;
              const p = projects.find((x) => x.id === pid);
              setDraft((prev) => ({
                ...prev,
                projectId: pid,
                siteAddress: p?.siteAddress || prev.siteAddress,
              }));
            }}
            className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2 text-xs text-ink max-w-[180px] ${UI_INTERACTION.focusSelect}`}
          >
            <option value="">{pick('ไม่ระบุโครงการ', 'ບໍ່ລະບຸໂຄງການ', 'No Project Site')}</option>
            {projects
              .filter((p) => p.customerId === draft.customerId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.projectCode} · {p.projectName}
                </option>
              ))}
          </select>
        )}

        <select
          aria-label={pick('ระดับราคาขาย', 'ລະດັບລາຄາຂາຍ', 'Price Tier')}
          value={draft.requestedPriceTier}
          onChange={(e) =>
            setDraft((prev) => ({ ...prev, requestedPriceTier: e.target.value as CustomerPriceTier }))
          }
          className={`h-8 rounded-lg border border-hairline bg-surface-1 px-2 text-xs font-semibold text-primary ${UI_INTERACTION.focusSelect}`}
        >
          <option value="RETAIL">{pick('เรทปลีก (RETAIL)', 'ລາຄາປີກ (RETAIL)', 'RETAIL Tier')}</option>
          <option value="CONTRACTOR">{pick('เรทช่าง (CONTRACTOR)', 'ລາຄາຊ່າງ (CONTRACTOR)', 'CONTRACTOR Tier')}</option>
          <option value="WHOLESALE">{pick('เรทส่ง (WHOLESALE)', 'ລາຄາສົ່ງ (WHOLESALE)', 'WHOLESALE Tier')}</option>
        </select>

        <span
          title={pick('น้ำหนักบรรทุกรวมโดยประมาณในตะกร้า', 'ນ້ຳໜັກບັນທຸກລວມ', 'Estimated cart payload weight')}
          className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-1 px-2.5 h-8 font-mono text-[11px] font-semibold text-ink"
        >
          <Scale className="w-3.5 h-3.5 text-primary" />
          <span>{weightLabel}</span>
        </span>

        <button
          type="button"
          onClick={() => {
            setEstVariantId(bootstrap.catalogDetailed[0]?.id ?? '');
            setEstResult(null);
            setEstimatorModalOpen(true);
          }}
          className={`inline-flex items-center gap-1 rounded-full border border-hairline bg-canvas px-3 h-8 font-semibold text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
        >
          <Calculator className="w-3.5 h-3.5" />
          <span>{pick('คำนวณพื้นที่ (ตร.ม.)', 'ຄຳນວນພື້ນທີ່ (ຕມ.)', 'Area Estimator')}</span>
        </button>

        {cart.length > 0 && (
          <button
            type="button"
            onClick={() => setLineEditorModalOpen(true)}
            className={`inline-flex items-center gap-1 rounded-full border border-hairline bg-canvas px-3 h-8 font-semibold text-ink hover:border-primary hover:text-primary ${UI_INTERACTION.focusButton}`}
          >
            <Scissors className="w-3.5 h-3.5" />
            <span>{pick('หน่วยขาย / สั่งตัด / S/N', 'ໜ່ວຍຂາຍ / ສັ່ງຕັດ / S/N', 'UOM / Cut / S/N')}</span>
          </button>
        )}

        <button
          type="button"
          onClick={() => setOptionsModalOpen(true)}
          className={`inline-flex items-center gap-1 rounded-full px-3 h-8 font-semibold ${
            draft.paymentTermsMode !== 'IMMEDIATE' ||
            draft.documentType === 'FULL_TAX_INVOICE' ||
            draft.deliveryDispatchMode === 'HOLD_FOR_LATER'
              ? 'bg-primary text-white'
              : 'border border-hairline bg-canvas text-ink hover:border-primary'
          } ${UI_INTERACTION.focusButton}`}
        >
          <Truck className="w-3.5 h-3.5" />
          <span>
            {pick('จัดส่ง / เครดิต / A4 INV', 'ຈັດສົ່ງ / ເຄຣດິດ / A4 INV', 'Delivery / Credit / A4')}
          </span>
        </button>
      </div>

      {/* Soft Warning Banner for Contractor Credit Limit / Overdue AR */}
      {creditSoftWarning && (
        <div
          role="status"
          className="rounded-xl border border-amber-400 bg-amber-50 px-3.5 py-2 text-xs text-amber-950 flex items-center gap-2"
        >
          <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
          <span>
            {creditSoftWarning.overLimit &&
              pick(
                `คำเตือนวงเงินเครดิต (Soft Warning): ยอดหนี้รวมหลังบิลนี้ ${money(creditSoftWarning.projectedTotal)} เกินวงเงินที่ตั้งไว้ ${money(creditSoftWarning.limit)} (ยังขายต่อได้ โดยระบบจะลงบันทึก Audit Log) `,
                `ຄຳເຕືອນວົງເງິນເຄຣດິດ: ຍອດໜີ້ລວມ ${money(creditSoftWarning.projectedTotal)} ເກີນວົງເງິນ ${money(creditSoftWarning.limit)} `,
                `Credit Limit Soft Warning: Projected AR ${money(creditSoftWarning.projectedTotal)} exceeds limit ${money(creditSoftWarning.limit)} (sale permitted with audit log). `
              )}
            {creditSoftWarning.hasOverdue &&
              pick(
                `มีบิลเกินกำหนดชำระค้างอยู่ ${money(creditSoftWarning.overdue)}`,
                `ມີບິນເກີນກຳນົດຊຳລະຄ້າງຢູ່ ${money(creditSoftWarning.overdue)}`,
                `Customer has overdue AR of ${money(creditSoftWarning.overdue)}.`
              )}
          </span>
        </div>
      )}

      {/* Active Construction Summary Chips */}
      {(draft.paymentTermsMode !== 'IMMEDIATE' ||
        draft.documentType === 'FULL_TAX_INVOICE' ||
        draft.deliveryDispatchMode === 'HOLD_FOR_LATER' ||
        draft.quotationId) && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          {draft.documentType === 'FULL_TAX_INVOICE' && (
            <span className="inline-flex items-center gap-1 rounded-full bg-teal-100 text-teal-900 px-2.5 py-0.5 font-semibold">
              <FileText className="w-3 h-3" />
              A4 INV
            </span>
          )}
          {draft.paymentTermsMode !== 'IMMEDIATE' && (
            <span className="rounded-full bg-blue-100 text-blue-900 px-2.5 py-0.5 font-semibold">
              {draft.paymentTermsMode === 'DEPOSIT'
                ? pick(`มัดจำ ${draft.immediatePaidStr}`, `ມັດຈຳ ${draft.immediatePaidStr}`, `Deposit ${draft.immediatePaidStr}`)
                : pick('เครดิต AR ผู้รับเหมา', 'ເຄຣດິດ AR ຜູ້ຮັບເໝົາ', 'Contractor Credit AR')}
            </span>
          )}
          {draft.deliveryDispatchMode === 'HOLD_FOR_LATER' && (
            <span className="rounded-full bg-amber-100 text-amber-900 px-2.5 py-0.5 font-semibold">
              {pick('ฝากของไว้รับทีหลัง (Partial DN)', 'ຝາກເຄື່ອງໄວ້ຮັບພາຍຫຼັງ', 'Hold for Partial Delivery')}
            </span>
          )}
          {draft.quotationId && (
            <span className="rounded-full bg-surface-2 text-ink px-2.5 py-0.5 font-mono">
              QT: {draft.quotationId}
            </span>
          )}
        </div>
      )}

      {/* MODAL 1: MATERIAL AREA ESTIMATOR */}
      <ModalDialog
        open={estimatorModalOpen}
        onClose={() => setEstimatorModalOpen(false)}
        ariaLabel={pick('คำนวณพื้นที่วัสดุก่อสร้าง', 'ຄຳນວນພື້ນທີ່ວັດສະດຸ', 'Material Area Estimator')}
        maxWidthClass="max-w-lg"
      >
        <div className="p-5 space-y-4 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink flex items-center gap-2">
            <Calculator className="w-5 h-5 text-primary" />
            <span>{pick('เครื่องคำนวณวัสดุปูพื้น / ผนัง / สี (ตร.ม.)', 'ເຄື່ອງຄຳນວນວັດສະດຸ (ຕມ.)', 'Material Area Estimator (sqm)')}</span>
          </h1>
          <div className="space-y-3">
            <div>
              <label className="block font-semibold mb-1">{pick('เลือกสินค้า', 'ເລືອກສິນຄ້າ', 'Material Item')}</label>
              <select
                value={estVariantId}
                onChange={(e) => setEstVariantId(e.target.value)}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-3"
              >
                {bootstrap.catalogDetailed.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.itemName} ({v.unitName})
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block font-semibold mb-1">{pick('กว้าง (ม.)', 'ກວ້າງ (ມ.)', 'Width (m)')}</label>
                <input
                  type="text"
                  value={estWidthStr}
                  onChange={(e) => setEstWidthStr(e.target.value)}
                  className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{pick('ยาว (ม.)', 'ຍາວ (ມ.)', 'Length (m)')}</label>
                <input
                  type="text"
                  value={estLengthStr}
                  onChange={(e) => setEstLengthStr(e.target.value)}
                  className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{pick('เผื่อเสีย (%)', 'ເຜື່ອເສຍ (%)', 'Waste (%)')}</label>
                <input
                  type="text"
                  value={estWastePctStr}
                  onChange={(e) => setEstWastePctStr(e.target.value)}
                  className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block font-semibold mb-1">
                {pick('พื้นที่ครอบคลุมต่อ 1 หน่วย (ตร.ม. — เว้นว่างเพื่อใช้ค่า Spec)', 'ພື້ນທີ່ຕໍ່ 1 ໜ່ວຍ (ຕມ.)', 'Coverage per unit (sqm, optional override)')}
              </label>
              <input
                type="text"
                value={estCoverageOverrideStr}
                onChange={(e) => setEstCoverageOverrideStr(e.target.value)}
                placeholder="1.44"
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
              />
            </div>
            <button
              type="button"
              onClick={() => void handleRunAreaEstimate()}
              className="w-full h-9 rounded-full bg-ink text-white font-semibold"
            >
              {pick('คำนวณจำนวนที่ต้องใช้', 'ຄຳນວນຈຳນວນທີ່ຕ້ອງໃຊ້', 'Calculate Required Units')}
            </button>

            {estResult && (
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3.5 space-y-1 text-emerald-950">
                <div className="font-bold text-sm">
                  {pick('แนะนำสั่งซื้อ:', 'ແນະນຳສັ່ງຊື້:', 'Recommended:')}{' '}
                  <span className="font-mono text-lg text-emerald-700">{estResult.recommendedUnitsCount}</span>{' '}
                  {pick('หน่วย (ปัดขึ้นเต็มกล่อง/ถัง)', 'ໜ່ວຍ', 'whole units')}
                </div>
                <div className="text-[11px]">
                  {pick('พื้นที่รวมเผื่อเสีย:', 'ພື້ນທີ່ລວມເຜື່ອເສຍ:', 'Required area with waste:')}{' '}
                  <span className="font-mono">{formatMilliUnitsToQtyString(estResult.requiredAreaWithWasteMilli, 'sqm')}</span> ·{' '}
                  {pick('ปูได้จริง:', 'ປູໄດ້ຈິງ:', 'Covered:')}{' '}
                  <span className="font-mono">{formatMilliUnitsToQtyString(estResult.coveredAreaMilli, 'sqm')}</span>
                </div>
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setEstimatorModalOpen(false)}
              className="h-9 rounded-full border border-hairline px-4 font-semibold"
            >
              {pick('ปิด', 'ປິດ', 'Close')}
            </button>
            {estResult && (
              <button
                type="button"
                onClick={handleAddEstimatedToCart}
                className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
              >
                {pick('เพิ่มลงตะกร้าขาย', 'ເພີ່ມລົງກະຕ່າຂາຍ', 'Add to POS Cart')}
              </button>
            )}
          </div>
        </div>
      </ModalDialog>

      {/* MODAL 2: DELIVERY, CREDIT AR & A4 INV OPTIONS */}
      <ModalDialog
        open={optionsModalOpen}
        onClose={() => setOptionsModalOpen(false)}
        ariaLabel={pick('ตั้งค่าการจัดส่ง เครดิต และเอกสาร A4', 'ຕັ້ງຄ່າຈັດສົ່ງ ເຄຣດິດ ແລະ A4', 'Construction Checkout Options')}
        maxWidthClass="max-w-xl"
      >
        <div className="p-5 space-y-3.5 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink flex items-center gap-2">
            <Truck className="w-5 h-5 text-primary" />
            <span>{pick('ตั้งค่าจัดส่ง / เครดิตผู้รับเหมา / เอกสาร A4', 'ຕັ້ງຄ່າຈັດສົ່ງ / ເຄຣດິດ / A4', 'Delivery, Contractor Credit & A4 Invoice')}</span>
          </h1>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-semibold mb-1">{pick('รูปแบบเอกสาร', 'ຮູບແບບເອກະສານ', 'Document Type')}</label>
              <select
                value={draft.documentType}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    documentType: e.target.value as ConstructionDocumentType,
                  }))
                }
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              >
                <option value="ABB_RECEIPT">{pick('ใบเสร็จย่อ 80mm (ABB)', 'ໃບບິນຫຍໍ້ 80mm (ABB)', '80mm Thermal Receipt (ABB)')}</option>
                <option value="FULL_TAX_INVOICE">{pick('ใบกำกับภาษีเต็มรูป A4 (INV)', 'ໃບກຳກັບອາກອນເຕັມຮູບ A4 (INV)', 'Full Tax Invoice A4 (INV)')}</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">{pick('เงื่อนไขการชำระเงิน', 'ເງື່ອນໄຂການຊຳລະເງິນ', 'Payment Terms')}</label>
              <select
                value={draft.paymentTermsMode}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    paymentTermsMode: e.target.value as ConstructionPaymentTermsMode,
                  }))
                }
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              >
                <option value="IMMEDIATE">{pick('ชำระเต็มจำนวนทันที', 'ຊຳລະເຕັມຈຳນວນທັນທີ', 'Pay in Full Now')}</option>
                <option value="DEPOSIT">{pick('รับมัดจำบางส่วน + ตั้งหนี้ส่วนที่เหลือ', 'ມັດຈຳບາງສ່ວນ + ຄ້າງຊຳລະ', 'Partial Deposit + AR Balance')}</option>
                <option value="CREDIT_AR">{pick('เครดิตผู้รับเหมา (ลงบัญชี AR ทั้งหมด)', 'ເຄຣດິດຜູ້ຮັບເໝົາ (AR)', 'Contractor Credit AR')}</option>
              </select>
            </div>

            {draft.paymentTermsMode === 'DEPOSIT' && (
              <div>
                <label className="block font-semibold mb-1">
                  {pick('ยอดมัดจำที่รับวันนี้', 'ຍອດມັດຈຳທີ່ຮັບວັນນີ້', 'Immediate Deposit')} ({currencyCode})
                </label>
                <input
                  type="text"
                  value={draft.immediatePaidStr}
                  onChange={(e) => setDraft((prev) => ({ ...prev, immediatePaidStr: e.target.value }))}
                  className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
                />
              </div>
            )}

            {draft.paymentTermsMode !== 'IMMEDIATE' && (
              <div>
                <label className="block font-semibold mb-1">{pick('วันครบกำหนดชำระ (ไม่บังคับ)', 'ວັນຄົບກຳນົດຊຳລະ', 'Due Date (optional)')}</label>
                <input
                  type="date"
                  value={draft.dueDateIso}
                  onChange={(e) => setDraft((prev) => ({ ...prev, dueDateIso: e.target.value }))}
                  className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
                />
              </div>
            )}

            <div>
              <label className="block font-semibold mb-1">{pick('ค่าขนส่ง', 'ຄ່າຂົນສົ່ງ', 'Delivery Fee')} ({currencyCode})</label>
              <input
                type="text"
                value={draft.deliveryFeeStr}
                onChange={(e) => setDraft((prev) => ({ ...prev, deliveryFeeStr: e.target.value }))}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5 font-mono"
              />
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 h-9 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={draft.deliveryFeeTaxable}
                  onChange={(e) => setDraft((prev) => ({ ...prev, deliveryFeeTaxable: e.target.checked }))}
                />
                <span>{pick('คิด VAT บนค่าขนส่ง (ค่าเริ่มต้น: ยกเว้น VAT)', 'ຄິດ VAT ຄ່າຂົນສົ່ງ', 'Apply VAT on Delivery Fee')}</span>
              </label>
            </div>

            <div>
              <label className="block font-semibold mb-1">{pick('การรับ/ส่งสินค้า', 'ການຮັບ/ສົ່ງສິນຄ້າ', 'Delivery Dispatch')}</label>
              <select
                value={draft.deliveryDispatchMode}
                onChange={(e) =>
                  setDraft((prev) => ({
                    ...prev,
                    deliveryDispatchMode: e.target.value as 'FULL_NOW' | 'HOLD_FOR_LATER',
                  }))
                }
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              >
                <option value="FULL_NOW">{pick('รับของครบวันนี้ (ออก DN เต็มจำนวน)', 'ຮັບເຄື່ອງຄົບວັນນີ້', 'Deliver Full Today')}</option>
                <option value="HOLD_FOR_LATER">{pick('ฝากไว้ที่ร้าน / ทยอยส่งทีหลัง', 'ຝາກໄວ້ຮ້ານ / ທະຍອຍສົ່ງພາຍຫຼັງ', 'Hold for Partial Delivery Later')}</option>
              </select>
            </div>
            <div className="flex items-end">
              <label className="inline-flex items-center gap-2 h-9 cursor-pointer font-semibold">
                <input
                  type="checkbox"
                  checked={draft.enqueueYardPicking}
                  onChange={(e) => setDraft((prev) => ({ ...prev, enqueueYardPicking: e.target.checked }))}
                />
                <span>{pick('ส่งคิวขึ้นจอลานจัดวัสดุ (Yard Picking)', 'ສົ່ງຄິວຂຶ້ນຈໍລານຈັດວັດສະດຸ', 'Send to Yard Picking Display')}</span>
              </label>
            </div>

            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">{pick('ที่อยู่หน้างาน / สถานที่จัดส่ง', 'ທີ່ຢູ່ໜ້າງານ / ສະຖານທີ່ຈັດສົ່ງ', 'Site Address')}</label>
              <input
                type="text"
                value={draft.siteAddress}
                onChange={(e) => setDraft((prev) => ({ ...prev, siteAddress: e.target.value }))}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block font-semibold mb-1">{pick('ทะเบียนรถ / คนขับ', 'ທະບຽນລົດ / ຄົນຂັບ', 'Truck Plate / Driver Note')}</label>
              <input
                type="text"
                value={draft.truckDriverNote}
                onChange={(e) => setDraft((prev) => ({ ...prev, truckDriverNote: e.target.value }))}
                className="w-full h-9 rounded-lg border border-hairline bg-surface-1 px-2.5"
              />
            </div>

            {currentUser.role === 'CASHIER' && (
              <div className="sm:col-span-2 rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                <label className="block font-semibold text-amber-900 mb-1">
                  {pick(
                    'PIN ผู้จัดการ (กรณีให้เรทช่างกับลูกค้า Walk-in หรือขายต่ำกว่า Floor Price)',
                    'PIN ຜູ້ຈັດການ (ສຳລັບອະນຸມັດລາຄາພິເສດ)',
                    'Manager PIN Override (for Walk-in Tier or Floor Price override)'
                  )}
                </label>
                <input
                  type="password"
                  value={draft.managerOverridePin}
                  onChange={(e) => setDraft((prev) => ({ ...prev, managerOverridePin: e.target.value }))}
                  placeholder="PIN"
                  className="w-44 h-8 rounded border border-amber-400 bg-white px-2.5 font-mono"
                />
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setOptionsModalOpen(false)}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('ตกลง', 'ຕົກລົງ', 'Done')}
            </button>
          </div>
        </div>
      </ModalDialog>

      {/* MODAL 3: PER-LINE UOM PACK, CUT-TO-LENGTH & SERIAL/LOT/TINT EDITOR */}
      <ModalDialog
        open={lineEditorModalOpen}
        onClose={() => setLineEditorModalOpen(false)}
        ariaLabel={pick('จัดการหน่วยขาย สั่งตัด และรหัส Serial/สี', 'ຈັດການໜ່ວຍຂາຍ ສັ່ງຕັດ ແລະ Serial', 'Line UOM, Cut & Serial Editor')}
        maxWidthClass="max-w-3xl"
      >
        <div className="p-5 space-y-3 text-xs">
          <h1 className="font-google-display text-base font-bold text-ink flex items-center gap-2">
            <Layers className="w-5 h-5 text-primary" />
            <span>{pick('ตั้งค่าหน่วยขาย (Multi-UOM) · สั่งตัด · Serial / ล็อต / รหัสสี', 'ຕັ້ງຄ່າໜ່ວຍຂາຍ · ສັ່ງຕັດ · Serial / ລັອດ / ສີ', 'Line Multi-UOM, Cut-to-Length & Serial/Tint')}</span>
          </h1>
          <div className="space-y-2.5 max-h-[60vh] overflow-auto">
            {cart.map((line) => {
              const packs = uomPacks.filter((p) => p.variantId === line.variantId && p.canSell && p.active);
              const matchedTiers = priceTiers.filter(
                (t) => t.variantId === line.variantId && t.priceTier === draft.requestedPriceTier
              );
              return (
                <div key={line.cartKey} className="rounded-xl border border-hairline p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-ink">
                      {line.itemName}{' '}
                      <span className="font-mono text-[11px] font-normal text-ink-muted">
                        ({formatMilliUnitsToQtyString(line.soldQtyMilli ?? line.quantityMilli, line.soldUomName || line.unitName)})
                      </span>
                    </div>
                    {matchedTiers.length > 0 && (
                      <span className="text-[10px] text-primary font-semibold">
                        {pick('มีเรทราคาขั้นบันได', 'ມີເຣດລາຄາຂັ້ນບັນໄດ', 'Qty-break rules')}: {matchedTiers.length}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-0.5">{pick('หน่วยขาย (UOM Pack)', 'ໜ່ວຍຂາຍ', 'UOM Pack')}</label>
                      <select
                        value={line.uomPackId ?? ''}
                        onChange={(e) => handleChangeCartLineUom(line.cartKey, e.target.value)}
                        className="w-full h-8 rounded border border-hairline bg-surface-1 px-2"
                      >
                        <option value="">{pick('หน่วยพื้นฐาน', 'ໜ່ວຍພື້ນຖານ', 'Base Unit')}</option>
                        {packs.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.uomName} (×{p.conversionFactorMilli / 1000})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-0.5">{pick('คำสั่งตัดวัสดุ', 'ຄຳສັ່ງຕັດ', 'Cut Instructions')}</label>
                      <input
                        type="text"
                        value={line.cutInstructions ?? ''}
                        onChange={(e) =>
                          setCart((prev) =>
                            prev.map((x) =>
                              x.cartKey === line.cartKey ? { ...x, cutInstructions: e.target.value } : x
                            )
                          )
                        }
                        placeholder={pick('เช่น ตัด 3 ม. × 4 ท่อน', 'ຕັດ 3 ມ. × 4 ທ່ອນ', 'e.g. Cut 3m x 4')}
                        className="w-full h-8 rounded border border-hairline bg-surface-1 px-2"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-0.5">{pick('ค่าบริการตัด', 'ຄ່າບໍລິການຕັດ', 'Cutting Fee')} ({currencyCode})</label>
                      <input
                        type="text"
                        value={line.cuttingFeeSatang ? String(line.cuttingFeeSatang / 100) : '0'}
                        onChange={(e) =>
                          setCart((prev) =>
                            prev.map((x) =>
                              x.cartKey === line.cartKey
                                ? { ...x, cuttingFeeSatang: parseMoneyInputToMinor(e.target.value || '0', currencyCode) }
                                : x
                            )
                          )
                        }
                        className="w-full h-8 rounded border border-hairline bg-surface-1 px-2 font-mono text-right"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] text-ink-muted mb-0.5">{pick('Serial / Lot / สูตรสี', 'Serial / Lot / ສູດສີ', 'Serial / Lot / Tint')}</label>
                      <input
                        type="text"
                        value={line.serialOrLotTag || line.tintFormulaCode || ''}
                        onChange={(e) =>
                          setCart((prev) =>
                            prev.map((x) =>
                              x.cartKey === line.cartKey
                                ? { ...x, serialOrLotTag: e.target.value, tintFormulaCode: e.target.value }
                                : x
                            )
                          )
                        }
                        placeholder="SN / LOT / TOA-8210"
                        className="w-full h-8 rounded border border-hairline bg-surface-1 px-2 font-mono"
                      />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          <div className="flex justify-end pt-2 border-t border-hairline">
            <button
              type="button"
              onClick={() => setLineEditorModalOpen(false)}
              className="h-9 rounded-full bg-primary px-5 font-semibold text-white"
            >
              {pick('บันทึกและปิด', 'ບັນທຶກ ແລະ ປິດ', 'Save & Close')}
            </button>
          </div>
        </div>
      </ModalDialog>
    </div>
  );
};
