//! Sprint 2 Accounting, Stock & RBAC Core-Engine Regression Tests (`sprint2_accounting_stock_rbac.rs`).
//!
//! Verifies:
//! - C3: Signed negative modifier COGS, net-delta stock consolidation (no false 409),
//!       empty composite self-deduction, `delete_bom_component_edge` resetting `is_composite = 0`,
//!       and `items.track_stock = 0` honoring.
//! - H1: `fx_rates.enabled` guard, LAK cash rounding on Split Cash & FX Cash, Split-Tender
//!       cash tendered + change, FX Blind Drop native+foreign variance (immune to mid-shift rate changes),
//!       and `LaoQrVerificationPolicy::StrictRef` + TH PromptPay slip enforcement (`HTTP 422`).
//! - H2: Construction Credit Note `i128` historical COGS (immune to SQLite 64-bit REAL overflow on large LAK)
//!       and `delivered_sold_qty_milli` cap for `RESELLABLE` returns on delivery-tracked orders.
//! - H3: Held-bill `active_claim_token` & `expected_held_bill_version` lock (`HTTP 409`),
//!       weighted-scale 0-baht / tolerance price guard (`HTTP 403`), modifier negative price &
//!       duplicate / `SINGLE` / `min_selections` group rules (`HTTP 400`), idempotency cross-outlet
//!       scope & non-mutating replay, and checked arithmetic overflow protection.
//! - H4: HMAC tamper detection on `get_fiscal_config` and `is_system_onboarded`.
//! - H5: `execute_production_build_batch` (`use_production = 1`, multi-level expansion with pre-built
//!       stopping rule, negative stock guard), `dispatch_transfer_order` (duplicate + negative stock guard),
//!       `record_stock_delta` (negative stock guard + `stock_adjustments`/`stock_adjustment_items` persistence),
//!       `execute_physical_inventory_count` (duplicate guard), and `approve_staff_draft_atomic`.
//! - H7: Valuation report cross-profile isolation (`CONSTRUCTION` excludes `VAR-RET-*`/`VAR-CAFE-*`/`VAR-RAW-*`)
//!       and `void_sales_order` releasing `payment_transactions.slip_trans_ref_hash` for legitimate reuse.

use rube_core_engine::db::platform_sealer::{KeystoreError, PlatformSecretSealer};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::domains::costing_mac::{allocate_landed_cost_exact, PoLineInput};
use rube_core_engine::repositories::bom_kds::ExecuteProductionBuildInput;
use rube_core_engine::repositories::catalog_modifiers::{
    UpsertModifierGroupInput, UpsertModifierItemInput,
};
use rube_core_engine::repositories::construction_catalog_customer::UpsertCustomerInput;
use rube_core_engine::repositories::construction_docs_ar::{
    CreateArBillingStatementInput, CreatePartialDeliveryInput, CreatePartialDeliveryLineInput,
    CreatePartialSalesReturnInput, RecordArPaymentInput,
};
use rube_core_engine::repositories::held_bills::{
    ClaimHeldBillInput, HeldBillDraftInput, UpsertHeldBillInput,
};
use rube_core_engine::repositories::inventory_po_transfer::{
    RecordStockDeltaInput, RegisterOutletInput,
};
use rube_core_engine::repositories::security_settings::{
    UpdateFiscalConfigInput, UpsertStaffUserInput,
};
use rube_core_engine::repositories::staff_scanner::SubmitStaffDraftInput;
use rube_core_engine::repositories::types::{
    ClosePosShiftBlindDropInput, DispatchTransferOrderInput, ExecuteInventoryCountInput,
    FirstRunOnboardingInput, InventoryCountItemInput, OpenPosShiftInput, TransferItemInput,
    UpsertCatalogVariantInput, VoidSalesOrderInput,
};
use rube_core_engine::CoreEngine;
use rube_shared_contracts::construction::{
    ArInvoiceStatus, ArPaymentAllocationInput, ArPaymentLegInput, ArPaymentMethod,
    CheckoutConstructionMetaInput, ConstructionDocumentType, ConstructionPaymentTermsMode,
    CustomerPriceTier, DeliveryDispatchMode, DeliveryOrderStatus, ReturnItemCondition,
    SalesReturnItemInput, SalesReturnRefundMethod,
};
use rube_shared_contracts::currency::{
    CountryCode, ForeignTenderCurrencyCode, FxRatesConfigDto, LaoQrVerificationPolicy, LocaleCode,
};
use rube_shared_contracts::ipc_commands::{
    BomEdgeDto, CheckoutOrderLineInput, CheckoutOrderRequest, CheckoutPaymentMethod,
    HeldBillCartLineDto, PosOrderType, SplitPaymentLegInput,
};
use rube_shared_contracts::staff_scanner::{StaffDraftLookupSource, StaffProductDraftMode};
use rube_shared_contracts::{
    BusinessProfile, ComponentRole, ModifierMode, Satang, TaxMode, UserRole,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use zeroize::Zeroizing;

const TEST_HEX_KEY_64: &str =
    "112233445566778899AABBCCDDEEFF00112233445566778899AABBCCDDEEFF00";
const SEAL_MAGIC: &[u8] = b"RUBE_S2_SEAL:";

static S2_COUNTER: AtomicU64 = AtomicU64::new(1);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let seq = S2_COUNTER.fetch_add(1, Ordering::Relaxed);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("rube_s2_{label}_{pid}_{seq}"));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[derive(Debug, Clone)]
struct MockSealer;

impl PlatformSecretSealer for MockSealer {
    fn provider_id(&self) -> &'static str {
        "sprint2-mock-sealer"
    }

    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let mut out = Vec::with_capacity(SEAL_MAGIC.len() + plaintext.len());
        out.extend_from_slice(SEAL_MAGIC);
        out.extend_from_slice(plaintext);
        Ok(out)
    }

    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        if !sealed.starts_with(SEAL_MAGIC) {
            return Err(KeystoreError::PlatformUnsealFailed("bad prefix".to_string()));
        }
        Ok(Zeroizing::new(sealed[SEAL_MAGIC.len()..].to_vec()))
    }
}

fn open_engine(dir: &Path) -> CoreEngine {
    CoreEngine::open(
        dir.join("sprint2.db"),
        TEST_HEX_KEY_64,
        2,
        PoolMemoryProfile::Standard4GbPlus,
        Arc::new(MockSealer),
    )
    .expect("open CoreEngine")
}

fn onboard(
    engine: &CoreEngine,
    profile: BusinessProfile,
    country: CountryCode,
    opening_cash_satang: Satang,
) {
    engine
        .initialize_first_run_onboarding(FirstRunOnboardingInput {
            business_profile: profile,
            country_code: Some(country),
            ui_locale: Some(if country == CountryCode::La {
                LocaleCode::Lo
            } else {
                LocaleCode::Th
            }),
            receipt_locale: Some(if country == CountryCode::La {
                LocaleCode::Lo
            } else {
                LocaleCode::Th
            }),
            vat_rate_bps: Some(if country == CountryCode::La { 1_000 } else { 700 }),
            default_tax_mode: Some(TaxMode::Inclusive),
            cash_rounding_step_major: Some(if country == CountryCode::La { 500 } else { 0 }),
            scale_price_embedded_multiplier: None,
            store_name: "Sprint 2 Test Store".to_string(),
            store_address: Some("123 Main Rd".to_string()),
            tax_id: "0105566001234".to_string(),
            branch_code: "00000".to_string(),
            rd_pos_reg_no: "E0105566001234".to_string(),
            prompt_pay_id: "0812345678".to_string(),
            lao_qr_static_template: None,
            lao_qr_verification_policy: Some(LaoQrVerificationPolicy::StrictRef),
            fx_rates: Some(FxRatesConfigDto {
                enabled: country == CountryCode::La,
                thb_to_lak_rate: 640,
                usd_to_lak_rate: 21_500,
            }),
            owner_display_name: "Owner Test".to_string(),
            owner_username: Some("owner".to_string()),
            owner_pin: "999999".to_string(),
            load_demo_sample_catalog: true,
            opening_cash_satang,
        })
        .expect("complete onboarding");

    // Ensure a CASHIER user exists for RBAC / cashier-policy tests
    engine
        .upsert_staff_user(UpsertStaffUserInput {
            id: Some("USR-CASHIER-S2".to_string()),
            username: "cashier_s2".to_string(),
            display_name: "Cashier S2".to_string(),
            role: UserRole::Cashier,
            pin: Some("111111".to_string()),
            active: Some(true),
            actor_user_id: "USR-OWNER-01".to_string(),
        })
        .expect("upsert cashier");
}

fn mk_variant(
    variant_id: &str,
    name: &str,
    sku: &str,
    category_id: &str,
    price_satang: Satang,
    cost_micro_baht: i64,
    initial_stock_milli: i64,
) -> UpsertCatalogVariantInput {
    UpsertCatalogVariantInput {
        outlet_id: Some("OUTLET-HQ".to_string()),
        variant_id: Some(variant_id.to_string()),
        item_id: None,
        item_name: name.to_string(),
        variant_name: None,
        category_id: Some(category_id.to_string()),
        sku: sku.to_string(),
        barcode: None,
        unit_name: "ชิ้น".to_string(),
        price_satang,
        default_purchase_cost_micro_baht: cost_micro_baht,
        initial_stock_milli: Some(initial_stock_milli),
        low_stock_threshold_milli: None,
        optimal_stock_milli: None,
        is_composite: None,
        use_production: None,
        is_weighted_scale: None,
        track_stock: Some(true),
        active: Some(true),
        modifier_group_ids: None,
        menu_description: None,
        menu_badges: None,
        performed_by_user_id: Some("USR-OWNER-01".to_string()),
        receive_stock_delta_milli: None,
        receive_stock_unit_cost_micro_baht: None,
        receive_stock_reference_type: None,
        receive_stock_reference_id: None,
    }
}

fn mk_line(variant_id: &str, qty_milli: i64, unit_price_satang: Satang) -> CheckoutOrderLineInput {
    CheckoutOrderLineInput {
        variant_id: variant_id.to_string(),
        quantity_milli: qty_milli,
        unit_price_satang,
        override_line_total_satang: None,
        selected_modifier_ids: Vec::new(),
        skip_kds: None,
        notes: None,
        uom_pack_id: None,
        sold_qty_milli: None,
        sold_unit_price_satang: None,
        cut_instructions: None,
        cutting_fee_satang: None,
        serial_or_lot_tag: None,
        warranty_until_iso: None,
        tint_formula_code: None,
    }
}

fn mk_req(
    idem: &str,
    shift_id: &str,
    cashier_id: &str,
    method: CheckoutPaymentMethod,
    lines: Vec<CheckoutOrderLineInput>,
) -> CheckoutOrderRequest {
    CheckoutOrderRequest {
        idempotency_key: idem.to_string(),
        outlet_id: "OUTLET-HQ".to_string(),
        terminal_id: "POS-TERM-01".to_string(),
        shift_id: shift_id.to_string(),
        cashier_id: cashier_id.to_string(),
        order_type: PosOrderType::Retail,
        table_or_queue_no: None,
        tax_mode: TaxMode::Inclusive,
        discount_satang: 0,
        payment_method: method,
        cash_tendered_satang: None,
        foreign_tender_currency: None,
        foreign_tender_amount_satang: None,
        slip_trans_ref_raw: None,
        slip_sender_bank_code: None,
        split_payments: None,
        skip_kds_enqueue: Some(true),
        held_bill_id: None,
        expected_held_bill_version: None,
        held_bill_claim_token: None,
        enforce_catalog_pricing: None,
        enforce_cashier_discount_policy: None,
        authorized_by_manager_id: None,
        construction_meta: None,
        lines,
    }
}

#[test]
fn test_c3_signed_modifier_cogs_empty_composite_net_stock_and_track_stock() {
    let dir = TempDirGuard::new("c3");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Hybrid, CountryCode::Th, 100_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    // 1. Setup composite drink with Coffee (200milli @ 100M) + Milk (500milli @ 20M)
    //    and Milk stock = EXACT net consumption 200milli (500 BOM - 300 negative modifier).
    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-S2-COFFEE",
            "Coffee Bean",
            "SKU-S2-COF",
            "CAT-RAW",
            0,
            100_000_000,
            10_000,
        ))
        .unwrap();
    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-S2-MILK",
            "Fresh Milk",
            "SKU-S2-MLK",
            "CAT-RAW",
            0,
            20_000_000,
            200, // Exact net stock after -300milli modifier!
        ))
        .unwrap();
    let mut drink = mk_variant(
        "VAR-S2-LATTE",
        "Custom Latte",
        "SKU-S2-LATTE",
        "CAT-CAFE",
        7_500,
        0,
        0,
    );
    drink.is_composite = Some(true);
    engine.upsert_catalog_variant(drink).unwrap();

    engine
        .upsert_bom_component_edge(BomEdgeDto {
            composite_variant_id: "VAR-S2-LATTE".to_string(),
            component_variant_id: "VAR-S2-COFFEE".to_string(),
            component_role: ComponentRole::CoffeeShot,
            quantity_milli: 200,
            wastage_basis_points: 0,
        })
        .unwrap();
    engine
        .upsert_bom_component_edge(BomEdgeDto {
            composite_variant_id: "VAR-S2-LATTE".to_string(),
            component_variant_id: "VAR-S2-MILK".to_string(),
            component_role: ComponentRole::MilkBase,
            quantity_milli: 500,
            wastage_basis_points: 0,
        })
        .unwrap();

    engine
        .upsert_modifier_group(UpsertModifierGroupInput {
            id: Some("MG-S2-MILK".to_string()),
            name: "Milk Option".to_string(),
            selection_type: "SINGLE".to_string(),
            min_selections: Some(0),
            max_selections: Some(1),
        })
        .unwrap();
    engine
        .upsert_modifier_item(UpsertModifierItemInput {
            id: Some("MOD-S2-LESS-MILK".to_string()),
            modifier_group_id: "MG-S2-MILK".to_string(),
            name: "Less Milk (-300milli)".to_string(),
            price_delta_satang: 0,
            modifier_mode: ModifierMode::FixedQtyDelta,
            component_variant_id: Some("VAR-S2-MILK".to_string()),
            quantity_delta_milli: Some(-300),
            target_component_role: None,
            scale_basis_points: None,
            sort_order: Some(1),
        })
        .unwrap();

    let mut latte_line = mk_line("VAR-S2-LATTE", 1_000, 7_500);
    latte_line.selected_modifier_ids = vec!["MOD-S2-LESS-MILK".to_string()];
    let res = engine
        .checkout_sales_order(mk_req(
            "IDEM-C3-MOD",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![latte_line],
        ))
        .expect("Net stock 200milli must NOT trigger false HTTP 409");

    // Coffee 0.2 * 100M = 20M; Milk 0.5 * 20M = 10M; Less Milk (-0.3 * 20M) = -6M => Net COGS = 24M
    assert_eq!(res.total_cogs_micro_baht, 24_000_000);
    assert_eq!(res.lines[0].line_cogs_micro_baht, 24_000_000);
    let mod_ded = res
        .stock_deductions
        .iter()
        .find(|d| d.variant_id == "VAR-S2-MILK" && d.transaction_type == "SALE_MODIFIER")
        .expect("SALE_MODIFIER deduction row");
    assert_eq!(mod_ded.quantity_change_milli, 300);
    assert_eq!(
        mod_ded.line_cogs_micro_baht, -6_000_000,
        "Negative FIXED_QTY_DELTA modifier DTO must carry signed negative COGS"
    );
    let sum_ded_cogs: i64 = res
        .stock_deductions
        .iter()
        .map(|d| d.line_cogs_micro_baht)
        .sum();
    assert_eq!(
        sum_ded_cogs, res.total_cogs_micro_baht,
        "SUM(stock_deductions[].line_cogs_micro_baht) must equal total_cogs_micro_baht"
    );
    let milk_after = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-S2-MILK")
        .unwrap()
        .in_stock_milli;
    assert_eq!(milk_after, 0);

    // 2. Empty composite (`is_composite = 1`, 0 edges) MUST deduct itself via SALE_DIRECT
    let mut empty_comp = mk_variant(
        "VAR-S2-EMPTY-COMP",
        "Empty Composite",
        "SKU-S2-EC",
        "CAT-CAFE",
        5_000,
        15_000_000,
        5_000,
    );
    empty_comp.is_composite = Some(true);
    engine.upsert_catalog_variant(empty_comp).unwrap();

    let ec_res = engine
        .checkout_sales_order(mk_req(
            "IDEM-C3-EMPTY-COMP",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-S2-EMPTY-COMP", 1_000, 5_000)],
        ))
        .expect("empty composite checkout");
    assert_eq!(ec_res.total_cogs_micro_baht, 15_000_000);
    let ec_stock = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-S2-EMPTY-COMP")
        .unwrap()
        .in_stock_milli;
    assert_eq!(ec_stock, 4_000, "Empty composite must self-deduct via SALE_DIRECT");

    // 3. `delete_bom_component_edge` resets `items.is_composite = 0` when 0 edges remain
    engine
        .delete_bom_component_edge("VAR-S2-LATTE", "VAR-S2-COFFEE")
        .unwrap();
    let latte_mid = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-S2-LATTE")
        .unwrap();
    assert!(latte_mid.is_composite, "Still has 1 edge remaining");
    engine
        .delete_bom_component_edge("VAR-S2-LATTE", "VAR-S2-MILK")
        .unwrap();
    let latte_end = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-S2-LATTE")
        .unwrap();
    assert!(
        !latte_end.is_composite,
        "Deleting last BOM edge must reset items.is_composite = 0"
    );

    // 4. `items.track_stock = 0` skips stock check and ledger deduction
    let mut svc = mk_variant(
        "VAR-S2-SERVICE",
        "Delivery Fee Service",
        "SKU-S2-SVC",
        "CAT-RETAIL",
        10_000,
        0,
        0,
    );
    svc.track_stock = Some(false);
    let saved_svc = engine.upsert_catalog_variant(svc).unwrap();
    assert_eq!(saved_svc.base.track_stock, Some(false));

    let svc_res = engine
        .checkout_sales_order(mk_req(
            "IDEM-C3-NO-TRACK",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-S2-SERVICE", 3_000, 10_000)],
        ))
        .expect("track_stock = 0 item must sell even with 0 stock");
    assert!(svc_res.stock_deductions.is_empty());
    assert!(engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap().valid);
}

#[test]
fn test_h1_fx_enabled_lak_rounding_split_cash_change_fx_blind_drop_and_strict_ref() {
    // Part A: TH PromptPay Strict Slip (HTTP 422) + Split-Tender Cash Tendered & Change
    {
        let dir = TempDirGuard::new("h1_th");
        let engine = open_engine(dir.path());
        onboard(&engine, BusinessProfile::Retail, CountryCode::Th, 100_000);
        let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

        let err_single = engine
            .checkout_sales_order(mk_req(
                "IDEM-H1-TH-NOSLIP-1",
                &shift.id,
                "USR-OWNER-01",
                CheckoutPaymentMethod::PromptpayQr,
                vec![mk_line("VAR-RET-001", 1_000, 1_500)],
            ))
            .expect_err("TH PromptPay without slip must fail HTTP 422");
        assert!(err_single.contains("HTTP 422"), "got: {err_single}");

        let mut req_split_noslip = mk_req(
            "IDEM-H1-TH-NOSLIP-2",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-RET-001", 2_000, 1_500)],
        );
        req_split_noslip.split_payments = Some(vec![
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::Cash,
                amount_satang: 1_000,
                cash_tendered_satang: None,
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::PromptpayQr,
                amount_satang: 2_000,
                cash_tendered_satang: None,
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
        ]);
        let err_split = engine
            .checkout_sales_order(req_split_noslip)
            .expect_err("TH Split PromptPay without slip must fail HTTP 422");
        assert!(err_split.contains("HTTP 422"), "got: {err_split}");

        // Split-Tender Cash Leg with real change: total 5_000 = Card 2_000 + Cash 3_000 (tendered 5_000 -> change 2_000)
        let mut req_split_cash = mk_req(
            "IDEM-H1-TH-SPLIT-CHANGE",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-RET-001", 1_000, 5_000)],
        );
        req_split_cash.split_payments = Some(vec![
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::Card,
                amount_satang: 2_000,
                cash_tendered_satang: None,
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::Cash,
                amount_satang: 3_000,
                cash_tendered_satang: Some(5_000),
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
        ]);
        let split_res = engine
            .checkout_sales_order(req_split_cash)
            .expect("split cash change checkout");
        assert_eq!(split_res.cash_tendered_satang, Some(5_000));
        assert_eq!(split_res.change_given_satang, Some(2_000));
        let cash_leg = split_res
            .payments
            .iter()
            .find(|p| p.payment_method == CheckoutPaymentMethod::Cash)
            .unwrap();
        assert_eq!(cash_leg.cash_tendered_satang, Some(5_000));
        assert_eq!(cash_leg.change_given_satang, Some(2_000));
        let shift_after = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();
        assert_eq!(shift_after.expected_cash_satang, 103_000);
    }

    // Part B: LA FX enabled guard, LAK rounding on Split & FX Cash, StrictRef (POS + AR), and FX Blind Drop
    {
        let dir = TempDirGuard::new("h1_la");
        let engine = open_engine(dir.path());
        onboard(&engine, BusinessProfile::Construction, CountryCode::La, 50_000_000);
        let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

        engine
            .upsert_catalog_variant(mk_variant(
                "VAR-LA-ODD",
                "Lao Odd Item",
                "SKU-LA-ODD",
                "CAT-CONST-CEMENT",
                3_530_000, // 35,300 LAK (rounds down by 300 LAK to 35,000 LAK with 500 step)
                200_000_000,
                50_000,
            ))
            .unwrap();

        // 1. LA StrictRef blocks QR checkout without slip (HTTP 422)
        let err_la_qr = engine
            .checkout_sales_order(mk_req(
                "IDEM-H1-LA-STRICT-1",
                &shift.id,
                "USR-OWNER-01",
                CheckoutPaymentMethod::PromptpayQr,
                vec![mk_line("VAR-LA-ODD", 1_000, 3_530_000)],
            ))
            .expect_err("LA StrictRef without slip must fail HTTP 422");
        assert!(err_la_qr.contains("HTTP 422"), "got: {err_la_qr}");

        // 2. LA StrictRef blocks AR payment QR/BankTransfer without slip (HTTP 422)
        let cust = engine
            .upsert_customer(UpsertCustomerInput {
                id: None,
                customer_code: Some("CUST-LA-01".to_string()),
                name: "Vientiane Builders".to_string(),
                contact_person: None,
                phone: None,
                tax_id: Some("1234567890123".to_string()),
                branch_code: Some("00000".to_string()),
                billing_address: None,
                default_site_address: None,
                price_tier: Some(CustomerPriceTier::Contractor),
                credit_enabled: Some(true),
                credit_limit_satang: Some(100_000_000),
                payment_term_days: Some(30),
                notes: None,
                active: Some(true),
            })
            .unwrap();
        let mut ar_order_req = mk_req(
            "IDEM-H1-LA-AR-ORDER",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 3_530_000)],
        );
        ar_order_req.construction_meta = Some(CheckoutConstructionMetaInput {
            customer_id: Some(cust.id.clone()),
            project_id: None,
            customer_name_override: None,
            customer_tax_id_override: None,
            customer_branch_code_override: None,
            customer_address_override: None,
            requested_price_tier: Some(CustomerPriceTier::Contractor),
            delivery_fee_satang: None,
            delivery_fee_taxable: None,
            site_address: None,
            truck_driver_note: None,
            document_type: Some(ConstructionDocumentType::FullTaxInvoice),
            payment_terms_mode: Some(ConstructionPaymentTermsMode::CreditAr),
            immediate_paid_satang: Some(0),
            due_date_iso: None,
            delivery_dispatch_mode: None,
            initial_delivery_lines: None,
            enqueue_yard_picking: None,
            quotation_id: None,
        });
        let ar_order = engine.checkout_sales_order(ar_order_req).unwrap();
        let ar_inv_id = ar_order.construction_meta.unwrap().ar_invoice_id.unwrap();
        let err_ar_strict = engine
            .record_ar_payment(RecordArPaymentInput {
                idempotency_key: Some("IDEM-H1-AR-STRICT".to_string()),
                outlet_id: Some("OUTLET-HQ".to_string()),
                terminal_id: Some("POS-TERM-01".to_string()),
                shift_id: Some(shift.id.clone()),
                customer_id: cust.id.clone(),
                received_by_user_id: "USR-OWNER-01".to_string(),
                authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
                wht_deducted_satang: None,
                wht_certificate_ref: None,
                settlement_discount_satang: None,
                notes: None,
                legs: vec![ArPaymentLegInput {
                    payment_method: ArPaymentMethod::BankTransfer,
                    amount_satang: 1_000_000,
                    slip_trans_ref_raw: None,
                }],
                allocations: vec![ArPaymentAllocationInput {
                    ar_invoice_id: ar_inv_id,
                    allocated_satang: 1_000_000,
                    wht_share_satang: None,
                    discount_share_satang: None,
                }],
            })
            .expect_err("AR BankTransfer without slip under LA StrictRef must fail HTTP 422");
        assert!(err_ar_strict.contains("HTTP 422"), "got: {err_ar_strict}");

        // 3. LAK Cash Rounding on FX Cash: 35,300 LAK -> rounded to 35,000 LAK (3_500_000 minor)
        //    Pay 100 THB @ 640 LAK = 64,000 LAK -> Change = 29,000 LAK (clean banknotes!)
        let mut req_fx = mk_req(
            "IDEM-H1-LA-FX-ROUND",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 3_530_000)],
        );
        req_fx.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
        req_fx.foreign_tender_amount_satang = Some(10_000); // 100.00 THB
        let fx_res = engine.checkout_sales_order(req_fx).expect("LA FX rounded checkout");
        assert_eq!(fx_res.total_satang, 3_500_000);
        assert_eq!(fx_res.cash_rounding_discount_satang, Some(30_000));
        assert_eq!(fx_res.change_given_satang, Some(2_900_000));

        // 4. LAK Cash Rounding on Split Cash (Card 20,000 LAK + Cash 15,000 LAK = 35,000 LAK rounded from 35,300)
        let mut req_split_la = mk_req(
            "IDEM-H1-LA-SPLIT-ROUND",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 3_530_000)],
        );
        req_split_la.split_payments = Some(vec![
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::Card,
                amount_satang: 2_000_000,
                cash_tendered_satang: None,
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
            SplitPaymentLegInput {
                payment_method: CheckoutPaymentMethod::Cash,
                amount_satang: 1_500_000,
                cash_tendered_satang: Some(2_000_000),
                slip_trans_ref_raw: None,
                slip_sender_bank_code: None,
            },
        ]);
        let split_la = engine
            .checkout_sales_order(req_split_la)
            .expect("LA Split Cash rounded checkout");
        assert_eq!(split_la.total_satang, 3_500_000);
        assert_eq!(split_la.cash_rounding_discount_satang, Some(30_000));
        assert_eq!(split_la.change_given_satang, Some(500_000));

        // 5. Mid-shift FX rate change (640 -> 700) + disable FX:
        //    a) Disabled FX MUST reject new FX cash tender (HTTP 400)
        engine
            .update_fiscal_config(UpdateFiscalConfigInput {
                country_code: None,
                ui_locale: None,
                receipt_locale: None,
                vat_rate_bps: None,
                default_tax_mode: None,
                cash_rounding_step_major: None,
                scale_price_embedded_multiplier: None,
                store_address: None,
                lao_qr_static_template: None,
                lao_qr_verification_policy: None,
                fx_rates: Some(FxRatesConfigDto {
                    enabled: false,
                    thb_to_lak_rate: 700,
                    usd_to_lak_rate: 22_000,
                }),
                updated_by_user_id: "USR-OWNER-01".to_string(),
            })
            .unwrap();

        let mut req_fx_disabled = mk_req(
            "IDEM-H1-LA-FX-OFF",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 3_530_000)],
        );
        req_fx_disabled.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
        req_fx_disabled.foreign_tender_amount_satang = Some(10_000);
        let err_fx_off = engine
            .checkout_sales_order(req_fx_disabled)
            .expect_err("FX tender when fx_rates.enabled = false must fail HTTP 400");
        assert!(err_fx_off.contains("HTTP 400"), "got: {err_fx_off}");

        //    b) Blind Drop close using native LAK + foreign THB counts:
        //       Opening = 50_000_000, FX cash bill net = +3_500_000 (THB 10_000 @ 640 = 6_400_000, change = -2_900_000 LAK)
        //       Split cash bill = +1_500_000 LAK
        //       Expected total base = 55_000_000; Expected native LAK = 50_000_000 - 2_900_000 + 1_500_000 = 48_600_000
        //       Even though current fiscal THB rate changed to 700, closing with native 48_600_000 + THB 10_000
        //       MUST yield variance == 0 (anchored to shift's actual recorded FX transactions)!
        let closed = engine
            .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
                shift_id: shift.id.clone(),
                closed_by_user_id: "USR-OWNER-01".to_string(),
                counted_cash_satang: 48_600_000,
                counted_foreign_thb_satang: Some(10_000),
                counted_foreign_usd_satang: Some(0),
                counted_cash_is_native_only: Some(true),
                notes: Some("LA Blind Drop with FX".to_string()),
                expected_outlet_id: Some("OUTLET-HQ".to_string()),
                expected_terminal_id: Some("POS-TERM-01".to_string()),
            })
            .expect("LA FX Blind Drop close");
        assert_eq!(closed.expected_cash_satang, 55_000_000);
        assert_eq!(closed.counted_cash_satang, Some(55_000_000));
        assert_eq!(closed.cash_variance_satang, Some(0));

        // 6. H1 Gap Closure: Odd FX rate (`643 LAK/THB`) with `cash_rounding_step_major = 500`:
        //    Bill = 50,000 LAK (`5_000_000`), pay 100 THB (`10_000`) -> eq_base = 64,300 LAK (`6_430_000`),
        //    raw_change = 14,300 LAK -> MUST round to dispensable 500-LAK banknote step = 14,500 LAK (`1_450_000`)!
        //    Physical LAK drawer = opening (50,000,000) - 1,450,000 = 48,550,000 LAK -> Blind Drop variance == 0!
        //    Voiding an odd-rate FX bill MUST also restore exact opening cash balance.
        engine
            .update_fiscal_config(UpdateFiscalConfigInput {
                country_code: None,
                ui_locale: None,
                receipt_locale: None,
                vat_rate_bps: None,
                default_tax_mode: None,
                cash_rounding_step_major: Some(500),
                scale_price_embedded_multiplier: None,
                store_address: None,
                lao_qr_static_template: None,
                lao_qr_verification_policy: None,
                fx_rates: Some(FxRatesConfigDto {
                    enabled: true,
                    thb_to_lak_rate: 643,
                    usd_to_lak_rate: 22_000,
                }),
                updated_by_user_id: "USR-OWNER-01".to_string(),
            })
            .unwrap();

        let shift2 = engine
            .open_pos_shift(OpenPosShiftInput {
                outlet_id: "OUTLET-HQ".to_string(),
                terminal_id: "POS-TERM-01".to_string(),
                shift_number: "SHF-LA-FX-ODD-01".to_string(),
                opened_by_user_id: "USR-OWNER-01".to_string(),
                opening_cash_satang: 50_000_000,
                notes: None,
            })
            .unwrap();

        let mut req_odd_void = mk_req(
            "IDEM-H1-LA-FX-ODD-VOID",
            &shift2.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 5_000_000)],
        );
        req_odd_void.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
        req_odd_void.foreign_tender_amount_satang = Some(10_000);
        let fx_odd_void_res = engine
            .checkout_sales_order(req_odd_void)
            .expect("odd FX checkout to void");
        assert_eq!(fx_odd_void_res.change_given_satang, Some(1_450_000));
        assert_eq!(
            fx_odd_void_res
                .fx_tender
                .as_ref()
                .unwrap()
                .change_given_base_satang,
            1_450_000
        );
        engine
            .void_sales_order(VoidSalesOrderInput {
                sales_order_id: fx_odd_void_res.sales_order_id.clone(),
                voided_by_user_id: "USR-OWNER-01".to_string(),
                void_reason: "Test odd FX void drawer reconciliation".to_string(),
            })
            .expect("void odd FX order");
        let z_after_void = engine.generate_shift_z_report(&shift2.id).unwrap();
        assert_eq!(
            z_after_void.expected_cash_satang, 50_000_000,
            "Voiding odd-rate FX order must restore exact opening expected_cash_satang"
        );
        assert_eq!(
            z_after_void
                .fx_cash_summary
                .as_ref()
                .unwrap()
                .expected_native_base_cash_in_drawer_satang,
            50_000_000
        );

        let mut req_odd = mk_req(
            "IDEM-H1-LA-FX-ODD-KEEP",
            &shift2.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![mk_line("VAR-LA-ODD", 1_000, 5_000_000)],
        );
        req_odd.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
        req_odd.foreign_tender_amount_satang = Some(10_000);
        let fx_odd_res = engine.checkout_sales_order(req_odd).expect("odd FX checkout");
        assert_eq!(fx_odd_res.change_given_satang, Some(1_450_000));
        assert_eq!(fx_odd_res.change_given_satang.unwrap() % 50_000, 0);

        let z_odd = engine.generate_shift_z_report(&shift2.id).unwrap();
        assert_eq!(
            z_odd
                .fx_cash_summary
                .as_ref()
                .unwrap()
                .expected_native_base_cash_in_drawer_satang,
            48_550_000,
            "Expected native LAK tray must reflect rounded 14,500 LAK banknotes handed out"
        );

        let closed2 = engine
            .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
                shift_id: shift2.id.clone(),
                closed_by_user_id: "USR-OWNER-01".to_string(),
                counted_cash_satang: 48_550_000,
                counted_foreign_thb_satang: Some(10_000),
                counted_foreign_usd_satang: Some(0),
                counted_cash_is_native_only: Some(true),
                notes: Some("Odd FX rate rounded change blind drop".to_string()),
                expected_outlet_id: Some("OUTLET-HQ".to_string()),
                expected_terminal_id: Some("POS-TERM-01".to_string()),
            })
            .expect("close shift2 odd FX blind drop");
        assert_eq!(closed2.cash_variance_satang, Some(0));
    }
}

#[test]
fn test_h2_construction_cn_i128_overflow_and_delivered_qty_cap() {
    let dir = TempDirGuard::new("h2");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Construction, CountryCode::La, 50_000_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    // Large LAK cost (2,000,000 LAK/unit = 2_000_000_000_000 micro-kip) x 10,000 units (10_000_000 milli)
    // Product = 2.0 x 10^19 > i64::MAX (9.22 x 10^18) -> previously overflowed SQLite 64-bit int to REAL!
    let huge_unit_cost_micro: i64 = 2_000_000_000_000;
    let huge_unit_price_satang: Satang = 250_000_000; // 2,500,000 LAK/unit
    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-H2-STEEL-TON",
            "Structural Steel Beam",
            "SKU-H2-BEAM",
            "CAT-CONST-STEEL",
            huge_unit_price_satang,
            huge_unit_cost_micro,
            20_000_000, // 20,000 units
        ))
        .unwrap();

    let mut order_req = mk_req(
        "IDEM-H2-BIG-LAK",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Card,
        vec![mk_line("VAR-H2-STEEL-TON", 10_000_000, huge_unit_price_satang)],
    );
    order_req.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: None,
        project_id: None,
        customer_name_override: None,
        customer_tax_id_override: None,
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Retail),
        delivery_fee_satang: None,
        delivery_fee_taxable: None,
        site_address: Some("Site H2".to_string()),
        truck_driver_note: None,
        document_type: Some(ConstructionDocumentType::AbbReceipt),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::Immediate),
        immediate_paid_satang: None,
        due_date_iso: None,
        delivery_dispatch_mode: Some(DeliveryDispatchMode::HoldForLater),
        initial_delivery_lines: None,
        enqueue_yard_picking: None,
        quotation_id: None,
    });
    let order = engine.checkout_sales_order(order_req).expect("huge LAK order");
    let soi_id = order.lines[0].sales_order_item_id.clone();

    // Deliver only 4,000 units out of 10,000 via Delivery Order
    engine
        .create_partial_delivery(CreatePartialDeliveryInput {
            sales_order_id: order.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            idempotency_key: Some("IDEM-H2-DN-1".to_string()),
            site_address: Some("Site H2".to_string()),
            driver_or_plate: Some("Truck-01".to_string()),
            receiver_name: Some("Foreman".to_string()),
            status: Some(DeliveryOrderStatus::Delivered),
            enqueue_yard_picking: Some(false),
            notes: None,
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![CreatePartialDeliveryLineInput {
                sales_order_item_id: soi_id.clone(),
                delivered_sold_qty_milli: 4_000_000,
            }],
        })
        .expect("partial delivery 4000 units");

    // Attempting RESELLABLE return of 5,000 units (> 4,000 delivered) MUST fail HTTP 409
    let over_err = engine
        .create_partial_sales_return(CreatePartialSalesReturnInput {
            idempotency_key: Some("IDEM-H2-CN-OVER".to_string()),
            sales_order_id: order.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            refund_method: SalesReturnRefundMethod::BankTransfer,
            restocking_fee_satang: None,
            reason: "Attempt return undelivered qty".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
            items: vec![SalesReturnItemInput {
                sales_order_item_id: soi_id.clone(),
                returned_sold_qty_milli: 5_000_000,
                return_condition: Some(ReturnItemCondition::Resellable),
            }],
        })
        .expect_err("Resellable return exceeding delivered qty must fail HTTP 409");
    assert!(over_err.contains("HTTP 409"), "got: {over_err}");

    // Returning 1,000 units (<= 4,000 delivered) succeeds with exact i128 historical COGS (no SQLite REAL error!)
    let cn = engine
        .create_partial_sales_return(CreatePartialSalesReturnInput {
            idempotency_key: Some("IDEM-H2-CN-OK".to_string()),
            sales_order_id: order.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            refund_method: SalesReturnRefundMethod::BankTransfer,
            restocking_fee_satang: None,
            reason: "Return 1000 delivered units".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
            items: vec![SalesReturnItemInput {
                sales_order_item_id: soi_id,
                returned_sold_qty_milli: 1_000_000,
                return_condition: Some(ReturnItemCondition::Resellable),
            }],
        })
        .expect("CN with i128 historical COGS must succeed without SQLite overflow");
    assert_eq!(
        cn.items[0].restored_cogs_micro_baht,
        2_000_000_000_000_000 // 1,000 units * 2,000,000,000,000 micro-kip
    );
}

#[test]
fn test_h3_held_bill_lock_weighted_scale_modifiers_idempotency_and_overflow() {
    let dir = TempDirGuard::new("h3");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Hybrid, CountryCode::Th, 100_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    // 1. Held Bill optimistic lock (claim token + expected version)
    let bills = engine
        .upsert_held_bill(UpsertHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            actor_user_id: Some("USR-OWNER-01".to_string()),
            claim_token: None,
            keep_claim: Some(false),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            enforce_cashier_discount_policy: Some(false),
            void_reason: None,
            bill: HeldBillDraftInput {
                id: Some("HB-S2-LOCK".to_string()),
                reference_label: Some("Table 9".to_string()),
                order_type: Some(PosOrderType::DineIn),
                tax_mode: Some(TaxMode::Inclusive),
                discount_mode: None,
                discount_input: None,
                total_satang: Some(1_500),
                held_by_name: Some("Owner".to_string()),
                held_at_iso: None,
                linked_guest_order_ids: None,
                linked_kds_sales_order_ids: None,
                cart: vec![HeldBillCartLineDto {
                    cart_key: "K1".to_string(),
                    variant_id: "VAR-RET-001".to_string(),
                    item_name: "Water".to_string(),
                    variant_name: "Normal".to_string(),
                    sku: "RET-001".to_string(),
                    unit_name: "ขวด".to_string(),
                    quantity_milli: 1_000,
                    unit_price_satang: 1_500,
                    override_line_total_satang: None,
                    selected_modifier_ids: Vec::new(),
                    is_weighted_scale: false,
                    scale_badge_text: None,
                    kds_dispatched: None,
                    guest_note: None,
                    held_line_locked: None,
                    locked_min_qty_milli: None,
                    held_bill_origin_id: None,
                    uom_pack_id: None,
                    sold_uom_name: None,
                    sold_qty_milli: None,
                    sold_unit_price_satang: None,
                    conversion_factor_milli: None,
                    cut_instructions: None,
                    cutting_fee_satang: None,
                    serial_or_lot_tag: None,
                    warranty_until_iso: None,
                    tint_formula_code: None,
                }],
            },
        })
        .unwrap();
    let hb = bills.iter().find(|b| b.id == "HB-S2-LOCK").unwrap();
    let cur_ver = hb.version.unwrap_or(1);

    engine
        .claim_held_bill(ClaimHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HB-S2-LOCK".to_string(),
            claim_token: Some("TOK-VALID-1".to_string()),
            claimed_by_user_id: Some("USR-CASHIER-S2".to_string()),
            claimed_by_name: Some("Cashier S2".to_string()),
            force_takeover: Some(true),
        })
        .unwrap();

    // Missing/wrong claim token -> HTTP 409
    let mut bad_tok = mk_req(
        "IDEM-H3-HB-TOK",
        &shift.id,
        "USR-CASHIER-S2",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-RET-001", 1_000, 1_500)],
    );
    bad_tok.held_bill_id = Some("HB-S2-LOCK".to_string());
    bad_tok.held_bill_claim_token = Some("TOK-WRONG".to_string());
    let err_tok = engine.checkout_sales_order(bad_tok).expect_err("wrong token must 409");
    assert!(err_tok.contains("HTTP 409"), "got: {err_tok}");

    // Stale expected_held_bill_version -> HTTP 409
    let mut bad_ver = mk_req(
        "IDEM-H3-HB-VER",
        &shift.id,
        "USR-CASHIER-S2",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-RET-001", 1_000, 1_500)],
    );
    bad_ver.held_bill_id = Some("HB-S2-LOCK".to_string());
    bad_ver.held_bill_claim_token = Some("TOK-VALID-1".to_string());
    bad_ver.expected_held_bill_version = Some(cur_ver + 99);
    let err_ver = engine.checkout_sales_order(bad_ver).expect_err("stale version must 409");
    assert!(err_ver.contains("HTTP 409"), "got: {err_ver}");

    // 2. Weighted-Scale 0-baht / tolerance price guard for CASHIER
    let mut w_item = mk_variant(
        "VAR-S2-PORK",
        "Fresh Pork kg",
        "SKU-S2-PORK",
        "CAT-RETAIL",
        15_000, // 150 THB/kg
        100_000_000,
        10_000,
    );
    w_item.is_weighted_scale = Some(true);
    engine.upsert_catalog_variant(w_item).unwrap();

    let mut zero_scale_line = mk_line("VAR-S2-PORK", 1_000, 0);
    zero_scale_line.override_line_total_satang = Some(0);
    let err_zero_scale = engine
        .checkout_sales_order(mk_req(
            "IDEM-H3-SCALE-0",
            &shift.id,
            "USR-CASHIER-S2",
            CheckoutPaymentMethod::Cash,
            vec![zero_scale_line],
        ))
        .expect_err("Cashier 0-baht weighted scale must fail HTTP 403");
    assert!(err_zero_scale.contains("HTTP 403"), "got: {err_zero_scale}");

    let mut low_scale_line = mk_line("VAR-S2-PORK", 1_000, 15_000);
    low_scale_line.override_line_total_satang = Some(500); // 5 THB instead of 150 THB
    let err_low_scale = engine
        .checkout_sales_order(mk_req(
            "IDEM-H3-SCALE-LOW",
            &shift.id,
            "USR-CASHIER-S2",
            CheckoutPaymentMethod::Cash,
            vec![low_scale_line],
        ))
        .expect_err("Cashier underpriced weighted scale must fail HTTP 403");
    assert!(err_low_scale.contains("HTTP 403"), "got: {err_low_scale}");

    // 3. Modifier negative price, duplicate, SINGLE group & min_selections rules
    let neg_mod_err = engine
        .upsert_modifier_item(UpsertModifierItemInput {
            id: Some("MOD-S2-NEG".to_string()),
            modifier_group_id: "MG-SWEETNESS".to_string(),
            name: "Negative Hack".to_string(),
            price_delta_satang: -5_000,
            modifier_mode: ModifierMode::FixedQtyDelta,
            component_variant_id: None,
            quantity_delta_milli: Some(0),
            target_component_role: None,
            scale_basis_points: None,
            sort_order: Some(1),
        })
        .expect_err("Negative modifier price_delta_satang must fail HTTP 400");
    assert!(neg_mod_err.contains("HTTP 400"), "got: {neg_mod_err}");

    // Duplicate modifier ID on same line -> HTTP 400
    let mut dup_mod_line = mk_line("VAR-CAFE-MILKTEA", 1_000, 6_500);
    dup_mod_line.selected_modifier_ids = vec![
        "MOD-EXTRA-BOBA".to_string(),
        "MOD-EXTRA-BOBA".to_string(),
    ];
    let err_dup_mod = engine
        .checkout_sales_order(mk_req(
            "IDEM-H3-DUP-MOD",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![dup_mod_line],
        ))
        .expect_err("Duplicate modifier ID must fail HTTP 400");
    assert!(err_dup_mod.contains("HTTP 400"), "got: {err_dup_mod}");

    // Two modifiers from SINGLE group `MG-SWEETNESS` -> HTTP 400
    let mut single_viol_line = mk_line("VAR-CAFE-MILKTEA", 1_000, 6_500);
    single_viol_line.selected_modifier_ids = vec![
        "MOD-SWEET-50".to_string(),
        "MOD-SWEET-0".to_string(),
    ];
    let err_single_grp = engine
        .checkout_sales_order(mk_req(
            "IDEM-H3-SINGLE-MOD",
            &shift.id,
            "USR-OWNER-01",
            CheckoutPaymentMethod::Cash,
            vec![single_viol_line],
        ))
        .expect_err("2 modifiers in SINGLE group must fail HTTP 400");
    assert!(err_single_grp.contains("HTTP 400"), "got: {err_single_grp}");

    // 4. Idempotency replay: cross-outlet rejection + non-mutating cash_tendered_satang
    let mut idem_req = mk_req(
        "IDEM-H3-REPLAY-SCOPE",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-RET-001", 1_000, 1_500)],
    );
    idem_req.cash_tendered_satang = Some(2_000);
    let first = engine.checkout_sales_order(idem_req.clone()).unwrap();
    assert_eq!(first.cash_tendered_satang, Some(2_000));
    assert_eq!(first.change_given_satang, Some(500));

    let mut replay_tamper = idem_req.clone();
    replay_tamper.cash_tendered_satang = Some(999_999);
    let replayed = engine.checkout_sales_order(replay_tamper).unwrap();
    assert!(replayed.replayed_from_idempotency_key);
    assert_eq!(replayed.cash_tendered_satang, Some(2_000));

    let mut cross_outlet = idem_req;
    cross_outlet.outlet_id = "OUTLET-OTHER".to_string();
    let err_cross = engine
        .checkout_sales_order(cross_outlet)
        .expect_err("Cross-outlet idempotency replay must fail HTTP 409");
    assert!(err_cross.contains("HTTP 409"), "got: {err_cross}");

    // 5. Checked arithmetic overflow guard in `costing_mac`
    let ov_err = allocate_landed_cost_exact(
        &[PoLineInput {
            item_id: "OV".to_string(),
            received_qty_milli: i64::MAX / 2,
            base_unit_cost_micro_baht: i64::MAX / 2,
        }],
        i64::MAX / 2,
    );
    assert!(ov_err.is_err(), "Extreme landed cost product must return Err, never wrap");
}

#[test]
fn test_h4_fiscal_config_and_onboarding_hmac_tamper_detection() {
    let dir = TempDirGuard::new("h4");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Retail, CountryCode::Th, 100_000);

    // Valid before tampering
    assert_eq!(engine.get_fiscal_config().unwrap().vat_rate_bps, 700);
    assert!(engine.is_system_onboarded().unwrap());

    // Tamper protected fiscal key directly in SQLite
    engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "UPDATE store_config SET value = '0' WHERE key = 'vat_rate_bps'",
                [],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();

    let fiscal_err = engine
        .get_fiscal_config()
        .expect_err("Tampered vat_rate_bps must fail HMAC verification");
    assert!(
        fiscal_err.contains("CRITICAL SECURITY ERROR"),
        "got: {fiscal_err}"
    );

    // Strip HMAC from protected `first_run_onboarded`
    engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "UPDATE store_config SET hmac_signature_hex = NULL WHERE key = 'first_run_onboarded'",
                [],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();

    let onboard_err = engine
        .is_system_onboarded()
        .expect_err("Unsigned protected first_run_onboarded must fail HMAC verification");
    assert!(
        onboard_err.contains("CRITICAL SECURITY ERROR"),
        "got: {onboard_err}"
    );
}

#[test]
fn test_h5_production_build_transfer_adjustment_count_and_atomic_draft() {
    let dir = TempDirGuard::new("h5");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Hybrid, CountryCode::Th, 100_000);

    // 1. Multi-level production build:
    //    FINAL (use_production = 1) -> SUB_NOT_PROD (use_production = 0) -> LEAF_FLOUR (1000 milli)
    //                               -> SUB_PREBUILT (use_production = 1) -> LEAF_SUGAR (ignored because pre-built stopping rule!)
    engine
        .upsert_catalog_variant(mk_variant("VAR-H5-FLOUR", "Flour", "SKU-H5-FLR", "CAT-RAW", 0, 10_000_000, 2_000))
        .unwrap();
    engine
        .upsert_catalog_variant(mk_variant("VAR-H5-SUGAR", "Sugar", "SKU-H5-SUG", "CAT-RAW", 0, 5_000_000, 5_000))
        .unwrap();
    let mut sub_not_prod = mk_variant("VAR-H5-DOUGH", "Raw Dough", "SKU-H5-DGH", "CAT-RAW", 0, 0, 0);
    sub_not_prod.is_composite = Some(true);
    sub_not_prod.use_production = Some(false);
    engine.upsert_catalog_variant(sub_not_prod).unwrap();

    let mut sub_prebuilt = mk_variant("VAR-H5-SYRUP", "Prebuilt Syrup", "SKU-H5-SYR", "CAT-RAW", 0, 30_000_000, 3_000);
    sub_prebuilt.is_composite = Some(true);
    sub_prebuilt.use_production = Some(true);
    engine.upsert_catalog_variant(sub_prebuilt).unwrap();

    let mut final_cake = mk_variant("VAR-H5-CAKE", "Batch Cake", "SKU-H5-CAKE", "CAT-CAFE", 12_000, 0, 0);
    final_cake.is_composite = Some(true);
    final_cake.use_production = Some(true);
    engine.upsert_catalog_variant(final_cake).unwrap();

    for edge in [
        BomEdgeDto {
            composite_variant_id: "VAR-H5-DOUGH".to_string(),
            component_variant_id: "VAR-H5-FLOUR".to_string(),
            component_role: ComponentRole::Standard,
            quantity_milli: 1_000,
            wastage_basis_points: 0,
        },
        BomEdgeDto {
            composite_variant_id: "VAR-H5-SYRUP".to_string(),
            component_variant_id: "VAR-H5-SUGAR".to_string(),
            component_role: ComponentRole::Sweetener,
            quantity_milli: 500,
            wastage_basis_points: 0,
        },
        BomEdgeDto {
            composite_variant_id: "VAR-H5-CAKE".to_string(),
            component_variant_id: "VAR-H5-DOUGH".to_string(),
            component_role: ComponentRole::Standard,
            quantity_milli: 1_000,
            wastage_basis_points: 0,
        },
        BomEdgeDto {
            composite_variant_id: "VAR-H5-CAKE".to_string(),
            component_variant_id: "VAR-H5-SYRUP".to_string(),
            component_role: ComponentRole::Sweetener,
            quantity_milli: 1_000,
            wastage_basis_points: 0,
        },
    ] {
        engine.upsert_bom_component_edge(edge).unwrap();
    }

    // 1a. Reject production build on item with `use_production = 0`
    let err_not_prod = engine
        .execute_production_build_batch(ExecuteProductionBuildInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            composite_variant_id: "VAR-H5-DOUGH".to_string(),
            built_qty_milli: 1_000,
            performed_by_user_id: "USR-OWNER-01".to_string(),
            batch_reference: None,
        })
        .expect_err("use_production = 0 must fail HTTP 400");
    assert!(err_not_prod.contains("HTTP 400"), "got: {err_not_prod}");

    // 1b. Reject production build when Flour is insufficient (needs 3_000, has 2_000)
    let err_insuff_build = engine
        .execute_production_build_batch(ExecuteProductionBuildInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            composite_variant_id: "VAR-H5-CAKE".to_string(),
            built_qty_milli: 3_000,
            performed_by_user_id: "USR-OWNER-01".to_string(),
            batch_reference: None,
        })
        .expect_err("Insufficient component stock must fail HTTP 409");
    assert!(err_insuff_build.contains("HTTP 409"), "got: {err_insuff_build}");

    // 1c. Build 2_000 Cakes -> consumes 2_000 FLOUR (expanded through DOUGH) and 2_000 SYRUP (stopped at pre-built!), NOT SUGAR!
    let build_ok = engine
        .execute_production_build_batch(ExecuteProductionBuildInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            composite_variant_id: "VAR-H5-CAKE".to_string(),
            built_qty_milli: 2_000,
            performed_by_user_id: "USR-OWNER-01".to_string(),
            batch_reference: Some("BATCH-H5-OK".to_string()),
        })
        .expect("multi-level production build");
    assert_eq!(build_ok.new_composite_stock_milli, 2_000);
    assert_eq!(build_ok.batch_unit_cost_micro_baht, 40_000_000); // 10M flour + 30M syrup

    let cat = engine.list_inventory_catalog("OUTLET-HQ").unwrap();
    assert_eq!(cat.iter().find(|v| v.id == "VAR-H5-FLOUR").unwrap().in_stock_milli, 0);
    assert_eq!(cat.iter().find(|v| v.id == "VAR-H5-SYRUP").unwrap().in_stock_milli, 1_000);
    assert_eq!(
        cat.iter().find(|v| v.id == "VAR-H5-SUGAR").unwrap().in_stock_milli,
        5_000,
        "Pre-built sub-composite SYRUP must stop expansion before SUGAR"
    );

    // 2. Transfer order: duplicate variant (HTTP 400) & negative stock guard (HTTP 409)
    engine
        .register_outlet(RegisterOutletInput {
            id: "OUTLET-BR2".to_string(),
            code: "BR2".to_string(),
            name: "Branch 2".to_string(),
            is_warehouse: Some(false),
        })
        .unwrap();

    let err_dup_tr = engine
        .dispatch_transfer_order(DispatchTransferOrderInput {
            transfer_number: "TRF-H5-DUP".to_string(),
            source_outlet_id: "OUTLET-HQ".to_string(),
            destination_outlet_id: "OUTLET-BR2".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![
                TransferItemInput { variant_id: "VAR-H5-SYRUP".to_string(), quantity_milli: 500 },
                TransferItemInput { variant_id: "VAR-H5-SYRUP".to_string(), quantity_milli: 500 },
            ],
        })
        .expect_err("Duplicate variant in transfer must fail HTTP 400");
    assert!(err_dup_tr.contains("HTTP 400"), "got: {err_dup_tr}");

    let err_neg_tr = engine
        .dispatch_transfer_order(DispatchTransferOrderInput {
            transfer_number: "TRF-H5-NEG".to_string(),
            source_outlet_id: "OUTLET-HQ".to_string(),
            destination_outlet_id: "OUTLET-BR2".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![TransferItemInput {
                variant_id: "VAR-H5-SYRUP".to_string(),
                quantity_milli: 9_999, // Only 1_000 in stock
            }],
        })
        .expect_err("Transfer exceeding source stock must fail HTTP 409");
    assert!(err_neg_tr.contains("HTTP 409"), "got: {err_neg_tr}");

    // 3. `record_stock_delta`: negative stock guard + `stock_adjustments` / `stock_adjustment_items` populated
    let err_neg_adj = engine
        .record_stock_delta(RecordStockDeltaInput {
            outlet_id: "OUTLET-HQ".to_string(),
            variant_id: "VAR-H5-SYRUP".to_string(),
            transaction_type: "ADJUSTMENT".to_string(),
            quantity_delta_milli: -5_000,
            reference_type: "DAMAGED".to_string(),
            reference_id: "DMG-01".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            reason_code: Some("DAMAGED".to_string()),
            notes: Some("Broken bottle".to_string()),
            allow_negative_stock: None,
        })
        .expect_err("Negative stock adjustment must fail HTTP 409");
    assert!(err_neg_adj.contains("HTTP 409"), "got: {err_neg_adj}");

    engine
        .record_stock_delta(RecordStockDeltaInput {
            outlet_id: "OUTLET-HQ".to_string(),
            variant_id: "VAR-H5-SYRUP".to_string(),
            transaction_type: "ADJUSTMENT".to_string(),
            quantity_delta_milli: -400,
            reference_type: "DAMAGED".to_string(),
            reference_id: "DMG-02".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            reason_code: Some("DAMAGED".to_string()),
            notes: Some("Spilled 400ml".to_string()),
            allow_negative_stock: None,
        })
        .expect("Valid stock adjustment");

    let (adj_headers, adj_items): (i64, i64) = engine
        .pool()
        .execute_read(|db| {
            let h: i64 = db
                .query_row("SELECT COUNT(*) FROM stock_adjustments WHERE reason_code = 'DAMAGED'", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let it: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM stock_adjustment_items WHERE variant_id = 'VAR-H5-SYRUP' AND quantity_delta_milli = -400",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            Ok((h, it))
        })
        .unwrap();
    assert_eq!(adj_headers, 1);
    assert_eq!(adj_items, 1);

    // 4. `execute_physical_inventory_count`: duplicate variant guard
    let err_dup_cnt = engine
        .execute_physical_inventory_count(ExecuteInventoryCountInput {
            count_number: "CNT-H5-DUP".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![
                InventoryCountItemInput { variant_id: "VAR-H5-SYRUP".to_string(), counted_stock_milli: 500 },
                InventoryCountItemInput { variant_id: "VAR-H5-SYRUP".to_string(), counted_stock_milli: 600 },
            ],
        })
        .expect_err("Duplicate variant in physical count must fail HTTP 400");
    assert!(err_dup_cnt.contains("HTTP 400"), "got: {err_dup_cnt}");

    // 5. `approve_staff_draft_atomic`: atomic upsert + mark approved, second attempt fails HTTP 409 (zero double stock)
    let pairing = engine.get_staff_pairing_code().unwrap();
    let paired = engine.pair_staff_device(&pairing, "Test Phone").unwrap();
    let draft = engine
        .submit_staff_draft(
            &paired.device,
            SubmitStaffDraftInput {
                outlet_id: Some("OUTLET-HQ".to_string()),
                mode: StaffProductDraftMode::Create,
                existing_variant_id: None,
                barcode: "8859999000111".to_string(),
                sku: Some("SKU-H5-DRAFT".to_string()),
                item_name: "Atomic Draft Item".to_string(),
                category_id: "CAT-RETAIL".to_string(),
                category_name: Some("Retail".to_string()),
                unit_name: "ชิ้น".to_string(),
                price_satang: 2_500,
                cost_micro_baht: 15_000_000,
                receive_qty_milli: 10_000,
                notes: Some("Scanned batch".to_string()),
                image_data_url: Some(
                    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".to_string(),
                ),
                matched_uom_pack: None,
                client_submission_key: Some("SUB-H5-1".to_string()),
                lookup_source: Some(StaffDraftLookupSource::Manual),
                submitted_by_staff_name: Some("Staff".to_string()),
            },
        )
        .unwrap();

    let mut upsert_in = mk_variant(
        "VAR-H5-DRAFT",
        "Atomic Draft Item",
        "SKU-H5-DRAFT",
        "CAT-RETAIL",
        2_500,
        15_000_000,
        0,
    );
    upsert_in.initial_stock_milli = None;
    upsert_in.receive_stock_delta_milli = Some(10_000);
    upsert_in.receive_stock_unit_cost_micro_baht = Some(15_000_000);

    let (approved, variant) = engine
        .approve_staff_draft_atomic(
            &draft.draft_id,
            "USR-OWNER-01",
            upsert_in.clone(),
            Some("Retail".to_string()),
            Some(15_000_000),
            Some(10_000),
            Some("Approved".to_string()),
        )
        .expect("atomic draft approval");
    assert_eq!(variant.base.in_stock_milli, 10_000);
    assert_eq!(approved.approved_variant_id.as_deref(), Some("VAR-H5-DRAFT"));

    let double_err = engine
        .approve_staff_draft_atomic(
            &draft.draft_id,
            "USR-OWNER-01",
            upsert_in,
            None,
            None,
            None,
            None,
        )
        .expect_err("Second approval must fail HTTP 409 without double receiving stock");
    assert!(double_err.contains("HTTP 409"), "got: {double_err}");

    let final_stock = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-H5-DRAFT")
        .unwrap()
        .in_stock_milli;
    assert_eq!(final_stock, 10_000);
    assert!(engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap().valid);
}

#[test]
fn test_h7_valuation_profile_isolation_and_void_slip_hash_release() {
    let dir = TempDirGuard::new("h7");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Construction, CountryCode::Th, 100_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    // 1. Add a Construction item; valuation report in CONSTRUCTION mode MUST exclude VAR-RET-*/VAR-CAFE-*/VAR-RAW-*
    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-H7-CEMENT",
            "Portland Cement 50kg",
            "SKU-H7-CEM",
            "CAT-CONST-CEMENT",
            15_000,
            110_000_000, // 110 THB/bag
            10_000,      // 10 bags -> 1,100 THB = 110,000 satang
        ))
        .unwrap();

    let val = engine.generate_inventory_valuation_report("OUTLET-HQ").unwrap();
    assert!(val.lines.iter().any(|l| l.variant_id == "VAR-H7-CEMENT"));
    assert!(
        val.lines.iter().all(|l| !l.variant_id.starts_with("VAR-RET-")
            && !l.variant_id.starts_with("VAR-CAFE-")
            && !l.variant_id.starts_with("VAR-RAW-")),
        "CONSTRUCTION valuation must exclude Retail/Cafe/Raw variants: {:?}",
        val.lines.iter().map(|l| &l.variant_id).collect::<Vec<_>>()
    );
    let recomputed: i64 = val.lines.iter().map(|l| l.total_valuation_satang).sum();
    assert_eq!(val.total_warehouse_valuation_satang, recomputed);

    // 2. POS checkout with BOT slip -> Void -> slip hash released -> replacement checkout with SAME slip succeeds!
    let slip_raw = "0033000600000101030040212S2VOIDREUSE1";
    let mut qr_req = mk_req(
        "IDEM-H7-QR-1",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::PromptpayQr,
        vec![mk_line("VAR-H7-CEMENT", 1_000, 15_000)],
    );
    qr_req.slip_trans_ref_raw = Some(slip_raw.to_string());
    let first_order = engine.checkout_sales_order(qr_req).expect("first QR order");
    let expected_hash = first_order.slip_trans_ref_hash.clone().expect("slip hash");

    let void_res = engine
        .void_sales_order(VoidSalesOrderInput {
            sales_order_id: first_order.sales_order_id.clone(),
            voided_by_user_id: "USR-OWNER-01".to_string(),
            void_reason: "Wrong item selected, re-issuing bill".to_string(),
        })
        .expect("void QR order");
    assert_eq!(void_res.released_slip_hashes, vec![expected_hash]);

    // Reuse SAME BOT slip on corrected replacement order -> MUST succeed (no UNIQUE constraint violation!)
    let mut replacement_req = mk_req(
        "IDEM-H7-QR-2",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::PromptpayQr,
        vec![mk_line("VAR-H7-CEMENT", 2_000, 15_000)],
    );
    replacement_req.slip_trans_ref_raw = Some(slip_raw.to_string());
    let second_order = engine
        .checkout_sales_order(replacement_req)
        .expect("Reusing voided order slip on replacement order must succeed");
    assert_eq!(second_order.total_satang, 30_000);
    assert_eq!(second_order.slip_trans_ref_last4.as_deref(), Some("USE1"));
}

#[test]
fn test_sprint_b_r1_h01_ar_billing_statement_sync_h02_dek_err_and_h03_json_corrupt_guard() {
    use rube_core_engine::db::pool::{build_sqlcipher_init_pragmas, SqliteReadWriteSplitPool};
    use rube_core_engine::repositories::construction_catalog_customer::UpsertCustomerInput;
    use rube_core_engine::repositories::construction_docs_ar::{
        CreateArBillingStatementInput, CreatePartialSalesReturnInput, RecordArPaymentInput,
        ReverseArPaymentInput, ReverseSalesReturnInput,
    };
    use rube_shared_contracts::construction::{
        ArPaymentAllocationInput, ArPaymentLegInput, ArPaymentMethod, ArStatementStatus,
        CheckoutConstructionMetaInput, ConstructionDocumentType, ConstructionPaymentTermsMode,
        CustomerPriceTier, ReturnItemCondition, SalesReturnItemInput,
        SalesReturnRefundMethod,
    };

    // R1-H02: Malformed DEK returns recoverable Err instead of panicking/aborting!
    assert!(build_sqlcipher_init_pragmas("short_key", false).is_err());
    assert!(build_sqlcipher_init_pragmas(&"G".repeat(64), false).is_err());
    let dir = TempDirGuard::new("sprint_b_core");
    let bad_pool_res = SqliteReadWriteSplitPool::new(dir.path().join("bad.db"), "deadbeef", 2);
    assert!(bad_pool_res.is_err());

    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Construction, CountryCode::Th, 100_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-SB-STEEL",
            "เหล็กข้ออ้อย 12mm",
            "SKU-SB-STEEL",
            "CAT-CONST-STEEL",
            20_000,
            120_000_000,
            50_000,
        ))
        .unwrap();
    let cust = engine
        .upsert_customer(UpsertCustomerInput {
            id: None,
            customer_code: Some("CUST-SB-01".to_string()),
            name: "บจก. สปรินท์บี คอนสตรัคชั่น".to_string(),
            contact_person: None,
            tax_id: None,
            branch_code: None,
            phone: None,
            billing_address: None,
            default_site_address: None,
            price_tier: Some(CustomerPriceTier::Contractor),
            credit_enabled: Some(true),
            credit_limit_satang: Some(500_000),
            payment_term_days: Some(30),
            notes: None,
            active: Some(true),
        })
        .unwrap();

    // Credit sale -> AR Invoice (40,000 satang) -> Billing Statement (ISSUED)
    let mut co_req = mk_req(
        "IDEM-SB-AR-1",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-SB-STEEL", 2_000, 20_000)],
    );
    co_req.authorized_by_manager_id = Some("USR-OWNER-01".to_string());
    co_req.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: Some(cust.id.clone()),
        project_id: None,
        customer_name_override: Some("บริษัท สปรินท์บี ก่อสร้าง จำกัด".to_string()),
        customer_tax_id_override: Some("0105560012345".to_string()),
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Contractor),
        delivery_fee_satang: Some(0),
        delivery_fee_taxable: Some(false),
        site_address: None,
        truck_driver_note: None,
        document_type: Some(ConstructionDocumentType::FullTaxInvoice),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::CreditAr),
        immediate_paid_satang: Some(0),
        due_date_iso: None,
        quotation_id: None,
        delivery_dispatch_mode: None,
        initial_delivery_lines: None,
        enqueue_yard_picking: Some(false),
    });
    let order = engine.checkout_sales_order(co_req).unwrap();
    let invs = engine
        .list_ar_invoices("OUTLET-HQ", Some(&cust.id), None, false, false)
        .unwrap();
    assert_eq!(invs.len(), 1);
    let inv_id = invs[0].id.clone();

    let stmt = engine
        .create_ar_billing_statement(CreateArBillingStatementInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            customer_id: cust.id.clone(),
            project_id: None,
            ar_invoice_ids: vec![inv_id.clone()],
            due_date_iso: None,
            notes: None,
            created_by_user_id: "USR-OWNER-01".to_string(),
        })
        .unwrap();
    assert_eq!(stmt.status, ArStatementStatus::Issued);

    // 1. Pay invoice in full -> Statement auto-settles to SETTLED
    let pay = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("IDEM-SB-PAY-1".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(0),
            wht_certificate_ref: None,
            settlement_discount_satang: Some(0),
            notes: None,
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::Cash,
                amount_satang: 40_000,
                slip_trans_ref_raw: None,
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: inv_id.clone(),
                allocated_satang: 40_000,
                wht_share_satang: None,
                discount_share_satang: None,
            }],
        })
        .unwrap();
    let stmt_after_pay = engine
        .list_ar_billing_statements("OUTLET-HQ", Some(&cust.id), 10)
        .unwrap();
    assert_eq!(stmt_after_pay[0].status, ArStatementStatus::Settled);

    // 2. R1-H01: Reverse AR payment -> Statement MUST reopen back to ISSUED!
    engine
        .reverse_ar_payment(ReverseArPaymentInput {
            ar_payment_id: pay.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            reason: "Cheque bounced".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
        })
        .unwrap();
    let stmt_after_rev = engine
        .list_ar_billing_statements("OUTLET-HQ", Some(&cust.id), 10)
        .unwrap();
    assert_eq!(
        stmt_after_rev[0].status,
        ArStatementStatus::Issued,
        "R1-H01: reverse_ar_payment MUST reopen SETTLED billing statement to ISSUED"
    );

    // 3. R1-H01: Full Credit Note (ArCreditOffset) zeroes AR balance -> Statement MUST auto-settle!
    let cn = engine
        .create_partial_sales_return(CreatePartialSalesReturnInput {
            idempotency_key: Some("IDEM-SB-CN-1".to_string()),
            sales_order_id: order.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            refund_method: SalesReturnRefundMethod::ArCreditOffset,
            restocking_fee_satang: Some(0),
            reason: "Returned full batch".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
            items: vec![SalesReturnItemInput {
                sales_order_item_id: order.lines[0].sales_order_item_id.clone(),
                returned_sold_qty_milli: 2_000,
                return_condition: Some(ReturnItemCondition::Resellable),
            }],
        })
        .unwrap();
    let stmt_after_cn = engine
        .list_ar_billing_statements("OUTLET-HQ", Some(&cust.id), 10)
        .unwrap();
    assert_eq!(
        stmt_after_cn[0].status,
        ArStatementStatus::Settled,
        "R1-H01: CN ArCreditOffset zeroing balance MUST auto-settle billing statement"
    );

    // 4. R1-H01: Reverse Credit Note (ArCreditOffset) restores balance -> Statement MUST reopen!
    engine
        .reverse_sales_return(ReverseSalesReturnInput {
            sales_return_id: cn.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            reason: "Wrong credit note reversed".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
        })
        .unwrap();
    let stmt_after_cn_rev = engine
        .list_ar_billing_statements("OUTLET-HQ", Some(&cust.id), 10)
        .unwrap();
    assert_eq!(
        stmt_after_cn_rev[0].status,
        ArStatementStatus::Issued,
        "R1-H01: reverse_sales_return MUST reopen SETTLED billing statement to ISSUED"
    );

    // 5. R1-H03: Corrupted store_config JSON blob MUST return Err (never silently overwrite!)
    engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "INSERT INTO store_config (key, value, is_protected, updated_by)
                 VALUES ('qr_guest_orders_OUTLET-HQ', '{BROKEN_JSON', 0, 'USR-OWNER-01')
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                [],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    let corrupt_err = engine.list_guest_orders("OUTLET-HQ");
    assert!(
        corrupt_err.is_err(),
        "R1-H03: Corrupted store_config JSON must return Err instead of silent empty fallback"
    );
}

#[test]
fn test_sprint_de_ar_slip_reuse_after_reversal_negative_fees_and_void_upsert() {
    let dir = TempDirGuard::new("sprint_de_core");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Construction, CountryCode::Th, 500_000);
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

    // 1. Verify Migration 0004 applied and ar_payment_legs immutable triggers remain active
    let mig4_count: i64 = engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT COUNT(*) FROM schema_migrations WHERE version = 4",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(mig4_count, 1, "Migration 0004 must be applied");

    let cust = engine
        .upsert_customer(UpsertCustomerInput {
            id: None,
            customer_code: Some("CUST-DE-01".to_string()),
            name: "Sprint DE Contractor".to_string(),
            contact_person: None,
            phone: Some("0819998888".to_string()),
            tax_id: Some("0105566001234".to_string()),
            branch_code: Some("00000".to_string()),
            billing_address: None,
            default_site_address: None,
            price_tier: Some(CustomerPriceTier::Contractor),
            credit_enabled: Some(true),
            credit_limit_satang: Some(5_000_000),
            payment_term_days: Some(30),
            notes: None,
            active: Some(true),
        })
        .unwrap();

    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-DE-CEMENT",
            "Portland Cement DE",
            "SKU-DE-CEM",
            "CAT-CONST-STEEL",
            20_000,
            100_000_000,
            100_000,
        ))
        .unwrap();

    // 2. R1-M05: Reject negative delivery_fee_satang & negative cutting_fee_satang
    let mut neg_deliv = mk_req(
        "IDEM-DE-NEG-DELIV",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-DE-CEMENT", 1_000, 20_000)],
    );
    neg_deliv.cash_tendered_satang = Some(20_000);
    neg_deliv.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: Some(cust.id.clone()),
        project_id: None,
        customer_name_override: None,
        customer_tax_id_override: None,
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Contractor),
        delivery_fee_satang: Some(-500),
        delivery_fee_taxable: None,
        site_address: None,
        truck_driver_note: None,
        document_type: Some(ConstructionDocumentType::AbbReceipt),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::Immediate),
        immediate_paid_satang: None,
        due_date_iso: None,
        delivery_dispatch_mode: Some(DeliveryDispatchMode::FullNow),
        initial_delivery_lines: None,
        enqueue_yard_picking: None,
        quotation_id: None,
    });
    let neg_deliv_err = engine.checkout_sales_order(neg_deliv).expect_err("negative delivery fee");
    assert!(neg_deliv_err.contains("HTTP 400"), "got: {neg_deliv_err}");

    let mut neg_cut_line = mk_line("VAR-DE-CEMENT", 1_000, 20_000);
    neg_cut_line.cutting_fee_satang = Some(-100);
    let mut neg_cut = mk_req(
        "IDEM-DE-NEG-CUT",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![neg_cut_line],
    );
    neg_cut.cash_tendered_satang = Some(20_000);
    let neg_cut_err = engine.checkout_sales_order(neg_cut).expect_err("negative cutting fee");
    assert!(neg_cut_err.contains("HTTP 400"), "got: {neg_cut_err}");

    // 3. R2-M05: Pay AR invoice with slip S1 -> duplicate active S1 blocked 409 -> reverse -> reuse S1 succeeds!
    let mut ar_req = mk_req(
        "IDEM-DE-AR-ORDER",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-DE-CEMENT", 2_000, 20_000)],
    );
    ar_req.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: Some(cust.id.clone()),
        project_id: None,
        customer_name_override: None,
        customer_tax_id_override: None,
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Contractor),
        delivery_fee_satang: None,
        delivery_fee_taxable: None,
        site_address: None,
        truck_driver_note: None,
        document_type: Some(ConstructionDocumentType::FullTaxInvoice),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::CreditAr),
        immediate_paid_satang: Some(0),
        due_date_iso: Some("2026-12-31".to_string()),
        delivery_dispatch_mode: Some(DeliveryDispatchMode::FullNow),
        initial_delivery_lines: None,
        enqueue_yard_picking: None,
        quotation_id: None,
    });
    let _ar_order = engine.checkout_sales_order(ar_req).unwrap();
    let invs = engine
        .list_ar_invoices("OUTLET-HQ", Some(&cust.id), None, false, false)
        .unwrap();
    let inv = &invs[0];
    let slip_raw = "SLIP-DE-REUSE-20260401-99887766";

    let pay1 = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("IDEM-DE-ARP-1".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(0),
            wht_certificate_ref: None,
            settlement_discount_satang: Some(0),
            notes: Some("First slip payment".to_string()),
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::PromptpayQr,
                amount_satang: 20_000,
                slip_trans_ref_raw: Some(slip_raw.to_string()),
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: inv.id.clone(),
                allocated_satang: 20_000,
                wht_share_satang: None,
                discount_share_satang: None,
            }],
        })
        .expect("initial AR payment with slip");

    // Duplicate active slip MUST fail HTTP 409
    let dup_err = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("IDEM-DE-ARP-DUP".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(0),
            wht_certificate_ref: None,
            settlement_discount_satang: Some(0),
            notes: Some("Duplicate slip attempt".to_string()),
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::PromptpayQr,
                amount_satang: 20_000,
                slip_trans_ref_raw: Some(slip_raw.to_string()),
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: inv.id.clone(),
                allocated_satang: 20_000,
                wht_share_satang: None,
                discount_share_satang: None,
            }],
        })
        .expect_err("active duplicate slip must fail 409");
    assert!(dup_err.contains("HTTP 409"), "got: {dup_err}");

    // Reverse first AR payment -> unlocks ar_active_slip_locks while keeping immutable ar_payment_legs intact
    engine
        .reverse_ar_payment(rube_core_engine::repositories::construction_docs_ar::ReverseArPaymentInput {
            ar_payment_id: pay1.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            reason: "Wrong invoice allocated".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
        })
        .expect("reverse AR payment");

    // Reusing the SAME slip ref on a new AR payment MUST NOW SUCCEED!
    let pay2 = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("IDEM-DE-ARP-REUSE".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(0),
            wht_certificate_ref: None,
            settlement_discount_satang: Some(0),
            notes: Some("Reused slip after reversal".to_string()),
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::PromptpayQr,
                amount_satang: 20_000,
                slip_trans_ref_raw: Some(slip_raw.to_string()),
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: inv.id.clone(),
                allocated_satang: 20_000,
                wht_share_satang: None,
                discount_share_satang: None,
            }],
        })
        .expect("R2-M05: Reusing slip hash after AR payment reversal must succeed");
    assert_eq!(pay2.cash_or_bank_received_satang, 20_000);

    // Confirm immutable triggers on ar_payment_legs are still active after Migration 0004!
    let mut_err = engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute("UPDATE ar_payment_legs SET amount_satang = 1", [])
                .map_err(|e| e.to_string())?;
            Ok(())
        })
        .expect_err("ar_payment_legs UPDATE trigger must abort");
    assert!(mut_err.contains("Immutable Ledger Violation"), "got: {mut_err}");

    // 4. R1-M02: void_sales_order restores stock via UPSERT even if inventory_levels row was missing
    let mut cash_req = mk_req(
        "IDEM-DE-VOID-UPSERT",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-DE-CEMENT", 3_000, 20_000)],
    );
    cash_req.cash_tendered_satang = Some(60_000);
    let sale = engine.checkout_sales_order(cash_req).unwrap();
    engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "DELETE FROM inventory_levels WHERE outlet_id = 'OUTLET-HQ' AND variant_id = 'VAR-DE-CEMENT'",
                [],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    engine
        .void_sales_order(VoidSalesOrderInput {
            sales_order_id: sale.sales_order_id.clone(),
            voided_by_user_id: "USR-OWNER-01".to_string(),
            void_reason: "Test void upsert".to_string(),
        })
        .expect("R1-M02: void_sales_order must UPSERT missing inventory_levels row");
    let (restored_qty, restored_mac): (i64, i64) = engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT in_stock_milli, average_cost_micro_baht FROM inventory_levels
                 WHERE outlet_id = 'OUTLET-HQ' AND variant_id = 'VAR-DE-CEMENT'",
                [],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(restored_qty, 3_000);
    assert_eq!(restored_mac, 100_000_000);
}

#[test]
fn test_pass2_ar_bl_autoselect_ui_wht_and_outlet_default() {
    let dir = TempDirGuard::new("p2_ar");
    let engine = open_engine(dir.path());
    onboard(&engine, BusinessProfile::Construction, CountryCode::Th, 500_000);
    let shift = engine
        .get_active_shift("OUTLET-HQ", "POS-TERM-01")
        .unwrap()
        .unwrap();

    // 1. Register outlet without explicit id -> defaults to OUTLET-BR02
    engine
        .register_outlet(RegisterOutletInput {
            id: String::new(),
            code: "br02".to_string(),
            name: "Vientiane North".to_string(),
            is_warehouse: Some(false),
        })
        .expect("register_outlet without id must succeed");
    assert!(engine
        .list_outlets()
        .unwrap()
        .iter()
        .any(|o| o.id == "OUTLET-BR02" && o.code == "BR02"));

    // Setup B2B item, customer & credit AR invoice
    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-P2-STEEL",
            "Rebar Steel 12mm",
            "SKU-P2-STL",
            "CAT-CONST-STEEL",
            100_000,
            70_000_000,
            100_000,
        ))
        .unwrap();
    let cust = engine
        .upsert_customer(UpsertCustomerInput {
            id: None,
            customer_code: Some("CUST-P2-AR".to_string()),
            name: "Mekong Builders".to_string(),
            contact_person: None,
            tax_id: Some("0105559990001".to_string()),
            branch_code: None,
            phone: Some("0205550001".to_string()),
            billing_address: Some("Vientiane".to_string()),
            default_site_address: None,
            price_tier: Some(CustomerPriceTier::Contractor),
            credit_enabled: Some(true),
            credit_limit_satang: Some(1_000_000),
            payment_term_days: Some(30),
            notes: None,
            active: Some(true),
        })
        .unwrap();
    let mut co_req = mk_req(
        "IDEM-P2-CREDIT-SALE",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-P2-STEEL", 4_000, 100_000)],
    );
    co_req.authorized_by_manager_id = Some("USR-OWNER-01".to_string());
    co_req.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: Some(cust.id.clone()),
        project_id: None,
        customer_name_override: Some("Mekong Builders".to_string()),
        customer_tax_id_override: Some("0105559990001".to_string()),
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Contractor),
        delivery_fee_satang: Some(0),
        delivery_fee_taxable: Some(false),
        site_address: None,
        truck_driver_note: None,
        document_type: Some(ConstructionDocumentType::FullTaxInvoice),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::CreditAr),
        immediate_paid_satang: Some(0),
        due_date_iso: None,
        quotation_id: None,
        delivery_dispatch_mode: None,
        initial_delivery_lines: None,
        enqueue_yard_picking: Some(false),
    });
    engine.checkout_sales_order(co_req).unwrap();

    // 2. Billing Statement with empty ar_invoice_ids auto-selects customer's OPEN invoices
    let stmt = engine
        .create_ar_billing_statement(CreateArBillingStatementInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            customer_id: cust.id.clone(),
            project_id: None,
            ar_invoice_ids: vec![],
            due_date_iso: None,
            notes: Some("Auto-selected statement".to_string()),
            created_by_user_id: "USR-OWNER-01".to_string(),
        })
        .expect("BL with empty ar_invoice_ids must auto-select unpaid invoices");
    assert_eq!(stmt.total_balance_satang, 400_000);
    assert_eq!(stmt.items.len(), 1);
    let inv_id = stmt.items[0].ar_invoice_id.clone();

    // 3. UI total-settled WHT convention: allocatedSatang = cash (385,000) + WHT (10,000) + discount (5,000)
    let pay = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("IDEM-P2-WHT-UI".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(10_000),
            wht_certificate_ref: Some("WHT-P2-001".to_string()),
            settlement_discount_satang: Some(5_000),
            notes: Some("UI WHT total-settled allocation".to_string()),
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::BankTransfer,
                amount_satang: 385_000,
                slip_trans_ref_raw: Some("016001234567890ABCD123".to_string()),
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: inv_id.clone(),
                allocated_satang: 400_000,
                wht_share_satang: None,
                discount_share_satang: None,
            }],
        })
        .expect("AR payment with UI total-settled WHT convention must succeed");
    assert_eq!(pay.total_settled_satang, 400_000);
    assert_eq!(pay.wht_deducted_satang, 10_000);
    assert_eq!(pay.cash_or_bank_received_satang, 385_000);

    let inv_paid = engine.get_ar_invoice_by_id(&inv_id).unwrap().unwrap();
    assert_eq!(inv_paid.balance_satang, 0);
    assert_eq!(inv_paid.paid_satang, 385_000);
    assert_eq!(inv_paid.wht_settled_satang, 10_000);
    assert_eq!(inv_paid.discount_settled_satang, 5_000);
    assert_eq!(inv_paid.status, ArInvoiceStatus::Paid);
}

#[test]
fn test_pass2_fx_cash_drawer_movement_running_balance_uses_net_cash() {
    use rube_core_engine::repositories::types::{
        CashDrawerMovementType, RecordCashDrawerMovementInput,
    };

    let dir = TempDirGuard::new("p2_fx");
    let engine = open_engine(dir.path());
    // Opening float 500,000 LAK = 50,000,000 minor
    onboard(&engine, BusinessProfile::Hybrid, CountryCode::La, 50_000_000);
    engine
        .update_fiscal_config(UpdateFiscalConfigInput {
            country_code: None,
            ui_locale: None,
            receipt_locale: None,
            vat_rate_bps: None,
            default_tax_mode: None,
            cash_rounding_step_major: Some(1000),
            scale_price_embedded_multiplier: None,
            store_address: None,
            lao_qr_static_template: None,
            lao_qr_verification_policy: None,
            fx_rates: Some(FxRatesConfigDto {
                enabled: true,
                thb_to_lak_rate: 645,
                usd_to_lak_rate: 21_500,
            }),
            updated_by_user_id: "USR-OWNER-01".to_string(),
        })
        .unwrap();
    let shift = engine
        .get_active_shift("OUTLET-HQ", "POS-TERM-01")
        .unwrap()
        .unwrap();

    engine
        .upsert_catalog_variant(mk_variant(
            "VAR-LA-COFFEE",
            "Iced Lao Coffee",
            "SKU-LA-COF",
            "CAT-CAFE",
            3_500_000,
            1_200_000_000,
            10_000,
        ))
        .unwrap();

    // Sale 35,000 LAK paid with 100 THB (10,000 minor @ 645 -> 64,500 LAK; raw change 29,500 -> rounded 30,000 LAK; net added = 34,500 LAK)
    let mut co_req = mk_req(
        "IDEM-P2-FX-SALE",
        &shift.id,
        "USR-OWNER-01",
        CheckoutPaymentMethod::Cash,
        vec![mk_line("VAR-LA-COFFEE", 1_000, 3_500_000)],
    );
    co_req.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
    co_req.foreign_tender_amount_satang = Some(10_000);
    engine.checkout_sales_order(co_req).unwrap();

    // Paid-in 50,000 LAK = 5,000,000 minor
    let mv = engine
        .record_cash_drawer_movement(RecordCashDrawerMovementInput {
            shift_id: shift.id.clone(),
            movement_type: CashDrawerMovementType::PaidIn,
            amount_satang: 5_000_000,
            reason: "Petty topup".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            expected_outlet_id: Some("OUTLET-HQ".to_string()),
            expected_terminal_id: Some("POS-TERM-01".to_string()),
        })
        .unwrap();
    // 500,000 + 34,500 + 50,000 = 584,500 LAK = 58,450,000 minor
    assert_eq!(mv.expected_cash_after_satang, 58_450_000);

    let history = engine.list_cash_drawer_movements(&shift.id).unwrap();
    assert_eq!(
        history[0].expected_cash_after_satang, 58_450_000,
        "list_cash_drawer_movements must use cash_tendered - change_given so FX rounding matches shift expected cash (584,500 LAK)"
    );
}
