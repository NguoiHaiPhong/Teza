//! Live Bot event runner: profile dirty listener, per-thread message debouncing,
//! Human Takeover detection, Auto/Copilot execution, and reply dispatch via worker pipe.
use serde::Deserialize;
use serde_json::Value;
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use zalo_core::ai::AiCancelToken;

use crate::parallel::{self, Query};
use crate::AppState;

use super::guard::{detect_handoff_keyword, evaluate_trigger, message_mentions_bot, TriggerDecision};
use super::knowledge::{format_knowledge_hits_for_prompt, search_knowledge_dir};
use super::memory::{
    build_memory_context, now_ms, update_contact_observation, update_topic_observation,
};
use super::ocr_helper::extract_ocr_text_from_data_url;
use super::prompt::{
    bot_session_slug, build_bot_system_prompt, contains_ai_self_disclosure, invoke_sandboxed_ai,
    parse_bot_decision, select_role, should_use_smart_model, split_reply_bubbles,
};
use super::storage::save_activity;
use super::types::{
    BotActivityEntry, BotHandoffAlert, BotPendingDraft, BotReplyMode, BotRoleKind,
};
use super::web_search::{format_web_hits_for_prompt, needs_web_search, search_web_snippets};
use super::BotManager;

/// Inspect the bot profile's snapshot after a `DIRTY` signal and schedule debounced replies
/// for any threads with new unread incoming messages.
pub(crate) async fn handle_profile_dirty(app: AppHandle, slot: String) {
    let state = app.state::<AppState>();
    if crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked).is_err() {
        return;
    }
    let mgr = app.state::<BotManager>();
    let ticket = *mgr.generation.read().await;
    if mgr.permit(ticket, &slot).await.is_none() { return; }
    let Ok(list_val) = parallel::query_profile_internal(&app, &slot, Query::List).await else {
        return;
    };
    let epoch = list_val.get("epoch").and_then(Value::as_u64).unwrap_or(0);
    let Some(rows) = list_val.get("rows").and_then(Value::as_array) else {
        return;
    };

    let Some(_lease) = mgr.permit(ticket, &slot).await else { return; };
    let started = mgr.activated_at.load(std::sync::atomic::Ordering::Acquire);
    let delay = mgr.config.lock().await.debounce_secs;
    let mut baseline = mgr.seen_thread_ts.lock().await;
    let mut pending = mgr.debounce_seq.lock().await;
    for row in rows {
        let (Some(id),Some(ts)) = (row["id"].as_str(), row["ts"].as_i64()) else { continue };
        let Some((after, latest)) = advance(&mut baseline, &mut pending, id, ts, started) else {
            continue;
        };
        let turn = Turn {
            ticket, epoch, slot: slot.clone(), thread_id: id.into(),
            thread_title: row["title"].as_str().unwrap_or(id).into(),
            kind: row["kind"].as_str().unwrap_or("direct").into(),
            after,
            latest,
        };
        schedule(app.clone(), turn, delay);
    }
}

// Keep the lower bound of the whole burst. Never acknowledge work by slicing
// the list of changed rows. Concurrency is capped only when a worker starts.
fn advance(
    seen: &mut std::collections::HashMap<String, i64>,
    pending: &mut std::collections::HashMap<String, (i64, i64)>,
    id: &str, ts: i64, started: i64,
) -> Option<(i64, i64)> {
    let prior = seen.entry(id.into()).or_insert(started.saturating_sub(1));
    if ts <= *prior { return None; }
    let span = pending.entry(id.into()).or_insert((*prior, ts));
    span.1 = ts;
    *prior = ts;
    Some(*span)
}

struct Turn {
    ticket: u64,
    slot: String,
    epoch: u64,
    thread_id: String,
    thread_title: String,
    kind: String,
    after: i64,
    latest: i64,
}

fn schedule(app: AppHandle, turn: Turn, delay: u64) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(delay)).await;
        let mgr = app.state::<BotManager>();
        let lane = {
            let Some(_lease) = mgr.permit(turn.ticket, &turn.slot).await else { return; };
            mgr.lanes.lock().await.entry(turn.thread_id.clone()).or_default().clone()
        };
        let _serial = lane.lock().await;
        let Ok(_slot) = mgr.turn_slots.acquire().await else { return; };
        {
            let Some(_lease) = mgr.permit(turn.ticket, &turn.slot).await else { return; };
            let mut pending = mgr.debounce_seq.lock().await;
            if pending.get(&turn.thread_id).map(|p| p.1) != Some(turn.latest) { return; }
            pending.remove(&turn.thread_id);
        }
        process_thread_turn(app.clone(),turn).await;
    });
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParallelPageMsg {
    ts: i64,
    id: String,
    outgoing: bool,
    sender: String,
    #[serde(default)]
    sender_id: String,
    text: String,
    recalled: bool,
    #[serde(rename = "type")]
    msg_type: String,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    quote: Option<Value>,
}

const MAX_OCR_CACHE_ENTRIES: usize = 200;
const RECENT_PHOTO_SCAN_WINDOW: usize = 15;
const MAX_RECENT_PHOTOS_IN_HISTORY: usize = 3;
const MAX_FRESH_OCR_PER_TURN: usize = 2;

fn is_photo_msg_type(msg_type: &str) -> bool {
    let mt = msg_type.trim().to_ascii_lowercase();
    mt.contains("photo")
        || mt.contains("image")
        || matches!(mt.as_str(), "2" | "11" | "32" | "chat.doodle" | "5" | "37")
}

fn is_generic_photo_placeholder(text: &str) -> bool {
    matches!(
        text.trim().to_lowercase().as_str(),
        "" | "[ảnh]" | "[hình ảnh]" | "[photo]" | "[image]"
    )
}

// Prefer the original in this page, then the same thread's local lookup.
// A visible snapshot alone never authorizes a media fetch.
fn verify_quotes(msgs: &mut [ParallelPageMsg], blocked: &[String]) {
    for i in 0..msgs.len() {
        let Some(snapshot) = msgs[i].quote.take() else {
            continue;
        };
        let Some(id) = snapshot.get("msgId").and_then(Value::as_str) else {
            continue;
        };
        if id.trim().is_empty() {
            continue;
        }
        let Some(source) = msgs[..i].iter().find(|m| m.id == id) else {
            msgs[i].quote = off_page_quote(&snapshot, blocked);
            continue;
        };
        if source.recalled
            || (!source.outgoing && source.sender_id.trim().is_empty())
            || blocked.contains(&source.sender_id)
        {
            continue;
        }
        let name = if source.outgoing && source.sender.is_empty() {
            snapshot
                .get("sender")
                .and_then(Value::as_str)
                .unwrap_or_default()
        } else {
            &source.sender
        };
        msgs[i].quote = Some(serde_json::json!({
            "msgId": id, "sender": name, "text": source.text,
            "photo": is_photo_msg_type(&source.msg_type),
        }));
    }
}

fn off_page_quote(snapshot: &Value, blocked: &[String]) -> Option<Value> {
    let id = snapshot.get("msgId")?.as_str()?;
    if let Some(source) = snapshot.get("source").filter(|s| s.is_object()) {
        let sender = source["senderId"].as_str()?;
        if blocked.iter().any(|s| s == sender)
            || (!blocked.is_empty() && sender.trim().is_empty() && source["outgoing"] != true)
        {
            return None;
        }
        return Some(serde_json::json!({
            "msgId": id, "sender": source["sender"], "text": source["text"],
            "photo": is_photo_msg_type(source["type"].as_str()?),
        }));
    }
    // Missing originals may have a valid, visible text snippet from Zalo.
    // Do not trust thumbnail URLs or cached OCR to reconstruct missing content.
    let text = snapshot["text"].as_str()?.trim();
    if !blocked.is_empty() || is_generic_photo_placeholder(text) {
        return None;
    }
    Some(serde_json::json!({
        "sender": snapshot["sender"], "text": text, "photo": false,
    }))
}

fn cache_recognized(
    cache: &mut HashMap<String, String>,
    key: String,
    result: Option<String>,
) -> Option<String> {
    let text = result.filter(|s| !s.trim().is_empty())?;
    if cache.len() >= MAX_OCR_CACHE_ENTRIES {
        cache.clear();
    }
    cache.insert(key, text.clone());
    Some(text)
}

fn preferred_ocr<'a>(ids: &[String], texts: &'a HashMap<String, String>) -> &'a str {
    ids.iter()
        .find_map(|id| texts.get(id))
        .map(String::as_str)
        .unwrap_or_default()
}

fn collect_recent_photo_ids(
    msgs: &[&ParallelPageMsg],
    new_incoming: &[&ParallelPageMsg],
) -> Vec<String> {
    let mut ids: Vec<String> = Vec::new();
    let mut push_unique = |id: &str| {
        let clean = id.trim();
        if !clean.is_empty() && !ids.iter().any(|existing| existing == clean) {
            ids.push(clean.to_string());
        }
    };
    // 1. Photos directly inside the newest trigger batch.
    for m in new_incoming.iter().rev() {
        if is_photo_msg_type(&m.msg_type) {
            push_unique(&m.id);
        }
    }
    // 2. Quoted photo explicitly replied to by the newest trigger batch.
    for m in new_incoming.iter().rev() {
        if let Some(q) = &m.quote {
            if let Some(qid) = q.get("msgId").and_then(Value::as_str) {
                let referenced_is_photo = msgs
                    .iter()
                    .any(|hm| hm.id == qid && is_photo_msg_type(&hm.msg_type));
                if referenced_is_photo || q["photo"] == true {
                    push_unique(qid);
                }
            }
        }
    }
    // 3. Up to MAX_RECENT_PHOTOS_IN_HISTORY most recent photos in the last 15 history messages.
    let mut history_photos = 0usize;
    for m in msgs.iter().rev().take(RECENT_PHOTO_SCAN_WINDOW) {
        if is_photo_msg_type(&m.msg_type) {
            push_unique(&m.id);
            history_photos += 1;
            if history_photos >= MAX_RECENT_PHOTOS_IN_HISTORY {
                break;
            }
        }
    }
    ids
}

fn format_quote_prefix(quote: Option<&Value>, photo_ocr: &HashMap<String, String>) -> String {
    let Some(q) = quote else {
        return String::new();
    };
    let sender = q
        .get("sender")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let raw_text = q
        .get("text")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let q_ocr = q
        .get("msgId")
        .and_then(Value::as_str)
        .and_then(|id| photo_ocr.get(id))
        .map(|s| s.trim());
    let snippet: String = if !is_generic_photo_placeholder(raw_text) {
        raw_text.replace('\n', " ").chars().take(120).collect()
    } else if let Some(ocr) = q_ocr.filter(|s| !s.is_empty()) {
        format!(
            "Ảnh: {}",
            ocr.replace('\n', " ").chars().take(160).collect::<String>()
        )
    } else if q.get("photo").and_then(Value::as_bool) == Some(true) {
        "Ảnh".to_string()
    } else {
        String::new()
    };
    if sender.is_empty() && snippet.is_empty() {
        return String::new();
    }
    if snippet.is_empty() {
        format!("[trả lời {sender}] ")
    } else if sender.is_empty() {
        format!("[trả lời: \"{snippet}\"] ")
    } else {
        format!("[trả lời {sender}: \"{snippet}\"] ")
    }
}

fn format_history_line(
    m: &ParallelPageMsg,
    bot_name: &str,
    photo_ocr: &HashMap<String, String>,
) -> Option<String> {
    if m.recalled {
        return None;
    }
    let who = if m.outgoing {
        if bot_name.is_empty() {
            "Mình"
        } else {
            bot_name
        }
    } else {
        m.sender.as_str()
    };
    let quote_prefix = format_quote_prefix(m.quote.as_ref(), photo_ocr);
    let body = if is_photo_msg_type(&m.msg_type) {
        let caption = if is_generic_photo_placeholder(&m.text) {
            String::new()
        } else {
            m.text.trim().replace('\n', " ").chars().take(200).collect()
        };
        match photo_ocr.get(&m.id).map(|s| s.trim()).filter(|s| !s.is_empty()) {
            Some(ocr) => {
                let ocr_clean: String = ocr.replace('\n', " ").chars().take(600).collect();
                if caption.is_empty() {
                    format!("[Gửi ảnh — chữ đọc từ ảnh: \"{ocr_clean}\"]")
                } else {
                    format!("{caption} [Chữ đọc từ ảnh: \"{ocr_clean}\"]")
                }
            }
            None => {
                if caption.is_empty() {
                    "[Gửi 1 ảnh]".to_string()
                } else {
                    format!("{caption} [Kèm 1 ảnh]")
                }
            }
        }
    } else if !m.text.trim().is_empty() {
        m.text.trim().replace('\n', " ").chars().take(260).collect()
    } else {
        let file = m.file.as_deref().map(str::trim).filter(|s| !s.is_empty())?;
        format!("[Gửi tệp: {}]", file.chars().take(120).collect::<String>())
    };
    Some(format!("{who}: {quote_prefix}{body}"))
}

fn incoming_batch<'a>(
    msgs: &'a [ParallelPageMsg],
    after: i64,
    latest: i64,
    handled: Option<&str>,
    is_group: bool,
    bot_name: &str,
) -> Vec<&'a ParallelPageMsg> {
    let Some(last) = msgs.last() else { return Vec::new(); };
    if last.ts != latest { return Vec::new(); }
    let mut default_batch: Vec<_> = msgs.iter().rev().take_while(|m| {
        m.ts > after && !m.outgoing && !m.recalled && m.sender_id == last.sender_id
            && handled != Some(m.id.as_str())
    }).collect();
    default_batch.reverse();
    if !is_group || bot_name.trim().is_empty() {
        return default_batch;
    }
    let addresses_bot = |m: &ParallelPageMsg| -> bool {
        message_mentions_bot(&m.text, bot_name)
            || m.quote
                .as_ref()
                .and_then(|q| q.get("sender"))
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case(bot_name))
    };
    if default_batch.iter().any(|m| addresses_bot(m)) {
        return default_batch;
    }
    // Preserve an @mention / reply to the Bot in a group debounce window even if
    // another member posted a brief follow-up ("ok") right after it.
    let window: Vec<_> = msgs
        .iter()
        .rev()
        .take_while(|m| m.ts > after && !m.outgoing && !m.recalled && handled != Some(m.id.as_str()))
        .collect();
    if let Some(addressed) = window.iter().find(|m| addresses_bot(m)) {
        let sid = &addressed.sender_id;
        let mut targeted: Vec<_> = window
            .into_iter()
            .filter(|m| &m.sender_id == sid)
            .collect();
        targeted.reverse();
        return targeted;
    }
    default_batch
}

async fn process_thread_turn(app: AppHandle, turn: Turn) {
    let Turn { ticket, epoch, slot, thread_id, thread_title, kind, after, latest } = turn;
    let started = Instant::now();
    let mgr = app.state::<BotManager>();
    let state = app.state::<AppState>();
    let Some(lease) = mgr.permit(ticket, &slot).await else { return; };
    let cfg = mgr.config.lock().await.clone();
    drop(lease);

    let Ok(page_val) = parallel::query_profile_internal(
        &app,
        &slot,
        Query::Page {
            epoch,
            thread: thread_id.clone(),
            before: None,
            local_only: true,
        },
    )
    .await
    else {
        return;
    };

    let mut msgs: Vec<ParallelPageMsg> = page_val
        .get("messages")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    if msgs.is_empty() {
        return;
    }

    let Some(lease) = mgr.permit(ticket, &slot).await else { return; };
    let now = now_ms();
    // Human Takeover check: if the latest message is outgoing and NOT sent by the bot, pause this thread.
    if let Some(last) = msgs.last() {
        if last.outgoing {
            let mut guard = mgr.guard.lock().await;
            if !guard.is_bot_sent_id(&last.id) {
                guard.mark_human_takeover(&thread_id, cfg.human_takeover_mins, now);
                drop(guard);
                mgr.push_activity(
                    &app,
                    &slot,
                    BotActivityEntry {
                        id: format!("act-{now}"),
                        ts: now,
                        thread_id: thread_id.clone(),
                        thread_title,
                        sender_name: "Chủ tài khoản".into(),
                        role_name: "-".into(),
                        action: "human_takeover".into(),
                        status: "paused".into(),
                        preview: format!(
                            "Tạm nghỉ {} phút do chủ nhân vừa trả lời tay",
                            cfg.human_takeover_mins
                        ),
                        detail: String::new(),
                        latency_ms: 0,
                    },
                )
                .await;
            }
            return;
        }
    }

    verify_quotes(&mut msgs, &cfg.blacklist_sender_ids);
    let bot_name_hint = cfg.bot_name.trim();
    let last_handled_id = mgr.last_handled_msg_id.lock().await.get(&thread_id).cloned();
    let new_incoming = incoming_batch(
        &msgs,
        after,
        latest,
        last_handled_id.as_deref(),
        kind == "group",
        bot_name_hint,
    );
    if new_incoming.is_empty() {
        return;
    }
    let trigger_tail_id = msgs.last().map(|m| m.id.clone()).unwrap_or_default();

    let latest_msg = *new_incoming.last().unwrap();
    if kind == "group" && latest_msg.sender_id.is_empty() { return; }
    if msgs.iter().rev().take_while(|m| m.ts > after)
        .any(|m| m.outgoing && !m.recalled) {
        let mut guard = mgr.guard.lock().await;
        if msgs.iter().rev().take_while(|m| m.ts > after)
            .any(|m| m.outgoing && !m.recalled && !guard.is_bot_sent_id(&m.id)) {
            guard.mark_human_takeover(&thread_id, cfg.human_takeover_mins, now);
            return;
        }
    }
    mgr.last_handled_msg_id
        .lock()
        .await
        .insert(thread_id.clone(), trigger_tail_id.clone());

    let combined_text: String = new_incoming
        .iter()
        .map(|m| m.text.trim())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let sender_id = if !latest_msg.sender_id.trim().is_empty() {
        latest_msg.sender_id.clone()
    } else {
        thread_id.clone()
    };
    let sender_name = if latest_msg.sender.trim().is_empty() {
        thread_title.clone()
    } else {
        latest_msg.sender.clone()
    };

    let bot_name = cfg.bot_name.trim().to_string();
    let mentioned = message_mentions_bot(&combined_text, &bot_name);
    let replied_to_bot = !bot_name.is_empty()
        && new_incoming.iter().any(|m| {
            m.quote
                .as_ref()
                .and_then(|q| q.get("sender"))
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case(&bot_name))
        });

    let decision = {
        let mut guard = mgr.guard.lock().await;
        evaluate_trigger(
            &cfg,
            &mut guard,
            &thread_id,
            &sender_id,
            kind == "group",
            kind == "cloud",
            &combined_text,
            mentioned,
            replied_to_bot,
            now,
        )
    };
    let TriggerDecision::Allow {
        role_id,
        reply_mode,
        needs_smart_gate,
    } = decision
    else {
        return;
    };

    let role = select_role(&cfg, &role_id).clone();
    let custom_note = cfg
        .thread_rules
        .get(&thread_id)
        .map(|r| r.custom_note.clone())
        .unwrap_or_default();

    let msgs: Vec<_> = msgs.iter().filter(|m| {
        !m.recalled && !cfg.blacklist_sender_ids.contains(&m.sender_id)
    }).collect();

    // Immediate keyword handoff check
    if let Some(kw) = detect_handoff_keyword(&combined_text, &role) {
        let reason = format!("Từ khóa yêu cầu người thật: {kw}");
        mgr.push_handoff(&app, &thread_id, &thread_title, &sender_name, &reason, &combined_text)
            .await;
        return;
    }

    let cancel = AiCancelToken::new();
    let turn_id = bot_session_slug(cfg.ai_owner(), &slot, &thread_id);
    mgr.active_cancels
        .lock()
        .await
        .insert(turn_id.clone(), cancel.clone());
    let _ = app.emit_to("main", "teza://bot-status", &slot);

    drop(lease);
    // Phase 3: Optional Image OCR on newest incoming photos AND recent context/quoted photos
    // (cached per message ID on BotManager so follow-up messages referencing earlier photos see them instantly).
    let mut photo_ocr_map: HashMap<String, String> = HashMap::new();
    let mut trigger_ocr_text = String::new();
    let mut candidate_ids = Vec::new();
    if role.allow_image_ocr {
        candidate_ids = collect_recent_photo_ids(&msgs, &new_incoming);
        let mut fresh_ocr_count = 0usize;
        for pid in &candidate_ids {
            let cache_key = format!("{slot}:{thread_id}:{pid}");
            let cached = { mgr.ocr_cache.lock().await.get(&cache_key).cloned() };
            let resolved = match cached {
                Some(entry) => Some(entry),
                None => {
                    if fresh_ocr_count >= MAX_FRESH_OCR_PER_TURN {
                        continue;
                    }
                    fresh_ocr_count += 1;
                    let Ok(media_val) = parallel::query_profile_internal(
                        &app,
                        &slot,
                        Query::Media {
                            epoch,
                            thread: thread_id.clone(),
                            msg_id: pid.clone(),
                            thumb: false,
                        },
                    )
                    .await
                    else {
                        continue;
                    };
                    let extracted = match media_val.get("dataUrl").and_then(Value::as_str) {
                        Some(data_url) => extract_ocr_text_from_data_url(&state, data_url).await,
                        None => None,
                    };
                    let Some(_permit) = mgr.permit(ticket, &slot).await else {
                        return;
                    };
                    let mut cache = mgr.ocr_cache.lock().await;
                    cache_recognized(&mut cache, cache_key, extracted)
                }
            };
            if let Some(text) = resolved {
                if trigger_ocr_text.is_empty()
                    && new_incoming
                        .iter()
                        .any(|m| &m.id == pid && is_photo_msg_type(&m.msg_type))
                {
                    trigger_ocr_text = text.clone();
                }
                photo_ocr_map.insert(pid.clone(), text);
            }
        }
    }

    let latest_ocr_snippet = preferred_ocr(&candidate_ids, &photo_ocr_map);
    let lookup_query = if latest_ocr_snippet.is_empty() {
        combined_text.clone()
    } else {
        format!("{combined_text} {latest_ocr_snippet}")
    };
    if mgr.permit(ticket, &slot).await.is_none() { return; }
    let kb_hits = search_knowledge_dir(&role.knowledge_dir, &lookup_query, 4);
    let web_hits = if cfg.web_search_enabled && role.allow_web_search
        && (role.kind == BotRoleKind::WebLookup || needs_web_search(&latest_msg.text))
    {
        search_web_snippets(&latest_msg.text, 4).await
    } else {
        Vec::new()
    };

    let memory_ctx = {
        let Some(_lease) = mgr.permit(ticket, &slot).await else { return; };
        let mem = mgr.memory.lock().await;
        build_memory_context(&mem, &thread_id, std::slice::from_ref(&sender_id), kind == "group")
    };

    let mut prompt = String::new();
    if !memory_ctx.is_empty() {
        prompt.push_str(&memory_ctx);
        prompt.push_str("\n\n");
    }
    if !kb_hits.is_empty() {
        prompt.push_str(&format_knowledge_hits_for_prompt(&kb_hits));
        prompt.push('\n');
    }
    if !web_hits.is_empty() {
        prompt.push_str(&format_web_hits_for_prompt(&web_hits));
        prompt.push('\n');
    }
    prompt.push_str("[Lịch sử hội thoại gần nhất]\n");
    for m in msgs.iter().rev().take(20).rev() {
        if let Some(line) = format_history_line(m, &bot_name, &photo_ocr_map) {
            prompt.push_str(&line);
            prompt.push('\n');
        }
    }
    if !trigger_ocr_text.is_empty() {
        prompt.push_str(&format!("\n[Chữ đọc từ ảnh gửi kèm (OCR)]:\n{trigger_ocr_text}\n"));
    }
    let trigger_quote_ctx = format_quote_prefix(latest_msg.quote.as_ref(), &photo_ocr_map);
    prompt.push_str(&format!(
        "\n[Tin nhắn mới cần xử lý từ {}]:\n{}{}",
        sender_name,
        trigger_quote_ctx,
        if combined_text.is_empty() { "[Ảnh gửi kèm]" } else { &combined_text }
    ));

    let system_prompt = build_bot_system_prompt(
        &bot_name,
        &role,
        kind == "group",
        &thread_title,
        &custom_note,
        needs_smart_gate,
    );

    let has_any_ocr = !photo_ocr_map.is_empty();
    let use_smart = should_use_smart_model(
        &role,
        &combined_text,
        !web_hits.is_empty(),
        !kb_hits.is_empty(),
        has_any_ocr,
    );
    let preferred = if use_smart && !cfg.smart_model.is_empty() {
        cfg.smart_model.as_str()
    } else {
        cfg.fast_model.as_str()
    };
    let fallback = if preferred == cfg.smart_model {
        cfg.fast_model.as_str()
    } else {
        cfg.smart_model.as_str()
    };

    let profiles = app.state::<crate::profiles::Profiles>();
    let ai_res = match super::ai_source::resolve(&state, &profiles, &cfg).await {
        Ok(service) => {
            if mgr.permit(ticket, &slot).await.is_none() { return; }
            invoke_sandboxed_ai(
                &state,
                service,
                system_prompt,
                &prompt,
                (preferred, fallback),
                &turn_id,
                &cancel,
            ).await
        }
        Err(error) => Err(error),
    };

    // Bot requests supply their own context. Release this turn even if a stop or
    // account switch invalidated its ticket while the provider was responding.
    super::prompt::shutdown_bot_session(&state, &turn_id).await;
    let Some(lease) = mgr.permit(ticket, &slot).await else { return; };
    mgr.active_cancels.lock().await.remove(&turn_id);
    let latency_ms = started.elapsed().as_millis() as u64;

    let Ok((raw_reply, _model)) = ai_res else {
        let err_str = ai_res.err().unwrap_or_default();
        mgr.push_activity(
            &app,
            &slot,
            BotActivityEntry {
                id: format!("act-err-{}", now_ms()),
                ts: now_ms(),
                thread_id,
                thread_title,
                sender_name,
                role_name: role.name,
                action: "error".into(),
                status: "failed".into(),
                preview: "Không tạo được phản hồi (im lặng an toàn)".into(),
                detail: err_str.chars().take(240).collect(),
                latency_ms,
            },
        )
        .await;
        return;
    };

    let mut parsed = parse_bot_decision(&raw_reply);
    if parsed.action == "react" && !role.allow_reactions {
        parsed = Default::default();
    }
    if matches!(parsed.action.as_str(), "reply" | "quote_reply")
        && contains_ai_self_disclosure(&parsed.reply_text)
    {
        mgr.push_activity(
            &app,
            &slot,
            BotActivityEntry {
                id: format!("act-blk-{}", now_ms()),
                ts: now_ms(),
                thread_id,
                thread_title,
                sender_name,
                role_name: role.name,
                action: "ignore".into(),
                status: "skipped".into(),
                preview: "Đã chặn phản hồi có dấu hiệu tự nhận là AI/bot".into(),
                detail: parsed.reply_text.chars().take(180).collect(),
                latency_ms,
            },
        )
        .await;
        return;
    }
    // Persist the observed style and AI notes together after validating the turn.
    // Never copy a group's style note into a private profile.
    let learn_contact = kind != "group" && parsed.action != "ignore";
    if learn_contact || parsed.topic_note.is_some() {
        let result = mgr.write_memory(&state.shared_root, &slot, |mem| {
            if learn_contact {
                let texts: Vec<_> = new_incoming.iter()
                    .filter(|m| !m.text.trim().is_empty())
                    .map(|m| m.text.clone()).collect();
                update_contact_observation(
                    mem, &sender_id, &sender_name, &texts, parsed.style_note.as_deref(),
                );
            }
            if parsed.topic_note.is_some() {
                update_topic_observation(
                    mem, &thread_id, &thread_title, parsed.topic_note.as_deref(),
                    new_incoming.len() as u32,
                );
            }
            Ok(())
        }).await;
        if result.is_err() {
            mgr.push_activity(&app, &slot, BotActivityEntry {
                id: format!("act-mem-{}", now_ms()),
                ts: now_ms(),
                thread_id: thread_id.clone(),
                thread_title: thread_title.clone(),
                sender_name: sender_name.clone(),
                role_name: role.name.clone(),
                action: "error".into(),
                status: "failed".into(),
                preview: "Không lưu được bộ nhớ Bot".into(),
                detail: "Kiểm tra dung lượng và quyền ghi dữ liệu.".into(),
                latency_ms,
            }).await;
        }
    }

    if parsed.action == "ignore" {
        mgr.push_activity(
            &app,
            &slot,
            BotActivityEntry {
                id: format!("act-ign-{}", now_ms()),
                ts: now_ms(),
                thread_id,
                thread_title,
                sender_name,
                role_name: role.name,
                action: "ignore".into(),
                status: "skipped".into(),
                preview: "Chọn im lặng không chen ngang".into(),
                detail: String::new(),
                latency_ms,
            },
        )
        .await;
        return;
    }

    if parsed.action == "handoff" {
        let reason = parsed
            .handoff_reason
            .clone()
            .unwrap_or_else(|| "Bot đề nghị người thật hỗ trợ".into());
        mgr.push_handoff(&app, &thread_id, &thread_title, &sender_name, &reason, &combined_text)
            .await;
        return;
    }

    let quote_id = if parsed.action == "quote_reply" || kind == "group" {
        Some(latest_msg.id.clone())
    } else {
        None
    };

    let mut draft = BotPendingDraft {
        is_group: kind == "group",
        confirmed_ids: Vec::new(),
        delivery_note: String::new(),
        trigger_id: latest_msg.id.clone(),
        observed_tail_id: trigger_tail_id,
        sender_id: sender_id.clone(),
        role_id: role.id.clone(),
        id: format!("draft-{}-{}", now_ms(), thread_id),
        profile_key: slot.clone(),
        epoch,
        thread_id: thread_id.clone(),
        thread_title: thread_title.clone(),
        sender_name: sender_name.clone(),
        trigger_preview: combined_text.chars().take(120).collect(),
        action: parsed.action.clone(),
        reply_text: parsed.reply_text.clone(),
        quote_msg_id: quote_id,
        emoji: parsed.emoji.clone(),
        role_name: role.name.clone(),
        created_ts: now_ms(),
        used_web_search: !web_hits.is_empty(),
        used_knowledge: !kb_hits.is_empty(),
        used_ocr: has_any_ocr,
    };
    if reply_mode == BotReplyMode::Copilot {
        {
            let mut drafts = mgr.pending_drafts.lock().await;
            drafts.insert(0, draft.clone());
            drafts.truncate(40);
        }
        let _ = app.emit_to("main", "teza://bot-draft", &draft);
        mgr.push_activity(
            &app,
            &slot,
            BotActivityEntry {
                id: format!("act-cop-{}", now_ms()),
                ts: now_ms(),
                thread_id,
                thread_title,
                sender_name,
                role_name: role.name,
                action: parsed.action,
                status: "pending_approval".into(),
                preview: parsed.reply_text.chars().take(140).collect(),
                detail: String::new(),
                latency_ms,
            },
        )
        .await;
        return;
    }

    drop(lease);
    // Auto mode: natural human-like delay minus time already spent waiting on AI.
    let jitter = if cfg.max_delay_ms > cfg.min_delay_ms {
        cfg.min_delay_ms + ((now_ms().unsigned_abs()) % (cfg.max_delay_ms - cfg.min_delay_ms))
    } else {
        cfg.min_delay_ms
    };
    let remaining_delay_ms = jitter.saturating_sub(latency_ms);
    if remaining_delay_ms > 0 {
        tokio::time::sleep(Duration::from_millis(remaining_delay_ms)).await;
    }
    let send_res = execute_send_reply(&app, ticket, &mut draft).await;
    let Some(_lease) = mgr.permit(ticket, &slot).await else { return; };
    // A partially completed automatic reply must be reviewed, never retried automatically.
    let status = if send_res.is_ok() {
        "sent"
    } else if !draft.confirmed_ids.is_empty() {
        let mut drafts = mgr.pending_drafts.lock().await;
        drafts.insert(0, draft.clone());
        drafts.truncate(40);
        drop(drafts);
        let _ = app.emit_to("main", "teza://bot-draft", &draft);
        "pending_approval"
    } else {
        "failed"
    };
    let detail = send_res.err().unwrap_or_default();
    mgr.push_activity(
        &app,
        &slot,
        BotActivityEntry {
            id: format!("act-send-{}", now_ms()),
            ts: now_ms(),
            thread_id,
            thread_title,
            sender_name,
            role_name: role.name,
            action: parsed.action,
            status: status.into(),
            preview: parsed.reply_text.chars().take(140).collect(),
            detail,
            latency_ms,
        },
    )
    .await;
}

/// Only a live, unchanged incoming message can authorize a side effect.
fn is_current_trigger(page: &Value, trigger: &str) -> bool {
    page.get("messages").and_then(Value::as_array).and_then(|r| r.last())
        .is_some_and(|m| !trigger.is_empty() && m["id"] == trigger
            && m["outgoing"] == false && m["recalled"] == false)
}

const MAX_GROUP_DRIFT_MESSAGES: usize = 8;

/// Revalidates that the addressed message is still live, incoming, non-recalled, and from
/// `sender`. When `allow_newer_other_incoming` is true (quoted replies / reactions in active
/// groups), messages from other members arriving while the AI was thinking are tolerated
/// up to `MAX_GROUP_DRIFT_MESSAGES`, while any outgoing message (Human Takeover), recalled
/// target, or follow-up from the same sender still blocks stale delivery.
fn checked_target<'a>(
    page: &Value,
    target: &'a str,
    observed_tail: &str,
    sender: &str,
    thread: &str,
    allow_newer_other_incoming: bool,
) -> Option<&'a str> {
    if target.is_empty() || observed_tail.is_empty() {
        return None;
    }
    let msgs = page.get("messages").and_then(Value::as_array)?;
    let target_idx = msgs.iter().position(|m| m["id"] == target)?;
    let msg = &msgs[target_idx];
    let actual_sender = msg["senderId"].as_str()?;
    // Direct messages without a sender ID use the thread ID at draft creation.
    let actual_sender = if actual_sender.trim().is_empty() {
        thread
    } else {
        actual_sender
    };
    if msg["outgoing"] != false || msg["recalled"] != false || actual_sender != sender {
        return None;
    }

    if !allow_newer_other_incoming {
        return is_current_trigger(page, observed_tail).then_some(target);
    }

    let tail_idx = msgs.iter().position(|m| m["id"] == observed_tail)?;
    if tail_idx < target_idx {
        return None;
    }
    let after_target = &msgs[target_idx + 1..];
    if after_target.len() > MAX_GROUP_DRIFT_MESSAGES {
        return None;
    }
    if after_target.iter().any(|m| m["outgoing"] == true) {
        return None;
    }
    let after_tail = &msgs[tail_idx + 1..];
    if after_tail.iter().any(|m| {
        if m["recalled"] == true {
            return false;
        }
        let s = m["senderId"].as_str().unwrap_or("");
        let resolved = if s.trim().is_empty() { thread } else { s };
        resolved == sender
    }) {
        return None;
    }
    Some(target)
}

fn validate_delivery(mut page: Value, draft: &BotPendingDraft) -> Result<(), String> {
    // The lane is held throughout a burst, so dirty events alone cannot tell us
    // that the owner took over. Exclude only this draft's confirmed sends.
    let changed = "Hội thoại đã thay đổi. Hãy kiểm tra tin gốc và tin mới nhất trước khi gửi.";
    let rows = page
        .get_mut("messages")
        .and_then(Value::as_array_mut)
        .ok_or(changed)?;
    for id in &draft.confirmed_ids {
        let pos = rows
            .iter()
            .position(|m| {
                !id.is_empty()
                    && m["id"] == id.as_str()
                    && m["outgoing"] == true
                    && m["recalled"] == false
            })
            .ok_or("Chưa xác minh được phần đã gửi. Hãy kiểm tra hội thoại.")?;
        rows.remove(pos);
    }
    checked_target(
        &page,
        &draft.trigger_id,
        &draft.observed_tail_id,
        &draft.sender_id,
        &draft.thread_id,
        draft.is_group
            && (draft.quote_msg_id.is_some()
                || draft.action == "react"
                || !draft.confirmed_ids.is_empty()),
    )
    .ok_or(changed)?;
    Ok(())
}

async fn refresh_delivery(app: &AppHandle, draft: &BotPendingDraft) -> Result<(), String> {
    let page = parallel::query_profile_internal(
        app,
        &draft.profile_key,
        Query::Page {
            epoch: draft.epoch,
            thread: draft.thread_id.clone(),
            before: None,
            local_only: true,
        },
    )
    .await?;
    validate_delivery(page, draft)
}

fn keep_remainder(draft: &mut BotPendingDraft, remaining: &[String], reason: &str) -> String {
    let sent = draft.confirmed_ids.len();
    if sent == 0 {
        return reason.to_owned();
    }
    draft.reply_text = remaining.join("\n\n");
    draft.quote_msg_id = None;
    // A fresh key invalidates any editor buffer holding the full pre-send text.
    draft.id = format!("{}-part-{sent}", draft.id);
    draft.delivery_note = format!("Đã gửi {sent}/{} phần. {reason}", sent + remaining.len());
    draft.delivery_note.clone()
}

pub(crate) async fn execute_send_reply(
    app: &AppHandle,
    ticket: u64,
    draft: &mut BotPendingDraft,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    let mgr = app.state::<BotManager>();
    let slot = &draft.profile_key;
    let thread = &draft.thread_id;
    let stopped = "Bot đã dừng hoặc cấu hình đã thay đổi.";
    if mgr.permit(ticket, slot).await.is_none() { return Err(stopped.into()); }
    refresh_delivery(app, draft).await?;
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    let target = &draft.trigger_id;

    enum DeliveryPlan {
        React(Query),
        Bubbles {
            chunks: Vec<String>,
            quote_first: Option<String>,
        },
    }

    let plan = {
        let _lease = mgr.permit(ticket, slot).await.ok_or(stopped)?;
        let cfg = mgr.config.lock().await;
        if cfg.blacklist_thread_ids.contains(thread) || cfg.blacklist_sender_ids.contains(&draft.sender_id)
            || cfg.thread_rules.get(thread).is_some_and(|rule| !rule.enabled)
        {
            return Err("Hội thoại hoặc người gửi đã bị chặn.".into());
        }
        let mut plan = match draft.action.as_str() {
            "react" => {
                cfg.roles.iter().find(|r| r.id == draft.role_id)
                    .filter(|r| r.allow_reactions).ok_or("Vai trò không cho phép thả cảm xúc.")?;
                let emoji = draft.emoji.as_deref().filter(|s| matches!(*s, "❤️" | "👍" | "😆" | "😮"))
                    .ok_or("Cảm xúc không hợp lệ.")?;
                DeliveryPlan::React(Query::React {
                    epoch: draft.epoch, thread: thread.clone(),
                    msg_id: target.to_owned(), emoji: emoji.to_owned()
                })
            }
            "reply" | "quote_reply" if !draft.reply_text.trim().is_empty() => {
                let chunks = split_reply_bubbles(draft.reply_text.trim());
                if chunks.is_empty() {
                    return Err("Phản hồi không hợp lệ.".into());
                }
                DeliveryPlan::Bubbles {
                    chunks,
                    quote_first: draft.quote_msg_id.as_ref().map(|_| target.to_owned()),
                }
            }
            _ => return Err("Phản hồi không hợp lệ.".into()),
        };
        let mut guard = mgr.guard.lock().await;
        guard.reserve_delivery(&cfg, thread, now_ms()).map_err(|reason| {
            format!("Bot đang tạm dừng hoặc đã đạt giới hạn gửi ({reason}).")
        })?;
        if let DeliveryPlan::Bubbles { chunks, .. } = &mut plan {
            let left = guard.remaining_messages(&cfg, thread).unwrap_or(0);
            if chunks.len() > left + 1 {
                // Only the first send has been reserved. Deliver the original
                // answer intact when the remaining bubbles would exceed quota.
                *chunks = vec![draft.reply_text.trim().to_owned()];
            }
        }
        plan
    };

    match plan {
        DeliveryPlan::React(query) => {
            let sent = parallel::query_profile_internal(app, slot, query).await?;
            if let Some(_lease) = mgr.permit(ticket, slot).await {
                mgr.guard.lock().await.record_bot_sent(
                    thread,
                    sent.get("id").and_then(Value::as_str),
                    &draft.reply_text,
                    now_ms(),
                );
            }
        }
        DeliveryPlan::Bubbles { chunks, quote_first } => {
            for (idx, chunk) in chunks.iter().enumerate() {
                let result: Result<Value, String> = async {
                    if idx > 0 {
                        let pause_ms = (650 + (chunk.chars().count() as u64).saturating_mul(11))
                            .clamp(750, 1750);
                        tokio::time::sleep(Duration::from_millis(pause_ms)).await;
                        crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
                        if mgr.permit(ticket, slot).await.is_none() {
                            return Err(stopped.into());
                        }
                        refresh_delivery(app, draft).await?;
                        let _lease = mgr.permit(ticket, slot).await.ok_or(stopped)?;
                        let cfg = mgr.config.lock().await;
                        mgr.guard
                            .lock()
                            .await
                            .reserve_bubble(&cfg, thread, now_ms())
                            .map_err(|reason| {
                                format!("Bot đang tạm dừng hoặc đã đạt giới hạn gửi ({reason}).")
                            })?;
                    }
                    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
                    parallel::query_profile_internal(
                        app,
                        slot,
                        Query::Send {
                            epoch: draft.epoch,
                            thread: thread.clone(),
                            text: chunk.clone(),
                            reply_to: if idx == 0 { quote_first.clone() } else { None },
                        },
                    )
                    .await
                }
                .await;
                let sent = match result {
                    Ok(value) => value,
                    Err(err) => {
                        if idx > 0 {
                            let _ = app.emit_to("main", "teza://background-inbox-dirty", slot);
                            return Err(keep_remainder(draft, &chunks[idx..], &err));
                        }
                        return Err(err);
                    }
                };
                let id = sent.get("id").and_then(Value::as_str);
                draft.confirmed_ids.push(id.unwrap_or_default().to_owned());
                if let Some(_lease) = mgr.permit(ticket, slot).await {
                    mgr.guard
                        .lock()
                        .await
                        .record_bot_sent(thread, id, chunk, now_ms());
                }
            }
        }
    }
    let _ = app.emit_to("main", "teza://background-inbox-dirty", slot);
    Ok(())
}

impl BotManager {
    pub(crate) async fn push_activity(&self, app: &AppHandle, slot: &str, entry: BotActivityEntry) {
        let state = app.state::<AppState>();
        let mut list = self.activity.lock().await;
        list.insert(0, entry);
        list.truncate(120);
        let _ = save_activity(&state.shared_root, slot, &list);
        let _ = app.emit_to("main", "teza://bot-status", slot);
    }

    pub(crate) async fn push_handoff(
        &self,
        app: &AppHandle,
        thread_id: &str,
        thread_title: &str,
        sender_name: &str,
        reason: &str,
        summary: &str,
    ) {
        let mins = self.config.lock().await.human_takeover_mins;
        self.guard.lock().await.mark_human_takeover(thread_id, mins, now_ms());
        self.pending_drafts.lock().await.retain(|d| d.thread_id != thread_id);
        let alert = BotHandoffAlert {
            id: format!("hoff-{}", now_ms()),
            thread_id: thread_id.to_string(),
            thread_title: thread_title.to_string(),
            sender_name: sender_name.to_string(),
            reason: reason.to_string(),
            summary: summary.chars().take(240).collect(),
            created_ts: now_ms(),
            resolved: false,
        };
        {
            let mut list = self.handoffs.lock().await;
            list.insert(0, alert.clone());
            list.truncate(50);
        }
        let _ = app.emit_to("main", "teza://bot-handoff", &alert);
        let _ = app.emit_to("main", "teza://bot-status", "");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retry_preserves_only_unconfirmed_text_and_revalidates_the_page() {
        let mut draft: BotPendingDraft = serde_json::from_value(serde_json::json!({
            "triggerId":"10","senderId":"a","roleId":"","id":"d1","profileKey":"B","epoch":1,
            "threadId":"g","threadTitle":"","senderName":"","triggerPreview":"","action":"reply",
            "replyText":"one\n\ntwo\n\nthree","quoteMsgId":"10","roleName":"","createdTs":1,
            "usedWebSearch":false,"usedKnowledge":false,"usedOcr":false
        }))
        .unwrap();
        draft.observed_tail_id = "10".into();
        draft.confirmed_ids.push("sent".into());
        let reason = keep_remainder(&mut draft, &["two".into(), "three".into()], "offline");
        assert!(reason.contains("1/3") && reason.contains("offline"));
        assert_eq!(draft.reply_text, "two\n\nthree");
        assert!(draft.quote_msg_id.is_none());
        assert_ne!(draft.id, "d1");
        let page = serde_json::json!({"messages":[
            {"id":"10","outgoing":false,"senderId":"a","recalled":false},
            {"id":"sent","outgoing":true,"recalled":false}
        ]});
        for group in [false, true] {
            draft.is_group = group;
            assert!(validate_delivery(page.clone(), &draft).is_ok());
            let mut recalled = page.clone();
            recalled["messages"][0]["recalled"] = true.into();
            assert!(validate_delivery(recalled, &draft).is_err());
            let mut missing = page.clone();
            missing["messages"][1]["id"] = "unconfirmed".into();
            assert!(validate_delivery(missing, &draft).is_err());
            for (outgoing, sender) in [(true, "me"), (false, "a"), (false, "b")] {
                let mut changed = page.clone();
                changed["messages"]
                    .as_array_mut()
                    .unwrap()
                    .push(serde_json::json!(
                        {"id":"new","outgoing":outgoing,"senderId":sender,"recalled":false}
                    ));
                assert_eq!(
                    validate_delivery(changed, &draft).is_ok(),
                    group && sender == "b"
                );
            }
        }
    }

    #[test]
    fn only_unchanged_incoming_messages_may_be_sent_against() {
        let page = |id:&str, out:bool, recalled:bool| serde_json::json!({
            "messages":[{"id":id,"outgoing":out,"recalled":recalled}]
        });
        assert!(is_current_trigger(&page("a",false,false),"a"));
        assert!(!is_current_trigger(&page("a",false,true),"a"));
        assert!(!is_current_trigger(&page("a",true,false),"a"));
        assert!(!is_current_trigger(&page("b",false,false),"a"));
        assert!(!is_current_trigger(&Value::Null,"a"));
    }
    #[test]
    fn reactions_and_quotes_revalidate_the_addressed_message_and_the_tail() {
        let page = serde_json::json!({"messages": [
            {"id":"10", "senderId":"a", "outgoing":false, "recalled":false},
            {"id":"11", "senderId":"b", "outgoing":false, "recalled":false}
        ]});
        let strict_target = |p: &Value| checked_target(p, "10", "11", "a", "group", false);
        assert_eq!(strict_target(&page), Some("10"));
        assert_eq!(checked_target(&page, "11", "11", "b", "group", false), Some("11"));
        for field in ["recalled", "outgoing"] {
            for index in 0..=1 {
                let mut changed = page.clone();
                changed["messages"][index][field] = true.into();
                assert_eq!(strict_target(&changed), None);
            }
        }
        let mut removed = page.clone();
        removed["messages"].as_array_mut().unwrap().remove(0);
        assert_eq!(strict_target(&removed), None);
        let mut changed = page.clone();
        changed["messages"][0]["senderId"] = "c".into();
        assert_eq!(strict_target(&changed), None);
        changed = page.clone();
        changed["messages"][1]["id"] = "12".into();
        assert_eq!(strict_target(&changed), None);
        let direct = serde_json::json!({"messages": [
            {"id":"dm", "senderId":"", "outgoing":false, "recalled":false}
        ]});
        assert_eq!(checked_target(&direct, "dm", "dm", "a", "a", false), Some("dm"));

        // Active-group quoted reply mode: tolerates other members chatting while AI thinks,
        // but still rejects recalled target, outgoing takeover, same-sender follow-up, or >8 drift.
        let lively_group = serde_json::json!({"messages": [
            {"id":"10", "senderId":"a", "outgoing":false, "recalled":false},
            {"id":"11", "senderId":"b", "outgoing":false, "recalled":false},
            {"id":"12", "senderId":"c", "outgoing":false, "recalled":false}
        ]});
        assert_eq!(checked_target(&lively_group, "10", "11", "a", "group", true), Some("10"));
        let mut with_takeover = lively_group.clone();
        with_takeover["messages"][2]["outgoing"] = true.into();
        assert_eq!(checked_target(&with_takeover, "10", "11", "a", "group", true), None);
        let mut with_sender_followup = lively_group.clone();
        with_sender_followup["messages"][2]["senderId"] = "a".into();
        assert_eq!(checked_target(&with_sender_followup, "10", "11", "a", "group", true), None);
        let mut with_recalled_target = lively_group.clone();
        with_recalled_target["messages"][0]["recalled"] = true.into();
        assert_eq!(checked_target(&with_recalled_target, "10", "11", "a", "group", true), None);
    }

    #[test]
    fn start_and_burst_keep_new_events_and_queue_every_thread() {
        let mut seen = Default::default();
        let mut pending = Default::default();
        assert_eq!(advance(&mut seen,&mut pending,"0",98,100),None);
        for i in 0..8 {
            assert_eq!(advance(&mut seen,&mut pending,&i.to_string(),101,100),Some((99,101)));
        }
        assert_eq!(pending.len(),8);
        assert_eq!(advance(&mut seen,&mut pending,"0",101,100),None);
        assert_eq!(advance(&mut seen,&mut pending,"0",105,100),Some((99,105)));
    }

    #[test]
    fn only_new_messages_from_the_latest_sender_can_trigger() {
        let mk = |ts: i64, sender: &str, text: &str| {
            serde_json::from_value(serde_json::json!({
                "ts": ts, "id": ts.to_string(), "senderId": sender, "sender": sender, "text": text,
                "type": "chat.text", "recalled": false, "outgoing": false
            }))
            .unwrap()
        };
        let msgs = vec![mk(4, "a", "hi"), mk(5, "b", "hi"), mk(6, "b", "hi")];
        assert_eq!(incoming_batch(&msgs, 3, 6, None, false, "Long Vũ").len(), 2);
        assert_eq!(incoming_batch(&msgs, 5, 6, None, false, "Long Vũ").len(), 1);
        assert!(incoming_batch(&msgs, 3, 6, Some("6"), false, "Long Vũ").is_empty());
        assert!(incoming_batch(&msgs, 3, 5, None, false, "Long Vũ").is_empty());

        // Group @mention is preserved even when another member says "ok" right after in the same burst.
        let group_msgs = vec![
            mk(10, "user_b", "@Long Vũ báo giá giúp mình"),
            mk(11, "user_c", "ok"),
        ];
        let picked = incoming_batch(&group_msgs, 9, 11, None, true, "Long Vũ");
        assert_eq!(picked.len(), 1);
        assert_eq!(picked[0].sender_id, "user_b");
    }

    #[test]
    fn quote_must_have_a_verified_original_before_ocr_or_prompt() {
        let mut page: Vec<ParallelPageMsg> = serde_json::from_value(serde_json::json!([
            {"ts":1,"id":"p","sender":"X","senderId":"x","type":"photo","text":"[Ảnh]","outgoing":false,"recalled":false},
            {"ts":2,"id":"m","sender":"Y","senderId":"y","type":"text","text":"ok","outgoing":false,"recalled":false}
        ])).unwrap();
        let cache = HashMap::from([("p".into(), "private".into())]);
        for (sender, recalled, qid) in [
            ("x", false, "p"),
            ("z", true, "p"),
            ("z", false, "missing"),
            ("", false, "p"),
            ("z", false, "p"),
        ] {
            page[0].sender_id = sender.into();
            page[0].recalled = recalled;
            page[1].quote = Some(
                serde_json::json!({"msgId":qid,"thumb":"url","sender":"snapshot","text":"old"}),
            );
            verify_quotes(&mut page, &["x".into()]);
            let line = format_history_line(&page[1], "Bot", &cache).unwrap();
            assert!(!line.contains("old"));
            if sender == "z" && !recalled && qid == "p" {
                assert!(line.contains("private"));
            } else {
                assert!(page[1].quote.is_none());
                assert!(!line.contains("private"));
                assert!(collect_recent_photo_ids(&[&page[1]], &[&page[1]]).is_empty());
            }
        }
    }

    #[test]
    fn quotes_beyond_page_preserve_text_but_never_trust_unverified_images() {
        let blocked = ["x".to_string()];
        let mut q = serde_json::json!({"msgId":"old","sender":"A","text":"snippet","thumb":"url"});
        let fallback = off_page_quote(&q, &[]).unwrap();
        assert_eq!(fallback["text"], "snippet");
        assert!(fallback.get("msgId").is_none());
        assert!(off_page_quote(&q, &blocked).is_none());
        q["source"] = serde_json::json!({"senderId":"x","sender":"A","outgoing":false,"text":"actual","type":"chat.photo"});
        assert!(off_page_quote(&q, &blocked).is_none());
        q["source"]["senderId"] = "ok".into();
        let verified = off_page_quote(&q, &blocked).unwrap();
        assert_eq!(verified["text"], "actual");
        assert_eq!(verified["photo"], true);
        assert_eq!(verified["msgId"], "old");
    }

    #[test]
    fn ocr_retries_transient_errors_and_follows_photo_priority() {
        let mut cache = HashMap::new();
        let ids = ["new".into(), "old".into()];
        cache_recognized(&mut cache, "old".into(), Some("history".into()));
        for result in [None, Some("  ".into())] {
            assert!(cache_recognized(&mut cache, "new".into(), result).is_none());
            assert!(!cache.contains_key("new"));
            assert_eq!(preferred_ocr(&ids, &cache), "history");
        }
        cache_recognized(&mut cache, "new".into(), Some("latest".into()));
        assert_eq!(preferred_ocr(&ids, &cache), "latest");
    }

    #[test]
    fn recent_photos_and_quoted_context_appear_in_history_lines() {
        assert!(is_photo_msg_type("chat.photo"));
        assert!(is_photo_msg_type("32"));
        assert!(!is_photo_msg_type("chat.text"));

        let photo_msg: ParallelPageMsg = serde_json::from_value(serde_json::json!({
            "ts": 100, "id": "p1", "senderId": "nam", "sender": "Nam", "text": "",
            "type": "chat.photo", "recalled": false, "outgoing": false
        }))
        .unwrap();
        let followup_msg: ParallelPageMsg = serde_json::from_value(serde_json::json!({
            "ts": 120, "id": "m2", "senderId": "truong", "sender": "Trường Lê",
            "text": "có đi mexico không",
            "type": "chat.text", "recalled": false, "outgoing": false,
            "quote": { "msgId": "p1", "sender": "Nam", "text": "", "thumb": "https://img/p1" }
        }))
        .unwrap();

        let all = vec![&photo_msg, &followup_msg];
        let incoming = vec![&followup_msg];
        assert_eq!(collect_recent_photo_ids(&all, &incoming), vec!["p1".to_string()]);

        let mut ocr = HashMap::new();
        ocr.insert(
            "p1".to_string(),
            "Nhân viên bị ép đi công tác Mexico, từ chối bị đánh rồi kiện đòi bồi thường".to_string(),
        );
        let photo_line = format_history_line(&photo_msg, "Long Vũ", &ocr).unwrap();
        assert!(photo_line.contains("Nam: [Gửi ảnh — chữ đọc từ ảnh:"));
        assert!(photo_line.contains("Mexico"));

        let followup_line = format_history_line(&followup_msg, "Long Vũ", &ocr).unwrap();
        assert!(followup_line.contains("[trả lời Nam: \"Ảnh:"));
        assert!(followup_line.contains("có đi mexico không"));
    }
}
