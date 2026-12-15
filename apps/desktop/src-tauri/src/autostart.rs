//! Windows launch-at-login (Auto-Start) manager using direct Win32 `advapi32` Registry APIs
//! (`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`) with first-run default enablement,
//! Task Manager `StartupApproved` reconciliation, dev-build protection, and `--autostart` detection.

use std::path::Path;

use serde::{Deserialize, Serialize};
use zalo_core::data_dir::{self, StoragePaths};

use crate::file_dialog;

pub const AUTOSTART_ARG: &str = "--autostart";

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoStartConfig {
    /// Marks whether first-run default autostart setup has already been executed.
    /// Ensures Auto-Update never re-enables autostart if the user manually turned it off.
    #[serde(default)]
    pub initialized: bool,
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// When `true` and launched with `--autostart`, Teza starts hidden in the system tray.
    /// Default `false` (opens main window directly like Zalo PC).
    #[serde(default)]
    pub start_minimized: bool,
}

impl Default for AutoStartConfig {
    fn default() -> Self {
        Self {
            initialized: false,
            enabled: true,
            start_minimized: false,
        }
    }
}

impl AutoStartConfig {
    pub fn load_from_file(path: &Path) -> Self {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        serde_json::from_str::<Self>(&raw).unwrap_or_default()
    }

    pub fn save_to_file(&self, path: &Path) -> Result<(), String> {
        let json = serde_json::to_string_pretty(self)
            .map_err(|e| format!("Không thể mã hóa cấu hình khởi động cùng Windows: {e}"))?;
        data_dir::write_private_atomic(path, json.as_bytes())
            .map_err(|e| format!("Không thể lưu cấu hình khởi động cùng Windows: {e}"))
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AutoStartStatusDto {
    pub enabled: bool,
    pub start_minimized: bool,
    pub supported: bool,
    pub disabled_by_os: bool,
    pub is_dev_build: bool,
}

/// Returns `true` when the executable belongs to a local development / Cargo build directory
/// so `cargo run` / `tauri dev` never registers a dev binary into Windows Startup.
pub fn is_dev_executable_path_for_build(exe_path: &Path, is_debug_build: bool) -> bool {
    if is_debug_build {
        return true;
    }
    let normalized = exe_path.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
    normalized.contains("\\target\\debug\\")
        || normalized.contains("\\target\\release\\")
        || normalized.contains("\\target\\deps\\")
}

pub fn is_current_dev_executable(exe_path: &Path) -> bool {
    is_dev_executable_path_for_build(exe_path, cfg!(debug_assertions))
}

/// Formats the Windows `Run` Registry command line: `"C:\...\Teza.exe" --autostart`.
pub fn build_run_command_line(exe_path: &Path) -> String {
    let display = file_dialog::normalize_os_display_path(exe_path);
    let clean = display.to_string_lossy().replace('"', "");
    format!("\"{clean}\" {AUTOSTART_ARG}")
}

/// Returns `true` if `StartupApproved\Run` binary payload marks the entry as disabled
/// in Windows Task Manager / Settings (`0x03`, `0x05`, `0x07`, ... vs enabled `0x02`/`0x06`).
pub fn is_startup_approved_disabled(raw: &[u8]) -> bool {
    matches!(raw.first(), Some(&b) if (b & 0x01) == 1)
}

/// Detects whether Teza was launched by Windows auto-start (`--autostart` CLI argument).
pub fn launched_with_autostart_arg<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    args.into_iter()
        .skip(1)
        .any(|a| a.as_ref().trim().eq_ignore_ascii_case(AUTOSTART_ARG))
}

#[cfg(target_os = "windows")]
mod win_reg {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr;

    use super::is_startup_approved_disabled;

    type HKey = isize;

    // Win32 `HKEY_CURRENT_USER` = `(HKEY)(ULONG_PTR)((LONG)0x80000001)` (sign-extended on 64-bit).
    const HKEY_CURRENT_USER: HKey = (-2_147_483_647_i32) as isize;
    const KEY_QUERY_VALUE: u32 = 0x0001;
    const KEY_SET_VALUE: u32 = 0x0002;
    const REG_SZ: u32 = 1;
    const REG_BINARY: u32 = 3;
    const ERROR_SUCCESS: u32 = 0;
    const ERROR_FILE_NOT_FOUND: u32 = 2;

    const RUN_SUBKEY: &str = "Software\\Microsoft\\Windows\\CurrentVersion\\Run";
    const STARTUP_APPROVED_SUBKEY: &str =
        "Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run";
    const RUN_VALUE_NAME: &str = "Teza";

    #[link(name = "advapi32")]
    extern "system" {
        fn RegCreateKeyExW(
            h_key: HKey,
            lp_sub_key: *const u16,
            reserved: u32,
            lp_class: *const u16,
            dw_options: u32,
            sam_desired: u32,
            lp_security_attributes: *const core::ffi::c_void,
            phk_result: *mut HKey,
            lpdw_disposition: *mut u32,
        ) -> u32;

        fn RegOpenKeyExW(
            h_key: HKey,
            lp_sub_key: *const u16,
            ul_options: u32,
            sam_desired: u32,
            phk_result: *mut HKey,
        ) -> u32;

        fn RegSetValueExW(
            h_key: HKey,
            lp_value_name: *const u16,
            reserved: u32,
            dw_type: u32,
            lp_data: *const u8,
            cb_data: u32,
        ) -> u32;

        fn RegDeleteValueW(h_key: HKey, lp_value_name: *const u16) -> u32;

        fn RegQueryValueExW(
            h_key: HKey,
            lp_value_name: *const u16,
            lp_reserved: *mut u32,
            lp_type: *mut u32,
            lp_data: *mut u8,
            lpcb_data: *mut u32,
        ) -> u32;

        fn RegCloseKey(h_key: HKey) -> u32;
    }

    struct RegKeyGuard(HKey);

    impl Drop for RegKeyGuard {
        fn drop(&mut self) {
            if self.0 != 0 {
                // SAFETY: `self.0` was returned by `RegOpenKeyExW` or `RegCreateKeyExW`.
                unsafe {
                    let _ = RegCloseKey(self.0);
                }
            }
        }
    }

    fn to_wide_nul(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(Some(0)).collect()
    }

    pub fn read_run_value() -> Option<String> {
        let subkey = to_wide_nul(RUN_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let mut hkey: HKey = 0;
        // SAFETY: Valid NUL-terminated UTF-16 subkey pointer and stack output handle.
        let open_rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_QUERY_VALUE, &mut hkey) };
        if open_rc != ERROR_SUCCESS {
            return None;
        }
        let _guard = RegKeyGuard(hkey);

        let mut val_type: u32 = 0;
        let mut byte_len: u32 = 0;
        // SAFETY: Size query with null data buffer per Win32 docs.
        let probe_rc = unsafe {
            RegQueryValueExW(
                hkey,
                value_name.as_ptr(),
                ptr::null_mut(),
                &mut val_type,
                ptr::null_mut(),
                &mut byte_len,
            )
        };
        if probe_rc != ERROR_SUCCESS || val_type != REG_SZ || byte_len == 0 || byte_len > 32_768 {
            return None;
        }
        let mut buf = vec![0u8; byte_len as usize];
        // SAFETY: `buf` has exact size `byte_len`.
        let read_rc = unsafe {
            RegQueryValueExW(
                hkey,
                value_name.as_ptr(),
                ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr(),
                &mut byte_len,
            )
        };
        if read_rc != ERROR_SUCCESS || val_type != REG_SZ {
            return None;
        }
        let u16_len = (byte_len as usize) / 2;
        let mut wide = Vec::with_capacity(u16_len);
        for &chunk in buf[..u16_len * 2].as_chunks::<2>().0 {
            wide.push(u16::from_le_bytes(chunk));
        }
        while wide.last() == Some(&0) {
            wide.pop();
        }
        Some(String::from_utf16_lossy(&wide))
    }

    pub fn is_disabled_in_task_manager() -> bool {
        let subkey = to_wide_nul(STARTUP_APPROVED_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let mut hkey: HKey = 0;
        // SAFETY: Valid NUL-terminated UTF-16 subkey pointer.
        let open_rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_QUERY_VALUE, &mut hkey) };
        if open_rc != ERROR_SUCCESS {
            return false;
        }
        let _guard = RegKeyGuard(hkey);

        let mut val_type: u32 = 0;
        let mut buf = [0u8; 32];
        let mut byte_len: u32 = buf.len() as u32;
        // SAFETY: Stack buffer size passed via `byte_len`.
        let rc = unsafe {
            RegQueryValueExW(
                hkey,
                value_name.as_ptr(),
                ptr::null_mut(),
                &mut val_type,
                buf.as_mut_ptr(),
                &mut byte_len,
            )
        };
        if rc != ERROR_SUCCESS || val_type != REG_BINARY || byte_len == 0 {
            return false;
        }
        is_startup_approved_disabled(&buf[..(byte_len as usize).min(buf.len())])
    }

    pub fn clear_task_manager_override() {
        let subkey = to_wide_nul(STARTUP_APPROVED_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let mut hkey: HKey = 0;
        // SAFETY: Valid NUL-terminated UTF-16 pointers.
        let open_rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
        if open_rc != ERROR_SUCCESS {
            return;
        }
        let _guard = RegKeyGuard(hkey);
        // SAFETY: Best-effort cleanup of stale Task Manager disabled flag.
        unsafe {
            let _ = RegDeleteValueW(hkey, value_name.as_ptr());
        }
    }

    pub fn write_run_value(command_line: &str) -> Result<(), String> {
        let subkey = to_wide_nul(RUN_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let data_wide = to_wide_nul(command_line);
        let byte_len = u32::try_from(data_wide.len().saturating_mul(2))
            .map_err(|_| "Đường dẫn thực thi quá dài".to_string())?;

        let mut hkey: HKey = 0;
        // SAFETY: Valid NUL-terminated UTF-16 subkey pointer and stack output handle.
        let create_rc = unsafe {
            RegCreateKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                ptr::null(),
                0,
                KEY_SET_VALUE,
                ptr::null(),
                &mut hkey,
                ptr::null_mut(),
            )
        };
        if create_rc != ERROR_SUCCESS {
            return Err(format!(
                "Không mở được khóa Registry khởi động Windows (mã lỗi {create_rc})"
            ));
        }
        let _guard = RegKeyGuard(hkey);

        // SAFETY: `data_wide` is NUL-terminated UTF-16 with exact byte length `byte_len`.
        let set_rc = unsafe {
            RegSetValueExW(
                hkey,
                value_name.as_ptr(),
                0,
                REG_SZ,
                data_wide.as_ptr() as *const u8,
                byte_len,
            )
        };
        if set_rc != ERROR_SUCCESS {
            return Err(format!(
                "Không ghi được khóa Registry khởi động Windows (mã lỗi {set_rc})"
            ));
        }
        Ok(())
    }

    pub fn delete_run_value() -> Result<(), String> {
        let subkey = to_wide_nul(RUN_SUBKEY);
        let value_name = to_wide_nul(RUN_VALUE_NAME);
        let mut hkey: HKey = 0;
        // SAFETY: Valid NUL-terminated UTF-16 subkey pointer.
        let open_rc =
            unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_SET_VALUE, &mut hkey) };
        if open_rc == ERROR_FILE_NOT_FOUND {
            return Ok(());
        }
        if open_rc != ERROR_SUCCESS {
            return Err(format!(
                "Không mở được khóa Registry khởi động Windows (mã lỗi {open_rc})"
            ));
        }
        let _guard = RegKeyGuard(hkey);
        // SAFETY: Valid NUL-terminated UTF-16 value name.
        let del_rc = unsafe { RegDeleteValueW(hkey, value_name.as_ptr()) };
        if del_rc != ERROR_SUCCESS && del_rc != ERROR_FILE_NOT_FOUND {
            return Err(format!(
                "Không xóa được khóa Registry khởi động Windows (mã lỗi {del_rc})"
            ));
        }
        Ok(())
    }
}

/// Runs once on startup inside `lib.rs::run()`:
/// - On first run of an installed Windows release build, enables Launch with Windows automatically
///   and records `initialized = true` so later Auto-Updates never override a user who turned it off.
/// - On subsequent launches where `enabled == true`, self-heals the Registry exe path if the app
///   moved during update (without overriding a user's Task Manager disable toggle).
pub fn bootstrap_on_launch(paths: &StoragePaths) -> AutoStartConfig {
    let cfg_path = paths.autostart_config_file();
    let mut cfg = AutoStartConfig::load_from_file(&cfg_path);

    #[cfg(target_os = "windows")]
    {
        if let Ok(exe_path) = std::env::current_exe() {
            if !is_current_dev_executable(&exe_path) {
                let desired_cmd = build_run_command_line(&exe_path);
                if !cfg.initialized {
                    cfg.initialized = true;
                    cfg.enabled = true;
                    cfg.start_minimized = false;
                    if let Err(err) = win_reg::write_run_value(&desired_cmd) {
                        eprintln!("[teza][autostart] first-run Registry write failed: {err}");
                    } else {
                        win_reg::clear_task_manager_override();
                    }
                    let _ = cfg.save_to_file(&cfg_path);
                } else if cfg.enabled && !win_reg::is_disabled_in_task_manager() {
                    let current = win_reg::read_run_value();
                    if current.as_deref() != Some(desired_cmd.as_str()) {
                        if let Err(err) = win_reg::write_run_value(&desired_cmd) {
                            eprintln!("[teza][autostart] Registry path sync warning: {err}");
                        }
                    }
                }
            }
        }
    }

    cfg
}

pub fn get_status(paths: &StoragePaths) -> AutoStartStatusDto {
    let cfg = AutoStartConfig::load_from_file(&paths.autostart_config_file());
    #[cfg(target_os = "windows")]
    {
        let is_dev = std::env::current_exe()
            .map(|p| is_current_dev_executable(&p))
            .unwrap_or(cfg!(debug_assertions));
        let has_reg = win_reg::read_run_value().is_some();
        let disabled_by_os = has_reg && win_reg::is_disabled_in_task_manager();
        let effective_enabled = if is_dev {
            cfg.enabled
        } else {
            has_reg && !disabled_by_os
        };
        AutoStartStatusDto {
            enabled: effective_enabled,
            start_minimized: cfg.start_minimized,
            supported: true,
            disabled_by_os,
            is_dev_build: is_dev,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        AutoStartStatusDto {
            enabled: false,
            start_minimized: cfg.start_minimized,
            supported: false,
            disabled_by_os: false,
            is_dev_build: cfg!(debug_assertions),
        }
    }
}

pub fn set_config(
    paths: &StoragePaths,
    enabled: bool,
    start_minimized: bool,
) -> Result<AutoStartStatusDto, String> {
    let cfg_path = paths.autostart_config_file();
    let next = AutoStartConfig {
        initialized: true,
        enabled,
        start_minimized,
    };

    #[cfg(target_os = "windows")]
    {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Không xác định được đường dẫn ứng dụng Teza: {e}"))?;
        let is_dev = is_current_dev_executable(&exe_path);
        if !is_dev {
            if enabled {
                let cmd = build_run_command_line(&exe_path);
                win_reg::write_run_value(&cmd)?;
                win_reg::clear_task_manager_override();
            } else {
                win_reg::delete_run_value()?;
            }
        }
        next.save_to_file(&cfg_path)?;
        Ok(AutoStartStatusDto {
            enabled,
            start_minimized,
            supported: true,
            disabled_by_os: false,
            is_dev_build: is_dev,
        })
    }

    #[cfg(not(target_os = "windows"))]
    {
        next.save_to_file(&cfg_path)?;
        Ok(AutoStartStatusDto {
            enabled: false,
            start_minimized,
            supported: false,
            disabled_by_os: false,
            is_dev_build: cfg!(debug_assertions),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn autostart_config_defaults_and_roundtrip() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("teza_autostart_cfg_{stamp}"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("autostart_config.json");

        // Missing file returns Option-A defaults: enabled=true, start_minimized=false, initialized=false.
        let def = AutoStartConfig::load_from_file(&file);
        assert!(!def.initialized);
        assert!(def.enabled);
        assert!(!def.start_minimized);

        let custom = AutoStartConfig {
            initialized: true,
            enabled: false,
            start_minimized: true,
        };
        custom.save_to_file(&file).unwrap();
        assert_eq!(AutoStartConfig::load_from_file(&file), custom);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn dev_executable_detection_and_run_command_line_formatting() {
        assert!(is_dev_executable_path_for_build(
            Path::new(r"H:\litechat\target\debug\litechat-desktop.exe"),
            false
        ));
        assert!(is_dev_executable_path_for_build(
            Path::new(r"H:\litechat\target\release\litechat-desktop.exe"),
            false
        ));
        assert!(is_dev_executable_path_for_build(
            Path::new(r"C:\Users\Nam\AppData\Local\Teza\Teza.exe"),
            true
        ));
        assert!(!is_dev_executable_path_for_build(
            Path::new(r"C:\Users\Nam\AppData\Local\Teza\Teza.exe"),
            false
        ));
        assert!(!is_dev_executable_path_for_build(
            Path::new(r"C:\Program Files\Teza\Teza.exe"),
            false
        ));

        let cmd = build_run_command_line(&PathBuf::from(r"\\?\C:\Program Files\Teza\Teza.exe"));
        assert_eq!(cmd, "\"C:\\Program Files\\Teza\\Teza.exe\" --autostart");
    }

    #[test]
    fn startup_approved_and_cli_arg_detection_are_accurate() {
        // Windows 10/11 StartupApproved\Run byte 0: 0x02/0x06 = enabled; 0x03/0x05/0x07 = disabled.
        assert!(!is_startup_approved_disabled(&[]));
        assert!(!is_startup_approved_disabled(&[0x02, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(!is_startup_approved_disabled(&[0x06, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(is_startup_approved_disabled(&[0x03, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
        assert!(is_startup_approved_disabled(&[0x05, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]));

        assert!(!launched_with_autostart_arg(["Teza.exe"]));
        assert!(!launched_with_autostart_arg(["--autostart"])); // skips argv[0]
        assert!(launched_with_autostart_arg(["Teza.exe", "--autostart"]));
        assert!(launched_with_autostart_arg(["Teza.exe", "--AUTOSTART"]));
        assert!(!launched_with_autostart_arg(["Teza.exe", "--profile", "work"]));
    }
}
