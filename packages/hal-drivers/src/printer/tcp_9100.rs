//! Raw TCP `:9100` Network Thermal Printer Transport (`tcp_9100.rs`)
//!
//! Enforces RFC1918 LAN IPv4 + standard thermal/label printer ports at the HAL boundary (`R2-M01`)
//! so direct callers cannot pivot into localhost services or cloud metadata endpoints (SSRF).

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::{Ipv4Addr, Shutdown, SocketAddr, TcpStream};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpPrintOutcome {
    pub bytes_written: usize,
    pub duration_ms: u64,
}

fn is_rfc1918_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, _, _] = ip.octets();
    a == 10 || (a == 172 && (16..=31).contains(&b)) || (a == 192 && b == 168)
}

fn is_allowed_printer_port(port: u16) -> bool {
    (9100..=9109).contains(&port) || port == 515 || port == 631
}

/// Validates that a TCP printer target is a literal RFC1918 private LAN IPv4 address on an allowed
/// thermal/label printer port (`9100..=9109`, `515`, `631`), blocking loopback, link-local, public IPs,
/// and hostnames (SSRF / DNS-rebinding defense in depth).
pub fn validate_printer_tcp_target(host: &str, port: u16) -> Result<SocketAddr, String> {
    let clean_host = host.trim();
    if clean_host.is_empty() {
        return Err("HTTP 400 Bad Request: TCP Printer IP/Host is empty".to_string());
    }
    let ip = clean_host.parse::<Ipv4Addr>().map_err(|_| {
        format!(
            "HTTP 400 Bad Request: TCP Printer host '{clean_host}' must be a literal RFC1918 LAN IPv4 address (10.x / 172.16-31.x / 192.168.x)"
        )
    })?;
    if !is_rfc1918_ipv4(ip) {
        return Err(format!(
            "HTTP 400 Bad Request: Blocked non-RFC1918 TCP printer target '{clean_host}' (SSRF guard)"
        ));
    }
    if !is_allowed_printer_port(port) {
        return Err(format!(
            "HTTP 400 Bad Request: Blocked TCP printer port {port} (allowed: 9100-9109, 515, 631)"
        ));
    }
    Ok(SocketAddr::from((ip, port)))
}

/// Streams raw ESC/POS, TSPL2, or ZPL II bytes over a LAN TCP socket (default port 9100).
pub fn send_raw_bytes_over_tcp_9100(
    host: &str,
    port: u16,
    payload: &[u8],
    timeout_ms: u64,
) -> Result<TcpPrintOutcome, String> {
    let addr = validate_printer_tcp_target(host, port)?;
    send_raw_bytes_to_addr(addr, host.trim(), port, payload, timeout_ms)
}

fn send_raw_bytes_to_addr(
    addr: SocketAddr,
    clean_host: &str,
    port: u16,
    payload: &[u8],
    timeout_ms: u64,
) -> Result<TcpPrintOutcome, String> {
    let timeout = Duration::from_millis(timeout_ms.clamp(250, 30_000));
    let started = Instant::now();

    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|e| format!("TCP Printer connection error ({clean_host}:{port}): {e}"))?;
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_read_timeout(Some(timeout));

    // Stream in <= 2KB packets with brief inter-chunk pacing to prevent
    // 4KB receive-buffer overflows on budget network thermal printers.
    const TCP_CHUNK_BYTES: usize = 2048;
    const INTER_CHUNK_PACING_MS: u64 = 12;
    let total_chunks = payload.len().div_ceil(TCP_CHUNK_BYTES);
    for (idx, chunk) in payload.chunks(TCP_CHUNK_BYTES).enumerate() {
        stream
            .write_all(chunk)
            .map_err(|e| format!("TCP Printer write error ({clean_host}:{port}): {e}"))?;
        stream
            .flush()
            .map_err(|e| format!("TCP Printer flush error ({clean_host}:{port}): {e}"))?;
        if idx + 1 < total_chunks {
            std::thread::sleep(Duration::from_millis(INTER_CHUNK_PACING_MS));
        }
    }
    let _ = stream.shutdown(Shutdown::Write);

    Ok(TcpPrintOutcome {
        bytes_written: payload.len(),
        duration_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn test_tcp_9100_loopback_transfer() {
        // Direct public API MUST block loopback / metadata / non-printer ports (R2-M01)
        assert!(send_raw_bytes_over_tcp_9100("127.0.0.1", 9100, b"x", 500).is_err());
        assert!(send_raw_bytes_over_tcp_9100("169.254.169.254", 9100, b"x", 500).is_err());
        assert!(send_raw_bytes_over_tcp_9100("192.168.1.50", 22, b"x", 500).is_err());
        assert!(send_raw_bytes_over_tcp_9100("printer.local", 9100, b"x", 500).is_err());
        assert!(validate_printer_tcp_target("192.168.1.200", 9100).is_ok());

        // Internal loopback socket transfer verification (test-only bypass of SSRF guard)
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let expected = b"\x1B@\x1Bp\x00\x19\xFA\x1DV\x42\x00".to_vec();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = Vec::new();
            sock.read_to_end(&mut buf).unwrap();
            buf
        });

        let outcome =
            send_raw_bytes_to_addr(addr, "127.0.0.1", addr.port(), &expected, 2_000).unwrap();
        assert_eq!(outcome.bytes_written, expected.len());
        let received = handle.join().unwrap();
        assert_eq!(received, expected);
    }
}
