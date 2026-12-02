/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCompletedReceiptsView
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { Search, X, Printer, RotateCcw } from 'lucide-react';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { type BootstrapPayload, type SalesOrderHistoryDto } from '../../types.ts';
import { type VoidTargetOrderSummary } from '../VoidOrderAuthModal.tsx';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

export interface PosCompletedReceiptsViewProps {
  bootstrap: BootstrapPayload;
  filteredOrderHistory: SalesOrderHistoryDto[];
  handleAuthorizedVoidOrder: (params: { salesOrderId: string; receiptNumber: string; voidedByUserId: string; voidReason: string; overrideToken?: string | undefined; }) => Promise<void>;
  handleReprintOrder: (salesOrderId: string, receiptNo: string, abbNo: string | null, overridePaperWidthMm?: 80 | 58 | undefined) => Promise<void>;
  orderHistoryQuery: string;
  orderStatusFilter: "ALL" | "COMPLETED" | "VOIDED";
  posSubView: "STUDIO_CARDS" | "SCAN_LEDGER" | "HELD_BILLS" | "QR_ORDERS" | "ORDER_HISTORY";
  qrMethodLabel: string;
  setOrderHistoryQuery: Dispatch<SetStateAction<string>>;
  setOrderStatusFilter: Dispatch<SetStateAction<"ALL" | "COMPLETED" | "VOIDED">>;
  setVoidAuthContext: Dispatch<SetStateAction<{ summary: VoidTargetOrderSummary; onConfirmVoid: (params: { salesOrderId: string; receiptNumber: string; voidedByUserId: string; voidReason: string; overrideToken?: string | undefined; }) => Promise<void>; } | null>>;
}

export const PosCompletedReceiptsView: React.FC<PosCompletedReceiptsViewProps> = ({
  bootstrap,
  filteredOrderHistory,
  handleAuthorizedVoidOrder,
  handleReprintOrder,
  orderHistoryQuery,
  orderStatusFilter,
  posSubView,
  qrMethodLabel,
  setOrderHistoryQuery,
  setOrderStatusFilter,
  setVoidAuthContext,
}) => {
  const { dateTime, money, pick } = useI18n();
  return (
<>
        {posSubView === 'ORDER_HISTORY' && (
          <div className="rounded-[4px] border border-hairline bg-canvas overflow-hidden">
            <div className="border-b border-hairline bg-surface-1 px-6 py-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-google-display text-[20px] font-normal text-ink">
                    {pick(
                      'ประวัติใบเสร็จรับเงิน & ใบกำกับภาษีอย่างย่อ (ABB)',
                      'ປະຫວັດໃບບິນ & ໃບເກັບເງິນ (Receipts)',
                      'Receipt & Tax Invoice History'
                    )}
                  </h3>
                  <p className="text-sm text-ink-muted">
                    {pick(
                      'ค้นหาเลขใบเสร็จ / เลขใบกำกับภาษี ABB / ป้ายโต๊ะ / ชื่อเมนู พร้อมพิมพ์ซ้ำหรือยกเลิกบิลคืนสต็อกต้นทุนเดิม',
                      'ຄົ້ນຫາເລກໃບບິນ / ປ້າຍໂຕະ / ຊື່ເມນູ ພ້ອມພິມຊ້ຳ ຫຼື ຍົກເລີກບິນຄືນສະຕັອກຕົ້ນທຶນເດີມ',
                      'Search by receipt no., invoice no., table, or item — reprint or void with stock reversal'
                    )}
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="relative flex-1 min-w-[220px]">
                  <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-muted" />
                  <input
                    type="text"
                    aria-label={pick('ค้นหาใบเสร็จย้อนหลัง', 'ຄົ້ນຫາໃບບິນຍ້ອນຫຼັງ', 'Search past receipts')}
                    value={orderHistoryQuery}
                    onChange={(e) => setOrderHistoryQuery(e.target.value)}
                    placeholder={pick(
                      'ค้นหาเลขใบเสร็จ, เลข ABB, ป้ายโต๊ะ/คิว, ชื่อเมนู หรือ Ref สลิป...',
                      'ຄົ້ນຫາເລກໃບບິນ, ປ້າຍໂຕະ/ຄິວ, ຊື່ເມນູ ຫຼື Ref ສະລິບ...',
                      'Search receipt, invoice, table/queue, item or slip ref...'
                    )}
                    className={`h-10 w-full rounded-[48px] border border-hairline bg-canvas pl-10 pr-9 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                  />
                  {orderHistoryQuery && (
                    <button
                      type="button"
                      aria-label={pick('ล้างคำค้นหาใบเสร็จ', 'ລ້າງຄຳຄົ້ນຫາໃບບິນ', 'Clear receipt search')}
                      onClick={() => setOrderHistoryQuery('')}
                      className={`absolute right-2 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: 'ALL', label: `${pick('ทั้งหมด', 'ທັງໝົດ', 'All')} (${bootstrap.recentOrders.length})` },
                      {
                        id: 'COMPLETED',
                        label: `${pick('สำเร็จ', 'ສຳເລັດ', 'Completed')} (${bootstrap.recentOrders.filter((o) => o.status === 'COMPLETED').length})`,
                      },
                      {
                        id: 'VOIDED',
                        label: `${pick('ยกเลิก', 'ຍົກເລີກ', 'Voided')} (${bootstrap.recentOrders.filter((o) => o.status === 'VOIDED').length})`,
                      },
                    ] as const
                  ).map((f) => {
                    const active = orderStatusFilter === f.id;
                    return (
                      <button
                        key={f.id}
                        type="button"
                        onClick={() => setOrderStatusFilter(f.id)}
                        className={`min-h-[36px] rounded-[48px] border px-3.5 font-google-display text-xs font-medium ${UI_INTERACTION.focusButton} ${active
                          ? 'border-primary bg-primary text-white hover:bg-primary-hover'
                          : 'border-hairline bg-canvas text-ink-soft hover:border-primary hover:text-primary'
                          }`}
                      >
                        {f.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-hairline bg-surface-1 text-xs font-medium text-ink-muted">
                  <tr>
                    <th scope="col" className="py-3.5 px-5">{pick('เลขที่ใบเสร็จ / ABB', 'ເລກທີໃບບິນ / ABB', 'Receipt / Tax No.')}</th>
                    <th scope="col" className="py-3.5 px-5">{pick('รายการที่ขาย', 'ລາຍການທີ່ຂາຍ', 'Items Sold')}</th>
                    <th scope="col" className="py-3.5 px-5">{pick('วิธีชำระ', 'ວິທີຊຳລະ', 'Payment')}</th>
                    <th scope="col" className="py-3.5 px-5 text-right">{pick('ยอดสุทธิ', 'ຍອດສຸດທິ', 'Total')}</th>
                    <th scope="col" className="py-3.5 px-5 text-center">{pick('สถานะ', 'ສະຖານະ', 'Status')}</th>
                    <th scope="col" className="py-3.5 px-5 text-right">{pick('การทำงาน', 'ການທຳງານ', 'Actions')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {filteredOrderHistory.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-14 text-center text-ink-muted">
                        {orderHistoryQuery.trim() || orderStatusFilter !== 'ALL'
                          ? pick('ไม่พบใบเสร็จที่ตรงกับเงื่อนไขการค้นหา', 'ບໍ່ພົບໃບບິນທີ່ຕົງກັບເງື່ອນໄຂການຄົ້ນຫາ', 'No matching receipts found')
                          : pick('ยังไม่มีรายการขายในกะนี้', 'ຍັງບໍ່ມີລາຍການຂາຍໃນກະນີ້', 'No sales in this shift yet')}
                      </td>
                    </tr>
                  ) : (
                    filteredOrderHistory.map((ord) => (
                      <tr key={ord.salesOrderId} className="hover:bg-surface-1 transition-colors duration-150">
                        <td className="py-3.5 px-5 tabular-nums-google">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-medium text-ink">{ord.receiptNumber}</span>
                            {ord.tableOrQueueNo && (
                              <span className="rounded-[48px] border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink">
                                {ord.tableOrQueueNo}
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-ink-muted">
                            {ord.abbTaxInvoiceNo ?? '—'} · {ord.orderType}
                          </div>
                        </td>
                        <td className="py-3.5 px-5">
                          <div className="text-ink max-w-xs truncate">
                            {ord.lines
                              .map((l) => {
                                const qtyTxt = formatMilliUnitsToQtyString(l.quantityMilli, l.unitName).replace(/\.000 /, ' ');
                                const modsTxt =
                                  l.modifiers.length > 0
                                    ? ` (${l.modifiers.map((m) => m.name).join(', ')})`
                                    : '';
                                return `${l.itemName} ×${qtyTxt}${modsTxt}`;
                              })
                              .join(', ')}
                          </div>
                          <div className="text-xs text-ink-muted">
                            {ord.cashierName} · {dateTime(ord.createdAt)}
                          </div>
                          {ord.status === 'VOIDED' && ord.voidReason && (
                            <div className="text-[11px] text-ink mt-0.5">
                              {pick('เหตุผลยกเลิก', 'ເຫດຜົນຍົກເລີກ', 'Void reason')}: {ord.voidReason}
                            </div>
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-xs text-ink-soft tabular-nums-google">
                          <div>
                            {(ord.paymentSummaryLabel || ord.paymentMethod).replace(
                              /PROMPTPAY_QR/g,
                              qrMethodLabel
                            )}
                          </div>
                          {ord.payments && ord.payments.length > 1 ? (
                            <div className="text-[11px] text-ink-muted space-y-0.5 mt-0.5">
                              {ord.payments.map((p, idx) => (
                                <div key={`${p.paymentMethod}-${idx}`}>
                                  • {p.paymentMethod === 'PROMPTPAY_QR' ? qrMethodLabel : p.paymentMethod}:{' '}
                                  {money(p.amountSatang)}
                                  {p.slipTransRefLast4 ? ` (Ref *${p.slipTransRefLast4})` : ''}
                                </div>
                              ))}
                            </div>
                          ) : (
                            ord.slipTransRefLast4 && (
                              <div className="text-ink-muted">Ref *{ord.slipTransRefLast4}</div>
                            )
                          )}
                        </td>
                        <td className="py-3.5 px-5 text-right font-google-display text-[18px] text-ink tabular-nums-google">
                          {money(ord.totalSatang)}
                        </td>
                        <td className="py-3.5 px-5 text-center">
                          <span
                            className={`inline-block rounded-[4px] border px-2.5 py-0.5 text-xs font-medium ${ord.status === 'COMPLETED'
                              ? 'border-hairline bg-surface-1 text-ink'
                              : 'border-hairline bg-surface-1 text-ink-muted line-through'
                              }`}
                          >
                            {ord.status}
                          </span>
                        </td>
                        <td className="py-3.5 px-5 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              void handleReprintOrder(
                                ord.salesOrderId,
                                ord.receiptNumber,
                                ord.abbTaxInvoiceNo
                              )
                            }
                            className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                          >
                            <Printer className="h-3.5 w-3.5" /> {pick('พิมพ์ซ้ำ', 'ພິມຊ້ຳ', 'Reprint')}
                          </button>
                          {ord.status === 'COMPLETED' && (
                            <button
                              type="button"
                              onClick={() =>
                                setVoidAuthContext({
                                  summary: {
                                    mode: 'SALES_ORDER_VOID',
                                    salesOrderId: ord.salesOrderId,
                                    receiptNumber: ord.receiptNumber,
                                    abbTaxInvoiceNo: ord.abbTaxInvoiceNo,
                                    totalSatang: ord.totalSatang,
                                  },
                                  onConfirmVoid: handleAuthorizedVoidOrder,
                                })
                              }
                              className={`inline-flex min-h-[38px] items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                            >
                              <RotateCcw className="h-3.5 w-3.5" /> {pick('ยกเลิกบิล', 'ຍົກເລີກບິນ', 'Void Bill')}
                            </button>
                          )}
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
