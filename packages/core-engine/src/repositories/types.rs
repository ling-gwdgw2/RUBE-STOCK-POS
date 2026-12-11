//! RUBE-STOCK-POS v4.0 Core Engine Repository DTOs & Input/Result Contracts (`types.rs`)
//!
//! Mirrors `packages/core-engine/src/runtime/domains/engine-types.ts` with `#[serde(rename_all = "camelCase")]`
//! and zero floating-point types.

use rube_shared_contracts::construction::SalesOrderConstructionSummaryDto;
use rube_shared_contracts::currency::{
    CashRoundingStepMajor, CountryCode, FiscalConfigDto, FxCashTenderDetailDto, FxRatesConfigDto,
    LaoQrVerificationPolicy, LocaleCode, ShiftFxCashSummaryDto,
};
use rube_shared_contracts::fixed_point::{BasisPoints, MicroBaht, MilliUnit, Satang, TaxMode};
use rube_shared_contracts::ipc_commands::{
    BusinessProfile, CheckoutPaymentMethod, GuestMenuBadgeId, ItemVariantDto, ModifierDto,
    PosOrderType, ShiftStatus, UserRole,
};
use serde::{Deserialize, Serialize};

pub const DEV_SQLCIPHER_RAW_HEX_KEY_64: &str =
    "98483C6EB40B6C31A448C22A66DED3B5E5E8D5119CAC8327B655C8B5C4836489";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LandedCostType {
    Freight,
    CustomsDuty,
    Insurance,
    Handling,
    Other,
}

impl LandedCostType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Freight => "FREIGHT",
            Self::CustomsDuty => "CUSTOMS_DUTY",
            Self::Insurance => "INSURANCE",
            Self::Handling => "HANDLING",
            Self::Other => "OTHER",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoItemInput {
    pub variant_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uom_pack_id: Option<String>,
    pub ordered_qty_milli: MilliUnit,
    pub received_qty_milli: MilliUnit,
    pub base_unit_cost_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoLandedCostInput {
    pub cost_type: LandedCostType,
    pub description: String,
    pub amount_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatePurchaseOrderInput {
    #[serde(default)]
    pub po_number: String,
    #[serde(default)]
    pub outlet_id: String,
    pub supplier_id: String,
    #[serde(default)]
    pub created_by_user_id: String,
    pub items: Vec<PoItemInput>,
    #[serde(default)]
    pub landed_costs: Vec<PoLandedCostInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoReceivePreviewLine {
    pub variant_id: String,
    pub item_name: String,
    pub received_qty_milli: MilliUnit,
    pub base_unit_cost_micro_baht: MicroBaht,
    pub allocated_landed_cost_micro_baht: i64,
    pub effective_unit_cost_micro_baht: MicroBaht,
    pub stock_before_milli: MilliUnit,
    pub stock_after_milli: MilliUnit,
    pub mac_before_micro_baht: MicroBaht,
    pub mac_after_micro_baht: MicroBaht,
    pub triggered_negative_stock_guard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PoReceiveResult {
    pub purchase_order_id: String,
    pub po_number: String,
    pub total_landed_cost_satang: Satang,
    pub total_allocated_landed_micro_baht: i64,
    pub lines: Vec<PoReceivePreviewLine>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsumedComponentDto {
    pub component_variant_id: String,
    pub consumed_qty_milli: MilliUnit,
    pub component_cost_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProductionBuildResult {
    pub composite_variant_id: String,
    pub built_qty_milli: MilliUnit,
    pub batch_unit_cost_micro_baht: MicroBaht,
    pub new_composite_stock_milli: MilliUnit,
    pub new_composite_mac_micro_baht: MicroBaht,
    pub consumed_components: Vec<ConsumedComponentDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenPosShiftInput {
    pub outlet_id: String,
    pub terminal_id: String,
    pub opened_by_user_id: String,
    pub shift_number: String,
    pub opening_cash_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CashDrawerMovementType {
    OpeningFloat,
    PaidIn,
    PaidOut,
    CashDrop,
}

impl CashDrawerMovementType {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpeningFloat => "OPENING_FLOAT",
            Self::PaidIn => "PAID_IN",
            Self::PaidOut => "PAID_OUT",
            Self::CashDrop => "CASH_DROP",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordCashDrawerMovementInput {
    #[serde(default)]
    pub shift_id: String,
    pub movement_type: CashDrawerMovementType,
    pub amount_satang: Satang,
    pub reason: String,
    #[serde(default)]
    pub performed_by_user_id: String,
    #[serde(default, alias = "outletId", skip_serializing_if = "Option::is_none")]
    pub expected_outlet_id: Option<String>,
    #[serde(default, alias = "terminalId", skip_serializing_if = "Option::is_none")]
    pub expected_terminal_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CashDrawerMovementRecord {
    pub id: String,
    pub shift_id: String,
    pub movement_type: CashDrawerMovementType,
    pub amount_satang: Satang,
    pub reason: String,
    pub performed_by_user_id: String,
    pub expected_cash_after_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ClosePosShiftBlindDropInput {
    pub shift_id: String,
    pub closed_by_user_id: String,
    pub counted_cash_satang: Satang,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counted_foreign_thb_satang: Option<Satang>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counted_foreign_usd_satang: Option<Satang>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counted_cash_is_native_only: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_outlet_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_terminal_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectedModifierSummaryDto {
    pub modifier_id: String,
    pub name: String,
    pub price_delta_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutOrderLineSummary {
    pub sales_order_item_id: String,
    pub variant_id: String,
    pub item_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unit_name: Option<String>,
    pub quantity_milli: MilliUnit,
    pub unit_price_satang: Satang,
    pub modifiers_total_satang: Satang,
    pub line_total_satang: Satang,
    pub line_cogs_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_kds: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uom_pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_uom_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_qty_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversion_factor_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_unit_price_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutting_fee_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial_or_lot_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warranty_until_iso: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint_formula_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bin_location_snapshot: Option<String>,
    pub selected_modifiers: Vec<SelectedModifierSummaryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutOrderPaymentSummary {
    pub payment_method: CheckoutPaymentMethod,
    pub amount_satang: Satang,
    pub cash_tendered_satang: Option<Satang>,
    pub change_given_satang: Option<Satang>,
    pub sender_bank_code: Option<String>,
    pub slip_trans_ref_last4: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StockDeductionEntryDto {
    pub variant_id: String,
    pub transaction_type: String,
    pub quantity_change_milli: MilliUnit,
    pub unit_cost_micro_baht: MicroBaht,
    pub line_cogs_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutOrderResult {
    pub sales_order_id: String,
    pub idempotency_key: String,
    pub replayed_from_idempotency_key: bool,
    pub receipt_number: String,
    pub abb_tax_invoice_no: String,
    pub outlet_id: String,
    pub terminal_id: String,
    pub shift_id: String,
    pub cashier_id: String,
    pub order_type: PosOrderType,
    pub table_or_queue_no: Option<String>,
    pub tax_mode: TaxMode,
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_discount_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_rounding_discount_satang: Option<Satang>,
    pub net_before_tax_satang: Satang,
    pub tax_satang: Satang,
    pub total_satang: Satang,
    pub total_cogs_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_cogs_micro_baht_string: Option<String>,
    pub payment_method: CheckoutPaymentMethod,
    pub payment_summary_label: String,
    pub payments: Vec<CheckoutOrderPaymentSummary>,
    pub cash_tendered_satang: Option<Satang>,
    pub change_given_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx_tender: Option<FxCashTenderDetailDto>,
    pub sender_bank_code: Option<String>,
    pub slip_trans_ref_last4: Option<String>,
    pub slip_trans_ref_hash: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_trans_ref_hashes: Option<Vec<String>>,
    pub kitchen_order_sequence_id: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settled_held_bill_table_label: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub construction_meta: Option<SalesOrderConstructionSummaryDto>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_delivery_order_id: Option<String>,
    pub lines: Vec<CheckoutOrderLineSummary>,
    pub stock_deductions: Vec<StockDeductionEntryDto>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidSalesOrderInput {
    pub sales_order_id: String,
    pub voided_by_user_id: String,
    pub void_reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReversedLedgerEntryDto {
    pub variant_id: String,
    pub restored_qty_milli: MilliUnit,
    pub historical_unit_cost_micro_baht: MicroBaht,
    pub stock_after_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoidSalesOrderResult {
    pub sales_order_id: String,
    pub receipt_number: String,
    pub abb_tax_invoice_no: String,
    pub refunded_total_satang: Satang,
    pub payment_method: String,
    pub reversed_ledger_entries: Vec<ReversedLedgerEntryDto>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub released_slip_hashes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferItemInput {
    pub variant_id: String,
    pub quantity_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DispatchTransferOrderInput {
    #[serde(default)]
    pub transfer_number: String,
    pub source_outlet_id: String,
    pub destination_outlet_id: String,
    #[serde(default, alias = "dispatchedByUserId")]
    pub performed_by_user_id: String,
    pub items: Vec<TransferItemInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferDispatchedItemDto {
    pub variant_id: String,
    pub quantity_milli: MilliUnit,
    pub transfer_unit_cost_micro_baht: MicroBaht,
    pub source_stock_after_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOrderDispatchResult {
    pub transfer_order_id: String,
    pub transfer_number: String,
    pub source_outlet_id: String,
    pub destination_outlet_id: String,
    pub status: String,
    pub dispatched_items: Vec<TransferDispatchedItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReceiveTransferOrderInput {
    pub transfer_order_id: String,
    #[serde(default)]
    pub received_by_user_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferReceivedItemDto {
    pub variant_id: String,
    pub quantity_milli: MilliUnit,
    pub transfer_unit_cost_micro_baht: MicroBaht,
    pub destination_stock_after_milli: MilliUnit,
    pub destination_mac_after_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOrderReceiveResult {
    pub transfer_order_id: String,
    pub transfer_number: String,
    pub destination_outlet_id: String,
    pub status: String,
    pub received_items: Vec<TransferReceivedItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryCountItemInput {
    pub variant_id: String,
    pub counted_stock_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteInventoryCountInput {
    #[serde(default)]
    pub count_number: String,
    #[serde(default)]
    pub outlet_id: String,
    #[serde(default)]
    pub created_by_user_id: String,
    pub items: Vec<InventoryCountItemInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryCountLineDto {
    pub variant_id: String,
    pub expected_stock_milli: MilliUnit,
    pub counted_stock_milli: MilliUnit,
    pub variance_milli: MilliUnit,
    pub snapshot_unit_cost_micro_baht: MicroBaht,
    pub variance_cost_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryCountResult {
    pub inventory_count_id: String,
    pub count_number: String,
    pub outlet_id: String,
    pub total_variance_satang: Satang,
    pub lines: Vec<InventoryCountLineDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitchenOrderItemDto {
    pub id: String,
    pub item_summary_text: String,
    pub modifiers_summary_text: Option<String>,
    pub quantity_milli: MilliUnit,
    pub status: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitchenOrderTicketDto {
    pub sequence_id: i64,
    pub kitchen_order_id: String,
    pub sales_order_id: String,
    pub outlet_id: String,
    pub station: String,
    pub queue_number: String,
    pub status: String,
    pub created_at: String,
    pub items: Vec<KitchenOrderItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShiftZReportDto {
    pub shift_id: String,
    pub shift_number: String,
    pub outlet_id: String,
    pub terminal_id: String,
    pub status: ShiftStatus,
    pub opened_at: String,
    pub closed_at: Option<String>,
    pub opening_cash_satang: Satang,
    pub cash_sales_satang: Satang,
    #[serde(rename = "promptPayQrSalesSatang")]
    pub prompt_pay_qr_sales_satang: Satang,
    pub card_sales_satang: Satang,
    pub voucher_sales_satang: Satang,
    pub paid_in_satang: Satang,
    pub paid_out_satang: Satang,
    pub cash_drop_satang: Satang,
    pub voided_orders_count: i64,
    pub voided_total_satang: Satang,
    pub completed_orders_count: i64,
    pub gross_sales_satang: Satang,
    pub discount_total_satang: Satang,
    pub net_before_tax_satang: Satang,
    pub vat_total_satang: Satang,
    pub net_sales_total_satang: Satang,
    pub expected_cash_satang: Satang,
    pub counted_cash_satang: Option<Satang>,
    pub cash_variance_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_billed_in_shift_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_collected_cash_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_collected_non_cash_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_wht_deducted_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit_note_cash_refund_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub credit_note_non_cash_refund_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx_cash_summary: Option<ShiftFxCashSummaryDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbbInvoiceLineDto {
    pub sales_order_id: String,
    pub abb_tax_invoice_no: String,
    pub receipt_number: String,
    pub order_type: String,
    pub tax_mode: String,
    pub status: String,
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    pub net_before_tax_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub exempt_delivery_satang: Option<Satang>,
    pub tax_satang: Satang,
    pub total_satang: Satang,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub doc_kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_tax_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_branch_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AbbSalesTaxReportDto {
    pub outlet_id: String,
    pub active_invoice_count: i64,
    pub voided_invoice_count: i64,
    pub total_net_before_tax_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_exempt_delivery_satang: Option<Satang>,
    pub total_vat_satang: Satang,
    pub total_gross_amount_satang: Satang,
    pub invoices: Vec<AbbInvoiceLineDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryValuationLineDto {
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub unit_name: String,
    pub in_stock_milli: MilliUnit,
    pub average_cost_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub average_cost_micro_baht_string: Option<String>,
    pub total_valuation_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_valuation_satang_string: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryValuationReportDto {
    pub outlet_id: String,
    pub total_warehouse_valuation_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_warehouse_valuation_satang_string: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_warehouse_valuation_exceeds_js_safe_int: Option<bool>,
    pub lines: Vec<InventoryValuationLineDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuGrossMarginLineDto {
    pub variant_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub sold_qty_milli: MilliUnit,
    pub gross_revenue_satang: Satang,
    pub total_cogs_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_cogs_micro_baht_string: Option<String>,
    pub total_cogs_satang: Satang,
    pub gross_profit_satang: Satang,
    pub gross_margin_basis_points: BasisPoints,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuGrossMarginReportDto {
    pub outlet_id: String,
    pub total_revenue_satang: Satang,
    pub total_cogs_satang: Satang,
    pub total_gross_profit_satang: Satang,
    pub lines: Vec<MenuGrossMarginLineDto>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReportDateRangeFilter {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub start_date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end_date: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunOnboardingInput {
    pub business_profile: BusinessProfile,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub country_code: Option<CountryCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ui_locale: Option<LocaleCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receipt_locale: Option<LocaleCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vat_rate_bps: Option<BasisPoints>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub default_tax_mode: Option<TaxMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_rounding_step_major: Option<CashRoundingStepMajor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale_price_embedded_multiplier: Option<i64>,
    pub store_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_address: Option<String>,
    pub tax_id: String,
    pub branch_code: String,
    pub rd_pos_reg_no: String,
    pub prompt_pay_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lao_qr_static_template: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lao_qr_verification_policy: Option<LaoQrVerificationPolicy>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx_rates: Option<FxRatesConfigDto>,
    pub owner_display_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub owner_username: Option<String>,
    pub owner_pin: String,
    pub load_demo_sample_catalog: bool,
    pub opening_cash_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StaffUserDto {
    pub id: String,
    pub username: String,
    pub display_name: String,
    pub role: UserRole,
    pub active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreIdentitySettingsDto {
    pub outlet_id: String,
    pub outlet_code: String,
    pub store_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub store_address: Option<String>,
    pub tax_id: String,
    pub branch_code: String,
    pub rd_pos_reg_no: String,
    pub prompt_pay_id: String,
    pub business_profile: BusinessProfile,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fiscal_config: Option<FiscalConfigDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutletDto {
    pub id: String,
    pub code: String,
    pub name: String,
    pub tax_id: Option<String>,
    pub branch_code: String,
    pub rd_pos_reg_no: Option<String>,
    pub is_warehouse: bool,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryDto {
    pub id: String,
    pub name: String,
    pub display_color: String,
    pub kitchen_station: String,
    pub sort_order: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupplierDto {
    pub id: String,
    pub code: String,
    pub name: String,
    pub tax_id: Option<String>,
    pub phone: Option<String>,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogVariantDetailDto {
    #[serde(flatten)]
    pub base: ItemVariantDto,
    pub default_purchase_cost_micro_baht: MicroBaht,
    pub optimal_stock_milli: MilliUnit,
    pub low_stock_threshold_milli: MilliUnit,
    pub category_id: Option<String>,
    pub category_name: String,
    pub category_color: String,
    pub kitchen_station: String,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsertCatalogVariantInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outlet_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_id: Option<String>,
    pub item_name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    pub sku: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub barcode: Option<String>,
    pub unit_name: String,
    pub price_satang: Satang,
    pub default_purchase_cost_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_stock_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low_stock_threshold_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub optimal_stock_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_composite: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub use_production: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_weighted_scale: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_stock: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modifier_group_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_badges: Option<Vec<GuestMenuBadgeId>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub performed_by_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receive_stock_delta_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receive_stock_unit_cost_micro_baht: Option<MicroBaht>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receive_stock_reference_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub receive_stock_reference_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifierGroupWithItemsDto {
    pub id: String,
    pub name: String,
    pub selection_type: String,
    pub min_selections: i64,
    pub max_selections: i64,
    pub modifiers: Vec<ModifierDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderHistoryModifierDto {
    pub name: String,
    pub price_delta_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderHistoryLineDto {
    pub sales_order_item_id: String,
    pub variant_id: String,
    pub item_name: String,
    pub unit_name: String,
    pub quantity_milli: MilliUnit,
    pub unit_price_satang: Satang,
    pub modifiers_total_satang: Satang,
    pub line_total_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_uom_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_qty_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_unit_price_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutting_fee_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub serial_or_lot_tag: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint_formula_code: Option<String>,
    pub modifiers: Vec<SalesOrderHistoryModifierDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderHistoryDto {
    pub sales_order_id: String,
    pub receipt_number: String,
    pub abb_tax_invoice_no: Option<String>,
    pub shift_id: String,
    pub cashier_id: String,
    pub cashier_name: String,
    pub order_type: PosOrderType,
    pub table_or_queue_no: Option<String>,
    pub status: String,
    pub tax_mode: TaxMode,
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub manual_discount_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_rounding_discount_satang: Option<Satang>,
    pub net_before_tax_satang: Satang,
    pub tax_satang: Satang,
    pub total_satang: Satang,
    pub total_cogs_micro_baht: MicroBaht,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_cogs_micro_baht_string: Option<String>,
    pub payment_method: CheckoutPaymentMethod,
    pub payment_summary_label: String,
    pub payments: Vec<CheckoutOrderPaymentSummary>,
    pub cash_tendered_satang: Option<Satang>,
    pub change_given_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fx_tender: Option<FxCashTenderDetailDto>,
    pub sender_bank_code: Option<String>,
    pub slip_trans_ref_last4: Option<String>,
    pub void_reason: Option<String>,
    pub created_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub construction_meta: Option<SalesOrderConstructionSummaryDto>,
    pub lines: Vec<SalesOrderHistoryLineDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryLedgerEntryDto {
    pub id: String,
    pub outlet_id: String,
    pub variant_id: String,
    pub item_name: String,
    pub sku: String,
    pub unit_name: String,
    pub transaction_type: String,
    pub quantity_change_milli: MilliUnit,
    pub stock_before_milli: MilliUnit,
    pub stock_after_milli: MilliUnit,
    pub unit_cost_micro_baht: MicroBaht,
    pub reference_type: String,
    pub reference_id: String,
    pub performed_by_name: String,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PurchaseOrderHistoryDto {
    pub id: String,
    pub po_number: String,
    pub outlet_id: String,
    pub supplier_id: String,
    pub supplier_name: String,
    pub status: String,
    pub subtotal_satang: Satang,
    pub total_landed_cost_satang: Satang,
    pub grand_total_satang: Satang,
    pub line_count: i64,
    pub received_at: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOrderHistoryItemDto {
    pub variant_id: String,
    pub item_name: String,
    pub unit_name: String,
    pub quantity_milli: MilliUnit,
    pub transfer_unit_cost_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransferOrderHistoryDto {
    pub id: String,
    pub transfer_number: String,
    pub source_outlet_id: String,
    pub source_outlet_name: String,
    pub destination_outlet_id: String,
    pub destination_outlet_name: String,
    pub status: String,
    pub dispatched_at: Option<String>,
    pub received_at: Option<String>,
    pub created_at: String,
    pub items: Vec<TransferOrderHistoryItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecurityAuditLogEntryDto {
    pub id: i64,
    pub event_type: String,
    pub actor_user_id: Option<String>,
    pub terminal_id: Option<String>,
    pub target_key: Option<String>,
    pub old_value_redacted: Option<String>,
    pub new_value_redacted: Option<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsbBackupExportResult {
    pub written_backup_path: String,
    pub evicted_oldest_backup_path: Option<String>,
    pub retained_backups_count: usize,
    pub cleaned_orphaned_part_files_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FirstRunOnboardingResult {
    pub onboarded: bool,
    pub outlet_id: String,
    pub terminal_id: String,
    pub owner_user_id: String,
    pub shift_id: String,
    pub seeded_catalog_count: usize,
}
