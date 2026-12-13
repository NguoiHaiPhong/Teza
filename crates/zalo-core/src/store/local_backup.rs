//! Paginated local history export and idempotent, non-downgrading import for `.tezabak` archives.

use std::collections::{HashMap, HashSet};

use anyhow::{bail, Result};
use rusqlite::{params, Connection, OptionalExtension};

use super::{
    compute_message_index_mask, fold_poll_dto, fts_upsert_row_in_tx, is_placeholder_thread_title,
    is_raw_numeric_uid_like, merge_contact_card_attachment_name, msg_aad,
    parse_poll_dto_from_attachment_name, summaries_to_reaction_actors_map, thread_aad, DbCipher,
    MessageStore,
};
use crate::chat::parser::{clean_group_id, format_thread_preview, normalize_ts_ms};
use crate::chat::{
    sanitize_text_styles, strip_vi_accents, FolderFilter, MessageDto, ThreadDto, ThreadKind,
};

const EXPORT_PAGE_SIZE: usize = 2000;

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LocalHistoryStoreImportStats {
    pub imported_threads: usize,
    pub imported_messages: usize,
    pub skipped_messages: usize,
}

fn decrypt_thread_row_on_conn(
    conn: &Connection,
    cipher: &DbCipher,
    thread_id: &str,
) -> Result<Option<ThreadDto>> {
    struct RawRow {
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
        muted_until_ts: i64,
        archived: i64,
        hidden: i64,
        low_priority: i64,
        ttl_ms: i64,
    }
    let row: Option<RawRow> = conn
        .prepare_cached(
            "SELECT id, title, original_name, alias, avatar, kind, last_preview, last_ts,
                    unread_count, is_pinned, is_muted, last_read_in_ts, peer_read_ts,
                    muted_until_ts, is_archived, is_hidden, is_low_priority, ttl_ms
             FROM threads WHERE id = ?1 LIMIT 1",
        )?
        .query_row(params![thread_id], |r| {
            Ok(RawRow {
                id: r.get(0)?,
                enc_title: r.get(1)?,
                enc_original_name: r.get(2)?,
                enc_alias: r.get(3)?,
                enc_avatar: r.get(4)?,
                kind_str: r.get(5)?,
                enc_preview: r.get(6)?,
                last_ts: r.get(7)?,
                unread: r.get(8)?,
                pinned: r.get(9)?,
                muted: r.get(10)?,
                last_read_in_ts: r.get(11)?,
                peer_read_ts: r.get(12)?,
                muted_until_ts: r.get(13)?,
                archived: r.get(14)?,
                hidden: r.get(15)?,
                low_priority: r.get(16)?,
                ttl_ms: r.get::<_, i64>(17).unwrap_or(0),
            })
        })
        .optional()?;
    let Some(r) = row else {
        return Ok(None);
    };
    let aad = thread_aad(&r.id);
    let decrypt_opt = |stored: &str| -> Result<String> {
        if stored.is_empty() {
            Ok(String::new())
        } else {
            cipher.decrypt_or_legacy(&aad, stored)
        }
    };
    let title = cipher.decrypt_str(&aad, &r.enc_title)?;
    let original_name = decrypt_opt(&r.enc_original_name)?;
    let alias = decrypt_opt(&r.enc_alias)?;
    let avatar = cipher.decrypt_str(&aad, &r.enc_avatar)?;
    let last_preview = cipher.decrypt_str(&aad, &r.enc_preview)?;
    let kind = match r.kind_str.as_str() {
        "group" => ThreadKind::Group,
        "cloud" => ThreadKind::Cloud,
        _ => ThreadKind::Direct,
    };
    Ok(Some(ThreadDto {
        id: r.id,
        title,
        original_name,
        alias,
        avatar,
        kind,
        last_preview,
        last_ts: r.last_ts,
        unread_count: r.unread.max(0) as u32,
        is_pinned: r.pinned != 0,
        is_muted: r.muted != 0,
        last_read_in_ts: r.last_read_in_ts,
        peer_read_ts: r.peer_read_ts,
        muted_until_ts: r.muted_until_ts,
        is_archived: r.archived != 0,
        is_hidden: r.hidden != 0,
        is_low_priority: r.low_priority != 0,
        ttl_ms: r.ttl_ms.max(0),
    }))
}

fn is_rich_special_card_name(name: Option<&str>) -> bool {
    name.is_some_and(|s| {
        s.starts_with("teza-oa:")
            || s.starts_with("teza-zinstant:")
            || s.starts_with("teza-location:")
            || s.starts_with("teza-poll:")
            || s.starts_with("teza-reminder:")
            || s.starts_with("teza-card:")
    })
}

fn non_empty_trimmed(opt: Option<&str>) -> Option<&str> {
    opt.map(str::trim).filter(|s| !s.is_empty())
}

impl MessageStore {
    fn export_all_messages_for_thread_paginated(
        &self,
        thread_id: &str,
        now_ms: i64,
        out: &mut Vec<MessageDto>,
    ) -> Result<()> {
        let mut cursor_ts: Option<i64> = None;
        let mut cursor_msg_id: Option<String> = None;
        loop {
            let page = match (cursor_ts, cursor_msg_id.as_deref()) {
                (None, _) => Self::query_messages_with_conn(
                    &self.conn,
                    &self.cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts,
                            is_outgoing, is_recalled, is_pinned, quote_json, reactions_json,
                            attachment_url, attachment_name, cli_msg_id, mentions_json,
                            group_layout_id, urgency, duration_ms, thumb_url,
                            reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                     ORDER BY ts ASC, msg_id ASC
                     LIMIT ?3",
                    params![thread_id, now_ms, EXPORT_PAGE_SIZE as i64],
                )?,
                (Some(last_ts), Some(last_mid)) => Self::query_messages_with_conn(
                    &self.conn,
                    &self.cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts,
                            is_outgoing, is_recalled, is_pinned, quote_json, reactions_json,
                            attachment_url, attachment_name, cli_msg_id, mentions_json,
                            group_layout_id, urgency, duration_ms, thumb_url,
                            reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                       AND (ts > ?3 OR (ts = ?3 AND msg_id > ?4))
                     ORDER BY ts ASC, msg_id ASC
                     LIMIT ?5",
                    params![thread_id, now_ms, last_ts, last_mid, EXPORT_PAGE_SIZE as i64],
                )?,
                (Some(_), None) => break,
            };
            let count = page.len();
            if count == 0 {
                break;
            }
            if let Some(last) = page.last() {
                cursor_ts = Some(last.ts);
                cursor_msg_id = Some(last.msg_id.clone());
            }
            out.extend(page);
            if count < EXPORT_PAGE_SIZE {
                break;
            }
        }
        Ok(())
    }

    /// Export all threads (or a single `scope_thread_id`) and ALL of their local messages
    /// using keyset pagination so zero messages are ever dropped.
    pub fn export_local_history_data(
        &self,
        scope_thread_id: Option<&str>,
    ) -> Result<(Vec<ThreadDto>, Vec<MessageDto>)> {
        let threads: Vec<ThreadDto> = match scope_thread_id.map(str::trim).filter(|s| !s.is_empty())
        {
            Some(raw_tid) => {
                let bare = clean_group_id(raw_tid).trim();
                let found = self
                    .get_thread_by_id(raw_tid)?
                    .or_else(|| {
                        if !bare.is_empty() && bare != raw_tid {
                            self.get_thread_by_id(bare).ok().flatten()
                        } else {
                            None
                        }
                    })
                    .or_else(|| {
                        if !bare.is_empty() {
                            self.get_thread_by_id(&format!("g{bare}")).ok().flatten()
                        } else {
                            None
                        }
                    });
                match found {
                    Some(t) => vec![t],
                    None => bail!("Không tìm thấy hội thoại cần xuất ({raw_tid})"),
                }
            }
            None => self.list_threads(FolderFilter::All)?,
        };

        let now_ms = super::current_store_now_ms();
        let mut messages: Vec<MessageDto> = Vec::new();
        let mut exported_tids: HashSet<String> = HashSet::with_capacity(threads.len());
        for t in &threads {
            if exported_tids.insert(t.id.clone()) {
                self.export_all_messages_for_thread_paginated(&t.id, now_ms, &mut messages)?;
            }
        }

        // For full-account export, also capture any messages whose thread_id has no row in `threads`.
        if scope_thread_id.map(str::trim).is_none_or(str::is_empty) {
            let extra_tids: Vec<String> = {
                let mut stmt = self
                    .conn
                    .prepare("SELECT DISTINCT thread_id FROM messages ORDER BY thread_id ASC")?;
                let rows = stmt
                    .query_map([], |r| r.get::<_, String>(0))?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                rows
            };
            for tid in extra_tids {
                if exported_tids.insert(tid.clone()) {
                    self.export_all_messages_for_thread_paginated(&tid, now_ms, &mut messages)?;
                }
            }
        }

        Ok((threads, messages))
    }

    /// Idempotently import threads and messages from a decrypted `.tezabak` archive without
    /// overwriting richer local rows, preserving `ttl_ms`, `alias`, `original_name`,
    /// `reactions`, `reaction_actors`, `attachment_name`, `text_styles`, `mentions`, and FTS5.
    pub fn import_local_history_data(
        &mut self,
        threads: &[ThreadDto],
        messages: &[MessageDto],
    ) -> Result<LocalHistoryStoreImportStats> {
        let tx = self.conn.transaction()?;
        let mut stats = LocalHistoryStoreImportStats::default();
        let mut seen_threads: HashSet<String> = HashSet::new();

        // 1. Upsert threads non-destructively.
        for incoming in threads {
            let tid = incoming.id.trim();
            if tid.is_empty() || !seen_threads.insert(tid.to_string()) {
                continue;
            }
            let existing = decrypt_thread_row_on_conn(&tx, &self.cipher, tid)?;
            let kind_str = match incoming.kind {
                ThreadKind::Direct => "direct",
                ThreadKind::Group => "group",
                ThreadKind::Cloud => "cloud",
            };
            let aad = thread_aad(tid);
            let inc_last_ts = normalize_ts_ms(incoming.last_ts);
            let inc_read_in_ts = normalize_ts_ms(incoming.last_read_in_ts);
            let inc_peer_read_ts = normalize_ts_ms(incoming.peer_read_ts);
            let inc_muted_until_ts = normalize_ts_ms(incoming.muted_until_ts);
            let inc_ttl_ms = incoming.ttl_ms.max(0);

            match existing {
                None => {
                    let clean_alias = incoming.alias.trim();
                    let clean_orig = incoming.original_name.trim();
                    let clean_title = incoming.title.trim();
                    let eff_orig = if !clean_orig.is_empty()
                        && !is_placeholder_thread_title(clean_orig, tid)
                    {
                        clean_orig
                    } else if clean_alias.is_empty()
                        && !is_placeholder_thread_title(clean_title, tid)
                    {
                        clean_title
                    } else {
                        ""
                    };
                    let eff_title = if !clean_alias.is_empty() {
                        clean_alias
                    } else if !clean_title.is_empty() {
                        clean_title
                    } else if !eff_orig.is_empty() {
                        eff_orig
                    } else {
                        tid
                    };
                    let enc_title = self.cipher.encrypt_str(&aad, eff_title)?;
                    let enc_orig = self.cipher.encrypt_str(&aad, eff_orig)?;
                    let enc_alias = self.cipher.encrypt_str(&aad, clean_alias)?;
                    let enc_avatar = self.cipher.encrypt_str(&aad, incoming.avatar.trim())?;
                    let enc_preview = self.cipher.encrypt_str(&aad, &incoming.last_preview)?;
                    tx.prepare_cached(
                        "INSERT INTO threads (
                             id, title, title_norm, original_name, alias, avatar, kind,
                             last_preview, last_ts, unread_count, is_pinned, is_muted,
                             last_read_in_ts, peer_read_ts, muted_until_ts,
                             is_archived, is_hidden, is_low_priority, ttl_ms
                         )
                         VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)",
                    )?
                    .execute(params![
                        tid,
                        enc_title,
                        enc_orig,
                        enc_alias,
                        enc_avatar,
                        kind_str,
                        enc_preview,
                        inc_last_ts,
                        incoming.unread_count,
                        incoming.is_pinned as i64,
                        incoming.is_muted as i64,
                        inc_read_in_ts,
                        inc_peer_read_ts,
                        inc_muted_until_ts,
                        incoming.is_archived as i64,
                        incoming.is_hidden as i64,
                        incoming.is_low_priority as i64,
                        inc_ttl_ms,
                    ])?;
                    stats.imported_threads += 1;
                }
                Some(cur) => {
                    let next_alias = if cur.alias.trim().is_empty() && !incoming.alias.trim().is_empty()
                    {
                        incoming.alias.trim().to_string()
                    } else {
                        cur.alias.clone()
                    };
                    let next_orig = if is_placeholder_thread_title(&cur.original_name, tid)
                        && !is_placeholder_thread_title(&incoming.original_name, tid)
                    {
                        incoming.original_name.trim().to_string()
                    } else {
                        cur.original_name.clone()
                    };
                    let next_title = if !next_alias.is_empty() && cur.alias.trim().is_empty() {
                        next_alias.clone()
                    } else if is_placeholder_thread_title(&cur.title, tid)
                        && !is_placeholder_thread_title(&incoming.title, tid)
                    {
                        incoming.title.trim().to_string()
                    } else {
                        cur.title.clone()
                    };
                    let next_avatar =
                        if cur.avatar.trim().is_empty() && !incoming.avatar.trim().is_empty() {
                            incoming.avatar.trim().to_string()
                        } else {
                            cur.avatar.clone()
                        };
                    let next_last_ts = cur.last_ts.max(inc_last_ts);
                    let next_preview = if !incoming.last_preview.is_empty()
                        && (inc_last_ts > cur.last_ts
                            || (inc_last_ts == cur.last_ts && cur.last_preview.is_empty()))
                    {
                        incoming.last_preview.clone()
                    } else {
                        cur.last_preview.clone()
                    };
                    let next_read_in_ts = cur.last_read_in_ts.max(inc_read_in_ts);
                    let next_peer_read_ts = cur.peer_read_ts.max(inc_peer_read_ts);
                    let next_muted_until_ts = cur.muted_until_ts.max(inc_muted_until_ts);
                    let next_pinned = cur.is_pinned || incoming.is_pinned;
                    let next_muted = cur.is_muted || incoming.is_muted;
                    let next_archived = cur.is_archived || incoming.is_archived;
                    let next_hidden = cur.is_hidden || incoming.is_hidden;
                    let next_low_priority = cur.is_low_priority || incoming.is_low_priority;
                    let next_ttl_ms = if cur.ttl_ms > 0 {
                        cur.ttl_ms
                    } else {
                        inc_ttl_ms
                    };
                    let next_unread = if inc_last_ts > cur.last_ts {
                        incoming.unread_count
                    } else {
                        cur.unread_count
                    };

                    let changed = next_title != cur.title
                        || next_orig != cur.original_name
                        || next_alias != cur.alias
                        || next_avatar != cur.avatar
                        || next_preview != cur.last_preview
                        || next_last_ts != cur.last_ts
                        || next_read_in_ts != cur.last_read_in_ts
                        || next_peer_read_ts != cur.peer_read_ts
                        || next_muted_until_ts != cur.muted_until_ts
                        || next_pinned != cur.is_pinned
                        || next_muted != cur.is_muted
                        || next_archived != cur.is_archived
                        || next_hidden != cur.is_hidden
                        || next_low_priority != cur.is_low_priority
                        || next_ttl_ms != cur.ttl_ms
                        || next_unread != cur.unread_count;

                    if changed {
                        let enc_title = self.cipher.encrypt_str(&aad, &next_title)?;
                        let enc_orig = self.cipher.encrypt_str(&aad, &next_orig)?;
                        let enc_alias = self.cipher.encrypt_str(&aad, &next_alias)?;
                        let enc_avatar = self.cipher.encrypt_str(&aad, &next_avatar)?;
                        let enc_preview = self.cipher.encrypt_str(&aad, &next_preview)?;
                        tx.prepare_cached(
                            "UPDATE threads
                             SET title = ?2, title_norm = '', original_name = ?3, alias = ?4,
                                 avatar = ?5, last_preview = ?6, last_ts = ?7, unread_count = ?8,
                                 is_pinned = ?9, is_muted = ?10, last_read_in_ts = ?11,
                                 peer_read_ts = ?12, muted_until_ts = ?13, is_archived = ?14,
                                 is_hidden = ?15, is_low_priority = ?16, ttl_ms = ?17
                             WHERE id = ?1",
                        )?
                        .execute(params![
                            tid,
                            enc_title,
                            enc_orig,
                            enc_alias,
                            enc_avatar,
                            enc_preview,
                            next_last_ts,
                            next_unread,
                            next_pinned as i64,
                            next_muted as i64,
                            next_read_in_ts,
                            next_peer_read_ts,
                            next_muted_until_ts,
                            next_archived as i64,
                            next_hidden as i64,
                            next_low_priority as i64,
                            next_ttl_ms,
                        ])?;
                        stats.imported_threads += 1;
                    }
                }
            }
        }

        // 2. Upsert messages idempotently without ever downgrading richer local rows.
        let now_ms = super::current_store_now_ms();
        let mut newest_imported_by_thread: HashMap<String, (i64, String, bool, String)> =
            HashMap::new();
        let mut seen_msg_keys: HashSet<(String, String)> = HashSet::with_capacity(messages.len());

        for m in messages {
            let tid = m.thread_id.trim();
            let mid = m.msg_id.trim();
            if tid.is_empty() || mid.is_empty() {
                continue;
            }
            if !seen_msg_keys.insert((tid.to_string(), mid.to_string())) {
                stats.skipped_messages += 1;
                continue;
            }
            let ts = normalize_ts_ms(m.ts);
            if super::is_ttl_expired(ts, m.ttl_ms.max(0), now_ms) {
                stats.skipped_messages += 1;
                continue;
            }
            let aad = msg_aad(tid, mid);
            let existing = Self::get_message_raw_with_conn(&tx, &self.cipher, tid, mid)?;

            match existing {
                None => {
                    let quote_json = m
                        .quote
                        .as_ref()
                        .and_then(|q| serde_json::to_string(q).ok());
                    let reactions_json =
                        serde_json::to_string(&m.reactions).unwrap_or_else(|_| "[]".to_string());
                    let actors_map = summaries_to_reaction_actors_map(&m.reaction_actors);
                    let clean_styles = m
                        .text_styles
                        .as_deref()
                        .map(|s| sanitize_text_styles(s, m.text.encode_utf16().count()))
                        .filter(|v| !v.is_empty());
                    let styles_json = clean_styles
                        .as_ref()
                        .and_then(|v| serde_json::to_string(v).ok());
                    let cli_msg_id = m
                        .cli_msg_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != "0")
                        .unwrap_or("");
                    let group_layout_id = m
                        .group_layout_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != "0")
                        .unwrap_or("");
                    let thumb_plain = non_empty_trimmed(m.thumb_url.as_deref()).unwrap_or("");
                    let index_mask = compute_message_index_mask(
                        mid,
                        &m.msg_type,
                        &m.text,
                        m.is_recalled,
                        m.is_pinned,
                        m.attachment_url.as_deref(),
                        m.attachment_name.as_deref(),
                    );

                    let enc_sender_id = self.cipher.encrypt_str(&aad, &m.sender_id)?;
                    let enc_sender_name = self.cipher.encrypt_str(&aad, &m.sender_name)?;
                    let enc_text = self.cipher.encrypt_str(&aad, &m.text)?;
                    let enc_quote = self.cipher.encrypt_opt(&aad, quote_json.as_deref())?;
                    let enc_reactions = self.cipher.encrypt_str(&aad, &reactions_json)?;
                    let enc_att_url = self.cipher.encrypt_opt(&aad, m.attachment_url.as_deref())?;
                    let enc_att_name =
                        self.cipher.encrypt_opt(&aad, m.attachment_name.as_deref())?;
                    let enc_mentions = if m.mentions.is_empty() {
                        String::new()
                    } else {
                        let mj = serde_json::to_string(&m.mentions)
                            .unwrap_or_else(|_| "[]".to_string());
                        self.cipher.encrypt_str(&aad, &mj)?
                    };
                    let enc_thumb = if thumb_plain.is_empty() {
                        String::new()
                    } else {
                        self.cipher.encrypt_str(&aad, thumb_plain)?
                    };
                    let enc_actors = if actors_map.is_empty() {
                        String::new()
                    } else {
                        let aj = serde_json::to_string(&actors_map)
                            .unwrap_or_else(|_| "{}".to_string());
                        self.cipher.encrypt_str(&aad, &aj)?
                    };
                    let enc_styles = self.cipher.encrypt_opt(&aad, styles_json.as_deref())?;

                    tx.prepare_cached(
                        "INSERT INTO messages (
                             msg_id, thread_id, sender_id, sender_name, text, text_norm,
                             msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json,
                             reactions_json, attachment_url, attachment_name, cli_msg_id,
                             updated_ts, index_mask, mentions_json, group_layout_id, urgency,
                             duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                         )
                         VALUES (
                             ?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
                             0, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24
                         )",
                    )?
                    .execute(params![
                        mid,
                        tid,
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
                        cli_msg_id,
                        index_mask,
                        enc_mentions,
                        group_layout_id,
                        i64::from(m.urgency),
                        m.duration_ms.unwrap_or(0) as i64,
                        enc_thumb,
                        enc_actors,
                        enc_styles,
                        m.ttl_ms.max(0),
                    ])?;

                    let fts_text_norm = if m.is_recalled {
                        String::new()
                    } else {
                        strip_vi_accents(&m.text)
                    };
                    fts_upsert_row_in_tx(
                        &tx,
                        tid,
                        mid,
                        ts,
                        &strip_vi_accents(&m.sender_name),
                        &fts_text_norm,
                    )?;
                    stats.imported_messages += 1;

                    if ts > 0 && !m.text.trim().is_empty() {
                        newest_imported_by_thread
                            .entry(tid.to_string())
                            .and_modify(|cur| {
                                if ts > cur.0 {
                                    *cur = (ts, m.text.clone(), m.is_outgoing, m.sender_name.clone());
                                }
                            })
                            .or_insert_with(|| {
                                (ts, m.text.clone(), m.is_outgoing, m.sender_name.clone())
                            });
                    }
                }
                Some(cur) => {
                    if cur.is_recalled {
                        stats.skipped_messages += 1;
                        continue;
                    }

                    let mut merged = cur.clone();
                    let mut changed = false;

                    if !cur.is_recalled && m.is_recalled {
                        merged.is_recalled = true;
                        changed = true;
                    }
                    if !cur.is_pinned && m.is_pinned {
                        merged.is_pinned = true;
                        changed = true;
                    }
                    if cur.quote.is_none() && m.quote.is_some() {
                        merged.quote = m.quote.clone();
                        changed = true;
                    }
                    if non_empty_trimmed(cur.attachment_url.as_deref()).is_none()
                        && non_empty_trimmed(m.attachment_url.as_deref()).is_some()
                    {
                        merged.attachment_url = m.attachment_url.clone();
                        changed = true;
                    }
                    if m.msg_type.eq_ignore_ascii_case("chat.poll") {
                        let cur_poll =
                            parse_poll_dto_from_attachment_name(cur.attachment_name.as_deref());
                        let inc_poll =
                            parse_poll_dto_from_attachment_name(m.attachment_name.as_deref());
                        if let Some(folded) = fold_poll_dto(cur_poll, inc_poll) {
                            if let Ok(json) = serde_json::to_string(&folded) {
                                let cand = format!("teza-poll:{json}");
                                if cur.attachment_name.as_deref() != Some(cand.as_str()) {
                                    merged.attachment_name = Some(cand);
                                    changed = true;
                                }
                            }
                        }
                    } else if m.msg_type.eq_ignore_ascii_case("chat.card")
                        && m.attachment_name
                            .as_deref()
                            .is_some_and(|s| s.starts_with("teza-card:"))
                    {
                        if let Some((merged_att, merged_text)) = merge_contact_card_attachment_name(
                            cur.attachment_name.as_deref(),
                            m.attachment_name.as_deref(),
                        ) {
                            if cur.attachment_name.as_deref() != Some(merged_att.as_str()) {
                                merged.attachment_name = Some(merged_att);
                                if merged.text.trim().is_empty() {
                                    merged.text = merged_text;
                                }
                                changed = true;
                            }
                        }
                    } else if (non_empty_trimmed(cur.attachment_name.as_deref()).is_none()
                        && non_empty_trimmed(m.attachment_name.as_deref()).is_some())
                        || (!is_rich_special_card_name(cur.attachment_name.as_deref())
                            && is_rich_special_card_name(m.attachment_name.as_deref()))
                    {
                        merged.attachment_name = m.attachment_name.clone();
                        changed = true;
                    }
                    if non_empty_trimmed(cur.cli_msg_id.as_deref()).is_none()
                        && non_empty_trimmed(m.cli_msg_id.as_deref())
                            .is_some_and(|s| s != "0")
                    {
                        merged.cli_msg_id = m.cli_msg_id.clone();
                        changed = true;
                    }
                    if cur.mentions.is_empty() && !m.mentions.is_empty() {
                        merged.mentions = m.mentions.clone();
                        changed = true;
                    }
                    if non_empty_trimmed(cur.group_layout_id.as_deref()).is_none()
                        && non_empty_trimmed(m.group_layout_id.as_deref())
                            .is_some_and(|s| s != "0")
                    {
                        merged.group_layout_id = m.group_layout_id.clone();
                        changed = true;
                    }
                    if m.urgency > cur.urgency {
                        merged.urgency = m.urgency;
                        changed = true;
                    }
                    if cur.duration_ms.unwrap_or(0) == 0 && m.duration_ms.unwrap_or(0) > 0 {
                        merged.duration_ms = m.duration_ms;
                        changed = true;
                    }
                    if non_empty_trimmed(cur.thumb_url.as_deref()).is_none()
                        && non_empty_trimmed(m.thumb_url.as_deref()).is_some()
                    {
                        merged.thumb_url = m.thumb_url.clone();
                        changed = true;
                    }
                    if cur.text.trim().is_empty() && !m.text.trim().is_empty() {
                        merged.text = m.text.clone();
                        changed = true;
                    }
                    if cur.text_styles.as_ref().is_none_or(Vec::is_empty)
                        && m.text_styles.as_ref().is_some_and(|v| !v.is_empty())
                    {
                        let clean = sanitize_text_styles(
                            m.text_styles.as_deref().unwrap_or(&[]),
                            merged.text.encode_utf16().count(),
                        );
                        if !clean.is_empty() {
                            merged.text_styles = Some(clean);
                            changed = true;
                        }
                    }
                    if cur.ttl_ms <= 0 && m.ttl_ms > 0 {
                        merged.ttl_ms = m.ttl_ms;
                        changed = true;
                    }
                    if (cur.sender_name.trim().is_empty()
                        || is_raw_numeric_uid_like(&cur.sender_name))
                        && !m.sender_name.trim().is_empty()
                        && !is_raw_numeric_uid_like(&m.sender_name)
                    {
                        merged.sender_name = m.sender_name.clone();
                        changed = true;
                    }

                    let cur_react_total: u32 = cur.reactions.iter().map(|r| r.count).sum();
                    let inc_react_total: u32 = m.reactions.iter().map(|r| r.count).sum();
                    if (cur.reactions.is_empty() && !m.reactions.is_empty())
                        || inc_react_total > cur_react_total
                    {
                        merged.reactions = m.reactions.clone();
                        changed = true;
                    }
                    let cur_actor_total: u32 = cur.reaction_actors.iter().map(|r| r.count).sum();
                    let inc_actor_total: u32 = m.reaction_actors.iter().map(|r| r.count).sum();
                    if (cur.reaction_actors.is_empty() && !m.reaction_actors.is_empty())
                        || inc_actor_total > cur_actor_total
                    {
                        merged.reaction_actors = m.reaction_actors.clone();
                        changed = true;
                    }

                    if !changed {
                        stats.skipped_messages += 1;
                        continue;
                    }

                    let quote_json = merged
                        .quote
                        .as_ref()
                        .and_then(|q| serde_json::to_string(q).ok());
                    let reactions_json = serde_json::to_string(&merged.reactions)
                        .unwrap_or_else(|_| "[]".to_string());
                    let actors_map = summaries_to_reaction_actors_map(&merged.reaction_actors);
                    let styles_json = merged
                        .text_styles
                        .as_ref()
                        .and_then(|v| serde_json::to_string(v).ok());
                    let cli_msg_id = merged
                        .cli_msg_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != "0")
                        .unwrap_or("");
                    let group_layout_id = merged
                        .group_layout_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && *s != "0")
                        .unwrap_or("");
                    let thumb_plain = non_empty_trimmed(merged.thumb_url.as_deref()).unwrap_or("");
                    let index_mask = compute_message_index_mask(
                        mid,
                        &merged.msg_type,
                        &merged.text,
                        merged.is_recalled,
                        merged.is_pinned,
                        merged.attachment_url.as_deref(),
                        merged.attachment_name.as_deref(),
                    );

                    let enc_sender_name = self.cipher.encrypt_str(&aad, &merged.sender_name)?;
                    let enc_text = self.cipher.encrypt_str(&aad, &merged.text)?;
                    let enc_quote = self.cipher.encrypt_opt(&aad, quote_json.as_deref())?;
                    let enc_reactions = self.cipher.encrypt_str(&aad, &reactions_json)?;
                    let enc_att_url =
                        self.cipher.encrypt_opt(&aad, merged.attachment_url.as_deref())?;
                    let enc_att_name =
                        self.cipher.encrypt_opt(&aad, merged.attachment_name.as_deref())?;
                    let enc_mentions = if merged.mentions.is_empty() {
                        String::new()
                    } else {
                        let mj = serde_json::to_string(&merged.mentions)
                            .unwrap_or_else(|_| "[]".to_string());
                        self.cipher.encrypt_str(&aad, &mj)?
                    };
                    let enc_thumb = if thumb_plain.is_empty() {
                        String::new()
                    } else {
                        self.cipher.encrypt_str(&aad, thumb_plain)?
                    };
                    let enc_actors = if actors_map.is_empty() {
                        String::new()
                    } else {
                        let aj = serde_json::to_string(&actors_map)
                            .unwrap_or_else(|_| "{}".to_string());
                        self.cipher.encrypt_str(&aad, &aj)?
                    };
                    let enc_styles = self.cipher.encrypt_opt(&aad, styles_json.as_deref())?;

                    tx.prepare_cached(
                        "UPDATE messages
                         SET sender_name = ?3, text = ?4, is_recalled = ?5, is_pinned = ?6,
                             quote_json = ?7, reactions_json = ?8, attachment_url = ?9,
                             attachment_name = ?10, cli_msg_id = ?11, index_mask = ?12,
                             mentions_json = ?13, group_layout_id = ?14, urgency = ?15,
                             duration_ms = ?16, thumb_url = ?17, reaction_actors_json = ?18,
                             text_styles_json = ?19, ttl_ms = ?20
                         WHERE thread_id = ?1 AND msg_id = ?2",
                    )?
                    .execute(params![
                        tid,
                        mid,
                        enc_sender_name,
                        enc_text,
                        merged.is_recalled as i64,
                        merged.is_pinned as i64,
                        enc_quote,
                        enc_reactions,
                        enc_att_url,
                        enc_att_name,
                        cli_msg_id,
                        index_mask,
                        enc_mentions,
                        group_layout_id,
                        i64::from(merged.urgency),
                        merged.duration_ms.unwrap_or(0) as i64,
                        enc_thumb,
                        enc_actors,
                        enc_styles,
                        merged.ttl_ms.max(0),
                    ])?;

                    let fts_text_norm = if merged.is_recalled {
                        String::new()
                    } else {
                        strip_vi_accents(&merged.text)
                    };
                    fts_upsert_row_in_tx(
                        &tx,
                        tid,
                        mid,
                        merged.ts,
                        &strip_vi_accents(&merged.sender_name),
                        &fts_text_norm,
                    )?;
                    stats.imported_messages += 1;
                }
            }
        }

        // 3. Backfill thread preview / last_ts for any thread whose newly imported messages
        //    are newer than its existing stored preview (or that had no preview yet).
        for (tid, (msg_ts, msg_text, is_out, sender_name)) in newest_imported_by_thread {
            if let Some(cur) = decrypt_thread_row_on_conn(&tx, &self.cipher, &tid)? {
                if msg_ts > cur.last_ts
                    || (msg_ts == cur.last_ts && cur.last_preview.trim().is_empty())
                {
                    let preview = format_thread_preview(
                        &msg_text,
                        is_out,
                        &sender_name,
                        cur.kind == ThreadKind::Group,
                    );
                    if !preview.is_empty() {
                        let aad = thread_aad(&tid);
                        let enc_preview = self.cipher.encrypt_str(&aad, &preview)?;
                        tx.prepare_cached(
                            "UPDATE threads
                             SET last_preview = ?2, last_ts = MAX(last_ts, ?3)
                             WHERE id = ?1",
                        )?
                        .execute(params![&tid, enc_preview, msg_ts])?;
                    }
                }
            }
        }

        tx.commit()?;
        Ok(stats)
    }
}
