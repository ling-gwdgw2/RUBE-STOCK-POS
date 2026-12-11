//! Native Linux / POSIX Raw USB Thermal Printer Driver (`linux_raw.rs`)
//!
//! Supports:
//! 1. Direct write to `/dev/usb/lp0..lp7` character devices (zero CUPS overhead for kiosk terminals)
//! 2. Fallback to CUPS raw queue (`lp -d <printer> -o raw`) when a named queue is configured.

#![cfg(not(target_os = "windows"))]

use crate::printer::{
    validate_linux_printer_target, DiscoveredSystemPrinter, ValidatedLinuxPrinterTarget,
};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::Duration;

pub fn list_installed_system_printers() -> Vec<DiscoveredSystemPrinter> {
    let mut printers = Vec::new();
    for idx in 0..8u8 {
        let dev = format!("/dev/usb/lp{idx}");
        if Path::new(&dev).exists() {
            printers.push(DiscoveredSystemPrinter {
                name: dev.clone(),
                port_name: dev,
                is_default: printers.is_empty(),
                printer_status: "Ready".to_string(),
            });
        }
    }

    if let Ok(out) = Command::new("lpstat").arg("-p").output() {
        if out.status.success() {
            let stdout = String::from_utf8_lossy(&out.stdout);
            for line in stdout.lines() {
                if let Some(rest) = line.strip_prefix("printer ") {
                    if let Some(name) = rest.split_whitespace().next() {
                        if !printers.iter().any(|p| p.name == name) {
                            printers.push(DiscoveredSystemPrinter {
                                name: name.to_string(),
                                port_name: format!("cups://{name}"),
                                is_default: false,
                                printer_status: "Ready".to_string(),
                            });
                        }
                    }
                }
            }
        }
    }

    printers
}

pub fn send_raw_bytes_to_usb_spooler(
    printer_name: &str,
    payload: &[u8],
    doc_name: &str,
) -> Result<usize, String> {
    let validated = validate_linux_printer_target(printer_name)?;
    let safe_doc_name: String = doc_name
        .trim()
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    let final_doc = if safe_doc_name.is_empty() || safe_doc_name.starts_with('-') {
        "RUBE-STOCK-POS".to_string()
    } else {
        safe_doc_name
    };

    match validated {
        ValidatedLinuxPrinterTarget::DirectUsbDevice(dev_path) => {
            const RAW_USB_CHUNK_BYTES: usize = 2048;
            let mut f = OpenOptions::new()
                .write(true)
                .open(&dev_path)
                .map_err(|e| format!("Failed to open raw printer device '{dev_path}': {e}"))?;
            let chunks: Vec<&[u8]> = payload.chunks(RAW_USB_CHUNK_BYTES).collect();
            for (idx, chunk) in chunks.iter().enumerate() {
                f.write_all(chunk)
                    .map_err(|e| format!("Failed to write raw bytes to '{dev_path}': {e}"))?;
                f.flush()
                    .map_err(|e| format!("Failed to flush '{dev_path}': {e}"))?;
                if idx + 1 < chunks.len() {
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            Ok(payload.len())
        }
        ValidatedLinuxPrinterTarget::CupsQueue(queue_name) => {
            let mut child = Command::new("lp")
                .args(["-d", &queue_name, "-o", "raw", "-t", &final_doc, "--"])
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("Failed to spawn CUPS 'lp' for '{queue_name}': {e}"))?;

            if let Some(mut stdin) = child.stdin.take() {
                stdin
                    .write_all(payload)
                    .map_err(|e| format!("Failed to stream raw job to CUPS 'lp': {e}"))?;
            }
            let output = child.wait_with_output().map_err(|e| e.to_string())?;
            if !output.status.success() {
                let err_msg = String::from_utf8_lossy(&output.stderr);
                return Err(format!("CUPS raw print failed for '{queue_name}': {err_msg}"));
            }
            Ok(payload.len())
        }
    }
}
