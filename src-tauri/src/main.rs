#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

//! RUBE-STOCK-POS v4.0 Single-Binary Native Desktop & Kiosk Shell
//!
//! Architecture & IP Hardening:
//! - Zero Node.js runtime, zero plaintext `.ts`/`.sql` files on disk, zero localhost TCP `:4173`.
//! - Embeds `rube-app-server` (`axum::Router`) + `rube-core-engine` (SQLCipher 4.x AES-256-CBC + HMAC-SHA512)
//!   directly inside the Tauri v2 process via in-memory `rubeipc://` (`http://rubeipc.localhost` on Windows).
//! - Per-boot 256-bit CSPRNG `X-Rube-Ipc-Nonce` enforced in constant time on all API calls.
//! - Low-spec Tokio runtime (`2..=4` worker threads, `1 MB` thread stack) + `PoolMemoryProfile::AutoDetect`
//!   for 2–4 GB RAM Celeron POS terminals.
//! - On-demand LAN listeners (`:4174` Guest QR, `:4175` Staff TLS 1.3) bind ONLY when explicitly enabled.
//! - Release build locks down WebView2 (disables DevTools, F12/Ctrl+U/Ctrl+Shift+I accelerators, context menu,
//!   status bar) and applies anti-debug checks on Windows.

use axum::body::Body as AxumBody;
use axum::http::{HeaderName as AxumHeaderName, HeaderValue as AxumHeaderValue, Method as AxumMethod, Request as AxumRequest};
use axum::Router as AxumRouter;
use http_body_util::BodyExt;
use obfstr::obfstr;
use rube_app_server::{
    bootstrap_sqlcipher_engine_with_keystore, bootstrap_sqlcipher_engine_with_keystore_or_recovery,
    build_core_pos_router, build_keystore_recovery_router, AppServerOptions, AppState,
    KeystoreBootstrapError,
};
use rube_core_engine::db::pool::PoolMemoryProfile;
use std::env;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tauri::Manager;
use tokio::runtime::Runtime;
use tower::ServiceExt;

static SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);

const MAIN_WINDOW_TITLE: &str = "RUBE-STOCK-POS v4.0";

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopShellInfo {
    is_tauri: bool,
    kiosk_mode: bool,
    api_base_url: String,
    db_path: String,
    runtime_mode: String,
    cipher_version: String,
}

struct ManagedDesktopRuntime {
    rt: Runtime,
    state: Arc<AppState>,
    db_path: PathBuf,
    api_base_url: String,
}

fn rube_ipc_api_base_url() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "http://rubeipc.localhost"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "rubeipc://localhost"
    }
}

fn resolve_data_base_dir() -> PathBuf {
    #[cfg(target_os = "windows")]
    {
        let base_dir = env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
        base_dir.join("RubeStockPOS")
    }
    #[cfg(not(target_os = "windows"))]
    {
        if let Some(xdg) = env::var_os("XDG_DATA_HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(xdg).join("rube-stock-pos");
        }
        if let Some(home) = env::var_os("HOME").filter(|v| !v.is_empty()) {
            return PathBuf::from(home).join(".local").join("share").join("rube-stock-pos");
        }
        env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join("rube-stock-pos-data")
    }
}

fn resolve_production_db_path() -> PathBuf {
    if let Some(explicit) = env::var_os("RUBE_POS_DB_PATH").filter(|v| !v.is_empty()) {
        let p = PathBuf::from(explicit);
        if let Some(parent) = p.parent() {
            let _ = fs::create_dir_all(parent);
        }
        return p;
    }
    let data_dir = resolve_data_base_dir().join("data");
    let _ = fs::create_dir_all(&data_dir);
    data_dir.join("rube_pos_v4.db")
}

fn generate_boot_ipc_nonce() -> Result<String, String> {
    let mut bytes = [0u8; 32];
    getrandom::getrandom(&mut bytes).map_err(|e| format!("CSPRNG boot nonce failed: {e}"))?;
    Ok(hex::encode(bytes))
}

fn build_low_spec_tokio_runtime() -> Result<Runtime, String> {
    let workers = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2)
        .clamp(2, 4);
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .thread_stack_size(1024 * 1024)
        .thread_name("rube-pos-rt")
        .enable_all()
        .build()
        .map_err(|e| format!("Failed to build Tokio runtime: {e}"))
}

fn is_valid_webview2_version(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed == "0.0.0.0" {
        return false;
    }
    trimmed
        .chars()
        .next()
        .map(|c| c.is_ascii_digit())
        .unwrap_or(false)
}

#[cfg(target_os = "windows")]
mod win32 {
    use std::ffi::c_void;

    pub const SW_RESTORE: i32 = 9;
    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as i32 as isize;
    const HKEY_LOCAL_MACHINE: isize = 0x8000_0002u32 as i32 as isize;
    const KEY_READ: u32 = 0x0002_0019;
    const REG_SZ: u32 = 1;
    const ERROR_SUCCESS: i32 = 0;

    #[link(name = "advapi32")]
    extern "system" {
        pub fn RegOpenKeyExW(
            h_key: isize,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut isize,
        ) -> i32;
        pub fn RegQueryValueExW(
            h_key: isize,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> i32;
        pub fn RegCloseKey(h_key: isize) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        pub fn CloseHandle(h_object: isize) -> i32;
        pub fn CreateMutexW(
            lp_mutex_attributes: *const c_void,
            b_initial_owner: i32,
            lp_name: *const u16,
        ) -> isize;
        pub fn GetLastError() -> u32;
        #[cfg(not(debug_assertions))]
        pub fn IsDebuggerPresent() -> i32;
        #[cfg(not(debug_assertions))]
        pub fn GetCurrentProcess() -> isize;
        #[cfg(not(debug_assertions))]
        pub fn CheckRemoteDebuggerPresent(h_process: isize, pb_debugger_present: *mut i32) -> i32;
    }

    #[link(name = "user32")]
    extern "system" {
        pub fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        pub fn EnumWindows(
            lp_enum_func: extern "system" fn(isize, isize) -> i32,
            l_param: isize,
        ) -> i32;
        pub fn GetWindowTextW(h_wnd: isize, lp_string: *mut u16, n_max_count: i32) -> i32;
        pub fn IsWindowVisible(h_wnd: isize) -> i32;
        pub fn ShowWindow(h_wnd: isize, n_cmd_show: i32) -> i32;
        pub fn SetForegroundWindow(h_wnd: isize) -> i32;
        pub fn MessageBoxW(
            h_wnd: isize,
            lp_text: *const u16,
            lp_caption: *const u16,
            u_type: u32,
        ) -> i32;
    }

    extern "system" fn enum_find_rube_window(hwnd: isize, l_param: isize) -> i32 {
        unsafe {
            if IsWindowVisible(hwnd) == 0 {
                return 1;
            }
            let mut buf = [0u16; 256];
            let len = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            if len > 0 {
                let text = String::from_utf16_lossy(&buf[..len as usize]);
                if text.contains("RUBE-STOCK-POS") {
                    let out_ptr = l_param as *mut isize;
                    if !out_ptr.is_null() {
                        *out_ptr = hwnd;
                    }
                    return 0; // stop enumeration
                }
            }
            1
        }
    }

    /// Zero-TCP-port single-instance window focus helper via Win32 FindWindowW + EnumWindows fallback
    /// (handles dynamic window title changes from Dynamic Title Sync).
    pub fn focus_existing_window(title: &str) {
        let wide: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            let mut hwnd = FindWindowW(std::ptr::null(), wide.as_ptr());
            if hwnd == 0 {
                let mut found: isize = 0;
                let _ = EnumWindows(enum_find_rube_window, &mut found as *mut isize as isize);
                hwnd = found;
            }
            if hwnd != 0 {
                let _ = ShowWindow(hwnd, SW_RESTORE);
                let _ = SetForegroundWindow(hwnd);
            }
        }
    }

    pub fn show_fatal_error_dialog(title: &str, message: &str) {
        let title_w: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        let msg_w: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
        const MB_OK_ICONERROR: u32 = 0x0000_0010;
        unsafe {
            let _ = MessageBoxW(0, msg_w.as_ptr(), title_w.as_ptr(), MB_OK_ICONERROR);
        }
    }

    fn query_registry_sz(root_hkey: isize, subkey: &str, value_name: &str) -> Option<String> {
        let subkey_w: Vec<u16> = subkey.encode_utf16().chain(std::iter::once(0)).collect();
        let val_w: Vec<u16> = value_name.encode_utf16().chain(std::iter::once(0)).collect();
        let mut hkey: isize = 0;
        let open_rc = unsafe {
            RegOpenKeyExW(root_hkey, subkey_w.as_ptr(), 0, KEY_READ, &mut hkey)
        };
        if open_rc != ERROR_SUCCESS || hkey == 0 {
            return None;
        }
        let mut buf = [0u16; 128];
        let mut cb_data = (buf.len() * 2) as u32;
        let mut reg_type: u32 = 0;
        let query_rc = unsafe {
            RegQueryValueExW(
                hkey,
                val_w.as_ptr(),
                std::ptr::null_mut(),
                &mut reg_type,
                buf.as_mut_ptr() as *mut u8,
                &mut cb_data,
            )
        };
        unsafe {
            let _ = RegCloseKey(hkey);
        }
        if query_rc != ERROR_SUCCESS || reg_type != REG_SZ || cb_data < 2 {
            return None;
        }
        let u16_len = ((cb_data as usize) / 2).min(buf.len());
        let raw = String::from_utf16_lossy(&buf[..u16_len]);
        let trimmed = raw.trim_end_matches('\0').trim().to_string();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed)
        }
    }

    /// Detects Microsoft Edge WebView2 Evergreen Runtime (system-wide or per-user) or an explicit
    /// Fixed Version runtime folder before launching Tauri so legacy offline Windows 10 PCs show a
    /// clear localized guidance dialog instead of failing silently.
    pub fn detect_webview2_runtime_version() -> Option<String> {
        if let Some(folder) = std::env::var_os("WEBVIEW2_BROWSER_EXECUTABLE_FOLDER") {
            let p = std::path::PathBuf::from(folder);
            if p.is_dir() {
                return Some("fixed-version".to_string());
            }
        }
        const CANDIDATES: &[(isize, &str)] = &[
            (
                HKEY_LOCAL_MACHINE,
                r"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            ),
            (
                HKEY_LOCAL_MACHINE,
                r"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            ),
            (
                HKEY_CURRENT_USER,
                r"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
            ),
        ];
        for &(root, subkey) in CANDIDATES {
            if let Some(pv) = query_registry_sz(root, subkey, "pv") {
                if super::is_valid_webview2_version(&pv) {
                    return Some(pv);
                }
            }
        }
        None
    }

    #[cfg(not(debug_assertions))]
    pub fn abort_if_debugger_attached() {
        unsafe {
            if IsDebuggerPresent() != 0 {
                std::process::exit(0);
            }
            let mut remote_present: i32 = 0;
            if CheckRemoteDebuggerPresent(GetCurrentProcess(), &mut remote_present) != 0
                && remote_present != 0
            {
                std::process::exit(0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
#[allow(dead_code)]
struct SingleInstanceMutexGuard(isize);

#[cfg(target_os = "windows")]
impl Drop for SingleInstanceMutexGuard {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                let _ = win32::CloseHandle(self.0);
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn try_acquire_single_instance_mutex() -> (Option<SingleInstanceMutexGuard>, bool) {
    const ERROR_ALREADY_EXISTS: u32 = 183;
    let name: Vec<u16> = obfstr!("Local\\RubeStockPosDesktopSingleInstance_v4_0")
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    unsafe {
        let handle = win32::CreateMutexW(std::ptr::null(), 1, name.as_ptr());
        let already_running = win32::GetLastError() == ERROR_ALREADY_EXISTS;
        (Some(SingleInstanceMutexGuard(handle)), already_running)
    }
}

#[cfg(not(target_os = "windows"))]
#[allow(dead_code)]
struct SingleInstanceMutexGuard(Option<fs::File>);

#[cfg(not(target_os = "windows"))]
fn try_acquire_single_instance_mutex() -> (Option<SingleInstanceMutexGuard>, bool) {
    #[cfg(unix)]
    {
        use std::os::unix::io::AsRawFd;
        const LOCK_EX: i32 = 2;
        const LOCK_NB: i32 = 4;
        extern "C" {
            fn flock(fd: i32, operation: i32) -> i32;
        }
        let lock_dir = resolve_data_base_dir();
        let _ = fs::create_dir_all(&lock_dir);
        let lock_path = lock_dir.join("rube_pos_v4_instance.lock");
        if let Ok(file) = fs::OpenOptions::new()
            .create(true)
            .read(true)
            .write(true)
            .open(&lock_path)
        {
            let rc = unsafe { flock(file.as_raw_fd(), LOCK_EX | LOCK_NB) };
            if rc != 0 {
                return (None, true);
            }
            return (Some(SingleInstanceMutexGuard(Some(file))), false);
        }
    }
    (Some(SingleInstanceMutexGuard(None)), false)
}

fn build_axum_request_from_tauri(
    tauri_req: tauri::http::Request<Vec<u8>>,
) -> Result<AxumRequest<AxumBody>, String> {
    let method = AxumMethod::from_bytes(tauri_req.method().as_str().as_bytes())
        .map_err(|e| format!("Invalid HTTP method: {e}"))?;
    let path_and_query = tauri_req
        .uri()
        .path_and_query()
        .map(|pq| pq.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("/");

    let mut builder = AxumRequest::builder().method(method).uri(path_and_query);
    let mut has_host = false;
    for (name, value) in tauri_req.headers().iter() {
        let lower = name.as_str();
        if lower.eq_ignore_ascii_case("host") {
            has_host = true;
        }
        if let (Ok(aname), Ok(aval)) = (
            AxumHeaderName::from_bytes(name.as_str().as_bytes()),
            AxumHeaderValue::from_bytes(value.as_bytes()),
        ) {
            builder = builder.header(aname, aval);
        }
    }
    if !has_host {
        builder = builder.header("host", "rubeipc.localhost");
    }

    builder
        .body(AxumBody::from(tauri_req.into_body()))
        .map_err(|e| format!("Failed to construct in-memory Axum request: {e}"))
}

async fn dispatch_in_memory_axum(
    router: AxumRouter,
    tauri_req: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    let axum_req = match build_axum_request_from_tauri(tauri_req) {
        Ok(r) => r,
        Err(msg) => {
            let body = serde_json::json!({ "error": msg }).to_string().into_bytes();
            return tauri::http::Response::builder()
                .status(400)
                .header("content-type", "application/json")
                .body(body)
                .unwrap_or_default();
        }
    };

    match router.oneshot(axum_req).await {
        Ok(axum_resp) => {
            let status_u16 = axum_resp.status().as_u16();
            let headers = axum_resp.headers().clone();
            let collected = match axum_resp.into_body().collect().await {
                Ok(c) => c.to_bytes().to_vec(),
                Err(e) => {
                    let body = serde_json::json!({ "error": format!("IPC response stream error: {e}") })
                        .to_string()
                        .into_bytes();
                    return tauri::http::Response::builder()
                        .status(500)
                        .header("content-type", "application/json")
                        .body(body)
                        .unwrap_or_default();
                }
            };

            let mut resp_builder = tauri::http::Response::builder().status(status_u16);
            for (name, value) in headers.iter() {
                resp_builder = resp_builder.header(name.as_str(), value.as_bytes());
            }
            resp_builder.body(collected).unwrap_or_default()
        }
        Err(err) => {
            let body = serde_json::json!({ "error": format!("In-memory router error: {err}") })
                .to_string()
                .into_bytes();
            tauri::http::Response::builder()
                .status(500)
                .header("content-type", "application/json")
                .body(body)
                .unwrap_or_default()
        }
    }
}

fn shutdown_desktop_runtime(app_handle: &tauri::AppHandle) {
    if SHUTTING_DOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(managed) = app_handle.try_state::<ManagedDesktopRuntime>() {
        managed.rt.block_on(async {
            managed.state.shutdown().await;
        });
    }
}

#[cfg(all(target_os = "windows", not(debug_assertions)))]
fn harden_release_webview2(win: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
    use windows_core::Interface;
    let _ = win.with_webview(|webview| unsafe {
        if let Ok(core) = webview.controller().CoreWebView2() {
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDevToolsEnabled(false);
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
                let _ = settings.SetIsStatusBarEnabled(false);
                // R3-M07: Disable browser accelerator keys (F5, Ctrl+R, Ctrl+P, Ctrl+Shift+I) via ICoreWebView2Settings3
                if let Ok(s3) = settings.cast::<ICoreWebView2Settings3>() {
                    let _ = s3.SetAreBrowserAcceleratorKeysEnabled(false);
                }
            }
        }
    });
}

#[cfg(not(all(target_os = "windows", not(debug_assertions))))]
fn harden_release_webview2(_win: &tauri::WebviewWindow) {}

#[tauri::command]
fn toggle_kiosk_fullscreen(window: tauri::Window, enable: Option<bool>) -> Result<bool, String> {
    let current = window.is_fullscreen().map_err(|e| e.to_string())?;
    let next = enable.unwrap_or(!current);
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn get_desktop_shell_info(
    window: tauri::Window,
    runtime: tauri::State<'_, ManagedDesktopRuntime>,
) -> DesktopShellInfo {
    let kiosk_mode = window.is_fullscreen().unwrap_or(false);
    DesktopShellInfo {
        is_tauri: true,
        kiosk_mode,
        api_base_url: runtime.api_base_url.clone(),
        db_path: runtime.db_path.to_string_lossy().into_owned(),
        runtime_mode: "PURE_RUST_SQLCIPHER_IN_MEMORY_IPC".to_string(),
        cipher_version: runtime.state.engine.cipher_version().to_string(),
    }
}

fn run_check_only_self_test() -> Result<(), String> {
    let _rt = build_low_spec_tokio_runtime()?;
    let _nonce = generate_boot_ipc_nonce()?;
    // Verify bundled SQLCipher engine opens an in-memory encrypted DB cleanly
    let test_dir = env::temp_dir().join(format!("rube_check_only_{}", std::process::id()));
    let _ = fs::remove_dir_all(&test_dir);
    fs::create_dir_all(&test_dir).map_err(|e| format!("Failed to create check temp dir: {e}"))?;
    let db_path = test_dir.join("smoke_v4.db");
    let ks_path = test_dir.join("keystore.manifest.json");
    let boot = bootstrap_sqlcipher_engine_with_keystore(
        &db_path,
        &ks_path,
        1,
        PoolMemoryProfile::UltraLowSpec2Gb,
    );
    let outcome = match boot {
        Ok((engine, _)) => {
            let ver = engine.cipher_version().to_string();
            let _ = engine.pool().checkpoint_wal_truncate();
            drop(engine);
            let raw = fs::read(&db_path).map_err(|e| format!("Read smoke DB failed: {e}"))?;
            if raw.len() >= 16 && &raw[..16] == b"SQLite format 3\0" {
                Err("CRITICAL: SQLCipher smoke DB is NOT encrypted!".to_string())
            } else if ver.trim().is_empty() {
                Err("CRITICAL: SQLCipher cipher_version is empty!".to_string())
            } else {
                Ok(())
            }
        }
        Err(e) => Err(e),
    };
    let _ = fs::remove_dir_all(&test_dir);
    outcome
}

fn main() {
    #[cfg(all(target_os = "windows", not(debug_assertions)))]
    win32::abort_if_debugger_attached();

    let args: Vec<String> = env::args().collect();
    let check_only = args.iter().any(|a| a == "--check-only");
    let kiosk_requested = args.iter().any(|a| a == "--kiosk");
    let clean_start_requested = args.iter().any(|a| a == "--clean-start")
        || env::var("RUBE_POS_CLEAN_START").ok().as_deref() == Some("1");
    let demo_mode = args.iter().any(|a| a == "--demo");
    let low_spec_forced = args.iter().any(|a| a == "--low-spec");
    let cli_recovery_passphrase: Option<String> = args
        .windows(2)
        .find(|w| w[0] == "--recover")
        .map(|w| w[1].trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            env::var("RUBE_POS_RECOVERY_PASSPHRASE")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });

    if check_only {
        if let Err(err) = run_check_only_self_test() {
            eprintln!("RUBE-STOCK-POS self-check FAILED: {err}");
            std::process::exit(1);
        }
        return;
    }

    #[cfg(target_os = "windows")]
    if win32::detect_webview2_runtime_version().is_none() {
        win32::show_fatal_error_dialog(
            "RUBE-STOCK-POS — ต้องติดตั้ง Microsoft Edge WebView2",
            "ไม่พบ Microsoft Edge WebView2 Runtime บนเครื่อง Windows นี้\n\
             (เครื่อง Windows 10 รุ่นเก่าที่ไม่ได้เชื่อมต่ออินเทอร์เน็ตอาจยังไม่มีตัวรันไทม์นี้)\n\n\
             วิธีแก้ไข:\n\
             1) รันไฟล์ติดตั้ง RubeStockPOS_4.0.0_x64_Setup.exe ใหม่อีกครั้ง\n\
                (หากเครื่องไม่มีอินเทอร์เน็ต ให้วางไฟล์ MicrosoftEdgeWebView2RuntimeInstallerX64.exe ไว้ในโฟลเดอร์เดียวกับตัวติดตั้ง หรือใช้รุ่น Setup_OfflineFull.exe)\n\
             2) หรือติดตั้ง Microsoft Edge WebView2 Evergreen Standalone (x64) แล้วเปิดโปรแกรมใหม่อีกครั้ง\n\n\
             [EN] Microsoft Edge WebView2 Runtime was not detected on this Windows PC.\n\
             Re-run RubeStockPOS_4.0.0_x64_Setup.exe (with MicrosoftEdgeWebView2RuntimeInstallerX64.exe next to it for offline PCs) or install Microsoft Edge WebView2 Runtime (x64).",
        );
        std::process::exit(2);
    }

    let (_single_instance_mutex, already_running) = try_acquire_single_instance_mutex();
    if already_running {
        #[cfg(target_os = "windows")]
        win32::focus_existing_window(MAIN_WINDOW_TITLE);
        return;
    }

    let db_path = resolve_production_db_path();
    let state_dir = db_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| resolve_data_base_dir().join("data"));
    let _ = fs::create_dir_all(&state_dir);
    let keystore_path = state_dir.join("keystore.manifest.json");

    let rt = build_low_spec_tokio_runtime().expect("Failed to initialize low-spec Tokio runtime");
    let mem_profile = if low_spec_forced {
        PoolMemoryProfile::UltraLowSpec2Gb
    } else {
        PoolMemoryProfile::AutoDetect
    };

    let boot_ipc_nonce = generate_boot_ipc_nonce().expect("Failed to generate 256-bit IPC nonce");
    let scheme_name = obfstr!("rubeipc").to_string();
    let api_base_url = rube_ipc_api_base_url().to_string();

    let (engine, _fresh_recovery) = match bootstrap_sqlcipher_engine_with_keystore_or_recovery(
        &db_path,
        &keystore_path,
        2,
        mem_profile,
        cli_recovery_passphrase.as_deref(),
    ) {
        Ok(v) => v,
        Err(KeystoreBootstrapError::PlatformUnsealFailed(reason)) => {
            // Hardware swap / OS profile reset detected: launch the built-in Dual-KEK Recovery
            // Window over `rubeipc://` so the owner can unlock Slot 2 & re-seal Slot 1 cleanly
            // instead of crashing on boot.
            let recovery_router = build_keystore_recovery_router(
                db_path.clone(),
                keystore_path.clone(),
                Some(boot_ipc_nonce.clone()),
                reason,
            );
            let rt_handle = rt.handle().clone();
            let api_base_for_init = api_base_url.clone();
            let nonce_for_init = boot_ipc_nonce.clone();
            let recovery_url: tauri::Url = format!("{api_base_url}/recovery")
                .parse()
                .expect("valid recovery rubeipc url");

            let _ = tauri::Builder::default()
                .register_asynchronous_uri_scheme_protocol(
                    &scheme_name,
                    move |_ctx, tauri_req, responder| {
                        let router_clone = recovery_router.clone();
                        rt_handle.spawn(async move {
                            let response = dispatch_in_memory_axum(router_clone, tauri_req).await;
                            responder.respond(response);
                        });
                    },
                )
                .setup(move |app| {
                    let init_script = format!(
                        "window.__RUBE_API_BASE__ = '{}'; window.__RUBE_IPC_NONCE__ = '{}';",
                        api_base_for_init, nonce_for_init
                    );
                    let win = tauri::WebviewWindowBuilder::new(
                        app,
                        "recovery",
                        tauri::WebviewUrl::External(recovery_url),
                    )
                    .title("RUBE-STOCK-POS v4.0 — Keystore Disaster Recovery")
                    .inner_size(680.0, 560.0)
                    .resizable(true)
                    .initialization_script(&init_script)
                    .build()?;
                    harden_release_webview2(&win);
                    let _ = win.set_focus();
                    Ok(())
                })
                .build(tauri::generate_context!())
                .expect("Failed to launch Keystore Disaster Recovery window")
                .run(|_, _| {});
            return;
        }
        Err(err) => {
            // R3-M07: Display native OS error dialog instead of silent panic/abort
            let msg = format!(
                "RUBE-STOCK-POS v4.0 cannot open the encrypted SQLCipher database or keystore.\n\nDetails: {err}\n\nPlease verify disk space, file permissions, or recover from a backup."
            );
            eprintln!("[RUBE-POS] FATAL STARTUP ERROR: {msg}");
            #[cfg(target_os = "windows")]
            win32::show_fatal_error_dialog("RUBE-STOCK-POS — Startup Error", &msg);
            std::process::exit(1);
        }
    };

    let mut opts = AppServerOptions::for_state_dir(state_dir.clone());
    opts.keystore_manifest_path = keystore_path;
    opts.require_first_run_wizard = clean_start_requested || !demo_mode;
    opts.enforce_api_session_auth = true;
    opts.required_ipc_nonce = Some(boot_ipc_nonce.clone());
    if let Ok(tid) = env::var("RUBE_POS_TERMINAL_ID") {
        if !tid.trim().is_empty() {
            opts.terminal_id = tid.trim().to_string();
        }
    }

    let app_state = AppState::new(engine, opts);
    rt.block_on(async {
        app_state.sync_background_services().await;
    });

    let core_router = build_core_pos_router(Arc::clone(&app_state));
    let rt_handle = rt.handle().clone();
    let api_base_for_init = api_base_url.clone();
    let nonce_for_init = boot_ipc_nonce.clone();

    let managed_runtime = ManagedDesktopRuntime {
        rt,
        state: Arc::clone(&app_state),
        db_path,
        api_base_url,
    };

    tauri::Builder::default()
        .manage(managed_runtime)
        .register_asynchronous_uri_scheme_protocol(&scheme_name, move |_ctx, tauri_req, responder| {
            let router_clone = core_router.clone();
            rt_handle.spawn(async move {
                let response = dispatch_in_memory_axum(router_clone, tauri_req).await;
                responder.respond(response);
            });
        })
        .setup(move |app| {
            #[cfg(not(debug_assertions))]
            let release_lockdown_js = "window.addEventListener('contextmenu',function(e){e.preventDefault();},true);window.addEventListener('keydown',function(e){var k=(e.key||'').toUpperCase();if(k==='F5'||k==='F12'||(e.ctrlKey&&(k==='R'||k==='P'||k==='U'))||(e.ctrlKey&&e.shiftKey&&(k==='I'||k==='J'||k==='C'||k==='R'))){e.preventDefault();e.stopPropagation();}},true);";
            #[cfg(debug_assertions)]
            let release_lockdown_js = "";

            let init_script = format!(
                "window.__RUBE_API_BASE__ = '{}'; window.__RUBE_IPC_NONCE__ = '{}'; window.__RUBE_DESKTOP_RUNTIME__ = '{}'; {}",
                api_base_for_init,
                nonce_for_init,
                obfstr!("RUST_SQLCIPHER_V4"),
                release_lockdown_js
            );
            let mut builder = tauri::WebviewWindowBuilder::new(
                app,
                "main",
                tauri::WebviewUrl::App("index.html".into()),
            )
            .title(MAIN_WINDOW_TITLE)
            .on_document_title_changed(|window, title| {
                let _ = window.set_title(&title);
            })
            .inner_size(1366.0, 840.0)
            .min_inner_size(1024.0, 700.0)
            .resizable(true)
            .initialization_script(&init_script);

            if kiosk_requested {
                builder = builder.fullscreen(true);
            } else {
                builder = builder.maximized(true);
            }

            let win = builder.build()?;
            harden_release_webview2(&win);
            let _ = win.set_focus();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            toggle_kiosk_fullscreen,
            get_desktop_shell_info
        ])
        .build(tauri::generate_context!())
        .expect("Failed to build RUBE-STOCK-POS v4.0 Tauri v2 application")
        .run(|app_handle, event| match event {
            tauri::RunEvent::WindowEvent {
                label,
                event: tauri::WindowEvent::Destroyed,
                ..
            } if label == "main" => {
                shutdown_desktop_runtime(app_handle);
            }
            tauri::RunEvent::Exit => {
                shutdown_desktop_runtime(app_handle);
            }
            _ => {}
        });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_boot_ipc_nonce_is_256_bit_hex() {
        let n1 = generate_boot_ipc_nonce().unwrap();
        let n2 = generate_boot_ipc_nonce().unwrap();
        assert_eq!(n1.len(), 64);
        assert_eq!(n2.len(), 64);
        assert_ne!(n1, n2);
        assert!(n1.bytes().all(|b| b.is_ascii_hexdigit()));
    }

    #[test]
    fn test_tauri_rubeipc_request_conversion_and_in_memory_dispatch() {
        let rt = build_low_spec_tokio_runtime().unwrap();
        let test_dir = env::temp_dir().join(format!("rube_tauri_ipc_test_{}", std::process::id()));
        let _ = fs::remove_dir_all(&test_dir);
        fs::create_dir_all(&test_dir).unwrap();
        let db_path = test_dir.join("ipc_test.db");
        let ks_path = test_dir.join("keystore.manifest.json");
        let (engine, _) = bootstrap_sqlcipher_engine_with_keystore(
            &db_path,
            &ks_path,
            1,
            PoolMemoryProfile::UltraLowSpec2Gb,
        )
        .unwrap();
        let nonce = generate_boot_ipc_nonce().unwrap();
        let mut opts = AppServerOptions::for_state_dir(test_dir.clone());
        opts.keystore_manifest_path = ks_path;
        opts.required_ipc_nonce = Some(nonce.clone());
        let state = AppState::new(engine, opts);
        let router = build_core_pos_router(Arc::clone(&state));

        // 1. Request WITHOUT X-Rube-Ipc-Nonce -> HTTP 403 Forbidden (Zero localhost TCP!)
        let req_no_nonce = tauri::http::Request::builder()
            .method("GET")
            .uri("http://rubeipc.localhost/api/health")
            .header("origin", "http://tauri.localhost")
            .body(Vec::new())
            .unwrap();
        let resp_denied = rt.block_on(dispatch_in_memory_axum(router.clone(), req_no_nonce));
        assert_eq!(resp_denied.status().as_u16(), 403);

        // 2. Request WITH valid X-Rube-Ipc-Nonce -> HTTP 200 OK + CORS Allow-Origin
        let req_valid = tauri::http::Request::builder()
            .method("GET")
            .uri("http://rubeipc.localhost/api/health")
            .header("origin", "http://tauri.localhost")
            .header("x-rube-ipc-nonce", nonce.as_str())
            .body(Vec::new())
            .unwrap();
        let resp_ok = rt.block_on(dispatch_in_memory_axum(router, req_valid));
        assert_eq!(resp_ok.status().as_u16(), 200);
        let parsed: serde_json::Value = serde_json::from_slice(resp_ok.body()).unwrap();
        assert_eq!(parsed["ok"], true);
        assert_eq!(parsed["service"], "RUBE-STOCK-POS-RUST");
        assert_eq!(
            resp_ok
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("http://tauri.localhost")
        );

        rt.block_on(state.shutdown());
        let _ = fs::remove_dir_all(&test_dir);
    }

    #[test]
    fn test_webview2_version_validation_rules() {
        assert!(!is_valid_webview2_version(""));
        assert!(!is_valid_webview2_version("   "));
        assert!(!is_valid_webview2_version("0.0.0.0"));
        assert!(!is_valid_webview2_version(" 0.0.0.0 "));
        assert!(!is_valid_webview2_version("invalid"));
        assert!(is_valid_webview2_version("131.0.2903.86"));
        assert!(is_valid_webview2_version("120.0.2210.91"));
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn test_detect_webview2_runtime_on_windows_host() {
        // Exercises Win32 advapi32 RegOpenKeyExW/RegQueryValueExW FFI safely.
        // If WebView2 is present on the host, the detected version must pass validation.
        if let Some(ver) = win32::detect_webview2_runtime_version() {
            assert!(
                ver == "fixed-version" || is_valid_webview2_version(&ver),
                "unexpected detected WebView2 version: {ver}"
            );
        }
    }
}
