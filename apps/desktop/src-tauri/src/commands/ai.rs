//! AI assistant configuration, ZeroClaw ACP/CLI lifecycle, streaming chat, summaries, and tool approvals.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use zalo_core::ai::{
    ai_chat_stream_session_with_acp_and_mcp, ai_config_file, ai_summarize_unread_with_relay,
    ai_translate_text_with_tone_and_relay, check_ai_relay_policy, clear_zeroclaw_session_memory,
    delete_zeroclaw_session_dir, fetch_cloud_models_with_relay, install_zeroclaw_latest,
    is_same_cloud_api_host, probe_zeroclaw_in_dir, run_zeroclaw_command,
    validate_strict_ai_session_id, AiBackend, AiCancelToken, AiChatTurn, AiCliProbeDto,
    AiCommandResultDto, AiConfig, AiConfigPublic, AiConfigUpdate, AiModelInfoDto, AiOperation,
    AiStreamEvent, AiSummaryDto, AiSummaryInputMsg, ZeroClawInstallResultDto,
    MAX_CHAT_HISTORY_TURNS,
};
use zalo_core::chat::{FolderFilter, ThreadKind};
use zalo_core::store::{AiSessionDto, AiStoredMessageDto, MessageStore};

use crate::commands::settings::validate_draft_translate_len;
use crate::file_dialog;
use crate::mcp_bridge;
use crate::runtime::{chrono_now_ms, main_window_hwnd, AppState};

static AI_MSG_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) struct AtomicBoolResetGuard(pub(crate) Arc<AtomicBool>);

impl Drop for AtomicBoolResetGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub(crate) fn normalize_ai_session_id(session_id: Option<&str>) -> Result<String, String> {
    validate_strict_ai_session_id(session_id.unwrap_or(""), true).map_err(|e| e.to_string())
}

pub(crate) fn validate_required_ai_session_id(session_id: &str) -> Result<String, String> {
    validate_strict_ai_session_id(session_id, false).map_err(|e| e.to_string())
}

pub(crate) async fn read_ai_session_epoch(
    epochs: &Arc<Mutex<HashMap<String, u64>>>,
    session_id: &str,
) -> u64 {
    epochs.lock().await.get(session_id).copied().unwrap_or(0)
}

pub(crate) async fn capture_ai_session_epoch(
    epochs: &Arc<Mutex<HashMap<String, u64>>>,
    session_id: &str,
) -> u64 {
    let mut guard = epochs.lock().await;
    *guard.entry(session_id.to_string()).or_insert(0)
}

pub(crate) async fn bump_ai_session_epoch(
    epochs: &Arc<Mutex<HashMap<String, u64>>>,
    session_id: &str,
) -> u64 {
    let mut guard = epochs.lock().await;
    let entry = guard.entry(session_id.to_string()).or_insert(0);
    *entry = entry.saturating_add(1);
    *entry
}

pub(crate) async fn bump_all_ai_session_epochs(epochs: &Arc<Mutex<HashMap<String, u64>>>) {
    let mut guard = epochs.lock().await;
    for val in guard.values_mut() {
        *val = val.saturating_add(1);
    }
}

/// Atomically verify that `session_id`'s mutation epoch did not advance during
/// streaming (e.g. from `ai_delete_session`, `ai_clear_messages`, or logout)
/// and persist BOTH `user_msg` and `model_msg` under the same `store` lock.
///
/// Lock ordering is strictly `store` -> `epochs` (matching delete/clear) so
/// deadlocks and TOCTOU resurrection races are impossible.
pub(crate) async fn persist_ai_turn_if_epoch_unchanged(
    store: &Arc<Mutex<MessageStore>>,
    epochs: &Arc<Mutex<HashMap<String, u64>>>,
    session_id: &str,
    start_epoch: u64,
    user_msg: &AiStoredMessageDto,
    model_msg: &AiStoredMessageDto,
) -> Result<bool, String> {
    let store_guard = store.lock().await;
    let current_epoch = read_ai_session_epoch(epochs, session_id).await;
    if current_epoch != start_epoch {
        return Ok(false);
    }
    store_guard
        .insert_ai_message(user_msg)
        .map_err(|e| e.to_string())?;
    store_guard
        .insert_ai_message(model_msg)
        .map_err(|e| e.to_string())?;
    Ok(true)
}

pub(crate) async fn register_ai_cancel_token(
    tokens: &Arc<Mutex<HashMap<String, AiCancelToken>>>,
    session_id: &str,
) -> AiCancelToken {
    let token = AiCancelToken::new();
    let mut guard = tokens.lock().await;
    if let Some(prev) = guard.insert(session_id.to_string(), token.clone()) {
        prev.cancel();
    }
    token
}

pub(crate) async fn unregister_ai_cancel_token(
    tokens: &Arc<Mutex<HashMap<String, AiCancelToken>>>,
    session_id: &str,
    token: &AiCancelToken,
) {
    let mut guard = tokens.lock().await;
    if !token.is_cancelled() {
        guard.remove(session_id);
    }
}

pub(crate) async fn cancel_ai_token_for_session(
    tokens: &Arc<Mutex<HashMap<String, AiCancelToken>>>,
    session_id: &str,
) -> bool {
    let mut guard = tokens.lock().await;
    if let Some(tok) = guard.remove(session_id) {
        tok.cancel();
        true
    } else {
        false
    }
}

pub(crate) async fn cancel_all_ai_tokens(tokens: &Arc<Mutex<HashMap<String, AiCancelToken>>>) {
    let mut guard = tokens.lock().await;
    for (_, tok) in guard.drain() {
        tok.cancel();
    }
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AiInstallZeroClawResponse {
    install: ZeroClawInstallResultDto,
    config: AiConfigPublic,
}

#[tauri::command]
pub(crate) async fn ai_get_config(state: State<'_, AppState>) -> Result<AiConfigPublic, String> {
    let cfg = state.ai_config.lock().await;
    Ok(cfg.to_public())
}

#[tauri::command]
pub(crate) async fn ai_update_config(
    state: State<'_, AppState>,
    update: AiConfigUpdate,
) -> Result<AiConfigPublic, String> {
    if let Some(ref raw_vault) = update.obsidian_vault_path {
        let trimmed = raw_vault.trim().trim_matches('"').trim();
        if !trimmed.is_empty() {
            let sanitized = zalo_core::ai::sanitize_obsidian_vault_path(trimmed);
            if sanitized.is_empty() {
                return Err(
                    "Đường dẫn Obsidian Vault không hợp lệ (cần đường dẫn tuyệt đối, không chứa \"..\")."
                        .to_string(),
                );
            }
            let vault_dir = std::path::Path::new(&sanitized);
            if !vault_dir.is_dir() {
                return Err(format!(
                    "Không tìm thấy thư mục Obsidian Vault trên máy: {sanitized}"
                ));
            }
        }
    }
    let (prev, staged) = {
        let cfg = state.ai_config.lock().await;
        let next = cfg.with_update(update).map_err(|e| e.to_string())?;
        (cfg.clone(), next)
    };
    let path = ai_config_file(&state.paths.root);
    staged
        .save_to_file(&path)
        .map_err(|e| format!("Không lưu được cấu hình Trợ lý AI: {e}"))?;
    {
        let mut cfg = state.ai_config.lock().await;
        *cfg = staged.clone();
    }
    let permissions_changed = prev.teza_access_level != staged.teza_access_level
        || prev.system_access_level != staged.system_access_level
        || prev.zeroclaw_allowed_roots != staged.zeroclaw_allowed_roots
        || prev.zeroclaw_allowed_thread_ids != staged.zeroclaw_allowed_thread_ids
        || prev.obsidian_vault_path != staged.obsidian_vault_path
        || prev.enabled != staged.enabled
        || prev.backend != staged.backend;
    if permissions_changed {
        let _ = state.mcp_bridge.emergency_stop().await;
    }
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;
    Ok(staged.to_public())
}

#[tauri::command]
pub(crate) async fn ai_probe_cli(
    state: State<'_, AppState>,
    cli_path: Option<String>,
    gateway_url: Option<String>,
) -> Result<AiCliProbeDto, String> {
    let (cfg_cli, cfg_gw) = {
        let cfg = state.ai_config.lock().await;
        (cfg.zeroclaw_path.clone(), cfg.zeroclaw_gateway_url.clone())
    };
    let target_cli = match cli_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => p.to_string(),
        None => cfg_cli,
    };
    let target_gw = match gateway_url {
        Some(g) => g.trim().to_string(),
        None => cfg_gw,
    };
    Ok(probe_zeroclaw_in_dir(&target_cli, &target_gw, Some(&state.paths.root)).await)
}

#[tauri::command]
pub(crate) async fn ai_list_models(
    state: State<'_, AppState>,
    base_url: Option<String>,
    api_key: Option<String>,
) -> Result<Vec<AiModelInfoDto>, String> {
    let (cfg_url, cfg_key) = {
        let cfg = state.ai_config.lock().await;
        (cfg.api_base_url.clone(), cfg.api_key.clone())
    };
    let target_url = base_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| cfg_url.clone());
    let target_key = match api_key
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(override_key) => override_key.to_string(),
        None if is_same_cloud_api_host(&target_url, &cfg_url) => cfg_key,
        None => String::new(),
    };
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::CloudApi,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::ListModels)
        .map_err(|e| e.to_string())?;
    fetch_cloud_models_with_relay(&target_url, &target_key, &relay)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_install_zeroclaw(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AiInstallZeroClawResponse, String> {
    let Ok(_install_guard) = state.zeroclaw_install_lock.try_lock() else {
        return Err("Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất.".into());
    };
    state.zeroclaw_installing.store(true, Ordering::SeqCst);
    let _installing_reset = AtomicBoolResetGuard(state.zeroclaw_installing.clone());

    // Cancel all active AI turns and terminate resident `zeroclaw.exe` ACP
    // processes BEFORE replacing the executable on Windows (avoids `os error 5`
    // sharing/access violations on `zeroclaw.exe`).
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;

    let relay = state.relay_cfg.lock().await.clone();
    let app_for_emit = app.clone();
    let install = install_zeroclaw_latest(&state.paths.root, &relay, move |progress| {
        let _ = app_for_emit.emit("core://zeroclaw-install-progress", &progress);
    })
    .await
    .map_err(|e| e.to_string())?;

    // Belt-and-suspenders shutdown before updating live config in case anything
    // started concurrently right before `zeroclaw_installing` became visible.
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;

    let staged = {
        let cfg = state.ai_config.lock().await;
        let mut next = cfg.clone();
        next.backend = AiBackend::Zeroclaw;
        next.zeroclaw_path = install.installed_path.clone();
        next
    };
    let cfg_path = ai_config_file(&state.paths.root);
    staged
        .save_to_file(&cfg_path)
        .map_err(|e| format!("Đã cài ZeroClaw nhưng chưa lưu được cấu hình: {e}"))?;
    {
        let mut cfg = state.ai_config.lock().await;
        *cfg = staged.clone();
    }
    Ok(AiInstallZeroClawResponse {
        install,
        config: staged.to_public(),
    })
}

#[tauri::command]
pub(crate) async fn ai_list_sessions(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<AiSessionDto>, String> {
    let capped = limit.unwrap_or(100).clamp(1, 500);
    let store = state.store.lock().await;
    store.list_ai_sessions(capped).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_create_session(
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<AiSessionDto, String> {
    let now = chrono_now_ms();
    let seq = AI_MSG_SEQ.fetch_add(1, Ordering::Relaxed);
    let id = format!("s-{now}-{seq}");
    let store = state.store.lock().await;
    store
        .create_ai_session(&id, title.as_deref().unwrap_or(""), now)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_rename_session(
    state: State<'_, AppState>,
    session_id: String,
    title: String,
) -> Result<AiSessionDto, String> {
    let sid = validate_required_ai_session_id(&session_id)?;
    let store = state.store.lock().await;
    store
        .rename_ai_session(&sid, &title)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_delete_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<usize, String> {
    let sid = validate_required_ai_session_id(&session_id)?;
    bump_ai_session_epoch(&state.ai_session_epochs, &sid).await;
    cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
    state.mcp_bridge.cancel_session_approvals(&sid, true).await;
    state.zeroclaw_acp.shutdown_session(&sid).await;
    delete_zeroclaw_session_dir(&state.paths.root, &sid);
    let (deleted, cancelled_late_turn) = {
        let store = state.store.lock().await;
        bump_ai_session_epoch(&state.ai_session_epochs, &sid).await;
        let had_late = cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
        let deleted = store.delete_ai_session(&sid).map_err(|e| e.to_string())?;
        (deleted, had_late)
    };
    if cancelled_late_turn {
        state.mcp_bridge.cancel_session_approvals(&sid, true).await;
        state.zeroclaw_acp.shutdown_session(&sid).await;
        delete_zeroclaw_session_dir(&state.paths.root, &sid);
    }
    Ok(deleted)
}

#[tauri::command]
pub(crate) async fn ai_list_messages(
    state: State<'_, AppState>,
    session_id: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<AiStoredMessageDto>, String> {
    let sid = normalize_ai_session_id(session_id.as_deref())?;
    let capped = limit.unwrap_or(100).clamp(1, 500);
    let store = state.store.lock().await;
    store
        .list_ai_messages(&sid, capped)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_clear_messages(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<usize, String> {
    let sid = normalize_ai_session_id(session_id.as_deref())?;
    bump_ai_session_epoch(&state.ai_session_epochs, &sid).await;
    cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
    state.mcp_bridge.cancel_session_approvals(&sid, true).await;
    state.zeroclaw_acp.shutdown_session(&sid).await;
    clear_zeroclaw_session_memory(&state.paths.root, &sid);
    let (deleted, cancelled_late_turn) = {
        let store = state.store.lock().await;
        bump_ai_session_epoch(&state.ai_session_epochs, &sid).await;
        let had_late = cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
        let deleted = store.clear_ai_messages(&sid).map_err(|e| e.to_string())?;
        (deleted, had_late)
    };
    if cancelled_late_turn {
        state.mcp_bridge.cancel_session_approvals(&sid, true).await;
        state.zeroclaw_acp.shutdown_session(&sid).await;
        clear_zeroclaw_session_memory(&state.paths.root, &sid);
    }
    Ok(deleted)
}

#[tauri::command]
pub(crate) async fn ai_chat_send(
    app: AppHandle,
    state: State<'_, AppState>,
    prompt: String,
    session_id: Option<String>,
) -> Result<AiStoredMessageDto, String> {
    let prompt_clean = prompt.trim();
    if prompt_clean.is_empty() {
        return Err("Nội dung câu hỏi cho Trợ lý AI không được để trống".into());
    }
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi sử dụng.".into(),
        );
    }
    if cfg.backend == AiBackend::Zeroclaw && state.zeroclaw_installing.load(Ordering::SeqCst) {
        return Err("Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục.".into());
    }

    let sid = normalize_ai_session_id(session_id.as_deref())?;
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::Chat).map_err(|e| e.to_string())?;

    let user_ts = chrono_now_ms();
    let user_seq = AI_MSG_SEQ.fetch_add(1, Ordering::Relaxed);
    let user_msg = AiStoredMessageDto {
        id: format!("ai-u-{user_ts}-{user_seq}"),
        session_id: sid.clone(),
        role: "user".to_string(),
        content: prompt_clean.to_string(),
        model: String::new(),
        backend: String::new(),
        ts: user_ts,
    };

    // Register cancel token and snapshot mutation epoch + prior history BEFORE
    // streaming, WITHOUT inserting `user_msg` yet so failed turns, pre-token
    // cancels, or concurrent session deletes/clears leave zero orphaned rows.
    let cancel_token = register_ai_cancel_token(&state.ai_cancel_tokens, &sid).await;
    let (start_epoch, history): (u64, Vec<AiChatTurn>) = {
        let store = state.store.lock().await;
        let epoch = capture_ai_session_epoch(&state.ai_session_epochs, &sid).await;
        let prior = store
            .list_ai_messages(&sid, MAX_CHAT_HISTORY_TURNS)
            .map_err(|e| e.to_string())?;
        let turns = prior
            .into_iter()
            .map(|m| AiChatTurn {
                role: m.role,
                content: m.content,
            })
            .collect();
        (epoch, turns)
    };
    if cancel_token.is_cancelled() {
        unregister_ai_cancel_token(&state.ai_cancel_tokens, &sid, &cancel_token).await;
        return Err("Đã dừng tạo phản hồi.".into());
    }

    state.mcp_bridge.set_active_session_id(&sid);
    let mcp_bridge_cfg = if cfg.backend == AiBackend::Zeroclaw {
        state.mcp_bridge.endpoint_config_for(&cfg).await
    } else {
        None
    };

    let sid_for_emit = sid.clone();
    let stream_res = ai_chat_stream_session_with_acp_and_mcp(
        &cfg,
        &relay,
        Some(&state.paths.root),
        Some(&state.zeroclaw_acp),
        &sid,
        &history,
        prompt_clean,
        Some(&cancel_token),
        mcp_bridge_cfg.as_ref(),
        |ev| match ev {
            AiStreamEvent::Delta { text } => {
                let _ = app.emit(
                    "core://ai-stream-delta",
                    serde_json::json!({
                        "session_id": sid_for_emit,
                        "delta": text,
                    }),
                );
            }
            AiStreamEvent::ToolCall {
                tool_call_id,
                tool_name,
                status,
                summary,
            } => {
                let _ = app.emit(
                    "core://ai-tool-activity",
                    serde_json::json!({
                        "session_id": sid_for_emit,
                        "tool_call_id": tool_call_id,
                        "tool_name": tool_name,
                        "status": status,
                        "summary": summary,
                    }),
                );
            }
        },
    )
    .await;
    unregister_ai_cancel_token(&state.ai_cancel_tokens, &sid, &cancel_token).await;

    let reply = stream_res.map_err(|e| e.to_string())?;
    if reply.text.trim().is_empty() {
        return Err(if cancel_token.is_cancelled() {
            "Đã dừng tạo phản hồi.".into()
        } else {
            "Trợ lý AI không trả về nội dung.".into()
        });
    }

    let model_ts = chrono_now_ms().max(user_ts.saturating_add(1));
    let model_seq = AI_MSG_SEQ.fetch_add(1, Ordering::Relaxed);
    let model_msg = AiStoredMessageDto {
        id: format!("ai-m-{model_ts}-{model_seq}"),
        session_id: sid.clone(),
        role: "model".to_string(),
        content: reply.text,
        model: reply.model,
        backend: reply.backend.as_str().to_string(),
        ts: model_ts,
    };
    let persisted = persist_ai_turn_if_epoch_unchanged(
        &state.store,
        &state.ai_session_epochs,
        &sid,
        start_epoch,
        &user_msg,
        &model_msg,
    )
    .await?;
    if !persisted {
        return Err("Phiên trò chuyện AI đã bị xóa hoặc dọn sạch trong lúc tạo phản hồi.".into());
    }
    Ok(model_msg)
}

#[tauri::command]
pub(crate) async fn ai_chat_cancel(
    state: State<'_, AppState>,
    session_id: Option<String>,
) -> Result<bool, String> {
    let sid = normalize_ai_session_id(session_id.as_deref())?;
    let had_token = cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
    let mcp_cancelled = state.mcp_bridge.cancel_session_approvals(&sid, false).await > 0;
    let acp_cancelled = state.zeroclaw_acp.cancel_session(&sid).await;
    Ok(had_token || mcp_cancelled || acp_cancelled)
}

#[tauri::command]
pub(crate) async fn ai_run_zeroclaw_command(
    state: State<'_, AppState>,
    command: String,
    session_id: Option<String>,
) -> Result<AiCommandResultDto, String> {
    if state.zeroclaw_installing.load(Ordering::SeqCst) {
        return Err("Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục.".into());
    }
    let sid = normalize_ai_session_id(session_id.as_deref())?;
    let cfg = state.ai_config.lock().await.clone();
    let relay = state.relay_cfg.lock().await.clone();
    let is_memory_clear = command.trim().eq_ignore_ascii_case("memory_clear");
    if is_memory_clear {
        cancel_ai_token_for_session(&state.ai_cancel_tokens, &sid).await;
        state.zeroclaw_acp.shutdown_session(&sid).await;
    }
    let result = run_zeroclaw_command(&cfg, &relay, &state.paths.root, &sid, &command)
        .await
        .map_err(|e| e.to_string())?;
    if is_memory_clear {
        state.zeroclaw_acp.shutdown_session(&sid).await;
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn ai_summarize_unread(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<AiSummaryDto, String> {
    let tid = thread_id.trim().to_string();
    if tid.is_empty() {
        return Err("Mã cuộc trò chuyện không được để trống".into());
    }
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi sử dụng.".into(),
        );
    }
    if cfg.backend == AiBackend::Zeroclaw && state.zeroclaw_installing.load(Ordering::SeqCst) {
        return Err("Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::SummarizeUnread).map_err(|e| e.to_string())?;

    let (thread_title, is_group, unread_msgs) = {
        let store = state.store.lock().await;
        let thread_opt = store
            .list_threads(FolderFilter::All)
            .ok()
            .and_then(|list| list.into_iter().find(|t| t.id == tid));
        let (title, is_grp) = match thread_opt {
            Some(t) => (
                if t.title.trim().is_empty() {
                    tid.clone()
                } else {
                    t.title
                },
                t.kind == ThreadKind::Group,
            ),
            None => {
                let is_grp = store
                    .get_thread_kind(&tid)
                    .ok()
                    .flatten()
                    .is_some_and(|k| k == ThreadKind::Group);
                (tid.clone(), is_grp)
            }
        };
        let msgs = store
            .list_unread_messages_for_summary(&tid, cfg.max_summary_messages)
            .map_err(|e| e.to_string())?;
        (title, is_grp, msgs)
    };

    let input_msgs: Vec<AiSummaryInputMsg> =
        unread_msgs.iter().map(AiSummaryInputMsg::from).collect();
    let tid_for_emit = tid.clone();
    ai_summarize_unread_with_relay(
        &cfg,
        &relay,
        Some(&state.paths.root),
        &thread_title,
        is_group,
        &input_msgs,
        |delta| {
            let _ = app.emit(
                "core://ai-summary-delta",
                serde_json::json!({
                    "thread_id": tid_for_emit,
                    "delta": delta,
                }),
            );
        },
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_translate_text(
    state: State<'_, AppState>,
    text: String,
    target_lang: String,
    tone: Option<String>,
) -> Result<String, String> {
    validate_draft_translate_len(&text)?;
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi sử dụng.".into(),
        );
    }
    if cfg.backend == AiBackend::Zeroclaw && state.zeroclaw_installing.load(Ordering::SeqCst) {
        return Err("Đang tải và cài đặt ZeroClaw, vui lòng đợi hoàn tất trước khi tiếp tục.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::Translate).map_err(|e| e.to_string())?;
    ai_translate_text_with_tone_and_relay(
        &cfg,
        &relay,
        Some(&state.paths.root),
        &text,
        &target_lang,
        tone.as_deref(),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn ai_resolve_tool_approval(
    state: State<'_, AppState>,
    approval_id: String,
    decision: String,
) -> Result<bool, String> {
    Ok(state
        .mcp_bridge
        .resolve_approval(&approval_id, &decision)
        .await)
}

#[tauri::command]
pub(crate) async fn ai_emergency_stop(
    state: State<'_, AppState>,
) -> Result<mcp_bridge::AiEmergencyStopResult, String> {
    let res = state.mcp_bridge.emergency_stop().await;
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;
    Ok(res)
}

#[tauri::command]
pub(crate) async fn ai_list_tool_audit_logs(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<mcp_bridge::AiToolAuditEntry>, String> {
    Ok(state.mcp_bridge.list_audit_logs(limit))
}

#[tauri::command]
pub(crate) async fn ai_mcp_status(
    state: State<'_, AppState>,
) -> Result<mcp_bridge::AiMcpStatusDto, String> {
    let cfg = state.ai_config.lock().await.clone();
    Ok(state.mcp_bridge.status(&cfg).await)
}

#[tauri::command]
pub(crate) async fn ai_pick_allowed_root_dir(
    app: AppHandle,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let owner_hwnd = main_window_hwnd(&app);
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Chọn thư mục Windows được phép cho AI (ZeroClaw)")
        .to_string();
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(owner_hwnd, &dialog_title)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ chọn thư mục: {e}"))??;
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}
