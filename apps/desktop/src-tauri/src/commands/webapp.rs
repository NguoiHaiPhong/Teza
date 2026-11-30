//! Embedded WebApp child webviews, autofill vault commands, and safe external URL opening.

use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, WebviewBuilder, WebviewUrl};

use crate::file_dialog;
use crate::runtime::{chrono_now_ms, AppState};
use crate::webapp_accounts;

pub(crate) const WEBAPP_LABEL_PREFIX: &str = "teza-webapp-";
pub(crate) const WEBAPP_POPUP_COOLDOWN_MS: u64 = 1500;

pub(crate) fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

pub(crate) fn webapp_label(id: &str) -> String {
    let raw = id.trim();
    let hash = fnv1a_64(raw.as_bytes());
    let clean: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '-'
            }
        })
        .take(40)
        .collect();
    let trimmed = clean.trim_matches('-');
    if trimmed.is_empty() {
        format!("{WEBAPP_LABEL_PREFIX}app-{hash:016x}")
    } else {
        format!("{WEBAPP_LABEL_PREFIX}{trimmed}-{hash:016x}")
    }
}

pub(crate) fn try_acquire_popup_slot(last_popup_ms: &AtomicU64, now_ms: u64, cooldown_ms: u64) -> bool {
    let clamped_now = now_ms.max(1);
    let mut prev = last_popup_ms.load(Ordering::Acquire);
    loop {
        if prev != 0 && clamped_now.saturating_sub(prev) < cooldown_ms {
            return false;
        }
        match last_popup_ms.compare_exchange_weak(
            prev,
            clamped_now,
            Ordering::AcqRel,
            Ordering::Acquire,
        ) {
            Ok(_) => return true,
            Err(actual) => prev = actual,
        }
    }
}

pub(crate) fn validate_web_url(raw: &str) -> Result<tauri::Url, String> {
    webapp_accounts::validate_web_url(raw)
}

pub(crate) fn hide_all_webapp_children(app: &AppHandle) {
    if let Some(st) = app.try_state::<AppState>() {
        st.webapp_epoch.fetch_add(1, Ordering::SeqCst);
    }
    for (label, wv) in app.webviews() {
        if label.starts_with(WEBAPP_LABEL_PREFIX) {
            let _ = wv.hide();
        }
    }
}

pub(crate) fn validate_webapp_bounds(x: f64, y: f64, width: f64, height: f64) -> Result<(f64, f64), String> {
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return Err("Tọa độ hoặc kích thước khung Web App không hợp lệ".into());
    }
    Ok((width.max(120.0), height.max(120.0)))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn webapp_open(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    url: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let parsed = validate_web_url(&url)?;
    let (safe_w, safe_h) = validate_webapp_bounds(x, y, width, height)?;
    let label = webapp_label(&id);
    let parsed_url_str = parsed.as_str().to_string();

    let my_epoch = state.webapp_epoch.fetch_add(1, Ordering::SeqCst) + 1;
    let _op = state.webapp_op_lock.lock().await;

    if state.webapp_epoch.load(Ordering::SeqCst) != my_epoch {
        return Ok(());
    }

    for (existing_label, wv) in app.webviews() {
        if existing_label.starts_with(WEBAPP_LABEL_PREFIX) && existing_label != label {
            let _ = wv.hide();
        }
    }

    if let Some(wv) = app.get_webview(&label) {
        let url_changed = {
            let mut urls = state.webapp_base_urls.lock().await;
            let changed = urls.get(&label).map(String::as_str) != Some(parsed_url_str.as_str());
            if changed {
                urls.insert(label.clone(), parsed_url_str);
            }
            changed
        };
        if url_changed {
            wv.navigate(parsed).map_err(|e| e.to_string())?;
        }
        wv.set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        wv.set_size(LogicalSize::new(safe_w, safe_h))
            .map_err(|e| e.to_string())?;
        if state.webapp_epoch.load(Ordering::SeqCst) != my_epoch {
            let _ = wv.hide();
            return Ok(());
        }
        wv.show().map_err(|e| e.to_string())?;
        return Ok(());
    }

    // Use `get_window("main")` instead of `get_webview_window("main")`:
    // in Tauri v2, `get_webview_window` returns `None` as soon as a window owns
    // any child webview (`is_webview_window()` requires all webviews to share the window label).
    let parent_window = app
        .get_window("main")
        .ok_or_else(|| "Không tìm thấy cửa sổ chính".to_string())?;
    let app_for_new_win = app.clone();
    let label_for_new_win = label.clone();
    let popup_ts_for_new_win = state.webapp_last_popup_ms.clone();
    let app_for_load = app.clone();
    let label_for_load = label.clone();
    let app_id_for_load = id.trim().to_string();
    let accounts_for_load = state.webapp_accounts.clone();
    let builder = WebviewBuilder::new(&label, WebviewUrl::External(parsed))
        .on_navigation(|target_url| {
            matches!(target_url.scheme(), "http" | "https")
                && !webapp_accounts::is_forbidden_internal_webview_url(target_url)
        })
        .on_new_window(move |target_url, features| {
            if !matches!(target_url.scheme(), "http" | "https")
                || webapp_accounts::is_forbidden_internal_webview_url(&target_url)
            {
                return tauri::webview::NewWindowResponse::Deny;
            }
            // Keep sized popups (e.g., OAuth dialogs that rely on window.opener) working normally,
            // while rate-limiting native popups so malicious pages cannot popup-bomb.
            if features.size().is_some() {
                let now = chrono_now_ms().max(1) as u64;
                if try_acquire_popup_slot(&popup_ts_for_new_win, now, WEBAPP_POPUP_COOLDOWN_MS) {
                    return tauri::webview::NewWindowResponse::Allow;
                }
                return tauri::webview::NewWindowResponse::Deny;
            }
            // Navigate standard `target="_blank"` / unsized `window.open` links inside this Web App.
            let nav_app = app_for_new_win.clone();
            let nav_label = label_for_new_win.clone();
            tauri::async_runtime::spawn(async move {
                if let Some(wv) = nav_app.get_webview(&nav_label) {
                    let _ = wv.navigate(target_url);
                }
            });
            tauri::webview::NewWindowResponse::Deny
        })
        .on_page_load(move |_wv, payload| {
            if payload.event() != tauri::webview::PageLoadEvent::Finished {
                return;
            }
            if webapp_accounts::is_forbidden_internal_webview_url(payload.url()) {
                return;
            }
            let Ok(loaded_origin) = webapp_accounts::canonical_origin_from_url(payload.url())
            else {
                return;
            };
            let nav_app = app_for_load.clone();
            let nav_label = label_for_load.clone();
            let nav_app_id = app_id_for_load.clone();
            let accounts = accounts_for_load.clone();
            tauri::async_runtime::spawn(async move {
                let creds = {
                    let store = accounts.lock().await;
                    match store.resolve_autofill_for_page(&nav_app_id, &loaded_origin) {
                        Ok(Some(c)) => c,
                        _ => return,
                    }
                };
                tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                let Some(wv) = nav_app.get_webview(&nav_label) else {
                    return;
                };
                let Ok(current_url) = wv.url() else {
                    return;
                };
                if webapp_accounts::verify_origin_matches(&creds.origin, &current_url).is_err() {
                    return;
                }
                if let Ok(script) = webapp_accounts::build_page_load_autofill_script(
                    &creds.username,
                    &creds.password,
                    &creds.origin,
                ) {
                    let _ = wv.eval(&script);
                }
            });
        });
    let child_wv = parent_window
        .add_child(
            builder,
            LogicalPosition::new(x, y),
            LogicalSize::new(safe_w, safe_h),
        )
        .map_err(|e| format!("Không thể nhúng Web App: {e}"))?;

    state
        .webapp_base_urls
        .lock()
        .await
        .insert(label, parsed_url_str);

    #[cfg(windows)]
    webapp_accounts::enable_webview2_password_autosave(&child_wv);

    if state.webapp_epoch.load(Ordering::SeqCst) != my_epoch {
        let _ = child_wv.hide();
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_accounts_list(
    state: State<'_, AppState>,
    app_id: Option<String>,
    origin: Option<String>,
) -> Result<Vec<webapp_accounts::WebAppAccountDto>, String> {
    let store = state.webapp_accounts.lock().await;
    Ok(store.list(app_id.as_deref(), origin.as_deref()))
}

#[tauri::command]
pub(crate) async fn webapp_accounts_save(
    state: State<'_, AppState>,
    input: webapp_accounts::WebAppAccountInput,
) -> Result<webapp_accounts::WebAppAccountDto, String> {
    let mut store = state.webapp_accounts.lock().await;
    store.save(input)
}

#[tauri::command]
pub(crate) async fn webapp_accounts_delete(state: State<'_, AppState>, id: String) -> Result<(), String> {
    let mut store = state.webapp_accounts.lock().await;
    store.delete(&id)
}

#[tauri::command]
pub(crate) async fn webapp_account_fill(
    app: AppHandle,
    state: State<'_, AppState>,
    app_id: String,
    account_id: String,
    submit: Option<bool>,
) -> Result<(), String> {
    let creds = {
        let store = state.webapp_accounts.lock().await;
        store.resolve_credentials(&account_id)?
    };
    if creds.app_id != app_id.trim() {
        return Err("Tài khoản đã lưu không thuộc Web App hiện tại".into());
    }
    let label = webapp_label(&app_id);
    let wv = app
        .get_webview(&label)
        .ok_or_else(|| "Web App chưa được mở để điền tài khoản".to_string())?;
    let current_url = wv
        .url()
        .map_err(|e| format!("Không đọc được URL hiện tại của Web App: {e}"))?;
    webapp_accounts::verify_origin_matches(&creds.origin, &current_url)?;
    let script = webapp_accounts::build_autofill_script(
        &creds.username,
        &creds.password,
        &creds.origin,
        submit.unwrap_or(false),
    )?;
    wv.eval(&script)
        .map_err(|e| format!("Không thể điền thông tin đăng nhập: {e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_set_bounds(
    app: AppHandle,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (safe_w, safe_h) = validate_webapp_bounds(x, y, width, height)?;
    let label = webapp_label(&id);
    if let Some(wv) = app.get_webview(&label) {
        wv.set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        wv.set_size(LogicalSize::new(safe_w, safe_h))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_hide_all(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.webapp_epoch.fetch_add(1, Ordering::SeqCst);
    let _op = state.webapp_op_lock.lock().await;
    for (label, wv) in app.webviews() {
        if label.starts_with(WEBAPP_LABEL_PREFIX) {
            let _ = wv.hide();
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_close(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let _op = state.webapp_op_lock.lock().await;
    let label = webapp_label(&id);
    state.webapp_base_urls.lock().await.remove(&label);
    if let Some(wv) = app.get_webview(&label) {
        state.webapp_epoch.fetch_add(1, Ordering::SeqCst);
        wv.close().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_navigate(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    action: String,
    url: Option<String>,
) -> Result<(), String> {
    let _op = state.webapp_op_lock.lock().await;
    let label = webapp_label(&id);
    let Some(wv) = app.get_webview(&label) else {
        return Ok(());
    };
    match action.as_str() {
        "back" => {
            let _ = wv.eval("window.history.back()");
        }
        "forward" => {
            let _ = wv.eval("window.history.forward()");
        }
        "reload" => {
            wv.reload().map_err(|e| e.to_string())?;
        }
        "home" => {
            if let Some(target_url) = url {
                let parsed = validate_web_url(&target_url)?;
                wv.navigate(parsed).map_err(|e| e.to_string())?;
            }
        }
        _ => {}
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn open_external_url(url: String) -> Result<(), String> {
    let parsed = validate_web_url(&url)?;
    let target = parsed.as_str().to_string();
    tokio::task::spawn_blocking(move || file_dialog::open_url_with_shell(&target))
        .await
        .map_err(|e| format!("Không mở được trình duyệt: {e}"))?
}
