//! Tauri IPC commands for configuring, supervising, seeding, and simulating the Multi-Role Bot.
use serde_json::Value;
use tauri::{Emitter, Manager, State, WebviewWindow};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::parallel::{self, Query};
use crate::{file_dialog, runtime, AppState};

use super::memory::{list_primary_seed_candidates, now_ms, seed_from_primary};
use super::prompt::run_simulation;
use super::runner::execute_send_reply;
use super::storage::{sanitize_contact, sanitize_topic};
use super::types::{
    BotConfig, BotContactProfile, BotMemoryStats, BotMemoryStore, BotPrimarySeedCandidate,
    BotProfileThreadOption, BotSeedFromPrimaryRequest, BotSeedResult, BotSimulateRequest,
    BotSimulateResult, BotStatusSnapshot, BotTopicMemory,
};
use super::BotManager;

fn require_main_unlocked(window: &WebviewWindow, state: &AppState) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Chỉ cửa sổ chính mới được thao tác cấu hình Trợ lý Bot.".into());
    }
    ensure_not_passcode_locked(&state.passcode_locked)
}

#[tauri::command]
pub(crate) async fn bot_ai_service_status(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
) -> Result<super::ai_source::ServiceStatus, String> {
    require_main_unlocked(&window, &state)?;
    let cfg = mgr.config.lock().await.clone();
    let profiles = window.state::<crate::profiles::Profiles>();
    let service = super::ai_source::resolve(&state, &profiles, &cfg).await;
    require_main_unlocked(&window, &state)?;
    Ok(super::ai_source::ServiceStatus::describe(&cfg, service))
}

#[tauri::command]
pub(crate) async fn bot_get_status(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
) -> Result<BotStatusSnapshot, String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    let cfg = mgr.config.lock().await.clone();
    let mem = mgr.memory.lock().await;
    let memory_stats = BotMemoryStats {
        contact_count: mem.contacts.len(),
        topic_count: mem.topics.len(),
    };
    drop(mem);
    let paused_threads = mgr.guard.lock().await.paused_threads(now_ms());
    let restore_error = mgr.restore_error.lock().await.clone();
    Ok(BotStatusSnapshot {
        restore_error,
        config: cfg,
        active_debounce_count: mgr.debounce_seq.lock().await.len(),
        in_flight_count: mgr.active_cancels.lock().await.len(),
        pending_drafts: mgr.pending_drafts.lock().await.clone(),
        handoffs: mgr.handoffs.lock().await.clone(),
        recent_activity: mgr.activity.lock().await.clone(),
        memory_stats,
        paused_threads,
    })
}

#[tauri::command]
pub(crate) async fn bot_save_config(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    config: BotConfig,
) -> Result<BotConfig, String> {
    require_main_unlocked(&window, &state)?;
    let profiles = window.state::<crate::profiles::Profiles>();
    let saved = mgr.apply_config(&state, &profiles, config, false, false).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &saved.profile_key);
    Ok(saved)
}

#[tauri::command]
pub(crate) async fn bot_emergency_stop(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    stopped: bool,
) -> Result<BotConfig, String> {
    require_main_unlocked(&window, &state)?;
    let next = BotConfig { emergency_stopped: stopped, ..Default::default() };
    let profiles = window.state::<crate::profiles::Profiles>();
    let saved = mgr.apply_config(&state, &profiles, next, true, false).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &saved.profile_key);
    Ok(saved)
}

#[tauri::command]
pub(crate) async fn bot_list_threads_for_profile(
    window: WebviewWindow,
    state: State<'_, AppState>,
    profile_key: String,
) -> Result<Vec<BotProfileThreadOption>, String> {
    require_main_unlocked(&window, &state)?;
    let key = profile_key.trim();
    if key.is_empty() {
        return Ok(Vec::new());
    }
    let val = parallel::query_profile_internal(window.app_handle(), key, Query::List).await?;
    let rows = val
        .get("rows")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let out = rows
        .into_iter()
        .filter_map(|r| {
            let id = r.get("id")?.as_str()?.to_string();
            let title = r.get("title").and_then(Value::as_str).unwrap_or(&id).to_string();
            let kind = r.get("kind").and_then(Value::as_str).unwrap_or("direct").to_string();
            if kind == "cloud" {
                return None;
            }
            Some(BotProfileThreadOption {
                id,
                title,
                kind,
                unread: r.get("unread").and_then(Value::as_i64).unwrap_or(0),
                ts: r.get("ts").and_then(Value::as_i64).unwrap_or(0),
            })
        })
        .collect();
    Ok(out)
}

#[tauri::command]
pub(crate) async fn bot_approve_draft(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    draft_id: String,
    edited_text: Option<String>,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let lease = mgr.generation.read().await;
    let ticket = *lease;
    let cfg = mgr.config.lock().await.clone();
    let (draft, lane) = {
        let mut drafts = mgr.pending_drafts.lock().await;
        let pos = drafts
            .iter()
            .position(|d| d.id == draft_id)
            .ok_or("Bản nháp không còn tồn tại.")?;
        if !cfg.enabled || cfg.emergency_stopped || cfg.profile_key != drafts[pos].profile_key {
            return Err("Bot đã dừng hoặc đã chuyển tài khoản.".into());
        }
        if drafts[pos].action != "react" {
            if let Some(ref text) = edited_text {
                if text.trim().is_empty() {
                    return Err("Nội dung phản hồi không được để trống.".into());
                }
            }
        }
        let d = drafts.remove(pos);
        let lane = mgr
            .lanes
            .lock()
            .await
            .entry(d.thread_id.clone())
            .or_default()
            .clone();
        (d, lane)
    };
    drop(lease);
    let mut draft = draft;
    if let Some(text) = edited_text {
        draft.reply_text = text;
    }
    // Serialize with any concurrent turn on the same thread to prevent false human takeover.
    let _serial = lane.lock().await;
    let result = execute_send_reply(window.app_handle(), ticket, &mut draft).await;
    if let Err(err) = result {
        let current_gen = mgr.generation.read().await;
        if *current_gen == ticket && mgr.config.lock().await.profile_key == draft.profile_key {
            let mut drafts = mgr.pending_drafts.lock().await;
            drafts.insert(0, draft);
            drafts.truncate(40);
        }
        let _ = window.app_handle().emit_to("main", "teza://bot-status", "");
        return Err(err);
    }
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &draft.profile_key);
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_dismiss_draft(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    draft_id: String,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    mgr.pending_drafts.lock().await.retain(|d| d.id != draft_id);
    let _ = window.app_handle().emit_to("main", "teza://bot-status", "");
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_resolve_handoff(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    handoff_id: String,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    let mut list = mgr.handoffs.lock().await;
    if let Some(item) = list.iter_mut().find(|h| h.id == handoff_id) {
        item.resolved = true;
    }
    drop(list);
    let _ = window.app_handle().emit_to("main", "teza://bot-status", "");
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_clear_human_takeover(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    thread_id: String,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    mgr.guard.lock().await.clear_human_takeover(&thread_id);
    let _ = window.app_handle().emit_to("main", "teza://bot-status", "");
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_list_memory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
) -> Result<BotMemoryStore, String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    mgr.require_memory_owner(&profile_key).await?;
    Ok(mgr.memory.lock().await.clone())
}

// Run inside write_memory so a simultaneous observation/import cannot race creation.
fn save_manual_record<T>(
    records: &mut std::collections::HashMap<String, T>,
    key: &str,
    record: T,
    create_only: bool,
    capacity: usize,
) -> Result<(), String> {
    match (records.contains_key(key), create_only) {
        (true, true) => {
            return Err("Mã này đã có trong trí nhớ. Hãy mở mục hiện có để chỉnh sửa.".into())
        }
        (false, false) => return Err("Mục này không còn tồn tại. Hãy tải lại trí nhớ.".into()),
        (false, true) if records.len() >= capacity => {
            return Err("Trí nhớ đã đầy. Hãy xóa bớt mục trước khi thêm mới.".into());
        }
        _ => {}
    }
    records.insert(key.to_owned(), record);
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_upsert_contact_memory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
    mut profile: BotContactProfile,
    create_only: bool,
) -> Result<BotContactProfile, String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    profile.updated_ts = now_ms();
    let clean = sanitize_contact(profile);
    if clean.sender_id.is_empty() {
        return Err("Thiếu mã người dùng (senderId).".into());
    }
    mgr.write_memory(&state.shared_root, &profile_key, |mem| {
        save_manual_record(
            &mut mem.contacts,
            &clean.sender_id,
            clean.clone(),
            create_only,
            super::storage::MAX_CONTACTS,
        )
    }).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &profile_key);
    Ok(clean)
}

#[tauri::command]
pub(crate) async fn bot_delete_contact_memory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
    sender_id: String,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    mgr.write_memory(&state.shared_root, &profile_key, |mem| {
        mem.contacts.remove(sender_id.trim());
        Ok(())
    }).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &profile_key);
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_upsert_topic_memory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
    mut topic: BotTopicMemory,
    create_only: bool,
) -> Result<BotTopicMemory, String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    topic.updated_ts = now_ms();
    let clean = sanitize_topic(topic);
    if clean.thread_id.is_empty() {
        return Err("Thiếu mã hội thoại (threadId).".into());
    }
    mgr.write_memory(&state.shared_root, &profile_key, |mem| {
        save_manual_record(
            &mut mem.topics,
            &clean.thread_id,
            clean.clone(),
            create_only,
            super::storage::MAX_TOPICS,
        )
    }).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &profile_key);
    Ok(clean)
}

#[tauri::command]
pub(crate) async fn bot_delete_topic_memory(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
    thread_id: String,
) -> Result<(), String> {
    require_main_unlocked(&window, &state)?;
    let _lease = mgr.generation.read().await;
    mgr.write_memory(&state.shared_root, &profile_key, |mem| {
        mem.topics.remove(thread_id.trim());
        Ok(())
    }).await?;
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &profile_key);
    Ok(())
}

#[tauri::command]
pub(crate) async fn bot_list_primary_seed_sources(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<BotPrimarySeedCandidate>, String> {
    require_main_unlocked(&window, &state)?;
    list_primary_seed_candidates(&state).await
}

#[tauri::command]
pub(crate) async fn bot_preview_seed(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    profile_key: String,
    request: BotSeedFromPrimaryRequest,
) -> Result<super::seed_plan::Preview, String> {
    require_main_unlocked(&window, &state)?;
    let lease = mgr.generation.read().await;
    if profile_key.is_empty() || mgr.config.lock().await.profile_key != profile_key {
        return Err("Hãy chọn lại tài khoản Bot.".into());
    }
    let generation = *lease;
    let epoch = state.account.current_epoch();
    let before = mgr.memory.lock().await.clone();
    drop(lease);
    let mut next = before.clone();
    let counts = seed_from_primary(&state, &mut next, &request).await?;
    let plan = super::seed_plan::Plan::prepare(profile_key, generation, epoch, before, next, counts)?;
    let lease = mgr.generation.read().await;
    require_main_unlocked(&window, &state)?;
    if generation != *lease || epoch != state.account.current_epoch() {
        return Err("Tài khoản đã thay đổi. Hãy xem trước lại.".into());
    }
    let preview = plan.preview.clone();
    *mgr.seed_preview.lock().await = Some(plan);
    Ok(preview)
}

#[tauri::command]
pub(crate) async fn bot_seed_from_primary(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    token: String,
) -> Result<BotSeedResult, String> {
    require_main_unlocked(&window, &state)?;
    let lease = mgr.generation.read().await;
    let key = mgr.config.lock().await.profile_key.clone();
    let plan = mgr
        .seed_preview
        .lock()
        .await
        .take()
        .ok_or("Hãy xem trước dữ liệu trước khi nạp.")?;
    let write_res = mgr
        .write_memory(&state.shared_root, &key, |mem| {
            require_main_unlocked(&window, &state)?;
            *mem = plan.reviewed(&token, &key, *lease, state.account.current_epoch(), mem)?;
            Ok(())
        })
        .await;
    if let Err(err) = write_res {
        // Restore preview if token/epoch was still current and write failed transiently.
        let mut slot = mgr.seed_preview.lock().await;
        if slot.is_none() {
            *slot = Some(plan);
        }
        return Err(err);
    }
    let _ = window.app_handle().emit_to("main", "teza://bot-status", &key);
    Ok(plan.preview.counts)
}

#[tauri::command]
pub(crate) async fn bot_pick_knowledge_dir(
    window: WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    require_main_unlocked(&window, &state)?;
    let hwnd = runtime::webview_window_hwnd(&window, window.app_handle());
    tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(hwnd, "Chọn thư mục tài liệu tri thức cho Vai trò Bot")
            .map(|opt| opt.map(|p| p.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn bot_test_simulate(
    window: WebviewWindow,
    state: State<'_, AppState>,
    mgr: State<'_, BotManager>,
    request: BotSimulateRequest,
) -> Result<BotSimulateResult, String> {
    require_main_unlocked(&window, &state)?;
    run_simulation(&state, &mgr, &window.state::<crate::profiles::Profiles>(), request).await
}

#[cfg(test)]
mod manual_record_tests {
    use super::save_manual_record;

    #[test]
    fn creation_never_replaces_or_evicts_existing_records() {
        let mut records = std::collections::HashMap::new();
        save_manual_record(&mut records, "id", ("notes", 37), true, 1).unwrap();
        assert!(save_manual_record(&mut records, "id", ("", 0), true, 1).is_err());
        assert!(save_manual_record(&mut records, "new", ("", 0), true, 1).is_err());
        assert!(save_manual_record(&mut records, "deleted", ("", 0), false, 1).is_err());
        assert_eq!(records.len(), 1);
        assert_eq!(records["id"], ("notes", 37));
        save_manual_record(&mut records, "id", ("edited", 37), false, 1).unwrap();
        assert_eq!(records["id"], ("edited", 37));
    }
}
