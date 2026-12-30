use anyhow::{anyhow, bail, Result};
use base64::Engine as _;
use chrono::Utc;
use ring::pbkdf2;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use serde::{Deserialize, Serialize};
use std::num::NonZeroU32;

use super::{folder_aad, fts_delete_thread_in_tx, sched_aad, thread_aad, DbCipher, MessageStore};
use crate::chat::parser::normalize_ts_ms;
use crate::chat::{ChatFolderDto, FolderFilter, ThreadDto, ThreadKind};

const HIDDEN_CHAT_PIN_META_KEY: &str = "hidden_chat_pin_v1";
const HIDDEN_CHAT_PIN_AAD: &[u8] = b"meta:hidden_chat_pin_v1";
const HIDDEN_CHAT_PIN_ITERATIONS: u32 = 120_000;

fn validate_four_digit_pin(pin: &str) -> Result<()> {
    let bytes = pin.as_bytes();
    if bytes.len() != 4 || !bytes.iter().all(|b| b.is_ascii_digit()) {
        bail!("PIN must be exactly 4 digits");
    }
    Ok(())
}

fn hash_hidden_pin(pin: &str) -> Result<String> {
    validate_four_digit_pin(pin)?;
    let mut salt = [0u8; 16];
    getrandom::fill(&mut salt).map_err(|e| anyhow!("failed to generate PIN salt: {e}"))?;
    let mut derived = [0u8; 32];
    let iters = NonZeroU32::new(HIDDEN_CHAT_PIN_ITERATIONS).expect("non-zero iterations");
    pbkdf2::derive(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iters,
        &salt,
        pin.as_bytes(),
        &mut derived,
    );
    let b64 = base64::engine::general_purpose::STANDARD;
    Ok(format!(
        "v1:{HIDDEN_CHAT_PIN_ITERATIONS}:{}:{}",
        b64.encode(salt),
        b64.encode(derived)
    ))
}

fn verify_hidden_pin_hash(encoded: &str, pin: &str) -> bool {
    if validate_four_digit_pin(pin).is_err() {
        return false;
    }
    if let Some(expected_md5) = encoded.strip_prefix("md5:") {
        let actual = crate::crypto::md5_hex(pin);
        let a = actual.as_bytes();
        let b = expected_md5.trim().to_ascii_lowercase();
        let b = b.as_bytes();
        if a.len() != 32 || b.len() != 32 {
            return false;
        }
        let mut diff = 0u8;
        for i in 0..32 {
            diff |= a[i] ^ b[i];
        }
        return diff == 0;
    }
    let mut parts = encoded.split(':');
    let Some(ver) = parts.next() else {
        return false;
    };
    let Some(iters_str) = parts.next() else {
        return false;
    };
    let Some(salt_b64) = parts.next() else {
        return false;
    };
    let Some(hash_b64) = parts.next() else {
        return false;
    };
    if ver != "v1" || parts.next().is_some() {
        return false;
    }
    let Ok(iters_raw) = iters_str.parse::<u32>() else {
        return false;
    };
    let Some(iters) = NonZeroU32::new(iters_raw) else {
        return false;
    };
    let b64 = base64::engine::general_purpose::STANDARD;
    let Ok(salt) = b64.decode(salt_b64) else {
        return false;
    };
    let Ok(expected) = b64.decode(hash_b64) else {
        return false;
    };
    if salt.len() < 8 || expected.len() != 32 {
        return false;
    }
    pbkdf2::verify(
        pbkdf2::PBKDF2_HMAC_SHA256,
        iters,
        &salt,
        pin.as_bytes(),
        &expected,
    )
    .is_ok()
}

pub(super) fn is_raw_numeric_uid_like(s: &str) -> bool {
    let t = s.trim();
    if t.is_empty() {
        return false;
    }
    if t.chars().all(|c| c.is_ascii_digit()) {
        return true;
    }
    if let Some((lhs, rhs)) = t.split_once('_') {
        return !lhs.is_empty()
            && !rhs.is_empty()
            && lhs.chars().all(|c| c.is_ascii_digit())
            && rhs.chars().all(|c| c.is_ascii_digit());
    }
    false
}

pub(super) fn is_placeholder_thread_title(title: &str, thread_id: &str) -> bool {
    let trimmed = title.trim();
    trimmed.is_empty() || trimmed == thread_id.trim() || is_raw_numeric_uid_like(trimmed)
}

pub(super) fn is_placeholder_group_title(title: &str, thread_id: &str) -> bool {
    if is_placeholder_thread_title(title, thread_id) {
        return true;
    }
    let trimmed = title.trim();
    if let Some(rest) = trimmed.strip_prefix("Nhóm ").map(str::trim) {
        return rest == thread_id.trim() || is_raw_numeric_uid_like(rest);
    }
    false
}

fn decrypt_thread_opt_field(cipher: &DbCipher, aad: &[u8], stored: &str) -> Result<String> {
    if stored.is_empty() {
        Ok(String::new())
    } else {
        cipher.decrypt_or_legacy(aad, stored)
    }
}

fn normalize_member_uid(raw: &str) -> String {
    raw.trim()
        .split('_')
        .next()
        .unwrap_or(raw.trim())
        .trim()
        .to_string()
}

impl MessageStore {
    pub fn upsert_thread(&self, t: &ThreadDto) -> Result<()> {
        self.upsert_thread_inner(t, false, false, false, false)
    }

    pub fn upsert_thread_synced(&self, t: &ThreadDto) -> Result<()> {
        self.upsert_thread_inner(t, true, true, false, false)
    }

    pub fn upsert_thread_synced_with_read_state(
        &self,
        t: &ThreadDto,
        overwrite_pinned: bool,
        remote_read_authoritative: bool,
    ) -> Result<()> {
        self.upsert_thread_inner(
            t,
            overwrite_pinned,
            overwrite_pinned,
            remote_read_authoritative,
            false,
        )
    }

    pub fn upsert_threads_synced_batch(
        &mut self,
        items: &[(&ThreadDto, bool, bool)],
    ) -> Result<()> {
        self.upsert_threads_synced_batch_inner(items, None)
    }

    pub fn upsert_threads_synced_batch_with_aliases(
        &mut self,
        items: &[(&ThreadDto, bool, bool)],
        overwrite_aliases: bool,
    ) -> Result<()> {
        self.upsert_threads_synced_batch_inner(items, Some(overwrite_aliases))
    }

    fn upsert_threads_synced_batch_inner(
        &mut self,
        items: &[(&ThreadDto, bool, bool)],
        overwrite_aliases_override: Option<bool>,
    ) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        let mut watermarks: std::collections::HashMap<String, i64> =
            std::collections::HashMap::new();
        {
            let mut wm_stmt = tx.prepare_cached(
                "SELECT thread_id, cleared_before_ts FROM thread_clear_watermarks WHERE cleared_before_ts > 0",
            )?;
            let mut rows = wm_stmt.query([])?;
            while let Some(r) = rows.next()? {
                watermarks.insert(r.get::<_, String>(0)?, r.get::<_, i64>(1)?);
            }
        }
        for &(t, overwrite_pinned, remote_read_authoritative) in items {
            let overwrite_aliases = overwrite_aliases_override.unwrap_or(overwrite_pinned);
            let cleared_before_ts = watermarks.get(t.id.trim()).copied().unwrap_or(0);
            Self::upsert_thread_on_conn(
                &tx,
                &self.cipher,
                t,
                overwrite_pinned,
                overwrite_aliases,
                remote_read_authoritative,
                cleared_before_ts,
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    fn upsert_thread_on_conn(
        conn: &Connection,
        cipher: &DbCipher,
        t: &ThreadDto,
        overwrite_pinned: bool,
        overwrite_aliases: bool,
        remote_read_authoritative: bool,
        cleared_before_ts: i64,
    ) -> Result<()> {
        let last_ts = normalize_ts_ms(t.last_ts);
        if cleared_before_ts > 0 && last_ts <= cleared_before_ts {
            // Keep deleted threads suppressed when their remote last_ts predates the clear
            // watermark, but if the row ALREADY exists (resurrected by a newer message), refresh
            // its authoritative kind/title/avatar without touching last_ts, last_preview, or unread.
            let existing_kind: Option<String> = conn
                .prepare_cached("SELECT kind FROM threads WHERE id = ?1 LIMIT 1")?
                .query_row(params![&t.id], |r| r.get(0))
                .optional()?;
            if let Some(curr_kind) = existing_kind {
                if t.kind == ThreadKind::Group {
                    let title = if is_placeholder_group_title(&t.original_name, &t.id) {
                        &t.title
                    } else {
                        &t.original_name
                    };
                    Self::upsert_group_thread_profile_meta_on_conn(
                        conn, cipher, &t.id, title, &t.avatar,
                    )?;
                    return Ok(());
                }
                if curr_kind == "group" && t.kind == ThreadKind::Direct {
                    return Ok(());
                }
                let kind_str = match t.kind {
                    ThreadKind::Direct => "direct",
                    ThreadKind::Group => "group",
                    ThreadKind::Cloud => "cloud",
                };
                if curr_kind != kind_str {
                    conn.prepare_cached("UPDATE threads SET kind = ?2 WHERE id = ?1")?
                        .execute(params![&t.id, kind_str])?;
                }
                let raw_title = if !t.original_name.trim().is_empty()
                    && !is_placeholder_thread_title(&t.original_name, &t.id)
                {
                    t.original_name.trim()
                } else {
                    t.title.trim()
                };
                let _ = Self::upsert_thread_profile_meta_on_conn(
                    conn,
                    cipher,
                    &t.id,
                    raw_title,
                    t.avatar.trim(),
                )?;
            }
            return Ok(());
        }
        let kind_str = match t.kind {
            ThreadKind::Direct => "direct",
            ThreadKind::Group => "group",
            ThreadKind::Cloud => "cloud",
        };
        let aad = thread_aad(&t.id);
        let clean_alias = t.alias.trim();
        let clean_orig_raw = t.original_name.trim();
        let clean_title_raw = t.title.trim();
        let effective_orig = if !clean_orig_raw.is_empty()
            && !is_placeholder_thread_title(clean_orig_raw, &t.id)
        {
            clean_orig_raw
        } else if clean_alias.is_empty() && !is_placeholder_thread_title(clean_title_raw, &t.id) {
            clean_title_raw
        } else {
            ""
        };
        let effective_title = if !clean_alias.is_empty() {
            clean_alias
        } else if !clean_title_raw.is_empty() {
            clean_title_raw
        } else if !effective_orig.is_empty() {
            effective_orig
        } else {
            t.id.as_str()
        };
        let enc_title = cipher.encrypt_str(&aad, effective_title)?;
        let enc_original_name = cipher.encrypt_str(&aad, effective_orig)?;
        let enc_alias = cipher.encrypt_str(&aad, clean_alias)?;
        let enc_avatar = cipher.encrypt_str(&aad, &t.avatar)?;
        let enc_preview = cipher.encrypt_str(&aad, &t.last_preview)?;
        let preview_empty = t.last_preview.is_empty() as i64;
        let avatar_empty = t.avatar.is_empty() as i64;
        let title_fallback = (effective_title == t.id || effective_title.is_empty()) as i64;
        let orig_fallback =
            (effective_orig.is_empty() || is_placeholder_thread_title(effective_orig, &t.id))
                as i64;
        let alias_empty = clean_alias.is_empty() as i64;
        let clear_unread = (t.unread_count == 0
            && (t.last_preview.starts_with("Bạn:") || remote_read_authoritative))
            as i64;
        let explicit_read_in_ts = normalize_ts_ms(t.last_read_in_ts);
        let read_in_ts = if clear_unread == 1 {
            last_ts.max(explicit_read_in_ts)
        } else {
            explicit_read_in_ts
        };
        let mut stmt = conn.prepare_cached(
            r#"
            INSERT INTO threads (id, title, title_norm, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob)
            VALUES (?1, ?2, '', ?22, ?23, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?15, ?16, ?17, ?18, ?20, ?21, ?26, ?28)
            ON CONFLICT(id) DO UPDATE SET
                title = CASE
                    WHEN threads.kind = 'group' AND excluded.kind = 'direct' THEN threads.title
                    WHEN ?25 = 0 THEN excluded.title
                    WHEN excluded.kind = 'group' AND threads.kind != 'group' AND threads.alias = '' THEN excluded.title
                    WHEN ?12 = 1 THEN threads.title
                    WHEN ?27 = 0 AND threads.alias != '' THEN threads.title
                    ELSE excluded.title
                END,
                title_norm = '',
                original_name = CASE
                    WHEN threads.kind = 'group' AND excluded.kind = 'direct' THEN threads.original_name
                    WHEN excluded.kind = 'group' AND threads.kind != 'group' THEN excluded.original_name
                    WHEN ?24 = 1 THEN threads.original_name
                    ELSE excluded.original_name
                END,
                alias = CASE
                    WHEN threads.kind = 'group' AND excluded.kind = 'direct' THEN threads.alias
                    WHEN ?25 = 0 THEN excluded.alias
                    WHEN ?27 = 1 THEN excluded.alias
                    ELSE threads.alias
                END,
                avatar = CASE
                    WHEN threads.kind = 'group' AND excluded.kind = 'direct' THEN threads.avatar
                    WHEN excluded.kind = 'group' AND threads.kind != 'group' THEN excluded.avatar
                    WHEN ?11 = 1 THEN threads.avatar ELSE excluded.avatar END,
                kind = CASE
                    WHEN threads.kind = 'group' AND excluded.kind = 'direct' THEN threads.kind
                    ELSE excluded.kind
                END,
                last_preview = CASE
                    WHEN ?10 = 1 OR excluded.last_ts < threads.last_ts THEN threads.last_preview
                    ELSE excluded.last_preview
                END,
                last_ts = MAX(excluded.last_ts, threads.last_ts),
                unread_count = CASE
                    WHEN ?13 = 1 AND excluded.last_ts >= threads.last_ts THEN 0
                    ELSE MAX(excluded.unread_count, threads.unread_count)
                END,
                is_pinned = CASE
                    WHEN ?14 = 1 THEN excluded.is_pinned
                    ELSE MAX(excluded.is_pinned, threads.is_pinned)
                END,
                is_muted = MAX(excluded.is_muted, threads.is_muted),
                last_read_in_ts = CASE
                    WHEN ?13 = 1 AND excluded.last_ts >= threads.last_ts
                    THEN MAX(threads.last_read_in_ts, excluded.last_read_in_ts, excluded.last_ts)
                    ELSE MAX(threads.last_read_in_ts, ?19)
                END,
                peer_read_ts = MAX(threads.peer_read_ts, excluded.peer_read_ts),
                muted_until_ts = MAX(threads.muted_until_ts, excluded.muted_until_ts),
                is_archived = MAX(threads.is_archived, excluded.is_archived),
                is_hidden = MAX(threads.is_hidden, excluded.is_hidden),
                is_low_priority = CASE
                    WHEN MAX(threads.is_archived, excluded.is_archived) != 0 THEN 0
                    ELSE MAX(threads.is_low_priority, excluded.is_low_priority)
                END,
                ttl_ms = CASE
                    WHEN excluded.ttl_ms > 0 THEN excluded.ttl_ms
                    ELSE threads.ttl_ms
                END,
                birthday_sdob = CASE
                    WHEN excluded.birthday_sdob != '' THEN excluded.birthday_sdob
                    ELSE threads.birthday_sdob
                END
            "#,
        )?;
        stmt.execute(params![
            t.id,
            enc_title,
            enc_avatar,
            kind_str,
            enc_preview,
            last_ts,
            t.unread_count,
            t.is_pinned as i64,
            t.is_muted as i64,
            preview_empty,
            avatar_empty,
            title_fallback,
            clear_unread,
            overwrite_pinned as i64,
            read_in_ts,
            normalize_ts_ms(t.peer_read_ts),
            normalize_ts_ms(t.muted_until_ts),
            t.is_archived as i64,
            explicit_read_in_ts,
            t.is_hidden as i64,
            (t.is_low_priority && !t.is_archived) as i64,
            enc_original_name,
            enc_alias,
            orig_fallback,
            alias_empty,
            t.ttl_ms.max(0),
            overwrite_aliases as i64,
            t.birthday_sdob.trim(),
        ])?;
        Ok(())
    }

    fn upsert_thread_inner(
        &self,
        t: &ThreadDto,
        overwrite_pinned: bool,
        overwrite_aliases: bool,
        remote_read_authoritative: bool,
        ignore_clear_watermark: bool,
    ) -> Result<()> {
        let cleared_before_ts = if ignore_clear_watermark {
            0
        } else {
            self.get_thread_cleared_before_ts(&t.id)
        };
        Self::upsert_thread_on_conn(
            &self.conn,
            &self.cipher,
            t,
            overwrite_pinned,
            overwrite_aliases,
            remote_read_authoritative,
            cleared_before_ts,
        )
    }

    pub(super) fn list_threads_window_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        folder: FolderFilter,
        limit: Option<usize>,
        offset: usize,
    ) -> Result<(Vec<ThreadDto>, bool)> {
        let base_sql = match folder {
            FolderFilter::All => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::Priority => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE is_archived = 0 AND is_hidden = 0 AND is_low_priority = 0 ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::LowPriority => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE is_archived = 0 AND is_hidden = 0 AND is_low_priority != 0 ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::Unread => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE unread_count > 0 ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::Direct => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE kind = 'direct' ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::Group => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE kind = 'group' ORDER BY is_pinned DESC, last_ts DESC, id ASC",
            FolderFilter::Cloud => "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob FROM threads WHERE kind = 'cloud' ORDER BY is_pinned DESC, last_ts DESC, id ASC",
        };
        if let Some(0) = limit {
            return Ok((Vec::new(), false));
        }

        struct RawThreadRow {
            id: String,
            enc_title: String,
            enc_original_name: String,
            enc_alias: String,
            enc_avatar: String,
            kind_str: String,
            enc_preview: String,
            last_ts: i64,
            unread: i64,
            pinned: i64,
            muted: i64,
            last_read_in_ts: i64,
            peer_read_ts: i64,
            raw_muted_until_ts: i64,
            archived: i64,
            hidden: i64,
            low_priority: i64,
            ttl_ms: i64,
            birthday_sdob: String,
        }
        let map_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RawThreadRow> {
            Ok(RawThreadRow {
                id: row.get::<_, String>(0)?,
                enc_title: row.get::<_, String>(1)?,
                enc_original_name: row.get::<_, String>(2)?,
                enc_alias: row.get::<_, String>(3)?,
                enc_avatar: row.get::<_, String>(4)?,
                kind_str: row.get::<_, String>(5)?,
                enc_preview: row.get::<_, String>(6)?,
                last_ts: row.get::<_, i64>(7)?,
                unread: row.get::<_, i64>(8)?,
                pinned: row.get::<_, i64>(9)?,
                muted: row.get::<_, i64>(10)?,
                last_read_in_ts: row.get::<_, i64>(11)?,
                peer_read_ts: row.get::<_, i64>(12)?,
                raw_muted_until_ts: row.get::<_, i64>(13)?,
                archived: row.get::<_, i64>(14)?,
                hidden: row.get::<_, i64>(15)?,
                low_priority: row.get::<_, i64>(16)?,
                ttl_ms: row.get::<_, i64>(17).unwrap_or(0),
                birthday_sdob: row.get::<_, String>(18).unwrap_or_default(),
            })
        };

        let mut raw_rows: Vec<RawThreadRow> = match limit {
            Some(lim) => {
                let sql = format!("{base_sql} LIMIT ?1 OFFSET ?2");
                let fetch_limit = i64::try_from(lim.saturating_add(1)).unwrap_or(i64::MAX);
                let off = i64::try_from(offset).unwrap_or(i64::MAX);
                let mut stmt = conn.prepare_cached(&sql)?;
                let mapped = stmt.query_map(params![fetch_limit, off], map_row)?;
                mapped.collect::<std::result::Result<Vec<_>, _>>()?
            }
            None => {
                let mut stmt = conn.prepare_cached(base_sql)?;
                let mapped = stmt.query_map([], map_row)?;
                mapped.collect::<std::result::Result<Vec<_>, _>>()?
            }
        };

        let has_more = match limit {
            Some(lim) if raw_rows.len() > lim => {
                raw_rows.truncate(lim);
                true
            }
            _ => false,
        };

        let now_ms = chrono::Utc::now().timestamp_millis();
        let mut out = Vec::with_capacity(raw_rows.len());
        for RawThreadRow {
            id,
            enc_title,
            enc_original_name,
            enc_alias,
            enc_avatar,
            kind_str,
            enc_preview,
            last_ts,
            unread,
            pinned,
            muted,
            last_read_in_ts,
            peer_read_ts,
            raw_muted_until_ts,
            archived,
            hidden,
            low_priority,
            ttl_ms,
            birthday_sdob,
        } in raw_rows
        {
            let aad = thread_aad(&id);
            let title = cipher.decrypt_str(&aad, &enc_title)?;
            let original_name = decrypt_thread_opt_field(cipher, &aad, &enc_original_name)?;
            let alias = decrypt_thread_opt_field(cipher, &aad, &enc_alias)?;
            let avatar = cipher.decrypt_str(&aad, &enc_avatar)?;
            let last_preview = cipher.decrypt_str(&aad, &enc_preview)?;
            let kind = match kind_str.as_str() {
                "group" => ThreadKind::Group,
                "cloud" => ThreadKind::Cloud,
                _ => ThreadKind::Direct,
            };
            let mute_expired =
                muted != 0 && raw_muted_until_ts > 0 && raw_muted_until_ts <= now_ms;
            let is_muted = muted != 0 && !mute_expired;
            let muted_until_ts = if is_muted { raw_muted_until_ts } else { 0 };
            out.push(ThreadDto {
                id,
                title,
                original_name,
                alias,
                avatar,
                kind,
                last_preview,
                last_ts,
                unread_count: unread.max(0) as u32,
                is_pinned: pinned != 0,
                is_muted,
                last_read_in_ts,
                peer_read_ts,
                muted_until_ts,
                is_archived: archived != 0,
                is_hidden: hidden != 0,
                is_low_priority: low_priority != 0,
                ttl_ms: ttl_ms.max(0),
                birthday_sdob,
            });
        }
        Ok((out, has_more))
    }

    pub(super) fn list_threads_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        folder: FolderFilter,
    ) -> Result<Vec<ThreadDto>> {
        Ok(Self::list_threads_window_with_conn(conn, cipher, folder, None, 0)?.0)
    }

    pub fn list_threads_window(
        &self,
        folder: FolderFilter,
        limit: usize,
        offset: usize,
    ) -> Result<(Vec<ThreadDto>, bool)> {
        Self::list_threads_window_with_conn(&self.conn, &self.cipher, folder, Some(limit), offset)
    }

    pub fn list_threads(&self, folder: FolderFilter) -> Result<Vec<ThreadDto>> {
        Self::list_threads_with_conn(&self.conn, &self.cipher, folder)
    }

    pub(super) fn get_thread_cleared_before_ts_in_tx(tx: &Transaction<'_>, thread_id: &str) -> i64 {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return 0;
        }
        tx.query_row(
            "SELECT cleared_before_ts FROM thread_clear_watermarks WHERE thread_id = ?1 LIMIT 1",
            params![tid],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(0)
    }

    fn get_thread_cleared_before_ts_with_conn(conn: &Connection, thread_id: &str) -> i64 {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return 0;
        }
        conn.query_row(
            "SELECT cleared_before_ts FROM thread_clear_watermarks WHERE thread_id = ?1 LIMIT 1",
            params![tid],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .ok()
        .flatten()
        .unwrap_or(0)
    }

    pub fn get_thread_cleared_before_ts(&self, thread_id: &str) -> i64 {
        Self::get_thread_cleared_before_ts_with_conn(&self.conn, thread_id)
    }

    pub(super) fn is_ts_cleared_with_conn(conn: &Connection, thread_id: &str, ts: i64) -> bool {
        let cleared_before_ts = Self::get_thread_cleared_before_ts_with_conn(conn, thread_id);
        cleared_before_ts > 0 && normalize_ts_ms(ts) <= cleared_before_ts
    }

    pub fn is_ts_cleared(&self, thread_id: &str, ts: i64) -> bool {
        Self::is_ts_cleared_with_conn(&self.conn, thread_id, ts)
    }

    pub fn delete_thread(&mut self, thread_id: &str) -> Result<Vec<String>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(Vec::new());
        }

        let tx = self.conn.transaction()?;

        let max_msg_ts: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![tid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let thread_last_ts: i64 = tx
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);

        tx.execute(
            "DELETE FROM message_translations
             WHERE msg_id IN (SELECT msg_id FROM messages WHERE thread_id = ?1)
               AND msg_id NOT IN (SELECT msg_id FROM messages WHERE thread_id != ?1)",
            params![tid],
        )?;

        let shas: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT DISTINCT sha256
                 FROM message_media
                 WHERE thread_id = ?1 AND sha256 IS NOT NULL AND sha256 != ''",
            )?;
            let out = stmt
                .query_map(params![tid], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };

        tx.execute("DELETE FROM message_media WHERE thread_id = ?1", params![tid])?;

        let orphaned_paths =
            Self::cleanup_orphaned_media_for_shas_in_tx(&tx, shas, Some("thread_deleted"))?;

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
                    if dto.thread_ids.len() != prev_inc || dto.excluded_thread_ids.len() != prev_exc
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

        let sched_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT id FROM scheduled_messages
                 WHERE thread_id = ?1 AND status IN ('pending', 'missed')",
            )?;
            let out = stmt
                .query_map(params![tid], |r| r.get::<_, String>(0))?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };
        if !sched_ids.is_empty() {
            let now_ms = Utc::now().timestamp_millis();
            for sid in sched_ids {
                let aad = sched_aad(&sid);
                let enc_err = self.cipher.encrypt_str(&aad, "Hội thoại đã bị xóa")?;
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

        fts_delete_thread_in_tx(&tx, tid)?;
        let clean_gid = crate::chat::parser::clean_group_id(tid).trim();
        if !clean_gid.is_empty() && clean_gid != tid {
            tx.execute(
                "DELETE FROM group_member_index WHERE group_id = ?1 OR group_id = ?2",
                params![tid, clean_gid],
            )?;
        } else {
            tx.execute("DELETE FROM group_member_index WHERE group_id = ?1", params![tid])?;
        }
        let del_msgs = tx.execute("DELETE FROM messages WHERE thread_id = ?1", params![tid])?;
        let del_threads = tx.execute("DELETE FROM threads WHERE id = ?1", params![tid])?;
        if del_msgs > 0 || del_threads > 0 {
            let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
            let server_anchor_ts = max_msg_ts.max(thread_last_ts);
            let deleted_ts = if server_anchor_ts > 0 {
                server_anchor_ts
            } else {
                mut_ts
            };
            tx.execute(
                "INSERT INTO gdrive_deleted_threads (thread_id, deleted_ts, local_mutation_ts)
                 VALUES (?1, ?2, ?3)
                 ON CONFLICT(thread_id) DO UPDATE SET
                     deleted_ts = MAX(gdrive_deleted_threads.deleted_ts, excluded.deleted_ts),
                     local_mutation_ts = MAX(gdrive_deleted_threads.local_mutation_ts, excluded.local_mutation_ts)",
                params![tid, deleted_ts, mut_ts],
            )?;
        }
        tx.commit()?;

        Ok(orphaned_paths)
    }

    pub fn clear_and_delete_thread(
        &mut self,
        thread_id: &str,
        cleared_before_ts: i64,
    ) -> Result<Vec<String>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(Vec::new());
        }
        let max_msg_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![tid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let thread_last_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let watermark = normalize_ts_ms(cleared_before_ts)
            .max(max_msg_ts)
            .max(thread_last_ts);
        if watermark > 0 {
            self.conn.execute(
                "INSERT INTO thread_clear_watermarks (thread_id, cleared_before_ts)
                 VALUES (?1, ?2)
                 ON CONFLICT(thread_id) DO UPDATE SET
                     cleared_before_ts = MAX(thread_clear_watermarks.cleared_before_ts, excluded.cleared_before_ts)",
                params![tid, watermark],
            )?;
        }
        self.delete_thread(tid)
    }

    pub fn update_thread_preview(
        &self,
        thread_id: &str,
        preview: &str,
        ts: i64,
        inc_unread: bool,
    ) -> Result<()> {
        self.update_thread_preview_with_unread(thread_id, preview, ts, inc_unread, false)
    }

    pub fn update_thread_preview_with_unread(
        &self,
        thread_id: &str,
        preview: &str,
        ts: i64,
        inc_unread: bool,
        clear_unread: bool,
    ) -> Result<()> {
        let _ = self.update_thread_preview_returning_created(
            thread_id,
            preview,
            ts,
            inc_unread,
            clear_unread,
        )?;
        Ok(())
    }

    pub fn get_thread_by_id(&self, thread_id: &str) -> Result<Option<ThreadDto>> {
        self.get_thread_row(thread_id)
    }

    pub(super) fn get_thread_row(&self, thread_id: &str) -> Result<Option<ThreadDto>> {
        struct RawThreadRow {
            id: String,
            enc_title: String,
            enc_original_name: String,
            enc_alias: String,
            enc_avatar: String,
            kind_str: String,
            enc_preview: String,
            last_ts: i64,
            unread: i64,
            pinned: i64,
            muted: i64,
            last_read_in_ts: i64,
            peer_read_ts: i64,
            raw_muted_until_ts: i64,
            archived: i64,
            hidden: i64,
            low_priority: i64,
            ttl_ms: i64,
            birthday_sdob: String,
        }
        let row: Option<RawThreadRow> = self
            .conn
            .query_row(
                "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts, unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts, muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms, birthday_sdob
                 FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |row| {
                    Ok(RawThreadRow {
                        id: row.get(0)?,
                        enc_title: row.get(1)?,
                        enc_original_name: row.get(2)?,
                        enc_alias: row.get(3)?,
                        enc_avatar: row.get(4)?,
                        kind_str: row.get(5)?,
                        enc_preview: row.get(6)?,
                        last_ts: row.get(7)?,
                        unread: row.get(8)?,
                        pinned: row.get(9)?,
                        muted: row.get(10)?,
                        last_read_in_ts: row.get(11)?,
                        peer_read_ts: row.get(12)?,
                        raw_muted_until_ts: row.get(13)?,
                        archived: row.get(14)?,
                        hidden: row.get(15)?,
                        low_priority: row.get(16)?,
                        ttl_ms: row.get::<_, i64>(17).unwrap_or(0),
                        birthday_sdob: row.get::<_, String>(18).unwrap_or_default(),
                    })
                },
            )
            .optional()?;
        let Some(RawThreadRow {
            id,
            enc_title,
            enc_original_name,
            enc_alias,
            enc_avatar,
            kind_str,
            enc_preview,
            last_ts,
            unread,
            pinned,
            muted,
            last_read_in_ts,
            peer_read_ts,
            raw_muted_until_ts,
            archived,
            hidden,
            low_priority,
            ttl_ms,
            birthday_sdob,
        }) = row
        else {
            return Ok(None);
        };
        let aad = thread_aad(&id);
        let title = self.cipher.decrypt_str(&aad, &enc_title)?;
        let original_name = decrypt_thread_opt_field(&self.cipher, &aad, &enc_original_name)?;
        let alias = decrypt_thread_opt_field(&self.cipher, &aad, &enc_alias)?;
        let avatar = self.cipher.decrypt_str(&aad, &enc_avatar)?;
        let last_preview = self.cipher.decrypt_str(&aad, &enc_preview)?;
        let kind = match kind_str.as_str() {
            "group" => ThreadKind::Group,
            "cloud" => ThreadKind::Cloud,
            _ => ThreadKind::Direct,
        };
        let now_ms = chrono::Utc::now().timestamp_millis();
        let mute_expired = muted != 0 && raw_muted_until_ts > 0 && raw_muted_until_ts <= now_ms;
        let is_muted = muted != 0 && !mute_expired;
        let muted_until_ts = if is_muted { raw_muted_until_ts } else { 0 };
        Ok(Some(ThreadDto {
            id,
            title,
            original_name,
            alias,
            avatar,
            kind,
            last_preview,
            last_ts,
            unread_count: unread.max(0) as u32,
            is_pinned: pinned != 0,
            is_muted,
            last_read_in_ts,
            peer_read_ts,
            muted_until_ts,
            is_archived: archived != 0,
            is_hidden: hidden != 0,
            is_low_priority: low_priority != 0,
            ttl_ms: ttl_ms.max(0),
            birthday_sdob,
        }))
    }

    pub fn get_thread_ttl(&self, thread_id: &str) -> Result<i64> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(0);
        }
        let ttl: Option<i64> = self
            .conn
            .query_row(
                "SELECT ttl_ms FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| r.get(0),
            )
            .optional()?;
        Ok(ttl.unwrap_or(0).max(0))
    }

    pub fn set_thread_ttl(&self, thread_id: &str, ttl_ms: i64) -> Result<Option<ThreadDto>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(None);
        }
        let safe_ttl = ttl_ms.max(0);
        self.conn.execute(
            "UPDATE threads SET ttl_ms = ?2 WHERE id = ?1",
            params![tid, safe_ttl],
        )?;
        self.get_thread_row(tid)
    }

    pub fn list_thread_ttls(&self) -> Result<std::collections::HashMap<String, i64>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, ttl_ms FROM threads WHERE ttl_ms > 0")?;
        let mut rows = stmt.query([])?;
        let mut map = std::collections::HashMap::new();
        while let Some(r) = rows.next()? {
            let id: String = r.get(0)?;
            let ttl: i64 = r.get(1)?;
            if ttl > 0 {
                map.insert(id, ttl);
            }
        }
        Ok(map)
    }

    pub fn sync_threads_ttl_map(
        &mut self,
        authoritative_map: &std::collections::HashMap<String, i64>,
    ) -> Result<Vec<(String, i64)>> {
        let tx = self.conn.transaction()?;
        let existing: Vec<(String, String, i64)> = {
            let mut stmt = tx.prepare("SELECT id, kind, ttl_ms FROM main.threads")?;
            let out = stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2).unwrap_or(0),
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            out
        };
        let mut changed = Vec::new();
        {
            let mut upd = tx.prepare("UPDATE main.threads SET ttl_ms = ?2 WHERE id = ?1")?;
            for (id, kind, cur_ttl) in existing {
                let mut resolved = authoritative_map.get(&id).copied();
                if resolved.is_none() && kind == "group" {
                    let bare = id.strip_prefix('g').unwrap_or(&id);
                    resolved = authoritative_map
                        .get(bare)
                        .copied()
                        .or_else(|| authoritative_map.get(&format!("g{bare}")).copied());
                }
                let next_ttl = resolved.unwrap_or(0).max(0);
                if next_ttl != cur_ttl.max(0) {
                    upd.execute(params![id, next_ttl])?;
                    changed.push((id, next_ttl));
                }
            }
        }
        tx.commit()?;
        Ok(changed)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_thread_preview_with_fallback_kind_and_meta(
        &self,
        thread_id: &str,
        preview: &str,
        ts: i64,
        inc_unread: bool,
        clear_unread: bool,
        fallback_kind: Option<ThreadKind>,
        fallback_title: Option<&str>,
        fallback_avatar: Option<&str>,
    ) -> Result<bool> {
        let ts = normalize_ts_ms(ts);
        if self.is_ts_cleared(thread_id, ts) {
            return Ok(false);
        }
        let aad = thread_aad(thread_id);
        let enc_preview = self.cipher.encrypt_str(&aad, preview)?;
        let clean_fallback_title = fallback_title
            .map(str::trim)
            .filter(|t| !t.is_empty() && !is_raw_numeric_uid_like(t));
        let clean_fallback_avatar = fallback_avatar.map(str::trim).filter(|a| !a.is_empty());

        let updated = self.conn.execute(
            "UPDATE threads
             SET last_preview = CASE
                     WHEN ?3 >= last_ts THEN ?2
                     ELSE last_preview
                 END,
                 last_ts = MAX(last_ts, ?3),
                 last_read_in_ts = CASE
                     WHEN ?5 = 1 THEN MAX(last_read_in_ts, ?3)
                     ELSE last_read_in_ts
                 END,
                 unread_count = CASE
                     WHEN ?5 = 1 AND ?3 >= last_ts THEN 0
                     ELSE unread_count + ?4
                 END
             WHERE id = ?1",
            params![
                thread_id,
                enc_preview,
                ts,
                if inc_unread && !clear_unread { 1 } else { 0 },
                clear_unread as i64
            ],
        )?;
        if updated == 0 {
            self.upsert_thread(&ThreadDto {
                id: thread_id.to_string(),
                title: clean_fallback_title.unwrap_or(thread_id).to_string(),
                original_name: clean_fallback_title.unwrap_or("").to_string(),
                alias: String::new(),
                avatar: clean_fallback_avatar.unwrap_or("").to_string(),
                kind: fallback_kind.unwrap_or(ThreadKind::Direct),
                last_preview: preview.to_string(),
                last_ts: ts,
                unread_count: if inc_unread && !clear_unread { 1 } else { 0 },
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: if clear_unread { ts } else { 0 },
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
                is_hidden: false,
                is_low_priority: false,
                ttl_ms: 0,
                birthday_sdob: String::new(),
            })?;
            return Ok(true);
        }

        if fallback_kind.is_some()
            || clean_fallback_title.is_some()
            || clean_fallback_avatar.is_some()
        {
            let existing: Option<(String, String, String, String, String)> = self
                .conn
                .query_row(
                    "SELECT kind, title, original_name, alias, avatar FROM threads WHERE id = ?1 LIMIT 1",
                    params![thread_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            if let Some((curr_kind, enc_title, enc_orig, enc_alias, enc_avatar)) = existing {
                if fallback_kind == Some(ThreadKind::Group) && curr_kind != "group" {
                    Self::upsert_group_thread_profile_meta_on_conn(
                        &self.conn, &self.cipher, thread_id,
                        clean_fallback_title.unwrap_or_default(),
                        clean_fallback_avatar.unwrap_or_default(),
                    )?;
                    return Ok(false); // existing row, not a newly created thread
                }
                let next_kind = if fallback_kind == Some(ThreadKind::Cloud) {
                    "cloud"
                } else {
                    curr_kind.as_str()
                };
                let kind_changed = next_kind != curr_kind;
                let curr_title = self.cipher.decrypt_str(&aad, &enc_title)?;
                let curr_orig = decrypt_thread_opt_field(&self.cipher, &aad, &enc_orig)?;
                let curr_alias = decrypt_thread_opt_field(&self.cipher, &aad, &enc_alias)?;
                let curr_avatar = self.cipher.decrypt_str(&aad, &enc_avatar)?;
                let has_alias = !curr_alias.trim().is_empty();
                let title_is_placeholder = if next_kind == "group" {
                    is_placeholder_group_title(&curr_title, thread_id)
                } else {
                    is_placeholder_thread_title(&curr_title, thread_id)
                };
                let orig_is_placeholder = if next_kind == "group" {
                    is_placeholder_group_title(&curr_orig, thread_id)
                } else {
                    is_placeholder_thread_title(&curr_orig, thread_id)
                };
                let upgrade_title = clean_fallback_title.filter(|t| {
                    !(next_kind == "group" && is_placeholder_group_title(t, thread_id))
                        && title_is_placeholder && !has_alias
                });
                let upgrade_orig = clean_fallback_title.filter(|t| {
                    !(next_kind == "group" && is_placeholder_group_title(t, thread_id))
                        && orig_is_placeholder
                });
                let upgrade_avatar = clean_fallback_avatar
                    .filter(|_| curr_avatar.trim().is_empty());
                if kind_changed
                    || upgrade_title.is_some()
                    || upgrade_orig.is_some()
                    || upgrade_avatar.is_some()
                {
                    let next_enc_title = match upgrade_title {
                        Some(t) => self.cipher.encrypt_str(&aad, t)?,
                        None => enc_title,
                    };
                    let next_enc_orig = match upgrade_orig {
                        Some(o) => self.cipher.encrypt_str(&aad, o)?,
                        None => enc_orig,
                    };
                    let next_enc_avatar = match upgrade_avatar {
                        Some(a) => self.cipher.encrypt_str(&aad, a)?,
                        None => enc_avatar,
                    };
                    self.conn.execute(
                        "UPDATE threads SET kind = ?2, title = ?3, original_name = ?4, avatar = ?5, title_norm = '' WHERE id = ?1",
                        params![thread_id, next_kind, next_enc_title, next_enc_orig, next_enc_avatar],
                    )?;
                }
            }
        }
        Ok(false)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn update_thread_preview_with_fallback_meta(
        &self,
        thread_id: &str,
        preview: &str,
        ts: i64,
        inc_unread: bool,
        clear_unread: bool,
        fallback_title: Option<&str>,
        fallback_avatar: Option<&str>,
    ) -> Result<bool> {
        self.update_thread_preview_with_fallback_kind_and_meta(
            thread_id,
            preview,
            ts,
            inc_unread,
            clear_unread,
            None,
            fallback_title,
            fallback_avatar,
        )
    }

    pub fn update_thread_preview_returning_created(
        &self,
        thread_id: &str,
        preview: &str,
        ts: i64,
        inc_unread: bool,
        clear_unread: bool,
    ) -> Result<bool> {
        self.update_thread_preview_with_fallback_meta(
            thread_id,
            preview,
            ts,
            inc_unread,
            clear_unread,
            None,
            None,
        )
    }

    fn upsert_thread_profile_meta_on_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        title: &str,
        avatar: &str,
    ) -> Result<bool> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(false);
        }
        let existing: Option<(String, String, String, String)> = conn
            .prepare_cached("SELECT title, original_name, alias, avatar FROM threads WHERE id = ?1 LIMIT 1")?
            .query_row(params![tid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .optional()?;
        let Some((enc_title, enc_orig, enc_alias, enc_avatar)) = existing else {
            return Ok(false);
        };

        let aad = thread_aad(tid);
        let curr_title = cipher.decrypt_str(&aad, &enc_title)?;
        let curr_orig = decrypt_thread_opt_field(cipher, &aad, &enc_orig)?;
        let curr_alias = decrypt_thread_opt_field(cipher, &aad, &enc_alias)?;
        let curr_avatar = cipher.decrypt_str(&aad, &enc_avatar)?;

        let clean_title = title.trim();
        let clean_avatar = avatar.trim();
        let incoming_title_is_real =
            !clean_title.is_empty() && !is_raw_numeric_uid_like(clean_title);
        let curr_title_is_placeholder = is_placeholder_thread_title(&curr_title, tid);
        let curr_orig_is_placeholder = is_placeholder_thread_title(&curr_orig, tid);

        let next_orig = if incoming_title_is_real
            || (!clean_title.is_empty() && curr_orig_is_placeholder)
        {
            clean_title
        } else {
            curr_orig.as_str()
        };
        let has_alias = !curr_alias.trim().is_empty();
        let next_title = if has_alias {
            curr_title.as_str()
        } else if incoming_title_is_real
            || (!clean_title.is_empty() && curr_title_is_placeholder)
        {
            clean_title
        } else {
            curr_title.as_str()
        };
        let next_avatar = if !clean_avatar.is_empty() {
            clean_avatar
        } else {
            curr_avatar.as_str()
        };

        if next_title == curr_title && next_orig == curr_orig && next_avatar == curr_avatar {
            return Ok(false);
        }

        let next_enc_title = if next_title != curr_title {
            cipher.encrypt_str(&aad, next_title)?
        } else {
            enc_title
        };
        let next_enc_orig = if next_orig != curr_orig {
            cipher.encrypt_str(&aad, next_orig)?
        } else {
            enc_orig
        };
        let next_enc_avatar = if next_avatar != curr_avatar {
            cipher.encrypt_str(&aad, next_avatar)?
        } else {
            enc_avatar
        };
        let affected = conn
            .prepare_cached(
                "UPDATE threads SET title = ?2, original_name = ?3, avatar = ?4, title_norm = '' WHERE id = ?1",
            )?
            .execute(params![tid, next_enc_title, next_enc_orig, next_enc_avatar])?;
        Ok(affected > 0)
    }

    pub fn upsert_thread_profile_meta(
        &self,
        thread_id: &str,
        title: &str,
        avatar: &str,
    ) -> Result<bool> {
        Self::upsert_thread_profile_meta_on_conn(&self.conn, &self.cipher, thread_id, title, avatar)
    }

    fn upsert_group_thread_profile_meta_on_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        title: &str,
        avatar: &str,
    ) -> Result<bool> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(false);
        }
        let existing: Option<(String, String)> = conn
            .prepare_cached("SELECT kind, alias FROM threads WHERE id = ?1 LIMIT 1")?
            .query_row(params![tid], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let Some((kind, enc_alias)) = existing else {
            return Ok(false);
        };
        let name = if is_placeholder_group_title(title, tid) { "" } else { title.trim() };
        if kind == "group" {
            return Self::upsert_thread_profile_meta_on_conn(conn, cipher, tid, name, avatar);
        }
        // The previous row represented a person. Never promote their identity to a
        // group profile. Leave the group unresolved until authoritative data arrives.
        let aad = thread_aad(tid);
        let alias = decrypt_thread_opt_field(cipher, &aad, &enc_alias)?;
        let display = if !alias.trim().is_empty() {
            alias.trim()
        } else if !name.is_empty() {
            name
        } else {
            tid
        };
        let changed = conn.prepare_cached(
            "UPDATE threads SET kind = 'group', title = ?2, original_name = ?3,
             avatar = ?4, title_norm = '' WHERE id = ?1",
        )?.execute(params![
            tid,
            cipher.encrypt_str(&aad, display)?,
            cipher.encrypt_str(&aad, name)?,
            cipher.encrypt_str(&aad, avatar.trim())?,
        ])?;
        Ok(changed > 0)
    }

    pub fn upsert_group_thread_profile_meta(
        &self,
        thread_id: &str,
        title: &str,
        avatar: &str,
    ) -> Result<bool> {
        Self::upsert_group_thread_profile_meta_on_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            title,
            avatar,
        )
    }

    pub fn upsert_group_thread_profiles_batch(
        &mut self,
        items: &[(String, String, String)],
    ) -> Result<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.transaction()?;
        let mut modified = 0usize;
        for (tid, title, avatar) in items {
            if Self::upsert_group_thread_profile_meta_on_conn(
                &tx,
                &self.cipher,
                tid,
                title,
                avatar,
            )? {
                modified += 1;
            }
        }
        tx.commit()?;
        Ok(modified)
    }

    pub fn set_group_thread_title(&self, group_id: &str, new_title: &str) -> Result<bool> {
        let clean_title = new_title.trim();
        let raw_gid = group_id.trim();
        if raw_gid.is_empty() || clean_title.is_empty() {
            return Ok(false);
        }
        let bare = raw_gid
            .strip_prefix("group_")
            .or_else(|| raw_gid.strip_prefix('g'))
            .unwrap_or(raw_gid);
        let candidates = [bare.to_string(), format!("g{bare}"), raw_gid.to_string()];
        let mut updated = false;
        let mut seen = std::collections::HashSet::new();
        for tid in candidates {
            if tid.is_empty() || !seen.insert(tid.clone()) {
                continue;
            }
            let exists: bool = self
                .conn
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM threads WHERE id = ?1)",
                    params![&tid],
                    |r| r.get(0),
                )
                .unwrap_or(false);
            if !exists {
                continue;
            }
            let aad = thread_aad(&tid);
            let enc_title = self.cipher.encrypt_str(&aad, clean_title)?;
            let rows = self.conn.execute(
                "UPDATE threads SET title = ?2, title_norm = '', original_name = ?2 WHERE id = ?1",
                params![&tid, enc_title],
            )?;
            if rows > 0 {
                updated = true;
            }
        }
        Ok(updated)
    }

    pub fn upsert_thread_profiles_batch(
        &mut self,
        items: &[(String, String, String)],
    ) -> Result<usize> {
        if items.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.transaction()?;
        let mut modified = 0usize;
        for (tid, title, avatar) in items {
            if Self::upsert_thread_profile_meta_on_conn(&tx, &self.cipher, tid, title, avatar)? {
                modified += 1;
            }
        }
        tx.commit()?;
        Ok(modified)
    }

    pub fn ensure_direct_thread(
        &self,
        thread_id: &str,
        title: &str,
        avatar: &str,
    ) -> Result<ThreadDto> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            bail!("Mã hội thoại không hợp lệ");
        }
        if self.get_thread_row(tid)?.is_some() {
            let _ = self.upsert_thread_profile_meta(tid, title, avatar)?;
            return self
                .get_thread_row(tid)?
                .ok_or_else(|| anyhow!("Không tìm thấy hội thoại sau khi cập nhật"));
        }
        let clean_title = title.trim();
        let effective_title = if clean_title.is_empty() {
            tid.to_string()
        } else {
            clean_title.to_string()
        };
        let original_name = if is_placeholder_thread_title(&effective_title, tid) {
            String::new()
        } else {
            effective_title.clone()
        };
        let dto = ThreadDto {
            id: tid.to_string(),
            title: effective_title,
            original_name,
            alias: String::new(),
            avatar: avatar.trim().to_string(),
            kind: ThreadKind::Direct,
            last_preview: String::new(),
            last_ts: 0,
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
        };
        self.upsert_thread_inner(&dto, false, false, false, true)?;
        Ok(dto)
    }

    pub fn list_unresolved_direct_thread_ids(&self, limit: usize) -> Result<Vec<String>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT id, title, avatar
             FROM threads
             WHERE kind = 'direct'
               AND LOWER(id) NOT LIKE 'cloud\\_%' ESCAPE '\\'
               AND LOWER(id) NOT LIKE 'g%'
             ORDER BY last_ts DESC, id ASC",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let trimmed_id = id.trim();
            if trimmed_id.is_empty() {
                continue;
            }
            let lower_id = trimmed_id.to_ascii_lowercase();
            if lower_id.starts_with("cloud_") || lower_id.starts_with('g') {
                continue;
            }
            let enc_title: String = row.get(1)?;
            let enc_avatar: String = row.get(2)?;
            let aad = thread_aad(&id);
            let title = self.cipher.decrypt_str(&aad, &enc_title).unwrap_or_default();
            let avatar = self
                .cipher
                .decrypt_str(&aad, &enc_avatar)
                .unwrap_or_default();
            if is_placeholder_thread_title(&title, &id) || avatar.trim().is_empty() {
                out.push(id);
                if out.len() >= limit {
                    break;
                }
            }
        }
        Ok(out)
    }

    pub fn list_unresolved_group_thread_ids(&self, limit: usize) -> Result<Vec<String>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare(
            "SELECT id, title
             FROM threads
             WHERE kind = 'group'
             ORDER BY last_ts DESC, id ASC",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let trimmed_id = id.trim();
            if trimmed_id.is_empty() {
                continue;
            }
            let enc_title: String = row.get(1)?;
            let aad = thread_aad(&id);
            let title = self.cipher.decrypt_str(&aad, &enc_title).unwrap_or_default();
            if is_placeholder_group_title(&title, &id) {
                out.push(id);
                if out.len() >= limit {
                    break;
                }
            }
        }
        Ok(out)
    }

    pub fn mark_thread_read(&self, thread_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE threads
             SET unread_count = 0,
                 last_read_in_ts = MAX(
                     last_read_in_ts,
                     last_ts,
                     COALESCE((SELECT MAX(ts) FROM messages WHERE thread_id = ?1 AND is_outgoing = 0), 0)
                 )
             WHERE id = ?1",
            params![thread_id],
        )?;
        Ok(())
    }

    pub fn advance_last_read_in_ts(&self, thread_id: &str, ts: i64) -> Result<()> {
        let ts = normalize_ts_ms(ts);
        if ts <= 0 {
            return Ok(());
        }
        self.conn.execute(
            "UPDATE threads SET last_read_in_ts = MAX(last_read_in_ts, ?2) WHERE id = ?1",
            params![thread_id, ts],
        )?;
        Ok(())
    }

    pub fn set_thread_unread(&self, thread_id: &str, unread: u32) -> Result<()> {
        if unread == 0 {
            return self.mark_thread_read(thread_id);
        }
        self.conn.execute(
            "UPDATE threads
             SET unread_count = ?2,
                 last_read_in_ts = CASE
                     WHEN (SELECT MAX(ts) FROM messages WHERE thread_id = ?1 AND is_outgoing = 0) IS NOT NULL
                          AND last_read_in_ts >= (SELECT MAX(ts) FROM messages WHERE thread_id = ?1 AND is_outgoing = 0)
                     THEN (SELECT MAX(ts) FROM messages WHERE thread_id = ?1 AND is_outgoing = 0) - 1
                     ELSE last_read_in_ts
                 END
             WHERE id = ?1",
            params![thread_id, unread],
        )?;
        Ok(())
    }

    pub fn update_peer_read_ts(&self, thread_id: &str, seen_ts: i64) -> Result<i64> {
        let ts = normalize_ts_ms(seen_ts);
        self.conn.execute(
            "UPDATE threads SET peer_read_ts = MAX(peer_read_ts, ?2) WHERE id = ?1",
            params![thread_id, ts],
        )?;
        let saved: Option<i64> = self
            .conn
            .query_row(
                "SELECT peer_read_ts FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?;
        Ok(saved.unwrap_or(ts))
    }

    pub fn set_thread_pinned(&self, thread_id: &str, pinned: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE threads SET is_pinned = ?2 WHERE id = ?1",
            params![thread_id, pinned as i64],
        )?;
        Ok(())
    }

    pub fn set_thread_muted_until(
        &self,
        thread_id: &str,
        muted: bool,
        muted_until_ts: i64,
    ) -> Result<()> {
        let until = if muted { muted_until_ts.max(0) } else { 0 };
        self.conn.execute(
            "UPDATE threads SET is_muted = ?2, muted_until_ts = ?3 WHERE id = ?1",
            params![thread_id, muted as i64, until],
        )?;
        Ok(())
    }

    pub fn set_thread_muted(&self, thread_id: &str, muted: bool) -> Result<()> {
        self.set_thread_muted_until(thread_id, muted, 0)
    }

    pub fn set_thread_archived(&self, thread_id: &str, archived: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE threads SET is_archived = ?2, is_low_priority = 0 WHERE id = ?1",
            params![thread_id, archived as i64],
        )?;
        Ok(())
    }

    pub fn set_threads_archived_batch(
        &mut self,
        thread_ids: &[String],
        archived: bool,
    ) -> Result<Vec<(String, ThreadKind, bool, bool)>> {
        let mut seen = std::collections::HashSet::new();
        let mut updated = Vec::new();
        let tx = self.conn.transaction()?;
        {
            let mut sel = tx.prepare(
                "SELECT kind, is_archived, is_low_priority, is_hidden FROM threads WHERE id = ?1",
            )?;
            let mut upd = tx.prepare(
                "UPDATE threads SET is_archived = ?2, is_low_priority = 0 WHERE id = ?1",
            )?;
            for raw_id in thread_ids {
                let tid = raw_id.trim();
                if tid.is_empty() || !seen.insert(tid.to_string()) {
                    continue;
                }
                let row = sel
                    .query_row(params![tid], |r| {
                        let kind_s: String = r.get(0)?;
                        let prev_archived: i64 = r.get(1)?;
                        let prev_low_priority: i64 = r.get(2)?;
                        let is_hidden: i64 = r.get(3)?;
                        Ok((kind_s, prev_archived != 0, prev_low_priority != 0, is_hidden != 0))
                    })
                    .optional()?;
                let Some((kind_s, prev_archived, prev_low_priority, is_hidden)) = row else {
                    continue;
                };
                let kind = match kind_s.as_str() {
                    "group" => ThreadKind::Group,
                    "cloud" => ThreadKind::Cloud,
                    _ => ThreadKind::Direct,
                };
                if archived && (kind == ThreadKind::Cloud || is_hidden) {
                    continue;
                }
                upd.execute(params![tid, archived as i64])?;
                updated.push((tid.to_string(), kind, prev_archived, prev_low_priority));
            }
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn restore_threads_archive_state_batch(
        &mut self,
        entries: &[(String, ThreadKind, bool, bool)],
    ) -> Result<()> {
        if entries.is_empty() {
            return Ok(());
        }
        let tx = self.conn.transaction()?;
        {
            let mut upd = tx.prepare(
                "UPDATE threads SET is_archived = ?2, is_low_priority = ?3 WHERE id = ?1",
            )?;
            for (tid, _, prev_archived, prev_low_priority) in entries {
                let eff_low = *prev_low_priority && !*prev_archived;
                upd.execute(params![tid, *prev_archived as i64, eff_low as i64])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn update_remote_archived_version_monotonic(&self, version: i64) -> Result<i64> {
        let cur = self
            .get_meta_string("remote_archived_version")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        if version > cur {
            self.set_meta_string("remote_archived_version", &version.to_string())?;
            Ok(version)
        } else {
            Ok(cur)
        }
    }

    pub fn set_thread_hidden(&self, thread_id: &str, hidden: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE threads SET is_hidden = ?2 WHERE id = ?1",
            params![thread_id, hidden as i64],
        )?;
        Ok(())
    }

    pub fn unhide_all_threads(&self) -> Result<Vec<String>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id FROM threads WHERE is_hidden != 0")?;
        let ids: Vec<String> = stmt
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        if !ids.is_empty() {
            self.conn
                .execute("UPDATE threads SET is_hidden = 0 WHERE is_hidden != 0", [])?;
        }
        Ok(ids)
    }

    pub fn set_thread_low_priority(&self, thread_id: &str, low_priority: bool) -> Result<()> {
        if low_priority {
            self.conn.execute(
                "UPDATE threads SET is_low_priority = 1, is_archived = 0 WHERE id = ?1",
                params![thread_id],
            )?;
        } else {
            self.conn.execute(
                "UPDATE threads SET is_low_priority = 0 WHERE id = ?1",
                params![thread_id],
            )?;
        }
        Ok(())
    }

    pub fn set_thread_title(&self, thread_id: &str, new_title: &str) -> Result<()> {
        let tid = thread_id.trim();
        let clean = new_title.trim();
        if tid.is_empty() || clean.is_empty() {
            return Ok(());
        }
        let aad = thread_aad(tid);
        let enc_title = self.cipher.encrypt_str(&aad, clean)?;
        self.conn.execute(
            "UPDATE threads SET title = ?2, title_norm = '' WHERE id = ?1",
            params![tid, enc_title],
        )?;
        Ok(())
    }

    pub fn set_thread_alias(&self, thread_id: &str, alias: &str) -> Result<Option<ThreadDto>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(None);
        }
        let existing: Option<(String, String, String)> = self
            .conn
            .query_row(
                "SELECT title, original_name, alias FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((enc_title, enc_orig, enc_alias)) = existing else {
            return Ok(None);
        };
        let aad = thread_aad(tid);
        let curr_title = self.cipher.decrypt_str(&aad, &enc_title)?;
        let curr_orig = decrypt_thread_opt_field(&self.cipher, &aad, &enc_orig)?;
        let curr_alias = decrypt_thread_opt_field(&self.cipher, &aad, &enc_alias)?;

        let preserved_orig = if !curr_orig.trim().is_empty()
            && !is_placeholder_thread_title(&curr_orig, tid)
        {
            curr_orig
        } else if curr_alias.trim().is_empty() && !is_placeholder_thread_title(&curr_title, tid) {
            curr_title
        } else {
            String::new()
        };

        let clean_alias = alias.trim();
        let next_title = if !clean_alias.is_empty() {
            clean_alias
        } else if !preserved_orig.trim().is_empty() {
            preserved_orig.as_str()
        } else {
            tid
        };

        let enc_next_title = self.cipher.encrypt_str(&aad, next_title)?;
        let enc_next_orig = self.cipher.encrypt_str(&aad, &preserved_orig)?;
        let enc_next_alias = self.cipher.encrypt_str(&aad, clean_alias)?;
        self.conn.execute(
            "UPDATE threads
             SET title = ?2, original_name = ?3, alias = ?4, title_norm = ''
             WHERE id = ?1",
            params![tid, enc_next_title, enc_next_orig, enc_next_alias],
        )?;
        self.get_thread_row(tid)
    }

    pub fn replace_group_member_index(
        &self,
        group_id: &str,
        member_uids: &[String],
    ) -> Result<()> {
        let gid = crate::chat::parser::clean_group_id(group_id).trim();
        if gid.is_empty() || gid == "0" {
            return Ok(());
        }
        let mut clean_members: Vec<String> = Vec::with_capacity(member_uids.len());
        for raw in member_uids {
            let uid = normalize_member_uid(raw);
            if !uid.is_empty() && uid != "0" && !clean_members.iter().any(|x| x == &uid) {
                clean_members.push(uid);
            }
        }
        let now_ms = Utc::now().timestamp_millis();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM main.group_member_index WHERE group_id = ?1",
            params![gid],
        )?;
        if !clean_members.is_empty() {
            let mut ins = tx.prepare_cached(
                "INSERT OR REPLACE INTO main.group_member_index (group_id, member_uid, updated_ts)
                 VALUES (?1, ?2, ?3)",
            )?;
            for uid in &clean_members {
                ins.execute(params![gid, uid, now_ms])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn replace_group_member_index_batch(
        &self,
        groups: &std::collections::HashMap<String, Vec<String>>,
    ) -> Result<()> {
        if groups.is_empty() {
            return Ok(());
        }
        let now_ms = Utc::now().timestamp_millis();
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut del =
                tx.prepare_cached("DELETE FROM main.group_member_index WHERE group_id = ?1")?;
            let mut ins = tx.prepare_cached(
                "INSERT OR REPLACE INTO main.group_member_index (group_id, member_uid, updated_ts)
                 VALUES (?1, ?2, ?3)",
            )?;
            for (raw_gid, member_uids) in groups {
                let gid = crate::chat::parser::clean_group_id(raw_gid).trim();
                if gid.is_empty() || gid == "0" {
                    continue;
                }
                del.execute(params![gid])?;
                let mut seen: std::collections::HashSet<String> =
                    std::collections::HashSet::with_capacity(member_uids.len());
                for raw in member_uids {
                    let uid = normalize_member_uid(raw);
                    if !uid.is_empty() && uid != "0" && seen.insert(uid.clone()) {
                        ins.execute(params![gid, uid, now_ms])?;
                    }
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn find_groups_by_member_uids_with_conn(
        conn: &Connection,
        member_uids: &[String],
    ) -> Result<std::collections::HashMap<String, Vec<String>>> {
        let mut clean_uids: Vec<String> = Vec::with_capacity(member_uids.len());
        for raw in member_uids {
            let uid = normalize_member_uid(raw);
            if !uid.is_empty() && uid != "0" && !clean_uids.iter().any(|x| x == &uid) {
                clean_uids.push(uid);
            }
        }
        let mut out: std::collections::HashMap<String, Vec<String>> =
            std::collections::HashMap::new();
        if clean_uids.is_empty() {
            return Ok(out);
        }
        for chunk in clean_uids.chunks(500) {
            let placeholders = (1..=chunk.len())
                .map(|i| format!("?{i}"))
                .collect::<Vec<_>>()
                .join(", ");
            let sql = format!(
                "SELECT gmi.member_uid, gmi.group_id
                 FROM main.group_member_index gmi
                 LEFT JOIN main.threads t ON t.id = gmi.group_id
                 WHERE gmi.member_uid IN ({placeholders})
                 ORDER BY COALESCE(t.is_pinned, 0) DESC, COALESCE(t.last_ts, 0) DESC, gmi.group_id ASC"
            );
            let mut stmt = conn.prepare(&sql)?;
            let params_iter = rusqlite::params_from_iter(chunk.iter().map(String::as_str));
            let mut rows = stmt.query(params_iter)?;
            while let Some(r) = rows.next()? {
                let uid: String = r.get(0)?;
                let gid: String = r.get(1)?;
                let list = out.entry(uid).or_default();
                if !list.iter().any(|existing| existing == &gid) {
                    list.push(gid);
                }
            }
        }
        Ok(out)
    }

    pub fn find_groups_by_member_uids(
        &self,
        member_uids: &[String],
    ) -> Result<std::collections::HashMap<String, Vec<String>>> {
        Self::find_groups_by_member_uids_with_conn(&self.conn, member_uids)
    }

    pub fn reconcile_muted_threads(
        &mut self,
        muted_map: &std::collections::HashMap<String, i64>,
    ) -> Result<()> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare("SELECT id, is_muted, muted_until_ts FROM threads")?;
            let rows: Vec<(String, i64, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .filter_map(std::result::Result::ok)
                .collect();
            drop(stmt);
            let mut upd = tx.prepare(
                "UPDATE threads SET is_muted = ?2, muted_until_ts = ?3 WHERE id = ?1",
            )?;
            for (tid, cur_muted, cur_until) in rows {
                let raw = tid.strip_prefix('g').unwrap_or(&tid);
                let g_alt = format!("g{raw}");
                let matched_until = muted_map
                    .get(&tid)
                    .or_else(|| muted_map.get(raw))
                    .or_else(|| muted_map.get(&g_alt))
                    .copied();
                if let Some(remote_until) = matched_until {
                    let norm_until = normalize_ts_ms(remote_until);
                    if cur_muted == 0 || cur_until != norm_until {
                        upd.execute(params![tid, 1_i64, norm_until])?;
                    }
                } else if cur_muted != 0 || cur_until != 0 {
                    upd.execute(params![tid, 0_i64, 0_i64])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn reconcile_archived_threads(
        &mut self,
        archived_ids: &std::collections::HashSet<String>,
    ) -> Result<()> {
        let empty = std::collections::HashSet::new();
        self.reconcile_archived_threads_excluding(archived_ids, &empty)
            .map(|_| ())
    }

    pub fn reconcile_archived_threads_excluding(
        &mut self,
        archived_ids: &std::collections::HashSet<String>,
        protected_ids: &std::collections::HashSet<String>,
    ) -> Result<bool> {
        let mut any_changed = false;
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare("SELECT id, is_archived, is_low_priority FROM threads")?;
            let rows: Vec<(String, i64, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                .filter_map(std::result::Result::ok)
                .collect();
            drop(stmt);
            let mut upd = tx.prepare(
                "UPDATE threads SET is_archived = ?2, is_low_priority = ?3 WHERE id = ?1",
            )?;
            for (tid, cur_archived, cur_low) in rows {
                if protected_ids.contains(&tid) {
                    continue;
                }
                let raw = tid.strip_prefix('g').unwrap_or(&tid);
                let g_alt = format!("g{raw}");
                let want = (archived_ids.contains(&tid)
                    || archived_ids.contains(raw)
                    || archived_ids.contains(&g_alt)) as i64;
                let want_low = if want != 0 { 0 } else { cur_low };
                if cur_archived != want || cur_low != want_low {
                    upd.execute(params![tid, want, want_low])?;
                    any_changed = true;
                }
            }
        }
        tx.commit()?;
        Ok(any_changed)
    }

    pub fn reconcile_hidden_threads(
        &mut self,
        hidden_ids: &std::collections::HashSet<String>,
    ) -> Result<()> {
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare("SELECT id, is_hidden FROM threads")?;
            let rows: Vec<(String, i64)> = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                .filter_map(std::result::Result::ok)
                .collect();
            drop(stmt);
            let mut upd = tx.prepare("UPDATE threads SET is_hidden = ?2 WHERE id = ?1")?;
            for (tid, cur_hidden) in rows {
                let raw = tid.strip_prefix('g').unwrap_or(&tid);
                let g_alt = format!("g{raw}");
                let want = (hidden_ids.contains(&tid)
                    || hidden_ids.contains(raw)
                    || hidden_ids.contains(&g_alt)) as i64;
                if cur_hidden != want {
                    upd.execute(params![tid, want])?;
                }
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn sync_remote_hidden_pin_md5_with_clear(
        &self,
        remote_pin_md5: Option<&str>,
        remote_pin_cleared: bool,
    ) -> Result<bool> {
        if remote_pin_cleared {
            let had = self.has_hidden_pin()?;
            if had {
                self.conn.execute(
                    "DELETE FROM store_meta WHERE k = ?1",
                    params![HIDDEN_CHAT_PIN_META_KEY],
                )?;
            }
            return Ok(had);
        }
        let clean = remote_pin_md5
            .map(str::trim)
            .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
            .map(|s| s.to_ascii_lowercase());
        let Some(md5_hex) = clean else {
            return Ok(false);
        };
        let encoded = format!("md5:{md5_hex}");
        let existing = self.load_hidden_pin_record()?;
        let should_write = match existing.as_deref() {
            None => true,
            Some(rec) => rec != encoded,
        };
        if should_write {
            let enc_val = self.cipher.encrypt_str(HIDDEN_CHAT_PIN_AAD, &encoded)?;
            self.conn.execute(
                "INSERT INTO store_meta (k, v) VALUES (?1, ?2)
                 ON CONFLICT(k) DO UPDATE SET v = excluded.v",
                params![HIDDEN_CHAT_PIN_META_KEY, enc_val],
            )?;
        }
        Ok(should_write)
    }

    pub fn sync_remote_hidden_pin_md5(&self, remote_pin_md5: Option<&str>) -> Result<()> {
        let _ = self.sync_remote_hidden_pin_md5_with_clear(remote_pin_md5, false)?;
        Ok(())
    }

    pub(super) fn load_hidden_pin_record_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<Option<String>> {
        let enc: Option<String> = conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = ?1 LIMIT 1",
                params![HIDDEN_CHAT_PIN_META_KEY],
                |r| r.get(0),
            )
            .optional()?;
        let Some(enc_val) = enc else {
            return Ok(None);
        };
        let dec = cipher.decrypt_str(HIDDEN_CHAT_PIN_AAD, &enc_val)?;
        if dec.trim().is_empty() {
            Ok(None)
        } else {
            Ok(Some(dec))
        }
    }

    pub(super) fn has_hidden_pin_with_conn(conn: &Connection, cipher: &DbCipher) -> Result<bool> {
        Ok(Self::load_hidden_pin_record_with_conn(conn, cipher)?.is_some())
    }

    fn load_hidden_pin_record(&self) -> Result<Option<String>> {
        Self::load_hidden_pin_record_with_conn(&self.conn, &self.cipher)
    }

    pub fn has_hidden_pin(&self) -> Result<bool> {
        Ok(self.load_hidden_pin_record()?.is_some())
    }

    pub fn set_hidden_pin(&self, pin: &str) -> Result<()> {
        let encoded = hash_hidden_pin(pin)?;
        let enc_val = self.cipher.encrypt_str(HIDDEN_CHAT_PIN_AAD, &encoded)?;
        self.conn.execute(
            "INSERT INTO store_meta (k, v) VALUES (?1, ?2)
             ON CONFLICT(k) DO UPDATE SET v = excluded.v",
            params![HIDDEN_CHAT_PIN_META_KEY, enc_val],
        )?;
        Ok(())
    }

    pub fn verify_hidden_pin(&self, pin: &str) -> Result<bool> {
        let Some(record) = self.load_hidden_pin_record()? else {
            return Ok(false);
        };
        Ok(verify_hidden_pin_hash(&record, pin))
    }

    pub fn change_hidden_pin(&self, current_pin: &str, new_pin: &str) -> Result<bool> {
        validate_four_digit_pin(new_pin)?;
        if !self.verify_hidden_pin(current_pin)? {
            return Ok(false);
        }
        self.set_hidden_pin(new_pin)?;
        Ok(true)
    }

    pub fn reset_hidden_pin_and_unhide_all(&self) -> Result<Vec<String>> {
        let unhidden = self.unhide_all_threads()?;
        self.conn.execute(
            "DELETE FROM store_meta WHERE k = ?1",
            params![HIDDEN_CHAT_PIN_META_KEY],
        )?;
        Ok(unhidden)
    }

    pub(super) fn resolve_known_profiles_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        let mut stmt = conn.prepare("SELECT id, title, avatar FROM threads WHERE kind = 'direct'")?;
        let mut rows = stmt.query([])?;
        let mut map = std::collections::HashMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let enc_title: String = row.get(1)?;
            let enc_avatar: String = row.get(2)?;
            let aad = thread_aad(&id);
            if let Ok(title) = cipher.decrypt_str(&aad, &enc_title) {
                let avatar = cipher.decrypt_str(&aad, &enc_avatar).unwrap_or_default();
                if (!title.is_empty() && title != id) || !avatar.is_empty() {
                    map.insert(id, (title, avatar));
                }
            }
        }
        Ok(map)
    }

    pub fn resolve_known_profiles(
        &self,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        Self::resolve_known_profiles_with_conn(&self.conn, &self.cipher)
    }

    pub(super) fn resolve_known_group_profiles_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        let mut stmt = conn.prepare("SELECT id, title, avatar FROM threads WHERE kind = 'group'")?;
        let mut rows = stmt.query([])?;
        let mut map = std::collections::HashMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let enc_title: String = row.get(1)?;
            let enc_avatar: String = row.get(2)?;
            let aad = thread_aad(&id);
            if let Ok(title) = cipher.decrypt_str(&aad, &enc_title) {
                let avatar = cipher.decrypt_str(&aad, &enc_avatar).unwrap_or_default();
                let real_title = if is_placeholder_group_title(&title, &id) {
                    String::new()
                } else {
                    title.trim().to_string()
                };
                if !real_title.is_empty() || !avatar.trim().is_empty() {
                    map.insert(id, (real_title, avatar));
                }
            }
        }
        Ok(map)
    }

    pub fn resolve_known_group_profiles(
        &self,
    ) -> Result<std::collections::HashMap<String, (String, String)>> {
        Self::resolve_known_group_profiles_with_conn(&self.conn, &self.cipher)
    }

    pub(super) fn resolve_known_aliases_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<std::collections::HashMap<String, String>> {
        let mut stmt = conn.prepare("SELECT id, alias FROM threads WHERE kind = 'direct'")?;
        let mut rows = stmt.query([])?;
        let mut map = std::collections::HashMap::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let enc_alias: String = row.get(1)?;
            let aad = thread_aad(&id);
            if let Ok(alias) = decrypt_thread_opt_field(cipher, &aad, &enc_alias) {
                let clean = alias.trim();
                if !clean.is_empty() && clean != id {
                    map.insert(id.clone(), clean.to_string());
                    let bare = id.split('_').next().unwrap_or(&id);
                    if !bare.is_empty() && bare != id {
                        map.entry(bare.to_string())
                            .or_insert_with(|| clean.to_string());
                    }
                }
            }
        }
        Ok(map)
    }

    pub fn resolve_known_aliases(&self) -> Result<std::collections::HashMap<String, String>> {
        Self::resolve_known_aliases_with_conn(&self.conn, &self.cipher)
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

    pub(super) fn get_thread_kind_with_conn(conn: &Connection, thread_id: &str) -> Result<Option<ThreadKind>> {
        let mut stmt = conn.prepare_cached("SELECT kind FROM threads WHERE id = ?1 LIMIT 1")?;
        let kind_str: Option<String> = stmt
            .query_map(params![thread_id], |r| r.get(0))?
            .next()
            .transpose()?;
        Ok(kind_str.map(|s| match s.as_str() {
            "group" => ThreadKind::Group,
            "cloud" => ThreadKind::Cloud,
            _ => ThreadKind::Direct,
        }))
    }

    pub fn get_thread_kind(&self, thread_id: &str) -> Result<Option<ThreadKind>> {
        Self::get_thread_kind_with_conn(&self.conn, thread_id)
    }

    pub(super) fn get_thread_title_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
    ) -> Result<Option<String>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(None);
        }
        let enc_title: Option<String> = conn
            .prepare_cached("SELECT title FROM threads WHERE id = ?1 LIMIT 1")?
            .query_row(params![tid], |r| r.get(0))
            .optional()?;
        let Some(enc) = enc_title else {
            return Ok(None);
        };
        let dec = cipher.decrypt_str(&thread_aad(tid), &enc)?;
        let trimmed = dec.trim();
        if trimmed.is_empty() {
            Ok(None)
        } else {
            Ok(Some(trimmed.to_string()))
        }
    }

    pub fn get_thread_last_read_in_ts(&self, thread_id: &str) -> Result<i64> {
        let val: Option<i64> = self
            .conn
            .prepare_cached("SELECT last_read_in_ts FROM threads WHERE id = ?1 LIMIT 1")?
            .query_row(params![thread_id], |r| r.get(0))
            .optional()?;
        Ok(val.unwrap_or(0))
    }

    pub(super) fn list_chat_folders_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
    ) -> Result<Vec<ChatFolderDto>> {
        let mut stmt = conn.prepare(
            "SELECT id, config_json FROM chat_folders ORDER BY position ASC, id ASC",
        )?;
        let mut rows = stmt.query([])?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            let id: String = row.get(0)?;
            let enc_json: String = row.get(1)?;
            let raw_json = cipher.decrypt_str(&folder_aad(&id), &enc_json)?;
            if let Ok(mut dto) = serde_json::from_str::<ChatFolderDto>(&raw_json) {
                if dto.id.is_empty() {
                    dto.id = id;
                }
                out.push(dto);
            }
        }
        Ok(out)
    }

    pub fn list_chat_folders(&self) -> Result<Vec<ChatFolderDto>> {
        Self::list_chat_folders_with_conn(&self.conn, &self.cipher)
    }

    pub fn save_chat_folder(&self, folder: &ChatFolderDto) -> Result<()> {
        let aad = folder_aad(&folder.id);
        let enc_name = self.cipher.encrypt_str(&aad, &folder.name)?;
        let raw_json = serde_json::to_string(folder)?;
        let enc_json = self.cipher.encrypt_str(&aad, &raw_json)?;
        self.conn.execute(
            "INSERT INTO chat_folders (id, name, icon, config_json, position)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
                 name = excluded.name,
                 icon = excluded.icon,
                 config_json = excluded.config_json,
                 position = excluded.position",
            params![folder.id, enc_name, folder.icon, enc_json, folder.position],
        )?;
        Ok(())
    }

    pub fn delete_chat_folder(&self, folder_id: &str) -> Result<bool> {
        let affected = self.conn.execute(
            "DELETE FROM chat_folders WHERE id = ?1",
            params![folder_id],
        )?;
        Ok(affected > 0)
    }

    pub fn reorder_chat_folders(&self, ordered_ids: &[String]) -> Result<()> {
        let mut existing = self.list_chat_folders()?;
        if existing.is_empty() {
            return Ok(());
        }
        let mut ordered: Vec<ChatFolderDto> = Vec::with_capacity(existing.len());
        for id in ordered_ids {
            if let Some(pos) = existing.iter().position(|f| &f.id == id) {
                ordered.push(existing.remove(pos));
            }
        }
        ordered.extend(existing);
        self.conn.execute_batch("BEGIN IMMEDIATE;")?;
        let res = (|| -> Result<()> {
            for (idx, mut folder) in ordered.into_iter().enumerate() {
                folder.position = (idx + 1) as i64;
                self.save_chat_folder(&folder)?;
            }
            Ok(())
        })();
        match res {
            Ok(()) => {
                self.conn.execute_batch("COMMIT;")?;
                Ok(())
            }
            Err(e) => {
                let _ = self.conn.execute_batch("ROLLBACK;");
                Err(e)
            }
        }
    }

    pub fn thread_interaction_stats(&self, thread_id: &str) -> Result<(u64, u64, i64)> {
        let now_ms = super::current_store_now_ms();
        let row: (i64, i64, i64) = self.conn.query_row(
            "SELECT
                COUNT(*),
                COALESCE(SUM(CASE WHEN attachment_url IS NOT NULL AND attachment_url != '' AND LOWER(msg_type) NOT IN ('chat.sticker', 'sticker', '4', '13', '35', '36') THEN 1 ELSE 0 END), 0),
                COALESCE(MAX(ts), 0)
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)",
            params![thread_id, now_ms],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        Ok((row.0.max(0) as u64, row.1.max(0) as u64, row.2))
    }

    pub fn list_threads_with_latest_server_msg_id(
        &self,
    ) -> Result<Vec<(String, ThreadKind, Option<String>)>> {
        let mut stmt = self.conn.prepare(
            "SELECT t.id, t.kind,
                    (SELECT m.msg_id FROM messages m
                     WHERE m.thread_id = t.id
                       AND m.msg_id != ''
                       AND m.msg_id != '0'
                       AND m.msg_id NOT LIKE 'local-%'
                       AND m.msg_id NOT LIKE 'out_%'
                       AND m.msg_id NOT LIKE 'opt-%'
                     ORDER BY m.ts DESC, m.msg_id DESC
                     LIMIT 1) AS latest_msg_id
             FROM threads t
             ORDER BY t.is_pinned DESC, t.last_ts DESC, t.id ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                let id: String = r.get(0)?;
                let kind_str: String = r.get(1)?;
                let msg_id: Option<String> = r.get(2)?;
                let kind = match kind_str.as_str() {
                    "group" => ThreadKind::Group,
                    "cloud" => ThreadKind::Cloud,
                    _ => ThreadKind::Direct,
                };
                Ok((id, kind, msg_id))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn apply_preload_seen_entries(
        &mut self,
        entries: &[crate::chat::threads::PreloadSeenEntry],
    ) -> Result<Vec<(String, i64, i64)>> {
        if entries.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.transaction()?;
        let mut updated: Vec<(String, i64, i64)> = Vec::new();
        for entry in entries {
            let clean_tid = entry.thread_id.trim();
            if clean_tid.is_empty() || clean_tid == "0" {
                continue;
            }
            let candidates: Vec<String> = if entry.is_group {
                let bare = crate::chat::parser::clean_group_id(clean_tid).trim();
                let mut v = vec![bare.to_string()];
                let prefixed = format!("g{bare}");
                if prefixed != bare {
                    v.push(prefixed);
                }
                v
            } else {
                vec![clean_tid.to_string()]
            };

            let mut matched_row: Option<(String, i64, i64, i64, i64)> = None;
            for cand in &candidates {
                if let Some(row) = tx
                    .prepare_cached(
                        "SELECT id, last_read_in_ts, peer_read_ts, last_ts, unread_count
                         FROM threads
                         WHERE id = ?1
                         LIMIT 1",
                    )?
                    .query_row(params![cand], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, i64>(1)?,
                            r.get::<_, i64>(2)?,
                            r.get::<_, i64>(3)?,
                            r.get::<_, i64>(4)?,
                        ))
                    })
                    .optional()?
                {
                    matched_row = Some(row);
                    break;
                }
            }
            let Some((canonical_id, cur_read_in_ts, cur_peer_read_ts, cur_last_ts, cur_unread)) =
                matched_row
            else {
                continue;
            };

            let mut next_read_in_ts = normalize_ts_ms(entry.last_read_in_ts);
            if next_read_in_ts <= 0 {
                if let Some(ref mid) = entry.last_msg_id {
                    let msg_ts: Option<i64> = tx
                        .prepare_cached(
                            "SELECT ts FROM messages
                             WHERE thread_id = ?1 AND (msg_id = ?2 OR cli_msg_id = ?2)
                             LIMIT 1",
                        )?
                        .query_row(params![&canonical_id, mid], |r| r.get(0))
                        .optional()?;
                    if let Some(t) = msg_ts.filter(|&t| t > 0) {
                        next_read_in_ts = normalize_ts_ms(t);
                    }
                }
            }

            let mut next_peer_read_ts = normalize_ts_ms(entry.peer_read_ts);
            if next_peer_read_ts <= 0 {
                if let Some(ref mid) = entry.peer_seen_msg_id {
                    let msg_ts: Option<i64> = tx
                        .prepare_cached(
                            "SELECT ts FROM messages
                             WHERE thread_id = ?1 AND (msg_id = ?2 OR cli_msg_id = ?2)
                             LIMIT 1",
                        )?
                        .query_row(params![&canonical_id, mid], |r| r.get(0))
                        .optional()?;
                    if let Some(t) = msg_ts.filter(|&t| t > 0) {
                        next_peer_read_ts = normalize_ts_ms(t);
                    }
                }
            }

            let final_read_in_ts = cur_read_in_ts.max(next_read_in_ts);
            let final_peer_read_ts = cur_peer_read_ts.max(next_peer_read_ts);
            if final_read_in_ts <= cur_read_in_ts && final_peer_read_ts <= cur_peer_read_ts {
                continue;
            }

            let clear_unread = final_read_in_ts > cur_read_in_ts
                && cur_unread > 0
                && cur_last_ts > 0
                && final_read_in_ts >= cur_last_ts;
            if clear_unread {
                tx.prepare_cached(
                    "UPDATE threads
                     SET last_read_in_ts = MAX(last_read_in_ts, ?2),
                         peer_read_ts = MAX(peer_read_ts, ?3),
                         unread_count = 0
                     WHERE id = ?1",
                )?
                .execute(params![&canonical_id, final_read_in_ts, final_peer_read_ts])?;
            } else {
                tx.prepare_cached(
                    "UPDATE threads
                     SET last_read_in_ts = MAX(last_read_in_ts, ?2),
                         peer_read_ts = MAX(peer_read_ts, ?3)
                     WHERE id = ?1",
                )?
                .execute(params![&canonical_id, final_read_in_ts, final_peer_read_ts])?;
            }
            updated.push((canonical_id, final_read_in_ts, final_peer_read_ts));
        }
        tx.commit()?;
        Ok(updated)
    }

    pub fn list_recent_group_and_cloud_threads(
        &self,
        limit: usize,
    ) -> Result<Vec<(String, ThreadKind)>> {
        let cap = limit.max(1) as i64;
        let mut stmt = self.conn.prepare(
            "SELECT id, kind
             FROM threads
             WHERE kind IN ('group', 'cloud')
               AND is_archived = 0
               AND is_hidden = 0
             ORDER BY is_pinned DESC, last_ts DESC, id ASC
             LIMIT ?1",
        )?;
        let rows = stmt
            .query_map(params![cap], |r| {
                let id: String = r.get(0)?;
                let kind_str: String = r.get(1)?;
                let kind = if kind_str == "cloud" {
                    ThreadKind::Cloud
                } else {
                    ThreadKind::Group
                };
                Ok((id, kind))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

    pub fn load_ws_queue_cursors(
        &self,
    ) -> std::collections::HashMap<String, crate::socket::WsQueueCursor> {
        let Some(raw) = self.get_meta_string("ws_queue_cursors_v1").ok().flatten() else {
            return std::collections::HashMap::new();
        };
        serde_json::from_str::<std::collections::HashMap<String, crate::socket::WsQueueCursor>>(
            &raw,
        )
        .unwrap_or_default()
    }

    pub fn save_ws_queue_cursor(
        &self,
        queue_key: &str,
        cursor: &crate::socket::WsQueueCursor,
    ) -> Result<()> {
        let key = queue_key.trim();
        if key.is_empty() {
            return Ok(());
        }
        let mut map = self.load_ws_queue_cursors();
        if map.get(key) == Some(cursor) {
            return Ok(());
        }
        if map.len() >= 32 && !map.contains_key(key) {
            map.clear();
        }
        map.insert(key.to_string(), cursor.clone());
        let encoded = serde_json::to_string(&map)?;
        self.set_meta_string("ws_queue_cursors_v1", &encoded)
    }

    pub fn clear_ws_queue_cursors(&self) -> Result<()> {
        self.set_meta_string("ws_queue_cursors_v1", "{}")
    }

    pub fn update_thread_birthday_sdob(&self, thread_id: &str, sdob: &str) -> Result<()> {
        let tid = thread_id.trim();
        let clean = sdob.trim();
        if tid.is_empty() || clean.is_empty() || clean.contains('*') || clean.contains('•') {
            return Ok(());
        }
        self.conn.execute(
            "UPDATE threads SET birthday_sdob = ?2 WHERE id = ?1 AND kind = 'direct'",
            params![tid, clean],
        )?;
        Ok(())
    }

    pub fn set_contact_birthday_note(
        &self,
        thread_id: &str,
        birthday_md: &str,
        note: &str,
    ) -> Result<Option<ContactBirthdayNoteDto>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(None);
        }
        let clean_md = birthday_md.trim();
        if clean_md.is_empty() {
            self.conn.execute(
                "DELETE FROM contact_birthday_notes WHERE thread_id = ?1",
                params![tid],
            )?;
            return Ok(None);
        }
        let clean_note = note.trim().chars().take(120).collect::<String>();
        let now_ms = chrono::Utc::now().timestamp_millis();
        self.conn.execute(
            "INSERT INTO contact_birthday_notes (thread_id, birthday_md, note, updated_ts)
             VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(thread_id) DO UPDATE SET
                 birthday_md = excluded.birthday_md,
                 note = excluded.note,
                 updated_ts = excluded.updated_ts",
            params![tid, clean_md, clean_note, now_ms],
        )?;
        Ok(Some(ContactBirthdayNoteDto {
            thread_id: tid.to_string(),
            birthday_md: clean_md.to_string(),
            note: clean_note,
            updated_ts: now_ms,
        }))
    }

    pub fn list_contact_birthday_notes(&self) -> Result<Vec<ContactBirthdayNoteDto>> {
        let mut stmt = self.conn.prepare(
            "SELECT thread_id, birthday_md, note, updated_ts FROM contact_birthday_notes ORDER BY thread_id ASC",
        )?;
        let rows = stmt
            .query_map([], |r| {
                Ok(ContactBirthdayNoteDto {
                    thread_id: r.get(0)?,
                    birthday_md: r.get(1)?,
                    note: r.get(2)?,
                    updated_ts: r.get(3)?,
                })
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        Ok(rows)
    }

}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ContactBirthdayNoteDto {
    pub thread_id: String,
    pub birthday_md: String,
    #[serde(default)]
    pub note: String,
    #[serde(default)]
    pub updated_ts: i64,
}
