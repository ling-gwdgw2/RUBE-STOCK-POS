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
use crate::mtls_ca::{validate_pairing_pin_format, InternalClusterCa, IssuedTerminalCert};
use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rube_core_engine::db::platform_sealer::{OsPlatformSecretSealer, PlatformSecretSealer};
use rube_core_engine::CoreEngine;
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedClusterCaFile {
    outlet_id: String,
    ca_cert_pem: String,
    ca_fingerprint_sha256_hex: String,
    sealed_ca_key_base64: String,
}

fn write_restricted_cluster_ca_file(path: &Path, json: &str) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create cluster CA directory: {e}"))?;
    }
    let tmp = path.with_extension("json.part");
    fs::write(&tmp, json).map_err(|e| format!("Failed to write temp cluster CA file: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600));
    }
    if path.exists() {
        let _ = fs::remove_file(path);
    }
    fs::rename(&tmp, path).map_err(|e| format!("Failed to commit persisted cluster CA file: {e}"))?;
    Ok(())
}

fn normalize_san_list(san_hosts_and_ips: &[String]) -> Vec<String> {
    let mut sans = vec!["127.0.0.1".to_string(), "localhost".to_string()];
    for ip in san_hosts_and_ips {
        let clean = ip.trim();
        if !clean.is_empty() && !sans.iter().any(|s| s == clean) {
            sans.push(clean.to_string());
        }
    }
    sans.sort();
    sans
}

pub const MAX_LOGICAL_TX_LOG_FRAMES: usize = 2_000;
const PAIRING_PIN_TTL_MS: i64 = 5 * 60 * 1_000; // R3-M01: 5-minute TTL
const MAX_PAIRING_PIN_FAILED_ATTEMPTS: u8 = 5;  // R3-M01: Auto-close after 5 wrong guesses

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

struct CoordinatorInner {
    terminal_id: String,
    mode: NetworkOperatingMode,
    role_state: ClusterNodeRoleState,
    current_epoch: u64,
    global_tx_seq: u64,
    active_pairing_pin: Option<String>,
    active_pairing_pin_expires_at_ms: i64,
    active_pairing_pin_failed_attempts: u8,
    logical_tx_log: VecDeque<LogicalTransactionFrame>,
    ca: Option<InternalClusterCa>,
    leader_server_cert: Option<IssuedTerminalCert>,
    leader_server_cert_sans: Vec<String>,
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
                active_pairing_pin_expires_at_ms: 0,
                active_pairing_pin_failed_attempts: 0,
                logical_tx_log: VecDeque::new(),
                ca: None,
                leader_server_cert: None,
                leader_server_cert_sans: Vec::new(),
            }),
        }
    }

    fn cluster_ca_file_path(&self) -> PathBuf {
        self.engine.state_dir().join("cluster-ca.json")
    }

    /// Loads the persisted, OS-sealed Cluster Root CA from `<state_dir>/cluster-ca.json`,
    /// or generates & atomically seals a new one if none exists yet.
    /// Never silently overwrites a corrupted/unreadable existing CA file.
    fn load_or_create_persisted_ca(&self) -> Result<InternalClusterCa, String> {
        let ca_path = self.cluster_ca_file_path();
        let sealer = OsPlatformSecretSealer::new(self.engine.state_dir());
        if ca_path.exists() {
            let raw = fs::read_to_string(&ca_path)
                .map_err(|e| format!("Failed to read persisted Cluster Root CA file: {e}"))?;
            let parsed: PersistedClusterCaFile = serde_json::from_str(&raw)
                .map_err(|e| format!("Corrupted persisted Cluster Root CA JSON: {e}"))?;
            if parsed.outlet_id != self.outlet_id {
                return Err(format!(
                    "Persisted Cluster Root CA outlet mismatch (expected '{}', found '{}')",
                    self.outlet_id, parsed.outlet_id
                ));
            }
            let sealed_blob = STANDARD
                .decode(parsed.sealed_ca_key_base64.as_bytes())
                .map_err(|e| format!("Invalid base64 in persisted Cluster Root CA key: {e}"))?;
            let plain_bytes = sealer
                .unseal_bytes(&sealed_blob)
                .map_err(|e| format!("Failed to unseal persisted Cluster Root CA key: {e}"))?;
            let key_pem = Zeroizing::new(
                String::from_utf8(plain_bytes.to_vec())
                    .map_err(|e| format!("Invalid UTF-8 in unsealed Cluster Root CA key: {e}"))?,
            );
            return InternalClusterCa::from_persisted_pem(
                &self.outlet_id,
                &parsed.ca_cert_pem,
                &key_pem,
                &parsed.ca_fingerprint_sha256_hex,
            );
        }

        let ca = InternalClusterCa::generate(&self.outlet_id)?;
        let key_pem = ca.ca_private_key_pem();
        let sealed = sealer
            .seal_bytes(key_pem.as_bytes())
            .map_err(|e| format!("Failed to OS-seal Cluster Root CA private key: {e}"))?;
        let record = PersistedClusterCaFile {
            outlet_id: self.outlet_id.clone(),
            ca_cert_pem: ca.ca_cert_pem().to_string(),
            ca_fingerprint_sha256_hex: ca.ca_fingerprint_sha256_hex().to_string(),
            sealed_ca_key_base64: STANDARD.encode(sealed),
        };
        let json = serde_json::to_string_pretty(&record)
            .map_err(|e| format!("Failed to serialize persisted Cluster Root CA: {e}"))?;
        write_restricted_cluster_ca_file(&ca_path, &json)?;
        Ok(ca)
    }

    fn lock_inner(&self) -> Result<std::sync::MutexGuard<'_, CoordinatorInner>, String> {
        self.inner
            .lock()
            .map_err(|_| "HTTP 500 Internal cluster coordinator state lock poisoned".to_string())
    }

    pub fn get_operating_mode(&self) -> NetworkOperatingMode {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .mode
    }

    pub fn enable_multi_terminal_lan_cluster(&self) {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .mode = NetworkOperatingMode::MultiTerminalLanCluster;
    }

    pub fn disable_lan_cluster_to_standalone(&self) {
        let mut g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        g.mode = NetworkOperatingMode::StandaloneIpcOnly;
        g.active_pairing_pin = None;
        g.active_pairing_pin_expires_at_ms = 0;
        g.active_pairing_pin_failed_attempts = 0;
    }

    pub fn outlet_id(&self) -> &str {
        &self.outlet_id
    }

    /// Initializes (or loads persisted) Internal Root CA (ECDSA P-256) and issues/caches the
    /// Leader's mTLS server certificate with the given LAN SAN IPs/hostnames.
    /// Automatically re-issues the leaf server cert under the same Root CA if SANs change (DHCP).
    pub fn ensure_leader_tls_identity(
        &self,
        san_hosts_and_ips: &[String],
    ) -> Result<(IssuedTerminalCert, String), String> {
        let mut g = self.lock_inner()?;
        if g.ca.is_none() {
            g.ca = Some(self.load_or_create_persisted_ca()?);
        }
        let ca_fp = g
            .ca
            .as_ref()
            .ok_or_else(|| "Cluster Root CA failed to initialize".to_string())?
            .ca_fingerprint_sha256_hex()
            .to_string();
        let sans = normalize_san_list(san_hosts_and_ips);
        if let Some(ref existing) = g.leader_server_cert {
            if g.leader_server_cert_sans == sans {
                return Ok((existing.clone(), ca_fp));
            }
        }
        let term_id = g.terminal_id.clone();
        let issued = g
            .ca
            .as_ref()
            .ok_or_else(|| "Cluster Root CA failed to initialize".to_string())?
            .issue_terminal_certificate(&self.outlet_id, &term_id, sans.clone())?;
        g.leader_server_cert = Some(issued.clone());
        g.leader_server_cert_sans = sans;
        Ok((issued, ca_fp))
    }

    /// Verifies that an incoming mTLS client certificate SHA-256 DER fingerprint belongs
    /// to an active paired follower terminal pinned in SQLCipher `pos_terminals`.
    pub fn verify_paired_client_cert_fingerprint(
        &self,
        fingerprint_sha256: &str,
    ) -> Result<Option<(String, String)>, String> {
        self.engine
            .lookup_paired_cluster_terminal_by_fingerprint(&self.outlet_id, fingerprint_sha256)
    }

    pub fn should_bind_tcp_listener(&self) -> bool {
        self.get_operating_mode() == NetworkOperatingMode::MultiTerminalLanCluster
    }

    pub fn get_role_state(&self) -> ClusterNodeRoleState {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .role_state
    }

    pub fn get_current_epoch(&self) -> u64 {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .current_epoch
    }

    pub fn get_terminal_id(&self) -> String {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .terminal_id
            .clone()
    }

    pub fn get_global_tx_seq(&self) -> u64 {
        self.inner
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .global_tx_seq
    }

    /// Enforces Epoch Fencing before executing any write on a Leader node.
    pub fn assert_write_allowed_on_leader(&self) -> Result<(), String> {
        let g = self.lock_inner()?;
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
        let g = self.inner.lock().unwrap_or_else(|e| e.into_inner());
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
        let mut g = self.lock_inner()?;
        g.active_pairing_pin = Some(pin.clone());
        g.active_pairing_pin_expires_at_ms = now_epoch_ms().saturating_add(PAIRING_PIN_TTL_MS);
        g.active_pairing_pin_failed_attempts = 0;
        Ok(pin)
    }

    pub fn pair_follower_terminal_with_pin(
        &self,
        input: PairFollowerTerminalInput,
    ) -> Result<PairedFollowerCertificate, String> {
        self.assert_write_allowed_on_leader()?;

        let (epoch, issued) = {
            let mut g = self.lock_inner()?;
            let now_ms = now_epoch_ms();
            if g.active_pairing_pin.is_some()
                && g.active_pairing_pin_expires_at_ms > 0
                && now_ms > g.active_pairing_pin_expires_at_ms
            {
                g.active_pairing_pin = None;
                g.active_pairing_pin_expires_at_ms = 0;
                g.active_pairing_pin_failed_attempts = 0;
                return Err(
                    "HTTP 401 Pairing window expired (5-minute TTL) — please open a new pairing window"
                        .to_string(),
                );
            }
            let Some(ref expected_pin) = g.active_pairing_pin else {
                return Err("HTTP 401 Pairing window is closed or PIN format is invalid".to_string());
            };
            if !validate_pairing_pin_format(&input.submitted_pin) {
                g.active_pairing_pin_failed_attempts =
                    g.active_pairing_pin_failed_attempts.saturating_add(1);
                if g.active_pairing_pin_failed_attempts >= MAX_PAIRING_PIN_FAILED_ATTEMPTS {
                    g.active_pairing_pin = None;
                    g.active_pairing_pin_expires_at_ms = 0;
                    g.active_pairing_pin_failed_attempts = 0;
                    return Err(
                        "HTTP 429 Pairing window automatically closed after 5 failed PIN attempts"
                            .to_string(),
                    );
                }
                return Err("HTTP 401 Pairing window is closed or PIN format is invalid".to_string());
            }
            if !bool::from(expected_pin.as_bytes().ct_eq(input.submitted_pin.as_bytes())) {
                g.active_pairing_pin_failed_attempts =
                    g.active_pairing_pin_failed_attempts.saturating_add(1);
                if g.active_pairing_pin_failed_attempts >= MAX_PAIRING_PIN_FAILED_ATTEMPTS {
                    g.active_pairing_pin = None;
                    g.active_pairing_pin_expires_at_ms = 0;
                    g.active_pairing_pin_failed_attempts = 0;
                    return Err(
                        "HTTP 429 Pairing window automatically closed after 5 failed PIN attempts"
                            .to_string(),
                    );
                }
                return Err("HTTP 401 Invalid 6-digit mTLS Pairing PIN".to_string());
            }
            // Consume single-use pairing PIN
            g.active_pairing_pin = None;
            g.active_pairing_pin_expires_at_ms = 0;
            g.active_pairing_pin_failed_attempts = 0;

            if g.ca.is_none() {
                g.ca = Some(self.load_or_create_persisted_ca()?);
            }
            let ca = g
                .ca
                .as_ref()
                .ok_or_else(|| "Cluster Root CA failed to initialize".to_string())?;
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
            let mut g = self.lock_inner()?;
            g.global_tx_seq += 1;
            let frame = LogicalTransactionFrame {
                global_tx_seq: g.global_tx_seq,
                cluster_epoch: g.current_epoch,
                leader_terminal_id: g.terminal_id.clone(),
                tx_type: tx_type.to_string(),
                reference_id: reference_id.to_string(),
                committed_at: current_epoch_iso(),
            };
            while g.logical_tx_log.len() >= MAX_LOGICAL_TX_LOG_FRAMES {
                g.logical_tx_log.pop_front();
            }
            g.logical_tx_log.push_back(frame.clone());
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
            .unwrap_or_else(|e| e.into_inner())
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
            let mut g = self.lock_inner()?;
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
            let mut g = self.lock_inner()?;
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

    /// CRIT-03: Owner-authorized recovery from `ReadOnlyQuarantine`.
    /// Advances `cluster_epoch` by 1, transitions back to `ActiveLeader`, updates `pos_terminals`,
    /// and logs `'SPLIT_BRAIN_QUARANTINE_RECOVERED'` into SQLCipher `security_audit_logs`.
    pub fn recover_from_quarantine(
        &self,
        actor_user_id: &str,
    ) -> Result<LeaderPromotionOutcome, String> {
        let (leader_id, prev_epoch, next_epoch) = {
            let mut g = self.lock_inner()?;
            if g.role_state != ClusterNodeRoleState::ReadOnlyQuarantine {
                return Err(
                    "HTTP 409 Conflict: Node is not in READ_ONLY_QUARANTINE state".to_string(),
                );
            }
            let prev = g.current_epoch;
            g.current_epoch = prev.saturating_add(1);
            g.role_state = ClusterNodeRoleState::ActiveLeader;
            (g.terminal_id.clone(), prev, g.current_epoch)
        };

        self.engine
            .promote_cluster_leader_terminal(&self.outlet_id, &leader_id, next_epoch)?;
        self.engine.record_split_brain_quarantine_recovery_audit(
            actor_user_id,
            &leader_id,
            prev_epoch,
            next_epoch,
        )?;

        Ok(LeaderPromotionOutcome {
            new_leader_terminal_id: leader_id,
            new_cluster_epoch: next_epoch,
        })
    }
}
