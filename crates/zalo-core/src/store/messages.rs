use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use std::collections::{BTreeMap, HashMap, HashSet};

use super::{
    fts_delete_row_in_tx, fts_upsert_row_in_tx, is_placeholder_thread_title, msg_aad, thread_aad,
    translation_aad, DbCipher, ImageDownloadContext, IncomingSeenMeta, MessageStore,
    MEDIA_CDN_STATUS_EXPIRED,
};
use crate::chat::parser::{
    canonicalize_reaction_emoji, clean_group_id, enrich_quote_from_original, format_thread_preview,
    normalize_media_url, normalize_ts_ms, quote_needs_enrichment,
};
use crate::chat::{
    sanitize_text_styles, strip_vi_accents, MessageDto, MessageMention, PollDto, QuoteRef,
    ReactionActorSummary, ReactionSummary, TextStyleSpanDto, ThreadDto,
};
use crate::translate::TranslationResult;

type ReactionActorsMap = BTreeMap<String, BTreeMap<String, u32>>;

struct MediaUrlMatchKeys {
    full: String,
    host_and_path: String,
    path: String,
    unique_stem: Option<String>,
}

fn is_generic_media_stem(stem: &str) -> bool {
    matches!(
        stem,
        "photo.jpg"
            | "photo.jpeg"
            | "photo.png"
            | "photo.webp"
            | "image.jpg"
            | "image.jpeg"
            | "image.png"
            | "image.webp"
            | "thumb.jpg"
            | "thumb.jpeg"
            | "thumb.png"
            | "thumbnail.jpg"
            | "thumbnail.jpeg"
            | "thumbnail.png"
            | "media.jpg"
            | "media.png"
            | "default.jpg"
            | "default.png"
    )
}

fn media_url_match_keys(raw: &str) -> Option<MediaUrlMatchKeys> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let strict_norm = normalize_media_url(trimmed);
    let norm_raw = if !strict_norm.is_empty() {
        strict_norm.to_ascii_lowercase()
    } else {
        let unescaped = if trimmed.contains(r"\/") {
            trimmed.replace(r"\/", "/")
        } else {
            trimmed.to_string()
        };
        let candidate = if unescaped.starts_with("//") {
            format!("https:{unescaped}")
        } else {
            unescaped
        };
        if let Ok(parsed) = reqwest::Url::parse(&candidate) {
            if matches!(parsed.scheme(), "http" | "https") && parsed.host_str().is_some() {
                parsed.to_string().to_ascii_lowercase()
            } else {
                String::new()
            }
        } else if candidate.starts_with('/') {
            candidate.to_ascii_lowercase()
        } else {
            String::new()
        }
    };
    if norm_raw.is_empty() {
        return None;
    }
    let mut norm = if let Some(rest) = norm_raw.strip_prefix("http://") {
        format!("https://{rest}")
    } else {
        norm_raw
    };
    if let Some(idx) = norm.find("://") {
        let rest = &norm[idx + 3..];
        if let Some(no_www) = rest.strip_prefix("www.") {
            norm = format!("{}://{no_www}", &norm[..idx]);
        }
    }
    while norm.ends_with('/') && norm.len() > 9 {
        norm.pop();
    }
    let without_frag = norm.split('#').next().unwrap_or(&norm);
    let without_query = without_frag.split('?').next().unwrap_or(without_frag).trim_end_matches('/');
    let (host_and_path, path) = if let Some(idx) = without_query.find("://") {
        let rest = &without_query[idx + 3..];
        let rest_clean = rest.strip_prefix("www.").unwrap_or(rest).trim_end_matches('/');
        let p = rest_clean
            .find('/')
            .map(|s| rest_clean[s..].trim_end_matches('/').to_string())
            .unwrap_or_default();
        (rest_clean.to_string(), p)
    } else if without_query.starts_with('/') {
        (String::new(), without_query.to_string())
    } else {
        (String::new(), String::new())
    };
    let unique_stem = path
        .split('/')
        .rfind(|seg| !seg.is_empty())
        .filter(|seg| seg.len() >= 14 && !is_generic_media_stem(seg))
        .map(str::to_string);
    Some(MediaUrlMatchKeys {
        full: norm,
        host_and_path,
        path,
        unique_stem,
    })
}

fn score_media_url_keys(target: &MediaUrlMatchKeys, candidate: &MediaUrlMatchKeys) -> u8 {
    if !target.full.is_empty() && target.full == candidate.full {
        return 4;
    }
    if !target.host_and_path.is_empty()
        && target.host_and_path == candidate.host_and_path
        && (target.host_and_path.contains('.') || target.host_and_path.contains(':'))
    {
        return 3;
    }
    if target.path.len() >= 8 && target.path == candidate.path {
        return 2;
    }
    if let (Some(a), Some(b)) = (target.unique_stem.as_deref(), candidate.unique_stem.as_deref()) {
        if a == b {
            return 1;
        }
    }
    0
}

fn extract_http_urls_from_text(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let next_pos = [lower.find("https://"), lower.find("http://")]
            .into_iter()
            .flatten()
            .min();
        let Some(pos) = next_pos else {
            break;
        };
        let tail = &rest[pos..];
        let end = tail
            .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | '<' | '>'))
            .unwrap_or(tail.len());
        let candidate = tail[..end].trim_end_matches(|c: char| {
            matches!(c, '.' | ',' | ';' | ':' | '!' | '?' | ')' | ']' | '}')
        });
        if candidate.len() >= 10 && !out.iter().any(|existing| existing == candidate) {
            out.push(candidate.to_string());
        }
        rest = &tail[end..];
    }
    out
}

fn normalize_quote_hint_text(raw: &str) -> String {
    raw.split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_generic_quote_hint_text(norm: &str) -> bool {
    matches!(
        norm,
        "" | "[hình ảnh]"
            | "[ảnh]"
            | "[photo]"
            | "[image]"
            | "[video]"
            | "[tập tin]"
            | "[tệp]"
            | "[file]"
            | "[tin nhắn thoại]"
            | "[voice]"
            | "[nhãn dán]"
            | "[sticker]"
            | "[liên kết]"
            | "[link]"
            | "[ảnh gif]"
            | "[gif]"
            | "[tin nhắn đính kèm]"
            | "[tệp đính kèm]"
            | "[đính kèm]"
            | "[attachment]"
    )
}

fn score_candidate_against_jump_hints(
    candidate: &MessageDto,
    target_url_keys: &[MediaUrlMatchKeys],
    norm_text_hint: Option<&str>,
) -> u8 {
    let mut best_url_score = 0u8;
    if !target_url_keys.is_empty() {
        let mut candidate_urls: Vec<String> = Vec::with_capacity(4);
        if let Some(u) = candidate.thumb_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            candidate_urls.push(u.to_string());
        }
        if let Some(u) = candidate.attachment_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            candidate_urls.push(u.to_string());
        }
        if let Some(u) = candidate.attachment_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            if u.to_ascii_lowercase().contains("http://") || u.to_ascii_lowercase().contains("https://") {
                candidate_urls.extend(extract_http_urls_from_text(u));
            }
        }
        if !candidate.text.is_empty() {
            candidate_urls.extend(extract_http_urls_from_text(&candidate.text));
        }
        for cu in &candidate_urls {
            let Some(cand_keys) = media_url_match_keys(cu) else {
                continue;
            };
            for tk in target_url_keys {
                let s = score_media_url_keys(tk, &cand_keys);
                if s > best_url_score {
                    best_url_score = s;
                }
            }
        }
    }
    if best_url_score > 0 {
        return best_url_score.saturating_add(4); // 5..8
    }

    if let Some(hint_norm) = norm_text_hint {
        let fields = [
            candidate.text.as_str(),
            candidate.attachment_name.as_deref().unwrap_or(""),
            candidate.attachment_url.as_deref().unwrap_or(""),
        ];
        for raw_field in fields {
            let field_norm = normalize_quote_hint_text(raw_field);
            if field_norm.is_empty() {
                continue;
            }
            if field_norm == hint_norm {
                return 3;
            }
            if hint_norm.chars().count() >= 6
                && (field_norm.contains(hint_norm) || hint_norm.contains(field_norm.as_str()))
            {
                return 2;
            }
        }
    }

    0
}

fn parse_reaction_actors_json(plain: &str) -> ReactionActorsMap {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(plain) else {
        return BTreeMap::new();
    };
    let Some(obj) = val.as_object() else {
        return BTreeMap::new();
    };
    let mut out: ReactionActorsMap = BTreeMap::new();
    for (actor_key, entry) in obj {
        match entry {
            serde_json::Value::String(emoji_raw) => {
                if let Some(canon) = canonicalize_reaction_emoji(emoji_raw) {
                    *out.entry(actor_key.clone()).or_default().entry(canon).or_insert(0) += 1;
                }
            }
            serde_json::Value::Object(emoji_map) => {
                let inner = out.entry(actor_key.clone()).or_default();
                for (emoji_raw, cnt_val) in emoji_map {
                    let cnt = cnt_val.as_u64().unwrap_or(1).clamp(1, 999) as u32;
                    if let Some(canon) = canonicalize_reaction_emoji(emoji_raw) {
                        let e = inner.entry(canon).or_insert(0);
                        *e = e.saturating_add(cnt).min(999);
                    }
                }
                if inner.is_empty() {
                    out.remove(actor_key);
                }
            }
            _ => {}
        }
    }
    out
}

fn reaction_actors_to_summaries(actors: &ReactionActorsMap) -> Vec<ReactionActorSummary> {
    let mut out = Vec::new();
    for (actor_key, emoji_counts) in actors {
        let me = actor_key == "__me__";
        let actor_id = if me {
            "me".to_string()
        } else {
            actor_key
                .strip_prefix("u:")
                .unwrap_or(actor_key)
                .to_string()
        };
        for (emoji, &count) in emoji_counts {
            if count > 0 {
                out.push(ReactionActorSummary {
                    actor_id: actor_id.clone(),
                    emoji: emoji.clone(),
                    count,
                    me,
                });
            }
        }
    }
    out
}

pub(super) fn summaries_to_reaction_actors_map(
    summaries: &[ReactionActorSummary],
) -> ReactionActorsMap {
    let mut out: ReactionActorsMap = BTreeMap::new();
    for s in summaries {
        if s.count == 0 {
            continue;
        }
        let Some(canon) = canonicalize_reaction_emoji(&s.emoji) else {
            continue;
        };
        let key = if s.me || s.actor_id.eq_ignore_ascii_case("me") || s.actor_id == "__me__" {
            "__me__".to_string()
        } else {
            let trimmed = s.actor_id.trim();
            if trimmed.is_empty() || trimmed == "0" {
                continue;
            }
            if trimmed.starts_with("u:") {
                trimmed.to_string()
            } else {
                format!("u:{trimmed}")
            }
        };
        let entry = out.entry(key).or_default().entry(canon).or_insert(0);
        *entry = (*entry).max(s.count.min(999));
    }
    out
}

type UpsertMessageRowOutput = (i64, String, String, Vec<String>);

pub type BatchUpsertPersistedOutput = (HashSet<(String, String)>, Vec<String>);

pub const MSG_INDEX_PHOTO: i64 = 1 << 0;
pub const MSG_INDEX_VIDEO: i64 = 1 << 1;
pub const MSG_INDEX_FILE: i64 = 1 << 2;
pub const MSG_INDEX_VOICE: i64 = 1 << 3;
pub const MSG_INDEX_LINK: i64 = 1 << 4;
pub const MSG_INDEX_PINNED: i64 = 1 << 5;
pub const MSG_INDEX_POLL: i64 = 1 << 6;

fn is_external_web_page_url(candidate: &str) -> bool {
    let trimmed = candidate.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return false;
    }
    if crate::session::normalize_allowed_gif_url(trimmed).is_ok() {
        return false;
    }
    let path = lower.split(['?', '#']).next().unwrap_or(&lower);
    ![
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".mp4", ".mov", ".webm",
        ".mkv", ".aac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".amr",
    ]
    .iter()
    .any(|ext| path.ends_with(ext))
}

pub fn compute_message_index_mask(
    msg_id: &str,
    msg_type: &str,
    text: &str,
    is_recalled: bool,
    is_pinned: bool,
    attachment_url: Option<&str>,
    attachment_name: Option<&str>,
) -> i64 {
    let mt_trimmed = msg_type.trim();
    let mt_lower = mt_trimmed.to_ascii_lowercase();
    let mut mask: i64 = 0;

    if mt_lower.contains("poll")
        || is_synthetic_poll_msg_id(msg_id)
        || attachment_name.is_some_and(|n| n.starts_with("teza-poll:"))
    {
        mask |= MSG_INDEX_POLL;
    }

    if is_recalled {
        return mask;
    }

    if is_pinned {
        mask |= MSG_INDEX_PINNED;
    }

    let att_name_is_web_url = attachment_name.is_some_and(is_external_web_page_url);
    let att_url_is_web_url = attachment_url.is_some_and(is_external_web_page_url);
    let text_lower = text.to_ascii_lowercase();
    let att_name_lower = attachment_name
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if text_lower.contains("http://")
        || text_lower.contains("https://")
        || att_name_is_web_url
        || att_url_is_web_url
        || ((mt_lower.contains("recommended") || mt_lower.contains("link") || mt_lower.ends_with(".url"))
            && (att_name_lower.contains("http://") || att_name_lower.contains("https://")))
    {
        mask |= MSG_INDEX_LINK;
    }

    let excluded_media_type = mt_lower.contains("sticker")
        || mt_lower.contains("reminder")
        || mt_lower.contains("poll")
        || mt_lower == "chat.card"
        || mt_lower.contains("recommended")
        || mt_lower.contains("ecard")
        || mt_lower.ends_with(".link")
        || mt_lower.ends_with(".url")
        || att_name_is_web_url
        || matches!(
            mt_lower.as_str(),
            "chat.link"
                | "chat.link.new"
                | "share.link"
                | "link"
                | "link.preview"
                | "chat.url"
                | "share.url"
                | "url"
                | "chat.web"
                | "chat.location"
                | "chat.location.new"
                | "chat.list.action"
                | "chat.webcontent"
                | "chat.webcontent.v2"
                | "chat.recommended"
                | "chat.ecard"
        )
        || matches!(mt_trimmed, "4" | "13" | "17" | "35" | "36" | "38" | "40" | "43");

    if !excluded_media_type {
        if let Some(raw_url) = attachment_url.map(str::trim).filter(|s| !s.is_empty()) {
            let is_zalo_media = crate::session::normalize_allowed_media_url(raw_url).is_ok();
            if let Ok(normalized_url) = crate::session::normalize_allowed_gif_url(raw_url) {
                let url_lower = normalized_url.as_str().to_lowercase();
                if !url_lower.contains("/reminder_") && !url_lower.contains("/reminder-") {
                    let is_video = is_zalo_media
                        && (mt_lower.contains("video")
                            || mt_trimmed == "18"
                            || mt_trimmed == "44"
                            || [".mp4", ".mov", ".webm"]
                                .iter()
                                .any(|ext| url_lower.contains(ext)));
                    let is_photo = !is_video
                        && (!is_zalo_media
                            || mt_lower.contains("photo")
                            || mt_lower.contains("doodle")
                            || mt_trimmed == "2"
                            || mt_trimmed == "5"
                            || mt_trimmed == "11"
                            || mt_trimmed == "32"
                            || mt_trimmed == "37"
                            || mt_trimmed == "7"
                            || mt_trimmed == "49"
                            || mt_lower.contains("gif")
                            || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".jxl"]
                                .iter()
                                .any(|ext| url_lower.contains(ext)));
                    let is_voice = is_zalo_media
                        && !is_video
                        && !is_photo
                        && (mt_lower.contains("voice")
                            || mt_trimmed == "3"
                            || mt_trimmed == "31"
                            || [".aac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".amr"]
                                .iter()
                                .any(|ext| url_lower.contains(ext)));
                    if is_video {
                        mask |= MSG_INDEX_VIDEO;
                    } else if is_photo {
                        mask |= MSG_INDEX_PHOTO;
                    } else if is_voice {
                        mask |= MSG_INDEX_VOICE;
                    } else if is_zalo_media {
                        mask |= MSG_INDEX_FILE;
                    }
                }
            }
        }
    }

    mask
}

fn is_synthetic_poll_msg_id(msg_id: &str) -> bool {
    msg_id.starts_with("poll-") || msg_id.starts_with("local-poll-")
}

pub fn is_synthetic_reminder_msg_id(msg_id: &str) -> bool {
    msg_id.starts_with("rem-") || msg_id.starts_with("local-rem-")
}

#[derive(Debug, Clone, Default)]
struct ReminderPayloadMeta {
    title: String,
    start_time: i64,
    repeat: i32,
    reminder_id: String,
    schedule_text: String,
}

fn normalize_reminder_title_for_dedupe(raw: &str) -> String {
    let mut s = raw.trim();
    loop {
        let trimmed = s.trim_start_matches('⏰').trim();
        let lowered = trimmed.to_lowercase();
        if lowered.starts_with("nhắc hẹn:") {
            s = trimmed["nhắc hẹn:".len()..].trim();
        } else if lowered.starts_with("nhac hen:") {
            s = trimmed["nhac hen:".len()..].trim();
        } else if lowered.starts_with("reminder:") {
            s = trimmed["reminder:".len()..].trim();
        } else {
            s = trimmed;
            break;
        }
    }
    let unquoted = s.trim_matches('"').trim_matches('\'').trim();
    unquoted
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

fn is_generic_reminder_title(norm: &str) -> bool {
    norm.is_empty()
        || norm == "nhắc hẹn"
        || norm == "nhac hen"
        || norm == "[nhắc hẹn]"
        || norm == "reminder"
        || norm == "[reminder]"
}

fn parse_reminder_meta_from_message(msg: &MessageDto) -> ReminderPayloadMeta {
    let mut out = ReminderPayloadMeta::default();
    if let Some(raw_json) = msg
        .attachment_name
        .as_deref()
        .and_then(|s| s.strip_prefix("teza-reminder:"))
    {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_json) {
            if let Some(obj) = val.as_object() {
                if let Some(t) = obj.get("title").and_then(|v| v.as_str()) {
                    out.title = t.trim().to_string();
                }
                if let Some(st) = obj
                    .get("startTime")
                    .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
                {
                    out.start_time = if st > 0 { normalize_ts_ms(st) } else { 0 };
                }
                if let Some(rep) = obj
                    .get("repeat")
                    .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
                {
                    out.repeat = rep as i32;
                }
                if let Some(rid) = obj.get("reminderId") {
                    if let Some(s) = rid.as_str() {
                        out.reminder_id = s.trim().to_string();
                    } else if let Some(n) = rid.as_i64() {
                        out.reminder_id = n.to_string();
                    }
                }
                if let Some(sched) = obj.get("scheduleText").and_then(|v| v.as_str()) {
                    out.schedule_text = sched.trim().to_string();
                }
            }
        }
    }
    if out.title.is_empty() {
        let fallback = msg.text.trim();
        if !fallback.is_empty() {
            let norm = normalize_reminder_title_for_dedupe(fallback);
            if !is_generic_reminder_title(&norm) {
                let cleaned = fallback
                    .trim_start_matches("Nhắc hẹn:")
                    .trim_start_matches("nhắc hẹn:")
                    .trim_start_matches('⏰')
                    .trim();
                out.title = cleaned.to_string();
            }
        }
    }
    if out.reminder_id.is_empty() {
        if let Some(rest) = msg.msg_id.strip_prefix("rem-") {
            let trimmed = rest.trim();
            let looks_like_epoch_ms = trimmed.len() == 13
                && trimmed.starts_with('1')
                && trimmed.chars().all(|c| c.is_ascii_digit());
            if !trimmed.is_empty() && !looks_like_epoch_ms {
                out.reminder_id = trimmed.to_string();
            }
        }
    }
    out
}

fn reminders_match_for_dedupe(syn: &MessageDto, real: &MessageDto) -> bool {
    let syn_meta = parse_reminder_meta_from_message(syn);
    let real_meta = parse_reminder_meta_from_message(real);

    if !syn_meta.reminder_id.is_empty() && !real_meta.reminder_id.is_empty() {
        return syn_meta.reminder_id == real_meta.reminder_id;
    }

    let ts_delta = (normalize_ts_ms(real.ts) - normalize_ts_ms(syn.ts)).abs();
    if ts_delta > 180_000 {
        return false;
    }

    if syn_meta.start_time > 0
        && real_meta.start_time > 0
        && (syn_meta.start_time - real_meta.start_time).abs() > 60_000
    {
        return false;
    }

    let syn_title = normalize_reminder_title_for_dedupe(&syn_meta.title);
    let real_title = normalize_reminder_title_for_dedupe(&real_meta.title);
    if !is_generic_reminder_title(&syn_title) && !is_generic_reminder_title(&real_title) {
        if syn_title == real_title {
            return true;
        }
        if ts_delta <= 30_000 && (real_title.contains(&syn_title) || syn_title.contains(&real_title))
        {
            return true;
        }
        return false;
    }

    if ts_delta <= 15_000 && !is_generic_reminder_title(&syn_title) {
        let sched_norm = normalize_reminder_title_for_dedupe(&real_meta.schedule_text);
        if sched_norm.contains(&syn_title) || is_generic_reminder_title(&real_title) {
            return true;
        }
    }
    false
}

fn merge_reminder_meta_into_target(target: &mut MessageDto, donor: &MessageDto) {
    let target_meta = parse_reminder_meta_from_message(target);
    let donor_meta = parse_reminder_meta_from_message(donor);

    let target_norm = normalize_reminder_title_for_dedupe(&target_meta.title);
    let donor_norm = normalize_reminder_title_for_dedupe(&donor_meta.title);
    let title = if !is_generic_reminder_title(&target_norm) {
        target_meta.title
    } else if !is_generic_reminder_title(&donor_norm) {
        donor_meta.title
    } else if !target_meta.title.is_empty() {
        target_meta.title
    } else if !donor_meta.title.is_empty() {
        donor_meta.title
    } else {
        "Nhắc hẹn".to_string()
    };

    let start_time = if target_meta.start_time > 0 {
        target_meta.start_time
    } else {
        donor_meta.start_time
    };
    let repeat = if target_meta.repeat > 0 {
        target_meta.repeat
    } else {
        donor_meta.repeat
    };
    let reminder_id = if !target_meta.reminder_id.is_empty() {
        target_meta.reminder_id
    } else {
        donor_meta.reminder_id
    };
    let schedule_text = if !target_meta.schedule_text.is_empty() {
        target_meta.schedule_text
    } else {
        donor_meta.schedule_text
    };

    let mut meta_obj = serde_json::json!({
        "title": title,
        "startTime": start_time,
        "repeat": repeat,
        "reminderId": reminder_id,
    });
    if !schedule_text.is_empty() {
        meta_obj["scheduleText"] = serde_json::Value::String(schedule_text);
    }

    target.msg_type = "chat.reminder".to_string();
    target.attachment_url = None;
    target.attachment_name = Some(format!("teza-reminder:{meta_obj}"));
    if target.text.trim().is_empty() || is_generic_reminder_title(&normalize_reminder_title_for_dedupe(&target.text)) {
        target.text = format!("Nhắc hẹn: {title}");
    }
}

pub(super) fn parse_poll_dto_from_attachment_name(attachment_name: Option<&str>) -> Option<PollDto> {
    attachment_name
        .and_then(|s| s.strip_prefix("teza-poll:"))
        .and_then(|json| serde_json::from_str::<PollDto>(json).ok())
}

fn parse_teza_card_map(s: Option<&str>) -> Option<serde_json::Map<String, serde_json::Value>> {
    s.and_then(|v| v.strip_prefix("teza-card:"))
        .and_then(|j| serde_json::from_str::<serde_json::Value>(j).ok())
        .and_then(|v| v.as_object().cloned())
}

fn teza_card_field<'a>(map: &'a serde_json::Map<String, serde_json::Value>, key: &str) -> &'a str {
    map.get(key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .unwrap_or("")
}

fn format_contact_card_text(display_name: &str, phone: &str) -> String {
    let name = display_name.trim();
    let ph = phone.trim();
    if !name.is_empty() && !ph.is_empty() && name != ph {
        format!("Danh thiếp: {name} ({ph})")
    } else if !name.is_empty() {
        format!("Danh thiếp: {name}")
    } else if !ph.is_empty() {
        format!("Danh thiếp: {ph}")
    } else {
        "[Danh thiếp]".to_string()
    }
}

fn contact_card_has_backfill(
    existing_att_name: Option<&str>,
    incoming_att_name: Option<&str>,
) -> bool {
    let Some(incoming) = parse_teza_card_map(incoming_att_name) else {
        return false;
    };
    let inc_phone = teza_card_field(&incoming, "phone");
    let inc_qr = teza_card_field(&incoming, "qrCodeUrl");
    let inc_uid = teza_card_field(&incoming, "userId");
    let Some(existing) = parse_teza_card_map(existing_att_name) else {
        return !inc_phone.is_empty() || !inc_qr.is_empty() || !inc_uid.is_empty();
    };
    let cur_phone = teza_card_field(&existing, "phone");
    let cur_qr = teza_card_field(&existing, "qrCodeUrl");
    let cur_uid = teza_card_field(&existing, "userId");
    (cur_phone.is_empty() && !inc_phone.is_empty())
        || (cur_qr.is_empty() && !inc_qr.is_empty())
        || (cur_uid.is_empty() && !inc_uid.is_empty())
}

pub(super) fn merge_contact_card_attachment_name(
    existing_att_name: Option<&str>,
    incoming_att_name: Option<&str>,
) -> Option<(String, String)> {
    let existing = parse_teza_card_map(existing_att_name)?;
    let incoming = parse_teza_card_map(incoming_att_name).unwrap_or_default();
    let pick = |key: &str| -> String {
        let inc = teza_card_field(&incoming, key);
        if !inc.is_empty() {
            inc.to_string()
        } else {
            teza_card_field(&existing, key).to_string()
        }
    };
    let user_id = pick("userId");
    let display_name = pick("displayName");
    let avatar = pick("avatar");
    let phone = pick("phone");
    let qr_code_url = pick("qrCodeUrl");
    let oa_short_link = pick("oaShortLink");
    let mut merged = serde_json::json!({
        "userId": user_id,
        "displayName": display_name,
        "avatar": avatar,
        "phone": phone,
        "qrCodeUrl": qr_code_url,
    });
    if !oa_short_link.is_empty() {
        merged["oaShortLink"] = serde_json::Value::String(oa_short_link);
    }
    let incoming_enriched = (teza_card_field(&existing, "phone").is_empty()
        && !teza_card_field(&incoming, "phone").is_empty())
        || (teza_card_field(&existing, "qrCodeUrl").is_empty()
            && !teza_card_field(&incoming, "qrCodeUrl").is_empty());
    let text = if incoming_enriched || (display_name.is_empty() && !phone.is_empty()) {
        format_contact_card_text(&display_name, &phone)
    } else if display_name.is_empty() {
        "[Danh thiếp]".to_string()
    } else {
        format!("Danh thiếp: {display_name}")
    };
    Some((format!("teza-card:{merged}"), text))
}

fn is_rich_special_card_attachment_name(name: Option<&str>) -> bool {
    name.is_some_and(|s| {
        s.starts_with("teza-oa:")
            || s.starts_with("teza-zinstant:")
            || s.starts_with("teza-location:")
    })
}

fn is_generic_special_card_placeholder_text(text: Option<&str>) -> bool {
    matches!(
        text.map(str::trim),
        None | Some("") | Some("[Tin nhắn]") | Some("[Tin nhắn OA]") | Some("[Vị trí]")
    )
}

fn extract_poll_id_from_message(msg: &MessageDto) -> Option<i64> {
    if let Some(dto) = parse_poll_dto_from_attachment_name(msg.attachment_name.as_deref()) {
        if dto.poll_id > 0 {
            return Some(dto.poll_id);
        }
    }
    msg.msg_id
        .strip_prefix("poll-")
        .or_else(|| msg.msg_id.strip_prefix("local-poll-"))
        .and_then(|rest| rest.trim().parse::<i64>().ok())
        .filter(|&id| id > 0)
}

fn poll_thread_id_candidates(thread_id: &str, extra_thread_id: Option<&str>) -> Vec<String> {
    let mut tid_candidates: Vec<String> = Vec::with_capacity(4);
    for candidate in [Some(thread_id), extra_thread_id].into_iter().flatten() {
        let trimmed = candidate.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !tid_candidates.iter().any(|t| t == trimmed) {
            tid_candidates.push(trimmed.to_string());
        }
        let bare = clean_group_id(trimmed);
        if !bare.is_empty() && !tid_candidates.iter().any(|t| t == bare) {
            tid_candidates.push(bare.to_string());
        }
    }
    tid_candidates
}

pub(super) fn fold_poll_dto(acc: Option<PollDto>, next: Option<PollDto>) -> Option<PollDto> {
    match (acc, next) {
        (Some(existing), Some(incoming)) => {
            Some(crate::chat::threads::merge_poll_dto(&existing, &incoming))
        }
        (Some(existing), None) => Some(existing),
        (None, Some(incoming)) => Some(incoming),
        (None, None) => None,
    }
}

fn format_merged_poll_text(question: &str) -> Option<String> {
    let q = question.trim();
    if !q.is_empty() && q != "Bình chọn" {
        Some(format!("Bình chọn: {q}"))
    } else {
        None
    }
}

fn normalize_reaction_summaries(reactions: &mut Vec<ReactionSummary>) -> bool {
    let original = reactions.clone();
    let mut normalized: Vec<ReactionSummary> = Vec::with_capacity(reactions.len());
    for item in reactions.drain(..) {
        if item.count == 0 {
            continue;
        }
        let Some(canon) = canonicalize_reaction_emoji(&item.emoji) else {
            continue;
        };
        if let Some(existing) = normalized.iter_mut().find(|r| r.emoji == canon) {
            existing.count = existing.count.saturating_add(item.count);
            existing.me |= item.me;
        } else {
            normalized.push(ReactionSummary {
                emoji: canon,
                count: item.count,
                me: item.me,
            });
        }
    }
    *reactions = normalized;
    *reactions != original
}

impl MessageStore {
    fn upsert_message_row_in_tx(
        cipher: &DbCipher,
        tx: &rusqlite::Transaction<'_>,
        m: &MessageDto,
        force_updated_ts: bool,
    ) -> Result<Option<UpsertMessageRowOutput>> {
        let cleared_before_ts = Self::get_thread_cleared_before_ts_in_tx(tx, &m.thread_id);
        let last_history_sync_ts: i64 = tx
            .prepare_cached(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_history_sync_ts' LIMIT 1",
            )?
            .query_row([], |r| r.get::<_, String>(0))
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let keep_recalled = Self::get_keep_recalled_in_tx(tx);
        Self::upsert_message_row_in_tx_with_meta(
            cipher,
            tx,
            m,
            force_updated_ts,
            cleared_before_ts,
            last_history_sync_ts,
            keep_recalled,
            true,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn upsert_message_row_in_tx_with_meta(
        cipher: &DbCipher,
        tx: &rusqlite::Transaction<'_>,
        m: &MessageDto,
        force_updated_ts: bool,
        cleared_before_ts: i64,
        last_history_sync_ts: i64,
        keep_recalled: bool,
        update_peer_read_ts: bool,
    ) -> Result<Option<UpsertMessageRowOutput>> {
        let ts = normalize_ts_ms(m.ts);
        if cleared_before_ts > 0 && ts <= cleared_before_ts {
            return Ok(None);
        }
        let sender_norm = strip_vi_accents(&m.sender_name);
        let text_norm = strip_vi_accents(&m.text);
        let quote_json = m
            .quote
            .as_ref()
            .and_then(|q| serde_json::to_string(q).ok());
        let reactions_json =
            serde_json::to_string(&m.reactions).unwrap_or_else(|_| "[]".to_string());
        let reactions_empty = m.reactions.is_empty() as i64;

        let aad = msg_aad(&m.thread_id, &m.msg_id);
        struct ExistingUpsertMsg {
            is_recalled: i64,
            is_pinned: i64,
            msg_type: String,
            enc_text: String,
            enc_att_url: Option<String>,
            enc_att_name: Option<String>,
            ts: i64,
            enc_sender_name: String,
        }
        let existing_row: Option<ExistingUpsertMsg> = tx
            .prepare_cached(
                "SELECT is_recalled, is_pinned, msg_type, text, attachment_url, attachment_name, ts, sender_name
                 FROM messages
                 WHERE thread_id = ?1 AND msg_id = ?2
                 LIMIT 1",
            )?
            .query_row(params![&m.thread_id, &m.msg_id], |r| {
                Ok(ExistingUpsertMsg {
                    is_recalled: r.get(0)?,
                    is_pinned: r.get(1)?,
                    msg_type: r.get(2)?,
                    enc_text: r.get(3)?,
                    enc_att_url: r.get(4)?,
                    enc_att_name: r.get(5)?,
                    ts: r.get(6)?,
                    enc_sender_name: r.get(7)?,
                })
            })
            .optional()?;

        if existing_row.is_none() && !m.msg_id.trim().is_empty() {
            let tombstoned: bool = tx
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
                )?
                .query_row(params![&m.thread_id, &m.msg_id], |r| r.get(0))?;
            if tombstoned {
                return Ok(None);
            }
        }

        let existing_att_name_plain = existing_row.as_ref().and_then(|cur| {
            cur.enc_att_name
                .as_deref()
                .and_then(|s| cipher.decrypt_or_legacy(&aad, s).ok())
        });
        let existing_text_plain = existing_row
            .as_ref()
            .and_then(|cur| cipher.decrypt_or_legacy(&aad, &cur.enc_text).ok());

        let mut effective_force_updated = force_updated_ts;
        if !effective_force_updated
            && m.msg_type.eq_ignore_ascii_case("chat.poll")
            && m.attachment_name.is_some()
            && existing_att_name_plain.as_deref() != m.attachment_name.as_deref()
            && existing_row.is_some()
        {
            effective_force_updated = true;
        }

        let incoming_is_recall_tombstone = m.is_recalled
            && (m.text.trim().is_empty() || m.text.trim() == "[Tin nhắn đã thu hồi]")
            && m.attachment_url.is_none()
            && m.attachment_name.is_none();

        let preserve_existing_recall = existing_row
            .as_ref()
            .is_some_and(|row| row.is_recalled != 0 && !m.is_recalled);
        let preserve_existing_content_on_recall = keep_recalled
            && incoming_is_recall_tombstone
            && existing_row.as_ref().is_some_and(|row| {
                existing_text_plain.as_deref().is_some_and(|plain| {
                    let p = plain.trim();
                    !p.is_empty() && p != "[Tin nhắn đã thu hồi]"
                }) || row.enc_att_name.is_some()
            });
        let strip_recall_attachments = m.is_recalled && !keep_recalled;

        let card_backfilled = existing_row.is_some()
            && !strip_recall_attachments
            && !preserve_existing_recall
            && !preserve_existing_content_on_recall
            && contact_card_has_backfill(
                existing_att_name_plain.as_deref(),
                m.attachment_name.as_deref(),
            );
        let incoming_is_special_card =
            is_rich_special_card_attachment_name(m.attachment_name.as_deref());
        let existing_is_special_card =
            is_rich_special_card_attachment_name(existing_att_name_plain.as_deref());
        let special_card_upgraded = existing_row.is_some()
            && !strip_recall_attachments
            && !preserve_existing_recall
            && !preserve_existing_content_on_recall
            && incoming_is_special_card
            && (!existing_is_special_card
                || is_generic_special_card_placeholder_text(existing_text_plain.as_deref())
                || existing_att_name_plain.as_deref() != m.attachment_name.as_deref());
        let preserve_existing_special_card = existing_row.is_some()
            && !strip_recall_attachments
            && !preserve_existing_recall
            && !preserve_existing_content_on_recall
            && existing_is_special_card
            && !incoming_is_special_card
            && m.attachment_name.is_none()
            && is_generic_special_card_placeholder_text(Some(m.text.as_str()));
        if card_backfilled || special_card_upgraded {
            effective_force_updated = true;
        }

        let insert_needs_mut_ts = effective_force_updated
            || m.is_recalled
            || (last_history_sync_ts > 0 && ts < last_history_sync_ts);
        let update_needs_mut_ts = match &existing_row {
            None => false,
            Some(_) if preserve_existing_recall => false,
            Some(cur) => {
                effective_force_updated
                    || (m.is_recalled && cur.is_recalled == 0)
                    || (m.is_pinned && cur.is_pinned == 0)
            }
        };
        let mut_ts = if (existing_row.is_none() && insert_needs_mut_ts) || update_needs_mut_ts {
            Self::next_local_mutation_ts_in_tx(tx)?
        } else {
            0
        };
        let insert_updated_ts = if insert_needs_mut_ts { mut_ts } else { 0 };

        let merged_card_override =
            if !strip_recall_attachments && !preserve_existing_recall && !preserve_existing_content_on_recall {
                merge_contact_card_attachment_name(
                    existing_att_name_plain.as_deref(),
                    m.attachment_name.as_deref(),
                )
                .map(|(merged_att, merged_text)| {
                    let chosen_text = if card_backfilled {
                        merged_text
                    } else if let Some(ref cur_text) = existing_text_plain {
                        if cur_text.trim().starts_with("Danh thiếp:") {
                            cur_text.clone()
                        } else {
                            merged_text
                        }
                    } else {
                        merged_text
                    };
                    (merged_att, chosen_text)
                })
            } else {
                None
            };

        let enc_sender_id = cipher.encrypt_str(&aad, &m.sender_id)?;
        let enc_sender_name = cipher.encrypt_str(&aad, &m.sender_name)?;
        let effective_msg_type: &str = if merged_card_override.is_some() {
            "chat.card"
        } else {
            m.msg_type.as_str()
        };
        let effective_text: &str = if strip_recall_attachments {
            if m.text.trim() == "[Tin nhắn đã bị xóa]" {
                "[Tin nhắn đã bị xóa]"
            } else {
                "[Tin nhắn đã thu hồi]"
            }
        } else if let Some((_, ref card_text)) = merged_card_override {
            card_text.as_str()
        } else {
            m.text.as_str()
        };
        let fts_text_norm = if strip_recall_attachments {
            String::new()
        } else if preserve_existing_recall
            || preserve_existing_content_on_recall
            || preserve_existing_special_card
        {
            existing_text_plain
                .as_deref()
                .map(strip_vi_accents)
                .unwrap_or(text_norm)
        } else {
            strip_vi_accents(effective_text)
        };
        let insert_att_url_plain = if strip_recall_attachments || merged_card_override.is_some() {
            None
        } else {
            m.attachment_url.as_deref()
        };
        let insert_att_name_plain = if strip_recall_attachments {
            None
        } else if let Some((ref card_att_name, _)) = merged_card_override {
            Some(card_att_name.as_str())
        } else {
            m.attachment_name.as_deref()
        };
        let enc_text = cipher.encrypt_str(&aad, effective_text)?;
        let enc_quote = if strip_recall_attachments {
            None
        } else {
            cipher.encrypt_opt(&aad, quote_json.as_deref())?
        };
        let enc_reactions = cipher.encrypt_str(&aad, &reactions_json)?;
        let enc_att_url = cipher.encrypt_opt(&aad, insert_att_url_plain)?;
        let enc_att_name = cipher.encrypt_opt(&aad, insert_att_name_plain)?;
        let insert_index_mask = compute_message_index_mask(
            &m.msg_id,
            effective_msg_type,
            effective_text,
            m.is_recalled,
            m.is_pinned,
            insert_att_url_plain,
            insert_att_name_plain,
        );
        let merged_index_mask = if let Some(cur) = &existing_row {
            let final_recalled = cur.is_recalled != 0 || m.is_recalled;
            let final_pinned = cur.is_pinned != 0 || m.is_pinned;
            let keep_cur = preserve_existing_recall
                || preserve_existing_content_on_recall
                || preserve_existing_special_card;
            let final_msg_type = if keep_cur {
                cur.msg_type.as_str()
            } else {
                effective_msg_type
            };
            let final_text = if keep_cur {
                cipher
                    .decrypt_or_legacy(&aad, &cur.enc_text)
                    .unwrap_or_default()
            } else {
                effective_text.to_string()
            };
            let cur_att_url_plain = cur
                .enc_att_url
                .as_deref()
                .and_then(|s| cipher.decrypt_or_legacy(&aad, s).ok());
            let cur_att_name_plain = existing_att_name_plain.clone();
            let excluded_mt_lower = effective_msg_type.to_lowercase();
            let final_att_url = if (!keep_recalled && final_recalled)
                || matches!(
                    excluded_mt_lower.as_str(),
                    "chat.reminder" | "chat.poll" | "chat.card"
                ) {
                None
            } else if keep_cur {
                cur_att_url_plain
            } else if incoming_is_special_card
                || matches!(
                    excluded_mt_lower.as_str(),
                    "chat.link"
                        | "link"
                        | "chat.location"
                        | "chat.location.new"
                        | "chat.recommended"
                        | "chat.ecard"
                )
            {
                insert_att_url_plain.map(str::to_string)
            } else {
                insert_att_url_plain
                    .map(str::to_string)
                    .or(cur_att_url_plain)
            };
            let final_att_name = if !keep_recalled && final_recalled {
                None
            } else if keep_cur {
                cur_att_name_plain
            } else if incoming_is_special_card {
                insert_att_name_plain.map(str::to_string)
            } else if matches!(
                excluded_mt_lower.as_str(),
                "chat.link"
                    | "link"
                    | "chat.location"
                    | "chat.location.new"
                    | "chat.recommended"
                    | "chat.ecard"
            ) && insert_att_url_plain.is_none()
            {
                None
            } else {
                insert_att_name_plain
                    .map(str::to_string)
                    .or(cur_att_name_plain)
            };
            compute_message_index_mask(
                &m.msg_id,
                final_msg_type,
                &final_text,
                final_recalled,
                final_pinned,
                final_att_url.as_deref(),
                final_att_name.as_deref(),
            )
        } else {
            insert_index_mask
        };
        let cli_msg_id = m
            .cli_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0")
            .unwrap_or("");
        let keep_existing_on_recall_flag = preserve_existing_content_on_recall as i64;
        let keep_recalled_flag = keep_recalled as i64;
        let incoming_special_card_flag = incoming_is_special_card as i64;
        let preserve_special_card_flag = preserve_existing_special_card as i64;
        let enc_mentions = if strip_recall_attachments || m.mentions.is_empty() {
            String::new()
        } else {
            let mj = serde_json::to_string(&m.mentions).unwrap_or_default();
            if mj.is_empty() || mj == "[]" {
                String::new()
            } else {
                cipher.encrypt_str(&aad, &mj)?
            }
        };
        let group_layout_id = if strip_recall_attachments {
            ""
        } else {
            m.group_layout_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .unwrap_or("")
        };
        let urgency = i64::from(m.urgency);
        let duration_ms = m.duration_ms.unwrap_or(0) as i64;
        let enc_thumb_url = if strip_recall_attachments {
            String::new()
        } else if let Some(tu) = m.thumb_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            cipher.encrypt_str(&aad, tu)?
        } else {
            String::new()
        };
        let enc_text_styles = if strip_recall_attachments {
            None
        } else {
            let clean_styles = m
                .text_styles
                .as_deref()
                .map(|s| sanitize_text_styles(s, effective_text.encode_utf16().count()))
                .filter(|v| !v.is_empty());
            let styles_json = clean_styles
                .as_ref()
                .and_then(|v| serde_json::to_string(v).ok());
            cipher.encrypt_opt(&aad, styles_json.as_deref())?
        };

        let enc_reaction_actors = if m.reaction_actors.is_empty() {
            String::new()
        } else {
            let actors_map = summaries_to_reaction_actors_map(&m.reaction_actors);
            if actors_map.is_empty() {
                String::new()
            } else {
                let aj = serde_json::to_string(&actors_map).unwrap_or_default();
                if aj.is_empty() || aj == "{}" {
                    String::new()
                } else {
                    cipher.encrypt_str(&aad, &aj)?
                }
            }
        };

        let mut upsert_stmt = tx.prepare_cached(
            r#"
            INSERT INTO messages (msg_id, thread_id, sender_id, sender_name, text, text_norm, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, updated_ts, index_mask, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms)
            VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?19, ?22, ?24, ?25, ?26, ?27, ?28, ?33, ?29, ?30)
            ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                text = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 OR ?32 = 1 THEN messages.text
                    ELSE excluded.text
                END,
                text_norm = '',
                msg_type = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 OR ?32 = 1 THEN messages.msg_type
                    ELSE excluded.msg_type
                END,
                ts = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0)
                      OR ?20 = 1
                      OR excluded.is_recalled = 1
                      OR excluded.ts <= 0
                      OR LOWER(messages.msg_type) = 'chat.poll'
                    THEN messages.ts
                    ELSE excluded.ts
                END,
                is_recalled = MAX(messages.is_recalled, excluded.is_recalled),
                is_pinned = MAX(messages.is_pinned, excluded.is_pinned),
                quote_json = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN NULL
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 THEN messages.quote_json
                    ELSE COALESCE(excluded.quote_json, messages.quote_json)
                END,
                reactions_json = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?16 = 1 THEN messages.reactions_json
                    ELSE excluded.reactions_json
                END,
                reaction_actors_json = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?16 = 1 THEN messages.reaction_actors_json
                    WHEN excluded.reaction_actors_json != '' AND (messages.reaction_actors_json = '' OR ?18 = 1) THEN excluded.reaction_actors_json
                    ELSE messages.reaction_actors_json
                END,
                cli_msg_id = CASE WHEN excluded.cli_msg_id != '' THEN excluded.cli_msg_id ELSE messages.cli_msg_id END,
                attachment_url = CASE
                    WHEN (?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1)) OR LOWER(excluded.msg_type) IN ('chat.reminder', 'chat.poll', 'chat.card') THEN NULL
                    WHEN ?20 = 1 OR ?32 = 1 OR (messages.is_recalled = 1 AND excluded.is_recalled = 0) THEN messages.attachment_url
                    WHEN ?31 = 1 OR LOWER(excluded.msg_type) IN ('chat.link', 'link', 'chat.location', 'chat.location.new', 'chat.recommended', 'chat.ecard') THEN excluded.attachment_url
                    ELSE COALESCE(excluded.attachment_url, messages.attachment_url)
                END,
                attachment_name = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN NULL
                    WHEN ?20 = 1 OR ?32 = 1 OR (messages.is_recalled = 1 AND excluded.is_recalled = 0) THEN messages.attachment_name
                    WHEN ?31 = 1 THEN excluded.attachment_name
                    WHEN LOWER(excluded.msg_type) IN ('chat.link', 'link', 'chat.location', 'chat.location.new', 'chat.recommended', 'chat.ecard') AND excluded.attachment_url IS NULL THEN NULL
                    ELSE COALESCE(excluded.attachment_name, messages.attachment_name)
                END,
                updated_ts = CASE
                    WHEN messages.is_recalled = 1 AND excluded.is_recalled = 0 THEN messages.updated_ts
                    WHEN ?18 = 1
                      OR excluded.is_recalled > messages.is_recalled
                      OR excluded.is_pinned > messages.is_pinned
                    THEN ?17
                    ELSE messages.updated_ts
                END,
                index_mask = ?23,
                mentions_json = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN ''
                    WHEN excluded.mentions_json != '' THEN excluded.mentions_json
                    ELSE messages.mentions_json
                END,
                group_layout_id = CASE
                    WHEN excluded.group_layout_id != '' THEN excluded.group_layout_id
                    ELSE messages.group_layout_id
                END,
                urgency = MAX(messages.urgency, excluded.urgency),
                duration_ms = CASE
                    WHEN excluded.duration_ms > 0 THEN excluded.duration_ms
                    ELSE messages.duration_ms
                END,
                thumb_url = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN ''
                    WHEN excluded.thumb_url != '' THEN excluded.thumb_url
                    ELSE messages.thumb_url
                END,
                text_styles_json = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN NULL
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 THEN messages.text_styles_json
                    ELSE COALESCE(excluded.text_styles_json, messages.text_styles_json)
                END,
                ttl_ms = MAX(messages.ttl_ms, excluded.ttl_ms)
            "#,
        )?;
        upsert_stmt.execute(params![
            m.msg_id,
            m.thread_id,
            enc_sender_id,
            enc_sender_name,
            enc_text,
            effective_msg_type,
            ts,
            m.is_outgoing as i64,
            m.is_recalled as i64,
            m.is_pinned as i64,
            enc_quote,
            enc_reactions,
            enc_att_url,
            enc_att_name,
            cli_msg_id,
            reactions_empty,
            mut_ts,
            effective_force_updated as i64,
            insert_updated_ts,
            keep_existing_on_recall_flag,
            keep_recalled_flag,
            insert_index_mask,
            merged_index_mask,
            enc_mentions,
            group_layout_id,
            urgency,
            duration_ms,
            enc_thumb_url,
            enc_text_styles,
            m.ttl_ms.max(0),
            incoming_special_card_flag,
            preserve_special_card_flag,
            enc_reaction_actors,
        ])?;
        drop(upsert_stmt);
        let (fts_ts, fts_sender_norm) = if let Some(cur) = &existing_row {
            let keep_cur_ts = preserve_existing_recall
                || preserve_existing_content_on_recall
                || m.is_recalled
                || ts <= 0
                || cur.msg_type.eq_ignore_ascii_case("chat.poll");
            let effective_ts = if keep_cur_ts { cur.ts } else { ts };
            let cur_sender_plain = cipher
                .decrypt_or_legacy(&aad, &cur.enc_sender_name)
                .unwrap_or_default();
            let effective_sender_norm = if cur_sender_plain.is_empty() {
                sender_norm.clone()
            } else {
                strip_vi_accents(&cur_sender_plain)
            };
            (effective_ts, effective_sender_norm)
        } else {
            (ts, sender_norm.clone())
        };
        fts_upsert_row_in_tx(
            tx,
            &m.thread_id,
            &m.msg_id,
            fts_ts,
            &fts_sender_norm,
            &fts_text_norm,
        )?;
        if update_peer_read_ts && !m.is_outgoing {
            tx.prepare_cached(
                "UPDATE threads SET peer_read_ts = MAX(peer_read_ts, ?2) WHERE id = ?1",
            )?
            .execute(params![m.thread_id, ts])?;
        }
        let mut orphaned_paths = Vec::new();
        if m.is_recalled && !keep_recalled {
            tx.execute(
                "DELETE FROM message_translations WHERE msg_id = ?1",
                params![m.msg_id],
            )?;
            orphaned_paths = Self::cleanup_orphaned_media_for_msg_in_tx(
                tx,
                &m.thread_id,
                &m.msg_id,
                Some("msg_recalled"),
            )?;
        }
        Ok(Some((ts, sender_norm, fts_text_norm, orphaned_paths)))
    }

    fn upsert_message_inner(&mut self, m: &MessageDto, force_updated_ts: bool) -> Result<Vec<String>> {
        let tx = self.conn.transaction()?;
        let Some((_ts, _sender_norm, _text_norm, orphaned_paths)) =
            Self::upsert_message_row_in_tx(&self.cipher, &tx, m, force_updated_ts)?
        else {
            tx.commit()?;
            return Ok(Vec::new());
        };
        tx.commit()?;
        Ok(orphaned_paths)
    }

    pub fn upsert_message(&mut self, m: &MessageDto) -> Result<()> {
        let _ = self.upsert_message_inner(m, false)?;
        Ok(())
    }

    pub fn upsert_message_returning_orphans(&mut self, m: &MessageDto) -> Result<Vec<String>> {
        self.upsert_message_inner(m, false)
    }

    pub fn upsert_message_returning_persisted(
        &mut self,
        m: &MessageDto,
    ) -> Result<(bool, Vec<String>)> {
        let tx = self.conn.transaction()?;
        let Some((_ts, _sender_norm, _text_norm, orphaned_paths)) =
            Self::upsert_message_row_in_tx(&self.cipher, &tx, m, false)?
        else {
            tx.commit()?;
            return Ok((false, Vec::new()));
        };
        tx.commit()?;
        Ok((true, orphaned_paths))
    }

    pub fn upsert_messages_batch_returning_persisted(
        &mut self,
        messages: &[MessageDto],
    ) -> Result<BatchUpsertPersistedOutput> {
        if messages.is_empty() {
            return Ok((HashSet::new(), Vec::new()));
        }
        let tx = self.conn.transaction()?;
        let last_history_sync_ts: i64 = tx
            .prepare_cached(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_history_sync_ts' LIMIT 1",
            )?
            .query_row([], |r| r.get::<_, String>(0))
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let keep_recalled = Self::get_keep_recalled_in_tx(&tx);

        let mut cleared_cache: HashMap<String, i64> = HashMap::new();
        let mut max_incoming_ts: HashMap<String, i64> = HashMap::new();
        let mut persisted_keys: HashSet<(String, String)> = HashSet::with_capacity(messages.len());
        let mut orphaned_paths: Vec<String> = Vec::new();

        for m in messages {
            let cleared_before_ts = if let Some(&cached) = cleared_cache.get(&m.thread_id) {
                cached
            } else {
                let wm = Self::get_thread_cleared_before_ts_in_tx(&tx, &m.thread_id);
                cleared_cache.insert(m.thread_id.clone(), wm);
                wm
            };
            if let Some((ts, _sender_norm, _text_norm, orphans)) =
                Self::upsert_message_row_in_tx_with_meta(
                    &self.cipher,
                    &tx,
                    m,
                    false,
                    cleared_before_ts,
                    last_history_sync_ts,
                    keep_recalled,
                    false,
                )?
            {
                persisted_keys.insert((m.thread_id.clone(), m.msg_id.clone()));
                if !m.is_outgoing {
                    max_incoming_ts
                        .entry(m.thread_id.clone())
                        .and_modify(|cur| *cur = (*cur).max(ts))
                        .or_insert(ts);
                }
                if !orphans.is_empty() {
                    orphaned_paths.extend(orphans);
                }
            }
        }

        if !max_incoming_ts.is_empty() {
            let mut peer_stmt = tx.prepare_cached(
                "UPDATE threads SET peer_read_ts = MAX(peer_read_ts, ?2) WHERE id = ?1",
            )?;
            for (tid, max_ts) in max_incoming_ts {
                peer_stmt.execute(params![tid, max_ts])?;
            }
        }
        tx.commit()?;
        Ok((persisted_keys, orphaned_paths))
    }

    pub fn upsert_messages_batch(&mut self, messages: &[MessageDto]) -> Result<Vec<String>> {
        self.upsert_messages_batch_returning_persisted(messages)
            .map(|(_, orphans)| orphans)
    }

    pub fn insert_missing_messages_batch(&mut self, messages: &[MessageDto]) -> Result<Vec<MessageDto>> {
        if messages.is_empty() {
            return Ok(Vec::new());
        }
        let tx = self.conn.transaction()?;
        let last_history_sync_ts: i64 = tx
            .prepare_cached(
                "SELECT v FROM store_meta WHERE k = 'gdrive_last_history_sync_ts' LIMIT 1",
            )?
            .query_row([], |r| r.get::<_, String>(0))
            .optional()?
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        let keep_recalled = Self::get_keep_recalled_in_tx(&tx);

        let mut cleared_cache: HashMap<String, i64> = HashMap::new();
        let mut deleted_thread_cache: HashMap<String, Option<i64>> = HashMap::new();
        let mut inserted: Vec<MessageDto> = Vec::new();

        for m in messages {
            let tid = m.thread_id.trim();
            let mid = m.msg_id.trim();
            if tid.is_empty()
                || mid.is_empty()
                || mid == "0"
                || mid.starts_with("local-")
                || mid.starts_with("out_")
            {
                continue;
            }
            let existing_row: Option<(i64, Option<String>)> = tx
                .prepare_cached(
                    "SELECT is_recalled, attachment_name FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                )?
                .query_row(params![tid, mid], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            if let Some((existing_recalled, existing_enc_att)) = existing_row {
                if existing_recalled == 0
                    && !m.is_recalled
                    && m.attachment_name
                        .as_deref()
                        .is_some_and(|s| s.starts_with("teza-card:"))
                {
                    let aad = msg_aad(tid, mid);
                    let existing_att_plain = existing_enc_att
                        .as_deref()
                        .and_then(|s| self.cipher.decrypt_or_legacy(&aad, s).ok());
                    if contact_card_has_backfill(
                        existing_att_plain.as_deref(),
                        m.attachment_name.as_deref(),
                    ) {
                        let cleared_before_ts = if let Some(&cached) = cleared_cache.get(tid) {
                            cached
                        } else {
                            let wm = Self::get_thread_cleared_before_ts_in_tx(&tx, tid);
                            cleared_cache.insert(tid.to_string(), wm);
                            wm
                        };
                        let normalized_msg;
                        let msg_ref = if m.thread_id != tid || m.msg_id != mid {
                            normalized_msg = MessageDto {
                                thread_id: tid.to_string(),
                                msg_id: mid.to_string(),
                                ..m.clone()
                            };
                            &normalized_msg
                        } else {
                            m
                        };
                        if Self::upsert_message_row_in_tx_with_meta(
                            &self.cipher,
                            &tx,
                            msg_ref,
                            true,
                            cleared_before_ts,
                            last_history_sync_ts,
                            keep_recalled,
                            false,
                        )?
                        .is_some()
                        {
                            if let Some(updated) =
                                Self::get_message_with_conn(&tx, &self.cipher, tid, mid)?
                            {
                                inserted.push(updated);
                            }
                        }
                    }
                }
                continue;
            }
            let deleted_tombstone: bool = tx
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
                )?
                .query_row(params![tid, mid], |r| r.get(0))?;
            if deleted_tombstone {
                continue;
            }
            let msg_ts = normalize_ts_ms(m.ts);
            let thread_deleted_ts = if let Some(&cached) = deleted_thread_cache.get(tid) {
                cached
            } else {
                let del_ts: Option<i64> = tx
                    .prepare_cached(
                        "SELECT deleted_ts FROM gdrive_deleted_threads WHERE thread_id = ?1 LIMIT 1",
                    )?
                    .query_row(params![tid], |r| r.get(0))
                    .optional()?;
                deleted_thread_cache.insert(tid.to_string(), del_ts);
                del_ts
            };
            if thread_deleted_ts.is_some_and(|del_ts| del_ts >= msg_ts) {
                continue;
            }
            let cleared_before_ts = if let Some(&cached) = cleared_cache.get(tid) {
                cached
            } else {
                let wm = Self::get_thread_cleared_before_ts_in_tx(&tx, tid);
                cleared_cache.insert(tid.to_string(), wm);
                wm
            };
            let normalized_msg;
            let msg_ref = if m.thread_id != tid || m.msg_id != mid {
                normalized_msg = MessageDto {
                    thread_id: tid.to_string(),
                    msg_id: mid.to_string(),
                    ..m.clone()
                };
                &normalized_msg
            } else {
                m
            };
            if Self::upsert_message_row_in_tx_with_meta(
                &self.cipher,
                &tx,
                msg_ref,
                false,
                cleared_before_ts,
                last_history_sync_ts,
                keep_recalled,
                false,
            )?
            .is_some()
            {
                inserted.push(msg_ref.clone());
            }
        }
        tx.commit()?;
        Ok(inserted)
    }

    fn query_poll_candidates_in_tx(
        &self,
        tx: &Transaction<'_>,
        tid_candidates: &[String],
    ) -> Result<Vec<MessageDto>> {
        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut out: Vec<MessageDto> = Vec::new();
        let mut stmt = tx.prepare(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing,
                    is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id,
                    mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND (index_mask & 64) != 0
             ORDER BY ts ASC, msg_id ASC",
        )?;
        for tid in tid_candidates {
            let mut rows = stmt.query(params![tid])?;
            while let Some(row) = rows.next()? {
                let dto = self.decrypt_raw_message_tuple(row)?;
                if seen.insert((dto.thread_id.clone(), dto.msg_id.clone())) {
                    out.push(dto);
                }
            }
        }
        Ok(out)
    }

    fn delete_message_row_in_tx(tx: &Transaction<'_>, thread_id: &str, msg_id: &str) -> Result<()> {
        fts_delete_row_in_tx(tx, thread_id, msg_id)?;
        tx.execute(
            "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;
        tx.execute(
            "DELETE FROM message_translations WHERE msg_id = ?1",
            params![msg_id],
        )?;
        tx.execute(
            "DELETE FROM message_media WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;
        Ok(())
    }

    pub fn upsert_or_merge_poll_message(
        &self,
        thread_id: &str,
        poll_id: i64,
        incoming: &MessageDto,
    ) -> Result<(MessageDto, bool)> {
        let incoming_poll = parse_poll_dto_from_attachment_name(incoming.attachment_name.as_deref());
        let effective_poll_id = if poll_id > 0 {
            poll_id
        } else {
            incoming_poll
                .as_ref()
                .map(|p| p.poll_id)
                .filter(|&id| id > 0)
                .unwrap_or(0)
        };

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        if effective_poll_id <= 0 {
            let existed: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id = ?2)",
                params![&incoming.thread_id, &incoming.msg_id],
                |r| r.get::<_, i64>(0),
            )? != 0;
            let Some((ts, _sender_norm, _text_norm, _)) =
                Self::upsert_message_row_in_tx(&self.cipher, &tx, incoming, false)?
            else {
                tx.commit()?;
                return Ok((incoming.clone(), true));
            };
            tx.commit()?;

            let mut saved = incoming.clone();
            saved.ts = ts;
            return Ok((saved, existed));
        }

        let tid_candidates = poll_thread_id_candidates(thread_id, Some(&incoming.thread_id));
        let exact_poll_id = format!("poll-{effective_poll_id}");
        let exact_local_poll_id = format!("local-poll-{effective_poll_id}");

        let candidates = self.query_poll_candidates_in_tx(&tx, &tid_candidates)?;
        let mut real_rows: Vec<MessageDto> = Vec::new();
        let mut synthetic_rows: Vec<MessageDto> = Vec::new();
        for row in candidates {
            let matches = row.msg_id == exact_poll_id
                || row.msg_id == exact_local_poll_id
                || parse_poll_dto_from_attachment_name(row.attachment_name.as_deref())
                    .is_some_and(|dto| dto.poll_id == effective_poll_id);
            if !matches {
                continue;
            }
            if is_synthetic_poll_msg_id(&row.msg_id) {
                synthetic_rows.push(row);
            } else {
                real_rows.push(row);
            }
        }
        real_rows.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));
        synthetic_rows.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));

        let mut to_delete: Vec<(String, String)> = Vec::new();
        let (mut saved, was_updated_existing) = if !real_rows.is_empty() {
            let mut canonical = real_rows.remove(0);
            let mut merged_poll: Option<PollDto> = None;

            for syn in &synthetic_rows {
                merged_poll = fold_poll_dto(
                    merged_poll,
                    parse_poll_dto_from_attachment_name(syn.attachment_name.as_deref()),
                );
                to_delete.push((syn.thread_id.clone(), syn.msg_id.clone()));
            }
            merged_poll = fold_poll_dto(
                merged_poll,
                parse_poll_dto_from_attachment_name(canonical.attachment_name.as_deref()),
            );
            for dup in &real_rows {
                merged_poll = fold_poll_dto(
                    merged_poll,
                    parse_poll_dto_from_attachment_name(dup.attachment_name.as_deref()),
                );
                to_delete.push((dup.thread_id.clone(), dup.msg_id.clone()));
            }
            merged_poll = fold_poll_dto(merged_poll, incoming_poll);

            canonical.msg_type = "chat.poll".to_string();
            canonical.attachment_url = None;
            if incoming.msg_id == canonical.msg_id {
                canonical.is_pinned |= incoming.is_pinned;
                canonical.is_recalled |= incoming.is_recalled;
                if canonical.cli_msg_id.is_none() {
                    canonical.cli_msg_id = incoming.cli_msg_id.clone();
                }
            }
            if let Some(merged) = merged_poll {
                let poll_json = serde_json::to_string(&merged)?;
                canonical.attachment_name = Some(format!("teza-poll:{poll_json}"));
                if let Some(formatted) = format_merged_poll_text(&merged.question) {
                    canonical.text = formatted;
                } else if canonical.text.trim().is_empty() {
                    canonical.text = "Bình chọn".to_string();
                }
            }
            (canonical, true)
        } else {
            let mut target = incoming.clone();
            let mut syn_poll: Option<PollDto> = None;
            for syn in &synthetic_rows {
                syn_poll = fold_poll_dto(
                    syn_poll,
                    parse_poll_dto_from_attachment_name(syn.attachment_name.as_deref()),
                );
                if !(syn.thread_id == target.thread_id && syn.msg_id == target.msg_id) {
                    to_delete.push((syn.thread_id.clone(), syn.msg_id.clone()));
                }
            }
            if syn_poll.is_some() {
                if let Some(merged) = fold_poll_dto(syn_poll, incoming_poll) {
                    let poll_json = serde_json::to_string(&merged)?;
                    target.attachment_name = Some(format!("teza-poll:{poll_json}"));
                    target.attachment_url = None;
                    let trimmed_text = target.text.trim();
                    if trimmed_text.is_empty()
                        || trimmed_text == "Bình chọn"
                        || trimmed_text == "[Bình chọn]"
                    {
                        if let Some(formatted) = format_merged_poll_text(&merged.question) {
                            target.text = formatted;
                        }
                    }
                }
            }
            (target, false)
        };

        for (del_tid, del_mid) in &to_delete {
            Self::delete_message_row_in_tx(&tx, del_tid, del_mid)?;
        }

        let Some((ts, _sender_norm, _text_norm, _)) =
            Self::upsert_message_row_in_tx(&self.cipher, &tx, &saved, was_updated_existing)?
        else {
            tx.commit()?;
            return Ok((saved, true));
        };
        saved.ts = ts;
        tx.commit()?;

        Ok((saved, was_updated_existing))
    }

    pub fn dedupe_duplicate_poll_messages_in_thread(&self, thread_id: &str) -> Result<usize> {
        let tid_candidates = poll_thread_id_candidates(thread_id, None);
        if tid_candidates.is_empty() {
            return Ok(0);
        }

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let candidates = self.query_poll_candidates_in_tx(&tx, &tid_candidates)?;

        let mut grouped: BTreeMap<i64, Vec<MessageDto>> = BTreeMap::new();
        for msg in candidates {
            if let Some(pid) = extract_poll_id_from_message(&msg) {
                grouped.entry(pid).or_default().push(msg);
            }
        }

        let mut to_delete: Vec<(String, String)> = Vec::new();

        for (_pid, rows) in grouped {
            if rows.len() <= 1 {
                continue;
            }
            let (mut synthetic_rows, mut real_rows): (Vec<MessageDto>, Vec<MessageDto>) = rows
                .into_iter()
                .partition(|m| is_synthetic_poll_msg_id(&m.msg_id));
            real_rows.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));
            synthetic_rows.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));

            let mut merged_poll: Option<PollDto> = None;
            let mut canonical = if !real_rows.is_empty() {
                let first_real = real_rows.remove(0);
                for syn in &synthetic_rows {
                    merged_poll = fold_poll_dto(
                        merged_poll,
                        parse_poll_dto_from_attachment_name(syn.attachment_name.as_deref()),
                    );
                    to_delete.push((syn.thread_id.clone(), syn.msg_id.clone()));
                }
                merged_poll = fold_poll_dto(
                    merged_poll,
                    parse_poll_dto_from_attachment_name(first_real.attachment_name.as_deref()),
                );
                for dup in &real_rows {
                    merged_poll = fold_poll_dto(
                        merged_poll,
                        parse_poll_dto_from_attachment_name(dup.attachment_name.as_deref()),
                    );
                    to_delete.push((dup.thread_id.clone(), dup.msg_id.clone()));
                }
                first_real
            } else {
                let first_syn = synthetic_rows.remove(0);
                merged_poll = fold_poll_dto(
                    merged_poll,
                    parse_poll_dto_from_attachment_name(first_syn.attachment_name.as_deref()),
                );
                for dup in &synthetic_rows {
                    merged_poll = fold_poll_dto(
                        merged_poll,
                        parse_poll_dto_from_attachment_name(dup.attachment_name.as_deref()),
                    );
                    to_delete.push((dup.thread_id.clone(), dup.msg_id.clone()));
                }
                first_syn
            };

            canonical.msg_type = "chat.poll".to_string();
            canonical.attachment_url = None;
            if let Some(merged) = merged_poll {
                let poll_json = serde_json::to_string(&merged)?;
                canonical.attachment_name = Some(format!("teza-poll:{poll_json}"));
                if let Some(formatted) = format_merged_poll_text(&merged.question) {
                    canonical.text = formatted;
                } else if canonical.text.trim().is_empty() {
                    canonical.text = "Bình chọn".to_string();
                }
            }

            let _ = Self::upsert_message_row_in_tx(&self.cipher, &tx, &canonical, true)?;
        }

        if to_delete.is_empty() {
            return Ok(0);
        }

        for (del_tid, del_mid) in &to_delete {
            Self::delete_message_row_in_tx(&tx, del_tid, del_mid)?;
        }
        tx.commit()?;

        Ok(to_delete.len())
    }

    pub fn replace_optimistic_poll_message(
        &self,
        thread_id: &str,
        poll_id: i64,
        real_msg: &MessageDto,
    ) -> Result<()> {
        let _ = self.upsert_or_merge_poll_message(thread_id, poll_id, real_msg)?;
        Ok(())
    }

    fn query_reminder_candidates_in_tx(
        &self,
        tx: &Transaction<'_>,
        tid_candidates: &[String],
    ) -> Result<Vec<MessageDto>> {
        let mut seen: HashSet<(String, String)> = HashSet::new();
        let mut out: Vec<MessageDto> = Vec::new();
        let mut stmt = tx.prepare(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing,
                    is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id,
                    mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND (LOWER(msg_type) = 'chat.reminder' OR msg_id LIKE 'rem-%' OR msg_id LIKE 'local-rem-%')
             ORDER BY ts ASC, msg_id ASC",
        )?;
        for tid in tid_candidates {
            let mut rows = stmt.query(params![tid])?;
            while let Some(row) = rows.next()? {
                let dto = self.decrypt_raw_message_tuple(row)?;
                if seen.insert((dto.thread_id.clone(), dto.msg_id.clone())) {
                    out.push(dto);
                }
            }
        }
        Ok(out)
    }

    pub fn upsert_or_merge_reminder_message(
        &self,
        incoming: &MessageDto,
    ) -> Result<(MessageDto, bool, Vec<String>)> {
        let tid_candidates = poll_thread_id_candidates(&incoming.thread_id, None);
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let candidates = self.query_reminder_candidates_in_tx(&tx, &tid_candidates)?;

        let mut deleted_ids: Vec<String> = Vec::new();
        let (mut saved, was_updated_existing) = if is_synthetic_reminder_msg_id(&incoming.msg_id) {
            let existing_real = candidates
                .into_iter()
                .rev()
                .find(|row| !is_synthetic_reminder_msg_id(&row.msg_id) && reminders_match_for_dedupe(incoming, row));
            if let Some(mut real_row) = existing_real {
                merge_reminder_meta_into_target(&mut real_row, incoming);
                (real_row, true)
            } else {
                let existed: bool = tx.query_row(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id = ?2)",
                    params![&incoming.thread_id, &incoming.msg_id],
                    |r| r.get::<_, i64>(0),
                )? != 0;
                (incoming.clone(), existed)
            }
        } else {
            let existed_exact: Option<MessageDto> = candidates
                .iter()
                .find(|row| row.thread_id == incoming.thread_id && row.msg_id == incoming.msg_id)
                .cloned();
            let mut target = incoming.clone();
            if let Some(ref cur) = existed_exact {
                merge_reminder_meta_into_target(&mut target, cur);
            }
            let mut to_delete: Vec<(String, String)> = Vec::new();
            for row in &candidates {
                if is_synthetic_reminder_msg_id(&row.msg_id)
                    && reminders_match_for_dedupe(row, incoming)
                {
                    merge_reminder_meta_into_target(&mut target, row);
                    to_delete.push((row.thread_id.clone(), row.msg_id.clone()));
                    deleted_ids.push(row.msg_id.clone());
                }
            }
            for (del_tid, del_mid) in &to_delete {
                Self::delete_message_row_in_tx(&tx, del_tid, del_mid)?;
            }
            (target, existed_exact.is_some())
        };

        let Some((ts, _sender_norm, _text_norm, _)) =
            Self::upsert_message_row_in_tx(&self.cipher, &tx, &saved, was_updated_existing)?
        else {
            tx.commit()?;
            return Ok((saved, true, deleted_ids));
        };
        saved.ts = ts;
        tx.commit()?;
        Ok((saved, was_updated_existing, deleted_ids))
    }

    pub(super) fn has_synthetic_reminder_messages_with_conn(
        conn: &Connection,
        thread_id: &str,
    ) -> Result<bool> {
        let tid_candidates = poll_thread_id_candidates(thread_id, None);
        if tid_candidates.is_empty() {
            return Ok(false);
        }
        let mut stmt = conn.prepare_cached(
            "SELECT EXISTS(
                SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id GLOB 'rem-*'
            ) OR EXISTS(
                SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id GLOB 'local-rem-*'
            )",
        )?;
        for tid in &tid_candidates {
            let exists: i64 = stmt.query_row(params![tid], |r| r.get(0))?;
            if exists != 0 {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub fn has_synthetic_reminder_messages(&self, thread_id: &str) -> Result<bool> {
        Self::has_synthetic_reminder_messages_with_conn(&self.conn, thread_id)
    }

    pub fn dedupe_duplicate_reminder_messages_in_thread(&self, thread_id: &str) -> Result<usize> {
        let tid_candidates = poll_thread_id_candidates(thread_id, None);
        if tid_candidates.is_empty() {
            return Ok(0);
        }
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let candidates = self.query_reminder_candidates_in_tx(&tx, &tid_candidates)?;
        let (synthetic_rows, mut real_rows): (Vec<MessageDto>, Vec<MessageDto>) = candidates
            .into_iter()
            .partition(|m| is_synthetic_reminder_msg_id(&m.msg_id));
        if synthetic_rows.is_empty() || real_rows.is_empty() {
            return Ok(0);
        }

        let mut to_delete: Vec<(String, String)> = Vec::new();
        let mut updated_real_indices: HashSet<usize> = HashSet::new();
        for syn in &synthetic_rows {
            if let Some((real_idx, _)) = real_rows
                .iter()
                .enumerate()
                .find(|(_, real)| reminders_match_for_dedupe(syn, real))
            {
                merge_reminder_meta_into_target(&mut real_rows[real_idx], syn);
                updated_real_indices.insert(real_idx);
                to_delete.push((syn.thread_id.clone(), syn.msg_id.clone()));
            }
        }

        if to_delete.is_empty() {
            return Ok(0);
        }

        for idx in updated_real_indices {
            let _ = Self::upsert_message_row_in_tx(&self.cipher, &tx, &real_rows[idx], true)?;
        }
        for (del_tid, del_mid) in &to_delete {
            Self::delete_message_row_in_tx(&tx, del_tid, del_mid)?;
        }
        tx.commit()?;
        Ok(to_delete.len())
    }

    pub(super) fn decrypt_raw_message_tuple_with_cipher(
        cipher: &DbCipher,
        row: &rusqlite::Row<'_>,
    ) -> Result<MessageDto> {
        let msg_id: String = row.get(0)?;
        let thread_id: String = row.get(1)?;
        let aad = msg_aad(&thread_id, &msg_id);
        let sender_id = cipher.decrypt_str(&aad, &row.get::<_, String>(2)?)?;
        let sender_name = cipher.decrypt_str(&aad, &row.get::<_, String>(3)?)?;
        let text = cipher.decrypt_str(&aad, &row.get::<_, String>(4)?)?;
        let msg_type: String = row.get(5)?;
        let ts: i64 = row.get(6)?;
        let is_outgoing = row.get::<_, i64>(7)? != 0;
        let is_recalled = row.get::<_, i64>(8)? != 0;
        let is_pinned = row.get::<_, i64>(9)? != 0;
        let quote_json = cipher.decrypt_opt(&aad, row.get(10)?)?;
        let reactions_json = cipher.decrypt_str(&aad, &row.get::<_, String>(11)?)?;
        let attachment_url = cipher.decrypt_opt(&aad, row.get(12)?)?;
        let attachment_name = cipher.decrypt_opt(&aad, row.get(13)?)?;
        let raw_cli_msg_id: String = row.get(14).unwrap_or_default();
        let cli_msg_id = {
            let trimmed = raw_cli_msg_id.trim();
            if trimmed.is_empty() || trimmed == "0" {
                None
            } else {
                Some(trimmed.to_string())
            }
        };

        let quote: Option<QuoteRef> = quote_json
            .as_deref()
            .and_then(|s| serde_json::from_str(s).ok());
        let reactions: Vec<ReactionSummary> =
            serde_json::from_str(&reactions_json).unwrap_or_default();

        let raw_mentions: String = row.get(15).unwrap_or_default();
        let mentions: Vec<MessageMention> = if raw_mentions.trim().is_empty() {
            Vec::new()
        } else {
            cipher
                .decrypt_or_legacy(&aad, &raw_mentions)
                .ok()
                .and_then(|p| serde_json::from_str::<Vec<MessageMention>>(&p).ok())
                .unwrap_or_default()
        };
        let raw_layout: String = row.get(16).unwrap_or_default();
        let group_layout_id = {
            let trimmed = raw_layout.trim();
            if trimmed.is_empty() || trimmed == "0" {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        let urgency = (row.get::<_, i64>(17).unwrap_or(0).clamp(0, 255)) as u8;
        let raw_dur: i64 = row.get(18).unwrap_or(0);
        let duration_ms = (raw_dur > 0).then_some(raw_dur as u64);
        let raw_thumb: String = row.get(19).unwrap_or_default();
        let thumb_url = if raw_thumb.trim().is_empty() {
            None
        } else {
            cipher
                .decrypt_or_legacy(&aad, &raw_thumb)
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        };
        let raw_actors: String = row.get(20).unwrap_or_default();
        let reaction_actors = if raw_actors.trim().is_empty() {
            Vec::new()
        } else {
            cipher
                .decrypt_or_legacy(&aad, &raw_actors)
                .ok()
                .map(|plain| reaction_actors_to_summaries(&parse_reaction_actors_json(&plain)))
                .unwrap_or_default()
        };
        let raw_text_styles: Option<String> = row.get(21).unwrap_or(None);
        let text_styles = raw_text_styles
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|raw| cipher.decrypt_or_legacy(&aad, raw).ok())
            .and_then(|plain| serde_json::from_str::<Vec<TextStyleSpanDto>>(&plain).ok())
            .map(|spans| sanitize_text_styles(&spans, text.encode_utf16().count()))
            .filter(|spans| !spans.is_empty());
        let ttl_ms = row.get::<_, i64>(22).unwrap_or(0).max(0);

        Ok(MessageDto {
            msg_id,
            cli_msg_id,
            thread_id,
            sender_id,
            sender_name,
            text,
            msg_type,
            ts,
            is_outgoing,
            is_recalled,
            is_pinned,
            quote,
            reactions,
            attachment_url,
            attachment_name,
            mentions,
            group_layout_id,
            urgency,
            duration_ms,
            thumb_url,
            reaction_actors,
            text_styles,
            ttl_ms,
            saved_path: None,
        })
    }

    pub(super) fn decrypt_raw_message_tuple(&self, row: &rusqlite::Row<'_>) -> Result<MessageDto> {
        Self::decrypt_raw_message_tuple_with_cipher(&self.cipher, row)
    }

    pub(super) fn query_messages_with_conn<P: rusqlite::Params>(
        conn: &Connection,
        cipher: &DbCipher,
        sql: &str,
        params: P,
    ) -> Result<Vec<MessageDto>> {
        let mut stmt = conn.prepare_cached(sql)?;
        let mut rows = stmt.query(params)?;
        let mut out = Vec::new();
        while let Some(row) = rows.next()? {
            out.push(Self::decrypt_raw_message_tuple_with_cipher(cipher, row)?);
        }
        Ok(out)
    }

    pub(super) fn query_messages<P: rusqlite::Params>(&self, sql: &str, params: P) -> Result<Vec<MessageDto>> {
        Self::query_messages_with_conn(&self.conn, &self.cipher, sql, params)
    }

    pub(super) fn get_message_raw_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Option<MessageDto>> {
        let mut msgs = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
            params![thread_id, msg_id],
        )?;
        Ok(msgs.pop())
    }

    pub(super) fn get_message_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Option<MessageDto>> {
        let now_ms = super::current_store_now_ms();
        let mut msgs = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND msg_id = ?2
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
             LIMIT 1",
            params![thread_id, msg_id, now_ms],
        )?;
        Ok(msgs.pop())
    }

    pub fn get_message(&self, thread_id: &str, msg_id: &str) -> Result<Option<MessageDto>> {
        Self::get_message_with_conn(&self.conn, &self.cipher, thread_id, msg_id)
    }

    pub(super) fn count_poll_candidates_with_conn(conn: &Connection, thread_id: &str) -> Result<usize> {
        let tid_candidates = poll_thread_id_candidates(thread_id, None);
        let mut total = 0usize;
        let mut stmt = conn.prepare_cached(
            "SELECT COUNT(*) FROM messages WHERE thread_id = ?1 AND (index_mask & 64) != 0",
        )?;
        for tid in &tid_candidates {
            let count: i64 = stmt.query_row(params![tid], |r| r.get(0))?;
            total = total.saturating_add(count.max(0) as usize);
        }
        Ok(total)
    }

    pub(super) fn has_duplicate_poll_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
    ) -> Result<bool> {
        let tid_candidates = poll_thread_id_candidates(thread_id, None);
        if tid_candidates.is_empty() {
            return Ok(false);
        }
        let mut seen_msg_keys: HashSet<(String, String)> = HashSet::new();
        let mut seen_poll_ids: HashSet<i64> = HashSet::new();
        let mut stmt = conn.prepare_cached(
            "SELECT msg_id, thread_id, attachment_name
             FROM messages
             WHERE thread_id = ?1
               AND (index_mask & 64) != 0",
        )?;
        for tid in &tid_candidates {
            let mut rows = stmt.query(params![tid])?;
            while let Some(row) = rows.next()? {
                let msg_id: String = row.get(0)?;
                let row_tid: String = row.get(1)?;
                if !seen_msg_keys.insert((row_tid.clone(), msg_id.clone())) {
                    continue;
                }
                let enc_att_name: Option<String> = row.get(2)?;
                let aad = msg_aad(&row_tid, &msg_id);
                let plain_att = enc_att_name
                    .as_deref()
                    .and_then(|s| cipher.decrypt_or_legacy(&aad, s).ok());
                let pid = parse_poll_dto_from_attachment_name(plain_att.as_deref())
                    .map(|d| d.poll_id)
                    .filter(|&id| id > 0)
                    .or_else(|| {
                        msg_id
                            .strip_prefix("poll-")
                            .or_else(|| msg_id.strip_prefix("local-poll-"))
                            .and_then(|rest| rest.trim().parse::<i64>().ok())
                            .filter(|&id| id > 0)
                    });
                if let Some(pid) = pid {
                    if !seen_poll_ids.insert(pid) {
                        return Ok(true);
                    }
                }
            }
        }
        Ok(false)
    }

    pub fn has_duplicate_poll_messages(&self, thread_id: &str) -> Result<bool> {
        Self::has_duplicate_poll_messages_with_conn(&self.conn, &self.cipher, thread_id)
    }

    pub fn get_image_download_context(
        &self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<ImageDownloadContext> {
        let tid = thread_id.trim();
        let mid = msg_id.trim();
        if tid.is_empty() {
            return Ok(ImageDownloadContext::default());
        }

        let mut thread_title = self
            .get_thread_row(tid)?
            .map(|r| r.title)
            .filter(|t| !is_placeholder_thread_title(t, tid));

        let msg = if mid.is_empty() {
            None
        } else {
            self.get_message_by_ids(tid, mid, None)?
        };

        if thread_title.is_none() {
            if let Some(ref m) = msg {
                if m.thread_id != tid {
                    thread_title = self
                        .get_thread_row(&m.thread_id)?
                        .map(|r| r.title)
                        .filter(|t| !is_placeholder_thread_title(t, &m.thread_id));
                }
            }
        }

        let Some(m) = msg else {
            return Ok(ImageDownloadContext {
                thread_title,
                ..Default::default()
            });
        };

        let msg_ts_ms = Some(normalize_ts_ms(m.ts)).filter(|&t| t > 0);
        let msg_attachment_name = m
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let same_second_index = if let Some(ts_ms) = msg_ts_ms {
            let sec_start = (ts_ms / 1000) * 1000;
            let sec_end = sec_start.saturating_add(999);
            let mut stmt = self.conn.prepare(
                "SELECT msg_id FROM messages
                 WHERE thread_id = ?1
                   AND ts BETWEEN ?2 AND ?3
                   AND attachment_url IS NOT NULL
                   AND is_recalled = 0
                 ORDER BY ts ASC, msg_id ASC",
            )?;
            let siblings: Vec<String> = stmt
                .query_map(params![&m.thread_id, sec_start, sec_end], |row| row.get(0))?
                .filter_map(std::result::Result::ok)
                .collect();
            if siblings.len() > 1 {
                siblings
                    .iter()
                    .position(|id| id == &m.msg_id)
                    .map(|idx| idx + 1)
            } else {
                None
            }
        } else {
            None
        };

        Ok(ImageDownloadContext {
            thread_title,
            msg_ts_ms,
            same_second_index,
            msg_attachment_name,
        })
    }

    pub(super) fn get_message_by_ids_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
    ) -> Result<Option<MessageDto>> {
        let mut tid_candidates: Vec<&str> = Vec::with_capacity(2);
        let raw_tid = thread_id.trim();
        if !raw_tid.is_empty() {
            tid_candidates.push(raw_tid);
            let bare_tid = clean_group_id(raw_tid);
            if !bare_tid.is_empty() && bare_tid != raw_tid {
                tid_candidates.push(bare_tid);
            }
        }
        let clean_mid = msg_id.trim();
        let clean_cid = cli_msg_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0");

        let now_ms = super::current_store_now_ms();
        for tid in &tid_candidates {
            if !clean_mid.is_empty() && clean_mid != "0" {
                if let Some(m) = Self::get_message_with_conn(conn, cipher, tid, clean_mid)? {
                    return Ok(Some(m));
                }
                let mut by_cli = Self::query_messages_with_conn(
                    conn,
                    cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND cli_msg_id = ?2
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                     LIMIT 1",
                    params![*tid, clean_mid, now_ms],
                )?;
                if let Some(m) = by_cli.pop() {
                    return Ok(Some(m));
                }
            }
            if let Some(cid) = clean_cid {
                let mut by_cli = Self::query_messages_with_conn(
                    conn,
                    cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND cli_msg_id = ?2
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                     LIMIT 1",
                    params![*tid, cid, now_ms],
                )?;
                if let Some(m) = by_cli.pop() {
                    return Ok(Some(m));
                }
                if cid != clean_mid {
                    if let Some(m) = Self::get_message_with_conn(conn, cipher, tid, cid)? {
                        return Ok(Some(m));
                    }
                }
            }
        }

        let ts_probe = clean_cid
            .or_else(|| (!clean_mid.is_empty() && clean_mid != "0").then_some(clean_mid))
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&n| n >= 1_000_000_000_000);
        if let Some(ts_val) = ts_probe {
            for tid in &tid_candidates {
                let mut by_ts = Self::query_messages_with_conn(
                    conn,
                    cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND ts = ?2
                       AND cli_msg_id = ''
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                     LIMIT 1",
                    params![*tid, ts_val, now_ms],
                )?;
                if let Some(m) = by_ts.pop() {
                    return Ok(Some(m));
                }
            }
        }

        Ok(None)
    }

    pub fn get_message_by_ids(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
    ) -> Result<Option<MessageDto>> {
        Self::get_message_by_ids_with_conn(&self.conn, &self.cipher, thread_id, msg_id, cli_msg_id)
    }

    #[allow(clippy::too_many_arguments)]
    pub(super) fn find_quoted_message_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        thumb_url: Option<&str>,
        before_ts: Option<i64>,
        attachment_url: Option<&str>,
        text_hint: Option<&str>,
        target_ts: Option<i64>,
    ) -> Result<Option<MessageDto>> {
        if let Some(m) = Self::get_message_by_ids_with_conn(conn, cipher, thread_id, msg_id, cli_msg_id)? {
            return Ok(Some(m));
        }

        let mut target_url_keys: Vec<MediaUrlMatchKeys> = Vec::new();
        let mut push_url_key = |raw: &str| {
            if let Some(k) = media_url_match_keys(raw) {
                if !target_url_keys.iter().any(|existing| existing.full == k.full) {
                    target_url_keys.push(k);
                }
            }
        };
        if let Some(u) = thumb_url {
            push_url_key(u);
        }
        if let Some(u) = attachment_url {
            push_url_key(u);
        }
        if let Some(t) = text_hint {
            for u in extract_http_urls_from_text(t) {
                push_url_key(&u);
            }
        }
        let norm_text_hint = text_hint
            .map(normalize_quote_hint_text)
            .filter(|s| !is_generic_quote_hint_text(s));
        let clean_target_ts = target_ts.filter(|&t| t >= 1_000_000_000_000);

        if target_url_keys.is_empty() && norm_text_hint.is_none() && clean_target_ts.is_none() {
            return Ok(None);
        }

        let mut tid_candidates: Vec<&str> = Vec::with_capacity(2);
        let raw_tid = thread_id.trim();
        if !raw_tid.is_empty() {
            tid_candidates.push(raw_tid);
            let bare_tid = clean_group_id(raw_tid);
            if !bare_tid.is_empty() && bare_tid != raw_tid {
                tid_candidates.push(bare_tid);
            }
        }
        if tid_candidates.is_empty() {
            return Ok(None);
        }
        let now_ms = super::current_store_now_ms();

        // Pass 0: When target_ts is known (e.g. server Media Store link/file/media item whose ID
        // differs from local SQLite msg_id), search a tight ±5s window around target_ts first.
        if let Some(tts) = clean_target_ts {
            let win_start = tts.saturating_sub(5_000);
            let win_end = tts.saturating_add(5_000);
            let mut best: Option<(u8, i64, MessageDto)> = None;
            for tid in &tid_candidates {
                let candidates = Self::query_messages_with_conn(
                    conn,
                    cipher,
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND ts BETWEEN ?2 AND ?3
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?4)
                     ORDER BY ABS(ts - ?5) ASC
                     LIMIT 80",
                    params![*tid, win_start, win_end, now_ms, tts],
                )?;
                for candidate in candidates {
                    let hint_score = score_candidate_against_jump_hints(
                        &candidate,
                        &target_url_keys,
                        norm_text_hint.as_deref(),
                    );
                    let delta = (candidate.ts - tts).abs();
                    let score = if hint_score > 0 {
                        hint_score
                    } else if delta <= 1_000 && target_url_keys.is_empty() && norm_text_hint.is_none() {
                        1
                    } else {
                        0
                    };
                    if score == 0 {
                        continue;
                    }
                    let replace = match &best {
                        None => true,
                        Some((best_score, best_delta, _)) => {
                            score > *best_score || (score == *best_score && delta < *best_delta)
                        }
                    };
                    if replace {
                        best = Some((score, delta, candidate));
                    }
                }
            }
            if let Some((_, _, matched)) = best {
                return Ok(Some(matched));
            }
        }

        let cutoff = before_ts.unwrap_or(0).max(0);
        let passes: &[i64] = if cutoff > 0 { &[cutoff, 0] } else { &[0] };

        // Pass 1: Match by URL across ALL media/file/voice/link messages (index_mask & 31).
        if !target_url_keys.is_empty() {
            for &ts_limit in passes {
                let mut best: Option<(u8, i64, MessageDto)> = None;
                for tid in &tid_candidates {
                    let candidates = Self::query_messages_with_conn(
                        conn,
                        cipher,
                        "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                         FROM messages
                         WHERE thread_id = ?1
                           AND (index_mask & 31) != 0
                           AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                           AND (?3 <= 0 OR ts <= ?3)
                         ORDER BY ts DESC
                         LIMIT 800",
                        params![*tid, now_ms, ts_limit],
                    )?;
                    for candidate in candidates {
                        let score = score_candidate_against_jump_hints(
                            &candidate,
                            &target_url_keys,
                            None,
                        );
                        if score == 0 {
                            continue;
                        }
                        let replace = match &best {
                            None => true,
                            Some((best_score, best_ts, _)) => {
                                score > *best_score || (score == *best_score && candidate.ts > *best_ts)
                            }
                        };
                        if replace {
                            best = Some((score, candidate.ts, candidate));
                        }
                    }
                }
                if let Some((_, _, matched)) = best {
                    return Ok(Some(matched));
                }
            }
        }

        // Pass 2: Fallback by URL or normalized text/title hint across recent messages in thread
        // (covers replies to text/link messages or rows whose index_mask predates link indexing).
        if !target_url_keys.is_empty() || norm_text_hint.is_some() {
            for &ts_limit in passes {
                let mut best: Option<(u8, i64, MessageDto)> = None;
                for tid in &tid_candidates {
                    let candidates = Self::query_messages_with_conn(
                        conn,
                        cipher,
                        "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                         FROM messages
                         WHERE thread_id = ?1
                           AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                           AND (?3 <= 0 OR ts <= ?3)
                         ORDER BY ts DESC
                         LIMIT 400",
                        params![*tid, now_ms, ts_limit],
                    )?;
                    for candidate in candidates {
                        let score = score_candidate_against_jump_hints(
                            &candidate,
                            &target_url_keys,
                            norm_text_hint.as_deref(),
                        );
                        if score == 0 {
                            continue;
                        }
                        let replace = match &best {
                            None => true,
                            Some((best_score, best_ts, _)) => {
                                score > *best_score || (score == *best_score && candidate.ts > *best_ts)
                            }
                        };
                        if replace {
                            best = Some((score, candidate.ts, candidate));
                        }
                    }
                }
                if let Some((_, _, matched)) = best {
                    return Ok(Some(matched));
                }
            }
        }

        Ok(None)
    }

    pub fn find_quoted_message(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        thumb_url: Option<&str>,
        before_ts: Option<i64>,
    ) -> Result<Option<MessageDto>> {
        Self::find_quoted_message_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            msg_id,
            cli_msg_id,
            thumb_url,
            before_ts,
            None,
            None,
            None,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn find_quoted_message_with_hints(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        thumb_url: Option<&str>,
        before_ts: Option<i64>,
        attachment_url: Option<&str>,
        text_hint: Option<&str>,
        target_ts: Option<i64>,
    ) -> Result<Option<MessageDto>> {
        Self::find_quoted_message_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            msg_id,
            cli_msg_id,
            thumb_url,
            before_ts,
            attachment_url,
            text_hint,
            target_ts,
        )
    }

    pub(super) fn get_keep_recalled_in_tx(tx: &Transaction<'_>) -> bool {
        tx.query_row(
            "SELECT v FROM store_meta WHERE k = 'keep_recalled_messages' LIMIT 1",
            [],
            |r| r.get::<_, String>(0),
        )
        .optional()
        .ok()
        .flatten()
        .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "off"))
        .unwrap_or(true)
    }

    pub fn get_keep_recalled_messages(&self) -> bool {
        self.conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = 'keep_recalled_messages' LIMIT 1",
                [],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .map(|v| !matches!(v.trim().to_ascii_lowercase().as_str(), "0" | "false" | "off"))
            .unwrap_or(true)
    }

    pub fn set_keep_recalled_messages(&self, keep: bool) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO store_meta (k, v) VALUES ('keep_recalled_messages', ?1)",
            params![if keep { "1" } else { "0" }],
        )?;
        Ok(())
    }

    pub fn mark_recalled(&mut self, thread_id: &str, msg_id: &str) -> Result<Option<MessageDto>> {
        Ok(self.mark_recalled_with_orphans(thread_id, msg_id)?.0)
    }

    pub fn mark_recalled_with_orphans(
        &mut self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<(Option<MessageDto>, Vec<String>)> {
        let Some(mut msg) = self.get_message(thread_id, msg_id)? else {
            return Ok((None, Vec::new()));
        };
        let keep_recalled = self.get_keep_recalled_messages();
        msg.is_recalled = true;
        if keep_recalled {
            if msg.text.trim().is_empty()
                && msg.attachment_url.is_none()
                && msg.attachment_name.is_none()
            {
                msg.text = "[Tin nhắn đã thu hồi]".to_string();
            }
        } else {
            msg.text = "[Tin nhắn đã thu hồi]".to_string();
            msg.attachment_url = None;
            msg.attachment_name = None;
            msg.quote = None;
            msg.text_styles = None;
        }
        let orphan_paths = self.upsert_message_inner(&msg, true)?;
        let max_msg_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let thread_last_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let msg_ts = normalize_ts_ms(msg.ts);
        if msg_ts >= max_msg_ts.max(thread_last_ts) && msg_ts > 0 {
            let preview = if msg.is_outgoing {
                "Bạn: [Tin nhắn đã thu hồi]"
            } else {
                "[Tin nhắn đã thu hồi]"
            };
            let aad = thread_aad(thread_id);
            let enc_preview = self.cipher.encrypt_str(&aad, preview)?;
            self.conn.execute(
                "UPDATE threads SET last_preview = ?2 WHERE id = ?1",
                params![thread_id, enc_preview],
            )?;
        }
        Ok((Some(msg), orphan_paths))
    }

    pub fn mark_recalled_by_any_id(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
    ) -> Result<Option<String>> {
        Ok(self
            .mark_recalled_by_any_id_with_orphans(thread_id, msg_id, cli_msg_id)?
            .0)
    }

    pub fn mark_recalled_by_any_id_with_orphans(
        &self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
    ) -> Result<(Option<String>, Vec<String>)> {
        let Some(mut msg) = self.get_message_by_ids(thread_id, msg_id, cli_msg_id)? else {
            return Ok((None, Vec::new()));
        };
        let canonical_tid = msg.thread_id.clone();
        let canonical_mid = msg.msg_id.clone();

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let keep_recalled = Self::get_keep_recalled_in_tx(&tx);
        msg.is_recalled = true;
        if keep_recalled {
            if msg.text.trim().is_empty()
                && msg.attachment_url.is_none()
                && msg.attachment_name.is_none()
            {
                msg.text = "[Tin nhắn đã thu hồi]".to_string();
            }
        } else {
            msg.text = "[Tin nhắn đã thu hồi]".to_string();
            msg.attachment_url = None;
            msg.attachment_name = None;
            msg.quote = None;
            msg.text_styles = None;
        }
        let orphan_paths = Self::upsert_message_row_in_tx(&self.cipher, &tx, &msg, true)?
            .map(|(_, _, _, paths)| paths)
            .unwrap_or_default();
        let max_msg_ts: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![&canonical_tid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let thread_last_ts: i64 = tx
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![&canonical_tid],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or(0);
        let msg_ts = normalize_ts_ms(msg.ts);
        if msg_ts >= max_msg_ts.max(thread_last_ts) && msg_ts > 0 {
            let preview = if msg.is_outgoing {
                "Bạn: [Tin nhắn đã thu hồi]"
            } else {
                "[Tin nhắn đã thu hồi]"
            };
            let aad = thread_aad(&canonical_tid);
            let enc_preview = self.cipher.encrypt_str(&aad, preview)?;
            tx.execute(
                "UPDATE threads SET last_preview = ?2 WHERE id = ?1",
                params![&canonical_tid, enc_preview],
            )?;
        }
        tx.commit()?;
        Ok((Some(canonical_mid), orphan_paths))
    }

    pub fn delete_message_by_any_id(
        &self,
        thread_id: &str,
        msg_id: Option<&str>,
        cli_msg_id: Option<&str>,
        for_everyone: bool,
    ) -> Result<Option<String>> {
        Ok(self
            .delete_message_by_any_id_with_orphans(thread_id, msg_id, cli_msg_id, for_everyone)?
            .0)
    }

    pub fn delete_message_by_any_id_with_orphans(
        &self,
        thread_id: &str,
        msg_id: Option<&str>,
        cli_msg_id: Option<&str>,
        for_everyone: bool,
    ) -> Result<(Option<String>, Vec<String>)> {
        let clean_mid = msg_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0")
            .unwrap_or("");
        let clean_cid = cli_msg_id
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0");
        if clean_mid.is_empty() && clean_cid.is_none() {
            return Ok((None, Vec::new()));
        }
        let Some(msg) = self.get_message_by_ids(thread_id, clean_mid, clean_cid)? else {
            return Ok((None, Vec::new()));
        };
        let canonical_tid = msg.thread_id.clone();
        let canonical_mid = msg.msg_id.clone();
        let msg_ts = normalize_ts_ms(msg.ts);

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let orphan_paths = if for_everyone {
            const DELETED_PLACEHOLDER: &str = "[Tin nhắn đã bị xóa]";
            let aad = msg_aad(&canonical_tid, &canonical_mid);
            let enc_text = self.cipher.encrypt_str(&aad, DELETED_PLACEHOLDER)?;
            let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
            let new_index_mask = compute_message_index_mask(
                &canonical_mid,
                &msg.msg_type,
                DELETED_PLACEHOLDER,
                true,
                msg.is_pinned,
                None,
                None,
            );
            tx.execute(
                "UPDATE messages
                 SET text = ?3,
                     text_norm = '',
                     is_recalled = 1,
                     quote_json = NULL,
                     attachment_url = NULL,
                     attachment_name = NULL,
                     mentions_json = '',
                     thumb_url = '',
                     text_styles_json = NULL,
                     updated_ts = ?4,
                     index_mask = ?5
                 WHERE thread_id = ?1 AND msg_id = ?2",
                params![&canonical_tid, &canonical_mid, enc_text, mut_ts, new_index_mask],
            )?;
            let sender_norm = strip_vi_accents(&msg.sender_name);
            fts_upsert_row_in_tx(&tx, &canonical_tid, &canonical_mid, msg_ts, &sender_norm, "")?;
            tx.execute(
                "DELETE FROM message_translations WHERE msg_id = ?1",
                params![&canonical_mid],
            )?;
            let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                &tx,
                &canonical_tid,
                &canonical_mid,
                Some("msg_deleted"),
            )?;

            let max_msg_ts: i64 = tx
                .query_row(
                    "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                    params![&canonical_tid],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let thread_last_ts: i64 = tx
                .query_row(
                    "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                    params![&canonical_tid],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if msg_ts >= max_msg_ts.max(thread_last_ts) && msg_ts > 0 {
                let preview = if msg.is_outgoing {
                    "Bạn: [Tin nhắn đã bị xóa]"
                } else {
                    "[Tin nhắn đã bị xóa]"
                };
                let t_aad = thread_aad(&canonical_tid);
                let enc_preview = self.cipher.encrypt_str(&t_aad, preview)?;
                tx.execute(
                    "UPDATE threads SET last_preview = ?2 WHERE id = ?1",
                    params![&canonical_tid, enc_preview],
                )?;
            }
            orphans
        } else {
            let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                &tx,
                &canonical_tid,
                &canonical_mid,
                Some("msg_deleted"),
            )?;
            fts_delete_row_in_tx(&tx, &canonical_tid, &canonical_mid)?;
            let affected = tx.execute(
                "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
                params![&canonical_tid, &canonical_mid],
            )?;
            tx.execute(
                "DELETE FROM message_translations WHERE msg_id = ?1",
                params![&canonical_mid],
            )?;
            if affected > 0 {
                let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
                let norm_msg_ts = normalize_ts_ms(msg_ts);
                let deleted_ts = mut_ts.max(norm_msg_ts);
                tx.execute(
                    "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                         deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts),
                         local_mutation_ts = MAX(gdrive_deleted_messages.local_mutation_ts, excluded.local_mutation_ts),
                         msg_ts = CASE
                             WHEN excluded.msg_ts > 0 THEN excluded.msg_ts
                             ELSE gdrive_deleted_messages.msg_ts
                         END",
                    params![&canonical_tid, &canonical_mid, deleted_ts, mut_ts, norm_msg_ts],
                )?;
                let cur_thread_last_ts: i64 = tx
                    .query_row(
                        "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                        params![&canonical_tid],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(0);
                if norm_msg_ts <= 0 || normalize_ts_ms(cur_thread_last_ts) <= norm_msg_ts {
                    let _ = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, &canonical_tid)?;
                }
            }
            orphans
        };
        tx.commit()?;
        Ok((Some(canonical_mid), orphan_paths))
    }

    pub fn delete_messages_up_to_ts(&self, thread_id: &str, max_ts: i64) -> Result<usize> {
        Ok(self.delete_messages_up_to_ts_with_orphans(thread_id, max_ts)?.0)
    }

    pub fn delete_messages_up_to_ts_with_orphans(
        &self,
        thread_id: &str,
        max_ts: i64,
    ) -> Result<(usize, Vec<String>)> {
        let cutoff_ts = normalize_ts_ms(max_ts);
        let raw_tid = thread_id.trim();
        if raw_tid.is_empty() || cutoff_ts <= 0 {
            return Ok((0, Vec::new()));
        }
        let mut tid_candidates: Vec<&str> = Vec::with_capacity(2);
        tid_candidates.push(raw_tid);
        let bare_tid = clean_group_id(raw_tid);
        if !bare_tid.is_empty() && bare_tid != raw_tid {
            tid_candidates.push(bare_tid);
        }

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let mut total_deleted = 0usize;
        let mut orphan_paths: Vec<String> = Vec::new();
        let mut seen_orphans: std::collections::HashSet<String> = std::collections::HashSet::new();
        for tid in &tid_candidates {
            let rows: Vec<(String, i64)> = {
                let mut stmt = tx.prepare(
                    "SELECT msg_id, ts FROM messages WHERE thread_id = ?1 AND ts <= ?2",
                )?;
                let mut iter = stmt.query(params![*tid, cutoff_ts])?;
                let mut collected = Vec::new();
                while let Some(row) = iter.next()? {
                    collected.push((row.get::<_, String>(0)?, row.get::<_, i64>(1)?));
                }
                collected
            };
            for (mid, row_ts) in &rows {
                let orphans = Self::cleanup_orphaned_media_for_msg_in_tx(
                    &tx,
                    tid,
                    mid,
                    Some("msg_deleted"),
                )?;
                for rel in orphans {
                    if seen_orphans.insert(rel.clone()) {
                        orphan_paths.push(rel);
                    }
                }
                fts_delete_row_in_tx(&tx, tid, mid)?;
                tx.execute(
                    "DELETE FROM message_translations WHERE msg_id = ?1",
                    params![mid],
                )?;
                let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
                let norm_row_ts = normalize_ts_ms(*row_ts);
                let deleted_ts = mut_ts.max(norm_row_ts);
                tx.execute(
                    "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                         deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts),
                         local_mutation_ts = MAX(gdrive_deleted_messages.local_mutation_ts, excluded.local_mutation_ts),
                         msg_ts = CASE
                             WHEN excluded.msg_ts > 0 THEN excluded.msg_ts
                             ELSE gdrive_deleted_messages.msg_ts
                         END",
                    params![*tid, mid, deleted_ts, mut_ts, norm_row_ts],
                )?;
            }
            let affected = tx.execute(
                "DELETE FROM messages WHERE thread_id = ?1 AND ts <= ?2",
                params![*tid, cutoff_ts],
            )?;
            total_deleted = total_deleted.saturating_add(affected);

            tx.execute(
                "INSERT INTO thread_clear_watermarks (thread_id, cleared_before_ts)
                 VALUES (?1, ?2)
                 ON CONFLICT(thread_id) DO UPDATE SET
                     cleared_before_ts = MAX(thread_clear_watermarks.cleared_before_ts, excluded.cleared_before_ts)",
                params![*tid, cutoff_ts],
            )?;

            if affected > 0 {
                let thread_last_ts: i64 = tx
                    .query_row(
                        "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                        params![*tid],
                        |r| r.get(0),
                    )
                    .optional()?
                    .unwrap_or(0);
                if thread_last_ts <= cutoff_ts {
                    let _ = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, tid)?;
                }
            }
        }
        tx.commit()?;
        Ok((total_deleted, orphan_paths))
    }

    fn format_stored_message_preview_text(
        text: &str,
        msg_type: &str,
        attachment_name: Option<&str>,
        is_recalled: bool,
    ) -> String {
        let trimmed = text.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
        if is_recalled {
            return "[Tin nhắn đã thu hồi]".to_string();
        }
        if let Some(att) = attachment_name.map(str::trim).filter(|s| !s.is_empty()) {
            let is_internal_meta = att.starts_with("teza-card:")
                || att.starts_with("teza-poll:")
                || att.starts_with("teza-reminder:")
                || att.starts_with("teza-sticker:");
            if !is_internal_meta {
                return format!("[Tệp: {att}]");
            }
        }
        match msg_type.trim().to_ascii_lowercase().as_str() {
            "chat.photo" | "photo" => "[Hình ảnh]".to_string(),
            "chat.video.msg" | "video" => "[Video]".to_string(),
            "chat.voice" | "voice" => "[Tin nhắn thoại]".to_string(),
            "chat.sticker" | "sticker" => "[Sticker]".to_string(),
            "chat.gif" | "gif" => "[GIF]".to_string(),
            "chat.recommended" | "chat.card" => "[Danh thiếp]".to_string(),
            "chat.poll" => "[Bình chọn]".to_string(),
            "chat.reminder" => "[Nhắc hẹn]".to_string(),
            "chat.location" | "chat.location.new" => "[Vị trí]".to_string(),
            "share.file" | "chat.file" => "[Tệp đính kèm]".to_string(),
            other if !other.is_empty() => format!("[{other}]"),
            _ => String::new(),
        }
    }

    pub(super) fn recompute_thread_preview_in_tx(
        tx: &Transaction<'_>,
        cipher: &DbCipher,
        thread_id: &str,
    ) -> Result<bool> {
        let Some(kind_str): Option<String> = tx
            .query_row(
                "SELECT kind FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?
        else {
            return Ok(false);
        };

        type LatestMsgRow = (String, String, String, String, i64, i64, i64, Option<String>);
        let now_ms = super::current_store_now_ms();
        let latest: Option<LatestMsgRow> = tx
            .query_row(
                "SELECT msg_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, attachment_name
                 FROM messages
                 WHERE thread_id = ?1
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT 1",
                params![thread_id, now_ms],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .optional()?;

        let t_aad = thread_aad(thread_id);
        if let Some((
            msg_id,
            enc_sender_name,
            enc_text,
            msg_type,
            raw_ts,
            is_outgoing_i64,
            is_recalled_i64,
            enc_att_name,
        )) = latest
        {
            let m_aad = msg_aad(thread_id, &msg_id);
            let sender_name = cipher
                .decrypt_or_legacy(&m_aad, &enc_sender_name)
                .unwrap_or_default();
            let text = cipher
                .decrypt_or_legacy(&m_aad, &enc_text)
                .unwrap_or_default();
            let att_name = enc_att_name
                .as_deref()
                .and_then(|s| cipher.decrypt_or_legacy(&m_aad, s).ok());
            let raw_preview = Self::format_stored_message_preview_text(
                &text,
                &msg_type,
                att_name.as_deref(),
                is_recalled_i64 != 0,
            );
            let is_outgoing = is_outgoing_i64 != 0;
            let preview = format_thread_preview(
                &raw_preview,
                is_outgoing,
                &sender_name,
                kind_str == "group",
            );
            let enc_preview = cipher.encrypt_str(&t_aad, &preview)?;
            let ts = normalize_ts_ms(raw_ts);
            tx.execute(
                "UPDATE threads
                 SET last_preview = ?2,
                     last_ts = ?3,
                     unread_count = CASE
                         WHEN ?4 = 1 OR (?3 > 0 AND last_read_in_ts >= ?3) THEN 0
                         ELSE unread_count
                     END
                 WHERE id = ?1",
                params![thread_id, enc_preview, ts, is_outgoing as i64],
            )?;
        } else {
            let enc_empty = cipher.encrypt_str(&t_aad, "")?;
            tx.execute(
                "UPDATE threads
                 SET last_preview = ?2,
                     last_ts = 0,
                     unread_count = 0
                 WHERE id = ?1",
                params![thread_id, enc_empty],
            )?;
        }
        Ok(true)
    }

    pub fn recompute_thread_preview(&mut self, thread_id: &str) -> Result<bool> {
        let tx = self.conn.transaction()?;
        let updated = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, thread_id)?;
        tx.commit()?;
        Ok(updated)
    }

    /// Re-format a group thread's `last_preview` from its latest stored message ONLY when
    /// that message is at least as new as `threads.last_ts`, so background hydration never
    /// rewinds `last_ts`, overwrites a newer sync preview, or wipes `unread_count`.
    pub fn refresh_group_preview_without_rewind(&mut self, thread_id: &str) -> Result<bool> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(false);
        }
        let tx = self.conn.transaction()?;
        let Some((kind_str, enc_curr_preview, raw_thread_ts)): Option<(String, String, i64)> = tx
            .query_row(
                "SELECT kind, last_preview, COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?
        else {
            tx.commit()?;
            return Ok(false);
        };
        if kind_str != "group" {
            tx.commit()?;
            return Ok(false);
        }
        let now_ms = super::current_store_now_ms();
        type LatestMsgRow = (String, String, String, String, i64, i64, i64, Option<String>);
        let latest: Option<LatestMsgRow> = tx
            .query_row(
                "SELECT msg_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, attachment_name
                 FROM hist.messages
                 WHERE thread_id = ?1
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT 1",
                params![tid, now_ms],
                |r| {
                    Ok((
                        r.get(0)?,
                        r.get(1)?,
                        r.get(2)?,
                        r.get(3)?,
                        r.get(4)?,
                        r.get(5)?,
                        r.get(6)?,
                        r.get(7)?,
                    ))
                },
            )
            .optional()?;
        let Some((
            msg_id,
            enc_sender,
            enc_text,
            msg_type,
            raw_ts,
            is_outgoing_i64,
            is_recalled_i64,
            enc_att_name,
        )) = latest
        else {
            tx.commit()?;
            return Ok(false);
        };
        let msg_ts = normalize_ts_ms(raw_ts);
        let thread_ts = normalize_ts_ms(raw_thread_ts);
        if msg_ts <= 0 || msg_ts < thread_ts {
            tx.commit()?;
            return Ok(false);
        }
        let m_aad = msg_aad(tid, &msg_id);
        let sender_name = self
            .cipher
            .decrypt_or_legacy(&m_aad, &enc_sender)
            .unwrap_or_default();
        let text = self
            .cipher
            .decrypt_or_legacy(&m_aad, &enc_text)
            .unwrap_or_default();
        let att_name = enc_att_name
            .as_deref()
            .and_then(|s| self.cipher.decrypt_or_legacy(&m_aad, s).ok());
        let raw_preview = Self::format_stored_message_preview_text(
            &text,
            &msg_type,
            att_name.as_deref(),
            is_recalled_i64 != 0,
        );
        let next_preview =
            format_thread_preview(&raw_preview, is_outgoing_i64 != 0, &sender_name, true);
        let t_aad = thread_aad(tid);
        let curr_preview = self
            .cipher
            .decrypt_or_legacy(&t_aad, &enc_curr_preview)
            .unwrap_or_default();
        if next_preview == curr_preview {
            tx.commit()?;
            return Ok(false);
        }
        let enc_next = self.cipher.encrypt_str(&t_aad, &next_preview)?;
        tx.execute(
            "UPDATE threads SET last_preview = ?2 WHERE id = ?1",
            params![tid, enc_next],
        )?;
        tx.commit()?;
        Ok(true)
    }

    pub fn is_message_deleted(&self, thread_id: &str, msg_id: &str) -> bool {
        let tid = thread_id.trim();
        let mid = msg_id.trim();
        if tid.is_empty() || mid.is_empty() {
            return false;
        }
        self.conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
                params![tid, mid],
                |r| r.get::<_, bool>(0),
            )
            .unwrap_or(false)
    }

    pub fn filter_tombstoned_synced_threads(
        &self,
        threads: &mut [ThreadDto],
        last_msg_ids: &HashMap<String, String>,
    ) -> Result<Vec<String>> {
        if threads.is_empty() || last_msg_ids.is_empty() {
            return Ok(Vec::new());
        }
        let mut stmt = self.conn.prepare_cached(
            "SELECT EXISTS(SELECT 1 FROM gdrive_deleted_messages WHERE thread_id = ?1 AND msg_id = ?2)",
        )?;
        let mut suppressed = Vec::new();
        for t in threads.iter_mut() {
            let bare_tid = clean_group_id(&t.id);
            let Some(msg_id) = last_msg_ids
                .get(&t.id)
                .or_else(|| last_msg_ids.get(bare_tid))
                .map(|s| s.trim())
                .filter(|s| !s.is_empty() && *s != "0")
            else {
                continue;
            };
            let is_deleted = stmt
                .query_row(params![&t.id, msg_id], |r| r.get::<_, bool>(0))
                .unwrap_or(false)
                || (!bare_tid.is_empty()
                    && bare_tid != t.id
                    && stmt
                        .query_row(params![bare_tid, msg_id], |r| r.get::<_, bool>(0))
                        .unwrap_or(false));
            if is_deleted {
                t.last_preview.clear();
                t.last_ts = 0;
                suppressed.push(t.id.clone());
            }
        }
        Ok(suppressed)
    }

    pub fn repair_stale_deleted_thread_previews(&mut self) -> Result<usize> {
        let tx = self.conn.transaction()?;
        let stale_ids: Vec<String> = {
            let mut stmt = tx.prepare(
                "SELECT t.id
                 FROM threads t
                 WHERE EXISTS (
                     SELECT 1 FROM gdrive_deleted_messages d
                     WHERE d.thread_id = t.id
                 )
                 AND t.last_ts > COALESCE(
                     (SELECT MAX(m.ts) FROM messages m WHERE m.thread_id = t.id),
                     0
                 )
                 AND COALESCE(
                     (SELECT MAX(CASE WHEN d.msg_ts > 0 THEN d.msg_ts ELSE d.deleted_ts END)
                      FROM gdrive_deleted_messages d WHERE d.thread_id = t.id),
                     0
                 ) >= t.last_ts",
            )?;
            let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };
        let mut repaired = 0usize;
        for tid in &stale_ids {
            if Self::recompute_thread_preview_in_tx(&tx, &self.cipher, tid)? {
                repaired += 1;
            }
        }
        tx.commit()?;
        Ok(repaired)
    }

    pub fn reconcile_authoritative_thread_preview(&mut self, thread_id: &str) -> Result<bool> {
        let tx = self.conn.transaction()?;
        let Some(thread_last_ts): Option<i64> = tx
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![thread_id],
                |r| r.get(0),
            )
            .optional()?
        else {
            tx.commit()?;
            return Ok(false);
        };
        let max_msg_ts: i64 = tx
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![thread_id],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if thread_last_ts > max_msg_ts {
            let changed = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, thread_id)?;
            tx.commit()?;
            return Ok(changed);
        }
        tx.commit()?;
        Ok(false)
    }

    pub fn has_thread_preview_message_gap(&self, thread_id: &str) -> Result<bool> {
        let tid = thread_id.trim();
        if tid.is_empty() {
            return Ok(false);
        }
        let Some(raw_thread_last_ts): Option<i64> = self
            .conn
            .query_row(
                "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                params![tid],
                |r| r.get(0),
            )
            .optional()?
        else {
            return Ok(false);
        };
        let thread_last_ts = normalize_ts_ms(raw_thread_last_ts);
        if thread_last_ts <= 0 {
            return Ok(false);
        }
        let latest_local_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(ts), 0) FROM messages WHERE thread_id = ?1",
                params![tid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        if normalize_ts_ms(latest_local_ts) >= thread_last_ts {
            return Ok(false);
        }
        let cleared_before_ts = self.get_thread_cleared_before_ts(tid);
        if cleared_before_ts > 0 && thread_last_ts <= cleared_before_ts {
            return Ok(false);
        }
        let deleted_thread_ts: Option<i64> = self
            .conn
            .query_row(
                "SELECT deleted_ts FROM gdrive_deleted_threads WHERE thread_id = ?1 LIMIT 1",
                params![tid],
                |r| r.get(0),
            )
            .optional()?;
        if deleted_thread_ts.is_some_and(|del_ts| normalize_ts_ms(del_ts) >= thread_last_ts) {
            return Ok(false);
        }
        let max_deleted_msg_ts: i64 = self
            .conn
            .query_row(
                "SELECT COALESCE(MAX(CASE WHEN msg_ts > 0 THEN msg_ts ELSE deleted_ts END), 0)
                 FROM gdrive_deleted_messages WHERE thread_id = ?1",
                params![tid],
                |r| r.get(0),
            )
            .unwrap_or(0);
        Ok(!(max_deleted_msg_ts > 0 && normalize_ts_ms(max_deleted_msg_ts) >= thread_last_ts))
    }

    pub fn delete_message(&mut self, thread_id: &str, msg_id: &str) -> Result<bool> {
        Ok(self.delete_message_with_orphans(thread_id, msg_id)?.0)
    }

    pub fn delete_message_with_orphans(
        &mut self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<(bool, Vec<String>)> {
        let tx = self.conn.transaction()?;
        let existing_ts: Option<i64> = tx
            .query_row(
                "SELECT ts FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                params![thread_id, msg_id],
                |r| r.get(0),
            )
            .optional()?;
        let orphan_paths = Self::cleanup_orphaned_media_for_msg_in_tx(
            &tx,
            thread_id,
            msg_id,
            Some("msg_deleted"),
        )?;
        fts_delete_row_in_tx(&tx, thread_id, msg_id)?;
        let affected = tx.execute(
            "DELETE FROM messages WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id],
        )?;
        tx.execute(
            "DELETE FROM message_translations WHERE msg_id = ?1",
            params![msg_id],
        )?;
        if affected > 0 {
            let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
            let norm_existing_ts = normalize_ts_ms(existing_ts.unwrap_or(0));
            let deleted_ts = mut_ts.max(norm_existing_ts);
            tx.execute(
                "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts)
                 VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                     deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts),
                     local_mutation_ts = MAX(gdrive_deleted_messages.local_mutation_ts, excluded.local_mutation_ts),
                     msg_ts = CASE
                         WHEN excluded.msg_ts > 0 THEN excluded.msg_ts
                         ELSE gdrive_deleted_messages.msg_ts
                     END",
                params![thread_id, msg_id, deleted_ts, mut_ts, norm_existing_ts],
            )?;
            let cur_thread_last_ts: i64 = tx
                .query_row(
                    "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                    params![thread_id],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if norm_existing_ts <= 0 || normalize_ts_ms(cur_thread_last_ts) <= norm_existing_ts {
                let _ = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, thread_id)?;
            }
        }
        tx.commit()?;

        Ok((affected > 0, orphan_paths))
    }

    pub fn purge_expired_messages(
        &mut self,
        now_ms: i64,
    ) -> Result<(Vec<String>, usize, Vec<String>)> {
        let tx = self.conn.transaction()?;
        let expired: Vec<(String, String, i64)> = {
            let mut stmt = tx.prepare(
                "SELECT thread_id, msg_id, ts
                 FROM hist.messages
                 WHERE ttl_ms > 0 AND ts > 0 AND (ts + ttl_ms) <= ?1",
            )?;
            let rows = stmt.query_map(params![now_ms], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                ))
            })?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
        };
        if expired.is_empty() {
            tx.commit()?;
            return Ok((Vec::new(), 0, Vec::new()));
        }

        let mut affected_max_ts: std::collections::BTreeMap<String, i64> =
            std::collections::BTreeMap::new();
        let mut orphaned_paths: Vec<String> = Vec::new();
        let mut deleted_count = 0usize;
        let norm_now_ms = normalize_ts_ms(now_ms);

        for (thread_id, msg_id, msg_ts) in &expired {
            let mut paths = Self::cleanup_orphaned_media_for_msg_in_tx(
                &tx,
                thread_id,
                msg_id,
                Some("ttl_expired"),
            )?;
            orphaned_paths.append(&mut paths);
            fts_delete_row_in_tx(&tx, thread_id, msg_id)?;
            let rows_deleted = tx.execute(
                "DELETE FROM hist.messages WHERE thread_id = ?1 AND msg_id = ?2",
                params![thread_id, msg_id],
            )?;
            tx.execute(
                "DELETE FROM hist.message_translations WHERE msg_id = ?1",
                params![msg_id],
            )?;
            if rows_deleted > 0 {
                let mut_ts = Self::next_local_mutation_ts_in_tx(&tx)?;
                let norm_msg_ts = normalize_ts_ms(*msg_ts);
                let deleted_ts = mut_ts.max(norm_msg_ts).max(norm_now_ms);
                tx.execute(
                    "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts, msg_ts)
                     VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                         deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts),
                         local_mutation_ts = MAX(gdrive_deleted_messages.local_mutation_ts, excluded.local_mutation_ts),
                         msg_ts = CASE
                             WHEN excluded.msg_ts > 0 THEN excluded.msg_ts
                             ELSE gdrive_deleted_messages.msg_ts
                         END",
                    params![thread_id, msg_id, deleted_ts, mut_ts, norm_msg_ts],
                )?;
                deleted_count += rows_deleted;
                let entry = affected_max_ts.entry(thread_id.clone()).or_insert(0);
                if norm_msg_ts > *entry {
                    *entry = norm_msg_ts;
                }
            }
        }

        let affected_thread_ids: Vec<String> = affected_max_ts.keys().cloned().collect();
        for (tid, max_del_msg_ts) in &affected_max_ts {
            let cur_thread_last_ts: i64 = tx
                .query_row(
                    "SELECT COALESCE(last_ts, 0) FROM threads WHERE id = ?1 LIMIT 1",
                    params![tid],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            if *max_del_msg_ts <= 0 || normalize_ts_ms(cur_thread_last_ts) <= *max_del_msg_ts {
                let _ = Self::recompute_thread_preview_in_tx(&tx, &self.cipher, tid)?;
            }
        }
        tx.commit()?;
        Ok((affected_thread_ids, deleted_count, orphaned_paths))
    }

    pub fn get_cached_translations(
        &self,
        items: &[(String, String)],
        target_lang: &str,
    ) -> Result<HashMap<String, TranslationResult>> {
        let lang = target_lang.trim().to_ascii_uppercase();
        let mut out = HashMap::new();
        if lang.is_empty() || items.is_empty() {
            return Ok(out);
        }
        let mut stmt = self.conn.prepare(
            "SELECT text_hash, translated_text, detected_source_lang, skipped
             FROM message_translations
             WHERE msg_id = ?1 AND target_lang = ?2
             LIMIT 1",
        )?;
        for (msg_id, text) in items {
            let expected_hash = self.cipher.keyed_translation_mac(msg_id, text);
            let row: Option<(String, String, Option<String>, i64)> = stmt
                .query_row(params![msg_id, &lang], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            if let Some((stored_hash, enc_text, det_lang, skipped_i64)) = row {
                if stored_hash != expected_hash {
                    continue;
                }
                let Ok(plain) = self
                    .cipher
                    .decrypt_str(&translation_aad(msg_id, &lang), &enc_text)
                else {
                    continue;
                };
                out.insert(
                    msg_id.clone(),
                    TranslationResult {
                        msg_id: msg_id.clone(),
                        translated_text: plain,
                        detected_source_lang: det_lang,
                        skipped: skipped_i64 != 0,
                    },
                );
            }
        }
        Ok(out)
    }

    pub fn upsert_cached_translations(
        &mut self,
        entries: &[(String, String, TranslationResult)],
        target_lang: &str,
        provider: &str,
    ) -> Result<()> {
        let lang = target_lang.trim().to_ascii_uppercase();
        if lang.is_empty() || entries.is_empty() {
            return Ok(());
        }
        let now = chrono::Utc::now().timestamp_millis();
        let tx = self.conn.transaction()?;
        {
            let mut stmt = tx.prepare(
                "INSERT OR REPLACE INTO message_translations
                 (msg_id, target_lang, text_hash, provider, translated_text, detected_source_lang, skipped, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            )?;
            for (msg_id, orig_text, tr) in entries {
                let text_hash = self.cipher.keyed_translation_mac(msg_id, orig_text);
                let enc_text = self
                    .cipher
                    .encrypt_str(&translation_aad(msg_id, &lang), &tr.translated_text)?;
                stmt.execute(params![
                    msg_id,
                    &lang,
                    text_hash,
                    provider,
                    enc_text,
                    tr.detected_source_lang.as_deref(),
                    tr.skipped as i64,
                    now,
                ])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    pub fn clear_cached_translations(
        &self,
        msg_ids: Option<&[String]>,
        target_lang: Option<&str>,
    ) -> Result<usize> {
        let lang = target_lang
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_uppercase);
        let affected = match (msg_ids, lang.as_deref()) {
            (Some([]), _) => return Ok(0),
            (None, None) => self.conn.execute("DELETE FROM message_translations", [])?,
            (None, Some(l)) => self.conn.execute(
                "DELETE FROM message_translations WHERE target_lang = ?1",
                params![l],
            )?,
            (Some(ids), None) => {
                let tx = self.conn.unchecked_transaction()?;
                let mut total = 0usize;
                {
                    let mut stmt =
                        tx.prepare("DELETE FROM message_translations WHERE msg_id = ?1")?;
                    for id in ids {
                        total += stmt.execute(params![id])?;
                    }
                }
                tx.commit()?;
                total
            }
            (Some(ids), Some(l)) => {
                let tx = self.conn.unchecked_transaction()?;
                let mut total = 0usize;
                {
                    let mut stmt = tx.prepare(
                        "DELETE FROM message_translations WHERE msg_id = ?1 AND target_lang = ?2",
                    )?;
                    for id in ids {
                        total += stmt.execute(params![id, l])?;
                    }
                }
                tx.commit()?;
                total
            }
        };
        Ok(affected)
    }

    pub fn set_message_pinned(
        &self,
        thread_id: &str,
        msg_id: &str,
        pinned: bool,
    ) -> Result<Option<MessageDto>> {
        let mut_ts = self.next_local_mutation_ts()?;
        let affected = self.conn.execute(
            "UPDATE messages
             SET is_pinned = ?3,
                 index_mask = CASE
                     WHEN ?3 = 1 AND is_recalled = 0 THEN (index_mask | 32)
                     ELSE (index_mask & ~32)
                 END,
                 updated_ts = ?4
             WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id, pinned as i64, mut_ts],
        )?;
        if affected == 0 {
            return Ok(None);
        }
        self.get_message(thread_id, msg_id)
    }

    fn load_reaction_actors(&self, thread_id: &str, msg_id: &str) -> ReactionActorsMap {
        let raw: Option<String> = self
            .conn
            .query_row(
                "SELECT reaction_actors_json FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                params![thread_id, msg_id],
                |r| r.get(0),
            )
            .optional()
            .ok()
            .flatten();
        let Some(stored) = raw.filter(|s| !s.trim().is_empty()) else {
            return BTreeMap::new();
        };
        let aad = msg_aad(thread_id, msg_id);
        let Ok(plain) = self.cipher.decrypt_or_legacy(&aad, &stored) else {
            return BTreeMap::new();
        };
        parse_reaction_actors_json(&plain)
    }

    fn save_message_reactions(
        &self,
        thread_id: &str,
        msg_id: &str,
        reactions: &[ReactionSummary],
        actors: &ReactionActorsMap,
    ) -> Result<()> {
        let aad = msg_aad(thread_id, msg_id);
        let reactions_json =
            serde_json::to_string(reactions).unwrap_or_else(|_| "[]".to_string());
        let enc_reactions = self.cipher.encrypt_str(&aad, &reactions_json)?;
        let enc_actors = if actors.is_empty() {
            String::new()
        } else {
            let actors_json = serde_json::to_string(actors).unwrap_or_else(|_| "{}".to_string());
            self.cipher.encrypt_str(&aad, &actors_json)?
        };
        let mut_ts = self.next_local_mutation_ts()?;
        self.conn.execute(
            "UPDATE messages
             SET reactions_json = ?3, reaction_actors_json = ?4, updated_ts = ?5
             WHERE thread_id = ?1 AND msg_id = ?2",
            params![thread_id, msg_id, enc_reactions, enc_actors, mut_ts],
        )?;
        Ok(())
    }

    pub fn apply_reaction(
        &mut self,
        thread_id: &str,
        msg_id: &str,
        emoji: Option<&str>,
        me: bool,
        removed: bool,
    ) -> Result<Option<MessageDto>> {
        self.apply_reaction_event(thread_id, msg_id, None, None, emoji, me, removed)
    }

    #[allow(clippy::too_many_arguments)]
    pub fn apply_reaction_event(
        &mut self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        actor_id: Option<&str>,
        emoji: Option<&str>,
        me: bool,
        removed: bool,
    ) -> Result<Option<MessageDto>> {
        self.apply_reaction_event_with_count(
            thread_id,
            msg_id,
            cli_msg_id,
            actor_id,
            emoji,
            me,
            removed,
            None,
            false,
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn apply_reaction_event_with_count(
        &mut self,
        thread_id: &str,
        msg_id: &str,
        cli_msg_id: Option<&str>,
        actor_id: Option<&str>,
        emoji: Option<&str>,
        me: bool,
        removed: bool,
        tap_count: Option<u32>,
        allow_multi_tap: bool,
    ) -> Result<Option<MessageDto>> {
        let Some(mut msg) = self.get_message_by_ids(thread_id, msg_id, cli_msg_id)? else {
            return Ok(None);
        };
        let normalized_changed = normalize_reaction_summaries(&mut msg.reactions);
        let mut actors = self.load_reaction_actors(&msg.thread_id, &msg.msg_id);
        let canonical_emoji = emoji.and_then(canonicalize_reaction_emoji);
        let actor_key = if me {
            Some("__me__".to_string())
        } else {
            actor_id
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .map(|s| format!("u:{s}"))
        };

        if removed {
            let mut changed = normalized_changed;
            if me {
                let removed_entries: Vec<(String, u32)> = if let Some(ref target) = canonical_emoji {
                    let mut out = Vec::new();
                    if let Some(map) = actors.get_mut("__me__") {
                        if let Some(cnt) = map.remove(target) {
                            out.push((target.clone(), cnt));
                        }
                        if map.is_empty() {
                            actors.remove("__me__");
                        }
                    }
                    out
                } else {
                    actors
                        .remove("__me__")
                        .map(|m| m.into_iter().collect())
                        .unwrap_or_default()
                };
                if !removed_entries.is_empty() {
                    changed = true;
                    for (em, cnt) in &removed_entries {
                        if let Some(pos) = msg.reactions.iter().position(|r| r.emoji == *em) {
                            msg.reactions[pos].me = false;
                            msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(*cnt);
                            if msg.reactions[pos].count == 0 {
                                msg.reactions.remove(pos);
                            }
                        }
                    }
                }
                if canonical_emoji.is_none() {
                    let mut idx = 0;
                    while idx < msg.reactions.len() {
                        if msg.reactions[idx].me {
                            msg.reactions[idx].me = false;
                            msg.reactions[idx].count = msg.reactions[idx].count.saturating_sub(1);
                            changed = true;
                            if msg.reactions[idx].count == 0 {
                                msg.reactions.remove(idx);
                                continue;
                            }
                        }
                        idx += 1;
                    }
                } else if removed_entries.is_empty() {
                    if let Some(pos) = msg.reactions.iter().position(|r| {
                        r.me && canonical_emoji
                            .as_deref()
                            .is_none_or(|target| r.emoji == target)
                    }) {
                        msg.reactions[pos].me = false;
                        msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                        if msg.reactions[pos].count == 0 {
                            msg.reactions.remove(pos);
                        }
                        changed = true;
                    }
                }
            } else {
                let removed_entries: Vec<(String, u32)> = if let Some(ref ak) = actor_key {
                    if let Some(ref target) = canonical_emoji {
                        let mut out = Vec::new();
                        if let Some(map) = actors.get_mut(ak) {
                            if let Some(cnt) = map.remove(target) {
                                out.push((target.clone(), cnt));
                            }
                            if map.is_empty() {
                                actors.remove(ak);
                            }
                        }
                        out
                    } else {
                        actors
                            .remove(ak)
                            .map(|m| m.into_iter().collect())
                            .unwrap_or_default()
                    }
                } else {
                    Vec::new()
                };
                if !removed_entries.is_empty() {
                    changed = true;
                    for (em, cnt) in &removed_entries {
                        if let Some(pos) = msg
                            .reactions
                            .iter()
                            .position(|r| r.emoji == *em && r.count > u32::from(r.me))
                        {
                            let me_floor = actors
                                .get("__me__")
                                .and_then(|m| m.get(em))
                                .copied()
                                .unwrap_or_else(|| u32::from(msg.reactions[pos].me));
                            let next = msg.reactions[pos].count.saturating_sub(*cnt).max(me_floor);
                            msg.reactions[pos].count = next;
                            if msg.reactions[pos].count == 0 {
                                msg.reactions.remove(pos);
                            }
                        }
                    }
                } else if let Some(target) = canonical_emoji {
                    if let Some(pos) = msg
                        .reactions
                        .iter()
                        .position(|r| r.emoji == target && r.count > u32::from(r.me))
                    {
                        msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                        if msg.reactions[pos].count == 0 {
                            msg.reactions.remove(pos);
                        }
                        changed = true;
                    }
                } else if let Some(pos) = msg
                    .reactions
                    .iter()
                    .rposition(|r| r.count > u32::from(r.me))
                {
                    msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                    if msg.reactions[pos].count == 0 {
                        msg.reactions.remove(pos);
                    }
                    changed = true;
                }
            }

            msg.reaction_actors = reaction_actors_to_summaries(&actors);
            if changed {
                self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
            }
            return Ok(Some(msg));
        }

        let Some(target) = canonical_emoji else {
            msg.reaction_actors = reaction_actors_to_summaries(&actors);
            if normalized_changed {
                self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
            }
            return Ok(Some(msg));
        };

        let mut delta_to_add: u32 = 1;
        if me {
            let cur_me_for_target = actors
                .get("__me__")
                .and_then(|m| m.get(&target))
                .copied()
                .unwrap_or(0);
            let target_already_me = msg.reactions.iter().any(|r| r.emoji == target && r.me);

            if allow_multi_tap || tap_count.is_some_and(|c| c > cur_me_for_target.max(1)) {
                let prev = if cur_me_for_target > 0 {
                    cur_me_for_target
                } else if target_already_me {
                    1
                } else {
                    0
                };
                let desired = if let Some(c) = tap_count.filter(|&c| c > 1) {
                    c.clamp(1, 99)
                } else {
                    prev.saturating_add(1).min(99)
                };
                if desired <= prev {
                    if cur_me_for_target == 0 && target_already_me {
                        actors
                            .entry("__me__".to_string())
                            .or_default()
                            .insert(target, prev);
                        msg.reaction_actors = reaction_actors_to_summaries(&actors);
                        self.save_message_reactions(
                            &msg.thread_id,
                            &msg.msg_id,
                            &msg.reactions,
                            &actors,
                        )?;
                    } else {
                        msg.reaction_actors = reaction_actors_to_summaries(&actors);
                        if normalized_changed {
                            self.save_message_reactions(
                                &msg.thread_id,
                                &msg.msg_id,
                                &msg.reactions,
                                &actors,
                            )?;
                        }
                    }
                    return Ok(Some(msg));
                }
                delta_to_add = desired.saturating_sub(prev);
                actors
                    .entry("__me__".to_string())
                    .or_default()
                    .insert(target.clone(), desired);
            } else {
                if target_already_me {
                    let needs_actor_sync = cur_me_for_target == 0;
                    if normalized_changed || needs_actor_sync {
                        actors
                            .entry("__me__".to_string())
                            .or_default()
                            .insert(target, 1);
                        msg.reaction_actors = reaction_actors_to_summaries(&actors);
                        self.save_message_reactions(
                            &msg.thread_id,
                            &msg.msg_id,
                            &msg.reactions,
                            &actors,
                        )?;
                    } else {
                        msg.reaction_actors = reaction_actors_to_summaries(&actors);
                    }
                    return Ok(Some(msg));
                }
                let prev_entries: Vec<(String, u32)> = actors
                    .remove("__me__")
                    .map(|m| m.into_iter().collect())
                    .unwrap_or_default();
                if !prev_entries.is_empty() {
                    for (prev_em, prev_cnt) in prev_entries {
                        if let Some(prev_pos) = msg.reactions.iter().position(|r| r.emoji == prev_em) {
                            msg.reactions[prev_pos].me = false;
                            msg.reactions[prev_pos].count =
                                msg.reactions[prev_pos].count.saturating_sub(prev_cnt);
                            if msg.reactions[prev_pos].count == 0 {
                                msg.reactions.remove(prev_pos);
                            }
                        }
                    }
                } else if let Some(prev_pos) = msg.reactions.iter().position(|r| r.me) {
                    msg.reactions[prev_pos].me = false;
                    msg.reactions[prev_pos].count = msg.reactions[prev_pos].count.saturating_sub(1);
                    if msg.reactions[prev_pos].count == 0 {
                        msg.reactions.remove(prev_pos);
                    }
                }
                let count_val = tap_count.unwrap_or(1).clamp(1, 99);
                delta_to_add = count_val;
                actors
                    .entry("__me__".to_string())
                    .or_default()
                    .insert(target.clone(), count_val);
            }
        } else if let Some(ref ak) = actor_key {
            let cur_for_target = actors
                .get(ak)
                .and_then(|m| m.get(&target))
                .copied()
                .unwrap_or(0);
            if let Some(desired_raw) = tap_count.filter(|&c| c > 1) {
                let desired = desired_raw.clamp(1, 99);
                if desired <= cur_for_target {
                    msg.reaction_actors = reaction_actors_to_summaries(&actors);
                    if normalized_changed {
                        self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
                    }
                    return Ok(Some(msg));
                }
                delta_to_add = desired.saturating_sub(cur_for_target);
                actors
                    .entry(ak.clone())
                    .or_default()
                    .insert(target.clone(), desired);
            } else if cur_for_target > 0 {
                if allow_multi_tap {
                    let next = cur_for_target.saturating_add(1).min(99);
                    delta_to_add = next.saturating_sub(cur_for_target);
                    actors.entry(ak.clone()).or_default().insert(target.clone(), next);
                } else {
                    msg.reaction_actors = reaction_actors_to_summaries(&actors);
                    if normalized_changed {
                        self.save_message_reactions(
                            &msg.thread_id,
                            &msg.msg_id,
                            &msg.reactions,
                            &actors,
                        )?;
                    }
                    return Ok(Some(msg));
                }
            } else {
                if !allow_multi_tap {
                    if let Some(prev_map) = actors.remove(ak) {
                        for (prev_emoji, prev_cnt) in prev_map {
                            if let Some(prev_pos) = msg
                                .reactions
                                .iter()
                                .position(|r| r.emoji == prev_emoji && r.count > u32::from(r.me))
                            {
                                let me_floor = actors
                                    .get("__me__")
                                    .and_then(|m| m.get(&prev_emoji))
                                    .copied()
                                    .unwrap_or_else(|| u32::from(msg.reactions[prev_pos].me));
                                msg.reactions[prev_pos].count = msg.reactions[prev_pos]
                                    .count
                                    .saturating_sub(prev_cnt)
                                    .max(me_floor);
                                if msg.reactions[prev_pos].count == 0 {
                                    msg.reactions.remove(prev_pos);
                                }
                            }
                        }
                    }
                }
                actors
                    .entry(ak.clone())
                    .or_default()
                    .insert(target.clone(), 1);
            }
        }

        if let Some(existing) = msg.reactions.iter_mut().find(|r| r.emoji == target) {
            existing.count = existing.count.saturating_add(delta_to_add);
            if me {
                existing.me = true;
            }
        } else {
            msg.reactions.push(ReactionSummary {
                emoji: target,
                count: delta_to_add.max(1),
                me,
            });
        }
        msg.reaction_actors = reaction_actors_to_summaries(&actors);
        self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
        Ok(Some(msg))
    }

    pub fn tap_reaction(
        &mut self,
        thread_id: &str,
        msg_id: &str,
        emoji: &str,
    ) -> Result<Option<MessageDto>> {
        let Some(msg) = self.get_message_by_ids(thread_id, msg_id, None)? else {
            return Ok(None);
        };
        let target = canonicalize_reaction_emoji(emoji).unwrap_or_else(|| emoji.trim().to_string());
        self.apply_reaction_event_with_count(
            &msg.thread_id,
            &msg.msg_id,
            msg.cli_msg_id.as_deref(),
            None,
            Some(&target),
            true,
            false,
            None,
            true,
        )
    }

    pub fn remove_own_reactions(
        &mut self,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Option<MessageDto>> {
        let Some(msg) = self.get_message_by_ids(thread_id, msg_id, None)? else {
            return Ok(None);
        };
        self.apply_reaction_event_with_count(
            &msg.thread_id,
            &msg.msg_id,
            msg.cli_msg_id.as_deref(),
            None,
            None,
            true,
            true,
            None,
            false,
        )
    }

    pub fn toggle_reaction(
        &mut self,
        thread_id: &str,
        msg_id: &str,
        emoji: &str,
    ) -> Result<Option<(MessageDto, bool)>> {
        let Some(mut msg) = self.get_message_by_ids(thread_id, msg_id, None)? else {
            return Ok(None);
        };
        normalize_reaction_summaries(&mut msg.reactions);
        let target = canonicalize_reaction_emoji(emoji).unwrap_or_else(|| emoji.trim().to_string());
        let already_me = msg.reactions.iter().any(|r| r.emoji == target && r.me);
        let updated = self
            .apply_reaction_event(
                &msg.thread_id,
                &msg.msg_id,
                msg.cli_msg_id.as_deref(),
                None,
                Some(&target),
                true,
                already_me,
            )?
            .unwrap_or(msg);
        Ok(Some((updated, already_me)))
    }

    pub fn mark_reaction_event_seen(&self, keys: &[String]) -> Result<bool> {
        let clean_keys: Vec<&str> = keys
            .iter()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .collect();
        if clean_keys.is_empty() {
            return Ok(true);
        }
        let mut already_seen = false;
        for k in &clean_keys {
            let exists: bool = self.conn.query_row(
                "SELECT EXISTS(SELECT 1 FROM main.seen_reaction_events WHERE event_key = ?1)",
                params![k],
                |r| r.get(0),
            )?;
            if exists {
                already_seen = true;
                break;
            }
        }
        let now_ms = chrono::Utc::now().timestamp_millis().max(1);
        for k in &clean_keys {
            self.conn.execute(
                "INSERT OR IGNORE INTO main.seen_reaction_events (event_key, created_ts) VALUES (?1, ?2)",
                params![k, now_ms],
            )?;
        }
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM main.seen_reaction_events", [], |r| r.get(0))
            .unwrap_or(0);
        if count > 30_000 {
            let _ = self.conn.execute(
                "DELETE FROM main.seen_reaction_events
                 WHERE event_key IN (
                     SELECT event_key FROM main.seen_reaction_events
                     ORDER BY created_ts ASC
                     LIMIT ?1
                 )",
                params![count - 20_000],
            );
        }
        Ok(!already_seen)
    }

    pub(super) fn heal_replayed_reaction_counts_in_db(&self) -> Result<usize> {
        let mut stmt = self.conn.prepare(
            "SELECT thread_id, msg_id, reactions_json, COALESCE(reaction_actors_json, '')
             FROM hist.messages
             WHERE reactions_json IS NOT NULL
               AND reactions_json != ''
               AND reactions_json != '[]'",
        )?;
        let rows: Vec<(String, String, String, String)> = stmt
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .filter_map(std::result::Result::ok)
            .collect();
        drop(stmt);

        if rows.is_empty() {
            return Ok(0);
        }

        let mut updates: Vec<(String, String, String, String)> = Vec::new();
        for (tid, mid, enc_reacts, enc_actors) in rows {
            let aad = msg_aad(&tid, &mid);
            let Ok(plain_reacts) = self.cipher.decrypt_or_legacy(&aad, &enc_reacts) else {
                continue;
            };
            let Ok(mut reacts) = serde_json::from_str::<Vec<ReactionSummary>>(&plain_reacts) else {
                continue;
            };
            if reacts.is_empty() {
                continue;
            }
            let mut actors: ReactionActorsMap = if !enc_actors.trim().is_empty() {
                self.cipher
                    .decrypt_or_legacy(&aad, &enc_actors)
                    .map(|p| parse_reaction_actors_json(&p))
                    .unwrap_or_default()
            } else {
                BTreeMap::new()
            };

            let mut needs_fix = false;
            if !actors.is_empty() {
                for emoji_map in actors.values_mut() {
                    for cnt in emoji_map.values_mut() {
                        if *cnt > 1 {
                            *cnt = 1;
                            needs_fix = true;
                        }
                    }
                }
                if needs_fix {
                    let mut totals: BTreeMap<String, (u32, bool)> = BTreeMap::new();
                    for (actor_key, emoji_map) in &actors {
                        let is_me = actor_key == "__me__";
                        for (em, &cnt) in emoji_map {
                            let entry = totals.entry(em.clone()).or_insert((0, false));
                            entry.0 = entry.0.saturating_add(cnt);
                            if is_me {
                                entry.1 = true;
                            }
                        }
                    }
                    reacts = totals
                        .into_iter()
                        .filter(|(_, (cnt, _))| *cnt > 0)
                        .map(|(emoji, (count, me))| ReactionSummary { emoji, count, me })
                        .collect();
                }
            } else if reacts.iter().any(|r| r.count > 2) {
                for r in &mut reacts {
                    if r.count > 2 {
                        r.count = 1;
                        needs_fix = true;
                    }
                }
            }

            if needs_fix {
                let next_reacts_json =
                    serde_json::to_string(&reacts).unwrap_or_else(|_| "[]".to_string());
                let next_enc_reacts = self.cipher.encrypt_str(&aad, &next_reacts_json)?;
                let next_enc_actors = if actors.is_empty() {
                    String::new()
                } else {
                    let next_actors_json =
                        serde_json::to_string(&actors).unwrap_or_else(|_| "{}".to_string());
                    self.cipher.encrypt_str(&aad, &next_actors_json)?
                };
                updates.push((tid, mid, next_enc_reacts, next_enc_actors));
            }
        }

        if updates.is_empty() {
            return Ok(0);
        }
        let count = updates.len();
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut upd = tx.prepare(
                "UPDATE hist.messages
                 SET reactions_json = ?3, reaction_actors_json = ?4
                 WHERE thread_id = ?1 AND msg_id = ?2",
            )?;
            for (tid, mid, r_enc, a_enc) in updates {
                upd.execute(params![tid, mid, r_enc, a_enc])?;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    pub fn get_latest_incoming_message(&self, thread_id: &str) -> Result<Option<(String, String, i64)>> {
        let row: Option<(String, String, i64)> = self
            .conn
            .query_row(
                "SELECT msg_id, sender_id, ts FROM messages
                 WHERE thread_id = ?1 AND is_outgoing = 0
                 ORDER BY ts DESC LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()?;
        let Some((msg_id, enc_sender_id, ts)) = row else {
            return Ok(None);
        };
        let sender_id = self
            .cipher
            .decrypt_str(&msg_aad(thread_id, &msg_id), &enc_sender_id)?;
        Ok(Some((msg_id, sender_id, ts)))
    }

    pub fn get_latest_incoming_message_with_type(
        &self,
        thread_id: &str,
    ) -> Result<Option<(String, String, String)>> {
        let Some((msg_id, _cli_msg_id, sender_id, msg_type, _ts)) =
            self.get_latest_incoming_message_for_seen(thread_id)?
        else {
            return Ok(None);
        };
        Ok(Some((msg_id, sender_id, msg_type)))
    }

    pub fn get_latest_incoming_message_for_seen(
        &self,
        thread_id: &str,
    ) -> Result<Option<IncomingSeenMeta>> {
        let row: Option<(String, String, String, String, i64)> = self
            .conn
            .query_row(
                "SELECT msg_id, cli_msg_id, sender_id, msg_type, ts FROM messages
                 WHERE thread_id = ?1 AND is_outgoing = 0
                 ORDER BY ts DESC, msg_id DESC LIMIT 1",
                params![thread_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .optional()?;
        let Some((msg_id, raw_cli_msg_id, enc_sender_id, msg_type, ts)) = row else {
            return Ok(None);
        };
        let sender_id = self
            .cipher
            .decrypt_str(&msg_aad(thread_id, &msg_id), &enc_sender_id)?;
        let normalized_type = if msg_type.trim().is_empty() {
            "chat.text".to_string()
        } else {
            msg_type
        };
        let cli_msg_id = {
            let trimmed = raw_cli_msg_id.trim();
            if trimmed.is_empty() || trimmed == "0" {
                None
            } else {
                Some(trimmed.to_string())
            }
        };
        Ok(Some((msg_id, cli_msg_id, sender_id, normalized_type, ts)))
    }

    pub(super) fn list_thread_media_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        limit: usize,
    ) -> Result<(Vec<MessageDto>, Vec<MessageDto>)> {
        let limit_i64 = limit as i64;
        let now_ms = super::current_store_now_ms();
        let media_rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 3) != 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
            params![thread_id, now_ms, limit_i64],
        )?;
        let file_rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 12) != 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
            params![thread_id, now_ms, limit_i64],
        )?;
        let normalize_rows = |rows: Vec<MessageDto>, allow_gif_cdns: bool| -> Vec<MessageDto> {
            let mut out = Vec::with_capacity(rows.len());
            for mut m in rows {
                let Some(raw_url) = m.attachment_url.as_deref() else {
                    continue;
                };
                let normalized = if allow_gif_cdns {
                    crate::session::normalize_allowed_gif_url(raw_url)
                } else {
                    crate::session::normalize_allowed_media_url(raw_url)
                };
                let Ok(normalized_url) = normalized else {
                    continue;
                };
                let url_str = normalized_url.to_string();
                let url_lower = url_str.to_lowercase();
                if url_lower.contains("/reminder_") || url_lower.contains("/reminder-") {
                    continue;
                }
                m.attachment_url = Some(url_str);
                out.push(m);
            }
            out
        };
        let mut out_files = normalize_rows(file_rows, false);
        Self::enrich_messages_saved_paths_with_conn(conn, cipher, &mut out_files)?;
        Ok((normalize_rows(media_rows, true), out_files))
    }

    pub fn list_thread_media(
        &self,
        thread_id: &str,
        limit: usize,
    ) -> Result<(Vec<MessageDto>, Vec<MessageDto>)> {
        Self::list_thread_media_with_conn(&self.conn, &self.cipher, thread_id, limit)
    }

    pub(super) fn list_thread_links_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        let now_ms = super::current_store_now_ms();
        let rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 16) != 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
            params![thread_id, now_ms, limit as i64],
        )?;
        Ok(rows
            .into_iter()
            .filter(|m| {
                let text_lower = m.text.to_ascii_lowercase();
                if text_lower.contains("http://") || text_lower.contains("https://") {
                    return true;
                }
                if m.attachment_name.as_deref().is_some_and(|name| {
                    let n = name.to_ascii_lowercase();
                    n.contains("http://") || n.contains("https://")
                }) {
                    return true;
                }
                m.attachment_url.as_deref().is_some_and(is_external_web_page_url)
            })
            .collect())
    }

    pub fn list_thread_links(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::list_thread_links_with_conn(&self.conn, &self.cipher, thread_id, limit)
    }

    pub fn list_recent_stickers(&self, limit: usize) -> Result<Vec<(u64, u64, String)>> {
        Ok(self
            .list_recent_stickers_with_types(limit)?
            .into_iter()
            .map(|(id, cate_id, _stype, url)| (id, cate_id, url))
            .collect())
    }

    pub fn list_recent_stickers_with_types(
        &self,
        limit: usize,
    ) -> Result<Vec<(u64, u64, u64, String)>> {
        let scan_limit = limit.saturating_mul(5).max(150) as i64;
        let now_ms = super::current_store_now_ms();
        let rows = self.query_messages(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE is_recalled = 0
               AND attachment_url IS NOT NULL
               AND attachment_url != ''
               AND LOWER(msg_type) IN ('chat.sticker', 'sticker', '4', '13', '35', '36')
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?1)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![now_ms, scan_limit],
        )?;
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for m in rows {
            if out.len() >= limit {
                break;
            }
            let Some(url) = m.attachment_url.clone().filter(|u| !u.is_empty()) else {
                continue;
            };
            let mut cate_id = 0_u64;
            let mut sticker_id = 0_u64;
            let mut sticker_type = 1_u64;
            if let Some(name) = m.attachment_name.as_deref() {
                if let Some(rest) = name.strip_prefix("sticker_") {
                    let stem = rest.split('.').next().unwrap_or(rest);
                    let parts: Vec<&str> = stem.split('_').collect();
                    if parts.len() >= 2 {
                        cate_id = parts[0].parse().unwrap_or(0);
                        sticker_id = parts[1].parse().unwrap_or(0);
                        if parts.len() >= 3 {
                            if let Some(t_str) = parts[2].strip_prefix('t') {
                                sticker_type = t_str.parse::<u64>().ok().filter(|&v| v > 0).unwrap_or(1);
                            }
                        }
                    }
                }
            }
            if sticker_id == 0 {
                if let Some(eid_part) = url.split("eid=").nth(1) {
                    sticker_id = eid_part
                        .split('&')
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                } else if let Some(last) = url.split('/').next_back() {
                    sticker_id = last
                        .split('.')
                        .next()
                        .and_then(|s| s.parse().ok())
                        .unwrap_or(0);
                }
            }
            if sticker_id > 0 && seen.insert(sticker_id) {
                out.push((sticker_id, cate_id, sticker_type, url));
            }
        }
        Ok(out)
    }

    pub fn get_meta_string(&self, key: &str) -> Result<Option<String>> {
        self.conn
            .query_row(
                "SELECT v FROM store_meta WHERE k = ?1 LIMIT 1",
                params![key],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn set_meta_string(&self, key: &str, value: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO store_meta (k, v) VALUES (?1, ?2) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
            params![key, value],
        )?;
        Ok(())
    }

    pub fn list_recent_gifs(&self, limit: usize) -> Result<Vec<(String, String, String)>> {
        let scan_limit = limit.saturating_mul(10).max(240) as i64;
        let now_ms = super::current_store_now_ms();
        let rows = self.query_messages(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE is_recalled = 0
               AND attachment_url IS NOT NULL
               AND attachment_url != ''
               AND LOWER(msg_type) IN ('chat.gif', 'gif', '49', 'chat.photo', 'photo', '2', '32')
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?1)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![now_ms, scan_limit],
        )?;
        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::new();
        for m in rows {
            if out.len() >= limit {
                break;
            }
            let Some(url) = m
                .attachment_url
                .as_deref()
                .map(str::trim)
                .filter(|u| !u.is_empty())
            else {
                continue;
            };
            let mt = m.msg_type.trim().to_ascii_lowercase();
            let url_path = url.split(['?', '#']).next().unwrap_or(url).to_ascii_lowercase();
            let name_lower = m
                .attachment_name
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            let is_gif = matches!(mt.as_str(), "chat.gif" | "gif" | "49")
                || url_path.ends_with(".gif")
                || name_lower.ends_with(".gif");
            if !is_gif {
                continue;
            }
            let canonical_key = url.to_ascii_lowercase();
            if !seen.insert(canonical_key) {
                continue;
            }
            let title = m
                .attachment_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("GIF")
                .to_string();
            out.push((m.msg_id, url.to_string(), title));
        }
        Ok(out)
    }

    pub(super) fn list_pinned_messages_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        let now_ms = super::current_store_now_ms();
        let mut msgs = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 32) != 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
            params![thread_id, now_ms, limit as i64],
        )?;
        msgs.reverse();
        Self::enrich_messages_quotes_with_conn(conn, cipher, &mut msgs)?;
        Self::enrich_messages_saved_paths_with_conn(conn, cipher, &mut msgs)?;
        Ok(msgs)
    }

    pub(super) fn enrich_messages_quotes_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        msgs: &mut [MessageDto],
    ) -> Result<()> {
        if msgs.is_empty() {
            return Ok(());
        }
        let mut target_indices: Vec<usize> = Vec::new();
        for (idx, m) in msgs.iter().enumerate() {
            if !m.is_recalled && m.quote.as_ref().is_some_and(quote_needs_enrichment) {
                target_indices.push(idx);
            }
        }
        if target_indices.is_empty() {
            return Ok(());
        }

        let mut in_slice_originals: HashMap<(String, String), MessageDto> = HashMap::new();
        for m in msgs.iter() {
            if m.is_recalled {
                continue;
            }
            in_slice_originals.insert((m.thread_id.clone(), m.msg_id.clone()), m.clone());
            if let Some(cid) = m.cli_msg_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                in_slice_originals
                    .entry((m.thread_id.clone(), cid.to_string()))
                    .or_insert_with(|| m.clone());
            }
        }

        let mut missing_by_thread: HashMap<String, Vec<String>> = HashMap::new();
        let mut remaining_indices: Vec<usize> = Vec::new();
        for idx in target_indices {
            let thread_id = msgs[idx].thread_id.clone();
            let qid = msgs[idx]
                .quote
                .as_ref()
                .map(|q| q.msg_id.trim().to_string())
                .unwrap_or_default();
            if qid.is_empty() {
                continue;
            }
            if let Some(orig) = in_slice_originals.get(&(thread_id.clone(), qid.clone())) {
                if let Some(ref mut quote) = msgs[idx].quote {
                    enrich_quote_from_original(quote, orig);
                }
            } else {
                missing_by_thread.entry(thread_id).or_default().push(qid);
                remaining_indices.push(idx);
            }
        }

        if remaining_indices.is_empty() {
            return Ok(());
        }

        let now_ms = super::current_store_now_ms();
        let mut fetched_originals: HashMap<(String, String), MessageDto> = HashMap::new();
        for (thread_id, mut ids) in missing_by_thread {
            ids.sort();
            ids.dedup();
            for chunk in ids.chunks(200) {
                let placeholders: Vec<String> =
                    (0..chunk.len()).map(|i| format!("?{}", i + 3)).collect();
                let in_clause = placeholders.join(", ");
                let sql = format!(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                     FROM messages
                     WHERE thread_id = ?1
                       AND is_recalled = 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                       AND (msg_id IN ({in_clause}) OR cli_msg_id IN ({in_clause}))"
                );
                let mut sql_params: Vec<rusqlite::types::Value> =
                    Vec::with_capacity(chunk.len() + 2);
                sql_params.push(rusqlite::types::Value::Text(thread_id.clone()));
                sql_params.push(rusqlite::types::Value::Integer(now_ms));
                for id in chunk {
                    sql_params.push(rusqlite::types::Value::Text(id.clone()));
                }
                let rows = Self::query_messages_with_conn(
                    conn,
                    cipher,
                    &sql,
                    rusqlite::params_from_iter(sql_params),
                )?;
                for orig in rows {
                    fetched_originals
                        .insert((orig.thread_id.clone(), orig.msg_id.clone()), orig.clone());
                    if let Some(cid) = orig
                        .cli_msg_id
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        fetched_originals
                            .entry((orig.thread_id.clone(), cid.to_string()))
                            .or_insert(orig);
                    }
                }
            }
        }

        for idx in remaining_indices {
            let thread_id = msgs[idx].thread_id.clone();
            let qid = msgs[idx]
                .quote
                .as_ref()
                .map(|q| q.msg_id.trim().to_string())
                .unwrap_or_default();
            if let Some(orig) = fetched_originals.get(&(thread_id, qid)) {
                if let Some(ref mut quote) = msgs[idx].quote {
                    enrich_quote_from_original(quote, orig);
                }
            }
        }
        Ok(())
    }

    pub fn list_pinned_messages(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::list_pinned_messages_with_conn(&self.conn, &self.cipher, thread_id, limit)
    }

    pub(super) fn load_messages_before_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        before_ts: Option<i64>,
        before_msg_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        let cutoff_ts = before_ts.unwrap_or(i64::MAX);
        let now_ms = super::current_store_now_ms();
        let mut msgs = match before_msg_id.filter(|s| !s.trim().is_empty()) {
            Some(cutoff_id) if before_ts.is_some() => Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                 FROM messages
                 WHERE thread_id = ?1
                   AND (ts, msg_id) < (?2, ?3)
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?4)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT ?5",
                params![thread_id, cutoff_ts, cutoff_id, now_ms, limit as i64],
            )?,
            _ => Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                 FROM messages
                 WHERE thread_id = ?1
                   AND ts < ?2
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT ?4",
                params![thread_id, cutoff_ts, now_ms, limit as i64],
            )?,
        };
        msgs.reverse();
        Self::enrich_messages_quotes_with_conn(conn, cipher, &mut msgs)?;
        Self::enrich_messages_saved_paths_with_conn(conn, cipher, &mut msgs)?;
        Ok(msgs)
    }

    pub fn load_messages_before(
        &self,
        thread_id: &str,
        before_ts: Option<i64>,
        before_msg_id: Option<&str>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        Self::load_messages_before_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            before_ts,
            before_msg_id,
            limit,
        )
    }

    pub fn load_messages(
        &self,
        thread_id: &str,
        before_ts: Option<i64>,
        limit: usize,
    ) -> Result<Vec<MessageDto>> {
        self.load_messages_before(thread_id, before_ts, None, limit)
    }

    pub(super) fn oldest_server_msg_id_with_conn(
        conn: &Connection,
        thread_id: &str,
    ) -> Result<Option<(i64, String)>> {
        let mut stmt = conn.prepare_cached(
            "SELECT ts, msg_id FROM messages
             WHERE thread_id = ?1
               AND msg_id NOT LIKE 'local-%'
               AND msg_id NOT LIKE 'out_%'
             ORDER BY ts ASC, msg_id ASC
             LIMIT 1",
        )?;
        let mut rows = stmt.query(params![thread_id])?;
        if let Some(row) = rows.next()? {
            Ok(Some((row.get(0)?, row.get(1)?)))
        } else {
            Ok(None)
        }
    }

    pub fn oldest_server_msg_id(&self, thread_id: &str) -> Result<Option<(i64, String)>> {
        Self::oldest_server_msg_id_with_conn(&self.conn, thread_id)
    }

    pub(super) fn load_messages_around_with_meta_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        target_ts: i64,
        context_before: usize,
        max_after: usize,
    ) -> Result<(Vec<MessageDto>, bool)> {
        let now_ms = super::current_store_now_ms();
        let mut msgs = if context_before > 0 {
            let mut before = Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
                 FROM messages
                 WHERE thread_id = ?1
                   AND ts < ?2
                   AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
                 ORDER BY ts DESC, msg_id DESC LIMIT ?4",
                params![thread_id, target_ts, now_ms, context_before as i64],
            )?;
            before.reverse();
            before
        } else {
            Vec::new()
        };

        let fetch_after = i64::try_from(max_after.saturating_add(1)).unwrap_or(i64::MAX);
        let mut after = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, mentions_json, group_layout_id, urgency, duration_ms, thumb_url, reaction_actors_json, text_styles_json, ttl_ms
             FROM messages
             WHERE thread_id = ?1
               AND ts >= ?2
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?3)
             ORDER BY ts ASC, msg_id ASC LIMIT ?4",
            params![thread_id, target_ts, now_ms, fetch_after],
        )?;
        let has_newer = after.len() > max_after;
        if has_newer {
            after.truncate(max_after);
        }
        msgs.extend(after);
        Self::enrich_messages_quotes_with_conn(conn, cipher, &mut msgs)?;
        Self::enrich_messages_saved_paths_with_conn(conn, cipher, &mut msgs)?;
        Ok((msgs, has_newer))
    }

    pub fn load_messages_around_with_meta(
        &self,
        thread_id: &str,
        target_ts: i64,
        context_before: usize,
        max_after: usize,
    ) -> Result<(Vec<MessageDto>, bool)> {
        Self::load_messages_around_with_meta_with_conn(
            &self.conn,
            &self.cipher,
            thread_id,
            target_ts,
            context_before,
            max_after,
        )
    }

    pub fn load_messages_around(
        &self,
        thread_id: &str,
        target_ts: i64,
        context_before: usize,
        max_after: usize,
    ) -> Result<Vec<MessageDto>> {
        let (msgs, _has_newer) =
            self.load_messages_around_with_meta(thread_id, target_ts, context_before, max_after)?;
        Ok(msgs)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Sync2ChunkImportStats {
    pub inserted_threads: usize,
    pub inserted_messages: usize,
    pub skipped_messages: usize,
}

impl MessageStore {
    pub fn import_sync2_messages_chunk(
        &mut self,
        threads: &[ThreadDto],
        messages: &[MessageDto],
    ) -> Result<Sync2ChunkImportStats> {
        let tx = self.conn.transaction()?;
        let mut stats = Sync2ChunkImportStats::default();
        let mut seen_threads: HashSet<String> = HashSet::new();

        for incoming in threads {
            let tid = incoming.id.trim();
            if tid.is_empty() || !seen_threads.insert(tid.to_string()) {
                continue;
            }
            let existing: Option<(String, String, String)> = tx
                .prepare_cached("SELECT title, avatar, last_preview FROM threads WHERE id = ?1 LIMIT 1")?
                .query_row(params![tid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;

            let aad = thread_aad(tid);
            let inc_last_ts = normalize_ts_ms(incoming.last_ts);
            match existing {
                None => {
                    let kind_str = match incoming.kind {
                        crate::chat::ThreadKind::Direct => "direct",
                        crate::chat::ThreadKind::Group => "group",
                        crate::chat::ThreadKind::Cloud => "cloud",
                    };
                    let clean_title = incoming.title.trim();
                    let clean_orig = incoming.original_name.trim();
                    let eff_orig = if !clean_orig.is_empty()
                        && !is_placeholder_thread_title(clean_orig, tid)
                    {
                        clean_orig
                    } else if !is_placeholder_thread_title(clean_title, tid) {
                        clean_title
                    } else {
                        ""
                    };
                    let eff_title = if !clean_title.is_empty() {
                        clean_title
                    } else if !eff_orig.is_empty() {
                        eff_orig
                    } else {
                        tid
                    };
                    let enc_title = self.cipher.encrypt_str(&aad, eff_title)?;
                    let enc_orig = self.cipher.encrypt_str(&aad, eff_orig)?;
                    let enc_alias = self.cipher.encrypt_str(&aad, incoming.alias.trim())?;
                    let enc_avatar = self.cipher.encrypt_str(&aad, incoming.avatar.trim())?;
                    let enc_preview = self.cipher.encrypt_str(&aad, &incoming.last_preview)?;
                    tx.prepare_cached(
                        "INSERT INTO threads (
                             id, title, title_norm, original_name, alias, avatar, kind,
                             last_preview, last_ts, unread_count, is_pinned, is_muted,
                             last_read_in_ts, peer_read_ts, muted_until_ts,
                             is_archived, is_hidden, is_low_priority, ttl_ms
                         )
                         VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9, ?10, 0, 0, 0, ?11, ?12, 0, ?13)",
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
                        incoming.is_pinned as i64,
                        incoming.is_muted as i64,
                        incoming.is_archived as i64,
                        incoming.is_hidden as i64,
                        incoming.ttl_ms.max(0),
                    ])?;
                    stats.inserted_threads += 1;
                }
                Some((enc_cur_title, enc_cur_avatar, _)) => {
                    let cur_title = self
                        .cipher
                        .decrypt_str(&aad, &enc_cur_title)
                        .unwrap_or_default();
                    let cur_avatar = self
                        .cipher
                        .decrypt_str(&aad, &enc_cur_avatar)
                        .unwrap_or_default();
                    let inc_title = incoming.title.trim();
                    let inc_avatar = incoming.avatar.trim();
                    let upgrade_title = is_placeholder_thread_title(&cur_title, tid)
                        && !inc_title.is_empty()
                        && !is_placeholder_thread_title(inc_title, tid);
                    let upgrade_avatar = cur_avatar.trim().is_empty() && !inc_avatar.is_empty();
                    if upgrade_title || upgrade_avatar {
                        let next_title = if upgrade_title { inc_title } else { &cur_title };
                        let next_avatar = if upgrade_avatar { inc_avatar } else { &cur_avatar };
                        let enc_title = self.cipher.encrypt_str(&aad, next_title)?;
                        let enc_avatar = self.cipher.encrypt_str(&aad, next_avatar)?;
                        tx.prepare_cached(
                            "UPDATE threads SET title = ?2, avatar = ?3 WHERE id = ?1",
                        )?
                        .execute(params![tid, enc_title, enc_avatar])?;
                    }
                }
            }
        }

        let now_ms = super::current_store_now_ms();
        let mut seen_msg_ids: HashSet<(String, String)> = HashSet::with_capacity(messages.len());
        let mut seen_cli_ids: HashSet<(String, String)> = HashSet::new();
        let mut seen_poll_ids: HashSet<(String, i64)> = HashSet::new();
        let mut existing_poll_ids_by_thread: HashMap<String, HashSet<i64>> = HashMap::new();
        let mut newest_by_thread: HashMap<String, (i64, String, bool, String)> = HashMap::new();

        for m in messages {
            let tid = m.thread_id.trim();
            let mid = m.msg_id.trim();
            if tid.is_empty() || mid.is_empty() {
                continue;
            }
            let ts_pre = normalize_ts_ms(m.ts);
            if super::is_ttl_expired(ts_pre, m.ttl_ms.max(0), now_ms) {
                stats.skipped_messages += 1;
                continue;
            }
            if !seen_msg_ids.insert((tid.to_string(), mid.to_string())) {
                stats.skipped_messages += 1;
                continue;
            }
            let cli_msg_id = m
                .cli_msg_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .unwrap_or("");
            if !cli_msg_id.is_empty()
                && !seen_cli_ids.insert((tid.to_string(), cli_msg_id.to_string()))
            {
                stats.skipped_messages += 1;
                continue;
            }
            let sync_poll_id = parse_poll_dto_from_attachment_name(m.attachment_name.as_deref())
                .map(|p| p.poll_id)
                .filter(|&id| id > 0);
            if let Some(pid) = sync_poll_id {
                if !seen_poll_ids.insert((tid.to_string(), pid)) {
                    stats.skipped_messages += 1;
                    continue;
                }
                let existing_pids = existing_poll_ids_by_thread
                    .entry(tid.to_string())
                    .or_insert_with(|| {
                        let mut pids = HashSet::new();
                        let cands = poll_thread_id_candidates(tid, None);
                        if let Ok(mut stmt) = tx.prepare_cached(
                            "SELECT msg_id, thread_id, attachment_name
                             FROM messages
                             WHERE thread_id = ?1
                               AND (index_mask & 64) != 0",
                        ) {
                            for cand in &cands {
                                if let Ok(mut rows) = stmt.query(params![cand]) {
                                    while let Ok(Some(row)) = rows.next() {
                                        let r_mid: String = row.get(0).unwrap_or_default();
                                        let r_tid: String = row.get(1).unwrap_or_default();
                                        let enc_att: Option<String> = row.get(2).ok().flatten();
                                        let r_aad = msg_aad(&r_tid, &r_mid);
                                        let plain_att = enc_att.as_deref().and_then(|s| {
                                            self.cipher.decrypt_or_legacy(&r_aad, s).ok()
                                        });
                                        if let Some(p) = parse_poll_dto_from_attachment_name(
                                            plain_att.as_deref(),
                                        )
                                        .map(|d| d.poll_id)
                                        .filter(|&id| id > 0)
                                        {
                                            pids.insert(p);
                                        }
                                    }
                                }
                            }
                        }
                        pids
                    });
                if existing_pids.contains(&pid) {
                    stats.skipped_messages += 1;
                    continue;
                }
            }

            let exists_by_msg_id: bool = tx
                .prepare_cached(
                    "SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                )?
                .query_row(params![tid, mid], |_| Ok(true))
                .optional()?
                .unwrap_or(false);
            if exists_by_msg_id {
                let group_layout_id = m
                    .group_layout_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != "0")
                    .unwrap_or("");
                let thumb_plain = m
                    .thumb_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("");
                if !cli_msg_id.is_empty() || !group_layout_id.is_empty() {
                    let _ = tx
                        .prepare_cached(
                            "UPDATE messages
                             SET cli_msg_id = CASE WHEN cli_msg_id = '' AND ?3 != '' THEN ?3 ELSE cli_msg_id END,
                                 group_layout_id = CASE WHEN group_layout_id = '' AND ?4 != '' THEN ?4 ELSE group_layout_id END
                             WHERE thread_id = ?1 AND msg_id = ?2
                               AND ((cli_msg_id = '' AND ?3 != '') OR (group_layout_id = '' AND ?4 != ''))",
                        )?
                        .execute(params![tid, mid, cli_msg_id, group_layout_id]);
                }
                if !thumb_plain.is_empty() {
                    let has_thumb: bool = tx
                        .prepare_cached(
                            "SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id = ?2 AND thumb_url IS NOT NULL AND thumb_url != '' LIMIT 1",
                        )?
                        .query_row(params![tid, mid], |_| Ok(true))
                        .optional()?
                        .unwrap_or(false);
                    if !has_thumb {
                        let aad = msg_aad(tid, mid);
                        if let Ok(Some(enc_thumb)) =
                            self.cipher.encrypt_opt(&aad, Some(thumb_plain))
                        {
                            let _ = tx
                                .prepare_cached(
                                    "UPDATE messages
                                     SET thumb_url = ?3
                                     WHERE thread_id = ?1 AND msg_id = ?2
                                       AND (thumb_url IS NULL OR thumb_url = '')",
                                )?
                                .execute(params![tid, mid, enc_thumb]);
                        }
                    }
                }
                stats.skipped_messages += 1;
                continue;
            }
            let exists_by_cli = if !cli_msg_id.is_empty() {
                tx.prepare_cached(
                    "SELECT 1 FROM messages WHERE thread_id = ?1 AND cli_msg_id = ?2 LIMIT 1",
                )?
                .query_row(params![tid, cli_msg_id], |_| Ok(true))
                .optional()?
                .unwrap_or(false)
            } else {
                false
            };
            if exists_by_cli {
                stats.skipped_messages += 1;
                continue;
            }

            let ts = normalize_ts_ms(m.ts);
            let aad = msg_aad(tid, mid);
            let quote_json = m.quote.as_ref().and_then(|q| serde_json::to_string(q).ok());
            let reactions_json =
                serde_json::to_string(&m.reactions).unwrap_or_else(|_| "[]".to_string());
            let clean_styles = m
                .text_styles
                .as_deref()
                .map(|s| sanitize_text_styles(s, m.text.encode_utf16().count()))
                .filter(|v| !v.is_empty());
            let styles_json = clean_styles
                .as_ref()
                .and_then(|v| serde_json::to_string(v).ok());
            let group_layout_id = m
                .group_layout_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != "0")
                .unwrap_or("");
            let thumb_plain = m
                .thumb_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("");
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
            let enc_att_name = self.cipher.encrypt_opt(&aad, m.attachment_name.as_deref())?;
            let enc_mentions = if m.mentions.is_empty() {
                String::new()
            } else {
                let mj = serde_json::to_string(&m.mentions).unwrap_or_else(|_| "[]".to_string());
                self.cipher.encrypt_str(&aad, &mj)?
            };
            let enc_thumb = if thumb_plain.is_empty() {
                String::new()
            } else {
                self.cipher.encrypt_str(&aad, thumb_plain)?
            };
            let enc_styles = self.cipher.encrypt_opt(&aad, styles_json.as_deref())?;
            let enc_reaction_actors = if m.reaction_actors.is_empty() {
                String::new()
            } else {
                let actors_map = summaries_to_reaction_actors_map(&m.reaction_actors);
                if actors_map.is_empty() {
                    String::new()
                } else {
                    let aj = serde_json::to_string(&actors_map).unwrap_or_default();
                    if aj.is_empty() || aj == "{}" {
                        String::new()
                    } else {
                        self.cipher.encrypt_str(&aad, &aj)?
                    }
                }
            };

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
                     0, ?16, ?17, ?18, ?19, ?20, ?21, ?24, ?22, ?23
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
                enc_styles,
                m.ttl_ms.max(0),
                enc_reaction_actors,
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
            stats.inserted_messages += 1;

            if ts > 0 && !m.text.trim().is_empty() {
                newest_by_thread
                    .entry(tid.to_string())
                    .and_modify(|cur| {
                        if ts > cur.0 {
                            *cur = (ts, m.text.clone(), m.is_outgoing, m.sender_name.clone());
                        }
                    })
                    .or_insert_with(|| (ts, m.text.clone(), m.is_outgoing, m.sender_name.clone()));
            }
        }

        for (tid, (msg_ts, msg_text, is_out, sender_name)) in newest_by_thread {
            let row: Option<(i64, String, String)> = tx
                .prepare_cached("SELECT last_ts, kind, last_preview FROM threads WHERE id = ?1 LIMIT 1")?
                .query_row(params![&tid], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?;
            if let Some((cur_last_ts, kind_str, enc_preview)) = row {
                let aad = thread_aad(&tid);
                let cur_preview = self
                    .cipher
                    .decrypt_str(&aad, &enc_preview)
                    .unwrap_or_default();
                if msg_ts > cur_last_ts
                    || (msg_ts == cur_last_ts && cur_preview.trim().is_empty())
                {
                    let preview = format_thread_preview(
                        &msg_text,
                        is_out,
                        &sender_name,
                        kind_str == "group",
                    );
                    if !preview.is_empty() {
                        let next_enc_preview = self.cipher.encrypt_str(&aad, &preview)?;
                        tx.prepare_cached(
                            "UPDATE threads
                             SET last_preview = ?2, last_ts = MAX(last_ts, ?3)
                             WHERE id = ?1",
                        )?
                        .execute(params![&tid, next_enc_preview, msg_ts])?;
                    }
                }
            }
        }

        tx.commit()?;
        Ok(stats)
    }

    #[allow(clippy::type_complexity)]
    fn decode_media_relink_row(
        cipher: &DbCipher,
        row: (
            String,
            String,
            Option<String>,
            String,
            String,
            Option<String>,
            Option<String>,
            Option<String>,
            i64,
        ),
    ) -> Option<crate::sync2_media::MediaRelinkCandidate> {
        let (tid, mid, cli_raw, enc_sender, msg_type, enc_url, enc_name, enc_thumb, ts) = row;
        let aad = msg_aad(&tid, &mid);
        let url = match enc_url.as_deref() {
            Some(raw) if !raw.is_empty() => cipher.decrypt_str(&aad, raw).unwrap_or_default(),
            _ => String::new(),
        };
        let clean_url = url.trim();
        if clean_url.is_empty() {
            return None;
        }
        let name = enc_name
            .as_deref()
            .filter(|s| !s.is_empty())
            .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if name
            .as_deref()
            .is_some_and(|n| n.starts_with("teza-") || n.starts_with("sticker:"))
        {
            return None;
        }
        let sender_id = if enc_sender.is_empty() {
            String::new()
        } else {
            cipher
                .decrypt_or_legacy(&aad, &enc_sender)
                .unwrap_or_default()
                .trim()
                .to_string()
        };
        let thumb = enc_thumb
            .as_deref()
            .filter(|s| !s.is_empty())
            .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let cli_msg_id = cli_raw
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && s != "0");
        Some(crate::sync2_media::MediaRelinkCandidate {
            thread_id: tid,
            msg_id: mid,
            cli_msg_id,
            sender_id,
            msg_type,
            attachment_url: clean_url.to_string(),
            attachment_name: name,
            thumb_url: thumb,
            ts,
        })
    }

    #[allow(clippy::type_complexity)]
    fn extract_media_relink_row(
        r: &rusqlite::Row<'_>,
    ) -> rusqlite::Result<(
        String,
        String,
        Option<String>,
        String,
        String,
        Option<String>,
        Option<String>,
        Option<String>,
        i64,
    )> {
        Ok((
            r.get::<_, String>(0)?,
            r.get::<_, String>(1)?,
            r.get::<_, Option<String>>(2)?,
            r.get::<_, String>(3).unwrap_or_default(),
            r.get::<_, String>(4)?,
            r.get::<_, Option<String>>(5)?,
            r.get::<_, Option<String>>(6)?,
            r.get::<_, Option<String>>(7)?,
            r.get::<_, i64>(8).unwrap_or(0),
        ))
    }

    pub(super) fn for_each_media_message_for_relink_with_conn<F>(
        conn: &Connection,
        cipher: &DbCipher,
        min_ts_ms: Option<i64>,
        thread_filter: Option<&str>,
        mut on_candidate: F,
    ) -> Result<()>
    where
        F: FnMut(crate::sync2_media::MediaRelinkCandidate),
    {
        let media_mask = MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_VOICE | MSG_INDEX_FILE;
        let now_ms = super::current_store_now_ms();
        let clean_thread = thread_filter.map(str::trim).filter(|s| !s.is_empty());

        match (clean_thread, min_ts_ms) {
            (Some(tid), Some(min_ts)) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT thread_id, msg_id, cli_msg_id, sender_id, msg_type, attachment_url, attachment_name, thumb_url, ts
                     FROM messages
                     WHERE thread_id = ?3
                       AND ts >= ?4
                       AND is_recalled = 0
                       AND (index_mask & 31) != 0
                       AND attachment_url IS NOT NULL
                       AND attachment_url != ''
                       AND (index_mask & ?1) != 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                     ORDER BY ts DESC, msg_id DESC",
                )?;
                let rows = stmt.query_map(
                    params![media_mask, now_ms, tid, min_ts],
                    Self::extract_media_relink_row,
                )?;
                for row_res in rows {
                    if let Some(cand) = Self::decode_media_relink_row(cipher, row_res?) {
                        on_candidate(cand);
                    }
                }
            }
            (Some(tid), None) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT thread_id, msg_id, cli_msg_id, sender_id, msg_type, attachment_url, attachment_name, thumb_url, ts
                     FROM messages
                     WHERE thread_id = ?3
                       AND is_recalled = 0
                       AND (index_mask & 31) != 0
                       AND attachment_url IS NOT NULL
                       AND attachment_url != ''
                       AND (index_mask & ?1) != 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                     ORDER BY ts DESC, msg_id DESC",
                )?;
                let rows = stmt.query_map(
                    params![media_mask, now_ms, tid],
                    Self::extract_media_relink_row,
                )?;
                for row_res in rows {
                    if let Some(cand) = Self::decode_media_relink_row(cipher, row_res?) {
                        on_candidate(cand);
                    }
                }
            }
            (None, Some(min_ts)) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT thread_id, msg_id, cli_msg_id, sender_id, msg_type, attachment_url, attachment_name, thumb_url, ts
                     FROM messages
                     WHERE is_recalled = 0
                       AND (index_mask & 31) != 0
                       AND ts >= ?3
                       AND attachment_url IS NOT NULL
                       AND attachment_url != ''
                       AND (index_mask & ?1) != 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                     ORDER BY ts DESC, msg_id DESC",
                )?;
                let rows = stmt.query_map(
                    params![media_mask, now_ms, min_ts],
                    Self::extract_media_relink_row,
                )?;
                for row_res in rows {
                    if let Some(cand) = Self::decode_media_relink_row(cipher, row_res?) {
                        on_candidate(cand);
                    }
                }
            }
            (None, None) => {
                let mut stmt = conn.prepare_cached(
                    "SELECT thread_id, msg_id, cli_msg_id, sender_id, msg_type, attachment_url, attachment_name, thumb_url, ts
                     FROM messages
                     WHERE is_recalled = 0
                       AND (index_mask & 31) != 0
                       AND attachment_url IS NOT NULL
                       AND attachment_url != ''
                       AND (index_mask & ?1) != 0
                       AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
                     ORDER BY ts DESC, msg_id DESC",
                )?;
                let rows = stmt.query_map(
                    params![media_mask, now_ms],
                    Self::extract_media_relink_row,
                )?;
                for row_res in rows {
                    if let Some(cand) = Self::decode_media_relink_row(cipher, row_res?) {
                        on_candidate(cand);
                    }
                }
            }
        }
        Ok(())
    }

    pub fn for_each_media_message_for_relink<F>(
        &self,
        min_ts_ms: Option<i64>,
        thread_filter: Option<&str>,
        on_candidate: F,
    ) -> Result<()>
    where
        F: FnMut(crate::sync2_media::MediaRelinkCandidate),
    {
        Self::for_each_media_message_for_relink_with_conn(
            &self.conn,
            &self.cipher,
            min_ts_ms,
            thread_filter,
            on_candidate,
        )
    }

    pub(super) fn list_media_messages_for_relink_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        limit: usize,
    ) -> Result<Vec<crate::sync2_media::MediaRelinkCandidate>> {
        let media_mask = MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_VOICE | MSG_INDEX_FILE;
        let cap = limit.clamp(1, 250_000) as i64;
        let now_ms = super::current_store_now_ms();
        let mut stmt = conn.prepare_cached(
            "SELECT thread_id, msg_id, cli_msg_id, sender_id, msg_type, attachment_url, attachment_name, thumb_url, ts
             FROM messages
             WHERE is_recalled = 0
               AND (index_mask & 31) != 0
               AND attachment_url IS NOT NULL
               AND attachment_url != ''
               AND (index_mask & ?1) != 0
               AND (ttl_ms <= 0 OR ts <= 0 OR (ts + ttl_ms) > ?2)
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?3",
        )?;
        let rows = stmt.query_map(
            params![media_mask, now_ms, cap],
            Self::extract_media_relink_row,
        )?;
        let mut out = Vec::new();
        for row_res in rows {
            if let Some(cand) = Self::decode_media_relink_row(cipher, row_res?) {
                out.push(cand);
            }
        }
        Ok(out)
    }

    pub fn list_media_messages_for_relink(
        &self,
        limit: usize,
    ) -> Result<Vec<crate::sync2_media::MediaRelinkCandidate>> {
        Self::list_media_messages_for_relink_with_conn(&self.conn, &self.cipher, limit)
    }

    pub(super) fn list_recent_uncached_photo_candidates_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        let cap = limit.clamp(1, 10_000) as i64;
        let now_ms = super::current_store_now_ms();
        let mut stmt = conn.prepare_cached(
            "SELECT m.thread_id, m.msg_id, m.msg_type, m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.ts
             FROM messages m
             LEFT JOIN message_media mm
               ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
             LEFT JOIN media_objects o
               ON o.sha256 = mm.sha256
             WHERE m.is_recalled = 0
               AND (m.index_mask & 31) != 0
               AND m.ts >= ?1
               AND m.attachment_url IS NOT NULL
               AND m.attachment_url != ''
               AND (m.index_mask & ?2) != 0
               AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)
               AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
               AND COALESCE(mm.cdn_status, 0) != ?4
             ORDER BY m.ts DESC, m.msg_id DESC
             LIMIT ?5",
        )?;
        let rows = stmt.query_map(
            params![min_ts_ms, MSG_INDEX_PHOTO, now_ms, MEDIA_CDN_STATUS_EXPIRED, cap],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2).unwrap_or_default(),
                    r.get::<_, i64>(3).unwrap_or(0),
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, Option<String>>(6)?,
                    r.get::<_, i64>(7).unwrap_or(0),
                ))
            },
        )?;
        let mut out = Vec::new();
        for row_res in rows {
            let (tid, mid, msg_type, index_mask, enc_url, enc_name, enc_thumb, ts) = row_res?;
            let aad = msg_aad(&tid, &mid);
            let url = match enc_url.as_deref() {
                Some(raw) if !raw.is_empty() => cipher.decrypt_str(&aad, raw).unwrap_or_default(),
                _ => String::new(),
            };
            let clean_url = url.trim();
            if clean_url.is_empty() {
                continue;
            }
            let name = enc_name
                .as_deref()
                .filter(|s| !s.is_empty())
                .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            if name.as_deref().is_some_and(|n| {
                n.starts_with("teza-") || n.starts_with("sticker:")
            }) {
                continue;
            }
            let thumb = enc_thumb
                .as_deref()
                .filter(|s| !s.is_empty())
                .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let is_permanent_cloud = is_permanent_cloud_media_url(clean_url);
            out.push(RecentPhotoCacheCandidate {
                thread_id: tid,
                msg_id: mid,
                msg_type,
                index_mask,
                attachment_url: clean_url.to_string(),
                thumb_url: thumb,
                ts,
                is_permanent_cloud,
            });
        }
        Ok(out)
    }

    pub fn list_recent_uncached_photo_candidates(
        &self,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        Self::list_recent_uncached_photo_candidates_with_conn(
            &self.conn,
            &self.cipher,
            min_ts_ms,
            limit,
        )
    }

    pub(super) fn list_live_uncached_media_candidates_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        let cap_usize = limit.clamp(1, 10_000);
        let cap = cap_usize as i64;
        let now_ms = super::current_store_now_ms();
        let all_media_mask = MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_FILE | MSG_INDEX_VOICE;

        let mut out = Vec::new();
        let mut seen = std::collections::HashSet::<(String, String)>::new();

        struct RawLiveMediaRow {
            tid: String,
            mid: String,
            msg_type: String,
            index_mask: i64,
            enc_url: Option<String>,
            enc_name: Option<String>,
            enc_thumb: Option<String>,
            ts: i64,
        }

        let decode_row =
            |row: RawLiveMediaRow, require_permanent_cloud: bool| -> Option<RecentPhotoCacheCandidate> {
                let RawLiveMediaRow {
                    tid,
                    mid,
                    msg_type,
                    index_mask,
                    enc_url,
                    enc_name,
                    enc_thumb,
                    ts,
                } = row;
                let aad = msg_aad(&tid, &mid);
                let url = match enc_url.as_deref() {
                    Some(raw) if !raw.is_empty() => cipher.decrypt_str(&aad, raw).unwrap_or_default(),
                    _ => String::new(),
                };
                let clean_url = url.trim();
                if clean_url.is_empty()
                    || !(clean_url.starts_with("https://")
                        || clean_url.starts_with("http://")
                        || clean_url.starts_with("//"))
                {
                    return None;
                }
                let is_permanent_cloud = is_permanent_cloud_media_url(clean_url);
                if require_permanent_cloud && !is_permanent_cloud {
                    return None;
                }
                let name = enc_name
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                if name
                    .as_deref()
                    .is_some_and(|n| n.starts_with("teza-") || n.starts_with("sticker:"))
                {
                    return None;
                }
                let thumb = enc_thumb
                    .as_deref()
                    .filter(|s| !s.is_empty())
                    .and_then(|raw| cipher.decrypt_str(&aad, raw).ok())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                Some(RecentPhotoCacheCandidate {
                    thread_id: tid,
                    msg_id: mid,
                    msg_type,
                    index_mask,
                    attachment_url: clean_url.to_string(),
                    thumb_url: thumb,
                    ts,
                    is_permanent_cloud,
                })
            };

        {
            let mut stmt = conn.prepare_cached(
                "SELECT m.thread_id, m.msg_id, m.msg_type, m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.ts
                 FROM messages m
                 LEFT JOIN message_media mm
                   ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
                 LEFT JOIN media_objects o
                   ON o.sha256 = mm.sha256
                 WHERE m.is_recalled = 0
                   AND (m.index_mask & 31) != 0
                   AND (m.index_mask & ?2) != 0
                   AND m.ts >= ?1
                   AND m.attachment_url IS NOT NULL
                   AND m.attachment_url != ''
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)
                   AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                   AND COALESCE(mm.cdn_status, 0) != ?4
                 ORDER BY m.ts DESC, m.msg_id DESC
                 LIMIT ?5",
            )?;
            let rows = stmt.query_map(
                params![min_ts_ms, all_media_mask, now_ms, MEDIA_CDN_STATUS_EXPIRED, cap],
                |r| {
                    Ok(RawLiveMediaRow {
                        tid: r.get::<_, String>(0)?,
                        mid: r.get::<_, String>(1)?,
                        msg_type: r.get::<_, String>(2).unwrap_or_default(),
                        index_mask: r.get::<_, i64>(3).unwrap_or(0),
                        enc_url: r.get::<_, Option<String>>(4)?,
                        enc_name: r.get::<_, Option<String>>(5)?,
                        enc_thumb: r.get::<_, Option<String>>(6)?,
                        ts: r.get::<_, i64>(7).unwrap_or(0),
                    })
                },
            )?;
            for row_res in rows {
                if out.len() >= cap_usize {
                    break;
                }
                if let Some(cand) = decode_row(row_res?, false) {
                    if seen.insert((cand.thread_id.clone(), cand.msg_id.clone())) {
                        out.push(cand);
                    }
                }
            }
        }

        if out.len() < cap_usize {
            let remaining = (cap_usize - out.len()) as i64;
            let mut stmt = conn.prepare_cached(
                "SELECT m.thread_id, m.msg_id, m.msg_type, m.index_mask, m.attachment_url, m.attachment_name, m.thumb_url, m.ts
                 FROM messages m
                 LEFT JOIN message_media mm
                   ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
                 LEFT JOIN media_objects o
                   ON o.sha256 = mm.sha256
                 WHERE m.is_recalled = 0
                   AND (m.index_mask & 31) != 0
                   AND (m.index_mask & ?2) != 0
                   AND m.ts < ?1
                   AND m.attachment_url IS NOT NULL
                   AND m.attachment_url != ''
                   AND (
                       m.attachment_url LIKE '%-zpcloud.zdn.vn/%'
                       OR m.attachment_url LIKE '%-zfcloud.zdn.vn/%'
                       OR m.attachment_url LIKE '%-group-zf.zdn.vn/%'
                       OR m.attachment_url LIKE '%-zpg.zdn.vn/%'
                       OR m.attachment_url LIKE '%zgif-v%.zdn.vn/%'
                       OR m.attachment_url LIKE '%zalo-gif.zadn.vn/%'
                   )
                   AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?3)
                   AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                   AND COALESCE(mm.cdn_status, 0) != ?4
                 ORDER BY m.ts DESC, m.msg_id DESC
                 LIMIT ?5",
            )?;
            let rows = stmt.query_map(
                params![min_ts_ms, all_media_mask, now_ms, MEDIA_CDN_STATUS_EXPIRED, remaining],
                |r| {
                    Ok(RawLiveMediaRow {
                        tid: r.get::<_, String>(0)?,
                        mid: r.get::<_, String>(1)?,
                        msg_type: r.get::<_, String>(2).unwrap_or_default(),
                        index_mask: r.get::<_, i64>(3).unwrap_or(0),
                        enc_url: r.get::<_, Option<String>>(4)?,
                        enc_name: r.get::<_, Option<String>>(5)?,
                        enc_thumb: r.get::<_, Option<String>>(6)?,
                        ts: r.get::<_, i64>(7).unwrap_or(0),
                    })
                },
            )?;
            for row_res in rows {
                if out.len() >= cap_usize {
                    break;
                }
                if let Some(cand) = decode_row(row_res?, true) {
                    if seen.insert((cand.thread_id.clone(), cand.msg_id.clone())) {
                        out.push(cand);
                    }
                }
            }
        }

        Ok(out)
    }

    pub fn list_live_uncached_media_candidates(
        &self,
        min_ts_ms: i64,
        limit: usize,
    ) -> Result<Vec<RecentPhotoCacheCandidate>> {
        Self::list_live_uncached_media_candidates_with_conn(
            &self.conn,
            &self.cipher,
            min_ts_ms,
            limit,
        )
    }

    pub(super) fn compute_photo_sync_coverage_with_conn(
        conn: &Connection,
        recent_cutoff_ts_ms: i64,
    ) -> Result<PhotoSyncCoverageSummary> {
        let now_ms = super::current_store_now_ms();
        let all_media_mask = MSG_INDEX_PHOTO | MSG_INDEX_VIDEO | MSG_INDEX_FILE | MSG_INDEX_VOICE;
        let row = conn.query_row(
            "SELECT
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?1) != 0 THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?1) != 0 AND o.local_state = 1 AND o.local_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (m.index_mask & ?1) != 0
                      AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts >= ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?1) != 0 AND o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END), 0),
                 COUNT(*),
                 COALESCE(SUM(CASE WHEN o.local_state = 1 AND o.local_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?6) != 0 AND o.local_state = 1 AND o.local_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?7) != 0 AND o.local_state = 1 AND o.local_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN (m.index_mask & ?8) != 0 AND o.local_state = 1 AND o.local_rel_path IS NOT NULL THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts >= ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (m.index_mask & ?6) != 0
                      AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts >= ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (m.index_mask & ?7) != 0
                      AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts >= ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (m.index_mask & ?8) != 0
                      AND (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts >= ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE
                     WHEN (o.local_state IS NULL OR o.local_state != 1 OR o.local_rel_path IS NULL)
                      AND m.ts < ?2
                      AND COALESCE(mm.cdn_status, 0) != ?3
                      AND (
                          m.attachment_url LIKE '%-zpcloud.zdn.vn/%'
                          OR m.attachment_url LIKE '%-zfcloud.zdn.vn/%'
                          OR m.attachment_url LIKE '%-group-zf.zdn.vn/%'
                          OR m.attachment_url LIKE '%-zpg.zdn.vn/%'
                          OR m.attachment_url LIKE '%zgif-v%.zdn.vn/%'
                          OR m.attachment_url LIKE '%zalo-gif.zadn.vn/%'
                      )
                     THEN 1 ELSE 0 END), 0),
                 COALESCE(SUM(CASE WHEN o.cloud_file_id IS NOT NULL AND o.cloud_file_id != '' THEN 1 ELSE 0 END), 0)
             FROM messages m
             LEFT JOIN message_media mm
               ON mm.thread_id = m.thread_id AND mm.msg_id = m.msg_id AND mm.variant = 'primary'
             LEFT JOIN media_objects o
               ON o.sha256 = mm.sha256
             WHERE m.is_recalled = 0
               AND (m.index_mask & 31) != 0
               AND (m.index_mask & ?5) != 0
               AND m.attachment_url IS NOT NULL
               AND m.attachment_url != ''
               AND (m.attachment_name IS NULL OR (m.attachment_name NOT LIKE 'teza-%' AND m.attachment_name NOT LIKE 'sticker:%'))
               AND (m.ttl_ms <= 0 OR m.ts <= 0 OR (m.ts + m.ttl_ms) > ?4)",
            params![
                MSG_INDEX_PHOTO,
                recent_cutoff_ts_ms,
                MEDIA_CDN_STATUS_EXPIRED,
                now_ms,
                all_media_mask,
                MSG_INDEX_FILE,
                MSG_INDEX_VIDEO,
                MSG_INDEX_VOICE,
            ],
            |r| {
                let g = |idx: usize| -> u64 { r.get::<_, i64>(idx).unwrap_or(0).max(0) as u64 };
                let total_photos = g(0);
                let cached_local_photos = g(1);
                let recent_uncached_photos = g(2);
                let older_uncached_photos = total_photos
                    .saturating_sub(cached_local_photos)
                    .saturating_sub(recent_uncached_photos);
                let cloud_backed_photos = g(3);
                let total_media = g(4);
                let cached_local_media = g(5);
                let cached_local_files = g(6);
                let cached_local_videos = g(7);
                let cached_local_voices = g(8);
                let recent_uncached_media = g(9);
                let recent_uncached_files = g(10);
                let recent_uncached_videos = g(11);
                let recent_uncached_voices = g(12);
                let cloud_alive_uncached_media = g(13);
                let older_expired_uncached_media = total_media
                    .saturating_sub(cached_local_media)
                    .saturating_sub(recent_uncached_media)
                    .saturating_sub(cloud_alive_uncached_media);
                let cloud_backed_media = g(14);
                Ok(PhotoSyncCoverageSummary {
                    total_photos,
                    cached_local_photos,
                    recent_uncached_photos,
                    older_uncached_photos,
                    cloud_backed_photos,
                    total_media,
                    cached_local_media,
                    cached_local_files,
                    cached_local_videos,
                    cached_local_voices,
                    recent_uncached_media,
                    recent_uncached_files,
                    recent_uncached_videos,
                    recent_uncached_voices,
                    cloud_alive_uncached_media,
                    older_expired_uncached_media,
                    cloud_backed_media,
                })
            },
        )?;
        Ok(row)
    }

    pub fn compute_photo_sync_coverage(
        &self,
        recent_cutoff_ts_ms: i64,
    ) -> Result<PhotoSyncCoverageSummary> {
        Self::compute_photo_sync_coverage_with_conn(&self.conn, recent_cutoff_ts_ms)
    }
}

pub fn is_permanent_cloud_media_url(url: &str) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return false;
    }
    let unescaped: std::borrow::Cow<'_, str> = if trimmed.contains(r"\/") {
        std::borrow::Cow::Owned(trimmed.replace(r"\/", "/"))
    } else {
        std::borrow::Cow::Borrowed(trimmed)
    };
    let normalized: std::borrow::Cow<'_, str> = if unescaped.starts_with("//") {
        std::borrow::Cow::Owned(format!("https:{unescaped}"))
    } else {
        unescaped
    };
    let Ok(parsed) = reqwest::Url::parse(&normalized) else {
        return false;
    };
    if !matches!(parsed.scheme(), "https" | "http") {
        return false;
    }
    let Some(raw_host) = parsed.host_str() else {
        return false;
    };
    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    if host == "zalo-gif.zadn.vn" {
        return true;
    }
    if let Some(stem) = host.strip_suffix(".zdn.vn") {
        if !stem.is_empty()
            && !stem.contains('.')
            && (stem.strip_suffix("-zpcloud").is_some_and(|p| !p.is_empty())
                || stem.strip_suffix("-zfcloud").is_some_and(|p| !p.is_empty())
                || stem
                    .strip_suffix("-group-zf")
                    .is_some_and(|p| !p.is_empty())
                || stem.strip_suffix("-zpg").is_some_and(|p| !p.is_empty())
                || stem.strip_prefix("zgif-v").is_some_and(|p| !p.is_empty()))
        {
            return true;
        }
    }
    false
}

#[derive(Debug, Clone)]
pub struct RecentPhotoCacheCandidate {
    pub thread_id: String,
    pub msg_id: String,
    pub msg_type: String,
    pub index_mask: i64,
    pub attachment_url: String,
    pub thumb_url: Option<String>,
    pub ts: i64,
    pub is_permanent_cloud: bool,
}

#[derive(Debug, Clone, Default, serde::Serialize)]
pub struct PhotoSyncCoverageSummary {
    pub total_photos: u64,
    pub cached_local_photos: u64,
    pub recent_uncached_photos: u64,
    pub older_uncached_photos: u64,
    pub cloud_backed_photos: u64,
    #[serde(default)]
    pub total_media: u64,
    #[serde(default)]
    pub cached_local_media: u64,
    #[serde(default)]
    pub cached_local_files: u64,
    #[serde(default)]
    pub cached_local_videos: u64,
    #[serde(default)]
    pub cached_local_voices: u64,
    #[serde(default)]
    pub recent_uncached_media: u64,
    #[serde(default)]
    pub recent_uncached_files: u64,
    #[serde(default)]
    pub recent_uncached_videos: u64,
    #[serde(default)]
    pub recent_uncached_voices: u64,
    #[serde(default)]
    pub cloud_alive_uncached_media: u64,
    #[serde(default)]
    pub older_expired_uncached_media: u64,
    #[serde(default)]
    pub cloud_backed_media: u64,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::{ThreadDto, ThreadKind};

    fn make_temp_store(prefix: &str) -> (std::path::PathBuf, MessageStore) {
        let dir = std::env::temp_dir().join(format!(
            "teza_msg_store_{prefix}_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db_path = dir.join("history.db");
        let store = MessageStore::open(&db_path).expect("open temp store");
        (dir, store)
    }

    fn make_thread(id: &str, title: &str, last_ts: i64) -> ThreadDto {
        ThreadDto {
            id: id.to_string(),
            title: title.to_string(),
            original_name: String::new(),
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Direct,
            last_preview: "preview".to_string(),
            last_ts,
            unread_count: 0,
            is_pinned: false,
            is_muted: false,
            last_read_in_ts: 0,
            peer_read_ts: 0,
            muted_until_ts: 0,
            is_archived: false,
            is_hidden: false,
            is_low_priority: false,
            ttl_ms: 0,
            birthday_sdob: String::new(),
        }
    }

    fn make_msg(thread_id: &str, msg_id: &str, cli_msg_id: Option<&str>, text: &str, ts: i64) -> MessageDto {
        MessageDto {
            msg_id: msg_id.to_string(),
            cli_msg_id: cli_msg_id.map(str::to_string),
            thread_id: thread_id.to_string(),
            sender_id: "peer-1".to_string(),
            sender_name: "Nguyễn An".to_string(),
            text: text.to_string(),
            msg_type: "chat.text".to_string(),
            ts,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }
    }

    #[test]
    fn contact_card_backfill_updates_phone_and_qr_across_upsert_and_insert_missing() {
        let (dir, mut store) = make_temp_store("card_backfill");
        store.upsert_thread(&make_thread("t-card", "An", 1_796_000_000_000)).unwrap();

        let broken = MessageDto {
            msg_type: "chat.card".into(),
            text: "Danh thiếp: Minh Quân".into(),
            attachment_name: Some(
                r#"teza-card:{"userId":"123456","displayName":"Minh Quân","avatar":"https://s120-ava-talk.zadn.vn/a.jpg","phone":"","qrCodeUrl":""}"#.into(),
            ),
            ..make_msg("t-card", "card-1", Some("cli-card-1"), "Danh thiếp: Minh Quân", 1_796_000_001_000)
        };
        store.upsert_message(&broken).unwrap();

        let fixed = MessageDto {
            msg_type: "chat.card".into(),
            text: "Danh thiếp: Minh Quân (0912345678)".into(),
            attachment_name: Some(
                r#"teza-card:{"userId":"123456","displayName":"Minh Quân","avatar":"","phone":"0912345678","qrCodeUrl":"https://qr-talk.zdn.vn/1/qr.jpg"}"#.into(),
            ),
            ..broken.clone()
        };
        let updated = store.insert_missing_messages_batch(&[fixed]).unwrap();
        assert_eq!(updated.len(), 1);
        assert_eq!(updated[0].text, "Danh thiếp: Minh Quân (0912345678)");

        let saved = store.get_message("t-card", "card-1").unwrap().unwrap();
        assert_eq!(saved.text, "Danh thiếp: Minh Quân (0912345678)");
        let meta: serde_json::Value = serde_json::from_str(
            saved
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta["phone"], "0912345678");
        assert_eq!(meta["qrCodeUrl"], "https://qr-talk.zdn.vn/1/qr.jpg");
        assert_eq!(meta["avatar"], "https://s120-ava-talk.zadn.vn/a.jpg");

        let hits = store.search_messages("0912345678", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].msg_id, "card-1");

        let sparse_echo = MessageDto {
            msg_type: "chat.card".into(),
            text: "Danh thiếp: Minh Quân".into(),
            attachment_name: Some(
                r#"teza-card:{"userId":"123456","displayName":"Minh Quân","avatar":"","phone":"","qrCodeUrl":""}"#.into(),
            ),
            ..broken.clone()
        };
        store.upsert_messages_batch(&[sparse_echo]).unwrap();
        let after_sparse = store.get_message("t-card", "card-1").unwrap().unwrap();
        assert_eq!(after_sparse.text, "Danh thiếp: Minh Quân (0912345678)");
        let meta2: serde_json::Value = serde_json::from_str(
            after_sparse
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta2["phone"], "0912345678");
        assert_eq!(meta2["qrCodeUrl"], "https://qr-talk.zdn.vn/1/qr.jpg");

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn mark_recalled_by_any_id_matches_cli_msg_id_and_returns_canonical_msg_id() {
        let (dir, mut store) = make_temp_store("recall_any_id");
        store.set_keep_recalled_messages(false).unwrap();
        store.upsert_thread(&make_thread("t-rec", "Bình", 1_796_000_010_000)).unwrap();

        let m = make_msg("t-rec", "srv-888001", Some("1796000010001"), "Tin nhắn gốc", 1_796_000_010_000);
        store.upsert_message(&m).unwrap();

        let matched = store
            .mark_recalled_by_any_id("t-rec", "1796000010001", Some("1796000010001"))
            .unwrap();
        assert_eq!(matched.as_deref(), Some("srv-888001"));

        let saved = store.get_message("t-rec", "srv-888001").unwrap().unwrap();
        assert!(saved.is_recalled);
        assert_eq!(saved.text, "[Tin nhắn đã thu hồi]");

        let missing = store
            .mark_recalled_by_any_id("t-rec", "no-such-id", Some("no-such-cli"))
            .unwrap();
        assert!(missing.is_none());

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn delete_message_by_any_id_and_delete_messages_up_to_ts_sync_cleanly() {
        let (dir, mut store) = make_temp_store("delete_sync");
        store.upsert_thread(&make_thread("t-del", "Cường", 1_796_000_040_000)).unwrap();

        let m1 = make_msg("t-del", "srv-1", Some("cli-1"), "Tin 1", 1_796_000_010_000);
        let m2 = make_msg("t-del", "srv-2", Some("cli-2"), "Tin 2", 1_796_000_020_000);
        let m3 = make_msg("t-del", "srv-3", Some("cli-3"), "Tin 3", 1_796_000_030_000);
        let m4 = make_msg("t-del", "srv-4", Some("cli-4"), "Tin 4", 1_796_000_040_000);
        store.upsert_messages_batch(&[m1, m2, m3, m4]).unwrap();

        let dfe = store
            .delete_message_by_any_id("t-del", None, Some("cli-4"), true)
            .unwrap();
        assert_eq!(dfe.as_deref(), Some("srv-4"));
        let saved_m4 = store.get_message("t-del", "srv-4").unwrap().unwrap();
        assert!(saved_m4.is_recalled);
        assert_eq!(saved_m4.text, "[Tin nhắn đã bị xóa]");

        let dme = store
            .delete_message_by_any_id("t-del", None, Some("cli-3"), false)
            .unwrap();
        assert_eq!(dme.as_deref(), Some("srv-3"));
        assert!(store.get_message("t-del", "srv-3").unwrap().is_none());

        let count = store
            .delete_messages_up_to_ts("t-del", 1_796_000_020_000)
            .unwrap();
        assert_eq!(count, 2);
        assert!(store.get_message("t-del", "srv-1").unwrap().is_none());
        assert!(store.get_message("t-del", "srv-2").unwrap().is_none());
        assert!(store.get_message("t-del", "srv-4").unwrap().is_some());
        assert_eq!(store.get_thread_cleared_before_ts("t-del"), 1_796_000_020_000);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn seen_reaction_events_dedup_and_heal_replayed_counts() {
        let dir = std::env::temp_dir().join(format!(
            "zalo-react-heal-{}",
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("history.db");
        let store = MessageStore::open(&db_path).unwrap();

        let keys = vec!["rx:g1:msg100:uid200:heart:9001".to_string()];
        assert!(store.mark_reaction_event_seen(&keys).unwrap());
        assert!(!store.mark_reaction_event_seen(&keys).unwrap());
        drop(store);

        let mut store = MessageStore::open(&db_path).unwrap();
        assert!(
            !store.mark_reaction_event_seen(&keys).unwrap(),
            "replay key must remain deduplicated after restart"
        );

        let msg = make_msg("t-rx", "m-rx-1", Some("c-rx-1"), "Hello", 1_796_000_050_000);
        store.upsert_messages_batch(&[msg]).unwrap();
        for _ in 0..36 {
            store
                .apply_reaction_event_with_count(
                    "t-rx",
                    "m-rx-1",
                    Some("c-rx-1"),
                    Some("u1"),
                    Some("❤️"),
                    false,
                    false,
                    None,
                    true,
                )
                .unwrap();
        }
        for _ in 0..72 {
            store
                .apply_reaction_event_with_count(
                    "t-rx",
                    "m-rx-1",
                    Some("c-rx-1"),
                    Some("__me__"),
                    Some("❤️"),
                    true,
                    false,
                    None,
                    true,
                )
                .unwrap();
        }
        let before = store.get_message("t-rx", "m-rx-1").unwrap().unwrap();
        assert_eq!(before.reactions[0].count, 108);

        store
            .set_meta_string("repaired_replayed_reactions_v2", "")
            .unwrap();
        drop(store);

        let store = MessageStore::open(&db_path).unwrap();
        let after = store.get_message("t-rx", "m-rx-1").unwrap().unwrap();
        assert_eq!(after.reaction_actors.len(), 2);
        assert!(after.reaction_actors.iter().all(|a| a.count == 1));
        assert_eq!(after.reactions.len(), 1);
        assert_eq!(after.reactions[0].count, 2);
        assert!(after.reactions[0].me);

        assert_eq!(store.heal_replayed_reaction_counts_in_db().unwrap(), 0);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn import_sync2_chunk_sets_updated_ts_zero_dedupes_cli_msg_id_and_lists_media_relink() {
        let (dir, mut store) = make_temp_store("sync2_chunk_import");
        store
            .upsert_thread(&make_thread("t-1", "Anh Minh", 1_700_000_050_000))
            .unwrap();
        let existing = make_msg(
            "t-1",
            "live-999",
            Some("cli-dup-1"),
            "Tin nhắn mới đã có sẵn",
            1_700_000_050_000,
        );
        store.upsert_message(&existing).unwrap();

        let stub_threads = vec![
            make_thread("t-1", "t-1", 1_650_000_000_000),
            make_thread("t-2", "Nhóm cũ", 1_650_000_000_000),
        ];
        let mut old_photo = make_msg(
            "t-2",
            "hist-photo-1",
            Some("cli-hist-photo-1"),
            "Ảnh báo cáo cũ 2022",
            1_650_000_001_000,
        );
        old_photo.msg_type = "chat.photo".to_string();
        old_photo.attachment_url = Some("https://f61-zpg-r.zdn.vn/old/z123_photo.jpg".to_string());
        old_photo.attachment_name = Some("z123_photo.jpg".to_string());

        let dup_by_cli = make_msg(
            "t-1",
            "other-id-999",
            Some("cli-dup-1"),
            "Bản trùng cli_msg_id phải bỏ qua",
            1_700_000_050_000,
        );
        let old_text = make_msg(
            "t-1",
            "hist-text-1",
            Some("cli-hist-text-1"),
            "Lịch sử rất cũ năm 2021",
            1_620_000_000_000,
        );

        let stats = store
            .import_sync2_messages_chunk(&stub_threads, &[dup_by_cli, old_text, old_photo])
            .unwrap();
        assert_eq!(stats.inserted_threads, 1);
        assert_eq!(stats.inserted_messages, 2);
        assert_eq!(stats.skipped_messages, 1);

        assert_eq!(store.get_thread_by_id("t-1").unwrap().unwrap().title, "Anh Minh");
        assert_eq!(
            store.get_message("t-1", "live-999").unwrap().unwrap().text,
            "Tin nhắn mới đã có sẵn"
        );
        let upd_ts: i64 = store
            .conn
            .query_row(
                "SELECT updated_ts FROM messages WHERE thread_id = 't-1' AND msg_id = 'hist-text-1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(upd_ts, 0);

        let hits = store.search_messages("2021", 10).unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].msg_id, "hist-text-1");

        let relink = store.list_media_messages_for_relink(100).unwrap();
        assert_eq!(relink.len(), 1);
        assert_eq!(relink[0].thread_id, "t-2");
        assert_eq!(relink[0].msg_id, "hist-photo-1");
        assert_eq!(
            relink[0].attachment_url,
            "https://f61-zpg-r.zdn.vn/old/z123_photo.jpg"
        );

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sync2_import_backfills_missing_cli_msg_id_and_computes_photo_coverage() {
        let (dir, mut store) = make_temp_store("sync2-backfill-coverage");
        let now_ms = chrono::Utc::now().timestamp_millis();
        store.upsert_thread(&make_thread("t-cov", "Nhóm MTL", now_ms)).unwrap();

        let mut live_missing_cli = make_msg(
            "t-cov",
            "8506426836502",
            None,
            "[Hình ảnh]",
            now_ms - 3_600_000,
        );
        live_missing_cli.msg_type = "chat.photo".to_string();
        live_missing_cli.attachment_url =
            Some("https://f61-zpg-r.zdn.vn/pic/recent_photo.jxl".to_string());
        store.upsert_message(&live_missing_cli).unwrap();
        assert_eq!(
            store
                .get_message("t-cov", "8506426836502")
                .unwrap()
                .unwrap()
                .cli_msg_id,
            None
        );

        let mut sync_dup = live_missing_cli.clone();
        sync_dup.cli_msg_id = Some("1795074472080".to_string());
        sync_dup.group_layout_id = Some("gl-42".to_string());
        sync_dup.thumb_url = Some("https://f61-zpg-r.zdn.vn/thumb/recent_photo.jxl".to_string());

        let mut old_photo = make_msg(
            "t-cov",
            "8100000000001",
            Some("1700000000001"),
            "[Hình ảnh]",
            now_ms - 40 * 86_400_000,
        );
        old_photo.msg_type = "chat.photo".to_string();
        old_photo.attachment_url = Some("https://f61-zpg-r.zdn.vn/pic/old_photo.jxl".to_string());

        let stats = store
            .import_sync2_messages_chunk(&[], &[sync_dup, old_photo])
            .unwrap();
        assert_eq!(stats.skipped_messages, 1);
        assert_eq!(stats.inserted_messages, 1);

        let repaired = store.get_message("t-cov", "8506426836502").unwrap().unwrap();
        assert_eq!(repaired.cli_msg_id.as_deref(), Some("1795074472080"));
        assert_eq!(repaired.group_layout_id.as_deref(), Some("gl-42"));
        assert_eq!(
            repaired.thumb_url.as_deref(),
            Some("https://f61-zpg-r.zdn.vn/thumb/recent_photo.jxl")
        );

        let cutoff = now_ms - 14 * 86_400_000;
        let recent_list = store.list_recent_uncached_photo_candidates(cutoff, 50).unwrap();
        assert_eq!(recent_list.len(), 1);
        assert_eq!(recent_list[0].msg_id, "8506426836502");

        let cov = store.compute_photo_sync_coverage(cutoff).unwrap();
        assert_eq!(cov.total_photos, 2);
        assert_eq!(cov.cached_local_photos, 0);
        assert_eq!(cov.recent_uncached_photos, 1);
        assert_eq!(cov.older_uncached_photos, 1);

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn permanent_cloud_url_matcher_distinguishes_cloud_and_ephemeral_hosts() {
        for url in [
            "https://f56-zpcloud.zdn.vn/a/b.jpg",
            "https://f42-zfcloud.zdn.vn/doc.pdf",
            "https://f42-group-zf.zdn.vn/sheet.xlsx",
            "https://f12-zpg.zdn.vn/legacy.jpg",
            "https://zgif-v1.zdn.vn/fun.gif",
            "https://zalo-gif.zadn.vn/fun.gif",
            "//f12-zpcloud.zdn.vn/a.jpg",
            r"https:\/\/f12-zpg.zdn.vn\/a.jpg",
        ] {
            assert!(
                is_permanent_cloud_media_url(url),
                "expected permanent cloud URL to match: {url}"
            );
        }
        for url in [
            "",
            "https://f63-zpg-r.zdn.vn/a/b.jxl",
            "https://photo-stal-14.zdn.vn/a.jpg",
            "https://evil.f12-zpg.zdn.vn/a.jpg",
            "https://f12-zpg.zdn.vn.attacker.com/a.jpg",
            "https://photo-stal-14.zdn.vn/?next=f12-zpcloud.zdn.vn/",
            "https://-zpg.zdn.vn/a.jpg",
            "https://zgif-v.zdn.vn/a.gif",
            "javascript:alert(1)",
        ] {
            assert!(
                !is_permanent_cloud_media_url(url),
                "expected ephemeral or untrusted URL NOT to match: {url}"
            );
        }
    }

    #[test]
    fn live_media_candidates_and_coverage_include_recent_files_videos_and_permanent_cloud() {
        let (dir, mut store) = make_temp_store("live_media_cov");
        let now_ms = chrono::Utc::now().timestamp_millis();
        let cutoff = now_ms - 14 * 86_400_000;

        let make_media = |mid: &str, msg_type: &str, url: &str, name: Option<&str>, ts: i64| {
            let mut m = make_msg("t-live", mid, Some(mid), "[Media]", ts);
            m.msg_type = msg_type.to_string();
            m.attachment_url = Some(url.to_string());
            m.attachment_name = name.map(str::to_string);
            m
        };

        let recent_photo = make_media(
            "m1",
            "chat.photo",
            "https://f63-zpg-r.zdn.vn/pic/recent.jxl",
            None,
            now_ms - 1_000,
        );
        let recent_file = make_media(
            "m2",
            "share.file",
            "https://ot1.dlfl.me/file/spec.pdf",
            Some("spec.pdf"),
            now_ms - 2_000,
        );
        let recent_video = make_media(
            "m3",
            "chat.video.msg",
            "https://v-zdn.zdn.vn/vid/clip.mp4",
            Some("clip.mp4"),
            now_ms - 3_000,
        );
        let recent_voice = make_media(
            "m4",
            "chat.voice",
            "https://voice.zdn.vn/v/audio.m4a",
            None,
            now_ms - 4_000,
        );
        let old_cloud_photo = make_media(
            "m5",
            "chat.photo",
            "https://f56-zpcloud.zdn.vn/pic/old_cloud.jpg",
            None,
            now_ms - 400 * 86_400_000,
        );
        let old_cloud_file = make_media(
            "m6",
            "share.file",
            "https://f42-group-zf.zdn.vn/file/archive.xlsx",
            Some("archive.xlsx"),
            now_ms - 500 * 86_400_000,
        );
        let old_expired_photo = make_media(
            "m7",
            "chat.photo",
            "https://f63-zpg-r.zdn.vn/pic/old_expired.jxl",
            None,
            now_ms - 60 * 86_400_000,
        );
        let old_cached_photo = make_media(
            "m8",
            "chat.photo",
            "https://f63-zpg-r.zdn.vn/pic/old_cached.jpg",
            None,
            now_ms - 90 * 86_400_000,
        );
        let synthetic_xml = make_media(
            "m9",
            "share.file",
            "https://f42-zfcloud.zdn.vn/synthetic.xml",
            Some("teza-xml-table"),
            now_ms - 500,
        );

        let stats = store
            .import_sync2_messages_chunk(
                &[],
                &[
                    recent_photo,
                    recent_file,
                    recent_video,
                    recent_voice,
                    old_cloud_photo,
                    old_cloud_file,
                    old_expired_photo,
                    old_cached_photo,
                    synthetic_xml,
                ],
            )
            .unwrap();
        assert_eq!(stats.inserted_messages, 9);

        let sha_m8 = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        store
            .upsert_media_object(&crate::store::MediaObjectRecord {
                sha256: sha_m8.to_string(),
                kind: "image".to_string(),
                mime: "image/jpeg".to_string(),
                size_bytes: 12345,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: crate::store::MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some("aa/aaaa.bin".to_string()),
                is_encrypted: true,
                pin_count: 0,
                created_ts: now_ms,
                last_accessed_ts: now_ms,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: false,
                cloud_key_ver: 0,
                cloud_synced_ts: None,
            })
            .unwrap();
        store
            .link_message_media(&crate::store::MessageMediaRecord {
                thread_id: "t-live".to_string(),
                msg_id: "m8".to_string(),
                variant: "primary".to_string(),
                url_hash: crate::media_vault::MediaVault::sha256_url(
                    "https://f63-zpg-r.zdn.vn/pic/old_cached.jpg",
                ),
                sha256: Some(sha_m8.to_string()),
                original_name: None,
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_EXPIRED,
                updated_ts: now_ms,
            })
            .unwrap();

        let live = store.list_live_uncached_media_candidates(cutoff, 50).unwrap();
        let live_ids: Vec<&str> = live.iter().map(|c| c.msg_id.as_str()).collect();
        assert_eq!(live_ids, vec!["m1", "m2", "m3", "m4", "m5", "m6"]);
        assert!(!live[0].is_permanent_cloud);
        assert!(live[4].is_permanent_cloud);
        assert!(live[5].is_permanent_cloud);

        let cov = store.compute_photo_sync_coverage(cutoff).unwrap();
        assert_eq!(cov.total_photos, 4);
        assert_eq!(cov.cached_local_photos, 1);
        assert_eq!(cov.recent_uncached_photos, 1);
        assert_eq!(cov.total_media, 8);
        assert_eq!(cov.cached_local_media, 1);
        assert_eq!(cov.recent_uncached_media, 4);
        assert_eq!(cov.recent_uncached_files, 1);
        assert_eq!(cov.recent_uncached_videos, 1);
        assert_eq!(cov.recent_uncached_voices, 1);
        assert_eq!(cov.cloud_alive_uncached_media, 2);
        assert_eq!(cov.older_expired_uncached_media, 1);
        assert_eq!(
            cov.cached_local_media
                + cov.recent_uncached_media
                + cov.cloud_alive_uncached_media
                + cov.older_expired_uncached_media,
            cov.total_media
        );

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn find_quoted_message_resolves_link_and_server_media_store_attachments() {
        let dir = std::env::temp_dir().join(format!(
            "teza_find_link_quote_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("history.db");
        let mut store = MessageStore::open(&db_path).unwrap();
        let tid = "g-link-test";
        let base_ts = 1_790_000_100_000i64;

        let link_in_text = MessageDto {
            msg_id: "m-link-text".to_string(),
            thread_id: tid.to_string(),
            sender_id: "u1".to_string(),
            sender_name: "Phong".to_string(),
            text: "Xem link nay nhe: https://www.github.com/NguoiHaiPhong/Teza/.".to_string(),
            msg_type: "chat.text".to_string(),
            ts: base_ts,
            ..Default::default()
        };
        let link_card = MessageDto {
            msg_id: "m-link-card".to_string(),
            thread_id: tid.to_string(),
            sender_id: "u2".to_string(),
            sender_name: "Nam".to_string(),
            text: "Tai lieu moi".to_string(),
            msg_type: "chat.link".to_string(),
            ts: base_ts + 20_000,
            attachment_url: Some("https://docs.example.org/spec/v2?ref=zalo".to_string()),
            attachment_name: Some("Tai lieu ky thuat V2".to_string()),
            ..Default::default()
        };
        let file_msg = MessageDto {
            msg_id: "m-file-1".to_string(),
            thread_id: tid.to_string(),
            sender_id: "u1".to_string(),
            sender_name: "Phong".to_string(),
            text: "[Tập tin]".to_string(),
            msg_type: "share.file".to_string(),
            ts: base_ts + 40_000,
            attachment_url: Some("https://f10-zpc.zdn.vn/file/abc1234567890abcdef/report.xlsx".to_string()),
            attachment_name: Some("report_q4_2026.xlsx".to_string()),
            ..Default::default()
        };
        for m in [&link_in_text, &link_card, &file_msg] {
            store.upsert_message(m).unwrap();
        }

        // 1. Server Media Store synthetic id (`srv-link-...`) with target_ts + normalized URL
        let hit1 = store
            .find_quoted_message_with_hints(
                tid,
                "srv-link-1790000100500-0",
                None,
                None,
                None,
                Some("http://github.com/NguoiHaiPhong/Teza"),
                Some("http://github.com/NguoiHaiPhong/Teza"),
                Some(base_ts + 500),
            )
            .unwrap()
            .expect("must resolve server link item to original text message");
        assert_eq!(hit1.msg_id, "m-link-text");

        // 2. Quoted link message (msg_id="0", no thumbUrl, only URL in attachment_url/text_hint)
        let hit2 = store
            .find_quoted_message_with_hints(
                tid,
                "0",
                None,
                None,
                Some(base_ts + 90_000),
                Some("https://docs.example.org/spec/v2"),
                Some("Tai lieu ky thuat V2"),
                None,
            )
            .unwrap()
            .expect("must resolve quoted chat.link via attachment_url");
        assert_eq!(hit2.msg_id, "m-link-card");

        // 3. Quoted file message via filename text_hint (previously excluded by index_mask & 3!)
        let hit3 = store
            .find_quoted_message_with_hints(
                tid,
                "0",
                None,
                None,
                Some(base_ts + 90_000),
                None,
                Some("report_q4_2026.xlsx"),
                None,
            )
            .unwrap()
            .expect("must resolve quoted share.file via attachment_name hint");
        assert_eq!(hit3.msg_id, "m-file-1");

        // 4. list_thread_links includes chat.link where URL is only in attachment_url
        let links = store.list_thread_links(tid, 20).unwrap();
        let link_ids: Vec<&str> = links.iter().map(|m| m.msg_id.as_str()).collect();
        assert!(link_ids.contains(&"m-link-text"));
        assert!(link_ids.contains(&"m-link-card"));

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
