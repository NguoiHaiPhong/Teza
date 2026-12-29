use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use futures_util::stream::{self, StreamExt};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::{broadcast, mpsc, Mutex, Notify, Semaphore};
use tokio::task::JoinHandle;

use zalo_core::chat::parser::normalize_ts_ms;
use zalo_core::chat::{FolderFilter, ThreadDto, ThreadKind};
use zalo_core::session::{MediaDownloadError, Session};
use zalo_core::socket::WsCommandSender;
use zalo_core::store::{
    RecentPhotoCacheCandidate, MSG_INDEX_FILE, MSG_INDEX_VIDEO, MSG_INDEX_VOICE,
};
use zalo_core::sync2::{
    build_sync2_dispose_frame, build_sync2_request_frame, build_sync2_wakeup_frame,
    decode_sync2_batch_payloads, decode_sync2_conversation_chunk, decode_sync2_message_chunk,
    download_sync2_batch_bytes, fetch_global_uids_from_noise, fetch_group_global_id_map,
    fetch_noise_uids_from_global, generate_sync_id, sync2_conv_type_to_thread_kind,
    sync2_message_to_dto, Sync2Conversation, Sync2KeyPair, Sync2MobileStatus, Sync2PartitionQuery,
    Sync2Session, DEFAULT_SYNC2_BATCH_SIZE, SYNC2_BATCH_TYPE_METADATA_EMBEDDED,
    SYNC2_REASON_ERROR, SYNC2_REASON_SYNC_SUCCESS, SYNC2_REASON_USER_CANCEL,
};
use zalo_core::sync2_media::{
    detect_local_zalo_media_dirs, relink_local_media_into_vault_cancellable,
    DetectedZaloMediaDirDto, LocalMediaRelinkProgressDto,
};

use crate::adb_sync::{
    adb_scope_min_ts_ms, inspect_adb_environment, install_adb_platform_tools, run_adb_pull_jobs,
    scan_remote_android_index, AdbEnvStatusDto, AdbMatchPlanBuilder, AdbMediaSyncOptionsDto,
    AdbMediaSyncProgressDto, AdbScanOptionsDto, AdbScanSummaryDto, AndroidRemoteIndex,
};
use crate::delta::{emit_core_delta, CoreDeltaOp};
use crate::file_dialog;
use crate::runtime::{chrono_now_ms, main_window_hwnd, AppState};

const TEMP_KEY_TTL_MS: i64 = 10 * 60 * 1000;
const SYNC2_MESSAGE_PARTITIONS_PER_SESSION: usize = 30;
const SYNC2_FIRST_PRIORITY_PARTITIONS: usize = 10;
const SYNC2_SQLITE_CHUNK_SIZE: usize = 2000;
const SYNC2_MAX_CONCURRENT_DOWNLOADS: usize = 4;
const SYNC2_IMPORT_CHANNEL_CAPACITY: usize = 8;
const SYNC2_CONFIRM_TIMEOUT_SECS: u64 = 600;
const SYNC2_CONFIRM_WAKEUP_SCHEDULE_SECS: &[u64] = &[20, 60, 120];
const SYNC2_IDLE_WAKEUP_SECS: u64 = 30;
const SYNC2_TRANSFER_IDLE_TIMEOUT_SECS: u64 = 120;
const SYNC2_INTER_SESSION_PACE_MS: u64 = 250;
const SYNC2_CMD590_RETRY_DELAYS_MS: &[u64] = &[2_500, 5_000, 9_000];
const SYNC2_SESSION_RETRY_DELAYS_MS: &[u64] = &[3_000, 6_000, 10_000];
const SYNC2_WS_RECONNECT_WAIT_SECS: u64 = 25;
const SYNC2_CHECKPOINT_META_KEY: &str = "sync2_resume_checkpoint_v1";
const SYNC2_CHECKPOINT_TTL_MS: i64 = 24 * 60 * 60 * 1000;
const SYNC2_CHECKPOINT_VERSION: u8 = 1;

static SYNC2_REQ_SEQ: AtomicU64 = AtomicU64::new(100_000);

fn next_sync2_req_id() -> String {
    format!("req_{}", SYNC2_REQ_SEQ.fetch_add(1, Ordering::Relaxed))
}

fn short_sync_id(sync_id: &str) -> &str {
    let mut end = sync_id.len().min(8);
    while end > 0 && !sync_id.is_char_boundary(end) {
        end -= 1;
    }
    &sync_id[..end]
}

#[derive(Debug, Clone)]
pub(crate) enum Sync2WsEvent {
    Status {
        sync_id: String,
        status: i64,
        from_device: i64,
    },
    UploadBatch {
        sync_id: String,
        idx: i64,
        is_last: bool,
        err: i64,
        error_code: i64,
        msg_url: String,
        batch_type: i64,
    },
    Error {
        sync_id: String,
        idx: i64,
        error_code: i64,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoneSyncStatusDto {
    pub active: bool,
    pub phase: String,
    pub conversations_total: usize,
    pub conversations_done: usize,
    pub messages_imported: usize,
    pub messages_skipped: usize,
    pub batches_done: usize,
    pub error_message: Option<String>,
    pub has_temp_key: bool,
    pub last_sync_ts: Option<i64>,
    #[serde(default)]
    pub started_at_ms: Option<i64>,
    #[serde(default)]
    pub elapsed_ms: Option<u64>,
    #[serde(default)]
    pub resume_available_done: usize,
    #[serde(default)]
    pub resume_available_total: usize,
    #[serde(default)]
    pub resume_saved_ts: Option<i64>,
}

impl Default for PhoneSyncStatusDto {
    fn default() -> Self {
        Self {
            active: false,
            phase: "idle".to_string(),
            conversations_total: 0,
            conversations_done: 0,
            messages_imported: 0,
            messages_skipped: 0,
            batches_done: 0,
            error_message: None,
            has_temp_key: false,
            last_sync_ts: None,
            started_at_ms: None,
            elapsed_ms: None,
            resume_available_done: 0,
            resume_available_total: 0,
            resume_saved_ts: None,
        }
    }
}

#[derive(Debug, Default, Clone, Deserialize)]
pub struct PhoneSyncStartOptionsDto {
    pub max_conversations: Option<usize>,
    pub max_messages_per_conv: Option<usize>,
    #[serde(default)]
    pub resume: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
struct Sync2ResumeCheckpoint {
    version: u8,
    saved_at_ms: i64,
    max_conversations: Option<usize>,
    max_messages_per_conv: Option<usize>,
    total_conversations: usize,
    completed_partitions: Vec<String>,
    messages_imported: usize,
    messages_skipped: usize,
    batches_done: usize,
}

fn parse_valid_checkpoint(raw: Option<&str>, now_ms: i64) -> Option<Sync2ResumeCheckpoint> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let cp: Sync2ResumeCheckpoint = serde_json::from_str(trimmed).ok()?;
    if cp.version != SYNC2_CHECKPOINT_VERSION {
        return None;
    }
    if cp.saved_at_ms <= 0 || now_ms.saturating_sub(cp.saved_at_ms) > SYNC2_CHECKPOINT_TTL_MS {
        return None;
    }
    if cp.completed_partitions.is_empty() || cp.completed_partitions.len() >= cp.total_conversations {
        return None;
    }
    Some(cp)
}

fn filter_remaining_partitions(
    all_partitions: &[(String, String)],
    completed: &HashSet<String>,
) -> (Vec<(String, String)>, usize) {
    let mut remaining = Vec::with_capacity(all_partitions.len());
    let mut already_done = 0usize;
    for item in all_partitions {
        if completed.contains(&item.0) {
            already_done += 1;
        } else {
            remaining.push(item.clone());
        }
    }
    (remaining, already_done)
}

struct ReconciledResumePartitions {
    pending: Vec<(String, String)>,
    already_done: usize,
    completed_set: HashSet<String>,
    completed_vec: Vec<String>,
}

fn reconcile_resume_partitions(
    partition_items: &[(String, String)],
    checkpoint_completed: &[String],
) -> ReconciledResumePartitions {
    let partition_keys: HashSet<&str> = partition_items
        .iter()
        .map(|(part, _)| part.as_str())
        .collect();
    let mut completed_set: HashSet<String> = HashSet::new();
    let mut completed_vec: Vec<String> = Vec::new();
    for p in checkpoint_completed {
        if partition_keys.contains(p.as_str()) && completed_set.insert(p.clone()) {
            completed_vec.push(p.clone());
        }
    }
    let (pending, already_done) = filter_remaining_partitions(partition_items, &completed_set);
    ReconciledResumePartitions {
        pending,
        already_done,
        completed_set,
        completed_vec,
    }
}

async fn load_valid_checkpoint_from_store(
    state: &AppState,
    now_ms: i64,
) -> Option<Sync2ResumeCheckpoint> {
    let raw = {
        let store = state.store.lock().await;
        store
            .get_meta_string(SYNC2_CHECKPOINT_META_KEY)
            .ok()
            .flatten()
    };
    parse_valid_checkpoint(raw.as_deref(), now_ms)
}

async fn clear_checkpoint_in_store(state: &AppState) {
    let store = state.store.lock().await;
    let _ = store.set_meta_string(SYNC2_CHECKPOINT_META_KEY, "");
}

fn apply_checkpoint_fields(st: &mut PhoneSyncStatusDto, cp: Option<&Sync2ResumeCheckpoint>) {
    if !st.active {
        if let Some(c) = cp {
            st.resume_available_done = c.completed_partitions.len();
            st.resume_available_total = c.total_conversations;
            st.resume_saved_ts = Some(c.saved_at_ms);
            return;
        }
    }
    st.resume_available_done = 0;
    st.resume_available_total = 0;
    st.resume_saved_ts = None;
}

fn is_retryable_sync2_error(err: &str) -> bool {
    let trimmed = err.trim();
    if trimmed.is_empty() || trimmed == "CANCELLED" || trimmed == "IMPORT_WORKER_STOPPED" {
        return false;
    }
    let lower = trimmed.to_lowercase();
    for terminal in [
        "từ chối đồng bộ",
        "bị hủy trên điện thoại",
        "bận đồng bộ",
        "không đủ dung lượng",
        "đã đăng xuất",
        "mã 211",
        "chưa hỗ trợ đồng bộ",
        "quá thời gian chờ bạn nhấn",
        "điện thoại chưa phản hồi",
        "giải mã gói đồng bộ",
        "lỗi luồng giải mã",
        "lỗi lưu lịch sử vào sqlite",
        "lỗi tác vụ giải mã",
    ] {
        if lower.contains(terminal) {
            return false;
        }
    }
    [
        "kết nối websocket bị ngắt",
        "quá thời gian chờ phản hồi websocket",
        "lỗi gửi khung websocket",
        "kết nối websocket zalo chưa sẵn sàng",
        "không gửi được yêu cầu đồng bộ tới zalo",
        "kênh sự kiện websocket đã đóng",
        "tải gói đồng bộ",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

fn is_sync2_still_valid(app: &AppHandle, cancel_token: &AtomicBool, expected_epoch: u64) -> bool {
    if cancel_token.load(Ordering::Acquire) {
        return false;
    }
    app.try_state::<AppState>()
        .is_some_and(|st| st.account.current_epoch() == expected_epoch)
}

async fn cancellable_sleep_sync2(
    app: &AppHandle,
    cancel_token: &AtomicBool,
    expected_epoch: u64,
    dur: Duration,
) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + dur;
    loop {
        if !is_sync2_still_valid(app, cancel_token, expected_epoch) {
            return Err("CANCELLED".to_string());
        }
        let now = tokio::time::Instant::now();
        if now >= deadline {
            return Ok(());
        }
        let step = (deadline - now).min(Duration::from_millis(200));
        tokio::time::sleep(step).await;
    }
}

async fn wait_for_ws_reconnect_with_backoff(
    app: &AppHandle,
    rt: &PhoneSyncRuntime,
    cancel_token: &AtomicBool,
    expected_epoch: u64,
    backoff: Duration,
) -> Result<(), String> {
    update_and_emit_status(app, rt, |st| {
        st.phase = "reconnecting".to_string();
    })
    .await;
    cancellable_sleep_sync2(app, cancel_token, expected_epoch, backoff).await?;

    let wait_deadline =
        tokio::time::Instant::now() + Duration::from_secs(SYNC2_WS_RECONNECT_WAIT_SECS);
    while !rt.is_ws_connected() {
        if !is_sync2_still_valid(app, cancel_token, expected_epoch) {
            return Err("CANCELLED".to_string());
        }
        let now = tokio::time::Instant::now();
        if now >= wait_deadline {
            break;
        }
        let notified = rt.ws_connected_notify.notified();
        if rt.is_ws_connected() {
            break;
        }
        let step = (wait_deadline - now).min(Duration::from_millis(300));
        let _ = tokio::time::timeout(step, notified).await;
    }
    if !is_sync2_still_valid(app, cancel_token, expected_epoch) {
        return Err("CANCELLED".to_string());
    }
    Ok(())
}

struct StartingGuard(Arc<AtomicBool>);

impl Drop for StartingGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

struct AbortOnDropHandle<T>(JoinHandle<T>);

impl<T> AbortOnDropHandle<T> {
    fn new(handle: JoinHandle<T>) -> Self {
        Self(handle)
    }

    async fn join(mut self) -> Result<T, tokio::task::JoinError> {
        (&mut self.0).await
    }
}

impl<T> Drop for AbortOnDropHandle<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

const RECENT_PHOTO_CATCHUP_WINDOW_MS: i64 = 30 * 24 * 60 * 60 * 1000;
const RECENT_PHOTO_CATCHUP_MAX_ITEMS: usize = 10_000;
const RECENT_PHOTO_CATCHUP_CONCURRENCY: usize = 4;
const RECENT_PHOTO_STARTUP_DELAY_SECS: u64 = 12;
const CATCHUP_FILE_MAX_BYTES: u64 = 25 * 1024 * 1024;
const CATCHUP_VIDEO_MAX_BYTES: u64 = 50 * 1024 * 1024;
const CATCHUP_VIDEO_THUMB_MAX_BYTES: u64 = 10 * 1024 * 1024;

fn catchup_kind_and_limit(cand: &RecentPhotoCacheCandidate) -> (&'static str, Option<u64>) {
    if (cand.index_mask & MSG_INDEX_VIDEO) != 0 {
        ("video", Some(CATCHUP_VIDEO_MAX_BYTES))
    } else if (cand.index_mask & MSG_INDEX_FILE) != 0 {
        ("file", Some(CATCHUP_FILE_MAX_BYTES))
    } else if (cand.index_mask & MSG_INDEX_VOICE) != 0 {
        ("voice", Some(CATCHUP_FILE_MAX_BYTES))
    } else {
        ("image", None)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RecentMediaCacheStatusDto {
    pub active: bool,
    pub phase: String,
    pub total: usize,
    pub processed: usize,
    pub cached: usize,
    pub expired: usize,
    pub failed: usize,
    #[serde(default)]
    pub skipped_too_large: usize,
    pub paused_quota: bool,
    pub error_message: Option<String>,
}

impl Default for RecentMediaCacheStatusDto {
    fn default() -> Self {
        Self {
            active: false,
            phase: "idle".to_string(),
            total: 0,
            processed: 0,
            cached: 0,
            expired: 0,
            failed: 0,
            skipped_too_large: 0,
            paused_quota: false,
            error_message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct PhotoSyncCoverageDto {
    pub total_photos: u64,
    pub cached_local_photos: u64,
    pub recent_uncached_photos: u64,
    pub older_uncached_photos: u64,
    pub cloud_backed_photos: u64,
    pub vault_used_bytes: u64,
    pub vault_quota_mb: u64,
    pub quota_near_limit: bool,
    pub gdrive_connected: bool,
    #[serde(default)]
    pub total_media: u64,
    #[serde(default)]
    pub cached_local_media: u64,
    #[serde(default)]
    pub cached_local_files: u64,
    #[serde(default)]
    pub cached_local_videos: u64,
    #[serde(default)]
    pub cached_local_voices: u64,
    #[serde(default)]
    pub recent_uncached_media: u64,
    #[serde(default)]
    pub recent_uncached_files: u64,
    #[serde(default)]
    pub recent_uncached_videos: u64,
    #[serde(default)]
    pub recent_uncached_voices: u64,
    #[serde(default)]
    pub cloud_alive_uncached_media: u64,
    #[serde(default)]
    pub older_expired_uncached_media: u64,
    #[serde(default)]
    pub cloud_backed_media: u64,
    #[serde(default)]
    pub protected_history_bytes: u64,
    #[serde(default)]
    pub evictable_cache_bytes: u64,
}

pub struct PhoneSyncRuntime {
    status: Mutex<PhoneSyncStatusDto>,
    task: Mutex<Option<JoinHandle<()>>>,
    starting: Arc<AtomicBool>,
    active_cancel: Mutex<Option<Arc<AtomicBool>>>,
    active_sync_id: Mutex<Option<String>>,
    ws_events: broadcast::Sender<Sync2WsEvent>,
    ws_connected: Arc<AtomicBool>,
    ws_connected_notify: Arc<Notify>,
    temp_key: Mutex<Option<(String, i64)>>,
    relink_running: Arc<AtomicBool>,
    relink_cancel: tokio::sync::watch::Sender<u64>,
    relink_active_cancel: std::sync::Mutex<Option<Arc<AtomicBool>>>,
    recent_cache_status: Mutex<RecentMediaCacheStatusDto>,
    recent_cache_task: Mutex<Option<JoinHandle<()>>>,
    recent_cache_starting: Arc<AtomicBool>,
    recent_cache_cancel: Mutex<Option<Arc<AtomicBool>>>,
    recent_cache_auto_epoch: AtomicU64,
    adb_sync_status: std::sync::Mutex<AdbMediaSyncProgressDto>,
    adb_sync_task: Mutex<Option<JoinHandle<()>>>,
    adb_sync_starting: Arc<AtomicBool>,
    adb_sync_cancel: Mutex<Option<Arc<AtomicBool>>>,
    adb_index_cache: Mutex<Option<(u64, Arc<AndroidRemoteIndex>)>>,
}

impl Default for PhoneSyncRuntime {
    fn default() -> Self {
        Self::new()
    }
}

impl PhoneSyncRuntime {
    pub fn new() -> Self {
        let (tx, _rx) = broadcast::channel(512);
        let (relink_cancel, _) = tokio::sync::watch::channel(0u64);
        Self {
            status: Mutex::new(PhoneSyncStatusDto::default()),
            task: Mutex::new(None),
            starting: Arc::new(AtomicBool::new(false)),
            active_cancel: Mutex::new(None),
            active_sync_id: Mutex::new(None),
            ws_events: tx,
            ws_connected: Arc::new(AtomicBool::new(false)),
            ws_connected_notify: Arc::new(Notify::new()),
            temp_key: Mutex::new(None),
            relink_running: Arc::new(AtomicBool::new(false)),
            relink_cancel,
            relink_active_cancel: std::sync::Mutex::new(None),
            recent_cache_status: Mutex::new(RecentMediaCacheStatusDto::default()),
            recent_cache_task: Mutex::new(None),
            recent_cache_starting: Arc::new(AtomicBool::new(false)),
            recent_cache_cancel: Mutex::new(None),
            recent_cache_auto_epoch: AtomicU64::new(0),
            adb_sync_status: std::sync::Mutex::new(AdbMediaSyncProgressDto::default()),
            adb_sync_task: Mutex::new(None),
            adb_sync_starting: Arc::new(AtomicBool::new(false)),
            adb_sync_cancel: Mutex::new(None),
            adb_index_cache: Mutex::new(None),
        }
    }

    fn try_begin_start(&self) -> Option<StartingGuard> {
        self.starting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| StartingGuard(self.starting.clone()))
    }

    fn try_begin_recent_cache_start(&self) -> Option<StartingGuard> {
        self.recent_cache_starting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| StartingGuard(self.recent_cache_starting.clone()))
    }

    fn try_begin_adb_sync_start(&self) -> Option<StartingGuard> {
        self.adb_sync_starting
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .ok()
            .map(|_| StartingGuard(self.adb_sync_starting.clone()))
    }

    pub fn adb_sync_status_snapshot(&self) -> AdbMediaSyncProgressDto {
        self.adb_sync_status
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub async fn cancel_adb_sync(&self, app: Option<&AppHandle>) -> AdbMediaSyncProgressDto {
        if let Some(token) = self.adb_sync_cancel.lock().await.take() {
            token.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = self.adb_sync_task.lock().await.take() {
            handle.abort();
        }
        let snapshot = {
            let mut st = self
                .adb_sync_status
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if st.active {
                st.active = false;
                st.done = true;
                st.cancelled = true;
                st.phase = "cancelled".to_string();
                st.error_message = None;
            }
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://phone-adb-progress", &snapshot);
        }
        snapshot
    }

    async fn install_new_cancel_token(&self) -> Arc<AtomicBool> {
        let token = Arc::new(AtomicBool::new(false));
        let mut guard = self.active_cancel.lock().await;
        if let Some(prev) = guard.replace(token.clone()) {
            prev.store(true, Ordering::SeqCst);
        }
        token
    }

    async fn clear_current_run_if_matching(&self, cancel_token: &Arc<AtomicBool>) -> bool {
        let mut guard = self.active_cancel.lock().await;
        if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, cancel_token)) {
            *guard = None;
            true
        } else {
            false
        }
    }

    async fn clear_active_sync_id_if_matching(&self, sync_id: &str) {
        let mut guard = self.active_sync_id.lock().await;
        if guard.as_deref() == Some(sync_id) {
            *guard = None;
        }
    }

    pub fn subscribe_relink_cancel(&self) -> tokio::sync::watch::Receiver<u64> {
        self.relink_cancel.subscribe()
    }

    pub fn install_relink_cancel_flag(&self) -> Arc<AtomicBool> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut guard = self
            .relink_active_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(prev) = guard.replace(flag.clone()) {
            prev.store(true, Ordering::SeqCst);
        }
        flag
    }

    pub fn clear_relink_cancel_flag(&self, flag: &Arc<AtomicBool>) {
        let mut guard = self
            .relink_active_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if guard.as_ref().is_some_and(|cur| Arc::ptr_eq(cur, flag)) {
            *guard = None;
        }
    }

    pub fn request_relink_user_cancel(&self) -> bool {
        let guard = self
            .relink_active_cancel
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(ref flag) = *guard {
            flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    pub fn cancel_relink(&self) {
        let _ = self.request_relink_user_cancel();
        self.relink_cancel.send_modify(|v| *v = v.wrapping_add(1));
    }

    pub async fn recent_cache_status_snapshot(&self) -> RecentMediaCacheStatusDto {
        self.recent_cache_status.lock().await.clone()
    }

    pub async fn cancel_recent_cache(&self, app: Option<&AppHandle>) -> RecentMediaCacheStatusDto {
        if let Some(token) = self.recent_cache_cancel.lock().await.take() {
            token.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = self.recent_cache_task.lock().await.take() {
            handle.abort();
        }
        let snapshot = {
            let mut st = self.recent_cache_status.lock().await;
            if st.active {
                st.active = false;
                st.phase = "cancelled".to_string();
                st.error_message = None;
            }
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://recent-media-cache-status", &snapshot);
        }
        snapshot
    }

    pub fn set_ws_connected(&self, connected: bool) {
        self.ws_connected.store(connected, Ordering::Release);
        if connected {
            self.ws_connected_notify.notify_waiters();
        }
    }

    pub fn is_ws_connected(&self) -> bool {
        self.ws_connected.load(Ordering::Acquire)
    }

    pub async fn record_temp_key(&self, key: String, now_ms: i64) {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            return;
        }
        *self.temp_key.lock().await = Some((trimmed.to_string(), now_ms));
        let mut st = self.status.lock().await;
        st.has_temp_key = true;
    }

    pub async fn valid_temp_key(&self, now_ms: i64) -> Option<String> {
        let mut guard = self.temp_key.lock().await;
        if let Some((ref key, ts)) = *guard {
            if now_ms.saturating_sub(ts) <= TEMP_KEY_TTL_MS {
                return Some(key.clone());
            }
            *guard = None;
        }
        None
    }

    pub fn push_ws_event(&self, ev: Sync2WsEvent) {
        let _ = self.ws_events.send(ev);
    }

    pub async fn status_snapshot(&self) -> PhoneSyncStatusDto {
        let has_tk = self.valid_temp_key(chrono_now_ms()).await.is_some();
        let mut st = self.status.lock().await.clone();
        st.has_temp_key = has_tk;
        st
    }

    pub async fn cancel_active(
        &self,
        ws_cmd: Option<&WsCommandSender>,
        app: Option<&AppHandle>,
    ) -> PhoneSyncStatusDto {
        if let Some(token) = self.active_cancel.lock().await.take() {
            token.store(true, Ordering::SeqCst);
        }
        if let Some(handle) = self.task.lock().await.take() {
            handle.abort();
        }
        if let Some(sync_id) = self.active_sync_id.lock().await.take() {
            if let Some(cmd_tx) = ws_cmd {
                let req_id = next_sync2_req_id();
                let frame =
                    build_sync2_dispose_frame(&req_id, &sync_id, SYNC2_REASON_USER_CANCEL);
                let _ = cmd_tx.send_fire_and_forget(frame);
            }
        }
        let has_tk = self.valid_temp_key(chrono_now_ms()).await.is_some();
        let cp = if let Some(app_handle) = app {
            if let Some(st_app) = app_handle.try_state::<AppState>() {
                load_valid_checkpoint_from_store(&st_app, chrono_now_ms()).await
            } else {
                None
            }
        } else {
            None
        };
        let snapshot = {
            let mut st = self.status.lock().await;
            if st.active {
                st.active = false;
                st.phase = "cancelled".to_string();
                st.error_message = None;
            }
            st.has_temp_key = has_tk;
            apply_checkpoint_fields(&mut st, cp.as_ref());
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://phone-sync-status", &snapshot);
        }
        snapshot
    }

    pub async fn clear_for_logout(
        &self,
        ws_cmd: Option<&WsCommandSender>,
        app: Option<&AppHandle>,
    ) {
        self.set_ws_connected(false);
        self.cancel_relink();
        let _ = self.cancel_recent_cache(None).await;
        let _ = self.cancel_adb_sync(None).await;
        *self.adb_index_cache.lock().await = None;
        let reset_adb = {
            let mut ast = self
                .adb_sync_status
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *ast = AdbMediaSyncProgressDto::default();
            ast.clone()
        };
        self.recent_cache_auto_epoch.store(0, Ordering::SeqCst);
        let reset_recent = {
            let mut rst = self.recent_cache_status.lock().await;
            *rst = RecentMediaCacheStatusDto::default();
            rst.clone()
        };
        *self.temp_key.lock().await = None;
        let _ = self.cancel_active(ws_cmd, None).await;
        let reset = {
            let mut st = self.status.lock().await;
            *st = PhoneSyncStatusDto::default();
            st.clone()
        };
        if let Some(app_handle) = app {
            let _ = app_handle.emit("core://phone-sync-status", &reset);
            let _ = app_handle.emit("core://recent-media-cache-status", &reset_recent);
            let _ = app_handle.emit("core://phone-adb-progress", &reset_adb);
        }
    }
}

async fn update_and_emit_status<F>(app: &AppHandle, rt: &PhoneSyncRuntime, mutate: F)
where
    F: FnOnce(&mut PhoneSyncStatusDto),
{
    let now_ms = chrono_now_ms();
    let has_tk = rt.valid_temp_key(now_ms).await.is_some();
    let mut snapshot = {
        let mut st = rt.status.lock().await;
        mutate(&mut st);
        st.has_temp_key = has_tk;
        st.clone()
    };
    if !snapshot.active {
        let cp = if let Some(st_app) = app.try_state::<AppState>() {
            load_valid_checkpoint_from_store(&st_app, now_ms).await
        } else {
            None
        };
        let mut st = rt.status.lock().await;
        apply_checkpoint_fields(&mut st, cp.as_ref());
        snapshot = st.clone();
    }
    let _ = app.emit("core://phone-sync-status", &snapshot);
}

fn send_dispose_best_effort(ws_cmd: &WsCommandSender, sync_id: &str, reason: i64) {
    let req_id = next_sync2_req_id();
    let frame = build_sync2_dispose_frame(&req_id, sync_id, reason);
    let _ = ws_cmd.send_fire_and_forget(frame);
}

fn extract_ack_error_code(ack: &serde_json::Value) -> i64 {
    for ptr in [
        "/error_code",
        "/data/error_code",
        "/data/errorCode",
        "/data/err",
        "/err",
        "/code",
        "/data/code",
    ] {
        if let Some(code) = ack.pointer(ptr).and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        }) {
            if code != 0 {
                return code;
            }
        }
    }
    0
}

fn extract_ack_error_message(ack: &serde_json::Value) -> Option<String> {
    for ptr in [
        "/data/error_message",
        "/data/errorMessage",
        "/error_message",
        "/errorMessage",
        "/data/message",
        "/message",
    ] {
        if let Some(msg) = ack.pointer(ptr).and_then(|v| v.as_str()) {
            let trimmed = msg.trim();
            if !trimmed.is_empty()
                && !trimmed.eq_ignore_ascii_case("successful.")
                && !trimmed.eq_ignore_ascii_case("successful")
                && !trimmed.eq_ignore_ascii_case("success")
                && !trimmed.eq_ignore_ascii_case("ok")
            {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn format_sync2_ack_error(code: i64, msg: Option<&str>) -> String {
    if code == 211 {
        return "Phiên bản Zalo trên điện thoại chưa hỗ trợ đồng bộ lịch sử mới (mã 211). Vui lòng cập nhật Zalo trên điện thoại."
            .to_string();
    }
    if let Some(detail) = msg.filter(|s| !s.trim().is_empty()) {
        format!("Máy chủ Zalo từ chối yêu cầu đồng bộ (mã {code}: {detail})")
    } else {
        format!("Máy chủ Zalo từ chối yêu cầu đồng bộ (mã {code})")
    }
}

type BoxSync2PayloadFut =
    std::pin::Pin<Box<dyn std::future::Future<Output = Result<(), String>> + Send>>;

#[allow(clippy::too_many_arguments)]
async fn run_sync2_session<F>(
    app: &AppHandle,
    rt: &PhoneSyncRuntime,
    sess: &Session,
    ws_cmd: &WsCommandSender,
    ws_rx: &mut broadcast::Receiver<Sync2WsEvent>,
    ik: &Sync2KeyPair,
    temp_key: &str,
    device_name: &str,
    req_type: &str,
    priority: i32,
    queries: &[Sync2PartitionQuery],
    ussidx: u32,
    already_confirmed: bool,
    expected_epoch: u64,
    cancel_token: &Arc<AtomicBool>,
    mut on_payloads: F,
) -> Result<(), String>
where
    F: FnMut(Vec<Vec<u8>>) -> BoxSync2PayloadFut,
{
    let is_still_valid = || {
        if cancel_token.load(Ordering::Acquire) {
            return false;
        }
        app.try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == expected_epoch)
    };
    if !is_still_valid() {
        return Err("CANCELLED".to_string());
    }

    let active_phase = if req_type == "conversation" {
        "syncing_conversations"
    } else {
        "syncing_messages"
    };

    let mut cmd_attempt = 0usize;
    let (ek, sync_id, ack) = loop {
        if !is_still_valid() {
            return Err("CANCELLED".to_string());
        }
        let ek_try = Sync2KeyPair::generate().map_err(|e| format!("Lỗi tạo khóa Sync2: {e}"))?;
        let sync_id_try =
            generate_sync_id().map_err(|e| format!("Lỗi tạo mã phiên đồng bộ: {e}"))?;
        *rt.active_sync_id.lock().await = Some(sync_id_try.clone());

        let req_id = next_sync2_req_id();
        let frame = build_sync2_request_frame(
            &req_id,
            &sync_id_try,
            0,
            &ik.public_key_b64(),
            &ek_try.public_key_b64(),
            temp_key,
            device_name,
            req_type,
            priority,
            queries,
            DEFAULT_SYNC2_BATCH_SIZE,
            ussidx,
        );

        eprintln!(
            "[teza][sync2] send cmd=590 req_id={req_id} sid={}.. ussidx={ussidx} type={req_type} priority={priority} queries={} has_temp_key={} attempt={}",
            short_sync_id(&sync_id_try),
            queries.len(),
            !temp_key.is_empty(),
            cmd_attempt + 1
        );

        match ws_cmd
            .send_request(frame, req_id.clone(), Duration::from_secs(20))
            .await
        {
            Ok(ack) => {
                let ack_code = extract_ack_error_code(&ack);
                let ack_msg = extract_ack_error_message(&ack);
                eprintln!(
                    "[teza][sync2] ack cmd=590 req_id={req_id} sid={}.. ussidx={ussidx} code={ack_code} msg={}",
                    short_sync_id(&sync_id_try),
                    ack_msg.as_deref().unwrap_or("")
                );
                if crate::diag::enabled() {
                    crate::diag::log_line(
                        "sync2-ack",
                        &format!(
                            "cmd=590 ussidx={ussidx} type={req_type} code={ack_code} shape={}",
                            crate::diag::redact_json_structure(&ack)
                        ),
                    );
                }
                break (ek_try, sync_id_try, ack);
            }
            Err(e) => {
                let err_str = format!("Không gửi được yêu cầu đồng bộ tới Zalo: {e}");
                if cmd_attempt < SYNC2_CMD590_RETRY_DELAYS_MS.len()
                    && is_retryable_sync2_error(&err_str)
                {
                    let delay_ms = SYNC2_CMD590_RETRY_DELAYS_MS[cmd_attempt];
                    cmd_attempt += 1;
                    eprintln!(
                        "[teza][sync2] cmd=590 transient WS error (ussidx={ussidx}, type={req_type}): {err_str}; waiting for WS reconnect & retrying {cmd_attempt}/{} after {delay_ms}ms",
                        SYNC2_CMD590_RETRY_DELAYS_MS.len()
                    );
                    rt.clear_active_sync_id_if_matching(&sync_id_try).await;
                    wait_for_ws_reconnect_with_backoff(
                        app,
                        rt,
                        cancel_token,
                        expected_epoch,
                        Duration::from_millis(delay_ms),
                    )
                    .await?;
                    update_and_emit_status(app, rt, |st| {
                        st.phase = if !already_confirmed && temp_key.is_empty() {
                            "requesting".to_string()
                        } else {
                            active_phase.to_string()
                        };
                    })
                    .await;
                    continue;
                }
                rt.clear_active_sync_id_if_matching(&sync_id_try).await;
                return Err(err_str);
            }
        }
    };

    let ack_code = extract_ack_error_code(&ack);
    let ack_msg = extract_ack_error_message(&ack);
    if ack_code != 0 {
        rt.clear_active_sync_id_if_matching(&sync_id).await;
        return Err(format_sync2_ack_error(ack_code, ack_msg.as_deref()));
    }

    if !already_confirmed && temp_key.is_empty() {
        update_and_emit_status(app, rt, |st| {
            st.phase = "waiting_confirm".to_string();
        })
        .await;
    }

    struct DownloadedSync2Batch {
        idx: i64,
        batch_type: i64,
        result: Result<Vec<u8>, String>,
    }

    async fn decode_batch_offloaded(
        raw_bytes: Vec<u8>,
        batch_type: i64,
        ik: Sync2KeyPair,
        ek: Sync2KeyPair,
        mut crypto_session: Option<Sync2Session>,
        idx: i64,
    ) -> Result<(Option<Sync2Session>, Vec<Vec<u8>>), String> {
        tokio::task::spawn_blocking(move || {
            let payloads = decode_sync2_batch_payloads(
                &raw_bytes,
                batch_type,
                &ik,
                &ek,
                &mut crypto_session,
            )
            .map_err(|e| format!("Giải mã gói đồng bộ #{idx} thất bại: {e}"))?;
            Ok((crypto_session, payloads))
        })
        .await
        .map_err(|e| format!("Lỗi luồng giải mã gói đồng bộ #{idx}: {e}"))?
    }

    let mut crypto_session: Option<Sync2Session> = None;
    let mut pending_msg_batches: BTreeMap<i64, Vec<u8>> = BTreeMap::new();
    let mut received_indices: HashSet<i64> = HashSet::new();
    let mut processed_indices: HashSet<i64> = HashSet::new();
    let mut expected_total_batches: Option<usize> = None;
    let mut in_flight_downloads: usize = 0;
    let mut confirmed_or_transferring = already_confirmed;
    let mut saw_waiting_confirm = false;
    let mut confirm_wakeups_sent: usize = 0;
    let mut wakeups_sent: u8 = 0;
    let session_started = tokio::time::Instant::now();
    let mut last_activity = session_started;
    let mut last_wakeup_at = session_started;

    let dl_sem = Arc::new(Semaphore::new(SYNC2_MAX_CONCURRENT_DOWNLOADS));
    let (dl_tx, mut dl_rx) = mpsc::unbounded_channel::<DownloadedSync2Batch>();
    let mut dl_handles: HashMap<i64, AbortOnDropHandle<()>> = HashMap::new();
    let mut tick = tokio::time::interval(Duration::from_millis(500));
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            biased;
            _ = tick.tick() => {
                if !is_still_valid() {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_USER_CANCEL);
                    rt.clear_active_sync_id_if_matching(&sync_id).await;
                    return Err("CANCELLED".to_string());
                }

                let elapsed = last_activity.elapsed().as_secs();
                if !confirmed_or_transferring {
                    if !saw_waiting_confirm {
                        if let Some(&sched_secs) =
                            SYNC2_CONFIRM_WAKEUP_SCHEDULE_SECS.get(confirm_wakeups_sent)
                        {
                            if session_started.elapsed().as_secs() >= sched_secs {
                                confirm_wakeups_sent += 1;
                                let wake_req = next_sync2_req_id();
                                eprintln!(
                                    "[teza][sync2] send confirm wake-up #{confirm_wakeups_sent} cmd=592 sid={}..",
                                    short_sync_id(&sync_id)
                                );
                                let _ = ws_cmd
                                    .send_fire_and_forget(build_sync2_wakeup_frame(&wake_req, &sync_id));
                            }
                        }
                    }
                    if elapsed >= SYNC2_CONFIRM_TIMEOUT_SECS {
                        send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_USER_CANCEL);
                        rt.clear_active_sync_id_if_matching(&sync_id).await;
                        return Err(if saw_waiting_confirm {
                            "Quá thời gian chờ bạn nhấn \"Đồng bộ ngay\" trên điện thoại. Hãy mở Zalo trên điện thoại và thử lại."
                                .to_string()
                        } else {
                            "Máy chủ Zalo đã nhận yêu cầu nhưng điện thoại chưa phản hồi. Hãy mở sẵn Zalo trên điện thoại (đảm bảo có mạng và đã cập nhật bản mới) rồi thử lại."
                                .to_string()
                        });
                    }
                }
                if confirmed_or_transferring
                    && in_flight_downloads == 0
                    && elapsed >= SYNC2_TRANSFER_IDLE_TIMEOUT_SECS
                {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
                    rt.clear_active_sync_id_if_matching(&sync_id).await;
                    return Err(
                        "Điện thoại tạm dừng truyền dữ liệu quá lâu. Hãy mở sáng màn hình Zalo trên điện thoại rồi thử lại."
                            .to_string(),
                    );
                }
                if confirmed_or_transferring
                    && in_flight_downloads == 0
                    && last_wakeup_at.elapsed().as_secs() >= SYNC2_IDLE_WAKEUP_SECS
                    && elapsed >= SYNC2_IDLE_WAKEUP_SECS
                    && wakeups_sent < 3
                {
                    wakeups_sent += 1;
                    last_wakeup_at = tokio::time::Instant::now();
                    let wake_req = next_sync2_req_id();
                    eprintln!(
                        "[teza][sync2] send transfer idle wake-up #{wakeups_sent} cmd=592 sid={}..",
                        short_sync_id(&sync_id)
                    );
                    let _ = ws_cmd.send_fire_and_forget(build_sync2_wakeup_frame(&wake_req, &sync_id));
                }
            }
            ws_res = ws_rx.recv() => {
                let ev = match ws_res {
                    Ok(ev) => ev,
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        eprintln!("[teza][sync2] ws_events lagged by {n} messages");
                        continue;
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        rt.clear_active_sync_id_if_matching(&sync_id).await;
                        return Err("Kênh sự kiện WebSocket đã đóng".to_string());
                    }
                };

                match ev {
                    Sync2WsEvent::Status {
                        sync_id: ev_sid,
                        status,
                        from_device,
                    } => {
                        let matched = ev_sid == sync_id;
                        eprintln!(
                            "[teza][sync2] recv transfer_status sid={}.. status={status} from_device={from_device} matched={matched}",
                            short_sync_id(&ev_sid)
                        );
                        if !matched || from_device != 0 {
                            continue;
                        }
                        last_activity = tokio::time::Instant::now();
                        match Sync2MobileStatus::from_i64(status) {
                            Some(Sync2MobileStatus::WaitingConfirm) => {
                                saw_waiting_confirm = true;
                                update_and_emit_status(app, rt, |st| {
                                    st.phase = "waiting_confirm".to_string();
                                })
                                .await;
                            }
                            Some(Sync2MobileStatus::Idle) => {
                                update_and_emit_status(app, rt, |st| {
                                    st.phase = "paused_mobile_idle".to_string();
                                })
                                .await;
                                let wake_req = next_sync2_req_id();
                                let _ = ws_cmd
                                    .send_fire_and_forget(build_sync2_wakeup_frame(&wake_req, &sync_id));
                            }
                            Some(
                                Sync2MobileStatus::Active
                                | Sync2MobileStatus::Confirmed
                                | Sync2MobileStatus::BypassConfirmed,
                            ) => {
                                let newly_confirmed = !confirmed_or_transferring;
                                confirmed_or_transferring = true;
                                update_and_emit_status(app, rt, |st| {
                                    st.phase = active_phase.to_string();
                                    if newly_confirmed && !already_confirmed {
                                        st.started_at_ms = Some(chrono_now_ms());
                                    }
                                })
                                .await;
                            }
                            Some(Sync2MobileStatus::UserReject) => {
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Err("Bạn đã từ chối đồng bộ trên điện thoại.".to_string());
                            }
                            Some(Sync2MobileStatus::UserCancel) => {
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Err("Quá trình đồng bộ đã bị hủy trên điện thoại.".to_string());
                            }
                            Some(Sync2MobileStatus::MasterDeviceBusy) => {
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Err(
                                    "Zalo trên điện thoại đang bận đồng bộ với thiết bị khác. Hãy thử lại sau."
                                        .to_string(),
                                );
                            }
                            Some(Sync2MobileStatus::MasterDeviceLowStorage) => {
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Err(
                                    "Điện thoại không đủ dung lượng trống để đóng gói lịch sử đồng bộ."
                                        .to_string(),
                                );
                            }
                            Some(Sync2MobileStatus::MasterDeviceLogout) => {
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Err("Tài khoản Zalo trên điện thoại đã đăng xuất.".to_string());
                            }
                            None => {}
                        }
                    }
                    Sync2WsEvent::Error {
                        sync_id: ev_sid,
                        idx,
                        error_code,
                    } => {
                        let matched = ev_sid == sync_id;
                        eprintln!(
                            "[teza][sync2] recv transfer_error sid={}.. idx={idx} code={error_code} matched={matched}",
                            short_sync_id(&ev_sid)
                        );
                        if !matched {
                            continue;
                        }
                        send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
                        rt.clear_active_sync_id_if_matching(&sync_id).await;
                        return Err(format!(
                            "Lỗi đồng bộ từ điện thoại (mã {error_code})"
                        ));
                    }
                    Sync2WsEvent::UploadBatch {
                        sync_id: ev_sid,
                        idx,
                        is_last,
                        err,
                        error_code,
                        msg_url,
                        batch_type,
                    } => {
                        let matched = ev_sid == sync_id;
                        eprintln!(
                            "[teza][sync2] recv upload_batch sid={}.. idx={idx} is_last={is_last} batch_type={batch_type} err={err} code={error_code} has_url={} matched={matched}",
                            short_sync_id(&ev_sid),
                            !msg_url.trim().is_empty()
                        );
                        if !matched {
                            continue;
                        }
                        last_activity = tokio::time::Instant::now();
                        let newly_confirmed = !confirmed_or_transferring;
                        confirmed_or_transferring = true;
                        update_and_emit_status(app, rt, |st| {
                            st.phase = active_phase.to_string();
                            if newly_confirmed && !already_confirmed {
                                st.started_at_ms = Some(chrono_now_ms());
                            }
                        })
                        .await;

                        if err != 0 || error_code != 0 {
                            send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_ERROR);
                            rt.clear_active_sync_id_if_matching(&sync_id).await;
                            return Err(format!(
                                "Gói đồng bộ #{idx} báo lỗi từ điện thoại (err={err}, code={error_code})"
                            ));
                        }

                        if is_last {
                            let expected = (idx.max(0) as usize).saturating_add(1);
                            expected_total_batches = Some(expected);
                        }

                        if !received_indices.insert(idx) {
                            if expected_total_batches.is_some_and(|tot| processed_indices.len() >= tot) {
                                send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_SYNC_SUCCESS);
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Ok(());
                            }
                            continue;
                        }

                        if msg_url.trim().is_empty() {
                            processed_indices.insert(idx);
                            update_and_emit_status(app, rt, |st| {
                                st.batches_done = st.batches_done.saturating_add(1);
                            })
                            .await;
                            if expected_total_batches.is_some_and(|tot| processed_indices.len() >= tot) {
                                send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_SYNC_SUCCESS);
                                rt.clear_active_sync_id_if_matching(&sync_id).await;
                                return Ok(());
                            }
                            continue;
                        }

                        in_flight_downloads = in_flight_downloads.saturating_add(1);
                        let sem_dl = dl_sem.clone();
                        let tx_dl = dl_tx.clone();
                        let sess_dl = sess.clone_shallow();
                        let cancel_dl = cancel_token.clone();
                        let dl_handle = tokio::spawn(async move {
                            let Ok(_permit) = sem_dl.acquire_owned().await else {
                                return;
                            };
                            if cancel_dl.load(Ordering::Acquire) {
                                let _ = tx_dl.send(DownloadedSync2Batch {
                                    idx,
                                    batch_type,
                                    result: Err("CANCELLED".to_string()),
                                });
                                return;
                            }
                            let result = download_sync2_batch_bytes(&sess_dl, &msg_url)
                                .await
                                .map_err(|e| format!("Tải gói đồng bộ #{idx} thất bại: {e}"));
                            let _ = tx_dl.send(DownloadedSync2Batch {
                                idx,
                                batch_type,
                                result,
                            });
                        });
                        dl_handles.insert(idx, AbortOnDropHandle::new(dl_handle));
                    }
                }
            }
            Some(dl) = dl_rx.recv() => {
                dl_handles.remove(&dl.idx);
                in_flight_downloads = in_flight_downloads.saturating_sub(1);
                last_activity = tokio::time::Instant::now();

                if !is_still_valid() {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_USER_CANCEL);
                    rt.clear_active_sync_id_if_matching(&sync_id).await;
                    return Err("CANCELLED".to_string());
                }

                let raw_bytes = match dl.result {
                    Ok(bytes) => bytes,
                    Err(err) => {
                        let reason = if err == "CANCELLED" {
                            SYNC2_REASON_USER_CANCEL
                        } else {
                            SYNC2_REASON_ERROR
                        };
                        send_dispose_best_effort(ws_cmd, &sync_id, reason);
                        rt.clear_active_sync_id_if_matching(&sync_id).await;
                        return Err(err);
                    }
                };

                let batch_process_res: Result<usize, String> = async {
                    let mut newly_processed = 0usize;
                    if raw_bytes.is_empty() {
                        if processed_indices.insert(dl.idx) {
                            newly_processed += 1;
                        }
                    } else if dl.batch_type == SYNC2_BATCH_TYPE_METADATA_EMBEDDED
                        || (crypto_session.is_none() && dl.idx == 0)
                    {
                        let (next_sess, payloads) = decode_batch_offloaded(
                            raw_bytes,
                            SYNC2_BATCH_TYPE_METADATA_EMBEDDED,
                            ik.clone(),
                            ek.clone(),
                            crypto_session.take(),
                            dl.idx,
                        )
                        .await?;
                        crypto_session = next_sess;
                        on_payloads(payloads).await?;
                        if processed_indices.insert(dl.idx) {
                            newly_processed += 1;
                        }

                        if crypto_session.is_some() && !pending_msg_batches.is_empty() {
                            let queued = std::mem::take(&mut pending_msg_batches);
                            for (q_idx, q_bytes) in queued {
                                let (next_sess_q, q_payloads) = decode_batch_offloaded(
                                    q_bytes,
                                    1,
                                    ik.clone(),
                                    ek.clone(),
                                    crypto_session.take(),
                                    q_idx,
                                )
                                .await?;
                                crypto_session = next_sess_q;
                                on_payloads(q_payloads).await?;
                                if processed_indices.insert(q_idx) {
                                    newly_processed += 1;
                                }
                            }
                        }
                    } else if crypto_session.is_some() {
                        let (next_sess, payloads) = decode_batch_offloaded(
                            raw_bytes,
                            dl.batch_type,
                            ik.clone(),
                            ek.clone(),
                            crypto_session.take(),
                            dl.idx,
                        )
                        .await?;
                        crypto_session = next_sess;
                        on_payloads(payloads).await?;
                        if processed_indices.insert(dl.idx) {
                            newly_processed += 1;
                        }
                    } else {
                        pending_msg_batches.insert(dl.idx, raw_bytes);
                    }
                    Ok(newly_processed)
                }
                .await;

                let newly_processed = match batch_process_res {
                    Ok(n) => n,
                    Err(err) => {
                        let reason = if err == "CANCELLED" {
                            SYNC2_REASON_USER_CANCEL
                        } else {
                            SYNC2_REASON_ERROR
                        };
                        send_dispose_best_effort(ws_cmd, &sync_id, reason);
                        rt.clear_active_sync_id_if_matching(&sync_id).await;
                        return Err(err);
                    }
                };

                if newly_processed > 0 {
                    update_and_emit_status(app, rt, |st| {
                        st.batches_done = st.batches_done.saturating_add(newly_processed);
                    })
                    .await;
                }

                if expected_total_batches.is_some_and(|tot| processed_indices.len() >= tot) {
                    send_dispose_best_effort(ws_cmd, &sync_id, SYNC2_REASON_SYNC_SUCCESS);
                    rt.clear_active_sync_id_if_matching(&sync_id).await;
                    return Ok(());
                }
            }
        }
    }
}

async fn resolve_missing_global_uids(
    sess: &Session,
    needed: &[String],
    global_to_uid: &mut HashMap<String, String>,
    attempted: &mut HashSet<String>,
) {
    let mut to_fetch = Vec::new();
    for raw in needed {
        let g = raw.trim();
        if g.is_empty() || g == "0" || g == "-1" || global_to_uid.contains_key(g) {
            continue;
        }
        if attempted.insert(g.to_string()) {
            to_fetch.push(g.to_string());
        }
    }
    if to_fetch.is_empty() {
        return;
    }
    if let Ok(resolved) = fetch_noise_uids_from_global(sess, &to_fetch).await {
        for (g, u) in resolved {
            global_to_uid.insert(g, u);
        }
    }
}

async fn execute_phone_sync_v2(
    app: AppHandle,
    options: PhoneSyncStartOptionsDto,
    resume_checkpoint: Option<Sync2ResumeCheckpoint>,
    expected_epoch: u64,
    cancel_token: Arc<AtomicBool>,
) {
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let rt = state.account.phone_sync.clone();

    let result: Result<(), String> = async {
        if !is_sync2_still_valid(&app, &cancel_token, expected_epoch) {
            return Err("CANCELLED".to_string());
        }
        let ws_cmd = state
            .account
            .ws_cmd_tx
            .lock()
            .await
            .clone()
            .ok_or_else(|| {
                "Kết nối WebSocket Zalo chưa sẵn sàng. Vui lòng đợi trạng thái Trực tuyến rồi thử lại."
                    .to_string()
            })?;

        let sess = {
            let guard = state.session.lock().await;
            if !guard.is_authenticated() {
                return Err("Bạn chưa đăng nhập tài khoản Zalo.".to_string());
            }
            guard.clone_shallow()
        };

        let my_uid = sess.profile.uid.clone();
        let send2me_id = sess.profile.send2me_id.clone();
        let device_name = if sess.computer_name.trim().is_empty() {
            "Teza Desktop".to_string()
        } else {
            sess.computer_name.clone()
        };

        let mut ws_rx = rt.ws_events.subscribe();
        let ik = Sync2KeyPair::generate().map_err(|e| format!("Lỗi tạo khóa danh tính Sync2: {e}"))?;
        let temp_key = rt.valid_temp_key(chrono_now_ms()).await.unwrap_or_default();
        let t_sync_start = tokio::time::Instant::now();

        let collected_convs = Arc::new(Mutex::new(Vec::<Sync2Conversation>::new()));
        let convs_sink = collected_convs.clone();
        let conv_queries = vec![Sync2PartitionQuery {
            partition: String::new(),
            from: 0,
            to: 9_007_199_254_740_991,
            limit: 2_147_483_647,
        }];
        let mut ussidx: u32 = 0;
        run_sync2_session(
            &app,
            &rt,
            &sess,
            &ws_cmd,
            &mut ws_rx,
            &ik,
            &temp_key,
            &device_name,
            "conversation",
            0,
            &conv_queries,
            ussidx,
            false,
            expected_epoch,
            &cancel_token,
            move |payloads| {
                let sink = convs_sink.clone();
                Box::pin(async move {
                    let mut parsed_items = Vec::new();
                    for raw in payloads {
                        if let Ok(chunk) = decode_sync2_conversation_chunk(&raw) {
                            parsed_items.extend(chunk.conversations);
                        }
                    }
                    if !parsed_items.is_empty() {
                        sink.lock().await.extend(parsed_items);
                    }
                    Ok(())
                })
            },
        )
        .await?;
        let phase1_ms = t_sync_start.elapsed().as_millis();
        let t_meta_start = tokio::time::Instant::now();

        let mut dedup_convs: HashMap<(i32, String), Sync2Conversation> = HashMap::new();
        for c in collected_convs.lock().await.drain(..) {
            let cid = c.conv_id.trim().to_string();
            if cid.is_empty() {
                continue;
            }
            let key = (c.conv_type, cid.clone());
            dedup_convs
                .entry(key)
                .and_modify(|cur| {
                    if c.last_ts > cur.last_ts {
                        *cur = c.clone();
                    }
                })
                .or_insert(c);
        }
        let mut convs: Vec<Sync2Conversation> = dedup_convs.into_values().collect();
        convs.sort_by_key(|c| std::cmp::Reverse(c.last_ts));
        if let Some(cap) = options.max_conversations.filter(|&n| n > 0) {
            convs.truncate(cap);
        }

        update_and_emit_status(&app, &rt, |st| {
            st.conversations_total = convs.len();
            st.phase = "syncing_messages".to_string();
        })
        .await;

        if convs.is_empty() {
            return Ok(());
        }

        let direct_gids: Vec<String> = {
            let mut seen = HashSet::<String>::new();
            convs
                .iter()
                .filter(|c| c.conv_type != 2)
                .map(|c| c.conv_id.trim().to_string())
                .filter(|s| !s.is_empty() && s != "0" && s != "-1" && seen.insert(s.clone()))
                .collect()
        };
        let reader_for_titles = state.store_reader.read().await.clone();
        let (self_gid_res, group_global_res, known_names_res, direct_uids_res) = tokio::join!(
            fetch_global_uids_from_noise(&sess, std::slice::from_ref(&my_uid)),
            fetch_group_global_id_map(&sess),
            tokio::task::spawn_blocking(move || reader_for_titles
                .resolve_known_titles()
                .unwrap_or_default()),
            async {
                if direct_gids.is_empty() {
                    Ok(HashMap::new())
                } else {
                    fetch_noise_uids_from_global(&sess, &direct_gids).await
                }
            }
        );

        let self_global_id = self_gid_res
            .ok()
            .and_then(|m| m.get(&my_uid).cloned());
        let group_global_map = group_global_res.unwrap_or_default();
        let known_names = known_names_res.unwrap_or_default();

        let mut global_to_uid: HashMap<String, String> = direct_uids_res.unwrap_or_default();
        let mut attempted_gids: HashSet<String> = direct_gids.into_iter().collect();
        if let Some(ref sgid) = self_global_id {
            if !sgid.trim().is_empty() {
                global_to_uid.insert(sgid.clone(), my_uid.clone());
                attempted_gids.insert(sgid.clone());
            }
        }

        let mut conv_id_to_thread_id: HashMap<String, String> = HashMap::new();
        let mut stub_threads: Vec<ThreadDto> = Vec::new();
        let mut partition_items: Vec<(String, String)> = Vec::new();
        {
            let store_guard = state.store.lock().await;
            for c in &convs {
                let cid = c.conv_id.trim();
                if cid.is_empty() {
                    continue;
                }
                if c.conv_type == 2 {
                    let (base_gid, title, avatar) = group_global_map
                        .get(cid)
                        .cloned()
                        .unwrap_or_else(|| (cid.to_string(), format!("Nhóm {cid}"), String::new()));
                    let local_tid = if store_guard.get_thread_kind(&base_gid).ok().flatten().is_some()
                    {
                        base_gid.clone()
                    } else {
                        let g_pref = format!("g{base_gid}");
                        if store_guard.get_thread_kind(&g_pref).ok().flatten().is_some() {
                            g_pref
                        } else {
                            base_gid.clone()
                        }
                    };
                    conv_id_to_thread_id.insert(cid.to_string(), local_tid.clone());
                    partition_items.push((format!("group/{cid}"), local_tid.clone()));
                    stub_threads.push(ThreadDto {
                        id: local_tid,
                        title: title.clone(),
                        original_name: title,
                        alias: String::new(),
                        avatar,
                        kind: ThreadKind::Group,
                        last_preview: String::new(),
                        last_ts: normalize_ts_ms(c.last_ts as i64),
                        ..Default::default()
                    });
                } else {
                    let local_tid = global_to_uid
                        .get(cid)
                        .cloned()
                        .unwrap_or_else(|| cid.to_string());
                    let kind = sync2_conv_type_to_thread_kind(c.conv_type, &local_tid, &send2me_id);
                    let title = if kind == ThreadKind::Cloud {
                        "Cloud của tôi (Saved Messages)".to_string()
                    } else {
                        known_names
                            .get(&local_tid)
                            .cloned()
                            .unwrap_or_else(|| local_tid.clone())
                    };
                    conv_id_to_thread_id.insert(cid.to_string(), local_tid.clone());
                    partition_items.push((format!("oneone/{cid}"), local_tid.clone()));
                    stub_threads.push(ThreadDto {
                        id: local_tid,
                        title: title.clone(),
                        original_name: title,
                        alias: String::new(),
                        avatar: String::new(),
                        kind,
                        last_preview: String::new(),
                        last_ts: normalize_ts_ms(c.last_ts as i64),
                        ..Default::default()
                    });
                }
            }
        }

        if !stub_threads.is_empty() {
            let mut store = state.store.lock().await;
            let _ = store.import_sync2_messages_chunk(&stub_threads, &[]);
        }
        let meta_ms = t_meta_start.elapsed().as_millis();
        let t_phase2_start = tokio::time::Instant::now();

        let total_convs_for_run = partition_items.len();
        let (pending_partitions, already_done_convs, initial_completed_set, initial_completed_vec) =
            if let Some(ref cp) = resume_checkpoint {
                let reconciled =
                    reconcile_resume_partitions(&partition_items, &cp.completed_partitions);
                (
                    reconciled.pending,
                    reconciled.already_done,
                    reconciled.completed_set,
                    reconciled.completed_vec,
                )
            } else {
                (partition_items, 0usize, HashSet::new(), Vec::new())
            };

        update_and_emit_status(&app, &rt, |st| {
            st.conversations_total = total_convs_for_run;
            st.conversations_done = already_done_convs;
            st.phase = "syncing_messages".to_string();
        })
        .await;

        if pending_partitions.is_empty() {
            return Ok(());
        }

        enum Sync2ImportJob {
            Batch(Vec<Vec<u8>>),
            SessionDone {
                conversations_done: usize,
                completed_slice: Vec<String>,
                refresh_threads: bool,
            },
        }

        let (import_tx, mut import_rx) =
            mpsc::channel::<Sync2ImportJob>(SYNC2_IMPORT_CHANNEL_CAPACITY);

        let app_w = app.clone();
        let rt_w = rt.clone();
        let cancel_w = cancel_token.clone();
        let sess_w = sess.clone_shallow();
        let my_uid_w = my_uid.clone();
        let self_gid_w = self_global_id.clone();
        let conv_map_w = conv_id_to_thread_id;
        let known_names_w = known_names;
        let store_w = state.store.clone();
        let cp_max_convs = options.max_conversations;
        let cp_max_msgs = options.max_messages_per_conv;
        let mut cp_completed_set = initial_completed_set;
        let mut cp_completed_vec = initial_completed_vec;

        let import_handle = AbortOnDropHandle::new(tokio::spawn(async move {
            while let Some(job) = import_rx.recv().await {
                if cancel_w.load(Ordering::Acquire) {
                    return Err("CANCELLED".to_string());
                }
                if let Some(st_app) = app_w.try_state::<AppState>() {
                    if st_app.account.current_epoch() != expected_epoch {
                        return Err("CANCELLED".to_string());
                    }
                }

                match job {
                    Sync2ImportJob::Batch(payloads) => {
                        let (decoded_chunks, candidate_senders) =
                            tokio::task::spawn_blocking(move || {
                                let mut decoded_chunks = Vec::with_capacity(payloads.len());
                                let mut senders = HashSet::<String>::new();
                                for raw in payloads {
                                    if let Ok(chunk) = decode_sync2_message_chunk(&raw) {
                                        for part in &chunk.partitions {
                                            for m in &part.messages {
                                                let sid = m.sender_id.trim();
                                                if !sid.is_empty() {
                                                    senders.insert(sid.to_string());
                                                }
                                                if let Some(ref md) = m.meta {
                                                    if let Some(ref q) = md.quote {
                                                        let qid = q.owner_id.trim();
                                                        if !qid.is_empty() {
                                                            senders.insert(qid.to_string());
                                                        }
                                                    }
                                                    for mn in &md.mentions {
                                                        let mid = mn.uid.trim();
                                                        if !mid.is_empty() {
                                                            senders.insert(mid.to_string());
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        decoded_chunks.push(chunk);
                                    }
                                }
                                (decoded_chunks, senders.into_iter().collect::<Vec<_>>())
                            })
                            .await
                            .map_err(|e| format!("Lỗi tác vụ giải mã protobuf Sync2: {e}"))?;

                        if !candidate_senders.is_empty() {
                            resolve_missing_global_uids(
                                &sess_w,
                                &candidate_senders,
                                &mut global_to_uid,
                                &mut attempted_gids,
                            )
                            .await;
                        }

                        let mut dtos = Vec::new();
                        for chunk in &decoded_chunks {
                            for part in &chunk.partitions {
                                let raw_pid = part.id.trim();
                                let cid = raw_pid
                                    .strip_prefix("oneone/")
                                    .or_else(|| raw_pid.strip_prefix("group/"))
                                    .unwrap_or(raw_pid);
                                let tid = conv_map_w
                                    .get(cid)
                                    .or_else(|| conv_map_w.get(raw_pid))
                                    .cloned()
                                    .or_else(|| global_to_uid.get(cid).cloned())
                                    .unwrap_or_else(|| cid.to_string());
                                if tid.is_empty() {
                                    continue;
                                }
                                for m in &part.messages {
                                    if let Some(dto) = sync2_message_to_dto(
                                        m,
                                        &tid,
                                        &my_uid_w,
                                        self_gid_w.as_deref(),
                                        &global_to_uid,
                                        &known_names_w,
                                    ) {
                                        dtos.push(dto);
                                    }
                                }
                            }
                        }

                        let mut total_ins = 0usize;
                        let mut total_skip = 0usize;
                        for msg_chunk in dtos.chunks(SYNC2_SQLITE_CHUNK_SIZE) {
                            if cancel_w.load(Ordering::Acquire) {
                                return Err("CANCELLED".to_string());
                            }
                            let stats = {
                                let mut store = store_w.lock().await;
                                store
                                    .import_sync2_messages_chunk(&[], msg_chunk)
                                    .map_err(|e| format!("Lỗi lưu lịch sử vào SQLite: {e}"))?
                            };
                            total_ins += stats.inserted_messages;
                            total_skip += stats.skipped_messages;
                            tokio::task::yield_now().await;
                        }

                        if cancel_w.load(Ordering::Acquire) {
                            return Err("CANCELLED".to_string());
                        }
                        if total_ins > 0 || total_skip > 0 {
                            update_and_emit_status(&app_w, &rt_w, |st| {
                                st.messages_imported =
                                    st.messages_imported.saturating_add(total_ins);
                                st.messages_skipped =
                                    st.messages_skipped.saturating_add(total_skip);
                            })
                            .await;
                        }
                    }
                    Sync2ImportJob::SessionDone {
                        conversations_done,
                        completed_slice,
                        refresh_threads,
                    } => {
                        if cancel_w.load(Ordering::Acquire) {
                            return Err("CANCELLED".to_string());
                        }
                        for p in completed_slice {
                            if cp_completed_set.insert(p.clone()) {
                                cp_completed_vec.push(p);
                            }
                        }
                        if !cp_completed_vec.is_empty()
                            && cp_completed_vec.len() < total_convs_for_run
                        {
                            let snap = rt_w.status.lock().await.clone();
                            let cp = Sync2ResumeCheckpoint {
                                version: SYNC2_CHECKPOINT_VERSION,
                                saved_at_ms: chrono_now_ms(),
                                max_conversations: cp_max_convs,
                                max_messages_per_conv: cp_max_msgs,
                                total_conversations: total_convs_for_run,
                                completed_partitions: cp_completed_vec.clone(),
                                messages_imported: snap.messages_imported,
                                messages_skipped: snap.messages_skipped,
                                batches_done: snap.batches_done,
                            };
                            if let Ok(json_str) = serde_json::to_string(&cp) {
                                let store = store_w.lock().await;
                                let _ = store.set_meta_string(SYNC2_CHECKPOINT_META_KEY, &json_str);
                            }
                        }
                        update_and_emit_status(&app_w, &rt_w, |st| {
                            st.conversations_done = conversations_done;
                        })
                        .await;
                        if refresh_threads {
                            if let Some(st_app) = app_w.try_state::<AppState>() {
                                if st_app.account.current_epoch() == expected_epoch {
                                    emit_core_delta(
                                        &app_w,
                                        &st_app.account,
                                        vec![CoreDeltaOp::ThreadsInvalidate],
                                    );
                                    let _ = app_w.emit("core://threads-updated", ());
                                }
                            }
                        }
                    }
                }
            }
            Ok::<(), String>(())
        }));

        let msg_limit = options
            .max_messages_per_conv
            .filter(|&n| n > 0)
            .map(|n| n as i64)
            .unwrap_or(2_147_483_647);

        let phase2_res: Result<(), String> = async {
            cancellable_sleep_sync2(
                &app,
                &cancel_token,
                expected_epoch,
                Duration::from_millis(SYNC2_INTER_SESSION_PACE_MS),
            )
            .await?;

            let mut offset = 0usize;
            let mut is_first_group = true;
            while offset < pending_partitions.len() {
                let batch_len = if is_first_group {
                    SYNC2_FIRST_PRIORITY_PARTITIONS
                } else {
                    SYNC2_MESSAGE_PARTITIONS_PER_SESSION
                };
                let end = (offset + batch_len).min(pending_partitions.len());
                let slice = &pending_partitions[offset..end];
                let queries: Vec<Sync2PartitionQuery> = slice
                    .iter()
                    .map(|(part, _)| Sync2PartitionQuery {
                        partition: part.clone(),
                        from: 0,
                        to: 9_007_199_254_740_991,
                        limit: msg_limit,
                    })
                    .collect();
                let priority = if is_first_group { 0 } else { 2 };

                let mut slice_attempt = 0usize;
                loop {
                    ussidx = ussidx.saturating_add(1);
                    let tx_cb = import_tx.clone();
                    let cancel_cb = cancel_token.clone();

                    let session_res = run_sync2_session(
                        &app,
                        &rt,
                        &sess,
                        &ws_cmd,
                        &mut ws_rx,
                        &ik,
                        "",
                        &device_name,
                        "message",
                        priority,
                        &queries,
                        ussidx,
                        true,
                        expected_epoch,
                        &cancel_token,
                        move |payloads| {
                            let tx_i = tx_cb.clone();
                            let cancel_i = cancel_cb.clone();
                            Box::pin(async move {
                                if cancel_i.load(Ordering::Acquire) {
                                    return Err("CANCELLED".to_string());
                                }
                                if payloads.is_empty() {
                                    return Ok(());
                                }
                                if tx_i.send(Sync2ImportJob::Batch(payloads)).await.is_err() {
                                    return Err(if cancel_i.load(Ordering::Acquire) {
                                        "CANCELLED".to_string()
                                    } else {
                                        "IMPORT_WORKER_STOPPED".to_string()
                                    });
                                }
                                Ok(())
                            })
                        },
                    )
                    .await;

                    match session_res {
                        Ok(()) => break,
                        Err(err)
                            if slice_attempt < SYNC2_SESSION_RETRY_DELAYS_MS.len()
                                && is_retryable_sync2_error(&err) =>
                        {
                            let delay_ms = SYNC2_SESSION_RETRY_DELAYS_MS[slice_attempt];
                            slice_attempt += 1;
                            eprintln!(
                                "[teza][sync2] Phase 2 slice {offset}..{end} transient failure: {err}; waiting for WS reconnect & retrying {slice_attempt}/{} after {delay_ms}ms",
                                SYNC2_SESSION_RETRY_DELAYS_MS.len()
                            );
                            wait_for_ws_reconnect_with_backoff(
                                &app,
                                &rt,
                                &cancel_token,
                                expected_epoch,
                                Duration::from_millis(delay_ms),
                            )
                            .await?;
                            update_and_emit_status(&app, &rt, |st| {
                                st.phase = "syncing_messages".to_string();
                            })
                            .await;
                        }
                        Err(err) => return Err(err),
                    }
                }

                let completed_slice: Vec<String> =
                    slice.iter().map(|(part, _)| part.clone()).collect();
                offset = end;
                is_first_group = false;

                if import_tx
                    .send(Sync2ImportJob::SessionDone {
                        conversations_done: already_done_convs.saturating_add(offset),
                        completed_slice,
                        refresh_threads: offset <= SYNC2_FIRST_PRIORITY_PARTITIONS,
                    })
                    .await
                    .is_err()
                {
                    return Err(if cancel_token.load(Ordering::Acquire) {
                        "CANCELLED".to_string()
                    } else {
                        "IMPORT_WORKER_STOPPED".to_string()
                    });
                }

                if offset < pending_partitions.len() {
                    cancellable_sleep_sync2(
                        &app,
                        &cancel_token,
                        expected_epoch,
                        Duration::from_millis(SYNC2_INTER_SESSION_PACE_MS),
                    )
                    .await?;
                }
            }
            Ok(())
        }
        .await;

        let phase2_net_ms = t_phase2_start.elapsed().as_millis();
        let t_drain_start = tokio::time::Instant::now();
        drop(import_tx);
        let worker_res = match import_handle.join().await {
            Ok(r) => r,
            Err(e) => Err(format!("Tác vụ lưu lịch sử Sync2 gặp sự cố: {e}")),
        };
        let import_drain_ms = t_drain_start.elapsed().as_millis();
        match (phase2_res, worker_res) {
            (Ok(()), Ok(())) => {
                let snap = rt.status.lock().await.clone();
                let total_ms = t_sync_start.elapsed().as_millis();
                eprintln!(
                    "[teza][sync2] timing convs={} phase1={}ms meta={}ms phase2_net={}ms import_drain={}ms total={}ms imported={} skipped={} batches={}",
                    convs.len(),
                    phase1_ms,
                    meta_ms,
                    phase2_net_ms,
                    import_drain_ms,
                    total_ms,
                    snap.messages_imported,
                    snap.messages_skipped,
                    snap.batches_done,
                );
            }
            (Err(e), Ok(())) => return Err(e),
            (Ok(()), Err(e)) => return Err(e),
            (Err(e), Err(we)) => {
                if e == "IMPORT_WORKER_STOPPED" {
                    return Err(we);
                }
                return Err(e);
            }
        }

        Ok(())
    }
    .await;

    if !rt.clear_current_run_if_matching(&cancel_token).await {
        return;
    }

    if let Some(st_app) = app.try_state::<AppState>() {
        if st_app.account.current_epoch() != expected_epoch {
            return;
        }
        match result {
            Ok(()) => {
                clear_checkpoint_in_store(&st_app).await;
                crate::runtime::run_expired_messages_purge_pass(&app, &st_app).await;
                let finished_at = chrono_now_ms();
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "done".to_string();
                    st.error_message = None;
                    st.last_sync_ts = Some(finished_at);
                    st.elapsed_ms = st
                        .started_at_ms
                        .map(|s| finished_at.saturating_sub(s).max(0) as u64);
                })
                .await;
                emit_core_delta(&app, &st_app.account, vec![CoreDeltaOp::ThreadsInvalidate]);
                let _ = app.emit("core://threads-updated", ());
                let app_for_catchup = app.clone();
                tokio::spawn(async move {
                    let _ = start_recent_photo_catchup_inner(app_for_catchup, false).await;
                });
            }
            Err(err) if err == "CANCELLED" => {
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "cancelled".to_string();
                    st.error_message = None;
                })
                .await;
            }
            Err(err) => {
                eprintln!("[teza][sync2] phone sync failed: {err}");
                update_and_emit_status(&app, &rt, |st| {
                    st.active = false;
                    st.phase = "error".to_string();
                    st.error_message = Some(err);
                })
                .await;
                let imported = rt.status.lock().await.messages_imported;
                if imported > 0 {
                    emit_core_delta(&app, &st_app.account, vec![CoreDeltaOp::ThreadsInvalidate]);
                    let _ = app.emit("core://threads-updated", ());
                }
            }
        }
    }
}

#[tauri::command]
pub(crate) async fn phone_sync_get_status(
    state: State<'_, AppState>,
) -> Result<PhoneSyncStatusDto, String> {
    let mut snap = state.account.phone_sync.status_snapshot().await;
    if !snap.active {
        let cp = load_valid_checkpoint_from_store(&state, chrono_now_ms()).await;
        apply_checkpoint_fields(&mut snap, cp.as_ref());
    }
    Ok(snap)
}

#[tauri::command]
pub(crate) async fn phone_sync_start(
    app: AppHandle,
    state: State<'_, AppState>,
    options: Option<PhoneSyncStartOptionsDto>,
) -> Result<PhoneSyncStatusDto, String> {
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Vui lòng đăng nhập Zalo trước khi đồng bộ lịch sử từ điện thoại.".into());
        }
    }
    if state.account.ws_cmd_tx.lock().await.is_none() {
        return Err(
            "Kết nối WebSocket Zalo chưa sẵn sàng. Vui lòng đợi biểu tượng trực tuyến rồi thử lại."
                .into(),
        );
    }

    let rt = state.account.phone_sync.clone();
    let Some(_start_guard) = rt.try_begin_start() else {
        return Ok(rt.status_snapshot().await);
    };
    {
        let task_guard = rt.task.lock().await;
        if task_guard.as_ref().is_some_and(|h| !h.is_finished()) {
            return Ok(rt.status_snapshot().await);
        }
    }

    let cancel_token = rt.install_new_cancel_token().await;
    *rt.active_sync_id.lock().await = None;

    let now_ms = chrono_now_ms();
    let has_tk = rt.valid_temp_key(now_ms).await.is_some();
    let mut opts = options.unwrap_or_default();
    let resume_cp = if opts.resume.unwrap_or(false) {
        let cp = load_valid_checkpoint_from_store(&state, now_ms).await;
        if let Some(ref c) = cp {
            opts.max_conversations = c.max_conversations;
            opts.max_messages_per_conv = c.max_messages_per_conv;
        }
        cp
    } else {
        clear_checkpoint_in_store(&state).await;
        None
    };

    let (init_total, init_done, init_imp, init_skip, init_batches) = match resume_cp.as_ref() {
        Some(c) => (
            c.total_conversations,
            c.completed_partitions.len(),
            c.messages_imported,
            c.messages_skipped,
            c.batches_done,
        ),
        None => (0, 0, 0, 0, 0),
    };

    let initial = {
        let mut task_guard = rt.task.lock().await;
        if cancel_token.load(Ordering::Acquire) {
            drop(task_guard);
            return Ok(rt.status_snapshot().await);
        }
        let initial_snap = {
            let mut st = rt.status.lock().await;
            *st = PhoneSyncStatusDto {
                active: true,
                phase: "requesting".to_string(),
                conversations_total: init_total,
                conversations_done: init_done,
                messages_imported: init_imp,
                messages_skipped: init_skip,
                batches_done: init_batches,
                error_message: None,
                has_temp_key: has_tk,
                last_sync_ts: st.last_sync_ts,
                started_at_ms: Some(now_ms),
                elapsed_ms: None,
                resume_available_done: 0,
                resume_available_total: 0,
                resume_saved_ts: None,
            };
            st.clone()
        };
        let expected_epoch = state.account.current_epoch();
        let app_bg = app.clone();
        let cancel_bg = cancel_token.clone();
        let handle = tokio::spawn(async move {
            execute_phone_sync_v2(app_bg, opts, resume_cp, expected_epoch, cancel_bg).await;
        });
        *task_guard = Some(handle);
        initial_snap
    };
    let _ = app.emit("core://phone-sync-status", &initial);
    Ok(initial)
}

#[tauri::command]
pub(crate) async fn phone_sync_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<PhoneSyncStatusDto, String> {
    let ws_cmd = state.account.ws_cmd_tx.lock().await.clone();
    let snapshot = state
        .account
        .phone_sync
        .cancel_active(ws_cmd.as_ref(), Some(&app))
        .await;
    Ok(snapshot)
}

#[tauri::command]
pub(crate) async fn phone_sync_detect_media_dirs() -> Result<Vec<DetectedZaloMediaDirDto>, String> {
    tokio::task::spawn_blocking(detect_local_zalo_media_dirs)
        .await
        .map_err(|e| format!("Lỗi quét thư mục Zalo PC cục bộ: {e}"))
}

#[tauri::command]
pub(crate) async fn phone_sync_pick_media_dir(
    app: AppHandle,
) -> Result<Option<String>, String> {
    let owner_hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(
            owner_hwnd,
            "Chọn thư mục ảnh/tệp Zalo PC (ZaloDownloads hoặc Zalo Received Files)",
        )
    })
    .await
    .map_err(|e| format!("Hộp thoại chọn thư mục lỗi: {e}"))??;
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}

#[tauri::command]
pub(crate) async fn phone_sync_relink_local_media(
    app: AppHandle,
    state: State<'_, AppState>,
    dirs: Vec<String>,
) -> Result<LocalMediaRelinkProgressDto, String> {
    let clean_dirs: Vec<PathBuf> = dirs
        .into_iter()
        .map(|s| PathBuf::from(s.trim()))
        .filter(|p| !p.as_os_str().is_empty() && p.is_dir())
        .collect();
    if clean_dirs.is_empty() {
        return Err("Chưa chọn thư mục ảnh/tệp cục bộ hợp lệ nào.".into());
    }

    let auth_epoch = state.account.current_epoch();
    let mut relink_cancel_rx = state.account.phone_sync.subscribe_relink_cancel();
    let _ = relink_cancel_rx.borrow_and_update();

    let running_flag = state.account.phone_sync.relink_running.clone();
    if running_flag.swap(true, Ordering::SeqCst) {
        return Err("Đang thực hiện khớp ảnh/tệp cục bộ, vui lòng đợi hoàn tất.".into());
    }
    struct ResetFlag(Arc<AtomicBool>);
    impl Drop for ResetFlag {
        fn drop(&mut self) {
            self.0.store(false, Ordering::SeqCst);
        }
    }
    let _guard = ResetFlag(running_flag);

    let reader = state.store_reader.read().await.clone();
    let candidates = tokio::task::spawn_blocking(move || -> anyhow::Result<Vec<_>> {
        let mut out = Vec::new();
        reader.for_each_media_message_for_relink(None, None, |cand| out.push(cand))?;
        Ok(out)
    })
    .await
    .map_err(|e| format!("Lỗi đọc danh sách media lịch sử: {e}"))?
    .map_err(|e| e.to_string())?;

    if state.account.current_epoch() != auth_epoch || relink_cancel_rx.has_changed().unwrap_or(false)
    {
        return Err("Tài khoản đã thay đổi, hủy khớp ảnh/tệp cục bộ.".into());
    }

    let vault = state.media_vault.read().await.clone();
    let store = state.store.clone();
    let app_for_prog = app.clone();

    if state.account.current_epoch() != auth_epoch || relink_cancel_rx.has_changed().unwrap_or(false)
    {
        return Err("Tài khoản đã thay đổi, hủy khớp ảnh/tệp cục bộ.".into());
    }

    let relink_user_cancel = state.account.phone_sync.install_relink_cancel_flag();
    struct ClearRelinkCancel {
        rt: Arc<PhoneSyncRuntime>,
        flag: Arc<AtomicBool>,
    }
    impl Drop for ClearRelinkCancel {
        fn drop(&mut self) {
            self.rt.clear_relink_cancel_flag(&self.flag);
        }
    }
    let _cancel_guard = ClearRelinkCancel {
        rt: state.account.phone_sync.clone(),
        flag: relink_user_cancel.clone(),
    };

    let relink_res = tokio::select! {
        biased;
        _ = relink_cancel_rx.changed() => {
            relink_user_cancel.store(true, Ordering::SeqCst);
            return Err("Tài khoản đã thay đổi, hủy khớp ảnh/tệp cục bộ.".into());
        }
        res = relink_local_media_into_vault_cancellable(
            &store,
            &vault,
            clean_dirs,
            candidates,
            relink_user_cancel.clone(),
            |prog| {
                if app_for_prog
                    .try_state::<AppState>()
                    .is_some_and(|st| st.account.current_epoch() == auth_epoch)
                {
                    let _ = app_for_prog.emit("core://phone-relink-progress", prog);
                }
            },
        ) => res,
    };
    let final_prog = relink_res.map_err(|e| e.to_string())?;

    if state.account.current_epoch() != auth_epoch {
        return Err("Tài khoản đã thay đổi, hủy khớp ảnh/tệp cục bộ.".into());
    }

    if final_prog.relinked > 0 {
        state.gdrive.notify_sync();
    }
    Ok(final_prog)
}

#[tauri::command]
pub(crate) async fn phone_sync_cancel_relink(state: State<'_, AppState>) -> Result<bool, String> {
    Ok(state.account.phone_sync.request_relink_user_cancel())
}

#[tauri::command]
pub(crate) async fn phone_sync_get_photo_coverage(
    state: State<'_, AppState>,
) -> Result<PhotoSyncCoverageDto, String> {
    let reader = state.store_reader.read().await.clone();
    let cutoff = chrono_now_ms().saturating_sub(RECENT_PHOTO_CATCHUP_WINDOW_MS);
    let summary = tokio::task::spawn_blocking(move || reader.compute_photo_sync_coverage(cutoff))
        .await
        .map_err(|e| format!("Lỗi đọc thống kê đồng bộ media: {e}"))?
        .map_err(|e| e.to_string())?;
    let vault = state.media_vault.read().await.clone();
    let quota_mb = vault.config().quota_mb;
    let vault_stats = {
        let store = state.store.lock().await;
        store.compute_media_stats().unwrap_or_default()
    };
    let vault_used_bytes = vault_stats.total_bytes;
    let protected_history_bytes = vault_stats.protected_history_bytes;
    let managed_cache_bytes = vault_used_bytes.saturating_sub(protected_history_bytes);
    let quota_bytes = quota_mb.saturating_mul(1024 * 1024);
    let quota_near_limit =
        quota_bytes > 0 && (u128::from(managed_cache_bytes) * 100 / u128::from(quota_bytes)) >= 85;
    let gdrive_connected = state.gdrive.is_connected_and_unlocked().await;
    Ok(PhotoSyncCoverageDto {
        total_photos: summary.total_photos,
        cached_local_photos: summary.cached_local_photos,
        recent_uncached_photos: summary.recent_uncached_photos,
        older_uncached_photos: summary.older_uncached_photos,
        cloud_backed_photos: summary.cloud_backed_photos,
        vault_used_bytes,
        vault_quota_mb: quota_mb,
        quota_near_limit,
        gdrive_connected,
        total_media: summary.total_media,
        cached_local_media: summary.cached_local_media,
        cached_local_files: summary.cached_local_files,
        cached_local_videos: summary.cached_local_videos,
        cached_local_voices: summary.cached_local_voices,
        recent_uncached_media: summary.recent_uncached_media,
        recent_uncached_files: summary.recent_uncached_files,
        recent_uncached_videos: summary.recent_uncached_videos,
        recent_uncached_voices: summary.recent_uncached_voices,
        cloud_alive_uncached_media: summary.cloud_alive_uncached_media,
        older_expired_uncached_media: summary.older_expired_uncached_media,
        cloud_backed_media: summary.cloud_backed_media,
        protected_history_bytes,
        evictable_cache_bytes: managed_cache_bytes,
    })
}

async fn update_and_emit_recent_cache<F>(app: &AppHandle, rt: &PhoneSyncRuntime, mutate: F)
where
    F: FnOnce(&mut RecentMediaCacheStatusDto),
{
    let snap = {
        let mut st = rt.recent_cache_status.lock().await;
        mutate(&mut st);
        st.clone()
    };
    let _ = app.emit("core://recent-media-cache-status", &snap);
}

pub(crate) fn maybe_schedule_startup_recent_photo_catchup(app: AppHandle, epoch: u64) {
    if epoch == 0 {
        return;
    }
    let Some(state) = app.try_state::<AppState>() else {
        return;
    };
    let prev = state
        .account
        .phone_sync
        .recent_cache_auto_epoch
        .swap(epoch, Ordering::SeqCst);
    if prev == epoch {
        return;
    }
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(RECENT_PHOTO_STARTUP_DELAY_SECS)).await;
        let still_valid = app
            .try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == epoch);
        if !still_valid {
            return;
        }
        let _ = start_recent_photo_catchup_inner(app, false).await;
    });
}

async fn start_recent_photo_catchup_inner(
    app: AppHandle,
    force: bool,
) -> Result<RecentMediaCacheStatusDto, String> {
    let Some(state) = app.try_state::<AppState>() else {
        return Err("Trạng thái ứng dụng chưa sẵn sàng.".into());
    };
    let (is_auth, sess_snap) = {
        let sess = state.session.lock().await;
        (sess.is_authenticated(), sess.clone_shallow())
    };
    if !is_auth {
        return if force {
            Err("Vui lòng đăng nhập Zalo trước khi tải ảnh mới.".into())
        } else {
            Ok(state.account.phone_sync.recent_cache_status_snapshot().await)
        };
    }
    let vault = state.media_vault.read().await.clone();
    if !force
        && (!vault.config().auto_cache_images
            || zalo_core::network_health::global_network_health().is_slow())
    {
        return Ok(state.account.phone_sync.recent_cache_status_snapshot().await);
    }

    let rt = state.account.phone_sync.clone();
    let Some(_start_guard) = rt.try_begin_recent_cache_start() else {
        return Ok(rt.recent_cache_status_snapshot().await);
    };
    {
        let task_guard = rt.recent_cache_task.lock().await;
        if task_guard.as_ref().is_some_and(|h| !h.is_finished()) {
            return Ok(rt.recent_cache_status_snapshot().await);
        }
    }

    let expected_epoch = state.account.current_epoch();
    let reader = state.store_reader.read().await.clone();
    let cutoff = chrono_now_ms().saturating_sub(RECENT_PHOTO_CATCHUP_WINDOW_MS);
    let candidates = tokio::task::spawn_blocking(move || {
        reader.list_live_uncached_media_candidates(cutoff, RECENT_PHOTO_CATCHUP_MAX_ITEMS)
    })
    .await
    .map_err(|e| format!("Lỗi đọc danh sách media còn tải được: {e}"))?
    .map_err(|e| e.to_string())?;

    if state.account.current_epoch() != expected_epoch {
        return Ok(rt.recent_cache_status_snapshot().await);
    }

    if candidates.is_empty() {
        let done_snap = RecentMediaCacheStatusDto {
            active: false,
            phase: "done".to_string(),
            total: 0,
            processed: 0,
            cached: 0,
            expired: 0,
            failed: 0,
            skipped_too_large: 0,
            paused_quota: false,
            error_message: None,
        };
        update_and_emit_recent_cache(&app, &rt, |st| *st = done_snap.clone()).await;
        return Ok(done_snap);
    }

    let cancel_token = Arc::new(AtomicBool::new(false));
    {
        let mut cguard = rt.recent_cache_cancel.lock().await;
        if let Some(prev) = cguard.replace(cancel_token.clone()) {
            prev.store(true, Ordering::SeqCst);
        }
    }

    let total = candidates.len();
    let init_snap = RecentMediaCacheStatusDto {
        active: true,
        phase: "running".to_string(),
        total,
        processed: 0,
        cached: 0,
        expired: 0,
        failed: 0,
        skipped_too_large: 0,
        paused_quota: false,
        error_message: None,
    };
    update_and_emit_recent_cache(&app, &rt, |st| *st = init_snap.clone()).await;

    let app_bg = app.clone();
    let rt_bg = rt.clone();
    let store_bg = state.store.clone();
    let gdrive_bg = state.gdrive.clone();
    let cancel_bg = cancel_token.clone();

    let handle = tokio::spawn(async move {
        let paused_quota = Arc::new(AtomicBool::new(false));
        let last_emit = Arc::new(std::sync::Mutex::new(Instant::now()));

        let check_quota_hit = |vault_ref: &zalo_core::media_vault::MediaVault,
                               managed_bytes: u64|
         -> bool {
            let qmb = vault_ref.config().quota_mb;
            if qmb == 0 {
                return false;
            }
            let qbytes = qmb.saturating_mul(1024 * 1024);
            (u128::from(managed_bytes) * 100 / u128::from(qbytes.max(1))) >= 92
        };

        if vault.config().quota_mb > 0 {
            let managed_used = {
                let guard = store_bg.lock().await;
                guard
                    .compute_media_stats()
                    .map(|s| s.total_bytes.saturating_sub(s.protected_history_bytes))
                    .unwrap_or(0)
            };
            if check_quota_hit(&vault, managed_used) {
                paused_quota.store(true, Ordering::SeqCst);
            }
        }

        if !paused_quota.load(Ordering::Acquire) {
            let processed_since_quota = Arc::new(AtomicU64::new(0));
            let cached_since_gdrive = Arc::new(AtomicU64::new(0));

            stream::iter(candidates)
                .for_each_concurrent(RECENT_PHOTO_CATCHUP_CONCURRENCY, |cand| {
                    let app_i = app_bg.clone();
                    let rt_i = rt_bg.clone();
                    let vault_i = vault.clone();
                    let sess_i = sess_snap.clone_shallow();
                    let store_i = store_bg.clone();
                    let gdrive_i = gdrive_bg.clone();
                    let cancel_i = cancel_bg.clone();
                    let paused_i = paused_quota.clone();
                    let emit_i = last_emit.clone();
                    let q_cnt = processed_since_quota.clone();
                    let g_cnt = cached_since_gdrive.clone();
                    async move {
                        if cancel_i.load(Ordering::Acquire)
                            || paused_i.load(Ordering::Acquire)
                            || !app_i
                                .try_state::<AppState>()
                                .is_some_and(|st| st.account.current_epoch() == expected_epoch)
                        {
                            return;
                        }

                        if vault_i.config().quota_mb > 0
                            && q_cnt.fetch_add(1, Ordering::Relaxed).is_multiple_of(8)
                        {
                            let managed_used = {
                                let guard = store_i.lock().await;
                                guard
                                    .compute_media_stats()
                                    .map(|s| s.total_bytes.saturating_sub(s.protected_history_bytes))
                                    .unwrap_or(0)
                            };
                            if check_quota_hit(&vault_i, managed_used) {
                                paused_i.store(true, Ordering::SeqCst);
                                return;
                            }
                        }

                        let (kind, max_bytes) = catchup_kind_and_limit(&cand);
                        let res = vault_i
                            .ensure_cached_url_with_priority(
                                &sess_i,
                                &store_i,
                                &cand.attachment_url,
                                kind,
                                Some((cand.thread_id.as_str(), cand.msg_id.as_str())),
                                max_bytes,
                                zalo_core::media_vault::DownloadPriority::Background,
                                |_, _| {},
                            )
                            .await;

                        let (did_cache, did_expire, did_skip_large, did_fail) = match res {
                            Ok(obj) => {
                                if let Some(ref turl) = cand.thumb_url {
                                    let turl_clean = turl.trim();
                                    if !turl_clean.is_empty()
                                        && turl_clean != cand.attachment_url.trim()
                                    {
                                        if kind == "image"
                                            && obj
                                                .mime
                                                .trim()
                                                .to_ascii_lowercase()
                                                .starts_with("image/")
                                        {
                                            let _ = vault_i
                                                .link_existing_thumb_alias(
                                                    &store_i,
                                                    &obj,
                                                    &cand.thread_id,
                                                    &cand.msg_id,
                                                    turl_clean,
                                                    false,
                                                )
                                                .await;
                                        } else if kind == "video" {
                                            let _ = vault_i
                                                .ensure_cached_url_with_priority(
                                                    &sess_i,
                                                    &store_i,
                                                    turl_clean,
                                                    "thumb",
                                                    Some((
                                                        cand.thread_id.as_str(),
                                                        cand.msg_id.as_str(),
                                                    )),
                                                    Some(CATCHUP_VIDEO_THUMB_MAX_BYTES),
                                                    zalo_core::media_vault::DownloadPriority::Background,
                                                    |_, _| {},
                                                )
                                                .await;
                                        }
                                    }
                                }
                                if obj.cloud_file_id.is_none()
                                    && g_cnt.fetch_add(1, Ordering::Relaxed).is_multiple_of(40)
                                {
                                    gdrive_i.notify_sync();
                                }
                                (true, false, false, false)
                            }
                            Err(err) => {
                                let is_size_limit = err
                                    .downcast_ref::<MediaDownloadError>()
                                    .is_some_and(MediaDownloadError::is_size_limit_exceeded);
                                if is_size_limit {
                                    (false, false, true, false)
                                } else {
                                    let is_exp = err
                                        .downcast_ref::<MediaDownloadError>()
                                        .is_some_and(MediaDownloadError::is_cdn_expired);
                                    (false, is_exp, false, !is_exp)
                                }
                            }
                        };

                        let should_emit = {
                            let mut st = rt_i.recent_cache_status.lock().await;
                            st.processed = st.processed.saturating_add(1);
                            if did_cache {
                                st.cached = st.cached.saturating_add(1);
                            } else if did_expire {
                                st.expired = st.expired.saturating_add(1);
                            } else if did_skip_large {
                                st.skipped_too_large = st.skipped_too_large.saturating_add(1);
                            } else if did_fail {
                                st.failed = st.failed.saturating_add(1);
                            }
                            let mut last = emit_i.lock().unwrap_or_else(|e| e.into_inner());
                            if last.elapsed() >= Duration::from_millis(250)
                                || st.processed.is_multiple_of(10)
                            {
                                *last = Instant::now();
                                Some(st.clone())
                            } else {
                                None
                            }
                        };
                        if let Some(snap) = should_emit {
                            let _ = app_i.emit("core://recent-media-cache-status", &snap);
                        }
                    }
                })
                .await;
        }

        let is_current = {
            let mut cguard = rt_bg.recent_cache_cancel.lock().await;
            if cguard
                .as_ref()
                .is_some_and(|cur| Arc::ptr_eq(cur, &cancel_bg))
            {
                *cguard = None;
                true
            } else {
                false
            }
        };
        if !is_current {
            return;
        }
        let still_epoch = app_bg
            .try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == expected_epoch);
        if !still_epoch {
            return;
        }
        let hit_quota = paused_quota.load(Ordering::Acquire);
        let was_cancelled = cancel_bg.load(Ordering::Acquire);
        let final_cached = {
            let mut st = rt_bg.recent_cache_status.lock().await;
            st.active = false;
            st.paused_quota = hit_quota;
            st.phase = if was_cancelled {
                "cancelled".to_string()
            } else if hit_quota {
                "paused_quota".to_string()
            } else {
                "done".to_string()
            };
            let snap = st.clone();
            let _ = app_bg.emit("core://recent-media-cache-status", &snap);
            st.cached
        };
        if final_cached > 0 {
            gdrive_bg.notify_sync();
        }
    });

    *rt.recent_cache_task.lock().await = Some(handle);
    Ok(init_snap)
}

#[tauri::command]
pub(crate) async fn phone_sync_recent_media_cache_status(
    state: State<'_, AppState>,
) -> Result<RecentMediaCacheStatusDto, String> {
    Ok(state.account.phone_sync.recent_cache_status_snapshot().await)
}

#[tauri::command]
pub(crate) async fn phone_sync_start_recent_media_cache(
    app: AppHandle,
) -> Result<RecentMediaCacheStatusDto, String> {
    start_recent_photo_catchup_inner(app, true).await
}

#[tauri::command]
pub(crate) async fn phone_sync_cancel_recent_media_cache(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<RecentMediaCacheStatusDto, String> {
    Ok(state
        .account
        .phone_sync
        .cancel_recent_cache(Some(&app))
        .await)
}

async fn get_or_scan_android_remote_index(
    state: &AppState,
    serial: &str,
    auth_epoch: u64,
    force_rescan: bool,
) -> Result<Arc<AndroidRemoteIndex>, String> {
    if !force_rescan {
        let guard = state.account.phone_sync.adb_index_cache.lock().await;
        if let Some((cached_epoch, ref idx)) = *guard {
            if cached_epoch == auth_epoch && idx.is_fresh_for(serial) {
                return Ok(Arc::clone(idx));
            }
        }
    }
    let idx = Arc::new(
        scan_remote_android_index(serial)
            .await
            .map_err(|e| e.to_string())?,
    );
    if state.account.current_epoch() != auth_epoch {
        return Err("Tài khoản đã thay đổi.".into());
    }
    *state.account.phone_sync.adb_index_cache.lock().await = Some((auth_epoch, Arc::clone(&idx)));
    Ok(idx)
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_env_status(
    state: State<'_, AppState>,
) -> Result<AdbEnvStatusDto, String> {
    Ok(inspect_adb_environment(&state.paths.root).await)
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_install_tools(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AdbEnvStatusDto, String> {
    let app_prog = app.clone();
    install_adb_platform_tools(&state.paths.root, move |prog| {
        let _ = app_prog.emit("core://phone-adb-tools-progress", &prog);
    })
    .await
    .map_err(|e| e.to_string())?;
    Ok(inspect_adb_environment(&state.paths.root).await)
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_scan(
    state: State<'_, AppState>,
    options: AdbScanOptionsDto,
) -> Result<AdbScanSummaryDto, String> {
    let serial = options.serial.trim().to_string();
    if serial.is_empty() {
        return Err("Chưa chọn thiết bị Android ADB.".into());
    }
    let auth_epoch = state.account.current_epoch();
    let idx = get_or_scan_android_remote_index(&state, &serial, auth_epoch, options.force_rescan)
        .await?;

    let (local_url_map, local_thumb_msg_map) = {
        let guard = state.store.lock().await;
        (
            guard.load_local_media_url_map().unwrap_or_default(),
            guard.load_local_thumb_msg_map().unwrap_or_default(),
        )
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Tài khoản đã thay đổi.".into());
    }
    let vault = state.media_vault.read().await.clone();
    let reader = state.store_reader.read().await.clone();
    let idx_clone = Arc::clone(&idx);
    let now_ms = chrono_now_ms();
    let scope_days = options.scope_days;
    let thread_id = options.thread_id.clone();
    let include_photos = options.include_photos;
    let include_videos = options.include_videos;
    let include_files = options.include_files;
    let min_ts_ms = adb_scope_min_ts_ms(scope_days, now_ms);

    let plan = tokio::task::spawn_blocking(move || {
        let thread_titles: HashMap<String, String> = reader
            .list_threads(FolderFilter::All)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|th| {
                let title = th.title.trim().to_string();
                (!title.is_empty()).then_some((th.id, title))
            })
            .collect();
        let mut builder = AdbMatchPlanBuilder::new(
            &idx_clone,
            &local_url_map,
            &local_thumb_msg_map,
            &vault,
            &thread_titles,
            scope_days,
            thread_id.as_deref(),
            include_photos,
            include_videos,
            include_files,
            now_ms,
        );
        reader.for_each_media_message_for_relink(
            min_ts_ms,
            thread_id.as_deref(),
            |cand| builder.push_candidate(cand),
        )?;
        Ok::<_, anyhow::Error>(builder.finish())
    })
    .await
    .map_err(|e| format!("Lỗi đối chiếu ảnh/tệp Android: {e}"))?
    .map_err(|e| e.to_string())?;

    Ok(AdbScanSummaryDto {
        serial,
        remote_total_files: idx.remote_total_files,
        remote_photos: idx.remote_photos,
        remote_videos: idx.remote_videos,
        remote_files: idx.remote_files,
        remote_cache_files: idx.remote_cache_files,
        matched_photos: plan.matched_photos,
        matched_thumbnails: plan.matched_thumbnails,
        missing_photos: plan.missing_photos,
        matched_videos: plan.matched_videos,
        matched_files: plan.matched_files,
        matched_total: plan.jobs.len(),
        already_cached: plan.already_cached,
        estimated_vault_mb: plan.estimated_vault_mb,
        top_threads: plan.top_threads,
    })
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_status(
    state: State<'_, AppState>,
) -> Result<AdbMediaSyncProgressDto, String> {
    Ok(state.account.phone_sync.adb_sync_status_snapshot())
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<AdbMediaSyncProgressDto, String> {
    Ok(state.account.phone_sync.cancel_adb_sync(Some(&app)).await)
}

#[tauri::command]
pub(crate) async fn phone_sync_adb_start(
    app: AppHandle,
    state: State<'_, AppState>,
    options: AdbMediaSyncOptionsDto,
) -> Result<AdbMediaSyncProgressDto, String> {
    let serial = options.serial.trim().to_string();
    if serial.is_empty() {
        return Err("Chưa chọn thiết bị Android ADB.".into());
    }
    let rt = state.account.phone_sync.clone();
    let Some(_start_guard) = rt.try_begin_adb_sync_start() else {
        return Ok(rt.adb_sync_status_snapshot());
    };
    {
        let task_guard = rt.adb_sync_task.lock().await;
        if task_guard.as_ref().is_some_and(|h| !h.is_finished()) {
            return Ok(rt.adb_sync_status_snapshot());
        }
    }

    let auth_epoch = state.account.current_epoch();
    let idx = get_or_scan_android_remote_index(&state, &serial, auth_epoch, false).await?;

    let (local_url_map, local_thumb_msg_map) = {
        let guard = state.store.lock().await;
        (
            guard.load_local_media_url_map().unwrap_or_default(),
            guard.load_local_thumb_msg_map().unwrap_or_default(),
        )
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Tài khoản đã thay đổi.".into());
    }
    let vault = state.media_vault.read().await.clone();
    let reader = state.store_reader.read().await.clone();
    let now_ms = chrono_now_ms();
    let scope_days = options.scope_days;
    let thread_id = options.thread_id.clone();
    let include_photos = options.include_photos;
    let include_videos = options.include_videos;
    let include_files = options.include_files;
    let sync_to_gdrive = options.sync_to_gdrive;
    let stage_to_temp = options.stage_to_temp;
    let max_items = options.max_items;
    let vault_for_plan = vault.clone();
    let min_ts_ms = adb_scope_min_ts_ms(scope_days, now_ms);

    let mut plan = tokio::task::spawn_blocking(move || {
        let empty_titles = HashMap::new();
        let mut builder = AdbMatchPlanBuilder::new(
            &idx,
            &local_url_map,
            &local_thumb_msg_map,
            &vault_for_plan,
            &empty_titles,
            scope_days,
            thread_id.as_deref(),
            include_photos,
            include_videos,
            include_files,
            now_ms,
        );
        reader.for_each_media_message_for_relink(
            min_ts_ms,
            thread_id.as_deref(),
            |cand| builder.push_candidate(cand),
        )?;
        Ok::<_, anyhow::Error>(builder.finish())
    })
    .await
    .map_err(|e| format!("Lỗi lập kế hoạch kéo ảnh Android: {e}"))?
    .map_err(|e| e.to_string())?;

    if let Some(cap) = max_items.filter(|&n| n > 0) {
        plan.jobs.truncate(cap);
    }

    if plan.jobs.is_empty() {
        let done_snap = AdbMediaSyncProgressDto {
            active: false,
            phase: "done".to_string(),
            serial,
            total_matched: 0,
            processed: 0,
            imported: 0,
            already_cached: plan.already_cached,
            failed: 0,
            bytes_transferred: 0,
            sync_to_gdrive,
            done: true,
            cancelled: false,
            error_message: None,
        };
        *rt
            .adb_sync_status
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = done_snap.clone();
        let _ = app.emit("core://phone-adb-progress", &done_snap);
        return Ok(done_snap);
    }

    let cancel_token = Arc::new(AtomicBool::new(false));
    {
        let mut cguard = rt.adb_sync_cancel.lock().await;
        if let Some(prev) = cguard.replace(cancel_token.clone()) {
            prev.store(true, Ordering::SeqCst);
        }
    }

    let init_snap = AdbMediaSyncProgressDto {
        active: true,
        phase: if stage_to_temp {
            "staging".to_string()
        } else {
            "syncing".to_string()
        },
        serial: serial.clone(),
        total_matched: plan.jobs.len(),
        processed: 0,
        imported: 0,
        already_cached: plan.already_cached,
        failed: 0,
        bytes_transferred: 0,
        sync_to_gdrive,
        done: false,
        cancelled: false,
        error_message: None,
    };
    *rt
        .adb_sync_status
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = init_snap.clone();
    let _ = app.emit("core://phone-adb-progress", &init_snap);

    let app_bg = app.clone();
    let rt_bg = rt.clone();
    let store_bg = state.store.clone();
    let gdrive_bg = state.gdrive.clone();
    let cancel_bg = cancel_token.clone();

    let handle = tokio::spawn(async move {
        let app_for_epoch = app_bg.clone();
        let app_for_prog = app_bg.clone();
        let rt_for_prog = rt_bg.clone();

        let res = run_adb_pull_jobs(
            serial.clone(),
            plan.jobs,
            plan.already_cached,
            sync_to_gdrive,
            stage_to_temp,
            store_bg,
            vault,
            cancel_bg.clone(),
            move || {
                app_for_epoch
                    .try_state::<AppState>()
                    .is_some_and(|st| st.account.current_epoch() == auth_epoch)
            },
            move |prog| {
                if app_for_prog
                    .try_state::<AppState>()
                    .is_some_and(|st| st.account.current_epoch() == auth_epoch)
                {
                    *rt_for_prog
                        .adb_sync_status
                        .lock()
                        .unwrap_or_else(|e| e.into_inner()) = prog.clone();
                    let _ = app_for_prog.emit("core://phone-adb-progress", prog);
                }
            },
        )
        .await;

        let is_current = {
            let mut cguard = rt_bg.adb_sync_cancel.lock().await;
            if cguard
                .as_ref()
                .is_some_and(|cur| Arc::ptr_eq(cur, &cancel_bg))
            {
                *cguard = None;
                true
            } else {
                false
            }
        };
        if !is_current {
            return;
        }
        let still_epoch = app_bg
            .try_state::<AppState>()
            .is_some_and(|st| st.account.current_epoch() == auth_epoch);
        if !still_epoch {
            return;
        }

        let final_snap = match res {
            Ok(snap) => snap,
            Err(e) => {
                let mut cur = rt_bg.adb_sync_status_snapshot();
                cur.active = false;
                cur.done = true;
                cur.phase = "error".to_string();
                cur.error_message = Some(e.to_string());
                cur
            }
        };
        *rt_bg
            .adb_sync_status
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = final_snap.clone();
        let _ = app_bg.emit("core://phone-adb-progress", &final_snap);
        if sync_to_gdrive && final_snap.imported > 0 {
            gdrive_bg.notify_sync();
        }
    });

    *rt.adb_sync_task.lock().await = Some(handle);
    Ok(init_snap)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extract_ack_error_code_detects_inner_error_when_outer_is_zero() {
        let nested_211 = json!({
            "error_code": 0,
            "error_message": "Successful.",
            "data": {
                "error_code": 211,
                "error_message": "Mobile client not support sync2",
                "reqId": "req_100001"
            }
        });
        assert_eq!(extract_ack_error_code(&nested_211), 211);
        assert_eq!(
            extract_ack_error_message(&nested_211).as_deref(),
            Some("Mobile client not support sync2")
        );
        assert!(format_sync2_ack_error(211, Some("ignored")).contains("mã 211"));

        let nested_err = json!({
            "error_code": 0,
            "data": { "err": -5, "message": "Rate limited" }
        });
        assert_eq!(extract_ack_error_code(&nested_err), -5);
        assert_eq!(
            extract_ack_error_message(&nested_err).as_deref(),
            Some("Rate limited")
        );
        assert!(format_sync2_ack_error(-5, Some("Rate limited")).contains("Rate limited"));

        let ok_ack = json!({
            "error_code": 0,
            "error_message": "Successful.",
            "data": { "reqId": "req_100002" }
        });
        assert_eq!(extract_ack_error_code(&ok_ack), 0);
        assert_eq!(extract_ack_error_message(&ok_ack), None);
    }

    #[test]
    fn sync2_req_ids_match_zalo_pc_req_format_and_increment() {
        let a = next_sync2_req_id();
        let b = next_sync2_req_id();
        assert!(a.starts_with("req_"));
        assert!(b.starts_with("req_"));
        let na: u64 = a.strip_prefix("req_").unwrap().parse().unwrap();
        let nb: u64 = b.strip_prefix("req_").unwrap().parse().unwrap();
        assert_eq!(nb, na + 1);
    }

    #[test]
    fn is_retryable_sync2_error_distinguishes_ws_transport_from_terminal_failures() {
        assert!(is_retryable_sync2_error(
            "Không gửi được yêu cầu đồng bộ tới Zalo: Kết nối WebSocket bị ngắt trong lúc chờ phản hồi"
        ));
        assert!(is_retryable_sync2_error(
            "Không gửi được yêu cầu đồng bộ tới Zalo: Quá thời gian chờ phản hồi WebSocket Zalo"
        ));
        assert!(is_retryable_sync2_error(
            "Lỗi gửi khung WebSocket: broken pipe"
        ));
        assert!(is_retryable_sync2_error(
            "Tải gói đồng bộ #3 thất bại: connection reset"
        ));
        assert!(is_retryable_sync2_error("Kênh sự kiện WebSocket đã đóng"));

        assert!(!is_retryable_sync2_error("CANCELLED"));
        assert!(!is_retryable_sync2_error("IMPORT_WORKER_STOPPED"));
        assert!(!is_retryable_sync2_error(
            "Bạn đã từ chối đồng bộ trên điện thoại."
        ));
        assert!(!is_retryable_sync2_error(
            "Quá trình đồng bộ đã bị hủy trên điện thoại."
        ));
        assert!(!is_retryable_sync2_error(
            "Zalo trên điện thoại đang bận đồng bộ với thiết bị khác. Hãy thử lại sau."
        ));
        assert!(!is_retryable_sync2_error(
            "Phiên bản Zalo trên điện thoại chưa hỗ trợ đồng bộ lịch sử mới (mã 211)."
        ));
        assert!(!is_retryable_sync2_error(
            "Giải mã gói đồng bộ #0 thất bại: invalid tag"
        ));
        assert!(!is_retryable_sync2_error(
            "Lỗi lưu lịch sử vào SQLite: disk full"
        ));
    }

    #[test]
    fn sync2_resume_checkpoint_validates_ttl_and_filters_remaining_partitions() {
        let now_ms = 1_800_000_000_000_i64;
        let cp = Sync2ResumeCheckpoint {
            version: SYNC2_CHECKPOINT_VERSION,
            saved_at_ms: now_ms - 60_000,
            max_conversations: Some(100),
            max_messages_per_conv: None,
            total_conversations: 4,
            completed_partitions: vec!["oneone/100".into(), "group/200".into()],
            messages_imported: 1200,
            messages_skipped: 30,
            batches_done: 3,
        };
        let json_str = serde_json::to_string(&cp).unwrap();

        let parsed = parse_valid_checkpoint(Some(&json_str), now_ms).unwrap();
        assert_eq!(parsed, cp);

        assert!(
            parse_valid_checkpoint(Some(&json_str), now_ms + SYNC2_CHECKPOINT_TTL_MS + 1).is_none()
        );

        let mut done_cp = cp.clone();
        done_cp.total_conversations = 2;
        let done_json = serde_json::to_string(&done_cp).unwrap();
        assert!(parse_valid_checkpoint(Some(&done_json), now_ms).is_none());

        let all = vec![
            ("oneone/999".to_string(), "u999".to_string()),
            ("oneone/100".to_string(), "u100".to_string()),
            ("group/300".to_string(), "g300".to_string()),
            ("group/200".to_string(), "g200".to_string()),
            ("oneone/400".to_string(), "u400".to_string()),
        ];
        let done_set: HashSet<String> = parsed.completed_partitions.into_iter().collect();
        let (remaining, already_done) = filter_remaining_partitions(&all, &done_set);
        assert_eq!(already_done, 2);
        assert_eq!(
            remaining,
            vec![
                ("oneone/999".to_string(), "u999".to_string()),
                ("group/300".to_string(), "g300".to_string()),
                ("oneone/400".to_string(), "u400".to_string()),
            ]
        );
    }

    #[test]
    fn per_run_cancel_token_and_starting_guard_isolate_concurrent_runs() {
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        tokio_rt.block_on(async {
            let rt = PhoneSyncRuntime::new();

            {
                let _g1 = rt
                    .try_begin_start()
                    .expect("first try_begin_start should succeed");
                assert!(
                    rt.try_begin_start().is_none(),
                    "concurrent second try_begin_start must be rejected while first is in flight"
                );
            }
            let _g2 = rt
                .try_begin_start()
                .expect("try_begin_start must succeed again after guard drops");
            drop(_g2);

            let run1_token = rt.install_new_cancel_token().await;
            assert!(!run1_token.load(Ordering::Acquire));

            let _ = rt.cancel_active(None, None).await;
            assert!(
                run1_token.load(Ordering::Acquire),
                "cancel_active must flip run #1's cancel token to true"
            );

            let run2_token = rt.install_new_cancel_token().await;
            assert!(
                !run2_token.load(Ordering::Acquire),
                "run #2 must start with a fresh false cancel token"
            );
            assert!(
                run1_token.load(Ordering::Acquire),
                "starting run #2 must NEVER clear run #1's cancelled token"
            );
            assert!(
                !rt.clear_current_run_if_matching(&run1_token).await,
                "stale run #1 must not clear run #2's active token"
            );
            assert!(
                rt.clear_current_run_if_matching(&run2_token).await,
                "current run #2 must match and clear cleanly"
            );
        });
    }

    #[test]
    fn abort_on_drop_handle_aborts_import_worker_when_parent_task_is_aborted() {
        let tokio_rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        tokio_rt.block_on(async {
            let child_started = Arc::new(Notify::new());
            let child_dropped = Arc::new(AtomicBool::new(false));

            struct DropFlag(Arc<AtomicBool>);
            impl Drop for DropFlag {
                fn drop(&mut self) {
                    self.0.store(true, Ordering::SeqCst);
                }
            }

            let started_bg = child_started.clone();
            let dropped_bg = child_dropped.clone();
            let parent = tokio::spawn(async move {
                let _child = AbortOnDropHandle::new(tokio::spawn(async move {
                    let _drop_flag = DropFlag(dropped_bg);
                    started_bg.notify_one();
                    std::future::pending::<()>().await;
                }));
                std::future::pending::<()>().await;
            });

            child_started.notified().await;
            assert!(!child_dropped.load(Ordering::SeqCst));

            parent.abort();
            let _ = parent.await;

            let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
            while !child_dropped.load(Ordering::SeqCst) {
                assert!(
                    tokio::time::Instant::now() < deadline,
                    "child task wrapped in AbortOnDropHandle was NOT aborted when parent dropped"
                );
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        });
    }

    #[test]
    fn short_sync_id_truncates_utf8_at_char_boundary() {
        assert_eq!(short_sync_id(""), "");
        assert_eq!(short_sync_id("abc"), "abc");
        assert_eq!(short_sync_id("1234567890"), "12345678");
        assert_eq!(short_sync_id("1234567ệ_extra"), "1234567");
        let vi = short_sync_id("tiếng_việt_sync");
        assert!(vi.len() <= 8);
        assert!(vi.is_char_boundary(vi.len()));
    }

    #[test]
    fn reconcile_resume_partitions_drops_obsolete_deleted_checkpoint_keys() {
        let current = vec![
            ("oneone/100".to_string(), "u100".to_string()),
            ("oneone/200".to_string(), "u200".to_string()),
            ("group/300".to_string(), "g300".to_string()),
            ("group/400".to_string(), "g400".to_string()),
        ];
        let checkpoint_completed = vec![
            "oneone/deleted_1".to_string(),
            "oneone/deleted_2".to_string(),
            "group/deleted_3".to_string(),
            "oneone/100".to_string(),
            "oneone/100".to_string(),
        ];
        let reconciled = reconcile_resume_partitions(&current, &checkpoint_completed);
        assert_eq!(reconciled.already_done, 1);
        assert_eq!(reconciled.completed_vec, vec!["oneone/100".to_string()]);
        assert_eq!(reconciled.completed_set.len(), 1);
        assert_eq!(reconciled.pending.len(), 3);
        assert!(
            reconciled.completed_vec.len() < current.len(),
            "pruned completed_vec must stay strictly below total_convs_for_run while pending slices remain"
        );
    }
}
