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
use zalo_core::chat::messaging::StickerItem;
use zalo_core::chat::parser::{
    clean_group_id, format_thread_preview, is_raw_numeric_id, normalize_avatar_url,
    normalize_ts_ms, parse_ws_event, pick_str, WsParsedAction,
};
use zalo_core::chat::profile_settings;
use zalo_core::chat::threads;
use zalo_core::chat::{
    ChatFolderDto, MessageDto, QuickMessageListDto, StickerCategoryDto, ThreadDto, ThreadKind,
};
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::MediaVault;
use zalo_core::relay::RelayConfig;
use zalo_core::session::{AccountProfile, Session, SessionError};
use zalo_core::socket::{self, WsSignal};
use zalo_core::store::{MessageStore, MessageStoreReader};
use zalo_core::translate::TranslateConfig;

use crate::commands::ai::{bump_all_ai_session_epochs, cancel_all_ai_tokens};
use crate::commands::chat::{
    is_reminder_for_dedupe, is_server_msg_id, parse_message_poll_dto, real_poll_id_for_dedupe,
    update_local_poll_message_if_epoch, upsert_incoming_message,
    upsert_incoming_message_with_orphans,
};
use crate::commands::media::{
    auto_download_incoming_file, classify_ws_auto_cache_kind, rebind_media_vault_unlocked,
    should_auto_cache_kind, should_auto_download_incoming_file, validate_teza_media_remote_url,
    AutoDownloadFileJob,
};
use crate::commands::phone_sync::{PhoneSyncRuntime, Sync2WsEvent};
use crate::commands::sync::GDriveRuntime;
use crate::delta::{emit_core_delta_for_app, CoreDeltaOp, ThreadDeltaPatch};
use crate::{
    call, capture_overlay, local_api, mcp_bridge, notify_popup, scheduler, webapp_accounts,
};

pub(crate) const MAX_STAGED_RAW_UPLOADS: usize = 16;
pub(crate) const STAGED_RAW_UPLOAD_TTL_MS: i64 = 30 * 60 * 1000;

#[derive(Debug, Clone)]
pub struct StagedRawUpload {
    pub path: PathBuf,
    pub file_name: String,
    pub bytes_written: u64,
    pub created_ms: i64,
}

pub(crate) const MAX_STICKER_PACK_CACHE_ENTRIES: usize = 64;
pub(crate) const MAX_STICKER_DETAIL_CACHE_ENTRIES: usize = 2000;
pub(crate) const MAX_STICKER_CATEGORY_CACHE_ENTRIES: usize = 500;

#[derive(Default)]
pub struct StickerLibrary {
    pub refresh: Mutex<()>,
    pub thumbnails: Mutex<()>,
    pub personalized: Mutex<()>,
    pub pack_gates: [Mutex<()>; 16],
    pub cancel: tokio::sync::watch::Sender<()>,
}

#[derive(Debug, Default)]
pub struct StickerRuntimeCache {
    pub epoch: u64,
    pub categories: Option<(std::time::Instant, Vec<StickerCategoryDto>)>,
    pub category_by_id: HashMap<i64, StickerCategoryDto>,
    pub pack_stickers: HashMap<i64, (std::time::Instant, Vec<StickerItem>)>,
    pub sticker_details: HashMap<i64, StickerItem>,
    pub personalized: Option<(std::time::Instant, i64, Vec<i64>)>,
    pub suggest_index: Option<HashMap<String, Vec<StickerItem>>>,
    pub suggest_keywords: Option<(i64, Arc<std::collections::HashSet<String>>)>,
    pub suggest_keywords_refreshing: bool,
    pub library_attempt: Option<(std::time::Instant, i64)>,
    pub library_cleared: bool,
}

impl StickerRuntimeCache {
    pub fn ensure_epoch(&mut self, epoch: u64) {
        if self.epoch != epoch {
            self.epoch = epoch;
            self.categories = None;
            self.category_by_id.clear();
            self.pack_stickers.clear();
            self.sticker_details.clear();
            self.personalized = None;
            self.suggest_index = None;
            self.suggest_keywords = None;
            self.suggest_keywords_refreshing = false;
            self.library_attempt = None;
            self.library_cleared = false;
        }
    }

    pub fn enforce_limits(&mut self) {
        if self.pack_stickers.len() > MAX_STICKER_PACK_CACHE_ENTRIES {
            let mut entries: Vec<(i64, std::time::Instant)> = self
                .pack_stickers
                .iter()
                .map(|(&id, (ts, _))| (id, *ts))
                .collect();
            entries.sort_by_key(|(_, ts)| *ts);
            let remove_count = self.pack_stickers.len() - MAX_STICKER_PACK_CACHE_ENTRIES;
            for (id, _) in entries.into_iter().take(remove_count) {
                self.pack_stickers.remove(&id);
            }
        }
        if self.sticker_details.len() > MAX_STICKER_DETAIL_CACHE_ENTRIES {
            let remove_count = self.sticker_details.len() - MAX_STICKER_DETAIL_CACHE_ENTRIES;
            let keys: Vec<i64> = self
                .sticker_details
                .keys()
                .copied()
                .take(remove_count)
                .collect();
            for key in keys {
                self.sticker_details.remove(&key);
            }
        }
        if self.category_by_id.len() > MAX_STICKER_CATEGORY_CACHE_ENTRIES {
            let remove_count = self.category_by_id.len() - MAX_STICKER_CATEGORY_CACHE_ENTRIES;
            let keys: Vec<i64> = self
                .category_by_id
                .keys()
                .copied()
                .take(remove_count)
                .collect();
            for key in keys {
                self.category_by_id.remove(&key);
            }
        }
    }

    #[allow(dead_code)]
    pub fn trim_for_low_memory(&mut self) {
        self.categories = None;
        self.category_by_id.clear();
        self.category_by_id.shrink_to_fit();
        self.pack_stickers.clear();
        self.pack_stickers.shrink_to_fit();
        self.sticker_details.clear();
        self.sticker_details.shrink_to_fit();
        self.suggest_index = None;
    }

    pub fn update_installed_flags(&mut self, sticker_cates: &[i64]) {
        let installed: std::collections::HashSet<i64> = sticker_cates.iter().copied().collect();
        if let Some((_, ref mut list)) = self.categories {
            for cat in list.iter_mut() {
                cat.is_installed = installed.contains(&cat.id);
            }
        }
        for cat in self.category_by_id.values_mut() {
            cat.is_installed = installed.contains(&cat.id);
        }
    }
}

pub const RECENT_LOCAL_MARK_READ_GUARD: std::time::Duration = std::time::Duration::from_secs(15);
pub const RECENT_LOCAL_ARCHIVE_GUARD: std::time::Duration = std::time::Duration::from_secs(20);

#[derive(Clone, Copy, Debug)]
pub struct RecentLocalMarkRead {
    pub epoch: u64,
    pub marked_at: std::time::Instant,
    pub read_up_to_ts: i64,
}

#[derive(Clone, Copy, Debug)]
pub struct RecentLocalArchive {
    pub epoch: u64,
    pub updated_at: std::time::Instant,
    pub archived: bool,
}

pub(crate) fn clamp_recently_archived_threads_in_map(
    map: &mut HashMap<String, RecentLocalArchive>,
    threads: &mut [zalo_core::chat::ThreadDto],
    epoch: u64,
    sync_started_at: std::time::Instant,
    now: std::time::Instant,
    guard_window: std::time::Duration,
) -> std::collections::HashSet<String> {
    map.retain(|_, entry| {
        entry.epoch == epoch
            && (entry.updated_at >= sync_started_at
                || now.saturating_duration_since(entry.updated_at) <= guard_window)
    });
    let mut protected = std::collections::HashSet::new();
    for (tid, entry) in map.iter() {
        let updated_during_sync = entry.updated_at >= sync_started_at;
        let within_guard = now.saturating_duration_since(entry.updated_at) <= guard_window;
        if updated_during_sync || within_guard {
            protected.insert(tid.clone());
        }
    }
    if protected.is_empty() {
        return protected;
    }
    for t in threads.iter_mut() {
        let Some(entry) = map.get(&t.id).copied() else {
            continue;
        };
        if protected.contains(&t.id) {
            t.is_archived = entry.archived;
            if entry.archived {
                t.is_low_priority = false;
            }
        }
    }
    protected
}

pub(crate) fn clamp_recently_marked_read_threads_in_map(
    map: &mut HashMap<String, RecentLocalMarkRead>,
    threads: &mut [zalo_core::chat::ThreadDto],
    epoch: u64,
    sync_started_at: std::time::Instant,
    now: std::time::Instant,
    guard_window: std::time::Duration,
) {
    map.retain(|_, entry| {
        entry.epoch == epoch
            && (entry.marked_at >= sync_started_at
                || now.saturating_duration_since(entry.marked_at) <= guard_window)
    });
    if map.is_empty() {
        return;
    }
    for t in threads.iter_mut() {
        let Some(entry) = map.get(&t.id).copied() else {
            continue;
        };
        let t_ts = zalo_core::chat::parser::normalize_ts_ms(t.last_ts);
        if entry.read_up_to_ts > 0 && t_ts > entry.read_up_to_ts {
            map.remove(&t.id);
            continue;
        }
        let marked_during_sync = entry.marked_at >= sync_started_at;
        let within_guard = now.saturating_duration_since(entry.marked_at) <= guard_window;
        if (marked_during_sync || within_guard) && t.unread_count > 0 {
            t.unread_count = 0;
            if entry.read_up_to_ts > 0 {
                t.last_read_in_ts = t.last_read_in_ts.max(entry.read_up_to_ts);
            }
        }
    }
}

pub struct AccountRuntime {
    pub session: Arc<Mutex<Session>>,
    pub store: Arc<Mutex<MessageStore>>,
    pub store_reader: Arc<RwLock<Arc<MessageStoreReader>>>,
    pub media_vault: Arc<RwLock<Arc<MediaVault>>>,
    pub gdrive: Arc<GDriveRuntime>,
    pub phone_sync: Arc<PhoneSyncRuntime>,
    pub ws_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    pub ws_cmd_tx: Arc<Mutex<Option<socket::WsCommandSender>>>,
    pub qr_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    pub qr_generation: Arc<AtomicU64>,
    pub active_thread_id: Arc<Mutex<Option<String>>>,
    pub call_mgr: Arc<call::CallManager>,
    pub scheduler: scheduler::SchedulerHandle,
    pub ai_cancel_tokens: Arc<Mutex<HashMap<String, AiCancelToken>>>,
    pub ai_session_epochs: Arc<Mutex<HashMap<String, u64>>>,
    pub account_epoch: Arc<AtomicU64>,
    pub delta_seq: Arc<AtomicU64>,
    pub sticker_cache: Arc<Mutex<StickerRuntimeCache>>,
    pub sticker_library: StickerLibrary,
    pub preload_convers_last_run: Arc<std::sync::Mutex<Option<(u64, std::time::Instant)>>>,
    pub threads_sync_lock: Arc<Mutex<()>>,
    pub threads_sync_last_ok: Arc<std::sync::Mutex<Option<(u64, std::time::Instant)>>>,
    pub recent_local_mark_read: Arc<std::sync::Mutex<HashMap<String, RecentLocalMarkRead>>>,
    pub archived_sync_lock: Arc<Mutex<()>>,
    pub recent_local_archive: Arc<std::sync::Mutex<HashMap<String, RecentLocalArchive>>>,
    pub group_profiles: Arc<crate::group_profiles::GroupProfiles>,
}

impl AccountRuntime {
    pub fn current_epoch(&self) -> u64 {
        self.account_epoch.load(Ordering::Acquire)
    }

    pub fn bump_epoch(&self) -> u64 {
        let next = self.account_epoch.fetch_add(1, Ordering::AcqRel) + 1;
        self.sticker_library.cancel.send_replace(());
        zalo_core::chat::messaging::clear_sticker_detail_mem_cache();
        let mut guard = self
            .recent_local_mark_read
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.clear();
        drop(guard);
        let mut arch_guard = self
            .recent_local_archive
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        arch_guard.clear();
        drop(arch_guard);
        self.group_profiles.reset(next);
        next
    }

    pub fn record_local_archive(&self, thread_ids: &[String], archived: bool) {
        let epoch = self.current_epoch();
        let now = std::time::Instant::now();
        let mut guard = self
            .recent_local_archive
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, entry| {
            entry.epoch == epoch
                && now.saturating_duration_since(entry.updated_at) <= RECENT_LOCAL_ARCHIVE_GUARD
        });
        for tid in thread_ids {
            let clean = tid.trim();
            if !clean.is_empty() {
                guard.insert(
                    clean.to_string(),
                    RecentLocalArchive {
                        epoch,
                        updated_at: now,
                        archived,
                    },
                );
            }
        }
    }

    pub fn clear_local_archive(&self, thread_ids: &[String]) {
        let mut guard = self
            .recent_local_archive
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for tid in thread_ids {
            guard.remove(tid.trim());
        }
    }

    pub fn clamp_recently_archived_threads(
        &self,
        threads: &mut [zalo_core::chat::ThreadDto],
        epoch: u64,
        sync_started_at: std::time::Instant,
    ) -> std::collections::HashSet<String> {
        let now = std::time::Instant::now();
        let mut guard = self
            .recent_local_archive
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        clamp_recently_archived_threads_in_map(
            &mut guard,
            threads,
            epoch,
            sync_started_at,
            now,
            RECENT_LOCAL_ARCHIVE_GUARD,
        )
    }

    pub fn protected_recent_archive_ids(
        &self,
        epoch: u64,
        sync_started_at: std::time::Instant,
    ) -> std::collections::HashSet<String> {
        let now = std::time::Instant::now();
        let mut guard = self
            .recent_local_archive
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut empty: Vec<zalo_core::chat::ThreadDto> = Vec::new();
        clamp_recently_archived_threads_in_map(
            &mut guard,
            &mut empty,
            epoch,
            sync_started_at,
            now,
            RECENT_LOCAL_ARCHIVE_GUARD,
        )
    }

    pub fn record_local_mark_read(&self, thread_id: &str, read_up_to_ts: i64) {
        let epoch = self.current_epoch();
        let now = std::time::Instant::now();
        let ts_norm = zalo_core::chat::parser::normalize_ts_ms(read_up_to_ts);
        let mut guard = self
            .recent_local_mark_read
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.retain(|_, entry| {
            entry.epoch == epoch
                && now.saturating_duration_since(entry.marked_at) <= RECENT_LOCAL_MARK_READ_GUARD
        });
        let next_ts = guard
            .get(thread_id)
            .map(|prev| prev.read_up_to_ts.max(ts_norm))
            .unwrap_or(ts_norm);
        guard.insert(
            thread_id.to_string(),
            RecentLocalMarkRead {
                epoch,
                marked_at: now,
                read_up_to_ts: next_ts,
            },
        );
    }

    pub fn clear_local_mark_read(&self, thread_id: &str) {
        let mut guard = self
            .recent_local_mark_read
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        guard.remove(thread_id);
    }

    pub fn clamp_recently_marked_read_threads(
        &self,
        threads: &mut [zalo_core::chat::ThreadDto],
        epoch: u64,
        sync_started_at: std::time::Instant,
    ) {
        let now = std::time::Instant::now();
        let mut guard = self
            .recent_local_mark_read
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        clamp_recently_marked_read_threads_in_map(
            &mut guard,
            threads,
            epoch,
            sync_started_at,
            now,
            RECENT_LOCAL_MARK_READ_GUARD,
        );
    }

    pub fn next_delta_seq(&self) -> u64 {
        self.delta_seq.fetch_add(1, Ordering::AcqRel) + 1
    }

    pub fn threads_sync_recently_completed(
        &self,
        epoch: u64,
        cooldown: std::time::Duration,
    ) -> bool {
        let guard = self
            .threads_sync_last_ok
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        match *guard {
            Some((prev_epoch, prev_ts)) => prev_epoch == epoch && prev_ts.elapsed() < cooldown,
            None => false,
        }
    }

    pub fn record_threads_sync_completed(&self, epoch: u64) {
        let mut guard = self
            .threads_sync_last_ok
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = Some((epoch, std::time::Instant::now()));
    }

    pub fn try_claim_preload_convers_slot(&self, min_interval: std::time::Duration) -> bool {
        let epoch = self.current_epoch();
        let now = std::time::Instant::now();
        let mut guard = self
            .preload_convers_last_run
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some((prev_epoch, prev_ts)) = *guard {
            if prev_epoch == epoch && now.saturating_duration_since(prev_ts) < min_interval {
                return false;
            }
        }
        *guard = Some((epoch, now));
        true
    }

    pub fn record_preload_convers_run(&self) {
        let epoch = self.current_epoch();
        let mut guard = self
            .preload_convers_last_run
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = Some((epoch, std::time::Instant::now()));
    }

    pub fn clear_preload_convers_slot(&self) {
        let mut guard = self
            .preload_convers_last_run
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = None;
    }
}

pub type PendingOwnReactionEntry = (String, String, String, bool, std::time::Instant);

pub struct AppState {
    pub paths: StoragePaths,
    pub shared_root: PathBuf,
    pub account: AccountRuntime,
    pub media_protocol_token: String,
    pub translate_cfg: Arc<Mutex<TranslateConfig>>,
    pub relay_cfg: Arc<Mutex<RelayConfig>>,
    pub pending_update: Arc<Mutex<Option<tauri_plugin_updater::Update>>>,
    pub close_to_tray: Arc<AtomicBool>,
    pub allow_exit: Arc<AtomicBool>,
    pub passcode_locked: Arc<AtomicBool>,
    pub notify_popup: notify_popup::NotifyPopupController,
    pub capture_overlay: capture_overlay::CaptureOverlayController,
    pub media_viewer: crate::media_viewer::MediaViewerController,
    pub local_ocr: Arc<crate::local_ocr::LocalOcrManager>,
    pub tts: Arc<crate::tts::TtsManager>,
    pub stt: Arc<crate::stt::SttManager>,
    pub call_captions: Arc<crate::call_captions::CallCaptionsManager>,
    pub webapp_op_lock: Arc<Mutex<()>>,
    pub webapp_epoch: Arc<AtomicU64>,
    pub webapp_base_urls: Arc<Mutex<HashMap<String, String>>>,
    pub webapp_last_used_ms: Arc<Mutex<HashMap<String, u64>>>,
    pub webapp_active_label: Arc<Mutex<Option<String>>>,
    pub webapp_last_popup_ms: Arc<AtomicU64>,
    pub webapp_accounts: Arc<Mutex<webapp_accounts::WebAppAccountStore>>,
    pub recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
    pub approved_attachment_paths: Arc<std::sync::Mutex<VecDeque<PathBuf>>>,
    pub staged_raw_uploads: Arc<std::sync::Mutex<HashMap<String, StagedRawUpload>>>,
    pub upload_cancel_flags: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
    pub recent_reaction_cli_ids: Arc<std::sync::Mutex<VecDeque<String>>>,
    pub pending_own_reactions: Arc<std::sync::Mutex<Vec<PendingOwnReactionEntry>>>,
    pub ai_config: Arc<Mutex<AiConfig>>,
    pub zeroclaw_acp: ZeroClawAcpManager,
    pub zeroclaw_install_lock: Arc<Mutex<()>>,
    pub zeroclaw_installing: Arc<AtomicBool>,
    pub antigravity_acp: AntigravityAcpManager,
    pub antigravity_install_lock: Arc<Mutex<()>>,
    pub antigravity_installing: Arc<AtomicBool>,
    pub local_api: Arc<local_api::LocalApiManager>,
    pub mcp_bridge: Arc<mcp_bridge::TezaMcpBridge>,
    pub miniapps: Arc<crate::commands::miniapps::MiniAppManager>,
    pub lan_presence: Arc<crate::lan_presence::LanPresenceManager>,
    pub lan_share: Arc<crate::lan_share::LanShareManager>,
    pub internet_p2p: Arc<crate::internet_p2p::InternetP2pManager>,
    pub taskbar_badge: Arc<Mutex<crate::taskbar_badge::TaskbarBadgeState>>,
}

impl std::ops::Deref for AppState {
    type Target = AccountRuntime;

    fn deref(&self) -> &Self::Target {
        &self.account
    }
}

pub(crate) fn record_own_reaction_cli_id_in_buf(buf: &mut VecDeque<String>, cli_id: &str) {
    let clean = cli_id.trim();
    if clean.is_empty() || clean == "0" {
        return;
    }
    let key = format!("own:{clean}");
    if buf.iter().any(|existing| existing == &key) {
        return;
    }
    if buf.len() >= 512 {
        buf.pop_front();
    }
    buf.push_back(key);
}

pub(crate) fn forget_own_reaction_cli_id_in_buf(buf: &mut VecDeque<String>, cli_id: &str) {
    let clean = cli_id.trim();
    if clean.is_empty() || clean == "0" {
        return;
    }
    let key = format!("own:{clean}");
    buf.retain(|existing| existing != &key);
}

pub(crate) fn should_skip_ws_reaction_event_in_buf(
    buf: &mut VecDeque<String>,
    event_cli_id: &str,
    target_msg_id: &str,
) -> bool {
    let clean_cli = event_cli_id.trim();
    if clean_cli.is_empty() || clean_cli == "0" {
        return false;
    }
    let own_key = format!("own:{clean_cli}");
    if buf.iter().any(|existing| existing == &own_key) {
        return true;
    }
    let ev_key = format!("ev:{clean_cli}::{}", target_msg_id.trim());
    if buf.iter().any(|existing| existing == &ev_key) {
        return true;
    }
    if buf.len() >= 512 {
        buf.pop_front();
    }
    buf.push_back(ev_key);
    false
}

impl AppState {
    pub fn record_own_reaction_cli_id(&self, cli_id: &str) {
        let mut buf = self
            .recent_reaction_cli_ids
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        record_own_reaction_cli_id_in_buf(&mut buf, cli_id);
    }

    pub fn forget_own_reaction_cli_id(&self, cli_id: &str) {
        let mut buf = self
            .recent_reaction_cli_ids
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        forget_own_reaction_cli_id_in_buf(&mut buf, cli_id);
    }

    pub fn should_skip_ws_reaction_event(&self, event_cli_id: &str, target_msg_id: &str) -> bool {
        let mut buf = self
            .recent_reaction_cli_ids
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        should_skip_ws_reaction_event_in_buf(&mut buf, event_cli_id, target_msg_id)
    }

    pub fn record_pending_own_reaction(
        &self,
        thread_id: &str,
        msg_id: &str,
        emoji: &str,
        removed: bool,
    ) {
        let mut list = self
            .pending_own_reactions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        list.retain(|(_, _, _, _, ts)| now.duration_since(*ts).as_secs() < 15);
        if list.len() >= 128 {
            list.remove(0);
        }
        list.push((
            thread_id.trim().to_string(),
            msg_id.trim().to_string(),
            emoji.trim().to_string(),
            removed,
            now,
        ));
    }

    pub fn forget_pending_own_reaction(
        &self,
        thread_id: &str,
        msg_id: &str,
        emoji: &str,
        removed: bool,
    ) {
        let mut list = self
            .pending_own_reactions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(pos) = list.iter().rposition(|(t, m, e, r, _)| {
            t == thread_id.trim()
                && m == msg_id.trim()
                && e == emoji.trim()
                && *r == removed
        }) {
            list.remove(pos);
        }
    }

    pub fn consume_pending_own_reaction(
        &self,
        thread_id: &str,
        msg_id: &str,
        emoji: Option<&str>,
        removed: bool,
    ) -> bool {
        let mut list = self
            .pending_own_reactions
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let now = std::time::Instant::now();
        list.retain(|(_, _, _, _, ts)| now.duration_since(*ts).as_secs() < 15);
        let clean_t = thread_id.trim();
        let clean_m = msg_id.trim();
        let clean_e = emoji.map(str::trim).unwrap_or("");
        if let Some(pos) = list.iter().position(|(t, m, e, r, _)| {
            *r == removed
                && m == clean_m
                && (t == clean_t || t.trim_start_matches('g') == clean_t.trim_start_matches('g'))
                && (removed || clean_e.is_empty() || e == clean_e)
        }) {
            list.remove(pos);
            true
        } else {
            false
        }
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
    #[serde(default)]
    pub full_screen_buzz: bool,
    #[serde(default)]
    pub msg_id: Option<String>,
    #[serde(default)]
    pub max_visible: Option<usize>,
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
pub(crate) const TOAST_STACK_PAD: f64 = 6.0;
pub(crate) const TOAST_STACK_GAP: f64 = 8.0;
pub(crate) const TOAST_CARD_H_COMPACT: f64 = 64.0;
pub(crate) const TOAST_CARD_H_TALL: f64 = 80.0;

#[cfg_attr(not(test), allow(dead_code))]
pub(crate) fn compute_toast_logical_size(body: &str) -> (f64, f64) {
    let trimmed = body.trim();
    if trimmed.contains('\n') || trimmed.chars().count() > 38 {
        (TOAST_LOGICAL_W, TOAST_LOGICAL_H_TALL)
    } else {
        (TOAST_LOGICAL_W, TOAST_LOGICAL_H_COMPACT)
    }
}

pub(crate) fn compute_toast_card_logical_height(body: &str) -> f64 {
    let trimmed = body.trim();
    if trimmed.contains('\n') || trimmed.chars().count() > 34 {
        TOAST_CARD_H_TALL
    } else {
        TOAST_CARD_H_COMPACT
    }
}

pub(crate) fn compute_toast_stack_logical_size<S: AsRef<str>>(bodies: &[S]) -> (f64, f64) {
    let width = TOAST_LOGICAL_W + TOAST_STACK_PAD * 2.0;
    if bodies.is_empty() {
        return (width, TOAST_CARD_H_COMPACT + TOAST_STACK_PAD * 2.0);
    }
    let cards_h: f64 = bodies
        .iter()
        .map(|b| compute_toast_card_logical_height(b.as_ref()))
        .sum();
    let gaps_h = TOAST_STACK_GAP * (bodies.len().saturating_sub(1) as f64);
    (width, cards_h + gaps_h + TOAST_STACK_PAD * 2.0)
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
    #[allow(dead_code)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AttachmentMetaDto {
    pub path: String,
    pub file_name: String,
    pub size_bytes: u64,
    pub is_image: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_data_url: Option<String>,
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
    err.chain().find_map(|cause| match cause.downcast_ref::<SessionError>() {
        Some(SessionError::Expired { code }) => Some(*code),
        _ => None,
    })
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

pub(crate) fn abort_handle_if_not_current_task(handle: &JoinHandle<()>) -> bool {
    if Some(handle.id()) != tokio::task::try_id() {
        handle.abort();
        true
    } else {
        false
    }
}

pub(crate) fn is_matching_account_epoch(app: &AppHandle, expected_epoch: Option<u64>) -> bool {
    match expected_epoch {
        Some(exp) => {
            app.try_state::<AppState>()
                .map(|st| st.account.current_epoch())
                == Some(exp)
        }
        None => true,
    }
}

pub(crate) async fn cleanup_ephemeral_session_resources(app: &AppHandle, st: &AppState) {
    crate::commands::webapp::hide_all_webapp_children(app);
    crate::notify_popup::force_destroy_sync(app, &st.notify_popup);
    let _ = st.lan_share.stop_all().await;
    let _ = st.internet_p2p.stop_all(None).await;
    st.lan_presence.announce_offline_now().await;
    if let Ok(mut approved) = st.approved_attachment_paths.lock() {
        approved.clear();
    }
    st.recent_saved_files.lock().await.clear();
    let staged_paths: Vec<PathBuf> = {
        if let Ok(mut staged) = st.staged_raw_uploads.lock() {
            staged.drain().map(|(_, entry)| entry.path).collect()
        } else {
            Vec::new()
        }
    };
    for p in staged_paths {
        let _ = tokio::fs::remove_file(p).await;
    }
}

pub(crate) async fn clear_expired_session(
    app: &AppHandle,
    sess_arc: &Arc<Mutex<Session>>,
    ws_task_arc: Option<&Arc<Mutex<Option<JoinHandle<()>>>>>,
    paths: &StoragePaths,
    expected_epoch: Option<u64>,
    reason: String,
    emit_event: bool,
) {
    if !is_matching_account_epoch(app, expected_epoch) {
        return;
    }
    {
        let mut sess = sess_arc.lock().await;
        if !is_matching_account_epoch(app, expected_epoch) {
            return;
        }
        let stable_imei =
            Session::load_or_create_device_imei(&paths.device_imei_file(), Some(&sess.imei))
                .unwrap_or_else(|_| sess.imei.clone());
        if let Ok(fresh) = Session::new_with_relay_and_imei(sess.relay.clone(), stable_imei) {
            *sess = fresh;
        } else {
            sess.zpw_sek = None;
            sess.secret_key = None;
        }
    }
    crate::commands::popout::close_all_chat_popout_windows(app);
    if let Some(ws_arc) = ws_task_arc {
        if let Some(handle) = ws_arc.lock().await.take() {
            abort_handle_if_not_current_task(&handle);
        }
    } else if let Some(st) = app.try_state::<AppState>() {
        if let Some(handle) = st.ws_task.lock().await.take() {
            abort_handle_if_not_current_task(&handle);
        }
    }
    if let Some(st) = app.try_state::<AppState>() {
        st.qr_generation.fetch_add(1, Ordering::SeqCst);
        if let Some(handle) = st.qr_task.lock().await.take() {
            abort_handle_if_not_current_task(&handle);
        }
        let prev_ws_cmd = st.account.ws_cmd_tx.lock().await.take();
        st.account
            .phone_sync
            .clear_for_logout(prev_ws_cmd.as_ref(), Some(app))
            .await;
        *st.active_thread_id.lock().await = None;
        st.media_vault.read().await.set_active_thread(None);
        st.account.bump_epoch();
        st.gdrive.cancel_active_operations();
        bump_all_ai_session_epochs(&st.ai_session_epochs).await;
        cancel_all_ai_tokens(&st.ai_cancel_tokens).await;
        cancel_all_upload_flags(&st.upload_cancel_flags).await;
        cleanup_ephemeral_session_resources(app, &st).await;
        st.mcp_bridge.reset_for_logout().await;
        st.miniapps.clear_all_sessions();
        st.zeroclaw_acp.shutdown_all().await;
        st.antigravity_acp.shutdown_all().await;
        st.call_mgr.teardown_for_session(Some(app), sess_arc).await;
        {
            let prev_vault = st.media_vault.read().await.clone();
            prev_vault.flush_access_touches(&st.store).await;
        }
        let fallback_db = st.paths.history_db(None);
        rebind_store_and_reader(&st.store, &st.store_reader, &fallback_db, false).await;
        emit_core_delta_for_app(app, vec![CoreDeltaOp::ThreadsInvalidate]);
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
    expected_epoch: Option<u64>,
    reason: String,
    emit_event: bool,
) {
    if let Some(st) = app.try_state::<AppState>() {
        clear_expired_session(
            app,
            &st.session,
            Some(&st.ws_task),
            &st.paths,
            expected_epoch,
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

pub(crate) fn is_duplicate_ws_message_replay(
    existing: &MessageDto,
    incoming: &MessageDto,
) -> bool {
    existing.is_recalled == incoming.is_recalled
        && existing.is_pinned == incoming.is_pinned
        && (incoming.ts <= 0 || existing.ts == incoming.ts)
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

pub(crate) fn ws_message_fallback_title_for_kind(
    msg: &MessageDto,
    kind: ThreadKind,
) -> Option<&str> {
    if kind != ThreadKind::Direct || msg.is_outgoing {
        return None;
    }
    let sender_bare = msg.sender_id.trim().split('_').next().unwrap_or("").trim();
    let thread_bare = msg.thread_id.trim().split('_').next().unwrap_or("").trim();
    if !sender_bare.is_empty() && !thread_bare.is_empty() && sender_bare != thread_bare {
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

#[derive(Debug, Clone)]
pub(crate) struct WsRecalledOutcome {
    pub canonical_tid: String,
    pub canonical_mid: String,
    pub updated_msg: Option<MessageDto>,
    pub orphans: Vec<String>,
    pub threads_touched: bool,
    pub gdrive_touched: bool,
}

pub(crate) fn apply_ws_recalled_action(
    store: &MessageStore,
    thread_id: &str,
    msg_id: &str,
    cli_msg_id: Option<&str>,
) -> WsRecalledOutcome {
    let keep_rec = store.get_keep_recalled_messages();
    let pre_match = store
        .get_message_by_ids(thread_id, msg_id, cli_msg_id)
        .ok()
        .flatten();
    let mut orphans = Vec::new();
    if !keep_rec {
        let (cleanup_tid, cleanup_mid) = match pre_match.as_ref() {
            Some(m) => (m.thread_id.as_str(), m.msg_id.as_str()),
            None => (thread_id, msg_id),
        };
        if let Ok(paths) = store.cleanup_orphaned_media_for_msg(cleanup_tid, cleanup_mid) {
            orphans.extend(paths);
        }
    }
    let matched_id = store
        .mark_recalled_by_any_id(thread_id, msg_id, cli_msg_id)
        .ok()
        .flatten();
    let canonical_tid = pre_match
        .as_ref()
        .map(|m| m.thread_id.clone())
        .unwrap_or_else(|| thread_id.to_string());
    let canonical_mid = matched_id
        .clone()
        .unwrap_or_else(|| msg_id.to_string());
    let (updated_msg, threads_touched, gdrive_touched) = if let Some(ref mid) = matched_id {
        let updated = store.get_message(&canonical_tid, mid).ok().flatten();
        (updated, true, true)
    } else {
        (None, false, false)
    };
    WsRecalledOutcome {
        canonical_tid,
        canonical_mid,
        updated_msg,
        orphans,
        threads_touched,
        gdrive_touched,
    }
}

#[derive(Debug, Clone, Default)]
pub(crate) struct WsDeletedOutcome {
    pub deleted_events: Vec<(String, String)>,
    pub updated_msgs: Vec<MessageDto>,
    pub active_sync_remaining: Option<(String, Vec<MessageDto>)>,
    pub orphans: Vec<String>,
    pub threads_touched: bool,
    pub gdrive_touched: bool,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn apply_ws_deleted_action(
    store: &MessageStore,
    thread_id: &str,
    msg_id: Option<&str>,
    cli_msg_id: Option<&str>,
    for_everyone: bool,
    delete_before_ts: Option<i64>,
    active_thread_id: Option<&str>,
) -> WsDeletedOutcome {
    let mut out = WsDeletedOutcome::default();
    if let Some(before_ts) = delete_before_ts {
        let cutoff_norm = normalize_ts_ms(before_ts);
        let active_matches = active_thread_id.is_some_and(|cur| {
            cur == thread_id
                || (!clean_group_id(cur).is_empty()
                    && clean_group_id(cur) == clean_group_id(thread_id))
        });
        let removed_active_ids: Vec<(String, String)> = if active_matches {
            let cur_tid = active_thread_id.unwrap_or(thread_id);
            store
                .load_messages_before(cur_tid, None, None, 200)
                .unwrap_or_default()
                .into_iter()
                .filter(|m| normalize_ts_ms(m.ts) <= cutoff_norm)
                .map(|m| (m.thread_id, m.msg_id))
                .collect()
        } else {
            Vec::new()
        };
        if let Ok((deleted_count, orphans)) =
            store.delete_messages_up_to_ts_with_orphans(thread_id, before_ts)
        {
            out.orphans.extend(orphans);
            out.threads_touched = true;
            if deleted_count > 0 {
                out.gdrive_touched = true;
            }
            out.deleted_events.extend(removed_active_ids);
            if active_matches {
                let cur_tid = active_thread_id.unwrap_or(thread_id);
                if let Ok(remaining) = store.load_messages_before(cur_tid, None, None, 50) {
                    out.active_sync_remaining = Some((cur_tid.to_string(), remaining));
                }
            }
        }
        return out;
    }

    if msg_id.is_some() || cli_msg_id.is_some() {
        let lookup_mid = msg_id.unwrap_or("");
        let pre_match = store
            .get_message_by_ids(thread_id, lookup_mid, cli_msg_id)
            .ok()
            .flatten();
        if let Some(ref existing) = pre_match {
            if let Ok(paths) =
                store.cleanup_orphaned_media_for_msg(&existing.thread_id, &existing.msg_id)
            {
                out.orphans.extend(paths);
            }
        }
        let matched = store
            .delete_message_by_any_id(thread_id, msg_id, cli_msg_id, for_everyone)
            .ok()
            .flatten();
        let canonical_tid = pre_match
            .as_ref()
            .map(|m| m.thread_id.clone())
            .unwrap_or_else(|| thread_id.to_string());
        if let Some(matched_id) = matched {
            out.threads_touched = true;
            out.gdrive_touched = true;
            if for_everyone {
                if let Ok(Some(tombstoned)) =
                    store.get_message_by_ids(&canonical_tid, &matched_id, cli_msg_id)
                {
                    out.updated_msgs.push(tombstoned);
                } else {
                    out.deleted_events.push((canonical_tid, matched_id));
                }
            } else {
                out.deleted_events.push((canonical_tid, matched_id));
            }
        } else if let Some(raw_mid) = msg_id {
            let trimmed = raw_mid.trim();
            if !trimmed.is_empty() && trimmed != "0" {
                out.threads_touched = true;
                out.deleted_events.push((canonical_tid, trimmed.to_string()));
            }
        }
    }
    out
}

#[derive(Debug, Clone, Default)]
pub(crate) struct WsThreadSyncOutcome {
    pub social_events: Vec<SocialWsEventDto>,
    pub board_updated_events: Vec<zalo_core::chat::BoardUpdatedDto>,
    pub alias_updates: Vec<(String, String)>,
    pub group_meta_updates: Vec<(String, String, String)>,
    pub threads_touched: bool,
    pub resync_archived: bool,
    pub resync_labels: bool,
    pub hidden_pin_changed: bool,
    pub newly_hidden_thread_ids: Vec<String>,
}

fn parse_sync_i64(v: &serde_json::Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
}

fn clean_sync_conv_id(raw: &str) -> String {
    let t = raw.trim();
    if t.is_empty() {
        return String::new();
    }
    if let Some(rest) = t.strip_prefix("group_") {
        return rest.trim().to_string();
    }
    if let Some(rest) = t
        .strip_prefix('g')
        .or_else(|| t.strip_prefix('G'))
        .or_else(|| t.strip_prefix('u'))
        .or_else(|| t.strip_prefix('U'))
    {
        if !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()) {
            return rest.to_string();
        }
    }
    t.to_string()
}

fn extract_sync_ids_from_value(val: &serde_json::Value) -> Vec<String> {
    let mut out = Vec::new();
    let unwrapped_owned;
    let effective = match val {
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    unwrapped_owned = parsed;
                    &unwrapped_owned
                } else {
                    val
                }
            } else {
                val
            }
        }
        _ => val,
    };
    let Some(arr) = effective.as_array() else {
        return out;
    };
    let id_keys = [
        "thread_id",
        "id",
        "convId",
        "conversId",
        "threadId",
        "uid",
        "grid",
        "userId",
        "groupId",
        "group_id",
    ];
    for entry in arr {
        let (candidate, is_group) = match entry {
            serde_json::Value::String(s) => (
                Some(s.clone()),
                s.starts_with("group_") || s.starts_with('g') || s.starts_with('G'),
            ),
            serde_json::Value::Number(n) => (Some(n.to_string()), false),
            serde_json::Value::Object(_) => {
                let grp = entry
                    .get("is_group")
                    .or_else(|| entry.get("isGroup"))
                    .and_then(|v| {
                        v.as_bool()
                            .or_else(|| parse_sync_i64(v).map(|n| n != 0))
                    })
                    .unwrap_or(false)
                    || entry.get("type").and_then(parse_sync_i64) == Some(1)
                    || entry.get("grid").is_some()
                    || entry.get("groupId").is_some()
                    || entry.get("group_id").is_some();
                (pick_str(entry, &id_keys), grp)
            }
            _ => (None, false),
        };
        if let Some(raw) = candidate {
            let cleaned = clean_sync_conv_id(&raw);
            if !cleaned.is_empty() && cleaned != "0" && cleaned != "-1" {
                let normalized = if is_group && !cleaned.starts_with('g') {
                    format!("g{cleaned}")
                } else {
                    cleaned
                };
                if !out.iter().any(|x| x == &normalized) {
                    out.push(normalized);
                }
            }
        }
    }
    out
}

fn resolve_stored_thread_id(store: &MessageStore, tid: &str) -> String {
    let clean = tid.trim();
    if clean.is_empty() {
        return String::new();
    }
    if store.get_thread_kind(clean).ok().flatten().is_some() {
        return clean.to_string();
    }
    if let Some(bare) = clean.strip_prefix('g') {
        if !bare.is_empty() && store.get_thread_kind(bare).ok().flatten().is_some() {
            return bare.to_string();
        }
    } else {
        let prefixed = format!("g{clean}");
        if store.get_thread_kind(&prefixed).ok().flatten().is_some() {
            return prefixed;
        }
    }
    clean.to_string()
}

pub(crate) fn apply_ws_thread_sync_action(
    store: &MessageStore,
    kind: &str,
    thread_ids: &[String],
    payload: &serde_json::Value,
    now_ms: i64,
) -> WsThreadSyncOutcome {
    let mut out = WsThreadSyncOutcome {
        threads_touched: true,
        ..Default::default()
    };
    let k = kind.trim();
    if k == "group" || k.starts_with("group_") {
        let group_name = pick_str(payload, &["groupName", "name"]).unwrap_or_default();
        let group_avatar = pick_str(payload, &["fullAvt", "avt", "avatar"])
            .map(|u| normalize_avatar_url(&u))
            .unwrap_or_default();
        let is_topic_pin_sync = matches!(
            k,
            "group_new_pin_topic"
                | "group_unpin_topic"
                | "group_update_topic"
                | "group_remove_topic"
        );
        let topic_id = if is_topic_pin_sync {
            payload
                .get("topic")
                .or_else(|| payload.get("groupTopic"))
                .and_then(|t| pick_str(t, &["topicId", "id"]))
                .or_else(|| pick_str(payload, &["topicId"]))
        } else {
            None
        };
        for tid in thread_ids {
            let resolved = resolve_stored_thread_id(store, tid);
            if resolved.is_empty() {
                continue;
            }
            if !group_name.is_empty() || !group_avatar.is_empty() {
                let _ =
                    store.upsert_group_thread_profile_meta(&resolved, &group_name, &group_avatar);
                out.group_meta_updates.push((
                    resolved.clone(),
                    group_name.clone(),
                    group_avatar.clone(),
                ));
            }
            if is_topic_pin_sync {
                out.board_updated_events
                    .push(zalo_core::chat::BoardUpdatedDto {
                        thread_id: resolved.clone(),
                        kind: "pin".to_string(),
                        action: k.to_string(),
                        topic_id: topic_id.clone(),
                    });
            }
            out.social_events.push(SocialWsEventDto {
                kind: "group_updated".to_string(),
                thread_id: Some(resolved),
                user_id: None,
                self_removed: false,
            });
        }
        return out;
    }

    match k {
        "pinned_convers" => {
            let action = payload
                .get("action")
                .or_else(|| payload.get("actionType"))
                .and_then(parse_sync_i64);
            if let Some(pinned) = match action {
                Some(1) => Some(true),
                Some(2) => Some(false),
                _ => None,
            } {
                for tid in thread_ids {
                    let resolved = resolve_stored_thread_id(store, tid);
                    if !resolved.is_empty() {
                        let _ = store.set_thread_pinned(&resolved, pinned);
                    }
                }
            }
        }
        "mute_set" | "mute_unset" | "mute" => {
            let muted_opt = match k {
                "mute_set" => Some(true),
                "mute_unset" => Some(false),
                _ => match payload.get("act").and_then(|v| v.as_str()) {
                    Some("set") => Some(true),
                    Some("unset") => Some(false),
                    _ => None,
                },
            };
            if let Some(muted) = muted_opt {
                let muted_until_ts = if muted {
                    payload
                        .get("endTime")
                        .or_else(|| payload.get("muteUntil"))
                        .and_then(parse_sync_i64)
                        .filter(|&ts| ts > 0)
                        .map(normalize_ts_ms)
                        .or_else(|| {
                            payload
                                .get("duration")
                                .and_then(parse_sync_i64)
                                .filter(|&d| d > 0)
                                .map(|d| now_ms.saturating_add(d.saturating_mul(1000)))
                        })
                        .unwrap_or(0)
                } else {
                    0
                };
                for tid in thread_ids {
                    let resolved = resolve_stored_thread_id(store, tid);
                    if !resolved.is_empty() {
                        let _ = store.set_thread_muted_until(&resolved, muted, muted_until_ts);
                    }
                }
            }
        }
        "archived_chat" => {
            let sub = payload
                .get("act")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let action_type = payload
                .get("actionType")
                .or_else(|| payload.get("action_type"))
                .and_then(parse_sync_i64);
            let archived_opt = if sub == "add" || action_type == Some(0) {
                Some(true)
            } else if matches!(sub.as_str(), "remove" | "delete") || action_type == Some(1) {
                Some(false)
            } else {
                None
            };
            if let Some(ver) = payload
                .get("version")
                .and_then(parse_sync_i64)
                .filter(|&v| v > 0)
            {
                let _ = store.update_remote_archived_version_monotonic(ver);
            }
            if let Some(archived) = archived_opt {
                for tid in thread_ids {
                    let resolved = resolve_stored_thread_id(store, tid);
                    if !resolved.is_empty() {
                        let _ = store.set_thread_archived(&resolved, archived);
                    }
                }
            }
            if archived_opt.is_none()
                || sub == "update"
                || payload.get("items").is_some()
                || payload.get("action").is_some()
            {
                out.resync_archived = true;
            }
        }
        "hidden_chat" => {
            let sub = payload
                .get("act")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            if sub == "reset" {
                let _ = store.reset_hidden_pin_and_unhide_all();
                out.hidden_pin_changed = true;
            } else if sub == "change_pin" {
                let new_pin = pick_str(payload, &["pin", "pinCode", "pin_code"]);
                if store
                    .sync_remote_hidden_pin_md5_with_clear(new_pin.as_deref(), false)
                    .unwrap_or(false)
                {
                    out.hidden_pin_changed = true;
                }
            } else {
                for key in ["add_items", "addItems", "add_threads", "addThreads"] {
                    if let Some(val) = payload.get(key) {
                        for tid in extract_sync_ids_from_value(val) {
                            let resolved = resolve_stored_thread_id(store, &tid);
                            if !resolved.is_empty() {
                                let _ = store.set_thread_hidden(&resolved, true);
                                if !out.newly_hidden_thread_ids.contains(&resolved) {
                                    out.newly_hidden_thread_ids.push(resolved);
                                }
                            }
                        }
                    }
                }
                for key in ["del_items", "delItems", "del_threads", "delThreads"] {
                    if let Some(val) = payload.get(key) {
                        for tid in extract_sync_ids_from_value(val) {
                            let resolved = resolve_stored_thread_id(store, &tid);
                            if !resolved.is_empty() {
                                let _ = store.set_thread_hidden(&resolved, false);
                            }
                        }
                    }
                }
            }
        }
        "alias" => {
            let sub = payload
                .get("act")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .trim()
                .to_ascii_lowercase();
            let is_remove = matches!(sub.as_str(), "remove" | "delete" | "clear");
            let alias_val = if is_remove {
                String::new()
            } else {
                pick_str(payload, &["alias", "displayName", "name"]).unwrap_or_default()
            };
            if is_remove || !alias_val.is_empty() {
                for tid in thread_ids {
                    let resolved = resolve_stored_thread_id(store, tid);
                    if resolved.is_empty() {
                        continue;
                    }
                    if let Ok(Some(updated)) = store.set_thread_alias(&resolved, &alias_val) {
                        if !updated.title.is_empty() && !is_raw_numeric_uid_like(&updated.title) {
                            out.alias_updates.push((resolved, updated.title));
                        }
                    } else if !alias_val.is_empty() && !is_raw_numeric_uid_like(&alias_val) {
                        out.alias_updates.push((resolved, alias_val.clone()));
                    }
                }
            }
        }
        "profile" => {
            let name =
                pick_str(payload, &["displayName", "zaloName", "name"]).unwrap_or_default();
            let avatar = pick_str(payload, &["avatar", "avt", "fullAvt"])
                .map(|u| normalize_avatar_url(&u))
                .unwrap_or_default();
            if !name.is_empty() || !avatar.is_empty() {
                for tid in thread_ids {
                    let resolved = resolve_stored_thread_id(store, tid);
                    if resolved.is_empty() {
                        continue;
                    }
                    let _ = store.upsert_thread_profile_meta(&resolved, &name, &avatar);
                    if !name.is_empty() && !is_raw_numeric_uid_like(&name) {
                        let effective = store
                            .get_thread_by_id(&resolved)
                            .ok()
                            .flatten()
                            .map(|t| t.title)
                            .filter(|t| !t.trim().is_empty())
                            .unwrap_or_else(|| name.clone());
                        out.alias_updates.push((resolved, effective));
                    }
                }
            }
        }
        "label_convers" => {
            out.resync_labels = true;
        }
        _ => {}
    }

    out
}

pub(crate) type WsBatchPersistResult = (std::collections::HashSet<(String, String)>, Vec<String>);

pub(crate) fn upsert_ws_non_poll_batch_with_fallback(
    store: &mut MessageStore,
    batch: &[MessageDto],
) -> WsBatchPersistResult {
    if batch.is_empty() {
        return (std::collections::HashSet::new(), Vec::new());
    }
    match store.upsert_messages_batch_returning_persisted(batch) {
        Ok(res) => res,
        Err(batch_err) => {
            eprintln!(
                "[teza][ws] upsert_messages_batch_returning_persisted failed for {} messages ({batch_err}); falling back to per-message upsert",
                batch.len()
            );
            let mut persisted = std::collections::HashSet::new();
            let mut orphans = Vec::new();
            for item in batch {
                match store.upsert_message_returning_persisted(item) {
                    Ok((was_persisted, msg_orphans)) => {
                        if was_persisted {
                            persisted.insert((item.thread_id.clone(), item.msg_id.clone()));
                        }
                        if !msg_orphans.is_empty() {
                            orphans.extend(msg_orphans);
                        }
                    }
                    Err(item_err) => {
                        eprintln!(
                            "[teza][ws] per-message upsert failed for thread={} msg_id={}: {item_err}",
                            item.thread_id, item.msg_id
                        );
                    }
                }
            }
            (persisted, orphans)
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum WsExpiredAction {
    ClearSession,
    RetryAfter(std::time::Duration),
}

pub(crate) fn decide_ws_expired_action(
    http_status: &zalo_core::session::SessionStatus,
    recent_recoveries: u32,
) -> WsExpiredAction {
    match http_status {
        zalo_core::session::SessionStatus::Expired { .. } => WsExpiredAction::ClearSession,
        zalo_core::session::SessionStatus::Valid
        | zalo_core::session::SessionStatus::Unreachable => match recent_recoveries {
            0 => WsExpiredAction::RetryAfter(std::time::Duration::from_secs(4)),
            1 => WsExpiredAction::RetryAfter(std::time::Duration::from_secs(10)),
            // A headless profile has no window to restart a stopped receiver.
            _ => WsExpiredAction::RetryAfter(std::time::Duration::from_secs(60)),
        },
    }
}

fn next_ws_recovery_count(epoch: u64) -> u32 {
    static TRACKER: std::sync::OnceLock<std::sync::Mutex<(u64, std::time::Instant, u32)>> =
        std::sync::OnceLock::new();
    let lock = TRACKER.get_or_init(|| {
        std::sync::Mutex::new((
            0,
            std::time::Instant::now()
                .checked_sub(std::time::Duration::from_secs(120))
                .unwrap_or_else(std::time::Instant::now),
            0,
        ))
    });
    let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
    let now = std::time::Instant::now();
    if guard.0 != epoch || now.duration_since(guard.1) > std::time::Duration::from_secs(60) {
        *guard = (epoch, now, 1);
        return 0;
    }
    let prev = guard.2;
    guard.2 = prev.saturating_add(1);
    prev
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
    let ws_epoch = app
        .try_state::<AppState>()
        .map(|st| st.account.current_epoch());

    let handle = tokio::spawn(async move {
        let ws_imei = sess_clone.imei.clone();
        let (initial_titles, initial_group_profiles) = if let Some(st) = app.try_state::<AppState>() {
            let reader = st.store_reader.read().await.clone();
            tokio::task::spawn_blocking(move || {
                (
                    reader.resolve_known_titles().unwrap_or_default(),
                    reader.resolve_known_group_profiles().unwrap_or_default(),
                )
            })
            .await
            .unwrap_or_default()
        } else {
            let store = store_arc.lock().await;
            (
                store.resolve_known_titles().unwrap_or_default(),
                store.resolve_known_group_profiles().unwrap_or_default(),
            )
        };
        if !initial_group_profiles.is_empty() {
            if let Some(st) = app.try_state::<AppState>() {
                st.account.group_profiles.remember(
                    ws_epoch,
                    initial_group_profiles
                        .into_iter()
                        .map(|(id, (title, avatar))| (id, title, avatar)),
                );
            }
        }
        let ws_name_cache = Arc::new(Mutex::new(initial_titles));
        let in_flight_uids = Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
        let in_flight_thread_uids =
            Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
        let in_flight_group_ids =
            Arc::new(Mutex::new(std::collections::HashSet::<String>::new()));
        let mut cleared_up_to_msg_id: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        let mut saw_reconnect = false;

        loop {
            if !is_matching_account_epoch(&app, ws_epoch) {
                break;
            }
            let initial_cursors = {
                let store = store_arc.lock().await;
                store.load_ws_queue_cursors()
            };
            let (mut rx, cmd_tx) =
                socket::spawn_with_session_and_cursors(sess_arc_for_ws.clone(), initial_cursors);
            if let Some(st) = app.try_state::<AppState>() {
                if is_matching_account_epoch(&app, ws_epoch) {
                    *st.account.ws_cmd_tx.lock().await = Some(cmd_tx);
                } else {
                    break;
                }
            }
            let mut retry_delay: Option<std::time::Duration> = None;

            while let Some(sig) = rx.recv().await {
            if !is_matching_account_epoch(&app, ws_epoch) {
                break;
            }
            match sig {
                WsSignal::Status(status) => {
                    let _ = app.emit("core://connection-status", status);
                    if let Some(st) = app.try_state::<AppState>() {
                        let connected = status == socket::WsStatus::Connected;
                        crate::background::ws_status(&app, connected);
                        st.account.phone_sync.set_ws_connected(connected);
                        if connected && app.try_state::<crate::background::Headless>().is_none() {
                            crate::commands::phone_sync::maybe_schedule_startup_recent_photo_catchup(
                                app.clone(),
                                st.account.current_epoch(),
                            );
                        }
                    }
                    if status == socket::WsStatus::Reconnecting {
                        saw_reconnect = true;
                    } else if status == socket::WsStatus::Connected && saw_reconnect {
                        saw_reconnect = false;
                        let app_bg = app.clone();
                        tauri::async_runtime::spawn(async move {
                            if !is_matching_account_epoch(&app_bg, ws_epoch) {
                                return;
                            }
                            if let Some(st) = app_bg.try_state::<AppState>() {
                                if st.account.try_claim_preload_convers_slot(
                                    std::time::Duration::from_secs(15),
                                ) {
                                    if let Err(e) =
                                        crate::commands::sync::execute_preload_convers(&app_bg, &st)
                                            .await
                                    {
                                        if is_matching_account_epoch(&app_bg, ws_epoch) {
                                            st.account.clear_preload_convers_slot();
                                        }
                                        eprintln!(
                                            "[teza][ws-reconnect] preloadconvers catch-up error: {e}"
                                        );
                                    }
                                }
                            }
                        });
                    }
                }
                WsSignal::QueueCursor { queue_key, cursor } => {
                    let store = store_arc.lock().await;
                    if is_matching_account_epoch(&app, ws_epoch) {
                        let _ = store.save_ws_queue_cursor(&queue_key, &cursor);
                    }
                }
                WsSignal::QueueOverflow => {
                    eprintln!("[teza][ws] queue overflow (evict=1) detected — scheduling HTTP catch-up");
                    let app_bg = app.clone();
                    tauri::async_runtime::spawn(async move {
                        if !is_matching_account_epoch(&app_bg, ws_epoch) {
                            return;
                        }
                        if let Some(st) = app_bg.try_state::<AppState>() {
                            if let Err(e) =
                                crate::commands::sync::execute_preload_convers(&app_bg, &st).await
                            {
                                eprintln!("[teza][ws-overflow] preloadconvers error: {e}");
                            }
                        }
                    });
                }
                WsSignal::ResetQueueCursors => {
                    let store = store_arc.lock().await;
                    if is_matching_account_epoch(&app, ws_epoch) {
                        let _ = store.clear_ws_queue_cursors();
                    }
                }
                WsSignal::Expired { code, message } => {
                    if !is_matching_account_epoch(&app, ws_epoch) {
                        break;
                    }
                    // Verify via HTTP before ever deleting session.json: transient WS
                    // duplicate/kick frames (3000/3001/3003) during profile switches or
                    // quick restarts do not mean the saved Zalo session is revoked.
                    let http_status = {
                        let mut snap = sess_arc_for_ws.lock().await.clone_shallow();
                        tokio::time::timeout(
                            std::time::Duration::from_secs(10),
                            snap.verify_and_refresh_profile(),
                        )
                        .await
                        .unwrap_or(zalo_core::session::SessionStatus::Unreachable)
                    };
                    if !is_matching_account_epoch(&app, ws_epoch) {
                        break;
                    }
                    let recent = next_ws_recovery_count(ws_epoch.unwrap_or(0));
                    match decide_ws_expired_action(&http_status, recent) {
                        WsExpiredAction::ClearSession => {
                            let reason = format!(
                                "Phiên đăng nhập đã hết hạn (mã {code}: {message}). Vui lòng quét lại mã QR."
                            );
                            clear_expired_session(
                                &app,
                                &sess_arc_for_ws,
                                None,
                                &paths,
                                ws_epoch,
                                reason,
                                true,
                            )
                            .await;
                        }
                        WsExpiredAction::RetryAfter(delay) => {
                            eprintln!(
                                "[teza][ws] WS closed with code={code} ({message}) while HTTP session is {:?}; preserving session.json and retrying in {}s (attempt {})",
                                http_status,
                                delay.as_secs(),
                                recent.saturating_add(1)
                            );
                            let _ = app.emit("core://connection-status", socket::WsStatus::Reconnecting);
                            crate::background::ws_status(&app, false);
                            retry_delay = Some(delay);
                        }
                    }
                    break;
                }
                WsSignal::Event(ev) => {
                    if crate::diag::enabled()
                        && matches!(ev.cmd, 590 | 591 | 592 | 601 | 603 | 611 | 612 | 613)
                    {
                        crate::diag::log_line(
                            "ws-raw",
                            &format!(
                                "cmd={} sub={} shape={}",
                                ev.cmd,
                                ev.sub_cmd,
                                crate::diag::redact_json_structure(&ev.payload)
                            ),
                        );
                    }
                    if !should_dispatch_ws_event(&ev) {
                        continue;
                    }
                    let mut actions = parse_ws_event(&ev, &my_uid, &send2me_id);
                    if actions.is_empty() {
                        if crate::diag::enabled()
                            && matches!(ev.cmd, 601 | 603 | 611 | 612 | 613)
                        {
                            crate::diag::log_line(
                                "ws-parsed-empty",
                                &format!("cmd={} sub={} actions=0", ev.cmd, ev.sub_cmd),
                            );
                        }
                        continue;
                    }

                    for act in &actions {
                        match act {
                            WsParsedAction::FileUploadDone { file_id, file_url } => {
                                zalo_core::chat::messaging::notify_async_file_done(
                                    file_id, file_url,
                                );
                            }
                            WsParsedAction::PhotoUploadDone(photo_ev) => {
                                zalo_core::chat::messaging::notify_async_photo_done(
                                    photo_ev.clone(),
                                );
                            }
                            WsParsedAction::VoiceUploadDone(voice_ev) => {
                                zalo_core::chat::messaging::notify_async_voice_done(
                                    voice_ev.clone(),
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
                            WsParsedAction::Sync2TransferAfterLogin { temp_key, imei, .. } => {
                                if imei.is_empty() || *imei == ws_imei {
                                    if let Some(st) = app.try_state::<AppState>() {
                                        st.account
                                            .phone_sync
                                            .record_temp_key(temp_key.clone(), chrono_now_ms())
                                            .await;
                                        let snap = st.account.phone_sync.status_snapshot().await;
                                        let _ = app.emit("core://phone-sync-status", &snap);
                                    }
                                }
                            }
                            WsParsedAction::Sync2Status {
                                sync_id,
                                status,
                                from_device,
                            } => {
                                if let Some(st) = app.try_state::<AppState>() {
                                    st.account.phone_sync.push_ws_event(Sync2WsEvent::Status {
                                        sync_id: sync_id.clone(),
                                        status: *status,
                                        from_device: *from_device,
                                    });
                                }
                            }
                            WsParsedAction::Sync2UploadBatch {
                                sync_id,
                                idx,
                                is_last,
                                err,
                                error_code,
                                msg_url,
                                batch_type,
                            } => {
                                if let Some(st) = app.try_state::<AppState>() {
                                    st.account
                                        .phone_sync
                                        .push_ws_event(Sync2WsEvent::UploadBatch {
                                            sync_id: sync_id.clone(),
                                            idx: *idx,
                                            is_last: *is_last,
                                            err: *err,
                                            error_code: *error_code,
                                            msg_url: msg_url.clone(),
                                            batch_type: *batch_type,
                                        });
                                }
                            }
                            WsParsedAction::Sync2Error {
                                sync_id,
                                idx,
                                error_code,
                            } => {
                                if let Some(st) = app.try_state::<AppState>() {
                                    st.account.phone_sync.push_ws_event(Sync2WsEvent::Error {
                                        sync_id: sync_id.clone(),
                                        idx: *idx,
                                        error_code: *error_code,
                                    });
                                }
                            }
                            _ => {}
                        }
                    }

                    let mut missing_uids: Vec<String> = Vec::new();
                    {
                        let cache = ws_name_cache.lock().await;
                        let mut inflight = in_flight_uids.lock().await;
                        for act in &mut actions {
                            if let WsParsedAction::Message { msg, .. } = act {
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
                    let mut missing_group_thread_ids: Vec<String> = Vec::new();
                    let mut auto_cache_jobs: Vec<(String, &'static str, String, String)> =
                        Vec::new();
                    let mut auto_download_file_jobs: Vec<AutoDownloadFileJob> = Vec::new();
                    let ws_file_sizes = zalo_core::chat::parser::extract_ws_file_sizes(&ev.payload);
                    let mut orphaned_media_paths: Vec<String> = Vec::new();
                    let mut voip_events = Vec::new();
                    let mut typing_events: Vec<zalo_core::chat::TypingEventDto> = Vec::new();
                    let mut presence_events: Vec<zalo_core::chat::PresenceUpdatedDto> = Vec::new();
                    let mut read_synced_events: Vec<(String, bool)> = Vec::new();
                    let mut ws_unread_bumped_threads: Vec<String> = Vec::new();
                    let mut social_events: Vec<SocialWsEventDto> = Vec::new();
                    let mut poll_updated_events: Vec<(String, Option<i64>)> = Vec::new();
                    let mut board_updated_events: Vec<zalo_core::chat::BoardUpdatedDto> =
                        Vec::new();
                    let mut poll_detail_refresh_jobs: Vec<(String, i64)> = Vec::new();
                    let mut self_removed_thread_ids: Vec<String> = Vec::new();
                    let mut newly_hidden_thread_ids: Vec<String> = Vec::new();
                    let mut hidden_pin_changed = false;
                    let mut hidden_pin_current: Option<bool> = None;
                    let mut alias_cache_updates: Vec<(String, String)> = Vec::new();
                    let mut reaction_updated_msgs: HashMap<(String, String), MessageDto> =
                        HashMap::new();
                    let mut react_ack_one_one: Vec<String> = Vec::new();
                    let mut react_ack_groups: HashMap<String, Vec<String>> = HashMap::new();
                    let mut threads_touched = false;
                    let mut resync_archived = false;
                    let mut resync_labels = false;
                    let mut gdrive_mutation_touched = false;
                    let mut quick_messages_updated: Option<QuickMessageListDto> = None;
                    let mut thread_ttl_updates: Vec<(String, i64)> = Vec::new();
                    let mut stickers_synced_events: Vec<(i64, Vec<i64>)> = Vec::new();
                    let mut self_profile_refresh_needed = false;
                    let mut privacy_settings_delta: HashMap<String, i32> = HashMap::new();
                    {
                        let mut store = store_arc.lock().await;
                        if !is_matching_account_epoch(&app, ws_epoch) {
                            break;
                        }
                        let mut unresolved_direct_cache: Option<
                            std::collections::HashSet<String>,
                        > = None;
                        let mut cleared_ts_cache: HashMap<String, i64> = HashMap::new();
                        let mut thread_kind_cache: HashMap<String, Option<ThreadKind>> =
                            HashMap::new();
                        let mut thread_read_ts_cache: HashMap<String, i64> = HashMap::new();

                        struct StagedWsMessage {
                            msg: MessageDto,
                            already_in_store: bool,
                            persisted_individually: bool,
                            prev_ts: Option<i64>,
                            transitioned_to_recalled: bool,
                            is_group: bool,
                            kind_was_mismatched: bool,
                            was_updated_existing_poll: bool,
                            incoming_poll_sparse: bool,
                        }
                        let mut staged_msgs: Vec<StagedWsMessage> = Vec::new();
                        let mut non_poll_batch: Vec<MessageDto> = Vec::new();
                        let mut seen_non_poll_in_frame: HashMap<(String, String), (usize, usize)> =
                            HashMap::new();
                        let mut other_actions: Vec<WsParsedAction> = Vec::new();

                        for act in actions {
                            match act {
                                WsParsedAction::Message {
                                    mut msg,
                                    is_group: ws_is_group,
                                } => {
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
                                    let prev_ts = existing_msg.as_ref().map(|m| m.ts);
                                    let transitioned_to_recalled = msg.is_recalled
                                        && existing_msg
                                            .as_ref()
                                            .is_some_and(|prev| !prev.is_recalled);
                                    let stored_kind = *thread_kind_cache
                                        .entry(msg.thread_id.clone())
                                        .or_insert_with(|| {
                                            store.get_thread_kind(&msg.thread_id).ok().flatten()
                                        });
                                    let is_group =
                                        ws_is_group || stored_kind == Some(ThreadKind::Group);
                                    let kind_was_mismatched = ws_is_group
                                        && stored_kind.is_some_and(|k| k != ThreadKind::Group);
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
                                        match upsert_incoming_message_with_orphans(
                                            &mut store, &mut msg,
                                        ) {
                                            Ok((was_updated_existing_poll, msg_orphans)) => {
                                                let persisted_in_db = store
                                                    .get_message(&msg.thread_id, &msg.msg_id)
                                                    .ok()
                                                    .flatten()
                                                    .is_some();
                                                if !msg_orphans.is_empty() {
                                                    orphaned_media_paths.extend(msg_orphans);
                                                    gdrive_mutation_touched = true;
                                                } else if transitioned_to_recalled
                                                    && persisted_in_db
                                                {
                                                    gdrive_mutation_touched = true;
                                                }
                                                if persisted_in_db || already_in_store {
                                                    staged_msgs.push(StagedWsMessage {
                                                        msg: *msg,
                                                        already_in_store,
                                                        persisted_individually: persisted_in_db,
                                                        prev_ts,
                                                        transitioned_to_recalled,
                                                        is_group,
                                                        kind_was_mismatched,
                                                        was_updated_existing_poll:
                                                            was_updated_existing_poll
                                                                && persisted_in_db,
                                                        incoming_poll_sparse,
                                                    });
                                                }
                                            }
                                            Err(err) => {
                                                eprintln!(
                                                    "[teza][ws] poll upsert failed for thread={} msg_id={}: {err}",
                                                    msg.thread_id, msg.msg_id
                                                );
                                            }
                                        }
                                    } else if is_reminder_for_dedupe(&msg) {
                                        match store.upsert_or_merge_reminder_message(&msg) {
                                            Ok((
                                                merged_msg,
                                                was_updated_existing_rem,
                                                deleted_syn_ids,
                                            )) => {
                                                let persisted_in_db = store
                                                    .get_message(
                                                        &merged_msg.thread_id,
                                                        &merged_msg.msg_id,
                                                    )
                                                    .ok()
                                                    .flatten()
                                                    .is_some();
                                                for del_mid in deleted_syn_ids {
                                                    let _ = app.emit(
                                                        "core://message-deleted",
                                                        serde_json::json!({
                                                            "thread_id": merged_msg.thread_id,
                                                            "msg_id": del_mid,
                                                        }),
                                                    );
                                                }
                                                if persisted_in_db || already_in_store {
                                                    staged_msgs.push(StagedWsMessage {
                                                        msg: merged_msg,
                                                        already_in_store: already_in_store
                                                            || (was_updated_existing_rem
                                                                && persisted_in_db),
                                                        persisted_individually: persisted_in_db,
                                                        prev_ts,
                                                        transitioned_to_recalled,
                                                        is_group,
                                                        kind_was_mismatched,
                                                        was_updated_existing_poll: false,
                                                        incoming_poll_sparse: false,
                                                    });
                                                }
                                            }
                                            Err(err) => {
                                                eprintln!(
                                                    "[teza][ws] reminder upsert failed for thread={} msg_id={}: {err}",
                                                    msg.thread_id, msg.msg_id
                                                );
                                            }
                                        }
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
                                                staged_msgs[staged_idx].is_group |= is_group;
                                                staged_msgs[staged_idx].kind_was_mismatched |=
                                                    kind_was_mismatched;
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
                                            persisted_individually: false,
                                            prev_ts,
                                            transitioned_to_recalled,
                                            is_group,
                                            kind_was_mismatched,
                                            was_updated_existing_poll: false,
                                            incoming_poll_sparse,
                                        });
                                    }
                                }
                                other => other_actions.push(other),
                            }
                        }

                        let (persisted_non_poll, batch_orphans) =
                            upsert_ws_non_poll_batch_with_fallback(&mut store, &non_poll_batch);
                        if !batch_orphans.is_empty() {
                            orphaned_media_paths.extend(batch_orphans);
                            gdrive_mutation_touched = true;
                        }

                        let mut unread_incremented_threads: std::collections::HashSet<String> =
                            std::collections::HashSet::new();

                        for staged in staged_msgs {
                            let StagedWsMessage {
                                msg,
                                already_in_store,
                                persisted_individually,
                                prev_ts,
                                transitioned_to_recalled,
                                is_group,
                                kind_was_mismatched,
                                was_updated_existing_poll,
                                incoming_poll_sparse,
                            } = staged;
                            let is_persisted = persisted_individually
                                || persisted_non_poll
                                    .contains(&(msg.thread_id.clone(), msg.msg_id.clone()));
                            if !is_persisted && !already_in_store {
                                continue;
                            }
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
                                let emitted = if msg.is_recalled && transitioned_to_recalled {
                                    threads_touched = true;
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
                                if prev_ts.is_some_and(|old_ts| {
                                    old_ts > emitted.ts && emitted.ts > 0
                                }) && store
                                    .reconcile_authoritative_thread_preview(&emitted.thread_id)
                                    .unwrap_or(false)
                                {
                                    threads_touched = true;
                                }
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
                                ws_unread_bumped_threads.push(msg.thread_id.clone());
                            }
                            if clear_unread && msg_ts_norm > thread_last_read_in_ts {
                                thread_read_ts_cache.insert(msg.thread_id.clone(), msg_ts_norm);
                                if let Some(st) = app.try_state::<AppState>() {
                                    st.account.record_local_mark_read(&msg.thread_id, msg_ts_norm);
                                }
                            }
                            let fallback_kind = if is_group {
                                ThreadKind::Group
                            } else if !send2me_id.is_empty() && msg.thread_id == send2me_id {
                                ThreadKind::Cloud
                            } else {
                                ThreadKind::Direct
                            };
                            let cached_group_meta = if is_group {
                                app.try_state::<AppState>()
                                    .and_then(|st| st.account.group_profiles.get(ws_epoch, &msg.thread_id))
                            } else {
                                None
                            };
                            let (fallback_title, fallback_avatar): (Option<String>, Option<String>) =
                                match fallback_kind {
                                    ThreadKind::Group => match cached_group_meta {
                                        Some((ref t, ref a)) => (
                                            (!t.trim().is_empty()).then(|| t.clone()),
                                            (!a.trim().is_empty()).then(|| a.clone()),
                                        ),
                                        None => (None, None),
                                    },
                                    ThreadKind::Cloud => {
                                        (Some("Cloud của tôi".to_string()), None)
                                    }
                                    ThreadKind::Direct => (
                                        ws_message_fallback_title_for_kind(
                                            &msg,
                                            ThreadKind::Direct,
                                        )
                                        .map(str::to_string),
                                        None,
                                    ),
                                };
                            let created = store
                                .update_thread_preview_with_fallback_kind_and_meta(
                                    &msg.thread_id,
                                    &preview,
                                    msg.ts,
                                    inc_unread,
                                    clear_unread,
                                    Some(fallback_kind),
                                    fallback_title.as_deref(),
                                    fallback_avatar.as_deref(),
                                )
                                .unwrap_or(false);
                            if kind_was_mismatched {
                                thread_kind_cache
                                    .insert(msg.thread_id.clone(), Some(ThreadKind::Group));
                                threads_touched = true;
                            } else if created {
                                thread_kind_cache
                                    .insert(msg.thread_id.clone(), Some(fallback_kind));
                            }
                            let thread_hint = if created || kind_was_mismatched || is_group {
                                store.get_thread_by_id(&msg.thread_id).ok().flatten()
                            } else {
                                None
                            };
                            if is_group {
                                let stored_needs_group_hydrate = thread_hint.as_ref().is_none_or(|t| {
                                    crate::group_profiles::unresolved_title(&t.title, &t.id)
                                        || ((created || kind_was_mismatched)
                                            && t.avatar.trim().is_empty())
                                });
                                if stored_needs_group_hydrate
                                    && !missing_group_thread_ids
                                        .iter()
                                        .any(|g| g == &msg.thread_id)
                                {
                                    missing_group_thread_ids.push(msg.thread_id.clone());
                                }
                            } else if is_direct_peer_thread_id(
                                &msg.thread_id,
                                &my_uid,
                                &send2me_id,
                            ) {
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
                            let is_live_flag = classify_ws_message_is_live(
                                ev.cmd,
                                already_in_store,
                                already_cleared || msg_already_read,
                                msg.is_recalled,
                            );
                            if let Some(ref att_url) = msg.attachment_url {
                                if let Some(kind) = classify_ws_auto_cache_kind(&msg.msg_type) {
                                    if validate_teza_media_remote_url(att_url).is_ok() {
                                        if kind == "file"
                                            && is_live_flag == Some(true)
                                            && !msg.is_outgoing
                                            && !msg.is_recalled
                                            && msg.saved_path.is_none()
                                        {
                                            let known_size = ws_file_sizes
                                                .get(&msg.msg_id)
                                                .copied()
                                                .or_else(|| {
                                                    msg.cli_msg_id
                                                        .as_deref()
                                                        .and_then(|cid| ws_file_sizes.get(cid).copied())
                                                });
                                            auto_download_file_jobs.push(AutoDownloadFileJob {
                                                url: att_url.clone(),
                                                file_name: msg.attachment_name.clone(),
                                                known_size_bytes: known_size,
                                                thread_id: msg.thread_id.clone(),
                                                msg_id: msg.msg_id.clone(),
                                            });
                                        }
                                        auto_cache_jobs.push((
                                            att_url.clone(),
                                            kind,
                                            msg.thread_id.clone(),
                                            msg.msg_id.clone(),
                                        ));
                                    }
                                }
                            }
                            if is_live_flag == Some(true)
                                && !already_in_store
                                && !msg.is_recalled
                                && msg.msg_type == "chat.call"
                            {
                                call_mgr
                                    .on_call_summary_message(&msg.thread_id, msg.ts)
                                    .await;
                            }
                            if is_live_flag == Some(true) && msg.ts > 1_000_000_000_000 {
                                if let Some(next_offset) =
                                    zalo_core::session::observe_live_server_ts_ms(msg.ts)
                                {
                                    let _ = app.emit("core://server-clock-offset", next_offset);
                                }
                            }
                            let suppress_unread = !msg.is_outgoing
                                && (already_in_store || already_cleared || msg_already_read);
                            if is_live_flag == Some(true) && !suppress_unread
                                && app.try_state::<crate::background::Headless>().is_some()
                            {
                                if let Ok(Some(thread)) = store.get_thread_by_id(&msg.thread_id) {
                                    crate::background::incoming(&app, &msg, &thread);
                                }
                            }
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
                                    add_notification_thread_hint(
                                        obj, fallback_kind, thread_hint.as_ref(),
                                    );
                                }
                                let _ = app.emit("core://message-new", emitted);
                            } else {
                                let _ = app.emit("core://message-new", &msg);
                            }
                            if is_live_flag.unwrap_or(false)
                                && !already_in_store
                                && !msg.is_recalled
                                && msg.ttl_ms <= 0
                                && crate::commands::media_library::is_gif_message(&msg)
                            {
                                let is_hidden = store
                                    .list_threads(zalo_core::chat::FolderFilter::All)
                                    .ok()
                                    .and_then(|ths| {
                                        ths.into_iter()
                                            .find(|t| t.id == msg.thread_id)
                                            .map(|t| t.is_hidden)
                                    })
                                    .unwrap_or(false);
                                crate::commands::media_library::spawn_autosave_chat_gif(
                                    &app,
                                    &msg,
                                    is_hidden,
                                );
                            }
                            if !missing_uids.is_empty()
                                && missing_uids.iter().any(|u| u == &msg.sender_id)
                            {
                                pending_resolve_msgs.push(msg);
                            }
                        }

                        for act in other_actions {
                            match act {
                                WsParsedAction::Message { .. } => {}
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
                                    if let Some(st) = app.try_state::<AppState>() {
                                        if is_unread {
                                            st.account.clear_local_mark_read(&thread_id);
                                        } else {
                                            let read_ts = store
                                                .get_thread_last_read_in_ts(&thread_id)
                                                .unwrap_or(0);
                                            st.account.record_local_mark_read(&thread_id, read_ts);
                                        }
                                    }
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
                                WsParsedAction::Recalled {
                                    thread_id,
                                    msg_id,
                                    cli_msg_id,
                                } => {
                                    let res = apply_ws_recalled_action(
                                        &store,
                                        &thread_id,
                                        &msg_id,
                                        cli_msg_id.as_deref(),
                                    );
                                    if !res.orphans.is_empty() {
                                        orphaned_media_paths.extend(res.orphans);
                                    }
                                    if res.threads_touched {
                                        threads_touched = true;
                                    }
                                    if res.gdrive_touched {
                                        gdrive_mutation_touched = true;
                                    }
                                    if let Some(updated) = res.updated_msg {
                                        let _ = app.emit("core://message-updated", &updated);
                                        let _ = app.emit("core://message-recalled", &updated);
                                    } else {
                                        let _ = app.emit(
                                            "core://message-recalled",
                                            serde_json::json!({
                                                "thread_id": res.canonical_tid,
                                                "msg_id": res.canonical_mid,
                                                "cli_msg_id": cli_msg_id,
                                            }),
                                        );
                                    }
                                }
                                WsParsedAction::Deleted {
                                    thread_id,
                                    msg_id,
                                    cli_msg_id,
                                    for_everyone,
                                    delete_before_ts,
                                } => {
                                    let res = apply_ws_deleted_action(
                                        &store,
                                        &thread_id,
                                        msg_id.as_deref(),
                                        cli_msg_id.as_deref(),
                                        for_everyone,
                                        delete_before_ts,
                                        active_id.as_deref(),
                                    );
                                    if !res.orphans.is_empty() {
                                        orphaned_media_paths.extend(res.orphans);
                                    }
                                    if res.threads_touched {
                                        threads_touched = true;
                                    }
                                    if res.gdrive_touched {
                                        gdrive_mutation_touched = true;
                                    }
                                    for updated in res.updated_msgs {
                                        let _ = app.emit("core://message-updated", &updated);
                                    }
                                    for (del_tid, del_mid) in res.deleted_events {
                                        let _ = app.emit(
                                            "core://message-deleted",
                                            serde_json::json!({
                                                "thread_id": del_tid,
                                                "msg_id": del_mid,
                                            }),
                                        );
                                    }
                                    if let Some((sync_tid, remaining)) = res.active_sync_remaining {
                                        let _ = app.emit(
                                            "core://thread-messages-synced",
                                            ThreadMessagesSyncedPayload {
                                                thread_id: sync_tid,
                                                messages: remaining,
                                                has_more: false,
                                            },
                                        );
                                    }
                                }
                                WsParsedAction::ThreadSync {
                                    kind,
                                    thread_ids,
                                    payload,
                                } => {
                                    if crate::diag::enabled() {
                                        crate::diag::log_line(
                                            "ws-thread-sync",
                                            &format!(
                                                "kind={kind} ids_len={} shape={}",
                                                thread_ids.len(),
                                                crate::diag::redact_json_structure(&payload)
                                            ),
                                        );
                                    }
                                    let res = apply_ws_thread_sync_action(
                                        &store,
                                        &kind,
                                        &thread_ids,
                                        &payload,
                                        chrono_now_ms(),
                                    );
                                    if res.threads_touched {
                                        threads_touched = true;
                                    }
                                    if res.resync_archived {
                                        resync_archived = true;
                                    }
                                    if res.resync_labels {
                                        resync_labels = true;
                                    }
                                    if res.hidden_pin_changed {
                                        hidden_pin_changed = true;
                                        hidden_pin_current = store.has_hidden_pin().ok();
                                    }
                                    if !res.newly_hidden_thread_ids.is_empty() {
                                        newly_hidden_thread_ids.extend(res.newly_hidden_thread_ids);
                                    }
                                    if !res.social_events.is_empty() {
                                        social_events.extend(res.social_events);
                                    }
                                    if !res.board_updated_events.is_empty() {
                                        board_updated_events.extend(res.board_updated_events);
                                    }
                                    if !res.alias_updates.is_empty() {
                                        alias_cache_updates.extend(res.alias_updates);
                                    }
                                    if !res.group_meta_updates.is_empty() {
                                        if let Some(st) = app.try_state::<AppState>() {
                                            st.account
                                                .group_profiles.remember(ws_epoch, res.group_meta_updates);
                                        }
                                    }
                                }
                                WsParsedAction::Reaction {
                                    thread_id,
                                    is_group,
                                    msg_id,
                                    cli_msg_id,
                                    reaction_msg_id,
                                    event_cli_msg_id,
                                    actor_id,
                                    emoji,
                                    me,
                                    removed,
                                    count,
                                } => {
                                    let app_state = app.try_state::<AppState>();
                                    let skip_mem = event_cli_msg_id
                                        .as_deref()
                                        .zip(app_state.as_ref())
                                        .is_some_and(|(ecid, st)| {
                                            st.should_skip_ws_reaction_event(ecid, &msg_id)
                                        });
                                    let skip_own_pending = !skip_mem
                                        && me
                                        && app_state.as_ref().is_some_and(|st| {
                                            st.consume_pending_own_reaction(
                                                &thread_id,
                                                &msg_id,
                                                emoji.as_deref(),
                                                removed,
                                            )
                                        });
                                    let mut seen_keys = Vec::new();
                                    if let Some(ref rmid) = reaction_msg_id {
                                        seen_keys.push(format!("rmid:{rmid}::{msg_id}"));
                                    }
                                    if let Some(ref ecid) = event_cli_msg_id {
                                        seen_keys.push(format!("ecli:{ecid}::{msg_id}"));
                                    }
                                    let is_brand_new = if !seen_keys.is_empty() {
                                        store
                                            .mark_reaction_event_seen(&seen_keys)
                                            .unwrap_or(true)
                                    } else {
                                        true
                                    };
                                    if is_brand_new {
                                        if let Some(ref rmid) = reaction_msg_id {
                                            if is_group {
                                                let entry = react_ack_groups
                                                    .entry(thread_id.clone())
                                                    .or_default();
                                                if !entry.iter().any(|x| x == rmid) {
                                                    entry.push(rmid.clone());
                                                }
                                            } else if !react_ack_one_one.iter().any(|x| x == rmid) {
                                                react_ack_one_one.push(rmid.clone());
                                            }
                                        }
                                    }
                                    let already_seen =
                                        skip_mem || skip_own_pending || !is_brand_new;
                                    if crate::diag::enabled() {
                                        crate::diag::log_line(
                                            "ws-react",
                                            &format!(
                                                "msg_id={msg_id} rmid={reaction_msg_id:?} event_cli={event_cli_msg_id:?} emoji={emoji:?} me={me} removed={removed} count={count:?} skip_mem={skip_mem} skip_own={skip_own_pending} new={is_brand_new}"
                                            ),
                                        );
                                    }
                                    if !already_seen {
                                        let is_backlog_pull = matches!(
                                            ev.cmd,
                                            zalo_core::chat::parser::CMD_REACTION_PULL_1_1
                                                | zalo_core::chat::parser::CMD_REACTION_PULL_GROUP
                                        );
                                        if let Ok(Some(updated)) =
                                            store.apply_reaction_event_with_count(
                                                &thread_id,
                                                &msg_id,
                                                cli_msg_id.as_deref(),
                                                actor_id.as_deref(),
                                                emoji.as_deref(),
                                                me,
                                                removed,
                                                count,
                                                !removed && !is_backlog_pull,
                                            )
                                        {
                                            if crate::diag::enabled() {
                                                let summary: Vec<String> = updated
                                                    .reactions
                                                    .iter()
                                                    .map(|r| format!("{}:{}:me={}", r.emoji, r.count, r.me))
                                                    .collect();
                                                crate::diag::log_line(
                                                    "ws-react-applied",
                                                    &format!("msg_id={} after=[{}]", updated.msg_id, summary.join(",")),
                                                );
                                            }
                                            gdrive_mutation_touched = true;
                                            reaction_updated_msgs.insert(
                                                (updated.thread_id.clone(), updated.msg_id.clone()),
                                                updated,
                                            );
                                        }
                                    }
                                }
                                WsParsedAction::Typing(ev) => {
                                    typing_events.push(ev);
                                }
                                WsParsedAction::Presence(ev) => {
                                    presence_events.push(ev);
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
                                WsParsedAction::BoardUpdated(ev) => {
                                    board_updated_events.push(ev);
                                }
                                WsParsedAction::QuickMessageSync {
                                    act,
                                    items,
                                    deleted_ids,
                                    version,
                                } => {
                                    let updated_list = if act == "delete" {
                                        store.delete_quick_message_items(&deleted_ids, version).ok()
                                    } else {
                                        store.upsert_quick_message_items(&items, version).ok()
                                    };
                                    if let Some(list) = updated_list {
                                        quick_messages_updated = Some(list);
                                    }
                                }
                                WsParsedAction::ThreadTtlUpdated {
                                    thread_id,
                                    ttl_ms,
                                    ..
                                } => {
                                    let resolved_tid = resolve_stored_thread_id(&store, &thread_id);
                                    let _ = store.set_thread_ttl(&resolved_tid, ttl_ms);
                                    thread_ttl_updates.push((resolved_tid, ttl_ms.max(0)));
                                    threads_touched = true;
                                }
                                WsParsedAction::SelfProfileUpdated { .. } => {
                                    self_profile_refresh_needed = true;
                                }
                                WsParsedAction::PrivacySettingsUpdated { updates } => {
                                    for (k, v) in updates {
                                        privacy_settings_delta.insert(k, v);
                                    }
                                }
                                WsParsedAction::StickerSync {
                                    version,
                                    sticker_cates,
                                } => {
                                    let (current, ids) = store.get_sticker_personalized_meta().unwrap_or_default();
                                    if version > current || (version == current && sticker_cates != ids) {
                                        let _ = store.set_sticker_personalized_meta(version, &sticker_cates);
                                        stickers_synced_events.push((version, sticker_cates));
                                    }
                                }
                                WsParsedAction::FileUploadDone { .. }
                                | WsParsedAction::PhotoUploadDone(_)
                                | WsParsedAction::VoiceUploadDone(_)
                                | WsParsedAction::Sync2TransferAfterLogin { .. }
                                | WsParsedAction::Sync2Status { .. }
                                | WsParsedAction::Sync2UploadBatch { .. }
                                | WsParsedAction::Sync2Error { .. } => {}
                            }
                        }
                    }
                    if !stickers_synced_events.is_empty() && is_matching_account_epoch(&app, ws_epoch) {
                        if let Some(st) = app.try_state::<AppState>() {
                            let mut cache = st.account.sticker_cache.lock().await;
                            if !is_matching_account_epoch(&app, ws_epoch) {
                                return;
                            }
                            cache.ensure_epoch(st.account.current_epoch());
                            cache.library_attempt = None;
                            if let Some((last_ver, last_cates)) = stickers_synced_events.last() {
                                cache.personalized = Some((
                                    std::time::Instant::now(),
                                    *last_ver,
                                    last_cates.clone(),
                                ));
                                cache.update_installed_flags(last_cates);
                            }
                        }
                        for (version, sticker_cates) in stickers_synced_events {
                            let _ = app.emit(
                                "core://stickers-synced",
                                serde_json::json!({
                                    "version": version,
                                    "sticker_cates": sticker_cates,
                                }),
                            );
                        }
                    }
                    if let Some(list) = quick_messages_updated {
                        let _ = app.emit("core://quick-messages-updated", &list);
                    }
                    if !thread_ttl_updates.is_empty() {
                        let mut ttl_delta_ops = Vec::with_capacity(thread_ttl_updates.len());
                        for (tid, ttl_ms) in thread_ttl_updates {
                            let _ = app.emit(
                                "core://thread-ttl-updated",
                                serde_json::json!({
                                    "thread_id": tid,
                                    "ttl_ms": ttl_ms,
                                }),
                            );
                            ttl_delta_ops.push(CoreDeltaOp::ThreadPatch {
                                thread_id: tid,
                                patch: ThreadDeltaPatch {
                                    ttl_ms: Some(ttl_ms),
                                    ..Default::default()
                                },
                            });
                        }
                        emit_core_delta_for_app(&app, ttl_delta_ops);
                    }
                    if self_profile_refresh_needed {
                        let expected_epoch = app
                            .try_state::<AppState>()
                            .map(|st| st.account.current_epoch());
                        let sess_bg_opt = {
                            let sess = sess_arc_for_ws.lock().await;
                            if sess.is_authenticated() {
                                Some(sess.clone_shallow())
                            } else {
                                None
                            }
                        };
                        if let Some(sess_bg) = sess_bg_opt {
                            let app_bg = app.clone();
                            let sess_arc_bg = sess_arc_for_ws.clone();
                            let paths_bg = paths.clone();
                            tokio::spawn(async move {
                                if let Ok(profile) =
                                    profile_settings::fetch_self_profile_me_v2(&sess_bg).await
                                {
                                    if let Some(exp) = expected_epoch {
                                        let cur = app_bg
                                            .try_state::<AppState>()
                                            .map(|st| st.account.current_epoch());
                                        if cur != Some(exp) {
                                            return;
                                        }
                                    }
                                    {
                                        let mut live = sess_arc_bg.lock().await;
                                        if live.is_authenticated() {
                                            let mut changed = false;
                                            if !profile.display_name.trim().is_empty()
                                                && live.profile.display_name != profile.display_name
                                            {
                                                live.profile.display_name =
                                                    profile.display_name.clone();
                                                changed = true;
                                            }
                                            if !profile.avatar.trim().is_empty()
                                                && live.profile.avatar != profile.avatar
                                            {
                                                live.profile.avatar = profile.avatar.clone();
                                                changed = true;
                                            }
                                            if changed {
                                                let _ = live.save_to_file(&paths_bg.session_file());
                                            }
                                        }
                                    }
                                    let _ = app_bg.emit("core://profile-updated", &profile);
                                }
                            });
                        }
                    }
                    if !privacy_settings_delta.is_empty() {
                        let expected_epoch = app
                            .try_state::<AppState>()
                            .map(|st| st.account.current_epoch());
                        let sess_bg_opt = {
                            let sess = sess_arc_for_ws.lock().await;
                            if sess.is_authenticated() {
                                Some(sess.clone_shallow())
                            } else {
                                None
                            }
                        };
                        if let Some(sess_bg) = sess_bg_opt {
                            let app_bg = app.clone();
                            tokio::spawn(async move {
                                let mut dto =
                                    profile_settings::get_privacy_settings(&sess_bg)
                                        .await
                                        .unwrap_or_default();
                                profile_settings::merge_privacy_settings(
                                    &mut dto,
                                    &privacy_settings_delta,
                                );
                                if let Some(exp) = expected_epoch {
                                    let cur = app_bg
                                        .try_state::<AppState>()
                                        .map(|st| st.account.current_epoch());
                                    if cur != Some(exp) {
                                        return;
                                    }
                                }
                                let _ = app_bg.emit("core://privacy-settings-updated", &dto);
                            });
                        }
                    }
                    if !reaction_updated_msgs.is_empty() {
                        for updated in reaction_updated_msgs.into_values() {
                            let _ = app.emit("core://message-updated", &updated);
                        }
                    }
                    if !react_ack_one_one.is_empty() || !react_ack_groups.is_empty() {
                        let sess_ack = sess_clone.clone_shallow();
                        tokio::spawn(async move {
                            if !react_ack_one_one.is_empty() {
                                let res = zalo_core::chat::messaging::send_react_delivered(
                                    &sess_ack,
                                    &react_ack_one_one,
                                )
                                .await;
                                if crate::diag::enabled() {
                                    crate::diag::log_line(
                                        "react-ack",
                                        &format!(
                                            "kind=1_1 count={} ok={} err={:?}",
                                            react_ack_one_one.len(),
                                            res.is_ok(),
                                            res.as_ref().err().map(|e| e.to_string())
                                        ),
                                    );
                                }
                            }
                            for (gid, ids) in react_ack_groups {
                                if !ids.is_empty() {
                                    let res =
                                        zalo_core::chat::messaging::send_react_group_delivered(
                                            &sess_ack,
                                            &gid,
                                            &ids,
                                        )
                                        .await;
                                    if crate::diag::enabled() {
                                        crate::diag::log_line(
                                            "react-ack",
                                            &format!(
                                                "kind=group gid_len={} count={} ok={} err={:?}",
                                                gid.len(),
                                                ids.len(),
                                                res.is_ok(),
                                                res.as_ref().err().map(|e| e.to_string())
                                            ),
                                        );
                                    }
                                }
                            }
                        });
                    }
                    if hidden_pin_changed {
                        let _ = app.emit(
                            "core://hidden-pin-changed",
                            hidden_pin_current.unwrap_or(false),
                        );
                    }
                    if !newly_hidden_thread_ids.is_empty() {
                        let mut active = active_thread_arc.lock().await;
                        if active.as_deref().is_some_and(|cur| {
                            newly_hidden_thread_ids.iter().any(|tid| tid == cur)
                        }) {
                            *active = None;
                        }
                        let _ = app.emit("core://threads-hidden", &newly_hidden_thread_ids);
                    }
                    if !alias_cache_updates.is_empty() {
                        let mut cache = ws_name_cache.lock().await;
                        for (uid, name) in alias_cache_updates {
                            cache.insert(uid, name);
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
                    if !auto_download_file_jobs.is_empty() || !auto_cache_jobs.is_empty() {
                        let is_slow_network =
                            zalo_core::network_health::global_network_health().is_slow();
                        if !is_slow_network {
                            let expected_epoch = ws_epoch.or_else(|| {
                                app.try_state::<AppState>()
                                    .map(|st| st.account.current_epoch())
                            });
                            let vault = media_vault_arc.read().await.clone();
                            let cfg = vault.config();
                            let mut auto_downloaded_msg_keys: std::collections::HashSet<(
                                String,
                                String,
                            )> = std::collections::HashSet::new();
                            for job in auto_download_file_jobs {
                                if !should_auto_download_incoming_file(
                                    &cfg,
                                    job.file_name.as_deref(),
                                    &job.url,
                                    job.known_size_bytes,
                                ) {
                                    continue;
                                }
                                auto_downloaded_msg_keys
                                    .insert((job.thread_id.clone(), job.msg_id.clone()));
                                let vault_bg = vault.clone();
                                let sess_bg = sess_clone.clone_shallow();
                                let store_bg = store_arc.clone();
                                let app_bg = app.clone();
                                tokio::spawn(async move {
                                    auto_download_incoming_file(
                                        app_bg,
                                        vault_bg,
                                        sess_bg,
                                        store_bg,
                                        expected_epoch,
                                        job,
                                    )
                                    .await;
                                });
                            }
                            for (url, kind, tid, mid) in auto_cache_jobs {
                                if kind == "file"
                                    && auto_downloaded_msg_keys
                                        .contains(&(tid.clone(), mid.clone()))
                                {
                                    continue;
                                }
                                if !should_auto_cache_kind(&cfg, kind) {
                                    continue;
                                }
                                let vault_bg = vault.clone();
                                let sess_bg = sess_clone.clone_shallow();
                                let store_bg = store_arc.clone();
                                let app_bg = app.clone();
                                tokio::spawn(async move {
                                    if !is_matching_account_epoch(&app_bg, expected_epoch)
                                        || zalo_core::network_health::global_network_health()
                                            .is_slow()
                                    {
                                        return;
                                    }
                                    let reader_opt = if let Some(st) = app_bg.try_state::<AppState>() {
                                        Some(st.store_reader.read().await.clone())
                                    } else {
                                        None
                                    };
                                    if let Ok(obj) = vault_bg
                                        .ensure_cached_url_routed_with_reader(
                                            &sess_bg,
                                            &store_bg,
                                            reader_opt.as_ref(),
                                            &url,
                                            kind,
                                            Some((tid.as_str(), mid.as_str())),
                                            Some(tid.as_str()),
                                            None,
                                            zalo_core::media_vault::DownloadPriority::Background,
                                            |_, _| {},
                                        )
                                        .await
                                    {
                                        if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                            return;
                                        }
                                        if obj.cloud_file_id.is_none() {
                                            if let Some(st) = app_bg.try_state::<AppState>() {
                                                st.gdrive.notify_sync();
                                            }
                                        }
                                    }
                                });
                            }
                        }
                    }
                    for v in voip_events {
                        call_mgr.feed_ws_voip(&v).await;
                    }
                    for ev in typing_events {
                        let _ = app.emit("core://typing", &ev);
                    }
                    for ev in presence_events {
                        let _ = app.emit("core://presence-updated", &ev);
                    }
                    for ev in board_updated_events {
                        let _ = app.emit("core://board-updated", &ev);
                    }
                    if resync_labels {
                        let _ = app.emit("core://labels-updated", ());
                    }
                    if !ws_unread_bumped_threads.is_empty() {
                        if let Some(st) = app.try_state::<AppState>() {
                            for tid in ws_unread_bumped_threads {
                                st.account.clear_local_mark_read(&tid);
                            }
                        }
                    }
                    for (thread_id, is_unread) in read_synced_events {
                        if is_unread {
                            if let Some(st) = app.try_state::<AppState>() {
                                st.account.clear_local_mark_read(&thread_id);
                            }
                        }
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
                        let expected_epoch = ws_epoch.or_else(|| {
                            app.try_state::<AppState>()
                                .map(|st| st.account.current_epoch())
                        });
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
                                    if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                        return;
                                    }
                                    if let Ok(poll) = threads::get_poll_detail(&sess_bg, pid).await
                                    {
                                        if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                            return;
                                        }
                                        let tid_opt =
                                            (!tid_bg.trim().is_empty()).then_some(tid_bg.as_str());
                                        let _ = update_local_poll_message_if_epoch(
                                            &app_bg,
                                            &store_bg,
                                            expected_epoch,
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
                    if resync_archived {
                        let expected_epoch = ws_epoch.or_else(|| {
                            app.try_state::<AppState>()
                                .map(|st| st.account.current_epoch())
                        });
                        let resync_started_at = std::time::Instant::now();
                        let sess_bg_opt = {
                            let sess = sess_arc_for_ws.lock().await;
                            if sess.is_authenticated() {
                                Some(sess.clone_shallow())
                            } else {
                                None
                            }
                        };
                        if let Some(sess_bg) = sess_bg_opt {
                            let app_bg = app.clone();
                            let store_bg = store_arc.clone();
                            let archive_lock_bg = app
                                .try_state::<AppState>()
                                .map(|st| st.account.archived_sync_lock.clone());
                            tokio::spawn(async move {
                                let _archive_guard = match archive_lock_bg {
                                    Some(ref lock) => Some(lock.lock().await),
                                    None => None,
                                };
                                if let Ok(sync) =
                                    threads::fetch_archived_chats_full(&sess_bg).await
                                {
                                    if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                        return;
                                    }
                                    let protected_ids = app_bg
                                        .try_state::<AppState>()
                                        .map(|st| {
                                            let ep = expected_epoch
                                                .unwrap_or_else(|| st.account.current_epoch());
                                            st.account
                                                .protected_recent_archive_ids(ep, resync_started_at)
                                        })
                                        .unwrap_or_default();
                                    let changed = {
                                        let mut store = store_bg.lock().await;
                                        if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                            return;
                                        }
                                        if sync.version > 0 {
                                            let _ = store
                                                .update_remote_archived_version_monotonic(sync.version);
                                        }
                                        store
                                            .reconcile_archived_threads_excluding(
                                                &sync.all_ids,
                                                &protected_ids,
                                            )
                                            .unwrap_or(false)
                                    };
                                    if changed && is_matching_account_epoch(&app_bg, expected_epoch)
                                    {
                                        let _ = app_bg.emit("core://threads-updated", ());
                                    }
                                }
                            });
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
                        let expected_epoch = ws_epoch.or_else(|| {
                            app.try_state::<AppState>()
                                .map(|st| st.account.current_epoch())
                        });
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
                            if is_matching_account_epoch(&app_bg, expected_epoch) {
                                let resolved =
                                    threads::hydrate_unresolved_direct_threads(&sess_bg, &all_uids)
                                        .await;
                                if !resolved.is_empty()
                                    && is_matching_account_epoch(&app_bg, expected_epoch)
                                {
                                    {
                                        let mut cache = cache_bg.lock().await;
                                        for (k, (name, _avatar)) in &resolved {
                                            if !name.trim().is_empty()
                                                && !is_raw_numeric_uid_like(name)
                                            {
                                                cache.insert(k.clone(), name.clone());
                                            }
                                        }
                                    }
                                    let (updated_msgs, thread_delta_ops) = {
                                        let mut store = store_bg.lock().await;
                                        if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                            (Vec::new(), Vec::new())
                                        } else {
                                            let mut emitted_msgs: Vec<MessageDto> = Vec::new();
                                            let mut ops: Vec<CoreDeltaOp> = Vec::new();
                                            for mut msg in pending_resolve_msgs {
                                                let found =
                                                    resolved.get(&msg.sender_id).or_else(|| {
                                                        msg.sender_id
                                                            .split('_')
                                                            .next()
                                                            .and_then(|bare| resolved.get(bare))
                                                    });
                                                if let Some((name, _)) = found {
                                                    if !name.trim().is_empty() {
                                                        msg.sender_name = name.clone();
                                                        let _ = upsert_incoming_message(
                                                            &mut store, &mut msg,
                                                        );
                                                        emitted_msgs.push(msg);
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
                                                    if let Some(op) =
                                                        apply_hydrated_direct_thread_profile_patch(
                                                            &store, uid, name, avatar,
                                                        )
                                                    {
                                                        ops.push(op);
                                                    }
                                                }
                                            }
                                            (emitted_msgs, ops)
                                        }
                                    };
                                    if is_matching_account_epoch(&app_bg, expected_epoch) {
                                        for msg in &updated_msgs {
                                            let _ = app_bg.emit("core://message-updated", msg);
                                        }
                                        if !thread_delta_ops.is_empty() {
                                            emit_core_delta_for_app(&app_bg, thread_delta_ops);
                                        }
                                    }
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
                    let mut group_ids_to_fetch: Vec<String> = Vec::new();
                    if !missing_group_thread_ids.is_empty() {
                        let mut inflight_g = in_flight_group_ids.lock().await;
                        for gid in missing_group_thread_ids {
                            if inflight_g.insert(gid.clone()) {
                                group_ids_to_fetch.push(gid);
                            }
                        }
                    }
                    if !group_ids_to_fetch.is_empty() {
                        let expected_epoch = ws_epoch.or_else(|| {
                            app.try_state::<AppState>()
                                .map(|st| st.account.current_epoch())
                        });
                        let app_bg = app.clone();
                        let sess_bg = sess_clone.clone_shallow();
                        let store_bg = store_arc.clone();
                        let inflight_group_bg = in_flight_group_ids.clone();
                        tokio::spawn(async move {
                            if is_matching_account_epoch(&app_bg, expected_epoch) {
                                let resolved = threads::hydrate_unresolved_group_threads(
                                    &sess_bg,
                                    &group_ids_to_fetch,
                                )
                                .await;
                                if !resolved.is_empty()
                                    && is_matching_account_epoch(&app_bg, expected_epoch)
                                {
                                    if let Some(st) = app_bg.try_state::<AppState>() {
                                        st.account.group_profiles.remember(
                                            expected_epoch,
                                            resolved.iter().map(|(gid, (name, avatar, _))| {
                                                (gid.clone(), name.clone(), avatar.clone())
                                            }),
                                        );
                                    }
                                    let group_delta_ops: Vec<CoreDeltaOp> = {
                                        let mut store = store_bg.lock().await;
                                        if !is_matching_account_epoch(&app_bg, expected_epoch) {
                                            Vec::new()
                                        } else {
                                            let mut ops = Vec::new();
                                            let mut member_batch: HashMap<String, Vec<String>> =
                                                HashMap::new();
                                            for gid in &group_ids_to_fetch {
                                                let clean = clean_group_id(gid);
                                                let bare = clean
                                                    .split('_')
                                                    .next()
                                                    .unwrap_or(clean)
                                                    .trim();
                                                let found = resolved
                                                    .get(gid)
                                                    .or_else(|| resolved.get(clean))
                                                    .or_else(|| resolved.get(bare));
                                                if let Some((name, avatar, member_uids)) = found {
                                                    if !member_uids.is_empty() {
                                                        member_batch.insert(
                                                            gid.clone(),
                                                            member_uids.clone(),
                                                        );
                                                    }
                                                    if let Some(op) =
                                                        apply_hydrated_group_thread_profile_upsert(
                                                            &mut store, gid, name, avatar,
                                                        )
                                                    {
                                                        ops.push(op);
                                                    }
                                                }
                                            }
                                            if !member_batch.is_empty() {
                                                let _ = store
                                                    .replace_group_member_index_batch(&member_batch);
                                            }
                                            ops
                                        }
                                    };
                                    if !group_delta_ops.is_empty()
                                        && is_matching_account_epoch(&app_bg, expected_epoch)
                                    {
                                        emit_core_delta_for_app(&app_bg, group_delta_ops);
                                    }
                                }
                            }
                            let mut inflight_g = inflight_group_bg.lock().await;
                            for gid in &group_ids_to_fetch {
                                inflight_g.remove(gid);
                            }
                        });
                    }
                }
            }
            }
            drop(rx);
            let Some(delay) = retry_delay else {
                break;
            };
            if let Some(st) = app.try_state::<AppState>() {
                let mut sender = st.account.ws_cmd_tx.lock().await;
                if is_matching_account_epoch(&app, ws_epoch) {
                    sender.take();
                    st.account.phone_sync.set_ws_connected(false);
                }
            }
            tokio::time::sleep(delay).await;
            if !is_matching_account_epoch(&app, ws_epoch)
                || !sess_arc_for_ws.lock().await.is_authenticated()
            {
                break;
            }
            saw_reconnect = true;
        }
    });

    *guard = Some(handle);
}

pub(crate) fn apply_hydrated_direct_thread_profile_patch(
    store: &MessageStore,
    uid: &str,
    name: &str,
    avatar: &str,
) -> Option<CoreDeltaOp> {
    if !store
        .upsert_thread_profile_meta(uid, name, avatar)
        .unwrap_or(false)
    {
        return None;
    }
    let updated = store.get_thread_by_id(uid).ok().flatten()?;
    Some(CoreDeltaOp::ThreadPatch {
        thread_id: uid.to_string(),
        patch: ThreadDeltaPatch {
            title: Some(updated.title),
            original_name: Some(updated.original_name),
            alias: Some(updated.alias),
            avatar: Some(updated.avatar),
            ..Default::default()
        },
    })
}

fn add_notification_thread_hint(
    obj: &mut serde_json::Map<String, serde_json::Value>,
    fallback: ThreadKind,
    thread: Option<&ThreadDto>,
) {
    let kind = match thread.map(|t| t.kind).unwrap_or(fallback) {
        ThreadKind::Group => "group",
        ThreadKind::Cloud => "cloud",
        ThreadKind::Direct => "direct",
    };
    obj.insert("thread_kind".into(), kind.into());
    let Some(thread) = thread else { return };
    // A hidden group may not be present in the sidebar yet.
    if thread.is_hidden {
        obj.insert("thread_is_hidden".into(), true.into());
        return;
    }
    if thread.is_muted {
        obj.insert("thread_is_muted".into(), true.into());
        obj.insert("thread_muted_until_ts".into(), thread.muted_until_ts.into());
    }
    let title = thread.title.trim();
    let placeholder = match thread.kind {
        ThreadKind::Group => crate::group_profiles::unresolved_title(title, &thread.id),
        _ => title.is_empty() || title == thread.id || is_raw_numeric_uid_like(title),
    };
    if !placeholder {
        obj.insert("thread_title".into(), title.into());
    }
    if !thread.avatar.trim().is_empty() {
        obj.insert("thread_avatar".into(), thread.avatar.clone().into());
    }
}

pub(crate) fn apply_hydrated_group_thread_profile_upsert(
    store: &mut MessageStore,
    group_id: &str,
    name: &str,
    avatar: &str,
) -> Option<CoreDeltaOp> {
    let meta_changed = store
        .upsert_group_thread_profile_meta(group_id, name, avatar)
        .unwrap_or(false);
    let preview_changed = store
        .refresh_group_preview_without_rewind(group_id)
        .unwrap_or(false);
    if !meta_changed && !preview_changed {
        return None;
    }
    let updated = store.get_thread_by_id(group_id).ok().flatten()?;
    Some(CoreDeltaOp::ThreadUpsert {
        thread: Box::new(updated),
    })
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

pub(crate) fn webview_window_hwnd(
    window: &tauri::WebviewWindow,
    app: &AppHandle,
) -> Option<usize> {
    #[cfg(target_os = "windows")]
    {
        window
            .hwnd()
            .ok()
            .map(|h| h.0 as usize)
            .or_else(|| main_window_hwnd(app))
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (window, app);
        None
    }
}

static GRACEFUL_SHUTDOWN_STARTED: AtomicBool = AtomicBool::new(false);

pub(crate) fn reset_graceful_shutdown_flag() {
    GRACEFUL_SHUTDOWN_STARTED.store(false, Ordering::SeqCst);
}

pub(crate) async fn graceful_shutdown_services(state: &AppState) {
    if GRACEFUL_SHUTDOWN_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(handle) = state.ws_task.lock().await.take() {
        handle.abort();
    }
    let sess_for_deactive = {
        let sess = state.session.lock().await;
        if sess.is_authenticated() {
            Some(sess.clone_shallow())
        } else {
            None
        }
    };
    if let Some(sess_snap) = sess_for_deactive {
        let _ = tokio::time::timeout(
            std::time::Duration::from_millis(1200),
            zalo_core::chat::profile_settings::deactivate_active_status(&sess_snap),
        )
        .await;
    }
    let prev_ws_cmd = state.account.ws_cmd_tx.lock().await.take();
    let _ = state
        .account
        .phone_sync
        .cancel_active(prev_ws_cmd.as_ref(), None)
        .await;
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    cancel_all_upload_flags(&state.upload_cancel_flags).await;
    state.mcp_bridge.stop().await;
    state.miniapps.stop_all_hub_realtime();
    state.local_ocr.unload_engine();
    state.tts.cancel_download();
    state.tts.shutdown_worker().await;
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;
    let _ = state.local_api.stop().await;
    state.lan_presence.shutdown().await;
    state.lan_share.shutdown().await;
    state.internet_p2p.shutdown().await;
    state.gdrive.shutdown().await;
    let vault = state.media_vault.read().await.clone();
    vault.flush_access_touches(&state.store).await;
    state.call_mgr.teardown_for_session(None, &state.session).await;
}

pub(crate) const TTL_PURGE_INTERVAL_SECS: u64 = 60;

pub(crate) async fn run_expired_messages_purge_pass(app: &AppHandle, state: &AppState) {
    let now_ms = chrono_now_ms();
    if now_ms <= 0 {
        return;
    }

    let purge_outcome = {
        let mut store = state.store.lock().await;
        match store.purge_expired_messages(now_ms) {
            Ok((thread_ids, deleted_count, orphaned_paths)) => {
                let mut refreshed_threads = Vec::with_capacity(thread_ids.len());
                if deleted_count > 0 {
                    for tid in &thread_ids {
                        if let Ok(Some(t)) = store.get_thread_by_id(tid) {
                            refreshed_threads.push(t);
                        }
                    }
                }
                Ok((thread_ids, deleted_count, orphaned_paths, refreshed_threads))
            }
            Err(err) => Err(err),
        }
    };

    match purge_outcome {
        Ok((thread_ids, deleted_count, mut orphaned_paths, refreshed_threads)) => {
            if !orphaned_paths.is_empty() {
                orphaned_paths.sort();
                orphaned_paths.dedup();
                let vault = state.media_vault.read().await.clone();
                vault.unlink_rel_paths(&orphaned_paths).await;
            }
            if deleted_count > 0 {
                let _ = app.emit(
                    "core://messages-expired",
                    serde_json::json!({
                        "thread_ids": thread_ids,
                        "deleted_count": deleted_count,
                    }),
                );
                let _ = app.emit("core://threads-updated", ());
                if refreshed_threads.is_empty() {
                    emit_core_delta_for_app(app, vec![CoreDeltaOp::ThreadsInvalidate]);
                } else {
                    let ops = refreshed_threads
                        .into_iter()
                        .map(|t| CoreDeltaOp::ThreadPatch {
                            thread_id: t.id,
                            patch: ThreadDeltaPatch {
                                last_preview: Some(t.last_preview),
                                last_ts: Some(t.last_ts),
                                ..Default::default()
                            },
                        })
                        .collect();
                    emit_core_delta_for_app(app, ops);
                }
                state.gdrive.notify_sync();
            }
        }
        Err(err) => {
            eprintln!("[teza][ttl] expired message purge failed: {err}");
        }
    }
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
    let imei_path = session_path
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("device_imei.txt");
    match Session::load_from_file_with_relay(session_path, relay_cfg.clone()) {
        Ok(sess) => {
            let _ = Session::load_or_create_device_imei(&imei_path, Some(&sess.imei));
            (sess, relay_cfg)
        }
        Err(load_err) => {
            let stable_imei = Session::load_or_create_device_imei(&imei_path, None).ok();
            let make_fresh = |cfg: RelayConfig| match stable_imei.clone() {
                Some(imei) => Session::new_with_relay_and_imei(cfg, imei),
                None => Session::new_with_relay(cfg),
            };
            match make_fresh(relay_cfg.clone()) {
                Ok(sess) => (sess, relay_cfg),
                Err(init_err) => {
                    eprintln!(
                        "[teza][startup] Failed to initialize session with saved relay config (load={load_err}; init={init_err}); falling back to default direct relay config"
                    );
                    let default_relay = RelayConfig::default();
                    let sess =
                        Session::load_from_file_with_relay(session_path, default_relay.clone())
                            .or_else(|_| make_fresh(default_relay.clone()))
                            .expect("Failed to initialize session with default relay config");
                    let _ = Session::load_or_create_device_imei(&imei_path, Some(&sess.imei));
                    (sess, default_relay)
                }
            }
        }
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

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use zalo_core::chat::FolderFilter;
    use zalo_core::socket::{
        WsEvent, CMD_CTRL_PUSH_CLEAR_REACT, CMD_CTRL_PUSH_CTRL, CMD_MAX_CONNECTION, CMD_PING,
        CMD_REACTION_PULL_GROUP, CMD_REACTION_PUSH,
    };

    fn make_temp_store(prefix: &str) -> (PathBuf, MessageStore) {
        let dir = std::env::temp_dir().join(format!(
            "teza_runtime_test_{prefix}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db_path = dir.join("history.db");
        let store = MessageStore::open(&db_path).expect("open temp store");
        (dir, store)
    }

    fn make_thread(id: &str, title: &str, kind: ThreadKind) -> ThreadDto {
        ThreadDto {
            id: id.to_string(),
            title: title.to_string(),
            original_name: String::new(),
            alias: String::new(),
            avatar: String::new(),
            kind,
            last_preview: "preview".to_string(),
            last_ts: 1_796_000_050_000,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            birthday_sdob: String::new(),
        }
    }

    fn make_msg(
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        text: &str,
        ts: i64,
    ) -> MessageDto {
        MessageDto {
            msg_id: msg_id.to_string(),
            cli_msg_id: cli_msg_id.map(str::to_string),
            thread_id: thread_id.to_string(),
            sender_id: "peer-1".to_string(),
            sender_name: "An".to_string(),
            text: text.to_string(),
            msg_type: "chat.text".to_string(),
            ts,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }
    }

    #[test]
    fn should_dispatch_ws_event_routes_zalo_pc_26_11_12_control_and_reaction_cmds() {
        let mk = |cmd: u16| WsEvent {
            cmd,
            sub_cmd: 0,
            version: 1,
            payload: json!({}),
        };
        assert!(should_dispatch_ws_event(&mk(CMD_CTRL_PUSH_CTRL)));
        assert!(should_dispatch_ws_event(&mk(CMD_REACTION_PULL_GROUP)));
        assert!(should_dispatch_ws_event(&mk(CMD_REACTION_PUSH)));
        assert!(should_dispatch_ws_event(&mk(CMD_CTRL_PUSH_CLEAR_REACT)));
        assert!(!should_dispatch_ws_event(&mk(CMD_MAX_CONNECTION)));
        assert!(!should_dispatch_ws_event(&mk(CMD_PING)));
    }

    #[test]
    fn apply_ws_recalled_action_matches_cli_msg_id_and_preserves_fallback() {
        let (dir, mut store) = make_temp_store("ws_recalled");
        store.set_keep_recalled_messages(false).unwrap();
        store
            .upsert_thread(&make_thread("t-rec", "Bình", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_message(&make_msg(
                "t-rec",
                "srv-9001",
                Some("1796000010001"),
                "Tin nhắn gốc",
                1_796_000_010_000,
            ))
            .unwrap();

        let res = apply_ws_recalled_action(
            &store,
            "t-rec",
            "1796000010001",
            Some("1796000010001"),
        );
        assert_eq!(res.canonical_tid, "t-rec");
        assert_eq!(res.canonical_mid, "srv-9001");
        assert!(res.threads_touched);
        assert!(res.gdrive_touched);
        let updated = res.updated_msg.expect("recalled row should be returned");
        assert_eq!(updated.msg_id, "srv-9001");
        assert!(updated.is_recalled);
        assert_eq!(updated.text, "[Tin nhắn đã thu hồi]");

        let missing = apply_ws_recalled_action(&store, "t-rec", "srv-unknown", Some("cli-x"));
        assert_eq!(missing.canonical_mid, "srv-unknown");
        assert!(missing.updated_msg.is_none());
        assert!(!missing.gdrive_touched);

        store.set_keep_recalled_messages(true).unwrap();
        store
            .upsert_message(&make_msg(
                "t-rec",
                "srv-9002",
                Some("1796000020001"),
                "Tin giữ lại",
                1_796_000_020_000,
            ))
            .unwrap();
        let kept_res = apply_ws_recalled_action(
            &store,
            "t-rec",
            "1796000020001",
            Some("1796000020001"),
        );
        assert!(kept_res.threads_touched);
        assert!(kept_res.gdrive_touched);
        let kept_updated = kept_res.updated_msg.expect("recalled row should be returned");
        assert!(kept_updated.is_recalled);
        assert_eq!(kept_updated.text, "Tin giữ lại");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_ws_deleted_action_handles_cli_id_for_everyone_and_bulk_cutoff() {
        let (dir, mut store) = make_temp_store("ws_deleted");
        store
            .upsert_thread(&make_thread("t-del", "Cường", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_messages_batch(&[
                make_msg("t-del", "srv-1", Some("cli-1"), "Một", 1_796_000_010_000),
                make_msg("t-del", "srv-2", Some("cli-2"), "Hai", 1_796_000_020_000),
                make_msg("t-del", "srv-3", Some("cli-3"), "Ba", 1_796_000_030_000),
                make_msg("t-del", "srv-4", Some("cli-4"), "Bốn", 1_796_000_040_000),
            ])
            .unwrap();

        let d_me = apply_ws_deleted_action(
            &store,
            "t-del",
            None,
            Some("cli-3"),
            false,
            None,
            Some("t-del"),
        );
        assert!(d_me.threads_touched);
        assert!(d_me.gdrive_touched);
        assert_eq!(
            d_me.deleted_events,
            vec![("t-del".to_string(), "srv-3".to_string())]
        );
        assert!(store.get_message("t-del", "srv-3").unwrap().is_none());

        let d_all = apply_ws_deleted_action(
            &store,
            "t-del",
            None,
            Some("cli-4"),
            true,
            None,
            Some("t-del"),
        );
        assert!(d_all.threads_touched);
        assert!(d_all.deleted_events.is_empty());
        assert_eq!(d_all.updated_msgs.len(), 1);
        assert_eq!(d_all.updated_msgs[0].msg_id, "srv-4");
        assert!(d_all.updated_msgs[0].is_recalled);
        assert_eq!(d_all.updated_msgs[0].text, "[Tin nhắn đã bị xóa]");
        let saved_m4 = store.get_message("t-del", "srv-4").unwrap().unwrap();
        assert!(saved_m4.is_recalled);
        assert_eq!(saved_m4.text, "[Tin nhắn đã bị xóa]");

        let bulk = apply_ws_deleted_action(
            &store,
            "t-del",
            None,
            None,
            false,
            Some(1_796_000_020_000),
            Some("t-del"),
        );
        assert!(bulk.threads_touched);
        assert!(bulk.gdrive_touched);
        assert_eq!(bulk.deleted_events.len(), 2);
        assert!(store.get_message("t-del", "srv-1").unwrap().is_none());
        assert!(store.get_message("t-del", "srv-2").unwrap().is_none());
        let (sync_tid, remaining) = bulk
            .active_sync_remaining
            .expect("active thread should emit synced remaining messages");
        assert_eq!(sync_tid, "t-del");
        assert_eq!(remaining.len(), 1);
        assert_eq!(remaining[0].msg_id, "srv-4");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_ws_thread_sync_action_updates_group_pin_mute_hidden_and_alias() {
        let (dir, mut store) = make_temp_store("ws_thread_sync");
        store
            .upsert_thread(&make_thread("1001", "Peer", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_thread(&make_thread("2002", "Nhóm cũ", ThreadKind::Group))
            .unwrap();

        let g_out = apply_ws_thread_sync_action(
            &store,
            "group_update",
            &["2002".to_string()],
            &json!({ "groupId": "2002", "groupName": "Nhóm mới" }),
            1_796_000_100_000,
        );
        assert!(g_out.threads_touched);
        assert_eq!(
            g_out.social_events,
            vec![SocialWsEventDto {
                kind: "group_updated".to_string(),
                thread_id: Some("2002".to_string()),
                user_id: None,
                self_removed: false,
            }]
        );
        let threads_after_group = store.list_threads(FolderFilter::All).unwrap();
        let g2 = threads_after_group.iter().find(|t| t.id == "2002").unwrap();
        assert_eq!(g2.title, "Nhóm mới");

        let now = chrono_now_ms();
        let _ = apply_ws_thread_sync_action(
            &store,
            "pinned_convers",
            &["1001".to_string()],
            &json!({ "action": 1 }),
            now,
        );
        let _ = apply_ws_thread_sync_action(
            &store,
            "mute_set",
            &["1001".to_string()],
            &json!({ "duration": 3600 }),
            now,
        );
        let _ = apply_ws_thread_sync_action(
            &store,
            "hidden_chat",
            &["1001".to_string(), "2002".to_string()],
            &json!({ "add_items": ["u1001"], "del_items": ["g2002"] }),
            now,
        );
        let alias_out = apply_ws_thread_sync_action(
            &store,
            "alias",
            &["1001".to_string()],
            &json!({ "userId": "1001", "alias": "Bạn thân" }),
            now,
        );
        assert_eq!(
            alias_out.alias_updates,
            vec![("1001".to_string(), "Bạn thân".to_string())]
        );

        let threads = store.list_threads(FolderFilter::All).unwrap();
        let t1 = threads.iter().find(|t| t.id == "1001").unwrap();
        assert!(t1.is_pinned);
        assert!(t1.is_muted);
        assert_eq!(t1.muted_until_ts, now + 3_600_000);
        assert!(t1.is_hidden);
        assert_eq!(t1.title, "Bạn thân");

        let _ = apply_ws_thread_sync_action(
            &store,
            "mute_unset",
            &["1001".to_string()],
            &json!({}),
            now + 1000,
        );
        let threads_after = store.list_threads(FolderFilter::All).unwrap();
        let t1_after = threads_after.iter().find(|t| t.id == "1001").unwrap();
        assert!(!t1_after.is_muted);
        assert_eq!(t1_after.muted_until_ts, 0);

        let arch_update = apply_ws_thread_sync_action(
            &store,
            "archived_chat",
            &["1001".to_string()],
            &json!({ "act": "update", "version": 42, "items": [{ "id": "1001", "type": 0 }] }),
            now + 2000,
        );
        assert!(arch_update.resync_archived);
        assert!(arch_update.threads_touched);
        assert_eq!(
            store.get_meta_string("remote_archived_version").unwrap().as_deref(),
            Some("42")
        );

        let mut local_archive_map = HashMap::new();
        let t_start = std::time::Instant::now();
        local_archive_map.insert(
            "1001".to_string(),
            RecentLocalArchive {
                epoch: 1,
                updated_at: t_start,
                archived: true,
            },
        );
        let mut synced_threads = vec![ThreadDto {
            id: "1001".into(),
            title: "Peer".into(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: String::new(),
            last_ts: now,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: true,
            ttl_ms: 0,
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        }];
        let protected = clamp_recently_archived_threads_in_map(
            &mut local_archive_map,
            &mut synced_threads,
            1,
            t_start,
            t_start + std::time::Duration::from_secs(2),
            RECENT_LOCAL_ARCHIVE_GUARD,
        );
        assert!(protected.contains("1001"));
        assert!(synced_threads[0].is_archived);
        assert!(!synced_threads[0].is_low_priority);

        let msg_fe = MessageDto {
            msg_id: "srv-fe-1".into(),
            cli_msg_id: Some("cli-fe-1".into()),
            thread_id: "1001".into(),
            sender_id: "1001".into(),
            sender_name: "Peer".into(),
            text: "secret".into(),
            msg_type: "chat.text".into(),
            ts: now + 3000,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: vec![],
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        };
        store.upsert_message(&msg_fe).unwrap();
        let del_fe = apply_ws_deleted_action(
            &store,
            "1001",
            Some("srv-fe-1"),
            Some("cli-fe-1"),
            true,
            None,
            Some("1001"),
        );
        assert!(del_fe.deleted_events.is_empty());
        assert_eq!(del_fe.updated_msgs.len(), 1);
        assert!(del_fe.updated_msgs[0].is_recalled);
        assert_eq!(del_fe.updated_msgs[0].msg_id, "srv-fe-1");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn upsert_ws_non_poll_batch_with_fallback_tracks_persisted_and_excludes_cleared_and_tombstoned() {
        let (dir, mut store) = make_temp_store("ws_batch_fallback");
        store
            .upsert_thread(&make_thread("t-ws", "An", ThreadKind::Direct))
            .unwrap();
        let _ = store
            .clear_and_delete_thread("t-ws", 1_796_000_055_000)
            .unwrap();
        store
            .upsert_thread(&make_thread("t-ws", "An", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_message(&make_msg(
                "t-ws",
                "tomb-1",
                None,
                "To delete",
                1_796_000_061_000,
            ))
            .unwrap();
        assert!(store.delete_message("t-ws", "tomb-1").unwrap());

        let batch = vec![
            make_msg("t-ws", "old-cleared", None, "Cleared", 1_796_000_050_000),
            make_msg("t-ws", "tomb-1", None, "Deleted", 1_796_000_061_000),
            make_msg("t-ws", "good-1", None, "Tin nhắn 1", 1_796_000_062_000),
            make_msg("t-ws", "good-2", None, "Tin nhắn 2", 1_796_000_063_000),
        ];

        let (persisted, orphans) = upsert_ws_non_poll_batch_with_fallback(&mut store, &batch);
        assert!(orphans.is_empty());
        assert_eq!(persisted.len(), 2);
        assert!(persisted.contains(&("t-ws".to_string(), "good-1".to_string())));
        assert!(persisted.contains(&("t-ws".to_string(), "good-2".to_string())));
        assert!(!persisted.contains(&("t-ws".to_string(), "old-cleared".to_string())));
        assert!(!persisted.contains(&("t-ws".to_string(), "tomb-1".to_string())));

        assert!(store.get_message("t-ws", "good-1").unwrap().is_some());
        assert!(store.get_message("t-ws", "good-2").unwrap().is_some());
        assert!(store.get_message("t-ws", "old-cleared").unwrap().is_none());
        assert!(store.get_message("t-ws", "tomb-1").unwrap().is_none());

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_ws_thread_sync_alias_and_profile_preserve_original_name() {
        let (dir, store) = make_temp_store("ws_alias_sync");
        store
            .upsert_thread(&make_thread("u-501", "Nguyễn Văn An", ThreadKind::Direct))
            .unwrap();

        let out_set = apply_ws_thread_sync_action(
            &store,
            "alias",
            &["u-501".to_string()],
            &serde_json::json!({ "act": "update", "userId": "u-501", "alias": "Anh An" }),
            1_796_000_100_000,
        );
        assert_eq!(out_set.alias_updates, vec![("u-501".to_string(), "Anh An".to_string())]);
        let row1 = store.get_thread_by_id("u-501").unwrap().unwrap();
        assert_eq!(row1.title, "Anh An");
        assert_eq!(row1.alias, "Anh An");
        assert_eq!(row1.original_name, "Nguyễn Văn An");

        let out_prof = apply_ws_thread_sync_action(
            &store,
            "profile",
            &["u-501".to_string()],
            &serde_json::json!({ "act": "update", "userId": "u-501", "displayName": "Nguyễn Quốc An" }),
            1_796_000_200_000,
        );
        assert_eq!(out_prof.alias_updates, vec![("u-501".to_string(), "Anh An".to_string())]);
        let row2 = store.get_thread_by_id("u-501").unwrap().unwrap();
        assert_eq!(row2.title, "Anh An");
        assert_eq!(row2.alias, "Anh An");
        assert_eq!(row2.original_name, "Nguyễn Quốc An");

        let out_rm = apply_ws_thread_sync_action(
            &store,
            "alias",
            &["u-501".to_string()],
            &serde_json::json!({ "act": "remove", "userId": "u-501" }),
            1_796_000_300_000,
        );
        assert_eq!(
            out_rm.alias_updates,
            vec![("u-501".to_string(), "Nguyễn Quốc An".to_string())]
        );
        let row3 = store.get_thread_by_id("u-501").unwrap().unwrap();
        assert_eq!(row3.title, "Nguyễn Quốc An");
        assert_eq!(row3.alias, "");
        assert_eq!(row3.original_name, "Nguyễn Quốc An");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn hydrated_direct_thread_profile_patch_preserves_active_alias() {
        let (dir, store) = make_temp_store("hydrate_alias_preserve");
        store
            .upsert_thread(&make_thread("u-601", "Trần Minh", ThreadKind::Direct))
            .unwrap();
        store.set_thread_alias("u-601", "Sếp Minh").unwrap();

        let op = apply_hydrated_direct_thread_profile_patch(
            &store,
            "u-601",
            "Trần Quang Minh",
            "https://s120-ava-talk.zadn.vn/minh.jpg",
        )
        .expect("should emit thread patch");

        match op {
            CoreDeltaOp::ThreadPatch { thread_id, patch } => {
                assert_eq!(thread_id, "u-601");
                assert_eq!(patch.title.as_deref(), Some("Sếp Minh"));
                assert_eq!(patch.original_name.as_deref(), Some("Trần Quang Minh"));
                assert_eq!(patch.alias.as_deref(), Some("Sếp Minh"));
                assert_eq!(
                    patch.avatar.as_deref(),
                    Some("https://s120-ava-talk.zadn.vn/minh.jpg")
                );
            }
            other => panic!("expected ThreadPatch, got {other:?}"),
        }

        store
            .upsert_thread(&make_thread("u-602", "u-602", ThreadKind::Direct))
            .unwrap();
        let op2 = apply_hydrated_direct_thread_profile_patch(
            &store,
            "u-602",
            "Lê Lan",
            "https://s120-ava-talk.zadn.vn/lan.jpg",
        )
        .expect("should emit thread patch for unaliased thread");
        match op2 {
            CoreDeltaOp::ThreadPatch { thread_id, patch } => {
                assert_eq!(thread_id, "u-602");
                assert_eq!(patch.title.as_deref(), Some("Lê Lan"));
                assert_eq!(patch.original_name.as_deref(), Some("Lê Lan"));
                assert_eq!(patch.alias.as_deref(), Some(""));
                assert_eq!(
                    patch.avatar.as_deref(),
                    Some("https://s120-ava-talk.zadn.vn/lan.jpg")
                );
            }
            other => panic!("expected ThreadPatch, got {other:?}"),
        }

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn abort_handle_if_not_current_task_skips_self_and_aborts_other_tasks() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let slot: Arc<Mutex<Option<JoinHandle<()>>>> = Arc::new(Mutex::new(None));
            let ready = Arc::new(tokio::sync::Notify::new());
            let completed = Arc::new(AtomicBool::new(false));
            let self_aborted = Arc::new(AtomicBool::new(true));

            let slot_bg = slot.clone();
            let ready_bg = ready.clone();
            let completed_bg = completed.clone();
            let self_aborted_bg = self_aborted.clone();
            let handle = tokio::spawn(async move {
                ready_bg.notified().await;
                let own = slot_bg.lock().await.take().expect("handle stored");
                let did_abort = abort_handle_if_not_current_task(&own);
                self_aborted_bg.store(did_abort, Ordering::SeqCst);
                tokio::task::yield_now().await;
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
                completed_bg.store(true, Ordering::SeqCst);
            });
            *slot.lock().await = Some(handle);
            ready.notify_one();

            let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
            while !completed.load(Ordering::SeqCst) {
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "self-task was unexpectedly cancelled before finishing teardown"
                );
                tokio::time::sleep(std::time::Duration::from_millis(5)).await;
            }
            assert!(
                !self_aborted.load(Ordering::SeqCst),
                "abort_handle_if_not_current_task must return false for the current task"
            );

            let other = tokio::spawn(async {
                tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            });
            assert!(
                abort_handle_if_not_current_task(&other),
                "abort_handle_if_not_current_task must abort a different task"
            );
            let join_err = other.await.expect_err("other task should be cancelled");
            assert!(join_err.is_cancelled());
        });
    }

    #[test]
    fn apply_ws_deleted_action_bulk_cutoff_returns_orphaned_media_paths() {
        use zalo_core::store::{
            MediaObjectRecord, MessageMediaRecord, MEDIA_CDN_STATUS_OK, MEDIA_LOCAL_STATE_LOCAL,
        };

        let (dir, mut store) = make_temp_store("ws_deleted_bulk_orphans");
        store
            .upsert_thread(&make_thread("t-clear", "Dũng", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_messages_batch(&[
                make_msg("t-clear", "m-old-orphan", None, "Ảnh cũ", 1_796_000_010_000),
                make_msg("t-clear", "m-old-shared", None, "Ảnh dùng chung cũ", 1_796_000_020_000),
                make_msg("t-clear", "m-new-keep", None, "Ảnh dùng chung mới", 1_796_000_050_000),
            ])
            .unwrap();

        let mk_obj = |sha: &str, rel: &str| MediaObjectRecord {
            sha256: sha.to_string(),
            kind: "image".to_string(),
            mime: "image/jpeg".to_string(),
            size_bytes: 1024,
            thumb_sha256: None,
            width: Some(100),
            height: Some(100),
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some(rel.to_string()),
            is_encrypted: true,
            pin_count: 0,
            created_ts: 1_796_000_010_000,
            last_accessed_ts: 1_796_000_010_000,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: None,
        };
        let sha_orphan = "1".repeat(64);
        let sha_shared = "2".repeat(64);
        let rel_orphan = "objects/11/11/orphan_blob.enc";
        let rel_shared = "objects/22/22/shared_blob.enc";
        store
            .upsert_media_object(&mk_obj(&sha_orphan, rel_orphan))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(&sha_shared, rel_shared))
            .unwrap();

        let mk_link = |mid: &str, sha: &str| MessageMediaRecord {
            thread_id: "t-clear".to_string(),
            msg_id: mid.to_string(),
            variant: "primary".to_string(),
            url_hash: format!("url_{mid}"),
            sha256: Some(sha.to_string()),
            original_name: Some("pic.jpg".to_string()),
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_OK,
            updated_ts: 1_796_000_010_000,
        };
        store
            .link_message_media(&mk_link("m-old-orphan", &sha_orphan))
            .unwrap();
        store
            .link_message_media(&mk_link("m-old-shared", &sha_shared))
            .unwrap();
        store
            .link_message_media(&mk_link("m-new-keep", &sha_shared))
            .unwrap();

        let bulk = apply_ws_deleted_action(
            &store,
            "t-clear",
            None,
            None,
            false,
            Some(1_796_000_020_000),
            Some("t-clear"),
        );
        assert!(bulk.threads_touched);
        assert!(bulk.gdrive_touched);
        assert!(
            bulk.orphans.iter().any(|p| p == rel_orphan),
            "expected orphaned blob path {rel_orphan} to be returned for MediaVault unlink, got {:?}",
            bulk.orphans
        );
        assert!(
            !bulk.orphans.iter().any(|p| p == rel_shared),
            "shared blob path {rel_shared} still referenced by m-new-keep must NOT be unlinked"
        );
        assert!(store.get_message("t-clear", "m-old-orphan").unwrap().is_none());
        assert!(store.get_message("t-clear", "m-old-shared").unwrap().is_none());
        assert!(store.get_message("t-clear", "m-new-keep").unwrap().is_some());

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sticker_runtime_cache_enforces_limits_and_trims_for_low_memory() {
        let mut cache = StickerRuntimeCache::default();
        let now = std::time::Instant::now();
        for i in 0..(MAX_STICKER_PACK_CACHE_ENTRIES + 10) {
            cache
                .pack_stickers
                .insert(i as i64, (now, Vec::new()));
        }
        for i in 0..(MAX_STICKER_DETAIL_CACHE_ENTRIES + 40) {
            cache.sticker_details.insert(
                i as i64,
                StickerItem {
                    id: i as u64,
                    cate_id: 1,
                    ..Default::default()
                },
            );
        }
        cache.enforce_limits();
        assert_eq!(cache.pack_stickers.len(), MAX_STICKER_PACK_CACHE_ENTRIES);
        assert_eq!(cache.sticker_details.len(), MAX_STICKER_DETAIL_CACHE_ENTRIES);

        cache.trim_for_low_memory();
        assert!(cache.pack_stickers.is_empty());
        assert!(cache.sticker_details.is_empty());
        assert!(cache.category_by_id.is_empty());
        assert!(cache.categories.is_none());
    }

    #[test]
    fn clamp_recently_marked_read_threads_blocks_stale_sync_resurrection_and_allows_newer_msgs() {
        let base = std::time::Instant::now();
        let sync_started = base;
        let marked_at = base + std::time::Duration::from_millis(200);
        let now = base + std::time::Duration::from_secs(2);
        let guard = std::time::Duration::from_secs(15);

        let mut map = HashMap::new();
        map.insert(
            "t-read".to_string(),
            RecentLocalMarkRead {
                epoch: 7,
                marked_at,
                read_up_to_ts: 1_700_000_020_000,
            },
        );
        map.insert(
            "t-newer".to_string(),
            RecentLocalMarkRead {
                epoch: 7,
                marked_at,
                read_up_to_ts: 1_700_000_020_000,
            },
        );
        map.insert(
            "t-other-epoch".to_string(),
            RecentLocalMarkRead {
                epoch: 6,
                marked_at,
                read_up_to_ts: 1_700_000_020_000,
            },
        );

        let mk = |id: &str, last_ts: i64, unread: u32| zalo_core::chat::ThreadDto {
            id: id.into(),
            title: id.into(),
            original_name: String::new(),
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "Hi".into(),
            last_ts,
            unread_count: unread,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 1_700_000_010_000,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            birthday_sdob: String::new(),
        };

        let mut threads = vec![
            mk("t-read", 1_700_000_020_000, 3),
            mk("t-newer", 1_700_000_025_000, 1),
            mk("t-other-epoch", 1_700_000_020_000, 2),
        ];

        clamp_recently_marked_read_threads_in_map(
            &mut map,
            &mut threads,
            7,
            sync_started,
            now,
            guard,
        );

        assert_eq!(threads[0].unread_count, 0);
        assert_eq!(threads[0].last_read_in_ts, 1_700_000_020_000);
        assert_eq!(threads[1].unread_count, 1);
        assert!(!map.contains_key("t-newer"));
        assert_eq!(threads[2].unread_count, 2);
        assert!(!map.contains_key("t-other-epoch"));
    }

    #[test]
    fn ws_message_fallback_title_never_uses_sender_for_groups_or_mismatched_sender() {
        let mut group_msg = make_msg(
            "5395913642515349161",
            "gm-1",
            None,
            "Chào cả nhóm",
            1_798_000_010_000,
        );
        group_msg.sender_id = "111222333".into();
        group_msg.sender_name = "Nguyễn Văn A".into();
        group_msg.is_outgoing = false;

        assert_eq!(
            ws_message_fallback_title_for_kind(&group_msg, ThreadKind::Group),
            None
        );
        assert_eq!(
            ws_message_fallback_title_for_kind(&group_msg, ThreadKind::Cloud),
            None
        );
        // Defense-in-depth: even if kind were misclassified as Direct, sender_id != thread_id
        // must refuse to stamp sender_name onto the thread title.
        assert_eq!(
            ws_message_fallback_title_for_kind(&group_msg, ThreadKind::Direct),
            None
        );

        let mut direct_msg = make_msg("111222333", "dm-1", None, "Xin chào", 1_798_000_011_000);
        direct_msg.sender_id = "111222333_0".into();
        direct_msg.sender_name = "Nguyễn Văn A".into();
        direct_msg.is_outgoing = false;
        assert_eq!(
            ws_message_fallback_title_for_kind(&direct_msg, ThreadKind::Direct),
            Some("Nguyễn Văn A")
        );
    }

    #[test]
    fn apply_hydrated_group_thread_profile_upsert_heals_corrupted_direct_row_and_preview() {
        let (dir, mut store) = make_temp_store("ws_hydrate_group_heal");
        let gid = "5395913642515349161";
        store
            .upsert_thread(&make_thread(gid, "Nguyễn Văn A", ThreadKind::Direct))
            .unwrap();
        let mut msg = make_msg(gid, "gm-100", None, "Chào cả nhóm", 1_798_000_020_000);
        msg.sender_id = "111222333".into();
        msg.sender_name = "Nguyễn Văn A".into();
        msg.is_outgoing = false;
        store.upsert_message(&msg).unwrap();

        let op = apply_hydrated_group_thread_profile_upsert(
            &mut store,
            gid,
            "Nhóm Kỹ Thuật",
            "https://example.com/tech.jpg",
        )
        .expect("should emit ThreadUpsert for healed group");
        match op {
            CoreDeltaOp::ThreadUpsert { thread } => {
                assert_eq!(thread.id, gid);
                assert_eq!(thread.kind, ThreadKind::Group);
                assert_eq!(thread.title, "Nhóm Kỹ Thuật");
                assert_eq!(thread.avatar, "https://example.com/tech.jpg");
                assert_eq!(thread.last_preview, "Nguyễn Văn A: Chào cả nhóm");

                let mut profile = *thread;
                let mut hint = serde_json::Map::new();
                profile.is_muted = true;
                profile.muted_until_ts = 1_900_000_000_000;
                add_notification_thread_hint(&mut hint, ThreadKind::Direct, Some(&profile));
                assert_eq!(hint["thread_kind"], "group");
                assert_eq!(hint["thread_title"], "Nhóm Kỹ Thuật");
                assert_eq!(hint["thread_is_muted"], true);
                assert_eq!(hint["thread_muted_until_ts"], profile.muted_until_ts);
                hint.clear();
                profile.is_hidden = true;
                add_notification_thread_hint(&mut hint, ThreadKind::Direct, Some(&profile));
                assert_eq!(hint["thread_is_hidden"], true);
                assert!(!hint.contains_key("thread_title"));
                assert!(!hint.contains_key("thread_avatar"));
            }
            other => panic!("expected ThreadUpsert, got {other:?}"),
        }

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn apply_hydrated_group_thread_profile_upsert_does_not_rewind_newer_preview_or_unread() {
        let (dir, mut store) = make_temp_store("ws_hydrate_group_no_rewind");
        let gid = "5395913642515349161";
        let mut th = make_thread(gid, "Nguyễn Văn A", ThreadKind::Direct);
        th.last_ts = 1_798_000_200_000;
        th.last_preview = "Tin mới chưa tải về".into();
        th.unread_count = 3;
        store.upsert_thread(&th).unwrap();

        let mut old_msg = make_msg(gid, "gm-old", None, "Tin cũ hơn", 1_798_000_100_000);
        old_msg.sender_id = "111222333".into();
        old_msg.sender_name = "Nguyễn Văn A".into();
        old_msg.is_outgoing = false;
        store.upsert_message(&old_msg).unwrap();

        let op = apply_hydrated_group_thread_profile_upsert(
            &mut store,
            gid,
            "Nhóm Kỹ Thuật",
            "https://example.com/tech.jpg",
        )
        .expect("should emit ThreadUpsert for healed group");
        match op {
            CoreDeltaOp::ThreadUpsert { thread } => {
                assert_eq!(thread.kind, ThreadKind::Group);
                assert_eq!(thread.title, "Nhóm Kỹ Thuật");
                assert_eq!(thread.last_ts, 1_798_000_200_000);
                assert_eq!(thread.last_preview, "Tin mới chưa tải về");
                assert_eq!(thread.unread_count, 3);
            }
            other => panic!("expected ThreadUpsert, got {other:?}"),
        }

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ws_expired_guard_preserves_valid_session_and_only_clears_verified_expired() {
        use std::time::Duration;
        use zalo_core::session::SessionStatus;

        assert_eq!(
            decide_ws_expired_action(&SessionStatus::Expired { code: 102 }, 0),
            WsExpiredAction::ClearSession
        );
        assert_eq!(
            decide_ws_expired_action(&SessionStatus::Valid, 0),
            WsExpiredAction::RetryAfter(Duration::from_secs(4))
        );
        assert_eq!(
            decide_ws_expired_action(&SessionStatus::Valid, 1),
            WsExpiredAction::RetryAfter(Duration::from_secs(10))
        );
        for attempts in [2, 3, u32::MAX] {
            for status in [SessionStatus::Valid, SessionStatus::Unreachable] {
                assert_eq!(
                    decide_ws_expired_action(&status, attempts),
                    WsExpiredAction::RetryAfter(Duration::from_secs(60))
                );
            }
            assert_eq!(
                decide_ws_expired_action(&SessionStatus::Expired { code: 102 }, attempts),
                WsExpiredAction::ClearSession
            );
        }
        assert_eq!(
            decide_ws_expired_action(&SessionStatus::Unreachable, 0),
            WsExpiredAction::RetryAfter(Duration::from_secs(4))
        );
    }
}
