//! Phase 3 Cluster Gateway Integration & Split-Brain Fencing Tests (`phase3_cluster_invariants.rs`)

use rube_cluster_gateway::ipc_router::NetworkOperatingMode;
use rube_cluster_gateway::{
    ClusterFollowerRole, ClusterNodeRoleState, LanClusterCoordinator, LanClusterCoordinatorOptions,
    LocalIpcBridge, PairFollowerTerminalInput,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use rube_core_engine::repositories::catalog_modifiers::UpsertCategoryInput;
use rube_core_engine::repositories::types::FirstRunOnboardingInput;
use rube_core_engine::CoreEngine;
use rube_shared_contracts::currency::{CountryCode, LocaleCode};
use rube_shared_contracts::{BusinessProfile, TaxMode};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

const TEST_HEX_KEY_64: &str =
    "0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF0123456789ABCDEF";

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let p = std::env::temp_dir().join(format!(
            "rube_pos_p3_{prefix}_{}_{nanos}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Self(p)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn setup_onboarded_engine(dir: &TempDirGuard) -> Arc<CoreEngine> {
    let engine = CoreEngine::open_with_os_sealer(
        dir.0.join("cluster.rube.db"),
        TEST_HEX_KEY_64,
        2,
        PoolMemoryProfile::Standard4GbPlus,
    )
    .expect("open cluster engine");
    engine
        .initialize_first_run_onboarding(FirstRunOnboardingInput {
            business_profile: BusinessProfile::Hybrid,
            country_code: Some(CountryCode::Th),
            ui_locale: Some(LocaleCode::Th),
            receipt_locale: Some(LocaleCode::Th),
            vat_rate_bps: None,
            default_tax_mode: Some(TaxMode::Inclusive),
            cash_rounding_step_major: None,
            scale_price_embedded_multiplier: None,
            store_name: "Cluster Test Store".to_string(),
            store_address: None,
            tax_id: "0105566001234".to_string(),
            branch_code: "00000".to_string(),
            rd_pos_reg_no: "RD-POS-01".to_string(),
            prompt_pay_id: "0105566001234".to_string(),
            lao_qr_static_template: None,
            lao_qr_verification_policy: None,
            fx_rates: None,
            owner_display_name: "Owner".to_string(),
            owner_username: Some("owner".to_string()),
            owner_pin: "999999".to_string(),
            load_demo_sample_catalog: false,
            opening_cash_satang: 100_000,
        })
        .expect("onboard");
    Arc::new(engine)
}

#[test]
fn test_cluster_mtls_pairing_logical_replication_failover_and_split_brain_quarantine() {
    let dir = TempDirGuard::new("cluster_e2e");
    let engine = setup_onboarded_engine(&dir);

    let coord = Arc::new(LanClusterCoordinator::new(
        engine.clone(),
        LanClusterCoordinatorOptions::default(),
    ));
    let bridge = LocalIpcBridge::new(engine.clone(), Some(coord.clone()));

    // 1. Default standalone mode binds 0 TCP ports; opt-in enables LAN cluster
    assert_eq!(
        coord.get_operating_mode(),
        NetworkOperatingMode::StandaloneIpcOnly
    );
    assert!(!coord.should_bind_tcp_listener());
    coord.enable_multi_terminal_lan_cluster();
    assert!(coord.should_bind_tcp_listener());

    // 2. mDNS advertisement & DHCP IP change resilience
    let pkt1 = coord.build_mdns_leader_advertisement("192.168.1.50", 3001);
    let parsed1 = LanClusterCoordinator::parse_mdns_leader_advertisement(&pkt1).unwrap();
    assert_eq!(parsed1.endpoint_url, "https://192.168.1.50:3001");
    assert_eq!(parsed1.cluster_epoch, 1);

    let pkt2 = coord.build_mdns_leader_advertisement("192.168.1.222", 3001);
    let parsed2 = LanClusterCoordinator::parse_mdns_leader_advertisement(&pkt2).unwrap();
    assert_eq!(parsed2.endpoint_url, "https://192.168.1.222:3001");

    // 3. 6-digit Pairing PIN -> real X.509 ECDSA P-256 cert + single-use PIN consumption
    let pin = coord.open_pairing_window_with_6_digit_pin(None).unwrap();
    assert_eq!(pin.len(), 6);
    assert!(pin.bytes().all(|b| b.is_ascii_digit()));

    let paired = coord
        .pair_follower_terminal_with_pin(PairFollowerTerminalInput {
            submitted_pin: pin.clone(),
            follower_terminal_id: "POS-TERM-02".to_string(),
            terminal_name: "Counter 2 Standby".to_string(),
            role: ClusterFollowerRole::FollowerPos,
            ip_address: "192.168.1.51".to_string(),
        })
        .expect("pair follower with valid PIN");
    assert_eq!(paired.client_cert_fingerprint_sha256.len(), 64);
    assert!(paired.cert_pem.contains("BEGIN CERTIFICATE"));
    assert!(paired.ca_cert_pem.contains("BEGIN CERTIFICATE"));

    // Reusing consumed PIN MUST fail HTTP 401
    let reuse_err = coord
        .pair_follower_terminal_with_pin(PairFollowerTerminalInput {
            submitted_pin: pin,
            follower_terminal_id: "POS-TERM-03".to_string(),
            terminal_name: "Rogue".to_string(),
            role: ClusterFollowerRole::FollowerPos,
            ip_address: "192.168.1.99".to_string(),
        })
        .expect_err("consumed PIN must reject reuse");
    assert!(reuse_err.contains("HTTP 401"), "got: {reuse_err}");

    // 4. Logical TX stream replication & gap recovery
    let f1 = coord
        .record_and_replicate_logical_tx("SALE_CHECKOUT", "ORD-001", &["POS-TERM-02".to_string()])
        .unwrap();
    let f2 = coord
        .record_and_replicate_logical_tx("SALE_CHECKOUT", "ORD-002", &[])
        .unwrap();
    assert_eq!(f1.global_tx_seq, 1);
    assert_eq!(f2.global_tx_seq, 2);
    let missed = coord.get_missing_logical_tx_frames_since(1);
    assert_eq!(missed.len(), 1);
    assert_eq!(missed[0].reference_id, "ORD-002");

    // 5. Bridge write succeeds while ACTIVE_LEADER
    bridge
        .upsert_category(UpsertCategoryInput {
            id: Some("CAT-CL-1".to_string()),
            name: "Before Quarantine".to_string(),
            display_color: None,
            kitchen_station: None,
            sort_order: Some(1),
        })
        .expect("write allowed on active leader");
    assert!(bridge.total_writes_routed() >= 1);

    // 6. Failover promotion increments epoch to 2
    let promo = coord
        .promote_warm_standby_to_leader(Some("POS-TERM-01"))
        .expect("promote");
    assert_eq!(promo.new_cluster_epoch, 2);

    // 7. Peer leader with colliding/higher epoch triggers Split-Brain READ_ONLY_QUARANTINE
    let new_state = coord
        .observe_peer_leader_epoch("POS-TERM-02", 3)
        .expect("observe higher peer epoch");
    assert_eq!(new_state, ClusterNodeRoleState::ReadOnlyQuarantine);
    assert_eq!(coord.get_current_epoch(), 3);

    // Bridge writes MUST now fail with HTTP 423 Locked while reads remain available
    let locked_err = bridge
        .upsert_category(UpsertCategoryInput {
            id: Some("CAT-CL-2".to_string()),
            name: "Blocked During Split-Brain".to_string(),
            display_color: None,
            kitchen_station: None,
            sort_order: Some(2),
        })
        .expect_err("quarantined leader must block writes");
    assert!(locked_err.contains("HTTP 423"), "got: {locked_err}");
    assert!(!bridge.list_categories().unwrap().is_empty());

    // Self-promotion while quarantined MUST fail
    assert!(coord.promote_warm_standby_to_leader(None).is_err());

    // Audit log MUST contain SPLIT_BRAIN_EPOCH_QUARANTINE
    let logs = bridge.list_security_audit_logs(20).unwrap();
    assert!(
        logs.iter()
            .any(|l| l.event_type == "SPLIT_BRAIN_EPOCH_QUARANTINE"),
        "expected SPLIT_BRAIN_EPOCH_QUARANTINE audit entry"
    );
}
