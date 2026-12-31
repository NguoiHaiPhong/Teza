use std::collections::HashMap;
use std::io::Read;

use base64::Engine as _;
use flate2::read::{DeflateDecoder, GzDecoder, ZlibDecoder};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::chat::{
    sanitize_text_styles, BoardUpdatedDto, MessageDto, MessageMention, PollDto, PollOptionDto,
    PresenceUpdatedDto, QuickMessageItemDto, QuoteRef, ReactionActorSummary, ReactionSummary,
    TextStyleSpanDto, ThreadDto, ThreadKind, TypingEventDto,
};
use crate::socket::{
    WsEvent, CMD_AUTHEN, CMD_CLEAR_UNREAD_1_1, CMD_CLEAR_UNREAD_GROUP, CMD_CTRL_ACTION,
    CMD_CTRL_PULL_610, CMD_CTRL_PULL_CTRL, CMD_CTRL_PULL_VOIP, CMD_CTRL_PUSH_CTRL,
    CMD_DELIVERED_1_1, CMD_DELIVERED_GROUP, CMD_E2EE_DELIVER_SEEN_1_1,
    CMD_E2EE_DELIVER_SEEN_GROUP, CMD_GET_MSG, CMD_PING, CMD_PULL_ACK_GROUP, CMD_PULL_MSG_1_1,
    CMD_PULL_MSG_513, CMD_PULL_MSG_514, CMD_PULL_MSG_515, CMD_PULL_MSG_517, CMD_PULL_MSG_518,
    CMD_PULL_MSG_E2EE_1_1, CMD_PULL_MSG_E2EE_GROUP, CMD_PULL_MSG_GROUP, CMD_PUSH_MISS_MSG,
    CMD_PUSH_MSG_1_1, CMD_PUSH_MSG_E2EE_1_1, CMD_PUSH_MSG_E2EE_GROUP, CMD_PUSH_MSG_GROUP,
    CMD_SEEN_1_1, CMD_SEEN_GROUP,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoipControlEvent {
    pub act: String,
    pub data: Value,
}

impl VoipControlEvent {
    pub fn call_id(&self) -> i64 {
        let parse_id = |v: &Value| {
            v.as_i64()
                .or_else(|| v.as_u64().and_then(|n| i64::try_from(n).ok()))
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        };
        if let Some(id) = self
            .data
            .get("callId")
            .or_else(|| self.data.get("call_id"))
            .and_then(parse_id)
            .filter(|&n| n != 0)
        {
            return id;
        }
        let mp = self.media_params();
        if let Some(id) = mp
            .get("callId")
            .or_else(|| mp.get("call_id"))
            .and_then(parse_id)
            .filter(|&n| n != 0)
        {
            return id;
        }
        self.data.get("id").and_then(parse_id).unwrap_or(0)
    }

    pub fn status(&self) -> Option<i64> {
        self.data.get("status").and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str().and_then(|s| s.trim().parse().ok()))
        })
    }

    pub fn media_params(&self) -> Value {
        match self.data.get("params") {
            Some(Value::Object(_)) => self.data.get("params").cloned().unwrap_or(Value::Null),
            Some(Value::String(raw)) => {
                let trimmed = raw.trim();
                if trimmed.starts_with('{') || trimmed.starts_with('[') {
                    serde_json::from_str::<Value>(trimmed).unwrap_or(Value::Null)
                } else {
                    Value::Null
                }
            }
            _ => Value::Null,
        }
    }
}

pub const CMD_REACTION_PULL_1_1: u16 = CMD_CTRL_PULL_610;
pub use crate::socket::{CMD_CTRL_PUSH_CLEAR_REACT, CMD_REACTION_PULL_GROUP, CMD_REACTION_PUSH};

pub fn is_reaction_ws_cmd(cmd: u16) -> bool {
    matches!(
        cmd,
        CMD_REACTION_PULL_1_1
            | CMD_REACTION_PULL_GROUP
            | CMD_REACTION_PUSH
            | CMD_CTRL_PUSH_CLEAR_REACT
    )
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PhotoUploadDoneEvent {
    pub photo_id: String,
    pub thumb_url: String,
    pub org_url: String,
    pub hd_url: String,
    pub thumb_size: u64,
    pub file_size: u64,
    pub hd_size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceUploadDoneEvent {
    pub file_id: String,
    pub amr_url: String,
    pub aac_url: String,
}

#[derive(Debug, Clone)]
pub enum WsParsedAction {
    Message {
        msg: Box<MessageDto>,
        is_group: bool,
    },
    Recalled {
        thread_id: String,
        msg_id: String,
        cli_msg_id: Option<String>,
    },
    Deleted {
        thread_id: String,
        msg_id: Option<String>,
        cli_msg_id: Option<String>,
        for_everyone: bool,
        delete_before_ts: Option<i64>,
    },
    Read {
        thread_id: String,
        is_unread: bool,
        last_msg_id: Option<String>,
    },
    PeerSeen {
        thread_id: String,
        seen_ts: i64,
        is_delivered_only: bool,
    },
    Reaction {
        thread_id: String,
        is_group: bool,
        msg_id: String,
        cli_msg_id: Option<String>,
        reaction_msg_id: Option<String>,
        event_cli_msg_id: Option<String>,
        actor_id: Option<String>,
        emoji: Option<String>,
        me: bool,
        removed: bool,
        count: Option<u32>,
    },
    Typing(TypingEventDto),
    Presence(PresenceUpdatedDto),
    Voip(VoipControlEvent),
    SocialEvent {
        kind: String,
        thread_id: Option<String>,
        user_id: Option<String>,
        self_removed: bool,
    },
    ThreadSync {
        kind: String,
        thread_ids: Vec<String>,
        payload: Value,
    },
    PollUpdated {
        thread_id: String,
        poll_id: Option<i64>,
    },
    BoardUpdated(BoardUpdatedDto),
    FileUploadDone {
        file_id: String,
        file_url: String,
    },
    PhotoUploadDone(PhotoUploadDoneEvent),
    VoiceUploadDone(VoiceUploadDoneEvent),
    QuickMessageSync {
        act: String,
        items: Vec<QuickMessageItemDto>,
        deleted_ids: Vec<i64>,
        version: Option<i64>,
    },
    ThreadTtlUpdated {
        thread_id: String,
        is_group: bool,
        ttl_ms: i64,
        ts: i64,
        is_msg_info: bool,
    },
    SelfProfileUpdated {
        act: String,
        status: Option<String>,
    },
    PrivacySettingsUpdated {
        updates: HashMap<String, i32>,
    },
    StickerSync {
        version: i64,
        sticker_cates: Vec<i64>,
    },
    Sync2TransferAfterLogin {
        temp_key: String,
        imei: String,
        ts: i64,
    },
    Sync2Status {
        sync_id: String,
        status: i64,
        from_device: i64,
    },
    Sync2UploadBatch {
        sync_id: String,
        idx: i64,
        is_last: bool,
        err: i64,
        error_code: i64,
        msg_url: String,
        batch_type: i64,
    },
    Sync2Error {
        sync_id: String,
        idx: i64,
        error_code: i64,
    },
}

pub fn pick_str(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        match v.get(*k) {
            Some(Value::String(s)) if !s.trim().is_empty() => return Some(s.trim().to_string()),
            Some(Value::Number(n)) => return Some(n.to_string()),
            _ => {}
        }
    }
    None
}

pub fn clean_group_id(raw: &str) -> &str {
    raw.trim()
        .trim_start_matches("group_")
        .trim_start_matches('g')
        .trim_start_matches('G')
}

pub fn normalize_media_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let unescaped: std::borrow::Cow<'_, str> = if trimmed.contains(r"\/") {
        std::borrow::Cow::Owned(trimmed.replace(r"\/", "/"))
    } else {
        std::borrow::Cow::Borrowed(trimmed)
    };
    let candidate: std::borrow::Cow<'_, str> = if unescaped.starts_with("//") {
        std::borrow::Cow::Owned(format!("https:{unescaped}"))
    } else {
        unescaped
    };
    let Ok(url) = reqwest::Url::parse(&candidate) else {
        return String::new();
    };
    if !url.username().is_empty() || url.password().is_some() {
        return String::new();
    }
    match url.scheme() {
        "https" => {
            if url.port().is_some_and(|p| p != 443) || url.host_str().is_none() {
                String::new()
            } else {
                url.to_string()
            }
        }
        "http" => crate::session::normalize_allowed_gif_url(&candidate)
            .map(|u| u.to_string())
            .unwrap_or_default(),
        _ => String::new(),
    }
}

pub fn normalize_avatar_url(raw: &str) -> String {
    let url = normalize_media_url(raw);
    if url.is_empty() || url.trim_end_matches('/').ends_with("/default") {
        String::new()
    } else {
        url
    }
}

pub fn is_group_flag(v: &Value) -> bool {
    v.get("isGroup")
        .or_else(|| v.get("is_group"))
        .map(|g| {
            g.as_bool() == Some(true)
                || g.as_i64() == Some(1)
                || g.as_str().is_some_and(|s| {
                    let t = s.trim();
                    t == "1" || t.eq_ignore_ascii_case("true")
                })
        })
        .unwrap_or(false)
}

pub fn normalize_ts_ms(ts: i64) -> i64 {
    if (1_000_000_000..10_000_000_000).contains(&ts) {
        ts.saturating_mul(1000)
    } else {
        ts
    }
}

pub fn is_raw_numeric_id(s: &str) -> bool {
    let t = s.trim();
    t.len() >= 6 && t.chars().all(|c| c.is_ascii_digit())
}

pub fn format_thread_preview(
    text: &str,
    is_outgoing: bool,
    sender_name: &str,
    is_group: bool,
) -> String {
    let single_line = text
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if single_line.is_empty() {
        return String::new();
    }
    let normalized_body = if is_zalo_e2ee_ciphertext(&single_line) {
        E2EE_UNSUPPORTED_PLACEHOLDER.to_string()
    } else if let Some(rest) = single_line.strip_prefix("Bạn: ") {
        if is_zalo_e2ee_ciphertext(rest) {
            format!("Bạn: {E2EE_UNSUPPORTED_PLACEHOLDER}")
        } else {
            single_line
        }
    } else {
        single_line
    };
    let clean_name = sender_name.trim();
    if is_group
        && !clean_name.is_empty()
        && normalized_body
            .strip_prefix(clean_name)
            .and_then(|s| s.strip_prefix(' '))
            .is_some_and(|rest| {
                PIN_ACTIVITY_PHRASES
                    .contains(&rest.trim_end_matches(['.', '!']).to_lowercase().as_str())
            })
    {
        return normalized_body;
    }
    if is_outgoing {
        if normalized_body.starts_with("Bạn:") {
            normalized_body
        } else {
            format!("Bạn: {normalized_body}")
        }
    } else if is_group
        && !clean_name.is_empty()
        && clean_name != "Bạn"
        && !is_raw_numeric_id(clean_name)
    {
        format!("{clean_name}: {normalized_body}")
    } else {
        normalized_body
    }
}

fn extract_clean_birthday_sdob(v: &Value) -> String {
    let profile = v.get("profile");
    let raw_sdob = pick_str(v, &["sdob", "dobStr"])
        .or_else(|| profile.and_then(|p| pick_str(p, &["sdob", "dobStr"])))
        .unwrap_or_default();
    let trimmed = raw_sdob.trim();
    let has_mask = trimmed.contains('*') || trimmed.contains('•');
    if !trimmed.is_empty() && !has_mask {
        if crate::chat::threads::is_valid_full_calendar_sdob(trimmed) {
            return trimmed.to_string();
        }
        let parts: Vec<&str> = trimmed.split('/').collect();
        if parts.len() == 2 {
            if let (Ok(d), Ok(m)) = (parts[0].trim().parse::<u32>(), parts[1].trim().parse::<u32>()) {
                if (1..=31).contains(&d) && (1..=12).contains(&m) {
                    return format!("{d:02}/{m:02}");
                }
            }
        }
    }
    let dob_num = v
        .get("dob")
        .or_else(|| profile.and_then(|p| p.get("dob")))
        .and_then(|dv| {
            dv.as_i64()
                .or_else(|| dv.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
        });
    if let Some(secs) = dob_num {
        if let Some(formatted) = crate::chat::threads::format_dob_unix_secs_to_sdob(secs) {
            return formatted;
        }
    }
    String::new()
}

pub fn parse_friend_thread(v: &Value) -> Option<ThreadDto> {
    let id = pick_str(v, &["userId", "uid", "id", "friendId", "globalId"])?;
    let profile = v.get("profile");
    let original_name = pick_str(v, &["displayName", "zaloName", "display_name", "name"])
        .or_else(|| {
            profile.and_then(|p| pick_str(p, &["displayName", "zaloName", "display_name", "name"]))
        })
        .unwrap_or_default();
    let alias = pick_str(v, &["alias"])
        .or_else(|| profile.and_then(|p| pick_str(p, &["alias"])))
        .unwrap_or_default();
    let title = if !alias.is_empty() {
        alias.clone()
    } else if !original_name.is_empty() {
        original_name.clone()
    } else {
        id.clone()
    };
    let avatar = pick_str(v, &["avatar", "avt", "profile_avatar"])
        .map(|u| normalize_avatar_url(&u))
        .unwrap_or_default();
    let birthday_sdob = extract_clean_birthday_sdob(v);

    Some(ThreadDto {
        id,
        title,
        original_name,
        alias,
        avatar,
        kind: ThreadKind::Direct,
        last_preview: String::new(),
        last_ts: 0,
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
        birthday_sdob,
    })
}

fn unwrap_json_object(v: &Value) -> Option<Value> {
    match v {
        Value::Object(_) => Some(v.clone()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') && trimmed.ends_with('}') {
                serde_json::from_str::<Value>(trimmed).ok().filter(Value::is_object)
            } else {
                None
            }
        }
        _ => None,
    }
}

pub fn is_generic_quote_placeholder(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "" | "[tin nhắn đính kèm]"
            | "[tệp đính kèm]"
            | "[tập tin]"
            | "[tệp]"
            | "[hình ảnh / tệp đính kèm]"
            | "[đính kèm]"
            | "[attachment]"
            | "[file]"
            | "[파일]"
            | "[첨부파일]"
    )
}

pub fn is_media_type_placeholder(raw: &str) -> bool {
    if is_generic_quote_placeholder(raw) {
        return true;
    }
    let lower = raw.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "[hình ảnh]"
            | "[ảnh]"
            | "[photo]"
            | "[image]"
            | "[사진]"
            | "[video]"
            | "[đoạn phim]"
            | "[동영상]"
            | "[ảnh gif]"
            | "[gif]"
            | "[nhãn dán]"
            | "[sticker]"
            | "[스티커]"
            | "[hình vẽ]"
            | "[doodle]"
            | "[tin nhắn thoại]"
            | "[voice]"
            | "[voice message]"
            | "[음성 메시지]"
            | "[danh thiếp]"
            | "[vị trí]"
            | "[liên kết]"
            | "[tin nhắn]"
    )
}

pub fn normalize_quote_msg_type(
    cli_msg_type: Option<i32>,
    raw_msg_type: Option<&str>,
) -> Option<String> {
    if let Some(code) = cli_msg_type {
        let mapped = match code {
            1 => Some("chat.text"),
            3 | 31 => Some("chat.voice"),
            2 | 11 | 32 => Some("chat.photo"),
            4 | 13 | 35 | 36 => Some("chat.sticker"),
            5 | 37 => Some("chat.doodle"),
            6 | 38 => Some("chat.card"),
            40 => Some("chat.link"),
            17 | 43 => Some("chat.location"),
            18 | 44 => Some("chat.video.msg"),
            19 | 22 | 46 => Some("share.file"),
            7 | 49 => Some("chat.gif"),
            _ => None,
        };
        if let Some(m) = mapped {
            return Some(m.to_string());
        }
    }
    let mt = raw_msg_type.map(str::trim).filter(|s| !s.is_empty())?;
    let lower = mt.to_ascii_lowercase();
    let mapped = match lower.as_str() {
        "webchat" | "chat.text" | "text" | "1" => "chat.text",
        "chat.voice" | "voice" | "chat.audio" | "audio" | "3" | "31" => "chat.voice",
        "chat.photo" | "photo" | "2" | "11" | "32" => "chat.photo",
        "chat.sticker" | "sticker" | "4" | "13" | "35" | "36" => "chat.sticker",
        "chat.doodle" | "doodle" | "5" | "37" => "chat.doodle",
        "chat.recommended" | "recommended" | "chat.card" | "card" | "chat.contact" | "6" | "38" => {
            "chat.card"
        }
        "chat.link" | "link" | "share.link" | "40" => "chat.link",
        "chat.location" | "chat.location.new" | "location" | "17" | "43" => "chat.location",
        "chat.video.msg" | "chat.video" | "video" | "18" | "44" => "chat.video.msg",
        "share.file" | "chat.file" | "file" | "group.file" | "19" | "22" | "46" => "share.file",
        "chat.gif" | "gif" | "7" | "49" => "chat.gif",
        "chat.poll" => "chat.poll",
        "chat.reminder" => "chat.reminder",
        "chat.call" => "chat.call",
        other if other.ends_with(".link") => "chat.link",
        other => return Some(other.to_string()),
    };
    Some(mapped.to_string())
}

fn looks_like_sticker_cache_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    if let Some(rest) = lower.strip_prefix("sticker_") {
        let mut parts = rest.split(['_', '.']);
        return parts
            .next()
            .is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()))
            && parts
                .next()
                .is_some_and(|p| !p.is_empty() && p.chars().all(|c| c.is_ascii_digit()));
    }
    false
}

fn looks_like_image_url_or_name(s: &str) -> bool {
    let clean = s
        .trim()
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    [".jpg", ".jpeg", ".png", ".gif", ".webp", ".bmp", ".avif", ".jfif"]
        .iter()
        .any(|ext| clean.ends_with(ext))
}

fn looks_like_video_url_or_name(s: &str) -> bool {
    let clean = s
        .trim()
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    [".mp4", ".mov", ".m4v", ".webm", ".mkv", ".avi", ".3gp"]
        .iter()
        .any(|ext| clean.ends_with(ext))
}

pub fn sanitize_quote_attachment_name(
    raw: Option<&str>,
    msg_type: Option<&str>,
) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("teza-")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
        || (trimmed.starts_with('{') && trimmed.ends_with('}'))
        || looks_like_sticker_cache_name(trimmed)
    {
        return None;
    }
    if matches!(
        msg_type,
        Some(
            "chat.sticker"
                | "chat.voice"
                | "chat.poll"
                | "chat.reminder"
                | "chat.card"
                | "chat.location"
                | "chat.call"
        )
    ) {
        return None;
    }
    Some(trimmed.to_string())
}

fn default_quote_media_label(msg_type: &str) -> Option<&'static str> {
    match msg_type {
        "chat.photo" => Some("[Hình ảnh]"),
        "chat.video.msg" => Some("[Video]"),
        "chat.gif" => Some("[Ảnh GIF]"),
        "chat.doodle" => Some("[Hình vẽ]"),
        "chat.voice" => Some("[Tin nhắn thoại]"),
        "chat.sticker" => Some("[Nhãn dán]"),
        "chat.card" => Some("[Danh thiếp]"),
        "chat.location" => Some("[Vị trí]"),
        "chat.link" => Some("[Liên kết]"),
        "share.file" => Some("[Tập tin]"),
        "chat.poll" => Some("[Bình chọn]"),
        "chat.reminder" => Some("[Nhắc hẹn]"),
        _ => None,
    }
}

fn strip_file_snippet_prefix<'a>(text: &'a str, filename: &str) -> Option<&'a str> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.eq_ignore_ascii_case(filename) {
        return None;
    }
    for prefix in ["[Tập tin] ", "[tập tin] ", "[File] ", "[file] ", "[Tệp] ", "[tệp] "] {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            let rest = rest.trim();
            if rest.eq_ignore_ascii_case(filename) {
                return None;
            }
            if let Some(after_sep) = rest
                .strip_prefix(filename)
                .and_then(|s| s.trim_start().strip_prefix('·'))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(after_sep);
            }
        }
    }
    Some(trimmed)
}

fn format_file_quote_snippet(filename: Option<&str>, caption: Option<&str>) -> String {
    match filename {
        Some(name) => {
            let clean_cap = caption.and_then(|c| strip_file_snippet_prefix(c, name));
            match clean_cap {
                Some(cap) => format!("[Tập tin] {name} · {cap}"),
                None => format!("[Tập tin] {name}"),
            }
        }
        None => caption
            .map(str::trim)
            .filter(|c| !c.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| "[Tập tin]".to_string()),
    }
}

pub fn build_quote_ref_from_raw(
    msg_id: String,
    sender_name: String,
    raw_msg: Option<&Value>,
    raw_attach: Option<&Value>,
    cli_msg_type: Option<i32>,
    raw_outer_quote: Option<&Value>,
) -> QuoteRef {
    let attach_obj = raw_attach
        .and_then(unwrap_json_object)
        .or_else(|| raw_msg.and_then(unwrap_json_object));
    let params_obj = attach_obj
        .as_ref()
        .and_then(|att| att.get("params"))
        .and_then(unwrap_json_object);

    let attach_title = attach_obj
        .as_ref()
        .and_then(|att| pick_str(att, &["title", "fileName", "filename", "name"]))
        .or_else(|| {
            params_obj
                .as_ref()
                .and_then(|p| pick_str(p, &["fileName", "filename", "title", "name"]))
        });
    let attach_desc = attach_obj
        .as_ref()
        .and_then(|att| pick_str(att, &["description", "desc", "caption"]));
    let attach_href = attach_obj
        .as_ref()
        .and_then(|att| pick_str(att, &["href", "url", "oriUrl", "hdUrl", "normalUrl"]))
        .or_else(|| {
            params_obj
                .as_ref()
                .and_then(|p| pick_str(p, &["oriUrl", "hdUrl", "href", "url"]))
        });
    let attach_thumb = attach_obj
        .as_ref()
        .and_then(|att| pick_str(att, &["thumb", "thumbUrl", "thumbSrc", "thumbnail", "src"]))
        .or_else(|| {
            params_obj
                .as_ref()
                .and_then(|p| pick_str(p, &["thumb", "thumbUrl", "thumbSrc", "thumbnail"]))
        });

    let raw_caption = raw_msg
        .and_then(extract_content_text)
        .or_else(|| {
            raw_msg
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty() && !(s.starts_with('{') && s.ends_with('}')))
                .map(str::to_string)
        });

    let mut norm_mt = normalize_quote_msg_type(cli_msg_type, None);
    if norm_mt.is_none() || norm_mt.as_deref() == Some("chat.text") {
        let has_file_params = params_obj.as_ref().is_some_and(|p| {
            p.get("checksum").is_some() || p.get("fileSize").is_some() || p.get("fType").is_some()
        });
        let clean_title = sanitize_quote_attachment_name(attach_title.as_deref(), None);
        if has_file_params {
            norm_mt = Some("share.file".to_string());
        } else if let Some(ref href) = attach_href {
            if looks_like_video_url_or_name(href) {
                norm_mt = Some("chat.video.msg".to_string());
            } else if attach_thumb.is_some()
                && clean_title.is_none()
                && (looks_like_image_url_or_name(href) || is_zalo_cdn_or_direct_media_asset(href))
            {
                norm_mt = Some("chat.photo".to_string());
            } else if clean_title.is_some() && is_zalo_cdn_or_direct_media_asset(href) {
                norm_mt = Some("share.file".to_string());
            } else if !is_zalo_cdn_or_direct_media_asset(href)
                && (href.starts_with("http://") || href.starts_with("https://"))
            {
                norm_mt = Some("chat.link".to_string());
            }
        } else if clean_title.is_some() && raw_attach.is_some() {
            norm_mt = Some("share.file".to_string());
        } else if attach_thumb.is_some() {
            norm_mt = Some("chat.photo".to_string());
        }
    }

    let attachment_name = if norm_mt.as_deref() == Some("share.file") {
        sanitize_quote_attachment_name(attach_title.as_deref(), norm_mt.as_deref())
    } else {
        None
    };

    let thumb_url = match norm_mt.as_deref() {
        Some("chat.video.msg") => attach_thumb
            .as_deref()
            .map(normalize_media_url)
            .filter(|u| !u.is_empty()),
        Some("chat.photo" | "chat.gif" | "chat.doodle") => attach_thumb
            .as_deref()
            .map(normalize_media_url)
            .filter(|u| !u.is_empty())
            .or_else(|| {
                attach_href
                    .as_deref()
                    .filter(|h| !looks_like_video_url_or_name(h))
                    .map(normalize_media_url)
                    .filter(|u| !u.is_empty())
            }),
        _ => None,
    };

    let real_caption = raw_caption
        .as_deref()
        .map(str::trim)
        .filter(|s| !is_media_type_placeholder(s))
        .map(str::to_string)
        .or_else(|| {
            attach_desc
                .as_deref()
                .map(str::trim)
                .filter(|s| !is_media_type_placeholder(s))
                .map(str::to_string)
        });

    let snippet = match norm_mt.as_deref() {
        Some("share.file") => {
            format_file_quote_snippet(attachment_name.as_deref(), real_caption.as_deref())
        }
        Some("chat.link") => real_caption
            .or_else(|| {
                attach_title
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| extract_link_href(raw_msg, raw_outer_quote))
            .or_else(|| attach_href.clone())
            .unwrap_or_else(|| "[Liên kết]".to_string()),
        Some(mt) if default_quote_media_label(mt).is_some() => real_caption
            .unwrap_or_else(|| default_quote_media_label(mt).unwrap_or("[Tin nhắn đính kèm]").to_string()),
        _ => raw_caption
            .as_deref()
            .map(str::trim)
            .filter(|s| !is_generic_quote_placeholder(s))
            .map(str::to_string)
            .or_else(|| sanitize_quote_attachment_name(attach_title.as_deref(), None))
            .or_else(|| extract_link_href(raw_msg, raw_outer_quote))
            .unwrap_or_else(|| "[Tin nhắn đính kèm]".to_string()),
    };

    let stored_mt = norm_mt.filter(|t| t != "chat.text");
    QuoteRef {
        msg_id,
        sender_name,
        snippet,
        msg_type: stored_mt,
        attachment_name,
        thumb_url,
        cli_msg_id: None,
    }
}

pub fn build_quote_ref_from_message(quoted: &MessageDto) -> QuoteRef {
    let mut norm_mt = normalize_quote_msg_type(None, Some(&quoted.msg_type));
    let raw_att_name = quoted.attachment_name.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let raw_att_url = quoted.attachment_url.as_deref().map(str::trim).filter(|s| !s.is_empty());

    if norm_mt.is_none() || norm_mt.as_deref() == Some("chat.text") {
        if let Some(name) = sanitize_quote_attachment_name(raw_att_name, None) {
            if raw_att_url.is_some() {
                if looks_like_video_url_or_name(&name)
                    || raw_att_url.is_some_and(looks_like_video_url_or_name)
                {
                    norm_mt = Some("chat.video.msg".to_string());
                } else if looks_like_image_url_or_name(&name)
                    && raw_att_url.is_some_and(looks_like_image_url_or_name)
                {
                    norm_mt = Some("chat.photo".to_string());
                } else {
                    norm_mt = Some("share.file".to_string());
                }
            }
        }
    }

    let attachment_name = if norm_mt.as_deref() == Some("share.file") {
        sanitize_quote_attachment_name(raw_att_name, norm_mt.as_deref())
    } else {
        None
    };

    let thumb_url = match norm_mt.as_deref() {
        Some("chat.video.msg") => quoted
            .thumb_url
            .as_deref()
            .map(normalize_media_url)
            .filter(|u| !u.is_empty()),
        Some("chat.photo" | "chat.gif" | "chat.doodle") => quoted
            .thumb_url
            .as_deref()
            .map(normalize_media_url)
            .filter(|u| !u.is_empty())
            .or_else(|| {
                raw_att_url
                    .filter(|u| !looks_like_video_url_or_name(u))
                    .map(normalize_media_url)
                    .filter(|u| !u.is_empty())
            }),
        _ => None,
    };

    let raw_text = quoted.text.trim();
    let real_caption = (!is_media_type_placeholder(raw_text)).then(|| raw_text.to_string());

    let snippet = match norm_mt.as_deref() {
        Some("share.file") => {
            format_file_quote_snippet(attachment_name.as_deref(), real_caption.as_deref())
        }
        Some("chat.link") => real_caption
            .or_else(|| raw_att_name.map(str::to_string))
            .or_else(|| raw_att_url.map(str::to_string))
            .unwrap_or_else(|| "[Liên kết]".to_string()),
        Some(mt) if default_quote_media_label(mt).is_some() => real_caption
            .unwrap_or_else(|| default_quote_media_label(mt).unwrap_or("[Tin nhắn đính kèm]").to_string()),
        _ => {
            if !is_generic_quote_placeholder(raw_text) {
                raw_text.to_string()
            } else if let Some(name) = sanitize_quote_attachment_name(raw_att_name, None) {
                format_file_quote_snippet(Some(&name), None)
            } else {
                "[Tin nhắn đính kèm]".to_string()
            }
        }
    };

    let stored_mt = norm_mt.filter(|t| t != "chat.text");
    QuoteRef {
        msg_id: quoted.msg_id.clone(),
        sender_name: quoted.sender_name.clone(),
        snippet,
        msg_type: stored_mt,
        attachment_name,
        thumb_url,
        cli_msg_id: quoted
            .cli_msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0" && *s != quoted.msg_id.trim())
            .map(str::to_string),
    }
}

pub fn quote_needs_enrichment(q: &QuoteRef) -> bool {
    if q.msg_id.trim().is_empty() {
        return false;
    }
    if is_generic_quote_placeholder(&q.snippet) {
        return true;
    }
    match q.msg_type.as_deref() {
        None => q.attachment_name.is_none() && q.thumb_url.is_none(),
        Some("share.file") => q.attachment_name.is_none(),
        Some("chat.photo" | "chat.video.msg" | "chat.gif" | "chat.doodle") => {
            q.thumb_url.is_none()
        }
        _ => false,
    }
}

pub fn enrich_quote_from_original(quote: &mut QuoteRef, original: &MessageDto) {
    if original.is_recalled {
        return;
    }
    let derived = build_quote_ref_from_message(original);
    if quote.sender_name.trim().is_empty() && !derived.sender_name.trim().is_empty() {
        quote.sender_name = derived.sender_name;
    }
    if quote.msg_type.is_none() {
        quote.msg_type = derived.msg_type;
    }
    if quote.attachment_name.is_none() {
        quote.attachment_name = derived.attachment_name;
    }
    if quote.thumb_url.is_none() {
        quote.thumb_url = derived.thumb_url;
    }
    if quote.cli_msg_id.is_none() {
        quote.cli_msg_id = derived.cli_msg_id;
    }
    let should_upgrade_snippet = is_generic_quote_placeholder(&quote.snippet)
        || (quote.msg_type.as_deref() == Some("share.file")
            && quote.attachment_name.is_some()
            && is_media_type_placeholder(&quote.snippet));
    if should_upgrade_snippet && !derived.snippet.trim().is_empty() {
        quote.snippet = derived.snippet;
    }
}

fn parse_quote_object(q: &Value) -> QuoteRef {
    let q_raw_msg = q
        .get("msg")
        .or_else(|| q.get("message"))
        .or_else(|| q.get("content"));
    let q_raw_attach = q.get("attach").or_else(|| q.get("qmsgAttach"));
    let q_cli_type = q
        .get("cliMsgType")
        .or_else(|| q.get("qmsgType"))
        .or_else(|| q.get("msgType"))
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_str()?.trim().parse::<i64>().ok())
        })
        .and_then(|n| i32::try_from(n).ok())
        .filter(|&n| n > 0);
    let q_msg_id = pick_valid_msg_id(q, &["globalMsgId", "msgId", "cliMsgId"]).unwrap_or_default();
    let q_cli_msg_id = pick_valid_msg_id(
        q,
        &["cliMsgId", "clientMsgId", "cMsgID", "cMsgId", "qmsgCliId"],
    )
    .filter(|cid| cid != &q_msg_id);
    let q_sender_name = pick_str(q, &["fromD", "dName", "ownerId", "fromUid"]).unwrap_or_default();
    let mut qref = build_quote_ref_from_raw(
        q_msg_id,
        q_sender_name,
        q_raw_msg,
        q_raw_attach,
        q_cli_type,
        Some(q),
    );
    qref.cli_msg_id = q_cli_msg_id;
    qref
}

fn unwrap_json_array(v: &Value) -> Option<Vec<Value>> {
    match v {
        Value::Array(arr) => Some(arr.clone()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') && trimmed.ends_with(']') {
                serde_json::from_str::<Value>(trimmed)
                    .ok()
                    .and_then(|parsed| parsed.as_array().cloned())
            } else {
                None
            }
        }
        _ => None,
    }
}

pub const MAX_ZINSTANT_DECOMPRESSED_BYTES: usize = 262_144;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OaListActionItemPayload {
    pub item_type: String,
    pub title: String,
    pub description: String,
    pub thumb: String,
    pub href: String,
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct OaListActionPayload {
    pub items: Vec<OaListActionItemPayload>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ZInstantButtonPayload {
    pub title: String,
    pub href: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub action: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ZInstantRowPayload {
    pub label: String,
    pub value: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ZInstantPayload {
    pub title: String,
    pub message: String,
    pub cta: String,
    pub href: String,
    pub icon: String,
    pub thumb: String,
    pub buttons: Vec<ZInstantButtonPayload>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub data_url: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub checksum: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub template_id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blocks: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub rows: Vec<ZInstantRowPayload>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bundle_data: Option<Value>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
pub struct ZInstantHydratedContent {
    pub title: String,
    pub blocks: Vec<String>,
    pub rows: Vec<ZInstantRowPayload>,
    pub images: Vec<String>,
    pub buttons: Vec<ZInstantButtonPayload>,
    pub full_text: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct LocationCardPayload {
    pub latitude: f64,
    pub longitude: f64,
    pub place_id: String,
    pub title: String,
    pub description: String,
    pub thumb: String,
    pub maps_url: String,
}

fn strip_control_chars(raw: &str) -> String {
    raw.chars()
        .filter(|&c| !c.is_control() || c == '\n')
        .collect::<String>()
        .trim()
        .to_string()
}

fn sanitize_safe_external_href(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|&c| !c.is_control())
        .collect::<String>()
        .trim()
        .replace(r"\/", "/");
    if cleaned.is_empty() || cleaned.chars().any(char::is_whitespace) {
        return String::new();
    }
    let Ok(url) = reqwest::Url::parse(&cleaned) else {
        return String::new();
    };
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return String::new();
    }
    url.to_string()
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        s.to_string()
    } else {
        s.chars().take(max_chars).collect()
    }
}

fn strip_html_blocks_case_insensitive(input: &str, tag: &str) -> String {
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let lower = input.to_ascii_lowercase();
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0usize;
    while cursor < input.len() {
        let Some(rel_start) = lower[cursor..].find(&open_pat) else {
            out.push_str(&input[cursor..]);
            break;
        };
        let start = cursor + rel_start;
        out.push_str(&input[cursor..start]);
        let after_open = start + open_pat.len();
        if let Some(rel_end) = lower[after_open..].find(&close_pat) {
            cursor = after_open + rel_end + close_pat.len();
        } else {
            break;
        }
    }
    out
}

fn strip_html_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 4..];
        if let Some(end) = after.find("-->") {
            rest = &after[end + 3..];
        } else {
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn decode_html_entities(raw: &str) -> String {
    if !raw.contains('&') {
        return raw.to_string();
    }
    let mut out = String::with_capacity(raw.len());
    let mut rest = raw;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';').filter(|&idx| idx > 0 && idx <= 12) {
            let entity = &after[..semi];
            let decoded_char = match entity {
                "nbsp" => Some(' '),
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "ndash" => Some('–'),
                "mdash" => Some('—'),
                "hellip" => Some('…'),
                "bull" => Some('•'),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = decoded_char {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

pub fn strip_html_to_plain_text(raw: &str) -> String {
    if raw.trim().is_empty() {
        return String::new();
    }
    let no_comments = strip_html_comments(raw);
    let no_script = strip_html_blocks_case_insensitive(&no_comments, "script");
    let no_style = strip_html_blocks_case_insensitive(&no_script, "style");
    let no_theme = strip_html_blocks_case_insensitive(&no_style, "zinstant-attr-theme");
    let no_noscript = strip_html_blocks_case_insensitive(&no_theme, "noscript");
    let no_svg = strip_html_blocks_case_insensitive(&no_noscript, "svg");
    let no_tpl = strip_html_blocks_case_insensitive(&no_svg, "template");

    let mut plain = String::with_capacity(no_tpl.len());
    let mut in_tag = false;
    let mut tag_buf = String::new();
    for ch in no_tpl.chars() {
        if in_tag {
            if ch == '>' {
                in_tag = false;
                let tag_low = tag_buf.trim().to_ascii_lowercase();
                if tag_low.starts_with("br")
                    || tag_low.starts_with("/p")
                    || tag_low.starts_with("/div")
                    || tag_low.starts_with("/li")
                    || tag_low.starts_with("/tr")
                    || tag_low.starts_with("/h1")
                    || tag_low.starts_with("/h2")
                    || tag_low.starts_with("/h3")
                    || tag_low.starts_with("/h4")
                    || tag_low.starts_with("/section")
                    || tag_low.starts_with("hr")
                {
                    plain.push('\n');
                } else if tag_low.starts_with("/td") || tag_low.starts_with("/th") {
                    plain.push(' ');
                }
                tag_buf.clear();
            } else if tag_buf.len() < 64 {
                tag_buf.push(ch);
            }
        } else if ch == '<' {
            in_tag = true;
            tag_buf.clear();
        } else {
            plain.push(ch);
        }
    }

    let decoded = decode_html_entities(&plain);

    let mut lines: Vec<String> = Vec::new();
    for line in decoded.lines() {
        let cleaned_line: String = line
            .chars()
            .filter(|&c| !c.is_control())
            .collect::<String>()
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ");
        if !cleaned_line.is_empty() {
            lines.push(cleaned_line);
        }
    }
    lines.join("\n")
}

fn try_read_bounded_decompress<R: Read>(reader: R) -> Result<Vec<u8>, String> {
    let mut out = Vec::new();
    let cap_plus_one = (MAX_ZINSTANT_DECOMPRESSED_BYTES as u64) + 1;
    reader
        .take(cap_plus_one)
        .read_to_end(&mut out)
        .map_err(|e| format!("decompress failed: {e}"))?;
    if out.len() > MAX_ZINSTANT_DECOMPRESSED_BYTES {
        return Err(format!(
            "ZInstant payload exceeds {} byte decompressed limit",
            MAX_ZINSTANT_DECOMPRESSED_BYTES
        ));
    }
    if out.is_empty() {
        return Err("empty decompressed ZInstant payload".to_string());
    }
    Ok(out)
}

pub fn decode_zinstant_compressed_data(encoded: &str) -> Result<String, String> {
    let compact: String = encoded.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() {
        return Err("empty ZInstant compressed payload".to_string());
    }
    if compact.len() > 4 * 1024 * 1024 {
        return Err("ZInstant base64 payload exceeds maximum size".to_string());
    }
    let compressed = base64::engine::general_purpose::URL_SAFE
        .decode(&compact)
        .or_else(|_| base64::engine::general_purpose::URL_SAFE_NO_PAD.decode(&compact))
        .or_else(|_| base64::engine::general_purpose::STANDARD.decode(&compact))
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(&compact))
        .map_err(|e| format!("invalid base64 in ZInstant payload: {e}"))?;

    if compressed.is_empty() {
        return Err("empty decoded ZInstant bytes".to_string());
    }

    match try_read_bounded_decompress(ZlibDecoder::new(compressed.as_slice())) {
        Ok(bytes) => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(err) if err.contains("exceeds") => return Err(err),
        Err(_) => {}
    }

    match try_read_bounded_decompress(DeflateDecoder::new(compressed.as_slice())) {
        Ok(bytes) => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(err) if err.contains("exceeds") => return Err(err),
        Err(_) => {}
    }

    if compressed.len() >= 2 && compressed[0] == 0x1f && compressed[1] == 0x8b {
        match try_read_bounded_decompress(GzDecoder::new(compressed.as_slice())) {
            Ok(bytes) => return Ok(String::from_utf8_lossy(&bytes).into_owned()),
            Err(err) if err.contains("exceeds") => return Err(err),
            Err(_) => {}
        }
    }

    Err("unable to decompress ZInstant payload".to_string())
}

fn extract_oa_list_action_meta(
    raw: Option<&Value>,
    msg_type: &str,
) -> Option<(OaListActionPayload, String, Option<String>)> {
    let mt_low = msg_type.trim().to_ascii_lowercase();
    let arr = raw.and_then(|rv| {
        unwrap_json_array(rv).or_else(|| {
            unwrap_json_object(rv).and_then(|o| {
                o.get("items")
                    .or_else(|| o.get("list"))
                    .and_then(unwrap_json_array)
            })
        })
    })?;
    if arr.is_empty() {
        return None;
    }

    let is_explicit_oa = mt_low == "chat.list.action";
    let looks_like_oa_array = arr.iter().any(|el| {
        unwrap_json_object(el)
            .and_then(|o| pick_str(&o, &["type", "item_type", "itemType"]))
            .is_some_and(|t| t.to_ascii_lowercase().starts_with("l.a."))
    });
    if !is_explicit_oa && !looks_like_oa_array {
        return None;
    }

    let mut items: Vec<OaListActionItemPayload> = Vec::with_capacity(arr.len().min(32));
    for el in arr.iter().take(32) {
        let Some(obj) = unwrap_json_object(el) else {
            continue;
        };
        let item_type = pick_str(&obj, &["type", "item_type", "itemType"])
            .map(|s| strip_control_chars(&s))
            .unwrap_or_default();
        let title = pick_str(&obj, &["title", "name"])
            .map(|s| truncate_chars(&strip_html_to_plain_text(&s), 300))
            .unwrap_or_default();
        let description = pick_str(&obj, &["description", "desc", "subTitle", "subtitle"])
            .map(|s| truncate_chars(&strip_html_to_plain_text(&s), 800))
            .unwrap_or_default();
        let thumb = pick_str(&obj, &["thumb", "thumbUrl", "thumb_url", "image"])
            .map(|u| normalize_media_url(&u))
            .unwrap_or_default();
        let raw_href = pick_str(&obj, &["href", "url", "link"]).or_else(|| {
            obj.get("params")
                .and_then(unwrap_json_object)
                .and_then(|p| pick_str(&p, &["href", "url", "link"]))
        });
        let href = raw_href
            .as_deref()
            .map(sanitize_safe_external_href)
            .unwrap_or_default();
        let action = pick_str(&obj, &["action"])
            .map(|s| strip_control_chars(&s))
            .unwrap_or_default();

        if title.is_empty() && description.is_empty() && thumb.is_empty() && href.is_empty() {
            continue;
        }
        items.push(OaListActionItemPayload {
            item_type,
            title,
            description,
            thumb,
            href,
            action,
        });
    }

    if items.is_empty() {
        return None;
    }

    let summary_text = items
        .iter()
        .find(|it| {
            !it.title.is_empty()
                && matches!(
                    it.item_type.to_ascii_lowercase().as_str(),
                    "l.a.header.full" | "l.a.header.only"
                )
        })
        .or_else(|| items.iter().find(|it| !it.title.is_empty()))
        .map(|it| it.title.clone())
        .or_else(|| {
            items
                .iter()
                .find(|it| !it.description.is_empty())
                .map(|it| it.description.clone())
        })
        .unwrap_or_else(|| "[Tin nhắn OA]".to_string());

    let thumb_url = items
        .iter()
        .find(|it| !it.thumb.is_empty())
        .map(|it| it.thumb.clone());

    Some((OaListActionPayload { items }, summary_text, thumb_url))
}

fn pick_localized_plain_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') && trimmed.ends_with('}') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    return pick_localized_plain_text(&parsed);
                }
            }
            let clean = strip_html_to_plain_text(s);
            (!clean.is_empty()).then_some(clean)
        }
        Value::Object(map) => {
            for key in ["vi", "en", "title", "text", "value", "msg", "message", "label"] {
                if let Some(child) = map.get(key) {
                    if let Some(found) = pick_localized_plain_text(child) {
                        return Some(found);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn pick_themed_media_url(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let norm = normalize_media_url(s);
            (!norm.is_empty()).then_some(norm)
        }
        Value::Object(map) => {
            for key in ["light", "dark", "url", "src", "thumb", "icon", "href"] {
                if let Some(child) = map.get(key) {
                    if let Some(found) = pick_themed_media_url(child) {
                        return Some(found);
                    }
                }
            }
            None
        }
        _ => None,
    }
}

fn pick_field_localized_text(nodes: &[Value], keys: &[&str]) -> String {
    for node in nodes {
        let Some(obj) = node.as_object() else {
            continue;
        };
        for key in keys {
            if let Some(val) = obj.get(*key) {
                if let Some(text) = pick_localized_plain_text(val) {
                    return text;
                }
            }
        }
    }
    String::new()
}

fn pick_field_safe_href(nodes: &[Value], keys: &[&str]) -> String {
    for node in nodes {
        let Some(obj) = node.as_object() else {
            continue;
        };
        for key in keys {
            if let Some(val) = obj.get(*key) {
                match val {
                    Value::String(s) => {
                        let safe = sanitize_safe_external_href(s);
                        if !safe.is_empty() {
                            return safe;
                        }
                    }
                    Value::Object(inner) => {
                        for inner_k in ["href", "url", "link", "clickData", "targetUrl"] {
                            if let Some(s) = inner.get(inner_k).and_then(Value::as_str) {
                                let safe = sanitize_safe_external_href(s);
                                if !safe.is_empty() {
                                    return safe;
                                }
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    String::new()
}

fn pick_field_media_url(nodes: &[Value], keys: &[&str]) -> String {
    for node in nodes {
        let Some(obj) = node.as_object() else {
            continue;
        };
        for key in keys {
            if let Some(val) = obj.get(*key) {
                if let Some(url) = pick_themed_media_url(val) {
                    return url;
                }
            }
        }
    }
    String::new()
}

fn collect_zinstant_buttons(nodes: &[Value]) -> Vec<ZInstantButtonPayload> {
    let mut buttons = Vec::new();
    let mut push_btn = |obj: &Value| {
        if buttons.len() >= 10 {
            return;
        }
        let title = ["title", "text", "label", "name", "cta"]
            .iter()
            .find_map(|k| obj.get(*k).and_then(pick_localized_plain_text))
            .map(|s| truncate_chars(&s, 120))
            .unwrap_or_default();
        if title.is_empty() {
            return;
        }
        let href = ["href", "url", "link", "clickData", "click_data", "targetUrl"]
            .iter()
            .find_map(|k| {
                obj.get(*k)
                    .and_then(Value::as_str)
                    .map(sanitize_safe_external_href)
                    .filter(|s| !s.is_empty())
            })
            .or_else(|| {
                obj.get("params")
                    .and_then(unwrap_json_object)
                    .and_then(|p| {
                        ["href", "url", "link", "clickData"]
                            .iter()
                            .find_map(|k| {
                                p.get(*k)
                                    .and_then(Value::as_str)
                                    .map(sanitize_safe_external_href)
                                    .filter(|s| !s.is_empty())
                            })
                    })
            })
            .unwrap_or_default();
        let action = pick_str(obj, &["action", "type"])
            .map(|s| truncate_chars(&strip_control_chars(&s), 80))
            .unwrap_or_default();
        if !buttons
            .iter()
            .any(|b: &ZInstantButtonPayload| b.title == title && b.href == href)
        {
            buttons.push(ZInstantButtonPayload {
                title,
                href,
                action,
            });
        }
    };

    for node in nodes {
        let Some(obj) = node.as_object() else {
            continue;
        };
        for list_key in ["buttons", "actions", "ctaButtons", "cta_buttons"] {
            if let Some(arr) = obj.get(list_key).and_then(unwrap_json_array) {
                for el in arr {
                    if let Some(el_obj) = unwrap_json_object(&el) {
                        push_btn(&el_obj);
                    }
                }
            }
        }
    }
    buttons
}

fn push_json_obj_if_present(dest: &mut Vec<Value>, v: Option<&Value>) {
    if let Some(obj) = v.and_then(unwrap_json_object) {
        dest.push(obj);
    }
}

pub fn sanitize_zinstant_data_url(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    crate::session::normalize_allowed_media_url(trimmed)
        .map(|u| u.to_string())
        .unwrap_or_default()
}

fn push_unique_block(dest: &mut Vec<String>, text: &str, skip_title: &str) {
    if dest.len() >= 60 {
        return;
    }
    let clean = truncate_chars(text.trim(), 1600);
    if clean.is_empty() {
        return;
    }
    if !skip_title.is_empty() && clean.eq_ignore_ascii_case(skip_title.trim()) {
        return;
    }
    if dest.iter().any(|existing| existing == &clean) {
        return;
    }
    dest.push(clean);
}

fn push_unique_row(dest: &mut Vec<ZInstantRowPayload>, label: &str, value: &str) {
    if dest.len() >= 32 {
        return;
    }
    let l = truncate_chars(label.trim(), 120);
    let v = truncate_chars(value.trim(), 600);
    if l.is_empty() || v.is_empty() {
        return;
    }
    if dest.iter().any(|r| r.label == l && r.value == v) {
        return;
    }
    dest.push(ZInstantRowPayload { label: l, value: v });
}

fn collect_zinstant_structured_from_value(
    val: &Value,
    depth: u8,
    skip_title: &str,
    blocks: &mut Vec<String>,
    rows: &mut Vec<ZInstantRowPayload>,
) {
    if depth == 0 || (blocks.len() >= 60 && rows.len() >= 32) {
        return;
    }
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    collect_zinstant_structured_from_value(
                        &parsed,
                        depth - 1,
                        skip_title,
                        blocks,
                        rows,
                    );
                }
            }
        }
        Value::Array(arr) => {
            for el in arr.iter().take(64) {
                if let Value::String(s) = el {
                    let clean = strip_html_to_plain_text(s);
                    push_unique_block(blocks, &clean, skip_title);
                } else {
                    collect_zinstant_structured_from_value(el, depth - 1, skip_title, blocks, rows);
                }
            }
        }
        Value::Object(map) => {
            let kv_label = ["key", "label", "field", "fieldName", "name", "leftText"]
                .iter()
                .find_map(|k| map.get(*k).and_then(pick_localized_plain_text))
                .or_else(|| {
                    if map.get("value").is_some() || map.get("val").is_some() || map.get("rightText").is_some() {
                        map.get("title").and_then(pick_localized_plain_text)
                    } else {
                        None
                    }
                });
            let kv_value = ["value", "val", "rightText", "fieldValue"]
                .iter()
                .find_map(|k| map.get(*k).and_then(pick_localized_plain_text));
            if let (Some(l), Some(v)) = (kv_label, kv_value) {
                push_unique_row(rows, &l, &v);
            } else {
                for text_key in [
                    "headerSubTitle",
                    "subTitle",
                    "subtitle",
                    "message",
                    "body",
                    "description",
                    "desc",
                    "content",
                    "detail",
                    "note",
                    "footer",
                    "text",
                    "msg",
                ] {
                    if let Some(child) = map.get(text_key) {
                        if let Some(t) = pick_localized_plain_text(child) {
                            push_unique_block(blocks, &t, skip_title);
                        }
                    }
                }
            }

            for container_key in [
                "elements",
                "items",
                "rows",
                "table",
                "tables",
                "fields",
                "sections",
                "paragraphs",
                "contents",
                "list",
                "details",
                "info",
                "header",
                "footer",
                "body",
                "components",
                "data",
            ] {
                if let Some(child) = map.get(container_key) {
                    if !child.is_string() || child.as_str().is_some_and(|s| s.trim_start().starts_with('{') || s.trim_start().starts_with('[')) {
                        collect_zinstant_structured_from_value(
                            child,
                            depth - 1,
                            skip_title,
                            blocks,
                            rows,
                        );
                    }
                }
            }
        }
        _ => {}
    }
}

fn pick_first_plain_str(nodes: &[Value], keys: &[&str]) -> String {
    for node in nodes {
        if let Some(obj) = node.as_object() {
            for key in keys {
                if let Some(s) = obj.get(*key).and_then(Value::as_str) {
                    let clean = strip_control_chars(s);
                    if !clean.is_empty() {
                        return clean;
                    }
                }
            }
        }
    }
    String::new()
}

fn extract_zinstant_meta(
    raw: Option<&Value>,
    msg_type: &str,
) -> Option<(ZInstantPayload, String, Option<String>)> {
    let mt_low = msg_type.trim().to_ascii_lowercase();
    let is_webcontent = mt_low == "chat.webcontent"
        || mt_low == "chat.webcontent.v2"
        || mt_low.starts_with("chat.webcontent.")
        || mt_low == "chat.zns"
        || mt_low.starts_with("chat.zns.");
    let content_obj = raw.and_then(unwrap_json_object);
    let has_zinstant_keys = content_obj.as_ref().is_some_and(|o| {
        o.get("zinstant_data").is_some()
            || o.get("zinstant_msg").is_some()
            || o.get("zinstantdata_id").is_some()
            || (o.get("data_url").is_some() && o.get("bundle_data").is_some())
    });
    if !is_webcontent && !has_zinstant_keys {
        return None;
    }

    let mut nodes: Vec<Value> = Vec::new();
    let mut fallback_plain_text = String::new();
    let mut captured_bundle_data: Option<Value> = None;

    let mut maybe_capture_bundle = |v: Option<&Value>| {
        if captured_bundle_data.is_some() {
            return;
        }
        if let Some(obj) = v.and_then(unwrap_json_object) {
            if serde_json::to_vec(&obj).is_ok_and(|b| b.len() <= 16_384) {
                captured_bundle_data = Some(obj);
            }
        }
    };

    if let Some(ref c) = content_obj {
        if let Some(zd_obj) = c.get("zinstant_data").and_then(unwrap_json_object) {
            if let Some(data_val) = zd_obj.get("data") {
                if let Some(obj) = unwrap_json_object(data_val) {
                    maybe_capture_bundle(obj.get("bundle_data"));
                    nodes.push(obj);
                } else if let Some(raw_str) = data_val.as_str() {
                    if let Ok(decoded) = decode_zinstant_compressed_data(raw_str) {
                        let trimmed = decoded.trim();
                        if trimmed.starts_with('{') && trimmed.ends_with('}') {
                            if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                                maybe_capture_bundle(parsed.get("bundle_data"));
                                push_json_obj_if_present(&mut nodes, parsed.get("bundle_data"));
                                push_json_obj_if_present(&mut nodes, parsed.get("data"));
                                push_json_obj_if_present(&mut nodes, parsed.get("content"));
                                if parsed.is_object() {
                                    nodes.push(parsed);
                                }
                            }
                        } else {
                            let plain = strip_html_to_plain_text(trimmed);
                            if !plain.is_empty() {
                                fallback_plain_text = plain;
                            }
                        }
                    }
                }
            }
            maybe_capture_bundle(zd_obj.get("bundle_data"));
            push_json_obj_if_present(&mut nodes, zd_obj.get("bundle_data"));
            nodes.push(zd_obj);
        } else if let Some(zd_str) = c.get("zinstant_data").and_then(Value::as_str) {
            if let Ok(decoded) = decode_zinstant_compressed_data(zd_str) {
                let trimmed = decoded.trim();
                if trimmed.starts_with('{') && trimmed.ends_with('}') {
                    if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                        maybe_capture_bundle(parsed.get("bundle_data"));
                        if parsed.is_object() {
                            nodes.push(parsed);
                        }
                    }
                } else {
                    let plain = strip_html_to_plain_text(trimmed);
                    if !plain.is_empty() {
                        fallback_plain_text = plain;
                    }
                }
            }
        }

        if let Some(zm_val) = c.get("zinstant_msg") {
            if let Some(zm_obj) = unwrap_json_object(zm_val) {
                nodes.push(zm_obj);
            } else if let Some(zm_str) = zm_val.as_str() {
                let plain = strip_html_to_plain_text(zm_str);
                if !plain.is_empty() && fallback_plain_text.is_empty() {
                    fallback_plain_text = plain;
                }
            }
        }

        if let Some(params_obj) = c.get("params").and_then(unwrap_json_object) {
            if let Some(pc_item) = params_obj.get("pcItem").and_then(unwrap_json_object) {
                maybe_capture_bundle(pc_item.get("bundle_data"));
                push_json_obj_if_present(&mut nodes, pc_item.get("bundle_data"));
                nodes.push(pc_item);
            }
            if let Some(item_obj) = params_obj.get("item").and_then(unwrap_json_object) {
                maybe_capture_bundle(item_obj.get("bundle_data"));
                push_json_obj_if_present(&mut nodes, item_obj.get("bundle_data"));
                nodes.push(item_obj);
            }
            maybe_capture_bundle(params_obj.get("bundle_data"));
            push_json_obj_if_present(&mut nodes, params_obj.get("bundle_data"));
            if let Some(custom_msg) = params_obj.get("customMsg").and_then(unwrap_json_object) {
                push_json_obj_if_present(&mut nodes, custom_msg.get("msg"));
                nodes.push(custom_msg);
            }
            nodes.push(params_obj);
        }

        maybe_capture_bundle(c.get("bundle_data"));
        push_json_obj_if_present(&mut nodes, c.get("bundle_data"));
        nodes.push(c.clone());
    } else if let Some(Value::String(s)) = raw {
        let plain = strip_html_to_plain_text(s);
        if !plain.is_empty() {
            fallback_plain_text = plain;
        }
    }

    let title = truncate_chars(
        &pick_field_localized_text(&nodes, &["title", "headerTitle", "header_title", "heading"]),
        300,
    );

    let mut blocks: Vec<String> = Vec::new();
    let mut rows: Vec<ZInstantRowPayload> = Vec::new();
    for node in &nodes {
        collect_zinstant_structured_from_value(node, 4, &title, &mut blocks, &mut rows);
    }

    let mut message = truncate_chars(
        &pick_field_localized_text(
            &nodes,
            &[
                "message",
                "body",
                "description",
                "desc",
                "subTitle",
                "subtitle",
                "preview_message",
                "previewMessage",
                "msg",
                "text",
            ],
        ),
        8000,
    );
    if !blocks.is_empty() {
        let joined = truncate_chars(&blocks.join("\n\n"), 8000);
        if joined.len() > message.len() {
            message = joined;
        }
    }
    if message.is_empty() && !fallback_plain_text.is_empty() {
        message = truncate_chars(&fallback_plain_text, 8000);
    }
    if blocks.len() == 1 && blocks[0] == message {
        blocks.clear();
    }

    let cta = truncate_chars(
        &pick_field_localized_text(
            &nodes,
            &["cta", "ctaText", "cta_text", "buttonText", "btnText", "actionTitle"],
        ),
        120,
    );
    let href = pick_field_safe_href(
        &nodes,
        &[
            "href",
            "clickData",
            "click_data",
            "url",
            "link",
            "targetUrl",
            "actionUrl",
        ],
    );
    let icon = pick_field_media_url(&nodes, &["icon", "iconUrl", "icon_url", "logo", "avatar"]);
    let thumb = pick_field_media_url(
        &nodes,
        &["thumb", "thumbUrl", "thumb_url", "banner", "bannerUrl", "image", "imageUrl", "cover"],
    );
    let buttons = collect_zinstant_buttons(&nodes);

    let raw_data_url = pick_first_plain_str(
        &nodes,
        &["data_url", "dataUrl", "template_url", "templateUrl"],
    );
    let data_url = sanitize_zinstant_data_url(&raw_data_url);
    let checksum = truncate_chars(
        &pick_first_plain_str(&nodes, &["checksum", "data_checksum", "md5"]),
        128,
    );
    let template_id = truncate_chars(
        &pick_first_plain_str(&nodes, &["zinstantdata_id", "template_id", "templateId"]),
        128,
    );
    let bundle_data = if !data_url.is_empty() {
        captured_bundle_data
    } else {
        None
    };

    let summary_text = if !title.is_empty() {
        title.clone()
    } else if !message.is_empty() {
        let lower_msg = message.to_lowercase();
        if lower_msg.contains("tài khoản ngân hàng")
            || lower_msg.contains("quét để chuyển khoản nhanh")
            || lower_msg.contains("scan to transfer money")
        {
            let mut bank_label = String::new();
            let mut acct_label = String::new();
            for line in message.lines() {
                let t = line.trim();
                let tl = t.to_lowercase();
                if bank_label.is_empty()
                    && (tl.starts_with("ngân hàng ") || tl.starts_with("bank:"))
                {
                    bank_label = t.to_string();
                } else if acct_label.is_empty() {
                    let digits: String = t.chars().filter(|c| !c.is_whitespace() && *c != '-').collect();
                    if digits.len() >= 7
                        && digits.len() <= 20
                        && digits.chars().all(|c| c.is_ascii_digit())
                    {
                        acct_label = digits;
                    }
                }
            }
            if !bank_label.is_empty() && !acct_label.is_empty() {
                format!("{bank_label} • {acct_label}")
            } else {
                "[Tài khoản ngân hàng]".to_string()
            }
        } else {
            truncate_chars(&message, 320)
        }
    } else {
        "[Tin nhắn OA]".to_string()
    };

    let thumb_url = if !thumb.is_empty() {
        Some(thumb.clone())
    } else if !icon.is_empty() {
        Some(icon.clone())
    } else {
        None
    };

    let payload = ZInstantPayload {
        title,
        message,
        cta,
        href,
        icon,
        thumb,
        buttons,
        data_url,
        checksum,
        template_id,
        blocks,
        rows,
        bundle_data,
    };
    Some((payload, summary_text, thumb_url))
}

fn interpolate_bundle_placeholders(input: &str, bundle_data: Option<&Value>) -> String {
    let Some(obj) = bundle_data.and_then(Value::as_object) else {
        return input.to_string();
    };
    if !input.contains("{{") && !input.contains("${") {
        return input.to_string();
    }
    let mut out = input.to_string();
    for (k, v) in obj {
        if let Some(val_str) = pick_localized_plain_text(v).or_else(|| {
            if v.is_number() || v.is_boolean() {
                Some(v.to_string())
            } else {
                None
            }
        }) {
            let pat1 = format!("{{{{{k}}}}}");
            if out.contains(&pat1) {
                out = out.replace(&pat1, &val_str);
            }
            let pat2 = format!("${{{k}}}");
            if out.contains(&pat2) {
                out = out.replace(&pat2, &val_str);
            }
        }
    }
    out
}

fn extract_html_attr_ci(tag_attrs: &str, attr_name: &str) -> Option<String> {
    let lower = tag_attrs.to_ascii_lowercase();
    let needle = format!("{attr_name}=");
    let mut offset = 0usize;
    while let Some(pos) = lower[offset..].find(&needle) {
        let abs = offset + pos;
        let boundary_ok = abs == 0
            || !tag_attrs.as_bytes()[abs - 1].is_ascii_alphanumeric()
                && tag_attrs.as_bytes()[abs - 1] != b'-'
                && tag_attrs.as_bytes()[abs - 1] != b'_';
        let after_eq = abs + needle.len();
        if boundary_ok && after_eq < tag_attrs.len() {
            let rest = tag_attrs[after_eq..].trim_start();
            if let Some(quote) = rest.chars().next().filter(|&c| c == '"' || c == '\'') {
                let inner = &rest[1..];
                if let Some(end_q) = inner.find(quote) {
                    return Some(decode_html_entities(&inner[..end_q]));
                }
            } else {
                let end = rest
                    .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                    .unwrap_or(rest.len());
                if end > 0 {
                    return Some(decode_html_entities(&rest[..end]));
                }
            }
        }
        offset = after_eq;
    }
    None
}

fn extract_html_tag_inner_ranges<'a>(html: &'a str, tag: &str) -> Vec<(&'a str, &'a str)> {
    let lower = html.to_ascii_lowercase();
    let open_pat = format!("<{tag}");
    let close_pat = format!("</{tag}>");
    let mut out = Vec::new();
    let mut cursor = 0usize;
    while cursor < lower.len() && out.len() < 80 {
        let Some(rel_open) = lower[cursor..].find(&open_pat) else {
            break;
        };
        let open_idx = cursor + rel_open;
        let after_name = open_idx + open_pat.len();
        let next_b = lower.as_bytes().get(after_name).copied().unwrap_or(0);
        if next_b != b'>' && !next_b.is_ascii_whitespace() {
            cursor = after_name;
            continue;
        }
        let Some(rel_gt) = lower[after_name..].find('>') else {
            break;
        };
        let attrs = &html[after_name..after_name + rel_gt];
        let body_start = after_name + rel_gt + 1;
        let Some(rel_close) = lower[body_start..].find(&close_pat) else {
            break;
        };
        let body_end = body_start + rel_close;
        out.push((attrs, &html[body_start..body_end]));
        cursor = body_end + close_pat.len();
    }
    out
}

pub fn parse_zinstant_remote_document(
    raw_bytes: &[u8],
    bundle_data: Option<&Value>,
) -> Result<ZInstantHydratedContent, String> {
    if raw_bytes.is_empty() {
        return Err("Tài liệu ZInstant rỗng".to_string());
    }
    let decoded_bytes: Vec<u8> = if raw_bytes.len() >= 2 && raw_bytes[0] == 0x1f && raw_bytes[1] == 0x8b {
        try_read_bounded_decompress(GzDecoder::new(raw_bytes))?
    } else if raw_bytes.len() >= 2 && raw_bytes[0] == 0x78 && matches!(raw_bytes[1], 0x01 | 0x5e | 0x9c | 0xda) {
        try_read_bounded_decompress(ZlibDecoder::new(raw_bytes))?
    } else {
        let cap = MAX_ZINSTANT_DECOMPRESSED_BYTES.min(raw_bytes.len());
        raw_bytes[..cap].to_vec()
    };

    let raw_text = String::from_utf8_lossy(&decoded_bytes).into_owned();
    let trimmed = raw_text.trim();
    if trimmed.is_empty() {
        return Err("Nội dung ZInstant sau giải mã rỗng".to_string());
    }

    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
            let mut nodes = Vec::new();
            if let Some(bd) = bundle_data.filter(|v| v.is_object()) {
                nodes.push(bd.clone());
            }
            if parsed.is_object() {
                push_json_obj_if_present(&mut nodes, parsed.get("bundle_data"));
                push_json_obj_if_present(&mut nodes, parsed.get("data"));
                nodes.push(parsed.clone());
            }
            let title = truncate_chars(
                &pick_field_localized_text(&nodes, &["title", "headerTitle", "header_title", "heading"]),
                300,
            );
            let mut blocks = Vec::new();
            let mut rows = Vec::new();
            collect_zinstant_structured_from_value(&parsed, 5, &title, &mut blocks, &mut rows);
            if let Some(bd) = bundle_data {
                collect_zinstant_structured_from_value(bd, 4, &title, &mut blocks, &mut rows);
            }
            let mut images = Vec::new();
            for url_key in ["thumb", "banner", "bannerUrl", "image", "imageUrl", "cover", "logo"] {
                let u = pick_field_media_url(&nodes, &[url_key]);
                if !u.is_empty() && !images.contains(&u) && images.len() < 8 {
                    images.push(u);
                }
            }
            let buttons = collect_zinstant_buttons(&nodes);
            let full_text = truncate_chars(&blocks.join("\n\n"), 10_000);
            return Ok(ZInstantHydratedContent {
                title,
                blocks,
                rows,
                images,
                buttons,
                full_text,
            });
        }
    }

    let no_comments = strip_html_comments(trimmed);
    let no_script = strip_html_blocks_case_insensitive(&no_comments, "script");
    let no_style = strip_html_blocks_case_insensitive(&no_script, "style");
    let no_theme = strip_html_blocks_case_insensitive(&no_style, "zinstant-attr-theme");
    let no_head = strip_html_blocks_case_insensitive(&no_theme, "head");
    let no_noscript = strip_html_blocks_case_insensitive(&no_head, "noscript");
    let no_svg = strip_html_blocks_case_insensitive(&no_noscript, "svg");
    let no_tpl = strip_html_blocks_case_insensitive(&no_svg, "template");
    let html_clean = interpolate_bundle_placeholders(&no_tpl, bundle_data);

    let mut title = extract_html_tag_inner_ranges(&html_clean, "h1")
        .into_iter()
        .chain(extract_html_tag_inner_ranges(&html_clean, "h2"))
        .map(|(_, inner)| strip_html_to_plain_text(inner))
        .find(|t| !t.is_empty())
        .map(|t| truncate_chars(&t, 300))
        .unwrap_or_default();
    if title.is_empty() {
        if let Some(bd) = bundle_data {
            title = truncate_chars(
                &pick_field_localized_text(std::slice::from_ref(bd), &["title", "headerTitle", "heading"]),
                300,
            );
        }
    }

    let mut images: Vec<String> = Vec::new();
    {
        let lower = html_clean.to_ascii_lowercase();
        let mut cursor = 0usize;
        while cursor < lower.len() && images.len() < 8 {
            let Some(rel) = lower[cursor..].find("<img") else {
                break;
            };
            let start = cursor + rel + 4;
            let Some(rel_gt) = lower[start..].find('>') else {
                break;
            };
            let attrs = &html_clean[start..start + rel_gt];
            let raw_src = extract_html_attr_ci(attrs, "src")
                .or_else(|| extract_html_attr_ci(attrs, "data-src"))
                .unwrap_or_default();
            let norm = normalize_media_url(&raw_src);
            if !norm.is_empty()
                && norm.starts_with("https://")
                && !norm.to_ascii_lowercase().contains("pixel")
                && !images.contains(&norm)
            {
                images.push(norm);
            }
            cursor = start + rel_gt + 1;
        }
    }

    let mut buttons: Vec<ZInstantButtonPayload> = Vec::new();
    for (attrs, inner) in extract_html_tag_inner_ranges(&html_clean, "a") {
        if buttons.len() >= 10 {
            break;
        }
        let raw_href = extract_html_attr_ci(attrs, "href")
            .or_else(|| extract_html_attr_ci(attrs, "data-href"))
            .or_else(|| extract_html_attr_ci(attrs, "data-url"))
            .unwrap_or_default();
        let safe_href = sanitize_safe_external_href(&raw_href);
        if safe_href.is_empty() {
            continue;
        }
        let label = truncate_chars(&strip_html_to_plain_text(inner), 120);
        if label.is_empty() {
            continue;
        }
        if !buttons
            .iter()
            .any(|b| b.title == label && b.href == safe_href)
        {
            buttons.push(ZInstantButtonPayload {
                title: label,
                href: safe_href,
                action: String::new(),
            });
        }
    }

    let mut rows: Vec<ZInstantRowPayload> = Vec::new();
    let mut row_strings: Vec<String> = Vec::new();
    for (_, tr_inner) in extract_html_tag_inner_ranges(&html_clean, "tr") {
        let mut cells: Vec<String> = Vec::new();
        for (_, td) in extract_html_tag_inner_ranges(tr_inner, "th")
            .into_iter()
            .chain(extract_html_tag_inner_ranges(tr_inner, "td"))
        {
            let txt = strip_html_to_plain_text(td);
            if !txt.is_empty() {
                cells.push(txt);
            }
        }
        if cells.len() == 2 && cells[0].chars().count() <= 80 {
            row_strings.push(format!("{} {}", cells[0], cells[1]));
            row_strings.push(cells[0].clone());
            row_strings.push(cells[1].clone());
            push_unique_row(&mut rows, &cells[0], &cells[1]);
        }
    }

    let plain_full = strip_html_to_plain_text(&html_clean);
    let mut blocks: Vec<String> = Vec::new();
    let plain_lower = plain_full.to_lowercase();
    let is_bank_card_doc = plain_lower.contains("quét để chuyển khoản nhanh")
        || plain_lower.contains("scan to transfer money")
        || plain_lower.contains("lưu tài khoản")
        || plain_lower.contains("save bank account");
    for line in plain_full.lines() {
        let trimmed_line = line.trim();
        if trimmed_line.is_empty() {
            continue;
        }
        if is_bank_card_doc {
            let ll = trimmed_line.to_lowercase();
            if matches!(
                ll.as_str(),
                "scan to transfer money"
                    | "press to transfer money quickly"
                    | "transfer money"
                    | "save bank account"
                    | "bấm để chuyển khoản nhanh"
                    | "quét để chuyển khoản nhanh"
                    | "lưu tài khoản"
                    | "chuyển khoản"
            ) {
                continue;
            }
        }
        if buttons.iter().any(|b| b.title == trimmed_line) {
            continue;
        }
        if !rows.is_empty() && row_strings.iter().any(|r| r == trimmed_line) {
            continue;
        }
        push_unique_block(&mut blocks, trimmed_line, &title);
    }

    if let Some(bd) = bundle_data {
        collect_zinstant_structured_from_value(bd, 3, &title, &mut blocks, &mut rows);
    }

    let full_text = truncate_chars(&blocks.join("\n"), 10_000);
    Ok(ZInstantHydratedContent {
        title,
        blocks,
        rows,
        images,
        buttons,
        full_text,
    })
}

fn parse_json_finite_f64(v: &Value) -> Option<f64> {
    let n = v
        .as_f64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))?;
    n.is_finite().then_some(n)
}

fn extract_location_card_meta(
    raw: Option<&Value>,
    msg_type: &str,
) -> Option<(LocationCardPayload, String, Option<String>)> {
    let mt_low = msg_type.trim().to_ascii_lowercase();
    if !matches!(
        mt_low.as_str(),
        "chat.location.new" | "chat.location" | "17" | "43"
    ) {
        return None;
    }
    let content_obj = raw.and_then(unwrap_json_object)?;
    let params_obj = content_obj.get("params").and_then(unwrap_json_object);

    let pick_coord = |keys: &[&str]| -> Option<f64> {
        for src in [params_obj.as_ref(), Some(&content_obj)].into_iter().flatten() {
            for key in keys {
                if let Some(val) = src.get(*key).and_then(parse_json_finite_f64) {
                    return Some(val);
                }
            }
        }
        None
    };

    let latitude = pick_coord(&["latitude", "lat"])?;
    let longitude = pick_coord(&["longitude", "lon", "lo", "lng"])?;
    if !(-90.0..=90.0).contains(&latitude) || !(-180.0..=180.0).contains(&longitude) {
        return None;
    }

    let place_id = params_obj
        .as_ref()
        .and_then(|p| pick_str(p, &["placeId", "place_id"]))
        .or_else(|| pick_str(&content_obj, &["placeId", "place_id"]))
        .map(|s| strip_control_chars(&s))
        .unwrap_or_default();
    let title = pick_str(&content_obj, &["title", "name"])
        .map(|s| truncate_chars(&strip_control_chars(&s), 300))
        .unwrap_or_default();
    let description = pick_str(&content_obj, &["description", "desc", "address"])
        .map(|s| truncate_chars(&strip_control_chars(&s), 600))
        .unwrap_or_default();
    let thumb = pick_str(&content_obj, &["thumb", "thumbUrl", "thumb_url"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_default();
    let maps_url = format!("https://maps.google.com/maps?q={latitude},{longitude}&z=14");

    let summary_text = if !title.is_empty() {
        title.clone()
    } else if !description.is_empty() {
        description.clone()
    } else {
        "[Vị trí]".to_string()
    };
    let thumb_url = (!thumb.is_empty()).then_some(thumb.clone());

    let payload = LocationCardPayload {
        latitude,
        longitude,
        place_id,
        title,
        description,
        thumb,
        maps_url,
    };
    Some((payload, summary_text, thumb_url))
}

fn value_as_bool_flag(v: &Value) -> bool {
    v.as_bool()
        .or_else(|| v.as_i64().map(|n| n != 0))
        .or_else(|| match v.as_str().map(str::trim) {
            Some("true") | Some("TRUE") | Some("1") => Some(true),
            Some("false") | Some("FALSE") | Some("0") => Some(false),
            _ => None,
        })
        .unwrap_or(false)
}

fn is_reminder_thumb_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("/reminder_") || lower.contains("/reminder-")
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct CallCardMeta {
    call_type: &'static str,
    outcome: &'static str,
    duration_secs: u64,
}

fn format_call_mm_ss(secs: u64) -> String {
    let mins = secs / 60;
    let rem = secs % 60;
    format!("{mins:02}:{rem:02}")
}

fn parse_duration_secs_from_text(text: &str) -> Option<u64> {
    let bytes = text.as_bytes();
    for i in 0..bytes.len() {
        if !bytes[i].is_ascii_digit() {
            continue;
        }
        let mut j = i;
        while j < bytes.len() && bytes[j].is_ascii_digit() {
            j += 1;
        }
        if j < bytes.len() && bytes[j] == b':' {
            let mut k = j + 1;
            while k < bytes.len() && bytes[k].is_ascii_digit() {
                k += 1;
            }
            if k > j + 1 {
                if let (Ok(m), Ok(s)) = (
                    text[i..j].parse::<u64>(),
                    text[j + 1..k].parse::<u64>(),
                ) {
                    if s < 60 {
                        return Some(m.saturating_mul(60).saturating_add(s));
                    }
                }
            }
        }
    }
    None
}

#[derive(Debug, Clone)]
struct ContactCardMeta {
    user_id: String,
    display_name: String,
    avatar: String,
    phone: String,
    qr_code_url: String,
    oa_short_link: String,
}

fn compact_phone_chars(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut out = String::with_capacity(trimmed.len());
    for (idx, ch) in trimmed.chars().enumerate() {
        match ch {
            '0'..='9' => out.push(ch),
            '+' if idx == 0 && out.is_empty() => out.push(ch),
            ' ' | '.' | '-' | '(' | ')' => {}
            _ => return None,
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

pub(crate) fn looks_like_phone_number(s: &str) -> bool {
    let Some(compact) = compact_phone_chars(s) else {
        return false;
    };
    if let Some(rest) = compact.strip_prefix('+') {
        (8..=15).contains(&rest.len()) && rest.chars().all(|c| c.is_ascii_digit())
    } else if compact.starts_with('0') {
        (9..=11).contains(&compact.len()) && compact.chars().all(|c| c.is_ascii_digit())
    } else if compact.starts_with("84") {
        compact.len() == 11 && compact.chars().all(|c| c.is_ascii_digit())
    } else {
        false
    }
}

fn is_zalo_avatar_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let is_zalo_cdn = host.ends_with(".zdn.vn") || host.ends_with(".zadn.vn");
    is_zalo_cdn && (host.contains("ava-talk") || host.contains("ava-grp") || host.contains("avatar"))
}

fn is_strict_zalo_profile_qr_url(url: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let path = parsed.path().to_ascii_lowercase();
    host == "qr-talk.zdn.vn"
        || host == "qr-talk.zadn.vn"
        || host == "qr.zdn.vn"
        || host == "qr.zadn.vn"
        || host == "qr.zaloapp.com"
        || host == "qr.zalo.me"
        || host.ends_with(".qr-talk.zdn.vn")
        || host.ends_with(".qr-talk.zadn.vn")
        || ((host == "zaloapp.com" || host == "www.zaloapp.com")
            && (path.starts_with("/qr/p/") || path == "/qr" || path.starts_with("/qr/")))
}

fn is_zalo_qr_or_contact_url(url: &str) -> bool {
    if is_strict_zalo_profile_qr_url(url) || is_zalo_avatar_url(url) {
        return true;
    }
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    host == "zalo.me"
        || host == "www.zalo.me"
        || host == "me.zalo.me"
        || host == "chat.zalo.me"
        || host == "zaloapp.com"
        || host == "www.zaloapp.com"
        || host.ends_with(".zaloapp.com")
        || host.ends_with(".zdn.vn")
        || host.ends_with(".zadn.vn")
}

fn is_zalo_qr_image_url(url: &str) -> bool {
    if is_zalo_avatar_url(url) {
        return false;
    }
    let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
        return false;
    };
    let Some(host) = parsed.host_str().map(|h| h.to_ascii_lowercase()) else {
        return false;
    };
    let path = parsed.path().to_ascii_lowercase();
    if host == "qr-talk.zdn.vn"
        || host == "qr-talk.zadn.vn"
        || host == "qr.zdn.vn"
        || host == "qr.zadn.vn"
        || host == "qr.zaloapp.com"
        || host.ends_with(".qr-talk.zdn.vn")
        || host.ends_with(".qr-talk.zadn.vn")
    {
        return true;
    }
    let is_zalo_cdn = host.ends_with(".zdn.vn") || host.ends_with(".zadn.vn");
    if !is_zalo_cdn {
        return false;
    }
    host.contains("zpg")
        || host.contains("qr")
        || path.contains("/qr")
        || [".png", ".jpg", ".jpeg", ".webp"]
            .iter()
            .any(|ext| path.ends_with(ext))
}

fn extract_phone_from_zalo_url(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let host = parsed.host_str()?.to_ascii_lowercase();
    if host != "zalo.me" && host != "www.zalo.me" {
        return None;
    }
    let seg = parsed.path().trim_matches('/').split('/').next()?.trim();
    let digits = seg.strip_prefix('+').unwrap_or(seg);
    if (8..=15).contains(&digits.len()) && digits.chars().all(|c| c.is_ascii_digit()) {
        Some(seg.to_string())
    } else {
        None
    }
}

fn clean_contact_uid(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let base = trimmed.split('_').next().unwrap_or(trimmed).trim();
    if base.len() >= 5 && base.len() <= 24 && base.chars().all(|c| c.is_ascii_digit()) {
        Some(base.to_string())
    } else {
        None
    }
}

fn extract_uid_from_url_query(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    for (k, v) in parsed.query_pairs() {
        let kl = k.to_ascii_lowercase();
        if matches!(
            kl.as_str(),
            "contactuid" | "contact_uid" | "userid" | "user_id" | "uid" | "id"
        ) {
            if let Some(uid) = clean_contact_uid(&v) {
                return Some(uid);
            }
        }
    }
    None
}

fn extract_contact_card_meta(
    raw: Option<&Value>,
    outer_item: Option<&Value>,
    msg_type: &str,
    outer_action: Option<&str>,
) -> Option<ContactCardMeta> {
    let lower_type = msg_type.trim().to_ascii_lowercase();
    let obj = raw.and_then(unwrap_json_object);
    let desc_obj = obj.as_ref().and_then(|o| {
        o.get("description")
            .and_then(unwrap_json_object)
            .or_else(|| o.get("desc").and_then(unwrap_json_object))
    });
    let inner_params = obj
        .as_ref()
        .and_then(|o| o.get("params"))
        .and_then(unwrap_json_object);
    let inner_data = inner_params
        .as_ref()
        .and_then(|p| p.get("data"))
        .and_then(unwrap_json_object)
        .or_else(|| {
            obj.as_ref()
                .and_then(|o| o.get("data"))
                .and_then(unwrap_json_object)
        });
    let outer_params = outer_item
        .and_then(|o| o.get("params"))
        .and_then(unwrap_json_object);

    let content_action = obj
        .as_ref()
        .and_then(|o| pick_str(o, &["action", "subType"]))
        .unwrap_or_default();
    let outer_act_low = outer_action.unwrap_or_default().trim().to_ascii_lowercase();
    let content_act_low = content_action.trim().to_ascii_lowercase();
    let combined_action = format!("{outer_act_low} {content_act_low}");

    if combined_action.contains("misscall")
        || combined_action.contains("calltime")
        || combined_action.contains("gcall")
        || combined_action.contains("calling")
        || combined_action.contains("receivecall")
        || combined_action.contains("stickerset")
        || combined_action.contains("reminder")
        || combined_action.contains("poll")
    {
        return None;
    }

    let explicit_card_type = matches!(lower_type.as_str(), "chat.card" | "6");
    let explicit_card_action = combined_action.contains("userinfo")
        || combined_action.contains("recommened.user")
        || combined_action.contains("recommender.user")
        || combined_action.contains("recommended.user")
        || combined_action.contains("recommened.vip")
        || combined_action.contains("recommender.vip")
        || combined_action.contains("recommended.vip")
        || combined_action.contains("recommened.contact")
        || combined_action.contains("contact");
    let is_recommended_type = matches!(lower_type.as_str(), "chat.recommended" | "recommended" | "38");
    let is_link_type = matches!(lower_type.as_str(), "chat.link" | "link" | "40" | "share.link");

    if !explicit_card_type && !explicit_card_action && !is_recommended_type && !is_link_type {
        return None;
    }

    let find_str = |keys: &[&str]| -> Option<String> {
        desc_obj
            .as_ref()
            .and_then(|d| pick_str(d, keys))
            .or_else(|| inner_data.as_ref().and_then(|d| pick_str(d, keys)))
            .or_else(|| inner_params.as_ref().and_then(|p| pick_str(p, keys)))
            .or_else(|| obj.as_ref().and_then(|o| pick_str(o, keys)))
            .or_else(|| outer_params.as_ref().and_then(|p| pick_str(p, keys)))
            .or_else(|| outer_item.and_then(|o| pick_str(o, keys)))
    };
    let find_inner_str = |keys: &[&str]| -> Option<String> {
        desc_obj
            .as_ref()
            .and_then(|d| pick_str(d, keys))
            .or_else(|| inner_data.as_ref().and_then(|d| pick_str(d, keys)))
            .or_else(|| inner_params.as_ref().and_then(|p| pick_str(p, keys)))
            .or_else(|| obj.as_ref().and_then(|o| pick_str(o, keys)))
            .or_else(|| outer_params.as_ref().and_then(|p| pick_str(p, keys)))
    };

    let raw_href = obj
        .as_ref()
        .and_then(|o| pick_str(o, &["href", "url", "link"]))
        .or_else(|| inner_params.as_ref().and_then(|p| pick_str(p, &["href", "url", "link"])))
        .or_else(|| outer_item.and_then(|o| pick_str(o, &["href", "url"])))
        .or_else(|| extract_link_href(raw, outer_item));
    let raw_avatar = obj
        .as_ref()
        .and_then(|o| pick_str(o, &["thumb", "avatar", "avatarUrl"]))
        .or_else(|| find_str(&["avatar", "avatarUrl", "thumb"]))
        .unwrap_or_default();

    let bare_params_uid = obj
        .as_ref()
        .and_then(|o| o.get("params"))
        .and_then(|v| match v {
            Value::String(s) => clean_contact_uid(s),
            Value::Number(n) => clean_contact_uid(&n.to_string()),
            _ => None,
        });
    let local_explicit_uid = find_inner_str(&[
        "contactUid",
        "contact_uid",
        "userId",
        "user_id",
        "uid",
        "targetUid",
        "targetId",
        "friendId",
        "contactId",
        "toUid",
        "ownerId",
        "id",
    ])
    .and_then(|s| clean_contact_uid(&s));
    let global_uid_fallback = find_inner_str(&["gUid", "g_uid", "globalId"])
        .and_then(|s| clean_contact_uid(&s));
    let raw_plain_desc = if desc_obj.is_none() {
        obj.as_ref().and_then(|o| pick_str(o, &["description", "desc"]))
    } else {
        None
    };
    let desc_phone = raw_plain_desc
        .as_deref()
        .filter(|s| looks_like_phone_number(s))
        .map(|s| s.trim().to_string());
    let desc_uid = raw_plain_desc
        .as_deref()
        .filter(|s| !looks_like_phone_number(s))
        .and_then(clean_contact_uid);
    let href_uid = raw_href.as_deref().and_then(extract_uid_from_url_query);
    let user_id = bare_params_uid
        .or(local_explicit_uid)
        .or(desc_uid)
        .or(href_uid)
        .or(global_uid_fallback)
        .unwrap_or_default();

    let mut phone = find_str(&["phone", "phoneNumber", "phone_number"])
        .or(desc_phone)
        .or_else(|| raw_href.as_deref().and_then(extract_phone_from_zalo_url))
        .unwrap_or_default();
    let oa_short_link = find_str(&["oaShortLink", "oa_short_link"]).unwrap_or_default();
    let raw_qr = find_str(&["qrCodeUrl", "qr_code_url", "qrcodeUrl", "qrUrl", "qr_url", "qr"])
        .or_else(|| {
            raw_href
                .as_ref()
                .filter(|u| is_zalo_qr_image_url(u))
                .cloned()
        });
    let qr_code_url = raw_qr
        .as_deref()
        .map(normalize_media_url)
        .filter(|s| !s.is_empty() && is_zalo_qr_image_url(s))
        .unwrap_or_default();

    let href_looks_like_zalo_card = raw_href
        .as_deref()
        .is_some_and(is_zalo_qr_or_contact_url);
    let href_is_strict_profile_qr = raw_href
        .as_deref()
        .is_some_and(is_strict_zalo_profile_qr_url);
    let thumb_looks_like_zalo_avatar = is_zalo_avatar_url(&raw_avatar);

    let is_web_link_act = |a: &str| {
        matches!(
            a,
            "recommened.link" | "recommender.link" | "recommended.link"
        )
    };
    let explicit_web_link_action =
        is_web_link_act(&outer_act_low) || is_web_link_act(&content_act_low);
    let has_external_non_zalo_href = raw_href
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        .is_some_and(|u| !is_zalo_qr_or_contact_url(u));

    if explicit_web_link_action
        && !explicit_card_type
        && !explicit_card_action
        && (has_external_non_zalo_href || user_id.is_empty())
        && qr_code_url.is_empty()
        && !href_is_strict_profile_qr
        && !thumb_looks_like_zalo_avatar
    {
        return None;
    }

    if is_link_type && !explicit_card_type && !explicit_card_action {
        let is_qr_card_link = href_is_strict_profile_qr
            || (href_looks_like_zalo_card && thumb_looks_like_zalo_avatar);
        if !is_qr_card_link {
            return None;
        }
    }

    let raw_name = obj
        .as_ref()
        .and_then(|o| pick_str(o, &["title", "displayName", "zaloName", "name"]))
        .or_else(|| find_str(&["displayName", "display_name", "zaloName", "name", "title"]))
        .unwrap_or_default();
    let trimmed_raw_name = raw_name.trim();
    if phone.is_empty() && looks_like_phone_number(trimmed_raw_name) {
        phone = trimmed_raw_name.to_string();
    }

    if is_recommended_type && !explicit_card_type && !explicit_card_action {
        if has_external_non_zalo_href
            && qr_code_url.is_empty()
            && !href_is_strict_profile_qr
            && !thumb_looks_like_zalo_avatar
            && !href_looks_like_zalo_card
        {
            return None;
        }
        let has_card_signals = !user_id.is_empty()
            || !phone.is_empty()
            || !qr_code_url.is_empty()
            || !oa_short_link.is_empty()
            || href_looks_like_zalo_card
            || thumb_looks_like_zalo_avatar;
        if !has_card_signals {
            return None;
        }
    }

    let candidate_name = if looks_like_phone_number(trimmed_raw_name) {
        find_str(&["displayName", "display_name", "zaloName", "name"])
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && !looks_like_phone_number(s))
            .unwrap_or_else(|| trimmed_raw_name.to_string())
    } else {
        trimmed_raw_name.to_string()
    };
    let phone_trimmed = phone.trim().to_string();
    let name_same_as_phone = !phone_trimmed.is_empty()
        && looks_like_phone_number(&candidate_name)
        && compact_phone_chars(&candidate_name) == compact_phone_chars(&phone_trimmed);
    let display_name = if candidate_name.is_empty()
        || candidate_name == "[Danh thiếp]"
        || (is_raw_numeric_id(&candidate_name) && !looks_like_phone_number(&candidate_name))
        || name_same_as_phone
    {
        String::new()
    } else {
        candidate_name
    };

    let avatar = normalize_avatar_url(&raw_avatar);

    Some(ContactCardMeta {
        user_id,
        display_name,
        avatar,
        phone: phone_trimmed,
        qr_code_url,
        oa_short_link: oa_short_link.trim().to_string(),
    })
}

fn extract_call_meta(
    raw: Option<&Value>,
    msg_type: &str,
    is_outgoing_hint: bool,
) -> Option<CallCardMeta> {
    let lower_type = msg_type.to_ascii_lowercase();
    let explicit_type = matches!(
        lower_type.as_str(),
        "chat.call" | "call.voice" | "call.video" | "chat.voip" | "call" | "voip"
    ) || lower_type.starts_with("call.");
    let obj = raw.and_then(unwrap_json_object);
    let inner_params = obj
        .as_ref()
        .and_then(|o| o.get("params"))
        .and_then(unwrap_json_object);

    if !explicit_type {
        let looks_like_call = [obj.as_ref(), inner_params.as_ref()]
            .into_iter()
            .flatten()
            .any(|node| {
                node.get("callId").is_some()
                    || node.get("call_id").is_some()
                    || node.get("callType").is_some()
                    || node.get("call_type").is_some()
                    || node.get("callStatus").is_some()
                    || node.get("call_status").is_some()
            });
        if !looks_like_call {
            return None;
        }
    }

    let find_str = |keys: &[&str]| -> Option<String> {
        inner_params
            .as_ref()
            .and_then(|p| pick_str(p, keys))
            .or_else(|| obj.as_ref().and_then(|o| pick_str(o, keys)))
    };
    let find_u64 = |keys: &[&str]| -> Option<u64> {
        for key in keys {
            for node in [inner_params.as_ref(), obj.as_ref()].into_iter().flatten() {
                if let Some(v) = node.get(*key) {
                    if let Some(n) = v
                        .as_u64()
                        .or_else(|| v.as_i64().filter(|x| *x >= 0).map(|x| x as u64))
                        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
                    {
                        return Some(n);
                    }
                }
            }
        }
        None
    };

    let raw_text_hint = raw.and_then(extract_content_text).unwrap_or_default();
    let raw_call_type_str = find_str(&["callType", "call_type", "mediaType"])
        .unwrap_or_default()
        .to_ascii_lowercase();
    let raw_call_type_num = find_u64(&["callType", "call_type"]);
    let is_video_flag = [inner_params.as_ref(), obj.as_ref()]
        .into_iter()
        .flatten()
        .filter_map(|node| node.get("isVideo").or_else(|| node.get("is_video")))
        .any(value_as_bool_flag);
    let is_video = lower_type.contains("video")
        || is_video_flag
        || raw_call_type_str.contains("video")
        || raw_call_type_num == Some(3)
        || raw_text_hint.to_ascii_lowercase().contains("video");
    let call_type = if is_video { "video" } else { "voice" };

    let duration_secs = find_u64(&["duration", "callDuration", "call_duration", "durationSecs"])
        .or_else(|| parse_duration_secs_from_text(&raw_text_hint))
        .unwrap_or(0);

    let status_text = find_str(&[
        "callStatus",
        "call_status",
        "reason",
        "state",
        "subType",
        "status",
        "title",
        "description",
    ])
    .unwrap_or_default()
    .to_ascii_lowercase();
    let status_code = find_u64(&["callStatus", "call_status", "status", "reasonCode"]);
    let combined_hint = format!("{status_text} {}", raw_text_hint.to_ascii_lowercase());

    let outcome = if duration_secs > 0 {
        "completed"
    } else if combined_hint.contains("miss")
        || combined_hint.contains("no_answer")
        || combined_hint.contains("timeout")
        || combined_hint.contains("nhỡ")
        || combined_hint.contains("bỏ lỡ")
        || combined_hint.contains("không trả lời")
        || status_code == Some(6)
    {
        "missed"
    } else if combined_hint.contains("cancel") || combined_hint.contains("hủy") || status_code == Some(2) {
        "cancelled"
    } else if combined_hint.contains("reject")
        || combined_hint.contains("declin")
        || combined_hint.contains("busy")
        || combined_hint.contains("từ chối")
        || combined_hint.contains("bận")
        || matches!(status_code, Some(3 | 4))
    {
        "declined"
    } else if combined_hint.contains("end")
        || combined_hint.contains("complet")
        || combined_hint.contains("answer")
        || combined_hint.contains("kết thúc")
    {
        "completed"
    } else if is_outgoing_hint {
        "cancelled"
    } else {
        "missed"
    };

    Some(CallCardMeta {
        call_type,
        outcome,
        duration_secs,
    })
}

fn extract_reminder_meta(
    raw: Option<&Value>,
    msg_type: &str,
    outer_action: Option<&str>,
) -> Option<(String, i64, i32, String, String)> {
    let lower_type = msg_type.to_ascii_lowercase();
    let explicit = lower_type.contains("reminder");
    let obj = raw.and_then(unwrap_json_object);
    let inner_params = obj
        .as_ref()
        .and_then(|o| o.get("params"))
        .and_then(unwrap_json_object);
    let nested_topic = inner_params
        .as_ref()
        .and_then(|p| {
            p.get("topic")
                .or_else(|| p.get("groupTopic"))
                .or_else(|| p.get("data"))
                .and_then(unwrap_json_object)
        })
        .or_else(|| {
            obj.as_ref().and_then(|o| {
                o.get("topic")
                    .or_else(|| o.get("groupTopic"))
                    .or_else(|| o.get("data"))
                    .and_then(unwrap_json_object)
            })
        });

    if !explicit {
        let action_is_reminder = outer_action
            .is_some_and(|s| s.to_ascii_lowercase().contains("reminder"))
            || [obj.as_ref(), inner_params.as_ref(), nested_topic.as_ref()]
                .into_iter()
                .flatten()
                .filter_map(|v| pick_str(v, &["action", "msgAction", "type"]))
                .any(|s| s.to_ascii_lowercase().contains("reminder"));
        let thumb_is_reminder = [obj.as_ref(), inner_params.as_ref(), nested_topic.as_ref()]
            .into_iter()
            .flatten()
            .filter_map(|v| pick_str(v, &["thumb", "href", "oriUrl"]))
            .any(|u| is_reminder_thumb_url(&u));
        let clock_card = obj.as_ref().is_some_and(|o| {
            pick_str(o, &["title"]).is_some_and(|t| t.trim_start().starts_with('⏰'))
                && (o.get("description").is_some() || o.get("thumb").is_some())
        });
        let looks_like_reminder = action_is_reminder
            || thumb_is_reminder
            || clock_card
            || obj.as_ref().is_some_and(|o| {
                o.get("reminderId").is_some()
                    || o.get("eventId").is_some()
                    || o.get("repeatMode").is_some()
                    || ((o.get("startTime").is_some() || o.get("remindTime").is_some())
                        && (o.get("title").is_some() || inner_params.is_some()))
            })
            || inner_params.as_ref().is_some_and(|p| {
                p.get("reminderId").is_some()
                    || p.get("eventId").is_some()
                    || ((p.get("startTime").is_some() || p.get("remindTime").is_some())
                        && p.get("title").is_some())
            })
            || nested_topic.as_ref().is_some_and(|t| {
                t.get("reminderId").is_some() || t.get("eventId").is_some()
            });
        if !looks_like_reminder {
            return None;
        }
    }

    let find_str = |keys: &[&str]| -> Option<String> {
        nested_topic
            .as_ref()
            .and_then(|t| pick_str(t, keys))
            .or_else(|| inner_params.as_ref().and_then(|p| pick_str(p, keys)))
            .or_else(|| obj.as_ref().and_then(|o| pick_str(o, keys)))
    };
    let find_i64 = |keys: &[&str]| -> Option<i64> {
        for key in keys {
            for src in [nested_topic.as_ref(), inner_params.as_ref(), obj.as_ref()]
                .into_iter()
                .flatten()
            {
                if let Some(val) = src.get(*key) {
                    if let Some(n) = val.as_i64().or_else(|| val.as_str()?.trim().parse().ok()) {
                        return Some(n);
                    }
                }
            }
        }
        None
    };

    let raw_title = find_str(&["title", "topic", "content", "msg", "description"])
        .filter(|s| !(s.trim_start().starts_with('{') && s.trim_end().ends_with('}')))
        .unwrap_or_else(|| "Nhắc hẹn".to_string());
    let cleaned_title = raw_title
        .trim()
        .trim_start_matches('⏰')
        .trim()
        .to_string();
    let title = if cleaned_title.is_empty() {
        "Nhắc hẹn".to_string()
    } else {
        cleaned_title
    };
    let schedule_text = find_str(&["description", "desc", "subTitle"])
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != &title && s != &raw_title)
        .unwrap_or_default();
    let start_time = find_i64(&["startTime", "remindTime", "time", "triggerTime"])
        .map(normalize_ts_ms)
        .unwrap_or(0);
    let repeat = find_i64(&["repeat", "repeatMode"]).unwrap_or(0) as i32;
    let reminder_id = find_str(&[
        "eventId",
        "event_id",
        "reminderId",
        "reminder_id",
        "topicId",
        "topic_id",
    ])
    .or_else(|| find_str(&["id"]))
    .unwrap_or_default();
    Some((title, start_time, repeat, reminder_id, schedule_text))
}

fn collect_poll_nodes_inner(obj: &Value, depth: u8, out: &mut Vec<Value>) {
    if depth > 0 {
        for key in [
            "pollDetail",
            "poll_detail",
            "pollInfo",
            "poll",
            "topic",
            "params",
            "extra",
            "data",
        ] {
            if let Some(child) = obj.get(key).and_then(unwrap_json_object) {
                collect_poll_nodes_inner(&child, depth - 1, out);
            }
        }
    }
    out.push(obj.clone());
}

fn collect_poll_nodes(v: &Value) -> Vec<Value> {
    let mut out = Vec::new();
    if let Some(root) = unwrap_json_object(v) {
        collect_poll_nodes_inner(&root, 3, &mut out);
    }
    out
}

pub fn is_poll_update_activity_text(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    const UPDATE_PATTERNS: &[&str] = &[
        "đã tham gia bình chọn",
        "da tham gia binh chon",
        "tham gia cuộc bình chọn",
        "tham gia cuoc binh chon",
        "đổi lựa chọn trong cuộc bình chọn",
        "doi lua chon trong cuoc binh chon",
        "đã bình chọn",
        "da binh chon",
        "bình chọn đã kết thúc",
        "binh chon da ket thuc",
        "kết thúc bình chọn",
        "ket thuc binh chon",
        "đã khóa bình chọn",
        "da khoa binh chon",
        "khóa bình chọn",
        "khoa binh chon",
        "đã đóng bình chọn",
        "da dong binh chon",
        "đóng bình chọn",
        "dong binh chon",
        "thêm phương án",
        "them phuong an",
        "thêm lựa chọn",
        "them lua chon",
        "cập nhật bình chọn",
        "cap nhat binh chon",
        "voted in the poll",
        "changed vote in the poll",
        "closed the poll",
        "voted",
        "poll ended",
        "poll closed",
        "poll locked",
        "added an option",
        "added option",
        "updated the poll",
        "updated poll",
    ];
    UPDATE_PATTERNS.iter().any(|pat| lower.contains(pat))
}

fn is_poll_creation_banner_text(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    const CREATION_PATTERNS: &[&str] = &[
        "đã tạo bình chọn",
        "da tao binh chon",
        "tạo cuộc bình chọn mới",
        "tao cuoc binh chon moi",
        "tạo bình chọn mới",
        "tao binh chon moi",
        "created a new poll",
        "created a poll",
        "created poll",
    ];
    CREATION_PATTERNS.iter().any(|pat| lower.contains(pat))
}

pub fn is_poll_activity_text(raw: &str) -> bool {
    is_poll_update_activity_text(raw) || is_poll_creation_banner_text(raw)
}

fn is_poll_closing_text(raw: &str) -> bool {
    let lower = raw.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    const CLOSE_PATTERNS: &[&str] = &[
        "bình chọn đã kết thúc",
        "binh chon da ket thuc",
        "kết thúc bình chọn",
        "ket thuc binh chon",
        "đã khóa bình chọn",
        "da khoa binh chon",
        "khóa bình chọn",
        "khoa binh chon",
        "đã đóng bình chọn",
        "da dong binh chon",
        "đóng bình chọn",
        "dong binh chon",
        "closed the poll",
        "poll ended",
        "poll closed",
        "poll locked",
    ];
    CLOSE_PATTERNS.iter().any(|pat| lower.contains(pat))
}

fn parse_json_i64(val: &Value) -> Option<i64> {
    val.as_i64()
        .or_else(|| val.as_u64().and_then(|u| i64::try_from(u).ok()))
        .or_else(|| val.as_str()?.trim().parse::<i64>().ok())
}

pub fn parse_poll_value(v: &Value, fallback_poll_id: i64) -> Option<PollDto> {
    let nodes = collect_poll_nodes(v);
    if nodes.is_empty() {
        return None;
    }

    let read_i64 = |keys: &[&str]| -> Option<i64> {
        for key in keys {
            for node in &nodes {
                if let Some(val) = node.get(*key) {
                    if let Some(n) = parse_json_i64(val) {
                        return Some(n);
                    }
                }
            }
        }
        None
    };
    let read_pos_i64 = |keys: &[&str]| -> Option<i64> {
        for key in keys {
            for node in &nodes {
                if let Some(val) = node.get(*key) {
                    if let Some(n) = parse_json_i64(val).filter(|&x| x > 0) {
                        return Some(n);
                    }
                }
            }
        }
        None
    };
    let read_bool = |keys: &[&str]| -> bool {
        for key in keys {
            for node in &nodes {
                if let Some(val) = node.get(*key) {
                    if !val.is_null() {
                        return value_as_bool_flag(val);
                    }
                }
            }
        }
        false
    };
    let read_question = || -> Option<String> {
        for key in ["question", "title", "content"] {
            for node in &nodes {
                if let Some(s) = pick_str(node, &[key]) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty()
                        && !(trimmed.starts_with('{') && trimmed.ends_with('}'))
                        && !(trimmed.starts_with('[') && trimmed.ends_with(']'))
                        && !is_poll_activity_text(trimmed)
                    {
                        return Some(trimmed.to_string());
                    }
                }
            }
        }
        None
    };

    let poll_id = read_pos_i64(&["poll_id", "pollId"])
        .or_else(|| read_pos_i64(&["topicId", "topic_id", "id"]))
        .unwrap_or_else(|| fallback_poll_id.max(0));
    let question = read_question().unwrap_or_else(|| "Bình chọn".to_string());

    let mut raw_options: Vec<Value> = Vec::new();
    for node in &nodes {
        if let Some(opts) = node.get("options").and_then(|o| match o {
            Value::Array(arr) => Some(arr.clone()),
            Value::String(s) => serde_json::from_str::<Vec<Value>>(s.trim()).ok(),
            _ => None,
        }) {
            if !opts.is_empty() {
                raw_options = opts;
                break;
            }
        }
    }

    let mut options = Vec::new();
    for (idx, item) in raw_options.into_iter().enumerate() {
        match item {
            Value::String(label) => {
                let clean = label.trim();
                if !clean.is_empty() {
                    options.push(PollOptionDto {
                        id: (idx + 1) as i64,
                        content: clean.to_string(),
                        votes: 0,
                        voted: false,
                        voters: Vec::new(),
                    });
                }
            }
            Value::Object(ref o) => {
                let id = o
                    .get("option_id")
                    .or_else(|| o.get("optionId"))
                    .or_else(|| o.get("id"))
                    .and_then(parse_json_i64)
                    .unwrap_or((idx + 1) as i64);
                let content = pick_str(&item, &["content", "title", "label", "name"])
                    .unwrap_or_else(|| format!("Lựa chọn {}", idx + 1));
                let explicit_votes = [
                    "total_vote",
                    "totalVote",
                    "vote_count",
                    "voteCount",
                    "votes",
                ]
                .iter()
                .find_map(|k| {
                    o.get(*k).and_then(|x| {
                        x.as_u64()
                            .or_else(|| x.as_i64().filter(|n| *n >= 0).map(|n| n as u64))
                            .or_else(|| x.as_str()?.trim().parse::<u64>().ok())
                            .or_else(|| x.as_array().map(|a| a.len() as u64))
                    })
                });
                let voters: Vec<String> = o
                    .get("voters")
                    .map(unwrap_json_value)
                    .and_then(|v| {
                        v.as_array().map(|arr| {
                            let mut ids = Vec::new();
                            for entry in arr {
                                let raw = match entry {
                                    Value::String(s) => Some(s.clone()),
                                    Value::Number(n) => Some(n.to_string()),
                                    Value::Object(_) => {
                                        pick_str(entry, &["uid", "userId", "id", "voterId"])
                                    }
                                    _ => None,
                                };
                                if let Some(uid_raw) = raw {
                                    let clean = clean_bare_uid(&uid_raw);
                                    if !clean.is_empty()
                                        && clean != "0"
                                        && !ids.iter().any(|x| x == &clean)
                                    {
                                        ids.push(clean);
                                    }
                                }
                            }
                            ids
                        })
                    })
                    .unwrap_or_default();
                let voters_count = voters.len() as u64;
                let votes = explicit_votes.unwrap_or(0).max(voters_count) as u32;
                let voted = o
                    .get("voted")
                    .or_else(|| o.get("is_voted"))
                    .or_else(|| o.get("isVoted"))
                    .map(value_as_bool_flag)
                    .unwrap_or(false);
                options.push(PollOptionDto {
                    id,
                    content,
                    votes,
                    voted,
                    voters,
                });
            }
            _ => {}
        }
    }

    if poll_id == 0 && options.is_empty() && question == "Bình chọn" {
        return None;
    }

    let expired_time = read_i64(&[
        "expired_time",
        "expiredTime",
        "expiried_time",
        "expired_at",
        "expiredAt",
    ])
    .filter(|&t| t > 0)
    .map(normalize_ts_ms)
    .unwrap_or(0);
    let status = read_i64(&["status"]);
    let now_ms = chrono::Utc::now().timestamp_millis();
    let is_expired = expired_time > 0 && expired_time < now_ms;
    let closed = read_bool(&["closed", "is_closed", "isClosed", "is_locked", "isLocked"])
        || status == Some(2)
        || is_expired;

    Some(PollDto {
        poll_id,
        question,
        options,
        allow_multi: read_bool(&[
            "allow_multi_choices",
            "allowMultiChoices",
            "allow_multi",
            "allowMulti",
        ]),
        allow_add_option: read_bool(&[
            "allow_add_new_option",
            "allowAddNewOption",
            "allow_add_option",
            "allowAddOption",
        ]),
        is_anonymous: read_bool(&["is_anonymous", "isAnonymous"]),
        expired_time,
        closed,
    })
}

fn extract_poll_meta(
    raw: Option<&Value>,
    msg_type: &str,
    outer_action: Option<&str>,
) -> Option<PollDto> {
    let lower_type = msg_type.to_ascii_lowercase();
    let explicit_type = lower_type.contains("poll");
    let obj = raw.and_then(unwrap_json_object);
    let nodes = obj.as_ref().map(collect_poll_nodes).unwrap_or_default();

    let action_is_poll = outer_action.is_some_and(|a| a.to_ascii_lowercase().contains("poll"))
        || nodes.iter().any(|node| {
            pick_str(
                node,
                &["action", "msgAction", "subType", "type", "board_type", "boardType"],
            )
            .is_some_and(|s| s.to_ascii_lowercase().contains("poll"))
        });

    let is_actionlist = lower_type.contains("msginfo.actionlist")
        || outer_action.is_some_and(|a| a.to_ascii_lowercase().contains("msginfo.actionlist"))
        || nodes.iter().any(|node| {
            pick_str(node, &["action", "msgAction"])
                .is_some_and(|s| s.to_ascii_lowercase().contains("msginfo.actionlist"))
        });

    let explicit = explicit_type || action_is_poll;
    if !explicit {
        let looks_like_poll = nodes.iter().any(|node| {
            node.get("poll_id").is_some()
                || node.get("pollId").is_some()
                || node.get("pollDetail").is_some()
                || node.get("poll_detail").is_some()
                || node.get("pollInfo").is_some()
                || (node.get("question").is_some() && node.get("options").is_some())
                || (is_actionlist
                    && node.get("options").is_some()
                    && (node.get("title").is_some() || node.get("id").is_some()))
        });
        if !looks_like_poll {
            return None;
        }
    }

    obj.as_ref().and_then(|o| parse_poll_value(o, 0))
}

fn is_poll_creation_action_token(tok: &str) -> bool {
    matches!(
        tok,
        "new_poll"
            | "create_poll"
            | "poll_create"
            | "poll.create"
            | "group.poll.create"
            | "chat.poll.create"
            | "newpoll"
            | "createpoll"
    ) || tok.contains("new_poll")
        || tok.contains("create_poll")
        || tok.contains("poll_create")
        || tok.contains("poll.create")
}

fn is_explicit_poll_update_action_token(tok: &str, has_poll_context: bool) -> bool {
    const EXPLICIT_TOKENS: &[&str] = &[
        "vote_poll",
        "poll_vote",
        "poll.vote",
        "votepoll",
        "update_poll",
        "poll_update",
        "poll.update",
        "updatepoll",
        "end_poll",
        "poll_end",
        "poll.end",
        "endpoll",
        "close_poll",
        "poll_close",
        "poll.close",
        "closepoll",
        "lock_poll",
        "poll_lock",
        "poll.lock",
        "lockpoll",
        "add_option",
        "add_poll_option",
        "poll_add_option",
        "poll.add_option",
        "addoption",
    ];
    if EXPLICIT_TOKENS.iter().any(|p| tok.contains(p)) {
        return true;
    }
    has_poll_context
        && (tok.contains("vote")
            || matches!(
                tok,
                "update" | "end" | "close" | "lock" | "add_opt" | "new_option"
            ))
}

fn is_poll_closing_action_token(tok: &str) -> bool {
    const CLOSE_TOKENS: &[&str] = &[
        "end_poll",
        "poll_end",
        "poll.end",
        "endpoll",
        "close_poll",
        "poll_close",
        "poll.close",
        "closepoll",
        "lock_poll",
        "poll_lock",
        "poll.lock",
        "lockpoll",
    ];
    CLOSE_TOKENS.iter().any(|p| tok.contains(p)) || matches!(tok, "end" | "close" | "lock")
}

pub(crate) fn extract_poll_activity_update(
    item: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
) -> Option<(String, Option<i64>)> {
    let raw_content = item
        .get("content")
        .or_else(|| item.get("message").and_then(|m| m.get("content")))
        .or_else(|| item.get("message"))
        .or_else(|| item.get("msg"));
    let content_obj = raw_content.and_then(unwrap_json_object);
    let nodes = content_obj
        .as_ref()
        .map(collect_poll_nodes)
        .unwrap_or_default();

    let mut action_tokens: Vec<String> = Vec::new();
    for key in [
        "msgType",
        "type",
        "action",
        "msgAction",
        "act_type",
        "act",
        "subType",
        "eventType",
    ] {
        if let Some(s) = pick_str(item, &[key]) {
            action_tokens.push(s.to_ascii_lowercase());
        }
    }
    for node in &nodes {
        for key in [
            "action",
            "msgAction",
            "act_type",
            "act",
            "subType",
            "msgType",
            "type",
            "board_type",
            "boardType",
            "eventType",
        ] {
            if let Some(s) = pick_str(node, &[key]) {
                action_tokens.push(s.to_ascii_lowercase());
            }
        }
    }

    if action_tokens.iter().any(|t| is_poll_creation_action_token(t)) {
        return None;
    }

    let lower_msg_type = normalize_msg_type(item).to_ascii_lowercase();
    let has_poll_field = item.get("poll_id").is_some()
        || item.get("pollId").is_some()
        || nodes.iter().any(|node| {
            node.get("poll_id").is_some()
                || node.get("pollId").is_some()
                || node.get("pollDetail").is_some()
                || node.get("poll_detail").is_some()
                || node.get("pollInfo").is_some()
        });
    let has_poll_token = action_tokens.iter().any(|t| t.contains("poll"));
    let has_poll_context = has_poll_field || has_poll_token;

    let is_action_envelope = lower_msg_type.contains("group.action")
        || lower_msg_type.contains("actionlist")
        || action_tokens
            .iter()
            .any(|t| t.contains("msginfo.actionlist") || t.contains("group.action"));
    let is_group_action_or_poll_envelope =
        has_poll_context || is_action_envelope || lower_msg_type.starts_with("group.");

    let has_poll_update_action = action_tokens
        .iter()
        .any(|t| is_explicit_poll_update_action_token(t, has_poll_context));

    let mut notice_texts: Vec<String> = Vec::new();
    if let Some(Value::String(s)) = raw_content {
        let trimmed = s.trim();
        if !trimmed.is_empty() && !(trimmed.starts_with('{') && trimmed.ends_with('}')) {
            notice_texts.push(trimmed.to_string());
        }
    }
    for node in &nodes {
        for key in ["title", "description", "msg", "text"] {
            if let Some(s) = pick_str(node, &[key]) {
                let trimmed = s.trim();
                if !trimmed.is_empty() && !(trimmed.starts_with('{') && trimmed.ends_with('}')) {
                    notice_texts.push(trimmed.to_string());
                }
            }
        }
    }

    let has_poll_update_text = notice_texts.iter().any(|t| is_poll_update_activity_text(t));
    let has_creation_text = notice_texts.iter().any(|t| is_poll_creation_banner_text(t));

    let parsed_poll = content_obj.as_ref().and_then(|o| parse_poll_value(o, 0));
    let has_creation_payload = parsed_poll.as_ref().is_some_and(|p| {
        !p.options.is_empty()
            || (!p.question.trim().is_empty()
                && p.question != "Bình chọn"
                && !is_poll_activity_text(&p.question))
    });

    let is_poll_activity = has_poll_update_action
        || (is_group_action_or_poll_envelope && has_poll_update_text && !has_creation_text)
        || (is_action_envelope
            && has_poll_context
            && !has_creation_text
            && !has_creation_payload);

    if !is_poll_activity {
        return None;
    }

    let gid_keys = [
        "grid",
        "groupId",
        "group_id",
        "idTo",
        "toid",
        "toId",
        "threadId",
        "conversId",
    ];
    let thread_id = extract_thread_id(item, in_group_bucket, my_uid, send2me_id)
        .map(|(t, _)| t)
        .or_else(|| {
            nodes
                .iter()
                .find_map(|n| pick_str(n, &gid_keys))
                .map(|raw| clean_group_id(&raw).to_string())
        })
        .filter(|t| !t.is_empty() && t != "0")?;

    let poll_id = ["poll_id", "pollId"]
        .iter()
        .find_map(|key| {
            nodes
                .iter()
                .chain(std::iter::once(item))
                .find_map(|n| n.get(*key).and_then(parse_json_i64))
                .filter(|&id| id > 0)
        })
        .or_else(|| {
            ["topicId", "topic_id", "id"].iter().find_map(|key| {
                nodes
                    .iter()
                    .find_map(|n| n.get(*key).and_then(parse_json_i64))
                    .filter(|&id| id > 0 && id.to_string() != thread_id)
            })
        });

    Some((thread_id, poll_id))
}

pub(crate) fn extract_poll_activity_dto(item: &Value, known_poll_id: Option<i64>) -> Option<PollDto> {
    let raw_content = item
        .get("content")
        .or_else(|| item.get("message").and_then(|m| m.get("content")))
        .or_else(|| item.get("message"))
        .or_else(|| item.get("msg"));
    let content_obj = raw_content.and_then(unwrap_json_object);
    let nodes = content_obj
        .as_ref()
        .map(collect_poll_nodes)
        .unwrap_or_default();

    let mut is_closing = ["msgType", "type", "action", "msgAction", "act_type", "act", "subType"]
        .iter()
        .filter_map(|k| pick_str(item, &[k]))
        .any(|s| is_poll_closing_action_token(&s.to_ascii_lowercase()))
        || nodes.iter().any(|node| {
            ["action", "msgAction", "act_type", "act", "subType", "msgType", "type"]
                .iter()
                .filter_map(|k| pick_str(node, &[k]))
                .any(|s| is_poll_closing_action_token(&s.to_ascii_lowercase()))
        });
    if !is_closing {
        if let Some(Value::String(s)) = raw_content {
            if is_poll_closing_text(s) {
                is_closing = true;
            }
        }
    }
    if !is_closing {
        is_closing = nodes.iter().any(|node| {
            ["title", "description", "msg", "text"]
                .iter()
                .filter_map(|k| pick_str(node, &[k]))
                .any(|s| is_poll_closing_text(&s))
        });
    }

    let fallback_id = known_poll_id.unwrap_or(0).max(0);
    let mut dto = content_obj
        .as_ref()
        .and_then(|o| parse_poll_value(o, fallback_id))
        .or_else(|| {
            if fallback_id > 0 && is_closing {
                Some(PollDto {
                    poll_id: fallback_id,
                    question: "Bình chọn".to_string(),
                    options: Vec::new(),
                    allow_multi: false,
                    allow_add_option: false,
                    is_anonymous: false,
                    expired_time: 0,
                    closed: true,
                })
            } else {
                None
            }
        })?;
    if is_closing {
        dto.closed = true;
    }
    if dto.poll_id <= 0 {
        return None;
    }
    Some(dto)
}

fn normalize_msg_type(it: &Value) -> String {
    pick_str(it, &["msgType", "type", "cmd"]).unwrap_or_else(|| "chat.text".to_string())
}

pub fn extract_content_text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed == "sendBubbleMessage" {
                return None;
            }
            if trimmed.starts_with('{') && trimmed.ends_with('}') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    return extract_content_text(&parsed);
                }
            }
            Some(s.clone())
        }
        Value::Object(_) => {
            if v.get("action")
                .and_then(Value::as_str)
                .is_some_and(|a| a.trim().eq_ignore_ascii_case("rtf"))
            {
                if let Some(title) = v
                    .get("title")
                    .and_then(Value::as_str)
                    .filter(|s| !s.trim().is_empty())
                {
                    return Some(title.to_string());
                }
            }
            if let Some(s) = pick_str(
                v,
                &[
                    "description",
                    "caption",
                    "text",
                    "msg",
                    "title",
                    "content",
                    "message",
                    "body",
                    "question",
                    "topic",
                    "address",
                    "contactName",
                    "mediaTitle",
                ],
            ) {
                if s.starts_with('{') && s.ends_with('}') {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&s) {
                        return extract_content_text(&parsed);
                    }
                }
                return Some(s);
            }
            if let Some(params) = v.get("params") {
                if let Some(inner) = extract_content_text(params) {
                    return Some(inner);
                }
            }
            None
        }
        _ => None,
    }
}

fn extract_sticker_info(v: &Value) -> Option<(u64, u64, u32)> {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') && trimmed.ends_with('}') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    return extract_sticker_info(&parsed);
                }
            }
            None
        }
        Value::Object(o) => {
            let parse_u64 = |val: &Value| -> Option<u64> {
                match val {
                    Value::Number(n) => n.as_u64(),
                    Value::String(s) => s.trim().parse::<u64>().ok(),
                    _ => None,
                }
            };
            let cat_id = o.get("catId").or_else(|| o.get("cateId")).and_then(parse_u64);
            let stk_id = o.get("stickerId").or_else(|| o.get("id")).and_then(parse_u64);
            let stk_type = o
                .get("type")
                .and_then(parse_u64)
                .map(|t| t as u32)
                .unwrap_or(7);
            if let Some(sid) = stk_id {
                if sid > 0
                    && (cat_id.is_some()
                        || o.contains_key("stickerId")
                        || o.contains_key("catId")
                        || o.contains_key("cateId"))
                {
                    return Some((sid, cat_id.unwrap_or(0), stk_type));
                }
            }
            None
        }
        _ => None,
    }
}

pub fn sticker_image_url(sid: u64, cate_id: u64) -> Option<String> {
    if sid == 0 {
        return None;
    }
    if cate_id == 0 && (1..=30).contains(&sid) {
        Some(format!(
            "https://stc-chat.zdn.vn/images/stickers/default/thumb/{sid}.png"
        ))
    } else {
        Some(format!(
            "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid={sid}&size=130"
        ))
    }
}

fn is_link_or_card_msg_type(msg_type: &str) -> bool {
    let mt = msg_type.trim().to_ascii_lowercase();
    matches!(
        mt.as_str(),
        "chat.link"
            | "chat.link.new"
            | "link"
            | "link.preview"
            | "38"
            | "40"
            | "share.link"
            | "chat.url"
            | "share.url"
            | "url"
            | "chat.web"
            | "chat.location"
            | "chat.location.new"
            | "17"
            | "43"
            | "chat.recommended"
            | "recommended"
            | "chat.ecard"
    ) || mt.ends_with(".link")
        || mt.ends_with(".url")
}

fn has_direct_media_extension(url: &str) -> bool {
    let path = url
        .split(['?', '#'])
        .next()
        .unwrap_or(url)
        .to_ascii_lowercase();
    [
        ".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".avif", ".mp4", ".mov", ".webm",
        ".mkv", ".aac", ".m4a", ".mp3", ".ogg", ".opus", ".wav", ".amr",
    ]
    .iter()
    .any(|ext| path.ends_with(ext))
}

fn content_looks_like_external_web_link(
    raw_content: Option<&Value>,
    outer_item: Option<&Value>,
    msg_type: &str,
) -> bool {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.contains("sticker")
        || mt.contains("voice")
        || mt.contains("video")
        || mt.contains("file")
        || mt.contains("gif")
        || mt.contains("undo")
        || mt.contains("poll")
        || mt.contains("reminder")
        || mt.contains("call")
        || mt.contains("doodle")
        || mt == "chat.delete.everyone"
        || matches!(
            mt.as_str(),
            "3" | "4" | "5" | "7" | "18" | "19" | "20" | "31" | "35" | "36" | "37" | "44" | "45"
                | "46" | "49" | "-27"
        )
    {
        return false;
    }
    let Some(obj) = raw_content.and_then(unwrap_json_object) else {
        return false;
    };
    let params_val = obj.get("params").and_then(unwrap_json_object);
    const EXPLICIT_MEDIA_KEYS: &[&str] = &[
        "oriUrl",
        "hdUrl",
        "normalUrl",
        "fileUrl",
        "videoUrl",
        "voiceUrl",
        "stickerUrl",
    ];
    let has_explicit_media = EXPLICIT_MEDIA_KEYS.iter().any(|key| {
        pick_str(&obj, &[*key])
            .or_else(|| params_val.as_ref().and_then(|p| pick_str(p, &[*key])))
            .is_some()
    });
    if has_explicit_media {
        return false;
    }
    let Some(link_url) = extract_link_href(raw_content, outer_item) else {
        return false;
    };
    if crate::session::normalize_allowed_gif_url(&link_url).is_ok()
        || is_zalo_qr_or_contact_url(&link_url)
    {
        return false;
    }
    let is_photo_hint = mt.contains("photo") || mt == "2" || mt == "32";
    !(is_photo_hint && has_direct_media_extension(&link_url))
}

fn normalize_external_link_url(candidate: &str) -> Option<String> {
    let cleaned = candidate.trim().replace(r"\/", "/");
    if cleaned.is_empty() || cleaned.chars().any(char::is_whitespace) {
        return None;
    }
    let with_scheme = if cleaned.starts_with("//") {
        format!("https:{cleaned}")
    } else if cleaned.contains("://") {
        cleaned.clone()
    } else {
        let lower = cleaned.to_ascii_lowercase();
        if let Some(colon_idx) = lower.find(':') {
            let prefix = &lower[..colon_idx];
            if !prefix.contains('/') && !prefix.contains('.') {
                return None;
            }
        }
        let host_part = cleaned.split('/').next().unwrap_or("");
        let host_only = host_part.split(':').next().unwrap_or("");
        let mut labels = host_only.split('.');
        let first = labels.next().unwrap_or("");
        let last = host_only.rsplit('.').next().unwrap_or("");
        if first.is_empty()
            || !host_only.contains('.')
            || last.len() < 2
            || !last.chars().all(|c| c.is_ascii_alphabetic())
            || !host_only
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-')
        {
            return None;
        }
        format!("https://{cleaned}")
    };
    let parsed = reqwest::Url::parse(&with_scheme).ok()?;
    let host = parsed.host_str()?;
    if matches!(parsed.scheme(), "http" | "https") && host.contains('.') {
        Some(with_scheme)
    } else {
        None
    }
}

fn pick_link_url_from_obj(obj: &Value) -> Option<String> {
    const LINK_KEYS: &[&str] = &[
        "href",
        "url",
        "link",
        "originUrl",
        "originalUrl",
        "redirectUrl",
        "webUrl",
        "targetUrl",
        "src",
    ];
    for key in LINK_KEYS {
        if let Some(raw_val) = obj.get(*key).and_then(|v| v.as_str()) {
            if let Some(normalized) = normalize_external_link_url(raw_val) {
                return Some(normalized);
            }
        }
    }
    None
}

fn is_zalo_cdn_or_direct_media_asset(url: &str) -> bool {
    crate::session::normalize_allowed_gif_url(url).is_ok() || has_direct_media_extension(url)
}

fn extract_link_href(raw: Option<&Value>, outer_item: Option<&Value>) -> Option<String> {
    if let Some(obj) = raw.and_then(unwrap_json_object) {
        if let Some(u) = pick_link_url_from_obj(&obj) {
            return Some(u);
        }
        if let Some(params_val) = obj.get("params").and_then(unwrap_json_object) {
            if let Some(u) = pick_link_url_from_obj(&params_val) {
                return Some(u);
            }
            if let Some(media_val) = params_val.get("media") {
                if let Some(media_obj) = unwrap_json_object(media_val) {
                    if let Some(u) = pick_link_url_from_obj(&media_obj) {
                        if !is_zalo_cdn_or_direct_media_asset(&u) {
                            return Some(u);
                        }
                    }
                } else if let Some(media_str) = media_val.as_str() {
                    if let Some(u) = normalize_external_link_url(media_str) {
                        if !is_zalo_cdn_or_direct_media_asset(&u) {
                            return Some(u);
                        }
                    }
                }
            }
            if let Some(data_val) = params_val.get("data").and_then(unwrap_json_object) {
                if let Some(u) = pick_link_url_from_obj(&data_val) {
                    return Some(u);
                }
            }
        }
        if let Some(data_val) = obj.get("data").and_then(unwrap_json_object) {
            if let Some(u) = pick_link_url_from_obj(&data_val) {
                return Some(u);
            }
        }
        for list_key in ["child", "children", "items"] {
            if let Some(arr) = obj.get(list_key).map(unwrap_json_value) {
                if let Some(items) = arr.as_array() {
                    for child in items.iter().take(3) {
                        if let Some(child_obj) = unwrap_json_object(child) {
                            if let Some(u) = pick_link_url_from_obj(&child_obj) {
                                return Some(u);
                            }
                        }
                    }
                }
            }
        }
    }
    if let Some(outer) = outer_item {
        if let Some(u) = pick_link_url_from_obj(outer) {
            return Some(u);
        }
        if let Some(outer_params) = outer.get("params").and_then(unwrap_json_object) {
            if let Some(u) = pick_link_url_from_obj(&outer_params) {
                return Some(u);
            }
            if let Some(media_obj) = outer_params.get("media").and_then(unwrap_json_object) {
                if let Some(u) = pick_link_url_from_obj(&media_obj) {
                    if !is_zalo_cdn_or_direct_media_asset(&u) {
                        return Some(u);
                    }
                }
            }
        }
    }
    if let Some(obj) = raw.and_then(unwrap_json_object) {
        if let Some(title_raw) = obj.get("title").and_then(|v| v.as_str()).map(str::trim) {
            let lower = title_raw.to_ascii_lowercase();
            if (lower.starts_with("http://") || lower.starts_with("https://"))
                && !title_raw.chars().any(char::is_whitespace)
            {
                if let Some(u) = normalize_external_link_url(title_raw) {
                    if crate::session::normalize_allowed_media_url(&u).is_err() {
                        return Some(u);
                    }
                }
            }
        }
    }
    None
}

fn is_explicit_file_msg_type(msg_type: &str) -> bool {
    let mt = msg_type.trim().to_ascii_lowercase();
    matches!(
        mt.as_str(),
        "chat.file" | "share.file" | "group.file" | "file" | "19" | "22" | "46"
    ) || mt.contains(".file")
}

fn append_file_ext_if_missing(name: String, ext_opt: Option<&str>) -> String {
    let Some(raw_ext) = ext_opt.map(str::trim).map(|s| s.trim_start_matches('.')) else {
        return name;
    };
    if raw_ext.is_empty()
        || raw_ext.len() > 12
        || !raw_ext.chars().all(|c| c.is_ascii_alphanumeric())
    {
        return name;
    }
    let suffix = format!(".{}", raw_ext.to_ascii_lowercase());
    if name.to_ascii_lowercase().ends_with(&suffix) {
        name
    } else {
        format!("{name}.{raw_ext}")
    }
}

fn extract_attachment(
    v: &Value,
    outer_it: Option<&Value>,
    msg_type: &str,
) -> (Option<String>, Option<String>) {
    let o_opt = unwrap_json_object(v);
    let params_val = o_opt
        .as_ref()
        .and_then(|o| o.get("params"))
        .and_then(unwrap_json_object);
    let outer_params = outer_it
        .and_then(|it| it.get("params"))
        .and_then(unwrap_json_object);
    let pick_any = |key: &str| -> Option<String> {
        o_opt
            .as_ref()
            .and_then(|o| pick_str(o, &[key]))
            .or_else(|| params_val.as_ref().and_then(|p| pick_str(p, &[key])))
            .or_else(|| outer_it.and_then(|it| pick_str(it, &[key])))
            .or_else(|| outer_params.as_ref().and_then(|p| pick_str(p, &[key])))
    };

    let is_link_or_card = is_link_or_card_msg_type(msg_type);
    let is_explicit_file = is_explicit_file_msg_type(msg_type);
    let href = if is_link_or_card {
        ["thumb", "thumbUrl"].iter().find_map(|key| {
            pick_any(key)
                .and_then(|u| crate::session::normalize_allowed_media_url(&u).ok())
                .map(|u| u.to_string())
        })
    } else if is_explicit_file {
        const FILE_URL_PRIORITY: &[&str] = &[
            "fileUrl",
            "file_url",
            "downloadUrl",
            "download_url",
            "href",
            "oriUrl",
            "hdUrl",
            "normalUrl",
            "url",
            "srcUrl",
            "src_url",
            "src",
        ];
        FILE_URL_PRIORITY.iter().find_map(|key| {
            pick_any(key)
                .map(|u| normalize_media_url(&u))
                .filter(|u| !u.is_empty())
        })
    } else {
        const URL_PRIORITY: &[&str] = &[
            "oriUrl",
            "hdUrl",
            "gifUrl",
            "gif_url",
            "fileUrl",
            "file_url",
            "downloadUrl",
            "download_url",
            "href",
            "normalUrl",
            "url",
            "srcUrl",
            "src_url",
            "src",
            "thumb",
            "stickerUrl",
        ];
        URL_PRIORITY.iter().find_map(|key| {
            pick_any(key)
                .map(|u| normalize_media_url(&u))
                .filter(|u| !u.is_empty())
        })
    };

    if is_link_or_card && href.is_none() {
        return (None, None);
    }

    let mut title = o_opt
        .as_ref()
        .and_then(|o| pick_str(o, &["fileName", "name", "title"]))
        .or_else(|| {
            params_val
                .as_ref()
                .and_then(|p| pick_str(p, &["fileName", "name", "mediaTitle", "title"]))
        })
        .or_else(|| outer_it.and_then(|it| pick_str(it, &["fileName", "title"])))
        .or_else(|| {
            outer_params
                .as_ref()
                .and_then(|p| pick_str(p, &["fileName", "mediaTitle"]))
        });

    if let Some(t) = title.take() {
        let file_ext = params_val
            .as_ref()
            .and_then(|p| pick_str(p, &["fileExt", "file_ext", "ext"]))
            .or_else(|| {
                o_opt
                    .as_ref()
                    .and_then(|o| pick_str(o, &["fileExt", "file_ext", "ext"]))
            })
            .or_else(|| {
                outer_params
                    .as_ref()
                    .and_then(|p| pick_str(p, &["fileExt", "file_ext", "ext"]))
            });
        title = Some(if is_explicit_file {
            append_file_ext_if_missing(t, file_ext.as_deref())
        } else {
            t
        });
    }

    if title.is_none() && (msg_type.contains("photo") || msg_type == "2" || msg_type == "32") {
        title = Some("image.jpg".to_string());
    }
    (href, title)
}

pub fn try_reaction_code_to_emoji(code: &str) -> Option<&'static str> {
    let trimmed = code.trim();
    if trimmed.is_empty()
        || matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "/-none" | "/-remove" | "none"
        )
    {
        return None;
    }
    match trimmed {
        "/-strong" | "👍" => Some("👍"),
        "/-heart" | "❤" | "❤️" | "/-loveu" => Some("❤️"),
        ":>" | ":))" | "😆" => Some("😆"),
        ":o" | ":-o" | "😮" => Some("😮"),
        ":-((" | ":((" | "--b" | "p-(" | ":-<" | "😢" | "😭" => Some("😢"),
        ":-h" | ">-|" | "😠" | "😡" => Some("😠"),
        ":-*" | "😘" => Some("😘"),
        ":')" | "😂" => Some("😂"),
        "/-shit" | "💩" => Some("💩"),
        "/-rose" | "🌹" => Some("🌹"),
        "/-break" | "💔" => Some("💔"),
        "/-weak" | "/-bad" | "👎" => Some("👎"),
        ";xx" | "😍" => Some("😍"),
        ";-/" | "😕" => Some("😕"),
        ";-)" | "😉" => Some("😉"),
        "/-fade" | "🥀" => Some("🥀"),
        "/-li" | "☀" | "☀️" => Some("☀️"),
        "/-bd" | "🎂" => Some("🎂"),
        "/-bome" | "💣" => Some("💣"),
        "/-ok" | "👌" => Some("👌"),
        "/-v" | "✌" | "✌️" => Some("✌️"),
        "/-thanks" | "_()_" | "🙏" => Some("🙏"),
        "/-punch" | "👊" => Some("👊"),
        "/-no" | "🙅" => Some("🙅"),
        "x-)" | "b-)" | "😎" => Some("😎"),
        "8-)" | "🤓" => Some("🤓"),
        ";-d" | "😁" => Some("😁"),
        ":--|" | "😐" => Some("😐"),
        ":-bye" | "👋" => Some("👋"),
        "|-)" | "😴" => Some("😴"),
        ":handclap" | "👏" => Some("👏"),
        ";-x" | "🤐" => Some("🤐"),
        ";-s" | "😳" => Some("😳"),
        ";-a" | "😨" => Some("😨"),
        "$-)" | "🤑" => Some("🤑"),
        "/-beer" | "🍺" => Some("🍺"),
        _ => None,
    }
}

pub fn reaction_type_to_emoji(r_type: i64) -> Option<&'static str> {
    match r_type {
        5 | 133 => Some("❤️"),
        3 => Some("👍"),
        0 | 62 => Some("😆"),
        32 | 53 => Some("😮"),
        2 | 1 | 16 | 35 | 61 => Some("😢"),
        20 | 47 => Some("😠"),
        8 => Some("😘"),
        7 => Some("😂"),
        66 => Some("💩"),
        120 => Some("🌹"),
        65 => Some("💔"),
        4 | 132 => Some("👎"),
        29 => Some("😍"),
        51 => Some("😕"),
        45 => Some("😉"),
        121 => Some("🥀"),
        67 => Some("☀️"),
        126 => Some("🎂"),
        127 => Some("💣"),
        68 => Some("👌"),
        69 => Some("✌️"),
        70 | 73 => Some("🙏"),
        71 => Some("👊"),
        131 => Some("🙅"),
        21 | 26 => Some("😎"),
        22 => Some("🤓"),
        23 => Some("😁"),
        30 => Some("😐"),
        36 => Some("👋"),
        38 => Some("😴"),
        46 => Some("👏"),
        52 => Some("🤐"),
        54 => Some("😳"),
        60 => Some("😨"),
        63 => Some("🤑"),
        99 => Some("🍺"),
        _ => None,
    }
}

pub fn reaction_to_emoji(code: &str, r_type: Option<i64>) -> Option<String> {
    if r_type == Some(-1) {
        return None;
    }
    let trimmed = code.trim();
    if matches!(
        trimmed.to_ascii_lowercase().as_str(),
        "/-none" | "/-remove" | "none"
    ) {
        return None;
    }
    if let Some(mapped) = try_reaction_code_to_emoji(trimmed) {
        return Some(mapped.to_string());
    }
    if !trimmed.is_empty() && !trimmed.is_ascii() {
        return Some(trimmed.to_string());
    }
    r_type.and_then(reaction_type_to_emoji).map(str::to_string)
}

pub fn canonicalize_reaction_emoji(input: &str) -> Option<String> {
    reaction_to_emoji(input, None)
}

pub fn reaction_code_to_emoji(code: &str) -> &'static str {
    try_reaction_code_to_emoji(code).unwrap_or("❤️")
}

fn is_self_reaction_uid(uid: &str, my_uid: &str) -> bool {
    let clean = clean_bare_uid(uid);
    if clean.is_empty() {
        return false;
    }
    clean == "0" || (!my_uid.is_empty() && clean == my_uid)
}

fn reaction_entry_is_me(r: &Value, my_uid: &str) -> bool {
    if r.get("me").and_then(Value::as_bool) == Some(true)
        || r.get("isMe").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    if let Some(uid) = pick_str(r, &["uid", "uidFrom", "fromUid", "userId", "ownerId", "id"]) {
        if is_self_reaction_uid(&uid, my_uid) {
            return true;
        }
    }
    if let Some(uids) = r.get("uids").and_then(Value::as_array) {
        if uids.iter().any(|u| {
            u.as_str()
                .map(|s| is_self_reaction_uid(s, my_uid))
                .or_else(|| u.as_i64().map(|n| is_self_reaction_uid(&n.to_string(), my_uid)))
                .unwrap_or(false)
        }) {
            return true;
        }
    }
    if let Some(users) = r.get("rUsers").and_then(Value::as_array) {
        if users.iter().any(|u| {
            pick_str(u, &["uid", "uidFrom", "userId", "id"])
                .is_some_and(|uid| is_self_reaction_uid(&uid, my_uid))
        }) {
            return true;
        }
    }
    false
}

fn reaction_entry_count(r: &Value) -> u32 {
    if let Some(total) = r
        .get("total")
        .or_else(|| r.get("count"))
        .and_then(|v| v.as_u64().or_else(|| v.as_str()?.trim().parse().ok()))
    {
        return (total as u32).max(1);
    }
    if let Some(uids) = r.get("uids").and_then(Value::as_array) {
        if !uids.is_empty() {
            return uids.len() as u32;
        }
    }
    if let Some(users) = r.get("rUsers").and_then(Value::as_array) {
        if !users.is_empty() {
            return users.len() as u32;
        }
    }
    1
}

fn extract_reactions_with_actors(
    it: &Value,
    my_uid: &str,
) -> (Vec<ReactionSummary>, Vec<ReactionActorSummary>) {
    let mut map: std::collections::BTreeMap<String, (u32, bool)> =
        std::collections::BTreeMap::new();
    let mut actors: std::collections::BTreeMap<(String, String), (u32, bool)> =
        std::collections::BTreeMap::new();
    let push_actor = |actors: &mut std::collections::BTreeMap<(String, String), (u32, bool)>,
                      raw_uid: &str,
                      emoji: &str,
                      cnt: u32,
                      my_uid: &str| {
        let clean = raw_uid.trim();
        let clean = clean.split('_').next().unwrap_or(clean).trim();
        if clean.is_empty() {
            return;
        }
        let is_me = is_self_reaction_uid(clean, my_uid);
        let actor_id = if is_me {
            "me".to_string()
        } else {
            clean.to_string()
        };
        let entry = actors
            .entry((actor_id, emoji.to_string()))
            .or_insert((0, is_me));
        entry.0 = entry.0.saturating_add(cnt.max(1)).min(999);
        entry.1 |= is_me;
    };
    for key in ["reactions", "reacts", "reactionList", "react"] {
        let Some(raw) = it.get(key) else {
            continue;
        };
        let unwrapped = unwrap_json_value(raw);
        let items: Vec<&Value> = match &unwrapped {
            Value::Array(arr) => arr.iter().collect(),
            Value::Object(_) => vec![&unwrapped],
            _ => Vec::new(),
        };
        for r in items {
            let r_type = r
                .get("rType")
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()));
            if r_type == Some(-1) {
                continue;
            }
            let code = pick_str(r, &["rIcon", "emoji", "icon"]).unwrap_or_default();
            let Some(e) = reaction_to_emoji(&code, r_type) else {
                continue;
            };
            let count = reaction_entry_count(r);
            let is_me = reaction_entry_is_me(r, my_uid);
            let entry = map.entry(e.clone()).or_insert((0, false));
            entry.0 += count;
            entry.1 |= is_me;

            let mut recorded_actor = false;
            if let Some(users) = r.get("rUsers").and_then(Value::as_array) {
                for u in users {
                    if let Some(uid) = pick_str(u, &["uid", "uidFrom", "userId", "id"]) {
                        let u_cnt = u
                            .get("total")
                            .or_else(|| u.get("count"))
                            .or_else(|| u.get("rCount"))
                            .and_then(|v| v.as_u64().or_else(|| v.as_str()?.trim().parse().ok()))
                            .map(|n| (n as u32).max(1))
                            .unwrap_or(1);
                        push_actor(&mut actors, &uid, &e, u_cnt, my_uid);
                        recorded_actor = true;
                    }
                }
            }
            if !recorded_actor {
                if let Some(uids) = r.get("uids").and_then(Value::as_array) {
                    for u in uids {
                        let uid_str = u
                            .as_str()
                            .map(str::to_string)
                            .or_else(|| u.as_i64().map(|n| n.to_string()));
                        if let Some(uid) = uid_str {
                            push_actor(&mut actors, &uid, &e, 1, my_uid);
                            recorded_actor = true;
                        }
                    }
                }
            }
            if !recorded_actor {
                if let Some(uid) =
                    pick_str(r, &["uid", "uidFrom", "fromUid", "userId", "ownerId", "id"])
                {
                    push_actor(&mut actors, &uid, &e, count, my_uid);
                    recorded_actor = true;
                }
            }
            if !recorded_actor && is_me {
                let entry = actors.entry(("me".to_string(), e)).or_insert((0, true));
                entry.0 = entry.0.saturating_add(1).min(999);
                entry.1 = true;
            }
        }
    }
    let summaries = map
        .into_iter()
        .map(|(emoji, (count, me))| ReactionSummary { emoji, count, me })
        .collect();
    let actor_summaries = actors
        .into_iter()
        .map(|((actor_id, emoji), (count, me))| ReactionActorSummary {
            actor_id,
            emoji,
            count,
            me,
        })
        .collect();
    (summaries, actor_summaries)
}

pub fn extract_thread_id(
    entry: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
) -> Option<(String, bool)> {
    let is_group = in_group_bucket || is_group_flag(entry);
    if let Some(grid) = pick_str(entry, &["grid", "groupId"]).filter(|s| s != "0") {
        let clean = clean_group_id(&grid);
        let clean = clean.split('_').next().unwrap_or(clean).trim();
        if !clean.is_empty() && clean != "0" {
            return Some((clean.to_string(), true));
        }
    }
    if is_group {
        if let Some(gid) = pick_str(entry, &["idTo", "toid", "toId", "threadId", "conversId"])
            .filter(|s| s != "0")
        {
            let clean = clean_group_id(&gid);
            let clean = clean.split('_').next().unwrap_or(clean).trim();
            if !clean.is_empty() && clean != "0" {
                return Some((clean.to_string(), true));
            }
        }
    }
    let raw_uid_from =
        pick_str(entry, &["uidFrom", "fromUid", "fromId", "senderId"]).unwrap_or_default();
    let raw_id_to = pick_str(entry, &["idTo", "toid", "toId"]).unwrap_or_default();

    if !send2me_id.is_empty()
        && ((raw_id_to == "0" && raw_uid_from == "0")
            || raw_id_to == send2me_id
            || raw_uid_from == send2me_id)
    {
        return Some((send2me_id.to_string(), false));
    }

    let clean_my_uid = clean_bare_uid(my_uid);
    let uid_from = clean_bare_uid(&raw_uid_from);
    let id_to = clean_bare_uid(&raw_id_to);

    if !send2me_id.is_empty() && (id_to == "0" && uid_from == "0") {
        return Some((send2me_id.to_string(), false));
    }

    let is_self_from = !my_uid.is_empty() && (raw_uid_from == my_uid || uid_from == clean_my_uid);
    let is_self_to = !my_uid.is_empty() && (raw_id_to == my_uid || id_to == clean_my_uid);

    if !uid_from.is_empty()
        && uid_from != "0"
        && !is_self_from
        && (id_to.is_empty() || id_to == "0" || is_self_to)
    {
        Some((uid_from, false))
    } else if !id_to.is_empty() && id_to != "0" && !is_self_to {
        Some((id_to, false))
    } else {
        pick_str(entry, &["threadId", "conversId", "userId", "friendId"]).and_then(|s| {
            if !send2me_id.is_empty() && s == send2me_id {
                return Some((send2me_id.to_string(), false));
            }
            let cleaned = if is_group {
                let g = clean_group_id(&s);
                g.split('_').next().unwrap_or(g).trim().to_string()
            } else {
                clean_bare_uid(&s)
            };
            if cleaned.is_empty() || cleaned == "0" {
                None
            } else {
                Some((cleaned, is_group))
            }
        })
    }
}

pub const E2EE_UNSUPPORTED_PLACEHOLDER: &str =
    "🔒 Tin nhắn mã hóa đầu cuối (Zalo E2EE) — mở trên điện thoại để xem";

pub fn is_zalo_e2ee_ciphertext(raw: &str) -> bool {
    let s = raw.trim();
    if s.len() < 48 || s.len() > 8192 {
        return false;
    }
    if s.starts_with("http://") || s.starts_with("https://") || s.starts_with("teza-p2p://") {
        return false;
    }
    if !s
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
    {
        return false;
    }
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(s)
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(s.trim_end_matches('=')));
    let Ok(bytes) = decoded else {
        return false;
    };
    if bytes.len() < 36 || bytes[0] != 0x03 || bytes[1] != 0x33 {
        return false;
    }
    let scan_end = bytes.len().min(64);
    bytes[2..scan_end]
        .windows(3)
        .any(|w| w == [0x12, 0x21, 0x05])
}

fn parse_json_u64_positive(v: &Value) -> Option<u64> {
    match v {
        Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_i64().filter(|&i| i > 0).map(|i| i as u64))
            .or_else(|| n.as_f64().filter(|f| f.is_finite() && *f > 0.0).map(|f| f.round() as u64))
            .filter(|&x| x > 0),
        Value::String(s) => s
            .trim()
            .parse::<u64>()
            .ok()
            .or_else(|| {
                s.trim()
                    .parse::<f64>()
                    .ok()
                    .filter(|f| f.is_finite() && *f > 0.0)
                    .map(|f| f.round() as u64)
            })
            .filter(|&x| x > 0),
        _ => None,
    }
}

fn extract_mentions(it: &Value) -> Vec<MessageMention> {
    let raw = it
        .get("mentions")
        .or_else(|| it.get("mentionInfo"))
        .or_else(|| it.get("mention_info"))
        .or_else(|| it.get("paramsExt").and_then(|p| p.get("mentions")));
    let Some(val) = raw.map(unwrap_json_value) else {
        return Vec::new();
    };
    let Some(arr) = val.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(uid_raw) = pick_str(item, &["uid", "userId", "id"]) else {
            continue;
        };
        let uid = if uid_raw.trim() == "-1" {
            "-1".to_string()
        } else {
            let clean = clean_bare_uid(&uid_raw);
            if clean.is_empty() || clean == "0" {
                continue;
            }
            clean
        };
        let pos = item
            .get("pos")
            .and_then(parse_json_i64)
            .filter(|&n| n >= 0)
            .unwrap_or(0) as usize;
        let len = item
            .get("len")
            .and_then(parse_json_i64)
            .filter(|&n| n > 0)
            .unwrap_or(0) as usize;
        if len == 0 {
            continue;
        }
        let kind = item
            .get("type")
            .and_then(parse_json_i64)
            .unwrap_or(if uid == "-1" { 1 } else { 0 }) as i32;
        out.push(MessageMention { uid, pos, len, kind });
    }
    out.sort_by_key(|m| (m.pos, m.len));
    out
}

fn extract_group_layout_id(it: &Value, raw_content: Option<&Value>) -> Option<String> {
    let valid = |s: String| {
        let t = s.trim();
        (!t.is_empty() && t != "0").then(|| t.to_string())
    };
    if let Some(id) = pick_str(it, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
        return Some(id);
    }
    for prop_key in ["extMsgProp", "propertyExt"] {
        if let Some(ext) = it.get(prop_key).map(unwrap_json_value) {
            if let Some(id) = pick_str(&ext, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
                return Some(id);
            }
            if let Some(gmm) = ext.get("groupMediaMsg").map(unwrap_json_value) {
                if let Some(id) = pick_str(&gmm, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
                    return Some(id);
                }
            }
        }
    }
    if let Some(c) = raw_content.and_then(unwrap_json_object) {
        if let Some(id) = pick_str(&c, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
            return Some(id);
        }
        if let Some(p) = c.get("params").and_then(unwrap_json_object) {
            if let Some(id) = pick_str(&p, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
                return Some(id);
            }
        }
    }
    if let Some(p) = it.get("params").and_then(unwrap_json_object) {
        if let Some(id) = pick_str(&p, &["groupLayoutId", "group_layout_id"]).and_then(valid) {
            return Some(id);
        }
    }
    None
}

fn extract_urgency(it: &Value) -> u8 {
    let candidates = [
        it.get("specialMsgType"),
        it.get("urgency"),
        it.get("metaData").and_then(|m| m.get("urgency")),
        it.get("paramsExt").and_then(|p| p.get("urgency")),
        it.get("paramsExt").and_then(|p| p.get("specialMsgType")),
    ];
    for val in candidates.into_iter().flatten() {
        let unwrapped = unwrap_json_value(val);
        if let Some(n) = parse_json_i64(&unwrapped) {
            if (1..=2).contains(&n) {
                return n as u8;
            }
        }
    }
    if let Some(md) = it.get("metaData").and_then(unwrap_json_object) {
        if let Some(n) = md.get("urgency").and_then(parse_json_i64) {
            if (1..=2).contains(&n) {
                return n as u8;
            }
        }
    }
    0
}

fn extract_duration_ms(it: &Value, raw_content: Option<&Value>, msg_type: &str) -> Option<u64> {
    let mt = msg_type.trim().to_ascii_lowercase();
    let is_timed = mt.contains("voice")
        || mt.contains("audio")
        || mt.contains("video")
        || matches!(mt.as_str(), "3" | "31" | "18" | "44");
    if !is_timed {
        return None;
    }
    let content_obj = raw_content.and_then(unwrap_json_object);
    let content_params = content_obj
        .as_ref()
        .and_then(|c| c.get("params"))
        .and_then(unwrap_json_object);
    let top_params = it.get("params").and_then(unwrap_json_object);
    let sources: [Option<&Value>; 4] = [
        content_params.as_ref(),
        content_obj.as_ref(),
        top_params.as_ref(),
        Some(it),
    ];
    for src in sources.into_iter().flatten() {
        for key in ["duration", "durationMs", "duration_ms", "videoDuration"] {
            if let Some(val) = src.get(key).and_then(parse_json_u64_positive) {
                let ms = if key == "duration" && val < 300 && (mt.contains("voice") || mt == "3" || mt == "31") {
                    val.saturating_mul(1000)
                } else {
                    val
                };
                return Some(ms);
            }
        }
    }
    None
}

fn extract_thumb_url(
    it: &Value,
    raw_content: Option<&Value>,
    msg_type: &str,
    primary_url: Option<&str>,
) -> Option<String> {
    let mt = msg_type.trim().to_ascii_lowercase();
    let is_doodle = matches!(mt.as_str(), "chat.doodle" | "doodle" | "5" | "37");
    let wants_thumb = is_doodle
        || mt.contains("video")
        || mt.contains("link")
        || mt.contains("recommended")
        || matches!(mt.as_str(), "18" | "44" | "40");
    if !wants_thumb {
        return None;
    }
    let content_obj = raw_content.and_then(unwrap_json_object);
    let content_params = content_obj
        .as_ref()
        .and_then(|c| c.get("params"))
        .and_then(unwrap_json_object);
    for src in [content_obj.as_ref(), content_params.as_ref(), Some(it)]
        .into_iter()
        .flatten()
    {
        if let Some(raw) = pick_str(src, &["thumb", "thumbUrl", "thumb_url", "thumbnail", "rawThumbUrl"]) {
            let norm = normalize_media_url(&raw);
            if !norm.is_empty() && (is_doodle || primary_url.map(|p| p != norm).unwrap_or(true)) {
                return Some(norm);
            }
        }
    }
    if is_doodle {
        for src in [content_obj.as_ref(), content_params.as_ref(), Some(it)]
            .into_iter()
            .flatten()
        {
            if let Some(raw) = pick_str(src, &["href", "oriUrl", "url"]) {
                let norm = normalize_media_url(&raw);
                if !norm.is_empty() {
                    return Some(norm);
                }
            }
        }
        if let Some(primary) = primary_url.map(str::trim).filter(|s| !s.is_empty()) {
            let norm = normalize_media_url(primary);
            if !norm.is_empty() {
                return Some(norm);
            }
        }
    }
    None
}

fn parse_style_span_value(item: &Value) -> Option<TextStyleSpanDto> {
    let start = item
        .get("start")
        .and_then(parse_json_i64)
        .filter(|&n| n >= 0)
        .and_then(|n| usize::try_from(n).ok())?;
    let len = item
        .get("len")
        .and_then(parse_json_i64)
        .filter(|&n| n > 0)
        .and_then(|n| usize::try_from(n).ok())?;
    let st = item.get("st").and_then(Value::as_str)?.trim();
    if st.is_empty() {
        return None;
    }
    Some(TextStyleSpanDto {
        start,
        len,
        st: st.to_string(),
    })
}

fn parse_styles_from_container(v: &Value) -> Vec<TextStyleSpanDto> {
    let unwrapped = unwrap_json_value(v);
    let arr_opt = match &unwrapped {
        Value::Array(arr) => Some(arr),
        Value::Object(obj) => obj.get("styles").and_then(Value::as_array),
        _ => None,
    };
    let Some(arr) = arr_opt else {
        return Vec::new();
    };
    arr.iter().filter_map(parse_style_span_value).collect()
}

fn extract_text_styles(
    it: &Value,
    raw_content: Option<&Value>,
    text: &str,
) -> Option<Vec<TextStyleSpanDto>> {
    let text_utf16_len = text.encode_utf16().count();
    if text_utf16_len == 0 {
        return None;
    }

    let try_container = |val: &Value| -> Option<Vec<TextStyleSpanDto>> {
        let raw = parse_styles_from_container(val);
        if raw.is_empty() {
            return None;
        }
        let sanitized = sanitize_text_styles(&raw, text_utf16_len);
        (!sanitized.is_empty()).then_some(sanitized)
    };

    if let Some(content_obj) = raw_content.and_then(unwrap_json_object) {
        if let Some(params_val) = content_obj.get("params") {
            let params_unwrapped = unwrap_json_value(params_val);
            if let Some(found) = try_container(&params_unwrapped) {
                return Some(found);
            }
            for key in ["textProperties", "text_properties"] {
                if let Some(tp) = params_unwrapped.get(key) {
                    if let Some(found) = try_container(tp) {
                        return Some(found);
                    }
                }
            }
        }
        for key in ["textProperties", "text_properties"] {
            if let Some(tp) = content_obj.get(key) {
                if let Some(found) = try_container(tp) {
                    return Some(found);
                }
            }
        }
        if let Some(styles_val) = content_obj.get("styles") {
            if let Some(found) = try_container(styles_val) {
                return Some(found);
            }
        }
    }

    for key in ["textProperties", "text_properties"] {
        if let Some(tp) = it.get(key) {
            if let Some(found) = try_container(tp) {
                return Some(found);
            }
        }
    }

    for container_key in ["propertyExt", "extMsgProp", "paramsExt", "params"] {
        if let Some(ext) = it.get(container_key).and_then(unwrap_json_object) {
            for tp_key in ["textProperties", "text_properties"] {
                if let Some(tp) = ext.get(tp_key) {
                    if let Some(found) = try_container(tp) {
                        return Some(found);
                    }
                }
            }
            if let Some(found) = try_container(&ext) {
                return Some(found);
            }
        }
    }

    None
}

fn is_e2ee_message_payload(it: &Value, msg_type: &str) -> bool {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt == "chat.e2ee" || mt.contains("e2ee") {
        return true;
    }
    if let Ok(code) = mt.parse::<i64>() {
        if (3000..=3008).contains(&code) || code == -29 || code == -30 {
            return true;
        }
    }
    if it
        .get("e2eeStatus")
        .or_else(|| it.get("e2ee_status"))
        .and_then(parse_json_i64)
        .is_some_and(|s| s > 0)
    {
        return true;
    }
    if it
        .get("isE2ee")
        .or_else(|| it.get("is_e2ee"))
        .is_some_and(value_as_bool_flag)
    {
        return true;
    }
    if it.get("e2eeExt").is_some() || it.get("e2eeData").is_some() {
        return true;
    }
    false
}

fn parse_typing_control_event(
    act_type: &str,
    data_node: &Value,
    item: &Value,
    my_uid: &str,
) -> Option<TypingEventDto> {
    if !matches!(act_type, "typing" | "fsending") {
        return None;
    }
    let unwrapped_owned;
    let data_node = if data_node.is_string() {
        unwrapped_owned = unwrap_json_value(data_node);
        &unwrapped_owned
    } else {
        data_node
    };
    let uid = pick_str(data_node, &["uid", "fromUid", "userId", "ownerId"])
        .or_else(|| pick_str(item, &["uid", "fromUid", "userId"]))
        .map(|s| clean_bare_uid(&s))
        .filter(|s| !s.is_empty() && s != "0")?;
    if !my_uid.is_empty() && uid == my_uid {
        return None;
    }
    let gid = pick_str(data_node, &["gid", "grid", "groupId", "group_id"])
        .or_else(|| pick_str(item, &["gid", "grid", "groupId"]))
        .map(|s| clean_group_id(&s).to_string())
        .filter(|s| !s.is_empty() && s != "0");
    let thread_id = gid.unwrap_or_else(|| uid.clone());
    let ts = data_node
        .get("ts")
        .or_else(|| item.get("ts"))
        .and_then(parse_json_i64)
        .map(normalize_ts_ms)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());
    let is_pc = data_node
        .get("isPC")
        .or_else(|| item.get("isPC"))
        .is_some_and(value_as_bool_flag);
    Some(TypingEventDto {
        thread_id,
        sender_id: uid,
        ts,
        is_pc,
        action: act_type.to_string(),
    })
}

fn pick_valid_msg_id(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(s) = pick_str(v, &[*k]) {
            let trimmed = s.trim();
            if !trimmed.is_empty() && trimmed != "0" && trimmed != "-1" {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn has_non_empty_raw_content(raw_content: Option<&Value>) -> bool {
    let Some(v) = raw_content else {
        return false;
    };
    match v {
        Value::Null => false,
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() || trimmed == "sendBubbleMessage" {
                return false;
            }
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    return has_non_empty_raw_content(Some(&parsed));
                }
            }
            true
        }
        Value::Object(map) => !map.is_empty(),
        Value::Array(arr) => !arr.is_empty(),
        Value::Number(_) | Value::Bool(_) => true,
    }
}

fn parse_explicit_is_self(it: &Value) -> Option<bool> {
    for key in ["isSelf", "is_self"] {
        if let Some(v) = it.get(key) {
            if let Some(b) = v.as_bool() {
                return Some(b);
            }
            if let Some(n) = v.as_i64() {
                return Some(n != 0);
            }
            if let Some(s) = v.as_str().map(str::trim) {
                if s == "1" || s.eq_ignore_ascii_case("true") {
                    return Some(true);
                }
                if s == "0" || s.eq_ignore_ascii_case("false") {
                    return Some(false);
                }
            }
        }
    }
    None
}

fn compute_is_outgoing(
    it: &Value,
    uid_from: &str,
    my_uid: &str,
    send2me_id: &str,
) -> bool {
    let clean_uid_from = uid_from.split('_').next().unwrap_or(uid_from);
    let matches_self = (!my_uid.is_empty() && (uid_from == my_uid || clean_uid_from == my_uid))
        || (!send2me_id.is_empty() && clean_uid_from == send2me_id);
    match parse_explicit_is_self(it) {
        Some(true) => true,
        Some(false) => matches_self,
        None => clean_uid_from == "0" || clean_uid_from.is_empty() || matches_self,
    }
}

const PIN_ACTIVITY_PHRASES: &[&str] = &[
    "đã chỉnh sửa danh sách ghim",
    "đã cập nhật danh sách ghim",
    "đã bỏ ghim tin nhắn",
    "đã ghim tin nhắn",
];

// Some action lists carry a localized format and an indexed list of names.
// Accept only pin notifications. Do not interpret a name as another format.
fn pin_template_text(params: &Value, actor: &str) -> Option<String> {
    let template = params.get("msg")?.get("vi")?.as_str()?.trim();
    let lower = template.to_lowercase();
    if !PIN_ACTIVITY_PHRASES.iter().any(|phrase| {
        lower.starts_with(phrase)
            || lower.split_once(phrase).is_some_and(|(prefix, _)| prefix.ends_with(' '))
    }) {
        return None;
    }
    if !template.contains('%') {
        return Some(if !actor.is_empty() && lower.starts_with("đã ") {
            format!("{actor} {template}")
        } else {
            template.to_owned()
        });
    }

    let mut result = String::new();
    let mut rest = template;
    while let Some((prefix, slot)) = rest.split_once('%') {
        let (index, tail) = slot.split_once("$s")?;
        if !index.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        let index = index.parse::<usize>().ok()?.checked_sub(1)?;
        let name = ["simpleInfos", "highLightsV2"]
            .into_iter()
            .find_map(|key| {
                params.get(key)?.as_array()?.get(index)?.get("dpn")?
                    .as_str().map(str::trim).filter(|s| !s.is_empty())
            })
            .or_else(|| (index == 0 && !actor.is_empty()).then_some(actor))?;
        // Bound expansion of a repeated placeholder in untrusted event data.
        if result.len() + prefix.len() + name.len() > 4096 {
            return None;
        }
        result.push_str(prefix);
        result.push_str(name);
        rest = tail;
    }
    result.push_str(rest);
    Some(result)
}

/// Group activity can split the actor and the action across different fields.
/// Only call this for activity envelopes, never the body of a regular chat.
pub(crate) fn pin_activity_text(actor: &str, fields: &[&Value]) -> Option<String> {
    let actor = actor.trim();
    let mut action = None;
    for node in fields {
        for key in ["title", "description", "msg", "text", "message", "content"] {
            let Some(line) = node.get(key).and_then(Value::as_str).map(str::trim) else {
                continue;
            };
            if line.starts_with(['{', '[']) || line.contains("$s") {
                continue;
            }
            let lower = line.to_lowercase();
            for &phrase in PIN_ACTIVITY_PHRASES {
                if lower.starts_with(phrase) {
                    action = Some(line);
                } else if lower
                    .split_once(phrase)
                    .is_some_and(|(name, _)| name.ends_with(' '))
                {
                    // A full notification takes precedence over a bare action or name.
                    return Some(line.to_string());
                }
            }
        }
    }
    if let Some(line) = fields.iter().find_map(|node| pin_template_text(node, actor)) {
        return Some(line);
    }
    let action = action.or_else(|| {
        fields.iter().find_map(|node| {
            ["act", "action", "msgAction", "subType"]
                .iter()
                .find_map(|key| {
                    match node
                        .get(*key)?
                        .as_str()?
                        .trim()
                        .to_ascii_lowercase()
                        .as_str()
                    {
                        "update_pin_topic" | "edit_pin_topic" | "update_pin_list"
                        | "reorder_pin_topic" => Some("đã chỉnh sửa danh sách ghim"),
                        "new_pin_topic" => Some("đã ghim tin nhắn"),
                        "unpin_topic" => Some("đã bỏ ghim tin nhắn"),
                        // update_topic can also refer to a note.
                        _ => None,
                    }
                })
        })
    })?;
    Some(if actor.is_empty() {
        action.to_owned()
    } else {
        format!("{actor} {action}")
    })
}

pub fn parse_chat_message(
    it: &Value,
    thread_id_override: Option<&str>,
    my_uid: &str,
    send2me_id: &str,
    in_group_bucket: bool,
) -> Option<MessageDto> {
    parse_chat_message_with_group(it, thread_id_override, my_uid, send2me_id, in_group_bucket)
        .map(|(msg, _)| msg)
}

pub fn parse_chat_message_with_group(
    it: &Value,
    thread_id_override: Option<&str>,
    my_uid: &str,
    send2me_id: &str,
    in_group_bucket: bool,
) -> Option<(MessageDto, bool)> {
    let mut msg_type = normalize_msg_type(it);
    if msg_type.eq_ignore_ascii_case("chat.reaction")
        || msg_type.eq_ignore_ascii_case("chat.delete")
        || is_reaction_message_item(it)
    {
        return None;
    }
    let raw_content = it
        .get("content")
        .or_else(|| it.get("message").and_then(|m| m.get("content")))
        .or_else(|| it.get("message"))
        .or_else(|| it.get("msg"));

    let mt_trimmed_lower = msg_type.trim().to_ascii_lowercase();
    let is_undo = matches!(mt_trimmed_lower.as_str(), "chat.undo" | "undo" | "45" | "20");
    let is_delete_everyone = matches!(mt_trimmed_lower.as_str(), "chat.delete.everyone" | "-27");
    let is_tombstone = is_undo || is_delete_everyone;

    let rtf_content_obj = if is_tombstone {
        None
    } else {
        raw_content.and_then(unwrap_json_object).filter(|o| {
            pick_str(o, &["action"]).is_some_and(|a| a.eq_ignore_ascii_case("rtf"))
        })
    };
    let is_rtf_content = rtf_content_obj.is_some();
    if is_rtf_content {
        msg_type = "chat.text".to_string();
    }

    let mut sticker_meta = if is_tombstone || is_rtf_content {
        None
    } else {
        raw_content.and_then(extract_sticker_info)
    };
    if !is_tombstone
        && !is_rtf_content
        && sticker_meta.is_none()
        && matches!(mt_trimmed_lower.as_str(), "chat.sticker" | "sticker" | "4" | "36")
    {
        sticker_meta = extract_sticker_info(it);
    }

    let uid_from_hint =
        pick_str(it, &["uidFrom", "fromUid", "fromId", "senderId"]).unwrap_or_default();
    let is_outgoing_hint = compute_is_outgoing(it, &uid_from_hint, my_uid, send2me_id);

    let outer_action = pick_str(it, &["action", "msgAction", "subType"]);
    let reminder_meta = if !is_tombstone && !is_rtf_content {
        extract_reminder_meta(raw_content, &msg_type, outer_action.as_deref())
    } else {
        None
    };
    let poll_meta = if !is_tombstone && !is_rtf_content && reminder_meta.is_none() {
        extract_poll_meta(raw_content, &msg_type, outer_action.as_deref())
    } else {
        None
    };
    let call_meta =
        if !is_tombstone && !is_rtf_content && reminder_meta.is_none() && poll_meta.is_none() {
            extract_call_meta(raw_content, &msg_type, is_outgoing_hint)
        } else {
            None
        };
    let contact_card_meta = if !is_tombstone
        && !is_rtf_content
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && call_meta.is_none()
    {
        extract_contact_card_meta(raw_content, Some(it), &msg_type, outer_action.as_deref())
    } else {
        None
    };
    let oa_list_meta = if !is_tombstone
        && !is_rtf_content
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && call_meta.is_none()
        && contact_card_meta.is_none()
    {
        extract_oa_list_action_meta(raw_content, &msg_type)
    } else {
        None
    };
    let zinstant_meta = if !is_tombstone
        && !is_rtf_content
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && call_meta.is_none()
        && contact_card_meta.is_none()
        && oa_list_meta.is_none()
    {
        extract_zinstant_meta(raw_content, &msg_type)
    } else {
        None
    };
    let location_card_meta = if !is_tombstone
        && !is_rtf_content
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && call_meta.is_none()
        && contact_card_meta.is_none()
        && oa_list_meta.is_none()
        && zinstant_meta.is_none()
    {
        extract_location_card_meta(raw_content, &msg_type)
    } else {
        None
    };
    #[cfg(debug_assertions)]
    if let Some(ref card) = contact_card_meta {
        if card.user_id.is_empty() {
            let content_obj = raw_content.and_then(unwrap_json_object);
            let content_keys: Vec<String> = content_obj
                .as_ref()
                .and_then(Value::as_object)
                .map(|m| m.keys().cloned().collect())
                .unwrap_or_default();
            let params_keys: Vec<String> = content_obj
                .as_ref()
                .and_then(|o| o.get("params"))
                .and_then(unwrap_json_object)
                .and_then(|v| v.as_object().map(|m| m.keys().cloned().collect()))
                .unwrap_or_default();
            let c_act = content_obj
                .as_ref()
                .and_then(|o| pick_str(o, &["action", "subType"]))
                .unwrap_or_default();
            eprintln!(
                "[teza][parser] chat.card missing uid: action={:?} content_keys={:?} params_keys={:?} has_qr={} has_phone={}",
                c_act,
                content_keys,
                params_keys,
                !card.qr_code_url.is_empty(),
                !card.phone.is_empty()
            );
        }
    } else if call_meta.is_none()
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && matches!(
            msg_type.trim().to_ascii_lowercase().as_str(),
            "chat.recommended" | "recommended"
        )
    {
        let content_obj = raw_content.and_then(unwrap_json_object);
        let c_act = content_obj
            .as_ref()
            .and_then(|o| pick_str(o, &["action", "subType"]))
            .unwrap_or_default();
        let c_low = c_act.to_ascii_lowercase();
        let is_known_non_card = matches!(
            c_low.as_str(),
            "recommened.link"
                | "recommender.link"
                | "recommended.link"
                | "recommened.misscall"
                | "recommened.calltime"
                | "recommened.calling"
                | "recommened.receivecall"
                | "recommened.stickerset"
        );
        if !is_known_non_card {
            let href_host = extract_link_href(raw_content, Some(it))
                .and_then(|u| reqwest::Url::parse(&u).ok())
                .and_then(|u| u.host_str().map(str::to_string))
                .unwrap_or_default();
            let thumb_host = content_obj
                .as_ref()
                .and_then(|o| pick_str(o, &["thumb", "avatar"]))
                .and_then(|u| reqwest::Url::parse(&u).ok())
                .and_then(|u| u.host_str().map(str::to_string))
                .unwrap_or_default();
            eprintln!(
                "[teza][parser] chat.recommended non-card: outer_action={:?} content_action={:?} href_host={:?} thumb_host={:?}",
                outer_action, c_act, href_host, thumb_host
            );
        }
    }

    let content_action = raw_content
        .and_then(unwrap_json_object)
        .and_then(|o| pick_str(&o, &["action", "subType"]));
    let action_looks_like_link = outer_action
        .as_deref()
        .is_some_and(|a| a.to_ascii_lowercase().contains("link"))
        || content_action
            .as_deref()
            .is_some_and(|a| a.to_ascii_lowercase().contains("link"));

    let is_detected_external_link = !is_tombstone
        && !is_rtf_content
        && !is_explicit_file_msg_type(&msg_type)
        && reminder_meta.is_none()
        && poll_meta.is_none()
        && call_meta.is_none()
        && contact_card_meta.is_none()
        && oa_list_meta.is_none()
        && zinstant_meta.is_none()
        && location_card_meta.is_none()
        && sticker_meta.is_none()
        && (action_looks_like_link
            || content_looks_like_external_web_link(raw_content, Some(it), &msg_type));

    if is_detected_external_link && !is_link_or_card_msg_type(&msg_type) {
        msg_type = "chat.link".to_string();
    }

    let (mut attachment_url, mut attachment_name) = if is_tombstone
        || is_rtf_content
        || reminder_meta.is_some()
        || poll_meta.is_some()
        || call_meta.is_some()
        || contact_card_meta.is_some()
        || oa_list_meta.is_some()
        || zinstant_meta.is_some()
        || location_card_meta.is_some()
    {
        (None, None)
    } else {
        raw_content
            .map(|rv| extract_attachment(rv, Some(it), &msg_type))
            .unwrap_or_else(|| extract_attachment(it, None, &msg_type))
    };

    let mut special_card_thumb_url: Option<String> = None;

    if is_tombstone {
        sticker_meta = None;
    } else if let Some((ref title, start_time, repeat, ref rid, ref schedule_text)) = reminder_meta {
        msg_type = "chat.reminder".to_string();
        sticker_meta = None;
        attachment_url = None;
        let mut meta_obj = serde_json::json!({
            "id": rid,
            "title": title,
            "startTime": start_time,
            "repeat": repeat,
            "reminderId": rid,
        });
        if !schedule_text.is_empty() {
            meta_obj["scheduleText"] = Value::String(schedule_text.clone());
        }
        attachment_name = Some(format!("teza-reminder:{meta_obj}"));
    } else if let Some(ref poll) = poll_meta {
        msg_type = "chat.poll".to_string();
        sticker_meta = None;
        attachment_url = None;
        if let Ok(json_str) = serde_json::to_string(poll) {
            attachment_name = Some(format!("teza-poll:{json_str}"));
        }
    } else if let Some(call) = call_meta {
        msg_type = "chat.call".to_string();
        sticker_meta = None;
        attachment_url = None;
        let meta_obj = serde_json::json!({
            "callType": call.call_type,
            "outcome": call.outcome,
            "durationSecs": call.duration_secs,
        });
        attachment_name = Some(format!("teza-call:{meta_obj}"));
    } else if let Some(ref card) = contact_card_meta {
        msg_type = "chat.card".to_string();
        sticker_meta = None;
        attachment_url = None;
        let mut meta_obj = serde_json::json!({
            "userId": card.user_id,
            "displayName": card.display_name,
            "avatar": card.avatar,
            "phone": card.phone,
            "qrCodeUrl": card.qr_code_url,
        });
        if !card.oa_short_link.is_empty() {
            meta_obj["oaShortLink"] = Value::String(card.oa_short_link.clone());
        }
        attachment_name = Some(format!("teza-card:{meta_obj}"));
    } else if let Some((ref oa_payload, _, ref oa_thumb)) = oa_list_meta {
        msg_type = "chat.list.action".to_string();
        sticker_meta = None;
        attachment_url = None;
        if let Ok(json_str) = serde_json::to_string(oa_payload) {
            attachment_name = Some(format!("teza-oa:{json_str}"));
        }
        special_card_thumb_url = oa_thumb.clone();
    } else if let Some((ref zi_payload, _, ref zi_thumb)) = zinstant_meta {
        if !msg_type
            .trim()
            .to_ascii_lowercase()
            .starts_with("chat.webcontent")
        {
            msg_type = "chat.webcontent".to_string();
        }
        sticker_meta = None;
        attachment_url = None;
        if let Ok(json_str) = serde_json::to_string(zi_payload) {
            attachment_name = Some(format!("teza-zinstant:{json_str}"));
        }
        special_card_thumb_url = zi_thumb.clone();
    } else if let Some((ref loc_payload, _, ref loc_thumb)) = location_card_meta {
        if matches!(msg_type.trim(), "17" | "43") {
            msg_type = "chat.location.new".to_string();
        }
        sticker_meta = None;
        attachment_url = None;
        if let Ok(json_str) = serde_json::to_string(loc_payload) {
            attachment_name = Some(format!("teza-location:{json_str}"));
        }
        special_card_thumb_url = loc_thumb.clone();
    } else if let Some((sid, cid, stype)) = sticker_meta {
        msg_type = "chat.sticker".to_string();
        if attachment_url.is_none() {
            attachment_url = sticker_image_url(sid, cid);
        }
        attachment_name = if stype > 1 {
            Some(format!("sticker_{cid}_{sid}_t{stype}.png"))
        } else {
            Some(format!("sticker_{cid}_{sid}.png"))
        };
    }

    let is_file_type = is_explicit_file_msg_type(&msg_type);
    let pin_notice = if in_group_bucket
        && matches!(
            mt_trimmed_lower.as_str(),
            "group.action" | "chat.info" | "chat.list.action" | "msginfo.actionlist"
                | "15" | "26" | "webchat"
        )
        && !is_rtf_content
    {
        let content = raw_content.and_then(unwrap_json_object).unwrap_or_default();
        if mt_trimmed_lower == "webchat"
            && !content.get("action").and_then(Value::as_str)
                .is_some_and(|a| a.eq_ignore_ascii_case("msginfo.actionlist"))
        {
            None
        } else {
            let params = content
                .get("params")
                .or_else(|| it.get("params"))
                .and_then(unwrap_json_object)
                .unwrap_or_default();
            let actor =
                pick_str(it, &["dName", "displayName", "fromName", "senderName"]).unwrap_or_default();
            pin_activity_text(&actor, &[&content, &params, it])
        }
    } else {
        None
    };
    let mut text = if is_undo {
        "[Tin nhắn đã thu hồi]".to_string()
    } else if is_delete_everyone {
        "[Tin nhắn đã bị xóa]".to_string()
    } else if let Some((ref title, _, _, _, _)) = reminder_meta {
        if title == "Nhắc hẹn" {
            "[Nhắc hẹn]".to_string()
        } else {
            format!("Nhắc hẹn: {title}")
        }
    } else if let Some(ref poll) = poll_meta {
        if poll.question == "Bình chọn" {
            "[Bình chọn]".to_string()
        } else {
            format!("Bình chọn: {}", poll.question)
        }
    } else if let Some(call) = call_meta {
        let noun = if call.call_type == "video" {
            "Cuộc gọi video"
        } else {
            "Cuộc gọi thoại"
        };
        if call.duration_secs > 0 {
            format!("{noun} ({})", format_call_mm_ss(call.duration_secs))
        } else {
            match call.outcome {
                "missed" => format!("{noun} nhỡ"),
                "cancelled" => format!("Đã hủy {}", noun.to_lowercase()),
                "declined" => format!("{noun} bị từ chối"),
                _ => noun.to_string(),
            }
        }
    } else if let Some(ref card) = contact_card_meta {
        if !card.display_name.is_empty()
            && !card.phone.is_empty()
            && card.display_name != card.phone
        {
            format!("Danh thiếp: {} ({})", card.display_name, card.phone)
        } else if !card.display_name.is_empty() {
            format!("Danh thiếp: {}", card.display_name)
        } else if !card.phone.is_empty() {
            format!("Danh thiếp: {}", card.phone)
        } else {
            "[Danh thiếp]".to_string()
        }
    } else if let Some((_, ref oa_summary, _)) = oa_list_meta {
        oa_summary.clone()
    } else if let Some((_, ref zi_summary, _)) = zinstant_meta {
        zi_summary.clone()
    } else if let Some((_, ref loc_summary, _)) = location_card_meta {
        loc_summary.clone()
    } else if let Some(notice) = pin_notice {
        notice
    } else if sticker_meta.is_some() {
        "[Nhãn dán]".to_string()
    } else if is_file_type {
        raw_content
            .and_then(|c| {
                let caption = ["description", "caption", "desc"]
                    .iter()
                    .find_map(|k| c.get(*k).and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty()))
                    .map(str::to_string)
                    .or_else(|| extract_content_text(c));
                caption.filter(|s| {
                    let trimmed = s.trim();
                    !trimmed.is_empty()
                        && attachment_name
                            .as_deref()
                            .map(|name| !trimmed.eq_ignore_ascii_case(name.trim()))
                            .unwrap_or(true)
                })
            })
            .unwrap_or_default()
    } else if let Some(ref rtf_obj) = rtf_content_obj {
        rtf_obj
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .or_else(|| raw_content.and_then(extract_content_text))
            .unwrap_or_default()
    } else {
        raw_content.and_then(extract_content_text).unwrap_or_default()
    };

    let mt_lower = msg_type.trim().to_ascii_lowercase();
    let is_link_capable =
        !is_rtf_content
            && oa_list_meta.is_none()
            && zinstant_meta.is_none()
            && location_card_meta.is_none()
            && (is_link_or_card_msg_type(&mt_lower)
                || action_looks_like_link
                || is_detected_external_link);

    if !is_tombstone && contact_card_meta.is_none() && is_link_capable {
        if let Some(link_url) = extract_link_href(raw_content, Some(it)) {
            let is_ecard_non_link = (mt_lower == "chat.ecard" || mt_lower == "ecard")
                && (matches!(
                    link_url.trim_end_matches('/').to_ascii_lowercase().as_str(),
                    "https://chat.zalo.me" | "http://chat.zalo.me"
                ) || is_zalo_cdn_or_direct_media_asset(&link_url));
            if !is_ecard_non_link {
                if attachment_url.is_some() && attachment_name.is_none() {
                    attachment_name = Some(link_url.clone());
                }
                if text.is_empty() {
                    text = link_url;
                } else if !text.contains(&link_url) {
                    text = format!("{text}\n{link_url}");
                }
            }
        }
    }

    if text.is_empty() {
        text = match mt_lower.as_str() {
            "chat.photo" | "photo" | "2" | "32" => "[Hình ảnh]".into(),
            "chat.gif" | "gif" | "7" | "49" => "[Ảnh GIF]".into(),
            "chat.sticker" | "sticker" | "4" | "36" => "[Nhãn dán]".into(),
            "chat.doodle" | "doodle" | "5" | "37" => "[Hình vẽ]".into(),
            "chat.voice" | "voice" | "3" | "31" => "[Tin nhắn thoại]".into(),
            "chat.video" | "video" | "chat.video.msg" | "18" | "44" => "[Video]".into(),
            "chat.file" | "file" | "19" | "22" | "46" | "share.file" | "group.file" => {
                if let Some(ref name) = attachment_name {
                    format!("[Tập tin] {name}")
                } else {
                    "[Tập tin]".into()
                }
            }
            "chat.card" | "card" | "6" | "38" => "[Danh thiếp]".into(),
            "chat.recommended" | "recommended" => {
                if action_looks_like_link {
                    "[Liên kết]".into()
                } else {
                    "[Danh thiếp]".into()
                }
            }
            "chat.location" | "chat.location.new" | "17" | "43" => "[Vị trí]".into(),
            "chat.list.action" | "chat.webcontent" | "chat.webcontent.v2" => {
                "[Tin nhắn OA]".into()
            }
            "chat.poll" => "[Bình chọn]".into(),
            "chat.reminder" => "[Nhắc hẹn]".into(),
            "chat.ecard" => "[Thiệp chúc]".into(),
            "chat.link" | "link" | "40" | "share.link" => "[Liên kết]".into(),
            "chat.delete.everyone" | "-27" => "[Tin nhắn đã bị xóa]".into(),
            t if t.ends_with(".link") => "[Liên kết]".into(),
            t if t.starts_with("group.") || t.contains("group.action") => "[Thông báo nhóm]".into(),
            _ if attachment_url.is_some() => "[Hình ảnh / Tệp đính kèm]".into(),
            _ => String::new(),
        };
    }

    let has_last_msg_wrapper = it.get("lastMsg").is_some() || it.get("last_msg").is_some();
    let pick_fallback_id = |v: &Value| -> Option<String> {
        if has_last_msg_wrapper {
            return None;
        }
        pick_valid_msg_id(v, &["id"]).filter(|s| {
            thread_id_override.is_none_or(|tid| {
                let bare_tid = clean_group_id(tid);
                clean_bare_uid(s) != tid
                    && (bare_tid.is_empty() || clean_group_id(s) != bare_tid)
            })
        })
    };
    let (g_msg_id, cli_msg_id) = if is_undo {
        let content_obj = raw_content.and_then(unwrap_json_object);
        let content_g = content_obj.as_ref().and_then(|c| {
            pick_valid_msg_id(
                c,
                &["globalMsgId", "msgId", "gMsgID", "gMsgId", "realMsgId"],
            )
        });
        let content_c = content_obj.as_ref().and_then(|c| {
            pick_valid_msg_id(
                c,
                &["cliMsgId", "clientMsgId", "cMsgID", "cMsgId", "cliMsgIdUndo"],
            )
        });
        if content_g.is_some() || content_c.is_some() {
            (content_g, content_c)
        } else {
            (
                pick_valid_msg_id(it, &["msgId", "globalMsgId", "realMsgId"])
                    .or_else(|| pick_fallback_id(it)),
                pick_valid_msg_id(it, &["cliMsgId", "clientMsgId", "cMsgID", "cMsgId"]),
            )
        }
    } else {
        (
            pick_valid_msg_id(it, &["msgId", "globalMsgId", "realMsgId"])
                .or_else(|| pick_fallback_id(it)),
            pick_valid_msg_id(it, &["cliMsgId", "clientMsgId", "cMsgID", "cMsgId"]),
        )
    };
    let msg_id = g_msg_id.or_else(|| cli_msg_id.clone())?;
    if !is_tombstone && text.is_empty() && attachment_url.is_none() {
        for key in ["msg", "message", "description", "title"] {
            if let Some(candidate) = it.get(key).and_then(extract_content_text) {
                if !candidate.trim().is_empty() {
                    text = candidate;
                    break;
                }
            }
        }
        if text.is_empty() && has_non_empty_raw_content(raw_content) {
            text = "[Tin nhắn]".to_string();
        }
    }
    let is_e2ee = is_e2ee_message_payload(it, &msg_type) || is_zalo_e2ee_ciphertext(&text);
    if text.is_empty() && attachment_url.is_none() && !is_e2ee {
        return None;
    }

    let (thread_id, extracted_is_group) = match thread_id_override {
        Some(tid) => (
            tid.to_string(),
            in_group_bucket
                || is_group_flag(it)
                || pick_str(it, &["grid", "groupId"]).is_some_and(|s| s != "0"),
        ),
        None => extract_thread_id(it, in_group_bucket, my_uid, send2me_id)?,
    };
    let is_group_msg = extracted_is_group
        || msg_type.trim().to_ascii_lowercase().starts_with("group.")
        || pick_str(it, &["groupName"]).is_some();

    let uid_from =
        pick_str(it, &["uidFrom", "fromUid", "fromId", "senderId"]).unwrap_or_default();
    let is_outgoing = compute_is_outgoing(it, &uid_from, my_uid, send2me_id);
    let sender_name = if is_outgoing {
        "Bạn".to_string()
    } else {
        pick_str(it, &["dName", "displayName", "fromName", "senderName"])
            .unwrap_or_else(|| {
                if uid_from.is_empty() && !in_group_bucket {
                    thread_id.clone()
                } else {
                    uid_from.clone()
                }
            })
    };
    let ts = ["ts", "sendTime", "cliMsgId"]
        .into_iter()
        .find_map(|k| {
            it.get(k)
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
                .filter(|&n| n > 0)
        })
        .map(normalize_ts_ms)
        .unwrap_or_else(|| {
            if it.get("ts").is_some() {
                0
            } else {
                chrono::Utc::now().timestamp_millis()
            }
        });

    let quote = it
        .get("quote")
        .filter(|q| q.is_object())
        .map(parse_quote_object);

    let ttl_ms = it
        .get("ttl")
        .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
        .map(|n| n.max(0))
        .unwrap_or(0);

    if !is_tombstone && is_e2ee {
        let (reactions, reaction_actors) = extract_reactions_with_actors(it, my_uid);
        return Some((
            MessageDto {
                msg_id,
                cli_msg_id,
                thread_id,
                sender_id: if is_outgoing { my_uid.to_string() } else { uid_from },
                sender_name,
                text: E2EE_UNSUPPORTED_PLACEHOLDER.to_string(),
                msg_type: "chat.e2ee".to_string(),
                ts,
                is_outgoing,
                is_recalled: false,
                is_pinned: false,
                quote: None,
                reactions,
                attachment_url: None,
                attachment_name: None,
                mentions: Vec::new(),
                group_layout_id: None,
                urgency: 0,
                duration_ms: None,
                thumb_url: None,
                reaction_actors,
                text_styles: None,
                ttl_ms,
                saved_path: None,
            },
            is_group_msg,
        ));
    }

    let mentions = if is_tombstone {
        Vec::new()
    } else {
        extract_mentions(it)
    };
    let group_layout_id = if is_tombstone {
        None
    } else {
        extract_group_layout_id(it, raw_content)
    };
    let urgency = if is_tombstone { 0 } else { extract_urgency(it) };
    let duration_ms = if is_tombstone {
        None
    } else {
        extract_duration_ms(it, raw_content, &msg_type)
    };
    let thumb_url = if is_tombstone {
        None
    } else {
        special_card_thumb_url
            .or_else(|| extract_thumb_url(it, raw_content, &msg_type, attachment_url.as_deref()))
    };
    let text_styles = if is_tombstone {
        None
    } else {
        extract_text_styles(it, raw_content, &text)
    };

    let (reactions, reaction_actors) = extract_reactions_with_actors(it, my_uid);
    Some((
        MessageDto {
            msg_id,
            cli_msg_id,
            thread_id,
            sender_id: if is_outgoing { my_uid.to_string() } else { uid_from },
            sender_name,
            text,
            msg_type,
            ts,
            is_outgoing,
            is_recalled: is_tombstone,
            is_pinned: false,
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
        },
        is_group_msg,
    ))
}

pub fn parse_ws_event(ev: &WsEvent, my_uid: &str, send2me_id: &str) -> Vec<WsParsedAction> {
    let mut actions = Vec::new();
    let data = ev.payload.get("data").unwrap_or(&ev.payload);

    if matches!(
        ev.cmd,
        CMD_PUSH_MSG_1_1
            | CMD_PUSH_MSG_GROUP
            | CMD_PULL_MSG_1_1
            | CMD_PULL_MSG_GROUP
            | CMD_PULL_MSG_E2EE_1_1
            | CMD_PULL_MSG_513
            | CMD_PULL_MSG_514
            | CMD_PULL_MSG_515
            | CMD_PULL_MSG_E2EE_GROUP
            | CMD_PULL_MSG_517
            | CMD_PULL_MSG_518
            | CMD_PUSH_MISS_MSG
            | CMD_PUSH_MSG_E2EE_1_1
            | CMD_PUSH_MSG_E2EE_GROUP
            | CMD_GET_MSG
    ) {
        let is_group_cmd = matches!(
            ev.cmd,
            CMD_PUSH_MSG_GROUP
                | CMD_PULL_MSG_GROUP
                | CMD_PULL_MSG_E2EE_GROUP
                | CMD_PUSH_MSG_E2EE_GROUP
        );
        let is_e2ee_cmd = matches!(
            ev.cmd,
            CMD_PULL_MSG_E2EE_1_1
                | CMD_PULL_MSG_E2EE_GROUP
                | CMD_PUSH_MSG_E2EE_1_1
                | CMD_PUSH_MSG_E2EE_GROUP
        );
        let unwrapped = unwrap_json_value(data);
        let start_idx = actions.len();
        collect_messages_from_node(&unwrapped, is_group_cmd, my_uid, send2me_id, &mut actions);
        if is_e2ee_cmd {
            for act in &mut actions[start_idx..] {
                if let WsParsedAction::Message { ref mut msg, .. } = act {
                    let trimmed = msg.text.trim();
                    let looks_ciphertext = trimmed.is_empty()
                        || trimmed == "[Tin nhắn không hỗ trợ]"
                        || (trimmed.len() >= 32
                            && !trimmed.contains(char::is_whitespace)
                            && !trimmed.starts_with("http://")
                            && !trimmed.starts_with("https://")
                            && trimmed
                                .bytes()
                                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'=' | b'_' | b'-')));
                    if !msg.is_recalled
                        && (msg.msg_type == "chat.e2ee"
                            || is_zalo_e2ee_ciphertext(trimmed)
                            || (msg.attachment_url.is_none() && looks_ciphertext))
                    {
                        msg.msg_type = "chat.e2ee".to_string();
                        msg.text = E2EE_UNSUPPORTED_PLACEHOLDER.to_string();
                        msg.attachment_url = None;
                        msg.attachment_name = None;
                        msg.thumb_url = None;
                        msg.quote = None;
                        msg.mentions.clear();
                        msg.text_styles = None;
                    }
                }
            }
        }
        collect_clear_unreads_from_node(
            &unwrapped,
            is_group_cmd,
            my_uid,
            send2me_id,
            &mut actions,
        );
    } else if matches!(ev.cmd, CMD_CLEAR_UNREAD_1_1 | CMD_CLEAR_UNREAD_GROUP) {
        let is_group_cmd = ev.cmd == CMD_CLEAR_UNREAD_GROUP;
        let unwrapped = unwrap_json_value(data);
        if ev.has_chat_message_payload()
            || unwrapped.get("msgs").is_some()
            || unwrapped.get("groupMsgs").is_some()
            || unwrapped.get("pageMsgs").is_some()
        {
            collect_messages_from_node(&unwrapped, is_group_cmd, my_uid, send2me_id, &mut actions);
        }
        collect_clear_unreads_from_node(
            &unwrapped,
            is_group_cmd,
            my_uid,
            send2me_id,
            &mut actions,
        );
        if has_receipt_bucket(&unwrapped) {
            collect_receipts_from_node(
                &unwrapped,
                is_group_cmd,
                true,
                my_uid,
                send2me_id,
                &mut actions,
            );
        }
    } else if matches!(
        ev.cmd,
        CMD_REACTION_PUSH | CMD_REACTION_PULL_GROUP | CMD_CTRL_PUSH_CLEAR_REACT
    ) {
        collect_reactions_from_node(
            &ev.payload,
            ev.cmd == CMD_REACTION_PULL_GROUP,
            my_uid,
            send2me_id,
            &mut actions,
        );
        if ev.cmd == CMD_CTRL_PUSH_CLEAR_REACT {
            let unwrapped = unwrap_json_value(data);
            collect_clear_unreads_from_node(&unwrapped, false, my_uid, send2me_id, &mut actions);
            collect_controls_from_node(&ev.payload, my_uid, send2me_id, &mut actions);
        }
    } else if ev.cmd == CMD_CTRL_PULL_610 {
        collect_reactions_from_node(&ev.payload, false, my_uid, send2me_id, &mut actions);
        collect_controls_from_node(&ev.payload, my_uid, send2me_id, &mut actions);
    } else if matches!(
        ev.cmd,
        CMD_CTRL_PUSH_CTRL | CMD_CTRL_ACTION | CMD_CTRL_PULL_CTRL | CMD_CTRL_PULL_VOIP
    ) {
        collect_controls_from_node(&ev.payload, my_uid, send2me_id, &mut actions);
    } else if matches!(
        ev.cmd,
        CMD_DELIVERED_1_1
            | CMD_SEEN_1_1
            | CMD_PULL_ACK_GROUP
            | CMD_DELIVERED_GROUP
            | CMD_SEEN_GROUP
            | CMD_E2EE_DELIVER_SEEN_1_1
            | CMD_E2EE_DELIVER_SEEN_GROUP
    ) {
        let is_group_cmd = matches!(
            ev.cmd,
            CMD_DELIVERED_GROUP
                | CMD_SEEN_GROUP
                | CMD_PULL_ACK_GROUP
                | CMD_E2EE_DELIVER_SEEN_GROUP
        );
        let default_seen = matches!(ev.cmd, CMD_SEEN_1_1 | CMD_SEEN_GROUP) || ev.sub_cmd == 1;
        let receipt_data = unwrap_json_value(data);
        collect_clear_unreads_from_node(
            &receipt_data,
            is_group_cmd,
            my_uid,
            send2me_id,
            &mut actions,
        );
        collect_receipts_from_node(
            &receipt_data,
            is_group_cmd,
            default_seen,
            my_uid,
            send2me_id,
            &mut actions,
        );
    } else if ev.cmd != CMD_AUTHEN && ev.cmd != CMD_PING {
        if ev.has_chat_message_payload() {
            let unwrapped = unwrap_json_value(data);
            collect_messages_from_node(&unwrapped, false, my_uid, send2me_id, &mut actions);
            collect_clear_unreads_from_node(&unwrapped, false, my_uid, send2me_id, &mut actions);
        }
        for voip_ev in extract_voip_controls(&ev.payload) {
            actions.push(WsParsedAction::Voip(voip_ev));
        }
        for photo_ev in extract_photo_success_controls(&ev.payload) {
            actions.push(WsParsedAction::PhotoUploadDone(photo_ev));
        }
        for voice_ev in extract_voice_done_controls(&ev.payload) {
            actions.push(WsParsedAction::VoiceUploadDone(voice_ev));
        }
        for (file_id, file_url) in extract_file_done_controls(&ev.payload) {
            actions.push(WsParsedAction::FileUploadDone { file_id, file_url });
        }
    }
    actions
}

fn pick_str_only(v: &Value, keys: &[&str]) -> Option<String> {
    for k in keys {
        if let Some(Value::String(s)) = v.get(*k) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn parse_braceless_json_object(raw: &str) -> Option<Value> {
    let trimmed = raw.trim().trim_end_matches(',').trim();
    if trimmed.is_empty() || trimmed.starts_with('{') || trimmed.starts_with('[') {
        return None;
    }
    if !trimmed.contains(':') {
        return None;
    }
    let wrapped = format!("{{{trimmed}}}");
    serde_json::from_str::<Value>(&wrapped)
        .ok()
        .filter(Value::is_object)
}

fn unwrap_json_value(v: &Value) -> Value {
    match v {
        Value::String(s) => {
            let trimmed = s.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                serde_json::from_str::<Value>(trimmed).unwrap_or_else(|_| v.clone())
            } else if let Some(obj) = parse_braceless_json_object(trimmed) {
                obj
            } else {
                v.clone()
            }
        }
        other => other.clone(),
    }
}

fn has_truthy_self_flag(v: &Value) -> bool {
    [v.get("isSelf"), v.get("is_self")]
        .into_iter()
        .flatten()
        .any(|val| {
            val.as_bool() == Some(true)
                || val.as_i64().is_some_and(|n| n != 0)
                || val
                    .as_str()
                    .is_some_and(|s| matches!(s.trim(), "1" | "true" | "TRUE"))
        })
}

fn is_self_uid(uid: &str, my_uid: &str) -> bool {
    let trimmed = uid.trim();
    if trimmed.is_empty() || trimmed == "0" || my_uid.is_empty() {
        return false;
    }
    let clean = trimmed.split('_').next().unwrap_or(trimmed);
    trimmed == my_uid || clean == my_uid
}

fn is_self_receipt_uid(uid: &str, my_uid: &str) -> bool {
    let clean = clean_bare_uid(uid);
    if clean.is_empty() {
        return false;
    }
    clean == "0" || (!my_uid.is_empty() && clean == my_uid)
}

fn is_peer_receipt_uid(uid: &str, my_uid: &str) -> bool {
    let clean = clean_bare_uid(uid);
    !clean.is_empty() && clean != "0" && (my_uid.is_empty() || clean != my_uid)
}

fn pick_receipt_last_msg_id(item: &Value) -> Option<String> {
    pick_str(
        item,
        &["lastMsgId", "last_msg_id", "msgId", "globalMsgId", "realMsgId"],
    )
    .filter(|s| !s.is_empty() && s != "0" && !s.starts_with('-'))
}

fn has_receipt_bucket(node: &Value) -> bool {
    [
        "seens",
        "seenMsgs",
        "seen_msgs",
        "groupSeens",
        "group_seens",
        "delivereds",
        "deliverMsgs",
        "deliver_msgs",
        "deliveredMsgs",
        "groupDelivereds",
        "group_delivereds",
    ]
    .iter()
    .any(|k| node.get(*k).is_some())
}

fn parse_clear_unread_item(
    item: &Value,
    default_group: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    if let Some(raw_type) = item.get("type") {
        let parsed_type = raw_type
            .as_i64()
            .or_else(|| raw_type.as_str().and_then(|s| s.trim().parse::<i64>().ok()));
        if parsed_type.is_some_and(|t| t != 0) {
            return;
        }
    }

    let is_group = default_group
        || is_group_flag(item)
        || item.get("grid").is_some()
        || item.get("groupId").is_some();

    let raw_id = if is_group {
        pick_str(
            item,
            &[
                "idTo",
                "grid",
                "groupId",
                "toid",
                "toId",
                "threadId",
                "conversId",
                "id",
            ],
        )
    } else {
        pick_str(
            item,
            &[
                "idTo",
                "toid",
                "toId",
                "threadId",
                "conversId",
                "userId",
                "uid",
                "id",
            ],
        )
    };
    let Some(raw_id) = raw_id else {
        return;
    };
    let trimmed = raw_id.trim();
    if trimmed.is_empty() || trimmed.starts_with('-') {
        return;
    }

    let thread_id = if is_group
        || trimmed.starts_with("group_")
        || trimmed.starts_with('g')
        || trimmed.starts_with('G')
    {
        clean_group_id(trimmed).to_string()
    } else {
        let clean = clean_bare_uid(trimmed);
        if !send2me_id.is_empty() && (clean == "0" || (!my_uid.is_empty() && clean == my_uid)) {
            send2me_id.to_string()
        } else {
            clean
        }
    };
    if thread_id.is_empty()
        || thread_id == "0"
        || thread_id.starts_with('-')
        || (!is_group
            && !my_uid.is_empty()
            && thread_id == my_uid
            && send2me_id.is_empty())
    {
        return;
    }

    out.push(WsParsedAction::Read {
        thread_id,
        is_unread: false,
        last_msg_id: pick_receipt_last_msg_id(item),
    });
}

fn collect_clear_unreads_from_node(
    node: &Value,
    default_group: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let mut visited = false;
    for key in ["clearUnreads", "clear_unreads"] {
        if let Some(raw) = node.get(key) {
            visited = true;
            let unwrapped = unwrap_json_value(raw);
            if let Some(arr) = unwrapped.as_array() {
                for item in arr {
                    parse_clear_unread_item(item, default_group, my_uid, send2me_id, out);
                }
            }
        }
    }
    if !visited {
        if let Some(inner) = node.get("data") {
            let unwrapped = unwrap_json_value(inner);
            if unwrapped.is_object() {
                for key in ["clearUnreads", "clear_unreads"] {
                    if let Some(raw) = unwrapped.get(key) {
                        let arr_val = unwrap_json_value(raw);
                        if let Some(arr) = arr_val.as_array() {
                            for item in arr {
                                parse_clear_unread_item(
                                    item,
                                    default_group,
                                    my_uid,
                                    send2me_id,
                                    out,
                                );
                            }
                        }
                    }
                }
            }
        }
    }
}

fn extract_receipt_uids(item: &Value, keys: &[&str]) -> Option<Vec<String>> {
    let raw = keys.iter().find_map(|k| item.get(*k))?;
    let unwrapped = unwrap_json_value(raw);
    let arr = unwrapped.as_array()?;
    if arr.is_empty() {
        return None;
    }
    let mut out = Vec::with_capacity(arr.len());
    for v in arr {
        let s = match v {
            Value::String(s) => s.trim().to_string(),
            Value::Number(n) => n.to_string(),
            Value::Object(_) => pick_str(v, &["uid", "userId", "id"]).unwrap_or_default(),
            _ => String::new(),
        };
        if !s.is_empty() {
            out.push(s);
        }
    }
    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn extract_seen_uids(item: &Value) -> Option<Vec<String>> {
    extract_receipt_uids(item, &["seenUids", "seen_uids"])
}

fn parse_receipt_item(
    item: &Value,
    is_group_cmd: bool,
    is_seen: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let is_group = is_group_cmd
        || item.get("grid").is_some()
        || item.get("groupId").is_some()
        || is_group_flag(item);

    let parsed_ts = ["seenTs", "actionTs", "ts", "msgTs", "sendTime"]
        .iter()
        .find_map(|k| {
            item.get(*k)
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
        })
        .or_else(|| {
            item.get("cliMsgId")
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()))
                .filter(|n| *n >= 1_000_000_000)
        })
        .map(normalize_ts_ms)
        .unwrap_or_else(|| chrono::Utc::now().timestamp_millis());

    let is_self_flag = has_truthy_self_flag(item);
    let seen_uids = extract_seen_uids(item);
    let delivered_uids = extract_receipt_uids(item, &["deliveredUids", "delivered_uids"]);
    let item_seen_flag = item.get("seen").is_some_and(value_as_bool_flag);
    let is_seen = is_seen || item_seen_flag;
    let last_msg_id = pick_receipt_last_msg_id(item);

    if is_group {
        let Some(raw_gid) = pick_str(
            item,
            &["grid", "groupId", "idTo", "toid", "toId", "threadId", "conversId"],
        ) else {
            return;
        };
        let thread_id = clean_group_id(&raw_gid).to_string();
        if thread_id.is_empty() || thread_id == "0" || thread_id.starts_with('-') {
            return;
        }

        let (has_self, has_peer) = if let Some(ref uids) = seen_uids {
            let self_in_list = uids.iter().any(|u| is_self_receipt_uid(u, my_uid));
            let peer_in_list = uids.iter().any(|u| is_peer_receipt_uid(u, my_uid));
            (is_self_flag || self_in_list, peer_in_list)
        } else if let Some(ref uids) = delivered_uids {
            let self_in_list = uids.iter().any(|u| is_self_receipt_uid(u, my_uid));
            let peer_in_list = uids.iter().any(|u| is_peer_receipt_uid(u, my_uid));
            (is_self_flag || self_in_list, peer_in_list)
        } else {
            let uid_from = pick_str(item, &["uidFrom", "fromUid", "fromId"]).unwrap_or_default();
            let self_from = is_self_receipt_uid(&uid_from, my_uid);
            let has_self = is_self_flag || self_from;
            let has_peer =
                !has_self && (uid_from.is_empty() || is_peer_receipt_uid(&uid_from, my_uid));
            (has_self, has_peer)
        };

        if is_seen && has_self {
            out.push(WsParsedAction::Read {
                thread_id: thread_id.clone(),
                is_unread: false,
                last_msg_id: last_msg_id.clone(),
            });
        }
        if has_peer {
            out.push(WsParsedAction::PeerSeen {
                thread_id,
                seen_ts: parsed_ts,
                is_delivered_only: !is_seen,
            });
        }
        return;
    }

    let delivered_peer_uid = delivered_uids.as_ref().and_then(|uids| {
        uids.iter()
            .map(|u| clean_bare_uid(u))
            .find(|u| is_peer_receipt_uid(u, my_uid))
    });

    if let Some(ref uids) = seen_uids {
        let Some(thread_id) = [
            "idTo",
            "toid",
            "toId",
            "uidFrom",
            "fromUid",
            "fromId",
            "userId",
            "threadId",
            "conversId",
        ]
        .iter()
        .filter_map(|k| pick_str(item, &[k]))
        .map(|s| clean_bare_uid(&s))
        .find(|s| is_peer_receipt_uid(s, my_uid))
        .or_else(|| extract_thread_id(item, false, my_uid, send2me_id).map(|(t, _)| t))
        .or_else(|| delivered_peer_uid.clone())
        .or_else(|| {
            uids.iter()
                .map(|u| clean_bare_uid(u))
                .find(|u| is_peer_receipt_uid(u, my_uid))
        }) else {
            return;
        };
        let has_self = is_self_flag || uids.iter().any(|u| is_self_receipt_uid(u, my_uid));
        let has_peer = uids.iter().any(|u| is_peer_receipt_uid(u, my_uid));
        if is_seen && has_self {
            out.push(WsParsedAction::Read {
                thread_id: thread_id.clone(),
                is_unread: false,
                last_msg_id: last_msg_id.clone(),
            });
        }
        if has_peer {
            out.push(WsParsedAction::PeerSeen {
                thread_id,
                seen_ts: parsed_ts,
                is_delivered_only: !is_seen,
            });
        }
        return;
    }

    let uid_from = pick_str(item, &["uidFrom", "fromUid", "fromId"]).unwrap_or_default();
    let reader_is_self = is_self_flag || is_self_receipt_uid(&uid_from, my_uid);

    if reader_is_self {
        if !is_seen {
            return;
        }
        let target_thread = [
            "idTo",
            "toid",
            "toId",
            "threadId",
            "conversId",
            "userId",
            "uidFrom",
            "fromUid",
            "fromId",
        ]
        .iter()
        .filter_map(|k| pick_str(item, &[k]))
        .map(|s| clean_bare_uid(&s))
        .find(|s| is_peer_receipt_uid(s, my_uid))
        .or(delivered_peer_uid)
        .or_else(|| {
            if !send2me_id.is_empty() {
                let id_to = pick_str(item, &["idTo", "toid", "toId"])
                    .map(|s| clean_bare_uid(&s))
                    .unwrap_or_default();
                if id_to == send2me_id
                    || id_to == "0"
                    || (!my_uid.is_empty() && id_to == my_uid)
                {
                    return Some(send2me_id.to_string());
                }
            }
            None
        });
        if let Some(thread_id) = target_thread {
            out.push(WsParsedAction::Read {
                thread_id,
                is_unread: false,
                last_msg_id,
            });
        }
        return;
    }

    let Some(thread_id) = [
        "idTo",
        "toid",
        "toId",
        "uidFrom",
        "fromUid",
        "fromId",
        "userId",
        "threadId",
        "conversId",
    ]
    .iter()
    .filter_map(|k| pick_str(item, &[k]))
    .map(|s| clean_bare_uid(&s))
    .find(|s| is_peer_receipt_uid(s, my_uid))
    .or_else(|| extract_thread_id(item, false, my_uid, send2me_id).map(|(t, _)| t))
    .or(delivered_peer_uid) else {
        return;
    };

    out.push(WsParsedAction::PeerSeen {
        thread_id,
        seen_ts: parsed_ts,
        is_delivered_only: !is_seen,
    });
}

fn collect_receipts_from_node(
    node: &Value,
    is_group_cmd: bool,
    default_seen: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let buckets: &[(&str, bool, Option<bool>)] = &[
        ("seens", true, None),
        ("seenMsgs", true, None),
        ("seen_msgs", true, None),
        ("groupSeens", true, Some(true)),
        ("group_seens", true, Some(true)),
        ("delivereds", false, None),
        ("deliverMsgs", false, None),
        ("deliver_msgs", false, None),
        ("deliveredMsgs", false, None),
        ("groupDelivereds", false, Some(true)),
        ("group_delivereds", false, Some(true)),
    ];
    let mut matched_bucket = false;
    for (key, is_seen, force_group) in buckets {
        if let Some(raw) = node.get(*key) {
            let unwrapped = unwrap_json_value(raw);
            if let Some(arr) = unwrapped.as_array() {
                matched_bucket = true;
                let bucket_group = force_group.unwrap_or(is_group_cmd);
                for item in arr {
                    parse_receipt_item(item, bucket_group, *is_seen, my_uid, send2me_id, out);
                }
            }
        }
    }
    if matched_bucket {
        return;
    }
    if node.get("clearUnreads").is_some()
        || node.get("clear_unreads").is_some()
        || node.get("msgs").is_some()
        || node.get("groupMsgs").is_some()
    {
        return;
    }

    if let Some(arr) = node.as_array() {
        for item in arr {
            parse_receipt_item(item, is_group_cmd, default_seen, my_uid, send2me_id, out);
        }
    } else if node.is_object() {
        let is_seen =
            default_seen || node.get("seenUids").is_some() || node.get("seen_uids").is_some();
        parse_receipt_item(node, is_group_cmd, is_seen, my_uid, send2me_id, out);
    }
}

fn collect_messages_from_node(
    node: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    collect_messages_from_node_inner(node, in_group_bucket, my_uid, send2me_id, 3, out);
}

fn collect_messages_from_node_inner(
    node: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
    depth: u8,
    out: &mut Vec<WsParsedAction>,
) {
    let unwrapped = unwrap_json_value(node);
    let mut found_bucket = false;
    for (key, bucket_group) in [
        ("msgs", in_group_bucket),
        ("strangerMsgs", false),
        ("strangers", false),
        ("otherMsgs", false),
        ("pageMsgs", false),
        ("lastMsgs", in_group_bucket),
        ("groupMsgs", true),
    ] {
        if let Some(raw) = unwrapped.get(key) {
            let bucket_val = unwrap_json_value(raw);
            if let Some(arr) = bucket_val.as_array() {
                found_bucket = true;
                for item in arr {
                    push_single_item(item, bucket_group, my_uid, send2me_id, out);
                }
            }
        }
    }
    if depth > 0 {
        if let Some(inner_data) = unwrapped.get("data") {
            let inner_unwrapped = unwrap_json_value(inner_data);
            let is_single_msg = unwrapped.get("msgId").is_some()
                || unwrapped.get("cliMsgId").is_some()
                || unwrapped.get("content").is_some();
            if !is_single_msg && (inner_unwrapped.is_object() || inner_unwrapped.is_array()) {
                let before = out.len();
                collect_messages_from_node_inner(
                    &inner_unwrapped,
                    in_group_bucket,
                    my_uid,
                    send2me_id,
                    depth - 1,
                    out,
                );
                if out.len() > before {
                    found_bucket = true;
                }
            }
        }
    }
    if !found_bucket
        && unwrapped.is_object()
        && (unwrapped.get("msgId").is_some()
            || unwrapped.get("cliMsgId").is_some()
            || unwrapped.get("content").is_some())
    {
        push_single_item(&unwrapped, in_group_bucket, my_uid, send2me_id, out);
    }
    if let Some(arr) = unwrapped.as_array() {
        for item in arr {
            push_single_item(item, in_group_bucket, my_uid, send2me_id, out);
        }
    }
}

fn is_reaction_message_item(item: &Value) -> bool {
    if pick_str(item, &["msgType", "type"])
        .is_some_and(|t| t.eq_ignore_ascii_case("chat.reaction"))
    {
        return true;
    }
    if let Some(content) = item.get("content").and_then(unwrap_json_object) {
        if content.get("rMsg").is_some()
            && (content.get("rIcon").is_some() || content.get("rType").is_some())
        {
            return true;
        }
        if content
            .get("params")
            .and_then(unwrap_json_object)
            .is_some_and(|params| {
                params.get("rMsg").is_some()
                    && (params.get("rIcon").is_some() || params.get("rType").is_some())
            })
        {
            return true;
        }
    }
    false
}

fn parse_chat_delete_item(
    item: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let outer_group = in_group_bucket
        || is_group_flag(item)
        || item.get("grid").is_some()
        || item.get("groupId").is_some();
    let Some(raw_content) = item.get("content") else {
        return;
    };
    let unwrapped = unwrap_json_value(raw_content);
    let entries: Vec<Value> = match unwrapped {
        Value::Array(arr) => arr
            .into_iter()
            .filter_map(|v| unwrap_json_object(&v))
            .collect(),
        Value::Object(_) => vec![unwrapped],
        _ => Vec::new(),
    };
    let outer_ts = item
        .get("ts")
        .and_then(parse_json_i64)
        .filter(|&t| t > 0)
        .map(normalize_ts_ms);

    for del in entries {
        let del_type = del.get("type").and_then(parse_json_i64);
        let is_group = outer_group
            || is_group_flag(&del)
            || del.get("grid").is_some()
            || del.get("groupId").is_some()
            || matches!(del_type, Some(3 | 4));

        let thread_id = if is_group {
            pick_str(
                &del,
                &[
                    "grid",
                    "groupId",
                    "uidTo",
                    "destId",
                    "idTo",
                    "toid",
                    "toId",
                    "threadId",
                    "conversId",
                ],
            )
            .map(|s| clean_group_id(&s).to_string())
            .filter(|s| !s.is_empty() && s != "0" && s != "-1")
            .or_else(|| extract_thread_id(item, true, my_uid, send2me_id).map(|(t, _)| t))
        } else {
            let uid_to = pick_str(&del, &["uidTo", "idTo", "destId", "toid", "toId"])
                .map(|s| clean_bare_uid(&s))
                .unwrap_or_default();
            let uid_from = pick_str(&del, &["uidFrom", "fromUid", "ownerId"])
                .map(|s| clean_bare_uid(&s))
                .unwrap_or_default();
            if !send2me_id.is_empty()
                && (uid_to == send2me_id
                    || uid_from == send2me_id
                    || (uid_to == "0" && uid_from == "0"))
            {
                Some(send2me_id.to_string())
            } else if !uid_to.is_empty()
                && uid_to != "0"
                && uid_to != "-1"
                && (my_uid.is_empty() || !is_self_uid(&uid_to, my_uid))
            {
                Some(uid_to)
            } else if !uid_from.is_empty()
                && uid_from != "0"
                && uid_from != "-1"
                && (my_uid.is_empty() || !is_self_uid(&uid_from, my_uid))
            {
                Some(uid_from)
            } else {
                extract_thread_id(item, false, my_uid, send2me_id).map(|(t, _)| t)
            }
        };
        let Some(thread_id) = thread_id.filter(|s| !s.is_empty() && s != "0" && s != "-1") else {
            continue;
        };

        let action_type = del.get("actionType").and_then(parse_json_i64).unwrap_or(0);
        let for_everyone = action_type == 1;
        let msg_id = pick_str(&del, &["globalDelMsgId", "globalMsgId", "msgId"])
            .filter(|s| !s.is_empty() && s != "0" && s != "-1");
        let cli_msg_id = pick_str(&del, &["clientDelMsgId", "cliMsgId", "clientMsgId"])
            .filter(|s| !s.is_empty() && s != "0" && s != "-1");

        match del_type {
            Some(2 | 4) => {
                let delete_before_ts = del
                    .get("msgDelTime")
                    .or_else(|| del.get("ts"))
                    .and_then(parse_json_i64)
                    .filter(|&t| t > 0)
                    .map(normalize_ts_ms)
                    .or(outer_ts);
                out.push(WsParsedAction::Deleted {
                    thread_id,
                    msg_id: None,
                    cli_msg_id: None,
                    for_everyone,
                    delete_before_ts,
                });
            }
            Some(1 | 3) | None if msg_id.is_some() || cli_msg_id.is_some() => {
                out.push(WsParsedAction::Deleted {
                    thread_id,
                    msg_id,
                    cli_msg_id,
                    for_everyone,
                    delete_before_ts: None,
                });
            }
            _ => {}
        }
    }
}

fn push_single_item(
    item: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let owned_item;
    let effective = if item.is_string() {
        owned_item = unwrap_json_value(item);
        &owned_item
    } else {
        item
    };
    if normalize_msg_type(effective)
        .trim()
        .eq_ignore_ascii_case("chat.delete")
    {
        parse_chat_delete_item(effective, in_group_bucket, my_uid, send2me_id, out);
        return;
    }
    if is_reaction_message_item(effective) {
        parse_reaction_item(effective, in_group_bucket, my_uid, send2me_id, out);
        return;
    }
    if let Some((thread_id, poll_id)) =
        extract_poll_activity_update(effective, in_group_bucket, my_uid, send2me_id)
    {
        out.push(WsParsedAction::PollUpdated { thread_id, poll_id });
        return;
    }
    if let Some((msg, is_group)) =
        parse_chat_message_with_group(effective, None, my_uid, send2me_id, in_group_bucket)
    {
        let mt_low = msg.msg_type.trim().to_ascii_lowercase();
        if msg.is_recalled && !matches!(mt_low.as_str(), "chat.delete.everyone" | "-27") {
            out.push(WsParsedAction::Recalled {
                thread_id: msg.thread_id,
                msg_id: msg.msg_id,
                cli_msg_id: msg.cli_msg_id,
            });
        } else {
            out.push(WsParsedAction::Message {
                msg: Box::new(msg),
                is_group,
            });
        }
    }
}

fn unwrap_reaction_container(node: &Value) -> Value {
    let mut cur = unwrap_json_value(node);
    for _ in 0..3 {
        if cur.get("reacts").is_some()
            || cur.get("reactGroups").is_some()
            || cur.get("rMsg").is_some()
            || cur.get("rIcon").is_some()
            || cur.get("content").is_some()
            || cur.is_array()
        {
            break;
        }
        match cur.get("data") {
            Some(inner) => {
                let unwrapped = unwrap_json_value(inner);
                if unwrapped.is_object() || unwrapped.is_array() {
                    cur = unwrapped;
                } else {
                    break;
                }
            }
            None => break,
        }
    }
    cur
}

fn pick_raw_icon_str(v: &Value) -> Option<String> {
    for k in ["rIcon", "icon", "emoji"] {
        if let Some(val) = v.get(k) {
            if let Some(s) = val.as_str() {
                return Some(s.trim().to_string());
            }
        }
    }
    None
}

pub(crate) fn parse_reaction_item(
    item: &Value,
    in_group_bucket: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let is_group = in_group_bucket
        || is_group_flag(item)
        || item.get("grid").is_some()
        || item.get("groupId").is_some();

    let content_obj = item.get("content").and_then(unwrap_json_object);
    let content_params = content_obj
        .as_ref()
        .and_then(|c| c.get("params"))
        .and_then(unwrap_json_object);
    let src = if let Some(ref p) = content_params {
        if p.get("rMsg").is_some() || p.get("rIcon").is_some() || p.get("rType").is_some() {
            p
        } else {
            content_obj.as_ref().unwrap_or(item)
        }
    } else {
        content_obj.as_ref().unwrap_or(item)
    };

    let uid_from = pick_str(item, &["uidFrom", "fromUid", "fromId", "senderId"])
        .or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["uidFrom", "fromUid", "fromId"]))
        })
        .map(|s| clean_bare_uid(&s))
        .unwrap_or_default();
    let is_self = has_truthy_self_flag(item) || is_self_reaction_uid(&uid_from, my_uid);
    let actor_id = if is_self {
        if !my_uid.is_empty() {
            Some(my_uid.to_string())
        } else {
            Some("0".to_string())
        }
    } else if !uid_from.is_empty() && uid_from != "0" {
        Some(uid_from.clone())
    } else {
        None
    };

    let id_to = pick_str(item, &["idTo", "toid", "toId"])
        .map(|s| clean_bare_uid(&s))
        .unwrap_or_default();

    let thread_id = if is_group {
        pick_str(
            item,
            &["grid", "groupId", "idTo", "toid", "toId", "threadId", "conversId"],
        )
        .filter(|s| s != "0")
        .map(|s| clean_group_id(&s).to_string())
    } else if !send2me_id.is_empty()
        && (id_to == send2me_id
            || uid_from == send2me_id
            || (is_self && (id_to.is_empty() || id_to == "0" || id_to == my_uid)))
    {
        Some(send2me_id.to_string())
    } else if is_self {
        if !id_to.is_empty() && id_to != "0" && (my_uid.is_empty() || id_to != my_uid) {
            Some(id_to.clone())
        } else {
            extract_thread_id(item, false, my_uid, send2me_id).map(|(t, _)| t)
        }
    } else if !uid_from.is_empty() && uid_from != "0" && (my_uid.is_empty() || uid_from != my_uid) {
        Some(uid_from.clone())
    } else if !id_to.is_empty() && id_to != "0" && (my_uid.is_empty() || id_to != my_uid) {
        Some(id_to.clone())
    } else {
        extract_thread_id(item, false, my_uid, send2me_id).map(|(t, _)| t)
    };

    let Some(tid) = thread_id.filter(|t| !t.is_empty() && t != "0") else {
        return;
    };

    let r_type = src
        .get("rType")
        .or_else(|| content_obj.as_ref().and_then(|c| c.get("rType")))
        .or_else(|| item.get("rType"))
        .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse().ok()));
    let raw_icon = pick_raw_icon_str(src)
        .or_else(|| content_obj.as_ref().and_then(pick_raw_icon_str))
        .or_else(|| pick_raw_icon_str(item));
    let is_remove_icon = raw_icon.as_deref().is_some_and(|s| {
        matches!(
            s.trim().to_ascii_lowercase().as_str(),
            "" | "/-none" | "/-remove" | "none"
        )
    });
    let removed = r_type == Some(-1) || is_remove_icon;
    let emoji = if removed {
        None
    } else {
        reaction_to_emoji(raw_icon.as_deref().unwrap_or(""), r_type)
    };
    if !removed && emoji.is_none() {
        return;
    }

    let reaction_msg_id = pick_str(item, &["msgId", "actionId"])
        .filter(|s| !s.is_empty() && s != "0");

    let event_cli_msg_id = pick_str(item, &["cliMsgId", "clientId"])
        .or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["cliMsgId", "clientId"]))
        })
        .or_else(|| pick_str(src, &["cliMsgId", "clientId"]))
        .or_else(|| reaction_msg_id.as_ref().map(|m| format!("mid:{m}")))
        .filter(|s| !s.is_empty() && s != "0" && s != "mid:0");

    let r_count = src
        .get("rCount")
        .or_else(|| src.get("count"))
        .or_else(|| content_obj.as_ref().and_then(|c| c.get("rCount").or_else(|| c.get("count"))))
        .or_else(|| item.get("rCount").or_else(|| item.get("count")))
        .and_then(parse_json_i64)
        .filter(|&n| n > 0)
        .map(|n| (n as u32).min(99));

    if let Some(raw_r_msg) = src
        .get("rMsg")
        .or_else(|| content_obj.as_ref().and_then(|c| c.get("rMsg")))
        .or_else(|| item.get("rMsg"))
    {
        let unwrapped_r_msg = unwrap_json_value(raw_r_msg);
        let entries: Vec<&Value> = match &unwrapped_r_msg {
            Value::Array(arr) => arr.iter().collect(),
            Value::Object(_) => vec![&unwrapped_r_msg],
            _ => Vec::new(),
        };
        for entry in entries {
            let g_id =
                pick_str(entry, &["gMsgID", "gMsgId", "globalMsgId", "msgId"]).filter(|s| s != "0");
            let c_id = pick_str(entry, &["cMsgID", "cMsgId", "cliMsgId", "clientMsgId"])
                .filter(|s| s != "0");
            let Some(primary_id) = g_id.or_else(|| c_id.clone()) else {
                continue;
            };
            let entry_count = entry
                .get("rCount")
                .or_else(|| entry.get("count"))
                .and_then(parse_json_i64)
                .filter(|&n| n > 0)
                .map(|n| (n as u32).min(99))
                .or(r_count);
            out.push(WsParsedAction::Reaction {
                thread_id: tid.clone(),
                is_group,
                msg_id: primary_id,
                cli_msg_id: c_id,
                reaction_msg_id: reaction_msg_id.clone(),
                event_cli_msg_id: event_cli_msg_id.clone(),
                actor_id: actor_id.clone(),
                emoji: emoji.clone(),
                me: is_self,
                removed,
                count: entry_count,
            });
        }
        return;
    }

    let g_id = pick_str(src, &["globalMsgId", "gMsgID", "gMsgId", "msgId"])
        .or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["globalMsgId", "gMsgID", "gMsgId", "msgId"]))
        })
        .or_else(|| pick_str(item, &["globalMsgId", "gMsgID", "gMsgId", "msgId"]))
        .filter(|s| s != "0");
    let c_id = pick_str(src, &["cMsgID", "cMsgId", "cliMsgId", "clientMsgId"])
        .or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["cMsgID", "cMsgId", "cliMsgId", "clientMsgId"]))
        })
        .or_else(|| pick_str(item, &["cMsgID", "cMsgId", "cliMsgId", "clientMsgId"]))
        .filter(|s| s != "0");
    if let Some(primary_id) = g_id.or_else(|| c_id.clone()) {
        out.push(WsParsedAction::Reaction {
            thread_id: tid,
            is_group,
            msg_id: primary_id,
            cli_msg_id: c_id,
            reaction_msg_id,
            event_cli_msg_id,
            actor_id,
            emoji,
            me: is_self,
            removed,
            count: r_count,
        });
    }
}

pub(crate) fn collect_reactions_from_node(
    node: &Value,
    default_group: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let effective = unwrap_reaction_container(node);
    let mut handled_bucket = false;

    if let Some(raw_reacts) = effective.get("reacts") {
        let unwrapped = unwrap_json_value(raw_reacts);
        if let Some(arr) = unwrapped.as_array() {
            handled_bucket = true;
            for item in arr {
                parse_reaction_item(item, false, my_uid, send2me_id, out);
            }
        }
    }
    if let Some(raw_groups) = effective.get("reactGroups") {
        let unwrapped = unwrap_json_value(raw_groups);
        if let Some(arr) = unwrapped.as_array() {
            handled_bucket = true;
            for item in arr {
                parse_reaction_item(item, true, my_uid, send2me_id, out);
            }
        }
    }
    if handled_bucket {
        return;
    }

    if let Some(arr) = effective.as_array() {
        for item in arr {
            parse_reaction_item(item, default_group, my_uid, send2me_id, out);
        }
    } else if effective.is_object()
        && (effective.get("rMsg").is_some()
            || effective.get("rIcon").is_some()
            || is_reaction_message_item(&effective))
    {
        parse_reaction_item(&effective, default_group, my_uid, send2me_id, out);
    }
}

fn has_controls_array(v: &Value) -> bool {
    v.get("controls").and_then(Value::as_array).is_some()
        || v.get("actions").and_then(Value::as_array).is_some()
}

fn value_wraps_controls(v: &Value) -> bool {
    has_controls_array(v)
        || v.is_array()
        || v.get("data")
            .is_some_and(|inner| has_controls_array(inner) || inner.is_array())
}

fn unwrap_control_container(mut node: &Value) -> &Value {
    for _ in 0..3 {
        if has_controls_array(node)
            || node.get("act_type").is_some()
            || node.get("content").is_some()
        {
            break;
        }
        let data_wraps_controls = node.get("data").is_some_and(value_wraps_controls);
        let is_direct_typed_control = node
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
            && !data_wraps_controls;
        if is_direct_typed_control {
            break;
        }
        match node.get("data") {
            Some(inner) if inner.is_object() || inner.is_array() => node = inner,
            _ => break,
        }
    }
    node
}

pub fn parse_voip_control_item(item: &Value) -> Option<VoipControlEvent> {
    let is_voip = |node: &Value| {
        pick_str(node, &["act_type", "type"])
            .is_some_and(|s| s.eq_ignore_ascii_case("voip"))
    };
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let (src, fallback) = if let Some(ref c) = content_obj {
        if is_voip(c) {
            (c, Some(item))
        } else if is_voip(item) {
            (item, Some(c))
        } else {
            return None;
        }
    } else if is_voip(item) {
        (item, None)
    } else {
        return None;
    };

    let act = pick_str(src, &["act", "action"])
        .or_else(|| fallback.and_then(|f| pick_str(f, &["act", "action"])))
        .unwrap_or_default();
    let raw_data = src
        .get("data")
        .or_else(|| fallback.and_then(|f| f.get("data").or(Some(f))))
        .unwrap_or(&Value::Null);
    let data = match raw_data {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('{') || trimmed.starts_with('[') {
                serde_json::from_str::<Value>(trimmed).unwrap_or_else(|_| raw_data.clone())
            } else {
                raw_data.clone()
            }
        }
        other => other.clone(),
    };
    Some(VoipControlEvent { act, data })
}

pub fn extract_voip_controls(node: &Value) -> Vec<VoipControlEvent> {
    let mut items: Vec<&Value> = Vec::new();
    let inner = unwrap_control_container(node);
    let controls_owned = inner
        .get("controls")
        .filter(|v| v.is_string())
        .map(unwrap_json_value);
    let actions_owned = inner
        .get("actions")
        .filter(|v| v.is_string())
        .map(unwrap_json_value);
    let mut matched_bucket = false;
    if let Some(arr) = inner
        .get("controls")
        .and_then(Value::as_array)
        .or_else(|| controls_owned.as_ref().and_then(Value::as_array))
    {
        matched_bucket = true;
        items.extend(arr.iter());
    }
    if let Some(arr) = inner
        .get("actions")
        .and_then(Value::as_array)
        .or_else(|| actions_owned.as_ref().and_then(Value::as_array))
    {
        matched_bucket = true;
        items.extend(arr.iter());
    }
    if !matched_bucket {
        if let Some(arr) = inner.as_array() {
            items.extend(arr.iter());
        } else if inner.is_object() {
            items.push(inner);
        }
    }
    items
        .into_iter()
        .filter_map(parse_voip_control_item)
        .collect()
}

fn clean_ctrl_url(raw: Option<String>) -> String {
    let Some(s) = raw else {
        return String::new();
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains(r"\/") {
        trimmed.replace(r"\/", "/")
    } else {
        trimmed.to_string()
    }
}

fn pick_u64_field(node: &Value, keys: &[&str]) -> u64 {
    for key in keys {
        if let Some(val) = node.get(*key) {
            if let Some(n) = val
                .as_u64()
                .or_else(|| val.as_i64().filter(|&x| x >= 0).map(|x| x as u64))
                .or_else(|| val.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
            {
                return n;
            }
        }
    }
    0
}

fn collect_control_items(node: &Value) -> Vec<&Value> {
    let mut items: Vec<&Value> = Vec::new();
    let inner = unwrap_control_container(node);
    if let Some(arr) = inner.get("controls").and_then(Value::as_array) {
        items.extend(arr.iter());
    } else if let Some(arr) = inner.get("actions").and_then(Value::as_array) {
        items.extend(arr.iter());
    } else if let Some(arr) = inner.as_array() {
        items.extend(arr.iter());
    } else if inner.is_object() {
        items.push(inner);
    }
    items
}

pub fn parse_file_done_control_item(item: &Value) -> Option<(String, String)> {
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let act_type = content_obj
        .as_ref()
        .and_then(|c| pick_str_only(c, &["act_type", "type"]))
        .or_else(|| pick_str_only(item, &["act_type", "type"]))?;
    if !act_type.eq_ignore_ascii_case("file_done") && !act_type.eq_ignore_ascii_case("video_done") {
        return None;
    }

    let data_node = content_obj
        .as_ref()
        .and_then(|c| c.get("data"))
        .or_else(|| item.get("data"))
        .map(unwrap_json_value)
        .unwrap_or(Value::Null);

    let file_id = content_obj
        .as_ref()
        .and_then(|c| pick_str(c, &["fileId", "file_id"]))
        .or_else(|| pick_str(&data_node, &["fileId", "file_id"]))
        .or_else(|| pick_str(item, &["fileId", "file_id"]))
        .filter(|id| !id.is_empty() && id != "-1" && id != "0")?;

    let raw_url = pick_str(&data_node, &["url", "fileUrl", "file_url", "href"])
        .or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["url", "fileUrl", "file_url", "href"]))
        })
        .or_else(|| pick_str(item, &["url", "fileUrl", "file_url", "href"]))?;

    let clean_url = clean_ctrl_url(Some(raw_url));
    if clean_url.is_empty() {
        return None;
    }
    Some((file_id, clean_url))
}

pub fn extract_file_done_controls(node: &Value) -> Vec<(String, String)> {
    collect_control_items(node)
        .into_iter()
        .filter_map(parse_file_done_control_item)
        .collect()
}

pub fn parse_photo_success_control_item(item: &Value) -> Option<PhotoUploadDoneEvent> {
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let act_type = content_obj
        .as_ref()
        .and_then(|c| pick_str_only(c, &["act_type", "type"]))
        .or_else(|| pick_str_only(item, &["act_type", "type"]))?;
    if !act_type.eq_ignore_ascii_case("photo_success") {
        return None;
    }

    if content_obj
        .as_ref()
        .and_then(|c| pick_str_only(c, &["act", "action"]))
        .or_else(|| pick_str_only(item, &["act", "action"]))
        .is_some_and(|act| !act.eq_ignore_ascii_case("photo"))
    {
        return None;
    }

    let data_node = content_obj
        .as_ref()
        .and_then(|c| c.get("data"))
        .or_else(|| item.get("data"))
        .map(unwrap_json_value)
        .unwrap_or(Value::Null);

    let photo_id = content_obj
        .as_ref()
        .and_then(|c| pick_str(c, &["fileId", "photoId", "file_id", "photo_id"]))
        .or_else(|| pick_str(&data_node, &["fileId", "photoId", "file_id", "photo_id"]))
        .or_else(|| pick_str(item, &["fileId", "photoId", "file_id", "photo_id"]))
        .filter(|id| !id.is_empty() && id != "-1" && id != "0")?;

    let raw_thumb = pick_str(&data_node, &["thumb", "thumbUrl", "thumb_url"]).or_else(|| {
        content_obj
            .as_ref()
            .and_then(|c| pick_str(c, &["thumb", "thumbUrl", "thumb_url"]))
    });
    let raw_org = pick_str(
        &data_node,
        &["org", "normalUrl", "oriUrl", "normal_url", "ori_url"],
    )
    .or_else(|| {
        content_obj
            .as_ref()
            .and_then(|c| pick_str(c, &["org", "normalUrl", "oriUrl", "normal_url", "ori_url"]))
    });
    let raw_hd = pick_str(&data_node, &["hd", "hdUrl", "hd_url"]).or_else(|| {
        content_obj
            .as_ref()
            .and_then(|c| pick_str(c, &["hd", "hdUrl", "hd_url"]))
    });

    let mut thumb_url = clean_ctrl_url(raw_thumb);
    let mut org_url = clean_ctrl_url(raw_org);
    let mut hd_url = clean_ctrl_url(raw_hd);

    if thumb_url.is_empty() {
        thumb_url = if !hd_url.is_empty() {
            hd_url.clone()
        } else {
            org_url.clone()
        };
    }
    if org_url.is_empty() {
        org_url = if !hd_url.is_empty() {
            hd_url.clone()
        } else {
            thumb_url.clone()
        };
    }
    if hd_url.is_empty() {
        hd_url = if !org_url.is_empty() {
            org_url.clone()
        } else {
            thumb_url.clone()
        };
    }

    if thumb_url.is_empty() || org_url.is_empty() || hd_url.is_empty() {
        return None;
    }

    let thumb_size = pick_u64_field(&data_node, &["thumbSize", "thumb_size"]);
    let file_size = pick_u64_field(&data_node, &["fileSize", "file_size"]);
    let hd_size = pick_u64_field(&data_node, &["hdSize", "hd_size"]);

    Some(PhotoUploadDoneEvent {
        photo_id,
        thumb_url,
        org_url,
        hd_url,
        thumb_size,
        file_size,
        hd_size,
    })
}

pub fn extract_photo_success_controls(node: &Value) -> Vec<PhotoUploadDoneEvent> {
    collect_control_items(node)
        .into_iter()
        .filter_map(parse_photo_success_control_item)
        .collect()
}

fn extract_file_size_from_msg_item(item: &Value) -> Option<u64> {
    const SIZE_KEYS: &[&str] = &["fileSize", "file_size", "fSize", "size"];
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let content_params = content_obj
        .as_ref()
        .and_then(|c| c.get("params"))
        .and_then(unwrap_json_object);
    let outer_params = item.get("params").and_then(unwrap_json_object);

    for candidate in [
        content_params.as_ref(),
        content_obj.as_ref(),
        outer_params.as_ref(),
        Some(item),
    ]
    .into_iter()
    .flatten()
    {
        let sz = pick_u64_field(candidate, SIZE_KEYS);
        if sz > 0 {
            return Some(sz);
        }
    }
    None
}

fn collect_ws_file_sizes_recursive(
    node: &Value,
    out: &mut std::collections::HashMap<String, u64>,
    depth: u8,
) {
    if depth > 8 {
        return;
    }
    match node {
        Value::Array(arr) => {
            for elem in arr {
                collect_ws_file_sizes_recursive(elem, out, depth + 1);
            }
        }
        Value::Object(map) => {
            let msg_id = pick_str(node, &["msgId", "realMsgId", "globalMsgId", "cliMsgId"]);
            if let Some(mid) = msg_id {
                if let Some(sz) = extract_file_size_from_msg_item(node) {
                    out.entry(mid).or_insert(sz);
                    if let Some(cli) = pick_str(node, &["cliMsgId"]) {
                        out.entry(cli).or_insert(sz);
                    }
                }
            }
            for (k, v) in map {
                if k == "content" || k == "params" || k == "quote" {
                    continue;
                }
                if matches!(v, Value::Array(_) | Value::Object(_)) {
                    collect_ws_file_sizes_recursive(v, out, depth + 1);
                }
            }
        }
        _ => {}
    }
}

pub fn extract_ws_file_sizes(payload: &Value) -> std::collections::HashMap<String, u64> {
    let mut out = std::collections::HashMap::new();
    collect_ws_file_sizes_recursive(payload, &mut out, 0);
    out
}

pub fn parse_voice_done_control_item(item: &Value) -> Option<VoiceUploadDoneEvent> {
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let act_type = content_obj
        .as_ref()
        .and_then(|c| pick_str_only(c, &["act_type", "type"]))
        .or_else(|| pick_str_only(item, &["act_type", "type"]))?;
    if !act_type.eq_ignore_ascii_case("voice_aac_success") {
        return None;
    }

    let data_node = content_obj
        .as_ref()
        .and_then(|c| c.get("data"))
        .or_else(|| item.get("data"))
        .map(unwrap_json_value)
        .unwrap_or(Value::Null);

    let file_id = content_obj
        .as_ref()
        .and_then(|c| pick_str(c, &["fileId", "file_id"]))
        .or_else(|| pick_str(&data_node, &["fileId", "file_id"]))
        .or_else(|| pick_str(item, &["fileId", "file_id"]))
        .filter(|id| !id.is_empty() && id != "-1" && id != "0")?;

    let amr_url = clean_ctrl_url(
        pick_str(&data_node, &["5", "amr", "amrUrl", "amr_url"]).or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["5", "amr", "amrUrl", "amr_url"]))
        }),
    );
    let aac_url = clean_ctrl_url(
        pick_str(&data_node, &["6", "aac", "aacUrl", "aac_url"]).or_else(|| {
            content_obj
                .as_ref()
                .and_then(|c| pick_str(c, &["6", "aac", "aacUrl", "aac_url"]))
        }),
    );

    if amr_url.is_empty() && aac_url.is_empty() {
        return None;
    }

    Some(VoiceUploadDoneEvent {
        file_id,
        amr_url,
        aac_url,
    })
}

pub fn extract_voice_done_controls(node: &Value) -> Vec<VoiceUploadDoneEvent> {
    collect_control_items(node)
        .into_iter()
        .filter_map(parse_voice_done_control_item)
        .collect()
}

fn is_non_empty_json_container(v: &Value) -> bool {
    match v {
        Value::Object(m) => !m.is_empty(),
        Value::Array(a) => !a.is_empty(),
        _ => false,
    }
}

fn unwrap_param_if_batch(node: Value) -> Value {
    if let Some(raw_param) = node.get("param") {
        let unwrapped = unwrap_json_value(raw_param);
        if unwrapped.is_object()
            && (unwrapped.get("convsUser").is_some()
                || unwrapped.get("convsGroup").is_some()
                || unwrapped.get("convs_user").is_some()
                || unwrapped.get("convs_group").is_some()
                || unwrapped.get("conversations").is_some()
                || unwrapped.get("convs").is_some())
        {
            return unwrapped;
        }
    }
    node
}

fn extract_control_act_and_data(item: &Value) -> (String, String, Value) {
    let content_obj = item.get("content").and_then(unwrap_json_object);
    let act_type = pick_str_only(item, &["act_type"])
        .or_else(|| content_obj.as_ref().and_then(|c| pick_str_only(c, &["act_type"])))
        .or_else(|| pick_str_only(item, &["type"]))
        .or_else(|| content_obj.as_ref().and_then(|c| pick_str_only(c, &["type"])))
        .unwrap_or_default()
        .to_ascii_lowercase();
    let sub_act = content_obj
        .as_ref()
        .and_then(|c| pick_str_only(c, &["act", "action"]))
        .or_else(|| pick_str_only(item, &["act", "action"]))
        .unwrap_or_default()
        .to_ascii_lowercase();

    let raw_data = if let Some(ref c) = content_obj {
        c.get("data")
            .map(unwrap_json_value)
            .filter(is_non_empty_json_container)
            .or_else(|| {
                c.get("param")
                    .map(unwrap_json_value)
                    .filter(is_non_empty_json_container)
            })
            .unwrap_or_else(|| c.clone())
    } else {
        item.get("data")
            .map(unwrap_json_value)
            .filter(is_non_empty_json_container)
            .or_else(|| {
                item.get("param")
                    .map(unwrap_json_value)
                    .filter(is_non_empty_json_container)
            })
            .unwrap_or_else(|| item.clone())
    };
    let data_node = unwrap_param_if_batch(raw_data);
    (act_type, sub_act, data_node)
}

fn extract_id_list_from_field(
    node: &Value,
    keys: &[&str],
    is_group: bool,
    my_uid: &str,
    out: &mut Vec<String>,
) -> bool {
    let mut found_key = false;
    for key in keys {
        let Some(raw) = node.get(*key) else {
            continue;
        };
        found_key = true;
        let unwrapped = unwrap_json_value(raw);
        let Some(arr) = unwrapped.as_array() else {
            continue;
        };
        for entry in arr {
            let raw_id = match entry {
                Value::String(s) => Some(s.trim().to_string()),
                Value::Number(n) => Some(n.to_string()),
                Value::Object(_) => {
                    if is_group {
                        pick_str(
                            entry,
                            &["id", "grid", "groupId", "threadId", "conversId", "toid", "idTo"],
                        )
                    } else {
                        pick_str(
                            entry,
                            &["id", "uid", "userId", "threadId", "conversId", "toid", "idTo"],
                        )
                    }
                }
                _ => None,
            };
            if let Some(id_str) = raw_id {
                let cleaned = if is_group
                    || id_str.starts_with("group_")
                    || id_str.starts_with('g')
                    || id_str.starts_with('G')
                {
                    clean_group_id(&id_str).to_string()
                } else {
                    id_str.trim().to_string()
                };
                if !cleaned.is_empty()
                    && cleaned != "0"
                    && (is_group || my_uid.is_empty() || !is_self_uid(&cleaned, my_uid))
                    && !out.contains(&cleaned)
                {
                    out.push(cleaned);
                }
            }
        }
    }
    found_key
}

fn extract_batch_thread_ids(node: &Value, my_uid: &str) -> Option<Vec<String>> {
    let mut ids = Vec::new();
    let found_users =
        extract_id_list_from_field(node, &["convsUser", "convs_user"], false, my_uid, &mut ids);
    let found_groups =
        extract_id_list_from_field(node, &["convsGroup", "convs_group"], true, my_uid, &mut ids);
    if found_users || found_groups {
        return Some(ids);
    }
    let found_generic =
        extract_id_list_from_field(node, &["conversations", "convs"], false, my_uid, &mut ids);
    if found_generic {
        Some(ids)
    } else {
        None
    }
}

fn emit_read_control_actions(
    data_node: &Value,
    outer_item: &Value,
    is_unread: bool,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    if !is_unread
        && (data_node.get("clearUnreads").is_some() || data_node.get("clear_unreads").is_some())
    {
        let is_group = is_group_flag(data_node) || is_group_flag(outer_item);
        collect_clear_unreads_from_node(data_node, is_group, my_uid, send2me_id, out);
        return;
    }
    if let Some(batch_ids) = extract_batch_thread_ids(data_node, my_uid) {
        for thread_id in batch_ids {
            out.push(WsParsedAction::Read {
                thread_id,
                is_unread,
                last_msg_id: None,
            });
        }
        return;
    }
    let is_group = is_group_flag(data_node) || is_group_flag(outer_item);
    if let Some((tid, _)) = extract_thread_id(data_node, is_group, my_uid, send2me_id) {
        out.push(WsParsedAction::Read {
            thread_id: tid,
            is_unread,
            last_msg_id: if is_unread {
                None
            } else {
                pick_receipt_last_msg_id(data_node)
            },
        });
    }
}

fn clean_bare_uid(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    while s.starts_with('"') && s.ends_with('"') && s.len() >= 2 {
        match serde_json::from_str::<String>(&s) {
            Ok(unwrapped) => s = unwrapped.trim().to_string(),
            Err(_) => {
                s = s.trim_matches('"').trim().to_string();
                break;
            }
        }
    }
    s.split('_').next().unwrap_or(&s).trim().to_string()
}

fn extract_social_peer_uid(data_node: &Value, my_uid: &str) -> Option<String> {
    let mut candidates: Vec<String> = Vec::new();
    match data_node {
        Value::String(s) => {
            let trimmed = s.trim();
            if !trimmed.is_empty() && !trimmed.starts_with('{') && !trimmed.starts_with('[') {
                let cleaned = clean_bare_uid(trimmed);
                if !cleaned.is_empty()
                    && cleaned != "0"
                    && !cleaned.starts_with('{')
                    && !cleaned.starts_with('[')
                {
                    candidates.push(cleaned);
                }
            }
        }
        Value::Number(n) => {
            candidates.push(n.to_string());
        }
        Value::Object(_) => {
            for key in [
                "fromUid", "toUid", "fid", "friendId", "userId", "uid", "id", "data",
            ] {
                if let Some(raw) = pick_str(data_node, &[key]) {
                    let trimmed = raw.trim();
                    if !trimmed.starts_with('{') && !trimmed.starts_with('[') {
                        let cleaned = clean_bare_uid(trimmed);
                        if !cleaned.is_empty()
                            && cleaned != "0"
                            && !cleaned.starts_with('{')
                            && !cleaned.starts_with('[')
                            && !candidates.contains(&cleaned)
                        {
                            candidates.push(cleaned);
                        }
                    }
                }
            }
        }
        _ => {}
    }
    candidates
        .iter()
        .find(|u| !u.is_empty() && *u != "0" && (my_uid.is_empty() || !is_self_uid(u, my_uid)))
        .cloned()
        .or_else(|| candidates.into_iter().find(|u| !u.is_empty() && u != "0"))
}

fn extract_update_member_ids(data_node: &Value) -> Vec<String> {
    let Some(raw) = data_node
        .get("updateMembers")
        .or_else(|| data_node.get("update_members"))
    else {
        return Vec::new();
    };
    let unwrapped = unwrap_json_value(raw);
    let Some(arr) = unwrapped.as_array() else {
        return Vec::new();
    };
    let mut ids = Vec::with_capacity(arr.len());
    for entry in arr {
        let raw_id = match entry {
            Value::String(s) => Some(s.trim().to_string()),
            Value::Number(n) => Some(n.to_string()),
            Value::Object(_) => pick_str(entry, &["id", "uid", "userId", "memberId"]),
            _ => None,
        };
        if let Some(id_str) = raw_id {
            let cleaned = clean_bare_uid(&id_str);
            if !cleaned.is_empty() && cleaned != "0" && !ids.contains(&cleaned) {
                ids.push(cleaned);
            }
        }
    }
    ids
}

fn parse_poll_control_event(
    act_type: &str,
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
) -> Option<WsParsedAction> {
    let resolved_sub = if !sub_act.is_empty() {
        sub_act.to_string()
    } else {
        data_node
            .get("act")
            .or_else(|| data_node.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default()
    };

    let is_poll_event = (act_type == "group" && resolved_sub.contains("poll"))
        || matches!(
            act_type,
            "poll" | "group_poll" | "new_poll" | "vote_poll" | "end_poll" | "update_poll"
        )
        || (matches!(act_type, "groupboard" | "group_board" | "board")
            && resolved_sub.contains("poll"));
    if !is_poll_event {
        return None;
    }

    let mut nodes = collect_poll_nodes(data_node);
    if let Some(topic) = data_node.get("topic").and_then(unwrap_json_object) {
        let mut topic_nodes = collect_poll_nodes(&topic);
        topic_nodes.extend(nodes);
        nodes = topic_nodes;
    }

    let outer_content = outer_item.get("content").and_then(unwrap_json_object);
    let gid_keys = [
        "groupId",
        "grid",
        "group_id",
        "idTo",
        "toid",
        "toId",
        "threadId",
        "conversId",
    ];
    let raw_gid = nodes
        .iter()
        .find_map(|n| pick_str(n, &gid_keys))
        .or_else(|| outer_content.as_ref().and_then(|c| pick_str(c, &gid_keys)))
        .or_else(|| pick_str(outer_item, &gid_keys))?;
    let thread_id = clean_group_id(&raw_gid).to_string();
    if thread_id.is_empty() || thread_id == "0" {
        return None;
    }

    let poll_id = ["poll_id", "pollId"]
        .iter()
        .find_map(|key| {
            nodes
                .iter()
                .chain(std::iter::once(outer_item))
                .find_map(|n| n.get(*key).and_then(parse_json_i64))
                .filter(|&id| id > 0)
        })
        .or_else(|| {
            ["topicId", "topic_id", "id"].iter().find_map(|key| {
                nodes
                    .iter()
                    .find_map(|n| n.get(*key).and_then(parse_json_i64))
                    .filter(|&id| id > 0 && id.to_string() != thread_id)
            })
        });

    Some(WsParsedAction::PollUpdated { thread_id, poll_id })
}

fn parse_social_control_event(
    act_type: &str,
    sub_act: &str,
    data_node: &Value,
    my_uid: &str,
) -> Option<WsParsedAction> {
    let resolved_sub = if !sub_act.is_empty() {
        sub_act.to_string()
    } else {
        data_node
            .get("act")
            .or_else(|| data_node.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default()
    };

    if act_type == "fr" {
        let kind = match resolved_sub.as_str() {
            "add" => "friend_added",
            "remove" => "friend_removed",
            "block" => "user_blocked",
            "unblock" => "user_unblocked",
            "req_v2" => "friend_request_received",
            "reject" => "friend_request_rejected",
            "undo_req" => "friend_request_undone",
            _ => return None,
        };
        let user_id = extract_social_peer_uid(data_node, my_uid);
        return Some(WsParsedAction::SocialEvent {
            kind: kind.to_string(),
            thread_id: None,
            user_id,
            self_removed: false,
        });
    }

    if act_type == "group" {
        if matches!(resolved_sub.as_str(), "invite_multi" | "remove_multi") {
            let mut thread_id = pick_str(data_node, &["groupId", "grid", "group_id", "id"])
                .map(|s| clean_group_id(&s).trim().to_string())
                .filter(|s| !s.is_empty() && s != "0" && s != "-1");
            if thread_id.is_none() {
                if let Some(err_map) = data_node
                    .get("grid_error_map")
                    .or_else(|| data_node.get("gridErrorMap"))
                    .and_then(unwrap_json_object)
                {
                    if let Some(obj) = err_map.as_object() {
                        let mut keys: Vec<String> = obj
                            .keys()
                            .map(|k| clean_group_id(k).trim().to_string())
                            .filter(|s| !s.is_empty() && s != "0" && s != "-1")
                            .collect();
                        keys.sort();
                        thread_id = keys.into_iter().next();
                    }
                }
            }
            if thread_id.is_none() {
                let mut gids = Vec::new();
                let gid_keys = ["groupId", "grid", "group_id", "id"];
                for list_key in ["groupIds", "group_ids", "groups", "listGroup", "invitations", "items"] {
                    if let Some(arr_val) = data_node.get(list_key) {
                        collect_conv_ids_from_array(arr_val, &gid_keys, &mut gids);
                    }
                }
                thread_id = gids.into_iter().next();
            }
            let mut user_candidates: Vec<String> = Vec::new();
            for key in [
                "from_uid",
                "fromUid",
                "to_uid",
                "toUid",
                "inviterId",
                "inviter_id",
                "sourceId",
                "actorId",
                "uid",
                "userId",
            ] {
                if let Some(raw) = pick_str(data_node, &[key]) {
                    let cleaned = clean_bare_uid(&raw);
                    if !cleaned.is_empty()
                        && cleaned != "0"
                        && !user_candidates.contains(&cleaned)
                    {
                        user_candidates.push(cleaned);
                    }
                }
            }
            let user_id = user_candidates
                .iter()
                .find(|u| my_uid.is_empty() || !is_self_uid(u, my_uid))
                .cloned()
                .or_else(|| user_candidates.into_iter().next());
            return Some(WsParsedAction::SocialEvent {
                kind: "group_invite_updated".to_string(),
                thread_id,
                user_id,
                self_removed: false,
            });
        }
        let kind = match resolved_sub.as_str() {
            "leave" => "group_left",
            "remove_member" | "block_member" => "group_member_removed",
            "join" => "group_member_joined",
            "add_admin" | "remove_admin" => "group_admin_changed",
            "destroy" | "disperse" => "group_dispersed",
            _ => return None,
        };
        let raw_gid = pick_str(data_node, &["groupId", "grid", "group_id", "id"])?;
        let gid = clean_group_id(&raw_gid).to_string();
        if gid.is_empty() || gid == "0" {
            return None;
        }
        let updated_members = extract_update_member_ids(data_node);
        let is_removal = matches!(
            resolved_sub.as_str(),
            "leave" | "remove_member" | "block_member"
        );
        let is_dispersed = matches!(resolved_sub.as_str(), "destroy" | "disperse");
        let self_removed = is_dispersed
            || (is_removal
                && !my_uid.is_empty()
                && updated_members.iter().any(|u| is_self_uid(u, my_uid)));
        let user_id = updated_members
            .first()
            .cloned()
            .or_else(|| {
                if resolved_sub == "add_admin" {
                    pick_str(data_node, &["creatorId", "newAdminId"])
                        .map(|s| clean_bare_uid(&s))
                        .filter(|s| !s.is_empty() && s != "0")
                } else {
                    None
                }
            })
            .or_else(|| {
                pick_str(data_node, &["sourceId", "actorId", "uid", "userId"])
                    .map(|s| clean_bare_uid(&s))
                    .filter(|s| !s.is_empty() && s != "0")
            });
        return Some(WsParsedAction::SocialEvent {
            kind: kind.to_string(),
            thread_id: Some(gid),
            user_id,
            self_removed,
        });
    }

    None
}

fn parse_board_control_event(
    act_type: &str,
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    my_uid: &str,
    send2me_id: &str,
) -> Option<WsParsedAction> {
    let resolved_sub = if !sub_act.is_empty() {
        sub_act.to_string()
    } else {
        data_node
            .get("act")
            .or_else(|| data_node.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default()
    };

    if matches!(act_type, "group" | "groupboard" | "group_board" | "board") {
        if !matches!(
            resolved_sub.as_str(),
            "update_board"
                | "remove_board"
                | "update_topic"
                | "remove_topic"
                | "remind_topic"
                | "accept_remind"
                | "reject_remind"
        ) {
            return None;
        }
        let topic_node = data_node
            .get("groupTopic")
            .or_else(|| data_node.get("topic"))
            .and_then(unwrap_json_object);
        let outer_content = outer_item.get("content").and_then(unwrap_json_object);
        let gid_keys = ["groupId", "grid", "group_id", "idTo", "toid", "threadId"];
        let raw_gid = pick_str(data_node, &gid_keys)
            .or_else(|| topic_node.as_ref().and_then(|t| pick_str(t, &gid_keys)))
            .or_else(|| outer_content.as_ref().and_then(|c| pick_str(c, &gid_keys)))
            .or_else(|| pick_str(outer_item, &gid_keys))?;
        let thread_id = clean_group_id(&raw_gid).trim().to_string();
        if thread_id.is_empty() || thread_id == "0" {
            return None;
        }

        let topic_id = topic_node
            .as_ref()
            .and_then(|t| pick_str(t, &["topicId", "eventId", "reminderId", "id"]))
            .or_else(|| pick_str(data_node, &["topicId", "eventId", "reminderId"]))
            .or_else(|| {
                pick_str(data_node, &["id"]).filter(|id| clean_group_id(id) != thread_id)
            })
            .filter(|s| !s.is_empty() && s != "0");

        let start_time = topic_node
            .as_ref()
            .and_then(|t| {
                t.get("startTime")
                    .or_else(|| t.get("start_time"))
                    .and_then(parse_json_i64)
            })
            .or_else(|| {
                data_node
                    .get("startTime")
                    .or_else(|| data_node.get("start_time"))
                    .and_then(parse_json_i64)
            })
            .unwrap_or(-1);
        let topic_type = topic_node
            .as_ref()
            .and_then(|t| {
                t.get("type")
                    .or_else(|| t.get("boardType"))
                    .and_then(parse_json_i64)
            })
            .or_else(|| {
                data_node
                    .get("topicType")
                    .or_else(|| data_node.get("boardType"))
                    .and_then(parse_json_i64)
            })
            .unwrap_or(0);

        let kind = if matches!(
            resolved_sub.as_str(),
            "remind_topic" | "accept_remind" | "reject_remind"
        ) || start_time > 0
        {
            "reminder"
        } else if topic_type == 2 {
            "pin"
        } else if topic_type == 3 {
            "poll"
        } else {
            "note"
        };

        return Some(WsParsedAction::BoardUpdated(BoardUpdatedDto {
            thread_id,
            kind: kind.to_string(),
            action: resolved_sub,
            topic_id,
        }));
    }

    if matches!(act_type, "oneone" | "one_one" | "oneone_board") {
        if !matches!(
            resolved_sub.as_str(),
            "create_reminder11"
                | "update_reminder11"
                | "remove_reminder11"
                | "remind_reminder11"
        ) {
            return None;
        }
        let nested = data_node.get("data").and_then(unwrap_json_object);
        let rem_node = nested.as_ref().unwrap_or(data_node);
        let to_uid = pick_str(rem_node, &["toUid", "to_uid", "uid", "peerUid", "idTo"])
            .or_else(|| pick_str(data_node, &["toUid", "to_uid", "uid", "peerUid", "idTo"]))
            .map(|s| clean_bare_uid(&s))
            .filter(|s| !s.is_empty() && s != "0");
        let creator_uid = pick_str(rem_node, &["creatorUid", "creator_uid", "creatorId", "fromUid"])
            .or_else(|| pick_str(data_node, &["creatorUid", "creator_uid", "creatorId", "fromUid"]))
            .map(|s| clean_bare_uid(&s))
            .filter(|s| !s.is_empty() && s != "0");

        let clean_s2m = send2me_id.trim();
        let thread_id = if !clean_s2m.is_empty() && to_uid.as_deref() == Some(clean_s2m) {
            clean_s2m.to_string()
        } else {
            let peer = [to_uid.as_ref(), creator_uid.as_ref()]
                .into_iter()
                .flatten()
                .find(|u| my_uid.is_empty() || !is_self_uid(u, my_uid))
                .cloned();
            peer.or(to_uid).or(creator_uid)?
        };

        let topic_id = pick_str(rem_node, &["reminderId", "eventId", "topicId", "id"])
            .or_else(|| pick_str(data_node, &["reminderId", "eventId", "topicId"]))
            .filter(|s| !s.is_empty() && s != "0");

        return Some(WsParsedAction::BoardUpdated(BoardUpdatedDto {
            thread_id,
            kind: "reminder".to_string(),
            action: resolved_sub,
            topic_id,
        }));
    }

    None
}

fn parse_profile_presence_control_event(
    sub_act: &str,
    data_node: &Value,
    my_uid: &str,
) -> Option<WsParsedAction> {
    let resolved_sub = if !sub_act.is_empty() {
        sub_act.trim().to_ascii_lowercase()
    } else {
        data_node
            .get("act")
            .or_else(|| data_node.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default()
    };

    let nested = data_node.get("data").and_then(unwrap_json_object);
    let node = nested.as_ref().unwrap_or(data_node);

    match resolved_sub.as_str() {
        "online_status" => {
            let uid = pick_str(node, &["uid", "userId", "friendId", "id"])
                .or_else(|| pick_str(data_node, &["uid", "userId", "friendId"]))
                .map(|s| clean_bare_uid(&s))
                .filter(|s| !s.is_empty() && s != "0")?;
            let last_online_ts = node
                .get("lastOnline")
                .or_else(|| node.get("last_online"))
                .or_else(|| node.get("lastOnlineTime"))
                .or_else(|| node.get("lastActionTime"))
                .or_else(|| data_node.get("lastOnline"))
                .and_then(parse_json_i64)
                .map(normalize_ts_ms)
                .unwrap_or(0);
            let is_online = if let Some(explicit) = node
                .get("isOnline")
                .or_else(|| node.get("is_online"))
                .or_else(|| node.get("online"))
            {
                value_as_bool_flag(explicit)
            } else if let Some(status) = pick_str(node, &["status"]) {
                let low = status.trim().to_ascii_lowercase();
                !matches!(low.as_str(), "offline" | "invisible" | "0" | "false")
            } else {
                last_online_ts > 0
            };
            Some(WsParsedAction::Presence(PresenceUpdatedDto {
                uid,
                is_online,
                last_online_ts,
            }))
        }
        "mode" => {
            let uid = pick_str(node, &["friendId", "uid", "userId", "id"])
                .or_else(|| pick_str(data_node, &["friendId", "uid", "userId"]))
                .map(|s| clean_bare_uid(&s))
                .filter(|s| !s.is_empty() && s != "0")
                .or_else(|| {
                    let clean_me = clean_bare_uid(my_uid);
                    (!clean_me.is_empty() && clean_me != "0").then_some(clean_me)
                })?;
            let mode_val = node
                .get("mode")
                .or_else(|| node.get("userMode"))
                .or_else(|| node.get("user_mode"))
                .or_else(|| data_node.get("mode"));
            let is_online = if let Some(mode_num) = mode_val.and_then(parse_json_i64) {
                mode_num != 3
            } else if let Some(mode_str) = mode_val.and_then(Value::as_str) {
                let low = mode_str.trim().to_ascii_lowercase();
                !matches!(low.as_str(), "invisible" | "offline" | "3" | "false")
            } else {
                false
            };
            let last_online_ts = node
                .get("lastOnline")
                .or_else(|| node.get("last_online"))
                .or_else(|| node.get("ts"))
                .and_then(parse_json_i64)
                .map(normalize_ts_ms)
                .unwrap_or(0);
            Some(WsParsedAction::Presence(PresenceUpdatedDto {
                uid,
                is_online,
                last_online_ts,
            }))
        }
        _ => None,
    }
}

fn strip_zalo_conv_prefix(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = if let Some(rest) = trimmed.strip_prefix("group_") {
        rest
    } else if let Some(rest) = trimmed
        .strip_prefix('g')
        .or_else(|| trimmed.strip_prefix('G'))
        .or_else(|| trimmed.strip_prefix('u'))
        .or_else(|| trimmed.strip_prefix('U'))
    {
        if !rest.is_empty() {
            rest
        } else {
            trimmed
        }
    } else {
        trimmed
    };
    stripped.split('_').next().unwrap_or(stripped).trim().to_string()
}

fn push_unique_clean_conv_id(raw: &str, out: &mut Vec<String>) {
    let cleaned = strip_zalo_conv_prefix(raw);
    if !cleaned.is_empty() && cleaned != "0" && cleaned != "-1" && !out.contains(&cleaned) {
        out.push(cleaned);
    }
}

fn collect_conv_ids_from_array(val: &Value, keys: &[&str], out: &mut Vec<String>) {
    let unwrapped = unwrap_json_value(val);
    let Some(arr) = unwrapped.as_array() else {
        return;
    };
    for entry in arr {
        match entry {
            Value::String(s) => push_unique_clean_conv_id(s, out),
            Value::Number(n) => push_unique_clean_conv_id(&n.to_string(), out),
            Value::Object(_) => {
                if let Some(id) = pick_str(entry, keys) {
                    push_unique_clean_conv_id(&id, out);
                }
            }
            _ => {}
        }
    }
}

fn with_ctrl_sub_act(data_node: &Value, sub_act: &str) -> Value {
    if sub_act.is_empty() {
        return data_node.clone();
    }
    match data_node {
        Value::Object(map) if !map.contains_key("act") => {
            let mut cloned = map.clone();
            cloned.insert("act".to_string(), Value::String(sub_act.to_string()));
            Value::Object(cloned)
        }
        _ => data_node.clone(),
    }
}

fn parse_thread_sync_control_event(
    act_type: &str,
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    my_uid: &str,
) -> Option<WsParsedAction> {
    let resolved_sub = if !sub_act.is_empty() {
        sub_act.to_string()
    } else {
        data_node
            .get("act")
            .or_else(|| data_node.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default()
    };

    match act_type {
        "group" => {
            let kind = match resolved_sub.as_str() {
                "update" => "group_update",
                "update_avatar" => "group_update_avatar",
                "update_setting" => "group_update_setting",
                "group_type" => "group_type",
                "invite_multi" => "group_invite_multi",
                "remove_multi" => "group_remove_multi",
                "new_pin_topic" => "group_new_pin_topic",
                "update_topic" => "group_update_topic",
                "unpin_topic" => "group_unpin_topic",
                "remove_topic" => "group_remove_topic",
                _ => return None,
            };
            let mut thread_ids = Vec::new();
            let gid_keys = ["groupId", "grid", "group_id", "id"];
            for list_key in ["groupIds", "group_ids", "groups", "listGroup", "items"] {
                if let Some(arr_val) = data_node.get(list_key) {
                    collect_conv_ids_from_array(arr_val, &gid_keys, &mut thread_ids);
                }
            }
            if thread_ids.is_empty() {
                let topic_obj = data_node.get("topic").and_then(unwrap_json_object);
                let outer_content = outer_item.get("content").and_then(unwrap_json_object);
                if let Some(raw_gid) = pick_str(data_node, &gid_keys)
                    .or_else(|| topic_obj.as_ref().and_then(|t| pick_str(t, &gid_keys)))
                    .or_else(|| outer_content.as_ref().and_then(|c| pick_str(c, &gid_keys)))
                    .or_else(|| pick_str(outer_item, &gid_keys))
                {
                    let gid = clean_group_id(&raw_gid).to_string();
                    if !gid.is_empty() && gid != "0" && gid != "-1" {
                        thread_ids.push(gid);
                    }
                }
            }
            if thread_ids.is_empty()
                && !matches!(resolved_sub.as_str(), "invite_multi" | "remove_multi")
            {
                return None;
            }
            Some(WsParsedAction::ThreadSync {
                kind: kind.to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "pinned_convers" => {
            let mut thread_ids = Vec::new();
            let id_keys = ["thread_id", "id", "convId", "conversId", "threadId", "uid", "grid"];
            for key in ["pinIds", "pin_ids", "conversations", "convs", "items"] {
                if let Some(raw) = data_node.get(key) {
                    collect_conv_ids_from_array(raw, &id_keys, &mut thread_ids);
                }
            }
            Some(WsParsedAction::ThreadSync {
                kind: "pinned_convers".to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "mute" => {
            if !resolved_sub.is_empty() && !matches!(resolved_sub.as_str(), "set" | "unset") {
                return None;
            }
            let mut thread_ids = Vec::new();
            if let Some(raw_id) = pick_str(
                data_node,
                &[
                    "toId",
                    "toid",
                    "idTo",
                    "groupId",
                    "group_id",
                    "grid",
                    "thread_id",
                    "threadId",
                    "conversId",
                    "id",
                ],
            ) {
                let mute_type = data_node.get("muteType").and_then(parse_json_i64);
                let cleaned = if mute_type.is_some_and(|t| t != 1)
                    || raw_id.starts_with("group_")
                    || raw_id.starts_with('g')
                    || raw_id.starts_with('G')
                {
                    clean_group_id(&raw_id).to_string()
                } else {
                    clean_bare_uid(&raw_id)
                };
                if !cleaned.is_empty() && cleaned != "0" && cleaned != "-1" {
                    thread_ids.push(cleaned);
                }
            }
            let kind = match resolved_sub.as_str() {
                "set" => "mute_set",
                "unset" => "mute_unset",
                _ => "mute",
            };
            Some(WsParsedAction::ThreadSync {
                kind: kind.to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "archived_chat" => {
            let mut thread_ids = Vec::new();
            let id_keys = ["thread_id", "id", "convId", "conversId", "threadId", "uid", "grid"];
            for key in ["items", "conversations", "convs", "threads"] {
                if let Some(raw) = data_node.get(key) {
                    collect_conv_ids_from_array(raw, &id_keys, &mut thread_ids);
                }
            }
            Some(WsParsedAction::ThreadSync {
                kind: "archived_chat".to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "hidden_chat" => {
            let mut thread_ids = Vec::new();
            let id_keys = [
                "thread_id",
                "id",
                "convId",
                "conversId",
                "threadId",
                "uid",
                "grid",
                "userId",
                "groupId",
                "group_id",
            ];
            for key in [
                "add_items",
                "addItems",
                "del_items",
                "delItems",
                "add_threads",
                "del_threads",
                "items",
                "threads",
            ] {
                if let Some(raw) = data_node.get(key) {
                    collect_conv_ids_from_array(raw, &id_keys, &mut thread_ids);
                }
            }
            Some(WsParsedAction::ThreadSync {
                kind: "hidden_chat".to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "alias" | "profile" => {
            let mut thread_ids = Vec::new();
            if let Some(uid) = extract_social_peer_uid(data_node, my_uid) {
                thread_ids.push(uid);
            }
            Some(WsParsedAction::ThreadSync {
                kind: act_type.to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        "label_convers" => {
            let mut thread_ids = Vec::new();
            let id_keys = ["id", "convId", "conversId", "threadId", "uid", "grid"];
            for key in ["conversations", "convs", "items", "threads"] {
                if let Some(raw) = data_node.get(key) {
                    collect_conv_ids_from_array(raw, &id_keys, &mut thread_ids);
                }
            }
            Some(WsParsedAction::ThreadSync {
                kind: "label_convers".to_string(),
                thread_ids,
                payload: with_ctrl_sub_act(data_node, &resolved_sub),
            })
        }
        _ => None,
    }
}

fn parse_quick_message_control_events(
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    for entry in entries {
        let act = entry
            .get("act")
            .or_else(|| entry.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sub_act.trim().to_ascii_lowercase());
        if !matches!(act.as_str(), "create" | "update" | "delete") {
            continue;
        }
        let nested = entry.get("data").map(unwrap_json_value);
        let payload = nested
            .as_ref()
            .filter(|v| v.is_object() || v.is_array())
            .unwrap_or(entry);
        let version = payload
            .get("version")
            .or_else(|| entry.get("version"))
            .and_then(parse_json_i64);

        if act == "delete" {
            let mut deleted_ids = Vec::new();
            for key in ["items", "itemIds", "item_ids", "ids"] {
                if let Some(arr) = payload
                    .get(key)
                    .map(unwrap_json_value)
                    .and_then(|v| v.as_array().cloned())
                {
                    for el in arr {
                        let id_opt = parse_json_i64(&el).or_else(|| {
                            el.get("id")
                                .or_else(|| el.get("itemId"))
                                .and_then(parse_json_i64)
                        });
                        if let Some(id) = id_opt.filter(|&v| v > 0) {
                            if !deleted_ids.contains(&id) {
                                deleted_ids.push(id);
                            }
                        }
                    }
                }
            }
            if !deleted_ids.is_empty() || version.is_some() {
                out.push(WsParsedAction::QuickMessageSync {
                    act,
                    items: Vec::new(),
                    deleted_ids,
                    version,
                });
            }
        } else {
            let mut items = Vec::new();
            if let Some(arr) = payload
                .get("items")
                .map(unwrap_json_value)
                .and_then(|v| v.as_array().cloned())
            {
                for el in arr {
                    if let Some(item) = crate::chat::quick_messages::parse_quick_message_item(&el) {
                        items.push(item);
                    }
                }
            } else if let Some(single) = payload.get("item").and_then(unwrap_json_object) {
                if let Some(item) = crate::chat::quick_messages::parse_quick_message_item(&single) {
                    items.push(item);
                }
            } else if let Some(item) = crate::chat::quick_messages::parse_quick_message_item(payload) {
                items.push(item);
            }
            if !items.is_empty() || version.is_some() {
                out.push(WsParsedAction::QuickMessageSync {
                    act,
                    items,
                    deleted_ids: Vec::new(),
                    version,
                });
            }
        }
    }
}

fn parse_conv_settings_control_events(
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    for entry in entries {
        let act = entry
            .get("act")
            .or_else(|| entry.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sub_act.trim().to_ascii_lowercase());
        if act != "update_ttl" {
            continue;
        }
        let nested = entry.get("data").and_then(unwrap_json_object);
        let payload = nested.as_ref().unwrap_or(entry);
        let Some(raw_tid) = pick_str(
            payload,
            &["threadId", "thread_id", "destId", "dest_id", "convId", "grid"],
        ) else {
            continue;
        };
        let is_group = payload
            .get("isGroup")
            .or_else(|| payload.get("is_group"))
            .map(value_as_bool_flag)
            .unwrap_or_else(|| raw_tid.starts_with('g') || raw_tid.starts_with("group_"));
        let thread_id = if is_group {
            clean_group_id(&raw_tid).trim().to_string()
        } else {
            raw_tid.trim().to_string()
        };
        if thread_id.is_empty() || thread_id == "0" {
            continue;
        }
        let ttl_ms = payload
            .get("ttl")
            .and_then(parse_json_i64)
            .unwrap_or(0)
            .max(0);
        let ts = payload
            .get("ts")
            .and_then(parse_json_i64)
            .map(normalize_ts_ms)
            .unwrap_or(0);
        let is_msg_info = payload
            .get("isMsgInfo")
            .or_else(|| payload.get("is_msg_info"))
            .map(value_as_bool_flag)
            .unwrap_or(false);
        out.push(WsParsedAction::ThreadTtlUpdated {
            thread_id,
            is_group,
            ttl_ms,
            ts,
            is_msg_info,
        });
    }
}

fn parse_my_settings_control_events(
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    let mut merged: HashMap<String, i32> = HashMap::new();
    for entry in entries {
        let nested = entry.get("data").and_then(unwrap_json_object);
        let payload = nested.as_ref().unwrap_or(entry);
        if let Some(obj) = payload.as_object() {
            for (k, v) in obj {
                if matches!(k.as_str(), "act" | "action" | "act_type" | "ts" | "type") {
                    continue;
                }
                if let Some(n) = parse_json_i64(v) {
                    merged.insert(k.clone(), n as i32);
                } else if let Some(b) = v.as_bool() {
                    merged.insert(k.clone(), if b { 1 } else { 0 });
                }
            }
        }
    }
    if !merged.is_empty() {
        out.push(WsParsedAction::PrivacySettingsUpdated { updates: merged });
    }
}

fn parse_sticker_control_events(
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    for entry in entries {
        let act = entry
            .get("act")
            .or_else(|| entry.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sub_act.trim().to_ascii_lowercase());
        if act != "sync" {
            continue;
        }
        let nested = entry.get("data").map(unwrap_json_value);
        let payload = nested
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(entry);
        let version = payload
            .get("version")
            .or_else(|| entry.get("version"))
            .and_then(parse_json_i64)
            .unwrap_or(0);
        let mut sticker_cates = Vec::new();
        for key in ["stickerCates", "sticker_cates", "cates"] {
            if let Some(arr) = payload
                .get(key)
                .map(unwrap_json_value)
                .and_then(|v| v.as_array().cloned())
            {
                for el in arr {
                    if let Some(id) = parse_json_i64(&el).filter(|&n| n > 0) {
                        if !sticker_cates.contains(&id) {
                            sticker_cates.push(id);
                        }
                    }
                }
                break;
            }
        }
        if version > 0 || !sticker_cates.is_empty() {
            out.push(WsParsedAction::StickerSync {
                version,
                sticker_cates,
            });
        }
    }
}

fn parse_transfer_sync2_control_events(
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    for entry in entries {
        let act = entry
            .get("act")
            .or_else(|| entry.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sub_act.trim().to_ascii_lowercase());
        let nested = entry.get("data").map(unwrap_json_value);
        let payload = nested
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(entry);
        let sync_id = pick_str(payload, &["syncId", "sync_id"])
            .or_else(|| pick_str(entry, &["syncId", "sync_id"]))
            .unwrap_or_default();
        if sync_id.is_empty() {
            continue;
        }
        match act.as_str() {
            "transfer_status" => {
                if let Some(status) = payload
                    .get("status")
                    .or_else(|| entry.get("status"))
                    .and_then(parse_json_i64)
                {
                    let from_device = payload
                        .get("fromDevice")
                        .or_else(|| payload.get("from_device"))
                        .and_then(parse_json_i64)
                        .unwrap_or(0);
                    out.push(WsParsedAction::Sync2Status {
                        sync_id,
                        status,
                        from_device,
                    });
                }
            }
            "upload_batch" => {
                let idx = payload
                    .get("idx")
                    .or_else(|| entry.get("idx"))
                    .and_then(parse_json_i64)
                    .unwrap_or(0);
                let is_last = payload
                    .get("isLast")
                    .or_else(|| payload.get("is_last"))
                    .or_else(|| entry.get("isLast"))
                    .map(|v| v.as_bool() == Some(true) || parse_json_i64(v) == Some(1))
                    .unwrap_or(false);
                let err = payload
                    .get("err")
                    .or_else(|| entry.get("err"))
                    .and_then(parse_json_i64)
                    .unwrap_or(0);
                let error_code = payload
                    .get("errorCode")
                    .or_else(|| payload.get("error_code"))
                    .or_else(|| entry.get("errorCode"))
                    .and_then(parse_json_i64)
                    .unwrap_or(0);
                let msg_url = pick_str(payload, &["msgUrl", "msg_url", "url"])
                    .or_else(|| pick_str(entry, &["msgUrl", "msg_url", "url"]))
                    .unwrap_or_default();
                let batch_type = payload
                    .get("batchType")
                    .or_else(|| payload.get("batch_type"))
                    .or_else(|| entry.get("batchType"))
                    .and_then(parse_json_i64)
                    .unwrap_or(0);
                out.push(WsParsedAction::Sync2UploadBatch {
                    sync_id,
                    idx,
                    is_last,
                    err,
                    error_code,
                    msg_url,
                    batch_type,
                });
            }
            "transfer_error" => {
                let idx = payload
                    .get("idx")
                    .or_else(|| entry.get("idx"))
                    .and_then(parse_json_i64)
                    .unwrap_or(-1);
                let error_code = payload
                    .get("errorCode")
                    .or_else(|| payload.get("error_code"))
                    .or_else(|| payload.get("err"))
                    .and_then(parse_json_i64)
                    .unwrap_or(-1);
                out.push(WsParsedAction::Sync2Error {
                    sync_id,
                    idx,
                    error_code,
                });
            }
            _ => {}
        }
    }
}

fn parse_transfer_msg_control_events(
    sub_act: &str,
    data_node: &Value,
    outer_item: &Value,
    out: &mut Vec<WsParsedAction>,
) {
    let entries: Vec<&Value> = if let Some(arr) = data_node.as_array() {
        arr.iter().collect()
    } else if let Some(arr) = outer_item.get("data").and_then(Value::as_array) {
        arr.iter().collect()
    } else {
        vec![data_node]
    };

    for entry in entries {
        let act = entry
            .get("act")
            .or_else(|| entry.get("action"))
            .and_then(Value::as_str)
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| sub_act.trim().to_ascii_lowercase());
        let nested = entry.get("data").map(unwrap_json_value);
        let payload = nested
            .as_ref()
            .filter(|v| v.is_object())
            .unwrap_or(entry);
        if act == "transfer_after_login" || (act.is_empty() && payload.get("temp_key").is_some()) {
            if let Some(temp_key) = pick_str(payload, &["temp_key", "tempKey"]) {
                let imei = pick_str(payload, &["imei"]).unwrap_or_default();
                let ts = payload
                    .get("ts")
                    .or_else(|| entry.get("ts"))
                    .or_else(|| outer_item.get("ts"))
                    .and_then(parse_json_i64)
                    .unwrap_or(0);
                out.push(WsParsedAction::Sync2TransferAfterLogin { temp_key, imei, ts });
            }
        }
    }
}

fn unwrap_control_container_cow(node: &Value) -> std::borrow::Cow<'_, Value> {
    let mut current = std::borrow::Cow::Borrowed(node);
    for _ in 0..4 {
        let unwrapped_self = match current.as_ref() {
            Value::String(_) => {
                let parsed = unwrap_json_value(current.as_ref());
                if parsed.is_object() || parsed.is_array() {
                    Some(parsed)
                } else {
                    None
                }
            }
            _ => None,
        };
        if let Some(parsed) = unwrapped_self {
            current = std::borrow::Cow::Owned(parsed);
        }

        let r = current.as_ref();
        if has_controls_array(r)
            || r.get("controls")
                .is_some_and(|v| v.is_string() && unwrap_json_value(v).is_array())
            || r.get("actions")
                .is_some_and(|v| v.is_string() && unwrap_json_value(v).is_array())
            || r.get("act_type").is_some()
            || r.get("content").is_some()
        {
            break;
        }
        let data_wraps_controls = r.get("data").is_some_and(|d| {
            let ud = unwrap_json_value(d);
            value_wraps_controls(&ud)
        });
        let is_direct_typed_control = r
            .get("type")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty())
            && !data_wraps_controls;
        if is_direct_typed_control {
            break;
        }
        match r.get("data") {
            Some(inner) if inner.is_object() || inner.is_array() => {
                let cloned = inner.clone();
                current = std::borrow::Cow::Owned(cloned);
            }
            Some(Value::String(_)) => {
                let parsed = unwrap_json_value(r.get("data").unwrap());
                if parsed.is_object() || parsed.is_array() {
                    current = std::borrow::Cow::Owned(parsed);
                } else {
                    break;
                }
            }
            _ => break,
        }
    }
    current
}

fn collect_controls_from_node(
    node: &Value,
    my_uid: &str,
    send2me_id: &str,
    out: &mut Vec<WsParsedAction>,
) {
    let effective_cow = unwrap_control_container_cow(node);
    let effective = effective_cow.as_ref();
    let controls_owned = effective
        .get("controls")
        .filter(|v| v.is_string())
        .map(unwrap_json_value);
    let actions_owned = effective
        .get("actions")
        .filter(|v| v.is_string())
        .map(unwrap_json_value);
    let mut items: Vec<&Value> = Vec::new();
    let mut matched_bucket = false;
    if let Some(arr) = effective
        .get("controls")
        .and_then(Value::as_array)
        .or_else(|| controls_owned.as_ref().and_then(Value::as_array))
    {
        matched_bucket = true;
        items.extend(arr.iter());
    }
    if let Some(arr) = effective
        .get("actions")
        .and_then(Value::as_array)
        .or_else(|| actions_owned.as_ref().and_then(Value::as_array))
    {
        matched_bucket = true;
        items.extend(arr.iter());
    }
    if !matched_bucket {
        if let Some(arr) = effective.as_array() {
            items.extend(arr.iter());
        } else if effective.is_object() {
            items.push(effective);
        }
    }

    for item in items {
        if let Some(voip_ev) = parse_voip_control_item(item) {
            out.push(WsParsedAction::Voip(voip_ev));
            continue;
        }
        if let Some(photo_ev) = parse_photo_success_control_item(item) {
            out.push(WsParsedAction::PhotoUploadDone(photo_ev));
            continue;
        }
        if let Some(voice_ev) = parse_voice_done_control_item(item) {
            out.push(WsParsedAction::VoiceUploadDone(voice_ev));
            continue;
        }
        if let Some((file_id, file_url)) = parse_file_done_control_item(item) {
            out.push(WsParsedAction::FileUploadDone { file_id, file_url });
            continue;
        }
        let (act_type, sub_act, data_node) = extract_control_act_and_data(item);
        if act_type == "quick_message" {
            parse_quick_message_control_events(&sub_act, &data_node, item, out);
            continue;
        }
        if act_type == "conv_settings" {
            parse_conv_settings_control_events(&sub_act, &data_node, item, out);
            continue;
        }
        if act_type == "my_settings" {
            parse_my_settings_control_events(&data_node, item, out);
            continue;
        }
        if act_type == "sticker" {
            parse_sticker_control_events(&sub_act, &data_node, item, out);
            continue;
        }
        if act_type == "transfer_sync2" {
            parse_transfer_sync2_control_events(&sub_act, &data_node, item, out);
            continue;
        }
        if act_type == "transfer_msg" {
            parse_transfer_msg_control_events(&sub_act, &data_node, item, out);
            continue;
        }
        if let Some(poll_action) =
            parse_poll_control_event(&act_type, &sub_act, &data_node, item)
        {
            out.push(poll_action);
            continue;
        }
        if matches!(act_type.as_str(), "fr" | "group") {
            if let Some(social_action) =
                parse_social_control_event(&act_type, &sub_act, &data_node, my_uid)
            {
                out.push(social_action);
            } else if let Some(board_action) = parse_board_control_event(
                &act_type,
                &sub_act,
                &data_node,
                item,
                my_uid,
                send2me_id,
            ) {
                out.push(board_action);
            } else if let Some(sync_action) =
                parse_thread_sync_control_event(&act_type, &sub_act, &data_node, item, my_uid)
            {
                out.push(sync_action);
            }
            continue;
        }
        if matches!(
            act_type.as_str(),
            "oneone" | "one_one" | "oneone_board" | "groupboard" | "group_board" | "board"
        ) {
            if let Some(board_action) = parse_board_control_event(
                &act_type,
                &sub_act,
                &data_node,
                item,
                my_uid,
                send2me_id,
            ) {
                out.push(board_action);
            }
            continue;
        }
        if let Some(typing_ev) = parse_typing_control_event(&act_type, &data_node, item, my_uid) {
            out.push(WsParsedAction::Typing(typing_ev));
            continue;
        }
        if act_type == "profile" {
            let resolved_profile_sub = if !sub_act.is_empty() {
                sub_act.as_str()
            } else {
                data_node
                    .get("act")
                    .or_else(|| data_node.get("action"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
            };
            let sub_low = resolved_profile_sub.trim().to_ascii_lowercase();
            if matches!(sub_low.as_str(), "online_status" | "mode") {
                if let Some(presence_action) =
                    parse_profile_presence_control_event(&sub_act, &data_node, my_uid)
                {
                    out.push(presence_action);
                }
                continue;
            }
            if matches!(sub_low.as_str(), "update" | "update_status") {
                let nested = data_node.get("data").and_then(unwrap_json_object);
                let node = nested.as_ref().unwrap_or(&data_node);
                let explicit_uid = pick_str(node, &["uid", "userId", "friendId", "fromUid", "id"])
                    .map(|s| clean_bare_uid(&s))
                    .filter(|s| !s.is_empty() && s != "0");
                let is_self_target = match explicit_uid.as_deref() {
                    None => true,
                    Some(uid) => !my_uid.is_empty() && is_self_uid(uid, my_uid),
                };
                if is_self_target {
                    let status = pick_str(node, &["status", "bio"]);
                    out.push(WsParsedAction::SelfProfileUpdated {
                        act: sub_low,
                        status,
                    });
                    continue;
                }
            }
        }
        if matches!(
            act_type.as_str(),
            "pinned_convers"
                | "mute"
                | "archived_chat"
                | "hidden_chat"
                | "alias"
                | "profile"
                | "label_convers"
        ) {
            if let Some(sync_action) =
                parse_thread_sync_control_event(&act_type, &sub_act, &data_node, item, my_uid)
            {
                out.push(sync_action);
            }
            continue;
        }
        let effective_act = if matches!(
            act_type.as_str(),
            "mark_unread" | "unread_mark" | "convers" | "conv"
        ) && !sub_act.is_empty()
        {
            match sub_act.as_str() {
                "remove"
                | "remove_unread_mark"
                | "remove-unread-mark"
                | "removeunreadmark"
                | "read"
                | "mark_read"
                | "clear_unread"
                | "clearunread"
                | "clear_unreads" => "remove_unread_mark",
                "add"
                | "add_unread_mark"
                | "add-unread-mark"
                | "addunreadmark"
                | "unread"
                | "mark_unread" => "add_unread_mark",
                other => other,
            }
        } else {
            act_type.as_str()
        };

        if effective_act == "undo_msg" || effective_act == "undo" {
            let g_mid = pick_str(&data_node, &["globalMsgId", "msgId", "gMsgID", "gMsgId"])
                .filter(|s| !s.is_empty() && s != "0" && s != "-1");
            let c_mid = pick_str(
                &data_node,
                &["cliMsgId", "clientMsgId", "cMsgID", "cMsgId", "cliMsgIdUndo"],
            )
            .filter(|s| !s.is_empty() && s != "0" && s != "-1");
            if let (Some((tid, _)), Some(mid)) = (
                extract_thread_id(&data_node, false, my_uid, send2me_id),
                g_mid.or_else(|| c_mid.clone()),
            ) {
                out.push(WsParsedAction::Recalled {
                    thread_id: tid,
                    msg_id: mid,
                    cli_msg_id: c_mid,
                });
            }
        } else if effective_act == "reaction" {
            let is_group = is_group_flag(&data_node) || is_group_flag(item);
            parse_reaction_item(&data_node, is_group, my_uid, send2me_id, out);
        } else if matches!(effective_act, "seen_msg" | "read_receipt") {
            let is_group = is_group_flag(&data_node) || is_group_flag(item);
            if data_node.get("clearUnreads").is_some() || data_node.get("clear_unreads").is_some() {
                collect_clear_unreads_from_node(&data_node, is_group, my_uid, send2me_id, out);
            } else if has_receipt_bucket(&data_node) {
                collect_receipts_from_node(&data_node, is_group, true, my_uid, send2me_id, out);
            } else if extract_seen_uids(&data_node).is_some() {
                parse_receipt_item(&data_node, is_group, true, my_uid, send2me_id, out);
            } else {
                let uid_from =
                    pick_str(&data_node, &["uidFrom", "fromUid", "fromId"]).unwrap_or_default();
                let is_self_flag =
                    has_truthy_self_flag(&data_node) || has_truthy_self_flag(item);
                let is_peer = !is_self_flag
                    && !uid_from.is_empty()
                    && uid_from != "0"
                    && (my_uid.is_empty() || !is_self_uid(&uid_from, my_uid));
                if is_peer {
                    parse_receipt_item(&data_node, is_group, true, my_uid, send2me_id, out);
                } else {
                    emit_read_control_actions(&data_node, item, false, my_uid, send2me_id, out);
                }
            }
        } else if matches!(
            effective_act,
            "seen"
                | "read"
                | "read_msg"
                | "mark_read"
                | "mark_as_read"
                | "clear_unread"
                | "clearunread"
                | "clear_unreads"
                | "remove_unread_mark"
                | "remove-unread-mark"
                | "removeunreadmark"
                | "unread"
                | "add_unread_mark"
                | "add-unread-mark"
                | "addunreadmark"
                | "mark_unread"
                | "mark_as_unread"
        ) {
            let is_unread = matches!(
                effective_act,
                "unread"
                    | "add_unread_mark"
                    | "add-unread-mark"
                    | "addunreadmark"
                    | "mark_unread"
                    | "mark_as_unread"
            );
            let is_group = is_group_flag(&data_node) || is_group_flag(item);
            if effective_act == "seen" && has_receipt_bucket(&data_node) {
                collect_receipts_from_node(&data_node, is_group, true, my_uid, send2me_id, out);
            } else if effective_act == "seen" && extract_seen_uids(&data_node).is_some() {
                parse_receipt_item(&data_node, is_group, true, my_uid, send2me_id, out);
            } else {
                let has_explicit_receipt = effective_act == "seen"
                    && (data_node.get("seenTs").is_some()
                        || data_node.get("msgId").is_some()
                        || data_node.get("globalMsgId").is_some()
                        || data_node.get("realMsgId").is_some());
                let uid_from =
                    pick_str(&data_node, &["uidFrom", "fromUid", "fromId"]).unwrap_or_default();
                let is_self_flag =
                    has_truthy_self_flag(&data_node) || has_truthy_self_flag(item);
                let is_peer = !is_self_flag
                    && !uid_from.is_empty()
                    && uid_from != "0"
                    && (my_uid.is_empty() || !is_self_uid(&uid_from, my_uid));
                if has_explicit_receipt && is_peer {
                    parse_receipt_item(&data_node, is_group, true, my_uid, send2me_id, out);
                } else {
                    emit_read_control_actions(
                        &data_node,
                        item,
                        is_unread,
                        my_uid,
                        send2me_id,
                        out,
                    );
                }
            }
        } else if data_node.get("clearUnreads").is_some() || data_node.get("clear_unreads").is_some()
        {
            let is_group = is_group_flag(&data_node) || is_group_flag(item);
            collect_clear_unreads_from_node(&data_node, is_group, my_uid, send2me_id, out);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_sticker_message_with_image_url() {
        let val = json!({
            "msgId": "m1",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.sticker",
            "content": "{\"catId\":1002,\"id\":2005,\"type\":1}",
            "ts": 1_700_000_000
        });
        let msg = parse_chat_message(&val, None, "456", "", false).unwrap();
        assert_eq!(msg.msg_type, "chat.sticker");
        assert_eq!(msg.text, "[Nhãn dán]");
        assert_eq!(
            msg.attachment_url.as_deref(),
            Some("https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=2005&size=130")
        );
    }

    #[test]
    fn normalizes_default_avatar_and_http_zalo_urls() {
        assert_eq!(normalize_avatar_url("https://s160-ava-talk.zadn.vn/default"), "");
        assert_eq!(
            normalize_avatar_url("http://s160-26-ava-talk.zadn.vn/14/abc.jpg"),
            "https://s160-26-ava-talk.zadn.vn/14/abc.jpg"
        );
        assert_eq!(normalize_media_url("javascript:alert(1)"), "");
        assert_eq!(normalize_media_url("http://evil.example/a.png"), "");
        assert_eq!(normalize_media_url("file:///C:/Windows/win.ini"), "");
    }

    #[test]
    fn extract_reactions_marks_me_and_handles_counts() {
        let val = json!({
            "msgId": "m2",
            "uidFrom": "999",
            "idTo": "456",
            "content": "hello",
            "ts": 1_700_000_001,
            "reactions": [
                { "rIcon": "/-strong", "uids": ["111", "456"] },
                { "rIcon": "/-heart", "uid": "222", "total": 2 },
                { "rIcon": "/-none", "rType": -1, "uid": "456" }
            ]
        });
        let msg = parse_chat_message(&val, None, "456", "", false).unwrap();
        assert_eq!(msg.reactions.len(), 2);
        let like = msg.reactions.iter().find(|r| r.emoji == "👍").unwrap();
        assert_eq!(like.count, 2);
        assert!(like.me);
        let heart = msg.reactions.iter().find(|r| r.emoji == "❤️").unwrap();
        assert_eq!(heart.count, 2);
        assert!(!heart.me);

        assert_eq!(msg.reaction_actors.len(), 3);
        let me_like = msg
            .reaction_actors
            .iter()
            .find(|a| a.me && a.emoji == "👍")
            .unwrap();
        assert_eq!(me_like.actor_id, "me");
        assert_eq!(me_like.count, 1);
        let peer_like = msg
            .reaction_actors
            .iter()
            .find(|a| !a.me && a.actor_id == "111" && a.emoji == "👍")
            .unwrap();
        assert_eq!(peer_like.count, 1);
        let peer_heart = msg
            .reaction_actors
            .iter()
            .find(|a| !a.me && a.actor_id == "222" && a.emoji == "❤️")
            .unwrap();
        assert_eq!(peer_heart.count, 2);

        let rusers_val = json!({
            "msgId": "m2b",
            "uidFrom": "999",
            "idTo": "456",
            "content": "rusers",
            "ts": 1_700_000_002,
            "reactions": [
                {
                    "rIcon": ":>",
                    "total": 4,
                    "rUsers": [
                        { "uid": "456", "total": 3 },
                        { "uid": "333", "count": 1 }
                    ]
                }
            ]
        });
        let msg2 = parse_chat_message(&rusers_val, None, "456", "", false).unwrap();
        assert_eq!(msg2.reaction_actors.len(), 2);
        assert!(msg2
            .reaction_actors
            .iter()
            .any(|a| a.me && a.actor_id == "me" && a.emoji == "😆" && a.count == 3));
        assert!(msg2
            .reaction_actors
            .iter()
            .any(|a| !a.me && a.actor_id == "333" && a.emoji == "😆" && a.count == 1));
    }

    #[test]
    fn parses_ws_reaction_add_and_remove_controls() {
        let ev = WsEvent {
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "reaction",
                        "data": {
                            "uidFrom": "456",
                            "idTo": "999",
                            "msgId": "m10",
                            "rIcon": "/-none",
                            "rType": -1
                        }
                    },
                    {
                        "act_type": "reaction",
                        "data": {
                            "uidFrom": "999",
                            "idTo": "456",
                            "msgId": "m10",
                            "rIcon": ":>",
                            "rType": 0
                        }
                    }
                ]
            }),
        };
        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 2);
        match &actions[0] {
            WsParsedAction::Reaction {
                msg_id,
                emoji,
                me,
                removed,
                ..
            } => {
                assert_eq!(msg_id, "m10");
                assert!(emoji.is_none());
                assert!(*me);
                assert!(*removed);
            }
            other => panic!("unexpected action: {other:?}"),
        }
        match &actions[1] {
            WsParsedAction::Reaction {
                msg_id,
                emoji,
                me,
                removed,
                ..
            } => {
                assert_eq!(msg_id, "m10");
                assert_eq!(emoji.as_deref(), Some("😆"));
                assert!(!*me);
                assert!(!*removed);
            }
            other => panic!("unexpected action: {other:?}"),
        }
    }

    #[test]
    fn parses_ws_undo_and_read_unread_control_actions() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "undo_msg",
                        "data": { "uidFrom": "999", "idTo": "456", "globalMsgId": "gm-99" }
                    },
                    {
                        "act_type": "seen",
                        "data": { "uidFrom": "999", "idTo": "456" }
                    },
                    {
                        "act_type": "mark_unread",
                        "data": { "uidFrom": "456", "idTo": "888" }
                    }
                ]
            }),
        };
        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 3);
        assert!(matches!(
            &actions[0],
            WsParsedAction::Recalled { thread_id, msg_id, .. } if thread_id == "999" && msg_id == "gm-99"
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "999" && !*is_unread
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888" && *is_unread
        ));
    }

    #[test]
    fn parses_cloud_self_messages_and_quote_snippets() {
        let val = json!({
            "msgId": "cm1",
            "uidFrom": "456",
            "idTo": "send2me_77",
            "content": "Ghi chu ca nhan",
            "ts": "1700000012",
            "quote": {
                "globalMsgId": "cm0",
                "fromD": "Tôi",
                "msg": "Tin goc"
            }
        });
        let msg = parse_chat_message(&val, None, "456", "send2me_77", false).unwrap();
        assert_eq!(msg.thread_id, "send2me_77");
        assert!(msg.is_outgoing);
        assert_eq!(msg.ts, 1_700_000_012_000);
        let q = msg.quote.unwrap();
        assert_eq!(q.msg_id, "cm0");
        assert_eq!(q.snippet, "Tin goc");
        assert_eq!(q.msg_type, None);
    }

    #[test]
    fn parses_attachment_quotes_with_filename_media_label_and_thumbnail() {
        let file_quote = json!({
            "msgId": "q-reply-1",
            "uidFrom": "123",
            "idTo": "456",
            "content": "Em đã xem file rồi",
            "ts": 1_796_000_100_000_i64,
            "quote": {
                "globalMsgId": "q-file-orig",
                "fromD": "Minh",
                "msg": "",
                "cliMsgType": 46,
                "attach": "{\"title\":\"BaoCao_Thang12.xlsx\",\"href\":\"https://f10-zpc.zdn.vn/BaoCao_Thang12.xlsx\",\"params\":\"{\\\"fileSize\\\":\\\"42000\\\"}\"}"
            }
        });
        let m_file = parse_chat_message(&file_quote, None, "999", "cloud-1", false).unwrap();
        let qf = m_file.quote.expect("file quote");
        assert_eq!(qf.msg_id, "q-file-orig");
        assert_eq!(qf.sender_name, "Minh");
        assert_eq!(qf.msg_type.as_deref(), Some("share.file"));
        assert_eq!(qf.attachment_name.as_deref(), Some("BaoCao_Thang12.xlsx"));
        assert_eq!(qf.snippet, "[Tập tin] BaoCao_Thang12.xlsx");
        assert_eq!(qf.thumb_url, None);

        let file_cap_quote = json!({
            "msgId": "q-reply-2",
            "uidFrom": "123",
            "idTo": "456",
            "content": "Ok anh",
            "ts": 1_796_000_101_000_i64,
            "quote": {
                "globalMsgId": "q-file-cap",
                "fromD": "Minh",
                "msg": "Bản chốt sáng nay",
                "cliMsgType": 46,
                "attach": "{\"title\":\"BaoCao_Thang12.xlsx\"}"
            }
        });
        let m_file_cap = parse_chat_message(&file_cap_quote, None, "999", "cloud-1", false).unwrap();
        let qfc = m_file_cap.quote.expect("file caption quote");
        assert_eq!(qfc.attachment_name.as_deref(), Some("BaoCao_Thang12.xlsx"));
        assert_eq!(qfc.snippet, "[Tập tin] BaoCao_Thang12.xlsx · Bản chốt sáng nay");

        let photo_quote = json!({
            "msgId": "q-reply-3",
            "uidFrom": "123",
            "idTo": "456",
            "content": "Ảnh đẹp quá",
            "ts": 1_796_000_102_000_i64,
            "quote": {
                "globalMsgId": "q-photo-orig",
                "fromD": "Lan",
                "msg": "",
                "cliMsgType": 32,
                "attach": "{\"thumb\":\"https://f5-zpg-r.zdn.vn/p_thumb.jpg\",\"href\":\"https://f5-zpg-r.zdn.vn/p_full.jpg\"}"
            }
        });
        let m_photo = parse_chat_message(&photo_quote, None, "999", "cloud-1", false).unwrap();
        let qp = m_photo.quote.expect("photo quote");
        assert_eq!(qp.msg_type.as_deref(), Some("chat.photo"));
        assert_eq!(qp.snippet, "[Hình ảnh]");
        assert_eq!(qp.thumb_url.as_deref(), Some("https://f5-zpg-r.zdn.vn/p_thumb.jpg"));
        assert_eq!(qp.attachment_name, None);

        let video_quote = json!({
            "msgId": "q-reply-4",
            "uidFrom": "123",
            "idTo": "456",
            "content": "Đã xem video",
            "ts": 1_796_000_103_000_i64,
            "quote": {
                "globalMsgId": "q-video-orig",
                "fromD": "Lan",
                "msg": "",
                "cliMsgType": 44,
                "attach": "{\"thumb\":\"https://f5-zpg-r.zdn.vn/v_thumb.jpg\",\"href\":\"https://f5-zpg-r.zdn.vn/clip.mp4\"}"
            }
        });
        let m_video = parse_chat_message(&video_quote, None, "999", "cloud-1", false).unwrap();
        let qv = m_video.quote.expect("video quote");
        assert_eq!(qv.msg_type.as_deref(), Some("chat.video.msg"));
        assert_eq!(qv.snippet, "[Video]");
        assert_eq!(qv.thumb_url.as_deref(), Some("https://f5-zpg-r.zdn.vn/v_thumb.jpg"));

        let poll_msg = MessageDto {
            msg_id: "p-1".into(),
            sender_name: "An".into(),
            text: "Bình chọn: Ăn gì?".into(),
            msg_type: "chat.poll".into(),
            attachment_name: Some("teza-poll:{\"poll_id\":1}".into()),
            ..Default::default()
        };
        let poll_q = build_quote_ref_from_message(&poll_msg);
        assert_eq!(poll_q.attachment_name, None);
        assert_eq!(poll_q.snippet, "Bình chọn: Ăn gì?");

        let sticker_msg = MessageDto {
            msg_id: "s-1".into(),
            sender_name: "An".into(),
            text: "[Nhãn dán]".into(),
            msg_type: "chat.sticker".into(),
            attachment_name: Some("sticker_42_999_t1.webp".into()),
            ..Default::default()
        };
        let sticker_q = build_quote_ref_from_message(&sticker_msg);
        assert_eq!(sticker_q.attachment_name, None);
        assert_eq!(sticker_q.snippet, "[Nhãn dán]");
    }

    #[test]
    fn parses_file_message_without_duplicating_filename_and_preserves_caption() {
        let no_caption = json!({
            "msgId": "f1",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.file",
            "content": {
                "title": "bao_cao.pdf",
                "href": "https://f10-zpc.zdn.vn/bao_cao.pdf",
                "params": "{\"checksum\":\"abc\"}"
            },
            "ts": 1_700_000_015_000_i64
        });
        let m1 = parse_chat_message(&no_caption, None, "999", "cloud-1", false).unwrap();
        assert_eq!(m1.attachment_name.as_deref(), Some("bao_cao.pdf"));
        assert_eq!(m1.text, "[Tập tin] bao_cao.pdf");

        let with_caption = json!({
            "msgId": "f2",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.file",
            "content": {
                "title": "bao_cao.pdf",
                "description": "Ban cap nhat moi nhat",
                "href": "https://f10-zpc.zdn.vn/bao_cao.pdf"
            },
            "ts": 1_700_000_016_000_i64
        });
        let m2 = parse_chat_message(&with_caption, None, "999", "cloud-1", false).unwrap();
        assert_eq!(m2.attachment_name.as_deref(), Some("bao_cao.pdf"));
        assert_eq!(m2.text, "Ban cap nhat moi nhat");
    }

    #[test]
    fn extracts_hd_photo_url_from_params_instead_of_root_thumb() {
        let photo = json!({
            "msgId": "img-hd-1",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.photo",
            "content": {
                "thumb": "https://f.zdn.vn/small_thumb.jpg",
                "href": "https://f.zdn.vn/normal_compressed.jpg",
                "params": "{\"oriUrl\":\"https://f.zdn.vn/original_hd.jpg\",\"hdUrl\":\"https://f.zdn.vn/hd.jpg\"}"
            },
            "ts": 1_700_000_018_000_i64
        });
        let parsed = parse_chat_message(&photo, None, "999", "cloud-1", false).unwrap();
        assert_eq!(
            parsed.attachment_url.as_deref(),
            Some("https://f.zdn.vn/original_hd.jpg")
        );

        let only_root_thumb_and_params_hd = json!({
            "msgId": "img-hd-2",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.photo",
            "content": {
                "thumb": "https://f.zdn.vn/small_thumb.jpg",
                "params": "{\"hdUrl\":\"https://f.zdn.vn/hd_from_params.jpg\"}"
            },
            "ts": 1_700_000_019_000_i64
        });
        let parsed2 =
            parse_chat_message(&only_root_thumb_and_params_hd, None, "999", "cloud-1", false)
                .unwrap();
        assert_eq!(
            parsed2.attachment_url.as_deref(),
            Some("https://f.zdn.vn/hd_from_params.jpg")
        );
    }

    #[test]
    fn parses_ws_seen_and_delivered_receipts() {
        let ev_seen_11 = WsEvent {
            cmd: CMD_SEEN_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "seenMsgs": [
                        { "idTo": "999", "uidFrom": "999", "seenTs": 1_700_000_050_i64 },
                        { "uidFrom": "456", "idTo": "456", "seenTs": 1_700_000_060_i64 }
                    ]
                }
            }),
        };
        let a1 = parse_ws_event(&ev_seen_11, "456", "");
        assert_eq!(a1.len(), 1);
        assert!(matches!(
            &a1[0],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "999" && *seen_ts == 1_700_000_050_000 && !*is_delivered_only
        ));

        let ev_seen_grp = WsEvent {
            cmd: CMD_SEEN_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "seenMsgs": [
                        { "grid": "888111", "seenUids": ["456", "777"], "ts": 1_700_000_090_000_i64 },
                        { "grid": "888222", "seenUids": ["456"], "ts": 1_700_000_091_000_i64 }
                    ]
                }
            }),
        };
        let a2 = parse_ws_event(&ev_seen_grp, "456", "");
        assert_eq!(a2.len(), 3);
        assert!(matches!(
            &a2[0],
            WsParsedAction::Read { thread_id, is_unread, .. }
                if thread_id == "888111" && !*is_unread
        ));
        assert!(matches!(
            &a2[1],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "888111" && *seen_ts == 1_700_000_090_000 && !*is_delivered_only
        ));
        assert!(matches!(
            &a2[2],
            WsParsedAction::Read { thread_id, is_unread, .. }
                if thread_id == "888222" && !*is_unread
        ));

        let ev_deliv = WsEvent {
            cmd: CMD_DELIVERED_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "deliverMsgs": [
                        { "idTo": "555", "ts": 1_700_000_120_000_i64 }
                    ]
                }
            }),
        };
        let a3 = parse_ws_event(&ev_deliv, "456", "");
        assert_eq!(a3.len(), 1);
        assert!(matches!(
            &a3[0],
            WsParsedAction::PeerSeen { thread_id, is_delivered_only, .. }
                if thread_id == "555" && *is_delivered_only
        ));
    }

    #[test]
    fn parses_reminder_message_without_thumb_image_and_extracts_metadata() {
        let rem = json!({
            "msgId": "7001",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.reminder",
            "ts": 1_700_000_000_000_i64,
            "content": {
                "title": "Họp giao ban tuần",
                "thumb": "https://stc-chat.zdn.vn/images/reminder_calendar_bg.png",
                "href": "https://chat.zalo.me",
                "params": "{\"reminderId\":\"r-42\",\"title\":\"Họp giao ban tuần\",\"startTime\":1700003600,\"repeat\":2}"
            }
        });
        let parsed = parse_chat_message(&rem, None, "999", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.reminder");
        assert!(parsed.attachment_url.is_none());
        assert_eq!(parsed.text, "Nhắc hẹn: Họp giao ban tuần");
        let meta = parsed.attachment_name.as_deref().unwrap();
        assert!(meta.starts_with("teza-reminder:"));
        assert!(meta.contains("1700003600000"));
        assert!(meta.contains("r-42"));
    }

    #[test]
    fn parses_ecard_reminder_notification_with_clock_title_and_thumb_url() {
        let rem = json!({
            "msgId": "8514082898696",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.ecard",
            "ts": 1_763_712_000_000_i64,
            "content": {
                "title": "⏰ uống nước để lấy năng lượng...",
                "description": "Thứ Bảy, 21 tháng 11 lúc 15:00",
                "thumb": "https://res-zalo.zadn.vn/upload/media/2018/8/3/reminder_2_1533262255293_116971.png",
                "href": "https://chat.zalo.me"
            }
        });
        let parsed = parse_chat_message(&rem, None, "999", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.reminder");
        assert!(parsed.attachment_url.is_none());
        assert_eq!(parsed.text, "Nhắc hẹn: uống nước để lấy năng lượng...");
        let meta = parsed.attachment_name.as_deref().unwrap();
        assert!(meta.starts_with("teza-reminder:"));
        assert!(meta.contains("uống nước để lấy năng lượng..."));
        assert!(meta.contains("Thứ Bảy, 21 tháng 11 lúc 15:00"));
    }

    #[test]
    fn parses_poll_message_metadata() {
        let poll = json!({
            "msgId": "7002",
            "uidFrom": "100",
            "grid": "888111",
            "msgType": "group.poll",
            "ts": 1_700_000_000_000_i64,
            "content": {
                "poll_id": 98765_i64,
                "question": "Trưa nay ăn gì?",
                "allow_multi_choices": true,
                "is_anonymous": false,
                "options": [
                    { "option_id": 1, "content": "Phở bò", "total_vote": 3, "voted": true },
                    { "option_id": 2, "content": "Bún chả", "total_vote": 1, "voted": false }
                ]
            }
        });
        let parsed = parse_chat_message(&poll, None, "999", "", true).unwrap();
        assert_eq!(parsed.msg_type, "chat.poll");
        assert!(parsed.attachment_url.is_none());
        assert_eq!(parsed.text, "Bình chọn: Trưa nay ăn gì?");
        let raw_meta = parsed.attachment_name.as_deref().unwrap();
        let json_str = raw_meta.strip_prefix("teza-poll:").unwrap();
        let dto: PollDto = serde_json::from_str(json_str).unwrap();
        assert_eq!(dto.poll_id, 98765);
        assert!(dto.allow_multi);
        assert_eq!(dto.options.len(), 2);
        assert_eq!(dto.options[0].votes, 3);
        assert!(dto.options[0].voted);
    }

    #[test]
    fn chat_link_never_stores_external_href_as_attachment_url() {
        let link_no_cdn_thumb = json!({
            "msgId": "link-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.link",
            "ts": 1_700_000_010_000_i64,
            "content": {
                "title": "Bài viết mới",
                "description": "Tóm tắt bài viết",
                "href": "https://vnexpress.net/bai-viet-123.html",
                "thumb": "https://i1-vnexpress.vnecdn.net/og.jpg"
            }
        });
        let parsed = parse_chat_message(&link_no_cdn_thumb, None, "999", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.link");
        assert!(parsed.attachment_url.is_none());
        assert!(parsed.attachment_name.is_none());
        assert!(parsed.text.contains("Tóm tắt bài viết"));
        assert!(parsed.text.contains("https://vnexpress.net/bai-viet-123.html"));

        let link_with_cdn_thumb = json!({
            "msgId": "link-2",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.link",
            "ts": 1_700_000_011_000_i64,
            "content": {
                "title": "Video hay",
                "href": "https://youtube.com/watch?v=abc",
                "thumb": "http://f10-zpc.zdn.vn/link-thumb.jpg"
            }
        });
        let parsed2 = parse_chat_message(&link_with_cdn_thumb, None, "999", "", false).unwrap();
        assert_eq!(
            parsed2.attachment_url.as_deref(),
            Some("https://f10-zpc.zdn.vn/link-thumb.jpg")
        );
        assert!(parsed2.text.contains("https://youtube.com/watch?v=abc"));

        let loc = json!({
            "msgId": "loc-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.location",
            "ts": 1_700_000_012_000_i64,
            "content": {
                "address": "Hà Nội",
                "href": "https://maps.google.com/?q=21.0285,105.8542",
                "thumb": "https://maps.googleapis.com/maps/api/staticmap?center=21,105"
            }
        });
        let parsed_loc = parse_chat_message(&loc, None, "999", "", false).unwrap();
        assert!(parsed_loc.attachment_url.is_none());
        assert!(parsed_loc.text.contains("https://maps.google.com/?q=21.0285,105.8542"));
    }

    #[test]
    fn forwarded_link_variants_extract_url_and_never_drop() {
        let fwd_rec_bare = json!({
            "msgId": "fwd-link-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_020_000_i64,
            "content": {
                "action": "recommender.link",
                "href": "https://vnexpress.net/tin-tuc-moi-456.html",
                "thumb": "https://i1-vnexpress.vnecdn.net/og.jpg"
            }
        });
        let p1 = parse_chat_message(&fwd_rec_bare, None, "999", "", false).unwrap();
        assert_eq!(p1.text, "https://vnexpress.net/tin-tuc-moi-456.html");
        assert!(p1.attachment_url.is_none());

        let fwd_rec_params = json!({
            "msgId": "fwd-link-2",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_021_000_i64,
            "content": {
                "action": "recommender.link",
                "params": "{\"link\":\"https://github.com/NguoiHaiPhong/Teza\",\"mediaTitle\":\"Teza Desktop\"}"
            }
        });
        let p2 = parse_chat_message(&fwd_rec_params, None, "999", "", false).unwrap();
        assert!(p2.text.contains("Teza Desktop"));
        assert!(p2.text.contains("https://github.com/NguoiHaiPhong/Teza"));

        let fwd_num = json!({
            "msgId": "fwd-link-3",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "38",
            "ts": 1_700_000_022_000_i64,
            "content": {
                "url": "www.youtube.com/watch?v=dQw4w9WgXcQ"
            }
        });
        let p3 = parse_chat_message(&fwd_num, None, "999", "", false).unwrap();
        assert_eq!(p3.text, "https://www.youtube.com/watch?v=dQw4w9WgXcQ");

        let card = json!({
            "msgId": "fwd-card-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_023_000_i64,
            "content": {
                "action": "recommender.userinfo",
                "params": "{\"phone\":\"0901234567\"}"
            }
        });
        let p4 = parse_chat_message(&card, None, "999", "", false).unwrap();
        assert_eq!(p4.text, "Danh thiếp: 0901234567");

        let ecard = json!({
            "msgId": "ecard-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.ecard",
            "ts": 1_700_000_024_000_i64,
            "content": {
                "title": "Chúc mừng sinh nhật",
                "href": "https://chat.zalo.me"
            }
        });
        let p5 = parse_chat_message(&ecard, None, "999", "", false).unwrap();
        assert_eq!(p5.text, "Chúc mừng sinh nhật");
    }

    #[test]
    fn contact_card_recommended_parses_to_rich_chat_card_without_external_url() {
        let card = json!({
            "msgId": "card-rich-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_030_000_i64,
            "content": {
                "action": "recommender.userinfo",
                "title": "Nguyễn Văn A",
                "description": "4291827364512345678",
                "thumb": "https://s120-ava-talk.zadn.vn/a/b/c.jpg",
                "href": "https://qr-talk.zdn.vn/1/2/qr.png",
                "params": "{\"contactUid\":\"4291827364512345678\",\"phone\":\"0901234567\",\"qrCodeUrl\":\"https://qr-talk.zdn.vn/1/2/qr.png\"}"
            }
        });
        let parsed = parse_chat_message(&card, None, "999", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.card");
        assert_eq!(parsed.text, "Danh thiếp: Nguyễn Văn A (0901234567)");
        assert!(parsed.attachment_url.is_none());
        let name = parsed.attachment_name.expect("teza-card metadata");
        let meta: Value =
            serde_json::from_str(name.strip_prefix("teza-card:").expect("prefix")).unwrap();
        assert_eq!(meta["userId"], "4291827364512345678");
        assert_eq!(meta["displayName"], "Nguyễn Văn A");
        assert_eq!(meta["phone"], "0901234567");
        assert_eq!(meta["avatar"], "https://s120-ava-talk.zadn.vn/a/b/c.jpg");
        assert_eq!(meta["qrCodeUrl"], "https://qr-talk.zdn.vn/1/2/qr.png");

        let card_desc_uid = json!({
            "msgId": "card-rich-2",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_031_000_i64,
            "content": {
                "action": "recommender.userinfo",
                "title": "Trần Minh",
                "description": "7788990011",
                "href": "https://zalo.me/0912345678"
            }
        });
        let parsed2 = parse_chat_message(&card_desc_uid, None, "999", "", false).unwrap();
        assert_eq!(parsed2.msg_type, "chat.card");
        assert_eq!(parsed2.text, "Danh thiếp: Trần Minh (0912345678)");
        assert!(!parsed2.text.contains("https://zalo.me"));
        let meta2: Value = serde_json::from_str(
            parsed2
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta2["userId"], "7788990011");
        assert_eq!(meta2["phone"], "0912345678");

        let card_zaloapp_qr = json!({
            "msgId": "card-rich-3",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_032_000_i64,
            "content": {
                "title": "Lê Thị B",
                "description": "",
                "thumb": "https://s120-ava-talk.zadn.vn/1/2/ava.jpg",
                "href": "https://zaloapp.com/qr/p/1a2b3c4d5e6f"
            }
        });
        let parsed3 = parse_chat_message(&card_zaloapp_qr, None, "999", "", false).unwrap();
        assert_eq!(parsed3.msg_type, "chat.card");
        assert_eq!(parsed3.text, "Danh thiếp: Lê Thị B");
        assert!(parsed3.attachment_url.is_none());
        let meta3: Value = serde_json::from_str(
            parsed3
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta3["displayName"], "Lê Thị B");
        assert_eq!(meta3["avatar"], "https://s120-ava-talk.zadn.vn/1/2/ava.jpg");
        assert_eq!(meta3["qrCodeUrl"], "");

        let card_zpg_qr = json!({
            "msgId": "card-rich-4",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_033_000_i64,
            "content": {
                "title": "Phạm C",
                "thumb": "https://s240-ava-talk.zadn.vn/c.jpg",
                "href": "https://f48-zpg-r.zdn.vn/123456789/qr_code.jpg"
            }
        });
        let parsed4 = parse_chat_message(&card_zpg_qr, None, "999", "", false).unwrap();
        assert_eq!(parsed4.msg_type, "chat.card");
        let meta4: Value = serde_json::from_str(
            parsed4
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(
            meta4["qrCodeUrl"],
            "https://f48-zpg-r.zdn.vn/123456789/qr_code.jpg"
        );

        let link_qr = json!({
            "msgId": "card-rich-5",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.link",
            "ts": 1_700_000_034_000_i64,
            "content": {
                "title": "Hoàng D",
                "thumb": "https://s120-ava-talk.zadn.vn/d.jpg",
                "href": "https://zaloapp.com/qr/p/xyz987654"
            }
        });
        let parsed5 = parse_chat_message(&link_qr, None, "999", "", false).unwrap();
        assert_eq!(parsed5.msg_type, "chat.card");
        assert_eq!(parsed5.text, "Danh thiếp: Hoàng D");

        let ext_link = json!({
            "msgId": "link-ext-6",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_035_000_i64,
            "content": {
                "action": "recommender.link",
                "title": "Tin tức hôm nay",
                "thumb": "https://photo-stal-6.zdn.vn/og_thumb.jpg",
                "href": "https://vnexpress.net/bai-viet-123.html"
            }
        });
        let parsed6 = parse_chat_message(&ext_link, None, "999", "", false).unwrap();
        assert_eq!(parsed6.msg_type, "chat.recommended");
        assert!(parsed6.text.contains("https://vnexpress.net/bai-viet-123.html"));

        let real_typo_card = json!({
            "msgId": "card-rich-7",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_036_000_i64,
            "content": {
                "action": "recommened.user",
                "title": "Tinh Thần Thép",
                "description": "",
                "thumb": "https://s160-26-ava-talk.zadn.vn/1/2/ava.jpg",
                "href": "https://zaloapp.com",
                "params": "{\"id\":\"8877665544332211\"}"
            }
        });
        let parsed7 = parse_chat_message(&real_typo_card, None, "999", "", false).unwrap();
        assert_eq!(parsed7.msg_type, "chat.card");
        assert_eq!(parsed7.text, "Danh thiếp: Tinh Thần Thép");
        assert!(parsed7.attachment_url.is_none());
        let meta7: Value = serde_json::from_str(
            parsed7
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta7["userId"], "8877665544332211");
        assert_eq!(meta7["displayName"], "Tinh Thần Thép");
        assert_eq!(meta7["avatar"], "https://s160-26-ava-talk.zadn.vn/1/2/ava.jpg");

        let real_typo_link = json!({
            "msgId": "link-ext-8",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_700_000_037_000_i64,
            "content": {
                "action": "recommened.link",
                "title": "Google Drive",
                "href": "https://drive.google.com/file/d/abc"
            }
        });
        let parsed8 = parse_chat_message(&real_typo_link, None, "999", "", false).unwrap();
        assert_eq!(parsed8.msg_type, "chat.recommended");
        assert!(parsed8.text.contains("https://drive.google.com/file/d/abc"));
    }

    #[test]
    fn normalize_media_url_and_object_params_file_url_extraction() {
        assert_eq!(
            normalize_media_url(r"HTTP:\/\/files.zalo.cloud\/a\/b.pdf"),
            "https://files.zalo.cloud/a/b.pdf"
        );
        assert_eq!(
            normalize_media_url("http://dl.zbox.vn:80/report.docx"),
            "https://dl.zbox.vn/report.docx"
        );
        assert_eq!(normalize_media_url("http://bucket.vngcloud.vn/x.pdf"), "");

        let file_msg = json!({
            "msgId": "f-obj-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.file",
            "ts": 1_700_000_020_000_i64,
            "content": {
                "title": "bao_cao.xlsx",
                "params": {
                    "fileUrl": "http://files.zalo.cloud/dl/bao_cao.xlsx",
                    "fileName": "bao_cao.xlsx"
                }
            }
        });
        let parsed = parse_chat_message(&file_msg, None, "999", "", false).unwrap();
        assert_eq!(
            parsed.attachment_url.as_deref(),
            Some("https://files.zalo.cloud/dl/bao_cao.xlsx")
        );
        assert_eq!(parsed.attachment_name.as_deref(), Some("bao_cao.xlsx"));
    }

    #[test]
    fn parses_ws_voip_control_events_across_wrapped_and_direct_shapes() {
        let ev_push = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "voip",
                                "act": "request",
                                "data": r#"{"callId":464564007,"uidN":"1000000000000000002","params":"{\"sessId\":\"abc\",\"rtpIP\":\"42.113.206.4:10490\"}"}"#
                            }
                        },
                        {
                            "content": "{\"act_type\":\"voip\",\"act\":\"ring_ring\",\"data\":{\"callId\":464564007,\"status\":0}}"
                        }
                    ]
                }
            }),
        };
        let a1 = parse_ws_event(&ev_push, "456", "");
        assert_eq!(a1.len(), 2);
        match &a1[0] {
            WsParsedAction::Voip(v) => {
                assert_eq!(v.act, "request");
                assert_eq!(v.call_id(), 464564007);
                let mp = v.media_params();
                assert_eq!(mp["sessId"], "abc");
                assert_eq!(mp["rtpIP"], "42.113.206.4:10490");
            }
            other => panic!("expected Voip, got {other:?}"),
        }
        match &a1[1] {
            WsParsedAction::Voip(v) => {
                assert_eq!(v.act, "ring_ring");
                assert_eq!(v.call_id(), 464564007);
                assert_eq!(v.status(), Some(0));
            }
            other => panic!("expected Voip, got {other:?}"),
        }

        let ev_pull_voip = WsEvent {
            cmd: CMD_CTRL_PULL_VOIP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "act_type": "voip",
                            "act": "answer",
                            "data": { "callId": "464564007", "status": "0" }
                        },
                        {
                            "act_type": "voip",
                            "act": "end_call",
                            "data": { "callId": 464564007 }
                        }
                    ]
                }
            }),
        };
        let a2 = parse_ws_event(&ev_pull_voip, "456", "");
        assert_eq!(a2.len(), 2);
        assert!(matches!(
            &a2[0],
            WsParsedAction::Voip(v) if v.act == "answer" && v.call_id() == 464564007 && v.status() == Some(0)
        ));
        assert!(matches!(
            &a2[1],
            WsParsedAction::Voip(v) if v.act == "end_call" && v.call_id() == 464564007
        ));

        let ev_mixed = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "act_type": "reaction",
                            "data": { "uidFrom": "999", "idTo": "456", "msgId": "m99", "rIcon": "/-heart" }
                        },
                        {
                            "content": { "act_type": "voip", "act": "cancel", "data": { "callId": 12345 } }
                        }
                    ]
                }
            }),
        };
        let a3 = parse_ws_event(&ev_mixed, "456", "");
        assert_eq!(a3.len(), 2);
        assert!(matches!(&a3[0], WsParsedAction::Reaction { msg_id, .. } if msg_id == "m99"));
        assert!(matches!(&a3[1], WsParsedAction::Voip(v) if v.act == "cancel" && v.call_id() == 12345));

        let direct_payload = json!({
            "act_type": "voip",
            "act": "request",
            "data": { "callId": 888999, "uidN": "1000000000000000009" }
        });
        let direct_extracted = extract_voip_controls(&direct_payload);
        assert_eq!(direct_extracted.len(), 1);
        assert_eq!(direct_extracted[0].act, "request");
        assert_eq!(direct_extracted[0].call_id(), 888999);

        let ev_direct = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: direct_payload,
        };
        let a4 = parse_ws_event(&ev_direct, "456", "");
        assert_eq!(a4.len(), 1);
        assert!(matches!(&a4[0], WsParsedAction::Voip(v) if v.act == "request" && v.call_id() == 888999));

        let arr_in_data = json!({
            "data": [
                { "act_type": "voip", "content": { "act": "ring_ring", "data": { "callId": 77 } } }
            ]
        });
        let extracted_arr = extract_voip_controls(&arr_in_data);
        assert_eq!(extracted_arr.len(), 1);
        assert_eq!(extracted_arr[0].act, "ring_ring");
        assert_eq!(extracted_arr[0].call_id(), 77);

        let double_wrapped = json!({
            "data": {
                "data": {
                    "controls": [
                        { "content": { "act_type": "voip", "act": "end_call", "data": { "callId": 88 } } }
                    ]
                }
            }
        });
        let extracted_dw = extract_voip_controls(&double_wrapped);
        assert_eq!(extracted_dw.len(), 1);
        assert_eq!(extracted_dw[0].act, "end_call");
        assert_eq!(extracted_dw[0].call_id(), 88);
    }

    #[test]
    fn parses_ws_controls_inside_numeric_type_envelope_without_breaking_direct_typed_controls() {
        let ev_num_type = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "type": 1,
                "data": {
                    "controls": [
                        {
                            "act_type": "undo_msg",
                            "data": { "uidFrom": "999", "idTo": "456", "globalMsgId": "gm-num-1" }
                        },
                        {
                            "content": {
                                "act_type": "voip",
                                "act": "request",
                                "data": { "callId": 555_123, "uidN": "999" }
                            }
                        }
                    ]
                }
            }),
        };
        let a_num = parse_ws_event(&ev_num_type, "456", "");
        assert_eq!(a_num.len(), 2);
        assert!(matches!(
            &a_num[0],
            WsParsedAction::Recalled { thread_id, msg_id, .. } if thread_id == "999" && msg_id == "gm-num-1"
        ));
        assert!(matches!(
            &a_num[1],
            WsParsedAction::Voip(v) if v.act == "request" && v.call_id() == 555_123
        ));

        let extracted_num = extract_voip_controls(&ev_num_type.payload);
        assert_eq!(extracted_num.len(), 1);
        assert_eq!(extracted_num[0].call_id(), 555_123);

        let ev_str_envelope = WsEvent {
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "type": "ctrl_envelope",
                "data": {
                    "controls": [
                        {
                            "act_type": "voip",
                            "act": "ring_ring",
                            "data": { "callId": 555_124 }
                        }
                    ]
                }
            }),
        };
        let a_env = parse_ws_event(&ev_str_envelope, "456", "");
        assert_eq!(a_env.len(), 1);
        assert!(matches!(
            &a_env[0],
            WsParsedAction::Voip(v) if v.act == "ring_ring" && v.call_id() == 555_124
        ));

        let ev_direct_type = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "type": "voip",
                "act": "answer",
                "data": { "callId": 555_125, "status": 0 }
            }),
        };
        let a_direct = parse_ws_event(&ev_direct_type, "456", "");
        assert_eq!(a_direct.len(), 1);
        assert!(matches!(
            &a_direct[0],
            WsParsedAction::Voip(v) if v.act == "answer" && v.call_id() == 555_125 && v.status() == Some(0)
        ));

        let ev_null_controls = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "type": 1,
                "controls": null,
                "data": {
                    "controls": [
                        { "act_type": "voip", "act": "cancel", "data": { "callId": 555_126 } }
                    ]
                }
            }),
        };
        let a_null_ctrl = parse_ws_event(&ev_null_controls, "456", "");
        assert_eq!(a_null_ctrl.len(), 1);
        assert!(matches!(
            &a_null_ctrl[0],
            WsParsedAction::Voip(v) if v.act == "cancel" && v.call_id() == 555_126
        ));

        let ev_num_direct_inner = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "type": 1,
                "data": {
                    "act_type": "voip",
                    "act": "end_call",
                    "data": { "callId": 555_127 }
                }
            }),
        };
        let a_num_inner = parse_ws_event(&ev_num_direct_inner, "456", "");
        assert_eq!(a_num_inner.len(), 1);
        assert!(matches!(
            &a_num_inner[0],
            WsParsedAction::Voip(v) if v.act == "end_call" && v.call_id() == 555_127
        ));

        let ev_610 = WsEvent {
            cmd: CMD_CTRL_PULL_610,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        { "act_type": "voip", "act": "request", "data": { "callId": 555_128 } }
                    ]
                }
            }),
        };
        let a_610 = parse_ws_event(&ev_610, "456", "");
        assert_eq!(a_610.len(), 1);
        assert!(matches!(
            &a_610[0],
            WsParsedAction::Voip(v) if v.act == "request" && v.call_id() == 555_128
        ));

        let ev_615 = WsEvent {
            cmd: 615,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        { "act_type": "voip", "act": "ring_ring", "data": { "callId": 555_129 } }
                    ]
                }
            }),
        };
        let a_615 = parse_ws_event(&ev_615, "456", "");
        assert_eq!(a_615.len(), 1);
        assert!(matches!(
            &a_615[0],
            WsParsedAction::Voip(v) if v.act == "ring_ring" && v.call_id() == 555_129
        ));
    }

    #[test]
    fn parses_call_log_messages_into_structured_teza_call_cards() {
        let voice_ok = json!({
            "msgId": "c-1",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "chat.call",
            "content": {
                "callType": 1,
                "duration": 85,
                "callStatus": "ended"
            },
            "ts": 1_700_000_000
        });
        let m1 = parse_chat_message(&voice_ok, None, "456", "", false).unwrap();
        assert_eq!(m1.msg_type, "chat.call");
        assert_eq!(m1.text, "Cuộc gọi thoại (01:25)");
        assert_eq!(
            m1.attachment_name.as_deref(),
            Some(r#"teza-call:{"callType":"voice","durationSecs":85,"outcome":"completed"}"#)
        );

        let voice_missed = json!({
            "msgId": "c-2",
            "uidFrom": "123",
            "idTo": "456",
            "msgType": "call.voice",
            "content": "{\"callId\":99,\"status\":6,\"duration\":0}",
            "ts": 1_700_000_010
        });
        let m2 = parse_chat_message(&voice_missed, None, "456", "", false).unwrap();
        assert_eq!(m2.msg_type, "chat.call");
        assert_eq!(m2.text, "Cuộc gọi thoại nhỡ");
        assert_eq!(
            m2.attachment_name.as_deref(),
            Some(r#"teza-call:{"callType":"voice","durationSecs":0,"outcome":"missed"}"#)
        );

        let video_declined = json!({
            "msgId": "c-3",
            "uidFrom": "456",
            "idTo": "123",
            "isSelf": true,
            "msgType": "chat.text",
            "content": {
                "callId": 100,
                "callType": 3,
                "reason": "rejected"
            },
            "ts": 1_700_000_020
        });
        let m3 = parse_chat_message(&video_declined, None, "456", "", false).unwrap();
        assert_eq!(m3.msg_type, "chat.call");
        assert_eq!(m3.text, "Cuộc gọi video bị từ chối");
        assert_eq!(
            m3.attachment_name.as_deref(),
            Some(r#"teza-call:{"callType":"video","durationSecs":0,"outcome":"declined"}"#)
        );

        let video_cancelled = json!({
            "msgId": "c-4",
            "uidFrom": "456",
            "idTo": "123",
            "isSelf": true,
            "msgType": "call.video",
            "content": { "params": "{\"duration\":0,\"callStatus\":\"cancelled\"}" },
            "ts": 1_700_000_030
        });
        let m4 = parse_chat_message(&video_cancelled, None, "456", "", false).unwrap();
        assert_eq!(m4.msg_type, "chat.call");
        assert_eq!(m4.text, "Đã hủy cuộc gọi video");
        assert_eq!(
            m4.attachment_name.as_deref(),
            Some(r#"teza-call:{"callType":"video","durationSecs":0,"outcome":"cancelled"}"#)
        );
    }

    #[test]
    fn parses_direct_503_self_seen_vs_peer_seen_and_ignores_self_delivered() {
        let ev_self_seen = WsEvent {
            cmd: CMD_SEEN_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "seenMsgs": [
                        { "uidFrom": "456", "idTo": "999", "seenTs": 1_700_000_100_i64 },
                        { "isSelf": true, "idTo": "888", "seenTs": 1_700_000_101_i64 },
                        { "isSelf": 1, "uidFrom": "777", "idTo": "456", "seenTs": 1_700_000_102_i64 },
                        { "uidFrom": "999", "idTo": "456", "seenTs": 1_700_000_103_i64 },
                        { "uidFrom": "456", "idTo": "456", "seenTs": 1_700_000_104_i64 }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev_self_seen, "456", "");
        assert_eq!(actions.len(), 4);
        assert!(matches!(
            &actions[0],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "999" && !*is_unread
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888" && !*is_unread
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "777" && !*is_unread
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "999" && *seen_ts == 1_700_000_103_000 && !*is_delivered_only
        ));

        let ev_self_deliv = WsEvent {
            cmd: CMD_DELIVERED_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "deliverMsgs": [
                        { "uidFrom": "456", "idTo": "999", "ts": 1_700_000_200_000_i64 }
                    ]
                }
            }),
        };
        assert!(parse_ws_event(&ev_self_deliv, "456", "").is_empty());
    }

    #[test]
    fn parses_group_523_self_peer_mixed_and_normalizes_group_ids() {
        let ev_grp = WsEvent {
            cmd: CMD_SEEN_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "seenMsgs": [
                        { "grid": "g888111", "seenUids": ["456"], "ts": 1_700_000_010_000_i64 },
                        { "grid": "group_888222", "seenUids": ["777"], "ts": 1_700_000_011_000_i64 },
                        { "groupId": "G888333", "seenUids": ["456_0", "777_1"], "ts": 1_700_000_012_000_i64 },
                        { "grid": "888444", "uidFrom": "456", "ts": 1_700_000_013_000_i64 },
                        { "grid": "888555", "isSelf": true, "ts": 1_700_000_014_000_i64 },
                        { "grid": "888666", "uidFrom": "777", "ts": 1_700_000_015_000_i64 }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev_grp, "456", "");
        assert_eq!(actions.len(), 7);
        assert!(matches!(
            &actions[0],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888111" && !*is_unread
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "888222" && *seen_ts == 1_700_000_011_000 && !*is_delivered_only
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888333" && !*is_unread
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "888333" && *seen_ts == 1_700_000_012_000 && !*is_delivered_only
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888444" && !*is_unread
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888555" && !*is_unread
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "888666" && *seen_ts == 1_700_000_015_000 && !*is_delivered_only
        ));

        let ev_grp_deliv = WsEvent {
            cmd: CMD_DELIVERED_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "deliverMsgs": [
                        { "grid": "888777", "seenUids": ["456"], "ts": 1_700_000_016_000_i64 }
                    ]
                }
            }),
        };
        assert!(parse_ws_event(&ev_grp_deliv, "456", "").is_empty());
    }

    #[test]
    fn parses_control_seen_msg_read_receipt_stringified_content_and_batch_convs() {
        let ev_ctrl = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "act_type": "seen_msg",
                            "data": { "uidFrom": "456", "idTo": "999" }
                        },
                        {
                            "act_type": "read_receipt",
                            "data": { "uidFrom": "0", "idTo": "888" }
                        },
                        {
                            "act_type": "seen_msg",
                            "data": { "uidFrom": "999", "idTo": "456", "seenTs": 1_700_000_300_i64 }
                        },
                        {
                            "content": "{\"act_type\":\"seen_msg\",\"data\":\"{\\\"grid\\\":\\\"g555111\\\",\\\"seenUids\\\":[\\\"456\\\",\\\"777\\\"],\\\"ts\\\":1700000400000}\"}"
                        },
                        {
                            "content": "{\"act_type\":\"remove_unread_mark\",\"data\":\"{\\\"convsUser\\\":[{\\\"id\\\":\\\"101\\\",\\\"ts\\\":\\\"1700\\\"},\\\"102\\\"],\\\"convsGroup\\\":[{\\\"id\\\":\\\"g601\\\"},\\\"group_602\\\"]}\"}"
                        },
                        {
                            "type": 1,
                            "content": {
                                "act_type": "add_unread_mark",
                                "data": {
                                    "param": "{\"convsUser\":[{\"id\":\"201\"}],\"convsGroup\":[{\"id\":\"701\"}]}"
                                }
                            }
                        },
                        {
                            "act_type": "seen",
                            "data": { "grid": "9001", "seenUids": ["777"], "ts": 1_700_000_500_000_i64 }
                        }
                    ]
                }
            }),
        };

        let actions = parse_ws_event(&ev_ctrl, "456", "");
        assert_eq!(actions.len(), 12);
        assert!(matches!(
            &actions[0],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "999" && !*is_unread
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "888" && !*is_unread
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "999" && *seen_ts == 1_700_000_300_000 && !*is_delivered_only
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "555111" && !*is_unread
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "555111" && *seen_ts == 1_700_000_400_000 && !*is_delivered_only
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "101" && !*is_unread
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "102" && !*is_unread
        ));
        assert!(matches!(
            &actions[7],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "601" && !*is_unread
        ));
        assert!(matches!(
            &actions[8],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "602" && !*is_unread
        ));
        assert!(matches!(
            &actions[9],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "201" && *is_unread
        ));
        assert!(matches!(
            &actions[10],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "701" && *is_unread
        ));
        assert!(matches!(
            &actions[11],
            WsParsedAction::PeerSeen { thread_id, seen_ts, is_delivered_only }
                if thread_id == "9001" && *seen_ts == 1_700_000_500_000 && !*is_delivered_only
        ));
    }

    #[test]
    fn parses_ws_601_friend_social_events_and_skips_duplicate_req() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        { "content": { "act_type": "fr", "act": "add", "data": "\"1001\"" } },
                        { "content": { "act_type": "fr", "act": "remove", "data": "\"1002_0\"" } },
                        { "content": { "act_type": "fr", "act": "block", "data": "1003" } },
                        { "content": { "act_type": "fr", "act": "unblock", "data": "1003" } },
                        { "content": { "act_type": "fr", "act": "req", "data": "{\"fromUid\":\"1004\",\"toUid\":\"999\"}" } },
                        { "content": { "act_type": "fr", "act": "req_v2", "data": "{\"fromUid\":\"1004\",\"toUid\":\"999\",\"src\":30,\"message\":\"Hi\"}" } },
                        { "content": { "act_type": "fr", "act": "reject", "data": "{\"fromUid\":\"999\",\"toUid\":\"1005\"}" } },
                        { "content": { "act_type": "fr", "act": "undo_req", "data": "{\"fromUid\":\"1006\",\"toUid\":\"999\"}" } }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "999", "");
        assert_eq!(actions.len(), 7);
        assert!(matches!(
            &actions[0],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed }
                if kind == "friend_added" && thread_id.is_none() && user_id.as_deref() == Some("1001") && !*self_removed
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "friend_removed" && user_id.as_deref() == Some("1002")
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "user_blocked" && user_id.as_deref() == Some("1003")
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "user_unblocked" && user_id.as_deref() == Some("1003")
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "friend_request_received" && user_id.as_deref() == Some("1004")
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "friend_request_rejected" && user_id.as_deref() == Some("1005")
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::SocialEvent { kind, user_id, .. }
                if kind == "friend_request_undone" && user_id.as_deref() == Some("1006")
        ));
    }

    #[test]
    fn parses_ws_601_group_social_events_with_self_removed_detection() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "group",
                        "content": {
                            "act": "leave",
                            "data": "{\"groupId\":\"g888111\",\"creatorId\":\"100\",\"sourceId\":\"999\",\"updateMembers\":[{\"id\":\"999\",\"dName\":\"Me\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "leave",
                            "data": "{\"groupId\":\"g888111\",\"creatorId\":\"100\",\"sourceId\":\"200\",\"updateMembers\":[{\"id\":\"200\",\"dName\":\"Other\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remove_member",
                            "data": "{\"groupId\":\"group_888222\",\"creatorId\":\"100\",\"sourceId\":\"100\",\"updateMembers\":[{\"id\":\"999_0\",\"dName\":\"Me\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remove_member",
                            "data": "{\"groupId\":\"888222\",\"creatorId\":\"999\",\"sourceId\":\"999\",\"updateMembers\":[{\"id\":\"300\",\"dName\":\"Kicked\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "block_member",
                            "data": "{\"groupId\":\"888333\",\"sourceId\":\"100\",\"updateMembers\":[{\"id\":\"999\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "join",
                            "data": "{\"groupId\":\"888444\",\"sourceId\":\"100\",\"updateMembers\":[{\"id\":\"999\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "add_admin",
                            "data": "{\"groupId\":\"888555\",\"sourceId\":\"100\",\"updateMembers\":[{\"id\":\"200\"}]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remove_admin",
                            "data": "{\"groupId\":\"888555\",\"sourceId\":\"100\",\"updateMembers\":[{\"id\":\"200\"}]}"
                        }
                    }
                ]
            }),
        };

        let actions = parse_ws_event(&ev, "999", "");
        assert_eq!(actions.len(), 8);

        assert!(matches!(
            &actions[0],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed }
                if kind == "group_left" && thread_id.as_deref() == Some("888111") && user_id.as_deref() == Some("999") && *self_removed
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed }
                if kind == "group_left" && thread_id.as_deref() == Some("888111") && user_id.as_deref() == Some("200") && !*self_removed
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed }
                if kind == "group_member_removed" && thread_id.as_deref() == Some("888222") && user_id.as_deref() == Some("999") && *self_removed
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed }
                if kind == "group_member_removed" && thread_id.as_deref() == Some("888222") && user_id.as_deref() == Some("300") && !*self_removed
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::SocialEvent { kind, thread_id, self_removed, .. }
                if kind == "group_member_removed" && thread_id.as_deref() == Some("888333") && *self_removed
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::SocialEvent { kind, thread_id, self_removed, .. }
                if kind == "group_member_joined" && thread_id.as_deref() == Some("888444") && !*self_removed
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::SocialEvent { kind, thread_id, self_removed, .. }
                if kind == "group_admin_changed" && thread_id.as_deref() == Some("888555") && !*self_removed
        ));
        assert!(matches!(
            &actions[7],
            WsParsedAction::SocialEvent { kind, thread_id, self_removed, .. }
                if kind == "group_admin_changed" && thread_id.as_deref() == Some("888555") && !*self_removed
        ));
    }

    #[test]
    fn parses_ws_612_live_reactions_dm_group_self_peer_unreact_and_zero_gmsgid() {
        assert!(is_reaction_ws_cmd(CMD_REACTION_PULL_1_1));
        assert!(is_reaction_ws_cmd(CMD_REACTION_PULL_GROUP));
        assert!(is_reaction_ws_cmd(CMD_REACTION_PUSH));
        assert!(!is_reaction_ws_cmd(CMD_PUSH_MSG_1_1));
        assert!(!is_reaction_ws_cmd(CMD_CTRL_PUSH_CTRL));

        let ev = WsEvent {
            cmd: CMD_REACTION_PUSH,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "reacts": [
                        {
                            "msgId": "9000001",
                            "cliMsgId": "1782286280001",
                            "msgType": "chat.reaction",
                            "uidFrom": "0",
                            "idTo": "999",
                            "content": "{\"rMsg\":[{\"gMsgID\":75001,\"cMsgID\":1782286269001,\"msgType\":1}],\"rIcon\":\"/-heart\",\"rType\":5,\"source\":6}"
                        },
                        {
                            "msgId": "9000002",
                            "cliMsgId": "1782286280002",
                            "msgType": "chat.reaction",
                            "uidFrom": "999",
                            "idTo": "0",
                            "content": "{\"rMsg\":[{\"gMsgID\":\"75002\",\"cMsgID\":\"1782286269002\",\"msgType\":1}],\"rIcon\":\":>\",\"rType\":0,\"source\":0}"
                        },
                        {
                            "msgId": "9000003",
                            "cliMsgId": "1782286280003",
                            "msgType": "chat.reaction",
                            "uidFrom": "0",
                            "idTo": "999",
                            "content": "{\"rMsg\":[{\"gMsgID\":75001,\"cMsgID\":1782286269001,\"msgType\":1}],\"rIcon\":\"\",\"rType\":-1,\"source\":6}"
                        },
                        {
                            "msgId": "9000004",
                            "cliMsgId": "1782286280004",
                            "msgType": "chat.reaction",
                            "uidFrom": "999",
                            "idTo": "456",
                            "content": "{\"rMsg\":[{\"gMsgID\":75002,\"cMsgID\":1782286269002,\"msgType\":1}],\"rIcon\":\"\",\"rType\":-1,\"source\":0}"
                        },
                        {
                            "msgId": "9000005",
                            "cliMsgId": "1782286280005",
                            "msgType": "chat.reaction",
                            "uidFrom": "0",
                            "idTo": "0",
                            "content": "{\"rMsg\":[{\"gMsgID\":75003,\"cMsgID\":1782286269003,\"msgType\":1}],\"rIcon\":\"/-strong\",\"rType\":3,\"source\":0}"
                        }
                    ],
                    "reactGroups": [
                        {
                            "actionId": "1613363535484",
                            "msgId": "7970889894523",
                            "cliMsgId": "1782286279460",
                            "msgType": "chat.reaction",
                            "uidFrom": "8780300047720658810",
                            "idTo": "group_7560225984834507848",
                            "content": "{\"rType\":5,\"rMsg\":[{\"cMsgID\":1782286269667,\"gMsgID\":0,\"msgType\":1}],\"source\":0,\"msgSender\":\"456\",\"rIcon\":\"/-heart\"}"
                        },
                        {
                            "msgId": "7970889894524",
                            "cliMsgId": "1782286279461",
                            "msgType": "chat.reaction",
                            "uidFrom": "0",
                            "idTo": "g7560225984834507848",
                            "content": "{\"rType\":75,\"rMsg\":[{\"cMsgID\":1782286269668,\"gMsgID\":75099,\"msgType\":32}],\"source\":0,\"rIcon\":\"🔥\"}"
                        },
                        {
                            "msgId": "7970889894525",
                            "cliMsgId": "1782286279462",
                            "msgType": "chat.reaction",
                            "uidFrom": "777",
                            "idTo": "7560225984834507848",
                            "content": "{\"rType\":32,\"rMsg\":[{\"cMsgID\":1782286269668,\"gMsgID\":75099,\"msgType\":32}],\"source\":0}"
                        }
                    ]
                }
            }),
        };

        let actions = parse_ws_event(&ev, "456", "send2me_77");
        assert_eq!(actions.len(), 8);

        assert!(matches!(
            &actions[0],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, actor_id, emoji, me, removed, .. }
                if thread_id == "999"
                    && msg_id == "75001"
                    && cli_msg_id.as_deref() == Some("1782286269001")
                    && actor_id.as_deref() == Some("456")
                    && emoji.as_deref() == Some("❤️")
                    && *me
                    && !*removed
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, actor_id, emoji, me, removed, .. }
                if thread_id == "999"
                    && msg_id == "75002"
                    && cli_msg_id.as_deref() == Some("1782286269002")
                    && actor_id.as_deref() == Some("999")
                    && emoji.as_deref() == Some("😆")
                    && !*me
                    && !*removed
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::Reaction { thread_id, msg_id, emoji, me, removed, .. }
                if thread_id == "999" && msg_id == "75001" && emoji.is_none() && *me && *removed
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::Reaction { thread_id, msg_id, actor_id, emoji, me, removed, .. }
                if thread_id == "999"
                    && msg_id == "75002"
                    && actor_id.as_deref() == Some("999")
                    && emoji.is_none()
                    && !*me
                    && *removed
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::Reaction { thread_id, msg_id, emoji, me, removed, .. }
                if thread_id == "send2me_77"
                    && msg_id == "75003"
                    && emoji.as_deref() == Some("👍")
                    && *me
                    && !*removed
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, actor_id, emoji, me, removed, .. }
                if thread_id == "7560225984834507848"
                    && msg_id == "1782286269667"
                    && cli_msg_id.as_deref() == Some("1782286269667")
                    && actor_id.as_deref() == Some("8780300047720658810")
                    && emoji.as_deref() == Some("❤️")
                    && !*me
                    && !*removed
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, emoji, me, removed, .. }
                if thread_id == "7560225984834507848"
                    && msg_id == "75099"
                    && cli_msg_id.as_deref() == Some("1782286269668")
                    && emoji.as_deref() == Some("🔥")
                    && *me
                    && !*removed
        ));
        assert!(matches!(
            &actions[7],
            WsParsedAction::Reaction { thread_id, msg_id, emoji, me, removed, .. }
                if thread_id == "7560225984834507848"
                    && msg_id == "75099"
                    && emoji.as_deref() == Some("😮")
                    && !*me
                    && !*removed
        ));
    }

    #[test]
    fn parses_ws_610_611_pulled_reactions_and_preserves_cli_msg_id_on_messages() {
        let ev_610 = WsEvent {
            cmd: CMD_REACTION_PULL_1_1,
            sub_cmd: 1,
            version: 1,
            payload: json!({
                "data": {
                    "reacts": [
                        {
                            "uidFrom": "999",
                            "idTo": "456",
                            "content": {
                                "rMsg": [{ "gMsgID": "81001", "cMsgID": "1780000000001", "msgType": 1 }],
                                "rIcon": ":-((",
                                "rType": 2,
                                "source": 6
                            }
                        }
                    ]
                }
            }),
        };
        let a_610 = parse_ws_event(&ev_610, "456", "");
        assert_eq!(a_610.len(), 1);
        assert!(matches!(
            &a_610[0],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, emoji, me, removed, .. }
                if thread_id == "999"
                    && msg_id == "81001"
                    && cli_msg_id.as_deref() == Some("1780000000001")
                    && emoji.as_deref() == Some("😢")
                    && !*me
                    && !*removed
        ));

        let ev_611 = WsEvent {
            cmd: CMD_REACTION_PULL_GROUP,
            sub_cmd: 1,
            version: 1,
            payload: json!({
                "data": {
                    "reactGroups": [
                        {
                            "uidFrom": "0",
                            "idTo": "555666",
                            "content": {
                                "rMsg": [{ "gMsgID": "82001", "cMsgID": "1780000000002", "msgType": 1 }],
                                "rIcon": ":-h",
                                "rType": 20,
                                "source": 6
                            }
                        }
                    ]
                }
            }),
        };
        let a_611 = parse_ws_event(&ev_611, "456", "");
        assert_eq!(a_611.len(), 1);
        assert!(matches!(
            &a_611[0],
            WsParsedAction::Reaction { thread_id, msg_id, emoji, me, removed, .. }
                if thread_id == "555666"
                    && msg_id == "82001"
                    && emoji.as_deref() == Some("😠")
                    && *me
                    && !*removed
        ));

        let ev_501 = WsEvent {
            cmd: CMD_PUSH_MSG_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [
                        {
                            "msgId": "83001",
                            "cliMsgId": "1780000000003",
                            "uidFrom": "999",
                            "idTo": "456",
                            "msgType": "chat.text",
                            "content": "Hi from phone",
                            "ts": "1780000000450"
                        },
                        {
                            "msgId": "83002",
                            "cliMsgId": "1780000000009",
                            "uidFrom": "999",
                            "idTo": "456",
                            "msgType": "chat.reaction",
                            "content": "{\"rMsg\":[{\"gMsgID\":83001,\"cMsgID\":1780000000003,\"msgType\":1}],\"rIcon\":\"/-heart\",\"rType\":5}"
                        }
                    ]
                }
            }),
        };
        let a_501 = parse_ws_event(&ev_501, "456", "");
        assert_eq!(a_501.len(), 2);
        match &a_501[0] {
            WsParsedAction::Message { msg: m, is_group } => {
                assert!(!is_group);
                assert_eq!(m.msg_id, "83001");
                assert_eq!(m.cli_msg_id.as_deref(), Some("1780000000003"));
                assert_eq!(m.ts, 1_780_000_000_450);
            }
            other => panic!("expected Message, got {other:?}"),
        }
        assert!(matches!(
            &a_501[1],
            WsParsedAction::Reaction { thread_id, msg_id, cli_msg_id, emoji, me, removed, .. }
                if thread_id == "999"
                    && msg_id == "83001"
                    && cli_msg_id.as_deref() == Some("1780000000003")
                    && emoji.as_deref() == Some("❤️")
                    && !*me
                    && !*removed
        ));
    }

    #[test]
    fn parses_ws_504_and_524_clear_unreads_from_mobile_and_desktop() {
        let ev_504 = WsEvent {
            cmd: CMD_CLEAR_UNREAD_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "clearUnreads": [
                        { "idTo": "999001", "isGroup": 0, "lastMsgId": "7451001", "ts": 0, "type": 0 },
                        { "idTo": "999002", "isGroup": 0, "lastMsgId": "7451002", "ts": 0, "type": 1 },
                        { "idTo": "-1", "isGroup": 0, "lastMsgId": "0", "ts": 0, "type": 2 },
                        { "idTo": "0", "isGroup": 0, "lastMsgId": "7451003", "ts": 0, "type": 0 }
                    ],
                    "msgs": [],
                    "groupMsgs": [],
                    "more": 0
                }
            }),
        };
        let a_504 = parse_ws_event(&ev_504, "456", "cloud_456");
        assert_eq!(a_504.len(), 2);
        assert!(matches!(
            &a_504[0],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "999001"
                    && !*is_unread
                    && last_msg_id.as_deref() == Some("7451001")
        ));
        assert!(matches!(
            &a_504[1],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "cloud_456"
                    && !*is_unread
                    && last_msg_id.as_deref() == Some("7451003")
        ));

        let ev_524 = WsEvent {
            cmd: CMD_CLEAR_UNREAD_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "clearUnreads": [
                        { "idTo": "g888777", "isGroup": 1, "lastMsgId": "7452001", "ts": 0, "type": 0 },
                        { "idTo": "888778", "isGroup": 1, "lastMsgId": "7452002", "ts": 0, "type": 0 },
                        { "idTo": "888779", "isGroup": 1, "lastMsgId": "7452003", "ts": 0, "type": 1 }
                    ],
                    "msgs": [],
                    "groupMsgs": [],
                    "more": 0
                }
            }),
        };
        let a_524 = parse_ws_event(&ev_524, "456", "");
        assert_eq!(a_524.len(), 2);
        assert!(matches!(
            &a_524[0],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "888777"
                    && !*is_unread
                    && last_msg_id.as_deref() == Some("7452001")
        ));
        assert!(matches!(
            &a_524[1],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "888778"
                    && !*is_unread
                    && last_msg_id.as_deref() == Some("7452002")
        ));
    }

    #[test]
    fn parses_ws_502_seens_522_group_seens_uid_zero_and_602_actions() {
        let ev_502 = WsEvent {
            cmd: CMD_DELIVERED_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "delivereds": [],
                    "seens": [
                        { "idTo": "999", "msgId": "5001", "realMsgId": "5001" },
                        { "uidFrom": "0", "idTo": "888", "msgId": "5002" }
                    ]
                }
            }),
        };
        let a_502 = parse_ws_event(&ev_502, "456", "");
        assert_eq!(a_502.len(), 2);
        assert!(matches!(
            &a_502[0],
            WsParsedAction::PeerSeen { thread_id, is_delivered_only, .. }
                if thread_id == "999" && !*is_delivered_only
        ));
        assert!(matches!(
            &a_502[1],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "888" && !*is_unread && last_msg_id.as_deref() == Some("5002")
        ));

        let ev_522 = WsEvent {
            cmd: CMD_DELIVERED_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "delivereds": [],
                    "groupSeens": [
                        { "msgId": "6001", "groupId": "g777001", "seenUids": ["456"] },
                        { "msgId": "6002", "groupId": "777002", "seenUids": ["0", "333"] }
                    ]
                }
            }),
        };
        let a_522 = parse_ws_event(&ev_522, "456", "");
        assert_eq!(a_522.len(), 3);
        assert!(matches!(
            &a_522[0],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "777001" && !*is_unread && last_msg_id.as_deref() == Some("6001")
        ));
        assert!(matches!(
            &a_522[1],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "777002" && !*is_unread && last_msg_id.as_deref() == Some("6002")
        ));
        assert!(matches!(
            &a_522[2],
            WsParsedAction::PeerSeen { thread_id, is_delivered_only, .. }
                if thread_id == "777002" && !*is_delivered_only
        ));

        let ev_602 = WsEvent {
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "actions": [
                        {
                            "act_type": "conv",
                            "act": "removeUnreadMark",
                            "data": "{\"convsUser\":[\"111\"],\"convsGroup\":[\"g222\"]}"
                        },
                        {
                            "act_type": "conv",
                            "act": "addUnreadMark",
                            "data": "{\"convsUser\":[\"333\"],\"convsGroup\":[]}"
                        }
                    ]
                }
            }),
        };
        let a_602 = parse_ws_event(&ev_602, "456", "");
        assert_eq!(a_602.len(), 3);
        assert!(matches!(
            &a_602[0],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "111" && !*is_unread
        ));
        assert!(matches!(
            &a_602[1],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "222" && !*is_unread
        ));
        assert!(matches!(
            &a_602[2],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "333" && *is_unread
        ));

        let ev_510 = WsEvent {
            cmd: CMD_PULL_MSG_1_1,
            sub_cmd: 1,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [
                        {
                            "msgId": "7001",
                            "cliMsgId": "1780000007001",
                            "uidFrom": "999",
                            "idTo": "456",
                            "msgType": "chat.text",
                            "content": "Already read on phone",
                            "ts": "1780000007001"
                        }
                    ],
                    "clearUnreads": [
                        { "idTo": "999", "isGroup": 0, "lastMsgId": "7001", "ts": 0, "type": 0 }
                    ]
                }
            }),
        };
        let a_510 = parse_ws_event(&ev_510, "456", "");
        assert_eq!(a_510.len(), 2);
        assert!(matches!(&a_510[0], WsParsedAction::Message { msg: m, is_group: false } if m.msg_id == "7001"));
        assert!(matches!(
            &a_510[1],
            WsParsedAction::Read { thread_id, is_unread, last_msg_id }
                if thread_id == "999" && !*is_unread && last_msg_id.as_deref() == Some("7001")
        ));
    }

    #[test]
    fn pin_notice_prefers_full_action_to_actor_and_respects_other_messages() {
        let mut event = json!({
            "msgId": "88004", "uidFrom": "100", "dName": "Minh", "grid": "g888111",
            "msgType": "group.action", "ts": 1_750_000_000_000_i64,
            "content": {
                "description": "Minh", "action": "msginfo.actionlist",
                "title": "Minh đã chỉnh sửa danh sách ghim"
            }
        });
        let body = |v: &Value| parse_chat_message(v, None, "999", "", true).unwrap().text;
        let expected = "Minh đã chỉnh sửa danh sách ghim";
        assert_eq!(
            format_thread_preview(expected, false, "Minh", true),
            expected
        );
        assert_eq!(body(&event), expected);
        event["msgType"] = json!("chat.text");
        assert_eq!(body(&event), "Minh");
        event["msgType"] = json!("chat.info");
        event["content"]["title"] = json!("Minh");
        event["content"]["params"] = json!(r#"{"act":"update_pin_list"}"#);
        assert_eq!(body(&event), expected);
        event["content"]["params"] = json!({"act": "update_topic"});
        assert_eq!(body(&event), "Minh");
        event["content"]["params"] = json!({"text": "đã chỉnh sửa danh sách ghim"});
        assert_eq!(body(&event), expected);
    }

    #[test]
    fn webchat_pin_templates_need_an_action_envelope_and_valid_names() {
        let mut event = json!({
            "msgId": "88005", "uidFrom": "100", "dName": "Minh", "grid": "g888111",
            "msgType": "webchat", "ts": 1_750_000_000_000_i64,
            "content": {
                "description": "Minh", "action": "msginfo.actionlist", "title": "Minh",
                "params": json!({
                    "msg": {"vi":"%1$s đã chỉnh sửa danh sách ghim"},
                    "simpleInfos": [{"dpn":"Minh"}]
                }).to_string()
            }
        });
        let body = |v: &Value| parse_chat_message(v, None, "999", "", true).unwrap().text;
        let expected = "Minh đã chỉnh sửa danh sách ghim";
        assert_eq!(body(&event), expected);
        event["content"]["params"] = json!({
            "msg": {"vi":"%2$s đã cập nhật danh sách ghim"},
            "highLightsV2": [{"dpn":"Lan"}, {"dpn":"Bình"}]
        });
        assert_eq!(body(&event), "Bình đã cập nhật danh sách ghim");
        event["content"]["title"] = json!(expected);
        assert_eq!(body(&event), expected);
        event["content"]["title"] = json!("Minh");
        event["content"]["action"] = json!("other");
        assert_eq!(body(&event), "Minh");
        event["content"]["action"] = json!("msginfo.actionlist");
        for template in ["%0$s đã ghim tin nhắn", "%3$s đã ghim tin nhắn", "%1$s đã đổi tên nhóm"] {
            event["content"]["params"]["msg"]["vi"] = json!(template);
            assert_eq!(body(&event), "Minh");
        }
        event["content"] = json!("Minh");
        assert_eq!(body(&event), "Minh");
    }

    #[test]
    fn extract_poll_meta_parses_nested_params_actionlist_expiry_and_status() {
        let nested_msg = json!({
            "msgId": "88001",
            "uidFrom": "100",
            "grid": "g888111",
            "msgType": "group.action",
            "ts": 1_750_000_000_000_i64,
            "content": {
                "title": "An đã tạo bình chọn mới",
                "action": "msginfo.actionlist",
                "params": "{\"poll_id\":654321,\"question\":\"Tối nay đi đâu?\",\"allow_multi_choices\":true,\"allow_add_new_option\":true,\"options\":[{\"option_id\":11,\"content\":\"Café\",\"vote_count\":2,\"voters\":[\"u1\",\"u2\"],\"voted\":true},{\"option_id\":12,\"content\":\"Xem phim\",\"voters\":[\"u3\"]}]}"
            }
        });
        let parsed = parse_chat_message(&nested_msg, None, "999", "", true).unwrap();
        assert_eq!(parsed.msg_type, "chat.poll");
        assert!(parsed.attachment_url.is_none());
        assert_eq!(parsed.text, "Bình chọn: Tối nay đi đâu?");
        let dto: PollDto = serde_json::from_str(
            parsed
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-poll:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(dto.poll_id, 654321);
        assert_eq!(dto.question, "Tối nay đi đâu?");
        assert!(dto.allow_multi);
        assert!(dto.allow_add_option);
        assert!(!dto.closed);
        assert_eq!(dto.options.len(), 2);
        assert_eq!(dto.options[0].id, 11);
        assert_eq!(dto.options[0].votes, 2);
        assert!(dto.options[0].voted);
        assert_eq!(dto.options[1].votes, 1);

        let non_poll = json!({
            "msgId": "88002",
            "uidFrom": "100",
            "grid": "888111",
            "msgType": "group.action",
            "ts": 1_750_000_001_000_i64,
            "content": {
                "title": "Ghi chú nhóm",
                "action": "msginfo.actionlist",
                "params": "{\"topicId\":\"note-1\",\"title\":\"Ghi chú nội quy\"}"
            }
        });
        let parsed_note = parse_chat_message(&non_poll, None, "999", "", true).unwrap();
        assert_ne!(parsed_note.msg_type, "chat.poll");

        let closed_by_status = json!({
            "data": {
                "poll_id": 1001,
                "question": "Đã khóa",
                "status": 2,
                "closed": false,
                "options": [{ "option_id": 1, "content": "A", "votes": 1 }]
            }
        });
        let p_status = parse_poll_value(&closed_by_status, 0).unwrap();
        assert_eq!(p_status.poll_id, 1001);
        assert!(p_status.closed);

        let expired_past = json!({
            "poll_id": 1002,
            "question": "Đã hết hạn",
            "expired_time": 1_700_000_000_i64,
            "closed": false,
            "options": [{ "option_id": 1, "content": "A", "votes": 0 }]
        });
        let p_expired = parse_poll_value(&expired_past, 0).unwrap();
        assert!(p_expired.closed);

        let future_ms = chrono::Utc::now().timestamp_millis() + 3_600_000;
        let active_future = json!({
            "poll_id": 1003,
            "question": "Đang mở",
            "expired_time": future_ms,
            "status": 1,
            "closed": false,
            "options": [{ "option_id": 1, "content": "A", "votes": 0 }]
        });
        let p_active = parse_poll_value(&active_future, 0).unwrap();
        assert!(!p_active.closed);
    }

    #[test]
    fn parses_ws_group_poll_control_events_into_poll_updated() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "group",
                        "content": {
                            "act": "new_poll",
                            "data": "{\"groupId\":\"g888111\",\"topic\":{\"id\":50101,\"type\":1}}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "vote_poll",
                            "data": "{\"groupId\":\"group_888222\",\"poll_id\":50102}"
                        }
                    },
                    {
                        "content": {
                            "act_type": "group",
                            "act": "end_poll",
                            "data": "{\"grid\":\"888333\",\"params\":\"{\\\"pollId\\\":\\\"50103\\\"}\"}"
                        }
                    },
                    {
                        "act_type": "group",
                        "act": "update_poll",
                        "data": { "groupId": "888444" }
                    }
                ]
            }),
        };

        let actions = parse_ws_event(&ev, "999", "");
        assert_eq!(actions.len(), 4);
        assert!(matches!(
            &actions[0],
            WsParsedAction::PollUpdated { thread_id, poll_id }
                if thread_id == "888111" && *poll_id == Some(50101)
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::PollUpdated { thread_id, poll_id }
                if thread_id == "888222" && *poll_id == Some(50102)
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::PollUpdated { thread_id, poll_id }
                if thread_id == "888333" && *poll_id == Some(50103)
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::PollUpdated { thread_id, poll_id }
                if thread_id == "888444" && poll_id.is_none()
        ));
    }

    #[test]
    fn ws_poll_vote_update_end_and_add_option_emit_poll_updated_never_duplicate_message() {
        let ev = WsEvent {
            cmd: CMD_PUSH_MSG_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "groupMsgs": [
                        {
                            "msgId": "90001",
                            "uidFrom": "100",
                            "grid": "g888111",
                            "msgType": "group.poll",
                            "ts": 1_760_000_001_000_i64,
                            "content": {
                                "poll_id": 777111_i64,
                                "question": "Cuối tuần đi đâu?",
                                "options": [
                                    { "option_id": 1, "content": "Đà Lạt", "votes": 1 },
                                    { "option_id": 2, "content": "Vũng Tàu", "votes": 0 }
                                ]
                            }
                        },
                        {
                            "msgId": "90002",
                            "uidFrom": "200",
                            "grid": "g888111",
                            "msgType": "group.poll",
                            "action": "vote_poll",
                            "ts": 1_760_000_002_000_i64,
                            "content": {
                                "poll_id": 777111_i64,
                                "title": "Bình đã tham gia bình chọn"
                            }
                        },
                        {
                            "msgId": "90003",
                            "uidFrom": "300",
                            "grid": "g888111",
                            "msgType": "group.action",
                            "ts": 1_760_000_003_000_i64,
                            "content": {
                                "action": "msginfo.actionlist",
                                "title": "Chi đã bình chọn",
                                "params": "{\"topic\":{\"id\":777111,\"type\":1}}"
                            }
                        },
                        {
                            "msgId": "90004",
                            "uidFrom": "300",
                            "grid": "888111",
                            "msgType": "group.action",
                            "subType": "add_option",
                            "ts": 1_760_000_004_000_i64,
                            "content": {
                                "pollInfo": { "poll_id": 777111_i64 }
                            }
                        },
                        {
                            "msgId": "90005",
                            "uidFrom": "100",
                            "grid": "888111",
                            "msgType": "group.action",
                            "ts": 1_760_000_005_000_i64,
                            "content": {
                                "action": "end_poll",
                                "extra": "{\"pollId\":\"777111\"}"
                            }
                        },
                        {
                            "msgId": "90006",
                            "uidFrom": "200",
                            "grid": "888111",
                            "msgType": "group.action",
                            "ts": 1_760_000_006_000_i64,
                            "content": {
                                "action": "msginfo.actionlist",
                                "params": "{\"poll_id\":777111}"
                            }
                        },
                        {
                            "msgId": "90007",
                            "uidFrom": "200",
                            "grid": "888111",
                            "msgType": "chat.text",
                            "ts": 1_760_000_007_000_i64,
                            "content": "Mình đã bình chọn xong rồi nhé!"
                        }
                    ]
                }
            }),
        };

        let actions = parse_ws_event(&ev, "999", "");
        assert_eq!(actions.len(), 7);
        assert!(matches!(
            &actions[0],
            WsParsedAction::Message { msg: m, is_group: true } if m.msg_id == "90001" && m.msg_type == "chat.poll"
        ));
        for (idx, act) in actions.iter().enumerate().take(6).skip(1) {
            assert!(
                matches!(
                    act,
                    WsParsedAction::PollUpdated { thread_id, poll_id }
                        if thread_id == "888111" && *poll_id == Some(777111)
                ),
                "index {idx} should emit PollUpdated, got {act:?}"
            );
        }
        assert!(matches!(
            &actions[6],
            WsParsedAction::Message { msg: m, is_group: true }
                if m.msg_id == "90007"
                    && m.msg_type == "chat.text"
                    && m.text == "Mình đã bình chọn xong rồi nhé!"
        ));
    }

    #[test]
    fn poll_parser_unwraps_topic_pollinfo_extra_avoids_fake_poll_id_and_guards_vote_question() {
        let nested_topic = json!({
            "topic": {
                "id": 445566_i64,
                "pollInfo": {
                    "question": "Chốt giờ họp",
                    "extra": "{\"allow_multi_choices\":true,\"options\":[{\"option_id\":1,\"content\":\"9h\",\"votes\":2}]}"
                }
            }
        });
        let p = parse_poll_value(&nested_topic, 0).unwrap();
        assert_eq!(p.poll_id, 445566);
        assert_eq!(p.question, "Chốt giờ họp");
        assert!(p.allow_multi);
        assert_eq!(p.options.len(), 1);
        assert_eq!(p.options[0].votes, 2);

        let no_id_vote_notice = json!({
            "msgId": "9988776655",
            "uidFrom": "200",
            "grid": "888111",
            "msgType": "group.poll",
            "ts": 1_760_000_010_000_i64,
            "content": {
                "title": "An đã tham gia bình chọn"
            }
        });
        assert!(extract_poll_meta(no_id_vote_notice.get("content"), "group.poll", None).is_none());
        let parsed = parse_chat_message(&no_id_vote_notice, None, "999", "", true).unwrap();
        assert_ne!(parsed.msg_type, "chat.poll");
        assert!(
            !parsed
                .attachment_name
                .as_deref()
                .is_some_and(|s| s.starts_with("teza-poll:"))
        );

        let vote_title_with_id = json!({
            "poll_id": 888999_i64,
            "title": "Bình chọn đã kết thúc",
            "options": [{ "option_id": 1, "content": "OK", "votes": 5 }]
        });
        let partial = parse_poll_value(&vote_title_with_id, 0).unwrap();
        assert_eq!(partial.poll_id, 888999);
        assert_eq!(partial.question, "Bình chọn");

        let missing_poll_id_creation = json!({
            "msgId": "1234567890123",
            "uidFrom": "100",
            "grid": "888111",
            "msgType": "group.poll",
            "ts": 1_760_000_020_000_i64,
            "content": {
                "question": "Ăn trưa ở đâu?",
                "options": ["Phở", "Cơm"]
            }
        });
        let created = parse_chat_message(&missing_poll_id_creation, None, "999", "", true).unwrap();
        assert_eq!(created.msg_type, "chat.poll");
        let dto: PollDto = serde_json::from_str(
            created
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-poll:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(dto.poll_id, 0);
        assert_eq!(dto.question, "Ăn trưa ở đâu?");
    }

    #[test]
    fn ws_e2ee_551_552_unknown_qcmd_fallback_stranger_buckets_and_uid_suffix_normalization() {
        let incoming_suffix = json!({ "uidFrom": "777888999_0", "idTo": "456_0" });
        assert_eq!(
            extract_thread_id(&incoming_suffix, false, "456", "send2me_77"),
            Some(("777888999".to_string(), false))
        );
        let outgoing_suffix = json!({ "uidFrom": "456_0", "idTo": "777888999_0" });
        assert_eq!(
            extract_thread_id(&outgoing_suffix, false, "456", "send2me_77"),
            Some(("777888999".to_string(), false))
        );
        let cloud_entry = json!({ "uidFrom": "send2me_77", "idTo": "456_0" });
        assert_eq!(
            extract_thread_id(&cloud_entry, false, "456", "send2me_77"),
            Some(("send2me_77".to_string(), false))
        );

        let ev_551 = WsEvent {
            cmd: CMD_PUSH_MSG_E2EE_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [{
                        "msgId": "e2ee-1",
                        "uidFrom": "666555444_0",
                        "idTo": "456_0",
                        "dName": "Người lạ E2EE",
                        "msgType": "chat.text",
                        "content": "Chào bạn (E2EE)",
                        "ts": 1_760_000_100_000_i64
                    }]
                }
            }),
        };
        let a_551 = parse_ws_event(&ev_551, "456", "send2me_77");
        assert_eq!(a_551.len(), 1);
        assert!(matches!(
            &a_551[0],
            WsParsedAction::Message { msg: m, is_group: false }
                if m.thread_id == "666555444" && m.text == "Chào bạn (E2EE)"
        ));

        let ev_552 = WsEvent {
            cmd: CMD_PUSH_MSG_E2EE_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "groupMsgs": [{
                        "msgId": "e2ee-g1",
                        "uidFrom": "222_0",
                        "idTo": "g999888",
                        "msgType": "chat.text",
                        "content": "Tin nhóm E2EE",
                        "ts": 1_760_000_101_000_i64
                    }]
                }
            }),
        };
        let a_552 = parse_ws_event(&ev_552, "456", "");
        assert_eq!(a_552.len(), 1);
        assert!(matches!(
            &a_552[0],
            WsParsedAction::Message { msg: m, is_group: true }
                if m.thread_id == "999888" && m.text == "Tin nhóm E2EE"
        ));

        let ev_unknown = WsEvent {
            cmd: 599,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "data": {
                        "strangerMsgs": [{
                            "msgId": "str-1",
                            "uidFrom": "333222111_0",
                            "idTo": "456_0",
                            "dName": "Khách lạ 1",
                            "msgType": "chat.text",
                            "content": "Mình hỏi mua hàng",
                            "ts": 1_760_000_200_000_i64
                        }],
                        "otherMsgs": "[{\"msgId\":\"str-2\",\"uidFrom\":\"444333222_0\",\"idTo\":\"456\",\"dName\":\"Khách lạ 2\",\"msgType\":\"chat.text\",\"content\":\"Alo shop ơi\",\"ts\":1760000201000}]"
                    }
                }
            }),
        };
        assert!(ev_unknown.has_chat_message_payload());
        let a_unknown = parse_ws_event(&ev_unknown, "456", "");
        assert_eq!(a_unknown.len(), 2);
        assert!(matches!(
            &a_unknown[0],
            WsParsedAction::Message { msg: m, is_group: false }
                if m.thread_id == "333222111" && m.text == "Mình hỏi mua hàng"
        ));
        assert!(matches!(
            &a_unknown[1],
            WsParsedAction::Message { msg: m, is_group: false }
                if m.thread_id == "444333222" && m.text == "Alo shop ơi"
        ));
    }

    #[test]
    fn parse_ws_event_extracts_file_done_control_for_object_and_stringified_payloads() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "file_done",
                                "fileId": "312285930828",
                                "data": {
                                    "url": "https://f64-zpg-r.zdn.vn/abc/slides.ppt?sig=1"
                                }
                            }
                        },
                        {
                            "content": "{\"act_type\":\"file_done\",\"fileId\":9988776655,\"data\":\"{\\\"url\\\":\\\"https:\\\\/\\\\/f65-zpg-r.zdn.vn\\\\/xyz\\\\/report.pptx\\\"}\"}"
                        },
                        {
                            "content": {
                                "act_type": "file_done",
                                "fileId": "-1",
                                "data": { "url": "https://f64-zpg-r.zdn.vn/ignored" }
                            }
                        }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 2);
        assert!(matches!(
            &actions[0],
            WsParsedAction::FileUploadDone { file_id, file_url }
                if file_id == "312285930828"
                    && file_url == "https://f64-zpg-r.zdn.vn/abc/slides.ppt?sig=1"
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::FileUploadDone { file_id, file_url }
                if file_id == "9988776655"
                    && file_url == "https://f65-zpg-r.zdn.vn/xyz/report.pptx"
        ));
    }

    #[test]
    fn zalo_link_payloads_never_misparse_as_photo_or_contact_card() {
        let webchat_link = json!({
            "msgId": "openrouter-1",
            "uidFrom": "100",
            "idTo": "721840249817241679",
            "msgType": "webchat",
            "ts": 1_796_090_000_000_i64,
            "content": {
                "title": "OpenRouter",
                "description": "Workspace Activity",
                "href": "https://openrouter.ai/workspaces/default/activity",
                "thumb": "https://photo-stal-19.zdn.vn/no/abc123/2HGb6FOpenRouter.jpg"
            }
        });
        let p1 = parse_chat_message(&webchat_link, None, "100", "", false).unwrap();
        assert_eq!(p1.msg_type, "chat.link");
        assert!(p1.text.contains("https://openrouter.ai/workspaces/default/activity"));
        assert_eq!(
            p1.attachment_url.as_deref(),
            Some("https://photo-stal-19.zdn.vn/no/abc123/2HGb6FOpenRouter.jpg")
        );
        assert_eq!(p1.attachment_name.as_deref(), Some("OpenRouter"));

        let type2_link = json!({
            "msgId": "openrouter-2",
            "uidFrom": "100",
            "idTo": "721840249817241679",
            "type": 2,
            "ts": 1_796_090_001_000_i64,
            "content": {
                "title": "https://openrouter.ai/workspaces/default/activity",
                "href": "https://openrouter.ai/workspaces/default/activity",
                "thumb": "https://photo-stal-30.zdn.vn/no/def456/2HGb6FOpenRouter2.jpg"
            }
        });
        let p2 = parse_chat_message(&type2_link, None, "100", "", false).unwrap();
        assert_eq!(p2.msg_type, "chat.link");
        assert!(p2.text.contains("https://openrouter.ai/workspaces/default/activity"));
        assert_ne!(p2.attachment_name.as_deref(), Some("image.jpg"));

        let rec_title_url = json!({
            "msgId": "caffeine-1",
            "uidFrom": "100",
            "idTo": "721840249817241679",
            "msgType": "chat.recommended",
            "ts": 1_796_090_002_000_i64,
            "content": {
                "action": "recommened.link",
                "title": "https://caffeine.ai/",
                "description": "Chat to create apps",
                "thumb": "https://photo-stal-30.zdn.vn/no/1f83f34b/2HGb6FObx.jpg",
                "params": "{\"id\":\"987654321\",\"media\":\"{\\\"href\\\":\\\"https://caffeine.ai/\\\"}\"}"
            }
        });
        let p3 = parse_chat_message(&rec_title_url, None, "100", "", false).unwrap();
        assert_eq!(p3.msg_type, "chat.recommended");
        assert!(p3.text.contains("https://caffeine.ai/"));
        assert_eq!(
            p3.attachment_url.as_deref(),
            Some("https://photo-stal-30.zdn.vn/no/1f83f34b/2HGb6FObx.jpg")
        );

        let real_photo_with_url_caption = json!({
            "msgId": "real-photo-1",
            "uidFrom": "100",
            "idTo": "721840249817241679",
            "msgType": "chat.photo",
            "ts": 1_796_090_003_000_i64,
            "content": {
                "title": "Ảnh chụp từ https://openrouter.ai/workspaces/default/activity",
                "href": "https://photo-stal-17.zdn.vn/no/jpg/5c88eb5a/2aOboREX.jpg",
                "thumb": "https://photo-stal-17.zdn.vn/no/jpg/5c88eb5a/2aOboREX_thumb.jpg"
            }
        });
        let p4 = parse_chat_message(&real_photo_with_url_caption, None, "100", "", false).unwrap();
        assert_eq!(p4.msg_type, "chat.photo");
        assert_eq!(
            p4.attachment_url.as_deref(),
            Some("https://photo-stal-17.zdn.vn/no/jpg/5c88eb5a/2aOboREX.jpg")
        );
    }

    #[test]
    fn birthday_ecard_with_zalo_cdn_media_never_appends_raw_asset_url() {
        let bday_ecard = json!({
            "msgId": "8548057061278",
            "uidFrom": "5589877661239724248",
            "idTo": "1943001684283423421",
            "msgType": "chat.ecard",
            "ts": 1_796_093_267_590_i64,
            "content": {
                "title": "01/12 Sinh nhật của Trường Nguyễn",
                "description": "Hãy gửi lời chúc tốt đẹp!",
                "thumb": "https://s120.avatar.talk.zdn.vn/c/0/7/7/5/120/f8b7860df153a2acdf959ed14f867068.jpg",
                "href": "",
                "params": "{\"media\":\"https://res-zalo.zadn.vn/upload/media/2020/2/7/2x_ecardsn_1581058405234_716426.png\"}"
            }
        });
        let parsed = parse_chat_message(&bday_ecard, None, "1943001684283423421", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.ecard");
        assert_eq!(parsed.text, "Hãy gửi lời chúc tốt đẹp!");
        assert!(!parsed.text.contains("res-zalo.zadn.vn"));
        assert!(!parsed.text.contains("2x_ecardsn"));
        assert_eq!(
            parsed.attachment_name.as_deref(),
            Some("01/12 Sinh nhật của Trường Nguyễn")
        );
        assert_eq!(
            parsed.attachment_url.as_deref(),
            Some("https://s120.avatar.talk.zdn.vn/c/0/7/7/5/120/f8b7860df153a2acdf959ed14f867068.jpg")
        );
    }

    #[test]
    fn contact_card_parses_zalo_pc_description_json_and_plain_phone_safely() {
        let zalo_pc_card = json!({
            "msgId": "zp-card-1",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_796_100_000_000_i64,
            "content": {
                "action": "recommened.user",
                "title": "Nguyễn Minh Quân",
                "thumb": "https://s160-ava-talk.zadn.vn/1/2/ava.jpg",
                "href": "https://zaloapp.com",
                "params": "842918273645123456",
                "description": "{\"phone\":\"0912345678\",\"qrCodeUrl\":\"https:\\/\\/qr-talk.zdn.vn\\/1\\/2\\/qr.jpg\",\"oaShortLink\":\"zalo.me/quan\",\"gUid\":\"998877665544332211\"}"
            }
        });
        let p1 = parse_chat_message(&zalo_pc_card, None, "200", "", false).unwrap();
        assert_eq!(p1.msg_type, "chat.card");
        assert_eq!(p1.text, "Danh thiếp: Nguyễn Minh Quân (0912345678)");
        let meta1: Value = serde_json::from_str(
            p1.attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta1["phone"], "0912345678");
        assert_eq!(meta1["qrCodeUrl"], "https://qr-talk.zdn.vn/1/2/qr.jpg");
        assert_eq!(meta1["oaShortLink"], "zalo.me/quan");
        assert_eq!(meta1["userId"], "842918273645123456");
        assert_eq!(meta1["displayName"], "Nguyễn Minh Quân");

        let guid_fallback_card = json!({
            "msgId": "zp-card-1b",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_796_100_000_500_i64,
            "content": {
                "action": "recommened.user",
                "title": "Trần Bình",
                "params": "",
                "description": "{\"phone\":\"0911223344\",\"gUid\":\"998877665544332211\"}"
            }
        });
        let p1b = parse_chat_message(&guid_fallback_card, None, "200", "", false).unwrap();
        let meta1b: Value = serde_json::from_str(
            p1b.attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta1b["userId"], "998877665544332211");
        assert_eq!(meta1b["phone"], "0911223344");

        let plain_desc_phone = json!({
            "msgId": "zp-card-2",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_796_100_001_000_i64,
            "content": {
                "action": "recommened.user",
                "title": "Lê Anh",
                "description": "0987 654 321",
                "params": ""
            }
        });
        let p2 = parse_chat_message(&plain_desc_phone, None, "200", "", false).unwrap();
        assert_eq!(p2.msg_type, "chat.card");
        assert_eq!(p2.text, "Danh thiếp: Lê Anh (0987 654 321)");
        let meta2: Value = serde_json::from_str(
            p2.attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta2["phone"], "0987 654 321");
        assert_eq!(meta2["userId"], "");

        let title_phone = json!({
            "msgId": "zp-card-3",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_796_100_002_000_i64,
            "content": {
                "action": "recommened.user",
                "title": "+84912345678",
                "description": "",
                "params": "4291827364512345678"
            }
        });
        let p3 = parse_chat_message(&title_phone, None, "200", "", false).unwrap();
        assert_eq!(p3.msg_type, "chat.card");
        assert_eq!(p3.text, "Danh thiếp: +84912345678");
        let meta3: Value = serde_json::from_str(
            p3.attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-card:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta3["phone"], "+84912345678");
        assert_eq!(meta3["displayName"], "");
        assert_eq!(meta3["userId"], "4291827364512345678");

        assert!(looks_like_phone_number("0912345678"));
        assert!(looks_like_phone_number("+84 912-345.678"));
        assert!(looks_like_phone_number("84912345678"));
        assert!(looks_like_phone_number("(028) 3822-1234"));
        assert!(!looks_like_phone_number("4291827364512345678"));
        assert!(!looks_like_phone_number("842918273645123456"));
        assert!(!looks_like_phone_number("7788990011"));

        for excluded_action in ["recommened.calling", "recommened.receivecall", "recommened.stickerset"] {
            let msg = json!({
                "msgId": format!("non-card-{excluded_action}"),
                "uidFrom": "100",
                "idTo": "200",
                "msgType": "chat.recommended",
                "ts": 1_796_100_003_000_i64,
                "content": {
                    "action": excluded_action,
                    "title": "Bộ nhãn dán mới",
                    "params": "123456789"
                }
            });
            let parsed = parse_chat_message(&msg, None, "200", "", false).unwrap();
            assert_ne!(parsed.msg_type, "chat.card", "action {excluded_action} must not parse as chat.card");
        }

        let bare_rec = json!({
            "msgId": "non-card-bare",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "chat.recommended",
            "ts": 1_796_100_004_000_i64,
            "content": {
                "title": "Thông báo hệ thống",
                "description": "Nội dung bất kỳ"
            }
        });
        let p_bare = parse_chat_message(&bare_rec, None, "200", "", false).unwrap();
        assert_ne!(p_bare.msg_type, "chat.card");
    }

    #[test]
    fn parses_async_photo_video_and_voice_done_ws_controls() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "photo_success",
                                "act": "photo",
                                "fileId": "900111",
                                "data": "{\"hd\":\"https:\\/\\/f1.zdn.vn\\/hd.jpg\",\"hdSize\":204800,\"fileSize\":102400,\"thumbSize\":8192}"
                            }
                        },
                        {
                            "content": {
                                "act_type": "photo_success",
                                "act": "other_act",
                                "fileId": "900112",
                                "data": { "org": "https://f1.zdn.vn/ignored.jpg" }
                            }
                        },
                        {
                            "content": {
                                "act_type": "video_done",
                                "fileId": "900222",
                                "data": { "url": "https:\\/\\/f2.zdn.vn\\/clip.mp4" }
                            }
                        },
                        {
                            "content": {
                                "act_type": "voice_aac_success",
                                "fileId": "900333",
                                "data": {
                                    "5": "https:\\/\\/f3.zdn.vn\\/voice.amr",
                                    "6": "https:\\/\\/f3.zdn.vn\\/voice.aac"
                                }
                            }
                        }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 3);
        assert!(matches!(
            &actions[0],
            WsParsedAction::PhotoUploadDone(p)
                if p.photo_id == "900111"
                    && p.hd_url == "https://f1.zdn.vn/hd.jpg"
                    && p.org_url == "https://f1.zdn.vn/hd.jpg"
                    && p.thumb_url == "https://f1.zdn.vn/hd.jpg"
                    && p.hd_size == 204800
                    && p.file_size == 102400
                    && p.thumb_size == 8192
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::FileUploadDone { file_id, file_url }
                if file_id == "900222" && file_url == "https://f2.zdn.vn/clip.mp4"
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::VoiceUploadDone(v)
                if v.file_id == "900333"
                    && v.amr_url == "https://f3.zdn.vn/voice.amr"
                    && v.aac_url == "https://f3.zdn.vn/voice.aac"
        ));
    }

    #[test]
    fn numeric_msg_types_and_undo_target_ids_match_zalo_pc_spec() {
        let voice_31 = json!({
            "msgId": "v31",
            "uidFrom": "100",
            "idTo": "200",
            "msgType": "31",
            "ts": 1_796_200_000_000_i64,
            "content": ""
        });
        let pv = parse_chat_message(&voice_31, None, "200", "", false).unwrap();
        assert!(!pv.is_recalled);
        assert_eq!(pv.text, "[Tin nhắn thoại]");

        for (mt, expected_text, expected_recalled) in [
            ("32", "[Hình ảnh]", false),
            ("36", "[Nhãn dán]", false),
            ("37", "[Hình vẽ]", false),
            ("5", "[Hình vẽ]", false),
            ("38", "[Danh thiếp]", false),
            ("6", "[Danh thiếp]", false),
            ("40", "[Liên kết]", false),
            ("43", "[Vị trí]", false),
            ("17", "[Vị trí]", false),
            ("44", "[Video]", false),
            ("18", "[Video]", false),
            ("46", "[Tập tin]", false),
            ("49", "[Ảnh GIF]", false),
            ("7", "[Ảnh GIF]", false),
            ("45", "[Tin nhắn đã thu hồi]", true),
            ("20", "[Tin nhắn đã thu hồi]", true),
            ("-27", "[Tin nhắn đã bị xóa]", true),
            ("chat.delete.everyone", "[Tin nhắn đã bị xóa]", true),
        ] {
            let item = json!({
                "msgId": format!("m-{mt}"),
                "uidFrom": "100",
                "idTo": "200",
                "msgType": mt,
                "ts": 1_796_200_001_000_i64,
                "content": ""
            });
            let parsed = parse_chat_message(&item, None, "200", "", false).unwrap();
            assert_eq!(parsed.text, expected_text, "msgType={mt}");
            assert_eq!(parsed.is_recalled, expected_recalled, "msgType={mt}");
        }

        let ws_undo = WsEvent {
            cmd: CMD_PUSH_MSG_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [
                        {
                            "msgId": "999999999",
                            "cliMsgId": "1700009999",
                            "uidFrom": "100",
                            "idTo": "200",
                            "msgType": "chat.undo",
                            "ts": 1_796_200_010_000_i64,
                            "content": "{\"globalMsgId\":\"8544000123\",\"cliMsgId\":\"1700000123\"}"
                        },
                        {
                            "msgId": "999999998",
                            "cliMsgId": "1700009998",
                            "uidFrom": "100",
                            "idTo": "200",
                            "msgType": "chat.undo",
                            "ts": 1_796_200_011_000_i64,
                            "content": { "globalMsgId": "0", "cliMsgId": "1700000456" }
                        }
                    ]
                }
            }),
        };
        let undo_actions = parse_ws_event(&ws_undo, "200", "");
        assert_eq!(undo_actions.len(), 2);
        assert!(matches!(
            &undo_actions[0],
            WsParsedAction::Recalled { thread_id, msg_id, cli_msg_id }
                if thread_id == "100"
                    && msg_id == "8544000123"
                    && cli_msg_id.as_deref() == Some("1700000123")
        ));
        assert!(matches!(
            &undo_actions[1],
            WsParsedAction::Recalled { thread_id, msg_id, cli_msg_id }
                if thread_id == "100"
                    && msg_id == "1700000456"
                    && cli_msg_id.as_deref() == Some("1700000456")
        ));
    }

    #[test]
    fn parses_mark_unread_remove_chat_delete_delivereds_seen_page_msgs_613_and_thread_sync() {
        let ev_mark = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "content": {
                            "act_type": "mark_unread",
                            "act": "remove",
                            "data": { "convsUser": ["111"] }
                        }
                    },
                    {
                        "content": {
                            "act_type": "mark_unread",
                            "act": "add",
                            "data": { "convsGroup": ["222"] }
                        }
                    }
                ]
            }),
        };
        let mark_actions = parse_ws_event(&ev_mark, "456", "");
        assert_eq!(mark_actions.len(), 2);
        assert!(matches!(
            &mark_actions[0],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "111" && !*is_unread
        ));
        assert!(matches!(
            &mark_actions[1],
            WsParsedAction::Read { thread_id, is_unread, .. } if thread_id == "222" && *is_unread
        ));

        let ev_del = WsEvent {
            cmd: CMD_PUSH_MSG_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [
                        {
                            "msgId": "del-env-1",
                            "uidFrom": "456",
                            "idTo": "111",
                            "msgType": "chat.delete",
                            "ts": 1_796_300_000_000_i64,
                            "content": [
                                {
                                    "uidFrom": "456",
                                    "uidTo": "111",
                                    "globalDelMsgId": "gm-del-1",
                                    "clientDelMsgId": "cm-del-1",
                                    "type": 1,
                                    "actionType": 0
                                },
                                {
                                    "uidFrom": "111",
                                    "uidTo": "g777",
                                    "globalDelMsgId": "gm-del-grp",
                                    "clientDelMsgId": "cm-del-grp",
                                    "type": 3,
                                    "actionType": 1
                                },
                                {
                                    "uidFrom": "456",
                                    "uidTo": "222",
                                    "type": 2,
                                    "actionType": 0,
                                    "msgDelTime": 1_796_250_000
                                }
                            ]
                        }
                    ]
                }
            }),
        };
        let del_actions = parse_ws_event(&ev_del, "456", "");
        assert_eq!(del_actions.len(), 3);
        assert!(matches!(
            &del_actions[0],
            WsParsedAction::Deleted { thread_id, msg_id, cli_msg_id, for_everyone, delete_before_ts }
                if thread_id == "111"
                    && msg_id.as_deref() == Some("gm-del-1")
                    && cli_msg_id.as_deref() == Some("cm-del-1")
                    && !*for_everyone
                    && delete_before_ts.is_none()
        ));
        assert!(matches!(
            &del_actions[1],
            WsParsedAction::Deleted { thread_id, msg_id, cli_msg_id, for_everyone, delete_before_ts }
                if thread_id == "777"
                    && msg_id.as_deref() == Some("gm-del-grp")
                    && cli_msg_id.as_deref() == Some("cm-del-grp")
                    && *for_everyone
                    && delete_before_ts.is_none()
        ));
        assert!(matches!(
            &del_actions[2],
            WsParsedAction::Deleted { thread_id, msg_id, cli_msg_id, for_everyone, delete_before_ts }
                if thread_id == "222"
                    && msg_id.is_none()
                    && cli_msg_id.is_none()
                    && !*for_everyone
                    && *delete_before_ts == Some(1_796_250_000_000)
        ));

        let ev_receipt = WsEvent {
            cmd: CMD_DELIVERED_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "delivereds": [
                        {
                            "msgId": "m-seen-1",
                            "seen": 1,
                            "deliveredUids": ["333"],
                            "ts": 1_796_300_050_000_i64
                        },
                        {
                            "msgId": "m-deliv-2",
                            "seen": 0,
                            "deliveredUids": ["444"],
                            "ts": 1_796_300_051_000_i64
                        }
                    ]
                }
            }),
        };
        let receipt_actions = parse_ws_event(&ev_receipt, "456", "");
        assert_eq!(receipt_actions.len(), 2);
        assert!(matches!(
            &receipt_actions[0],
            WsParsedAction::PeerSeen { thread_id, is_delivered_only, .. }
                if thread_id == "333" && !*is_delivered_only
        ));
        assert!(matches!(
            &receipt_actions[1],
            WsParsedAction::PeerSeen { thread_id, is_delivered_only, .. }
                if thread_id == "444" && *is_delivered_only
        ));

        let ev_page = WsEvent {
            cmd: CMD_PULL_MSG_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "pageMsgs": [
                        {
                            "msgId": "oa-msg-1",
                            "uidFrom": "888000111",
                            "idTo": "456",
                            "content": "Xin chào từ OA",
                            "ts": 1_796_300_060_000_i64
                        }
                    ]
                }
            }),
        };
        let page_actions = parse_ws_event(&ev_page, "456", "");
        assert_eq!(page_actions.len(), 1);
        assert!(matches!(&page_actions[0], WsParsedAction::Message { msg: m, is_group: false } if m.msg_id == "oa-msg-1"));

        assert!(is_reaction_ws_cmd(CMD_CTRL_PUSH_CLEAR_REACT));
        let ev_613 = WsEvent {
            cmd: CMD_CTRL_PUSH_CLEAR_REACT,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "reacts": [
                        {
                            "uidFrom": "999",
                            "idTo": "456",
                            "content": {
                                "params": "{\"rIcon\":\"/-heart\",\"rType\":5,\"rMsg\":[{\"gMsgID\":\"gm-legacy-1\",\"cMsgID\":170001}]}"
                            }
                        }
                    ]
                }
            }),
        };
        let r613_actions = parse_ws_event(&ev_613, "456", "");
        assert_eq!(r613_actions.len(), 1);
        assert!(matches!(
            &r613_actions[0],
            WsParsedAction::Reaction { thread_id, msg_id, emoji, removed, .. }
                if thread_id == "999"
                    && msg_id == "gm-legacy-1"
                    && emoji.as_deref() == Some("❤️")
                    && !*removed
        ));

        let ev_sync = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "content": {
                            "act_type": "pinned_convers",
                            "act": "update",
                            "data": { "action": 1, "pinIds": ["u1001", "g2002", "group_3003"], "ts": 1_796_300_100_000_i64 }
                        }
                    },
                    {
                        "content": {
                            "act_type": "mute",
                            "act": "set",
                            "data": { "toId": "1001", "muteType": 1, "duration": -1 }
                        }
                    },
                    {
                        "content": {
                            "act_type": "mute",
                            "act": "unset",
                            "data": { "toId": "g2002", "muteType": 2 }
                        }
                    },
                    {
                        "content": {
                            "act_type": "archived_chat",
                            "act": "update",
                            "data": { "version": 3, "items": [{ "id": "u1001", "type": 0 }, { "id": "g2002", "type": 1 }] }
                        }
                    },
                    {
                        "content": {
                            "act_type": "hidden_chat",
                            "act": "add_remove",
                            "data": { "add_items": ["u1001"], "del_items": ["g2002"] }
                        }
                    },
                    {
                        "content": {
                            "act_type": "alias",
                            "act": "update",
                            "data": { "userId": "1001", "alias": "Bạn thân" }
                        }
                    },
                    {
                        "content": {
                            "act_type": "group",
                            "act": "update_setting",
                            "data": { "groupId": "2002", "setting": { "lockSendMsg": 1 } }
                        }
                    },
                    {
                        "content": {
                            "act_type": "group",
                            "act": "new_pin_topic",
                            "data": { "groupId": "2002", "topic": { "id": "tp-1" } }
                        }
                    }
                ]
            }),
        };
        let sync_actions = parse_ws_event(&ev_sync, "456", "");
        assert_eq!(sync_actions.len(), 8);
        assert!(matches!(
            &sync_actions[0],
            WsParsedAction::ThreadSync { kind, thread_ids, payload }
                if kind == "pinned_convers"
                    && thread_ids == &vec!["1001".to_string(), "2002".to_string(), "3003".to_string()]
                    && payload["action"] == 1
        ));
        assert!(matches!(
            &sync_actions[1],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "mute_set" && thread_ids == &vec!["1001".to_string()]
        ));
        assert!(matches!(
            &sync_actions[2],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "mute_unset" && thread_ids == &vec!["2002".to_string()]
        ));
        assert!(matches!(
            &sync_actions[3],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "archived_chat"
                    && thread_ids == &vec!["1001".to_string(), "2002".to_string()]
        ));
        assert!(matches!(
            &sync_actions[4],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "hidden_chat"
                    && thread_ids == &vec!["1001".to_string(), "2002".to_string()]
        ));
        assert!(matches!(
            &sync_actions[5],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "alias" && thread_ids == &vec!["1001".to_string()]
        ));
        assert!(matches!(
            &sync_actions[6],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "group_update_setting" && thread_ids == &vec!["2002".to_string()]
        ));
        assert!(matches!(
            &sync_actions[7],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "group_new_pin_topic" && thread_ids == &vec!["2002".to_string()]
        ));
    }

    #[test]
    fn phase_a_b_typing_label_convers_e2ee_ciphertext_and_poll_voters() {
        let ev_ctrl = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "typing",
                        "data": { "uid": "999", "ts": 1770000005000i64 }
                    },
                    {
                        "act_type": "label_convers",
                        "data": { "version": 12 }
                    }
                ]
            }),
        };
        let actions = parse_ws_event(&ev_ctrl, "456", "");
        assert!(actions.iter().any(|a| matches!(
            a,
            WsParsedAction::Typing(ev) if ev.thread_id == "999" && ev.sender_id == "999"
        )));
        assert!(actions.iter().any(|a| matches!(
            a,
            WsParsedAction::ThreadSync { kind, .. } if kind == "label_convers"
        )));

        let ev_e2ee_cipher = WsEvent {
            cmd: CMD_PUSH_MSG_E2EE_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "msgs": [{
                    "msgId": "e2ee-1",
                    "uidFrom": "999",
                    "idTo": "456",
                    "msgType": "chat.text",
                    "content": "MwohBQgSEmF5d2VyaGFzaG1hY2Jhc2U2NGNpcGhlcnRleHRwYXlsb2FkMTIzNDU2Nzg5MA==",
                    "ts": "1770000010000"
                }]
            }),
        };
        let cipher_actions = parse_ws_event(&ev_e2ee_cipher, "456", "");
        assert!(matches!(
            cipher_actions.first(),
            Some(WsParsedAction::Message { msg: m, is_group: false }) if m.msg_type == "chat.e2ee"
        ));

        let ev_rich = WsEvent {
            cmd: CMD_PUSH_MSG_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "groupMsgs": [{
                    "msgId": "rich-1",
                    "uidFrom": "999",
                    "idTo": "777",
                    "msgType": "chat.text",
                    "content": "Khẩn cấp @Me kiểm tra",
                    "mentionInfo": "[{\"pos\":9,\"len\":3,\"uid\":\"456\",\"type\":0}]",
                    "metaData": { "urgency": 2 },
                    "propertyExt": { "groupLayoutId": "1770000888999" },
                    "ts": "1770000020000"
                }]
            }),
        };
        let rich_actions = parse_ws_event(&ev_rich, "456", "");
        match rich_actions.first() {
            Some(WsParsedAction::Message { msg: m, is_group }) => {
                assert!(*is_group);
                assert_eq!(m.urgency, 2);
                assert_eq!(m.mentions.len(), 1);
                assert_eq!(m.mentions[0].uid, "456");
                assert_eq!(m.group_layout_id.as_deref(), Some("1770000888999"));
            }
            other => panic!("expected message, got {other:?}"),
        }
    }

    #[test]
    fn parses_real_braceless_typing_and_fsending_control_events_p0_2() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "actions": [
                    {
                        "act_type": "typing",
                        "data": "\"uid\":\"123456\",\"ts\":\"1770000\",\"isPC\":0"
                    },
                    {
                        "act_type": "typing",
                        "data": "\"uid\":\"789\",\"gid\":\"g9001\",\"ts\":\"1770001\",\"isPC\":1"
                    },
                    {
                        "act_type": "fsending",
                        "data": "\"uid\":\"321\",\"ts\":\"1770002\",\"isPC\":1"
                    },
                    {
                        "act_type": "typing",
                        "data": "\"uid\":\"456\",\"ts\":\"1770003\",\"isPC\":1"
                    }
                ]
            }),
        };
        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 3);
        match &actions[0] {
            WsParsedAction::Typing(t) => {
                assert_eq!(t.thread_id, "123456");
                assert_eq!(t.sender_id, "123456");
                assert!(!t.is_pc);
                assert_eq!(t.action, "typing");
            }
            other => panic!("expected typing event, got {other:?}"),
        }
        match &actions[1] {
            WsParsedAction::Typing(t) => {
                assert_eq!(t.thread_id, "9001");
                assert_eq!(t.sender_id, "789");
                assert!(t.is_pc);
                assert_eq!(t.action, "typing");
            }
            other => panic!("expected group typing event, got {other:?}"),
        }
        match &actions[2] {
            WsParsedAction::Typing(t) => {
                assert_eq!(t.thread_id, "321");
                assert_eq!(t.sender_id, "321");
                assert!(t.is_pc);
                assert_eq!(t.action, "fsending");
            }
            other => panic!("expected fsending event, got {other:?}"),
        }
    }

    #[test]
    fn parses_rtf_content_and_top_level_text_properties_styles() {
        let rtf_item = json!({
            "msgId": "rtf-1",
            "uidFrom": "222",
            "idTo": "111",
            "msgType": "webchat",
            "ts": "1796000000100",
            "content": {
                "action": "rtf",
                "title": "Xin chào 😀 Teza",
                "params": "{\"styles\":[{\"start\":0,\"len\":8,\"st\":\"b,c_DB342E,<script>\"},{\"start\":12,\"len\":20,\"st\":\"i,f_18,f_99\"}],\"ver\":1}"
            }
        });
        let parsed_rtf = parse_chat_message(&rtf_item, None, "111", "", false).unwrap();
        assert_eq!(parsed_rtf.msg_type, "chat.text");
        assert_eq!(parsed_rtf.text, "Xin chào 😀 Teza");
        assert_eq!(parsed_rtf.attachment_url, None);
        assert_eq!(parsed_rtf.attachment_name, None);
        assert_eq!(
            parsed_rtf.text_styles,
            Some(vec![
                TextStyleSpanDto {
                    start: 0,
                    len: 8,
                    st: "b,c_db342e".into(),
                },
                TextStyleSpanDto {
                    start: 12,
                    len: 4,
                    st: "i,f_18".into(),
                },
            ])
        );

        let rtf_url_item = json!({
            "msgId": "rtf-2",
            "uidFrom": "222",
            "idTo": "111",
            "msgType": "chat.text",
            "ts": "1796000000200",
            "content": "{\"action\":\"rtf\",\"title\":\"https://example.com\",\"params\":{\"styles\":[{\"start\":0,\"len\":19,\"st\":\"u,lst_1,ind_10\"}],\"ver\":0}}"
        });
        let parsed_rtf_url = parse_chat_message(&rtf_url_item, None, "111", "", false).unwrap();
        assert_eq!(parsed_rtf_url.msg_type, "chat.text");
        assert_eq!(parsed_rtf_url.text, "https://example.com");
        assert_eq!(parsed_rtf_url.attachment_url, None);
        assert_eq!(parsed_rtf_url.attachment_name, None);
        assert_eq!(
            parsed_rtf_url.text_styles,
            Some(vec![TextStyleSpanDto {
                start: 0,
                len: 19,
                st: "u,lst_1,ind_10".into(),
            }])
        );

        let top_tp_item = json!({
            "msgId": "rtf-3",
            "uidFrom": "222",
            "idTo": "111",
            "msgType": "chat.text",
            "ts": "1796000000300",
            "content": "Tin nhắn nổi bật",
            "textProperties": "{\"styles\":[{\"start\":0,\"len\":8,\"st\":\"b,s\"}],\"ver\":0}"
        });
        let parsed_top = parse_chat_message(&top_tp_item, None, "111", "", false).unwrap();
        assert_eq!(parsed_top.msg_type, "chat.text");
        assert_eq!(parsed_top.text, "Tin nhắn nổi bật");
        assert_eq!(
            parsed_top.text_styles,
            Some(vec![TextStyleSpanDto {
                start: 0,
                len: 8,
                st: "b,s".into(),
            }])
        );

        let ext_tp_item = json!({
            "msgId": "rtf-4",
            "uidFrom": "222",
            "idTo": "111",
            "msgType": "chat.text",
            "ts": "1796000000400",
            "content": "Gạch đầu dòng",
            "propertyExt": {
                "textProperties": {
                    "styles": [{ "start": 0, "len": 13, "st": "lst_2,ind_20" }],
                    "ver": 0
                }
            }
        });
        let parsed_ext = parse_chat_message(&ext_tp_item, None, "111", "", false).unwrap();
        assert_eq!(
            parsed_ext.text_styles,
            Some(vec![TextStyleSpanDto {
                start: 0,
                len: 13,
                st: "lst_2,ind_20".into(),
            }])
        );

        let params_styles_item = json!({
            "msgId": "rtf-5",
            "uidFrom": "222",
            "idTo": "111",
            "msgType": "chat.text",
            "ts": "1796000000500",
            "content": "Mục một",
            "params": "{\"styles\":[{\"start\":0,\"len\":7,\"st\":\"b,br\"}]}"
        });
        let parsed_params = parse_chat_message(&params_styles_item, None, "111", "", false).unwrap();
        assert_eq!(
            parsed_params.text_styles,
            Some(vec![TextStyleSpanDto {
                start: 0,
                len: 7,
                st: "b,br".into(),
            }])
        );
    }

    #[test]
    fn parse_chat_message_preserves_unknown_msg_type_with_non_empty_content_and_ignores_controls() {
        let unknown_opaque = json!({
            "msgId": "0",
            "globalMsgId": "777001",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "chat.miniapp.card",
            "ts": 0,
            "sendTime": 1_765_100_000_000_i64,
            "content": { "appId": "vn.teza.demo", "state": { "step": 2 } }
        });
        let parsed = parse_chat_message(&unknown_opaque, None, "111", "", false)
            .expect("unfamiliar msgType with non-empty content must not be dropped");
        assert_eq!(parsed.msg_id, "777001");
        assert_eq!(parsed.ts, 1_765_100_000_000);
        assert_eq!(parsed.text, "[Tin nhắn]");

        let unknown_with_title = json!({
            "msgId": "777002",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "chat.order",
            "ts": 1_765_100_005_000_i64,
            "title": "Đơn hàng #2026 đã xác nhận",
            "content": { "orderId": 2026 }
        });
        let parsed_title = parse_chat_message(&unknown_with_title, None, "111", "", false)
            .expect("top-level title fallback must be extracted");
        assert_eq!(parsed_title.text, "Đơn hàng #2026 đã xác nhận");

        let reaction_payload = json!({
            "msgId": "777003",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "chat.reaction",
            "ts": 1_765_100_010_000_i64,
            "content": { "rIcon": "/-heart", "rMsg": [{ "gMsgID": "777001" }] }
        });
        assert!(parse_chat_message(&reaction_payload, None, "111", "", false).is_none());

        let implicit_reaction = json!({
            "msgId": "777004",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "custom.react",
            "ts": 1_765_100_011_000_i64,
            "content": { "rIcon": "/-strong", "rMsg": [{ "gMsgID": "777001" }] }
        });
        assert!(parse_chat_message(&implicit_reaction, None, "111", "", false).is_none());

        let delete_payload = json!({
            "msgId": "777005",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "chat.delete",
            "ts": 1_765_100_012_000_i64,
            "content": { "globalMsgId": "777001" }
        });
        assert!(parse_chat_message(&delete_payload, None, "111", "", false).is_none());

        let bubble_sentinel = json!({
            "msgId": "777006",
            "uidFrom": "333",
            "idTo": "111",
            "msgType": "chat.text",
            "ts": 1_765_100_013_000_i64,
            "content": "sendBubbleMessage"
        });
        assert!(parse_chat_message(&bubble_sentinel, None, "111", "", false).is_none());
    }

    #[test]
    fn parses_ws_hidden_chat_sync_with_snake_case_thread_id_and_reaction_ack_fields() {
        let ev = WsEvent {
            cmd: 601,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [{
                        "content": {
                            "act_type": "hidden_chat",
                            "act": "add_remove",
                            "data": {
                                "act": "add_remove",
                                "add_items": [
                                    { "is_group": 0, "thread_id": "123456789012345678" },
                                    { "is_group": 1, "thread_id": "998877665544" }
                                ],
                                "del_items": [
                                    { "is_group": 0, "thread_id": "555666777" }
                                ]
                            }
                        }
                    }]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "111", "");
        assert_eq!(actions.len(), 1);
        match &actions[0] {
            WsParsedAction::ThreadSync { kind, thread_ids, .. } => {
                assert_eq!(kind, "hidden_chat");
                assert!(thread_ids.iter().any(|id| id == "123456789012345678"));
                assert!(thread_ids.iter().any(|id| id == "998877665544" || id == "g998877665544"));
                assert!(thread_ids.iter().any(|id| id == "555666777"));
            }
            other => panic!("expected ThreadSync(hidden_chat), got {other:?}"),
        }

        let rx_ev = WsEvent {
            cmd: CMD_REACTION_PULL_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "reactGroups": [{
                        "msgId": "900001",
                        "uidFrom": "222",
                        "idTo": "777888",
                        "content": {
                            "rIcon": "/-heart",
                            "rType": 5,
                            "rMsg": [{ "gMsgID": "800001", "cMsgID": "800002" }]
                        }
                    }]
                }
            }),
        };
        let rx_actions = parse_ws_event(&rx_ev, "111", "");
        assert_eq!(rx_actions.len(), 1);
        match &rx_actions[0] {
            WsParsedAction::Reaction {
                thread_id,
                msg_id,
                reaction_msg_id,
                is_group,
                ..
            } => {
                assert_eq!(thread_id, "777888");
                assert_eq!(msg_id, "800001");
                assert_eq!(reaction_msg_id.as_deref(), Some("900001"));
                assert!(*is_group);
            }
            other => panic!("expected Reaction, got {other:?}"),
        }
    }

    #[test]
    fn parse_friend_thread_splits_original_name_and_alias_without_losing_original() {
        let with_alias = json!({
            "userId": "2001",
            "displayName": "Nguyễn Văn An",
            "zaloName": "an_nguyen",
            "alias": "Anh An Dev",
            "avatar": "//s160-ava-talk.zadn.vn/an.jpg"
        });
        let t1 = parse_friend_thread(&with_alias).expect("friend with alias");
        assert_eq!(t1.id, "2001");
        assert_eq!(t1.title, "Anh An Dev");
        assert_eq!(t1.alias, "Anh An Dev");
        assert_eq!(t1.original_name, "Nguyễn Văn An");
        assert_eq!(t1.avatar, "https://s160-ava-talk.zadn.vn/an.jpg");

        let no_alias = json!({
            "userId": "2002",
            "displayName": "Trần Thị Bình",
            "alias": ""
        });
        let t2 = parse_friend_thread(&no_alias).expect("friend without alias");
        assert_eq!(t2.title, "Trần Thị Bình");
        assert_eq!(t2.original_name, "Trần Thị Bình");
        assert_eq!(t2.alias, "");

        let nested_profile = json!({
            "uid": "2003",
            "profile": {
                "zaloName": "minh_zalo",
                "alias": "Sếp Minh"
            }
        });
        let t3 = parse_friend_thread(&nested_profile).expect("nested profile friend");
        assert_eq!(t3.title, "Sếp Minh");
        assert_eq!(t3.alias, "Sếp Minh");
        assert_eq!(t3.original_name, "minh_zalo");
    }

    #[test]
    fn ws_cmd_601_profile_presence_and_group_invite_events() {
        let ev = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "content": {
                            "act_type": "profile",
                            "act": "online_status",
                            "data": "{\"uid\":\"1001_0\",\"lastOnline\":1765000123}"
                        }
                    },
                    {
                        "content": {
                            "act_type": "profile",
                            "act": "mode",
                            "data": { "friendId": "1002", "mode": 3 }
                        }
                    },
                    {
                        "content": {
                            "act_type": "profile",
                            "act": "mode",
                            "data": { "friendId": "1003", "mode": 0 }
                        }
                    },
                    {
                        "content": {
                            "act_type": "profile",
                            "act": "update",
                            "data": { "userId": "1004", "displayName": "Tên mới" }
                        }
                    },
                    {
                        "content": {
                            "act_type": "group",
                            "act": "invite_multi",
                            "data": {
                                "from_uid": "2005",
                                "to_uid": "456",
                                "grid_error_map": { "889900": 0 }
                            }
                        }
                    },
                    {
                        "content": {
                            "act_type": "group",
                            "act": "remove_multi",
                            "data": {
                                "groupIds": ["g776655"],
                                "from_uid": "2006"
                            }
                        }
                    }
                ]
            }),
        };

        let actions = parse_ws_event(&ev, "456", "");
        assert_eq!(actions.len(), 6);

        assert!(matches!(
            &actions[0],
            WsParsedAction::Presence(PresenceUpdatedDto {
                uid,
                is_online: true,
                last_online_ts: 1_765_000_123_000,
            }) if uid == "1001"
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::Presence(PresenceUpdatedDto {
                uid,
                is_online: false,
                last_online_ts: 0,
            }) if uid == "1002"
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::Presence(PresenceUpdatedDto {
                uid,
                is_online: true,
                last_online_ts: 0,
            }) if uid == "1003"
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::ThreadSync { kind, thread_ids, .. }
                if kind == "profile" && thread_ids == &vec!["1004".to_string()]
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::SocialEvent {
                kind,
                thread_id,
                user_id,
                self_removed: false,
            } if kind == "group_invite_updated"
                && thread_id.as_deref() == Some("889900")
                && user_id.as_deref() == Some("2005")
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::SocialEvent {
                kind,
                thread_id,
                user_id,
                self_removed: false,
            } if kind == "group_invite_updated"
                && thread_id.as_deref() == Some("776655")
                && user_id.as_deref() == Some("2006")
        ));
    }

    #[test]
    fn parses_reminder_message_preserving_event_id_and_id_field_for_rsvp() {
        let rem_with_event_id = json!({
            "msgId": "7010",
            "uidFrom": "100",
            "idTo": "g554433",
            "msgType": "chat.reminder",
            "ts": 1_765_000_000_000_i64,
            "content": {
                "title": "⏰ Họp kế hoạch tháng",
                "params": "{\"eventId\":\"ev-888\",\"title\":\"Họp kế hoạch tháng\",\"startTime\":1800001000,\"repeat\":1}"
            }
        });
        let parsed = parse_chat_message(&rem_with_event_id, None, "999", "", true).unwrap();
        assert_eq!(parsed.msg_type, "chat.reminder");
        let raw_meta = parsed
            .attachment_name
            .as_deref()
            .unwrap()
            .strip_prefix("teza-reminder:")
            .unwrap();
        let meta: Value = serde_json::from_str(raw_meta).unwrap();
        assert_eq!(meta["id"], "ev-888");
        assert_eq!(meta["reminderId"], "ev-888");
        assert_eq!(meta["title"], "Họp kế hoạch tháng");
        assert_eq!(meta["startTime"], 1_800_001_000_000_i64);
        assert_eq!(meta["repeat"], 1);

        let rem_nested = json!({
            "msgId": "7011",
            "uidFrom": "100",
            "idTo": "g554433",
            "msgType": "chat.ecard",
            "ts": 1_765_000_000_000_i64,
            "content": {
                "action": "reminder.create",
                "id": "outer-msg-id",
                "params": "{\"groupTopic\":{\"topicId\":\"tp-900\",\"title\":\"Kiểm tra server\",\"startTime\":1800002000000}}"
            }
        });
        let parsed_nested = parse_chat_message(&rem_nested, None, "999", "", true).unwrap();
        assert_eq!(parsed_nested.msg_type, "chat.reminder");
        let meta_nested: Value = serde_json::from_str(
            parsed_nested
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-reminder:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(meta_nested["id"], "tp-900");
        assert_eq!(meta_nested["reminderId"], "tp-900");
    }

    #[test]
    fn parses_ws_601_group_board_rsvp_owner_and_oneone_reminder_events() {
        let ev = WsEvent {
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "controls": [
                    {
                        "act_type": "group",
                        "content": {
                            "act": "update_board",
                            "data": "{\"groupId\":\"g554433\",\"groupTopic\":{\"id\":\"note-1\",\"type\":0,\"startTime\":-1}}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "update_board",
                            "data": "{\"groupId\":\"554433\",\"groupTopic\":{\"id\":\"rem-2\",\"type\":0,\"startTime\":1800005000000}}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remove_board",
                            "data": "{\"groupId\":\"554433\",\"groupTopic\":{\"id\":\"note-1\",\"type\":0,\"startTime\":-1}}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "update_topic",
                            "data": "{\"groupId\":\"554433\",\"topicId\":\"tp-3\"}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remove_topic",
                            "data": "{\"groupId\":\"554433\",\"topicId\":\"tp-3\"}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "remind_topic",
                            "data": "{\"group_id\":\"554433\",\"topicId\":\"rem-2\"}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "accept_remind",
                            "data": "{\"groupId\":\"554433\",\"topicId\":\"rem-2\",\"updateMembers\":[\"200\"]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "reject_remind",
                            "data": "{\"groupId\":\"554433\",\"topicId\":\"rem-2\",\"updateMembers\":[\"300\"]}"
                        }
                    },
                    {
                        "act_type": "group",
                        "content": {
                            "act": "add_admin",
                            "data": "{\"groupId\":\"554433\",\"creatorId\":\"700\",\"sourceId\":\"999\"}"
                        }
                    },
                    {
                        "act_type": "oneone",
                        "content": {
                            "act": "create_reminder11",
                            "data": "{\"reminderId\":\"oo-10\",\"creatorUid\":\"999\",\"toUid\":\"10088\"}"
                        }
                    },
                    {
                        "act_type": "oneone",
                        "content": {
                            "act": "update_reminder11",
                            "data": "{\"reminderId\":\"oo-10\",\"creatorUid\":\"10088\",\"toUid\":\"999\"}"
                        }
                    },
                    {
                        "act_type": "oneone",
                        "content": {
                            "act": "remove_reminder11",
                            "data": "{\"reminderId\":\"oo-10\",\"creatorUid\":\"999\",\"toUid\":\"10088\"}"
                        }
                    },
                    {
                        "act_type": "oneone",
                        "content": {
                            "act": "remind_reminder11",
                            "data": "{\"reminderId\":\"oo-cloud\",\"creatorUid\":\"999\",\"toUid\":\"s2m-999\"}"
                        }
                    }
                ]
            }),
        };

        let actions = parse_ws_event(&ev, "999", "s2m-999");
        assert_eq!(actions.len(), 13);

        assert!(matches!(
            &actions[0],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "note" && action == "update_board" && topic_id.as_deref() == Some("note-1")
        ));
        assert!(matches!(
            &actions[1],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "reminder" && action == "update_board" && topic_id.as_deref() == Some("rem-2")
        ));
        assert!(matches!(
            &actions[2],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "note" && action == "remove_board" && topic_id.as_deref() == Some("note-1")
        ));
        assert!(matches!(
            &actions[3],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "note" && action == "update_topic" && topic_id.as_deref() == Some("tp-3")
        ));
        assert!(matches!(
            &actions[4],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "note" && action == "remove_topic" && topic_id.as_deref() == Some("tp-3")
        ));
        assert!(matches!(
            &actions[5],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "reminder" && action == "remind_topic" && topic_id.as_deref() == Some("rem-2")
        ));
        assert!(matches!(
            &actions[6],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "reminder" && action == "accept_remind" && topic_id.as_deref() == Some("rem-2")
        ));
        assert!(matches!(
            &actions[7],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "554433" && kind == "reminder" && action == "reject_remind" && topic_id.as_deref() == Some("rem-2")
        ));
        assert!(matches!(
            &actions[8],
            WsParsedAction::SocialEvent { kind, thread_id, user_id, self_removed: false }
                if kind == "group_admin_changed" && thread_id.as_deref() == Some("554433") && user_id.as_deref() == Some("700")
        ));
        assert!(matches!(
            &actions[9],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "10088" && kind == "reminder" && action == "create_reminder11" && topic_id.as_deref() == Some("oo-10")
        ));
        assert!(matches!(
            &actions[10],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "10088" && kind == "reminder" && action == "update_reminder11" && topic_id.as_deref() == Some("oo-10")
        ));
        assert!(matches!(
            &actions[11],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "10088" && kind == "reminder" && action == "remove_reminder11" && topic_id.as_deref() == Some("oo-10")
        ));
        assert!(matches!(
            &actions[12],
            WsParsedAction::BoardUpdated(BoardUpdatedDto { thread_id, kind, action, topic_id })
                if thread_id == "s2m-999" && kind == "reminder" && action == "remind_reminder11" && topic_id.as_deref() == Some("oo-cloud")
        ));
    }

    #[test]
    fn parse_incoming_message_ttl_and_cmd601_phase3_events() {
        let msg_ev = WsEvent {
            cmd: 501,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [{
                        "msgId": "8001001",
                        "cliMsgId": "1765000001000",
                        "uidFrom": "200200",
                        "idTo": "999",
                        "dName": "Lan",
                        "content": "Tin tự xóa sau 1 ngày",
                        "msgType": "webchat",
                        "ts": "1765000001000",
                        "ttl": 86_400_000
                    }]
                }
            }),
        };
        let msg_actions = parse_ws_event(&msg_ev, "999", "s2m-999");
        assert!(msg_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::Message { msg: m, .. } if m.msg_id == "8001001" && m.ttl_ms == 86_400_000
        )));

        let ctrl_ev = WsEvent {
            cmd: 601,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "quick_message",
                                "act": "create",
                                "data": {
                                    "version": 9,
                                    "items": [{
                                        "id": 42,
                                        "keyword": "/hello",
                                        "type": 0,
                                        "createdTime": 1_765_000_010_000_i64,
                                        "lastModified": 1_765_000_010_000_i64,
                                        "message": { "title": "Xin chào!", "params": "" }
                                    }]
                                }
                            }
                        },
                        {
                            "content": {
                                "act_type": "quick_message",
                                "act": "delete",
                                "data": {
                                    "version": 10,
                                    "itemIds": [42]
                                }
                            }
                        },
                        {
                            "content": {
                                "act_type": "conv_settings",
                                "act": "update_ttl",
                                "data": {
                                    "threadId": "200200",
                                    "isGroup": 0,
                                    "ttl": 604_800_000
                                }
                            }
                        },
                        {
                            "content": {
                                "act_type": "conv_settings",
                                "act": "update_ttl",
                                "data": {
                                    "threadId": "554433",
                                    "isGroup": 1,
                                    "ttl": 3_600_000
                                }
                            }
                        },
                        {
                            "content": {
                                "act_type": "profile",
                                "act": "update_status",
                                "data": { "status": "Đang họp" }
                            }
                        },
                        {
                            "content": {
                                "act_type": "my_settings",
                                "act": "update",
                                "data": {
                                    "show_online_status": 0,
                                    "receive_message": 2
                                }
                            }
                        }
                    ]
                }
            }),
        };

        let ctrl_actions = parse_ws_event(&ctrl_ev, "999", "s2m-999");
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::QuickMessageSync { act, items, deleted_ids, version }
                if act == "create"
                    && *version == Some(9)
                    && items.len() == 1
                    && items[0].id == 42
                    && items[0].keyword == "hello"
                    && deleted_ids.is_empty()
        )));
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::QuickMessageSync { act, items, deleted_ids, version }
                if act == "delete"
                    && *version == Some(10)
                    && items.is_empty()
                    && deleted_ids == &vec![42]
        )));
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::ThreadTtlUpdated { thread_id, is_group, ttl_ms, .. }
                if thread_id == "200200" && !*is_group && *ttl_ms == 604_800_000
        )));
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::ThreadTtlUpdated { thread_id, is_group, ttl_ms, .. }
                if thread_id == "554433" && *is_group && *ttl_ms == 3_600_000
        )));
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::SelfProfileUpdated { act, status }
                if act == "update_status" && status.as_deref() == Some("Đang họp")
        )));
        assert!(ctrl_actions.iter().any(|a| matches!(
            a,
            WsParsedAction::PrivacySettingsUpdated { updates }
                if updates.get("show_online_status") == Some(&0)
                    && updates.get("receive_message") == Some(&2)
        )));
    }

    #[test]
    fn phase4_b8_parses_oa_list_action_array_and_filters_unsafe_hrefs() {
        let raw_msg = json!({
            "msgId": "oa-list-1",
            "uidFrom": "oa-100",
            "idTo": "999",
            "msgType": "chat.list.action",
            "ts": 1_765_100_000_000_i64,
            "content": [
                {
                    "type": "l.a.header.full",
                    "title": "Khuyến mãi <b>tháng 12</b>",
                    "description": "Giảm 50% cho đơn đầu tiên",
                    "thumb": "https://s160-ava-talk.zadn.vn/oa-banner.jpg",
                    "href": "https://zalo.me/promo?id=12\r\n",
                    "action": "oa.open.url"
                },
                {
                    "type": "l.a.child.full",
                    "title": "Liên kết độc hại bị lọc",
                    "description": "Không cho javascript scheme",
                    "thumb": "https://s160-ava-talk.zadn.vn/child1.jpg",
                    "href": "javascript:alert(1)",
                    "action": "oa.open.url"
                },
                {
                    "type": "l.a.child.full",
                    "title": "Xem chi tiết",
                    "description": "Trang chính thức",
                    "thumb": "http://f10-zpc.zdn.vn/child2.jpg",
                    "href": "http://example.com/details",
                    "action": "oa.open.url"
                }
            ]
        });

        let msg = parse_chat_message(&raw_msg, None, "999", "", false).unwrap();
        assert_eq!(msg.msg_type, "chat.list.action");
        assert_eq!(msg.text, "Khuyến mãi tháng 12");
        assert!(msg.attachment_url.is_none());
        assert_eq!(
            msg.thumb_url.as_deref(),
            Some("https://s160-ava-talk.zadn.vn/oa-banner.jpg")
        );
        let att_name = msg.attachment_name.as_deref().expect("teza-oa payload");
        let payload_json = att_name.strip_prefix("teza-oa:").expect("teza-oa: prefix");
        let payload: OaListActionPayload = serde_json::from_str(payload_json).unwrap();
        assert_eq!(payload.items.len(), 3);
        assert_eq!(payload.items[0].item_type, "l.a.header.full");
        assert_eq!(payload.items[0].href, "https://zalo.me/promo?id=12");
        assert_eq!(payload.items[1].href, "", "javascript: href must be stripped");
        assert_eq!(payload.items[2].href, "http://example.com/details");
        assert_eq!(
            payload.items[2].thumb,
            "https://f10-zpc.zdn.vn/child2.jpg",
            "allowed Zalo CDN http thumb upgrades to https"
        );

        let raw_str_arr = json!({
            "msgId": "oa-list-2",
            "uidFrom": "oa-100",
            "idTo": "999",
            "msgType": "chat.list.action",
            "ts": 1_765_100_001_000_i64,
            "content": "[{\"type\":\"l.a.header.only\",\"thumb\":\"https://f10-zpc.zdn.vn/only.png\",\"href\":\"data:text/html,evil\"}]"
        });
        let msg2 = parse_chat_message(&raw_str_arr, None, "999", "", false).unwrap();
        assert_eq!(msg2.text, "[Tin nhắn OA]");
        let p2: OaListActionPayload = serde_json::from_str(
            msg2.attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-oa:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(p2.items.len(), 1);
        assert_eq!(p2.items[0].href, "");
    }

    #[test]
    fn phase4_b8_parses_zinstant_v1_and_v2_zlib_and_rejects_zip_bomb_over_256kib() {
        use flate2::write::{DeflateEncoder, ZlibEncoder};
        use flate2::Compression;
        use std::io::Write;

        let bundle_data = json!({
            "title": { "vi": "<b>Thông báo</b><script>alert(1)</script> hóa đơn" },
            "message": { "vi": "Thanh toán trước <i>30/12</i> &amp; nhận ưu đãi" },
            "cta": { "vi": "Thanh toán ngay", "en": "Pay now" },
            "clickData": "https://pay.zalo.me/bill/123",
            "icon": { "light": "https://res-zalo.zadn.vn/zds/ic_warn.png" },
            "buttons": [
                { "title": "Xem hóa đơn", "href": "https://pay.zalo.me/view/123", "action": "open" },
                { "title": "XSS", "href": "javascript:evil()" }
            ]
        });
        let v1_msg = json!({
            "msgId": "zi-v1-1",
            "uidFrom": "oa-200",
            "idTo": "999",
            "msgType": "chat.webcontent",
            "ts": 1_765_100_010_000_i64,
            "content": {
                "params": serde_json::to_string(&json!({
                    "pcItem": { "bundle_data": serde_json::to_string(&bundle_data).unwrap() }
                })).unwrap()
            }
        });
        let parsed_v1 = parse_chat_message(&v1_msg, None, "999", "", false).unwrap();
        assert_eq!(parsed_v1.msg_type, "chat.webcontent");
        assert_eq!(parsed_v1.text, "Thông báo hóa đơn");
        assert!(!parsed_v1.text.contains("<script>"));
        let p_v1: ZInstantPayload = serde_json::from_str(
            parsed_v1
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-zinstant:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(p_v1.title, "Thông báo hóa đơn");
        assert_eq!(p_v1.message, "Thanh toán trước 30/12 & nhận ưu đãi");
        assert_eq!(p_v1.cta, "Thanh toán ngay");
        assert_eq!(p_v1.href, "https://pay.zalo.me/bill/123");
        assert_eq!(p_v1.icon, "https://res-zalo.zadn.vn/zds/ic_warn.png");
        assert_eq!(p_v1.buttons.len(), 2);
        assert_eq!(p_v1.buttons[0].href, "https://pay.zalo.me/view/123");
        assert_eq!(p_v1.buttons[1].href, "");

        let inner_v2 = serde_json::to_vec(&json!({
            "title": "Xác nhận giao hàng",
            "message": "Đơn hàng #9988 đang trên đường giao",
            "cta": "Theo dõi",
            "href": "https://track.example.com/9988",
            "thumb": "https://f10-zpc.zdn.vn/delivery.png"
        }))
        .unwrap();
        let mut zlib_enc = ZlibEncoder::new(Vec::new(), Compression::default());
        zlib_enc.write_all(&inner_v2).unwrap();
        let zlib_b64url =
            base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(zlib_enc.finish().unwrap());

        let v2_msg = json!({
            "msgId": "zi-v2-1",
            "uidFrom": "oa-200",
            "idTo": "999",
            "msgType": "chat.webcontent.v2",
            "ts": 1_765_100_020_000_i64,
            "content": {
                "zinstant_msg": "Fallback preview",
                "zinstant_data": { "data": zlib_b64url }
            }
        });
        let parsed_v2 = parse_chat_message(&v2_msg, None, "999", "", false).unwrap();
        assert_eq!(parsed_v2.msg_type, "chat.webcontent.v2");
        assert_eq!(parsed_v2.text, "Xác nhận giao hàng");
        assert_eq!(
            parsed_v2.thumb_url.as_deref(),
            Some("https://f10-zpc.zdn.vn/delivery.png")
        );
        let p_v2: ZInstantPayload = serde_json::from_str(
            parsed_v2
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-zinstant:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(p_v2.message, "Đơn hàng #9988 đang trên đường giao");
        assert_eq!(p_v2.href, "https://track.example.com/9988");

        let mut raw_enc = DeflateEncoder::new(Vec::new(), Compression::default());
        raw_enc.write_all(br#"{"title":"Deflate OK"}"#).unwrap();
        let raw_b64 =
            base64::engine::general_purpose::STANDARD.encode(raw_enc.finish().unwrap());
        assert_eq!(
            decode_zinstant_compressed_data(&raw_b64).unwrap(),
            r#"{"title":"Deflate OK"}"#
        );

        let bomb_plain = vec![b'A'; MAX_ZINSTANT_DECOMPRESSED_BYTES + 65_536];
        let mut bomb_enc = ZlibEncoder::new(Vec::new(), Compression::best());
        bomb_enc.write_all(&bomb_plain).unwrap();
        let bomb_compressed = bomb_enc.finish().unwrap();
        assert!(
            bomb_compressed.len() < 4096,
            "sanity check: highly compressible zip-bomb"
        );
        let bomb_b64 = base64::engine::general_purpose::URL_SAFE.encode(&bomb_compressed);
        let bomb_err = decode_zinstant_compressed_data(&bomb_b64)
            .expect_err("payload >256 KiB must be rejected");
        assert!(bomb_err.contains("262144") || bomb_err.contains("exceeds"));

        let bomb_msg = json!({
            "msgId": "zi-v2-bomb",
            "uidFrom": "oa-200",
            "idTo": "999",
            "msgType": "chat.webcontent.v2",
            "ts": 1_765_100_030_000_i64,
            "content": {
                "zinstant_msg": "Thông báo an toàn",
                "zinstant_data": { "data": bomb_b64 }
            }
        });
        let parsed_bomb = parse_chat_message(&bomb_msg, None, "999", "", false).unwrap();
        assert_eq!(parsed_bomb.msg_type, "chat.webcontent.v2");
        assert_eq!(parsed_bomb.text, "Thông báo an toàn");
        let p_bomb: ZInstantPayload = serde_json::from_str(
            parsed_bomb
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-zinstant:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(p_bomb.message, "Thông báo an toàn");
        assert!(p_bomb.message.len() < 256);
    }

    #[test]
    fn phase4_b8_parses_location_card_validates_coords_and_doodle_thumb() {
        let loc_new = json!({
            "msgId": "loc-new-1",
            "uidFrom": "100",
            "idTo": "999",
            "msgType": "chat.location.new",
            "ts": 1_765_100_040_000_i64,
            "content": {
                "title": "Chợ Bến Thành",
                "description": "Lê Lợi, Quận 1, TP.HCM",
                "thumb": "https://f10-zpc.zdn.vn/map-thumb.jpg",
                "params": "{\"latitude\":10.7725,\"longitude\":106.698,\"placeId\":\"ChIJ123\"}"
            }
        });
        let parsed = parse_chat_message(&loc_new, None, "999", "", false).unwrap();
        assert_eq!(parsed.msg_type, "chat.location.new");
        assert_eq!(parsed.text, "Chợ Bến Thành");
        assert!(parsed.attachment_url.is_none());
        assert_eq!(
            parsed.thumb_url.as_deref(),
            Some("https://f10-zpc.zdn.vn/map-thumb.jpg")
        );
        let loc_payload: LocationCardPayload = serde_json::from_str(
            parsed
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-location:")
                .unwrap(),
        )
        .unwrap();
        assert!((loc_payload.latitude - 10.7725).abs() < 1e-6);
        assert!((loc_payload.longitude - 106.698).abs() < 1e-6);
        assert_eq!(loc_payload.place_id, "ChIJ123");
        assert_eq!(
            loc_payload.maps_url,
            "https://maps.google.com/maps?q=10.7725,106.698&z=14"
        );

        let bad_loc = json!({
            "msgId": "loc-bad-1",
            "uidFrom": "100",
            "idTo": "999",
            "msgType": "chat.location.new",
            "ts": 1_765_100_041_000_i64,
            "content": {
                "title": "Invalid Place",
                "params": { "lat": 95.5, "lon": 190.2 }
            }
        });
        let parsed_bad = parse_chat_message(&bad_loc, None, "999", "", false).unwrap();
        assert!(
            parsed_bad
                .attachment_name
                .as_deref()
                .is_none_or(|n| !n.starts_with("teza-location:")),
            "out-of-range coordinates must be rejected"
        );

        let doodle = json!({
            "msgId": "doodle-1",
            "uidFrom": "100",
            "idTo": "999",
            "msgType": "chat.doodle",
            "ts": 1_765_100_042_000_i64,
            "content": {
                "href": "https://f10-zpc.zdn.vn/doodle-draw.png"
            }
        });
        let parsed_doodle = parse_chat_message(&doodle, None, "999", "", false).unwrap();
        assert_eq!(parsed_doodle.msg_type, "chat.doodle");
        assert_eq!(
            parsed_doodle.attachment_url.as_deref(),
            Some("https://f10-zpc.zdn.vn/doodle-draw.png")
        );
        assert_eq!(
            parsed_doodle.thumb_url.as_deref(),
            Some("https://f10-zpc.zdn.vn/doodle-draw.png")
        );
    }

    #[test]
    fn phase4_b10_parses_ws_sticker_sync_control_event() {
        let ev = WsEvent {
            version: 1,
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "sticker",
                                "data": [
                                    {
                                        "act": "sync",
                                        "data": {
                                            "version": 17,
                                            "stickerCates": [10123, 10456, 10123, 0]
                                        }
                                    }
                                ]
                            }
                        }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "999", "s2m-999");
        assert!(actions.iter().any(|a| matches!(
            a,
            WsParsedAction::StickerSync { version, sticker_cates }
                if *version == 17 && sticker_cates == &vec![10123, 10456]
        )));
    }

    #[test]
    fn zinstant_extracts_data_url_structured_blocks_rows_and_hydrates_remote_html_safely() {
        let raw_msg = json!({
            "msgId": "zi-full-1",
            "uidFrom": "4689157360974152792",
            "idTo": "999",
            "msgType": "chat.webcontent.v2",
            "ts": 1_765_100_050_000_i64,
            "content": {
                "zinstant_msg": "Thông báo giao dịch mới",
                "zinstant_data": {
                    "zinstantdata_id": "templateId=17123",
                    "checksum": "5789963fe67ed30f5d2481b4c3901a83",
                    "data_url": "https://zinst-stc.zadn.vn/static/tmp/17123/sample.html",
                    "bundle_data": {
                        "title": { "vi": "Biến động số dư tài khoản" },
                        "message": { "vi": "Tài khoản của Quý khách vừa phát sinh giao dịch thành công." },
                        "rows": [
                            { "key": "Số tiền", "value": "+12.500.000 VND" },
                            { "key": "Mã giao dịch", "value": "FT261207001928" }
                        ],
                        "footer": "Cảm ơn Quý khách đã sử dụng dịch vụ."
                    }
                }
            }
        });
        let parsed = parse_chat_message(&raw_msg, None, "999", "", false).unwrap();
        let zi: ZInstantPayload = serde_json::from_str(
            parsed
                .attachment_name
                .as_deref()
                .unwrap()
                .strip_prefix("teza-zinstant:")
                .unwrap(),
        )
        .unwrap();
        assert_eq!(zi.data_url, "https://zinst-stc.zadn.vn/static/tmp/17123/sample.html");
        assert_eq!(zi.checksum, "5789963fe67ed30f5d2481b4c3901a83");
        assert_eq!(zi.template_id, "templateId=17123");
        assert_eq!(zi.rows.len(), 2);
        assert_eq!(zi.rows[0].label, "Số tiền");
        assert_eq!(zi.rows[0].value, "+12.500.000 VND");
        assert!(zi.message.contains("Cảm ơn Quý khách"));
        assert!(zi.bundle_data.is_some());

        assert_eq!(sanitize_zinstant_data_url("https://evil.example.com/x.html"), "");
        assert_eq!(sanitize_zinstant_data_url("http://127.0.0.1/internal"), "");

        let sample_html = r##"<!doctype html>
<html>
<head>
  <style>.x{color:red}</style>
  <script>alert('xss')</script>
</head>
<body>
  <zinstant-attr-theme>{"light":"#fff"}</zinstant-attr-theme>
  <!-- hidden comment -->
  <img src="https://res-zalo.zadn.vn/upload/banner-demo.png" />
  <h1>Thông báo lịch bảo trì hệ thống</h1>
  <p>Kính gửi {{customer}}, hệ thống sẽ bảo trì từ 00:00 đến 02:00 ngày 08/12/2026.</p>
  <p>Trong thời gian này, một số dịch vụ trực tuyến có thể tạm gián đoạn &amp; tự động khôi phục sau đó.</p>
  <table>
    <tr><td>Thời gian</td><td>00:00 - 02:00 (08/12/2026)</td></tr>
    <tr><td>Phạm vi</td><td>Chuyển khoản nhanh 24/7</td></tr>
  </table>
  <a href="https://zalo.me/support">Xem chi tiết hướng dẫn</a>
  <a href="javascript:alert(1)">Link nguy hiểm</a>
</body>
</html>"##;
        let bundle = json!({ "customer": "Anh Nam" });
        let hydrated = parse_zinstant_remote_document(sample_html.as_bytes(), Some(&bundle)).unwrap();
        assert_eq!(hydrated.title, "Thông báo lịch bảo trì hệ thống");
        assert!(hydrated.full_text.contains("Kính gửi Anh Nam"));
        assert!(hydrated.full_text.contains("tạm gián đoạn & tự động khôi phục"));
        assert!(!hydrated.full_text.contains("alert("));
        assert!(!hydrated.full_text.contains("hidden comment"));
        assert_eq!(hydrated.rows.len(), 2);
        assert_eq!(hydrated.rows[0].label, "Thời gian");
        assert_eq!(hydrated.rows[1].value, "Chuyển khoản nhanh 24/7");
        assert_eq!(hydrated.images, vec!["https://res-zalo.zadn.vn/upload/banner-demo.png"]);
        assert_eq!(hydrated.buttons.len(), 1);
        assert_eq!(hydrated.buttons[0].title, "Xem chi tiết hướng dẫn");
        assert_eq!(hydrated.buttons[0].href, "https://zalo.me/support");
    }

    #[test]
    fn parses_transfer_sync2_and_transfer_after_login_controls() {
        let ev = WsEvent {
            cmd: CMD_CTRL_ACTION,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "controls": [
                        {
                            "content": {
                                "act_type": "transfer_msg",
                                "act": "transfer_after_login",
                                "data": "{\"temp_key\":\"tk_abc123\",\"imei\":\"imei-1\",\"ts\":1700000001000}"
                            }
                        },
                        {
                            "content": {
                                "act_type": "transfer_sync2",
                                "act": "transfer_status",
                                "data": "{\"syncId\":\"SYNCID_32_BYTES_0123456789ABCDEF\",\"status\":3,\"fromDevice\":0}"
                            }
                        },
                        {
                            "content": {
                                "act_type": "transfer_sync2",
                                "act": "upload_batch",
                                "data": "{\"syncId\":\"SYNCID_32_BYTES_0123456789ABCDEF\",\"idx\":0,\"isLast\":true,\"err\":0,\"errorCode\":0,\"msgUrl\":\"https://zalo-sync-upload.zadn.vn/b0\",\"batchType\":2}"
                            }
                        },
                        {
                            "content": {
                                "act_type": "transfer_sync2",
                                "act": "transfer_error",
                                "data": "{\"syncId\":\"SYNCID_32_BYTES_0123456789ABCDEF\",\"idx\":1,\"errorCode\":-5}"
                            }
                        }
                    ]
                }
            }),
        };
        let actions = parse_ws_event(&ev, "999", "");
        assert_eq!(actions.len(), 4);
        match &actions[0] {
            WsParsedAction::Sync2TransferAfterLogin { temp_key, imei, ts } => {
                assert_eq!(temp_key, "tk_abc123");
                assert_eq!(imei, "imei-1");
                assert_eq!(*ts, 1700000001000);
            }
            other => panic!("expected Sync2TransferAfterLogin, got {other:?}"),
        }
        match &actions[1] {
            WsParsedAction::Sync2Status {
                sync_id,
                status,
                from_device,
            } => {
                assert_eq!(sync_id, "SYNCID_32_BYTES_0123456789ABCDEF");
                assert_eq!(*status, 3);
                assert_eq!(*from_device, 0);
            }
            other => panic!("expected Sync2Status, got {other:?}"),
        }
        match &actions[2] {
            WsParsedAction::Sync2UploadBatch {
                sync_id,
                idx,
                is_last,
                msg_url,
                batch_type,
                ..
            } => {
                assert_eq!(sync_id, "SYNCID_32_BYTES_0123456789ABCDEF");
                assert_eq!(*idx, 0);
                assert!(*is_last);
                assert_eq!(msg_url, "https://zalo-sync-upload.zadn.vn/b0");
                assert_eq!(*batch_type, 2);
            }
            other => panic!("expected Sync2UploadBatch, got {other:?}"),
        }
        match &actions[3] {
            WsParsedAction::Sync2Error {
                sync_id,
                idx,
                error_code,
            } => {
                assert_eq!(sync_id, "SYNCID_32_BYTES_0123456789ABCDEF");
                assert_eq!(*idx, 1);
                assert_eq!(*error_code, -5);
            }
            other => panic!("expected Sync2Error, got {other:?}"),
        }

        let ev_push_nested = WsEvent {
            cmd: CMD_CTRL_PUSH_CTRL,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "error_code": 0,
                "data": {
                    "error_code": 0,
                    "data": "{\"controls\":[{\"controlId\":777,\"content\":\"{\\\"act_type\\\":\\\"transfer_sync2\\\",\\\"act\\\":\\\"transfer_status\\\",\\\"data\\\":\\\"{\\\\\\\"syncId\\\\\\\":\\\\\\\"NESTED_SID_32_CHARS_0123456789AB\\\\\\\",\\\\\\\"status\\\\\\\":4,\\\\\\\"fromDevice\\\\\\\":0}\\\"}\"}]}"
                }
            }),
        };
        let nested_actions = parse_ws_event(&ev_push_nested, "999", "");
        assert_eq!(nested_actions.len(), 1);
        match &nested_actions[0] {
            WsParsedAction::Sync2Status {
                sync_id,
                status,
                from_device,
            } => {
                assert_eq!(sync_id, "NESTED_SID_32_CHARS_0123456789AB");
                assert_eq!(*status, 4);
                assert_eq!(*from_device, 0);
            }
            other => panic!("expected nested Sync2Status, got {other:?}"),
        }
    }

    #[test]
    fn extract_file_attachment_preserves_file_url_appends_file_ext_and_never_falls_back_to_thumb() {
        let raw = json!({
            "msgId": "50001",
            "msgType": "share.file",
            "action": "recommend.link",
            "uidFrom": "u1",
            "idTo": "me",
            "dName": "An",
            "ts": "1700000000000",
            "content": {
                "title": "Bang_Luong_T12",
                "thumb": "https://b-f1-zpg-r.zdn.vn/thumb_preview.jpg",
                "params": "{\"downloadUrl\":\"https://dlfl.vn/download/abc\",\"fileExt\":\"xlsx\"}"
            }
        });
        let msg = parse_chat_message(&raw, None, "me", "", false).unwrap();
        assert_eq!(msg.msg_type, "share.file");
        assert_eq!(
            msg.attachment_url.as_deref(),
            Some("https://dlfl.vn/download/abc")
        );
        assert_eq!(msg.attachment_name.as_deref(), Some("Bang_Luong_T12.xlsx"));

        let thumb_only = json!({
            "msgId": "50002",
            "msgType": "share.file",
            "uidFrom": "u1",
            "idTo": "me",
            "dName": "An",
            "ts": "1700000001000",
            "content": {
                "title": "missing.pdf",
                "thumb": "https://b-f1-zpg-r.zdn.vn/thumb_preview.jpg"
            }
        });
        let msg2 = parse_chat_message(&thumb_only, None, "me", "", false).unwrap();
        assert_eq!(msg2.msg_type, "share.file");
        assert_eq!(msg2.attachment_url, None);
    }

    #[test]
    fn extract_ws_file_sizes_reads_numeric_and_stringified_params_sizes() {
        let payload = json!({
            "msgs": [
                {
                    "msgId": "80001",
                    "cliMsgId": "c80001",
                    "msgType": "share.file",
                    "content": {
                        "title": "small.xlsx",
                        "params": "{\"fileSize\":\"1258291\",\"fileExt\":\"xlsx\"}"
                    }
                },
                {
                    "msgId": "80002",
                    "msgType": "chat.file",
                    "content": "{\"title\":\"huge.zip\",\"params\":{\"fileSize\":31457280}}"
                },
                {
                    "msgId": "80003",
                    "msgType": "chat.text",
                    "content": "hello"
                }
            ]
        });
        let map = extract_ws_file_sizes(&payload);
        assert_eq!(map.get("80001").copied(), Some(1_258_291));
        assert_eq!(map.get("c80001").copied(), Some(1_258_291));
        assert_eq!(map.get("80002").copied(), Some(31_457_280));
        assert_eq!(map.get("80003"), None);
    }

    #[test]
    fn detects_zalo_signal_v3_e2ee_ciphertext_across_commands_and_media() {
        let outgoing_ct = "AzMII1oSIQXUbqwc/OBKoIA6DXuKol393JAQ3isaB+lQSpm+kIFubxohBYIpxZzrRLTfni4t1kcohOXxux8A2OgAJN+hWOyZPH9NIkMzCiEFLQf8sw+RG664posoaiqdbzhZ/UQDCL0ZSwOyzjBfIW0Q0DwYACIQM5mDb3/GacFMjVaJCphj3ChOW/4HxVxHKNJGMIRa";
        let video_ct = "AzMSIQVKRxhGODfwbUaxvHiNegm9S8dzhYhB1//8x21QeOIDGhohBf9/L+TAm6AO6qPec84g46m8CsfDlumef2ZLnw/z04ZcIpIBMwohBXDRe3e5kV16+3pqHPQdmg0tAnLWNXcAPwBR1+T3ihQDEAUYACJgiXEtXtl/z+XEyZD9Fc4GdfQBveg2U+dUoDbLpozg+m6oJSPzRUUTIZKskvp7SUS79gC9gVuTJKVWvyTtkBrKTojsWIOncbI2V7aDDNpsyQhrzX1KBYHbrStbadfWkAzehpI8imPRpL4o934whFo=";
        assert!(is_zalo_e2ee_ciphertext(outgoing_ct));
        assert!(is_zalo_e2ee_ciphertext(video_ct));
        assert!(!is_zalo_e2ee_ciphertext("Xin chào mọi người nhé!"));
        assert!(!is_zalo_e2ee_ciphertext("https://example.com/some/very/long/path/that/exceeds/48/bytes"));
        assert!(!is_zalo_e2ee_ciphertext("teza-p2p://v1/eyJ2IjoxLCJ0b2tlbiI6ImFiY2RlZjAxMjM0NTY3ODkwMTIzNDU2Nzg5MCJ9"));
        assert!(!is_zalo_e2ee_ciphertext("AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"));

        let ev_pull = WsEvent {
            cmd: CMD_PULL_MSG_1_1,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "msgs": [
                    {
                        "msgId": "sig-text-1",
                        "uidFrom": "456",
                        "idTo": "999",
                        "msgType": "webchat",
                        "content": outgoing_ct,
                        "ts": "1770000100000"
                    },
                    {
                        "msgId": "sig-vid-1",
                        "uidFrom": "999",
                        "idTo": "456",
                        "msgType": "chat.video.msg",
                        "content": {
                            "title": video_ct,
                            "href": "https://cdn.example.invalid/enc.mp4"
                        },
                        "ts": "1770000101000"
                    }
                ]
            }),
        };
        let parsed = parse_ws_event(&ev_pull, "456", "");
        let msgs: Vec<&MessageDto> = parsed
            .iter()
            .filter_map(|a| match a {
                WsParsedAction::Message { msg: m, .. } => Some(m.as_ref()),
                _ => None,
            })
            .collect();
        assert_eq!(msgs.len(), 2);
        for m in msgs {
            assert_eq!(m.msg_type, "chat.e2ee");
            assert_eq!(m.text, E2EE_UNSUPPORTED_PLACEHOLDER);
            assert!(m.attachment_url.is_none());
        }
        assert_eq!(
            format_thread_preview(outgoing_ct, true, "Bạn", false),
            format!("Bạn: {E2EE_UNSUPPORTED_PLACEHOLDER}")
        );
    }

    #[test]
    fn parse_quote_object_falls_back_to_cli_msg_id_and_preserves_both() {
        let zero_global = serde_json::json!({
            "globalMsgId": 0,
            "cliMsgId": "1782286269667",
            "fromD": "An",
            "cliMsgType": 32,
            "msg": ""
        });
        let q1 = parse_quote_object(&zero_global);
        assert_eq!(q1.msg_id, "1782286269667");
        assert_eq!(q1.cli_msg_id, None);

        let both = serde_json::json!({
            "globalMsgId": "790011223344",
            "cliMsgId": "1782286269667",
            "fromD": "An",
            "cliMsgType": 32,
            "msg": ""
        });
        let q2 = parse_quote_object(&both);
        assert_eq!(q2.msg_id, "790011223344");
        assert_eq!(q2.cli_msg_id.as_deref(), Some("1782286269667"));
    }

    #[test]
    fn extract_voip_controls_reads_actions_bucket_and_case_insensitive_voip() {
        let payload = serde_json::json!({
            "data": {
                "actions": [
                    {
                        "act_type": "VOIP",
                        "act": "end_call",
                        "data": { "callId": 888_123 }
                    }
                ]
            }
        });
        let events = extract_voip_controls(&payload);
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].act, "end_call");
        assert_eq!(events[0].call_id(), 888_123);

        let snake_ev = VoipControlEvent {
            act: "end_call".into(),
            data: serde_json::json!({
                "id": 9_999_999,
                "call_id": "777456"
            }),
        };
        assert_eq!(snake_ev.call_id(), 777_456);

        let params_ev = VoipControlEvent {
            act: "end_call".into(),
            data: serde_json::json!({
                "id": 9_999_999,
                "params": r#"{"callId": 666789}"#
            }),
        };
        assert_eq!(params_ev.call_id(), 666_789);
    }

    #[test]
    fn parse_ws_event_preserves_is_group_flag_for_group_and_mixed_frames() {
        let ev_group_push = WsEvent {
            cmd: CMD_PUSH_MSG_GROUP,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "groupMsgs": [
                        {
                            "msgId": "gm-9001",
                            "uidFrom": "111222333",
                            "idTo": "5395913642515349161",
                            "dName": "Nguyễn Văn A",
                            "content": "Tin mới trong nhóm vừa xóa",
                            "msgType": "webchat",
                            "ts": 1_798_000_001_000_i64
                        }
                    ]
                }
            }),
        };
        let grp_actions = parse_ws_event(&ev_group_push, "456", "");
        assert_eq!(grp_actions.len(), 1);
        match &grp_actions[0] {
            WsParsedAction::Message { msg, is_group } => {
                assert!(*is_group);
                assert_eq!(msg.thread_id, "5395913642515349161");
                assert_eq!(msg.sender_id, "111222333");
                assert_eq!(msg.sender_name, "Nguyễn Văn A");
            }
            other => panic!("expected group message action, got {other:?}"),
        }

        let ev_mixed_get = WsEvent {
            cmd: CMD_GET_MSG,
            sub_cmd: 0,
            version: 1,
            payload: json!({
                "data": {
                    "msgs": [
                        {
                            "msgId": "dm-9002",
                            "uidFrom": "111222333",
                            "idTo": "456",
                            "dName": "Nguyễn Văn A",
                            "content": "Tin riêng 1-1",
                            "msgType": "webchat",
                            "ts": 1_798_000_002_000_i64
                        }
                    ],
                    "groupMsgs": [
                        {
                            "msgId": "gm-9003",
                            "uidFrom": "111222333",
                            "idTo": "5395913642515349161",
                            "dName": "Nguyễn Văn A",
                            "content": "Tin nhóm từ CMD_GET_MSG",
                            "msgType": "webchat",
                            "ts": 1_798_000_003_000_i64
                        }
                    ]
                }
            }),
        };
        let mixed_actions = parse_ws_event(&ev_mixed_get, "456", "");
        assert_eq!(mixed_actions.len(), 2);
        assert!(matches!(
            &mixed_actions[0],
            WsParsedAction::Message { msg, is_group: false }
                if msg.msg_id == "dm-9002" && msg.thread_id == "111222333"
        ));
        assert!(matches!(
            &mixed_actions[1],
            WsParsedAction::Message { msg, is_group: true }
                if msg.msg_id == "gm-9003" && msg.thread_id == "5395913642515349161"
        ));
    }
}
