/**
 * RUBE-STOCK-POS v3.1 Type-Safe IPC Commands & Domain DTOs
 */

import type { CheckoutConstructionMetaInput } from './construction.ts';
import {
  type BasisPoints,
  type MicroBaht,
  type MilliUnit,
  type Satang,
  type TaxMode,
  SCALE_BASIS_POINTS,
  SCALE_MILLI,
  roundDivBigInt,
  toSafeFixedPointNumber,
} from './fixed-point.ts';

export type BusinessProfile = 'RETAIL' | 'HOSPITALITY' | 'HYBRID' | 'CONSTRUCTION';
export type UserRole = 'OWNER' | 'MANAGER' | 'CASHIER' | 'WAREHOUSE' | 'KITCHEN';
export type TerminalRole = 'LEADER' | 'FOLLOWER_POS' | 'FOLLOWER_KDS';

export type ComponentRole =
  | 'STANDARD'
  | 'SWEETENER'
  | 'MILK_BASE'
  | 'COFFEE_SHOT'
  | 'TEA_BASE'
  | 'TOPPING'
  | 'PACKAGING';

export type ModifierMode = 'FIXED_QTY_DELTA' | 'ROLE_SCALE_BPS';

export type GuestMenuBadgeId =
  | 'SIGNATURE'
  | 'CHEF_PICK'
  | 'SPICY'
  | 'VEGETARIAN'
  | 'VEGAN'
  | 'GLUTEN_FREE';

export interface ItemVariantDto {
  id: string;
  itemId: string;
  itemName: string;
  variantName: string;
  sku: string;
  barcode: string | null;
  unitName: string;
  priceSatang: Satang;
  averageCostMicroBaht: MicroBaht;
  inStockMilli: MilliUnit;
  isComposite: boolean;
  useProduction: boolean;
  isWeightedScale: boolean;
  trackStock?: boolean | undefined;
  modifierGroupIds?: string[] | undefined;
  menuDescription?: string | undefined;
  menuBadges?: GuestMenuBadgeId[] | undefined;
}

export interface BomEdgeDto {
  compositeVariantId: string;
  componentVariantId: string;
  componentRole: ComponentRole;
  quantityMilli: MilliUnit;
  wastageBasisPoints: BasisPoints;
}

export interface ModifierDto {
  id: string;
  modifierGroupId: string;
  name: string;
  priceDeltaSatang: Satang;
  modifierMode: ModifierMode;
  componentVariantId: string | null;
  quantityDeltaMilli: MilliUnit;
  targetComponentRole: ComponentRole | null;
  scaleBasisPoints: BasisPoints;
}

export interface PosShiftDto {
  id: string;
  shiftNumber: string;
  outletId: string;
  terminalId: string;
  openedBy: string;
  status: 'OPEN' | 'CLOSED';
  openingCashSatang: Satang;
  expectedCashSatang: Satang;
  countedCashSatang: Satang | null;
  cashVarianceSatang: Satang | null;
  openedAt: string;
}

export interface SplitPaymentLegInput {
  paymentMethod: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'VOUCHER';
  amountSatang: Satang;
  cashTenderedSatang?: Satang | undefined;
  slipTransRefRaw?: string | undefined;
  slipSenderBankCode?: string | undefined;
}

export interface CheckoutOrderRequest {
  idempotencyKey: string;
  outletId: string;
  terminalId: string;
  shiftId: string;
  cashierId: string;
  orderType: 'RETAIL' | 'DINE_IN' | 'TAKEAWAY' | 'DELIVERY';
  tableOrQueueNo?: string | undefined;
  taxMode: TaxMode;
  discountSatang: Satang;
  paymentMethod: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'VOUCHER';
  cashTenderedSatang?: Satang | undefined;
  foreignTenderCurrency?: 'THB' | 'USD' | undefined;
  foreignTenderAmountSatang?: Satang | undefined;
  slipTransRefRaw?: string | undefined;
  slipSenderBankCode?: string | undefined;
  splitPayments?: ReadonlyArray<SplitPaymentLegInput> | undefined;
  /**
   * When true, skips creating new `kitchen_orders` rows at checkout because items
   * were already dispatched to KDS when a QR Table Order was accepted.
   */
  skipKdsEnqueue?: boolean | undefined;
  /**
   * Optional ID of a server-held bill being settled atomically at checkout.
   * When provided, checkout verifies committed lines were not removed/shrunk and removes the held bill upon commit.
   */
  heldBillId?: string | undefined;
  /**
   * Optional expected version of `heldBillId` so late QR additions trigger a clean HTTP 409 refresh prompt before payment.
   */
  expectedHeldBillVersion?: number | undefined;
  /**
   * Active claim token required when settling a held bill that is currently claimed by a terminal.
   */
  heldBillClaimToken?: string | undefined;
  /**
   * When true (e.g. CASHIER without Manager Override), strictly enforces SQLite catalog unit prices
   * and restricts `overrideLineTotalSatang` to weighted-scale items only.
   */
  enforceCatalogPricing?: boolean | undefined;
  /**
   * When true (e.g. CASHIER without Manager Override), caps normal bill discount at 10%
   * and forbids adding/increasing discounts on kitchen-dispatched held bills without Manager PIN.
   */
  enforceCashierDiscountPolicy?: boolean | undefined;
  /**
   * Optional Manager/Owner user ID who approved an override (high discount / price override).
   */
  authorizedByManagerId?: string | undefined;
  /**
   * Optional Construction Materials B2B/Site/AR/Delivery metadata (`CONSTRUCTION` mode).
   */
  constructionMeta?: CheckoutConstructionMetaInput | undefined;
  lines: ReadonlyArray<{
    variantId: string;
    quantityMilli: MilliUnit;
    unitPriceSatang: Satang;
    overrideLineTotalSatang?: Satang | undefined;
    selectedModifierIds: readonly string[];
    skipKds?: boolean | undefined;
    notes?: string | undefined;
    uomPackId?: string | null | undefined;
    soldQtyMilli?: MilliUnit | undefined;
    soldUnitPriceSatang?: Satang | undefined;
    cutInstructions?: string | undefined;
    cuttingFeeSatang?: Satang | undefined;
    serialOrLotTag?: string | undefined;
    warrantyUntilIso?: string | undefined;
    tintFormulaCode?: string | undefined;
  }>;
}

export interface HeldBillCartLineDto {
  cartKey: string;
  variantId: string;
  itemName: string;
  variantName: string;
  sku: string;
  unitName: string;
  quantityMilli: MilliUnit;
  unitPriceSatang: Satang;
  overrideLineTotalSatang?: Satang | undefined;
  selectedModifierIds: string[];
  isWeightedScale: boolean;
  scaleBadgeText?: string | undefined;
  kdsDispatched?: boolean | undefined;
  guestNote?: string | undefined;
  heldLineLocked?: boolean | undefined;
  lockedMinQtyMilli?: MilliUnit | undefined;
  heldBillOriginId?: string | undefined;
  uomPackId?: string | null | undefined;
  soldUomName?: string | undefined;
  soldQtyMilli?: MilliUnit | undefined;
  soldUnitPriceSatang?: Satang | undefined;
  conversionFactorMilli?: MilliUnit | undefined;
  cutInstructions?: string | undefined;
  cuttingFeeSatang?: Satang | undefined;
  serialOrLotTag?: string | undefined;
  warrantyUntilIso?: string | undefined;
  tintFormulaCode?: string | undefined;
}

export interface HeldBillRecordDto {
  id: string;
  outletId: string;
  referenceLabel: string;
  orderType: CheckoutOrderRequest['orderType'];
  taxMode: TaxMode;
  discountMode?: 'BAHT' | 'PERCENT' | undefined;
  discountInput?: string | undefined;
  cart: HeldBillCartLineDto[];
  totalSatang: Satang;
  heldByName: string;
  heldAtIso: string;
  version?: number | undefined;
  activeClaimToken?: string | undefined;
  activeClaimedByUserId?: string | undefined;
  activeClaimedByName?: string | undefined;
  activeClaimedAtIso?: string | undefined;
  linkedGuestOrderIds?: string[] | undefined;
  linkedKdsSalesOrderIds?: string[] | undefined;
}

/**
 * Section 5.2.1: Directed Acyclic Graph (DAG) Cycle Detection using DFS
 */
export function validateBomDagAcyclic(edges: readonly BomEdgeDto[]): {
  valid: boolean;
  cyclePath?: string[];
} {
  const adj = new Map<string, string[]>();
  for (const edge of edges) {
    if (edge.compositeVariantId === edge.componentVariantId) {
      return { valid: false, cyclePath: [edge.compositeVariantId, edge.componentVariantId] };
    }
    const list = adj.get(edge.compositeVariantId) ?? [];
    list.push(edge.componentVariantId);
    adj.set(edge.compositeVariantId, list);
  }

  const state = new Map<string, number>();
  const path: string[] = [];

  function dfs(node: string): string[] | null {
    state.set(node, 1);
    path.push(node);

    for (const neighbor of adj.get(node) ?? []) {
      const neighborState = state.get(neighbor) ?? 0;
      if (neighborState === 1) {
        const cycleStartIdx = path.indexOf(neighbor);
        return [...path.slice(cycleStartIdx), neighbor];
      }
      if (neighborState === 0) {
        const found = dfs(neighbor);
        if (found) return found;
      }
    }

    path.pop();
    state.set(node, 2);
    return null;
  }

  for (const node of adj.keys()) {
    if ((state.get(node) ?? 0) === 0) {
      const cycle = dfs(node);
      if (cycle) {
        return { valid: false, cyclePath: cycle };
      }
    }
  }

  return { valid: true };
}

/**
 * Section 5.2.2 & 5.2.3: Multi-Level BOM Deduction with Pre-Built Stopping Rule (`useProduction = true`)
 * and Role-Based Modifiers (`ROLE_SCALE_BPS` & `FIXED_QTY_DELTA`).
 */
export interface StockDeductionEntry {
  variantId: string;
  transactionType: 'SALE_DIRECT' | 'SALE_BOM' | 'SALE_MODIFIER';
  quantityChangeMilli: MilliUnit;
  unitCostMicroBaht: MicroBaht;
  lineCogsMicroBaht: MicroBaht;
}

export function calculateOrderLineDeductions(
  soldVariant: ItemVariantDto,
  soldQtyMilli: MilliUnit,
  selectedModifiers: readonly ModifierDto[],
  variantCatalog: ReadonlyMap<string, ItemVariantDto>,
  bomEdges: readonly BomEdgeDto[]
): StockDeductionEntry[] {
  if (soldQtyMilli <= 0) {
    throw new RangeError('soldQtyMilli must be > 0');
  }

  const deductions: StockDeductionEntry[] = [];
  const deductedQtyByVariant = new Map<string, bigint>();
  const qSold = BigInt(soldQtyMilli);

  const roleScaleMap = new Map<ComponentRole, bigint>();
  for (const mod of selectedModifiers) {
    if (mod.modifierMode === 'ROLE_SCALE_BPS' && mod.targetComponentRole) {
      const prev = roleScaleMap.get(mod.targetComponentRole) ?? 0n;
      roleScaleMap.set(mod.targetComponentRole, prev + BigInt(mod.scaleBasisPoints));
    }
  }

  const rootHasBomEdges = bomEdges.some((e) => e.compositeVariantId === soldVariant.id);

  if (!soldVariant.isComposite || soldVariant.useProduction || !rootHasBomEdges) {
    const cogs = roundDivBigInt(qSold * BigInt(soldVariant.averageCostMicroBaht), SCALE_MILLI);
    deductions.push({
      variantId: soldVariant.id,
      transactionType: 'SALE_DIRECT',
      quantityChangeMilli: -soldQtyMilli,
      unitCostMicroBaht: soldVariant.averageCostMicroBaht,
      lineCogsMicroBaht: toSafeFixedPointNumber(cogs, 'calculateOrderLineDeductions direct cogs'),
    });
    deductedQtyByVariant.set(
      soldVariant.id,
      (deductedQtyByVariant.get(soldVariant.id) ?? 0n) + qSold
    );
  } else {
    // Accumulate total leaf quantities first to avoid diamond DAG multi-path rounding drift
    const leafQtyByVariantId = new Map<string, bigint>();

    function expandBom(
      parentVariantId: string,
      parentMultiplierMilli: bigint,
      scaledRolesInAncestors: ReadonlySet<ComponentRole>
    ): void {
      const children = bomEdges.filter((e) => e.compositeVariantId === parentVariantId);
      for (const edge of children) {
        const childVariant = variantCatalog.get(edge.componentVariantId);
        if (!childVariant) {
          throw new Error(`Missing component variant ${edge.componentVariantId}`);
        }

        const alreadyScaledInAncestor =
          edge.componentRole !== 'STANDARD' && scaledRolesInAncestors.has(edge.componentRole);
        const roleScaleBps = alreadyScaledInAncestor
          ? 0n
          : (roleScaleMap.get(edge.componentRole) ?? 0n);
        const effectiveFactorBps = SCALE_BASIS_POINTS + roleScaleBps;
        const clampedFactorBps = effectiveFactorBps < 0n ? 0n : effectiveFactorBps;

        const scaledRecipeQtyMilli = roundDivBigInt(
          BigInt(edge.quantityMilli) * clampedFactorBps,
          SCALE_BASIS_POINTS
        );

        const cumulativeQtyMilli = roundDivBigInt(
          parentMultiplierMilli *
          scaledRecipeQtyMilli *
          (SCALE_BASIS_POINTS + BigInt(edge.wastageBasisPoints)),
          SCALE_MILLI * SCALE_BASIS_POINTS
        );

        const childHasEdges =
          childVariant.isComposite &&
          !childVariant.useProduction &&
          bomEdges.some((e) => e.compositeVariantId === childVariant.id);

        if (childHasEdges) {
          const nextScaledRoles = new Set(scaledRolesInAncestors);
          if (edge.componentRole !== 'STANDARD' && roleScaleMap.has(edge.componentRole)) {
            nextScaledRoles.add(edge.componentRole);
          }
          expandBom(childVariant.id, cumulativeQtyMilli, nextScaledRoles);
        } else if (cumulativeQtyMilli > 0n) {
          // BUG-15: Empty nested composite sub-recipe without BOM edges falls back to deducting itself as leaf
          const prev = leafQtyByVariantId.get(childVariant.id) ?? 0n;
          leafQtyByVariantId.set(childVariant.id, prev + cumulativeQtyMilli);
        }
      }
    }

    expandBom(soldVariant.id, qSold, new Set());

    for (const [variantId, totalQtyMilli] of leafQtyByVariantId.entries()) {
      const leafVariant = variantCatalog.get(variantId)!;
      const cogs = roundDivBigInt(
        totalQtyMilli * BigInt(leafVariant.averageCostMicroBaht),
        SCALE_MILLI
      );
      deductions.push({
        variantId,
        transactionType: 'SALE_BOM',
        quantityChangeMilli: -toSafeFixedPointNumber(
          totalQtyMilli,
          'calculateOrderLineDeductions bom qty'
        ),
        unitCostMicroBaht: leafVariant.averageCostMicroBaht,
        lineCogsMicroBaht: toSafeFixedPointNumber(cogs, 'calculateOrderLineDeductions bom cogs'),
      });
      deductedQtyByVariant.set(
        variantId,
        (deductedQtyByVariant.get(variantId) ?? 0n) + totalQtyMilli
      );
    }
  }

  for (const mod of selectedModifiers) {
    if (
      mod.modifierMode === 'FIXED_QTY_DELTA' &&
      mod.componentVariantId &&
      mod.quantityDeltaMilli !== 0
    ) {
      const modVariant = variantCatalog.get(mod.componentVariantId);
      if (!modVariant) {
        throw new Error(`Missing component variant ${mod.componentVariantId}`);
      }
      const rawDeltaMilli = roundDivBigInt(qSold * BigInt(mod.quantityDeltaMilli), SCALE_MILLI);
      if (rawDeltaMilli === 0n) continue;

      let effectiveDeltaMilli = rawDeltaMilli;
      if (rawDeltaMilli < 0n) {
        // BUG-14: Negative FIXED_QTY_DELTA cannot conjure stock out of thin air — clamp to deducted BOM/line qty
        const alreadyDeducted = deductedQtyByVariant.get(modVariant.id) ?? 0n;
        const requestedRemoval = -rawDeltaMilli;
        const clampedRemoval =
          requestedRemoval > alreadyDeducted ? alreadyDeducted : requestedRemoval;
        if (clampedRemoval === 0n) continue;
        deductedQtyByVariant.set(modVariant.id, alreadyDeducted - clampedRemoval);
        effectiveDeltaMilli = -clampedRemoval;
      } else {
        deductedQtyByVariant.set(
          modVariant.id,
          (deductedQtyByVariant.get(modVariant.id) ?? 0n) + rawDeltaMilli
        );
      }

      // Preserve sign on COGS: positive deltaMilli adds COGS; negative deltaMilli (ingredient removal) reduces COGS
      const signedCogs = roundDivBigInt(
        effectiveDeltaMilli * BigInt(modVariant.averageCostMicroBaht),
        SCALE_MILLI
      );
      deductions.push({
        variantId: modVariant.id,
        transactionType: 'SALE_MODIFIER',
        quantityChangeMilli: -toSafeFixedPointNumber(
          effectiveDeltaMilli,
          'calculateOrderLineDeductions modifier qty'
        ),
        unitCostMicroBaht: modVariant.averageCostMicroBaht,
        lineCogsMicroBaht: toSafeFixedPointNumber(
          signedCogs,
          'calculateOrderLineDeductions modifier cogs'
        ),
      });
    }
  }

  return deductions;
}

