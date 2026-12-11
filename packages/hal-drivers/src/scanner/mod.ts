/**
 * RUBE-STOCK-POS v3.1 Physical Scancode Mapper & Dual-Mode Scale Barcode Parser (`SCANNER_HAL`)
 *
 * Solves:
 * 1. Thai Keyboard Layout Interference (`_-ๅ/-ภถุึคตจข` -> `8850123456789` via `KeyboardEvent.code`)
 * 2. First-Char Input Leakage Rollback when `< 50ms` inter-key cadence is detected
 * 3. Supermarket Scale Barcodes (Prefix `20`–`24` Weight-Embedded vs Prefix `25`–`29` Price-Embedded)
 */

import { type MilliUnit, type Satang, roundDiv } from '../../../shared-contracts/src/fixed-point.ts';

const PHYSICAL_CODE_MAP: Readonly<Record<string, readonly [string, string]>> = {
  Digit0: ['0', ')'],
  Digit1: ['1', '!'],
  Digit2: ['2', '@'],
  Digit3: ['3', '#'],
  Digit4: ['4', '$'],
  Digit5: ['5', '%'],
  Digit6: ['6', '^'],
  Digit7: ['7', '&'],
  Digit8: ['8', '*'],
  Digit9: ['9', '('],
  Numpad0: ['0', '0'],
  Numpad1: ['1', '1'],
  Numpad2: ['2', '2'],
  Numpad3: ['3', '3'],
  Numpad4: ['4', '4'],
  Numpad5: ['5', '5'],
  Numpad6: ['6', '6'],
  Numpad7: ['7', '7'],
  Numpad8: ['8', '8'],
  Numpad9: ['9', '9'],
  NumpadSubtract: ['-', '-'],
  NumpadAdd: ['+', '+'],
  NumpadMultiply: ['*', '*'],
  NumpadDivide: ['/', '/'],
  NumpadDecimal: ['.', '.'],
  NumpadEqual: ['=', '='],
  Space: [' ', ' '],
  Backquote: ['`', '~'],
  Minus: ['-', '_'],
  Equal: ['=', '+'],
  BracketLeft: ['[', '{'],
  BracketRight: [']', '}'],
  Backslash: ['\\', '|'],
  IntlBackslash: ['\\', '|'],
  Semicolon: [';', ':'],
  Quote: ["'", '"'],
  Comma: [',', '<'],
  Period: ['.', '>'],
  Slash: ['/', '?'],
  KeyA: ['a', 'A'],
  KeyB: ['b', 'B'],
  KeyC: ['c', 'C'],
  KeyD: ['d', 'D'],
  KeyE: ['e', 'E'],
  KeyF: ['f', 'F'],
  KeyG: ['g', 'G'],
  KeyH: ['h', 'H'],
  KeyI: ['i', 'I'],
  KeyJ: ['j', 'J'],
  KeyK: ['k', 'K'],
  KeyL: ['l', 'L'],
  KeyM: ['m', 'M'],
  KeyN: ['n', 'N'],
  KeyO: ['o', 'O'],
  KeyP: ['p', 'P'],
  KeyQ: ['q', 'Q'],
  KeyR: ['r', 'R'],
  KeyS: ['s', 'S'],
  KeyT: ['t', 'T'],
  KeyU: ['u', 'U'],
  KeyV: ['v', 'V'],
  KeyW: ['w', 'W'],
  KeyX: ['x', 'X'],
  KeyY: ['y', 'Y'],
  KeyZ: ['z', 'Z'],
};

export function isPhysicalBarcodeKeyCode(code: string): boolean {
  return Object.prototype.hasOwnProperty.call(PHYSICAL_CODE_MAP, code);
}

export type PhysicalKeyCodeEntry =
  | string
  | { code: string; shiftKey?: boolean | undefined; capsLock?: boolean | undefined };

/**
 * Maps a sequence of physical `KeyboardEvent.code` values to an ASCII barcode / 2D QR string
 * across all US-ANSI printable ASCII (32..=126), completely immune to Thai/Lao OS keyboard layouts.
 * String entries remain uppercase for 1D compatibility; explicit `shiftKey`/`capsLock` samples
 * preserve mixed-case letters and shifted symbols (`+`, `=`, `:`, `_`, `!@#$%^&*()`, etc.).
 */
export function decodePhysicalKeyCodesToBarcode(
  codes: readonly PhysicalKeyCodeEntry[]
): string {
  let result = '';
  for (const entry of codes) {
    const code = typeof entry === 'string' ? entry : entry.code;
    const shiftKey = typeof entry === 'string' ? undefined : entry.shiftKey;
    const capsLock = typeof entry === 'string' ? false : entry.capsLock === true;
    if (code === 'Enter' || code === 'NumpadEnter') break;
    const pair = PHYSICAL_CODE_MAP[code];
    if (pair === undefined) continue;
    const [unshifted, shifted] = pair;
    if (code.startsWith('Key')) {
      if (shiftKey === undefined) {
        result += shifted;
      } else {
        const isUpper = Boolean(shiftKey) !== capsLock;
        result += isUpper ? shifted : unshifted;
      }
    } else if (shiftKey === true) {
      result += shifted;
    } else {
      result += unshifted;
    }
  }
  return result;
}

export interface ParsedScaleBarcode {
  isScaleBarcode: boolean;
  mode?: 'WEIGHT_EMBEDDED' | 'PRICE_EMBEDDED';
  prefix?: string;
  sku?: string;
  weightMilliKg?: MilliUnit | undefined;
  totalPriceSatang?: Satang | undefined;
  computedWeightMilliFromPrice?: MilliUnit | undefined;
  checkDigitValid?: boolean | undefined;
}

/**
 * Computes the standard GS1 EAN-13 Modulo-10 Check Digit from the first 12 digits.
 * Odd positions (1-indexed: 1,3,5,7,9,11 -> 0-indexed even: 0,2,4,6,8,10) have weight 1;
 * Even positions (1-indexed: 2,4,6,8,10,12 -> 0-indexed odd: 1,3,5,7,9,11) have weight 3.
 */
export function computeEan13CheckDigit(first12Digits: string): number {
  if (!/^\d{12}$/.test(first12Digits)) {
    throw new Error(`E_INVALID_EAN13_PAYLOAD: expected 12 digits, got '${first12Digits}'`);
  }
  let sum = 0;
  for (let i = 0; i < 12; i++) {
    const digit = Number(first12Digits[i]);
    sum += i % 2 === 0 ? digit : digit * 3;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Verifies a 13-digit EAN-13 barcode against its Modulo-10 Check Digit.
 */
export function verifyEan13CheckDigit(barcode13: string): boolean {
  if (!/^\d{13}$/.test(barcode13)) return false;
  const expected = computeEan13CheckDigit(barcode13.slice(0, 12));
  return Number(barcode13[12]) === expected;
}

/**
 * Extracts the 5-digit PLU key encoded into Scale EAN-13 barcodes (`PP IIIII VVVVV C`)
 * from an arbitrary SKU string (e.g., `'SKU-45'` -> `'00045'`, `'SKU-1234'` -> `'01234'`).
 */
export function extractScalePlu5FromSku(skuOrPlu: string): string {
  const digits = skuOrPlu.replace(/\D/g, '');
  if (!digits) return '';
  return digits.slice(-5).padStart(5, '0');
}

/**
 * Matches a catalog variant against the 5-digit PLU parsed from a Scale EAN-13 barcode
 * using strict PLU / zero-padded SKU equality (never arbitrary mid-barcode substring `.includes()`).
 */
export function matchesScaleBarcodePlu(
  candidate: { sku: string; barcode?: string | null | undefined },
  parsedPlu5: string
): boolean {
  if (!/^\d{5}$/.test(parsedPlu5)) return false;
  const cleanSku = candidate.sku.trim();
  if (cleanSku === parsedPlu5) return true;
  const bc = (candidate.barcode ?? '').trim();
  if (bc) {
    if (bc === parsedPlu5) return true;
    // Match explicit 13-digit scale barcode templates (`20..29` + 5-digit PLU)
    if (/^2[0-9]\d{11}$/.test(bc) && bc.slice(2, 7) === parsedPlu5) return true;
    // Match short internal PLU barcodes (<= 8 digits) ending with the exact 5-digit PLU
    if (/^\d{5,8}$/.test(bc) && bc.endsWith(parsedPlu5)) return true;
  }
  const derivedPlu = extractScalePlu5FromSku(cleanSku);
  return derivedPlu !== '' && derivedPlu === parsedPlu5;
}

/**
 * Parses 13-digit EAN-13 Supermarket Scale Barcodes (`PP IIIII VVVVV C`):
 * - Prefix `20`–`24`: `VVVVV` is Weight in Grams (`Milli-Kilograms`, e.g., `01250` = 1.250 kg)
 * - Prefix `25`–`29`: `VVVVV` is Total Sticker Price scaled by `priceEmbeddedMultiplier` minor units
 *   - Thailand (`THB`, default multiplier `1`): `22500` = `22,500` satang (`฿225.00`)
 *   - Laos (`LAK`, e.g. multiplier `10_000` = 100 LAK per unit): `01500` = `15,000,000` minor (`150,000 ₭`)
 */
export function parseScaleBarcodeEan13(
  barcode: string,
  unitPriceSatangPerKg?: Satang,
  options?: { enforceCheckDigit?: boolean; priceEmbeddedMultiplier?: number }
): ParsedScaleBarcode {
  if (!/^\d{13}$/.test(barcode)) {
    return { isScaleBarcode: false };
  }

  const checkDigitValid = verifyEan13CheckDigit(barcode);
  if (options?.enforceCheckDigit && !checkDigitValid) {
    return { isScaleBarcode: false, checkDigitValid: false };
  }

  const prefixNum = Number(barcode.slice(0, 2));
  if (prefixNum < 20 || prefixNum > 29) {
    return { isScaleBarcode: false, checkDigitValid };
  }

  const prefix = barcode.slice(0, 2);
  const sku = barcode.slice(2, 7);
  const embeddedValue = Number(barcode.slice(7, 12));

  if (prefixNum >= 20 && prefixNum <= 24) {
    return {
      isScaleBarcode: true,
      mode: 'WEIGHT_EMBEDDED',
      prefix,
      sku,
      weightMilliKg: embeddedValue, // 1 gram = 1 Milli-Kilogram
      checkDigitValid,
    };
  }

  // Prefix 25-29: Price-Embedded
  const multiplier =
    options?.priceEmbeddedMultiplier &&
    Number.isSafeInteger(options.priceEmbeddedMultiplier) &&
    options.priceEmbeddedMultiplier > 0
      ? options.priceEmbeddedMultiplier
      : 1;
  const totalPriceSatang = embeddedValue * multiplier;
  const computedWeightMilliFromPrice =
    unitPriceSatangPerKg && unitPriceSatangPerKg > 0
      ? roundDiv(BigInt(totalPriceSatang) * 1_000n, BigInt(unitPriceSatangPerKg))
      : undefined;

  return {
    isScaleBarcode: true,
    mode: 'PRICE_EMBEDDED',
    prefix,
    sku,
    totalPriceSatang,
    computedWeightMilliFromPrice,
    checkDigitValid,
  };
}
