//! Sprint 3 Hardware Reliability, mTLS Cluster, Hardening & Parity Regression Suite
//! (`sprint3_hardware_cluster_hardening.rs`)
//!
//! Covers:
//! - C6: Win32/Linux printer target validation, RFC1918 SSRF guard, overrideConfig RBAC,
//!       <= 4KB ESC/POS raster bands, spooler queue guard & real auto-flush dispatch
//! - C7: Embedded Noto Thai/Lao TrueType headless rasterizer + ESC @ / ESC d 4 / GS V
//! - H6: Full US-ANSI ASCII 32..=126 HID scanner decoding + strict Scale PLU matching
//! - M1: Real On-Demand mTLS LAN Cluster listener (:4443), UDP mDNS packet, PIN pairing,
//!       client-cert-pinned KDS sync / logical replication / split-brain quarantine, zero-trust 403
//! - M2: Headless private LAN Host/Origin allowlist + `Origin: null` rejection
//! - M3: Persistent logout token revocation across AppState restarts
//! - M4: `JS_MAX_SAFE_INTEGER` guard & exact string companion DTO fields (+ CASHIER redaction)
//! - M5: Streaming Ed25519 Auto-Update download + safe Windows overwrite rename
//! - M6: OS-sealed Staff Scanner TLS private key (no plaintext PEM on disk)
//! - L3: Dynamic VAT rate label on test-print + fiscal country date on USB backup
//! - L4: EMVCo TLV <= 99 guard + BOT Mini-QR Tag 91 CRC16 verification

use axum::body::Body;
use axum::http::{Method, Request, StatusCode};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use ed25519_dalek::pkcs8::EncodePublicKey;
use ed25519_dalek::{Signer, SigningKey};
use http_body_util::BodyExt;
use rube_app_server::media_usb_reports::validate_printer_tcp_target;
use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore, build_core_pos_router, AppServerOptions, AppState,
};
use rube_cluster_gateway::mdns_discovery::build_mdns_dns_sd_announcement_wire_packet;
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::domains::math_i128::{
    assert_js_safe_i64, is_js_safe_i64, JS_MAX_SAFE_INTEGER,
};
use rube_hal_drivers::payment::{
    verify_offline_bot_slip_mini_qr, VerifyBotSlipOptions,
};
use rube_hal_drivers::printer::{
    build_esc_pos_label_batch_wire_payload, render_thai_receipt_abb_esc_pos_job,
    validate_linux_printer_target, BitmapLabelFrameInput, ThaiAbbReceiptLineInput,
    ThaiAbbReceiptPrintInput, ValidatedLinuxPrinterTarget, ESC_POS_CUT_PAPER,
    ESC_POS_FEED_4_LINES, ESC_POS_INIT,
};
use rube_hal_drivers::scanner::{
    decode_physical_key_codes_to_barcode, matches_scale_barcode_plu, PhysicalKeyCodeEntry,
};
use rube_shared_contracts::cloud_companion::{
    canonicalize_signed_release_manifest_for_signing, SignedReleaseManifestDto,
    SignedReleaseNotesDto,
};
use rube_shared_contracts::currency::{CountryCode, LocaleCode};
use rube_shared_contracts::fixed_point::TaxMode;
use rube_shared_contracts::ipc_commands::CheckoutPaymentMethod;
use rube_shared_contracts::lao_payment::{
    compute_crc16_ccitt_hex, format_emv_tlv, try_format_emv_tlv, try_serialize_emvco_tlv_with_crc,
    EmvCoTlvNode,
};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, ServerName};
use rustls::RootCertStore;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio_rustls::TlsConnector;
use tower::ServiceExt;

static S3_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

fn unique_dir(label: &str) -> PathBuf {
    let n = S3_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("rube_s3_{label}_{pid}_{n}"));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn create_app_with_opts(
    label: &str,
    customize: impl FnOnce(&mut AppServerOptions),
) -> (PathBuf, PathBuf, PathBuf, Arc<AppState>, axum::Router) {
    let root = unique_dir(label);
    let db_path = root.join("rube_s3.db");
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
    opts.keystore_manifest_path = keystore_path.clone();
    opts.require_first_run_wizard = false;
    opts.enforce_api_session_auth = true;
    opts.required_ipc_nonce = None;
    opts.allow_local_cloud_loopback = true;
    opts.enable_os_ups_polling = false;
    customize(&mut opts);
    let state = AppState::new(engine, opts);
    let router = build_core_pos_router(Arc::clone(&state));
    (root, db_path, keystore_path, state, router)
}

async fn send_json(
    router: &axum::Router,
    method: Method,
    uri: &str,
    body: Option<Value>,
    headers: &[(&str, &str)],
) -> (StatusCode, Value) {
    let mut has_host = false;
    let mut builder = Request::builder().method(method).uri(uri);
    for (k, v) in headers {
        if k.eq_ignore_ascii_case("host") {
            has_host = true;
        }
        builder = builder.header(*k, *v);
    }
    if !has_host {
        builder = builder.header("host", "127.0.0.1:4173");
    }
    if body.is_some() {
        builder = builder.header("content-type", "application/json");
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

async fn https_raw_request_mtls(
    port: u16,
    method: &str,
    path: &str,
    json_body: Option<&str>,
    ca_cert_pem: &str,
    client_identity: Option<(&str, &str)>,
) -> (u16, Value) {
    let mut ca_reader = Cursor::new(ca_cert_pem.as_bytes());
    let ca_certs: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut ca_reader)
        .collect::<Result<Vec<_>, _>>()
        .unwrap();
    let mut root_store = RootCertStore::empty();
    for c in ca_certs {
        root_store.add(c).unwrap();
    }

    let cfg_builder = rustls::ClientConfig::builder().with_root_certificates(root_store);
    let client_cfg = match client_identity {
        Some((cert_pem, key_pem)) => {
            let mut cr = Cursor::new(cert_pem.as_bytes());
            let chain: Vec<CertificateDer<'static>> = rustls_pemfile::certs(&mut cr)
                .collect::<Result<Vec<_>, _>>()
                .unwrap();
            let mut kr = Cursor::new(key_pem.as_bytes());
            let key: PrivateKeyDer<'static> =
                rustls_pemfile::private_key(&mut kr).unwrap().unwrap();
            cfg_builder.with_client_auth_cert(chain, key).unwrap()
        }
        None => cfg_builder.with_no_client_auth(),
    };

    let connector = TlsConnector::from(Arc::new(client_cfg));
    let tcp = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
    let server_name = ServerName::try_from("127.0.0.1").unwrap();
    let mut tls = connector.connect(server_name, tcp).await.unwrap();

    let body_str = json_body.unwrap_or("");
    let raw_req = if json_body.is_some() {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body_str}",
            body_str.len()
        )
    } else {
        format!(
            "{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
        )
    };
    tls.write_all(raw_req.as_bytes()).await.unwrap();
    tls.flush().await.unwrap();

    let mut resp_bytes = Vec::new();
    let _ = tls.read_to_end(&mut resp_bytes).await;
    let resp_text = String::from_utf8_lossy(&resp_bytes);
    let status: u16 = resp_text
        .lines()
        .next()
        .and_then(|l| l.split_whitespace().nth(1))
        .and_then(|code| code.parse().ok())
        .unwrap_or(0);
    let body_part = resp_text
        .split_once("\r\n\r\n")
        .map(|(_, b)| b)
        .unwrap_or("");
    let parsed: Value = serde_json::from_str(body_part).unwrap_or_else(|_| json!({ "_raw": body_part }));
    (status, parsed)
}

#[tokio::test]
async fn test_c6_c7_l3_printer_ssrf_override_rbac_spooler_flush_and_4kb_bands() {
    // 1. C6: Linux path traversal & CUPS flag injection guard
    assert_eq!(
        validate_linux_printer_target("/dev/usb/lp0").unwrap(),
        ValidatedLinuxPrinterTarget::DirectUsbDevice("/dev/usb/lp0".to_string())
    );
    assert_eq!(
        validate_linux_printer_target("XP_80C_POS").unwrap(),
        ValidatedLinuxPrinterTarget::CupsQueue("XP_80C_POS".to_string())
    );
    for bad in [
        "/dev/../etc/passwd",
        "/dev/sda1",
        "/dev/usb/lp9",
        "/tmp/pwn",
        "-oEvilOption",
        ".hidden",
        "bad queue;rm -rf",
    ] {
        assert!(
            validate_linux_printer_target(bad).is_err(),
            "Dangerous Linux printer target MUST be blocked: {bad}"
        );
    }

    // 2. C6: TCP SSRF guard (IPv6-mapped loopback, WAN IPs, non-printer ports blocked; RFC1918 :9100 allowed)
    let reserved = [4173u16, 4174, 4175, 4443];
    for (bad_host, bad_port) in [
        ("127.0.0.1", 9100u16),
        ("localhost", 9100),
        ("[::1]", 9100),
        ("::ffff:127.0.0.1", 9100),
        ("169.254.169.254", 9100),
        ("8.8.8.8", 9100),
        ("192.168.1.50", 22),
        ("192.168.1.50", 4173),
        ("192.168.1.50", 4443),
    ] {
        assert!(
            validate_printer_tcp_target(bad_host, bad_port, &reserved).is_err(),
            "SSRF target {bad_host}:{bad_port} MUST be rejected"
        );
    }
    assert!(validate_printer_tcp_target("192.168.1.200", 9100, &reserved).is_ok());
    assert!(validate_printer_tcp_target("10.0.0.45", 9101, &reserved).is_ok());
    assert!(validate_printer_tcp_target("172.16.5.20", 9100, &reserved).is_ok());

    // 3. C6 + C7: <= 4KB ESC/POS raster band sizing + ESC @ / Feed / Cut + Noto Thai/Lao TrueType raster
    let job = render_thai_receipt_abb_esc_pos_job(&ThaiAbbReceiptPrintInput {
        store_name: "เธฃเนเธฒเธเธ—เธ”เธชเธญเธ / เบฎเปเบฒเบเบ—เบปเบ”เบชเบญเบ".to_string(),
        store_address: Some("123 เธ–เธเธเธชเธธเธเธธเธกเธงเธดเธ—".to_string()),
        tax_id: "0105566001234".to_string(),
        branch_code: "00000".to_string(),
        pos_reg_no: "RD-001".to_string(),
        receipt_number: "RCP-S3-01".to_string(),
        abb_tax_invoice_no: "ABB-S3-01".to_string(),
        country_code: Some(CountryCode::La),
        receipt_locale: Some(LocaleCode::Lo),
        vat_rate_percent_label: Some("10".to_string()),
        tax_mode: Some(TaxMode::Inclusive),
        lines: vec![ThaiAbbReceiptLineInput {
            item_name: "เธเธธเนเธขเธเนเธณเธเธนเน / เบเบนเปเบเบธเปเบ เบ—เบปเบ”เบชเบญเบเป€เบเบทเปเบญเบเบเบดเบก".to_string(),
            quantity_formatted: "1".to_string(),
            line_total_formatted: "35,000 โญ".to_string(),
            modifiers_text: None,
        }],
        subtotal_formatted: "35,000 โญ".to_string(),
        discount_formatted: "0 โญ".to_string(),
        cash_rounding_discount_formatted: None,
        net_before_tax_formatted: "31,818 โญ".to_string(),
        tax_formatted: "3,182 โญ".to_string(),
        total_formatted: "35,000 โญ".to_string(),
        payment_method: CheckoutPaymentMethod::Cash,
        payment_summary_label: Some("CASH".to_string()),
        split_payment_lines: None,
        cash_tendered_formatted: Some("50,000 โญ".to_string()),
        change_given_formatted: Some("15,000 โญ".to_string()),
        fx_tender_summary_line: None,
        slip_ref_last4: None,
        kick_cash_drawer: false,
        width_px: Some(576),
    })
    .expect("render Thai/Lao headless receipt");
    assert!(
        job.max_packet_byte_length <= 4096,
        "80mm band MUST stay <= 4096 bytes to prevent 4KB buffer overflow, got {}",
        job.max_packet_byte_length
    );
    assert!(
        job.wire_payload_bytes.starts_with(&ESC_POS_INIT),
        "Wire payload MUST begin with ESC @ (ESC_POS_INIT)"
    );
    let mut expected_tail = Vec::new();
    expected_tail.extend_from_slice(&ESC_POS_FEED_4_LINES);
    expected_tail.extend_from_slice(&ESC_POS_CUT_PAPER);
    assert!(
        job.wire_payload_bytes.ends_with(&expected_tail),
        "Wire payload MUST end with ESC_POS_FEED_4_LINES + ESC_POS_CUT_PAPER"
    );

    // Label batch on 80mm also respects <= 4096 byte bands
    let lbl = build_esc_pos_label_batch_wire_payload(&[BitmapLabelFrameInput {
        packed_monochrome_bitmap: vec![0xAA; 72 * 160],
        width_px: 576,
        height_px: 160,
        label_width_mm: 72,
        label_height_mm: 20,
        gap_mm: Some(2),
        copies: 2,
    }])
    .unwrap();
    assert!(lbl.max_packet_byte_length <= 4096);

    // 4. C6 + L3 HTTP tests: overrideConfig RBAC, spooler queue guard & real flush, dynamic VAT on test-print
    let (root, _db, _ks, state, router) = create_app_with_opts("c6_http", |_| {});
    let owner_auth = pin_login(&router, "999999").await;
    let cashier_auth = pin_login(&router, "111111").await;

    // CASHIER attempting overrideConfig on test-print or print-raw -> HTTP 403
    let (st_c_ov, _) = send_json(
        &router,
        Method::POST,
        "/api/printer/test-print",
        Some(json!({
            "overrideConfig": { "mode": "LAN_TCP_9100", "tcpHost": "192.168.1.200", "tcpPort": 9100 }
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_c_ov, StatusCode::FORBIDDEN);

    let (st_c_raw_ov, _) = send_json(
        &router,
        Method::POST,
        "/api/printer/print-raw",
        Some(json!({
            "rawEscPosBase64": STANDARD.encode(&ESC_POS_INIT),
            "overrideConfig": { "mode": "LAN_TCP_9100", "tcpHost": "192.168.1.200", "tcpPort": 9100 }
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_c_raw_ov, StatusCode::FORBIDDEN);

    // Mark printer NOT READY (paper out / cover open) -> canvas raster MUST queue without dispatching!
    let (st_off, _) = send_json(
        &router,
        Method::POST,
        "/api/hal/printer-state",
        Some(json!({ "ready": false })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_off, StatusCode::OK);

    let bmp = vec![0xFFu8; 72 * 120];
    let (st_q, q_res) = send_json(
        &router,
        Method::POST,
        "/api/hal/print-canvas-raster",
        Some(json!({
            "packedBitmapBase64": STANDARD.encode(&bmp),
            "widthPx": 576,
            "heightPx": 120,
            "salesOrderId": "SO-S3-QUEUED-1",
            "receiptNumber": "RCP-S3-Q1"
        })),
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_q, StatusCode::OK, "queued print failed: {q_res}");
    assert_eq!(q_res["hardwareOutcome"]["dispatchedToHardware"], json!(false));
    assert_eq!(q_res["hardwareOutcome"]["queued"], json!(true));
    assert!(q_res["maxPacketByteLength"].as_u64().unwrap() <= 4096);
    assert_eq!(state.printer_spooler.get_pending_queue_length(), 1);

    // Mark printer READY -> spooler auto-flushes queued job cleanly!
    let (st_on, on_res) = send_json(
        &router,
        Method::POST,
        "/api/hal/printer-state",
        Some(json!({ "ready": true })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_on, StatusCode::OK);
    assert_eq!(on_res["autoFlushedCount"], json!(1));
    assert_eq!(on_res["pendingQueueLength"], json!(0));

    // L3: Update VAT rate to 10% (1000 bps) -> test-print MUST NOT hardcode "7%"
    let (st_fisc, _) = send_json(
        &router,
        Method::POST,
        "/api/settings/fiscal",
        Some(json!({
            "vatRateBps": 1000,
            "defaultTaxMode": "INCLUSIVE",
            "updatedByUserId": "USR-OWNER-01"
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_fisc, StatusCode::OK);

    let (st_tp, tp_res) = send_json(
        &router,
        Method::POST,
        "/api/printer/test-print",
        Some(json!({})),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_tp, StatusCode::OK, "test-print failed: {tp_res}");
    let history = state.printer_spooler.get_completed_print_history();
    let last_test = history.last().expect("test print in history");
    let joined_lines = last_test.rendered_job.formatted_text_lines.join("\n");
    assert!(
        joined_lines.contains("VAT 10%"),
        "Test print must reflect dynamic fiscal VAT 10%, got:\n{joined_lines}"
    );
    assert!(!joined_lines.contains("VAT 7%"));

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_m1_on_demand_mtls_lan_cluster_pairing_kds_sync_isolation_and_mdns() {
    let (root, _db, _ks, state, router) = create_app_with_opts("m1_cluster", |_| {});
    let owner_auth = pin_login(&router, "999999").await;

    // 1. Default standalone mode: 0 TCP ports bound!
    let (st0, c0) = send_json(
        &router,
        Method::GET,
        "/api/cluster/status",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st0, StatusCode::OK);
    assert_eq!(c0["cluster"]["operatingMode"], json!("STANDALONE_IPC_ONLY"));
    assert_eq!(c0["cluster"]["listenerRunning"], json!(false));
    assert_eq!(c0["cluster"]["boundPort"], json!(0));

    // 2. Open pairing PIN -> binds real on-demand mTLS listener + starts UDP mDNS broadcaster
    let (st_open, open_res) = send_json(
        &router,
        Method::POST,
        "/api/cluster/open-pin",
        Some(json!({ "bindHost": "127.0.0.1", "port": 0 })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_open, StatusCode::OK, "open-pin failed: {open_res}");
    assert_eq!(open_res["listenerRunning"], json!(true));
    let port = open_res["boundPort"].as_u64().unwrap() as u16;
    assert!(port > 0);
    let pin = open_res["pairingPin"].as_str().unwrap().to_string();
    let ca_cert_pem = open_res["caCertPem"].as_str().unwrap().to_string();

    // Verify RFC 6762/6763 DNS-SD mDNS announcement wire packet builder
    let mdns_wire = build_mdns_dns_sd_announcement_wire_packet(
        "_rube-pos._tcp.local.",
        "POS-TERM-01",
        "192.168.1.50",
        port,
        &["version=4.0.0".to_string(), "outlet_id=OUTLET-HQ".to_string()],
    );
    assert!(mdns_wire.len() > 64);
    assert_eq!(&mdns_wire[2..4], &[0x84, 0x00]); // Authoritative DNS response flags

    // 3. Unauthenticated TLS client: /cluster-api/status -> 401, /api/bootstrap -> 403 (zero-trust)
    let (st_unauth, _) =
        https_raw_request_mtls(port, "GET", "/cluster-api/status", None, &ca_cert_pem, None).await;
    assert_eq!(st_unauth, 401);

    let (st_zt, _) =
        https_raw_request_mtls(port, "GET", "/api/bootstrap", None, &ca_cert_pem, None).await;
    assert_eq!(st_zt, 403);

    // 4. Pair follower terminal with wrong PIN -> 401; real PIN -> 200 with CA-signed client cert!
    let bad_pair_body = json!({
        "submittedPin": "000000",
        "followerTerminalId": "KDS-TERM-02",
        "terminalName": "Kitchen KDS #2",
        "role": "FOLLOWER_KDS",
        "ipAddress": "127.0.0.1"
    })
    .to_string();
    let (st_bad_pin, _) = https_raw_request_mtls(
        port,
        "POST",
        "/cluster-api/pair",
        Some(&bad_pair_body),
        &ca_cert_pem,
        None,
    )
    .await;
    assert_eq!(st_bad_pin, 401);

    let good_pair_body = json!({
        "submittedPin": pin,
        "followerTerminalId": "KDS-TERM-02",
        "terminalName": "Kitchen KDS #2",
        "role": "FOLLOWER_KDS",
        "ipAddress": "127.0.0.1"
    })
    .to_string();
    let (st_ok_pair, pair_res) = https_raw_request_mtls(
        port,
        "POST",
        "/cluster-api/pair",
        Some(&good_pair_body),
        &ca_cert_pem,
        None,
    )
    .await;
    assert_eq!(st_ok_pair, 200, "mTLS pair failed: {pair_res}");
    let client_cert_pem = pair_res["certificate"]["certPem"].as_str().unwrap();
    let client_key_pem = pair_res["certificate"]["privateKeyPem"].as_str().unwrap();

    // 5. Authenticated mTLS client accesses /cluster-api/status, /kds-sync, /replicate, and /heartbeat!
    let (st_peer, peer_res) = https_raw_request_mtls(
        port,
        "GET",
        "/cluster-api/status",
        None,
        &ca_cert_pem,
        Some((client_cert_pem, client_key_pem)),
    )
    .await;
    assert_eq!(st_peer, 200, "mTLS status failed: {peer_res}");
    assert_eq!(peer_res["peerTerminalId"], json!("KDS-TERM-02"));
    assert_eq!(peer_res["peerRole"], json!("FOLLOWER_KDS"));

    let (st_kds, kds_res) = https_raw_request_mtls(
        port,
        "GET",
        "/cluster-api/kds-sync",
        None,
        &ca_cert_pem,
        Some((client_cert_pem, client_key_pem)),
    )
    .await;
    assert_eq!(st_kds, 200);
    assert!(kds_res["tickets"].is_array());

    state
        .cluster_coordinator
        .record_and_replicate_logical_tx("SALE", "SO-M1-001", &["KDS-TERM-02".to_string()])
        .unwrap();
    let (st_rep, rep_res) = https_raw_request_mtls(
        port,
        "GET",
        "/cluster-api/replicate?sinceSeq=0",
        None,
        &ca_cert_pem,
        Some((client_cert_pem, client_key_pem)),
    )
    .await;
    assert_eq!(st_rep, 200);
    assert_eq!(rep_res["frames"].as_array().unwrap().len(), 1);
    assert_eq!(rep_res["frames"][0]["referenceId"], json!("SO-M1-001"));

    // CRIT-03: A FOLLOWER_KDS terminal MUST NOT be allowed to quarantine the Active Leader via heartbeat -> 403!
    let hb_body = json!({ "peerEpoch": 9 }).to_string();
    let (st_hb_follower, _) = https_raw_request_mtls(
        port,
        "POST",
        "/cluster-api/heartbeat",
        Some(&hb_body),
        &ca_cert_pem,
        Some((client_cert_pem, client_key_pem)),
    )
    .await;
    assert_eq!(
        st_hb_follower, 403,
        "Follower terminal MUST be rejected from /cluster-api/heartbeat with 403"
    );
    assert_eq!(
        state.cluster_coordinator.get_role_state(),
        rube_cluster_gateway::lan_cluster_coordinator::ClusterNodeRoleState::ActiveLeader
    );

    // Promote peer terminal record to LEADER (simulating a legitimate peer Leader after partition)
    state
        .engine
        .promote_cluster_leader_terminal("OUTLET-HQ", "KDS-TERM-02", 9)
        .unwrap();
    let (st_hb, hb_res) = https_raw_request_mtls(
        port,
        "POST",
        "/cluster-api/heartbeat",
        Some(&hb_body),
        &ca_cert_pem,
        Some((client_cert_pem, client_key_pem)),
    )
    .await;
    assert_eq!(st_hb, 200);
    assert_eq!(hb_res["roleState"], json!("READ_ONLY_QUARANTINE"));

    // R3-H05: While in READ_ONLY_QUARANTINE, generate-ean13(saveToVariant=true) MUST be fenced with HTTP 423!
    let (st_ean_423, _) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/barcode-labels/generate-ean13",
        Some(json!({ "variantId": "VAR-RET-001", "saveToVariant": true })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_ean_423, StatusCode::LOCKED);

    // CRIT-03: Owner-authorized recovery from ReadOnlyQuarantine advances epoch & restores ActiveLeader!
    let (st_rec_bad, _) = send_json(
        &router,
        Method::POST,
        "/api/cluster/recover-quarantine",
        Some(json!({ "ownerPin": "000000" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_rec_bad, StatusCode::FORBIDDEN);

    let (st_rec_ok, rec_res) = send_json(
        &router,
        Method::POST,
        "/api/cluster/recover-quarantine",
        Some(json!({ "ownerPin": "999999" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_rec_ok, StatusCode::OK, "recover-quarantine failed: {rec_res}");
    assert_eq!(rec_res["roleState"], json!("ACTIVE_LEADER"));
    assert_eq!(rec_res["clusterEpoch"], json!(10));

    // CRIT-02: Restarting a new LanClusterCoordinator on the same state_dir preserves Root CA fingerprint & PEM,
    // and refreshes leaf server cert when SAN IPs change.
    let coord2 = rube_cluster_gateway::lan_cluster_coordinator::LanClusterCoordinator::new(
        state.engine.clone(),
        rube_cluster_gateway::lan_cluster_coordinator::LanClusterCoordinatorOptions::default(),
    );
    let (leaf_a, fp_a) = coord2
        .ensure_leader_tls_identity(&["192.168.1.50".to_string()])
        .unwrap();
    let (leaf_b, fp_b) = coord2
        .ensure_leader_tls_identity(&["192.168.1.99".to_string()])
        .unwrap();
    assert_eq!(fp_a, fp_b, "Root CA fingerprint MUST remain identical across SAN refresh");
    assert_eq!(
        leaf_a.ca_cert_pem, ca_cert_pem,
        "Restarted coordinator MUST load persisted Root CA PEM from disk"
    );
    assert_ne!(
        leaf_a.cert_fingerprint_sha256, leaf_b.cert_fingerprint_sha256,
        "Leaf server cert MUST refresh when SAN IPs change"
    );

    // 6. Stop cluster listener -> back to STANDALONE_IPC_ONLY
    let (st_stop, stop_res) = send_json(
        &router,
        Method::POST,
        "/api/cluster/stop",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_stop, StatusCode::OK);
    assert_eq!(stop_res["listenerRunning"], json!(false));
    assert_eq!(stop_res["operatingMode"], json!("STANDALONE_IPC_ONLY"));

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_m2_m3_m5_m6_lan_host_origin_null_persistent_logout_streaming_update_and_sealed_tls() {
    let (root, db_path, keystore_path, state, router) = create_app_with_opts("m2_m6", |o| {
        o.allow_private_lan_hosts = true;
    });
    let owner_auth = pin_login(&router, "999999").await;

    // 1. M2: Private LAN Host accepted when headless LAN enabled; foreign Host & `Origin: null` rejected with 403!
    let (st_lan, _) = send_json(
        &router,
        Method::GET,
        "/api/auth/me",
        None,
        &[
            ("host", "192.168.1.50:4173"),
            ("origin", "http://192.168.1.50:4173"),
            ("authorization", &owner_auth),
        ],
    )
    .await;
    assert_eq!(st_lan, StatusCode::OK);

    let (st_evil_host, _) = send_json(
        &router,
        Method::GET,
        "/api/auth/me",
        None,
        &[("host", "evil.attacker.com"), ("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_evil_host, StatusCode::FORBIDDEN);

    let (st_null_origin, _) = send_json(
        &router,
        Method::GET,
        "/api/auth/me",
        None,
        &[("origin", "null"), ("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_null_origin, StatusCode::FORBIDDEN);

    // 2. M6: Staff Scanner TLS key on disk MUST be OS-sealed (NEVER plaintext `BEGIN PRIVATE KEY`)
    let (st_ss, ss_res) = send_json(
        &router,
        Method::POST,
        "/api/staff-scanner/config",
        Some(json!({ "enabled": true, "port": 0, "useHttps": true })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_ss, StatusCode::OK, "staff scanner enable failed: {ss_res}");
    let tls_json_path = root.join("staff-scanner-tls.json");
    let tls_disk = fs::read_to_string(&tls_json_path).expect("staff-scanner-tls.json written");
    assert!(
        tls_disk.contains("sealedPrivateKeyBase64"),
        "Staff scanner TLS file must store OS-sealed key: {tls_disk}"
    );
    assert!(
        !tls_disk.contains("BEGIN PRIVATE KEY") && !tls_disk.contains("BEGIN EC PRIVATE KEY"),
        "Staff scanner TLS file MUST NOT contain plaintext private key PEM!"
    );

    // 3. M5: Streaming Ed25519 Auto-Update download + safe Windows overwrite rename on repeat apply
    let installer_payload = vec![0x4Du8; 256 * 1024]; // 256 KB streamed payload
    let installer_sha = hex::encode(Sha256::digest(&installer_payload));
    let mut key_bytes = [0u8; 32];
    getrandom::getrandom(&mut key_bytes).unwrap();
    let signing_key = SigningKey::from_bytes(&key_bytes);
    let pub_pem = signing_key
        .verifying_key()
        .to_public_key_pem(ed25519_dalek::pkcs8::spki::der::pem::LineEnding::LF)
        .unwrap();

    // Serve installer & signed manifest on local ephemeral HTTP server
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let upd_port = listener.local_addr().unwrap().port();
    let download_url = format!("http://127.0.0.1:{upd_port}/RubeStockPOS-v9.9.9.exe");
    let mut manifest = SignedReleaseManifestDto {
        product: "RUBE-STOCK-POS".to_string(),
        version: "9.9.9".to_string(),
        published_at_iso: "2026-12-08T00:00:00Z".to_string(),
        download_url,
        sha256_hex: installer_sha.clone(),
        size_bytes: installer_payload.len() as u64,
        min_schema_version: 1,
        key_id: "rube-s3-test".to_string(),
        release_notes: SignedReleaseNotesDto {
            th: "เธญเธฑเธเน€เธ”เธ•เธชเธ•เธฃเธตเธกเธกเธดเนเธ".to_string(),
            lo: "เบญเบฑเบเป€เบ”เบ”".to_string(),
            en: "Streaming update".to_string(),
        },
        ed25519_signature_base64: String::new(),
    };
    let canonical = canonicalize_signed_release_manifest_for_signing(&manifest);
    let sig = signing_key.sign(canonical.as_bytes());
    manifest.ed25519_signature_base64 = STANDARD.encode(sig.to_bytes());
    let manifest_json = serde_json::to_string(&manifest).unwrap();
    let payload_arc = Arc::new(installer_payload);
    let manifest_arc = Arc::new(manifest_json);

    let upd_router = axum::Router::new()
        .route(
            "/manifest.json",
            axum::routing::get({
                let m = Arc::clone(&manifest_arc);
                move || {
                    let body = (*m).clone();
                    async move { (StatusCode::OK, [("content-type", "application/json")], body) }
                }
            }),
        )
        .route(
            "/RubeStockPOS-v9.9.9.exe",
            axum::routing::get({
                let p = Arc::clone(&payload_arc);
                move || {
                    let body = (*p).clone();
                    async move { (StatusCode::OK, body) }
                }
            }),
        );
    let upd_srv = tokio::spawn(async move {
        let _ = axum::serve(listener, upd_router).await;
    });

    let manifest_url = format!("http://127.0.0.1:{upd_port}/manifest.json");
    let updater = rube_app_server::auto_update::AutoUpdateService::new(
        Arc::clone(&state.engine),
        "4.0.0".to_string(),
        root.join("updates-staging"),
        Some(pub_pem),
        true,
        Arc::new(|| false),
        Arc::new(|label| Ok(format!("backup-{label}.rube.db"))),
    );

    // Apply twice -> 2nd apply MUST cleanly overwrite existing staged `.exe` on Windows!
    let res1 = updater
        .download_and_apply_update("USR-OWNER-01", Some(&manifest_url), true)
        .await
        .unwrap();
    assert_eq!(res1.verified_sha256_hex, installer_sha);
    let res2 = updater
        .download_and_apply_update("USR-OWNER-01", Some(&manifest_url), true)
        .await
        .unwrap();
    assert_eq!(res2.verified_sha256_hex, installer_sha);
    assert!(PathBuf::from(&res2.downloaded_installer_path).exists());
    upd_srv.abort();

    // 4. M3: Logout revokes session token persistently across full AppState restart!
    let (st_lo, _) = send_json(
        &router,
        Method::POST,
        "/api/auth/logout",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_lo, StatusCode::OK);

    // Shutdown old AppState and spin up a brand-new AppState from the same SQLCipher DB
    state.shutdown().await;
    drop(router);
    drop(state);

    let (reopened_engine, _) = bootstrap_sqlcipher_engine_with_keystore(
        &db_path,
        &keystore_path,
        2,
        PoolMemoryProfile::UltraLowSpec2Gb,
    )
    .expect("reopen SQLCipher");
    let mut opts2 = AppServerOptions::for_state_dir(root.clone());
    opts2.keystore_manifest_path = keystore_path;
    opts2.require_first_run_wizard = false;
    opts2.enforce_api_session_auth = true;
    opts2.enable_os_ups_polling = false;
    let state2 = AppState::new(reopened_engine, opts2);
    let router2 = build_core_pos_router(Arc::clone(&state2));

    let (st_after_restart, _) = send_json(
        &router2,
        Method::GET,
        "/api/auth/me",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(
        st_after_restart,
        StatusCode::UNAUTHORIZED,
        "Logged-out session token MUST remain revoked after restart!"
    );

    state2.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_h6_m4_l4_scanner_ascii_scale_plu_js_safe_int_and_bot_tag91_crc16() {
    // 1. H6: Full US-ANSI ASCII 32..=126 physical keycode decoding (2D QR / Code-128 immune to Thai layout)
    let qr_entries = [
        PhysicalKeyCodeEntry::with_shift("KeyH", false),
        PhysicalKeyCodeEntry::with_shift("KeyT", false),
        PhysicalKeyCodeEntry::with_shift("Semicolon", true),   // ':'
        PhysicalKeyCodeEntry::with_shift("Slash", false),      // '/'
        PhysicalKeyCodeEntry::with_shift("Equal", false),      // '='
        PhysicalKeyCodeEntry::with_shift("Equal", true),       // '+'
        PhysicalKeyCodeEntry::with_shift("Space", false),      // ' '
        PhysicalKeyCodeEntry::with_shift("BracketLeft", false),// '['
        PhysicalKeyCodeEntry::with_shift("BracketRight", true),// '}'
        PhysicalKeyCodeEntry::with_shift("Digit1", true),      // '!'
        PhysicalKeyCodeEntry::with_shift("Digit2", true),      // '@'
        PhysicalKeyCodeEntry::with_modifiers("KeyA", false, true), // CapsLock -> 'A'
        PhysicalKeyCodeEntry::with_modifiers("KeyB", true, true),  // Shift+CapsLock -> 'b'
    ];
    assert_eq!(
        decode_physical_key_codes_to_barcode(&qr_entries),
        "ht:/=+ [}!@Ab"
    );

    // H6: Strict Scale PLU matching blocks mid-barcode substring collision!
    assert!(matches_scale_barcode_plu("SKU-45", None, "00045"));
    assert!(matches_scale_barcode_plu("ALT-1", Some("88500045"), "00045"));
    assert!(matches_scale_barcode_plu("ALT-2", Some("2000045010004"), "00045"));
    assert!(
        !matches_scale_barcode_plu("RET-999", Some("8850004512345"), "00045"),
        "Commercial 13-digit barcode containing PLU as mid-substring MUST NOT collide!"
    );

    // 2. M4: JS_MAX_SAFE_INTEGER helper & DTO exact string fields + CASHIER redaction
    assert!(is_js_safe_i64(JS_MAX_SAFE_INTEGER));
    assert!(!is_js_safe_i64(JS_MAX_SAFE_INTEGER + 1));
    assert!(assert_js_safe_i64(JS_MAX_SAFE_INTEGER + 1).is_err());

    let (root, _db, _ks, state, router) = create_app_with_opts("m4_dto", |_| {});
    let owner_auth = pin_login(&router, "999999").await;
    let cashier_auth = pin_login(&router, "111111").await;

    let (st_rep, rep) = send_json(
        &router,
        Method::GET,
        "/api/reports?outletId=OUTLET-HQ",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_rep, StatusCode::OK);
    assert!(
        rep["valuationReport"]["totalWarehouseValuationSatangString"].is_string(),
        "InventoryValuationReportDto must include exact string companion field: {rep}"
    );
    assert_eq!(
        rep["valuationReport"]["totalWarehouseValuationExceedsJsSafeInt"],
        json!(false)
    );

    // CASHIER checkout must also redact `totalCogsMicroBahtString`!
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
    assert!(co["order"]["totalCogsMicroBaht"].is_null());
    assert!(co["order"]["totalCogsMicroBahtString"].is_null());

    // 3. L4: EMVCo TLV <= 99 byte guard + BOT Mini-QR Tag 91 CRC16 verification (including multi-tag `5102TH9104XXXX`)
    let oversized = "A".repeat(120);
    let formatted = format_emv_tlv("59", &oversized);
    assert_eq!(&formatted[0..4], "5999");
    assert_eq!(formatted.len(), 4 + 99);
    assert!(try_format_emv_tlv("59", &oversized).is_err());
    assert!(
        try_serialize_emvco_tlv_with_crc(&[EmvCoTlvNode {
            tag: "59".into(),
            value: oversized.clone(),
        }])
        .is_err(),
        "try_serialize_emvco_tlv_with_crc must reject values > 99 bytes"
    );

    let base_bot = "0033000600000101030040212BOTTAG91TEST";
    let with_tag91_prefix = format!("{base_bot}9104");
    let valid_crc = compute_crc16_ccitt_hex(&with_tag91_prefix);
    let valid_bot_tag91 = format!("{with_tag91_prefix}{valid_crc}");
    let corrupt_bot_tag91 = format!("{with_tag91_prefix}FFFF");

    // Multi-tag BOT Mini-QR (`...5102TH9104XXXX`) must validate Tag 91 CRC16 after Tag 51
    let multi_tag_prefix = "0033000600000101030040212BOTTAG5191015102TH9104";
    let multi_tag_valid = format!("{multi_tag_prefix}{}", compute_crc16_ccitt_hex(multi_tag_prefix));
    let multi_tag_corrupt = format!("{multi_tag_prefix}0000");
    let trailing_garbage = "0033000600000101030040212BOTGARBAGE01GARBAGE";

    let mut used = HashSet::new();
    let ok_res = verify_offline_bot_slip_mini_qr(
        &valid_bot_tag91,
        6500,
        &mut used,
        VerifyBotSlipOptions::default(),
    );
    assert!(ok_res.valid_format, "Valid BOT Tag 91 CRC16 must pass: {ok_res:?}");

    let bad_res = verify_offline_bot_slip_mini_qr(
        &corrupt_bot_tag91,
        6500,
        &mut used,
        VerifyBotSlipOptions::default(),
    );
    assert!(!bad_res.valid_format, "Corrupted BOT Tag 91 CRC16 must fail");

    let multi_ok = verify_offline_bot_slip_mini_qr(
        &multi_tag_valid,
        6500,
        &mut used,
        VerifyBotSlipOptions::default(),
    );
    assert!(multi_ok.valid_format, "Valid multi-tag BOT 5102TH9104 CRC16 must pass: {multi_ok:?}");

    let multi_bad = verify_offline_bot_slip_mini_qr(
        &multi_tag_corrupt,
        6500,
        &mut used,
        VerifyBotSlipOptions::default(),
    );
    assert!(!multi_bad.valid_format, "Corrupted multi-tag BOT 5102TH9104 CRC16 must fail");

    let garbage_res = verify_offline_bot_slip_mini_qr(
        trailing_garbage,
        6500,
        &mut used,
        VerifyBotSlipOptions::default(),
    );
    assert!(!garbage_res.valid_format, "Malformed trailing bytes after BOT Tag 00 must fail");

    // Checkout endpoint also rejects corrupted BOT Tag 91 CRC16 (both direct & multi-tag)
    for bad_slip in [&corrupt_bot_tag91, &multi_tag_corrupt] {
        let (st_bad_crc, _) = send_json(
            &router,
            Method::POST,
            "/api/pos/checkout",
            Some(json!({
                "outletId": "OUTLET-HQ",
                "paymentMethod": "PROMPTPAY_QR",
                "slipTransRefRaw": bad_slip,
                "lines": [{ "variantId": "VAR-CAFE-MILKTEA", "quantityMilli": 1000, "unitPriceSatang": 6500 }]
            })),
            &[("authorization", &owner_auth)],
        )
        .await;
        assert_eq!(st_bad_crc, StatusCode::BAD_REQUEST);
    }

    // Valid multi-tag BOT 5102TH9104<CRC> succeeds on /api/pos/checkout
    let (st_multi_ok, multi_co_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "PROMPTPAY_QR",
            "slipTransRefRaw": multi_tag_valid,
            "lines": [{ "variantId": "VAR-CAFE-MILKTEA", "quantityMilli": 1000, "unitPriceSatang": 6500 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_multi_ok, StatusCode::OK, "Valid multi-tag BOT Mini-QR checkout failed: {multi_co_res}");

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_sprint_a_contracts_rbac_redaction_and_demo_pin_hardening() {
    let (root, _db_path, _ks, state, router) = create_app_with_opts("sprint_a_e2e", |_| {});
    let owner_auth = pin_login(&router, "999999").await;
    let cashier_auth = pin_login(&router, "111111").await;
    let wh_auth = pin_login(&router, "222222").await;

    // CRIT-04: Frontend flat payload + packedBitmapBase64 succeeds and returns all UI telemetry fields!
    let dummy_bmp = base64::engine::general_purpose::STANDARD.encode(vec![0xFFu8; 40 * 8]);
    let (st_lbl, lbl_res) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/print-barcode-labels",
        Some(json!({
            "targetMode": "TSPL_LAN_9100",
            "tcpHost": "192.168.1.220",
            "tcpPort": 9100,
            "gapMm": 3,
            "dryRun": true,
            "frames": [{
                "packedBitmapBase64": dummy_bmp,
                "widthPx": 320,
                "heightPx": 8,
                "labelWidthMm": 40,
                "labelHeightMm": 30,
                "copies": 2
            }]
        })),
        &[("authorization", &wh_auth)],
    )
    .await;
    assert_eq!(st_lbl, StatusCode::OK, "CRIT-04 print-barcode-labels failed: {lbl_res}");
    assert_eq!(lbl_res["protocol"], json!("TSPL"));
    assert_eq!(lbl_res["totalItemsCount"], json!(1));
    assert_eq!(lbl_res["totalLabelsCount"], json!(2));
    assert_eq!(lbl_res["transportMode"], json!("DRY_RUN"));
    assert_eq!(lbl_res["dispatchedToHardware"], json!(false));
    assert!(lbl_res["wireByteLength"].as_u64().unwrap_or(0) > 0);
    assert_eq!(lbl_res["bytesWritten"], json!(0));

    // R4-H01: BOM preview honors qtyMilli alias (3x scaling vs 1x)
    let (st_bom1, bom1) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/bom-preview",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-CAFE-MILKTEA",
            "qtyMilli": 1000,
            "selectedModifierIds": []
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_bom1, StatusCode::OK, "bom1 failed: {bom1}");
    let (st_bom3, bom3) = send_json(
        &router,
        Method::POST,
        "/api/warehouse/bom-preview",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "compositeVariantId": "VAR-CAFE-MILKTEA",
            "qtyMilli": 3000,
            "selectedModifierIds": []
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_bom3, StatusCode::OK, "bom3 failed: {bom3}");
    let cogs1 = bom1["totalCogsMicroBaht"]
        .as_i64()
        .or_else(|| bom1["totalRecipeCogsMicroBaht"].as_i64())
        .unwrap_or_else(|| panic!("Missing totalCogsMicroBaht in bom1: {bom1}"));
    let cogs3 = bom3["totalCogsMicroBaht"]
        .as_i64()
        .or_else(|| bom3["totalRecipeCogsMicroBaht"].as_i64())
        .unwrap_or_else(|| panic!("Missing totalCogsMicroBaht in bom3: {bom3}"));
    assert_eq!(cogs3, cogs1 * 3);

    // R4-H02: KDS includeServed query param is respected
    let (st_co, _) = send_json(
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
    assert_eq!(st_co, StatusCode::OK);
    let (st_kds1, kds1) = send_json(
        &router,
        Method::GET,
        "/api/kds/tickets?outletId=OUTLET-HQ",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_kds1, StatusCode::OK);
    let kds_id = kds1["tickets"][0]["kitchenOrderId"].as_str().unwrap().to_string();
    let kds_seq = kds1["tickets"][0]["sequenceId"].as_i64().unwrap_or(1);
    let (st_serve, serve_res) = send_json(
        &router,
        Method::POST,
        "/api/kds/acknowledge",
        Some(json!({
            "terminalId": "POS-TERM-01",
            "kitchenOrderId": kds_id,
            "newStatus": "SERVED",
            "ackedSequenceId": kds_seq
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_serve, StatusCode::OK, "kds ack failed: {serve_res}");
    let (_, kds_active) = send_json(
        &router,
        Method::GET,
        "/api/kds/tickets?outletId=OUTLET-HQ&includeServed=false",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    let (_, kds_all) = send_json(
        &router,
        Method::GET,
        "/api/kds/tickets?outletId=OUTLET-HQ&includeServed=true",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(kds_active["tickets"].as_array().unwrap().len(), 0);
    assert!(kds_all["tickets"].as_array().unwrap().len() >= 1);

    // R3-H01: POST /api/settings/locale unauthenticated MUST fail HTTP 401
    let (st_loc_401, _) = send_json(
        &router,
        Method::POST,
        "/api/settings/locale",
        Some(json!({ "uiLocale": "en" })),
        &[],
    )
    .await;
    assert_eq!(st_loc_401, StatusCode::UNAUTHORIZED);

    // R3-H02: GET /api/qr-ordering/brand-preview requires Owner/Manager auth (401 anon, 403 cashier, 200 owner)
    let (st_bp_401, _) = send_json(&router, Method::GET, "/api/qr-ordering/brand-preview", None, &[]).await;
    assert_eq!(st_bp_401, StatusCode::UNAUTHORIZED);
    let (st_bp_403, _) = send_json(
        &router,
        Method::GET,
        "/api/qr-ordering/brand-preview",
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_bp_403, StatusCode::FORBIDDEN);
    let (st_bp_200, _) = send_json(
        &router,
        Method::GET,
        "/api/qr-ordering/brand-preview",
        None,
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_bp_200, StatusCode::OK);

    // R3-H03: Bootstrap redacts Wi-Fi password, Staff pairingCode, USB backup & Cloud for non-privileged roles
    let _ = send_json(
        &router,
        Method::POST,
        "/api/qr-ordering/config",
        Some(json!({ "wifiSsid": "RubeGuest", "wifiPassword": "SuperSecretWifi99" })),
        &[("authorization", &owner_auth)],
    )
    .await;
    let (_, boot_cashier) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(boot_cashier["qrOrderingConfig"]["wifiPassword"], json!(""));
    assert_eq!(boot_cashier["staffScannerStatus"]["pairingCode"], json!(""));
    assert!(boot_cashier["usbBackupConfig"].is_null());
    assert!(boot_cashier["cloudCompanionStatus"].is_null());

    let (_, boot_wh) = send_json(
        &router,
        Method::GET,
        "/api/bootstrap",
        None,
        &[("authorization", &wh_auth)],
    )
    .await;
    assert_eq!(boot_wh["qrOrderingConfig"]["wifiPassword"], json!(""));
    assert_eq!(boot_wh["qrTableSessions"].as_array().unwrap().len(), 0);
    assert!(boot_wh["usbBackupConfig"].is_null());

    // R3-H08: Open shift Z-report for CASHIER redacts netSalesTotalSatang & non-cash totals too!
    let active_shift_id = boot_cashier["activeShift"]["id"].as_str().unwrap();
    let (st_z, z_cashier) = send_json(
        &router,
        Method::GET,
        &format!("/api/reports/z-report?shiftId={active_shift_id}"),
        None,
        &[("authorization", &cashier_auth)],
    )
    .await;
    assert_eq!(st_z, StatusCode::OK);
    assert!(z_cashier["zReport"]["expectedCashSatang"].is_null());
    assert!(z_cashier["zReport"]["netSalesTotalSatang"].is_null());
    assert!(z_cashier["zReport"]["promptPayQrSalesSatang"].is_null());
    assert!(z_cashier["zReport"]["grossSalesSatang"].is_null());

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);

    // R1-H04: Fresh onboarding with loadDemoSampleCatalog=true (TH) deactivates demo staff PINs (111111/222222)
    let (root2, _db2, _ks2, state2, router2) = create_app_with_opts("sprint_a_onboard_demo", |o| {
        o.require_first_run_wizard = true;
    });
    let (st_ob, ob_res) = send_json(
        &router2,
        Method::POST,
        "/api/onboarding/complete",
        Some(json!({
            "storeName": "Real Shop TH",
            "countryCode": "TH",
            "promptPayId": "0812345678",
            "businessProfile": "HYBRID",
            "ownerUsername": "boss",
            "ownerDisplayName": "Boss",
            "ownerPin": "842195",
            "recoveryPassphrase": "alpha-bravo-charlie-delta-echo-foxtrot",
            "loadDemoSampleCatalog": true
        })),
        &[],
    )
    .await;
    assert_eq!(st_ob, StatusCode::OK, "onboarding failed: {ob_res}");
    let (st_demo_cashier, _) = send_json(
        &router2,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "111111" })),
        &[],
    )
    .await;
    assert_eq!(
        st_demo_cashier,
        StatusCode::UNAUTHORIZED,
        "Demo cashier PIN 111111 MUST be deactivated after real onboarding"
    );
    let (st_demo_wh, _) = send_json(
        &router2,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "222222" })),
        &[],
    )
    .await;
    assert_eq!(
        st_demo_wh,
        StatusCode::UNAUTHORIZED,
        "Demo warehouse PIN 222222 MUST be deactivated after real onboarding"
    );
    let (st_real_owner, _) = send_json(
        &router2,
        Method::POST,
        "/api/auth/pin-login",
        Some(json!({ "pin": "842195" })),
        &[],
    )
    .await;
    assert_eq!(st_real_owner, StatusCode::OK);

    state2.shutdown().await;
    let _ = fs::remove_dir_all(&root2);
}

#[tokio::test]
async fn test_sprint_b_spooler_requeue_bounded_history_cluster_replication_and_cloud_ssrf() {
    use rube_app_server::auto_update::embedded_release_public_key_pem;
    use rube_app_server::cloud_sync::is_allowed_cloud_api_url;
    use rube_hal_drivers::printer::spooler_queue::MAX_COMPLETED_PRINT_HISTORY;

    // R3-H06: Cloud Sync SSRF & allowlist + synced Ed25519 release public key
    assert!(is_allowed_cloud_api_url("https://asia-southeast1-rube-pos-app.cloudfunctions.net", false).is_ok());
    assert!(is_allowed_cloud_api_url("https://rubepos.com/api/cloud", false).is_ok());
    assert!(is_allowed_cloud_api_url("https://attacker.example/api", false).is_err());
    assert!(is_allowed_cloud_api_url("https://192.168.1.10/api", false).is_err());
    assert!(is_allowed_cloud_api_url("https://169.254.169.254/latest/meta-data", false).is_err());
    assert!(is_allowed_cloud_api_url("https://user:pass@rubepos.com/api", false).is_err());
    assert!(is_allowed_cloud_api_url("http://127.0.0.1:8080", false).is_err());
    assert!(is_allowed_cloud_api_url("http://127.0.0.1:8080", true).is_ok());
    assert!(embedded_release_public_key_pem().contains("MCowBQYDK2VwAyEAkc17N1iMwVTaBW/9HyS7g6+/ymTknGkhC3rmFc4nAUg="));

    let (root, _db, _ks, state, router) = create_app_with_opts("sprint_b_e2e", |_| {});
    let owner_auth = pin_login(&router, "999999").await;

    // R2-H02: Spooler completed_history is bounded at MAX_COMPLETED_PRINT_HISTORY (50) and strips bitmap bytes
    let dummy_bmp = STANDARD.encode(vec![0xAAu8; 72 * 8]);
    for i in 0..60 {
        let (st, _) = send_json(
            &router,
            Method::POST,
            "/api/hal/print-canvas-raster",
            Some(json!({
                "packedBitmapBase64": dummy_bmp,
                "widthPx": 576,
                "heightPx": 8,
                "receiptNumber": format!("RC-HIST-{i}")
            })),
            &[("authorization", &owner_auth)],
        )
        .await;
        assert_eq!(st, StatusCode::OK);
    }
    let hist = state.printer_spooler.get_completed_print_history();
    assert_eq!(hist.len(), MAX_COMPLETED_PRINT_HISTORY);
    assert!(
        hist.iter()
            .all(|j| j.rendered_job.packets.is_empty() && j.rendered_job.wire_payload_bytes.is_empty()),
        "R2-H02: Completed history entries MUST strip heavy bitmap packets and wire bytes"
    );

    // R2-H01: Failed hardware dispatch on print-canvas-raster MUST re-queue into pending_queue!
    let (st_cfg, _) = send_json(
        &router,
        Method::POST,
        "/api/printer/config",
        Some(json!({
            "mode": "WINDOWS_RAW_USB",
            "windowsPrinterName": "__NONEXISTENT_SPRINT_B_PRINTER__",
            "paperWidthMm": 80
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_cfg, StatusCode::OK);
    let (st_fail_prn, prn_res) = send_json(
        &router,
        Method::POST,
        "/api/hal/print-canvas-raster",
        Some(json!({
            "packedBitmapBase64": dummy_bmp,
            "widthPx": 576,
            "heightPx": 8,
            "receiptNumber": "RC-REQUEUE-1"
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_fail_prn, StatusCode::OK);
    assert_eq!(prn_res["hardwareOutcome"]["dispatchedToHardware"], json!(false));
    assert_eq!(prn_res["hardwareOutcome"]["queued"], json!(true));
    assert_eq!(
        state.printer_spooler.get_pending_queue_length(),
        1,
        "R2-H01: Failed hardware print MUST be re-queued into spooler pending_queue"
    );

    // R3-H04: Enabling LAN cluster mode and performing checkout emits logical replication frames!
    state.cluster_coordinator.enable_multi_terminal_lan_cluster();
    let seq_before = state.cluster_coordinator.get_global_tx_seq();
    let (st_co, co_res) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "cashTenderedSatang": 10000,
            "lines": [{ "variantId": "VAR-CAFE-MILKTEA", "quantityMilli": 1000, "unitPriceSatang": 6500 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_co, StatusCode::OK, "checkout failed: {co_res}");
    let frames = state
        .cluster_coordinator
        .get_missing_logical_tx_frames_since(seq_before);
    assert!(
        frames.iter().any(|f| f.tx_type == "SALE_CHECKOUT"),
        "R3-H04: POS checkout in cluster mode MUST emit SALE_CHECKOUT logical replication frame"
    );

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}

#[tokio::test]
async fn test_sprint_de_paper_width_precommit_hal_ssrf_and_cluster_pin_autoclose() {
    let (root, _db, _ks, state, router) = create_app_with_opts("sprint_de_http", |_| {});
    let owner_auth = pin_login(&router, "999999").await;

    // 1. R2-M06: Invalid paperWidthPx MUST fail HTTP 400 BEFORE committing checkout!
    let orders_before = state
        .ipc
        .list_recent_sales_orders("OUTLET-HQ", 50)
        .unwrap()
        .len();
    let (st_bad_pw, bad_pw_body) = send_json(
        &router,
        Method::POST,
        "/api/pos/checkout",
        Some(json!({
            "outletId": "OUTLET-HQ",
            "paymentMethod": "CASH",
            "cashTenderedSatang": 10000,
            "paperWidthPx": 999,
            "lines": [{ "variantId": "VAR-CAFE-MILKTEA", "quantityMilli": 1000, "unitPriceSatang": 6500 }]
        })),
        &[("authorization", &owner_auth)],
    )
    .await;
    assert_eq!(st_bad_pw, StatusCode::BAD_REQUEST, "expected 400: {bad_pw_body}");
    let orders_after = state
        .ipc
        .list_recent_sales_orders("OUTLET-HQ", 50)
        .unwrap()
        .len();
    assert_eq!(
        orders_before, orders_after,
        "R2-M06: Rejected paperWidthPx must NOT commit a sales order"
    );

    // 2. R2-M01: HAL TCP printer transport directly enforces RFC1918 + allowed printer port SSRF guard
    let pub_ip_err = rube_hal_drivers::printer::tcp_9100::send_raw_bytes_over_tcp_9100(
        "8.8.8.8",
        9100,
        b"TEST",
        1000,
    )
    .expect_err("HAL tcp_9100 must reject public IP");
    assert!(pub_ip_err.contains("RFC1918") || pub_ip_err.contains("SSRF"), "got: {pub_ip_err}");
    let bad_port_err = rube_hal_drivers::printer::tcp_9100::send_raw_bytes_over_tcp_9100(
        "192.168.1.50",
        22,
        b"TEST",
        1000,
    )
    .expect_err("HAL tcp_9100 must reject non-printer port 22");
    assert!(bad_port_err.contains("9100") || bad_port_err.contains("SSRF"), "got: {bad_port_err}");

    // 3. R3-M01: Cluster Pairing PIN auto-closes after 5 failed attempts
    state.cluster_coordinator.enable_multi_terminal_lan_cluster();
    let pin = state
        .cluster_coordinator
        .open_pairing_window_with_6_digit_pin(None)
        .unwrap();
    let wrong_pin = if pin == "000000" { "111111" } else { "000000" };
    for _ in 0..5 {
        let _ = state.cluster_coordinator.pair_follower_terminal_with_pin(
            rube_cluster_gateway::lan_cluster_coordinator::PairFollowerTerminalInput {
                submitted_pin: wrong_pin.to_string(),
                follower_terminal_id: "TERM-BRUTE-01".to_string(),
                terminal_name: "Brute Tester".to_string(),
                role: rube_cluster_gateway::lan_cluster_coordinator::ClusterFollowerRole::FollowerPos,
                ip_address: "192.168.1.99".to_string(),
            },
        );
    }
    let after_lockout = state.cluster_coordinator.pair_follower_terminal_with_pin(
        rube_cluster_gateway::lan_cluster_coordinator::PairFollowerTerminalInput {
            submitted_pin: pin,
            follower_terminal_id: "TERM-LEGIT-02".to_string(),
            terminal_name: "Legit POS".to_string(),
            role: rube_cluster_gateway::lan_cluster_coordinator::ClusterFollowerRole::FollowerPos,
            ip_address: "192.168.1.100".to_string(),
        },
    );
    assert!(
        after_lockout.is_err(),
        "R3-M01: Even the real PIN must be rejected after 5 failed pairing attempts auto-close the window"
    );

    state.shutdown().await;
    let _ = fs::remove_dir_all(&root);
}
