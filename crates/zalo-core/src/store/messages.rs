use anyhow::Result;
use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use std::collections::{BTreeMap, HashMap, HashSet};

use super::{
    fts_delete_row_in_tx, fts_upsert_row_in_tx, is_placeholder_thread_title, msg_aad, thread_aad,
    translation_aad, DbCipher, ImageDownloadContext, IncomingSeenMeta, MessageStore,
};
use crate::chat::parser::{canonicalize_reaction_emoji, clean_group_id, normalize_ts_ms};
use crate::chat::{strip_vi_accents, MessageDto, PollDto, QuoteRef, ReactionSummary};
use crate::translate::TranslationResult;

/// `(ts, sender_norm, text_norm, orphaned_media_paths)` emitted when a message row is persisted.
type UpsertMessageRowOutput = (i64, String, String, Vec<String>);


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
    if crate::session::normalize_allowed_media_url(trimmed).is_ok() {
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

/// Compute the SQLite `index_mask` bitmask for a message row.
///
/// Matches the exact filtering rules of `list_thread_media`, `list_thread_links`,
/// `list_pinned_messages`, and poll deduplication so SQLite partial indexes can
/// satisfy those queries in O(log N) without scanning or decrypting non-matching rows.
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
    let text_lower = text.to_ascii_lowercase();
    let att_name_lower = attachment_name
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if text_lower.contains("http://")
        || text_lower.contains("https://")
        || att_name_is_web_url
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
                | "chat.recommended"
                | "chat.ecard"
        )
        || matches!(mt_trimmed, "5" | "35" | "36" | "38" | "43");

    if !excluded_media_type {
        if let Some(raw_url) = attachment_url.map(str::trim).filter(|s| !s.is_empty()) {
            if let Ok(normalized_url) = crate::session::normalize_allowed_media_url(raw_url) {
                let url_lower = normalized_url.as_str().to_lowercase();
                if !url_lower.contains("/reminder_") && !url_lower.contains("/reminder-") {
                    let is_video = mt_lower.contains("video")
                        || mt_trimmed == "4"
                        || mt_trimmed == "44"
                        || [".mp4", ".mov", ".webm"]
                            .iter()
                            .any(|ext| url_lower.contains(ext));
                    let is_photo = !is_video
                        && (mt_lower.contains("photo")
                            || mt_trimmed == "2"
                            || mt_lower.contains("gif")
                            || [".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp"]
                                .iter()
                                .any(|ext| url_lower.contains(ext)));
                    let is_voice = !is_video
                        && !is_photo
                        && (mt_lower.contains("voice")
                            || mt_trimmed == "3"
                            || [".aac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".amr"]
                                .iter()
                                .any(|ext| url_lower.contains(ext)));
                    if is_video {
                        mask |= MSG_INDEX_VIDEO;
                    } else if is_photo {
                        mask |= MSG_INDEX_PHOTO;
                    } else if is_voice {
                        mask |= MSG_INDEX_VOICE;
                    } else {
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

pub(super) fn parse_poll_dto_from_attachment_name(attachment_name: Option<&str>) -> Option<PollDto> {
    attachment_name
        .and_then(|s| s.strip_prefix("teza-poll:"))
        .and_then(|json| serde_json::from_str::<PollDto>(json).ok())
}

/// Monotonically merge `teza-card:{...}` metadata so a sparser WS echo or history sync
/// never erases `userId`, `phone`, `avatar`, `qrCodeUrl`, or `displayName` previously
/// stored when the contact card was sent.
pub(super) fn merge_contact_card_attachment_name(
    existing_att_name: Option<&str>,
    incoming_att_name: Option<&str>,
) -> Option<(String, String)> {
    let parse_card = |s: Option<&str>| -> Option<serde_json::Map<String, serde_json::Value>> {
        s.and_then(|v| v.strip_prefix("teza-card:"))
            .and_then(|j| serde_json::from_str::<serde_json::Value>(j).ok())
            .and_then(|v| v.as_object().cloned())
    };
    let existing = parse_card(existing_att_name)?;
    let incoming = parse_card(incoming_att_name).unwrap_or_default();
    let pick = |key: &str| -> String {
        incoming
            .get(key)
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                existing
                    .get(key)
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("")
            .to_string()
    };
    let user_id = pick("userId");
    let display_name = pick("displayName");
    let avatar = pick("avatar");
    let phone = pick("phone");
    let qr_code_url = pick("qrCodeUrl");
    let merged = serde_json::json!({
        "userId": user_id,
        "displayName": display_name,
        "avatar": avatar,
        "phone": phone,
        "qrCodeUrl": qr_code_url,
    });
    let text = if display_name.is_empty() {
        "[Danh thiếp]".to_string()
    } else {
        format!("Danh thiếp: {display_name}")
    };
    Some((format!("teza-card:{merged}"), text))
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
        }
        let existing_row: Option<ExistingUpsertMsg> = tx
            .prepare_cached(
                "SELECT is_recalled, is_pinned, msg_type, text, attachment_url, attachment_name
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
                })
            })
            .optional()?;

        let mut effective_force_updated = force_updated_ts;
        if !effective_force_updated
            && m.msg_type.eq_ignore_ascii_case("chat.poll")
            && m.attachment_name.is_some()
        {
            if let Some(existing_enc_att) = existing_row
                .as_ref()
                .and_then(|row| row.enc_att_name.as_deref())
            {
                let existing_plain = cipher.decrypt_or_legacy(&aad, existing_enc_att).ok();
                if existing_plain.as_deref() != m.attachment_name.as_deref() {
                    effective_force_updated = true;
                }
            }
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
                cipher
                    .decrypt_or_legacy(&aad, &row.enc_text)
                    .ok()
                    .is_some_and(|plain| {
                        let p = plain.trim();
                        !p.is_empty() && p != "[Tin nhắn đã thu hồi]"
                    })
                    || row.enc_att_name.is_some()
            });
        let strip_recall_attachments = m.is_recalled && !keep_recalled;
        let fts_text_norm = if strip_recall_attachments {
            String::new()
        } else if preserve_existing_recall || preserve_existing_content_on_recall {
            existing_row
                .as_ref()
                .and_then(|row| cipher.decrypt_or_legacy(&aad, &row.enc_text).ok())
                .map(|plain| strip_vi_accents(&plain))
                .unwrap_or(text_norm)
        } else {
            text_norm
        };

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

        let existing_att_name_plain = existing_row.as_ref().and_then(|cur| {
            cur.enc_att_name
                .as_deref()
                .and_then(|s| cipher.decrypt_or_legacy(&aad, s).ok())
        });
        let merged_card_override =
            if !strip_recall_attachments && !preserve_existing_recall && !preserve_existing_content_on_recall {
                merge_contact_card_attachment_name(
                    existing_att_name_plain.as_deref(),
                    m.attachment_name.as_deref(),
                )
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
            "[Tin nhắn đã thu hồi]"
        } else if let Some((_, ref card_text)) = merged_card_override {
            card_text.as_str()
        } else {
            m.text.as_str()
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
            let keep_cur = preserve_existing_recall || preserve_existing_content_on_recall;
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
            } else if matches!(
                excluded_mt_lower.as_str(),
                "chat.link"
                    | "link"
                    | "chat.location"
                    | "chat.location.new"
                    | "chat.recommended"
                    | "chat.ecard"
            ) {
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

        let mut upsert_stmt = tx.prepare_cached(
            r#"
            INSERT INTO messages (msg_id, thread_id, sender_id, sender_name, text, text_norm, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id, updated_ts, index_mask)
            VALUES (?1, ?2, ?3, ?4, ?5, '', ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?19, ?22)
            ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                text = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 THEN messages.text
                    ELSE excluded.text
                END,
                text_norm = '',
                msg_type = CASE
                    WHEN (messages.is_recalled = 1 AND excluded.is_recalled = 0) OR ?20 = 1 THEN messages.msg_type
                    ELSE excluded.msg_type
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
                cli_msg_id = CASE WHEN excluded.cli_msg_id != '' THEN excluded.cli_msg_id ELSE messages.cli_msg_id END,
                attachment_url = CASE
                    WHEN (?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1)) OR LOWER(excluded.msg_type) IN ('chat.reminder', 'chat.poll', 'chat.card') THEN NULL
                    WHEN ?20 = 1 OR (messages.is_recalled = 1 AND excluded.is_recalled = 0) THEN messages.attachment_url
                    WHEN LOWER(excluded.msg_type) IN ('chat.link', 'link', 'chat.location', 'chat.location.new', 'chat.recommended', 'chat.ecard') THEN excluded.attachment_url
                    ELSE COALESCE(excluded.attachment_url, messages.attachment_url)
                END,
                attachment_name = CASE
                    WHEN ?21 = 0 AND (messages.is_recalled = 1 OR excluded.is_recalled = 1) THEN NULL
                    WHEN ?20 = 1 OR (messages.is_recalled = 1 AND excluded.is_recalled = 0) THEN messages.attachment_name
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
                index_mask = ?23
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
        ])?;
        drop(upsert_stmt);
        fts_upsert_row_in_tx(tx, &m.thread_id, &m.msg_id, ts, &sender_norm, &fts_text_norm)?;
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

    /// Upsert a slice of non-poll messages inside a single SQLite transaction (updating persistent
    /// on-disk encrypted FTS5 atomically inside the same transaction), pre-reading `store_meta`
    /// and per-thread clear watermarks once per batch.
    /// Returns orphaned media relative paths produced by recalled messages.
    pub fn upsert_messages_batch(&mut self, messages: &[MessageDto]) -> Result<Vec<String>> {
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
        let mut max_incoming_ts: HashMap<String, i64> = HashMap::new();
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
        Ok(orphaned_paths)
    }

    /// Insert any message from `messages` that is NOT already persisted in `hist.messages`
    /// and NOT suppressed by `thread_clear_watermarks`, `gdrive_deleted_messages`, or
    /// `gdrive_deleted_threads` tombstones.
    ///
    /// Used when persisting `/api/message/lastmsg` snapshots from `threads_sync`: recovers
    /// offline 1-1 direct messages and reminder notifications (which Zalo's `/api/cm/getrecentv2`
    /// does not return for direct chats) without ever downgrading richer messages already stored.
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
            let exists: bool = tx
                .prepare_cached(
                    "SELECT EXISTS(SELECT 1 FROM messages WHERE thread_id = ?1 AND msg_id = ?2)",
                )?
                .query_row(params![tid, mid], |r| r.get(0))?;
            if exists {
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
                    is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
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

    /// Atomically upserts or merges a poll message in `thread_id` keyed by `(thread_id, poll_id)`
    /// so vote/update pushes referencing an existing real server poll NEVER create duplicate rows.
    ///
    /// Returns `(saved_message, was_updated_existing)`:
    /// - `true` when an existing real server poll row was found and updated in place (preserving
    ///   its original `msg_id`, `ts`, `sender_id`, `sender_name`, `is_outgoing`).
    /// - `false` when no real server poll row existed yet (brand-new poll or replacing only
    ///   synthetic optimistic `poll-*`/`local-poll-*` rows).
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
            // Case 1: At least one real server poll row exists; keep earliest real row as canonical.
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
            // Case 2: No existing real server poll row; merge any synthetic row metadata & remove synthetics.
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

    /// Cleans up pre-existing duplicate poll rows in SQLite for the same `(thread_id, poll_id)`,
    /// keeping the earliest real row, merging newer `PollDto` state into it, and removing extra
    /// duplicate rows from `messages`, `message_translations`, `message_media`, and `messages_fts`.
    /// Returns the number of duplicate rows removed.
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

    /// Deduplicates an optimistic local poll message (`poll-{poll_id}`, `local-poll-{poll_id}`,
    /// or a `local-poll-*` row whose `teza-poll:` payload carries `poll_id`) against the real
    /// server message `real_msg`, removing the synthetic row from `messages` + `messages_fts`
    /// and upserting `real_msg` atomically.
    pub fn replace_optimistic_poll_message(
        &self,
        thread_id: &str,
        poll_id: i64,
        real_msg: &MessageDto,
    ) -> Result<()> {
        let _ = self.upsert_or_merge_poll_message(thread_id, poll_id, real_msg)?;
        Ok(())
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
        })
    }

    pub(super) fn decrypt_raw_message_tuple(&self, row: &rusqlite::Row<'_>) -> Result<MessageDto> {
        Self::decrypt_raw_message_tuple_with_cipher(&self.cipher, row)
    }

    fn query_messages_with_conn<P: rusqlite::Params>(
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

    pub(super) fn get_message_with_conn(
        conn: &Connection,
        cipher: &DbCipher,
        thread_id: &str,
        msg_id: &str,
    ) -> Result<Option<MessageDto>> {
        let mut msgs = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
            params![thread_id, msg_id],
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

    /// Read-only check returning `true` iff `thread_id` actually contains two or more rows
    /// sharing the same `poll_id` so UI reads never acquire the writer lock unnecessarily.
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

    /// Resolves thread title, message timestamp, same-second album index, and stored
    /// `attachment_name` for building collision-free contextual image download filenames.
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

    /// Look up a message in `thread_id` by server `msg_id` (`gMsgID`) and/or client `cli_msg_id` (`cMsgID`).
    /// Also normalizes `group_`/`g`-prefixed group thread IDs and falls back to matching `ts == cMsgID`
    /// for pre-migration rows that did not store `cli_msg_id`.
    pub fn get_message_by_ids(
        &self,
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

        for tid in &tid_candidates {
            if !clean_mid.is_empty() && clean_mid != "0" {
                if let Some(m) = self.get_message(tid, clean_mid)? {
                    return Ok(Some(m));
                }
                let mut by_cli = self.query_messages(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                     FROM messages WHERE thread_id = ?1 AND cli_msg_id = ?2 LIMIT 1",
                    params![*tid, clean_mid],
                )?;
                if let Some(m) = by_cli.pop() {
                    return Ok(Some(m));
                }
            }
            if let Some(cid) = clean_cid {
                let mut by_cli = self.query_messages(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                     FROM messages WHERE thread_id = ?1 AND cli_msg_id = ?2 LIMIT 1",
                    params![*tid, cid],
                )?;
                if let Some(m) = by_cli.pop() {
                    return Ok(Some(m));
                }
                if cid != clean_mid {
                    if let Some(m) = self.get_message(tid, cid)? {
                        return Ok(Some(m));
                    }
                }
            }
        }

        // Legacy fallback for rows stored before `cli_msg_id` was persisted:
        // outgoing Teza messages originally stored `client_id` as `ts`.
        let ts_probe = clean_cid
            .or_else(|| (!clean_mid.is_empty() && clean_mid != "0").then_some(clean_mid))
            .and_then(|s| s.parse::<i64>().ok())
            .filter(|&n| n >= 1_000_000_000_000);
        if let Some(ts_val) = ts_probe {
            for tid in &tid_candidates {
                let mut by_ts = self.query_messages(
                    "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                     FROM messages WHERE thread_id = ?1 AND ts = ?2 AND cli_msg_id = '' LIMIT 1",
                    params![*tid, ts_val],
                )?;
                if let Some(m) = by_ts.pop() {
                    return Ok(Some(m));
                }
            }
        }

        Ok(None)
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

    /// Returns whether Teza preserves original message text & attachments locally
    /// when a message is recalled (default: `true`).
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
        let Some(mut msg) = self.get_message(thread_id, msg_id)? else {
            return Ok(None);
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
        }
        let _ = self.upsert_message_inner(&msg, true)?;
        if !keep_recalled {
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
        }
        Ok(Some(msg))
    }

    pub fn delete_message(&mut self, thread_id: &str, msg_id: &str) -> Result<bool> {
        let tx = self.conn.transaction()?;
        let existing_ts: Option<i64> = tx
            .query_row(
                "SELECT ts FROM messages WHERE thread_id = ?1 AND msg_id = ?2 LIMIT 1",
                params![thread_id, msg_id],
                |r| r.get(0),
            )
            .optional()?;
        let _ = Self::cleanup_orphaned_media_for_msg_in_tx(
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
            let deleted_ts = mut_ts.max(existing_ts.unwrap_or(0));
            tx.execute(
                "INSERT INTO gdrive_deleted_messages (thread_id, msg_id, deleted_ts, local_mutation_ts)
                 VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(thread_id, msg_id) DO UPDATE SET
                     deleted_ts = MAX(gdrive_deleted_messages.deleted_ts, excluded.deleted_ts),
                     local_mutation_ts = MAX(gdrive_deleted_messages.local_mutation_ts, excluded.local_mutation_ts)",
                params![thread_id, msg_id, deleted_ts, mut_ts],
            )?;
        }
        tx.commit()?;

        Ok(affected > 0)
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

    fn load_reaction_actors(&self, thread_id: &str, msg_id: &str) -> BTreeMap<String, String> {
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
        let raw_map = serde_json::from_str::<BTreeMap<String, String>>(&plain).unwrap_or_default();
        raw_map
            .into_iter()
            .filter_map(|(k, v)| canonicalize_reaction_emoji(&v).map(|canon| (k, canon)))
            .collect()
    }

    fn save_message_reactions(
        &self,
        thread_id: &str,
        msg_id: &str,
        reactions: &[ReactionSummary],
        actors: &BTreeMap<String, String>,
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
                let prev_me = actors.remove("__me__");
                if prev_me.is_some() {
                    changed = true;
                }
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
            } else {
                let tracked_prev = actor_key.as_deref().and_then(|k| actors.remove(k));
                if tracked_prev.is_some() {
                    changed = true;
                }
                let target_opt = tracked_prev.or(canonical_emoji);
                if let Some(target) = target_opt {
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
                    // Peer unreact without rIcon (Zalo sends rIcon="" & rType=-1) for a reaction
                    // that predated per-actor tracking: decrement the peer's non-self reaction.
                    msg.reactions[pos].count = msg.reactions[pos].count.saturating_sub(1);
                    if msg.reactions[pos].count == 0 {
                        msg.reactions.remove(pos);
                    }
                    changed = true;
                }
            }

            if changed {
                self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
            }
            return Ok(Some(msg));
        }

        let Some(target) = canonical_emoji else {
            if normalized_changed {
                self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
            }
            return Ok(Some(msg));
        };

        if me {
            if msg.reactions.iter().any(|r| r.emoji == target && r.me) {
                if normalized_changed
                    || actors.get("__me__").map(String::as_str) != Some(target.as_str())
                {
                    actors.insert("__me__".to_string(), target);
                    self.save_message_reactions(
                        &msg.thread_id,
                        &msg.msg_id,
                        &msg.reactions,
                        &actors,
                    )?;
                }
                return Ok(Some(msg));
            }
            if let Some(prev_pos) = msg.reactions.iter().position(|r| r.me) {
                msg.reactions[prev_pos].me = false;
                msg.reactions[prev_pos].count = msg.reactions[prev_pos].count.saturating_sub(1);
                if msg.reactions[prev_pos].count == 0 {
                    msg.reactions.remove(prev_pos);
                }
            }
            actors.insert("__me__".to_string(), target.clone());
        } else if let Some(ref ak) = actor_key {
            if actors.get(ak).map(String::as_str) == Some(target.as_str()) {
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
            if let Some(prev_emoji) = actors.get(ak).cloned() {
                if let Some(prev_pos) = msg
                    .reactions
                    .iter()
                    .position(|r| r.emoji == prev_emoji && r.count > u32::from(r.me))
                {
                    msg.reactions[prev_pos].count =
                        msg.reactions[prev_pos].count.saturating_sub(1);
                    if msg.reactions[prev_pos].count == 0 {
                        msg.reactions.remove(prev_pos);
                    }
                }
            }
            actors.insert(ak.clone(), target.clone());
        }

        if let Some(existing) = msg.reactions.iter_mut().find(|r| r.emoji == target) {
            existing.count += 1;
            if me {
                existing.me = true;
            }
        } else {
            msg.reactions.push(ReactionSummary {
                emoji: target,
                count: 1,
                me,
            });
        }
        self.save_message_reactions(&msg.thread_id, &msg.msg_id, &msg.reactions, &actors)?;
        Ok(Some(msg))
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

    /// Returns `(msg_id, cli_msg_id, sender_id, msg_type, ts)` for the latest incoming message
    /// in `thread_id`, so `seenv2` can send the exact server/client IDs and timestamp.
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
        let media_rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 3) != 0
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![thread_id, limit_i64],
        )?;
        let file_rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 12) != 0
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![thread_id, limit_i64],
        )?;
        let normalize_rows = |rows: Vec<MessageDto>| -> Vec<MessageDto> {
            let mut out = Vec::with_capacity(rows.len());
            for mut m in rows {
                let Some(raw_url) = m.attachment_url.as_deref() else {
                    continue;
                };
                let Ok(normalized_url) = crate::session::normalize_allowed_media_url(raw_url) else {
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
        Ok((normalize_rows(media_rows), normalize_rows(file_rows)))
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
        let rows = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 16) != 0
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![thread_id, limit as i64],
        )?;
        Ok(rows
            .into_iter()
            .filter(|m| {
                let text_lower = m.text.to_ascii_lowercase();
                if text_lower.contains("http://") || text_lower.contains("https://") {
                    return true;
                }
                m.attachment_name.as_deref().is_some_and(|name| {
                    let n = name.to_ascii_lowercase();
                    n.contains("http://") || n.contains("https://")
                })
            })
            .collect())
    }

    pub fn list_thread_links(&self, thread_id: &str, limit: usize) -> Result<Vec<MessageDto>> {
        Self::list_thread_links_with_conn(&self.conn, &self.cipher, thread_id, limit)
    }


    pub fn list_recent_stickers(&self, limit: usize) -> Result<Vec<(u64, u64, String)>> {
        let scan_limit = limit.saturating_mul(5).max(150) as i64;
        let rows = self.query_messages(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE is_recalled = 0
               AND attachment_url IS NOT NULL
               AND attachment_url != ''
               AND LOWER(msg_type) IN ('chat.sticker', 'sticker', '5', '35', '36')
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?1",
            params![scan_limit],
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
            if let Some(name) = m.attachment_name.as_deref() {
                if let Some(rest) = name.strip_prefix("sticker_") {
                    let parts: Vec<&str> = rest.split(['_', '.']).collect();
                    if parts.len() >= 2 {
                        cate_id = parts[0].parse().unwrap_or(0);
                        sticker_id = parts[1].parse().unwrap_or(0);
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
                out.push((sticker_id, cate_id, url));
            }
        }
        Ok(out)
    }

    /// Return recent unique GIFs sent or received across conversations `(msg_id, url, title)`.
    pub fn list_recent_gifs(&self, limit: usize) -> Result<Vec<(String, String, String)>> {
        let scan_limit = limit.saturating_mul(10).max(240) as i64;
        // Note: `attachment_url` and `attachment_name` are encrypted at rest in SQLite,
        // so filter `chat.gif`/`chat.photo` candidates in SQL and inspect decrypted URLs/names in Rust.
        let rows = self.query_messages(
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE is_recalled = 0
               AND attachment_url IS NOT NULL
               AND attachment_url != ''
               AND LOWER(msg_type) IN ('chat.gif', 'gif', '49', 'chat.photo', 'photo', '2', '32')
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?1",
            params![scan_limit],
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
        let mut msgs = Self::query_messages_with_conn(
            conn,
            cipher,
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages
             WHERE thread_id = ?1
               AND is_recalled = 0
               AND (index_mask & 32) != 0
             ORDER BY ts DESC, msg_id DESC
             LIMIT ?2",
            params![thread_id, limit as i64],
        )?;
        msgs.reverse();
        Ok(msgs)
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
        let mut msgs = match before_msg_id.filter(|s| !s.trim().is_empty()) {
            Some(cutoff_id) if before_ts.is_some() => Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                 FROM messages
                 WHERE thread_id = ?1 AND (ts, msg_id) < (?2, ?3)
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT ?4",
                params![thread_id, cutoff_ts, cutoff_id, limit as i64],
            )?,
            _ => Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                 FROM messages
                 WHERE thread_id = ?1 AND ts < ?2
                 ORDER BY ts DESC, msg_id DESC
                 LIMIT ?3",
                params![thread_id, cutoff_ts, limit as i64],
            )?,
        };
        msgs.reverse();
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
        let mut msgs = if context_before > 0 {
            let mut before = Self::query_messages_with_conn(
                conn,
                cipher,
                "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
                 FROM messages WHERE thread_id = ?1 AND ts < ?2
                 ORDER BY ts DESC, msg_id DESC LIMIT ?3",
                params![thread_id, target_ts, context_before as i64],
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
            "SELECT msg_id, thread_id, sender_id, sender_name, text, msg_type, ts, is_outgoing, is_recalled, is_pinned, quote_json, reactions_json, attachment_url, attachment_name, cli_msg_id
             FROM messages WHERE thread_id = ?1 AND ts >= ?2
             ORDER BY ts ASC, msg_id ASC LIMIT ?3",
            params![thread_id, target_ts, fetch_after],
        )?;
        let has_newer = after.len() > max_after;
        if has_newer {
            after.truncate(max_after);
        }
        msgs.extend(after);
        Ok((msgs, has_newer))
    }

    /// Load messages starting from a historical timestamp (with `context_before` earlier messages
    /// and up to `max_after` messages from `target_ts` onward), returning `(messages, has_newer)`
    /// where `has_newer` is `true` iff additional messages exist after the returned slice.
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

    /// Load messages starting from a historical timestamp (with `context_before` earlier messages
    /// and up to `max_after` messages from `target_ts` onward) so jumping to a search hit renders it.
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
