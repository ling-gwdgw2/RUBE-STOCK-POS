/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosCompletedReceiptsView
 * Stripe-style 4-column responsive receipt history table — zero horizontal overflow at 1280px–1440px,
 * semantic Completed/Voided status pills, accessible <caption>, and deferred rendering on offscreen rows.
 */

import React, { type Dispatch, type SetStateAction } from 'react';
import { Printer, RotateCcw, Search, X } from 'lucide-react';
import { formatMilliUnitsToQtyString } from '../../../../../shared-contracts/src/fixed-point.ts';
import { useI18n } from '../../i18n/index.tsx';
import type { BootstrapPayload, SalesOrderHistoryDto } from '../../types.ts';
import { openConstructionA4PrintWindow } from '../../utils/a4-construction-docs-printer.ts';
import { formatOrderTypeLabel } from '../../utils/profile-domain.ts';
import { UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import type { VoidTargetOrderSummary } from '../VoidOrderAuthModal.tsx';

export interface PosCompletedReceiptsViewProps {
  bootstrap: BootstrapPayload;
  filteredOrderHistory: SalesOrderHistoryDto[];
  handleAuthorizedVoidOrder: (params: {
    salesOrderId: string;
    receiptNumber: string;
    voidedByUserId: string;
    voidReason: string;
    overrideToken?: string | undefined;
  }) => Promise<void>;
  handleReprintOrder: (
    salesOrderId: string,
    receiptNo: string,
    abbNo: string | null,
    overridePaperWidthMm?: 80 | 58 | undefined
  ) => Promise<void>;
  orderHistoryQuery: string;
  orderStatusFilter: 'ALL' | 'COMPLETED' | 'VOIDED';
  onToast?: ((msg: string, tone?: 'success' | 'warn' | 'error') => void) | undefined;
  posSubView: 'STUDIO_CARDS' | 'SCAN_LEDGER' | 'HELD_BILLS' | 'QR_ORDERS' | 'ORDER_HISTORY';
  qrMethodLabel: string;
  setOrderHistoryQuery: Dispatch<SetStateAction<string>>;
  setOrderStatusFilter: Dispatch<SetStateAction<'ALL' | 'COMPLETED' | 'VOIDED'>>;
  setVoidAuthContext: Dispatch<
    SetStateAction<{
      summary: VoidTargetOrderSummary;
      onConfirmVoid: (params: {
        salesOrderId: string;
        receiptNumber: string;
        voidedByUserId: string;
        voidReason: string;
        overrideToken?: string | undefined;
      }) => Promise<void>;
    } | null>
  >;
}

export const PosCompletedReceiptsView: React.FC<PosCompletedReceiptsViewProps> = ({
  bootstrap,
  filteredOrderHistory,
  handleAuthorizedVoidOrder,
  handleReprintOrder,
  orderHistoryQuery,
  orderStatusFilter,
  onToast,
  posSubView,
  qrMethodLabel,
  setOrderHistoryQuery,
  setOrderStatusFilter,
  setVoidAuthContext,
}) => {
  const { dateTime, money, pick, fiscal, countryCode, currencyCode, locale } = useI18n();
  return (
    <>
      {posSubView === 'ORDER_HISTORY' && (
        <div
          role="tabpanel"
          id="pos-panel-ORDER_HISTORY"
          aria-labelledby="pos-tab-ORDER_HISTORY"
          className="rube-card-elevated rounded-2xl overflow-hidden"
        >
          <div className="border-b border-hairline/80 bg-surface-1 px-5 py-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="font-google-display text-[17px] font-semibold tracking-[-0.15px] text-ink">
                  {pick(
                    'ประวัติใบเสร็จรับเงิน & ใบกำกับภาษีอย่างย่อ (ABB)',
                    'ປະຫວັດໃບບິນ & ໃບເກັບເງິນ (Receipts)',
                    'Receipt & Tax Invoice History'
                  )}
                </h2>
                <p className="text-xs text-ink-muted mt-0.5">
                  {bootstrap.profile === 'CONSTRUCTION'
                    ? pick(
                        'ค้นหาเลขใบเสร็จ / เลข ABB / ทะเบียนรถ / หน้างาน / ชื่อวัสดุ พร้อมพิมพ์ซ้ำหรือยกเลิกบิลคืนสต็อกต้นทุนเดิม',
                        'ຄົ້ນຫາເລກໃບບິນ / ທະບຽນລົດ / ໜ້າງານ / ຊື່ວັດສະດຸ ພ້ອມພິມຊ້ຳ ຫຼື ຍົກເລີກບິນຄືນສະຕັອກຕົ້ນທຶນເດີມ',
                        'Search by receipt no., invoice no., plate/site, or material — reprint or void with stock reversal'
                      )
                    : bootstrap.profile === 'RETAIL'
                      ? pick(
                          'ค้นหาเลขใบเสร็จ / เลข ABB / รหัสลูกค้า / ชื่อสินค้า พร้อมพิมพ์ซ้ำหรือยกเลิกบิลคืนสต็อกต้นทุนเดิม',
                          'ຄົ້ນຫາເລກໃບບິນ / ລະຫັດລູກຄ້າ / ຊື່ສິນຄ້າ ພ້ອມພິມຊ້ຳ ຫຼື ຍົກເລີກບິນຄືນສະຕັອກຕົ້ນທຶນເດີມ',
                          'Search by receipt no., invoice no., customer ref, or product — reprint or void with stock reversal'
                        )
                      : pick(
                          'ค้นหาเลขใบเสร็จ / เลข ABB / ป้ายโต๊ะ / ชื่อเมนู พร้อมพิมพ์ซ้ำหรือยกเลิกบิลคืนสต็อกต้นทุนเดิม',
                          'ຄົ້ນຫາເລກໃບບິນ / ປ້າຍໂຕະ / ຊື່ເມນູ ພ້ອມພິມຊ້ຳ ຫຼື ຍົກເລີກບິນຄືນສະຕັອກຕົ້ນທຶນເດີມ',
                          'Search by receipt no., invoice no., table, or item — reprint or void with stock reversal'
                        )}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2.5">
              <div className="relative flex-1 min-w-[200px]">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-ink-muted"
                  aria-hidden="true"
                />
                <input
                  type="text"
                  aria-label={pick('ค้นหาใบเสร็จย้อนหลัง', 'ຄົ້ນຫາໃບບິນຍ້ອນຫຼັງ', 'Search past receipts')}
                  value={orderHistoryQuery}
                  onChange={(e) => setOrderHistoryQuery(e.target.value)}
                  placeholder={
                    bootstrap.profile === 'CONSTRUCTION'
                      ? pick(
                          'ค้นหาเลขใบเสร็จ, เลข ABB, ทะเบียนรถ/หน้างาน, ชื่อวัสดุ หรือ Ref สลิป...',
                          'ຄົ້ນຫາເລກໃບບິນ, ທະບຽນລົດ/ໜ້າງານ, ຊື່ວັດສະດຸ ຫຼື Ref ສະລິບ...',
                          'Search receipt, invoice, plate/site, material or slip ref...'
                        )
                      : bootstrap.profile === 'RETAIL'
                        ? pick(
                            'ค้นหาเลขใบเสร็จ, เลข ABB, ชื่อสินค้า หรือ Ref สลิป...',
                            'ຄົ້ນຫາເລກໃບບິນ, ຊື່ສິນຄ້າ ຫຼື Ref ສະລິບ...',
                            'Search receipt, invoice, product or slip ref...'
                          )
                        : pick(
                            'ค้นหาเลขใบเสร็จ, เลข ABB, ป้ายโต๊ะ/คิว, ชื่อเมนู หรือ Ref สลิป...',
                            'ຄົ້ນຫາເລກໃບບິນ, ປ້າຍໂຕະ/ຄິວ, ຊື່ເມນູ ຫຼື Ref ສະລິບ...',
                            'Search receipt, invoice, table/queue, item or slip ref...'
                          )
                  }
                  className={`h-9 w-full rounded-full border border-hairline bg-canvas pl-9 pr-9 text-xs text-ink placeholder:text-ink-muted ${UI_INTERACTION.focusControl}`}
                />
                {orderHistoryQuery && (
                  <button
                    type="button"
                    aria-label={pick('ล้างคำค้นหาใบเสร็จ', 'ລ້າງຄຳຄົ້ນຫາໃບບິນ', 'Clear receipt search')}
                    onClick={() => setOrderHistoryQuery('')}
                    className={`absolute right-1.5 top-1/2 -translate-y-1/2 flex h-7 w-7 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {(
                  [
                    {
                      id: 'ALL',
                      label: `${pick('ทั้งหมด', 'ທັງໝົດ', 'All')} (${bootstrap.recentOrders.length})`,
                    },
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
                      className={`min-h-[34px] rounded-full border px-3 font-google-display text-xs font-semibold ${UI_INTERACTION.focusButton} ${
                        active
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
            <table className="w-full text-left text-xs border-collapse">
              <caption className="visually-hidden">
                {pick(
                  'ตารางประวัติใบเสร็จรับเงินและใบกำกับภาษีอย่างย่อ',
                  'ຕາຕະລາງປະຫວັດໃບບິນ ແລະ ໃບເກັບເງິນ',
                  'Completed receipts and tax invoice history table'
                )}
              </caption>
              <thead className="border-b border-hairline/80 bg-surface-1 text-[11px] font-semibold uppercase tracking-[0.3px] text-ink-muted">
                <tr>
                  <th scope="col" className="py-2.5 px-4 whitespace-nowrap">
                    {pick('ใบเสร็จ / รายการที่ขาย', 'ໃບບິນ / ລາຍການທີ່ຂາຍ', 'Receipt / Items')}
                  </th>
                  <th scope="col" className="py-2.5 px-3 whitespace-nowrap">
                    {pick('ชำระเงิน & สถานะ', 'ຊຳລະເງິນ & ສະຖານະ', 'Payment & Status')}
                  </th>
                  <th scope="col" className="py-2.5 px-3 text-right whitespace-nowrap">
                    {pick('ยอดสุทธิ', 'ຍອດສຸດທິ', 'Total')}
                  </th>
                  <th scope="col" className="py-2.5 px-4 text-right whitespace-nowrap">
                    {pick('การทำงาน', 'ການທຳງານ', 'Actions')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-hairline/65">
                {filteredOrderHistory.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="py-14 text-center text-ink-muted">
                      {orderHistoryQuery.trim() || orderStatusFilter !== 'ALL'
                        ? pick(
                            'ไม่พบใบเสร็จที่ตรงกับเงื่อนไขการค้นหา',
                            'ບໍ່ພົບໃບບິນທີ່ຕົງກັບເງື່ອນໄຂການຄົ້ນຫາ',
                            'No matching receipts found'
                          )
                        : pick(
                            'ยังไม่มีรายการขายในกะนี้',
                            'ຍັງບໍ່ມີລາຍການຂາຍໃນກະນີ້',
                            'No sales in this shift yet'
                          )}
                    </td>
                  </tr>
                ) : (
                  filteredOrderHistory.map((ord, idx) => {
                    const isVoided = ord.status === 'VOIDED';
                    const paymentLabel = (ord.paymentSummaryLabel || ord.paymentMethod).replace(
                      /PROMPTPAY_QR/g,
                      qrMethodLabel
                    );
                    const itemsText = ord.lines
                      .map((l) => {
                        const qtyMilli = l.soldQtyMilli ?? l.quantityMilli;
                        const uomName = l.soldUomName || l.unitName;
                        const qtyTxt = formatMilliUnitsToQtyString(
                          qtyMilli,
                          uomName
                        ).replace(/\.000 /, ' ');
                        const modsTxt =
                          l.modifiers.length > 0
                            ? ` (${l.modifiers.map((m) => m.name).join(', ')})`
                            : '';
                        return `${l.itemName} ×${qtyTxt}${modsTxt}`;
                      })
                      .join(', ');

                    return (
                      <tr
                        key={ord.salesOrderId}
                        className={`hover:bg-surface-1/80 transition-colors duration-150 ${
                          idx >= 12 ? 'rube-deferred-row' : ''
                        } ${isVoided ? 'opacity-75' : ''}`}
                      >
                        <td className="py-3 px-4 min-w-[240px]">
                          <div className="flex flex-wrap items-center gap-1.5 tabular-nums-google">
                            <span
                              className={`font-semibold ${
                                isVoided ? 'text-ink-muted line-through' : 'text-ink'
                              }`}
                            >
                              {ord.receiptNumber}
                            </span>
                            {ord.abbTaxInvoiceNo && (
                              <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-ink-soft">
                                {ord.abbTaxInvoiceNo}
                              </span>
                            )}
                            {ord.tableOrQueueNo && (
                              <span className="rounded-full bg-primary-soft px-2 py-0.5 text-[10px] font-semibold text-primary-dark">
                                {ord.tableOrQueueNo}
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 text-ink-soft max-w-[360px] truncate" title={itemsText}>
                            {itemsText}
                          </div>
                          <div className="mt-0.5 text-[11px] text-ink-muted tabular-nums-google">
                            {ord.cashierName} · {dateTime(ord.createdAt)} ·{' '}
                            {formatOrderTypeLabel(ord.orderType, bootstrap.profile, locale)}
                            {ord.slipTransRefLast4 ? ` · Ref *${ord.slipTransRefLast4}` : ''}
                          </div>
                          {isVoided && ord.voidReason && (
                            <div className="text-[11px] text-danger font-medium mt-0.5">
                              {pick('เหตุผลยกเลิก', 'ເຫດຜົນຍົກເລີກ', 'Void reason')}: {ord.voidReason}
                            </div>
                          )}
                        </td>

                        <td className="py-3 px-3 whitespace-nowrap">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="rounded-md border border-hairline bg-surface-1 px-2 py-0.5 text-[11px] font-medium text-ink-soft">
                              {paymentLabel}
                            </span>
                            <span
                              className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-semibold ${
                                !isVoided
                                  ? 'border-success/25 bg-success-soft text-success'
                                  : 'border-danger/25 bg-danger-soft text-danger'
                              }`}
                            >
                              {!isVoided
                                ? pick('สำเร็จ', 'ສຳເລັດ', 'Completed')
                                : pick('ยกเลิก', 'ຍົກເລີກ', 'Voided')}
                            </span>
                          </div>
                          {ord.payments && ord.payments.length > 1 && (
                            <div className="text-[10px] text-ink-muted space-y-0.5 mt-1 tabular-nums-google">
                              {ord.payments.map((p, pIdx) => (
                                <div key={`${p.paymentMethod}-${pIdx}`}>
                                  • {p.paymentMethod === 'PROMPTPAY_QR' ? qrMethodLabel : p.paymentMethod}:{' '}
                                  {money(p.amountSatang)}
                                  {p.slipTransRefLast4 ? ` (*${p.slipTransRefLast4})` : ''}
                                </div>
                              ))}
                            </div>
                          )}
                        </td>

                        <td
                          className={`py-3 px-3 text-right font-google-display text-[15px] font-semibold tabular-nums-google whitespace-nowrap ${
                            isVoided ? 'text-ink-muted line-through' : 'text-ink'
                          }`}
                        >
                          {money(ord.totalSatang)}
                        </td>

                        <td className="py-3 px-4 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void handleReprintOrder(
                                  ord.salesOrderId,
                                  ord.receiptNumber,
                                  ord.abbTaxInvoiceNo
                                )
                              }
                              className={`inline-flex h-8 items-center gap-1 rounded-full border border-hairline bg-canvas px-3 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-primary-soft/40 ${UI_INTERACTION.focusButton}`}
                            >
                              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>{pick('พิมพ์ซ้ำ', 'ພິມຊ້ຳ', 'Reprint')}</span>
                            </button>
                            {bootstrap.profile === 'CONSTRUCTION' && !isVoided && (
                              <button
                                type="button"
                                onClick={() => {
                                  void openConstructionA4PrintWindow({
                                    formKind: 'INV',
                                    store: {
                                      storeName: bootstrap.storeSettings.storeName,
                                      storeAddress:
                                        bootstrap.storeSettings.storeAddress || fiscal.storeAddress || '',
                                      taxId: bootstrap.storeSettings.taxId,
                                      branchCode: bootstrap.storeSettings.branchCode,
                                      rdPosRegNo: bootstrap.storeSettings.rdPosRegNo,
                                      countryCode,
                                      currencyCode,
                                      vatRateBps: fiscal.vatRateBps,
                                      locale,
                                    },
                                    order: ord,
                                  }).then((opened) => {
                                    if (!opened) {
                                      onToast?.(
                                        pick(
                                          'เบราว์เซอร์บล็อกหน้าต่างพิมพ์ A4 กรุณาอนุญาตป๊อปอัป',
                                          'ເບຣົາເຊີບລັອກໜ້າຕ່າງພິມ A4 ກະລຸນາອະນຸຍາດປັອບອັບ',
                                          'A4 print window blocked by browser popup blocker'
                                        ),
                                        'warn'
                                      );
                                    }
                                  });
                                }}
                                className={`inline-flex h-8 items-center gap-1 rounded-full border border-teal-300 bg-teal-50 px-3 font-google-display text-xs font-medium text-teal-800 hover:bg-teal-100 ${UI_INTERACTION.focusButton}`}
                              >
                                <Printer className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>A4 INV</span>
                              </button>
                            )}
                            {!isVoided && (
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
                                className={`inline-flex h-8 items-center gap-1 rounded-full border border-danger/30 bg-canvas px-3 font-google-display text-xs font-medium text-danger hover:bg-danger-soft ${UI_INTERACTION.focusButton}`}
                              >
                                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                                <span>{pick('ยกเลิกบิล', 'ຍົກເລີກບິນ', 'Void')}</span>
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </>
  );
};
