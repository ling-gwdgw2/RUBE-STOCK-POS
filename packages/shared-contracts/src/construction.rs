//! Construction Materials Mode (`CONSTRUCTION`) Shared Contracts & Fixed-Point Math (`construction.rs`)

use crate::currency::{
    compute_order_financial_totals, round_minor_to_currency_unit, CashRoundingStepMajor,
    CurrencyCode, OrderFinancialComputationInput,
};
use crate::fixed_point::{
    assert_non_negative_i64, assert_positive_i64, round_div_i128, to_safe_i64, BasisPoints,
    FixedPointError, MicroBaht, MilliUnit, Satang, TaxMode, SATANG_TO_MICRO_BAHT,
    SCALE_BASIS_POINTS, SCALE_MILLI,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CustomerPriceTier {
    Retail,
    Contractor,
    Wholesale,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum YardStationCode {
    None,
    CementSand,
    SteelPipe,
    PaintHardware,
    TimberRoof,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConstructionDocumentType {
    AbbReceipt,
    FullTaxInvoice,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConstructionPaymentTermsMode {
    Immediate,
    Deposit,
    CreditAr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeliveryDispatchMode {
    FullNow,
    HoldForLater,
    PartialNow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ReturnItemCondition {
    Resellable,
    Damaged,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ConstructionA4FormKind {
    Qt,
    Inv,
    Dn,
    Bl,
    ArRcp,
    Cn,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BulkPriceUpdateMode {
    DeltaSatang,
    PercentBps,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum QuotationStatus {
    Draft,
    Sent,
    Converted,
    Expired,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DeliveryOrderStatus {
    PendingPicking,
    Dispatched,
    Delivered,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ArInvoiceKind {
    DepositBalance,
    CreditAr,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ArInvoiceStatus {
    Open,
    Partial,
    Paid,
    Voided,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ArPaymentMethod {
    Cash,
    #[serde(rename = "PROMPTPAY_QR")]
    PromptpayQr,
    Card,
    BankTransfer,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum EntryKind {
    Original,
    Reversal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ArStatementStatus {
    Issued,
    Settled,
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SalesReturnRefundMethod {
    Cash,
    BankTransfer,
    ArCreditOffset,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantConstructionSpecDto {
    pub variant_id: String,
    pub brand: String,
    pub spec_summary: String,
    pub dimension_text: String,
    pub yard_station: YardStationCode,
    pub bin_location: String,
    pub weight_grams_per_base_unit: i64,
    pub coverage_milli_per_unit: MilliUnit,
    pub allow_cut_to_length: bool,
    pub cutting_fee_per_cut_satang: Satang,
    pub require_serial_or_lot: bool,
    pub default_warranty_days: i64,
    pub min_margin_bps: BasisPoints,
    pub block_below_cost: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantUomPackDto {
    pub id: String,
    pub variant_id: String,
    pub uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub barcode: Option<String>,
    pub retail_price_satang: Satang,
    pub contractor_price_satang: Option<Satang>,
    pub wholesale_price_satang: Option<Satang>,
    pub can_sell: bool,
    pub can_purchase: bool,
    pub is_default_sell: bool,
    pub is_default_purchase: bool,
    pub sort_order: i64,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantPriceTierDto {
    pub id: String,
    pub variant_id: String,
    pub uom_pack_id: Option<String>,
    pub price_tier: CustomerPriceTier,
    pub min_qty_milli: MilliUnit,
    pub unit_price_satang: Satang,
    pub active: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPriceUpdateInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub outlet_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub brand: Option<String>,
    pub mode: BulkPriceUpdateMode,
    pub delta_value: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub apply_to_tiers: Option<Vec<CustomerPriceTier>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub round_to_nearest_satang: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub performed_by_user_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPriceUpdateLineDto {
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub old_retail_satang: Satang,
    pub new_retail_satang: Satang,
    pub updated_packs_count: i64,
    pub updated_tier_rules_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BulkPriceUpdateResultDto {
    pub dry_run: bool,
    pub updated_variants_count: i64,
    pub lines: Vec<BulkPriceUpdateLineDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerDto {
    pub id: String,
    pub customer_code: String,
    pub name: String,
    pub contact_person: String,
    pub phone: String,
    pub tax_id: String,
    pub branch_code: String,
    pub billing_address: String,
    pub default_site_address: String,
    pub price_tier: CustomerPriceTier,
    pub credit_enabled: bool,
    pub credit_limit_satang: Satang,
    pub payment_term_days: i64,
    pub notes: String,
    pub active: bool,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerProjectDto {
    pub id: String,
    pub customer_id: String,
    pub project_code: String,
    pub project_name: String,
    pub site_address: String,
    pub site_contact_name: String,
    pub site_contact_phone: String,
    pub project_budget_satang: Satang,
    pub active: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomerArSummaryDto {
    pub customer: CustomerDto,
    pub projects: Vec<CustomerProjectDto>,
    pub open_invoices_count: i64,
    pub overdue_invoices_count: i64,
    pub total_unpaid_balance_satang: Satang,
    pub overdue_balance_satang: Satang,
    pub available_credit_satang: Satang,
    pub is_over_credit_limit: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotationItemInput {
    pub variant_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uom_pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_uom_name: Option<String>,
    pub sold_qty_milli: MilliUnit,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_unit_price_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cut_instructions: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cutting_fee_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotationItemDto {
    pub id: String,
    pub quotation_id: String,
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub uom_pack_id: Option<String>,
    pub sold_uom_name: String,
    pub sold_qty_milli: MilliUnit,
    pub conversion_factor_milli: MilliUnit,
    pub base_qty_milli: MilliUnit,
    pub sold_unit_price_satang: Satang,
    pub cut_instructions: String,
    pub cutting_fee_satang: Satang,
    pub line_total_satang: Satang,
    pub notes: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotationDto {
    pub id: String,
    pub quote_number: String,
    pub outlet_id: String,
    pub customer_id: Option<String>,
    pub project_id: Option<String>,
    pub customer_name_snapshot: String,
    pub project_name_snapshot: String,
    pub site_address: String,
    pub price_tier_applied: CustomerPriceTier,
    pub tax_mode: TaxMode,
    pub subtotal_satang: Satang,
    pub discount_satang: Satang,
    pub cutting_fee_total_satang: Satang,
    pub delivery_fee_satang: Satang,
    pub delivery_fee_taxable: bool,
    pub tax_satang: Satang,
    pub total_satang: Satang,
    pub estimated_weight_grams: i64,
    pub valid_until_iso: String,
    pub status: QuotationStatus,
    pub converted_sales_order_id: Option<String>,
    pub notes: String,
    pub created_by: String,
    pub created_at: String,
    pub updated_at: String,
    pub items: Vec<QuotationItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InitialDeliveryLineInput {
    pub line_index: usize,
    pub delivered_sold_qty_milli: MilliUnit,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutConstructionMetaInput {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_name_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_tax_id_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_branch_code_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub customer_address_override: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub requested_price_tier: Option<CustomerPriceTier>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_fee_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_fee_taxable: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub site_address: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub truck_driver_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub document_type: Option<ConstructionDocumentType>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payment_terms_mode: Option<ConstructionPaymentTermsMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub immediate_paid_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub due_date_iso: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quotation_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub delivery_dispatch_mode: Option<DeliveryDispatchMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub initial_delivery_lines: Option<Vec<InitialDeliveryLineInput>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enqueue_yard_picking: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesOrderConstructionSummaryDto {
    pub sales_order_id: String,
    pub customer_id: Option<String>,
    pub project_id: Option<String>,
    pub customer_name_snapshot: String,
    pub customer_tax_id_snapshot: String,
    pub customer_branch_code_snapshot: String,
    pub customer_address_snapshot: String,
    pub project_name_snapshot: String,
    pub price_tier_applied: CustomerPriceTier,
    pub merchandise_subtotal_satang: Satang,
    pub cutting_fee_total_satang: Satang,
    pub delivery_fee_satang: Satang,
    pub delivery_fee_taxable: bool,
    pub total_weight_grams: i64,
    pub site_address: String,
    pub truck_driver_note: String,
    pub document_type: ConstructionDocumentType,
    pub full_tax_invoice_no: Option<String>,
    pub payment_terms_mode: ConstructionPaymentTermsMode,
    pub quotation_id: Option<String>,
    pub credit_warning_bypassed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_invoice_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_invoice_number: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ar_balance_satang: Option<Satang>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryOrderItemDto {
    pub id: String,
    pub delivery_order_id: String,
    pub sales_order_item_id: String,
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub sold_uom_name: String,
    pub delivered_sold_qty_milli: MilliUnit,
    pub delivered_base_qty_milli: MilliUnit,
    pub cut_instructions_snapshot: String,
    pub bin_location_snapshot: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeliveryOrderDto {
    pub id: String,
    pub delivery_number: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub outlet_id: String,
    pub customer_id: Option<String>,
    pub customer_name: String,
    pub project_id: Option<String>,
    pub project_name: String,
    pub trip_sequence: i64,
    pub site_address: String,
    pub driver_or_plate: String,
    pub receiver_name: String,
    pub trip_weight_grams: i64,
    pub status: DeliveryOrderStatus,
    pub linked_yard_ticket_id: Option<String>,
    pub notes: String,
    pub created_by: String,
    pub created_at: String,
    pub delivered_at: Option<String>,
    pub items: Vec<DeliveryOrderItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderLineRemainingDeliveryDto {
    pub sales_order_item_id: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub customer_name: String,
    pub project_name: String,
    pub site_address: String,
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub sold_uom_name: String,
    pub conversion_factor_milli: MilliUnit,
    pub ordered_sold_qty_milli: MilliUnit,
    pub returned_sold_qty_milli: MilliUnit,
    pub delivered_sold_qty_milli: MilliUnit,
    pub remaining_sold_qty_milli: MilliUnit,
    pub remaining_base_qty_milli: MilliUnit,
    pub cut_instructions: String,
    pub bin_location: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VariantPendingCustomerPickupDto {
    pub variant_id: String,
    pub pending_base_qty_milli: MilliUnit,
    pub orders_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArInvoiceDto {
    pub id: String,
    pub sales_order_id: String,
    pub receipt_number: String,
    pub full_tax_invoice_no: Option<String>,
    pub outlet_id: String,
    pub customer_id: String,
    pub customer_name: String,
    pub project_id: Option<String>,
    pub project_name: String,
    pub invoice_number: String,
    pub invoice_kind: ArInvoiceKind,
    pub billed_satang: Satang,
    pub paid_satang: Satang,
    pub wht_settled_satang: Satang,
    pub discount_settled_satang: Satang,
    pub credit_note_satang: Satang,
    pub balance_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tax_mode: Option<TaxMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order_total_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order_tax_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub order_net_before_tax_satang: Option<Satang>,
    pub due_date_iso: String,
    pub is_overdue: bool,
    pub days_past_due: i64,
    pub status: ArInvoiceStatus,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentLegInput {
    pub payment_method: ArPaymentMethod,
    pub amount_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_trans_ref_raw: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentAllocationInput {
    pub ar_invoice_id: String,
    pub allocated_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wht_share_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discount_share_satang: Option<Satang>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentLegDto {
    pub id: String,
    pub payment_method: ArPaymentMethod,
    pub amount_satang: Satang,
    pub linked_cash_movement_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentAllocationDto {
    pub ar_invoice_id: String,
    pub invoice_number: String,
    pub allocated_satang: Satang,
    pub wht_share_satang: Satang,
    pub discount_share_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArPaymentDto {
    pub id: String,
    pub ar_receipt_number: String,
    pub entry_kind: EntryKind,
    pub reversal_of_payment_id: Option<String>,
    pub is_reversed: bool,
    pub customer_id: String,
    pub customer_name: String,
    pub outlet_id: String,
    pub terminal_id: String,
    pub shift_id: String,
    pub cash_or_bank_received_satang: Satang,
    pub wht_deducted_satang: Satang,
    pub wht_certificate_ref: String,
    pub settlement_discount_satang: Satang,
    pub total_settled_satang: Satang,
    pub notes: String,
    pub received_by: String,
    pub authorized_by_manager_id: Option<String>,
    pub created_at: String,
    pub legs: Vec<ArPaymentLegDto>,
    pub allocations: Vec<ArPaymentAllocationDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArBillingStatementItemDto {
    pub ar_invoice_id: String,
    pub invoice_number: String,
    pub sales_order_receipt_no: String,
    pub due_date_iso: String,
    pub billed_satang: Satang,
    pub snapshot_balance_satang: Satang,
    pub current_balance_satang: Satang,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArBillingStatementDto {
    pub id: String,
    pub statement_number: String,
    pub outlet_id: String,
    pub customer_id: String,
    pub customer_name: String,
    pub customer_tax_id: String,
    pub customer_address: String,
    pub project_id: Option<String>,
    pub project_name: String,
    pub issue_date_iso: String,
    pub due_date_iso: String,
    pub total_balance_satang: Satang,
    pub status: ArStatementStatus,
    pub notes: String,
    pub created_by: String,
    pub created_at: String,
    pub items: Vec<ArBillingStatementItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArAgingCustomerRowDto {
    pub customer_id: String,
    pub customer_code: String,
    pub customer_name: String,
    pub phone: String,
    pub credit_limit_satang: Satang,
    pub current_not_due_satang: Satang,
    pub days1_to30_satang: Satang,
    pub days31_to60_satang: Satang,
    pub days61_to90_satang: Satang,
    pub over90_days_satang: Satang,
    pub total_balance_satang: Satang,
    pub open_invoices_count: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArAgingReportDto {
    pub outlet_id: String,
    pub as_of_local_date: String,
    pub total_current_not_due_satang: Satang,
    pub total_days1_to30_satang: Satang,
    pub total_days31_to60_satang: Satang,
    pub total_days61_to90_satang: Satang,
    pub total_over90_days_satang: Satang,
    pub grand_total_balance_satang: Satang,
    pub rows: Vec<ArAgingCustomerRowDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturnItemInput {
    pub sales_order_item_id: String,
    pub returned_sold_qty_milli: MilliUnit,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub return_condition: Option<ReturnItemCondition>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturnItemDto {
    pub id: String,
    pub sales_return_id: String,
    pub sales_order_item_id: String,
    pub variant_id: String,
    pub sku: String,
    pub item_name: String,
    pub variant_name: String,
    pub sold_uom_name: String,
    pub return_condition: ReturnItemCondition,
    pub returned_sold_qty_milli: MilliUnit,
    pub returned_base_qty_milli: MilliUnit,
    pub gross_line_return_satang: Satang,
    pub prorated_discount_satang: Satang,
    pub net_refund_line_satang: Satang,
    pub restored_cogs_micro_baht: MicroBaht,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SalesReturnDto {
    pub id: String,
    pub credit_note_number: String,
    pub entry_kind: EntryKind,
    pub reversal_of_return_id: Option<String>,
    pub is_reversed: bool,
    pub sales_order_id: String,
    pub original_receipt_number: String,
    pub original_tax_invoice_no: Option<String>,
    pub outlet_id: String,
    pub terminal_id: String,
    pub shift_id: String,
    pub customer_id: Option<String>,
    pub customer_name: String,
    pub refund_method: SalesReturnRefundMethod,
    pub gross_items_return_satang: Satang,
    pub prorated_bill_discount_satang: Satang,
    pub restocking_fee_satang: Satang,
    pub subtotal_refund_satang: Satang,
    pub tax_refund_satang: Satang,
    pub total_refund_satang: Satang,
    pub reason: String,
    pub linked_cash_movement_id: Option<String>,
    pub authorized_by_manager_id: String,
    pub performed_by: String,
    pub created_at: String,
    pub items: Vec<SalesReturnItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaterialEstimatorResultDto {
    pub area_sqm_milli: MilliUnit,
    pub waste_bps: BasisPoints,
    pub required_area_with_waste_milli: MilliUnit,
    pub coverage_milli_per_unit: MilliUnit,
    pub recommended_units_count: i64,
    pub recommended_qty_milli: MilliUnit,
    pub covered_area_milli: MilliUnit,
}

// ============================================================================
// Pure Fixed-Point (i128) Construction Math Primitives
// ============================================================================

pub fn convert_sold_pack_to_base_milli(
    sold_qty_milli: MilliUnit,
    conversion_factor_milli: MilliUnit,
) -> Result<MilliUnit, FixedPointError> {
    assert_positive_i64(sold_qty_milli, "soldQtyMilli")?;
    assert_positive_i64(conversion_factor_milli, "conversionFactorMilli")?;
    let res = to_safe_i64(
        round_div_i128(
            (sold_qty_milli as i128) * (conversion_factor_milli as i128),
            SCALE_MILLI,
        )?,
        "convert_sold_pack_to_base_milli",
    )?;
    if res <= 0 {
        return Err(FixedPointError::PositiveRequired {
            field: "baseQtyMilli",
            value: res,
        });
    }
    Ok(res)
}

pub fn convert_pack_cost_to_base_unit_micro(
    pack_unit_cost_micro_baht: MicroBaht,
    conversion_factor_milli: MilliUnit,
) -> Result<MicroBaht, FixedPointError> {
    assert_non_negative_i64(pack_unit_cost_micro_baht, "packUnitCostMicroBaht")?;
    assert_positive_i64(conversion_factor_milli, "conversionFactorMilli")?;
    to_safe_i64(
        round_div_i128(
            (pack_unit_cost_micro_baht as i128) * SCALE_MILLI,
            conversion_factor_milli as i128,
        )?,
        "convert_pack_cost_to_base_unit_micro",
    )
}

pub fn compute_effective_base_price_micro_baht(
    sold_unit_price_satang: Satang,
    conversion_factor_milli: MilliUnit,
) -> Result<MicroBaht, FixedPointError> {
    assert_non_negative_i64(sold_unit_price_satang, "soldUnitPriceSatang")?;
    assert_positive_i64(conversion_factor_milli, "conversionFactorMilli")?;
    to_safe_i64(
        round_div_i128(
            (sold_unit_price_satang as i128) * SATANG_TO_MICRO_BAHT * SCALE_MILLI,
            conversion_factor_milli as i128,
        )?,
        "compute_effective_base_price_micro_baht",
    )
}

pub fn compute_min_required_base_price_micro_baht(
    mac_micro_baht: MicroBaht,
    min_margin_bps: BasisPoints,
) -> Result<MicroBaht, FixedPointError> {
    assert_non_negative_i64(mac_micro_baht, "macMicroBaht")?;
    assert_non_negative_i64(min_margin_bps, "minMarginBps")?;
    to_safe_i64(
        round_div_i128(
            (mac_micro_baht as i128) * (SCALE_BASIS_POINTS + (min_margin_bps as i128)),
            SCALE_BASIS_POINTS,
        )?,
        "compute_min_required_base_price_micro_baht",
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FloorPriceCheckResult {
    pub below_floor: bool,
    pub effective_base_price_micro_baht: MicroBaht,
    pub min_required_base_price_micro_baht: MicroBaht,
}

pub fn is_below_floor_price(
    sold_unit_price_satang: Satang,
    conversion_factor_milli: MilliUnit,
    mac_micro_baht: MicroBaht,
    min_margin_bps: BasisPoints,
) -> Result<FloorPriceCheckResult, FixedPointError> {
    let eff = compute_effective_base_price_micro_baht(sold_unit_price_satang, conversion_factor_milli)?;
    if mac_micro_baht <= 0 {
        return Ok(FloorPriceCheckResult {
            below_floor: false,
            effective_base_price_micro_baht: eff,
            min_required_base_price_micro_baht: 0,
        });
    }
    let min_req = compute_min_required_base_price_micro_baht(mac_micro_baht, min_margin_bps)?;
    Ok(FloorPriceCheckResult {
        below_floor: eff < min_req,
        effective_base_price_micro_baht: eff,
        min_required_base_price_micro_baht: min_req,
    })
}

pub fn estimate_packs_for_area(
    area_sqm_milli: MilliUnit,
    waste_bps: BasisPoints,
    coverage_milli_per_unit: MilliUnit,
) -> Result<MaterialEstimatorResultDto, FixedPointError> {
    assert_positive_i64(area_sqm_milli, "areaSqmMilli")?;
    assert_non_negative_i64(waste_bps, "wasteBps")?;
    assert_positive_i64(coverage_milli_per_unit, "coverageMilliPerUnit")?;

    let req = round_div_i128(
        (area_sqm_milli as i128) * (SCALE_BASIS_POINTS + (waste_bps as i128)),
        SCALE_BASIS_POINTS,
    )?;
    let cov = coverage_milli_per_unit as i128;
    let units_big = (req + cov - 1) / cov;

    Ok(MaterialEstimatorResultDto {
        area_sqm_milli,
        waste_bps,
        required_area_with_waste_milli: to_safe_i64(req, "requiredAreaWithWasteMilli")?,
        coverage_milli_per_unit,
        recommended_units_count: to_safe_i64(units_big, "recommendedUnitsCount")?,
        recommended_qty_milli: to_safe_i64(units_big * SCALE_MILLI, "recommendedQtyMilli")?,
        covered_area_milli: to_safe_i64(units_big * cov, "coveredAreaMilli")?,
    })
}

pub fn compute_line_weight_grams(
    base_qty_milli: MilliUnit,
    weight_grams_per_base_unit: i64,
) -> Result<i64, FixedPointError> {
    assert_non_negative_i64(base_qty_milli, "baseQtyMilli")?;
    assert_non_negative_i64(weight_grams_per_base_unit, "weightGramsPerBaseUnit")?;
    if base_qty_milli == 0 || weight_grams_per_base_unit == 0 {
        return Ok(0);
    }
    to_safe_i64(
        round_div_i128(
            (base_qty_milli as i128) * (weight_grams_per_base_unit as i128),
            SCALE_MILLI,
        )?,
        "compute_line_weight_grams",
    )
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstructionFinancialTotalsInput {
    pub merchandise_and_cut_subtotal_satang: Satang,
    pub discount_satang: Satang,
    pub delivery_fee_satang: Satang,
    pub delivery_fee_taxable: bool,
    pub vat_rate_bps: BasisPoints,
    pub tax_mode: TaxMode,
    pub currency_code: CurrencyCode,
    #[serde(default)]
    pub apply_cash_rounding: bool,
    #[serde(default)]
    pub cash_rounding_step_major: CashRoundingStepMajor,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstructionFinancialTotalsResult {
    pub subtotal_satang: Satang,
    pub effective_discount_satang: Satang,
    pub cash_rounding_discount_satang: Satang,
    pub net_before_tax_satang: Satang,
    pub tax_satang: Satang,
    pub non_taxable_delivery_fee_satang: Satang,
    pub total_satang: Satang,
}

pub fn compute_construction_financial_totals(
    input: &ConstructionFinancialTotalsInput,
) -> Result<ConstructionFinancialTotalsResult, FixedPointError> {
    let merchandise_sub = assert_non_negative_i64(
        input.merchandise_and_cut_subtotal_satang,
        "merchandiseAndCutSubtotalSatang",
    )?;
    let discount = assert_non_negative_i64(input.discount_satang, "discountSatang")?;
    let delivery_fee = round_minor_to_currency_unit(
        assert_non_negative_i64(input.delivery_fee_satang, "deliveryFeeSatang")?,
        input.currency_code,
    );

    if input.delivery_fee_taxable || delivery_fee == 0 {
        let combined_sub = merchandise_sub + delivery_fee;
        let base = compute_order_financial_totals(&OrderFinancialComputationInput {
            subtotal_satang: combined_sub,
            discount_satang: discount,
            vat_rate_bps: input.vat_rate_bps,
            tax_mode: input.tax_mode,
            currency_code: input.currency_code,
            apply_cash_rounding: input.apply_cash_rounding,
            cash_rounding_step_major: input.cash_rounding_step_major,
        });
        return Ok(ConstructionFinancialTotalsResult {
            subtotal_satang: combined_sub,
            effective_discount_satang: base.effective_discount_satang,
            cash_rounding_discount_satang: base.cash_rounding_discount_satang,
            net_before_tax_satang: base.net_before_tax_satang,
            tax_satang: base.tax_satang,
            non_taxable_delivery_fee_satang: 0,
            total_satang: base.total_satang,
        });
    }

    let merch_fin = compute_order_financial_totals(&OrderFinancialComputationInput {
        subtotal_satang: merchandise_sub,
        discount_satang: discount.min(merchandise_sub),
        vat_rate_bps: input.vat_rate_bps,
        tax_mode: input.tax_mode,
        currency_code: input.currency_code,
        apply_cash_rounding: false,
        cash_rounding_step_major: 0,
    });

    let unrounded_grand_total = merch_fin.total_satang + delivery_fee;
    let mut cash_rounding_discount_satang = 0;
    if input.apply_cash_rounding
        && input.currency_code == CurrencyCode::Lak
        && (input.cash_rounding_step_major == 500 || input.cash_rounding_step_major == 1000)
        && unrounded_grand_total > 0
    {
        let step_minor = input.cash_rounding_step_major * 100;
        if unrounded_grand_total >= step_minor {
            cash_rounding_discount_satang = unrounded_grand_total % step_minor;
        }
    }

    let total_satang = (unrounded_grand_total - cash_rounding_discount_satang).max(0);
    let net_before_tax_satang =
        (merch_fin.net_before_tax_satang + delivery_fee - cash_rounding_discount_satang).max(0);

    Ok(ConstructionFinancialTotalsResult {
        subtotal_satang: merchandise_sub + delivery_fee,
        effective_discount_satang: merch_fin.effective_discount_satang + cash_rounding_discount_satang,
        cash_rounding_discount_satang,
        net_before_tax_satang,
        tax_satang: merch_fin.tax_satang,
        non_taxable_delivery_fee_satang: delivery_fee,
        total_satang,
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProratedReturnRefundResult {
    pub gross_items_return_satang: Satang,
    pub prorated_bill_discount_satang: Satang,
    pub restocking_fee_satang: Satang,
    pub subtotal_refund_satang: Satang,
    pub tax_refund_satang: Satang,
    pub total_refund_satang: Satang,
}

pub fn compute_prorated_return_refund(
    gross_items_return_satang: Satang,
    order_merchandise_subtotal_satang: Satang,
    order_manual_discount_satang: Satang,
    restocking_fee_satang: Satang,
    vat_rate_bps: BasisPoints,
    tax_mode: TaxMode,
    currency_code: CurrencyCode,
) -> Result<ProratedReturnRefundResult, FixedPointError> {
    let gross = round_minor_to_currency_unit(
        assert_non_negative_i64(gross_items_return_satang, "grossItemsReturnSatang")?,
        currency_code,
    );
    let order_sub = assert_non_negative_i64(
        order_merchandise_subtotal_satang,
        "orderMerchandiseSubtotalSatang",
    )?;
    let order_disc =
        assert_non_negative_i64(order_manual_discount_satang, "orderManualDiscountSatang")?;
    let restock = round_minor_to_currency_unit(
        assert_non_negative_i64(restocking_fee_satang, "restockingFeeSatang")?,
        currency_code,
    );

    let raw_prorated = if order_sub > 0 && order_disc > 0 {
        to_safe_i64(
            round_div_i128((gross as i128) * (order_disc as i128), order_sub as i128)?,
            "raw_prorated",
        )?
    } else {
        0
    };
    let prorated_bill_discount_satang = gross.min(round_minor_to_currency_unit(raw_prorated, currency_code));

    let after_prorated_discount = (gross - prorated_bill_discount_satang - restock).max(0);
    if after_prorated_discount == 0 {
        return Ok(ProratedReturnRefundResult {
            gross_items_return_satang: gross,
            prorated_bill_discount_satang,
            restocking_fee_satang: restock,
            subtotal_refund_satang: 0,
            tax_refund_satang: 0,
            total_refund_satang: 0,
        });
    }

    let rate = vat_rate_bps.max(0) as i128;
    if tax_mode == TaxMode::None || rate == 0 {
        return Ok(ProratedReturnRefundResult {
            gross_items_return_satang: gross,
            prorated_bill_discount_satang,
            restocking_fee_satang: restock,
            subtotal_refund_satang: after_prorated_discount,
            tax_refund_satang: 0,
            total_refund_satang: after_prorated_discount,
        });
    }

    if tax_mode == TaxMode::Inclusive {
        let raw_tax = to_safe_i64(
            round_div_i128(
                (after_prorated_discount as i128) * rate,
                SCALE_BASIS_POINTS + rate,
            )?,
            "tax_refund",
        )?;
        let tax_refund = round_minor_to_currency_unit(raw_tax, currency_code);
        return Ok(ProratedReturnRefundResult {
            gross_items_return_satang: gross,
            prorated_bill_discount_satang,
            restocking_fee_satang: restock,
            subtotal_refund_satang: (after_prorated_discount - tax_refund).max(0),
            tax_refund_satang: tax_refund,
            total_refund_satang: after_prorated_discount,
        });
    }

    let raw_tax = to_safe_i64(
        round_div_i128((after_prorated_discount as i128) * rate, SCALE_BASIS_POINTS)?,
        "tax_refund",
    )?;
    let tax_refund = round_minor_to_currency_unit(raw_tax, currency_code);
    Ok(ProratedReturnRefundResult {
        gross_items_return_satang: gross,
        prorated_bill_discount_satang,
        restocking_fee_satang: restock,
        subtotal_refund_satang: after_prorated_discount,
        tax_refund_satang: tax_refund,
        total_refund_satang: after_prorated_discount + tax_refund,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_construction_math_contracts() {
        assert_eq!(convert_sold_pack_to_base_milli(2_000, 40_000).unwrap(), 80_000);
        let est = estimate_packs_for_area(12_000, 1_000, 2_000).unwrap();
        assert_eq!(est.required_area_with_waste_milli, 13_200);
        assert_eq!(est.recommended_units_count, 7);

        let fin = compute_construction_financial_totals(&ConstructionFinancialTotalsInput {
            merchandise_and_cut_subtotal_satang: 100_000,
            discount_satang: 0,
            delivery_fee_satang: 50_000,
            delivery_fee_taxable: false,
            vat_rate_bps: 700,
            tax_mode: TaxMode::Exclusive,
            currency_code: CurrencyCode::Thb,
            apply_cash_rounding: false,
            cash_rounding_step_major: 0,
        })
        .unwrap();
        assert_eq!(fin.tax_satang, 7_000);
        assert_eq!(fin.non_taxable_delivery_fee_satang, 50_000);
        assert_eq!(fin.total_satang, 157_000);
    }
}
