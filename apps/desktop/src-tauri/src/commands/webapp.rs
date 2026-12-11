//! Embedded WebApp child webviews, autofill vault commands, and safe external URL opening.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};

use tauri::{AppHandle, LogicalPosition, LogicalSize, Manager, State, WebviewBuilder, WebviewUrl};

use crate::file_dialog;
use crate::runtime::{chrono_now_ms, AppState};
use crate::webapp_accounts;

pub(crate) const WEBAPP_LABEL_PREFIX: &str = "teza-webapp-";
pub(crate) const WEBAPP_POPUP_COOLDOWN_MS: u64 = 1500;
/// Maximum number of warm child WebView2 instances kept resident in memory simultaneously.
pub(crate) const MAX_WARM_WEBAPPS: usize = 3;
/// Idle hidden child WebView2 instances older than 10 minutes are auto-suspended (closed) to reclaim RAM.
pub(crate) const WEBAPP_IDLE_TTL_MS: u64 = 10 * 60 * 1000;
pub(crate) const WEBAPP_IDLE_SWEEP_INTERVAL_SECS: u64 = 60;

/// Pure deterministic LRU + idle-TTL eviction planner for warm child WebView2 instances.
///
/// Rules:
/// - `protected_label` (the currently active/visible WebApp) is NEVER evicted.
/// - Any non-protected WebApp whose idle age `now_ms - last_used_ms >= idle_ttl_ms` is evicted.
/// - If the remaining warm count still exceeds `max_warm`, the least-recently-used non-protected
///   WebApps are evicted oldest-first (ties broken lexicographically by label) until `<= max_warm`.
pub(crate) fn select_lru_eviction_victims(
    last_used_ms: &HashMap<String, u64>,
    protected_label: Option<&str>,
    max_warm: usize,
    now_ms: u64,
    idle_ttl_ms: u64,
) -> Vec<String> {
    let mut victims: Vec<String> = Vec::new();
    let mut survivors: Vec<(&String, u64)> = Vec::new();

    for (label, &ts) in last_used_ms {
        let is_protected = protected_label == Some(label.as_str());
        if !is_protected && idle_ttl_ms > 0 && now_ms.saturating_sub(ts) >= idle_ttl_ms {
            victims.push(label.clone());
        } else {
            survivors.push((label, ts));
        }
    }

    if survivors.len() > max_warm {
        let mut evictable: Vec<(&String, u64)> = survivors
            .iter()
            .copied()
            .filter(|(label, _)| protected_label != Some(label.as_str()))
            .collect();
        evictable.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(b.0)));

        let excess = survivors.len() - max_warm;
        for (label, _) in evictable.into_iter().take(excess) {
            victims.push(label.clone());
        }
    }

    victims.sort();
    victims.dedup();
    victims
}

async fn evict_lru_webapps_locked(
    app: &AppHandle,
    state: &AppState,
    protected_label: Option<&str>,
    now_ms: u64,
) {
    let victims = {
        let map = state.webapp_last_used_ms.lock().await;
        select_lru_eviction_victims(
            &map,
            protected_label,
            MAX_WARM_WEBAPPS,
            now_ms,
            WEBAPP_IDLE_TTL_MS,
        )
    };
    if victims.is_empty() {
        return;
    }

    let mut urls = state.webapp_base_urls.lock().await;
    let mut lru = state.webapp_last_used_ms.lock().await;
    for label in victims {
        if protected_label == Some(label.as_str()) {
            continue;
        }
        urls.remove(&label);
        lru.remove(&label);
        if let Some(wv) = app.get_webview(&label) {
            let _ = wv.close();
        }
    }
}

/// Periodic background sweeper called from `lib.rs` setup to auto-suspend idle hidden WebApps.
pub(crate) async fn sweep_idle_webapps(app: &AppHandle, state: &AppState) {
    let _op = state.webapp_op_lock.lock().await;
    let active = state.webapp_active_label.lock().await.clone();
    let now = chrono_now_ms().max(1) as u64;
    evict_lru_webapps_locked(app, state, active.as_deref(), now).await;
}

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
        if let Ok(mut active) = st.webapp_active_label.try_lock() {
            *active = None;
        }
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
        let now_ms = chrono_now_ms().max(1) as u64;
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
        state
            .webapp_last_used_ms
            .lock()
            .await
            .insert(label.clone(), now_ms);
        *state.webapp_active_label.lock().await = Some(label.clone());
        evict_lru_webapps_locked(&app, &state, Some(&label), now_ms).await;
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

    let now_ms = chrono_now_ms().max(1) as u64;
    state
        .webapp_base_urls
        .lock()
        .await
        .insert(label.clone(), parsed_url_str);
    state
        .webapp_last_used_ms
        .lock()
        .await
        .insert(label.clone(), now_ms);
    *state.webapp_active_label.lock().await = Some(label.clone());

    #[cfg(windows)]
    webapp_accounts::enable_webview2_password_autosave(&child_wv);

    if state.webapp_epoch.load(Ordering::SeqCst) != my_epoch {
        let _ = child_wv.hide();
        *state.webapp_active_label.lock().await = None;
    }
    evict_lru_webapps_locked(&app, &state, Some(&label), now_ms).await;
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
    state: State<'_, AppState>,
    id: String,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) -> Result<(), String> {
    let (safe_w, safe_h) = validate_webapp_bounds(x, y, width, height)?;
    let _op = state.webapp_op_lock.lock().await;
    let label = webapp_label(&id);
    if let Some(wv) = app.get_webview(&label) {
        wv.set_position(LogicalPosition::new(x, y))
            .map_err(|e| e.to_string())?;
        wv.set_size(LogicalSize::new(safe_w, safe_h))
            .map_err(|e| e.to_string())?;
        if app.get_webview(&label).is_some() {
            let now_ms = chrono_now_ms().max(1) as u64;
            state.webapp_last_used_ms.lock().await.insert(label, now_ms);
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn webapp_hide_all(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.webapp_epoch.fetch_add(1, Ordering::SeqCst);
    let _op = state.webapp_op_lock.lock().await;
    *state.webapp_active_label.lock().await = None;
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
    state.webapp_last_used_ms.lock().await.remove(&label);
    {
        let mut active = state.webapp_active_label.lock().await;
        if active.as_deref() == Some(label.as_str()) {
            *active = None;
        }
    }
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
    let now_ms = chrono_now_ms().max(1) as u64;
    state
        .webapp_last_used_ms
        .lock()
        .await
        .insert(label, now_ms);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn webapp_lru_evicts_least_recently_used_above_capacity_and_protects_active() {
        let mut lru = HashMap::new();
        lru.insert("w1".to_string(), 1_000);
        lru.insert("w2".to_string(), 2_000);
        lru.insert("w3".to_string(), 3_000);

        // At capacity (3 == MAX_WARM_WEBAPPS) with fresh timestamps -> evict nothing
        assert!(select_lru_eviction_victims(&lru, Some("w3"), MAX_WARM_WEBAPPS, 4_000, WEBAPP_IDLE_TTL_MS).is_empty());

        // Adding 4th webview -> evicts w1 (oldest)
        lru.insert("w4".to_string(), 4_000);
        assert_eq!(
            select_lru_eviction_victims(&lru, Some("w4"), MAX_WARM_WEBAPPS, 4_000, WEBAPP_IDLE_TTL_MS),
            vec!["w1".to_string()]
        );

        // Re-touching w1 makes w2 the LRU victim
        lru.insert("w1".to_string(), 5_000);
        assert_eq!(
            select_lru_eviction_victims(&lru, Some("w4"), MAX_WARM_WEBAPPS, 5_000, WEBAPP_IDLE_TTL_MS),
            vec!["w2".to_string()]
        );

        // Even if active webview has the oldest timestamp, it is NEVER evicted
        lru.insert("w4".to_string(), 100);
        let victims = select_lru_eviction_victims(&lru, Some("w4"), MAX_WARM_WEBAPPS, 5_000, WEBAPP_IDLE_TTL_MS);
        assert!(!victims.contains(&"w4".to_string()));
        assert_eq!(victims, vec!["w2".to_string()]);
    }

    #[test]
    fn webapp_idle_ttl_auto_suspends_hidden_tabs_without_evicting_active() {
        let mut lru = HashMap::new();
        let t0 = 1_000_000u64;
        lru.insert("active".to_string(), t0);
        lru.insert("stale_1".to_string(), t0);
        lru.insert("fresh".to_string(), t0 + WEBAPP_IDLE_TTL_MS - 10_000);

        let now = t0 + WEBAPP_IDLE_TTL_MS + 1;
        // `active` is protected even though it exceeded TTL; `stale_1` is suspended; `fresh` stays warm.
        assert_eq!(
            select_lru_eviction_victims(&lru, Some("active"), MAX_WARM_WEBAPPS, now, WEBAPP_IDLE_TTL_MS),
            vec!["stale_1".to_string()]
        );

        // When no webview is active (user returned to Chat), both `active` and `stale_1` expire.
        assert_eq!(
            select_lru_eviction_victims(&lru, None, MAX_WARM_WEBAPPS, now, WEBAPP_IDLE_TTL_MS),
            vec!["active".to_string(), "stale_1".to_string()]
        );
    }
}
