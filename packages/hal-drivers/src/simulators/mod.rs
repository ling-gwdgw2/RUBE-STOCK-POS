//! Virtual Hardware Simulator Bench (`simulators/mod.rs`)
//!
//! Allows deterministic HIL testing of Barcode Scanning (Thai layout immunity),
//! Chunked 203-DPI Thermal Receipt Printing, UPS Power-Loss (`AC_PRESENT = 0`),
//! and 14-Shift USB Flash Drive Ring-Buffer Backups without physical hardware.

use crate::printer::encode_chunked_raster_gs_v0;
use crate::scanner::decode_physical_key_code_strs;
use rube_shared_contracts::hal_events::{UpsPowerEvent, UsbBackupRingEvent};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_RING_SIZE: usize = 14;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatedBarcodeScanOutcome {
    pub decoded_ascii_barcode: String,
    pub immune_to_thai_keyboard: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SimulatedThermalPrintOutcome {
    pub width_px: u16,
    pub height_px: u32,
    pub packet_count: usize,
    pub max_packet_bytes: usize,
}

fn compare_natural_ascii(a: &str, b: &str) -> Ordering {
    let ab = a.as_bytes();
    let bb = b.as_bytes();
    let (mut ia, mut ib) = (0usize, 0usize);
    while ia < ab.len() && ib < bb.len() {
        if ab[ia].is_ascii_digit() && bb[ib].is_ascii_digit() {
            let sa = ia;
            while ia < ab.len() && ab[ia].is_ascii_digit() {
                ia += 1;
            }
            let sb = ib;
            while ib < bb.len() && bb[ib].is_ascii_digit() {
                ib += 1;
            }
            let na: u64 = a[sa..ia].parse().unwrap_or(0);
            let nb: u64 = b[sb..ib].parse().unwrap_or(0);
            match na.cmp(&nb) {
                Ordering::Equal => {}
                ord => return ord,
            }
        } else {
            match ab[ia].to_ascii_lowercase().cmp(&bb[ib].to_ascii_lowercase()) {
                Ordering::Equal => {
                    ia += 1;
                    ib += 1;
                }
                ord => return ord,
            }
        }
    }
    ab.len().cmp(&bb.len())
}

pub struct VirtualHardwareBench {
    usb_ring_files: Mutex<Vec<String>>,
}

impl Default for VirtualHardwareBench {
    fn default() -> Self {
        Self::new()
    }
}

impl VirtualHardwareBench {
    pub fn new() -> Self {
        Self {
            usb_ring_files: Mutex::new(Vec::new()),
        }
    }

    pub fn simulate_barcode_gun_scan(&self, physical_key_codes: &[&str]) -> SimulatedBarcodeScanOutcome {
        SimulatedBarcodeScanOutcome {
            decoded_ascii_barcode: decode_physical_key_code_strs(physical_key_codes),
            immune_to_thai_keyboard: true,
        }
    }

    pub fn simulate_thermal_receipt_print(&self, height_px: u32) -> Result<SimulatedThermalPrintOutcome, String> {
        let width_px: u16 = 576;
        let width_bytes = (width_px / 8) as usize;
        let mut buffer = vec![0u8; width_bytes * (height_px as usize)];
        for y in 0..height_px {
            if (200..300).contains(&y) {
                continue; // 100 dots pure white -> triggers ESC J feed
            }
            buffer[(y as usize) * width_bytes] = 0b1010_1010;
        }
        let packets = encode_chunked_raster_gs_v0(&buffer, width_px, height_px, 96)?;
        let max_packet_bytes = packets.iter().map(|p| p.raw_bytes.len()).max().unwrap_or(0);
        Ok(SimulatedThermalPrintOutcome {
            width_px,
            height_px,
            packet_count: packets.len(),
            max_packet_bytes,
        })
    }

    pub fn simulate_ups_power_loss(&self, battery_percent: u8) -> UpsPowerEvent {
        let secs = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        UpsPowerEvent {
            ac_present: false,
            battery_percent,
            triggered_wal_checkpoint: true,
            triggered_emergency_usb_backup: battery_percent <= 25,
            timestamp_iso: format!("unix:{secs}"),
        }
    }

    pub fn simulate_atomic_usb_shift_backup(&self, shift_number: &str) -> UsbBackupRingEvent {
        let temp_part_filename = format!("rube_backup_{shift_number}.db.enc.part");
        let final_encrypted_filename = format!("rube_backup_{shift_number}.db.enc");

        let mut files = self.usb_ring_files.lock().expect("bench ring lock");
        if !files.contains(&final_encrypted_filename) {
            files.push(final_encrypted_filename.clone());
        }
        files.sort_by(|a, b| compare_natural_ascii(a, b));

        let evicted_oldest_filename = if files.len() > MAX_RING_SIZE {
            Some(files.remove(0))
        } else {
            None
        };

        UsbBackupRingEvent {
            shift_number: shift_number.to_string(),
            temp_part_filename,
            final_encrypted_filename,
            fsync_completed: true,
            retained_ring_files_count: files.len() as u32,
            evicted_oldest_filename,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_virtual_hardware_bench_end_to_end() {
        let bench = VirtualHardwareBench::new();
        let scan = bench.simulate_barcode_gun_scan(&["Digit8", "Digit8", "Digit5", "Enter"]);
        assert_eq!(scan.decoded_ascii_barcode, "885");
        assert!(scan.immune_to_thai_keyboard);

        let print = bench.simulate_thermal_receipt_print(600).unwrap();
        assert!(print.max_packet_bytes <= 8 * 1024);
        assert!(print.packet_count >= 6);

        let ups = bench.simulate_ups_power_loss(20);
        assert!(!ups.ac_present);
        assert!(ups.triggered_emergency_usb_backup);

        let mut last_evicted = None;
        for i in 1..=16 {
            let ev = bench.simulate_atomic_usb_shift_backup(&format!("SHIFT-{i}"));
            if let Some(evicted) = ev.evicted_oldest_filename {
                last_evicted = Some(evicted);
            }
        }
        assert_eq!(last_evicted.as_deref(), Some("rube_backup_SHIFT-2.db.enc"));
    }
}
