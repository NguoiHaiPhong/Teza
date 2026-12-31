use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};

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

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureChatContext {
    window_instance: String,
    account_uid: Option<String>,
    thread_id: Option<String>,
    root_msg_id: Option<String>,
    thread_title: String,
    theme: String,
}

#[derive(Clone)]
struct CaptureOrigin {
    label: String,
    epoch: u64,
    chat: CaptureChatContext,
}

#[derive(Clone, Default, Serialize)]
struct CaptureTarget {
    target_window_label: String,
    #[serde(skip)]
    window_instance: Option<String>,
    account_epoch: u64,
    account_uid: Option<String>,
    target_thread_id: Option<String>,
    root_msg_id: Option<String>,
}

impl CaptureTarget {
    fn snapshot(origin: Option<&CaptureOrigin>, epoch: u64, uid: Option<String>) -> Self {
        let mut target = Self {
            target_window_label: "main".into(),
            account_epoch: epoch,
            account_uid: uid,
            ..Self::default()
        };
        if let Some(origin) = origin {
            let chat = &origin.chat;
            target.target_window_label = origin.label.clone();
            target.window_instance = Some(chat.window_instance.clone());
            if origin.epoch != epoch || chat.account_uid != target.account_uid {
                target.account_uid = None;
            }
            if target.account_uid.is_some() && !chat.window_instance.is_empty() {
                target.target_thread_id = chat.thread_id.clone().filter(|s| !s.trim().is_empty());
                if target.target_thread_id.is_some() {
                    target.root_msg_id = chat.root_msg_id.clone().filter(|s| !s.trim().is_empty());
                }
            }
        }
        target
    }

    fn for_action(mut self, action: &str) -> Self {
        if action == "forward" {
            self.target_window_label = "main".into();
            self.window_instance = None;
            self.target_thread_id = None;
            self.root_msg_id = None;
        }
        self
    }
}

async fn capture_account_uid(state: &AppState, epoch: u64) -> Option<String> {
    let sess = state.account.session.lock().await;
    let uid = sess.profile.uid.trim();
    (sess.is_authenticated()
        && !uid.is_empty()
        && !state.passcode_locked.load(Ordering::SeqCst)
        && state.account.current_epoch() == epoch)
        .then(|| uid.to_string())
}

#[derive(Debug, Clone, Serialize)]
#[cfg_attr(test, derive(Default))]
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

#[derive(Clone, Default, Deserialize, Serialize)]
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

#[derive(Serialize)]
pub struct CaptureOverlayResultEvent {
    #[serde(flatten)]
    target: CaptureTarget,
    #[serde(flatten)]
    payload: CaptureOverlayCompletePayload,
}

const MAX_CAPTURE_RESULTS: usize = 16;
const CAPTURE_RESULT_TTL: Duration = Duration::from_secs(30);

#[derive(Default)]
struct CaptureResults(VecDeque<(Instant, CaptureOverlayResultEvent)>);

impl CaptureResults {
    fn push(&mut self, result: CaptureOverlayResultEvent) {
        self.0.retain(|(at, _)| at.elapsed() < CAPTURE_RESULT_TTL);
        if self.0.len() >= MAX_CAPTURE_RESULTS {
            self.0.pop_front();
        }
        self.0.push_back((Instant::now(), result));
    }

    fn claim(
        &mut self,
        session_id: &str,
        label: &str,
        instance: &str,
        epoch: u64,
        uid: Option<&str>,
    ) -> Option<CaptureOverlayResultEvent> {
        let index = self.0.iter().position(|(_, result)| {
            result.payload.session_id == session_id
                && result.target.target_window_label == label
                && result
                    .target
                    .window_instance
                    .as_deref()
                    .is_none_or(|id| id == instance)
        })?;
        let (created, result) = self.0.remove(index)?;
        if created.elapsed() >= CAPTURE_RESULT_TTL {
            return None;
        }
        let target = &result.target;
        let same_account =
            uid.is_some() && target.account_uid.as_deref() == uid && target.account_epoch == epoch;
        let allowed = match result.payload.action.as_str() {
            "send" | "attach" | "ocr_insert" => {
                same_account
                    && target.target_thread_id.is_some()
                    && target.window_instance.is_some()
            }
            "forward" => same_account && label == "main",
            "save" | "copy" | "pin" => true,
            _ => false,
        };
        allowed.then_some(result)
    }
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
    target: CaptureTarget,
    snapshot_path: PathBuf,
    hidden_window_labels: Vec<String>,
    origin_was_visible: bool,
    revealed: Arc<AtomicBool>,
}

struct PinnedCaptureEntry {
    dto: PinnedCaptureDto,
    forward_target: CaptureTarget,
    disk_path: PathBuf,
}

pub struct CaptureOverlayController {
    seq: AtomicU64,
    idle_generation: AtomicU64,
    capturing: AtomicBool,
    active_chat: StdMutex<Option<CaptureOrigin>>,
    active_session: StdMutex<Option<ActiveCaptureSession>>,
    results: StdMutex<CaptureResults>,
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
            results: StdMutex::new(CaptureResults::default()),
            pinned: StdMutex::new(HashMap::new()),
            hotkeys: StdMutex::new(None),
            hotkey_status: StdMutex::new(CaptureHotkeysStatusDto::default()),
        }
    }

    fn take_session(&self, id: &str) -> Result<Option<ActiveCaptureSession>, String> {
        let mut active = self
            .active_session
            .lock()
            .map_err(|_| "Lỗi khóa phiên chụp".to_string())?;
        Ok(active.take_if(|s| s.dto.session_id == id))
    }

    fn publish_result(&self, app: &AppHandle, result: CaptureOverlayResultEvent) {
        let label = result.target.target_window_label.clone();
        if app.get_webview_window(&label).is_none() {
            return;
        }
        let notice = serde_json::json!({
            "session_id": result.payload.session_id,
            "target_window_label": label,
        });
        let Ok(mut results) = self.results.lock() else {
            return;
        };
        results.push(result);
        drop(results);
        let _ = app.emit_to(
            tauri::EventTarget::webview_window(label),
            "teza://capture-result",
            notice,
        );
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
                        let _ = start_capture_session_internal(&app_clone, &st, None, hide_window)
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

    pub fn prewarm_overlay_window(&self, app: &AppHandle) {
        if app.get_webview_window(CAPTURE_OVERLAY_LABEL).is_some() {
            return;
        }
        let _ = build_overlay_webview_window(app);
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
        if let Ok(mut results) = self.results.lock() {
            results.0.clear();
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

fn is_capture_origin_window(label: &str) -> bool {
    label == "main" || label.starts_with("chat-popout-")
}

fn is_capture_hideable_window(label: &str) -> bool {
    label != CAPTURE_OVERLAY_LABEL
}

fn is_capture_restorable_window(label: &str) -> bool {
    is_capture_hideable_window(label) && label != crate::notify_popup::NOTIFY_WINDOW_LABEL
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
            let Some(session_id) = app_handle.try_state::<AppState>().and_then(|st| {
                let active = st.capture_overlay.active_session.lock().ok()?;
                active.as_ref().map(|sess| sess.dto.session_id.clone())
            }) else {
                return;
            };
            let app_clone = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(st) = app_clone.try_state::<AppState>() {
                    let _ = finish_capture_session(
                        &app_clone,
                        &st,
                        CaptureOverlayCompletePayload {
                            session_id,
                            action: "cancel".into(),
                            ..Default::default()
                        },
                    );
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

fn collect_raw_window_hwnd_usize(win: &tauri::Window) -> Option<usize> {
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
            if origin_label == "main" {
                webview_memory::apply_main_window_active_memory_profile(app);
            }
        } else if let Some(main_win) = app.get_window("main") {
            let _ = main_win.show();
            let _ = main_win.unminimize();
            let _ = main_win.set_focus();
            webview_memory::apply_main_window_active_memory_profile(app);
        }
    } else if hidden_labels.iter().any(|l| l == "main") {
        webview_memory::apply_main_window_active_memory_profile(app);
    }
}

async fn start_capture_session_internal(
    app: &AppHandle,
    state: &AppState,
    explicit_origin: Option<CaptureOrigin>,
    hide_window: bool,
) -> Result<Option<DesktopCaptureSessionDto>, String> {
    if state
        .capture_overlay
        .capturing
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Ok(None);
    }

    let result = start_capture_session_inner(app, state, explicit_origin, hide_window)
        .await
        .map(Some);

    if result.is_err() {
        state
            .capture_overlay
            .capturing
            .store(false, Ordering::SeqCst);
    }
    result
}

async fn start_capture_session_inner(
    app: &AppHandle,
    state: &AppState,
    explicit_origin: Option<CaptureOrigin>,
    hide_window: bool,
) -> Result<DesktopCaptureSessionDto, String> {
    let origin = explicit_origin.or_else(|| {
        let tracked = state.capture_overlay.active_chat.lock().ok()?.clone()?;
        let window = app.get_webview_window(&tracked.label)?;
        (window.is_visible().unwrap_or(false)
            && !window.is_minimized().unwrap_or(true)
            && window.is_focused().unwrap_or(false))
        .then_some(tracked)
    });
    let epoch = state.account.current_epoch();
    let uid = capture_account_uid(state, epoch).await;
    let target = CaptureTarget::snapshot(origin.as_ref(), epoch, uid);
    let origin_window_label = target.target_window_label.clone();
    let target_thread_id = target.target_thread_id.clone();
    let can_send_to_chat = target_thread_id.is_some();
    let can_forward_to_chat = target.account_uid.is_some();
    let target_thread_title = origin
        .as_ref()
        .filter(|_| can_send_to_chat)
        .map(|o| o.chat.thread_title.clone())
        .unwrap_or_default();
    let theme = origin
        .as_ref()
        .map(|o| o.chat.theme.clone())
        .filter(|s| !s.trim().is_empty())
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
    let mut hidden_hwnds: Vec<usize> = Vec::new();
    let mut exclude_hwnds: Vec<usize> = Vec::new();
    let ov_hwnd = collect_window_hwnd_usize(&overlay_win);
    if let Some(h) = ov_hwnd {
        exclude_hwnds.push(h);
    }
    if overlay_win.is_visible().unwrap_or(false) {
        screenshot::set_window_dwm_transitions_disabled(ov_hwnd, true);
        if overlay_win.hide().is_ok() {
            if let Some(h) = ov_hwnd {
                hidden_hwnds.push(h);
            }
        }
    }

    if hide_window {
        hide_all_webapp_children(app);
        for (label, win) in app.windows() {
            if is_capture_hideable_window(&label)
                && win.is_visible().unwrap_or(false)
                && !win.is_minimized().unwrap_or(false)
            {
                let hwnd = collect_raw_window_hwnd_usize(&win);
                screenshot::set_window_dwm_transitions_disabled(hwnd, true);
                if win.hide().is_ok() {
                    if let Some(h) = hwnd {
                        exclude_hwnds.push(h);
                        hidden_hwnds.push(h);
                    }
                    if is_capture_restorable_window(&label) {
                        hidden_window_labels.push(label);
                    }
                } else {
                    screenshot::set_window_dwm_transitions_disabled(hwnd, false);
                }
            }
        }
        if !hidden_hwnds.is_empty() {
            let wait_hwnds = hidden_hwnds.clone();
            let _ = tokio::task::spawn_blocking(move || {
                screenshot::wait_for_windows_hidden(&wait_hwnds, 400);
            })
            .await;
            for h in &hidden_hwnds {
                screenshot::set_window_dwm_transitions_disabled(Some(*h), false);
            }
        }
    } else {
        if !hidden_hwnds.is_empty() {
            let wait_hwnds = hidden_hwnds.clone();
            let _ = tokio::task::spawn_blocking(move || {
                screenshot::wait_for_windows_hidden(&wait_hwnds, 400);
            })
            .await;
            for h in &hidden_hwnds {
                screenshot::set_window_dwm_transitions_disabled(Some(*h), false);
            }
        } else {
            tokio::time::sleep(std::time::Duration::from_millis(60)).await;
        }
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
            target,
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
    context: CaptureChatContext,
) -> Result<(), String> {
    if !is_capture_origin_window(window.label()) || !window.is_focused().unwrap_or(false) {
        return Ok(());
    }
    let mut active = state
        .capture_overlay
        .active_chat
        .lock()
        .map_err(|e| e.to_string())?;
    *active = Some(CaptureOrigin {
        label: window.label().to_owned(),
        epoch: state.account.current_epoch(),
        chat: context,
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn capture_overlay_start(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    hide_window: Option<bool>,
    context: CaptureChatContext,
) -> Result<Option<DesktopCaptureSessionDto>, String> {
    if !is_capture_origin_window(window.label()) {
        return Err("Cửa sổ chụp không hợp lệ".into());
    }
    let origin = CaptureOrigin {
        label: window.label().to_owned(),
        epoch: state.account.current_epoch(),
        chat: context,
    };
    start_capture_session_internal(&app, &state, Some(origin), hide_window.unwrap_or(true)).await
}

#[tauri::command]
pub(crate) async fn capture_overlay_claim_result(
    window: WebviewWindow,
    state: State<'_, AppState>,
    session_id: String,
    window_instance: String,
) -> Result<Option<CaptureOverlayResultEvent>, String> {
    let epoch = state.account.current_epoch();
    let uid = capture_account_uid(&state, epoch).await;
    let mut results = state
        .capture_overlay
        .results
        .lock()
        .map_err(|e| e.to_string())?;
    Ok(results.claim(
        &session_id,
        window.label(),
        &window_instance,
        epoch,
        uid.as_deref(),
    ))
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
    window: WebviewWindow,
    payload: CaptureOverlayCompletePayload,
) -> Result<(), String> {
    if window.label() != CAPTURE_OVERLAY_LABEL {
        return Err("Cửa sổ chụp không hợp lệ".into());
    }
    finish_capture_session(&app, &state, payload)
}

fn finish_capture_session(
    app: &AppHandle,
    state: &AppState,
    payload: CaptureOverlayCompletePayload,
) -> Result<(), String> {
    let Some(sess) = state.capture_overlay.take_session(&payload.session_id)? else {
        return Ok(());
    };

    if let Some(ov) = app.get_webview_window(CAPTURE_OVERLAY_LABEL) {
        let _ = app.emit_to(CAPTURE_OVERLAY_LABEL, "teza://capture-clear", ());
        let _ = ov.hide();
    }

    let _ = std::fs::remove_file(&sess.snapshot_path);

    let wants_chat_focus = matches!(
        payload.action.as_str(),
        "attach" | "send" | "ocr_insert" | "forward"
    );
    let target = sess.target.for_action(&payload.action);
    let should_focus_origin = if payload.action == "pin" {
        false
    } else {
        wants_chat_focus || sess.origin_was_visible
    };

    restore_hidden_windows(
        app,
        &sess.hidden_window_labels,
        &target.target_window_label,
        should_focus_origin,
    );

    if payload.action != "cancel" {
        state
            .capture_overlay
            .publish_result(app, CaptureOverlayResultEvent { target, payload });
    }
    state
        .capture_overlay
        .capturing
        .store(false, Ordering::SeqCst);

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
    Ok(state.local_ocr.status(&state.shared_root))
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
        .ensure_downloaded(&state.shared_root, &relay_cfg, move |progress| {
            let _ = app_emit.emit("teza://local-ocr-progress", &progress);
        })
        .await
}

#[tauri::command]
pub(crate) async fn capture_local_ocr_delete(
    state: State<'_, AppState>,
) -> Result<LocalOcrStatusDto, String> {
    state.local_ocr.delete_models(&state.shared_root)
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
    let data_root = state.shared_root.clone();
    let local_vi_models_present = local_ocr::are_ppocr_models_present(&data_root);
    let mut local_vi_installed = local_ocr::are_local_ocr_models_installed(&data_root);

    if mode == "local_vi" || mode == "local_vi_installed_only" {
        if !local_vi_installed {
            if mode == "local_vi_installed_only" {
                return Err("Bộ OCR Tiếng Việt cục bộ chưa được cài đầy đủ.".into());
            }
            let app_emit = app.clone();
            state
                .local_ocr
                .ensure_downloaded(&data_root, &relay_cfg, move |progress| {
                    let _ = app_emit.emit("teza://local-ocr-progress", &progress);
                })
                .await?;
            local_vi_installed = true;
        }
        match state
            .local_ocr
            .recognize_rgba(&data_root, width, height, bytes.clone(), ai_available)
            .await
        {
            Ok(res) => return Ok(res),
            Err(local_err) => {
                let bytes_for_win = bytes.clone();
                let pref_for_win = preferred_lang.clone();
                if let Ok(Ok(mut fallback)) = tokio::task::spawn_blocking(move || {
                    ocr::ocr_rgba_image(width, height, &bytes_for_win, pref_for_win.as_deref())
                })
                .await
                {
                    fallback.ai_available = ai_available;
                    fallback.local_vi_installed = local_vi_installed;
                    fallback.warning = Some(format!(
                        "OCR Tiếng Việt cục bộ tạm lỗi ({local_err}) — đã tự chuyển sang Windows OCR dự phòng."
                    ));
                    return Ok(fallback);
                }
                return Err(local_err);
            }
        }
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
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<PinnedCaptureDto, String> {
    if window.label() != CAPTURE_OVERLAY_LABEL {
        return Err("Cửa sổ chụp không hợp lệ".into());
    }
    let forward_target = state
        .capture_overlay
        .active_session
        .lock()
        .map_err(|_| "Lỗi khóa phiên chụp".to_string())?
        .as_ref()
        .map(|sess| sess.target.clone().for_action("forward"))
        .ok_or_else(|| "Phiên chụp đã kết thúc".to_string())?;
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
                forward_target,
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
    window: WebviewWindow,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    if state.passcode_locked.load(Ordering::SeqCst) {
        return Err("Ứng dụng đang khóa mật mã".to_string());
    }
    let pin_id = window
        .label()
        .strip_prefix(CAPTURE_PIN_LABEL_PREFIX)
        .ok_or_else(|| "Cửa sổ ghim ảnh không hợp lệ".to_string())?;
    let target = state
        .capture_overlay
        .pinned
        .lock()
        .map_err(|_| "Lỗi khóa danh sách ghim ảnh".to_string())?
        .get(pin_id)
        .map(|entry| entry.forward_target.clone())
        .ok_or_else(|| "Ảnh ghim đã đóng".to_string())?;
    if target.account_uid.is_none()
        || capture_account_uid(&state, target.account_epoch).await != target.account_uid
    {
        return Err("Phiên đăng nhập đã thay đổi, không thể chuyển tiếp ảnh ghim.".into());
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
    state.capture_overlay.publish_result(
        &app,
        CaptureOverlayResultEvent {
            target,
            payload: CaptureOverlayCompletePayload {
                session_id: format!("pin_fwd_{seq}"),
                action: "forward".to_string(),
                file_path: Some(display_path),
                file_name: Some(file_name),
                size_bytes: Some(size_bytes),
                width: Some(eff_w),
                height: Some(eff_h),
                ..Default::default()
            },
        },
    );
    Ok(())
}

#[cfg(test)]
mod capture_routing_tests {
    use super::*;

    fn origin(label: &str) -> CaptureOrigin {
        CaptureOrigin {
            label: label.into(),
            epoch: 7,
            chat: CaptureChatContext {
                account_uid: Some("me".into()),
                thread_id: Some("chat-a".into()),
                root_msg_id: Some("reply-1".into()),
                window_instance: "first".into(),
                thread_title: "A".into(),
                theme: "dark".into(),
            },
        }
    }

    fn result(owner: &CaptureOrigin, action: &str) -> CaptureOverlayResultEvent {
        CaptureOverlayResultEvent {
            target: CaptureTarget::snapshot(Some(owner), 7, Some("me".into())).for_action(action),
            payload: CaptureOverlayCompletePayload {
                session_id: "cap_1".into(),
                action: action.into(),
                ..Default::default()
            },
        }
    }

    #[test]
    fn stale_cancel_and_duplicate_completion_leave_new_session_alone() {
        let controller = CaptureOverlayController::new();
        *controller.active_session.lock().unwrap() = Some(ActiveCaptureSession {
            dto: DesktopCaptureSessionDto {
                session_id: "cap_2".into(),
                ..Default::default()
            },
            target: CaptureTarget::default(),
            snapshot_path: PathBuf::new(),
            hidden_window_labels: Vec::new(),
            origin_was_visible: false,
            revealed: Arc::new(AtomicBool::new(false)),
        });
        assert!(controller.take_session("").unwrap().is_none());
        assert!(controller.take_session("cap_1").unwrap().is_none());
        assert!(controller.take_session("cap_2").unwrap().is_some());
        assert!(controller.take_session("cap_2").unwrap().is_none());
    }

    #[test]
    fn only_original_window_can_send_once_even_after_chat_change() {
        for windows in [1, 2, 4] {
            let labels = ["main", "chat-popout-a", "chat-popout-b", "chat-popout-c"];
            for label in &labels[..windows] {
                let mut owner = origin(label);
                let mut queue = CaptureResults::default();
                queue.push(result(&owner, "send"));
                owner.chat.thread_id = Some("other".into());
                owner.chat.root_msg_id = None;
                assert!(queue
                    .claim("cap_1", label, "reopened", 7, Some("me"))
                    .is_none());
                let mut sends = 0;
                for candidate in labels[..windows].iter().cycle().take(2 * windows) {
                    if let Some(event) = queue.claim("cap_1", candidate, "first", 7, Some("me")) {
                        assert_eq!(candidate, label);
                        assert_eq!(event.target.target_thread_id.as_deref(), Some("chat-a"));
                        assert_eq!(event.target.root_msg_id.as_deref(), Some("reply-1"));
                        sends += 1;
                    }
                }
                assert_eq!(sends, 1);
            }
        }
    }

    #[test]
    fn invalidated_or_cancelled_sessions_never_send() {
        let mut queue = CaptureResults::default();
        let owner = origin("main");
        for (action, epoch, uid) in [
            ("send", 8, Some("me")),
            ("send", 7, None),
            ("attach", 7, Some("other")),
            ("forward", 8, Some("me")),
            ("cancel", 7, Some("me")),
        ] {
            queue.push(result(&owner, action));
            assert!(queue.claim("cap_1", "main", "first", epoch, uid).is_none());
            assert!(queue
                .claim("cap_1", "main", "first", 7, Some("me"))
                .is_none());
        }
        assert!(CaptureTarget::snapshot(Some(&owner), 8, Some("me".into()))
            .target_thread_id
            .is_none());
        queue.push(result(&owner, "send"));
        queue.0[0].0 -= CAPTURE_RESULT_TTL;
        assert!(queue
            .claim("cap_1", "main", "first", 7, Some("me"))
            .is_none());
    }

    #[test]
    fn unfocused_global_capture_and_empty_explicit_target_cannot_send() {
        let mut owner = origin("main");
        owner.chat.thread_id = None;
        for origin in [None, Some(&owner)] {
            let target = CaptureTarget::snapshot(origin, 7, Some("me".into()));
            assert!(target.account_uid.is_some());
            assert!(target.target_thread_id.is_none() && target.root_msg_id.is_none());
            let mut queue = CaptureResults::default();
            queue.push(CaptureOverlayResultEvent {
                target,
                payload: result(&owner, "send").payload,
            });
            assert!(queue
                .claim("cap_1", "main", "first", 7, Some("me"))
                .is_none());
        }
    }

    #[test]
    fn pending_claims_are_bounded_without_blocking_new_captures() {
        let mut queue = CaptureResults::default();
        for i in 0..=MAX_CAPTURE_RESULTS {
            let mut event = result(&origin("main"), "send");
            event.payload.session_id = format!("cap_{i}");
            queue.push(event);
        }
        assert_eq!(queue.0.len(), MAX_CAPTURE_RESULTS);
        assert!(queue
            .claim("cap_0", "main", "first", 7, Some("me"))
            .is_none());
        assert!(queue
            .claim("cap_1", "main", "first", 7, Some("me"))
            .is_some());
        assert!(queue
            .claim("cap_2", "main", "first", 7, Some("me"))
            .is_some());
    }

    #[test]
    fn intentional_forward_uses_main_window_without_auto_send_target() {
        let mut queue = CaptureResults::default();
        queue.push(result(&origin("chat-popout-a"), "forward"));
        assert!(queue
            .claim("cap_1", "chat-popout-a", "first", 7, Some("me"))
            .is_none());
        let event = queue
            .claim("cap_1", "main", "main-instance", 7, Some("me"))
            .unwrap();
        assert!(event.target.target_thread_id.is_none() && event.target.root_msg_id.is_none());
    }

    #[test]
    fn capture_window_predicates_hide_all_teza_windows_and_skip_notify_restore() {
        assert!(is_capture_origin_window("main"));
        assert!(is_capture_origin_window("chat-popout-1"));
        assert!(!is_capture_origin_window("media-viewer"));
        assert!(!is_capture_origin_window("teza-pin-1"));
        assert!(!is_capture_origin_window(crate::notify_popup::NOTIFY_WINDOW_LABEL));
        assert!(!is_capture_origin_window(CAPTURE_OVERLAY_LABEL));

        assert!(is_capture_hideable_window("main"));
        assert!(is_capture_hideable_window("chat-popout-1"));
        assert!(is_capture_hideable_window("media-viewer"));
        assert!(is_capture_hideable_window("teza-pin-1"));
        assert!(is_capture_hideable_window(crate::notify_popup::NOTIFY_WINDOW_LABEL));
        assert!(!is_capture_hideable_window(CAPTURE_OVERLAY_LABEL));

        assert!(is_capture_restorable_window("main"));
        assert!(is_capture_restorable_window("chat-popout-1"));
        assert!(is_capture_restorable_window("media-viewer"));
        assert!(is_capture_restorable_window("teza-pin-1"));
        assert!(!is_capture_restorable_window(crate::notify_popup::NOTIFY_WINDOW_LABEL));
        assert!(!is_capture_restorable_window(CAPTURE_OVERLAY_LABEL));
    }
}
