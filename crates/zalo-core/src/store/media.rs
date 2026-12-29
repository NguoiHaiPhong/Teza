use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::{
    fts_delete_row_in_tx, message_media_aad, msg_aad, thread_aad, DbCipher, MessageStore,
    MSG_INDEX_FILE, MSG_INDEX_LINK, MSG_INDEX_PHOTO, MSG_INDEX_VIDEO, MSG_INDEX_VOICE,
};
use crate::chat::parser::format_thread_preview;
use crate::chat::strip_vi_accents;

pub const MEDIA_LOCAL_STATE_MISSING: i32 = 0;
pub const MEDIA_LOCAL_STATE_LOCAL: i32 = 1;

pub const MEDIA_CDN_STATUS_UNKNOWN: i32 = 0;
pub const MEDIA_CDN_STATUS_OK: i32 = 1;
pub const MEDIA_CDN_STATUS_EXPIRED: i32 = 2;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaObjectRecord {
    pub sha256: String,
    pub kind: String,
    pub mime: String,
    pub size_bytes: u64,
    pub thumb_sha256: Option<String>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub duration_ms: Option<u64>,
    pub local_state: i32,
    pub local_rel_path: Option<String>,
    pub is_encrypted: bool,
    pub pin_count: u32,
    pub created_ts: i64,
    pub last_accessed_ts: i64,
    pub cloud_provider: Option<String>,
    pub cloud_file_id: Option<String>,
    pub cloud_encrypted: bool,
    pub cloud_key_ver: i32,
    pub cloud_synced_ts: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct BulkMediaCommitItem {
    pub obj: MediaObjectRecord,
    pub url_hash: String,
    pub msg_ref: Option<(String, String, String)>,
    pub original_name: Option<String>,
    pub cdn_status: i32,
    pub thumb_url_hash: Option<String>,
    pub cloud_excluded: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MessageMediaRecord {
    pub thread_id: String,
    pub msg_id: String,
    pub variant: String,
    pub url_hash: String,
    pub sha256: Option<String>,
    pub original_name: Option<String>,
    pub saved_user_path: Option<String>,
    pub cdn_status: i32,
    pub updated_ts: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaVaultStatsDto {
    pub total_bytes: u64,
    pub object_count: u64,
    pub pinned_bytes: u64,
    pub pinned_count: u64,
    pub image_bytes: u64,
    pub video_bytes: u64,
    pub voice_bytes: u64,
    pub file_bytes: u64,
    pub thumb_bytes: u64,
    pub cloud_synced_count: u64,
    pub cloud_total_bytes: u64,
    #[serde(default)]
    pub protected_history_bytes: u64,
    #[serde(default)]
    pub evictable_bytes: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct LocalThreadStorageUsageDto {
    pub thread_id: String,
    pub thread_title: String,
    pub thread_avatar: String,
    pub thread_kind: String,
    pub total_bytes: u64,
    pub object_count: u64,
    pub image_bytes: u64,
    pub video_bytes: u64,
    pub voice_bytes: u64,
    pub file_bytes: u64,
    pub pinned_bytes: u64,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThreadMediaCleanupResultDto {
    pub thread_id: String,
    pub freed_bytes: u64,
    pub removed_objects: usize,
    pub removed_messages: usize,
    pub skipped_shared: usize,
    pub skipped_pinned: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaMessagesEvictResultDto {
    pub freed_bytes: u64,
    pub removed_objects: usize,
    pub skipped_shared: usize,
    pub skipped_pinned: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaHubQueryDto {
    pub thread_id: Option<String>,
    pub category: Option<String>,
    pub sender_id: Option<String>,
    pub query: Option<String>,
    pub local_only: Option<bool>,
    pub min_size_bytes: Option<u64>,
    pub before_ts: Option<i64>,
    pub before_msg_id: Option<String>,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaHubSenderOptionDto {
    pub sender_id: String,
    pub sender_name: String,
    pub count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaHubItemDto {
    pub thread_id: String,
    pub thread_title: String,
    pub thread_kind: String,
    pub msg_id: String,
    pub sender_id: String,
    pub sender_name: String,
    pub ts: i64,
    pub category: String,
    pub msg_type: String,
    pub text: String,
    pub attachment_url: Option<String>,
    pub attachment_name: Option<String>,
    pub thumb_url: Option<String>,
    pub duration_ms: Option<u64>,
    pub local_cached: bool,
    pub cloud_synced: bool,
    pub is_pinned_media: bool,
    pub size_bytes: u64,
    pub sha256: Option<String>,
    pub mime: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct MediaHubPageDto {
    pub items: Vec<MediaHubItemDto>,
    pub has_more: bool,
    pub next_before_ts: Option<i64>,
    pub next_before_msg_id: Option<String>,
    pub total_local_bytes_in_page: u64,
}

fn normalize_media_kind_bucket(kind: &str) -> &'static str {
    let k = kind.trim().to_ascii_lowercase();
    if matches!(k.as_str(), "image" | "photo" | "gif" | "sticker") {
        "photo"
    } else if k == "video" {
        "video"
    } else if matches!(k.as_str(), "voice" | "audio") {
        "voice"
    } else if k == "thumb" {
        "thumb"
    } else {
        "file"
    }
}

fn media_hub_category_mask(category: Option<&str>) -> i64 {
    match category.map(str::trim).unwrap_or("all").to_ascii_lowercase().as_str() {
        "photo" | "image" => MSG_INDEX_PHOTO,
        "video" => MSG_INDEX_VIDEO,
        "media" => MSG_INDEX_PHOTO | MSG_INDEX_VIDEO,
        "voice" | "audio" => MSG_INDEX_VOICE,
        "file" | "doc" | "archive" => MSG_INDEX_FILE,
        "link" => MSG_INDEX_LINK,
        _ => MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_VOICE | MSG_INDEX_FILE | MSG_INDEX_LINK,
    }
}

fn classify_index_mask_category(mask: i64) -> &'static str {
    if (mask & MSG_INDEX_VIDEO) != 0 {
        "video"
    } else if (mask & MSG_INDEX_PHOTO) != 0 {
        "photo"
    } else if (mask & MSG_INDEX_VOICE) != 0 {
        "voice"
    } else if (mask & MSG_INDEX_FILE) != 0 {
        "file"
    } else {
        "link"
    }
}

fn matches_file_subcategory(subcat: &str, name: Option<&str>, mime: Option<&str>) -> bool {
    let ext = name
        .and_then(|n| n.trim().rsplit_once('.'))
        .map(|(_, e)| e.to_ascii_lowercase())
        .unwrap_or_default();
    let m = mime.unwrap_or("").to_ascii_lowercase();
    match subcat {
        "doc" => {
            matches!(
                ext.as_str(),
                "pdf" | "doc" | "docx" | "docm" | "xls" | "xlsx" | "xlsm" | "xlsb" | "csv"
                    | "ppt" | "pptx" | "txt" | "rtf" | "odt" | "ods" | "odp" | "md"
            ) || m.contains("pdf")
                || m.contains("word")
                || m.contains("excel")
                || m.contains("spreadsheet")
                || m.contains("presentation")
                || m.starts_with("text/")
        }
        "archive" => {
            matches!(ext.as_str(), "zip" | "rar" | "7z" | "tar" | "gz" | "bz2" | "xz" | "zst")
                || m.contains("zip")
                || m.contains("rar")
                || m.contains("7z")
                || m.contains("gzip")
        }
        _ => true,
    }
}

fn load_thread_meta_map_on_conn(
    conn: &Connection,
    cipher: &DbCipher,
) -> HashMap<String, (String, String, String)> {
    let mut out = HashMap::new();
    let Ok(mut stmt) = conn.prepare("SELECT id, title, avatar, kind FROM threads") else {
        return out;
    };
    let Ok(rows) = stmt.query_map([], |r| {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, String>(2)?,
            r.get::<_, String>(3)?,
        ))
    }) else {
        return out;
    };
    for row in rows.flatten() {
        let (tid, enc_title, enc_avatar, kind) = row;
        let aad = thread_aad(&tid);
        let title = cipher
            .decrypt_str(&aad, &enc_title)
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| tid.clone());
        let avatar = cipher.decrypt_str(&aad, &enc_avatar).unwrap_or_default();
        out.insert(tid, (title, avatar, kind));
    }
    out
}

impl MessageStore {
    pub(super) fn cleanup_orphaned_media_for_shas_in_tx(
        tx: &rusqlite::Transaction<'_>,
        shas: Vec<String>,
        queue_cloud_delete_reason: Option<&str>,
    ) -> Result<Vec<String>> {
        let mut orphaned_paths: Vec<String> = Vec::new();
        let mut thumb_candidates: Vec<String> = Vec::new();
        let now_ms = chrono::Utc::now().timestamp_millis().max(1);
        let current_pull_seq = if queue_cloud_delete_reason.is_some() {
            Self::get_gdrive_history_pull_seq_on_conn(tx)?
        } else {
            0
        };

        for sha in shas {
            let still_referenced: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                     OR EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
                params![&sha],
                |r| r.get(0),
            )?;
            if still_referenced {
                continue;
            }
            struct OrphanMediaRow {
                local_state: i32,
                local_rel_path: Option<String>,
                thumb_sha256: Option<String>,
                cloud_file_id: Option<String>,
            }
            let row: Option<OrphanMediaRow> = tx
                .query_row(
                    "SELECT local_state, local_rel_path, thumb_sha256, cloud_file_id
                     FROM media_objects
                     WHERE sha256 = ?1
                     LIMIT 1",
                    params![&sha],
                    |r| {
                        Ok(OrphanMediaRow {
                            local_state: r.get(0)?,
                            local_rel_path: r.get(1)?,
                            thumb_sha256: r.get(2)?,
                            cloud_file_id: r.get(3)?,
                        })
                    },
                )
                .optional()?;
            if let Some(OrphanMediaRow {
                local_state,
                local_rel_path,
                thumb_sha256,
                cloud_file_id,
            }) = row
            {
                if local_state == MEDIA_LOCAL_STATE_LOCAL {
                    if let Some(rel) = local_rel_path {
                        if !orphaned_paths.contains(&rel) {
                            orphaned_paths.push(rel);
                        }
                    }
                }
                if let Some(cid) = cloud_file_id.as_deref().filter(|s| !s.is_empty()) {
                    if let Some(reason) = queue_cloud_delete_reason {
                        tx.execute(
                            "UPDATE media_objects SET local_state = 0, local_rel_path = NULL, thumb_sha256 = NULL WHERE sha256 = ?1",
                            params![&sha],
                        )?;
                        tx.execute(
                            "INSERT INTO gdrive_pending_cloud_deletes (
                                 sha256, cloud_file_id, reason, queued_ts, retry_count, next_retry_ts, queued_pull_seq
                             )
                             VALUES (?1, ?2, ?3, ?4, 0, 0, ?5)
                             ON CONFLICT(sha256) DO UPDATE SET
                                 cloud_file_id = excluded.cloud_file_id,
                                 reason = excluded.reason,
                                 queued_ts = excluded.queued_ts,
                                 retry_count = 0,
                                 next_retry_ts = 0,
                                 queued_pull_seq = excluded.queued_pull_seq",
                            params![&sha, cid, reason, now_ms, current_pull_seq],
                        )?;
                    } else {
                        tx.execute("DELETE FROM media_objects WHERE sha256 = ?1", params![&sha])?;
                        tx.execute(
                            "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
                            params![&sha],
                        )?;
                    }
                } else {
                    tx.execute("DELETE FROM media_objects WHERE sha256 = ?1", params![&sha])?;
                }
                if let Some(tsha) = thumb_sha256.filter(|s| !s.is_empty()) {
                    thumb_candidates.push(tsha);
                }
            }
        }

        for tsha in thumb_candidates {
            let still_referenced: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                     OR EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
                params![&tsha],
                |r| r.get(0),
            )?;
            if still_referenced {
                continue;
            }
            let row: Option<(i32, Option<String>, Option<String>)> = tx
                .query_row(
                    "SELECT local_state, local_rel_path, cloud_file_id
                     FROM media_objects
                     WHERE sha256 = ?1
                     LIMIT 1",
                    params![&tsha],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            if let Some((local_state, local_rel_path, cloud_file_id)) = row {
                if local_state == MEDIA_LOCAL_STATE_LOCAL {
                    if let Some(rel) = local_rel_path {
                        if !orphaned_paths.contains(&rel) {
                            orphaned_paths.push(rel);
                        }
                    }
                }
                if let Some(cid) = cloud_file_id.as_deref().filter(|s| !s.is_empty()) {
                    if let Some(reason) = queue_cloud_delete_reason {
                        tx.execute(
                            "UPDATE media_objects SET local_state = 0, local_rel_path = NULL WHERE sha256 = ?1",
                            params![&tsha],
                        )?;
                        tx.execute(
                            "INSERT INTO gdrive_pending_cloud_deletes (
                                 sha256, cloud_file_id, reason, queued_ts, retry_count, next_retry_ts, queued_pull_seq
                             )
                             VALUES (?1, ?2, ?3, ?4, 0, 0, ?5)
                             ON CONFLICT(sha256) DO UPDATE SET
                                 cloud_file_id = excluded.cloud_file_id,
                                 reason = excluded.reason,
                                 queued_ts = excluded.queued_ts,
                                 retry_count = 0,
                                 next_retry_ts = 0,
                                 queued_pull_seq = excluded.queued_pull_seq",
                            params![&tsha, cid, reason, now_ms, current_pull_seq],
                        )?;
                    } else {
                        tx.execute("DELETE FROM media_objects WHERE sha256 = ?1", params![&tsha])?;
                        tx.execute(
                            "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
                            params![&tsha],
                        )?;
                    }
                } else {
                    tx.execute("DELETE FROM media_objects WHERE sha256 = ?1", params![&tsha])?;
                }
            }
        }

        Ok(orphaned_paths)
    }

    pub(super) fn cleanup_orphaned_media_for_msg_in_tx(
        tx: &rusqlite::Transaction<'_>,
        thread_id: &str,
        msg_id: &str,
        queue_cloud_delete_reason: Option<&str>,
    ) -> Result<Vec<String>> {
        let shas: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT DISTINCT sha256
                 FROM message_media
                 WHERE thread_id = ?1 AND msg_id = ?2 AND sha256 IS NOT NULL AND sha256 != ''",
            )?;
            let out = stmt
                .query_map(params![thread_id, msg_id], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };

        tx.execute(
            "DELETE FROM message_media WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;

        Self::cleanup_orphaned_media_for_shas_in_tx(tx, shas, queue_cloud_delete_reason)
    }

    pub(super) fn decode_media_object_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<MediaObjectRecord> {
        Ok(MediaObjectRecord {
            sha256: row.get(0)?,
            kind: row.get(1)?,
            mime: row.get(2)?,
            size_bytes: row.get::<_, i64>(3)?.max(0) as u64,
            thumb_sha256: row.get(4)?,
            width: row
                .get::<_, Option<i64>>(5)?
                .and_then(|v| u32::try_from(v).ok()),
            height: row
                .get::<_, Option<i64>>(6)?
                .and_then(|v| u32::try_from(v).ok()),
            duration_ms: row.get::<_, Option<i64>>(7)?.map(|v| v.max(0) as u64),
            local_state: row.get(8)?,
            local_rel_path: row.get(9)?,
            is_encrypted: row.get::<_, i64>(10)? != 0,
            pin_count: row.get::<_, i64>(11)?.max(0) as u32,
            created_ts: row.get(12)?,
            last_accessed_ts: row.get(13)?,
            cloud_provider: row.get(14)?,
            cloud_file_id: row.get(15)?,
            cloud_encrypted: row.get::<_, i64>(16)? != 0,
            cloud_key_ver: row.get(17)?,
            cloud_synced_ts: row.get(18)?,
        })
    }

    pub fn upsert_media_object(&self, obj: &MediaObjectRecord) -> Result<()> {
        let size_i64 = i64::try_from(obj.size_bytes).unwrap_or(i64::MAX);
        let width_i64 = obj.width.map(i64::from);
        let height_i64 = obj.height.map(i64::from);
        let duration_i64 = obj
            .duration_ms
            .map(|v| i64::try_from(v).unwrap_or(i64::MAX));
        self.conn.execute(
            r#"
            INSERT INTO media_objects (
                sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms,
                local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts,
                cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
            ON CONFLICT(sha256) DO UPDATE SET
                kind = CASE WHEN excluded.kind != '' THEN excluded.kind ELSE media_objects.kind END,
                mime = CASE
                    WHEN excluded.mime != '' AND excluded.mime != 'application/octet-stream' THEN excluded.mime
                    WHEN media_objects.mime != '' THEN media_objects.mime
                    ELSE excluded.mime
                END,
                size_bytes = CASE WHEN excluded.size_bytes > 0 THEN excluded.size_bytes ELSE media_objects.size_bytes END,
                thumb_sha256 = COALESCE(excluded.thumb_sha256, media_objects.thumb_sha256),
                width = COALESCE(excluded.width, media_objects.width),
                height = COALESCE(excluded.height, media_objects.height),
                duration_ms = COALESCE(excluded.duration_ms, media_objects.duration_ms),
                local_state = CASE
                    WHEN excluded.local_state = 1 THEN 1
                    ELSE media_objects.local_state
                END,
                local_rel_path = COALESCE(excluded.local_rel_path, media_objects.local_rel_path),
                is_encrypted = CASE
                    WHEN excluded.local_state = 1 THEN excluded.is_encrypted
                    ELSE media_objects.is_encrypted
                END,
                pin_count = MAX(media_objects.pin_count, excluded.pin_count),
                last_accessed_ts = MAX(media_objects.last_accessed_ts, excluded.last_accessed_ts),
                cloud_provider = COALESCE(excluded.cloud_provider, media_objects.cloud_provider),
                cloud_file_id = COALESCE(excluded.cloud_file_id, media_objects.cloud_file_id),
                cloud_encrypted = excluded.cloud_encrypted,
                cloud_key_ver = MAX(media_objects.cloud_key_ver, excluded.cloud_key_ver),
                cloud_synced_ts = COALESCE(excluded.cloud_synced_ts, media_objects.cloud_synced_ts),
                cloud_upload_fail_count = CASE
                    WHEN excluded.local_state = 1 THEN 0
                    ELSE media_objects.cloud_upload_fail_count
                END,
                cloud_upload_next_retry_ts = CASE
                    WHEN excluded.local_state = 1 THEN 0
                    ELSE media_objects.cloud_upload_next_retry_ts
                END
            "#,
            params![
                obj.sha256,
                obj.kind,
                obj.mime,
                size_i64,
                obj.thumb_sha256.as_deref(),
                width_i64,
                height_i64,
                duration_i64,
                obj.local_state,
                obj.local_rel_path.as_deref(),
                obj.is_encrypted as i64,
                i64::from(obj.pin_count),
                obj.created_ts,
                obj.last_accessed_ts,
                obj.cloud_provider.as_deref(),
                obj.cloud_file_id.as_deref(),
                obj.cloud_encrypted as i64,
                obj.cloud_key_ver,
                obj.cloud_synced_ts,
            ],
        )?;
        Ok(())
    }

    pub(super) fn get_media_object_with_conn(
        conn: &rusqlite::Connection,
        sha256: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        let obj = conn
            .query_row(
                "SELECT sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms,
                        local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts,
                        cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts
                 FROM media_objects
                 WHERE sha256 = ?1
                 LIMIT 1",
                params![sha256],
                Self::decode_media_object_row,
            )
            .optional()?;
        Ok(obj)
    }

    pub fn get_media_object(&self, sha256: &str) -> Result<Option<MediaObjectRecord>> {
        Self::get_media_object_with_conn(&self.conn, sha256)
    }

    pub fn link_message_media(&self, rec: &MessageMediaRecord) -> Result<()> {
        let variant = if rec.variant.trim().is_empty() {
            "primary"
        } else {
            rec.variant.trim()
        };
        let aad = message_media_aad(&rec.thread_id, &rec.msg_id, variant);
        let enc_orig_name = self.cipher.encrypt_opt(&aad, rec.original_name.as_deref())?;
        let enc_saved_path = self
            .cipher
            .encrypt_opt(&aad, rec.saved_user_path.as_deref())?;
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            r#"
            INSERT INTO message_media (
                thread_id, msg_id, variant, url_hash, sha256, original_name,
                saved_user_path, cdn_status, updated_ts
            )
            VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
            ON CONFLICT(thread_id, msg_id, variant) DO UPDATE SET
                url_hash = CASE WHEN excluded.url_hash != '' THEN excluded.url_hash ELSE message_media.url_hash END,
                sha256 = COALESCE(excluded.sha256, message_media.sha256),
                original_name = COALESCE(excluded.original_name, message_media.original_name),
                saved_user_path = COALESCE(excluded.saved_user_path, message_media.saved_user_path),
                cdn_status = CASE WHEN excluded.cdn_status != 0 THEN excluded.cdn_status ELSE message_media.cdn_status END,
                updated_ts = MAX(message_media.updated_ts, excluded.updated_ts)
            "#,
            params![
                rec.thread_id,
                rec.msg_id,
                variant,
                rec.url_hash,
                rec.sha256.as_deref(),
                enc_orig_name,
                enc_saved_path,
                rec.cdn_status,
                rec.updated_ts,
            ],
        )?;
        if let Some(sha) = rec.sha256.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            tx.execute(
                "DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1",
                params![sha],
            )?;
        }
        if rec.thread_id != "__url__" && !rec.url_hash.is_empty() {
            tx.execute(
                "DELETE FROM message_media WHERE thread_id = '__url__' AND url_hash = ?1 AND variant = ?2",
                params![rec.url_hash, variant],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn commit_media_objects_batch(&self, items: &[BulkMediaCommitItem]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut upsert_obj_stmt = tx.prepare_cached(
                r#"
                INSERT INTO media_objects (
                    sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms,
                    local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts,
                    cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
                ON CONFLICT(sha256) DO UPDATE SET
                    kind = CASE WHEN excluded.kind != '' THEN excluded.kind ELSE media_objects.kind END,
                    mime = CASE
                        WHEN excluded.mime != '' AND excluded.mime != 'application/octet-stream' THEN excluded.mime
                        WHEN media_objects.mime != '' THEN media_objects.mime
                        ELSE excluded.mime
                    END,
                    size_bytes = CASE WHEN excluded.size_bytes > 0 THEN excluded.size_bytes ELSE media_objects.size_bytes END,
                    thumb_sha256 = COALESCE(excluded.thumb_sha256, media_objects.thumb_sha256),
                    width = COALESCE(excluded.width, media_objects.width),
                    height = COALESCE(excluded.height, media_objects.height),
                    duration_ms = COALESCE(excluded.duration_ms, media_objects.duration_ms),
                    local_state = CASE
                        WHEN excluded.local_state = 1 THEN 1
                        ELSE media_objects.local_state
                    END,
                    local_rel_path = COALESCE(excluded.local_rel_path, media_objects.local_rel_path),
                    is_encrypted = CASE
                        WHEN excluded.local_state = 1 THEN excluded.is_encrypted
                        ELSE media_objects.is_encrypted
                    END,
                    pin_count = MAX(media_objects.pin_count, excluded.pin_count),
                    last_accessed_ts = MAX(media_objects.last_accessed_ts, excluded.last_accessed_ts),
                    cloud_provider = COALESCE(excluded.cloud_provider, media_objects.cloud_provider),
                    cloud_file_id = COALESCE(excluded.cloud_file_id, media_objects.cloud_file_id),
                    cloud_encrypted = excluded.cloud_encrypted,
                    cloud_key_ver = MAX(media_objects.cloud_key_ver, excluded.cloud_key_ver),
                    cloud_synced_ts = COALESCE(excluded.cloud_synced_ts, media_objects.cloud_synced_ts),
                    cloud_upload_fail_count = CASE
                        WHEN excluded.local_state = 1 THEN 0
                        ELSE media_objects.cloud_upload_fail_count
                    END,
                    cloud_upload_next_retry_ts = CASE
                        WHEN excluded.local_state = 1 THEN 0
                        ELSE media_objects.cloud_upload_next_retry_ts
                    END
                "#,
            )?;
            let mut link_stmt = tx.prepare_cached(
                r#"
                INSERT INTO message_media (
                    thread_id, msg_id, variant, url_hash, sha256, original_name,
                    saved_user_path, cdn_status, updated_ts
                )
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)
                ON CONFLICT(thread_id, msg_id, variant) DO UPDATE SET
                    url_hash = CASE WHEN excluded.url_hash != '' THEN excluded.url_hash ELSE message_media.url_hash END,
                    sha256 = COALESCE(excluded.sha256, message_media.sha256),
                    original_name = COALESCE(excluded.original_name, message_media.original_name),
                    saved_user_path = COALESCE(excluded.saved_user_path, message_media.saved_user_path),
                    cdn_status = CASE WHEN excluded.cdn_status != 0 THEN excluded.cdn_status ELSE message_media.cdn_status END,
                    updated_ts = MAX(message_media.updated_ts, excluded.updated_ts)
                "#,
            )?;
            let mut del_pending_cloud_stmt =
                tx.prepare_cached("DELETE FROM gdrive_pending_cloud_deletes WHERE sha256 = ?1")?;
            let mut del_url_placeholder_stmt = tx.prepare_cached(
                "DELETE FROM message_media WHERE thread_id = '__url__' AND url_hash = ?1 AND variant = ?2",
            )?;
            let mut thumb_check_stmt = tx.prepare_cached(
                "SELECT sha256, url_hash, cdn_status FROM message_media WHERE thread_id = ?1 AND msg_id = ?2 AND variant = 'thumb' LIMIT 1",
            )?;
            let mut set_cloud_excl_true_stmt = tx.prepare_cached(
                "UPDATE media_objects
                 SET cloud_excluded = 1
                 WHERE sha256 = ?1
                   AND (cloud_file_id IS NULL OR cloud_file_id = '')",
            )?;
            let mut set_cloud_excl_false_stmt = tx.prepare_cached(
                "UPDATE media_objects
                 SET cloud_excluded = 0
                 WHERE sha256 = ?1",
            )?;

            for item in items {
                let obj = &item.obj;
                let size_i64 = i64::try_from(obj.size_bytes).unwrap_or(i64::MAX);
                let width_i64 = obj.width.map(i64::from);
                let height_i64 = obj.height.map(i64::from);
                let duration_i64 = obj
                    .duration_ms
                    .map(|v| i64::try_from(v).unwrap_or(i64::MAX));
                upsert_obj_stmt.execute(params![
                    obj.sha256,
                    obj.kind,
                    obj.mime,
                    size_i64,
                    obj.thumb_sha256.as_deref(),
                    width_i64,
                    height_i64,
                    duration_i64,
                    obj.local_state,
                    obj.local_rel_path.as_deref(),
                    obj.is_encrypted as i64,
                    i64::from(obj.pin_count),
                    obj.created_ts,
                    obj.last_accessed_ts,
                    obj.cloud_provider.as_deref(),
                    obj.cloud_file_id.as_deref(),
                    obj.cloud_encrypted as i64,
                    obj.cloud_key_ver,
                    obj.cloud_synced_ts,
                ])?;

                let default_variant = if obj.kind.eq_ignore_ascii_case("thumb") {
                    "thumb"
                } else {
                    "primary"
                };
                if let Some((ref tid, ref mid, ref raw_variant)) = item.msg_ref {
                    let variant = if raw_variant.trim().is_empty() {
                        default_variant
                    } else {
                        raw_variant.trim()
                    };
                    let mut_ts = super::MessageStore::next_local_mutation_ts_in_tx(&tx)
                        .unwrap_or_else(|_| obj.last_accessed_ts.max(1));
                    let aad = message_media_aad(tid, mid, variant);
                    let enc_orig_name = self
                        .cipher
                        .encrypt_opt(&aad, item.original_name.as_deref())?;
                    let enc_saved_path: Option<Vec<u8>> = None;
                    link_stmt.execute(params![
                        tid,
                        mid,
                        variant,
                        item.url_hash,
                        obj.sha256,
                        enc_orig_name,
                        enc_saved_path,
                        item.cdn_status,
                        mut_ts,
                    ])?;
                    if !obj.sha256.trim().is_empty() {
                        del_pending_cloud_stmt.execute(params![obj.sha256])?;
                    }
                    if tid != "__url__" && !item.url_hash.is_empty() {
                        del_url_placeholder_stmt.execute(params![item.url_hash, variant])?;
                    }

                    if let Some(ref thumb_hash) = item.thumb_url_hash {
                        let t_clean = thumb_hash.trim();
                        if !t_clean.is_empty()
                            && t_clean != item.url_hash.as_str()
                            && obj.mime.trim().to_ascii_lowercase().starts_with("image/")
                        {
                            let existing_thumb: Option<(Option<String>, String, i32)> =
                                thumb_check_stmt
                                    .query_row(params![tid, mid], |r| {
                                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                                    })
                                    .optional()?;
                            let already_matches = existing_thumb.as_ref().is_some_and(
                                |(sha_opt, u_hash, cdn_st)| {
                                    sha_opt.as_deref() == Some(obj.sha256.as_str())
                                        && u_hash == t_clean
                                        && (item.cdn_status != MEDIA_CDN_STATUS_EXPIRED
                                            || *cdn_st == MEDIA_CDN_STATUS_EXPIRED)
                                },
                            );
                            if !already_matches {
                                let thumb_ts =
                                    super::MessageStore::next_local_mutation_ts_in_tx(&tx)
                                        .unwrap_or_else(|_| obj.last_accessed_ts.max(1));
                                let thumb_cdn_status =
                                    if item.cdn_status == MEDIA_CDN_STATUS_EXPIRED {
                                        MEDIA_CDN_STATUS_EXPIRED
                                    } else {
                                        MEDIA_CDN_STATUS_OK
                                    };
                                let enc_none: Option<Vec<u8>> = None;
                                link_stmt.execute(params![
                                    tid,
                                    mid,
                                    "thumb",
                                    t_clean,
                                    obj.sha256,
                                    enc_none,
                                    enc_none,
                                    thumb_cdn_status,
                                    thumb_ts,
                                ])?;
                                del_pending_cloud_stmt.execute(params![obj.sha256])?;
                                if tid != "__url__" {
                                    del_url_placeholder_stmt.execute(params![t_clean, "thumb"])?;
                                }
                            }
                        }
                    }
                } else if !item.url_hash.is_empty() {
                    let mut_ts = super::MessageStore::next_local_mutation_ts_in_tx(&tx)
                        .unwrap_or_else(|_| obj.last_accessed_ts.max(1));
                    let aad = message_media_aad("__url__", &item.url_hash, default_variant);
                    let enc_orig_name = self
                        .cipher
                        .encrypt_opt(&aad, item.original_name.as_deref())?;
                    let enc_saved_path: Option<Vec<u8>> = None;
                    link_stmt.execute(params![
                        "__url__",
                        item.url_hash,
                        default_variant,
                        item.url_hash,
                        obj.sha256,
                        enc_orig_name,
                        enc_saved_path,
                        item.cdn_status,
                        mut_ts,
                    ])?;
                    if !obj.sha256.trim().is_empty() {
                        del_pending_cloud_stmt.execute(params![obj.sha256])?;
                    }
                }

                match item.cloud_excluded {
                    Some(true) => {
                        set_cloud_excl_true_stmt.execute(params![obj.sha256])?;
                    }
                    Some(false) => {
                        set_cloud_excl_false_stmt.execute(params![obj.sha256])?;
                    }
                    None => {}
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn get_message_media_record_with_conn(
        conn: &rusqlite::Connection,
        cipher: &super::DbCipher,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MessageMediaRecord>> {
        let variant = if variant.trim().is_empty() {
            "primary"
        } else {
            variant.trim()
        };
        struct RawMessageMediaRow {
            url_hash: String,
            sha256: Option<String>,
            enc_name: Option<String>,
            enc_saved: Option<String>,
            cdn_status: i32,
            updated_ts: i64,
        }
        let row: Option<RawMessageMediaRow> = conn
            .query_row(
                "SELECT url_hash, sha256, original_name, saved_user_path, cdn_status, updated_ts
                 FROM message_media
                 WHERE thread_id = ?1 AND msg_id = ?2 AND variant = ?3
                 LIMIT 1",
                params![thread_id, msg_id, variant],
                |r| {
                    Ok(RawMessageMediaRow {
                        url_hash: r.get(0)?,
                        sha256: r.get(1)?,
                        enc_name: r.get(2)?,
                        enc_saved: r.get(3)?,
                        cdn_status: r.get(4)?,
                        updated_ts: r.get(5)?,
                    })
                },
            )
            .optional()?;
        let Some(RawMessageMediaRow {
            url_hash,
            sha256,
            enc_name,
            enc_saved,
            cdn_status,
            updated_ts,
        }) = row
        else {
            return Ok(None);
        };
        let aad = message_media_aad(thread_id, msg_id, variant);
        let original_name = cipher.decrypt_opt(&aad, enc_name)?;
        let saved_user_path = cipher.decrypt_opt(&aad, enc_saved)?;
        Ok(Some(MessageMediaRecord {
            thread_id: thread_id.to_string(),
            msg_id: msg_id.to_string(),
            variant: variant.to_string(),
            url_hash,
            sha256,
            original_name,
            saved_user_path,
            cdn_status,
            updated_ts,
        }))
    }

    pub fn get_message_media_record(
        &self,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MessageMediaRecord>> {
        Self::get_message_media_record_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            msg_id,
            variant,
        )
    }

    pub(super) fn lookup_media_by_url_hash_with_conn(
        conn: &rusqlite::Connection,
        url_hash: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        if url_hash.trim().is_empty() {
            return Ok(None);
        }
        let obj = conn
            .query_row(
                "SELECT o.sha256, o.kind, o.mime, o.size_bytes, o.thumb_sha256, o.width, o.height, o.duration_ms,
                        o.local_state, o.local_rel_path, o.is_encrypted, o.pin_count, o.created_ts, o.last_accessed_ts,
                        o.cloud_provider, o.cloud_file_id, o.cloud_encrypted, o.cloud_key_ver, o.cloud_synced_ts
                 FROM message_media mm
                 INNER JOIN media_objects o ON o.sha256 = mm.sha256
                 WHERE mm.url_hash = ?1 AND mm.sha256 IS NOT NULL
                 ORDER BY o.local_state DESC, mm.updated_ts DESC
                 LIMIT 1",
                params![url_hash],
                Self::decode_media_object_row,
            )
            .optional()?;
        Ok(obj)
    }

    pub fn lookup_media_by_url_hash(&self, url_hash: &str) -> Result<Option<MediaObjectRecord>> {
        Self::lookup_media_by_url_hash_with_conn(&self.conn, url_hash)
    }

    pub fn find_media_original_name_by_hash(&self, url_hash: &str) -> Result<Option<String>> {
        let trimmed_hash = url_hash.trim();
        if trimmed_hash.is_empty() {
            return Ok(None);
        }
        let mut stmt = self.conn.prepare(
            "SELECT thread_id, msg_id, variant, original_name
             FROM message_media
             WHERE url_hash = ?1
               AND original_name IS NOT NULL
               AND original_name != ''
             ORDER BY CASE WHEN variant = 'primary' THEN 0 ELSE 1 END ASC, updated_ts DESC",
        )?;
        let rows = stmt.query_map(params![trimmed_hash], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
            ))
        })?;
        for row in rows {
            let (thread_id, msg_id, variant, enc_name) = row?;
            let aad = message_media_aad(&thread_id, &msg_id, &variant);
            if let Ok(plain) = self.cipher.decrypt_or_legacy(&aad, &enc_name) {
                let name = plain.trim();
                if !name.is_empty() {
                    return Ok(Some(name.to_string()));
                }
            }
        }
        Ok(None)
    }

    pub fn load_local_media_url_map(&self) -> Result<HashMap<String, MediaObjectRecord>> {
        let mut stmt = self.conn.prepare(
            "SELECT mm.url_hash,
                    o.sha256, o.kind, o.mime, o.size_bytes, o.thumb_sha256, o.width, o.height, o.duration_ms,
                    o.local_state, o.local_rel_path, o.is_encrypted, o.pin_count, o.created_ts, o.last_accessed_ts,
                    o.cloud_provider, o.cloud_file_id, o.cloud_encrypted, o.cloud_key_ver, o.cloud_synced_ts
             FROM message_media mm
             INNER JOIN media_objects o ON o.sha256 = mm.sha256
             WHERE o.local_state = 1
               AND o.local_rel_path IS NOT NULL
               AND mm.url_hash != ''",
        )?;
        let rows = stmt.query_map([], |r| {
            let url_hash: String = r.get(0)?;
            let obj = MediaObjectRecord {
                sha256: r.get(1)?,
                kind: r.get(2)?,
                mime: r.get(3)?,
                size_bytes: r.get::<_, i64>(4).unwrap_or(0).max(0) as u64,
                thumb_sha256: r.get(5)?,
                width: r.get(6)?,
                height: r.get(7)?,
                duration_ms: r.get::<_, Option<i64>>(8)?.map(|v| v.max(0) as u64),
                local_state: r.get(9)?,
                local_rel_path: r.get(10)?,
                is_encrypted: r.get::<_, i64>(11).unwrap_or(1) != 0,
                pin_count: r.get::<_, i64>(12).unwrap_or(0).max(0) as u32,
                created_ts: r.get(13)?,
                last_accessed_ts: r.get(14)?,
                cloud_provider: r.get(15)?,
                cloud_file_id: r.get(16)?,
                cloud_encrypted: r.get::<_, i64>(17).unwrap_or(1) != 0,
                cloud_key_ver: r.get::<_, i64>(18).unwrap_or(1).max(0) as i32,
                cloud_synced_ts: r.get(19)?,
            };
            Ok((url_hash, obj))
        })?;
        let mut map = HashMap::new();
        for row_res in rows {
            let (url_hash, obj) = row_res?;
            map.entry(url_hash).or_insert(obj);
        }
        Ok(map)
    }

    pub fn load_local_thumb_msg_map(&self) -> Result<HashMap<(String, String), (String, String)>> {
        let mut stmt = self.conn.prepare(
            "SELECT mm.thread_id, mm.msg_id, o.sha256, o.local_rel_path
             FROM message_media mm
             INNER JOIN media_objects o ON o.sha256 = mm.sha256
             WHERE mm.variant = 'thumb'
               AND mm.thread_id != '__url__'
               AND o.local_state = 1
               AND o.local_rel_path IS NOT NULL",
        )?;
        let rows = stmt.query_map([], |r| {
            Ok((
                (r.get::<_, String>(0)?, r.get::<_, String>(1)?),
                (r.get::<_, String>(2)?, r.get::<_, String>(3)?),
            ))
        })?;
        let mut map = HashMap::new();
        for row_res in rows {
            let (key, val) = row_res?;
            map.entry(key).or_insert(val);
        }
        Ok(map)
    }

    pub(super) fn lookup_media_by_msg_with_conn(
        conn: &rusqlite::Connection,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        let variant = if variant.trim().is_empty() {
            "primary"
        } else {
            variant.trim()
        };
        let obj = conn
            .query_row(
                "SELECT o.sha256, o.kind, o.mime, o.size_bytes, o.thumb_sha256, o.width, o.height, o.duration_ms,
                        o.local_state, o.local_rel_path, o.is_encrypted, o.pin_count, o.created_ts, o.last_accessed_ts,
                        o.cloud_provider, o.cloud_file_id, o.cloud_encrypted, o.cloud_key_ver, o.cloud_synced_ts
                 FROM message_media mm
                 INNER JOIN media_objects o ON o.sha256 = mm.sha256
                 WHERE mm.thread_id = ?1 AND mm.msg_id = ?2 AND mm.variant = ?3 AND mm.sha256 IS NOT NULL
                 LIMIT 1",
                params![thread_id, msg_id, variant],
                Self::decode_media_object_row,
            )
            .optional()?;
        Ok(obj)
    }

    pub fn lookup_media_by_msg(
        &self,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        Self::lookup_media_by_msg_with_conn(&self.conn, thread_id, msg_id, variant)
    }

    pub fn batch_touch_media_access(&self, touches: &[(String, i64)]) -> Result<usize> {
        if touches.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut affected = 0usize;
        {
            let mut stmt = tx.prepare(
                "UPDATE media_objects
                 SET last_accessed_ts = MAX(last_accessed_ts, ?2)
                 WHERE sha256 = ?1",
            )?;
            for (sha256, ts) in touches {
                affected += stmt.execute(params![sha256, ts])?;
            }
        }
        tx.commit()?;
        Ok(affected)
    }

    pub fn select_lru_eviction_candidates(&self, limit: usize) -> Result<Vec<MediaObjectRecord>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT o.sha256, o.kind, o.mime, o.size_bytes, o.thumb_sha256, o.width, o.height, o.duration_ms,
                    o.local_state, o.local_rel_path, o.is_encrypted, o.pin_count, o.created_ts, o.last_accessed_ts,
                    o.cloud_provider, o.cloud_file_id, o.cloud_encrypted, o.cloud_key_ver, o.cloud_synced_ts
             FROM media_objects o
             WHERE o.local_state = 1
               AND o.pin_count = 0
               AND LOWER(o.kind) != 'thumb'
               AND NOT (
                   (o.cloud_file_id IS NULL OR o.cloud_file_id = '')
                   AND EXISTS (
                       SELECT 1 FROM message_media mm
                       WHERE mm.sha256 = o.sha256 AND mm.cdn_status = ?2
                   )
               )
             ORDER BY o.last_accessed_ts ASC, o.created_ts ASC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(
                params![limit as i64, MEDIA_CDN_STATUS_EXPIRED],
                Self::decode_media_object_row,
            )?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn mark_media_evicted(&self, sha256: &str) -> Result<bool> {
        let affected = self.conn.execute(
            "UPDATE media_objects
             SET local_state = ?2, local_rel_path = NULL
             WHERE sha256 = ?1",
            params![sha256, MEDIA_LOCAL_STATE_MISSING],
        )?;
        Ok(affected > 0)
    }

    pub fn mark_media_cdn_status(&self, url_hash: &str, status: i32) -> Result<usize> {
        let affected = self.conn.execute(
            "UPDATE message_media
             SET cdn_status = ?2
             WHERE url_hash = ?1",
            params![url_hash, status],
        )?;
        Ok(affected)
    }

    pub fn set_media_pin(&self, sha256: &str, pinned: bool) -> Result<bool> {
        let affected = if pinned {
            self.conn.execute(
                "UPDATE media_objects
                 SET pin_count = CASE WHEN pin_count < 1 THEN 1 ELSE pin_count END
                 WHERE sha256 = ?1",
                params![sha256],
            )?
        } else {
            self.conn.execute(
                "UPDATE media_objects
                 SET pin_count = 0
                 WHERE sha256 = ?1",
                params![sha256],
            )?
        };
        Ok(affected > 0)
    }

    pub fn set_message_saved_path(&self, thread_id: &str, msg_id: &str, path: &str) -> Result<()> {
        let variant = "primary";
        let aad = message_media_aad(thread_id, msg_id, variant);
        let enc_path = self.cipher.encrypt_str(&aad, path)?;
        self.conn.execute(
            "INSERT INTO message_media (
                thread_id, msg_id, variant, url_hash, saved_user_path, updated_ts
             )
             VALUES (?1, ?2, ?3, '', ?4, 0)
             ON CONFLICT(thread_id, msg_id, variant) DO UPDATE SET
                 saved_user_path = excluded.saved_user_path",
            params![thread_id, msg_id, variant, enc_path],
        )?;
        Ok(())
    }

    pub fn get_message_saved_path(
        &self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Option<String>> {
        let row: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT variant, saved_user_path
                 FROM message_media
                 WHERE thread_id = ?1 AND msg_id = ?2 AND saved_user_path IS NOT NULL
                 ORDER BY CASE WHEN variant = 'primary' THEN 0 ELSE 1 END, updated_ts DESC
                 LIMIT 1",
                params![thread_id, msg_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((variant, enc_path)) = row else {
            return Ok(None);
        };
        let aad = message_media_aad(thread_id, msg_id, &variant);
        let plain = self.cipher.decrypt_str(&aad, &enc_path)?;
        Ok(Some(plain))
    }

    pub fn clear_message_saved_path(&self, thread_id: &str, msg_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE message_media
             SET saved_user_path = NULL
             WHERE thread_id = ?1 AND msg_id = ?2 AND saved_user_path IS NOT NULL",
            params![thread_id, msg_id],
        )?;
        Ok(())
    }

    pub(super) fn enrich_messages_saved_paths_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        msgs: &mut [crate::chat::MessageDto],
    ) -> Result<()> {
        if msgs.is_empty() {
            return Ok(());
        }
        let mut by_thread: HashMap<String, Vec<usize>> = HashMap::new();
        for (idx, m) in msgs.iter().enumerate() {
            if m.is_recalled || m.saved_path.is_some() {
                continue;
            }
            let has_attachment = m
                .attachment_url
                .as_deref()
                .is_some_and(|u| !u.trim().is_empty())
                || m.attachment_name
                    .as_deref()
                    .is_some_and(|n| !n.trim().is_empty() && !n.trim().starts_with("teza-"));
            if has_attachment {
                by_thread.entry(m.thread_id.clone()).or_default().push(idx);
            }
        }
        if by_thread.is_empty() {
            return Ok(());
        }

        for (thread_id, indices) in by_thread {
            let mut ids: Vec<String> = indices
                .iter()
                .map(|&i| msgs[i].msg_id.clone())
                .filter(|id| !id.trim().is_empty())
                .collect();
            ids.sort();
            ids.dedup();
            if ids.is_empty() {
                continue;
            }

            let mut resolved: HashMap<String, String> = HashMap::new();
            for chunk in ids.chunks(200) {
                let placeholders: Vec<String> =
                    (0..chunk.len()).map(|i| format!("?{}", i + 2)).collect();
                let in_clause = placeholders.join(", ");
                let sql = format!(
                    "SELECT msg_id, variant, saved_user_path
                     FROM message_media
                     WHERE thread_id = ?1
                       AND saved_user_path IS NOT NULL
                       AND msg_id IN ({in_clause})
                     ORDER BY CASE WHEN variant = 'primary' THEN 0 ELSE 1 END, updated_ts DESC"
                );
                let mut sql_params: Vec<rusqlite::types::Value> =
                    Vec::with_capacity(chunk.len() + 1);
                sql_params.push(rusqlite::types::Value::Text(thread_id.clone()));
                for id in chunk {
                    sql_params.push(rusqlite::types::Value::Text(id.clone()));
                }
                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                while let Some(row) = rows.next()? {
                    let msg_id: String = row.get(0)?;
                    if resolved.contains_key(&msg_id) {
                        continue;
                    }
                    let variant: String = row.get(1)?;
                    let enc_path: String = row.get(2)?;
                    let aad = message_media_aad(&thread_id, &msg_id, &variant);
                    if let Ok(plain) = cipher.decrypt_str(&aad, &enc_path) {
                        let trimmed = plain.trim();
                        if !trimmed.is_empty() && std::path::Path::new(trimmed).is_file() {
                            resolved.insert(msg_id, trimmed.to_string());
                        }
                    }
                }
            }

            if !resolved.is_empty() {
                for idx in indices {
                    if let Some(p) = resolved.get(&msgs[idx].msg_id) {
                        msgs[idx].saved_path = Some(p.clone());
                    }
                }
            }
        }
        Ok(())
    }

    pub fn compute_media_stats(&self) -> Result<MediaVaultStatsDto> {
        let stats = self.conn.query_row(
            r#"
            SELECT
                COALESCE(SUM(CASE WHEN o.local_state = 1 THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND o.pin_count > 0 THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND o.pin_count > 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND LOWER(o.kind) IN ('image', 'photo', 'gif', 'sticker') THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND LOWER(o.kind) = 'video' THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND LOWER(o.kind) IN ('voice', 'audio') THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND LOWER(o.kind) NOT IN ('image', 'photo', 'gif', 'sticker', 'video', 'voice', 'audio', 'thumb') THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.local_state = 1 AND LOWER(o.kind) = 'thumb' THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN o.local_state = 1
                     AND LOWER(o.kind) != 'thumb'
                     AND (o.cloud_file_id IS NULL OR o.cloud_file_id = '')
                     AND EXISTS (
                         SELECT 1 FROM message_media mm
                         WHERE mm.sha256 = o.sha256 AND mm.cdn_status = ?1
                     )
                    THEN o.size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE
                    WHEN o.local_state = 1
                     AND o.pin_count = 0
                     AND LOWER(o.kind) != 'thumb'
                     AND NOT (
                         (o.cloud_file_id IS NULL OR o.cloud_file_id = '')
                         AND EXISTS (
                             SELECT 1 FROM message_media mm
                             WHERE mm.sha256 = o.sha256 AND mm.cdn_status = ?1
                         )
                     )
                    THEN o.size_bytes ELSE 0 END), 0)
            FROM media_objects o
            "#,
            params![MEDIA_CDN_STATUS_EXPIRED],
            |r| {
                Ok(MediaVaultStatsDto {
                    total_bytes: r.get::<_, i64>(0)?.max(0) as u64,
                    object_count: r.get::<_, i64>(1)?.max(0) as u64,
                    pinned_bytes: r.get::<_, i64>(2)?.max(0) as u64,
                    pinned_count: r.get::<_, i64>(3)?.max(0) as u64,
                    image_bytes: r.get::<_, i64>(4)?.max(0) as u64,
                    video_bytes: r.get::<_, i64>(5)?.max(0) as u64,
                    voice_bytes: r.get::<_, i64>(6)?.max(0) as u64,
                    file_bytes: r.get::<_, i64>(7)?.max(0) as u64,
                    thumb_bytes: r.get::<_, i64>(8)?.max(0) as u64,
                    cloud_synced_count: r.get::<_, i64>(9)?.max(0) as u64,
                    cloud_total_bytes: r.get::<_, i64>(10)?.max(0) as u64,
                    protected_history_bytes: r.get::<_, i64>(11)?.max(0) as u64,
                    evictable_bytes: r.get::<_, i64>(12)?.max(0) as u64,
                })
            },
        )?;
        Ok(stats)
    }

    pub fn list_unpinned_local_blobs(&self, include_pinned: bool) -> Result<Vec<(String, String)>> {
        let sql = if include_pinned {
            "SELECT sha256, local_rel_path
             FROM media_objects
             WHERE local_state = 1 AND local_rel_path IS NOT NULL
             ORDER BY last_accessed_ts ASC"
        } else {
            "SELECT sha256, local_rel_path
             FROM media_objects
             WHERE local_state = 1 AND pin_count = 0 AND local_rel_path IS NOT NULL
             ORDER BY last_accessed_ts ASC"
        };
        let mut stmt = self.conn.prepare(sql)?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn cleanup_orphaned_media_for_msg(
        &self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Vec<String>> {
        let tx = self.conn.unchecked_transaction()?;
        let orphaned_paths = Self::cleanup_orphaned_media_for_msg_in_tx(
            &tx,
            thread_id,
            msg_id,
            Some("msg_media_removed"),
        )?;
        tx.commit()?;
        Ok(orphaned_paths)
    }

    pub fn invalidate_poisoned_media_url(&self, url_hash: &str) -> Result<Vec<String>> {
        let clean = url_hash.trim();
        if clean.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.unchecked_transaction()?;
        let shas: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT DISTINCT sha256 FROM message_media WHERE url_hash = ?1 AND sha256 IS NOT NULL",
            )?;
            let mapped = stmt.query_map(params![clean], |r| r.get::<_, String>(0))?;
            mapped.collect::<std::result::Result<Vec<_>, _>>()?
        };
        tx.execute(
            "DELETE FROM message_media WHERE url_hash = ?1",
            params![clean],
        )?;
        let mut orphaned = Vec::new();
        for sha in shas {
            let still_ref: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM message_media WHERE sha256 = ?1)
                 OR EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1)",
                params![&sha],
                |r| r.get(0),
            )?;
            if !still_ref {
                if let Some(rel) = tx
                    .query_row(
                        "SELECT local_rel_path FROM media_objects WHERE sha256 = ?1 LIMIT 1",
                        params![&sha],
                        |r| r.get::<_, Option<String>>(0),
                    )
                    .optional()?
                    .flatten()
                {
                    orphaned.push(rel);
                }
                tx.execute("DELETE FROM media_objects WHERE sha256 = ?1", params![&sha])?;
            }
        }
        tx.commit()?;
        Ok(orphaned)
    }

    #[cfg(test)]
    pub(crate) fn update_media_object_mime(&self, sha256: &str, mime: &str) -> Result<usize> {
        let affected = self.conn.execute(
            "UPDATE media_objects SET mime = ?2 WHERE sha256 = ?1",
            params![sha256, mime],
        )?;
        Ok(affected)
    }

    pub(super) fn list_local_storage_by_thread_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        limit: usize,
    ) -> Result<Vec<LocalThreadStorageUsageDto>> {
        let cap = limit.clamp(1, 500) as i64;
        let thread_meta = load_thread_meta_map_on_conn(conn, cipher);
        let mut stmt = conn.prepare_cached(
            r#"
            SELECT mm.thread_id,
                   COALESCE(SUM(o.size_bytes), 0) AS total_bytes,
                   COUNT(*) AS object_count,
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) IN ('image', 'photo', 'gif', 'sticker') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) = 'video' THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) IN ('voice', 'audio') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) NOT IN ('image', 'photo', 'gif', 'sticker', 'video', 'voice', 'audio', 'thumb') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN o.pin_count > 0 THEN o.size_bytes ELSE 0 END), 0)
            FROM (
                SELECT DISTINCT thread_id, sha256
                FROM message_media
                WHERE thread_id != '__url__' AND sha256 IS NOT NULL AND sha256 != ''
            ) mm
            INNER JOIN media_objects o ON o.sha256 = mm.sha256
            LEFT JOIN main.threads t ON t.id = mm.thread_id
            WHERE o.local_state = 1
              AND LOWER(o.kind) != 'thumb'
              AND COALESCE(t.is_hidden, 0) = 0
            GROUP BY mm.thread_id
            ORDER BY total_bytes DESC
            LIMIT ?1
            "#,
        )?;
        let rows = stmt.query_map(params![cap], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, i64>(1)?.max(0) as u64,
                r.get::<_, i64>(2)?.max(0) as u64,
                r.get::<_, i64>(3)?.max(0) as u64,
                r.get::<_, i64>(4)?.max(0) as u64,
                r.get::<_, i64>(5)?.max(0) as u64,
                r.get::<_, i64>(6)?.max(0) as u64,
                r.get::<_, i64>(7)?.max(0) as u64,
            ))
        })?;
        let mut out = Vec::new();
        for row_res in rows {
            let (tid, total_bytes, object_count, image_bytes, video_bytes, voice_bytes, file_bytes, pinned_bytes) = row_res?;
            let (thread_title, thread_avatar, thread_kind) = thread_meta
                .get(&tid)
                .cloned()
                .unwrap_or_else(|| (tid.clone(), String::new(), "direct".to_string()));
            out.push(LocalThreadStorageUsageDto {
                thread_id: tid,
                thread_title,
                thread_avatar,
                thread_kind,
                total_bytes,
                object_count,
                image_bytes,
                video_bytes,
                voice_bytes,
                file_bytes,
                pinned_bytes,
            });
        }
        Ok(out)
    }

    pub fn list_local_storage_by_thread(
        &self,
        limit: usize,
    ) -> Result<Vec<LocalThreadStorageUsageDto>> {
        Self::list_local_storage_by_thread_with_conn(&self.conn, &self.cipher, limit)
    }

    pub(super) fn get_thread_local_storage_usage_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
    ) -> Result<LocalThreadStorageUsageDto> {
        let tid = thread_id.trim();
        let meta: Option<(String, String, String)> = conn
            .prepare_cached("SELECT title, avatar, kind FROM threads WHERE id = ?1 LIMIT 1")?
            .query_row(params![tid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        let (thread_title, thread_avatar, thread_kind) = match meta {
            Some((enc_t, enc_a, k)) => {
                let aad = thread_aad(tid);
                let title = cipher
                    .decrypt_str(&aad, &enc_t)
                    .ok()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| tid.to_string());
                let avatar = cipher.decrypt_str(&aad, &enc_a).unwrap_or_default();
                (title, avatar, k)
            }
            None => (tid.to_string(), String::new(), "direct".to_string()),
        };

        let row = conn.query_row(
            r#"
            SELECT COALESCE(SUM(o.size_bytes), 0),
                   COUNT(*),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) IN ('image', 'photo', 'gif', 'sticker') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) = 'video' THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) IN ('voice', 'audio') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN LOWER(o.kind) NOT IN ('image', 'photo', 'gif', 'sticker', 'video', 'voice', 'audio', 'thumb') THEN o.size_bytes ELSE 0 END), 0),
                   COALESCE(SUM(CASE WHEN o.pin_count > 0 THEN o.size_bytes ELSE 0 END), 0)
            FROM (
                SELECT DISTINCT sha256
                FROM message_media
                WHERE thread_id = ?1 AND sha256 IS NOT NULL AND sha256 != ''
            ) mm
            INNER JOIN media_objects o ON o.sha256 = mm.sha256
            WHERE o.local_state = 1 AND LOWER(o.kind) != 'thumb'
            "#,
            params![tid],
            |r| {
                Ok(LocalThreadStorageUsageDto {
                    thread_id: tid.to_string(),
                    thread_title,
                    thread_avatar,
                    thread_kind,
                    total_bytes: r.get::<_, i64>(0)?.max(0) as u64,
                    object_count: r.get::<_, i64>(1)?.max(0) as u64,
                    image_bytes: r.get::<_, i64>(2)?.max(0) as u64,
                    video_bytes: r.get::<_, i64>(3)?.max(0) as u64,
                    voice_bytes: r.get::<_, i64>(4)?.max(0) as u64,
                    file_bytes: r.get::<_, i64>(5)?.max(0) as u64,
                    pinned_bytes: r.get::<_, i64>(6)?.max(0) as u64,
                })
            },
        )?;
        Ok(row)
    }

    pub fn get_thread_local_storage_usage(
        &self,
        thread_id: &str,
    ) -> Result<LocalThreadStorageUsageDto> {
        Self::get_thread_local_storage_usage_with_conn(&self.conn, &self.cipher, thread_id)
    }

    pub fn clear_local_media_for_thread(
        &mut self,
        thread_id: &str,
        kinds: Option<&[String]>,
        include_pinned: bool,
        delete_messages: bool,
    ) -> Result<(ThreadMediaCleanupResultDto, Vec<String>)> {
        let tid = thread_id.trim();
        let mut stats = ThreadMediaCleanupResultDto {
            thread_id: tid.to_string(),
            ..Default::default()
        };
        if tid.is_empty() {
            return Ok((stats, Vec::new()));
        }

        let allowed_buckets: Option<HashSet<&'static str>> = kinds.and_then(|list| {
            let set: HashSet<&'static str> = list
                .iter()
                .map(|s| normalize_media_kind_bucket(s))
                .filter(|&b| b != "thumb")
                .collect();
            (!set.is_empty()).then_some(set)
        });

        let tx = self.conn.transaction()?;
        let mut paths_to_unlink: Vec<String> = Vec::new();

        if delete_messages {
            let mut mask = 0i64;
            match allowed_buckets {
                None => mask = MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_VOICE | MSG_INDEX_FILE,
                Some(ref set) => {
                    if set.contains("photo") {
                        mask |= MSG_INDEX_PHOTO;
                    }
                    if set.contains("video") {
                        mask |= MSG_INDEX_VIDEO;
                    }
                    if set.contains("voice") {
                        mask |= MSG_INDEX_VOICE;
                    }
                    if set.contains("file") {
                        mask |= MSG_INDEX_FILE;
                    }
                }
            }
            if mask == 0 {
                tx.commit()?;
                return Ok((stats, paths_to_unlink));
            }
            let msg_ids: Vec<String> = {
                let mut stmt = tx.prepare(
                    "SELECT msg_id FROM messages
                     WHERE thread_id = ?1 AND is_recalled = 0 AND (index_mask & ?2) != 0",
                )?;
                let out = stmt
                    .query_map(params![tid, mask], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out
            };

            let now_ms = chrono::Utc::now().timestamp_millis().max(1);
            let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
            let mut candidate_shas: Vec<String> = Vec::new();
            let mut sha_sizes: HashMap<String, u64> = HashMap::new();

            for mid in &msg_ids {
                if !include_pinned {
                    let has_pinned_media: bool = tx.query_row(
                        "SELECT EXISTS(
                             SELECT 1 FROM message_media mm
                             INNER JOIN media_objects o ON o.sha256 = mm.sha256
                             WHERE mm.thread_id = ?1 AND mm.msg_id = ?2 AND o.pin_count > 0
                         )",
                        params![tid, mid],
                        |r| r.get(0),
                    )?;
                    if has_pinned_media {
                        stats.skipped_pinned += 1;
                        continue;
                    }
                }

                {
                    let mut stmt = tx.prepare_cached(
                        "SELECT DISTINCT o.sha256, o.size_bytes
                         FROM message_media mm
                         INNER JOIN media_objects o ON o.sha256 = mm.sha256
                         WHERE mm.thread_id = ?1 AND mm.msg_id = ?2
                           AND o.local_state = 1",
                    )?;
                    let rows = stmt
                        .query_map(params![tid, mid], |r| {
                            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?.max(0) as u64))
                        })?
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    for (sha, sz) in rows {
                        sha_sizes.insert(sha.clone(), sz);
                        if !candidate_shas.contains(&sha) {
                            candidate_shas.push(sha);
                        }
                    }
                }

                let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                    &tx,
                    tid,
                    mid,
                    Some("thread_media_cleared"),
                )?;
                for rel in orphans {
                    if !paths_to_unlink.contains(&rel) {
                        paths_to_unlink.push(rel);
                    }
                }

                let local_msg_ts: i64 = tx
                    .prepare_cached(
                        "SELECT COALESCE(ts, 0) FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                    )?
                    .query_row(params![tid, mid], |r| r.get(0))
                    .optional()?
                    .unwrap_or(0);
                let norm_local_msg_ts = crate::chat::parser::normalize_ts_ms(local_msg_ts);
                fts_delete_row_in_tx(&tx, tid, mid)?;
                tx.prepare_cached(
                    "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
                )?
                .execute(params![tid, mid])?;
                tx.prepare_cached(
                    "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                         deleted_ts = excluded.deleted_ts,
                         local_mutation_ts = excluded.local_mutation_ts,
                         msg_ts = CASE
                             WHEN excluded.msg_ts > 0 THEN excluded.msg_ts
                             ELSE gdrive_deleted_messages.msg_ts
                         END",
                )?
                .execute(params![tid, mid, now_ms, mut_ts, norm_local_msg_ts])?;
                stats.removed_messages += 1;
            }

            for sha in candidate_shas {
                let still_local: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM media_objects WHERE sha256 = ?1 AND local_state = 1)",
                    params![&sha],
                    |r| r.get(0),
                )?;
                if !still_local {
                    stats.removed_objects += 1;
                    stats.freed_bytes = stats
                        .freed_bytes
                        .saturating_add(sha_sizes.get(&sha).copied().unwrap_or(0));
                } else {
                    stats.skipped_shared += 1;
                }
            }

            if stats.removed_messages > 0 {
                let latest: Option<(String, String, String, i64, i64)> = tx
                    .query_row(
                        "SELECT msg_id, sender_name, text, is_outgoing, ts
                         FROM messages
                         WHERE thread_id = ?1
                         ORDER BY ts DESC, msg_id DESC
                         LIMIT 1",
                        params![tid],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                    )
                    .optional()?;
                let kind_str: String = tx
                    .query_row("SELECT kind FROM threads WHERE id = ?1 LIMIT 1", params![tid], |r| r.get(0))
                    .optional()?
                    .unwrap_or_else(|| "direct".to_string());
                let t_aad = thread_aad(tid);
                if let Some((mid, enc_sname, enc_text, is_out, ts)) = latest {
                    let m_aad = msg_aad(tid, &mid);
                    let sname = self.cipher.decrypt_str(&m_aad, &enc_sname).unwrap_or_default();
                    let text = self.cipher.decrypt_str(&m_aad, &enc_text).unwrap_or_default();
                    let preview = format_thread_preview(&text, is_out != 0, &sname, kind_str == "group");
                    let enc_preview = self.cipher.encrypt_str(&t_aad, &preview)?;
                    tx.execute(
                        "UPDATE threads SET last_preview = ?2, last_ts = ?3 WHERE id = ?1",
                        params![tid, enc_preview, ts],
                    )?;
                } else {
                    let enc_empty = self.cipher.encrypt_str(&t_aad, "")?;
                    tx.execute(
                        "UPDATE threads SET last_preview = ?2 WHERE id = ?1",
                        params![tid, enc_empty],
                    )?;
                }
            }
        } else {
            struct LocalCand {
                sha256: String,
                kind: String,
                size_bytes: u64,
                local_rel_path: Option<String>,
                pin_count: u32,
                thumb_sha256: Option<String>,
            }
            let cands: Vec<LocalCand> = {
                let mut stmt = tx.prepare(
                    "SELECT DISTINCT o.sha256, o.kind, o.size_bytes, o.local_rel_path, o.pin_count, o.thumb_sha256
                     FROM message_media mm
                     INNER JOIN media_objects o ON o.sha256 = mm.sha256
                     WHERE mm.thread_id = ?1
                       AND mm.sha256 IS NOT NULL AND mm.sha256 != ''
                       AND o.local_state = 1",
                )?;
                let rows = stmt
                    .query_map(params![tid], |r| {
                        Ok(LocalCand {
                            sha256: r.get(0)?,
                            kind: r.get(1)?,
                            size_bytes: r.get::<_, i64>(2)?.max(0) as u64,
                            local_rel_path: r.get(3)?,
                            pin_count: r.get::<_, i64>(4)?.max(0) as u32,
                            thumb_sha256: r.get(5)?,
                        })
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };

            let mut thumb_candidates: Vec<String> = Vec::new();
            for c in cands {
                let bucket = normalize_media_kind_bucket(&c.kind);
                if bucket == "thumb" {
                    if allowed_buckets.is_none() && !thumb_candidates.contains(&c.sha256) {
                        thumb_candidates.push(c.sha256);
                    }
                    continue;
                }
                if let Some(ref allowed) = allowed_buckets {
                    if !allowed.contains(bucket) {
                        continue;
                    }
                }
                if !include_pinned && c.pin_count > 0 {
                    stats.skipped_pinned += 1;
                    continue;
                }
                let shared_elsewhere: bool = tx.query_row(
                    "SELECT EXISTS(
                         SELECT 1 FROM message_media
                         WHERE sha256 = ?1 AND thread_id != ?2 AND thread_id != '__url__'
                     )",
                    params![&c.sha256, tid],
                    |r| r.get(0),
                )?;
                if shared_elsewhere {
                    stats.skipped_shared += 1;
                    continue;
                }
                tx.prepare_cached(
                    "UPDATE media_objects
                     SET local_state = ?2, local_rel_path = NULL
                     WHERE sha256 = ?1",
                )?
                .execute(params![&c.sha256, MEDIA_LOCAL_STATE_MISSING])?;
                if let Some(rel) = c.local_rel_path.filter(|s| !s.trim().is_empty()) {
                    if !paths_to_unlink.contains(&rel) {
                        paths_to_unlink.push(rel);
                    }
                }
                stats.removed_objects += 1;
                stats.freed_bytes = stats.freed_bytes.saturating_add(c.size_bytes);
                if let Some(tsha) = c.thumb_sha256.filter(|s| !s.trim().is_empty()) {
                    if !thumb_candidates.contains(&tsha) {
                        thumb_candidates.push(tsha);
                    }
                }
                let sibling_thumbs: Vec<String> = {
                    let mut tstmt = tx.prepare_cached(
                        "SELECT DISTINCT mm_t.sha256
                         FROM message_media mm_p
                         INNER JOIN message_media mm_t
                           ON mm_t.thread_id = mm_p.thread_id
                          AND mm_t.msg_id = mm_p.msg_id
                         INNER JOIN media_objects ot ON ot.sha256 = mm_t.sha256
                         WHERE mm_p.thread_id = ?1
                           AND mm_p.sha256 = ?2
                           AND mm_t.sha256 IS NOT NULL AND mm_t.sha256 != ''
                           AND mm_t.sha256 != ?2
                           AND LOWER(ot.kind) = 'thumb'
                           AND ot.local_state = 1",
                    )?;
                    let out = tstmt
                        .query_map(params![tid, &c.sha256], |r| r.get::<_, String>(0))?
                        .collect::<std::result::Result<Vec<_>, _>>()?;
                    out
                };
                for tsha in sibling_thumbs {
                    if !thumb_candidates.contains(&tsha) {
                        thumb_candidates.push(tsha);
                    }
                }
            }

            for tsha in thumb_candidates {
                let still_used_locally: bool = tx.query_row(
                    "SELECT EXISTS(
                         SELECT 1 FROM media_objects
                         WHERE thumb_sha256 = ?1 AND local_state = 1
                     ) OR EXISTS(
                         SELECT 1 FROM message_media
                         WHERE sha256 = ?1 AND thread_id != ?2 AND thread_id != '__url__'
                     ) OR EXISTS(
                         SELECT 1
                         FROM message_media mm_t
                         INNER JOIN message_media mm_p
                           ON mm_p.thread_id = mm_t.thread_id
                          AND mm_p.msg_id = mm_t.msg_id
                         INNER JOIN media_objects op ON op.sha256 = mm_p.sha256
                         WHERE mm_t.sha256 = ?1
                           AND mm_t.thread_id = ?2
                           AND mm_p.sha256 != ?1
                           AND LOWER(op.kind) != 'thumb'
                           AND op.local_state = 1
                     )",
                    params![&tsha, tid],
                    |r| r.get(0),
                )?;
                if !still_used_locally {
                    let row: Option<(i64, Option<String>, i64)> = tx
                        .query_row(
                            "SELECT size_bytes, local_rel_path, pin_count FROM media_objects
                             WHERE sha256 = ?1 AND local_state = 1 LIMIT 1",
                            params![&tsha],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                        )
                        .optional()?;
                    if let Some((sz, rel_opt, pin_count)) = row {
                        if !include_pinned && pin_count > 0 {
                            continue;
                        }
                        tx.execute(
                            "UPDATE media_objects SET local_state = ?2, local_rel_path = NULL WHERE sha256 = ?1",
                            params![&tsha, MEDIA_LOCAL_STATE_MISSING],
                        )?;
                        if let Some(rel) = rel_opt.filter(|s| !s.trim().is_empty()) {
                            if !paths_to_unlink.contains(&rel) {
                                paths_to_unlink.push(rel);
                            }
                        }
                        stats.freed_bytes = stats.freed_bytes.saturating_add(sz.max(0) as u64);
                    }
                }
            }
        }

        tx.commit()?;
        Ok((stats, paths_to_unlink))
    }

    pub fn evict_local_media_for_messages(
        &mut self,
        items: &[(String, String)],
        include_pinned: bool,
    ) -> Result<(MediaMessagesEvictResultDto, Vec<String>)> {
        if items.is_empty() {
            return Ok((MediaMessagesEvictResultDto::default(), Vec::new()));
        }
        let selected: HashSet<(String, String)> = items
            .iter()
            .map(|(t, m)| (t.trim().to_string(), m.trim().to_string()))
            .filter(|(t, m)| !t.is_empty() && !m.is_empty())
            .collect();
        if selected.is_empty() {
            return Ok((MediaMessagesEvictResultDto::default(), Vec::new()));
        }

        let tx = self.conn.transaction()?;
        let mut candidate_shas: HashSet<String> = HashSet::new();
        for (tid, mid) in &selected {
            let mut stmt = tx.prepare_cached(
                "SELECT DISTINCT sha256 FROM message_media
                 WHERE thread_id = ?1 AND msg_id = ?2 AND sha256 IS NOT NULL AND sha256 != ''",
            )?;
            let rows = stmt
                .query_map(params![tid, mid], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for sha in rows {
                candidate_shas.insert(sha);
            }
        }

        let mut res = MediaMessagesEvictResultDto::default();
        let mut paths_to_unlink: Vec<String> = Vec::new();
        let mut thumb_candidates: Vec<String> = Vec::new();

        type EvictMediaRow = (String, i64, Option<String>, i64, Option<String>);
        for sha in candidate_shas {
            let row: Option<EvictMediaRow> = tx
                .query_row(
                    "SELECT kind, size_bytes, local_rel_path, pin_count, thumb_sha256
                     FROM media_objects
                     WHERE sha256 = ?1 AND local_state = 1
                     LIMIT 1",
                    params![&sha],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            let Some((kind, sz, rel_opt, pin_count, thumb_opt)) = row else {
                continue;
            };
            if normalize_media_kind_bucket(&kind) == "thumb" {
                if !thumb_candidates.contains(&sha) {
                    thumb_candidates.push(sha);
                }
                continue;
            }
            if !include_pinned && pin_count > 0 {
                res.skipped_pinned += 1;
                continue;
            }
            let refs: Vec<(String, String)> = {
                let mut stmt = tx.prepare_cached(
                    "SELECT DISTINCT thread_id, msg_id FROM message_media
                     WHERE sha256 = ?1 AND thread_id != '__url__'",
                )?;
                let out = stmt
                    .query_map(params![&sha], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out
            };
            let referenced_outside = refs.iter().any(|pair| !selected.contains(pair));
            if referenced_outside {
                res.skipped_shared += 1;
                continue;
            }

            tx.prepare_cached(
                "UPDATE media_objects SET local_state = ?2, local_rel_path = NULL WHERE sha256 = ?1",
            )?
            .execute(params![&sha, MEDIA_LOCAL_STATE_MISSING])?;
            if let Some(rel) = rel_opt.filter(|s| !s.trim().is_empty()) {
                if !paths_to_unlink.contains(&rel) {
                    paths_to_unlink.push(rel);
                }
            }
            res.freed_bytes = res.freed_bytes.saturating_add(sz.max(0) as u64);
            res.removed_objects += 1;

            if let Some(tsha) = thumb_opt.filter(|s| !s.trim().is_empty()) {
                if !thumb_candidates.contains(&tsha) {
                    thumb_candidates.push(tsha);
                }
            }
        }

        for tsha in thumb_candidates {
            let row: Option<(i64, Option<String>, i64)> = tx
                .query_row(
                    "SELECT size_bytes, local_rel_path, pin_count FROM media_objects
                     WHERE sha256 = ?1 AND local_state = 1 LIMIT 1",
                    params![&tsha],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            let Some((tsz, trel_opt, tpin_count)) = row else {
                continue;
            };
            if !include_pinned && tpin_count > 0 {
                continue;
            }
            let thumb_used_by_obj: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM media_objects WHERE thumb_sha256 = ?1 AND local_state = 1)",
                params![&tsha],
                |r| r.get(0),
            )?;
            if thumb_used_by_obj {
                continue;
            }
            let trefs: Vec<(String, String)> = {
                let mut stmt = tx.prepare_cached(
                    "SELECT DISTINCT thread_id, msg_id FROM message_media
                     WHERE sha256 = ?1 AND thread_id != '__url__'",
                )?;
                let out = stmt
                    .query_map(params![&tsha], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                out
            };
            if trefs.iter().any(|pair| !selected.contains(pair)) {
                continue;
            }
            let mut still_paired_with_local_primary = false;
            for (tid, mid) in &trefs {
                let has_local_primary: bool = tx.query_row(
                    "SELECT EXISTS(
                         SELECT 1
                         FROM message_media mm
                         INNER JOIN media_objects o ON o.sha256 = mm.sha256
                         WHERE mm.thread_id = ?1
                           AND mm.msg_id = ?2
                           AND mm.sha256 != ?3
                           AND LOWER(o.kind) != 'thumb'
                           AND o.local_state = 1
                     )",
                    params![tid, mid, &tsha],
                    |r| r.get(0),
                )?;
                if has_local_primary {
                    still_paired_with_local_primary = true;
                    break;
                }
            }
            if still_paired_with_local_primary {
                continue;
            }
            tx.execute(
                "UPDATE media_objects SET local_state = ?2, local_rel_path = NULL WHERE sha256 = ?1",
                params![&tsha, MEDIA_LOCAL_STATE_MISSING],
            )?;
            if let Some(trel) = trel_opt.filter(|s| !s.trim().is_empty()) {
                if !paths_to_unlink.contains(&trel) {
                    paths_to_unlink.push(trel);
                }
            }
            res.freed_bytes = res.freed_bytes.saturating_add(tsz.max(0) as u64);
        }

        tx.commit()?;
        Ok((res, paths_to_unlink))
    }

    pub fn reset_all_local_media_state_for_vault_switch(&self) -> Result<usize> {
        let updated = self.conn.execute(
            "UPDATE media_objects
             SET local_state = 0, local_rel_path = NULL
             WHERE local_state != 0 OR local_rel_path IS NOT NULL",
            [],
        )?;
        Ok(updated)
    }

    pub(super) fn query_media_hub_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        filter: &MediaHubQueryDto,
    ) -> Result<MediaHubPageDto> {
        let limit = filter.limit.unwrap_or(60).clamp(1, 200);
        let mask = media_hub_category_mask(filter.category.as_deref());
        let subcat = filter
            .category
            .as_deref()
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_else(|| "all".to_string());
        let tid_filter = filter
            .thread_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let sender_filter = filter
            .sender_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let text_q = filter
            .query
            .as_deref()
            .map(|s| strip_vi_accents(s.trim()).to_ascii_lowercase())
            .filter(|s| !s.is_empty());
        let local_only = filter.local_only.unwrap_or(false);
        let min_size = filter.min_size_bytes.unwrap_or(0);
        let has_cursor = filter.before_ts.is_some();
        let cursor_ts = filter.before_ts.unwrap_or(i64::MAX);
        let cursor_mid = filter.before_msg_id.as_deref().unwrap_or("");
        let now_ms = super::current_store_now_ms();
        let page_encrypted = cipher.is_page_encrypted();
        let sql_filters_sender = sender_filter.is_some() && page_encrypted;

        let sql_scan_limit = if (sender_filter.is_some() && !sql_filters_sender)
            || text_q.is_some()
            || subcat == "doc"
            || subcat == "archive"
        {
            (limit * 20).clamp(400, 4000) as i64
        } else {
            (limit * 4).clamp(120, 1000) as i64
        };

        let thread_meta = load_thread_meta_map_on_conn(conn, cipher);

        struct RawHubRow {
            thread_id: String,
            msg_id: String,
            enc_sender_id: String,
            enc_sender_name: String,
            enc_text: String,
            msg_type: String,
            ts: i64,
            index_mask: i64,
            enc_att_url: Option<String>,
            enc_att_name: Option<String>,
            enc_thumb: String,
            duration_ms: i64,
            sha256: Option<String>,
            mime: Option<String>,
            size_bytes: u64,
            local_cached: bool,
            cloud_synced: bool,
            is_pinned_media: bool,
        }

        let map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<RawHubRow> {
            Ok(RawHubRow {
                thread_id: r.get(0)?,
                msg_id: r.get(1)?,
                enc_sender_id: r.get(2)?,
                enc_sender_name: r.get(3)?,
                enc_text: r.get(4)?,
                msg_type: r.get(5)?,
                ts: r.get(6)?,
                index_mask: r.get(7)?,
                enc_att_url: r.get(8)?,
                enc_att_name: r.get(9)?,
                enc_thumb: r.get::<_, String>(10).unwrap_or_default(),
                duration_ms: r.get::<_, i64>(11).unwrap_or(0),
                sha256: r.get(12)?,
                mime: r.get(13)?,
                size_bytes: r.get::<_, i64>(14)?.max(0) as u64,
                local_cached: r.get::<_, i64>(15)? != 0,
                cloud_synced: r.get::<_, i64>(16)? != 0,
                is_pinned_media: r.get::<_, i64>(17)? > 0,
            })
        };

        let mut sql = String::new();
        let mut sql_params: Vec<rusqlite::types::Value> = Vec::with_capacity(10);

        match (local_only, tid_filter) {
            (true, None) => {
                sql_params.push(rusqlite::types::Value::Integer(mask));
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                sql.push_str(
                    "SELECT m.thread_id, m.msg_id, m.sender_id, m.sender_name, m.text, m.msg_type, m.ts,
                            m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.duration_ms,
                            o.sha256, o.mime, COALESCE(o.size_bytes, 0), COALESCE(o.local_state, 0),
                            CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END,
                            COALESCE(o.pin_count, 0)
                     FROM media_objects o
                     CROSS JOIN message_media mm
                       ON mm.sha256 = o.sha256 AND mm.variant = 'primary'
                     CROSS JOIN messages m
                       ON m.thread_id = mm.thread_id AND m.msg_id = mm.msg_id
                     WHERE o.local_state = 1
                       AND m.is_recalled = 0
                       AND (m.index_mask & 31) != 0
                       AND (m.index_mask & ?1) != 0
                       AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                       AND NOT EXISTS (
                           SELECT 1 FROM main.threads ht
                           WHERE ht.id = m.thread_id AND ht.is_hidden != 0
                       )",
                );
                if min_size > 0 {
                    sql_params.push(rusqlite::types::Value::Integer(min_size as i64));
                    sql.push_str(&format!(" AND o.size_bytes >= ?{}", sql_params.len()));
                }
            }
            (true, Some(tid)) => {
                sql_params.push(rusqlite::types::Value::Text(tid.to_string()));
                sql_params.push(rusqlite::types::Value::Integer(mask));
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                sql.push_str(
                    "SELECT m.thread_id, m.msg_id, m.sender_id, m.sender_name, m.text, m.msg_type, m.ts,
                            m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.duration_ms,
                            o.sha256, o.mime, COALESCE(o.size_bytes, 0), COALESCE(o.local_state, 0),
                            CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END,
                            COALESCE(o.pin_count, 0)
                     FROM message_media mm
                     CROSS JOIN media_objects o
                       ON o.sha256 = mm.sha256 AND o.local_state = 1
                     CROSS JOIN messages m
                       ON m.thread_id = mm.thread_id AND m.msg_id = mm.msg_id
                     WHERE mm.thread_id = ?1
                       AND mm.variant = 'primary'
                       AND m.is_recalled = 0
                       AND (m.index_mask & 31) != 0
                       AND (m.index_mask & ?2) != 0
                       AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)",
                );
                if min_size > 0 {
                    sql_params.push(rusqlite::types::Value::Integer(min_size as i64));
                    sql.push_str(&format!(" AND o.size_bytes >= ?{}", sql_params.len()));
                }
            }
            (false, Some(tid)) => {
                sql_params.push(rusqlite::types::Value::Text(tid.to_string()));
                sql_params.push(rusqlite::types::Value::Integer(mask));
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                let partial_hint = if (mask & !3) == 0 {
                    " AND (m.index_mask & 3) != 0"
                } else if (mask & !12) == 0 {
                    " AND (m.index_mask & 12) != 0"
                } else if mask == 16 {
                    " AND (m.index_mask & 16) != 0"
                } else {
                    ""
                };
                sql.push_str(
                    "SELECT m.thread_id, m.msg_id, m.sender_id, m.sender_name, m.text, m.msg_type, m.ts,
                            m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.duration_ms,
                            o.sha256, o.mime, COALESCE(o.size_bytes, 0), COALESCE(o.local_state, 0),
                            CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END,
                            COALESCE(o.pin_count, 0)
                     FROM messages m
                     LEFT JOIN message_media mm
                       ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
                     LEFT JOIN media_objects o ON o.sha256 = mm.sha256
                     WHERE m.thread_id = ?1
                       AND m.is_recalled = 0",
                );
                sql.push_str(partial_hint);
                sql.push_str(
                    " AND (m.index_mask & ?2) != 0
                       AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)",
                );
                if min_size > 0 {
                    sql_params.push(rusqlite::types::Value::Integer(min_size as i64));
                    sql.push_str(&format!(
                        " AND COALESCE(o.size_bytes, 0) >= ?{}",
                        sql_params.len()
                    ));
                }
            }
            (false, None) => {
                sql_params.push(rusqlite::types::Value::Integer(mask));
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                sql.push_str(
                    "SELECT m.thread_id, m.msg_id, m.sender_id, m.sender_name, m.text, m.msg_type, m.ts,
                            m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.duration_ms,
                            o.sha256, o.mime, COALESCE(o.size_bytes, 0), COALESCE(o.local_state, 0),
                            CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END,
                            COALESCE(o.pin_count, 0)
                     FROM messages m
                     LEFT JOIN message_media mm
                       ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
                     LEFT JOIN media_objects o ON o.sha256 = mm.sha256
                     WHERE m.is_recalled = 0
                       AND (m.index_mask & 31) != 0
                       AND (m.index_mask & ?1) != 0
                       AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                       AND NOT EXISTS (
                           SELECT 1 FROM main.threads ht
                           WHERE ht.id = m.thread_id AND ht.is_hidden != 0
                       )",
                );
                if min_size > 0 {
                    sql_params.push(rusqlite::types::Value::Integer(min_size as i64));
                    sql.push_str(&format!(
                        " AND COALESCE(o.size_bytes, 0) >= ?{}",
                        sql_params.len()
                    ));
                }
            }
        }

        if has_cursor {
            sql_params.push(rusqlite::types::Value::Integer(cursor_ts));
            let ts_idx = sql_params.len();
            sql_params.push(rusqlite::types::Value::Text(cursor_mid.to_string()));
            let mid_idx = sql_params.len();
            sql.push_str(&format!(" AND (m.ts, m.msg_id) < (?{ts_idx}, ?{mid_idx})"));
        }
        if sql_filters_sender {
            if let Some(want_sid) = sender_filter {
                sql_params.push(rusqlite::types::Value::Text(want_sid.to_string()));
                sql.push_str(&format!(" AND TRIM(m.sender_id) = ?{}", sql_params.len()));
            }
        }
        sql_params.push(rusqlite::types::Value::Integer(sql_scan_limit));
        sql.push_str(&format!(
            " ORDER BY m.ts DESC, m.msg_id DESC LIMIT ?{}",
            sql_params.len()
        ));

        let raw_rows: Vec<RawHubRow> = {
            let mut stmt = conn.prepare_cached(&sql)?;
            let out = stmt
                .query_map(rusqlite::params_from_iter(sql_params), map_row)?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };

        let mut items: Vec<MediaHubItemDto> = Vec::with_capacity(limit + 1);
        let mut scanned_rows = 0i64;
        let mut last_scanned_cursor: Option<(i64, String)> = None;

        for r in raw_rows {
            scanned_rows += 1;
            last_scanned_cursor = Some((r.ts, r.msg_id.clone()));

            let aad = msg_aad(&r.thread_id, &r.msg_id);
            let sender_id = cipher.decrypt_str(&aad, &r.enc_sender_id).unwrap_or_default();
            if let Some(want_sid) = sender_filter {
                if sender_id.trim() != want_sid {
                    continue;
                }
            }
            let att_name = cipher
                .decrypt_opt(&aad, r.enc_att_name)
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if att_name
                .as_deref()
                .is_some_and(|n| n.starts_with("teza-") || n.starts_with("sticker:"))
            {
                continue;
            }
            if matches!(subcat.as_str(), "doc" | "archive")
                && !matches_file_subcategory(&subcat, att_name.as_deref(), r.mime.as_deref())
            {
                continue;
            }

            let sender_name = cipher
                .decrypt_str(&aad, &r.enc_sender_name)
                .unwrap_or_default();
            let text = cipher.decrypt_str(&aad, &r.enc_text).unwrap_or_default();
            let att_url = cipher
                .decrypt_opt(&aad, r.enc_att_url)
                .ok()
                .flatten()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let thumb_url = if r.enc_thumb.is_empty() {
                None
            } else {
                cipher
                    .decrypt_str(&aad, &r.enc_thumb)
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
            };
            let (thread_title, _avatar, thread_kind) = thread_meta
                .get(&r.thread_id)
                .cloned()
                .unwrap_or_else(|| (r.thread_id.clone(), String::new(), "direct".to_string()));

            if let Some(ref q) = text_q {
                let hay = strip_vi_accents(&format!(
                    "{} {} {} {}",
                    att_name.as_deref().unwrap_or(""),
                    text,
                    sender_name,
                    thread_title
                ))
                .to_ascii_lowercase();
                if !hay.contains(q.as_str()) {
                    continue;
                }
            }

            let category = classify_index_mask_category(r.index_mask).to_string();
            items.push(MediaHubItemDto {
                thread_id: r.thread_id,
                thread_title,
                thread_kind,
                msg_id: r.msg_id,
                sender_id,
                sender_name,
                ts: r.ts,
                category,
                msg_type: r.msg_type,
                text,
                attachment_url: att_url,
                attachment_name: att_name,
                thumb_url,
                duration_ms: (r.duration_ms > 0).then_some(r.duration_ms as u64),
                local_cached: r.local_cached,
                cloud_synced: r.cloud_synced,
                is_pinned_media: r.is_pinned_media,
                size_bytes: r.size_bytes,
                sha256: r.sha256,
                mime: r.mime,
            });

            if items.len() > limit {
                break;
            }
        }

        let hit_item_limit = items.len() > limit;
        let hit_scan_cap = scanned_rows >= sql_scan_limit;
        let has_more = hit_item_limit || hit_scan_cap;
        if hit_item_limit {
            items.truncate(limit);
        }
        let (next_before_ts, next_before_msg_id) = if hit_item_limit {
            items
                .last()
                .map(|last| (Some(last.ts), Some(last.msg_id.clone())))
                .unwrap_or((None, None))
        } else if hit_scan_cap {
            last_scanned_cursor
                .map(|(ts, mid)| (Some(ts), Some(mid)))
                .unwrap_or((None, None))
        } else if let Some(last) = items.last() {
            (Some(last.ts), Some(last.msg_id.clone()))
        } else if let Some((ts, mid)) = last_scanned_cursor {
            (Some(ts), Some(mid))
        } else {
            (None, None)
        };
        let total_local_bytes_in_page = items
            .iter()
            .filter(|it| it.local_cached)
            .map(|it| it.size_bytes)
            .sum();

        Ok(MediaHubPageDto {
            items,
            has_more,
            next_before_ts,
            next_before_msg_id,
            total_local_bytes_in_page,
        })
    }

    pub fn query_media_hub(&self, filter: &MediaHubQueryDto) -> Result<MediaHubPageDto> {
        Self::query_media_hub_with_conn(&self.conn, &self.cipher, filter)
    }

    pub(super) fn list_media_hub_senders_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: Option<&str>,
        category: Option<&str>,
    ) -> Result<Vec<MediaHubSenderOptionDto>> {
        let mask = media_hub_category_mask(category);
        let tid_filter = thread_id.map(str::trim).filter(|s| !s.is_empty());
        let now_ms = super::current_store_now_ms();
        let raw_rows: Vec<(String, String, String, String)> = if let Some(tid) = tid_filter {
            let mut stmt = conn.prepare_cached(
                "SELECT thread_id, msg_id, sender_id, sender_name
                 FROM messages
                 WHERE thread_id = ?1
                   AND is_recalled = 0
                   AND (index_mask & ?2) != 0
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT 4000",
            )?;
            let out = stmt
                .query_map(params![tid, mask, now_ms], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        } else {
            let mut stmt = conn.prepare_cached(
                "SELECT m.thread_id, m.msg_id, m.sender_id, m.sender_name
                 FROM messages m
                 WHERE m.is_recalled = 0
                   AND (m.index_mask & 31) != 0
                   AND (m.index_mask & ?1) != 0
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                   AND NOT EXISTS (
                       SELECT 1 FROM main.threads ht
                       WHERE ht.id = m.thread_id AND ht.is_hidden != 0
                   )
                 ORDER BY m.ts DESC, m.msg_id DESC
                 LIMIT 4000",
            )?;
            let out = stmt
                .query_map(params![mask, now_ms], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };
        let mut counts: HashMap<String, (String, usize)> = HashMap::new();
        for (tid, mid, enc_sid, enc_sname) in raw_rows {
            let aad = msg_aad(&tid, &mid);
            let sid = cipher.decrypt_str(&aad, &enc_sid).unwrap_or_default();
            let clean_sid = sid.trim();
            if clean_sid.is_empty() {
                continue;
            }
            let sname = cipher.decrypt_str(&aad, &enc_sname).unwrap_or_default();
            let clean_name = sname.trim();
            counts
                .entry(clean_sid.to_string())
                .and_modify(|(cur_name, cnt)| {
                    *cnt += 1;
                    if (cur_name.is_empty() || cur_name == clean_sid) && !clean_name.is_empty() {
                        *cur_name = clean_name.to_string();
                    }
                })
                .or_insert_with(|| {
                    (
                        if clean_name.is_empty() {
                            clean_sid.to_string()
                        } else {
                            clean_name.to_string()
                        },
                        1,
                    )
                });
        }
        let mut out: Vec<MediaHubSenderOptionDto> = counts
            .into_iter()
            .map(|(sender_id, (sender_name, count))| MediaHubSenderOptionDto {
                sender_id,
                sender_name,
                count,
            })
            .collect();
        out.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.sender_name.cmp(&b.sender_name)));
        out.truncate(150);
        Ok(out)
    }

    pub fn list_media_hub_senders(
        &self,
        thread_id: Option<&str>,
        category: Option<&str>,
    ) -> Result<Vec<MediaHubSenderOptionDto>> {
        Self::list_media_hub_senders_with_conn(&self.conn, &self.cipher, thread_id, category)
    }
}

#[cfg(test)]
mod media_management_tests {
    use super::*;
    use crate::chat::{MessageDto, ThreadDto, ThreadKind};
    use std::path::Path;

    fn mk_thread(id: &str, title: &str, kind: ThreadKind) -> ThreadDto {
        ThreadDto {
            id: id.into(),
            title: title.into(),
            avatar: String::new(),
            kind,
            last_preview: String::new(),
            last_ts: 1000,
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
            original_name: String::new(),
            alias: String::new(),
            birthday_sdob: String::new(),
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn mk_msg(
        thread_id: &str,
        msg_id: &str,
        sender_id: &str,
        sender_name: &str,
        msg_type: &str,
        text: &str,
        ts: i64,
        url: Option<&str>,
        name: Option<&str>,
    ) -> MessageDto {
        MessageDto {
            msg_id: msg_id.into(),
            cli_msg_id: None,
            thread_id: thread_id.into(),
            sender_id: sender_id.into(),
            sender_name: sender_name.into(),
            text: text.into(),
            msg_type: msg_type.into(),
            ts,
            is_outgoing: sender_id == "me",
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: url.map(str::to_string),
            attachment_name: name.map(str::to_string),
            ..Default::default()
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn mk_obj(
        sha: &str,
        kind: &str,
        mime: &str,
        size_bytes: u64,
        rel: Option<&str>,
        pin_count: u32,
        thumb_sha: Option<&str>,
        cloud_id: Option<&str>,
    ) -> MediaObjectRecord {
        MediaObjectRecord {
            sha256: sha.into(),
            kind: kind.into(),
            mime: mime.into(),
            size_bytes,
            thumb_sha256: thumb_sha.map(str::to_string),
            width: None,
            height: None,
            duration_ms: None,
            local_state: if rel.is_some() {
                MEDIA_LOCAL_STATE_LOCAL
            } else {
                MEDIA_LOCAL_STATE_MISSING
            },
            local_rel_path: rel.map(str::to_string),
            is_encrypted: false,
            pin_count,
            created_ts: 1000,
            last_accessed_ts: 1000,
            cloud_provider: cloud_id.map(|_| "gdrive".to_string()),
            cloud_file_id: cloud_id.map(str::to_string),
            cloud_encrypted: false,
            cloud_key_ver: 0,
            cloud_synced_ts: cloud_id.map(|_| 1000),
        }
    }

    fn link_msg(store: &MessageStore, tid: &str, mid: &str, sha: &str, name: Option<&str>) {
        store
            .link_message_media(&MessageMediaRecord {
                thread_id: tid.into(),
                msg_id: mid.into(),
                variant: "primary".into(),
                url_hash: format!("uh-{tid}-{mid}"),
                sha256: Some(sha.into()),
                original_name: name.map(str::to_string),
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: 1000,
            })
            .unwrap();
    }

    #[test]
    fn thread_storage_usage_and_safe_cleanup_respect_shared_and_pinned_blobs() {
        let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
        store
            .upsert_thread(&mk_thread("t_heavy", "Nhóm Thiết Kế", ThreadKind::Group))
            .unwrap();
        store
            .upsert_thread(&mk_thread("t_other", "Anh Minh", ThreadKind::Direct))
            .unwrap();

        store
            .upsert_message(&mk_msg(
                "t_heavy",
                "m1",
                "u1",
                "Lan",
                "chat.photo",
                "[Ảnh]",
                1001,
                Some("https://b-f1-zpg-r.zdn.vn/photo1.jpg"),
                Some("banner.jpg"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t_heavy",
                "m2",
                "u2",
                "Minh",
                "chat.video",
                "[Video]",
                1002,
                Some("https://b-f1-zpg-r.zdn.vn/clip.mp4"),
                Some("demo.mp4"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t_heavy",
                "m3",
                "u1",
                "Lan",
                "share.file",
                "[Tệp]",
                1003,
                Some("https://b-f1-zpg-r.zdn.vn/shared.pdf"),
                Some("hop-dong.pdf"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t_heavy",
                "m4",
                "me",
                "Tôi",
                "share.file",
                "[Tệp]",
                1004,
                Some("https://b-f1-zpg-r.zdn.vn/pinned.zip"),
                Some("backup.zip"),
            ))
            .unwrap();

        store
            .upsert_message(&mk_msg(
                "t_other",
                "o1",
                "u2",
                "Minh",
                "share.file",
                "[Tệp]",
                1005,
                Some("https://b-f1-zpg-r.zdn.vn/shared.pdf"),
                Some("hop-dong.pdf"),
            ))
            .unwrap();

        store
            .upsert_media_object(&mk_obj(
                "sha_thumb",
                "thumb",
                "image/jpeg",
                500,
                Some("blobs/th.bin"),
                0,
                None,
                None,
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "sha_photo",
                "image",
                "image/jpeg",
                2_000,
                Some("blobs/p1.bin"),
                0,
                None,
                Some("gd_p1"),
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "sha_video",
                "video",
                "video/mp4",
                10_000,
                Some("blobs/v1.bin"),
                0,
                Some("sha_thumb"),
                None,
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "sha_shared",
                "file",
                "application/pdf",
                4_000,
                Some("blobs/shared.bin"),
                0,
                None,
                None,
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "sha_pinned",
                "file",
                "application/zip",
                3_000,
                Some("blobs/pinned.bin"),
                1,
                None,
                None,
            ))
            .unwrap();

        link_msg(&store, "t_heavy", "m1", "sha_photo", Some("banner.jpg"));
        link_msg(&store, "t_heavy", "m2", "sha_video", Some("demo.mp4"));
        link_msg(&store, "t_heavy", "m3", "sha_shared", Some("hop-dong.pdf"));
        link_msg(&store, "t_heavy", "m4", "sha_pinned", Some("backup.zip"));
        link_msg(&store, "t_other", "o1", "sha_shared", Some("hop-dong.pdf"));

        let ranking = store.list_local_storage_by_thread(10).unwrap();
        assert_eq!(ranking.len(), 2);
        assert_eq!(ranking[0].thread_id, "t_heavy");
        assert_eq!(ranking[0].thread_title, "Nhóm Thiết Kế");
        assert_eq!(ranking[0].total_bytes, 19_000);
        assert_eq!(ranking[0].image_bytes, 2_000);
        assert_eq!(ranking[0].video_bytes, 10_000);
        assert_eq!(ranking[0].file_bytes, 7_000);
        assert_eq!(ranking[0].pinned_bytes, 3_000);
        assert_eq!(ranking[1].thread_id, "t_other");
        assert_eq!(ranking[1].total_bytes, 4_000);

        let video_only = vec!["video".to_string()];
        let (res_vid, paths_vid) = store
            .clear_local_media_for_thread("t_heavy", Some(&video_only), false, false)
            .unwrap();
        assert_eq!(res_vid.removed_objects, 1);
        assert_eq!(res_vid.freed_bytes, 10_500);
        assert!(paths_vid.contains(&"blobs/v1.bin".to_string()));
        assert!(paths_vid.contains(&"blobs/th.bin".to_string()));
        assert_eq!(
            store.get_media_object("sha_photo").unwrap().unwrap().local_state,
            MEDIA_LOCAL_STATE_LOCAL
        );
        assert!(store.get_message("t_heavy", "m2").unwrap().is_some());

        let (res_all, paths_all) = store
            .clear_local_media_for_thread("t_heavy", None, false, false)
            .unwrap();
        assert_eq!(res_all.removed_objects, 1);
        assert_eq!(res_all.freed_bytes, 2_000);
        assert_eq!(res_all.skipped_shared, 1);
        assert_eq!(res_all.skipped_pinned, 1);
        assert_eq!(paths_all, vec!["blobs/p1.bin".to_string()]);
        let photo_after = store.get_media_object("sha_photo").unwrap().unwrap();
        assert_eq!(photo_after.local_state, MEDIA_LOCAL_STATE_MISSING);
        assert_eq!(photo_after.cloud_file_id.as_deref(), Some("gd_p1"));

        let (ev_res, ev_paths) = store
            .evict_local_media_for_messages(
                &[
                    ("t_heavy".to_string(), "m3".to_string()),
                    ("t_heavy".to_string(), "m4".to_string()),
                ],
                false,
            )
            .unwrap();
        assert_eq!(ev_res.removed_objects, 0);
        assert_eq!(ev_res.skipped_shared, 1);
        assert_eq!(ev_res.skipped_pinned, 1);
        assert!(ev_paths.is_empty());

        let (ev_res2, ev_paths2) = store
            .evict_local_media_for_messages(
                &[
                    ("t_heavy".to_string(), "m3".to_string()),
                    ("t_other".to_string(), "o1".to_string()),
                    ("t_heavy".to_string(), "m4".to_string()),
                ],
                true,
            )
            .unwrap();
        assert_eq!(ev_res2.removed_objects, 2);
        assert_eq!(ev_res2.freed_bytes, 7_000);
        assert_eq!(ev_paths2.len(), 2);

        let after_usage = store.get_thread_local_storage_usage("t_heavy").unwrap();
        assert_eq!(after_usage.total_bytes, 0);
        assert_eq!(after_usage.object_count, 0);
    }

    #[test]
    fn clear_thread_media_with_delete_messages_updates_preview_and_tombstones() {
        let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
        store
            .upsert_thread(&mk_thread("t_del", "Phòng Họp", ThreadKind::Direct))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t_del",
                "m_txt",
                "u1",
                "An",
                "chat.text",
                "Nhớ giữ biên bản text này nhé",
                1000,
                None,
                None,
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t_del",
                "m_img",
                "u1",
                "An",
                "chat.photo",
                "[Ảnh]",
                2000,
                Some("https://b-f1-zpg-r.zdn.vn/del1.jpg"),
                Some("del1.jpg"),
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "sha_del_img",
                "image",
                "image/jpeg",
                8_000,
                Some("blobs/del1.bin"),
                0,
                None,
                None,
            ))
            .unwrap();
        link_msg(&store, "t_del", "m_img", "sha_del_img", Some("del1.jpg"));

        let (res, paths) = store
            .clear_local_media_for_thread("t_del", None, false, true)
            .unwrap();
        assert_eq!(res.removed_messages, 1);
        assert_eq!(res.removed_objects, 1);
        assert_eq!(res.freed_bytes, 8_000);
        assert_eq!(paths, vec!["blobs/del1.bin".to_string()]);
        assert!(store.get_message("t_del", "m_img").unwrap().is_none());
        assert!(store.get_message("t_del", "m_txt").unwrap().is_some());

        let threads = store.list_threads(crate::chat::FolderFilter::All).unwrap();
        let t = threads.iter().find(|t| t.id == "t_del").unwrap();
        assert_eq!(t.last_preview, "Nhớ giữ biên bản text này nhé");
    }

    #[test]
    fn media_hub_query_filters_and_paginates_across_threads() {
        let mut store = MessageStore::open(Path::new(":memory:")).unwrap();
        store
            .upsert_thread(&mk_thread("t1", "Dự Án Alpha", ThreadKind::Group))
            .unwrap();
        store
            .upsert_thread(&mk_thread("t2", "Kế Toán", ThreadKind::Direct))
            .unwrap();

        store
            .upsert_message(&mk_msg(
                "t1",
                "m1",
                "u_an",
                "Nguyễn An",
                "chat.photo",
                "Ảnh công trường",
                1000,
                Some("https://b-f1-zpg-r.zdn.vn/a.jpg"),
                Some("cong-truong.jpg"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t1",
                "m2",
                "u_binh",
                "Trần Bình",
                "share.file",
                "[Tập tin]",
                2000,
                Some("https://b-f1-zpg-r.zdn.vn/b.pdf"),
                Some("Báo Cáo Tháng 12.pdf"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t2",
                "m3",
                "u_an",
                "Nguyễn An",
                "share.file",
                "[Tập tin]",
                3000,
                Some("https://b-f1-zpg-r.zdn.vn/c.zip"),
                Some("source-backup.zip"),
            ))
            .unwrap();
        store
            .upsert_message(&mk_msg(
                "t2",
                "m4",
                "u_binh",
                "Trần Bình",
                "chat.text",
                "Xem tài liệu tại https://docs.example.com/spec nhé",
                4000,
                None,
                None,
            ))
            .unwrap();

        store
            .upsert_media_object(&mk_obj(
                "s1",
                "image",
                "image/jpeg",
                1_500_000,
                Some("blobs/s1.bin"),
                0,
                None,
                None,
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "s2",
                "file",
                "application/pdf",
                6_000_000,
                None,
                0,
                None,
                Some("gd_s2"),
            ))
            .unwrap();
        store
            .upsert_media_object(&mk_obj(
                "s3",
                "file",
                "application/zip",
                25_000_000,
                Some("blobs/s3.bin"),
                1,
                None,
                None,
            ))
            .unwrap();

        link_msg(&store, "t1", "m1", "s1", Some("cong-truong.jpg"));
        link_msg(&store, "t1", "m2", "s2", Some("Báo Cáo Tháng 12.pdf"));
        link_msg(&store, "t2", "m3", "s3", Some("source-backup.zip"));

        let docs = store
            .query_media_hub(&MediaHubQueryDto {
                category: Some("doc".into()),
                query: Some("bao cao".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(docs.items.len(), 1);
        assert_eq!(docs.items[0].msg_id, "m2");
        assert!(docs.items[0].cloud_synced);
        assert!(!docs.items[0].local_cached);
        assert_eq!(docs.items[0].size_bytes, 6_000_000);
        assert_eq!(docs.total_local_bytes_in_page, 0);

        let archives = store
            .query_media_hub(&MediaHubQueryDto {
                category: Some("archive".into()),
                local_only: Some(true),
                min_size_bytes: Some(20_000_000),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(archives.items.len(), 1);
        assert_eq!(archives.items[0].msg_id, "m3");
        assert!(archives.items[0].is_pinned_media);
        assert_eq!(archives.total_local_bytes_in_page, 25_000_000);

        let links = store
            .query_media_hub(&MediaHubQueryDto {
                category: Some("link".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(links.items.len(), 1);
        assert_eq!(links.items[0].msg_id, "m4");

        let p1 = store
            .query_media_hub(&MediaHubQueryDto {
                limit: Some(2),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(p1.items.len(), 2);
        assert!(p1.has_more);
        assert_eq!(p1.items[0].msg_id, "m4");
        assert_eq!(p1.items[1].msg_id, "m3");

        let p2 = store
            .query_media_hub(&MediaHubQueryDto {
                limit: Some(2),
                before_ts: p1.next_before_ts,
                before_msg_id: p1.next_before_msg_id.clone(),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(p2.items.len(), 2);
        assert!(!p2.has_more);
        assert_eq!(p2.items[0].msg_id, "m2");
        assert_eq!(p2.items[1].msg_id, "m1");

        let senders = store.list_media_hub_senders(None, None).unwrap();
        assert_eq!(senders.len(), 2);
        assert_eq!(senders[0].count, 2);
        assert_eq!(senders[1].count, 2);

        let only_an = store
            .query_media_hub(&MediaHubQueryDto {
                sender_id: Some("u_an".into()),
                ..Default::default()
            })
            .unwrap();
        assert_eq!(only_an.items.len(), 2);
        assert!(only_an.items.iter().all(|it| it.sender_id == "u_an"));
    }
}
