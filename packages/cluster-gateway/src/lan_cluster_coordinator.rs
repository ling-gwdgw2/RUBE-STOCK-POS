//! Opt-In mTLS LAN Cluster Coordinator, mDNS Discovery & Epoch-Fenced Replicator
//! (`lan_cluster_coordinator.rs`)
//!
//! Enforces `ARCHITECTURE.md` Section 3.1.2 & Section 7:
//! 1. Zero-Port Standalone Isolation (`STANDALONE_IPC_ONLY` binds 0 TCP ports) vs Opt-In LAN Cluster
//! 2. mDNS `_rube-pos._tcp.local.` Discovery resilient to router DHCP IP changes
//! 3. Internal Root CA + 6-Digit Pairing PIN issuing real X.509 ECDSA P-256 terminal certs pinned in SQLCipher `pos_terminals`
//! 4. Logical Transaction Stream (`global_tx_seq`) immune to `PRAGMA wal_checkpoint(TRUNCATE);`
//! 5. `cluster_epoch` Fencing Tokens that quarantine stale Leaders into `READ_ONLY_QUARANTINE` on reconnect.

use crate::ipc_router::NetworkOperatingMode;
use crate::mdns_discovery::{format_mdns_txt_record, MDNS_SERVICE_TYPE};
use crate::mtls_ca::{validate_pairing_pin_format, InternalClusterCa};
use rube_core_engine::CoreEngine;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ClusterNodeRoleState {
    ActiveLeader,
    WarmStandbyFollower,
    ReadOnlyQuarantine,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ClusterFollowerRole {
    FollowerPos,
    FollowerKds,
}

impl ClusterFollowerRole {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::FollowerPos => "FOLLOWER_POS",
            Self::FollowerKds => "FOLLOWER_KDS",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MdnsServicePacket {
    pub service_type: String,
    pub ip_address: String,
    pub port: u16,
    pub txt_records: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ParsedMdnsEndpoint {
    pub outlet_id: String,
    pub leader_id: String,
    pub cluster_epoch: u64,
    pub endpoint_url: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogicalTransactionFrame {
    pub global_tx_seq: u64,
    pub cluster_epoch: u64,
    pub leader_terminal_id: String,
    pub tx_type: String,
    pub reference_id: String,
    pub committed_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedFollowerCertificate {
    pub terminal_id: String,
    pub terminal_name: String,
    pub outlet_id: String,
    pub role: ClusterFollowerRole,
    pub cluster_epoch: u64,
    pub client_cert_fingerprint_sha256: String,
    pub cert_pem: String,
    pub private_key_pem: String,
    pub ca_cert_pem: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairFollowerTerminalInput {
    pub submitted_pin: String,
    pub follower_terminal_id: String,
    pub terminal_name: String,
    pub role: ClusterFollowerRole,
    pub ip_address: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LeaderPromotionOutcome {
    pub new_leader_terminal_id: String,
    pub new_cluster_epoch: u64,
}

#[derive(Debug, Clone)]
pub struct LanClusterCoordinatorOptions {
    pub outlet_id: String,
    pub terminal_id: String,
    pub mode: NetworkOperatingMode,
    pub initial_role_state: ClusterNodeRoleState,
    pub initial_epoch: u64,
}

impl Default for LanClusterCoordinatorOptions {
    fn default() -> Self {
        Self {
            outlet_id: "OUTLET-HQ".to_string(),
            terminal_id: "POS-TERM-01".to_string(),
            mode: NetworkOperatingMode::StandaloneIpcOnly,
            initial_role_state: ClusterNodeRoleState::ActiveLeader,
            initial_epoch: 1,
        }
    }
}

struct CoordinatorInner {
    terminal_id: String,
    mode: NetworkOperatingMode,
    role_state: ClusterNodeRoleState,
    current_epoch: u64,
    global_tx_seq: u64,
    active_pairing_pin: Option<String>,
    logical_tx_log: Vec<LogicalTransactionFrame>,
    ca: Option<InternalClusterCa>,
}

pub struct LanClusterCoordinator {
    engine: Arc<CoreEngine>,
    outlet_id: String,
    inner: Mutex<CoordinatorInner>,
}

fn current_epoch_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!("unix:{secs}")
}

fn generate_csprng_6_digit_pin() -> Result<String, String> {
    let mut rnd = [0u8; 4];
    getrandom::getrandom(&mut rnd).map_err(|e| format!("CSPRNG failed: {e}"))?;
    let val = 100_000 + (u32::from_le_bytes(rnd) % 900_000);
    Ok(format!("{val:06}"))
}

impl LanClusterCoordinator {
    pub fn new(engine: Arc<CoreEngine>, options: LanClusterCoordinatorOptions) -> Self {
        Self {
            engine,
            outlet_id: options.outlet_id,
            inner: Mutex::new(CoordinatorInner {
                terminal_id: options.terminal_id,
                mode: options.mode,
                role_state: options.initial_role_state,
                current_epoch: options.initial_epoch.max(1),
                global_tx_seq: 0,
                active_pairing_pin: None,
                logical_tx_log: Vec::new(),
                ca: None,
            }),
        }
    }

    pub fn get_operating_mode(&self) -> NetworkOperatingMode {
        self.inner.lock().expect("cluster lock").mode
    }

    pub fn enable_multi_terminal_lan_cluster(&self) {
        self.inner.lock().expect("cluster lock").mode =
            NetworkOperatingMode::MultiTerminalLanCluster;
    }

    pub fn should_bind_tcp_listener(&self) -> bool {
        self.get_operating_mode() == NetworkOperatingMode::MultiTerminalLanCluster
    }

    pub fn get_role_state(&self) -> ClusterNodeRoleState {
        self.inner.lock().expect("cluster lock").role_state
    }

    pub fn get_current_epoch(&self) -> u64 {
        self.inner.lock().expect("cluster lock").current_epoch
    }

    pub fn get_terminal_id(&self) -> String {
        self.inner.lock().expect("cluster lock").terminal_id.clone()
    }

    pub fn get_global_tx_seq(&self) -> u64 {
        self.inner.lock().expect("cluster lock").global_tx_seq
    }

    /// Enforces Epoch Fencing before executing any write on a Leader node.
    pub fn assert_write_allowed_on_leader(&self) -> Result<(), String> {
        let g = self.inner.lock().expect("cluster lock");
        match g.role_state {
            ClusterNodeRoleState::ActiveLeader => Ok(()),
            ClusterNodeRoleState::ReadOnlyQuarantine => Err(format!(
                "HTTP 423 Locked: Terminal {} is in READ_ONLY_QUARANTINE due to Split-Brain Epoch Fencing (epoch={})",
                g.terminal_id, g.current_epoch
            )),
            ClusterNodeRoleState::WarmStandbyFollower => Err(format!(
                "HTTP 403 Forbidden: Terminal {} is not ACTIVE_LEADER (state=WARM_STANDBY_FOLLOWER)",
                g.terminal_id
            )),
        }
    }

    pub fn build_mdns_leader_advertisement(&self, ip_address: &str, port: u16) -> MdnsServicePacket {
        let g = self.inner.lock().expect("cluster lock");
        MdnsServicePacket {
            service_type: MDNS_SERVICE_TYPE.to_string(),
            ip_address: ip_address.to_string(),
            port,
            txt_records: format_mdns_txt_record(&self.outlet_id, &g.terminal_id, g.current_epoch),
        }
    }

    pub fn parse_mdns_leader_advertisement(
        packet: &MdnsServicePacket,
    ) -> Result<ParsedMdnsEndpoint, String> {
        let mut outlet_id = String::new();
        let mut leader_id = String::new();
        let mut cluster_epoch: u64 = 0;

        for entry in &packet.txt_records {
            if let Some((k, v)) = entry.split_once('=') {
                match k.trim() {
                    "outlet_id" => outlet_id = v.trim().to_string(),
                    "leader_id" => leader_id = v.trim().to_string(),
                    "epoch" => cluster_epoch = v.trim().parse::<u64>().unwrap_or(0),
                    _ => {}
                }
            }
        }
        if outlet_id.is_empty() || leader_id.is_empty() || cluster_epoch < 1 {
            return Err("Malformed mDNS _rube-pos._tcp.local. TXT record".to_string());
        }
        Ok(ParsedMdnsEndpoint {
            outlet_id,
            leader_id,
            cluster_epoch,
            endpoint_url: format!("https://{}:{}", packet.ip_address, packet.port),
        })
    }

    pub fn open_pairing_window_with_6_digit_pin(
        &self,
        fixed_pin_for_test: Option<&str>,
    ) -> Result<String, String> {
        let pin = match fixed_pin_for_test {
            Some(p) => p.to_string(),
            None => generate_csprng_6_digit_pin()?,
        };
        if !validate_pairing_pin_format(&pin) {
            return Err("Pairing PIN must be exactly 6 ASCII digits".to_string());
        }
        self.inner.lock().expect("cluster lock").active_pairing_pin = Some(pin.clone());
        Ok(pin)
    }

    pub fn pair_follower_terminal_with_pin(
        &self,
        input: PairFollowerTerminalInput,
    ) -> Result<PairedFollowerCertificate, String> {
        self.assert_write_allowed_on_leader()?;

        let (epoch, issued) = {
            let mut g = self.inner.lock().expect("cluster lock");
            let Some(ref expected_pin) = g.active_pairing_pin else {
                return Err("HTTP 401 Pairing window is closed or PIN format is invalid".to_string());
            };
            if !validate_pairing_pin_format(&input.submitted_pin) {
                return Err("HTTP 401 Pairing window is closed or PIN format is invalid".to_string());
            }
            if !bool::from(expected_pin.as_bytes().ct_eq(input.submitted_pin.as_bytes())) {
                return Err("HTTP 401 Invalid 6-digit mTLS Pairing PIN".to_string());
            }
            // Consume single-use pairing PIN
            g.active_pairing_pin = None;

            if g.ca.is_none() {
                g.ca = Some(InternalClusterCa::generate(&self.outlet_id)?);
            }
            let ca = g.ca.as_ref().expect("CA initialized");
            let mut sans = vec!["localhost".to_string(), "127.0.0.1".to_string()];
            let clean_ip = input.ip_address.trim();
            if !clean_ip.is_empty() && !sans.iter().any(|s| s == clean_ip) {
                sans.push(clean_ip.to_string());
            }
            let cert = ca.issue_terminal_certificate(
                &self.outlet_id,
                &input.follower_terminal_id,
                sans,
            )?;
            (g.current_epoch, cert)
        };

        self.engine.upsert_paired_cluster_terminal(
            &input.follower_terminal_id,
            &self.outlet_id,
            &input.terminal_name,
            input.role.as_str(),
            epoch,
            &issued.cert_fingerprint_sha256,
            &input.ip_address,
        )?;

        Ok(PairedFollowerCertificate {
            terminal_id: input.follower_terminal_id,
            terminal_name: input.terminal_name,
            outlet_id: self.outlet_id.clone(),
            role: input.role,
            cluster_epoch: epoch,
            client_cert_fingerprint_sha256: issued.cert_fingerprint_sha256,
            cert_pem: issued.cert_pem,
            private_key_pem: issued.private_key_pem,
            ca_cert_pem: issued.ca_cert_pem,
        })
    }

    pub fn record_and_replicate_logical_tx(
        &self,
        tx_type: &str,
        reference_id: &str,
        standby_follower_ids: &[String],
    ) -> Result<LogicalTransactionFrame, String> {
        self.assert_write_allowed_on_leader()?;

        let frame = {
            let mut g = self.inner.lock().expect("cluster lock");
            g.global_tx_seq += 1;
            let frame = LogicalTransactionFrame {
                global_tx_seq: g.global_tx_seq,
                cluster_epoch: g.current_epoch,
                leader_terminal_id: g.terminal_id.clone(),
                tx_type: tx_type.to_string(),
                reference_id: reference_id.to_string(),
                committed_at: current_epoch_iso(),
            };
            g.logical_tx_log.push(frame.clone());
            frame
        };

        if !standby_follower_ids.is_empty() {
            self.engine
                .record_follower_replicated_tx_seq(standby_follower_ids, frame.global_tx_seq)?;
        }

        Ok(frame)
    }

    pub fn get_missing_logical_tx_frames_since(&self, last_seq: u64) -> Vec<LogicalTransactionFrame> {
        self.inner
            .lock()
            .expect("cluster lock")
            .logical_tx_log
            .iter()
            .filter(|f| f.global_tx_seq > last_seq)
            .cloned()
            .collect()
    }

    pub fn promote_warm_standby_to_leader(
        &self,
        new_leader_terminal_id: Option<&str>,
    ) -> Result<LeaderPromotionOutcome, String> {
        let (leader_id, next_epoch) = {
            let mut g = self.inner.lock().expect("cluster lock");
            if g.role_state == ClusterNodeRoleState::ReadOnlyQuarantine {
                return Err(
                    "Quarantined node cannot self-promote to Active Leader without recovery"
                        .to_string(),
                );
            }
            if let Some(id) = new_leader_terminal_id.map(str::trim).filter(|s| !s.is_empty()) {
                g.terminal_id = id.to_string();
            }
            g.current_epoch += 1;
            g.role_state = ClusterNodeRoleState::ActiveLeader;
            (g.terminal_id.clone(), g.current_epoch)
        };

        self.engine
            .promote_cluster_leader_terminal(&self.outlet_id, &leader_id, next_epoch)?;

        Ok(LeaderPromotionOutcome {
            new_leader_terminal_id: leader_id,
            new_cluster_epoch: next_epoch,
        })
    }

    /// Evaluates an incoming peer Leader epoch.
    /// If `peer_epoch >= current_epoch` while `ActiveLeader`, immediately transitions to `ReadOnlyQuarantine`
    /// and logs `'SPLIT_BRAIN_EPOCH_QUARANTINE'` into SQLCipher `security_audit_logs`.
    pub fn observe_peer_leader_epoch(
        &self,
        peer_leader_terminal_id: &str,
        peer_epoch: u64,
    ) -> Result<ClusterNodeRoleState, String> {
        let mut quarantine_audit: Option<(String, u64)> = None;
        let next_role = {
            let mut g = self.inner.lock().expect("cluster lock");
            if peer_leader_terminal_id == g.terminal_id {
                return Ok(g.role_state);
            }
            if peer_epoch >= g.current_epoch && g.role_state == ClusterNodeRoleState::ActiveLeader {
                let prev = g.current_epoch;
                g.current_epoch = peer_epoch;
                g.role_state = ClusterNodeRoleState::ReadOnlyQuarantine;
                quarantine_audit = Some((g.terminal_id.clone(), prev));
            } else if peer_epoch > g.current_epoch {
                g.current_epoch = peer_epoch;
            }
            g.role_state
        };

        if let Some((term_id, prev_epoch)) = quarantine_audit {
            self.engine.record_split_brain_quarantine_audit(
                &term_id,
                prev_epoch,
                peer_leader_terminal_id,
                peer_epoch,
            )?;
        }

        Ok(next_role)
    }
}
