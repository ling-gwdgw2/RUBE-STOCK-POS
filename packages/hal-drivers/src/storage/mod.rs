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
        let dev_name = dev.trim_start_matches("/dev/");
        let base_block: String = dev_name
            .chars()
            .take_while(|c| !c.is_ascii_digit())
            .collect();
        let rem_path = format!("/sys/block/{base_block}/removable");
        let is_rem = std::fs::read_to_string(rem_path)
            .map(|s| s.trim() == "1")
            .unwrap_or(false);
        if !is_rem {
            continue;
        }
        let unescaped = mount_point.replace("\\040", " ");
        let p = Path::new(&unescaped);
        let volume_label = p
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("USB")
            .to_string();
        drives.push(RemovableUsbDriveDto {
            drive_path: unescaped.clone(),
            volume_label,
            free_bytes: 0,
            total_bytes: 0,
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
    }
}
