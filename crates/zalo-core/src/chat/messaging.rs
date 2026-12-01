//! Sending text, quote replies, reactions, recalls, local deletes, and image/file attachments.

use std::collections::HashMap;
use std::io::SeekFrom;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use anyhow::Result;
use md5::{Digest, Md5};
use serde_json::{json, Map, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncSeek, AsyncSeekExt};
use tokio::sync::oneshot;

use crate::chat::parser::{clean_group_id, normalize_media_url, pick_str, sticker_image_url};
use crate::chat::{MessageDto, QuoteRef, ThreadKind};
use crate::session::{Session, SessionError, ShareFileLimits};

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct StickerItem {
    pub id: u64,
    pub cate_id: u64,
    pub sticker_type: u64,
    pub url: String,
    #[serde(default)]
    pub category: String,
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct GifItem {
    pub id: String,
    pub url: String,
    pub preview_url: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub width: u32,
    #[serde(default)]
    pub height: u32,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub source: String,
}

pub struct SentGifResult {
    pub message: MessageDto,
    pub bytes: Vec<u8>,
    pub file_name: String,
}

pub fn default_stickers() -> Vec<StickerItem> {
    (1_u64..=30)
        .filter_map(|id| {
            sticker_image_url(id, 0).map(|url| StickerItem {
                id,
                cate_id: 0,
                sticker_type: 1,
                url,
                category: "Mặc định".into(),
            })
        })
        .collect()
}

fn json_u64(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
}

fn parse_single_sticker_value(
    it: &Value,
    fallback_id: Option<u64>,
    category: &str,
) -> Option<StickerItem> {
    if let Some(bare_id) = json_u64(it) {
        if bare_id == 0 {
            return None;
        }
        let url = sticker_image_url(bare_id, 0)?;
        return Some(StickerItem {
            id: bare_id,
            cate_id: 0,
            sticker_type: 1,
            url,
            category: category.to_string(),
        });
    }
    if !it.is_object() {
        return None;
    }

    let id = it
        .get("sticker_id")
        .or_else(|| it.get("stickerId"))
        .or_else(|| it.get("sid"))
        .or_else(|| it.get("id"))
        .and_then(json_u64)
        .filter(|&v| v > 0)
        .or_else(|| fallback_id.filter(|&v| v > 0))
        .unwrap_or(0);
    if id == 0 {
        return None;
    }
    let cate_id = it
        .get("cate_id")
        .or_else(|| it.get("cateId"))
        .or_else(|| it.get("cat_id"))
        .or_else(|| it.get("catId"))
        .and_then(json_u64)
        .unwrap_or(0);
    let sticker_type = it
        .get("type")
        .or_else(|| it.get("sticker_type"))
        .or_else(|| it.get("stickerType"))
        .and_then(json_u64)
        .unwrap_or(1);
    let direct_url = pick_str(
        it,
        &[
            "stickerWebpUrl",
            "sticker_webp_url",
            "stickerUrl",
            "sticker_url",
            "url",
        ],
    )
    .and_then(|u| crate::session::normalize_allowed_media_url(&u).ok())
    .map(|u| u.to_string());
    let url = direct_url.or_else(|| sticker_image_url(id, cate_id))?;
    Some(StickerItem {
        id,
        cate_id,
        sticker_type,
        url,
        category: category.to_string(),
    })
}

pub fn parse_sticker_response_items(dec: &Value, category: &str) -> Vec<StickerItem> {
    let data_owned: Option<Value> = match dec.get("data") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s.trim()).ok(),
        Some(v) => Some(v.clone()),
        None => Some(dec.clone()),
    };
    let Some(data_node) = data_owned else {
        return Vec::new();
    };

    let mut raw_items: Vec<Value> = Vec::new();
    if let Some(arr) = data_node.as_array() {
        raw_items.extend(arr.iter().cloned());
    } else {
        for key in [
            "sugg_sticker",
            "sugg_sticker_v2",
            "suggSticker",
            "suggStickers",
            "stickers",
            "stickerList",
            "items",
            "list",
        ] {
            if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
                raw_items.extend(arr.iter().cloned());
            }
        }
        for cate_key in ["cateList", "cate_list"] {
            if let Some(cates) = data_node.get(cate_key).and_then(Value::as_array) {
                for cat in cates {
                    for key in ["stickers", "items", "list"] {
                        if let Some(arr) = cat.get(key).and_then(Value::as_array) {
                            raw_items.extend(arr.iter().cloned());
                        }
                    }
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for it in raw_items {
        let Some(item) = parse_single_sticker_value(&it, None, category) else {
            continue;
        };
        if !seen.insert(item.id) {
            continue;
        }
        out.push(item);
    }
    out
}

pub fn parse_sticker_detail_item(
    dec: &Value,
    fallback_id: u64,
    category: &str,
) -> Option<StickerItem> {
    let data_owned: Value = match dec.get("data") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s.trim()).ok()?,
        Some(v) => v.clone(),
        None => dec.clone(),
    };
    let node = if let Some(arr) = data_owned.as_array() {
        arr.first()?.clone()
    } else {
        data_owned
    };
    let fallback = (fallback_id > 0).then_some(fallback_id);
    parse_single_sticker_value(&node, fallback, category)
}

async fn fetch_sticker_detail(
    session: &Session,
    sticker_id: u64,
    category: &str,
) -> Option<StickerItem> {
    let base = session.domains.sticker.trim_end_matches('/');
    if base.is_empty() || sticker_id == 0 {
        return None;
    }
    let body = obj(&[("sid", json!(sticker_id))]);
    let params = session.encoded_params(&body).ok()?;
    let url = format!(
        "{base}/api/message/sticker/sticker_detail?{}&params={params}",
        session.common_params()
    );
    let raw = tokio::time::timeout(std::time::Duration::from_secs(2), session.get_json(&url))
        .await
        .ok()?
        .ok()?;
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    parse_sticker_detail_item(&dec, sticker_id, category)
}

async fn hydrate_missing_sticker_details(
    session: &Session,
    mut items: Vec<StickerItem>,
    max_hydrate: usize,
) -> Vec<StickerItem> {
    let indices: Vec<(usize, u64, String)> = items
        .iter()
        .enumerate()
        .filter(|(_, it)| it.cate_id == 0 && it.id > 30)
        .take(max_hydrate)
        .map(|(idx, it)| (idx, it.id, it.category.clone()))
        .collect();
    if indices.is_empty() {
        return items;
    }
    let mut set = tokio::task::JoinSet::new();
    for (idx, sid, cat) in indices {
        let sess_c = session.clone_shallow();
        set.spawn(async move { (idx, fetch_sticker_detail(&sess_c, sid, &cat).await) });
    }
    while let Some(res) = set.join_next().await {
        if let Ok((idx, Some(hydrated))) = res {
            if let Some(slot) = items.get_mut(idx) {
                if hydrated.cate_id > 0 {
                    slot.cate_id = hydrated.cate_id;
                }
                if hydrated.sticker_type > 0 {
                    slot.sticker_type = hydrated.sticker_type;
                }
                if crate::session::is_allowed_media_url(&hydrated.url) {
                    slot.url = hydrated.url;
                }
            }
        }
    }
    items
}

fn strip_vietnamese_diacritics(input: &str) -> String {
    input
        .chars()
        .map(|c| match c {
            'à' | 'á' | 'ạ' | 'ả' | 'ã' | 'â' | 'ầ' | 'ấ' | 'ậ' | 'ẩ' | 'ẫ' | 'ă' | 'ằ' | 'ắ'
            | 'ặ' | 'ẳ' | 'ẵ' => 'a',
            'è' | 'é' | 'ẹ' | 'ẻ' | 'ẽ' | 'ê' | 'ề' | 'ế' | 'ệ' | 'ể' | 'ễ' => 'e',
            'ì' | 'í' | 'ị' | 'ỉ' | 'ĩ' => 'i',
            'ò' | 'ó' | 'ọ' | 'ỏ' | 'õ' | 'ô' | 'ồ' | 'ố' | 'ộ' | 'ổ' | 'ỗ' | 'ơ' | 'ờ' | 'ớ'
            | 'ợ' | 'ở' | 'ỡ' => 'o',
            'ù' | 'ú' | 'ụ' | 'ủ' | 'ũ' | 'ư' | 'ừ' | 'ứ' | 'ự' | 'ử' | 'ữ' => 'u',
            'ỳ' | 'ý' | 'ỵ' | 'ỷ' | 'ỹ' => 'y',
            'đ' => 'd',
            'À' | 'Á' | 'Ạ' | 'Ả' | 'Ã' | 'Â' | 'Ầ' | 'Ấ' | 'Ậ' | 'Ẩ' | 'Ẫ' | 'Ă' | 'Ằ' | 'Ắ'
            | 'Ặ' | 'Ẳ' | 'Ẵ' => 'a',
            'È' | 'É' | 'Ẹ' | 'Ẻ' | 'Ẽ' | 'Ê' | 'Ề' | 'Ế' | 'Ệ' | 'Ể' | 'Ễ' => 'e',
            'Ì' | 'Í' | 'Ị' | 'Ỉ' | 'Ĩ' => 'i',
            'Ò' | 'Ó' | 'Ọ' | 'Ỏ' | 'Õ' | 'Ô' | 'Ồ' | 'Ố' | 'Ộ' | 'Ổ' | 'Ỗ' | 'Ơ' | 'Ờ' | 'Ớ'
            | 'Ợ' | 'Ở' | 'Ỡ' => 'o',
            'Ù' | 'Ú' | 'Ụ' | 'Ủ' | 'Ũ' | 'Ư' | 'Ừ' | 'Ứ' | 'Ự' | 'Ử' | 'Ữ' => 'u',
            'Ỳ' | 'Ý' | 'Ỵ' | 'Ỷ' | 'Ỹ' => 'y',
            'Đ' => 'd',
            other => other,
        })
        .collect()
}

/// Produce ordered fallback suggestion keywords for Vietnamese/Korean/English shorthand
/// when the literal typed phrase returns no sticker suggestions.
pub fn canonical_sticker_fallback_keywords(keyword: &str) -> Vec<String> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let lower = trimmed.to_lowercase();
    let folded = strip_vietnamese_diacritics(&lower);

    let mut out: Vec<String> = Vec::new();
    let mut push_unique = |cand: &str| {
        let c = cand.trim();
        if !c.is_empty() && !c.eq_ignore_ascii_case(trimmed) && !out.iter().any(|x| x == c) {
            out.push(c.to_string());
        }
    };

    let mapped: Option<&[&str]> = match folded.as_str() {
        "tks" | "tk" | "ty" | "thx" | "cam on" | "camon" | "thank" | "thank you" | "감사"
        | "감사합니다" | "감사해요" | "고마워" | "고마워요" | "ㄱㅅ" => Some(&["thanks", "cảm ơn"]),
        "hihi" | "hehe" | "kaka" | "kkk" | "haha" | "hahaha" | "cuoi" | "lol" | "lmao"
        | "ㅋㅋ" | "ㅋㅋㅋ" | "ㅎㅎ" | "ㅎㅎㅎ" => Some(&["haha"]),
        "okie" | "oke" | "okela" | "oki" | "ok" | "duoc" | "dc" | "đc" | "알겠어"
        | "알겠습니다" | "오케이" | "ㅇㅋ" | "네" => Some(&["ok"]),
        "chao" | "xin chao" | "alo" | "helo" | "hello" | "hey" | "hi" | "안녕"
        | "안녕하세요" | "하이" | "ㅎㅇ" => Some(&["hi", "chào"]),
        "yeu" | "iu" | "thuong" | "tim" | "love" | "사랑" | "사랑해" | "좋아" | "좋아해" => {
            Some(&["love", "yêu"])
        }
        "buon" | "bun" | "khoc" | "huhu" | "sad" | "cry" | "ㅠㅠ" | "ㅜㅜ" | "슬퍼"
        | "울어" => Some(&["cry", "buồn"]),
        "gian" | "tuc" | "cay" | "angry" | "화나" | "짜증" => Some(&["angry", "giận"]),
        "ngu" | "ngu ngon" | "g9" | "gn" | "good night" | "sleep" | "잘자" | "굿나잇"
        | "졸려" => Some(&["sleep", "ngủ ngon"]),
        "tam biet" | "pp" | "bai" | "bye" | "goodbye" | "바이" | "잘가" | "안녕히" => {
            Some(&["bye", "tạm biệt"])
        }
        "chuc mung" | "cmsn" | "hpbd" | "vui" | "tuyet" | "happy" | "축하" | "축하해"
        | "행복" => Some(&["happy", "chúc mừng"]),
        "xin loi" | "sr" | "xl" | "sorry" | "미안" | "미안해" | "죄송" | "죄송합니다" => {
            Some(&["sorry", "xin lỗi"])
        }
        "de thuong" | "xinh" | "cute" | "귀여워" | "귀엽" => Some(&["cute"]),
        "doi" | "an" | "eat" | "배고파" | "밥" => Some(&["eat", "đói"]),
        "met" | "chan" | "tired" | "피곤" | "피곤해" => Some(&["tired", "mệt"]),
        _ => None,
    };

    if let Some(cands) = mapped {
        for cand in cands {
            push_unique(cand);
        }
    }
    if folded != lower {
        push_unique(&folded);
    }
    out
}

async fn fetch_sticker_suggest(
    session: &Session,
    keyword: &str,
    category: &str,
    hydrate_limit: usize,
) -> Vec<StickerItem> {
    let base = session.domains.sticker.trim_end_matches('/');
    if base.is_empty() {
        return Vec::new();
    }

    // Primary endpoint: modern Zalo Web sticker suggest endpoint (`/suggest/stickers`)
    let primary_body = obj(&[
        ("keyword", json!(keyword)),
        ("gif", json!(1)),
        ("guggy", json!(0)),
        ("imei", json!(session.imei)),
    ]);
    if let Ok(params) = session.encoded_params(&primary_body) {
        let url = format!(
            "{base}/api/message/sticker/suggest/stickers?{}&params={params}",
            session.common_params()
        );
        if let Ok(Ok(raw)) =
            tokio::time::timeout(std::time::Duration::from_secs(4), session.get_json(&url)).await
        {
            let dec = session.maybe_decrypt(raw, session.session_key_bytes());
            let items = parse_sticker_response_items(&dec, category);
            if !items.is_empty() {
                return hydrate_missing_sticker_details(session, items, hydrate_limit).await;
            }
        }
    }

    // Legacy fallback endpoint (`/suggest`)
    let body = obj(&[("keyword", json!(keyword)), ("imei", json!(session.imei))]);
    let Ok(params) = session.encoded_params(&body) else {
        return Vec::new();
    };
    let url = format!(
        "{base}/api/message/sticker/suggest?{}&params={params}",
        session.common_params()
    );
    let Ok(Ok(raw)) =
        tokio::time::timeout(std::time::Duration::from_secs(3), session.get_json(&url)).await
    else {
        return Vec::new();
    };
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    let items = parse_sticker_response_items(&dec, category);
    hydrate_missing_sticker_details(session, items, hydrate_limit).await
}

pub async fn list_stickers(session: &Session, recent: Vec<StickerItem>) -> Result<Vec<StickerItem>> {
    let mut out = Vec::new();
    let mut seen: std::collections::HashSet<u64> = std::collections::HashSet::new();
    for mut s in recent {
        if s.id > 0 && seen.insert(s.id) {
            if s.category.is_empty() {
                s.category = "Gần đây".into();
            }
            out.push(s);
        }
    }

    if session.is_authenticated() {
        let keywords = [
            "", "haha", "hi", "love", "ok", "cry", "thanks", "angry", "happy", "cute", "bye",
            "good",
        ];
        let mut set = tokio::task::JoinSet::new();
        for kw in keywords {
            let sess_c = session.clone_shallow();
            let kw_s = kw.to_string();
            set.spawn(async move { fetch_sticker_suggest(&sess_c, &kw_s, "Gợi ý", 4).await });
        }
        while let Some(res) = set.join_next().await {
            if let Ok(items) = res {
                for s in items {
                    if seen.insert(s.id) {
                        out.push(s);
                    }
                }
            }
        }
    }

    for s in default_stickers() {
        if seen.insert(s.id) {
            out.push(s);
        }
    }
    Ok(out)
}

pub async fn search_stickers(session: &Session, keyword: &str) -> Result<Vec<StickerItem>> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() {
        return list_stickers(session, Vec::new()).await;
    }
    if !session.is_authenticated() {
        return Ok(Vec::new());
    }
    let primary = fetch_sticker_suggest(session, trimmed, "Tìm kiếm", 12).await;
    if !primary.is_empty() {
        return Ok(primary);
    }
    for fallback in canonical_sticker_fallback_keywords(trimmed).into_iter().take(2) {
        let items = fetch_sticker_suggest(session, &fallback, "Tìm kiếm", 12).await;
        if !items.is_empty() {
            return Ok(items);
        }
    }
    Ok(Vec::new())
}

/// Fast real-time sticker suggestion query while typing in the composer.
pub async fn suggest_stickers(
    session: &Session,
    keyword: &str,
    limit: usize,
) -> Result<Vec<StickerItem>> {
    let trimmed = keyword.trim();
    let max_items = limit.clamp(1, 24);
    if trimmed.is_empty() || trimmed.chars().count() > 32 || !session.is_authenticated() {
        return Ok(Vec::new());
    }
    let mut items = fetch_sticker_suggest(session, trimmed, "Gợi ý", max_items.min(12)).await;
    if items.is_empty() {
        for fallback in canonical_sticker_fallback_keywords(trimmed).into_iter().take(2) {
            items = fetch_sticker_suggest(session, &fallback, "Gợi ý", max_items.min(12)).await;
            if !items.is_empty() {
                break;
            }
        }
    }
    items.truncate(max_items);
    Ok(items)
}

pub async fn send_sticker(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    sticker_id: u64,
    cate_id: u64,
    sticker_type: u64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let (url, body) = if is_group {
        let grid = clean_group_id(thread_id);
        let body = obj(&[
            ("grid", json!(grid)),
            ("stickerId", json!(sticker_id)),
            ("cateId", json!(cate_id)),
            ("type", json!(sticker_type)),
            ("clientId", json!(client_id)),
            ("imei", json!(session.imei)),
            ("zsource", json!(101)),
        ]);
        let url = format!(
            "{}/api/group/sticker?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        );
        (url, body)
    } else {
        let host = resolve_chat_host(session);
        let body = obj(&[
            ("toid", json!(thread_id)),
            ("stickerId", json!(sticker_id)),
            ("cateId", json!(cate_id)),
            ("type", json!(sticker_type)),
            ("clientId", json!(client_id)),
            ("imei", json!(session.imei)),
            ("zsource", json!(101)),
        ]);
        let url = format!("{host}/api/message/sticker?{}", session.common_params());
        (url, body)
    };

    let params = session.encoded_params(&body)?;
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    check_error_code(&dec)?;

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: "[Nhãn dán]".into(),
        msg_type: "chat.sticker".into(),
        ts: client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: sticker_image_url(sticker_id, cate_id),
        attachment_name: Some(format!("sticker_{cate_id}_{sticker_id}.png")),
    })
}

fn parse_qr_url_from_response(resp: &Value, user_id: &str) -> String {
    let data = resp.get("data").unwrap_or(resp);
    let data_obj = match data {
        Value::String(s) => serde_json::from_str::<Value>(s).ok(),
        other => Some(other.clone()),
    };
    let Some(obj) = data_obj.as_ref().and_then(Value::as_object) else {
        return String::new();
    };
    if let Some(raw) = obj.get(user_id).and_then(Value::as_str) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    for val in obj.values() {
        if let Some(raw) = val.as_str() {
            let trimmed = raw.trim();
            if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
                return trimmed.to_string();
            }
        }
    }
    String::new()
}

fn build_contact_card_msg_info(
    contact_uid: &str,
    qr_code_url: &str,
    phone_number: Option<&str>,
) -> Value {
    let mut info = Map::new();
    info.insert("contactUid".into(), json!(contact_uid));
    info.insert("qrCodeUrl".into(), json!(qr_code_url));
    if let Some(phone) = phone_number.map(str::trim).filter(|s| !s.is_empty()) {
        info.insert("phone".into(), json!(phone));
    }
    Value::Object(info)
}

async fn fetch_user_qr_url(session: &Session, contact_uid: &str) -> Result<String> {
    let body = obj(&[("fids", json!([contact_uid]))]);
    let params = session.encoded_params(&body)?;
    let mut hosts = session.domains.candidates("friend");
    if hosts.is_empty() && !session.domains.friend.is_empty() {
        hosts.push(session.domains.friend.clone());
    }
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/api/friend/mget-qr?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                check_error_code(&dec)?;
                return Ok(parse_qr_url_from_response(&dec, contact_uid));
            }
            Err(e) => {
                if e.downcast_ref::<SessionError>().is_some() {
                    return Err(e);
                }
                last_err = Some(e);
            }
        }
    }
    if let Some(err) = last_err {
        return Err(err);
    }
    Ok(String::new())
}

/// Send a native Zalo Contact Card ("Danh thiếp", `msgType = 6`) via `mget-qr` + `/api/{message,group}/forward`.
pub async fn send_contact_card(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    contact_user_id: &str,
    display_name: &str,
    avatar: &str,
    phone_number: Option<&str>,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_contact_uid = contact_user_id
        .trim()
        .split('_')
        .next()
        .unwrap_or(contact_user_id.trim())
        .trim();
    if clean_contact_uid.is_empty() {
        anyhow::bail!("UID danh thiếp không hợp lệ");
    }

    let qr_code_url = match fetch_user_qr_url(session, clean_contact_uid).await {
        Ok(url) => url,
        Err(e) if e.downcast_ref::<SessionError>().is_some() => return Err(e),
        Err(e) => {
            eprintln!("[litechat][card] mget-qr warning for {clean_contact_uid}: {e}");
            String::new()
        }
    };

    let client_id = next_client_id();
    let clean_phone = phone_number.map(str::trim).filter(|s| !s.is_empty());
    let msg_info = build_contact_card_msg_info(clean_contact_uid, &qr_code_url, clean_phone);
    let msg_info_str = serde_json::to_string(&msg_info)?;

    let is_group = kind == ThreadKind::Group;
    let mut body_map = Map::new();
    body_map.insert("ttl".into(), json!(0));
    body_map.insert("msgType".into(), json!(6));
    body_map.insert("clientId".into(), json!(client_id.to_string()));
    body_map.insert("msgInfo".into(), json!(msg_info_str));
    if is_group {
        body_map.insert("visibility".into(), json!(0));
        body_map.insert("grid".into(), json!(clean_group_id(thread_id)));
    } else {
        body_map.insert("toId".into(), json!(thread_id));
        body_map.insert("imei".into(), json!(session.imei));
    }
    let body = Value::Object(body_map);
    let params = session.encoded_params(&body)?;

    let hosts = file_candidate_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Không có máy chủ gửi danh thiếp khả dụng");
    }
    let endpoint_path = if is_group {
        "api/group/forward"
    } else {
        "api/message/forward"
    };

    let mut dec_opt: Option<Value> = None;
    let mut last_err: Option<anyhow::Error> = None;
    for host in hosts {
        let url = format!(
            "{}/{endpoint_path}?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                match check_error_code(&dec) {
                    Ok(()) => {
                        dec_opt = Some(dec);
                        break;
                    }
                    Err(e) => {
                        if e.downcast_ref::<SessionError>().is_some() {
                            return Err(e);
                        }
                        last_err = Some(e);
                    }
                }
            }
            Err(e) => {
                if e.downcast_ref::<SessionError>().is_some() {
                    return Err(e);
                }
                last_err = Some(e);
            }
        }
    }
    let dec = match dec_opt {
        Some(v) => v,
        None => {
            return Err(
                last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể gửi danh thiếp qua Zalo"))
            );
        }
    };

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());

    let clean_name = display_name.trim();
    let meta = json!({
        "userId": clean_contact_uid,
        "displayName": clean_name,
        "avatar": avatar.trim(),
        "phone": clean_phone.unwrap_or(""),
        "qrCodeUrl": qr_code_url,
    });
    let text = if clean_name.is_empty() {
        "[Danh thiếp]".to_string()
    } else {
        format!("Danh thiếp: {clean_name}")
    };

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text,
        msg_type: "chat.card".into(),
        ts: client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!("teza-card:{meta}")),
    })
}

fn json_u32(v: &Value) -> Option<u32> {
    v.as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u32>().ok()))
}

fn pick_allowed_gif_url(node: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(raw) = node.get(*key).and_then(Value::as_str) {
            if let Ok(u) = crate::session::normalize_allowed_gif_url(raw) {
                return Some(u.to_string());
            }
        }
    }
    None
}

fn parse_single_gif_value(it: &Value, category: &str, fallback_idx: usize) -> Option<GifItem> {
    if !it.is_object() {
        return None;
    }

    let nested_gif_url = it
        .get("media_formats")
        .and_then(|mf| {
            mf.get("gif")
                .or_else(|| mf.get("mediumgif"))
                .or_else(|| mf.get("tinygif"))
        })
        .and_then(|g| pick_allowed_gif_url(g, &["url"]))
        .or_else(|| {
            it.get("images")
                .and_then(|imgs| {
                    imgs.get("downsized_medium")
                        .or_else(|| imgs.get("fixed_height"))
                        .or_else(|| imgs.get("original"))
                })
                .and_then(|g| pick_allowed_gif_url(g, &["url"]))
        });

    let nested_preview_url = it
        .get("media_formats")
        .and_then(|mf| {
            mf.get("tinygif")
                .or_else(|| mf.get("nanogif"))
                .or_else(|| mf.get("gif"))
        })
        .and_then(|g| pick_allowed_gif_url(g, &["url"]))
        .or_else(|| {
            it.get("images")
                .and_then(|imgs| {
                    imgs.get("fixed_height_small")
                        .or_else(|| imgs.get("fixed_width_small"))
                        .or_else(|| imgs.get("preview_gif"))
                        .or_else(|| imgs.get("fixed_height"))
                })
                .and_then(|g| pick_allowed_gif_url(g, &["url"]))
        });

    let url = pick_allowed_gif_url(
        it,
        &[
            "gifUrl",
            "gif_url",
            "oriUrl",
            "ori_url",
            "normalUrl",
            "hdUrl",
            "url",
            "href",
            "src",
        ],
    )
    .or(nested_gif_url)?;

    let preview_url = pick_allowed_gif_url(
        it,
        &[
            "thumbUrl",
            "thumb_url",
            "previewUrl",
            "preview_url",
            "tinygif",
            "thumb",
            "thumbnail",
        ],
    )
    .or(nested_preview_url)
    .unwrap_or_else(|| url.clone());

    let id = pick_str(it, &["id", "gifId", "gif_id", "sticker_id", "stickerId"])
        .unwrap_or_else(|| format!("gif-{fallback_idx}-{}", url.len()));
    let title = pick_str(it, &["title", "text", "desc", "description", "content_description", "name"])
        .unwrap_or_default();

    let dim_node = it
        .get("media_formats")
        .and_then(|mf| mf.get("gif").or_else(|| mf.get("tinygif")))
        .or_else(|| it.get("images").and_then(|imgs| imgs.get("fixed_height")))
        .unwrap_or(it);
    let (width, height) = if let Some(dims) = dim_node.get("dims").and_then(Value::as_array) {
        (
            dims.first().and_then(json_u32).unwrap_or(0),
            dims.get(1).and_then(json_u32).unwrap_or(0),
        )
    } else {
        (
            dim_node.get("width").and_then(json_u32).unwrap_or(0),
            dim_node.get("height").and_then(json_u32).unwrap_or(0),
        )
    };

    Some(GifItem {
        id,
        url,
        preview_url,
        title,
        width,
        height,
        category: category.to_string(),
        source: "zalo".to_string(),
    })
}

/// Extract GIF items from Zalo's `/api/message/sticker/suggest/stickers` (`gif=1`) payloads.
pub fn parse_gif_response_items(dec: &Value, category: &str) -> Vec<GifItem> {
    let data_owned: Option<Value> = match dec.get("data") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s.trim()).ok(),
        Some(v) => Some(v.clone()),
        None => Some(dec.clone()),
    };
    let Some(data_node) = data_owned else {
        return Vec::new();
    };

    let mut raw_items: Vec<Value> = Vec::new();
    for key in [
        "sugg_gif",
        "suggGif",
        "sugg_gifs",
        "suggGifs",
        "sugg_guggy",
        "suggGuggy",
        "gifs",
        "gifList",
        "gif_list",
        "giphys",
        "tenor",
        "results",
    ] {
        if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
            raw_items.extend(arr.iter().cloned());
        } else if let Some(obj_node) = data_node.get(key).and_then(Value::as_object) {
            for inner in ["items", "list", "results", "data", "gifs"] {
                if let Some(arr) = obj_node.get(inner).and_then(Value::as_array) {
                    raw_items.extend(arr.iter().cloned());
                }
            }
        }
    }

    // Some Zalo builds include `.gif` entries inside sticker arrays with type=49 or `.gif` URLs.
    for key in ["sugg_sticker", "suggSticker", "stickers", "items", "list"] {
        if let Some(arr) = data_node.get(key).and_then(Value::as_array) {
            for it in arr {
                let is_gif_type = it
                    .get("type")
                    .or_else(|| it.get("msgType"))
                    .and_then(json_u64)
                    == Some(49);
                let has_gif_url = pick_str(it, &["gifUrl", "gif_url", "url", "oriUrl"])
                    .is_some_and(|u| u.to_ascii_lowercase().contains(".gif"));
                if is_gif_type || has_gif_url {
                    raw_items.push(it.clone());
                }
            }
        }
    }

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for (idx, it) in raw_items.into_iter().enumerate() {
        let Some(item) = parse_single_gif_value(&it, category, idx) else {
            continue;
        };
        let key = item.url.to_ascii_lowercase();
        if !seen.insert(key) {
            continue;
        }
        out.push(item);
    }
    out
}

async fn fetch_gif_suggest(session: &Session, keyword: &str, category: &str) -> Vec<GifItem> {
    let base = session.domains.sticker.trim_end_matches('/');
    if base.is_empty() {
        return Vec::new();
    }
    let body = obj(&[
        ("keyword", json!(keyword)),
        ("gif", json!(1)),
        ("guggy", json!(1)),
        ("imei", json!(session.imei)),
    ]);
    let Ok(params) = session.encoded_params(&body) else {
        return Vec::new();
    };
    let url = format!(
        "{base}/api/message/sticker/suggest/stickers?{}&params={params}",
        session.common_params()
    );
    let Ok(Ok(raw)) =
        tokio::time::timeout(std::time::Duration::from_secs(4), session.get_json(&url)).await
    else {
        return Vec::new();
    };
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    parse_gif_response_items(&dec, category)
}

pub async fn list_gifs(session: &Session, recent: Vec<GifItem>) -> Result<Vec<GifItem>> {
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for mut g in recent {
        if g.url.trim().is_empty() {
            continue;
        }
        let key = g.url.trim().to_ascii_lowercase();
        if seen.insert(key) {
            if g.category.is_empty() {
                g.category = "Gần đây".into();
            }
            if g.source.is_empty() {
                g.source = "recent".into();
            }
            out.push(g);
        }
    }

    if session.is_authenticated() {
        let keywords = ["", "haha", "love", "ok", "hi", "thanks", "cute", "cry"];
        let mut set = tokio::task::JoinSet::new();
        for kw in keywords {
            let sess_c = session.clone_shallow();
            let kw_s = kw.to_string();
            set.spawn(async move { fetch_gif_suggest(&sess_c, &kw_s, "Gợi ý").await });
        }
        while let Some(res) = set.join_next().await {
            if let Ok(items) = res {
                for g in items {
                    let key = g.url.to_ascii_lowercase();
                    if seen.insert(key) {
                        out.push(g);
                    }
                }
            }
        }
    }

    Ok(out)
}

pub async fn search_gifs(
    session: &Session,
    keyword: &str,
    recent: Vec<GifItem>,
) -> Result<Vec<GifItem>> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() {
        return list_gifs(session, recent).await;
    }

    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    // First include matching recent GIFs (instant local recall).
    let folded_q = strip_vietnamese_diacritics(&trimmed.to_lowercase());
    for g in recent {
        let haystack = strip_vietnamese_diacritics(&g.title.to_lowercase());
        if !folded_q.is_empty() && haystack.contains(&folded_q) {
            let key = g.url.to_ascii_lowercase();
            if seen.insert(key) {
                out.push(g);
            }
        }
    }

    if !session.is_authenticated() {
        return Ok(out);
    }

    let primary = fetch_gif_suggest(session, trimmed, "Tìm kiếm").await;
    for g in primary {
        let key = g.url.to_ascii_lowercase();
        if seen.insert(key) {
            out.push(g);
        }
    }
    if out.is_empty() {
        for fallback in canonical_sticker_fallback_keywords(trimmed).into_iter().take(2) {
            let items = fetch_gif_suggest(session, &fallback, "Tìm kiếm").await;
            for g in items {
                let key = g.url.to_ascii_lowercase();
                if seen.insert(key) {
                    out.push(g);
                }
            }
            if !out.is_empty() {
                break;
            }
        }
    }

    Ok(out)
}

/// Maximum size accepted when downloading a remote GIF to upload & send (15 MiB).
pub const MAX_REMOTE_GIF_BYTES: usize = 15 * 1024 * 1024;

pub async fn send_gif_from_url_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    gif_url: &str,
    title: &str,
    caption: &str,
    opts: AttachmentSendOptions,
) -> Result<SentGifResult> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let (bytes, ext) = session
        .download_gif_bytes(gif_url, MAX_REMOTE_GIF_BYTES)
        .await?;
    let slug: String = title
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(28)
        .collect();
    let file_name = if slug.is_empty() {
        format!("teza-gif.{ext}")
    } else {
        format!("{slug}.{ext}")
    };
    let mut message = send_attachment_bytes_with_options(
        session,
        thread_id,
        kind,
        &file_name,
        &bytes,
        caption,
        opts,
    )
    .await?;
    message.msg_type = "chat.gif".into();
    if caption.trim().is_empty() {
        message.text = "[Ảnh GIF]".into();
    }
    Ok(SentGifResult {
        message,
        bytes,
        file_name,
    })
}

/// Safe default / in-memory clipboard & raw attachment ceiling (100 MiB).
pub const MAX_ATTACHMENT_BYTES: u64 = 100 * 1024 * 1024;
/// Maximum voice message payload size (25 MiB).
pub const MAX_VOICE_BYTES: u64 = 25 * 1024 * 1024;
/// Distinct error message returned when a user cancels an active file upload.
pub const UPLOAD_CANCELLED_ERR: &str = "Đã hủy tải tệp lên";
const UPLOAD_CHUNK_SIZE: usize = 1_048_576;

pub fn is_upload_cancelled_error(err: &anyhow::Error) -> bool {
    err.to_string().contains(UPLOAD_CANCELLED_ERR)
}

/// Dynamic WS `file_done` wait timeout scaled to file size: `(20 + MB / 25).clamp(20, 120)` secs.
pub fn compute_async_file_done_timeout(total_size_bytes: u64) -> Duration {
    let total_size_mb = total_size_bytes / (1024 * 1024);
    let secs = 20u64.saturating_add(total_size_mb / 25).clamp(20, 120);
    Duration::from_secs(secs)
}

pub fn is_image_extension(file_name: &str) -> bool {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        ext.as_str(),
        "png" | "jpg" | "jpeg" | "jfif" | "webp" | "gif" | "bmp"
    )
}

pub fn mime_from_extension(file_name: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" | "jfif" => "image/jpeg",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "txt" | "log" | "md" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        "zip" => "application/zip",
        "7z" => "application/x-7z-compressed",
        "rar" => "application/vnd.rar",
        "doc" => "application/msword",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "xls" => "application/vnd.ms-excel",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "ppt" => "application/vnd.ms-powerpoint",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        _ => "application/octet-stream",
    }
}

fn is_synthetic_media_placeholder_line(line: &str) -> bool {
    matches!(
        line.trim().to_lowercase().as_str(),
        "[hình ảnh]"
            | "[ảnh gif]"
            | "[video]"
            | "[tin nhắn thoại]"
            | "[nhãn dán]"
            | "[hình ảnh / tệp đính kèm]"
            | "[tập tin]"
    )
}

fn is_file_placeholder_prefix_line(line: &str) -> bool {
    let lower = line.trim().to_lowercase();
    lower == "[tập tin]" || lower.starts_with("[tập tin] ")
}

/// Strips synthetic Teza media/file placeholder text (`"[Hình ảnh]"`, `"[Ảnh GIF]"`,
/// `"[Video]"`, `"[Tin nhắn thoại]"`, `"[Nhãn dán]"`, `"[Hình ảnh / Tệp đính kèm]"`,
/// `"[Tập tin]"`, and `"[Tập tin] <filename>"` prefix lines), returning only the real
/// user-authored caption (empty string when there is no caption).
pub fn extract_forward_caption(
    msg_type: &str,
    text: &str,
    attachment_name: Option<&str>,
) -> String {
    let raw = text.trim();
    if raw.is_empty() {
        return String::new();
    }

    let mt = msg_type.trim().to_ascii_lowercase();
    if matches!(mt.as_str(), "chat.sticker" | "sticker" | "5" | "35" | "36")
        || mt.contains("sticker")
    {
        return String::new();
    }

    let (first_line, rest) = match raw.find('\n') {
        Some(idx) => (raw[..idx].trim(), Some(raw[idx + 1..].trim())),
        None => (raw, None),
    };

    if is_synthetic_media_placeholder_line(first_line)
        || is_file_placeholder_prefix_line(first_line)
    {
        return rest.unwrap_or("").to_string();
    }

    let is_plain_text_msg = matches!(mt.as_str(), "chat.text" | "webchat" | "text" | "1");
    if !is_plain_text_msg {
        if let Some(att) = attachment_name.map(str::trim).filter(|s| {
            !s.is_empty()
                && !s.starts_with("teza-poll:")
                && !s.starts_with("teza-reminder:")
                && !s.starts_with("teza-call:")
        }) {
            if first_line.to_lowercase() == att.to_lowercase() {
                return rest.unwrap_or("").to_string();
            }
        }
    }

    raw.to_string()
}

/// Parses `(cate_id, sticker_id)` from `attachment_name` matching `sticker_{cid}_{sid}.*`
/// (with `sid > 0`), or extracts `eid={sid}` / `/thumb/{sid}.png` from `attachment_url`
/// (with `cate_id = 0` when unknown).
pub fn parse_sticker_ids_from_message(
    attachment_name: Option<&str>,
    attachment_url: Option<&str>,
) -> Option<(i64, i64)> {
    if let Some(name) = attachment_name.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(rest) = name.strip_prefix("sticker_") {
            let stem = rest.split('.').next().unwrap_or(rest);
            let mut parts = stem.split('_');
            if let (Some(cid_s), Some(sid_s)) = (parts.next(), parts.next()) {
                if let (Ok(cid), Ok(sid)) = (cid_s.parse::<i64>(), sid_s.parse::<i64>()) {
                    if cid >= 0 && sid > 0 {
                        return Some((cid, sid));
                    }
                }
            }
        }
    }

    if let Some(url) = attachment_url.map(str::trim).filter(|u| !u.is_empty()) {
        if let Some((_, query)) = url.split_once('?') {
            let query_no_frag = query.split('#').next().unwrap_or(query);
            for pair in query_no_frag.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if k.eq_ignore_ascii_case("eid") {
                        if let Ok(sid) = v.trim().parse::<i64>() {
                            if sid > 0 {
                                return Some((0, sid));
                            }
                        }
                    }
                }
            }
        }
        let path_only = url.split(['?', '#']).next().unwrap_or(url);
        if let Some((_, after_thumb)) = path_only.rsplit_once("/thumb/") {
            if !after_thumb.contains('/') {
                if let Some(stem) = after_thumb.split('.').next() {
                    if let Ok(sid) = stem.trim().parse::<i64>() {
                        if sid > 0 {
                            return Some((0, sid));
                        }
                    }
                }
            }
        }
    }

    None
}

/// Returns `true` when the message represents a real forwardable media/file attachment
/// (`chat.photo`, `chat.gif`, `chat.file`, `share.file`, `file`, `chat.video`,
/// `chat.video.msg`, `chat.voice`, `"2"`, `"3"`, `"4"`, `"19"`, etc.), and `false` for
/// link/card/poll/reminder/call/sticker/text messages whose `attachment_url` or
/// `attachment_name` is only a thumbnail or structured metadata.
pub fn is_forwardable_media_message(
    msg_type: &str,
    attachment_url: Option<&str>,
    attachment_name: Option<&str>,
) -> bool {
    let has_url = attachment_url.map(str::trim).is_some_and(|s| !s.is_empty());
    let clean_name = attachment_name.map(str::trim).filter(|s| !s.is_empty());
    if !has_url && clean_name.is_none() {
        return false;
    }
    if let Some(name) = clean_name {
        if name.starts_with("teza-poll:")
            || name.starts_with("teza-reminder:")
            || name.starts_with("teza-call:")
            || name.starts_with("teza-card:")
        {
            return false;
        }
    }

    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.is_empty()
        || matches!(
            mt.as_str(),
            "chat.text"
                | "webchat"
                | "text"
                | "1"
                | "chat.link"
                | "link"
                | "38"
                | "chat.location"
                | "chat.location.new"
                | "43"
                | "chat.recommended"
                | "chat.card"
                | "chat.ecard"
                | "chat.poll"
                | "group.poll"
                | "poll"
                | "chat.reminder"
                | "reminder"
                | "chat.call"
                | "call"
                | "chat.sticker"
                | "sticker"
                | "5"
                | "35"
                | "36"
        )
        || mt.contains("poll")
        || mt.contains("reminder")
        || mt.contains("call")
        || mt.contains("sticker")
        || mt.contains("undo")
        || mt.starts_with("group.")
    {
        return false;
    }

    matches!(
        mt.as_str(),
        "chat.photo"
            | "photo"
            | "2"
            | "32"
            | "chat.gif"
            | "gif"
            | "49"
            | "chat.file"
            | "share.file"
            | "file"
            | "19"
            | "46"
            | "chat.video"
            | "chat.video.msg"
            | "video"
            | "4"
            | "44"
            | "chat.voice"
            | "voice"
            | "chat.audio"
            | "audio"
            | "3"
            | "31"
            | "chat.doodle"
            | "37"
    ) || mt.contains("photo")
        || mt.contains("gif")
        || mt.contains("file")
        || mt.contains("video")
        || mt.contains("voice")
        || mt.contains("audio")
}

pub fn validate_attachment_size(total_size: u64) -> Result<()> {
    if total_size == 0 {
        anyhow::bail!("Tệp đính kèm rỗng (0 byte)");
    }
    if total_size > MAX_ATTACHMENT_BYTES {
        anyhow::bail!(
            "Tệp quá lớn ({:.1} MB, tối đa {} MB)",
            total_size as f64 / (1024.0 * 1024.0),
            MAX_ATTACHMENT_BYTES / (1024 * 1024)
        );
    }
    Ok(())
}

pub fn validate_attachment_size_with_limits(
    total_size: u64,
    limits: &ShareFileLimits,
) -> Result<()> {
    if total_size == 0 {
        anyhow::bail!("Tệp đính kèm rỗng (0 byte)");
    }
    let max_bytes = limits.max_bytes();
    if total_size > max_bytes {
        let max_mb = limits.effective_max_size_mb();
        let limit_label = if max_mb >= 1024 && max_mb.is_multiple_of(1024) {
            format!("{} GB", max_mb / 1024)
        } else {
            format!("{max_mb} MB")
        };
        anyhow::bail!(
            "Tệp quá lớn ({:.1} MB, tối đa {limit_label})",
            total_size as f64 / (1024.0 * 1024.0),
        );
    }
    Ok(())
}

pub fn validate_attachment_extension(file_name: &str, limits: &ShareFileLimits) -> Result<()> {
    if limits.restricted_ext.is_empty() {
        return Ok(());
    }
    let Some(ext) = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .and_then(ShareFileLimits::normalize_ext)
    else {
        return Ok(());
    };
    let is_restricted = limits
        .restricted_ext
        .iter()
        .filter_map(|raw| ShareFileLimits::normalize_ext(raw))
        .any(|blocked| blocked == ext);
    if is_restricted {
        anyhow::bail!(
            "Zalo không hỗ trợ gửi trực tiếp tệp định dạng .{ext}. Vui lòng nén tệp thành .zip trước khi gửi."
        );
    }
    Ok(())
}

pub fn validate_voice_bytes(bytes: &[u8]) -> Result<()> {
    if bytes.is_empty() {
        anyhow::bail!("Dữ liệu tin nhắn thoại trống");
    }
    if (bytes.len() as u64) > MAX_VOICE_BYTES {
        anyhow::bail!(
            "Tin nhắn thoại quá lớn ({:.1} MB, tối đa {} MB)",
            bytes.len() as f64 / (1024.0 * 1024.0),
            MAX_VOICE_BYTES / (1024 * 1024)
        );
    }
    Ok(())
}

fn obj(pairs: &[(&str, Value)]) -> Value {
    let mut m = Map::new();
    for (k, v) in pairs {
        m.insert((*k).to_string(), v.clone());
    }
    Value::Object(m)
}

pub fn next_client_id() -> u64 {
    static LAST_ID: AtomicU64 = AtomicU64::new(0);
    let now = chrono::Utc::now().timestamp_millis().max(0) as u64;
    let prev = LAST_ID
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
            Some(now.max(last.saturating_add(1)))
        })
        .unwrap_or_else(|x| x);
    now.max(prev.saturating_add(1))
}

fn resolve_chat_host(session: &Session) -> &str {
    if session.domains.chat.contains("-msg-chat.")
        || session.domains.chat.contains("tt-chat2-wpa")
        || session.domains.chat.is_empty()
    {
        "https://tt-chat3-wpa.api.zaloapp.com"
    } else {
        session.domains.chat.trim_end_matches('/')
    }
}

fn check_error_code(resp: &Value) -> Result<()> {
    if let Some(code) = resp.get("error_code").and_then(Value::as_i64) {
        if crate::session::is_session_expired_code(code) {
            return Err(SessionError::Expired { code }.into());
        }
        if code != 0 {
            let msg = resp
                .get("error_message")
                .and_then(Value::as_str)
                .unwrap_or("Lỗi máy chủ Zalo")
                .to_string();
            return Err(SessionError::Protocol { code, message: msg }.into());
        }
    }
    Ok(())
}

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub struct OutgoingMention {
    pub pos: usize,
    pub len: usize,
    pub uid: String,
    #[serde(rename = "type", default)]
    pub mention_type: u8,
}

const MAX_OUTGOING_MENTIONS: usize = 50;

/// Sanitize and validate UTF-16 mention spans against `text` for Zalo's `mentionInfo` wire format.
///
/// - `pos` and `len` are UTF-16 code-unit offsets into `text`.
/// - `uid == "-1"` denotes `@All` (`type = 1`); individual members must be numeric UIDs (`type = 0`).
/// - Drops empty, out-of-bounds, malformed, or overlapping spans and caps at 50 entries.
pub fn sanitize_outgoing_mentions(text: &str, mentions: &[OutgoingMention]) -> Vec<OutgoingMention> {
    if mentions.is_empty() || text.is_empty() {
        return Vec::new();
    }
    let utf16_len = text.encode_utf16().count();
    let mut valid: Vec<OutgoingMention> = Vec::with_capacity(mentions.len().min(MAX_OUTGOING_MENTIONS));
    for m in mentions {
        let uid = m.uid.trim();
        let is_all = uid == "-1" || uid == "__all__" || uid.eq_ignore_ascii_case("all");
        let clean_uid = if is_all {
            "-1".to_string()
        } else if !uid.is_empty() && uid != "0" && uid.chars().all(|c| c.is_ascii_digit()) {
            uid.to_string()
        } else {
            continue;
        };
        if m.len == 0 || m.pos.saturating_add(m.len) > utf16_len {
            continue;
        }
        valid.push(OutgoingMention {
            pos: m.pos,
            len: m.len,
            uid: clean_uid,
            mention_type: if is_all { 1 } else { 0 },
        });
    }
    valid.sort_by_key(|m| (m.pos, std::cmp::Reverse(m.len)));
    let mut out: Vec<OutgoingMention> = Vec::with_capacity(valid.len().min(MAX_OUTGOING_MENTIONS));
    let mut cursor_end = 0usize;
    for m in valid {
        if m.pos < cursor_end {
            continue;
        }
        cursor_end = m.pos + m.len;
        out.push(m);
        if out.len() >= MAX_OUTGOING_MENTIONS {
            break;
        }
    }
    out
}

pub async fn send_text(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
) -> Result<MessageDto> {
    send_text_with_mentions(session, thread_id, kind, text, &[]).await
}

fn should_fallback_group_mention_endpoint(err: &anyhow::Error) -> bool {
    // Only fall back from `/api/group/mention` to `/api/group/sendmsg` on an explicit
    // server protocol/HTTP rejection — never mask session expiry (`SessionError::Expired`)
    // and never double-send after an ambiguous network/timeout error (`SessionError::Network`
    // or `reqwest::Error`) where the first request may have already landed.
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Protocol { .. } | SessionError::Http { .. })
    )
}

pub async fn send_text_with_mentions(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    mentions: &[OutgoingMention],
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let clean_mentions = if is_group {
        sanitize_outgoing_mentions(text, mentions)
    } else {
        Vec::new()
    };
    let mention_info_json = if !clean_mentions.is_empty() {
        Some(serde_json::to_string(&clean_mentions)?)
    } else {
        None
    };

    let send_once = |url: String, body: Value| async move {
        let params = session.encoded_params(&body)?;
        let raw = session.post_form(&url, format!("params={params}")).await?;
        let dec = session.maybe_decrypt(raw, session.session_key_bytes());
        check_error_code(&dec)?;
        Ok::<Value, anyhow::Error>(dec)
    };

    let (dec, used_client_id) = if is_group {
        let grid = clean_group_id(thread_id);
        let group_host = session.domains.group.trim_end_matches('/');
        if let Some(ref mention_info) = mention_info_json {
            let mention_body = obj(&[
                ("grid", json!(grid)),
                ("message", json!(text)),
                ("mentionInfo", json!(mention_info)),
                ("clientId", json!(client_id)),
                ("visibility", json!(0)),
                ("ttl", json!(0)),
                ("imei", json!(session.imei)),
            ]);
            let mention_url = format!("{group_host}/api/group/mention?{}", session.common_params());
            match send_once(mention_url, mention_body).await {
                Ok(ok) => (ok, client_id),
                Err(first_err) => {
                    if !should_fallback_group_mention_endpoint(&first_err) {
                        return Err(first_err);
                    }
                    // Reuse `client_id` so Zalo server-side deduplication prevents duplicate pings.
                    let fallback_body = obj(&[
                        ("grid", json!(grid)),
                        ("message", json!(text)),
                        ("mentionInfo", json!(mention_info)),
                        ("clientId", json!(client_id)),
                        ("visibility", json!(0)),
                        ("ttl", json!(0)),
                        ("imei", json!(session.imei)),
                    ]);
                    let fallback_url =
                        format!("{group_host}/api/group/sendmsg?{}", session.common_params());
                    (send_once(fallback_url, fallback_body).await?, client_id)
                }
            }
        } else {
            let body = obj(&[
                ("grid", json!(grid)),
                ("message", json!(text)),
                ("clientId", json!(client_id)),
                ("visibility", json!(0)),
                ("ttl", json!(0)),
                ("imei", json!(session.imei)),
            ]);
            let url = format!("{group_host}/api/group/sendmsg?{}", session.common_params());
            (send_once(url, body).await?, client_id)
        }
    } else {
        let host = resolve_chat_host(session);
        let body = obj(&[
            ("toid", json!(thread_id)),
            ("message", json!(text)),
            ("clientId", json!(client_id)),
            ("imei", json!(session.imei)),
            ("ttl", json!(0)),
        ]);
        let url = format!("{host}/api/message/sms?{}", session.common_params());
        (send_once(url, body).await?, client_id)
    };

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| used_client_id.to_string());

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(used_client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: text.to_string(),
        msg_type: "chat.text".into(),
        ts: used_client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
    })
}

pub async fn send_quote(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
) -> Result<MessageDto> {
    send_quote_with_mentions(session, thread_id, kind, text, quoted, &[]).await
}

pub async fn send_quote_with_mentions(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mentions: &[OutgoingMention],
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let clean_mentions = if is_group {
        sanitize_outgoing_mentions(text, mentions)
    } else {
        Vec::new()
    };
    let mention_info_json = if !clean_mentions.is_empty() {
        Some(serde_json::to_string(&clean_mentions)?)
    } else {
        None
    };

    let qmsg_owner = if quoted.is_outgoing {
        session.profile.uid.as_str()
    } else if !quoted.sender_id.is_empty() && quoted.sender_id.chars().all(|c| c.is_ascii_digit()) {
        quoted.sender_id.as_str()
    } else if !is_group {
        thread_id
    } else {
        "0"
    };
    let qmsg_id_num = quoted
        .msg_id
        .parse::<u64>()
        .unwrap_or(client_id.saturating_sub(1000));
    let qmsg_ts = if quoted.ts > 0 {
        quoted.ts as u64
    } else {
        client_id.saturating_sub(1000)
    };
    let qmsg_cli_id = quoted
        .cli_msg_id
        .as_deref()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(qmsg_ts);

    let (url, body) = if is_group {
        let grid = clean_group_id(thread_id);
        let mut fields: Vec<(&str, Value)> = vec![
            ("grid", json!(grid)),
            ("message", json!(text)),
            ("clientId", json!(client_id)),
            ("language", json!("vi")),
            ("qmsgOwner", json!(qmsg_owner)),
            ("qmsgId", json!(qmsg_id_num)),
            ("qmsgCliId", json!(qmsg_cli_id)),
            ("qmsgType", json!(1)),
            ("qmsg", json!(quoted.text)),
            ("qmsgTs", json!(qmsg_ts)),
            ("visibility", json!(0)),
            ("ttl", json!(0)),
            ("imei", json!(session.imei)),
            ("zsource", json!(101)),
        ];
        if let Some(ref mention_info) = mention_info_json {
            fields.push(("mentionInfo", json!(mention_info)));
        }
        let body = obj(&fields);
        let url = format!(
            "{}/api/group/quote?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        );
        (url, body)
    } else {
        let host = resolve_chat_host(session);
        let body = obj(&[
            ("toid", json!(thread_id)),
            ("message", json!(text)),
            ("clientId", json!(client_id)),
            ("qmsgOwner", json!(qmsg_owner)),
            ("qmsgId", json!(qmsg_id_num)),
            ("qmsgCliId", json!(qmsg_cli_id)),
            ("qmsgType", json!(1)),
            ("qmsgTs", json!(qmsg_ts)),
            ("qmsg", json!(quoted.text)),
            ("imei", json!(session.imei)),
            ("ttl", json!(0)),
            ("zsource", json!(101)),
        ]);
        let url = format!("{host}/api/message/quote?{}", session.common_params());
        (url, body)
    };

    let params = session.encoded_params(&body)?;
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    check_error_code(&dec)?;

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: text.to_string(),
        msg_type: "chat.text".into(),
        ts: client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: Some(QuoteRef {
            msg_id: quoted.msg_id.clone(),
            sender_name: quoted.sender_name.clone(),
            snippet: quoted.text.clone(),
        }),
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
    })
}

/// Map message `msg_type` to Zalo's numeric client message type (`getClientMessageType`).
pub fn reaction_client_msg_type(msg_type: &str) -> i32 {
    match msg_type.trim().to_ascii_lowercase().as_str() {
        "webchat" | "chat.text" | "1" => 1,
        "chat.voice" | "voice" | "3" | "31" => 31,
        "chat.photo" | "photo" | "2" | "32" => 32,
        "chat.sticker" | "sticker" | "5" | "36" => 36,
        "chat.doodle" | "37" => 37,
        "chat.recommended" | "chat.link" | "link" | "38" => 38,
        "chat.location" | "chat.location.new" | "43" => 43,
        "chat.video.msg" | "chat.video" | "video" | "4" | "44" => 44,
        "share.file" | "chat.file" | "file" | "19" | "46" => 46,
        "chat.gif" | "gif" | "49" => 49,
        _ => 1,
    }
}

fn known_reaction_code_and_type(trimmed: &str) -> Option<(&'static str, i32)> {
    match trimmed {
        "👍" | "/-strong" => Some(("/-strong", 3)),
        "❤️" | "❤" | "/-heart" => Some(("/-heart", 5)),
        "😆" | ":>" => Some((":>", 0)),
        "😮" | ":o" => Some((":o", 32)),
        "😢" | "😭" | ":-((" => Some((":-((", 2)),
        "😠" | "😡" | ":-h" => Some((":-h", 20)),
        "😘" | ":-*" => Some((":-*", 8)),
        "😂" | ":')" => Some((":')", 7)),
        "💩" | "/-shit" => Some(("/-shit", 66)),
        "🌹" | "/-rose" => Some(("/-rose", 120)),
        "💔" | "/-break" => Some(("/-break", 65)),
        "👎" | "/-weak" => Some(("/-weak", 4)),
        "😍" | ";xx" => Some((";xx", 29)),
        "😕" | ";-/" => Some((";-/", 51)),
        "😉" | ";-)" => Some((";-)", 45)),
        "🥀" | "/-fade" => Some(("/-fade", 121)),
        "☀️" | "☀" | "/-li" => Some(("/-li", 67)),
        "🎂" | "/-bd" => Some(("/-bd", 126)),
        "💣" | "/-bome" => Some(("/-bome", 127)),
        "👌" | "/-ok" => Some(("/-ok", 68)),
        "✌️" | "✌" | "/-v" => Some(("/-v", 69)),
        "🙏" | "/-thanks" => Some(("/-thanks", 70)),
        "_()_" => Some(("_()_", 73)),
        "👊" | "/-punch" => Some(("/-punch", 71)),
        "/-share" => Some(("/-share", 72)),
        "🙅" | "/-no" => Some(("/-no", 131)),
        "/-bad" => Some(("/-bad", 132)),
        "/-loveu" => Some(("/-loveu", 133)),
        "--b" => Some(("--b", 1)),
        ":((" => Some((":((", 16)),
        "x-)" => Some(("x-)", 21)),
        "🤓" | "8-)" => Some(("8-)", 22)),
        "😁" | ";-d" => Some((";-d", 23)),
        "😎" | "b-)" => Some(("b-)", 26)),
        "😐" | ":--|" => Some((":--|", 30)),
        "p-(" => Some(("p-(", 35)),
        "👋" | ":-bye" => Some((":-bye", 36)),
        "😴" | "|-)" => Some(("|-)", 38)),
        ":wipe" => Some((":wipe", 39)),
        ":-dig" => Some((":-dig", 42)),
        "&-(" => Some(("&-(", 44)),
        "👏" | ":handclap" => Some((":handclap", 46)),
        ">-|" => Some((">-|", 47)),
        ":-f" => Some((":-f", 48)),
        ":-l" => Some((":-l", 49)),
        ":-r" => Some((":-r", 50)),
        "🤐" | ";-x" => Some((";-x", 52)),
        ":-o" => Some((":-o", 53)),
        "😳" | ";-s" => Some((";-s", 54)),
        "😨" | ";-a" => Some((";-a", 60)),
        ":-<" => Some((":-<", 61)),
        ":))" => Some((":))", 62)),
        "🤑" | "$-)" => Some(("$-)", 63)),
        "🍺" | "/-beer" => Some(("/-beer", 99)),
        _ => None,
    }
}

pub fn reaction_code_and_type(emoji: &str) -> (&'static str, i32) {
    known_reaction_code_and_type(emoji.trim()).unwrap_or(("/-heart", 5))
}

/// Resolve `(rIcon, rType)` for the Zalo `/api/{message,group}/reaction` wire payload.
/// Removal (`remove == true`) always sends `("", -1)` (`Reactions.NONE` in `zca-js`).
/// Known emojis map to exact `Reactions` shortcodes + `rType`; custom Unicode emojis
/// pass through verbatim with `rType = 75`.
pub fn resolve_reaction_wire(emoji: &str, remove: bool) -> (String, i32) {
    if remove {
        return (String::new(), -1);
    }
    let trimmed = emoji.trim();
    if trimmed.is_empty()
        || matches!(
            trimmed.to_ascii_lowercase().as_str(),
            "/-none" | "/-remove" | "none"
        )
    {
        return (String::new(), -1);
    }
    if let Some((code, r_type)) = known_reaction_code_and_type(trimmed) {
        return (code.to_string(), r_type);
    }
    if !trimmed.is_ascii() {
        return (trimmed.to_string(), 75);
    }
    ("/-heart".to_string(), 5)
}

/// Build the `(endpoint_path, body_json)` for `/api/message/reaction` (DM/Cloud) or
/// `/api/group/reaction` (Group) matching Zalo Web / `zca-js` `addReaction.ts`.
pub fn build_reaction_request_payload(
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    emoji: &str,
    remove: bool,
    imei: &str,
    client_id: u64,
) -> Result<(&'static str, Value)> {
    let raw_mid = msg.msg_id.trim();
    if raw_mid.is_empty() || raw_mid.starts_with("local-") || raw_mid.starts_with("out_") {
        anyhow::bail!("Tin nhắn chưa đồng bộ ID máy chủ, không thể thả cảm xúc");
    }
    let g_msg_id = raw_mid
        .parse::<i64>()
        .ok()
        .filter(|&n| n > 0)
        .ok_or_else(|| anyhow::anyhow!("Mã tin nhắn không hợp lệ để thả cảm xúc"))?;

    let c_msg_id = msg
        .cli_msg_id
        .as_deref()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(if msg.ts > 0 { msg.ts } else { client_id as i64 });

    let wire_msg_type = reaction_client_msg_type(&msg.msg_type);
    let (r_icon, r_type) = resolve_reaction_wire(emoji, remove);

    let inner = json!({
        "rMsg": [{
            "gMsgID": g_msg_id,
            "cMsgID": c_msg_id,
            "msgType": wire_msg_type,
        }],
        "rIcon": r_icon,
        "rType": r_type,
        "source": 6,
    })
    .to_string();
    let react_list = json!([{ "message": inner, "clientId": client_id }]);

    if kind == ThreadKind::Group {
        let grid = clean_group_id(thread_id);
        if grid.is_empty() || grid == "0" {
            anyhow::bail!("Mã nhóm không hợp lệ để thả cảm xúc");
        }
        Ok((
            "/api/group/reaction",
            obj(&[
                ("react_list", react_list),
                ("grid", json!(grid)),
                ("imei", json!(imei)),
            ]),
        ))
    } else {
        let toid = thread_id.trim();
        if toid.is_empty() || toid == "0" {
            anyhow::bail!("Mã hội thoại không hợp lệ để thả cảm xúc");
        }
        Ok((
            "/api/message/reaction",
            obj(&[("react_list", react_list), ("toid", json!(toid))]),
        ))
    }
}

fn reaction_candidate_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    let push_unique = |list: &mut Vec<String>, raw: &str| {
        let trimmed = raw.trim().trim_end_matches('/');
        if !trimmed.is_empty() && !list.iter().any(|h| h.eq_ignore_ascii_case(trimmed)) {
            list.push(trimmed.to_string());
        }
    };
    for candidate in session.domains.candidates("reaction") {
        push_unique(&mut hosts, &candidate);
    }
    if let Some(svc) = crate::endpoints::service("reaction") {
        push_unique(&mut hosts, svc);
    }
    push_unique(&mut hosts, crate::endpoints::REACTION_FALLBACK);
    hosts
}

pub async fn send_reaction(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    emoji: &str,
    remove: bool,
) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let now = next_client_id();
    let (path, body) =
        build_reaction_request_payload(thread_id, kind, msg, emoji, remove, &session.imei, now)?;
    let params = session.encoded_params(&body)?;
    let hosts = reaction_candidate_hosts(session);

    let mut last_err = anyhow::anyhow!("Không có máy chủ phản hồi cho yêu cầu thả cảm xúc");
    for host in &hosts {
        let url = format!("{host}{path}?{}", session.common_params());
        match session.post_form(&url, format!("params={params}")).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                if dec.is_object() {
                    return check_error_code(&dec);
                }
                last_err = anyhow::anyhow!("Phản hồi không hợp lệ từ máy chủ cảm xúc");
            }
            Err(e) => {
                if matches!(e.downcast_ref::<SessionError>(), Some(SessionError::Expired { .. })) {
                    return Err(e);
                }
                last_err = e;
            }
        }
    }
    Err(last_err)
}

pub async fn recall_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let now = next_client_id();
    let cli_id = msg
        .cli_msg_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0")
        .map(str::to_string)
        .unwrap_or_else(|| {
            if msg.ts > 0 {
                msg.ts.to_string()
            } else {
                now.to_string()
            }
        });

    let (url, body) = if kind == ThreadKind::Group {
        let body = obj(&[
            ("msgId", json!(msg.msg_id)),
            ("grid", json!(clean_group_id(thread_id))),
            ("clientId", json!(now)),
            ("visibility", json!(0)),
            ("cliMsgIdUndo", json!(cli_id)),
            ("imei", json!(session.imei)),
        ]);
        let url = format!(
            "{}/api/group/undomsg?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        );
        (url, body)
    } else {
        let host = resolve_chat_host(session);
        let body = obj(&[
            ("msgId", json!(msg.msg_id)),
            ("toid", json!(thread_id)),
            ("clientId", json!(now)),
            ("cliMsgIdUndo", json!(cli_id)),
        ]);
        let url = format!("{host}/api/message/undo?{}", session.common_params());
        (url, body)
    };
    let params = session.encoded_params(&body)?;
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    check_error_code(&dec)
}

async fn read_chunk_exact<R: AsyncRead + Unpin>(reader: &mut R, max_len: usize) -> Result<Vec<u8>> {
    let mut buf = vec![0u8; max_len];
    let mut filled = 0;
    while filled < max_len {
        let n = reader.read(&mut buf[filled..]).await?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    buf.truncate(filled);
    Ok(buf)
}

/// Configuration for end-to-end attachment upload/send retries and file-host rotation.
#[derive(Debug, Clone, Copy)]
pub struct AttachmentSendOptions {
    /// Automatic retries after the initial attempt (e.g. `2` => up to 3 total attempts).
    pub max_retries: usize,
    /// Starting host offset into `file_candidate_hosts(session)` for caller-managed retry rotation.
    pub host_offset: usize,
    /// Allow legacy single-shot photo endpoint fallback on the final attempt for <= 1 MB images.
    pub allow_single_shot_fallback: bool,
}

impl Default for AttachmentSendOptions {
    fn default() -> Self {
        Self {
            max_retries: 2,
            host_offset: 0,
            allow_single_shot_fallback: true,
        }
    }
}

fn file_candidate_hosts(session: &Session) -> Vec<String> {
    let mut hosts = Vec::new();
    let push_unique = |list: &mut Vec<String>, raw: &str| {
        let trimmed = raw.trim().trim_end_matches('/');
        if !trimmed.is_empty() && !list.iter().any(|h| h.eq_ignore_ascii_case(trimmed)) {
            list.push(trimmed.to_string());
        }
    };
    for candidate in session.domains.candidates("file") {
        push_unique(&mut hosts, &candidate);
    }
    push_unique(&mut hosts, &session.domains.file);
    if let Some(svc) = crate::endpoints::service("file") {
        push_unique(&mut hosts, svc);
    }
    push_unique(&mut hosts, "https://tt-files-wpa.chat.zalo.me");
    hosts
}

/// Returns `true` for permanent errors that will not succeed on automatic retry
/// (expired session, missing/invalid local file, size/auth/relay-policy blocks).
pub fn is_non_retryable_attachment_error(err: &anyhow::Error) -> bool {
    if matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Expired { .. })
    ) {
        return true;
    }
    if let Some(io_err) = err.downcast_ref::<std::io::Error>() {
        if matches!(
            io_err.kind(),
            std::io::ErrorKind::NotFound
                | std::io::ErrorKind::PermissionDenied
                | std::io::ErrorKind::InvalidInput
        ) {
            return true;
        }
    }
    if is_upload_cancelled_error(err) {
        return true;
    }
    let lower = err.to_string().to_lowercase();
    [
        "chưa đăng nhập",
        "phiên đăng nhập đã hết hạn",
        "tệp đính kèm rỗng",
        "dữ liệu tệp đính kèm trống",
        "tệp quá lớn",
        "vượt quá giới hạn",
        "đường dẫn không phải tệp",
        "đường dẫn tệp trống",
        "không nằm trong danh sách tệp",
        "không hỗ trợ gửi trực tiếp tệp định dạng",
        "đã hủy tải tệp lên",
        "tin nhắn thoại quá lớn",
        "dữ liệu tin nhắn thoại trống",
        "từ chối upload tới host",
        "từ chối gửi cookie",
        "url không hợp lệ",
        "invalid mime",
        "407",
        "proxy authentication",
        "proxy authorization",
        "not allowed by ruleset",
        "connection not allowed",
    ]
    .iter()
    .any(|needle| lower.contains(needle))
}

struct UploadTarget<'a> {
    file_host: &'a str,
    target: &'a str,
    target_type: i32,
    is_group: bool,
    client_id: u64,
    file_name: &'a str,
    mime: &'a str,
    total_size: u64,
    caption: &'a str,
}

impl<'a> UploadTarget<'a> {
    #[allow(clippy::too_many_arguments)]
    fn new_with_host(
        file_host: &'a str,
        thread_id: &'a str,
        is_group: bool,
        file_name: &'a str,
        mime: &'a str,
        total_size: u64,
        caption: &'a str,
    ) -> Self {
        Self {
            file_host: file_host.trim_end_matches('/'),
            target: if is_group {
                clean_group_id(thread_id)
            } else {
                thread_id
            },
            target_type: if is_group { 11 } else { 2 },
            is_group,
            client_id: next_client_id(),
            file_name,
            mime,
            total_size,
            caption,
        }
    }
}

const ASYNC_FILE_DONE_CACHE_TTL: Duration = Duration::from_secs(90);
const ASYNC_FILE_DONE_CACHE_MAX: usize = 128;

fn is_upload_cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|flag| flag.load(Ordering::Acquire))
}

async fn wait_until_upload_cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Acquire) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

static NEXT_FILE_WAITER_TOKEN: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct AsyncFileDoneRegistry {
    pending: HashMap<String, Vec<(u64, oneshot::Sender<String>)>>,
    recent: HashMap<String, (String, Instant)>,
}

impl AsyncFileDoneRegistry {
    fn prune_expired(&mut self, now: Instant) {
        self.recent.retain(|_, (_, ts)| {
            now.saturating_duration_since(*ts) <= ASYNC_FILE_DONE_CACHE_TTL
        });
        while self.recent.len() > ASYNC_FILE_DONE_CACHE_MAX {
            if let Some(oldest_key) = self
                .recent
                .iter()
                .min_by_key(|(_, (_, ts))| *ts)
                .map(|(k, _)| k.clone())
            {
                self.recent.remove(&oldest_key);
            } else {
                break;
            }
        }
    }

    fn notify(&mut self, file_id: &str, file_url: &str) {
        let fid = file_id.trim();
        let url = file_url.trim();
        if fid.is_empty() || fid == "-1" || fid == "0" || url.is_empty() {
            return;
        }
        let now = Instant::now();
        self.prune_expired(now);
        let mut delivered = false;
        if let Some(waiters) = self.pending.remove(fid) {
            for (_, tx) in waiters {
                if tx.send(url.to_string()).is_ok() {
                    delivered = true;
                }
            }
        }
        if !delivered {
            self.recent.insert(fid.to_string(), (url.to_string(), now));
        }
    }

    fn take_or_register(
        &mut self,
        file_id: &str,
    ) -> std::result::Result<String, (u64, oneshot::Receiver<String>)> {
        let fid = file_id.trim();
        let now = Instant::now();
        self.prune_expired(now);
        if let Some((url, _)) = self.recent.remove(fid) {
            return Ok(url);
        }
        let token = NEXT_FILE_WAITER_TOKEN.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.entry(fid.to_string()).or_default().push((token, tx));
        Err((token, rx))
    }

    fn cancel(&mut self, file_id: &str, token: u64) {
        let fid = file_id.trim();
        if let Some(waiters) = self.pending.get_mut(fid) {
            waiters.retain(|(t, _)| *t != token);
            if waiters.is_empty() {
                self.pending.remove(fid);
            }
        }
    }
}

fn async_file_done_registry() -> &'static Mutex<AsyncFileDoneRegistry> {
    static REGISTRY: OnceLock<Mutex<AsyncFileDoneRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(AsyncFileDoneRegistry::default()))
}

struct PendingFileWaiterGuard {
    file_id: String,
    token: u64,
    active: bool,
}

impl PendingFileWaiterGuard {
    fn new(file_id: String, token: u64) -> Self {
        Self {
            file_id,
            token,
            active: true,
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for PendingFileWaiterGuard {
    fn drop(&mut self) {
        if self.active {
            if let Ok(mut reg) = async_file_done_registry().lock() {
                reg.cancel(&self.file_id, self.token);
            }
        }
    }
}

/// Record a `cmd=601 act_type="file_done"` WebSocket upload completion so an active
/// `asyncfile/upload` -> `asyncfile/msg` flow receives its assembled CDN `fileUrl`.
pub fn notify_async_file_done(file_id: &str, file_url: &str) {
    if let Ok(mut reg) = async_file_done_registry().lock() {
        reg.notify(file_id, file_url);
    }
}

async fn wait_for_async_file_done_cancellable(
    file_id: &str,
    timeout: Duration,
    cancel: Option<&AtomicBool>,
) -> Result<String> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let fid = file_id.trim();
    if fid.is_empty() || fid == "-1" || fid == "0" {
        anyhow::bail!("fileId không hợp lệ khi chờ máy chủ hoàn tất tải tệp");
    }
    let (token, rx) = {
        let mut reg = async_file_done_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        match reg.take_or_register(fid) {
            Ok(url) => return Ok(url),
            Err(pair) => pair,
        }
    };
    let mut guard = PendingFileWaiterGuard::new(fid.to_string(), token);
    let wait_res = if let Some(flag) = cancel {
        tokio::select! {
            biased;
            _ = wait_until_upload_cancelled(flag) => {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            res = tokio::time::timeout(timeout, rx) => res,
        }
    } else {
        tokio::time::timeout(timeout, rx).await
    };
    match wait_res {
        Ok(Ok(url)) if !url.trim().is_empty() => {
            guard.disarm();
            Ok(url)
        }
        Ok(Ok(_)) | Ok(Err(_)) => {
            anyhow::bail!("Không nhận được fileUrl từ máy chủ sau khi tải tệp lên")
        }
        Err(_) => {
            anyhow::bail!(
                "Hết thời gian chờ máy chủ xử lý tệp tải lên (file_done, fileId={fid}). Vui lòng thử lại."
            )
        }
    }
}

#[cfg(test)]
async fn wait_for_async_file_done(file_id: &str, timeout: Duration) -> Result<String> {
    wait_for_async_file_done_cancellable(file_id, timeout, None).await
}

fn is_valid_upload_id(raw: Option<&str>) -> bool {
    raw.map(str::trim)
        .is_some_and(|s| !s.is_empty() && s != "-1" && s != "0")
}

type UploadProgressFn<'a> = &'a (dyn Fn(u64, u64, &str) + Send + Sync);

#[allow(clippy::too_many_arguments)]
async fn stream_chunks_upload<R: AsyncRead + Unpin>(
    session: &Session,
    reader: &mut R,
    ctx: &UploadTarget<'_>,
    upload_ep: &str,
    is_photo: bool,
    chunk_size: usize,
    mut hasher: Option<&mut Md5>,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
) -> Result<Value> {
    let eff_chunk = chunk_size.clamp(
        crate::session::MIN_SHAREFILE_CHUNK_SIZE_BYTES,
        crate::session::MAX_SHAREFILE_CHUNK_SIZE_BYTES,
    );
    let total_chunks = ctx.total_size.div_ceil(eff_chunk as u64).max(1) as usize;
    let mut last_up = Value::Null;
    let mut resolved_up: Option<Value> = None;
    let part_mime = if is_photo {
        ctx.mime
    } else {
        "application/octet-stream"
    };

    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    if let Some(cb) = on_progress {
        cb(0, ctx.total_size, "uploading");
    }

    let mut bytes_sent: u64 = 0;
    for idx in 0..total_chunks {
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        let chunk = read_chunk_exact(reader, eff_chunk).await?;
        if chunk.is_empty() {
            break;
        }
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        if let Some(ref mut h) = hasher {
            h.update(&chunk);
        }

        let mut m = Map::new();
        m.insert("totalChunk".into(), json!(total_chunks));
        m.insert("fileName".into(), json!(ctx.file_name));
        m.insert("clientId".into(), json!(ctx.client_id));
        m.insert("totalSize".into(), json!(ctx.total_size));
        m.insert("imei".into(), json!(session.imei));
        m.insert("isE2EE".into(), json!(0));
        m.insert("jxl".into(), json!(0));
        m.insert("chunkId".into(), json!(idx + 1));
        if ctx.is_group {
            m.insert("grid".into(), json!(ctx.target));
        } else {
            m.insert("toid".into(), json!(ctx.target));
        }
        let params = session.encoded_params(&Value::Object(m))?;
        let url = format!(
            "{}{upload_ep}?{}&params={params}&type={}",
            ctx.file_host,
            session.common_params(),
            ctx.target_type,
        );
        let raw = if let Some(flag) = cancel {
            tokio::select! {
                biased;
                _ = wait_until_upload_cancelled(flag) => {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                res = session.post_multipart(&url, "chunkContent", ctx.file_name, part_mime, &chunk) => res?,
            }
        } else {
            session
                .post_multipart(&url, "chunkContent", ctx.file_name, part_mime, &chunk)
                .await?
        };
        let up = session.maybe_decrypt(raw, session.session_key_bytes());
        check_error_code(&up)?;
        let data_node = up.get("data").unwrap_or(&up);
        let has_resolved_id = is_valid_upload_id(pick_str(data_node, &["fileId"]).as_deref())
            || is_valid_upload_id(pick_str(data_node, &["photoId"]).as_deref());
        if has_resolved_id {
            resolved_up = Some(up.clone());
        }
        last_up = up;
        bytes_sent = bytes_sent
            .saturating_add(chunk.len() as u64)
            .min(ctx.total_size);
        if let Some(cb) = on_progress {
            cb(bytes_sent, ctx.total_size, "uploading");
        }
    }

    Ok(resolved_up.unwrap_or(last_up))
}

#[allow(clippy::too_many_arguments)]
async fn send_photo_reader<R: AsyncRead + AsyncSeek + Unpin>(
    session: &Session,
    thread_id: &str,
    ctx: &UploadTarget<'_>,
    chunk_size: usize,
    allow_single_shot_fallback: bool,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
    reader: &mut R,
) -> Result<MessageDto> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let header_len = ctx.total_size.min(65_536) as usize;
    let header = read_chunk_exact(reader, header_len).await?;
    let (width, height) = detect_image_dimensions(&header).unwrap_or((800, 600));
    reader.seek(SeekFrom::Start(0)).await?;

    let upload_ep = if ctx.is_group {
        "/api/group/photo_original/upload"
    } else {
        "/api/message/photo_original/upload"
    };

    let upload_attempt = stream_chunks_upload(
        session,
        reader,
        ctx,
        upload_ep,
        true,
        chunk_size,
        None,
        cancel,
        on_progress,
    )
    .await;
    let last_up = match upload_attempt {
        Ok(v) => v,
        Err(e) => {
            eprintln!(
                "[teza][photo] upload failed (host={}, size={}, client_id={}): {e}",
                ctx.file_host, ctx.total_size, ctx.client_id
            );
            if is_non_retryable_attachment_error(&e) {
                return Err(e);
            }
            if allow_single_shot_fallback && ctx.total_size <= UPLOAD_CHUNK_SIZE as u64 {
                Value::Null
            } else {
                return Err(e);
            }
        }
    };

    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    if let Some(cb) = on_progress {
        cb(ctx.total_size, ctx.total_size, "finalizing");
    }

    let data_node = last_up.get("data").unwrap_or(&last_up);
    let photo_id = pick_str(data_node, &["photoId", "clientFileId"]);
    let normal_url =
        pick_str(data_node, &["normalUrl", "hdUrl", "oriUrl", "url"]).unwrap_or_default();
    let hd_url = pick_str(data_node, &["hdUrl", "normalUrl", "oriUrl"])
        .unwrap_or_else(|| normal_url.clone());
    let ori_url = pick_str(data_node, &["oriUrl", "hdUrl", "normalUrl"])
        .unwrap_or_else(|| normal_url.clone());
    let thumb_url = pick_str(data_node, &["thumbUrl", "normalUrl", "hdUrl"])
        .unwrap_or_else(|| normal_url.clone());

    let send_dec = if let Some(pid) = photo_id.filter(|_| !normal_url.is_empty()) {
        let send_ep = if ctx.is_group {
            "/api/group/photo_original/send"
        } else {
            "/api/message/photo_original/send"
        };
        let pid_val = pid.parse::<u64>().map(|n| json!(n)).unwrap_or_else(|_| json!(pid));
        let mut send_obj = Map::new();
        send_obj.insert("photoId".into(), pid_val);
        send_obj.insert("clientId".into(), json!(ctx.client_id));
        send_obj.insert("desc".into(), json!(ctx.caption));
        send_obj.insert("width".into(), json!(width));
        send_obj.insert("height".into(), json!(height));
        send_obj.insert("rawUrl".into(), json!(normal_url));
        send_obj.insert("hdUrl".into(), json!(hd_url));
        send_obj.insert("thumbUrl".into(), json!(thumb_url));
        send_obj.insert("oriUrl".into(), json!(ori_url));
        send_obj.insert("normalUrl".into(), json!(normal_url));
        send_obj.insert("hdSize".into(), json!(ctx.total_size));
        send_obj.insert("isHD".into(), json!(1));
        send_obj.insert("hd".into(), json!(1));
        send_obj.insert("isOriginal".into(), json!(1));
        send_obj.insert("zsource".into(), json!(-1));
        send_obj.insert("jcp".into(), json!("{\"convertible\":true}"));
        send_obj.insert("imei".into(), json!(session.imei));
        if ctx.is_group {
            send_obj.insert("grid".into(), json!(ctx.target));
            send_obj.insert("visibility".into(), json!(0));
        } else {
            send_obj.insert("toid".into(), json!(ctx.target));
        }
        let params = session.encoded_params(&Value::Object(send_obj))?;
        let url = format!("{}{send_ep}?{}", ctx.file_host, session.common_params());
        let form_body = format!("params={params}");
        let raw = session
            .post_form_idempotent(&url, form_body.clone())
            .await?;
        let dec = session.maybe_decrypt(raw, session.session_key_bytes());
        match check_error_code(&dec) {
            Ok(()) => dec,
            Err(err) if !is_non_retryable_attachment_error(&err) => {
                // Edge nodes occasionally lag indexing a freshly uploaded photoId; retry the
                // idempotent send once after a short pause without re-uploading bytes.
                eprintln!(
                    "[teza][photo] photo_original/send transient error (host={}, client_id={}): {err}; retrying send once",
                    ctx.file_host, ctx.client_id
                );
                if is_upload_cancelled(cancel) {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                if is_upload_cancelled(cancel) {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                let raw2 = session.post_form_idempotent(&url, form_body).await?;
                let dec2 = session.maybe_decrypt(raw2, session.session_key_bytes());
                check_error_code(&dec2)?;
                dec2
            }
            Err(err) => return Err(err),
        }
    } else if allow_single_shot_fallback && ctx.total_size <= UPLOAD_CHUNK_SIZE as u64 {
        eprintln!(
            "[teza][photo] falling back to single-shot photo upload (host={}, size={}, client_id={})",
            ctx.file_host, ctx.total_size, ctx.client_id
        );
        reader.seek(SeekFrom::Start(0)).await?;
        let small_bytes = read_chunk_exact(reader, ctx.total_size as usize).await?;
        let single_ep = if ctx.is_group {
            "/api/group/sendpt"
        } else {
            "/api/message/photo"
        };
        let mut body_obj = Map::new();
        body_obj.insert("clientId".into(), json!(ctx.client_id));
        body_obj.insert("desc".into(), json!(ctx.caption));
        body_obj.insert("width".into(), json!(width));
        body_obj.insert("height".into(), json!(height));
        body_obj.insert("imei".into(), json!(session.imei));
        if ctx.is_group {
            body_obj.insert("grid".into(), json!(ctx.target));
            body_obj.insert("visibility".into(), json!(0));
        } else {
            body_obj.insert("toid".into(), json!(ctx.target));
        }
        let params = session.encoded_params(&Value::Object(body_obj))?;
        let url = format!(
            "{}{single_ep}?{}&params={params}&type={}",
            ctx.file_host,
            session.common_params(),
            ctx.target_type,
        );
        let raw = session
            .post_multipart(&url, "fileContent", ctx.file_name, ctx.mime, &small_bytes)
            .await?;
        let dec = session.maybe_decrypt(raw, session.session_key_bytes());
        check_error_code(&dec)?;
        dec
    } else {
        anyhow::bail!("Upload ảnh không trả về photoId/URL hợp lệ");
    };

    let send_data = send_dec.get("data").unwrap_or(&send_dec);
    let msg_id = pick_str(send_data, &["msgId", "globalMsgId"])
        .unwrap_or_else(|| ctx.client_id.to_string());
    let raw_final_url = if !ori_url.is_empty() {
        ori_url
    } else if !hd_url.is_empty() {
        hd_url
    } else if !normal_url.is_empty() {
        normal_url
    } else {
        pick_str(send_data, &["oriUrl", "hdUrl", "normalUrl", "url", "href"]).unwrap_or_default()
    };
    let final_url = normalize_media_url(&raw_final_url);

    let is_gif = ctx.mime == "image/gif";
    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(ctx.client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: if ctx.caption.trim().is_empty() {
            if is_gif {
                "[Ảnh GIF]".into()
            } else {
                "[Hình ảnh]".into()
            }
        } else {
            ctx.caption.trim().to_string()
        },
        msg_type: if is_gif {
            "chat.gif".into()
        } else {
            "chat.photo".into()
        },
        ts: ctx.client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_url.is_empty() { None } else { Some(final_url) },
        attachment_name: Some(ctx.file_name.to_string()),
    })
}

fn build_asyncfile_msg_payload(
    ctx: &UploadTarget<'_>,
    file_id: &str,
    client_file_id: u64,
    checksum: &str,
    extension: &str,
    file_url: &str,
) -> Value {
    let mut send_obj = Map::new();
    send_obj.insert("fileId".into(), json!(file_id));
    send_obj.insert("checksum".into(), json!(checksum));
    send_obj.insert("checksumSha".into(), json!(""));
    // Zalo's asyncfile/msg wire schema literally spells this key "extention".
    send_obj.insert("extention".into(), json!(extension));
    send_obj.insert("totalSize".into(), json!(ctx.total_size));
    send_obj.insert("fileName".into(), json!(ctx.file_name));
    send_obj.insert("clientId".into(), json!(client_file_id));
    send_obj.insert("fType".into(), json!(1));
    send_obj.insert("fileCount".into(), json!(0));
    send_obj.insert("fdata".into(), json!("{}"));
    if ctx.is_group {
        send_obj.insert("grid".into(), json!(ctx.target));
    } else {
        send_obj.insert("toid".into(), json!(ctx.target));
    }
    send_obj.insert("fileUrl".into(), json!(file_url));
    send_obj.insert("zsource".into(), json!(-1));
    send_obj.insert("ttl".into(), json!(0));
    Value::Object(send_obj)
}

#[allow(clippy::too_many_arguments)]
async fn send_file_reader<R: AsyncRead + Unpin>(
    session: &Session,
    thread_id: &str,
    ctx: &UploadTarget<'_>,
    chunk_size: usize,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
    reader: &mut R,
) -> Result<MessageDto> {
    let upload_ep = if ctx.is_group {
        "/api/group/asyncfile/upload"
    } else {
        "/api/message/asyncfile/upload"
    };

    let mut hasher = Md5::new();
    let last_up = stream_chunks_upload(
        session,
        reader,
        ctx,
        upload_ep,
        false,
        chunk_size,
        Some(&mut hasher),
        cancel,
        on_progress,
    )
    .await?;

    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    if let Some(cb) = on_progress {
        cb(ctx.total_size, ctx.total_size, "finalizing");
    }

    let checksum = format!("{:x}", hasher.finalize());
    let data_node = last_up.get("data").unwrap_or(&last_up);
    let file_id = pick_str(data_node, &["fileId", "file_id"])
        .filter(|id| is_valid_upload_id(Some(id.as_str())))
        .ok_or_else(|| {
            anyhow::anyhow!("Máy chủ không trả về fileId hợp lệ sau khi tải tệp lên")
        })?;
    let client_file_id = pick_str(data_node, &["clientFileId", "clientId"])
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(ctx.client_id);
    let http_file_url = pick_str(data_node, &["fileUrl", "url", "href"]).unwrap_or_default();
    let file_url = if !http_file_url.is_empty() {
        http_file_url
    } else {
        let done_timeout = compute_async_file_done_timeout(ctx.total_size);
        wait_for_async_file_done_cancellable(&file_id, done_timeout, cancel).await?
    };

    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }

    let extension = Path::new(ctx.file_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let send_ep = if ctx.is_group {
        "/api/group/asyncfile/msg"
    } else {
        "/api/message/asyncfile/msg"
    };
    let send_payload = build_asyncfile_msg_payload(
        ctx,
        &file_id,
        client_file_id,
        &checksum,
        &extension,
        &file_url,
    );

    let params = session.encoded_params(&send_payload)?;
    let url = format!(
        "{}{send_ep}?{}&nretry=0",
        ctx.file_host,
        session.common_params()
    );
    let form_body = format!("params={params}");
    let raw = session
        .post_form_idempotent(&url, form_body.clone())
        .await?;
    let send_dec = session.maybe_decrypt(raw, session.session_key_bytes());
    let send_dec = match check_error_code(&send_dec) {
        Ok(()) => send_dec,
        Err(err) if !is_non_retryable_attachment_error(&err) => {
            eprintln!(
                "[teza][file] asyncfile/msg transient error (host={}, client_id={}): {err}; retrying send once",
                ctx.file_host, client_file_id
            );
            if is_upload_cancelled(cancel) {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            tokio::time::sleep(Duration::from_millis(350)).await;
            if is_upload_cancelled(cancel) {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            let raw2 = session.post_form_idempotent(&url, form_body).await?;
            let dec2 = session.maybe_decrypt(raw2, session.session_key_bytes());
            check_error_code(&dec2)?;
            dec2
        }
        Err(err) => return Err(err),
    };

    let msg_id = send_dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_file_id.to_string());
    let raw_final_url = send_dec
        .get("data")
        .and_then(|d| pick_str(d, &["fileUrl", "url", "href"]))
        .unwrap_or(file_url);
    let final_url = normalize_media_url(&raw_final_url);

    let text = format!("[Tập tin] {}", ctx.file_name);

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_file_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text,
        msg_type: "chat.file".into(),
        ts: ctx.client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_url.is_empty() { None } else { Some(final_url) },
        attachment_name: Some(ctx.file_name.to_string()),
    })
}

#[allow(clippy::too_many_arguments)]
async fn send_attachment_reader_with_options<R: AsyncRead + AsyncSeek + Unpin>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    file_name: &str,
    total_size: u64,
    caption: &str,
    force_image: Option<bool>,
    opts: AttachmentSendOptions,
    limits: &ShareFileLimits,
    max_size_cap: Option<u64>,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
    reader: &mut R,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    // Pre-check restricted extensions BEFORE reading/uploading any chunks.
    validate_attachment_extension(file_name, limits)?;
    if let Some(cap_bytes) = max_size_cap {
        let mut capped = limits.normalized();
        let cap_mb = (cap_bytes / (1024 * 1024)).max(1);
        capped.max_size_mb = capped.max_size_mb.min(cap_mb);
        validate_attachment_size_with_limits(total_size, &capped)?;
    } else {
        validate_attachment_size_with_limits(total_size, limits)?;
    }

    let send_as_image = force_image.unwrap_or_else(|| is_image_extension(file_name));
    let mut mime = mime_from_extension(file_name);
    if send_as_image && !mime.starts_with("image/") {
        mime = "image/jpeg";
    }
    let chunk_size = limits.effective_chunk_size();
    let is_group = kind == ThreadKind::Group;
    let hosts = file_candidate_hosts(session);
    let total_attempts = opts.max_retries.saturating_add(1);

    for attempt in 0..total_attempts {
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        if attempt > 0 {
            reader.seek(SeekFrom::Start(0)).await?;
        }
        let file_host = &hosts[(opts.host_offset + attempt) % hosts.len()];
        let ctx = UploadTarget::new_with_host(
            file_host, thread_id, is_group, file_name, mime, total_size, caption,
        );
        let is_final_attempt = attempt + 1 >= total_attempts;
        let allow_fallback = opts.allow_single_shot_fallback && is_final_attempt;
        let res = if send_as_image {
            send_photo_reader(
                session,
                thread_id,
                &ctx,
                chunk_size,
                allow_fallback,
                cancel,
                on_progress,
                reader,
            )
            .await
        } else {
            send_file_reader(
                session,
                thread_id,
                &ctx,
                chunk_size,
                cancel,
                on_progress,
                reader,
            )
            .await
        };
        match res {
            Ok(msg) => {
                if attempt > 0 {
                    eprintln!(
                        "[teza][attachment] recovered on retry {attempt}/{} (image={send_as_image}, host={file_host}, size={total_size})",
                        opts.max_retries
                    );
                }
                return Ok(msg);
            }
            Err(err) => {
                eprintln!(
                    "[teza][attachment] attempt {}/{total_attempts} failed (image={send_as_image}, host={file_host}, size={total_size}): {err}",
                    attempt + 1
                );
                if is_final_attempt || is_non_retryable_attachment_error(&err) {
                    return Err(err);
                }
                let backoff_ms = if attempt == 0 { 450 } else { 1100 };
                if let Some(flag) = cancel {
                    tokio::select! {
                        biased;
                        _ = wait_until_upload_cancelled(flag) => {
                            anyhow::bail!(UPLOAD_CANCELLED_ERR);
                        }
                        _ = tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)) => {}
                    }
                } else {
                    tokio::time::sleep(std::time::Duration::from_millis(backoff_ms)).await;
                }
            }
        }
    }

    unreachable!("attachment send retry loop always returns")
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_named_with_progress<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    caption: &str,
    force_image: Option<bool>,
    opts: AttachmentSendOptions,
    cancel: Option<Arc<AtomicBool>>,
    on_progress: F,
) -> Result<MessageDto>
where
    F: Fn(u64, u64, &str) + Send + Sync,
{
    if is_upload_cancelled(cancel.as_deref()) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let meta = tokio::fs::metadata(path).await?;
    if !meta.is_file() {
        anyhow::bail!("Đường dẫn không phải tệp hợp lệ");
    }
    let total_size = meta.len();
    let limits = session.sharefile_limits();
    let effective_name = Path::new(file_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())
        })
        .unwrap_or("attachment.bin");
    validate_attachment_extension(effective_name, &limits)?;
    validate_attachment_size_with_limits(total_size, &limits)?;
    let mut file = tokio::fs::File::open(path).await?;
    send_attachment_reader_with_options(
        session,
        thread_id,
        kind,
        effective_name,
        total_size,
        caption,
        force_image,
        opts,
        &limits,
        None,
        cancel.as_deref(),
        Some(&on_progress),
        &mut file,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_with_progress<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    caption: &str,
    opts: AttachmentSendOptions,
    cancel: Option<Arc<AtomicBool>>,
    on_progress: F,
) -> Result<MessageDto>
where
    F: Fn(u64, u64, &str) + Send + Sync,
{
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("attachment.bin");
    send_attachment_file_named_with_progress(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        None,
        opts,
        cancel,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_named_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    caption: &str,
    force_image: Option<bool>,
    opts: AttachmentSendOptions,
) -> Result<MessageDto> {
    let meta = tokio::fs::metadata(path).await?;
    if !meta.is_file() {
        anyhow::bail!("Đường dẫn không phải tệp hợp lệ");
    }
    let total_size = meta.len();
    let limits = session.sharefile_limits();
    let effective_name = Path::new(file_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .or_else(|| {
            path.file_name()
                .and_then(|n| n.to_str())
                .map(str::trim)
                .filter(|n| !n.is_empty())
        })
        .unwrap_or("attachment.bin");
    validate_attachment_extension(effective_name, &limits)?;
    validate_attachment_size_with_limits(total_size, &limits)?;
    let mut file = tokio::fs::File::open(path).await?;
    send_attachment_reader_with_options(
        session,
        thread_id,
        kind,
        effective_name,
        total_size,
        caption,
        force_image,
        opts,
        &limits,
        None,
        None,
        None,
        &mut file,
    )
    .await
}

pub async fn send_attachment_file_named(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    caption: &str,
    force_image: Option<bool>,
) -> Result<MessageDto> {
    send_attachment_file_named_with_options(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        force_image,
        AttachmentSendOptions::default(),
    )
    .await
}

pub async fn send_attachment_file_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    caption: &str,
    opts: AttachmentSendOptions,
) -> Result<MessageDto> {
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("attachment.bin");
    send_attachment_file_named_with_options(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        None,
        opts,
    )
    .await
}

pub async fn send_attachment_file(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    caption: &str,
) -> Result<MessageDto> {
    send_attachment_file_with_options(
        session,
        thread_id,
        kind,
        path,
        caption,
        AttachmentSendOptions::default(),
    )
    .await
}

pub async fn send_attachment_bytes_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    file_name: &str,
    bytes: &[u8],
    caption: &str,
    opts: AttachmentSendOptions,
) -> Result<MessageDto> {
    let total_size = bytes.len() as u64;
    validate_attachment_size(total_size)?;
    let limits = session.sharefile_limits();
    let mut cursor = std::io::Cursor::new(bytes);
    send_attachment_reader_with_options(
        session,
        thread_id,
        kind,
        file_name,
        total_size,
        caption,
        None,
        opts,
        &limits,
        Some(MAX_ATTACHMENT_BYTES),
        None,
        None,
        &mut cursor,
    )
    .await
}

pub async fn send_attachment_bytes(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    file_name: &str,
    bytes: &[u8],
    caption: &str,
) -> Result<MessageDto> {
    send_attachment_bytes_with_options(
        session,
        thread_id,
        kind,
        file_name,
        bytes,
        caption,
        AttachmentSendOptions::default(),
    )
    .await
}

/// Build `(endpoint_path, body_json)` for Zalo's native voice message forward API
/// (`msgType = 3`), following `zca-js` `sendVoice.ts`.
pub fn build_voice_forward_payload(
    thread_id: &str,
    kind: ThreadKind,
    voice_url: &str,
    file_size: u64,
    client_id: u64,
    imei: &str,
) -> (&'static str, Value) {
    let msg_info = json!({
        "voiceUrl": voice_url,
        "m4aUrl": voice_url,
        "fileSize": file_size,
    });
    let msg_info_str = msg_info.to_string();
    let is_group = kind == ThreadKind::Group;
    let mut body_map = Map::new();
    body_map.insert("ttl".into(), json!(0));
    body_map.insert("msgType".into(), json!(3));
    body_map.insert("zsource".into(), json!(-1));
    body_map.insert("clientId".into(), json!(client_id.to_string()));
    body_map.insert("imei".into(), json!(imei));
    body_map.insert("msgInfo".into(), json!(msg_info_str));
    if is_group {
        body_map.insert("grid".into(), json!(clean_group_id(thread_id)));
        body_map.insert("visibility".into(), json!(0));
        ("/api/group/forward", Value::Object(body_map))
    } else {
        body_map.insert("toId".into(), json!(thread_id.trim()));
        ("/api/message/forward", Value::Object(body_map))
    }
}

/// Upload `.m4a` AAC-LC voice bytes via `asyncfile/upload` + WS `file_done`,
/// then dispatch a native Zalo voice message (`msgType = 3`) via `/api/{message,group}/forward`.
pub async fn send_voice_bytes(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    audio_bytes: &[u8],
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_tid = thread_id.trim();
    if clean_tid.is_empty() {
        anyhow::bail!("Thiếu mã hội thoại");
    }
    validate_voice_bytes(audio_bytes)?;

    let hosts = file_candidate_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Không có máy chủ gửi tin nhắn thoại khả dụng");
    }

    let is_group = kind == ThreadKind::Group;
    let upload_ep = if is_group {
        "/api/group/asyncfile/upload"
    } else {
        "/api/message/asyncfile/upload"
    };
    let total_size = audio_bytes.len() as u64;
    let chunk_size = session.sharefile_limits().effective_chunk_size();

    let mut uploaded: Option<(String, u64, String)> = None;
    let mut last_upload_err: Option<anyhow::Error> = None;
    let upload_attempts = hosts.len().clamp(1, 2);
    for attempt in 0..upload_attempts {
        let file_host = &hosts[attempt % hosts.len()];
        let ctx = UploadTarget::new_with_host(
            file_host,
            clean_tid,
            is_group,
            "voice.m4a",
            "audio/mp4",
            total_size,
            "",
        );
        let mut cursor = std::io::Cursor::new(audio_bytes);
        match stream_chunks_upload(
            session,
            &mut cursor,
            &ctx,
            upload_ep,
            false,
            chunk_size,
            None,
            None,
            None,
        )
        .await
        {
            Ok(last_up) => {
                let data_node = last_up.get("data").unwrap_or(&last_up);
                let file_id = pick_str(data_node, &["fileId", "file_id"])
                    .filter(|id| is_valid_upload_id(Some(id.as_str())));
                let http_file_url =
                    pick_str(data_node, &["fileUrl", "url", "href"]).unwrap_or_default();
                let resolved_url = if !http_file_url.is_empty() {
                    Ok(http_file_url)
                } else if let Some(fid) = file_id {
                    let done_timeout = compute_async_file_done_timeout(total_size);
                    wait_for_async_file_done_cancellable(&fid, done_timeout, None).await
                } else {
                    Err(anyhow::anyhow!(
                        "Máy chủ không trả về fileId hợp lệ sau khi tải tin nhắn thoại lên"
                    ))
                };
                match resolved_url {
                    Ok(voice_url) if !voice_url.trim().is_empty() => {
                        uploaded = Some((file_host.clone(), ctx.client_id, voice_url));
                        break;
                    }
                    Ok(_) => {
                        last_upload_err = Some(anyhow::anyhow!(
                            "Không nhận được đường dẫn tin nhắn thoại từ máy chủ"
                        ));
                    }
                    Err(e) => {
                        if is_non_retryable_attachment_error(&e) {
                            return Err(e);
                        }
                        last_upload_err = Some(e);
                    }
                }
            }
            Err(e) => {
                if is_non_retryable_attachment_error(&e) {
                    return Err(e);
                }
                last_upload_err = Some(e);
            }
        }
        if attempt + 1 < upload_attempts {
            tokio::time::sleep(Duration::from_millis(350)).await;
        }
    }

    let (primary_host, client_id, voice_url) = match uploaded {
        Some(v) => v,
        None => {
            return Err(last_upload_err.unwrap_or_else(|| {
                anyhow::anyhow!("Không thể tải tệp tin nhắn thoại lên máy chủ")
            }));
        }
    };

    let (forward_ep, forward_body) = build_voice_forward_payload(
        clean_tid,
        kind,
        &voice_url,
        total_size,
        client_id,
        &session.imei,
    );
    let params = session.encoded_params(&forward_body)?;
    let form_body = format!("params={params}");

    let mut ordered_hosts = Vec::with_capacity(hosts.len());
    ordered_hosts.push(primary_host);
    for h in hosts {
        if !ordered_hosts.iter().any(|x| x.eq_ignore_ascii_case(&h)) {
            ordered_hosts.push(h);
        }
    }

    let mut dec_opt: Option<Value> = None;
    let mut last_send_err: Option<anyhow::Error> = None;
    for host in ordered_hosts {
        let url = format!(
            "{}{forward_ep}?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form_idempotent(&url, form_body.clone()).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                match check_error_code(&dec) {
                    Ok(()) => {
                        dec_opt = Some(dec);
                        break;
                    }
                    Err(e) => {
                        if matches!(
                            e.downcast_ref::<SessionError>(),
                            Some(SessionError::Expired { .. })
                        ) {
                            return Err(e);
                        }
                        last_send_err = Some(e);
                    }
                }
            }
            Err(e) => {
                if matches!(
                    e.downcast_ref::<SessionError>(),
                    Some(SessionError::Expired { .. })
                ) {
                    return Err(e);
                }
                last_send_err = Some(e);
            }
        }
    }

    let dec = match dec_opt {
        Some(v) => v,
        None => {
            return Err(last_send_err
                .unwrap_or_else(|| anyhow::anyhow!("Không thể gửi tin nhắn thoại qua Zalo")));
        }
    };

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());
    let final_url = normalize_media_url(&voice_url);

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: clean_tid.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: "[Tin nhắn thoại]".into(),
        msg_type: "chat.voice".into(),
        ts: client_id as i64,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_url.is_empty() {
            None
        } else {
            Some(final_url)
        },
        attachment_name: Some("voice.m4a".into()),
    })
}

pub(crate) fn detect_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        return Some((w, h));
    }
    // GIF
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        return Some((w, h));
    }
    // WebP (RIFF....WEBP with VP8 / VP8L / VP8X chunks)
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1 + (bytes[24] as u32 | ((bytes[25] as u32) << 8) | ((bytes[26] as u32) << 16));
                let h = 1 + (bytes[27] as u32 | ((bytes[28] as u32) << 8) | ((bytes[29] as u32) << 16));
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            b"VP8 " if bytes[23..26] == [0x9D, 0x01, 0x2A] => {
                let w = (u16::from_le_bytes([bytes[26], bytes[27]]) & 0x3FFF) as u32;
                let h = (u16::from_le_bytes([bytes[28], bytes[29]]) & 0x3FFF) as u32;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            b"VP8L" if bytes[20] == 0x2F => {
                let bits = u32::from_le_bytes([bytes[21], bytes[22], bytes[23], bytes[24]]);
                let w = (bits & 0x3FFF) + 1;
                let h = ((bits >> 14) & 0x3FFF) + 1;
                if w > 0 && h > 0 {
                    return Some((w, h));
                }
            }
            _ => {}
        }
    }
    // JPEG SOF0/SOF2
    if bytes.len() > 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i + 9 < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            let marker = bytes[i + 1];
            if marker == 0xC0 || marker == 0xC2 {
                let h = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                let w = u16::from_be_bytes([bytes[i + 7], bytes[i + 8]]) as u32;
                return Some((w, h));
            }
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i + 2], bytes[i + 3]]) as usize;
            if seg_len < 2 {
                break;
            }
            i += 2 + seg_len;
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_attachment_sizes_and_extensions() {
        assert!(validate_attachment_size(0).is_err());
        assert!(validate_attachment_size(1).is_ok());
        assert!(validate_attachment_size(MAX_ATTACHMENT_BYTES).is_ok());
        assert!(validate_attachment_size(MAX_ATTACHMENT_BYTES + 1).is_err());

        assert!(is_image_extension("photo.PNG"));
        assert!(is_image_extension("a.jpeg"));
        assert!(!is_image_extension("report.pdf"));
        assert_eq!(mime_from_extension("report.pdf"), "application/pdf");
        assert_eq!(
            mime_from_extension("archive.zip"),
            "application/zip"
        );
        assert_eq!(
            mime_from_extension("unknown.xyz"),
            "application/octet-stream"
        );
    }

    #[test]
    fn reads_chunks_across_partial_reads_without_dropping_bytes() {
        let rt = tokio::runtime::Runtime::new().unwrap();
        rt.block_on(async {
            let mut cursor = std::io::Cursor::new(vec![42u8; 10]);
            let first = read_chunk_exact(&mut cursor, 4).await.unwrap();
            let second = read_chunk_exact(&mut cursor, 4).await.unwrap();
            let third = read_chunk_exact(&mut cursor, 4).await.unwrap();
            assert_eq!(first.len(), 4);
            assert_eq!(second.len(), 4);
            assert_eq!(third.len(), 2);
        });
    }

    #[test]
    fn parse_sticker_response_items_extracts_nested_and_direct_urls() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "suggSticker": [
                    { "stickerId": 2101, "cateId": 45, "type": 7, "stickerWebpUrl": "//stk.zdn.vn/2101.webp" }
                ],
                "cateList": [
                    {
                        "stickers": [
                            { "id": "2102", "catId": "46", "type": 1 },
                            { "stickerId": 2101, "cateId": 45 }
                        ]
                    }
                ]
            }
        });
        let parsed = parse_sticker_response_items(&resp, "Gợi ý");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, 2101);
        assert_eq!(parsed[0].cate_id, 45);
        assert_eq!(parsed[0].url, "https://stk.zdn.vn/2101.webp");
        assert_eq!(parsed[0].category, "Gợi ý");
        assert_eq!(parsed[1].id, 2102);
        assert_eq!(parsed[1].cate_id, 46);
    }

    #[test]
    fn parse_sticker_response_items_supports_snake_case_sugg_sticker_and_bare_ids() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "sugg_sticker": [
                    { "sticker_id": 23339, "cate_id": 10425, "type": 7, "sticker_webp_url": "//stk.zdn.vn/23339.webp" },
                    { "sticker_id": "23340", "cate_id": "10425", "sticker_type": "3" },
                    23341,
                    { "sticker_id": 23339, "cate_id": 10425 }
                ]
            }
        });
        let parsed = parse_sticker_response_items(&resp, "Gợi ý");
        assert_eq!(parsed.len(), 3);
        assert_eq!(parsed[0].id, 23339);
        assert_eq!(parsed[0].cate_id, 10425);
        assert_eq!(parsed[0].sticker_type, 7);
        assert_eq!(parsed[0].url, "https://stk.zdn.vn/23339.webp");
        assert_eq!(parsed[1].id, 23340);
        assert_eq!(parsed[1].cate_id, 10425);
        assert_eq!(parsed[1].sticker_type, 3);
        assert_eq!(parsed[2].id, 23341);
        assert_eq!(parsed[2].cate_id, 0);
    }

    #[test]
    fn parse_sticker_detail_item_extracts_cate_type_and_webp_url() {
        let resp = json!({
            "error_code": 0,
            "data": {
                "id": 23341,
                "cateId": 10888,
                "type": 7,
                "stickerWebpUrl": "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=23341&size=130"
            }
        });
        let item = parse_sticker_detail_item(&resp, 23341, "Gợi ý").expect("detail item");
        assert_eq!(item.id, 23341);
        assert_eq!(item.cate_id, 10888);
        assert_eq!(item.sticker_type, 7);
        assert!(item.url.contains("eid=23341"));
    }

    #[test]
    fn parse_sticker_detail_item_applies_fallback_id_and_rejects_untrusted_direct_urls() {
        // 1. Response omitting id/sid must hydrate using fallback_id before id==0 guard & URL fallback
        let omitted_id = json!({
            "error_code": 0,
            "data": {
                "cateId": 10888,
                "type": 7
            }
        });
        let hydrated =
            parse_sticker_detail_item(&omitted_id, 23341, "Gợi ý").expect("fallback_id should hydrate");
        assert_eq!(hydrated.id, 23341);
        assert_eq!(hydrated.cate_id, 10888);
        assert_eq!(hydrated.sticker_type, 7);
        assert!(crate::session::is_allowed_media_url(&hydrated.url));
        assert!(hydrated.url.contains("eid=23341"));

        // 2. Response with id == 0 also uses fallback_id
        let zero_id = json!({
            "error_code": 0,
            "data": {
                "id": 0,
                "cate_id": 10999,
                "sticker_type": 3
            }
        });
        let hydrated_zero =
            parse_sticker_detail_item(&zero_id, 23342, "Gợi ý").expect("zero id should use fallback_id");
        assert_eq!(hydrated_zero.id, 23342);
        assert_eq!(hydrated_zero.cate_id, 10999);
        assert_eq!(hydrated_zero.sticker_type, 3);

        // 3. Non-object null payload must NOT fabricate an item from fallback_id
        let null_payload = json!({ "error_code": 0, "data": null });
        assert!(parse_sticker_detail_item(&null_payload, 23341, "Gợi ý").is_none());

        // 4. Third-party direct_url hosts must be rejected and fall back to trusted Zalo CDN URL
        let untrusted = json!({
            "error_code": 0,
            "data": {
                "suggSticker": [
                    {
                        "stickerId": 2105,
                        "cateId": 55,
                        "type": 7,
                        "stickerWebpUrl": "https://evil.example/tracker.webp"
                    },
                    {
                        "stickerId": 2106,
                        "cateId": 56,
                        "type": 7,
                        "url": "http://stk.zdn.vn/2106.webp"
                    }
                ]
            }
        });
        let items = parse_sticker_response_items(&untrusted, "Gợi ý");
        assert_eq!(items.len(), 2);
        assert!(
            !items[0].url.contains("evil.example"),
            "third-party direct_url must be discarded, got: {}",
            items[0].url
        );
        assert!(crate::session::is_allowed_media_url(&items[0].url));
        assert!(items[0].url.contains("eid=2105"));
        assert_eq!(items[1].url, "https://stk.zdn.vn/2106.webp");
    }

    #[test]
    fn canonical_sticker_fallback_keywords_handles_vi_ko_and_shorthand() {
        let vi = canonical_sticker_fallback_keywords("cảm ơn");
        assert!(vi.contains(&"thanks".to_string()));
        assert!(vi.contains(&"cam on".to_string()));

        let short = canonical_sticker_fallback_keywords("okie");
        assert_eq!(short, vec!["ok".to_string()]);

        let ko = canonical_sticker_fallback_keywords("감사합니다");
        assert!(ko.contains(&"thanks".to_string()));

        let ko_laugh = canonical_sticker_fallback_keywords("ㅋㅋㅋ");
        assert_eq!(ko_laugh, vec!["haha".to_string()]);

        let gn = canonical_sticker_fallback_keywords("g9");
        assert!(gn.contains(&"sleep".to_string()));
    }

    #[test]
    fn build_reaction_request_payload_matches_zca_js_for_dm_group_icons_and_unreact() {
        let msg = MessageDto {
            msg_id: "7970889894523".into(),
            cli_msg_id: Some("1782286269667".into()),
            thread_id: "999888777".into(),
            sender_id: "999888777".into(),
            sender_name: "Alice".into(),
            text: "hello".into(),
            msg_type: "chat.text".into(),
            ts: 1_782_286_279_518,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
        };

        // 1. Verify all 6 primary palette emojis + aliases + custom emoji
        let expected = [
            ("❤️", "/-heart", 5),
            ("❤", "/-heart", 5),
            ("👍", "/-strong", 3),
            ("😆", ":>", 0),
            ("😮", ":o", 32),
            ("😢", ":-((", 2),
            ("😭", ":-((", 2),
            ("😠", ":-h", 20),
            ("😡", ":-h", 20),
            ("🔥", "🔥", 75),
        ];
        for (emoji, exp_icon, exp_type) in expected {
            let (path, body) = build_reaction_request_payload(
                "999888777",
                ThreadKind::Direct,
                &msg,
                emoji,
                false,
                "imei-1",
                1_782_286_300_000,
            )
            .unwrap();
            assert_eq!(path, "/api/message/reaction");
            assert_eq!(body["toid"], "999888777");
            assert!(body.get("grid").is_none());
            let inner: Value =
                serde_json::from_str(body["react_list"][0]["message"].as_str().unwrap()).unwrap();
            assert_eq!(inner["rIcon"], exp_icon);
            assert_eq!(inner["rType"], exp_type);
            assert_eq!(inner["source"], 6);
            assert_eq!(inner["rMsg"][0]["gMsgID"], json!(7_970_889_894_523_i64));
            assert_eq!(inner["rMsg"][0]["cMsgID"], json!(1_782_286_269_667_i64));
            assert!(inner["rMsg"][0]["gMsgID"].is_i64());
            assert!(inner["rMsg"][0]["cMsgID"].is_i64());
            assert_eq!(inner["rMsg"][0]["msgType"], 1);
            assert_eq!(body["react_list"][0]["clientId"], 1_782_286_300_000_u64);
        }

        // 2. Group endpoint strips `group_`/`g` prefix, includes `grid` + `imei`, maps photo msgType=32
        let mut photo_msg = msg.clone();
        photo_msg.msg_type = "chat.photo".into();
        let (path, body) = build_reaction_request_payload(
            "group_7560225984834507848",
            ThreadKind::Group,
            &photo_msg,
            "👍",
            false,
            "imei-grp",
            1_782_286_300_001,
        )
        .unwrap();
        assert_eq!(path, "/api/group/reaction");
        assert_eq!(body["grid"], "7560225984834507848");
        assert_eq!(body["imei"], "imei-grp");
        assert!(body.get("toid").is_none());
        let inner: Value =
            serde_json::from_str(body["react_list"][0]["message"].as_str().unwrap()).unwrap();
        assert_eq!(inner["rMsg"][0]["msgType"], 32);
        assert_eq!(inner["rIcon"], "/-strong");
        assert_eq!(inner["rType"], 3);

        // 3. Unreact MUST send `rIcon: ""` and `rType: -1` (zca-js Reactions.NONE)
        let (path, body) = build_reaction_request_payload(
            "999888777",
            ThreadKind::Direct,
            &msg,
            "❤️",
            true,
            "imei-1",
            1_782_286_300_002,
        )
        .unwrap();
        assert_eq!(path, "/api/message/reaction");
        let inner: Value =
            serde_json::from_str(body["react_list"][0]["message"].as_str().unwrap()).unwrap();
        assert_eq!(inner["rIcon"], "");
        assert_eq!(inner["rType"], -1);
        assert_eq!(inner["source"], 6);

        // 4. Legacy message without `cli_msg_id` falls back cleanly to `msg.ts`
        let mut legacy = msg.clone();
        legacy.cli_msg_id = None;
        let (_, body) = build_reaction_request_payload(
            "999888777",
            ThreadKind::Cloud,
            &legacy,
            "❤️",
            false,
            "imei-1",
            1_782_286_300_003,
        )
        .unwrap();
        let inner: Value =
            serde_json::from_str(body["react_list"][0]["message"].as_str().unwrap()).unwrap();
        assert_eq!(inner["rMsg"][0]["cMsgID"], json!(1_782_286_279_518_i64));

        // 5. Rejects unsynced local placeholder IDs
        let mut local = msg.clone();
        local.msg_id = "local-1782286279518".into();
        assert!(build_reaction_request_payload(
            "999888777",
            ThreadKind::Direct,
            &local,
            "❤️",
            false,
            "imei-1",
            1_782_286_300_004,
        )
        .is_err());

        // 6. Client message type mapping
        assert_eq!(reaction_client_msg_type("chat.text"), 1);
        assert_eq!(reaction_client_msg_type("chat.voice"), 31);
        assert_eq!(reaction_client_msg_type("chat.photo"), 32);
        assert_eq!(reaction_client_msg_type("chat.sticker"), 36);
        assert_eq!(reaction_client_msg_type("chat.link"), 38);
        assert_eq!(reaction_client_msg_type("chat.location.new"), 43);
        assert_eq!(reaction_client_msg_type("chat.video"), 44);
        assert_eq!(reaction_client_msg_type("chat.file"), 46);
        assert_eq!(reaction_client_msg_type("chat.gif"), 49);
    }

    #[test]
    fn jfif_extension_is_recognized_as_jpeg_image() {
        assert!(is_image_extension("a.jfif"));
        assert!(is_image_extension("PHOTO.JFIF"));
        assert_eq!(mime_from_extension("a.jfif"), "image/jpeg");
        assert_eq!(mime_from_extension("PHOTO.JFIF"), "image/jpeg");
    }

    #[test]
    fn extract_forward_caption_strips_synthetic_placeholders_and_preserves_real_captions() {
        assert_eq!(extract_forward_caption("chat.photo", "[Hình ảnh]", Some("a.jpg")), "");
        assert_eq!(extract_forward_caption("chat.gif", "[Ảnh GIF]", None), "");
        assert_eq!(extract_forward_caption("chat.video", "[Video]", None), "");
        assert_eq!(extract_forward_caption("chat.voice", "[Tin nhắn thoại]", None), "");
        assert_eq!(extract_forward_caption("chat.sticker", "[Nhãn dán]", None), "");
        assert_eq!(extract_forward_caption("chat.sticker", "Bất kỳ văn bản nào", None), "");
        assert_eq!(
            extract_forward_caption("chat.file", "[Hình ảnh / Tệp đính kèm]", None),
            ""
        );
        assert_eq!(extract_forward_caption("chat.file", "[Tập tin]", Some("doc.pdf")), "");
        assert_eq!(
            extract_forward_caption("chat.file", "[Tập tin] bao_cao.pdf", Some("bao_cao.pdf")),
            ""
        );
        assert_eq!(
            extract_forward_caption(
                "chat.file",
                "[Tập tin] bao_cao.pdf\nGửi anh bản chốt",
                Some("bao_cao.pdf")
            ),
            "Gửi anh bản chốt"
        );
        assert_eq!(
            extract_forward_caption("chat.file", "bao_cao.pdf", Some("bao_cao.pdf")),
            ""
        );
        assert_eq!(
            extract_forward_caption("chat.file", "bao_cao.pdf\nXem giúp em", Some("bao_cao.pdf")),
            "Xem giúp em"
        );
        assert_eq!(
            extract_forward_caption("chat.photo", "Ảnh chụp sáng nay", Some("img.jpg")),
            "Ảnh chụp sáng nay"
        );
        assert_eq!(
            extract_forward_caption("chat.photo", "[Hình ảnh]\nChuyến đi Đà Lạt", Some("img.jpg")),
            "Chuyến đi Đà Lạt"
        );
        assert_eq!(
            extract_forward_caption("chat.text", "report.pdf", Some("report.pdf")),
            "report.pdf"
        );
    }

    #[test]
    fn parse_sticker_ids_from_message_extracts_from_attachment_name_and_url() {
        assert_eq!(
            parse_sticker_ids_from_message(Some("sticker_1002_2005.png"), None),
            Some((1002, 2005))
        );
        assert_eq!(
            parse_sticker_ids_from_message(Some("sticker_0_15.webp"), None),
            Some((0, 15))
        );
        assert_eq!(
            parse_sticker_ids_from_message(Some("sticker_10_0.png"), None),
            None
        );
        assert_eq!(
            parse_sticker_ids_from_message(
                None,
                Some("https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=2005&size=130")
            ),
            Some((0, 2005))
        );
        assert_eq!(
            parse_sticker_ids_from_message(
                None,
                Some("https://stc-chat.zdn.vn/images/stickers/default/thumb/15.png")
            ),
            Some((0, 15))
        );
        assert_eq!(
            parse_sticker_ids_from_message(
                Some("sticker_10_0.png"),
                Some("https://api.zaloapp.com/api/emoticon/sticker/webpc?size=130&eid=777")
            ),
            Some((0, 777))
        );
        assert_eq!(
            parse_sticker_ids_from_message(
                Some("photo.jpg"),
                Some("https://cdn.zdn.vn/photo/12345.jpg")
            ),
            None
        );
    }

    #[test]
    fn is_forwardable_media_message_matches_real_media_and_rejects_cards_or_text() {
        for mt in [
            "chat.photo",
            "chat.gif",
            "chat.file",
            "share.file",
            "file",
            "chat.video",
            "chat.video.msg",
            "chat.voice",
            "2",
            "3",
            "4",
            "19",
            "31",
            "32",
            "44",
            "46",
            "49",
        ] {
            assert!(
                is_forwardable_media_message(mt, Some("https://cdn.zdn.vn/media/a.bin"), None),
                "expected {mt} to be forwardable media"
            );
        }
        // Vault-only file with attachment_name but no remote URL is still forwardable.
        assert!(is_forwardable_media_message("chat.file", None, Some("report.pdf")));

        // Recalled / empty media without URL or filename is NOT forwardable.
        assert!(!is_forwardable_media_message("chat.photo", None, None));

        // Link/card/poll/reminder/call/sticker/text messages are NOT forwardable media.
        for mt in [
            "chat.link",
            "link",
            "chat.location",
            "chat.location.new",
            "chat.recommended",
            "chat.ecard",
            "chat.poll",
            "chat.reminder",
            "chat.call",
            "chat.text",
            "webchat",
            "chat.sticker",
            "5",
            "36",
            "group.action",
        ] {
            assert!(
                !is_forwardable_media_message(
                    mt,
                    Some("https://cdn.zdn.vn/thumb.jpg"),
                    Some("thumb.jpg")
                ),
                "expected {mt} NOT to be forwardable media"
            );
        }
        assert!(!is_forwardable_media_message(
            "chat.file",
            None,
            Some("teza-poll:{\"poll_id\":1}")
        ));
    }

    #[test]
    fn detect_image_dimensions_supports_webp_vp8x_and_vp8l() {
        // VP8X: 1280 x 720 (stored as w-1, h-1 in 24-bit LE at bytes 24..30)
        let mut vp8x = vec![0u8; 30];
        vp8x[0..4].copy_from_slice(b"RIFF");
        vp8x[8..12].copy_from_slice(b"WEBP");
        vp8x[12..16].copy_from_slice(b"VP8X");
        let w_m1: u32 = 1280 - 1;
        let h_m1: u32 = 720 - 1;
        vp8x[24] = (w_m1 & 0xFF) as u8;
        vp8x[25] = ((w_m1 >> 8) & 0xFF) as u8;
        vp8x[26] = ((w_m1 >> 16) & 0xFF) as u8;
        vp8x[27] = (h_m1 & 0xFF) as u8;
        vp8x[28] = ((h_m1 >> 8) & 0xFF) as u8;
        vp8x[29] = ((h_m1 >> 16) & 0xFF) as u8;
        assert_eq!(detect_image_dimensions(&vp8x), Some((1280, 720)));

        // VP8L: 640 x 480
        let mut vp8l = vec![0u8; 30];
        vp8l[0..4].copy_from_slice(b"RIFF");
        vp8l[8..12].copy_from_slice(b"WEBP");
        vp8l[12..16].copy_from_slice(b"VP8L");
        vp8l[20] = 0x2F;
        let packed: u32 = (640 - 1) | ((480 - 1) << 14);
        vp8l[21..25].copy_from_slice(&packed.to_le_bytes());
        assert_eq!(detect_image_dimensions(&vp8l), Some((640, 480)));
    }

    #[test]
    fn is_non_retryable_attachment_error_classifies_permanent_vs_transient_failures() {
        // Permanent failures must stop immediately without wasting retries.
        assert!(is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Expired { code: -102 }
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::Error::new(
            std::io::Error::new(std::io::ErrorKind::NotFound, "missing file")
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::Error::new(
            std::io::Error::new(std::io::ErrorKind::PermissionDenied, "denied")
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::anyhow!(
            "Tệp quá lớn (120.0 MB, tối đa 100 MB)"
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::anyhow!(
            "Tệp đính kèm rỗng (0 byte)"
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::anyhow!(
            "Proxy authentication required (407)"
        )));

        // Transient upload/protocol/network failures must be retried automatically.
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: -1,
                message: "Temporary server busy".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Http {
                status: 502,
                body: "Bad Gateway".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Network("unexpected eof".into())
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::anyhow!(
            "Upload ảnh không trả về photoId/URL hợp lệ"
        )));
    }

    #[test]
    fn file_candidate_hosts_deduplicates_primary_service_map_and_fallback() {
        let mut session = Session::new().unwrap();
        session.domains.file = "https://tt-files-wpa.chat.zalo.me/".into();
        session.domains.service_map_candidates.insert(
            "file".into(),
            vec![
                "https://tt-files-wpa.chat.zalo.me".into(),
                "https://tt-files-wpa.api.zaloapp.com/".into(),
            ],
        );
        let hosts = file_candidate_hosts(&session);
        assert_eq!(
            hosts,
            vec![
                "https://tt-files-wpa.chat.zalo.me".to_string(),
                "https://tt-files-wpa.api.zaloapp.com".to_string(),
            ]
        );
    }

    #[test]
    fn parse_gif_response_items_extracts_zalo_tenor_giphy_dedupes_and_rejects_untrusted_urls() {
        let payload = json!({
            "error_code": 0,
            "data": {
                "sugg_gif": [
                    {
                        "id": "g1",
                        "gifUrl": "https://media.tenor.com/abc/haha.gif",
                        "thumbUrl": "https://media.tenor.com/abc/haha-tiny.gif",
                        "title": "Haha dance",
                        "width": 320,
                        "height": 240
                    },
                    {
                        "id": "g1-dup",
                        "url": "https://media.tenor.com/abc/haha.gif",
                        "title": "Duplicate URL"
                    },
                    {
                        "id": "g-evil",
                        "gifUrl": "https://evil.example/tracker.gif",
                        "title": "Untrusted"
                    }
                ],
                "gifs": [
                    {
                        "id": "t1",
                        "content_description": "Cat typing",
                        "media_formats": {
                            "gif": { "url": "https://media.tenor.com/cat/full.gif", "dims": [480, 270] },
                            "tinygif": { "url": "https://media.tenor.com/cat/tiny.gif" }
                        }
                    },
                    {
                        "id": "gp1",
                        "title": "Party parrot",
                        "images": {
                            "fixed_height": { "url": "https://media0.giphy.com/media/p1/200.gif", "width": "200", "height": "200" },
                            "fixed_height_small": { "url": "https://media0.giphy.com/media/p1/100.gif" }
                        }
                    }
                ]
            }
        });
        let items = parse_gif_response_items(&payload, "Gợi ý");
        assert_eq!(items.len(), 3);
        assert_eq!(items[0].id, "g1");
        assert_eq!(items[0].url, "https://media.tenor.com/abc/haha.gif");
        assert_eq!(items[0].preview_url, "https://media.tenor.com/abc/haha-tiny.gif");
        assert_eq!((items[0].width, items[0].height), (320, 240));
        assert_eq!(items[1].id, "t1");
        assert_eq!(items[1].preview_url, "https://media.tenor.com/cat/tiny.gif");
        assert_eq!((items[1].width, items[1].height), (480, 270));
        assert_eq!(items[2].id, "gp1");
        assert_eq!(items[2].url, "https://media0.giphy.com/media/p1/200.gif");
        assert_eq!(items[2].preview_url, "https://media0.giphy.com/media/p1/100.gif");
        assert_eq!((items[2].width, items[2].height), (200, 200));
    }

    #[test]
    fn contact_card_helpers_parse_qr_and_build_msg_info() {
        let qr_resp = json!({
            "error_code": 0,
            "data": {
                "4291827364512345678": "https://qr-talk.zdn.vn/1/2/qr.png"
            }
        });
        assert_eq!(
            parse_qr_url_from_response(&qr_resp, "4291827364512345678"),
            "https://qr-talk.zdn.vn/1/2/qr.png"
        );

        let info_with_phone = build_contact_card_msg_info(
            "4291827364512345678",
            "https://qr-talk.zdn.vn/1/2/qr.png",
            Some(" 0901234567 "),
        );
        assert_eq!(info_with_phone["contactUid"], "4291827364512345678");
        assert_eq!(info_with_phone["qrCodeUrl"], "https://qr-talk.zdn.vn/1/2/qr.png");
        assert_eq!(info_with_phone["phone"], "0901234567");

        let info_no_phone = build_contact_card_msg_info("4291827364512345678", "", Some("   "));
        assert!(info_no_phone.get("phone").is_none());
        assert!(!is_forwardable_media_message(
            "chat.card",
            None,
            Some("teza-card:{\"userId\":\"12345\"}")
        ));
    }

    #[test]
    fn sanitize_outgoing_mentions_validates_utf16_bounds_all_and_overlap() {
        // Leading emoji "😊" is 2 UTF-16 code units, space is 1 -> "@Luân Đoàn Thành" starts at 3, len 16
        let text = "😊 @Luân Đoàn Thành xem nhé @All";
        let utf16_len = text.encode_utf16().count();
        assert_eq!(utf16_len, 32);

        let raw = vec![
            OutgoingMention {
                pos: 3,
                len: 16,
                uid: "842918273645123456".into(),
                mention_type: 0,
            },
            // Overlapping duplicate must be dropped
            OutgoingMention {
                pos: 5,
                len: 4,
                uid: "999999".into(),
                mention_type: 0,
            },
            // Out-of-bounds must be dropped
            OutgoingMention {
                pos: 28,
                len: 10,
                uid: "111111".into(),
                mention_type: 0,
            },
            // Non-numeric UID must be dropped
            OutgoingMention {
                pos: 0,
                len: 2,
                uid: "not-a-uid".into(),
                mention_type: 0,
            },
            // @All normalized to uid "-1" and type 1
            OutgoingMention {
                pos: 28,
                len: 4,
                uid: "__all__".into(),
                mention_type: 0,
            },
        ];

        let clean = sanitize_outgoing_mentions(text, &raw);
        assert_eq!(
            clean,
            vec![
                OutgoingMention {
                    pos: 3,
                    len: 16,
                    uid: "842918273645123456".into(),
                    mention_type: 0,
                },
                OutgoingMention {
                    pos: 28,
                    len: 4,
                    uid: "-1".into(),
                    mention_type: 1,
                },
            ]
        );
        let wire = serde_json::to_value(&clean).unwrap();
        assert_eq!(wire[0]["type"], 0);
        assert_eq!(wire[1]["uid"], "-1");
        assert_eq!(wire[1]["type"], 1);
    }

    #[test]
    fn build_asyncfile_msg_payload_matches_zalo_wire_schema_for_direct_and_group() {
        let direct_ctx = UploadTarget {
            file_host: "https://tt-files-wpa.chat.zalo.me",
            target: "842918273645",
            target_type: 2,
            is_group: false,
            client_id: 1_796_033_635_873,
            file_name: "BaoCao_Q4.ppt",
            mime: "application/vnd.ms-powerpoint",
            total_size: 5_982_426,
            caption: "",
        };
        let direct = build_asyncfile_msg_payload(
            &direct_ctx,
            "312285930828",
            1_796_033_635_873,
            "d41d8cd98f00b204e9800998ecf8427e",
            "ppt",
            "https://f64-zpg-r.zdn.vn/abc/BaoCao_Q4.ppt",
        );
        assert_eq!(direct["fileId"], "312285930828");
        assert_eq!(direct["checksum"], "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(direct["checksumSha"], "");
        assert_eq!(direct["extention"], "ppt");
        assert_eq!(direct["totalSize"], 5_982_426);
        assert_eq!(direct["fileName"], "BaoCao_Q4.ppt");
        assert_eq!(direct["clientId"], 1_796_033_635_873_u64);
        assert_eq!(direct["fType"], 1);
        assert_eq!(direct["fileCount"], 0);
        assert_eq!(direct["fdata"], "{}");
        assert_eq!(direct["toid"], "842918273645");
        assert_eq!(direct["fileUrl"], "https://f64-zpg-r.zdn.vn/abc/BaoCao_Q4.ppt");
        assert_eq!(direct["zsource"], -1);
        assert_eq!(direct["ttl"], 0);
        assert!(direct.get("grid").is_none());
        assert!(direct.get("fileSize").is_none());
        assert!(direct.get("extension").is_none());
        assert!(direct.get("visibility").is_none());
        assert!(direct.get("desc").is_none());

        let group_ctx = UploadTarget {
            file_host: "https://tt-files-wpa.chat.zalo.me",
            target: "918273645546",
            target_type: 11,
            is_group: true,
            client_id: 1_796_033_635_900,
            file_name: "Deck.pptx",
            mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            total_size: 2_097_152,
            caption: "Xem slide nhé",
        };
        let group = build_asyncfile_msg_payload(
            &group_ctx,
            "9988776655",
            1_796_033_635_900,
            "0123456789abcdef0123456789abcdef",
            "pptx",
            "https://f64-zpg-r.zdn.vn/xyz/Deck.pptx",
        );
        assert_eq!(group["grid"], "918273645546");
        assert!(group.get("toid").is_none());
        assert!(group.get("visibility").is_none());
        assert_eq!(group["extention"], "pptx");
        assert_eq!(group["totalSize"], 2_097_152);
    }

    #[tokio::test]
    async fn async_file_done_registry_resolves_both_arrival_orders_and_cleans_up_on_timeout() {
        // 1. Multiple concurrent waiters registered BEFORE WS file_done arrives (fan-out + isolated cancel)
        let mut reg = AsyncFileDoneRegistry::default();
        let (tok_a, rx_a) = reg.take_or_register("fid-wait-first").unwrap_err();
        let (tok_b, rx_b) = reg.take_or_register("fid-wait-first").unwrap_err();
        let (tok_c, _rx_c) = reg.take_or_register("fid-wait-first").unwrap_err();
        // Cancelling waiter C must NOT cancel waiters A or B
        reg.cancel("fid-wait-first", tok_c);
        assert_ne!(tok_a, tok_b);
        reg.notify("fid-wait-first", "https://f64-zpg-r.zdn.vn/1/a.ppt");
        assert_eq!(rx_a.await.unwrap(), "https://f64-zpg-r.zdn.vn/1/a.ppt");
        assert_eq!(rx_b.await.unwrap(), "https://f64-zpg-r.zdn.vn/1/a.ppt");
        assert!(reg.pending.is_empty());

        // 2. WS file_done arrives BEFORE HTTP chunk response returns (race condition)
        reg.notify("fid-notify-first", "https://f64-zpg-r.zdn.vn/2/b.ppt");
        let immediate = reg.take_or_register("fid-notify-first").unwrap();
        assert_eq!(immediate, "https://f64-zpg-r.zdn.vn/2/b.ppt");

        // 3. Invalid "-1" / "0" fileIds are ignored
        reg.notify("-1", "https://f64-zpg-r.zdn.vn/bad");
        assert!(reg.recent.is_empty());

        // 4. Global wait_for_async_file_done times out cleanly and removes stale waiter via Drop guard
        let err = wait_for_async_file_done("fid-timeout-test-only", Duration::from_millis(25))
            .await
            .unwrap_err();
        assert!(err.to_string().contains("file_done"));
        assert!(
            !async_file_done_registry()
                .lock()
                .unwrap()
                .pending
                .contains_key("fid-timeout-test-only")
        );

        // 5. Group mention fallback only triggers on Protocol/Http errors, NEVER on Expired or Network
        assert!(should_fallback_group_mention_endpoint(&anyhow::Error::new(
            SessionError::Protocol {
                code: 114,
                message: "invalid".into(),
            }
        )));
        assert!(should_fallback_group_mention_endpoint(&anyhow::Error::new(
            SessionError::Http {
                status: 404,
                body: "not found".into(),
            }
        )));
        assert!(!should_fallback_group_mention_endpoint(&anyhow::Error::new(
            SessionError::Expired { code: -102 }
        )));
        assert!(!should_fallback_group_mention_endpoint(&anyhow::Error::new(
            SessionError::Network("timeout".into())
        )));
        assert!(
            sanitize_outgoing_mentions(
                "@Zero",
                &[OutgoingMention {
                    pos: 0,
                    len: 5,
                    uid: "0".into(),
                    mention_type: 0,
                }]
            )
            .is_empty()
        );
    }

    #[test]
    fn dynamic_sharefile_limits_validate_size_restricted_ext_and_timeout() {
        let limits = ShareFileLimits {
            max_size_mb: 1024,
            chunk_size_bytes: 2_097_152,
            max_file: 10,
            restricted_ext: vec![".EXE".into(), "bat".into(), "  .PS1 ".into()],
        };

        assert!(validate_attachment_size_with_limits(0, &limits).is_err());
        assert!(validate_attachment_size_with_limits(500 * 1024 * 1024, &limits).is_ok());
        assert!(validate_attachment_size_with_limits(1024 * 1024 * 1024, &limits).is_ok());
        let too_big = validate_attachment_size_with_limits(1024 * 1024 * 1024 + 1, &limits)
            .unwrap_err()
            .to_string();
        assert!(too_big.contains("Tệp quá lớn"));
        assert!(too_big.contains("1 GB"));

        // Restricted extension check is case-insensitive and suggests `.zip`.
        assert!(validate_attachment_extension("report.pdf", &limits).is_ok());
        assert!(validate_attachment_extension("archive.zip", &limits).is_ok());
        assert!(validate_attachment_extension("README", &limits).is_ok());
        let blocked_exe = validate_attachment_extension("Setup.EXE", &limits)
            .unwrap_err()
            .to_string();
        assert!(blocked_exe.contains(".exe"));
        assert!(blocked_exe.contains(".zip"));
        assert!(is_non_retryable_attachment_error(&anyhow::anyhow!(
            "{blocked_exe}"
        )));
        let blocked_ps1 = validate_attachment_extension("deploy.ps1", &limits)
            .unwrap_err()
            .to_string();
        assert!(blocked_ps1.contains(".ps1"));
        assert!(blocked_ps1.contains(".zip"));

        // Dynamic file_done timeout: (20 + total_size_mb / 25).clamp(20, 120)
        assert_eq!(compute_async_file_done_timeout(0), Duration::from_secs(20));
        assert_eq!(
            compute_async_file_done_timeout(24 * 1024 * 1024),
            Duration::from_secs(20)
        );
        assert_eq!(
            compute_async_file_done_timeout(25 * 1024 * 1024),
            Duration::from_secs(21)
        );
        assert_eq!(
            compute_async_file_done_timeout(300 * 1024 * 1024),
            Duration::from_secs(32)
        );
        assert_eq!(
            compute_async_file_done_timeout(1024 * 1024 * 1024),
            Duration::from_secs(60)
        );
        assert_eq!(
            compute_async_file_done_timeout(5000 * 1024 * 1024),
            Duration::from_secs(120)
        );
    }

    #[tokio::test]
    async fn upload_cancellation_aborts_file_done_wait_and_cleans_up_waiter() {
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let flag_bg = cancel_flag.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(40)).await;
            flag_bg.store(true, Ordering::Release);
        });

        let err = wait_for_async_file_done_cancellable(
            "fid-cancel-test-only",
            Duration::from_secs(10),
            Some(cancel_flag.as_ref()),
        )
        .await
        .unwrap_err();
        assert_eq!(err.to_string(), UPLOAD_CANCELLED_ERR);
        assert!(is_upload_cancelled_error(&err));
        assert!(is_non_retryable_attachment_error(&err));
        assert!(
            !async_file_done_registry()
                .lock()
                .unwrap()
                .pending
                .contains_key("fid-cancel-test-only")
        );

        // Pre-cancelled flag aborts send_attachment_file_with_progress immediately.
        let mut sess = Session::new().unwrap();
        sess.set_zpw_sek("sek_cancel".into());
        sess.set_zpw_enk("0123456789abcdef0123456789abcdef");
        let pre_cancelled = Arc::new(AtomicBool::new(true));
        let err2 = send_attachment_file_with_progress(
            &sess,
            "123456",
            ThreadKind::Direct,
            Path::new("nonexistent.bin"),
            "",
            AttachmentSendOptions::default(),
            Some(pre_cancelled),
            |_, _, _| {},
        )
        .await
        .unwrap_err();
        assert_eq!(err2.to_string(), UPLOAD_CANCELLED_ERR);
    }

    #[test]
    fn build_voice_forward_payload_matches_zalo_wire_schema_for_direct_and_group() {
        let url = "https://f64-zpg-r.zdn.vn/voice/abc123/voice.m4a";

        // 1. Direct message forward payload
        let (ep_direct, body_direct) = build_voice_forward_payload(
            "842918273645",
            ThreadKind::Direct,
            url,
            18_432,
            1_796_033_635_873,
            "imei-direct-1",
        );
        assert_eq!(ep_direct, "/api/message/forward");
        assert_eq!(body_direct["toId"], "842918273645");
        assert_eq!(body_direct["msgType"], 3);
        assert_eq!(body_direct["zsource"], -1);
        assert_eq!(body_direct["ttl"], 0);
        assert_eq!(body_direct["clientId"], "1796033635873");
        assert_eq!(body_direct["imei"], "imei-direct-1");
        assert!(body_direct.get("grid").is_none());
        assert!(body_direct.get("visibility").is_none());
        let direct_info: Value =
            serde_json::from_str(body_direct["msgInfo"].as_str().unwrap()).unwrap();
        assert_eq!(direct_info["voiceUrl"], url);
        assert_eq!(direct_info["m4aUrl"], url);
        assert_eq!(direct_info["fileSize"], 18_432);

        // 2. Group message forward payload
        let (ep_group, body_group) = build_voice_forward_payload(
            "group_918273645546",
            ThreadKind::Group,
            url,
            24_576,
            1_796_033_635_900,
            "imei-group-1",
        );
        assert_eq!(ep_group, "/api/group/forward");
        assert_eq!(body_group["grid"], "918273645546");
        assert_eq!(body_group["visibility"], 0);
        assert_eq!(body_group["msgType"], 3);
        assert_eq!(body_group["zsource"], -1);
        assert_eq!(body_group["ttl"], 0);
        assert_eq!(body_group["clientId"], "1796033635900");
        assert_eq!(body_group["imei"], "imei-group-1");
        assert!(body_group.get("toId").is_none());
        let group_info: Value =
            serde_json::from_str(body_group["msgInfo"].as_str().unwrap()).unwrap();
        assert_eq!(group_info["voiceUrl"], url);
        assert_eq!(group_info["m4aUrl"], url);
        assert_eq!(group_info["fileSize"], 24_576);

        // 3. Voice size validation
        assert!(validate_voice_bytes(&[]).is_err());
        assert!(validate_voice_bytes(&[0u8; 64]).is_ok());
        assert_eq!(mime_from_extension("voice.m4a"), "audio/mp4");
    }
}
