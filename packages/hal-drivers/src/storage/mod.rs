//! Native Removable USB Drive Discovery (`storage/mod.rs`)
//!
//! Discovers removable USB flash drives for 14-shift encrypted SQLCipher backups:
//! - Windows: direct Win32 `kernel32.dll` FFI (`GetLogicalDriveStringsW`, `GetDriveTypeW`,
//!   `GetVolumeInformationW`, `GetDiskFreeSpaceExW`) — ZERO PowerShell / WMI overhead!
//! - Linux: `/proc/mounts` + `/sys/block/<dev>/removable` check.

use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovableUsbDriveDto {
    pub drive_path: String,
    pub volume_label: String,
    pub free_bytes: u64,
    pub total_bytes: u64,
    pub is_writable: bool,
}

fn probe_dir_writable(path: &Path) -> bool {
    let probe = path.join(".rube_usb_write_probe.tmp");
    match std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = std::fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

#[cfg(target_os = "windows")]
pub fn discover_removable_usb_drives() -> Vec<RemovableUsbDriveDto> {
    use std::ptr;

    const DRIVE_REMOVABLE: u32 = 2;

    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDriveStringsW(n_buffer_length: u32, lp_buffer: *mut u16) -> u32;
        fn GetDriveTypeW(lp_root_path_name: *const u16) -> u32;
        fn GetVolumeInformationW(
            lp_root_path_name: *const u16,
            lp_volume_name_buffer: *mut u16,
            n_volume_name_size: u32,
            lp_volume_serial_number: *mut u32,
            lp_maximum_component_length: *mut u32,
            lp_file_system_flags: *mut u32,
            lp_file_system_name_buffer: *mut u16,
            n_file_system_name_size: u32,
        ) -> i32;
        fn GetDiskFreeSpaceExW(
            lp_directory_name: *const u16,
            lp_free_bytes_available_to_caller: *mut u64,
            lp_total_number_of_bytes: *mut u64,
            lp_total_number_of_free_bytes: *mut u64,
        ) -> i32;
    }

    let mut buf = vec![0u16; 512];
    let len = unsafe { GetLogicalDriveStringsW(buf.len() as u32, buf.as_mut_ptr()) } as usize;
    if len == 0 || len >= buf.len() {
        return Vec::new();
    }

    let mut drives = Vec::new();
    let mut start = 0usize;
    while start < len {
        let Some(rel_end) = buf[start..len].iter().position(|&c| c == 0) else {
            break;
        };
        if rel_end == 0 {
            break;
        }
        let end = start + rel_end;
        let root_wide = &buf[start..=end]; // includes trailing NUL
        let drive_type = unsafe { GetDriveTypeW(root_wide.as_ptr()) };
        if drive_type == DRIVE_REMOVABLE {
            let drive_path = String::from_utf16_lossy(&buf[start..end]);
            let mut label_buf = [0u16; 260];
            let vol_ok = unsafe {
                GetVolumeInformationW(
                    root_wide.as_ptr(),
                    label_buf.as_mut_ptr(),
                    label_buf.len() as u32,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    ptr::null_mut(),
                    0,
                )
            };
            let volume_label = if vol_ok != 0 {
                let l_end = label_buf
                    .iter()
                    .position(|&c| c == 0)
                    .unwrap_or(label_buf.len());
                String::from_utf16_lossy(&label_buf[..l_end])
            } else {
                String::new()
            };

            let mut free_avail: u64 = 0;
            let mut total_bytes: u64 = 0;
            let mut total_free: u64 = 0;
            let space_ok = unsafe {
                GetDiskFreeSpaceExW(
                    root_wide.as_ptr(),
                    &mut free_avail,
                    &mut total_bytes,
                    &mut total_free,
                )
            };
            if space_ok != 0 && total_bytes > 0 {
                let is_writable = probe_dir_writable(Path::new(&drive_path));
                drives.push(RemovableUsbDriveDto {
                    drive_path,
                    volume_label,
                    free_bytes: free_avail,
                    total_bytes,
                    is_writable,
                });
            }
        }
        start = end + 1;
    }

    drives
}

/// Extracts the Linux sysfs base block device name from a `/dev/<name>` partition path (`R2-L01`).
/// Examples: `"sda1" -> "sda"`, `"mmcblk0p1" -> "mmcblk0"`, `"nvme0n1p2" -> "nvme0n1"`.
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn extract_linux_base_block_device(dev_name: &str) -> String {
    let trimmed = dev_name.trim_start_matches("/dev/");
    if trimmed.starts_with("mmcblk") || trimmed.starts_with("nvme") || trimmed.starts_with("loop") {
        if let Some(p_idx) = trimmed.rfind('p') {
            let suffix = &trimmed[p_idx + 1..];
            if !suffix.is_empty() && suffix.bytes().all(|b| b.is_ascii_digit()) {
                return trimmed[..p_idx].to_string();
            }
        }
        return trimmed.to_string();
    }
    trimmed.trim_end_matches(|c: char| c.is_ascii_digit()).to_string()
}

/// Unescapes `/proc/mounts` octal escape sequences (`\040` space, `\011` tab, `\012` newline, `\134` `\`).
#[cfg_attr(target_os = "windows", allow(dead_code))]
fn unescape_proc_mount_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'\\' && i + 3 < bytes.len() {
            let o1 = bytes[i + 1];
            let o2 = bytes[i + 2];
            let o3 = bytes[i + 3];
            if (b'0'..=b'3').contains(&o1)
                && (b'0'..=b'7').contains(&o2)
                && (b'0'..=b'7').contains(&o3)
            {
                let val = ((o1 - b'0') << 6) | ((o2 - b'0') << 3) | (o3 - b'0');
                out.push(val);
                i += 4;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(not(target_os = "windows"))]
fn query_unix_mount_space_bytes(path: &str) -> (u64, u64) {
    let Ok(c_path) = std::ffi::CString::new(path) else {
        return (0, 0);
    };
    let mut st: libc::statvfs = unsafe { std::mem::zeroed() };
    let rc = unsafe { libc::statvfs(c_path.as_ptr(), &mut st as *mut libc::statvfs) };
    if rc != 0 {
        return (0, 0);
    }
    let frsize = if st.f_frsize > 0 {
        st.f_frsize as u64
    } else {
        st.f_bsize as u64
    };
    let total = (st.f_blocks as u64).saturating_mul(frsize);
    let free = (st.f_bavail as u64).saturating_mul(frsize);
    (free, total)
}

#[cfg(not(target_os = "windows"))]
pub fn discover_removable_usb_drives() -> Vec<RemovableUsbDriveDto> {
    let Ok(mounts) = std::fs::read_to_string("/proc/mounts") else {
        return Vec::new();
    };
    let mut drives = Vec::new();
    for line in mounts.lines() {
        let mut parts = line.split_whitespace();
        let Some(dev) = parts.next() else { continue };
        let Some(mount_point) = parts.next() else { continue };
        if !dev.starts_with("/dev/") {
            continue;
        }
        let base_block = extract_linux_base_block_device(dev);
        if base_block.is_empty() {
            continue;
        }
        let rem_path = format!("/sys/block/{base_block}/removable");
        let is_rem = std::fs::read_to_string(rem_path)
            .map(|s| s.trim() == "1")
            .unwrap_or(false);
        if !is_rem {
            continue;
        }
        let unescaped = unescape_proc_mount_path(mount_point);
        let p = Path::new(&unescaped);
        let volume_label = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("USB")
            .to_string();
        let (free_bytes, total_bytes) = query_unix_mount_space_bytes(&unescaped);
        drives.push(RemovableUsbDriveDto {
            drive_path: unescaped.clone(),
            volume_label,
            free_bytes,
            total_bytes,
            is_writable: probe_dir_writable(p),
        });
    }
    drives
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_discover_removable_usb_drives_native_no_panic() {
        let drives = discover_removable_usb_drives();
        for d in drives {
            assert!(!d.drive_path.is_empty());
        }
        assert_eq!(extract_linux_base_block_device("/dev/sda1"), "sda");
        assert_eq!(extract_linux_base_block_device("/dev/mmcblk0p1"), "mmcblk0");
        assert_eq!(extract_linux_base_block_device("/dev/nvme0n1p2"), "nvme0n1");
        assert_eq!(
            unescape_proc_mount_path("/media/pi/USB\\040BACKUP\\1341"),
            "/media/pi/USB BACKUP\\1"
        );
    }
}
