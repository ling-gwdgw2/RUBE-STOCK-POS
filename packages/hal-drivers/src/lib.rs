//! RUBE-STOCK-POS v4.0 Hardware Abstraction Layer (`rube-hal-drivers`)
//!
//! Native Rust hardware drivers (zero PowerShell, zero Node.js, zero `f32`/`f64`):
//! - Chunked 203-DPI `GS v 0` Thermal Raster Printing + Headless Rust Fallback Rasterizer
//! - TSPL2 (active-low), ZPL II (`^GFA`), and ESC/POS Barcode Label Encoders
//! - Direct Win32 `winspool.drv` Raw USB Spooler + Linux `/dev/usb/lp*` / CUPS + LAN TCP `:9100`
//! - 1D GS1 EAN-13 / EAN-8 / Code 128 Auto / Scale Barcode `20..29` Encoders & Scancode Mapper
//! - Offline EMVCo PromptPay / Lao QR & Two-Phase BOT/Lao Slip Anti-Fraud Verifier
//! - UPS Power-Loss Monitor (`GetSystemPowerStatus` / `/sys/class/power_supply`) & Removable USB Discovery

pub mod barcode;
pub mod payment;
pub mod printer;
pub mod scanner;
pub mod simulators;
pub mod storage;
pub mod ups;

pub use printer::{ESC_POS_CUT_PAPER, ESC_POS_KICK_DRAWER};
pub use rube_shared_contracts::lao_payment::compute_crc16_ccitt_hex;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_crc16_ccitt_and_esc_pos_constants() {
        assert_eq!(ESC_POS_KICK_DRAWER, [0x1B, 0x70, 0x00, 0x19, 0xFA]);
        assert_eq!(ESC_POS_CUT_PAPER, [0x1D, 0x56, 0x42, 0x00]);
        let crc = compute_crc16_ccitt_hex("000201010212");
        assert_eq!(crc.len(), 4);
    }
}
