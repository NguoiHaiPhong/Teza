mod ai;
mod crypto;
mod fts;
mod gdrive;
mod local_api;
mod local_backup;
mod media;
mod media_library;
mod messages;
mod miniapps;
mod quick_messages;
mod schedules;
mod schema;
mod stickers;
mod threads;
#[cfg(test)]
mod tests;

use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use crate::chat::{ChatFolderDto, FolderFilter, MessageDto, ThreadDto, ThreadKind};
use crate::data_dir;

#[cfg(test)]
use base64::{engine::general_purpose::STANDARD as B64, Engine};
#[cfg(test)]
use chrono::{DateTime, Local, NaiveDate, NaiveDateTime, TimeZone, Utc};
#[cfg(test)]
use md5::{Digest, Md5};
#[cfg(test)]
use rusqlite::TransactionBehavior;
#[cfg(test)]
use crate::chat::{PollDto, QuoteRef, ReactionSummary};
#[cfg(test)]
use crate::dpapi;
#[cfg(test)]
use crate::translate::TranslationResult;

pub use ai::{AiSessionDto, AiStoredMessageDto};
pub use fts::{FtsWarmupStatus, ThreadSearchHit};
pub use messages::is_synthetic_reminder_msg_id;
pub use gdrive::{
    CloudMediaBreakdown, GDriveCloudItemDto, GDriveThreadUsageDto, HistoryCloudMediaRecord,
    HistoryDeletedMessageTombstone, HistoryDeletedThreadTombstone, HistoryDeltaBatch,
    HistoryDeltaImportReport, HistoryTranslationRecord, PendingCloudDeleteRecord,
};
pub use local_api::{
    generate_api_token, hash_api_token, sanitize_allowed_attachment_roots, ApiAuditLogDto,
    ApiClientDto, ApiIdempotencyRecord, CreatedApiClientDto,
};
pub use local_backup::LocalHistoryStoreImportStats;
pub use media::{
    BulkMediaCommitItem, LocalThreadStorageUsageDto, MediaHubItemDto, MediaHubPageDto,
    MediaHubQueryDto, MediaHubSenderOptionDto, MediaMessagesEvictResultDto, MediaObjectRecord,
    MediaVaultStatsDto, MessageMediaRecord, ThreadMediaCleanupResultDto, MEDIA_CDN_STATUS_EXPIRED,
    MEDIA_CDN_STATUS_OK, MEDIA_CDN_STATUS_UNKNOWN, MEDIA_LOCAL_STATE_LOCAL,
    MEDIA_LOCAL_STATE_MISSING,
};
pub use media_library::{
    is_valid_media_library_id, sniff_allowed_media_mime, MediaLibraryStatsDto,
    SaveMediaLibraryInput, SavedMediaItemDto, MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
    MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS, MEDIA_LIBRARY_MAX_FILE_BYTES,
};
pub use messages::{
    compute_message_index_mask, is_permanent_cloud_media_url, PhotoSyncCoverageSummary,
    RecentPhotoCacheCandidate, Sync2ChunkImportStats, MSG_INDEX_FILE, MSG_INDEX_LINK,
    MSG_INDEX_PHOTO, MSG_INDEX_PINNED, MSG_INDEX_POLL, MSG_INDEX_VIDEO, MSG_INDEX_VOICE,
};
pub use miniapps::{
    MiniAppGroupBindingRecord, MiniAppGroupDriverConfig, MiniAppInstallRecord, MiniAppKvEntry,
    MiniAppPermissionRecord, MINIAPP_BINDING_APPROVED, MINIAPP_BINDING_PENDING,
    MINIAPP_BINDING_REJECTED, MINIAPP_BINDING_REVOKED, MINIAPP_DRIVER_HUB,
    MINIAPP_DRIVER_SHARED_FOLDER, MINIAPP_DRIVER_ZALO_NATIVE, MINIAPP_PERMISSION_ALLOW,
    MINIAPP_PERMISSION_DENY, MINIAPP_PERMISSION_PROMPT,
};
pub use schedules::{
    compute_next_occurrence_in_tz, compute_next_occurrence_ts,
    compute_next_occurrence_ts_with_anchor, expand_schedule_recipient_template,
    NewScheduledMessageInput, ScheduledMessageDto, UpdateScheduledMessageInput,
};
pub use threads::ContactBirthdayNoteDto;

use crypto::{
    ai_msg_aad, ai_session_aad, api_audit_aad, api_idem_aad, folder_aad, message_media_aad,
    msg_aad, sched_aad, thread_aad, translation_aad, DbCipher, KEY_CHECK_VALUE,
};
use fts::{
    fts_delete_row_in_tx, fts_delete_thread_in_tx, fts_rebuild_on_disk_in_tx, fts_upsert_row_in_tx,
};
use local_api::sanitize_allowed_thread_ids;
use messages::{
    fold_poll_dto, merge_contact_card_attachment_name, parse_poll_dto_from_attachment_name,
    summaries_to_reaction_actors_map,
};
use schedules::local_day_of_month;
use threads::{is_placeholder_thread_title, is_raw_numeric_uid_like};

#[cfg(test)]
use ai::{
    AI_SESSION_AUTO_TITLE_CHARS, AI_SESSION_DEFAULT_TITLE, AI_SESSION_LEGACY_FALLBACK_TITLE,
    AI_SESSION_MAX_ID_CHARS, AI_SESSION_MAX_TITLE_CHARS, AI_SESSION_PREVIEW_CHARS,
};
#[cfg(test)]
use crypto::ENC_PREFIX;
#[cfg(test)]
use schedules::{resolve_local_datetime_in_tz, DAY_MS, WEEK_MS};

pub type IncomingSeenMeta = (String, Option<String>, String, String, i64);

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ImageDownloadContext {
    pub thread_title: Option<String>,
    pub msg_ts_ms: Option<i64>,
    pub same_second_index: Option<usize>,
    pub msg_attachment_name: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct SplitDbPaths {
    pub meta_path: PathBuf,
    pub history_path: PathBuf,
    pub legacy_v4_path: PathBuf,
    pub legacy_v4_backup_path: PathBuf,
}

impl SplitDbPaths {
    pub(super) fn from_requested(requested: &Path) -> Self {
        let parent = requested.parent().unwrap_or_else(|| Path::new("."));
        let file_name = requested
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("history.db");

        let (meta_name, hist_name) = if let Some(prefix) = file_name.strip_suffix("_history.db") {
            (format!("{prefix}_meta.db"), format!("{prefix}_history_v5.db"))
        } else if file_name == "history.db" {
            ("meta.db".to_string(), "history_v5.db".to_string())
        } else {
            let stem = requested
                .file_stem()
                .and_then(|s| s.to_str())
                .filter(|s| !s.is_empty())
                .unwrap_or("history");
            (format!("{stem}_meta.db"), format!("{stem}_history_v5.db"))
        };

        let mut backup_os = requested.as_os_str().to_os_string();
        backup_os.push(".v4.bak");

        Self {
            meta_path: parent.join(meta_name),
            history_path: parent.join(hist_name),
            legacy_v4_path: requested.to_path_buf(),
            legacy_v4_backup_path: PathBuf::from(backup_os),
        }
    }
}

pub fn split_db_paths_for(requested: &Path) -> (PathBuf, PathBuf) {
    let split = SplitDbPaths::from_requested(requested);
    (split.meta_path, split.history_path)
}

pub(super) fn current_store_now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis().max(0)
}

#[inline]
pub(super) fn is_ttl_expired(ts: i64, ttl_ms: i64, now_ms: i64) -> bool {
    ttl_ms > 0 && ts > 0 && ts.saturating_add(ttl_ms) <= now_ms
}

pub(super) fn generate_prefixed_id(prefix: &str) -> Result<String> {
    let mut raw = [0u8; 16];
    getrandom::fill(&mut raw).context("Không tạo được định danh ngẫu nhiên CSPRNG")?;
    let mut hex = String::with_capacity(prefix.len() + 1 + 32);
    hex.push_str(prefix);
    hex.push('_');
    for b in raw {
        use std::fmt::Write;
        let _ = write!(hex, "{b:02x}");
    }
    Ok(hex)
}

const WAL_READER_POOL_SIZE: usize = 3;
const WRITER_META_CACHE_KIB: i64 = -8192;
const WRITER_HIST_CACHE_KIB: i64 = -32768;
const CHAT_META_CACHE_KIB: i64 = -12288;
const CHAT_HIST_CACHE_KIB: i64 = -49152;
const SEARCH_META_CACHE_KIB: i64 = -8192;
const SEARCH_HIST_CACHE_KIB: i64 = -196608;
const POOL_META_CACHE_KIB: i64 = -4096;
const POOL_HIST_CACHE_KIB: i64 = -16384;

fn is_in_memory_db_path(path: &Path) -> bool {
    let raw = path.to_string_lossy();
    raw == ":memory:" || raw.starts_with("file::memory:") || raw.contains("mode=memory")
}

fn apply_chacha20_key(conn: &Connection, raw_key: &str) -> Result<()> {
    conn.pragma_update(None, "cipher", "chacha20")?;
    conn.pragma_update(None, "legacy", 0i64)?;
    conn.pragma_update(None, "key", raw_key)?;
    Ok(())
}

fn open_encrypted_split_rw(
    meta_path: &Path,
    history_path: &Path,
    cipher: &DbCipher,
) -> Result<Connection> {
    let _ = teza_sqlite3mc::sqlite_version();
    let conn = Connection::open(meta_path)?;
    apply_chacha20_key(&conn, &cipher.meta_pragma_key())?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    conn.pragma_update(None, "secure_delete", "ON")?;
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    let _ = conn.pragma_update(None, "cache_size", WRITER_META_CACHE_KIB);
    let _ = conn.pragma_update(None, "wal_autocheckpoint", 1000i64);
    conn.pragma_update(None, "temp_store", "MEMORY")?;

    conn.execute(
        "ATTACH DATABASE ?1 AS hist KEY ?2",
        params![history_path.to_string_lossy().as_ref(), cipher.hist_pragma_key()],
    )?;
    let hist_db = Some(rusqlite::DatabaseName::Attached("hist"));
    conn.pragma_update(hist_db, "secure_delete", "ON")?;
    conn.pragma_update(hist_db, "journal_mode", "WAL")?;
    conn.pragma_update(hist_db, "synchronous", "NORMAL")?;
    let _ = conn.pragma_update(hist_db, "cache_size", WRITER_HIST_CACHE_KIB);
    let _ = conn.pragma_update(hist_db, "wal_autocheckpoint", 2000i64);
    Ok(conn)
}

fn open_encrypted_split_ro(
    meta_cache_kib: i64,
    hist_cache_kib: i64,
    meta_path: &Path,
    history_path: &Path,
    cipher: &DbCipher,
) -> Result<Connection> {
    let conn = Connection::open_with_flags(
        meta_path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    apply_chacha20_key(&conn, &cipher.meta_pragma_key())?;
    conn.pragma_update(None, "query_only", "ON")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    conn.pragma_update(None, "temp_store", "MEMORY")?;
    let _ = conn.pragma_update(None, "cache_size", meta_cache_kib);

    conn.execute(
        "ATTACH DATABASE ?1 AS hist KEY ?2",
        params![history_path.to_string_lossy().as_ref(), cipher.hist_pragma_key()],
    )?;
    let _ = conn.pragma_update(
        Some(rusqlite::DatabaseName::Attached("hist")),
        "cache_size",
        hist_cache_kib,
    );
    Ok(conn)
}

pub struct MessageStoreReader {
    chat: StdMutex<Connection>,
    search: StdMutex<Connection>,
    pool: Vec<StdMutex<Connection>>,
    next_slot: AtomicUsize,
    cipher: Arc<DbCipher>,
}

impl MessageStoreReader {
    fn open_pool(
        meta_path: &Path,
        history_path: &Path,
        pool_size: usize,
        cipher: Arc<DbCipher>,
    ) -> Result<Self> {
        let count = pool_size.max(1);
        let mut pool = Vec::with_capacity(count);
        for _ in 0..count {
            pool.push(StdMutex::new(open_encrypted_split_ro(
                POOL_META_CACHE_KIB,
                POOL_HIST_CACHE_KIB,
                meta_path,
                history_path,
                &cipher,
            )?));
        }
        let chat = open_encrypted_split_ro(
            CHAT_META_CACHE_KIB,
            CHAT_HIST_CACHE_KIB,
            meta_path,
            history_path,
            &cipher,
        )?;
        let search = open_encrypted_split_ro(
            SEARCH_META_CACHE_KIB,
            SEARCH_HIST_CACHE_KIB,
            meta_path,
            history_path,
            &cipher,
        )?;
        Ok(Self {
            chat: StdMutex::new(chat),
            search: StdMutex::new(search),
            pool,
            next_slot: AtomicUsize::new(0),
            cipher,
        })
    }

    fn with_chat_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let guard = self.chat.lock().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    fn with_search_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let guard = self.search.lock().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    fn with_conn<T>(&self, f: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let len = self.pool.len();
        let start = self.next_slot.fetch_add(1, Ordering::Relaxed) % len;
        for offset in 0..len {
            let idx = (start + offset) % len;
            if let Ok(guard) = self.pool[idx].try_lock() {
                return f(&guard);
            }
        }
        let guard = self.pool[start].lock().unwrap_or_else(|e| e.into_inner());
        f(&guard)
    }

    pub fn fts_warmup_status(&self) -> FtsWarmupStatus {
        FtsWarmupStatus::Ready
    }

    pub fn shrink_memory(&self) {
        if let Ok(conn) = self.chat.try_lock() {
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
        }
        if let Ok(conn) = self.search.try_lock() {
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
        }
        for slot in &self.pool {
            if let Ok(conn) = slot.try_lock() {
                let _ = conn.execute_batch("PRAGMA shrink_memory;");
            }
        }
    }

    pub fn list_threads(&self, folder: FolderFilter) -> Result<Vec<ThreadDto>> {
        self.with_chat_conn(|conn| MessageStore::list_threads_with_conn(conn, &self.cipher, folder))
    }

    pub fn list_threads_window(
        &self,
        folder: FolderFilter,
        limit: usize,
        offset: usize,
    ) -> Result<(Vec<ThreadDto>, bool)> {
        self.with_chat_conn(|conn| {
            MessageStore::list_threads_window_with_conn(
                conn,
                &self.cipher,
                folder,
                Some(limit),
                offset,
            )
        })
    }

    pub fn list_chat_folders(&self) -> Result<Vec<ChatFolderDto>> {
        self.with_chat_conn(|conn| MessageStore::list_chat_folders_with_conn(conn, &self.cipher))
    }

    pub fn has_hidden_pin(&self) -> Result<bool> {
        self.with_chat_conn(|conn| MessageStore::has_hidden_pin_with_conn(conn, &self.cipher))
    }

    pub fn get_thread_kind(&self, thread_id: &str) -> Result<Option<ThreadKind>> {
        self.with_chat_conn(|conn| MessageStore::get_thread_kind_with_conn(conn, thread_id))
    }

    pub fn get_thread_title(&self, thread_id: &str) -> Result<Option<String>> {
        self.with_chat_conn(|conn| {
            MessageStore::get_thread_title_with_conn(conn, &self.cipher, thread_id)
        })
    }

    pub fn find_groups_by_member_uids(
        &self,
        member_uids: &[String],
    ) -> Result<std::collections::HashMap<String, Vec<String>>> {
        self.with_chat_conn(|conn| {
            MessageStore::find_groups_by_member_uids_with_conn(conn, member_uids)
        })
    }

    pub fn resolve_known_profiles(
        &self,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        self.with_chat_conn(|conn| {
            MessageStore::resolve_known_profiles_with_conn(conn, &self.cipher)
        })
    }

    pub fn resolve_known_group_profiles(
        &self,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        self.with_chat_conn(|conn| {
            MessageStore::resolve_known_group_profiles_with_conn(conn, &self.cipher)
        })
    }

    pub fn resolve_known_aliases(&self) -> Result<std::collections::HashMap<String, String>> {
        self.with_chat_conn(|conn| {
            MessageStore::resolve_known_aliases_with_conn(conn, &self.cipher)
        })
    }

    pub fn resolve_known_titles(&self) -> Result<std::collections::HashMap<String, String>> {
        Ok(self
            .resolve_known_profiles()?
            .into_iter()
            .filter_map(|(id, (title, _))| {
                (!title.is_empty() && title != id).then_some((id, title))
            })
            .collect())
    }

    pub fn list_thread_media(
        &self,
        thread_id: &str,
        limit: usize,
    ) -> Result<(Vec<MessageDto>, Vec<MessageDto>)> {
        self.with_chat_conn(|conn| {
            MessageStore::list_thread_media_with_conn(conn, &self.cipher, thread_id, limit)
        })
    }

    pub fn list_thread_links(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageDto>> {
        self.with_chat_conn(|conn| {
            MessageStore::list_thread_links_with_conn(conn, &self.cipher, thread_id, limit)
        })
    }

    pub fn list_pinned_messages(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageDto>> {
        self.with_chat_conn(|conn| {
            MessageStore::list_pinned_messages_with_conn(conn, &self.cipher, thread_id, limit)
        })
    }

    pub fn get_message(&self, thread_id: &str, msg_id: &str) -> Result<Option<MessageDto>> {
        self.with_chat_conn(|conn| {
            MessageStore::get_message_with_conn(conn, &self.cipher, thread_id, msg_id)
        })
    }

    pub fn get_media_object(&self, sha256: &str) -> Result<Option<MediaObjectRecord>> {
        self.with_conn(|conn| MessageStore::get_media_object_with_conn(conn, sha256))
    }

    pub fn lookup_media_by_url_hash(&self, url_hash: &str) -> Result<Option<MediaObjectRecord>> {
        self.with_conn(|conn| MessageStore::lookup_media_by_url_hash_with_conn(conn, url_hash))
    }

    pub fn lookup_media_by_msg(
        &self,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        self.with_conn(|conn| {
            MessageStore::lookup_media_by_msg_with_conn(conn, thread_id, msg_id, variant)
        })
    }

    pub fn get_message_media_record(
        &self,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MessageMediaRecord>> {
        self.with_conn(|conn| {
            MessageStore::get_message_media_record_with_conn(
                conn,
                &self.cipher,
                thread_id,
                msg_id,
                variant,
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn find_quoted_message(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        thumb_url: Option<&str>,
        before_ts: Option<i64>,
        attachment_url: Option<&str>,
        text_hint: Option<&str>,
        target_ts: Option<i64>,
    ) -> Result<Option<MessageDto>> {
        self.with_chat_conn(|conn| {
            MessageStore::find_quoted_message_with_conn(
                conn,
                &self.cipher,
                thread_id,
                msg_id,
                cli_msg_id,
                thumb_url,
                before_ts,
                attachment_url,
                text_hint,
                target_ts,
            )
        })
    }

    pub fn load_messages_before(
        &self,
        thread_id: &str,
        before_ts: Option<i64>,
        before_msg_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        self.with_chat_conn(|conn| {
            MessageStore::load_messages_before_with_conn(
                conn,
                &self.cipher,
                thread_id,
                before_ts,
                before_msg_id,
                limit,
            )
        })
    }

    pub fn load_thread_page_bundle(
        &self,
        thread_id: &str,
        before_ts: Option<i64>,
        before_msg_id: Option<&str>,
        limit: usize,
    ) -> Result<(Vec<MessageDto>, ThreadKind, bool)> {
        self.with_chat_conn(|conn| {
            let kind = MessageStore::get_thread_kind_with_conn(conn, thread_id)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct);
            let needs_dedupe = before_ts.is_none()
                && (((thread_id.starts_with('g') || kind == ThreadKind::Group)
                    && MessageStore::has_duplicate_poll_messages_with_conn(
                        conn,
                        &self.cipher,
                        thread_id,
                    )
                    .unwrap_or(false))
                    || MessageStore::has_synthetic_reminder_messages_with_conn(conn, thread_id)
                        .unwrap_or(false));
            let msgs = MessageStore::load_messages_before_with_conn(
                conn,
                &self.cipher,
                thread_id,
                before_ts,
                before_msg_id,
                limit,
            )?;
            Ok((msgs, kind, needs_dedupe))
        })
    }

    pub fn load_messages(
        &self,
        thread_id: &str,
        before_ts: Option<i64>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        self.load_messages_before(thread_id, before_ts, None, limit)
    }

    pub fn load_messages_around_with_meta(
        &self,
        thread_id: &str,
        target_ts: i64,
        context_before: usize,
        max_after: usize,
    ) -> Result<(Vec<MessageDto>, bool)> {
        self.with_chat_conn(|conn| {
            MessageStore::load_messages_around_with_meta_with_conn(
                conn,
                &self.cipher,
                thread_id,
                target_ts,
                context_before,
                max_after,
            )
        })
    }

    pub fn oldest_server_msg_id(&self, thread_id: &str) -> Result<Option<(i64, String)>> {
        self.with_chat_conn(|conn| MessageStore::oldest_server_msg_id_with_conn(conn, thread_id))
    }

    pub fn is_ts_cleared(&self, thread_id: &str, ts: i64) -> bool {
        self.with_chat_conn(|conn| Ok(MessageStore::is_ts_cleared_with_conn(conn, thread_id, ts)))
            .unwrap_or(false)
    }

    pub fn count_poll_candidates(&self, thread_id: &str) -> Result<usize> {
        self.with_chat_conn(|conn| MessageStore::count_poll_candidates_with_conn(conn, thread_id))
    }

    pub fn has_duplicate_poll_messages(&self, thread_id: &str) -> Result<bool> {
        self.with_chat_conn(|conn| {
            MessageStore::has_duplicate_poll_messages_with_conn(conn, &self.cipher, thread_id)
        })
    }

    pub fn has_synthetic_reminder_messages(&self, thread_id: &str) -> Result<bool> {
        self.with_chat_conn(|conn| {
            MessageStore::has_synthetic_reminder_messages_with_conn(conn, thread_id)
        })
    }

    pub fn search_previews(
        &self,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<MessageDto>> {
        self.with_search_conn(|conn| {
            if cancelled.load(Ordering::Relaxed) {
                return Ok(Vec::new());
            }
            struct ProgressReset<'a>(&'a Connection);
            impl Drop for ProgressReset<'_> {
                fn drop(&mut self) {
                    self.0.progress_handler(0, None::<fn() -> bool>);
                }
            }
            let flag = cancelled.clone();
            conn.progress_handler(1000, Some(move || flag.load(Ordering::Relaxed)));
            let _reset = ProgressReset(conn);
            let hits = MessageStore::global_search(
                conn,
                &self.cipher,
                query,
                limit,
                exclude_recalled,
                Some(&cancelled),
            );
            if cancelled.load(Ordering::Relaxed) {
                Ok(Vec::new())
            } else {
                hits
            }
        })
    }

    pub fn search_messages(&self, query: &str, limit: usize) -> Result<Vec<MessageDto>> {
        self.with_search_conn(|conn| {
            MessageStore::search_messages_with_conn(conn, &self.cipher, query, limit)
        })
    }

    pub fn search_messages_with_options(
        &self,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
    ) -> Result<Vec<MessageDto>> {
        self.with_search_conn(|conn| {
            MessageStore::search_messages_with_conn_opts(
                conn,
                &self.cipher,
                query,
                limit,
                exclude_recalled,
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search_thread_hits(
        &self,
        thread_id: &str,
        query: &str,
        sender_id: Option<&str>,
        from_ts: Option<i64>,
        to_ts: Option<i64>,
        min_urgency: Option<u8>,
        limit: usize,
    ) -> Result<Vec<ThreadSearchHit>> {
        self.with_search_conn(|conn| {
            MessageStore::search_thread_hits_with_conn(
                conn, &self.cipher, thread_id, query, sender_id, from_ts, to_ts, min_urgency, limit,
            )
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn search_thread_messages(
        &self,
        thread_id: &str,
        query: &str,
        sender_id: Option<&str>,
        from_ts: Option<i64>,
        to_ts: Option<i64>,
        min_urgency: Option<u8>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        self.with_search_conn(|conn| {
            MessageStore::search_thread_messages_with_conn(
                conn,
                &self.cipher,
                thread_id,
                query,
                sender_id,
                from_ts,
                to_ts,
                min_urgency,
                limit,
            )
        })
    }

    pub fn list_media_messages_for_relink(
        &self,
        limit: usize,
    ) -> Result<Vec<crate::sync2_media::MediaRelinkCandidate>> {
        self.with_conn(|conn| {
            MessageStore::list_media_messages_for_relink_with_conn(conn, &self.cipher, limit)
        })
    }

    pub fn for_each_media_message_for_relink<F>(
        &self,
        min_ts_ms: Option<i64>,
        thread_filter: Option<&str>,
        on_candidate: F,
    ) -> Result<()>
    where
        F: FnMut(crate::sync2_media::MediaRelinkCandidate),
    {
        self.with_conn(|conn| {
            MessageStore::for_each_media_message_for_relink_with_conn(
                conn,
                &self.cipher,
                min_ts_ms,
                thread_filter,
                on_candidate,
            )
        })
    }

    pub fn list_recent_uncached_photo_candidates(
        &self,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        self.with_conn(|conn| {
            MessageStore::list_recent_uncached_photo_candidates_with_conn(
                conn,
                &self.cipher,
                min_ts_ms,
                limit,
            )
        })
    }

    pub fn list_live_uncached_media_candidates(
        &self,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        self.with_conn(|conn| {
            MessageStore::list_live_uncached_media_candidates_with_conn(
                conn,
                &self.cipher,
                min_ts_ms,
                limit,
            )
        })
    }

    pub fn compute_photo_sync_coverage(
        &self,
        recent_cutoff_ts_ms: i64,
    ) -> Result<PhotoSyncCoverageSummary> {
        self.with_conn(|conn| {
            MessageStore::compute_photo_sync_coverage_with_conn(conn, recent_cutoff_ts_ms)
        })
    }

    pub fn list_local_storage_by_thread(
        &self,
        limit: usize,
    ) -> Result<Vec<LocalThreadStorageUsageDto>> {
        self.with_conn(|conn| {
            MessageStore::list_local_storage_by_thread_with_conn(conn, &self.cipher, limit)
        })
    }

    pub fn get_thread_local_storage_usage(
        &self,
        thread_id: &str,
    ) -> Result<LocalThreadStorageUsageDto> {
        self.with_conn(|conn| {
            MessageStore::get_thread_local_storage_usage_with_conn(conn, &self.cipher, thread_id)
        })
    }

    pub fn query_media_hub(&self, filter: &MediaHubQueryDto) -> Result<MediaHubPageDto> {
        self.with_conn(|conn| MessageStore::query_media_hub_with_conn(conn, &self.cipher, filter))
    }

    pub fn list_media_hub_senders(
        &self,
        thread_id: Option<&str>,
        category: Option<&str>,
    ) -> Result<Vec<MediaHubSenderOptionDto>> {
        self.with_conn(|conn| {
            MessageStore::list_media_hub_senders_with_conn(conn, &self.cipher, thread_id, category)
        })
    }
}

pub struct MessageStore {
    conn: Connection,
    cipher: Arc<DbCipher>,
    split_paths: Option<SplitDbPaths>,
}

impl MessageStore {
    fn open_internal(path: &Path) -> Result<Self> {
        let _ = teza_sqlite3mc::sqlite_version();
        let in_memory = is_in_memory_db_path(path);
        if in_memory {
            let mut key = [0u8; 32];
            getrandom::fill(&mut key).context("Không tạo được khóa ngẫu nhiên CSPRNG")?;
            let cipher = DbCipher::from_raw_key_page_encrypted(&key);
            let conn = Connection::open_in_memory()?;
            conn.pragma_update(None, "temp_store", "MEMORY")?;
            conn.execute("ATTACH DATABASE ':memory:' AS hist", [])?;
            let store = Self {
                conn,
                cipher: Arc::new(cipher),
                split_paths: None,
            };
            store.migrate(false)?;
            return Ok(store);
        }

        if let Some(parent) = path.parent() {
            data_dir::ensure_private_dir(parent)?;
        }
        let split = SplitDbPaths::from_requested(path);
        let (cipher, _had_key_file) = DbCipher::load_or_create(path)?;

        Self::migrate_legacy_v4_to_v5_if_needed(&split, &cipher)?;

        let db_existed = split.meta_path.exists() && split.history_path.exists();
        if split.meta_path.exists() != split.history_path.exists() {
            bail!(
                "Cơ sở dữ liệu v5 không đồng bộ (thiếu {} hoặc {})",
                split.meta_path.display(),
                split.history_path.display()
            );
        }

        let conn = open_encrypted_split_rw(&split.meta_path, &split.history_path, &cipher)?;
        let mut store = Self {
            conn,
            cipher: Arc::new(cipher),
            split_paths: Some(split),
        };
        store.migrate(db_existed)?;
        let _ = store.repair_stale_deleted_thread_previews();
        Ok(store)
    }

    pub fn open(path: &Path) -> Result<Self> {
        Self::open_internal(path)
    }

    pub fn open_deferred_fts(path: &Path) -> Result<Self> {
        Self::open_internal(path)
    }

    pub fn fts_warmup_status(&self) -> FtsWarmupStatus {
        FtsWarmupStatus::Ready
    }

    pub fn create_reader(&self) -> Result<MessageStoreReader> {
        let Some(ref split) = self.split_paths else {
            bail!("Cannot create separate WAL reader pool for an in-memory MessageStore");
        };
        MessageStoreReader::open_pool(
            &split.meta_path,
            &split.history_path,
            WAL_READER_POOL_SIZE,
            Arc::clone(&self.cipher),
        )
    }

    pub(super) fn next_local_mutation_ts_on_conn(conn: &Connection) -> Result<i64> {
        let now_ms = chrono::Utc::now().timestamp_millis().max(1);
        let last_sync_mut: i64 = conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_mutation_sync_ts' LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let last_issued: i64 = conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'local_mutation_seq_ts' LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let next = now_ms
            .max(last_sync_mut)
            .max(last_issued.saturating_add(1))
            .max(1);
        conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('local_mutation_seq_ts', ?1)",
            params![next.to_string()],
        )?;
        Ok(next)
    }

    pub(super) fn advance_local_mutation_seq_on_conn(conn: &Connection, ts: i64) -> Result<()> {
        if ts <= 0 {
            return Ok(());
        }
        let last_issued: i64 = conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'local_mutation_seq_ts' LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if ts > last_issued {
            conn.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('local_mutation_seq_ts', ?1)",
                params![ts.to_string()],
            )?;
        }
        Ok(())
    }

    pub(super) fn next_local_mutation_ts_in_tx(tx: &rusqlite::Transaction<'_>) -> Result<i64> {
        Self::next_local_mutation_ts_on_conn(tx)
    }

    pub(crate) fn next_local_mutation_ts(&self) -> Result<i64> {
        Self::next_local_mutation_ts_on_conn(&self.conn)
    }

    pub fn shrink_memory(&self) {
        let _ = self.conn.execute_batch("PRAGMA shrink_memory;");
    }
}
