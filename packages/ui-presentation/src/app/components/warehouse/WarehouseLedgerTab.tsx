/**
 * RUBE-STOCK-POS v3.1 Modular Warehouse Sub-Component: WarehouseLedgerTab
 * Semantic emerald/rose delta indicators, thousand-separated quantities,
 * shortened copyable reference IDs, accessible <caption>, and deferred row rendering.
 */

import React, { type Dispatch, type SetStateAction } from 'react';
import { ShieldCheck } from 'lucide-react';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { BootstrapPayload } from '../../types.ts';
import { getWarehouseProfileCopy, isVariantInProfileDomain } from '../../utils/profile-domain.ts';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import type { WmsSubTab } from './warehouse-types.ts';

function formatCommaMilliQty(milli: number, unitName?: string): string {
  const raw = formatMilliUnitsToQtyString(milli, unitName);
  const parts = raw.split(' ');
  const numPart = parts[0] ?? raw;
  const rest = parts.slice(1).join(' ');
  const [intRaw = '0', decRaw] = numPart.split('.');
  const isNeg = intRaw.startsWith('-');
  const absInt = isNeg ? intRaw.slice(1) : intRaw;
  const formattedInt = absInt.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const numOut = `${isNeg ? '-' : ''}${formattedInt}${decRaw !== undefined ? `.${decRaw}` : ''}`;
  return rest ? `${numOut} ${rest}` : numOut;
}

function shortenReferenceId(refId: string): string {
  if (refId.length <= 18) return refId;
  return `${refId.slice(0, 9)}\u2026${refId.slice(-4)}`;
}

function getLedgerBadgeClass(transactionType: string, quantityChangeMilli: number): string {
  if (quantityChangeMilli > 0) {
    return 'border-success/25 bg-success-soft text-success';
  }
  if (transactionType === 'SALE_MODIFIER' || transactionType === 'STOCKTAKE_ADJUST') {
    return 'border-warning/35 bg-warning-soft text-warning';
  }
  if (transactionType.startsWith('SALE_') || transactionType === 'WASTE' || transactionType === 'TRANSFER_OUT') {
    return 'border-danger/25 bg-danger-soft text-danger';
  }
  return 'border-hairline bg-surface-1 text-ink-soft';
}

export interface WarehouseLedgerTabProps {
  bootstrap: BootstrapPayload;
  ledgerRows: {
    id: string;
    variantId: string;
    itemName: string;
    sku: string;
    unitName: string;
    transactionType: string;
    quantityChangeMilli: number;
    stockBeforeMilli: number;
    stockAfterMilli: number;
    unitCostMicroBaht: number;
    referenceType: string;
    referenceId: string;
    performedByName: string;
    createdAt: string;
  }[];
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
  const { dateTime, locale, pick } = useI18n();
  const profileCopy = getWarehouseProfileCopy(bootstrap.profile, locale);
  const scopedLedgerVariants = bootstrap.catalogDetailed.filter(
    (v) =>
      isVariantInProfileDomain(v, bootstrap.profile, 'WAREHOUSE') || v.id === ledgerVariantFilter
  );
  const allowedVariantIds = new Set(scopedLedgerVariants.map((v) => v.id));
  const catalogVariantIdSet = new Set(bootstrap.catalogDetailed.map((v) => v.id));
  const visibleLedgerRows = ledgerVariantFilter
    ? ledgerRows
    : ledgerRows.filter(
        (row) => allowedVariantIds.has(row.variantId) || !catalogVariantIdSet.has(row.variantId)
      );
  return (
    <>
      {subTab === 'LEDGER' && (
        <div
          role="tabpanel"
          id="wms-panel-LEDGER"
          aria-labelledby="wms-tab-LEDGER"
          className="rube-card-elevated rounded-2xl overflow-hidden"
        >
          <div className="px-5 py-4 border-b border-hairline/80 bg-surface-1 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <ShieldCheck className="h-5 w-5 text-primary shrink-0 mt-0.5" aria-hidden="true" />
              <div>
                <h2 className="font-google-display text-[15px] font-semibold text-ink">
                  {pick(
                    'สมุดบัญชีความเคลื่อนไหวสต็อกห้ามแก้ไข/ลบ (Immutable inventory_transactions)',
                    'ປຶ້ມບັນຊີຄວາມເຄື່ອນໄຫວສະຕັອກຫ້າມແກ້ໄຂ/ລຶບ (Immutable inventory_transactions)',
                    'Immutable Inventory Transaction Ledger (inventory_transactions)'
                  )}
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  {pick(
                    'ป้องกันการแก้ไขย้อนหลังด้วย SQLite Triggers ระดับฐานข้อมูล + ตรวจสอบสมการผลรวมตรงกับคงเหลือ 100%',
                    'ປ້ອງກັນການແກ້ໄຂຍ້ອນຫຼັງດ້ວຍ SQLite Triggers ລະດັບຖານຂໍ້ມູນ + ກວດສອບສົມຜົນຜົນລວມຕົງກັບຄົງເຫຼືອ 100%',
                    'Protected against tampering by database-level SQLite Triggers + 100% balance conservation check'
                  )}
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2.5">
              <select
                aria-label={profileCopy.ledgerFilterAria}
                value={ledgerVariantFilter}
                onChange={(e) => setLedgerVariantFilter(e.target.value)}
                className={`h-9 max-w-full rounded-lg border border-hairline bg-canvas px-3 text-xs font-medium text-ink ${UI_INTERACTION.focusSelect}`}
              >
                <option value="">
                  {pick('-- แสดงทุกรายการ --', '-- ສະແດງທຸກລາຍການ --', '-- All Inventory Items --')}
                </option>
                {scopedLedgerVariants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.itemName}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto max-h-[560px]">
            <table className="w-full text-left text-xs border-collapse">
              <caption className="visually-hidden">
                {pick(
                  'ตารางสมุดบัญชีความเคลื่อนไหวสต็อก',
                  'ຕາຕະລາງປຶ້ມບັນຊີຄວາມເຄື່ອນໄຫວສະຕັອກ',
                  'Immutable inventory transaction ledger table'
                )}
              </caption>
              <thead className="bg-surface-1 text-[11px] uppercase tracking-[0.3px] text-ink-muted font-semibold border-b border-hairline/80 sticky top-0 z-[1]">
                <tr>
                  <th scope="col" className="py-2.5 px-5 whitespace-nowrap">
                    {pick('เวลา / รหัสอ้างอิง', 'ເວລາ / ລະຫັດອ້າງອີງ', 'Time / Reference')}
                  </th>
                  <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                    {pick('ประเภทธุรกรรม', 'ປະເພດທຸລະກຳ', 'Transaction Type')}
                  </th>
                  <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                    {profileCopy.ledgerItemColumn}
                  </th>
                  <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                    {pick('เปลี่ยนแปลง', 'ປ່ຽນແປງ', 'Delta')}
                  </th>
                  <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                    {pick('ก่อน → หลัง', 'ກ່ອນ → ຫຼັງ', 'Before → After')}
                  </th>
                  <th scope="col" className="py-2.5 px-5 text-right whitespace-nowrap">
                    {pick('ต้นทุน/หน่วย', 'ຕົ້ນທຶນ/ໜ່ວຍ', 'Unit Cost')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/65 bg-canvas">
                {visibleLedgerRows.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-12 text-center text-ink-muted">
                      {pick(
                        'ยังไม่มีรายการความเคลื่อนไหวสต็อกในสมุดบัญชี',
                        'ຍັງບໍ່ມີລາຍການເຄື່ອນໄຫວສະຕັອກໃນປຶ້ມບັນຊີ',
                        'No stock ledger movements recorded'
                      )}
                    </td>
                  </tr>
                ) : (
                  visibleLedgerRows.map((row, idx) => (
                    <tr
                      key={row.id}
                      className={`hover:bg-surface-1/80 transition-colors duration-150 ${
                        idx >= 15 ? 'rube-deferred-row' : ''
                      }`}
                    >
                      <td className="py-3 px-5 tabular-nums-google">
                        <div className="font-medium text-ink">{dateTime(row.createdAt)}</div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-ink-muted">
                          <span>{row.referenceType}</span>
                          <span
                            title={row.referenceId}
                            className="font-mono rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-soft"
                          >
                            {shortenReferenceId(row.referenceId)}
                          </span>
                          <span>
                            · {pick('โดย', 'ໂດຍ', 'by')} {row.performedByName}
                          </span>
                        </div>
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${getLedgerBadgeClass(
                            row.transactionType,
                            row.quantityChangeMilli
                          )}`}
                        >
                          {row.transactionType}
                        </span>
                      </td>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-ink">{row.itemName}</div>
                        <div className="text-[11px] text-ink-muted tabular-nums-google">{row.sku}</div>
                      </td>
                      <td
                        className={`py-3 px-4 text-right font-semibold tabular-nums-google whitespace-nowrap ${
                          row.quantityChangeMilli > 0
                            ? 'text-success'
                            : row.quantityChangeMilli < 0
                              ? 'text-danger'
                              : 'text-ink-muted'
                        }`}
                      >
                        {row.quantityChangeMilli > 0 ? '+' : ''}
                        {formatCommaMilliQty(row.quantityChangeMilli, row.unitName)}
                      </td>
                      <td className="py-3 px-4 text-right text-ink-muted tabular-nums-google whitespace-nowrap">
                        {formatCommaMilliQty(row.stockBeforeMilli)} →{' '}
                        <strong className="font-semibold text-ink">
                          {formatCommaMilliQty(row.stockAfterMilli)}
                        </strong>
                      </td>
                      <td className="py-3 px-5 text-right text-ink-soft tabular-nums-google whitespace-nowrap">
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
