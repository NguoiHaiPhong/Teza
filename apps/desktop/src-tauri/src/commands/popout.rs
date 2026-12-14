//! Detached multi-window chat ("pop-out") management.
//!
//! Allows users to open up to `MAX_CHAT_POPOUT_WINDOWS` independent OS chat windows
//! simultaneously (one deterministic window per `thread_id`), with clean lifecycle sync
//! across logout, passcode lock, app quit, and DragDrop allowlisting.

use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::runtime::AppState;

pub(crate) const CHAT_POPOUT_LABEL_PREFIX: &str = "chat-popout-";
pub(crate) const MAX_CHAT_POPOUT_WINDOWS: usize = 6;
const POPOUT_DEFAULT_WIDTH: f64 = 540.0;
const POPOUT_DEFAULT_HEIGHT: f64 = 680.0;
const POPOUT_MIN_WIDTH: f64 = 380.0;
const POPOUT_MIN_HEIGHT: f64 = 440.0;

pub(crate) fn is_chat_popout_label(label: &str) -> bool {
    label.starts_with(CHAT_POPOUT_LABEL_PREFIX)
}

fn fnv1a_64_hex(input: &str) -> String {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in input.as_bytes() {
        hash ^= *byte as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{hash:016x}")
}

/// Deterministic, Tauri-v2-safe window label for a conversation `thread_id`.
///
/// Re-opening the same `thread_id` maps to the exact same label so existing pop-out
/// windows are focused instead of duplicated.
pub(crate) fn chat_popout_window_label(thread_id: &str) -> String {
    let trimmed = thread_id.trim();
    let is_simple_safe = !trimmed.is_empty()
        && trimmed.len() <= 48
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    if is_simple_safe {
        format!("{CHAT_POPOUT_LABEL_PREFIX}{trimmed}")
    } else {
        let mut prefix = String::new();
        for ch in trimmed.chars() {
            if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' {
                prefix.push(ch);
                if prefix.len() >= 18 {
                    break;
                }
            }
        }
        let hash = fnv1a_64_hex(trimmed);
        if prefix.is_empty() {
            format!("{CHAT_POPOUT_LABEL_PREFIX}h-{hash}")
        } else {
            format!("{CHAT_POPOUT_LABEL_PREFIX}{prefix}-{hash}")
        }
    }
}

fn percent_encode_query_value(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.as_bytes() {
        let is_unreserved = byte.is_ascii_alphanumeric()
            || matches!(*byte, b'-' | b'_' | b'.' | b'~');
        if is_unreserved {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

pub(crate) fn build_chat_popout_url(thread_id: &str, title: Option<&str>) -> String {
    let mut url = format!(
        "index.html?view=chat&threadId={}",
        percent_encode_query_value(thread_id.trim())
    );
    if let Some(clean_title) = title.map(str::trim).filter(|s| !s.is_empty()) {
        // Cap query-param hint length so URL stays compact; full title refreshes from SQLite.
        let truncated: String = clean_title.chars().take(80).collect();
        url.push_str("&title=");
        url.push_str(&percent_encode_query_value(&truncated));
    }
    url
}

/// Immediately closes all open `chat-popout-*` windows (used on logout, passcode lock, and quit).
pub(crate) fn close_all_chat_popout_windows(app: &AppHandle) {
    for (label, win) in app.webview_windows() {
        if is_chat_popout_label(&label) {
            let _ = win.close();
        }
    }
}

#[tauri::command]
pub(crate) async fn open_chat_popout_window(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    title: Option<String>,
) -> Result<String, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let is_authed = {
        let sess = state.session.lock().await;
        sess.is_authenticated()
    };
    if !is_authed {
        return Err("Bạn cần đăng nhập trước khi mở cửa sổ chat riêng.".into());
    }

    let clean_tid = thread_id.trim();
    if clean_tid.is_empty() {
        return Err("Mã hội thoại không hợp lệ.".into());
    }

    let label = chat_popout_window_label(clean_tid);
    let clean_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let window_title = match &clean_title {
        Some(t) => format!("{t} — Teza"),
        None => "Teza".to_string(),
    };

    if let Some(existing) = app.get_webview_window(&label) {
        let _ = existing.set_title(&window_title);
        let _ = existing.show();
        let _ = existing.unminimize();
        let _ = existing.set_focus();
        return Ok(label);
    }

    let open_popout_count = app
        .webview_windows()
        .keys()
        .filter(|lbl| is_chat_popout_label(lbl))
        .count();
    if open_popout_count >= MAX_CHAT_POPOUT_WINDOWS {
        return Err(format!(
            "Đã mở tối đa {MAX_CHAT_POPOUT_WINDOWS} cửa sổ chat riêng cùng lúc. Hãy đóng bớt 1 cửa sổ để mở thêm."
        ));
    }

    let url = build_chat_popout_url(clean_tid, clean_title.as_deref());
    let mut builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App(url.into()))
        .title(&window_title)
        .inner_size(POPOUT_DEFAULT_WIDTH, POPOUT_DEFAULT_HEIGHT)
        .min_inner_size(POPOUT_MIN_WIDTH, POPOUT_MIN_HEIGHT)
        .resizable(true)
        .visible(true)
        .focused(true);

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon).map_err(|e| e.to_string())?;
    }

    // Cascade slightly relative to main window so multiple pop-out windows are immediately visible.
    let mut positioned = false;
    if let Some(main_win) = app.get_window("main") {
        if let (Ok(pos), Ok(scale)) = (main_win.outer_position(), main_win.scale_factor()) {
            let safe_scale = if scale > 0.0 { scale } else { 1.0 };
            let cascade = ((open_popout_count % MAX_CHAT_POPOUT_WINDOWS) as f64) * 30.0;
            let x = (pos.x as f64 / safe_scale) + 64.0 + cascade;
            let y = (pos.y as f64 / safe_scale) + 48.0 + cascade;
            builder = builder.position(x.max(16.0), y.max(16.0));
            positioned = true;
        }
    }
    if !positioned {
        builder = builder.center();
    }

    builder
        .build()
        .map_err(|e| format!("Không mở được cửa sổ chat riêng: {e}"))?;
    Ok(label)
}

#[tauri::command]
pub(crate) async fn focus_main_window_thread(
    app: AppHandle,
    thread_id: String,
) -> Result<(), String> {
    let clean_tid = thread_id.trim().to_string();
    if let Some(main_win) = app.get_window("main") {
        let _ = main_win.show();
        let _ = main_win.unminimize();
        let _ = main_win.set_focus();
    }
    if !clean_tid.is_empty() {
        let _ = app.emit_to("main", "core://open-thread", clean_tid);
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn list_open_chat_popout_windows(app: AppHandle) -> Vec<String> {
    let mut labels: Vec<String> = app
        .webview_windows()
        .keys()
        .filter(|lbl| is_chat_popout_label(lbl))
        .cloned()
        .collect();
    labels.sort();
    labels
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn popout_label_is_deterministic_and_tauri_safe() {
        let l1 = chat_popout_window_label("3948477506211801984");
        let l2 = chat_popout_window_label("3948477506211801984");
        assert_eq!(l1, l2);
        assert_eq!(l1, "chat-popout-3948477506211801984");
        assert!(is_chat_popout_label(&l1));
        assert!(!is_chat_popout_label("main"));
        assert!(!is_chat_popout_label("teza-notify"));

        // Special characters and long IDs always produce valid hashed labels
        let weird = chat_popout_window_label("grp:foo/bar?baz=1&x=2");
        assert!(is_chat_popout_label(&weird));
        assert!(weird
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-'));
        assert_ne!(
            chat_popout_window_label("grp:a/b"),
            chat_popout_window_label("grp:a_b")
        );
    }

    #[test]
    fn popout_url_encodes_thread_id_and_utf8_title() {
        let url = build_chat_popout_url("g_123+45", Some("Nhóm MTL & Phong"));
        assert!(url.starts_with("index.html?view=chat&threadId=g_123%2B45&title="));
        assert!(!url.contains(' '));
        assert!(!url.contains("Nhóm"));

        let no_title = build_chat_popout_url("u999", None);
        assert_eq!(no_title, "index.html?view=chat&threadId=u999");
    }
}
