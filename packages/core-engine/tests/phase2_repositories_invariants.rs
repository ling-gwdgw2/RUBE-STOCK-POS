//! Phase 2 Integration & Property-Invariant Test Suite (`phase2_repositories_invariants.rs`).
//!
//! Exercises all 12 SQLCipher repository modules in `rube_core_engine`:
//! 1. First-run onboarding, Argon2id PIN hashing & auth, protected `store_config` HMAC tamper detection.
//! 2. 100 LCG-randomized Purchase Orders + LRM landed-cost allocation + negative stock MAC guard + ledger conservation.
//! 3. BOM DAG cycle guard (`HTTP 422`), `PRODUCTION_BUILD`, KDS ticket generation & monotonic `last_acked_kds_seq`.
//! 4. Held bills concurrency claim locks, release, void, & QR guest ordering session -> KDS -> settle.
//! 5. TH & LA checkout + idempotency replay + BOT Mini-QR slip replay (`HTTP 409`) + `VOID_RETURN` + blind-drop Z-report + ABB report + FX tender.
//! 6. Construction B2B end-to-end: UOM packs, price tiers, floor guard, Quotations, Partial Delivery `DN-`, Billing Statements `BL-`, AR Payments + WHT + Reversal `AR-REV-`, Partial Sales Return `CN-` + Reversal `CN-REV-`, AR Aging Report & conservation.
//! 7. 16-shift encrypted USB backup natural ring buffer (evicting `SHIFT-1`/`SHIFT-2`), orphan `.part` cleanup, ciphertext verification & reopen.
//! 8. Cloud Companion sealed token envelope, idempotent outbox enqueue, backoff -> `FAILED_PERMANENT` & 500-row delivered pruning.
//! 9. Staff Scanner 8-char pairing code, `ConstantTimeEq` token auth & revoke, CSV lookup Tiers 1a/2/NotFound, PNG magic-byte draft image write/read/approve cleanup & `resolve_safe_draft_image_path` traversal rejection.

use rube_core_engine::db::platform_sealer::{KeystoreError, PlatformSecretSealer};
use rube_core_engine::db::pool::{open_configured_connection, PoolMemoryProfile};
use rube_core_engine::repositories::bom_kds::{AcknowledgeKdsOrderInput, ExecuteProductionBuildInput};
use rube_core_engine::repositories::catalog_modifiers::{UpsertCategoryInput, UpsertSupplierInput};
use rube_core_engine::repositories::cloud_outbox::{
    EnqueueCloudEventInput, SaveCloudPairedTerminalInput,
};
use rube_core_engine::repositories::construction_catalog_customer::{
    UpsertCustomerInput, UpsertCustomerProjectInput, UpsertVariantPriceTierInput,
    UpsertVariantUomPackInput,
};
use rube_core_engine::repositories::construction_docs_ar::{
    CreateArBillingStatementInput, CreatePartialDeliveryInput, CreatePartialDeliveryLineInput,
    CreatePartialSalesReturnInput, RecordArPaymentInput, ReverseArPaymentInput,
    ReverseSalesReturnInput, UpdateDeliveryOrderStatusInput, UpsertQuotationInput,
};
use rube_core_engine::repositories::held_bills::{
    ClaimHeldBillInput, HeldBillDraftInput, ReleaseHeldBillClaimInput, UpsertHeldBillInput,
    VoidHeldBillInput,
};
use rube_core_engine::repositories::inventory_po_transfer::RecordStockDeltaInput;
use rube_core_engine::repositories::qr_guest::{OpenTableQrSessionInput, SubmitGuestOrderInput};
use rube_core_engine::repositories::security_settings::{
    UpdateFiscalConfigInput, UpsertStaffUserInput,
};
use rube_core_engine::repositories::staff_scanner::{
    resolve_safe_draft_image_path, ApproveStaffDraftPatch, SubmitStaffDraftInput,
};
use rube_core_engine::repositories::types::{
    ClosePosShiftBlindDropInput, CreatePurchaseOrderInput, FirstRunOnboardingInput,
    LandedCostType, PoItemInput, PoLandedCostInput, ReportDateRangeFilter,
    UpsertCatalogVariantInput, VoidSalesOrderInput,
};
use rube_core_engine::CoreEngine;
use rube_shared_contracts::cloud_companion::{CloudOutboxEventType, CloudOutboxStatus};
use rube_shared_contracts::construction::{
    ArPaymentAllocationInput, ArPaymentLegInput, ArPaymentMethod, CheckoutConstructionMetaInput,
    ConstructionDocumentType, ConstructionPaymentTermsMode, CustomerPriceTier,
    DeliveryDispatchMode, DeliveryOrderStatus, InitialDeliveryLineInput, QuotationItemInput,
    QuotationStatus, ReturnItemCondition, SalesReturnItemInput, SalesReturnRefundMethod,
    VariantConstructionSpecDto, YardStationCode,
};
use rube_shared_contracts::currency::{
    CountryCode, ForeignTenderCurrencyCode, FxRatesConfigDto, LocaleCode,
};
use rube_shared_contracts::ipc_commands::{
    BomEdgeDto, CheckoutOrderLineInput, CheckoutOrderRequest, CheckoutPaymentMethod,
    HeldBillCartLineDto, PosOrderType,
};
use rube_shared_contracts::qr_ordering::{
    GuestOrderLineInputDto, QrOrderApprovalMode, QrOrderingConfigDto,
};
use rube_shared_contracts::staff_scanner::{
    BarcodeLookupTier, StaffDraftLookupSource, StaffProductDraftMode,
};
use rube_shared_contracts::{BusinessProfile, ComponentRole, Satang, TaxMode, UserRole};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const TEST_HEX_KEY_64: &str =
    "0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF";
const SEAL_MAGIC: &[u8] = b"RUBE_TEST_SEAL_V1:";

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id();
        let path = std::env::temp_dir().join(format!("rube_pos_p2_{prefix}_{pid}_{nanos}"));
        let _ = fs::remove_dir_all(&path);
        fs::create_dir_all(&path).expect("create temp dir");
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

#[derive(Debug, Clone)]
struct TestPlatformSealer;

impl PlatformSecretSealer for TestPlatformSealer {
    fn provider_id(&self) -> &'static str {
        "test-mock-sealer"
    }

    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let mut out = Vec::with_capacity(SEAL_MAGIC.len() + plaintext.len());
        out.extend_from_slice(SEAL_MAGIC);
        for (idx, &b) in plaintext.iter().enumerate() {
            out.push(b ^ (0xA7u8.wrapping_add((idx as u8).wrapping_mul(13))));
        }
        Ok(out)
    }

    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        if !sealed.starts_with(SEAL_MAGIC) {
            return Err(KeystoreError::PlatformUnsealFailed(
                "Invalid test seal prefix".to_string(),
            ));
        }
        let payload = &sealed[SEAL_MAGIC.len()..];
        let mut out = Vec::with_capacity(payload.len());
        for (idx, &b) in payload.iter().enumerate() {
            out.push(b ^ (0xA7u8.wrapping_add((idx as u8).wrapping_mul(13))));
        }
        Ok(Zeroizing::new(out))
    }
}

struct Lcg(u64);

impl Lcg {
    fn new(seed: u64) -> Self {
        Self(seed)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self
            .0
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        self.0
    }

    fn range_i64(&mut self, min_inclusive: i64, max_inclusive: i64) -> i64 {
        let span = (max_inclusive - min_inclusive + 1) as u64;
        let offset = (self.next_u64() >> 16) % span;
        min_inclusive + (offset as i64)
    }
}

fn open_test_engine(dir: &Path, profile: PoolMemoryProfile) -> CoreEngine {
    CoreEngine::open(
        dir.join("pos.rube.db"),
        TEST_HEX_KEY_64,
        2,
        profile,
        Arc::new(TestPlatformSealer),
    )
    .expect("open test CoreEngine")
}

fn onboard_store(
    engine: &CoreEngine,
    profile: BusinessProfile,
    country: CountryCode,
    load_demo_catalog: bool,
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
            vat_rate_bps: None,
            default_tax_mode: Some(TaxMode::Inclusive),
            cash_rounding_step_major: None,
            scale_price_embedded_multiplier: None,
            store_name: "RUBE Enterprise Flagship".to_string(),
            store_address: Some("100 Sukhumvit Rd, Bangkok".to_string()),
            tax_id: "0105566001234".to_string(),
            branch_code: "00000".to_string(),
            rd_pos_reg_no: "RD-POS-2026-001".to_string(),
            prompt_pay_id: "0105566001234".to_string(),
            lao_qr_static_template: None,
            lao_qr_verification_policy: None,
            fx_rates: None,
            owner_display_name: "Store Owner".to_string(),
            owner_username: Some("owner".to_string()),
            owner_pin: "999999".to_string(),
            load_demo_sample_catalog: load_demo_catalog,
            opening_cash_satang,
        })
        .expect("first-run onboarding");
}

fn mk_variant_input(
    variant_id: &str,
    item_name: &str,
    sku: &str,
    barcode: Option<&str>,
    category_id: &str,
    unit_name: &str,
    price_satang: Satang,
    cost_micro_baht: i64,
    initial_stock_milli: Option<i64>,
) -> UpsertCatalogVariantInput {
    UpsertCatalogVariantInput {
        outlet_id: Some("OUTLET-HQ".to_string()),
        variant_id: Some(variant_id.to_string()),
        item_id: None,
        item_name: item_name.to_string(),
        variant_name: None,
        category_id: Some(category_id.to_string()),
        sku: sku.to_string(),
        barcode: barcode.map(ToOwned::to_owned),
        unit_name: unit_name.to_string(),
        price_satang,
        default_purchase_cost_micro_baht: cost_micro_baht,
        initial_stock_milli,
        low_stock_threshold_milli: None,
        optimal_stock_milli: None,
        is_composite: None,
        use_production: None,
        is_weighted_scale: None,
        track_stock: None,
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

fn mk_checkout_line(
    variant_id: &str,
    quantity_milli: i64,
    unit_price_satang: Satang,
) -> CheckoutOrderLineInput {
    CheckoutOrderLineInput {
        variant_id: variant_id.to_string(),
        quantity_milli,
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

fn mk_checkout_req(
    idempotency_key: &str,
    shift_id: &str,
    payment_method: CheckoutPaymentMethod,
    lines: Vec<CheckoutOrderLineInput>,
) -> CheckoutOrderRequest {
    CheckoutOrderRequest {
        idempotency_key: idempotency_key.to_string(),
        outlet_id: "OUTLET-HQ".to_string(),
        terminal_id: "POS-TERM-01".to_string(),
        shift_id: shift_id.to_string(),
        cashier_id: "USR-OWNER-01".to_string(),
        order_type: PosOrderType::Retail,
        table_or_queue_no: None,
        tax_mode: TaxMode::Inclusive,
        discount_satang: 0,
        payment_method,
        cash_tendered_satang: None,
        foreign_tender_currency: None,
        foreign_tender_amount_satang: None,
        slip_trans_ref_raw: None,
        slip_sender_bank_code: None,
        split_payments: None,
        skip_kds_enqueue: None,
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
fn test_onboarding_argon2id_pin_and_hmac_tamper_detection() {
    let dir = TempDirGuard::new("t1_onboard_hmac");

    // Smoke test OS-level sealer constructor + SQLCipher non-plaintext file header
    let os_db_path = dir.path().join("os_smoke.rube.db");
    {
        let os_engine = CoreEngine::open_with_os_sealer(
            &os_db_path,
            TEST_HEX_KEY_64,
            1,
            PoolMemoryProfile::UltraLowSpec2Gb,
        )
        .expect("open_with_os_sealer");
        assert!(!os_engine.is_system_onboarded().unwrap());
    }
    let raw_bytes = fs::read(&os_db_path).expect("read encrypted db header");
    assert!(raw_bytes.len() >= 1024);
    assert_ne!(&raw_bytes[..16], b"SQLite format 3\0");

    // Standard onboarding + Argon2id PIN + HMAC tamper verification
    let db_path = dir.path().join("pos.rube.db");
    {
        let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
        assert!(!engine.is_system_onboarded().unwrap());

        onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, true, 500_000);
        assert!(engine.is_system_onboarded().unwrap());
        assert_eq!(
            engine.get_verified_business_profile_mode().unwrap(),
            BusinessProfile::Hybrid
        );

        let mgr = engine
            .upsert_staff_user(UpsertStaffUserInput {
                id: Some("USR-MGR-01".to_string()),
                username: "manager1".to_string(),
                display_name: "Manager One".to_string(),
                role: UserRole::Manager,
                pin: Some("482913".to_string()),
                active: Some(true),
                actor_user_id: "USR-OWNER-01".to_string(),
            })
            .expect("create manager with Argon2id PIN");
        assert_eq!(mgr.id, "USR-MGR-01");

        // PIN authentication: success, wrong PIN 401, insufficient role 403
        let ok_user = engine
            .authenticate_staff_by_pin("482913", None, Some("USR-MGR-01"))
            .expect("valid PIN auth");
        assert_eq!(ok_user.role, UserRole::Manager);

        let bad_pin = engine
            .authenticate_staff_by_pin("111222", None, Some("USR-MGR-01"))
            .expect_err("wrong PIN must fail");
        assert!(bad_pin.contains("HTTP 401"), "got: {bad_pin}");

        let bad_role = engine
            .authenticate_staff_by_pin("482913", Some(&[UserRole::Owner]), Some("USR-MGR-01"))
            .expect_err("insufficient role must fail");
        assert!(bad_role.contains("HTTP 403"), "got: {bad_role}");
    }

    // Tamper raw `store_config` row via direct SQLCipher connection without updating HMAC
    {
        let raw_conn = open_configured_connection(&db_path, TEST_HEX_KEY_64, false)
            .expect("open raw SQLCipher");
        let stored_hash: String = raw_conn
            .query_row(
                "SELECT pin_hash FROM users WHERE id = 'USR-MGR-01'",
                [],
                |r| r.get(0),
            )
            .expect("query manager pin hash");
        assert!(
            stored_hash.starts_with("$argon2id$"),
            "expected Argon2id hash, got {stored_hash}"
        );

        raw_conn
            .execute(
                "UPDATE store_config SET value = 'RETAIL' WHERE key = 'business_profile'",
                [],
            )
            .expect("tamper protected row");
    }

    let reopened = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    let err = reopened
        .get_verified_business_profile_mode()
        .expect_err("HMAC tamper detection must trip");
    assert!(
        err.contains("SECURITY") || err.contains("HMAC") || err.contains("TAMPER"),
        "expected HMAC tamper error, got: {err}"
    );
}

#[test]
fn test_100_lcg_randomized_pos_lrm_mac_and_ledger_conservation() {
    let dir = TempDirGuard::new("t2_lcg_mac");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Retail, CountryCode::Th, false, 100_000);

    engine
        .upsert_category(UpsertCategoryInput {
            id: Some("CAT-LCG".to_string()),
            name: "LCG Retail".to_string(),
            display_color: None,
            kitchen_station: None,
            sort_order: Some(1),
        })
        .unwrap();
    engine
        .upsert_supplier(UpsertSupplierInput {
            id: Some("SUP-LCG".to_string()),
            code: "SUP-LCG".to_string(),
            name: "LCG Supplier Co.".to_string(),
            tax_id: None,
            phone: None,
        })
        .unwrap();

    for (vid, sku) in [
        ("VAR-LCG-A", "LCG-A"),
        ("VAR-LCG-B", "LCG-B"),
        ("VAR-NEG-GUARD", "LCG-NEG"),
    ] {
        engine
            .upsert_catalog_variant(mk_variant_input(
                vid,
                &format!("Item {vid}"),
                sku,
                None,
                "CAT-LCG",
                "PCS",
                50_000,
                50_000_000,
                Some(0),
            ))
            .unwrap();
    }

    // Run 100 LCG-randomized Purchase Orders with multi-line LRM landed costs
    let mut rng = Lcg::new(0x5255_4245_2026_0400);
    for idx in 1..=100 {
        let qty_a = rng.range_i64(1_000, 40_000);
        let cost_a = rng.range_i64(10_000_000, 220_000_000);
        let include_second = idx % 3 == 0;
        let mut items = vec![PoItemInput {
            variant_id: "VAR-LCG-A".to_string(),
            ordered_qty_milli: qty_a,
            received_qty_milli: qty_a,
            base_unit_cost_micro_baht: cost_a,
            uom_pack_id: None,
        }];
        if include_second {
            let qty_b = rng.range_i64(1_500, 30_000);
            let cost_b = rng.range_i64(5_000_000, 150_000_000);
            items.push(PoItemInput {
                variant_id: "VAR-LCG-B".to_string(),
                ordered_qty_milli: qty_b,
                received_qty_milli: qty_b,
                base_unit_cost_micro_baht: cost_b,
                uom_pack_id: None,
            });
        }
        let fee_count = rng.range_i64(0, 2);
        let mut landed_costs = Vec::new();
        for f in 0..fee_count {
            landed_costs.push(PoLandedCostInput {
                cost_type: if f % 2 == 0 {
                    LandedCostType::Freight
                } else {
                    LandedCostType::Handling
                },
                description: format!("Fee {f}"),
                amount_satang: rng.range_i64(300, 18_500),
            });
        }

        let res = engine
            .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
                po_number: format!("PO-LCG-{idx:03}"),
                outlet_id: "OUTLET-HQ".to_string(),
                supplier_id: "SUP-LCG".to_string(),
                created_by_user_id: "USR-OWNER-01".to_string(),
                items,
                landed_costs,
            })
            .expect("PO receive");
        assert_eq!(res.po_number, format!("PO-LCG-{idx:03}"));

        // Every 10th PO, deduct a small amount via adjustment (keeping VAR-LCG-A positive)
        if idx % 10 == 0 {
            let cut = rng.range_i64(100, 900);
            engine
                .record_stock_delta(RecordStockDeltaInput {
                    outlet_id: "OUTLET-HQ".to_string(),
                    variant_id: "VAR-LCG-A".to_string(),
                    transaction_type: "ADJUSTMENT".to_string(),
                    quantity_delta_milli: -cut,
                    reference_type: "AUDIT_SAMPLE".to_string(),
                    reference_id: format!("AUD-{idx:03}"),
                    performed_by_user_id: "USR-OWNER-01".to_string(),
                    reason_code: None,
                    notes: None,
                    allow_negative_stock: None,
                })
                .expect("stock adjustment");
        }
    }

    // Negative stock MAC guard verification on VAR-NEG-GUARD
    engine
        .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
            po_number: "PO-NEG-1".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            supplier_id: "SUP-LCG".to_string(),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![PoItemInput {
                variant_id: "VAR-NEG-GUARD".to_string(),
                ordered_qty_milli: 2_000,
                received_qty_milli: 2_000,
                base_unit_cost_micro_baht: 100_000_000,
                uom_pack_id: None,
            }],
            landed_costs: Vec::new(),
        })
        .unwrap();
    engine
        .record_stock_delta(RecordStockDeltaInput {
            outlet_id: "OUTLET-HQ".to_string(),
            variant_id: "VAR-NEG-GUARD".to_string(),
            transaction_type: "ADJUSTMENT".to_string(),
            quantity_delta_milli: -5_000,
            reference_type: "OVERSALE".to_string(),
            reference_id: "NEG-1".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            reason_code: None,
            notes: Some("Simulated historical oversale for MAC guard test".to_string()),
            allow_negative_stock: Some(true),
        })
        .unwrap();

    // Receive 2_000 while at -3_000 => remains -1_000 (prev stock <= 0 triggers negative-stock MAC reset to incoming cost, avoiding negative-weight blending corruption)
    engine
        .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
            po_number: "PO-NEG-2".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            supplier_id: "SUP-LCG".to_string(),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![PoItemInput {
                variant_id: "VAR-NEG-GUARD".to_string(),
                ordered_qty_milli: 2_000,
                received_qty_milli: 2_000,
                base_unit_cost_micro_baht: 250_000_000,
                uom_pack_id: None,
            }],
            landed_costs: Vec::new(),
        })
        .unwrap();
    let mid = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-NEG-GUARD")
        .unwrap();
    assert_eq!(mid.in_stock_milli, -1_000);
    assert_eq!(
        mid.average_cost_micro_baht, 250_000_000,
        "negative stock guard resets MAC to incoming unit cost without negative denominator distortion"
    );

    // Receive 5_000 while at -1_000 => net positive 4_000, resets MAC cleanly to incoming unit cost 140_000_000
    engine
        .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
            po_number: "PO-NEG-3".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            supplier_id: "SUP-LCG".to_string(),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![PoItemInput {
                variant_id: "VAR-NEG-GUARD".to_string(),
                ordered_qty_milli: 5_000,
                received_qty_milli: 5_000,
                base_unit_cost_micro_baht: 140_000_000,
                uom_pack_id: None,
            }],
            landed_costs: Vec::new(),
        })
        .unwrap();
    let after = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-NEG-GUARD")
        .unwrap();
    assert_eq!(after.in_stock_milli, 4_000);
    assert_eq!(after.average_cost_micro_baht, 140_000_000);

    // Positive-stock weighted average blend: (4 * 140M + 2 * 200M) / 6 = 160M
    engine
        .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
            po_number: "PO-NEG-4".to_string(),
            outlet_id: "OUTLET-HQ".to_string(),
            supplier_id: "SUP-LCG".to_string(),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![PoItemInput {
                variant_id: "VAR-NEG-GUARD".to_string(),
                ordered_qty_milli: 2_000,
                received_qty_milli: 2_000,
                base_unit_cost_micro_baht: 200_000_000,
                uom_pack_id: None,
            }],
            landed_costs: Vec::new(),
        })
        .unwrap();
    let blended = engine
        .list_inventory_catalog("OUTLET-HQ")
        .unwrap()
        .into_iter()
        .find(|v| v.id == "VAR-NEG-GUARD")
        .unwrap();
    assert_eq!(blended.in_stock_milli, 6_000);
    assert_eq!(blended.average_cost_micro_baht, 160_000_000);

    let conservation = engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap();
    assert!(conservation.valid, "mismatches: {:?}", conservation.mismatches);
    assert!(conservation.mismatches.is_empty());
    assert!(conservation.checked_variants_count >= 3);
}

#[test]
fn test_bom_dag_cycle_422_production_build_and_kds_progression() {
    let dir = TempDirGuard::new("t3_bom_kds");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, true, 100_000);

    // Self-cycle and indirect BOM DAG cycle MUST reject with HTTP 422
    let self_cycle = engine
        .upsert_bom_component_edge(BomEdgeDto {
            composite_variant_id: "VAR-RAW-DRY-BOBA".to_string(),
            component_variant_id: "VAR-RAW-DRY-BOBA".to_string(),
            component_role: ComponentRole::Standard,
            quantity_milli: 1_000,
            wastage_basis_points: 0,
        })
        .expect_err("self-cycle must fail");
    assert!(self_cycle.contains("HTTP 422"), "got: {self_cycle}");

    let indirect_cycle = engine
        .upsert_bom_component_edge(BomEdgeDto {
            composite_variant_id: "VAR-RAW-DRY-BOBA".to_string(),
            component_variant_id: "VAR-CAFE-MILKTEA".to_string(),
            component_role: ComponentRole::Standard,
            quantity_milli: 1_000,
            wastage_basis_points: 0,
        })
        .expect_err("indirect cycle DRY_BOBA -> MILKTEA -> BOBA -> DRY_BOBA must fail");
    assert!(indirect_cycle.contains("HTTP 422"), "got: {indirect_cycle}");

    // Production Build Batch: VAR-RAW-BOBA consumes VAR-RAW-DRY-BOBA (600 milli + 500 bps = 630 milli/unit)
    let before = engine.list_inventory_catalog("OUTLET-HQ").unwrap();
    let dry_before = before
        .iter()
        .find(|v| v.id == "VAR-RAW-DRY-BOBA")
        .unwrap()
        .in_stock_milli;
    let boba_before = before
        .iter()
        .find(|v| v.id == "VAR-RAW-BOBA")
        .unwrap()
        .in_stock_milli;

    let build = engine
        .execute_production_build_batch(ExecuteProductionBuildInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            composite_variant_id: "VAR-RAW-BOBA".to_string(),
            built_qty_milli: 5_000,
            performed_by_user_id: "USR-WH-01".to_string(),
            batch_reference: Some("BATCH-001".to_string()),
        })
        .expect("production build");
    assert_eq!(build.built_qty_milli, 5_000);

    let after = engine.list_inventory_catalog("OUTLET-HQ").unwrap();
    let dry_after = after
        .iter()
        .find(|v| v.id == "VAR-RAW-DRY-BOBA")
        .unwrap()
        .in_stock_milli;
    let boba_after = after
        .iter()
        .find(|v| v.id == "VAR-RAW-BOBA")
        .unwrap()
        .in_stock_milli;
    assert_eq!(dry_before - dry_after, 3_150);
    assert_eq!(boba_after - boba_before, 5_000);

    // KDS ticket generation & monotonic sequence progression via Cafe checkout
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();
    let mut line = mk_checkout_line("VAR-CAFE-MILKTEA", 2_000, 6_500);
    line.selected_modifier_ids = vec![
        "MOD-SWEET-50".to_string(),
        "MOD-EXTRA-BOBA".to_string(),
    ];
    line.notes = Some("Less ice".to_string());
    let mut req = mk_checkout_req("IDEM-KDS-01", &shift.id, CheckoutPaymentMethod::Cash, vec![line]);
    req.order_type = PosOrderType::DineIn;
    req.table_or_queue_no = Some("BAR-01".to_string());
    req.cash_tendered_satang = Some(20_000);
    engine.checkout_sales_order(req).expect("cafe checkout");

    let missed = engine
        .get_missed_kitchen_orders("OUTLET-HQ", "BAR", 0)
        .unwrap();
    assert_eq!(missed.len(), 1);
    let ticket = &missed[0];
    assert_eq!(ticket.status, "QUEUED");
    assert!(ticket.sequence_id > 0);

    for next_st in ["PREPARING", "READY", "SERVED"] {
        let ack = engine
            .acknowledge_and_advance_kds_order(AcknowledgeKdsOrderInput {
                terminal_id: "KDS-BAR-01".to_string(),
                kitchen_order_id: ticket.kitchen_order_id.clone(),
                new_status: next_st.to_string(),
                acked_sequence_id: ticket.sequence_id,
            })
            .expect("advance kds status");
        assert_eq!(ack.last_acked_kds_seq, ticket.sequence_id);
    }

    // Missed tickets after last acked seq must be empty
    let after_missed = engine
        .get_missed_kitchen_orders("OUTLET-HQ", "BAR", ticket.sequence_id)
        .unwrap();
    assert!(after_missed.is_empty());

    assert!(engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap().valid);
}

#[test]
fn test_held_bills_claim_void_and_qr_guest_ordering() {
    let dir = TempDirGuard::new("t4_held_qr");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, true, 100_000);

    // 1. Held Bill concurrency claim / release / void
    let mut draft = HeldBillDraftInput::default();
    draft.id = Some("HOLD-T05".to_string());
    draft.reference_label = Some("T-05".to_string());
    draft.order_type = Some(PosOrderType::DineIn);
    draft.cart = vec![HeldBillCartLineDto {
        cart_key: "VAR-CAFE-MILKTEA::".to_string(),
        variant_id: "VAR-CAFE-MILKTEA".to_string(),
        item_name: "Taiwan Milk Tea".to_string(),
        variant_name: "16oz".to_string(),
        sku: "CAFE-MT-16".to_string(),
        unit_name: "Cup".to_string(),
        quantity_milli: 2_000,
        unit_price_satang: 6_500,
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
    }];

    engine
        .upsert_held_bill(UpsertHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            actor_user_id: Some("USR-CASHIER-01".to_string()),
            claim_token: None,
            keep_claim: None,
            authorized_by_manager_id: None,
            enforce_cashier_discount_policy: None,
            void_reason: None,
            bill: draft,
        })
        .expect("upsert held bill");

    let claim1 = engine
        .claim_held_bill(ClaimHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HOLD-T05".to_string(),
            claim_token: Some("CLAIM-TERM-01".to_string()),
            claimed_by_user_id: Some("USR-CASHIER-01".to_string()),
            claimed_by_name: Some("Cashier 1".to_string()),
            force_takeover: None,
        })
        .expect("claim by POS-TERM-01");
    assert_eq!(claim1.held_bill.id, "HOLD-T05");
    let active_tok = claim1
        .held_bill
        .active_claim_token
        .clone()
        .expect("active claim token");

    // Competing terminal claim MUST fail with HTTP 409 lock conflict
    let conflict = engine
        .claim_held_bill(ClaimHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HOLD-T05".to_string(),
            claim_token: Some("CLAIM-TERM-02".to_string()),
            claimed_by_user_id: Some("USR-CASHIER-01".to_string()),
            claimed_by_name: Some("Cashier 2".to_string()),
            force_takeover: Some(false),
        })
        .expect_err("competing claim must fail");
    assert!(conflict.contains("HTTP 409"), "got: {conflict}");

    // Release claim then claim cleanly from POS-TERM-02, then Void
    engine
        .release_held_bill_claim(ReleaseHeldBillClaimInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HOLD-T05".to_string(),
            claim_token: Some(active_tok),
            actor_user_id: Some("USR-CASHIER-01".to_string()),
            force: None,
        })
        .expect("release claim");

    let _claim2 = engine
        .claim_held_bill(ClaimHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HOLD-T05".to_string(),
            claim_token: Some("CLAIM-TERM-02".to_string()),
            claimed_by_user_id: Some("USR-CASHIER-01".to_string()),
            claimed_by_name: Some("Cashier 2".to_string()),
            force_takeover: None,
        })
        .expect("claim by POS-TERM-02 after release");

    let voided = engine
        .void_held_bill(VoidHeldBillInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            id: "HOLD-T05".to_string(),
            void_reason: "Customer changed table".to_string(),
            voided_by_user_id: "USR-OWNER-01".to_string(),
        })
        .expect("void held bill");
    assert!(voided.held_bills.is_empty());

    // 2. QR Guest Ordering session -> HMAC verify/tamper -> submit -> accept -> settle
    let mut qr_cfg = QrOrderingConfigDto::default();
    qr_cfg.enabled = true;
    qr_cfg.approval_mode = QrOrderApprovalMode::CashierConfirm;
    engine
        .update_qr_ordering_config(qr_cfg, "USR-OWNER-01")
        .expect("enable QR ordering");

    let session = engine
        .open_table_qr_session(OpenTableQrSessionInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            table_label: "T09".to_string(),
            opened_by_name: Some("Cashier 1".to_string()),
            base_url: Some("http://192.168.1.50:4174".to_string()),
            actor_user_id: Some("USR-CASHIER-01".to_string()),
        })
        .expect("open QR session");

    let valid_res = engine
        .verify_table_qr_token("OUTLET-HQ", "T09", &session.token)
        .expect("verify QR token");
    assert!(valid_res.valid);

    let mut tampered = session.token.clone();
    let last_char = tampered.pop().unwrap_or('A');
    tampered.push(if last_char == 'A' { 'B' } else { 'A' });
    let tampered_res = engine
        .verify_table_qr_token("OUTLET-HQ", "T09", &tampered)
        .unwrap();
    assert!(!tampered_res.valid, "tampered token must be rejected");

    let guest_order = engine
        .submit_guest_order(SubmitGuestOrderInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            table_label: "T09".to_string(),
            signed_token: Some(session.token.clone()),
            customer_name: Some("Table 9 Guest".to_string()),
            customer_note: Some("Serve together".to_string()),
            client_submission_key: Some("GUEST-ORD-01".to_string()),
            entry_channel: None,
            lines: vec![GuestOrderLineInputDto {
                variant_id: "VAR-CAFE-MILKTEA".to_string(),
                quantity_count: 2,
                selected_modifier_ids: Some(vec![
                    "MOD-SWEET-50".to_string(),
                    "MOD-EXTRA-BOBA".to_string(),
                ]),
                note: Some("No straw".to_string()),
            }],
        })
        .expect("submit guest order");

    let accepted = engine
        .accept_guest_order_to_held_bill_and_kds(
            "OUTLET-HQ",
            &guest_order.id,
            "USR-CASHIER-01",
            "Cashier 1",
        )
        .expect("accept guest order");
    assert!(!accepted.held_bill_id.is_empty());
    assert!(!accepted.kds_sequence_ids.is_empty());

    let bills_now = engine.list_held_bills("OUTLET-HQ").unwrap();
    assert!(bills_now.iter().any(|b| b.id == accepted.held_bill_id));

    let kds_tickets = engine
        .get_missed_kitchen_orders("OUTLET-HQ", "BAR", 0)
        .unwrap();
    assert!(!kds_tickets.is_empty());

    let settled = engine
        .settle_table_qr_orders_and_sessions("OUTLET-HQ", "T09", "USR-CASHIER-01")
        .expect("settle QR session");
    assert!(settled.revoked_session);
    assert!(settled.settled_orders_count >= 1);
}

#[test]
fn test_th_and_la_fx_checkout_slip_replay_void_z_report_and_abb_tax() {
    // Part A: TH checkout + idempotency + BOT slip replay (HTTP 409) + Void + Z-Report + ABB Tax
    {
        let dir = TempDirGuard::new("t5a_th_sales");
        let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
        onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, true, 100_000);
        let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();

        let slip_payload = "0033000600000101030040212BOTREF123456";
        let mut req1 = mk_checkout_req(
            "IDEM-TH-001",
            &shift.id,
            CheckoutPaymentMethod::PromptpayQr,
            vec![mk_checkout_line("VAR-RET-001", 10_000, 700)],
        );
        req1.order_type = PosOrderType::Takeaway;
        req1.slip_trans_ref_raw = Some(slip_payload.to_string());
        let res1 = engine.checkout_sales_order(req1.clone()).expect("TH checkout 1");
        assert!(!res1.replayed_from_idempotency_key);
        assert_eq!(res1.total_satang, 7_000);

        // Same idempotency key replays exact order without deducting inventory again
        let replay = engine.checkout_sales_order(req1).expect("idempotent replay");
        assert!(replay.replayed_from_idempotency_key);
        assert_eq!(replay.sales_order_id, res1.sales_order_id);

        // Different idempotency key reusing SAME BOT slip payload MUST fail with HTTP 409
        let mut req_dup_slip = mk_checkout_req(
            "IDEM-TH-002",
            &shift.id,
            CheckoutPaymentMethod::PromptpayQr,
            vec![mk_checkout_line("VAR-RET-001", 2_000, 700)],
        );
        req_dup_slip.slip_trans_ref_raw = Some(slip_payload.to_string());
        let dup_err = engine
            .checkout_sales_order(req_dup_slip)
            .expect_err("BOT slip replay must be rejected");
        assert!(dup_err.contains("HTTP 409"), "got: {dup_err}");

        // Cash order 2 + void order 2 -> verify VOID_RETURN restores stock
        let mut req_cash = mk_checkout_req(
            "IDEM-TH-003",
            &shift.id,
            CheckoutPaymentMethod::Cash,
            vec![mk_checkout_line("VAR-RET-001", 5_000, 700)],
        );
        req_cash.cash_tendered_satang = Some(5_000);
        let cash_res = engine.checkout_sales_order(req_cash).expect("TH cash order");
        assert_eq!(cash_res.change_given_satang, Some(1_500));

        engine
            .void_sales_order(VoidSalesOrderInput {
                sales_order_id: cash_res.sales_order_id,
                voided_by_user_id: "USR-OWNER-01".to_string(),
                void_reason: "Customer cancelled cash order".to_string(),
            })
            .expect("void order");

        // Close shift with blind drop (expected cash still = opening 100_000 because order 2 was voided)
        let closed = engine
            .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
                shift_id: shift.id.clone(),
                closed_by_user_id: "USR-OWNER-01".to_string(),
                counted_cash_satang: 100_000,
                counted_foreign_thb_satang: None,
                counted_foreign_usd_satang: None,
                counted_cash_is_native_only: None,
                notes: Some("End of day TH".to_string()),
                expected_outlet_id: Some("OUTLET-HQ".to_string()),
                expected_terminal_id: Some("POS-TERM-01".to_string()),
            })
            .expect("blind drop close TH");
        assert_eq!(closed.cash_variance_satang, Some(0));

        let z_rep = engine.generate_shift_z_report(&shift.id).expect("TH Z-report");
        assert_eq!(z_rep.completed_orders_count, 1);
        assert_eq!(z_rep.gross_sales_satang, 7_000);
        assert_eq!(z_rep.voided_orders_count, 1);

        let abb = engine
            .generate_abb_sales_tax_report("OUTLET-HQ", None::<&ReportDateRangeFilter>)
            .expect("ABB tax report");
        assert_eq!(abb.active_invoice_count, 1);
        assert_eq!(abb.voided_invoice_count, 1);
        assert_eq!(abb.total_gross_amount_satang, 7_000);

        assert!(engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap().valid);
    }

    // Part B: LA store with THB FX cash tender + Z-Report FX breakdown
    {
        let dir = TempDirGuard::new("t5b_la_fx");
        let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
        onboard_store(
            &engine,
            BusinessProfile::Retail,
            CountryCode::La,
            true,
            50_000_000, // 500,000 LAK minor x100
        );

        engine
            .update_fiscal_config(UpdateFiscalConfigInput {
                country_code: Some(CountryCode::La),
                ui_locale: Some(LocaleCode::Lo),
                receipt_locale: Some(LocaleCode::Lo),
                vat_rate_bps: Some(1_000),
                default_tax_mode: Some(TaxMode::Inclusive),
                cash_rounding_step_major: Some(500),
                scale_price_embedded_multiplier: None,
                store_address: Some("Vientiane Capital".to_string()),
                lao_qr_static_template: None,
                lao_qr_verification_policy: None,
                fx_rates: Some(FxRatesConfigDto {
                    enabled: true,
                    thb_to_lak_rate: 680,
                    usd_to_lak_rate: 22_000,
                }),
                updated_by_user_id: "USR-OWNER-01".to_string(),
            })
            .expect("update LA fiscal config");

        let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();
        // Sell VAR-LA-BEER (25,000 LAK = 2_500_000 minor) x 3 = 75,000 LAK (7_500_000 minor)
        // Pay 150.00 THB (15_000 satang @ 680 LAK/THB -> 102,000 LAK = 10_200_000 minor -> change due = 27,000 LAK)
        let mut req_la = mk_checkout_req(
            "IDEM-LA-FX-001",
            &shift.id,
            CheckoutPaymentMethod::Cash,
            vec![mk_checkout_line("VAR-LA-BEER", 3_000, 2_500_000)],
        );
        req_la.foreign_tender_currency = Some(ForeignTenderCurrencyCode::Thb);
        req_la.foreign_tender_amount_satang = Some(15_000);
        let res_la = engine.checkout_sales_order(req_la).expect("LA FX checkout");
        assert_eq!(res_la.total_satang, 7_500_000);
        assert_eq!(res_la.change_given_satang, Some(2_700_000));
        let fx_detail = res_la.fx_tender.expect("fx_tender detail");
        assert_eq!(fx_detail.currency, ForeignTenderCurrencyCode::Thb);
        assert_eq!(fx_detail.foreign_amount_satang, 15_000);
        assert_eq!(fx_detail.equivalent_base_satang, 10_200_000);

        engine
            .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
                shift_id: shift.id.clone(),
                closed_by_user_id: "USR-OWNER-01".to_string(),
                counted_cash_satang: 57_500_000, // 50M opening + 7.5M net cash sales (in base equivalent)
                counted_foreign_thb_satang: None,
                counted_foreign_usd_satang: None,
                counted_cash_is_native_only: None,
                notes: Some("LA FX shift".to_string()),
                expected_outlet_id: Some("OUTLET-HQ".to_string()),
                expected_terminal_id: Some("POS-TERM-01".to_string()),
            })
            .expect("close LA shift");

        let z_la = engine.generate_shift_z_report(&shift.id).expect("LA Z-report");
        let fx_sum = z_la.fx_cash_summary.expect("expected FX summary on Z-report");
        assert_eq!(fx_sum.fx_transactions_count, 1);
        assert_eq!(fx_sum.thb_collected_satang, 15_000);
        assert_eq!(fx_sum.thb_equivalent_base_satang, 10_200_000);
        assert_eq!(fx_sum.expected_native_base_cash_in_drawer_satang, 47_300_000);
    }
}

#[test]
fn test_construction_b2b_end_to_end_dn_ar_wht_bl_cn_and_aging() {
    let dir = TempDirGuard::new("t6_construction_b2b");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(
        &engine,
        BusinessProfile::Construction,
        CountryCode::Th,
        true,
        100_000,
    );

    // 1. Construction spec + UOM pack + Contractor price tier
    engine
        .upsert_variant_construction_spec(VariantConstructionSpecDto {
            variant_id: "VAR-CONST-CEM".to_string(),
            brand: "SCG".to_string(),
            spec_summary: "Type 1 Cement 50kg".to_string(),
            dimension_text: "50 kg".to_string(),
            yard_station: YardStationCode::CementSand,
            bin_location: "A-01".to_string(),
            weight_grams_per_base_unit: 50_000,
            coverage_milli_per_unit: 0,
            allow_cut_to_length: false,
            cutting_fee_per_cut_satang: 0,
            require_serial_or_lot: false,
            default_warranty_days: 0,
            min_margin_bps: 500,
            block_below_cost: true,
            updated_at: None,
        })
        .expect("upsert spec");

    engine
        .upsert_variant_uom_pack(UpsertVariantUomPackInput {
            id: Some("PACK-CEM-10".to_string()),
            variant_id: "VAR-CONST-CEM".to_string(),
            uom_name: "Pallet-10".to_string(),
            conversion_factor_milli: 10_000,
            barcode: Some("8859001000099".to_string()),
            retail_price_satang: 150_000,
            contractor_price_satang: Some(145_000),
            wholesale_price_satang: Some(140_000),
            can_purchase: Some(true),
            can_sell: Some(true),
            is_default_purchase: Some(false),
            is_default_sell: Some(false),
            sort_order: Some(1),
            active: Some(true),
        })
        .expect("upsert UOM pack");

    engine
        .upsert_variant_price_tier(UpsertVariantPriceTierInput {
            id: Some("TIER-CEM-CONT".to_string()),
            variant_id: "VAR-CONST-CEM".to_string(),
            uom_pack_id: None,
            price_tier: CustomerPriceTier::Contractor,
            min_qty_milli: 1_000,
            unit_price_satang: 14_500,
        })
        .expect("upsert price tier");

    // 2. Customer + Project
    let cust = engine
        .upsert_customer(UpsertCustomerInput {
            id: Some("CUST-B2B-01".to_string()),
            customer_code: Some("CON-001".to_string()),
            name: "Siam Civil Engineering Ltd.".to_string(),
            tax_id: Some("0105561009999".to_string()),
            branch_code: Some("00000".to_string()),
            phone: Some("02-999-8888".to_string()),
            contact_person: Some("Khun Somchai".to_string()),
            billing_address: Some("99 Rama IX Rd, Bangkok".to_string()),
            default_site_address: Some("Plot 12, Rama IX".to_string()),
            price_tier: Some(CustomerPriceTier::Contractor),
            credit_enabled: Some(true),
            credit_limit_satang: Some(5_000_000),
            payment_term_days: Some(30),
            notes: None,
            active: Some(true),
        })
        .expect("upsert customer");

    let proj = engine
        .upsert_customer_project(UpsertCustomerProjectInput {
            id: Some("PRJ-001".to_string()),
            customer_id: cust.id.clone(),
            project_code: Some("PRJ-RAMA9".to_string()),
            project_name: "Rama IX Foundation Site".to_string(),
            site_address: Some("Plot 12, Rama IX".to_string()),
            site_contact_name: Some("Eng. Somchai".to_string()),
            site_contact_phone: Some("081-234-5678".to_string()),
            project_budget_satang: Some(10_000_000),
            active: Some(true),
        })
        .expect("upsert project");

    // 3. Quotation (QT-)
    let qt = engine
        .upsert_quotation(UpsertQuotationInput {
            id: None,
            outlet_id: Some("OUTLET-HQ".to_string()),
            customer_id: Some(cust.id.clone()),
            project_id: Some(proj.id.clone()),
            customer_name_override: None,
            requested_price_tier: Some(CustomerPriceTier::Contractor),
            tax_mode: Some(TaxMode::Exclusive),
            discount_satang: Some(0),
            delivery_fee_satang: Some(0),
            delivery_fee_taxable: Some(false),
            site_address: Some("Plot 12, Rama IX".to_string()),
            valid_days: Some(15),
            valid_until_iso: None,
            status: Some(QuotationStatus::Sent),
            notes: Some("Phase 1 cement and rebar".to_string()),
            created_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            allow_cashier_override: Some(false),
            items: vec![
                QuotationItemInput {
                    variant_id: "VAR-CONST-CEM".to_string(),
                    sold_qty_milli: 20_000,
                    uom_pack_id: None,
                    sold_uom_name: None,
                    sold_unit_price_satang: Some(14_500),
                    cut_instructions: None,
                    cutting_fee_satang: None,
                    notes: None,
                },
                QuotationItemInput {
                    variant_id: "VAR-CONST-STL".to_string(),
                    sold_qty_milli: 10_000,
                    uom_pack_id: None,
                    sold_uom_name: None,
                    sold_unit_price_satang: Some(19_500),
                    cut_instructions: None,
                    cutting_fee_satang: None,
                    notes: None,
                },
            ],
        })
        .expect("upsert quotation");
    assert!(qt.quote_number.starts_with("QT-"));

    // 4. Below-cost floor guard verification (cashier without manager authorization)
    let shift = engine.get_active_shift("OUTLET-HQ", "POS-TERM-01").unwrap().unwrap();
    let mut below_req = mk_checkout_req(
        "IDEM-B2B-BELOW",
        &shift.id,
        CheckoutPaymentMethod::Cash,
        vec![mk_checkout_line("VAR-CONST-CEM", 1_000, 5_000)],
    );
    below_req.cashier_id = "USR-CASHIER-01".to_string();
    below_req.cash_tendered_satang = Some(5_000);
    below_req.construction_meta = Some(CheckoutConstructionMetaInput {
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
        document_type: Some(ConstructionDocumentType::AbbReceipt),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::Immediate),
        immediate_paid_satang: None,
        due_date_iso: None,
        quotation_id: None,
        delivery_dispatch_mode: Some(DeliveryDispatchMode::FullNow),
        initial_delivery_lines: None,
        enqueue_yard_picking: Some(false),
    });
    let floor_err = engine
        .checkout_sales_order(below_req)
        .expect_err("below-cost sale must be blocked");
    assert!(
        floor_err.contains("HTTP 403")
            || floor_err.contains("floor")
            || floor_err.contains("margin")
            || floor_err.contains("ต้นทุน"),
        "unexpected floor error: {floor_err}"
    );

    // 5. B2B Checkout linked to Quotation: FullTaxInvoice + PartialNow + Deposit (100,000) + Credit AR (418,950)
    // Subtotal = 20*14_500 + 10*19_500 = 485_000 excl VAT -> VAT 7% = 33_950 -> Total = 518_950
    let mut b2b_req = mk_checkout_req(
        "IDEM-B2B-ORDER-01",
        &shift.id,
        CheckoutPaymentMethod::Cash,
        vec![
            mk_checkout_line("VAR-CONST-CEM", 20_000, 14_500),
            mk_checkout_line("VAR-CONST-STL", 10_000, 19_500),
        ],
    );
    b2b_req.tax_mode = TaxMode::Exclusive;
    b2b_req.cash_tendered_satang = Some(100_000);
    b2b_req.authorized_by_manager_id = Some("USR-OWNER-01".to_string());
    b2b_req.construction_meta = Some(CheckoutConstructionMetaInput {
        customer_id: Some(cust.id.clone()),
        project_id: Some(proj.id.clone()),
        customer_name_override: None,
        customer_tax_id_override: None,
        customer_branch_code_override: None,
        customer_address_override: None,
        requested_price_tier: Some(CustomerPriceTier::Contractor),
        delivery_fee_satang: Some(0),
        delivery_fee_taxable: Some(false),
        site_address: Some("Plot 12, Rama IX".to_string()),
        truck_driver_note: Some("First truck partial".to_string()),
        document_type: Some(ConstructionDocumentType::FullTaxInvoice),
        payment_terms_mode: Some(ConstructionPaymentTermsMode::Deposit),
        immediate_paid_satang: Some(100_000),
        due_date_iso: None,
        quotation_id: Some(qt.id.clone()),
        delivery_dispatch_mode: Some(DeliveryDispatchMode::PartialNow),
        initial_delivery_lines: Some(vec![InitialDeliveryLineInput {
            line_index: 0,
            delivered_sold_qty_milli: 10_000,
        }]),
        enqueue_yard_picking: Some(true),
    });

    let b2b_res = engine.checkout_sales_order(b2b_req).expect("B2B checkout");
    assert_eq!(b2b_res.total_satang, 518_950);
    let cmeta = b2b_res
        .construction_meta
        .as_ref()
        .expect("construction meta summary");
    let ar_inv_id = cmeta.ar_invoice_id.clone().expect("ar_invoice_id created");
    assert_eq!(cmeta.ar_balance_satang, Some(418_950));
    assert!(b2b_res.initial_delivery_order_id.is_some());

    // 6. Second Partial Delivery (DN-) for remaining 10 cement + 10 steel + mark DELIVERED
    let soi_cem = b2b_res
        .lines
        .iter()
        .find(|l| l.variant_id == "VAR-CONST-CEM")
        .unwrap()
        .sales_order_item_id
        .clone();
    let soi_stl = b2b_res
        .lines
        .iter()
        .find(|l| l.variant_id == "VAR-CONST-STL")
        .unwrap()
        .sales_order_item_id
        .clone();

    let dn2 = engine
        .create_partial_delivery(CreatePartialDeliveryInput {
            sales_order_id: b2b_res.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            idempotency_key: Some("DN-IDEM-02".to_string()),
            site_address: Some("Plot 12, Rama IX".to_string()),
            driver_or_plate: Some("70-1234 BKK".to_string()),
            receiver_name: Some("Foreman Lek".to_string()),
            status: Some(DeliveryOrderStatus::Dispatched),
            enqueue_yard_picking: Some(true),
            notes: Some("Second truck".to_string()),
            created_by_user_id: "USR-OWNER-01".to_string(),
            items: vec![
                CreatePartialDeliveryLineInput {
                    sales_order_item_id: soi_cem.clone(),
                    delivered_sold_qty_milli: 10_000,
                },
                CreatePartialDeliveryLineInput {
                    sales_order_item_id: soi_stl.clone(),
                    delivered_sold_qty_milli: 10_000,
                },
            ],
        })
        .expect("create second DN");
    assert!(dn2.delivery_number.starts_with("DN-"));

    let dn2_done = engine
        .update_delivery_order_status(UpdateDeliveryOrderStatusInput {
            delivery_order_id: dn2.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            allow_cancel: Some(false),
            status: DeliveryOrderStatus::Delivered,
            receiver_name: Some("Site Supervisor".to_string()),
        })
        .expect("deliver DN-2");
    assert_eq!(dn2_done.status, DeliveryOrderStatus::Delivered);

    // 7. Billing Statement (BL-)
    let stmt_res = engine
        .create_ar_billing_statement(CreateArBillingStatementInput {
            outlet_id: Some("OUTLET-HQ".to_string()),
            customer_id: cust.id.clone(),
            project_id: Some(proj.id.clone()),
            due_date_iso: None,
            ar_invoice_ids: vec![ar_inv_id.clone()],
            notes: Some("Monthly statement".to_string()),
            created_by_user_id: "USR-OWNER-01".to_string(),
        })
        .expect("create BL statement");
    assert!(stmt_res.statement_number.starts_with("BL-"));

    // 8. Multi-leg AR payment (Cash 200,000 + WHT 14,550 + Settlement Discount 4,400 = 218,950) & Reversal (AR-REV-)
    let ar_pay = engine
        .record_ar_payment(RecordArPaymentInput {
            idempotency_key: Some("AR-PAY-01".to_string()),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            customer_id: cust.id.clone(),
            received_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: Some("USR-OWNER-01".to_string()),
            wht_deducted_satang: Some(14_550),
            wht_certificate_ref: Some("WHT-69-001".to_string()),
            settlement_discount_satang: Some(4_400),
            notes: Some("First AR installment".to_string()),
            legs: vec![ArPaymentLegInput {
                payment_method: ArPaymentMethod::Cash,
                amount_satang: 200_000,
                slip_trans_ref_raw: None,
            }],
            allocations: vec![ArPaymentAllocationInput {
                ar_invoice_id: ar_inv_id.clone(),
                allocated_satang: 200_000,
                wht_share_satang: Some(14_550),
                discount_share_satang: Some(4_400),
            }],
        })
        .expect("record AR payment");
    assert!(ar_pay.ar_receipt_number.starts_with("AR-RCP-"));

    let inv_after_pay = engine
        .list_ar_invoices("OUTLET-HQ", Some(&cust.id), None, false, false)
        .unwrap()
        .into_iter()
        .find(|i| i.id == ar_inv_id)
        .unwrap();
    assert_eq!(inv_after_pay.balance_satang, 200_000);

    let rev_pay = engine
        .reverse_ar_payment(ReverseArPaymentInput {
            ar_payment_id: ar_pay.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            reason: "Entered wrong WHT cert".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
        })
        .expect("reverse AR payment");
    assert!(rev_pay.ar_receipt_number.starts_with("AR-REV-"));

    // 9. Partial Sales Return / Credit Note (CN-, RESELLABLE) & Credit Note Reversal (CN-REV-)
    let cn = engine
        .create_partial_sales_return(CreatePartialSalesReturnInput {
            idempotency_key: Some("CN-IDEM-01".to_string()),
            sales_order_id: b2b_res.sales_order_id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id.clone()),
            refund_method: SalesReturnRefundMethod::ArCreditOffset,
            restocking_fee_satang: Some(0),
            reason: "2 leftover bags returned intact".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
            items: vec![SalesReturnItemInput {
                sales_order_item_id: soi_cem,
                returned_sold_qty_milli: 2_000,
                return_condition: Some(ReturnItemCondition::Resellable),
            }],
        })
        .expect("create CN");
    assert!(cn.credit_note_number.starts_with("CN-"));

    let cn_rev = engine
        .reverse_sales_return(ReverseSalesReturnInput {
            sales_return_id: cn.id.clone(),
            outlet_id: Some("OUTLET-HQ".to_string()),
            terminal_id: Some("POS-TERM-01".to_string()),
            shift_id: Some(shift.id),
            reason: "Customer decided to keep the 2 bags".to_string(),
            performed_by_user_id: "USR-OWNER-01".to_string(),
            authorized_by_manager_id: "USR-OWNER-01".to_string(),
        })
        .expect("reverse CN");
    assert!(cn_rev.credit_note_number.starts_with("CN-REV-"));

    // 10. AR Aging Report & Conservation
    let aging = engine
        .generate_ar_aging_report("OUTLET-HQ", None)
        .expect("AR aging report");
    assert_eq!(aging.grand_total_balance_satang, 418_950);
    assert_eq!(aging.rows.len(), 1);

    assert!(engine.verify_ledger_conservation_invariant("OUTLET-HQ").unwrap().valid);
}

#[test]
fn test_16_shift_encrypted_usb_backup_ring_buffer_and_reopen() {
    let dir = TempDirGuard::new("t7_usb_ring");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, true, 123_400);

    let usb_dir = dir.path().join("usb_backup");
    fs::create_dir_all(&usb_dir).unwrap();

    // Seed orphan partial files from simulated UPS power cut
    fs::write(usb_dir.join("rube_backup_20260101_orphan.rube.db.part"), b"partial").unwrap();
    fs::write(usb_dir.join("rube_backup_20260101_orphan.rube.db.part-wal"), b"wal").unwrap();

    let mut last_backup_path = PathBuf::new();
    for shift_num in 1..=16 {
        let label = format!("SHIFT-{shift_num}");
        let res = engine
            .export_encrypted_usb_backup_with_ring_buffer(&usb_dir, &label)
            .expect("export usb backup");
        if shift_num == 1 {
            assert!(res.cleaned_orphaned_part_files_count >= 2);
        }
        last_backup_path = PathBuf::from(res.written_backup_path);
    }

    let mut remaining_names: Vec<String> = fs::read_dir(&usb_dir)
        .unwrap()
        .flatten()
        .filter_map(|e| e.file_name().into_string().ok())
        .collect();
    remaining_names.sort();

    assert_eq!(
        remaining_names.len(),
        14,
        "ring buffer must retain 14 shifts: {remaining_names:?}"
    );
    assert!(
        !remaining_names.iter().any(|n| n.ends_with("_SHIFT-1.rube.db")),
        "SHIFT-1 must be evicted"
    );
    assert!(
        !remaining_names.iter().any(|n| n.ends_with("_SHIFT-2.rube.db")),
        "SHIFT-2 must be evicted"
    );
    assert!(
        remaining_names.iter().any(|n| n.ends_with("_SHIFT-10.rube.db")),
        "SHIFT-10 must be retained by natural sort"
    );
    assert!(
        remaining_names.iter().any(|n| n.ends_with("_SHIFT-16.rube.db")),
        "SHIFT-16 must be retained"
    );

    // Ciphertext header check on backup + reopen via CoreEngine::open
    let hdr = fs::read(&last_backup_path).expect("read last backup");
    assert_ne!(&hdr[..16], b"SQLite format 3\0");

    let restored = CoreEngine::open(
        &last_backup_path,
        TEST_HEX_KEY_64,
        1,
        PoolMemoryProfile::UltraLowSpec2Gb,
        Arc::new(TestPlatformSealer),
    )
    .expect("reopen encrypted backup");
    assert!(restored.is_system_onboarded().unwrap());
    assert_eq!(
        restored.get_verified_business_profile_mode().unwrap(),
        BusinessProfile::Hybrid
    );
}

#[test]
fn test_cloud_outbox_sealed_token_idempotency_backoff_and_pruning() {
    let dir = TempDirGuard::new("t8_cloud_outbox");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, false, 100_000);

    // 1. Sealed token envelope hides secret at rest & roundtrips cleanly
    let secret = "rube_live_tok_super_secret_987654";
    engine
        .save_cloud_paired_terminal(SaveCloudPairedTerminalInput {
            linked_store_id: "STR-99".to_string(),
            linked_terminal_id: "TERM-99".to_string(),
            linked_owner_label: "Owner Cloud".to_string(),
            terminal_device_token: secret.to_string(),
            enable_cloud_sync: Some(true),
            actor_user_id: Some("USR-OWNER-01".to_string()),
        })
        .expect("pair cloud terminal");

    assert!(engine.has_cloud_terminal_token().unwrap());
    let envelope_json = engine
        .get_raw_cloud_token_envelope_json()
        .unwrap()
        .expect("envelope present");
    assert!(
        !envelope_json.contains(secret),
        "plaintext secret MUST NOT appear in envelope JSON"
    );
    assert!(envelope_json.contains("test-mock-sealer"));

    let unsealed = engine
        .get_unsealed_cloud_terminal_token()
        .unwrap()
        .expect("unsealed token");
    assert_eq!(unsealed.as_str(), secret);

    // 2. Idempotent enqueue + backoff schedule + FAILED_PERMANENT at 100 attempts
    let e1 = engine
        .enqueue_cloud_event(EnqueueCloudEventInput {
            idempotency_key: "EVT-DUP-1".to_string(),
            event_type: CloudOutboxEventType::DailySummarySnapshot,
            outlet_id: "OUTLET-HQ".to_string(),
            payload_json: "{\"total\":7000}".to_string(),
            now_iso: Some("2026-04-01T00:00:00.000Z".to_string()),
        })
        .expect("enqueue 1");
    assert!(e1.enqueued);

    let e_dup = engine
        .enqueue_cloud_event(EnqueueCloudEventInput {
            idempotency_key: "EVT-DUP-1".to_string(),
            event_type: CloudOutboxEventType::DailySummarySnapshot,
            outlet_id: "OUTLET-HQ".to_string(),
            payload_json: "{\"total\":7000}".to_string(),
            now_iso: Some("2026-04-01T00:00:05.000Z".to_string()),
        })
        .expect("enqueue duplicate");
    assert!(!e_dup.enqueued);
    assert_eq!(e_dup.record.id, e1.record.id);

    // Verify backoff schedule [5s, 15s, 60s, 300s] using fixed base_ms = 1_775_001_600_000 (2026-04-01T00:00:00Z)
    let base_ms: i64 = 1_775_001_600_000;
    engine
        .mark_cloud_batch_failed_with_backoff(&[e1.record.id.clone()], "timeout 1", Some(base_ms), false)
        .unwrap();
    // Before +5s -> excluded; at +5s -> included
    assert!(engine
        .list_cloud_pending_batch(10, Some("2026-04-01T00:00:04.000Z"))
        .unwrap()
        .is_empty());
    assert_eq!(
        engine
            .list_cloud_pending_batch(10, Some("2026-04-01T00:00:05.000Z"))
            .unwrap()
            .len(),
        1
    );

    // Push remaining attempts up to 100 -> FAILED_PERMANENT
    for attempt in 2..=100 {
        engine
            .mark_cloud_batch_failed_with_backoff(
                &[e1.record.id.clone()],
                &format!("err {attempt}"),
                Some(base_ms + attempt * 1_000),
                false,
            )
            .unwrap();
    }
    let stats_after_fail = engine.get_cloud_outbox_stats().unwrap();
    assert_eq!(stats_after_fail.failed, 1);
    let failed_rec = engine
        .list_cloud_recent_outbox(10)
        .unwrap()
        .into_iter()
        .find(|r| r.id == e1.record.id)
        .unwrap();
    assert_eq!(failed_rec.status, CloudOutboxStatus::FailedPermanent);

    // 3. Deliver 515 events -> prunes oldest delivered rows keeping at most 500
    let mut del_ids = Vec::with_capacity(515);
    for i in 0..515 {
        let res = engine
            .enqueue_cloud_event(EnqueueCloudEventInput {
                idempotency_key: format!("EVT-PRUNE-{i:04}"),
                event_type: CloudOutboxEventType::ShiftClosed,
                outlet_id: "OUTLET-HQ".to_string(),
                payload_json: format!("{{\"i\":{i}}}"),
                now_iso: Some(format!("2026-04-01T01:{:02}:{:02}.000Z", i / 60, i % 60)),
            })
            .unwrap();
        del_ids.push(res.record.id);
    }
    engine
        .mark_cloud_delivered(&del_ids, Some("2026-04-01T02:00:00.000Z"))
        .expect("mark 515 delivered");

    let final_stats = engine.get_cloud_outbox_stats().unwrap();
    assert_eq!(final_stats.delivered, 500, "must retain max 500 delivered rows");
    assert_eq!(final_stats.failed, 1);

    engine
        .clear_cloud_paired_terminal(true, Some("USR-OWNER-01"))
        .expect("clear paired token");
    assert!(!engine.has_cloud_terminal_token().unwrap());
}

#[test]
fn test_staff_scanner_pairing_token_csv_draft_images_and_path_traversal() {
    let dir = TempDirGuard::new("t9_staff_scanner");
    let engine = open_test_engine(dir.path(), PoolMemoryProfile::Standard4GbPlus);
    onboard_store(&engine, BusinessProfile::Hybrid, CountryCode::Th, false, 100_000);

    // Seed local variant for Tier 1a lookup
    engine
        .upsert_category(UpsertCategoryInput {
            id: Some("CAT-STF".to_string()),
            name: "Scanner Category".to_string(),
            display_color: None,
            kitchen_station: None,
            sort_order: Some(1),
        })
        .unwrap();
    engine
        .upsert_catalog_variant(mk_variant_input(
            "VAR-STF-01",
            "Local Mineral Water",
            "STF-001",
            Some("8850001112223"),
            "CAT-STF",
            "Bottle",
            1_200,
            7_000_000,
            Some(10_000),
        ))
        .unwrap();

    // 1. Pairing code validation (8 chars, excluding 0/O/1/I) & token ConstantTimeEq + revoke
    let code1 = engine.get_staff_pairing_code().unwrap();
    let code2 = engine.rotate_staff_pairing_code().unwrap();
    for c in [&code1, &code2] {
        assert_eq!(c.len(), 8);
        assert!(c.chars().all(|ch| !matches!(ch, '0' | 'O' | '1' | 'I')));
    }

    let paired = engine
        .pair_staff_device(&code2, "Warehouse Phone 1")
        .expect("pair staff device");
    assert!(engine
        .verify_staff_device_token(&paired.device_token)
        .unwrap()
        .is_some());
    assert!(engine
        .verify_staff_device_token("stf_wrong_token_0000")
        .unwrap()
        .is_none());

    engine.revoke_staff_device(&paired.device.device_id).unwrap();
    assert!(engine
        .verify_staff_device_token(&paired.device_token)
        .unwrap()
        .is_none());

    let paired2 = engine
        .pair_staff_device(&code2, "Warehouse Phone 2")
        .expect("pair second device");

    // 2. CSV Master Catalog import & Tiers 1a / 2 / NotFound
    let csv = "barcode,item_name,unit_name,brand,category_hint\n8859998887776,CSV Coconut Water,Carton,CocoBrand,Beverage\n";
    let imported = engine.import_staff_master_catalog_csv(csv).unwrap();
    assert_eq!(imported.imported_count, 1);

    let hit_local = engine
        .lookup_staff_barcode_offline("8850001112223", "OUTLET-HQ")
        .unwrap();
    assert_eq!(hit_local.tier, BarcodeLookupTier::LocalStore);

    let hit_csv = engine
        .lookup_staff_barcode_offline("8859998887776", "OUTLET-HQ")
        .unwrap();
    assert_eq!(hit_csv.tier, BarcodeLookupTier::OfflineMaster);
    assert_eq!(
        hit_csv.suggestion.as_ref().unwrap().item_name,
        "CSV Coconut Water"
    );

    let hit_none = engine
        .lookup_staff_barcode_offline("9990009990009", "OUTLET-HQ")
        .unwrap();
    assert_eq!(hit_none.tier, BarcodeLookupTier::NotFound);

    // 3. Draft image magic-byte check, idempotent draft submission, approve file cleanup & traversal guard
    // Invalid MIME/magic bytes (JPEG header disguised as PNG) MUST fail HTTP 400
    let fake_png_b64 = "data:image/png;base64,/9j/4AAQSkZJRgABAQEASABIAAD/";
    let bad_img_err = engine
        .submit_staff_draft(
            &paired2.device,
            SubmitStaffDraftInput {
                outlet_id: Some("OUTLET-HQ".to_string()),
                mode: StaffProductDraftMode::Create,
                existing_variant_id: None,
                barcode: "8859998887776".to_string(),
                sku: Some("CSV-001".to_string()),
                item_name: "CSV Coconut Water".to_string(),
                category_id: "CAT-STF".to_string(),
                category_name: Some("Scanner Category".to_string()),
                unit_name: "Carton".to_string(),
                price_satang: 2_500,
                cost_micro_baht: 15_000_000,
                receive_qty_milli: 12_000,
                notes: None,
                image_data_url: Some(fake_png_b64.to_string()),
                matched_uom_pack: None,
                client_submission_key: Some("SUB-BAD-IMG".to_string()),
                lookup_source: Some(StaffDraftLookupSource::OfflineMaster),
                submitted_by_staff_name: Some("Staff A".to_string()),
            },
        )
        .expect_err("magic-byte mismatch must fail");
    assert!(bad_img_err.contains("HTTP 400"), "got: {bad_img_err}");

    // Valid PNG magic header (\x89PNG\r\n\x1a\n) + minimal length bytes base64-encoded
    let valid_png_data_url = "data:image/png;base64,iVBORw0KGgoAAAAN";
    let draft_input = SubmitStaffDraftInput {
        outlet_id: Some("OUTLET-HQ".to_string()),
        mode: StaffProductDraftMode::Create,
        existing_variant_id: None,
        barcode: "8859998887776".to_string(),
        sku: Some("CSV-001".to_string()),
        item_name: "CSV Coconut Water".to_string(),
        category_id: "CAT-STF".to_string(),
        category_name: Some("Scanner Category".to_string()),
        unit_name: "Carton".to_string(),
        price_satang: 2_500,
        cost_micro_baht: 15_000_000,
        receive_qty_milli: 12_000,
        notes: Some("Arrived on morning van".to_string()),
        image_data_url: Some(valid_png_data_url.to_string()),
        matched_uom_pack: None,
        client_submission_key: Some("SUB-OK-1".to_string()),
        lookup_source: Some(StaffDraftLookupSource::OfflineMaster),
        submitted_by_staff_name: Some("Staff A".to_string()),
    };
    let d1 = engine
        .submit_staff_draft(&paired2.device, draft_input.clone())
        .expect("submit valid PNG draft");
    let d_dup = engine
        .submit_staff_draft(&paired2.device, draft_input)
        .expect("idempotent duplicate submission");
    assert_eq!(d1.draft_id, d_dup.draft_id);

    let decoded = engine
        .read_staff_pending_draft_image(&d1.draft_id)
        .unwrap()
        .expect("pending draft image present");
    assert_eq!(decoded.mime, "image/png");
    assert_eq!(decoded.ext, "png");
    assert_eq!(
        &decoded.bytes[..8],
        &[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
    );

    let draft_images_dir = dir.path().join("draft-images");
    let png_files_before: Vec<_> = fs::read_dir(&draft_images_dir)
        .unwrap()
        .flatten()
        .collect();
    assert_eq!(png_files_before.len(), 1);

    engine
        .mark_staff_draft_approved(
            &d1.draft_id,
            "USR-OWNER-01",
            "VAR-NEW-CSV-01",
            None,
            None::<ApproveStaffDraftPatch>,
        )
        .expect("approve draft cleans temp image");
    assert!(engine
        .read_staff_pending_draft_image(&d1.draft_id)
        .unwrap()
        .is_none());
    let png_files_after: Vec<_> = fs::read_dir(&draft_images_dir)
        .unwrap()
        .flatten()
        .collect();
    assert!(
        png_files_after.is_empty(),
        "approved draft image file must be deleted"
    );

    // Path traversal guard checks
    for unsafe_name in ["../secret.png", "sub/file.png", "a\\b.png", "", "..", "."] {
        let err = resolve_safe_draft_image_path(&draft_images_dir, unsafe_name)
            .expect_err("unsafe path must fail");
        assert!(err.contains("HTTP 400"), "got: {err}");
    }
    let ok_path = resolve_safe_draft_image_path(&draft_images_dir, "draft_01.png").unwrap();
    assert_eq!(ok_path.parent(), Some(draft_images_dir.as_path()));
}
