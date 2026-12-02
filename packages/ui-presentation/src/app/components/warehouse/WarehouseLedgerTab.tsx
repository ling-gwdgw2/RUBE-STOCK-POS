/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseLedgerTab
 * Extracted from WarehouseWorkspace.tsx (Stage R4).
 */

import { ShieldCheck } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type BootstrapPayload } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

import type { WmsSubTab } from '../WarehouseWorkspace.tsx';

export interface WarehouseLedgerTabProps {
  bootstrap: BootstrapPayload;
  ledgerRows: { id: string; variantId: string; itemName: string; sku: string; unitName: string; transactionType: string; quantityChangeMilli: number; stockBeforeMilli: number; stockAfterMilli: number; unitCostMicroBaht: number; referenceType: string; referenceId: string; performedByName: string; createdAt: string; }[];
  ledgerVariantFilter: string;
  setLedgerVariantFilter: Dispatch<SetStateAction<string>>;
  subTab: WmsSubTab;
  unitCost: (microUnits: number) => string;
}

export const WarehouseLedgerTab: React.FC<WarehouseLedgerTabProps> = ({
  bootstrap,
  ledgerRows,
  ledgerVariantFilter,
  setLedgerVariantFilter,
  subTab,
  unitCost,
}) => {
  const { dateTime, pick } = useI18n();
  return (
<>
      {subTab === 'LEDGER' && (
        <div className="rounded-[4px] border border-hairline bg-canvas overflow-hidden">
          <div className="p-5 border-b border-hairline bg-surface-1 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-5 w-5 text-primary shrink-0 mt-0.5" />
              <div>
                <h3 className="font-google-display text-[18px] font-normal text-ink">
                  {pick(
                    'สมุดบัญชีความเคลื่อนไหวสต็อกห้ามแก้ไข/ลบ (Immutable inventory_transactions)',
                    'ປຶ້ມບັນຊີຄວາມເຄື່ອນໄຫວສະຕັອກຫ້າມແກ້ໄຂ/ລຶບ (Immutable inventory_transactions)',
                    'Immutable Inventory Transaction Ledger (inventory_transactions)'
                  )}
                </h3>
                <p className="text-xs text-ink-muted">
                  {pick(
                    'ป้องกันการแก้ไขย้อนหลังด้วย SQLite Triggers ระดับฐานข้อมูล + ตรวจสอบสมการผลรวมตรงกับคงเหลือ 100%',
                    'ປ້ອງກັນການແກ້ໄຂຍ້ອນຫຼັງດ້ວຍ SQLite Triggers ລະດັບຖານຂໍ້ມູນ + ກວດສອບສົມຜົນຜົນລວມຕົງກັບຄົງເຫຼືອ 100%',
                    'Protected against tampering by database-level SQLite Triggers + 100% balance conservation check'
                  )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={`rounded-[48px] border px-3 py-1 text-[11px] font-medium ${bootstrap.ledgerInvariant.valid
                  ? 'border-primary bg-primary-soft text-primary-dark'
                  : 'border-ink bg-ink text-white'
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
              <select
                aria-label={pick('กรองสมุดบัญชีตามสินค้าหรือวัตถุดิบ', 'ກັ່ນຕອງປຶ້ມບັນຊີຕາມສິນຄ້າ', 'Filter ledger by item')}
                value={ledgerVariantFilter}
                onChange={(e) => setLedgerVariantFilter(e.target.value)}
                className={`h-10 max-w-full rounded-[4px] border border-hairline bg-canvas px-3 text-xs text-ink ${UI_INTERACTION.focusSelect}`}
              >
                <option value="">{pick('-- แสดงทุกรายการสินค้า --', '-- ສະແດງທຸກລາຍການ --', '-- All Inventory Items --')}</option>
                {bootstrap.catalogDetailed.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.itemName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[500px]">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-1 text-ink-muted font-medium border-b border-hairline sticky top-0">
                <tr>
                  <th scope="col" className="py-3 px-4">{pick('เวลา / อ้างอิง', 'ເວລາ / ອ້າງອີງ', 'Time / Reference')}</th>
                  <th scope="col" className="py-3 px-4">{pick('ประเภทธุรกรรม', 'ປະເພດທຸລະກຳ', 'Transaction Type')}</th>
                  <th scope="col" className="py-3 px-4">{pick('สินค้า / วัตถุดิบ', 'ສິນຄ້າ / ວັດຖຸດິບ', 'Product / Material')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('เปลี่ยนแปลง', 'ປ່ຽນແປງ', 'Delta')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('ก่อน → หลัง', 'ກ່ອນ → ຫຼັງ', 'Before → After')}</th>
                  <th scope="col" className="py-3 px-4 text-right">{pick('ต้นทุน/หน่วย', 'ຕົ້ນທຶນ/ໜ່ວຍ', 'Unit Cost')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline bg-canvas">
                {ledgerRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-ink-muted">
                      {pick('ยังไม่มีรายการความเคลื่อนไหวสต็อกในสมุดบัญชี', 'ຍັງບໍ່ມີລາຍການເຄື່ອນໄຫວສະຕັອກໃນປຶ້ມບັນຊີ', 'No stock ledger movements recorded')}
                    </td>
                  </tr>
                ) : (
                  ledgerRows.map((row) => (
                    <tr key={row.id} className="hover:bg-surface-1 transition-colors duration-150">
                      <td className="py-2.5 px-4 tabular-nums-google">
                        <div className="text-ink">
                          {dateTime(row.createdAt)}
                        </div>
                        <div className="text-[11px] text-ink-muted">
                          {row.referenceType} · {row.referenceId} · {pick('โดย', 'ໂດຍ', 'by')} {row.performedByName}
                        </div>
                      </td>
                      <td className="py-2.5 px-4">
                        <span
                          className={`rounded-[4px] border px-2 py-0.5 text-[11px] font-medium ${row.quantityChangeMilli >= 0
                            ? 'border-primary bg-primary-soft text-primary-dark'
                            : 'border-hairline bg-surface-1 text-ink-soft'
                            }`}
                        >
                          {row.transactionType}
                        </span>
                      </td>
                      <td className="py-2.5 px-4">
                        <div className="font-medium text-ink">{row.itemName}</div>
                        <div className="text-[11px] text-ink-muted tabular-nums-google">{row.sku}</div>
                      </td>
                      <td
                        className={`py-2.5 px-4 text-right font-medium tabular-nums-google ${row.quantityChangeMilli >= 0 ? 'text-primary-hover' : 'text-ink'
                          }`}
                      >
                        {row.quantityChangeMilli >= 0 ? '+' : ''}
                        {formatMilliUnitsToQtyString(row.quantityChangeMilli, row.unitName)}
                      </td>
                      <td className="py-2.5 px-4 text-right text-ink-muted tabular-nums-google">
                        {formatMilliUnitsToQtyString(row.stockBeforeMilli)} →{' '}
                        <strong className="font-medium text-ink">
                          {formatMilliUnitsToQtyString(row.stockAfterMilli)}
                        </strong>
                      </td>
                      <td className="py-2.5 px-4 text-right text-ink-muted tabular-nums-google">
                        {unitCost(row.unitCostMicroBaht)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </>
  );
};
