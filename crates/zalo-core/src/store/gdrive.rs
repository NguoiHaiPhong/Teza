use anyhow::Result;
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::{
    compute_message_index_mask, fold_poll_dto, folder_aad, fts_delete_row_in_tx,
    fts_delete_thread_in_tx, fts_upsert_row_in_tx, merge_contact_card_attachment_name,
    message_media_aad, msg_aad, parse_poll_dto_from_attachment_name, sched_aad,
    summaries_to_reaction_actors_map, thread_aad, translation_aad, MediaObjectRecord,
    MessageStore, MEDIA_LOCAL_STATE_MISSING,
};
use crate::chat::parser::normalize_ts_ms;
use crate::chat::{
    strip_vi_accents, ChatFolderDto, FolderFilter, MessageDto, ReactionSummary, ThreadDto,
    ThreadKind,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GDriveThreadUsageDto {
    pub thread_id: String,
    pub thread_name: String,
    pub total_bytes: u64,
    pub object_count: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct GDriveCloudItemDto {
    pub sha256: String,
    pub cloud_file_id: String,
    pub kind: String,
    pub mime: String,
    pub size_bytes: u64,
    pub original_name: Option<String>,
    pub thread_id: Option<String>,
    pub thread_name: Option<String>,
    pub msg_id: Option<String>,
    pub cloud_synced_ts: i64,
    pub local_state: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloudMediaBreakdown {
    pub total_bytes: u64,
    pub total_count: u64,
    pub images_bytes: u64,
    pub videos_bytes: u64,
    pub voice_bytes: u64,
    pub files_bytes: u64,
    pub pending_count: u64,
    pub pending_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryTranslationRecord {
    pub msg_id: String,
    pub target_lang: String,
    pub provider: String,
    pub translated_text: String,
    pub detected_source_lang: Option<String>,
    pub skipped: bool,
    pub updated_at: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryCloudMediaRecord {
    pub thread_id: String,
    pub msg_id: String,
    pub variant: String,
    pub url_hash: String,
    pub sha256: String,
    pub kind: String,
    pub mime: String,
    pub size_bytes: u64,
    pub original_name: Option<String>,
    pub cloud_provider: String,
    pub cloud_file_id: String,
    pub cloud_key_ver: i32,
    pub cloud_synced_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryDeletedMessageTombstone {
    pub thread_id: String,
    pub msg_id: String,
    pub deleted_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HistoryDeletedThreadTombstone {
    pub thread_id: String,
    pub deleted_ts: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PendingCloudDeleteRecord {
    pub sha256: String,
    pub cloud_file_id: String,
    pub reason: String,
    pub queued_ts: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct HistoryDeltaImportReport {
    pub applied_messages: usize,
    pub deleted_messages: usize,
    pub deleted_threads: usize,
    pub deleted_thread_ids: Vec<String>,
    pub orphaned_local_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HistoryDeltaBatch {
    pub version: u32,
    pub uid: String,
    pub device_id: String,
    pub exported_ts: i64,
    #[serde(default)]
    pub threads: Vec<ThreadDto>,
    #[serde(default)]
    pub messages: Vec<MessageDto>,
    #[serde(default)]
    pub folders: Vec<ChatFolderDto>,
    #[serde(default)]
    pub thread_folders: Vec<(String, String)>,
    #[serde(default)]
    pub translations: Vec<HistoryTranslationRecord>,
    #[serde(default)]
    pub cloud_media: Vec<HistoryCloudMediaRecord>,
    #[serde(default)]
    pub deleted_messages: Vec<HistoryDeletedMessageTombstone>,
    #[serde(default)]
    pub deleted_threads: Vec<HistoryDeletedThreadTombstone>,
    /// True when more messages exist strictly after `max_message_ts()` beyond `limit_msgs`.
    #[serde(skip)]
    pub messages_truncated: bool,
    /// True when more cloud media links exist strictly after `max_cloud_media_cursor_ts`.
    #[serde(skip)]
    pub cloud_media_truncated: bool,
    /// True when more message mutations or deletion tombstones exist strictly after `max_mutation_ts_cursor`.
    #[serde(skip)]
    pub mutations_truncated: bool,
    /// Maximum `messages.ts` across messages selected via `ts >= since_ts` (server-clock cursor).
    #[serde(skip)]
    pub max_message_ts_cursor: Option<i64>,
    /// Maximum `MAX(cloud_synced_ts, message_media.updated_ts)` across exported `cloud_media` rows.
    #[serde(skip)]
    pub max_cloud_media_cursor_ts: Option<i64>,
    /// Maximum local mutation timestamp across mutated messages and deletion tombstones.
    #[serde(skip)]
    pub max_mutation_ts_cursor: Option<i64>,
}

impl HistoryDeltaBatch {
    pub const CURRENT_VERSION: u32 = 1;

    pub fn max_message_ts(&self) -> Option<i64> {
        self.messages.iter().map(|m| m.ts).max()
    }
}


impl MessageStore {
    pub(super) fn get_gdrive_history_pull_seq_on_conn(conn: &Connection) -> Result<i64> {
        let seq = conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'gdrive_history_pull_seq' LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        Ok(seq.max(0))
    }


    pub fn list_pending_cloud_deletes(&self, limit: usize) -> Result<Vec<PendingCloudDeleteRecord>> {
        let now_ms = chrono::Utc::now().timestamp_millis();
        self.list_ready_pending_cloud_deletes(limit, false, 0, now_ms)
    }

    pub fn list_ready_pending_cloud_deletes(
        &self,
        limit: usize,
        require_history_pull: bool,
        min_grace_ms: i64,
        now_ms: i64,
    ) -> Result<Vec<PendingCloudDeleteRecord>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        // Automatically cancel any queued delete whose blob was re-referenced by a live message or thumb.
        self.conn.execute(
            "DELETE FROM gdrive_pending_cloud_deletes
             WHERE EXISTS (SELECT 1 FROM message_media WHERE sha256 = gdrive_pending_cloud_deletes.sha256)
                OR EXISTS (SELECT 1 FROM media_objects WHERE thumb_sha256 = gdrive_pending_cloud_deletes.sha256)",
            [],
        )?;
        let current_pull_seq = Self::get_gdrive_history_pull_seq_on_conn(&self.conn)?;
        if require_history_pull && current_pull_seq <= 0 {
            return Ok(Vec::new());
        }
        let max_queued_ts = if min_grace_ms > 0 {
            now_ms.saturating_sub(min_grace_ms)
        } else {
            i64::MAX
        };
        let mut stmt = if require_history_pull {
            self.conn.prepare(
                "SELECT sha256, cloud_file_id, reason, queued_ts
                 FROM gdrive_pending_cloud_deletes
                 WHERE next_retry_ts <= ?1
                   AND queued_pull_seq < ?2
                   AND queued_ts <= ?3
                 ORDER BY next_retry_ts ASC, queued_ts ASC, sha256 ASC
                 LIMIT ?4",
            )?
        } else {
            self.conn.prepare(
                "SELECT sha256, cloud_file_id, reason, queued_ts
                 FROM gdrive_pending_cloud_deletes
                 WHERE next_retry_ts <= ?1
                   AND queued_ts <= ?3
                 ORDER BY next_retry_ts ASC, queued_ts ASC, sha256 ASC
                 LIMIT ?4",
            )?
        };
        let rows = stmt
            .query_map(
                params![now_ms, current_pull_seq, max_queued_ts, limit as i64],
                |r| {
                    Ok(PendingCloudDeleteRecord {
                        sha256: r.get(0)?,
                        cloud_file_id: r.get(1)?,
                        reason: r.get(2)?,
                        queued_ts: r.get(3)?,
                    })
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn record_gdrive_history_pull_completed(&self, now_ms: i64) -> Result<i64> {
        let tx = self.conn.unchecked_transaction()?;
        let next_seq = Self::get_gdrive_history_pull_seq_on_conn(&tx)?.saturating_add(1);
        tx.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_history_pull_seq', ?1)",
            params![next_seq.to_string()],
        )?;
        tx.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_history_pull_ts', ?1)",
            params![now_ms.max(1).to_string()],
        )?;
        tx.commit()?;
        Ok(next_seq)
    }

    pub fn get_gdrive_history_pull_seq(&self) -> Result<i64> {
        Self::get_gdrive_history_pull_seq_on_conn(&self.conn)
    }

    /// Records a failed cloud delete attempt with exponential backoff so failing/poison rows yield
    /// the queue head immediately. Permanent client errors (HTTP 400/403) are dropped after 3 attempts
    /// and return `Ok(true)`.
    pub fn record_pending_cloud_delete_failure(
        &self,
        sha256: &str,
        cloud_file_id: &str,
        permanent: bool,
        now_ms: i64,
    ) -> Result<bool> {
        const PERMANENT_MAX_ATTEMPTS: i64 = 3;
        const BASE_BACKOFF_MS: i64 = 60_000;
        const MAX_BACKOFF_MS: i64 = 3_600_000;

        let cur_retries: Option<i64> = self
            .conn
            .query_row(
                "SELECT retry_count
                 FROM gdrive_pending_cloud_deletes
                 WHERE sha256 = ?1 AND cloud_file_id = ?2
                 LIMIT 1",
                params![sha256, cloud_file_id],
                |r| r.get(0),
            )
            .optional()?;
        let Some(prev) = cur_retries else {
            return Ok(false);
        };
        let next_retries = prev.saturating_add(1);
        if permanent && next_retries >= PERMANENT_MAX_ATTEMPTS {
            self.complete_pending_cloud_delete_for_file(sha256, cloud_file_id)?;
            return Ok(true);
        }
        let shift = (next_retries - 1).clamp(0, 6) as u32;
        let backoff_ms = BASE_BACKOFF_MS
            .saturating_mul(1i64 << shift)
            .min(MAX_BACKOFF_MS);
        let next_retry_ts = now_ms.saturating_add(backoff_ms);
        self.conn.execute(
            "UPDATE gdrive_pending_cloud_deletes
             SET retry_count = ?3, next_retry_ts = ?4
             WHERE sha256 = ?1 AND cloud_file_id = ?2",
            params![sha256, cloud_file_id, next_retries, next_retry_ts],
        )?;
        Ok(false)
    }

    pub fn is_media_unreferenced(&self, sha256: &str) -> Result<bool> {
        let referenced: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                 OR EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
            params![sha256],
            |r| r.get(0),
        )?;
        Ok(!referenced)
    }

    pub fn cancel_pending_cloud_delete(&self, sha256: &str) -> Result<()> {
        self.conn.execute(
            "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
            params![sha256],
        )?;
        Ok(())
    }

    pub fn complete_pending_cloud_delete(&self, sha256: &str) -> Result<()> {
        let queued_cid: Option<String> = self
            .conn
            .query_row(
                "SELECT cloud_file_id FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1 LIMIT 1",
                params![sha256],
                |r| r.get(0),
            )
            .optional()?;
        if let Some(cid) = queued_cid {
            self.complete_pending_cloud_delete_for_file(sha256, &cid)?;
        }
        Ok(())
    }

    pub fn complete_pending_cloud_delete_for_file(
        &self,
        sha256: &str,
        cloud_file_id: &str,
    ) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1 AND cloud_file_id = ?2",
            params![sha256, cloud_file_id],
        )?;
        let still_referenced: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                 OR EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
            params![sha256],
            |r| r.get(0),
        )?;
        let row: Option<(i32, Option<String>)> = tx
            .query_row(
                "SELECT local_state, cloud_file_id FROM media_objects WHERE sha256 = ?1 LIMIT 1",
                params![sha256],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if !still_referenced
            && row.as_ref().is_some_and(|(ls, cid)| {
                *ls == MEDIA_LOCAL_STATE_MISSING && cid.as_deref() == Some(cloud_file_id)
            })
        {
            tx.execute(
                "DELETE FROM media_objects WHERE sha256 = ?1 AND cloud_file_id = ?2",
                params![sha256, cloud_file_id],
            )?;
        } else {
            tx.execute(
                "UPDATE media_objects
                 SET cloud_provider = NULL,
                     cloud_file_id = NULL,
                     cloud_synced_ts = NULL
                 WHERE sha256 = ?1 AND cloud_file_id = ?2",
                params![sha256, cloud_file_id],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn list_pending_cloud_uploads(&self, limit: usize) -> Result<Vec<MediaObjectRecord>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let now_ms = chrono::Utc::now().timestamp_millis();
        let mut stmt = self.conn.prepare(
            "SELECT sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms,
                    local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts,
                    cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts
             FROM media_objects
             WHERE local_state = 1
               AND (cloud_file_id IS NULL OR cloud_file_id = '')
               AND cloud_excluded = 0
               AND LOWER(kind) != 'thumb'
               AND cloud_upload_next_retry_ts <= ?1
             ORDER BY cloud_upload_fail_count ASC, cloud_upload_next_retry_ts ASC, created_ts ASC, size_bytes ASC
             LIMIT ?2",
        )?;
        let rows = stmt
            .query_map(params![now_ms, limit as i64], Self::decode_media_object_row)?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    /// Marks a pending local media blob upload failure with exponential backoff (5m -> 24h)
    /// so a single unreadable/corrupted blob never starves newer pending uploads.
    pub fn record_media_cloud_upload_failure(&self, sha256: &str, now_ms: i64) -> Result<i64> {
        const BASE_UPLOAD_BACKOFF_MS: i64 = 5 * 60 * 1000;
        const MAX_UPLOAD_BACKOFF_MS: i64 = 24 * 60 * 60 * 1000;

        let prev: i64 = self
            .conn
            .query_row(
                "SELECT cloud_upload_fail_count FROM media_objects WHERE sha256 = ?1 LIMIT 1",
                params![sha256],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let next_fail = prev.saturating_add(1);
        let shift = (next_fail - 1).clamp(0, 8) as u32;
        let backoff = BASE_UPLOAD_BACKOFF_MS
            .saturating_mul(1i64 << shift)
            .min(MAX_UPLOAD_BACKOFF_MS);
        let next_retry_ts = now_ms.saturating_add(backoff);
        self.conn.execute(
            "UPDATE media_objects
             SET cloud_upload_fail_count = ?2,
                 cloud_upload_next_retry_ts = ?3
             WHERE sha256 = ?1",
            params![sha256, next_fail, next_retry_ts],
        )?;
        Ok(next_retry_ts)
    }

    pub fn clear_media_cloud_upload_failure(&self, sha256: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE media_objects
             SET cloud_upload_fail_count = 0,
                 cloud_upload_next_retry_ts = 0
             WHERE sha256 = ?1",
            params![sha256],
        )?;
        Ok(())
    }

    pub fn mark_media_cloud_synced(
        &self,
        sha256: &str,
        cloud_provider: &str,
        cloud_file_id: &str,
        key_ver: i64,
        synced_ts: i64,
    ) -> Result<()> {
        let safe_ver = key_ver.clamp(1, i64::from(i32::MAX));
        let tx = self.conn.unchecked_transaction()?;
        let mut_ts = Self::next_local_mutation_ts_on_conn(&tx)?;
        let effective_synced_ts = mut_ts.max(synced_ts);
        if effective_synced_ts > mut_ts {
            Self::advance_local_mutation_seq_on_conn(&tx, effective_synced_ts)?;
        }
        tx.execute(
            "UPDATE media_objects
             SET cloud_provider = ?2,
                 cloud_file_id = ?3,
                 cloud_encrypted = 1,
                 cloud_key_ver = ?4,
                 cloud_synced_ts = ?5,
                 cloud_excluded = 0,
                 cloud_upload_fail_count = 0,
                 cloud_upload_next_retry_ts = 0
             WHERE sha256 = ?1",
            params![sha256, cloud_provider, cloud_file_id, safe_ver, effective_synced_ts],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub fn clear_media_cloud_links(&self, sha256s: &[String]) -> Result<usize> {
        if sha256s.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut affected = 0usize;
        {
            let mut stmt = tx.prepare(
                "UPDATE media_objects
                 SET cloud_provider = NULL,
                     cloud_file_id = NULL,
                     cloud_synced_ts = NULL,
                     cloud_upload_fail_count = 0,
                     cloud_upload_next_retry_ts = 0
                 WHERE sha256 = ?1",
            )?;
            for sha in sha256s {
                affected += stmt.execute(params![sha])?;
            }
        }
        tx.commit()?;
        Ok(affected)
    }

    /// Resets stale cloud file links and/or delta sync cursors when remote Google Drive vault
    /// folders (`Teza Vault/<uid>/{blobs,history}`) were newly recreated after deletion/trashing.
    pub fn reset_gdrive_sync_state_for_vault_recovery(
        &self,
        reset_media_links: bool,
        reset_history_cursors: bool,
    ) -> Result<()> {
        if !reset_media_links && !reset_history_cursors {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        if reset_media_links {
            tx.execute(
                "UPDATE media_objects
                 SET cloud_provider = NULL,
                     cloud_file_id = NULL,
                     cloud_synced_ts = NULL,
                     cloud_upload_fail_count = 0,
                     cloud_upload_next_retry_ts = 0
                 WHERE cloud_file_id IS NOT NULL AND cloud_file_id != ''",
                [],
            )?;
            tx.execute("DELETE FROM gdrive_pending_cloud_deletes", [])?;
            tx.execute(
                "DELETE FROM media_objects
                 WHERE local_state = 0
                   AND (cloud_file_id IS NULL OR cloud_file_id = '')
                   AND NOT EXISTS(SELECT 1 FROM message_media WHERE sha256 = media_objects.sha256)
                   AND NOT EXISTS(SELECT 1 FROM media_objects m2 WHERE m2.thumb_sha256 = media_objects.sha256)",
                [],
            )?;
        }
        if reset_history_cursors {
            tx.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_history_sync_ts', '0')",
                [],
            )?;
            tx.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_mutation_sync_ts', '0')",
                [],
            )?;
            tx.execute("DELETE FROM gdrive_applied_deltas", [])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Clears Google Drive cloud links after user-initiated Cloud Storage Manager deletion and
    /// marks `cloud_excluded = 1` so auto-sync will not immediately re-upload the preserved local blob.
    pub fn mark_media_cloud_pruned(&self, sha256s: &[String]) -> Result<usize> {
        if sha256s.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut affected = 0usize;
        {
            let mut stmt = tx.prepare(
                "UPDATE media_objects
                 SET cloud_provider = NULL,
                     cloud_file_id = NULL,
                     cloud_synced_ts = NULL,
                     cloud_excluded = 1
                 WHERE sha256 = ?1",
            )?;
            let mut del_q = tx.prepare(
                "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
            )?;
            let mut del_orphan = tx.prepare(
                "DELETE FROM media_objects
                 WHERE sha256 = ?1
                   AND local_state = 0
                   AND NOT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                   AND NOT EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
            )?;
            for sha in sha256s {
                affected += stmt.execute(params![sha])?;
                let _ = del_q.execute(params![sha])?;
                let _ = del_orphan.execute(params![sha])?;
            }
        }
        tx.commit()?;
        Ok(affected)
    }

    pub fn compute_cloud_media_breakdown(&self) -> Result<CloudMediaBreakdown> {
        let breakdown = self.conn.query_row(
            r#"
            SELECT
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' AND LOWER(kind) IN ('image', 'photo', 'gif', 'sticker') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' AND LOWER(kind) = 'video' THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' AND LOWER(kind) IN ('voice', 'audio') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' AND LOWER(kind) NOT IN ('image', 'photo', 'gif', 'sticker', 'video', 'voice', 'audio') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND (cloud_file_id IS NULL OR cloud_file_id = '') AND cloud_excluded = 0 AND LOWER(kind) != 'thumb' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND (cloud_file_id IS NULL OR cloud_file_id = '') AND cloud_excluded = 0 AND LOWER(kind) != 'thumb' THEN size_bytes ELSE 0 END), 0)
            FROM media_objects
            "#,
            [],
            |r| {
                Ok(CloudMediaBreakdown {
                    total_bytes: r.get::<_, i64>(0)?.max(0) as u64,
                    total_count: r.get::<_, i64>(1)?.max(0) as u64,
                    images_bytes: r.get::<_, i64>(2)?.max(0) as u64,
                    videos_bytes: r.get::<_, i64>(3)?.max(0) as u64,
                    voice_bytes: r.get::<_, i64>(4)?.max(0) as u64,
                    files_bytes: r.get::<_, i64>(5)?.max(0) as u64,
                    pending_count: r.get::<_, i64>(6)?.max(0) as u64,
                    pending_bytes: r.get::<_, i64>(7)?.max(0) as u64,
                })
            },
        )?;
        Ok(breakdown)
    }

    fn decrypt_thread_name_opt(&self, thread_id: &str, enc_title: Option<String>) -> String {
        if let Some(raw) = enc_title {
            if let Ok(plain) = self.cipher.decrypt_or_legacy(&thread_aad(thread_id), &raw) {
                let trimmed = plain.trim();
                if !trimmed.is_empty() {
                    return trimmed.to_string();
                }
            }
        }
        thread_id.to_string()
    }

    pub fn list_cloud_usage_by_thread(&self) -> Result<Vec<GDriveThreadUsageDto>> {
        struct RawThreadUsageRow {
            thread_id: String,
            enc_title: Option<String>,
            total_bytes: i64,
            object_count: i64,
        }
        let mut stmt = self.conn.prepare(
            r#"
            SELECT
                sub.thread_id,
                t.title,
                COALESCE(SUM(sub.size_bytes), 0) AS total_bytes,
                COUNT(*) AS object_count
            FROM (
                SELECT DISTINCT mm.thread_id, mo.sha256, mo.size_bytes
                FROM message_media mm
                INNER JOIN media_objects mo ON mo.sha256 = mm.sha256
                WHERE mo.cloud_file_id IS NOT NULL
                  AND mo.cloud_file_id != ''
                  AND mm.thread_id != ''
                  AND mm.thread_id != '__url__'
            ) sub
            LEFT JOIN main.threads t ON t.id = sub.thread_id
            WHERE COALESCE(t.is_hidden, 0) = 0
            GROUP BY sub.thread_id
            ORDER BY total_bytes DESC, object_count DESC, sub.thread_id ASC
            "#,
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(RawThreadUsageRow {
                    thread_id: r.get(0)?,
                    enc_title: r.get(1)?,
                    total_bytes: r.get(2)?,
                    object_count: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut out = Vec::with_capacity(rows.len());
        for row in rows {
            let thread_name = self.decrypt_thread_name_opt(&row.thread_id, row.enc_title);
            out.push(GDriveThreadUsageDto {
                thread_id: row.thread_id,
                thread_name,
                total_bytes: row.total_bytes.max(0) as u64,
                object_count: row.object_count.max(0) as u64,
            });
        }
        Ok(out)
    }

    pub fn list_largest_cloud_items(&self, limit: usize) -> Result<Vec<GDriveCloudItemDto>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        struct RawCloudObjRow {
            sha256: String,
            cloud_file_id: String,
            kind: String,
            mime: String,
            size_bytes: i64,
            cloud_synced_ts: i64,
            local_state: i64,
        }
        struct RawRefRow {
            thread_id: String,
            msg_id: String,
            variant: String,
            enc_orig_name: Option<String>,
            enc_thread_title: Option<String>,
        }

        let mut stmt = self.conn.prepare(
            "SELECT mo.sha256, mo.cloud_file_id, mo.kind, mo.mime, mo.size_bytes,
                    COALESCE(mo.cloud_synced_ts, 0), mo.local_state
             FROM media_objects mo
             WHERE mo.cloud_file_id IS NOT NULL
               AND mo.cloud_file_id != ''
               AND (
                   NOT EXISTS (
                       SELECT 1
                       FROM message_media mm
                       INNER JOIN main.threads t ON t.id = mm.thread_id
                       WHERE mm.sha256 = mo.sha256
                         AND t.is_hidden != 0
                   )
                   OR EXISTS (
                       SELECT 1
                       FROM message_media mm
                       LEFT JOIN main.threads t ON t.id = mm.thread_id
                       WHERE mm.sha256 = mo.sha256
                         AND mm.thread_id != ''
                         AND mm.thread_id != '__url__'
                         AND COALESCE(t.is_hidden, 0) = 0
                   )
               )
             ORDER BY mo.size_bytes DESC, COALESCE(mo.cloud_synced_ts, 0) DESC, mo.sha256 ASC
             LIMIT ?1",
        )?;
        let objs = stmt
            .query_map(params![limit as i64], |r| {
                Ok(RawCloudObjRow {
                    sha256: r.get(0)?,
                    cloud_file_id: r.get(1)?,
                    kind: r.get(2)?,
                    mime: r.get(3)?,
                    size_bytes: r.get(4)?,
                    cloud_synced_ts: r.get(5)?,
                    local_state: r.get(6)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut ref_stmt = self.conn.prepare(
            "SELECT mm.thread_id, mm.msg_id, mm.variant, mm.original_name, t.title
             FROM message_media mm
             LEFT JOIN main.threads t ON t.id = mm.thread_id
             WHERE mm.sha256 = ?1
               AND COALESCE(t.is_hidden, 0) = 0
             ORDER BY CASE WHEN mm.thread_id = '__url__' THEN 1 ELSE 0 END,
                      CASE WHEN mm.original_name IS NOT NULL THEN 0 ELSE 1 END,
                      mm.updated_ts DESC
             LIMIT 1",
        )?;

        let mut out = Vec::with_capacity(objs.len());
        for obj in objs {
            let ref_row: Option<RawRefRow> = ref_stmt
                .query_row(params![&obj.sha256], |r| {
                    Ok(RawRefRow {
                        thread_id: r.get(0)?,
                        msg_id: r.get(1)?,
                        variant: r.get(2)?,
                        enc_orig_name: r.get(3)?,
                        enc_thread_title: r.get(4)?,
                    })
                })
                .optional()?;

            let (original_name, thread_id, thread_name, msg_id) = match ref_row {
                Some(r) => {
                    let aad = message_media_aad(&r.thread_id, &r.msg_id, &r.variant);
                    let orig_name = r
                        .enc_orig_name
                        .and_then(|s| self.cipher.decrypt_or_legacy(&aad, &s).ok())
                        .filter(|s| !s.trim().is_empty());
                    if r.thread_id == "__url__" || r.thread_id.is_empty() {
                        (orig_name, None, None, None)
                    } else {
                        let tname =
                            self.decrypt_thread_name_opt(&r.thread_id, r.enc_thread_title);
                        (orig_name, Some(r.thread_id), Some(tname), Some(r.msg_id))
                    }
                }
                None => (None, None, None, None),
            };

            out.push(GDriveCloudItemDto {
                sha256: obj.sha256,
                cloud_file_id: obj.cloud_file_id,
                kind: obj.kind,
                mime: obj.mime,
                size_bytes: obj.size_bytes.max(0) as u64,
                original_name,
                thread_id,
                thread_name,
                msg_id,
                cloud_synced_ts: obj.cloud_synced_ts,
                local_state: obj.local_state,
            });
        }
        Ok(out)
    }

    pub fn list_cloud_items_by_sha256s(
        &self,
        sha256s: &[String],
    ) -> Result<Vec<(String, String, u64)>> {
        if sha256s.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT sha256, cloud_file_id, size_bytes
             FROM media_objects
             WHERE sha256 = ?1 AND cloud_file_id IS NOT NULL AND cloud_file_id != ''
             LIMIT 1",
        )?;
        let mut seen = std::collections::HashSet::new();
        let mut out = Vec::new();
        for sha in sha256s {
            if !seen.insert(sha.as_str()) {
                continue;
            }
            let row: Option<(String, String, i64)> = stmt
                .query_row(params![sha], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;
            if let Some((s, cid, sz)) = row {
                out.push((s, cid, sz.max(0) as u64));
            }
        }
        Ok(out)
    }

    pub fn list_cloud_items_exclusive_to_thread(
        &self,
        thread_id: &str,
    ) -> Result<Vec<(String, String, u64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT DISTINCT mo.sha256, mo.cloud_file_id, mo.size_bytes
             FROM media_objects mo
             INNER JOIN message_media mm ON mm.sha256 = mo.sha256
             WHERE mm.thread_id = ?1
               AND mo.cloud_file_id IS NOT NULL
               AND mo.cloud_file_id != ''
               AND NOT EXISTS (
                   SELECT 1 FROM message_media mm2
                   WHERE mm2.sha256 = mo.sha256
                     AND mm2.thread_id != ?1
                     AND mm2.thread_id != '__url__'
               )
             ORDER BY mo.size_bytes DESC, mo.sha256 ASC",
        )?;
        let rows = stmt
            .query_map(params![thread_id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.max(0) as u64,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn list_cloud_items_older_than(
        &self,
        cutoff_ts_ms: i64,
    ) -> Result<Vec<(String, String, u64)>> {
        let mut stmt = self.conn.prepare(
            "SELECT sha256, cloud_file_id, size_bytes
             FROM media_objects
             WHERE cloud_file_id IS NOT NULL
               AND cloud_file_id != ''
               AND cloud_synced_ts IS NOT NULL
               AND cloud_synced_ts < ?1
             ORDER BY cloud_synced_ts ASC, sha256 ASC",
        )?;
        let rows = stmt
            .query_map(params![cutoff_ts_ms], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?.max(0) as u64,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn is_delta_applied(&self, delta_file_id: &str) -> Result<bool> {
        let exists: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM gdrive_applied_deltas WHERE delta_file_id = ?1)",
            params![delta_file_id],
            |r| r.get(0),
        )?;
        Ok(exists)
    }

    pub fn mark_delta_applied(&self, delta_file_id: &str, applied_ts: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO gdrive_applied_deltas (delta_file_id, applied_ts)
             VALUES (?1, ?2)",
            params![delta_file_id, applied_ts],
        )?;
        Ok(())
    }

    pub fn get_gdrive_last_sync_ts(&self) -> Result<Option<i64>> {
        let val: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_sync_ts' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(val.and_then(|s| s.parse::<i64>().ok()))
    }

    pub fn set_gdrive_last_sync_ts(&self, ts: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_sync_ts', ?1)",
            params![ts.to_string()],
        )?;
        Ok(())
    }

    pub fn get_gdrive_last_history_sync_ts(&self) -> Result<Option<i64>> {
        let val: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_history_sync_ts' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(val.and_then(|s| s.parse::<i64>().ok()))
    }

    pub fn set_gdrive_last_history_sync_ts(&self, ts: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_history_sync_ts', ?1)",
            params![ts.to_string()],
        )?;
        Ok(())
    }

    pub fn get_gdrive_last_mutation_sync_ts(&self) -> Result<Option<i64>> {
        let val: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_mutation_sync_ts' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        Ok(val.and_then(|s| s.parse::<i64>().ok()))
    }

    pub fn set_gdrive_last_mutation_sync_ts(&self, ts: i64) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('gdrive_last_mutation_sync_ts', ?1)",
            params![ts.to_string()],
        )?;
        Ok(())
    }

    pub fn export_history_delta_since(
        &self,
        uid: &str,
        device_id: &str,
        since_ts: i64,
        limit_msgs: usize,
    ) -> Result<HistoryDeltaBatch> {
        self.export_history_delta_since_with_mutation_cursor(
            uid,
            device_id,
            since_ts,
            since_ts,
            limit_msgs,
        )
    }

    pub fn export_history_delta_since_with_mutation_cursor(
        &self,
        uid: &str,
        device_id: &str,
        since_ts: i64,
        since_mutation_ts: i64,
        limit_msgs: usize,
    ) -> Result<HistoryDeltaBatch> {
        const HISTORY_CLOUD_MEDIA_BATCH_LIMIT: usize = 2000;
        const HISTORY_TOMBSTONE_BATCH_LIMIT: usize = 2000;

        let exported_ts = chrono::Utc::now().timestamp_millis();

        // 1A. Export new/unexported messages ordered by server-clock `ts >= since_ts`,
        // excluding already-expired disappearing messages.
        let (mut messages, messages_truncated) = if limit_msgs == 0 {
            let has_any: bool = self.conn.query_row(
                "SELECT EXISTS(
                     SELECT 1 FROM messages
                     WHERE ts >= ?1
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 )",
                params![since_ts, exported_ts],
                |r| r.get(0),
            )?;
            (Vec::new(), has_any)
        } else {
            let probe_limit = limit_msgs.saturating_add(1) as i64;
            let mut msgs = self.query_messages(
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                 FROM messages
                 WHERE ts >= ?1
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 ORDER BY ts ASC, thread_id ASC, msg_id ASC
                 LIMIT ?3",
                params![since_ts, exported_ts, probe_limit],
            )?;
            let hit_limit = msgs.len() > limit_msgs;
            if hit_limit {
                msgs.truncate(limit_msgs);
                if let Some(boundary_ts) = msgs.last().map(|m| m.ts) {
                    let mut existing_at_boundary: std::collections::HashSet<(String, String)> =
                        msgs.iter()
                            .filter(|m| m.ts == boundary_ts)
                            .map(|m| (m.thread_id.clone(), m.msg_id.clone()))
                            .collect();
                    let tie_msgs = self.query_messages(
                        "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                         FROM messages
                         WHERE ts = ?1
                           AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                         ORDER BY thread_id ASC, msg_id ASC",
                        params![boundary_ts, exported_ts],
                    )?;
                    for tm in tie_msgs {
                        if existing_at_boundary.insert((tm.thread_id.clone(), tm.msg_id.clone())) {
                            msgs.push(tm);
                        }
                    }
                    let has_more_after_boundary: bool = self.conn.query_row(
                        "SELECT EXISTS(
                             SELECT 1 FROM messages
                             WHERE ts > ?1
                               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                         )",
                        params![boundary_ts, exported_ts],
                        |r| r.get(0),
                    )?;
                    (msgs, has_more_after_boundary)
                } else {
                    (msgs, false)
                }
            } else {
                (msgs, false)
            }
        };

        let max_message_ts_cursor = messages.iter().map(|m| m.ts).max();
        let mut seen_msg_keys: std::collections::HashSet<(String, String)> = messages
            .iter()
            .map(|m| (m.thread_id.clone(), m.msg_id.clone()))
            .collect();

        // 1B. Export mutated existing messages (e.g. recalls, pins, reactions, poll updates)
        // whose `updated_ts > 0 AND updated_ts >= since_mutation_ts`, independent of original `ts`.
        let (mut_msgs_max_ts, mut_msgs_truncated) = if limit_msgs == 0 {
            let has_any: bool = self.conn.query_row(
                "SELECT EXISTS(
                     SELECT 1 FROM messages
                     WHERE updated_ts > 0
                       AND updated_ts >= ?1
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 )",
                params![since_mutation_ts, exported_ts],
                |r| r.get(0),
            )?;
            (None, has_any)
        } else {
            let probe_limit = limit_msgs.saturating_add(1) as i64;
            let mut stmt = self.conn.prepare(
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing,
                        is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name,
                        cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url,
                        reaction_actors_json, text_styles_json, ttl_ms, updated_ts
                 FROM messages
                 WHERE updated_ts > 0
                   AND updated_ts >= ?1
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 ORDER BY updated_ts ASC, thread_id ASC, msg_id ASC
                 LIMIT ?3",
            )?;
            let mut mut_rows: Vec<(MessageDto, i64)> = {
                let mut rows = stmt.query(params![since_mutation_ts, exported_ts, probe_limit])?;
                let mut out = Vec::new();
                while let Some(row) = rows.next()? {
                    let dto = self.decrypt_raw_message_tuple(row)?;
                    let upd_ts: i64 = row.get(23)?;
                    out.push((dto, upd_ts));
                }
                out
            };
            let hit_limit = mut_rows.len() > limit_msgs;
            let truncated = if hit_limit {
                mut_rows.truncate(limit_msgs);
                if let Some(boundary_upd) = mut_rows.last().map(|(_, u)| *u) {
                    let mut existing_at_boundary: std::collections::HashSet<(String, String)> =
                        mut_rows
                            .iter()
                            .filter(|(_, u)| *u == boundary_upd)
                            .map(|(m, _)| (m.thread_id.clone(), m.msg_id.clone()))
                            .collect();
                    let mut tie_stmt = self.conn.prepare(
                        "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing,
                                is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name,
                                cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url,
                                reaction_actors_json, text_styles_json, ttl_ms, updated_ts
                         FROM messages
                         WHERE updated_ts = ?1
                           AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                         ORDER BY thread_id ASC, msg_id ASC",
                    )?;
                    let mut tie_rows = tie_stmt.query(params![boundary_upd, exported_ts])?;
                    while let Some(row) = tie_rows.next()? {
                        let dto = self.decrypt_raw_message_tuple(row)?;
                        let upd_ts: i64 = row.get(23)?;
                        if existing_at_boundary.insert((dto.thread_id.clone(), dto.msg_id.clone())) {
                            mut_rows.push((dto, upd_ts));
                        }
                    }
                    self.conn.query_row(
                        "SELECT EXISTS(
                             SELECT 1 FROM messages
                             WHERE updated_ts > ?1
                               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                         )",
                        params![boundary_upd, exported_ts],
                        |r| r.get(0),
                    )?
                } else {
                    false
                }
            } else {
                false
            };
            let max_upd = mut_rows.iter().map(|(_, u)| *u).max();
            for (dto, _) in mut_rows {
                if seen_msg_keys.insert((dto.thread_id.clone(), dto.msg_id.clone())) {
                    messages.push(dto);
                }
            }
            (max_upd, truncated)
        };

        // 1C. Export local message deletion tombstones (`gdrive_deleted_messages`).
        let mut del_msg_stmt = self.conn.prepare(
            "SELECT thread_id, msg_id, deleted_ts, local_mutation_ts
             FROM gdrive_deleted_messages
             WHERE local_mutation_ts > 0 AND local_mutation_ts >= ?1
             ORDER BY local_mutation_ts ASC, thread_id ASC, msg_id ASC
             LIMIT ?2",
        )?;
        let mut del_msg_rows: Vec<(HistoryDeletedMessageTombstone, i64)> = del_msg_stmt
            .query_map(
                params![since_mutation_ts, (HISTORY_TOMBSTONE_BATCH_LIMIT + 1) as i64],
                |r| {
                    Ok((
                        HistoryDeletedMessageTombstone {
                            thread_id: r.get(0)?,
                            msg_id: r.get(1)?,
                            deleted_ts: r.get(2)?,
                        },
                        r.get::<_, i64>(3)?,
                    ))
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut del_msgs_truncated = false;
        if del_msg_rows.len() > HISTORY_TOMBSTONE_BATCH_LIMIT {
            del_msg_rows.truncate(HISTORY_TOMBSTONE_BATCH_LIMIT);
            if let Some(boundary_dm) = del_msg_rows.last().map(|(_, m)| *m) {
                let mut existing_dm: std::collections::HashSet<(String, String)> = del_msg_rows
                    .iter()
                    .filter(|(_, m)| *m == boundary_dm)
                    .map(|(t, _)| (t.thread_id.clone(), t.msg_id.clone()))
                    .collect();
                let mut tie_stmt = self.conn.prepare(
                    "SELECT thread_id, msg_id, deleted_ts, local_mutation_ts
                     FROM gdrive_deleted_messages
                     WHERE local_mutation_ts = ?1
                     ORDER BY thread_id ASC, msg_id ASC",
                )?;
                let tie_rows = tie_stmt
                    .query_map(params![boundary_dm], |r| {
                        Ok((
                            HistoryDeletedMessageTombstone {
                                thread_id: r.get(0)?,
                                msg_id: r.get(1)?,
                                deleted_ts: r.get(2)?,
                            },
                            r.get::<_, i64>(3)?,
                        ))
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for (tomb, mut_ts) in tie_rows {
                    if existing_dm.insert((tomb.thread_id.clone(), tomb.msg_id.clone())) {
                        del_msg_rows.push((tomb, mut_ts));
                    }
                }
                del_msgs_truncated = self.conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE local_mutation_ts > ?1)",
                    params![boundary_dm],
                    |r| r.get(0),
                )?;
            }
        }
        let del_msgs_max_ts = del_msg_rows.iter().map(|(_, m)| *m).max();
        let deleted_messages: Vec<HistoryDeletedMessageTombstone> =
            del_msg_rows.into_iter().map(|(t, _)| t).collect();

        // 1D. Export local thread deletion tombstones (`gdrive_deleted_threads`).
        let mut del_thr_stmt = self.conn.prepare(
            "SELECT thread_id, deleted_ts, local_mutation_ts
             FROM gdrive_deleted_threads
             WHERE local_mutation_ts > 0 AND local_mutation_ts >= ?1
             ORDER BY local_mutation_ts ASC, thread_id ASC
             LIMIT ?2",
        )?;
        let mut del_thr_rows: Vec<(HistoryDeletedThreadTombstone, i64)> = del_thr_stmt
            .query_map(
                params![since_mutation_ts, (HISTORY_TOMBSTONE_BATCH_LIMIT + 1) as i64],
                |r| {
                    Ok((
                        HistoryDeletedThreadTombstone {
                            thread_id: r.get(0)?,
                            deleted_ts: r.get(1)?,
                        },
                        r.get::<_, i64>(2)?,
                    ))
                },
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut del_threads_truncated = false;
        if del_thr_rows.len() > HISTORY_TOMBSTONE_BATCH_LIMIT {
            del_thr_rows.truncate(HISTORY_TOMBSTONE_BATCH_LIMIT);
            if let Some(boundary_dt) = del_thr_rows.last().map(|(_, m)| *m) {
                let mut existing_dt: std::collections::HashSet<String> = del_thr_rows
                    .iter()
                    .filter(|(_, m)| *m == boundary_dt)
                    .map(|(t, _)| t.thread_id.clone())
                    .collect();
                let mut tie_stmt = self.conn.prepare(
                    "SELECT thread_id, deleted_ts, local_mutation_ts
                     FROM gdrive_deleted_threads
                     WHERE local_mutation_ts = ?1
                     ORDER BY thread_id ASC",
                )?;
                let tie_rows = tie_stmt
                    .query_map(params![boundary_dt], |r| {
                        Ok((
                            HistoryDeletedThreadTombstone {
                                thread_id: r.get(0)?,
                                deleted_ts: r.get(1)?,
                            },
                            r.get::<_, i64>(2)?,
                        ))
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for (tomb, mut_ts) in tie_rows {
                    if existing_dt.insert(tomb.thread_id.clone()) {
                        del_thr_rows.push((tomb, mut_ts));
                    }
                }
                del_threads_truncated = self.conn.query_row(
                    "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_threads WHERE local_mutation_ts > ?1)",
                    params![boundary_dt],
                    |r| r.get(0),
                )?;
            }
        }
        let del_threads_max_ts = del_thr_rows.iter().map(|(_, m)| *m).max();
        let deleted_threads: Vec<HistoryDeletedThreadTombstone> =
            del_thr_rows.into_iter().map(|(t, _)| t).collect();

        let mutations_truncated = mut_msgs_truncated || del_msgs_truncated || del_threads_truncated;
        let max_mutation_ts_cursor = if mutations_truncated {
            let mut cap: Option<i64> = None;
            for (trunc, max_opt) in [
                (mut_msgs_truncated, mut_msgs_max_ts),
                (del_msgs_truncated, del_msgs_max_ts),
                (del_threads_truncated, del_threads_max_ts),
            ] {
                if trunc {
                    if let Some(v) = max_opt {
                        cap = Some(cap.map_or(v, |c| c.min(v)));
                    }
                }
            }
            cap.or_else(|| {
                [mut_msgs_max_ts, del_msgs_max_ts, del_threads_max_ts]
                    .into_iter()
                    .flatten()
                    .max()
            })
        } else {
            [mut_msgs_max_ts, del_msgs_max_ts, del_threads_max_ts]
                .into_iter()
                .flatten()
                .max()
        };

        let msg_thread_ids: std::collections::HashSet<&str> =
            messages.iter().map(|m| m.thread_id.as_str()).collect();
        let all_threads = self.list_threads(FolderFilter::All)?;
        let threads = if since_ts <= 0 {
            all_threads
        } else {
            all_threads
                .into_iter()
                .filter(|t| {
                    t.last_ts >= since_ts
                        || t.last_read_in_ts >= since_ts
                        || t.peer_read_ts >= since_ts
                        || msg_thread_ids.contains(t.id.as_str())
                })
                .collect()
        };

        let folders = self.list_chat_folders()?;
        let mut thread_folders = Vec::new();
        for f in &folders {
            for tid in &f.thread_ids {
                thread_folders.push((f.id.clone(), tid.clone()));
            }
        }

        // Export cached translations for exported messages (re-encrypted on target device)
        let mut translations = Vec::new();
        if !messages.is_empty() {
            struct RawTrRow {
                target_lang: String,
                provider: String,
                enc_translated: String,
                detected_source_lang: Option<String>,
                skipped: i64,
                updated_at: i64,
            }
            let mut tr_stmt = self.conn.prepare(
                "SELECT target_lang, provider, translated_text, detected_source_lang, skipped, updated_at
                 FROM message_translations
                 WHERE msg_id = ?1",
            )?;
            let mut seen_msg_ids = std::collections::HashSet::new();
            for m in &messages {
                if m.is_recalled || !seen_msg_ids.insert(m.msg_id.as_str()) {
                    continue;
                }
                let rows = tr_stmt
                    .query_map(params![&m.msg_id], |r| {
                        Ok(RawTrRow {
                            target_lang: r.get(0)?,
                            provider: r.get(1)?,
                            enc_translated: r.get(2)?,
                            detected_source_lang: r.get(3)?,
                            skipped: r.get(4)?,
                            updated_at: r.get(5)?,
                        })
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for r in rows {
                    if let Ok(plain) = self
                        .cipher
                        .decrypt_str(&translation_aad(&m.msg_id, &r.target_lang), &r.enc_translated)
                    {
                        translations.push(HistoryTranslationRecord {
                            msg_id: m.msg_id.clone(),
                            target_lang: r.target_lang,
                            provider: r.provider,
                            translated_text: plain,
                            detected_source_lang: r.detected_source_lang,
                            skipped: r.skipped != 0,
                            updated_at: r.updated_at,
                        });
                    }
                }
            }
        }

        // Export cloud-synced media links ordered deterministically by MAX(cloud_synced_ts, updated_ts),
        // including sibling tie rows at the boundary millisecond whenever hitting the batch cap.
        struct RawCloudLinkRow {
            thread_id: String,
            msg_id: String,
            variant: String,
            url_hash: String,
            sha256: String,
            enc_orig_name: Option<String>,
            kind: String,
            mime: String,
            size_bytes: i64,
            cloud_provider: Option<String>,
            cloud_file_id: String,
            cloud_key_ver: i32,
            cloud_synced_ts: i64,
            cursor_ts: i64,
        }
        let decode_cm_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<RawCloudLinkRow> {
            Ok(RawCloudLinkRow {
                thread_id: r.get(0)?,
                msg_id: r.get(1)?,
                variant: r.get(2)?,
                url_hash: r.get(3)?,
                sha256: r.get(4)?,
                enc_orig_name: r.get(5)?,
                kind: r.get(6)?,
                mime: r.get(7)?,
                size_bytes: r.get(8)?,
                cloud_provider: r.get(9)?,
                cloud_file_id: r.get(10)?,
                cloud_key_ver: r.get(11)?,
                cloud_synced_ts: r.get(12)?,
                cursor_ts: r.get(13)?,
            })
        };
        let mut cm_stmt = self.conn.prepare(
            "SELECT mm.thread_id, mm.msg_id, mm.variant, mm.url_hash, mo.sha256, mm.original_name,
                    mo.kind, mo.mime, mo.size_bytes, mo.cloud_provider, mo.cloud_file_id,
                    mo.cloud_key_ver, COALESCE(mo.cloud_synced_ts, 0),
                    MAX(COALESCE(mo.cloud_synced_ts, 0), mm.updated_ts) AS cursor_ts
             FROM message_media mm
             INNER JOIN media_objects mo ON mo.sha256 = mm.sha256
             WHERE mo.cloud_file_id IS NOT NULL
               AND mo.cloud_file_id != ''
               AND MAX(COALESCE(mo.cloud_synced_ts, 0), mm.updated_ts) >= ?1
             ORDER BY cursor_ts ASC, mm.thread_id ASC, mm.msg_id ASC, mm.variant ASC
             LIMIT ?2",
        )?;
        let mut cm_rows = cm_stmt
            .query_map(
                params![since_mutation_ts, (HISTORY_CLOUD_MEDIA_BATCH_LIMIT + 1) as i64],
                decode_cm_row,
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        let mut cloud_media_truncated = false;
        if cm_rows.len() > HISTORY_CLOUD_MEDIA_BATCH_LIMIT {
            cm_rows.truncate(HISTORY_CLOUD_MEDIA_BATCH_LIMIT);
            if let Some(boundary_cm_ts) = cm_rows.last().map(|r| r.cursor_ts) {
                let mut existing_cm: std::collections::HashSet<(String, String, String)> = cm_rows
                    .iter()
                    .filter(|r| r.cursor_ts == boundary_cm_ts)
                    .map(|r| (r.thread_id.clone(), r.msg_id.clone(), r.variant.clone()))
                    .collect();
                let mut tie_stmt = self.conn.prepare(
                    "SELECT mm.thread_id, mm.msg_id, mm.variant, mm.url_hash, mo.sha256, mm.original_name,
                            mo.kind, mo.mime, mo.size_bytes, mo.cloud_provider, mo.cloud_file_id,
                            mo.cloud_key_ver, COALESCE(mo.cloud_synced_ts, 0),
                            MAX(COALESCE(mo.cloud_synced_ts, 0), mm.updated_ts) AS cursor_ts
                     FROM message_media mm
                     INNER JOIN media_objects mo ON mo.sha256 = mm.sha256
                     WHERE mo.cloud_file_id IS NOT NULL
                       AND mo.cloud_file_id != ''
                       AND MAX(COALESCE(mo.cloud_synced_ts, 0), mm.updated_ts) = ?1
                     ORDER BY mm.thread_id ASC, mm.msg_id ASC, mm.variant ASC",
                )?;
                let tie_rows = tie_stmt
                    .query_map(params![boundary_cm_ts], decode_cm_row)?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for tr in tie_rows {
                    if existing_cm.insert((
                        tr.thread_id.clone(),
                        tr.msg_id.clone(),
                        tr.variant.clone(),
                    )) {
                        cm_rows.push(tr);
                    }
                }
                cloud_media_truncated = self.conn.query_row(
                    "SELECT EXISTS(
                         SELECT 1
                         FROM message_media mm
                         INNER JOIN media_objects mo ON mo.sha256 = mm.sha256
                         WHERE mo.cloud_file_id IS NOT NULL
                           AND mo.cloud_file_id != ''
                           AND MAX(COALESCE(mo.cloud_synced_ts, 0), mm.updated_ts) > ?1
                     )",
                    params![boundary_cm_ts],
                    |r| r.get(0),
                )?;
            }
        }

        let max_cloud_media_cursor_ts = cm_rows.iter().map(|r| r.cursor_ts).max();
        let mut cloud_media = Vec::with_capacity(cm_rows.len());
        for r in cm_rows {
            let aad = message_media_aad(&r.thread_id, &r.msg_id, &r.variant);
            let original_name = r
                .enc_orig_name
                .and_then(|s| self.cipher.decrypt_or_legacy(&aad, &s).ok());
            cloud_media.push(HistoryCloudMediaRecord {
                thread_id: r.thread_id,
                msg_id: r.msg_id,
                variant: r.variant,
                url_hash: r.url_hash,
                sha256: r.sha256,
                kind: r.kind,
                mime: r.mime,
                size_bytes: r.size_bytes.max(0) as u64,
                original_name,
                cloud_provider: r.cloud_provider.unwrap_or_else(|| "gdrive".to_string()),
                cloud_file_id: r.cloud_file_id,
                cloud_key_ver: r.cloud_key_ver,
                cloud_synced_ts: r.cloud_synced_ts,
            });
        }

        Ok(HistoryDeltaBatch {
            version: HistoryDeltaBatch::CURRENT_VERSION,
            uid: uid.to_string(),
            device_id: device_id.to_string(),
            exported_ts,
            threads,
            messages,
            folders,
            thread_folders,
            translations,
            cloud_media,
            deleted_messages,
            deleted_threads,
            messages_truncated,
            cloud_media_truncated,
            mutations_truncated,
            max_message_ts_cursor,
            max_cloud_media_cursor_ts,
            max_mutation_ts_cursor,
        })
    }

    pub fn import_history_delta_idempotent(&self, batch: &HistoryDeltaBatch) -> Result<usize> {
        Ok(self.import_history_delta_idempotent_detailed(batch)?.applied_messages)
    }

    pub fn import_history_delta_idempotent_detailed(
        &self,
        batch: &HistoryDeltaBatch,
    ) -> Result<HistoryDeltaImportReport> {
        let tx = self.conn.unchecked_transaction()?;
        let mut report = HistoryDeltaImportReport::default();

        // 0A. Apply thread deletion tombstones first (with `local_mutation_ts = 0` to prevent re-export ping-pong).
        for dt in &batch.deleted_threads {
            let tid = dt.thread_id.trim();
            if tid.is_empty() {
                continue;
            }
            let del_ts = normalize_ts_ms(dt.deleted_ts);
            tx.execute(
                "INSERT INTO gdrive_deleted_threads (thread_id, deleted_ts, local_mutation_ts)
                 VALUES (?1, ?2, 0)
                 ON CONFLICT(thread_id) DO UPDATE SET
                     deleted_ts = MAX(gdrive_deleted_threads.deleted_ts, excluded.deleted_ts)",
                params![tid, del_ts],
            )?;
            if del_ts > 0 {
                tx.execute(
                    "INSERT INTO thread_clear_watermarks (thread_id, cleared_before_ts)
                     VALUES (?1, ?2)
                     ON CONFLICT(thread_id) DO UPDATE SET
                         cleared_before_ts = MAX(thread_clear_watermarks.cleared_before_ts, excluded.cleared_before_ts)",
                    params![tid, del_ts],
                )?;
            }

            // Collect & remove messages belonging to this thread up to `del_ts`.
            let doomed_msg_ids: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT msg_id FROM messages WHERE thread_id = ?1 AND ts <= ?2",
                )?;
                let out = stmt
                    .query_map(params![tid, del_ts], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out
            };
            let mut shas_to_check: Vec<String> = Vec::new();
            for mid in &doomed_msg_ids {
                tx.execute(
                    "DELETE FROM message_translations
                     WHERE msg_id = ?1
                       AND msg_id NOT IN (SELECT msg_id FROM messages WHERE thread_id != ?2)",
                    params![mid, tid],
                )?;
                let mut mstmt = tx.prepare(
                    "SELECT DISTINCT sha256 FROM message_media
                     WHERE thread_id = ?1 AND msg_id = ?2 AND sha256 IS NOT NULL AND sha256 != ''",
                )?;
                let mshas = mstmt
                    .query_map(params![tid, mid], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                shas_to_check.extend(mshas);
                tx.execute(
                    "DELETE FROM message_media WHERE thread_id = ?1 AND msg_id = ?2",
                    params![tid, mid],
                )?;
                fts_delete_row_in_tx(&tx, tid, mid)?;
                tx.execute(
                    "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
                    params![tid, mid],
                )?;
            }
            if !shas_to_check.is_empty() {
                shas_to_check.sort();
                shas_to_check.dedup();
                let orphans = Self::cleanup_orphaned_media_for_shas_in_tx(
                    &tx,
                    shas_to_check,
                    Some("remote_thread_deleted"),
                )?;
                report.orphaned_local_paths.extend(orphans);
            }

            let has_newer_msgs: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE thread_id = ?1)",
                params![tid],
                |r| r.get(0),
            )?;
            let cur_last_ts: Option<i64> = tx
                .query_row(
                    "SELECT last_ts FROM threads WHERE id = ?1 LIMIT 1",
                    params![tid],
                    |r| r.get(0),
                )
                .optional()?;
            if !has_newer_msgs && cur_last_ts.is_none_or(|lt| lt <= del_ts) {
                // Also remove any lingering thread media refs if messages table was already empty
                let extra_shas: Vec<String> = {
                    let mut stmt = tx.prepare(
                        "SELECT DISTINCT sha256 FROM message_media
                         WHERE thread_id = ?1 AND sha256 IS NOT NULL AND sha256 != ''",
                    )?;
                    let out = stmt
                        .query_map(params![tid], |r| r.get::<_, String>(0))?
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    out
                };
                if !extra_shas.is_empty() {
                    tx.execute("DELETE FROM message_media WHERE thread_id = ?1", params![tid])?;
                    let orphans = Self::cleanup_orphaned_media_for_shas_in_tx(
                        &tx,
                        extra_shas,
                        Some("remote_thread_deleted"),
                    )?;
                    report.orphaned_local_paths.extend(orphans);
                }
                let deleted_t = tx.execute("DELETE FROM threads WHERE id = ?1", params![tid])?;
                let remote_sched_ids: Vec<String> = {
                    let mut stmt = tx.prepare(
                        "SELECT id FROM scheduled_messages
                         WHERE thread_id = ?1 AND status IN ('pending', 'missed')",
                    )?;
                    let out = stmt
                        .query_map(params![tid], |r| r.get::<_, String>(0))?
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    out
                };
                if !remote_sched_ids.is_empty() {
                    let now_ms = Utc::now().timestamp_millis();
                    for sid in remote_sched_ids {
                        let aad = sched_aad(&sid);
                        let enc_err =
                            self.cipher.encrypt_str(&aad, "Hội thoại đã bị xóa từ thiết bị khác")?;
                        tx.execute(
                            "UPDATE scheduled_messages
                             SET status = 'cancelled',
                                 next_attempt_ts = NULL,
                                 bypass_misfire = 0,
                                 last_error = ?2,
                                 updated_at = ?3
                             WHERE id = ?1",
                            params![sid, enc_err, now_ms],
                        )?;
                    }
                }
                if deleted_t > 0 || !doomed_msg_ids.is_empty() {
                    report.deleted_threads += 1;
                    if !report.deleted_thread_ids.iter().any(|id| id == tid) {
                        report.deleted_thread_ids.push(tid.to_string());
                    }
                }
                fts_delete_thread_in_tx(&tx, tid)?;

                // Scrub thread from local chat_folders
                let folder_rows: Vec<(String, String)> = {
                    let mut stmt = tx.prepare("SELECT id, config_json FROM chat_folders")?;
                    let out = stmt
                        .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    out
                };
                for (fid, enc_json) in folder_rows {
                    let aad = folder_aad(&fid);
                    if let Ok(raw_json) = self.cipher.decrypt_str(&aad, &enc_json) {
                        if let Ok(mut dto) = serde_json::from_str::<ChatFolderDto>(&raw_json) {
                            let prev_inc = dto.thread_ids.len();
                            let prev_exc = dto.excluded_thread_ids.len();
                            dto.thread_ids.retain(|id| id != tid);
                            dto.excluded_thread_ids.retain(|id| id != tid);
                            if dto.thread_ids.len() != prev_inc
                                || dto.excluded_thread_ids.len() != prev_exc
                            {
                                let updated_json = serde_json::to_string(&dto)?;
                                let updated_enc = self.cipher.encrypt_str(&aad, &updated_json)?;
                                tx.execute(
                                    "UPDATE chat_folders SET config_json = ?2 WHERE id = ?1",
                                    params![fid, updated_enc],
                                )?;
                            }
                        }
                    }
                }
            }
        }

        // 0B. Apply message deletion tombstones (with `local_mutation_ts = 0` to prevent re-export ping-pong).
        let mut deleted_msg_threads: std::collections::HashSet<String> =
            std::collections::HashSet::new();
        for dm in &batch.deleted_messages {
            let tid = dm.thread_id.trim();
            let mid = dm.msg_id.trim();
            if tid.is_empty() || mid.is_empty() {
                continue;
            }
            let del_ts = normalize_ts_ms(dm.deleted_ts);
            tx.execute(
                "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts)
                 VALUES (?1, ?2, ?3, 0)
                 ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                     deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts)",
                params![tid, mid, del_ts],
            )?;
            let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                &tx,
                tid,
                mid,
                Some("remote_msg_deleted"),
            )?;
            report.orphaned_local_paths.extend(orphans);
            fts_delete_row_in_tx(&tx, tid, mid)?;
            let del_cnt = tx.execute(
                "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
                params![tid, mid],
            )?;
            tx.execute(
                "DELETE FROM message_translations WHERE msg_id = ?1",
                params![mid],
            )?;
            deleted_msg_threads.insert(tid.to_string());
            if del_cnt > 0 {
                report.deleted_messages += 1;
            }
        }

        // 1. Upsert threads without regressing newer local timestamps, previews, or read watermarks,
        // and without resurrecting threads covered by a deletion tombstone.
        for t in &batch.threads {
            let last_ts = normalize_ts_ms(t.last_ts);
            let tombstoned_ts: Option<i64> = tx
                .query_row(
                    "SELECT deleted_ts FROM gdrive_deleted_threads WHERE thread_id = ?1 LIMIT 1",
                    params![&t.id],
                    |r| r.get(0),
                )
                .optional()?;
            if tombstoned_ts.is_some_and(|del_ts| del_ts >= last_ts) {
                continue;
            }
            let kind_str = match t.kind {
                ThreadKind::Direct => "direct",
                ThreadKind::Group => "group",
                ThreadKind::Cloud => "cloud",
            };
            let aad = thread_aad(&t.id);
            let clean_alias = t.alias.trim();
            let clean_orig = t.original_name.trim();
            let clean_title = t.title.trim();
            let effective_title = if !clean_alias.is_empty() {
                clean_alias
            } else if !clean_title.is_empty() {
                clean_title
            } else if !clean_orig.is_empty() {
                clean_orig
            } else {
                t.id.as_str()
            };
            let enc_title = self.cipher.encrypt_str(&aad, effective_title)?;
            let enc_original_name = self.cipher.encrypt_str(&aad, clean_orig)?;
            let enc_alias = self.cipher.encrypt_str(&aad, clean_alias)?;
            let enc_avatar = self.cipher.encrypt_str(&aad, &t.avatar)?;
            let enc_preview = self.cipher.encrypt_str(&aad, &t.last_preview)?;
            let title_fallback = (effective_title.is_empty() || effective_title == t.id) as i64;
            let orig_empty = clean_orig.is_empty() as i64;
            let alias_empty = clean_alias.is_empty() as i64;
            let avatar_empty = t.avatar.is_empty() as i64;
            let preview_empty = t.last_preview.is_empty() as i64;
            let last_read_in_ts = normalize_ts_ms(t.last_read_in_ts);
            let peer_read_ts = normalize_ts_ms(t.peer_read_ts);
            let muted_until_ts = normalize_ts_ms(t.muted_until_ts);

            tx.execute(
                r#"
                INSERT INTO threads (id, title, title_norm, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms)
                VALUES (?1, ?2, '', ?19, ?20, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?17, ?18, ?23)
                ON CONFLICT(id) DO UPDATE SET
                    title = CASE
                        WHEN ?22 = 0 THEN excluded.title
                        WHEN ?14 = 1 THEN threads.title
                        WHEN threads.alias != '' THEN threads.title
                        ELSE excluded.title
                    END,
                    title_norm = '',
                    original_name = CASE WHEN ?21 = 1 THEN threads.original_name ELSE excluded.original_name END,
                    alias = CASE WHEN ?22 = 1 THEN threads.alias ELSE excluded.alias END,
                    avatar = CASE WHEN ?15 = 1 THEN threads.avatar ELSE excluded.avatar END,
                    kind = excluded.kind,
                    last_preview = CASE
                        WHEN ?16 = 0 AND excluded.last_ts >= threads.last_ts THEN excluded.last_preview
                        ELSE threads.last_preview
                    END,
                    last_ts = MAX(threads.last_ts, excluded.last_ts),
                    unread_count = CASE
                        WHEN excluded.last_ts > threads.last_ts THEN excluded.unread_count
                        WHEN excluded.last_read_in_ts >= threads.last_ts AND threads.last_ts > 0 THEN 0
                        ELSE threads.unread_count
                    END,
                    is_pinned = MAX(threads.is_pinned, excluded.is_pinned),
                    is_muted = MAX(threads.is_muted, excluded.is_muted),
                    last_read_in_ts = MAX(threads.last_read_in_ts, excluded.last_read_in_ts),
                    peer_read_ts = MAX(threads.peer_read_ts, excluded.peer_read_ts),
                    muted_until_ts = MAX(threads.muted_until_ts, excluded.muted_until_ts),
                    is_archived = MAX(threads.is_archived, excluded.is_archived),
                    is_hidden = MAX(threads.is_hidden, excluded.is_hidden),
                    is_low_priority = MAX(threads.is_low_priority, excluded.is_low_priority),
                    ttl_ms = CASE
                        WHEN excluded.ttl_ms > 0 THEN excluded.ttl_ms
                        ELSE threads.ttl_ms
                    END
                "#,
                params![
                    t.id,
                    enc_title,
                    enc_avatar,
                    kind_str,
                    enc_preview,
                    last_ts,
                    t.unread_count,
                    t.is_pinned as i64,
                    t.is_muted as i64,
                    last_read_in_ts,
                    peer_read_ts,
                    muted_until_ts,
                    t.is_archived as i64,
                    title_fallback,
                    avatar_empty,
                    preview_empty,
                    t.is_hidden as i64,
                    t.is_low_priority as i64,
                    enc_original_name,
                    enc_alias,
                    orig_empty,
                    alias_empty,
                    t.ttl_ms.max(0),
                ],
            )?;
        }

        // 2. Idempotently merge folders + thread_folders without discarding existing local thread_ids
        // and without re-adding threads that are deleted (tombstoned and absent from `threads`).
        if !batch.folders.is_empty() || !batch.thread_folders.is_empty() {
            let dead_tombstoned_threads: std::collections::HashSet<String> = {
                let mut stmt = tx.prepare(
                    "SELECT dt.thread_id
                     FROM gdrive_deleted_threads dt
                     WHERE NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = dt.thread_id)",
                )?;
                let out = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<std::collections::HashSet<_>, _>>()?;
                out
            };

            let mut extra_links: HashMap<&str, Vec<&str>> = HashMap::new();
            for (fid, tid) in &batch.thread_folders {
                if !dead_tombstoned_threads.contains(tid.as_str()) {
                    extra_links.entry(fid.as_str()).or_default().push(tid.as_str());
                }
            }

            let mut existing_folders: HashMap<String, ChatFolderDto> = HashMap::new();
            {
                let mut fstmt = tx.prepare("SELECT id, config_json FROM chat_folders")?;
                let rows = fstmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for (id, enc_json) in rows {
                    if let Ok(raw) = self.cipher.decrypt_str(&folder_aad(&id), &enc_json) {
                        if let Ok(dto) = serde_json::from_str::<ChatFolderDto>(&raw) {
                            existing_folders.insert(id, dto);
                        }
                    }
                }
            }

            let mut touched_folder_ids = std::collections::HashSet::new();
            for incoming in &batch.folders {
                let mut merged = match existing_folders.get(&incoming.id) {
                    Some(local) => {
                        let mut m = incoming.clone();
                        for tid in &local.thread_ids {
                            if !m.thread_ids.iter().any(|x| x == tid) {
                                m.thread_ids.push(tid.clone());
                            }
                        }
                        for tid in &local.excluded_thread_ids {
                            if !m.excluded_thread_ids.iter().any(|x| x == tid) {
                                m.excluded_thread_ids.push(tid.clone());
                            }
                        }
                        if m.remote_label_id.is_none() {
                            m.remote_label_id = local.remote_label_id.clone();
                        }
                        m
                    }
                    None => incoming.clone(),
                };
                if let Some(tids) = extra_links.get(merged.id.as_str()) {
                    for &tid in tids {
                        if !merged.thread_ids.iter().any(|x| x == tid) {
                            merged.thread_ids.push(tid.to_string());
                        }
                    }
                }
                merged
                    .thread_ids
                    .retain(|tid| !dead_tombstoned_threads.contains(tid.as_str()));
                merged
                    .excluded_thread_ids
                    .retain(|tid| !dead_tombstoned_threads.contains(tid.as_str()));
                let aad = folder_aad(&merged.id);
                let enc_name = self.cipher.encrypt_str(&aad, &merged.name)?;
                let raw_json = serde_json::to_string(&merged)?;
                let enc_json = self.cipher.encrypt_str(&aad, &raw_json)?;
                tx.execute(
                    "INSERT INTO chat_folders (id, name, icon, config_json, position)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(id) DO UPDATE SET
                         name = excluded.name,
                         icon = excluded.icon,
                         config_json = excluded.config_json,
                         position = excluded.position",
                    params![merged.id, enc_name, merged.icon, enc_json, merged.position],
                )?;
                touched_folder_ids.insert(merged.id.clone());
                existing_folders.insert(merged.id.clone(), merged);
            }

            for (fid, tids) in extra_links {
                if touched_folder_ids.contains(fid) {
                    continue;
                }
                if let Some(local) = existing_folders.get_mut(fid) {
                    let mut changed = false;
                    for tid in tids {
                        if !local.thread_ids.iter().any(|x| x == tid) {
                            local.thread_ids.push(tid.to_string());
                            changed = true;
                        }
                    }
                    if changed {
                        let aad = folder_aad(&local.id);
                        let enc_name = self.cipher.encrypt_str(&aad, &local.name)?;
                        let raw_json = serde_json::to_string(local)?;
                        let enc_json = self.cipher.encrypt_str(&aad, &raw_json)?;
                        tx.execute(
                            "UPDATE chat_folders SET name = ?2, config_json = ?3 WHERE id = ?1",
                            params![local.id, enc_name, enc_json],
                        )?;
                    }
                }
            }
        }

        // 3. Idempotently merge messages without un-recalling, duplicating, or resurrecting tombstoned items.
        struct ExistingMsgMeta {
            is_recalled: i64,
            is_pinned: i64,
            msg_type: String,
            sender_name: String,
            ts: i64,
            text: String,
            quote_json: Option<String>,
            reactions_json: String,
            attachment_url: Option<String>,
            attachment_name: Option<String>,
            cli_msg_id: String,
            mentions_json: String,
            group_layout_id: String,
            urgency: i64,
            duration_ms: i64,
            thumb_url: String,
            reaction_actors_json: String,
            text_styles_json: Option<String>,
            ttl_ms: i64,
        }
        let keep_recalled = Self::get_keep_recalled_in_tx(&tx);
        let mut applied_count = 0usize;
        let mut msg_text_map: HashMap<&str, &str> = HashMap::new();

        for m in &batch.messages {
            let ts = normalize_ts_ms(m.ts);

            // Never resurrect a message covered by a message or thread deletion tombstone.
            let msg_tombstoned: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
                params![&m.thread_id, &m.msg_id],
                |r| r.get(0),
            )?;
            if msg_tombstoned {
                continue;
            }
            let thread_tombstoned_ts: Option<i64> = tx
                .query_row(
                    "SELECT deleted_ts FROM gdrive_deleted_threads WHERE thread_id = ?1 LIMIT 1",
                    params![&m.thread_id],
                    |r| r.get(0),
                )
                .optional()?;
            if thread_tombstoned_ts.is_some_and(|del_ts| del_ts >= ts) {
                continue;
            }

            if !m.is_recalled {
                msg_text_map.insert(m.msg_id.as_str(), m.text.as_str());
            }
            let aad = msg_aad(&m.thread_id, &m.msg_id);
            let incoming_cli_msg_id = m
                .cli_msg_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .unwrap_or("");
            let existing: Option<ExistingMsgMeta> = tx
                .query_row(
                    "SELECT is_recalled, is_pinned, msg_type, sender_name, ts, text, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id,
                            mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1 AND msg_id = ?2
                     LIMIT 1",
                    params![&m.thread_id, &m.msg_id],
                    |r| {
                        Ok(ExistingMsgMeta {
                            is_recalled: r.get(0)?,
                            is_pinned: r.get(1)?,
                            msg_type: r.get(2)?,
                            sender_name: r.get(3)?,
                            ts: r.get(4)?,
                            text: r.get(5)?,
                            quote_json: r.get(6)?,
                            reactions_json: r.get(7)?,
                            attachment_url: r.get(8)?,
                            attachment_name: r.get(9)?,
                            cli_msg_id: r.get(10).unwrap_or_default(),
                            mentions_json: r.get(11).unwrap_or_default(),
                            group_layout_id: r.get(12).unwrap_or_default(),
                            urgency: r.get(13).unwrap_or(0),
                            duration_ms: r.get(14).unwrap_or(0),
                            thumb_url: r.get(15).unwrap_or_default(),
                            reaction_actors_json: r.get(16).unwrap_or_default(),
                            text_styles_json: r.get(17).unwrap_or(None),
                            ttl_ms: r.get(18).unwrap_or(0),
                        })
                    },
                )
                .optional()?;

            let incoming_group_layout_id = m
                .group_layout_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .unwrap_or("");
            let incoming_urgency = i64::from(m.urgency);
            let incoming_duration_ms = m.duration_ms.unwrap_or(0) as i64;
            let incoming_ttl_ms = m.ttl_ms.max(0);
            let incoming_thumb_plain = m
                .thumb_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            let incoming_actors_map = summaries_to_reaction_actors_map(&m.reaction_actors);
            let incoming_text_styles = m
                .text_styles
                .as_deref()
                .map(|s| crate::chat::sanitize_text_styles(s, m.text.encode_utf16().count()))
                .filter(|v| !v.is_empty());

            match existing {
                None => {
                    if super::is_ttl_expired(ts, incoming_ttl_ms, super::current_store_now_ms()) {
                        continue;
                    }
                    let wipe_recalled = m.is_recalled && !keep_recalled;
                    let quote_json = if wipe_recalled {
                        None
                    } else {
                        m.quote
                            .as_ref()
                            .and_then(|q| serde_json::to_string(q).ok())
                    };
                    let reactions_json =
                        serde_json::to_string(&m.reactions).unwrap_or_else(|_| "[]".to_string());
                    let effective_text = if wipe_recalled {
                        "[Tin nhắn đã thu hồi]"
                    } else {
                        m.text.as_str()
                    };
                    let insert_index_mask = compute_message_index_mask(
                        &m.msg_id,
                        &m.msg_type,
                        effective_text,
                        m.is_recalled,
                        m.is_pinned,
                        if wipe_recalled {
                            None
                        } else {
                            m.attachment_url.as_deref()
                        },
                        if wipe_recalled {
                            None
                        } else {
                            m.attachment_name.as_deref()
                        },
                    );
                    let enc_sender_id = self.cipher.encrypt_str(&aad, &m.sender_id)?;
                    let enc_sender_name = self.cipher.encrypt_str(&aad, &m.sender_name)?;
                    let enc_text = self.cipher.encrypt_str(&aad, effective_text)?;
                    let enc_quote = self.cipher.encrypt_opt(&aad, quote_json.as_deref())?;
                    let enc_reactions = self.cipher.encrypt_str(&aad, &reactions_json)?;
                    let enc_att_url = if wipe_recalled {
                        None
                    } else {
                        self.cipher.encrypt_opt(&aad, m.attachment_url.as_deref())?
                    };
                    let enc_att_name = if wipe_recalled {
                        None
                    } else {
                        self.cipher.encrypt_opt(&aad, m.attachment_name.as_deref())?
                    };
                    let enc_mentions = if wipe_recalled || m.mentions.is_empty() {
                        String::new()
                    } else {
                        let mj = serde_json::to_string(&m.mentions)
                            .unwrap_or_else(|_| "[]".to_string());
                        self.cipher.encrypt_str(&aad, &mj)?
                    };
                    let enc_thumb = if wipe_recalled || incoming_thumb_plain.is_empty() {
                        String::new()
                    } else {
                        self.cipher.encrypt_str(&aad, incoming_thumb_plain)?
                    };
                    let enc_actors = if incoming_actors_map.is_empty() {
                        String::new()
                    } else {
                        let aj = serde_json::to_string(&incoming_actors_map)
                            .unwrap_or_else(|_| "{}".to_string());
                        self.cipher.encrypt_str(&aad, &aj)?
                    };
                    let enc_text_styles = if wipe_recalled {
                        None
                    } else {
                        let sj = incoming_text_styles
                            .as_ref()
                            .and_then(|v| serde_json::to_string(v).ok());
                        self.cipher.encrypt_opt(&aad, sj.as_deref())?
                    };
                    tx.execute(
                        "INSERT INTO messages (
                             msg_id, thread_id, sender_id, sender_name, text, text_norm, msg_type, ts,
                             is_outgoing, is_recalled, is_pinned, quote_json, reactions_json,
                             attachment_url, attachment_name, cli_msg_id, updated_ts, index_mask,
                             mentions_json, group_layout_id, urgency, duration_ms, thumb_url,
                             reaction_actors_json, text_styles_json, ttl_ms
                         )
                         VALUES (
                             ?1, ?2, ?3, ?4, ?5, '', ?6, ?7,
                             ?8, ?9, ?10, ?11, ?12,
                             ?13, ?14, ?15, 0, ?16,
                             ?17, ?18, ?19, ?20, ?21,
                             ?22, ?23, ?24
                         )",
                        params![
                            m.msg_id,
                            m.thread_id,
                            enc_sender_id,
                            enc_sender_name,
                            enc_text,
                            m.msg_type,
                            ts,
                            m.is_outgoing as i64,
                            m.is_recalled as i64,
                            m.is_pinned as i64,
                            enc_quote,
                            enc_reactions,
                            enc_att_url,
                            enc_att_name,
                            incoming_cli_msg_id,
                            insert_index_mask,
                            enc_mentions,
                            if wipe_recalled { "" } else { incoming_group_layout_id },
                            if wipe_recalled { 0_i64 } else { incoming_urgency },
                            if wipe_recalled { 0_i64 } else { incoming_duration_ms },
                            enc_thumb,
                            enc_actors,
                            enc_text_styles,
                            incoming_ttl_ms,
                        ],
                    )?;
                    if !m.is_outgoing {
                        tx.execute(
                            "UPDATE threads SET peer_read_ts = MAX(peer_read_ts, ?2) WHERE id = ?1",
                            params![m.thread_id, ts],
                        )?;
                    }
                    let fts_text_norm = if wipe_recalled {
                        String::new()
                    } else {
                        strip_vi_accents(&m.text)
                    };
                    fts_upsert_row_in_tx(
                        &tx,
                        &m.thread_id,
                        &m.msg_id,
                        ts,
                        &strip_vi_accents(&m.sender_name),
                        &fts_text_norm,
                    )?;
                    applied_count += 1;
                }
                Some(cur) => {
                    if cur.is_recalled != 0 {
                        // Never un-recall a locally recalled message.
                        continue;
                    }
                    if m.is_recalled {
                        if keep_recalled {
                            tx.execute(
                                "UPDATE messages
                                 SET is_recalled = 1, index_mask = (index_mask & 64)
                                 WHERE thread_id = ?1 AND msg_id = ?2",
                                params![m.thread_id, m.msg_id],
                            )?;
                        } else {
                            let enc_text =
                                self.cipher.encrypt_str(&aad, "[Tin nhắn đã thu hồi]")?;
                            tx.execute(
                                "UPDATE messages
                                 SET is_recalled = 1, text = ?3, quote_json = NULL, attachment_url = NULL, attachment_name = NULL,
                                     mentions_json = '', thumb_url = '', text_styles_json = NULL, index_mask = (index_mask & 64)
                                 WHERE thread_id = ?1 AND msg_id = ?2",
                                params![m.thread_id, m.msg_id, enc_text],
                            )?;
                            tx.execute(
                                "DELETE FROM message_translations WHERE msg_id = ?1",
                                params![m.msg_id],
                            )?;
                            let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                                &tx,
                                &m.thread_id,
                                &m.msg_id,
                                Some("remote_msg_recalled"),
                            )?;
                            report.orphaned_local_paths.extend(orphans);
                            fts_upsert_row_in_tx(
                                &tx,
                                &m.thread_id,
                                &m.msg_id,
                                ts,
                                &strip_vi_accents(&m.sender_name),
                                "",
                            )?;
                        }
                        applied_count += 1;
                        continue;
                    }

                    let pin_upgraded = m.is_pinned && cur.is_pinned == 0;
                    let fill_quote = cur.quote_json.is_none() && m.quote.is_some();
                    let fill_att_url = cur.attachment_url.is_none() && m.attachment_url.is_some();
                    let fill_att_name =
                        cur.attachment_name.is_none() && m.attachment_name.is_some();
                    let fill_cli_msg_id =
                        cur.cli_msg_id.trim().is_empty() && !incoming_cli_msg_id.is_empty();
                    let fill_mentions =
                        cur.mentions_json.trim().is_empty() && !m.mentions.is_empty();
                    let fill_group_layout_id =
                        cur.group_layout_id.trim().is_empty() && !incoming_group_layout_id.is_empty();
                    let upgrade_urgency = incoming_urgency > cur.urgency;
                    let fill_duration_ms = cur.duration_ms <= 0 && incoming_duration_ms > 0;
                    let fill_thumb_url =
                        cur.thumb_url.trim().is_empty() && !incoming_thumb_plain.is_empty();
                    let fill_text_styles = cur
                        .text_styles_json
                        .as_deref()
                        .map(str::trim)
                        .is_none_or(str::is_empty)
                        && incoming_text_styles.is_some();
                    let fill_ttl_ms = incoming_ttl_ms > 0 && cur.ttl_ms != incoming_ttl_ms;
                    let cur_reactions = self
                        .cipher
                        .decrypt_or_legacy(&aad, &cur.reactions_json)
                        .ok()
                        .and_then(|s| serde_json::from_str::<Vec<ReactionSummary>>(&s).ok())
                        .unwrap_or_default();
                    let cur_reaction_total: u32 = cur_reactions.iter().map(|r| r.count).sum();
                    let incoming_reaction_total: u32 = m.reactions.iter().map(|r| r.count).sum();
                    let upgrade_reactions = (cur_reactions.is_empty() && !m.reactions.is_empty())
                        || incoming_reaction_total > cur_reaction_total;
                    let upgrade_reaction_actors = !incoming_actors_map.is_empty()
                        && (upgrade_reactions || cur.reaction_actors_json.trim().is_empty());

                    // Merge poll JSON updates monotonically for `chat.poll` messages.
                    let merged_poll_att_name: Option<String> = if m
                        .msg_type
                        .eq_ignore_ascii_case("chat.poll")
                    {
                        let incoming_poll =
                            parse_poll_dto_from_attachment_name(m.attachment_name.as_deref());
                        if incoming_poll.is_some() {
                            let cur_att_plain = cur
                                .attachment_name
                                .as_deref()
                                .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                            let cur_poll =
                                parse_poll_dto_from_attachment_name(cur_att_plain.as_deref());
                            if let Some(folded) = fold_poll_dto(cur_poll, incoming_poll) {
                                if let Ok(json) = serde_json::to_string(&folded) {
                                    let candidate = format!("teza-poll:{json}");
                                    (cur_att_plain.as_deref() != Some(candidate.as_str()))
                                        .then_some(candidate)
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        } else {
                            None
                        }
                    } else {
                        None
                    };

                    let merged_card_update: Option<(String, String)> = if m
                        .msg_type
                        .eq_ignore_ascii_case("chat.card")
                        && m.attachment_name
                            .as_deref()
                            .is_some_and(|s| s.starts_with("teza-card:"))
                    {
                        let cur_att_plain = cur
                            .attachment_name
                            .as_deref()
                            .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                        if cur_att_plain
                            .as_deref()
                            .is_some_and(|s| s.starts_with("teza-card:"))
                        {
                            merge_contact_card_attachment_name(
                                cur_att_plain.as_deref(),
                                m.attachment_name.as_deref(),
                            )
                            .filter(|(merged_att, _)| {
                                cur_att_plain.as_deref() != Some(merged_att.as_str())
                                    || !cur.msg_type.eq_ignore_ascii_case("chat.card")
                            })
                        } else {
                            // Upgrade legacy cached `chat.recommended` row to structured `chat.card`.
                            m.attachment_name
                                .as_ref()
                                .map(|att| (att.clone(), m.text.clone()))
                        }
                    } else {
                        None
                    };

                    if pin_upgraded
                        || fill_quote
                        || fill_att_url
                        || fill_att_name
                        || upgrade_reactions
                        || upgrade_reaction_actors
                        || fill_cli_msg_id
                        || fill_mentions
                        || fill_group_layout_id
                        || upgrade_urgency
                        || fill_duration_ms
                        || fill_thumb_url
                        || fill_text_styles
                        || fill_ttl_ms
                        || merged_poll_att_name.is_some()
                        || merged_card_update.is_some()
                    {
                        let new_pinned = (cur.is_pinned != 0 || m.is_pinned) as i64;
                        let new_quote = if fill_quote {
                            let qj = m
                                .quote
                                .as_ref()
                                .and_then(|q| serde_json::to_string(q).ok());
                            self.cipher.encrypt_opt(&aad, qj.as_deref())?
                        } else {
                            cur.quote_json
                        };
                        let new_reactions = if upgrade_reactions {
                            let rj = serde_json::to_string(&m.reactions)
                                .unwrap_or_else(|_| "[]".to_string());
                            self.cipher.encrypt_str(&aad, &rj)?
                        } else {
                            cur.reactions_json
                        };
                        let cur_att_url_plain = cur
                            .attachment_url
                            .as_deref()
                            .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                        let cur_att_name_plain = cur
                            .attachment_name
                            .as_deref()
                            .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                        let new_msg_type = if merged_card_update.is_some() {
                            "chat.card".to_string()
                        } else {
                            cur.msg_type.clone()
                        };
                        let new_att_url_plain = if merged_card_update.is_some() {
                            None
                        } else if fill_att_url {
                            m.attachment_url.clone()
                        } else {
                            cur_att_url_plain
                        };
                        let new_att_name_plain = if let Some((ref card_att, _)) = merged_card_update {
                            Some(card_att.clone())
                        } else if let Some(ref poll_att) = merged_poll_att_name {
                            Some(poll_att.clone())
                        } else if fill_att_name {
                            m.attachment_name.clone()
                        } else {
                            cur_att_name_plain
                        };
                        let cur_text_plain = self
                            .cipher
                            .decrypt_or_legacy(&aad, &cur.text)
                            .unwrap_or_default();
                        let new_text_plain = if let Some((_, ref card_text)) = merged_card_update {
                            card_text.clone()
                        } else {
                            cur_text_plain
                        };
                        let new_index_mask = compute_message_index_mask(
                            &m.msg_id,
                            &new_msg_type,
                            &new_text_plain,
                            false,
                            new_pinned != 0,
                            new_att_url_plain.as_deref(),
                            new_att_name_plain.as_deref(),
                        );
                        let new_text = if merged_card_update.is_some() {
                            self.cipher.encrypt_str(&aad, &new_text_plain)?
                        } else {
                            cur.text
                        };
                        let new_att_url = if merged_card_update.is_some() {
                            None
                        } else if fill_att_url {
                            self.cipher.encrypt_opt(&aad, m.attachment_url.as_deref())?
                        } else {
                            cur.attachment_url
                        };
                        let new_att_name = if let Some((ref card_att, _)) = merged_card_update {
                            self.cipher.encrypt_opt(&aad, Some(card_att.as_str()))?
                        } else if let Some(ref poll_att) = merged_poll_att_name {
                            self.cipher.encrypt_opt(&aad, Some(poll_att.as_str()))?
                        } else if fill_att_name {
                            self.cipher
                                .encrypt_opt(&aad, m.attachment_name.as_deref())?
                        } else {
                            cur.attachment_name
                        };
                        let new_cli_msg_id = if fill_cli_msg_id {
                            incoming_cli_msg_id.to_string()
                        } else {
                            cur.cli_msg_id
                        };
                        let new_mentions_json = if fill_mentions {
                            let mj = serde_json::to_string(&m.mentions)
                                .unwrap_or_else(|_| "[]".to_string());
                            self.cipher.encrypt_str(&aad, &mj)?
                        } else {
                            cur.mentions_json
                        };
                        let new_group_layout_id = if fill_group_layout_id {
                            incoming_group_layout_id.to_string()
                        } else {
                            cur.group_layout_id
                        };
                        let new_urgency = if upgrade_urgency {
                            incoming_urgency
                        } else {
                            cur.urgency
                        };
                        let new_duration_ms = if fill_duration_ms {
                            incoming_duration_ms
                        } else {
                            cur.duration_ms
                        };
                        let new_thumb_url = if fill_thumb_url {
                            self.cipher.encrypt_str(&aad, incoming_thumb_plain)?
                        } else {
                            cur.thumb_url
                        };
                        let new_reaction_actors_json = if upgrade_reaction_actors {
                            let aj = serde_json::to_string(&incoming_actors_map)
                                .unwrap_or_else(|_| "{}".to_string());
                            self.cipher.encrypt_str(&aad, &aj)?
                        } else {
                            cur.reaction_actors_json
                        };
                        let new_text_styles_json = if fill_text_styles {
                            let sj = incoming_text_styles
                                .as_ref()
                                .and_then(|v| serde_json::to_string(v).ok());
                            self.cipher.encrypt_opt(&aad, sj.as_deref())?
                        } else {
                            cur.text_styles_json
                        };
                        tx.execute(
                            "UPDATE messages
                             SET is_pinned = ?3, quote_json = ?4, reactions_json = ?5,
                                 attachment_url = ?6, attachment_name = ?7, cli_msg_id = ?8,
                                 index_mask = ?9, msg_type = ?10, text = ?11,
                                 mentions_json = ?12, group_layout_id = ?13, urgency = ?14,
                                 duration_ms = ?15, thumb_url = ?16, reaction_actors_json = ?17,
                                 text_styles_json = ?18,
                                 ttl_ms = CASE WHEN ?19 > 0 THEN ?19 ELSE ttl_ms END
                             WHERE thread_id = ?1 AND msg_id = ?2",
                            params![
                                m.thread_id,
                                m.msg_id,
                                new_pinned,
                                new_quote,
                                new_reactions,
                                new_att_url,
                                new_att_name,
                                new_cli_msg_id,
                                new_index_mask,
                                new_msg_type,
                                new_text,
                                new_mentions_json,
                                new_group_layout_id,
                                new_urgency,
                                new_duration_ms,
                                new_thumb_url,
                                new_reaction_actors_json,
                                new_text_styles_json,
                                incoming_ttl_ms,
                            ],
                        )?;
                        if merged_card_update.is_some() {
                            let fts_sender_plain = self
                                .cipher
                                .decrypt_or_legacy(&aad, &cur.sender_name)
                                .ok()
                                .filter(|s| !s.trim().is_empty())
                                .unwrap_or_else(|| m.sender_name.clone());
                            fts_upsert_row_in_tx(
                                &tx,
                                &m.thread_id,
                                &m.msg_id,
                                cur.ts,
                                &strip_vi_accents(&fts_sender_plain),
                                &strip_vi_accents(&new_text_plain),
                            )?;
                        }
                        applied_count += 1;
                    }
                }
            }
        }

        // 4. Import translations (re-computing keyed MAC with local DB cipher)
        for tr in &batch.translations {
            let lang = tr.target_lang.trim().to_ascii_uppercase();
            if lang.is_empty() {
                continue;
            }
            let Some(&orig_text) = msg_text_map.get(tr.msg_id.as_str()) else {
                continue;
            };
            let text_hash = self.cipher.keyed_translation_mac(&tr.msg_id, orig_text);
            let enc_text = self
                .cipher
                .encrypt_str(&translation_aad(&tr.msg_id, &lang), &tr.translated_text)?;
            tx.execute(
                "INSERT OR IGNORE INTO message_translations
                 (msg_id, target_lang, text_hash, provider, translated_text, detected_source_lang, skipped, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                params![
                    tr.msg_id,
                    lang,
                    text_hash,
                    tr.provider,
                    enc_text,
                    tr.detected_source_lang.as_deref(),
                    tr.skipped as i64,
                    tr.updated_at,
                ],
            )?;
        }

        // 5. Import cloud media metadata (skipping recalled or tombstoned messages and respecting `cloud_excluded = 1`).
        for cm in &batch.cloud_media {
            if cm.sha256.is_empty() || cm.cloud_file_id.is_empty() {
                continue;
            }
            if !cm.thread_id.is_empty() && cm.thread_id != "__url__" {
                let msg_tombstoned: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
                    params![&cm.thread_id, &cm.msg_id],
                    |r| r.get(0),
                )?;
                if msg_tombstoned {
                    continue;
                }
                let msg_state: Option<(i64, i64)> = tx
                    .query_row(
                        "SELECT is_recalled, ts FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                        params![&cm.thread_id, &cm.msg_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                if let Some((is_recalled, _)) = msg_state {
                    if is_recalled != 0 && !keep_recalled {
                        continue;
                    }
                } else {
                    let has_thread_tombstone: bool = tx.query_row(
                        "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_threads WHERE thread_id = ?1)",
                        params![&cm.thread_id],
                        |r| r.get(0),
                    )?;
                    if has_thread_tombstone {
                        continue;
                    }
                }
            }

            let size_i64 = i64::try_from(cm.size_bytes).unwrap_or(i64::MAX);
            tx.execute(
                r#"
                INSERT INTO media_objects (
                    sha256, kind, mime, size_bytes, local_state, is_encrypted, pin_count,
                    created_ts, last_accessed_ts, cloud_provider, cloud_file_id, cloud_encrypted,
                    cloud_key_ver, cloud_synced_ts
                )
                VALUES (?1, ?2, ?3, ?4, 0, 1, 0, ?5, ?5, ?6, ?7, 1, ?8, ?9)
                ON CONFLICT(sha256) DO UPDATE SET
                    cloud_provider = CASE WHEN media_objects.cloud_excluded = 1 THEN media_objects.cloud_provider ELSE COALESCE(media_objects.cloud_provider, excluded.cloud_provider) END,
                    cloud_file_id = CASE WHEN media_objects.cloud_excluded = 1 THEN media_objects.cloud_file_id ELSE COALESCE(media_objects.cloud_file_id, excluded.cloud_file_id) END,
                    cloud_encrypted = CASE WHEN media_objects.cloud_excluded = 1 THEN media_objects.cloud_encrypted ELSE 1 END,
                    cloud_key_ver = CASE WHEN media_objects.cloud_excluded = 1 THEN media_objects.cloud_key_ver ELSE MAX(media_objects.cloud_key_ver, excluded.cloud_key_ver) END,
                    cloud_synced_ts = CASE WHEN media_objects.cloud_excluded = 1 THEN media_objects.cloud_synced_ts ELSE COALESCE(media_objects.cloud_synced_ts, excluded.cloud_synced_ts) END
                "#,
                params![
                    cm.sha256,
                    cm.kind,
                    cm.mime,
                    size_i64,
                    cm.cloud_synced_ts,
                    cm.cloud_provider,
                    cm.cloud_file_id,
                    cm.cloud_key_ver,
                    cm.cloud_synced_ts,
                ],
            )?;
            let variant = if cm.variant.trim().is_empty() {
                "primary"
            } else {
                cm.variant.trim()
            };
            let aad = message_media_aad(&cm.thread_id, &cm.msg_id, variant);
            let enc_orig_name = self.cipher.encrypt_opt(&aad, cm.original_name.as_deref())?;
            tx.execute(
                r#"
                INSERT INTO message_media (
                    thread_id, msg_id, variant, url_hash, sha256, original_name,
                    saved_user_path, cdn_status, updated_ts
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, NULL, 0, ?7)
                ON CONFLICT(thread_id, msg_id, variant) DO UPDATE SET
                    url_hash = CASE WHEN message_media.url_hash = '' THEN excluded.url_hash ELSE message_media.url_hash END,
                    sha256 = COALESCE(message_media.sha256, excluded.sha256),
                    original_name = COALESCE(message_media.original_name, excluded.original_name),
                    updated_ts = MAX(message_media.updated_ts, excluded.updated_ts)
                "#,
                params![
                    cm.thread_id,
                    cm.msg_id,
                    variant,
                    cm.url_hash,
                    cm.sha256,
                    enc_orig_name,
                    cm.cloud_synced_ts,
                ],
            )?;
            tx.execute(
                "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
                params![&cm.sha256],
            )?;
        }

        // 6. Recompute sidebar previews for any thread whose messages were deleted by incoming
        // tombstones when `threads.last_ts` still points at a deleted message.
        for tid in &deleted_msg_threads {
            let needs_recompute: bool = tx
                .query_row(
                    "SELECT CASE
                         WHEN t.last_ts > COALESCE((SELECT MAX(m.ts) FROM messages m WHERE m.thread_id = t.id), 0)
                          AND COALESCE((SELECT MAX(d.deleted_ts) FROM gdrive_deleted_messages d WHERE d.thread_id = t.id), 0) >= t.last_ts
                         THEN 1 ELSE 0
                     END
                     FROM threads t WHERE t.id = ?1 LIMIT 1",
                    params![tid],
                    |r| r.get::<_, i64>(0),
                )
                .optional()?
                .unwrap_or(0)
                != 0;
            if needs_recompute {
                let _ = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, tid)?;
            }
        }

        tx.commit()?;

        report.applied_messages = applied_count;
        report.orphaned_local_paths.sort();
        report.orphaned_local_paths.dedup();
        Ok(report)
    }

}
