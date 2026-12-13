use anyhow::{bail, Result};
use rusqlite::{params, OptionalExtension, Transaction, TransactionBehavior};
use serde::{Deserialize, Serialize};

use super::{ai_msg_aad, ai_session_aad, MessageStore};
use crate::chat::parser::normalize_ts_ms;
use crate::chat::MessageDto;

pub(super) const AI_SESSION_DEFAULT_TITLE: &str = "Cuộc trò chuyện mới";
pub(super) const AI_SESSION_LEGACY_FALLBACK_TITLE: &str = "Cuộc trò chuyện AI";
pub(super) const AI_SESSION_MAX_ID_CHARS: usize = 64;
pub(super) const AI_SESSION_MAX_TITLE_CHARS: usize = 120;
pub(super) const AI_SESSION_AUTO_TITLE_CHARS: usize = 48;
pub(super) const AI_SESSION_PREVIEW_CHARS: usize = 96;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AiStoredMessageDto {
    pub id: String,
    pub session_id: String,
    pub role: String,
    pub content: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub backend: String,
    pub ts: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AiSessionDto {
    pub id: String,
    pub title: String,
    pub created_ts: i64,
    pub updated_ts: i64,
    pub message_count: usize,
    pub last_preview: String,
}


impl MessageStore {
    // -------------------------------------------------------------------------
    // Item 1: Local AI Chat History, Encrypted Sessions & Unread Summary Query
    // -------------------------------------------------------------------------

    fn normalize_ai_single_line(raw: &str) -> String {
        raw.split_whitespace().collect::<Vec<_>>().join(" ")
    }

    fn truncate_ai_text_with_ellipsis(raw: &str, max_chars: usize) -> String {
        let cleaned = Self::normalize_ai_single_line(raw);
        if cleaned.is_empty() || max_chars == 0 {
            return String::new();
        }
        let mut chars = cleaned.chars();
        let prefix: String = chars.by_ref().take(max_chars).collect();
        if chars.next().is_none() {
            return prefix;
        }
        if max_chars == 1 {
            return "…".to_string();
        }
        let head: String = cleaned.chars().take(max_chars - 1).collect();
        format!("{}…", head.trim_end())
    }

    fn truncate_ai_title_plain(raw: &str, max_chars: usize) -> String {
        let cleaned = Self::normalize_ai_single_line(raw);
        if cleaned.chars().count() <= max_chars {
            return cleaned;
        }
        cleaned
            .chars()
            .take(max_chars)
            .collect::<String>()
            .trim_end()
            .to_string()
    }

    fn derive_ai_session_auto_title(content: &str, fallback: &str) -> String {
        let derived = Self::truncate_ai_text_with_ellipsis(content, AI_SESSION_AUTO_TITLE_CHARS);
        if derived.is_empty() {
            fallback.to_string()
        } else {
            derived
        }
    }

    fn validate_ai_session_id(id: &str) -> Result<&str> {
        let clean = id.trim();
        if clean.is_empty() {
            bail!("session_id cuộc trò chuyện AI không được để trống");
        }
        if clean.chars().count() > AI_SESSION_MAX_ID_CHARS {
            bail!("session_id cuộc trò chuyện AI tối đa {AI_SESSION_MAX_ID_CHARS} ký tự");
        }
        Ok(clean)
    }

    fn backfill_orphan_ai_sessions(&self) -> Result<()> {
        let mut stmt = self.conn.prepare(
            "SELECT m.session_id, MIN(m.ts), MAX(m.ts)
             FROM ai_messages m
             LEFT JOIN ai_sessions s ON s.id = m.session_id
             WHERE s.id IS NULL AND TRIM(m.session_id) != ''
             GROUP BY m.session_id",
        )?;
        let orphans: Vec<(String, i64, i64)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        if orphans.is_empty() {
            return Ok(());
        }

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        for (session_id, min_ts, max_ts) in orphans {
            let first_user_msg: Option<(String, String)> = tx
                .query_row(
                    "SELECT id, content
                     FROM ai_messages
                     WHERE session_id = ?1 AND role = 'user'
                     ORDER BY ts ASC, id ASC
                     LIMIT 1",
                    params![&session_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            let title = match first_user_msg {
                Some((msg_id, enc_content)) => {
                    let plain = self.cipher.decrypt_str(&ai_msg_aad(&msg_id), &enc_content)?;
                    Self::derive_ai_session_auto_title(&plain, AI_SESSION_LEGACY_FALLBACK_TITLE)
                }
                None => AI_SESSION_LEGACY_FALLBACK_TITLE.to_string(),
            };
            let created_ts = normalize_ts_ms(min_ts);
            let updated_ts = normalize_ts_ms(max_ts).max(created_ts);
            let enc_title = self
                .cipher
                .encrypt_str(&ai_session_aad(&session_id), &title)?;
            tx.execute(
                "INSERT OR IGNORE INTO ai_sessions (id, title, created_ts, updated_ts)
                 VALUES (?1, ?2, ?3, ?4)",
                params![session_id, enc_title, created_ts, updated_ts],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    fn load_ai_session_stats(&self, session_id: &str) -> Result<(usize, String)> {
        let count: i64 = self.conn.query_row(
            "SELECT COUNT(*) FROM ai_messages WHERE session_id = ?1",
            params![session_id],
            |r| r.get(0),
        )?;
        let message_count = usize::try_from(count).unwrap_or(0);
        if message_count == 0 {
            return Ok((0, String::new()));
        }
        let last_msg: Option<(String, String)> = self
            .conn
            .query_row(
                "SELECT id, content
                 FROM ai_messages
                 WHERE session_id = ?1
                 ORDER BY ts DESC, id DESC
                 LIMIT 1",
                params![session_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let last_preview = match last_msg {
            Some((msg_id, enc_content)) => {
                let plain = self.cipher.decrypt_str(&ai_msg_aad(&msg_id), &enc_content)?;
                Self::truncate_ai_text_with_ellipsis(&plain, AI_SESSION_PREVIEW_CHARS)
            }
            None => String::new(),
        };
        Ok((message_count, last_preview))
    }

    pub fn list_ai_sessions(&self, limit: usize) -> Result<Vec<AiSessionDto>> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        self.backfill_orphan_ai_sessions()?;

        let safe_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, title, created_ts, updated_ts
             FROM ai_sessions
             ORDER BY updated_ts DESC, id DESC
             LIMIT ?1",
        )?;
        let rows: Vec<(String, String, i64, i64)> = stmt
            .query_map(params![safe_limit], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        drop(stmt);

        let mut out = Vec::with_capacity(rows.len());
        for (id, enc_title, created_ts, updated_ts) in rows {
            let title = self.cipher.decrypt_str(&ai_session_aad(&id), &enc_title)?;
            let (message_count, last_preview) = self.load_ai_session_stats(&id)?;
            out.push(AiSessionDto {
                id,
                title,
                created_ts,
                updated_ts,
                message_count,
                last_preview,
            });
        }
        Ok(out)
    }

    pub fn create_ai_session(&self, id: &str, title: &str, now_ts: i64) -> Result<AiSessionDto> {
        let clean_id = Self::validate_ai_session_id(id)?;
        let clean_title = Self::truncate_ai_title_plain(title, AI_SESSION_MAX_TITLE_CHARS);
        let has_custom_title = !clean_title.is_empty();
        let final_title = if has_custom_title {
            clean_title
        } else {
            AI_SESSION_DEFAULT_TITLE.to_string()
        };
        let ts = normalize_ts_ms(now_ts);
        let enc_title = self
            .cipher
            .encrypt_str(&ai_session_aad(clean_id), &final_title)?;

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let inserted = tx.execute(
            "INSERT OR IGNORE INTO ai_sessions (id, title, created_ts, updated_ts)
             VALUES (?1, ?2, ?3, ?3)",
            params![clean_id, enc_title, ts],
        )?;
        let (stored_title, created_ts, updated_ts) = if inserted > 0 {
            (final_title, ts, ts)
        } else {
            let (existing_enc_title, existing_created_ts, existing_updated_ts): (String, i64, i64) =
                tx.query_row(
                    "SELECT title, created_ts, updated_ts FROM ai_sessions WHERE id = ?1 LIMIT 1",
                    params![clean_id],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )?;
            if has_custom_title {
                let next_updated_ts = existing_updated_ts.max(ts);
                tx.execute(
                    "UPDATE ai_sessions SET title = ?1, updated_ts = ?2 WHERE id = ?3",
                    params![enc_title, next_updated_ts, clean_id],
                )?;
                (final_title, existing_created_ts, next_updated_ts)
            } else {
                let existing_title = self
                    .cipher
                    .decrypt_str(&ai_session_aad(clean_id), &existing_enc_title)?;
                (existing_title, existing_created_ts, existing_updated_ts)
            }
        };
        tx.commit()?;

        let (message_count, last_preview) = self.load_ai_session_stats(clean_id)?;
        Ok(AiSessionDto {
            id: clean_id.to_string(),
            title: stored_title,
            created_ts,
            updated_ts,
            message_count,
            last_preview,
        })
    }

    pub fn rename_ai_session(&self, id: &str, title: &str) -> Result<AiSessionDto> {
        let clean_id = Self::validate_ai_session_id(id)?;
        let clean_title = Self::normalize_ai_single_line(title);
        if clean_title.is_empty() {
            bail!("Tên cuộc trò chuyện AI không được để trống");
        }
        if clean_title.chars().count() > AI_SESSION_MAX_TITLE_CHARS {
            bail!("Tên cuộc trò chuyện AI tối đa {AI_SESSION_MAX_TITLE_CHARS} ký tự");
        }

        let mut existing: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT created_ts, updated_ts FROM ai_sessions WHERE id = ?1 LIMIT 1",
                params![clean_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        if existing.is_none() {
            self.backfill_orphan_ai_sessions()?;
            existing = self
                .conn
                .query_row(
                    "SELECT created_ts, updated_ts FROM ai_sessions WHERE id = ?1 LIMIT 1",
                    params![clean_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
        }
        let Some((created_ts, updated_ts)) = existing else {
            bail!("Không tìm thấy cuộc trò chuyện AI: {clean_id}");
        };

        let enc_title = self
            .cipher
            .encrypt_str(&ai_session_aad(clean_id), &clean_title)?;
        self.conn.execute(
            "UPDATE ai_sessions SET title = ?1 WHERE id = ?2",
            params![enc_title, clean_id],
        )?;

        let (message_count, last_preview) = self.load_ai_session_stats(clean_id)?;
        Ok(AiSessionDto {
            id: clean_id.to_string(),
            title: clean_title,
            created_ts,
            updated_ts,
            message_count,
            last_preview,
        })
    }

    pub fn delete_ai_session(&self, id: &str) -> Result<usize> {
        let clean_id = id.trim();
        if clean_id.is_empty() {
            return Ok(0);
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let deleted_messages = tx.execute(
            "DELETE FROM ai_messages WHERE session_id = ?1",
            params![clean_id],
        )?;
        tx.execute("DELETE FROM ai_sessions WHERE id = ?1", params![clean_id])?;
        tx.commit()?;
        Ok(deleted_messages)
    }

    pub fn insert_ai_message(&self, msg: &AiStoredMessageDto) -> Result<()> {
        let id = msg.id.trim();
        if id.is_empty() {
            bail!("ID tin nhắn AI không được để trống");
        }
        let session_id = Self::validate_ai_session_id(&msg.session_id)?;
        let role = match msg.role.trim().to_ascii_lowercase().as_str() {
            "user" => "user",
            "model" | "assistant" => "model",
            other => bail!("Vai trò tin nhắn AI không hợp lệ: {other}"),
        };
        let ts = normalize_ts_ms(msg.ts);
        let enc_content = self.cipher.encrypt_str(&ai_msg_aad(id), &msg.content)?;

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        tx.execute(
            "INSERT OR REPLACE INTO ai_messages (id, session_id, role, content, model, backend, ts)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![id, session_id, role, enc_content, msg.model, msg.backend, ts],
        )?;

        let existing_session: Option<(String, i64)> = tx
            .query_row(
                "SELECT title, updated_ts FROM ai_sessions WHERE id = ?1 LIMIT 1",
                params![session_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;

        match existing_session {
            None => {
                let (min_ts, max_ts): (i64, i64) = tx.query_row(
                    "SELECT MIN(ts), MAX(ts) FROM ai_messages WHERE session_id = ?1",
                    params![session_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                let created_ts = normalize_ts_ms(min_ts).min(ts);
                let updated_ts = normalize_ts_ms(max_ts).max(ts);
                let first_user_msg: Option<(String, String)> = tx
                    .query_row(
                        "SELECT id, content
                         FROM ai_messages
                         WHERE session_id = ?1 AND role = 'user'
                         ORDER BY ts ASC, id ASC
                         LIMIT 1",
                        params![session_id],
                        |r| Ok((r.get(0)?, r.get(1)?)),
                    )
                    .optional()?;
                let auto_title = match first_user_msg {
                    Some((first_id, first_enc)) => {
                        let plain = self
                            .cipher
                            .decrypt_str(&ai_msg_aad(&first_id), &first_enc)?;
                        Self::derive_ai_session_auto_title(&plain, AI_SESSION_DEFAULT_TITLE)
                    }
                    None => AI_SESSION_DEFAULT_TITLE.to_string(),
                };
                let enc_title = self
                    .cipher
                    .encrypt_str(&ai_session_aad(session_id), &auto_title)?;
                tx.execute(
                    "INSERT INTO ai_sessions (id, title, created_ts, updated_ts)
                     VALUES (?1, ?2, ?3, ?4)",
                    params![session_id, enc_title, created_ts, updated_ts],
                )?;
            }
            Some((enc_existing_title, existing_updated_ts)) => {
                let existing_title = self
                    .cipher
                    .decrypt_str(&ai_session_aad(session_id), &enc_existing_title)?;
                let next_updated_ts = existing_updated_ts.max(ts);
                let is_placeholder_title = {
                    let trimmed = existing_title.trim();
                    trimmed.is_empty() || trimmed == AI_SESSION_DEFAULT_TITLE
                };
                let upgraded_title = if is_placeholder_title && role == "user" {
                    let derived = Self::truncate_ai_text_with_ellipsis(
                        &msg.content,
                        AI_SESSION_AUTO_TITLE_CHARS,
                    );
                    if derived.is_empty() {
                        None
                    } else {
                        Some(derived)
                    }
                } else {
                    None
                };
                if let Some(new_title) = upgraded_title {
                    let enc_new_title = self
                        .cipher
                        .encrypt_str(&ai_session_aad(session_id), &new_title)?;
                    tx.execute(
                        "UPDATE ai_sessions SET title = ?1, updated_ts = ?2 WHERE id = ?3",
                        params![enc_new_title, next_updated_ts, session_id],
                    )?;
                } else if next_updated_ts != existing_updated_ts {
                    tx.execute(
                        "UPDATE ai_sessions SET updated_ts = ?1 WHERE id = ?2",
                        params![next_updated_ts, session_id],
                    )?;
                }
            }
        }

        tx.commit()?;
        Ok(())
    }

    pub fn list_ai_messages(
        &self,
        session_id: &str,
        limit: usize,
    ) -> Result<Vec<AiStoredMessageDto>> {
        let clean_id = session_id.trim();
        if limit == 0 || clean_id.is_empty() {
            return Ok(Vec::new());
        }
        let safe_limit = i64::try_from(limit).unwrap_or(i64::MAX);
        let mut stmt = self.conn.prepare(
            "SELECT id, session_id, role, content, model, backend, ts
             FROM ai_messages
             WHERE session_id = ?1
             ORDER BY ts DESC, id DESC
             LIMIT ?2",
        )?;
        let rows = stmt.query_map(params![clean_id, safe_limit], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
                r.get::<_, String>(5)?,
                r.get::<_, i64>(6)?,
            ))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, sid, role, enc_content, model, backend, ts) = row?;
            let content = self.cipher.decrypt_str(&ai_msg_aad(&id), &enc_content)?;
            out.push(AiStoredMessageDto {
                id,
                session_id: sid,
                role,
                content,
                model,
                backend,
                ts,
            });
        }
        out.reverse();
        Ok(out)
    }

    pub fn clear_ai_messages(&self, session_id: &str) -> Result<usize> {
        let clean_id = session_id.trim();
        if clean_id.is_empty() {
            return Ok(0);
        }
        let affected = self.conn.execute(
            "DELETE FROM ai_messages WHERE session_id = ?1",
            params![clean_id],
        )?;
        Ok(affected)
    }

    /// Fetches unread incoming (and interleaved context) messages in `thread_id` with
    /// `ts > threads.last_read_in_ts` (when `last_read_in_ts > 0`), capped to the latest
    /// `max_count` in chronological order. When `last_read_in_ts == 0`, or when
    /// `unread_count > 0` yields no incoming messages after `last_read_in_ts`, falls back to
    /// the latest `min(max(unread_count, 10), max_count)` incoming messages in chronological order.
    pub fn list_unread_messages_for_summary(
        &self,
        thread_id: &str,
        max_count: usize,
    ) -> Result<Vec<MessageDto>> {
        if max_count == 0 {
            return Ok(Vec::new());
        }
        let thread_meta: Option<(i64, i64)> = self
            .conn
            .query_row(
                "SELECT last_read_in_ts, unread_count FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let (last_read_in_ts, unread_count) = thread_meta
            .map(|(lr, uc)| (lr, uc.max(0) as usize))
            .unwrap_or((0, 0));

        let now_ms = super::current_store_now_ms();
        if last_read_in_ts > 0 {
            let mut msgs = self.query_messages(
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                 FROM messages
                 WHERE thread_id = ?1
                   AND is_recalled = 0
                   AND ts > ?2
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT ?4",
                params![thread_id, last_read_in_ts, now_ms, max_count as i64],
            )?;
            if msgs.iter().any(|m| !m.is_outgoing) || unread_count == 0 {
                msgs.reverse();
                return Ok(msgs);
            }
        }

        let fallback_limit = unread_count.max(10).min(max_count) as i64;
        let mut incoming = self.query_messages(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND is_outgoing = 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
            params![thread_id, now_ms, fallback_limit],
        )?;
        incoming.reverse();
        Ok(incoming)
    }

}
