/**
 * RUBE-STOCK-POS v3.1 Physical Scanner Buffer with First-Char Input Leakage Rollback (`usePhysicalScanner.ts`)
 *
 * Solves `ARCHITECTURE.md` Section 6.1.2:
 * - Decodes physical `KeyboardEvent.code` (`Digit0`..`Digit9`) instead of `.key` so Thai layout (`_-ๅ/-ภถ`) never corrupts barcodes.
 * - Rolls back the leaked first character from a focused input element the instant a `< 50ms` second keystroke arrives.
 */

import {
  decodePhysicalKeyCodesToBarcode,
  isPhysicalBarcodeKeyCode,
} from '../../../hal-drivers/src/scanner/mod.ts';

export interface KeystrokeSample {
  code: string;
  timestampMs: number;
  shiftKey?: boolean | undefined;
  capsLock?: boolean | undefined;
}

const IGNORED_MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Tab',
  'Escape',
]);

export class PhysicalScannerStreamBuffer {
  private bufferCodes: Array<{
    code: string;
    shiftKey?: boolean | undefined;
    capsLock?: boolean | undefined;
  }> = [];
  private lastKeyTimestampMs = 0;
  private rolledBackFirstLeakedChar = false;
  private readonly interKeyThresholdMs: number;
  private readonly minBarcodeLength: number;
  private readonly minBurstBeforeRollback: number;

  constructor(
    interKeyThresholdMs: number = 50,
    minBarcodeLength: number = 4,
    minBurstBeforeRollback: number = 2
  ) {
    this.interKeyThresholdMs = interKeyThresholdMs;
    this.minBarcodeLength = minBarcodeLength;
    this.minBurstBeforeRollback = Math.max(2, minBurstBeforeRollback);
  }

  public pushKeystroke(
    sample: KeystrokeSample,
    onRollbackFirstChar?: () => void,
    onFirstKeyCapture?: () => void
  ): { completedBarcode: string | null; shouldPreventDefault: boolean } {
    // Ignore Shift/Ctrl/Alt/Meta/CapsLock modifier keys so Shift+Key human typing never triggers false rollback
    if (IGNORED_MODIFIER_CODES.has(sample.code)) {
      return { completedBarcode: null, shouldPreventDefault: false };
    }

    const deltaMs = sample.timestampMs - this.lastKeyTimestampMs;
    // Allow slightly wider inter-packet gap once a 2D QR burst is already well underway (e.g. wireless HID packets)
    const activeThresholdMs =
      this.bufferCodes.length >= 6
        ? Math.max(this.interKeyThresholdMs, 85)
        : this.interKeyThresholdMs;

    if (this.bufferCodes.length > 0 && deltaMs > activeThresholdMs) {
      // Previous keystroke was manual human typing, reset buffer
      this.bufferCodes = [];
      this.rolledBackFirstLeakedChar = false;
    }

    if (sample.code === 'Enter' || sample.code === 'NumpadEnter') {
      this.lastKeyTimestampMs = sample.timestampMs;
      if (this.bufferCodes.length >= this.minBarcodeLength) {
        const barcode = decodePhysicalKeyCodesToBarcode(this.bufferCodes);
        this.bufferCodes = [];
        this.rolledBackFirstLeakedChar = false;
        return { completedBarcode: barcode, shouldPreventDefault: true };
      }
      this.bufferCodes = [];
      this.rolledBackFirstLeakedChar = false;
      return { completedBarcode: null, shouldPreventDefault: false };
    }

    if (!isPhysicalBarcodeKeyCode(sample.code)) {
      return { completedBarcode: null, shouldPreventDefault: false };
    }

    this.lastKeyTimestampMs = sample.timestampMs;
    this.bufferCodes.push({
      code: sample.code,
      shiftKey: sample.shiftKey,
      capsLock: sample.capsLock,
    });

    if (this.bufferCodes.length === 1) {
      onFirstKeyCapture?.();
    }

    // Trigger rollback only once the burst reaches `minBurstBeforeRollback` consecutive fast keys
    if (
      this.bufferCodes.length >= this.minBurstBeforeRollback &&
      !this.rolledBackFirstLeakedChar
    ) {
      this.rolledBackFirstLeakedChar = true;
      onRollbackFirstChar?.();
    }

    return {
      completedBarcode: null,
      shouldPreventDefault: this.bufferCodes.length >= this.minBurstBeforeRollback,
    };
  }
}

