use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use serde::{Deserialize, Serialize};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::commands::webapp::hide_all_webapp_children;
use crate::local_ocr::{self, LocalOcrStatusDto};
use crate::ocr::{self, OcrResultDto};
use crate::runtime::{extract_invoke_body_bytes, webview_window_hwnd, AppState};
use crate::screenshot::{
    self, parse_capture_hotkey_spec, GlobalCaptureHotkeys, MonitorInfoDto, WindowSnapRectDto,
    DEFAULT_CAPTURE_HIDE_HOTKEY, DEFAULT_CAPTURE_INCLUDE_HOTKEY,
};
use crate::webview_memory;
use crate::{file_dialog, record_approved_attachment_path};

pub(crate) const CAPTURE_OVERLAY_LABEL: &str = "teza-capture-overlay";
pub(crate) const CAPTURE_PIN_LABEL_PREFIX: &str = "teza-pin-";
const MAX_PINNED_CAPTURES: usize = 12;
const CAPTURE_OVERLAY_IDLE_TTL_SECS: u64 = 120;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveChatContextDto {
    pub origin_window_label: String,
    pub thread_id: String,
    #[serde(default)]
    pub thread_title: String,
    #[serde(default)]
    pub theme: String,
    #[serde(default)]
    pub authed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct DesktopCaptureSessionDto {
    pub session_id: String,
    pub origin_window_label: String,
    pub target_thread_id: Option<String>,
    pub target_thread_title: String,
    pub can_send_to_chat: bool,
    pub can_forward_to_chat: bool,
    pub vx: i32,
    pub vy: i32,
    pub vw: u32,
    pub vh: u32,
    pub image_path: String,
    pub monitors: Vec<MonitorInfoDto>,
    pub window_rects: Vec<WindowSnapRectDto>,
    pub initial_cursor_x: i32,
    pub initial_cursor_y: i32,
    pub theme: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct CaptureOverlayCompletePayload {
    pub session_id: String,
    pub action: String,
    pub file_path: Option<String>,
    pub file_name: Option<String>,
    pub size_bytes: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub caption: Option<String>,
    pub ocr_text: Option<String>,
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureOverlayResultEvent {
    pub session_id: String,
    pub action: String,
    pub target_thread_id: Option<String>,
    pub file_path: Option<String>,
    pub file_name: Option<String>,
    pub size_bytes: Option<u64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub caption: Option<String>,
    pub ocr_text: Option<String>,
    pub saved_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureSavedFileDto {
    pub file_path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct PinnedCaptureDto {
    pub pin_id: String,
    pub image_path: String,
    pub width: u32,
    pub height: u32,
    pub theme: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CaptureHotkeysConfig {
    pub hide_hotkey: String,
    pub include_hotkey: String,
}

impl Default for CaptureHotkeysConfig {
    fn default() -> Self {
        Self {
            hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY.to_string(),
            include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY.to_string(),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct CaptureHotkeysStatusDto {
    pub hide_hotkey: String,
    pub include_hotkey: String,
    pub hide_registered: bool,
    pub include_registered: bool,
    pub hide_conflict: bool,
    pub include_conflict: bool,
    pub default_hide_hotkey: String,
    pub default_include_hotkey: String,
}

impl Default for CaptureHotkeysStatusDto {
    fn default() -> Self {
        Self {
            hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY.to_string(),
            include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY.to_string(),
            hide_registered: false,
            include_registered: false,
            hide_conflict: false,
            include_conflict: false,
            default_hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY.to_string(),
            default_include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY.to_string(),
        }
    }
}

const CAPTURE_HOTKEYS_FILE_NAME: &str = "capture_hotkeys.json";

fn load_capture_hotkeys_config(data_root: &std::path::Path) -> CaptureHotkeysConfig {
    let path = data_root.join(CAPTURE_HOTKEYS_FILE_NAME);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return CaptureHotkeysConfig::default();
    };
    serde_json::from_str::<CaptureHotkeysConfig>(&raw).unwrap_or_default()
}

fn save_capture_hotkeys_config(
    data_root: &std::path::Path,
    cfg: &CaptureHotkeysConfig,
) -> Result<(), String> {
    zalo_core::data_dir::ensure_private_dir(data_root)
        .map_err(|e| format!("Không tạo được thư mục cấu hình phím tắt: {e}"))?;
    let path = data_root.join(CAPTURE_HOTKEYS_FILE_NAME);
    let tmp = data_root.join(format!("{CAPTURE_HOTKEYS_FILE_NAME}.tmp"));
    let json = serde_json::to_string_pretty(cfg)
        .map_err(|e| format!("Lỗi tuần tự hóa cấu hình phím tắt: {e}"))?;
    std::fs::write(&tmp, json).map_err(|e| format!("Không ghi được tệp phím tắt: {e}"))?;
    std::fs::rename(&tmp, &path).map_err(|e| format!("Không lưu được cấu hình phím tắt: {e}"))?;
    Ok(())
}

struct ActiveCaptureSession {
    dto: DesktopCaptureSessionDto,
    snapshot_path: PathBuf,
    hidden_window_labels: Vec<String>,
    origin_was_visible: bool,
    revealed: Arc<AtomicBool>,
}

struct PinnedCaptureEntry {
    dto: PinnedCaptureDto,
    disk_path: PathBuf,
}

pub struct CaptureOverlayController {
    seq: AtomicU64,
    idle_generation: AtomicU64,
    capturing: AtomicBool,
    active_chat: StdMutex<Option<ActiveChatContextDto>>,
    active_session: StdMutex<Option<ActiveCaptureSession>>,
    pinned: StdMutex<HashMap<String, PinnedCaptureEntry>>,
    hotkeys: StdMutex<Option<GlobalCaptureHotkeys>>,
    hotkey_status: StdMutex<CaptureHotkeysStatusDto>,
}

impl CaptureOverlayController {
    pub fn new() -> Self {
        Self {
            seq: AtomicU64::new(1),
            idle_generation: AtomicU64::new(0),
            capturing: AtomicBool::new(false),
            active_chat: StdMutex::new(None),
            active_session: StdMutex::new(None),
            pinned: StdMutex::new(HashMap::new()),
            hotkeys: StdMutex::new(None),
            hotkey_status: StdMutex::new(CaptureHotkeysStatusDto::default()),
        }
    }

    pub fn update_active_chat_for_window(
        &self,
        window_label: String,
        thread_id: String,
        thread_title: String,
        theme: String,
        authed: bool,
    ) {
        if let Ok(mut guard) = self.active_chat.lock() {
            if thread_id.is_empty() {
                let owned_by_other = guard.as_ref().is_some_and(|c| {
                    c.origin_window_label != window_label && !c.thread_id.trim().is_empty()
                });
                if !owned_by_other {
                    *guard = Some(ActiveChatContextDto {
                        origin_window_label: window_label,
                        thread_id: String::new(),
                        thread_title: String::new(),
                        theme,
                        authed,
                    });
                } else if let Some(existing) = guard.as_mut() {
                    existing.authed = authed;
                    existing.theme = theme;
                }
            } else {
                *guard = Some(ActiveChatContextDto {
                    origin_window_label: window_label,
                    thread_id,
                    thread_title,
                    theme,
                    authed,
                });
            }
        }
    }

    pub fn install_global_hotkeys(&self, app: AppHandle, data_root: &std::path::Path) {
        let cfg = load_capture_hotkeys_config(data_root);
        let hide_parsed = parse_capture_hotkey_spec(&cfg.hide_hotkey)
            .ok()
            .flatten()
            .or_else(|| {
                if cfg.hide_hotkey.trim().is_empty() {
                    None
                } else {
                    parse_capture_hotkey_spec(DEFAULT_CAPTURE_HIDE_HOTKEY).ok().flatten()
                }
            });
        let include_parsed = parse_capture_hotkey_spec(&cfg.include_hotkey)
            .ok()
            .flatten()
            .or_else(|| {
                if cfg.include_hotkey.trim().is_empty() {
                    None
                } else {
                    parse_capture_hotkey_spec(DEFAULT_CAPTURE_INCLUDE_HOTKEY).ok().flatten()
                }
            });
        let (hide_spec, hide_label) = match hide_parsed {
            Some((s, l)) => (Some(s), l),
            None => (None, String::new()),
        };
        let (include_spec, include_label) = match include_parsed {
            Some((s, l)) if l != hide_label => (Some(s), l),
            _ => (None, String::new()),
        };

        let status = self.rebind_hotkeys_internal(app, hide_spec, hide_label, include_spec, include_label);
        if let Ok(mut guard) = self.hotkey_status.lock() {
            *guard = status;
        }
    }

    pub fn get_hotkey_status(&self) -> CaptureHotkeysStatusDto {
        self.hotkey_status
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn update_global_hotkeys(
        &self,
        app: AppHandle,
        data_root: &std::path::Path,
        hide_raw: &str,
        include_raw: &str,
    ) -> Result<CaptureHotkeysStatusDto, String> {
        let hide_parsed = parse_capture_hotkey_spec(hide_raw)?;
        let include_parsed = parse_capture_hotkey_spec(include_raw)?;

        let (hide_spec, hide_label) = match hide_parsed {
            Some((s, l)) => (Some(s), l),
            None => (None, String::new()),
        };
        let (include_spec, include_label) = match include_parsed {
            Some((s, l)) => (Some(s), l),
            None => (None, String::new()),
        };

        if !hide_label.is_empty() && hide_label == include_label {
            return Err("Hai phím tắt chụp màn hình không được trùng nhau".into());
        }

        let cfg = CaptureHotkeysConfig {
            hide_hotkey: hide_label.clone(),
            include_hotkey: include_label.clone(),
        };
        save_capture_hotkeys_config(data_root, &cfg)?;

        let status =
            self.rebind_hotkeys_internal(app.clone(), hide_spec, hide_label, include_spec, include_label);
        if let Ok(mut guard) = self.hotkey_status.lock() {
            *guard = status.clone();
        }
        let _ = app.emit("teza://capture-hotkeys-updated", &status);
        Ok(status)
    }

    fn rebind_hotkeys_internal(
        &self,
        app: AppHandle,
        hide_spec: Option<screenshot::ParsedHotkeySpec>,
        hide_label: String,
        include_spec: Option<screenshot::ParsedHotkeySpec>,
        include_label: String,
    ) -> CaptureHotkeysStatusDto {
        if let Ok(mut guard) = self.hotkeys.lock() {
            if let Some(old) = guard.take() {
                old.stop();
            }
        }

        let app_cb = app.clone();
        let (handle, hide_ok, include_ok) =
            GlobalCaptureHotkeys::start_with_specs(hide_spec, include_spec, move |hide_window| {
                let app_clone = app_cb.clone();
                tauri::async_runtime::spawn(async move {
                    if let Some(st) = app_clone.try_state::<AppState>() {
                        let _ = start_capture_session_internal(
                            &app_clone,
                            &st,
                            None,
                            hide_window,
                            None,
                            None,
                        )
                        .await;
                    }
                });
            });

        if let Ok(mut guard) = self.hotkeys.lock() {
            *guard = Some(handle);
        }

        CaptureHotkeysStatusDto {
            hide_conflict: !hide_label.is_empty() && !hide_ok,
            include_conflict: !include_label.is_empty() && !include_ok,
            hide_hotkey: hide_label,
            include_hotkey: include_label,
            hide_registered: hide_ok,
            include_registered: include_ok,
            default_hide_hotkey: DEFAULT_CAPTURE_HIDE_HOTKEY.to_string(),
            default_include_hotkey: DEFAULT_CAPTURE_INCLUDE_HOTKEY.to_string(),
        }
    }

    pub fn destroy_idle_overlay_if_unused(&self, app: &AppHandle) {
        if self.capturing.load(Ordering::SeqCst) {
            return;
        }
        let has_active = self
            .active_session
            .lock()
            .ok()
            .is_some_and(|g| g.is_some());
        if has_active {
            return;
        }
        self.idle_generation.fetch_add(1, Ordering::SeqCst);
        if let Some(win) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
            let _ = win.hide();
            let _ = win.destroy();
        }
    }

    pub fn schedule_idle_overlay_cleanup(&self, app: &AppHandle) {
        let gen = self.idle_generation.fetch_add(1, Ordering::SeqCst) + 1;
        let app_bg = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(CAPTURE_OVERLAY_IDLE_TTL_SECS)).await;
            let Some(st) = app_bg.try_state::<AppState>() else {
                return;
            };
            if st.capture_overlay.idle_generation.load(Ordering::SeqCst) != gen {
                return;
            }
            if st.capture_overlay.capturing.load(Ordering::SeqCst) {
                return;
            }
            let has_active = st
                .capture_overlay
                .active_session
                .lock()
                .ok()
                .is_some_and(|g| g.is_some());
            if has_active {
                return;
            }
            if let Some(win) = app_bg.get_webview_window(CAPTURE_OVERLAY_LABEL) {
                let _ = win.hide();
                let _ = win.destroy();
            }
        });
    }

    pub fn force_close_all_sync(&self, app: &AppHandle) {
        if let Ok(mut guard) = self.hotkeys.lock() {
            if let Some(hk) = guard.take() {
                hk.stop();
            }
        }
        if let Ok(mut guard) = self.active_session.lock() {
            if let Some(sess) = guard.take() {
                let _ = std::fs::remove_file(&sess.snapshot_path);
            }
        }
        self.capturing.store(false, Ordering::SeqCst);
        if let Some(win) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
            let _ = win.destroy();
        }
        let pin_paths: Vec<PathBuf> = if let Ok(mut guard) = self.pinned.lock() {
            guard.drain().map(|(_, entry)| entry.disk_path).collect()
        } else {
            Vec::new()
        };
        for path in pin_paths {
            let _ = std::fs::remove_file(path);
        }
        for (label, win) in app.webview_windows() {
            if label.starts_with(CAPTURE_PIN_LABEL_PREFIX) {
                let _ = win.destroy();
            }
        }
    }
}

fn is_capture_hideable_window(label: &str) -> bool {
    label == "main" || label.starts_with("chat-popout-")
}

fn build_overlay_webview_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(existing) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
        return Ok(existing);
    }
    let built = WebviewWindowBuilder::new(
        app,
        CAPTURE_OVERLAY_LABEL,
        WebviewUrl::App("index.html?view=capture".into()),
    )
    .title("Teza Capture")
    .inner_size(800.0, 600.0)
    .position(0.0, 0.0)
    .resizable(true)
    .decorations(false)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .background_color(tauri::window::Color(11, 16, 27, 255))
    .visible(false)
    .build()
    .map_err(|e| format!("Không khởi tạo được lớp chụp màn hình: {e}"))?;

    let app_handle = app.clone();
    built.on_window_event(move |event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
            let app_clone = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(st) = app_clone.try_state::<AppState>() {
                    let _ = cancel_active_capture_if_any(&app_clone, &st);
                }
            });
        }
    });

    Ok(built)
}

fn collect_window_hwnd_usize(win: &WebviewWindow) -> Option<usize> {
    #[cfg(target_os = "windows")]
    {
        win.hwnd().ok().map(|h| h.0 as usize)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = win;
        None
    }
}

fn cancel_active_capture_if_any(app: &AppHandle, state: &AppState) -> Result<(), String> {
    let taken = state
        .capture_overlay
        .active_session
        .lock()
        .map_err(|_| "Lỗi khóa phiên chụp".to_string())?
        .take();
    state
        .capture_overlay
        .capturing
        .store(false, Ordering::SeqCst);

    if let Some(overlay) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
        let _ = app.emit_to(CAPTURE_OVERLAY_LABEL, "teza://capture-clear", ());
        let _ = overlay.hide();
        webview_memory::set_window_low_memory(&overlay, true);
    }
    state.capture_overlay.schedule_idle_overlay_cleanup(app);

    if let Some(sess) = taken {
        let _ = std::fs::remove_file(&sess.snapshot_path);
        restore_hidden_windows(app, &sess.hidden_window_labels, &sess.dto.origin_window_label, sess.origin_was_visible);
        let _ = app.emit_to(
            &sess.dto.origin_window_label,
            "teza://capture-result",
            CaptureOverlayResultEvent {
                session_id: sess.dto.session_id,
                action: "cancel".into(),
                target_thread_id: sess.dto.target_thread_id,
                file_path: None,
                file_name: None,
                size_bytes: None,
                width: None,
                height: None,
                caption: None,
                ocr_text: None,
                saved_path: None,
            },
        );
    }
    Ok(())
}

fn restore_hidden_windows(
    app: &AppHandle,
    hidden_labels: &[String],
    origin_label: &str,
    focus_origin: bool,
) {
    for lbl in hidden_labels {
        if let Some(win) = app.get_window(lbl) {
            let _ = win.show();
            let _ = win.unminimize();
        }
    }
    if focus_origin {
        if let Some(origin) = app.get_webview_window(origin_label) {
            let _ = origin.show();
            let _ = origin.unminimize();
            let _ = origin.set_focus();
            screenshot::force_focus_window(collect_window_hwnd_usize(&origin));
        } else if let Some(main_win) = app.get_window("main") {
            let _ = main_win.show();
            let _ = main_win.unminimize();
            let _ = main_win.set_focus();
        }
    }
}

pub(crate) async fn start_capture_session_internal(
    app: &AppHandle,
    state: &AppState,
    explicit_origin: Option<String>,
    hide_window: bool,
    explicit_thread_id: Option<String>,
    explicit_theme: Option<String>,
) -> Result<DesktopCaptureSessionDto, String> {
    if state
        .capture_overlay
        .capturing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        if let Ok(guard) = state.capture_overlay.active_session.lock() {
            if let Some(ref active) = *guard {
                if let Some(ov) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
                    screenshot::position_overlay_window_physical(
                        collect_window_hwnd_usize(&ov),
                        active.dto.vx,
                        active.dto.vy,
                        active.dto.vw as i32,
                        active.dto.vh as i32,
                    );
                }
                return Ok(active.dto.clone());
            }
        }
        state.capture_overlay.capturing.store(false, Ordering::SeqCst);
    }

    let result = start_capture_session_inner(
        app,
        state,
        explicit_origin,
        hide_window,
        explicit_thread_id,
        explicit_theme,
    )
    .await;

    if result.is_err() {
        state.capture_overlay.capturing.store(false, Ordering::SeqCst);
    }
    result
}

async fn start_capture_session_inner(
    app: &AppHandle,
    state: &AppState,
    explicit_origin: Option<String>,
    hide_window: bool,
    explicit_thread_id: Option<String>,
    explicit_theme: Option<String>,
) -> Result<DesktopCaptureSessionDto, String> {
    let tracked_chat = state
        .capture_overlay
        .active_chat
        .lock()
        .ok()
        .and_then(|g| g.clone());

    let origin_window_label = explicit_origin
        .or_else(|| tracked_chat.as_ref().map(|c| c.origin_window_label.clone()))
        .unwrap_or_else(|| "main".to_string());

    let is_passcode_locked = state.passcode_locked.load(Ordering::SeqCst);
    let target_thread_id = if is_passcode_locked {
        None
    } else {
        explicit_thread_id
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                tracked_chat
                    .as_ref()
                    .map(|c| c.thread_id.clone())
                    .filter(|s| !s.trim().is_empty())
            })
    };
    let target_thread_title = if target_thread_id.is_some() {
        tracked_chat
            .as_ref()
            .map(|c| c.thread_title.clone())
            .unwrap_or_default()
    } else {
        String::new()
    };
    let can_send_to_chat = target_thread_id.is_some() && !is_passcode_locked;
    let is_authed = tracked_chat.as_ref().is_some_and(|c| c.authed) || can_send_to_chat;
    let can_forward_to_chat = is_authed && !is_passcode_locked;
    let theme = explicit_theme
        .filter(|s| !s.trim().is_empty())
        .or_else(|| {
            tracked_chat
                .as_ref()
                .map(|c| c.theme.clone())
                .filter(|s| !s.trim().is_empty())
        })
        .unwrap_or_else(|| "zalo-light".to_string());

    state
        .capture_overlay
        .idle_generation
        .fetch_add(1, Ordering::SeqCst);
    let was_cold = app.get_webview_window(CAPTURE_OVERLAY_LABEL).is_none();
    let overlay_win = build_overlay_webview_window(app)?;
    webview_memory::set_window_low_memory(&overlay_win, false);
    let _ = overlay_win.hide();

    let origin_was_visible = app
        .get_window(&origin_window_label)
        .map(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))
        .unwrap_or(false);

    let mut hidden_window_labels: Vec<String> = Vec::new();
    let mut exclude_hwnds: Vec<usize> = Vec::new();
    if let Some(ov_hwnd) = collect_window_hwnd_usize(&overlay_win) {
        exclude_hwnds.push(ov_hwnd);
    }

    if hide_window {
        hide_all_webapp_children(app);
        for (label, win) in app.windows() {
            if is_capture_hideable_window(&label)
                && win.is_visible().unwrap_or(false)
                && !win.is_minimized().unwrap_or(false)
                && win.hide().is_ok()
            {
                hidden_window_labels.push(label);
            }
        }
        if !hidden_window_labels.is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        }
    } else {
        tokio::time::sleep(std::time::Duration::from_millis(60)).await;
    }

    let capture_dir = state.paths.root.join("tmp_captures");
    let snap_res = tokio::task::spawn_blocking(move || {
        screenshot::capture_virtual_desktop_snapshot(&capture_dir, &exclude_hwnds)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ chụp màn hình: {e}"))
    .and_then(|inner| inner);

    let snap = match snap_res {
        Ok(s) => s,
        Err(err) => {
            restore_hidden_windows(app, &hidden_window_labels, &origin_window_label, origin_was_visible);
            return Err(err);
        }
    };

    if let Ok(mut approved) = state.approved_attachment_paths.lock() {
        record_approved_attachment_path(&mut approved, &snap.image_path);
    }

    let display_image_path = file_dialog::normalize_os_display_path(&snap.image_path)
        .to_string_lossy()
        .into_owned();
    let seq = state.capture_overlay.seq.fetch_add(1, Ordering::Relaxed);
    let session_id = format!("cap_{seq}");

    let dto = DesktopCaptureSessionDto {
        session_id,
        origin_window_label,
        target_thread_id,
        target_thread_title,
        can_send_to_chat,
        can_forward_to_chat,
        vx: snap.vx,
        vy: snap.vy,
        vw: snap.vw,
        vh: snap.vh,
        image_path: display_image_path,
        monitors: snap.monitors,
        window_rects: snap.window_rects,
        initial_cursor_x: snap.initial_cursor_x,
        initial_cursor_y: snap.initial_cursor_y,
        theme,
    };

    let revealed = Arc::new(AtomicBool::new(false));
    if let Ok(mut guard) = state.capture_overlay.active_session.lock() {
        if let Some(prev) = guard.take() {
            let _ = std::fs::remove_file(&prev.snapshot_path);
        }
        *guard = Some(ActiveCaptureSession {
            dto: dto.clone(),
            snapshot_path: snap.image_path,
            hidden_window_labels,
            origin_was_visible,
            revealed: revealed.clone(),
        });
    }

    let _ = overlay_win.set_position(PhysicalPosition::new(dto.vx, dto.vy));
    let _ = overlay_win.set_size(PhysicalSize::new(dto.vw, dto.vh));

    let _ = app.emit_to(CAPTURE_OVERLAY_LABEL, "teza://capture-session", &dto);

    let app_fallback = app.clone();
    let sid_fallback = dto.session_id.clone();
    let vx_fb = dto.vx;
    let vy_fb = dto.vy;
    let vw_fb = dto.vw;
    let vh_fb = dto.vh;
    let fallback_delay_ms = if was_cold { 700 } else { 320 };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(fallback_delay_ms)).await;
        let still_active = app_fallback
            .try_state::<AppState>()
            .and_then(|st| {
                st.capture_overlay
                    .active_session
                    .lock()
                    .ok()
                    .map(|g| g.as_ref().is_some_and(|s| s.dto.session_id == sid_fallback))
            })
            .unwrap_or(false);
        if still_active && !revealed.swap(true, Ordering::SeqCst) {
            reveal_overlay_window(&app_fallback, vx_fb, vy_fb, vw_fb, vh_fb);
        }
    });

    Ok(dto)
}

fn reveal_overlay_window(app: &AppHandle, vx: i32, vy: i32, vw: u32, vh: u32) {
    let Some(ov) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) else {
        return;
    };
    let ov_ui = ov.clone();
    let _ = ov.run_on_main_thread(move || {
        let _ = ov_ui.set_position(PhysicalPosition::new(vx, vy));
        let _ = ov_ui.set_size(PhysicalSize::new(vw, vh));
        let _ = ov_ui.show();
        screenshot::position_overlay_window_physical(
            collect_window_hwnd_usize(&ov_ui),
            vx,
            vy,
            vw as i32,
            vh as i32,
        );
        let _ = ov_ui.set_focus();
    });
}

#[tauri::command]
pub(crate) async fn capture_overlay_ready(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    let target = state
        .capture_overlay
        .active_session
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref()
                .filter(|s| s.dto.session_id == session_id)
                .map(|s| (s.dto.vx, s.dto.vy, s.dto.vw, s.dto.vh, s.revealed.clone()))
        });
    if let Some((vx, vy, vw, vh, revealed)) = target {
        if !revealed.swap(true, Ordering::SeqCst) {
            reveal_overlay_window(&app, vx, vy, vw, vh);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn capture_set_active_chat(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    thread_id: Option<String>,
    thread_title: Option<String>,
    theme: Option<String>,
    authed: Option<bool>,
) -> Result<(), String> {
    let label = window.label().to_string();
    let tid = thread_id.unwrap_or_default().trim().to_string();
    let resolved_theme = theme
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "zalo-light".to_string());
    let is_authed = authed.unwrap_or(!tid.is_empty());

    state.capture_overlay.update_active_chat_for_window(
        label,
        tid,
        thread_title.unwrap_or_default(),
        resolved_theme,
        is_authed,
    );
    Ok(())
}

#[tauri::command]
pub(crate) async fn capture_overlay_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    hide_window: Option<bool>,
    thread_id: Option<String>,
    theme: Option<String>,
) -> Result<DesktopCaptureSessionDto, String> {
    start_capture_session_internal(
        &app,
        &state,
        Some(window.label().to_string()),
        hide_window.unwrap_or(true),
        thread_id,
        theme,
    )
    .await
}

#[tauri::command]
pub(crate) async fn capture_overlay_get_session(
    state: State<'_, AppState>,
) -> Result<Option<DesktopCaptureSessionDto>, String> {
    Ok(state
        .capture_overlay
        .active_session
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| s.dto.clone())))
}

#[tauri::command]
pub(crate) async fn capture_overlay_complete(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: CaptureOverlayCompletePayload,
) -> Result<(), String> {
    let taken = {
        let mut guard = state
            .capture_overlay
            .active_session
            .lock()
            .map_err(|_| "Lỗi khóa phiên chụp".to_string())?;
        match guard.as_ref() {
            Some(s)
                if s.dto.session_id == payload.session_id
                    || (payload.session_id.is_empty() && payload.action == "cancel") =>
            {
                guard.take()
            }
            _ => None,
        }
    };
    state
        .capture_overlay
        .capturing
        .store(false, Ordering::SeqCst);

    if let Some(ov) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
        let _ = app.emit_to(CAPTURE_OVERLAY_LABEL, "teza://capture-clear", ());
        let _ = ov.hide();
        webview_memory::set_window_low_memory(&ov, true);
    }
    state.capture_overlay.schedule_idle_overlay_cleanup(&app);

    let Some(sess) = taken else {
        return Ok(());
    };
    let _ = std::fs::remove_file(&sess.snapshot_path);

    let wants_chat_focus = matches!(
        payload.action.as_str(),
        "attach" | "send" | "ocr_insert" | "forward"
    );
    let target_window_label = if payload.action == "forward" && app.get_webview_window("main").is_some()
    {
        "main".to_string()
    } else {
        sess.dto.origin_window_label.clone()
    };
    let should_focus_origin = if payload.action == "pin" {
        false
    } else {
        wants_chat_focus || sess.origin_was_visible
    };

    restore_hidden_windows(
        &app,
        &sess.hidden_window_labels,
        &target_window_label,
        should_focus_origin,
    );

    let _ = app.emit_to(
        &target_window_label,
        "teza://capture-result",
        CaptureOverlayResultEvent {
            session_id: sess.dto.session_id,
            action: payload.action,
            target_thread_id: sess.dto.target_thread_id,
            file_path: payload.file_path,
            file_name: payload.file_name,
            size_bytes: payload.size_bytes,
            width: payload.width,
            height: payload.height,
            caption: payload.caption,
            ocr_text: payload.ocr_text,
            saved_path: payload.saved_path,
        },
    );

    Ok(())
}

fn parse_rgba_request(
    request: &tauri::ipc::Request<'_>,
) -> Result<(u32, u32, Vec<u8>), String> {
    let width = request
        .headers()
        .get("x-teza-width")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| "Thiếu chiều rộng ảnh".to_string())?;
    let height = request
        .headers()
        .get("x-teza-height")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| "Thiếu chiều cao ảnh".to_string())?;
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .filter(|&n| n > 0 && n <= 128 * 1024 * 1024)
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn".to_string())?;
    let bytes = extract_invoke_body_bytes(request.body(), expected)?.into_owned();
    Ok((width, height, bytes))
}

#[tauri::command]
pub(crate) async fn capture_save_rgba_temp(
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<CaptureSavedFileDto, String> {
    let (width, height, bytes) = parse_rgba_request(&request)?;
    let capture_dir = state.paths.root.join("tmp_captures");
    let (saved_path, file_name, size_bytes, eff_w, eff_h) = tokio::task::spawn_blocking(move || {
        screenshot::write_rgba_optimized_capture_file(width, height, &bytes, &capture_dir)
    })
    .await
    .map_err(|e| format!("Lỗi lưu ảnh chụp tạm: {e}"))??;

    if let Ok(mut approved) = state.approved_attachment_paths.lock() {
        record_approved_attachment_path(&mut approved, &saved_path);
    }
    let display_path = file_dialog::normalize_os_display_path(&saved_path)
        .to_string_lossy()
        .into_owned();
    Ok(CaptureSavedFileDto {
        file_path: display_path,
        file_name,
        size_bytes,
        width: eff_w,
        height: eff_h,
    })
}

#[tauri::command]
pub(crate) async fn capture_save_rgba_dialog(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<Option<String>, String> {
    let (width, height, bytes) = parse_rgba_request(&request)?;
    let suggested = request
        .headers()
        .get("x-teza-filename")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("screenshot.png")
        .to_string();
    let owner_hwnd = webview_window_hwnd(&window, &app);

    let png_bytes =
        tokio::task::spawn_blocking(move || screenshot::encode_rgba_png_bytes(width, height, &bytes))
            .await
            .map_err(|e| format!("Lỗi nén PNG: {e}"))??;

    let chosen = tokio::task::spawn_blocking(move || {
        file_dialog::pick_save_file(owner_hwnd, &suggested, Some("png"))
    })
    .await
    .map_err(|e| format!("Lỗi hộp thoại lưu ảnh: {e}"))??;

    let Some(target_path) = chosen else {
        return Ok(None);
    };
    tokio::fs::write(&target_path, &png_bytes)
        .await
        .map_err(|e| format!("Không ghi được ảnh đã lưu: {e}"))?;
    Ok(Some(
        file_dialog::normalize_os_display_path(&target_path)
            .to_string_lossy()
            .into_owned(),
    ))
}

#[tauri::command]
pub(crate) async fn capture_local_ocr_status(
    state: State<'_, AppState>,
) -> Result<LocalOcrStatusDto, String> {
    Ok(state.local_ocr.status(&state.paths.root))
}

#[tauri::command]
pub(crate) async fn capture_local_ocr_install(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalOcrStatusDto, String> {
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let app_emit = app.clone();
    state
        .local_ocr
        .ensure_downloaded(&state.paths.root, &relay_cfg, move |progress| {
            let _ = app_emit.emit("teza://local-ocr-progress", &progress);
        })
        .await
}

#[tauri::command]
pub(crate) async fn capture_local_ocr_delete(
    state: State<'_, AppState>,
) -> Result<LocalOcrStatusDto, String> {
    state.local_ocr.delete_models(&state.paths.root)
}

#[tauri::command]
pub(crate) async fn capture_ocr_rgba(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<OcrResultDto, String> {
    let (width, height, bytes) = parse_rgba_request(&request)?;
    let preferred_lang = request
        .headers()
        .get("x-teza-ocr-lang")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let mode = request
        .headers()
        .get("x-teza-ocr-mode")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_else(|| "auto".to_string());

    let ai_cfg = state.ai_config.lock().await.clone();
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let ai_available = zalo_core::ai::is_ai_vision_ocr_available(&ai_cfg, &relay_cfg);
    let data_root = state.paths.root.clone();
    let local_vi_models_present = local_ocr::are_ppocr_models_present(&data_root);
    let mut local_vi_installed = local_ocr::are_local_ocr_models_installed(&data_root);

    // The image viewer asks for consent via capture_local_ocr_install.
    // Never start a download or fall back to cloud OCR if the pack was removed.
    if mode == "local_vi" || mode == "local_vi_installed_only" {
        if !local_vi_installed && mode == "local_vi" {
            let app_emit = app.clone();
            state
                .local_ocr
                .ensure_downloaded(&data_root, &relay_cfg, move |progress| {
                    let _ = app_emit.emit("teza://local-ocr-progress", &progress);
                })
                .await?;
        }
        return state
            .local_ocr
            .recognize_rgba(&data_root, width, height, bytes, ai_available)
            .await;
    }

    if mode == "auto" && (local_vi_installed || local_vi_models_present) {
        if !local_vi_installed {
            let app_emit = app.clone();
            if state
                .local_ocr
                .ensure_downloaded(&data_root, &relay_cfg, move |progress| {
                    let _ = app_emit.emit("teza://local-ocr-progress", &progress);
                })
                .await
                .is_ok()
            {
                local_vi_installed = true;
            }
        }
        if local_vi_installed {
            match state
                .local_ocr
                .recognize_rgba(&data_root, width, height, bytes.clone(), ai_available)
                .await
            {
                Ok(res) => return Ok(res),
                Err(local_err) => {
                    if !ai_available {
                        let mut fallback = tokio::task::spawn_blocking(move || {
                            ocr::ocr_rgba_image(width, height, &bytes, preferred_lang.as_deref())
                        })
                        .await
                        .map_err(|e| format!("Lỗi tác vụ OCR: {e}"))??;
                        fallback.ai_available = false;
                        fallback.local_vi_installed = local_vi_installed;
                        fallback.warning = Some(format!(
                            "OCR Tiếng Việt cục bộ tạm lỗi ({local_err}), đang dùng Windows OCR dự phòng."
                        ));
                        return Ok(fallback);
                    }
                }
            }
        }
    }

    let use_ai = match mode.as_str() {
        "ai" => true,
        "windows" => false,
        _ => ai_available,
    };

    if use_ai {
        let png_bytes = {
            let bytes_clone = bytes.clone();
            tokio::task::spawn_blocking(move || {
                screenshot::encode_rgba_png_bytes(width, height, &bytes_clone)
            })
            .await
            .map_err(|e| format!("Lỗi nén ảnh OCR: {e}"))??
        };

        match zalo_core::ai::ai_ocr_image_with_relay(
            &ai_cfg,
            &relay_cfg,
            Some(&data_root),
            &png_bytes,
            "image/png",
        )
        .await
        {
            Ok(text) => {
                let lines: Vec<String> = text
                    .lines()
                    .map(|l| l.trim_end().to_string())
                    .filter(|l| !l.is_empty())
                    .collect();
                return Ok(OcrResultDto {
                    text,
                    lines,
                    boxes: Vec::new(),
                    language_tag: "auto".to_string(),
                    available_languages: Vec::new(),
                    engine: "ai_vision".to_string(),
                    engine_label: zalo_core::ai::ai_vision_ocr_engine_label(&ai_cfg),
                    ai_available: true,
                    local_vi_installed,
                    warning: None,
                });
            }
            Err(ai_err) => {
                if mode == "ai" {
                    return Err(ai_err.to_string());
                }
                let mut fallback = tokio::task::spawn_blocking(move || {
                    ocr::ocr_rgba_image(width, height, &bytes, preferred_lang.as_deref())
                })
                .await
                .map_err(|e| format!("Lỗi tác vụ OCR: {e}"))??;
                fallback.ai_available = ai_available;
                fallback.local_vi_installed = local_vi_installed;
                fallback.warning = Some(format!(
                    "AI Vision OCR tạm lỗi ({ai_err}), đang hiển thị kết quả Windows OCR (có thể sai dấu tiếng Việt)."
                ));
                return Ok(fallback);
            }
        }
    }

    let mut res = tokio::task::spawn_blocking(move || {
        ocr::ocr_rgba_image(width, height, &bytes, preferred_lang.as_deref())
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ OCR: {e}"))??;
    res.ai_available = ai_available;
    res.local_vi_installed = local_vi_installed;
    if !local_vi_installed && res.warning.is_some() {
        res.warning = Some(
            "Windows OCR không có gói Tiếng Việt nên dễ sai dấu. Hãy bấm nút \"VN Offline\" để tải bộ PP-OCRv5 + ONNX Runtime (~25 MB, quét cục bộ siêu nhanh)."
                .to_string(),
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn capture_pin_rgba(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<PinnedCaptureDto, String> {
    let (width, height, bytes) = parse_rgba_request(&request)?;
    let screen_x = request
        .headers()
        .get("x-teza-pin-x")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(120);
    let screen_y = request
        .headers()
        .get("x-teza-pin-y")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<i32>().ok())
        .unwrap_or(120);
    let theme = request
        .headers()
        .get("x-teza-theme")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("zalo-light")
        .to_string();

    {
        let pinned_guard = state
            .capture_overlay
            .pinned
            .lock()
            .map_err(|_| "Lỗi khóa danh sách ghim ảnh".to_string())?;
        if pinned_guard.len() >= MAX_PINNED_CAPTURES {
            return Err(format!(
                "Đã ghim tối đa {MAX_PINNED_CAPTURES} ảnh trên màn hình. Hãy đóng bớt ảnh đang ghim."
            ));
        }
    }

    let capture_dir = state.paths.root.join("tmp_captures");
    let seq = state.capture_overlay.seq.fetch_add(1, Ordering::Relaxed);
    let pin_id = format!("pin_{seq}");
    let disk_path = capture_dir.join(format!("{pin_id}.png"));

    let disk_for_write = disk_path.clone();
    tokio::task::spawn_blocking(move || -> Result<(), String> {
        zalo_core::data_dir::ensure_private_dir(&capture_dir)
            .map_err(|e| format!("Không tạo được thư mục ghim ảnh: {e}"))?;
        let png_bytes = screenshot::encode_rgba_png_bytes(width, height, &bytes)?;
        std::fs::write(&disk_for_write, &png_bytes)
            .map_err(|e| format!("Không ghi được ảnh ghim: {e}"))
    })
    .await
    .map_err(|e| format!("Lỗi ghim ảnh: {e}"))??;

    if let Ok(mut approved) = state.approved_attachment_paths.lock() {
        record_approved_attachment_path(&mut approved, &disk_path);
    }

    let display_path = file_dialog::normalize_os_display_path(&disk_path)
        .to_string_lossy()
        .into_owned();
    let dto = PinnedCaptureDto {
        pin_id: pin_id.clone(),
        image_path: display_path,
        width,
        height,
        theme,
    };

    if let Ok(mut pinned_guard) = state.capture_overlay.pinned.lock() {
        pinned_guard.insert(
            pin_id.clone(),
            PinnedCaptureEntry {
                dto: dto.clone(),
                disk_path: disk_path.clone(),
            },
        );
    }

    let label = format!("{CAPTURE_PIN_LABEL_PREFIX}{pin_id}");
    let url = format!("index.html?view=pin&id={pin_id}");
    let win_w = width.clamp(120, 1600) as i32;
    let win_h = height.clamp(80, 1200) as i32;

    let built = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title("Teza Pinned Screenshot")
        .inner_size(win_w as f64, win_h as f64)
        .resizable(true)
        .decorations(false)
        .shadow(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .background_color(tauri::window::Color(11, 16, 27, 255))
        .visible(false)
        .build()
        .map_err(|e| format!("Không tạo được cửa sổ ghim ảnh: {e}"))?;

    let pin_id_cleanup = pin_id.clone();
    let app_cleanup = app.clone();
    built.on_window_event(move |ev| {
        if let tauri::WindowEvent::Destroyed = ev {
            if let Some(st) = app_cleanup.try_state::<AppState>() {
                if let Ok(mut guard) = st.capture_overlay.pinned.lock() {
                    if let Some(entry) = guard.remove(&pin_id_cleanup) {
                        let _ = std::fs::remove_file(entry.disk_path);
                    }
                }
            }
        }
    });

    let pin_ui = built.clone();
    let _ = built.run_on_main_thread(move || {
        let _ = pin_ui.set_position(PhysicalPosition::new(screen_x, screen_y));
        let _ = pin_ui.set_size(PhysicalSize::new(win_w as u32, win_h as u32));
        let _ = pin_ui.show();
        screenshot::position_pin_window_physical(
            collect_window_hwnd_usize(&pin_ui),
            screen_x,
            screen_y,
            win_w,
            win_h,
        );
    });

    Ok(dto)
}

#[tauri::command]
pub(crate) async fn capture_pin_get_meta(
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<Option<PinnedCaptureDto>, String> {
    Ok(state
        .capture_overlay
        .pinned
        .lock()
        .ok()
        .and_then(|g| g.get(&pin_id).map(|e| e.dto.clone())))
}

#[tauri::command]
pub(crate) async fn capture_pin_close(
    app: AppHandle,
    state: State<'_, AppState>,
    pin_id: String,
) -> Result<(), String> {
    let label = format!("{CAPTURE_PIN_LABEL_PREFIX}{pin_id}");
    if let Ok(mut guard) = state.capture_overlay.pinned.lock() {
        if let Some(entry) = guard.remove(&pin_id) {
            let _ = std::fs::remove_file(entry.disk_path);
        }
    }
    if let Some(win) = app.get_webview_window(&label) {
        let _ = win.destroy();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn capture_pin_resize(
    window: tauri::WebviewWindow,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let w = width.clamp(96, 2400) as i32;
    let h = height.clamp(72, 1800) as i32;
    let win_ui = window.clone();
    let _ = window.run_on_main_thread(move || {
        let _ = win_ui.set_size(PhysicalSize::new(w as u32, h as u32));
        screenshot::resize_window_physical(collect_window_hwnd_usize(&win_ui), w, h);
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn capture_get_hotkeys(
    state: State<'_, AppState>,
) -> Result<CaptureHotkeysStatusDto, String> {
    Ok(state.capture_overlay.get_hotkey_status())
}

#[tauri::command]
pub(crate) async fn capture_set_hotkeys(
    app: AppHandle,
    state: State<'_, AppState>,
    hide_hotkey: String,
    include_hotkey: String,
) -> Result<CaptureHotkeysStatusDto, String> {
    let data_root = state.paths.root.clone();
    state
        .capture_overlay
        .update_global_hotkeys(app, &data_root, &hide_hotkey, &include_hotkey)
}

#[tauri::command]
pub(crate) async fn capture_pin_forward(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    if state.passcode_locked.load(Ordering::SeqCst) {
        return Err("Ứng dụng đang khóa mật mã".to_string());
    }
    let (width, height, bytes) = parse_rgba_request(&request)?;
    let capture_dir = state.paths.root.join("tmp_captures");
    let (saved_path, file_name, size_bytes, eff_w, eff_h) = tokio::task::spawn_blocking(move || {
        screenshot::write_rgba_optimized_capture_file(width, height, &bytes, &capture_dir)
    })
    .await
    .map_err(|e| format!("Lỗi lưu ảnh chuyển tiếp: {e}"))??;

    if let Ok(mut approved) = state.approved_attachment_paths.lock() {
        record_approved_attachment_path(&mut approved, &saved_path);
    }
    let display_path = file_dialog::normalize_os_display_path(&saved_path)
        .to_string_lossy()
        .into_owned();

    restore_hidden_windows(&app, &[], "main", true);
    let seq = state.capture_overlay.seq.fetch_add(1, Ordering::Relaxed);
    let _ = app.emit_to(
        "main",
        "teza://capture-result",
        CaptureOverlayResultEvent {
            session_id: format!("pin_fwd_{seq}"),
            action: "forward".to_string(),
            target_thread_id: None,
            file_path: Some(display_path),
            file_name: Some(file_name),
            size_bytes: Some(size_bytes),
            width: Some(eff_w),
            height: Some(eff_h),
            caption: None,
            ocr_text: None,
            saved_path: None,
        },
    );
    Ok(())
}
