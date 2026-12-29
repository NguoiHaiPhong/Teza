use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex as StdMutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::runtime::AppState;

pub(crate) const MEDIA_VIEWER_WINDOW_LABEL: &str = "media-viewer";
const MEDIA_VIEWER_MAX_ITEMS: usize = 500;
const MEDIA_VIEWER_DEFAULT_WIDTH: f64 = 1080.0;
const MEDIA_VIEWER_DEFAULT_HEIGHT: f64 = 740.0;
const MEDIA_VIEWER_MIN_WIDTH: f64 = 520.0;
const MEDIA_VIEWER_MIN_HEIGHT: f64 = 420.0;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaViewerItemDto {
    pub url: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thumb_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_only: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_time: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaViewerStateDto {
    pub items: Vec<MediaViewerItemDto>,
    pub active_index: usize,
    pub always_on_top: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaViewerJumpPayload {
    pub thread_id: String,
    pub msg_id: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct MediaViewerPipPayload {
    pub url: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub initial_time: Option<f64>,
    #[serde(default)]
    pub auto_play: bool,
}

pub struct MediaViewerController {
    payload: StdMutex<Option<MediaViewerStateDto>>,
    always_on_top: AtomicBool,
    allow_destroy: AtomicBool,
}

impl MediaViewerController {
    pub fn new() -> Self {
        Self {
            payload: StdMutex::new(None),
            always_on_top: AtomicBool::new(false),
            allow_destroy: AtomicBool::new(false),
        }
    }

    pub fn allow_destroy(&self) -> bool {
        self.allow_destroy.load(Ordering::SeqCst)
    }

    pub fn reset_destroy_flag(&self) {
        self.allow_destroy.store(false, Ordering::SeqCst);
    }

    pub fn clear_state(&self) {
        self.always_on_top.store(false, Ordering::SeqCst);
        if let Ok(mut guard) = self.payload.lock() {
            *guard = None;
        }
    }

    fn set_state(&self, state: MediaViewerStateDto) {
        self.always_on_top
            .store(state.always_on_top, Ordering::SeqCst);
        if let Ok(mut guard) = self.payload.lock() {
            *guard = Some(state);
        }
    }

    fn get_state(&self) -> Option<MediaViewerStateDto> {
        self.payload.lock().ok().and_then(|g| g.clone())
    }

    fn set_always_on_top_flag(&self, enabled: bool) {
        self.always_on_top.store(enabled, Ordering::SeqCst);
        if let Ok(mut guard) = self.payload.lock() {
            if let Some(ref mut dto) = *guard {
                dto.always_on_top = enabled;
            }
        }
    }
}

pub(crate) fn is_media_viewer_label(label: &str) -> bool {
    label == MEDIA_VIEWER_WINDOW_LABEL
}

fn is_safe_raster_data_image_url(lower: &str) -> bool {
    const ALLOWED_PREFIXES: &[&str] = &[
        "data:image/png;base64,",
        "data:image/jpeg;base64,",
        "data:image/jpg;base64,",
        "data:image/webp;base64,",
        "data:image/gif;base64,",
        "data:image/bmp;base64,",
        "data:image/avif;base64,",
    ];
    ALLOWED_PREFIXES.iter().any(|p| lower.starts_with(p))
}

pub(crate) fn is_allowed_media_viewer_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("teza-media://")
        || lower.starts_with("https://")
        || lower.starts_with("http://")
        || is_safe_raster_data_image_url(&lower)
}

pub(crate) fn is_allowed_media_viewer_video_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.starts_with("teza-media://")
        || lower.starts_with("https://")
        || lower.starts_with("http://")
}

pub(crate) fn clamp_media_viewer_items(
    items: Vec<MediaViewerItemDto>,
    active_index: usize,
    max_items: usize,
) -> (Vec<MediaViewerItemDto>, usize) {
    let cap = max_items.max(1);
    let mut filtered: Vec<MediaViewerItemDto> = Vec::with_capacity(items.len().min(cap));
    let mut mapped_active: Option<usize> = None;
    let clamped_in_idx = if items.is_empty() {
        0
    } else {
        active_index.min(items.len() - 1)
    };

    for (idx, mut item) in items.into_iter().enumerate() {
        if !is_allowed_media_viewer_url(&item.url) {
            continue;
        }
        if let Some(ref thumb) = item.thumb_url {
            if !is_allowed_media_viewer_url(thumb) {
                item.thumb_url = None;
            }
        }
        if idx == clamped_in_idx {
            mapped_active = Some(filtered.len());
        }
        filtered.push(item);
    }

    if filtered.is_empty() {
        return (Vec::new(), 0);
    }

    let resolved_active = mapped_active.unwrap_or(0).min(filtered.len() - 1);
    if filtered.len() <= cap {
        return (filtered, resolved_active);
    }

    let half = cap / 2;
    let max_start = filtered.len() - cap;
    let start = resolved_active.saturating_sub(half).min(max_start);
    let end = start + cap;
    let sliced = filtered[start..end].to_vec();
    (sliced, resolved_active - start)
}

pub(crate) fn format_media_viewer_title(title: &str, index: usize, total: usize) -> String {
    let clean: String = title
        .trim()
        .chars()
        .filter(|ch| !ch.is_control())
        .take(80)
        .collect();
    let base = if clean.is_empty() {
        "Teza Media Viewer".to_string()
    } else {
        clean
    };
    if total > 1 {
        let shown = (index + 1).min(total);
        format!("{base} ({shown}/{total}) — Teza")
    } else if base == "Teza Media Viewer" {
        base
    } else {
        format!("{base} — Teza")
    }
}

pub(crate) fn compute_media_viewer_window_size(
    monitor_logical_w: Option<f64>,
    monitor_logical_h: Option<f64>,
) -> (f64, f64) {
    let w = match monitor_logical_w {
        Some(mw) if mw.is_finite() && mw > 0.0 => (mw * 0.78).clamp(860.0, 1280.0),
        _ => MEDIA_VIEWER_DEFAULT_WIDTH,
    };
    let h = match monitor_logical_h {
        Some(mh) if mh.is_finite() && mh > 0.0 => (mh * 0.80).clamp(620.0, 860.0),
        _ => MEDIA_VIEWER_DEFAULT_HEIGHT,
    };
    (w, h)
}

pub(crate) fn hide_and_clear_media_viewer(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.media_viewer.clear_state();
    }
    if let Some(win) = app.get_webview_window(MEDIA_VIEWER_WINDOW_LABEL) {
        let _ = win.set_always_on_top(false);
        let _ = app.emit_to(MEDIA_VIEWER_WINDOW_LABEL, "core://media-viewer-clear", ());
        let _ = win.hide();
    }
}

pub(crate) fn destroy_media_viewer_window(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.media_viewer.allow_destroy.store(true, Ordering::SeqCst);
        st.media_viewer.clear_state();
    }
    if let Some(win) = app.get_webview_window(MEDIA_VIEWER_WINDOW_LABEL) {
        let _ = win.set_always_on_top(false);
        let _ = app.emit_to(MEDIA_VIEWER_WINDOW_LABEL, "core://media-viewer-clear", ());
        let _ = win.close();
    } else if let Some(st) = app.try_state::<AppState>() {
        st.media_viewer.reset_destroy_flag();
    }
}

#[tauri::command]
pub(crate) async fn media_viewer_open(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<MediaViewerItemDto>,
    active_index: usize,
) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let is_authed = {
        let sess = state.session.lock().await;
        sess.is_authenticated()
    };
    if !is_authed {
        return Err("Bạn cần đăng nhập trước khi xem media.".into());
    }

    let (clamped_items, resolved_idx) =
        clamp_media_viewer_items(items, active_index, MEDIA_VIEWER_MAX_ITEMS);
    if clamped_items.is_empty() {
        return Err("Không có ảnh hoặc video hợp lệ để hiển thị.".into());
    }

    let window_title = format_media_viewer_title(
        &clamped_items[resolved_idx].title,
        resolved_idx,
        clamped_items.len(),
    );
    let always_on_top = state.media_viewer.always_on_top.load(Ordering::SeqCst);
    let dto = MediaViewerStateDto {
        items: clamped_items,
        active_index: resolved_idx,
        always_on_top,
    };

    state.media_viewer.reset_destroy_flag();
    state.media_viewer.set_state(dto.clone());

    if let Some(existing) = app.get_webview_window(MEDIA_VIEWER_WINDOW_LABEL) {
        let _ = existing.set_title(&window_title);
        let _ = existing.set_always_on_top(always_on_top);
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        let _ = app.emit_to(MEDIA_VIEWER_WINDOW_LABEL, "core://media-viewer-update", &dto);
        return Ok(());
    }

    let (mon_w, mon_h) = app
        .get_window("main")
        .and_then(|main_win| main_win.current_monitor().ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
        .map(|mon| {
            let scale = mon.scale_factor();
            let safe_scale = if scale > 0.0 { scale } else { 1.0 };
            let sz = mon.size();
            (
                Some(sz.width as f64 / safe_scale),
                Some(sz.height as f64 / safe_scale),
            )
        })
        .unwrap_or((None, None));
    let (win_w, win_h) = compute_media_viewer_window_size(mon_w, mon_h);

    let mut builder = WebviewWindowBuilder::new(
        &app,
        MEDIA_VIEWER_WINDOW_LABEL,
        WebviewUrl::App("index.html?view=media".into()),
    )
    .title(&window_title)
    .inner_size(win_w, win_h)
    .min_inner_size(MEDIA_VIEWER_MIN_WIDTH, MEDIA_VIEWER_MIN_HEIGHT)
    .resizable(true)
    .decorations(true)
    .background_color(tauri::window::Color(11, 14, 20, 255))
    .visible(true)
    .focused(true)
    .center();

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|e| e.to_string())?;
    }

    builder
        .build()
        .map_err(|e| format!("Không mở được cửa sổ xem media: {e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn media_viewer_get_state(
    state: State<'_, AppState>,
) -> Option<MediaViewerStateDto> {
    if state.passcode_locked.load(Ordering::Relaxed) {
        return None;
    }
    state.media_viewer.get_state()
}

#[tauri::command]
pub(crate) fn media_viewer_hide(app: AppHandle) {
    hide_and_clear_media_viewer(&app);
}

#[tauri::command]
pub(crate) fn media_viewer_set_always_on_top(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<bool, String> {
    state.media_viewer.set_always_on_top_flag(enabled);
    if let Some(win) = app.get_webview_window(MEDIA_VIEWER_WINDOW_LABEL) {
        win.set_always_on_top(enabled)
            .map_err(|e| format!("Không đổi được trạng thái ghim cửa sổ: {e}"))?;
    }
    Ok(enabled)
}

#[tauri::command]
pub(crate) fn media_viewer_set_title(
    app: AppHandle,
    title: String,
    index: usize,
    total: usize,
) {
    let formatted = format_media_viewer_title(&title, index, total);
    if let Some(win) = app.get_webview_window(MEDIA_VIEWER_WINDOW_LABEL) {
        let _ = win.set_title(&formatted);
    }
}

#[tauri::command]
pub(crate) fn media_viewer_jump_to_message(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let clean_tid = thread_id.trim().to_string();
    let clean_mid = msg_id.trim().to_string();
    if clean_mid.is_empty() {
        return Ok(());
    }
    if let Some(main_win) = app.get_window("main") {
        let _ = main_win.show();
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }
    crate::webview_memory::apply_main_window_active_memory_profile(&app);
    let _ = app.emit_to(
        "main",
        "core://media-viewer-jump",
        MediaViewerJumpPayload {
            thread_id: clean_tid,
            msg_id: clean_mid,
        },
    );
    Ok(())
}

#[tauri::command]
pub(crate) fn media_viewer_open_video_pip(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: MediaViewerPipPayload,
) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    if !is_allowed_media_viewer_video_url(&payload.url) {
        return Err("Đường dẫn video không hợp lệ.".into());
    }
    hide_and_clear_media_viewer(&app);
    if let Some(main_win) = app.get_window("main") {
        let _ = main_win.show();
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }
    crate::webview_memory::apply_main_window_active_memory_profile(&app);
    let _ = app.emit_to("main", "core://media-viewer-pip", payload);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_item(i: usize, url: &str) -> MediaViewerItemDto {
        MediaViewerItemDto {
            url: url.to_string(),
            title: format!("photo-{i}.jpg"),
            kind: Some("image".into()),
            thumb_url: None,
            preview_only: None,
            thread_id: Some("t1".into()),
            msg_id: Some(format!("m{i}")),
            initial_time: None,
        }
    }

    #[test]
    fn url_validation_accepts_media_schemes_and_rejects_unsafe_ones() {
        assert!(is_allowed_media_viewer_url("teza-media://localhost/img?u=1"));
        assert!(is_allowed_media_viewer_url("https://teza-media.localhost/img"));
        assert!(is_allowed_media_viewer_url("http://teza-media.localhost/img"));
        assert!(is_allowed_media_viewer_url("https://zdn.vn/a.jpg"));
        assert!(is_allowed_media_viewer_url("data:image/png;base64,AAAA"));
        assert!(!is_allowed_media_viewer_url(""));
        assert!(!is_allowed_media_viewer_url("javascript:alert(1)"));
        assert!(!is_allowed_media_viewer_url("file:///C:/Windows/win.ini"));
        assert!(!is_allowed_media_viewer_url("blob:http://localhost:1420/abc"));
    }

    #[test]
    fn clamp_items_filters_unsafe_urls_and_preserves_active_window() {
        let mut items = Vec::new();
        for i in 0..10 {
            let url = if i == 2 {
                "javascript:bad"
            } else {
                "https://zdn.vn/ok.jpg"
            };
            items.push(sample_item(i, url));
        }
        let (sliced, idx) = clamp_media_viewer_items(items, 5, 4);
        assert_eq!(sliced.len(), 4);
        assert_eq!(sliced[idx].msg_id.as_deref(), Some("m5"));
    }

    #[test]
    fn format_title_and_window_size_behave_cleanly() {
        assert_eq!(
            format_media_viewer_title("Report.png", 0, 1),
            "Report.png — Teza"
        );
        assert_eq!(
            format_media_viewer_title("Report.png", 2, 12),
            "Report.png (3/12) — Teza"
        );
        assert_eq!(format_media_viewer_title("   ", 0, 1), "Teza Media Viewer");

        let (w_fhd, h_fhd) = compute_media_viewer_window_size(Some(1920.0), Some(1080.0));
        assert_eq!((w_fhd, h_fhd), (1280.0, 860.0));

        let (w_small, h_small) = compute_media_viewer_window_size(Some(1366.0), Some(768.0));
        assert!((860.0..=1280.0).contains(&w_small));
        assert!((620.0..=860.0).contains(&h_small));

        let (w_def, h_def) = compute_media_viewer_window_size(None, None);
        assert_eq!((w_def, h_def), (MEDIA_VIEWER_DEFAULT_WIDTH, MEDIA_VIEWER_DEFAULT_HEIGHT));
    }

    #[test]
    fn media_viewer_dtos_serialize_camel_case_contract() {
        let dto = MediaViewerStateDto {
            items: vec![MediaViewerItemDto {
                url: "https://zdn.vn/1.jpg".into(),
                title: "Img".into(),
                kind: Some("image".into()),
                thumb_url: Some("https://zdn.vn/t.jpg".into()),
                preview_only: Some(true),
                thread_id: Some("t1".into()),
                msg_id: Some("m1".into()),
                initial_time: Some(12.5),
            }],
            active_index: 0,
            always_on_top: true,
        };
        let v = serde_json::to_value(&dto).unwrap();
        assert_eq!(v["activeIndex"], 0);
        assert_eq!(v["alwaysOnTop"], true);
        assert_eq!(v["items"][0]["thumbUrl"], "https://zdn.vn/t.jpg");
        assert_eq!(v["items"][0]["previewOnly"], true);
        assert_eq!(v["items"][0]["threadId"], "t1");
        assert_eq!(v["items"][0]["msgId"], "m1");
        assert_eq!(v["items"][0]["initialTime"], 12.5);
    }

    #[test]
    fn media_viewer_url_allowlist_blocks_svg_and_non_video_data_urls() {
        assert!(is_allowed_media_viewer_url("data:image/png;base64,AAAA"));
        assert!(is_allowed_media_viewer_url("teza-media://localhost/m?t=1"));
        assert!(!is_allowed_media_viewer_url("data:image/svg+xml;base64,PHN2Zz4="));
        assert!(!is_allowed_media_viewer_url("data:image/svg+xml,<svg/>"));
        assert!(!is_allowed_media_viewer_video_url("data:image/png;base64,AAAA"));
        assert!(is_allowed_media_viewer_video_url("teza-media://localhost/v?t=1"));
    }

    #[test]
    fn media_viewer_capability_allows_events_for_media_viewer_webview() {
        let raw = include_str!("../capabilities/media-viewer.json");
        let parsed: serde_json::Value = serde_json::from_str(raw).unwrap();
        let webviews = parsed["webviews"]
            .as_array()
            .expect("media-viewer capability must declare webviews");
        assert!(
            webviews
                .iter()
                .any(|v| v.as_str() == Some(MEDIA_VIEWER_WINDOW_LABEL)),
            "media-viewer capability must include {MEDIA_VIEWER_WINDOW_LABEL}"
        );
        let permissions = parsed["permissions"]
            .as_array()
            .expect("media-viewer capability must declare permissions");
        assert!(
            permissions
                .iter()
                .any(|v| v.as_str() == Some("core:default")),
            "media-viewer capability must include core:default for event listeners"
        );
    }
}
