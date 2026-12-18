use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Transaction};
use std::collections::HashSet;
use std::sync::atomic::{AtomicBool, Ordering};

use super::{DbCipher, MessageStore};
use crate::chat::{
    contains_cjk_or_hangul, extract_korean_choseong, is_korean_choseong_query, strip_vi_accents,
    MessageDto,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtsWarmupStatus {
    Pending = 0,
    Warming = 1,
    Ready = 2,
}

fn tokenize_search_phrase(clean_query: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    for w in clean_query.split(|c: char| c.is_whitespace() || c == '"' || c.is_control()) {
        let trimmed = w.trim_matches(|c: char| !c.is_alphanumeric());
        if trimmed.is_empty() || !trimmed.chars().any(char::is_alphanumeric) {
            continue;
        }
        tokens.push(trimmed.to_string());
        if tokens.len() >= 32 {
            break;
        }
    }
    tokens
}

fn build_fts5_phrase_query(tokens: &[String]) -> String {
    if tokens.is_empty() {
        return String::new();
    }
    if tokens.len() == 1 {
        return format!("\"{}\"*", tokens[0]);
    }
    let last_idx = tokens.len() - 1;
    let mut parts = Vec::with_capacity(tokens.len());
    for (idx, tok) in tokens.iter().enumerate() {
        if idx == last_idx {
            parts.push(format!("\"{tok}\"*"));
        } else {
            parts.push(format!("\"{tok}\""));
        }
    }
    parts.join(" + ")
}

fn normalize_accented_phrase_lower(raw_query: &str) -> String {
    let mut parts: Vec<String> = Vec::new();
    for w in raw_query.split(|c: char| c.is_whitespace() || c == '"' || c.is_control()) {
        let trimmed = w.trim_matches(|c: char| !c.is_alphanumeric());
        if trimmed.is_empty() || !trimmed.chars().any(char::is_alphanumeric) {
            continue;
        }
        parts.push(trimmed.to_lowercase());
        if parts.len() >= 32 {
            break;
        }
    }
    parts.join(" ")
}

fn message_matches_exact_accented_phrase(msg: &MessageDto, accented_phrase_lower: &str) -> bool {
    if accented_phrase_lower.is_empty() {
        return false;
    }
    msg.text.to_lowercase().contains(accented_phrase_lower)
        || msg.sender_name.to_lowercase().contains(accented_phrase_lower)
}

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
    pub fn spawn_background_fts_warmup(&self) -> bool {
        false
    }

    pub fn spawn_background_fts_warmup_delayed(&self, _initial_delay: std::time::Duration) -> bool {
        false
    }

    pub(super) fn search_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        query: &str,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        Self::search_messages_with_conn_opts(conn, cipher, query, limit, false)
    }

    pub(super) fn search_messages_with_conn_opts(
        conn: &Connection,
        cipher: &DbCipher,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
    ) -> Result<Vec<MessageDto>> {
        Self::global_search(conn, cipher, query, limit, exclude_recalled, None)
            .map(|(hits, _)| hits)
    }

    pub(super) fn global_search(
        conn: &Connection,
        cipher: &DbCipher,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
        preview: Option<(&AtomicBool, usize)>,
    ) -> Result<(Vec<MessageDto>, usize)> {
        let cancelled = || preview.is_some_and(|(flag, _)| flag.load(Ordering::Relaxed));
        let safe_limit = limit.clamp(1, 200);
        let clean = strip_vi_accents(query);
        let raw_tokens = tokenize_search_phrase(&clean);
        if raw_tokens.is_empty() {
            return Ok((Vec::new(), 0));
        }

        let phrase_norm = raw_tokens.join(" ");
        let accented_phrase_lower = normalize_accented_phrase_lower(query);
        let has_explicit_accents =
            !accented_phrase_lower.is_empty() && accented_phrase_lower != phrase_norm;
        let fetch_limit = if has_explicit_accents {
            safe_limit.saturating_mul(3).clamp(safe_limit, 300)
        } else {
            safe_limit
        };
        let fetch_limit_i64 = fetch_limit as i64;

        let now_ms = super::current_store_now_ms();
        let has_choseong_token = raw_tokens.iter().any(|t| is_korean_choseong_query(t));
        let has_cjk_or_hangul_token = raw_tokens.iter().any(|t| contains_cjk_or_hangul(t));
        let has_digit_token = raw_tokens
            .iter()
            .any(|t| t.chars().any(|c| c.is_ascii_digit()));
        let hidden_filter_sql =
            "NOT EXISTS (SELECT 1 FROM main.threads t WHERE t.id = m.thread_id AND t.is_hidden != 0)";
        let recalled_filter_sql = if exclude_recalled {
            " AND m.is_recalled = 0"
        } else {
            ""
        };

        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut ranked: Vec<(i64, String, String)> = Vec::new();

        // Rank matches using only the FTS rowid and the original messages.
        // Check both logical IDs on the short list, not on every MATCH hit.
        // A stale rowid must never return the text of an unrelated message.
        let fts_query = build_fts5_phrase_query(&raw_tokens);
        {
            let sql = format!(
                "WITH hits AS MATERIALIZED (
                    SELECT m.rowid AS rid, m.thread_id, m.msg_id, m.ts
                    FROM hist.messages_fts
                    INNER JOIN hist.messages m ON m.rowid = messages_fts.rowid
                    WHERE messages_fts MATCH ?1
                      AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                      AND {hidden_filter_sql}{recalled_filter_sql}
                    ORDER BY m.ts DESC
                    LIMIT ?3
                 )
                 SELECT h.thread_id, h.msg_id, h.ts
                 FROM hits h
                 INNER JOIN hist.messages_fts f
                   ON f.rowid = h.rid AND f.thread_id = h.thread_id AND f.msg_id = h.msg_id
                 ORDER BY h.ts DESC"
            );
            let mut stmt = conn.prepare(&sql)?;
            let rows = stmt
                .query_map(params![fts_query, now_ms, fetch_limit_i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                    ))
                })?
                .collect::<std::result::Result<Vec<_>, _>>()?;
            for (tid, mid, ts) in rows {
                if seen.insert((tid.clone(), mid.clone())) {
                    ranked.push((ts, tid, mid));
                }
            }
        }

        if cancelled() {
            return Ok((Vec::new(), 0));
        }
        let needs_substring_scan = has_choseong_token
            || has_cjk_or_hangul_token
            || (ranked.len() < fetch_limit && (ranked.is_empty() || has_digit_token));
        if !raw_tokens.is_empty() && needs_substring_scan {
            if !has_choseong_token {
                let mut clauses = Vec::with_capacity(4);
                clauses.push(
                    "(INSTR(messages_fts.text_norm, ?1) > 0 OR INSTR(messages_fts.sender_name, ?1) > 0)"
                        .to_string(),
                );
                clauses.push("(m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)".to_string());
                clauses.push(hidden_filter_sql.to_string());
                if exclude_recalled {
                    clauses.push("m.is_recalled = 0".to_string());
                }
                let sql = format!(
                    "SELECT messages_fts.thread_id, messages_fts.msg_id, m.ts
                     FROM hist.messages_fts
                     INNER JOIN hist.messages m
                       ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                     WHERE {}
                     ORDER BY m.ts DESC
                     LIMIT ?3",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let rows = stmt
                    .query_map(params![phrase_norm, now_ms, fetch_limit_i64], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, i64>(2)?,
                        ))
                    })?
                    .collect::<std::result::Result<Vec<_>, _>>()?;
                for (tid, mid, ts) in rows {
                    if seen.insert((tid.clone(), mid.clone())) {
                        ranked.push((ts, tid, mid));
                    }
                }
            } else {
                let (choseong_tokens, plain_tokens): (Vec<&String>, Vec<&String>) =
                    raw_tokens.iter().partition(|t| is_korean_choseong_query(t));
                let mut sql_params: Vec<rusqlite::types::Value> =
                    Vec::with_capacity(plain_tokens.len() + 1);
                let mut clauses = Vec::with_capacity(plain_tokens.len() + 3);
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
                clauses.push(hidden_filter_sql.to_string());
                if exclude_recalled {
                    clauses.push("m.is_recalled = 0".to_string());
                }
                let sql = format!(
                    "SELECT messages_fts.thread_id, messages_fts.msg_id, m.ts,
                            messages_fts.sender_name, messages_fts.text_norm
                     FROM hist.messages_fts
                     INNER JOIN hist.messages m
                       ON m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id
                     WHERE {}
                     ORDER BY m.ts DESC",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                let mut matched_scan = 0usize;
                while let Some(r) = rows.next()? {
                    if cancelled() {
                        return Ok((Vec::new(), 0));
                    }
                    let tid: String = r.get(0)?;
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
                        if matched_scan >= fetch_limit {
                            break;
                        }
                    }
                }
            }
        }

        if cancelled() {
            return Ok((Vec::new(), 0));
        }
        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.2.cmp(&a.2)));
        ranked.truncate(fetch_limit);
        let total = ranked.len().min(safe_limit);
        let page_size = preview.map_or(safe_limit, |(_, n)| n.clamp(1, safe_limit));
        // Accented queries must rerank the same candidate set on every page.
        if !has_explicit_accents {
            ranked.truncate(page_size);
        }

        // Keep FTS ranking and logical IDs. Bound SQL parameters and cancellation
        // latency even on older SQLite builds and for accent-expanded searches.
        let mut results = Vec::with_capacity(ranked.len());
        for batch in ranked.chunks(32) {
            if cancelled() {
                return Ok((Vec::new(), 0));
            }
            let values = (0..batch.len())
                .map(|i| format!("({i}, ?, ?)"))
                .collect::<Vec<_>>()
                .join(",");
            let columns = if preview.is_some() {
                "m.msg_id, m.thread_id, m.sender_name, m.text, m.ts, m.is_recalled,
                 m.attachment_url, m.attachment_name, m.quote_json"
            } else {
                "m.msg_id, m.thread_id, m.sender_id, m.sender_name, m.text, m.msg_type, m.ts,
                 m.is_outgoing, m.is_recalled, m.is_pinned, m.quote_json, m.reactions_json,
                 m.attachment_url, m.attachment_name, m.cli_msg_id, m.mentions_json, m.group_layout_id,
                 m.urgency, m.duration_ms, m.thumb_url, m.reaction_actors_json, m.text_styles_json, m.ttl_ms"
            };
            let sql = format!(
                "WITH wanted(pos, tid, mid) AS (VALUES {values})
                 SELECT {columns} FROM wanted w JOIN hist.messages m
                   ON m.thread_id = w.tid AND m.msg_id = w.mid
                 WHERE (m.ttl_ms <= 0 OR m.ts <= 0 OR m.ts + m.ttl_ms > ?)
                   AND {hidden_filter_sql}{recalled_filter_sql}
                 ORDER BY w.pos"
            );
            let now = super::current_store_now_ms();
            let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(batch.len() * 2 + 1);
            for (_, tid, mid) in batch {
                params.push(tid);
                params.push(mid);
            }
            params.push(&now);
            let mut stmt = conn.prepare_cached(&sql)?;
            let mut rows = stmt.query(params.as_slice())?;
            while let Some(row) = rows.next()? {
                if cancelled() {
                    return Ok((Vec::new(), 0));
                }
                if preview.is_none() {
                    results.push(Self::decrypt_raw_message_tuple_with_cipher(cipher, row)?);
                    continue;
                }
                let msg_id: String = row.get(0)?;
                let thread_id: String = row.get(1)?;
                let aad = super::msg_aad(&thread_id, &msg_id);
                let mut msg = MessageDto {
                    msg_id,
                    thread_id,
                    sender_name: cipher.decrypt_str(&aad, &row.get::<_, String>(2)?)?,
                    text: cipher.decrypt_str(&aad, &row.get::<_, String>(3)?)?,
                    ts: row.get(4)?,
                    is_recalled: row.get(5)?,
                    ..Default::default()
                };
                // The UI needs these only to distinguish a recalled tombstone.
                if msg.is_recalled {
                    msg.attachment_url = cipher.decrypt_opt(&aad, row.get(6)?)?;
                    msg.attachment_name = cipher.decrypt_opt(&aad, row.get(7)?)?;
                    msg.quote = cipher
                        .decrypt_opt(&aad, row.get(8)?)?
                        .and_then(|raw| serde_json::from_str(&raw).ok());
                }
                results.push(msg);
            }
        }
        if cancelled() {
            return Ok((Vec::new(), 0));
        }
        if has_explicit_accents {
            results.sort_by(|a, b| {
                let a_exact = message_matches_exact_accented_phrase(a, &accented_phrase_lower);
                let b_exact = message_matches_exact_accented_phrase(b, &accented_phrase_lower);
                b_exact
                    .cmp(&a_exact)
                    .then_with(|| b.ts.cmp(&a.ts))
                    .then_with(|| b.msg_id.cmp(&a.msg_id))
            });
        }
        results.truncate(page_size);
        Ok((results, total))
    }

    pub fn search_messages(&self, query: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::search_messages_with_conn_opts(&self.conn, &self.cipher, query, limit, false)
    }

    pub fn search_messages_with_options(
        &self,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
    ) -> Result<Vec<MessageDto>> {
        Self::search_messages_with_conn_opts(
            &self.conn,
            &self.cipher,
            query,
            limit,
            exclude_recalled,
        )
    }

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
        let raw_tokens = tokenize_search_phrase(&clean);
        let phrase_norm = raw_tokens.join(" ");
        let accented_phrase_lower = normalize_accented_phrase_lower(query);
        let has_explicit_accents =
            !accented_phrase_lower.is_empty() && accented_phrase_lower != phrase_norm;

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

        let mut seen: HashSet<String> = HashSet::new();
        let mut ranked: Vec<(i64, String)> = Vec::new();

        let fts_query = build_fts5_phrase_query(&raw_tokens);
        {
            let mut sql = String::from(
                "SELECT m.msg_id, m.ts
                 FROM hist.messages_fts
                 INNER JOIN hist.messages m ON m.rowid = messages_fts.rowid
                 WHERE messages_fts MATCH ?1
                   AND m.thread_id = ?2
                   AND messages_fts.thread_id = m.thread_id
                   AND messages_fts.msg_id = m.msg_id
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
            let has_choseong = !choseong_tokens.is_empty();
            if has_choseong {
                for tok in &plain_tokens {
                    sql_params.push(rusqlite::types::Value::Text((*tok).clone()));
                    let idx = sql_params.len();
                    clauses.push(format!(
                        "(INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                    ));
                }
            } else {
                sql_params.push(rusqlite::types::Value::Text(phrase_norm.clone()));
                let idx = sql_params.len();
                clauses.push(format!(
                    "(INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                ));
            }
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
        let collect_cap = if has_explicit_accents {
            safe_limit.saturating_mul(3).clamp(safe_limit, 600)
        } else {
            safe_limit
        };
        for (_ts, mid) in ranked {
            if let Some(msg) = Self::get_message_with_conn(conn, cipher, tid, &mid)? {
                if matches_meta(&msg) {
                    results.push(msg);
                    if results.len() >= collect_cap {
                        break;
                    }
                }
            }
        }
        if has_explicit_accents {
            results.sort_by(|a, b| {
                let a_exact = message_matches_exact_accented_phrase(a, &accented_phrase_lower);
                let b_exact = message_matches_exact_accented_phrase(b, &accented_phrase_lower);
                b_exact
                    .cmp(&a_exact)
                    .then_with(|| b.ts.cmp(&a.ts))
                    .then_with(|| b.msg_id.cmp(&a.msg_id))
            });
            results.truncate(safe_limit);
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
