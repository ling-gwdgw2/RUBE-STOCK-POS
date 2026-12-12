//! Phase 5 Cross-Profile HTTP Isolation, Trilingual Error i18n (`lo`/`en` Zero-Thai)
//! & Typed API Contract Regression Suite (`phase5_cross_profile_and_i18n_http.rs`).

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use http_body_util::BodyExt;
use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore, build_core_pos_router, AppServerOptions, AppState,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::repositories::qr_guest::{
    SubmitGuestOrderInput, SubmitGuestServiceCallInput,
};
use rube_shared_contracts::qr_ordering::{
    GuestOrderLineInputDto, GuestServiceCallType,
};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tower::ServiceExt;

static P5_SEQ: AtomicU64 = AtomicU64::new(1);

fn unique_dir(label: &str) -> PathBuf {
    let n = P5_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("rube_p5_http_{label}_{pid}_{n}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn create_app(
    label: &str,
    require_wizard: bool,
) -> (PathBuf, Arc<AppState>, axum::Router) {
    let root = unique_dir(label);
    let db_path = root.join("rube_p5.db");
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
    opts.require_first_run_wizard = require_wizard;
    opts.enforce_api_session_auth = true;
    opts.required_ipc_nonce = None;
    opts.allow_local_cloud_loopback = true;
    opts.enable_os_ups_polling = false;
    let state = AppState::new(engine, opts);
    let router = build_core_pos_router(Arc::clone(&state));
    (root, state, router)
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

fn contains_thai_script(s: &str) -> bool {
    s.chars()
        .any(|c| ('\u{0E01}'..='\u{0E3A}').contains(&c) || ('\u{0E40}'..='\u{0E7F}').contains(&c))
}

#[tokio::test]
async fn test_cross_profile_http_isolation_auto_stop_qr_and_trilingual_zero_thai_errors() {
    let (root, state, router) = create_app("profile_i18n", false);

    let owner_auth = pin_login(&router, "999999").await;
    let cashier_auth = pin_login(&router, "111111").await;

    // 1. Switch to RETAIL -> blocks BOTH Guest QR (403) and Construction Suite (403)
    let (st_sw, sw_res) = send_json(
        &router,
        Method::POST,
        "/api/profile/switch",
        Some(json!({ "profile": "RETAIL", "updatedByUserId": "USR-OWNER-01" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_sw, StatusCode::OK, "switch RETAIL failed: {sw_res}");
    assert_eq!(sw_res["activeProfile"], "RETAIL");

    for loc in ["lo", "en"] {
        let (st_qr, qr_err) = send_json(
            &router,
            Method::GET,
            "/api/qr-ordering/config",
            None,
            &[("authorization", &owner_auth), ("x-rube-locale", loc)],
        )
        .await;
        assert_eq!(st_qr, StatusCode::FORBIDDEN, "RETAIL must block Guest QR: {qr_err}");
        let msg = qr_err["error"].as_str().unwrap_or("");
        assert!(!msg.is_empty());
        assert!(
            !contains_thai_script(msg),
            "RETAIL Guest QR 403 leaked Thai under locale={loc}: {msg}"
        );

        let (st_const, const_err) = send_json(
            &router,
            Method::GET,
            "/api/construction/bootstrap",
            None,
            &[("authorization", &owner_auth), ("x-rube-locale", loc)],
        )
        .await;
        assert_eq!(
            st_const,
            StatusCode::FORBIDDEN,
            "RETAIL must block Construction: {const_err}"
        );
        let cmsg = const_err["error"].as_str().unwrap_or("");
        assert!(
            !contains_thai_script(cmsg),
            "RETAIL Construction 403 leaked Thai under locale={loc}: {cmsg}"
        );
    }

    // 2. Switch to HOSPITALITY -> unlocks Guest QR (200), still blocks Construction (403)
    let (st_hosp, _) = send_json(
        &router,
        Method::POST,
        "/api/profile/switch",
        Some(json!({ "profile": "HOSPITALITY", "updatedByUserId": "USR-OWNER-01" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_hosp, StatusCode::OK);

    let (st_qr_ok, qr_cfg) = send_json(
        &router,
        Method::GET,
        "/api/qr-ordering/config",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_qr_ok, StatusCode::OK, "HOSPITALITY must allow Guest QR: {qr_cfg}");
    assert!(qr_cfg["tableSessions"].is_array());

    // Start Guest QR listener on ephemeral port, then switch to CONSTRUCTION -> must auto-stop Guest QR!
    let (st_qr_on, qr_on) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/config",
        Some(json!({ "enabled": true, "port": 14174 })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_qr_on, StatusCode::OK, "enable Guest QR failed: {qr_on}");
    assert_eq!(qr_on["status"]["running"], true);

    let (st_const_sw, _) = send_json(
        &router,
        Method::POST,
        "/api/profile/switch",
        Some(json!({ "profile": "CONSTRUCTION", "updatedByUserId": "USR-OWNER-01" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_const_sw, StatusCode::OK);

    // Guest QR server must have been automatically stopped on profile switch to CONSTRUCTION
    assert!(
        !state.guest_qr.get_runtime_status(None).running,
        "Switching to CONSTRUCTION must auto-stop Guest QR LAN listener"
    );

    let (st_cb, cb_res) = send_json(
        &router,
        Method::GET,
        "/api/construction/bootstrap",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_cb, StatusCode::OK, "CONSTRUCTION bootstrap failed: {cb_res}");
    assert!(cb_res["specs"].is_array());
    assert!(cb_res["customers"].is_array());

    // 3. Trilingual Zero-Thai HTTP Error Audit across Auth, RBAC, Override & Validation
    for loc in ["lo", "en"] {
        // 3a. Invalid PIN -> 401
        let (st_pin, pin_err) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "000000" })),
            &[("x-rube-locale", loc)],
        )
        .await;
        assert_eq!(st_pin, StatusCode::UNAUTHORIZED);
        assert!(
            !contains_thai_script(pin_err["error"].as_str().unwrap_or("")),
            "401 bad PIN leaked Thai ({loc}): {pin_err}"
        );

        // 3b. Cashier attempting OWNER-only profile switch -> 403
        let (st_rbac, rbac_err) = send_json(
            &router,
            Method::POST,
            "/api/profile/switch",
            Some(json!({ "profile": "HYBRID", "updatedByUserId": "USR-CASHIER-01" })),
            &[("authorization", &cashier_auth), ("x-rube-locale", loc)],
        )
        .await;
        assert_eq!(st_rbac, StatusCode::FORBIDDEN);
        assert!(
            !contains_thai_script(rbac_err["error"].as_str().unwrap_or("")),
            "403 RBAC leaked Thai ({loc}): {rbac_err}"
        );

        // 3c. Unscoped OVERRIDE token -> 400
        let (st_ov, ov_err) = send_json(
            &router,
            Method::POST,
            "/api/auth/pin-login",
            Some(json!({ "pin": "999999", "purpose": "OVERRIDE" })),
            &[("x-rube-locale", loc)],
        )
        .await;
        assert_eq!(st_ov, StatusCode::BAD_REQUEST);
        assert!(
            !contains_thai_script(ov_err["error"].as_str().unwrap_or("")),
            "400 unscoped override leaked Thai ({loc}): {ov_err}"
        );

        // 3d. Empty cart checkout -> 400/422
        let (st_co, co_err) = send_json(
            &router,
            Method::POST,
            "/api/pos/checkout",
            Some(json!({
                "outletId": "OUTLET-HQ",
                "paymentMethod": "CASH",
                "cashTenderedSatang": 1000,
                "taxMode": "INCLUSIVE",
                "discountSatang": 0,
                "lines": []
            })),
            &[("authorization", &owner_auth), ("x-rube-locale", loc)],
        )
        .await;
        assert!(st_co.is_client_error(), "empty checkout must be 4xx, got {st_co}");
        assert!(
            !contains_thai_script(co_err["error"].as_str().unwrap_or("")),
            "4xx checkout error leaked Thai ({loc}): {co_err}"
        );
    }

    state.guest_qr.stop().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_typed_api_contract_drift_regression_all_9_fixed_endpoints() {
    let (root, state, router) = create_app("contract_drift_9", true);

    // 1. POST /api/onboarding/complete must return non-null `ownerUser`
    let (st_onb, onb_res) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "HYBRID",
            "countryCode": "TH",
            "uiLocale": "th",
            "storeName": "Contract Drift Verify Cafe",
            "taxId": "0105566001234",
            "branchCode": "00000",
            "rdPosRegNo": "RD-CONTRACT-01",
            "promptPayId": "0812345678",
            "ownerDisplayName": "Contract Owner",
            "ownerUsername": "owner_c",
            "ownerPin": "888888",
            "recoveryPassphrase": "CONTRACT-RECOVERY-KEY-2026",
            "loadDemoSampleCatalog": true,
            "openingCashSatang": 100000
        })),
        &[],
    )
    .await;
    assert_eq!(st_onb, StatusCode::OK, "onboarding failed: {onb_res}");
    assert!(
        onb_res["ownerUser"]["id"].is_string(),
        "onboarding/complete must return required ownerUser object: {onb_res}"
    );
    let auth = format!("Bearer {}", onb_res["sessionToken"].as_str().unwrap());

    // 2. GET /api/warehouse/transfers must include BOTH `transfers` AND `outlets`
    let (st_tr, tr_res) = send_json(
        &router,
        Method::GET,
        "/api/warehouse/transfers",
        None,
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_tr, StatusCode::OK, "transfers failed: {tr_res}");
    assert!(tr_res["transfers"].is_array());
    assert!(
        tr_res["outlets"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "GET /api/warehouse/transfers must return non-empty outlets array: {tr_res}"
    );

    // 3. POST /api/shift/cash-movement must return `activeShift` & `drawerMovements`
    let (st_cm, cm_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/cash-movement",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "movementType": "PAID_IN",
            "amountSatang": 5000,
            "reason": "Change coins top-up"
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_cm, StatusCode::OK, "cash-movement failed: {cm_res}");
    assert!(cm_res["movement"]["id"].is_string());
    assert!(
        cm_res["activeShift"]["id"].is_string(),
        "cash-movement must return activeShift: {cm_res}"
    );
    assert!(
        cm_res["drawerMovements"].as_array().map(|a| !a.is_empty()).unwrap_or(false),
        "cash-movement must return drawerMovements: {cm_res}"
    );

    // 4. GET & POST /api/hal/ups-state must include BOTH `alertBanner` AND `upsBanner`
    let (st_ups_g, ups_g) = send_json(
        &router,
        Method::GET,
        "/api/hal/ups-state",
        None,
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_ups_g, StatusCode::OK);
    assert!(ups_g["alertBanner"].is_object());
    assert!(ups_g["upsBanner"].is_object(), "GET ups-state missing upsBanner: {ups_g}");

    let (st_ups_p, ups_p) = send_json(
        &router,
        Method::POST,
        "/api/hal/ups-state",
        Some(json!({ "acPresent": true, "batteryChargePercent": 100 })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_ups_p, StatusCode::OK);
    assert!(ups_p["alertBanner"].is_object());
    assert!(ups_p["upsBanner"].is_object(), "POST ups-state missing upsBanner: {ups_p}");

    // 5. Guest QR Accept (`heldBills`, `kdsTickets`), Reject (`orders`) & Service Call Ack (`serviceCalls`)
    let (st_qr_cfg, qr_cfg_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/config",
        Some(json!({ "enabled": true, "port": 14175 })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_qr_cfg, StatusCode::OK, "enable Guest QR failed: {qr_cfg_res}");

    let variants = state
        .ipc
        .list_catalog_variants_detailed("OUTLET-HQ")
        .expect("list variants");
    let drink = variants
        .iter()
        .find(|v| v.base.price_satang > 0)
        .expect("find priced demo variant");

    let go1 = state
        .ipc
        .submit_guest_order(SubmitGuestOrderInput {
            outlet_id: Some("OUTLET-HQ".into()),
            table_label: "T01".into(),
            signed_token: None,
            customer_name: Some("Guest 1".into()),
            customer_note: None,
            entry_channel: None,
            client_submission_key: Some("SUB-ACC-1".into()),
            lines: vec![GuestOrderLineInputDto {
                variant_id: drink.base.id.clone(),
                quantity_count: 1,
                selected_modifier_ids: None,
                note: None,
            }],
        })
        .expect("submit guest order 1");
    let go2 = state
        .ipc
        .submit_guest_order(SubmitGuestOrderInput {
            outlet_id: Some("OUTLET-HQ".into()),
            table_label: "T02".into(),
            signed_token: None,
            customer_name: Some("Guest 2".into()),
            customer_note: None,
            entry_channel: None,
            client_submission_key: Some("SUB-REJ-2".into()),
            lines: vec![GuestOrderLineInputDto {
                variant_id: drink.base.id.clone(),
                quantity_count: 1,
                selected_modifier_ids: None,
                note: None,
            }],
        })
        .expect("submit guest order 2");
    let sc1 = state
        .ipc
        .submit_guest_service_call(SubmitGuestServiceCallInput {
            outlet_id: Some("OUTLET-HQ".into()),
            table_label: "T01".into(),
            signed_token: None,
            call_type: GuestServiceCallType::CallStaff,
            note: Some("Need napkins".into()),
            entry_channel: None,
        })
        .expect("submit service call");

    let (st_acc, acc_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/orders/accept",
        Some(json!({ "outletId": "OUTLET-HQ", "guestOrderId": go1.id })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_acc, StatusCode::OK, "accept guest order failed: {acc_res}");
    assert!(acc_res["heldBills"].is_array(), "accept missing heldBills: {acc_res}");
    assert!(acc_res["kdsTickets"].is_array(), "accept missing kdsTickets: {acc_res}");
    assert!(acc_res["heldBillId"].is_string(), "accept missing top-level heldBillId: {acc_res}");

    let (st_rej, rej_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/orders/reject",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "guestOrderId": go2.id,
            "reason": "Out of stock"
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_rej, StatusCode::OK, "reject guest order failed: {rej_res}");
    assert!(rej_res["orders"].is_array(), "reject missing orders list: {rej_res}");

    let (st_ack, ack_res) = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/service-calls/ack",
        Some(json!({ "outletId": "OUTLET-HQ", "callId": sc1.id })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_ack, StatusCode::OK, "ack service call failed: {ack_res}");
    assert!(
        ack_res["serviceCalls"].is_array(),
        "ack service call missing serviceCalls list: {ack_res}"
    );

    // 6. Cloud flush & test-alert must return BOTH `flushResult` AND non-null `status`
    let (st_fl, fl_res) = send_json(
        &router,
        Method::POST,
        "/api/settings/cloud-companion/flush",
        Some(json!({})),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_fl, StatusCode::OK, "cloud flush failed: {fl_res}");
    assert!(fl_res["flushResult"].is_object(), "cloud flush missing flushResult: {fl_res}");
    assert!(fl_res["status"]["config"].is_object(), "cloud flush missing status: {fl_res}");

    let (st_ta, ta_res) = send_json(
        &router,
        Method::POST,
        "/api/settings/cloud-companion/test-alert",
        Some(json!({ "outletId": "OUTLET-HQ" })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_ta, StatusCode::OK, "cloud test-alert failed: {ta_res}");
    assert!(ta_res["flushResult"].is_object());
    assert!(ta_res["status"]["config"].is_object(), "cloud test-alert missing status: {ta_res}");

    state.guest_qr.stop().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_pass3_live_e2e_bug_regressions() {
    let (root, state, router) = create_app("pass3_regressions", true);

    // 1. Onboard TH HYBRID with demo catalog
    let (st_onb, onb_res) = send_json(
        &router,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "businessProfile": "HYBRID",
            "countryCode": "TH",
            "uiLocale": "th",
            "storeName": "Pass3 Regression Store",
            "taxId": "0105566001234",
            "branchCode": "00000",
            "rdPosRegNo": "RD-PASS3-01",
            "promptPayId": "0812345678",
            "ownerDisplayName": "Owner",
            "ownerUsername": "owner",
            "ownerPin": "999999",
            "recoveryPassphrase": "PASS3-RECOVERY-KEY-2026",
            "loadDemoSampleCatalog": true,
            "openingCashSatang": 50_000
        })),
        &[],
    )
    .await;
    assert_eq!(st_onb, StatusCode::OK, "onboarding failed: {onb_res}");
    let token = onb_res["sessionToken"].as_str().unwrap().to_string();
    let auth = format!("Bearer {token}");

    // 2. Bug #1 (UPS LOW_POWER_READ_ONLY_LOCK persists across OS AC poll and blocks POST /api/pos/checkout with 423)
    let (st_ups, ups_res) = send_json(
        &router,
        Method::POST,
        "/api/hal/ups-state",
        Some(json!({ "acPresent": false, "batteryChargePercent": 15 })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_ups, StatusCode::OK, "ups-state failed: {ups_res}");
    assert_eq!(ups_res["isWriteLocked"], json!(true));
    assert_eq!(ups_res["upsBanner"]["batteryChargePercent"], json!(15));

    // Simulate OS desktop background AC-online poll trying to overwrite HIL lock
    state.ups_monitor.handle_os_poll_report(
        rube_hal_drivers::ups::UpsHidPowerReport {
            ac_present: true,
            battery_charge_percent: 100,
            estimated_runtime_seconds: 3_600,
        },
    );
    assert!(
        state.ups_monitor.is_write_locked_by_low_battery(),
        "OS AC poll must not clear active HIL low-battery lock"
    );

    let (st_blocked, blocked_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "cashTenderedSatang": 1000,
            "taxMode": "INCLUSIVE",
            "discountSatang": 0,
            "lines": [{ "variantId": "VAR-RET-WATER", "quantityMilli": 1000, "unitPriceSatang": 700 }]
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(
        st_blocked,
        StatusCode::LOCKED,
        "Checkout during LOW_POWER_READ_ONLY_LOCK must return 423 Locked: {blocked_res}"
    );

    // Restore AC online -> lock clears
    let (st_restore, _) = send_json(
        &router,
        Method::POST,
        "/api/hal/ups-state",
        Some(json!({ "acPresent": true, "batteryChargePercent": 100 })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_restore, StatusCode::OK);
    assert!(!state.ups_monitor.is_write_locked_by_low_battery());

    // 3. Bug #2 (POST /api/warehouse/build-prep accepts both builtQtyMilli and buildQtyMilli alias)
    let (st_pb1, pb1) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/build-prep",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-RAW-BOBA",
            "builtQtyMilli": 1000,
            "performedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_pb1, StatusCode::OK, "build-prep canonical builtQtyMilli failed: {pb1}");

    let (st_pb2, pb2) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/build-prep",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-RAW-BOBA",
            "buildQtyMilli": 1000,
            "performedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_pb2, StatusCode::OK, "build-prep alias buildQtyMilli failed: {pb2}");

    // 4. Bug #3 (POST /api/shift/open on newly created branch outlet OUTLET-BR02 succeeds without NOT NULL pos_terminals.role error)
    let (st_out, out_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/outlet",
        Some(json!({ "code": "BR02", "name": "Branch 02", "isWarehouse": false })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_out, StatusCode::OK, "register outlet failed: {out_res}");
    let new_outlet_id = out_res["outlets"]
        .as_array()
        .and_then(|arr| arr.iter().find(|o| o["code"] == "BR02"))
        .and_then(|o| o["id"].as_str())
        .expect("BR02 outlet must be present in outlets list")
        .to_string();

    let (st_shf, shf_res) = send_json(
        &router,
        Method::POST,
        "/api/shift/open",
        Some(json!({
            "outletId": new_outlet_id,
            "openedByUserId": "USR-OWNER-01",
            "openingCashSatang": 20_000,
            "notes": "Branch 02 opening float"
        })),
        &[("authorization", &auth)],
    )
    .await;
    assert_eq!(st_shf, StatusCode::OK, "open shift on new outlet failed: {shf_res}");
    assert_eq!(shf_res["shift"]["outletId"], json!(new_outlet_id));

    state.guest_qr.stop().await;
    let _ = fs::remove_dir_all(&root);
}
