use anyhow::{bail, Result};
use rusqlite::{params, OptionalExtension};

use super::{
    compute_message_index_mask, local_day_of_month, msg_aad, thread_aad, MessageStore,
    KEY_CHECK_VALUE,
};

const CURRENT_SCHEMA_VERSION: &str = "4";

impl MessageStore {
    fn backfill_missing_schedule_anchor_days(&self) -> Result<()> {
        let missing_anchors: Vec<(String, i64)> = {
            let mut stmt = self.conn.prepare(
                "SELECT id, send_at_ts FROM scheduled_messages WHERE anchor_day IS NULL",
            )?;
            let out = stmt
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?)))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };
        if !missing_anchors.is_empty() {
            let tx = self.conn.unchecked_transaction()?;
            for (id, send_at_ts) in missing_anchors {
                if let Some(day) = local_day_of_month(send_at_ts) {
                    tx.execute(
                        "UPDATE scheduled_messages SET anchor_day = ?2 WHERE id = ?1 AND anchor_day IS NULL",
                        params![id, i64::from(day)],
                    )?;
                }
            }
            tx.commit()?;
        }
        Ok(())
    }

    fn try_fast_path_startup_check(&self) -> Result<bool> {
        let mut stmt = match self.conn.prepare(
            "SELECT k, v FROM store_meta
             WHERE k IN (
                 'schema_version',
                 'key_check',
                 'backfilled_recalled_updated_ts_v1',
                 'backfilled_index_mask_v1',
                 'migrated_legacy_plaintext_v1',
                 'normalized_ts_ms_v1',
                 'repaired_inflated_unread_v1'
             )",
        ) {
            Ok(s) => s,
            Err(_) => return Ok(false),
        };
        let mut schema_ver: Option<String> = None;
        let mut key_check: Option<String> = None;
        let mut has_recalled_bf = false;
        let mut has_mask_bf = false;
        let mut has_plaintext_mig = false;
        let mut has_ts_norm = false;
        let mut has_unread_repair = false;

        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let k: String = r.get(0)?;
            let v: String = r.get(1)?;
            match k.as_str() {
                "schema_version" => schema_ver = Some(v),
                "key_check" => key_check = Some(v),
                "backfilled_recalled_updated_ts_v1" => has_recalled_bf = v == "1",
                "backfilled_index_mask_v1" => has_mask_bf = v == "1",
                "migrated_legacy_plaintext_v1" => has_plaintext_mig = v == "1",
                "normalized_ts_ms_v1" => has_ts_norm = v == "1",
                "repaired_inflated_unread_v1" => has_unread_repair = v == "1",
                _ => {}
            }
        }
        drop(rows);
        drop(stmt);

        if schema_ver.as_deref() != Some(CURRENT_SCHEMA_VERSION)
            || !has_recalled_bf
            || !has_mask_bf
            || !has_plaintext_mig
            || !has_ts_norm
            || !has_unread_repair
        {
            return Ok(false);
        }
        let Some(stored_check) = key_check else {
            return Ok(false);
        };
        let val = self.cipher.decrypt_str(b"meta:v1", &stored_check)?;
        if val != KEY_CHECK_VALUE {
            bail!("Khóa mã hóa database không khớp");
        }
        self.backfill_missing_schedule_anchor_days()?;
        Ok(true)
    }

    pub(super) fn migrate(&self, db_existed: bool) -> Result<()> {
        if db_existed && self.try_fast_path_startup_check()? {
            return Ok(());
        }
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS store_meta (
                k TEXT PRIMARY KEY,
                v TEXT NOT NULL
            );
            CREATE TABLE IF NOT EXISTS threads (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                title_norm TEXT NOT NULL,
                avatar TEXT NOT NULL DEFAULT '',
                kind TEXT NOT NULL DEFAULT 'direct',
                last_preview TEXT NOT NULL DEFAULT '',
                last_ts INTEGER NOT NULL DEFAULT 0,
                unread_count INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                is_muted INTEGER NOT NULL DEFAULT 0
            );
            DROP INDEX IF EXISTS idx_threads_sort;
            CREATE INDEX IF NOT EXISTS idx_threads_sort
                ON threads(is_pinned DESC, last_ts DESC);

            CREATE TABLE IF NOT EXISTS chat_folders (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                icon TEXT NOT NULL DEFAULT 'folder',
                config_json TEXT NOT NULL,
                position INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS messages (
                msg_id TEXT NOT NULL,
                thread_id TEXT NOT NULL,
                sender_id TEXT NOT NULL,
                sender_name TEXT NOT NULL,
                text TEXT NOT NULL,
                text_norm TEXT NOT NULL,
                msg_type TEXT NOT NULL DEFAULT 'chat.text',
                ts INTEGER NOT NULL,
                is_outgoing INTEGER NOT NULL DEFAULT 0,
                is_recalled INTEGER NOT NULL DEFAULT 0,
                is_pinned INTEGER NOT NULL DEFAULT 0,
                quote_json TEXT,
                reactions_json TEXT NOT NULL DEFAULT '[]',
                attachment_url TEXT,
                attachment_name TEXT,
                updated_ts INTEGER NOT NULL DEFAULT 0,
                index_mask INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (thread_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_messages_thread_ts
                ON messages(thread_id, ts DESC);
            CREATE INDEX IF NOT EXISTS idx_messages_thread_ts_id
                ON messages(thread_id, ts DESC, msg_id DESC);

            CREATE TABLE IF NOT EXISTS message_translations (
                msg_id TEXT NOT NULL,
                target_lang TEXT NOT NULL,
                text_hash TEXT NOT NULL,
                provider TEXT NOT NULL DEFAULT '',
                translated_text TEXT NOT NULL,
                detected_source_lang TEXT,
                skipped INTEGER NOT NULL DEFAULT 0,
                updated_at INTEGER NOT NULL,
                PRIMARY KEY (msg_id, target_lang)
            );
            CREATE INDEX IF NOT EXISTS idx_msg_translations_msg
                ON message_translations(msg_id);

            CREATE TABLE IF NOT EXISTS media_objects (
                sha256 TEXT PRIMARY KEY,
                kind TEXT NOT NULL,
                mime TEXT NOT NULL,
                size_bytes INTEGER NOT NULL,
                thumb_sha256 TEXT,
                width INTEGER,
                height INTEGER,
                duration_ms INTEGER,
                local_state INTEGER NOT NULL DEFAULT 0,
                local_rel_path TEXT,
                is_encrypted INTEGER NOT NULL DEFAULT 1,
                pin_count INTEGER NOT NULL DEFAULT 0,
                created_ts INTEGER NOT NULL,
                last_accessed_ts INTEGER NOT NULL,
                cloud_provider TEXT,
                cloud_file_id TEXT,
                cloud_encrypted INTEGER NOT NULL DEFAULT 1,
                cloud_key_ver INTEGER NOT NULL DEFAULT 1,
                cloud_synced_ts INTEGER,
                cloud_excluded INTEGER NOT NULL DEFAULT 0,
                cloud_upload_fail_count INTEGER NOT NULL DEFAULT 0,
                cloud_upload_next_retry_ts INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_media_objects_lru
                ON media_objects(local_state, pin_count, last_accessed_ts ASC);
            CREATE INDEX IF NOT EXISTS idx_media_objects_cloud_pending
                ON media_objects(local_state, cloud_file_id);

            CREATE TABLE IF NOT EXISTS message_media (
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                variant TEXT NOT NULL DEFAULT 'primary',
                url_hash TEXT NOT NULL,
                sha256 TEXT,
                original_name TEXT,
                saved_user_path TEXT,
                cdn_status INTEGER NOT NULL DEFAULT 0,
                updated_ts INTEGER NOT NULL,
                PRIMARY KEY (thread_id, msg_id, variant)
            );
            CREATE INDEX IF NOT EXISTS idx_message_media_url_hash
                ON message_media(url_hash);
            CREATE INDEX IF NOT EXISTS idx_message_media_sha256
                ON message_media(sha256);

            CREATE TABLE IF NOT EXISTS gdrive_applied_deltas (
                delta_file_id TEXT PRIMARY KEY,
                applied_ts INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS gdrive_deleted_messages (
                thread_id TEXT NOT NULL,
                msg_id TEXT NOT NULL,
                deleted_ts INTEGER NOT NULL,
                local_mutation_ts INTEGER NOT NULL DEFAULT 0,
                PRIMARY KEY (thread_id, msg_id)
            );
            CREATE INDEX IF NOT EXISTS idx_gdrive_deleted_messages_mut
                ON gdrive_deleted_messages(local_mutation_ts);

            CREATE TABLE IF NOT EXISTS gdrive_deleted_threads (
                thread_id TEXT PRIMARY KEY,
                deleted_ts INTEGER NOT NULL,
                local_mutation_ts INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_gdrive_deleted_threads_mut
                ON gdrive_deleted_threads(local_mutation_ts);

            CREATE TABLE IF NOT EXISTS thread_clear_watermarks (
                thread_id TEXT PRIMARY KEY,
                cleared_before_ts INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS gdrive_pending_cloud_deletes (
                sha256 TEXT PRIMARY KEY,
                cloud_file_id TEXT NOT NULL,
                reason TEXT NOT NULL DEFAULT '',
                queued_ts INTEGER NOT NULL,
                retry_count INTEGER NOT NULL DEFAULT 0,
                next_retry_ts INTEGER NOT NULL DEFAULT 0,
                queued_pull_seq INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_gdrive_pending_cloud_deletes_ts
                ON gdrive_pending_cloud_deletes(queued_ts ASC);

            CREATE TABLE IF NOT EXISTS ai_messages (
                id TEXT PRIMARY KEY,
                session_id TEXT NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                model TEXT NOT NULL DEFAULT '',
                backend TEXT NOT NULL DEFAULT '',
                ts INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_messages_session_ts
                ON ai_messages(session_id, ts);

            CREATE TABLE IF NOT EXISTS ai_sessions (
                id TEXT PRIMARY KEY,
                title TEXT NOT NULL,
                created_ts INTEGER NOT NULL,
                updated_ts INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_ai_sessions_updated_ts
                ON ai_sessions(updated_ts DESC);

            CREATE TABLE IF NOT EXISTS scheduled_messages (
                id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                thread_title TEXT NOT NULL,
                thread_kind TEXT NOT NULL DEFAULT 'direct',
                text TEXT NOT NULL,
                attachment_path TEXT NOT NULL DEFAULT '',
                send_at_ts INTEGER NOT NULL,
                next_attempt_ts INTEGER,
                bypass_misfire INTEGER NOT NULL DEFAULT 0,
                anchor_day INTEGER,
                recurrence TEXT NOT NULL DEFAULT 'once',
                misfire_policy TEXT NOT NULL DEFAULT 'send_on_resume',
                misfire_grace_secs INTEGER NOT NULL DEFAULT 600,
                status TEXT NOT NULL DEFAULT 'pending',
                retry_count INTEGER NOT NULL DEFAULT 0,
                last_error TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                sent_at_ts INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_scheduled_messages_status_send_at
                ON scheduled_messages(status, send_at_ts);

            CREATE TABLE IF NOT EXISTS api_clients (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                token_hash TEXT NOT NULL UNIQUE,
                token_prefix TEXT NOT NULL,
                scopes TEXT NOT NULL,
                allowed_thread_ids_json TEXT NOT NULL DEFAULT '[]',
                rate_limit_per_min INTEGER NOT NULL DEFAULT 20,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at INTEGER NOT NULL,
                last_used_at INTEGER NOT NULL DEFAULT 0
            );

            CREATE TABLE IF NOT EXISTS api_audit_logs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                client_id TEXT NOT NULL,
                client_name TEXT NOT NULL,
                method TEXT NOT NULL,
                path TEXT NOT NULL,
                target_thread_id TEXT NOT NULL DEFAULT '',
                status_code INTEGER NOT NULL,
                outcome TEXT NOT NULL,
                detail TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_api_audit_logs_created_at
                ON api_audit_logs(created_at DESC);

            CREATE TABLE IF NOT EXISTS api_idempotency (
                client_id TEXT NOT NULL,
                idem_key TEXT NOT NULL,
                status_code INTEGER NOT NULL,
                response_json TEXT NOT NULL,
                request_hash TEXT NOT NULL DEFAULT '',
                created_at INTEGER NOT NULL,
                PRIMARY KEY (client_id, idem_key)
            );
            CREATE INDEX IF NOT EXISTS idx_api_idempotency_created_at
                ON api_idempotency(created_at);
            "#,
        )?;
        self.ensure_column("messages", "quote_json", "TEXT")?;
        self.ensure_column("messages", "reactions_json", "TEXT NOT NULL DEFAULT '[]'")?;
        self.ensure_column("messages", "cli_msg_id", "TEXT NOT NULL DEFAULT ''")?;
        self.ensure_column("messages", "reaction_actors_json", "TEXT NOT NULL DEFAULT ''")?;
        self.ensure_column("messages", "updated_ts", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("messages", "index_mask", "INTEGER NOT NULL DEFAULT 0")?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_messages_thread_cli_msg_id ON messages(thread_id, cli_msg_id)",
            [],
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_messages_updated_ts ON messages(updated_ts)",
            [],
        )?;
        self.conn.execute_batch(
            "CREATE INDEX IF NOT EXISTS idx_messages_mask_photo_video
                 ON messages(thread_id, ts DESC, msg_id DESC)
                 WHERE (index_mask & 3) != 0;
             CREATE INDEX IF NOT EXISTS idx_messages_mask_file_voice
                 ON messages(thread_id, ts DESC, msg_id DESC)
                 WHERE (index_mask & 12) != 0;
             CREATE INDEX IF NOT EXISTS idx_messages_mask_link
                 ON messages(thread_id, ts DESC, msg_id DESC)
                 WHERE (index_mask & 16) != 0;
             CREATE INDEX IF NOT EXISTS idx_messages_mask_pinned
                 ON messages(thread_id, ts DESC, msg_id DESC)
                 WHERE (index_mask & 32) != 0;
             CREATE INDEX IF NOT EXISTS idx_messages_mask_poll
                 ON messages(thread_id, ts ASC, msg_id ASC)
                 WHERE (index_mask & 64) != 0;",
        )?;
        let backfilled_recalled_updated_ts: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'backfilled_recalled_updated_ts_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled_recalled_updated_ts.is_none() {
            let tx = self.conn.unchecked_transaction()?;
            let has_unbackfilled_recalled: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE is_recalled = 1 AND updated_ts = 0)",
                [],
                |r| r.get(0),
            )?;
            if has_unbackfilled_recalled {
                let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
                tx.execute(
                    "UPDATE messages SET updated_ts = ?1 WHERE is_recalled = 1 AND updated_ts = 0",
                    params![mut_ts],
                )?;
            }
            tx.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('backfilled_recalled_updated_ts_v1', '1')",
                [],
            )?;
            tx.commit()?;
        }
        self.ensure_column("threads", "last_read_in_ts", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("threads", "peer_read_ts", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("threads", "muted_until_ts", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("threads", "is_archived", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("threads", "is_hidden", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("threads", "is_low_priority", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column("media_objects", "cloud_excluded", "INTEGER NOT NULL DEFAULT 0")?;
        self.ensure_column(
            "media_objects",
            "cloud_upload_fail_count",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column(
            "media_objects",
            "cloud_upload_next_retry_ts",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column(
            "gdrive_pending_cloud_deletes",
            "retry_count",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column(
            "gdrive_pending_cloud_deletes",
            "next_retry_ts",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column(
            "gdrive_pending_cloud_deletes",
            "queued_pull_seq",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_gdrive_pending_cloud_deletes_retry
             ON gdrive_pending_cloud_deletes(next_retry_ts ASC, queued_ts ASC)",
            [],
        )?;
        self.ensure_column("scheduled_messages", "next_attempt_ts", "INTEGER")?;
        self.ensure_column(
            "scheduled_messages",
            "bypass_misfire",
            "INTEGER NOT NULL DEFAULT 0",
        )?;
        self.ensure_column("scheduled_messages", "anchor_day", "INTEGER")?;
        self.conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_scheduled_messages_status_next_attempt
             ON scheduled_messages(status, next_attempt_ts)",
            [],
        )?;
        self.ensure_column(
            "api_idempotency",
            "request_hash",
            "TEXT NOT NULL DEFAULT ''",
        )?;
        self.backfill_missing_schedule_anchor_days()?;

        let existing_check: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'key_check' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;

        if let Some(ref stored) = existing_check {
            let val = self.cipher.decrypt_str(b"meta:v1", stored)?;
            if val != KEY_CHECK_VALUE {
                bail!("Khóa mã hóa database không khớp");
            }
        } else {
            // If DB already has encrypted rows without store_meta (defensive check), verify key works.
            if db_existed {
                let sample: Option<(String, String, String)> = self
                    .conn
                    .query_row(
                        "SELECT thread_id, msg_id, text FROM messages WHERE text LIKE 'enc:v1:%' LIMIT 1",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                if let Some((tid, mid, ct)) = sample {
                    self.cipher.decrypt_str(&msg_aad(&tid, &mid), &ct)?;
                }
            }
            let sealed_check = self.cipher.encrypt_str(b"meta:v1", KEY_CHECK_VALUE)?;
            self.conn.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('key_check', ?1)",
                params![sealed_check],
            )?;
        }

        let had_disk_fts: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages_fts')",
            [],
            |r| r.get(0),
        )?;
        if had_disk_fts {
            self.conn.execute_batch("DROP TABLE IF EXISTS messages_fts;")?;
        }

        let migrated_plaintext_done: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'migrated_legacy_plaintext_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        let migrated_rows = if migrated_plaintext_done.is_none() {
            let touched = self.migrate_legacy_plaintext_rows()?;
            self.conn.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('migrated_legacy_plaintext_v1', '1')",
                [],
            )?;
            touched
        } else {
            false
        };

        let normalized_ts_done: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'normalized_ts_ms_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if normalized_ts_done.is_none() {
            self.conn.execute_batch(
                "UPDATE threads SET last_ts = last_ts * 1000 WHERE last_ts >= 1000000000 AND last_ts < 10000000000;
                 UPDATE messages SET ts = ts * 1000 WHERE ts >= 1000000000 AND ts < 10000000000;
                 INSERT OR REPLACE INTO store_meta (k, v) VALUES ('normalized_ts_ms_v1', '1');",
            )?;
        }
        let fixed_unread: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'fixed_outgoing_unread_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if fixed_unread.is_none() {
            self.conn.execute_batch(
                "UPDATE threads
                 SET unread_count = 0
                 WHERE unread_count > 0
                   AND COALESCE(
                     (SELECT m.is_outgoing FROM messages m WHERE m.thread_id = threads.id ORDER BY m.ts DESC LIMIT 1),
                     0
                   ) = 1;
                 INSERT OR REPLACE INTO store_meta (k, v) VALUES ('fixed_outgoing_unread_v1', '1');",
            )?;
        }
        let backfilled_watermarks: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'backfill_read_watermarks_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled_watermarks.is_none() {
            self.conn.execute_batch(
                "UPDATE threads
                 SET peer_read_ts = MAX(
                     peer_read_ts,
                     COALESCE((SELECT MAX(m.ts) FROM messages m WHERE m.thread_id = threads.id AND m.is_outgoing = 0), 0)
                 )
                 WHERE peer_read_ts = 0;
                 UPDATE threads
                 SET last_read_in_ts = MAX(
                     last_read_in_ts,
                     COALESCE((SELECT MAX(m.ts) FROM messages m WHERE m.thread_id = threads.id AND m.is_outgoing = 0), last_ts)
                 )
                 WHERE unread_count = 0 AND last_read_in_ts = 0;
                 INSERT OR REPLACE INTO store_meta (k, v) VALUES ('backfill_read_watermarks_v1', '1');",
            )?;
        }
        let backfilled_index_mask: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'backfilled_index_mask_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled_index_mask.is_none() {
            let tx = self.conn.unchecked_transaction()?;
            let mut updates: Vec<(String, String, i64)> = Vec::new();
            {
                let mut stmt = tx.prepare(
                    "SELECT thread_id, msg_id, msg_type, text, is_recalled, is_pinned, attachment_url, attachment_name
                     FROM messages",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let thread_id: String = r.get(0)?;
                    let msg_id: String = r.get(1)?;
                    let msg_type: String = r.get(2)?;
                    let enc_text: String = r.get(3)?;
                    let is_recalled = r.get::<_, i64>(4)? != 0;
                    let is_pinned = r.get::<_, i64>(5)? != 0;
                    let enc_att_url: Option<String> = r.get(6)?;
                    let enc_att_name: Option<String> = r.get(7)?;
                    let aad = msg_aad(&thread_id, &msg_id);
                    let plain_text = self
                        .cipher
                        .decrypt_or_legacy(&aad, &enc_text)
                        .unwrap_or_default();
                    let plain_att_url = enc_att_url
                        .as_deref()
                        .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                    let plain_att_name = enc_att_name
                        .as_deref()
                        .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                    let mask = compute_message_index_mask(
                        &msg_id,
                        &msg_type,
                        &plain_text,
                        is_recalled,
                        is_pinned,
                        plain_att_url.as_deref(),
                        plain_att_name.as_deref(),
                    );
                    if mask != 0 {
                        updates.push((thread_id, msg_id, mask));
                    }
                }
            }
            if !updates.is_empty() {
                let mut upd = tx.prepare(
                    "UPDATE messages SET index_mask = ?3 WHERE thread_id = ?1 AND msg_id = ?2",
                )?;
                for (thread_id, msg_id, mask) in updates {
                    upd.execute(params![thread_id, msg_id, mask])?;
                }
            }
            tx.execute(
                "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('backfilled_index_mask_v1', '1')",
                [],
            )?;
            tx.commit()?;
        }
        let repaired_inflated_unread: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'repaired_inflated_unread_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if repaired_inflated_unread.is_none() {
            // One-time repair for threads whose `unread_count` was inflated by repeated WS queue replays.
            // Only clamps threads with `unread_count > 1` that have local messages so manual "Mark as Unread"
            // (`unread_count = 1`) and threads without cached history are preserved untouched.
            self.conn.execute_batch(
                "UPDATE threads
                 SET unread_count = MIN(
                     unread_count,
                     (SELECT COUNT(*)
                      FROM messages m
                      WHERE m.thread_id = threads.id
                        AND m.is_outgoing = 0
                        AND m.ts > MAX(
                            threads.last_read_in_ts,
                            COALESCE((SELECT MAX(o.ts) FROM messages o WHERE o.thread_id = threads.id AND o.is_outgoing = 1), 0)
                        ))
                 )
                 WHERE unread_count > 1
                   AND EXISTS (SELECT 1 FROM messages m WHERE m.thread_id = threads.id)
                   AND COALESCE((SELECT MAX(m.ts) FROM messages m WHERE m.thread_id = threads.id), 0) >= threads.last_ts;
                 INSERT OR REPLACE INTO store_meta (k, v) VALUES ('repaired_inflated_unread_v1', '1');",
            )?;
        }
        if had_disk_fts || migrated_rows {
            self.conn.execute_batch("VACUUM;")?;
        }
        self.conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('schema_version', ?1)",
            params![CURRENT_SCHEMA_VERSION],
        )?;
        Ok(())
    }

    fn migrate_legacy_plaintext_rows(&self) -> Result<bool> {
        let mut touched = false;

        let mut thread_stmt = self.conn.prepare(
            "SELECT id, title, avatar, last_preview, title_norm FROM threads
             WHERE title NOT LIKE 'enc:v1:%'
                OR avatar NOT LIKE 'enc:v1:%'
                OR last_preview NOT LIKE 'enc:v1:%'
                OR title_norm != ''",
        )?;
        let thread_rows = thread_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(thread_stmt);

        if !thread_rows.is_empty() {
            touched = true;
            let tx = self.conn.unchecked_transaction()?;
            for (id, title, avatar, last_preview) in thread_rows {
                let aad = thread_aad(&id);
                let enc_title = self.cipher.encrypt_if_plain(&aad, &title)?;
                let enc_avatar = self.cipher.encrypt_if_plain(&aad, &avatar)?;
                let enc_preview = self.cipher.encrypt_if_plain(&aad, &last_preview)?;
                tx.execute(
                    "UPDATE threads SET title = ?2, avatar = ?3, last_preview = ?4, title_norm = '' WHERE id = ?1",
                    params![id, enc_title, enc_avatar, enc_preview],
                )?;
            }
            tx.commit()?;
        }

        let mut msg_stmt = self.conn.prepare(
            "SELECT thread_id, msg_id, sender_id, sender_name, text, quote_json, reactions_json, attachment_url, attachment_name, text_norm
             FROM messages
             WHERE text NOT LIKE 'enc:v1:%'
                OR sender_name NOT LIKE 'enc:v1:%'
                OR sender_id NOT LIKE 'enc:v1:%'
                OR reactions_json NOT LIKE 'enc:v1:%'
                OR (quote_json IS NOT NULL AND quote_json NOT LIKE 'enc:v1:%')
                OR (attachment_url IS NOT NULL AND attachment_url NOT LIKE 'enc:v1:%')
                OR (attachment_name IS NOT NULL AND attachment_name NOT LIKE 'enc:v1:%')
                OR text_norm != ''",
        )?;
        let msg_rows = msg_stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, Option<String>>(7)?,
                    r.get::<_, Option<String>>(8)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(msg_stmt);

        if !msg_rows.is_empty() {
            touched = true;
            let tx = self.conn.unchecked_transaction()?;
            for (tid, mid, sid, sname, text, qj, rj, aurl, aname) in msg_rows {
                let aad = msg_aad(&tid, &mid);
                let enc_sid = self.cipher.encrypt_if_plain(&aad, &sid)?;
                let enc_sname = self.cipher.encrypt_if_plain(&aad, &sname)?;
                let enc_text = self.cipher.encrypt_if_plain(&aad, &text)?;
                let enc_qj = qj
                    .map(|s| self.cipher.encrypt_if_plain(&aad, &s))
                    .transpose()?;
                let enc_rj = self.cipher.encrypt_if_plain(&aad, &rj)?;
                let enc_aurl = aurl
                    .map(|s| self.cipher.encrypt_if_plain(&aad, &s))
                    .transpose()?;
                let enc_aname = aname
                    .map(|s| self.cipher.encrypt_if_plain(&aad, &s))
                    .transpose()?;
                tx.execute(
                    "UPDATE messages
                     SET sender_id = ?3, sender_name = ?4, text = ?5, text_norm = '',
                         quote_json = ?6, reactions_json = ?7, attachment_url = ?8, attachment_name = ?9
                     WHERE thread_id = ?1 AND msg_id = ?2",
                    params![tid, mid, enc_sid, enc_sname, enc_text, enc_qj, enc_rj, enc_aurl, enc_aname],
                )?;
            }
            tx.commit()?;
        }

        Ok(touched)
    }


    fn has_column(&self, table: &str, col: &str) -> Result<bool> {
        let sql = format!("PRAGMA table_info({table})");
        let mut stmt = self.conn.prepare(&sql)?;
        let exists = stmt
            .query_map([], |row| row.get::<_, String>(1))?
            .filter_map(std::result::Result::ok)
            .any(|name| name == col);
        Ok(exists)
    }

    fn ensure_column(&self, table: &str, col: &str, def: &str) -> Result<()> {
        if !self.has_column(table, col)? {
            self.conn
                .execute(&format!("ALTER TABLE {table} ADD COLUMN {col} {def}"), [])?;
        }
        Ok(())
    }

}
