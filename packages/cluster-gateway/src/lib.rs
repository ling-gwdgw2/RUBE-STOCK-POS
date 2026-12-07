//! RUBE-STOCK-POS v4.0 Cluster Gateway (`rube-cluster-gateway`)
//!
//! Provides Zero-Port Standalone IPC routing (`LocalIpcBridge`) and Opt-In mTLS LAN Clustering
//! (`LanClusterCoordinator`) with real ECDSA P-256 X.509 CA (`rcgen`), mDNS discovery,
//! KDS `sequence_id` gap recovery, and `cluster_epoch` Split-Brain fencing.

pub mod ipc_router;
pub mod kds_sync;
pub mod lan_cluster_coordinator;
pub mod local_ipc_bridge;
pub mod mdns_discovery;
pub mod mtls_ca;
pub mod tx_replicator;

pub use ipc_router::NetworkOperatingMode;
pub use lan_cluster_coordinator::{
    ClusterFollowerRole, ClusterNodeRoleState, LanClusterCoordinator, LanClusterCoordinatorOptions,
    LeaderPromotionOutcome, LogicalTransactionFrame, MdnsServicePacket, PairFollowerTerminalInput,
    PairedFollowerCertificate, ParsedMdnsEndpoint,
};
pub use local_ipc_bridge::LocalIpcBridge;
pub use mtls_ca::{generate_lan_https_san_cert, GeneratedTlsCertBundle, InternalClusterCa};
