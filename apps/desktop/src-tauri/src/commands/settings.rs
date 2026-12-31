use std::sync::atomic::Ordering;

use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::UpdaterExt;
use zalo_core::ai::{
    ai_translate_batch_with_relay, ai_translate_text_with_tone_and_relay, check_ai_relay_policy,
    AiBackend, AiOperation,
};
use zalo_core::chat::profile_settings;
use zalo_core::chat::ZaloPrivacySettingsDto;
use zalo_core::relay::{RelayConfigSummary, RelayConfigUpdate, RelayMode};
use zalo_core::store::{ApiAuditLogDto, ApiClientDto, CreatedApiClientDto};
use zalo_core::translate::{
    check_translate_relay_policy, classify_skip_reason, classify_skip_reason_for_mode,
    is_static_non_translatable, normalize_lang_base_code, provider_name,
    translate_api_only_with_relay, TranslateConfigSummary, TranslateConfigUpdate,
    TranslateDetectMode, TranslateInputItem, TranslateProvider, TranslationResult,
};

use crate::commands::ai::cancel_all_ai_tokens;
use crate::commands::chat::{ensure_not_passcode_locked, merge_refreshed_server_info};
use crate::commands::webapp::hide_all_webapp_children;
use crate::local_api;
use crate::notify_popup;
use crate::runtime::{
    ensure_ws_worker, extract_invoke_body_bytes, graceful_shutdown_services,
    reset_graceful_shutdown_flag, restart_ws_worker, webview_window_hwnd, AppState,
    NotifyToastPayload,
};
use crate::{clipboard, screen_shake, screenshot};

#[tauri::command]
pub(crate) async fn notify_show_popup(
    app: AppHandle,
    state: State<'_, AppState>,
    payload: NotifyToastPayload,
) -> Result<(), String> {
    state.notify_popup.show_popup(&app, payload).await
}

#[tauri::command]
pub(crate) async fn buzz_shake_screen() -> Result<(), String> {
    screen_shake::trigger_screen_shake()
}

#[tauri::command]
pub(crate) async fn notify_get_current(state: State<'_, AppState>) -> Result<Option<NotifyToastPayload>, String> {
    Ok(state.notify_popup.get_current().await)
}

#[tauri::command]
pub(crate) async fn notify_get_stack(
    state: State<'_, AppState>,
) -> Result<notify_popup::NotifyPopupStackState, String> {
    Ok(state.notify_popup.get_stack().await)
}

#[tauri::command]
pub(crate) async fn notify_dismiss(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: Option<String>,
) -> Result<(), String> {
    state.notify_popup.dismiss_popup(&app, item_id).await
}

#[tauri::command]
pub(crate) async fn notify_dismiss_thread(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    state.notify_popup.dismiss_thread(&app, thread_id).await
}

#[tauri::command]
pub(crate) async fn notify_click(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    item_id: Option<String>,
) -> Result<(), String> {
    state.notify_popup.click_popup(&app, thread_id, item_id).await
}

#[tauri::command]
pub(crate) async fn notify_set_hover(
    app: AppHandle,
    state: State<'_, AppState>,
    hovering: bool,
) -> Result<(), String> {
    state.notify_popup.set_hover(&app, hovering).await
}

#[tauri::command]
pub(crate) async fn notify_set_max_visible(
    app: AppHandle,
    state: State<'_, AppState>,
    max_visible: usize,
) -> Result<(), String> {
    state.notify_popup.set_max_visible(&app, max_visible).await
}

#[tauri::command]
pub(crate) async fn app_get_keep_recalled_messages(state: State<'_, AppState>) -> Result<bool, String> {
    let store = state.store.lock().await;
    Ok(store.get_keep_recalled_messages())
}

#[tauri::command]
pub(crate) async fn app_set_keep_recalled_messages(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<bool, String> {
    let store = state.store.lock().await;
    store
        .set_keep_recalled_messages(enabled)
        .map_err(|e| e.to_string())?;
    Ok(enabled)
}

pub(crate) const MAX_TRANSLATE_BATCH_ITEMS: usize = 200;
pub(crate) const MAX_DRAFT_TRANSLATE_CHARS: usize = 4000;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub(crate) struct DraftTranslationResult {
    pub translated_text: String,
    pub detected_source_lang: Option<String>,
    pub provider: String,
}

pub(crate) fn validate_translate_batch_len(len: usize) -> Result<(), String> {
    if len > MAX_TRANSLATE_BATCH_ITEMS {
        return Err(format!(
            "Số lượng tin nhắn cần dịch vượt quá giới hạn tối đa ({MAX_TRANSLATE_BATCH_ITEMS} tin nhắn mỗi lượt)"
        ));
    }
    Ok(())
}

pub(crate) fn validate_draft_translate_len(text: &str) -> Result<(), String> {
    if text.chars().count() > MAX_DRAFT_TRANSLATE_CHARS {
        return Err(format!(
            "Nội dung cần dịch vượt quá giới hạn tối đa ({MAX_DRAFT_TRANSLATE_CHARS} ký tự)"
        ));
    }
    Ok(())
}

fn strip_draft_placeholders(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i..].starts_with(b"[[TZ") {
            let mut j = i + 4;
            let digit_start = j;
            while j < bytes.len() && bytes[j].is_ascii_digit() {
                j += 1;
            }
            if j > digit_start && bytes[j..].starts_with(b"]]") {
                out.push(' ');
                i = j + 2;
                continue;
            }
        }
        if let Some(ch) = text[i..].chars().next() {
            out.push(ch);
            i += ch.len_utf8();
        } else {
            break;
        }
    }
    out
}

pub(crate) fn is_draft_non_translatable(text: &str, target_lang: &str) -> bool {
    if is_static_non_translatable(text) {
        return true;
    }
    let stripped = strip_draft_placeholders(text);
    if stripped.trim().is_empty() {
        return true;
    }
    if stripped.chars().any(|c| !c.is_ascii() && c.is_alphabetic()) {
        return false;
    }
    classify_skip_reason_for_mode(&stripped, target_lang, TranslateDetectMode::ApiCache)
        == Some("non_linguistic")
}

#[tauri::command]
pub(crate) async fn translate_get_config(state: State<'_, AppState>) -> Result<TranslateConfigSummary, String> {
    let cfg = state.translate_cfg.lock().await;
    Ok(cfg.summary())
}

#[tauri::command]
pub(crate) async fn translate_save_config(
    state: State<'_, AppState>,
    update: TranslateConfigUpdate,
) -> Result<TranslateConfigSummary, String> {
    let mut cfg = state.translate_cfg.lock().await;
    let mut staged = cfg.clone();
    staged.apply_update(update);
    staged
        .save_to_file(&state.paths.translate_file())
        .map_err(|e| format!("Không lưu được cấu hình dịch: {e}"))?;
    *cfg = staged;
    Ok(cfg.summary())
}

#[tauri::command]
pub(crate) async fn translate_messages(
    state: State<'_, AppState>,
    items: Vec<TranslateInputItem>,
    target_lang: Option<String>,
    provider: Option<TranslateProvider>,
    force_refresh: Option<bool>,
) -> Result<Vec<TranslationResult>, String> {
    validate_translate_batch_len(items.len())?;
    let cfg = state.translate_cfg.lock().await.clone();
    let relay = state.relay_cfg.lock().await.clone();
    let eff_provider = provider.unwrap_or(cfg.provider);
    check_translate_relay_policy(eff_provider, &relay).map_err(|e| e.to_string())?;
    let eff_target = target_lang
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(cfg.target_lang.as_str())
        .to_ascii_uppercase();
    let target_base = normalize_lang_base_code(&eff_target);
    let force = force_refresh.unwrap_or(false);

    let mut results: Vec<TranslationResult> = Vec::with_capacity(items.len());
    let mut check_cache: Vec<TranslateInputItem> = Vec::new();
    for it in items {
        let skip = if force {
            is_static_non_translatable(&it.text)
        } else {
            classify_skip_reason_for_mode(&it.text, &eff_target, TranslateDetectMode::ApiCache)
                == Some("non_linguistic")
        };
        if skip {
            results.push(TranslationResult {
                msg_id: it.msg_id,
                translated_text: it.text,
                detected_source_lang: None,
                skipped: true,
            });
        } else {
            check_cache.push(it);
        }
    }

    if check_cache.is_empty() {
        return Ok(results);
    }

    let after_cache: Vec<TranslateInputItem> = if !force {
        let pairs: Vec<(String, String)> = check_cache
            .iter()
            .map(|it| (it.msg_id.clone(), it.text.clone()))
            .collect();
        let cached = {
            let store = state.store.lock().await;
            store
                .get_cached_translations(&pairs, &eff_target)
                .unwrap_or_default()
        };
        let mut misses = Vec::new();
        for it in check_cache {
            if let Some(hit) = cached.get(&it.msg_id) {
                results.push(hit.clone());
            } else {
                misses.push(it);
            }
        }
        misses
    } else {
        check_cache
    };

    if after_cache.is_empty() {
        return Ok(results);
    }

    let api_items: Vec<TranslateInputItem> =
        if !force && cfg.detect_mode == TranslateDetectMode::LocalSmartSkip {
            let mut rest = Vec::new();
            for it in after_cache {
                if classify_skip_reason(&it.text, &eff_target) == Some("same_language") {
                    results.push(TranslationResult {
                        msg_id: it.msg_id,
                        translated_text: it.text,
                        detected_source_lang: Some(target_base.clone()),
                        skipped: true,
                    });
                } else {
                    rest.push(it);
                }
            }
            rest
        } else {
            after_cache
        };

    if api_items.is_empty() {
        return Ok(results);
    }

    let orig_by_id: std::collections::HashMap<String, String> = api_items
        .iter()
        .map(|it| (it.msg_id.clone(), it.text.clone()))
        .collect();
    let api_res = match eff_provider {
        TranslateProvider::Ai => {
            let ai_cfg = state.ai_config.lock().await.clone();
            if !ai_cfg.enabled {
                return Err(
                    "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi dùng dịch bằng AI."
                        .into(),
                );
            }
            if ai_cfg.backend == AiBackend::Zeroclaw
                && state.zeroclaw_installing.load(Ordering::SeqCst)
            {
                return Err(
                    "Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục."
                        .into(),
                );
            }
            if ai_cfg.backend == AiBackend::Antigravity
                && state.antigravity_installing.load(Ordering::SeqCst)
            {
                return Err(
                    "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục."
                        .into(),
                );
            }
            check_ai_relay_policy(&ai_cfg, &relay, AiOperation::Translate)
                .map_err(|e| e.to_string())?;
            ai_translate_batch_with_relay(
                &ai_cfg,
                &relay,
                Some(&state.paths.root),
                &api_items,
                &eff_target,
            )
            .await
            .map_err(|e| e.to_string())?
        }
        TranslateProvider::Deepl => translate_api_only_with_relay(
            &cfg,
            &relay,
            &api_items,
            Some(&eff_target),
            Some(eff_provider),
        )
        .await
        .map_err(|e| e.to_string())?,
    };

    let to_persist: Vec<(String, String, TranslationResult)> = api_res
        .iter()
        .filter_map(|tr| {
            if tr.translated_text.trim().is_empty() && !tr.skipped {
                return None;
            }
            orig_by_id
                .get(&tr.msg_id)
                .map(|orig| (tr.msg_id.clone(), orig.clone(), tr.clone()))
        })
        .collect();
    if !to_persist.is_empty() {
        let mut store = state.store.lock().await;
        let _ = store.upsert_cached_translations(
            &to_persist,
            &eff_target,
            provider_name(eff_provider),
        );
    }

    results.extend(api_res);
    Ok(results)
}

#[tauri::command]
pub(crate) async fn translate_draft_text(
    state: State<'_, AppState>,
    text: String,
    target_lang: String,
    provider: Option<TranslateProvider>,
) -> Result<DraftTranslationResult, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    validate_draft_translate_len(&text)?;
    let cfg = state.translate_cfg.lock().await.clone();
    let relay = state.relay_cfg.lock().await.clone();
    let eff_provider = provider.unwrap_or(cfg.provider);
    check_translate_relay_policy(eff_provider, &relay).map_err(|e| e.to_string())?;

    let eff_target = {
        let trimmed = target_lang.trim();
        if trimmed.is_empty() {
            cfg.target_lang.trim().to_ascii_uppercase()
        } else {
            trimmed.to_ascii_uppercase()
        }
    };
    let provider_label = provider_name(eff_provider).to_string();

    if is_draft_non_translatable(&text, &eff_target) {
        return Ok(DraftTranslationResult {
            translated_text: text,
            detected_source_lang: None,
            provider: provider_label,
        });
    }

    let (translated_text, detected_source_lang) = match eff_provider {
        TranslateProvider::Ai => {
            let ai_cfg = state.ai_config.lock().await.clone();
            if !ai_cfg.enabled {
                return Err(
                    "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi dùng dịch bằng AI."
                        .into(),
                );
            }
            if ai_cfg.backend == AiBackend::Zeroclaw
                && state.zeroclaw_installing.load(Ordering::SeqCst)
            {
                return Err(
                    "Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục."
                        .into(),
                );
            }
            if ai_cfg.backend == AiBackend::Antigravity
                && state.antigravity_installing.load(Ordering::SeqCst)
            {
                return Err(
                    "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục."
                        .into(),
                );
            }
            check_ai_relay_policy(&ai_cfg, &relay, AiOperation::Translate)
                .map_err(|e| e.to_string())?;
            ensure_not_passcode_locked(&state.passcode_locked)?;
            let translated = ai_translate_text_with_tone_and_relay(
                &ai_cfg,
                &relay,
                Some(&state.paths.root),
                &text,
                &eff_target,
                None,
            )
            .await
            .map_err(|e| e.to_string())?;
            (
                if translated.trim().is_empty() {
                    text
                } else {
                    translated
                },
                None,
            )
        }
        TranslateProvider::Deepl => {
            let item = TranslateInputItem {
                msg_id: "draft".to_string(),
                text: text.clone(),
            };
            ensure_not_passcode_locked(&state.passcode_locked)?;
            let api_res = translate_api_only_with_relay(
                &cfg,
                &relay,
                &[item],
                Some(&eff_target),
                Some(eff_provider),
            )
            .await
            .map_err(|e| e.to_string())?;

            match api_res.into_iter().next() {
                Some(tr) => (
                    if tr.translated_text.trim().is_empty() {
                        text
                    } else {
                        tr.translated_text
                    },
                    tr.detected_source_lang,
                ),
                None => (text, None),
            }
        }
    };

    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(DraftTranslationResult {
        translated_text,
        detected_source_lang,
        provider: provider_label,
    })
}

#[tauri::command]
pub(crate) async fn translate_clear_cache(
    state: State<'_, AppState>,
    msg_ids: Option<Vec<String>>,
    target_lang: Option<String>,
) -> Result<usize, String> {
    let store = state.store.lock().await;
    store
        .clear_cached_translations(msg_ids.as_deref(), target_lang.as_deref())
        .map_err(|e| e.to_string())
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct RelayTestDto {
    latency_ms: u64,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AppUpdateDto {
    version: String,
    current_version: String,
    body: Option<String>,
    date: Option<String>,
}

#[tauri::command]
pub(crate) async fn relay_get_config(state: State<'_, AppState>) -> Result<RelayConfigSummary, String> {
    let cfg = state.relay_cfg.lock().await;
    Ok(cfg.summary())
}

#[tauri::command]
pub(crate) async fn relay_save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    update: RelayConfigUpdate,
) -> Result<RelayConfigSummary, String> {
    let next_cfg = {
        let cfg = state.relay_cfg.lock().await;
        cfg.with_update(update).map_err(|e| e.to_string())?
    };
    next_cfg
        .save_to_file(&state.paths.relay_file())
        .map_err(|e| format!("Không lưu được cấu hình Relay: {e}"))?;

    let is_authed = {
        let mut sess = state.session.lock().await;
        sess.set_relay(next_cfg.clone())
            .map_err(|e| format!("Không áp dụng được Relay cho HTTP client: {e}"))?;
        sess.is_authenticated()
    };

    let summary = {
        let mut cfg = state.relay_cfg.lock().await;
        *cfg = next_cfg;
        cfg.summary()
    };

    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;

    if is_authed {
        let refresh_epoch = state.account.current_epoch();
        let refresh_epoch_counter = state.account.account_epoch.clone();
        let refresh_session = state.session.clone();
        let refresh_session_path = state.paths.session_file();
        tauri::async_runtime::spawn(async move {
            let mut snap = {
                let s = refresh_session.lock().await;
                if !s.is_authenticated() {
                    return;
                }
                s.clone_shallow()
            };
            if let Ok(Ok(())) = tokio::time::timeout(
                std::time::Duration::from_secs(6),
                zalo_core::login::refresh_server_info(&mut snap),
            )
            .await
            {
                if refresh_epoch_counter.load(Ordering::Acquire) != refresh_epoch {
                    return;
                }
                let mut live = refresh_session.lock().await;
                if live.is_authenticated()
                    && refresh_epoch_counter.load(Ordering::Acquire) == refresh_epoch
                {
                    merge_refreshed_server_info(&mut live, &snap);
                    let _ = live.save_to_file(&refresh_session_path);
                }
            }
        });
        restart_ws_worker(
            app.clone(),
            state.session.clone(),
            state.store.clone(),
            state.media_vault.clone(),
            state.ws_task.clone(),
            state.active_thread_id.clone(),
            state.call_mgr.clone(),
            state.paths.clone(),
        )
        .await;
    }
    if summary.enabled || !is_authed {
        state
            .call_mgr
            .teardown_for_session(Some(&app), &state.session)
            .await;
    } else {
        let _ = state
            .call_mgr
            .restart_from_session(&app, &state.session, &state.store)
            .await;
    }
    if summary.enabled {
        state
            .gdrive
            .pause_for_relay_and_emit(&app, &state.store)
            .await;
    } else {
        state
            .gdrive
            .resume_after_relay_and_emit(&app, &state.store)
            .await;
    }
    let _ = app.emit("core://relay-updated", &summary);
    Ok(summary)
}

#[tauri::command]
pub(crate) async fn relay_test_connection(
    state: State<'_, AppState>,
    update: Option<RelayConfigUpdate>,
) -> Result<RelayTestDto, String> {
    let candidate = {
        let cfg = state.relay_cfg.lock().await;
        match update {
            Some(upd) => cfg.with_update(upd).map_err(|e| e.to_string())?,
            None => cfg.clone(),
        }
    };
    let latency_ms = candidate.test_connection().await.map_err(|e| e.to_string())?;
    Ok(RelayTestDto { latency_ms })
}

#[tauri::command]
pub(crate) async fn app_check_update(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<AppUpdateDto>, String> {
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let app_before_exit = app.clone();
    let mut builder = app
        .updater_builder()
        .timeout(std::time::Duration::from_secs(30))
        .header("Cache-Control", "no-cache")
        .map_err(|e| e.to_string())?
        .header("Pragma", "no-cache")
        .map_err(|e| e.to_string())?
        .on_before_exit(move || {
            crate::cleanup_main_tray(&app_before_exit);
            if let Some(st) = app_before_exit.try_state::<AppState>() {
                st.allow_exit.store(true, Ordering::SeqCst);
                st.capture_overlay.force_close_all_sync(&app_before_exit);
                notify_popup::force_destroy_sync(&app_before_exit, &st.notify_popup);
                let app_cleanup = app_before_exit.clone();
                let _ = std::thread::spawn(move || {
                    if let Some(st_inner) = app_cleanup.try_state::<AppState>() {
                        tauri::async_runtime::block_on(graceful_shutdown_services(&st_inner));
                    }
                })
                .join();
            }
        });

    if relay_cfg.enabled {
        let mut http_relay = relay_cfg;
        http_relay.mode = RelayMode::Http;
        if let Some(proxy_str) = http_relay.proxy_url_string().map_err(|e| e.to_string())? {
            let proxy_url = tauri::Url::parse(&proxy_str).map_err(|e| e.to_string())?;
            builder = builder.proxy(proxy_url);
        }
    }

    let updater = builder.build().map_err(|e| {
        let msg = e.to_string();
        crate::error_log::record_global(
            crate::error_log::ERROR_CLASS_ENVIRONMENT,
            "updater",
            "builder_failed",
            &msg,
            None,
        );
        msg
    })?;
    let found = updater.check().await.map_err(|e| {
        let msg = e.to_string();
        crate::error_log::record_global(
            crate::error_log::ERROR_CLASS_ENVIRONMENT,
            "updater",
            "check_failed",
            &msg,
            None,
        );
        msg
    })?;
    let mut pending = state.pending_update.lock().await;
    if let Some(upd) = found {
        let dto = AppUpdateDto {
            version: upd.version.clone(),
            current_version: upd.current_version.clone(),
            body: upd.body.clone(),
            date: upd.date.map(|d| d.to_string()),
        };
        *pending = Some(upd);
        Ok(Some(dto))
    } else {
        *pending = None;
        Ok(None)
    }
}

#[tauri::command]
pub(crate) async fn app_install_update(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    let upd = state
        .pending_update
        .lock()
        .await
        .take()
        .ok_or_else(|| "Không có bản cập nhật nào đang chờ cài đặt".to_string())?;

    let app_c = app.clone();
    let app_d = app.clone();
    let mut started = false;
    let bytes = match upd
        .download(
            move |chunk_len, content_len| {
                if !started {
                    started = true;
                    let _ = app_c.emit(
                        "core://update-progress",
                        serde_json::json!({ "event": "started", "total": content_len }),
                    );
                }
                let _ = app_c.emit(
                    "core://update-progress",
                    serde_json::json!({ "event": "progress", "chunk": chunk_len }),
                );
            },
            move || {
                let _ = app_d.emit(
                    "core://update-progress",
                    serde_json::json!({ "event": "finished" }),
                );
            },
        )
        .await
    {
        Ok(b) => b,
        Err(e) => {
            let msg = e.to_string();
            crate::error_log::record_global(
                crate::error_log::ERROR_CLASS_ENVIRONMENT,
                "updater",
                "download_failed",
                &msg,
                None,
            );
            let mut pending = state.pending_update.lock().await;
            if pending.is_none() {
                *pending = Some(upd);
            }
            return Err(msg);
        }
    };

    #[cfg(not(windows))]
    {
        state.allow_exit.store(true, Ordering::SeqCst);
        crate::cleanup_main_tray(&app);
        state.capture_overlay.force_close_all_sync(&app);
        notify_popup::force_hide_or_destroy(&app, &state.notify_popup).await;
        graceful_shutdown_services(&state).await;
    }

    let res = upd.install(&bytes).map_err(|e| {
        let msg = e.to_string();
        crate::error_log::record_global(
            crate::error_log::ERROR_CLASS_ENVIRONMENT,
            "updater",
            "install_failed",
            &msg,
            None,
        );
        msg
    });
    if res.is_err() {
        reset_graceful_shutdown_flag();
        state.allow_exit.store(false, Ordering::SeqCst);
        let _ = crate::build_main_tray(&app, state.allow_exit.clone());
        let is_authed = state.session.lock().await.is_authenticated();
        if is_authed {
            ensure_ws_worker(
                app.clone(),
                state.session.clone(),
                state.store.clone(),
                state.media_vault.clone(),
                state.ws_task.clone(),
                state.active_thread_id.clone(),
                state.call_mgr.clone(),
                state.paths.clone(),
            )
            .await;
        }
        let mut pending = state.pending_update.lock().await;
        if pending.is_none() {
            *pending = Some(upd);
        }
    }
    res
}

#[tauri::command]
pub(crate) async fn app_set_close_to_tray(state: State<'_, AppState>, enabled: bool) -> Result<(), String> {
    state.close_to_tray.store(enabled, Ordering::SeqCst);
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PasscodeConfigDto {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default)]
    pub salt: String,
    #[serde(default)]
    pub hash: String,
    #[serde(default = "default_passcode_auto_lock_minutes")]
    pub auto_lock_minutes: u32,
    #[serde(default)]
    pub failed_attempts: u32,
    #[serde(default)]
    pub lockout_until_ms: u64,
}

fn default_passcode_auto_lock_minutes() -> u32 {
    5
}

fn sanitize_passcode_dto(mut cfg: PasscodeConfigDto) -> PasscodeConfigDto {
    let salt = cfg.salt.trim().to_string();
    let hash = cfg.hash.trim().to_string();
    let enabled = cfg.enabled && !salt.is_empty() && !hash.is_empty();
    cfg.enabled = enabled;
    cfg.salt = if enabled { salt } else { String::new() };
    cfg.hash = if enabled { hash } else { String::new() };
    if !enabled {
        cfg.failed_attempts = 0;
        cfg.lockout_until_ms = 0;
    }
    cfg
}

pub(crate) fn is_passcode_enabled_on_disk(root: &std::path::Path) -> bool {
    let path = root.join("passcode.json");
    if !path.exists() {
        return false;
    }
    match std::fs::read_to_string(&path)
        .ok()
        .and_then(|raw| serde_json::from_str::<PasscodeConfigDto>(&raw).ok())
    {
        Some(parsed) => sanitize_passcode_dto(parsed).enabled,
        // Fail closed when a passcode file exists but cannot be read or parsed.
        None => true,
    }
}

#[tauri::command]
pub(crate) fn app_get_passcode_config(
    state: State<'_, AppState>,
) -> Result<Option<PasscodeConfigDto>, String> {
    let path = state.paths.root.join("passcode.json");
    if !path.exists() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&path)
        .map_err(|e| format!("Không đọc được cấu hình mã khóa: {e}"))?;
    let parsed: PasscodeConfigDto = serde_json::from_str(&raw)
        .map_err(|e| format!("Cấu hình mã khóa không hợp lệ: {e}"))?;
    Ok(Some(sanitize_passcode_dto(parsed)))
}

#[tauri::command]
pub(crate) fn app_save_passcode_config(
    state: State<'_, AppState>,
    config: PasscodeConfigDto,
) -> Result<(), String> {
    let clean = sanitize_passcode_dto(config);
    let path = state.paths.root.join("passcode.json");
    if state.passcode_locked.load(Ordering::Acquire) {
        if let Ok(raw) = std::fs::read_to_string(&path) {
            if let Ok(existing_raw) = serde_json::from_str::<PasscodeConfigDto>(&raw) {
                let existing = sanitize_passcode_dto(existing_raw);
                if existing.enabled {
                    let allowed_lockout_update = clean.enabled
                        && clean.salt == existing.salt
                        && clean.hash == existing.hash
                        && clean.failed_attempts >= existing.failed_attempts;
                    if !allowed_lockout_update {
                        return Err(
                            "Ứng dụng đang khóa bằng mật khẩu. Vui lòng mở khóa trước khi thay đổi cài đặt."
                                .into(),
                        );
                    }
                }
            }
        }
    }
    if let Some(parent) = state.paths.root.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::create_dir_all(&state.paths.root);
    let tmp = state.paths.root.join("passcode.json.tmp");
    let payload = serde_json::to_string_pretty(&clean)
        .map_err(|e| format!("Không mã hóa được cấu hình mã khóa: {e}"))?;
    std::fs::write(&tmp, payload)
        .map_err(|e| format!("Không ghi được cấu hình mã khóa: {e}"))?;
    std::fs::rename(&tmp, &path).or_else(|_| {
        let _ = std::fs::remove_file(&path);
        std::fs::rename(&tmp, &path)
    })
    .map_err(|e| format!("Không lưu được cấu hình mã khóa: {e}"))?;
    Ok(())
}

#[tauri::command]
pub(crate) fn app_set_passcode_locked(app: AppHandle, state: State<'_, AppState>, locked: bool) {
    state.passcode_locked.store(locked, Ordering::SeqCst);
    if locked {
        let _ = app.emit("teza://passcode-locked", ());
        crate::commands::popout::close_all_chat_popout_windows(&app);
        hide_all_webapp_children(&app);
        notify_popup::force_destroy_sync(&app, &state.notify_popup);
    } else {
        crate::bot::preflight::on_passcode_unlocked(&app);
    }
}

#[tauri::command]
pub(crate) fn app_get_passcode_locked(state: State<'_, AppState>) -> bool {
    state.passcode_locked.load(Ordering::Acquire)
}

#[tauri::command]
pub(crate) async fn clipboard_copy_text(text: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || clipboard::copy_text_native(&text))
        .await
        .map_err(|e| format!("Lỗi tác vụ clipboard: {e}"))?
}

#[tauri::command]
pub(crate) async fn clipboard_copy_rgba_image(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let width = request
        .headers()
        .get("x-width")
        .or_else(|| request.headers().get("x-teza-width"))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| "Thiếu chiều rộng ảnh để sao chép".to_string())?;
    let height = request
        .headers()
        .get("x-height")
        .or_else(|| request.headers().get("x-teza-height"))
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u32>().ok())
        .ok_or_else(|| "Thiếu chiều cao ảnh để sao chép".to_string())?;
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .filter(|&n| n <= 128 * 1024 * 1024)
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn".to_string())?;
    let bytes = extract_invoke_body_bytes(request.body(), expected)?.into_owned();
    tokio::task::spawn_blocking(move || clipboard::copy_rgba_image_native(width, height, &bytes))
        .await
        .map_err(|e| format!("Lỗi tác vụ clipboard ảnh: {e}"))?
}

#[tauri::command]
pub(crate) async fn clipboard_copy_rgba_image_b64(
    width: u32,
    height: u32,
    rgba_base64: String,
) -> Result<(), String> {
    let expected = (width as usize)
        .checked_mul(height as usize)
        .and_then(|px| px.checked_mul(4))
        .filter(|&n| n > 0 && n <= 128 * 1024 * 1024)
        .ok_or_else(|| "Kích thước ảnh vượt giới hạn".to_string())?;
    let trimmed = rgba_base64.trim();
    let max_b64_len = expected.div_ceil(3).saturating_mul(4);
    if trimmed.is_empty() || trimmed.len() > max_b64_len {
        return Err("Dữ liệu ảnh base64 không hợp lệ hoặc vượt giới hạn".into());
    }
    let bytes = B64_STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Dữ liệu ảnh base64 không hợp lệ: {e}"))?;
    if bytes.len() != expected {
        return Err("Dữ liệu pixel RGBA không khớp kích thước ảnh".into());
    }
    tokio::task::spawn_blocking(move || clipboard::copy_rgba_image_native(width, height, &bytes))
        .await
        .map_err(|e| format!("Lỗi tác vụ clipboard ảnh: {e}"))?
}

fn is_capture_hideable_window(label: &str) -> bool {
    label != crate::capture_overlay::CAPTURE_OVERLAY_LABEL
}

fn is_capture_restorable_window(label: &str) -> bool {
    is_capture_hideable_window(label) && label != crate::notify_popup::NOTIFY_WINDOW_LABEL
}

fn raw_window_hwnd(win: &tauri::Window) -> Option<usize> {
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

#[tauri::command]
pub(crate) async fn capture_screen(
    app: AppHandle,
    window: tauri::WebviewWindow,
    hide_window: Option<bool>,
    monitor_index: Option<usize>,
    capture_all: Option<bool>,
) -> Result<screenshot::ScreenCaptureDto, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);
    let mut hidden_windows: Vec<tauri::Window> = Vec::new();
    let mut hidden_hwnds: Vec<usize> = Vec::new();

    if hide_window.unwrap_or(true) {
        hide_all_webapp_children(&app);
        for (label, win) in app.windows() {
            if is_capture_hideable_window(&label) && win.is_visible().unwrap_or(false) {
                let hwnd = raw_window_hwnd(&win);
                screenshot::set_window_dwm_transitions_disabled(hwnd, true);
                if win.hide().is_ok() {
                    if let Some(h) = hwnd {
                        hidden_hwnds.push(h);
                    }
                    if is_capture_restorable_window(&label) {
                        hidden_windows.push(win);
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
    }

    let res = tokio::task::spawn_blocking(move || {
        screenshot::capture_screen(owner_hwnd, monitor_index, capture_all.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ chụp màn hình: {e}"))
    .and_then(|inner| inner);

    for win in hidden_windows {
        let _ = win.show();
        let _ = win.unminimize();
    }
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    screenshot::force_focus_window(owner_hwnd);

    res
}

#[tauri::command]
pub(crate) async fn capture_screen_region(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    hide_window: Option<bool>,
    labels: Option<screenshot::RegionOverlayLabels>,
) -> Result<screenshot::RegionCaptureDto, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);
    let mut hidden_windows: Vec<tauri::Window> = Vec::new();
    let mut hidden_hwnds: Vec<usize> = Vec::new();
    let should_hide = hide_window.unwrap_or(true);
    let capture_dir = state.paths.root.join("tmp_captures");

    if should_hide {
        hide_all_webapp_children(&app);
        for (label, win) in app.windows() {
            if is_capture_hideable_window(&label) && win.is_visible().unwrap_or(false) {
                let hwnd = raw_window_hwnd(&win);
                screenshot::set_window_dwm_transitions_disabled(hwnd, true);
                if win.hide().is_ok() {
                    if let Some(h) = hwnd {
                        hidden_hwnds.push(h);
                    }
                    if is_capture_restorable_window(&label) {
                        hidden_windows.push(win);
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
        tokio::time::sleep(std::time::Duration::from_millis(70)).await;
    }

    let overlay_labels = labels.unwrap_or_default();
    let res = tokio::task::spawn_blocking(move || {
        screenshot::capture_screen_region(overlay_labels, Some(capture_dir))
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ chụp vùng màn hình: {e}"))
    .and_then(|inner| inner);

    if let Ok(ref dto) = res {
        if let Some(ref fpath) = dto.file_path {
            if let Ok(mut approved) = state.approved_attachment_paths.lock() {
                crate::record_approved_attachment_path(&mut approved, std::path::Path::new(fpath));
            }
        }
    }

    for win in hidden_windows {
        let _ = win.show();
        let _ = win.unminimize();
    }
    let _ = window.show();
    let _ = window.unminimize();
    let _ = window.set_focus();
    screenshot::force_focus_window(owner_hwnd);

    res
}

#[tauri::command]
pub(crate) async fn local_api_get_config(
    state: State<'_, AppState>,
) -> Result<local_api::LocalApiConfig, String> {
    Ok(state.local_api.config().await)
}

#[tauri::command]
pub(crate) async fn local_api_get_status(
    state: State<'_, AppState>,
) -> Result<local_api::LocalApiStatusDto, String> {
    Ok(state.local_api.status(&state.store).await)
}

#[tauri::command]
pub(crate) async fn local_api_update_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: local_api::LocalApiConfig,
) -> Result<local_api::LocalApiStatusDto, String> {
    state
        .local_api
        .apply_config(
            config,
            app,
            state.session.clone(),
            state.store.clone(),
            state.scheduler.clone(),
        )
        .await
}

#[tauri::command]
pub(crate) async fn local_api_kill_switch(
    state: State<'_, AppState>,
) -> Result<local_api::LocalApiStatusDto, String> {
    state.local_api.kill_switch(&state.store).await
}

#[tauri::command]
pub(crate) async fn local_api_list_clients(state: State<'_, AppState>) -> Result<Vec<ApiClientDto>, String> {
    let store = state.store.lock().await;
    store.list_api_clients().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_api_create_client(
    state: State<'_, AppState>,
    name: String,
    scopes: Vec<String>,
    allowed_thread_ids: Vec<String>,
    allowed_attachment_roots: Option<Vec<String>>,
    rate_limit_per_min: u32,
) -> Result<CreatedApiClientDto, String> {
    let store = state.store.lock().await;
    let roots = allowed_attachment_roots.unwrap_or_default();
    store
        .create_api_client_with_attachment_roots(
            &name,
            &scopes,
            &allowed_thread_ids,
            &roots,
            rate_limit_per_min,
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_api_update_client(
    state: State<'_, AppState>,
    id: String,
    enabled: Option<bool>,
    scopes: Option<Vec<String>>,
    allowed_thread_ids: Option<Vec<String>>,
    allowed_attachment_roots: Option<Vec<String>>,
    rate_limit_per_min: Option<u32>,
) -> Result<Option<ApiClientDto>, String> {
    let store = state.store.lock().await;
    store
        .update_api_client_with_attachment_roots(
            &id,
            enabled,
            scopes.as_deref(),
            allowed_thread_ids.as_deref(),
            allowed_attachment_roots.as_deref(),
            rate_limit_per_min,
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_api_delete_client(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    let store = state.store.lock().await;
    store.delete_api_client(&id).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_api_list_audit_logs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<ApiAuditLogDto>, String> {
    let capped = limit.unwrap_or(100).clamp(1, 500);
    let store = state.store.lock().await;
    store
        .list_api_audit_logs(capped)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn local_api_clear_audit_logs(state: State<'_, AppState>) -> Result<usize, String> {
    let store = state.store.lock().await;
    store.clear_api_audit_logs().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn privacy_settings_get(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<ZaloPrivacySettingsDto, String> {
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    match profile_settings::get_privacy_settings(&sess_snapshot).await {
        Ok(dto) => Ok(dto),
        Err(e) => {
            if let Some(code) = crate::runtime::expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                crate::runtime::clear_expired_session(
                    &app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            Err(e.to_string())
        }
    }
}

#[tauri::command]
pub(crate) async fn privacy_settings_update(
    app: AppHandle,
    state: State<'_, AppState>,
    key: String,
    value: i32,
) -> Result<ZaloPrivacySettingsDto, String> {
    let allowed_key = profile_settings::validate_privacy_setting_key(&key)
        .map_err(|e| e.to_string())?;
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    if let Err(e) = profile_settings::update_privacy_setting(&sess_snapshot, allowed_key, value).await
    {
        if let Some(code) = crate::runtime::expired_code(&e) {
            let reason =
                format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
            crate::runtime::clear_expired_session(
                &app,
                &state.session,
                Some(&state.ws_task),
                &state.paths,
                Some(auth_epoch),
                reason.clone(),
                true,
            )
            .await;
            return Err(reason);
        }
        return Err(e.to_string());
    }
    let mut updated = match profile_settings::get_privacy_settings(&sess_snapshot).await {
        Ok(dto) => dto,
        Err(_) => {
            let mut dto = ZaloPrivacySettingsDto::default();
            let mut delta = std::collections::HashMap::new();
            delta.insert(allowed_key.to_string(), value);
            profile_settings::merge_privacy_settings(&mut dto, &delta);
            dto
        }
    };
    let mut delta = std::collections::HashMap::new();
    delta.insert(allowed_key.to_string(), value);
    profile_settings::merge_privacy_settings(&mut updated, &delta);
    let _ = app.emit("core://privacy-settings-updated", &updated);
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn teza_presence_get_peers(
    state: State<'_, AppState>,
) -> Result<Vec<crate::lan_presence::LanTezaPeerDto>, String> {
    Ok(state.lan_presence.get_peers().await)
}

#[tauri::command]
pub(crate) async fn teza_presence_set_sharing(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<(), String> {
    state.lan_presence.set_sharing(enabled).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn app_get_autostart_config(
    profiles: State<'_, crate::profiles::Profiles>,
) -> Result<crate::autostart::AutoStartStatusDto, String> {
    let paths = profiles.global_paths();
    tokio::task::spawn_blocking(move || crate::autostart::get_status(&paths))
        .await
        .map_err(|e| format!("Lỗi đọc cấu hình khởi động cùng Windows: {e}"))
}

#[tauri::command]
pub(crate) async fn app_set_autostart_config(
    profiles: State<'_, crate::profiles::Profiles>,
    enabled: bool,
    start_minimized: bool,
) -> Result<crate::autostart::AutoStartStatusDto, String> {
    let paths = profiles.global_paths();
    tokio::task::spawn_blocking(move || {
        crate::autostart::set_config(&paths, enabled, start_minimized)
    })
    .await
    .map_err(|e| format!("Lỗi lưu cấu hình khởi động cùng Windows: {e}"))?
}

#[tauri::command]
pub(crate) fn get_network_health() -> zalo_core::network_health::NetworkHealthDto {
    zalo_core::network_health::global_network_health().snapshot()
}

#[tauri::command]
pub(crate) fn error_log_list() -> Vec<crate::error_log::ErrorLogEntryDto> {
    crate::error_log::list_global()
}

#[tauri::command]
pub(crate) fn error_log_get_config() -> crate::error_log::ErrorLogConfigDto {
    crate::error_log::get_config_global()
}

#[tauri::command]
pub(crate) fn error_log_set_config(enabled: bool) -> crate::error_log::ErrorLogConfigDto {
    crate::error_log::set_config_global(enabled)
}

#[tauri::command]
pub(crate) fn error_log_record_frontend(
    error_class: String,
    component: String,
    error_code: String,
    message: String,
    location: Option<String>,
) {
    crate::error_log::record_global(
        &error_class,
        &component,
        &error_code,
        &message,
        location.as_deref(),
    );
}

#[tauri::command]
pub(crate) fn error_log_clear() {
    crate::error_log::clear_global();
}

#[tauri::command]
pub(crate) fn error_log_build_report() -> String {
    let entries = crate::error_log::list_global();
    crate::error_log::build_markdown_report(&entries, env!("CARGO_PKG_VERSION"))
}

#[tauri::command]
pub(crate) fn app_get_changelog() -> String {
    include_str!("../../../../../CHANGELOG.md").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn draft_translate_length_guard_enforces_limit() {
        assert!(validate_draft_translate_len("").is_ok());
        assert!(validate_draft_translate_len(&"a".repeat(MAX_DRAFT_TRANSLATE_CHARS)).is_ok());
        assert!(validate_draft_translate_len(&"à".repeat(MAX_DRAFT_TRANSLATE_CHARS)).is_ok());
        assert!(validate_draft_translate_len(&"a".repeat(MAX_DRAFT_TRANSLATE_CHARS + 1)).is_err());
    }

    #[test]
    fn draft_non_translatable_skips_empty_placeholders_and_keeps_short_words() {
        assert!(is_draft_non_translatable("", "EN"));
        assert!(is_draft_non_translatable("   \n\t ", "KO"));
        assert!(is_draft_non_translatable("[BUZZ!]", "EN"));
        assert!(is_draft_non_translatable("👍 🎉 12345", "KO"));
        assert!(is_draft_non_translatable("[[TZ0]]", "KO"));
        assert!(is_draft_non_translatable("[[TZ0]] [[TZ1]] !", "EN"));
        assert!(is_draft_non_translatable("https://teza.app/docs", "VI"));

        assert!(!is_draft_non_translatable("[[TZ0]] OK", "KO"));
        assert!(!is_draft_non_translatable("[[TZ0]] gửi file giúp mình", "KO"));
        assert!(!is_draft_non_translatable("네", "VI"));
        assert!(!is_draft_non_translatable("好", "EN"));
        assert!(!is_draft_non_translatable("Hello world", "VI"));
    }

    #[test]
    fn app_get_changelog_embeds_release_history() {
        let raw = app_get_changelog();
        assert!(raw.len() > 200);
        assert!(raw.contains("## ["));
    }
}
