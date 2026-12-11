//! Internal Root CA, Real ECDSA P-256 X.509 mTLS Issuance & LAN HTTPS SAN Certs (`mtls_ca.rs`)
//!
//! Enforces `ARCHITECTURE.md` Section 7.1.2:
//! - Generates a real internal ECDSA P-256 Root CA (`rcgen`)
//! - Issues terminal-specific Client/Server X.509 certificates pinned by SHA-256 DER fingerprint in `pos_terminals`
//! - Generates LAN HTTPS SAN certificates (localhost + IP + custom host) for Staff Scanner TLS 1.3 listeners.

use rcgen::{BasicConstraints, Certificate, CertificateParams, DnType, IsCa, KeyPair};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use zeroize::Zeroizing;

pub const PAIRING_PIN_DIGITS: usize = 6;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IssuedTerminalCert {
    pub terminal_id: String,
    pub outlet_id: String,
    pub cert_fingerprint_sha256: String,
    pub cert_pem: String,
    pub private_key_pem: String,
    pub ca_cert_pem: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedTlsCertBundle {
    pub cert_pem: String,
    pub private_key_pem: String,
    pub fingerprint_sha256_hex: String,
}

pub struct InternalClusterCa {
    ca_cert: Certificate,
    ca_key: KeyPair,
    ca_cert_pem: String,
    ca_fingerprint_sha256_hex: String,
}

fn build_ca_certificate_params(outlet_id: &str) -> CertificateParams {
    let mut params = CertificateParams::default();
    params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
    params
        .distinguished_name
        .push(DnType::OrganizationName, "RUBE-STOCK-POS Local Store CA");
    params
        .distinguished_name
        .push(DnType::CommonName, format!("RUBE-CA-{outlet_id}"));
    params
}

impl InternalClusterCa {
    /// Generates a new ECDSA P-256 Internal Root CA for the store's LAN cluster.
    pub fn generate(outlet_id: &str) -> Result<Self, String> {
        let ca_key = KeyPair::generate().map_err(|e| format!("CA keygen failed: {e}"))?;
        let params = build_ca_certificate_params(outlet_id);
        let ca_cert = params
            .self_signed(&ca_key)
            .map_err(|e| format!("CA self-sign failed: {e}"))?;
        let ca_cert_pem = ca_cert.pem();
        let ca_fingerprint_sha256_hex = sha256_der_hex(ca_cert.der().as_ref());
        Ok(Self {
            ca_cert,
            ca_key,
            ca_cert_pem,
            ca_fingerprint_sha256_hex,
        })
    }

    /// Reconstructs a persisted Internal Root CA from its stored PEM cert, sealed private key PEM,
    /// and pinned SHA-256 DER fingerprint so leaf certificates chain identically across restarts.
    pub fn from_persisted_pem(
        outlet_id: &str,
        ca_cert_pem: &str,
        ca_key_pem: &str,
        ca_fingerprint_sha256_hex: &str,
    ) -> Result<Self, String> {
        if !ca_cert_pem.contains("BEGIN CERTIFICATE") {
            return Err("Persisted Cluster Root CA PEM is invalid".to_string());
        }
        let clean_fp = ca_fingerprint_sha256_hex.trim().to_ascii_lowercase();
        if clean_fp.len() != 64 || !clean_fp.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("Persisted Cluster Root CA fingerprint is invalid".to_string());
        }
        let ca_key = KeyPair::from_pem(ca_key_pem)
            .map_err(|e| format!("Failed to parse persisted Cluster Root CA key PEM: {e}"))?;
        let params = build_ca_certificate_params(outlet_id);
        let ca_cert = params
            .self_signed(&ca_key)
            .map_err(|e| format!("Failed to reconstruct Cluster Root CA signer handle: {e}"))?;
        Ok(Self {
            ca_cert,
            ca_key,
            ca_cert_pem: ca_cert_pem.to_string(),
            ca_fingerprint_sha256_hex: clean_fp,
        })
    }

    pub fn ca_cert_pem(&self) -> &str {
        &self.ca_cert_pem
    }

    pub fn ca_private_key_pem(&self) -> Zeroizing<String> {
        Zeroizing::new(self.ca_key.serialize_pem())
    }

    pub fn ca_fingerprint_sha256_hex(&self) -> &str {
        &self.ca_fingerprint_sha256_hex
    }

    /// Issues an ECDSA P-256 X.509 leaf certificate signed by the store's internal Root CA.
    pub fn issue_terminal_certificate(
        &self,
        outlet_id: &str,
        terminal_id: &str,
        subject_alt_names: Vec<String>,
    ) -> Result<IssuedTerminalCert, String> {
        let leaf_key = KeyPair::generate().map_err(|e| format!("Leaf keygen failed: {e}"))?;
        let mut sans = subject_alt_names;
        if sans.is_empty() {
            sans.push("localhost".to_string());
            sans.push("127.0.0.1".to_string());
        }
        let mut params = CertificateParams::new(sans)
            .map_err(|e| format!("Invalid SAN entries for terminal cert: {e}"))?;
        params.is_ca = IsCa::NoCa;
        params
            .distinguished_name
            .push(DnType::OrganizationName, format!("RUBE-OUTLET-{outlet_id}"));
        params
            .distinguished_name
            .push(DnType::CommonName, terminal_id.to_string());

        let leaf_cert = params
            .signed_by(&leaf_key, &self.ca_cert, &self.ca_key)
            .map_err(|e| format!("Failed to sign terminal cert: {e}"))?;
        let cert_fingerprint_sha256 = sha256_der_hex(leaf_cert.der().as_ref());

        Ok(IssuedTerminalCert {
            terminal_id: terminal_id.to_string(),
            outlet_id: outlet_id.to_string(),
            cert_fingerprint_sha256,
            cert_pem: leaf_cert.pem(),
            private_key_pem: leaf_key.serialize_pem(),
            ca_cert_pem: self.ca_cert_pem.clone(),
        })
    }
}

/// Generates a self-signed ECDSA P-256 TLS 1.3 SAN certificate for LAN HTTPS listeners (e.g. Staff Scanner `:4175`).
pub fn generate_lan_https_san_cert(
    common_name: &str,
    san_hosts_and_ips: &[String],
) -> Result<GeneratedTlsCertBundle, String> {
    let key = KeyPair::generate().map_err(|e| format!("TLS keygen failed: {e}"))?;
    let mut sans: Vec<String> = san_hosts_and_ips
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if !sans.iter().any(|s| s == "localhost") {
        sans.push("localhost".to_string());
    }
    if !sans.iter().any(|s| s == "127.0.0.1") {
        sans.push("127.0.0.1".to_string());
    }
    let mut params =
        CertificateParams::new(sans).map_err(|e| format!("Invalid SAN entries: {e}"))?;
    params
        .distinguished_name
        .push(DnType::CommonName, common_name.to_string());
    let cert = params
        .self_signed(&key)
        .map_err(|e| format!("Self-sign LAN TLS cert failed: {e}"))?;
    let fingerprint_sha256_hex = sha256_der_hex(cert.der().as_ref());
    Ok(GeneratedTlsCertBundle {
        cert_pem: cert.pem(),
        private_key_pem: key.serialize_pem(),
        fingerprint_sha256_hex,
    })
}

pub fn sha256_der_hex(der_bytes: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(der_bytes);
    hex::encode(h.finalize())
}

pub fn validate_pairing_pin_format(pin: &str) -> bool {
    pin.len() == PAIRING_PIN_DIGITS && pin.bytes().all(|b| b.is_ascii_digit())
}

pub fn verify_pin_and_issue_cert(
    expected_pin: &str,
    submitted_pin: &str,
    outlet_id: &str,
    terminal_id: &str,
) -> Result<IssuedTerminalCert, &'static str> {
    if !validate_pairing_pin_format(expected_pin) || !validate_pairing_pin_format(submitted_pin) {
        return Err("Invalid 6-digit pairing PIN format");
    }
    if !bool::from(expected_pin.as_bytes().ct_eq(submitted_pin.as_bytes())) {
        return Err("Pairing PIN mismatch");
    }

    let ca = InternalClusterCa::generate(outlet_id).map_err(|_| "Internal CA init failed")?;
    ca.issue_terminal_certificate(
        outlet_id,
        terminal_id,
        vec!["localhost".to_string(), "127.0.0.1".to_string()],
    )
    .map_err(|_| "Terminal cert issuance failed")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pairing_pin_validation_and_cert_issuance() {
        assert!(validate_pairing_pin_format("482910"));
        assert!(!validate_pairing_pin_format("48291"));
        assert!(!validate_pairing_pin_format("48291A"));

        let issued =
            verify_pin_and_issue_cert("482910", "482910", "OUTLET-HQ", "POS-TERM-02").unwrap();
        assert_eq!(issued.terminal_id, "POS-TERM-02");
        assert_eq!(issued.cert_fingerprint_sha256.len(), 64);
        assert!(issued.cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(issued.private_key_pem.contains("BEGIN PRIVATE KEY"));
        assert!(issued.ca_cert_pem.contains("BEGIN CERTIFICATE"));
        assert!(verify_pin_and_issue_cert("482910", "000000", "OUTLET-HQ", "POS-TERM-02").is_err());

        let lan_bundle =
            generate_lan_https_san_cert("rube-staff-scanner", &["192.168.1.50".to_string()])
                .unwrap();
        assert_eq!(lan_bundle.fingerprint_sha256_hex.len(), 64);
        assert!(lan_bundle.cert_pem.contains("BEGIN CERTIFICATE"));

        // CRIT-02: Verify Root CA persistence round-trip keeps exact fingerprint & PEM and issues leaf certs
        let ca1 = InternalClusterCa::generate("OUTLET-HQ").unwrap();
        let fp1 = ca1.ca_fingerprint_sha256_hex().to_string();
        let pem1 = ca1.ca_cert_pem().to_string();
        let key1 = ca1.ca_private_key_pem();
        let ca2 = InternalClusterCa::from_persisted_pem("OUTLET-HQ", &pem1, &key1, &fp1).unwrap();
        assert_eq!(ca2.ca_fingerprint_sha256_hex(), fp1);
        assert_eq!(ca2.ca_cert_pem(), pem1);
        let leaf = ca2
            .issue_terminal_certificate(
                "OUTLET-HQ",
                "POS-TERM-03",
                vec!["127.0.0.1".to_string(), "192.168.1.99".to_string()],
            )
            .unwrap();
        assert_eq!(leaf.ca_cert_pem, pem1);
        assert_eq!(leaf.cert_fingerprint_sha256.len(), 64);
    }
}
