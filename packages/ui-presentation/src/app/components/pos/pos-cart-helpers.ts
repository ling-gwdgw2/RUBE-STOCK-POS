/**
 * RUBE-STOCK-POS v3.1 Pure POS Cart, Held-Bill & Slip Input Snapshot Helpers
 * Extracted from PosRegisterWorkspace.tsx (Stage R4).
 */

import { convertSoldPackToBaseMilli } from '../../../../../shared-contracts/src/construction.ts';
import { SCALE_MILLI } from '../../../../../shared-contracts/src/fixed-point.ts';
import type { HeldBillCartLineDto } from '../../../../../shared-contracts/src/ipc-commands.ts';
import { computeCrc16CcittHex } from '../../../../../shared-contracts/src/lao-payment.ts';
import type { CartItem } from '../../types.ts';

export const HELD_BILLS_LEGACY_STORAGE_KEY = 'rube_pos_v3_held_bills';
export const MULTIPLIER_PRESETS = [1, 2, 6, 12] as const;

function buildSampleBotMiniQr(bankCode: string, transRef: string): string {
  const outerLen = String(21 + transRef.length).padStart(2, '0');
  const refLen = String(transRef.length).padStart(2, '0');
  const body = `00${outerLen}00060000010103${bankCode}02${refLen}${transRef}5102TH9104`;
  return `${body}${computeCrc16CcittHex(body)}`;
}

export const SLIP_PRESETS_RAW: ReadonlyArray<{ id: string; raw: string }> = [
  {
    id: 'KBANK',
    raw: buildSampleBotMiniQr('004', 'KBANK202611259001001'),
  },
  {
    id: 'SCB',
    raw: buildSampleBotMiniQr('014', 'SCB20261125998877001'),
  },
  {
    id: 'FAKE',
    raw: '8851952350161',
  },
];

export function getSlipPresetLabel(
  id: string,
  pickFn: (th: string, lo: string, en: string) => string
): string {
  if (id === 'KBANK') {
    return pickFn(
      'สลิปธนาคารกสิกรไทย (KBANK)',
      'ສະລິບທະນາຄານກະສິກອນໄທ (KBANK)',
      'KBANK Slip Preset (Valid TLV)'
    );
  }
  if (id === 'SCB') {
    return pickFn(
      'สลิปธนาคารไทยพาณิชย์ (SCB)',
      'ສະລິບທະນາຄານໄທພານິດ (SCB)',
      'SCB Slip Preset (Valid TLV)'
    );
  }
  return pickFn(
    'บาร์โค้ดสินค้าปลอมเป็นสลิป',
    'ບາໂຄດສິນຄ້າປອມເປັນສະລິບ',
    'Fake Product Barcode (TLV Block Test)'
  );
}

export interface PreBurstSlipSnapshot {
  el: HTMLInputElement | null;
  value: string;
  selectionStart: number | null;
  selectionEnd: number | null;
}

export function captureSlipInputSnapshot(
  el: Element | null,
  fallbackValue: string
): PreBurstSlipSnapshot {
  if (el instanceof HTMLInputElement && el.dataset.scannerSlipAllow === 'true') {
    return {
      el,
      value: el.value,
      selectionStart: el.selectionStart,
      selectionEnd: el.selectionEnd,
    };
  }
  return {
    el: null,
    value: fallbackValue,
    selectionStart: null,
    selectionEnd: null,
  };
}

export function restoreSlipInputSnapshotDom(snap: PreBurstSlipSnapshot): void {
  const { el, value, selectionStart, selectionEnd } = snap;
  if (!el || !document.contains(el)) return;
  el.value = value;
  if (selectionStart !== null && selectionEnd !== null) {
    try {
      el.setSelectionRange(selectionStart, selectionEnd);
    } catch {
      // ignore selection errors
    }
    window.setTimeout(() => {
      if (
        document.contains(el) &&
        document.activeElement === el &&
        el.value === value
      ) {
        try {
          el.setSelectionRange(selectionStart, selectionEnd);
        } catch {
          // ignore
        }
      }
    }, 0);
  }
}

export function getCartLineDisplayQtyMilli(line: CartItem): number {
  return line.uomPackId ? (line.soldQtyMilli ?? Number(SCALE_MILLI)) : line.quantityMilli;
}

export function withManualCartLineQty(line: CartItem, nextDisplayOrBaseQtyMilli: number): CartItem {
  const { overrideLineTotalSatang: _omitOv, scaleBadgeText: _omitSb, ...rest } = line;
  if (line.uomPackId) {
    const factor = line.conversionFactorMilli && line.conversionFactorMilli > 0
      ? line.conversionFactorMilli
      : Number(SCALE_MILLI);
    return {
      ...rest,
      soldQtyMilli: nextDisplayOrBaseQtyMilli,
      quantityMilli:
        nextDisplayOrBaseQtyMilli > 0
          ? convertSoldPackToBaseMilli(nextDisplayOrBaseQtyMilli, factor)
          : 0,
    };
  }
  return {
    ...rest,
    quantityMilli: nextDisplayOrBaseQtyMilli,
    ...(rest.soldQtyMilli !== undefined ? { soldQtyMilli: nextDisplayOrBaseQtyMilli } : {}),
  };
}

export function toPersistedHeldBillCart(lines: ReadonlyArray<CartItem>): HeldBillCartLineDto[] {
  return lines.map(({ unavailableReason: _omitUnavailable, ...rest }) => rest);
}

export function mergeReconciledCartWithLocalAdditions(
  reconciledCart: CartItem[],
  currentCart: CartItem[]
): CartItem[] {
  const extraQtyByCartKey = new Map<string, number>();
  for (const c of currentCart) {
    if (
      (c.heldLineLocked || c.kdsDispatched) &&
      c.lockedMinQtyMilli &&
      c.quantityMilli > c.lockedMinQtyMilli
    ) {
      extraQtyByCartKey.set(
        c.cartKey,
        (extraQtyByCartKey.get(c.cartKey) ?? 0) + (c.quantityMilli - c.lockedMinQtyMilli)
      );
    }
  }
  const merged = reconciledCart.map((r) => {
    const extra = extraQtyByCartKey.get(r.cartKey);
    return extra ? { ...r, quantityMilli: r.quantityMilli + extra } : r;
  });
  const unlockedAdditions = currentCart.filter(
    (c) => !c.heldLineLocked && !c.kdsDispatched && !merged.some((r) => r.cartKey === c.cartKey)
  );
  return [...merged, ...unlockedAdditions];
}

export function applyManualQtyToCartLines(
  prev: CartItem[],
  line: CartItem,
  nextQuantityMilli: number,
  getMinLocked: (item: CartItem) => number
): CartItem[] {
  if (nextQuantityMilli <= 0) {
    return prev.filter((c) => c.cartKey !== line.cartKey);
  }
  if (
    line.overrideLineTotalSatang !== undefined &&
    getMinLocked(line) > 0 &&
    nextQuantityMilli > line.quantityMilli
  ) {
    const deltaQtyMilli = nextQuantityMilli - line.quantityMilli;
    const sortedMods = [...line.selectedModifierIds].sort();
    const baseKey = `${line.variantId}::${sortedMods.join(',')}`;
    const manualKey = baseKey === line.cartKey ? `${baseKey}::manual` : baseKey;
    const existingManualIdx = prev.findIndex(
      (c) =>
        c.cartKey === manualKey &&
        !c.heldLineLocked &&
        !c.kdsDispatched &&
        c.overrideLineTotalSatang === undefined
    );
    if (existingManualIdx >= 0) {
      return prev.map((c, idx) =>
        idx === existingManualIdx
          ? { ...c, quantityMilli: c.quantityMilli + deltaQtyMilli }
          : c
      );
    }
    return [
      ...prev,
      {
        cartKey: manualKey,
        variantId: line.variantId,
        itemName: line.itemName,
        variantName: line.variantName,
        sku: line.sku,
        unitName: line.unitName,
        quantityMilli: deltaQtyMilli,
        unitPriceSatang: line.unitPriceSatang,
        selectedModifierIds: sortedMods,
        isWeightedScale: line.isWeightedScale,
      },
    ];
  }
  return prev.map((c) => (c.cartKey === line.cartKey ? withManualCartLineQty(c, nextQuantityMilli) : c));
}

/**
 * Editorial edge-to-edge top artwork for `card-photo` (google.design.md lines 24 & 378):
 * Chrome stays strictly monochrome (#ffffff / #202124 / #dadce0) + singular #1a73e8;
 * the edge-to-edge top band carries the editorial visual composition with zero inset.
 */
