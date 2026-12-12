//! UPS USB-HID Power-Loss Monitor (`UPS_HAL`)
//!
//! Enforces 3-Tier Data Resilience:
//! - Processes USB-HID Power Device Page (`0x84`) reports + OS native power polling
//!   (`GetSystemPowerStatus` on Windows, `/sys/class/power_supply` on Linux)
//! - Immediately invokes emergency `PRAGMA wal_checkpoint(TRUNCATE);` callback when `ac_present == false`
//! - Enters `LOW_POWER_READ_ONLY_LOCK` when battery `<= low_battery_threshold_pct` (default 20%)
//!   or `estimated_runtime_seconds <= 120` to prevent mid-write power loss corruption.

use rube_shared_contracts::hal_events::UpsPowerStateEvent;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

const DEFAULT_CHECKPOINT_MIN_INTERVAL_SECS: u64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UpsProtectionState {
    NormalAcOnline,
    OnBatteryCheckpointTriggered,
    LowPowerReadOnlyLock,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum UpsAlertSeverity {
    None,
    WarningOnBattery,
    CriticalLowBatteryLock,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsUiAlertBannerDto {
    pub visible: bool,
    pub severity: UpsAlertSeverity,
    pub headline_thai: String,
    pub battery_charge_percent: u8,
    pub estimated_runtime_seconds: u32,
    pub wal_checkpoint_flushed: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpsHidPowerReport {
    pub ac_present: bool,
    pub battery_charge_percent: u8,
    pub estimated_runtime_seconds: u32,
}

type WalCheckpointCallback = Arc<dyn Fn(&UpsPowerStateEvent) + Send + Sync>;
type StateChangeCallback = Arc<dyn Fn(UpsProtectionState, &UpsPowerStateEvent) + Send + Sync>;

struct MonitorInner {
    current_state: UpsProtectionState,
    checkpoint_count: u64,
    last_checkpoint_at: Option<Instant>,
    last_checkpoint_ok: bool,
    last_checkpoint_error: Option<String>,
    last_battery_charge_percent: u8,
    last_estimated_runtime_seconds: u32,
    /// When a manual/HIL power-loss simulation (`ac_present == false`) is active,
    /// ignore OS desktop AC-online polls so the simulated write lock stays enforced
    /// until restored explicitly (or until real OS power actually goes off-AC).
    manual_override_active: bool,
}

pub struct UpsPowerHidMonitor {
    inner: Mutex<MonitorInner>,
    low_battery_threshold_pct: u8,
    checkpoint_min_interval: Duration,
    on_checkpoint: WalCheckpointCallback,
    on_state_changed: RwLock<Option<StateChangeCallback>>,
}

impl UpsPowerHidMonitor {
    pub fn new(
        low_battery_threshold_pct: u8,
        on_checkpoint: WalCheckpointCallback,
        on_state_changed: Option<StateChangeCallback>,
    ) -> Self {
        Self::new_with_checkpoint_interval(
            low_battery_threshold_pct,
            Duration::from_secs(DEFAULT_CHECKPOINT_MIN_INTERVAL_SECS),
            on_checkpoint,
            on_state_changed,
        )
    }

    pub fn new_with_checkpoint_interval(
        low_battery_threshold_pct: u8,
        checkpoint_min_interval: Duration,
        on_checkpoint: WalCheckpointCallback,
        on_state_changed: Option<StateChangeCallback>,
    ) -> Self {
        Self {
            inner: Mutex::new(MonitorInner {
                current_state: UpsProtectionState::NormalAcOnline,
                checkpoint_count: 0,
                last_checkpoint_at: None,
                last_checkpoint_ok: true,
                last_checkpoint_error: None,
                last_battery_charge_percent: 100,
                last_estimated_runtime_seconds: 3_600,
                manual_override_active: false,
            }),
            low_battery_threshold_pct,
            checkpoint_min_interval,
            on_checkpoint,
            on_state_changed: RwLock::new(on_state_changed),
        }
    }

    /// Attaches or replaces the state-transition callback after construction (e.g. Cloud alert publisher).
    pub fn set_on_state_changed(&self, cb: StateChangeCallback) {
        if let Ok(mut guard) = self.on_state_changed.write() {
            *guard = Some(cb);
        }
    }

    /// Records whether the most recent WAL checkpoint callback succeeded or failed.
    pub fn record_checkpoint_result(&self, result: Result<(), String>) {
        if let Ok(mut g) = self.inner.lock() {
            match result {
                Ok(()) => {
                    g.last_checkpoint_ok = true;
                    g.last_checkpoint_error = None;
                }
                Err(err) => {
                    g.last_checkpoint_ok = false;
                    g.last_checkpoint_error = Some(err);
                }
            }
        }
    }

    pub fn last_checkpoint_error(&self) -> Option<String> {
        self.inner
            .lock()
            .ok()
            .and_then(|g| g.last_checkpoint_error.clone())
    }

    pub fn get_protection_state(&self) -> UpsProtectionState {
        self.inner
            .lock()
            .map(|g| g.current_state)
            .unwrap_or(UpsProtectionState::NormalAcOnline)
    }

    pub fn get_emergency_checkpoint_count(&self) -> u64 {
        self.inner.lock().map(|g| g.checkpoint_count).unwrap_or(0)
    }

    pub fn is_write_locked_by_low_battery(&self) -> bool {
        self.get_protection_state() == UpsProtectionState::LowPowerReadOnlyLock
    }

    pub fn get_active_ui_alert_banner(&self) -> UpsUiAlertBannerDto {
        let g = self.inner.lock().expect("ups monitor lock");
        let ckpt_flushed = g.checkpoint_count > 0 && g.last_checkpoint_ok;
        match g.current_state {
            UpsProtectionState::NormalAcOnline => UpsUiAlertBannerDto {
                visible: false,
                severity: UpsAlertSeverity::None,
                headline_thai: "ระบบไฟฟ้าปกติ (AC Online)".to_string(),
                battery_charge_percent: g.last_battery_charge_percent,
                estimated_runtime_seconds: g.last_estimated_runtime_seconds,
                wal_checkpoint_flushed: false,
            },
            UpsProtectionState::LowPowerReadOnlyLock => UpsUiAlertBannerDto {
                visible: true,
                severity: UpsAlertSeverity::CriticalLowBatteryLock,
                headline_thai: format!(
                    "วิกฤต: แบตเตอรี่ UPS เหลือ {}% — ล็อกการบันทึกข้อมูลชั่วคราว (Read-Only) เพื่อป้องกันฐานข้อมูลเสียหาย",
                    g.last_battery_charge_percent
                ),
                battery_charge_percent: g.last_battery_charge_percent,
                estimated_runtime_seconds: g.last_estimated_runtime_seconds,
                wal_checkpoint_flushed: ckpt_flushed,
            },
            UpsProtectionState::OnBatteryCheckpointTriggered => UpsUiAlertBannerDto {
                visible: true,
                severity: UpsAlertSeverity::WarningOnBattery,
                headline_thai: if ckpt_flushed {
                    format!(
                        "แจ้งเตือนไฟดับ: กำลังใช้ไฟสำรองจาก UPS ({}%) — บันทึก WAL Checkpoint ลงดิสก์เรียบร้อยแล้ว",
                        g.last_battery_charge_percent
                    )
                } else {
                    format!(
                        "แจ้งเตือนไฟดับ: กำลังใช้ไฟสำรองจาก UPS ({}%) — กำลังลองบันทึก WAL Checkpoint ลงดิสก์ซ้ำ (ยังค้างอยู่)",
                        g.last_battery_charge_percent
                    )
                },
                battery_charge_percent: g.last_battery_charge_percent,
                estimated_runtime_seconds: g.last_estimated_runtime_seconds,
                wal_checkpoint_flushed: ckpt_flushed,
            },
        }
    }

    /// Processes an explicit HIL / operator-injected UPS report (`/api/hal/ups-state`).
    /// While `ac_present == false`, marks `manual_override_active = true` so periodic OS
    /// desktop AC-online polling does not silently clear the simulated read-only write lock.
    pub fn handle_manual_override_report(&self, report: UpsHidPowerReport) -> UpsProtectionState {
        if let Ok(mut g) = self.inner.lock() {
            g.manual_override_active = !report.ac_present;
        }
        self.handle_hid_power_report(report)
    }

    /// Processes a periodic native OS power poll (`GetSystemPowerStatus` / `/sys/class/power_supply`).
    /// If a manual/HIL off-AC simulation is active and the OS reports AC online, preserves the
    /// active simulated UPS state instead of clearing the lock 3 seconds later.
    pub fn handle_os_poll_report(&self, report: UpsHidPowerReport) -> UpsProtectionState {
        if report.ac_present {
            if let Ok(g) = self.inner.lock() {
                if g.manual_override_active {
                    return g.current_state;
                }
            }
        }
        self.handle_hid_power_report(report)
    }

    pub fn handle_hid_power_report(&self, report: UpsHidPowerReport) -> UpsProtectionState {
        let next_state = if report.ac_present {
            UpsProtectionState::NormalAcOnline
        } else if report.battery_charge_percent <= self.low_battery_threshold_pct
            || report.estimated_runtime_seconds <= 120
        {
            UpsProtectionState::LowPowerReadOnlyLock
        } else {
            UpsProtectionState::OnBatteryCheckpointTriggered
        };

        let now = Instant::now();
        let (prev_state, should_checkpoint) = {
            let mut g = self.inner.lock().expect("ups monitor lock");
            let prev = g.current_state;
            g.current_state = next_state;
            g.last_battery_charge_percent = report.battery_charge_percent;
            g.last_estimated_runtime_seconds = report.estimated_runtime_seconds;

            // Avoid writer thrashing under frequent 3-second polling:
            // trigger WAL checkpoint immediately on any off-AC state transition (e.g. AC->Battery
            // or Battery->LowPowerReadOnlyLock), or when the minimum throttle interval has elapsed
            // while remaining on battery (or if the previous checkpoint attempt failed).
            let should_ckpt = if report.ac_present {
                g.last_checkpoint_at = None;
                false
            } else {
                let state_changed = next_state != prev;
                let interval_elapsed = g
                    .last_checkpoint_at
                    .map(|t| now.saturating_duration_since(t) >= self.checkpoint_min_interval)
                    .unwrap_or(true);
                let retry_after_failure = !g.last_checkpoint_ok;
                let trigger = state_changed || interval_elapsed || retry_after_failure;
                if trigger {
                    g.checkpoint_count += 1;
                    g.last_checkpoint_at = Some(now);
                }
                trigger
            };
            (prev, should_ckpt)
        };

        let event = UpsPowerStateEvent {
            ac_present: report.ac_present,
            battery_charge_percent: report.battery_charge_percent,
            estimated_runtime_seconds: report.estimated_runtime_seconds,
            triggered_wal_checkpoint: should_checkpoint,
        };

        if should_checkpoint {
            (self.on_checkpoint)(&event);
        }
        if next_state != prev_state {
            let cb_opt = self
                .on_state_changed
                .read()
                .ok()
                .and_then(|g| g.clone());
            if let Some(cb) = cb_opt {
                cb(next_state, &event);
            }
        }
        next_state
    }
}

/// Native OS power / UPS battery status probe (Windows `GetSystemPowerStatus`, Linux `/sys/class/power_supply`).
#[cfg(target_os = "windows")]
pub fn poll_os_power_status() -> Option<UpsHidPowerReport> {
    #[repr(C)]
    struct SystemPowerStatus {
        ac_line_status: u8,
        battery_flag: u8,
        battery_life_percent: u8,
        system_status_flag: u8,
        battery_life_time: u32,
        battery_full_life_time: u32,
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn GetSystemPowerStatus(lp_system_power_status: *mut SystemPowerStatus) -> i32;
    }

    let mut status = SystemPowerStatus {
        ac_line_status: 255,
        battery_flag: 0,
        battery_life_percent: 255,
        system_status_flag: 0,
        battery_life_time: u32::MAX,
        battery_full_life_time: u32::MAX,
    };
    let ok = unsafe { GetSystemPowerStatus(&mut status) };
    if ok == 0 {
        return None;
    }
    // 0 = Offline (On Battery), 1 = Online (AC), 255 = Unknown (treat unknown desktop as AC online)
    let ac_present = status.ac_line_status != 0;
    let pct = if status.battery_life_percent <= 100 {
        status.battery_life_percent
    } else {
        100
    };
    let runtime = if status.battery_life_time == u32::MAX {
        3_600
    } else {
        status.battery_life_time
    };
    Some(UpsHidPowerReport {
        ac_present,
        battery_charge_percent: pct,
        estimated_runtime_seconds: runtime,
    })
}

#[cfg(not(target_os = "windows"))]
pub fn poll_os_power_status() -> Option<UpsHidPowerReport> {
    let ps_dir = std::path::Path::new("/sys/class/power_supply");
    let entries = std::fs::read_dir(ps_dir).ok()?;
    let mut ac_present = true;
    let mut battery_pct: u8 = 100;
    let mut runtime_sec: u32 = 3_600;
    let mut found_any = false;

    for entry in entries.flatten() {
        let p = entry.path();
        let kind = std::fs::read_to_string(p.join("type"))
            .unwrap_or_default()
            .trim()
            .to_string();
        if kind == "Mains" || kind == "UPS" {
            found_any = true;
            if let Ok(online) = std::fs::read_to_string(p.join("online")) {
                if online.trim() == "0" {
                    ac_present = false;
                }
            }
        }
        if kind == "Battery" || kind == "UPS" {
            found_any = true;
            if let Ok(cap) = std::fs::read_to_string(p.join("capacity")) {
                if let Ok(parsed) = cap.trim().parse::<u8>() {
                    battery_pct = parsed.min(100);
                }
            }
            if let Ok(t) = std::fs::read_to_string(p.join("time_to_empty_now")) {
                if let Ok(parsed) = t.trim().parse::<u32>() {
                    runtime_sec = parsed;
                }
            }
        }
    }

    if !found_any {
        return None;
    }
    Some(UpsHidPowerReport {
        ac_present,
        battery_charge_percent: battery_pct,
        estimated_runtime_seconds: runtime_sec,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn test_ups_power_loss_triggers_checkpoint_and_low_battery_lock() {
        let checkpoints = Arc::new(AtomicUsize::new(0));
        let cp_clone = checkpoints.clone();
        let monitor = UpsPowerHidMonitor::new(
            20,
            Arc::new(move |_| {
                cp_clone.fetch_add(1, Ordering::SeqCst);
            }),
            None,
        );

        assert_eq!(monitor.get_protection_state(), UpsProtectionState::NormalAcOnline);
        assert!(!monitor.is_write_locked_by_low_battery());

        let s1 = monitor.handle_hid_power_report(UpsHidPowerReport {
            ac_present: false,
            battery_charge_percent: 65,
            estimated_runtime_seconds: 900,
        });
        assert_eq!(s1, UpsProtectionState::OnBatteryCheckpointTriggered);
        assert_eq!(checkpoints.load(Ordering::SeqCst), 1);
        assert!(!monitor.is_write_locked_by_low_battery());

        let s2 = monitor.handle_hid_power_report(UpsHidPowerReport {
            ac_present: false,
            battery_charge_percent: 18,
            estimated_runtime_seconds: 180,
        });
        assert_eq!(s2, UpsProtectionState::LowPowerReadOnlyLock);
        assert!(monitor.is_write_locked_by_low_battery());
        assert_eq!(checkpoints.load(Ordering::SeqCst), 2);
        assert!(monitor.get_active_ui_alert_banner().visible);

        // Smoke-check OS native power probe does not panic
        let _ = poll_os_power_status();
    }

    #[test]
    fn test_c2_ups_checkpoint_throttling_failure_retry_and_state_change_callback() {
        let checkpoints = Arc::new(AtomicUsize::new(0));
        let state_changes = Arc::new(AtomicUsize::new(0));
        let cp_clone = checkpoints.clone();
        let sc_clone = state_changes.clone();

        let monitor = UpsPowerHidMonitor::new_with_checkpoint_interval(
            20,
            Duration::from_secs(60),
            Arc::new(move |_| {
                cp_clone.fetch_add(1, Ordering::SeqCst);
            }),
            None,
        );
        monitor.set_on_state_changed(Arc::new(move |_, _| {
            sc_clone.fetch_add(1, Ordering::SeqCst);
        }));

        // 5 consecutive identical OnBattery reports within < 60s -> only 1 checkpoint (no writer thrashing!)
        for pct in [80u8, 79, 78, 77, 76] {
            let st = monitor.handle_hid_power_report(UpsHidPowerReport {
                ac_present: false,
                battery_charge_percent: pct,
                estimated_runtime_seconds: 900,
            });
            assert_eq!(st, UpsProtectionState::OnBatteryCheckpointTriggered);
        }
        assert_eq!(checkpoints.load(Ordering::SeqCst), 1);
        assert_eq!(state_changes.load(Ordering::SeqCst), 1);

        // Recording a checkpoint failure marks banner unflushed and triggers immediate retry on next poll
        monitor.record_checkpoint_result(Err("WAL busy".to_string()));
        assert!(!monitor.get_active_ui_alert_banner().wal_checkpoint_flushed);
        assert_eq!(monitor.last_checkpoint_error().as_deref(), Some("WAL busy"));

        monitor.handle_hid_power_report(UpsHidPowerReport {
            ac_present: false,
            battery_charge_percent: 75,
            estimated_runtime_seconds: 850,
        });
        assert_eq!(checkpoints.load(Ordering::SeqCst), 2);
        monitor.record_checkpoint_result(Ok(()));
        assert!(monitor.get_active_ui_alert_banner().wal_checkpoint_flushed);

        // Transitioning into LowPowerReadOnlyLock fires an immediate final checkpoint + state change
        let locked = monitor.handle_hid_power_report(UpsHidPowerReport {
            ac_present: false,
            battery_charge_percent: 15,
            estimated_runtime_seconds: 110,
        });
        assert_eq!(locked, UpsProtectionState::LowPowerReadOnlyLock);
        assert_eq!(checkpoints.load(Ordering::SeqCst), 3);
        assert_eq!(state_changes.load(Ordering::SeqCst), 2);
    }

    #[test]
    fn test_manual_hil_override_not_cleared_by_os_ac_online_poll() {
        let monitor = UpsPowerHidMonitor::new(20, Arc::new(|_| {}), None);

        // Simulate HIL operator triggering 15% critical battery write lock
        let st = monitor.handle_manual_override_report(UpsHidPowerReport {
            ac_present: false,
            battery_charge_percent: 15,
            estimated_runtime_seconds: 90,
        });
        assert_eq!(st, UpsProtectionState::LowPowerReadOnlyLock);
        assert!(monitor.is_write_locked_by_low_battery());

        // Desktop OS background poll reports AC online (100%): must NOT overwrite active HIL lock
        let polled = monitor.handle_os_poll_report(UpsHidPowerReport {
            ac_present: true,
            battery_charge_percent: 100,
            estimated_runtime_seconds: 3_600,
        });
        assert_eq!(polled, UpsProtectionState::LowPowerReadOnlyLock);
        assert!(monitor.is_write_locked_by_low_battery());
        assert_eq!(monitor.get_active_ui_alert_banner().battery_charge_percent, 15);

        // Explicit manual AC restore clears override and unlocks writes
        let restored = monitor.handle_manual_override_report(UpsHidPowerReport {
            ac_present: true,
            battery_charge_percent: 100,
            estimated_runtime_seconds: 3_600,
        });
        assert_eq!(restored, UpsProtectionState::NormalAcOnline);
        assert!(!monitor.is_write_locked_by_low_battery());
    }
}
