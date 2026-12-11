//! Sprint 2 HTTP RBAC, True Blind Drop, HMAC Session Secret, Slip Reuse & Cross-Profile
//! Isolation Integration Tests (`sprint2_http_rbac_isolation.rs`).

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use rube_app_server::media_usb_reports::{read_store_config_json, write_store_config_json};
use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore, build_core_pos_router, AppServerOptions, AppState,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tower::ServiceExt;

static HTTP_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

fn unique_dir(label: &str) -> PathBuf {
    let n = HTTP_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("rube_s2_http_{label}_{pid}_{n}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn create_app(label: &str) -> (PathBuf, PathBuf, Arc<AppState>, axum::Router) {
    let root = unique_dir(label);
    let db_path = root.join("rube_s2.db");
    let keystore_path = root.join("keystore.manifest.json");
    let (engine, _) = bootstrap_sqlcipher_engine_with_keystore(
        &db_path,
        &keystore_path,
        2,
        PoolMemoryProfile::UltraLowSpec2Gb,
    )
    .expect("bootstrap SQLCipher");
    let mut opts = AppServerOptions::for_state_dir(root.clone());
    opts.default_usb_backup_dir = root.join("usb_backups");
    opts.keystore_manifest_path = keystore_path;
    opts.require_first_run_wizard = false;
    opts.enforce_api_session_auth = true;
    opts.required_ipc_nonce = None;
    opts.allow_local_cloud_loopback = true;
    opts.enable_os_ups_polling = false;
    let state = AppState::new(engine, opts);
    let router = build_core_pos_router(Arc::clone(&state));
    (root, db_path, state, router)
}

async fn send_json(
    router: &axum::Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut builder = Request::builder()
        .method(method)
        .uri(uri)
        .header("host", "127.0.0.1:4173")
        .header("content-type", "application/json");
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let req_body = match body {
        Some(v) => Body::from(serde_json::to_vec(&v).unwrap()),
        None => Body::empty(),
    };
    let resp = router
        .clone()
        .oneshot(builder.body(req_body).unwrap())
        .await
        .expect("router oneshot");
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let parsed: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| json!({}));
    (status, parsed)
}

async fn pin_login(router: &axum::Router, pin: &str) -> String {
    let (st, res) = send_json(
        router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": pin })),
        &[],
    )
    .await;
    assert_eq!(st, StatusCode::OK, "pin login failed for {pin}: {res}");
    format!("Bearer {}", res["sessionToken"].as_str().unwrap())
}

fn build_valid_thai_bot_slip_qr(bank_code: &str, trans_ref: &str) -> String {
    let body = format!("00060000010103{bank_code}02{:02}{trans_ref}", trans_ref.len());
    format!("00{:02}{body}", body.len())
}

#[tokio::test]
async fn test_c4_true_blind_drop_cogs_bom_preview_and_abb_rbac_for_cashier_vs_owner() {
    let (root, _db, _state, router) = create_app("c4_rbac");

    // Trigger default seeding via unauthenticated health/bootstrap or pin-login
    let owner_auth = pin_login(&router, "999999").await;
    let cashier_auth = pin_login(&router, "111111").await;

    // 1. Cashier performs a CASH checkout (6_500 satang on VAR-CAFE-MILKTEA)
    let (st_co, co_json) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "cashTenderedSatang": 10000,
            "taxMode": "INCLUSIVE",
            "discountSatang": 0,
            "lines": [{
                "variantId": "VAR-CAFE-MILKTEA",
                "quantityMilli": 1000,
                "unitPriceSatang": 6500,
                "selectedModifierIds": []
            }]
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_co, StatusCode::OK, "cashier checkout failed: {co_json}");

    // C4.2: Checkout response MUST redact COGS & MAC for CASHIER
    assert!(
        co_json["order"]["totalCogsMicroBaht"].is_null(),
        "totalCogsMicroBaht leaked to CASHIER: {}",
        co_json["order"]
    );
    for line in co_json["order"]["lines"].as_array().unwrap() {
        assert!(line["lineCogsMicroBaht"].is_null(), "lineCogsMicroBaht leaked: {line}");
    }
    for ded in co_json["order"]["stockDeductions"].as_array().unwrap() {
        assert!(ded["unitCostMicroBaht"].is_null(), "unitCostMicroBaht leaked: {ded}");
        assert!(ded["lineCogsMicroBaht"].is_null(), "deduction lineCogsMicroBaht leaked: {ded}");
    }
    let shift_id = co_json["order"]["shiftId"].as_str().unwrap().to_string();

    // 2. Cashier records a CASH_DROP movement (50_000 satang) -> expectedCashAfterSatang MUST be null
    let (st_mv_post, mv_post) = send_json(
        &router,
        Method::POST,
        "/api/shift/cash-movement",
        Some(json!({
            "shiftId": shift_id,
            "movementType": "CASH_DROP",
            "amountSatang": 50000,
            "reason": "Safe drop",
            "performedByUserId": "USR-CASHIER-01"
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_mv_post, StatusCode::OK, "cash movement failed: {mv_post}");
    assert!(
        mv_post["movement"]["expectedCashAfterSatang"].is_null(),
        "POST /api/shift/cash-movement leaked expectedCashAfterSatang to CASHIER: {mv_post}"
    );

    // 3. GET /api/shift/cash-movements -> CASHIER sees null, OWNER sees chronological running balance!
    let (st_mv_c, mv_c) = send_json(
        &router,
        Method::GET,
        &format!("/api/shift/cash-movements?shiftId={shift_id}"),
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_mv_c, StatusCode::OK);
    for m in mv_c["movements"].as_array().unwrap() {
        assert!(
            m["expectedCashAfterSatang"].is_null(),
            "GET /api/shift/cash-movements leaked expectedCashAfterSatang to CASHIER: {m}"
        );
    }

    let (st_mv_o, mv_o) = send_json(
        &router,
        Method::GET,
        &format!("/api/shift/cash-movements?shiftId={shift_id}"),
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_mv_o, StatusCode::OK);
    let drop_row = mv_o["movements"]
        .as_array()
        .unwrap()
        .iter()
        .find(|m| m["movementType"] == "CASH_DROP")
        .expect("CASH_DROP movement");
    // Opening 100_000 + Cash Sale 6_500 - Cash Drop 50_000 = 56_500
    assert_eq!(drop_row["expectedCashAfterSatang"].as_i64(), Some(56_500));

    // 4. GET /api/bootstrap -> CASHIER sees redacted drawerMovements, activeShift & open zReport
    let (st_boot, boot) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap?outletId=OUTLET-HQ",
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_boot, StatusCode::OK);
    assert!(boot["activeShift"]["expectedCashSatang"].is_null());
    for m in boot["drawerMovements"].as_array().unwrap() {
        assert!(m["expectedCashAfterSatang"].is_null(), "bootstrap leaked drawer movement: {m}");
    }
    assert!(boot["abbReport"].is_null());

    // 5. GET /api/reports -> CASHIER gets redacted OPEN zReport (all cash fields + fxCashSummary) AND abbReport == null
    let (st_rep_c, rep_c) = send_json(
        &router,
        Method::GET,
        "/api/reports?outletId=OUTLET-HQ",
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_rep_c, StatusCode::OK);
    assert!(rep_c["abbReport"].is_null(), "GET /api/reports leaked abbReport to CASHIER");
    assert!(rep_c["valuationReport"].is_null());
    assert!(rep_c["marginReport"].is_null());
    let zc = &rep_c["zReport"];
    assert_eq!(zc["expectedCashRedacted"], json!(true));
    for field in [
        "expectedCashSatang",
        "expectedDrawerCashFormatted",
        "openingCashSatang",
        "openingCashFormatted",
        "cashSalesSatang",
        "cashSalesFormatted",
        "paidInSatang",
        "paidInFormatted",
        "paidOutSatang",
        "paidOutFormatted",
        "cashDropSatang",
        "cashDropFormatted",
        "arCollectedCashSatang",
        "creditNoteCashRefundSatang",
        "fxCashSummary",
        "fxCashSummaryFormatted",
    ] {
        assert!(
            zc[field].is_null(),
            "OPEN Z-report field '{field}' leaked to CASHIER: {zc}"
        );
    }

    // OWNER gets full abbReport + zReport
    let (st_rep_o, rep_o) = send_json(
        &router,
        Method::GET,
        "/api/reports?outletId=OUTLET-HQ",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_rep_o, StatusCode::OK);
    assert!(rep_o["abbReport"].is_object());
    assert!(rep_o["zReport"]["expectedCashSatang"].as_i64().is_some());

    // 6. POST /api/warehouse/bom-preview -> CASHIER blocked with HTTP 403, OWNER allowed (HTTP 200)
    let (st_bom_c, _) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/bom-preview",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-CAFE-MILKTEA",
            "quantityMilli": 1000,
            "selectedModifierIds": []
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_bom_c, StatusCode::FORBIDDEN);

    let (st_bom_o, bom_o) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/bom-preview",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-CAFE-MILKTEA",
            "quantityMilli": 1000,
            "selectedModifierIds": []
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_bom_o, StatusCode::OK, "owner bom-preview failed: {bom_o}");

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_h4_protected_store_config_and_session_secret_hmac_signing() {
    let (root, _db, state, router) = create_app("h4_hmac");
    let _owner_auth = pin_login(&router, "999999").await;

    // 1. `write_store_config_json(..., true, ...)` MUST write a non-null verified HMAC signature
    write_store_config_json(&state.engine, "test_protected_s2", "{\"ok\":true}", true, "USR-OWNER-01")
        .expect("write protected config");
    let sig_opt: Option<String> = state
        .engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT hmac_signature_hex FROM store_config WHERE key = 'test_protected_s2'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert!(
        sig_opt.as_deref().map(|s| s.len() == 64).unwrap_or(false),
        "Protected config must have 64-char HMAC-SHA256 hex signature"
    );
    assert_eq!(
        read_store_config_json(&state.engine, "test_protected_s2").as_deref(),
        Some("{\"ok\":true}")
    );

    // 2. Tampering the value in SQLite causes `read_store_config_json` to reject it (None)
    state
        .engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "UPDATE store_config SET value = '{\"ok\":false}' WHERE key = 'test_protected_s2'",
                [],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    assert_eq!(read_store_config_json(&state.engine, "test_protected_s2"), None);

    // 3. `api_session_hmac_secret` is persisted with HMAC signature; tampering forces secret rotation
    state.ensure_session_hmac_secret_persisted();
    let sess_sig: Option<String> = state
        .engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT hmac_signature_hex FROM store_config WHERE key = 'api_session_hmac_secret'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert!(
        sess_sig.as_deref().map(|s| s.len() == 64).unwrap_or(false),
        "api_session_hmac_secret must have HMAC signature"
    );

    let attacker_secret = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
    state
        .engine
        .pool()
        .execute_write_immediate(|db| {
            db.execute(
                "UPDATE store_config SET value = ?1 WHERE key = 'api_session_hmac_secret'",
                rusqlite::params![attacker_secret],
            )
            .map_err(|e| e.to_string())?;
            Ok(())
        })
        .unwrap();
    // Clear in-memory cache to simulate reboot
    *state.session_hmac_secret.lock().unwrap() = None;
    let reloaded = state.get_or_create_session_hmac_secret();
    assert_ne!(
        reloaded, attacker_secret,
        "Tampered session HMAC secret MUST NOT be trusted on reload"
    );

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_h7_h5_http_slip_reuse_after_void_and_ar_reversal_ledger_isolation_and_adjust_guard() {
    let (root, _db, _state, router) = create_app("h7_http");
    let owner_auth = pin_login(&router, "999999").await;

    // 1. Switch to CONSTRUCTION and create a construction item
    let (st_sw, sw_res) = send_json(
        &router,
        Method::POST,
        "/api/profile/switch",
        Some(json!({ "profile": "CONSTRUCTION" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_sw, StatusCode::OK, "profile switch failed: {sw_res}");

    let (st_var, var_res) = send_json(
        &router,
        Method::POST,
        "/api/catalog/variant",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "itemName": "H7 Steel Rebar",
            "sku": "SKU-H7-REBAR",
            "categoryId": "CAT-RETAIL",
            "unitName": "เส้น",
            "priceSatang": 20000,
            "defaultPurchaseCostMicroBaht": 150000000,
            "initialStockMilli": 20000
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_var, StatusCode::OK, "upsert variant failed: {var_res}");
    let rebar_id = var_res["variant"]["id"].as_str().unwrap().to_string();

    // 2. H7: GET /api/warehouse/ledger in CONSTRUCTION excludes VAR-RET-*/VAR-CAFE-*/VAR-RAW-*
    let (st_led, led_res) = send_json(
        &router,
        Method::GET,
        "/api/warehouse/ledger?outletId=OUTLET-HQ",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_led, StatusCode::OK);
    let ledger = led_res["ledger"].as_array().expect("ledger array");
    assert!(ledger.iter().any(|r| r["variantId"] == rebar_id));
    assert!(
        ledger.iter().all(|r| {
            let vid = r["variantId"].as_str().unwrap_or("");
            !vid.starts_with("VAR-RET-") && !vid.starts_with("VAR-CAFE-") && !vid.starts_with("VAR-RAW-")
        }),
        "CONSTRUCTION ledger leaked non-construction variants: {led_res}"
    );
    // H7 explicit `?variantId=` isolation: querying a non-profile variant MUST return empty ledger
    let (st_led_cafe, led_cafe) = send_json(
        &router,
        Method::GET,
        "/api/warehouse/ledger?outletId=OUTLET-HQ&variantId=VAR-CAFE-MILKTEA",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_led_cafe, StatusCode::OK);
    assert_eq!(
        led_cafe["ledger"].as_array().map(Vec::len),
        Some(0),
        "CONSTRUCTION ledger ?variantId=VAR-CAFE-MILKTEA leaked cross-profile rows: {led_cafe}"
    );
    let (st_led_rebar, led_rebar) = send_json(
        &router,
        Method::GET,
        &format!("/api/warehouse/ledger?outletId=OUTLET-HQ&variantId={rebar_id}"),
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_led_rebar, StatusCode::OK);
    assert!(
        led_rebar["ledger"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "CONSTRUCTION ledger ?variantId={rebar_id} should return construction rows: {led_rebar}"
    );

    // 2b. H7 Gap Closure: Direct `?variantId=` query MUST ALSO enforce active profile isolation!
    let (st_led_cafe, led_cafe) = send_json(
        &router,
        Method::GET,
        "/api/warehouse/ledger?outletId=OUTLET-HQ&variantId=VAR-CAFE-MILKTEA",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_led_cafe, StatusCode::OK);
    assert!(
        led_cafe["ledger"].as_array().unwrap().is_empty(),
        "CONSTRUCTION mode must NOT leak VAR-CAFE-MILKTEA ledger via ?variantId=: {led_cafe}"
    );
    let (st_led_rebar, led_rebar) = send_json(
        &router,
        Method::GET,
        &format!("/api/warehouse/ledger?outletId=OUTLET-HQ&variantId={rebar_id}"),
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_led_rebar, StatusCode::OK);
    assert!(
        !led_rebar["ledger"].as_array().unwrap().is_empty(),
        "CONSTRUCTION variant query by ?variantId= must still return its own rows: {led_rebar}"
    );

    // 3. H5: POST /api/warehouse/adjust MUST block negative stock (HTTP 409) even if client passes allowNegativeStock=true
    let (st_adj, adj_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/adjust",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "variantId": rebar_id,
            "transactionType": "ADJUSTMENT",
            "quantityDeltaMilli": -999999,
            "referenceType": "DAMAGED",
            "referenceId": "DMG-H5-HTTP",
            "performedByUserId": "USR-OWNER-01",
            "allowNegativeStock": true
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_adj, StatusCode::CONFLICT, "negative HTTP adjust must return 409: {adj_res}");

    // 4. H7: POS QR checkout -> Step 1 verify blocks duplicate -> Void -> Step 1 verify accepts immediately -> re-checkout succeeds!
    let bot_slip = build_valid_thai_bot_slip_qr("004", "S2HTTPVOID01");
    let (st_co1, co1) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "PROMPTPAY_QR",
            "slipTransRefRaw": bot_slip,
            "lines": [{ "variantId": rebar_id, "quantityMilli": 1000, "unitPriceSatang": 20000 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_co1, StatusCode::OK, "QR checkout 1 failed: {co1}");
    let order1_id = co1["order"]["salesOrderId"].as_str().unwrap().to_string();

    let (st_v1, v1) = send_json(
        &router,
        Method::POST,
        "/api/pos/verify-slip-step1",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "miniQrRaw": bot_slip,
            "overrideAmountSatang": 20000
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_v1, StatusCode::OK);
    assert_eq!(v1["valid"], json!(false));
    assert_eq!(v1["errorCode"], json!("DUPLICATE_SLIP"));

    let (st_void, void_json) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": order1_id,
            "outletId": "OUTLET-HQ",
            "voidReason": "Re-issue receipt with correct qty"
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_void, StatusCode::OK, "void failed: {void_json}");

    // Step 1 verify MUST immediately accept the voided order's slip without restart!
    let (st_v2, v2) = send_json(
        &router,
        Method::POST,
        "/api/pos/verify-slip-step1",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "miniQrRaw": bot_slip,
            "overrideAmountSatang": 20000
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_v2, StatusCode::OK);
    assert_eq!(v2["valid"], json!(true), "Step 1 must accept slip after void: {v2}");

    // Replacement checkout with same slip MUST succeed!
    let (st_co2, co2) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "PROMPTPAY_QR",
            "slipTransRefRaw": bot_slip,
            "lines": [{ "variantId": rebar_id, "quantityMilli": 1000, "unitPriceSatang": 20000 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_co2, StatusCode::OK, "Replacement QR checkout after void failed: {co2}");

    // 5. H7: AR payment with slip -> Step 1 sees duplicate -> Reverse AR payment -> Step 1 accepts immediately!
    let (st_cust, cust_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/customers",
        Some(json!({
            "customerCode": "C-H7-01",
            "name": "H7 Contractor",
            "taxId": "0105560000999",
            "branchCode": "00000",
            "creditEnabled": true,
            "creditLimitSatang": 500000,
            "paymentTermDays": 30
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_cust, StatusCode::OK, "create customer failed: {cust_res}");
    let customer_id = cust_res["customer"]["id"].as_str().unwrap().to_string();

    let (st_ar_co, ar_co) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "constructionMeta": {
                "customerId": customer_id,
                "documentType": "FULL_TAX_INVOICE",
                "paymentTermsMode": "CREDIT_AR",
                "immediatePaidSatang": 0
            },
            "lines": [{ "variantId": rebar_id, "quantityMilli": 1000, "unitPriceSatang": 20000 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_ar_co, StatusCode::OK, "AR credit checkout failed: {ar_co}");
    let ar_inv_id = ar_co["order"]["constructionMeta"]["arInvoiceId"]
        .as_str()
        .unwrap()
        .to_string();

    let ar_slip = build_valid_thai_bot_slip_qr("004", "S2ARREVSLIP1");
    let (st_arp, arp_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/ar/payments",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "customerId": customer_id,
            "legs": [{
                "paymentMethod": "PROMPTPAY_QR",
                "amountSatang": 20000,
                "slipTransRefRaw": ar_slip
            }],
            "allocations": [{
                "arInvoiceId": ar_inv_id,
                "allocatedSatang": 20000
            }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_arp, StatusCode::OK, "AR payment failed: {arp_res}");
    let ar_payment_id = arp_res["payment"]["id"].as_str().unwrap().to_string();

    // Before reversal: Step 1 detects duplicate from active AR payment
    let (_, v_ar1) = send_json(
        &router,
        Method::POST,
        "/api/pos/verify-slip-step1",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "miniQrRaw": ar_slip,
            "overrideAmountSatang": 20000
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(v_ar1["valid"], json!(false));
    assert_eq!(v_ar1["errorCode"], json!("DUPLICATE_SLIP"));

    // Reverse AR payment -> Step 1 must immediately release the slip!
    let (st_rev, rev_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/ar/payments/reverse",
        Some(json!({
            "arPaymentId": ar_payment_id,
            "outletId": "OUTLET-HQ",
            "reason": "Applied to wrong customer account"
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_rev, StatusCode::OK, "AR reversal failed: {rev_res}");

    let (_, v_ar2) = send_json(
        &router,
        Method::POST,
        "/api/pos/verify-slip-step1",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "miniQrRaw": ar_slip,
            "overrideAmountSatang": 20000
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(
        v_ar2["valid"],
        json!(true),
        "Step 1 must accept slip immediately after AR reversal: {v_ar2}"
    );

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_c8_persistent_pin_lockout_exponential_backoff_and_override_action_scope() {
    use rube_app_server::auth_rbac::{record_pin_failure, PinFailTracker};
    use std::collections::HashMap;

    // 1. Unit check: Exponential backoff doubles consecutive lockout duration (`30s -> 60s -> 120s`)
    let mut trackers: HashMap<String, PinFailTracker> = HashMap::new();
    let keys = vec!["GLOBAL_SESSION_PIN".to_string()];
    let t0 = 1_700_000_000_000i64;
    for i in 0..5 {
        record_pin_failure(&mut trackers, &keys, t0 + i * 100, 30_000);
    }
    let first_lock_until = trackers["GLOBAL_SESSION_PIN"].locked_until_ms;
    assert_eq!(first_lock_until - (t0 + 400), 30_000);
    assert_eq!(trackers["GLOBAL_SESSION_PIN"].consecutive_lockouts, 1);

    let t1 = first_lock_until + 1_000;
    for i in 0..5 {
        record_pin_failure(&mut trackers, &keys, t1 + i * 100, 30_000);
    }
    let second_lock_until = trackers["GLOBAL_SESSION_PIN"].locked_until_ms;
    assert_eq!(second_lock_until - (t1 + 400), 60_000);
    assert_eq!(trackers["GLOBAL_SESSION_PIN"].consecutive_lockouts, 2);

    // 2. E2E: Action-scoped Override Token (`DISCOUNT` rejected on `VOID_ORDER`, `VOID_ORDER` succeeds once)
    let (root, db_path, state, router) = create_app("c8_scope_persist");
    let keystore_path = root.join("keystore.manifest.json");
    let cashier_auth = pin_login(&router, "111111").await;

    // Checkout a bill as CASHIER
    let (st_co, co) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "cashTenderedSatang": 10000,
            "lines": [{ "variantId": "VAR-CAFE-MILKTEA", "quantityMilli": 1000, "unitPriceSatang": 6500 }]
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_co, StatusCode::OK, "checkout failed: {co}");
    let order_id = co["order"]["salesOrderId"].as_str().unwrap().to_string();

    // CRIT-01: Requesting an OVERRIDE token without overrideScope or with ANY MUST fail HTTP 400!
    let (st_unscoped, body_unscoped) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({
            "pin": "999999",
            "statelessOverride": true
        })),
        &[],
    )
    .await;
    assert_eq!(
        st_unscoped,
        StatusCode::BAD_REQUEST,
        "Unscoped OVERRIDE token issuance must fail HTTP 400: {body_unscoped}"
    );
    let (st_any_scope, body_any_scope) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({
            "pin": "999999",
            "purpose": "OVERRIDE",
            "overrideScope": "ANY"
        })),
        &[],
    )
    .await;
    assert_eq!(
        st_any_scope,
        StatusCode::BAD_REQUEST,
        "Wildcard ANY OVERRIDE token issuance must fail HTTP 400: {body_any_scope}"
    );
    // Even if an unscoped or ANY override token is minted directly via state, endpoint MUST fail-closed 403!
    let (forged_unscoped, _) = state
        .issue_auth_token_with_scope(
            "USR-OWNER-01",
            rube_app_server::auth_rbac::AuthTokenPurpose::Override,
            None,
        )
        .expect("mint unscoped for test");
    let (st_forged_unscoped, body_forged_unscoped) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": order_id,
            "outletId": "OUTLET-HQ",
            "voidReason": "Forged unscoped override"
        })),
        &[
            ("authorization", &cashier_auth),
            ("x-rube-override-token", &forged_unscoped),
        ],
    )
    .await;
    assert_eq!(
        st_forged_unscoped,
        StatusCode::FORBIDDEN,
        "Unscoped OVERRIDE token must fail-closed HTTP 403: {body_forged_unscoped}"
    );

    // Issue a DISCOUNT-scoped manager override token
    let (st_ov_disc, ov_disc) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({
            "pin": "999999",
            "statelessOverride": true,
            "overrideScope": "DISCOUNT"
        })),
        &[],
    )
    .await;
    assert_eq!(st_ov_disc, StatusCode::OK, "override pin-login failed: {ov_disc}");
    assert_eq!(ov_disc["overrideScope"], json!("DISCOUNT"));
    let disc_token = ov_disc["overrideToken"].as_str().unwrap().to_string();

    // Presenting DISCOUNT-scoped override token to `/api/pos/void` (VOID_ORDER) MUST fail HTTP 403!
    let (st_void_wrong_scope, void_wrong_body) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": order_id,
            "outletId": "OUTLET-HQ",
            "voidReason": "Misused discount override"
        })),
        &[
            ("authorization", &cashier_auth),
            ("x-rube-override-token", &disc_token),
        ],
    )
    .await;
    assert_eq!(
        st_void_wrong_scope,
        StatusCode::FORBIDDEN,
        "DISCOUNT-scoped override token must NOT authorize VOID_ORDER: {void_wrong_body}"
    );

    // Issue a VOID_ORDER-scoped manager override token -> succeeds ONCE, replay rejected HTTP 403!
    let (st_ov_void, ov_void) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({
            "pin": "999999",
            "statelessOverride": true,
            "overrideScope": "VOID_ORDER"
        })),
        &[],
    )
    .await;
    assert_eq!(st_ov_void, StatusCode::OK);
    let void_token = ov_void["overrideToken"].as_str().unwrap().to_string();

    let (st_void_ok, void_ok_body) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": order_id,
            "outletId": "OUTLET-HQ",
            "voidReason": "Approved void"
        })),
        &[
            ("authorization", &cashier_auth),
            ("x-rube-override-token", &void_token),
        ],
    )
    .await;
    assert_eq!(st_void_ok, StatusCode::OK, "VOID_ORDER-scoped token must succeed: {void_ok_body}");

    // Replay same VOID_ORDER token MUST fail HTTP 403!
    let (st_void_replay, _) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": order_id,
            "outletId": "OUTLET-HQ",
            "voidReason": "Replay void attempt"
        })),
        &[
            ("authorization", &cashier_auth),
            ("x-rube-override-token", &void_token),
        ],
    )
    .await;
    assert_eq!(st_void_replay, StatusCode::FORBIDDEN);

    // 3. E2E: Trigger 5 failed PIN attempts -> HTTP 429 -> full AppState restart -> STILL HTTP 429!
    for attempt in 0..5 {
        let (st_fail, _) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "000000" })),
            &[],
        )
        .await;
        assert_eq!(
            st_fail,
            StatusCode::UNAUTHORIZED,
            "attempt {attempt} should be 401 before lockout"
        );
    }
    let (st_locked_before, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    assert_eq!(st_locked_before, StatusCode::TOO_MANY_REQUESTS);

    // Shut down & reopen AppState on the exact same encrypted SQLCipher DB
    state.shutdown().await;
    drop(router);
    drop(state);

    let (engine2, _) = bootstrap_sqlcipher_engine_with_keystore(
        &db_path,
        &keystore_path,
        2,
        PoolMemoryProfile::UltraLowSpec2Gb,
    )
    .expect("reopen SQLCipher");
    let mut opts2 = AppServerOptions::for_state_dir(root.clone());
    opts2.default_usb_backup_dir = root.join("usb_backups");
    opts2.keystore_manifest_path = keystore_path;
    opts2.require_first_run_wizard = false;
    opts2.enforce_api_session_auth = true;
    opts2.required_ipc_nonce = None;
    opts2.allow_local_cloud_loopback = true;
    opts2.enable_os_ups_polling = false;
    let state2 = AppState::new(engine2, opts2);
    let router2 = build_core_pos_router(Arc::clone(&state2));

    let (st_locked_after_reboot, body_after_reboot) = send_json(
        &router2,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    assert_eq!(
        st_locked_after_reboot,
        StatusCode::TOO_MANY_REQUESTS,
        "PIN lockout MUST persist across full server restart: {body_after_reboot}"
    );

    state2.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}
