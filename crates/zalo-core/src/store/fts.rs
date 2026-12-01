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

        let is_cjk_or_hangul = contains_cjk_or_hangul(&clean);
        let has_choseong_token = raw_tokens.iter().any(|t| is_korean_choseong_query(t));

        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut ranked: Vec<(i64, String, String)> = Vec::new();

        // 1. Fast on-disk encrypted FTS5 prefix query for Latin/Vietnamese and word-initial hits.
        let fts_tokens: Vec<String> = raw_tokens.iter().map(|t| format!("\"{t}\"*")).collect();
        let fts_query = fts_tokens.join(" ");
        {
            let mut stmt = conn.prepare(
                "SELECT thread_id, msg_id, CAST(ts AS INTEGER)
                 FROM hist.messages_fts
                 WHERE messages_fts MATCH ?1
                 ORDER BY CAST(ts AS INTEGER) DESC LIMIT ?2",
            )?;
            let rows = stmt
                .query_map(params![fts_query, fts_fetch_limit_i64], |r| {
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

        // 2. Substring + Korean Choseong scan across persistent `hist.messages_fts` when query
        //    contains Hangul/CJK, contains Korean Choseong tokens, or FTS5 returned < limit.
        if is_cjk_or_hangul || has_choseong_token || ranked.len() < safe_limit {
            if !has_choseong_token {
                let mut clauses = Vec::with_capacity(raw_tokens.len());
                for idx in 1..=raw_tokens.len() {
                    clauses.push(format!(
                        "(INSTR(text_norm, ?{idx}) > 0 OR INSTR(sender_name, ?{idx}) > 0)"
                    ));
                }
                let limit_param = raw_tokens.len() + 1;
                let sql = format!(
                    "SELECT thread_id, msg_id, CAST(ts AS INTEGER)
                     FROM hist.messages_fts
                     WHERE {}
                     ORDER BY CAST(ts AS INTEGER) DESC LIMIT ?{limit_param}",
                    clauses.join(" AND ")
                );
                let mut stmt = conn.prepare(&sql)?;
                let mut sql_params: Vec<rusqlite::types::Value> = raw_tokens
                    .iter()
                    .map(|t| rusqlite::types::Value::Text(t.clone()))
                    .collect();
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
                    Vec::with_capacity(plain_tokens.len());
                let where_clause = if plain_tokens.is_empty() {
                    String::new()
                } else {
                    let mut clauses = Vec::with_capacity(plain_tokens.len());
                    for (i, tok) in plain_tokens.iter().enumerate() {
                        let idx = i + 1;
                        clauses.push(format!(
                            "(INSTR(text_norm, ?{idx}) > 0 OR INSTR(sender_name, ?{idx}) > 0)"
                        ));
                        sql_params.push(rusqlite::types::Value::Text((*tok).clone()));
                    }
                    format!("WHERE {}", clauses.join(" AND "))
                };
                let sql = format!(
                    "SELECT thread_id, msg_id, CAST(ts AS INTEGER), sender_name, text_norm
                     FROM hist.messages_fts
                     {where_clause}
                     ORDER BY CAST(ts AS INTEGER) DESC"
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
}
