//! LAN Network Interface Detection, Sliding-Window Rate Limiter & URI Encoding (`network_util.rs`).

use std::collections::{HashMap, VecDeque};
use std::net::IpAddr;

/// Detects local non-loopback, non-APIPA IPv4 addresses sorted with private RFC1918 LANs first.
pub fn detect_lan_ipv4_addresses() -> Vec<String> {
    let Ok(ifaces) = if_addrs::get_if_addrs() else {
        return Vec::new();
    };
    let mut private_lan: Vec<String> = Vec::new();
    let mut other_lan: Vec<String> = Vec::new();

    for iface in ifaces {
        if iface.is_loopback() {
            continue;
        }
        let IpAddr::V4(v4) = iface.ip() else {
            continue;
        };
        let octets = v4.octets();
        // Skip APIPA link-local 169.254.0.0/16 and unspecified 0.0.0.0
        if (octets[0] == 169 && octets[1] == 254) || octets[0] == 0 {
            continue;
        }
        let addr = v4.to_string();
        let is_private = octets[0] == 10
            || (octets[0] == 192 && octets[1] == 168)
            || (octets[0] == 172 && (16..=31).contains(&octets[1]));
        if is_private {
            if !private_lan.contains(&addr) {
                private_lan.push(addr);
            }
        } else if !other_lan.contains(&addr) {
            other_lan.push(addr);
        }
    }

    private_lan.extend(other_lan);
    private_lan
}

/// Pure sliding-window per-key rate-limiter with bounded FIFO key eviction.
/// Rejected calls do not append timestamps, so retries never extend the lockout window.
#[derive(Debug, Default)]
pub struct SlidingWindowRateLimiter {
    buckets: HashMap<String, Vec<i64>>,
    insertion_order: VecDeque<String>,
}

impl SlidingWindowRateLimiter {
    pub fn new() -> Self {
        Self {
            buckets: HashMap::new(),
            insertion_order: VecDeque::new(),
        }
    }

    pub fn check_and_record(
        &mut self,
        key: &str,
        max_per_window: usize,
        now_ms: i64,
        window_ms: i64,
        max_tracked_keys: usize,
    ) -> bool {
        let win = window_ms.max(1);
        let max_keys = max_tracked_keys.max(1);
        let mut active: Vec<i64> = self
            .buckets
            .get(key)
            .map(|list| {
                list.iter()
                    .copied()
                    .filter(|ts| now_ms.saturating_sub(*ts) < win)
                    .collect()
            })
            .unwrap_or_default();

        if active.len() >= max_per_window {
            self.buckets.insert(key.to_string(), active);
            return false;
        }

        active.push(now_ms);
        if !self.buckets.contains_key(key) {
            while self.buckets.len() >= max_keys {
                if let Some(oldest) = self.insertion_order.pop_front() {
                    self.buckets.remove(&oldest);
                } else {
                    break;
                }
            }
            self.insertion_order.push_back(key.to_string());
        }
        self.buckets.insert(key.to_string(), active);
        true
    }
}

/// Percent-encodes a URI path segment or query parameter (RFC 3986 unreserved chars preserved).
pub fn percent_encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'!' | b'*' | b'\'' | b'(' | b')');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push('%');
            out.push_str(&format!("{:02X}", byte));
        }
    }
    out
}

/// Percent-decodes a URI path segment or cookie value safely.
pub fn percent_decode_uri_component(input: &str) -> Option<String> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return None;
            }
            let hex_slice = std::str::from_utf8(&bytes[i + 1..i + 3]).ok()?;
            let val = u8::from_str_radix(hex_slice, 16).ok()?;
            out.push(val);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).ok()
}

pub fn escape_html_attr(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn safe_json_for_inline_script(val: &serde_json::Value) -> String {
    let raw = serde_json::to_string(val).unwrap_or_else(|_| "{}".to_string());
    raw.replace('<', "\\u003c")
        .replace('>', "\\u003e")
        .replace('&', "\\u0026")
}
