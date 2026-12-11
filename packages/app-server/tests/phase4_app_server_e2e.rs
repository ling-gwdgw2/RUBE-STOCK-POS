//! Phase 4 End-to-End Integration Tests for `rube-app-server` (Pure Rust + SQLCipher 4.x).
//!
//! Verifies:
//! 1. Clean-start First-Run Onboarding + Dual-KEK Recovery Kit + real SQLCipher on-disk encryption
//! 2. Per-boot `X-Rube-Ipc-Nonce` enforcement, PIN lockout, BUG-07 override semantics, RBAC sanitization
//! 3. Full POS Checkout + BOT Slip verification & anti-replay + Reprint + Manager Override Void + Reports
//! 4. Warehouse PO (MAC), Multi-Outlet Transfer, Physical Count, Ledger Conservation & EAN-13 generation
//! 5. Construction Materials Mode (`CONSTRUCTION`) specs, UOM packs, 3-tier pricing, estimator, quotation & delivery
//! 6. UPS Low-Battery `HTTP 423 Locked` write protection & recovery
//! 7. On-Demand Guest QR LAN Server (starts OFF, binds when enabled, serves offline fonts/HTML/API, blocks POS `/api/bootstrap` with 403, stops cleanly)
//! 8. On-Demand Staff Mobile Scanner HTTPS TLS 1.3 Server (real ECDSA P-256 SAN cert, zero-trust 403 on POS API, pair -> draft -> desktop approve -> stop cleanly)
//! 9. Air-gapped Cloud Companion default (`enabled=false`) + Real Ed25519 Auto-Update signature & anti-downgrade verification

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ed25519_dalek::pkcs8::EncodePublicKey;
use ed25519_dalek::{Signer, SigningKey};
use http_body_util::BodyExt;
use rube_app_server::auto_update::{validate_release_url, verify_manifest_ed25519_signature};
use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore, bootstrap_sqlcipher_engine_with_keystore_or_recovery,
    build_core_pos_router, build_keystore_recovery_router, AppServerOptions, AppState,
    KeystoreBootstrapError,
};
use rube_core_engine::db::keyring::{
    load_external_keystore_manifest, save_external_keystore_manifest_atomic, DualKekKeystoreManager,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_hal_drivers::ups::{UpsHidPowerReport, UpsProtectionState};
use rube_shared_contracts::cloud_companion::{
    canonicalize_signed_release_manifest_for_signing, compare_semver, SignedReleaseManifestDto,
    SignedReleaseNotesDto,
};
use serde_json::{json, Value};
use std::fs;
use std::net::TcpListener;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tower::ServiceExt;

static TEST_COUNTER: AtomicU64 = AtomicU64::new(1);

fn unique_test_dir(label: &str) -> PathBuf {
    let n = TEST_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("rube_phase4_e2e_{label}_{pid}_{n}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp test dir");
    dir
}

fn pick_ephemeral_lan_port() -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
    let port = listener.local_addr().expect("local addr").port();
    drop(listener);
    port
}

fn create_test_app(
    label: &str,
    require_wizard: bool,
    required_ipc_nonce: Option<String>,
) -> (PathBuf, PathBuf, Arc<AppState>, axum::Router) {
    let root = unique_test_dir(label);
    let db_path = root.join("rube_pos_v4.db");
    let keystore_path = root.join("keystore.manifest.json");
    let backup_dir = root.join("usb_backups");
    let (engine, _fresh_recovery) = bootstrap_sqlcipher_engine_with_keystore(
        &db_path,
        &keystore_path,
        2,
        PoolMemoryProfile::UltraLowSpec2Gb,
    )
    .expect("bootstrap SQLCipher engine");
    let mut opts = AppServerOptions::for_state_dir(root.clone());
    opts.default_usb_backup_dir = backup_dir;
    opts.keystore_manifest_path = keystore_path;
    opts.require_first_run_wizard = require_wizard;
    opts.enforce_api_session_auth = true;
    opts.required_ipc_nonce = required_ipc_nonce;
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
        .header("host", "127.0.0.1:4173");
    if body.is_some() {
        builder = builder.header("content-type", "application/json");
    }
    for (k, v) in headers {
        builder = builder.header(*k, *v);
    }
    let req_body = match body {
        Some(v) => Body::from(serde_json::to_vec(&v).unwrap()),
        None => Body::empty(),
    };
    let req = builder.body(req_body).expect("build request");
    let resp = router.clone().oneshot(req).await.expect("oneshot router");
    let status = resp.status();
    let bytes = resp.into_body().collect().await.expect("collect body").to_bytes();
    let json_val: Value = serde_json::from_slice(&bytes).unwrap_or_else(|_| {
        json!({ "_rawText": String::from_utf8_lossy(&bytes).to_string() })
    });
    (status, json_val)
}

fn build_valid_thai_bot_slip_qr(bank_code: &str, trans_ref: &str) -> String {
    // Matches Thai BOT Slip MiniQR format: `00<len>00060000010103<bank3>02<refLen><transRef>`
    let body = format!("00060000010103{bank_code}02{:02}{trans_ref}", trans_ref.len());
    format!("00{:02}{body}", body.len())
}

#[tokio::test]
async fn test_1_clean_start_onboarding_sqlcipher_encryption_and_dual_kek() {
    let (root, db_path, state, router) = create_test_app("onboarding", true, None);

    // 1. Before onboarding: status reports onboarded=false
    let (st, v) = send_json(&router, Method::GET, "/api/onboarding/status", None, &[]).await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(v["onboarded"], false);
    assert_eq!(v["shouldShowWizard"], true);

    // 2. Complete First-Run Onboarding (exact FirstRunWizardModal.tsx payload including SIMULATED_MEMORY printerConfig)
    let (st, onboard) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "HYBRID",
            "countryCode": "TH",
            "uiLocale": "th",
            "receiptLocale": "th",
            "vatRateBps": 700,
            "defaultTaxMode": "INCLUSIVE",
            "cashRoundingStepMajor": 0,
            "scalePriceEmbeddedMultiplier": 1,
            "storeName": "RUBE Enterprise Cafe & Mart",
            "storeAddress": "123 Sukhumvit Rd, Bangkok",
            "taxId": "0105560000123",
            "branchCode": "00000",
            "rdPosRegNo": "E0105560000123",
            "promptPayId": "0812345678",
            "laoQrStaticTemplate": "",
            "laoQrVerificationPolicy": "VISUAL_CONFIRM_ALLOWED",
            "fxRates": {
                "enabled": false,
                "thbToLakRate": 640,
                "usdToLakRate": 21500
            },
            "ownerDisplayName": "Boss Somchai",
            "ownerUsername": "owner",
            "ownerPin": "8899",
            "cashierDisplayName": "Nong Mint",
            "cashierPin": "1122",
            "recoveryPassphrase": "RUBE-ENTERPRISE-RECOVERY-2026",
            "loadDemoSampleCatalog": true,
            "openingCashSatang": 200000,
            "printerConfig": {
                "mode": "SIMULATED_MEMORY",
                "tcpHost": "192.168.1.200",
                "tcpPort": 9100,
                "windowsPrinterName": "",
                "paperWidthMm": 80,
                "autoKickDrawerOnCash": true
            }
        })),
        &[],
    )
    .await;
    assert_eq!(st, StatusCode::OK, "onboarding failed: {onboard}");
    assert_eq!(onboard["ok"], true);
    assert_eq!(onboard["onboarded"], true);
    assert!(onboard["sessionToken"].as_str().unwrap_or("").len() > 20);
    assert!(onboard["recoveryKitContent"]
        .as_str()
        .unwrap_or("")
        .contains("RUBE-STOCK-POS-V4-SQLCIPHER-RECOVERY-KIT"));
    assert_eq!(onboard["keystoreManifestExists"], true);
    assert!(state.keystore_manifest_path.exists());

    // 3. Verify SQLCipher encryption on disk: header MUST NOT be plaintext "SQLite format 3\0"
    let db_bytes = fs::read(&db_path).expect("read encrypted db");
    assert!(db_bytes.len() >= 4096, "db should have at least 1 page");
    assert_ne!(
        &db_bytes[..16],
        b"SQLite format 3\0",
        "Database file must be encrypted by SQLCipher 4.x!"
    );

    // 4. Duplicate onboarding MUST return HTTP 409 Conflict
    let (st_dup, _) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "RETAIL",
            "storeName": "Hijack Store",
            "taxId": "0105560000999",
            "branchCode": "00000",
            "rdPosRegNo": "E999",
            "promptPayId": "0899999999",
            "ownerDisplayName": "Attacker",
            "ownerPin": "9999",
            "loadDemoSampleCatalog": false,
            "openingCashSatang": 0
        })),
        &[],
    )
    .await;
    assert_eq!(st_dup, StatusCode::CONFLICT);

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_2_ipc_nonce_pin_lockout_bug07_override_and_rbac_redaction() {
    let nonce = "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90";
    let (root, _db, state, router) =
        create_test_app("security_rbac", false, Some(nonce.to_string()));

    // 1. Missing X-Rube-Ipc-Nonce -> HTTP 403 Forbidden
    let (st, _) = send_json(&router, Method::GET, "/api/health", None, &[]).await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 2. Wrong X-Rube-Ipc-Nonce -> HTTP 403 Forbidden
    let (st, _) = send_json(
        &router,
        Method::GET,
        "/api/health",
        None,
        &[("x-rube-ipc-nonce", "wrong-nonce")],
    )
    .await;
    assert_eq!(st, StatusCode::FORBIDDEN);

    // 3. Valid X-Rube-Ipc-Nonce -> HTTP 200 OK
    let (st, health) = send_json(
        &router,
        Method::GET,
        "/api/health",
        None,
        &[("x-rube-ipc-nonce", nonce)],
    )
    .await;
    assert_eq!(st, StatusCode::OK);
    assert_eq!(health["ok"], true);
    assert_eq!(health["service"], "RUBE-STOCK-POS-RUST");

    // 4. Browser <img> asset route bypasses nonce check cleanly (404 for nonexistent file, NOT 403)
    let (st_img, _) =
        send_json(&router, Method::GET, "/api/catalog/image/missing.png", None, &[]).await;
    assert_eq!(st_img, StatusCode::NOT_FOUND);

    // 5. Trigger seed via onboarding_status / bootstrap
    let (st, _) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("x-rube-ipc-nonce", nonce)],
    )
    .await;
    assert_eq!(st, StatusCode::OK);

    // 6. Login as CASHIER (default seeded PIN 111111)
    let (st_cashier, c_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[("x-rube-ipc-nonce", nonce), ("x-rube-terminal-id", "POS-TERM-01")],
    )
    .await;
    assert_eq!(st_cashier, StatusCode::OK, "cashier login failed: {c_login}");
    let cashier_token = c_login["sessionToken"].as_str().expect("cashier token");

    let cashier_bearer = format!("Bearer {cashier_token}");

    // 7. RBAC Sanitization for CASHIER: bootstrap & reports redact expectedCashSatang & MAC/COGS
    let (st_cb, cb) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[
            ("x-rube-ipc-nonce", nonce),
            ("authorization", cashier_bearer.as_str()),
        ],
    )
    .await;
    assert_eq!(st_cb, StatusCode::OK);
    assert!(cb["activeShift"]["expectedCashSatang"].is_null());
    assert_eq!(cb["activeShift"]["expectedCashRedacted"], true);
    let variants = cb["catalog"].as_array().expect("catalog array");
    assert!(!variants.is_empty());
    assert!(variants[0]["averageCostMicroBaht"].is_null());

    let (st_cr, cr) = send_json(
        &router,
        Method::GET,
        "/api/reports",
        None,
        &[
            ("x-rube-ipc-nonce", nonce),
            ("authorization", cashier_bearer.as_str()),
        ],
    )
    .await;
    assert_eq!(st_cr, StatusCode::OK);
    assert!(cr["valuationReport"].is_null());
    assert!(cr["marginReport"].is_null());

    // 8. BUG-07 regression: invalid X-Rube-Override-Token MUST return HTTP 403 (NEVER 401!)
    let (st_ov, _) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({
            "salesOrderId": "SO-NONEXISTENT",
            "voidReason": "Customer changed mind"
        })),
        &[
            ("x-rube-ipc-nonce", nonce),
            ("authorization", cashier_bearer.as_str()),
            ("x-rube-override-token", "bogus.invalid.token"),
        ],
    )
    .await;
    assert_eq!(
        st_ov,
        StatusCode::FORBIDDEN,
        "BUG-07: invalid override token must return 403, not 401"
    );

    // 9. Login as OWNER (default seeded PIN 999999) sees full unredacted expectedCash & valuation
    let (st_owner, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[("x-rube-ipc-nonce", nonce), ("x-rube-terminal-id", "POS-TERM-01")],
    )
    .await;
    assert_eq!(st_owner, StatusCode::OK);
    let owner_bearer = format!("Bearer {}", o_login["sessionToken"].as_str().expect("owner token"));

    let (st_or, or_json) = send_json(
        &router,
        Method::GET,
        "/api/reports",
        None,
        &[
            ("x-rube-ipc-nonce", nonce),
            ("authorization", owner_bearer.as_str()),
        ],
    )
    .await;
    assert_eq!(st_or, StatusCode::OK);
    assert!(or_json["valuationReport"].is_object());
    assert!(or_json["marginReport"].is_object());

    // 10. PIN brute-force lockout: 5 wrong PINs -> 6th returns HTTP 429 Too Many Requests
    for i in 0..5 {
        let (st_bad, _) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "000000" })),
            &[("x-rube-ipc-nonce", nonce), ("x-rube-terminal-id", "TERM-BRUTE")],
        )
        .await;
        assert!(
            st_bad == StatusCode::UNAUTHORIZED || st_bad == StatusCode::TOO_MANY_REQUESTS,
            "attempt {i} status: {st_bad}"
        );
    }
    let (st_lock, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[("x-rube-ipc-nonce", nonce), ("x-rube-terminal-id", "TERM-BRUTE")],
    )
    .await;
    assert_eq!(st_lock, StatusCode::TOO_MANY_REQUESTS);

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_3_pos_checkout_bot_slip_anti_replay_reprint_override_void_and_reports() {
    let (root, _db, state, router) = create_test_app("pos_flow", false, None);

    // Trigger seed & login as cashier + owner
    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, c_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    let cashier_token = format!("Bearer {}", c_login["sessionToken"].as_str().unwrap());

    let (_, boot) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", &cashier_token)],
    )
    .await;
    let variants = boot["catalog"].as_array().expect("catalog");
    let sellable = variants
        .iter()
        .find(|v| v["priceSatang"].as_i64().unwrap_or(0) > 0)
        .expect("sellable variant");
    let variant_id = sellable["id"].as_str().unwrap().to_string();
    let unit_price = sellable["priceSatang"].as_i64().unwrap();

    // 1. Verify Thai BOT QR Slip Step 1
    let bot_qr = build_valid_thai_bot_slip_qr("004", "BOTREF123456");
    let (st_slip, slip_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/verify-slip-step1",
        Some(json!({
            "miniQrRaw": bot_qr,
            "expectedTotalSatang": unit_price
        })),
        &[("authorization", &cashier_token)],
    )
    .await;
    assert_eq!(st_slip, StatusCode::OK, "slip verify failed: {slip_res}");
    assert_eq!(slip_res["valid"], true, "slip invalid: {slip_res}");
    let slip_hash = slip_res["slipTransRefHash"].as_str().unwrap().to_string();

    // 2. Checkout with verified slip
    let (st_co, co_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "orderType": "RETAIL",
            "paymentMethod": "PROMPTPAY_QR",
            "slipTransRefHash": slip_hash,
            "slipTransRefLast4": "3456",
            "slipTransRefRaw": bot_qr,
            "lines": [{
                "variantId": variant_id,
                "quantityMilli": 1000,
                "unitPriceSatang": unit_price
            }]
        })),
        &[("authorization", &cashier_token)],
    )
    .await;
    assert_eq!(st_co, StatusCode::OK, "checkout failed: {co_res}");
    let order_id = co_res["order"]["salesOrderId"]
        .as_str()
        .or_else(|| co_res["salesOrderId"].as_str())
        .expect("salesOrderId")
        .to_string();

    // 3. Replay SAME slip on second checkout -> rejected with 409 Conflict!
    let (st_replay, _) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "orderType": "RETAIL",
            "paymentMethod": "PROMPTPAY_QR",
            "slipTransRefHash": slip_hash,
            "slipTransRefRaw": bot_qr,
            "lines": [{
                "variantId": variant_id,
                "quantityMilli": 1000,
                "unitPriceSatang": unit_price
            }]
        })),
        &[("authorization", &cashier_token)],
    )
    .await;
    assert_eq!(st_replay, StatusCode::CONFLICT);

    // 4. Reprint receipt increments reprintCount
    let (st_rp, rp_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/reprint",
        Some(json!({ "salesOrderId": order_id, "outletId": "OUTLET-HQ" })),
        &[("authorization", &cashier_token)],
    )
    .await;
    assert_eq!(st_rp, StatusCode::OK, "reprint failed: {rp_res}");
    assert!(
        rp_res["printJob"]["packetsCount"].as_u64().unwrap_or(0) >= 1,
        "reprint missing printJob: {rp_res}"
    );

    // 5. CASHIER void WITHOUT manager override -> 403 Forbidden
    let (st_void_no_mgr, _) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({ "salesOrderId": order_id, "voidReason": "Wrong item" })),
        &[("authorization", &cashier_token)],
    )
    .await;
    assert_eq!(st_void_no_mgr, StatusCode::FORBIDDEN);

    // 6. Obtain stateless Manager Override token (OWNER PIN 999999) with explicit VOID_ORDER scope and void succeeds!
    let (st_ov_tok, ov_json) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999", "statelessOverride": true, "overrideScope": "VOID_ORDER" })),
        &[],
    )
    .await;
    assert_eq!(st_ov_tok, StatusCode::OK);
    let override_token = ov_json["sessionToken"].as_str().unwrap();

    let (st_void_ok, void_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({ "salesOrderId": order_id, "voidReason": "Customer refunded" })),
        &[
            ("authorization", &cashier_token),
            ("x-rube-override-token", override_token),
        ],
    )
    .await;
    assert_eq!(st_void_ok, StatusCode::OK, "void failed: {void_res}");

    // 7. Close shift with blind drop & USB backup ring-buffer export
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());

    let (st_close, close_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/close-and-reopen",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "countedCashSatang": 200000,
            "reopenNextShift": true,
            "notes": "End of shift"
        })),
        &[("authorization", owner_token.as_str())],
    )
    .await;
    assert_eq!(st_close, StatusCode::OK, "shift close failed: {close_res}");
    assert_eq!(close_res["closedShift"]["status"], "CLOSED");
    assert!(close_res["zReport"]["voidedOrdersCount"].as_i64().unwrap_or(0) >= 1);
    assert!(close_res["usbBackups"].as_array().map(|a| !a.is_empty()).unwrap_or(false));

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_4_warehouse_po_transfer_count_conservation_ean13_and_ups_lock() {
    let (root, _db, state, router) = create_test_app("warehouse_ups", false, None);

    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());
    let auth = [("authorization", owner_token.as_str())];

    // 1. Upsert a new variant
    let (st_v, v_res) = send_json(
        &router,
        Method::POST,
        "/api/catalog/variant",
        Some(json!({
            "sku": "WH-TEST-001",
            "itemName": "Matcha Tin 500g",
            "variantName": "500g",
            "unitName": "tin",
            "priceSatang": 45000,
            "defaultPurchaseCostMicroBaht": 200000000,
            "isSellable": true,
            "isComposite": false
        })),
        &auth,
    )
    .await;
    assert_eq!(st_v, StatusCode::OK, "upsert variant failed: {v_res}");
    let variant_id = v_res["variant"]["id"].as_str().unwrap().to_string();

    // 2. Receive PO with landed cost (10 units @ 250 THB + 50 THB freight)
    let (st_po, po_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/receive-po",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "supplierId": "SUP-001",
            "poNumber": "",
            "createdByUserId": "",
            "items": [{
                "variantId": variant_id,
                "orderedQtyMilli": 10000,
                "receivedQtyMilli": 10000,
                "baseUnitCostMicroBaht": 250000000
            }],
            "landedCosts": [{
                "costType": "FREIGHT",
                "description": "Delivery Freight",
                "amountSatang": 5000
            }]
        })),
        &auth,
    )
    .await;
    assert_eq!(st_po, StatusCode::OK, "PO receive failed: {po_res}");

    // 3. Register second outlet and transfer 4 units -> dispatch -> receive
    let (st_out, out_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/outlet",
        Some(json!({ "id": "OUTLET-BR02", "code": "BR-02", "name": "Branch 2", "isWarehouse": false })),
        &auth,
    )
    .await;
    assert_eq!(st_out, StatusCode::OK, "register outlet failed: {out_res}");

    let (st_disp, disp_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/transfer-dispatch",
        Some(json!({
            "transferNumber": "",
            "sourceOutletId": "OUTLET-HQ",
            "destinationOutletId": "OUTLET-BR02",
            "performedByUserId": "",
            "items": [{ "variantId": variant_id, "quantityMilli": 4000 }]
        })),
        &auth,
    )
    .await;
    assert_eq!(st_disp, StatusCode::OK, "transfer dispatch failed: {disp_res}");
    let transfer_id = disp_res["transferOrderId"].as_str().unwrap().to_string();

    let (st_recv, recv_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/transfer-receive",
        Some(json!({
            "transferOrderId": transfer_id,
            "receivedByUserId": ""
        })),
        &auth,
    )
    .await;
    assert_eq!(st_recv, StatusCode::OK, "transfer receive failed: {recv_res}");

    // 4. Ledger conservation invariant MUST hold across HQ
    let (st_cons, cons_res) = send_json(
        &router,
        Method::GET,
        "/api/warehouse/conservation-check?outletId=OUTLET-HQ",
        None,
        &auth,
    )
    .await;
    assert_eq!(st_cons, StatusCode::OK, "conservation failed: {cons_res}");
    assert_eq!(cons_res["valid"], true);

    // 5. Generate internal EAN-13 barcode
    let (st_ean, ean_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/barcode-labels/generate-ean13",
        Some(json!({ "variantId": variant_id, "saveToVariant": true })),
        &auth,
    )
    .await;
    assert_eq!(st_ean, StatusCode::OK, "EAN-13 failed: {ean_res}");
    let barcode = ean_res["barcode"].as_str().unwrap();
    assert_eq!(barcode.len(), 13);
    assert!(barcode.starts_with("885999"), "TH internal EAN-13 must start with '885999': {barcode}");

    // 6. UPS Low-Battery Write Lock (HTTP 423 Locked on writes, GET allowed, recovery unlocks)
    let (st_ups, ups_res) = send_json(
        &router,
        Method::POST,
        "/api/hal/ups-state",
        Some(json!({ "acPresent": false, "batteryChargePercent": 10 })),
        &auth,
    )
    .await;
    assert_eq!(st_ups, StatusCode::OK, "ups set failed: {ups_res}");
    assert_eq!(ups_res["protectionState"], "LOW_POWER_READ_ONLY_LOCK");

    let (st_locked, _) = send_json(
        &router,
        Method::POST,
        "/api/catalog/category",
        Some(json!({ "name": "Blocked During Power Loss" })),
        &auth,
    )
    .await;
    assert_eq!(st_locked, StatusCode::LOCKED);

    let (st_health_ok, _) = send_json(&router, Method::GET, "/api/health", None, &[]).await;
    assert_eq!(st_health_ok, StatusCode::OK);

    // Restore AC power -> writes succeed again
    let (st_ups_rec, _) = send_json(
        &router,
        Method::POST,
        "/api/hal/ups-state",
        Some(json!({ "acPresent": true, "batteryChargePercent": 95 })),
        &auth,
    )
    .await;
    assert_eq!(st_ups_rec, StatusCode::OK);

    let (st_unlocked, _) = send_json(
        &router,
        Method::POST,
        "/api/catalog/category",
        Some(json!({ "name": "Allowed After Power Restored" })),
        &auth,
    )
    .await;
    assert_eq!(st_unlocked, StatusCode::OK);

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_5_construction_mode_workflow_estimator_uom_quotation_and_ar() {
    let (root, _db, state, router) = create_test_app("construction", false, None);

    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());
    let auth = [("authorization", owner_token.as_str())];

    // 1. Switch profile to CONSTRUCTION
    let (st_sw, sw) = send_json(
        &router,
        Method::POST,
        "/api/profile/switch",
        Some(json!({ "profile": "CONSTRUCTION" })),
        &auth,
    )
    .await;
    assert_eq!(st_sw, StatusCode::OK, "profile switch failed: {sw}");
    assert_eq!(sw["activeProfile"], "CONSTRUCTION");

    // 2. Fetch construction bootstrap
    let (st_cb, cb) = send_json(
        &router,
        Method::GET,
        "/api/construction/bootstrap?outletId=OUTLET-HQ",
        None,
        &auth,
    )
    .await;
    assert_eq!(st_cb, StatusCode::OK, "construction bootstrap failed: {cb}");

    // 3. Create tile variant + construction spec (coverage 1.44 sqm/box -> 1440000 microSqm) + UOM pack
    let (_, v_res) = send_json(
        &router,
        Method::POST,
        "/api/catalog/variant",
        Some(json!({
            "sku": "TILE-60X60-WHT",
            "itemName": "Porcelain Tile 60x60 White",
            "variantName": "Box 4pcs",
            "unitName": "box",
            "priceSatang": 35000,
            "defaultPurchaseCostMicroBaht": 220000000,
            "isSellable": true,
            "isComposite": false
        })),
        &auth,
    )
    .await;
    let tile_id = v_res["variant"]["id"].as_str().unwrap().to_string();

    let (st_spec, spec_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/specs",
        Some(json!({
            "variantId": tile_id,
            "brand": "SCG",
            "specSummary": "Porcelain 60x60",
            "dimensionText": "60x60cm",
            "yardStation": "CEMENT_SAND",
            "binLocation": "A-01",
            "weightGramsPerBaseUnit": 24000,
            "coverageMilliPerUnit": 1440,
            "allowCutToLength": false,
            "cuttingFeePerCutSatang": 0,
            "requireSerialOrLot": true,
            "defaultWarrantyDays": 0,
            "minMarginBps": 500,
            "blockBelowCost": false
        })),
        &auth,
    )
    .await;
    assert_eq!(st_spec, StatusCode::OK, "spec failed: {spec_res}");

    // 4. Area estimator: 20 sqm (20_000 milli) + 10% waste = 22 sqm / 1.44 = ceil(15.27) = 16 boxes
    let (st_est, est_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/estimate-area",
        Some(json!({
            "variantId": tile_id,
            "areaSqmMilli": 20000,
            "wasteBps": 1000
        })),
        &auth,
    )
    .await;
    assert_eq!(st_est, StatusCode::OK, "estimator failed: {est_res}");
    assert_eq!(est_res["estimate"]["recommendedUnitsCount"], 16);
    assert_eq!(est_res["estimate"]["recommendedQtyMilli"], 16000);

    // 5. Upsert contractor customer + quotation + AR aging check
    let (st_cust, cust_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/customers",
        Some(json!({
            "customerCode": "CON-001",
            "name": "Siam Builder Co., Ltd.",
            "priceTier": "CONTRACTOR",
            "phone": "0891112222",
            "creditEnabled": true,
            "creditLimitSatang": 50000000,
            "paymentTermDays": 30
        })),
        &auth,
    )
    .await;
    assert_eq!(st_cust, StatusCode::OK, "customer failed: {cust_res}");
    let customer_id = cust_res["customer"]["id"].as_str().unwrap().to_string();

    let (st_qt, qt_res) = send_json(
        &router,
        Method::POST,
        "/api/construction/quotations",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "customerId": customer_id,
            "createdByUserId": "",
            "validDays": 14,
            "deliveryFeeSatang": 50000,
            "items": [{
                "variantId": tile_id,
                "soldQtyMilli": 16000,
                "soldUnitPriceSatang": 34000
            }]
        })),
        &auth,
    )
    .await;
    assert_eq!(st_qt, StatusCode::OK, "quotation failed: {qt_res}");

    let (st_ag, ag_res) = send_json(
        &router,
        Method::GET,
        "/api/construction/ar/aging?outletId=OUTLET-HQ",
        None,
        &auth,
    )
    .await;
    assert_eq!(st_ag, StatusCode::OK, "AR aging failed: {ag_res}");

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_6_on_demand_guest_qr_lan_server_zero_trust_and_offline_fonts() {
    let (root, _db, state, router) = create_test_app("guest_qr_lan", false, None);

    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());
    let auth = [("authorization", owner_token.as_str())];

    // 1. Default state: Guest QR LAN listener MUST be OFF (`running: false`)
    let (st0, cfg0) = send_json(&router, Method::GET, "/api/qr-ordering/config", None, &auth).await;
    assert_eq!(st0, StatusCode::OK);
    assert_eq!(cfg0["status"]["running"], false);

    // 2. Enable Guest QR on ephemeral LAN port
    let lan_port = pick_ephemeral_lan_port();
    let (st_on, on_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/config",
        Some(json!({
            "enabled": true,
            "port": lan_port,
            "customHostOverride": "127.0.0.1",
            "wifiSsid": "RUBE-GUEST-WIFI",
            "tableLabels": ["T01", "T02"]
        })),
        &auth,
    )
    .await;
    assert_eq!(st_on, StatusCode::OK, "enable guest qr failed: {on_res}");
    assert_eq!(on_res["status"]["running"], true);
    assert_eq!(on_res["status"]["port"], lan_port);

    // 3. Live HTTP requests to Guest QR LAN server
    let client = reqwest::Client::new();
    let base = format!("http://127.0.0.1:{lan_port}");

    // 3a. Guest Menu HTML (with inlined offline JS + boot payload)
    let html_resp = client.get(format!("{base}/")).send().await.expect("GET /");
    assert_eq!(html_resp.status(), 200);
    let html_text = html_resp.text().await.unwrap();
    assert!(html_text.contains("window.__RUBE_GUEST_BOOT__"));

    // 3b. Offline embedded WOFF2 font served directly from binary
    let font_resp = client
        .get(format!("{base}/fonts/noto-sans-lao-400.woff2"))
        .send()
        .await
        .expect("GET font");
    assert_eq!(font_resp.status(), 200);
    let font_bytes = font_resp.bytes().await.unwrap();
    assert_eq!(&font_bytes[..4], b"wOF2");

    // 3c. ZERO-TRUST POS API ISOLATION: /api/bootstrap MUST return 403 Forbidden!
    let iso_resp = client
        .get(format!("{base}/api/bootstrap"))
        .send()
        .await
        .expect("GET /api/bootstrap on guest port");
    assert_eq!(iso_resp.status(), 403);

    // 3d. Guest menu JSON & guest order submission
    let menu_json: Value = client
        .get(format!("{base}/api/guest/menu"))
        .send()
        .await
        .expect("GET /api/guest/menu")
        .json()
        .await
        .unwrap();
    let first_item_id = menu_json["items"][0]["variantId"]
        .as_str()
        .expect("guest menu item")
        .to_string();

    let order_resp = client
        .post(format!("{base}/api/guest/orders"))
        .json(&json!({
            "tableLabel": "T01",
            "customerName": "Table 1 Guest",
            "lines": [{ "variantId": first_item_id, "quantityCount": 1 }]
        }))
        .send()
        .await
        .expect("POST /api/guest/orders");
    assert!(order_resp.status().is_success(), "guest order failed: {}", order_resp.status());
    let guest_order_json: serde_json::Value = order_resp.json().await.expect("parse guest order response");
    let guest_order_id = guest_order_json["order"]["id"]
        .as_str()
        .expect("guest order id")
        .to_string();

    // 3b. Verify GET /api/qr-ordering/orders and POST /api/qr-ordering/orders/accept top-level contract
    let (st_list, list_res) = send_json(
        &router,
        Method::GET,
        "/api/qr-ordering/orders?outletId=OUTLET-HQ",
        None,
        &auth,
    )
    .await;
    assert_eq!(st_list, StatusCode::OK);
    assert!(list_res["tableSessions"].is_array());
    assert!(list_res["serviceCalls"].is_array());
    assert!(list_res["pendingCount"].as_u64().unwrap_or(0) >= 1);

    let (st_accept, accept_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/orders/accept",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "guestOrderId": guest_order_id
        })),
        &auth,
    )
    .await;
    assert_eq!(st_accept, StatusCode::OK, "accept guest order failed: {accept_res}");
    assert!(
        accept_res["kdsSequenceIds"].is_array(),
        "accept must expose top-level kdsSequenceIds: {accept_res}"
    );
    assert!(
        accept_res["heldBillId"].as_str().map(|s| !s.is_empty()).unwrap_or(false),
        "accept must expose top-level heldBillId: {accept_res}"
    );

    // 4. Disable Guest QR -> listener stops cleanly!
    let (st_off, off_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/config",
        Some(json!({ "enabled": false })),
        &auth,
    )
    .await;
    assert_eq!(st_off, StatusCode::OK);
    assert_eq!(off_res["status"]["running"], false);

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_7_on_demand_staff_scanner_https_tls13_pairing_and_draft_approval() {
    let (root, _db, state, router) = create_test_app("staff_scanner_tls", false, None);

    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());
    let auth = [("authorization", owner_token.as_str())];

    // 1. Default state: Staff Scanner listener MUST be OFF
    let (st0, s0) = send_json(&router, Method::GET, "/api/staff-scanner/state", None, &auth).await;
    assert_eq!(st0, StatusCode::OK);
    assert_eq!(s0["status"]["running"], false);

    // 2. Enable Staff Scanner with real HTTPS TLS 1.3 (ECDSA P-256 SAN cert)
    let tls_port = pick_ephemeral_lan_port();
    let (st_on, s_on) = send_json(
        &router,
        Method::POST,
        "/api/staff-scanner/config",
        Some(json!({
            "enabled": true,
            "useHttps": true,
            "port": tls_port,
            "customHostOverride": "127.0.0.1"
        })),
        &auth,
    )
    .await;
    assert_eq!(st_on, StatusCode::OK, "enable staff scanner failed: {s_on}");
    assert_eq!(s_on["status"]["running"], true);
    assert_eq!(s_on["status"]["protocol"], "https");
    let pairing_code = s_on["status"]["pairingCode"].as_str().unwrap().to_string();
    assert!(!pairing_code.is_empty());
    assert!(s_on["status"]["certFingerprintSha256"]
        .as_str()
        .map(|s| s.len() >= 32)
        .unwrap_or(false));

    // 3. Connect over real HTTPS TLS to the Staff Scanner port
    let tls_client = reqwest::Client::builder()
        .danger_accept_invalid_certs(true)
        .build()
        .expect("build TLS test client");
    let base = format!("https://127.0.0.1:{tls_port}");

    // 3a. ZERO-TRUST POS API ISOLATION: /api/bootstrap MUST return 403 Forbidden!
    let iso = tls_client
        .get(format!("{base}/api/bootstrap"))
        .send()
        .await
        .expect("GET /api/bootstrap over TLS");
    assert_eq!(iso.status(), 403);

    // 3b. Pair phone with pairing code
    let pair_resp = tls_client
        .post(format!("{base}/staff-api/pair"))
        .json(&json!({
            "pairingCode": pairing_code,
            "deviceName": "Warehouse Pixel 8",
            "staffName": "Somchai WH"
        }))
        .send()
        .await
        .expect("POST /staff-api/pair");
    assert_eq!(pair_resp.status(), 200);
    // R3-M02: Staff session token must be issued via HttpOnly Set-Cookie, NOT raw JSON deviceToken
    let cookie_pair = pair_resp
        .headers()
        .get("set-cookie")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(';').next())
        .expect("HttpOnly Set-Cookie on /staff-api/pair")
        .to_string();
    let pair_json: Value = pair_resp.json().await.unwrap();
    assert!(
        pair_json.get("deviceToken").is_none(),
        "R3-M02: /staff-api/pair must NOT expose raw deviceToken in JSON"
    );

    // 3b.5 Fetch staff session over TLS using HttpOnly Cookie to get valid category ID
    let staff_boot_json: Value = tls_client
        .get(format!("{base}/staff-api/session"))
        .header("cookie", &cookie_pair)
        .send()
        .await
        .expect("GET /staff-api/session")
        .json()
        .await
        .unwrap();
    let valid_cat_id = staff_boot_json["categories"][0]["id"]
        .as_str()
        .expect("staff category id")
        .to_string();

    // 3c. Submit new product draft from phone scanner (with real 1x1 PNG magic-byte image!)
    let tiny_png_data_url =
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let draft_resp = tls_client
        .post(format!("{base}/staff-api/drafts"))
        .header("cookie", &cookie_pair)
        .json(&json!({
            "mode": "CREATE",
            "barcode": "8850999888777",
            "itemName": "Oishi Green Tea Honey Lemon 500ml",
            "categoryId": valid_cat_id,
            "unitName": "bottle",
            "priceSatang": 2000,
            "costMicroBaht": 14000000,
            "receiveQtyMilli": 24000,
            "imageDataUrl": tiny_png_data_url
        }))
        .send()
        .await
        .expect("POST /staff-api/drafts");
    assert!(draft_resp.status().is_success(), "submit draft failed: {}", draft_resp.status());
    let draft_json: Value = draft_resp.json().await.unwrap();
    let draft_id = draft_json["draft"]["draftId"].as_str().expect("draftId");

    // 4. Approve draft on Desktop POS -> creates real catalog variant!
    let (st_app, app_res) = send_json(
        &router,
        Method::POST,
        "/api/staff-scanner/drafts/approve",
        Some(json!({ "draftId": draft_id })),
        &auth,
    )
    .await;
    assert_eq!(st_app, StatusCode::OK, "approve draft failed: {app_res}");
    assert_eq!(app_res["ok"], true);
    assert!(app_res["variant"]["id"].as_str().is_some());

    // 5. Disable Staff Scanner -> TLS listener shuts down cleanly
    let (st_off, s_off) = send_json(
        &router,
        Method::POST,
        "/api/staff-scanner/config",
        Some(json!({ "enabled": false })),
        &auth,
    )
    .await;
    assert_eq!(st_off, StatusCode::OK);
    assert_eq!(s_off["status"]["running"], false);

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_8_cloud_airgap_default_and_ed25519_auto_update_security() {
    let (root, _db, state, router) = create_test_app("cloud_update", false, None);

    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_token = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());

    // 1. Air-gapped default: Cloud Companion is disabled with zero outbound connections
    let (st_c, c_json) = send_json(
        &router,
        Method::GET,
        "/api/settings/cloud-companion",
        None,
        &[("authorization", owner_token.as_str())],
    )
    .await;
    assert_eq!(st_c, StatusCode::OK);
    assert_eq!(c_json["status"]["config"]["enabled"], false);
    assert_eq!(c_json["status"]["hasTerminalToken"], false);

    // 2. Real Ed25519 signature verification & tamper rejection on SignedReleaseManifestDto
    let mut seed = [0u8; 32];
    getrandom::getrandom(&mut seed).expect("random seed");
    let signing_key = SigningKey::from_bytes(&seed);
    let pub_pem = signing_key
        .verifying_key()
        .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
        .expect("encode pub pem");

    let mut manifest = SignedReleaseManifestDto {
        product: "RUBE-STOCK-POS".to_string(),
        version: "4.1.0".to_string(),
        download_url: "https://releases.rubepos.com/v4.1.0/rube-pos-setup.exe".to_string(),
        sha256_hex: "a".repeat(64),
        size_bytes: 12_345_678,
        min_schema_version: 1,
        release_notes: SignedReleaseNotesDto {
            lo: "ອັບເດດ v4.1.0".to_string(),
            th: "อัปเดต v4.1.0".to_string(),
            en: "v4.1.0 Update".to_string(),
        },
        published_at_iso: "2026-12-07T00:00:00Z".to_string(),
        key_id: "rube-ed25519-test-key".to_string(),
        ed25519_signature_base64: String::new(),
    };
    let canonical = canonicalize_signed_release_manifest_for_signing(&manifest);
    let sig = signing_key.sign(canonical.as_bytes());
    manifest.ed25519_signature_base64 = STANDARD.encode(sig.to_bytes());

    // Valid signature passes
    assert!(verify_manifest_ed25519_signature(&manifest, &pub_pem).is_ok());

    // Tampering download_url invalidates signature!
    let mut tampered = manifest.clone();
    tampered.download_url = "https://evil.example/malware.exe".to_string();
    assert!(verify_manifest_ed25519_signature(&tampered, &pub_pem).is_err());

    // Anti-downgrade SemVer comparison
    assert_eq!(compare_semver("4.1.0", "3.3.1").unwrap(), std::cmp::Ordering::Greater);
    assert_eq!(compare_semver("3.0.0", "3.3.1").unwrap(), std::cmp::Ordering::Less);

    // Host allowlist & HTTPS enforcement
    let allowed = vec!["releases.rubepos.com".to_string()];
    assert!(validate_release_url(&manifest.download_url, &allowed, false).is_ok());
    assert!(validate_release_url("http://releases.rubepos.com/a.exe", &allowed, false).is_err());
    assert!(validate_release_url("https://evil.com/a.exe", &allowed, false).is_err());

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_9_c1_onboarding_recovery_kit_usb_backup_and_hardware_swap_recovery() {
    let (root, db_path, state, router) = create_test_app("c1_recovery", true, None);
    let keystore_path = state.keystore_manifest_path.clone();
    let backup_dir = root.join("usb_backups");

    // 1. Short recovery passphrase (< 12 chars) MUST return HTTP 400 and NOT onboard DB
    let (st_short, short_body) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "RETAIL",
            "storeName": "Short Pass Store",
            "taxId": "0105560000123",
            "branchCode": "00000",
            "rdPosRegNo": "E0105560000123",
            "promptPayId": "0812345678",
            "ownerDisplayName": "Boss",
            "ownerPin": "8899",
            "recoveryPassphrase": "short123",
            "loadDemoSampleCatalog": false,
            "openingCashSatang": 100000
        })),
        &[],
    )
    .await;
    assert_eq!(
        st_short,
        StatusCode::BAD_REQUEST,
        "Short (<12 char) recovery passphrase must return 400: {short_body}"
    );
    assert_eq!(state.ipc.is_system_onboarded().unwrap(), false);

    // 2. Valid onboarding (>= 12 chars) MUST re-wrap Slot 2 using live DEK
    let owner_recovery_pass = "OWNER-REAL-HARDWARE-SWAP-KEY-2026";
    let (st_ok, onboard) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "HYBRID",
            "countryCode": "TH",
            "storeName": "Disaster Recovery Verified Mart",
            "taxId": "0105560000555",
            "branchCode": "00000",
            "rdPosRegNo": "E0105560000555",
            "promptPayId": "0812345678",
            "ownerDisplayName": "Owner Boss",
            "ownerPin": "8899",
            "cashierDisplayName": "Cashier A",
            "cashierPin": "1122",
            "recoveryPassphrase": owner_recovery_pass,
            "loadDemoSampleCatalog": true,
            "openingCashSatang": 150000
        })),
        &[],
    )
    .await;
    assert_eq!(st_ok, StatusCode::OK, "onboarding failed: {onboard}");
    let kit_raw = onboard["recoveryKitContent"].as_str().expect("recoveryKitContent");
    let kit_json: Value = serde_json::from_str(kit_raw).expect("valid recovery kit JSON");
    assert_eq!(kit_json["recoveryPassphrase"], owner_recovery_pass);
    assert!(kit_json["dekFingerprintSha256Hex"]
        .as_str()
        .map(|s| s.len() == 64)
        .unwrap_or(false));

    // Verify Slot 2 in keystore.manifest.json ACTUALLY unlocks with the Recovery Kit passphrase!
    let verified_dek = DualKekKeystoreManager::verify_recovery_passphrase(
        &keystore_path,
        owner_recovery_pass,
    )
    .expect("Recovery Kit passphrase must cryptographically unlock Slot 2");
    assert_eq!(verified_dek.len(), 64);

    // 3. Trigger USB backup -> keystore.manifest.json MUST be mirrored alongside .rube.db!
    let owner_bearer = format!("Bearer {}", onboard["sessionToken"].as_str().unwrap());
    let (st_bk, bk_json) = send_json(
        &router,
        Method::POST,
        "/api/usb-backup/run-now",
        Some(json!({ "label": "shift-c1-test" })),
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_bk, StatusCode::OK, "USB backup failed: {bk_json}");
    assert!(
        backup_dir.join("keystore.manifest.json").exists(),
        "USB backup folder MUST include keystore.manifest.json"
    );

    // Shut down active engine cleanly before simulating motherboard/OS replacement
    state.shutdown().await;
    drop(router);
    drop(state);

    // 4. Simulate hardware swap by corrupting Slot 1 (DPAPI/OS sealed bytes)
    let mut manifest = load_external_keystore_manifest(&keystore_path).expect("load manifest");
    manifest.dpapi_slot.wrapped_dek_dpapi_hex = "deadbeefcafebabe0011223344556677".to_string();
    save_external_keystore_manifest_atomic(&keystore_path, &manifest).expect("save tampered slot1");

    // Unattended boot MUST fail with PlatformUnsealFailed (triggering recovery flow)
    let boot_err = bootstrap_sqlcipher_engine_with_keystore_or_recovery(
        &db_path,
        &keystore_path,
        1,
        PoolMemoryProfile::UltraLowSpec2Gb,
        None,
    );
    assert!(
        matches!(boot_err, Err(KeystoreBootstrapError::PlatformUnsealFailed(_))),
        "Corrupted Slot 1 must report PlatformUnsealFailed"
    );

    // 5. Exercise built-in Recovery Router (`src-tauri` rubeipc:// recovery flow)
    let recovery_nonce = "feedface0123456789abcdef0123456789abcdef0123456789abcdef01234567";
    let rec_router = build_keystore_recovery_router(
        db_path.clone(),
        keystore_path.clone(),
        Some(recovery_nonce.to_string()),
        "Simulated replacement hardware".to_string(),
    );

    // Missing nonce -> 403 Forbidden
    let (st_no_nonce, _) = send_json(
        &rec_router,
        Method::POST,
        "/api/system/recover-keystore",
        Some(json!({ "recoveryPassphrase": owner_recovery_pass })),
        &[],
    )
    .await;
    assert_eq!(st_no_nonce, StatusCode::FORBIDDEN);

    // Wrong recovery passphrase -> 403 Forbidden
    let (st_bad_pass, _) = send_json(
        &rec_router,
        Method::POST,
        "/api/system/recover-keystore",
        Some(json!({ "recoveryPassphrase": "Wrong-Passphrase-99999999" })),
        &[("x-rube-ipc-nonce", recovery_nonce)],
    )
    .await;
    assert_eq!(st_bad_pass, StatusCode::FORBIDDEN);

    // Correct Recovery Kit passphrase -> 200 OK & re-seals Slot 1 to current OS!
    let (st_rec_ok, rec_body) = send_json(
        &rec_router,
        Method::POST,
        "/api/system/recover-keystore",
        Some(json!({ "recoveryPassphrase": owner_recovery_pass })),
        &[("x-rube-ipc-nonce", recovery_nonce)],
    )
    .await;
    assert_eq!(st_rec_ok, StatusCode::OK, "Recovery failed: {rec_body}");
    assert_eq!(rec_body["ok"], true);
    assert_eq!(rec_body["resealed"], true);

    // 6. Next unattended morning boot MUST succeed automatically and read store data back!
    let (recovered_engine, _) = bootstrap_sqlcipher_engine_with_keystore_or_recovery(
        &db_path,
        &keystore_path,
        1,
        PoolMemoryProfile::UltraLowSpec2Gb,
        None,
    )
    .expect("Unattended boot after reseal must succeed");
    let store = recovered_engine
        .get_store_identity_settings("OUTLET-HQ")
        .expect("read store identity after recovery");
    assert_eq!(store.store_name, "Disaster Recovery Verified Mart");
    drop(recovered_engine);

    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_10_c2_ups_low_battery_lock_prevents_all_writes_including_bootstrap_and_pin_login() {
    let (root, _db, state, router) = create_test_app("c2_ups_lock", false, None);

    // Seed and login as Owner, then run authenticated bootstrap to open initial shift
    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;
    let (_, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    let owner_bearer = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());
    let (st_init_boot, _) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_init_boot, StatusCode::OK);

    // Close the active shift WITHOUT reopening so `GET /api/bootstrap` would normally INSERT a new shift!
    let active_shift = state
        .ipc
        .get_active_shift("OUTLET-HQ", "POS-TERM-01")
        .unwrap()
        .expect("active shift");
    let (st_close, close_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/close-blind-drop",
        Some(json!({
            "shiftId": active_shift.id,
            "countedCashSatang": 200000,
            "closedByUserId": ""
        })),
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_close, StatusCode::OK, "close shift failed: {close_res}");
    assert!(state
        .ipc
        .get_active_shift("OUTLET-HQ", "POS-TERM-01")
        .unwrap()
        .is_none());

    // Snapshot row counts BEFORE entering LOW_POWER_READ_ONLY_LOCK
    let count_rows = |table: &str| -> i64 {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        state
            .engine
            .pool()
            .execute_read(|db| db.query_row(&sql, [], |r| r.get(0)).map_err(|e| e.to_string()))
            .unwrap()
    };
    let shifts_before = count_rows("pos_shifts");
    let audits_before = count_rows("security_audit_logs");

    // Trigger Low-Battery Read-Only Lock via UpsPowerHidMonitor
    let st_ups = state.process_ups_power_report(UpsHidPowerReport {
        ac_present: false,
        battery_charge_percent: 12,
        estimated_runtime_seconds: 90,
    });
    assert_eq!(st_ups, UpsProtectionState::LowPowerReadOnlyLock);
    assert!(state.ups_monitor.is_write_locked_by_low_battery());
    assert!(state.ups_monitor.last_checkpoint_error().is_none());

    // 1. `GET /api/bootstrap` MUST succeed without opening a new shift (zero SQLite writes!)
    let (st_boot, _) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_boot, StatusCode::OK);
    assert_eq!(
        count_rows("pos_shifts"),
        shifts_before,
        "GET /api/bootstrap MUST NOT insert a new shift during LOW_POWER_READ_ONLY_LOCK"
    );

    // 2. `POST /api/auth/pin-login` (both valid and invalid) MUST succeed/fail with ZERO writes to security_audit_logs!
    let (st_pin_ok, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(st_pin_ok, StatusCode::OK);
    let (st_pin_bad, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "555555" })),
        &[],
    )
    .await;
    assert_eq!(st_pin_bad, StatusCode::UNAUTHORIZED);
    assert_eq!(
        count_rows("security_audit_logs"),
        audits_before,
        "PIN login MUST NOT write security_audit_logs during LOW_POWER_READ_ONLY_LOCK"
    );

    // 3. Direct LocalIpcBridge write MUST be blocked with HTTP 423 Locked!
    let ipc_err = state.ipc.register_outlet(
        rube_core_engine::repositories::inventory_po_transfer::RegisterOutletInput {
            id: "OUT-LOCKED".to_string(),
            code: "LOCK".to_string(),
            name: "Should Be Locked".to_string(),
            is_warehouse: Some(false),
        },
    );
    assert!(
        ipc_err.as_ref().err().map(|e| e.contains("HTTP 423")).unwrap_or(false),
        "LocalIpcBridge::begin_write must enforce HTTP 423 Locked under UPS lock: {ipc_err:?}"
    );

    // 4. HTTP mutating endpoint MUST return 423 Locked
    let (st_423, _) = send_json(
        &router,
        Method::POST,
        "/api/shift/open",
        Some(json!({ "outletId": "OUTLET-HQ", "openingCashSatang": 100000 })),
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_423, StatusCode::LOCKED);

    // 5. Verify background polling task starts & shuts down cleanly
    state.start_os_ups_polling_task();
    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_11_c8_pin_lockout_no_reset_single_use_override_and_anti_audit_spoofing() {
    let (root, _db, state, router) = create_test_app("c8_auth_hardening", false, None);
    let _ = send_json(&router, Method::GET, "/api/bootstrap", None, &[]).await;

    // 1. Login as Cashier (`USR-CASHIER-01`) and Owner (`USR-OWNER-01`)
    let (st_c, c_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(st_c, StatusCode::OK);
    let cashier_id = c_login["user"]["id"].as_str().unwrap().to_string();
    let cashier_bearer = format!("Bearer {}", c_login["sessionToken"].as_str().unwrap());

    let (st_o, o_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999" })),
        &[],
    )
    .await;
    assert_eq!(st_o, StatusCode::OK);
    let owner_bearer = format!("Bearer {}", o_login["sessionToken"].as_str().unwrap());

    // 2. Single-Use Manager Override Token: 1st use succeeds, 2nd replay MUST return 403 Forbidden (never 401!)
    let (_, boot) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", cashier_bearer.as_str())],
    )
    .await;
    let sellable = boot["catalog"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["priceSatang"].as_i64().unwrap_or(0) > 0)
        .unwrap();
    let vid = sellable["id"].as_str().unwrap().to_string();
    let price = sellable["priceSatang"].as_i64().unwrap();

    // Create 2 cash orders to attempt replaying 1 override token across both voids
    let mut order_ids = Vec::new();
    for _ in 0..2 {
        let (st_co, co) = send_json(
            &router,
            Method::POST,
            "/api/pos/checkout",
            Some(json!({
                "outletId": "OUTLET-HQ",
                "orderType": "RETAIL",
                "paymentMethod": "CASH",
                "cashTenderedSatang": price,
                "lines": [{ "variantId": vid, "quantityMilli": 1000, "unitPriceSatang": price }]
            })),
            &[("authorization", cashier_bearer.as_str())],
        )
        .await;
        assert_eq!(st_co, StatusCode::OK, "checkout failed: {co}");
        order_ids.push(co["order"]["salesOrderId"].as_str().unwrap().to_string());
    }

    let (st_ov, ov_res) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999", "statelessOverride": true, "overrideScope": "VOID_ORDER" })),
        &[],
    )
    .await;
    assert_eq!(st_ov, StatusCode::OK);
    let one_time_override = ov_res["overrideToken"].as_str().expect("overrideToken");

    // First void consumes the one-time override token -> 200 OK
    let (st_v1, v1) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({ "salesOrderId": order_ids[0], "voidReason": "Legit single void" })),
        &[
            ("authorization", cashier_bearer.as_str()),
            ("x-rube-override-token", one_time_override),
        ],
    )
    .await;
    assert_eq!(st_v1, StatusCode::OK, "first override void failed: {v1}");

    // Second void replaying the SAME override token -> MUST return 403 Forbidden (BUG-07: never 401!)
    let (st_v2, v2) = send_json(
        &router,
        Method::POST,
        "/api/pos/void",
        Some(json!({ "salesOrderId": order_ids[1], "voidReason": "Replayed override attack" })),
        &[
            ("authorization", cashier_bearer.as_str()),
            ("x-rube-override-token", one_time_override),
        ],
    )
    .await;
    assert_eq!(
        st_v2,
        StatusCode::FORBIDDEN,
        "Replayed override token MUST be rejected with 403 Forbidden: {v2}"
    );

    // 3. Anti-Audit-Spoofing: Cashier tries to spoof `performedByUserId = "USR-OWNER-01"`
    let active_shift = state
        .ipc
        .get_active_shift("OUTLET-HQ", "POS-TERM-01")
        .unwrap()
        .expect("active shift");
    let (st_mov, mov_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/cash-movement",
        Some(json!({
            "shiftId": active_shift.id,
            "movementType": "PAID_IN",
            "amountSatang": 10000,
            "reason": "Change coins",
            "performedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", cashier_bearer.as_str())],
    )
    .await;
    assert_eq!(st_mov, StatusCode::OK, "cash movement failed: {mov_res}");
    assert_eq!(
        mov_res["movement"]["performedByUserId"].as_str(),
        Some(cashier_id.as_str()),
        "Client-supplied performedByUserId MUST be overwritten by authenticated session_user.id"
    );

    // Cashier tries to spoof `closedByUserId = "USR-OWNER-01"` on blind drop shift close
    let (st_cl, cl_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/close-blind-drop",
        Some(json!({
            "shiftId": active_shift.id,
            "countedCashSatang": 210000,
            "closedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", cashier_bearer.as_str())],
    )
    .await;
    assert_eq!(st_cl, StatusCode::OK, "blind drop close failed: {cl_res}");
    let db_closed_by: String = state
        .engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT closed_by FROM pos_shifts WHERE id = ?1",
                rusqlite::params![&active_shift.id],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(
        db_closed_by, cashier_id,
        "Client-supplied closedByUserId MUST NOT spoof pos_shifts.closed_by"
    );

    // Warehouse user tries to spoof `performedByUserId = "USR-OWNER-01"` on stock adjustment
    let (st_wh_u, wh_u_res) = send_json(
        &router,
        Method::POST,
        "/api/settings/staff",
        Some(json!({
            "username": "wh_audit_test",
            "displayName": "Warehouse Tester",
            "role": "WAREHOUSE",
            "pin": "334455",
            "active": true,
            "actorUserId": ""
        })),
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(st_wh_u, StatusCode::OK, "create warehouse user failed: {wh_u_res}");
    let wh_user_id = wh_u_res["user"]["id"].as_str().unwrap().to_string();
    let (_, wh_login) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "334455" })),
        &[],
    )
    .await;
    let wh_bearer = format!("Bearer {}", wh_login["sessionToken"].as_str().unwrap());

    let (st_adj, adj_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/adjust-stock",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "variantId": vid,
            "transactionType": "ADJUSTMENT",
            "quantityDeltaMilli": 1000,
            "referenceType": "MANUAL_AUDIT_TEST",
            "referenceId": "ADJ-SPOOF-TEST",
            "performedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", wh_bearer.as_str())],
    )
    .await;
    assert_eq!(st_adj, StatusCode::OK, "stock adjust failed: {adj_res}");
    let db_tx_actor: String = state
        .engine
        .pool()
        .execute_read(|db| {
            db.query_row(
                "SELECT performed_by FROM inventory_transactions WHERE reference_id = 'ADJ-SPOOF-TEST' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())
        })
        .unwrap();
    assert_eq!(
        db_tx_actor, wh_user_id,
        "Client-supplied performedByUserId MUST NOT spoof inventory_transactions.performed_by"
    );

    // 4. PIN Lockout Bypass Resistance:
    //    4 wrong override guesses + valid cashier session login + 1 wrong override guess -> 6th attempt MUST return 429!
    for _ in 0..4 {
        let (st_bad, _) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "000000", "statelessOverride": true, "overrideScope": "VOID_ORDER" })),
            &[],
        )
        .await;
        assert_eq!(st_bad, StatusCode::FORBIDDEN);
    }
    // Cashier logs in with own valid PIN — MUST NOT reset `GLOBAL_OVERRIDE_PIN` failure count!
    let (st_self, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(st_self, StatusCode::OK);

    // 5th wrong override attempt triggers lockout (or cashier's own PIN used as override also records failure!)
    let (st_5th, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111", "statelessOverride": true, "overrideScope": "VOID_ORDER" })),
        &[],
    )
    .await;
    assert_eq!(st_5th, StatusCode::FORBIDDEN);

    // 6th override attempt (even with valid OWNER PIN!) MUST be locked out with HTTP 429!
    let (st_locked_ov, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "999999", "statelessOverride": true, "overrideScope": "VOID_ORDER" })),
        &[],
    )
    .await;
    assert_eq!(
        st_locked_ov,
        StatusCode::TOO_MANY_REQUESTS,
        "GLOBAL_OVERRIDE_PIN lockout MUST NOT be bypassed by valid cashier session login"
    );

    // Auto-update apply endpoint also respects GLOBAL_OVERRIDE_PIN lockout (HTTP 429)
    let (st_upd_lock, _) = send_json(
        &router,
        Method::POST,
        "/api/settings/auto-update/apply",
        Some(json!({ "ownerPin": "999999", "dryRun": true })),
        &[("authorization", owner_bearer.as_str())],
    )
    .await;
    assert_eq!(
        st_upd_lock,
        StatusCode::TOO_MANY_REQUESTS,
        "/api/settings/auto-update/apply MUST enforce pin_fail_trackers lockout"
    );

    // Also test GLOBAL_SESSION_PIN cannot be reset by logging in with own valid PIN between batches of 4
    for _ in 0..4 {
        let (st_bad, _) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "000001" })),
            &[],
        )
        .await;
        assert_eq!(st_bad, StatusCode::UNAUTHORIZED);
    }
    let (st_valid_between, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(st_valid_between, StatusCode::OK);
    let (st_5th_sess, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "000002" })),
        &[],
    )
    .await;
    assert_eq!(st_5th_sess, StatusCode::UNAUTHORIZED);
    let (st_locked_sess, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(
        st_locked_sess,
        StatusCode::TOO_MANY_REQUESTS,
        "GLOBAL_SESSION_PIN lockout MUST NOT be reset by a valid login after 4 wrong guesses"
    );

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}
