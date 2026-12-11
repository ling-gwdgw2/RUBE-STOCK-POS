/**
 * RUBE-STOCK-POS v3.1 Modular POS Sub-Component: PosReceiptPreviewModal
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { ModalDialog, UI_INTERACTION } from '../ui/UiPrimitives.tsx';
import { X, Printer } from 'lucide-react';
import { posTransport } from '../../api/pos-transport.ts';
import { type PrintedReceiptPreview } from '../../types.ts';
import React, { type Dispatch, type SetStateAction } from 'react';
import { useI18n } from '../../i18n/index.tsx';

export interface PosReceiptPreviewModalProps {
  canvasRasterStats: { widthPx: number; heightPx: number; transportMode?: string | undefined; bytesSent?: number | undefined; } | null;
  handleReprintOrder: (salesOrderId: string, receiptNo: string, abbNo: string | null, overridePaperWidthMm?: 80 | 58 | undefined) => Promise<void>;
  lastPrintedReceipt: PrintedReceiptPreview | null;
  onToast: (msg: string, tone?: "success" | "warn" | "error" | undefined) => void;
  printPaperWidthMm: 80 | 58;
  receiptModalOpen: boolean;
  receiptViewMode: "CANVAS_203DPI" | "TEXT";
  setPrintPaperWidthMm: Dispatch<SetStateAction<80 | 58>>;
  setReceiptModalOpen: Dispatch<SetStateAction<boolean>>;
  setReceiptViewMode: Dispatch<SetStateAction<"CANVAS_203DPI" | "TEXT">>;
  uid: string;
}

export const PosReceiptPreviewModal: React.FC<PosReceiptPreviewModalProps> = ({
  canvasRasterStats,
  handleReprintOrder,
  lastPrintedReceipt,
  onToast,
  printPaperWidthMm,
  receiptModalOpen,
  receiptViewMode,
  setPrintPaperWidthMm,
  setReceiptModalOpen,
  setReceiptViewMode,
  uid,
}) => {
  const { pick } = useI18n();
  return (
      <ModalDialog
        open={receiptModalOpen && Boolean(lastPrintedReceipt)}
        onClose={() => setReceiptModalOpen(false)}
        labelledBy={`${uid}-receipt-title`}
        maxWidthClass="max-w-lg"
      >
        {lastPrintedReceipt && (
          <>
            <div className="flex items-center justify-between border-b border-hairline px-5 py-4 shrink-0">
              <div>
                <h3 id={`${uid}-receipt-title`} className="font-google-display text-[18px] font-normal text-ink">
                  {pick(
                    `ใบเสร็จรับเงิน / ใบกำกับภาษีอย่างย่อ (${printPaperWidthMm}mm)`,
                    `ໃບຮັບເງິນ / ໃບເກັບເງິນ (${printPaperWidthMm}mm)`,
                    `Receipt / Tax Invoice (${printPaperWidthMm}mm)`
                  )}
                </h3>
                <p className="text-xs text-ink-muted">
                  {lastPrintedReceipt.spoolStatus === 'PRINTED_IMMEDIATELY'
                    ? pick(
                      `ส่งออกชุดคำสั่ง 203-DPI สำเร็จ (${lastPrintedReceipt.packetsCount} แถบ GS v 0)`,
                      `ສົ່ງອອກຄຳສັ່ງພິມ 203-DPI ສຳເລັດ (${lastPrintedReceipt.packetsCount} ແຖບ GS v 0)`,
                      `Dispatched 203-DPI print job (${lastPrintedReceipt.packetsCount} GS v 0 band(s))`
                    )
                    : pick(
                      `เก็บเข้าคิวรอพิมพ์อัตโนมัติ (${lastPrintedReceipt.pendingQueueLength} ใบค้างคิว)`,
                      `ເກັບເຂົ້າຄິວລໍຖ້າພິມອັດຕະໂນມັດ (${lastPrintedReceipt.pendingQueueLength} ໃບຄ້າງຄິວ)`,
                      `Queued for printing (${lastPrintedReceipt.pendingQueueLength} receipt(s) pending)`
                    )}
                  {canvasRasterStats?.transportMode
                    ? ` · ${pick('พอร์ต', 'ພອດ', 'Port')} ${canvasRasterStats.transportMode}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                aria-label={pick('ปิดหน้าต่างตัวอย่างใบเสร็จ', 'ປິດໜ້າຕ່າງຕົວຢ່າງໃບບິນ', 'Close receipt preview')}
                onClick={() => setReceiptModalOpen(false)}
                className={`flex h-11 w-11 items-center justify-center rounded-full text-ink-muted hover:bg-surface-1 hover:text-ink ${UI_INTERACTION.focusButton}`}
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* 203-DPI Raster vs Text & 80mm/58mm Toolbar */}
            <div className="border-b border-hairline bg-canvas px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
              <div className="inline-flex rounded-[48px] border border-hairline p-0.5">
                <button
                  type="button"
                  onClick={() => setReceiptViewMode('CANVAS_203DPI')}
                  className={`rounded-[48px] px-3 py-1 font-medium ${UI_INTERACTION.focusButton} ${receiptViewMode === 'CANVAS_203DPI'
                    ? 'bg-primary text-white hover:bg-primary-hover'
                    : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  {pick('ฟอนต์ 203-DPI (1-Bit)', 'ຟອນ 203-DPI (1-Bit)', '203-DPI Raster (1-Bit)')}
                </button>
                <button
                  type="button"
                  onClick={() => setReceiptViewMode('TEXT')}
                  className={`rounded-[48px] px-3 py-1 font-medium ${UI_INTERACTION.focusButton} ${receiptViewMode === 'TEXT'
                    ? 'bg-primary text-white hover:bg-primary-hover'
                    : 'text-ink-muted hover:text-ink'
                    }`}
                >
                  {pick('ข้อความ (Text)', 'ຂໍ້ຄວາມ (Text)', 'Plain Text')}
                </button>
              </div>

              <div className="inline-flex rounded-[48px] border border-hairline p-0.5">
                {([80, 58] as const).map((w) => (
                  <button
                    key={w}
                    type="button"
                    onClick={() => {
                      setPrintPaperWidthMm(w);
                      if (lastPrintedReceipt.salesOrderId) {
                        void handleReprintOrder(
                          lastPrintedReceipt.salesOrderId,
                          lastPrintedReceipt.receiptNumber,
                          lastPrintedReceipt.abbTaxInvoiceNo,
                          w
                        );
                      }
                    }}
                    className={`rounded-[48px] px-3 py-1 font-medium ${UI_INTERACTION.focusButton} ${printPaperWidthMm === w
                      ? 'bg-ink text-white hover:bg-hero'
                      : 'text-ink-muted hover:text-ink'
                      }`}
                  >
                    {w}mm
                  </button>
                ))}
              </div>
            </div>

            <div className="p-5 bg-surface-1 overflow-y-auto flex-1 flex justify-center">
              <div
                id="rube-printable-receipt"
                className={`thermal-receipt-paper rounded-[4px] p-3 overflow-x-auto ${printPaperWidthMm === 58 ? 'paper-58mm max-w-[260px]' : 'max-w-[380px]'
                  } w-full`}
              >
                {receiptViewMode === 'CANVAS_203DPI' &&
                  lastPrintedReceipt.canvasRasterPreviewUrl ? (
                  <img
                    src={lastPrintedReceipt.canvasRasterPreviewUrl}
                    alt={pick(
                      'ภาพตัวอย่างใบเสร็จความร้อน 203-DPI ขาวดำ',
                      'ຮູບຕົວຢ່າງໃບຮັບເງິນຄວາມຮ້ອນ 203-DPI ຂາວດຳ',
                      '203-DPI Monochrome Thermal Receipt Raster Preview'
                    )}
                    className="w-full h-auto block"
                  />
                ) : (
                  <pre className="text-xs leading-relaxed whitespace-pre-wrap">
                    {lastPrintedReceipt.formattedTextLines.join('\n')}
                  </pre>
                )}
              </div>
            </div>

            <div className="border-t border-hairline bg-canvas px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className={`flex h-[42px] items-center gap-1.5 rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-primary hover:border-primary hover:bg-surface-1 ${UI_INTERACTION.focusButton}`}
                >
                  <Printer className="h-4 w-4" />
                  Windows Print ({printPaperWidthMm}mm)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    void posTransport
                      .kickCashDrawer()
                      .then((r) =>
                        onToast(
                          r.outcome.dispatchedToHardware
                            ? pick(
                              'ส่งพัลส์เปิดลิ้นชักเก็บเงิน RJ11 สำเร็จ',
                              'ສົ່ງສັນຍານເປີດລິ້ນຊັກເງິນ RJ11 ສຳເລັດ',
                              'Sent RJ11 cash drawer pulse'
                            )
                            : pick(
                              'จำลองคำสั่งเปิดลิ้นชัก RJ11 (ไม่ได้ต่อพอร์ตจริง)',
                              'ຈຳລອງຄຳສັ່ງເປີດລິ້ນຊັກ RJ11 (ບໍ່ໄດ້ຕໍ່ພອດຈິງ)',
                              'Simulated RJ11 cash drawer kick (virtual mode)'
                            ),
                          'success'
                        )
                      )
                      .catch((e) => onToast(e instanceof Error ? e.message : String(e), 'error'));
                  }}
                  className={`h-[42px] rounded-[48px] border border-hairline bg-canvas px-4 font-google-display text-xs font-medium text-ink-soft hover:border-ink hover:text-ink ${UI_INTERACTION.focusButton}`}
                >
                  {pick('เตะลิ้นชัก RJ11', 'ເປີດລິ້ນຊັກ RJ11', 'Open Drawer')}
                </button>
              </div>
              <button
                type="button"
                onClick={() => setReceiptModalOpen(false)}
                className={`h-[42px] rounded-[48px] bg-primary px-6 font-google-display text-sm font-medium tracking-[0.5px] text-white hover:bg-primary-hover ${UI_INTERACTION.focusButtonPrimary}`}
              >
                {pick('เสร็จสิ้น (บิลถัดไป)', 'ສຳເລັດ (ບິນຕໍ່ໄປ)', 'Done (Next Order)')}
              </button>
            </div>
          </>
        )}
      </ModalDialog>
  );
};
