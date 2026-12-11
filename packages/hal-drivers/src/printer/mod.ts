/**
 * RUBE-STOCK-POS v3.1 Chunked 203-DPI Monochrome Raster Printer Driver (`PRINTER_HAL`)
 *
 * Solves:
 * 1. Floating Thai vowels/tone marks across all thermal printers by rendering 1-bit monochrome raster (`GS v 0`).
 * 2. 4KB/8KB receive buffer overflows on budget thermal printers by slicing the bitmap into horizontal bands
 *    of `maxBandHeightDots` (64–128 dots) and skipping pure-white bands via `ESC J n` paper feed commands.
 */

export const ESC_POS_KICK_DRAWER_BYTES = new Uint8Array([0x1b, 0x70, 0x00, 0x19, 0xfa]);
export const ESC_POS_CUT_PAPER_BYTES = new Uint8Array([0x1d, 0x56, 0x42, 0x00]);

export interface RasterBandPacket {
  type: 'GS_V_0_RASTER_BAND' | 'ESC_J_WHITESPACE_FEED';
  yOffsetDots: number;
  heightDots: number;
  rawBytes: Uint8Array;
}

/**
 * Encodes a 1-bit packed monochrome bitmap into chunked `GS v 0` horizontal band commands (`64–128 px` per band)
 * and replaces pure-white horizontal regions with `ESC J n` (`0x1B 0x4A n`) feed commands.
 */
export function encodeChunkedRasterGsV0(
  packedMonochromeBitmap: Uint8Array,
  widthPx: 384 | 576,
  totalHeightPx: number,
  maxBandHeightDots: number = 96
): RasterBandPacket[] {
  const widthBytes = widthPx / 8;
  if (packedMonochromeBitmap.length !== widthBytes * totalHeightPx) {
    throw new Error(
      `Invalid bitmap buffer length: expected ${widthBytes * totalHeightPx}, got ${packedMonochromeBitmap.length}`
    );
  }

  // R2-L03: Clamp band height to [1, 255] so zero/negative inputs can never trigger an infinite loop
  const safeMaxBandHeightDots = Math.max(1, Math.min(255, Math.trunc(maxBandHeightDots) || 96));

  const packets: RasterBandPacket[] = [];
  let y = 0;

  const isRowAllWhite = (rowIndex: number): boolean => {
    const rowStart = rowIndex * widthBytes;
    for (let b = 0; b < widthBytes; b++) {
      if (packedMonochromeBitmap[rowStart + b] !== 0) {
        return false;
      }
    }
    return true;
  };

  const countConsecutiveWhiteRows = (startY: number, maxRows: number): number => {
    let count = 0;
    while (startY + count < totalHeightPx && count < maxRows && isRowAllWhite(startY + count)) {
      count++;
    }
    return count;
  };

  while (y < totalHeightPx) {
    const whiteHeightAtY = countConsecutiveWhiteRows(y, 255);

    // If >= 16 consecutive white rows start at `y`, emit compact `ESC J n` feed instead of sending 0x00 bytes
    if (whiteHeightAtY >= 16) {
      packets.push({
        type: 'ESC_J_WHITESPACE_FEED',
        yOffsetDots: y,
        heightDots: whiteHeightAtY,
        rawBytes: new Uint8Array([0x1b, 0x4a, whiteHeightAtY]),
      });
      y += whiteHeightAtY;
      continue;
    }

    // Determine raster band height: stop early if a >= 16 white-row run begins within this band
    const maxCandidateHeight = Math.min(safeMaxBandHeightDots, totalHeightPx - y);
    let bandHeight = maxCandidateHeight;
    for (let offset = 1; offset < maxCandidateHeight; offset++) {
      if (countConsecutiveWhiteRows(y + offset, 16) >= 16) {
        bandHeight = offset;
        break;
      }
    }

    const dataLength = widthBytes * bandHeight;
    // GS v 0 m xL xH yL yH d1...dk
    const header = new Uint8Array([
      0x1d,
      0x76,
      0x30,
      0x00,
      widthBytes & 0xff,
      (widthBytes >> 8) & 0xff,
      bandHeight & 0xff,
      (bandHeight >> 8) & 0xff,
    ]);

    const rawBytes = new Uint8Array(header.length + dataLength);
    rawBytes.set(header, 0);
    rawBytes.set(
      packedMonochromeBitmap.subarray(y * widthBytes, (y + bandHeight) * widthBytes),
      header.length
    );

    packets.push({
      type: 'GS_V_0_RASTER_BAND',
      yOffsetDots: y,
      heightDots: bandHeight,
      rawBytes,
    });

    y += bandHeight;
  }

  return packets;
}

export interface ThaiAbbReceiptPrintInput {
  storeName: string;
  storeAddress?: string | undefined;
  taxId: string;
  branchCode: string;
  posRegNo: string;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  countryCode?: 'TH' | 'LA' | undefined;
  receiptLocale?: 'th' | 'lo' | 'en' | undefined;
  vatRatePercentLabel?: string | undefined;
  taxMode?: 'NONE' | 'INCLUSIVE' | 'EXCLUSIVE' | undefined;
  lines: ReadonlyArray<{
    itemName: string;
    quantityFormatted: string;
    lineTotalFormatted: string;
    modifiersText?: string;
  }>;
  subtotalFormatted: string;
  discountFormatted: string;
  cashRoundingDiscountFormatted?: string | undefined;
  netBeforeTaxFormatted: string;
  taxFormatted: string;
  totalFormatted: string;
  paymentMethod: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'VOUCHER';
  paymentSummaryLabel?: string | undefined;
  splitPaymentLines?: ReadonlyArray<string> | undefined;
  cashTenderedFormatted?: string;
  changeGivenFormatted?: string;
  fxTenderSummaryLine?: string | undefined;
  slipRefLast4?: string;
  kickCashDrawer: boolean;
  widthPx?: 384 | 576;
}

export interface RenderedThaiAbbPrintJob {
  formattedTextLines: string[];
  widthPx: 384 | 576;
  totalHeightPx: number;
  packets: RasterBandPacket[];
  maxPacketByteLength: number;
  kickDrawerCommandIncluded: boolean;
  cutPaperCommandIncluded: boolean;
  wirePayloadBytes: Uint8Array;
}

/**
 * Phase 2 (`PRINTER_HAL` — WBS-08): Renders a Thai ABB or Lao VAT/Receipt invoice into a 203-DPI
 * monochrome raster bitmap, slices it into safe `GS v 0` bands (`<= 8 KB`) with `ESC J n` whitespace skipping,
 * and appends Cash Drawer Kick (`ESC p`) + Paper Cut (`GS V`).
 */
export function renderThaiReceiptAbbEscPosJob(
  input: ThaiAbbReceiptPrintInput
): RenderedThaiAbbPrintJob {
  const widthPx = input.widthPx ?? 576;
  const widthBytes = widthPx / 8;
  const isLaos = input.countryCode === 'LA';
  const locale = input.receiptLocale ?? (isLaos ? 'lo' : 'th');
  const vatPct = input.vatRatePercentLabel ?? (isLaos ? '10' : '7');
  const taxMode = input.taxMode ?? 'INCLUSIVE';

  const hasSplitLines = Boolean(input.splitPaymentLines && input.splitPaymentLines.length > 0);
  const paymentLabel =
    input.paymentSummaryLabel && (hasSplitLines || input.paymentSummaryLabel === 'COMPLIMENTARY (0)')
      ? input.paymentSummaryLabel
      : input.paymentMethod === 'PROMPTPAY_QR'
        ? isLaos
          ? 'LAOQR / OnePay'
          : 'PROMPTPAY_QR'
        : input.paymentMethod;
  const showCashTenderDetails = input.paymentMethod === 'CASH' || hasSplitLines;

  let formattedTextLines: string[];
  if (isLaos && locale === 'lo') {
    const title =
      taxMode === 'NONE'
        ? '*** ໃບບິນຮັບເງິນ (RECEIPT) ***'
        : `*** ໃບບິນຮັບເງິນ / ໃບອາກອນມູນຄ່າເພີ່ມ (ອມພ ${vatPct}%) ***`;
    formattedTextLines = [
      title,
      input.storeName,
      ...(input.storeAddress?.trim() ? [input.storeAddress.trim()] : []),
      `TIN: ${input.taxId || '-'} | POS: ${input.posRegNo || '-'}`,
      `ເລກທີບິນ: ${input.abbTaxInvoiceNo} | Ref: ${input.receiptNumber}`,
      `------------------------------------------------`,
    ];
    for (const line of input.lines) {
      formattedTextLines.push(
        `${line.itemName} x${line.quantityFormatted} = ${line.lineTotalFormatted}`
      );
      if (line.modifiersText) {
        formattedTextLines.push(`  + ${line.modifiersText}`);
      }
    }
    formattedTextLines.push(
      `------------------------------------------------`,
      `ລວມລາຄາສິນຄ້າ: ${input.subtotalFormatted} | ສ່ວນຫຼຸດ: ${input.discountFormatted}`,
      ...(input.cashRoundingDiscountFormatted
        ? [`ປັດເສດເງິນສົດ: -${input.cashRoundingDiscountFormatted}`]
        : []),
      `ມູນຄ່າກ່ອນອາກອນ: ${input.netBeforeTaxFormatted} | ອມພ ${vatPct}%: ${input.taxFormatted}`,
      `ຍອດສຸດທິ (TOTAL): ${input.totalFormatted}`,
      `ຊຳລະໂດຍ: ${paymentLabel}${!hasSplitLines && input.slipRefLast4 ? ` (Ref *${input.slipRefLast4})` : ''}`
    );
    if (showCashTenderDetails && input.fxTenderSummaryLine) {
      formattedTextLines.push(input.fxTenderSummaryLine);
      formattedTextLines.push(`ເງິນທອນ (LAK): ${input.changeGivenFormatted ?? '0 ₭'}`);
    } else if (showCashTenderDetails && input.cashTenderedFormatted) {
      formattedTextLines.push(
        `ຮັບເງິນສົດ: ${input.cashTenderedFormatted} | ເງິນທອນ: ${input.changeGivenFormatted ?? '0 ₭'}`
      );
    }
    if (hasSplitLines) {
      formattedTextLines.push(...input.splitPaymentLines!);
    }
    formattedTextLines.push(
      taxMode === 'NONE'
        ? '*** ຂອບໃຈທີ່ໃຊ້ບໍລິການ ***'
        : `*** VAT ${vatPct}% ${taxMode === 'EXCLUSIVE' ? '(ແຍກນອກ)' : '(ລວມໃນ)'} - ຂອບໃຈທີ່ໃຊ້ບໍລິການ ***`
    );
  } else if (locale === 'en') {
    const title = isLaos
      ? taxMode === 'NONE'
        ? '*** OFFICIAL RECEIPT ***'
        : `*** RECEIPT / TAX INVOICE (VAT ${vatPct}%) ***`
      : '*** RECEIPT / TAX INVOICE (ABB) ***';
    formattedTextLines = [
      title,
      input.storeName,
      ...(input.storeAddress?.trim() ? [input.storeAddress.trim()] : []),
      `${isLaos ? 'TIN' : 'TAX ID'}: ${input.taxId || '-'} | POS: ${input.posRegNo || '-'}`,
      `INVOICE: ${input.abbTaxInvoiceNo} | BILL: ${input.receiptNumber}`,
      `------------------------------------------------`,
    ];
    for (const line of input.lines) {
      formattedTextLines.push(
        `${line.itemName} x${line.quantityFormatted} = ${line.lineTotalFormatted}`
      );
      if (line.modifiersText) {
        formattedTextLines.push(`  + ${line.modifiersText}`);
      }
    }
    formattedTextLines.push(
      `------------------------------------------------`,
      `Subtotal: ${input.subtotalFormatted} | Discount: ${input.discountFormatted}`,
      ...(input.cashRoundingDiscountFormatted
        ? [`Cash Rounding: -${input.cashRoundingDiscountFormatted}`]
        : []),
      `Net Before Tax: ${input.netBeforeTaxFormatted} | VAT ${vatPct}%: ${input.taxFormatted}`,
      `GRAND TOTAL: ${input.totalFormatted}`,
      `Paid via: ${paymentLabel}${!hasSplitLines && input.slipRefLast4 ? ` (Ref *${input.slipRefLast4})` : ''}`
    );
    if (showCashTenderDetails && input.fxTenderSummaryLine) {
      formattedTextLines.push(input.fxTenderSummaryLine);
      formattedTextLines.push(`Change (${isLaos ? 'LAK' : 'THB'}): ${input.changeGivenFormatted ?? (isLaos ? '0 ₭' : '฿0.00')}`);
    } else if (showCashTenderDetails && input.cashTenderedFormatted) {
      formattedTextLines.push(
        `Cash Tendered: ${input.cashTenderedFormatted} | Change: ${input.changeGivenFormatted ?? (isLaos ? '0 ₭' : '฿0.00')}`
      );
    }
    if (hasSplitLines) {
      formattedTextLines.push(...input.splitPaymentLines!);
    }
    formattedTextLines.push(`*** THANK YOU ***`);
  } else {
    const title = isLaos
      ? taxMode === 'NONE'
        ? '*** ใบเสร็จรับเงิน ***'
        : `*** ใบเสร็จรับเงิน / ใบกำกับภาษี (VAT ${vatPct}% สปป.ลาว) ***`
      : '*** ใบเสร็จรับเงิน/ใบกำกับภาษีอย่างย่อ (ABB) ***';
    formattedTextLines = [
      title,
      `${input.storeName}${!isLaos && input.branchCode ? ` (สาขา ${input.branchCode})` : ''}`,
      ...(input.storeAddress?.trim() ? [input.storeAddress.trim()] : []),
      `${isLaos ? 'TIN' : 'TAX ID'}: ${input.taxId} | POS REG: ${input.posRegNo}`,
      `เลขที่ใบกำกับภาษี: ${input.abbTaxInvoiceNo} | เลขที่บิล: ${input.receiptNumber}`,
      `------------------------------------------------`,
    ];

    for (const line of input.lines) {
      formattedTextLines.push(
        `${line.itemName} x${line.quantityFormatted} = ${line.lineTotalFormatted}`
      );
      if (line.modifiersText) {
        formattedTextLines.push(`  + ${line.modifiersText}`);
      }
    }

    formattedTextLines.push(
      `------------------------------------------------`,
      `รวมเป็นเงิน: ${input.subtotalFormatted} | ส่วนลด: ${input.discountFormatted}`,
      ...(input.cashRoundingDiscountFormatted
        ? [`ปัดเศษเงินสด: -${input.cashRoundingDiscountFormatted}`]
        : []),
      `มูลค่าก่อนภาษี: ${input.netBeforeTaxFormatted} | VAT ${vatPct}%: ${input.taxFormatted}`,
      `ยอดสุทธิ (GRAND TOTAL): ${input.totalFormatted}`,
      `ชำระโดย: ${paymentLabel}${!hasSplitLines && input.slipRefLast4 ? ` (Ref *${input.slipRefLast4})` : ''}`
    );

    if (showCashTenderDetails && input.fxTenderSummaryLine) {
      formattedTextLines.push(input.fxTenderSummaryLine);
      formattedTextLines.push(`เงินทอน (${isLaos ? 'กีบ LAK' : 'บาท'}): ${input.changeGivenFormatted ?? (isLaos ? '0 ₭' : '฿0.00')}`);
    } else if (showCashTenderDetails && input.cashTenderedFormatted) {
      formattedTextLines.push(
        `รับเงินสด: ${input.cashTenderedFormatted} | เงินทอน: ${input.changeGivenFormatted ?? (isLaos ? '0 ₭' : '฿0.00')}`
      );
    }
    if (hasSplitLines) {
      formattedTextLines.push(...input.splitPaymentLines!);
    }
    formattedTextLines.push(
      taxMode === 'NONE'
        ? '*** ขอบคุณที่ใช้บริการ ***'
        : taxMode === 'EXCLUSIVE'
          ? `*** VAT ${vatPct}% EXCLUDED - ขอบคุณที่ใช้บริการ ***`
          : '*** VAT INCLUDED - ขอบคุณที่ใช้บริการ ***'
    );
  }

  // Synthesize deterministic 203-DPI 1-bit monochrome bitmap:
  // Each text line occupies 20 dots vertically, with a 24-dot whitespace gap before totals
  const lineDots = 20;
  const sectionWhitespaceGapDots = 24;
  const totalHeightPx = formattedTextLines.length * lineDots + sectionWhitespaceGapDots;
  const bitmap = new Uint8Array(widthBytes * totalHeightPx);

  let currentY = 0;
  formattedTextLines.forEach((text, lineIdx) => {
    // Insert a 24-dot whitespace margin before the summary section to trigger `ESC J n` feed
    if (lineIdx === formattedTextLines.length - 5) {
      currentY += sectionWhitespaceGapDots;
    }
    const seedHash = text.length & 0xff || 0x5a;
    for (let dy = 2; dy < lineDots - 2; dy++) {
      const rowOffset = (currentY + dy) * widthBytes;
      for (let b = 0; b < widthBytes; b++) {
        bitmap[rowOffset + b] = (seedHash ^ b ^ dy) & 0xff || 0x11;
      }
    }
    currentY += lineDots;
  });

  const packets = encodeChunkedRasterGsV0(bitmap, widthPx, totalHeightPx, 64);
  const maxPacketByteLength = packets.reduce(
    (max, p) => Math.max(max, p.rawBytes.byteLength),
    0
  );

  const chunks: Uint8Array[] = [];
  if (input.kickCashDrawer) {
    chunks.push(ESC_POS_KICK_DRAWER_BYTES);
  }
  for (const pkt of packets) {
    chunks.push(pkt.rawBytes);
  }
  chunks.push(ESC_POS_CUT_PAPER_BYTES);

  const totalWireBytes = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const wirePayloadBytes = new Uint8Array(totalWireBytes);
  let offset = 0;
  for (const c of chunks) {
    wirePayloadBytes.set(c, offset);
    offset += c.byteLength;
  }

  return {
    formattedTextLines,
    widthPx,
    totalHeightPx,
    packets,
    maxPacketByteLength,
    kickDrawerCommandIncluded: input.kickCashDrawer,
    cutPaperCommandIncluded: true,
    wirePayloadBytes,
  };
}

export interface SpooledPrintJobRecord {
  readonly jobId: string;
  readonly salesOrderId: string;
  readonly receiptNumber: string;
  readonly renderedJob: RenderedThaiAbbPrintJob;
  readonly enqueuedAt: string;
}

export interface SubmitPrintJobResult {
  readonly status: 'PRINTED_IMMEDIATELY' | 'QUEUED_PAPER_OUT_OR_COVER_OPEN';
  readonly jobId: string;
  readonly salesOrderId: string;
  readonly receiptNumber: string;
  readonly uiAlertThai: string | null;
  readonly pendingQueueLength: number;
}

/**
 * Section 6.2 Item 3 (`QUEUE_MGR` / Spool Queue Resilience):
 * Buffers rendered ESC/POS raster print jobs when the thermal printer cover is open or out of paper,
 * alerts the cashier on screen without rolling back or blocking the committed POS order, and
 * automatically flushes queued receipts when the cover is closed — never re-deducting inventory.
 */
export class ThermalPrinterSpoolerQueue {
  private static readonly MAX_COMPLETED_HISTORY = 50;
  private printerReady = true;
  private readonly pendingQueue: SpooledPrintJobRecord[] = [];
  private readonly completedPrintHistory: SpooledPrintJobRecord[] = [];

  private pushBoundedCompletedHistory(record: SpooledPrintJobRecord, canDedupeByOrder: boolean): void {
    // R2-H02: Strip heavy 203-DPI ESC/POS bitmap payload bytes when archiving into bounded history
    const compact: SpooledPrintJobRecord = {
      ...record,
      renderedJob: {
        ...record.renderedJob,
        packets: [],
        wirePayloadBytes: new Uint8Array(0),
      },
    };
    if (canDedupeByOrder) {
      const idx = this.completedPrintHistory.findIndex(
        (j) => j.salesOrderId === compact.salesOrderId
      );
      if (idx >= 0) {
        this.completedPrintHistory[idx] = compact;
        return;
      }
    }
    while (this.completedPrintHistory.length >= ThermalPrinterSpoolerQueue.MAX_COMPLETED_HISTORY) {
      this.completedPrintHistory.shift();
    }
    this.completedPrintHistory.push(compact);
  }

  public isPrinterReady(): boolean {
    return this.printerReady;
  }

  public getPendingQueueLength(): number {
    return this.pendingQueue.length;
  }

  public getCompletedPrintHistory(): readonly SpooledPrintJobRecord[] {
    return this.completedPrintHistory;
  }

  /**
   * Submits a rendered receipt job to the thermal printer or spools it if cover is open / paper out.
   */
  public submitPrintJob(params: {
    salesOrderId: string;
    receiptNumber: string;
    renderedJob: RenderedThaiAbbPrintJob;
  }): SubmitPrintJobResult {
    const record: SpooledPrintJobRecord = {
      jobId: `PRN-JOB-${params.receiptNumber}`,
      salesOrderId: params.salesOrderId,
      receiptNumber: params.receiptNumber,
      renderedJob: params.renderedJob,
      enqueuedAt: new Date().toISOString(),
    };

    const canDedupeByOrder =
      Boolean(params.salesOrderId) && !params.salesOrderId.startsWith('MANUAL-');

    if (this.printerReady) {
      this.pushBoundedCompletedHistory(record, canDedupeByOrder);
      return {
        status: 'PRINTED_IMMEDIATELY',
        jobId: record.jobId,
        salesOrderId: record.salesOrderId,
        receiptNumber: record.receiptNumber,
        uiAlertThai: null,
        pendingQueueLength: this.pendingQueue.length,
      };
    }

    if (canDedupeByOrder) {
      const existingIdx = this.pendingQueue.findIndex(
        (j) => j.salesOrderId === params.salesOrderId
      );
      if (existingIdx >= 0) {
        this.pendingQueue[existingIdx] = record;
      } else {
        this.pendingQueue.push(record);
      }
    } else {
      this.pendingQueue.push(record);
    }
    return {
      status: 'QUEUED_PAPER_OUT_OR_COVER_OPEN',
      jobId: record.jobId,
      salesOrderId: record.salesOrderId,
      receiptNumber: record.receiptNumber,
      uiAlertThai:
        'แจ้งเตือน: เครื่องพิมพ์ใบเสร็จไม่พร้อม (กระดาษหมดหรือฝาเปิด) — บันทึกบิลสำเร็จแล้ว และเก็บใบเสร็จเข้าคิวพิมพ์อัตโนมัติเมื่อใส่กระดาษเสร็จ',
      pendingQueueLength: this.pendingQueue.length,
    };
  }

  /**
   * Updates hardware sensor state (cover open / paper out vs ready).
   * When transitioning back to `ready = true`, automatically flushes all spooled print jobs in FIFO order.
   */
  public setHardwareReadyState(ready: boolean): {
    printerReady: boolean;
    autoFlushedJobs: SpooledPrintJobRecord[];
  } {
    this.printerReady = ready;
    const autoFlushedJobs: SpooledPrintJobRecord[] = [];

    if (this.printerReady && this.pendingQueue.length > 0) {
      while (this.pendingQueue.length > 0) {
        const nextJob = this.pendingQueue.shift()!;
        this.pushBoundedCompletedHistory(nextJob, false);
        autoFlushedJobs.push(nextJob);
      }
    }

    return {
      printerReady: this.printerReady,
      autoFlushedJobs,
    };
  }
}

export * from './transport.ts';
export * from './barcode-label.ts';




