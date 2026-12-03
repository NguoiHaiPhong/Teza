use anyhow::Result;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::{message_media_aad, MessageStore};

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

    pub fn get_media_object(&self, sha256: &str) -> Result<Option<MediaObjectRecord>> {
        let obj = self
            .conn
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

    pub fn get_message_media_record(
        &self,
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
        let row: Option<RawMessageMediaRow> = self
            .conn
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
        let original_name = self.cipher.decrypt_opt(&aad, enc_name)?;
        let saved_user_path = self.cipher.decrypt_opt(&aad, enc_saved)?;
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

    pub fn lookup_media_by_url_hash(&self, url_hash: &str) -> Result<Option<MediaObjectRecord>> {
        if url_hash.trim().is_empty() {
            return Ok(None);
        }
        let obj = self
            .conn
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

    /// Looks up any non-empty decrypted `original_name` in `message_media` matching `url_hash`,
    /// preferring `'primary'` rows and most recently updated records.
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

    pub fn lookup_media_by_msg(
        &self,
        thread_id: &str,
        msg_id: &str,
        variant: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        let variant = if variant.trim().is_empty() {
            "primary"
        } else {
            variant.trim()
        };
        let obj = self
            .conn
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
            "SELECT sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms,
                    local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts,
                    cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts
             FROM media_objects
             WHERE local_state = 1 AND pin_count = 0 AND LOWER(kind) != 'thumb'
             ORDER BY last_accessed_ts ASC, created_ts ASC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![limit as i64], Self::decode_media_object_row)?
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

    pub fn compute_media_stats(&self) -> Result<MediaVaultStatsDto> {
        let stats = self.conn.query_row(
            r#"
            SELECT
                COALESCE(SUM(CASE WHEN local_state = 1 THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND pin_count > 0 THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND pin_count > 0 THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND LOWER(kind) IN ('image', 'photo', 'gif', 'sticker') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND LOWER(kind) = 'video' THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND LOWER(kind) IN ('voice', 'audio') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND LOWER(kind) NOT IN ('image', 'photo', 'gif', 'sticker', 'video', 'voice', 'audio', 'thumb') THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN local_state = 1 AND LOWER(kind) = 'thumb' THEN size_bytes ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' THEN 1 ELSE 0 END), 0),
                COALESCE(SUM(CASE WHEN cloud_file_id IS NOT NULL AND cloud_file_id != '' THEN size_bytes ELSE 0 END), 0)
            FROM media_objects
            "#,
            [],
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

    /// Removes `message_media` rows for `(thread_id, msg_id)` and deletes/evicts any now-unreferenced
    /// `media_objects` (plus their orphaned thumbnails), queueing unreferenced cloud blobs for Drive
    /// pruning and returning `local_rel_path`s to unlink outside DB lock.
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

    /// Removes poisoned cache links for `url_hash` (e.g. a 0-byte or non-image CDN edge response
    /// accidentally stored as `local_state = 1`) and cleans up any unreferenced 0-byte object rows.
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

}
