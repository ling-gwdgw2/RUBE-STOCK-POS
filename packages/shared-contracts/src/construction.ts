/**
 * RUBE-STOCK-POS v3.2 Construction Materials Mode (`CONSTRUCTION`) Shared Contracts & Fixed-Point Math
 *
 * Pure integer (`BigInt`) financial, Multi-UOM, tiered/floor pricing, estimator, payload weight,
 * delivery VAT, AR multi-invoice settlement, and prorated partial-return calculations.
 * Zero `parseFloat` — 100% deterministic `BigInt` (`roundDivBigInt`) math.
 */

import {
  type CashRoundingStepMajor,
  type CurrencyCode,
  computeOrderFinancialTotals,
  roundMinorToCurrencyUnit,
} from './currency.ts';
import {
  type BasisPoints,
  type MicroBaht,
  type MilliUnit,
  type Satang,
  type TaxMode,
  SCALE_BASIS_POINTS,
  SCALE_MILLI,
  SATANG_TO_MICRO_BAHT,
  assertNonNegativeSafeInt,
  assertPositiveSafeInt,
  roundDivBigInt,
  toSafeFixedPointNumber,
} from './fixed-point.ts';

export type CustomerPriceTier = 'RETAIL' | 'CONTRACTOR' | 'WHOLESALE';

export type YardStationCode =
  | 'NONE'
  | 'CEMENT_SAND'
  | 'STEEL_PIPE'
  | 'PAINT_HARDWARE'
  | 'TIMBER_ROOF';

export type ConstructionDocumentType = 'ABB_RECEIPT' | 'FULL_TAX_INVOICE';

export type ConstructionPaymentTermsMode = 'IMMEDIATE' | 'DEPOSIT' | 'CREDIT_AR';

export type ReturnItemCondition = 'RESELLABLE' | 'DAMAGED';

export type ConstructionA4FormKind = 'QT' | 'INV' | 'DN' | 'BL' | 'AR_RCP' | 'CN';

export interface VariantConstructionSpecDto {
  variantId: string;
  brand: string;
  specSummary: string;
  dimensionText: string;
  yardStation: YardStationCode;
  binLocation: string;
  weightGramsPerBaseUnit: number;
  coverageMilliPerUnit: MilliUnit;
  allowCutToLength: boolean;
  cuttingFeePerCutSatang: Satang;
  requireSerialOrLot: boolean;
  defaultWarrantyDays: number;
  minMarginBps: BasisPoints;
  blockBelowCost: boolean;
  updatedAt?: string | undefined;
}

export interface VariantUomPackDto {
  id: string;
  variantId: string;
  uomName: string;
  conversionFactorMilli: MilliUnit;
  barcode: string | null;
  retailPriceSatang: Satang;
  contractorPriceSatang: Satang | null;
  wholesalePriceSatang: Satang | null;
  canSell: boolean;
  canPurchase: boolean;
  isDefaultSell: boolean;
  isDefaultPurchase: boolean;
  sortOrder: number;
  active: boolean;
}

export interface VariantPriceTierDto {
  id: string;
  variantId: string;
  uomPackId: string | null;
  priceTier: CustomerPriceTier;
  minQtyMilli: MilliUnit;
  unitPriceSatang: Satang;
  active: boolean;
}

export interface BulkPriceUpdateInput {
  outletId?: string | undefined;
  categoryId?: string | undefined;
  brand?: string | undefined;
  mode: 'DELTA_SATANG' | 'PERCENT_BPS';
  deltaValue: number; // Satang delta or signed BasisPoints (e.g. +500 = +5.00%)
  applyToTiers?: ReadonlyArray<CustomerPriceTier> | undefined;
  roundToNearestSatang?: number | undefined; // e.g. 100 = round to whole THB, 50000 = 500 LAK
  dryRun?: boolean | undefined;
  performedByUserId?: string | undefined;
}

export interface BulkPriceUpdateLineDto {
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  oldRetailSatang: Satang;
  newRetailSatang: Satang;
  updatedPacksCount: number;
  updatedTierRulesCount: number;
}

export interface BulkPriceUpdateResultDto {
  dryRun: boolean;
  updatedVariantsCount: number;
  lines: BulkPriceUpdateLineDto[];
}

export interface CustomerDto {
  id: string;
  customerCode: string;
  name: string;
  contactPerson: string;
  phone: string;
  taxId: string;
  branchCode: string;
  billingAddress: string;
  defaultSiteAddress: string;
  priceTier: CustomerPriceTier;
  creditEnabled: boolean;
  creditLimitSatang: Satang;
  paymentTermDays: number;
  notes: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CustomerProjectDto {
  id: string;
  customerId: string;
  projectCode: string;
  projectName: string;
  siteAddress: string;
  siteContactName: string;
  siteContactPhone: string;
  projectBudgetSatang: Satang;
  active: boolean;
  createdAt: string;
}

export interface CustomerArSummaryDto {
  customer: CustomerDto;
  projects: CustomerProjectDto[];
  openInvoicesCount: number;
  overdueInvoicesCount: number;
  totalUnpaidBalanceSatang: Satang;
  overdueBalanceSatang: Satang;
  availableCreditSatang: Satang;
  isOverCreditLimit: boolean;
}

export interface QuotationItemInput {
  variantId: string;
  uomPackId?: string | null | undefined;
  soldUomName?: string | undefined;
  soldQtyMilli: MilliUnit;
  soldUnitPriceSatang?: Satang | undefined;
  cutInstructions?: string | undefined;
  cuttingFeeSatang?: Satang | undefined;
  notes?: string | undefined;
}

export interface QuotationItemDto {
  id: string;
  quotationId: string;
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  uomPackId: string | null;
  soldUomName: string;
  soldQtyMilli: MilliUnit;
  conversionFactorMilli: MilliUnit;
  baseQtyMilli: MilliUnit;
  soldUnitPriceSatang: Satang;
  cutInstructions: string;
  cuttingFeeSatang: Satang;
  lineTotalSatang: Satang;
  notes: string;
}

export interface QuotationDto {
  id: string;
  quoteNumber: string;
  outletId: string;
  customerId: string | null;
  projectId: string | null;
  customerNameSnapshot: string;
  projectNameSnapshot: string;
  siteAddress: string;
  priceTierApplied: CustomerPriceTier;
  taxMode: TaxMode;
  subtotalSatang: Satang;
  discountSatang: Satang;
  cuttingFeeTotalSatang: Satang;
  deliveryFeeSatang: Satang;
  deliveryFeeTaxable: boolean;
  taxSatang: Satang;
  totalSatang: Satang;
  estimatedWeightGrams: number;
  validUntilIso: string;
  status: 'DRAFT' | 'SENT' | 'CONVERTED' | 'EXPIRED' | 'CANCELLED';
  convertedSalesOrderId: string | null;
  notes: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  items: QuotationItemDto[];
}

export interface InitialDeliveryLineInput {
  lineIndex: number;
  deliveredSoldQtyMilli: MilliUnit;
}

export interface CheckoutConstructionMetaInput {
  customerId?: string | null | undefined;
  projectId?: string | null | undefined;
  customerNameOverride?: string | undefined;
  customerTaxIdOverride?: string | undefined;
  customerBranchCodeOverride?: string | undefined;
  customerAddressOverride?: string | undefined;
  requestedPriceTier?: CustomerPriceTier | undefined;
  deliveryFeeSatang?: Satang | undefined;
  deliveryFeeTaxable?: boolean | undefined;
  siteAddress?: string | undefined;
  truckDriverNote?: string | undefined;
  documentType?: ConstructionDocumentType | undefined;
  paymentTermsMode?: ConstructionPaymentTermsMode | undefined;
  /**
   * For `DEPOSIT` or `CREDIT_AR` mode: immediate amount collected right now via `paymentMethod`/`splitPayments`.
   * Remaining `(totalSatang - immediatePaidSatang)` is booked into `ar_invoices`.
   */
  immediatePaidSatang?: Satang | undefined;
  dueDateIso?: string | undefined;
  quotationId?: string | null | undefined;
  /**
   * Delivery dispatch mode at checkout:
   * - `'FULL_NOW'` (default): creates a delivered/dispatched `DN-` for 100% of items immediately
   * - `'HOLD_FOR_LATER'`: creates 0 `DN-` rows now (100% stays in pending customer pickup)
   * - `'PARTIAL_NOW'`: dispatches `initialDeliveryLines` now and leaves remainder pending
   */
  deliveryDispatchMode?: 'FULL_NOW' | 'HOLD_FOR_LATER' | 'PARTIAL_NOW' | undefined;
  initialDeliveryLines?: ReadonlyArray<InitialDeliveryLineInput> | undefined;
  enqueueYardPicking?: boolean | undefined;
}

export interface SalesOrderConstructionSummaryDto {
  salesOrderId: string;
  customerId: string | null;
  projectId: string | null;
  customerNameSnapshot: string;
  customerTaxIdSnapshot: string;
  customerBranchCodeSnapshot: string;
  customerAddressSnapshot: string;
  projectNameSnapshot: string;
  priceTierApplied: CustomerPriceTier;
  merchandiseSubtotalSatang: Satang;
  cuttingFeeTotalSatang: Satang;
  deliveryFeeSatang: Satang;
  deliveryFeeTaxable: boolean;
  totalWeightGrams: number;
  siteAddress: string;
  truckDriverNote: string;
  documentType: ConstructionDocumentType;
  fullTaxInvoiceNo: string | null;
  paymentTermsMode: ConstructionPaymentTermsMode;
  quotationId: string | null;
  creditWarningBypassed: boolean;
  arInvoiceId?: string | null | undefined;
  arInvoiceNumber?: string | null | undefined;
  arBalanceSatang?: Satang | undefined;
}

export interface DeliveryOrderItemDto {
  id: string;
  deliveryOrderId: string;
  salesOrderItemId: string;
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  soldUomName: string;
  deliveredSoldQtyMilli: MilliUnit;
  deliveredBaseQtyMilli: MilliUnit;
  cutInstructionsSnapshot: string;
  binLocationSnapshot: string;
}

export interface DeliveryOrderDto {
  id: string;
  deliveryNumber: string;
  salesOrderId: string;
  receiptNumber: string;
  outletId: string;
  customerId: string | null;
  customerName: string;
  projectId: string | null;
  projectName: string;
  tripSequence: number;
  siteAddress: string;
  driverOrPlate: string;
  receiverName: string;
  tripWeightGrams: number;
  status: 'PENDING_PICKING' | 'DISPATCHED' | 'DELIVERED' | 'CANCELLED';
  linkedYardTicketId: string | null;
  notes: string;
  createdBy: string;
  createdAt: string;
  deliveredAt: string | null;
  items: DeliveryOrderItemDto[];
}

export interface OrderLineRemainingDeliveryDto {
  salesOrderItemId: string;
  salesOrderId: string;
  receiptNumber: string;
  customerName: string;
  projectName: string;
  siteAddress: string;
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  soldUomName: string;
  conversionFactorMilli: MilliUnit;
  orderedSoldQtyMilli: MilliUnit;
  returnedSoldQtyMilli: MilliUnit;
  deliveredSoldQtyMilli: MilliUnit;
  remainingSoldQtyMilli: MilliUnit;
  remainingBaseQtyMilli: MilliUnit;
  cutInstructions: string;
  binLocation: string;
}

export interface VariantPendingCustomerPickupDto {
  variantId: string;
  pendingBaseQtyMilli: MilliUnit;
  ordersCount: number;
}

export interface ArInvoiceDto {
  id: string;
  salesOrderId: string;
  receiptNumber: string;
  fullTaxInvoiceNo: string | null;
  outletId: string;
  customerId: string;
  customerName: string;
  projectId: string | null;
  projectName: string;
  invoiceNumber: string;
  invoiceKind: 'DEPOSIT_BALANCE' | 'CREDIT_AR';
  billedSatang: Satang;
  paidSatang: Satang;
  whtSettledSatang: Satang;
  discountSettledSatang: Satang;
  creditNoteSatang: Satang;
  balanceSatang: Satang;
  /** Tax breakdown joined from the source sales order for exact pre-VAT WHT computation. */
  taxMode?: TaxMode | undefined;
  orderTotalSatang?: Satang | undefined;
  orderTaxSatang?: Satang | undefined;
  orderNetBeforeTaxSatang?: Satang | undefined;
  dueDateIso: string;
  isOverdue: boolean;
  daysPastDue: number;
  status: 'OPEN' | 'PARTIAL' | 'PAID' | 'VOIDED';
  createdAt: string;
  updatedAt: string;
}

export interface ArPaymentLegInput {
  paymentMethod: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'BANK_TRANSFER';
  amountSatang: Satang;
  slipTransRefRaw?: string | undefined;
}

export interface ArPaymentAllocationInput {
  arInvoiceId: string;
  allocatedSatang: Satang;
  whtShareSatang?: Satang | undefined;
  discountShareSatang?: Satang | undefined;
}

export interface ArPaymentDto {
  id: string;
  arReceiptNumber: string;
  entryKind: 'ORIGINAL' | 'REVERSAL';
  reversalOfPaymentId: string | null;
  isReversed: boolean;
  customerId: string;
  customerName: string;
  outletId: string;
  terminalId: string;
  shiftId: string;
  cashOrBankReceivedSatang: Satang;
  whtDeductedSatang: Satang;
  whtCertificateRef: string;
  settlementDiscountSatang: Satang;
  totalSettledSatang: Satang;
  notes: string;
  receivedBy: string;
  authorizedByManagerId: string | null;
  createdAt: string;
  legs: Array<{
    id: string;
    paymentMethod: 'CASH' | 'PROMPTPAY_QR' | 'CARD' | 'BANK_TRANSFER';
    amountSatang: Satang;
    linkedCashMovementId: string | null;
  }>;
  allocations: Array<{
    arInvoiceId: string;
    invoiceNumber: string;
    allocatedSatang: Satang;
    whtShareSatang: Satang;
    discountShareSatang: Satang;
  }>;
}

export interface ArBillingStatementDto {
  id: string;
  statementNumber: string;
  outletId: string;
  customerId: string;
  customerName: string;
  customerTaxId: string;
  customerAddress: string;
  projectId: string | null;
  projectName: string;
  issueDateIso: string;
  dueDateIso: string;
  totalBalanceSatang: Satang;
  status: 'ISSUED' | 'SETTLED' | 'CANCELLED';
  notes: string;
  createdBy: string;
  createdAt: string;
  items: Array<{
    arInvoiceId: string;
    invoiceNumber: string;
    salesOrderReceiptNo: string;
    dueDateIso: string;
    billedSatang: Satang;
    snapshotBalanceSatang: Satang;
    currentBalanceSatang: Satang;
  }>;
}

export interface ArAgingCustomerRowDto {
  customerId: string;
  customerCode: string;
  customerName: string;
  phone: string;
  creditLimitSatang: Satang;
  currentNotDueSatang: Satang;
  days1To30Satang: Satang;
  days31To60Satang: Satang;
  days61To90Satang: Satang;
  over90DaysSatang: Satang;
  totalBalanceSatang: Satang;
  openInvoicesCount: number;
}

export interface ArAgingReportDto {
  outletId: string;
  asOfLocalDate: string;
  totalCurrentNotDueSatang: Satang;
  totalDays1To30Satang: Satang;
  totalDays31To60Satang: Satang;
  totalDays61To90Satang: Satang;
  totalOver90DaysSatang: Satang;
  grandTotalBalanceSatang: Satang;
  rows: ArAgingCustomerRowDto[];
}

export interface SalesReturnItemInput {
  salesOrderItemId: string;
  returnedSoldQtyMilli: MilliUnit;
  returnCondition?: ReturnItemCondition | undefined;
}

export interface SalesReturnItemDto {
  id: string;
  salesReturnId: string;
  salesOrderItemId: string;
  variantId: string;
  sku: string;
  itemName: string;
  variantName: string;
  soldUomName: string;
  returnCondition: ReturnItemCondition;
  returnedSoldQtyMilli: MilliUnit;
  returnedBaseQtyMilli: MilliUnit;
  grossLineReturnSatang: Satang;
  proratedDiscountSatang: Satang;
  netRefundLineSatang: Satang;
  restoredCogsMicroBaht: MicroBaht;
}

export interface SalesReturnDto {
  id: string;
  creditNoteNumber: string;
  entryKind: 'ORIGINAL' | 'REVERSAL';
  reversalOfReturnId: string | null;
  isReversed: boolean;
  salesOrderId: string;
  originalReceiptNumber: string;
  originalTaxInvoiceNo: string | null;
  outletId: string;
  terminalId: string;
  shiftId: string;
  customerId: string | null;
  customerName: string;
  refundMethod: 'CASH' | 'BANK_TRANSFER' | 'AR_CREDIT_OFFSET';
  grossItemsReturnSatang: Satang;
  proratedBillDiscountSatang: Satang;
  restockingFeeSatang: Satang;
  subtotalRefundSatang: Satang;
  taxRefundSatang: Satang;
  totalRefundSatang: Satang;
  reason: string;
  linkedCashMovementId: string | null;
  authorizedByManagerId: string;
  performedBy: string;
  createdAt: string;
  items: SalesReturnItemDto[];
}

export interface MaterialEstimatorResultDto {
  areaSqmMilli: MilliUnit;
  wasteBps: BasisPoints;
  requiredAreaWithWasteMilli: MilliUnit;
  coverageMilliPerUnit: MilliUnit;
  recommendedUnitsCount: number;
  recommendedQtyMilli: MilliUnit;
  coveredAreaMilli: MilliUnit;
}

// ============================================================================
// Pure Fixed-Point (`BigInt`) Construction Math Primitives
// ============================================================================

/**
 * Converts a quantity in a sold/purchased UOM pack into base `MilliUnit`s:
 * `baseQtyMilli = roundDivBigInt(soldQtyMilli * conversionFactorMilli, 1000)`
 */
export function convertSoldPackToBaseMilli(
  soldQtyMilli: MilliUnit,
  conversionFactorMilli: MilliUnit
): MilliUnit {
  assertPositiveSafeInt(soldQtyMilli, 'soldQtyMilli');
  assertPositiveSafeInt(conversionFactorMilli, 'conversionFactorMilli');
  const res = toSafeFixedPointNumber(
    roundDivBigInt(BigInt(soldQtyMilli) * BigInt(conversionFactorMilli), SCALE_MILLI)
  );
  if (res <= 0) {
    throw new RangeError(
      `Converted base quantity must be > 0 (soldQtyMilli=${soldQtyMilli}, factor=${conversionFactorMilli})`
    );
  }
  return res;
}

/**
 * Converts a purchase pack unit cost (`MicroBaht` per pack) into base-unit cost (`MicroBaht` per 1 base unit):
 * `baseUnitCostMicro = roundDivBigInt(packUnitCostMicroBaht * 1000, conversionFactorMilli)`
 */
export function convertPackCostToBaseUnitMicro(
  packUnitCostMicroBaht: MicroBaht,
  conversionFactorMilli: MilliUnit
): MicroBaht {
  assertNonNegativeSafeInt(packUnitCostMicroBaht, 'packUnitCostMicroBaht');
  assertPositiveSafeInt(conversionFactorMilli, 'conversionFactorMilli');
  return toSafeFixedPointNumber(
    roundDivBigInt(BigInt(packUnitCostMicroBaht) * SCALE_MILLI, BigInt(conversionFactorMilli))
  );
}

/**
 * Converts a sold pack price (`Satang` per pack) into effective base-unit price in `MicroBaht`:
 * `effectiveBaseMicro = roundDivBigInt(soldUnitPriceSatang * 10_000 * 1_000, conversionFactorMilli)`
 */
export function computeEffectiveBasePriceMicroBaht(
  soldUnitPriceSatang: Satang,
  conversionFactorMilli: MilliUnit
): MicroBaht {
  assertNonNegativeSafeInt(soldUnitPriceSatang, 'soldUnitPriceSatang');
  assertPositiveSafeInt(conversionFactorMilli, 'conversionFactorMilli');
  return toSafeFixedPointNumber(
    roundDivBigInt(
      BigInt(soldUnitPriceSatang) * SATANG_TO_MICRO_BAHT * SCALE_MILLI,
      BigInt(conversionFactorMilli)
    )
  );
}

/**
 * Computes minimum required base-unit selling price (`MicroBaht`) from `MAC` + `minMarginBps`.
 */
export function computeMinRequiredBasePriceMicroBaht(
  macMicroBaht: MicroBaht,
  minMarginBps: BasisPoints
): MicroBaht {
  assertNonNegativeSafeInt(macMicroBaht, 'macMicroBaht');
  assertNonNegativeSafeInt(minMarginBps, 'minMarginBps');
  return toSafeFixedPointNumber(
    roundDivBigInt(
      BigInt(macMicroBaht) * (SCALE_BASIS_POINTS + BigInt(minMarginBps)),
      SCALE_BASIS_POINTS
    )
  );
}

/**
 * Checks whether a proposed pack selling price violates the item's MAC + minimum margin floor.
 */
export function isBelowFloorPrice(params: {
  soldUnitPriceSatang: Satang;
  conversionFactorMilli: MilliUnit;
  macMicroBaht: MicroBaht;
  minMarginBps: BasisPoints;
}): {
  belowFloor: boolean;
  effectiveBasePriceMicroBaht: MicroBaht;
  minRequiredBasePriceMicroBaht: MicroBaht;
} {
  if (params.macMicroBaht <= 0) {
    const eff = computeEffectiveBasePriceMicroBaht(
      params.soldUnitPriceSatang,
      params.conversionFactorMilli
    );
    return {
      belowFloor: false,
      effectiveBasePriceMicroBaht: eff,
      minRequiredBasePriceMicroBaht: 0,
    };
  }
  const effectiveBasePriceMicroBaht = computeEffectiveBasePriceMicroBaht(
    params.soldUnitPriceSatang,
    params.conversionFactorMilli
  );
  const minRequiredBasePriceMicroBaht = computeMinRequiredBasePriceMicroBaht(
    params.macMicroBaht,
    params.minMarginBps
  );
  return {
    belowFloor: effectiveBasePriceMicroBaht < minRequiredBasePriceMicroBaht,
    effectiveBasePriceMicroBaht,
    minRequiredBasePriceMicroBaht,
  };
}

/**
 * Built-in Material Estimator: computes whole boxes/packs needed to cover `areaSqmMilli` + `wasteBps`.
 */
export function estimatePacksForArea(params: {
  areaSqmMilli: MilliUnit;
  wasteBps: BasisPoints;
  coverageMilliPerUnit: MilliUnit;
}): MaterialEstimatorResultDto {
  assertPositiveSafeInt(params.areaSqmMilli, 'areaSqmMilli');
  assertNonNegativeSafeInt(params.wasteBps, 'wasteBps');
  assertPositiveSafeInt(params.coverageMilliPerUnit, 'coverageMilliPerUnit');

  const requiredAreaWithWasteMilli = toSafeFixedPointNumber(
    roundDivBigInt(
      BigInt(params.areaSqmMilli) * (SCALE_BASIS_POINTS + BigInt(params.wasteBps)),
      SCALE_BASIS_POINTS
    )
  );
  const cov = BigInt(params.coverageMilliPerUnit);
  const req = BigInt(requiredAreaWithWasteMilli);
  const recommendedUnitsBig = (req + cov - 1n) / cov;
  const recommendedUnitsCount = toSafeFixedPointNumber(recommendedUnitsBig);
  const recommendedQtyMilli = toSafeFixedPointNumber(recommendedUnitsBig * SCALE_MILLI);
  const coveredAreaMilli = toSafeFixedPointNumber(recommendedUnitsBig * cov);

  return {
    areaSqmMilli: params.areaSqmMilli,
    wasteBps: params.wasteBps,
    requiredAreaWithWasteMilli,
    coverageMilliPerUnit: params.coverageMilliPerUnit,
    recommendedUnitsCount,
    recommendedQtyMilli,
    coveredAreaMilli,
  };
}

/**
 * Computes line weight in integer grams from base `MilliUnit` and `weightGramsPerBaseUnit`.
 */
export function computeLineWeightGrams(
  baseQtyMilli: MilliUnit,
  weightGramsPerBaseUnit: number
): number {
  assertNonNegativeSafeInt(baseQtyMilli, 'baseQtyMilli');
  assertNonNegativeSafeInt(weightGramsPerBaseUnit, 'weightGramsPerBaseUnit');
  if (baseQtyMilli === 0 || weightGramsPerBaseUnit === 0) return 0;
  return toSafeFixedPointNumber(
    roundDivBigInt(BigInt(baseQtyMilli) * BigInt(weightGramsPerBaseUnit), SCALE_MILLI)
  );
}

/**
 * Computes full Construction Order financial totals supporting VAT-exempt vs VAT-taxable Delivery Fee
 * and Cutting Fees across TH (7%) & LA (10% + LAK cash rounding).
 */
export function computeConstructionFinancialTotals(params: {
  merchandiseAndCutSubtotalSatang: Satang;
  discountSatang: Satang;
  deliveryFeeSatang: Satang;
  deliveryFeeTaxable: boolean;
  vatRateBps: BasisPoints;
  taxMode: TaxMode;
  currencyCode: CurrencyCode;
  applyCashRounding?: boolean | undefined;
  cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
}): {
  subtotalSatang: Satang;
  effectiveDiscountSatang: Satang;
  cashRoundingDiscountSatang: Satang;
  netBeforeTaxSatang: Satang;
  taxSatang: Satang;
  nonTaxableDeliveryFeeSatang: Satang;
  totalSatang: Satang;
} {
  const merchandiseSub = assertNonNegativeSafeInt(
    params.merchandiseAndCutSubtotalSatang,
    'merchandiseAndCutSubtotalSatang'
  );
  const discount = assertNonNegativeSafeInt(params.discountSatang, 'discountSatang');
  const deliveryFee = roundMinorToCurrencyUnit(
    assertNonNegativeSafeInt(params.deliveryFeeSatang, 'deliveryFeeSatang'),
    params.currencyCode
  );

  if (params.deliveryFeeTaxable || deliveryFee === 0) {
    const combinedSub = merchandiseSub + deliveryFee;
    const base = computeOrderFinancialTotals({
      subtotalSatang: combinedSub,
      discountSatang: discount,
      vatRateBps: params.vatRateBps,
      taxMode: params.taxMode,
      currencyCode: params.currencyCode,
      applyCashRounding: Boolean(params.applyCashRounding),
      cashRoundingStepMajor: params.cashRoundingStepMajor ?? 0,
    });
    return {
      subtotalSatang: combinedSub,
      effectiveDiscountSatang: base.effectiveDiscountSatang,
      cashRoundingDiscountSatang: base.cashRoundingDiscountSatang,
      netBeforeTaxSatang: base.netBeforeTaxSatang,
      taxSatang: base.taxSatang,
      nonTaxableDeliveryFeeSatang: 0,
      totalSatang: base.totalSatang,
    };
  }

  // Delivery fee is VAT-exempt transport: compute VAT strictly on merchandise+cut after discount, then add deliveryFee
  const merchFin = computeOrderFinancialTotals({
    subtotalSatang: merchandiseSub,
    discountSatang: Math.min(discount, merchandiseSub),
    vatRateBps: params.vatRateBps,
    taxMode: params.taxMode,
    currencyCode: params.currencyCode,
    applyCashRounding: false,
    cashRoundingStepMajor: 0,
  });

  const unroundedGrandTotal = merchFin.totalSatang + deliveryFee;
  let cashRoundingDiscountSatang = 0;
  if (
    params.applyCashRounding &&
    params.currencyCode === 'LAK' &&
    (params.cashRoundingStepMajor === 500 || params.cashRoundingStepMajor === 1000) &&
    unroundedGrandTotal > 0
  ) {
    const stepMinor = params.cashRoundingStepMajor * 100;
    // Guard against rounding tiny totals below 1 step down to 0 (prevents free orders & negative netBeforeTax)
    if (unroundedGrandTotal >= stepMinor) {
      cashRoundingDiscountSatang = unroundedGrandTotal % stepMinor;
    }
  }

  const totalSatang = Math.max(0, unroundedGrandTotal - cashRoundingDiscountSatang);
  const netBeforeTaxSatang = Math.max(
    0,
    merchFin.netBeforeTaxSatang + deliveryFee - cashRoundingDiscountSatang
  );
  return {
    subtotalSatang: merchandiseSub + deliveryFee,
    effectiveDiscountSatang: merchFin.effectiveDiscountSatang + cashRoundingDiscountSatang,
    cashRoundingDiscountSatang,
    netBeforeTaxSatang,
    taxSatang: merchFin.taxSatang,
    nonTaxableDeliveryFeeSatang: deliveryFee,
    totalSatang,
  };
}

/**
 * Computes exact Prorated Partial-Return Credit Note (`CN-`) breakdown:
 * prorates order-level manual discount across returned gross amount and subtracts restocking fee.
 */
export function computeProratedReturnRefund(params: {
  grossItemsReturnSatang: Satang;
  orderMerchandiseSubtotalSatang: Satang;
  orderManualDiscountSatang: Satang;
  restockingFeeSatang: Satang;
  vatRateBps: BasisPoints;
  taxMode: TaxMode;
  currencyCode?: CurrencyCode | undefined;
}): {
  grossItemsReturnSatang: Satang;
  proratedBillDiscountSatang: Satang;
  restockingFeeSatang: Satang;
  subtotalRefundSatang: Satang;
  taxRefundSatang: Satang;
  totalRefundSatang: Satang;
} {
  const currency: CurrencyCode = params.currencyCode ?? 'THB';
  const gross = roundMinorToCurrencyUnit(
    assertNonNegativeSafeInt(params.grossItemsReturnSatang, 'grossItemsReturnSatang'),
    currency
  );
  const orderSub = assertNonNegativeSafeInt(
    params.orderMerchandiseSubtotalSatang,
    'orderMerchandiseSubtotalSatang'
  );
  const orderDisc = assertNonNegativeSafeInt(
    params.orderManualDiscountSatang,
    'orderManualDiscountSatang'
  );
  const restock = roundMinorToCurrencyUnit(
    assertNonNegativeSafeInt(params.restockingFeeSatang, 'restockingFeeSatang'),
    currency
  );

  const rawProrated =
    orderSub > 0 && orderDisc > 0
      ? toSafeFixedPointNumber(roundDivBigInt(BigInt(gross) * BigInt(orderDisc), BigInt(orderSub)))
      : 0;
  const proratedBillDiscountSatang = Math.min(
    gross,
    roundMinorToCurrencyUnit(rawProrated, currency)
  );

  const afterProratedDiscount = Math.max(0, gross - proratedBillDiscountSatang - restock);
  if (afterProratedDiscount === 0) {
    return {
      grossItemsReturnSatang: gross,
      proratedBillDiscountSatang,
      restockingFeeSatang: restock,
      subtotalRefundSatang: 0,
      taxRefundSatang: 0,
      totalRefundSatang: 0,
    };
  }

  const rate = BigInt(Math.max(0, params.vatRateBps));
  if (params.taxMode === 'NONE' || rate === 0n) {
    return {
      grossItemsReturnSatang: gross,
      proratedBillDiscountSatang,
      restockingFeeSatang: restock,
      subtotalRefundSatang: afterProratedDiscount,
      taxRefundSatang: 0,
      totalRefundSatang: afterProratedDiscount,
    };
  }

  if (params.taxMode === 'INCLUSIVE') {
    const rawTax = toSafeFixedPointNumber(
      roundDivBigInt(BigInt(afterProratedDiscount) * rate, SCALE_BASIS_POINTS + rate)
    );
    const taxRefundSatang = roundMinorToCurrencyUnit(rawTax, currency);
    return {
      grossItemsReturnSatang: gross,
      proratedBillDiscountSatang,
      restockingFeeSatang: restock,
      subtotalRefundSatang: Math.max(0, afterProratedDiscount - taxRefundSatang),
      taxRefundSatang,
      totalRefundSatang: afterProratedDiscount,
    };
  }

  // EXCLUSIVE
  const rawTax = toSafeFixedPointNumber(
    roundDivBigInt(BigInt(afterProratedDiscount) * rate, SCALE_BASIS_POINTS)
  );
  const taxRefundSatang = roundMinorToCurrencyUnit(rawTax, currency);
  return {
    grossItemsReturnSatang: gross,
    proratedBillDiscountSatang,
    restockingFeeSatang: restock,
    subtotalRefundSatang: afterProratedDiscount,
    taxRefundSatang,
    totalRefundSatang: afterProratedDiscount + taxRefundSatang,
  };
}
