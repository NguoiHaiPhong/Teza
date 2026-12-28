use anyhow::{bail, Context, Result};
use rusqlite::{params, Connection, OptionalExtension};
use std::path::{Path, PathBuf};

use super::{
    ai_msg_aad, ai_session_aad, api_audit_aad, api_idem_aad, compute_message_index_mask,
    folder_aad, fts_rebuild_on_disk_in_tx, local_day_of_month, message_media_aad, msg_aad,
    open_encrypted_split_rw, sched_aad, thread_aad, translation_aad, DbCipher, MessageStore,
    SplitDbPaths, KEY_CHECK_VALUE,
};
use crate::chat::parser::normalize_ts_ms;
use crate::chat::strip_vi_accents;

const CURRENT_SCHEMA_VERSION: &str = "5";
const MIGRATED_V5_RICH_MSG_COLS_KEY: &str = "migrated_v5_rich_msg_cols_v1";
const MIGRATED_V5_TEXT_STYLES_COL_KEY: &str = "migrated_v5_text_styles_col_v1";
const MIGRATED_V5_MINIAPP_TABLES_KEY: &str = "migrated_v5_miniapp_tables_v1";
const MIGRATED_V5_CONTACTS_INDEX_KEY: &str = "migrated_v5_contacts_index_v1";
const MIGRATED_V5_PHASE3_QM_TTL_KEY: &str = "migrated_v5_phase3_qm_ttl_v1";
const MIGRATED_V5_PHASE4_STICKER_CACHE_KEY: &str = "migrated_v5_phase4_sticker_cache_v1";
const MIGRATED_V5_GLOBAL_MEDIA_INDEX_KEY: &str = "migrated_v5_global_media_index_v1";
const MIGRATED_V5_GDRIVE_DELETED_MSG_TS_KEY: &str = "migrated_v5_gdrive_deleted_msg_ts_v1";
const MIGRATED_V5_MEDIA_LIBRARY_KEY: &str = "migrated_v5_media_library_v1";
const HIDDEN_CHAT_PIN_META_KEY: &str = "hidden_chat_pin_v1";
const HIDDEN_CHAT_PIN_AAD: &[u8] = b"meta:hidden_chat_pin_v1";

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

fn remove_sqlite_with_sidecars(path: &Path) {
    let _ = std::fs::remove_file(path);
    let _ = std::fs::remove_file(append_suffix(path, "-wal"));
    let _ = std::fs::remove_file(append_suffix(path, "-shm"));
    let _ = std::fs::remove_file(append_suffix(path, "-journal"));
}

fn legacy_table_exists(conn: &Connection, table: &str) -> Result<bool> {
    let exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
        params![table],
        |r| r.get(0),
    )?;
    Ok(exists)
}

fn legacy_has_col(conn: &Connection, table: &str, col: &str) -> Result<bool> {
    let sql = format!("PRAGMA table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(std::result::Result::ok)
        .any(|name| name == col);
    Ok(exists)
}

fn has_column_on_conn(conn: &Connection, schema: &str, table: &str, col: &str) -> Result<bool> {
    let sql = format!("PRAGMA {schema}.table_info({table})");
    let mut stmt = conn.prepare(&sql)?;
    let exists = stmt
        .query_map([], |row| row.get::<_, String>(1))?
        .filter_map(std::result::Result::ok)
        .any(|name| name == col);
    Ok(exists)
}

fn ensure_column_on_conn(
    conn: &Connection,
    schema: &str,
    table: &str,
    col: &str,
    def: &str,
) -> Result<()> {
    if !has_column_on_conn(conn, schema, table, col)? {
        conn.execute(
            &format!("ALTER TABLE {schema}.{table} ADD COLUMN {col} {def}"),
            [],
        )?;
    }
    Ok(())
}

fn init_v5_schema_on_conn(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS main.store_meta (
            k TEXT PRIMARY KEY,
            v TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS main.threads (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            title_norm TEXT NOT NULL DEFAULT '',
            original_name TEXT NOT NULL DEFAULT '',
            alias TEXT NOT NULL DEFAULT '',
            avatar TEXT NOT NULL DEFAULT '',
            kind TEXT NOT NULL DEFAULT 'direct',
            last_preview TEXT NOT NULL DEFAULT '',
            last_ts INTEGER NOT NULL DEFAULT 0,
            unread_count INTEGER NOT NULL DEFAULT 0,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            is_muted INTEGER NOT NULL DEFAULT 0,
            last_read_in_ts INTEGER NOT NULL DEFAULT 0,
            peer_read_ts INTEGER NOT NULL DEFAULT 0,
            muted_until_ts INTEGER NOT NULL DEFAULT 0,
            is_archived INTEGER NOT NULL DEFAULT 0,
            is_hidden INTEGER NOT NULL DEFAULT 0,
            is_low_priority INTEGER NOT NULL DEFAULT 0,
            ttl_ms INTEGER NOT NULL DEFAULT 0,
            birthday_sdob TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS main.idx_threads_sort
            ON threads(is_pinned DESC, last_ts DESC);

        CREATE TABLE IF NOT EXISTS main.group_member_index (
            group_id TEXT NOT NULL,
            member_uid TEXT NOT NULL,
            updated_ts INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (group_id, member_uid)
        );
        CREATE INDEX IF NOT EXISTS main.idx_group_member_uid
            ON group_member_index(member_uid);

        CREATE TABLE IF NOT EXISTS main.chat_folders (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            icon TEXT NOT NULL DEFAULT 'folder',
            config_json TEXT NOT NULL,
            position INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS main.thread_clear_watermarks (
            thread_id TEXT PRIMARY KEY,
            cleared_before_ts INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS main.gdrive_applied_deltas (
            delta_file_id TEXT PRIMARY KEY,
            applied_ts INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS main.gdrive_deleted_messages (
            thread_id TEXT NOT NULL,
            msg_id TEXT NOT NULL,
            deleted_ts INTEGER NOT NULL,
            local_mutation_ts INTEGER NOT NULL DEFAULT 0,
            msg_ts INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (thread_id, msg_id)
        );
        CREATE INDEX IF NOT EXISTS main.idx_gdrive_deleted_messages_mut
            ON gdrive_deleted_messages(local_mutation_ts);

        CREATE TABLE IF NOT EXISTS main.gdrive_deleted_threads (
            thread_id TEXT PRIMARY KEY,
            deleted_ts INTEGER NOT NULL,
            local_mutation_ts INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS main.idx_gdrive_deleted_threads_mut
            ON gdrive_deleted_threads(local_mutation_ts);

        CREATE TABLE IF NOT EXISTS main.gdrive_pending_cloud_deletes (
            sha256 TEXT PRIMARY KEY,
            cloud_file_id TEXT NOT NULL,
            reason TEXT NOT NULL DEFAULT '',
            queued_ts INTEGER NOT NULL,
            retry_count INTEGER NOT NULL DEFAULT 0,
            next_retry_ts INTEGER NOT NULL DEFAULT 0,
            queued_pull_seq INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS main.idx_gdrive_pending_cloud_deletes_ts
            ON gdrive_pending_cloud_deletes(queued_ts ASC);
        CREATE INDEX IF NOT EXISTS main.idx_gdrive_pending_cloud_deletes_retry
            ON gdrive_pending_cloud_deletes(next_retry_ts ASC, queued_ts ASC);

        CREATE TABLE IF NOT EXISTS main.scheduled_messages (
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
            sent_at_ts INTEGER NOT NULL DEFAULT 0,
            task_kind TEXT NOT NULL DEFAULT 'message',
            snapshot_attachment INTEGER NOT NULL DEFAULT 0,
            attachment_source_name TEXT NOT NULL DEFAULT '',
            last_result TEXT NOT NULL DEFAULT '',
            text_styles_json TEXT NOT NULL DEFAULT '',
            batch_id TEXT NOT NULL DEFAULT '',
            batch_label TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS main.contact_birthday_notes (
            thread_id TEXT PRIMARY KEY,
            birthday_md TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            updated_ts INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS main.idx_scheduled_messages_status_send_at
            ON scheduled_messages(status, send_at_ts);
        CREATE INDEX IF NOT EXISTS main.idx_scheduled_messages_status_next_attempt
            ON scheduled_messages(status, next_attempt_ts);

        CREATE TABLE IF NOT EXISTS main.api_clients (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            token_hash TEXT NOT NULL UNIQUE,
            token_prefix TEXT NOT NULL,
            scopes TEXT NOT NULL,
            allowed_thread_ids_json TEXT NOT NULL DEFAULT '[]',
            allowed_attachment_roots_json TEXT NOT NULL DEFAULT '[]',
            rate_limit_per_min INTEGER NOT NULL DEFAULT 20,
            enabled INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            last_used_at INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS main.api_audit_logs (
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
        CREATE INDEX IF NOT EXISTS main.idx_api_audit_logs_created_at
            ON api_audit_logs(created_at DESC);

        CREATE TABLE IF NOT EXISTS main.api_idempotency (
            client_id TEXT NOT NULL,
            idem_key TEXT NOT NULL,
            status_code INTEGER NOT NULL,
            response_json TEXT NOT NULL,
            request_hash TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            PRIMARY KEY (client_id, idem_key)
        );
        CREATE INDEX IF NOT EXISTS main.idx_api_idempotency_created_at
            ON api_idempotency(created_at);

        CREATE TABLE IF NOT EXISTS main.miniapp_installs (
            app_id TEXT PRIMARY KEY,
            version TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            scope TEXT NOT NULL,
            source TEXT NOT NULL,
            manifest_json TEXT NOT NULL,
            enabled INTEGER NOT NULL DEFAULT 1,
            installed_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS main.miniapp_permissions (
            app_id TEXT NOT NULL,
            thread_id TEXT NOT NULL DEFAULT '',
            permission TEXT NOT NULL,
            decision TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (app_id, thread_id, permission)
        );
        CREATE INDEX IF NOT EXISTS main.idx_miniapp_permissions_app
            ON miniapp_permissions(app_id, thread_id);

        CREATE TABLE IF NOT EXISTS main.miniapp_local_kv (
            app_id TEXT NOT NULL,
            thread_id TEXT NOT NULL DEFAULT '',
            k TEXT NOT NULL,
            v_json TEXT NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (app_id, thread_id, k)
        );
        CREATE INDEX IF NOT EXISTS main.idx_miniapp_local_kv_app_thread
            ON miniapp_local_kv(app_id, thread_id);

        CREATE TABLE IF NOT EXISTS main.miniapp_group_bindings (
            group_id TEXT NOT NULL,
            app_id TEXT NOT NULL,
            version TEXT NOT NULL,
            sha256 TEXT NOT NULL,
            status TEXT NOT NULL,
            submitted_by TEXT NOT NULL DEFAULT '',
            approved_by TEXT NOT NULL DEFAULT '',
            reject_reason TEXT NOT NULL DEFAULT '',
            manifest_json TEXT NOT NULL,
            package_path TEXT NOT NULL DEFAULT '',
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            PRIMARY KEY (group_id, app_id, version)
        );
        CREATE INDEX IF NOT EXISTS main.idx_miniapp_group_bindings_group_status
            ON miniapp_group_bindings(group_id, status, updated_at DESC);

        CREATE TABLE IF NOT EXISTS main.miniapp_group_drivers (
            group_id TEXT PRIMARY KEY,
            driver_kind TEXT NOT NULL,
            shared_folder_path TEXT NOT NULL DEFAULT '',
            hub_url TEXT NOT NULL DEFAULT '',
            updated_at INTEGER NOT NULL
        );

        CREATE TABLE IF NOT EXISTS main.quick_messages (
            id INTEGER PRIMARY KEY,
            keyword TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            msg_type INTEGER NOT NULL DEFAULT 0,
            created_time INTEGER NOT NULL DEFAULT 0,
            last_modified INTEGER NOT NULL DEFAULT 0,
            media_json TEXT NOT NULL DEFAULT '[]'
        );
        CREATE INDEX IF NOT EXISTS main.idx_quick_messages_last_modified
            ON quick_messages(last_modified DESC, id DESC);

        CREATE TABLE IF NOT EXISTS main.sticker_cache (
            sticker_id INTEGER PRIMARY KEY,
            cate_id INTEGER NOT NULL DEFAULT 0,
            sticker_type INTEGER NOT NULL DEFAULT 1,
            url TEXT NOT NULL DEFAULT '',
            sticker_sprite_url TEXT NOT NULL DEFAULT '',
            sticker_webp_url TEXT NOT NULL DEFAULT '',
            total_frames INTEGER NOT NULL DEFAULT 0,
            duration INTEGER NOT NULL DEFAULT 0,
            fkey INTEGER NOT NULL DEFAULT 0,
            ext INTEGER NOT NULL DEFAULT 0,
            updated_ts INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS main.idx_sticker_cache_cate
            ON sticker_cache(cate_id, sticker_id);

        CREATE TABLE IF NOT EXISTS main.saved_media_library (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT 'gif',
            title TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '',
            mime TEXT NOT NULL DEFAULT 'image/gif',
            ext TEXT NOT NULL DEFAULT 'gif',
            file_name TEXT NOT NULL,
            byte_size INTEGER NOT NULL DEFAULT 0,
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'chat',
            source_url TEXT NOT NULL DEFAULT '',
            pinned INTEGER NOT NULL DEFAULT 0,
            use_count INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL DEFAULT 0,
            last_used_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX IF NOT EXISTS main.idx_saved_media_library_pinned_used
            ON saved_media_library(pinned DESC, last_used_at DESC);
        "#,
    )?;

    conn.execute_batch(
        r#"
        CREATE TABLE IF NOT EXISTS hist.messages (
            msg_id TEXT NOT NULL,
            thread_id TEXT NOT NULL,
            sender_id TEXT NOT NULL,
            sender_name TEXT NOT NULL,
            text TEXT NOT NULL,
            text_norm TEXT NOT NULL DEFAULT '',
            msg_type TEXT NOT NULL DEFAULT 'chat.text',
            ts INTEGER NOT NULL,
            is_outgoing INTEGER NOT NULL DEFAULT 0,
            is_recalled INTEGER NOT NULL DEFAULT 0,
            is_pinned INTEGER NOT NULL DEFAULT 0,
            quote_json TEXT,
            reactions_json TEXT NOT NULL DEFAULT '[]',
            attachment_url TEXT,
            attachment_name TEXT,
            cli_msg_id TEXT NOT NULL DEFAULT '',
            reaction_actors_json TEXT NOT NULL DEFAULT '',
            updated_ts INTEGER NOT NULL DEFAULT 0,
            index_mask INTEGER NOT NULL DEFAULT 0,
            mentions_json TEXT NOT NULL DEFAULT '',
            group_layout_id TEXT NOT NULL DEFAULT '',
            urgency INTEGER NOT NULL DEFAULT 0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            thumb_url TEXT NOT NULL DEFAULT '',
            text_styles_json TEXT,
            ttl_ms INTEGER NOT NULL DEFAULT 0,
            PRIMARY KEY (thread_id, msg_id)
        );
        CREATE INDEX IF NOT EXISTS hist.idx_messages_thread_ts
            ON messages(thread_id, ts DESC);
        CREATE INDEX IF NOT EXISTS hist.idx_messages_thread_ts_id
            ON messages(thread_id, ts DESC, msg_id DESC);
        CREATE INDEX IF NOT EXISTS hist.idx_messages_thread_cli_msg_id
            ON messages(thread_id, cli_msg_id);
        CREATE INDEX IF NOT EXISTS hist.idx_messages_updated_ts
            ON messages(updated_ts);
        CREATE INDEX IF NOT EXISTS hist.idx_messages_mask_photo_video
            ON messages(thread_id, ts DESC, msg_id DESC)
            WHERE (index_mask & 3) != 0;
        CREATE INDEX IF NOT EXISTS hist.idx_messages_mask_file_voice
            ON messages(thread_id, ts DESC, msg_id DESC)
            WHERE (index_mask & 12) != 0;
        CREATE INDEX IF NOT EXISTS hist.idx_messages_mask_link
            ON messages(thread_id, ts DESC, msg_id DESC)
            WHERE (index_mask & 16) != 0;
        CREATE INDEX IF NOT EXISTS hist.idx_messages_mask_pinned
            ON messages(thread_id, ts DESC, msg_id DESC)
            WHERE (index_mask & 32) != 0;
        CREATE INDEX IF NOT EXISTS hist.idx_messages_mask_poll
            ON messages(thread_id, ts ASC, msg_id ASC)
            WHERE (index_mask & 64) != 0;

        CREATE VIRTUAL TABLE IF NOT EXISTS hist.messages_fts USING fts5(
            msg_id UNINDEXED,
            thread_id UNINDEXED,
            ts UNINDEXED,
            sender_name,
            text_norm
        );

        CREATE TABLE IF NOT EXISTS hist.message_translations (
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
        CREATE INDEX IF NOT EXISTS hist.idx_msg_translations_msg
            ON message_translations(msg_id);

        CREATE TABLE IF NOT EXISTS hist.media_objects (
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
        CREATE INDEX IF NOT EXISTS hist.idx_media_objects_lru
            ON media_objects(local_state, pin_count, last_accessed_ts ASC);
        CREATE INDEX IF NOT EXISTS hist.idx_media_objects_cloud_pending
            ON media_objects(local_state, cloud_file_id);

        CREATE TABLE IF NOT EXISTS hist.message_media (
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
        CREATE INDEX IF NOT EXISTS hist.idx_message_media_url_hash
            ON message_media(url_hash);
        CREATE INDEX IF NOT EXISTS hist.idx_message_media_sha256
            ON message_media(sha256);

        CREATE TABLE IF NOT EXISTS hist.ai_messages (
            id TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            role TEXT NOT NULL,
            content TEXT NOT NULL,
            model TEXT NOT NULL DEFAULT '',
            backend TEXT NOT NULL DEFAULT '',
            ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS hist.idx_ai_messages_session_ts
            ON ai_messages(session_id, ts);

        CREATE TABLE IF NOT EXISTS hist.ai_sessions (
            id TEXT PRIMARY KEY,
            title TEXT NOT NULL,
            created_ts INTEGER NOT NULL,
            updated_ts INTEGER NOT NULL
        );
        CREATE INDEX IF NOT EXISTS hist.idx_ai_sessions_updated_ts
            ON ai_sessions(updated_ts DESC);
        "#,
    )?;

    ensure_column_on_conn(conn, "main", "threads", "original_name", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "main", "threads", "alias", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "main", "threads", "last_read_in_ts", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "threads", "peer_read_ts", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "threads", "muted_until_ts", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "threads", "is_archived", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "threads", "is_hidden", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "threads", "is_low_priority", "INTEGER NOT NULL DEFAULT 0")?;
    conn.execute(
        "UPDATE main.threads SET is_low_priority = 0 WHERE is_archived != 0 AND is_low_priority != 0",
        [],
    )?;
    ensure_column_on_conn(conn, "main", "threads", "ttl_ms", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(
        conn,
        "main",
        "threads",
        "birthday_sdob",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "text_styles_json",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "batch_id",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "batch_label",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS main.idx_scheduled_messages_batch
            ON scheduled_messages(batch_id);
         CREATE TABLE IF NOT EXISTS main.contact_birthday_notes (
            thread_id TEXT PRIMARY KEY,
            birthday_md TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            updated_ts INTEGER NOT NULL DEFAULT 0
         );
         CREATE TABLE IF NOT EXISTS main.saved_media_library (
            id TEXT PRIMARY KEY,
            kind TEXT NOT NULL DEFAULT 'gif',
            title TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '',
            mime TEXT NOT NULL DEFAULT 'image/gif',
            ext TEXT NOT NULL DEFAULT 'gif',
            file_name TEXT NOT NULL,
            byte_size INTEGER NOT NULL DEFAULT 0,
            width INTEGER NOT NULL DEFAULT 0,
            height INTEGER NOT NULL DEFAULT 0,
            source TEXT NOT NULL DEFAULT 'chat',
            source_url TEXT NOT NULL DEFAULT '',
            pinned INTEGER NOT NULL DEFAULT 0,
            use_count INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL DEFAULT 0,
            last_used_at INTEGER NOT NULL DEFAULT 0
         );
         CREATE INDEX IF NOT EXISTS main.idx_saved_media_library_pinned_used
            ON saved_media_library(pinned DESC, last_used_at DESC);",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "gdrive_deleted_messages",
        "msg_ts",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column_on_conn(conn, "hist", "messages", "cli_msg_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "hist", "messages", "reaction_actors_json", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "hist", "messages", "updated_ts", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "hist", "messages", "index_mask", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "hist", "messages", "mentions_json", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "hist", "messages", "group_layout_id", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "hist", "messages", "urgency", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "hist", "messages", "duration_ms", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "hist", "messages", "thumb_url", "TEXT NOT NULL DEFAULT ''")?;
    ensure_column_on_conn(conn, "hist", "messages", "text_styles_json", "TEXT")?;
    ensure_column_on_conn(conn, "hist", "messages", "ttl_ms", "INTEGER NOT NULL DEFAULT 0")?;
    ensure_column_on_conn(conn, "main", "scheduled_messages", "next_attempt_ts", "INTEGER")?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "bypass_misfire",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column_on_conn(conn, "main", "scheduled_messages", "anchor_day", "INTEGER")?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "task_kind",
        "TEXT NOT NULL DEFAULT 'message'",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "snapshot_attachment",
        "INTEGER NOT NULL DEFAULT 0",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "attachment_source_name",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "scheduled_messages",
        "last_result",
        "TEXT NOT NULL DEFAULT ''",
    )?;
    ensure_column_on_conn(
        conn,
        "main",
        "api_clients",
        "allowed_attachment_roots_json",
        "TEXT NOT NULL DEFAULT '[]'",
    )?;
    conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS hist.idx_messages_ttl_expiry
            ON messages(ts, ttl_ms)
            WHERE ttl_ms > 0;
         CREATE INDEX IF NOT EXISTS hist.idx_messages_global_media_ts
            ON messages(ts DESC, msg_id DESC)
            WHERE is_recalled = 0 AND (index_mask & 31) != 0;",
    )?;
    Ok(())
}

impl MessageStore {
    pub(super) fn migrate_legacy_v4_to_v5_if_needed(
        split: &SplitDbPaths,
        v5_cipher: &DbCipher,
    ) -> Result<()> {
        if split.meta_path.exists() && split.history_path.exists() {
            return Ok(());
        }
        if !split.legacy_v4_path.exists() {
            return Ok(());
        }
        if split.meta_path.exists() {
            remove_sqlite_with_sidecars(&split.meta_path);
        }
        if split.history_path.exists() {
            remove_sqlite_with_sidecars(&split.history_path);
        }

        let legacy_cipher = DbCipher::from_raw_key_legacy_v4(v5_cipher.raw_key());
        let legacy_conn = Connection::open(&split.legacy_v4_path).with_context(|| {
            format!(
                "Không mở được cơ sở dữ liệu cũ {} để nâng cấp lên v5",
                split.legacy_v4_path.display()
            )
        })?;
        let _ = legacy_conn.pragma_update(None, "busy_timeout", 5000);

        let _: Option<String> = legacy_conn
            .query_row("SELECT name FROM sqlite_master LIMIT 1", [], |r| r.get(0))
            .optional()
            .context("Tệp cơ sở dữ liệu cũ không hợp lệ hoặc bị hỏng")?;

        let has_store_meta = legacy_table_exists(&legacy_conn, "store_meta")?;
        if has_store_meta {
            let existing_check: Option<String> = legacy_conn
                .query_row(
                    "SELECT v FROM store_meta WHERE k = 'key_check' LIMIT 1",
                    [],
                    |r| r.get(0),
                )
                .optional()?;
            if let Some(stored) = existing_check {
                if stored.starts_with(super::crypto::ENC_PREFIX) {
                    let val = legacy_cipher.decrypt_row_v4(b"meta:v1", &stored)?;
                    if val != KEY_CHECK_VALUE {
                        bail!("Khóa mã hóa database không khớp");
                    }
                }
            } else if legacy_table_exists(&legacy_conn, "messages")? {
                let sample: Option<(String, String, String)> = legacy_conn
                    .query_row(
                        "SELECT thread_id, msg_id, text FROM messages WHERE text LIKE 'enc:v1:%' LIMIT 1",
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .optional()?;
                if let Some((tid, mid, ct)) = sample {
                    legacy_cipher.decrypt_row_v4(&msg_aad(&tid, &mid), &ct)?;
                }
            }
        } else if legacy_table_exists(&legacy_conn, "messages")? {
            let sample: Option<(String, String, String)> = legacy_conn
                .query_row(
                    "SELECT thread_id, msg_id, text FROM messages WHERE text LIKE 'enc:v1:%' LIMIT 1",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?;
            if let Some((tid, mid, ct)) = sample {
                legacy_cipher.decrypt_row_v4(&msg_aad(&tid, &mid), &ct)?;
            }
        }

        let meta_tmp = append_suffix(&split.meta_path, ".migrating.tmp");
        let hist_tmp = append_suffix(&split.history_path, ".migrating.tmp");
        remove_sqlite_with_sidecars(&meta_tmp);
        remove_sqlite_with_sidecars(&hist_tmp);

        let mig_result = (|| -> Result<()> {
            let mut dst = open_encrypted_split_rw(&meta_tmp, &hist_tmp, v5_cipher)?;
            init_v5_schema_on_conn(&dst)?;

            let tx = dst.transaction()?;

            let mut keep_recalled = true;
            let mut had_fixed_outgoing_unread = false;
            let mut had_backfill_watermarks = false;
            let mut had_repaired_unread = false;
            if has_store_meta {
                let mut stmt = legacy_conn.prepare("SELECT k, v FROM store_meta")?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
                )?;
                while let Some(r) = rows.next()? {
                    let k: String = r.get(0)?;
                    let v: String = r.get(1)?;
                    match k.as_str() {
                        "key_check"
                        | "schema_version"
                        | "migrated_legacy_plaintext_v1"
                        | "backfilled_index_mask_v1"
                        | "backfilled_recalled_updated_ts_v1"
                        | "migrated_v5_rich_msg_cols_v1"
                        | "migrated_v5_text_styles_col_v1"
                        | "migrated_v5_miniapp_tables_v1"
                        | "migrated_v5_contacts_index_v1"
                        | "migrated_v5_phase3_qm_ttl_v1"
                        | "migrated_v5_phase4_sticker_cache_v1"
                        | "migrated_v5_global_media_index_v1"
                        | "migrated_v5_gdrive_deleted_msg_ts_v1"
                        | "migrated_v5_media_library_v1" => continue,
                        "keep_recalled_messages" => {
                            keep_recalled = !matches!(
                                v.trim().to_ascii_lowercase().as_str(),
                                "0" | "false" | "off"
                            );
                            ins.execute(params![k, v])?;
                        }
                        "fixed_outgoing_unread_v1" => {
                            had_fixed_outgoing_unread = v == "1";
                            ins.execute(params![k, v])?;
                        }
                        "backfill_read_watermarks_v1" => {
                            had_backfill_watermarks = v == "1";
                            ins.execute(params![k, v])?;
                        }
                        "repaired_inflated_unread_v1" => {
                            had_repaired_unread = v == "1";
                            ins.execute(params![k, v])?;
                        }
                        HIDDEN_CHAT_PIN_META_KEY => {
                            let plain_hash =
                                legacy_cipher.decrypt_or_legacy(HIDDEN_CHAT_PIN_AAD, &v)?;
                            ins.execute(params![k, plain_hash])?;
                        }
                        _ => {
                            ins.execute(params![k, v])?;
                        }
                    }
                }
            }

            if legacy_table_exists(&legacy_conn, "threads")? {
                let col_or_zero = |col: &str| -> Result<String> {
                    if legacy_has_col(&legacy_conn, "threads", col)? {
                        Ok(col.to_string())
                    } else {
                        Ok("0".to_string())
                    }
                };
                let sql = format!(
                    "SELECT id, title, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, {}, {}, {}, {}, {}, {} FROM threads",
                    col_or_zero("last_read_in_ts")?,
                    col_or_zero("peer_read_ts")?,
                    col_or_zero("muted_until_ts")?,
                    col_or_zero("is_archived")?,
                    col_or_zero("is_hidden")?,
                    col_or_zero("is_low_priority")?,
                );
                let mut stmt = legacy_conn.prepare(&sql)?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.threads
                     (id, title, title_norm, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority)
                     VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let aad = thread_aad(&id);
                    let title = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(1)?)?;
                    let avatar = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(2)?)?;
                    let kind: String = r.get(3)?;
                    let preview = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(4)?)?;
                    let last_ts = normalize_ts_ms(r.get::<_, i64>(5)?);
                    let unread_count: i64 = r.get(6)?;
                    let is_pinned: i64 = r.get(7)?;
                    let is_muted: i64 = r.get(8)?;
                    let last_read_in_ts = normalize_ts_ms(r.get::<_, i64>(9)?);
                    let peer_read_ts = normalize_ts_ms(r.get::<_, i64>(10)?);
                    let muted_until_ts = normalize_ts_ms(r.get::<_, i64>(11)?);
                    let is_archived: i64 = r.get(12)?;
                    let is_hidden: i64 = r.get(13)?;
                    let is_low_priority: i64 = r.get(14)?;
                    ins.execute(params![
                        id,
                        title,
                        avatar,
                        kind,
                        preview,
                        last_ts,
                        unread_count,
                        is_pinned,
                        is_muted,
                        last_read_in_ts,
                        peer_read_ts,
                        muted_until_ts,
                        is_archived,
                        is_hidden,
                        is_low_priority,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "chat_folders")? {
                let mut stmt = legacy_conn
                    .prepare("SELECT id, name, icon, config_json, position FROM chat_folders")?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.chat_folders (id, name, icon, config_json, position)
                     VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let aad = folder_aad(&id);
                    let name = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(1)?)?;
                    let icon: String = r.get(2)?;
                    let config_json =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(3)?)?;
                    let position: i64 = r.get(4)?;
                    ins.execute(params![id, name, icon, config_json, position])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "thread_clear_watermarks")? {
                let mut stmt = legacy_conn
                    .prepare("SELECT thread_id, cleared_before_ts FROM thread_clear_watermarks")?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.thread_clear_watermarks (thread_id, cleared_before_ts)
                     VALUES (?1, ?2)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![r.get::<_, String>(0)?, r.get::<_, i64>(1)?])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "scheduled_messages")? {
                let next_att_expr = if legacy_has_col(&legacy_conn, "scheduled_messages", "next_attempt_ts")? {
                    "next_attempt_ts"
                } else {
                    "NULL"
                };
                let bypass_expr = if legacy_has_col(&legacy_conn, "scheduled_messages", "bypass_misfire")? {
                    "bypass_misfire"
                } else {
                    "0"
                };
                let anchor_expr = if legacy_has_col(&legacy_conn, "scheduled_messages", "anchor_day")? {
                    "anchor_day"
                } else {
                    "NULL"
                };
                let sql = format!(
                    "SELECT id, thread_id, thread_title, thread_kind, text, attachment_path, send_at_ts, {next_att_expr}, {bypass_expr}, {anchor_expr}, recurrence, misfire_policy, misfire_grace_secs, status, retry_count, last_error, created_at, updated_at, sent_at_ts FROM scheduled_messages"
                );
                let mut stmt = legacy_conn.prepare(&sql)?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.scheduled_messages
                     (id, thread_id, thread_title, thread_kind, text, attachment_path, send_at_ts, next_attempt_ts, bypass_misfire, anchor_day, recurrence, misfire_policy, misfire_grace_secs, status, retry_count, last_error, created_at, updated_at, sent_at_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let aad = sched_aad(&id);
                    let thread_id: String = r.get(1)?;
                    let thread_title =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(2)?)?;
                    let thread_kind: String = r.get(3)?;
                    let text = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(4)?)?;
                    let attachment_path =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(5)?)?;
                    let send_at_ts: i64 = r.get(6)?;
                    let next_attempt_ts: Option<i64> = r.get(7)?;
                    let bypass_misfire: i64 = r.get(8)?;
                    let anchor_day: Option<i64> = r
                        .get::<_, Option<i64>>(9)?
                        .or_else(|| local_day_of_month(send_at_ts).map(i64::from));
                    let recurrence: String = r.get(10)?;
                    let misfire_policy: String = r.get(11)?;
                    let misfire_grace_secs: i64 = r.get(12)?;
                    let status: String = r.get(13)?;
                    let retry_count: i64 = r.get(14)?;
                    let last_error =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(15)?)?;
                    let created_at: i64 = r.get(16)?;
                    let updated_at: i64 = r.get(17)?;
                    let sent_at_ts: i64 = r.get(18)?;
                    ins.execute(params![
                        id,
                        thread_id,
                        thread_title,
                        thread_kind,
                        text,
                        attachment_path,
                        send_at_ts,
                        next_attempt_ts,
                        bypass_misfire,
                        anchor_day,
                        recurrence,
                        misfire_policy,
                        misfire_grace_secs,
                        status,
                        retry_count,
                        last_error,
                        created_at,
                        updated_at,
                        sent_at_ts,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "gdrive_applied_deltas")? {
                let mut stmt =
                    legacy_conn.prepare("SELECT delta_file_id, applied_ts FROM gdrive_applied_deltas")?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.gdrive_applied_deltas (delta_file_id, applied_ts) VALUES (?1, ?2)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![r.get::<_, String>(0)?, r.get::<_, i64>(1)?])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "gdrive_deleted_messages")? {
                let mut_col = if legacy_has_col(&legacy_conn, "gdrive_deleted_messages", "local_mutation_ts")? {
                    "local_mutation_ts"
                } else {
                    "0"
                };
                let msg_ts_col = if legacy_has_col(&legacy_conn, "gdrive_deleted_messages", "msg_ts")? {
                    "msg_ts"
                } else {
                    "0"
                };
                let mut stmt = legacy_conn.prepare(&format!(
                    "SELECT thread_id, msg_id, deleted_ts, {mut_col}, {msg_ts_col} FROM gdrive_deleted_messages"
                ))?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts) VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "gdrive_deleted_threads")? {
                let mut_col = if legacy_has_col(&legacy_conn, "gdrive_deleted_threads", "local_mutation_ts")? {
                    "local_mutation_ts"
                } else {
                    "0"
                };
                let mut stmt = legacy_conn.prepare(&format!(
                    "SELECT thread_id, deleted_ts, {mut_col} FROM gdrive_deleted_threads"
                ))?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.gdrive_deleted_threads (thread_id, deleted_ts, local_mutation_ts) VALUES (?1, ?2, ?3)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![
                        r.get::<_, String>(0)?,
                        r.get::<_, i64>(1)?,
                        r.get::<_, i64>(2)?,
                    ])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "gdrive_pending_cloud_deletes")? {
                let retry_col = if legacy_has_col(&legacy_conn, "gdrive_pending_cloud_deletes", "retry_count")? {
                    "retry_count"
                } else {
                    "0"
                };
                let next_col = if legacy_has_col(&legacy_conn, "gdrive_pending_cloud_deletes", "next_retry_ts")? {
                    "next_retry_ts"
                } else {
                    "0"
                };
                let seq_col = if legacy_has_col(&legacy_conn, "gdrive_pending_cloud_deletes", "queued_pull_seq")? {
                    "queued_pull_seq"
                } else {
                    "0"
                };
                let mut stmt = legacy_conn.prepare(&format!(
                    "SELECT sha256, cloud_file_id, reason, queued_ts, {retry_col}, {next_col}, {seq_col} FROM gdrive_pending_cloud_deletes"
                ))?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.gdrive_pending_cloud_deletes (sha256, cloud_file_id, reason, queued_ts, retry_count, next_retry_ts, queued_pull_seq)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                        r.get::<_, i64>(5)?,
                        r.get::<_, i64>(6)?,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "api_clients")? {
                let mut stmt = legacy_conn.prepare(
                    "SELECT id, name, token_hash, token_prefix, scopes, allowed_thread_ids_json, rate_limit_per_min, enabled, created_at, last_used_at FROM api_clients",
                )?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.api_clients (id, name, token_hash, token_prefix, scopes, allowed_thread_ids_json, rate_limit_per_min, enabled, created_at, last_used_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                    ])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "api_audit_logs")? {
                let mut stmt = legacy_conn.prepare(
                    "SELECT id, client_id, client_name, method, path, target_thread_id, status_code, outcome, detail, created_at FROM api_audit_logs",
                )?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.api_audit_logs (id, client_id, client_name, method, path, target_thread_id, status_code, outcome, detail, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: i64 = r.get(0)?;
                    let detail =
                        legacy_cipher.decrypt_or_legacy(&api_audit_aad(id), &r.get::<_, String>(8)?)?;
                    ins.execute(params![
                        id,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, String>(7)?,
                        detail,
                        r.get::<_, i64>(9)?,
                    ])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "api_idempotency")? {
                let req_hash_col = if legacy_has_col(&legacy_conn, "api_idempotency", "request_hash")? {
                    "request_hash"
                } else {
                    "''"
                };
                let mut stmt = legacy_conn.prepare(&format!(
                    "SELECT client_id, idem_key, status_code, response_json, {req_hash_col}, created_at FROM api_idempotency"
                ))?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO main.api_idempotency (client_id, idem_key, status_code, response_json, request_hash, created_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )?;
                while let Some(r) = rows.next()? {
                    let client_id: String = r.get(0)?;
                    let idem_key: String = r.get(1)?;
                    let resp_json = legacy_cipher.decrypt_or_legacy(
                        &api_idem_aad(&client_id, &idem_key),
                        &r.get::<_, String>(3)?,
                    )?;
                    ins.execute(params![
                        client_id,
                        idem_key,
                        r.get::<_, i64>(2)?,
                        resp_json,
                        r.get::<_, String>(4)?,
                        r.get::<_, i64>(5)?,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "messages")? {
                let quote_col = if legacy_has_col(&legacy_conn, "messages", "quote_json")? {
                    "quote_json"
                } else {
                    "NULL"
                };
                let react_col = if legacy_has_col(&legacy_conn, "messages", "reactions_json")? {
                    "reactions_json"
                } else {
                    "'[]'"
                };
                let cli_col = if legacy_has_col(&legacy_conn, "messages", "cli_msg_id")? {
                    "cli_msg_id"
                } else {
                    "''"
                };
                let actors_col = if legacy_has_col(&legacy_conn, "messages", "reaction_actors_json")? {
                    "reaction_actors_json"
                } else {
                    "''"
                };
                let upd_col = if legacy_has_col(&legacy_conn, "messages", "updated_ts")? {
                    "updated_ts"
                } else {
                    "0"
                };
                let sql = format!(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, {quote_col}, {react_col}, attachment_url, attachment_name, {cli_col}, {actors_col}, {upd_col} FROM messages ORDER BY rowid ASC"
                );
                let mut stmt = legacy_conn.prepare(&sql)?;
                let mut rows = stmt.query([])?;
                let mut ins_msg = tx.prepare(
                    "INSERT OR REPLACE INTO hist.messages
                     (msg_id, thread_id, sender_id, sender_name, text, text_norm, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, reaction_actors_json, updated_ts, index_mask)
                     VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                )?;
                let mut ins_fts = tx.prepare(
                    "INSERT INTO hist.messages_fts (rowid, msg_id, thread_id, ts, sender_name, text_norm)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                )?;
                let fallback_recall_mut_ts = chrono::Utc::now().timestamp_millis().max(1);
                while let Some(r) = rows.next()? {
                    let msg_id: String = r.get(0)?;
                    let thread_id: String = r.get(1)?;
                    let aad = msg_aad(&thread_id, &msg_id);
                    let sender_id = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(2)?)?;
                    let sender_name =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(3)?)?;
                    let text = legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(4)?)?;
                    let msg_type: String = r.get(5)?;
                    let ts = normalize_ts_ms(r.get::<_, i64>(6)?);
                    let is_outgoing: i64 = r.get(7)?;
                    let is_recalled: i64 = r.get(8)?;
                    let is_pinned: i64 = r.get(9)?;
                    let quote_json = r
                        .get::<_, Option<String>>(10)?
                        .map(|s| legacy_cipher.decrypt_or_legacy(&aad, &s))
                        .transpose()?;
                    let reactions_json =
                        legacy_cipher.decrypt_or_legacy(&aad, &r.get::<_, String>(11)?)?;
                    let attachment_url = r
                        .get::<_, Option<String>>(12)?
                        .map(|s| legacy_cipher.decrypt_or_legacy(&aad, &s))
                        .transpose()?;
                    let attachment_name = r
                        .get::<_, Option<String>>(13)?
                        .map(|s| legacy_cipher.decrypt_or_legacy(&aad, &s))
                        .transpose()?;
                    let cli_msg_id: String = r.get(14)?;
                    let raw_actors: String = r.get(15)?;
                    let reaction_actors_json = if raw_actors.trim().is_empty() {
                        String::new()
                    } else {
                        legacy_cipher.decrypt_or_legacy(&aad, &raw_actors)?
                    };
                    let mut updated_ts: i64 = r.get(16)?;
                    if is_recalled != 0 && updated_ts == 0 {
                        updated_ts = fallback_recall_mut_ts;
                    }
                    let index_mask = compute_message_index_mask(
                        &msg_id,
                        &msg_type,
                        &text,
                        is_recalled != 0,
                        is_pinned != 0,
                        attachment_url.as_deref(),
                        attachment_name.as_deref(),
                    );
                    ins_msg.execute(params![
                        msg_id,
                        thread_id,
                        sender_id,
                        sender_name,
                        text,
                        msg_type,
                        ts,
                        is_outgoing,
                        is_recalled,
                        is_pinned,
                        quote_json,
                        reactions_json,
                        attachment_url,
                        attachment_name,
                        cli_msg_id,
                        reaction_actors_json,
                        updated_ts,
                        index_mask,
                    ])?;
                    let rid = tx.last_insert_rowid();
                    let fts_text_norm = if is_recalled != 0 && !keep_recalled {
                        String::new()
                    } else {
                        strip_vi_accents(&text)
                    };
                    ins_fts.execute(params![
                        rid,
                        msg_id,
                        thread_id,
                        ts,
                        strip_vi_accents(&sender_name),
                        fts_text_norm,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "message_translations")? {
                let mut stmt = legacy_conn.prepare(
                    "SELECT msg_id, target_lang, text_hash, provider, translated_text, detected_source_lang, skipped, updated_at FROM message_translations",
                )?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO hist.message_translations (msg_id, target_lang, text_hash, provider, translated_text, detected_source_lang, skipped, updated_at)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
                )?;
                while let Some(r) = rows.next()? {
                    let msg_id: String = r.get(0)?;
                    let target_lang: String = r.get(1)?;
                    let tr_text = legacy_cipher.decrypt_or_legacy(
                        &translation_aad(&msg_id, &target_lang),
                        &r.get::<_, String>(4)?,
                    )?;
                    ins.execute(params![
                        msg_id,
                        target_lang,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        tr_text,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, i64>(6)?,
                        r.get::<_, i64>(7)?,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "media_objects")? {
                let ex_col = if legacy_has_col(&legacy_conn, "media_objects", "cloud_excluded")? {
                    "cloud_excluded"
                } else {
                    "0"
                };
                let fail_col = if legacy_has_col(&legacy_conn, "media_objects", "cloud_upload_fail_count")? {
                    "cloud_upload_fail_count"
                } else {
                    "0"
                };
                let retry_col = if legacy_has_col(&legacy_conn, "media_objects", "cloud_upload_next_retry_ts")? {
                    "cloud_upload_next_retry_ts"
                } else {
                    "0"
                };
                let sql = format!(
                    "SELECT sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms, local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts, cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts, {ex_col}, {fail_col}, {retry_col} FROM media_objects"
                );
                let mut stmt = legacy_conn.prepare(&sql)?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO hist.media_objects
                     (sha256, kind, mime, size_bytes, thumb_sha256, width, height, duration_ms, local_state, local_rel_path, is_encrypted, pin_count, created_ts, last_accessed_ts, cloud_provider, cloud_file_id, cloud_encrypted, cloud_key_ver, cloud_synced_ts, cloud_excluded, cloud_upload_fail_count, cloud_upload_next_retry_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22)",
                )?;
                while let Some(r) = rows.next()? {
                    ins.execute(params![
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<i64>>(5)?,
                        r.get::<_, Option<i64>>(6)?,
                        r.get::<_, Option<i64>>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, Option<String>>(9)?,
                        r.get::<_, i64>(10)?,
                        r.get::<_, i64>(11)?,
                        r.get::<_, i64>(12)?,
                        r.get::<_, i64>(13)?,
                        r.get::<_, Option<String>>(14)?,
                        r.get::<_, Option<String>>(15)?,
                        r.get::<_, i64>(16)?,
                        r.get::<_, i64>(17)?,
                        r.get::<_, Option<i64>>(18)?,
                        r.get::<_, i64>(19)?,
                        r.get::<_, i64>(20)?,
                        r.get::<_, i64>(21)?,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "message_media")? {
                let mut stmt = legacy_conn.prepare(
                    "SELECT thread_id, msg_id, variant, url_hash, sha256, original_name, saved_user_path, cdn_status, updated_ts FROM message_media",
                )?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO hist.message_media
                     (thread_id, msg_id, variant, url_hash, sha256, original_name, saved_user_path, cdn_status, updated_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )?;
                while let Some(r) = rows.next()? {
                    let thread_id: String = r.get(0)?;
                    let msg_id: String = r.get(1)?;
                    let variant: String = r.get(2)?;
                    let aad = message_media_aad(&thread_id, &msg_id, &variant);
                    let orig_name = r
                        .get::<_, Option<String>>(5)?
                        .map(|s| legacy_cipher.decrypt_or_legacy(&aad, &s))
                        .transpose()?;
                    let saved_path = r
                        .get::<_, Option<String>>(6)?
                        .map(|s| legacy_cipher.decrypt_or_legacy(&aad, &s))
                        .transpose()?;
                    ins.execute(params![
                        thread_id,
                        msg_id,
                        variant,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        orig_name,
                        saved_path,
                        r.get::<_, i64>(7)?,
                        r.get::<_, i64>(8)?,
                    ])?;
                }
            }

            if legacy_table_exists(&legacy_conn, "ai_sessions")? {
                let mut stmt = legacy_conn
                    .prepare("SELECT id, title, created_ts, updated_ts FROM ai_sessions")?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO hist.ai_sessions (id, title, created_ts, updated_ts)
                     VALUES (?1, ?2, ?3, ?4)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let title =
                        legacy_cipher.decrypt_or_legacy(&ai_session_aad(&id), &r.get::<_, String>(1)?)?;
                    ins.execute(params![id, title, r.get::<_, i64>(2)?, r.get::<_, i64>(3)?])?;
                }
            }
            if legacy_table_exists(&legacy_conn, "ai_messages")? {
                let mut stmt = legacy_conn.prepare(
                    "SELECT id, session_id, role, content, model, backend, ts FROM ai_messages",
                )?;
                let mut rows = stmt.query([])?;
                let mut ins = tx.prepare(
                    "INSERT OR REPLACE INTO hist.ai_messages (id, session_id, role, content, model, backend, ts)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                )?;
                while let Some(r) = rows.next()? {
                    let id: String = r.get(0)?;
                    let content =
                        legacy_cipher.decrypt_or_legacy(&ai_msg_aad(&id), &r.get::<_, String>(3)?)?;
                    ins.execute(params![
                        id,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        content,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, i64>(6)?,
                    ])?;
                }
            }

            if !had_fixed_outgoing_unread {
                tx.execute_batch(
                    "UPDATE main.threads
                     SET unread_count = 0
                     WHERE unread_count > 0
                       AND COALESCE(
                         (SELECT m.is_outgoing FROM hist.messages m WHERE m.thread_id = threads.id ORDER BY m.ts DESC LIMIT 1),
                         0
                       ) = 1;",
                )?;
            }
            if !had_backfill_watermarks {
                tx.execute_batch(
                    "UPDATE main.threads
                     SET peer_read_ts = MAX(
                         peer_read_ts,
                         COALESCE((SELECT MAX(m.ts) FROM hist.messages m WHERE m.thread_id = threads.id AND m.is_outgoing = 0), 0)
                     )
                     WHERE peer_read_ts = 0;
                     UPDATE main.threads
                     SET last_read_in_ts = MAX(
                         last_read_in_ts,
                         COALESCE((SELECT MAX(m.ts) FROM hist.messages m WHERE m.thread_id = threads.id AND m.is_outgoing = 0), last_ts)
                     )
                     WHERE unread_count = 0 AND last_read_in_ts = 0;",
                )?;
            }
            if !had_repaired_unread {
                tx.execute_batch(
                    "UPDATE main.threads
                     SET unread_count = MIN(
                         unread_count,
                         (SELECT COUNT(*)
                          FROM hist.messages m
                          WHERE m.thread_id = threads.id
                            AND m.is_outgoing = 0
                            AND m.ts > MAX(
                                threads.last_read_in_ts,
                                COALESCE((SELECT MAX(o.ts) FROM hist.messages o WHERE o.thread_id = threads.id AND o.is_outgoing = 1), 0)
                            ))
                     )
                     WHERE unread_count > 1
                       AND EXISTS (SELECT 1 FROM hist.messages m WHERE m.thread_id = threads.id)
                       AND COALESCE((SELECT MAX(m.ts) FROM hist.messages m WHERE m.thread_id = threads.id), 0) >= threads.last_ts;",
                )?;
            }

            let now_ms = chrono::Utc::now().timestamp_millis().to_string();
            for (k, v) in [
                ("key_check", KEY_CHECK_VALUE),
                ("schema_version", CURRENT_SCHEMA_VERSION),
                ("migrated_v4_to_v5_ts", now_ms.as_str()),
                ("backfilled_recalled_updated_ts_v1", "1"),
                ("backfilled_index_mask_v1", "1"),
                ("normalized_ts_ms_v1", "1"),
                ("fixed_outgoing_unread_v1", "1"),
                ("backfill_read_watermarks_v1", "1"),
                ("repaired_inflated_unread_v1", "1"),
                (MIGRATED_V5_RICH_MSG_COLS_KEY, "1"),
                (MIGRATED_V5_TEXT_STYLES_COL_KEY, "1"),
                (MIGRATED_V5_MINIAPP_TABLES_KEY, "1"),
                (MIGRATED_V5_CONTACTS_INDEX_KEY, "1"),
                (MIGRATED_V5_PHASE3_QM_TTL_KEY, "1"),
                (MIGRATED_V5_PHASE4_STICKER_CACHE_KEY, "1"),
                (MIGRATED_V5_GLOBAL_MEDIA_INDEX_KEY, "1"),
                (MIGRATED_V5_GDRIVE_DELETED_MSG_TS_KEY, "1"),
                (MIGRATED_V5_MEDIA_LIBRARY_KEY, "1"),
            ] {
                tx.execute(
                    "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
                    params![k, v],
                )?;
            }

            tx.commit()?;
            for schema in ["main", "hist"] {
                let (busy, log, checkpointed): (i64, i64, i64) = dst
                    .query_row(
                        &format!("PRAGMA {schema}.wal_checkpoint(TRUNCATE)"),
                        [],
                        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                    )
                    .with_context(|| {
                        format!(
                            "Không thể hoàn tất wal_checkpoint(TRUNCATE) cho {schema} khi chuyển đổi v5"
                        )
                    })?;
                if busy != 0 || (log >= 0 && checkpointed < log) {
                    bail!(
                        "wal_checkpoint(TRUNCATE) cho {schema} chưa hoàn tất (busy={busy}, log={log}, checkpointed={checkpointed})"
                    );
                }
            }
            drop(dst);
            Ok(())
        })();

        if let Err(err) = mig_result {
            remove_sqlite_with_sidecars(&meta_tmp);
            remove_sqlite_with_sidecars(&hist_tmp);
            return Err(err);
        }

        let _ = legacy_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        drop(legacy_conn);

        let _ = std::fs::remove_file(append_suffix(&meta_tmp, "-wal"));
        let _ = std::fs::remove_file(append_suffix(&meta_tmp, "-shm"));
        let _ = std::fs::remove_file(append_suffix(&hist_tmp, "-wal"));
        let _ = std::fs::remove_file(append_suffix(&hist_tmp, "-shm"));

        std::fs::rename(&meta_tmp, &split.meta_path).with_context(|| {
            format!(
                "Không thể hoàn tất chuyển đổi {} -> {}",
                meta_tmp.display(),
                split.meta_path.display()
            )
        })?;
        if let Err(err) = std::fs::rename(&hist_tmp, &split.history_path) {
            let _ = std::fs::remove_file(&split.meta_path);
            let _ = std::fs::remove_file(&hist_tmp);
            return Err(err).with_context(|| {
                format!(
                    "Không thể hoàn tất chuyển đổi {} -> {}",
                    hist_tmp.display(),
                    split.history_path.display()
                )
            });
        }

        let backup_target = if split.legacy_v4_backup_path.exists() {
            append_suffix(
                &split.legacy_v4_backup_path,
                &format!(".{}", chrono::Utc::now().timestamp_millis()),
            )
        } else {
            split.legacy_v4_backup_path.clone()
        };
        if let Err(err) = std::fs::rename(&split.legacy_v4_path, &backup_target) {
            eprintln!(
                "[teza][store] Warning: failed to move legacy v4 DB {} -> {}: {err}",
                split.legacy_v4_path.display(),
                backup_target.display()
            );
        } else {
            let _ = std::fs::remove_file(append_suffix(&split.legacy_v4_path, "-wal"));
            let _ = std::fs::remove_file(append_suffix(&split.legacy_v4_path, "-shm"));
            let _ = std::fs::remove_file(append_suffix(&split.legacy_v4_path, "-journal"));
        }

        Ok(())
    }

    fn backfill_missing_schedule_anchor_days(&self) -> Result<()> {
        let missing_anchors: Vec<(String, i64)> = {
            let mut stmt = self.conn.prepare(
                "SELECT id, send_at_ts FROM main.scheduled_messages WHERE anchor_day IS NULL",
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
                        "UPDATE main.scheduled_messages SET anchor_day = ?2 WHERE id = ?1 AND anchor_day IS NULL",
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
            "SELECT k, v FROM main.store_meta
             WHERE k IN (
                 'schema_version',
                 'key_check',
                 'backfilled_recalled_updated_ts_v1',
                 'backfilled_index_mask_v1',
                 'repaired_inflated_unread_v1',
                 'migrated_v5_rich_msg_cols_v1',
                 'migrated_v5_text_styles_col_v1',
                 'migrated_v5_miniapp_tables_v1',
                 'migrated_v5_contacts_index_v1',
                 'migrated_v5_phase3_qm_ttl_v1',
                 'migrated_v5_phase4_sticker_cache_v1',
                 'migrated_v5_global_media_index_v1',
                 'migrated_v5_gdrive_deleted_msg_ts_v1',
                 'migrated_v5_media_library_v1'
             )",
        ) {
            Ok(s) => s,
            Err(err) => {
                let msg = err.to_string().to_ascii_lowercase();
                if msg.contains("not a database") || msg.contains("encrypted") || msg.contains("malformed") {
                    return Err(err.into());
                }
                return Ok(false);
            }
        };
        let mut schema_ver: Option<String> = None;
        let mut key_check: Option<String> = None;
        let mut has_recalled_bf = false;
        let mut has_mask_bf = false;
        let mut has_unread_repair = false;
        let mut has_rich_msg_cols = false;
        let mut has_text_styles_col = false;
        let mut has_miniapp_tables = false;
        let mut has_contacts_index = false;
        let mut has_phase3_qm_ttl = false;
        let mut has_phase4_sticker_cache = false;
        let mut has_global_media_index = false;
        let mut has_gdrive_deleted_msg_ts = false;
        let mut has_media_library = false;

        let mut rows = stmt.query([])?;
        while let Some(r) = rows.next()? {
            let k: String = r.get(0)?;
            let v: String = r.get(1)?;
            match k.as_str() {
                "schema_version" => schema_ver = Some(v),
                "key_check" => key_check = Some(v),
                "backfilled_recalled_updated_ts_v1" => has_recalled_bf = v == "1",
                "backfilled_index_mask_v1" => has_mask_bf = v == "1",
                "repaired_inflated_unread_v1" => has_unread_repair = v == "1",
                MIGRATED_V5_RICH_MSG_COLS_KEY => has_rich_msg_cols = v == "1",
                MIGRATED_V5_TEXT_STYLES_COL_KEY => has_text_styles_col = v == "1",
                MIGRATED_V5_MINIAPP_TABLES_KEY => has_miniapp_tables = v == "1",
                MIGRATED_V5_CONTACTS_INDEX_KEY => has_contacts_index = v == "1",
                MIGRATED_V5_PHASE3_QM_TTL_KEY => has_phase3_qm_ttl = v == "1",
                MIGRATED_V5_PHASE4_STICKER_CACHE_KEY => has_phase4_sticker_cache = v == "1",
                MIGRATED_V5_GLOBAL_MEDIA_INDEX_KEY => has_global_media_index = v == "1",
                MIGRATED_V5_GDRIVE_DELETED_MSG_TS_KEY => has_gdrive_deleted_msg_ts = v == "1",
                MIGRATED_V5_MEDIA_LIBRARY_KEY => has_media_library = v == "1",
                _ => {}
            }
        }
        drop(rows);
        drop(stmt);

        if schema_ver.as_deref() != Some(CURRENT_SCHEMA_VERSION)
            || !has_recalled_bf
            || !has_mask_bf
            || !has_unread_repair
            || !has_rich_msg_cols
            || !has_text_styles_col
            || !has_miniapp_tables
            || !has_contacts_index
            || !has_phase3_qm_ttl
            || !has_phase4_sticker_cache
            || !has_global_media_index
            || !has_gdrive_deleted_msg_ts
            || !has_media_library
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
        let hist_ok: i64 = self
            .conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM hist.sqlite_master WHERE type = 'table' AND name = 'messages_fts')",
                [],
                |r| r.get(0),
            )
            .context("Không mở được tệp lịch sử v5 (sai khóa hoặc dữ liệu bị hỏng)")?;
        if hist_ok == 0 {
            return Ok(false);
        }
        {
            let mut tcol_stmt = self.conn.prepare("PRAGMA main.table_info(threads)")?;
            let tcols: std::collections::HashSet<String> = tcol_stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(std::result::Result::ok)
                .collect();
            for required in [
                "original_name",
                "alias",
                "last_read_in_ts",
                "peer_read_ts",
                "muted_until_ts",
                "is_archived",
                "is_hidden",
                "is_low_priority",
                "ttl_ms",
                "birthday_sdob",
            ] {
                if !tcols.contains(required) {
                    return Ok(false);
                }
            }
        }
        {
            let mut scol_stmt = self
                .conn
                .prepare("PRAGMA main.table_info(scheduled_messages)")?;
            let scols: std::collections::HashSet<String> = scol_stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(std::result::Result::ok)
                .collect();
            for required in [
                "next_attempt_ts",
                "bypass_misfire",
                "anchor_day",
                "task_kind",
                "snapshot_attachment",
                "attachment_source_name",
                "last_result",
                "text_styles_json",
                "batch_id",
                "batch_label",
            ] {
                if !scols.contains(required) {
                    return Ok(false);
                }
            }
        }
        {
            let mut acol_stmt = self.conn.prepare("PRAGMA main.table_info(api_clients)")?;
            let acols: std::collections::HashSet<String> = acol_stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(std::result::Result::ok)
                .collect();
            if !acols.contains("allowed_attachment_roots_json") {
                return Ok(false);
            }
        }
        {
            let mut dcol_stmt = self
                .conn
                .prepare("PRAGMA main.table_info(gdrive_deleted_messages)")?;
            let dcols: std::collections::HashSet<String> = dcol_stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(std::result::Result::ok)
                .collect();
            if !dcols.contains("msg_ts") {
                return Ok(false);
            }
        }
        {
            let mut col_stmt = self.conn.prepare("PRAGMA hist.table_info(messages)")?;
            let cols: std::collections::HashSet<String> = col_stmt
                .query_map([], |row| row.get::<_, String>(1))?
                .filter_map(std::result::Result::ok)
                .collect();
            for required in [
                "cli_msg_id",
                "reaction_actors_json",
                "updated_ts",
                "index_mask",
                "mentions_json",
                "group_layout_id",
                "urgency",
                "duration_ms",
                "thumb_url",
                "text_styles_json",
                "ttl_ms",
            ] {
                if !cols.contains(required) {
                    return Ok(false);
                }
            }
        }
        {
            let mut tbl_stmt = self
                .conn
                .prepare("SELECT name FROM main.sqlite_master WHERE type = 'table'")?;
            let tables: std::collections::HashSet<String> = tbl_stmt
                .query_map([], |row| row.get::<_, String>(0))?
                .filter_map(std::result::Result::ok)
                .collect();
            for required in [
                "miniapp_installs",
                "miniapp_permissions",
                "miniapp_local_kv",
                "miniapp_group_bindings",
                "miniapp_group_drivers",
                "seen_reaction_events",
                "group_member_index",
                "quick_messages",
                "sticker_cache",
                "contact_birthday_notes",
            ] {
                if !tables.contains(required) {
                    return Ok(false);
                }
            }
        }
        {
            let idx_count: i64 = self.conn.query_row(
                "SELECT COUNT(*) FROM hist.sqlite_master
                 WHERE type = 'index'
                   AND name IN ('idx_messages_ttl_expiry', 'idx_messages_global_media_ts')",
                [],
                |r| r.get(0),
            )?;
            if idx_count < 2 {
                return Ok(false);
            }
        }
        let repaired_reactions_v2: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'repaired_replayed_reactions_v2' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if repaired_reactions_v2.as_deref() != Some("1") {
            return Ok(false);
        }
        self.backfill_missing_schedule_anchor_days()?;
        Ok(true)
    }

    pub(super) fn migrate(&self, db_existed: bool) -> Result<()> {
        if db_existed && self.try_fast_path_startup_check()? {
            return Ok(());
        }
        init_v5_schema_on_conn(&self.conn)?;

        let existing_check: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'key_check' LIMIT 1",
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
            self.conn.execute(
                "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('key_check', ?1)",
                params![KEY_CHECK_VALUE],
            )?;
        }

        let backfilled_recalled_updated_ts: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'backfilled_recalled_updated_ts_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if backfilled_recalled_updated_ts.is_none() {
            let tx = self.conn.unchecked_transaction()?;
            let has_unbackfilled_recalled: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM hist.messages WHERE is_recalled = 1 AND updated_ts = 0)",
                [],
                |r| r.get(0),
            )?;
            if has_unbackfilled_recalled {
                let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
                tx.execute(
                    "UPDATE hist.messages SET updated_ts = ?1 WHERE is_recalled = 1 AND updated_ts = 0",
                    params![mut_ts],
                )?;
            }
            tx.execute(
                "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('backfilled_recalled_updated_ts_v1', '1')",
                [],
            )?;
            tx.commit()?;
        }

        let backfilled_index_mask: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'backfilled_index_mask_v1' LIMIT 1",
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
                     FROM hist.messages",
                )?;
                let mut rows = stmt.query([])?;
                while let Some(r) = rows.next()? {
                    let thread_id: String = r.get(0)?;
                    let msg_id: String = r.get(1)?;
                    let msg_type: String = r.get(2)?;
                    let raw_text: String = r.get(3)?;
                    let is_recalled = r.get::<_, i64>(4)? != 0;
                    let is_pinned = r.get::<_, i64>(5)? != 0;
                    let raw_att_url: Option<String> = r.get(6)?;
                    let raw_att_name: Option<String> = r.get(7)?;
                    let aad = msg_aad(&thread_id, &msg_id);
                    let plain_text = self
                        .cipher
                        .decrypt_or_legacy(&aad, &raw_text)
                        .unwrap_or_default();
                    let plain_att_url = raw_att_url
                        .as_deref()
                        .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                    let plain_att_name = raw_att_name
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
                    "UPDATE hist.messages SET index_mask = ?3 WHERE thread_id = ?1 AND msg_id = ?2",
                )?;
                for (thread_id, msg_id, mask) in updates {
                    upd.execute(params![thread_id, msg_id, mask])?;
                }
            }
            tx.execute(
                "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('backfilled_index_mask_v1', '1')",
                [],
            )?;
            tx.commit()?;
        }

        let repaired_inflated_unread: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'repaired_inflated_unread_v1' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if repaired_inflated_unread.is_none() {
            self.conn.execute_batch(
                "UPDATE main.threads
                 SET unread_count = MIN(
                     unread_count,
                     (SELECT COUNT(*)
                      FROM hist.messages m
                      WHERE m.thread_id = threads.id
                        AND m.is_outgoing = 0
                        AND m.ts > MAX(
                            threads.last_read_in_ts,
                            COALESCE((SELECT MAX(o.ts) FROM hist.messages o WHERE o.thread_id = threads.id AND o.is_outgoing = 1), 0)
                        ))
                 )
                 WHERE unread_count > 1
                   AND EXISTS (SELECT 1 FROM hist.messages m WHERE m.thread_id = threads.id)
                   AND COALESCE((SELECT MAX(m.ts) FROM hist.messages m WHERE m.thread_id = threads.id), 0) >= threads.last_ts;
                 INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('repaired_inflated_unread_v1', '1');",
            )?;
        }

        self.conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS main.seen_reaction_events (
                 event_key TEXT PRIMARY KEY,
                 created_ts INTEGER NOT NULL
             );
             CREATE INDEX IF NOT EXISTS main.idx_seen_reaction_events_ts
                 ON seen_reaction_events(created_ts);",
        )?;

        let repaired_replayed_reactions: Option<String> = self
            .conn
            .query_row(
                "SELECT v FROM main.store_meta WHERE k = 'repaired_replayed_reactions_v2' LIMIT 1",
                [],
                |r| r.get(0),
            )
            .optional()?;
        if repaired_replayed_reactions.as_deref() != Some("1")
            && self.heal_replayed_reaction_counts_in_db().is_ok()
        {
            self.conn.execute(
                "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES ('repaired_replayed_reactions_v2', '1')",
                [],
            )?;
        }

        let msg_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM hist.messages", [], |r| r.get(0))?;
        let fts_count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM hist.messages_fts", [], |r| r.get(0))?;
        if msg_count > 0 && fts_count == 0 {
            let keep_recalled = self.get_keep_recalled_messages();
            let tx = self.conn.unchecked_transaction()?;
            fts_rebuild_on_disk_in_tx(&tx, &self.cipher, keep_recalled)?;
            tx.commit()?;
        }

        self.backfill_missing_schedule_anchor_days()?;

        for (k, v) in [
            ("schema_version", CURRENT_SCHEMA_VERSION),
            ("normalized_ts_ms_v1", "1"),
            ("fixed_outgoing_unread_v1", "1"),
            ("backfill_read_watermarks_v1", "1"),
            (MIGRATED_V5_RICH_MSG_COLS_KEY, "1"),
            (MIGRATED_V5_TEXT_STYLES_COL_KEY, "1"),
            (MIGRATED_V5_MINIAPP_TABLES_KEY, "1"),
            (MIGRATED_V5_CONTACTS_INDEX_KEY, "1"),
            (MIGRATED_V5_PHASE3_QM_TTL_KEY, "1"),
            (MIGRATED_V5_PHASE4_STICKER_CACHE_KEY, "1"),
            (MIGRATED_V5_GLOBAL_MEDIA_INDEX_KEY, "1"),
            (MIGRATED_V5_GDRIVE_DELETED_MSG_TS_KEY, "1"),
            (MIGRATED_V5_MEDIA_LIBRARY_KEY, "1"),
        ] {
            self.conn.execute(
                "INSERT OR REPLACE INTO main.store_meta (k, v) VALUES (?1, ?2)",
                params![k, v],
            )?;
        }
        Ok(())
    }
}
