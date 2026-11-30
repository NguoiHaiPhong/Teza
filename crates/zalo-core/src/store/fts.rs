use anyhow::Result;
use rusqlite::{params, Connection};
use std::collections::HashSet;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Mutex as StdMutex};

use super::{msg_aad, open_readonly_wal_connection, DbCipher, MessageStore};
use crate::chat::{
    contains_cjk_or_hangul, extract_korean_choseong, is_korean_choseong_query, strip_vi_accents,
    MessageDto,
};

const FTS_WARMUP_BATCH_SIZE: i64 = 500;
const FTS_FALLBACK_SCAN_LIMIT: i64 = 2_000;

/// Background warm-up lifecycle state for the in-memory FTS5 search index.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FtsWarmupStatus {
    Pending = 0,
    Warming = 1,
    Ready = 2,
}

struct FtsInner {
    conn: Connection,
    live_touched: HashSet<(String, String)>,
    deleted_threads: HashSet<String>,
}

pub(super) struct SharedFts {
    inner: StdMutex<FtsInner>,
    status: AtomicU8,
    cancel: AtomicBool,
}

impl SharedFts {
    pub(super) fn new() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        conn.execute_batch(
            "CREATE VIRTUAL TABLE messages_fts USING fts5(
                msg_id UNINDEXED,
                thread_id UNINDEXED,
                ts UNINDEXED,
                sender_name,
                text_norm
            );",
        )?;
        Ok(Self {
            inner: StdMutex::new(FtsInner {
                conn,
                live_touched: HashSet::new(),
                deleted_threads: HashSet::new(),
            }),
            status: AtomicU8::new(FtsWarmupStatus::Pending as u8),
            cancel: AtomicBool::new(false),
        })
    }

    pub(super) fn status(&self) -> FtsWarmupStatus {
        match self.status.load(Ordering::Acquire) {
            1 => FtsWarmupStatus::Warming,
            2 => FtsWarmupStatus::Ready,
            _ => FtsWarmupStatus::Pending,
        }
    }

    pub(super) fn is_ready(&self) -> bool {
        self.status() == FtsWarmupStatus::Ready
    }

    pub(super) fn is_cancelled(&self) -> bool {
        self.cancel.load(Ordering::Relaxed)
    }

    pub(super) fn cancel(&self) {
        self.cancel.store(true, Ordering::Relaxed);
    }

    pub(super) fn mark_ready(&self) {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        guard.live_touched.clear();
        guard.deleted_threads.clear();
        self.status
            .store(FtsWarmupStatus::Ready as u8, Ordering::Release);
    }

    pub(super) fn upsert_row(
        &self,
        thread_id: &str,
        msg_id: &str,
        ts: i64,
        sender_norm: &str,
        text_norm: &str,
    ) -> Result<()> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !self.is_ready() {
            guard
                .live_touched
                .insert((thread_id.to_string(), msg_id.to_string()));
        }
        let tx = guard.conn.unchecked_transaction()?;
        tx.execute(
            "DELETE FROM messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;
        tx.execute(
            "INSERT INTO messages_fts (msg_id, thread_id, ts, sender_name, text_norm) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![msg_id, thread_id, ts, sender_norm, text_norm],
        )?;
        tx.commit()?;
        Ok(())
    }

    pub(super) fn delete_row(&self, thread_id: &str, msg_id: &str) -> Result<()> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !self.is_ready() {
            guard
                .live_touched
                .insert((thread_id.to_string(), msg_id.to_string()));
        }
        guard.conn.execute(
            "DELETE FROM messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;
        Ok(())
    }

    pub(super) fn delete_thread(&self, thread_id: &str) -> Result<()> {
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        if !self.is_ready() {
            guard.deleted_threads.insert(thread_id.to_string());
        }
        guard.conn.execute(
            "DELETE FROM messages_fts WHERE thread_id = ?1",
            params![thread_id],
        )?;
        Ok(())
    }

    pub(super) fn apply_batch(
        &self,
        deletes: &[(String, Option<String>)],
        upserts: &[(String, String, i64, String, String)],
    ) -> Result<()> {
        if deletes.is_empty() && upserts.is_empty() {
            return Ok(());
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let track_live = !self.is_ready();
        if track_live {
            for (tid, mid_opt) in deletes {
                if let Some(mid) = mid_opt {
                    guard.live_touched.insert((tid.clone(), mid.clone()));
                } else {
                    guard.deleted_threads.insert(tid.clone());
                }
            }
            for (mid, tid, _, _, _) in upserts {
                guard.live_touched.insert((tid.clone(), mid.clone()));
            }
        }
        let tx = guard.conn.unchecked_transaction()?;
        for (tid, mid_opt) in deletes {
            if let Some(mid) = mid_opt {
                tx.execute(
                    "DELETE FROM messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
                    params![tid, mid],
                )?;
            } else {
                tx.execute(
                    "DELETE FROM messages_fts WHERE thread_id = ?1",
                    params![tid],
                )?;
            }
        }
        for (mid, tid, ts, sender_norm, text_norm) in upserts {
            tx.execute(
                "DELETE FROM messages_fts WHERE thread_id = ?1 AND msg_id = ?2",
                params![tid, mid],
            )?;
            tx.execute(
                "INSERT INTO messages_fts (msg_id, thread_id, ts, sender_name, text_norm) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![mid, tid, ts, sender_norm, text_norm],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    pub(super) fn insert_warmup_batch(&self, rows: &[(String, String, i64, String, String)]) -> Result<()> {
        if rows.is_empty() {
            return Ok(());
        }
        let mut guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let FtsInner {
            conn,
            live_touched,
            deleted_threads,
        } = &mut *guard;
        let tx = conn.unchecked_transaction()?;
        {
            let mut stmt = tx.prepare_cached(
                "INSERT INTO messages_fts (msg_id, thread_id, ts, sender_name, text_norm)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
            )?;
            for (tid, mid, ts, sender_norm, text_norm) in rows {
                if deleted_threads.contains(tid)
                    || live_touched.contains(&(tid.clone(), mid.clone()))
                {
                    continue;
                }
                stmt.execute(params![mid, tid, ts, sender_norm, text_norm])?;
            }
        }
        tx.commit()?;
        Ok(())
    }
}


impl MessageStore {
    /// Spawn a background thread that hydrates the in-memory FTS5 index in batches
    /// using an independent WAL read-only connection so neither the writer lock nor
    /// UI startup is blocked. Returns `true` if a new warm-up job was launched.
    pub fn spawn_background_fts_warmup(&self) -> bool {
        self.spawn_background_fts_warmup_delayed(std::time::Duration::ZERO)
    }

    /// Same as [`Self::spawn_background_fts_warmup`], but waits `initial_delay` (cancellable
    /// in 100ms increments) before scanning SQLite so the initial UI thread/history load gets
    /// uncontested CPU and disk I/O during cold startup.
    pub fn spawn_background_fts_warmup_delayed(&self, initial_delay: std::time::Duration) -> bool {
        if self
            .fts
            .status
            .compare_exchange(
                FtsWarmupStatus::Pending as u8,
                FtsWarmupStatus::Warming as u8,
                Ordering::AcqRel,
                Ordering::Acquire,
            )
            .is_err()
        {
            return false;
        }
        let Some(db_path) = self.db_path.clone() else {
            // In-memory store cannot open a separate file reader; build directly.
            let _ = self.rebuild_in_memory_fts();
            return true;
        };
        let cipher = Arc::clone(&self.cipher);
        let fts = Arc::clone(&self.fts);
        let spawn_res = std::thread::Builder::new()
            .name("teza-fts-warmup".into())
            .spawn(move || {
                if !initial_delay.is_zero() {
                    let step = std::time::Duration::from_millis(100);
                    let mut remaining = initial_delay;
                    while !remaining.is_zero() {
                        if fts.is_cancelled() {
                            return;
                        }
                        let nap = remaining.min(step);
                        std::thread::sleep(nap);
                        remaining = remaining.saturating_sub(nap);
                    }
                    if fts.is_cancelled() {
                        return;
                    }
                }
                if let Err(err) = Self::run_background_fts_warmup_loop(&db_path, &cipher, &fts) {
                    eprintln!("[teza][fts] Background FTS5 warm-up failed: {err}");
                    // Reset back to Pending only if not cancelled so a fallback or retry remains safe.
                    if !fts.is_cancelled() {
                        fts.status
                            .store(FtsWarmupStatus::Pending as u8, Ordering::Release);
                    }
                }
            });
        if spawn_res.is_err() {
            self.fts
                .status
                .store(FtsWarmupStatus::Pending as u8, Ordering::Release);
            return false;
        }
        true
    }

    fn run_background_fts_warmup_loop(
        db_path: &Path,
        cipher: &DbCipher,
        fts: &SharedFts,
    ) -> Result<()> {
        let reader_conn = open_readonly_wal_connection(db_path)?;
        let mut last_rowid: i64 = 0;
        let mut batch_plain: Vec<(String, String, i64, String, String)> =
            Vec::with_capacity(FTS_WARMUP_BATCH_SIZE as usize);

        loop {
            if fts.is_cancelled() {
                return Ok(());
            }
            batch_plain.clear();
            let mut next_last_rowid = last_rowid;
            let mut fetched = 0usize;
            {
                let mut stmt = reader_conn.prepare_cached(
                    "SELECT rowid, thread_id, msg_id, ts, sender_name, text
                     FROM messages
                     WHERE rowid > ?1
                     ORDER BY rowid ASC
                     LIMIT ?2",
                )?;
                let mut rows = stmt.query(params![last_rowid, FTS_WARMUP_BATCH_SIZE])?;
                while let Some(r) = rows.next()? {
                    let rowid: i64 = r.get(0)?;
                    let tid: String = r.get(1)?;
                    let mid: String = r.get(2)?;
                    let ts: i64 = r.get(3)?;
                    let enc_sender: String = r.get(4)?;
                    let enc_text: String = r.get(5)?;
                    next_last_rowid = rowid;
                    fetched += 1;
                    let aad = msg_aad(&tid, &mid);
                    let sender_name = cipher
                        .decrypt_or_legacy(&aad, &enc_sender)
                        .unwrap_or_default();
                    let text = cipher
                        .decrypt_or_legacy(&aad, &enc_text)
                        .unwrap_or_default();
                    batch_plain.push((
                        tid,
                        mid,
                        ts,
                        strip_vi_accents(&sender_name),
                        strip_vi_accents(&text),
                    ));
                }
            }
            if fetched == 0 {
                break;
            }
            if fts.is_cancelled() {
                return Ok(());
            }
            fts.insert_warmup_batch(&batch_plain)?;
            last_rowid = next_last_rowid;
            if (fetched as i64) < FTS_WARMUP_BATCH_SIZE {
                break;
            }
            std::thread::yield_now();
        }

        if !fts.is_cancelled() {
            fts.mark_ready();
        }
        Ok(())
    }


    pub(super) fn rebuild_in_memory_fts(&self) -> Result<()> {
        let mut stmt = self
            .conn
            .prepare("SELECT thread_id, msg_id, ts, sender_name, text FROM messages")?;
        let rows = stmt.query_map([], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, String>(4)?,
            ))
        })?;

        let mut plain_rows = Vec::new();
        for row in rows {
            let (tid, mid, ts, enc_sender, enc_text) = row?;
            let aad = msg_aad(&tid, &mid);
            let sender_name = self.cipher.decrypt_or_legacy(&aad, &enc_sender)?;
            let text = self.cipher.decrypt_or_legacy(&aad, &enc_text)?;
            plain_rows.push((
                mid,
                tid,
                ts,
                strip_vi_accents(&sender_name),
                strip_vi_accents(&text),
            ));
        }
        {
            let mut guard = self.fts.inner.lock().unwrap_or_else(|e| e.into_inner());
            let tx = guard.conn.unchecked_transaction()?;
            tx.execute("DELETE FROM messages_fts", [])?;
            {
                let mut ins = tx.prepare_cached(
                    "INSERT INTO messages_fts (msg_id, thread_id, ts, sender_name, text_norm) VALUES (?1, ?2, ?3, ?4, ?5)",
                )?;
                for (mid, tid, ts, sender_norm, text_norm) in plain_rows {
                    ins.execute(params![mid, tid, ts, sender_norm, text_norm])?;
                }
            }
            tx.commit()?;
            guard.live_touched.clear();
            guard.deleted_threads.clear();
        }
        self.fts
            .status
            .store(FtsWarmupStatus::Ready as u8, Ordering::Release);
        Ok(())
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

    fn search_messages_fallback_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        raw_tokens: &[String],
        has_choseong_token: bool,
        safe_limit: usize,
        hidden_threads: &HashSet<String>,
    ) -> Result<Vec<MessageDto>> {
        let mut stmt = conn.prepare(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE is_recalled = 0
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?1",
        )?;
        let mut rows = stmt.query(params![FTS_FALLBACK_SCAN_LIMIT])?;
        let mut results = Vec::with_capacity(safe_limit.min(64));
        while let Some(row) = rows.next()? {
            let dto = Self::decrypt_raw_message_tuple_with_cipher(cipher, row)?;
            if hidden_threads.contains(&dto.thread_id) {
                continue;
            }
            let sender_norm = strip_vi_accents(&dto.sender_name);
            let text_norm = strip_vi_accents(&dto.text);
            let matched = if !has_choseong_token {
                raw_tokens.iter().all(|tok| {
                    text_norm.contains(tok.as_str()) || sender_norm.contains(tok.as_str())
                })
            } else {
                let sender_cho = extract_korean_choseong(&sender_norm);
                let text_cho = extract_korean_choseong(&text_norm);
                raw_tokens.iter().all(|tok| {
                    if is_korean_choseong_query(tok) {
                        text_norm.contains(tok.as_str())
                            || sender_norm.contains(tok.as_str())
                            || text_cho.contains(tok.as_str())
                            || sender_cho.contains(tok.as_str())
                    } else {
                        text_norm.contains(tok.as_str()) || sender_norm.contains(tok.as_str())
                    }
                })
            };
            if matched {
                results.push(dto);
                if results.len() >= safe_limit {
                    break;
                }
            }
        }
        Ok(results)
    }

    pub(super) fn search_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        fts: &SharedFts,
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

        // If background FTS5 warm-up has not completed yet (e.g. Ctrl+K pressed during the
        // first 1-2s after startup), serve immediate results via lightweight WAL fallback scan.
        if !fts.is_ready() {
            return Self::search_messages_fallback_with_conn(
                conn,
                cipher,
                &raw_tokens,
                has_choseong_token,
                safe_limit,
                &hidden_threads,
            );
        }

        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut ranked: Vec<(i64, String, String)> = Vec::new();

        {
            let guard = fts.inner.lock().unwrap_or_else(|e| e.into_inner());
            let fts_conn = &guard.conn;

            // 1. Fast FTS5 prefix query for Latin/Vietnamese and word-initial hits.
            let fts_tokens: Vec<String> = raw_tokens.iter().map(|t| format!("\"{t}\"*")).collect();
            let fts_query = fts_tokens.join(" ");
            {
                let mut stmt = fts_conn.prepare(
                    "SELECT thread_id, msg_id, CAST(ts AS INTEGER)
                     FROM messages_fts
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

            // 2. Substring + Korean Choseong scan across in-memory `messages_fts` when query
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
                         FROM messages_fts
                         WHERE {}
                         ORDER BY CAST(ts AS INTEGER) DESC LIMIT ?{limit_param}",
                        clauses.join(" AND ")
                    );
                    let mut stmt = fts_conn.prepare(&sql)?;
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
                         FROM messages_fts
                         {where_clause}
                         ORDER BY CAST(ts AS INTEGER) DESC"
                    );
                    let mut stmt = fts_conn.prepare(&sql)?;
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

    /// Accent-insensitive full-text search across decrypted in-memory index (`Ctrl+K`),
    /// combining FTS5 prefix search with Hangul/CJK substring and Korean Choseong matching.
    pub fn search_messages(&self, query: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::search_messages_with_conn(&self.conn, &self.cipher, &self.fts, query, limit)
    }

}
