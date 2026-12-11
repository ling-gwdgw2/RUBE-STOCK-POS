//! Native Win32 Raw USB Thermal Printer Spooler (`win32_spooler.rs`)
//!
//! Calls `winspool.drv` directly via Rust FFI (`EnumPrintersW`, `GetDefaultPrinterW`,
//! `OpenPrinterW`, `StartDocPrinterW("RAW")`, `StartPagePrinter`, `WritePrinter`,
//! `EndPagePrinter`, `EndDocPrinter`, `ClosePrinter`).
//! Zero `powershell.exe`, zero `csc.exe`, zero temporary `.bin` files on disk!

#![cfg(target_os = "windows")]

use crate::printer::DiscoveredSystemPrinter;
use std::ffi::{c_void, OsStr};
use std::os::windows::ffi::OsStrExt;
use std::ptr;
use std::time::Duration;

const PRINTER_ENUM_LOCAL: u32 = 0x0000_0002;
const PRINTER_ENUM_CONNECTIONS: u32 = 0x0000_0004;

#[repr(C)]
struct DocInfo1W {
    p_doc_name: *const u16,
    p_output_file: *const u16,
    p_datatype: *const u16,
}

#[repr(C)]
struct PrinterInfo2W {
    p_server_name: *mut u16,
    p_printer_name: *mut u16,
    p_share_name: *mut u16,
    p_port_name: *mut u16,
    p_driver_name: *mut u16,
    p_comment: *mut u16,
    p_location: *mut u16,
    p_dev_mode: *mut c_void,
    p_sep_file: *mut u16,
    p_print_processor: *mut u16,
    p_datatype: *mut u16,
    p_parameters: *mut u16,
    p_security_descriptor: *mut c_void,
    attributes: u32,
    priority: u32,
    default_priority: u32,
    start_time: u32,
    until_time: u32,
    status: u32,
    c_jobs: u32,
    average_ppm: u32,
}

#[link(name = "winspool")]
extern "system" {
    fn EnumPrintersW(
        flags: u32,
        name: *const u16,
        level: u32,
        p_printer_enum: *mut u8,
        cb_buf: u32,
        pcb_needed: *mut u32,
        pc_returned: *mut u32,
    ) -> i32;
    fn GetDefaultPrinterW(psz_buffer: *mut u16, pcch_buffer: *mut u32) -> i32;
    fn OpenPrinterW(
        p_printer_name: *const u16,
        ph_printer: *mut *mut c_void,
        p_default: *const c_void,
    ) -> i32;
    fn ClosePrinter(h_printer: *mut c_void) -> i32;
    fn StartDocPrinterW(
        h_printer: *mut c_void,
        level: u32,
        p_doc_info: *const DocInfo1W,
    ) -> u32;
    fn EndDocPrinter(h_printer: *mut c_void) -> i32;
    fn StartPagePrinter(h_printer: *mut c_void) -> i32;
    fn EndPagePrinter(h_printer: *mut c_void) -> i32;
    fn WritePrinter(
        h_printer: *mut c_void,
        p_buf: *const c_void,
        cb_buf: u32,
        pc_written: *mut u32,
    ) -> i32;
}

#[link(name = "kernel32")]
extern "system" {
    fn GetLastError() -> u32;
}

fn to_wide_null(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
}

unsafe fn from_wide_ptr(ptr: *const u16) -> String {
    if ptr.is_null() {
        return String::new();
    }
    let mut len = 0usize;
    while *ptr.add(len) != 0 {
        len += 1;
    }
    String::from_utf16_lossy(std::slice::from_raw_parts(ptr, len))
}

fn get_default_windows_printer_name() -> Option<String> {
    let mut len: u32 = 0;
    unsafe {
        GetDefaultPrinterW(ptr::null_mut(), &mut len);
        if len == 0 {
            return None;
        }
        let mut buf = vec![0u16; len as usize];
        if GetDefaultPrinterW(buf.as_mut_ptr(), &mut len) != 0 {
            let trimmed = buf
                .iter()
                .position(|&c| c == 0)
                .map(|i| &buf[..i])
                .unwrap_or(&buf);
            let s = String::from_utf16_lossy(trimmed);
            if !s.is_empty() {
                return Some(s);
            }
        }
    }
    None
}

fn describe_win32_printer_status(status: u32) -> String {
    if status == 0 {
        return "Ready".to_string();
    }
    let mut flags = Vec::new();
    if (status & 0x0000_0001) != 0 {
        flags.push("Paused");
    }
    if (status & 0x0000_0002) != 0 {
        flags.push("Error");
    }
    if (status & 0x0000_0010) != 0 {
        flags.push("PaperOut");
    }
    if (status & 0x0000_0080) != 0 {
        flags.push("Offline");
    }
    if (status & 0x0000_0400) != 0 {
        flags.push("Printing");
    }
    if (status & 0x0040_0000) != 0 {
        flags.push("DoorOpen");
    }
    if flags.is_empty() {
        format!("Status(0x{status:X})")
    } else {
        flags.join(",")
    }
}

/// Enumerates locally installed and connected Windows printers directly via `winspool.drv` (`EnumPrintersW`).
pub fn list_installed_system_printers() -> Vec<DiscoveredSystemPrinter> {
    let default_name = get_default_windows_printer_name();
    let flags = PRINTER_ENUM_LOCAL | PRINTER_ENUM_CONNECTIONS;
    let mut needed: u32 = 0;
    let mut returned: u32 = 0;

    unsafe {
        EnumPrintersW(flags, ptr::null(), 2, ptr::null_mut(), 0, &mut needed, &mut returned);
        if needed == 0 {
            return Vec::new();
        }
        // Allocate with at least `align_of::<PrinterInfo2W>()` alignment (`usize` >= pointer alignment).
        let elem_size = std::mem::size_of::<PrinterInfo2W>();
        let elem_align = std::mem::align_of::<PrinterInfo2W>();
        debug_assert!(std::mem::align_of::<usize>() >= elem_align);
        let word_size = std::mem::size_of::<usize>();
        let word_count = (needed as usize).div_ceil(word_size).max(1);
        let mut buffer = vec![0usize; word_count];
        let buf_bytes = buffer.len().saturating_mul(word_size);
        let cb_buf = u32::try_from(buf_bytes).unwrap_or(u32::MAX);
        let ok = EnumPrintersW(
            flags,
            ptr::null(),
            2,
            buffer.as_mut_ptr() as *mut u8,
            cb_buf,
            &mut needed,
            &mut returned,
        );
        if ok == 0 || returned == 0 {
            return Vec::new();
        }
        let returned_count = returned as usize;
        let required_bytes = match returned_count.checked_mul(elem_size) {
            Some(v) if v <= buf_bytes => v,
            _ => return Vec::new(),
        };
        let _ = required_bytes;
        let info_slice = std::slice::from_raw_parts(
            buffer.as_ptr() as *const PrinterInfo2W,
            returned_count,
        );
        let mut out = Vec::with_capacity(info_slice.len());
        for p in info_slice {
            let name = from_wide_ptr(p.p_printer_name);
            if name.is_empty() {
                continue;
            }
            let port_name = from_wide_ptr(p.p_port_name);
            let is_default = default_name
                .as_deref()
                .map(|d| d.eq_ignore_ascii_case(&name))
                .unwrap_or(false);
            out.push(DiscoveredSystemPrinter {
                name,
                port_name,
                is_default,
                printer_status: describe_win32_printer_status(p.status),
            });
        }
        out
    }
}

/// Sends raw ESC/POS, TSPL2, or ZPL II bytes directly to a Windows USB/Spooler printer (`pDatatype = "RAW"`).
pub fn send_raw_bytes_to_usb_spooler(
    printer_name: &str,
    payload: &[u8],
    doc_name: &str,
) -> Result<usize, String> {
    let clean_name = printer_name.trim();
    if clean_name.is_empty() {
        return Err("Windows Printer Name is required for WINDOWS_RAW_USB mode".to_string());
    }
    if payload.is_empty() {
        return Ok(0);
    }

    let wide_printer = to_wide_null(clean_name);
    let wide_doc = to_wide_null(if doc_name.trim().is_empty() {
        "RUBE-STOCK-POS RAW Job"
    } else {
        doc_name.trim()
    });
    let wide_datatype = to_wide_null("RAW");

    let mut h_printer: *mut c_void = ptr::null_mut();
    unsafe {
        if OpenPrinterW(wide_printer.as_ptr(), &mut h_printer, ptr::null()) == 0 {
            let err = GetLastError();
            return Err(format!(
                "OpenPrinterW failed for '{clean_name}' (Win32={err})"
            ));
        }

        let doc_info = DocInfo1W {
            p_doc_name: wide_doc.as_ptr(),
            p_output_file: ptr::null(),
            p_datatype: wide_datatype.as_ptr(),
        };

        let result = (|| -> Result<usize, String> {
            let job_id = StartDocPrinterW(h_printer, 1, &doc_info);
            if job_id == 0 {
                let err = GetLastError();
                return Err(format!("StartDocPrinterW RAW failed (Win32={err})"));
            }
            let inner = (|| -> Result<usize, String> {
                if StartPagePrinter(h_printer) == 0 {
                    let err = GetLastError();
                    return Err(format!("StartPagePrinter failed (Win32={err})"));
                }
                // Stream in <= 4KB chunks with brief inter-chunk pacing to prevent
                // 4KB receive-buffer overflows on budget USB thermal printers.
                const USB_WRITE_CHUNK_BYTES: usize = 4096;
                let mut total_written: usize = 0;
                let write_res = (|| -> Result<usize, String> {
                    while total_written < payload.len() {
                        let remaining = &payload[total_written..];
                        let chunk_len = remaining.len().min(USB_WRITE_CHUNK_BYTES) as u32;
                        let mut written: u32 = 0;
                        if WritePrinter(
                            h_printer,
                            remaining.as_ptr() as *const c_void,
                            chunk_len,
                            &mut written,
                        ) == 0
                        {
                            let err = GetLastError();
                            return Err(format!("WritePrinter failed (Win32={err})"));
                        }
                        if written == 0 {
                            return Err("WritePrinter wrote 0 bytes before payload finished".to_string());
                        }
                        total_written += written as usize;
                        if total_written < payload.len() {
                            std::thread::sleep(Duration::from_millis(8));
                        }
                    }
                    Ok(total_written)
                })();
                EndPagePrinter(h_printer);
                write_res
            })();
            EndDocPrinter(h_printer);
            inner
        })();

        ClosePrinter(h_printer);
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_win32_enum_printers_executes_without_powershell() {
        // Should cleanly query Windows spooler via direct FFI without erroring or panicking
        let printers = list_installed_system_printers();
        for p in &printers {
            assert!(!p.name.is_empty());
        }
    }
}
