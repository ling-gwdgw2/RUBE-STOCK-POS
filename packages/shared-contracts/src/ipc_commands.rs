//! Type-Safe IPC Commands & Domain DTOs (`ipc_commands.rs`)

use crate::construction::CheckoutConstructionMetaInput;
use crate::currency::ForeignTenderCurrencyCode;
use crate::fixed_point::{BasisPoints, MicroBaht, MilliUnit, Satang, TaxMode};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum BusinessProfile {
    Retail,
    Hospitality,
    Hybrid,
    Construction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UserRole {
    Owner,
    Manager,
    Cashier,
    Warehouse,
    Kitchen,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum TerminalRole {
    Leader,
    FollowerPos,
    FollowerKds,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ComponentRole {
    Standard,
    Sweetener,
    MilkBase,
    CoffeeShot,
    TeaBase,
    Topping,
    Packaging,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ModifierMode {
    FixedQtyDelta,
    RoleScaleBps,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum GuestMenuBadgeId {
    Signature,
    ChefPick,
    Spicy,
    Vegetarian,
    Vegan,
    GlutenFree,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum PosOrderType {
    Retail,
    DineIn,
    Takeaway,
    Delivery,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum CheckoutPaymentMethod {
    Cash,
    #[serde(rename = "PROMPTPAY_QR")]
    PromptpayQr,
    Card,
    Voucher,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ShiftStatus {
    Open,
    Closed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DiscountInputMode {
    Baht,
    Percent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemVariantDto {
    pub id: String,
    pub item_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub sku: String,
    pub barcode: Option<String>,
    pub unit_name: String,
    pub price_satang: Satang,
    pub average_cost_micro_baht: MicroBaht,
    pub in_stock_milli: MilliUnit,
    pub is_composite: bool,
    pub use_production: bool,
    pub is_weighted_scale: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub track_stock: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modifier_group_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_description: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub menu_badges: Option<Vec<GuestMenuBadgeId>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BomEdgeDto {
    pub composite_variant_id: String,
    pub component_variant_id: String,
    pub component_role: ComponentRole,
    pub quantity_milli: MilliUnit,
    pub wastage_basis_points: BasisPoints,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModifierDto {
    pub id: String,
    pub modifier_group_id: String,
    pub name: String,
    pub price_delta_satang: Satang,
    pub modifier_mode: ModifierMode,
    pub component_variant_id: Option<String>,
    pub quantity_delta_milli: MilliUnit,
    pub target_component_role: Option<ComponentRole>,
    pub scale_basis_points: BasisPoints,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PosShiftDto {
    pub id: String,
    pub shift_number: String,
    pub outlet_id: String,
    pub terminal_id: String,
    pub opened_by: String,
    pub status: ShiftStatus,
    pub opening_cash_satang: Satang,
    pub expected_cash_satang: Satang,
    pub counted_cash_satang: Option<Satang>,
    pub cash_variance_satang: Option<Satang>,
    pub opened_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SplitPaymentLegInput {
    pub payment_method: CheckoutPaymentMethod,
    pub amount_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_tendered_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_trans_ref_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_sender_bank_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutOrderLineInput {
    pub variant_id: String,
    pub quantity_milli: MilliUnit,
    pub unit_price_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub override_line_total_satang: Option<Satang>,
    #[serde(default)]
    pub selected_modifier_ids: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_kds: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub notes: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uom_pack_id: Option<String>,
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
    pub warranty_until_iso: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tint_formula_code: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckoutOrderRequest {
    pub idempotency_key: String,
    pub outlet_id: String,
    pub terminal_id: String,
    pub shift_id: String,
    pub cashier_id: String,
    pub order_type: PosOrderType,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub table_or_queue_no: Option<String>,
    pub tax_mode: TaxMode,
    pub discount_satang: Satang,
    pub payment_method: CheckoutPaymentMethod,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cash_tendered_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreign_tender_currency: Option<ForeignTenderCurrencyCode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foreign_tender_amount_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_trans_ref_raw: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub slip_sender_bank_code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub split_payments: Option<Vec<SplitPaymentLegInput>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skip_kds_enqueue: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held_bill_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expected_held_bill_version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held_bill_claim_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enforce_catalog_pricing: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enforce_cashier_discount_policy: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub authorized_by_manager_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub construction_meta: Option<CheckoutConstructionMetaInput>,
    pub lines: Vec<CheckoutOrderLineInput>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBillCartLineDto {
    pub cart_key: String,
    pub variant_id: String,
    pub item_name: String,
    pub variant_name: String,
    pub sku: String,
    pub unit_name: String,
    pub quantity_milli: MilliUnit,
    pub unit_price_satang: Satang,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub override_line_total_satang: Option<Satang>,
    #[serde(default)]
    pub selected_modifier_ids: Vec<String>,
    pub is_weighted_scale: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub scale_badge_text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kds_dispatched: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub guest_note: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held_line_locked: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub locked_min_qty_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub held_bill_origin_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub uom_pack_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_uom_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_qty_milli: Option<MilliUnit>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sold_unit_price_satang: Option<Satang>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversion_factor_milli: Option<MilliUnit>,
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
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeldBillRecordDto {
    pub id: String,
    pub outlet_id: String,
    pub reference_label: String,
    pub order_type: PosOrderType,
    pub tax_mode: TaxMode,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discount_mode: Option<DiscountInputMode>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub discount_input: Option<String>,
    pub cart: Vec<HeldBillCartLineDto>,
    pub total_satang: Satang,
    pub held_by_name: String,
    pub held_at_iso: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_claim_token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_claimed_by_user_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_claimed_by_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub active_claimed_at_iso: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_guest_order_ids: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub linked_kds_sales_order_ids: Option<Vec<String>>,
}
