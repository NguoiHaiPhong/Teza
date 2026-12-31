//! Phase 2 3-Tier Memory (Contact Style Profiles + Thread-Isolated Topic Memory)
//! and opt-in selective seeding from the Primary Account.
use std::collections::HashSet;
use zalo_core::chat::{strip_vi_accents, FolderFilter, MessageDto, ThreadKind};

use crate::AppState;

use super::storage::{sanitize_contact, sanitize_topic};
use super::types::{
    BotContactProfile, BotMemoryStore, BotPrimarySeedCandidate, BotSeedFromPrimaryRequest,
    BotSeedResult, BotTopicMemory,
};

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Format ONLY Tier-2 (communication style of active senders) and Tier-3 (topic memory of THIS exact thread_id).
/// Never pulls topic facts from any other thread to prevent cross-thread data leakage.
pub(crate) fn build_memory_context(
    store: &BotMemoryStore,
    thread_id: &str,
    sender_ids: &[String],
    is_group: bool,
) -> String {
    // Group prompts are scoped exclusively to the group's topic. Personal notes,
    // nicknames and style fields can contain private details from direct chats.
    let sender_ids = if is_group { &[][..] } else { sender_ids };
    let mut sections = Vec::new();

    let mut seen = HashSet::new();
    let mut contact_lines = Vec::new();
    for sid in sender_ids {
        let clean = sid.trim();
        if clean.is_empty() || !seen.insert(clean.to_string()) {
            continue;
        }
        if let Some(c) = store.contacts.get(clean) {
            let mut parts = Vec::new();
            let name = if !c.alias.is_empty() {
                format!("{} ({})", c.alias, c.display_name)
            } else {
                c.display_name.clone()
            };
            if !name.is_empty() {
                parts.push(format!("Tên: {name}"));
            }
            if !c.addressing_style.is_empty() {
                parts.push(format!("Xưng hô: {}", c.addressing_style));
            }
            if !c.tone.is_empty() {
                parts.push(format!("Phong cách: {}", c.tone));
            }
            if !c.interests.is_empty() {
                parts.push(format!("Chủ đề quan tâm: {}", c.interests));
            }
            if !c.notes.is_empty() {
                parts.push(format!("Ghi chú: {}", c.notes));
            }
            if !parts.is_empty() {
                contact_lines.push(format!("- {}", parts.join(" | ")));
            }
        }
    }
    if !contact_lines.is_empty() {
        sections.push(format!(
            "[Hồ sơ phong cách giao tiếp của người đang nhắn]\n{}",
            contact_lines.join("\n")
        ));
    }

    if let Some(topic) = store.topics.get(thread_id) {
        let mut tlines = Vec::new();
        if !topic.summary.is_empty() {
            tlines.push(format!("- Bối cảnh nhóm/hội thoại: {}", topic.summary));
        }
        if !topic.open_items.is_empty() {
            tlines.push(format!("- Việc đang theo dõi: {}", topic.open_items));
        }
        if !topic.facts.is_empty() {
            tlines.push(format!("- Thông tin đã ghi nhớ: {}", topic.facts));
        }
        if !tlines.is_empty() {
            sections.push(format!(
                "[Trí nhớ chủ đề riêng của hội thoại này]\n{}",
                tlines.join("\n")
            ));
        }
    }

    sections.join("\n\n")
}

/// Instant, zero-quota Vietnamese/English style heuristic extracted strictly from a speaker's messages.
pub(crate) fn extract_style_from_texts(texts: &[String]) -> (String, String) {
    if texts.is_empty() {
        return (String::new(), String::new());
    }
    let mut joined = String::new();
    let mut total_chars = 0usize;
    let mut emoji_hits = 0usize;
    let mut polite_hits = 0usize;
    let mut casual_hits = 0usize;
    for t in texts {
        total_chars += t.chars().count();
        if t.chars().any(|c| c as u32 >= 0x1F300) || t.contains(":)") || t.contains(":))") {
            emoji_hits += 1;
        }
        let low = strip_vi_accents(t).to_lowercase();
        if low.contains(" a ") || low.ends_with(" a") || low.contains("vang") || low.contains("cam on") {
            polite_hits += 1;
        }
        if low.contains("haha") || low.contains("hihi") || low.contains("kkk") || low.contains("nha") || low.contains("nhe") {
            casual_hits += 1;
        }
        joined.push(' ');
        joined.push_str(&low);
    }
    let addressing = if joined.contains(" anh ") && joined.contains(" em ") {
        "Anh / Em".to_string()
    } else if joined.contains(" chi ") && joined.contains(" em ") {
        "Chị / Em".to_string()
    } else if joined.contains(" sep ") {
        "Sếp / Em (lịch sự)".to_string()
    } else if joined.contains(" ban ") || joined.contains(" minh ") {
        "Bạn / Mình".to_string()
    } else if joined.contains(" ong ") || joined.contains(" ba ") || joined.contains(" tao ") {
        "Thân thiết (bạn bè)".to_string()
    } else {
        String::new()
    };

    let avg_len = total_chars / texts.len().max(1);
    let mut tone_parts = Vec::new();
    if avg_len <= 32 {
        tone_parts.push("nhắn ngắn gọn");
    } else if avg_len >= 110 {
        tone_parts.push("diễn đạt chi tiết");
    }
    if polite_hits * 3 >= texts.len() {
        tone_parts.push("lịch sự");
    }
    if casual_hits * 4 >= texts.len() || emoji_hits * 3 >= texts.len() {
        tone_parts.push("vui vẻ, thân mật");
    }
    if tone_parts.is_empty() {
        tone_parts.push("tự nhiên, trung lập");
    }
    (addressing, tone_parts.join(", "))
}

pub(crate) fn update_contact_observation(
    store: &mut BotMemoryStore,
    sender_id: &str,
    sender_name: &str,
    new_texts: &[String],
    ai_style_note: Option<&str>,
) {
    let sid = sender_id.trim();
    if sid.is_empty() {
        return;
    }
    let (addr, tone) = extract_style_from_texts(new_texts);
    let entry = store
        .contacts
        .entry(sid.to_string())
        .or_insert_with(|| BotContactProfile {
            sender_id: sid.to_string(),
            display_name: sender_name.trim().to_string(),
            source: "learned".to_string(),
            ..Default::default()
        });
    if !sender_name.trim().is_empty() && entry.display_name.is_empty() {
        entry.display_name = sender_name.trim().to_string();
    }
    if entry.addressing_style.is_empty() && !addr.is_empty() {
        entry.addressing_style = addr;
    }
    if entry.tone.is_empty() && !tone.is_empty() {
        entry.tone = tone;
    }
    if let Some(note) = ai_style_note.map(str::trim).filter(|s| !s.is_empty()) {
        if !entry.notes.contains(note) {
            if !entry.notes.is_empty() {
                entry.notes.push_str("; ");
            }
            entry.notes.push_str(note);
        }
    }
    entry.message_count = entry.message_count.saturating_add(new_texts.len() as u32);
    entry.updated_ts = now_ms();
    *entry = sanitize_contact(entry.clone());
}

pub(crate) fn update_topic_observation(
    store: &mut BotMemoryStore,
    thread_id: &str,
    thread_title: &str,
    ai_topic_note: Option<&str>,
    msg_increment: u32,
) {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return;
    }
    let entry = store
        .topics
        .entry(tid.to_string())
        .or_insert_with(|| BotTopicMemory {
            thread_id: tid.to_string(),
            thread_title: thread_title.trim().to_string(),
            source: "learned".to_string(),
            ..Default::default()
        });
    if !thread_title.trim().is_empty() {
        entry.thread_title = thread_title.trim().to_string();
    }
    if let Some(note) = ai_topic_note.map(str::trim).filter(|s| !s.is_empty()) {
        if !entry.summary.contains(note) {
            if entry.summary.is_empty() {
                entry.summary = note.to_string();
            } else {
                entry.summary = format!("{}\n{}", entry.summary, note);
            }
        }
    }
    entry.message_count = entry.message_count.saturating_add(msg_increment);
    entry.updated_ts = now_ms();
    *entry = sanitize_topic(entry.clone());
}

pub(crate) async fn list_primary_seed_candidates(
    state: &AppState,
) -> Result<Vec<BotPrimarySeedCandidate>, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || {
        let threads = reader
            .list_threads(FolderFilter::All)
            .map_err(|e| e.to_string())?;
        let mut out: Vec<BotPrimarySeedCandidate> = threads
            .into_iter()
            .filter(|t| !t.is_hidden && !t.is_archived && t.kind != ThreadKind::Cloud)
            .map(|t| BotPrimarySeedCandidate {
                thread_id: t.id,
                title: t.title,
                alias: t.alias,
                kind: match t.kind {
                    ThreadKind::Group => "group".to_string(),
                    ThreadKind::Direct => "direct".to_string(),
                    ThreadKind::Cloud => "cloud".to_string(),
                },
                last_ts: t.last_ts,
            })
            .collect();
        out.sort_by_key(|a| std::cmp::Reverse(a.last_ts));
        Ok(out)
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Opt-in selective seeding from the primary account's local store into the bot's isolated memory.
/// Only imports what the user explicitly selected:
/// - Contact directory & aliases (names/nicknames only, zero messages)
/// - Communication style cues from user-selected threads (no raw secrets)
/// - Group topic overview strictly bound to the exact same `thread_id`
pub(crate) async fn seed_from_primary(
    state: &AppState,
    mem: &mut BotMemoryStore,
    req: &BotSeedFromPrimaryRequest,
) -> Result<BotSeedResult, String> {
    let reader = state.store_reader.read().await.clone();
    let import_dir = req.import_contact_directory;
    if req.style_thread_ids.len() > 40 || req.topic_thread_ids.len() > 30 {
        return Err("Mỗi lần chỉ chọn tối đa 40 hội thoại học phong cách và 30 chủ đề.".into());
    }
    let style_tids: Vec<String> = {
        let mut seen = std::collections::HashSet::new();
        req.style_thread_ids
            .iter()
            .filter(|id| seen.insert((*id).clone()))
            .cloned()
            .collect()
    };
    let topic_tids: Vec<String> = {
        let mut seen = std::collections::HashSet::new();
        req.topic_thread_ids
            .iter()
            .filter(|id| seen.insert((*id).clone()))
            .cloned()
            .collect()
    };

    let (dir_threads, style_samples, topic_samples) = tokio::task::spawn_blocking(move || {
        let all_threads = reader
            .list_threads(FolderFilter::All)
            .map_err(|e| e.to_string())?;
        let visible_threads: Vec<_> = all_threads
            .into_iter()
            .filter(|t| !t.is_hidden && !t.is_archived && t.kind != ThreadKind::Cloud)
            .collect();

        let mut styles: Vec<(String, String, Vec<String>)> = Vec::new();
        for tid in &style_tids {
            let Some(th) = visible_threads.iter().find(|t| &t.id == tid) else {
                continue;
            };
            if let Ok(msgs) = reader.load_messages_before(tid, None, None, 60) {
                let mut by_sender: std::collections::HashMap<String, (String, Vec<String>)> =
                    std::collections::HashMap::new();
                for m in msgs.into_iter().filter(|m| !m.is_recalled && !m.is_outgoing) {
                    let text = m.text.trim();
                    if text.is_empty() || text.starts_with('[') {
                        continue;
                    }
                    let sid = if !m.sender_id.trim().is_empty() {
                        m.sender_id.clone()
                    } else if th.kind == ThreadKind::Direct {
                        tid.clone()
                    } else {
                        continue;
                    };
                    let entry = by_sender
                        .entry(sid)
                        .or_insert_with(|| (m.sender_name.clone(), Vec::new()));
                    if entry.0.is_empty() && !m.sender_name.is_empty() {
                        entry.0 = m.sender_name.clone();
                    }
                    entry.1.push(text.chars().take(240).collect());
                }
                for (sid, (sname, texts)) in by_sender {
                    if !texts.is_empty() {
                        styles.push((sid, sname, texts));
                    }
                }
            }
        }

        let mut topics: Vec<(String, String, Vec<MessageDto>)> = Vec::new();
        for tid in &topic_tids {
            let Some(th) = visible_threads.iter().find(|t| &t.id == tid) else {
                continue;
            };
            if let Ok(msgs) = reader.load_messages_before(tid, None, None, 35) {
                let clean: Vec<MessageDto> = msgs
                    .into_iter()
                    .filter(|m| !m.is_recalled && !m.text.trim().is_empty())
                    .collect();
                if !clean.is_empty() {
                    let title = if th.alias.trim().is_empty() {
                        th.title.clone()
                    } else {
                        th.alias.clone()
                    };
                    topics.push((tid.clone(), title, clean));
                }
            }
        }

        let contacts_only = if import_dir {
            let mut directs: Vec<_> = visible_threads
                .into_iter()
                .filter(|t| t.kind == ThreadKind::Direct)
                .collect();
            directs.sort_by_key(|t| std::cmp::Reverse(t.last_ts));
            directs
                .into_iter()
                .take(super::storage::MAX_CONTACTS)
                .map(|t| (t.id, t.title, t.alias))
                .collect()
        } else {
            Vec::new()
        };

        Ok::<_, String>((contacts_only, styles, topics))
    })
    .await
    .map_err(|e| e.to_string())??;

    let ts = now_ms();
    let mut contacts_imported = 0usize;
    for (uid, title, alias) in dir_threads {
        if !mem.contacts.contains_key(&uid) && mem.contacts.len() >= super::storage::MAX_CONTACTS {
            break;
        }
        let existing = mem.contacts.get(&uid);
        let merged = BotContactProfile {
            sender_id: uid.clone(),
            display_name: if !title.trim().is_empty() {
                title
            } else {
                existing.map(|c| c.display_name.clone()).unwrap_or_default()
            },
            alias: if !alias.trim().is_empty() {
                alias
            } else {
                existing.map(|c| c.alias.clone()).unwrap_or_default()
            },
            addressing_style: existing.map(|c| c.addressing_style.clone()).unwrap_or_default(),
            tone: existing.map(|c| c.tone.clone()).unwrap_or_default(),
            interests: existing.map(|c| c.interests.clone()).unwrap_or_default(),
            notes: existing.map(|c| c.notes.clone()).unwrap_or_default(),
            source: existing
                .map(|c| c.source.clone())
                .unwrap_or_else(|| "seeded_primary".to_string()),
            message_count: existing.map(|c| c.message_count).unwrap_or(0),
            updated_ts: ts,
        };
        mem.contacts.insert(uid, sanitize_contact(merged));
        contacts_imported += 1;
    }

    let mut styles_learned = 0usize;
    for (sid, sname, texts) in style_samples {
        let (addr, tone) = extract_style_from_texts(&texts);
        let entry = mem
            .contacts
            .entry(sid.clone())
            .or_insert_with(|| BotContactProfile {
                sender_id: sid.clone(),
                display_name: sname.clone(),
                source: "seeded_primary".to_string(),
                ..Default::default()
            });
        if entry.display_name.is_empty() && !sname.is_empty() {
            entry.display_name = sname;
        }
        if !addr.is_empty() {
            entry.addressing_style = addr;
        }
        if !tone.is_empty() {
            entry.tone = tone;
        }
        entry.message_count = entry.message_count.saturating_add(texts.len() as u32);
        entry.updated_ts = ts;
        *entry = sanitize_contact(entry.clone());
        styles_learned += 1;
    }

    let mut topics_seeded = 0usize;
    for (tid, title, msgs) in topic_samples {
        // Build a compact, factual topic digest scoped strictly to this exact thread_id.
        let mut recent_lines = Vec::new();
        for m in msgs.iter().rev().take(8).rev() {
            let line: String = m.text.trim().replace('\n', " ").chars().take(100).collect();
            if !line.is_empty() {
                recent_lines.push(format!("{}: {}", m.sender_name, line));
            }
        }
        let summary = format!(
            "Chủ đề nạp từ tài khoản chính ({} tin gần nhất):\n{}",
            recent_lines.len(),
            recent_lines.join(" | ")
        );
        let existing = mem.topics.get(&tid);
        let record = BotTopicMemory {
            thread_id: tid.clone(),
            thread_title: title,
            summary,
            open_items: existing.map(|t| t.open_items.clone()).unwrap_or_default(),
            facts: existing.map(|t| t.facts.clone()).unwrap_or_default(),
            source: "seeded_primary".to_string(),
            message_count: msgs.len() as u32,
            updated_ts: ts,
        };
        mem.topics.insert(tid, sanitize_topic(record));
        topics_seeded += 1;
    }

    Ok(BotSeedResult {
        contacts_imported,
        styles_learned,
        topics_seeded,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn memory_context_strictly_isolates_topic_memory_by_thread_id() {
        let mut store = BotMemoryStore::default();
        store.contacts.insert(
            "u1".into(),
            BotContactProfile {
                sender_id: "u1".into(),
                display_name: "Phong".into(),
                alias: "Phong IT".into(),
                notes: "private note".into(),
                addressing_style: "Anh / Em".into(),
                tone: "ngắn gọn, thân thiện".into(),
                ..Default::default()
            },
        );
        store.topics.insert(
            "group_secret".into(),
            BotTopicMemory {
                thread_id: "group_secret".into(),
                thread_title: "Quản lý".into(),
                summary: "Lương tháng 12 bí mật".into(),
                ..Default::default()
            },
        );
        store.topics.insert(
            "group_public".into(),
            BotTopicMemory {
                thread_id: "group_public".into(),
                thread_title: "CSKH".into(),
                summary: "Hỗ trợ đơn hàng mới".into(),
                ..Default::default()
            },
        );

        let direct = build_memory_context(&store, "u1", &["u1".into()], false);
        assert!(direct.contains("Phong IT") && direct.contains("private note"));
        let ctx = build_memory_context(&store, "group_public", &["u1".into()], true);
        assert!(!ctx.contains("Phong IT"));
        assert!(!ctx.contains("private note"));
        assert!(ctx.contains("Hỗ trợ đơn hàng mới"));
        assert!(!ctx.contains("Lương tháng 12 bí mật"));
    }

    #[test]
    fn extract_style_detects_vietnamese_addressing_and_tone() {
        let msgs = vec![
            "Dạ vâng anh ạ, em cảm ơn anh nhiều nha".into(),
            "Em gửi anh file này ạ :)".into(),
        ];
        let (addr, tone) = extract_style_from_texts(&msgs);
        assert_eq!(addr, "Anh / Em");
        assert!(tone.contains("lịch sự"));
    }
}
