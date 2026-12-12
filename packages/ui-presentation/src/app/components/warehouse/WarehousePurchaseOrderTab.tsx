/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehousePurchaseOrderTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { posTransport } from '../../api/pos-transport.ts';
import { formatMicroUnitCostForInput } from '../../../../../shared-contracts/src/currency.ts';
import { Plus, X, Printer } from 'lucide-react';
import { type BootstrapPayload, type CatalogVariantDetailDto, type VariantUomPackDto } from '../../types.ts';
import { type BarcodeQueueEntry } from '../BarcodeLabelPrintWorkspace.tsx';
import { getWarehouseProfileCopy } from '../../utils/profile-domain.ts';
import React, { useState, type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from './warehouse-types.ts';
import type { CurrencyCode } from '../../../../../shared-contracts/src/currency.ts';

export interface WarehousePurchaseOrderTabProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  constructionUomPacks?: VariantUomPackDto[] | undefined;
  currencyCode: CurrencyCode;
  handlePreviewPo: () => Promise<void>;
  handleReceivePo: () => Promise<void>;
  isLaos: boolean;
  lastReceivedPoBatch: { poNumber: string; items: BarcodeQueueEntry[]; } | null;
  onRefreshState?: (() => Promise<void>) | undefined;
  onToast: (msg: string, tone?: "success" | "warn" | "error" | undefined) => void;
  poHistory: { id: string; poNumber: string; supplierName: string; status: string; subtotalSatang: number; totalLandedCostSatang: number; grandTotalSatang: number; lineCount: number; receivedAt: string | null; createdAt: string; }[];
  poLandedCosts: { costType: "FREIGHT" | "CUSTOMS_DUTY" | "INSURANCE" | "HANDLING" | "OTHER"; description: string; amountBahtInput: string; }[];
  poLines: { variantId: string; uomPackId?: string | undefined; qtyInput: string; unitCostBahtInput: string; }[];
  poPreviewLines: { variantId: string; itemName: string; receivedQtyMilli: number; baseUnitCostMicroBaht: number; allocatedLandedCostMicroBaht: number; effectiveUnitCostMicroBaht: number; stockBeforeMilli: number; stockAfterMilli: number; macBeforeMicroBaht: number; macAfterMicroBaht: number; triggeredNegativeStockGuard: boolean; }[] | null;
  poSupplierId: string;
  purchasableVariants: CatalogVariantDetailDto[];
  setBarcodeQueue: Dispatch<SetStateAction<BarcodeQueueEntry[]>>;
  setPoLandedCosts: Dispatch<SetStateAction<{ costType: "FREIGHT" | "CUSTOMS_DUTY" | "INSURANCE" | "HANDLING" | "OTHER"; description: string; amountBahtInput: string; }[]>>;
  setPoLines: Dispatch<SetStateAction<{ variantId: string; uomPackId?: string | undefined; qtyInput: string; unitCostBahtInput: string; }[]>>;
  setPoSupplierId: Dispatch<SetStateAction<string>>;
  setSubTab: Dispatch<SetStateAction<WmsSubTab>>;
  subTab: WmsSubTab;
  unitCost: (microUnits: number) => string;
}

export const WarehousePurchaseOrderTab: React.FC<WarehousePurchaseOrderTabProps> = ({
  bootstrap,
  busy,
  constructionUomPacks = [],
  currencyCode,
  handlePreviewPo,
  handleReceivePo,
  isLaos,
  lastReceivedPoBatch,
  onRefreshState,
  onToast,
  poHistory,
  poLandedCosts,
  poLines,
  poPreviewLines,
  poSupplierId,
  purchasableVariants,
  setBarcodeQueue,
  setPoLandedCosts,
  setPoLines,
  setPoSupplierId,
  setSubTab,
  subTab,
  unitCost,
}) => {
  const { locale, money, pick } = useI18n();
  const profileCopy = getWarehouseProfileCopy(bootstrap.profile, locale);
  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supplierSaving, setSupplierSaving] = useState(false);
  const [supCode, setSupCode] = useState('');
  const [supName, setSupName] = useState('');
  const [supPhone, setSupPhone] = useState('');
  const [supTaxId, setSupTaxId] = useState('');

  const handleSaveNewSupplier = async () => {
    const cleanCode = supCode.trim().toUpperCase();
    const cleanName = supName.trim();
    if (!cleanCode || !cleanName) {
      onToast(
        pick(
          'กรุณากรอกรหัสและชื่อผู้จำหน่าย (Supplier)',
          'ກະລຸນາປ້ອນລະຫັດ ແລະ ຊື່ຜູ້ຈຳໜ່າຍ (Supplier)',
          'Please enter supplier code and name'
        ),
        'warn'
      );
      return;
    }
    setSupplierSaving(true);
    try {
      const res = await posTransport.upsertSupplier({
        code: cleanCode,
        name: cleanName,
        ...(supPhone.trim() ? { phone: supPhone.trim() } : {}),
        ...(supTaxId.trim() ? { taxId: supTaxId.trim() } : {}),
      });
      if (onRefreshState) {
        await onRefreshState();
      }
      setPoSupplierId(res.supplier.id);
      setSupCode('');
      setSupName('');
      setSupPhone('');
      setSupTaxId('');
      setSupplierModalOpen(false);
      onToast(
        pick(
          `เพิ่มผู้จำหน่าย "${res.supplier.name}" สำเร็จ`,
          `ເພີ່ມຜູ້ຈຳໜ່າຍ "${res.supplier.name}" ສຳເລັດ`,
          `Added supplier "${res.supplier.name}"`
        ),
        'success'
      );
    } catch (err) {
      onToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setSupplierSaving(false);
    }
  };
  return (
<>
      {subTab === 'PO_LANDED' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          <div className="lg:col-span-7 rounded-[4px] border border-hairline bg-canvas p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline pb-4">
              <div>
                <h3 className="font-google-display text-[20px] font-normal text-ink">
                  {pick(
                    'ออกใบรับสินค้าเข้าคลัง (PO) & ปันส่วนค่าขนส่งแฝง',
                    'ອອກໃບຮັບສິນຄ້າເຂົ້າສາງ (PO) & ປັນສ່ວນຄ່າຂົນສົ່ງແຝງ',
                    'Receive Purchase Order (PO) & Landed Cost Allocation'
                  )}
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {pick(
                    'คำนวณด้วยสมการ i128 Largest Remainder กระจายเศษไมโครบาทครบ 100%',
                    'ຄຳນວນດ້ວຍສົມຜົນ i128 Largest Remainder ກະຈາຍເສດຄ່າໃຊ້ຈ່າຍຄົບ 100%',
                    'Allocated via exact i128 Largest Remainder rounding with 100% conservation'
                  )}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 max-w-full">
                <select
                  aria-label={pick('เลือกผู้จำหน่ายสำหรับใบรับสินค้า', 'ເລືອກຜູ້ຈຳໜ່າຍສຳລັບໃບຮັບສິນຄ້າ', 'Select PO Supplier')}
                  value={poSupplierId}
                  onChange={(e) => setPoSupplierId(e.target.value)}
                  className={`h-11 max-w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  {bootstrap.suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} — {s.name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setSupplierModalOpen(true)}
                  className={`inline-flex h-11 items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>{pick('เพิ่มผู้จำหน่าย', 'ເພີ່ມຜູ້ຈຳໜ່າຍ', 'Add Supplier')}</span>
                </button>
              </div>
            </div>

            {/* PO Item Lines */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-ink-muted">
                  {pick('รายการสินค้าที่รับเข้า', 'ລາຍການສິນຄ້າທີ່ຮັບເຂົ້າ', 'Received Line Items')}
                </span>
                <button
                  type="button"
                  disabled={purchasableVariants.length === 0}
                  onClick={() =>
                    setPoLines((prev) => [
                      ...prev,
                      {
                        variantId: purchasableVariants[0]?.id ?? '',
                        qtyInput: '10.000',
                        unitCostBahtInput: purchasableVariants[0]
                          ? formatMicroUnitCostForInput(purchasableVariants[0].defaultPurchaseCostMicroBaht ?? 0, currencyCode)
                          : isLaos
                            ? '10000'
                            : '10.0000',
                      },
                    ])
                  }
                  className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1 text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 flex items-center gap-1 ${UI_INTERACTION.focusButton}`}
                >
                  <Plus className="h-3.5 w-3.5" /> {pick('เพิ่มแถวสินค้า', 'ເພີ່ມແຖວສິນຄ້າ', 'Add Line')}
                </button>
              </div>

              {purchasableVariants.length === 0 ? (
                <div className="rounded-[8px] bg-primary-soft p-4 text-xs text-ink">
                  {profileCopy.poEmptyCatalogHint}
                </div>
              ) : (
                poLines.map((line, idx) => {
                  const purchasablePacks =
                    bootstrap.profile === 'CONSTRUCTION'
                      ? constructionUomPacks.filter(
                          (p) => p.variantId === line.variantId && p.active && p.canPurchase
                        )
                      : [];
                  return (
                  <div
                    key={idx}
                    className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-[4px] border border-hairline bg-surface-1 p-2.5"
                  >
                    <div className={purchasablePacks.length > 0 ? 'sm:col-span-4' : 'sm:col-span-6'}>
                      <select
                        aria-label={pick(`สินค้าแถวที่ ${idx + 1}`, `ສິນຄ້າແຖວທີ ${idx + 1}`, `Item line ${idx + 1}`)}
                        value={line.variantId}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPoLines((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, variantId: val, uomPackId: undefined } : r))
                          );
                        }}
                        className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                      >
                        {purchasableVariants.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.itemName} ({v.unitName})
                          </option>
                        ))}
                      </select>
                    </div>
                    {purchasablePacks.length > 0 && (
                      <div className="sm:col-span-2">
                        <select
                          aria-label={pick(`หน่วยรับเข้าแถวที่ ${idx + 1}`, `ໜ່ວຍຮັບເຂົ້າແຖວທີ ${idx + 1}`, `Receive UOM line ${idx + 1}`)}
                          value={line.uomPackId ?? ''}
                          onChange={(e) => {
                            const packId = e.target.value || undefined;
                            setPoLines((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, uomPackId: packId } : r))
                            );
                          }}
                          className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                        >
                          <option value="">{pick('หน่วยฐาน', 'ໜ່ວຍຖານ', 'Base')}</option>
                          {purchasablePacks.map((p) => (
                            <option key={p.id} value={p.id}>
                              {p.uomName} (×{p.conversionFactorMilli / 1000})
                            </option>
                          ))}
                        </select>
                      </div>
                    )}
                    <div className="sm:col-span-3">
                      <input
                        type="text"
                        aria-label={pick(`จำนวนสินค้าแถวที่ ${idx + 1}`, `ຈຳນວນສິນຄ້າແຖວທີ ${idx + 1}`, `Quantity line ${idx + 1}`)}
                        value={line.qtyInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPoLines((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, qtyInput: val } : r))
                          );
                        }}
                        placeholder={pick('จำนวน', 'ຈຳນວນ', 'Qty')}
                        className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-right text-xs text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <input
                        type="text"
                        aria-label={pick(`ต้นทุนต่อหน่วยแถวที่ ${idx + 1}`, `ຕົ້ນທຶນຕໍ່ໜ່ວຍແຖວທີ ${idx + 1}`, `Unit cost line ${idx + 1}`)}
                        value={line.unitCostBahtInput}
                        onChange={(e) => {
                          const val = e.target.value;
                          setPoLines((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, unitCostBahtInput: val } : r))
                          );
                        }}
                        placeholder={pick('ทุน/หน่วย', 'ທຶນ/ໜ່ວຍ', 'Unit Cost')}
                        className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-right text-xs text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                      />
                    </div>
                    <div className="sm:col-span-1 text-right sm:text-center">
                      {poLines.length > 1 && (
                        <button
                          type="button"
                          aria-label={pick(`ลบแถวสินค้าที่ ${idx + 1}`, `ລຶບແຖວສິນຄ້າທີ ${idx + 1}`, `Remove line ${idx + 1}`)}
                          onClick={() => setPoLines((prev) => prev.filter((_, i) => i !== idx))}
                          className={`inline-flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:bg-canvas hover:text-ink ${UI_INTERACTION.focusButton}`}
                        >
                          <X className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>
                  );
                })
              )}
            </div>

            {/* Landed Cost Lines */}
            <div className="space-y-2.5 pt-3 border-t border-hairline">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-medium text-ink-muted">
                  {pick('ค่าใช้จ่ายแฝงในการนำเข้า/ขนส่ง', 'ຄ່າໃຊ້ຈ່າຍແຝງໃນການຂົນສົ່ງ', 'Landed Costs')} ({currencyCode})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setPoLandedCosts((prev) => [
                      ...prev,
                      {
                        costType: 'HANDLING',
                        description: profileCopy.poDefaultHandlingDesc,
                        amountBahtInput: isLaos ? '20000' : '100.00',
                      },
                    ])
                  }
                  className={`rounded-[48px] border border-hairline bg-canvas px-3.5 py-1 text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 flex items-center gap-1 ${UI_INTERACTION.focusButton}`}
                >
                  <Plus className="h-3.5 w-3.5" /> {pick('เพิ่มค่าขนส่งแฝง', 'ເພີ່ມຄ່າຂົນສົ່ງແຝງ', 'Add Landed Cost')}
                </button>
              </div>
              {poLandedCosts.map((lc, idx) => (
                <div
                  key={idx}
                  className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center rounded-[4px] border border-hairline bg-surface-1 p-2.5"
                >
                  <div className="sm:col-span-4">
                    <select
                      aria-label={pick(`ประเภทค่าใช้จ่ายแฝงที่ ${idx + 1}`, `ປະເພດຄ່າໃຊ້ຈ່າຍແຝງທີ ${idx + 1}`, `Landed cost type ${idx + 1}`)}
                      value={lc.costType}
                      onChange={(e) => {
                        const val = e.target.value as typeof lc.costType;
                        setPoLandedCosts((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, costType: val } : r))
                        );
                      }}
                      className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
                    >
                      <option value="FREIGHT">{pick('FREIGHT (ค่าขนส่ง)', 'FREIGHT (ຄ່າຂົນສົ່ງ)', 'FREIGHT (Shipping)')}</option>
                      <option value="CUSTOMS_DUTY">{pick('CUSTOMS (ภาษีนำเข้า)', 'CUSTOMS (ພາສີນຳເຂົ້າ)', 'CUSTOMS (Import Duty)')}</option>
                      <option value="INSURANCE">{pick('INSURANCE (ประกันภัย)', 'INSURANCE (ປະກັນໄພ)', 'INSURANCE (Cargo Ins.)')}</option>
                      <option value="HANDLING">{pick('HANDLING (ค่าจัดการ)', 'HANDLING (ຄ່າຈັດການ)', 'HANDLING (Handling Fee)')}</option>
                    </select>
                  </div>
                  <div className="sm:col-span-5">
                    <input
                      type="text"
                      aria-label={pick(`รายละเอียดค่าใช้จ่ายแฝงที่ ${idx + 1}`, `ລາຍລະອຽດຄ່າໃຊ້ຈ່າຍແຝງທີ ${idx + 1}`, `Landed cost description ${idx + 1}`)}
                      value={lc.description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPoLandedCosts((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, description: val } : r))
                        );
                      }}
                      className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <input
                      type="text"
                      aria-label={pick(`จำนวนเงินค่าใช้จ่ายแฝงที่ ${idx + 1}`, `ຈຳນວນເງິນຄ່າໃຊ້ຈ່າຍແຝງທີ ${idx + 1}`, `Landed cost amount ${idx + 1}`)}
                      value={lc.amountBahtInput}
                      onChange={(e) => {
                        const val = e.target.value;
                        setPoLandedCosts((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, amountBahtInput: val } : r))
                        );
                      }}
                      className={`h-10 w-full rounded-[4px] border border-hairline bg-canvas px-2.5 text-right text-xs font-medium text-primary-hover tabular-nums-google ${UI_INTERACTION.focusControl}`}
                    />
                  </div>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
              <button
                type="button"
                disabled={busy || poLines.length === 0 || purchasableVariants.length === 0 || bootstrap.suppliers.length === 0}
                onClick={() => void handlePreviewPo()}
                className={`h-[48px] rounded-[48px] border border-hairline bg-canvas px-5 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
              >
                {pick('จำลองคำนวณ MAC ก่อนรับจริง (Preview)', 'ຈຳລອງຄຳນວນ MAC ກ່ອນຮັບຈິງ (Preview)', 'Preview MAC Allocation')}
              </button>
              <button
                type="button"
                disabled={busy || poLines.length === 0 || purchasableVariants.length === 0 || bootstrap.suppliers.length === 0}
                onClick={() => void handleReceivePo()}
                className={`h-[48px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('ยืนยันรับของเข้าคลัง & อัปเดต MAC', 'ຢືນຢັນຮັບເຄື່ອງເຂົ້າສາງ & ອັບເດດ MAC', 'Post Purchase Order & Update MAC')}
              </button>
            </div>
          </div>

          {/* Right: Live Preview + Recent PO History */}
          <div className="lg:col-span-5 space-y-5">
            {lastReceivedPoBatch && lastReceivedPoBatch.items.length > 0 && (
              <div className="rounded-[8px] border border-primary/30 bg-primary-soft p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <div className="font-google-display text-sm font-medium text-primary-dark">
                      {pick('รับสินค้าใบ PO', 'ຮັບສິນຄ້າໃບ PO', 'Received PO')} {lastReceivedPoBatch.poNumber}{' '}
                      {pick('สำเร็จ', 'ສຳເລັດ', 'successfully')}
                    </div>
                    <div className="text-[11px] text-ink-soft">
                      {pick(
                        `พร้อมส่งสินค้าที่รับเข้าทั้ง ${lastReceivedPoBatch.items.length} รายการไปพิมพ์สติกเกอร์บาร์โค้ดติดกล่อง/ซอง`,
                        `ພ້ອມສົ່ງສິນຄ້າທີ່ຮັບເຂົ້າທັງ ${lastReceivedPoBatch.items.length} ລາຍການໄປພິມສະຕິກເກີບາໂຄດ`,
                        `Ready to send all ${lastReceivedPoBatch.items.length} received item(s) to barcode label printing`
                      )}
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setBarcodeQueue(lastReceivedPoBatch.items);
                    setSubTab('BARCODE_PRINT');
                    onToast(
                      pick(
                        `โหลดสินค้าจากใบรับของ ${lastReceivedPoBatch.poNumber} เข้าคิวพิมพ์บาร์โค้ดแล้ว`,
                        `ໂຫຼດສິນຄ້າຈາກໃບຮັບເຄື່ອງ ${lastReceivedPoBatch.poNumber} ເຂົ້າຄິວພິມບາໂຄດແລ້ວ`,
                        `Queued items from PO ${lastReceivedPoBatch.poNumber} for barcode labels`
                      ),
                      'success'
                    );
                  }}
                  className={`inline-flex h-10 w-full items-center justify-center gap-2 rounded-[48px] bg-primary px-4 font-google-display text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                >
                  <Printer className="h-4 w-4" />
                  <span>
                    {pick(
                      'พิมพ์สติกเกอร์บาร์โค้ดตามจำนวนที่รับเข้า PO นี้',
                      'ພິມສະຕິກເກີບາໂຄດຕາມຈຳນວນທີ່ຮັບເຂົ້າ PO ນີ້',
                      'Print Labels for Received PO Quantities'
                    )}
                  </span>
                </button>
              </div>
            )}
            {poPreviewLines && (
              <div className="rounded-[8px] bg-primary-soft p-5 space-y-3">
                <h4 className="font-google-display text-sm font-medium text-primary-dark">
                  {pick(
                    'ผลการปันส่วนค่าขนส่งแฝง & ต้นทุนเฉลี่ยใหม่ (Preview)',
                    'ຜົນການປັນສ່ວນຄ່າຂົນສົ່ງແຝງ & ຕົ້ນທຶນສະເລ່ຍໃໝ່ (Preview)',
                    'Landed Cost Allocation & New MAC Preview'
                  )}
                </h4>
                <div className="space-y-2.5">
                  {poPreviewLines.map((p) => (
                    <div
                      key={p.variantId}
                      className="rounded-[4px] border border-hairline bg-canvas p-3.5 text-xs space-y-1"
                    >
                      <div className="font-medium text-ink">{p.itemName}</div>
                      <div className="flex justify-between text-ink-muted tabular-nums-google">
                        <span>{pick('ต้นทุนสุทธิรวมค่าขนส่ง/หน่วย:', 'ຕົ້ນທຶນສຸດທິລວມຄ່າຂົນສົ່ງ/ໜ່ວຍ:', 'Effective Unit Cost:')}</span>
                        <span className="font-medium text-ink">
                          {unitCost(p.effectiveUnitCostMicroBaht)}
                        </span>
                      </div>
                      <div className="flex justify-between text-ink-muted tabular-nums-google">
                        <span>{pick('MAC เดิม → MAC ใหม่:', 'MAC ເກົ່າ → MAC ໃໝ່:', 'MAC Before → After:')}</span>
                        <span className="font-medium text-primary-hover">
                          {unitCost(p.macBeforeMicroBaht)} → {unitCost(p.macAfterMicroBaht)}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="rounded-[4px] border border-hairline bg-canvas p-6">
              <h4 className="font-google-display text-[18px] font-normal text-ink mb-3">
                {pick('ประวัติใบรับสินค้า (PO History)', 'ປະຫວັດໃບຮັບສິນຄ້າ (PO History)', 'Purchase Order History')}
              </h4>
              <div className="divide-y divide-hairline rounded-[4px] border border-hairline max-h-96 overflow-y-auto">
                {poHistory.length === 0 ? (
                  <p className="text-xs text-ink-muted py-8 text-center">
                    {pick('ยังไม่มีประวัติใบสั่งซื้อ', 'ຍັງບໍ່ມີປະຫວັດໃບສັ່ງຊື້', 'No purchase order history yet')}
                  </p>
                ) : (
                  poHistory.map((po) => (
                    <div
                      key={po.id}
                      className="bg-canvas px-4 py-3 flex items-center justify-between text-xs hover:bg-surface-1 transition-colors duration-150"
                    >
                      <div>
                        <div className="font-medium text-ink tabular-nums-google">
                          {po.poNumber}
                        </div>
                        <div className="text-[11px] text-ink-muted">
                          {po.supplierName} · {po.lineCount} {pick('รายการ', 'ລາຍການ', 'items')}
                        </div>
                      </div>
                      <div className="text-right tabular-nums-google">
                        <div className="font-medium text-ink">
                          {money(po.grandTotalSatang)}
                        </div>
                        <div className="text-[11px] text-primary-hover">
                          {pick('ค่าขนส่ง', 'ຄ່າຂົນສົ່ງ', 'Landed')} {money(po.totalLandedCostSatang)}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      <ModalDialog
        open={supplierModalOpen}
        canDismiss={!supplierSaving}
        onClose={() => {
          if (!supplierSaving) setSupplierModalOpen(false);
        }}
        labelledBy="new-supplier-modal-title"
        maxWidthClass="max-w-md"
      >
        <div className="border-b border-hairline px-5 py-4 flex items-center justify-between gap-2">
          <h2 id="new-supplier-modal-title" className="font-google-display text-[17px] font-medium text-ink">
            {pick('เพิ่มผู้จำหน่ายใหม่ (Supplier)', 'ເພີ່ມຜູ້ຈຳໜ່າຍໃໝ່ (Supplier)', 'Add New Supplier')}
          </h2>
          <button
            type="button"
            disabled={supplierSaving}
            aria-label={pick('ปิดหน้าต่าง', 'ປິດໜ້າຕ່າງ', 'Close dialog')}
            onClick={() => setSupplierModalOpen(false)}
            className="rounded-full p-1 text-ink-muted hover:bg-surface-1 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="p-5 space-y-4 text-xs">
          <div>
            <label htmlFor="new-supplier-code" className="block font-medium text-ink-muted mb-1">
              {pick('รหัสผู้จำหน่าย *', 'ລະຫັດຜູ້ຈຳໜ່າຍ *', 'Supplier Code *')}
            </label>
            <input
              id="new-supplier-code"
              type="text"
              value={supCode}
              onChange={(e) => setSupCode(e.target.value)}
              placeholder="SUP-001"
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-sm text-ink ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div>
            <label htmlFor="new-supplier-name" className="block font-medium text-ink-muted mb-1">
              {pick('ชื่อบริษัท / ผู้จำหน่าย *', 'ຊື່ບໍລິສັດ / ຜູ້ຈຳໜ່າຍ *', 'Supplier Name *')}
            </label>
            <input
              id="new-supplier-name"
              type="text"
              value={supName}
              onChange={(e) => setSupName(e.target.value)}
              placeholder={pick('เช่น บจก. ไทยเบฟเวอเรจ', 'ເຊັ່ນ ບໍລິສັດ ຈຳໜ່າຍວັດສະດຸ', 'e.g. Acme Distributors Ltd.')}
              className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-sm text-ink ${UI_INTERACTION.focusControl}`}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="new-supplier-phone" className="block font-medium text-ink-muted mb-1">
                {pick('เบอร์ติดต่อ (ไม่บังคับ)', 'ເບີໂທຕິດຕໍ່ (ບໍ່ບັງຄັບ)', 'Phone (Optional)')}
              </label>
              <input
                id="new-supplier-phone"
                type="text"
                value={supPhone}
                onChange={(e) => setSupPhone(e.target.value)}
                placeholder="02-123-4567"
                className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-sm text-ink ${UI_INTERACTION.focusControl}`}
              />
            </div>
            <div>
              <label htmlFor="new-supplier-taxid" className="block font-medium text-ink-muted mb-1">
                {pick('เลขผู้เสียภาษี (ไม่บังคับ)', 'ເລກຜູ້ເສຍອາກອນ (ບໍ່ບັງຄັບ)', 'Tax ID (Optional)')}
              </label>
              <input
                id="new-supplier-taxid"
                type="text"
                value={supTaxId}
                onChange={(e) => setSupTaxId(e.target.value)}
                placeholder="0105560000001"
                className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-sm text-ink ${UI_INTERACTION.focusControl}`}
              />
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={supplierSaving}
              onClick={() => setSupplierModalOpen(false)}
              className={`h-10 rounded-[48px] border border-hairline bg-canvas px-4 text-xs font-medium text-ink hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
            >
              {pick('ยกเลิก', 'ຍົກເລີກ', 'Cancel')}
            </button>
            <button
              type="button"
              disabled={supplierSaving}
              onClick={() => void handleSaveNewSupplier()}
              className={`h-10 rounded-[48px] bg-primary px-5 text-xs font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
            >
              {supplierSaving
                ? pick('กำลังบันทึก...', 'ກຳລັງບັນທຶກ...', 'Saving...')
                : pick('บันทึกผู้จำหน่าย', 'ບັນທຶກຜູ້ຈຳໜ່າຍ', 'Save Supplier')}
            </button>
          </div>
        </div>
      </ModalDialog>
      </>
  );
};
