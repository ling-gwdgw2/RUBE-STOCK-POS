import type {
  BomEdgeDto,
  BusinessProfile,
  CheckoutOrderRequest,
  ComponentRole,
  ItemVariantDto,
  ModifierDto,
  PosShiftDto,
  SplitPaymentLegInput,
  UserRole,
} from '@rube-pos/shared-contracts';
import type { TaxMode } from '../../../shared-contracts/src/fixed-point.ts';
import type {
  StaffPairedDeviceDto,
  StaffProductDraftDto,
  StaffScannerConfigDto,
  StaffScannerRuntimeStatusDto,
  StaffScannerStatePayloadDto,
} from '../../../shared-contracts/src/staff-scanner.ts';
import type {
  HeldBillCartLineDto,
  HeldBillRecordDto,
} from '../../../shared-contracts/src/ipc-commands.ts';
import type {
  CashRoundingStepMajor,
  CashTenderCurrencyCode,
  CountryCode,
  CurrencyCode,
  FiscalConfigDto,
  ForeignTenderCurrencyCode,
  FxCashTenderDetailDto,
  FxRatesConfigDto,
  LaoQrVerificationPolicy,
  LocaleCode,
} from '../../../shared-contracts/src/currency.ts';
import type {
  GuestBrandThemeConfigDto,
  GuestCornerRadiusId,
  GuestEntryChannel,
  GuestFontPairingId,
  GuestLayoutPresetId,
  GuestMenuBadgeId,
  GuestOrderRecordDto,
  GuestResolvedPaletteDto,
  GuestServiceCallDto,
  GuestServiceCallType,
  GuestThemePresetId,
  NfcRecordLayout,
  NfcTableTagPackageDto,
  NfcTagChipType,
  NfcTagMode,
  QrGuestOrderStatus,
  QrOrderApprovalMode,
  QrOrderingConfigDto,
  QrOrderingRuntimeStatusDto,
  QrWifiSecurityType,
  TableQrSessionDto,
} from '../../../shared-contracts/src/qr-ordering.ts';
import type {
  BarcodeLabelPrintItemDto,
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelSizePresetId,
  BarcodeLabelTargetMode,
  BarcodeLabelTemplateOptions,
  BarcodeSymbology,
} from '../../../shared-contracts/src/barcode-printing.ts';
import type {
  AutoUpdateApplyResultDto,
  AutoUpdateCheckResultDto,
  CloudAlertTogglesDto,
  CloudCompanionConfigDto,
  CloudCompanionStatusDto,
  CloudOutboxEventType,
  CloudOutboxRecordDto,
  CloudPairingPollResponseDto,
  CloudPairingStartResponseDto,
  SignedReleaseManifestDto,
} from '../../../shared-contracts/src/cloud-companion.ts';

export type PrinterTransportMode =
  | 'SIMULATED_MEMORY'
  | 'LAN_TCP_9100'
  | 'WINDOWS_RAW_USB'
  | 'BROWSER_PRINT_DIALOG';

export interface PrinterHardwareConfigDto {
  mode: PrinterTransportMode;
  tcpHost: string;
  tcpPort: number;
  windowsPrinterName: string;
  paperWidthMm: 80 | 58;
  autoKickDrawerOnCash: boolean;
}

export type WorkspaceTabId =
  | 'POS'
  | 'KDS'
  | 'WAREHOUSE'
  | 'BOM'
  | 'CONSTRUCTION_DOCS'
  | 'CONSTRUCTION_AR'
  | 'SHIFTS_REPORTS'
  | 'SETTINGS';

export interface ProfileFeatureFlagsDto {
  profile: BusinessProfile;
  defaultPosView: 'RETAIL_FAST_GRID' | 'CAFE_TOUCH_TILES' | 'DUAL_SWITCHABLE';
  enableGlobalBarcodeScanner: boolean;
  enableScaleBarcodeParser: boolean;
  enableMultiLevelBom: boolean;
  enableRoleBasedModifiers: boolean;
  enableKitchenDisplaySystem: boolean;
  enableGuestQrOrdering?: boolean;
  enableConstructionSuite?: boolean;
}

export interface CatalogVariantDetailDto extends Omit<ItemVariantDto, 'averageCostMicroBaht'> {
  averageCostMicroBaht: number | null;
  defaultPurchaseCostMicroBaht: number | null;
  optimalStockMilli: number;
  lowStockThresholdMilli: number;
  categoryId: string | null;
  categoryName: string;
  categoryColor: string;
  kitchenStation: string;
  active: boolean;
  imageUrl?: string | null | undefined;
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

export interface ModifierGroupWithItemsDto {
  id: string;
  name: string;
  selectionType: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  modifiers: ModifierDto[];
}

export interface KdsTicketItemDto {
  id: string;
  itemSummaryText: string;
  modifiersSummaryText: string | null;
  quantityMilli: number;
  status: 'PENDING' | 'DONE';
}

export interface KdsTicketDto {
  sequenceId: number;
  kitchenOrderId: string;
  salesOrderId: string;
  outletId: string;
  station: string;
  queueNumber: string;
  status: 'QUEUED' | 'PREPARING' | 'READY' | 'SERVED';
  createdAt: string;
  items: KdsTicketItemDto[];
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
  subtotalSatang: number;
  discountSatang: number;
  cashRoundingDiscountSatang?: number | undefined;
  netBeforeTaxSatang: number;
  taxSatang: number;
  totalSatang: number;
  totalCogsMicroBaht: number;
  paymentMethod: CheckoutOrderRequest['paymentMethod'];
  paymentSummaryLabel?: string | undefined;
  payments?: Array<{
    paymentMethod: CheckoutOrderRequest['paymentMethod'];
    amountSatang: number;
    cashTenderedSatang: number | null;
    changeGivenSatang: number | null;
    senderBankCode: string | null;
    slipTransRefLast4: string | null;
  }> | undefined;
  cashTenderedSatang: number | null;
  changeGivenSatang: number | null;
  fxTender?: FxCashTenderDetailDto | null | undefined;
  senderBankCode: string | null;
  slipTransRefLast4: string | null;
  voidReason: string | null;
  createdAt: string;
  lines: Array<{
    salesOrderItemId: string;
    variantId: string;
    itemName: string;
    unitName: string;
    quantityMilli: number;
    unitPriceSatang: number;
    modifiersTotalSatang: number;
    lineTotalSatang: number;
    uomPackId?: string | null | undefined;
    soldUomName?: string | null | undefined;
    soldQtyMilli?: number | null | undefined;
    soldUnitPriceSatang?: number | null | undefined;
    cutInstructions?: string | null | undefined;
    cuttingFeeSatang?: number | undefined;
    serialOrLotTag?: string | null | undefined;
    warrantyUntilIso?: string | null | undefined;
    tintFormulaCode?: string | null | undefined;
    modifiers: Array<{
      name: string;
      priceDeltaSatang: number;
    }>;
  }>;
  constructionMeta?: import('../../../shared-contracts/src/construction.ts').SalesOrderConstructionSummaryDto | null | undefined;
  constructionSummary?: import('../../../shared-contracts/src/construction.ts').SalesOrderConstructionSummaryDto | null | undefined;
}

export interface DrawerMovementDto {
  id: string;
  shiftId: string;
  movementType: 'OPENING_FLOAT' | 'PAID_IN' | 'PAID_OUT' | 'CASH_DROP';
  amountSatang: number;
  reason: string;
  performedByUserId: string;
  performedByName: string;
  expectedCashAfterSatang: number | null;
  expectedCashRedacted?: boolean | undefined;
  createdAt: string;
}

export interface RedactablePosShiftDto extends Omit<PosShiftDto, 'expectedCashSatang'> {
  expectedCashSatang: number | null;
  expectedCashRedacted?: boolean | undefined;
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

export interface UsbBackupFileDto {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface UsbBackupConfigStatusDto {
  customBackupDir: string;
  defaultLocalBackupDir: string;
  activeEffectiveDir: string;
  isExternalCustomDir: boolean;
  targetWritable: boolean;
  mirrorToLocalFallback: boolean;
}

export interface DiscoveredStorageDriveDto {
  driveLetter: string;
  volumeName: string;
  driveKind: 'REMOVABLE_USB' | 'FIXED_DISK' | 'NETWORK_DRIVE' | 'OTHER';
  freeBytes: number;
  totalBytes: number;
  suggestedBackupPath: string;
}

export interface UpsAlertBannerDto {
  visible: boolean;
  severity: 'NONE' | 'WARNING_ON_BATTERY' | 'CRITICAL_LOW_BATTERY_LOCK';
  headlineThai: string;
  batteryChargePercent: number;
  estimatedRuntimeSeconds: number;
  walCheckpointFlushed: boolean;
}

export interface BootstrapPayload {
  onboarded: boolean;
  isSessionAuthenticated?: boolean | undefined;
  isPreviewWizard?: boolean | undefined;
  profile: BusinessProfile;
  fiscalConfig?: FiscalConfigDto | undefined;
  featureFlags: ProfileFeatureFlagsDto;
  activeShift: RedactablePosShiftDto | null;
  catalog: Array<Omit<ItemVariantDto, 'averageCostMicroBaht'> & { averageCostMicroBaht: number | null }>;
  catalogDetailed: CatalogVariantDetailDto[];
  categories: CategoryDto[];
  suppliers: SupplierDto[];
  outlets: OutletDto[];
  bomEdges: BomEdgeDto[];
  modifiers: ModifierDto[];
  modifierGroups: ModifierGroupWithItemsDto[];
  kdsTickets: KdsTicketDto[];
  recentOrders: SalesOrderHistoryDto[];
  heldBills?: HeldBillRecordDto[] | undefined;
  shiftsHistory: RedactablePosShiftDto[];
  drawerMovements: DrawerMovementDto[];
  staffUsers: StaffUserDto[];
  storeSettings: StoreIdentitySettingsDto;
  printerConfig: PrinterHardwareConfigDto;
  barcodeLabelConfig?: BarcodeLabelPrinterConfigDto | undefined;
  qrOrderingConfig?: QrOrderingConfigDto | undefined;
  qrOrderingStatus?: QrOrderingRuntimeStatusDto | undefined;
  qrGuestOrders?: GuestOrderRecordDto[] | undefined;
  qrTableSessions?: TableQrSessionDto[] | undefined;
  qrServiceCalls?: GuestServiceCallDto[] | undefined;
  staffPendingDraftsCount?: number | undefined;
  staffScannerStatus?: StaffScannerRuntimeStatusDto | undefined;
  usbBackupConfig?: UsbBackupConfigStatusDto | undefined;
  usbBackups: UsbBackupFileDto[];
  cloudCompanionStatus?: CloudCompanionStatusDto | undefined;
  ledgerInvariant: {
    valid: boolean;
    mismatches: Array<{
      variantId: string;
      levelStockMilli: number;
      ledgerSumMilli: number;
    }>;
  };
  upsBanner: UpsAlertBannerDto;
  printer: {
    ready: boolean;
    pendingQueueLength: number;
  };
  cluster: {
    operatingMode: 'STANDALONE_IPC_ONLY' | 'MULTI_TERMINAL_LAN_CLUSTER';
    roleState: 'ACTIVE_LEADER' | 'WARM_STANDBY_FOLLOWER' | 'READ_ONLY_QUARANTINE';
    currentEpoch: number;
    terminalId: string;
    globalTxSeq: number;
    ipcStats: {
      readsRouted: number;
      writesRouted: number;
    };
  };
}

export type {
  StaffPairedDeviceDto,
  StaffProductDraftDto,
  StaffScannerConfigDto,
  StaffScannerRuntimeStatusDto,
  StaffScannerStatePayloadDto,
};

export interface ActiveHeldBillMeta {
  id: string;
  referenceLabel: string;
  version: number;
  claimToken: string;
}

export interface CartItem extends HeldBillCartLineDto {
  unavailableReason?: 'ITEM_INACTIVE' | 'MODIFIER_DELETED' | undefined;
  uomPackId?: string | null | undefined;
  soldUomName?: string | undefined;
  soldQtyMilli?: number | undefined;
  soldUnitPriceSatang?: number | undefined;
  conversionFactorMilli?: number | undefined;
  cutInstructions?: string | undefined;
  cuttingFeeSatang?: number | undefined;
  serialOrLotTag?: string | undefined;
  warrantyUntilIso?: string | undefined;
  tintFormulaCode?: string | undefined;
}

export interface PrintedReceiptPreview {
  salesOrderId?: string | undefined;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  formattedTextLines: string[];
  canvasRasterPreviewUrl?: string | undefined;
  paperWidthMm?: 80 | 58 | undefined;
  packetsCount: number;
  maxPacketByteLength: number;
  spoolStatus: string;
  pendingQueueLength: number;
  hardwareDispatched?: boolean | undefined;
  hardwareError?: string | undefined;
}

export type {
  ArAgingCustomerRowDto,
  ArAgingReportDto,
  ArBillingStatementDto,
  ArInvoiceDto,
  ArPaymentAllocationInput,
  ArPaymentDto,
  ArPaymentLegInput,
  BulkPriceUpdateInput,
  BulkPriceUpdateLineDto,
  BulkPriceUpdateResultDto,
  CheckoutConstructionMetaInput,
  ConstructionA4FormKind,
  ConstructionDocumentType,
  ConstructionPaymentTermsMode,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerPriceTier,
  CustomerProjectDto,
  DeliveryOrderDto,
  DeliveryOrderItemDto,
  MaterialEstimatorResultDto,
  OrderLineRemainingDeliveryDto,
  QuotationDto,
  QuotationItemDto,
  QuotationItemInput,
  ReturnItemCondition,
  SalesOrderConstructionSummaryDto,
  SalesReturnDto,
  SalesReturnItemDto,
  SalesReturnItemInput,
  VariantConstructionSpecDto,
  VariantPendingCustomerPickupDto,
  VariantPriceTierDto,
  VariantUomPackDto,
  YardStationCode,
} from '../../../shared-contracts/src/construction.ts';
export type {
  AutoUpdateApplyResultDto,
  AutoUpdateCheckResultDto,
  BarcodeLabelPrintItemDto,
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelSizePresetId,
  BarcodeLabelTargetMode,
  BarcodeLabelTemplateOptions,
  BarcodeSymbology,
  BomEdgeDto,
  BusinessProfile,
  CashRoundingStepMajor,
  CashTenderCurrencyCode,
  CheckoutOrderRequest,
  CloudAlertTogglesDto,
  CloudCompanionConfigDto,
  CloudCompanionStatusDto,
  CloudOutboxEventType,
  CloudOutboxRecordDto,
  CloudPairingPollResponseDto,
  CloudPairingStartResponseDto,
  ComponentRole,
  SignedReleaseManifestDto,
  CountryCode,
  CurrencyCode,
  FiscalConfigDto,
  ForeignTenderCurrencyCode,
  FxCashTenderDetailDto,
  FxRatesConfigDto,
  GuestBrandThemeConfigDto,
  GuestCornerRadiusId,
  GuestEntryChannel,
  GuestFontPairingId,
  GuestLayoutPresetId,
  GuestMenuBadgeId,
  GuestOrderRecordDto,
  GuestResolvedPaletteDto,
  GuestServiceCallDto,
  GuestServiceCallType,
  GuestThemePresetId,
  HeldBillCartLineDto,
  HeldBillRecordDto,
  ItemVariantDto,
  LaoQrVerificationPolicy,
  LocaleCode,
  ModifierDto,
  NfcRecordLayout,
  NfcTableTagPackageDto,
  NfcTagChipType,
  NfcTagMode,
  PosShiftDto,
  QrGuestOrderStatus,
  QrOrderApprovalMode,
  QrOrderingConfigDto,
  QrOrderingRuntimeStatusDto,
  QrWifiSecurityType,
  SplitPaymentLegInput,
  TableQrSessionDto,
  TaxMode,
  UserRole,
};
