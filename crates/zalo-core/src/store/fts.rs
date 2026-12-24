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

#[derive(Debug, serde::Serialize)]
pub struct ThreadSearchHit {
    pub msg_id: String,
    pub ts: i64,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ThreadSearchPass {
    Filters,
    Keyword,
    Substring,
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
    }

    pub(super) fn global_search(
        conn: &Connection,
        cipher: &DbCipher,
        query: &str,
        limit: usize,
        exclude_recalled: bool,
        preview_cancel: Option<&AtomicBool>,
    ) -> Result<Vec<MessageDto>> {
        let cancelled = || preview_cancel.is_some_and(|flag| flag.load(Ordering::Relaxed));
        let safe_limit = limit.clamp(1, 200);
        let clean = strip_vi_accents(query);
        let raw_tokens = tokenize_search_phrase(&clean);
        if raw_tokens.is_empty() {
            return Ok(Vec::new());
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
        let hidden_msg_filter_sql =
            "NOT EXISTS (SELECT 1 FROM main.threads t WHERE t.id = m.thread_id AND t.is_hidden != 0)";
        let recalled_filter_sql = if exclude_recalled {
            " AND m.is_recalled = 0"
        } else {
            ""
        };

        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut ranked: Vec<(i64, String, String)> = Vec::new();

        let fts_query = build_fts5_phrase_query(&raw_tokens);
        {
            let sql = format!(
                "WITH fts_sorted AS MATERIALIZED (
                    SELECT rowid AS rid, CAST(ts AS INTEGER) AS sort_ts
                    FROM hist.messages_fts
                    WHERE messages_fts MATCH ?1
                    ORDER BY sort_ts DESC, rid DESC
                 )
                 SELECT m.thread_id, m.msg_id, m.ts
                 FROM fts_sorted f
                 CROSS JOIN hist.messages m ON m.rowid = f.rid
                 INNER JOIN hist.messages_fts fv
                   ON fv.rowid = f.rid AND fv.thread_id = m.thread_id AND fv.msg_id = m.msg_id
                 WHERE (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                   AND {hidden_msg_filter_sql}{recalled_filter_sql}
                 LIMIT ?3"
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
            return Ok(Vec::new());
        }

        let needs_substring_scan = has_choseong_token
            || has_cjk_or_hangul_token
            || (ranked.len() < fetch_limit && (ranked.is_empty() || has_digit_token));
        if !raw_tokens.is_empty() && needs_substring_scan {
            if !has_choseong_token {
                let sql = format!(
                    "WITH sub_hits AS MATERIALIZED (
                        SELECT rowid AS rid, CAST(ts AS INTEGER) AS sort_ts
                        FROM hist.messages_fts
                        WHERE INSTR(text_norm, ?1) > 0 OR INSTR(sender_name, ?1) > 0
                        ORDER BY sort_ts DESC, rid DESC
                     )
                     SELECT m.thread_id, m.msg_id, m.ts
                     FROM sub_hits s
                     CROSS JOIN hist.messages m ON m.rowid = s.rid
                     INNER JOIN hist.messages_fts fv
                       ON fv.rowid = s.rid AND fv.thread_id = m.thread_id AND fv.msg_id = m.msg_id
                     WHERE (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?2)
                       AND {hidden_msg_filter_sql}{recalled_filter_sql}
                     LIMIT ?3"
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
                clauses.push(hidden_msg_filter_sql.to_string());
                if exclude_recalled {
                    clauses.push("m.is_recalled = 0".to_string());
                }
                let sql = format!(
                    "SELECT m.thread_id, m.msg_id, m.ts,
                            messages_fts.sender_name, messages_fts.text_norm
                     FROM hist.messages_fts
                     INNER JOIN hist.messages m
                       ON m.rowid = messages_fts.rowid
                      AND m.thread_id = messages_fts.thread_id
                      AND m.msg_id = messages_fts.msg_id
                     WHERE {}
                     ORDER BY m.ts DESC",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut rows = stmt.query(rusqlite::params_from_iter(sql_params))?;
                let mut matched_scan = 0usize;
                while let Some(r) = rows.next()? {
                    if cancelled() {
                        return Ok(Vec::new());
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
            return Ok(Vec::new());
        }

        ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.2.cmp(&a.2)));
        ranked.truncate(fetch_limit);

        let is_preview = preview_cancel.is_some();
        let mut results = Vec::with_capacity(ranked.len());
        for batch in ranked.chunks(32) {
            if cancelled() {
                return Ok(Vec::new());
            }
            let values = (0..batch.len())
                .map(|i| format!("({i}, ?, ?)"))
                .collect::<Vec<_>>()
                .join(",");
            let columns = if is_preview {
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
                 SELECT {columns}
                 FROM wanted w
                 INNER JOIN hist.messages m
                   ON m.thread_id = w.tid AND m.msg_id = w.mid
                 WHERE (m.ttl_ms <= 0 OR m.ts <= 0 OR m.ts + m.ttl_ms > ?)
                   AND {hidden_msg_filter_sql}{recalled_filter_sql}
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
                    return Ok(Vec::new());
                }
                if !is_preview {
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
            return Ok(Vec::new());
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
        let hits = Self::search_thread_hits_with_conn(
            conn, cipher, tid, query, sender_id, from_ts, to_ts, min_urgency, limit,
        )?;
        let mut messages = Vec::with_capacity(hits.len());
        for hit in hits {
            if let Some(msg) = Self::get_message_with_conn(conn, cipher, tid, &hit.msg_id)? {
                if !msg.is_recalled {
                    messages.push(msg);
                }
            }
        }
        Ok(messages)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn search_thread_hits_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        query: &str,
        sender_id: Option<&str>,
        from_ts: Option<i64>,
        to_ts: Option<i64>,
        min_urgency: Option<u8>,
        limit: usize,
    ) -> Result<Vec<ThreadSearchHit>> {
        use rusqlite::types::Value;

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

        let collect_cap = if has_explicit_accents {
            (safe_limit * 3).min(600)
        } else {
            safe_limit
        };
        let (choseong, plain): (Vec<_>, Vec<_>) = raw_tokens
            .iter()
            .partition(|token| is_korean_choseong_query(token));
        let mut seen = HashSet::new();
        let mut run = |pass: ThreadSearchPass, ranked: &mut Vec<(bool, ThreadSearchHit)>| -> Result<()> {
            let source = match pass {
                ThreadSearchPass::Filters => "hist.messages m",
                ThreadSearchPass::Keyword => "hist.messages_fts
                    CROSS JOIN hist.messages m ON m.rowid = messages_fts.rowid
                     AND m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id",
                ThreadSearchPass::Substring => "hist.messages m
                    CROSS JOIN hist.messages_fts ON messages_fts.rowid = m.rowid
                     AND m.thread_id = messages_fts.thread_id AND m.msg_id = messages_fts.msg_id",
            };
            let check_choseong = pass == ThreadSearchPass::Substring && !choseong.is_empty();
            let mut columns = String::from("m.msg_id, m.ts");
            if check_choseong {
                columns.push_str(", messages_fts.sender_name AS sender_norm, messages_fts.text_norm");
            }
            if !sql_can_filter_sender {
                columns.push_str(", m.sender_id");
            }
            if !sql_can_filter_sender || has_explicit_accents {
                columns.push_str(", m.sender_name");
            }
            if has_explicit_accents {
                columns.push_str(", m.text");
            }
            let mut sql = format!(
                "SELECT {columns} FROM {source}
                 WHERE m.thread_id = ?1 AND m.is_recalled = 0
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR m.ts + m.ttl_ms > ?2)"
            );
            let mut values = vec![Value::Text(tid.to_owned()), Value::Integer(now_ms)];
            if let Some(from) = from_ms {
                values.push(Value::Integer(from));
                sql.push_str(" AND m.ts >= ?");
            }
            if let Some(to) = to_ms {
                values.push(Value::Integer(to));
                sql.push_str(" AND m.ts <= ?");
            }
            if let Some(urgency) = min_urg {
                values.push(Value::Integer(i64::from(urgency)));
                sql.push_str(" AND m.urgency >= ?");
            }
            if sender_is_me {
                sql.push_str(" AND m.is_outgoing != 0");
            } else if let Some(sender) = sender_filter.filter(|_| page_encrypted) {
                values.push(Value::Text(sender.to_owned()));
                let idx = values.len();
                sql.push_str(&format!(
                    " AND (m.sender_id = ?{idx} OR m.sender_name = ?{idx} COLLATE NOCASE)"
                ));
            }
            match pass {
                ThreadSearchPass::Filters => {}
                ThreadSearchPass::Keyword => {
                    values.push(Value::Text(build_fts5_phrase_query(&raw_tokens)));
                    sql.push_str(" AND messages_fts MATCH ?");
                }
                ThreadSearchPass::Substring => {
                    let mut require_substring = |needle: &str| {
                        values.push(Value::Text(needle.to_owned()));
                        let idx = values.len();
                        sql.push_str(&format!(
                            " AND (INSTR(messages_fts.text_norm, ?{idx}) > 0 OR INSTR(messages_fts.sender_name, ?{idx}) > 0)"
                        ));
                    };
                    if check_choseong {
                        for token in &plain {
                            require_substring(token);
                        }
                    } else {
                        require_substring(&phrase_norm);
                    }
                }
            }
            sql.push_str(" ORDER BY m.ts DESC, m.msg_id DESC");
            let fetch_cap = collect_cap + ranked.len();
            if sql_can_filter_sender && !check_choseong {
                values.push(Value::Integer(fetch_cap as i64));
                sql.push_str(" LIMIT ?");
            }
            let mut stmt = conn.prepare_cached(&sql)?;
            let mut rows = stmt.query(rusqlite::params_from_iter(values))?;
            while let Some(row) = rows.next()? {
                let msg_id: String = row.get(0)?;
                if seen.contains(&msg_id) {
                    continue;
                }
                if check_choseong {
                    let sender: String = row.get("sender_norm")?;
                    let text: String = row.get("text_norm")?;
                    let sender_cho = extract_korean_choseong(&sender);
                    let text_cho = extract_korean_choseong(&text);
                    if !choseong.iter().all(|token| {
                        let token = token.as_str();
                        text.contains(token) || sender.contains(token)
                            || text_cho.contains(token) || sender_cho.contains(token)
                    }) {
                        continue;
                    }
                }
                let mut exact = false;
                if !sql_can_filter_sender || has_explicit_accents {
                    let aad = super::msg_aad(tid, &msg_id);
                    let read = |column: &str| cipher.decrypt_str(&aad, &row.get::<_, String>(column)?);
                    let name = read("sender_name")?;
                    if let Some(sender) = sender_filter.filter(|_| !sql_can_filter_sender) {
                        if !name.eq_ignore_ascii_case(sender) && read("sender_id")? != sender {
                            continue;
                        }
                    }
                    if has_explicit_accents {
                        exact = name.to_lowercase().contains(&accented_phrase_lower)
                            || read("text")?.to_lowercase().contains(&accented_phrase_lower);
                    }
                }
                seen.insert(msg_id.clone());
                ranked.push((exact, ThreadSearchHit { msg_id, ts: row.get(1)? }));
                if ranked.len() >= fetch_cap {
                    break;
                }
            }
            Ok(())
        };

        let mut ranked = Vec::new();
        if raw_tokens.is_empty() {
            run(ThreadSearchPass::Filters, &mut ranked)?;
        } else {
            run(ThreadSearchPass::Keyword, &mut ranked)?;
            if ranked.len() < collect_cap || !sql_can_filter_sender || !choseong.is_empty()
                || raw_tokens.iter().any(|token| contains_cjk_or_hangul(token))
            {
                run(ThreadSearchPass::Substring, &mut ranked)?;
            }
        }
        ranked.sort_by(|(a_exact, a), (b_exact, b)| {
            b_exact.cmp(a_exact)
                .then_with(|| b.ts.cmp(&a.ts))
                .then_with(|| b.msg_id.cmp(&a.msg_id))
        });
        ranked.truncate(safe_limit);
        if ranked.is_empty() {
            return Ok(Vec::new());
        }
        let values = (0..ranked.len())
            .map(|i| format!("({i}, ?)"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "WITH wanted(pos, mid) AS (VALUES {values})
             SELECT m.msg_id, m.ts FROM wanted w
             CROSS JOIN hist.messages m ON m.thread_id = ? AND m.msg_id = w.mid
             WHERE m.is_recalled = 0 AND (m.ttl_ms <= 0 OR m.ts <= 0 OR m.ts + m.ttl_ms > ?)
             ORDER BY w.pos"
        );
        let mut stmt = conn.prepare_cached(&sql)?;
        let mut params: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(ranked.len() + 2);
        for (_, hit) in &ranked {
            params.push(&hit.msg_id);
        }
        let now = super::current_store_now_ms();
        params.push(&tid);
        params.push(&now);
        let rows = stmt.query_map(params.as_slice(), |row| {
            Ok(ThreadSearchHit { msg_id: row.get(0)?, ts: row.get(1)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<Vec<_>>>()?)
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
