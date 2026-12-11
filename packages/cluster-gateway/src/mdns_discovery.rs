//! ZeroConf / mDNS Service Discovery (`mdns_discovery.rs`)
//!
//! Broadcasts and resolves `_rube-pos._tcp.local.` with TXT records containing `cluster_epoch`
//! and `outlet_id` so followers reconnect automatically across router DHCP IP changes.

pub const MDNS_SERVICE_TYPE: &str = "_rube-pos._tcp.local.";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MdnsLeaderAdvertisement {
    pub version: String,
    pub outlet_id: String,
    pub leader_id: String,
    pub cluster_epoch: u64,
    pub ip_address: String,
    pub port: u16,
}

pub fn format_mdns_txt_record(
    outlet_id: &str,
    terminal_id: &str,
    cluster_epoch: u64,
) -> Vec<String> {
    vec![
        "version=4.0.0".to_string(),
        format!("outlet_id={outlet_id}"),
        format!("leader_id={terminal_id}"),
        format!("epoch={cluster_epoch}"),
    ]
}

fn encode_dns_name(name: &str, out: &mut Vec<u8>) {
    for label in name.trim_end_matches('.').split('.') {
        if label.is_empty() {
            continue;
        }
        let bytes = label.as_bytes();
        let len = bytes.len().min(63);
        out.push(len as u8);
        out.extend_from_slice(&bytes[..len]);
    }
    out.push(0);
}

/// Builds a standards-compliant RFC 6762 / RFC 6763 unsolicited mDNS DNS-SD announcement packet
/// (`PTR _rube-pos._tcp.local.`, `SRV`, `TXT`, and IPv4 `A` record) for UDP multicast `224.0.0.251:5353`.
pub fn build_mdns_dns_sd_announcement_wire_packet(
    service_type: &str,
    leader_id: &str,
    ip_address: &str,
    port: u16,
    txt_records: &[String],
) -> Vec<u8> {
    let instance_label: String = leader_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(40)
        .collect();
    let instance_label = if instance_label.is_empty() {
        "rube-leader".to_string()
    } else {
        instance_label
    };
    let svc_name = service_type.trim_end_matches('.');
    let full_instance = format!("{instance_label}.{svc_name}");
    let host_name = format!("{instance_label}.local");

    let ipv4_octets = ip_address
        .trim()
        .parse::<std::net::Ipv4Addr>()
        .ok()
        .map(|ip| ip.octets());
    let answer_count: u16 = if ipv4_octets.is_some() { 4 } else { 3 };

    let mut pkt = Vec::with_capacity(256);
    // DNS Header: ID=0, Flags=0x8400 (Response + Authoritative), QDCOUNT=0, ANCOUNT, NSCOUNT=0, ARCOUNT=0
    pkt.extend_from_slice(&0u16.to_be_bytes());
    pkt.extend_from_slice(&0x8400u16.to_be_bytes());
    pkt.extend_from_slice(&0u16.to_be_bytes());
    pkt.extend_from_slice(&answer_count.to_be_bytes());
    pkt.extend_from_slice(&0u16.to_be_bytes());
    pkt.extend_from_slice(&0u16.to_be_bytes());

    let push_rr = |pkt: &mut Vec<u8>, name: &str, rtype: u16, rclass: u16, ttl: u32, rdata: &[u8]| {
        encode_dns_name(name, pkt);
        pkt.extend_from_slice(&rtype.to_be_bytes());
        pkt.extend_from_slice(&rclass.to_be_bytes());
        pkt.extend_from_slice(&ttl.to_be_bytes());
        pkt.extend_from_slice(&(rdata.len() as u16).to_be_bytes());
        pkt.extend_from_slice(rdata);
    };

    // 1. PTR record: _rube-pos._tcp.local. -> <leader>._rube-pos._tcp.local.
    let mut ptr_rdata = Vec::new();
    encode_dns_name(&full_instance, &mut ptr_rdata);
    push_rr(&mut pkt, svc_name, 12, 0x0001, 120, &ptr_rdata);

    // 2. SRV record: <leader>._rube-pos._tcp.local. -> priority=0, weight=0, port, target=<leader>.local
    let mut srv_rdata = Vec::new();
    srv_rdata.extend_from_slice(&0u16.to_be_bytes());
    srv_rdata.extend_from_slice(&0u16.to_be_bytes());
    srv_rdata.extend_from_slice(&port.to_be_bytes());
    encode_dns_name(&host_name, &mut srv_rdata);
    push_rr(&mut pkt, &full_instance, 33, 0x8001, 120, &srv_rdata);

    // 3. TXT record: key=value entries
    let mut txt_rdata = Vec::new();
    for entry in txt_records {
        let bytes = entry.as_bytes();
        let len = bytes.len().min(255);
        txt_rdata.push(len as u8);
        txt_rdata.extend_from_slice(&bytes[..len]);
    }
    if txt_rdata.is_empty() {
        txt_rdata.push(0);
    }
    push_rr(&mut pkt, &full_instance, 16, 0x8001, 120, &txt_rdata);

    // 4. A record: <leader>.local -> IPv4
    if let Some(octets) = ipv4_octets {
        push_rr(&mut pkt, &host_name, 1, 0x8001, 120, &octets);
    }

    pkt
}

pub fn parse_mdns_txt_record(
    txt_entries: &[String],
    ip_address: &str,
    port: u16,
) -> Option<MdnsLeaderAdvertisement> {
    let mut version = None;
    let mut outlet_id = None;
    let mut leader_id = None;
    let mut cluster_epoch = None;

    for entry in txt_entries {
        if let Some((k, v)) = entry.split_once('=') {
            match k.trim() {
                "version" => version = Some(v.trim().to_string()),
                "outlet_id" => outlet_id = Some(v.trim().to_string()),
                "leader_id" => leader_id = Some(v.trim().to_string()),
                "epoch" => cluster_epoch = v.trim().parse::<u64>().ok(),
                _ => {}
            }
        }
    }

    Some(MdnsLeaderAdvertisement {
        version: version?,
        outlet_id: outlet_id?,
        leader_id: leader_id?,
        cluster_epoch: cluster_epoch?,
        ip_address: ip_address.to_string(),
        port,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mdns_txt_roundtrip_across_dhcp_ip_change() {
        let txt = format_mdns_txt_record("OUTLET-HQ", "POS-TERM-01", 4);
        let parsed = parse_mdns_txt_record(&txt, "192.168.1.250", 3001).unwrap();
        assert_eq!(parsed.outlet_id, "OUTLET-HQ");
        assert_eq!(parsed.leader_id, "POS-TERM-01");
        assert_eq!(parsed.cluster_epoch, 4);
        assert_eq!(parsed.ip_address, "192.168.1.250");
    }
}
