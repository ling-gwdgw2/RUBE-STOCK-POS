//! Deterministic Rust -> TypeScript HTTP Route Contract Generator & Serde Key Verifier (`ts_codegen.rs`).
//!
//! Zero third-party codegen dependencies (`ts-rs`/`specta` not required):
//! - Emits `packages/shared-contracts/src/api-routes.generated.ts` from a single Rust contract registry.
//! - Unit tests verify:
//!   1. Every serialized camelCase JSON key of the live Rust `api_contracts::*` structs matches its
//!      generated TypeScript interface fields 1-to-1 (catching field renames/omissions at `cargo test` time).
//!   2. `packages/shared-contracts/src/api-routes.generated.ts` is byte-for-byte in sync with Rust.
//!
//! To regenerate after changing a Rust route DTO:
//!   `RUBE_SYNC_API_CONTRACTS=1 cargo test -p rube-app-server --lib api_contracts::ts_codegen -- --nocapture`

pub struct TsFieldSpec {
    pub name: &'static str,
    pub ts_type: &'static str,
    pub optional: bool,
}

pub struct TsInterfaceSpec {
    pub name: &'static str,
    pub extends: Option<&'static str>,
    pub fields: &'static [TsFieldSpec],
}

pub struct TsEndpointSpec {
    pub route_key: &'static str,
    pub res_type: &'static str,
}

const fn req(name: &'static str, ts_type: &'static str) -> TsFieldSpec {
    TsFieldSpec {
        name,
        ts_type,
        optional: false,
    }
}

const fn opt(name: &'static str, ts_type: &'static str) -> TsFieldSpec {
    TsFieldSpec {
        name,
        ts_type,
        optional: true,
    }
}

pub const RESPONSE_INTERFACES: &[TsInterfaceSpec] = &[
    // --- Common ---
    TsInterfaceSpec {
        name: "ApiErrorBodyDto",
        extends: None,
        fields: &[req("error", "string")],
    },
    TsInterfaceSpec {
        name: "OkResponseDto",
        extends: None,
        fields: &[req("ok", "boolean")],
    },
    // --- Health, Onboarding, Cluster ---
    TsInterfaceSpec {
        name: "HealthApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("service", "'RUBE-STOCK-POS-RUST'"),
            req("version", "string"),
            req("cipherVersion", "string"),
            req("onboarded", "boolean"),
            req("upsState", "UpsProtectionStateApi"),
            req("terminalId", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "OnboardingStatusApiResponseDto",
        extends: None,
        fields: &[
            req("onboarded", "boolean"),
            req("requireFirstRunWizard", "boolean"),
            req("forceWizardPreview", "boolean"),
            req("shouldShowWizard", "boolean"),
            req("keystoreManifestExists", "boolean"),
            req("storeName", "string | null"),
            req("businessProfile", "BusinessProfile | null"),
            req("fiscalConfig", "FiscalConfigDto | null"),
        ],
    },
    TsInterfaceSpec {
        name: "OnboardingCompleteApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("outletId", "string"),
            req("terminalId", "string"),
            req("ownerUserId", "string"),
            req("shiftId", "string"),
            req("seededCatalogCount", "number"),
            req("sessionToken", "string"),
            req("expiresAtMs", "number"),
            req("expiresAt", "string"),
            req("keystoreManifestExists", "boolean"),
            req("recoveryKitFilename", "string"),
            req("recoveryKitContent", "string"),
            req("ownerUser", "StaffUserApiDto"),
            opt("activeShift", "PosShiftDto"),
            opt("storeSettings", "StoreIdentitySettingsApiDto"),
            req("recoveryKeyFormatted", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "OnboardingPreviewModeApiResponseDto",
        extends: None,
        fields: &[req("ok", "boolean"), req("forceWizardPreview", "boolean")],
    },
    TsInterfaceSpec {
        name: "ClusterStatusApiResponseDto",
        extends: None,
        fields: &[
            req("cluster", "ClusterStatusInnerApiDto"),
            req("ipcReadsRouted", "number"),
            req("ipcWritesRouted", "number"),
            req("cipherVersion", "string"),
            req("status", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "ClusterOpenPinApiResponseDto",
        extends: None,
        fields: &[
            req("pairingPin", "string"),
            req("operatingMode", "NetworkOperatingModeApi"),
            req("listenerRunning", "boolean"),
            req("boundPort", "number"),
            req("caCertPem", "string | null"),
            req("caFingerprintSha256", "string | null"),
            req("mdnsActive", "boolean"),
            req("mdnsAdvertisement", "ClusterMdnsAdvertisementApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "ClusterStopApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("operatingMode", "NetworkOperatingModeApi"),
            req("listenerRunning", "boolean"),
        ],
    },
    TsInterfaceSpec {
        name: "ClusterRecoverQuarantineApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("roleState", "ClusterNodeRoleStateApi"),
            req("clusterEpoch", "number"),
            req("leaderTerminalId", "string"),
        ],
    },
    // --- Printer & Auth ---
    TsInterfaceSpec {
        name: "PrinterConfigApiResponseDto",
        extends: None,
        fields: &[
            req("printerConfig", "PrinterHardwareConfigApiDto"),
            req("config", "PrinterHardwareConfigApiDto"),
            req("printers", "DiscoveredSystemPrinterApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "SavePrinterConfigApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("printerConfig", "PrinterHardwareConfigApiDto"),
            req("config", "PrinterHardwareConfigApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "WindowsPrintersListApiResponseDto",
        extends: None,
        fields: &[req("printers", "DiscoveredSystemPrinterApiDto[]")],
    },
    TsInterfaceSpec {
        name: "PrintRawApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            opt("queued", "boolean"),
            req("result", "PrinterDispatchResultApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "PrintCanvasRasterApiResponseDto",
        extends: None,
        fields: &[
            req("packetsCount", "number"),
            req("maxPacketByteLength", "number"),
            req("wireByteLength", "number"),
            req("spoolResult", "SubmitPrintJobResultApiDto"),
            req("hardwareOutcome", "HardwarePrintOutcomeApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "PrinterStateApiResponseDto",
        extends: None,
        fields: &[
            req("ready", "boolean"),
            req("autoFlushedCount", "number"),
            req("requeuedCount", "number"),
            req("pendingQueueLength", "number"),
            req("flushErrors", "string[]"),
        ],
    },
    TsInterfaceSpec {
        name: "TestPrintApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("spoolResult", "SubmitPrintJobResultApiDto"),
            req("dispatch", "PrinterDispatchResultApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "KickDrawerApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            opt("dispatch", "PrinterDispatchResultApiDto"),
            req("outcome", "HardwarePrintOutcomeApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "AuthMeApiResponseDto",
        extends: None,
        fields: &[
            req("authenticated", "boolean"),
            req("user", "StaffUserApiDto | null"),
            req("enforceApiSessionAuth", "boolean"),
        ],
    },
    TsInterfaceSpec {
        name: "PinLoginApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("user", "StaffUserApiDto"),
            req("token", "string"),
            req("sessionToken", "string"),
            req("overrideToken", "string | null"),
            req("overrideScope", "string | null"),
            req("purpose", "'SESSION' | 'OVERRIDE'"),
            req("expiresAtMs", "number"),
            req("expiresAt", "string"),
        ],
    },
    // --- POS Checkout, Slip, Held Bills, Void, Reprint ---
    TsInterfaceSpec {
        name: "SimulateScanApiResponseDto",
        extends: None,
        fields: &[
            req("searchInputTextAfter", "string"),
            req("firstCharRollbackCount", "number"),
            req("decodedBarcode", "string | null"),
            req("addedCartLine", "ItemVariantDto | null"),
        ],
    },
    TsInterfaceSpec {
        name: "ValidateLaoQrApiResponseDto",
        extends: None,
        fields: &[
            req("valid", "boolean"),
            opt("errorReason", "string"),
            opt("normalizedTemplate", "string"),
            opt("merchantAccountTag", "string"),
            opt("merchantName", "string"),
            opt("merchantCity", "string"),
            opt("currencyNumeric", "string"),
            opt("previewPayload", "string"),
            opt("previewCrcHex", "string"),
            opt("previewWholeLakAmount", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "PromptPayQrApiResponseDto",
        extends: None,
        fields: &[
            req("payload", "string"),
            req("crcHex", "string"),
            req("qrScheme", "'PROMPTPAY' | 'LAOQR'"),
            req("promptPayId", "string"),
            req("storeName", "string"),
            req("totalSatang", "number"),
            req("currencyCode", "'THB' | 'LAK'"),
        ],
    },
    TsInterfaceSpec {
        name: "VerifySlipStep1ApiResponseDto",
        extends: None,
        fields: &[
            req("valid", "boolean"),
            req("bankCode", "string"),
            req("bankDisplayNameThai", "string"),
            req("transRefLast4", "string"),
            req("slipTransRefHash", "string"),
            req("expectedAmountFormatted", "string"),
            req("visualPromptThai", "string"),
            opt("errorCode", "'DUPLICATE_SLIP' | 'INVALID_LAO_SLIP' | 'INVALID_BOT_QR'"),
            opt("errorMessageThai", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "CheckoutPrintJobSummaryApiDto",
        extends: None,
        fields: &[
            req("formattedTextLines", "string[]"),
            req("packetsCount", "number"),
            req("maxPacketByteLength", "number"),
            req("widthPx", "number"),
            req("totalHeightPx", "number"),
            req("kickDrawerCommandIncluded", "boolean"),
            req("cutPaperCommandIncluded", "boolean"),
        ],
    },
    TsInterfaceSpec {
        name: "CheckoutApiResponseDto",
        extends: None,
        fields: &[
            req("order", "CheckoutOrderApiDto"),
            req("printJob", "CheckoutPrintJobSummaryApiDto"),
            req("spoolResult", "SubmitPrintJobResultApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "PosOrdersListApiResponseDto",
        extends: None,
        fields: &[req("orders", "SalesOrderHistoryApiDto[]")],
    },
    TsInterfaceSpec {
        name: "HeldBillsListApiResponseDto",
        extends: None,
        fields: &[req("heldBills", "HeldBillRecordDto[]")],
    },
    TsInterfaceSpec {
        name: "HeldBillsMutationApiResponseDto",
        extends: None,
        fields: &[req("ok", "boolean"), req("heldBills", "HeldBillRecordDto[]")],
    },
    TsInterfaceSpec {
        name: "ClaimHeldBillApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("heldBill", "HeldBillRecordDto"),
            req("heldBills", "HeldBillRecordDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "VoidHeldBillItemApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("heldBill", "HeldBillRecordDto | null"),
            req("heldBills", "HeldBillRecordDto[]"),
            req("billVoidedCompletely", "boolean"),
        ],
    },
    TsInterfaceSpec {
        name: "VoidHeldBillApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("heldBills", "HeldBillRecordDto[]"),
            req("voidedBillId", "string"),
            req("cancelledKdsOrderIds", "string[]"),
        ],
    },
    TsInterfaceSpec {
        name: "ReprintApiResponseDto",
        extends: None,
        fields: &[
            req("printJob", "ReprintJobSummaryApiDto"),
            req("spoolResult", "SubmitPrintJobResultApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "VoidOrderApiResponseDto",
        extends: None,
        fields: &[
            req("salesOrderId", "string"),
            req("receiptNumber", "string"),
            req("refundedTotalSatang", "number"),
            req("reversedLedgerEntries", "VoidReversedLedgerEntryApiDto[]"),
        ],
    },
    // --- Catalog, Modifiers, BOM & KDS ---
    TsInterfaceSpec {
        name: "SaveVariantImageApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("variantId", "string"),
            req("imageUrl", "string | null"),
        ],
    },
    TsInterfaceSpec {
        name: "CatalogVariantsListApiResponseDto",
        extends: None,
        fields: &[req("variants", "CatalogVariantDetailApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertVariantApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("variant", "CatalogVariantDetailApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "DeleteVariantApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("variantId", "string"),
            req("mode", "'HARD_DELETED' | 'ARCHIVED_SAFE'"),
            req("result", "{ variantId: string; mode: 'HARD_DELETED' | 'ARCHIVED_SAFE' }"),
        ],
    },
    TsInterfaceSpec {
        name: "CategoriesListApiResponseDto",
        extends: None,
        fields: &[req("categories", "CategoryApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertCategoryApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("category", "CategoryApiDto"),
            req("categories", "CategoryApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "DeleteCategoryApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("deletedCategoryId", "string"),
            req("categories", "CategoryApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "SuppliersListApiResponseDto",
        extends: None,
        fields: &[req("suppliers", "SupplierApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertSupplierApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("supplier", "SupplierApiDto"),
            req("suppliers", "SupplierApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "ModifierGroupsListApiResponseDto",
        extends: None,
        fields: &[req("modifierGroups", "ModifierGroupWithItemsApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertModifierGroupApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("group", "ModifierGroupWithItemsApiDto"),
            req("modifierGroups", "ModifierGroupWithItemsApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "ModifierGroupsMutationApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("modifierGroups", "ModifierGroupWithItemsApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "UpsertModifierItemApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("modifier", "ModifierDto"),
            req("modifierGroups", "ModifierGroupWithItemsApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "BomEdgesListApiResponseDto",
        extends: None,
        fields: &[req("bomEdges", "BomEdgeDto[]")],
    },
    TsInterfaceSpec {
        name: "BomEdgesMutationApiResponseDto",
        extends: None,
        fields: &[req("ok", "boolean"), req("bomEdges", "BomEdgeDto[]")],
    },
    TsInterfaceSpec {
        name: "KdsTicketsListApiResponseDto",
        extends: None,
        fields: &[req("tickets", "KdsTicketApiDto[]")],
    },
    TsInterfaceSpec {
        name: "AckKdsOrderApiResponseDto",
        extends: None,
        fields: &[
            req("kitchenOrderId", "string"),
            req("newStatus", "string"),
            req("lastAckedKdsSeq", "number"),
        ],
    },
    // --- Warehouse & Barcode Labels ---
    TsInterfaceSpec {
        name: "PoPreviewApiResponseDto",
        extends: None,
        fields: &[req("lines", "PoReceivePreviewLineApiDto[]")],
    },
    TsInterfaceSpec {
        name: "PoHistoryApiResponseDto",
        extends: None,
        fields: &[req("purchaseOrders", "PurchaseOrderHistoryApiDto[]")],
    },
    TsInterfaceSpec {
        name: "OutletsListApiResponseDto",
        extends: None,
        fields: &[req("outlets", "OutletApiDto[]")],
    },
    TsInterfaceSpec {
        name: "RegisterOutletApiResponseDto",
        extends: None,
        fields: &[req("ok", "boolean"), req("outlets", "OutletApiDto[]")],
    },
    TsInterfaceSpec {
        name: "TransferHistoryApiResponseDto",
        extends: None,
        fields: &[
            req("transfers", "TransferOrderHistoryApiDto[]"),
            req("outlets", "OutletApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "WarehouseLedgerApiResponseDto",
        extends: None,
        fields: &[
            req("ledger", "InventoryLedgerEntryApiDto[]"),
            req("transactions", "InventoryLedgerEntryApiDto[]"),
            req("invariant", "LedgerConservationResultApiDto | null"),
        ],
    },
    TsInterfaceSpec {
        name: "BarcodeLabelConfigApiResponseDto",
        extends: None,
        fields: &[
            req("barcodeLabelConfig", "BarcodeLabelPrinterConfigDto"),
            req("config", "BarcodeLabelPrinterConfigDto"),
        ],
    },
    TsInterfaceSpec {
        name: "SaveBarcodeLabelConfigApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("barcodeLabelConfig", "BarcodeLabelPrinterConfigDto"),
            req("config", "BarcodeLabelPrinterConfigDto"),
        ],
    },
    TsInterfaceSpec {
        name: "GenerateEan13ApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("barcode", "string"),
            req("countryCode", "CountryCode"),
        ],
    },
    TsInterfaceSpec {
        name: "PrintBarcodeLabelsApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("protocol", "'TSPL' | 'ZPL' | 'ESC_POS'"),
            req("targetMode", "BarcodeLabelTargetMode"),
            req("mode", "BarcodeLabelTargetMode"),
            req("transportMode", "string"),
            req("totalItemsCount", "number"),
            req("totalLabelsCount", "number"),
            req("framesCount", "number"),
            req("packetsCount", "number"),
            req("maxPacketByteLength", "number"),
            req("wireByteLength", "number"),
            req("bytesWritten", "number"),
            req("bytesSent", "number"),
            req("dispatchedToHardware", "boolean"),
        ],
    },
    // --- Shift, Reports, Settings, USB Backup & UPS ---
    TsInterfaceSpec {
        name: "OpenShiftApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("shift", "RedactablePosShiftApiDto | null"),
        ],
    },
    TsInterfaceSpec {
        name: "ActiveShiftApiResponseDto",
        extends: None,
        fields: &[req("shift", "RedactablePosShiftApiDto | null")],
    },
    TsInterfaceSpec {
        name: "ShiftHistoryApiResponseDto",
        extends: None,
        fields: &[req("shifts", "RedactablePosShiftApiDto[]")],
    },
    TsInterfaceSpec {
        name: "CashMovementApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("movement", "DrawerMovementApiDto"),
            req("activeShift", "RedactablePosShiftApiDto | null"),
            req("drawerMovements", "DrawerMovementApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "CashMovementsListApiResponseDto",
        extends: None,
        fields: &[req("movements", "DrawerMovementApiDto[]")],
    },
    TsInterfaceSpec {
        name: "CloseBlindDropApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("shift", "PosShiftDto"),
            req("closedShift", "PosShiftDto"),
            req("zReport", "ZReportApiDto"),
            req("usbBackup", "UsbBackupExportResultApiDto | null"),
            req("usedFallbackLocal", "boolean"),
            req("backupWarningThai", "string | null"),
            req("usbBackupConfig", "UsbBackupConfigStatusApiDto | null"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "CloseAndReopenShiftApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("closedShift", "PosShiftDto"),
            req("zReport", "ZReportApiDto"),
            req("usbBackup", "UsbBackupExportResultApiDto | null"),
            req("backupWarningThai", "string | null"),
            req("usbBackupConfig", "UsbBackupConfigStatusApiDto"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "SimulateYankUsbApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("corruptFilename", "string"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
            req("message", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "ReportsBundleApiResponseDto",
        extends: None,
        fields: &[
            req("zReport", "ZReportApiDto | null"),
            req("abbReport", "AbbReportApiDto | null"),
            req("valuationReport", "ValuationReportApiDto | null"),
            req("marginReport", "MarginReportApiDto | null"),
            req("shiftsHistory", "RedactablePosShiftApiDto[]"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "AuditLogsApiResponseDto",
        extends: None,
        fields: &[req("auditLogs", "SecurityAuditLogEntryApiDto[]")],
    },
    TsInterfaceSpec {
        name: "StoreSettingsApiResponseDto",
        extends: None,
        fields: &[req("settings", "StoreIdentitySettingsApiDto")],
    },
    TsInterfaceSpec {
        name: "UpdateStoreSettingsApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("storeSettings", "StoreIdentitySettingsApiDto"),
            req("settings", "StoreIdentitySettingsApiDto"),
            req("fiscalConfig", "FiscalConfigDto | null"),
        ],
    },
    TsInterfaceSpec {
        name: "FiscalConfigApiResponseDto",
        extends: None,
        fields: &[req("fiscalConfig", "FiscalConfigDto")],
    },
    TsInterfaceSpec {
        name: "UpdateFiscalConfigApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("fiscalConfig", "FiscalConfigDto"),
        ],
    },
    TsInterfaceSpec {
        name: "SwitchProfileApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("activeProfile", "BusinessProfile"),
            req("businessProfile", "BusinessProfile"),
            req("hmacSignatureHex", "string | null"),
            req("featureFlags", "ProfileFeatureFlagsApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "StaffUsersListApiResponseDto",
        extends: None,
        fields: &[req("staffUsers", "StaffUserApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertStaffUserApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("user", "StaffUserApiDto"),
            req("staffUsers", "StaffUserApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "UsbBackupConfigAndFilesApiResponseDto",
        extends: None,
        fields: &[
            req("config", "UsbBackupConfigStatusApiDto"),
            req("files", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "SaveUsbBackupConfigApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("config", "UsbBackupConfigStatusApiDto"),
            req("usbBackupConfig", "UsbBackupConfigStatusApiDto"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "UsbDrivesListApiResponseDto",
        extends: None,
        fields: &[
            req("drives", "DiscoveredStorageDriveApiDto[]"),
            req("usbBackupConfig", "UsbBackupConfigStatusApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "ExportUsbBackupApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("usbBackup", "UsbBackupExportResultApiDto"),
            req("usedFallbackLocal", "boolean"),
            req("backupWarningThai", "string | null"),
            req("usbBackupConfig", "UsbBackupConfigStatusApiDto"),
            req("usbBackups", "UsbBackupFileApiDto[]"),
            req("files", "UsbBackupFileApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "UsbBackupFilesListApiResponseDto",
        extends: None,
        fields: &[req("files", "UsbBackupFileApiDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsStateGetApiResponseDto",
        extends: None,
        fields: &[
            req("protectionState", "UpsProtectionStateApi"),
            req("isWriteLocked", "boolean"),
            req("checkpointCount", "number"),
            req("alertBanner", "UpsAlertBannerApiDto"),
            req("upsBanner", "UpsAlertBannerApiDto"),
        ],
    },
    TsInterfaceSpec {
        name: "UpsStatePostApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("protectionState", "UpsProtectionStateApi"),
            req("isWriteLocked", "boolean"),
            req("checkpointCount", "number"),
            req("alertBanner", "UpsAlertBannerApiDto"),
            req("upsBanner", "UpsAlertBannerApiDto"),
        ],
    },
    // --- Guest QR, Cloud Companion & Auto-Update ---
    TsInterfaceSpec {
        name: "QrOrderingStatusApiResponseDto",
        extends: None,
        fields: &[
            req("config", "QrOrderingConfigDto"),
            req("status", "QrOrderingRuntimeStatusDto"),
            req("wifiQrPayload", "string"),
            req("tableSessions", "TableQrSessionDto[]"),
            req("orders", "GuestOrderRecordDto[]"),
            req("serviceCalls", "GuestServiceCallDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrOrderingConfigUpdateApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("config", "QrOrderingConfigDto"),
            req("status", "QrOrderingRuntimeStatusDto"),
            req("tableSessions", "TableQrSessionDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrNfcTagsApiResponseDto",
        extends: None,
        fields: &[
            req("config", "QrOrderingConfigDto"),
            req("status", "QrOrderingRuntimeStatusDto"),
            req("wifiOnlyWscBase64", "string | null"),
            req("tags", "NfcTableTagPackageDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrBrandAssetApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("kind", "'LOGO' | 'HERO'"),
            req("filename", "string | null"),
            req("imageUrl", "string | null"),
            req("config", "QrOrderingConfigDto"),
            req("status", "QrOrderingRuntimeStatusDto"),
            req("tableSessions", "TableQrSessionDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrBrandPreviewApiResponseDto",
        extends: None,
        fields: &[req("ok", "boolean"), req("html", "string")],
    },
    TsInterfaceSpec {
        name: "QrTableSessionsListApiResponseDto",
        extends: None,
        fields: &[req("sessions", "TableQrSessionDto[]")],
    },
    TsInterfaceSpec {
        name: "QrOpenTableSessionApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("session", "TableQrSessionDto"),
            req("tableSessions", "TableQrSessionDto[]"),
            req("qrUrl", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "QrRevokeTableSessionApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("revoked", "boolean"),
            req("revokedCount", "number"),
            req("tableSessions", "TableQrSessionDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrGuestOrdersListApiResponseDto",
        extends: None,
        fields: &[
            req("orders", "GuestOrderRecordDto[]"),
            req("pendingCount", "number"),
            req("tableSessions", "TableQrSessionDto[]"),
            req("status", "QrOrderingRuntimeStatusDto"),
            req("serviceCalls", "GuestServiceCallDto[]"),
            req("pendingServiceCallsCount", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "QrAcceptGuestOrderApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("orders", "GuestOrderRecordDto[]"),
            req("heldBills", "HeldBillRecordDto[]"),
            req("kdsTickets", "KdsTicketApiDto[]"),
            req("order", "GuestOrderRecordDto"),
            req("heldBillId", "string"),
            req("kdsSequenceIds", "number[]"),
            req(
                "result",
                "{ order: GuestOrderRecordDto; heldBillId: string; kdsSequenceIds: number[] }",
            ),
        ],
    },
    TsInterfaceSpec {
        name: "QrRejectGuestOrderApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("order", "GuestOrderRecordDto"),
            req("orders", "GuestOrderRecordDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "QrServiceCallsListApiResponseDto",
        extends: None,
        fields: &[req("serviceCalls", "GuestServiceCallDto[]")],
    },
    TsInterfaceSpec {
        name: "QrAckServiceCallApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("call", "GuestServiceCallDto"),
            req("serviceCalls", "GuestServiceCallDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudStatusApiResponseDto",
        extends: None,
        fields: &[
            req("status", "CloudCompanionStatusDto"),
            req("recentOutbox", "CloudOutboxRecordDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudConfigUpdateApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("config", "CloudCompanionConfigDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudOutboxListApiResponseDto",
        extends: None,
        fields: &[req("records", "CloudOutboxRecordDto[]")],
    },
    TsInterfaceSpec {
        name: "CloudPairingStartApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("pairing", "CloudPairingStartResponseDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudPairingPollApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("poll", "CloudPairingPollResponseDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudFlushApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("result", "FlushOutboxResultApiDto"),
            req("flushResult", "FlushOutboxResultApiDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudTestAlertApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("enqueued", "boolean"),
            req("flushResult", "FlushOutboxResultApiDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "CloudDisconnectApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "UpdateCheckApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("checkResult", "AutoUpdateCheckResultDto"),
            req("result", "AutoUpdateCheckResultDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    TsInterfaceSpec {
        name: "UpdateApplyApiResponseDto",
        extends: None,
        fields: &[
            req("ok", "boolean"),
            req("applyResult", "AutoUpdateApplyResultDto"),
            req("result", "AutoUpdateApplyResultDto"),
            req("status", "CloudCompanionStatusDto"),
        ],
    },
    // --- Staff Scanner ---
    TsInterfaceSpec {
        name: "StaffScannerStateApiResponseDto",
        extends: None,
        fields: &[
            req("config", "StaffScannerConfigDto"),
            req("status", "StaffScannerRuntimeStatusDto"),
            req("devices", "StaffPairedDeviceDto[]"),
            req("drafts", "StaffProductDraftDto[]"),
            req("pendingCount", "number"),
            req("masterDictionaryCount", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "StaffScannerOkStateApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[req("ok", "boolean")],
    },
    TsInterfaceSpec {
        name: "StaffScannerRevokeDeviceApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[req("ok", "boolean"), req("device", "StaffPairedDeviceDto")],
    },
    TsInterfaceSpec {
        name: "StaffScannerImportCsvApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[
            req("ok", "boolean"),
            req("importedCount", "number"),
            req("totalCount", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "StaffScannerApproveDraftApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[
            req("ok", "boolean"),
            req("draft", "StaffProductDraftDto"),
            req("variant", "CatalogVariantDetailApiDto"),
            opt("imageSaveWarning", "string"),
        ],
    },
    TsInterfaceSpec {
        name: "StaffScannerApproveAllApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[
            req("ok", "boolean"),
            req("approvedCount", "number"),
            req("errors", "Array<{ draftId: string; error: string }>"),
        ],
    },
    TsInterfaceSpec {
        name: "StaffScannerRejectDraftApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[req("ok", "boolean"), req("draft", "StaffProductDraftDto")],
    },
    TsInterfaceSpec {
        name: "StaffScannerDeleteDraftApiResponseDto",
        extends: Some("StaffScannerStateApiResponseDto"),
        fields: &[req("ok", "boolean"), req("removed", "boolean")],
    },
    // --- Construction B2B Suite ---
    TsInterfaceSpec {
        name: "ConstructionBootstrapApiResponseDto",
        extends: None,
        fields: &[
            req("specs", "VariantConstructionSpecDto[]"),
            req("uomPacks", "VariantUomPackDto[]"),
            req("priceTiers", "VariantPriceTierDto[]"),
            req("customers", "CustomerDto[]"),
            req("projects", "CustomerProjectDto[]"),
            req("pendingPickups", "VariantPendingCustomerPickupDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "UpsertConstructionSpecApiResponseDto",
        extends: None,
        fields: &[req("spec", "VariantConstructionSpecDto")],
    },
    TsInterfaceSpec {
        name: "UpsertUomPackApiResponseDto",
        extends: None,
        fields: &[
            req("pack", "VariantUomPackDto"),
            req("uomPacks", "VariantUomPackDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "PriceTiersListApiResponseDto",
        extends: None,
        fields: &[req("priceTiers", "VariantPriceTierDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertPriceTierApiResponseDto",
        extends: None,
        fields: &[
            req("tier", "VariantPriceTierDto"),
            req("priceTiers", "VariantPriceTierDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "BulkPriceUpdateApiResponseDto",
        extends: None,
        fields: &[req("result", "BulkPriceUpdateResultDto")],
    },
    TsInterfaceSpec {
        name: "CustomersListApiResponseDto",
        extends: None,
        fields: &[req("customers", "CustomerDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertCustomerApiResponseDto",
        extends: None,
        fields: &[
            req("customer", "CustomerDto"),
            req("customers", "CustomerDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "CustomerArSummaryApiResponseDto",
        extends: None,
        fields: &[req("summary", "CustomerArSummaryDto")],
    },
    TsInterfaceSpec {
        name: "ProjectsListApiResponseDto",
        extends: None,
        fields: &[req("projects", "CustomerProjectDto[]")],
    },
    TsInterfaceSpec {
        name: "UpsertProjectApiResponseDto",
        extends: None,
        fields: &[
            req("project", "CustomerProjectDto"),
            req("projects", "CustomerProjectDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "EstimateAreaApiResponseDto",
        extends: None,
        fields: &[req("estimate", "MaterialEstimatorResultDto")],
    },
    TsInterfaceSpec {
        name: "SerialTintSearchApiResponseDto",
        extends: None,
        fields: &[req("matches", "SerialLotTintHistoryApiDto[]")],
    },
    TsInterfaceSpec {
        name: "PendingPickupsApiResponseDto",
        extends: None,
        fields: &[req("pendingPickups", "VariantPendingCustomerPickupDto[]")],
    },
    TsInterfaceSpec {
        name: "QuotationApiResponseDto",
        extends: None,
        fields: &[req("quotation", "QuotationDto")],
    },
    TsInterfaceSpec {
        name: "RemainingDeliveriesApiResponseDto",
        extends: None,
        fields: &[req("remainingLines", "OrderLineRemainingDeliveryDto[]")],
    },
    TsInterfaceSpec {
        name: "DeliveryApiResponseDto",
        extends: None,
        fields: &[req("delivery", "DeliveryOrderDto")],
    },
    TsInterfaceSpec {
        name: "ArInvoicesListApiResponseDto",
        extends: None,
        fields: &[req("invoices", "ArInvoiceDto[]")],
    },
    TsInterfaceSpec {
        name: "ArPaymentsListApiResponseDto",
        extends: None,
        fields: &[req("payments", "ArPaymentDto[]")],
    },
    TsInterfaceSpec {
        name: "ArPaymentApiResponseDto",
        extends: None,
        fields: &[req("payment", "ArPaymentDto")],
    },
    TsInterfaceSpec {
        name: "ArPaymentReversalApiResponseDto",
        extends: None,
        fields: &[req("reversal", "ArPaymentDto")],
    },
    TsInterfaceSpec {
        name: "ArStatementsListApiResponseDto",
        extends: None,
        fields: &[req("statements", "ArBillingStatementDto[]")],
    },
    TsInterfaceSpec {
        name: "ArStatementApiResponseDto",
        extends: None,
        fields: &[req("statement", "ArBillingStatementDto")],
    },
    TsInterfaceSpec {
        name: "ArAgingApiResponseDto",
        extends: None,
        fields: &[req("aging", "ArAgingReportDto")],
    },
    TsInterfaceSpec {
        name: "SalesReturnApiResponseDto",
        extends: None,
        fields: &[req("salesReturn", "SalesReturnDto")],
    },
    TsInterfaceSpec {
        name: "SalesReturnReversalApiResponseDto",
        extends: None,
        fields: &[req("reversal", "SalesReturnDto")],
    },
    TsInterfaceSpec {
        name: "UomPacksListApiResponseDto",
        extends: None,
        fields: &[req("uomPacks", "VariantUomPackDto[]")],
    },
    TsInterfaceSpec {
        name: "UomPackByBarcodeApiResponseDto",
        extends: None,
        fields: &[req("pack", "VariantUomPackDto | null")],
    },
    TsInterfaceSpec {
        name: "QuotationsListApiResponseDto",
        extends: None,
        fields: &[req("quotations", "QuotationDto[]")],
    },
    TsInterfaceSpec {
        name: "DeliveriesListApiResponseDto",
        extends: None,
        fields: &[req("deliveries", "DeliveryOrderDto[]")],
    },
    TsInterfaceSpec {
        name: "SalesReturnsListApiResponseDto",
        extends: None,
        fields: &[req("salesReturns", "SalesReturnDto[]")],
    },
    // --- Warehouse Core-Engine Direct Results ---
    TsInterfaceSpec {
        name: "PoReceiveApiResponseDto",
        extends: None,
        fields: &[
            req("purchaseOrderId", "string"),
            req("poNumber", "string"),
            req("totalLandedCostSatang", "number"),
            req("totalAllocatedLandedMicroBaht", "number"),
            req("lines", "PoReceivePreviewLineApiDto[]"),
        ],
    },
    TsInterfaceSpec {
        name: "PrepBuildApiResponseDto",
        extends: None,
        fields: &[
            req("compositeVariantId", "string"),
            req("builtQtyMilli", "number"),
            req("batchUnitCostMicroBaht", "number"),
            req("newCompositeStockMilli", "number"),
            req("newCompositeMacMicroBaht", "number"),
            req(
                "consumedComponents",
                "Array<{ componentVariantId: string; consumedQtyMilli: number; componentCostMicroBaht: number }>",
            ),
        ],
    },
    TsInterfaceSpec {
        name: "BomPreviewApiResponseDto",
        extends: None,
        fields: &[
            req("compositeVariantId", "string"),
            req("itemName", "string"),
            req("priceSatang", "number"),
            req("totalCogsMicroBaht", "number"),
            req("grossMarginSatang", "number"),
            req(
                "deductions",
                "Array<{ variantId: string; transactionType: string; quantityChangeMilli: number; unitCostMicroBaht: number; lineCogsMicroBaht: number }>",
            ),
        ],
    },
    TsInterfaceSpec {
        name: "StockAdjustApiResponseDto",
        extends: None,
        fields: &[
            req("stockBeforeMilli", "number"),
            req("stockAfterMilli", "number"),
            req("unitCostMicroBaht", "number"),
        ],
    },
    TsInterfaceSpec {
        name: "InventoryCountApiResponseDto",
        extends: None,
        fields: &[
            req("inventoryCountId", "string"),
            req("countNumber", "string"),
            req("outletId", "string"),
            req("totalVarianceSatang", "number"),
            req(
                "lines",
                "Array<{ variantId: string; expectedStockMilli: number; countedStockMilli: number; varianceMilli: number; snapshotUnitCostMicroBaht: number; varianceCostSatang: number }>",
            ),
        ],
    },
    TsInterfaceSpec {
        name: "TransferDispatchApiResponseDto",
        extends: None,
        fields: &[
            req("transferOrderId", "string"),
            req("transferNumber", "string"),
            req("sourceOutletId", "string"),
            req("destinationOutletId", "string"),
            req("status", "string"),
            req(
                "dispatchedItems",
                "Array<{ variantId: string; quantityMilli: number; transferUnitCostMicroBaht: number; sourceStockAfterMilli: number }>",
            ),
        ],
    },
    TsInterfaceSpec {
        name: "TransferReceiveApiResponseDto",
        extends: None,
        fields: &[
            req("transferOrderId", "string"),
            req("transferNumber", "string"),
            req("destinationOutletId", "string"),
            req("status", "string"),
            req(
                "receivedItems",
                "Array<{ variantId: string; quantityMilli: number; transferUnitCostMicroBaht: number; destinationStockAfterMilli: number; destinationMacAfterMicroBaht: number }>",
            ),
        ],
    },
];

pub const API_ENDPOINTS: &[TsEndpointSpec] = &[
    TsEndpointSpec { route_key: "GET /api/health", res_type: "HealthApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/onboarding/status", res_type: "OnboardingStatusApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/onboarding/complete", res_type: "OnboardingCompleteApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/onboarding/preview-wizard", res_type: "OnboardingPreviewModeApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/cluster/status", res_type: "ClusterStatusApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/cluster/open-pin", res_type: "ClusterOpenPinApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/cluster/stop", res_type: "ClusterStopApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/cluster/recover-quarantine", res_type: "ClusterRecoverQuarantineApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/printer/config", res_type: "PrinterConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/printer/config", res_type: "SavePrinterConfigApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/printer/windows-list", res_type: "WindowsPrintersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/printer/print-raw", res_type: "PrintRawApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/hal/print-canvas-raster", res_type: "PrintCanvasRasterApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/hal/printer-state", res_type: "PrinterStateApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/printer/test-print", res_type: "TestPrintApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/hal/kick-drawer", res_type: "KickDrawerApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/auth/me", res_type: "AuthMeApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/auth/pin-login", res_type: "PinLoginApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/auth/logout", res_type: "OkResponseDto" },
    TsEndpointSpec { route_key: "POST /api/hal/simulate-scan", res_type: "SimulateScanApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/validate-laoqr-template", res_type: "ValidateLaoQrApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/promptpay-qr", res_type: "PromptPayQrApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/verify-slip-step1", res_type: "VerifySlipStep1ApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/checkout", res_type: "CheckoutApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/pos/orders", res_type: "PosOrdersListApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/pos/held-bills", res_type: "HeldBillsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/held-bills", res_type: "HeldBillsMutationApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/pos/held-bills", res_type: "VoidHeldBillApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/held-bills/claim", res_type: "ClaimHeldBillApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/held-bills/release", res_type: "HeldBillsMutationApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/held-bills/void-item", res_type: "VoidHeldBillItemApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/held-bills/void", res_type: "VoidHeldBillApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/reprint", res_type: "ReprintApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/pos/void", res_type: "VoidOrderApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/variant-image", res_type: "SaveVariantImageApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/catalog/variants", res_type: "CatalogVariantsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/variant", res_type: "UpsertVariantApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/catalog/variant", res_type: "DeleteVariantApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/catalog/categories", res_type: "CategoriesListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/category", res_type: "UpsertCategoryApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/catalog/category", res_type: "DeleteCategoryApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/catalog/suppliers", res_type: "SuppliersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/supplier", res_type: "UpsertSupplierApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/catalog/modifier-groups", res_type: "ModifierGroupsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/modifier-group", res_type: "UpsertModifierGroupApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/catalog/modifier-group", res_type: "ModifierGroupsMutationApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/catalog/modifier", res_type: "UpsertModifierItemApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/catalog/modifier", res_type: "ModifierGroupsMutationApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/bom-edge", res_type: "BomEdgesListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/bom-edge", res_type: "BomEdgesMutationApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/warehouse/bom-edge", res_type: "BomEdgesMutationApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/kds/tickets", res_type: "KdsTicketsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/kds/bump", res_type: "AckKdsOrderApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/po-preview", res_type: "PoPreviewApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/receive-po", res_type: "PoReceiveApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/po-history", res_type: "PoHistoryApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/build-prep", res_type: "PrepBuildApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/bom-preview", res_type: "BomPreviewApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/adjust-stock", res_type: "StockAdjustApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/stocktake", res_type: "InventoryCountApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/outlets", res_type: "OutletsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/outlet", res_type: "RegisterOutletApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/transfers", res_type: "TransferHistoryApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/transfer-dispatch", res_type: "TransferDispatchApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/transfer-receive", res_type: "TransferReceiveApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/ledger", res_type: "WarehouseLedgerApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/conservation-check", res_type: "LedgerConservationResultApiDto" },
    TsEndpointSpec { route_key: "GET /api/warehouse/barcode-label-config", res_type: "BarcodeLabelConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/barcode-label-config", res_type: "SaveBarcodeLabelConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/barcode-labels/generate-ean13", res_type: "GenerateEan13ApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/warehouse/print-barcode-labels", res_type: "PrintBarcodeLabelsApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/shift/open", res_type: "OpenShiftApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/shift/active", res_type: "ActiveShiftApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/shift/history", res_type: "ShiftHistoryApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/shift/cash-movement", res_type: "CashMovementApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/shift/cash-movements", res_type: "CashMovementsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/shift/close-blind-drop", res_type: "CloseBlindDropApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/shift/close-and-reopen", res_type: "CloseAndReopenShiftApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/shift/simulate-yank-usb", res_type: "SimulateYankUsbApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/reports", res_type: "ReportsBundleApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/security/audit-logs", res_type: "AuditLogsApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/settings/store", res_type: "StoreSettingsApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/store", res_type: "UpdateStoreSettingsApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/settings/fiscal", res_type: "FiscalConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/fiscal", res_type: "UpdateFiscalConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/locale", res_type: "UpdateFiscalConfigApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/profile/switch", res_type: "SwitchProfileApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/auth/users", res_type: "StaffUsersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/auth/users", res_type: "UpsertStaffUserApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/usb-backup/config", res_type: "UsbBackupConfigAndFilesApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/usb-backup/config", res_type: "SaveUsbBackupConfigApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/usb-backup/drives", res_type: "UsbDrivesListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/usb-backup/run-now", res_type: "ExportUsbBackupApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/usb-backup/files", res_type: "UsbBackupFilesListApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/hal/ups-state", res_type: "UpsStateGetApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/hal/ups-state", res_type: "UpsStatePostApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/qr-ordering/config", res_type: "QrOrderingStatusApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/config", res_type: "QrOrderingConfigUpdateApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/qr-ordering/nfc-tags", res_type: "QrNfcTagsApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/brand-image", res_type: "QrBrandAssetApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/brand-preview", res_type: "QrBrandPreviewApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/qr-ordering/table-sessions", res_type: "QrTableSessionsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/table-session", res_type: "QrOpenTableSessionApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/qr-ordering/table-session", res_type: "QrRevokeTableSessionApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/qr-ordering/orders", res_type: "QrGuestOrdersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/orders/accept", res_type: "QrAcceptGuestOrderApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/orders/reject", res_type: "QrRejectGuestOrderApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/qr-ordering/service-calls", res_type: "QrServiceCallsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/qr-ordering/service-calls/ack", res_type: "QrAckServiceCallApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/settings/cloud-companion", res_type: "CloudStatusApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion", res_type: "CloudConfigUpdateApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/cloud/outbox", res_type: "CloudOutboxListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion/pair-start", res_type: "CloudPairingStartApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion/pair-poll", res_type: "CloudPairingPollApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion/flush", res_type: "CloudFlushApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion/test-alert", res_type: "CloudTestAlertApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/cloud-companion/revoke", res_type: "CloudDisconnectApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/auto-update/check", res_type: "UpdateCheckApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/settings/auto-update/apply", res_type: "UpdateApplyApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/staff-scanner/state", res_type: "StaffScannerStateApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/config", res_type: "StaffScannerOkStateApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/rotate-pairing", res_type: "StaffScannerOkStateApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/devices/revoke", res_type: "StaffScannerRevokeDeviceApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/master-catalog/import", res_type: "StaffScannerImportCsvApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/master-catalog/clear", res_type: "StaffScannerOkStateApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/drafts/approve", res_type: "StaffScannerApproveDraftApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/drafts/approve-all", res_type: "StaffScannerApproveAllApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/staff-scanner/drafts/reject", res_type: "StaffScannerRejectDraftApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/staff-scanner/drafts/:draft_id", res_type: "StaffScannerDeleteDraftApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/bootstrap", res_type: "ConstructionBootstrapApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/specs", res_type: "UpsertConstructionSpecApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/uom-packs", res_type: "UomPacksListApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/uom-packs?barcode", res_type: "UomPackByBarcodeApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/uom-packs", res_type: "UpsertUomPackApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/construction/uom-packs", res_type: "OkResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/price-tiers", res_type: "PriceTiersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/price-tiers", res_type: "UpsertPriceTierApiResponseDto" },
    TsEndpointSpec { route_key: "DELETE /api/construction/price-tiers", res_type: "OkResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/bulk-price-update", res_type: "BulkPriceUpdateApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/customers", res_type: "CustomersListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/customers", res_type: "UpsertCustomerApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/customers/ar-summary", res_type: "CustomerArSummaryApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/projects", res_type: "ProjectsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/projects", res_type: "UpsertProjectApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/estimate-area", res_type: "EstimateAreaApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/serial-tint-search", res_type: "SerialTintSearchApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/pending-pickups", res_type: "PendingPickupsApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/quotations", res_type: "QuotationsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/quotations", res_type: "QuotationApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/quotations/status", res_type: "QuotationApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/deliveries/remaining", res_type: "RemainingDeliveriesApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/deliveries", res_type: "DeliveriesListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/deliveries", res_type: "DeliveryApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/deliveries/status", res_type: "DeliveryApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/ar/invoices", res_type: "ArInvoicesListApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/ar/payments", res_type: "ArPaymentsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/ar/payments", res_type: "ArPaymentApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/ar/payments/reverse", res_type: "ArPaymentReversalApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/ar/statements", res_type: "ArStatementsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/ar/statements", res_type: "ArStatementApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/ar/aging", res_type: "ArAgingApiResponseDto" },
    TsEndpointSpec { route_key: "GET /api/construction/returns", res_type: "SalesReturnsListApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/returns", res_type: "SalesReturnApiResponseDto" },
    TsEndpointSpec { route_key: "POST /api/construction/returns/reverse", res_type: "SalesReturnReversalApiResponseDto" },
];

const GENERATED_PREAMBLE: &str = r#"// AUTO-GENERATED BY rube-app-server::api_contracts::ts_codegen — DO NOT EDIT BY HAND.
// Regenerate via: npm run sync:contracts

import type { TaxMode } from './fixed-point.ts';
import type {
  CountryCode,
  FiscalConfigDto,
  FxCashTenderDetailDto,
} from './currency.ts';
import type {
  BomEdgeDto,
  BusinessProfile,
  CheckoutOrderRequest,
  HeldBillRecordDto,
  ItemVariantDto,
  ModifierDto,
  PosShiftDto,
  UserRole,
} from './ipc-commands.ts';
import type {
  GuestOrderRecordDto,
  GuestServiceCallDto,
  NfcTableTagPackageDto,
  QrOrderingConfigDto,
  QrOrderingRuntimeStatusDto,
  TableQrSessionDto,
} from './qr-ordering.ts';
import type {
  StaffPairedDeviceDto,
  StaffProductDraftDto,
  StaffScannerConfigDto,
  StaffScannerRuntimeStatusDto,
} from './staff-scanner.ts';
import type {
  BarcodeLabelPrinterConfigDto,
  BarcodeLabelTargetMode,
} from './barcode-printing.ts';
import type {
  AutoUpdateApplyResultDto,
  AutoUpdateCheckResultDto,
  CloudCompanionConfigDto,
  CloudCompanionStatusDto,
  CloudOutboxRecordDto,
  CloudPairingPollResponseDto,
  CloudPairingStartResponseDto,
} from './cloud-companion.ts';
import type {
  ArAgingReportDto,
  ArBillingStatementDto,
  ArInvoiceDto,
  ArPaymentDto,
  BulkPriceUpdateResultDto,
  CustomerArSummaryDto,
  CustomerDto,
  CustomerProjectDto,
  DeliveryOrderDto,
  MaterialEstimatorResultDto,
  OrderLineRemainingDeliveryDto,
  QuotationDto,
  SalesOrderConstructionSummaryDto,
  SalesReturnDto,
  VariantConstructionSpecDto,
  VariantPendingCustomerPickupDto,
  VariantPriceTierDto,
  VariantUomPackDto,
} from './construction.ts';

export type UpsProtectionStateApi =
  | 'NORMAL_AC_ONLINE'
  | 'ON_BATTERY_CHECKPOINT_TRIGGERED'
  | 'LOW_POWER_READ_ONLY_LOCK';

export type NetworkOperatingModeApi =
  | 'STANDALONE_IPC_ONLY'
  | 'MULTI_TERMINAL_LAN_CLUSTER';

export type ClusterNodeRoleStateApi =
  | 'ACTIVE_LEADER'
  | 'WARM_STANDBY_FOLLOWER'
  | 'READ_ONLY_QUARANTINE';

export type PrinterTransportModeApi =
  | 'SIMULATED_MEMORY'
  | 'LAN_TCP_9100'
  | 'WINDOWS_RAW_USB'
  | 'BROWSER_PRINT_DIALOG';

export interface PrinterHardwareConfigApiDto {
  mode: PrinterTransportModeApi;
  tcpHost: string;
  tcpPort: number;
  windowsPrinterName: string;
  paperWidthMm: 80 | 58;
  autoKickDrawerOnCash: boolean;
}

export interface DiscoveredSystemPrinterApiDto {
  name: string;
  portName: string;
  isDefault: boolean;
  printerStatus: string;
}

export interface PrinterDispatchResultApiDto {
  transport?: string | undefined;
  target?: string | undefined;
  printerName?: string | undefined;
  bytesWritten: number;
  dispatched: boolean;
  queued?: boolean | undefined;
}

export interface HardwarePrintOutcomeApiDto {
  dispatchedToHardware: boolean;
  queued?: boolean | undefined;
  transportMode: string;
  bytesWritten: number;
  errorMessage?: string | undefined;
}

export interface SubmitPrintJobResultApiDto {
  status: string;
  pendingQueueLength: number;
  jobId?: string | undefined;
}

export interface ProfileFeatureFlagsApiDto {
  profile: BusinessProfile;
  defaultPosView: 'RETAIL_FAST_GRID' | 'CAFE_TOUCH_TILES' | 'DUAL_SWITCHABLE';
  enableGlobalBarcodeScanner: boolean;
  enableScaleBarcodeParser: boolean;
  enableMultiLevelBom: boolean;
  enableRoleBasedModifiers: boolean;
  enableKitchenDisplaySystem: boolean;
  enableGuestQrOrdering: boolean;
  enableConstructionSuite: boolean;
}

export interface StaffUserApiDto {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  active: boolean;
  createdAt: string;
}

export interface StoreIdentitySettingsApiDto {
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

export interface CategoryApiDto {
  id: string;
  name: string;
  displayColor: string;
  kitchenStation: string;
  sortOrder: number;
}

export interface SupplierApiDto {
  id: string;
  code: string;
  name: string;
  taxId: string | null;
  phone: string | null;
  active: boolean;
}

export interface OutletApiDto {
  id: string;
  code: string;
  name: string;
  taxId: string | null;
  branchCode: string;
  rdPosRegNo: string | null;
  isWarehouse: boolean;
  active: boolean;
}

export interface CatalogVariantDetailApiDto extends Omit<ItemVariantDto, 'averageCostMicroBaht'> {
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

export interface ModifierGroupWithItemsApiDto {
  id: string;
  name: string;
  selectionType: 'SINGLE' | 'MULTIPLE';
  minSelections: number;
  maxSelections: number;
  modifiers: ModifierDto[];
}

export interface KdsTicketApiDto {
  sequenceId: number;
  kitchenOrderId: string;
  salesOrderId: string;
  outletId: string;
  station: string;
  queueNumber: string;
  status: 'QUEUED' | 'PREPARING' | 'READY' | 'SERVED';
  createdAt: string;
  items: Array<{
    id: string;
    itemSummaryText: string;
    modifiersSummaryText: string | null;
    quantityMilli: number;
    status: 'PENDING' | 'DONE';
  }>;
}

export interface RedactablePosShiftApiDto extends Omit<PosShiftDto, 'expectedCashSatang'> {
  expectedCashSatang: number | null;
  expectedCashRedacted?: boolean | undefined;
}

export interface DrawerMovementApiDto {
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

export interface SalesOrderHistoryApiDto {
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
    modifiers: Array<{ name: string; priceDeltaSatang: number }>;
  }>;
  constructionMeta?: SalesOrderConstructionSummaryDto | null | undefined;
  constructionSummary?: SalesOrderConstructionSummaryDto | null | undefined;
}

export interface CheckoutOrderApiDto {
  salesOrderId: string;
  receiptNumber: string;
  abbTaxInvoiceNo: string;
  tableOrQueueNo: string | null;
  subtotalSatang: number;
  discountSatang: number;
  cashRoundingDiscountSatang?: number | undefined;
  netBeforeTaxSatang: number;
  taxSatang: number;
  totalSatang: number;
  paymentSummaryLabel: string;
  payments: Array<{
    paymentMethod: CheckoutOrderRequest['paymentMethod'];
    amountSatang: number;
    cashTenderedSatang: number | null;
    changeGivenSatang: number | null;
    slipTransRefLast4: string | null;
  }>;
  changeGivenSatang: number | null;
  fxTender?: FxCashTenderDetailDto | null | undefined;
  kitchenOrderSequenceId: number | null;
  createdAt: string;
  constructionMeta?: SalesOrderConstructionSummaryDto | null | undefined;
  initialDeliveryOrder?: DeliveryOrderDto | null | undefined;
  arInvoice?: ArInvoiceDto | null | undefined;
  creditWarningMessage?: string | null | undefined;
  lines?: Array<{
    salesOrderItemId: string;
    variantId: string;
    itemName: string;
    unitName?: string | undefined;
    quantityMilli: number;
    unitPriceSatang: number;
    modifiersTotalSatang: number;
    lineTotalSatang: number;
    uomPackId?: string | null | undefined;
    soldUomName?: string | undefined;
    soldQtyMilli?: number | undefined;
    conversionFactorMilli?: number | undefined;
    soldUnitPriceSatang?: number | undefined;
    cutInstructions?: string | undefined;
    cuttingFeeSatang?: number | undefined;
    serialOrLotTag?: string | undefined;
    warrantyUntilIso?: string | null | undefined;
    tintFormulaCode?: string | undefined;
    notes?: string | null | undefined;
    selectedModifiers: Array<{
      modifierId: string;
      name: string;
      priceDeltaSatang: number;
    }>;
  }> | undefined;
}

export interface ReprintJobSummaryApiDto {
  formattedTextLines: string[];
  packetsCount: number;
  maxPacketByteLength: number;
  totalHeightPx: number;
}

export interface VoidReversedLedgerEntryApiDto {
  variantId: string;
  restoredQtyMilli: number;
  historicalUnitCostMicroBaht: number;
}

export interface PoReceivePreviewLineApiDto {
  variantId: string;
  itemName: string;
  receivedQtyMilli: number;
  baseUnitCostMicroBaht: number;
  allocatedLandedCostMicroBaht: number;
  effectiveUnitCostMicroBaht: number;
  stockBeforeMilli: number;
  stockAfterMilli: number;
  macBeforeMicroBaht: number;
  macAfterMicroBaht: number;
  triggeredNegativeStockGuard: boolean;
}

export interface PurchaseOrderHistoryApiDto {
  id: string;
  poNumber: string;
  supplierName: string;
  status: string;
  subtotalSatang: number;
  totalLandedCostSatang: number;
  grandTotalSatang: number;
  lineCount: number;
  receivedAt: string | null;
  createdAt: string;
}

export interface TransferOrderHistoryApiDto {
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
    quantityMilli: number;
    transferUnitCostMicroBaht: number;
  }>;
}

export interface InventoryLedgerEntryApiDto {
  id: string;
  variantId: string;
  itemName: string;
  sku: string;
  unitName: string;
  transactionType: string;
  quantityChangeMilli: number;
  stockBeforeMilli: number;
  stockAfterMilli: number;
  unitCostMicroBaht: number;
  referenceType: string;
  referenceId: string;
  performedByName: string;
  createdAt: string;
}

export interface LedgerConservationResultApiDto {
  valid: boolean;
  mismatches: Array<{
    variantId: string;
    levelStockMilli: number;
    ledgerSumMilli: number;
  }>;
}

export interface UsbBackupConfigStatusApiDto {
  customBackupDir: string;
  defaultLocalBackupDir: string;
  activeEffectiveDir: string;
  isExternalCustomDir: boolean;
  targetWritable: boolean;
  mirrorToLocalFallback: boolean;
}

export interface UsbBackupFileApiDto {
  filename: string;
  sizeBytes: number;
  modifiedAt: string;
}

export interface UsbBackupExportResultApiDto {
  writtenBackupPath: string;
  evictedOldestBackupPath: string | null;
  retainedBackupsCount: number;
  cleanedOrphanedPartFilesCount: number;
}

export interface DiscoveredStorageDriveApiDto {
  driveLetter: string;
  volumeName: string;
  driveKind: 'REMOVABLE_USB' | 'FIXED_DISK' | 'NETWORK_DRIVE' | 'OTHER';
  freeBytes: number;
  totalBytes: number;
  suggestedBackupPath: string;
}

export interface UpsAlertBannerApiDto {
  visible: boolean;
  severity: 'NONE' | 'WARNING_ON_BATTERY' | 'CRITICAL_LOW_BATTERY_LOCK';
  headlineThai: string;
  batteryChargePercent: number;
  estimatedRuntimeSeconds: number;
  walCheckpointFlushed: boolean;
}

export interface SecurityAuditLogEntryApiDto {
  id: number;
  eventType: string;
  actorUserId: string | null;
  terminalId: string | null;
  targetKey: string | null;
  oldValueRedacted: string | null;
  newValueRedacted: string | null;
  createdAt: string;
}

export interface FlushOutboxResultApiDto {
  attempted: number;
  delivered: number;
  failed: number;
  skippedReason?: string | undefined;
}

export interface ClusterStatusInnerApiDto {
  operatingMode: NetworkOperatingModeApi;
  roleState: ClusterNodeRoleStateApi;
  clusterEpoch: number;
  terminalId: string;
  globalTxSeq: number;
  shouldBindTcpListener: boolean;
  listenerRunning: boolean;
  boundPort: number;
  mdnsActive: boolean;
  mdnsBroadcastCount: number;
  caFingerprintSha256: string | null;
}

export interface ClusterMdnsAdvertisementApiDto {
  serviceType: string;
  ipAddress: string;
  port: number;
  txtRecords: string[];
}

export interface SerialLotTintHistoryApiDto {
  salesOrderId: string;
  receiptNumber: string;
  abbTaxInvoiceNo: string | null;
  createdAt: string;
  customerName: string | null;
  variantId: string;
  itemName: string;
  sku: string;
  soldUomName: string;
  soldQtyMilli: number;
  serialOrLotTag: string | null;
  warrantyUntilIso: string | null;
  tintFormulaCode: string | null;
  cutInstructions: string | null;
}

export interface ZReportFxSummaryApiDto {
  fxTransactionsCount: number;
  thbCollectedSatang: number;
  thbEquivalentBaseSatang: number;
  usdCollectedSatang: number;
  usdEquivalentBaseSatang: number;
  totalForeignEquivalentBaseSatang: number;
  expectedNativeBaseCashInDrawerSatang: number;
  thbCollectedFormatted: string;
  thbEquivalentFormatted: string;
  usdCollectedFormatted: string;
  usdEquivalentFormatted: string;
  totalForeignEquivalentFormatted: string;
  expectedNativeBaseCashFormatted: string;
}

export interface ZReportApiDto {
  shiftId: string;
  shiftNumber: string;
  status: string;
  openedAt: string;
  closedAt: string | null;
  completedOrdersCount: number;
  voidedOrdersCount: number;
  openingCashSatang: number;
  openingCashFormatted: string;
  grossSalesSatang: number;
  grossSalesFormatted: string;
  discountTotalSatang: number;
  discountsFormatted: string;
  netBeforeTaxSatang: number;
  netBeforeTaxFormatted: string;
  vatTotalSatang: number;
  vat7PercentFormatted: string;
  netSalesTotalSatang: number;
  netSalesTotalFormatted: string;
  cashSalesSatang: number | null;
  cashSalesFormatted: string | null;
  promptPayQrSalesSatang: number;
  promptPaySalesFormatted: string;
  cardSalesSatang: number;
  cardSalesFormatted: string;
  voucherSalesSatang: number;
  voucherSalesFormatted: string;
  paidInSatang: number;
  paidInFormatted: string;
  paidOutSatang: number;
  paidOutFormatted: string;
  cashDropSatang: number;
  cashDropFormatted: string;
  voidedTotalSatang: number;
  voidedTotalFormatted: string;
  expectedCashSatang: number | null;
  expectedDrawerCashFormatted: string | null;
  expectedCashRedacted?: boolean | undefined;
  countedCashSatang: number | null;
  countedDrawerCashFormatted: string | null;
  cashVarianceSatang: number | null;
  cashVarianceFormatted: string | null;
  fxCashSummaryFormatted?: ZReportFxSummaryApiDto | undefined;
}

export interface AbbReportApiDto {
  outletId: string;
  activeInvoiceCount: number;
  voidedInvoiceCount: number;
  totalTaxableBaseFormatted: string;
  totalVatFormatted: string;
  totalGrossFormatted: string;
  invoices: Array<{
    salesOrderId: string;
    abbTaxInvoiceNo: string;
    receiptNumber: string;
    orderType: string;
    status: string;
    netBeforeTaxFormatted: string;
    taxFormatted: string;
    totalFormatted: string;
    createdAt: string;
  }>;
}

export interface ValuationReportApiDto {
  outletId: string;
  totalWarehouseValuationFormatted: string;
  lines: Array<{
    variantId: string;
    sku: string;
    itemName: string;
    stockFormatted: string;
    macFormatted: string;
    valuationFormatted: string;
  }>;
}

export interface MarginReportApiDto {
  outletId: string;
  totalRevenueFormatted: string;
  totalCogsFormatted: string;
  totalGrossProfitFormatted: string;
  totalGrossMarginPercentFormatted: string;
  lines: Array<{
    variantId: string;
    itemName: string;
    soldQtyMilli: number;
    soldQtyFormatted: string;
    revenueFormatted: string;
    cogsFormatted: string;
    grossProfitFormatted: string;
    grossMarginPercentFormatted: string;
  }>;
}
"#;

pub fn render_api_routes_generated_ts() -> String {
    let mut out = String::with_capacity(24 * 1024);
    out.push_str(GENERATED_PREAMBLE);
    out.push('\n');

    for iface in RESPONSE_INTERFACES {
        if let Some(ext) = iface.extends {
            out.push_str(&format!("export interface {} extends {} {{\n", iface.name, ext));
        } else {
            out.push_str(&format!("export interface {} {{\n", iface.name));
        }
        for field in iface.fields {
            if field.optional {
                out.push_str(&format!(
                    "  {}?: {} | undefined;\n",
                    field.name, field.ts_type
                ));
            } else {
                out.push_str(&format!("  {}: {};\n", field.name, field.ts_type));
            }
        }
        out.push_str("}\n\n");
    }

    out.push_str("export interface PosApiEndpointMap {\n");
    for ep in API_ENDPOINTS {
        out.push_str(&format!(
            "  '{}': {{ res: {} }};\n",
            ep.route_key, ep.res_type
        ));
    }
    out.push_str("}\n\n");
    out.push_str("export type PosApiEndpointKey = keyof PosApiEndpointMap;\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api_contracts::catalog_kds::*;
    use crate::api_contracts::construction::*;
    use crate::api_contracts::onboarding_bootstrap::*;
    use crate::api_contracts::pos_checkout::*;
    use crate::api_contracts::printer_auth::*;
    use crate::api_contracts::qr_cloud_update::*;
    use crate::api_contracts::shift_reports_settings::*;
    use crate::api_contracts::staff_scanner::*;
    use crate::api_contracts::warehouse_barcode::*;
    use crate::api_contracts::{ApiErrorBodyDto, OkResponseDto};
    use crate::auth_rbac::resolve_profile_feature_flags;
    use crate::cloud_sync::FlushOutboxResultDto;
    use crate::media_usb_reports::{
        PrinterHardwareConfig, UsbBackupConfigStatusDto,
    };
    use rube_cluster_gateway::{ClusterNodeRoleState, NetworkOperatingMode};
    use rube_core_engine::repositories::bom_kds::LiveRecipePreviewResult;
    use rube_core_engine::repositories::inventory_po_transfer::RecordStockDeltaResult;
    use rube_core_engine::repositories::qr_guest::AcceptGuestOrderResult;
    use rube_core_engine::repositories::types::{
        InventoryCountResult, PoReceiveResult, ProductionBuildResult, StaffUserDto,
        TransferOrderDispatchResult, TransferOrderReceiveResult,
    };
    use rube_hal_drivers::printer::{SubmitPrintJobResult, SubmitPrintJobStatus};
    use rube_hal_drivers::ups::{UpsAlertSeverity, UpsProtectionState, UpsUiAlertBannerDto};
    use rube_shared_contracts::barcode_printing::{
        normalize_barcode_label_config, BarcodeLabelTargetMode,
    };
    use rube_shared_contracts::cloud_companion::{
        AutoUpdateApplyResultDto, AutoUpdateCheckResultDto, CloudCompanionConfigDto,
        CloudCompanionStatusDto, CloudPairingPollResponseDto, CloudPairingPollStatus,
        CloudPairingStartResponseDto,
    };
    use rube_shared_contracts::construction::{
        ArAgingReportDto, CustomerArSummaryDto, CustomerDto, CustomerPriceTier,
    };
    use rube_shared_contracts::currency::{default_th_fiscal_config, CountryCode};
    use rube_shared_contracts::ipc_commands::{BusinessProfile, UserRole};
    use rube_shared_contracts::qr_ordering::{
        GuestEntryChannel, GuestOrderRecordDto, GuestOrderType, GuestServiceCallDto,
        GuestServiceCallStatus, GuestServiceCallType, QrGuestOrderStatus, QrOrderingConfigDto,
        QrOrderingRuntimeStatusDto, TableQrSessionDto,
    };
    use rube_shared_contracts::staff_scanner::{
        StaffScannerConfigDto, StaffScannerRuntimeStatusDto,
    };
    use serde::Serialize;
    use std::collections::BTreeSet;
    use std::fs;
    use std::path::PathBuf;

    fn collect_ts_interface_fields(name: &str) -> (BTreeSet<String>, BTreeSet<String>) {
        let iface = RESPONSE_INTERFACES
            .iter()
            .find(|i| i.name == name)
            .unwrap_or_else(|| panic!("Missing TsInterfaceSpec for {name}"));
        let mut all = BTreeSet::new();
        let mut required = BTreeSet::new();
        if let Some(parent) = iface.extends {
            let (p_all, p_req) = collect_ts_interface_fields(parent);
            all.extend(p_all);
            required.extend(p_req);
        }
        for f in iface.fields {
            all.insert(f.name.to_string());
            if !f.optional {
                required.insert(f.name.to_string());
            }
        }
        (all, required)
    }

    fn assert_dto_matches_ts_interface<T: Serialize>(dto: &T, ts_interface_name: &str) {
        let val = serde_json::to_value(dto).expect("serialize Rust DTO");
        let obj = val
            .as_object()
            .unwrap_or_else(|| panic!("Rust DTO for {ts_interface_name} did not serialize to JSON object"));
        let rust_keys: BTreeSet<String> = obj.keys().cloned().collect();
        let (ts_all, ts_req) = collect_ts_interface_fields(ts_interface_name);

        let extra_in_rust: Vec<_> = rust_keys.difference(&ts_all).cloned().collect();
        assert!(
            extra_in_rust.is_empty(),
            "Rust DTO for {ts_interface_name} emitted undeclared JSON keys: {extra_in_rust:?}"
        );
        let missing_required: Vec<_> = ts_req.difference(&rust_keys).cloned().collect();
        assert!(
            missing_required.is_empty(),
            "Rust DTO for {ts_interface_name} missed required TS keys: {missing_required:?}"
        );
    }

    fn dummy_banner() -> UpsUiAlertBannerDto {
        UpsUiAlertBannerDto {
            visible: false,
            severity: UpsAlertSeverity::None,
            headline_thai: String::new(),
            battery_charge_percent: 100,
            estimated_runtime_seconds: 600,
            wal_checkpoint_flushed: false,
        }
    }

    fn dummy_staff_user() -> StaffUserDto {
        StaffUserDto {
            id: "USR-1".into(),
            username: "owner".into(),
            display_name: "Owner".into(),
            role: UserRole::Owner,
            active: true,
            created_at: "2026-01-01T00:00:00Z".into(),
        }
    }

    fn dummy_spool() -> SubmitPrintJobResult {
        SubmitPrintJobResult {
            status: SubmitPrintJobStatus::PrintedImmediately,
            job_id: "JOB-1".into(),
            sales_order_id: "SO-1".into(),
            receipt_number: "RCP-0001".into(),
            ui_alert_thai: None,
            pending_queue_length: 0,
        }
    }

    fn dummy_qr_status() -> QrOrderingRuntimeStatusDto {
        QrOrderingRuntimeStatusDto {
            running: false,
            port: 4174,
            detected_lan_ipv4s: Vec::new(),
            active_host: "127.0.0.1".into(),
            base_url: "http://127.0.0.1:4174".into(),
            last_error: None,
        }
    }

    fn dummy_guest_order() -> GuestOrderRecordDto {
        GuestOrderRecordDto {
            id: "GO-1".into(),
            order_code: "QR-0001".into(),
            outlet_id: "OUTLET-HQ".into(),
            table_label: "T1".into(),
            order_type: GuestOrderType::DineIn,
            customer_name: String::new(),
            customer_note: String::new(),
            is_signed_table_session: true,
            table_session_nonce: Some("nonce".into()),
            entry_channel: Some(GuestEntryChannel::Qr),
            status: QrGuestOrderStatus::PendingConfirm,
            lines: Vec::new(),
            subtotal_satang: 1000,
            estimated_total_satang: 1000,
            held_bill_id: None,
            kds_sales_order_id: None,
            kds_sequence_ids: Vec::new(),
            accepted_by_name: None,
            accepted_at_iso: None,
            rejection_reason: None,
            created_at_iso: "2026-01-01T00:00:00Z".into(),
            updated_at_iso: "2026-01-01T00:00:00Z".into(),
            tracking_token: None,
            client_submission_key: None,
            settled_at_iso: None,
        }
    }

    fn dummy_service_call() -> GuestServiceCallDto {
        GuestServiceCallDto {
            id: "SC-1".into(),
            outlet_id: "OUTLET-HQ".into(),
            table_label: "T1".into(),
            call_type: GuestServiceCallType::CallStaff,
            note: String::new(),
            is_signed_table_session: true,
            entry_channel: Some(GuestEntryChannel::Qr),
            status: GuestServiceCallStatus::Pending,
            created_at_iso: "2026-01-01T00:00:00Z".into(),
            acknowledged_at_iso: None,
            acknowledged_by_name: None,
        }
    }

    fn dummy_cloud_status() -> CloudCompanionStatusDto {
        CloudCompanionStatusDto {
            config: CloudCompanionConfigDto::default(),
            has_terminal_token: false,
            pending_outbox_count: 0,
            delivered_outbox_count: 0,
            failed_outbox_count: 0,
            worker_running: false,
            paused_by_ups_low_battery: false,
            current_app_version: "4.0.0".into(),
        }
    }

    fn dummy_usb_cfg() -> UsbBackupConfigStatusDto {
        UsbBackupConfigStatusDto {
            custom_backup_dir: String::new(),
            default_local_backup_dir: "/tmp".into(),
            active_effective_dir: "/tmp".into(),
            is_external_custom_dir: false,
            target_writable: true,
            mirror_to_local_fallback: true,
        }
    }

    #[test]
    fn test_rust_dto_serde_keys_match_generated_ts_interfaces() {
        assert_dto_matches_ts_interface(&ApiErrorBodyDto::new("err"), "ApiErrorBodyDto");
        assert_dto_matches_ts_interface(&OkResponseDto::ok(), "OkResponseDto");

        assert_dto_matches_ts_interface(
            &HealthResponseDto {
                ok: true,
                service: "RUBE-STOCK-POS-RUST",
                version: "4.0.0".into(),
                cipher_version: "4.6.1".into(),
                onboarded: true,
                ups_state: UpsProtectionState::NormalAcOnline,
                terminal_id: "POS-TERM-01".into(),
            },
            "HealthApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &OnboardingStatusResponseDto {
                onboarded: true,
                require_first_run_wizard: false,
                force_wizard_preview: false,
                should_show_wizard: false,
                keystore_manifest_exists: true,
                store_name: Some("Shop".into()),
                business_profile: Some(BusinessProfile::Hybrid),
                fiscal_config: Some(default_th_fiscal_config()),
            },
            "OnboardingStatusApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &OnboardingPreviewModeResponseDto {
                ok: true,
                force_wizard_preview: false,
            },
            "OnboardingPreviewModeApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ClusterStatusResponseDto {
                cluster: ClusterStatusInnerDto {
                    operating_mode: NetworkOperatingMode::StandaloneIpcOnly,
                    role_state: ClusterNodeRoleState::ActiveLeader,
                    cluster_epoch: 1,
                    terminal_id: "POS-TERM-01".into(),
                    global_tx_seq: 0,
                    should_bind_tcp_listener: false,
                    listener_running: false,
                    bound_port: 4443,
                    mdns_active: false,
                    mdns_broadcast_count: 0,
                    ca_fingerprint_sha256: None,
                },
                ipc_reads_routed: 1,
                ipc_writes_routed: 1,
                cipher_version: "4.6.1".into(),
                status: 200,
            },
            "ClusterStatusApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ClusterOpenPinResponseDto {
                pairing_pin: "123456".into(),
                operating_mode: NetworkOperatingMode::MultiTerminalLanCluster,
                listener_running: true,
                bound_port: 4443,
                ca_cert_pem: None,
                ca_fingerprint_sha256: None,
                mdns_active: true,
                mdns_advertisement: ClusterMdnsAdvertisementDto {
                    service_type: "_rube._tcp".into(),
                    ip_address: "127.0.0.1".into(),
                    port: 4443,
                    txt_records: Vec::new(),
                },
            },
            "ClusterOpenPinApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ClusterStopResponseDto {
                ok: true,
                operating_mode: NetworkOperatingMode::StandaloneIpcOnly,
                listener_running: false,
            },
            "ClusterStopApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ClusterRecoverQuarantineResponseDto {
                ok: true,
                role_state: ClusterNodeRoleState::ActiveLeader,
                cluster_epoch: 2,
                leader_terminal_id: "POS-TERM-01".into(),
            },
            "ClusterRecoverQuarantineApiResponseDto",
        );

        let pcfg = PrinterHardwareConfig::default();
        assert_dto_matches_ts_interface(
            &PrinterConfigResponseDto {
                printer_config: pcfg.clone(),
                config: pcfg.clone(),
                printers: Vec::new(),
            },
            "PrinterConfigApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &SavePrinterConfigResponseDto {
                ok: true,
                printer_config: pcfg.clone(),
                config: pcfg,
            },
            "SavePrinterConfigApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &WindowsPrintersListResponseDto { printers: Vec::new() },
            "WindowsPrintersListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PrintRawResponseDto {
                ok: true,
                queued: None,
                result: PrinterDispatchResultDto {
                    transport: Some("SIMULATED_MEMORY"),
                    target: None,
                    printer_name: None,
                    bytes_written: 10,
                    dispatched: true,
                    queued: None,
                },
            },
            "PrintRawApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PrintCanvasRasterResponseDto {
                packets_count: 1,
                max_packet_byte_length: 64,
                wire_byte_length: 64,
                spool_result: dummy_spool(),
                hardware_outcome: HardwarePrintOutcomeDto {
                    dispatched_to_hardware: true,
                    queued: None,
                    transport_mode: "SIMULATED_MEMORY",
                    bytes_written: 64,
                    error_message: None,
                },
            },
            "PrintCanvasRasterApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PrinterStateResponseDto {
                ready: true,
                auto_flushed_count: 0,
                requeued_count: 0,
                pending_queue_length: 0,
                flush_errors: Vec::new(),
            },
            "PrinterStateApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &KickDrawerResponseDto {
                ok: true,
                dispatch: None,
                outcome: HardwarePrintOutcomeDto {
                    dispatched_to_hardware: true,
                    queued: None,
                    transport_mode: "SIMULATED_MEMORY",
                    bytes_written: 5,
                    error_message: None,
                },
            },
            "KickDrawerApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &AuthMeResponseDto {
                authenticated: true,
                user: Some(dummy_staff_user()),
                enforce_api_session_auth: true,
            },
            "AuthMeApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PinLoginResponseDto {
                ok: true,
                user: dummy_staff_user(),
                token: "tok".into(),
                session_token: "tok".into(),
                override_token: None,
                override_scope: None,
                purpose: "SESSION",
                expires_at_ms: 1000,
                expires_at: "unix_ms:1000".into(),
            },
            "PinLoginApiResponseDto",
        );

        assert_dto_matches_ts_interface(
            &SimulateScanResponseDto {
                search_input_text_after: "",
                first_char_rollback_count: 1,
                decoded_barcode: Some("8851234567890".into()),
                added_cart_line: None,
            },
            "SimulateScanApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ValidateLaoQrResponseDto {
                valid: false,
                error_reason: Some("bad".into()),
                normalized_template: None,
                merchant_account_tag: None,
                merchant_name: None,
                merchant_city: None,
                currency_numeric: None,
                preview_payload: None,
                preview_crc_hex: None,
                preview_whole_lak_amount: None,
            },
            "ValidateLaoQrApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PromptPayQrResponseDto {
                payload: "000201".into(),
                crc_hex: "ABCD".into(),
                qr_scheme: "PROMPTPAY",
                prompt_pay_id: "0812345678".into(),
                store_name: "Shop".into(),
                total_satang: 10000,
                currency_code: "THB",
            },
            "PromptPayQrApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &VerifySlipStep1ResponseDto {
                valid: true,
                bank_code: "014".into(),
                bank_display_name_thai: "SCB".into(),
                trans_ref_last4: "1234".into(),
                slip_trans_ref_hash: "abc".into(),
                expected_amount_formatted: "100.00".into(),
                visual_prompt_thai: "ok".into(),
                error_code: None,
                error_message_thai: None,
            },
            "VerifySlipStep1ApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &HeldBillsListResponseDto {
                held_bills: Vec::new(),
            },
            "HeldBillsListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &VoidHeldBillResponseDto {
                ok: true,
                held_bills: Vec::new(),
                voided_bill_id: "HB-1".into(),
                cancelled_kds_order_ids: Vec::new(),
            },
            "VoidHeldBillApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ReprintResponseDto {
                print_job: ReprintJobSummaryDto {
                    formatted_text_lines: Vec::new(),
                    packets_count: 1,
                    max_packet_byte_length: 10,
                    total_height_px: 10,
                },
                spool_result: dummy_spool(),
            },
            "ReprintApiResponseDto",
        );

        assert_dto_matches_ts_interface(
            &SaveVariantImageResponseDto {
                ok: true,
                variant_id: "VAR-1".into(),
                image_url: None,
            },
            "SaveVariantImageApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CategoriesListResponseDto {
                categories: Vec::new(),
            },
            "CategoriesListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &KdsTicketsListResponseDto {
                tickets: Vec::new(),
            },
            "KdsTicketsListApiResponseDto",
        );

        let bcfg = normalize_barcode_label_config(None);
        assert_dto_matches_ts_interface(
            &PoPreviewResponseDto { lines: Vec::new() },
            "PoPreviewApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &TransferHistoryResponseDto {
                transfers: Vec::new(),
                outlets: Vec::new(),
            },
            "TransferHistoryApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &WarehouseLedgerResponseDto {
                ledger: Vec::new(),
                transactions: Vec::new(),
                invariant: None,
            },
            "WarehouseLedgerApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &BarcodeLabelConfigResponseDto {
                barcode_label_config: bcfg.clone(),
                config: bcfg,
            },
            "BarcodeLabelConfigApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &GenerateEan13ResponseDto {
                ok: true,
                barcode: "2000000000017".into(),
                country_code: CountryCode::Th,
            },
            "GenerateEan13ApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PrintBarcodeLabelsResponseDto {
                ok: true,
                protocol: "TSPL",
                target_mode: BarcodeLabelTargetMode::TsplRawUsb,
                mode: BarcodeLabelTargetMode::TsplRawUsb,
                transport_mode: "DRY_RUN",
                total_items_count: 1,
                total_labels_count: 1,
                frames_count: 1,
                packets_count: 1,
                max_packet_byte_length: 100,
                wire_byte_length: 100,
                bytes_written: 0,
                bytes_sent: 0,
                dispatched_to_hardware: false,
            },
            "PrintBarcodeLabelsApiResponseDto",
        );

        assert_dto_matches_ts_interface(
            &CashMovementResponseDto {
                ok: true,
                movement: serde_json::Value::Null,
                active_shift: serde_json::Value::Null,
                drawer_movements: Vec::new(),
            },
            "CashMovementApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &SwitchProfileResponseDto {
                ok: true,
                active_profile: BusinessProfile::Hybrid,
                business_profile: BusinessProfile::Hybrid,
                hmac_signature_hex: None,
                feature_flags: resolve_profile_feature_flags(BusinessProfile::Hybrid),
            },
            "SwitchProfileApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &UpsStatePostResponseDto {
                ok: true,
                protection_state: UpsProtectionState::NormalAcOnline,
                is_write_locked: false,
                checkpoint_count: 0,
                alert_banner: dummy_banner(),
                ups_banner: dummy_banner(),
            },
            "UpsStatePostApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &UsbDrivesListResponseDto {
                drives: Vec::new(),
                usb_backup_config: dummy_usb_cfg(),
            },
            "UsbDrivesListApiResponseDto",
        );

        let qr_cfg = QrOrderingConfigDto::default();
        let qr_st = dummy_qr_status();
        assert_dto_matches_ts_interface(
            &QrOrderingStatusResponseDto {
                config: qr_cfg.clone(),
                status: qr_st.clone(),
                wifi_qr_payload: String::new(),
                table_sessions: Vec::new(),
                orders: Vec::new(),
                service_calls: Vec::new(),
            },
            "QrOrderingStatusApiResponseDto",
        );
        let acc = AcceptGuestOrderResult {
            order: dummy_guest_order(),
            held_bill_id: "HB-1".into(),
            kds_sequence_ids: vec![1],
        };
        assert_dto_matches_ts_interface(
            &QrAcceptGuestOrderResponseDto {
                ok: true,
                orders: Vec::new(),
                held_bills: Vec::new(),
                kds_tickets: Vec::new(),
                result: acc.clone(),
                flattened: acc,
            },
            "QrAcceptGuestOrderApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &QrRejectGuestOrderResponseDto {
                ok: true,
                order: dummy_guest_order(),
                orders: Vec::new(),
            },
            "QrRejectGuestOrderApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &QrAckServiceCallResponseDto {
                ok: true,
                call: dummy_service_call(),
                service_calls: Vec::new(),
            },
            "QrAckServiceCallApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &QrOpenTableSessionResponseDto {
                ok: true,
                session: TableQrSessionDto {
                    outlet_id: "OUTLET-HQ".into(),
                    table_label: "T1".into(),
                    session_nonce: "n".into(),
                    token: "t".into(),
                    opened_by_name: "Staff".into(),
                    opened_at_iso: "2026-01-01T00:00:00Z".into(),
                    menu_url: "http://127.0.0.1:4174".into(),
                    nfc_menu_url: None,
                    wifi_qr_payload: String::new(),
                },
                table_sessions: Vec::new(),
                qr_url: "http://127.0.0.1:4174".into(),
            },
            "QrOpenTableSessionApiResponseDto",
        );

        let cstat = dummy_cloud_status();
        let flush = FlushOutboxResultDto {
            attempted: 0,
            delivered: 0,
            failed: 0,
            skipped_reason: None,
        };
        assert_dto_matches_ts_interface(
            &CloudStatusResponseDto {
                status: cstat.clone(),
                recent_outbox: Vec::new(),
            },
            "CloudStatusApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CloudPairingStartApiResponseDto {
                ok: true,
                pairing: CloudPairingStartResponseDto {
                    code6: "123456".into(),
                    qr_payload_url: "https://example.com".into(),
                    expires_at_iso: "2026-01-01T00:05:00Z".into(),
                    poll_interval_ms: 2000,
                },
                status: cstat.clone(),
            },
            "CloudPairingStartApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CloudPairingPollApiResponseDto {
                ok: true,
                poll: CloudPairingPollResponseDto {
                    status: CloudPairingPollStatus::Pending,
                    linked_store_id: None,
                    linked_owner_label: None,
                    linked_terminal_id: None,
                },
                status: cstat.clone(),
            },
            "CloudPairingPollApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CloudFlushApiResponseDto {
                ok: true,
                result: flush.clone(),
                flush_result: flush.clone(),
                status: cstat.clone(),
            },
            "CloudFlushApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CloudTestAlertApiResponseDto {
                ok: true,
                enqueued: true,
                flush_result: flush,
                status: cstat.clone(),
            },
            "CloudTestAlertApiResponseDto",
        );
        let upd_chk = AutoUpdateCheckResultDto {
            checked_at_iso: "2026-01-01T00:00:00Z".into(),
            current_version: "4.0.0".into(),
            update_available: false,
            verified_signature: false,
            manifest: None,
            rejected_reason: None,
        };
        assert_dto_matches_ts_interface(
            &UpdateCheckApiResponseDto {
                ok: true,
                check_result: upd_chk.clone(),
                result: upd_chk,
                status: cstat.clone(),
            },
            "UpdateCheckApiResponseDto",
        );
        let upd_app = AutoUpdateApplyResultDto {
            ok: true,
            target_version: "4.0.1".into(),
            downloaded_installer_path: "/tmp/setup.exe".into(),
            verified_sha256_hex: "00".into(),
            pre_update_backup_path: "/tmp/backup.db".into(),
            installer_launched: false,
            dry_run: true,
        };
        assert_dto_matches_ts_interface(
            &UpdateApplyApiResponseDto {
                ok: true,
                apply_result: upd_app.clone(),
                result: upd_app,
                status: cstat,
            },
            "UpdateApplyApiResponseDto",
        );

        let ss_state = StaffScannerStateResponseDto {
            config: StaffScannerConfigDto::default(),
            status: StaffScannerRuntimeStatusDto {
                running: false,
                port: 4175,
                protocol: "https".into(),
                detected_lan_ipv4s: Vec::new(),
                active_host: "127.0.0.1".into(),
                base_url: "https://127.0.0.1:4175".into(),
                pairing_code: "123456".into(),
                pairing_qr_url: "https://127.0.0.1:4175/?pair=123456".into(),
                cert_fingerprint_sha256: None,
                paired_devices_count: 0,
                pending_drafts_count: 0,
                master_dictionary_count: 0,
                last_error: None,
            },
            devices: Vec::new(),
            drafts: Vec::new(),
            pending_count: 0,
            master_dictionary_count: 0,
        };
        assert_dto_matches_ts_interface(&ss_state, "StaffScannerStateApiResponseDto");
        assert_dto_matches_ts_interface(
            &StaffScannerApproveAllResponseDto {
                ok: true,
                approved_count: 0,
                errors: Vec::new(),
                state: ss_state,
            },
            "StaffScannerApproveAllApiResponseDto",
        );

        assert_dto_matches_ts_interface(
            &ConstructionBootstrapResponseDto {
                specs: Vec::new(),
                uom_packs: Vec::new(),
                price_tiers: Vec::new(),
                customers: Vec::new(),
                projects: Vec::new(),
                pending_pickups: Vec::new(),
            },
            "ConstructionBootstrapApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &CustomerArSummaryResponseDto {
                summary: CustomerArSummaryDto {
                    customer: CustomerDto {
                        id: "CUST-1".into(),
                        customer_code: "C001".into(),
                        name: "Test".into(),
                        contact_person: String::new(),
                        phone: String::new(),
                        tax_id: String::new(),
                        branch_code: "00000".into(),
                        billing_address: String::new(),
                        default_site_address: String::new(),
                        price_tier: CustomerPriceTier::Contractor,
                        credit_enabled: true,
                        credit_limit_satang: 10000,
                        payment_term_days: 30,
                        notes: String::new(),
                        active: true,
                        created_at: "2026-01-01T00:00:00Z".into(),
                        updated_at: "2026-01-01T00:00:00Z".into(),
                    },
                    projects: Vec::new(),
                    open_invoices_count: 0,
                    overdue_invoices_count: 0,
                    total_unpaid_balance_satang: 0,
                    overdue_balance_satang: 0,
                    available_credit_satang: 10000,
                    is_over_credit_limit: false,
                },
            },
            "CustomerArSummaryApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ArAgingResponseDto {
                aging: ArAgingReportDto {
                    outlet_id: "OUTLET-HQ".into(),
                    as_of_local_date: "2026-01-01".into(),
                    total_current_not_due_satang: 0,
                    total_days1_to30_satang: 0,
                    total_days31_to60_satang: 0,
                    total_days61_to90_satang: 0,
                    total_over90_days_satang: 0,
                    grand_total_balance_satang: 0,
                    rows: Vec::new(),
                },
            },
            "ArAgingApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &UomPacksQueryResponseDto::List {
                uom_packs: Vec::new(),
            },
            "UomPacksListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &UomPacksQueryResponseDto::ByBarcode { pack: None },
            "UomPackByBarcodeApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &QuotationsQueryResponseDto::List {
                quotations: Vec::new(),
            },
            "QuotationsListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &DeliveriesQueryResponseDto::List {
                deliveries: Vec::new(),
            },
            "DeliveriesListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &SalesReturnsQueryResponseDto::List {
                sales_returns: Vec::new(),
            },
            "SalesReturnsListApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &PoReceiveResult {
                purchase_order_id: "PO-1".into(),
                po_number: "PO-0001".into(),
                total_landed_cost_satang: 0,
                total_allocated_landed_micro_baht: 0,
                lines: Vec::new(),
            },
            "PoReceiveApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &ProductionBuildResult {
                composite_variant_id: "VAR-1".into(),
                built_qty_milli: 1000,
                batch_unit_cost_micro_baht: 1000000,
                new_composite_stock_milli: 1000,
                new_composite_mac_micro_baht: 1000000,
                consumed_components: Vec::new(),
            },
            "PrepBuildApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &LiveRecipePreviewResult {
                composite_variant_id: "VAR-1".into(),
                item_name: "Latte".into(),
                price_satang: 6500,
                total_cogs_micro_baht: 20000000,
                gross_margin_satang: 4500,
                deductions: Vec::new(),
            },
            "BomPreviewApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &RecordStockDeltaResult {
                stock_before_milli: 1000,
                stock_after_milli: 2000,
                unit_cost_micro_baht: 1000000,
            },
            "StockAdjustApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &InventoryCountResult {
                inventory_count_id: "CNT-1".into(),
                count_number: "CNT-0001".into(),
                outlet_id: "OUTLET-HQ".into(),
                total_variance_satang: 0,
                lines: Vec::new(),
            },
            "InventoryCountApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &TransferOrderDispatchResult {
                transfer_order_id: "TR-1".into(),
                transfer_number: "TR-0001".into(),
                source_outlet_id: "OUTLET-HQ".into(),
                destination_outlet_id: "OUTLET-B".into(),
                status: "IN_TRANSIT".into(),
                dispatched_items: Vec::new(),
            },
            "TransferDispatchApiResponseDto",
        );
        assert_dto_matches_ts_interface(
            &TransferOrderReceiveResult {
                transfer_order_id: "TR-1".into(),
                transfer_number: "TR-0001".into(),
                destination_outlet_id: "OUTLET-B".into(),
                status: "COMPLETED".into(),
                received_items: Vec::new(),
            },
            "TransferReceiveApiResponseDto",
        );
    }

    #[test]
    fn test_api_routes_generated_ts_is_up_to_date() {
        let generated = render_api_routes_generated_ts();
        let target = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("shared-contracts")
            .join("src")
            .join("api-routes.generated.ts");

        if std::env::var("RUBE_SYNC_API_CONTRACTS").as_deref() == Ok("1") {
            fs::write(&target, &generated)
                .unwrap_or_else(|e| panic!("Failed to write {}: {e}", target.display()));
            return;
        }

        let existing = fs::read_to_string(&target).unwrap_or_else(|e| {
            panic!(
                "Missing generated TS route contract at {} ({e}). Run `npm run sync:contracts`.",
                target.display()
            )
        });
        assert_eq!(
            existing.replace("\r\n", "\n"),
            generated.replace("\r\n", "\n"),
            "packages/shared-contracts/src/api-routes.generated.ts is out of sync with Rust api_contracts! Run `npm run sync:contracts`."
        );
    }
}
