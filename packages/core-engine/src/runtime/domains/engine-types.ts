/**
 * RUBE-STOCK-POS v3.1 SQLite Engine Shared DTOs & Input/Result Interfaces
 * Extracted from sqlite-engine.ts (Stage R3) and re-exported 100% for backward compatibility.
 */

import type {
  SalesOrderConstructionSummaryDto,
} from '../../../../shared-contracts/src/construction.ts';
import type {
  CashRoundingStepMajor,
  CountryCode,
  FiscalConfigDto,
  FxCashTenderDetailDto,
  FxRatesConfigDto,
  LaoQrVerificationPolicy,
  LocaleCode,
  ShiftFxCashSummaryDto,
} from '../../../../shared-contracts/src/currency.ts';
import type {
  BasisPoints,
  MicroBaht,
  MilliUnit,
  Satang,
  TaxMode,
} from '../../../../shared-contracts/src/fixed-point.ts';
import type {
  BusinessProfile,
  CheckoutOrderRequest,
  GuestMenuBadgeId,
  ItemVariantDto,
  ModifierDto,
  StockDeductionEntry,
  UserRole,
} from '../../../../shared-contracts/src/ipc-commands.ts';

export const DEV_SQLCIPHER_RAW_HEX_KEY_64 =
  '98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489';

export interface CreatePurchaseOrderInput {
  poNumber: string;
  outletId: string;
  supplierId: string;
  createdByUserId: string;
  items: ReadonlyArray<{
    variantId: string;
    uomPackId?: string | null | undefined;
    orderedQtyMilli: MilliUnit;
    receivedQtyMilli: MilliUnit;
    baseUnitCostMicroBaht: MicroBaht;
  }>;
  landedCosts: ReadonlyArray<{
    costType: 'FREIGHT' | 'CUSTOMS_DUTY' | 'INSURANCE' | 'HANDLING' | 'OTHER';
    description: string;
    amountSatang: Satang;
  }>;
}

export interface PoReceivePreviewLine {
  variantId: string;
  itemName: string;
  receivedQtyMilli: MilliUnit;
  baseUnitCostMicroBaht: MicroBaht;
  allocatedLandedCostMicroBaht: bigint;
  effectiveUnitCostMicroBaht: MicroBaht;
  stockBeforeMilli: MilliUnit;
  stockAfterMilli: MilliUnit;
  macBeforeMicroBaht: MicroBaht;
  macAfterMicroBaht: MicroBaht;
  triggeredNegativeStockGuard: boolean;
}

export interface PoReceiveResult {
  purchaseOrderId: string;
  poNumber: string;
  totalLandedCostSatang: Satang;
  totalAllocatedLandedMicroBaht: bigint;
  lines: PoReceivePreviewLine[];
}

export interface ProductionBuildResult {
  compositeVariantId: string;
  builtQtyMilli: MilliUnit;
  batchUnitCostMicroBaht: MicroBaht;
  newCompositeStockMilli: MilliUnit;
  newCompositeMacMicroBaht: MicroBaht;
  consumedComponents: ReadonlyArray<{
    componentVariantId: string;
    consumedQtyMilli: MilliUnit;
    componentCostMicroBaht: MicroBaht;
  }>;
}

export interface OpenPosShiftInput {
  outletId: string;
  terminalId: string;
  openedByUserId: string;
  shiftNumber: string;
  openingCashSatang: Satang;
  notes?: string;
}

export interface RecordCashDrawerMovementInput {
  shiftId: string;
  movementType: 'PAID_IN' | 'PAID_OUT' | 'CASH_DROP';
  amountSatang: Satang;
  reason: string;
  performedByUserId: string;
  expectedOutletId?: string | undefined;
  expectedTerminalId?: string | undefined;
}

export interface CashDrawerMovementRecord {
  id: string;
  shiftId: string;
  movementType: 'OPENING_FLOAT' | 'PAID_IN' | 'PAID_OUT' | 'CASH_DROP';
  amountSatang: Satang;
  reason: string;
  performedByUserId: string;
  expectedCashAfterSatang: Satang;
}

export interface ClosePosShiftBlindDropInput {
  shiftId: string;
  closedByUserId: string;
  countedCashSatang: Satang;
  notes?: string;
  expectedOutletId?: string | undefined;
  expectedTerminalId?: string | undefined;
}

export interface CheckoutOrderLineSummary {
  salesOrderItemId: string;
  variantId: string;
  itemName: string;
  unitName?: string | undefined;
  quantityMilli: MilliUnit;
  unitPriceSatang: Satang;
  modifiersTotalSatang: Satang;
  lineTotalSatang: Satang;
  lineCogsMicroBaht: MicroBaht;
  skipKds?: boolean | undefined;
  notes?: string | null | undefined;
  uomPackId?: string | null | undefined;
  soldUomName?: string | undefined;
  soldQtyMilli?: MilliUnit | undefined;
  conversionFactorMilli?: MilliUnit | undefined;
  soldUnitPriceSatang?: Satang | undefined;
  cutInstructions?: string | undefined;
  cuttingFeeSatang?: Satang | undefined;
  serialOrLotTag?: string | undefined;
  warrantyUntilIso?: string | null | undefined;
  tintFormulaCode?: string | undefined;
  binLocationSnapshot?: string | undefined;
  selectedModifiers: ReadonlyArray<{
    modifierId: string;
    name: string;
    priceDeltaSatang: Satang;
  }>;
}

export interface CheckoutOrderResult {
  salesOrderId: string;
  idempotencyKey: string;
  replayedFromIdempotencyKey: boolean;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  outletId: string;
  terminalId: string;
  shiftId: string;
  cashierId: string;
  orderType: CheckoutOrderRequest['orderType'];
  tableOrQueueNo: string | null;
  taxMode: TaxMode;
  subtotalSatang: Satang;
  discountSatang: Satang;
  manualDiscountSatang?: Satang | undefined;
  cashRoundingDiscountSatang?: Satang | undefined;
  netBeforeTaxSatang: Satang;
  taxSatang: Satang;
  totalSatang: Satang;
  totalCogsMicroBaht: MicroBaht;
  paymentMethod: CheckoutOrderRequest['paymentMethod'];
  paymentSummaryLabel: string;
  payments: Array<{
    paymentMethod: CheckoutOrderRequest['paymentMethod'];
    amountSatang: Satang;
    cashTenderedSatang: Satang | null;
    changeGivenSatang: Satang | null;
    senderBankCode: string | null;
    slipTransRefLast4: string | null;
  }>;
  cashTenderedSatang: Satang | null;
  changeGivenSatang: Satang | null;
  fxTender?: FxCashTenderDetailDto | null | undefined;
  senderBankCode: string | null;
  slipTransRefLast4: string | null;
  slipTransRefHash: string | null;
  slipTransRefHashes?: string[] | undefined;
  kitchenOrderSequenceId: number | null;
  settledHeldBillTableLabel?: string | null | undefined;
  constructionMeta?: SalesOrderConstructionSummaryDto | null | undefined;
  initialDeliveryOrderId?: string | null | undefined;
  lines: CheckoutOrderLineSummary[];
  stockDeductions: StockDeductionEntry[];
  createdAt: string;
}

export interface VoidSalesOrderInput {
  salesOrderId: string;
  voidedByUserId: string;
  voidReason: string;
}

export interface VoidSalesOrderResult {
  salesOrderId: string;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  refundedTotalSatang: Satang;
  paymentMethod: string;
  reversedLedgerEntries: ReadonlyArray<{
    variantId: string;
    restoredQtyMilli: MilliUnit;
    historicalUnitCostMicroBaht: MicroBaht;
    stockAfterMilli: MilliUnit;
  }>;
}

export interface DispatchTransferOrderInput {
  transferNumber: string;
  sourceOutletId: string;
  destinationOutletId: string;
  performedByUserId: string;
  items: ReadonlyArray<{
    variantId: string;
    quantityMilli: MilliUnit;
  }>;
}

export interface TransferOrderDispatchResult {
  transferOrderId: string;
  transferNumber: string;
  sourceOutletId: string;
  destinationOutletId: string;
  status: 'IN_TRANSIT';
  dispatchedItems: ReadonlyArray<{
    variantId: string;
    quantityMilli: MilliUnit;
    transferUnitCostMicroBaht: MicroBaht;
    sourceStockAfterMilli: MilliUnit;
  }>;
}

export interface ReceiveTransferOrderInput {
  transferOrderId: string;
  receivedByUserId: string;
}

export interface TransferOrderReceiveResult {
  transferOrderId: string;
  transferNumber: string;
  destinationOutletId: string;
  status: 'COMPLETED';
  receivedItems: ReadonlyArray<{
    variantId: string;
    quantityMilli: MilliUnit;
    transferUnitCostMicroBaht: MicroBaht;
    destinationStockAfterMilli: MilliUnit;
    destinationMacAfterMicroBaht: MicroBaht;
  }>;
}

export interface ExecuteInventoryCountInput {
  countNumber: string;
  outletId: string;
  createdByUserId: string;
  items: ReadonlyArray<{
    variantId: string;
    countedStockMilli: MilliUnit;
  }>;
}

export interface InventoryCountResult {
  inventoryCountId: string;
  countNumber: string;
  outletId: string;
  totalVarianceSatang: Satang;
  lines: ReadonlyArray<{
    variantId: string;
    expectedStockMilli: MilliUnit;
    countedStockMilli: MilliUnit;
    varianceMilli: MilliUnit;
    snapshotUnitCostMicroBaht: MicroBaht;
    varianceCostSatang: Satang;
  }>;
}

export interface KitchenOrderTicketDto {
  sequenceId: number;
  kitchenOrderId: string;
  salesOrderId: string;
  outletId: string;
  station: string;
  queueNumber: string;
  status: 'QUEUED' | 'PREPARING' | 'READY' | 'SERVED' | 'CANCELLED';
  createdAt: string;
  items: ReadonlyArray<{
    id: string;
    itemSummaryText: string;
    modifiersSummaryText: string | null;
    quantityMilli: MilliUnit;
    status: 'PENDING' | 'DONE';
  }>;
}

export interface SchemaUpgradeInput {
  version: number;
  name: string;
  sqlDdl: string;
  snapshotDir?: string;
}

export interface SchemaUpgradeResult {
  applied: boolean;
  autoRolledBack: boolean;
  version: number;
  name: string;
  checksum: string;
  snapshotPath: string | null;
  foreignKeysEnabledAfter: boolean;
  errorMessage?: string;
}

export interface ShiftZReportDto {
  shiftId: string;
  shiftNumber: string;
  outletId: string;
  terminalId: string;
  status: 'OPEN' | 'CLOSED';
  openedAt: string;
  closedAt: string | null;
  openingCashSatang: Satang;
  cashSalesSatang: Satang;
  promptPayQrSalesSatang: Satang;
  cardSalesSatang: Satang;
  voucherSalesSatang: Satang;
  paidInSatang: Satang;
  paidOutSatang: Satang;
  cashDropSatang: Satang;
  voidedOrdersCount: number;
  voidedTotalSatang: Satang;
  completedOrdersCount: number;
  grossSalesSatang: Satang;
  discountTotalSatang: Satang;
  netBeforeTaxSatang: Satang;
  vatTotalSatang: Satang;
  netSalesTotalSatang: Satang;
  expectedCashSatang: Satang;
  countedCashSatang: Satang | null;
  cashVarianceSatang: Satang | null;
  arBilledInShiftSatang?: Satang | undefined;
  arCollectedCashSatang?: Satang | undefined;
  arCollectedNonCashSatang?: Satang | undefined;
  arWhtDeductedSatang?: Satang | undefined;
  creditNoteCashRefundSatang?: Satang | undefined;
  creditNoteNonCashRefundSatang?: Satang | undefined;
  fxCashSummary?: ShiftFxCashSummaryDto | undefined;
}

export interface AbbSalesTaxReportDto {
  outletId: string;
  activeInvoiceCount: number;
  voidedInvoiceCount: number;
  totalNetBeforeTaxSatang: Satang;
  totalExemptDeliverySatang?: Satang | undefined;
  totalVatSatang: Satang;
  totalGrossAmountSatang: Satang;
  invoices: ReadonlyArray<{
    salesOrderId: string;
    abbTaxInvoiceNo: string;
    receiptNumber: string;
    orderType: string;
    taxMode: string;
    status: string;
    subtotalSatang: Satang;
    discountSatang: Satang;
    netBeforeTaxSatang: Satang;
    exemptDeliverySatang?: Satang | undefined;
    taxSatang: Satang;
    totalSatang: Satang;
    createdAt: string;
    docKind?: 'ABB' | 'FULL_TAX_INVOICE' | 'CREDIT_NOTE' | 'CREDIT_NOTE_REVERSAL' | undefined;
    customerName?: string | undefined;
    customerTaxId?: string | undefined;
    customerBranchCode?: string | undefined;
  }>;
}

export interface InventoryValuationReportDto {
  outletId: string;
  totalWarehouseValuationSatang: Satang;
  lines: ReadonlyArray<{
    variantId: string;
    sku: string;
    itemName: string;
    variantName: string;
    unitName: string;
    inStockMilli: MilliUnit;
    averageCostMicroBaht: MicroBaht;
    totalValuationSatang: Satang;
  }>;
}

export interface MenuGrossMarginReportDto {
  outletId: string;
  totalRevenueSatang: Satang;
  totalCogsSatang: Satang;
  totalGrossProfitSatang: Satang;
  lines: ReadonlyArray<{
    variantId: string;
    itemName: string;
    variantName: string;
    soldQtyMilli: MilliUnit;
    grossRevenueSatang: Satang;
    totalCogsMicroBaht: MicroBaht;
    totalCogsSatang: Satang;
    grossProfitSatang: Satang;
    grossMarginBasisPoints: BasisPoints;
  }>;
}

export interface ReportDateRangeFilter {
  startDate?: string | undefined;
  endDate?: string | undefined;
}

export interface FirstRunOnboardingInput {
  businessProfile: BusinessProfile;
  countryCode?: CountryCode | undefined;
  uiLocale?: LocaleCode | undefined;
  receiptLocale?: LocaleCode | undefined;
  vatRateBps?: BasisPoints | undefined;
  defaultTaxMode?: TaxMode | undefined;
  cashRoundingStepMajor?: CashRoundingStepMajor | undefined;
  scalePriceEmbeddedMultiplier?: number | undefined;
  storeName: string;
  storeAddress?: string | undefined;
  taxId: string;
  branchCode: string;
  rdPosRegNo: string;
  promptPayId: string;
  laoQrStaticTemplate?: string | undefined;
  laoQrVerificationPolicy?: LaoQrVerificationPolicy | undefined;
  fxRates?: Partial<FxRatesConfigDto> | undefined;
  ownerDisplayName: string;
  ownerUsername?: string | undefined;
  ownerPin: string;
  loadDemoSampleCatalog: boolean;
  openingCashSatang: Satang;
}

export interface StaffUserDto {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface StoreIdentitySettingsDto {
  outletId: string;
  outletCode: string;
  storeName: string;
  storeAddress?: string | undefined;
  taxId: string;
  branchCode: string;
  rdPosRegNo: string;
  promptPayId: string;
  businessProfile: BusinessProfile;
  fiscalConfig?: FiscalConfigDto | undefined;
}

export interface OutletDto {
  id: string;
  code: string;
  name: string;
  taxId: string | null;
  branchCode: string;
  rdPosRegNo: string | null;
  isWarehouse: boolean;
  active: boolean;
}

export interface CategoryDto {
  id: string;
  name: string;
  displayColor: string;
  kitchenStation: string;
  sortOrder: number;
}

export interface SupplierDto {
  id: string;
  code: string;
  name: string;
  taxId: string | null;
  phone: string | null;
  active: boolean;
}

export interface CatalogVariantDetailDto extends ItemVariantDto {
  defaultPurchaseCostMicroBaht: MicroBaht;
  optimalStockMilli: MilliUnit;
  lowStockThresholdMilli: MilliUnit;
  categoryId: string | null;
  categoryName: string;
  categoryColor: string;
  kitchenStation: string;
  active: boolean;
}

export interface UpsertCatalogVariantInput {
  outletId?: string | undefined;
  variantId?: string | undefined;
  itemId?: string | undefined;
  itemName: string;
  variantName?: string | undefined;
  categoryId?: string | null | undefined;
  sku: string;
  barcode?: string | null | undefined;
  unitName: string;
  priceSatang: Satang;
  defaultPurchaseCostMicroBaht: MicroBaht;
  initialStockMilli?: MilliUnit | undefined;
  lowStockThresholdMilli?: MilliUnit | undefined;
  optimalStockMilli?: MilliUnit | undefined;
  isComposite?: boolean | undefined;
  useProduction?: boolean | undefined;
  isWeightedScale?: boolean | undefined;
  active?: boolean | undefined;
  modifierGroupIds?: string[] | undefined;
  menuDescription?: string | undefined;
  menuBadges?: GuestMenuBadgeId[] | undefined;
  performedByUserId?: string | undefined;
  receiveStockDeltaMilli?: MilliUnit | undefined;
  receiveStockUnitCostMicroBaht?: MicroBaht | undefined;
  receiveStockReferenceType?: string | undefined;
  receiveStockReferenceId?: string | undefined;
}

export interface ModifierGroupWithItemsDto {
  id: string;
  name: string;
  selectionType: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  modifiers: ModifierDto[];
}

export interface SalesOrderHistoryDto {
  salesOrderId: string;
  receiptNumber: string;
  abbTaxInvoiceNo: string | null;
  shiftId: string;
  cashierId: string;
  cashierName: string;
  orderType: CheckoutOrderRequest['orderType'];
  tableOrQueueNo: string | null;
  status: 'OPEN' | 'COMPLETED' | 'VOIDED';
  taxMode: TaxMode;
  subtotalSatang: Satang;
  discountSatang: Satang;
  manualDiscountSatang?: Satang | undefined;
  cashRoundingDiscountSatang?: Satang | undefined;
  netBeforeTaxSatang: Satang;
  taxSatang: Satang;
  totalSatang: Satang;
  totalCogsMicroBaht: MicroBaht;
  paymentMethod: CheckoutOrderRequest['paymentMethod'];
  paymentSummaryLabel: string;
  payments: Array<{
    paymentMethod: CheckoutOrderRequest['paymentMethod'];
    amountSatang: Satang;
    cashTenderedSatang: Satang | null;
    changeGivenSatang: Satang | null;
    senderBankCode: string | null;
    slipTransRefLast4: string | null;
  }>;
  cashTenderedSatang: Satang | null;
  changeGivenSatang: Satang | null;
  fxTender?: FxCashTenderDetailDto | null | undefined;
  senderBankCode: string | null;
  slipTransRefLast4: string | null;
  voidReason: string | null;
  createdAt: string;
  constructionMeta?: SalesOrderConstructionSummaryDto | null | undefined;
  lines: Array<{
    salesOrderItemId: string;
    variantId: string;
    itemName: string;
    unitName: string;
    quantityMilli: MilliUnit;
    unitPriceSatang: Satang;
    modifiersTotalSatang: Satang;
    lineTotalSatang: Satang;
    soldUomName?: string | undefined;
    soldQtyMilli?: MilliUnit | undefined;
    soldUnitPriceSatang?: Satang | undefined;
    cutInstructions?: string | undefined;
    cuttingFeeSatang?: Satang | undefined;
    serialOrLotTag?: string | undefined;
    tintFormulaCode?: string | undefined;
    modifiers: Array<{
      name: string;
      priceDeltaSatang: Satang;
    }>;
  }>;
}

export interface InventoryLedgerEntryDto {
  id: string;
  outletId: string;
  variantId: string;
  itemName: string;
  sku: string;
  unitName: string;
  transactionType: string;
  quantityChangeMilli: MilliUnit;
  stockBeforeMilli: MilliUnit;
  stockAfterMilli: MilliUnit;
  unitCostMicroBaht: MicroBaht;
  referenceType: string;
  referenceId: string;
  performedByName: string;
  createdAt: string;
}

export interface PurchaseOrderHistoryDto {
  id: string;
  poNumber: string;
  outletId: string;
  supplierId: string;
  supplierName: string;
  status: string;
  subtotalSatang: Satang;
  totalLandedCostSatang: Satang;
  grandTotalSatang: Satang;
  lineCount: number;
  receivedAt: string | null;
  createdAt: string;
}

export interface TransferOrderHistoryDto {
  id: string;
  transferNumber: string;
  sourceOutletId: string;
  sourceOutletName: string;
  destinationOutletId: string;
  destinationOutletName: string;
  status: 'PENDING' | 'IN_TRANSIT' | 'COMPLETED' | 'CANCELLED';
  dispatchedAt: string | null;
  receivedAt: string | null;
  createdAt: string;
  items: Array<{
    variantId: string;
    itemName: string;
    unitName: string;
    quantityMilli: MilliUnit;
    transferUnitCostMicroBaht: MicroBaht;
  }>;
}

export interface SecurityAuditLogEntryDto {
  id: number;
  eventType: string;
  actorUserId: string | null;
  terminalId: string | null;
  targetKey: string | null;
  oldValueRedacted: string | null;
  newValueRedacted: string | null;
  createdAt: string;
}
