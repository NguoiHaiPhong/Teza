//! Account runtime lifecycle (`AccountRuntime` / `AppState`), shared DTOs, and WebSocket worker.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::ipc::InvokeBody;
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::{Mutex, RwLock};
use tokio::task::JoinHandle;

use zalo_core::ai::{AiCancelToken, AiConfig, ZeroClawAcpManager};
use zalo_core::antigravity_acp::AntigravityAcpManager;
use zalo_core::chat::parser::{
    format_thread_preview, is_raw_numeric_id, parse_ws_event, WsParsedAction,
};
use zalo_core::chat::threads;
use zalo_core::chat::{ChatFolderDto, MessageDto, ThreadDto, ThreadKind};
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::MediaVault;
use zalo_core::relay::RelayConfig;
use zalo_core::session::{AccountProfile, Session, SessionError};
use zalo_core::socket::{self, WsSignal};
use zalo_core::store::{MessageStore, MessageStoreReader};
use zalo_core::translate::TranslateConfig;

use crate::commands::ai::{bump_all_ai_session_epochs, cancel_all_ai_tokens};
use crate::commands::chat::{
    is_server_msg_id, parse_message_poll_dto, real_poll_id_for_dedupe, update_local_poll_message,
    upsert_incoming_message, upsert_incoming_message_with_orphans,
};
use crate::commands::media::{
    classify_ws_auto_cache_kind, rebind_media_vault_unlocked, should_auto_cache_kind,
    validate_teza_media_remote_url,
};
use crate::commands::sync::GDriveRuntime;
use crate::delta::{emit_core_delta_for_app, CoreDeltaOp, ThreadDeltaPatch};
use crate::{call, local_api, mcp_bridge, notify_popup, scheduler, webapp_accounts};

pub(crate) const MAX_STAGED_RAW_UPLOADS: usize = 16;
pub(crate) const STAGED_RAW_UPLOAD_TTL_MS: i64 = 30 * 60 * 1000;

#[derive(Debug, Clone)]
pub struct StagedRawUpload {
    pub path: PathBuf,
    pub file_name: String,
    pub bytes_written: u64,
    pub created_ms: i64,
}

/// Per-account isolated runtime boundary (inspired by `tdesktop`'s `Main::Domain`).
///
/// Groups every session, SQLite store/WAL reader, encrypted media vault, GDrive sync,
/// WebSocket/QR task, call manager, scheduler, AI session guard, and monotonic delta
/// epoch/sequence owned by the active Zalo account.
pub struct AccountRuntime {
    pub session: Arc<Mutex<Session>>,
    pub store: Arc<Mutex<MessageStore>>,
    pub store_reader: Arc<RwLock<Arc<MessageStoreReader>>>,
    pub media_vault: Arc<RwLock<Arc<MediaVault>>>,
    pub gdrive: Arc<GDriveRuntime>,
    pub ws_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    pub qr_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    pub qr_generation: Arc<AtomicU64>,
    pub active_thread_id: Arc<Mutex<Option<String>>>,
    pub call_mgr: Arc<call::CallManager>,
    pub scheduler: scheduler::SchedulerHandle,
    pub ai_cancel_tokens: Arc<Mutex<HashMap<String, AiCancelToken>>>,
    pub ai_session_epochs: Arc<Mutex<HashMap<String, u64>>>,
    pub account_epoch: Arc<AtomicU64>,
    pub delta_seq: Arc<AtomicU64>,
}

impl AccountRuntime {
    pub fn current_epoch(&self) -> u64 {
        self.account_epoch.load(Ordering::Acquire)
    }

    /// Advance the account epoch on account bind/switch/logout/expiry so stale
    /// in-flight `core://delta` envelopes from a prior session are discarded.
    pub fn bump_epoch(&self) -> u64 {
        self.account_epoch.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn next_delta_seq(&self) -> u64 {
        self.delta_seq.fetch_add(1, Ordering::AcqRel) + 1
    }
}

pub struct AppState {
    pub paths: StoragePaths,
    pub account: AccountRuntime,
    pub media_protocol_token: String,
    pub translate_cfg: Arc<Mutex<TranslateConfig>>,
    pub relay_cfg: Arc<Mutex<RelayConfig>>,
    pub pending_update: Arc<Mutex<Option<tauri_plugin_updater::Update>>>,
    pub close_to_tray: Arc<AtomicBool>,
    pub allow_exit: Arc<AtomicBool>,
    pub passcode_locked: Arc<AtomicBool>,
    pub notify_popup: notify_popup::NotifyPopupController,
    pub webapp_op_lock: Arc<Mutex<()>>,
    pub webapp_epoch: Arc<AtomicU64>,
    pub webapp_base_urls: Arc<Mutex<HashMap<String, String>>>,
    pub webapp_last_popup_ms: Arc<AtomicU64>,
    pub webapp_accounts: Arc<Mutex<webapp_accounts::WebAppAccountStore>>,
    pub recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
    pub approved_attachment_paths: Arc<std::sync::Mutex<VecDeque<PathBuf>>>,
    pub staged_raw_uploads: Arc<std::sync::Mutex<HashMap<String, StagedRawUpload>>>,
    pub upload_cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    pub ai_config: Arc<Mutex<AiConfig>>,
    pub zeroclaw_acp: ZeroClawAcpManager,
    pub zeroclaw_install_lock: Arc<Mutex<()>>,
    pub zeroclaw_installing: Arc<AtomicBool>,
    pub antigravity_acp: AntigravityAcpManager,
    pub antigravity_install_lock: Arc<Mutex<()>>,
    pub antigravity_installing: Arc<AtomicBool>,
    pub local_api: Arc<local_api::LocalApiManager>,
    pub mcp_bridge: Arc<mcp_bridge::TezaMcpBridge>,
}

impl std::ops::Deref for AppState {
    type Target = AccountRuntime;

    fn deref(&self) -> &Self::Target {
        &self.account
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotifyToastPayload {
    pub thread_id: String,
    pub title: String,
    pub body: String,
    pub avatar: String,
    pub theme: String,
    pub position: String,
    pub duration_ms: u64,
    #[serde(default)]
    pub is_buzz: bool,
    #[serde(default)]
    pub buzz_streak: u32,
}

pub(crate) fn compute_notify_shake_offsets(scale: f64) -> Vec<(i32, i32)> {
    let max_amp = (10.0 * scale.max(0.5)).round() as i32;
    let frames = 26usize;
    let mut out = Vec::with_capacity(frames);
    for i in 0..(frames - 1) {
        let t = i as f64 / (frames - 1) as f64;
        let decay = 1.0 - t;
        let step_x = if i % 2 == 0 { 1.0 } else { -1.0 };
        let step_y = if i % 4 < 2 { 1.0 } else { -1.0 };
        let dx = (step_x * max_amp as f64 * decay).round() as i32;
        let dy = (step_y * (max_amp as f64 * 0.45) * decay).round() as i32;
        out.push((dx, dy));
    }
    out.push((0, 0));
    out
}

pub(crate) const TOAST_LOGICAL_W: f64 = 320.0;
pub(crate) const TOAST_LOGICAL_H_COMPACT: f64 = 72.0;
pub(crate) const TOAST_LOGICAL_H_TALL: f64 = 86.0;
pub(crate) const TOAST_MARGIN: f64 = 16.0;

pub(crate) fn compute_toast_logical_size(body: &str) -> (f64, f64) {
    let trimmed = body.trim();
    if trimmed.contains('\n') || trimmed.chars().count() > 38 {
        (TOAST_LOGICAL_W, TOAST_LOGICAL_H_TALL)
    } else {
        (TOAST_LOGICAL_W, TOAST_LOGICAL_H_COMPACT)
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_notify_position_for_size(
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
    win_w: u32,
    win_h: u32,
    scale: f64,
    position: &str,
) -> (i32, i32) {
    let pm = (TOAST_MARGIN * scale).round().max(0.0) as i32;
    let ww = work_w as i32;
    let wh = work_h as i32;
    let pw = (win_w as i32).min(ww.max(1));
    let ph = (win_h as i32).min(wh.max(1));
    let max_x = work_x + (ww - pw).max(0);
    let max_y = work_y + (wh - ph).max(0);
    let left_x = (work_x + pm).clamp(work_x, max_x);
    let right_x = (work_x + ww - pw - pm).clamp(work_x, max_x);
    let top_y = (work_y + pm).clamp(work_y, max_y);
    let bottom_y = (work_y + wh - ph - pm).clamp(work_y, max_y);
    match position {
        "top-left" => (left_x, top_y),
        "top-right" => (right_x, top_y),
        "bottom-left" => (left_x, bottom_y),
        _ => (right_x, bottom_y),
    }
}

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn compute_notify_position(
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
    scale: f64,
    position: &str,
) -> (i32, i32) {
    let pw = (TOAST_LOGICAL_W * scale).round() as u32;
    let ph = (TOAST_LOGICAL_H_COMPACT * scale).round() as u32;
    compute_notify_position_for_size(work_x, work_y, work_w, work_h, pw, ph, scale, position)
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum AuthStatusDto {
    NeedsQr,
    #[allow(dead_code)] // Retained for IPC schema parity with frontend `AuthStatus`
    Expired { reason: String },
    Authenticated { profile: AccountProfile },
}

#[derive(Debug, Clone, Serialize)]
pub struct AppBootstrapSnapshotDto {
    pub auth: AuthStatusDto,
    pub threads: Vec<ThreadDto>,
    pub has_more_threads: bool,
    pub selected_thread_id: Option<String>,
    pub initial_messages: Vec<MessageDto>,
    pub has_more_messages: bool,
    pub folders: Vec<ChatFolderDto>,
    pub has_hidden_pin: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct QrStartDto {
    pub token_id: String,
    pub qr_svg: String,
    pub qr_timeout: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessagesPageDto {
    pub messages: Vec<MessageDto>,
    pub has_more: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct MessagesAroundResult {
    pub messages: Vec<MessageDto>,
    pub has_more: bool,
    pub has_newer: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct ThreadMessagesSyncedPayload {
    pub thread_id: String,
    pub messages: Vec<MessageDto>,
    pub has_more: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SocialWsEventDto {
    pub kind: String,
    pub thread_id: Option<String>,
    pub user_id: Option<String>,
    pub self_removed: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct AttachmentMetaDto {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub is_image: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct UploadProgressPayload {
    pub upload_id: String,
    pub thread_id: String,
    pub file_name: String,
    pub bytes_sent: u64,
    pub total_bytes: u64,
    pub stage: String,
}

pub(crate) async fn cancel_all_upload_flags(
    flags: &Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
) {
    let mut map = flags.lock().await;
    for (_, flag) in map.drain() {
        flag.store(true, Ordering::Release);
    }
}

pub(crate) fn expired_code(err: &anyhow::Error) -> Option<i64> {
    match err.downcast_ref::<SessionError>() {
        Some(SessionError::Expired { code }) => Some(*code),
        _ => None,
    }
}

pub(crate) async fn rebind_store_and_reader(
    store_arc: &Arc<Mutex<MessageStore>>,
    store_reader_arc: &Arc<RwLock<Arc<MessageStoreReader>>>,
    db_path: &Path,
    recover_schedules: bool,
) {
    let db_path_owned = db_path.to_path_buf();
    let opened = tokio::task::spawn_blocking(
        move || -> anyhow::Result<(MessageStore, MessageStoreReader)> {
            let store = open_message_store_with_recovery(&db_path_owned);
            let (store, reader) = match store.create_reader() {
                Ok(reader) => (store, reader),
                Err(err) => {
                    eprintln!(
                        "[teza][store] Failed to create WAL reader for {} ({err}); quarantining and reopening fresh store",
                        db_path_owned.display()
                    );
                    drop(store);
                    quarantine_corrupt_store_files(&db_path_owned, chrono_now_ms().max(1));
                    let fresh = open_message_store_with_recovery(&db_path_owned);
                    let fresh_reader = fresh.create_reader()?;
                    (fresh, fresh_reader)
                }
            };
            if recover_schedules {
                let _ = store.recover_stuck_sending_schedules(chrono_now_ms());
            }
            store.spawn_background_fts_warmup_delayed(std::time::Duration::from_millis(1200));
            Ok((store, reader))
        },
    )
    .await;
    match opened {
        Ok(Ok((new_store, new_reader))) => {
            let mut store_guard = store_arc.lock().await;
            let mut reader_guard = store_reader_arc.write().await;
            *store_guard = new_store;
            *reader_guard = Arc::new(new_reader);
        }
        Ok(Err(err)) => {
            eprintln!(
                "[teza][store] rebind_store_and_reader failed for {}: {err}",
                db_path.display()
            );
        }
        Err(join_err) => {
            eprintln!(
                "[teza][store] rebind_store_and_reader task failed for {}: {join_err}",
                db_path.display()
            );
        }
    }
}

pub(crate) async fn clear_expired_session(
    app: &AppHandle,
    sess_arc: &Arc<Mutex<Session>>,
    ws_task_arc: Option<&Arc<Mutex<Option<JoinHandle<()>>>>>,
    paths: &StoragePaths,
    reason: String,
    emit_event: bool,
) {
    if let Some(ws_arc) = ws_task_arc {
        if let Some(handle) = ws_arc.lock().await.take() {
            handle.abort();
        }
    } else if let Some(st) = app.try_state::<AppState>() {
        if let Some(handle) = st.ws_task.lock().await.take() {
            handle.abort();
        }
    }
    {
        let mut sess = sess_arc.lock().await;
        if let Ok(fresh) = Session::new_with_relay(sess.relay.clone()) {
            *sess = fresh;
        } else {
            sess.zpw_sek = None;
            sess.secret_key = None;
        }
    }
    if let Some(st) = app.try_state::<AppState>() {
        *st.active_thread_id.lock().await = None;
        st.account.bump_epoch();
        bump_all_ai_session_epochs(&st.ai_session_epochs).await;
        cancel_all_ai_tokens(&st.ai_cancel_tokens).await;
        cancel_all_upload_flags(&st.upload_cancel_flags).await;
        st.mcp_bridge.reset_for_logout().await;
        st.zeroclaw_acp.shutdown_all().await;
        st.antigravity_acp.shutdown_all().await;
        st.call_mgr.teardown_for_session(Some(app), sess_arc).await;
        {
            let prev_vault = st.media_vault.read().await.clone();
            prev_vault.flush_access_touches(&st.store).await;
        }
        // #4: Swap store to anonymous `history.db` (matching `auth_logout`) so
        // expired sessions never leave the previous account's SQLite DB mounted.
        let fallback_db = st.paths.history_db(None);
        rebind_store_and_reader(&st.store, &st.store_reader, &fallback_db, false).await;
        st.scheduler.notify_changed();
        rebind_media_vault_unlocked(&st.media_vault, &st.paths, None).await;
        st.gdrive
            .clear_for_logout_and_emit(app, &st.relay_cfg, &st.store)
            .await;
    }
    let session_path = paths.session_file();
    if session_path.exists() {
        let _ = std::fs::remove_file(&session_path);
    }
    if emit_event {
        let _ = app.emit("core://auth-expired", reason);
    }
}

pub(crate) async fn clear_expired_session_for_app(
    app: &AppHandle,
    reason: String,
    emit_event: bool,
) {
    if let Some(st) = app.try_state::<AppState>() {
        clear_expired_session(
            app,
            &st.session,
            Some(&st.ws_task),
            &st.paths,
            reason,
            emit_event,
        )
        .await;
    }
}

pub(crate) fn classify_ws_message_unread(
    is_outgoing: bool,
    active_thread_id: Option<&str>,
    msg_thread_id: &str,
    main_focused: bool,
) -> (bool, bool) {
    if is_outgoing {
        return (false, true);
    }
    let is_active_and_focused = main_focused && active_thread_id == Some(msg_thread_id);
    if is_active_and_focused {
        (false, true)
    } else {
        (true, false)
    }
}

/// Returns `true` when an incoming WS message is an unchanged replay of a row already stored in
/// SQLite (e.g. from `CMD_PULL_MSG_*` offline queue replay), allowing `ws_worker` to skip
/// redundant AES-GCM writes, FTS5 rewrites, unread counter inflation, and UI event storms.
pub(crate) fn is_duplicate_ws_message_replay(
    existing: &MessageDto,
    incoming: &MessageDto,
) -> bool {
    existing.is_recalled == incoming.is_recalled
        && existing.is_pinned == incoming.is_pinned
        && existing.text == incoming.text
        && existing.msg_type == incoming.msg_type
        && existing.attachment_url == incoming.attachment_url
        && existing.attachment_name == incoming.attachment_name
        && (incoming.quote.is_none() || existing.quote == incoming.quote)
        && (incoming.reactions.is_empty() || existing.reactions == incoming.reactions)
        && (existing.sender_name == incoming.sender_name
            || incoming.sender_name.is_empty()
            || incoming.sender_name == incoming.sender_id
            || is_raw_numeric_uid_like(&incoming.sender_name))
}

/// Extends [`classify_ws_message_unread`] with persistence & read-watermark guards so already-stored
/// or already-read historical messages never inflate `unread_count` or cause badge flickering.
#[allow(clippy::too_many_arguments)]
pub(crate) fn classify_ws_message_unread_with_state(
    is_outgoing: bool,
    active_thread_id: Option<&str>,
    msg_thread_id: &str,
    main_focused: bool,
    already_in_store: bool,
    already_cleared: bool,
    msg_ts: i64,
    thread_last_read_in_ts: i64,
) -> (bool, bool) {
    if already_in_store || already_cleared {
        return (false, false);
    }
    if !is_outgoing
        && msg_ts > 0
        && thread_last_read_in_ts > 0
        && msg_ts <= thread_last_read_in_ts
    {
        return (false, false);
    }
    classify_ws_message_unread(is_outgoing, active_thread_id, msg_thread_id, main_focused)
}

pub(crate) fn build_thread_read_synced_payload(thread_id: &str, is_unread: bool) -> serde_json::Value {
    serde_json::json!({
        "thread_id": thread_id,
        "is_unread": is_unread,
    })
}

pub(crate) fn record_read_sync_watermark(
    cleared_up_to: &mut std::collections::HashMap<String, i64>,
    thread_id: &str,
    is_unread: bool,
    last_msg_id: Option<&str>,
) {
    if is_unread {
        cleared_up_to.remove(thread_id);
        return;
    }
    if let Some(id_num) = last_msg_id
        .map(str::trim)
        .and_then(|s| s.parse::<i64>().ok())
        .filter(|n| *n > 0)
    {
        cleared_up_to
            .entry(thread_id.to_string())
            .and_modify(|cur| *cur = (*cur).max(id_num))
            .or_insert(id_num);
    }
}

pub(crate) fn is_msg_cleared_by_read_sync(
    cleared_up_to: &std::collections::HashMap<String, i64>,
    thread_id: &str,
    msg_id: &str,
) -> bool {
    let Some(&cleared_id) = cleared_up_to.get(thread_id) else {
        return false;
    };
    msg_id
        .trim()
        .parse::<i64>()
        .ok()
        .is_some_and(|mid| mid > 0 && mid <= cleared_id)
}

pub(crate) fn pick_latest_incoming_meta_for_seen(
    messages: &[MessageDto],
) -> Option<zalo_core::store::IncomingSeenMeta> {
    messages
        .iter()
        .filter(|m| !m.is_outgoing && is_server_msg_id(&m.msg_id))
        .max_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)))
        .map(|m| {
            (
                m.msg_id.clone(),
                m.cli_msg_id.clone(),
                m.sender_id.clone(),
                m.msg_type.clone(),
                m.ts,
            )
        })
}

#[cfg(test)]
pub(crate) fn pick_latest_incoming_for_seen(messages: &[MessageDto]) -> Option<(String, String, String)> {
    pick_latest_incoming_meta_for_seen(messages)
        .map(|(mid, _cli, sender, msg_type, _ts)| (mid, sender, msg_type))
}

pub(crate) fn is_main_window_focused(app: &AppHandle) -> bool {
    app.get_window("main")
        .map(|w| {
            w.is_visible().unwrap_or(false)
                && !w.is_minimized().unwrap_or(false)
                && w.is_focused().unwrap_or(false)
        })
        .unwrap_or(false)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn ensure_ws_worker(
    app: AppHandle,
    sess_arc: Arc<Mutex<Session>>,
    store_arc: Arc<Mutex<MessageStore>>,
    media_vault_arc: Arc<RwLock<Arc<MediaVault>>>,
    ws_task_arc: Arc<Mutex<Option<JoinHandle<()>>>>,
    active_thread_arc: Arc<Mutex<Option<String>>>,
    call_mgr: Arc<call::CallManager>,
    paths: StoragePaths,
) {
    let already_running = {
        let guard = ws_task_arc.lock().await;
        guard.as_ref().is_some_and(|h| !h.is_finished())
    };
    if !already_running {
        restart_ws_worker(
            app,
            sess_arc,
            store_arc,
            media_vault_arc,
            ws_task_arc,
            active_thread_arc,
            call_mgr,
            paths,
        )
        .await;
    }
}

pub(crate) fn should_dispatch_ws_event(ev: &zalo_core::socket::WsEvent) -> bool {
    ev.is_chat_ish()
        || ev.has_chat_message_payload()
        || ev.is_control_ish()
        || ev.is_receipt_ish()
        || zalo_core::chat::parser::is_reaction_ws_cmd(ev.cmd)
        || !zalo_core::chat::parser::extract_voip_controls(&ev.payload).is_empty()
}

pub(crate) fn is_direct_peer_thread_id(thread_id: &str, my_uid: &str, send2me_id: &str) -> bool {
    let trimmed = thread_id.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with('g') || lower.starts_with("cloud_") || lower.starts_with("cloud-") {
        return false;
    }
    if !my_uid.is_empty() && trimmed == my_uid {
        return false;
    }
    if !send2me_id.is_empty() && trimmed == send2me_id {
        return false;
    }
    true
}

pub(crate) fn is_raw_numeric_uid_like(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    if is_raw_numeric_id(t) {
        return true;
    }
    if let Some((head, tail)) = t.split_once('_') {
        return !head.is_empty()
            && !tail.is_empty()
            && head.bytes().all(|b| b.is_ascii_digit())
            && tail.bytes().all(|b| b.is_ascii_digit());
    }
    false
}

pub(crate) fn classify_ws_message_is_live(
    cmd: u16,
    already_in_store: bool,
    already_cleared: bool,
    is_recalled: bool,
) -> Option<bool> {
    if already_in_store || already_cleared || is_recalled {
        return Some(false);
    }
    let is_live_push = matches!(
        cmd,
        socket::CMD_PUSH_MSG_1_1
            | socket::CMD_PUSH_MSG_GROUP
            | socket::CMD_PUSH_MSG_E2EE_1_1
            | socket::CMD_PUSH_MSG_E2EE_GROUP
            | socket::CMD_GET_MSG
    );
    if is_live_push {
        Some(true)
    } else {
        None
    }
}

pub(crate) fn ws_message_fallback_title(msg: &MessageDto) -> Option<&str> {
    if msg.is_outgoing {
        return None;
    }
    let trimmed = msg.sender_name.trim();
    if trimmed.is_empty()
        || trimmed == msg.sender_id.trim()
        || trimmed == msg.thread_id.trim()
        || is_raw_numeric_uid_like(trimmed)
    {
        return None;
    }
    Some(trimmed)
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn restart_ws_worker(
    app: AppHandle,
    sess_arc: Arc<Mutex<Session>>,
    store_arc: Arc<Mutex<MessageStore>>,
    media_vault_arc: Arc<RwLock<Arc<MediaVault>>>,
    ws_task_arc: Arc<Mutex<Option<JoinHandle<()>>>>,
    active_thread_arc: Arc<Mutex<Option<String>>>,
    call_mgr: Arc<call::CallManager>,
    paths: StoragePaths,
) {
    let mut guard = ws_task_arc.lock().await;
    if let Some(handle) = guard.take() {
        handle.abort();
    }
    let sess_clone = {
        let sess = sess_arc.lock().await;
        if !sess.is_authenticated() {
            return;
        }
        sess.clone_shallow()
    };

    let my_uid = sess_clone.profile.uid.clone();
    let send2me_id = sess_clone.profile.send2me_id.clone();
    let sess_arc_for_ws = sess_arc.clone();

    let handle = tokio::spawn(async move {
        let mut rx = socket::spawn(sess_clone.clone_shallow());
        let initial_titles = if let Some(st) = app.try_state::<AppState>() {
            let reader = st.store_reader.read().await.clone();
            tokio::task::spawn_blocking(move || reader.resolve_known_titles().unwrap_or_default())
                .await
                .unwrap_or_default()
        } else {
            store_arc
                .lock()
                .await
                .resolve_known_titles()
                .unwrap_or_default()
        };
        let ws_name_cache = Arc::new(Mutex::new(initial_titles));
        let in_flight_uids = Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
        let in_flight_thread_uids =
            Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
        let mut cleared_up_to_msg_id: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();

        while let Some(sig) = rx.recv().await {
            match sig {
                WsSignal::Status(status) => {
                    let _ = app.emit("core://connection-status", status);
                }
                WsSignal::Expired { code, message } => {
                    let reason = format!(
                        "Phiên đăng nhập đã hết hạn (mã {code}: {message}). Vui lòng quét lại mã QR."
                    );
                    clear_expired_session(
                        &app,
                        &sess_arc_for_ws,
                        None,
                        &paths,
                        reason,
                        true,
                    )
                    .await;
                    break;
                }
                WsSignal::Event(ev) => {
                    if !should_dispatch_ws_event(&ev) {
                        continue;
                    }
                    let mut actions = parse_ws_event(&ev, &my_uid, &send2me_id);
                    if actions.is_empty() {
                        continue;
                    }

                    // Notify async file-upload waiters immediately (before acquiring any store locks)
                    // AND pre-record read-sync watermarks from this frame BEFORE processing messages
                    // in the same frame so `clearUnreads` + `msgs` never flicker unread `0 -> 1 -> 0`.
                    for act in &actions {
                        match act {
                            WsParsedAction::FileUploadDone { file_id, file_url } => {
                                zalo_core::chat::messaging::notify_async_file_done(
                                    file_id, file_url,
                                );
                            }
                            WsParsedAction::Read {
                                thread_id,
                                is_unread,
                                last_msg_id,
                            } => {
                                record_read_sync_watermark(
                                    &mut cleared_up_to_msg_id,
                                    thread_id,
                                    *is_unread,
                                    last_msg_id.as_deref(),
                                );
                            }
                            _ => {}
                        }
                    }

                    let mut missing_uids: Vec<String> = Vec::new();
                    {
                        let cache = ws_name_cache.lock().await;
                        let mut inflight = in_flight_uids.lock().await;
                        for act in &mut actions {
                            if let WsParsedAction::Message(msg) = act {
                                if !msg.is_outgoing
                                    && !msg.sender_id.is_empty()
                                    && (msg.sender_name == msg.sender_id
                                        || is_raw_numeric_id(&msg.sender_name))
                                {
                                    if let Some(name) = cache.get(&msg.sender_id) {
                                        msg.sender_name = name.clone();
                                    } else if inflight.insert(msg.sender_id.clone())
                                        && !missing_uids.iter().any(|x| x == &msg.sender_id)
                                    {
                                        missing_uids.push(msg.sender_id.clone());
                                    }
                                }
                            }
                        }
                    }

                    let active_id = active_thread_arc.lock().await.clone();
                    let main_focused = is_main_window_focused(&app);
                    let mut pending_resolve_msgs: Vec<MessageDto> = Vec::new();
                    let mut missing_direct_thread_uids: Vec<String> = Vec::new();
                    let mut auto_cache_jobs: Vec<(String, &'static str, String, String)> =
                        Vec::new();
                    let mut orphaned_media_paths: Vec<String> = Vec::new();
                    let mut voip_events = Vec::new();
                    let mut read_synced_events: Vec<(String, bool)> = Vec::new();
                    let mut social_events: Vec<SocialWsEventDto> = Vec::new();
                    let mut poll_updated_events: Vec<(String, Option<i64>)> = Vec::new();
                    let mut poll_detail_refresh_jobs: Vec<(String, i64)> = Vec::new();
                    let mut self_removed_thread_ids: Vec<String> = Vec::new();
                    let mut threads_touched = false;
                    let mut gdrive_mutation_touched = false;
                    {
                        let mut store = store_arc.lock().await;
                        let mut unresolved_direct_cache: Option<
                            std::collections::HashSet<String>,
                        > = None;
                        let mut cleared_ts_cache: HashMap<String, i64> = HashMap::new();
                        let mut thread_kind_cache: HashMap<String, Option<ThreadKind>> =
                            HashMap::new();
                        let mut thread_read_ts_cache: HashMap<String, i64> = HashMap::new();

                        // Collect non-poll, non-duplicate messages so multi-message WS pull frames
                        // commit in ONE SQLite transaction + ONE FTS5 batch instead of N autocommits.
                        struct StagedWsMessage {
                            msg: MessageDto,
                            already_in_store: bool,
                            transitioned_to_recalled: bool,
                            is_group: bool,
                            was_updated_existing_poll: bool,
                            incoming_poll_sparse: bool,
                        }
                        let mut staged_msgs: Vec<StagedWsMessage> = Vec::new();
                        let mut non_poll_batch: Vec<MessageDto> = Vec::new();
                        // Map `(thread_id, msg_id) -> (non_poll_batch idx, staged_msgs idx)` so
                        // later updates/recalls for the same message within one WS frame supersede
                        // the earlier row while identical replays are skipped.
                        let mut seen_non_poll_in_frame: HashMap<(String, String), (usize, usize)> =
                            HashMap::new();
                        let mut other_actions: Vec<WsParsedAction> = Vec::new();

                        for act in actions {
                            match act {
                                WsParsedAction::Message(mut msg) => {
                                    let cleared_before = *cleared_ts_cache
                                        .entry(msg.thread_id.clone())
                                        .or_insert_with(|| {
                                            store.get_thread_cleared_before_ts(&msg.thread_id)
                                        });
                                    if cleared_before > 0
                                        && zalo_core::chat::parser::normalize_ts_ms(msg.ts)
                                            <= cleared_before
                                    {
                                        continue;
                                    }
                                    let existing_msg = if !msg.msg_id.is_empty() {
                                        store
                                            .get_message(&msg.thread_id, &msg.msg_id)
                                            .ok()
                                            .flatten()
                                    } else {
                                        None
                                    };
                                    if existing_msg.as_ref().is_some_and(|cur| {
                                        is_duplicate_ws_message_replay(cur, &msg)
                                    }) {
                                        continue;
                                    }
                                    let already_in_store = existing_msg.is_some();
                                    let transitioned_to_recalled = msg.is_recalled
                                        && existing_msg
                                            .as_ref()
                                            .is_some_and(|prev| !prev.is_recalled);
                                    let is_group = *thread_kind_cache
                                        .entry(msg.thread_id.clone())
                                        .or_insert_with(|| {
                                            store.get_thread_kind(&msg.thread_id).ok().flatten()
                                        })
                                        == Some(ThreadKind::Group);
                                    let incoming_poll_sparse = parse_message_poll_dto(&msg)
                                        .is_some_and(|p| {
                                            p.options.is_empty()
                                                || p.question.trim().is_empty()
                                                || p.question.trim() == "Bình chọn"
                                                || zalo_core::chat::parser::is_poll_activity_text(
                                                    &p.question,
                                                )
                                        });
                                    if real_poll_id_for_dedupe(&msg).is_some() {
                                        let (was_updated_existing_poll, msg_orphans) =
                                            upsert_incoming_message_with_orphans(&mut store, &mut msg)
                                                .unwrap_or((false, Vec::new()));
                                        if !msg_orphans.is_empty() {
                                            orphaned_media_paths.extend(msg_orphans);
                                            gdrive_mutation_touched = true;
                                        } else if transitioned_to_recalled {
                                            gdrive_mutation_touched = true;
                                        }
                                        staged_msgs.push(StagedWsMessage {
                                            msg: *msg,
                                            already_in_store,
                                            transitioned_to_recalled,
                                            is_group,
                                            was_updated_existing_poll,
                                            incoming_poll_sparse,
                                        });
                                    } else {
                                        if !msg.msg_id.is_empty() {
                                            let key = (msg.thread_id.clone(), msg.msg_id.clone());
                                            if let Some(&(batch_idx, staged_idx)) =
                                                seen_non_poll_in_frame.get(&key)
                                            {
                                                if is_duplicate_ws_message_replay(
                                                    &non_poll_batch[batch_idx],
                                                    &msg,
                                                ) {
                                                    continue;
                                                }
                                                let prev_recalled =
                                                    staged_msgs[staged_idx].msg.is_recalled;
                                                let now_transitioned =
                                                    transitioned_to_recalled
                                                        || (msg.is_recalled && !prev_recalled);
                                                if now_transitioned {
                                                    gdrive_mutation_touched = true;
                                                }
                                                non_poll_batch[batch_idx] = (*msg).clone();
                                                staged_msgs[staged_idx].msg = *msg;
                                                staged_msgs[staged_idx].transitioned_to_recalled |=
                                                    now_transitioned;
                                                staged_msgs[staged_idx].incoming_poll_sparse =
                                                    incoming_poll_sparse;
                                                continue;
                                            }
                                            let batch_idx = non_poll_batch.len();
                                            let staged_idx = staged_msgs.len();
                                            seen_non_poll_in_frame
                                                .insert(key, (batch_idx, staged_idx));
                                        }
                                        if transitioned_to_recalled {
                                            gdrive_mutation_touched = true;
                                        }
                                        non_poll_batch.push((*msg).clone());
                                        staged_msgs.push(StagedWsMessage {
                                            msg: *msg,
                                            already_in_store,
                                            transitioned_to_recalled,
                                            is_group,
                                            was_updated_existing_poll: false,
                                            incoming_poll_sparse,
                                        });
                                    }
                                }
                                other => other_actions.push(other),
                            }
                        }

                        if !non_poll_batch.is_empty() {
                            if let Ok(batch_orphans) = store.upsert_messages_batch(&non_poll_batch) {
                                if !batch_orphans.is_empty() {
                                    orphaned_media_paths.extend(batch_orphans);
                                    gdrive_mutation_touched = true;
                                }
                            }
                        }

                        let mut unread_incremented_threads: std::collections::HashSet<String> =
                            std::collections::HashSet::new();

                        for staged in staged_msgs {
                            let StagedWsMessage {
                                msg,
                                already_in_store,
                                transitioned_to_recalled,
                                is_group,
                                was_updated_existing_poll,
                                incoming_poll_sparse,
                            } = staged;
                            if was_updated_existing_poll {
                                let _ = app.emit("core://message-updated", &msg);
                                if let Some(poll) = parse_message_poll_dto(&msg)
                                    .filter(|p| p.poll_id > 0)
                                {
                                    if poll.options.is_empty() || incoming_poll_sparse {
                                        poll_detail_refresh_jobs
                                            .push((msg.thread_id.clone(), poll.poll_id));
                                    }
                                }
                                continue;
                            }
                            if already_in_store {
                                // Emit the persisted SQLite row so `keep_recalled_messages` keeps
                                // original text/media intact in the live UI, and refresh sidebar
                                // preview when a recall hides content (`keep_recalled == false`).
                                let emitted = if msg.is_recalled && transitioned_to_recalled {
                                    let keep_rec = store.get_keep_recalled_messages();
                                    if !keep_rec {
                                        threads_touched = true;
                                    }
                                    store
                                        .mark_recalled(&msg.thread_id, &msg.msg_id)
                                        .ok()
                                        .flatten()
                                        .unwrap_or(msg)
                                } else {
                                    store
                                        .get_message(&msg.thread_id, &msg.msg_id)
                                        .ok()
                                        .flatten()
                                        .unwrap_or(msg)
                                };
                                let _ = app.emit("core://message-updated", &emitted);
                                continue;
                            }
                            let preview = format_thread_preview(
                                &msg.text,
                                msg.is_outgoing,
                                &msg.sender_name,
                                is_group,
                            );
                            let already_cleared = !msg.is_outgoing
                                && is_msg_cleared_by_read_sync(
                                    &cleared_up_to_msg_id,
                                    &msg.thread_id,
                                    &msg.msg_id,
                                );
                            let thread_last_read_in_ts = *thread_read_ts_cache
                                .entry(msg.thread_id.clone())
                                .or_insert_with(|| {
                                    store
                                        .get_thread_last_read_in_ts(&msg.thread_id)
                                        .unwrap_or(0)
                                });
                            let msg_ts_norm = zalo_core::chat::parser::normalize_ts_ms(msg.ts);
                            let msg_already_read = !msg.is_outgoing
                                && msg_ts_norm > 0
                                && thread_last_read_in_ts > 0
                                && msg_ts_norm <= thread_last_read_in_ts;
                            let (inc_unread, clear_unread) =
                                classify_ws_message_unread_with_state(
                                    msg.is_outgoing,
                                    active_id.as_deref(),
                                    &msg.thread_id,
                                    main_focused,
                                    already_in_store,
                                    already_cleared,
                                    msg_ts_norm,
                                    thread_last_read_in_ts,
                                );
                            if inc_unread {
                                unread_incremented_threads.insert(msg.thread_id.clone());
                            }
                            if clear_unread && msg_ts_norm > thread_last_read_in_ts {
                                thread_read_ts_cache.insert(msg.thread_id.clone(), msg_ts_norm);
                            }
                            let fallback_title = ws_message_fallback_title(&msg);
                            let created = store
                                .update_thread_preview_with_fallback_meta(
                                    &msg.thread_id,
                                    &preview,
                                    msg.ts,
                                    inc_unread,
                                    clear_unread,
                                    fallback_title,
                                    None,
                                )
                                .unwrap_or(false);
                            if !is_group
                                && is_direct_peer_thread_id(
                                    &msg.thread_id,
                                    &my_uid,
                                    &send2me_id,
                                )
                            {
                                let needs_profile = created || {
                                    let set = unresolved_direct_cache.get_or_insert_with(|| {
                                        store
                                            .list_unresolved_direct_thread_ids(500)
                                            .unwrap_or_default()
                                            .into_iter()
                                            .collect()
                                    });
                                    set.contains(&msg.thread_id)
                                };
                                if needs_profile
                                    && !missing_direct_thread_uids
                                        .iter()
                                        .any(|u| u == &msg.thread_id)
                                {
                                    missing_direct_thread_uids.push(msg.thread_id.clone());
                                }
                            }
                            if already_cleared {
                                let _ = store.advance_last_read_in_ts(&msg.thread_id, msg.ts);
                                if msg_ts_norm > thread_last_read_in_ts {
                                    thread_read_ts_cache.insert(msg.thread_id.clone(), msg_ts_norm);
                                }
                            } else if created {
                                threads_touched = true;
                            }
                            if let Some(ref att_url) = msg.attachment_url {
                                if let Some(kind) = classify_ws_auto_cache_kind(&msg.msg_type) {
                                    if validate_teza_media_remote_url(att_url).is_ok() {
                                        auto_cache_jobs.push((
                                            att_url.clone(),
                                            kind,
                                            msg.thread_id.clone(),
                                            msg.msg_id.clone(),
                                        ));
                                    }
                                }
                            }
                            let is_live_flag = classify_ws_message_is_live(
                                ev.cmd,
                                already_in_store,
                                already_cleared || msg_already_read,
                                msg.is_recalled,
                            );
                            // Suppress frontend unread increments ONLY for historical/already-read/
                            // replayed rows — NOT merely because Rust thought the thread was
                            // active/focused (the user may be scrolled up in the active thread).
                            let suppress_unread = !msg.is_outgoing
                                && (already_in_store || already_cleared || msg_already_read);
                            if let Ok(mut emitted) = serde_json::to_value(&msg) {
                                if let Some(obj) = emitted.as_object_mut() {
                                    if let Some(flag) = is_live_flag {
                                        obj.insert("is_live".into(), serde_json::Value::Bool(flag));
                                    }
                                    if suppress_unread {
                                        obj.insert(
                                            "suppress_unread".into(),
                                            serde_json::Value::Bool(true),
                                        );
                                    }
                                }
                                let _ = app.emit("core://message-new", emitted);
                            } else {
                                let _ = app.emit("core://message-new", &msg);
                            }
                            if !missing_uids.is_empty()
                                && missing_uids.iter().any(|u| u == &msg.sender_id)
                            {
                                pending_resolve_msgs.push(msg);
                            }
                        }

                        for act in other_actions {
                            match act {
                                WsParsedAction::Message(_) => {}
                                WsParsedAction::Read {
                                    thread_id,
                                    is_unread,
                                    last_msg_id: _,
                                } => {
                                    if !is_unread && unread_incremented_threads.contains(&thread_id)
                                    {
                                        continue;
                                    }
                                    let _ = store.set_thread_unread(
                                        &thread_id,
                                        if is_unread { 1 } else { 0 },
                                    );
                                    read_synced_events.push((thread_id, is_unread));
                                }
                                WsParsedAction::PeerSeen {
                                    thread_id,
                                    seen_ts,
                                    is_delivered_only,
                                } => {
                                    if !is_delivered_only {
                                        if let Ok(peer_ts) =
                                            store.update_peer_read_ts(&thread_id, seen_ts)
                                        {
                                            let _ = app.emit(
                                                "core://thread-receipt",
                                                serde_json::json!({
                                                    "thread_id": thread_id,
                                                    "peer_read_ts": peer_ts,
                                                }),
                                            );
                                        }
                                    }
                                }
                                WsParsedAction::Recalled { thread_id, msg_id } => {
                                    let keep_rec = store.get_keep_recalled_messages();
                                    if !keep_rec {
                                        if let Ok(orphans) =
                                            store.cleanup_orphaned_media_for_msg(&thread_id, &msg_id)
                                        {
                                            orphaned_media_paths.extend(orphans);
                                        }
                                    }
                                    if let Ok(Some(updated)) =
                                        store.mark_recalled(&thread_id, &msg_id)
                                    {
                                        gdrive_mutation_touched = true;
                                        if !keep_rec {
                                            threads_touched = true;
                                        }
                                        let _ = app.emit("core://message-updated", &updated);
                                    }
                                }
                                WsParsedAction::Reaction {
                                    thread_id,
                                    msg_id,
                                    cli_msg_id,
                                    actor_id,
                                    emoji,
                                    me,
                                    removed,
                                } => {
                                    if let Ok(Some(updated)) = store.apply_reaction_event(
                                        &thread_id,
                                        &msg_id,
                                        cli_msg_id.as_deref(),
                                        actor_id.as_deref(),
                                        emoji.as_deref(),
                                        me,
                                        removed,
                                    ) {
                                        let _ = app.emit("core://message-updated", &updated);
                                    }
                                }
                                WsParsedAction::Voip(v) => voip_events.push(v),
                                WsParsedAction::SocialEvent {
                                    kind,
                                    thread_id,
                                    user_id,
                                    self_removed,
                                } => {
                                    if self_removed {
                                        if let Some(ref tid) = thread_id {
                                            let trimmed = tid.trim();
                                            if !trimmed.is_empty() {
                                                if let Ok(orphans) = store.delete_thread(trimmed) {
                                                    orphaned_media_paths.extend(orphans);
                                                }
                                                self_removed_thread_ids.push(trimmed.to_string());
                                                threads_touched = true;
                                                gdrive_mutation_touched = true;
                                            }
                                        }
                                    }
                                    social_events.push(SocialWsEventDto {
                                        kind,
                                        thread_id,
                                        user_id,
                                        self_removed,
                                    });
                                }
                                WsParsedAction::PollUpdated { thread_id, poll_id } => {
                                    poll_updated_events.push((thread_id, poll_id));
                                }
                                WsParsedAction::FileUploadDone { .. } => {}
                            }
                        }
                    }
                    if !self_removed_thread_ids.is_empty() {
                        let mut active = active_thread_arc.lock().await;
                        if active.as_deref().is_some_and(|cur| {
                            self_removed_thread_ids.iter().any(|tid| tid == cur)
                        }) {
                            *active = None;
                        }
                        if let Some(st) = app.try_state::<AppState>() {
                            st.scheduler.notify_changed();
                        }
                        let _ = app.emit("core://schedule-updated", ());
                    }
                    if !orphaned_media_paths.is_empty() {
                        orphaned_media_paths.sort();
                        orphaned_media_paths.dedup();
                        let vault = media_vault_arc.read().await.clone();
                        vault.unlink_rel_paths(&orphaned_media_paths).await;
                    }
                    if gdrive_mutation_touched {
                        if let Some(st) = app.try_state::<AppState>() {
                            st.gdrive.notify_sync();
                        }
                    }
                    if !auto_cache_jobs.is_empty() {
                        let vault = media_vault_arc.read().await.clone();
                        let cfg = vault.config();
                        for (url, kind, tid, mid) in auto_cache_jobs {
                            if !should_auto_cache_kind(&cfg, kind) {
                                continue;
                            }
                            let vault_bg = vault.clone();
                            let sess_bg = sess_clone.clone_shallow();
                            let store_bg = store_arc.clone();
                            let app_bg = app.clone();
                            tokio::spawn(async move {
                                if let Ok(obj) = vault_bg
                                    .ensure_cached_url(
                                        &sess_bg,
                                        &store_bg,
                                        &url,
                                        kind,
                                        Some((tid.as_str(), mid.as_str())),
                                        |_, _| {},
                                    )
                                    .await
                                {
                                    if obj.cloud_file_id.is_none() {
                                        if let Some(st) = app_bg.try_state::<AppState>() {
                                            st.gdrive.notify_sync();
                                        }
                                    }
                                }
                            });
                        }
                    }
                    for v in voip_events {
                        call_mgr.feed_ws_voip(&v).await;
                    }
                    for (thread_id, is_unread) in read_synced_events {
                        let _ = app.emit(
                            "core://thread-read-synced",
                            build_thread_read_synced_payload(&thread_id, is_unread),
                        );
                    }
                    for social_ev in social_events {
                        let _ = app.emit("core://social-event", &social_ev);
                    }
                    let mut refreshed_poll_ids = std::collections::HashSet::<i64>::new();
                    for (thread_id, poll_id) in poll_updated_events {
                        let _ = app.emit(
                            "core://poll-updated",
                            serde_json::json!({
                                "thread_id": thread_id,
                                "poll_id": poll_id,
                            }),
                        );
                        if let Some(pid) = poll_id.filter(|&id| id > 0) {
                            if refreshed_poll_ids.insert(pid) {
                                poll_detail_refresh_jobs.push((thread_id, pid));
                            }
                        }
                    }
                    if !poll_detail_refresh_jobs.is_empty() {
                        let sess_bg_opt = {
                            let sess = sess_arc_for_ws.lock().await;
                            if sess.is_authenticated() {
                                Some(sess.clone_shallow())
                            } else {
                                None
                            }
                        };
                        if let Some(sess_base) = sess_bg_opt {
                            let mut seen_refresh = std::collections::HashSet::<i64>::new();
                            for (tid_bg, pid) in poll_detail_refresh_jobs {
                                if pid <= 0 || !seen_refresh.insert(pid) {
                                    continue;
                                }
                                let sess_bg = sess_base.clone_shallow();
                                let app_bg = app.clone();
                                let store_bg = store_arc.clone();
                                tokio::spawn(async move {
                                    if let Ok(poll) = threads::get_poll_detail(&sess_bg, pid).await
                                    {
                                        let tid_opt =
                                            (!tid_bg.trim().is_empty()).then_some(tid_bg.as_str());
                                        let _ = update_local_poll_message(
                                            &app_bg,
                                            &store_bg,
                                            tid_opt,
                                            None,
                                            &poll,
                                        )
                                        .await;
                                    }
                                });
                            }
                        }
                    }
                    if threads_touched {
                        let _ = app.emit("core://threads-updated", ());
                    }
                    let mut direct_uids_to_fetch: Vec<String> = Vec::new();
                    if !missing_direct_thread_uids.is_empty() {
                        let mut inflight_t = in_flight_thread_uids.lock().await;
                        for uid in missing_direct_thread_uids {
                            if inflight_t.insert(uid.clone()) {
                                direct_uids_to_fetch.push(uid);
                            }
                        }
                    }
                    if !missing_uids.is_empty() || !direct_uids_to_fetch.is_empty() {
                        let mut all_uids = missing_uids.clone();
                        for uid in &direct_uids_to_fetch {
                            if !all_uids.iter().any(|u| u == uid) {
                                all_uids.push(uid.clone());
                            }
                        }
                        let app_bg = app.clone();
                        let sess_bg = sess_clone.clone_shallow();
                        let store_bg = store_arc.clone();
                        let cache_bg = ws_name_cache.clone();
                        let inflight_bg = in_flight_uids.clone();
                        let inflight_thread_bg = in_flight_thread_uids.clone();
                        tokio::spawn(async move {
                            let resolved =
                                threads::hydrate_unresolved_direct_threads(&sess_bg, &all_uids)
                                    .await;
                            if !resolved.is_empty() {
                                {
                                    let mut cache = cache_bg.lock().await;
                                    for (k, (name, _avatar)) in &resolved {
                                        if !name.trim().is_empty() && !is_raw_numeric_uid_like(name)
                                        {
                                            cache.insert(k.clone(), name.clone());
                                        }
                                    }
                                }
                                let mut thread_delta_ops: Vec<CoreDeltaOp> = Vec::new();
                                {
                                    let mut store = store_bg.lock().await;
                                    for mut msg in pending_resolve_msgs {
                                        let found = resolved.get(&msg.sender_id).or_else(|| {
                                            msg.sender_id
                                                .split('_')
                                                .next()
                                                .and_then(|bare| resolved.get(bare))
                                        });
                                        if let Some((name, _)) = found {
                                            if !name.trim().is_empty() {
                                                msg.sender_name = name.clone();
                                                let _ = upsert_incoming_message(&mut store, &mut msg);
                                                let _ = app_bg.emit("core://message-updated", &msg);
                                            }
                                        }
                                    }
                                    for uid in &direct_uids_to_fetch {
                                        let found = resolved.get(uid).or_else(|| {
                                            uid.split('_')
                                                .next()
                                                .and_then(|bare| resolved.get(bare))
                                        });
                                        if let Some((name, avatar)) = found {
                                            if store
                                                .upsert_thread_profile_meta(uid, name, avatar)
                                                .unwrap_or(false)
                                            {
                                                let title_opt = (!name.trim().is_empty()
                                                    && !is_raw_numeric_uid_like(name))
                                                .then(|| name.trim().to_string());
                                                let avatar_opt = (!avatar.trim().is_empty())
                                                    .then(|| avatar.trim().to_string());
                                                if title_opt.is_some() || avatar_opt.is_some() {
                                                    thread_delta_ops.push(CoreDeltaOp::ThreadPatch {
                                                        thread_id: uid.clone(),
                                                        patch: ThreadDeltaPatch {
                                                            title: title_opt,
                                                            avatar: avatar_opt,
                                                            ..Default::default()
                                                        },
                                                    });
                                                }
                                            }
                                        }
                                    }
                                }
                                if !thread_delta_ops.is_empty() {
                                    emit_core_delta_for_app(&app_bg, thread_delta_ops);
                                }
                            }
                            if !missing_uids.is_empty() {
                                let mut inflight = inflight_bg.lock().await;
                                for uid in &missing_uids {
                                    inflight.remove(uid);
                                }
                            }
                            if !direct_uids_to_fetch.is_empty() {
                                let mut inflight_t = inflight_thread_bg.lock().await;
                                for uid in &direct_uids_to_fetch {
                                    inflight_t.remove(uid);
                                }
                            }
                        });
                    }
                }
            }
        }
    });

    *guard = Some(handle);
}

pub(crate) fn main_window_hwnd(app: &AppHandle) -> Option<usize> {
    #[cfg(target_os = "windows")]
    {
        app.get_window("main")
            .and_then(|w| w.hwnd().ok())
            .map(|h| h.0 as usize)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = app;
        None
    }
}

/// Shared idempotent graceful shutdown routine invoked consistently on Tray Quit,
/// `RunEvent::Exit`, and before Windows updater process termination.
pub(crate) async fn graceful_shutdown_services(state: &AppState) {
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    cancel_all_upload_flags(&state.upload_cancel_flags).await;
    state.mcp_bridge.stop().await;
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;
    let _ = state.local_api.stop().await;
    state.gdrive.shutdown().await;
    let vault = state.media_vault.read().await.clone();
    vault.flush_access_touches(&state.store).await;
    state.call_mgr.teardown_for_session(None, &state.session).await;
}

pub(crate) fn extract_invoke_body_bytes<'a>(
    body: &'a InvokeBody,
    max_bytes: usize,
) -> Result<std::borrow::Cow<'a, [u8]>, String> {
    match body {
        InvokeBody::Raw(raw) => {
            if raw.len() > max_bytes {
                return Err("Dữ liệu vượt quá giới hạn kích thước cho phép".into());
            }
            Ok(std::borrow::Cow::Borrowed(raw.as_slice()))
        }
        InvokeBody::Json(serde_json::Value::Array(arr)) => {
            if arr.len() > max_bytes {
                return Err("Dữ liệu vượt quá giới hạn kích thước cho phép".into());
            }
            let mut bytes = Vec::with_capacity(arr.len());
            for elem in arr {
                let b = elem
                    .as_u64()
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "Dữ liệu nhị phân IPC không hợp lệ".to_string())?;
                bytes.push(b);
            }
            Ok(std::borrow::Cow::Owned(bytes))
        }
        InvokeBody::Json(serde_json::Value::Object(map)) => {
            if map.is_empty() {
                return Err("Dữ liệu nhị phân IPC không hợp lệ".into());
            }
            if map.len() > max_bytes {
                return Err("Dữ liệu vượt quá giới hạn kích thước cho phép".into());
            }
            let mut bytes = Vec::with_capacity(map.len());
            for idx in 0..map.len() {
                let key = idx.to_string();
                let b = map
                    .get(&key)
                    .and_then(|v| v.as_u64())
                    .and_then(|n| u8::try_from(n).ok())
                    .ok_or_else(|| "Dữ liệu nhị phân IPC không hợp lệ".to_string())?;
                bytes.push(b);
            }
            Ok(std::borrow::Cow::Owned(bytes))
        }
        InvokeBody::Json(serde_json::Value::String(b64)) => {
            let trimmed = b64.trim();
            if trimmed.is_empty() {
                return Err("Dữ liệu nhị phân IPC không hợp lệ".into());
            }
            let max_b64_len = max_bytes.div_ceil(3).saturating_mul(4);
            if trimmed.len() > max_b64_len {
                return Err("Dữ liệu vượt quá giới hạn kích thước cho phép".into());
            }
            let bytes = B64_STANDARD
                .decode(trimmed)
                .map_err(|_| "Dữ liệu nhị phân IPC không hợp lệ".to_string())?;
            if bytes.len() > max_bytes {
                return Err("Dữ liệu vượt quá giới hạn kích thước cho phép".into());
            }
            Ok(std::borrow::Cow::Owned(bytes))
        }
        InvokeBody::Json(_) => Err("Dữ liệu nhị phân IPC không hợp lệ".into()),
    }
}

pub(crate) struct TempFileGuard(PathBuf);

impl TempFileGuard {
    pub(crate) fn new(path: PathBuf) -> Self {
        Self(path)
    }

    pub(crate) fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(crate) fn chrono_now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn init_session_with_relay_fallback(
    session_path: &Path,
    relay_cfg: RelayConfig,
) -> (Session, RelayConfig) {
    match Session::load_from_file_with_relay(session_path, relay_cfg.clone()) {
        Ok(sess) => (sess, relay_cfg),
        Err(load_err) => match Session::new_with_relay(relay_cfg.clone()) {
            Ok(sess) => (sess, relay_cfg),
            Err(init_err) => {
                eprintln!(
                    "[teza][startup] Failed to initialize session with saved relay config (load={load_err}; init={init_err}); falling back to default direct relay config"
                );
                let default_relay = RelayConfig::default();
                let sess = Session::load_from_file_with_relay(session_path, default_relay.clone())
                    .or_else(|_| Session::new_with_relay(default_relay.clone()))
                    .expect("Failed to initialize session with default relay config");
                (sess, default_relay)
            }
        },
    }
}

pub(crate) fn append_os_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut s = path.as_os_str().to_os_string();
    s.push(suffix);
    PathBuf::from(s)
}

pub(crate) fn quarantine_corrupt_store_files(db_path: &Path, ts: i64) {
    let (meta_path, history_path) = zalo_core::store::split_db_paths_for(db_path);
    let candidates = [
        db_path.to_path_buf(),
        append_os_suffix(db_path, ".key"),
        append_os_suffix(db_path, "-wal"),
        append_os_suffix(db_path, "-shm"),
        append_os_suffix(db_path, "-journal"),
        meta_path.clone(),
        append_os_suffix(&meta_path, "-wal"),
        append_os_suffix(&meta_path, "-shm"),
        append_os_suffix(&meta_path, "-journal"),
        history_path.clone(),
        append_os_suffix(&history_path, "-wal"),
        append_os_suffix(&history_path, "-shm"),
        append_os_suffix(&history_path, "-journal"),
    ];
    let suffix = format!(".corrupt.{ts}");
    for src in candidates {
        if src.exists() {
            let dst = append_os_suffix(&src, &suffix);
            if let Err(rename_err) = std::fs::rename(&src, &dst) {
                eprintln!(
                    "[teza][startup] Failed to quarantine {} -> {}: {rename_err}; removing broken file",
                    src.display(),
                    dst.display()
                );
                let _ = std::fs::remove_file(&src);
            } else {
                eprintln!(
                    "[teza][startup] Quarantined corrupt history file {} -> {}",
                    src.display(),
                    dst.display()
                );
            }
        }
    }
}

pub(crate) fn open_message_store_with_recovery(db_path: &Path) -> MessageStore {
    match MessageStore::open_deferred_fts(db_path) {
        Ok(store) => store,
        Err(first_err) => {
            eprintln!(
                "[teza][startup] Failed to open history database {} ({first_err}); quarantining broken DB/key files and opening a fresh store",
                db_path.display()
            );
            let ts = chrono_now_ms().max(1);
            quarantine_corrupt_store_files(db_path, ts);
            MessageStore::open_deferred_fts(db_path).unwrap_or_else(|second_err| {
                eprintln!(
                    "[teza][startup] Fresh history database {} also failed ({second_err}); falling back to temporary store",
                    db_path.display()
                );
                let fallback_path =
                    std::env::temp_dir().join(format!("teza_recovery_history_{ts}.db"));
                MessageStore::open_deferred_fts(&fallback_path)
                    .expect("Failed to open fallback SQLite history database")
            })
        }
    }
}
