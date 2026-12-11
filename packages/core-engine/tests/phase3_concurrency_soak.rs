//! Phase 3 High-Concurrency Chaos & Soak Stress Test (`phase3_concurrency_soak.rs`).
//!
//! Native Rust SQLCipher WAL Read/Write Split Pool soak test (4 concurrent readers + 1 serialized writer):
//! - 50 POS Checkouts (CASH & CARD mix)
//! - 10 Order Voids (Historical Cost Mirror `VOID_RETURN` + exact shift cash reversal)
//! - 10 Purchase Orders with Landed-Cost Apportionment (`FREIGHT` + `HANDLING`)
//! - 10 Pre-Built Production Prep Builds (`PRODUCTION_BUILD` on pre-cooked boba)
//! - Inter-Outlet Stock Transfers (`OUTLET-HQ` -> `OUTLET-BRANCH-2` dispatch & receive)
//! - Physical Stocktake (`execute_physical_inventory_count`)
//! - 120 Parallel Concurrent Reader Queries running across 4 OS threads alongside the writer workload
//!
//! Verifies:
//! - 0 `SQLITE_BUSY` or locking errors across all writers & 120 concurrent readers
//! - 100% Inventory Ledger Conservation across both outlets
//! - 100% Shift Cash Conservation (`openingCash + netCashSales == expectedCashSatang`, variance == 0 on blind drop)

use rube_core_engine::db::platform_sealer::{KeystoreError, PlatformSecretSealer};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::repositories::bom_kds::ExecuteProductionBuildInput;
use rube_core_engine::repositories::inventory_po_transfer::RegisterOutletInput;
use rube_core_engine::repositories::types::{
    ClosePosShiftBlindDropInput, CreatePurchaseOrderInput, DispatchTransferOrderInput,
    ExecuteInventoryCountInput, FirstRunOnboardingInput, InventoryCountItemInput, LandedCostType,
    PoItemInput, PoLandedCostInput, ReceiveTransferOrderInput, TransferItemInput,
    VoidSalesOrderInput,
};
use rube_core_engine::CoreEngine;
use rube_shared_contracts::currency::{CountryCode, LocaleCode};
use rube_shared_contracts::ipc_commands::{
    CheckoutOrderLineInput, CheckoutOrderRequest, CheckoutPaymentMethod, PosOrderType,
};
use rube_shared_contracts::{BusinessProfile, Satang, TaxMode};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};
use zeroize::Zeroizing;

const TEST_HEX_KEY_64: &str =
    "F0E1D2C3B4A5968778695A4B3C2D1E0F0123456789ABCDEF0123456789ABCDEF";
const SEAL_MAGIC: &[u8] = b"RUBE_SOAK_SEAL_V1:";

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
        let path = std::env::temp_dir().join(format!("rube_pos_soak_{prefix}_{pid}_{nanos}"));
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
struct SoakMockSealer;

impl PlatformSecretSealer for SoakMockSealer {
    fn provider_id(&self) -> &'static str {
        "soak-mock-sealer"
    }

    fn seal_bytes(&self, plaintext: &[u8]) -> Result<Vec<u8>, KeystoreError> {
        let mut out = Vec::with_capacity(SEAL_MAGIC.len() + plaintext.len());
        out.extend_from_slice(SEAL_MAGIC);
        for (i, &b) in plaintext.iter().enumerate() {
            out.push(b ^ (0x5Au8.wrapping_add((i as u8).wrapping_mul(7))));
        }
        Ok(out)
    }

    fn unseal_bytes(&self, sealed: &[u8]) -> Result<Zeroizing<Vec<u8>>, KeystoreError> {
        if !sealed.starts_with(SEAL_MAGIC) {
            return Err(KeystoreError::PlatformUnsealFailed("invalid magic".into()));
        }
        let payload = &sealed[SEAL_MAGIC.len()..];
        let mut out = Vec::with_capacity(payload.len());
        for (i, &b) in payload.iter().enumerate() {
            out.push(b ^ (0x5Au8.wrapping_add((i as u8).wrapping_mul(7))));
        }
        Ok(Zeroizing::new(out))
    }
}

#[test]
fn test_sqlcipher_high_concurrency_chaos_soak_zero_busy_and_100pct_conservation() {
    let dir = TempDirGuard::new("wal_pool");
    let engine = Arc::new(
        CoreEngine::open(
            dir.path().join("soak.rube.db"),
            TEST_HEX_KEY_64,
            4,
            PoolMemoryProfile::UltraLowSpec2Gb,
            Arc::new(SoakMockSealer),
        )
        .expect("open SQLCipher pool with 4 WAL readers"),
    );

    let opening_cash: Satang = 200_000; // 2,000.00 THB
    let onboard = engine
        .initialize_first_run_onboarding(FirstRunOnboardingInput {
            business_profile: BusinessProfile::Hybrid,
            country_code: Some(CountryCode::Th),
            ui_locale: Some(LocaleCode::Th),
            receipt_locale: Some(LocaleCode::Th),
            vat_rate_bps: None,
            default_tax_mode: Some(TaxMode::Inclusive),
            cash_rounding_step_major: None,
            scale_price_embedded_multiplier: None,
            store_name: "RUBE Soak Flagship".into(),
            store_address: Some("100 Soak Road".into()),
            tax_id: "0105566001234".into(),
            branch_code: "00000".into(),
            rd_pos_reg_no: "RD-SOAK-001".into(),
            prompt_pay_id: "0812345678".into(),
            lao_qr_static_template: None,
            lao_qr_verification_policy: None,
            fx_rates: None,
            owner_display_name: "Owner Soak".into(),
            owner_username: Some("owner_soak".into()),
            owner_pin: "999999".into(),
            load_demo_sample_catalog: true,
            opening_cash_satang: opening_cash,
        })
        .expect("onboard HYBRID demo store");

    let outlet_hq = onboard.outlet_id.clone();
    let terminal_id = onboard.terminal_id.clone();
    let owner_id = onboard.owner_user_id.clone();
    let shift_id = onboard.shift_id.clone();

    // Register a second outlet for inter-outlet stock transfers
    engine
        .register_outlet(RegisterOutletInput {
            id: "OUTLET-BRANCH-2".into(),
            code: "BR02".into(),
            name: "Branch 2 Soak".into(),
            is_warehouse: Some(false),
        })
        .expect("register OUTLET-BRANCH-2");

    // Discover demo catalog IDs for PO, Prep Build, Transfer, Stocktake & Checkout
    let catalog = engine
        .list_catalog_variants_detailed(&outlet_hq)
        .expect("list catalog");
    let retail_water = catalog
        .iter()
        .find(|v| !v.base.is_composite && v.base.price_satang > 0)
        .expect("find retail simple item")
        .clone();
    let prep_item = catalog
        .iter()
        .find(|v| v.base.use_production)
        .expect("find use_production prep item")
        .clone();
    let raw_material = catalog
        .iter()
        .find(|v| !v.base.is_composite && v.base.id != retail_water.base.id)
        .expect("find raw material item")
        .clone();
    let suppliers = engine.list_suppliers().expect("list suppliers");
    let supplier_id = suppliers[0].id.clone();

    // Launch 4 concurrent reader threads executing 120 parallel read queries (30 reads × 4 threads)
    let stop_readers = Arc::new(AtomicBool::new(false));
    let reads_completed = Arc::new(AtomicUsize::new(0));
    let busy_errors = Arc::new(AtomicUsize::new(0));

    let mut expected_cash_delta: Satang = 0;
    let mut completed_sales_ids: Vec<(String, CheckoutPaymentMethod, Satang)> = Vec::new();

    thread::scope(|scope| {
        let mut reader_handles = Vec::new();
        for tid in 0..4usize {
            let eng = Arc::clone(&engine);
            let hq = outlet_hq.clone();
            let sh = shift_id.clone();
            let done_cnt = Arc::clone(&reads_completed);
            let busy_cnt = Arc::clone(&busy_errors);
            let stop_flag = Arc::clone(&stop_readers);
            reader_handles.push(scope.spawn(move || {
                let mut local_reads = 0usize;
                while local_reads < 30 || !stop_flag.load(Ordering::Acquire) {
                    let res: Result<(), String> = match (tid + local_reads) % 4 {
                        0 => eng.list_catalog_variants_detailed(&hq).map(|_| ()),
                        1 => eng.list_inventory_transactions(&hq, 50, None).map(|_| ()),
                        2 => eng.verify_ledger_conservation_invariant(&hq).map(|_| ()),
                        _ => eng.generate_shift_z_report(&sh).map(|_| ()),
                    };
                    if let Err(err) = res {
                        if err.to_ascii_lowercase().contains("busy")
                            || err.to_ascii_lowercase().contains("locked")
                        {
                            busy_cnt.fetch_add(1, Ordering::Relaxed);
                        }
                        panic!("Reader thread {tid} failed on read #{local_reads}: {err}");
                    }
                    local_reads += 1;
                    done_cnt.fetch_add(1, Ordering::Relaxed);
                    if local_reads >= 30 && stop_flag.load(Ordering::Acquire) {
                        break;
                    }
                    // Yield briefly so reads interleave across the full write workload
                    thread::yield_now();
                }
            }));
        }

        // 1. 10 Purchase Orders with Landed-Cost Apportionment
        for i in 0..10i64 {
            let po = engine
                .receive_purchase_order_with_landed_costs(CreatePurchaseOrderInput {
                    po_number: format!("PO-SOAK-{i:03}"),
                    outlet_id: outlet_hq.clone(),
                    supplier_id: supplier_id.clone(),
                    created_by_user_id: owner_id.clone(),
                    items: vec![
                        PoItemInput {
                            variant_id: retail_water.base.id.clone(),
                            ordered_qty_milli: 20_000,
                            received_qty_milli: 20_000,
                            base_unit_cost_micro_baht: 8_000_000 + (i * 100_000),
                            uom_pack_id: None,
                        },
                        PoItemInput {
                            variant_id: raw_material.base.id.clone(),
                            ordered_qty_milli: 50_000,
                            received_qty_milli: 50_000,
                            base_unit_cost_micro_baht: 120_000,
                            uom_pack_id: None,
                        },
                    ],
                    landed_costs: vec![
                        PoLandedCostInput {
                            cost_type: LandedCostType::Freight,
                            description: "Soak Freight".into(),
                            amount_satang: 15_000,
                        },
                        PoLandedCostInput {
                            cost_type: LandedCostType::Handling,
                            description: "Soak Handling".into(),
                            amount_satang: 5_000,
                        },
                    ],
                })
                .expect("PO receive during soak");
            assert_eq!(po.lines.len(), 2);
        }

        // 2. 10 Production Prep Builds (`PRODUCTION_BUILD`)
        for _ in 0..10 {
            let build = engine
                .execute_production_build_batch(ExecuteProductionBuildInput {
                    outlet_id: Some(outlet_hq.clone()),
                    composite_variant_id: prep_item.base.id.clone(),
                    built_qty_milli: 1_000,
                    performed_by_user_id: owner_id.clone(),
                    batch_reference: None,
                })
                .expect("production build during soak");
            assert_eq!(build.built_qty_milli, 1_000);
        }

        // 3. 50 POS Checkouts (alternating CASH and CARD)
        for i in 0..50i64 {
            let method = if i % 2 == 0 {
                CheckoutPaymentMethod::Cash
            } else {
                CheckoutPaymentMethod::Card
            };
            let line_price = retail_water.base.price_satang;
            let res = engine
                .checkout_sales_order(CheckoutOrderRequest {
                    idempotency_key: format!("IDEMP-SOAK-CO-{i:03}"),
                    outlet_id: outlet_hq.clone(),
                    terminal_id: terminal_id.clone(),
                    shift_id: shift_id.clone(),
                    cashier_id: owner_id.clone(),
                    order_type: PosOrderType::Retail,
                    table_or_queue_no: None,
                    tax_mode: TaxMode::Inclusive,
                    discount_satang: 0,
                    payment_method: method,
                    cash_tendered_satang: if method == CheckoutPaymentMethod::Cash {
                        Some(line_price + 5_000)
                    } else {
                        None
                    },
                    foreign_tender_currency: None,
                    foreign_tender_amount_satang: None,
                    slip_trans_ref_raw: None,
                    slip_sender_bank_code: None,
                    split_payments: None,
                    skip_kds_enqueue: Some(true),
                    held_bill_id: None,
                    expected_held_bill_version: None,
                    held_bill_claim_token: None,
                    enforce_catalog_pricing: Some(true),
                    enforce_cashier_discount_policy: Some(false),
                    authorized_by_manager_id: None,
                    construction_meta: None,
                    lines: vec![CheckoutOrderLineInput {
                        variant_id: retail_water.base.id.clone(),
                        quantity_milli: 1_000,
                        unit_price_satang: line_price,
                        override_line_total_satang: None,
                        selected_modifier_ids: Vec::new(),
                        skip_kds: Some(true),
                        notes: None,
                        uom_pack_id: None,
                        sold_qty_milli: None,
                        sold_unit_price_satang: None,
                        cut_instructions: None,
                        cutting_fee_satang: None,
                        serial_or_lot_tag: None,
                        warranty_until_iso: None,
                        tint_formula_code: None,
                    }],
                })
                .expect("checkout during soak");
            if method == CheckoutPaymentMethod::Cash {
                expected_cash_delta += res.total_satang;
            }
            completed_sales_ids.push((res.sales_order_id, method, res.total_satang));
        }

        // 4. 10 Voids (5 CASH + 5 CARD) -> Historical Cost Mirror + exact cash reversal
        for idx in 0..10usize {
            let (ref so_id, method, total) = completed_sales_ids[idx];
            let voided = engine
                .void_sales_order(VoidSalesOrderInput {
                    sales_order_id: so_id.clone(),
                    voided_by_user_id: owner_id.clone(),
                    void_reason: format!("Soak void #{idx}"),
                })
                .expect("void order during soak");
            assert_eq!(voided.refunded_total_satang, total);
            if method == CheckoutPaymentMethod::Cash {
                expected_cash_delta -= total;
            }
        }

        // 5. Inter-Outlet Stock Transfers (2 cycles HQ -> BR02)
        for t in 0..2i64 {
            let disp = engine
                .dispatch_transfer_order(DispatchTransferOrderInput {
                    transfer_number: format!("TRF-SOAK-{t:03}"),
                    source_outlet_id: outlet_hq.clone(),
                    destination_outlet_id: "OUTLET-BRANCH-2".into(),
                    performed_by_user_id: owner_id.clone(),
                    items: vec![TransferItemInput {
                        variant_id: retail_water.base.id.clone(),
                        quantity_milli: 5_000,
                    }],
                })
                .expect("dispatch transfer during soak");
            let recv = engine
                .receive_transfer_order(ReceiveTransferOrderInput {
                    transfer_order_id: disp.transfer_order_id,
                    received_by_user_id: owner_id.clone(),
                })
                .expect("receive transfer during soak");
            assert_eq!(recv.status, "COMPLETED");
        }

        // 6. Physical Stocktake (`RE_COUNT`)
        let current_hq_variants = engine
            .list_catalog_variants_detailed(&outlet_hq)
            .expect("list HQ stock before stocktake");
        let cur_water = current_hq_variants
            .iter()
            .find(|v| v.base.id == retail_water.base.id)
            .expect("find retail_water");
        let cnt = engine
            .execute_physical_inventory_count(ExecuteInventoryCountInput {
                count_number: "CNT-SOAK-001".into(),
                outlet_id: outlet_hq.clone(),
                created_by_user_id: owner_id.clone(),
                items: vec![InventoryCountItemInput {
                    variant_id: retail_water.base.id.clone(),
                    counted_stock_milli: cur_water.base.in_stock_milli - 2_000,
                }],
            })
            .expect("physical inventory count during soak");
        assert_eq!(cnt.lines.len(), 1);
        assert_eq!(cnt.lines[0].variance_milli, -2_000);

        stop_readers.store(true, Ordering::Release);
        for h in reader_handles {
            h.join().expect("reader thread joined cleanly");
        }
    });

    assert_eq!(
        busy_errors.load(Ordering::Relaxed),
        0,
        "Expected ZERO SQLITE_BUSY errors across concurrent WAL pool soak"
    );
    assert!(
        reads_completed.load(Ordering::Relaxed) >= 120,
        "Expected >= 120 parallel concurrent reads, got {}",
        reads_completed.load(Ordering::Relaxed)
    );

    // 7. 100% Inventory Ledger Conservation across BOTH outlets
    let inv_hq = engine
        .verify_ledger_conservation_invariant(&outlet_hq)
        .expect("verify HQ ledger conservation");
    assert!(
        inv_hq.valid,
        "HQ ledger conservation violated after soak: {:?}",
        inv_hq.mismatches
    );
    let inv_br2 = engine
        .verify_ledger_conservation_invariant("OUTLET-BRANCH-2")
        .expect("verify BR02 ledger conservation");
    assert!(
        inv_br2.valid,
        "BR02 ledger conservation violated after soak: {:?}",
        inv_br2.mismatches
    );

    // 8. 100% Shift Cash Conservation (openingCash + 25 CASH sales - 5 CASH voids == expectedCash)
    let expected_drawer_cash = opening_cash + expected_cash_delta;
    let z = engine
        .generate_shift_z_report(&shift_id)
        .expect("generate Z-report after soak");
    assert_eq!(z.completed_orders_count, 40);
    assert_eq!(z.voided_orders_count, 10);
    assert_eq!(z.expected_cash_satang, expected_drawer_cash);

    let closed = engine
        .close_pos_shift_blind_drop(ClosePosShiftBlindDropInput {
            shift_id: shift_id.clone(),
            counted_cash_satang: expected_drawer_cash,
            closed_by_user_id: owner_id,
            expected_outlet_id: Some(outlet_hq),
            expected_terminal_id: Some(terminal_id),
            notes: Some("Soak close exact cash match".into()),
            counted_foreign_thb_satang: None,
            counted_foreign_usd_satang: None,
            counted_cash_is_native_only: None,
        })
        .expect("blind drop close");
    assert_eq!(closed.cash_variance_satang, Some(0));
}
