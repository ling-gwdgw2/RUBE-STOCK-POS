//! Raw TCP `:9100` Network Thermal Printer Transport (`tcp_9100.rs`)

use serde::{Deserialize, Serialize};
use std::io::Write;
use std::net::{Shutdown, TcpStream, ToSocketAddrs};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TcpPrintOutcome {
    pub bytes_written: usize,
    pub duration_ms: u64,
}

/// Streams raw ESC/POS, TSPL2, or ZPL II bytes over a LAN TCP socket (default port 9100).
pub fn send_raw_bytes_over_tcp_9100(
    host: &str,
    port: u16,
    payload: &[u8],
    timeout_ms: u64,
) -> Result<TcpPrintOutcome, String> {
    let clean_host = host.trim();
    if clean_host.is_empty() {
        return Err("TCP Printer IP/Host is empty".to_string());
    }
    let timeout = Duration::from_millis(timeout_ms.clamp(250, 30_000));
    let started = Instant::now();

    let mut addrs = (clean_host, port)
        .to_socket_addrs()
        .map_err(|e| format!("TCP Printer resolve error ({clean_host}:{port}): {e}"))?;
    let addr = addrs
        .next()
        .ok_or_else(|| format!("TCP Printer host resolved to no addresses ({clean_host}:{port})"))?;

    let mut stream = TcpStream::connect_timeout(&addr, timeout)
        .map_err(|e| format!("TCP Printer connection error ({clean_host}:{port}): {e}"))?;
    let _ = stream.set_write_timeout(Some(timeout));
    let _ = stream.set_read_timeout(Some(timeout));

    stream
        .write_all(payload)
        .map_err(|e| format!("TCP Printer write error ({clean_host}:{port}): {e}"))?;
    stream
        .flush()
        .map_err(|e| format!("TCP Printer flush error ({clean_host}:{port}): {e}"))?;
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
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let expected = b"\x1B@\x1Bp\x00\x19\xFA\x1DV\x42\x00".to_vec();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = Vec::new();
            sock.read_to_end(&mut buf).unwrap();
            buf
        });

        let outcome = send_raw_bytes_over_tcp_9100("127.0.0.1", port, &expected, 2_000).unwrap();
        assert_eq!(outcome.bytes_written, expected.len());
        let received = handle.join().unwrap();
        assert_eq!(received, expected);
    }
}
