//! Live Bot event runner: profile dirty listener, per-thread message debouncing,
//! Human Takeover detection, Auto/Copilot execution, and reply dispatch via worker pipe.
use serde::Deserialize;
use serde_json::Value;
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
    bot_session_slug, build_bot_system_prompt, invoke_sandboxed_ai, parse_bot_decision, select_role,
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
    quote: Option<Value>,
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

    let msgs: Vec<ParallelPageMsg> = page_val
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

    let bot_name_hint = if cfg.bot_name.trim().is_empty() {
        "Teza Bot"
    } else {
        cfg.bot_name.as_str()
    };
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

    let bot_name = if cfg.bot_name.trim().is_empty() {
        "Teza Bot".to_string()
    } else {
        cfg.bot_name.clone()
    };
    let mentioned = message_mentions_bot(&combined_text, &bot_name);
    let replied_to_bot = new_incoming.iter().any(|m| {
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
    // Phase 3: Optional Image OCR on newest image message
    let mut ocr_text = String::new();
    if role.allow_image_ocr {
        if let Some(img_msg) = new_incoming.iter().rev().find(|m| {
            let mt = m.msg_type.to_ascii_lowercase();
            mt.contains("photo") || mt.contains("image")
        }) {
            if let Ok(media_val) = parallel::query_profile_internal(
                &app,
                &slot,
                Query::Media {
                    epoch,
                    thread: thread_id.clone(),
                    msg_id: img_msg.id.clone(),
                    thumb: false,
                },
            )
            .await
            {
                if let Some(data_url) = media_val.get("dataUrl").and_then(Value::as_str) {
                    if let Some(extracted) = extract_ocr_text_from_data_url(&state, data_url).await {
                        ocr_text = extracted;
                    }
                }
            }
        }
    }

    let lookup_query = if ocr_text.is_empty() {
        combined_text.clone()
    } else {
        format!("{combined_text} {ocr_text}")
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
        if m.recalled || m.text.trim().is_empty() {
            continue;
        }
        let who = if m.outgoing { bot_name.as_str() } else { m.sender.as_str() };
        prompt.push_str(&format!(
            "{}: {}\n",
            who,
            m.text.trim().replace('\n', " ").chars().take(240).collect::<String>()
        ));
    }
    if !ocr_text.is_empty() {
        prompt.push_str(&format!("\n[Chữ đọc từ ảnh gửi kèm (OCR)]:\n{ocr_text}\n"));
    }
    prompt.push_str(&format!(
        "\n[Tin nhắn mới cần xử lý từ {}]:\n{}",
        sender_name,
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

    let use_smart = !web_hits.is_empty()
        || !kb_hits.is_empty()
        || !ocr_text.is_empty()
        || role.kind == BotRoleKind::TechAssistant
        || role.kind == BotRoleKind::SalesCskh;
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

    let draft = BotPendingDraft {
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
            used_ocr: !ocr_text.is_empty(),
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
    // Auto mode: natural human-like delay + final safety re-check right before sending.
    let jitter = if cfg.max_delay_ms > cfg.min_delay_ms {
        cfg.min_delay_ms + ((now_ms().unsigned_abs()) % (cfg.max_delay_ms - cfg.min_delay_ms))
    } else {
        cfg.min_delay_ms
    };
    tokio::time::sleep(Duration::from_millis(jitter)).await;
    let send_res = execute_send_reply(&app, ticket, &draft).await;
    let Some(_lease) = mgr.permit(ticket, &slot).await else { return; };
    let status = if send_res.is_ok() { "sent" } else { "failed" };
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

/// A later message from another group member may already have been part of
/// this burst. It anchors freshness but must never receive the Bot's reaction.
fn checked_target<'a>(
    page: &Value,
    target: &'a str,
    observed_tail: &str,
    sender: &str,
    thread: &str,
) -> Option<&'a str> {
    if target.is_empty() || !is_current_trigger(page, observed_tail) {
        return None;
    }
    let msg = page["messages"].as_array()?.iter().find(|m| m["id"] == target)?;
    let actual_sender = msg["senderId"].as_str()?;
    // Direct messages without a sender ID use the thread ID at draft creation.
    let actual_sender = if actual_sender.trim().is_empty() { thread } else { actual_sender };
    (msg["outgoing"] == false && msg["recalled"] == false && actual_sender == sender)
        .then_some(target)
}

pub(crate) async fn execute_send_reply(
    app: &AppHandle,
    ticket: u64,
    draft: &BotPendingDraft,
) -> Result<(), String> {
    let state = app.state::<AppState>();
    crate::commands::chat::ensure_not_passcode_locked(&state.passcode_locked)?;
    let mgr = app.state::<BotManager>();
    let slot = &draft.profile_key;
    let thread = &draft.thread_id;
    let stopped = "Bot đã dừng hoặc cấu hình đã thay đổi.";
    if mgr.permit(ticket, slot).await.is_none() { return Err(stopped.into()); }
    let page = parallel::query_profile_internal(app, slot, Query::Page {
        epoch: draft.epoch, thread: thread.clone(), before: None, local_only: true
    }).await?;
    let target = checked_target(
        &page,
        &draft.trigger_id,
        &draft.observed_tail_id,
        &draft.sender_id,
        thread,
    )
    .ok_or("Hội thoại đã thay đổi. Hãy kiểm tra tin gốc và tin mới nhất trước khi gửi.")?;

    let query = {
        let _lease = mgr.permit(ticket, slot).await.ok_or(stopped)?;
        let cfg = mgr.config.lock().await;
        if cfg.blacklist_thread_ids.contains(thread) || cfg.blacklist_sender_ids.contains(&draft.sender_id)
            || cfg.thread_rules.get(thread).is_some_and(|rule| !rule.enabled)
        {
            return Err("Hội thoại hoặc người gửi đã bị chặn.".into());
        }
        let query = match draft.action.as_str() {
            "react" => {
                cfg.roles.iter().find(|r| r.id == draft.role_id)
                    .filter(|r| r.allow_reactions).ok_or("Vai trò không cho phép thả cảm xúc.")?;
                let emoji = draft.emoji.as_deref().filter(|s| matches!(*s, "❤️" | "👍" | "😆" | "😮"))
                    .ok_or("Cảm xúc không hợp lệ.")?;
                Query::React {
                    epoch: draft.epoch, thread: thread.clone(),
                    msg_id: target.to_owned(), emoji: emoji.to_owned()
                }
            }
            "reply" | "quote_reply" if !draft.reply_text.trim().is_empty() => Query::Send {
                epoch: draft.epoch, thread: thread.clone(), text: draft.reply_text.trim().to_owned(),
                reply_to: draft.quote_msg_id.as_ref().map(|_| target.to_owned()),
            },
            _ => return Err("Phản hồi không hợp lệ.".into()),
        };
        let mut guard = mgr.guard.lock().await;
        guard.reserve_delivery(&cfg, thread, now_ms()).map_err(|reason| {
            format!("Bot đang tạm dừng hoặc đã đạt giới hạn gửi ({reason}).")
        })?;
        query
    };
    let sent = parallel::query_profile_internal(app, slot, query).await?;
    if let Some(_lease) = mgr.permit(ticket, slot).await {
        mgr.guard.lock().await.record_bot_sent(thread, sent.get("id").and_then(Value::as_str),
            &draft.reply_text, now_ms());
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
        let target = |p: &Value| checked_target(p, "10", "11", "a", "group");
        assert_eq!(target(&page), Some("10"));
        assert_eq!(checked_target(&page, "11", "11", "b", "group"), Some("11"));
        for field in ["recalled", "outgoing"] {
            for index in 0..=1 {
                let mut changed = page.clone();
                changed["messages"][index][field] = true.into();
                assert_eq!(target(&changed), None);
            }
        }
        let mut removed = page.clone();
        removed["messages"].as_array_mut().unwrap().remove(0);
        assert_eq!(target(&removed), None);
        let mut changed = page.clone();
        changed["messages"][0]["senderId"] = "c".into();
        assert_eq!(target(&changed), None);
        changed = page.clone();
        changed["messages"][1]["id"] = "12".into();
        assert_eq!(target(&changed), None);
        let direct = serde_json::json!({"messages": [
            {"id":"dm", "senderId":"", "outgoing":false, "recalled":false}
        ]});
        assert_eq!(checked_target(&direct, "dm", "dm", "a", "a"), Some("dm"));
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
}
