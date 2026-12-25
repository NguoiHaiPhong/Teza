use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Listener, State};
use tokio::sync::Mutex;
use zalo_core::ai::{
    ai_chat_stream_session_with_backends, ai_compose_meme_with_relay,
    ai_compose_styled_message_with_relay, ai_config_file,
    ai_generate_card_design_with_relay, ai_generate_studio_image_with_relay,
    ai_summarize_unread_with_relay,
    ai_translate_text_with_tone_and_relay, check_ai_relay_policy, clear_zeroclaw_session_memory,
    delete_zeroclaw_session_dir, fetch_cloud_models_with_relay, install_zeroclaw_latest,
    is_same_cloud_api_host, probe_zeroclaw_in_dir, run_zeroclaw_command,
    validate_cloud_api_base_url, validate_strict_ai_session_id, AiBackend, AiCancelToken,
    AiCardDesignDto, AiChatTurn, AiMemeImage, AiMemePhotoDto,
    AiCliProbeDto, AiComposedMessageDto, AiCommandResultDto, AiConfig, AiConfigPublic,
    AiConfigUpdate, AiModelInfoDto, AiOperation,
    AiStreamEvent, AiSummaryDto, AiSummaryInputMsg, ZeroClawInstallResultDto,
    MAX_CHAT_HISTORY_TURNS,
};
use zalo_core::antigravity_acp::{
    install_antigravity_latest, login_antigravity_via_acp_in_dir, probe_antigravity_cli_in_dir,
    AcpPermissionCallback, AcpPermissionDecision, AcpPermissionPrompt,
    AntigravityInstallResultDto, AntigravityProbeDto,
};
use zalo_core::chat::{FolderFilter, ThreadKind};
use zalo_core::store::{AiSessionDto, AiStoredMessageDto, MessageStore};

use crate::commands::chat::ensure_not_passcode_locked;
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

#[derive(Debug, Clone, Serialize)]
pub(crate) struct AiInstallAntigravityResponse {
    install: AntigravityInstallResultDto,
    config: AiConfigPublic,
}

pub(crate) fn classify_antigravity_permission_risk(kind: &str, tool_name: &str) -> &'static str {
    let kind_lc = kind.trim().to_ascii_lowercase();
    let tool_lc = tool_name.trim().to_ascii_lowercase();
    let high_kind = kind_lc.contains("exec")
        || kind_lc.contains("command")
        || kind_lc.contains("shell")
        || kind_lc.contains("delete");
    let high_tool = tool_lc.contains("command")
        || tool_lc.contains("shell")
        || tool_lc.contains("bash")
        || tool_lc.contains("powershell")
        || tool_lc.contains("delete")
        || tool_lc.contains("rm");
    if high_kind || high_tool {
        "high"
    } else {
        "medium"
    }
}

pub(crate) fn map_external_approval_decision(
    decision: mcp_bridge::ExternalApprovalDecision,
) -> AcpPermissionDecision {
    match decision {
        mcp_bridge::ExternalApprovalDecision::AllowOnce => AcpPermissionDecision::AllowOnce,
        mcp_bridge::ExternalApprovalDecision::AllowSession => AcpPermissionDecision::AllowAlways,
        mcp_bridge::ExternalApprovalDecision::Deny => AcpPermissionDecision::Deny,
        mcp_bridge::ExternalApprovalDecision::Cancelled
        | mcp_bridge::ExternalApprovalDecision::Timeout => AcpPermissionDecision::Cancelled,
    }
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
        || prev.allow_auto_file_write != staged.allow_auto_file_write
        || prev.zeroclaw_allowed_roots != staged.zeroclaw_allowed_roots
        || prev.zeroclaw_allowed_thread_ids != staged.zeroclaw_allowed_thread_ids
        || prev.obsidian_vault_path != staged.obsidian_vault_path
        || prev.allow_miniapp_builder != staged.allow_miniapp_builder
        || prev.enabled != staged.enabled
        || prev.backend != staged.backend
        || prev.antigravity_path != staged.antigravity_path
        || prev.antigravity_effort != staged.antigravity_effort;
    if permissions_changed {
        let _ = state.mcp_bridge.emergency_stop().await;
    }
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;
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
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::Zeroclaw,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::Chat)
        .map_err(|e| e.to_string())?;

    state.zeroclaw_installing.store(true, Ordering::SeqCst);
    let _installing_reset = AtomicBoolResetGuard(state.zeroclaw_installing.clone());

    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;

    let app_for_emit = app.clone();
    let install = install_zeroclaw_latest(&state.paths.root, &relay, move |progress| {
        let _ = app_for_emit.emit("core://zeroclaw-install-progress", &progress);
    })
    .await
    .map_err(|e| e.to_string())?;

    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;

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

pub(crate) fn stage_config_after_antigravity_install(
    cfg: &AiConfig,
    installed_path: &str,
) -> AiConfig {
    let mut next = cfg.clone();
    if cfg.backend != AiBackend::Antigravity || next.model.trim().eq_ignore_ascii_case("default") {
        next.model.clear();
    }
    next.backend = AiBackend::Antigravity;
    next.antigravity_path = installed_path.to_string();
    next
}

#[tauri::command]
pub(crate) async fn ai_probe_antigravity(
    state: State<'_, AppState>,
    cli_path: Option<String>,
) -> Result<AntigravityProbeDto, String> {
    if state.antigravity_installing.load(Ordering::SeqCst) {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
    }
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::Antigravity,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::ListModels)
        .map_err(|e| e.to_string())?;
    let cfg_cli = {
        let cfg = state.ai_config.lock().await;
        cfg.antigravity_path.clone()
    };
    let target_cli = match cli_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => p.to_string(),
        None => cfg_cli,
    };
    Ok(probe_antigravity_cli_in_dir(&target_cli, Some(&state.paths.root)).await)
}

#[tauri::command]
pub(crate) async fn ai_install_antigravity(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AiInstallAntigravityResponse, String> {
    let Ok(_install_guard) = state.antigravity_install_lock.try_lock() else {
        return Err("Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất.".into());
    };
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::Antigravity,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::Chat)
        .map_err(|e| e.to_string())?;

    state.antigravity_installing.store(true, Ordering::SeqCst);
    let _installing_reset = AtomicBoolResetGuard(state.antigravity_installing.clone());

    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.antigravity_acp.shutdown_all().await;

    let app_for_emit = app.clone();
    let install = install_antigravity_latest(&state.paths.root, &relay, move |progress| {
        let _ = app_for_emit.emit("core://antigravity-install-progress", &progress);
    })
    .await
    .map_err(|e| e.to_string())?;

    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    state.antigravity_acp.shutdown_all().await;
    state.zeroclaw_acp.shutdown_all().await;

    let staged = {
        let cfg = state.ai_config.lock().await;
        stage_config_after_antigravity_install(&cfg, &install.installed_path)
    };
    let cfg_path = ai_config_file(&state.paths.root);
    staged
        .save_to_file(&cfg_path)
        .map_err(|e| format!("Đã cài Antigravity CLI nhưng chưa lưu được cấu hình: {e}"))?;
    {
        let mut cfg = state.ai_config.lock().await;
        *cfg = staged.clone();
    }
    Ok(AiInstallAntigravityResponse {
        install,
        config: staged.to_public(),
    })
}

#[tauri::command]
pub(crate) async fn ai_antigravity_login(
    state: State<'_, AppState>,
    method_id: Option<String>,
) -> Result<AntigravityProbeDto, String> {
    if state.antigravity_installing.load(Ordering::SeqCst) {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi đăng nhập."
                .into(),
        );
    }
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::Antigravity,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::Chat)
        .map_err(|e| e.to_string())?;
    let cli_path = {
        let cfg = state.ai_config.lock().await;
        cfg.antigravity_path.clone()
    };
    let method = method_id.as_deref().unwrap_or("");
    let probe = login_antigravity_via_acp_in_dir(&cli_path, method, Some(&state.paths.root))
        .await
        .map_err(|e| e.to_string())?;
    state.antigravity_acp.shutdown_all().await;
    Ok(probe)
}

#[tauri::command]
pub(crate) async fn ai_list_antigravity_models(
    state: State<'_, AppState>,
) -> Result<AntigravityProbeDto, String> {
    if state.antigravity_installing.load(Ordering::SeqCst) {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
    }
    let relay = state.relay_cfg.lock().await.clone();
    let policy_cfg = AiConfig {
        backend: AiBackend::Antigravity,
        ..AiConfig::default()
    };
    check_ai_relay_policy(&policy_cfg, &relay, AiOperation::ListModels)
        .map_err(|e| e.to_string())?;
    let cli_path = {
        let cfg = state.ai_config.lock().await;
        cfg.antigravity_path.clone()
    };
    Ok(probe_antigravity_cli_in_dir(&cli_path, Some(&state.paths.root)).await)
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
    state.antigravity_acp.shutdown_session(&sid).await;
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
        state.antigravity_acp.shutdown_session(&sid).await;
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
    state.antigravity_acp.shutdown_session(&sid).await;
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
        state.antigravity_acp.shutdown_session(&sid).await;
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
    if cfg.backend == AiBackend::Antigravity
        && state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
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
    let mcp_bridge_cfg = if matches!(cfg.backend, AiBackend::Zeroclaw | AiBackend::Antigravity) {
        state.mcp_bridge.endpoint_config_for(&cfg).await.map(|mut ep| {
            ep.url = state.mcp_bridge.mcp_url_for_session(&sid);
            ep
        })
    } else {
        None
    };
    let permission_cb: Option<AcpPermissionCallback> = if cfg.backend == AiBackend::Antigravity {
        let bridge = state.mcp_bridge.clone();
        Some(Arc::new(move |prompt: AcpPermissionPrompt| {
            let bridge = bridge.clone();
            Box::pin(async move {
                let risk = classify_antigravity_permission_risk(&prompt.kind, &prompt.tool_name);
                let grant_key = format!("agy_sys:{}:{}", prompt.kind, prompt.tool_name);
                let decision = bridge
                    .request_external_approval(
                        &prompt.session_id,
                        &prompt.tool_name,
                        &grant_key,
                        "system",
                        risk,
                        prompt.title,
                        prompt.summary,
                        prompt.details,
                    )
                    .await;
                map_external_approval_decision(decision)
            })
        }))
    } else {
        None
    };

    let sid_for_emit = sid.clone();
    let stream_res = ai_chat_stream_session_with_backends(
        &cfg,
        &relay,
        Some(&state.paths.root),
        Some(&state.zeroclaw_acp),
        Some(&state.antigravity_acp),
        &sid,
        &history,
        prompt_clean,
        Some(&cancel_token),
        mcp_bridge_cfg.as_ref(),
        permission_cb,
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
    let zc_acp_cancelled = state.zeroclaw_acp.cancel_session(&sid).await;
    let agy_acp_cancelled = state.antigravity_acp.cancel_session(&sid).await;
    Ok(had_token || mcp_cancelled || zc_acp_cancelled || agy_acp_cancelled)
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
    if cfg.backend == AiBackend::Antigravity
        && state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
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
    if cfg.backend == AiBackend::Antigravity
        && state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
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

fn valid_meme_request_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, ch)| match i {
            8 | 13 | 18 | 23 => ch == b'-',
            14 => ch == b'4',
            19 => matches!(ch, b'8' | b'9' | b'a' | b'b'),
            _ => ch.is_ascii_hexdigit(),
        })
}

const MEME_CANCELLED_CAP: usize = 64;

fn meme_cancelled_ids() -> &'static std::sync::Mutex<std::collections::VecDeque<String>> {
    static IDS: std::sync::OnceLock<std::sync::Mutex<std::collections::VecDeque<String>>> =
        std::sync::OnceLock::new();
    IDS.get_or_init(|| std::sync::Mutex::new(std::collections::VecDeque::new()))
}

fn record_meme_cancel_id(id: &str) {
    let mut guard = meme_cancelled_ids().lock().unwrap_or_else(|e| e.into_inner());
    if !guard.iter().any(|existing| existing == id) {
        if guard.len() >= MEME_CANCELLED_CAP {
            guard.pop_front();
        }
        guard.push_back(id.to_owned());
    }
}

fn consume_meme_cancel_id(id: &str) -> bool {
    let mut guard = meme_cancelled_ids().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(pos) = guard.iter().position(|existing| existing == id) {
        guard.remove(pos);
        return true;
    }
    false
}

struct MemeCancellation<'a> {
    app: &'a AppHandle,
    listeners: [tauri::EventId; 3],
    request_id: String,
    token: AiCancelToken,
}

impl<'a> MemeCancellation<'a> {
    fn listen(app: &'a AppHandle, request_id: String) -> Result<Self, String> {
        if !valid_meme_request_id(&request_id) {
            return Err("Mã yêu cầu gợi ý meme không hợp lệ.".into());
        }
        let token = AiCancelToken::new();
        let on_cancel = token.clone();
        let on_lock = token.clone();
        let on_logout = token.clone();
        let match_id = request_id.clone();
        let listeners = [
            app.listen("teza://meme-cancel", move |event| {
                if serde_json::from_str::<&str>(event.payload()).ok() == Some(match_id.as_str()) {
                    on_cancel.cancel();
                }
            }),
            app.listen("teza://passcode-locked", move |_| on_lock.cancel()),
            app.listen("teza://signing-out", move |_| on_logout.cancel()),
        ];
        if consume_meme_cancel_id(&request_id) {
            token.cancel();
        }
        Ok(Self { app, listeners, request_id, token })
    }
}

#[tauri::command]
pub(crate) async fn ai_cancel_meme_request(
    state: State<'_, AppState>,
    request_id: String,
) -> Result<(), String> {
    if !valid_meme_request_id(&request_id) {
        return Ok(());
    }
    record_meme_cancel_id(&request_id);
    let key = format!("meme-req:{request_id}");
    if let Some(token) = state.ai_cancel_tokens.lock().await.get(&key).cloned() {
        token.cancel();
    }
    Ok(())
}

impl Drop for MemeCancellation<'_> {
    fn drop(&mut self) {
        for listener in self.listeners {
            self.app.unlisten(listener);
        }
    }
}

fn validate_meme_provider(
    cfg: &AiConfig,
    backend: Option<AiBackend>,
    base_url: Option<&str>,
    model: Option<&str>,
) -> Result<(), String> {
    if cfg.backend == AiBackend::Antigravity {
        if backend != Some(AiBackend::Antigravity) || base_url.is_some()
            || model != Some(cfg.to_public().model.as_str())
        {
            return Err("MEME_CLI_MODEL".into());
        }
        return Ok(());
    }
    if cfg.backend != AiBackend::CloudApi || cfg.api_key.trim().is_empty() {
        return Err("Gợi ý meme cần Cloud API có khóa hoặc Antigravity CLI.".into());
    }
    let endpoint = validate_cloud_api_base_url(&cfg.api_base_url).map_err(|e| e.to_string())?;
    if backend != Some(cfg.backend)
        || base_url != Some(endpoint.as_str())
        || model != Some(cfg.effective_model().as_str())
    {
        return Err("Nhà cung cấp hoặc mẫu AI đã thay đổi. Vui lòng kiểm tra lại.".into());
    }
    Ok(())
}

async fn meme_account_uid(state: &AppState, epoch: u64, cfg: &AiConfig) -> Result<String, String> {
    if *state.ai_config.lock().await != *cfg {
        return Err("Cấu hình AI đã thay đổi. Vui lòng kiểm tra lại.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(cfg, &relay, AiOperation::Translate).map_err(|e| e.to_string())?;
    let session = state.session.lock().await;
    ensure_not_passcode_locked(&state.passcode_locked)?;
    if !session.is_authenticated()
        || session.profile.uid.trim().is_empty()
        || state.account.current_epoch() != epoch
    {
        return Err("Phiên đăng nhập không còn hợp lệ. Hãy mở lại trình tạo meme.".into());
    }
    Ok(session.profile.uid.clone())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn ai_compose_styled_message(
    app: AppHandle,
    state: State<'_, AppState>,
    instruction: String,
    preset: Option<String>,
    recipient_name: Option<String>,
    tone: Option<String>,
    lang: Option<String>,
    expected_backend: Option<AiBackend>,
    expected_api_base_url: Option<String>,
    expected_model: Option<String>,
    meme_photo: Option<AiMemePhotoDto>,
    meme_request_id: Option<String>,
) -> Result<AiComposedMessageDto, String> {
    let preset = preset.as_deref().unwrap_or("custom");
    let meme = if preset.trim() == "meme" {
        let epoch = state.account.current_epoch();
        let cancel = MemeCancellation::listen(&app, meme_request_id.unwrap_or_default())?;
        Some((epoch, cancel))
    } else if meme_request_id.is_some() {
        return Err("Mã yêu cầu chỉ dành cho gợi ý meme.".into());
    } else {
        None
    };
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi sử dụng.".into(),
        );
    }
    if cfg.backend == AiBackend::Antigravity
        && state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::Translate).map_err(|e| e.to_string())?;
    let tone = tone.as_deref().unwrap_or("warm");
    let lang = lang.as_deref().unwrap_or("vi");
    let recipient = recipient_name.as_deref().unwrap_or("");
    let Some((epoch, cancel)) = meme else {
        if meme_photo.is_some() || expected_backend.is_some() || expected_api_base_url.is_some()
            || expected_model.is_some()
        {
            return Err("Dữ liệu meme không hợp lệ cho tin nhắn này.".into());
        }
        return ai_compose_styled_message_with_relay(
            &cfg, &relay, Some(&state.paths.root), &instruction, preset, recipient, tone, lang,
        )
        .await
        .map_err(|e| e.to_string());
    };
    if !recipient.trim().is_empty() {
        return Err("Gợi ý meme không sử dụng tên người nhận.".into());
    }
    validate_meme_provider(
        &cfg,
        expected_backend,
        expected_api_base_url.as_deref(),
        expected_model.as_deref(),
    )?;
    let request = ai_compose_meme_with_relay(
        &cfg, &relay, Some(&state.paths.root), &instruction, tone, lang, meme_photo, &cancel.token,
    );
    guarded_meme_request(&state, epoch, &cfg, &cancel.request_id, &cancel.token, request).await
}

async fn guarded_meme_request<T>(
    state: &AppState,
    epoch: u64,
    cfg: &AiConfig,
    request_id: &str,
    token: &AiCancelToken,
    request: impl std::future::Future<Output = anyhow::Result<T>>,
) -> Result<T, String> {
    let id = format!("meme-req:{request_id}");
    state.ai_cancel_tokens.lock().await.insert(id.clone(), token.clone());
    let result = async {
        let uid = meme_account_uid(state, epoch, cfg).await?;
        let result = request.await;
        if meme_account_uid(state, epoch, cfg).await? != uid {
            return Err("Tài khoản đã thay đổi. Hãy mở lại trình tạo meme.".to_string());
        }
        result.map_err(|e| e.to_string())
    }
    .await;
    state.ai_cancel_tokens.lock().await.remove(&id);
    if token.is_cancelled() {
        return Err("MEME_CLI_CANCELLED".into());
    }
    result
}

fn validate_meme_image_caller(label: &str, backend: AiBackend) -> Result<(), String> {
    if backend != AiBackend::Antigravity
        || !(label == "main" || crate::commands::popout::is_chat_popout_label(label))
    {
        return Err("MEME_IMAGE_UNAVAILABLE".into());
    }
    Ok(())
}

#[cfg(windows)]
fn decode_meme_jpeg(bytes: &[u8], width: u32, height: u32) -> anyhow::Result<Vec<u8>> {
    use windows::Graphics::Imaging::{
        BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform, ColorManagementMode,
        ExifOrientationMode,
    };
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};

    anyhow::ensure!(bytes.len() <= 8 * 1024 * 1024 && (1..=4096).contains(&width)
        && (1..=4096).contains(&height), "MEME_IMAGE_OUTPUT");
    let writer = DataWriter::new()?;
    writer.WriteBytes(bytes)?;
    let stream = InMemoryRandomAccessStream::new()?;
    let written = stream.WriteAsync(&writer.DetachBuffer()?)?.join()?;
    anyhow::ensure!(written as usize == bytes.len(), "MEME_IMAGE_OUTPUT");
    stream.Seek(0)?;
    let decoder = BitmapDecoder::CreateWithIdAsync(BitmapDecoder::JpegDecoderId()?, &stream)?.join()?;
    anyhow::ensure!(decoder.FrameCount()? == 1 && decoder.PixelWidth()? == width
        && decoder.PixelHeight()? == height, "MEME_IMAGE_OUTPUT");
    for max_side in [2048u32, 1440, 1024] {
        let transform = BitmapTransform::new()?;
        let side = width.max(height).max(max_side);
        let w = (width * max_side / side).max(1);
        let h = (height * max_side / side).max(1);
        transform.SetScaledWidth(w)?;
        transform.SetScaledHeight(h)?;
        let rgba = decoder.GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8, BitmapAlphaMode::Ignore, &transform,
            ExifOrientationMode::IgnoreExifOrientation, ColorManagementMode::DoNotColorManage,
        )?.join()?.DetachPixelData()?;
        let mut rgb = Vec::with_capacity((w as usize) * (h as usize) * 3);
        let pixel_bytes = rgba.len() - (rgba.len() % 4);
        for i in (0..pixel_bytes).step_by(4) {
            rgb.extend_from_slice(&rgba[i..i + 3]);
        }
        let mut png_bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png_bytes, w, h);
            encoder.set_color(png::ColorType::Rgb);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::default());
            let mut writer = encoder.write_header()
                .map_err(|_| anyhow::anyhow!("MEME_IMAGE_OUTPUT"))?;
            writer.write_image_data(&rgb)
                .map_err(|_| anyhow::anyhow!("MEME_IMAGE_OUTPUT"))?;
        }
        if png_bytes.len() <= 8 * 1024 * 1024 {
            return Ok(png_bytes);
        }
    }
    anyhow::bail!("MEME_IMAGE_OUTPUT")
}

async fn meme_image_png(image: AiMemeImage) -> anyhow::Result<Vec<u8>> {
    match image {
        AiMemeImage::Png(bytes) => Ok(bytes),
        #[cfg(windows)]
        AiMemeImage::JpegForDecode { bytes, width, height } => {
            tokio::task::spawn_blocking(move || decode_meme_jpeg(&bytes, width, height))
                .await.ok().and_then(Result::ok).ok_or_else(|| anyhow::anyhow!("MEME_IMAGE_OUTPUT"))
        }
        #[cfg(not(windows))]
        AiMemeImage::JpegForDecode { .. } => anyhow::bail!("MEME_IMAGE_OUTPUT"),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn ai_generate_meme_image(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    meme_request_id: String,
    expected_backend: AiBackend,
    expected_model: String,
    mode: String,
    instruction: String,
    meme_photo: Option<AiMemePhotoDto>,
    aspect_ratio: Option<String>,
    style_preset: Option<String>,
    purpose: Option<String>,
) -> Result<tauri::ipc::Response, String> {
    validate_meme_image_caller(window.label(), expected_backend)?;
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let cancel = MemeCancellation::listen(&app, meme_request_id)?;
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled || cfg.backend != AiBackend::Antigravity
        || state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err("MEME_IMAGE_UNAVAILABLE".into());
    }
    validate_meme_provider(&cfg, Some(expected_backend), None, Some(&expected_model))?;
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::Translate).map_err(|e| e.to_string())?;
    let request = async {
        let image = ai_generate_studio_image_with_relay(
            &cfg,
            &relay,
            Some(&state.paths.root),
            &mode,
            &instruction,
            meme_photo,
            aspect_ratio.as_deref(),
            style_preset.as_deref(),
            purpose.as_deref(),
            &cancel.token,
        ).await?;
        meme_image_png(image).await
    };
    let png = guarded_meme_request(&state, epoch, &cfg, &cancel.request_id, &cancel.token, request).await?;
    Ok(tauri::ipc::Response::new(png))
}

#[tauri::command]
pub(crate) async fn ai_generate_card_design(
    state: State<'_, AppState>,
    instruction: String,
    preset: Option<String>,
    recipient_name: Option<String>,
    tone: Option<String>,
    lang: Option<String>,
) -> Result<AiCardDesignDto, String> {
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi sử dụng.".into(),
        );
    }
    if cfg.backend == AiBackend::Antigravity
        && state.antigravity_installing.load(Ordering::SeqCst)
    {
        return Err(
            "Đang tải và cài đặt Antigravity CLI, vui lòng đợi hoàn tất trước khi tiếp tục.".into(),
        );
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::Translate).map_err(|e| e.to_string())?;
    ai_generate_card_design_with_relay(
        &cfg,
        &relay,
        Some(&state.paths.root),
        &instruction,
        preset.as_deref().unwrap_or("custom"),
        recipient_name.as_deref().unwrap_or(""),
        tone.as_deref().unwrap_or("warm"),
        lang.as_deref().unwrap_or("vi"),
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
    state.antigravity_acp.shutdown_all().await;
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn meme_image_command_only_accepts_chat_windows_and_antigravity() {
        for allowed in ["main", "chat-popout-123"] {
            assert!(validate_meme_image_caller(allowed, AiBackend::Antigravity).is_ok());
            assert!(validate_meme_image_caller(allowed, AiBackend::CloudApi).is_err());
            assert!(validate_meme_image_caller(allowed, AiBackend::Zeroclaw).is_err());
        }
        for denied in ["", "media-viewer", "capture", "main-other", "teza-notify"] {
            assert!(validate_meme_image_caller(denied, AiBackend::Antigravity).is_err());
        }
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn meme_image_jpeg_decodes_only_verified_dimensions_and_strips_metadata() {
        let mut jpeg = Vec::new();
        let mut encoder = jpeg_encoder::Encoder::new(&mut jpeg, 90);
        encoder.add_app_segment(1, b"private metadata").unwrap();
        encoder.encode(&[20, 60, 170].repeat(32 * 16), 32, 16, jpeg_encoder::ColorType::Rgb).unwrap();
        let image = |width| AiMemeImage::JpegForDecode { bytes: jpeg.clone(), width, height: 16 };
        let png = meme_image_png(image(32)).await.unwrap();
        assert!(!png.windows(7).any(|w| w == b"private"));
        let mut reader = png::Decoder::new(std::io::Cursor::new(png)).read_info().unwrap();
        let mut rgb = [0; 32 * 16 * 3];
        let frame = reader.next_frame(&mut rgb).unwrap();
        assert_eq!((frame.width, frame.height, frame.color_type), (32, 16, png::ColorType::Rgb));
        assert!(rgb[0] < 40 && rgb[2] > 150);
        assert!(meme_image_png(image(31)).await.is_err());
        assert!(meme_image_png(image(4097)).await.is_err());
        let invalid = AiMemeImage::JpegForDecode { bytes: vec![0xff, 0xd8, 0xff, 0xd9], width: 1, height: 1 };
        assert_eq!(meme_image_png(invalid).await.unwrap_err().to_string(), "MEME_IMAGE_OUTPUT");
    }

    #[cfg(windows)]
    #[tokio::test]
    #[ignore = "Requires explicit opt-in to generate a synthetic image through the signed-in CLI"]
    async fn meme_image_antigravity_synthetic_smoke() {
        use base64::Engine as _;
        use std::io::Write as _;

        let mode = std::env::var("TEZA_MEME_IMAGE_SMOKE").unwrap_or_default();
        let (instruction, photo) = match mode.as_str() {
            "create" => ("An original sleepy capybara in a lilac scarf at a desk, bright cartoon, no text.", None),
            "edit" => {
                let mut rgba = [240, 246, 248, 255u8].repeat(256 * 256);
                for y in 96..208 {
                    for x in 52..204 {
                        let offset = (y * 256 + x) * 4;
                        let rgb = match (x, y) {
                            (80..=99 | 156..=175, 124..=145) => [255, 216, 42],
                            (98..=157, 172..=179) => [255, 255, 255],
                            _ => [43, 96, 222],
                        };
                        rgba[offset..offset + 3].copy_from_slice(&rgb);
                    }
                }
                let photo = serde_json::from_value(serde_json::json!({
                    "width": 256, "height": 256, "consent": true,
                    "rgbaBase64": base64::engine::general_purpose::STANDARD.encode(rgba),
                })).unwrap();
                ("Add a red triangular party hat above the figure. Keep every other shape, color, and position unchanged. No text.", Some(photo))
            }
            _ => panic!("Explicit TEZA_MEME_IMAGE_SMOKE opt-in required"),
        };
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).ancestors().nth(3).unwrap()
            .join("build/local/teza-meme-image-smoke");
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = AiConfig {
            enabled: true, backend: AiBackend::Antigravity, model: String::new(), ..AiConfig::default()
        };
        let image = zalo_core::ai::ai_generate_meme_image_with_relay(
            &cfg, &zalo_core::relay::RelayConfig::default(), None, &mode, instruction, photo, &AiCancelToken::new(),
        ).await.unwrap_or_else(|err| panic!("Image smoke failed: {err}"));
        let png = meme_image_png(image).await.unwrap();
        assert!(png.starts_with(b"\x89PNG\r\n\x1a\n") && png.len() <= 8 * 1024 * 1024);
        let output = dir.join(format!("{mode}-{}.png", chrono_now_ms()));
        let mut file = std::fs::OpenOptions::new().create_new(true).write(true).open(output).unwrap();
        file.write_all(&png).unwrap();
    }

    #[test]
    fn meme_request_ids_require_a_scoped_uuid() {
        let id = "0a7dd581-3c0a-4ec6-b411-92e1fb8cd9ca";
        assert!(valid_meme_request_id(id));
        assert!(!valid_meme_request_id(""));
        assert!(!valid_meme_request_id(&id.replace('-', ":")));
        assert!(!valid_meme_request_id(&id.replace("4ec6", "0ec6")));
        assert!(!valid_meme_request_id(&id.replace("b411", "3411")));
    }

    #[test]
    fn meme_early_cancel_id_is_recorded_and_consumed_once() {
        let id = "f47ac10b-58cc-4372-a567-0e02b2c3d479";
        let _ = consume_meme_cancel_id(id);
        assert!(!consume_meme_cancel_id(id));
        record_meme_cancel_id(id);
        record_meme_cancel_id(id);
        assert!(consume_meme_cancel_id(id));
        assert!(!consume_meme_cancel_id(id));
    }

    #[test]
    fn meme_antigravity_pins_default_or_selected_model_without_cloud_credentials() {
        let backend = Some(AiBackend::Antigravity);
        let mut cfg = AiConfig {
            enabled: true,
            backend: AiBackend::Antigravity,
            model: String::new(),
            api_base_url: String::new(),
            ..AiConfig::default()
        };
        assert!(cfg.api_key.is_empty());
        assert!(validate_meme_provider(&cfg, backend, None, Some("")).is_ok());
        assert!(validate_meme_provider(&cfg, backend, None, None).is_err());
        assert!(validate_meme_provider(&cfg, backend, Some(""), Some("")).is_err());
        assert!(validate_meme_provider(&cfg, Some(AiBackend::CloudApi), None, Some("")).is_err());
        cfg.model = "selected-model".into();
        assert!(validate_meme_provider(&cfg, backend, None, Some("selected-model")).is_ok());
        assert!(validate_meme_provider(&cfg, backend, None, Some("")).is_err());
        assert!(validate_meme_provider(&cfg, backend, None, Some("other")).is_err());
    }

    #[test]
    fn meme_provider_requires_the_reviewed_cloud_endpoint_and_model() {
        let mut cfg = AiConfig {
            enabled: true,
            backend: AiBackend::CloudApi,
            api_base_url: "https://example.org/v1/".into(),
            api_key: "test".into(),
            model: "vision-model".into(),
            ..AiConfig::default()
        };
        let backend = Some(AiBackend::CloudApi);
        let url = Some("https://example.org/v1");
        let model = Some("vision-model");
        assert!(validate_meme_provider(&cfg, backend, url, model).is_ok());
        assert!(validate_meme_provider(&cfg, None, url, model).is_err());
        assert!(validate_meme_provider(&cfg, backend, None, model).is_err());
        assert!(validate_meme_provider(&cfg, backend, url, None).is_err());
        assert!(validate_meme_provider(&cfg, backend, url, Some("other")).is_err());
        for other in ["https://example.org/other", "https://elsewhere.org/v1"] {
            assert!(validate_meme_provider(&cfg, backend, Some(other), model).is_err());
        }
        for other in [AiBackend::Antigravity, AiBackend::Zeroclaw] {
            cfg.backend = other;
            assert!(validate_meme_provider(&cfg, Some(other), url, model).is_err());
        }
        cfg.backend = AiBackend::CloudApi;
        cfg.api_key.clear();
        assert!(validate_meme_provider(&cfg, backend, url, model).is_err());
    }

    #[test]
    fn antigravity_permission_risk_classification() {
        assert_eq!(classify_antigravity_permission_risk("execute", "run"), "high");
        assert_eq!(
            classify_antigravity_permission_risk("command", "anything"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("shell", "anything"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("delete", "remove_file"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("other", "run_command"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("other", "PowerShell"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("other", "bash_exec"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("other", "rm_rf"),
            "high"
        );
        assert_eq!(
            classify_antigravity_permission_risk("edit", "write_file"),
            "medium"
        );
        assert_eq!(
            classify_antigravity_permission_risk("read", "read_file"),
            "medium"
        );
    }

    #[test]
    fn external_approval_decision_mapping() {
        assert_eq!(
            map_external_approval_decision(mcp_bridge::ExternalApprovalDecision::AllowOnce),
            AcpPermissionDecision::AllowOnce
        );
        assert_eq!(
            map_external_approval_decision(mcp_bridge::ExternalApprovalDecision::AllowSession),
            AcpPermissionDecision::AllowAlways
        );
        assert_eq!(
            map_external_approval_decision(mcp_bridge::ExternalApprovalDecision::Deny),
            AcpPermissionDecision::Deny
        );
        assert_eq!(
            map_external_approval_decision(mcp_bridge::ExternalApprovalDecision::Cancelled),
            AcpPermissionDecision::Cancelled
        );
        assert_eq!(
            map_external_approval_decision(mcp_bridge::ExternalApprovalDecision::Timeout),
            AcpPermissionDecision::Cancelled
        );
    }

    #[test]
    fn stage_config_after_antigravity_install_clears_stale_models() {
        let cloud_cfg = AiConfig {
            backend: AiBackend::CloudApi,
            model: "llama-3.3-70b-versatile".to_string(),
            ..AiConfig::default()
        };
        let from_cloud = stage_config_after_antigravity_install(&cloud_cfg, "C:\\agy\\agy.exe");
        assert_eq!(from_cloud.backend, AiBackend::Antigravity);
        assert_eq!(from_cloud.antigravity_path, "C:\\agy\\agy.exe");
        assert_eq!(from_cloud.model, "");

        let zc_cfg = AiConfig {
            backend: AiBackend::Zeroclaw,
            model: "default".to_string(),
            ..AiConfig::default()
        };
        let from_zc = stage_config_after_antigravity_install(&zc_cfg, "C:\\agy\\agy.exe");
        assert_eq!(from_zc.backend, AiBackend::Antigravity);
        assert_eq!(from_zc.model, "");

        let agy_default_cfg = AiConfig {
            backend: AiBackend::Antigravity,
            model: " default ".to_string(),
            ..AiConfig::default()
        };
        let from_agy_default =
            stage_config_after_antigravity_install(&agy_default_cfg, "C:\\agy\\agy.exe");
        assert_eq!(from_agy_default.model, "");

        let agy_custom_cfg = AiConfig {
            backend: AiBackend::Antigravity,
            model: "gemini-3-pro".to_string(),
            ..AiConfig::default()
        };
        let from_agy_custom =
            stage_config_after_antigravity_install(&agy_custom_cfg, "C:\\agy\\agy.exe");
        assert_eq!(from_agy_custom.model, "gemini-3-pro");
    }

    #[test]
    fn zeroclaw_install_relay_policy_blocks_when_relay_is_active() {
        let policy_cfg = AiConfig {
            backend: AiBackend::Zeroclaw,
            ..AiConfig::default()
        };
        let relay_on = zalo_core::relay::RelayConfig {
            enabled: true,
            ..zalo_core::relay::RelayConfig::default()
        };
        assert!(
            check_ai_relay_policy(&policy_cfg, &relay_on, AiOperation::Chat).is_err(),
            "Relay policy must block ZeroClaw install/chat when Relay is enabled"
        );

        let relay_off = zalo_core::relay::RelayConfig::default();
        assert!(check_ai_relay_policy(&policy_cfg, &relay_off, AiOperation::Chat).is_ok());
    }
}
