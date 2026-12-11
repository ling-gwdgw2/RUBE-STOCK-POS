//! Local IPC Bridge with Split-Brain Epoch Fencing (`local_ipc_bridge.rs`)
//!
//! Connects UI/HTTP controllers directly to `rube_core_engine::CoreEngine` while:
//! 1. Tracking read/write routing counters (`AtomicU64`)
//! 2. Enforcing `LanClusterCoordinator::assert_write_allowed_on_leader()` before any mutating write
//!    so a Split-Brain quarantined former Leader refuses all writes with `HTTP 423 Locked`.

use crate::lan_cluster_coordinator::LanClusterCoordinator;
use rube_core_engine::repositories::bom_kds::{
    AcknowledgeKdsOrderInput, AcknowledgeKdsOrderResult, ExecuteProductionBuildInput,
    LiveRecipePreviewResult,
};
use rube_core_engine::repositories::catalog_modifiers::{
    DeleteCatalogVariantResult, UpsertCategoryInput, UpsertModifierGroupInput,
    UpsertModifierItemInput, UpsertSupplierInput,
};
use rube_core_engine::repositories::construction_catalog_customer::{
    SerialLotTintHistoryDto, UpsertCustomerInput, UpsertCustomerProjectInput,
    UpsertVariantPriceTierInput, UpsertVariantUomPackInput,
};
use rube_core_engine::repositories::construction_docs_ar::{
    CreateArBillingStatementInput, CreatePartialDeliveryInput, CreatePartialSalesReturnInput,
    RecordArPaymentInput, ReverseArPaymentInput, ReverseSalesReturnInput,
    UpdateDeliveryOrderStatusInput, UpsertQuotationInput,
};
use rube_core_engine::repositories::held_bills::{
    ClaimHeldBillInput, ClaimHeldBillResult, ReleaseHeldBillClaimInput, UpsertHeldBillInput,
    VoidHeldBillInput, VoidHeldBillItemInput, VoidHeldBillItemResult, VoidHeldBillResult,
};
use rube_core_engine::repositories::inventory_po_transfer::{
    LedgerConservationResult, RecordStockDeltaInput, RecordStockDeltaResult, RegisterOutletInput,
};
use rube_core_engine::repositories::qr_guest::{
    AcceptGuestOrderResult, OpenTableQrSessionInput, SettleTableQrResult, SubmitGuestOrderInput,
    SubmitGuestServiceCallInput, VerifyTableQrTokenResult,
};
use rube_core_engine::repositories::security_settings::{
    UpdateFiscalConfigInput, UpdateStoreIdentitySettingsInput, UpsertStaffUserInput,
};
use rube_core_engine::repositories::types::{
    AbbSalesTaxReportDto, CashDrawerMovementRecord, CatalogVariantDetailDto, CategoryDto,
    CheckoutOrderResult, ClosePosShiftBlindDropInput, CreatePurchaseOrderInput,
    DispatchTransferOrderInput, ExecuteInventoryCountInput, FirstRunOnboardingInput,
    FirstRunOnboardingResult, InventoryCountResult, InventoryLedgerEntryDto,
    InventoryValuationReportDto, KitchenOrderTicketDto, MenuGrossMarginReportDto,
    ModifierGroupWithItemsDto, OpenPosShiftInput, OutletDto, PoReceivePreviewLine, PoReceiveResult,
    ProductionBuildResult, PurchaseOrderHistoryDto, ReceiveTransferOrderInput,
    RecordCashDrawerMovementInput, ReportDateRangeFilter, SalesOrderHistoryDto,
    SecurityAuditLogEntryDto, ShiftZReportDto, StaffUserDto, StoreIdentitySettingsDto, SupplierDto,
    TransferOrderDispatchResult, TransferOrderHistoryDto, TransferOrderReceiveResult,
    UpsertCatalogVariantInput, UsbBackupExportResult, VoidSalesOrderInput, VoidSalesOrderResult,
};
use rube_core_engine::CoreEngine;
use rube_shared_contracts::construction::{
    ArAgingReportDto, ArBillingStatementDto, ArInvoiceDto, ArPaymentDto, BulkPriceUpdateInput,
    BulkPriceUpdateResultDto, CustomerArSummaryDto, CustomerDto, CustomerProjectDto,
    DeliveryOrderDto, MaterialEstimatorResultDto, OrderLineRemainingDeliveryDto, QuotationDto,
    QuotationStatus, SalesReturnDto, VariantConstructionSpecDto, VariantPendingCustomerPickupDto,
    VariantPriceTierDto, VariantUomPackDto,
};
use rube_shared_contracts::currency::{FiscalConfigDto, LocaleCode};
use rube_shared_contracts::fixed_point::{BasisPoints, MilliUnit};
use rube_shared_contracts::ipc_commands::{
    BomEdgeDto, BusinessProfile, CheckoutOrderRequest, HeldBillRecordDto, ItemVariantDto,
    ModifierDto, PosShiftDto, UserRole,
};
use rube_shared_contracts::qr_ordering::{
    GuestOrderRecordDto, GuestServiceCallDto, GuestTableBillSummaryDto, QrOrderingConfigDto,
    TableQrSessionDto,
};
use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};

pub struct LocalIpcBridge {
    engine: Arc<CoreEngine>,
    coordinator: RwLock<Option<Arc<LanClusterCoordinator>>>,
    ups_write_lock_check: RwLock<Option<Arc<dyn Fn() -> bool + Send + Sync>>>,
    total_reads_routed: AtomicU64,
    total_writes_routed: AtomicU64,
}

impl LocalIpcBridge {
    pub fn new(
        engine: Arc<CoreEngine>,
        coordinator: Option<Arc<LanClusterCoordinator>>,
    ) -> Self {
        Self {
            engine,
            coordinator: RwLock::new(coordinator),
            ups_write_lock_check: RwLock::new(None),
            total_reads_routed: AtomicU64::new(0),
            total_writes_routed: AtomicU64::new(0),
        }
    }

    pub fn engine(&self) -> &Arc<CoreEngine> {
        &self.engine
    }

    pub fn attach_cluster_coordinator(&self, coordinator: Arc<LanClusterCoordinator>) {
        if let Ok(mut guard) = self.coordinator.write() {
            *guard = Some(coordinator);
        }
    }

    /// Attaches the UPS Low-Battery Read-Only Write Lock predicate so ALL mutating writes
    /// routed through `LocalIpcBridge` are rejected with `HTTP 423 Locked` — even if invoked
    /// from a `GET` handler or internal task.
    pub fn attach_ups_write_lock_guard(&self, check: Arc<dyn Fn() -> bool + Send + Sync>) {
        if let Ok(mut guard) = self.ups_write_lock_check.write() {
            *guard = Some(check);
        }
    }

    pub fn is_write_locked_by_ups(&self) -> bool {
        self.ups_write_lock_check
            .read()
            .ok()
            .and_then(|g| g.clone())
            .map(|check| check())
            .unwrap_or(false)
    }

    pub fn total_reads_routed(&self) -> u64 {
        self.total_reads_routed.load(Ordering::Relaxed)
    }

    pub fn total_writes_routed(&self) -> u64 {
        self.total_writes_routed.load(Ordering::Relaxed)
    }

    pub fn assert_not_quarantined(&self) -> Result<(), String> {
        let coord = self
            .coordinator
            .read()
            .ok()
            .and_then(|g| g.clone());
        if let Some(c) = coord {
            c.assert_write_allowed_on_leader()?;
        }
        Ok(())
    }

    fn note_read(&self) {
        self.total_reads_routed.fetch_add(1, Ordering::Relaxed);
    }

    fn begin_write(&self) -> Result<(), String> {
        if self.is_write_locked_by_ups() {
            return Err(
                "HTTP 423 Locked: ระบบเข้าสู่โหมดอ่านอย่างเดียวเนื่องจากแบตเตอรี่ UPS ต่ำมาก (Low-Battery Write Lock)"
                    .to_string(),
            );
        }
        self.assert_not_quarantined()?;
        self.total_writes_routed.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    /// R3-H04: Emits a logical replication frame into `LanClusterCoordinator` whenever the terminal
    /// is actively operating in `MultiTerminalLanCluster` mode so paired followers can pull via `/cluster-api/replicate`.
    fn emit_cluster_logical_tx(&self, tx_type: &str, reference_id: &str) {
        let coord = self
            .coordinator
            .read()
            .ok()
            .and_then(|g| g.clone());
        if let Some(c) = coord {
            if c.get_operating_mode()
                == crate::ipc_router::NetworkOperatingMode::MultiTerminalLanCluster
            {
                let _ = c.record_and_replicate_logical_tx(tx_type, reference_id, &[]);
            }
        }
    }

    // --- Catalog, Inventory, PO & BOM ---
    pub fn get_inventory_catalog(&self, outlet_id: &str) -> Result<Vec<ItemVariantDto>, String> {
        self.note_read();
        self.engine.list_inventory_catalog(outlet_id)
    }

    pub fn adjust_inventory_stock(
        &self,
        input: RecordStockDeltaInput,
    ) -> Result<RecordStockDeltaResult, String> {
        self.begin_write()?;
        let ref_id = format!("{}:{}", input.outlet_id, input.variant_id);
        let res = self.engine.record_stock_delta(input)?;
        self.emit_cluster_logical_tx("STOCK_ADJUST", &ref_id);
        Ok(res)
    }

    pub fn preview_purchase_order_costing(
        &self,
        input: &CreatePurchaseOrderInput,
    ) -> Result<Vec<PoReceivePreviewLine>, String> {
        self.note_read();
        self.engine.preview_purchase_order_costing(input)
    }

    pub fn receive_purchase_order_with_landed_costs(
        &self,
        input: CreatePurchaseOrderInput,
    ) -> Result<PoReceiveResult, String> {
        self.begin_write()?;
        let res = self.engine.receive_purchase_order_with_landed_costs(input)?;
        self.emit_cluster_logical_tx("PO_RECEIVE", &res.purchase_order_id);
        Ok(res)
    }

    pub fn upsert_bom_component_edge(&self, edge: BomEdgeDto) -> Result<(), String> {
        self.begin_write()?;
        self.engine.upsert_bom_component_edge(edge)
    }

    pub fn list_bom_edges(&self) -> Result<Vec<BomEdgeDto>, String> {
        self.note_read();
        self.engine.list_bom_edges()
    }

    pub fn delete_bom_component_edge(
        &self,
        composite_variant_id: &str,
        component_variant_id: &str,
    ) -> Result<(), String> {
        self.begin_write()?;
        self.engine
            .delete_bom_component_edge(composite_variant_id, component_variant_id)
    }

    pub fn compute_live_recipe_preview(
        &self,
        outlet_id: &str,
        composite_variant_id: &str,
        qty_milli: i64,
        selected_modifier_ids: &[String],
    ) -> Result<LiveRecipePreviewResult, String> {
        self.note_read();
        self.engine.compute_live_recipe_preview(
            outlet_id,
            composite_variant_id,
            qty_milli,
            selected_modifier_ids,
        )
    }

    pub fn execute_production_build_batch(
        &self,
        input: ExecuteProductionBuildInput,
    ) -> Result<ProductionBuildResult, String> {
        self.begin_write()?;
        self.engine.execute_production_build_batch(input)
    }

    pub fn verify_ledger_conservation_invariant(
        &self,
        outlet_id: &str,
    ) -> Result<LedgerConservationResult, String> {
        self.note_read();
        self.engine.verify_ledger_conservation_invariant(outlet_id)
    }

    pub fn list_modifiers(&self) -> Result<Vec<ModifierDto>, String> {
        self.note_read();
        self.engine.list_modifiers()
    }

    // --- Shifts, Sales, KDS ---
    pub fn open_pos_shift(&self, input: OpenPosShiftInput) -> Result<PosShiftDto, String> {
        self.begin_write()?;
        let res = self.engine.open_pos_shift(input)?;
        self.emit_cluster_logical_tx("SHIFT_OPEN", &res.id);
        Ok(res)
    }

    pub fn get_active_shift(
        &self,
        outlet_id: &str,
        terminal_id: &str,
    ) -> Result<Option<PosShiftDto>, String> {
        self.note_read();
        self.engine.get_active_shift(outlet_id, terminal_id)
    }

    pub fn get_shift_by_id(&self, shift_id: &str) -> Result<Option<PosShiftDto>, String> {
        self.note_read();
        self.engine.get_shift_by_id(shift_id)
    }

    pub fn record_cash_drawer_movement(
        &self,
        input: RecordCashDrawerMovementInput,
    ) -> Result<CashDrawerMovementRecord, String> {
        self.begin_write()?;
        self.engine.record_cash_drawer_movement(input)
    }

    pub fn close_pos_shift_blind_drop(
        &self,
        input: ClosePosShiftBlindDropInput,
    ) -> Result<PosShiftDto, String> {
        self.begin_write()?;
        let res = self.engine.close_pos_shift_blind_drop(input)?;
        self.emit_cluster_logical_tx("SHIFT_CLOSE", &res.id);
        Ok(res)
    }

    pub fn checkout_sales_order(
        &self,
        request: CheckoutOrderRequest,
    ) -> Result<CheckoutOrderResult, String> {
        self.begin_write()?;
        let res = self.engine.checkout_sales_order(request)?;
        self.emit_cluster_logical_tx("SALE_CHECKOUT", &res.sales_order_id);
        Ok(res)
    }

    pub fn void_sales_order(
        &self,
        input: VoidSalesOrderInput,
    ) -> Result<VoidSalesOrderResult, String> {
        self.begin_write()?;
        let res = self.engine.void_sales_order(input)?;
        self.emit_cluster_logical_tx("SALE_VOID", &res.sales_order_id);
        Ok(res)
    }

    pub fn register_outlet(&self, input: RegisterOutletInput) -> Result<(), String> {
        self.begin_write()?;
        self.engine.register_outlet(input)
    }

    pub fn dispatch_transfer_order(
        &self,
        input: DispatchTransferOrderInput,
    ) -> Result<TransferOrderDispatchResult, String> {
        self.begin_write()?;
        self.engine.dispatch_transfer_order(input)
    }

    pub fn receive_transfer_order(
        &self,
        input: ReceiveTransferOrderInput,
    ) -> Result<TransferOrderReceiveResult, String> {
        self.begin_write()?;
        self.engine.receive_transfer_order(input)
    }

    pub fn execute_physical_inventory_count(
        &self,
        input: ExecuteInventoryCountInput,
    ) -> Result<InventoryCountResult, String> {
        self.begin_write()?;
        self.engine.execute_physical_inventory_count(input)
    }

    pub fn get_missed_kitchen_orders(
        &self,
        outlet_id: &str,
        station: &str,
        last_acked_kds_seq: i64,
    ) -> Result<Vec<KitchenOrderTicketDto>, String> {
        self.note_read();
        self.engine
            .get_missed_kitchen_orders(outlet_id, station, last_acked_kds_seq)
    }

    pub fn acknowledge_and_advance_kds_order(
        &self,
        input: AcknowledgeKdsOrderInput,
    ) -> Result<AcknowledgeKdsOrderResult, String> {
        self.begin_write()?;
        let res = self.engine.acknowledge_and_advance_kds_order(input)?;
        self.emit_cluster_logical_tx("KDS_STATUS", &res.kitchen_order_id);
        Ok(res)
    }

    // --- Resilience, Security & Reports ---
    pub fn trigger_emergency_ups_wal_checkpoint(&self) -> Result<(), String> {
        self.total_writes_routed.fetch_add(1, Ordering::Relaxed);
        self.engine.trigger_emergency_ups_wal_checkpoint()
    }

    pub fn export_encrypted_usb_backup_with_ring_buffer(
        &self,
        usb_backup_dir: impl AsRef<Path>,
        shift_number: &str,
    ) -> Result<UsbBackupExportResult, String> {
        self.total_writes_routed.fetch_add(1, Ordering::Relaxed);
        self.engine
            .export_encrypted_usb_backup_with_ring_buffer(usb_backup_dir, shift_number)
    }

    pub fn set_protected_store_config(
        &self,
        key: &str,
        value: &str,
        actor_user_id: &str,
    ) -> Result<(), String> {
        self.begin_write()?;
        self.engine
            .set_protected_store_config(key, value, actor_user_id)
    }

    pub fn get_verified_protected_store_config(&self, key: &str) -> Result<Option<String>, String> {
        self.note_read();
        self.engine.get_verified_protected_store_config(key)
    }

    pub fn set_business_profile_mode(
        &self,
        profile: BusinessProfile,
        actor_user_id: &str,
    ) -> Result<(), String> {
        self.begin_write()?;
        self.engine.set_business_profile_mode(profile, actor_user_id)
    }

    pub fn get_verified_business_profile_mode(&self) -> Result<BusinessProfile, String> {
        self.note_read();
        self.engine.get_verified_business_profile_mode()
    }

    pub fn generate_shift_z_report(&self, shift_id: &str) -> Result<ShiftZReportDto, String> {
        self.note_read();
        self.engine.generate_shift_z_report(shift_id)
    }

    pub fn generate_abb_sales_tax_report(
        &self,
        outlet_id: &str,
        date_range: Option<&ReportDateRangeFilter>,
    ) -> Result<AbbSalesTaxReportDto, String> {
        self.note_read();
        self.engine.generate_abb_sales_tax_report(outlet_id, date_range)
    }

    pub fn generate_inventory_valuation_report(
        &self,
        outlet_id: &str,
    ) -> Result<InventoryValuationReportDto, String> {
        self.note_read();
        self.engine.generate_inventory_valuation_report(outlet_id)
    }

    pub fn generate_menu_gross_margin_and_cogs_report(
        &self,
        outlet_id: &str,
        date_range: Option<&ReportDateRangeFilter>,
    ) -> Result<MenuGrossMarginReportDto, String> {
        self.note_read();
        self.engine
            .generate_menu_gross_margin_and_cogs_report(outlet_id, date_range)
    }

    pub fn list_staff_users(&self) -> Result<Vec<StaffUserDto>, String> {
        self.note_read();
        self.engine.list_staff_users()
    }

    pub fn authenticate_staff_by_pin(
        &self,
        pin: &str,
        required_roles: Option<&[UserRole]>,
        user_id: Option<&str>,
    ) -> Result<StaffUserDto, String> {
        let write_audit = !self.is_write_locked_by_ups();
        if write_audit {
            self.total_writes_routed.fetch_add(1, Ordering::Relaxed);
        } else {
            self.note_read();
        }
        self.engine
            .authenticate_staff_by_pin_with_options(pin, required_roles, user_id, write_audit)
    }

    pub fn upsert_staff_user(&self, input: UpsertStaffUserInput) -> Result<StaffUserDto, String> {
        self.begin_write()?;
        self.engine.upsert_staff_user(input)
    }

    pub fn get_fiscal_config(&self) -> Result<FiscalConfigDto, String> {
        self.note_read();
        self.engine.get_fiscal_config()
    }

    pub fn update_fiscal_config(
        &self,
        input: UpdateFiscalConfigInput,
    ) -> Result<FiscalConfigDto, String> {
        self.begin_write()?;
        self.engine.update_fiscal_config(input)
    }

    pub fn update_ui_locale(
        &self,
        ui_locale: Option<LocaleCode>,
        receipt_locale: Option<LocaleCode>,
        updated_by_user_id: &str,
    ) -> Result<FiscalConfigDto, String> {
        self.begin_write()?;
        self.engine
            .update_ui_locale(ui_locale, receipt_locale, updated_by_user_id)
    }

    pub fn get_store_identity_settings(
        &self,
        outlet_id: &str,
    ) -> Result<StoreIdentitySettingsDto, String> {
        self.note_read();
        self.engine.get_store_identity_settings(outlet_id)
    }

    pub fn update_store_identity_settings(
        &self,
        input: UpdateStoreIdentitySettingsInput,
    ) -> Result<StoreIdentitySettingsDto, String> {
        self.begin_write()?;
        self.engine.update_store_identity_settings(input)
    }

    pub fn list_outlets(&self) -> Result<Vec<OutletDto>, String> {
        self.note_read();
        self.engine.list_outlets()
    }

    pub fn list_categories(&self) -> Result<Vec<CategoryDto>, String> {
        self.note_read();
        self.engine.list_categories()
    }

    pub fn upsert_category(&self, input: UpsertCategoryInput) -> Result<CategoryDto, String> {
        self.begin_write()?;
        self.engine.upsert_category(input)
    }

    pub fn delete_category(&self, category_id: &str) -> Result<String, String> {
        self.begin_write()?;
        self.engine.delete_category(category_id)
    }

    pub fn list_suppliers(&self) -> Result<Vec<SupplierDto>, String> {
        self.note_read();
        self.engine.list_suppliers()
    }

    pub fn upsert_supplier(&self, input: UpsertSupplierInput) -> Result<SupplierDto, String> {
        self.begin_write()?;
        self.engine.upsert_supplier(input)
    }

    pub fn list_catalog_variants_detailed(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<CatalogVariantDetailDto>, String> {
        self.note_read();
        self.engine.list_catalog_variants_detailed(outlet_id)
    }

    pub fn upsert_catalog_variant(
        &self,
        input: UpsertCatalogVariantInput,
    ) -> Result<CatalogVariantDetailDto, String> {
        self.begin_write()?;
        self.engine.upsert_catalog_variant(input)
    }

    pub fn delete_catalog_variant(
        &self,
        variant_id: &str,
        performed_by_user_id: &str,
    ) -> Result<DeleteCatalogVariantResult, String> {
        self.begin_write()?;
        self.engine
            .delete_catalog_variant(variant_id, performed_by_user_id)
    }

    pub fn list_modifier_groups_with_modifiers(
        &self,
    ) -> Result<Vec<ModifierGroupWithItemsDto>, String> {
        self.note_read();
        self.engine.list_modifier_groups_with_modifiers()
    }

    pub fn upsert_modifier_group(
        &self,
        input: UpsertModifierGroupInput,
    ) -> Result<ModifierGroupWithItemsDto, String> {
        self.begin_write()?;
        self.engine.upsert_modifier_group(input)
    }

    pub fn delete_modifier_group(&self, group_id: &str) -> Result<(), String> {
        self.begin_write()?;
        self.engine.delete_modifier_group(group_id)
    }

    pub fn upsert_modifier_item(&self, input: UpsertModifierItemInput) -> Result<ModifierDto, String> {
        self.begin_write()?;
        self.engine.upsert_modifier_item(input)
    }

    pub fn delete_modifier_item(&self, modifier_id: &str) -> Result<(), String> {
        self.begin_write()?;
        self.engine.delete_modifier_item(modifier_id)
    }

    pub fn list_kitchen_orders_all_stations(
        &self,
        outlet_id: &str,
        include_served: bool,
    ) -> Result<Vec<KitchenOrderTicketDto>, String> {
        self.note_read();
        self.engine
            .list_kitchen_orders_all_stations(outlet_id, include_served)
    }

    pub fn list_shifts_history(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<PosShiftDto>, String> {
        self.note_read();
        self.engine.list_shifts_history(outlet_id, limit)
    }

    pub fn list_cash_drawer_movements(
        &self,
        shift_id: &str,
    ) -> Result<Vec<CashDrawerMovementRecord>, String> {
        self.note_read();
        self.engine.list_cash_drawer_movements(shift_id)
    }

    pub fn list_recent_sales_orders(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<SalesOrderHistoryDto>, String> {
        self.note_read();
        self.engine.list_recent_sales_orders(outlet_id, limit)
    }

    pub fn list_inventory_transactions(
        &self,
        outlet_id: &str,
        limit: usize,
        variant_id: Option<&str>,
    ) -> Result<Vec<InventoryLedgerEntryDto>, String> {
        self.note_read();
        self.engine
            .list_inventory_transactions(outlet_id, limit, variant_id)
    }

    pub fn list_purchase_orders_history(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<PurchaseOrderHistoryDto>, String> {
        self.note_read();
        self.engine.list_purchase_orders_history(outlet_id, limit)
    }

    pub fn list_transfer_orders_history(
        &self,
        limit: usize,
    ) -> Result<Vec<TransferOrderHistoryDto>, String> {
        self.note_read();
        self.engine.list_transfer_orders_history(limit)
    }

    pub fn list_security_audit_logs(
        &self,
        limit: usize,
    ) -> Result<Vec<SecurityAuditLogEntryDto>, String> {
        self.note_read();
        self.engine.list_security_audit_logs(limit)
    }

    pub fn is_system_onboarded(&self) -> Result<bool, String> {
        self.note_read();
        self.engine.is_system_onboarded()
    }

    pub fn initialize_first_run_onboarding(
        &self,
        input: FirstRunOnboardingInput,
    ) -> Result<FirstRunOnboardingResult, String> {
        self.begin_write()?;
        self.engine.initialize_first_run_onboarding(input)
    }

    // --- QR Guest & Held Bills ---
    pub fn get_qr_ordering_config(&self) -> Result<QrOrderingConfigDto, String> {
        self.note_read();
        self.engine.get_qr_ordering_config()
    }

    pub fn update_qr_ordering_config(
        &self,
        next_cfg: QrOrderingConfigDto,
        updated_by_user_id: &str,
    ) -> Result<QrOrderingConfigDto, String> {
        self.begin_write()?;
        self.engine
            .update_qr_ordering_config(next_cfg, updated_by_user_id)
    }

    pub fn open_table_qr_session(
        &self,
        input: OpenTableQrSessionInput,
    ) -> Result<TableQrSessionDto, String> {
        self.begin_write()?;
        self.engine.open_table_qr_session(input)
    }

    pub fn list_table_qr_sessions(
        &self,
        outlet_id: &str,
        base_url: Option<&str>,
    ) -> Result<Vec<TableQrSessionDto>, String> {
        self.note_read();
        self.engine.list_table_qr_sessions(outlet_id, base_url)
    }

    pub fn revoke_table_qr_session(
        &self,
        outlet_id: &str,
        table_label: &str,
        actor_user_id: &str,
    ) -> Result<bool, String> {
        self.begin_write()?;
        self.engine
            .revoke_table_qr_session(outlet_id, table_label, actor_user_id)
    }

    pub fn verify_table_qr_token(
        &self,
        outlet_id: &str,
        table_label: &str,
        raw_token: &str,
    ) -> Result<VerifyTableQrTokenResult, String> {
        self.note_read();
        self.engine
            .verify_table_qr_token(outlet_id, table_label, raw_token)
    }

    pub fn submit_guest_order(
        &self,
        input: SubmitGuestOrderInput,
    ) -> Result<GuestOrderRecordDto, String> {
        self.begin_write()?;
        self.engine.submit_guest_order(input)
    }

    pub fn list_guest_orders(&self, outlet_id: &str) -> Result<Vec<GuestOrderRecordDto>, String> {
        self.note_read();
        self.engine.list_guest_orders(outlet_id)
    }

    pub fn get_guest_order_status_by_id(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        tracking_token: Option<&str>,
    ) -> Result<Option<GuestOrderRecordDto>, String> {
        self.note_read();
        self.engine
            .get_guest_order_status_by_id(outlet_id, guest_order_id, tracking_token)
    }

    pub fn get_guest_table_bill_summary(
        &self,
        outlet_id: &str,
        table_label: &str,
        raw_token: &str,
    ) -> Result<Option<GuestTableBillSummaryDto>, String> {
        self.note_read();
        self.engine
            .get_guest_table_bill_summary(outlet_id, table_label, raw_token)
    }

    pub fn compute_guest_menu_availability_map(
        &self,
        outlet_id: &str,
    ) -> Result<HashMap<String, bool>, String> {
        self.note_read();
        self.engine.compute_guest_menu_availability_map(outlet_id)
    }

    pub fn settle_table_qr_orders_and_sessions(
        &self,
        outlet_id: &str,
        table_label: &str,
        actor_user_id: &str,
    ) -> Result<SettleTableQrResult, String> {
        self.begin_write()?;
        self.engine
            .settle_table_qr_orders_and_sessions(outlet_id, table_label, actor_user_id)
    }

    pub fn submit_guest_service_call(
        &self,
        input: SubmitGuestServiceCallInput,
    ) -> Result<GuestServiceCallDto, String> {
        self.begin_write()?;
        self.engine.submit_guest_service_call(input)
    }

    pub fn list_guest_service_calls(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<GuestServiceCallDto>, String> {
        self.note_read();
        self.engine.list_guest_service_calls(outlet_id)
    }

    pub fn acknowledge_guest_service_call(
        &self,
        outlet_id: &str,
        call_id: &str,
        actor_user_id: &str,
        actor_display_name: &str,
    ) -> Result<GuestServiceCallDto, String> {
        self.begin_write()?;
        self.engine.acknowledge_guest_service_call(
            outlet_id,
            call_id,
            actor_user_id,
            actor_display_name,
        )
    }

    pub fn accept_guest_order_to_held_bill_and_kds(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        actor_user_id: &str,
        actor_display_name: &str,
    ) -> Result<AcceptGuestOrderResult, String> {
        self.begin_write()?;
        self.engine.accept_guest_order_to_held_bill_and_kds(
            outlet_id,
            guest_order_id,
            actor_user_id,
            actor_display_name,
        )
    }

    pub fn reject_guest_order(
        &self,
        outlet_id: &str,
        guest_order_id: &str,
        reason: &str,
        actor_user_id: &str,
    ) -> Result<GuestOrderRecordDto, String> {
        self.begin_write()?;
        self.engine
            .reject_guest_order(outlet_id, guest_order_id, reason, actor_user_id)
    }

    pub fn list_held_bills(&self, outlet_id: &str) -> Result<Vec<HeldBillRecordDto>, String> {
        self.note_read();
        self.engine.list_held_bills(outlet_id)
    }

    pub fn upsert_held_bill(
        &self,
        input: UpsertHeldBillInput,
    ) -> Result<Vec<HeldBillRecordDto>, String> {
        self.begin_write()?;
        self.engine.upsert_held_bill(input)
    }

    pub fn claim_held_bill(&self, input: ClaimHeldBillInput) -> Result<ClaimHeldBillResult, String> {
        self.begin_write()?;
        self.engine.claim_held_bill(input)
    }

    pub fn release_held_bill_claim(
        &self,
        input: ReleaseHeldBillClaimInput,
    ) -> Result<Vec<HeldBillRecordDto>, String> {
        self.begin_write()?;
        self.engine.release_held_bill_claim(input)
    }

    pub fn void_held_bill(&self, input: VoidHeldBillInput) -> Result<VoidHeldBillResult, String> {
        self.begin_write()?;
        self.engine.void_held_bill(input)
    }

    pub fn void_held_bill_item(
        &self,
        input: VoidHeldBillItemInput,
    ) -> Result<VoidHeldBillItemResult, String> {
        self.begin_write()?;
        self.engine.void_held_bill_item(input)
    }

    // --- Construction B2B ---
    pub fn list_variant_construction_specs(
        &self,
    ) -> Result<Vec<VariantConstructionSpecDto>, String> {
        self.note_read();
        self.engine.list_variant_construction_specs()
    }

    pub fn upsert_variant_construction_spec(
        &self,
        input: VariantConstructionSpecDto,
    ) -> Result<VariantConstructionSpecDto, String> {
        self.begin_write()?;
        self.engine.upsert_variant_construction_spec(input)
    }

    pub fn list_variant_uom_packs(
        &self,
        variant_id: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<VariantUomPackDto>, String> {
        self.note_read();
        self.engine
            .list_variant_uom_packs(variant_id, include_inactive)
    }

    pub fn find_uom_pack_by_barcode(
        &self,
        barcode: &str,
    ) -> Result<Option<VariantUomPackDto>, String> {
        self.note_read();
        self.engine.find_uom_pack_by_barcode(barcode)
    }

    pub fn upsert_variant_uom_pack(
        &self,
        input: UpsertVariantUomPackInput,
    ) -> Result<VariantUomPackDto, String> {
        self.begin_write()?;
        self.engine.upsert_variant_uom_pack(input)
    }

    pub fn delete_variant_uom_pack(&self, pack_id: &str) -> Result<(), String> {
        self.begin_write()?;
        self.engine.delete_variant_uom_pack(pack_id)
    }

    pub fn list_variant_price_tiers(
        &self,
        variant_id: Option<&str>,
    ) -> Result<Vec<VariantPriceTierDto>, String> {
        self.note_read();
        self.engine.list_variant_price_tiers(variant_id)
    }

    pub fn upsert_variant_price_tier(
        &self,
        input: UpsertVariantPriceTierInput,
    ) -> Result<VariantPriceTierDto, String> {
        self.begin_write()?;
        self.engine.upsert_variant_price_tier(input)
    }

    pub fn delete_variant_price_tier(&self, tier_rule_id: &str) -> Result<(), String> {
        self.begin_write()?;
        self.engine.delete_variant_price_tier(tier_rule_id)
    }

    pub fn execute_bulk_price_update(
        &self,
        input: BulkPriceUpdateInput,
    ) -> Result<BulkPriceUpdateResultDto, String> {
        self.begin_write()?;
        self.engine.execute_bulk_price_update(input)
    }

    pub fn list_customers(
        &self,
        search: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<CustomerDto>, String> {
        self.note_read();
        self.engine.list_customers(search, include_inactive)
    }

    pub fn upsert_customer(&self, input: UpsertCustomerInput) -> Result<CustomerDto, String> {
        self.begin_write()?;
        self.engine.upsert_customer(input)
    }

    pub fn list_customer_projects(
        &self,
        customer_id: Option<&str>,
        include_inactive: bool,
    ) -> Result<Vec<CustomerProjectDto>, String> {
        self.note_read();
        self.engine
            .list_customer_projects(customer_id, include_inactive)
    }

    pub fn upsert_customer_project(
        &self,
        input: UpsertCustomerProjectInput,
    ) -> Result<CustomerProjectDto, String> {
        self.begin_write()?;
        self.engine.upsert_customer_project(input)
    }

    pub fn get_customer_ar_summary(
        &self,
        customer_id: &str,
    ) -> Result<CustomerArSummaryDto, String> {
        self.note_read();
        self.engine.get_customer_ar_summary(customer_id)
    }

    pub fn estimate_material_quantity(
        &self,
        variant_id: &str,
        area_sqm_milli: MilliUnit,
        waste_bps: Option<BasisPoints>,
        coverage_milli_override: Option<MilliUnit>,
    ) -> Result<MaterialEstimatorResultDto, String> {
        self.note_read();
        self.engine.estimate_material_quantity(
            variant_id,
            area_sqm_milli,
            waste_bps,
            coverage_milli_override,
        )
    }

    pub fn search_serial_lot_or_tint_history(
        &self,
        outlet_id: &str,
        query: &str,
        limit: usize,
    ) -> Result<Vec<SerialLotTintHistoryDto>, String> {
        self.note_read();
        self.engine
            .search_serial_lot_or_tint_history(outlet_id, query, limit)
    }

    pub fn list_pending_customer_pickups_by_variant(
        &self,
        outlet_id: &str,
    ) -> Result<Vec<VariantPendingCustomerPickupDto>, String> {
        self.note_read();
        self.engine
            .list_pending_customer_pickups_by_variant(outlet_id)
    }

    pub fn list_quotations(
        &self,
        outlet_id: &str,
        limit: usize,
    ) -> Result<Vec<QuotationDto>, String> {
        self.note_read();
        self.engine.list_quotations(outlet_id, limit)
    }

    pub fn get_quotation_by_id(&self, quotation_id: &str) -> Result<Option<QuotationDto>, String> {
        self.note_read();
        self.engine.get_quotation_by_id(quotation_id)
    }

    pub fn upsert_quotation(&self, input: UpsertQuotationInput) -> Result<QuotationDto, String> {
        self.begin_write()?;
        self.engine.upsert_quotation(input)
    }

    pub fn update_quotation_status(
        &self,
        quotation_id: &str,
        status: QuotationStatus,
        outlet_id: Option<&str>,
    ) -> Result<QuotationDto, String> {
        self.begin_write()?;
        self.engine
            .update_quotation_status(quotation_id, status, outlet_id)
    }

    pub fn list_order_remaining_deliveries(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
    ) -> Result<Vec<OrderLineRemainingDeliveryDto>, String> {
        self.note_read();
        self.engine
            .list_order_remaining_deliveries(outlet_id, sales_order_id)
    }

    pub fn list_delivery_orders(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<DeliveryOrderDto>, String> {
        self.note_read();
        self.engine
            .list_delivery_orders(outlet_id, sales_order_id, limit)
    }

    pub fn get_delivery_order_by_id(
        &self,
        delivery_order_id: &str,
    ) -> Result<Option<DeliveryOrderDto>, String> {
        self.note_read();
        self.engine.get_delivery_order_by_id(delivery_order_id)
    }

    pub fn create_partial_delivery(
        &self,
        input: CreatePartialDeliveryInput,
    ) -> Result<DeliveryOrderDto, String> {
        self.begin_write()?;
        self.engine.create_partial_delivery(input)
    }

    pub fn update_delivery_order_status(
        &self,
        input: UpdateDeliveryOrderStatusInput,
    ) -> Result<DeliveryOrderDto, String> {
        self.begin_write()?;
        self.engine.update_delivery_order_status(input)
    }

    pub fn list_ar_invoices(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        project_id: Option<&str>,
        open_only: bool,
        overdue_only: bool,
    ) -> Result<Vec<ArInvoiceDto>, String> {
        self.note_read();
        self.engine
            .list_ar_invoices(outlet_id, customer_id, project_id, open_only, overdue_only)
    }

    pub fn list_ar_payments(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ArPaymentDto>, String> {
        self.note_read();
        self.engine.list_ar_payments(outlet_id, customer_id, limit)
    }

    pub fn record_ar_payment(&self, input: RecordArPaymentInput) -> Result<ArPaymentDto, String> {
        self.begin_write()?;
        self.engine.record_ar_payment(input)
    }

    pub fn reverse_ar_payment(&self, input: ReverseArPaymentInput) -> Result<ArPaymentDto, String> {
        self.begin_write()?;
        self.engine.reverse_ar_payment(input)
    }

    pub fn list_ar_billing_statements(
        &self,
        outlet_id: &str,
        customer_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<ArBillingStatementDto>, String> {
        self.note_read();
        self.engine
            .list_ar_billing_statements(outlet_id, customer_id, limit)
    }

    pub fn create_ar_billing_statement(
        &self,
        input: CreateArBillingStatementInput,
    ) -> Result<ArBillingStatementDto, String> {
        self.begin_write()?;
        self.engine.create_ar_billing_statement(input)
    }

    pub fn list_sales_returns(
        &self,
        outlet_id: &str,
        sales_order_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<SalesReturnDto>, String> {
        self.note_read();
        self.engine
            .list_sales_returns(outlet_id, sales_order_id, limit)
    }

    pub fn get_sales_return_by_id(
        &self,
        sales_return_id: &str,
    ) -> Result<Option<SalesReturnDto>, String> {
        self.note_read();
        self.engine.get_sales_return_by_id(sales_return_id)
    }

    pub fn create_partial_sales_return(
        &self,
        input: CreatePartialSalesReturnInput,
    ) -> Result<SalesReturnDto, String> {
        self.begin_write()?;
        self.engine.create_partial_sales_return(input)
    }

    pub fn reverse_sales_return(
        &self,
        input: ReverseSalesReturnInput,
    ) -> Result<SalesReturnDto, String> {
        self.begin_write()?;
        self.engine.reverse_sales_return(input)
    }

    pub fn generate_ar_aging_report(
        &self,
        outlet_id: &str,
        as_of_local_date: Option<&str>,
    ) -> Result<ArAgingReportDto, String> {
        self.note_read();
        self.engine
            .generate_ar_aging_report(outlet_id, as_of_local_date)
    }

    pub fn list_ar_payment_slip_hashes(&self, ar_payment_id: &str) -> Result<Vec<String>, String> {
        self.note_read();
        self.engine.list_ar_payment_slip_hashes(ar_payment_id)
    }

    pub fn approve_staff_draft_atomic(
        &self,
        draft_id: &str,
        reviewed_by_user_id: &str,
        upsert_input: UpsertCatalogVariantInput,
        resolved_category_name: Option<String>,
        cost_micro_baht: Option<rube_shared_contracts::fixed_point::MicroBaht>,
        receive_qty_milli: Option<rube_shared_contracts::fixed_point::MilliUnit>,
        notes: Option<String>,
    ) -> Result<
        (
            rube_shared_contracts::staff_scanner::StaffProductDraftDto,
            CatalogVariantDetailDto,
        ),
        String,
    > {
        self.begin_write()?;
        self.engine.approve_staff_draft_atomic(
            draft_id,
            reviewed_by_user_id,
            upsert_input,
            resolved_category_name,
            cost_micro_baht,
            receive_qty_milli,
            notes,
        )
    }

    pub fn finalize_staff_draft_approved_image(
        &self,
        draft_id: &str,
        approved_image_url: Option<String>,
    ) -> Result<Option<rube_shared_contracts::staff_scanner::StaffProductDraftDto>, String> {
        self.begin_write()?;
        self.engine
            .finalize_staff_draft_approved_image(draft_id, approved_image_url)
    }

    /// R3-H05: Updates a variant's barcode through LocalIpcBridge so UPS Low-Battery Read-Only Lock
    /// and Cluster Read-Only Quarantine (HTTP 423) fencing are strictly enforced.
    pub fn update_variant_barcode(
        &self,
        variant_id: &str,
        barcode: &str,
    ) -> Result<(), String> {
        self.begin_write()?;
        self.engine.update_variant_barcode(variant_id, barcode)?;
        self.emit_cluster_logical_tx("VARIANT_BARCODE", variant_id);
        Ok(())
    }
}
