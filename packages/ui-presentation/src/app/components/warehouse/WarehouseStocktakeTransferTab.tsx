/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseStocktakeTransferTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { ClipboardCheck, ArrowLeftRight, CheckCircle2 } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type BootstrapPayload, type CatalogVariantDetailDto } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from '../WarehouseWorkspace.tsx';

export interface WarehouseStocktakeTransferTabProps {
  bootstrap: BootstrapPayload;
  busy: boolean;
  handleCreateBranchOutlet: () => Promise<void>;
  handleDispatchTransfer: () => Promise<void>;
  handleExecuteStocktake: () => Promise<void>;
  handleReceiveTransfer: (transferOrderId: string, transferNo: string) => Promise<void>;
  newOutletCode: string;
  newOutletName: string;
  outletId: string;
  purchasableVariants: CatalogVariantDetailDto[];
  setNewOutletCode: Dispatch<SetStateAction<string>>;
  setNewOutletName: Dispatch<SetStateAction<string>>;
  setStocktakeInputs: Dispatch<SetStateAction<Record<string, string>>>;
  setTrDestOutletId: Dispatch<SetStateAction<string>>;
  setTrQtyInput: Dispatch<SetStateAction<string>>;
  setTrVariantId: Dispatch<SetStateAction<string>>;
  stocktakeInputs: Record<string, string>;
  subTab: WmsSubTab;
  transfersList: { id: string; transferNumber: string; sourceOutletId: string; sourceOutletName: string; destinationOutletId: string; destinationOutletName: string; status: "PENDING" | "IN_TRANSIT" | "COMPLETED" | "CANCELLED"; dispatchedAt: string | null; receivedAt: string | null; createdAt: string; items: { variantId: string; itemName: string; unitName: string; quantityMilli: number; transferUnitCostMicroBaht: number; }[]; }[];
  trDestOutletId: string;
  trQtyInput: string;
  trVariantId: string;
  uid: string;
}

export const WarehouseStocktakeTransferTab: React.FC<WarehouseStocktakeTransferTabProps> = ({
  bootstrap,
  busy,
  handleCreateBranchOutlet,
  handleDispatchTransfer,
  handleExecuteStocktake,
  handleReceiveTransfer,
  newOutletCode,
  newOutletName,
  outletId,
  purchasableVariants,
  setNewOutletCode,
  setNewOutletName,
  setStocktakeInputs,
  setTrDestOutletId,
  setTrQtyInput,
  setTrVariantId,
  stocktakeInputs,
  subTab,
  transfersList,
  trDestOutletId,
  trQtyInput,
  trVariantId,
  uid,
}) => {
  const { pick } = useI18n();
  return (
<>
      {subTab === 'STOCKTAKE_TRANSFER' && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Stocktake Worksheet */}
          <div className="xl:col-span-7 rounded-[4px] border border-hairline bg-canvas p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="font-google-display text-[20px] font-normal text-ink flex items-center gap-2">
                  <ClipboardCheck className="h-5 w-5 text-primary" />
                  <span>
                    {pick(
                      'ใบตรวจนับสต็อกจริง (Physical Stocktake · RE_COUNT)',
                      'ໃບກວດນັບສະຕັອກຈິງ (Physical Stocktake · RE_COUNT)',
                      'Physical Stocktake Sheet (RE_COUNT)'
                    )}
                  </span>
                </h3>
                <p className="text-xs text-ink-muted mt-0.5">
                  {pick(
                    'กรอกเฉพาะรายการที่ต้องการปรับยอดให้ตรงกับของจริงบนชั้นวาง',
                    'ປ້ອນສະເພາະລາຍການທີ່ຕ້ອງການປັບຍອດໃຫ້ຕົງກັບຂອງຈິງເທິງຊັ້ນວາງ',
                    'Enter physical counts only for items needing reconciliation'
                  )}
                </p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExecuteStocktake()}
                className={`h-[44px] rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('ยืนยันผลตรวจนับสต็อก', 'ຢືນຢັນຜົນກວດນັບສະຕັອກ', 'Post Stocktake Variance')}
              </button>
            </div>

            <div className="overflow-x-auto max-h-96 rounded-[4px] border border-hairline">
              <table className="w-full text-left text-xs">
                <thead className="bg-surface-1 text-ink-muted font-medium border-b border-hairline">
                  <tr>
                    <th scope="col" className="py-2.5 px-3">{pick('รายการ', 'ລາຍການ', 'Item')}</th>
                    <th scope="col" className="py-2.5 px-3 text-right">{pick('ยอดในระบบ', 'ຍອດໃນລະບົບ', 'System Qty')}</th>
                    <th scope="col" className="py-2.5 px-3 text-right">{pick('ยอดนับจริง', 'ຍອດນັບຈິງ', 'Counted Qty')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline bg-canvas">
                  {purchasableVariants.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="py-10 text-center text-ink-muted">
                        {pick(
                          'ยังไม่มีรายการสินค้าหรือวัตถุดิบสำหรับตรวจนับสต็อก',
                          'ຍັງບໍ່ມີລາຍການສິນຄ້າ ຫຼື ວັດຖຸດິບສຳລັບກວດນັບສະຕັອກ',
                          'No inventory items available to count'
                        )}
                      </td>
                    </tr>
                  ) : (
                    purchasableVariants.map((v) => (
                      <tr key={v.id} className="hover:bg-surface-1 transition-colors duration-150">
                        <td className="py-2.5 px-3">
                          <div className="font-medium text-ink">{v.itemName}</div>
                          <div className="text-[11px] text-ink-muted tabular-nums-google">
                            {v.sku}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-right text-ink-soft tabular-nums-google">
                          {formatMilliUnitsToQtyString(v.inStockMilli, v.unitName)}
                        </td>
                        <td className="py-2.5 px-3 text-right">
                          <input
                            type="text"
                            aria-label={pick(`ยอดนับจริงของ ${v.itemName}`, `ຍອດນັບຈິງຂອງ ${v.itemName}`, `Physical count for ${v.itemName}`)}
                            placeholder={formatMilliUnitsToQtyString(v.inStockMilli)}
                            value={stocktakeInputs[v.id] ?? ''}
                            onChange={(e) =>
                              setStocktakeInputs((prev) => ({ ...prev, [v.id]: e.target.value }))
                            }
                            className={`h-9 w-28 rounded-[4px] border border-hairline bg-canvas px-2.5 text-right text-xs font-medium text-ink placeholder:text-ink-muted tabular-nums-google ${UI_INTERACTION.focusControl}`}
                          />
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Multi-Outlet Stock Transfer */}
          <div className="xl:col-span-5 rounded-[4px] border border-hairline bg-canvas p-6 space-y-4">
            <h3 className="font-google-display text-[20px] font-normal text-ink flex items-center gap-2">
              <ArrowLeftRight className="h-5 w-5 text-primary" />
              <span>{pick('โอนย้ายสต็อกระหว่างสาขา', 'ໂອນຍ້າຍສະຕັອກລະຫວ່າງສາຂາ', 'Inter-Branch Stock Transfers')}</span>
            </h3>

            {bootstrap.outlets.length < 2 && (
              <div className="rounded-[8px] bg-primary-soft p-4 space-y-2.5">
                <div className="text-xs font-medium text-ink">
                  {pick(
                    'เปิดสาขาที่ 2 เพื่อเริ่มใช้งานโอนสต็อกข้ามสาขา:',
                    'ເປີດສາຂາທີ 2 ເພື່ອເລີ່ມໃຊ້ງານໂອນສະຕັອກຂ້າມສາຂາ:',
                    'Create a 2nd branch to enable stock transfers:'
                  )}
                </div>
                <div className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    aria-label={pick('รหัสสาขาใหม่', 'ລະຫັດສາຂາໃໝ່', 'New branch code')}
                    value={newOutletCode}
                    onChange={(e) => setNewOutletCode(e.target.value)}
                    className={`h-10 w-full sm:w-24 rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                  />
                  <input
                    type="text"
                    aria-label={pick('ชื่อสาขาใหม่', 'ຊື່ສາຂາໃໝ່', 'New branch name')}
                    value={newOutletName}
                    onChange={(e) => setNewOutletName(e.target.value)}
                    className={`h-10 flex-1 rounded-[4px] border border-hairline bg-canvas px-2.5 text-xs text-ink ${UI_INTERACTION.focusControl}`}
                  />
                  <button
                    type="button"
                    onClick={() => void handleCreateBranchOutlet()}
                    className={`h-10 rounded-[48px] bg-primary px-4 text-xs font-medium text-white hover:bg-primary-hover whitespace-nowrap ${UI_INTERACTION.focusButtonPrimary}`}
                  >
                    {pick('+ เปิดสาขา', '+ ເປີດສາຂາ', '+ Add Branch')}
                  </button>
                </div>
              </div>
            )}

            <div className="space-y-3 text-xs">
              <div>
                <label htmlFor={`${uid}-tr-dest`} className="block text-ink-muted mb-1">
                  {pick(`โอนจากสาขาปัจจุบัน (${outletId}) ไปยัง`, `ໂອນຈາກສາຂາປັດຈຸບັນ (${outletId}) ໄປຍັງ`, `Transfer from ${outletId} to`)}
                </label>
                <select
                  id={`${uid}-tr-dest`}
                  value={trDestOutletId}
                  onChange={(e) => setTrDestOutletId(e.target.value)}
                  className={`h-11 w-full rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  <option value="">{pick('-- เลือกสาขาปลายทาง --', '-- ເລືອກສາຂາປາຍທາງ --', '-- Select Destination Branch --')}</option>
                  {bootstrap.outlets
                    .filter((o) => o.id !== outletId)
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.code} — {o.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <select
                  aria-label={pick('เลือกสินค้าที่จะโอนย้าย', 'ເລືອກສິນຄ້າທີ່ຈະໂອນຍ້າຍ', 'Select item to transfer')}
                  value={trVariantId}
                  onChange={(e) => setTrVariantId(e.target.value)}
                  className={`sm:col-span-2 h-11 rounded-[4px] border border-hairline bg-canvas px-3 text-ink ${UI_INTERACTION.focusSelect}`}
                >
                  {bootstrap.catalogDetailed
                    .filter((v) => !v.isComposite || v.useProduction)
                    .map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.itemName}
                      </option>
                    ))}
                </select>
                <input
                  type="text"
                  aria-label={pick('จำนวนที่โอนย้าย', 'ຈຳນວນທີ່ໂອນຍ້າຍ', 'Transfer quantity')}
                  value={trQtyInput}
                  onChange={(e) => setTrQtyInput(e.target.value)}
                  className={`h-11 rounded-[4px] border border-hairline bg-canvas px-3 text-right text-ink tabular-nums-google ${UI_INTERACTION.focusControl}`}
                />
              </div>
              <button
                type="button"
                disabled={busy || !trDestOutletId}
                onClick={() => void handleDispatchTransfer()}
                className={`h-[46px] w-full rounded-[48px] bg-primary px-5 font-google-display text-xs font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('ส่งออกใบโอนย้ายสต็อก (TRANSFER_OUT)', 'ສົ່ງອອກໃບໂອນຍ້າຍສະຕັອກ (TRANSFER_OUT)', 'Dispatch Stock Transfer (TRANSFER_OUT)')}
              </button>
            </div>

            <div className="divide-y divide-hairline rounded-[4px] border border-hairline max-h-60 overflow-y-auto">
              {transfersList.length === 0 ? (
                <div className="py-6 text-center text-xs text-ink-muted">
                  {pick('ยังไม่มีประวัติใบโอนย้ายสต็อกระหว่างสาขา', 'ຍັງບໍ່ມີປະຫວັດໃບໂອນຍ້າຍສະຕັອກລະຫວ່າງສາຂາ', 'No inter-branch transfers yet')}
                </div>
              ) : (
                transfersList.map((tr) => (
                  <div
                    key={tr.id}
                    className="bg-canvas px-4 py-3 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-ink tabular-nums-google">
                        {tr.transferNumber}
                      </div>
                      <div className="text-[11px] text-ink-muted">
                        {tr.sourceOutletName} → {tr.destinationOutletName} ({tr.status})
                      </div>
                      {tr.items.length > 0 && (
                        <div className="text-[11px] text-ink-soft mt-0.5 truncate tabular-nums-google">
                          {tr.items
                            .map(
                              (it) =>
                                `${it.itemName} ×${formatMilliUnitsToQtyString(it.quantityMilli, it.unitName)}`
                            )
                            .join(', ')}
                        </div>
                      )}
                    </div>
                    {tr.status === 'IN_TRANSIT' ? (
                      <button
                        type="button"
                        onClick={() => void handleReceiveTransfer(tr.id, tr.transferNumber)}
                        className={`shrink-0 rounded-[48px] bg-primary px-4 py-1.5 text-[11px] font-medium text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
                      >
                        {pick('กดรับของเข้าสาขา', 'ກົດຮັບເຄື່ອງເຂົ້າສາຂາ', 'Confirm Receipt')}
                      </button>
                    ) : (
                      <span className="shrink-0 inline-flex items-center gap-1 text-[11px] font-medium text-primary-hover">
                        <CheckCircle2 className="h-3.5 w-3.5" /> {pick('สำเร็จ', 'ສຳເລັດ', 'Completed')}
                      </span>
                    )}
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      </>
  );
};
