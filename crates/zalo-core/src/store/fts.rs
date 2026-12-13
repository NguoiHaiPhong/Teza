use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashSet;

use super::{DbCipher, MessageStore};
use crate::chat::{
    contains_cjk_or_hangul, extract_korean_choseong, is_korean_choseong_query, strip_vi_accents,
    MessageDto,
};

/// Lifecycle state for the FTS5 search index.
///
/// With SQLite3MultipleCiphers page-level encryption, `hist.messages_fts` lives
/// persistently encrypted on disk inside `<uid>_history_v5.db`, so FTS5 is
/// immediately `Ready` at startup with zero warmup scan and zero duplicate RAM.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtsWarmupStatus {
    Pending = 0,
    Warming = 1,
    Ready = 2,
}

/// Atomically upsert a message's normalized searchable text into persistent
/// on-disk `hist.messages_fts`, keyed by `hist.messages.rowid` for O(log N) updates.
pub(super) fn fts_upsert_row_in_tx(
    tx: &Transaction<'_>,
    thread_id: &str,
    msg_id: &str,
    ts: i64,
    sender_norm: &str,
    text_norm: &str,
) -> Result<()> {
    let rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM hist.messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1")?
        .query_row(params![thread_id, msg_id], |r| r.get(0))
        .optional()?;
    let Some(rid) = rowid else {
        return Ok(());
    };
    tx.prepare_cached("DELETE FROM hist.messages_fts WHERE rowid = ?1")?
        .execute(params![rid])?;
    tx.prepare_cached(
        "INSERT INTO hist.messages_fts (rowid, msg_id, thread_id, ts, sender_name, text_norm)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?
    .execute(params![rid, msg_id, thread_id, ts, sender_norm, text_norm])?;
    Ok(())
}

/// Remove a single message's entry from persistent on-disk `hist.messages_fts`.
/// MUST be invoked BEFORE deleting the corresponding row from `hist.messages` so
/// the O(log N) primary-key `rowid` lookup succeeds.
pub(super) fn fts_delete_row_in_tx(
    tx: &Transaction<'_>,
    thread_id: &str,
    msg_id: &str,
) -> Result<()> {
    let rowid: Option<i64> = tx
        .prepare_cached("SELECT rowid FROM hist.messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1")?
        .query_row(params![thread_id, msg_id], |r| r.get(0))
        .optional()?;
    if let Some(rid) = rowid {
        tx.prepare_cached("DELETE FROM hist.messages_fts WHERE rowid = ?1")?
            .execute(params![rid])?;
    }
    Ok(())
}

/// Remove every FTS5 entry belonging to `thread_id`.
/// MUST be invoked BEFORE deleting rows from `hist.messages` for `thread_id`.
pub(super) fn fts_delete_thread_in_tx(tx: &Transaction<'_>, thread_id: &str) -> Result<()> {
    let rowids: Vec<i64> = {
        let mut stmt =
            tx.prepare_cached("SELECT rowid FROM hist.messages WHERE thread_id = ?1")?;
        let out = stmt
            .query_map(params![thread_id], |r| r.get::<_, i64>(0))?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        out
    };
    if rowids.is_empty() {
        return Ok(());
    }
    let mut del = tx.prepare_cached("DELETE FROM hist.messages_fts WHERE rowid = ?1")?;
    for rid in rowids {
        del.execute(params![rid])?;
    }
    Ok(())
}

/// Rebuild persistent on-disk `hist.messages_fts` from `hist.messages` inside a transaction.
pub(super) fn fts_rebuild_on_disk_in_tx(
    tx: &Transaction<'_>,
    cipher: &DbCipher,
    keep_recalled: bool,
) -> Result<()> {
    tx.execute("DELETE FROM hist.messages_fts", [])?;
    let rows: Vec<(i64, String, String, i64, String, String, i64)> = {
        let mut stmt = tx.prepare(
            "SELECT rowid, thread_id, msg_id, ts, sender_name, text, is_recalled
             FROM hist.messages",
        )?;
        let out = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, String>(4)?,
                    r.get::<_, String>(5)?,
                    r.get::<_, i64>(6)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        out
    };
    if rows.is_empty() {
        return Ok(());
    }
    let mut ins = tx.prepare_cached(
        "INSERT INTO hist.messages_fts (rowid, msg_id, thread_id, ts, sender_name, text_norm)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
    )?;
    for (rid, tid, mid, ts, raw_sender, raw_text, is_recalled) in rows {
        let aad = super::msg_aad(&tid, &mid);
        let sender_name = cipher.decrypt_or_legacy(&aad, &raw_sender).unwrap_or_default();
        let text = if is_recalled != 0 && !keep_recalled {
            String::new()
        } else {
            cipher.decrypt_or_legacy(&aad, &raw_text).unwrap_or_default()
        };
        ins.execute(params![
            rid,
            mid,
            tid,
            ts,
            strip_vi_accents(&sender_name),
            strip_vi_accents(&text),
        ])?;
    }
    Ok(())
}

impl MessageStore {
    /// Persistent on-disk encrypted FTS5 is immediately ready on open (0 ms warmup).
    /// Retained for API compatibility; always returns `false` since no background scan is needed.
    pub fn spawn_background_fts_warmup(&self) -> bool {
        false
    }

    /// Persistent on-disk encrypted FTS5 is immediately ready on open (0 ms warmup).
    /// Retained for API compatibility; always returns `false`.
    pub fn spawn_background_fts_warmup_delayed(&self, _initial_delay: std::time::Duration) -> bool {
        false
    }

    fn load_hidden_thread_ids_with_conn(conn: &Connection) -> HashSet<String> {
        let mut hidden = HashSet::new();
        if let Ok(mut stmt) = conn.prepare("SELECT id FROM threads WHERE is_hidden != 0") {
            if let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(0)) {
                for id in rows.flatten() {
                    hidden.insert(id);
                }
            }
        }
        hidden
    }

    pub(super) fn search_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        query: &str,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        let safe_limit = limit.clamp(1, 200);
        let safe_limit_i64 = safe_limit as i64;
        let hidden_threads = Self::load_hidden_thread_ids_with_conn(conn);
        let fts_fetch_limit_i64 = if hidden_threads.is_empty() {
            safe_limit_i64
        } else {
            (safe_limit_i64 * 4).min(800)
        };
        let clean = strip_vi_accents(query);
        let mut raw_tokens: Vec<String> = Vec::new();
        for w in clean.split(|c: char| c.is_whitespace() || c == '"' || c.is_control()) {
            let trimmed = w.trim_matches(|c: char| !c.is_alphanumeric());
            if trimmed.is_empty() || !trimmed.chars().any(char::is_alphanumeric) {
                continue;
            }
            if !raw_tokens.iter().any(|existing| existing == trimmed) {
                raw_tokens.push(trimmed.to_string());
                if raw_tokens.len() >= 32 {
                    break;
                }
            }
        }
        if raw_tokens.is_empty() {
            return Ok(Vec::new());
        }

        let now_ms = super::current_store_now_ms();
        let has_choseong_token = raw_tokens.iter().any(|t| is_korean_choseong_query(t));
        let has_cjk_or_hangul_token = raw_tokens.iter().any(|t| contains_cjk_or_hangul(t));

        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut ranked: Vec<(i64, String, String)> = Vec::new();

        // 1. Fast on-disk encrypted FTS5 prefix query for Latin/Vietnamese and word-initial hits.
        //    Join `hist.messages` to exclude expired TTL messages BEFORE `LIMIT` so expired rows
        //    neither leak nor consume result slots.
        let fts_tokens: Vec<String> = raw_tokens.iter().map(|t| format!("\"{t}\"*")).collect();
        let fts_query = fts_tokens.join(" ");
        {
            let mut stmt = conn.prepare(
                "SELECT messages_fts.thread_id, messages_fts.msg_id, CAST(messages_fts.ts AS INTEGER)
                 FROM hist.messages_fts
                 INNER JOIN hist.messages m
                   ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                 WHERE messages_fts MATCH ?1
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                 ORDER BY CAST(messages_fts.ts AS INTEGER) DESC
                 LIMIT ?3",
            )?;
            let rows = stmt
                .query_map(params![fts_query, now_ms, fts_fetch_limit_i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for (tid, mid, ts) in rows {
                if hidden_threads.contains(&tid) {
                    continue;
                }
                if seen.insert((tid.clone(), mid.clone())) {
                    ranked.push((ts, tid, mid));
                }
            }
        }

        // 2. Run `INSTR` substring / Korean Choseong fallback scan only when needed:
        //    - Korean Choseong or CJK/Hangul tokens (agglutinative compounds without spaces), or
        //    - FTS5 prefix hits did not yet fill `safe_limit` (sparse queries / mid-word Latin substrings).
        //    Skipping redundant full-table `INSTR` scans when FTS5 already saturated `safe_limit`
        //    cuts search latency on large encrypted vaults from ~2.2s down to <20ms.
        let needs_substring_scan =
            has_choseong_token || has_cjk_or_hangul_token || ranked.len() < safe_limit;
        if !raw_tokens.is_empty() && needs_substring_scan {
            if !has_choseong_token {
                let mut clauses = Vec::with_capacity(raw_tokens.len() + 1);
                for idx in 1..=raw_tokens.len() {
                    clauses.push(format!(
                        "(INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                    ));
                }
                let now_param = raw_tokens.len() + 1;
                let limit_param = raw_tokens.len() + 2;
                clauses.push(format!(
                    "(m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?{now_param})"
                ));
                let sql = format!(
                    "SELECT messages_fts.thread_id, messages_fts.msg_id, CAST(messages_fts.ts AS INTEGER)
                     FROM hist.messages_fts
                     INNER JOIN hist.messages m
                       ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                     WHERE {}
                     ORDER BY CAST(messages_fts.ts AS INTEGER) DESC
                     LIMIT ?{limit_param}",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut sql_params: Vec<rusqlite::types::Value> = raw_tokens
                    .iter()
                    .map(|t| rusqlite::types::Value::Text(t.clone()))
                    .collect();
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                sql_params.push(rusqlite::types::Value::Integer(fts_fetch_limit_i64));
                let rows = stmt
                    .query_map(rusqlite::params_from_iter(sql_params), |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                        ))
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for (tid, mid, ts) in rows {
                    if hidden_threads.contains(&tid) {
                        continue;
                    }
                    if seen.insert((tid.clone(), mid.clone())) {
                        ranked.push((ts, tid, mid));
                    }
                }
            } else {
                let (choseong_tokens, plain_tokens): (Vec<&String>, Vec<&String>) = raw_tokens
                    .iter()
                    .partition(|t| is_korean_choseong_query(t));
                let mut sql_params: Vec<rusqlite::types::Value> =
                    Vec::with_capacity(plain_tokens.len() + 1);
                let mut clauses = Vec::with_capacity(plain_tokens.len() + 1);
                for (i, tok) in plain_tokens.iter().enumerate() {
                    let idx = i + 1;
                    clauses.push(format!(
                        "(INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                    ));
                    sql_params.push(rusqlite::types::Value::Text((*tok).clone()));
                }
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                let now_idx = sql_params.len();
                clauses.push(format!(
                    "(m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?{now_idx})"
                ));
                let sql = format!(
                    "SELECT messages_fts.thread_id, messages_fts.msg_id, CAST(messages_fts.ts AS INTEGER),
                            messages_fts.sender_name, messages_fts.text_norm
                     FROM hist.messages_fts
                     INNER JOIN hist.messages m
                       ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                     WHERE {}
                     ORDER BY CAST(messages_fts.ts AS INTEGER) DESC",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                let mut matched_scan = 0usize;
                while let Some(r) = rows.next()? {
                    let tid: String = r.get(0)?;
                    if hidden_threads.contains(&tid) {
                        continue;
                    }
                    let mid: String = r.get(1)?;
                    let ts: i64 = r.get(2)?;
                    let sender_norm: String = r.get(3)?;
                    let text_norm: String = r.get(4)?;
                    let sender_cho = extract_korean_choseong(&sender_norm);
                    let text_cho = extract_korean_choseong(&text_norm);
                    let all_match = choseong_tokens.iter().all(|tok| {
                        text_norm.contains(tok.as_str())
                            || sender_norm.contains(tok.as_str())
                            || text_cho.contains(tok.as_str())
                            || sender_cho.contains(tok.as_str())
                    });
                    if all_match {
                        if seen.insert((tid.clone(), mid.clone())) {
                            ranked.push((ts, tid, mid));
                        }
                        matched_scan += 1;
                        if matched_scan >= safe_limit {
                            break;
                        }
                    }
                }
            }
        }

        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.2.cmp(&a.2)));
        ranked.truncate(safe_limit);

        let mut results = Vec::with_capacity(ranked.len());
        for (_ts, tid, mid) in ranked {
            if let Some(msg) = Self::get_message_with_conn(conn, cipher, &tid, &mid)? {
                results.push(msg);
            }
        }
        Ok(results)
    }

    /// Accent-insensitive full-text search across persistent on-disk encrypted FTS5 (`Ctrl+K`),
    /// combining FTS5 prefix search with Hangul/CJK substring and Korean Choseong matching.
    pub fn search_messages(&self, query: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::search_messages_with_conn(&self.conn, &self.cipher, query, limit)
    }

    /// Deep FTS5 + metadata search scoped to a single thread, supporting optional keyword query,
    /// sender ID filter, date range (`from_ts`..=`to_ts` ms), and minimum urgency level (`1`/`2`).
    #[allow(clippy::too_many_arguments)]
    pub(super) fn search_thread_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        query: &str,
        sender_id: Option<&str>,
        from_ts: Option<i64>,
        to_ts: Option<i64>,
        min_urgency: Option<u8>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(Vec::new());
        }
        let safe_limit = limit.clamp(1, 500);
        let sender_filter = sender_id
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let from_ms = from_ts.filter(|&v| v > 0);
        let to_ms = to_ts.filter(|&v| v > 0);
        let min_urg = min_urgency.filter(|&v| v > 0);

        let clean = strip_vi_accents(query);
        let mut raw_tokens: Vec<String> = Vec::new();
        for w in clean.split(|c: char| c.is_whitespace() || c == '"' || c.is_control()) {
            let trimmed = w.trim_matches(|c: char| !c.is_alphanumeric());
            if trimmed.is_empty() || !trimmed.chars().any(char::is_alphanumeric) {
                continue;
            }
            if !raw_tokens.iter().any(|existing| existing == trimmed) {
                raw_tokens.push(trimmed.to_string());
                if raw_tokens.len() >= 32 {
                    break;
                }
            }
        }

        if raw_tokens.is_empty() && sender_filter.is_none() && from_ms.is_none() && to_ms.is_none() && min_urg.is_none() {
            return Ok(Vec::new());
        }

        let now_ms = super::current_store_now_ms();
        let page_encrypted = cipher.is_page_encrypted();
        let sender_is_me = sender_filter.is_some_and(|sf| sf.eq_ignore_ascii_case("me"));
        let sql_can_filter_sender = sender_filter.is_none() || sender_is_me || page_encrypted;

        let append_sender_predicate = |sql_params: &mut Vec<rusqlite::types::Value>,
                                       prefix: &str|
         -> Option<String> {
            let sf = sender_filter?;
            if sender_is_me {
                Some(format!("{prefix}is_outgoing != 0"))
            } else if page_encrypted {
                sql_params.push(rusqlite::types::Value::Text(sf.to_string()));
                let idx = sql_params.len();
                Some(format!(
                    "({prefix}sender_id = ?{idx} OR {prefix}sender_name = ?{idx} COLLATE NOCASE)"
                ))
            } else {
                None
            }
        };

        let matches_meta = |msg: &MessageDto| -> bool {
            if msg.is_recalled {
                return false;
            }
            if super::is_ttl_expired(msg.ts, msg.ttl_ms, now_ms) {
                return false;
            }
            if let Some(f) = from_ms {
                if msg.ts < f {
                    return false;
                }
            }
            if let Some(t) = to_ms {
                if msg.ts > t {
                    return false;
                }
            }
            if let Some(u) = min_urg {
                if msg.urgency < u {
                    return false;
                }
            }
            if let Some(sf) = sender_filter {
                let matched = if sf.eq_ignore_ascii_case("me") {
                    msg.is_outgoing
                } else {
                    msg.sender_id == sf || msg.sender_name.eq_ignore_ascii_case(sf)
                };
                if !matched {
                    return false;
                }
            }
            true
        };

        // Case 1: No keyword tokens — scan thread rows directly with ts/urgency/TTL/sender SQL filters
        // BEFORE `LIMIT` so busy groups never lose matching messages from less-active senders.
        if raw_tokens.is_empty() {
            if sql_can_filter_sender {
                let mut sql = String::from(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND is_recalled = 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)",
                );
                let mut sql_params: Vec<rusqlite::types::Value> = vec![
                    rusqlite::types::Value::Text(tid.to_string()),
                    rusqlite::types::Value::Integer(now_ms),
                ];
                if let Some(f) = from_ms {
                    sql_params.push(rusqlite::types::Value::Integer(f));
                    sql.push_str(&format!(" AND ts >= ?{}", sql_params.len()));
                }
                if let Some(t) = to_ms {
                    sql_params.push(rusqlite::types::Value::Integer(t));
                    sql.push_str(&format!(" AND ts <= ?{}", sql_params.len()));
                }
                if let Some(u) = min_urg {
                    sql_params.push(rusqlite::types::Value::Integer(i64::from(u)));
                    sql.push_str(&format!(" AND urgency >= ?{}", sql_params.len()));
                }
                if let Some(sender_clause) = append_sender_predicate(&mut sql_params, "") {
                    sql.push_str(" AND ");
                    sql.push_str(&sender_clause);
                }
                sql_params.push(rusqlite::types::Value::Integer(safe_limit as i64));
                sql.push_str(&format!(
                    " ORDER BY ts DESC, msg_id DESC LIMIT ?{}",
                    sql_params.len()
                ));

                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                let mut results = Vec::new();
                while let Some(row) = rows.next()? {
                    let msg = Self::decrypt_raw_message_tuple_with_cipher(cipher, row)?;
                    if matches_meta(&msg) {
                        results.push(msg);
                        if results.len() >= safe_limit {
                            break;
                        }
                    }
                }
                return Ok(results);
            }

            // Legacy v4 row-encrypted DB with non-"me" sender filter: paginate through the thread
            // by `(ts, msg_id)` keyset until `safe_limit` matches are found or the thread ends.
            let batch_size = (safe_limit * 4).clamp(250, 1000);
            let mut results = Vec::new();
            let mut cursor: Option<(i64, String)> = None;
            loop {
                let mut sql = String::from(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND is_recalled = 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)",
                );
                let mut sql_params: Vec<rusqlite::types::Value> = vec![
                    rusqlite::types::Value::Text(tid.to_string()),
                    rusqlite::types::Value::Integer(now_ms),
                ];
                if let Some((c_ts, ref c_mid)) = cursor {
                    sql_params.push(rusqlite::types::Value::Integer(c_ts));
                    let ts_idx = sql_params.len();
                    sql_params.push(rusqlite::types::Value::Text(c_mid.clone()));
                    let mid_idx = sql_params.len();
                    sql.push_str(&format!(" AND (ts, msg_id) < (?{ts_idx}, ?{mid_idx})"));
                }
                if let Some(f) = from_ms {
                    sql_params.push(rusqlite::types::Value::Integer(f));
                    sql.push_str(&format!(" AND ts >= ?{}", sql_params.len()));
                }
                if let Some(t) = to_ms {
                    sql_params.push(rusqlite::types::Value::Integer(t));
                    sql.push_str(&format!(" AND ts <= ?{}", sql_params.len()));
                }
                if let Some(u) = min_urg {
                    sql_params.push(rusqlite::types::Value::Integer(i64::from(u)));
                    sql.push_str(&format!(" AND urgency >= ?{}", sql_params.len()));
                }
                sql_params.push(rusqlite::types::Value::Integer(batch_size as i64));
                sql.push_str(&format!(
                    " ORDER BY ts DESC, msg_id DESC LIMIT ?{}",
                    sql_params.len()
                ));

                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                let mut fetched = 0usize;
                let mut last_key: Option<(i64, String)> = None;
                while let Some(row) = rows.next()? {
                    fetched += 1;
                    let msg = Self::decrypt_raw_message_tuple_with_cipher(cipher, row)?;
                    last_key = Some((msg.ts, msg.msg_id.clone()));
                    if matches_meta(&msg) {
                        results.push(msg);
                        if results.len() >= safe_limit {
                            return Ok(results);
                        }
                    }
                }
                if fetched < batch_size || last_key.is_none() {
                    break;
                }
                cursor = last_key;
            }
            return Ok(results);
        }

        // Case 2: Keyword search scoped to `thread_id` via persistent encrypted FTS5 (+ substring/Choseong fallback).
        // Join `hist.messages m` in SQL so `is_recalled`, TTL expiry, `from_ts`/`to_ts`, `urgency`,
        // and `sender_filter` are evaluated BEFORE `LIMIT`.
        let mut seen: HashSet<String> = HashSet::new();
        let mut ranked: Vec<(i64, String)> = Vec::new();

        let fts_tokens: Vec<String> = raw_tokens.iter().map(|t| format!("\"{t}\"*")).collect();
        let fts_query = fts_tokens.join(" ");
        {
            let mut sql = String::from(
                "SELECT messages_fts.msg_id, m.ts
                 FROM hist.messages_fts
                 INNER JOIN hist.messages m
                   ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                 WHERE messages_fts MATCH ?1
                   AND messages_fts.thread_id = ?2
                   AND m.is_recalled = 0
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)",
            );
            let mut sql_params: Vec<rusqlite::types::Value> = vec![
                rusqlite::types::Value::Text(fts_query),
                rusqlite::types::Value::Text(tid.to_string()),
                rusqlite::types::Value::Integer(now_ms),
            ];
            if let Some(f) = from_ms {
                sql_params.push(rusqlite::types::Value::Integer(f));
                sql.push_str(&format!(" AND m.ts >= ?{}", sql_params.len()));
            }
            if let Some(t) = to_ms {
                sql_params.push(rusqlite::types::Value::Integer(t));
                sql.push_str(&format!(" AND m.ts <= ?{}", sql_params.len()));
            }
            if let Some(u) = min_urg {
                sql_params.push(rusqlite::types::Value::Integer(i64::from(u)));
                sql.push_str(&format!(" AND m.urgency >= ?{}", sql_params.len()));
            }
            if let Some(sender_clause) = append_sender_predicate(&mut sql_params, "m.") {
                sql.push_str(" AND ");
                sql.push_str(&sender_clause);
            }
            sql.push_str(" ORDER BY m.ts DESC, m.msg_id DESC");
            if sql_can_filter_sender {
                sql_params.push(rusqlite::types::Value::Integer(safe_limit as i64));
                sql.push_str(&format!(" LIMIT ?{}", sql_params.len()));
            }
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
            while let Some(r) = rows.next()? {
                let mid: String = r.get(0)?;
                let ts: i64 = r.get(1)?;
                if seen.insert(mid.clone()) {
                    ranked.push((ts, mid));
                }
            }
        }

        let has_choseong_token = raw_tokens.iter().any(|t| is_korean_choseong_query(t));
        let has_cjk_or_hangul_token = raw_tokens.iter().any(|t| contains_cjk_or_hangul(t));
        let needs_substring_scan =
            has_choseong_token || has_cjk_or_hangul_token || !sql_can_filter_sender || ranked.len() < safe_limit;
        if !raw_tokens.is_empty() && needs_substring_scan {
            let (choseong_tokens, plain_tokens): (Vec<&String>, Vec<&String>) = raw_tokens
                .iter()
                .partition(|t| is_korean_choseong_query(t));
            let mut sql_params: Vec<rusqlite::types::Value> = vec![
                rusqlite::types::Value::Text(tid.to_string()),
                rusqlite::types::Value::Integer(now_ms),
            ];
            let mut clauses = vec![
                "messages_fts.thread_id = ?1".to_string(),
                "m.is_recalled = 0".to_string(),
                "(m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)".to_string(),
            ];
            if let Some(f) = from_ms {
                sql_params.push(rusqlite::types::Value::Integer(f));
                clauses.push(format!("m.ts >= ?{}", sql_params.len()));
            }
            if let Some(t) = to_ms {
                sql_params.push(rusqlite::types::Value::Integer(t));
                clauses.push(format!("m.ts <= ?{}", sql_params.len()));
            }
            if let Some(u) = min_urg {
                sql_params.push(rusqlite::types::Value::Integer(i64::from(u)));
                clauses.push(format!("m.urgency >= ?{}", sql_params.len()));
            }
            if let Some(sender_clause) = append_sender_predicate(&mut sql_params, "m.") {
                clauses.push(sender_clause);
            }
            for tok in &plain_tokens {
                sql_params.push(rusqlite::types::Value::Text((*tok).clone()));
                let idx = sql_params.len();
                clauses.push(format!(
                    "(INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                ));
            }
            let has_choseong = !choseong_tokens.is_empty();
            let sub_fetch_limit = safe_limit.saturating_add(ranked.len());
            let limit_clause = if !has_choseong && sql_can_filter_sender {
                sql_params.push(rusqlite::types::Value::Integer(sub_fetch_limit as i64));
                format!("\n                 LIMIT ?{}", sql_params.len())
            } else {
                String::new()
            };
            let sql = format!(
                "SELECT messages_fts.msg_id, m.ts, messages_fts.sender_name, messages_fts.text_norm
                 FROM hist.messages_fts
                 INNER JOIN hist.messages m
                   ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                 WHERE {}
                 ORDER BY m.ts DESC, m.msg_id DESC{limit_clause}",
                clauses.join(" AND "),
            );
            let mut stmt = conn.prepare(&sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
            while let Some(r) = rows.next()? {
                let mid: String = r.get(0)?;
                let ts: i64 = r.get(1)?;
                if has_choseong {
                    let sender_norm: String = r.get(2)?;
                    let text_norm: String = r.get(3)?;
                    let sender_cho = extract_korean_choseong(&sender_norm);
                    let text_cho = extract_korean_choseong(&text_norm);
                    let all_match = choseong_tokens.iter().all(|tok| {
                        text_norm.contains(tok.as_str())
                            || sender_norm.contains(tok.as_str())
                            || text_cho.contains(tok.as_str())
                            || sender_cho.contains(tok.as_str())
                    });
                    if !all_match {
                        continue;
                    }
                }
                if seen.insert(mid.clone()) {
                    ranked.push((ts, mid));
                    if sql_can_filter_sender && ranked.len() >= sub_fetch_limit {
                        break;
                    }
                }
            }
        }

        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));

        let mut results = Vec::new();
        for (_ts, mid) in ranked {
            if let Some(msg) = Self::get_message_with_conn(conn, cipher, tid, &mid)? {
                if matches_meta(&msg) {
                    results.push(msg);
                    if results.len() >= safe_limit {
                        break;
                    }
                }
            }
        }
        Ok(results)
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
        Self::search_thread_messages_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            query,
            sender_id,
            from_ts,
            to_ts,
            min_urgency,
            limit,
        )
    }
}
