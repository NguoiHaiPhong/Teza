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

use crate::chat::parser::{
    clean_group_id, normalize_media_url, normalize_ts_ms, pick_str, sticker_image_url,
    PhotoUploadDoneEvent, VoiceUploadDoneEvent,
};
use crate::chat::threads::{ensure_not_expired, is_expired_err, protocol_service_hosts};
use crate::chat::{
    sanitize_text_styles, LinkPreviewDto, MessageDto, MessageMention, PhotoAlbumBundle,
    TextStyleSpanDto, ThreadKind,
};
use crate::session::{
    is_server_clock_calibrated, server_now_ms, Session, SessionError, ShareFileLimits,
};

#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct StickerItem {
    pub id: u64,
    pub cate_id: u64,
    pub sticker_type: u64,
    pub url: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub sticker_sprite_url: String,
    #[serde(default)]
    pub sticker_webp_url: String,
    #[serde(default)]
    pub total_frames: u32,
    #[serde(default)]
    pub duration: u32,
    #[serde(default)]
    pub fkey: u32,
    #[serde(default)]
    pub ext: u32,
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
                ..Default::default()
            })
        })
        .collect()
}

fn json_u64(v: &Value) -> Option<u64> {
    v.as_u64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<u64>().ok()))
}

pub(crate) fn parse_single_sticker_value(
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
            ..Default::default()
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
    let sticker_sprite_url = pick_str(
        it,
        &[
            "stickerSpriteUrl",
            "sticker_sprite_url",
            "stickerGifUrl",
            "sticker_gif_url",
        ],
    )
    .and_then(|u| crate::session::normalize_allowed_media_url(&u).ok())
    .map(|u| u.to_string())
    .unwrap_or_default();
    let sticker_webp_url = pick_str(it, &["stickerWebpUrl", "sticker_webp_url"])
        .and_then(|u| crate::session::normalize_allowed_media_url(&u).ok())
        .map(|u| u.to_string())
        .unwrap_or_default();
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
    let total_frames = it
        .get("totalFrames")
        .or_else(|| it.get("total_frames"))
        .and_then(json_u64)
        .map(|v| v.min(u32::MAX as u64) as u32)
        .unwrap_or(0);
    let duration = it
        .get("duration")
        .and_then(json_u64)
        .map(|v| v.min(u32::MAX as u64) as u32)
        .unwrap_or(0);
    let fkey = it
        .get("fkey")
        .or_else(|| it.get("fKey"))
        .and_then(json_u64)
        .map(|v| v.min(u32::MAX as u64) as u32)
        .unwrap_or(0);
    let ext = it
        .get("ext")
        .and_then(json_u64)
        .map(|v| v.min(u32::MAX as u64) as u32)
        .unwrap_or(0);

    Some(StickerItem {
        id,
        cate_id,
        sticker_type,
        url,
        category: category.to_string(),
        sticker_sprite_url,
        sticker_webp_url,
        total_frames,
        duration,
        fkey,
        ext,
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
            "sugg_list",
            "searchData",
            "search_data",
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

const STICKER_DETAIL_MEM_CACHE_MAX: usize = 512;

#[derive(Default)]
struct StickerDetailMemCache {
    seq: u64,
    entries: HashMap<u64, (u64, StickerItem)>,
}

fn sticker_detail_mem_cache() -> &'static Mutex<StickerDetailMemCache> {
    static CACHE: OnceLock<Mutex<StickerDetailMemCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(StickerDetailMemCache::default()))
}

fn last_healthy_sticker_host() -> &'static Mutex<Option<String>> {
    static HOST: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    HOST.get_or_init(|| Mutex::new(None))
}

fn record_healthy_sticker_host(host: &str) {
    let clean = host.trim().trim_end_matches('/');
    if clean.is_empty() {
        return;
    }
    let mut guard = last_healthy_sticker_host()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *guard = Some(clean.to_string());
}

/// Seed the process-wide in-memory sticker metadata cache so subsequent sticker
/// suggestions hydrate `cate_id` and animated sprite URLs in 0ms without hitting
/// `/api/message/sticker/sticker_detail`.
pub fn seed_sticker_detail_mem_cache(items: &[StickerItem]) {
    let mut guard = sticker_detail_mem_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    for item in items {
        if item.id == 0
            || (item.cate_id == 0
                && item.sticker_sprite_url.is_empty()
                && item.sticker_webp_url.is_empty())
        {
            continue;
        }
        guard.seq = guard.seq.wrapping_add(1);
        let seq = guard.seq;
        guard.entries.insert(item.id, (seq, item.clone()));
    }
    while guard.entries.len() > STICKER_DETAIL_MEM_CACHE_MAX {
        if let Some(oldest_id) = guard
            .entries
            .iter()
            .min_by_key(|(_, (s, _))| *s)
            .map(|(id, _)| *id)
        {
            guard.entries.remove(&oldest_id);
        } else {
            break;
        }
    }
}

fn cached_sticker_detail(sticker_id: u64) -> Option<StickerItem> {
    if sticker_id == 0 {
        return None;
    }
    let mut guard = sticker_detail_mem_cache()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let next_seq = guard.seq.wrapping_add(1);
    if let Some((seq, item)) = guard.entries.get_mut(&sticker_id) {
        *seq = next_seq;
        let cloned = item.clone();
        guard.seq = next_seq;
        Some(cloned)
    } else {
        None
    }
}

/// Adaptive `(primary_timeout, legacy_timeout, detail_timeout, max_concurrent)` tuple
/// tuned for direct connections vs Relay/proxy tunnels where `pool_max_idle_per_host(0)`
/// performs a fresh SOCKS5/CONNECT + DNS + TLS handshake per HTTP request.
pub(crate) fn sticker_suggest_timeouts(relay_enabled: bool) -> (Duration, Duration, Duration, usize) {
    if relay_enabled {
        (
            Duration::from_secs(10),
            Duration::from_secs(7),
            Duration::from_secs(5),
            3,
        )
    } else {
        (
            Duration::from_secs(7),
            Duration::from_secs(5),
            Duration::from_secs(4),
            4,
        )
    }
}

fn sticker_suggest_hosts(session: &Session) -> Vec<String> {
    let mut hosts = protocol_service_hosts(session, "sticker");
    let primary = session.domains.sticker.trim().trim_end_matches('/');
    if !primary.is_empty()
        && crate::session::is_allowed_zalo_http_url(primary)
        && !hosts.iter().any(|h| h == primary)
    {
        hosts.insert(0, primary.to_string());
    }
    let preferred = last_healthy_sticker_host()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    if let Some(pref) = preferred {
        if let Some(pos) = hosts.iter().position(|h| h == &pref) {
            if pos > 0 {
                let h = hosts.remove(pos);
                hosts.insert(0, h);
            }
        }
    }
    hosts
}

fn should_retry_transient_suggest_error(err: &anyhow::Error) -> bool {
    if is_expired_err(err) {
        return false;
    }
    let lower = err.to_string().to_ascii_lowercase();
    if lower.contains("timeout")
        || lower.contains("timed out")
        || lower.contains("ruleset")
        || lower.contains("0x02")
        || lower.contains("407")
        || lower.contains("proxy auth")
        || lower.contains("host không hợp lệ")
    {
        return false;
    }
    lower.contains("connection reset")
        || lower.contains("unexpected eof")
        || lower.contains("early eof")
        || lower.contains("broken pipe")
        || lower.contains("incomplete message")
        || lower.contains("closed before message completed")
        || lower.contains("connection aborted")
}

fn should_try_legacy_after_primary_failure(err: &anyhow::Error) -> bool {
    if is_expired_err(err) {
        return false;
    }
    match err.downcast_ref::<SessionError>() {
        Some(SessionError::Http { status, .. }) => matches!(*status, 400 | 404 | 405 | 410 | 501),
        Some(SessionError::Protocol { .. }) => true,
        _ => false,
    }
}

fn sanitize_suggest_error_for_log(err: &anyhow::Error) -> String {
    let raw = err.to_string();
    let mut cleaned = String::with_capacity(raw.len().min(180));
    let mut chars = raw.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '?' {
            cleaned.push_str("?[redacted]");
            while let Some(&nc) = chars.peek() {
                if nc.is_whitespace() || matches!(nc, '"' | '\'' | ')' | ']' | '}') {
                    break;
                }
                chars.next();
            }
            continue;
        }
        cleaned.push(if c.is_control() { ' ' } else { c });
        if cleaned.len() >= 180 {
            cleaned.push_str("...");
            break;
        }
    }
    cleaned.split_whitespace().collect::<Vec<_>>().join(" ")
}

async fn fetch_sticker_detail(
    session: &Session,
    sticker_id: u64,
    category: &str,
) -> Option<StickerItem> {
    if sticker_id == 0 {
        return None;
    }
    if let Some(mut hit) = cached_sticker_detail(sticker_id) {
        if !category.is_empty() {
            hit.category = category.to_string();
        }
        return Some(hit);
    }
    let hosts = sticker_suggest_hosts(session);
    if hosts.is_empty() {
        return None;
    }
    let body = obj(&[("sid", json!(sticker_id))]);
    let params = session.encoded_params(&body).ok()?;
    let common = session.common_params();
    let (_, _, detail_timeout, _) = sticker_suggest_timeouts(session.relay.enabled);

    for host in &hosts {
        let url = format!(
            "{}/api/message/sticker/sticker_detail?{common}&params={params}",
            host.trim_end_matches('/')
        );
        for attempt in 0..2 {
            match session.get_json_with_timeout(&url, detail_timeout).await {
                Ok(raw) => {
                    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                    if ensure_not_expired(&dec).is_err() {
                        return None;
                    }
                    let err_code = dec.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                    if err_code != 0 {
                        break;
                    }
                    record_healthy_sticker_host(host);
                    if let Some(parsed) = parse_sticker_detail_item(&dec, sticker_id, category) {
                        seed_sticker_detail_mem_cache(std::slice::from_ref(&parsed));
                        return Some(parsed);
                    }
                    return None;
                }
                Err(err) => {
                    if is_expired_err(&err) {
                        return None;
                    }
                    if attempt == 0 && should_retry_transient_suggest_error(&err) {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    }
                    break;
                }
            }
        }
    }
    None
}

fn merge_hydrated_sticker(slot: &mut StickerItem, hydrated: StickerItem) {
    if hydrated.cate_id > 0 {
        slot.cate_id = hydrated.cate_id;
    }
    if hydrated.sticker_type > 0 {
        slot.sticker_type = hydrated.sticker_type;
    }
    if crate::session::is_allowed_media_url(&hydrated.url) {
        slot.url = hydrated.url;
    }
    if !hydrated.sticker_sprite_url.is_empty() {
        slot.sticker_sprite_url = hydrated.sticker_sprite_url;
    }
    if !hydrated.sticker_webp_url.is_empty() {
        slot.sticker_webp_url = hydrated.sticker_webp_url;
    }
    if hydrated.total_frames > 0 {
        slot.total_frames = hydrated.total_frames;
    }
    if hydrated.duration > 0 {
        slot.duration = hydrated.duration;
    }
    if hydrated.fkey > 0 {
        slot.fkey = hydrated.fkey;
    }
    if hydrated.ext > 0 {
        slot.ext = hydrated.ext;
    }
}

async fn hydrate_missing_sticker_details(
    session: &Session,
    mut items: Vec<StickerItem>,
    max_hydrate: usize,
) -> Vec<StickerItem> {
    let mut pending_indices: Vec<(usize, u64, String)> = Vec::new();
    for (idx, it) in items.iter_mut().enumerate() {
        if it.cate_id > 0 || it.id <= 30 {
            if it.cate_id > 0 {
                seed_sticker_detail_mem_cache(std::slice::from_ref(it));
            }
            continue;
        }
        if let Some(hit) = cached_sticker_detail(it.id) {
            merge_hydrated_sticker(it, hit);
            continue;
        }
        if pending_indices.len() < max_hydrate {
            pending_indices.push((idx, it.id, it.category.clone()));
        }
    }
    if pending_indices.is_empty() {
        return items;
    }
    let (_, _, _, max_concurrent) = sticker_suggest_timeouts(session.relay.enabled);
    let sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent));
    let mut set = tokio::task::JoinSet::new();
    for (idx, sid, cat) in pending_indices {
        let sess_c = session.clone_shallow();
        let sem_c = Arc::clone(&sem);
        set.spawn(async move {
            let _permit = sem_c.acquire_owned().await.ok();
            (idx, fetch_sticker_detail(&sess_c, sid, &cat).await)
        });
    }
    while let Some(res) = set.join_next().await {
        if let Ok((idx, Some(hydrated))) = res {
            if let Some(slot) = items.get_mut(idx) {
                merge_hydrated_sticker(slot, hydrated);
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

/// Normalize a sticker suggestion query key (trim, collapse inner whitespace, lowercase).
pub fn normalize_sticker_suggest_key(keyword: &str) -> String {
    keyword
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

/// Lowercase, normalize whitespace, and strip Vietnamese diacritics for fuzzy local matching.
pub fn fold_vietnamese_for_search(input: &str) -> String {
    let norm = normalize_sticker_suggest_key(input);
    strip_vietnamese_diacritics(&norm)
}

/// Map common Vietnamese / Korean / English shorthand phrases into a canonical emotion bucket
/// (`thanks`, `haha`, `ok`, `hi`, `love`, `cry`, `angry`, `sleep`, `bye`, `happy`, `sorry`,
/// `cute`, `eat`, `tired`, `good`).
pub fn canonical_emotion_bucket(keyword: &str) -> Option<&'static str> {
    let folded = fold_vietnamese_for_search(keyword);
    if folded.is_empty() {
        return None;
    }
    match folded.as_str() {
        "tks" | "tk" | "ty" | "thx" | "cam on" | "camon" | "thank" | "thanks" | "thank you"
        | "감사" | "감사합니다" | "감사해요" | "고마워" | "고마워요" | "ㄱㅅ" => {
            Some("thanks")
        }
        "hihi" | "hehe" | "kaka" | "kkk" | "haha" | "hahaha" | "cuoi" | "lol" | "lmao"
        | "ㅋㅋ" | "ㅋㅋㅋ" | "ㅎㅎ" | "ㅎㅎㅎ" => Some("haha"),
        "okie" | "oke" | "okela" | "oki" | "ok" | "duoc" | "dc" | "알겠어" | "알겠습니다"
        | "오케이" | "ㅇㅋ" | "네" | "응" => Some("ok"),
        "chao" | "xin chao" | "alo" | "helo" | "hello" | "hey" | "hi" | "안녕"
        | "안녕하세요" | "하이" | "ㅎㅇ" => Some("hi"),
        "yeu" | "iu" | "thuong" | "tim" | "love" | "사랑" | "사랑해" | "좋아" | "좋아해" => {
            Some("love")
        }
        "buon" | "bun" | "khoc" | "huhu" | "sad" | "cry" | "ㅠㅠ" | "ㅜㅜ" | "슬퍼"
        | "울어" => Some("cry"),
        "gian" | "tuc" | "cay" | "angry" | "화나" | "짜증" => Some("angry"),
        "ngu" | "ngu ngon" | "g9" | "gn" | "good night" | "sleep" | "잘자" | "굿나잇"
        | "졸려" => Some("sleep"),
        "tam biet" | "pp" | "bai" | "bye" | "goodbye" | "바이" | "잘가" | "안녕히" => {
            Some("bye")
        }
        "chuc mung" | "cmsn" | "hpbd" | "vui" | "tuyet" | "happy" | "축하" | "축하해"
        | "행복" => Some("happy"),
        "xin loi" | "sr" | "xl" | "sorry" | "미안" | "미안해" | "죄송" | "죄송합니다" => {
            Some("sorry")
        }
        "de thuong" | "xinh" | "cute" | "귀여워" | "귀엽" => Some("cute"),
        "doi" | "an" | "eat" | "배고파" | "밥" => Some("eat"),
        "met" | "chan" | "tired" | "피곤" | "피곤해" => Some("tired"),
        "good" | "tot" | "hay" | "chuan" | "đỉnh" | "dinh" | "좋아요" | "굿" => {
            Some("good")
        }
        _ => None,
    }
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

#[derive(Debug, Clone, Default, serde::Serialize, serde::Deserialize)]
pub struct StickerSuggestBundle {
    pub stickers: Vec<StickerItem>,
    #[serde(default)]
    pub gifs: Vec<GifItem>,
    #[serde(default)]
    pub matched_keyword: Option<String>,
}

const BUILTIN_SENTENCE_SUGGEST_TRIGGERS: &[&str] = &[
    "cảm ơn",
    "cam on",
    "thank you",
    "thanks",
    "tks",
    "thx",
    "xin lỗi",
    "xin loi",
    "sorry",
    "ngủ ngon",
    "ngu ngon",
    "good night",
    "chúc mừng",
    "chuc mung",
    "sinh nhật",
    "sinh nhat",
    "happy birthday",
    "tạm biệt",
    "tam biet",
    "goodbye",
    "bye",
    "xin chào",
    "xin chao",
    "chào buổi sáng",
    "chao buoi sang",
    "good morning",
    "hello",
    "chào",
    "chao",
    "dễ thương",
    "de thuong",
    "cute",
    "cố lên",
    "co len",
    "fighting",
    "buồn cười",
    "buon cuoi",
    "haha",
    "hahaha",
    "hihi",
    "hehe",
    "huhu",
    "buồn",
    "buon",
    "khóc",
    "khoc",
    "tức giận",
    "tuc gian",
    "giận",
    "gian",
    "đói bụng",
    "doi bung",
    "ăn cơm",
    "an com",
    "mệt quá",
    "met qua",
    "mệt",
    "met",
    "chán",
    "chan",
    "yêu",
    "yeu",
    "thương",
    "thuong",
    "love",
    "okie",
    "okela",
    "oke",
    "ok",
    "được",
    "duoc",
    "tuyệt vời",
    "tuyet voi",
    "xuất sắc",
    "xuat sac",
    "chờ chút",
    "cho chut",
    "đợi chút",
    "doi chut",
    "nhớ",
    "nho",
    "uống cà phê",
    "ca phe",
    "cafe",
    "trà sữa",
    "tra sua",
    "nhậu",
    "nhau",
    "cuối tuần",
    "cuoi tuan",
    "감사합니다",
    "감사해요",
    "고마워",
    "고마워요",
    "안녕하세요",
    "안녕",
    "죄송합니다",
    "미안해",
    "미안",
    "사랑해",
    "좋아요",
    "알겠습니다",
    "알겠어",
    "수고했어요",
    "수고",
    "화이팅",
    "파이팅",
    "잘자",
    "굿나잇",
    "축하해",
    "축하",
    "배고파",
    "피곤해",
    "ㅋㅋㅋ",
    "ㅋㅋ",
    "ㅎㅎㅎ",
    "ㅎㅎ",
    "ㅠㅠ",
    "ㅜㅜ",
];

fn collect_keyword_strings_from_value(val: &Value, out: &mut Vec<String>) {
    match val {
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.starts_with('[') || trimmed.starts_with('{') {
                if let Ok(parsed) = serde_json::from_str::<Value>(trimmed) {
                    collect_keyword_strings_from_value(&parsed, out);
                    return;
                }
            }
            for part in trimmed.split([',', ';', '\n']) {
                let norm = normalize_sticker_suggest_key(part);
                if !norm.is_empty() && norm.chars().count() <= 40 {
                    out.push(norm);
                }
            }
        }
        Value::Array(arr) => {
            for item in arr {
                collect_keyword_strings_from_value(item, out);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                if matches!(
                    k.as_str(),
                    "keywords" | "word_search" | "wordSearch" | "list" | "items" | "data"
                ) {
                    collect_keyword_strings_from_value(v, out);
                } else {
                    let norm = normalize_sticker_suggest_key(k);
                    if !norm.is_empty() && norm.chars().count() <= 40 {
                        out.push(norm);
                    }
                    if v.is_string() || v.is_array() {
                        collect_keyword_strings_from_value(v, out);
                    }
                }
            }
        }
        _ => {}
    }
}

/// Parse Zalo PC `/api/message/sticker/suggest/keywords` (`11740`) response payload
/// (`data.keywords` and `data.word_search`) into a normalized, deduplicated keyword list.
pub fn parse_sticker_suggest_keywords(dec: &Value) -> Vec<String> {
    let data_node: Value = match dec.get("data") {
        Some(Value::String(s)) => {
            serde_json::from_str::<Value>(s.trim()).unwrap_or_else(|_| Value::String(s.clone()))
        }
        Some(v) => v.clone(),
        None => dec.clone(),
    };
    let mut raw = Vec::new();
    if let Some(obj) = data_node.as_object() {
        for key in ["keywords", "word_search", "wordSearch", "list", "items"] {
            if let Some(v) = obj.get(key) {
                collect_keyword_strings_from_value(v, &mut raw);
            }
        }
        if raw.is_empty() {
            collect_keyword_strings_from_value(&data_node, &mut raw);
        }
    } else {
        collect_keyword_strings_from_value(&data_node, &mut raw);
    }
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::with_capacity(raw.len().min(4096));
    for kw in raw {
        if seen.insert(kw.clone()) {
            out.push(kw);
            if out.len() >= 4096 {
                break;
            }
        }
    }
    out
}

/// Fetch Zalo PC's official suggestion keyword dictionary via
/// `GET /api/message/sticker/suggest/keywords` (`11740`).
pub async fn fetch_sticker_suggest_keywords(session: &Session) -> Result<Vec<String>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let hosts = sticker_suggest_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Chưa có địa chỉ máy chủ sticker");
    }
    let body = obj(&[("imei", json!(session.imei))]);
    let params = session.encoded_params(&body)?;
    let common = session.common_params();
    let (timeout, _, _, _) = sticker_suggest_timeouts(session.relay.enabled);
    let mut last_err: Option<anyhow::Error> = None;

    for host in &hosts {
        let base = host.trim_end_matches('/');
        let url = format!("{base}/api/message/sticker/suggest/keywords?{common}&params={params}");
        match session.get_json_with_timeout(&url, timeout).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                ensure_not_expired(&dec)?;
                let err_code = dec.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                if err_code != 0 {
                    last_err = Some(
                        SessionError::Protocol {
                            code: err_code,
                            message: dec
                                .get("error_message")
                                .and_then(Value::as_str)
                                .unwrap_or("Sticker keywords API error")
                                .to_string(),
                        }
                        .into(),
                    );
                    continue;
                }
                record_healthy_sticker_host(base);
                return Ok(parse_sticker_suggest_keywords(&dec));
            }
            Err(err) => {
                if is_expired_err(&err) {
                    return Err(err);
                }
                last_err = Some(err);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không tải được danh sách từ khóa sticker")))
}

/// Match a natural typed phrase (e.g. `"ok cảm ơn anh nhé"`, `"chúc ngủ ngon nha"`) against
/// Zalo's keyword dictionary (and built-in Vietnamese/Korean/English triggers) using a
/// Zalo PC-style sliding window over the trailing words (longest match wins, checking both
/// Vietnamese accented and diacritic-stripped forms).
pub fn extract_matched_suggest_keyword(
    input: &str,
    known_keywords: Option<&std::collections::HashSet<String>>,
) -> Option<String> {
    let norm = normalize_sticker_suggest_key(input);
    if norm.is_empty() {
        return None;
    }
    let is_known = |cand: &str| -> bool {
        if let Some(dict) = known_keywords {
            if dict.contains(cand) {
                return true;
            }
        }
        BUILTIN_SENTENCE_SUGGEST_TRIGGERS.contains(&cand) || canonical_emotion_bucket(cand).is_some()
    };

    let words_raw: Vec<&str> = norm.split_whitespace().collect();
    if words_raw.is_empty() {
        return None;
    }
    // Keep up to the last 6 words (Zalo PC checks trailing window on sentences).
    let tail_raw: Vec<String> = words_raw
        .iter()
        .rev()
        .take(6)
        .rev()
        .map(|w| {
            w.trim_matches(|c: char| {
                matches!(
                    c,
                    '.' | ',' | '!' | '?' | ';' | ':' | '"' | '\'' | '(' | ')' | '[' | ']' | '~'
                )
            })
            .to_string()
        })
        .filter(|w| !w.is_empty())
        .collect();
    if tail_raw.is_empty() {
        return None;
    }
    let tail_folded: Vec<String> = tail_raw
        .iter()
        .map(|w| strip_vietnamese_diacritics(w))
        .collect();

    let n = tail_raw.len();
    // 1. Prefer trailing suffix matches (longest first, matching Zalo PC's `getSuggestionFromSentences`).
    for start in 0..n {
        let accented = tail_raw[start..n].join(" ");
        if is_known(&accented) {
            return Some(accented);
        }
        let folded = tail_folded[start..n].join(" ");
        if is_known(&folded) {
            return Some(folded);
        }
    }
    // 2. If trailing words are politeness particles ("nhé", "nha", "ạ", "anh", "em", "ơi"),
    // scan longest interior sub-phrases from right to left (e.g., "cảm ơn anh nhé" -> "cảm ơn").
    if n >= 2 {
        for win in (1..n).rev() {
            for start in (0..=(n - win)).rev() {
                let accented = tail_raw[start..start + win].join(" ");
                if is_known(&accented) {
                    return Some(accented);
                }
                let folded = tail_folded[start..start + win].join(" ");
                if is_known(&folded) {
                    return Some(folded);
                }
            }
        }
    }
    None
}

struct SuggestEndpointRequest<'a> {
    endpoint_path: &'a str,
    endpoint_label: &'a str,
    timeout: Duration,
    category: &'a str,
    kw_len: usize,
    parse_gifs: bool,
}

async fn call_sticker_suggest_endpoint(
    session: &Session,
    hosts: &[String],
    params: &str,
    req: SuggestEndpointRequest<'_>,
) -> Result<(Vec<StickerItem>, Vec<GifItem>)> {
    let common = session.common_params();
    let clean_path = req.endpoint_path.trim_start_matches('/');
    let mut last_err: Option<anyhow::Error> = None;

    for host in hosts {
        let base = host.trim_end_matches('/');
        let url = format!("{base}/{clean_path}?{common}&params={params}");
        let started = Instant::now();
        for attempt in 0..2 {
            match session.get_json_with_timeout(&url, req.timeout).await {
                Ok(raw) => {
                    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                    ensure_not_expired(&dec)?;
                    let err_code = dec.get("error_code").and_then(Value::as_i64).unwrap_or(0);
                    if err_code != 0 {
                        // Zalo returns error_code=212 ("Không tìm thấy") on `/sticker/search`
                        // when no stickers match the typed keyword — treat it as an empty hit.
                        if req.endpoint_label == "search" && err_code == 212 {
                            record_healthy_sticker_host(base);
                            return Ok((Vec::new(), Vec::new()));
                        }
                        let msg = dec
                            .get("error_message")
                            .and_then(Value::as_str)
                            .unwrap_or("Sticker suggest API error")
                            .to_string();
                        let err: anyhow::Error = SessionError::Protocol {
                            code: err_code,
                            message: msg,
                        }
                        .into();
                        eprintln!(
                            "[teza][sticker-suggest] {} rejected host={base} relay={} elapsed_ms={} kw_len={} error_code={err_code} err={}",
                            req.endpoint_label,
                            session.relay.enabled,
                            started.elapsed().as_millis(),
                            req.kw_len,
                            sanitize_suggest_error_for_log(&err)
                        );
                        last_err = Some(err);
                        break;
                    }
                    record_healthy_sticker_host(base);
                    let items = parse_sticker_response_items(&dec, req.category);
                    let gifs = if req.parse_gifs {
                        parse_gif_response_items(&dec, req.category)
                    } else {
                        Vec::new()
                    };
                    return Ok((items, gifs));
                }
                Err(err) => {
                    if is_expired_err(&err) {
                        return Err(err);
                    }
                    if attempt == 0 && should_retry_transient_suggest_error(&err) {
                        tokio::time::sleep(Duration::from_millis(200)).await;
                        continue;
                    }
                    eprintln!(
                        "[teza][sticker-suggest] {} failed host={base} relay={} elapsed_ms={} kw_len={} err={}",
                        req.endpoint_label,
                        session.relay.enabled,
                        started.elapsed().as_millis(),
                        req.kw_len,
                        sanitize_suggest_error_for_log(&err)
                    );
                    last_err = Some(err);
                    break;
                }
            }
        }
    }

    Err(last_err.unwrap_or_else(|| {
        anyhow::anyhow!("Không có máy chủ sticker khả dụng cho {clean_path}")
    }))
}

/// Full-catalog sticker search (`GET /api/message/sticker/search`, `11747`) matching Zalo PC 26.11.12
/// `searchSticker(keyword, limit = 40, srcType = 0)` — returns up to 40 diverse stickers across packs.
async fn fetch_sticker_search_result(
    session: &Session,
    keyword: &str,
    limit: usize,
    category: &str,
    hydrate_limit: usize,
) -> Result<Vec<StickerItem>> {
    let hosts = sticker_suggest_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Chưa có địa chỉ máy chủ sticker");
    }
    let kw_len = keyword.chars().count();
    let (primary_timeout, _, _, _) = sticker_suggest_timeouts(session.relay.enabled);
    let safe_limit = limit.clamp(10, 40);
    let body = obj(&[
        ("keyword", json!(keyword)),
        ("limit", json!(safe_limit)),
        ("srcType", json!(0)),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let (items, _) = call_sticker_suggest_endpoint(
        session,
        &hosts,
        &params,
        SuggestEndpointRequest {
            endpoint_path: "api/message/sticker/search",
            endpoint_label: "search",
            timeout: primary_timeout,
            category,
            kw_len,
            parse_gifs: false,
        },
    )
    .await?;
    Ok(hydrate_missing_sticker_details(session, items, hydrate_limit).await)
}

async fn fetch_sticker_suggest_bundle(
    session: &Session,
    keyword: &str,
    category: &str,
    hydrate_limit: usize,
) -> Result<(Vec<StickerItem>, Vec<GifItem>)> {
    let hosts = sticker_suggest_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Chưa có địa chỉ máy chủ sticker");
    }
    let kw_len = keyword.chars().count();
    let (primary_timeout, legacy_timeout, _, _) = sticker_suggest_timeouts(session.relay.enabled);

    // Primary endpoint: modern Zalo Web/PC sticker suggest endpoint (`/suggest/stickers`, `11741`)
    let primary_body = obj(&[
        ("keyword", json!(keyword)),
        ("gif", json!(1)),
        ("guggy", json!(0)),
        ("imei", json!(session.imei)),
    ]);
    let primary_params = session.encoded_params(&primary_body)?;
    match call_sticker_suggest_endpoint(
        session,
        &hosts,
        &primary_params,
        SuggestEndpointRequest {
            endpoint_path: "api/message/sticker/suggest/stickers",
            endpoint_label: "primary",
            timeout: primary_timeout,
            category,
            kw_len,
            parse_gifs: true,
        },
    )
    .await
    {
        Ok((items, gifs)) if !items.is_empty() => {
            let hydrated = hydrate_missing_sticker_details(session, items, hydrate_limit).await;
            Ok((hydrated, gifs))
        }
        Ok((_empty, gifs)) => {
            // Primary `/suggest/stickers` answered cleanly (`error_code == 0`) with 0 stickers.
            // Do not hammer the retired legacy `/api/message/sticker/suggest` (HTTP 404) endpoint
            // on every unmatched keyword.
            Ok((Vec::new(), gifs))
        }
        Err(err) => {
            if is_expired_err(&err) || !should_try_legacy_after_primary_failure(&err) {
                return Err(err);
            }
            let legacy_body = obj(&[("keyword", json!(keyword)), ("imei", json!(session.imei))]);
            let legacy_params = session.encoded_params(&legacy_body)?;
            let (items, _) = call_sticker_suggest_endpoint(
                session,
                &hosts,
                &legacy_params,
                SuggestEndpointRequest {
                    endpoint_path: "api/message/sticker/suggest",
                    endpoint_label: "legacy",
                    timeout: legacy_timeout,
                    category,
                    kw_len,
                    parse_gifs: false,
                },
            )
            .await?;
            let hydrated = hydrate_missing_sticker_details(session, items, hydrate_limit).await;
            Ok((hydrated, Vec::new()))
        }
    }
}

async fn fetch_sticker_suggest_result(
    session: &Session,
    keyword: &str,
    category: &str,
    hydrate_limit: usize,
) -> Result<Vec<StickerItem>> {
    let (items, _) =
        fetch_sticker_suggest_bundle(session, keyword, category, hydrate_limit).await?;
    Ok(items)
}

fn merge_unique_stickers(
    dest: &mut Vec<StickerItem>,
    seen: &mut std::collections::HashSet<u64>,
    incoming: Vec<StickerItem>,
    cap: usize,
) {
    for item in incoming {
        if dest.len() >= cap {
            break;
        }
        if item.id > 0 && seen.insert(item.id) {
            dest.push(item);
        }
    }
}

fn merge_unique_gifs(
    dest: &mut Vec<GifItem>,
    seen: &mut std::collections::HashSet<String>,
    incoming: Vec<GifItem>,
    cap: usize,
) {
    for g in incoming {
        if dest.len() >= cap {
            break;
        }
        let key = g.url.to_ascii_lowercase();
        if !key.is_empty() && seen.insert(key) {
            dest.push(g);
        }
    }
}

pub async fn list_stickers_with_buckets(
    session: &Session,
    recent: Vec<StickerItem>,
) -> Result<(Vec<StickerItem>, Vec<(String, Vec<StickerItem>)>)> {
    let mut out = Vec::new();
    let mut buckets: Vec<(String, Vec<StickerItem>)> = Vec::new();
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
            "haha", "hi", "love", "ok", "cry", "thanks", "angry", "happy", "cute", "bye", "good",
        ];
        let (_, _, _, max_concurrent) = sticker_suggest_timeouts(session.relay.enabled);
        let sem = Arc::new(tokio::sync::Semaphore::new(max_concurrent));
        let mut set = tokio::task::JoinSet::new();
        for kw in keywords {
            let sess_c = session.clone_shallow();
            let kw_s = kw.to_string();
            let sem_c = Arc::clone(&sem);
            set.spawn(async move {
                let _permit = sem_c.acquire_owned().await.ok();
                let res = fetch_sticker_suggest_result(&sess_c, &kw_s, "Gợi ý", 6).await;
                (kw_s, res)
            });
        }
        while let Some(res) = set.join_next().await {
            if let Ok((kw_s, Ok(items))) = res {
                if !kw_s.is_empty() && !items.is_empty() {
                    buckets.push((kw_s, items.clone()));
                }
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
    Ok((out, buckets))
}

pub async fn list_stickers(session: &Session, recent: Vec<StickerItem>) -> Result<Vec<StickerItem>> {
    let (items, _) = list_stickers_with_buckets(session, recent).await?;
    Ok(items)
}

pub async fn search_stickers(session: &Session, keyword: &str) -> Result<Vec<StickerItem>> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() {
        return list_stickers(session, Vec::new()).await;
    }
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let mut out = Vec::new();
    let mut seen = std::collections::HashSet::new();

    // 1. Primary full-catalog search (`/api/message/sticker/search`, `11747`, limit 40)
    match fetch_sticker_search_result(session, trimmed, 40, "Tìm kiếm", 24).await {
        Ok(items) => merge_unique_stickers(&mut out, &mut seen, items, 40),
        Err(err) if is_expired_err(&err) => return Err(err),
        Err(search_err) => {
            // Fall back to `/suggest/stickers` if `/sticker/search` is rejected/fails
            match fetch_sticker_suggest_result(session, trimmed, "Tìm kiếm", 20).await {
                Ok(items) => merge_unique_stickers(&mut out, &mut seen, items, 40),
                Err(err) if is_expired_err(&err) => return Err(err),
                Err(_) => return Err(search_err),
            }
        }
    }

    // 2. Supplement with `/suggest/stickers` when search returned fewer than 16 stickers
    if out.len() < 16 {
        match fetch_sticker_suggest_result(session, trimmed, "Tìm kiếm", 16).await {
            Ok(items) => merge_unique_stickers(&mut out, &mut seen, items, 40),
            Err(err) if is_expired_err(&err) => return Err(err),
            Err(_) => {}
        }
    }

    // 3. Merge canonical synonym results when still thin (< 12)
    if out.len() < 12 {
        for fallback in canonical_sticker_fallback_keywords(trimmed).into_iter().take(2) {
            match fetch_sticker_search_result(session, &fallback, 32, "Tìm kiếm", 16).await {
                Ok(items) => merge_unique_stickers(&mut out, &mut seen, items, 40),
                Err(err) if is_expired_err(&err) => return Err(err),
                Err(_) => {}
            }
            if out.len() < 12 {
                match fetch_sticker_suggest_result(session, &fallback, "Tìm kiếm", 12).await {
                    Ok(items) => merge_unique_stickers(&mut out, &mut seen, items, 40),
                    Err(err) if is_expired_err(&err) => return Err(err),
                    Err(_) => {}
                }
            }
            if out.len() >= 18 {
                break;
            }
        }
    }
    Ok(out)
}

/// Rich real-time sticker + GIF suggestion query while typing in the composer.
///
/// Combines:
/// 1. Zalo PC sliding-window keyword extraction (`suggest/keywords` dictionary + built-in triggers)
/// 2. `/api/message/sticker/suggest/stickers` (`11741`) returning both `sugg_sticker` and `sugg_gif`
/// 3. `/api/message/sticker/search` (`11747`, limit 40) supplementation when `/suggest/stickers` is sparse
/// 4. Canonical synonym merging when results remain thin (< 10)
///
/// Still distinguishes genuine empty server responses (`Ok(empty)`) from network/timeout/Relay
/// failures (`Err(...)`) so callers never poison negative caches.
pub async fn suggest_stickers_rich(
    session: &Session,
    keyword: &str,
    limit: usize,
    known_keywords: Option<&std::collections::HashSet<String>>,
) -> Result<StickerSuggestBundle> {
    let trimmed = keyword.trim();
    let max_items = limit.clamp(1, 40);
    let max_gifs = 8usize;
    if trimmed.is_empty() || trimmed.chars().count() > 64 {
        return Ok(StickerSuggestBundle::default());
    }
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }

    let matched_kw = extract_matched_suggest_keyword(trimmed, known_keywords);
    let word_count = trimmed.split_whitespace().count();
    let effective_kw: String = match matched_kw.as_deref() {
        Some(m) if word_count >= 3 || trimmed.chars().count() > 24 => m.to_string(),
        _ => trimmed.to_string(),
    };
    let hydrate_limit = max_items.min(24);

    let mut stickers: Vec<StickerItem> = Vec::new();
    let mut seen_stickers: std::collections::HashSet<u64> = std::collections::HashSet::new();
    let mut gifs: Vec<GifItem> = Vec::new();
    let mut seen_gifs: std::collections::HashSet<String> = std::collections::HashSet::new();

    // 1. Primary `/suggest/stickers` (propagates network/timeout/expired errors immediately)
    let (primary_stks, primary_gifs) =
        fetch_sticker_suggest_bundle(session, &effective_kw, "Gợi ý", hydrate_limit).await?;
    merge_unique_stickers(&mut stickers, &mut seen_stickers, primary_stks, max_items);
    merge_unique_gifs(&mut gifs, &mut seen_gifs, primary_gifs, max_gifs);

    // 2. If literal phrase had <= 2 words and returned sparse results, also try matched dictionary trigger
    if stickers.len() < max_items.min(12) {
        if let Some(ref m) = matched_kw {
            if !m.eq_ignore_ascii_case(&effective_kw) {
                match fetch_sticker_suggest_bundle(session, m, "Gợi ý", hydrate_limit).await {
                    Ok((stks, gf)) => {
                        merge_unique_stickers(&mut stickers, &mut seen_stickers, stks, max_items);
                        merge_unique_gifs(&mut gifs, &mut seen_gifs, gf, max_gifs);
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
        }
    }

    // 3. Supplement with full-catalog `/api/message/sticker/search` (`11747`) whenever sparse
    let search_target = max_items.min(18);
    if stickers.len() < search_target {
        let search_kw = matched_kw.as_deref().unwrap_or(&effective_kw);
        let remaining_hydrate = hydrate_limit.saturating_sub(stickers.len()).max(8);
        match fetch_sticker_search_result(
            session,
            search_kw,
            max_items.clamp(24, 40),
            "Gợi ý",
            remaining_hydrate,
        )
        .await
        {
            Ok(extra) => merge_unique_stickers(&mut stickers, &mut seen_stickers, extra, max_items),
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(_) => {}
        }
    }

    // 4. Merge canonical synonyms when results are still thin (< 10) instead of only when == 0
    if stickers.len() < max_items.min(10) {
        let fallback_source = matched_kw.as_deref().unwrap_or(&effective_kw);
        for fallback in canonical_sticker_fallback_keywords(fallback_source)
            .into_iter()
            .take(2)
        {
            if fallback.eq_ignore_ascii_case(&effective_kw) {
                continue;
            }
            let remaining_hydrate = hydrate_limit.saturating_sub(stickers.len()).max(6);
            match fetch_sticker_suggest_bundle(session, &fallback, "Gợi ý", remaining_hydrate).await
            {
                Ok((stks, gf)) => {
                    merge_unique_stickers(&mut stickers, &mut seen_stickers, stks, max_items);
                    merge_unique_gifs(&mut gifs, &mut seen_gifs, gf, max_gifs);
                }
                Err(e) if is_expired_err(&e) => return Err(e),
                Err(e) if stickers.is_empty() && gifs.is_empty() => return Err(e),
                Err(_) => {}
            }
            if stickers.len() < max_items.min(14) {
                match fetch_sticker_search_result(
                    session,
                    &fallback,
                    max_items.clamp(24, 40),
                    "Gợi ý",
                    8,
                )
                .await
                {
                    Ok(extra) => {
                        merge_unique_stickers(&mut stickers, &mut seen_stickers, extra, max_items)
                    }
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
            if stickers.len() >= max_items.min(16) {
                break;
            }
        }
    }

    stickers.truncate(max_items);
    gifs.truncate(max_gifs);
    Ok(StickerSuggestBundle {
        stickers,
        gifs,
        matched_keyword: matched_kw,
    })
}

/// Fast real-time sticker suggestion query while typing in the composer.
pub async fn suggest_stickers(
    session: &Session,
    keyword: &str,
    limit: usize,
) -> Result<Vec<StickerItem>> {
    Ok(suggest_stickers_rich(session, keyword, limit, None)
        .await?
        .stickers)
}

pub async fn send_sticker(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    sticker_id: u64,
    cate_id: u64,
    sticker_type: u64,
) -> Result<MessageDto> {
    send_sticker_with_ttl(session, thread_id, kind, sticker_id, cate_id, sticker_type, 0).await
}

pub async fn send_sticker_with_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    sticker_id: u64,
    cate_id: u64,
    sticker_type: u64,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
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
            ("ttl", json!(safe_ttl)),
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
            ("ttl", json!(safe_ttl)),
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
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: sticker_image_url(sticker_id, cate_id),
        attachment_name: Some(if sticker_type > 1 {
            format!("sticker_{cate_id}_{sticker_id}_t{sticker_type}.png")
        } else {
            format!("sticker_{cate_id}_{sticker_id}.png")
        }),
        ttl_ms: safe_ttl,
        ..Default::default()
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
                match check_error_code(&dec) {
                    Ok(()) => return Ok(parse_qr_url_from_response(&dec, contact_uid)),
                    Err(e) => {
                        if is_expired_err(&e) {
                            return Err(e);
                        }
                        last_err = Some(e);
                    }
                }
            }
            Err(e) => {
                if is_expired_err(&e) {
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

fn build_contact_card_body(
    thread_id: &str,
    kind: ThreadKind,
    client_id: u64,
    msg_info_str: &str,
    imei: &str,
    ttl_ms: i64,
) -> Value {
    let safe_ttl = ttl_ms.max(0);
    let is_group = kind == ThreadKind::Group;
    let mut body_map = Map::new();
    body_map.insert("ttl".into(), json!(safe_ttl));
    body_map.insert("msgType".into(), json!(6));
    body_map.insert("clientId".into(), json!(client_id.to_string()));
    body_map.insert("msgInfo".into(), json!(msg_info_str));
    if is_group {
        body_map.insert("visibility".into(), json!(0));
        body_map.insert("grid".into(), json!(clean_group_id(thread_id)));
    } else {
        body_map.insert("toId".into(), json!(thread_id));
        body_map.insert("imei".into(), json!(imei));
    }
    Value::Object(body_map)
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
    send_contact_card_with_ttl(
        session,
        thread_id,
        kind,
        contact_user_id,
        display_name,
        avatar,
        phone_number,
        0,
    )
    .await
}

/// Send a native Zalo Contact Card ("Danh thiếp", `msgType = 6`) with disappearing-message TTL (ms).
#[allow(clippy::too_many_arguments)]
pub async fn send_contact_card_with_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    contact_user_id: &str,
    display_name: &str,
    avatar: &str,
    phone_number: Option<&str>,
    ttl_ms: i64,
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
        Err(e) if is_expired_err(&e) => return Err(e),
        Err(e) => {
            eprintln!("[litechat][card] mget-qr warning for {clean_contact_uid}: {e}");
            String::new()
        }
    };

    let safe_ttl = ttl_ms.max(0);
    let client_id = next_client_id();
    let clean_phone = phone_number.map(str::trim).filter(|s| !s.is_empty());
    let msg_info = build_contact_card_msg_info(clean_contact_uid, &qr_code_url, clean_phone);
    let msg_info_str = serde_json::to_string(&msg_info)?;

    let is_group = kind == ThreadKind::Group;
    let body = build_contact_card_body(
        thread_id,
        kind,
        client_id,
        &msg_info_str,
        &session.imei,
        safe_ttl,
    );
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
                        if is_expired_err(&e) {
                            return Err(e);
                        }
                        last_err = Some(e);
                    }
                }
            }
            Err(e) => {
                if is_expired_err(&e) {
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
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!("teza-card:{meta}")),
        ttl_ms: safe_ttl,
        ..Default::default()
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
        let keywords = ["haha", "love", "ok", "hi", "thanks", "cute", "cry"];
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

#[allow(clippy::too_many_arguments)]
fn build_native_gif_payload(
    thread_id: &str,
    kind: ThreadKind,
    href: &str,
    thumb: &str,
    width: u32,
    height: u32,
    caption: &str,
    client_id: u64,
) -> (&'static str, Value) {
    let is_group = kind == ThreadKind::Group;
    let eff_thumb = if thumb.trim().is_empty() { href } else { thumb };
    let eff_w = if width > 0 { width } else { 320 };
    let eff_h = if height > 0 { height } else { 240 };
    let mut body = Map::new();
    body.insert("thumb".into(), json!(eff_thumb));
    body.insert("width".into(), json!(eff_w));
    body.insert("height".into(), json!(eff_h));
    body.insert("msg".into(), json!(caption));
    body.insert("type".into(), json!(0));
    body.insert("href".into(), json!(href));
    body.insert("clientId".into(), json!(client_id.to_string()));
    body.insert("ttl".into(), json!(0));
    if is_group {
        body.insert("grid".into(), json!(clean_group_id(thread_id)));
        body.insert("visibility".into(), json!(0));
        ("/api/group/gif", Value::Object(body))
    } else {
        body.insert("toid".into(), json!(thread_id.trim()));
        ("/api/message/gif", Value::Object(body))
    }
}

fn should_fallback_native_gif_to_upload(err: &anyhow::Error) -> bool {
    matches!(
        err.downcast_ref::<SessionError>(),
        Some(SessionError::Protocol { .. } | SessionError::Http { .. })
    )
}

pub async fn send_gif_from_url_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    gif_url: &str,
    title: &str,
    caption: &str,
    opts: AttachmentSendOptions,
) -> Result<SentGifResult> {
    send_gif_from_url_with_ttl(session, thread_id, kind, gif_url, title, caption, opts, 0).await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_gif_from_url_with_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    gif_url: &str,
    title: &str,
    caption: &str,
    opts: AttachmentSendOptions,
    ttl_ms: i64,
) -> Result<SentGifResult> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    let normalized_gif_url = crate::session::normalize_allowed_gif_url(gif_url)
        .map_err(|origin| anyhow::anyhow!("URL ảnh GIF không hợp lệ ({origin})"))?
        .to_string();
    let slug: String = title
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(28)
        .collect();
    let default_file_name = if slug.is_empty() {
        "teza-gif.gif".to_string()
    } else {
        format!("{slug}.gif")
    };

    let client_id = opts.client_id.unwrap_or_else(next_client_id);
    let (native_ep, mut native_body) = build_native_gif_payload(
        thread_id,
        kind,
        &normalized_gif_url,
        &normalized_gif_url,
        320,
        240,
        caption,
        client_id,
    );
    attach_ttl(&mut native_body, safe_ttl);
    let hosts = file_candidate_hosts(session);
    let mut native_err: Option<anyhow::Error> = None;
    if !hosts.is_empty() {
        let params = session.encoded_params(&native_body)?;
        let attempts = hosts.len().min(opts.max_retries.saturating_add(1)).max(1);
        for attempt in 0..attempts {
            let host = &hosts[(opts.host_offset + attempt) % hosts.len()];
            let url = format!(
                "{host}{native_ep}?{}&params={params}",
                session.common_params()
            );
            match session.post_form_idempotent(&url, String::new()).await {
                Ok(raw) => match decrypt_response_strict(session, raw).and_then(|dec| {
                    check_error_code(&dec)?;
                    Ok(dec)
                }) {
                    Ok(dec) => {
                        let sent_ts = resolve_sent_message_ts(dec.get("data"), client_id);
                        let msg_id = dec
                            .get("data")
                            .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
                            .unwrap_or_else(|| client_id.to_string());
                        // Best-effort download for local preview/cache without blocking or failing send.
                        let (bytes, file_name) = match tokio::time::timeout(
                            Duration::from_secs(4),
                            session.download_gif_bytes(&normalized_gif_url, MAX_REMOTE_GIF_BYTES),
                        )
                        .await
                        {
                            Ok(Ok((b, ext))) => {
                                let name = if slug.is_empty() {
                                    format!("teza-gif.{ext}")
                                } else {
                                    format!("{slug}.{ext}")
                                };
                                (b, name)
                            }
                            _ => (Vec::new(), default_file_name),
                        };
                        let text = if caption.trim().is_empty() {
                            "[Ảnh GIF]".into()
                        } else {
                            caption.trim().to_string()
                        };
                        let message = MessageDto {
                            msg_id,
                            cli_msg_id: Some(client_id.to_string()),
                            thread_id: thread_id.to_string(),
                            sender_id: session.profile.uid.clone(),
                            sender_name: "Bạn".into(),
                            text,
                            msg_type: "chat.gif".into(),
                            ts: sent_ts,
                            is_outgoing: true,
                            is_recalled: false,
                            is_pinned: false,
                            quote: None,
                            reactions: Vec::new(),
                            attachment_url: Some(normalized_gif_url),
                            attachment_name: Some(file_name.clone()),
                            ttl_ms: safe_ttl,
                            ..Default::default()
                        };
                        return Ok(SentGifResult {
                            message,
                            bytes,
                            file_name,
                        });
                    }
                    Err(e) => {
                        if matches!(
                            e.downcast_ref::<SessionError>(),
                            Some(SessionError::Expired { .. })
                        ) {
                            return Err(e);
                        }
                        native_err = Some(e);
                        if native_err
                            .as_ref()
                            .is_some_and(should_fallback_native_gif_to_upload)
                        {
                            break;
                        }
                    }
                },
                Err(e) => {
                    if matches!(
                        e.downcast_ref::<SessionError>(),
                        Some(SessionError::Expired { .. })
                    ) {
                        return Err(e);
                    }
                    native_err = Some(e);
                    if native_err
                        .as_ref()
                        .is_some_and(should_fallback_native_gif_to_upload)
                    {
                        break;
                    }
                }
            }
        }
    }

    if let Some(err) = native_err {
        if !should_fallback_native_gif_to_upload(&err) {
            return Err(err);
        }
        eprintln!(
            "[teza][gif] native /gif rejected ({err}); falling back to downloading & uploading GIF bytes"
        );
    }

    let (bytes, ext) = session
        .download_gif_bytes(&normalized_gif_url, MAX_REMOTE_GIF_BYTES)
        .await?;
    let file_name = if slug.is_empty() {
        format!("teza-gif.{ext}")
    } else {
        format!("{slug}.{ext}")
    };
    let mut fallback_opts = opts;
    fallback_opts.client_id = None;
    let mut message = send_attachment_bytes_with_options_and_ttl(
        session,
        thread_id,
        kind,
        &file_name,
        &bytes,
        caption,
        fallback_opts,
        safe_ttl,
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

pub fn is_upload_cancelled_error(err: &anyhow::Error) -> bool {
    err.to_string().contains(UPLOAD_CANCELLED_ERR)
}

/// Dynamic WS `file_done` wait timeout scaled to file size: `(20 + MB / 25).clamp(20, 600)` secs.
pub fn compute_async_file_done_timeout(total_size_bytes: u64) -> Duration {
    let total_size_mb = total_size_bytes / (1024 * 1024);
    let secs = 20u64.saturating_add(total_size_mb / 25).clamp(20, 600);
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
    if matches!(
        mt.as_str(),
        "chat.sticker" | "sticker" | "4" | "13" | "35" | "36"
    ) || mt.contains("sticker")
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

/// Parses `(cate_id, sticker_id, sticker_type)` from `attachment_name` matching
/// `sticker_{cid}_{sid}.*`, `sticker_{cid}_{sid}_t{stype}.*`, or Sync V2 `sticker:{sid}:{cid}`
/// (with `sid > 0`), or extracts `eid={sid}` / `/thumb/{sid}.png` from `attachment_url`
/// (defaulting `cate_id = 0`, `sticker_type = 1`).
pub fn parse_sticker_ids_and_type_from_message(
    attachment_name: Option<&str>,
    attachment_url: Option<&str>,
) -> Option<(i64, i64, i64)> {
    if let Some(name) = attachment_name.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(rest) = name.strip_prefix("sticker_") {
            let stem = rest.split('.').next().unwrap_or(rest);
            let mut parts = stem.split('_');
            if let (Some(cid_s), Some(sid_s)) = (parts.next(), parts.next()) {
                if let (Ok(cid), Ok(sid)) = (cid_s.parse::<i64>(), sid_s.parse::<i64>()) {
                    if cid >= 0 && sid > 0 {
                        let stype = parts
                            .next()
                            .and_then(|p| p.strip_prefix('t'))
                            .and_then(|s| s.parse::<i64>().ok())
                            .filter(|&v| v > 0)
                            .unwrap_or(1);
                        return Some((cid, sid, stype));
                    }
                }
            }
        }
        if let Some(rest) = name.strip_prefix("sticker:") {
            let mut parts = rest.split(':');
            if let (Some(sid_s), Some(cid_s)) = (parts.next(), parts.next()) {
                if let (Ok(sid), Ok(cid)) = (sid_s.trim().parse::<i64>(), cid_s.trim().parse::<i64>())
                {
                    if cid >= 0 && sid > 0 {
                        let stype = parts
                            .next()
                            .and_then(|s| s.trim().parse::<i64>().ok())
                            .filter(|&v| v > 0)
                            .unwrap_or(1);
                        return Some((cid, sid, stype));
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
                                return Some((0, sid, 1));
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
                            return Some((0, sid, 1));
                        }
                    }
                }
            }
        }
    }

    None
}

/// Parses `(cate_id, sticker_id)` from `attachment_name` matching `sticker_{cid}_{sid}.*`
/// (with `sid > 0`), or extracts `eid={sid}` / `/thumb/{sid}.png` from `attachment_url`
/// (with `cate_id = 0` when unknown).
pub fn parse_sticker_ids_from_message(
    attachment_name: Option<&str>,
    attachment_url: Option<&str>,
) -> Option<(i64, i64)> {
    parse_sticker_ids_and_type_from_message(attachment_name, attachment_url)
        .map(|(cid, sid, _)| (cid, sid))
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
                | "4"
                | "13"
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
            | "11"
            | "32"
            | "chat.gif"
            | "gif"
            | "7"
            | "49"
            | "chat.file"
            | "share.file"
            | "file"
            | "19"
            | "46"
            | "chat.video"
            | "chat.video.msg"
            | "video"
            | "18"
            | "44"
            | "chat.voice"
            | "voice"
            | "chat.audio"
            | "audio"
            | "3"
            | "31"
            | "chat.doodle"
            | "doodle"
            | "5"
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
    Ok(())
}

pub fn validate_attachment_size_with_limits(
    total_size: u64,
    _limits: &ShareFileLimits,
) -> Result<()> {
    if total_size == 0 {
        anyhow::bail!("Tệp đính kèm rỗng (0 byte)");
    }
    Ok(())
}

/// Validate image size when sending as a photo (no artificial client-side upper cap;
/// oversized images automatically fall back to original file upload unless `force_image = Some(true)`).
pub fn validate_photo_size_with_limits(
    total_size: u64,
    _limits: &ShareFileLimits,
) -> Result<()> {
    if total_size == 0 {
        anyhow::bail!("Tệp đính kèm rỗng (0 byte)");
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

/// Prime modulus and residue used as a subtle, zero-text-pollution `clientId`
/// watermark so Teza clients can passively recognize peers across the Internet
/// without altering message text or sending extra protocol traffic.
pub const TEZA_CLIENT_ID_MOD: u64 = 997;
pub const TEZA_CLIENT_ID_TAG: u64 = 577;

static TEZA_CLIENT_ID_WATERMARK_ENABLED: AtomicBool = AtomicBool::new(true);

pub fn set_teza_client_id_watermark_enabled(enabled: bool) {
    TEZA_CLIENT_ID_WATERMARK_ENABLED.store(enabled, Ordering::Relaxed);
}

pub fn is_teza_client_id_watermark_enabled() -> bool {
    TEZA_CLIENT_ID_WATERMARK_ENABLED.load(Ordering::Relaxed)
}

/// Align a 13-digit ms `clientId` **backward** (`<= base`) to Teza's passive residue when
/// presence sharing is enabled, or nudge it away from the residue when disabled.
///
/// Aligning backward guarantees outgoing `cliMsgId` never jumps ahead of Zalo's server clock
/// (rounding forward caused `/api/message/undo` & `/api/group/undomsg` to reject immediate
/// recalls with `error_code: 112`).
pub fn apply_teza_client_id_watermark(base: u64, enabled: bool) -> u64 {
    if enabled {
        let rem = base % TEZA_CLIENT_ID_MOD;
        let back_delta = (rem + TEZA_CLIENT_ID_MOD - TEZA_CLIENT_ID_TAG) % TEZA_CLIENT_ID_MOD;
        base.saturating_sub(back_delta)
    } else if base % TEZA_CLIENT_ID_MOD == TEZA_CLIENT_ID_TAG {
        base.saturating_add(1)
    } else {
        base
    }
}

pub fn has_teza_client_id_watermark(client_id: u64) -> bool {
    (1_577_836_800_000..10_000_000_000_000).contains(&client_id)
        && client_id % TEZA_CLIENT_ID_MOD == TEZA_CLIENT_ID_TAG
}

fn compute_next_client_id(now: u64, last: u64, watermark: bool) -> u64 {
    let base = now.max(last.saturating_add(1));
    if !watermark {
        return apply_teza_client_id_watermark(base, false);
    }
    let candidate = apply_teza_client_id_watermark(now, true);
    if candidate > last {
        candidate
    } else {
        base
    }
}

pub fn next_client_id() -> u64 {
    static LAST_ID: AtomicU64 = AtomicU64::new(0);
    let now = server_now_ms().max(0) as u64;
    let watermark = is_teza_client_id_watermark_enabled();
    let mut chosen = 0u64;
    let _ = LAST_ID.try_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
        let next = compute_next_client_id(now, last, watermark);
        chosen = next;
        Some(next)
    });
    chosen
}

/// Strictly monotonic (`+1ms`) internal `clientId` for non-message protocol actions
/// (reactions, recalls, deletes, thumbnail uploads) that never carry the Teza presence
/// watermark and must not advance the outgoing message watermark counter.
fn next_internal_client_id() -> u64 {
    static LAST_INTERNAL_ID: AtomicU64 = AtomicU64::new(0);
    let now = server_now_ms().max(0) as u64;
    let mut chosen = 0u64;
    let _ = LAST_INTERNAL_ID.try_update(Ordering::Relaxed, Ordering::Relaxed, |last| {
        let next = now.max(last.saturating_add(1));
        chosen = next;
        Some(next)
    });
    chosen
}

/// Resolve the best chronological timestamp for a freshly sent outgoing message:
/// 1. Explicit server timestamp (`ts` / `sendTime` / `timestamp`) from Zalo's response payload;
/// 2. Server-calibrated current clock (`server_now_ms()`) once calibrated from HTTP `Date` / WS
///    (prevents out-of-order messages on relay workstations with skewed clocks or slow uploads);
/// 3. Fallback to `fallback_client_id`.
pub(crate) fn resolve_sent_message_ts(resp_data: Option<&Value>, fallback_client_id: u64) -> i64 {
    if let Some(node) = resp_data {
        for key in ["ts", "sendTime", "timestamp"] {
            if let Some(raw) = node
                .get(key)
                .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse::<i64>().ok()))
            {
                let norm = normalize_ts_ms(raw);
                if norm >= 1_577_836_800_000 {
                    return norm;
                }
            }
        }
    }
    let calibrated_now = server_now_ms();
    if is_server_clock_calibrated() && calibrated_now >= 1_577_836_800_000 {
        calibrated_now
    } else if fallback_client_id >= 1_577_836_800_000 {
        fallback_client_id as i64
    } else {
        calibrated_now.max(fallback_client_id as i64)
    }
}

fn resolve_chat_host(session: &Session) -> &str {
    if session.domains.chat.contains("-msg-chat.")
        || session.domains.chat.contains("tt-chat2-wpa")
        || session.domains.chat.is_empty()
    {
        "https://tt-chat3-wpa.chat.zalo.me"
    } else {
        session.domains.chat.trim_end_matches('/')
    }
}

/// Returned when Zalo responds `error_code == 1` (duplicate upload) with a `photoId`/`fileId`
/// but without reusable CDN URLs, instructing the caller to regenerate `clientId` on retry
/// (matching Zalo PC's `setNeedRegenerateClientId`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuplicateNeedsNewClientId {
    pub client_id: u64,
    pub is_photo: bool,
}

impl std::fmt::Display for DuplicateNeedsNewClientId {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.is_photo {
            write!(
                f,
                "Ảnh đã tồn tại với clientId={}, cần tạo clientId mới để thử lại",
                self.client_id
            )
        } else {
            write!(
                f,
                "Tệp đã tồn tại với clientId={}, cần tạo clientId mới để thử lại",
                self.client_id
            )
        }
    }
}

impl std::error::Error for DuplicateNeedsNewClientId {}

/// Decrypt a Zalo JSON response strictly via [`Session::maybe_decrypt_strict`] so undecryptable
/// AES ciphertext is never silently masked as `error_code: 0`.
fn decrypt_response_strict(session: &Session, raw: Value) -> Result<Value> {
    session.maybe_decrypt_strict(raw, None)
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

/// Upload-chunk error code check matching Zalo PC `sendChunk`:
/// accepts BOTH `error_code == 0` (success) AND `error_code == 1` (`DUPLICATE` on Zalo CDN).
fn check_upload_error_code(resp: &Value) -> Result<i64> {
    if let Some(code) = resp.get("error_code").and_then(Value::as_i64) {
        if crate::session::is_session_expired_code(code) {
            return Err(SessionError::Expired { code }.into());
        }
        if code != 0 && code != 1 {
            let msg = resp
                .get("error_message")
                .and_then(Value::as_str)
                .unwrap_or("Lỗi máy chủ Zalo")
                .to_string();
            return Err(SessionError::Protocol { code, message: msg }.into());
        }
        return Ok(code);
    }
    Ok(0)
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

fn build_group_mention_body(
    grid: &str,
    text: &str,
    mention_info: &str,
    client_id: u64,
    imei: &str,
) -> Value {
    obj(&[
        ("grid", json!(grid)),
        ("message", json!(text)),
        ("mentionInfo", json!(mention_info)),
        ("clientId", json!(client_id)),
        ("language", json!("vi")),
        ("visibility", json!(0)),
        ("ttl", json!(0)),
        ("imei", json!(imei)),
    ])
}

#[derive(serde::Serialize)]
struct WireTextProperties<'a> {
    styles: &'a [TextStyleSpanDto],
    ver: u8,
}

/// Serialize sanitized rich-text style spans into Zalo PC 26.11.12's `textProperties` JSON string
/// (`{"styles":[...],"ver":0}`). Returns `None` when no valid spans remain.
pub fn serialize_text_properties(styles: &[TextStyleSpanDto], text: &str) -> Option<String> {
    let sanitized = sanitize_text_styles(styles, text.encode_utf16().count());
    if sanitized.is_empty() {
        return None;
    }
    serde_json::to_string(&WireTextProperties {
        styles: &sanitized,
        ver: 0,
    })
    .ok()
}

fn attach_urgency_metadata(body: &mut Value, urgency: u8) {
    if matches!(urgency, 1 | 2) {
        if let Some(m) = body.as_object_mut() {
            m.insert("metaData".to_string(), json!({ "urgency": urgency }));
        }
    }
}

fn attach_text_properties(body: &mut Value, text_properties: Option<&str>) {
    if let Some(tp) = text_properties.filter(|s| !s.is_empty()) {
        if let Some(m) = body.as_object_mut() {
            m.insert("textProperties".to_string(), json!(tp));
        }
    }
}

fn attach_ttl(body: &mut Value, ttl_ms: i64) {
    if let Some(m) = body.as_object_mut() {
        m.insert("ttl".to_string(), json!(ttl_ms.max(0)));
    }
}

fn build_group_mention_body_with_options(
    grid: &str,
    text: &str,
    mention_info: &str,
    client_id: u64,
    imei: &str,
    urgency: u8,
    text_properties: Option<&str>,
) -> Value {
    let mut body = build_group_mention_body(grid, text, mention_info, client_id, imei);
    attach_urgency_metadata(&mut body, urgency);
    attach_text_properties(&mut body, text_properties);
    body
}

fn build_group_sendmsg_body(
    grid: &str,
    text: &str,
    mention_info: Option<&str>,
    client_id: u64,
    imei: &str,
    urgency: u8,
    text_properties: Option<&str>,
) -> Value {
    let mut body = obj(&[
        ("grid", json!(grid)),
        ("message", json!(text)),
        ("clientId", json!(client_id)),
        ("visibility", json!(0)),
        ("ttl", json!(0)),
        ("imei", json!(imei)),
    ]);
    if let Some(mi) = mention_info.filter(|s| !s.is_empty()) {
        if let Some(m) = body.as_object_mut() {
            m.insert("mentionInfo".to_string(), json!(mi));
        }
    }
    attach_urgency_metadata(&mut body, urgency);
    attach_text_properties(&mut body, text_properties);
    body
}

fn build_dm_text_body(
    thread_id: &str,
    text: &str,
    mention_info: Option<&str>,
    client_id: u64,
    imei: &str,
    urgency: u8,
    text_properties: Option<&str>,
) -> Value {
    let mut body = obj(&[
        ("toid", json!(thread_id)),
        ("message", json!(text)),
        ("clientId", json!(client_id)),
        ("imei", json!(imei)),
        ("ttl", json!(0)),
    ]);
    if let Some(mi) = mention_info.filter(|s| !s.is_empty()) {
        if let Some(m) = body.as_object_mut() {
            m.insert("mentionInfo".to_string(), json!(mi));
        }
    }
    attach_urgency_metadata(&mut body, urgency);
    attach_text_properties(&mut body, text_properties);
    body
}

fn outgoing_to_message_mentions(mentions: &[OutgoingMention]) -> Vec<MessageMention> {
    mentions
        .iter()
        .map(|m| MessageMention {
            uid: m.uid.clone(),
            pos: m.pos,
            len: m.len,
            kind: i32::from(m.mention_type),
        })
        .collect()
}

pub async fn send_text_with_mentions(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    mentions: &[OutgoingMention],
) -> Result<MessageDto> {
    send_text_with_options(session, thread_id, kind, text, mentions, 0).await
}

pub async fn send_text_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    mentions: &[OutgoingMention],
    urgency: u8,
) -> Result<MessageDto> {
    send_text_with_styles(session, thread_id, kind, text, mentions, urgency, None).await
}

pub async fn send_text_with_styles(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    mentions: &[OutgoingMention],
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
) -> Result<MessageDto> {
    send_text_with_styles_and_ttl(session, thread_id, kind, text, mentions, urgency, text_styles, 0)
        .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_text_with_styles_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    mentions: &[OutgoingMention],
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let clean_mentions = sanitize_outgoing_mentions(text, mentions);
    let mention_info_json = if !clean_mentions.is_empty() {
        Some(serde_json::to_string(&clean_mentions)?)
    } else {
        None
    };
    let clean_urgency = if matches!(urgency, 1 | 2) { urgency } else { 0 };
    let clean_styles = text_styles
        .map(|s| sanitize_text_styles(s, text.encode_utf16().count()))
        .filter(|v| !v.is_empty());
    let text_properties_json = clean_styles
        .as_deref()
        .and_then(|s| serialize_text_properties(s, text));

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
            let mut mention_body = build_group_mention_body_with_options(
                grid,
                text,
                mention_info,
                client_id,
                &session.imei,
                clean_urgency,
                text_properties_json.as_deref(),
            );
            attach_ttl(&mut mention_body, safe_ttl);
            let mention_url = format!("{group_host}/api/group/mention?{}", session.common_params());
            match send_once(mention_url, mention_body).await {
                Ok(ok) => (ok, client_id),
                Err(first_err) => {
                    if !should_fallback_group_mention_endpoint(&first_err) {
                        return Err(first_err);
                    }
                    // Reuse `client_id` so Zalo server-side deduplication prevents duplicate pings.
                    let mut fallback_body = build_group_sendmsg_body(
                        grid,
                        text,
                        Some(mention_info.as_str()),
                        client_id,
                        &session.imei,
                        clean_urgency,
                        text_properties_json.as_deref(),
                    );
                    attach_ttl(&mut fallback_body, safe_ttl);
                    let fallback_url =
                        format!("{group_host}/api/group/sendmsg?{}", session.common_params());
                    (send_once(fallback_url, fallback_body).await?, client_id)
                }
            }
        } else {
            let mut body = build_group_sendmsg_body(
                grid,
                text,
                None,
                client_id,
                &session.imei,
                clean_urgency,
                text_properties_json.as_deref(),
            );
            attach_ttl(&mut body, safe_ttl);
            let url = format!("{group_host}/api/group/sendmsg?{}", session.common_params());
            (send_once(url, body).await?, client_id)
        }
    } else {
        let host = resolve_chat_host(session);
        let mut body = build_dm_text_body(
            thread_id,
            text,
            mention_info_json.as_deref(),
            client_id,
            &session.imei,
            clean_urgency,
            text_properties_json.as_deref(),
        );
        attach_ttl(&mut body, safe_ttl);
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
        ts: resolve_sent_message_ts(dec.get("data"), used_client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        mentions: outgoing_to_message_mentions(&clean_mentions),
        urgency: clean_urgency,
        text_styles: clean_styles,
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

/// Map message `msg_type` to Zalo's `CLI_MSG_TYPE_*` numeric enum used for quote replies (`qmsgType`).
pub fn quote_cli_msg_type(msg_type: &str) -> i32 {
    match msg_type.trim().to_ascii_lowercase().as_str() {
        "webchat" | "chat.text" | "text" | "1" => 1,
        "chat.voice" | "voice" | "chat.audio" | "audio" | "3" | "31" => 31,
        "chat.photo" | "photo" | "2" | "32" => 32,
        "chat.sticker" | "sticker" | "4" | "35" | "36" => 36,
        "chat.doodle" | "doodle" | "5" | "37" => 37,
        "chat.recommended" | "chat.card" | "chat.contact" | "6" | "38" => 38,
        "chat.link" | "link" | "40" => 40,
        "chat.location" | "chat.location.new" | "location" | "17" | "43" => 43,
        "chat.video.msg" | "chat.video" | "video" | "18" | "44" => 44,
        "share.file" | "chat.file" | "file" | "19" | "46" => 46,
        "chat.gif" | "gif" | "7" | "49" => 49,
        _ => 1,
    }
}

fn build_default_quote_attach_json(quoted: &MessageDto, qmsg_type: i32) -> String {
    let mut m = Map::new();
    let att_url = quoted
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let thumb_url = quoted
        .thumb_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(url) = att_url {
        m.insert("href".into(), json!(url));
    }
    if matches!(qmsg_type, 32 | 36 | 37 | 44 | 49) {
        let preferred_thumb = if qmsg_type == 44 {
            thumb_url
        } else {
            thumb_url.or(att_url)
        };
        if let Some(t) = preferred_thumb {
            m.insert("thumb".into(), json!(t));
        }
    }
    if let Some(name) = quoted
        .attachment_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with("teza-"))
    {
        m.insert("title".into(), json!(name));
    }
    Value::Object(m).to_string()
}

#[allow(clippy::too_many_arguments)]
fn build_quote_request_body(
    my_uid: &str,
    imei: &str,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mention_info_json: Option<&str>,
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
    client_id: u64,
) -> (&'static str, Value) {
    let is_group = kind == ThreadKind::Group;
    let qmsg_owner = if quoted.is_outgoing {
        my_uid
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

    let effective_mt = quoted_msg_type
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(quoted.msg_type.as_str());
    let qmsg_type = quote_cli_msg_type(effective_mt);
    let qmsg_attach = if qmsg_type != 1 {
        Some(
            quoted_attach_json
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| build_default_quote_attach_json(quoted, qmsg_type)),
        )
    } else {
        None
    };

    if is_group {
        let grid = clean_group_id(thread_id);
        let mut fields: Vec<(&str, Value)> = vec![
            ("grid", json!(grid)),
            ("message", json!(text)),
            ("clientId", json!(client_id)),
            ("language", json!("vi")),
            ("qmsgOwner", json!(qmsg_owner)),
            ("qmsgId", json!(qmsg_id_num)),
            ("qmsgCliId", json!(qmsg_cli_id)),
            ("qmsgType", json!(qmsg_type)),
            ("qmsg", json!(quoted.text)),
            ("qmsgTs", json!(qmsg_ts)),
            ("qmsgTTL", json!(quoted.ttl_ms.max(0))),
            ("visibility", json!(0)),
            ("ttl", json!(0)),
            ("imei", json!(imei)),
            ("zsource", json!(101)),
        ];
        if let Some(ref attach) = qmsg_attach {
            fields.push(("qmsgAttach", json!(attach)));
        }
        if let Some(mention_info) = mention_info_json {
            fields.push(("mentionInfo", json!(mention_info)));
        }
        ("/api/group/quote", obj(&fields))
    } else {
        let mut fields: Vec<(&str, Value)> = vec![
            ("toid", json!(thread_id)),
            ("message", json!(text)),
            ("clientId", json!(client_id)),
            ("qmsgOwner", json!(qmsg_owner)),
            ("qmsgId", json!(qmsg_id_num)),
            ("qmsgCliId", json!(qmsg_cli_id)),
            ("qmsgType", json!(qmsg_type)),
            ("qmsgTs", json!(qmsg_ts)),
            ("qmsgTTL", json!(quoted.ttl_ms.max(0))),
            ("qmsg", json!(quoted.text)),
            ("imei", json!(imei)),
            ("ttl", json!(0)),
            ("zsource", json!(101)),
        ];
        if let Some(ref attach) = qmsg_attach {
            fields.push(("qmsgAttach", json!(attach)));
        }
        ("/api/message/quote", obj(&fields))
    }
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
    send_quote_with_meta(session, thread_id, kind, text, quoted, mentions, None, None).await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_quote_with_meta(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mentions: &[OutgoingMention],
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
) -> Result<MessageDto> {
    send_quote_with_options(
        session,
        thread_id,
        kind,
        text,
        quoted,
        mentions,
        quoted_msg_type,
        quoted_attach_json,
        0,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
fn build_quote_request_body_with_options(
    my_uid: &str,
    imei: &str,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mention_info_json: Option<&str>,
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
    client_id: u64,
    urgency: u8,
    text_properties: Option<&str>,
) -> (&'static str, Value) {
    let (ep, mut body) = build_quote_request_body(
        my_uid,
        imei,
        thread_id,
        kind,
        text,
        quoted,
        mention_info_json,
        quoted_msg_type,
        quoted_attach_json,
        client_id,
    );
    attach_urgency_metadata(&mut body, urgency);
    attach_text_properties(&mut body, text_properties);
    (ep, body)
}

#[allow(clippy::too_many_arguments)]
pub async fn send_quote_with_options(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mentions: &[OutgoingMention],
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
    urgency: u8,
) -> Result<MessageDto> {
    send_quote_with_styles(
        session,
        thread_id,
        kind,
        text,
        quoted,
        mentions,
        quoted_msg_type,
        quoted_attach_json,
        urgency,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_quote_with_styles(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mentions: &[OutgoingMention],
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
) -> Result<MessageDto> {
    send_quote_with_styles_and_ttl(
        session,
        thread_id,
        kind,
        text,
        quoted,
        mentions,
        quoted_msg_type,
        quoted_attach_json,
        urgency,
        text_styles,
        0,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_quote_with_styles_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    quoted: &MessageDto,
    mentions: &[OutgoingMention],
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let clean_mentions = sanitize_outgoing_mentions(text, mentions);
    let mention_info_json = if !clean_mentions.is_empty() {
        Some(serde_json::to_string(&clean_mentions)?)
    } else {
        None
    };
    let clean_urgency = if matches!(urgency, 1 | 2) { urgency } else { 0 };
    let clean_styles = text_styles
        .map(|s| sanitize_text_styles(s, text.encode_utf16().count()))
        .filter(|v| !v.is_empty());
    let text_properties_json = clean_styles
        .as_deref()
        .and_then(|s| serialize_text_properties(s, text));

    let (ep, mut body) = build_quote_request_body_with_options(
        &session.profile.uid,
        &session.imei,
        thread_id,
        kind,
        text,
        quoted,
        mention_info_json.as_deref(),
        quoted_msg_type,
        quoted_attach_json,
        client_id,
        clean_urgency,
        text_properties_json.as_deref(),
    );
    attach_ttl(&mut body, safe_ttl);
    let url = if is_group {
        format!(
            "{}{ep}?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        )
    } else {
        let host = resolve_chat_host(session);
        format!("{host}{ep}?{}", session.common_params())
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
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: Some(crate::chat::parser::build_quote_ref_from_message(quoted)),
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        mentions: outgoing_to_message_mentions(&clean_mentions),
        urgency: clean_urgency,
        text_styles: clean_styles,
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

/// Map message `msg_type` to Zalo PC's internal `MSG_*` enum used by `/api/{message,group}/reaction`.
pub fn reaction_wire_msg_type(msg_type: &str) -> i32 {
    match msg_type.trim().to_ascii_lowercase().as_str() {
        "webchat" | "chat.text" | "text" | "1" => 1,
        "chat.photo" | "photo" | "2" | "32" => 2,
        "chat.voice" | "voice" | "chat.audio" | "audio" | "3" | "31" => 3,
        "chat.sticker" | "sticker" | "4" | "35" | "36" => 4,
        "chat.doodle" | "doodle" | "5" | "37" => 5,
        "chat.recommended" | "chat.card" | "chat.contact" | "chat.link" | "link" | "6" | "38"
        | "40" => 6,
        "chat.gif" | "gif" | "7" | "49" => 7,
        "chat.location" | "chat.location.new" | "location" | "17" | "43" => 17,
        "chat.video.msg" | "chat.video" | "video" | "18" | "44" => 18,
        "share.file" | "chat.file" | "file" | "19" | "46" => 19,
        "chat.ecard" | "ecard" | "25" => 25,
        "group.poll" | "chat.poll" | "poll" | "26" => 26,
        _ => 1,
    }
}

/// Backward-compatible alias for [`reaction_wire_msg_type`].
pub fn reaction_client_msg_type(msg_type: &str) -> i32 {
    reaction_wire_msg_type(msg_type)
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
    let g_id = raw_mid
        .parse::<i64>()
        .ok()
        .filter(|&n| n > 0)
        .map(|_| raw_mid.to_string())
        .ok_or_else(|| anyhow::anyhow!("Mã tin nhắn không hợp lệ để thả cảm xúc"))?;

    let c_msg_id = msg
        .cli_msg_id
        .as_deref()
        .and_then(|s| s.trim().parse::<i64>().ok())
        .filter(|&n| n > 0)
        .unwrap_or(if msg.ts > 0 { msg.ts } else { client_id as i64 });

    let wire_msg_type = reaction_wire_msg_type(&msg.msg_type);
    let (r_icon, r_type) = resolve_reaction_wire(emoji, remove);

    let inner = json!({
        "rMsg": [{
            "gMsgID": g_id,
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

pub fn next_reaction_client_id() -> u64 {
    next_internal_client_id()
}

pub async fn send_reaction(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    emoji: &str,
    remove: bool,
) -> Result<()> {
    send_reaction_with_client_id(session, thread_id, kind, msg, emoji, remove)
        .await
        .map(|_| ())
}

pub async fn send_reaction_with_client_id(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    emoji: &str,
    remove: bool,
) -> Result<u64> {
    let client_id = next_internal_client_id();
    send_reaction_using_client_id(session, thread_id, kind, msg, emoji, remove, client_id).await
}

pub async fn send_reaction_using_client_id(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg: &MessageDto,
    emoji: &str,
    remove: bool,
    client_id: u64,
) -> Result<u64> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let now = if client_id > 0 {
        client_id
    } else {
        next_internal_client_id()
    };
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
                    check_error_code(&dec)?;
                    return Ok(now);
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

/// Acknowledge delivered 1-1 reactions (`POST {reaction}/api/message/react_delivered`, cmd `12423`)
/// matching Zalo PC `26.11.12` `sendReactDelivered({ msg_ids, imei })` so Zalo stops replaying
/// stale `cmd=611` reaction queues on every reconnect/restart.
pub async fn send_react_delivered(session: &Session, msg_ids: &[String]) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let clean_ids: Vec<String> = msg_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "0")
        .collect();
    if clean_ids.is_empty() {
        return Ok(());
    }
    let hosts = reaction_candidate_hosts(session);
    for chunk in clean_ids.chunks(50) {
        let body = obj(&[("msg_ids", json!(chunk)), ("imei", json!(session.imei))]);
        let params = session.encoded_params(&body)?;
        let mut chunk_ok = false;
        let mut last_err = String::new();
        for host in &hosts {
            let url = format!("{host}/api/message/react_delivered?{}", session.common_params());
            match session.post_form(&url, format!("params={params}")).await {
                Ok(raw) => {
                    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                    if dec.is_object() {
                        match check_error_code(&dec) {
                            Ok(()) => {
                                chunk_ok = true;
                                break;
                            }
                            Err(e) => last_err = e.to_string(),
                        }
                    }
                }
                Err(e) => last_err = e.to_string(),
            }
        }
        if !chunk_ok {
            anyhow::bail!("send_react_delivered failed: {last_err}");
        }
    }
    Ok(())
}

/// Acknowledge delivered group reactions (`POST {reaction}/api/group/react_delivered`, cmd `12424`)
/// matching Zalo PC `26.11.12` `sendReactGroupDelivered({ grid, msg_ids, imei })`.
pub async fn send_react_group_delivered(
    session: &Session,
    group_id: &str,
    msg_ids: &[String],
) -> Result<()> {
    if !session.is_authenticated() {
        return Ok(());
    }
    let grid = clean_group_id(group_id);
    if grid.is_empty() || grid == "0" {
        return Ok(());
    }
    let clean_ids: Vec<String> = msg_ids
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && s != "0")
        .collect();
    if clean_ids.is_empty() {
        return Ok(());
    }
    let hosts = reaction_candidate_hosts(session);
    for chunk in clean_ids.chunks(50) {
        let body = obj(&[
            ("grid", json!(grid)),
            ("msg_ids", json!(chunk)),
            ("imei", json!(session.imei)),
        ]);
        let params = session.encoded_params(&body)?;
        let mut chunk_ok = false;
        let mut last_err = String::new();
        for host in &hosts {
            let url = format!("{host}/api/group/react_delivered?{}", session.common_params());
            match session.post_form(&url, format!("params={params}")).await {
                Ok(raw) => {
                    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                    if dec.is_object() {
                        match check_error_code(&dec) {
                            Ok(()) => {
                                chunk_ok = true;
                                break;
                            }
                            Err(e) => last_err = e.to_string(),
                        }
                    }
                }
                Err(e) => last_err = e.to_string(),
            }
        }
        if !chunk_ok {
            anyhow::bail!("send_react_group_delivered failed: {last_err}");
        }
    }
    Ok(())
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
    let raw_now = next_internal_client_id();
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
                raw_now.to_string()
            }
        });
    let cli_u64 = cli_id.parse::<u64>().unwrap_or(0);
    for attempt in 0..2 {
        let raw_now = next_internal_client_id();
        let now = raw_now.max(cli_u64.saturating_add(1));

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
        let err_code = dec
            .get("error_code")
            .and_then(|v| v.as_i64().or_else(|| v.as_str()?.trim().parse::<i64>().ok()))
            .unwrap_or(0);
        if attempt == 0 && err_code == 112 && cli_u64.saturating_add(5_000) >= raw_now {
            // Fresh message may still be a few hundred ms ahead of Zalo's server clock under slight skew.
            tokio::time::sleep(Duration::from_millis(650)).await;
            continue;
        }
        return check_error_code(&dec);
    }
    unreachable!("recall_message loop always returns on attempt 0 or 1")
}

#[allow(clippy::too_many_arguments)]
fn build_delete_message_payload(
    my_uid: &str,
    imei: &str,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    cli_msg_id: Option<&str>,
    owner_id: &str,
    only_me: bool,
    client_id: u64,
) -> Result<(&'static str, Value)> {
    let clean_mid = msg_id.trim();
    if clean_mid.is_empty() || clean_mid.starts_with("local-") || clean_mid.starts_with("out_") {
        anyhow::bail!("Tin nhắn chưa đồng bộ ID máy chủ, không thể xóa trên máy chủ");
    }
    let is_group = kind == ThreadKind::Group;
    let clean_tid = if is_group {
        clean_group_id(thread_id)
    } else {
        thread_id.trim()
    };
    if clean_tid.is_empty() || clean_tid == "0" {
        anyhow::bail!("Mã hội thoại không hợp lệ để xóa tin nhắn");
    }
    let item_cli_id = cli_msg_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0")
        .map(str::to_string)
        .unwrap_or_else(|| client_id.to_string());
    let clean_my_uid = my_uid.trim();
    let clean_owner = owner_id.trim();
    let eff_owner = if clean_owner.is_empty() || clean_owner == "0" {
        clean_my_uid
    } else {
        clean_owner
    };
    // Match Zalo PC `syncDeleteMessage`:
    // - Group: `destId` is stripped groupId.
    // - DM: if message owner is NOT me (incoming), `destId` is my UID; otherwise peer `toid`.
    let dest_id = if is_group {
        clean_tid
    } else if !clean_my_uid.is_empty() && eff_owner != clean_my_uid {
        clean_my_uid
    } else {
        clean_tid
    };
    let only_me_flag = if only_me { 1 } else { 0 };
    let msgs = json!([{
        "cliMsgId": item_cli_id,
        "globalMsgId": clean_mid,
        "ownerId": eff_owner,
        "destId": dest_id,
    }]);

    if is_group {
        Ok((
            "/api/group/deletemsg",
            obj(&[
                ("grid", json!(clean_tid)),
                ("cliMsgId", json!(client_id)),
                ("msgs", msgs),
                ("onlyMe", json!(only_me_flag)),
            ]),
        ))
    } else {
        Ok((
            "/api/message/delete",
            obj(&[
                ("toid", json!(clean_tid)),
                ("cliMsgId", json!(client_id)),
                ("msgs", msgs),
                ("onlyMe", json!(only_me_flag)),
                ("imei", json!(imei)),
            ]),
        ))
    }
}

/// Delete a message on Zalo servers (DM `/api/message/delete`, Group `/api/group/deletemsg`),
/// matching Zalo PC 26.11.12 `deleteOneOneMessageV2` / `deleteGroupMessageV2`.
pub async fn delete_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_id: &str,
    cli_msg_id: Option<&str>,
    owner_id: &str,
    only_me: bool,
) -> Result<()> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let client_id = next_internal_client_id();
    let (ep, body) = build_delete_message_payload(
        &session.profile.uid,
        &session.imei,
        thread_id,
        kind,
        msg_id,
        cli_msg_id,
        owner_id,
        only_me,
        client_id,
    )?;
    let url = if kind == ThreadKind::Group {
        format!(
            "{}{ep}?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        )
    } else {
        let host = resolve_chat_host(session);
        format!("{host}{ep}?{}", session.common_params())
    };
    let params = session.encoded_params(&body)?;
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = decrypt_response_strict(session, raw)?;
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
#[derive(Debug, Clone)]
pub struct AttachmentSendOptions {
    /// Automatic retries after the initial attempt (e.g. `2` => up to 3 total attempts).
    pub max_retries: usize,
    /// Starting host offset into candidate hosts for caller-managed retry rotation.
    pub host_offset: usize,
    /// Allow legacy single-shot photo endpoint fallback on the final attempt for <= 1 MB images.
    pub allow_single_shot_fallback: bool,
    /// Optional caller-provided `clientId` to reuse across outbox retries (only regenerated if
    /// Zalo responds with `DuplicateNeedsNewClientId`).
    pub client_id: Option<u64>,
    /// Optional grouped photo album metadata (`groupLayoutId`, `totalItemInGroup`, `idInGroup`, `isGroupLayout`).
    pub album: Option<PhotoAlbumBundle>,
}

impl Default for AttachmentSendOptions {
    fn default() -> Self {
        Self {
            max_retries: 2,
            host_offset: 0,
            allow_single_shot_fallback: true,
            client_id: None,
            album: None,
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

/// Resolve photo upload candidate hosts and whether to use Zalo's new `/api/{message,group}/upload/photo`
/// endpoint (`up_file` domain) vs legacy `/api/{message,group}/photo_original/upload` (`file` domain).
/// Note: `photo_original/send` ALWAYS uses `file_candidate_hosts(session)` per Zalo PC 26.11.12.
fn photo_candidate_hosts(session: &Session) -> (Vec<String>, bool) {
    if session.sharefile_limits.enable_new_endpoint_upload_photo {
        let mut up_hosts = Vec::new();
        for candidate in session.domains.candidates("up_file") {
            let trimmed = candidate.trim().trim_end_matches('/');
            if !trimmed.is_empty()
                && !up_hosts.iter().any(|h: &String| h.eq_ignore_ascii_case(trimmed))
            {
                up_hosts.push(trimmed.to_string());
            }
        }
        if !up_hosts.is_empty() {
            return (up_hosts, true);
        }
    }
    (file_candidate_hosts(session), false)
}

/// Transparent error wrapper that preserves the inner `SessionError` chain while appending
/// concise diagnostic stage & host context (`[upload 1/2 · tt-files-wpa.zaloapp.com]`).
#[derive(Debug)]
struct UploadStageError {
    stage: String,
    source: anyhow::Error,
}

impl std::fmt::Display for UploadStageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} [{}]", self.source, self.stage)
    }
}

impl std::error::Error for UploadStageError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        Some(self.source.as_ref())
    }
}

fn find_session_error(err: &anyhow::Error) -> Option<&SessionError> {
    err.chain()
        .find_map(|cause| cause.downcast_ref::<SessionError>())
}

fn find_duplicate_client_id_error(err: &anyhow::Error) -> Option<&DuplicateNeedsNewClientId> {
    err.chain()
        .find_map(|cause| cause.downcast_ref::<DuplicateNeedsNewClientId>())
}

fn is_upload_stage_retryable_protocol_error(err: &anyhow::Error) -> bool {
    let is_upload_stage = err
        .chain()
        .find_map(|cause| cause.downcast_ref::<UploadStageError>())
        .is_some_and(|u| u.stage.starts_with("upload "));
    if !is_upload_stage {
        return false;
    }
    matches!(
        find_session_error(err),
        Some(SessionError::Protocol {
            code: 112 | 201 | 220 | 272,
            ..
        })
    )
}

fn compact_host_for_diag(raw_host: &str) -> &str {
    raw_host
        .trim()
        .trim_start_matches("https://")
        .trim_start_matches("http://")
        .trim_end_matches('/')
}

fn wrap_upload_stage_error(err: anyhow::Error, stage: String) -> anyhow::Error {
    if is_expired_err(&err)
        || is_upload_cancelled_error(&err)
        || find_duplicate_client_id_error(&err).is_some()
        || err
            .chain()
            .any(|cause| cause.downcast_ref::<UploadStageError>().is_some())
    {
        return err;
    }
    anyhow::Error::new(UploadStageError { stage, source: err })
}

/// Live-verified hard maximum chunk size accepted by Zalo `asyncfile/upload` (`3 MiB`;
/// larger chunks such as `4 MiB` are rejected by Zalo with `error_code: 201`).
const ZALO_UPLOAD_MAX_CHUNK_BYTES: usize = 3 * 1024 * 1024;
/// Step-down chunk cap on outer retry #1 for flaky/MTU-constrained Wi-Fi links (`512 KiB`).
const WIFI_RETRY_STEP1_CHUNK_BYTES: usize = 512 * 1024;
/// Step-down chunk cap on outer retry >= #2 matching Zalo PC's `getDefaultChunkSize()` fallback (`256 KB`).
const WIFI_RETRY_STEP2_CHUNK_BYTES: usize = crate::session::DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES;
/// Files up to 16 MiB are snapshotted into memory before upload so live edits (e.g. Excel
/// auto-save on an open `.xlsx` workbook) can never shift `totalSize` mid-upload and trigger Zalo `112`.
const ATOMIC_UPLOAD_SNAPSHOT_MAX_BYTES: u64 = 16 * 1024 * 1024;

fn resolve_effective_upload_chunk_size(base_chunk_size: usize, attempt_idx: usize) -> usize {
    let capped = base_chunk_size.clamp(
        crate::session::MIN_SHAREFILE_CHUNK_SIZE_BYTES,
        ZALO_UPLOAD_MAX_CHUNK_BYTES,
    );
    match attempt_idx {
        0 => capped,
        1 => capped.min(WIFI_RETRY_STEP1_CHUNK_BYTES),
        _ => capped.min(WIFI_RETRY_STEP2_CHUNK_BYTES),
    }
}

/// Returns `true` for permanent errors that will not succeed on automatic retry
/// (expired session, missing/invalid local file, size/auth/relay-policy blocks,
/// permanent HTTP 4xx, or permanent Zalo business protocol errors).
pub fn is_non_retryable_attachment_error(err: &anyhow::Error) -> bool {
    if find_duplicate_client_id_error(err).is_some() {
        return false;
    }
    match find_session_error(err) {
        Some(SessionError::Expired { .. }) => return true,
        Some(SessionError::Http { status, .. }) => {
            if matches!(
                *status,
                400 | 401 | 403 | 404 | 405 | 407 | 413 | 414 | 415 | 422
            ) {
                return true;
            }
        }
        Some(SessionError::Protocol { code, message }) => {
            let msg_lower = message.to_ascii_lowercase();
            let is_transient_msg = msg_lower.contains("timeout")
                || msg_lower.contains("timed out")
                || msg_lower.contains("busy")
                || msg_lower.contains("try again")
                || msg_lower.contains("temporary")
                || msg_lower.contains("rate limit")
                || msg_lower.contains("too many request")
                || msg_lower.contains("invalid json");
            // Match Zalo PC 26.12.10 `UploadFileManager` (`["in2_112"]`, `[112, 220]`),
            // `RETRY_LATER_ERROR_CODE: [112]`, `201` (oversized chunk step-down), and `272` (busy).
            let is_transient_code = matches!(
                *code,
                -7..=1 | 112 | 201 | 220 | 272 | 408 | 429 | 500 | 502 | 503 | 504
            );
            if !is_transient_code && !is_transient_msg {
                return true;
            }
        }
        _ => {}
    }
    if let Some(io_err) = err
        .chain()
        .find_map(|cause| cause.downcast_ref::<std::io::Error>())
    {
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
    fn new_with_host_and_client_id(
        file_host: &'a str,
        thread_id: &'a str,
        is_group: bool,
        file_name: &'a str,
        mime: &'a str,
        total_size: u64,
        caption: &'a str,
        client_id: u64,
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
            client_id,
            file_name,
            mime,
            total_size,
            caption,
        }
    }
}

const ASYNC_FILE_DONE_CACHE_TTL: Duration = Duration::from_secs(90);
const ASYNC_FILE_DONE_CACHE_MAX: usize = 128;
const ASYNC_REPLAY_MID_WAIT: Duration = Duration::from_secs(22);

/// Dynamic WS `photo_success` wait timeout scaled to photo size: `(45 + MB / 15).clamp(45, 120)` secs.
fn compute_async_photo_done_timeout(total_size_bytes: u64) -> Duration {
    let total_size_mb = total_size_bytes / (1024 * 1024);
    let secs = 45u64.saturating_add(total_size_mb / 15).clamp(45, 120);
    Duration::from_secs(secs)
}

#[derive(Debug, Clone)]
struct LastChunkReplay {
    url: String,
    file_name: String,
    part_mime: String,
    bytes: Vec<u8>,
}

fn is_upload_cancelled(cancel: Option<&AtomicBool>) -> bool {
    cancel.is_some_and(|flag| flag.load(Ordering::Acquire))
}

async fn wait_until_upload_cancelled(flag: &AtomicBool) {
    while !flag.load(Ordering::Acquire) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

enum OneshotWait<T> {
    Received(T),
    Closed,
    TimedOut,
    Cancelled,
}

async fn wait_oneshot_step<T>(
    rx: &mut oneshot::Receiver<T>,
    dur: Duration,
    cancel: Option<&AtomicBool>,
) -> OneshotWait<T> {
    if is_upload_cancelled(cancel) {
        return OneshotWait::Cancelled;
    }
    let res = if let Some(flag) = cancel {
        tokio::select! {
            biased;
            _ = wait_until_upload_cancelled(flag) => return OneshotWait::Cancelled,
            r = tokio::time::timeout(dur, &mut *rx) => r,
        }
    } else {
        tokio::time::timeout(dur, &mut *rx).await
    };
    match res {
        Ok(Ok(val)) => OneshotWait::Received(val),
        Ok(Err(_)) => OneshotWait::Closed,
        Err(_) => OneshotWait::TimedOut,
    }
}

enum ReplayOrOneshot<T> {
    Received(T),
    Closed,
    Cancelled,
    Replayed(Result<Value>),
}

async fn replay_last_chunk(
    session: &Session,
    replay: &LastChunkReplay,
    cancel: Option<&AtomicBool>,
) -> Result<Value> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let raw = if let Some(flag) = cancel {
        tokio::select! {
            biased;
            _ = wait_until_upload_cancelled(flag) => {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            res = session.post_multipart(
                &replay.url,
                "chunkContent",
                &replay.file_name,
                &replay.part_mime,
                &replay.bytes,
            ) => res?,
        }
    } else {
        session
            .post_multipart(
                &replay.url,
                "chunkContent",
                &replay.file_name,
                &replay.part_mime,
                &replay.bytes,
            )
            .await?
    };
    let dec = decrypt_response_strict(session, raw)?;
    check_upload_error_code(&dec)?;
    Ok(dec)
}

async fn race_replay_with_oneshot<T>(
    rx: &mut oneshot::Receiver<T>,
    session: &Session,
    replay: &LastChunkReplay,
    cancel: Option<&AtomicBool>,
) -> ReplayOrOneshot<T> {
    if is_upload_cancelled(cancel) {
        return ReplayOrOneshot::Cancelled;
    }
    if let Some(flag) = cancel {
        tokio::select! {
            biased;
            _ = wait_until_upload_cancelled(flag) => ReplayOrOneshot::Cancelled,
            r = &mut *rx => match r {
                Ok(val) => ReplayOrOneshot::Received(val),
                Err(_) => ReplayOrOneshot::Closed,
            },
            rep = replay_last_chunk(session, replay, Some(flag)) => ReplayOrOneshot::Replayed(rep),
        }
    } else {
        tokio::select! {
            biased;
            r = &mut *rx => match r {
                Ok(val) => ReplayOrOneshot::Received(val),
                Err(_) => ReplayOrOneshot::Closed,
            },
            rep = replay_last_chunk(session, replay, None) => ReplayOrOneshot::Replayed(rep),
        }
    }
}

fn is_fatal_replay_error(err: &anyhow::Error) -> bool {
    is_upload_cancelled_error(err)
        || matches!(find_session_error(err), Some(SessionError::Expired { .. }))
}

fn extract_photo_done_from_upload_response(
    expected_photo_id: Option<&str>,
    resp: &Value,
) -> Option<PhotoUploadDoneEvent> {
    let data = resp.get("data").unwrap_or(resp);
    let photo_id = pick_str(data, &["photoId", "clientFileId"])
        .filter(|id| is_valid_upload_id(Some(id.as_str())))?;
    if let Some(exp) = expected_photo_id.map(str::trim).filter(|s| !s.is_empty()) {
        if photo_id != exp {
            return None;
        }
    }
    let file_url = pick_str(data, &["fileUrl", "url"]);
    let normal_url = pick_str(data, &["normalUrl", "orgUrl", "oriUrl"])
        .or_else(|| file_url.clone())
        .unwrap_or_default();
    let hd_url = pick_str(data, &["hdUrl"])
        .or_else(|| (!normal_url.is_empty()).then(|| normal_url.clone()))
        .or_else(|| file_url.clone())
        .unwrap_or_default();
    let thumb_url = pick_str(data, &["thumbUrl", "thumb"])
        .or_else(|| (!normal_url.is_empty()).then(|| normal_url.clone()))
        .or_else(|| (!hd_url.is_empty()).then(|| hd_url.clone()))
        .unwrap_or_default();
    let org_url = if !normal_url.is_empty() {
        normal_url
    } else if !hd_url.is_empty() {
        hd_url.clone()
    } else {
        thumb_url.clone()
    };
    if org_url.is_empty() || thumb_url.is_empty() {
        return None;
    }
    let thumb_size = data.get("thumbSize").and_then(json_u64).unwrap_or(0);
    let file_size = data.get("fileSize").and_then(json_u64).unwrap_or(0);
    let hd_size = data.get("hdSize").and_then(json_u64).unwrap_or(0);
    Some(PhotoUploadDoneEvent {
        photo_id,
        thumb_url,
        org_url: org_url.clone(),
        hd_url: if hd_url.is_empty() { org_url } else { hd_url },
        thumb_size,
        file_size,
        hd_size,
    })
}

fn extract_file_url_from_upload_response(
    expected_file_id: Option<&str>,
    resp: &Value,
) -> Option<String> {
    let data = resp.get("data").unwrap_or(resp);
    if let Some(exp) = expected_file_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(got) = pick_str(data, &["fileId", "file_id", "clientFileId"])
            .filter(|id| is_valid_upload_id(Some(id.as_str())))
        {
            if got != exp {
                return None;
            }
        }
    }
    pick_str(data, &["url", "fileUrl", "href"]).filter(|u| !u.trim().is_empty())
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

    fn take_recent(&mut self, file_id: &str) -> Option<String> {
        let fid = file_id.trim();
        let now = Instant::now();
        self.prune_expired(now);
        self.recent.remove(fid).map(|(url, _)| url)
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
    session: Option<&Session>,
    file_id: &str,
    timeout: Duration,
    replay: Option<&LastChunkReplay>,
    cancel: Option<&AtomicBool>,
) -> Result<String> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let fid = file_id.trim();
    if fid.is_empty() || fid == "-1" || fid == "0" {
        anyhow::bail!("fileId không hợp lệ khi chờ máy chủ hoàn tất tải tệp");
    }
    let (token, mut rx) = {
        let mut reg = async_file_done_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        match reg.take_or_register(fid) {
            Ok(url) => return Ok(url),
            Err(pair) => pair,
        }
    };
    let mut guard = PendingFileWaiterGuard::new(fid.to_string(), token);

    let (first_wait, remaining_wait) = if session.is_some() && replay.is_some() {
        if timeout > Duration::from_secs(25) {
            (ASYNC_REPLAY_MID_WAIT, Some(timeout.saturating_sub(ASYNC_REPLAY_MID_WAIT)))
        } else if timeout >= Duration::from_secs(10) {
            (timeout, Some(Duration::from_secs(5)))
        } else {
            (timeout, None)
        }
    } else {
        (timeout, None)
    };

    match wait_oneshot_step(&mut rx, first_wait, cancel).await {
        OneshotWait::Received(url) if !url.trim().is_empty() => {
            guard.disarm();
            return Ok(url);
        }
        OneshotWait::Received(_) | OneshotWait::Closed => {
            anyhow::bail!("Không nhận được fileUrl từ máy chủ sau khi tải tệp lên");
        }
        OneshotWait::Cancelled => {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        OneshotWait::TimedOut => {}
    }

    if let (Some(sess), Some(rep)) = (session, replay) {
        match race_replay_with_oneshot(&mut rx, sess, rep, cancel).await {
            ReplayOrOneshot::Received(url) if !url.trim().is_empty() => {
                guard.disarm();
                return Ok(url);
            }
            ReplayOrOneshot::Received(_) | ReplayOrOneshot::Closed => {
                anyhow::bail!("Không nhận được fileUrl từ máy chủ sau khi tải tệp lên");
            }
            ReplayOrOneshot::Cancelled => {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            ReplayOrOneshot::Replayed(Ok(dec)) => {
                if let Some(url) = extract_file_url_from_upload_response(Some(fid), &dec) {
                    return Ok(url);
                }
            }
            ReplayOrOneshot::Replayed(Err(e)) => {
                if is_fatal_replay_error(&e) {
                    return Err(e);
                }
                eprintln!("[teza][file] mid-wait resendChunk replay warning (fileId={fid}): {e}");
            }
        }

        if let Some(rem) = remaining_wait {
            match wait_oneshot_step(&mut rx, rem, cancel).await {
                OneshotWait::Received(url) if !url.trim().is_empty() => {
                    guard.disarm();
                    return Ok(url);
                }
                OneshotWait::Received(_) | OneshotWait::Closed => {
                    anyhow::bail!("Không nhận được fileUrl từ máy chủ sau khi tải tệp lên");
                }
                OneshotWait::Cancelled => {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                OneshotWait::TimedOut => {}
            }

            // Final resendChunk replay right before final timeout (matching Zalo PC `__waitAsyncFileInfo`).
            match race_replay_with_oneshot(&mut rx, sess, rep, cancel).await {
                ReplayOrOneshot::Received(url) if !url.trim().is_empty() => {
                    guard.disarm();
                    return Ok(url);
                }
                ReplayOrOneshot::Received(_) | ReplayOrOneshot::Closed => {
                    anyhow::bail!("Không nhận được fileUrl từ máy chủ sau khi tải tệp lên");
                }
                ReplayOrOneshot::Cancelled => {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                ReplayOrOneshot::Replayed(Ok(dec)) => {
                    if let Some(url) = extract_file_url_from_upload_response(Some(fid), &dec) {
                        return Ok(url);
                    }
                }
                ReplayOrOneshot::Replayed(Err(e)) => {
                    if is_fatal_replay_error(&e) {
                        return Err(e);
                    }
                    eprintln!("[teza][file] final resendChunk replay failed (fileId={fid}): {e}");
                }
            }
        }
    }

    anyhow::bail!(
        "Hết thời gian chờ máy chủ xử lý tệp tải lên (file_done, fileId={fid}). Vui lòng thử lại."
    )
}

#[cfg(test)]
async fn wait_for_async_file_done(file_id: &str, timeout: Duration) -> Result<String> {
    wait_for_async_file_done_cancellable(None, file_id, timeout, None, None).await
}

static NEXT_PHOTO_WAITER_TOKEN: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct AsyncPhotoDoneRegistry {
    pending: HashMap<String, Vec<(u64, oneshot::Sender<PhotoUploadDoneEvent>)>>,
    recent: HashMap<String, (PhotoUploadDoneEvent, Instant)>,
}

impl AsyncPhotoDoneRegistry {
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

    fn normalize_event(mut ev: PhotoUploadDoneEvent) -> Option<PhotoUploadDoneEvent> {
        let pid = ev.photo_id.trim().to_string();
        if pid.is_empty() || pid == "-1" || pid == "0" {
            return None;
        }
        let mut org = ev.org_url.trim().to_string();
        let mut thumb = ev.thumb_url.trim().to_string();
        let mut hd = ev.hd_url.trim().to_string();
        if org.is_empty() {
            org = if !hd.is_empty() {
                hd.clone()
            } else {
                thumb.clone()
            };
        }
        if thumb.is_empty() {
            thumb = if !org.is_empty() {
                org.clone()
            } else {
                hd.clone()
            };
        }
        if hd.is_empty() {
            hd = if !org.is_empty() {
                org.clone()
            } else {
                thumb.clone()
            };
        }
        if org.is_empty() {
            return None;
        }
        ev.photo_id = pid;
        ev.org_url = org;
        ev.thumb_url = thumb;
        ev.hd_url = hd;
        Some(ev)
    }

    fn notify(&mut self, ev: PhotoUploadDoneEvent) {
        let Some(clean) = Self::normalize_event(ev) else {
            return;
        };
        let pid = clean.photo_id.clone();
        let now = Instant::now();
        self.prune_expired(now);
        let mut delivered = false;
        if let Some(waiters) = self.pending.remove(&pid) {
            for (_, tx) in waiters {
                if tx.send(clean.clone()).is_ok() {
                    delivered = true;
                }
            }
        }
        if !delivered {
            self.recent.insert(pid, (clean, now));
        }
    }

    fn take_recent(&mut self, photo_id: &str) -> Option<PhotoUploadDoneEvent> {
        let pid = photo_id.trim();
        let now = Instant::now();
        self.prune_expired(now);
        self.recent.remove(pid).map(|(ev, _)| ev)
    }

    fn take_or_register(
        &mut self,
        photo_id: &str,
    ) -> std::result::Result<PhotoUploadDoneEvent, (u64, oneshot::Receiver<PhotoUploadDoneEvent>)> {
        let pid = photo_id.trim();
        let now = Instant::now();
        self.prune_expired(now);
        if let Some((ev, _)) = self.recent.remove(pid) {
            return Ok(ev);
        }
        let token = NEXT_PHOTO_WAITER_TOKEN.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.entry(pid.to_string()).or_default().push((token, tx));
        Err((token, rx))
    }

    fn cancel(&mut self, photo_id: &str, token: u64) {
        let pid = photo_id.trim();
        if let Some(waiters) = self.pending.get_mut(pid) {
            waiters.retain(|(t, _)| *t != token);
            if waiters.is_empty() {
                self.pending.remove(pid);
            }
        }
    }
}

fn async_photo_done_registry() -> &'static Mutex<AsyncPhotoDoneRegistry> {
    static REGISTRY: OnceLock<Mutex<AsyncPhotoDoneRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(AsyncPhotoDoneRegistry::default()))
}

struct PendingPhotoWaiterGuard {
    photo_id: String,
    token: u64,
    active: bool,
}

impl PendingPhotoWaiterGuard {
    fn new(photo_id: String, token: u64) -> Self {
        Self {
            photo_id,
            token,
            active: true,
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for PendingPhotoWaiterGuard {
    fn drop(&mut self) {
        if self.active {
            if let Ok(mut reg) = async_photo_done_registry().lock() {
                reg.cancel(&self.photo_id, self.token);
            }
        }
    }
}

/// Record a `cmd=601 act_type="photo_success"` WebSocket upload completion so an active
/// photo chunk upload -> `photo_original/send` flow receives its assembled CDN URLs.
pub fn notify_async_photo_done(ev: PhotoUploadDoneEvent) {
    if let Ok(mut reg) = async_photo_done_registry().lock() {
        reg.notify(ev);
    }
}

async fn wait_for_async_photo_done_cancellable(
    session: Option<&Session>,
    photo_id: &str,
    timeout: Duration,
    replay: Option<&LastChunkReplay>,
    cancel: Option<&AtomicBool>,
) -> Result<PhotoUploadDoneEvent> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let pid = photo_id.trim();
    if pid.is_empty() || pid == "-1" || pid == "0" {
        anyhow::bail!("photoId không hợp lệ khi chờ máy chủ hoàn tất tải ảnh");
    }
    let (token, mut rx) = {
        let mut reg = async_photo_done_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        match reg.take_or_register(pid) {
            Ok(ev) => return Ok(ev),
            Err(pair) => pair,
        }
    };
    let mut guard = PendingPhotoWaiterGuard::new(pid.to_string(), token);

    let (first_wait, remaining_wait) = if session.is_some() && replay.is_some() {
        if timeout > Duration::from_secs(25) {
            (ASYNC_REPLAY_MID_WAIT, Some(timeout.saturating_sub(ASYNC_REPLAY_MID_WAIT)))
        } else if timeout >= Duration::from_secs(10) {
            (timeout, Some(Duration::from_secs(5)))
        } else {
            (timeout, None)
        }
    } else {
        (timeout, None)
    };

    match wait_oneshot_step(&mut rx, first_wait, cancel).await {
        OneshotWait::Received(ev) if !ev.org_url.trim().is_empty() => {
            guard.disarm();
            return Ok(ev);
        }
        OneshotWait::Received(_) | OneshotWait::Closed => {
            anyhow::bail!("Không nhận được URL ảnh từ máy chủ sau khi tải ảnh lên");
        }
        OneshotWait::Cancelled => {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        OneshotWait::TimedOut => {}
    }

    if let (Some(sess), Some(rep)) = (session, replay) {
        match race_replay_with_oneshot(&mut rx, sess, rep, cancel).await {
            ReplayOrOneshot::Received(ev) if !ev.org_url.trim().is_empty() => {
                guard.disarm();
                return Ok(ev);
            }
            ReplayOrOneshot::Received(_) | ReplayOrOneshot::Closed => {
                anyhow::bail!("Không nhận được URL ảnh từ máy chủ sau khi tải ảnh lên");
            }
            ReplayOrOneshot::Cancelled => {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            ReplayOrOneshot::Replayed(Ok(dec)) => {
                if let Some(ev) = extract_photo_done_from_upload_response(Some(pid), &dec) {
                    return Ok(ev);
                }
            }
            ReplayOrOneshot::Replayed(Err(e)) => {
                if is_fatal_replay_error(&e) {
                    return Err(e);
                }
                eprintln!("[teza][photo] mid-wait resendChunk replay warning (photoId={pid}): {e}");
            }
        }

        if let Some(rem) = remaining_wait {
            match wait_oneshot_step(&mut rx, rem, cancel).await {
                OneshotWait::Received(ev) if !ev.org_url.trim().is_empty() => {
                    guard.disarm();
                    return Ok(ev);
                }
                OneshotWait::Received(_) | OneshotWait::Closed => {
                    anyhow::bail!("Không nhận được URL ảnh từ máy chủ sau khi tải ảnh lên");
                }
                OneshotWait::Cancelled => {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                OneshotWait::TimedOut => {}
            }

            // Final resendChunk replay right before final timeout.
            match race_replay_with_oneshot(&mut rx, sess, rep, cancel).await {
                ReplayOrOneshot::Received(ev) if !ev.org_url.trim().is_empty() => {
                    guard.disarm();
                    return Ok(ev);
                }
                ReplayOrOneshot::Received(_) | ReplayOrOneshot::Closed => {
                    anyhow::bail!("Không nhận được URL ảnh từ máy chủ sau khi tải ảnh lên");
                }
                ReplayOrOneshot::Cancelled => {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                ReplayOrOneshot::Replayed(Ok(dec)) => {
                    if let Some(ev) = extract_photo_done_from_upload_response(Some(pid), &dec) {
                        return Ok(ev);
                    }
                }
                ReplayOrOneshot::Replayed(Err(e)) => {
                    if is_fatal_replay_error(&e) {
                        return Err(e);
                    }
                    eprintln!("[teza][photo] final resendChunk replay failed (photoId={pid}): {e}");
                }
            }
        }
    }

    anyhow::bail!(
        "Hết thời gian chờ máy chủ xử lý ảnh tải lên (photo_success, photoId={pid}). Vui lòng thử lại."
    )
}

#[cfg(test)]
async fn wait_for_async_photo_done(
    photo_id: &str,
    timeout: Duration,
) -> Result<PhotoUploadDoneEvent> {
    wait_for_async_photo_done_cancellable(None, photo_id, timeout, None, None).await
}

static NEXT_VOICE_WAITER_TOKEN: AtomicU64 = AtomicU64::new(1);

#[derive(Default)]
struct AsyncVoiceDoneRegistry {
    pending: HashMap<String, Vec<(u64, oneshot::Sender<VoiceUploadDoneEvent>)>>,
    recent: HashMap<String, (VoiceUploadDoneEvent, Instant)>,
}

impl AsyncVoiceDoneRegistry {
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

    fn notify(&mut self, mut ev: VoiceUploadDoneEvent) {
        let fid = ev.file_id.trim().to_string();
        let amr = ev.amr_url.trim().to_string();
        let aac = ev.aac_url.trim().to_string();
        if fid.is_empty() || fid == "-1" || fid == "0" || (amr.is_empty() && aac.is_empty()) {
            return;
        }
        ev.file_id = fid.clone();
        ev.amr_url = amr;
        ev.aac_url = aac;
        let now = Instant::now();
        self.prune_expired(now);
        let mut delivered = false;
        if let Some(waiters) = self.pending.remove(&fid) {
            for (_, tx) in waiters {
                if tx.send(ev.clone()).is_ok() {
                    delivered = true;
                }
            }
        }
        if !delivered {
            self.recent.insert(fid, (ev, now));
        }
    }

    fn take_or_register(
        &mut self,
        file_id: &str,
    ) -> std::result::Result<VoiceUploadDoneEvent, (u64, oneshot::Receiver<VoiceUploadDoneEvent>)> {
        let fid = file_id.trim();
        let now = Instant::now();
        self.prune_expired(now);
        if let Some((ev, _)) = self.recent.remove(fid) {
            return Ok(ev);
        }
        let token = NEXT_VOICE_WAITER_TOKEN.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.entry(fid.to_string()).or_default().push((token, tx));
        Err((token, rx))
    }

    fn cancel_waiter(&mut self, file_id: &str, token: u64) {
        let fid = file_id.trim();
        if let Some(list) = self.pending.get_mut(fid) {
            list.retain(|(t, _)| *t != token);
            if list.is_empty() {
                self.pending.remove(fid);
            }
        }
    }
}

struct PendingVoiceWaiterGuard {
    file_id: String,
    token: u64,
    active: bool,
}

impl PendingVoiceWaiterGuard {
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

impl Drop for PendingVoiceWaiterGuard {
    fn drop(&mut self) {
        if self.active {
            if let Ok(mut reg) = async_voice_done_registry().lock() {
                reg.cancel_waiter(&self.file_id, self.token);
            }
        }
    }
}

async fn wait_for_async_voice_done(
    file_id: &str,
    timeout: Duration,
) -> Result<VoiceUploadDoneEvent> {
    let fid = file_id.trim();
    if fid.is_empty() || fid == "-1" || fid == "0" {
        anyhow::bail!("fileId voice không hợp lệ");
    }
    let reg_res = {
        let mut reg = async_voice_done_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        reg.take_or_register(fid)
    };
    match reg_res {
        Ok(ev) => Ok(ev),
        Err((token, rx)) => {
            let mut guard = PendingVoiceWaiterGuard::new(fid.to_string(), token);
            match tokio::time::timeout(timeout, rx).await {
                Ok(Ok(ev)) => {
                    guard.disarm();
                    Ok(ev)
                }
                _ => {
                    drop(guard);
                    anyhow::bail!("Hết thời gian chờ voice_aac_success (fileId={fid})")
                }
            }
        }
    }
}

fn async_voice_done_registry() -> &'static Mutex<AsyncVoiceDoneRegistry> {
    static REGISTRY: OnceLock<Mutex<AsyncVoiceDoneRegistry>> = OnceLock::new();
    REGISTRY.get_or_init(|| Mutex::new(AsyncVoiceDoneRegistry::default()))
}

/// Record a `cmd=601 act_type="voice_aac_success"` / voice async completion event so voice
/// upload flows can consume the assembled `amr` / `aac` CDN URLs.
pub fn notify_async_voice_done(ev: VoiceUploadDoneEvent) {
    if let Ok(mut reg) = async_voice_done_registry().lock() {
        reg.notify(ev);
    }
}

fn is_valid_upload_id(raw: Option<&str>) -> bool {
    raw.map(str::trim)
        .is_some_and(|s| !s.is_empty() && s != "-1" && s != "0")
}

type UploadProgressFn<'a> = &'a (dyn Fn(u64, u64, &str) + Send + Sync);

#[derive(Debug, Clone)]
struct StreamUploadResult {
    response: Value,
    last_chunk: Option<LastChunkReplay>,
    is_duplicate: bool,
}

fn json_flag_true(v: &Value) -> bool {
    match v {
        Value::Bool(b) => *b,
        Value::Number(n) => n.as_i64().is_some_and(|x| x != 0),
        Value::String(s) => matches!(s.trim().to_ascii_lowercase().as_str(), "1" | "true"),
        _ => false,
    }
}

fn is_upload_chunk_finished(data_node: &Value, is_photo: bool) -> bool {
    let finished = data_node.get("finished").is_some_and(json_flag_true);
    let is_finish = data_node.get("isFinish").is_some_and(json_flag_true);
    if is_photo {
        let has_photo_id = is_valid_upload_id(pick_str(data_node, &["photoId"]).as_deref());
        has_photo_id && (finished || is_finish)
    } else {
        let has_file_id =
            is_valid_upload_id(pick_str(data_node, &["fileId", "file_id"]).as_deref());
        has_file_id && (finished || is_finish)
    }
}

/// Build Zalo PC `RawFile::buildSendChunksInfo` chunk query params (`{ totalChunk, fileName,
/// clientId, totalSize, imei, chunkId, grid|toid [, fileType] }` — omitting bogus `isE2EE` and `jxl`).
fn build_upload_chunk_params_for_endpoint(
    ctx: &UploadTarget<'_>,
    imei: &str,
    total_chunks: usize,
    chunk_id: usize,
    upload_ep: &str,
) -> Value {
    let mut m = Map::new();
    m.insert("totalChunk".into(), json!(total_chunks));
    m.insert("fileName".into(), json!(ctx.file_name));
    m.insert("clientId".into(), json!(ctx.client_id));
    m.insert("totalSize".into(), json!(ctx.total_size));
    m.insert("imei".into(), json!(imei));
    m.insert("chunkId".into(), json!(chunk_id));
    if upload_ep.contains("/voice/upload") {
        let file_type = if ctx.file_name.to_ascii_lowercase().ends_with(".amr") {
            "amr"
        } else {
            "aac"
        };
        m.insert("fileType".into(), json!(file_type));
    }
    if ctx.is_group {
        m.insert("grid".into(), json!(ctx.target));
    } else {
        m.insert("toid".into(), json!(ctx.target));
    }
    Value::Object(m)
}

#[cfg(test)]
fn build_upload_chunk_params(
    ctx: &UploadTarget<'_>,
    imei: &str,
    total_chunks: usize,
    chunk_id: usize,
) -> Value {
    build_upload_chunk_params_for_endpoint(ctx, imei, total_chunks, chunk_id, "")
}

/// Maximum photo payload eligible for single-shot `/api/message/photo` / `/api/group/sendpt`
/// fallback (5 MiB, matching Zalo PC's `_sendPhoto` HD photo cap).
const SINGLE_SHOT_PHOTO_MAX_BYTES: u64 = 5 * 1024 * 1024;

/// Returns `true` for transient Zalo chunk-upload protocol errors that should be retried at the
/// individual chunk level (matching Zalo PC 26.12.10 `UploadFileManager` `in2_112` / `[112, 220]`).
fn is_transient_upload_chunk_error(err: &anyhow::Error) -> bool {
    matches!(
        find_session_error(err),
        Some(SessionError::Protocol {
            code: 112 | 220 | 272 | 408 | 429 | 500 | 502 | 503 | 504,
            ..
        })
    )
}

async fn sleep_upload_backoff(dur: Duration, cancel: Option<&AtomicBool>) -> Result<()> {
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    if let Some(flag) = cancel {
        tokio::select! {
            biased;
            _ = wait_until_upload_cancelled(flag) => {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            _ = tokio::time::sleep(dur) => Ok(()),
        }
    } else {
        tokio::time::sleep(dur).await;
        Ok(())
    }
}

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
) -> Result<StreamUploadResult> {
    let eff_chunk = chunk_size.clamp(
        crate::session::MIN_SHAREFILE_CHUNK_SIZE_BYTES,
        ZALO_UPLOAD_MAX_CHUNK_BYTES,
    );
    let total_chunks = ctx.total_size.div_ceil(eff_chunk as u64).max(1) as usize;
    let mut last_up = Value::Null;
    let mut resolved_up: Option<Value> = None;
    let mut last_chunk: Option<LastChunkReplay> = None;
    let mut is_duplicate = false;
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

    const CHUNK_TRANSIENT_RETRY_DELAYS_MS: [u64; 3] = [1_500, 3_500, 7_000];
    let mut bytes_sent: u64 = 0;
    for idx in 0..total_chunks {
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        let chunk = read_chunk_exact(reader, eff_chunk).await?;
        if chunk.is_empty() {
            if bytes_sent < ctx.total_size {
                anyhow::bail!(
                    "Kích thước tệp thay đổi trong lúc tải lên ({bytes_sent}/{} bytes) [upload {}/{total_chunks} · {}]",
                    ctx.total_size,
                    idx + 1,
                    compact_host_for_diag(ctx.file_host)
                );
            }
            break;
        }
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        if let Some(ref mut h) = hasher {
            h.update(&chunk);
        }

        let params_val = build_upload_chunk_params_for_endpoint(
            ctx,
            &session.imei,
            total_chunks,
            idx + 1,
            upload_ep,
        );
        let params = session.encoded_params(&params_val)?;
        let url = format!(
            "{}{upload_ep}?{}&params={params}&type={}",
            ctx.file_host,
            session.common_params(),
            ctx.target_type,
        );

        let stage_tag = format!(
            "upload {}/{total_chunks} · {}",
            idx + 1,
            compact_host_for_diag(ctx.file_host)
        );
        let mut chunk_attempt = 0usize;
        let (up, code) = loop {
            let nretry = chunk_attempt as u32;
            let close_conn = chunk_attempt > 0;
            let raw = if let Some(flag) = cancel {
                tokio::select! {
                    biased;
                    _ = wait_until_upload_cancelled(flag) => {
                        anyhow::bail!(UPLOAD_CANCELLED_ERR);
                    }
                    res = session.post_multipart_with_options(
                        &url,
                        "chunkContent",
                        ctx.file_name,
                        part_mime,
                        &chunk,
                        nretry,
                        close_conn,
                    ) => res.map_err(|e| wrap_upload_stage_error(e, stage_tag.clone()))?,
                }
            } else {
                session
                    .post_multipart_with_options(
                        &url,
                        "chunkContent",
                        ctx.file_name,
                        part_mime,
                        &chunk,
                        nretry,
                        close_conn,
                    )
                    .await
                    .map_err(|e| wrap_upload_stage_error(e, stage_tag.clone()))?
            };
            let dec_res = decrypt_response_strict(session, raw)
                .and_then(|up| check_upload_error_code(&up).map(|code| (up, code)));
            match dec_res {
                Ok(pair) => break pair,
                Err(err)
                    if chunk_attempt < CHUNK_TRANSIENT_RETRY_DELAYS_MS.len()
                        && is_transient_upload_chunk_error(&err) =>
                {
                    let delay_ms = CHUNK_TRANSIENT_RETRY_DELAYS_MS[chunk_attempt];
                    chunk_attempt += 1;
                    eprintln!(
                        "[teza][upload] chunk {}/{total_chunks} transient protocol error (host={}, ep={upload_ep}, chunk_bytes={}, client_id={}): {err}; retrying chunk {chunk_attempt}/{} after {delay_ms}ms",
                        idx + 1,
                        ctx.file_host,
                        chunk.len(),
                        ctx.client_id,
                        CHUNK_TRANSIENT_RETRY_DELAYS_MS.len()
                    );
                    sleep_upload_backoff(Duration::from_millis(delay_ms), cancel).await?;
                }
                Err(err) => return Err(wrap_upload_stage_error(err, stage_tag)),
            }
        };
        let data_node = up.get("data").unwrap_or(&up);

        bytes_sent = bytes_sent
            .saturating_add(chunk.len() as u64)
            .min(ctx.total_size);
        last_chunk = Some(LastChunkReplay {
            url,
            file_name: ctx.file_name.to_string(),
            part_mime: part_mime.to_string(),
            bytes: chunk,
        });

        if code == 1 {
            let has_dup_id = if is_photo {
                is_valid_upload_id(pick_str(data_node, &["photoId", "clientFileId"]).as_deref())
            } else {
                is_valid_upload_id(
                    pick_str(data_node, &["fileId", "file_id", "clientFileId"]).as_deref(),
                )
            };
            if has_dup_id {
                resolved_up = Some(up.clone());
                is_duplicate = true;
                last_up = up;
                if let Some(cb) = on_progress {
                    cb(ctx.total_size, ctx.total_size, "uploading");
                }
                break;
            }
            // Server signaled DUPLICATE (`error_code == 1`) without a recoverable `photoId`/`fileId`
            // (e.g., `data: ""` or `{}`). Abort immediately and request a fresh `clientId` instead of
            // uploading remaining chunks under the collided `clientId`.
            return Err(DuplicateNeedsNewClientId {
                client_id: ctx.client_id,
                is_photo,
            }
            .into());
        } else if is_upload_chunk_finished(data_node, is_photo) {
            resolved_up = Some(up.clone());
        }
        last_up = up;
        if let Some(cb) = on_progress {
            cb(bytes_sent, ctx.total_size, "uploading");
        }
    }

    // If a multi-chunk file resolved early via `error_code == 1` duplicate, still drain the
    // remaining reader bytes into the MD5 hasher so `asyncfile/msg` carries the full checksum.
    if is_duplicate {
        if let Some(ref mut h) = hasher {
            let mut drain_buf = vec![0u8; 64 * 1024];
            loop {
                if is_upload_cancelled(cancel) {
                    anyhow::bail!(UPLOAD_CANCELLED_ERR);
                }
                let n = reader.read(&mut drain_buf).await?;
                if n == 0 {
                    break;
                }
                h.update(&drain_buf[..n]);
            }
        }
    }

    if !is_duplicate && bytes_sent != ctx.total_size {
        anyhow::bail!(
            "Kích thước tệp thay đổi trong lúc tải lên ({bytes_sent}/{} bytes) [upload · {}]",
            ctx.total_size,
            compact_host_for_diag(ctx.file_host)
        );
    }

    Ok(StreamUploadResult {
        response: resolved_up.unwrap_or(last_up),
        last_chunk,
        is_duplicate,
    })
}

/// Execute one finalize POST + strict AES decryption + Zalo error code check so transient
/// HTTP/network/decrypt/protocol errors can all be retried cleanly without re-uploading bytes.
async fn post_finalize_once_with_close(
    session: &Session,
    url: &str,
    form_body: String,
    close_connection: bool,
) -> Result<Value> {
    let raw = session
        .post_form_idempotent_with_close(url, form_body, close_connection)
        .await?;
    let dec = decrypt_response_strict(session, raw)?;
    check_error_code(&dec)?;
    Ok(dec)
}

/// Build the exact Zalo PC 26.11.12 `/api/{message,group}/photo_original/send` payload.
#[allow(clippy::too_many_arguments)]
fn build_photo_original_send_payload(
    ctx: &UploadTarget<'_>,
    photo_id_val: Value,
    photo_urls: &PhotoUploadDoneEvent,
    width: u32,
    height: u32,
    imei: &str,
    album: Option<&PhotoAlbumBundle>,
) -> Value {
    let mut send_obj = Map::new();
    send_obj.insert("photoId".into(), photo_id_val);
    send_obj.insert("clientId".into(), json!(ctx.client_id));
    send_obj.insert("desc".into(), json!(ctx.caption));
    send_obj.insert("width".into(), json!(width));
    send_obj.insert("height".into(), json!(height));
    send_obj.insert("rawUrl".into(), json!(photo_urls.org_url));
    send_obj.insert("thumbUrl".into(), json!(photo_urls.thumb_url));
    send_obj.insert("hdUrl".into(), json!(photo_urls.hd_url));
    if ctx.is_group {
        send_obj.insert("grid".into(), json!(ctx.target));
        send_obj.insert("oriUrl".into(), json!(photo_urls.org_url));
    } else {
        send_obj.insert("toid".into(), json!(ctx.target));
        send_obj.insert("normalUrl".into(), json!(photo_urls.org_url));
    }
    let file_size = if photo_urls.file_size > 0 {
        photo_urls.file_size
    } else {
        ctx.total_size
    };
    let hd_size = if photo_urls.hd_size > 0 {
        photo_urls.hd_size
    } else {
        ctx.total_size
    };
    send_obj.insert("fileSize".into(), json!(file_size));
    send_obj.insert("hdSize".into(), json!(hd_size));
    if photo_urls.thumb_size > 0 {
        send_obj.insert("thumbSize".into(), json!(photo_urls.thumb_size));
    }
    if let Some(bundle) = album {
        let glid = bundle.group_layout_id.trim();
        if !glid.is_empty() && bundle.total_item_in_group > 1 {
            let glid_val = glid
                .parse::<i64>()
                .map(|n| json!(n))
                .unwrap_or_else(|_| json!(glid));
            send_obj.insert("groupLayoutId".into(), glid_val.clone());
            send_obj.insert("totalItemInGroup".into(), json!(bundle.total_item_in_group));
            send_obj.insert("idInGroup".into(), json!(bundle.id_in_group));
            send_obj.insert(
                "isGroupLayout".into(),
                json!(if bundle.is_group_layout { 1 } else { 0 }),
            );
            send_obj.insert(
                "extMsgProp".into(),
                json!(json!({ "groupMediaMsg": { "groupLayoutId": glid_val } }).to_string()),
            );
        }
    }
    send_obj.insert("language".into(), json!("vi"));
    send_obj.insert("zsource".into(), json!(-1));
    send_obj.insert("imei".into(), json!(imei));
    send_obj.insert("ttl".into(), json!(0));
    Value::Object(send_obj)
}

#[allow(clippy::too_many_arguments)]
async fn send_photo_reader<R: AsyncRead + AsyncSeek + Unpin>(
    session: &Session,
    thread_id: &str,
    ctx: &UploadTarget<'_>,
    upload_ep: &str,
    file_hosts: &[String],
    send_host_idx: usize,
    chunk_size: usize,
    allow_single_shot_fallback: bool,
    album: Option<&PhotoAlbumBundle>,
    ttl_ms: i64,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
    reader: &mut R,
) -> Result<MessageDto> {
    let safe_ttl = ttl_ms.max(0);
    let send_host_clean = file_hosts[send_host_idx % file_hosts.len()].trim_end_matches('/');
    if is_upload_cancelled(cancel) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    // Scan up to 512 KiB so JPEG files with large EXIF/ICC/XMP APP segments still find SOF.
    let header_len = ctx.total_size.min(512 * 1024) as usize;
    let header = read_chunk_exact(reader, header_len).await?;
    let (width, height) = detect_image_dimensions(&header).unwrap_or((800, 600));
    reader.seek(SeekFrom::Start(0)).await?;

    let mut upload_attempt = stream_chunks_upload(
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
    // If the newer `/api/{message,group}/upload/photo` endpoint fails transiently (e.g. Zalo
    // error_code 112), fall back to legacy `/api/{message,group}/photo_original/upload` on the
    // `file` domain before giving up or dropping to single-shot upload.
    if let Err(ref first_err) = upload_attempt {
        if upload_ep.ends_with("/upload/photo")
            && !is_non_retryable_attachment_error(first_err)
            && find_duplicate_client_id_error(first_err).is_none()
        {
            let legacy_ep = if ctx.is_group {
                "/api/group/photo_original/upload"
            } else {
                "/api/message/photo_original/upload"
            };
            eprintln!(
                "[teza][photo] upload/photo failed (host={}, ep={upload_ep}, client_id={}): {first_err}; falling back to {legacy_ep} on {send_host_clean}",
                ctx.file_host, ctx.client_id
            );
            reader.seek(SeekFrom::Start(0)).await?;
            let legacy_ctx = UploadTarget {
                file_host: send_host_clean,
                target: ctx.target,
                target_type: ctx.target_type,
                is_group: ctx.is_group,
                client_id: ctx.client_id,
                file_name: ctx.file_name,
                mime: ctx.mime,
                total_size: ctx.total_size,
                caption: ctx.caption,
            };
            upload_attempt = stream_chunks_upload(
                session,
                reader,
                &legacy_ctx,
                legacy_ep,
                true,
                chunk_size,
                None,
                cancel,
                on_progress,
            )
            .await;
        }
    }
    let upload_res = match upload_attempt {
        Ok(v) => Some(v),
        Err(e) => {
            eprintln!(
                "[teza][photo] upload failed (host={}, ep={upload_ep}, size={}, client_id={}): {e}",
                ctx.file_host, ctx.total_size, ctx.client_id
            );
            if is_non_retryable_attachment_error(&e) {
                return Err(e);
            }
            if allow_single_shot_fallback && ctx.total_size <= SINGLE_SHOT_PHOTO_MAX_BYTES {
                None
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

    let mut resolved_photo: Option<(Value, PhotoUploadDoneEvent)> = None;
    if let Some(ref up_res) = upload_res {
        let data_node = up_res.response.get("data").unwrap_or(&up_res.response);
        let photo_id_str = pick_str(data_node, &["photoId", "clientFileId"])
            .filter(|id| is_valid_upload_id(Some(id.as_str())));
        if let Some(pid) = photo_id_str {
            let pid_val = data_node
                .get("photoId")
                .or_else(|| data_node.get("clientFileId"))
                .filter(|v| v.is_number() || v.is_string())
                .cloned()
                .unwrap_or_else(|| json!(pid));

            if let Some(inline_ev) =
                extract_photo_done_from_upload_response(Some(&pid), &up_res.response)
            {
                resolved_photo = Some((pid_val, inline_ev));
            } else if up_res.is_duplicate {
                let cached = async_photo_done_registry()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take_recent(&pid);
                if let Some(ev) = cached {
                    resolved_photo = Some((pid_val, ev));
                } else {
                    match wait_for_async_photo_done_cancellable(
                        Some(session),
                        &pid,
                        Duration::from_secs(3),
                        up_res.last_chunk.as_ref(),
                        cancel,
                    )
                    .await
                    {
                        Ok(ev) => resolved_photo = Some((pid_val, ev)),
                        Err(e) if is_fatal_replay_error(&e) => return Err(e),
                        Err(_) => {
                            return Err(DuplicateNeedsNewClientId {
                                client_id: ctx.client_id,
                                is_photo: true,
                            }
                            .into());
                        }
                    }
                }
            } else {
                let done_timeout = compute_async_photo_done_timeout(ctx.total_size);
                match wait_for_async_photo_done_cancellable(
                    Some(session),
                    &pid,
                    done_timeout,
                    up_res.last_chunk.as_ref(),
                    cancel,
                )
                .await
                {
                    Ok(ev) => resolved_photo = Some((pid_val, ev)),
                    Err(e) => {
                        if is_non_retryable_attachment_error(&e) {
                            return Err(e);
                        }
                        if !(allow_single_shot_fallback
                            && ctx.total_size <= SINGLE_SHOT_PHOTO_MAX_BYTES)
                        {
                            return Err(e);
                        }
                    }
                }
            }
        }
    }

    let (send_dec, sent_urls) = if let Some((pid_val, photo_urls)) = resolved_photo {
        let send_ep = if ctx.is_group {
            "/api/group/photo_original/send"
        } else {
            "/api/message/photo_original/send"
        };
        let mut send_payload = build_photo_original_send_payload(
            ctx,
            pid_val,
            &photo_urls,
            width,
            height,
            &session.imei,
            album,
        );
        attach_ttl(&mut send_payload, safe_ttl);
        let params = session.encoded_params(&send_payload)?;
        let form_body = format!("params={params}");
        const FINALIZE_RETRY_DELAYS_MS: [u64; 3] = [1_200, 3_500, 7_000];
        let mut finalize_attempt = 0usize;
        let dec = loop {
            // Keep retry #1 on the same upload edge host; rotate host on retries >= #2 if available.
            let host_step = if finalize_attempt >= 2 && file_hosts.len() > 1 {
                finalize_attempt - 1
            } else {
                0
            };
            let active_host =
                file_hosts[(send_host_idx + host_step) % file_hosts.len()].trim_end_matches('/');
            let url = format!("{active_host}{send_ep}?{}", session.common_params());
            let close_conn = finalize_attempt > 0;
            match post_finalize_once_with_close(session, &url, form_body.clone(), close_conn).await
            {
                Ok(dec) => break dec,
                Err(err)
                    if finalize_attempt < FINALIZE_RETRY_DELAYS_MS.len()
                        && !is_expired_err(&err)
                        && !is_non_retryable_attachment_error(&err) =>
                {
                    let delay_ms = FINALIZE_RETRY_DELAYS_MS[finalize_attempt];
                    finalize_attempt += 1;
                    eprintln!(
                        "[teza][photo] photo_original/send transient error (host={active_host}, client_id={}): {err}; retrying send {finalize_attempt}/{} after {delay_ms}ms",
                        ctx.client_id,
                        FINALIZE_RETRY_DELAYS_MS.len()
                    );
                    sleep_upload_backoff(Duration::from_millis(delay_ms), cancel).await?;
                }
                Err(err) => {
                    return Err(wrap_upload_stage_error(
                        err,
                        format!("finalize photo · {}", compact_host_for_diag(active_host)),
                    ));
                }
            }
        };
        (dec, Some(photo_urls))
    } else if allow_single_shot_fallback && ctx.total_size <= SINGLE_SHOT_PHOTO_MAX_BYTES {
        eprintln!(
            "[teza][photo] falling back to single-shot photo upload (host={send_host_clean}, size={}, client_id={})",
            ctx.total_size, ctx.client_id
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
        body_obj.insert("ttl".into(), json!(safe_ttl));
        body_obj.insert("imei".into(), json!(session.imei));
        if ctx.is_group {
            body_obj.insert("grid".into(), json!(ctx.target));
            body_obj.insert("visibility".into(), json!(0));
        } else {
            body_obj.insert("toid".into(), json!(ctx.target));
        }
        let params = session.encoded_params(&Value::Object(body_obj))?;
        let url = format!(
            "{send_host_clean}{single_ep}?{}&params={params}&type={}",
            session.common_params(),
            ctx.target_type,
        );
        let raw = session
            .post_multipart(&url, "fileContent", ctx.file_name, ctx.mime, &small_bytes)
            .await?;
        let dec = decrypt_response_strict(session, raw)?;
        check_error_code(&dec)?;
        (dec, None)
    } else {
        anyhow::bail!("Upload ảnh không trả về photoId/URL hợp lệ");
    };

    let send_data = send_dec.get("data").unwrap_or(&send_dec);
    let msg_id = pick_str(send_data, &["msgId", "globalMsgId"])
        .unwrap_or_else(|| ctx.client_id.to_string());
    let raw_final_url = if let Some(ref urls) = sent_urls {
        if !urls.hd_url.is_empty() {
            urls.hd_url.clone()
        } else if !urls.org_url.is_empty() {
            urls.org_url.clone()
        } else {
            urls.thumb_url.clone()
        }
    } else {
        pick_str(send_data, &["oriUrl", "hdUrl", "normalUrl", "url", "href"]).unwrap_or_default()
    };
    let final_url = normalize_media_url(&raw_final_url);

    let is_gif = ctx.mime == "image/gif";
    let thumb_url = sent_urls
        .as_ref()
        .map(|u| normalize_media_url(&u.thumb_url))
        .filter(|s| !s.is_empty());
    let group_layout_id = album
        .filter(|b| !b.group_layout_id.trim().is_empty() && b.total_item_in_group > 1)
        .map(|b| b.group_layout_id.trim().to_string());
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
        ts: resolve_sent_message_ts(Some(send_data), ctx.client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_url.is_empty() { None } else { Some(final_url) },
        attachment_name: Some(ctx.file_name.to_string()),
        group_layout_id,
        thumb_url,
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

fn build_asyncfile_msg_payload(
    ctx: &UploadTarget<'_>,
    file_id: &str,
    client_file_id: u64,
    checksum: &str,
    extension: &str,
    file_url: &str,
    imei: &str,
) -> Value {
    let mut send_obj = Map::new();
    send_obj.insert("fileId".into(), json!(file_id));
    send_obj.insert("checksum".into(), json!(checksum));
    send_obj.insert("checksumSha".into(), json!(""));
    send_obj.insert("extension".into(), json!(extension));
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
        send_obj.insert("imei".into(), json!(imei));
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
    file_hosts: &[String],
    send_host_idx: usize,
    chunk_size: usize,
    ttl_ms: i64,
    cancel: Option<&AtomicBool>,
    on_progress: Option<UploadProgressFn<'_>>,
    reader: &mut R,
) -> Result<MessageDto> {
    let safe_ttl = ttl_ms.max(0);
    let upload_ep = if ctx.is_group {
        "/api/group/asyncfile/upload"
    } else {
        "/api/message/asyncfile/upload"
    };

    let mut hasher = Md5::new();
    let upload_res = stream_chunks_upload(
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
    let data_node = upload_res
        .response
        .get("data")
        .unwrap_or(&upload_res.response);
    let file_id = pick_str(data_node, &["fileId", "file_id"])
        .filter(|id| is_valid_upload_id(Some(id.as_str())))
        .ok_or_else(|| {
            anyhow::anyhow!("Máy chủ không trả về fileId hợp lệ sau khi tải tệp lên")
        })?;
    let client_file_id = pick_str(data_node, &["clientFileId", "clientId"])
        .and_then(|s| s.parse::<u64>().ok())
        .unwrap_or(ctx.client_id);
    let http_file_url =
        extract_file_url_from_upload_response(Some(&file_id), &upload_res.response)
            .unwrap_or_default();
    let file_url = if !http_file_url.is_empty() {
        http_file_url
    } else if upload_res.is_duplicate {
        let cached = async_file_done_registry()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take_recent(&file_id);
        if let Some(url) = cached {
            url
        } else {
            match wait_for_async_file_done_cancellable(
                Some(session),
                &file_id,
                Duration::from_secs(3),
                upload_res.last_chunk.as_ref(),
                cancel,
            )
            .await
            {
                Ok(url) => url,
                Err(e) if is_fatal_replay_error(&e) => return Err(e),
                Err(_) => {
                    return Err(DuplicateNeedsNewClientId {
                        client_id: ctx.client_id,
                        is_photo: false,
                    }
                    .into());
                }
            }
        }
    } else {
        let done_timeout = compute_async_file_done_timeout(ctx.total_size);
        wait_for_async_file_done_cancellable(
            Some(session),
            &file_id,
            done_timeout,
            upload_res.last_chunk.as_ref(),
            cancel,
        )
        .await?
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
    let mut send_payload = build_asyncfile_msg_payload(
        ctx,
        &file_id,
        client_file_id,
        &checksum,
        &extension,
        &file_url,
        &session.imei,
    );
    attach_ttl(&mut send_payload, safe_ttl);

    let params = session.encoded_params(&send_payload)?;
    let form_body = format!("params={params}");
    const FINALIZE_RETRY_DELAYS_MS: [u64; 3] = [1_200, 3_500, 7_000];
    let mut finalize_attempt = 0usize;
    let send_dec = loop {
        let host_step = if finalize_attempt >= 2 && file_hosts.len() > 1 {
            finalize_attempt - 1
        } else {
            0
        };
        let active_host =
            file_hosts[(send_host_idx + host_step) % file_hosts.len()].trim_end_matches('/');
        let url = format!("{active_host}{send_ep}?{}", session.common_params());
        let close_conn = finalize_attempt > 0;
        match post_finalize_once_with_close(session, &url, form_body.clone(), close_conn).await {
            Ok(dec) => break dec,
            Err(err)
                if finalize_attempt < FINALIZE_RETRY_DELAYS_MS.len()
                    && !is_expired_err(&err)
                    && !is_non_retryable_attachment_error(&err) =>
            {
                let delay_ms = FINALIZE_RETRY_DELAYS_MS[finalize_attempt];
                finalize_attempt += 1;
                eprintln!(
                    "[teza][file] asyncfile/msg transient error (host={active_host}, client_id={client_file_id}): {err}; retrying send {finalize_attempt}/{} after {delay_ms}ms",
                    FINALIZE_RETRY_DELAYS_MS.len()
                );
                sleep_upload_backoff(Duration::from_millis(delay_ms), cancel).await?;
            }
            Err(err) => {
                return Err(wrap_upload_stage_error(
                    err,
                    format!("finalize file · {}", compact_host_for_diag(active_host)),
                ));
            }
        }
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
        ts: resolve_sent_message_ts(send_dec.get("data"), ctx.client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_url.is_empty() { None } else { Some(final_url) },
        attachment_name: Some(ctx.file_name.to_string()),
        ttl_ms: safe_ttl,
        ..Default::default()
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
    ttl_ms: i64,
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
    let max_photo_bytes = limits
        .effective_max_size_photo_mb()
        .max(25)
        .saturating_mul(1024 * 1024);
    let send_as_image = match force_image {
        Some(v) => v,
        None => is_image_extension(file_name) && total_size <= max_photo_bytes,
    };
    // Pre-check restricted extensions BEFORE reading/uploading any chunks.
    validate_attachment_extension(file_name, limits)?;
    let _ = max_size_cap;
    if send_as_image {
        validate_photo_size_with_limits(total_size, limits)?;
    } else {
        validate_attachment_size_with_limits(total_size, limits)?;
    }

    let mut mime = mime_from_extension(file_name);
    if send_as_image && !mime.starts_with("image/") {
        mime = "image/jpeg";
    }
    let chunk_size = limits.effective_chunk_size();
    let is_group = kind == ThreadKind::Group;
    let file_hosts = file_candidate_hosts(session);
    let (photo_upload_hosts, use_new_photo_ep) = if send_as_image {
        photo_candidate_hosts(session)
    } else {
        (Vec::new(), false)
    };
    let photo_upload_ep = if use_new_photo_ep {
        if is_group {
            "/api/group/upload/photo"
        } else {
            "/api/message/upload/photo"
        }
    } else if is_group {
        "/api/group/photo_original/upload"
    } else {
        "/api/message/photo_original/upload"
    };
    let total_attempts = opts.max_retries.saturating_add(1);
    let mut active_client_id = opts.client_id.unwrap_or_else(next_client_id);

    for attempt in 0..total_attempts {
        if is_upload_cancelled(cancel) {
            anyhow::bail!(UPLOAD_CANCELLED_ERR);
        }
        if attempt > 0 {
            reader.seek(SeekFrom::Start(0)).await?;
        }
        let effective_attempt = opts.host_offset.saturating_add(attempt);
        let send_host_idx = effective_attempt % file_hosts.len();
        let send_host = &file_hosts[send_host_idx];
        let upload_host = if send_as_image && !photo_upload_hosts.is_empty() {
            &photo_upload_hosts[effective_attempt % photo_upload_hosts.len()]
        } else {
            send_host
        };
        let attempt_chunk_size = resolve_effective_upload_chunk_size(chunk_size, effective_attempt);
        let ctx = UploadTarget::new_with_host_and_client_id(
            upload_host,
            thread_id,
            is_group,
            file_name,
            mime,
            total_size,
            caption,
            active_client_id,
        );
        let is_final_attempt = attempt + 1 >= total_attempts;
        let allow_fallback = opts.allow_single_shot_fallback && is_final_attempt;
        let res = if send_as_image {
            send_photo_reader(
                session,
                thread_id,
                &ctx,
                photo_upload_ep,
                &file_hosts,
                send_host_idx,
                attempt_chunk_size,
                allow_fallback,
                opts.album.as_ref(),
                ttl_ms,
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
                &file_hosts,
                send_host_idx,
                attempt_chunk_size,
                ttl_ms,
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
                        "[teza][attachment] recovered on retry {attempt}/{} (image={send_as_image}, host={upload_host}, chunk={attempt_chunk_size}, size={total_size})",
                        opts.max_retries
                    );
                }
                return Ok(msg);
            }
            Err(err) => {
                eprintln!(
                    "[teza][attachment] attempt {}/{total_attempts} failed (image={send_as_image}, host={upload_host}, chunk={attempt_chunk_size}, size={total_size}): {err}",
                    attempt + 1
                );
                if is_final_attempt || is_non_retryable_attachment_error(&err) {
                    return Err(err);
                }
                if find_duplicate_client_id_error(&err).is_some()
                    || is_upload_stage_retryable_protocol_error(&err)
                {
                    active_client_id = next_client_id();
                }
                let backoff_ms = if attempt == 0 { 1_500 } else { 4_000 };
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
    send_attachment_file_named_with_progress_and_ttl(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        force_image,
        opts,
        0,
        cancel,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_named_with_progress_and_ttl<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    caption: &str,
    force_image: Option<bool>,
    opts: AttachmentSendOptions,
    ttl_ms: i64,
    cancel: Option<Arc<AtomicBool>>,
    on_progress: F,
) -> Result<MessageDto>
where
    F: Fn(u64, u64, &str) + Send + Sync,
{
    if is_upload_cancelled(cancel.as_deref()) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let mut file = tokio::fs::File::open(path).await?;
    let meta = file.metadata().await?;
    if !meta.is_file() {
        anyhow::bail!("Đường dẫn không phải tệp hợp lệ");
    }
    let initial_size = meta.len();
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
    validate_attachment_size_with_limits(initial_size, &limits)?;
    if initial_size <= ATOMIC_UPLOAD_SNAPSHOT_MAX_BYTES {
        let mut snapshot = Vec::with_capacity(initial_size as usize);
        file.read_to_end(&mut snapshot).await?;
        let exact_size = snapshot.len() as u64;
        validate_attachment_size_with_limits(exact_size, &limits)?;
        let mut cursor = std::io::Cursor::new(snapshot);
        return send_attachment_reader_with_options(
            session,
            thread_id,
            kind,
            effective_name,
            exact_size,
            caption,
            force_image,
            opts,
            &limits,
            None,
            ttl_ms,
            cancel.as_deref(),
            Some(&on_progress),
            &mut cursor,
        )
        .await;
    }
    send_attachment_reader_with_options(
        session,
        thread_id,
        kind,
        effective_name,
        initial_size,
        caption,
        force_image,
        opts,
        &limits,
        None,
        ttl_ms,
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
    send_attachment_file_with_progress_and_ttl(
        session,
        thread_id,
        kind,
        path,
        caption,
        opts,
        0,
        cancel,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_with_progress_and_ttl<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    caption: &str,
    opts: AttachmentSendOptions,
    ttl_ms: i64,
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
    send_attachment_file_named_with_progress_and_ttl(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        None,
        opts,
        ttl_ms,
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
    send_attachment_file_named_with_options_and_ttl(
        session,
        thread_id,
        kind,
        path,
        file_name,
        caption,
        force_image,
        opts,
        0,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_file_named_with_options_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    caption: &str,
    force_image: Option<bool>,
    opts: AttachmentSendOptions,
    ttl_ms: i64,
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
        ttl_ms,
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
    send_attachment_bytes_with_options_and_ttl(
        session, thread_id, kind, file_name, bytes, caption, opts, 0,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_attachment_bytes_with_options_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    file_name: &str,
    bytes: &[u8],
    caption: &str,
    opts: AttachmentSendOptions,
    ttl_ms: i64,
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
        None,
        ttl_ms,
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
/// (`msgType = 3`), following Zalo PC 26.11.12 / `zca-js`.
pub fn build_voice_forward_payload(
    thread_id: &str,
    kind: ThreadKind,
    voice_url: &str,
    file_size: u64,
    client_id: u64,
    imei: &str,
) -> (&'static str, Value) {
    build_voice_forward_payload_with_duration(
        thread_id, kind, voice_url, voice_url, file_size, None, client_id, imei,
    )
}

#[allow(clippy::too_many_arguments)]
pub fn build_voice_forward_payload_with_duration(
    thread_id: &str,
    kind: ThreadKind,
    voice_url: &str,
    m4a_url: &str,
    file_size: u64,
    duration_ms: Option<u64>,
    client_id: u64,
    imei: &str,
) -> (&'static str, Value) {
    let mut info = Map::new();
    info.insert("voiceUrl".into(), json!(voice_url));
    info.insert("m4aUrl".into(), json!(m4a_url));
    info.insert("fileSize".into(), json!(file_size));
    if let Some(dur) = duration_ms.filter(|&d| d > 0) {
        info.insert("duration".into(), json!(dur));
    }
    let msg_info_str = Value::Object(info).to_string();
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

/// Upload `.m4a` AAC-LC voice bytes via Zalo PC 26.11.12 `/api/{message,group}/voice/upload` +
/// WS `voice_aac_success` (falling back to `asyncfile/upload` + `file_done`),
/// then dispatch a native Zalo voice message (`msgType = 3`) via `/api/{message,group}/forward`.
pub async fn send_voice_bytes(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    audio_bytes: &[u8],
) -> Result<MessageDto> {
    send_voice_bytes_with_duration(session, thread_id, kind, audio_bytes, None).await
}

pub async fn send_voice_bytes_with_duration(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    audio_bytes: &[u8],
    duration_ms: Option<u64>,
) -> Result<MessageDto> {
    send_voice_bytes_with_duration_and_ttl(session, thread_id, kind, audio_bytes, duration_ms, 0)
        .await
}

pub async fn send_voice_bytes_with_duration_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    audio_bytes: &[u8],
    duration_ms: Option<u64>,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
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
    let voice_upload_ep = if is_group {
        "/api/group/voice/upload"
    } else {
        "/api/message/voice/upload"
    };
    let asyncfile_upload_ep = if is_group {
        "/api/group/asyncfile/upload"
    } else {
        "/api/message/asyncfile/upload"
    };
    let total_size = audio_bytes.len() as u64;
    let chunk_size = session.sharefile_limits().effective_chunk_size();

    let mut uploaded: Option<(String, u64, String, String)> = None;
    let mut last_upload_err: Option<anyhow::Error> = None;
    let mut active_client_id = next_client_id();

    // First attempt native Zalo PC `/voice/upload` + WS `voice_aac_success`, then fallback to `/asyncfile/upload`.
    for &(upload_ep, is_native_voice_ep) in &[(voice_upload_ep, true), (asyncfile_upload_ep, false)] {
        if uploaded.is_some() {
            break;
        }
        let upload_attempts = if is_native_voice_ep {
            1
        } else {
            hosts.len().clamp(1, 2)
        };
        for attempt in 0..upload_attempts {
            let file_host = &hosts[attempt % hosts.len()];
            let ctx = UploadTarget::new_with_host_and_client_id(
                file_host,
                clean_tid,
                is_group,
                "voice.m4a",
                "audio/mp4",
                total_size,
                "",
                active_client_id,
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
                Ok(upload_res) => {
                    let data_node = upload_res
                        .response
                        .get("data")
                        .unwrap_or(&upload_res.response);
                    let file_id = pick_str(data_node, &["fileId", "file_id"])
                        .filter(|id| is_valid_upload_id(Some(id.as_str())));
                    let http_file_url = extract_file_url_from_upload_response(
                        file_id.as_deref(),
                        &upload_res.response,
                    )
                    .unwrap_or_default();
                    let resolved: Result<(String, String)> = if !http_file_url.is_empty() {
                        Ok((http_file_url.clone(), http_file_url))
                    } else if let Some(fid) = file_id {
                        if is_native_voice_ep {
                            let done_timeout = Duration::from_secs(12);
                            match wait_for_async_voice_done(&fid, done_timeout).await {
                                Ok(ev) => {
                                    let primary = if !ev.aac_url.is_empty() {
                                        ev.aac_url.clone()
                                    } else {
                                        ev.amr_url.clone()
                                    };
                                    let amr = if !ev.amr_url.is_empty() {
                                        ev.amr_url
                                    } else {
                                        primary.clone()
                                    };
                                    Ok((amr, primary))
                                }
                                Err(_) => {
                                    // Also check if server replied via `file_done` instead of `voice_aac_success`.
                                    let cached = async_file_done_registry()
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .take_recent(&fid);
                                    if let Some(url) = cached {
                                        Ok((url.clone(), url))
                                    } else {
                                        Err(anyhow::anyhow!(
                                            "voice/upload không nhận được voice_aac_success"
                                        ))
                                    }
                                }
                            }
                        } else if upload_res.is_duplicate {
                            let cached = async_file_done_registry()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .take_recent(&fid);
                            if let Some(url) = cached {
                                Ok((url.clone(), url))
                            } else {
                                match wait_for_async_file_done_cancellable(
                                    Some(session),
                                    &fid,
                                    Duration::from_secs(3),
                                    upload_res.last_chunk.as_ref(),
                                    None,
                                )
                                .await
                                {
                                    Ok(url) => Ok((url.clone(), url)),
                                    Err(e) if is_fatal_replay_error(&e) => Err(e),
                                    Err(_) => Err(DuplicateNeedsNewClientId {
                                        client_id: ctx.client_id,
                                        is_photo: false,
                                    }
                                    .into()),
                                }
                            }
                        } else {
                            let done_timeout = compute_async_file_done_timeout(total_size);
                            wait_for_async_file_done_cancellable(
                                Some(session),
                                &fid,
                                done_timeout,
                                upload_res.last_chunk.as_ref(),
                                None,
                            )
                            .await
                            .map(|u| (u.clone(), u))
                        }
                    } else {
                        Err(anyhow::anyhow!(
                            "Máy chủ không trả về fileId hợp lệ sau khi tải tin nhắn thoại lên"
                        ))
                    };
                    match resolved {
                        Ok((voice_url, m4a_url)) if !m4a_url.trim().is_empty() => {
                            uploaded = Some((file_host.clone(), ctx.client_id, voice_url, m4a_url));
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
                            if e.downcast_ref::<DuplicateNeedsNewClientId>().is_some()
                                || is_native_voice_ep
                            {
                                active_client_id = next_client_id();
                            }
                            last_upload_err = Some(e);
                        }
                    }
                }
                Err(e) => {
                    if is_non_retryable_attachment_error(&e) {
                        return Err(e);
                    }
                    if is_native_voice_ep {
                        active_client_id = next_client_id();
                    }
                    last_upload_err = Some(e);
                }
            }
            if attempt + 1 < upload_attempts {
                tokio::time::sleep(Duration::from_millis(350)).await;
            }
        }
    }

    let (primary_host, client_id, voice_url, m4a_url) = match uploaded {
        Some(v) => v,
        None => {
            return Err(last_upload_err.unwrap_or_else(|| {
                anyhow::anyhow!("Không thể tải tệp tin nhắn thoại lên máy chủ")
            }));
        }
    };

    let (forward_ep, mut forward_body) = build_voice_forward_payload_with_duration(
        clean_tid,
        kind,
        &voice_url,
        &m4a_url,
        total_size,
        duration_ms,
        client_id,
        &session.imei,
    );
    attach_ttl(&mut forward_body, safe_ttl);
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
    let final_url = normalize_media_url(&m4a_url);

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: clean_tid.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: "[Tin nhắn thoại]".into(),
        msg_type: "chat.voice".into(),
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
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
        duration_ms: duration_ms.filter(|&d| d > 0),
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

/// Video metadata passed when uploading a native Zalo video message (`msgType = 5`).
#[derive(Debug, Clone, Default)]
pub struct VideoSendMeta {
    pub duration_ms: u64,
    pub width: u32,
    pub height: u32,
    pub thumb_bytes: Option<Vec<u8>>,
    pub thumb_mime: Option<String>,
    pub caption: String,
    pub client_id: Option<u64>,
}

pub fn is_video_extension(file_name: &str) -> bool {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    matches!(ext.as_str(), "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi")
}

/// Build `(endpoint_path, body_json)` for Zalo's native video forward API (`msgType = 5`).
#[allow(clippy::too_many_arguments)]
pub fn build_video_forward_payload(
    thread_id: &str,
    kind: ThreadKind,
    video_url: &str,
    thumb_url: &str,
    duration_ms: u64,
    width: u32,
    height: u32,
    file_size: u64,
    title: &str,
    client_id: u64,
    imei: &str,
) -> (&'static str, Value) {
    let w = if width > 0 { width } else { 1280 };
    let h = if height > 0 { height } else { 720 };
    let props = json!({
        "color": -1,
        "size": -1,
        "type": 1003,
        "subType": 0,
        "ext": {
            "sSrcType": -1,
            "sSrcStr": "",
            "msg_warning_type": 0,
        }
    });
    let msg_info = json!({
        "videoUrl": video_url,
        "thumbUrl": thumb_url,
        "duration": duration_ms.max(1),
        "width": w,
        "height": h,
        "fileSize": file_size,
        "properties": props.to_string(),
        "title": title,
        "videoRotation": 0,
    });
    let is_group = kind == ThreadKind::Group;
    let mut body_map = Map::new();
    body_map.insert("ttl".into(), json!(0));
    body_map.insert("msgType".into(), json!(5));
    body_map.insert("zsource".into(), json!(-1));
    body_map.insert("clientId".into(), json!(client_id.to_string()));
    body_map.insert("imei".into(), json!(imei));
    body_map.insert("msgInfo".into(), json!(msg_info.to_string()));
    if is_group {
        body_map.insert("grid".into(), json!(clean_group_id(thread_id)));
        body_map.insert("visibility".into(), json!(0));
        ("/api/group/forward", Value::Object(body_map))
    } else {
        body_map.insert("toId".into(), json!(thread_id.trim()));
        ("/api/message/forward", Value::Object(body_map))
    }
}

/// Upload a video file via Zalo PC 26.11.12 `/api/{message,group}/video/file/upload` (+ optional
/// thumbnail via `/api/{message,group}/video/thumb/upload`) and dispatch as native `chat.video.msg`
/// (`msgType = 5`) via `/api/{message,group}/forward`.
#[allow(clippy::too_many_arguments)]
pub async fn send_video_file_with_progress<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    meta: VideoSendMeta,
    cancel: Option<Arc<AtomicBool>>,
    on_progress: F,
) -> Result<MessageDto>
where
    F: Fn(u64, u64, &str) + Send + Sync,
{
    send_video_file_with_progress_and_ttl(
        session,
        thread_id,
        kind,
        path,
        file_name,
        meta,
        0,
        cancel,
        on_progress,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn send_video_file_with_progress_and_ttl<F>(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    path: &Path,
    file_name: &str,
    meta: VideoSendMeta,
    ttl_ms: i64,
    cancel: Option<Arc<AtomicBool>>,
    on_progress: F,
) -> Result<MessageDto>
where
    F: Fn(u64, u64, &str) + Send + Sync,
{
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    if is_upload_cancelled(cancel.as_deref()) {
        anyhow::bail!(UPLOAD_CANCELLED_ERR);
    }
    let clean_tid = thread_id.trim();
    if clean_tid.is_empty() {
        anyhow::bail!("Thiếu mã hội thoại");
    }
    let fs_meta = tokio::fs::metadata(path).await?;
    if !fs_meta.is_file() {
        anyhow::bail!("Đường dẫn video không hợp lệ");
    }
    let total_size = fs_meta.len();
    let limits = session.sharefile_limits();
    validate_attachment_size_with_limits(total_size, &limits)?;

    let effective_name = Path::new(file_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|n| !n.is_empty())
        .or_else(|| path.file_name().and_then(|n| n.to_str()))
        .unwrap_or("video.mp4");
    let mime = mime_from_extension(effective_name);
    let hosts = file_candidate_hosts(session);
    if hosts.is_empty() {
        anyhow::bail!("Không có máy chủ tải video khả dụng");
    }
    let is_group = kind == ThreadKind::Group;
    let video_upload_ep = if is_group {
        "/api/group/video/file/upload"
    } else {
        "/api/message/video/file/upload"
    };
    let fallback_upload_ep = if is_group {
        "/api/group/asyncfile/upload"
    } else {
        "/api/message/asyncfile/upload"
    };
    let thumb_upload_ep = if is_group {
        "/api/group/video/thumb/upload"
    } else {
        "/api/message/video/thumb/upload"
    };
    let chunk_size = limits.effective_chunk_size();

    let mut uploaded: Option<(String, u64, String)> = None;
    let mut last_err: Option<anyhow::Error> = None;
    let mut active_client_id = meta.client_id.filter(|&c| c > 0).unwrap_or_else(next_client_id);

    let upload_attempts = hosts.len().clamp(1, 3);
    for (ep_idx, &upload_ep) in [video_upload_ep, fallback_upload_ep].iter().enumerate() {
        if uploaded.is_some() {
            break;
        }
        let ep_attempts = if ep_idx == 0 {
            upload_attempts
        } else {
            hosts.len().clamp(1, 2)
        };
        for attempt in 0..ep_attempts {
            if is_upload_cancelled(cancel.as_deref()) {
                anyhow::bail!(UPLOAD_CANCELLED_ERR);
            }
            let file_host = &hosts[(attempt + ep_idx) % hosts.len()];
            let ctx = UploadTarget::new_with_host_and_client_id(
                file_host,
                clean_tid,
                is_group,
                effective_name,
                mime,
                total_size,
                &meta.caption,
                active_client_id,
            );
            let mut file = tokio::fs::File::open(path).await?;
            match stream_chunks_upload(
                session,
                &mut file,
                &ctx,
                upload_ep,
                false,
                chunk_size,
                None,
                cancel.as_deref(),
                Some(&on_progress),
            )
            .await
            {
                Ok(up_res) => {
                    let data_node = up_res.response.get("data").unwrap_or(&up_res.response);
                    let file_id = pick_str(data_node, &["fileId", "file_id"])
                        .filter(|id| is_valid_upload_id(Some(id.as_str())));
                    let http_url =
                        extract_file_url_from_upload_response(file_id.as_deref(), &up_res.response)
                            .unwrap_or_default();
                    let resolved = if !http_url.is_empty() {
                        Ok(http_url)
                    } else if let Some(fid) = file_id {
                        if up_res.is_duplicate {
                            let cached = async_file_done_registry()
                                .lock()
                                .unwrap_or_else(|e| e.into_inner())
                                .take_recent(&fid);
                            if let Some(url) = cached {
                                Ok(url)
                            } else {
                                match wait_for_async_file_done_cancellable(
                                    Some(session),
                                    &fid,
                                    Duration::from_secs(3),
                                    up_res.last_chunk.as_ref(),
                                    cancel.as_deref(),
                                )
                                .await
                                {
                                    Ok(url) => Ok(url),
                                    Err(e) if is_fatal_replay_error(&e) => Err(e),
                                    Err(_) => Err(DuplicateNeedsNewClientId {
                                        client_id: ctx.client_id,
                                        is_photo: false,
                                    }
                                    .into()),
                                }
                            }
                        } else {
                            let done_timeout = compute_async_file_done_timeout(total_size);
                            wait_for_async_file_done_cancellable(
                                Some(session),
                                &fid,
                                done_timeout,
                                up_res.last_chunk.as_ref(),
                                cancel.as_deref(),
                            )
                            .await
                        }
                    } else {
                        Err(anyhow::anyhow!(
                            "Máy chủ không trả về fileId hợp lệ khi tải video"
                        ))
                    };
                    match resolved {
                        Ok(vurl) if !vurl.trim().is_empty() => {
                            uploaded = Some((file_host.clone(), ctx.client_id, vurl));
                            break;
                        }
                        Ok(_) => {
                            last_err = Some(anyhow::anyhow!("Không nhận được URL video từ máy chủ"));
                        }
                        Err(e) => {
                            if is_non_retryable_attachment_error(&e) {
                                return Err(e);
                            }
                            active_client_id = next_client_id();
                            last_err = Some(e);
                        }
                    }
                }
                Err(e) => {
                    if is_non_retryable_attachment_error(&e) {
                        return Err(e);
                    }
                    active_client_id = next_client_id();
                    last_err = Some(e);
                }
            }
        }
    }

    let (primary_host, client_id, video_url) = match uploaded {
        Some(v) => v,
        None => {
            return Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không thể tải video lên máy chủ")));
        }
    };

    // Optional thumbnail upload via `/api/{message,group}/video/thumb/upload`.
    let mut thumb_url = String::new();
    if let Some(ref thumb_bytes) = meta.thumb_bytes {
        if !thumb_bytes.is_empty() && thumb_bytes.len() <= 5 * 1024 * 1024 {
            let thumb_mime = meta
                .thumb_mime
                .as_deref()
                .filter(|s| !s.is_empty())
                .unwrap_or("image/jpeg");
            let thumb_client_id = next_internal_client_id();
            let thumb_ctx = UploadTarget::new_with_host_and_client_id(
                &primary_host,
                clean_tid,
                is_group,
                "thumb.jpg",
                thumb_mime,
                thumb_bytes.len() as u64,
                "",
                thumb_client_id,
            );
            let mut cursor = std::io::Cursor::new(thumb_bytes.as_slice());
            if let Ok(t_res) = stream_chunks_upload(
                session,
                &mut cursor,
                &thumb_ctx,
                thumb_upload_ep,
                true,
                chunk_size,
                None,
                cancel.as_deref(),
                None,
            )
            .await
            {
                let d = t_res.response.get("data").unwrap_or(&t_res.response);
                if let Some(u) = pick_str(d, &["hdUrl", "normalUrl", "thumbUrl", "oriUrl", "url"])
                {
                    thumb_url = u;
                } else if let Some(pid) = pick_str(d, &["photoId", "fileId"])
                    .filter(|id| is_valid_upload_id(Some(id.as_str())))
                {
                    if let Ok(ev) = wait_for_async_photo_done_cancellable(
                        Some(session),
                        &pid,
                        Duration::from_secs(10),
                        t_res.last_chunk.as_ref(),
                        cancel.as_deref(),
                    )
                    .await
                    {
                        thumb_url = if !ev.thumb_url.is_empty() {
                            ev.thumb_url
                        } else if !ev.org_url.is_empty() {
                            ev.org_url
                        } else {
                            ev.hd_url
                        };
                    }
                }
            }
        }
    }

    let (forward_ep, mut forward_body) = build_video_forward_payload(
        clean_tid,
        kind,
        &video_url,
        &thumb_url,
        meta.duration_ms,
        meta.width,
        meta.height,
        total_size,
        meta.caption.trim(),
        client_id,
        &session.imei,
    );
    attach_ttl(&mut forward_body, safe_ttl);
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
                .unwrap_or_else(|| anyhow::anyhow!("Không thể gửi video qua Zalo")));
        }
    };

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());
    let final_video_url = normalize_media_url(&video_url);
    let final_thumb_url = normalize_media_url(&thumb_url);

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: clean_tid.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: if meta.caption.trim().is_empty() {
            "[Video]".into()
        } else {
            meta.caption.trim().to_string()
        },
        msg_type: "chat.video.msg".into(),
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: if final_video_url.is_empty() {
            None
        } else {
            Some(final_video_url)
        },
        attachment_name: Some(effective_name.to_string()),
        duration_ms: if meta.duration_ms > 0 {
            Some(meta.duration_ms)
        } else {
            None
        },
        thumb_url: if final_thumb_url.is_empty() {
            None
        } else {
            Some(final_thumb_url)
        },
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

/// Percent-encode non-ASCII and unsafe URI characters while preserving RFC 3986 structural
/// delimiters and already-valid `%XX` escape triplets (matching Zalo PC `encodeURI`).
pub fn encode_link_uri(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = String::with_capacity(raw.len());
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b == b'%'
            && i + 2 < bytes.len()
            && bytes[i + 1].is_ascii_hexdigit()
            && bytes[i + 2].is_ascii_hexdigit()
        {
            out.push('%');
            out.push(bytes[i + 1] as char);
            out.push(bytes[i + 2] as char);
            i += 3;
            continue;
        }
        let keep = b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_'
                    | b'.'
                    | b'!'
                    | b'~'
                    | b'*'
                    | b'\''
                    | b'('
                    | b')'
                    | b';'
                    | b'/'
                    | b'?'
                    | b':'
                    | b'@'
                    | b'&'
                    | b'='
                    | b'+'
                    | b'$'
                    | b','
                    | b'#'
            );
        if keep {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
        i += 1;
    }
    out
}

/// Parse decrypted `/api/message/parselink` payload into a `LinkPreviewDto`,
/// unwrapping Zalo's nested `{ data: { data: { title, desc, href, src, thumb, media } } }` envelope.
pub fn parse_link_preview_response(dec: &Value, fallback_link: &str) -> LinkPreviewDto {
    let outer_data = match dec.get("data").unwrap_or(dec) {
        Value::String(s) => serde_json::from_str::<Value>(s).unwrap_or(Value::Null),
        other => other.clone(),
    };
    let data_obj = match outer_data.get("data") {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s).unwrap_or(outer_data),
        Some(inner) if inner.is_object() => inner.clone(),
        _ => outer_data,
    };
    let href = pick_str(&data_obj, &["href", "link", "url"])
        .unwrap_or_else(|| fallback_link.to_string());
    let title = pick_str(&data_obj, &["title"]).unwrap_or_default();
    let desc = pick_str(&data_obj, &["desc", "description"]).unwrap_or_default();
    let src = pick_str(&data_obj, &["src", "source"]).unwrap_or_default();
    let thumb = pick_str(&data_obj, &["thumb", "thumbUrl", "image"])
        .map(|u| normalize_media_url(&u))
        .unwrap_or_default();
    let link_type = data_obj
        .get("type")
        .and_then(|v| v.as_i64())
        .unwrap_or(0);
    let media_json = data_obj
        .get("media")
        .map(|m| match m {
            Value::String(s) => s.clone(),
            other => other.to_string(),
        })
        .unwrap_or_default();
    LinkPreviewDto {
        href,
        title,
        desc,
        src,
        thumb,
        link_type,
        media_json,
    }
}

/// Parse a URL via Zalo PC 26.11.12 `GET /api/message/parselink` (cmd 11285) to obtain rich OpenGraph metadata.
pub async fn parse_link(session: &Session, raw_url: &str) -> Result<LinkPreviewDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let clean_link = raw_url.trim();
    if clean_link.is_empty()
        || (!clean_link.starts_with("http://") && !clean_link.starts_with("https://"))
    {
        anyhow::bail!("URL không hợp lệ");
    }
    let encoded_link = encode_link_uri(clean_link);
    let body = obj(&[
        ("link", json!(encoded_link)),
        ("version", json!(1)),
        ("imei", json!(session.imei)),
    ]);
    let params = session.encoded_params(&body)?;
    let hosts = file_candidate_hosts(session);
    for host in hosts {
        let url = format!(
            "{}/api/message/parselink?{}&params={params}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.get_json(&url).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                match check_error_code(&dec) {
                    Ok(()) => return Ok(parse_link_preview_response(&dec, clean_link)),
                    Err(e) if is_expired_err(&e) => return Err(e),
                    Err(_) => {}
                }
            }
            Err(e) if is_expired_err(&e) => return Err(e),
            Err(_) => {}
        }
    }
    anyhow::bail!("Không thể phân tích liên kết")
}

/// Send a rich link message via Zalo PC 26.11.12 `POST /api/message/link` (1-1) or `/api/group/sendlink` (group).
#[allow(clippy::too_many_arguments)]
pub async fn send_link_message(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    preview: &LinkPreviewDto,
    mentions: &[OutgoingMention],
    urgency: u8,
) -> Result<MessageDto> {
    send_link_message_with_styles(session, thread_id, kind, text, preview, mentions, urgency, None)
        .await
}

/// Build the encrypted request body for `POST /api/message/link` or `/api/group/sendlink`,
/// attaching `metaData.urgency` and `textProperties` (matching Zalo PC 26.11.12 `sendLinkMessage`).
#[allow(clippy::too_many_arguments)]
fn build_link_message_body(
    thread_id: &str,
    is_group: bool,
    msg_text: &str,
    title: &str,
    preview: &LinkPreviewDto,
    client_id: u64,
    mention_info: &str,
    imei: &str,
    urgency: u8,
    text_properties: Option<&str>,
) -> Value {
    let mut body_map = Map::new();
    body_map.insert("msg".into(), json!(msg_text));
    body_map.insert("href".into(), json!(preview.href));
    body_map.insert("src".into(), json!(preview.src));
    body_map.insert("title".into(), json!(title));
    body_map.insert("desc".into(), json!(preview.desc));
    body_map.insert("language".into(), json!("vi"));
    body_map.insert("thumb".into(), json!(preview.thumb));
    body_map.insert("type".into(), json!(preview.link_type));
    body_map.insert(
        "media".into(),
        json!(if preview.media_json.trim().is_empty() {
            "{}"
        } else {
            preview.media_json.as_str()
        }),
    );
    body_map.insert("clientId".into(), json!(client_id));
    body_map.insert("mentionInfo".into(), json!(mention_info));
    body_map.insert("imei".into(), json!(imei));
    body_map.insert("ttl".into(), json!(0));
    if is_group {
        body_map.insert("grid".into(), json!(clean_group_id(thread_id)));
        body_map.insert("visibility".into(), json!(0));
    } else {
        body_map.insert("toId".into(), json!(thread_id.trim()));
    }
    let mut body = Value::Object(body_map);
    attach_urgency_metadata(&mut body, urgency);
    attach_text_properties(&mut body, text_properties);
    body
}

/// Send a rich link message with optional Zalo PC 26.11.12 `textProperties` (`styles`).
#[allow(clippy::too_many_arguments)]
pub async fn send_link_message_with_styles(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    preview: &LinkPreviewDto,
    mentions: &[OutgoingMention],
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
) -> Result<MessageDto> {
    send_link_message_with_styles_and_ttl(
        session,
        thread_id,
        kind,
        text,
        preview,
        mentions,
        urgency,
        text_styles,
        0,
    )
    .await
}

/// Send a rich link message with optional `textProperties` (`styles`) and disappearing-message `ttl_ms`.
#[allow(clippy::too_many_arguments)]
pub async fn send_link_message_with_styles_and_ttl(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
    text: &str,
    preview: &LinkPreviewDto,
    mentions: &[OutgoingMention],
    urgency: u8,
    text_styles: Option<&[TextStyleSpanDto]>,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    let client_id = next_client_id();
    let is_group = kind == ThreadKind::Group;
    let clean_mentions = sanitize_outgoing_mentions(text, mentions);
    let mention_info = if !clean_mentions.is_empty() {
        serde_json::to_string(&clean_mentions)?
    } else {
        String::new()
    };
    let clean_urgency = if matches!(urgency, 1 | 2) { urgency } else { 0 };
    let msg_text = if text.trim().is_empty() {
        preview.href.clone()
    } else {
        text.trim().to_string()
    };
    let title = if preview.title.trim().is_empty() {
        preview.href.clone()
    } else {
        preview.title.trim().to_string()
    };
    let clean_styles: Option<Vec<TextStyleSpanDto>> = text_styles
        .map(|s| sanitize_text_styles(s, msg_text.encode_utf16().count()))
        .filter(|v| !v.is_empty());
    let text_properties = clean_styles
        .as_deref()
        .and_then(|s| serialize_text_properties(s, &msg_text));

    let url = if is_group {
        format!(
            "{}/api/group/sendlink?{}",
            session.domains.group.trim_end_matches('/'),
            session.common_params()
        )
    } else {
        format!(
            "{}/api/message/link?{}",
            resolve_chat_host(session),
            session.common_params()
        )
    };
    let mut body = build_link_message_body(
        thread_id,
        is_group,
        &msg_text,
        &title,
        preview,
        client_id,
        &mention_info,
        &session.imei,
        clean_urgency,
        text_properties.as_deref(),
    );
    attach_ttl(&mut body, safe_ttl);
    let params = session.encoded_params(&body)?;
    let raw = session.post_form(&url, format!("params={params}")).await?;
    let dec = session.maybe_decrypt(raw, session.session_key_bytes());
    check_error_code(&dec)?;

    let msg_id = dec
        .get("data")
        .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
        .unwrap_or_else(|| client_id.to_string());

    let (display_text, preserved_styles) = if preview.desc.trim().is_empty() {
        if msg_text.contains(&preview.href) {
            (msg_text, clean_styles)
        } else {
            (format!("{msg_text}\n{}", preview.href), clean_styles)
        }
    } else if msg_text == preview.href {
        // `display_text` prepends `title` + `desc` ahead of `href`, so offsets relative to `msg_text`
        // no longer align with offset 0 of `display_text`.
        (format!("{title}\n{}\n{}", preview.desc.trim(), preview.href), None)
    } else {
        (format!("{msg_text}\n{title}\n{}", preview.href), clean_styles)
    };

    Ok(MessageDto {
        msg_id,
        cli_msg_id: Some(client_id.to_string()),
        thread_id: thread_id.to_string(),
        sender_id: session.profile.uid.clone(),
        sender_name: "Bạn".into(),
        text: display_text,
        msg_type: "chat.link".into(),
        ts: resolve_sent_message_ts(dec.get("data"), client_id),
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: Some(preview.href.clone()),
        attachment_name: Some(title),
        mentions: outgoing_to_message_mentions(&clean_mentions),
        urgency: clean_urgency,
        thumb_url: if preview.thumb.trim().is_empty() {
            None
        } else {
            Some(preview.thumb.clone())
        },
        text_styles: preserved_styles,
        ttl_ms: safe_ttl,
        ..Default::default()
    })
}

fn default_media_forward_properties_json() -> String {
    json!({
        "color": -1,
        "size": -1,
        "type": 1003,
        "subType": 0,
        "ext": {
            "sSrcType": -1,
            "sSrcStr": "",
            "msg_warning_type": 0,
        }
    })
    .to_string()
}

/// Build Zalo PC 26.11.12 single-recipient native media forward `(msgType, msgInfo)` for
/// `POST /api/{message,group}/forward` (media types `1..=5` ONLY: FILE, PHOTO, VOICE, GIF, VIDEO).
/// Text, sticker, and link messages are NOT supported by `/forward` and must use `/mforward`
/// (`build_multi_forward_msg_type_and_info`) or direct `send_text` / `send_sticker` / `send_link_message`.
pub fn build_native_forward_msg_type_and_info(msg: &MessageDto) -> Option<(i32, Value)> {
    let mt = msg.msg_type.trim().to_ascii_lowercase();
    let url = msg
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
    let thumb = msg
        .thumb_url
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));

    if matches!(mt.as_str(), "chat.photo" | "photo" | "2" | "11" | "32" | "chat.doodle" | "5" | "37") {
        let photo_url = url?;
        let caption = extract_forward_caption(&msg.msg_type, &msg.text, msg.attachment_name.as_deref());
        let photo_id = if msg.msg_id.trim().is_empty() {
            "0"
        } else {
            msg.msg_id.trim()
        };
        let mut info = json!({
            "photoId": photo_id,
            "title": caption,
            "oriUrl": photo_url,
            "thumbUrl": thumb.unwrap_or(photo_url),
            "hdUrl": photo_url,
            "normalUrl": photo_url,
            "width": "",
            "height": "",
            "properties": default_media_forward_properties_json(),
        });
        if let Some(ref glid) = msg.group_layout_id {
            if let Some(m) = info.as_object_mut() {
                m.insert("groupLayoutId".into(), json!(glid));
            }
        }
        return Some((2, info));
    }

    if matches!(mt.as_str(), "chat.gif" | "gif" | "7" | "49") {
        let gif_url = url?;
        let caption = extract_forward_caption(&msg.msg_type, &msg.text, msg.attachment_name.as_deref());
        return Some((
            4,
            json!({
                "href": gif_url,
                "thumbUrl": thumb.unwrap_or(gif_url),
                "hdUrl": gif_url,
                "width": Value::Null,
                "height": Value::Null,
                "msg": caption,
            }),
        ));
    }

    if matches!(mt.as_str(), "chat.video" | "chat.video.msg" | "video" | "18" | "44") {
        let video_url = url?;
        let caption = extract_forward_caption(&msg.msg_type, &msg.text, msg.attachment_name.as_deref());
        return Some((
            5,
            json!({
                "videoUrl": video_url,
                "thumbUrl": thumb.unwrap_or(""),
                "duration": msg.duration_ms.unwrap_or(0).max(1),
                "width": Value::Null,
                "height": Value::Null,
                "fileSize": Value::Null,
                "properties": default_media_forward_properties_json(),
                "videoRotation": 0,
                "title": caption,
            }),
        ));
    }

    if matches!(mt.as_str(), "chat.voice" | "voice" | "chat.audio" | "audio" | "3" | "31") {
        let voice_url = url?;
        return Some((
            3,
            json!({
                "voiceUrl": voice_url,
                "m4aUrl": voice_url,
                "duration": msg.duration_ms.unwrap_or(0).max(1),
            }),
        ));
    }

    if matches!(mt.as_str(), "chat.file" | "share.file" | "file" | "19" | "46") {
        let file_url = url?;
        let file_name = msg
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("teza-"))
            .unwrap_or("attachment.bin");
        let ext = Path::new(file_name)
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("");
        return Some((
            1,
            json!({
                "url": file_url,
                "fileName": file_name,
                "extension": ext,
                "checksum": "",
                "size": 0,
            }),
        ));
    }

    None
}

/// Build Zalo PC 26.11.12 multi-recipient forward `(MSG_TYPE_MULTI_FW, msgInfo)` for
/// `POST /api/{message,group}/mforward`, using string codes `"1"` (TEXT), `"2"` (STICKER), `"3"` (LINK).
pub fn build_multi_forward_msg_type_and_info(msg: &MessageDto) -> Option<(&'static str, Value)> {
    let mt = msg.msg_type.trim().to_ascii_lowercase();
    let url = msg
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));
    let thumb = msg
        .thumb_url
        .as_deref()
        .map(str::trim)
        .filter(|s| s.starts_with("http://") || s.starts_with("https://"));

    if matches!(mt.as_str(), "chat.sticker" | "sticker" | "4" | "13" | "35" | "36")
        || mt.contains("sticker")
    {
        let (cid, sid, stype) = parse_sticker_ids_and_type_from_message(
            msg.attachment_name.as_deref(),
            msg.attachment_url.as_deref(),
        )?;
        return Some((
            "2",
            json!({
                "emoId": sid,
                "catId": cid,
                "type": stype,
                "extInfo": "",
            }),
        ));
    }

    if matches!(mt.as_str(), "chat.link" | "link" | "40") {
        let href = url?;
        let title = msg
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(href);
        return Some((
            "3",
            json!({
                "link": href,
                "linkTitle": title,
                "linkDesc": "",
                "linkThumb": thumb.unwrap_or(""),
                "linkType": 0,
                "extData": "{}",
                "message": msg.text,
            }),
        ));
    }

    if matches!(mt.as_str(), "chat.text" | "webchat" | "text" | "1") && !msg.text.trim().is_empty() {
        return Some((
            "1",
            json!({
                "message": msg.text,
            }),
        ));
    }

    None
}

/// Extract server-assigned `msgId`s from a Zalo `mforward` response (`data.success[]`), indexed
/// both by `clientId` and by normalized recipient ID (`toUid` / `grid`).
pub fn parse_mforward_success_ids(
    dec: &Value,
) -> (
    std::collections::HashMap<String, String>,
    std::collections::HashMap<String, String>,
) {
    let mut by_client_id = std::collections::HashMap::new();
    let mut by_target_id = std::collections::HashMap::new();
    let data_owned;
    let data = match dec.get("data") {
        Some(Value::String(s)) => {
            data_owned = serde_json::from_str::<Value>(s).unwrap_or(Value::Null);
            &data_owned
        }
        Some(v) => v,
        None => dec,
    };
    let success_arr = data
        .get("success")
        .and_then(Value::as_array)
        .or_else(|| dec.get("success").and_then(Value::as_array));
    let Some(items) = success_arr else {
        return (by_client_id, by_target_id);
    };
    for entry in items {
        let Some(msg_id) = pick_str(entry, &["msgId", "globalMsgId", "gMsgId", "msg_id"])
            .filter(|s| !s.is_empty() && s != "0")
        else {
            continue;
        };
        if let Some(cid) = pick_str(entry, &["clientId", "cliMsgId", "client_id"])
            .filter(|s| !s.is_empty() && s != "0")
        {
            by_client_id.insert(cid, msg_id.clone());
        }
        if let Some(tid) = pick_str(entry, &["grid", "toUid", "toId", "userId", "uid", "idTo"])
            .map(|s| clean_group_id(&s).trim().to_string())
            .filter(|s| !s.is_empty() && s != "0")
        {
            by_target_id.insert(tid, msg_id);
        }
    }
    (by_client_id, by_target_id)
}

async fn forward_text_sticker_or_link_single(
    session: &Session,
    target_thread_id: &str,
    target_kind: ThreadKind,
    msg: &MessageDto,
    ttl_ms: i64,
) -> Result<MessageDto> {
    let safe_ttl = ttl_ms.max(0);
    let mt = msg.msg_type.trim().to_ascii_lowercase();
    if matches!(mt.as_str(), "chat.sticker" | "sticker" | "4" | "13" | "35" | "36")
        || mt.contains("sticker")
    {
        if let Some((cid, sid, stype)) = parse_sticker_ids_and_type_from_message(
            msg.attachment_name.as_deref(),
            msg.attachment_url.as_deref(),
        ) {
            return send_sticker_with_ttl(
                session,
                target_thread_id,
                target_kind,
                sid.max(0) as u64,
                cid.max(0) as u64,
                stype.max(0) as u64,
                safe_ttl,
            )
            .await;
        }
    }
    if matches!(mt.as_str(), "chat.link" | "link" | "40") {
        if let Some(href) = msg
            .attachment_url
            .as_deref()
            .map(str::trim)
            .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
        {
            let title = msg
                .attachment_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(href)
                .to_string();
            let preview = LinkPreviewDto {
                href: href.to_string(),
                title,
                desc: String::new(),
                src: String::new(),
                thumb: msg.thumb_url.clone().unwrap_or_default(),
                link_type: 0,
                media_json: String::new(),
            };
            return send_link_message_with_styles_and_ttl(
                session,
                target_thread_id,
                target_kind,
                &msg.text,
                &preview,
                &[],
                0,
                None,
                safe_ttl,
            )
            .await;
        }
    }
    if !msg.text.trim().is_empty() {
        return send_text_with_styles_and_ttl(
            session,
            target_thread_id,
            target_kind,
            &msg.text,
            &[],
            0,
            None,
            safe_ttl,
        )
        .await;
    }
    anyhow::bail!("Tin nhắn không hỗ trợ chuyển tiếp trực tiếp qua máy chủ")
}

/// Forward a single message natively via Zalo PC 26.11.12 `POST /api/{message,group}/forward` (zero re-upload).
pub async fn forward_message_native(
    session: &Session,
    target_thread_id: &str,
    target_kind: ThreadKind,
    msg: &MessageDto,
) -> Result<MessageDto> {
    forward_message_native_with_ttl(session, target_thread_id, target_kind, msg, 0).await
}

pub async fn forward_message_native_with_ttl(
    session: &Session,
    target_thread_id: &str,
    target_kind: ThreadKind,
    msg: &MessageDto,
    ttl_ms: i64,
) -> Result<MessageDto> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }
    let safe_ttl = ttl_ms.max(0);
    let Some((msg_type_code, msg_info)) = build_native_forward_msg_type_and_info(msg) else {
        anyhow::bail!("Tin nhắn không hỗ trợ chuyển tiếp trực tiếp qua máy chủ");
    };
    let client_id = next_client_id();
    let is_group = target_kind == ThreadKind::Group;
    let mut body = Map::new();
    body.insert("ttl".into(), json!(safe_ttl));
    body.insert("msgType".into(), json!(msg_type_code));
    body.insert("zsource".into(), json!(-1));
    body.insert("clientId".into(), json!(client_id.to_string()));
    body.insert("imei".into(), json!(session.imei));
    body.insert("msgInfo".into(), json!(msg_info.to_string()));
    let ep = if is_group {
        body.insert("grid".into(), json!(clean_group_id(target_thread_id)));
        body.insert("visibility".into(), json!(0));
        "/api/group/forward"
    } else {
        body.insert("toId".into(), json!(target_thread_id.trim()));
        "/api/message/forward"
    };

    let hosts = file_candidate_hosts(session);
    let params = session.encoded_params(&Value::Object(body))?;
    let form_body = format!("params={params}");
    let mut last_err = None;
    for host in hosts {
        let url = format!(
            "{}{ep}?{}",
            host.trim_end_matches('/'),
            session.common_params()
        );
        match session.post_form_idempotent(&url, form_body.clone()).await {
            Ok(raw) => {
                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                match check_error_code(&dec) {
                    Ok(()) => {
                        let new_msg_id = dec
                            .get("data")
                            .and_then(|d| pick_str(d, &["msgId", "globalMsgId"]))
                            .unwrap_or_else(|| client_id.to_string());
                        return Ok(MessageDto {
                            msg_id: new_msg_id,
                            cli_msg_id: Some(client_id.to_string()),
                            thread_id: target_thread_id.to_string(),
                            sender_id: session.profile.uid.clone(),
                            sender_name: "Bạn".into(),
                            text: msg.text.clone(),
                            msg_type: msg.msg_type.clone(),
                            ts: resolve_sent_message_ts(dec.get("data"), client_id),
                            is_outgoing: true,
                            is_recalled: false,
                            is_pinned: false,
                            quote: None,
                            reactions: Vec::new(),
                            attachment_url: msg.attachment_url.clone(),
                            attachment_name: msg.attachment_name.clone(),
                            duration_ms: msg.duration_ms,
                            thumb_url: msg.thumb_url.clone(),
                            ttl_ms: safe_ttl,
                            ..Default::default()
                        });
                    }
                    Err(e) => {
                        if matches!(
                            e.downcast_ref::<SessionError>(),
                            Some(SessionError::Expired { .. })
                        ) {
                            return Err(e);
                        }
                        last_err = Some(e);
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
                last_err = Some(e);
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Chuyển tiếp trực tiếp thất bại")))
}

/// Multi-recipient native server forward (`POST /api/message/mforward` & `/api/group/mforward`
/// for TEXT `"1"`, STICKER `"2"`, LINK `"3"`), dispatching single-target text/sticker/link via
/// `send_text`/`send_sticker`/`send_link_message` and media messages via `/api/{message,group}/forward`.
pub async fn mforward_message_native(
    session: &Session,
    targets: &[(String, ThreadKind)],
    msg: &MessageDto,
) -> Result<Vec<(String, Result<MessageDto>)>> {
    let targets_with_ttl: Vec<(String, ThreadKind, i64)> = targets
        .iter()
        .map(|(tid, kind)| (tid.clone(), *kind, 0))
        .collect();
    mforward_message_native_with_ttls(session, &targets_with_ttl, msg).await
}

pub async fn mforward_message_native_with_ttls(
    session: &Session,
    targets: &[(String, ThreadKind, i64)],
    msg: &MessageDto,
) -> Result<Vec<(String, Result<MessageDto>)>> {
    if !session.is_authenticated() {
        anyhow::bail!("Chưa đăng nhập");
    }

    let mut results: Vec<(String, Result<MessageDto>)> = Vec::with_capacity(targets.len());

    // 1. TEXT ("1"), STICKER ("2"), LINK ("3"): use `/mforward` when batching multiple targets,
    //    or direct `send_text`/`send_sticker`/`send_link_message` for single target / per-target fallback.
    if let Some((multi_msg_type, msg_info)) = build_multi_forward_msg_type_and_info(msg) {
        if targets.len() <= 1 {
            for (tid, kind, ttl_ms) in targets {
                let res =
                    forward_text_sticker_or_link_single(session, tid, *kind, msg, *ttl_ms).await;
                results.push((tid.clone(), res));
            }
            return Ok(results);
        }

        let mut direct_targets: Vec<(String, ThreadKind, u64, i64)> = Vec::new();
        let mut group_targets: Vec<(String, ThreadKind, u64, i64)> = Vec::new();
        for (tid, kind, ttl_ms) in targets {
            let cid = next_client_id();
            let safe_ttl = (*ttl_ms).max(0);
            if *kind == ThreadKind::Group {
                group_targets.push((tid.clone(), *kind, cid, safe_ttl));
            } else {
                direct_targets.push((tid.clone(), *kind, cid, safe_ttl));
            }
        }

        let hosts = file_candidate_hosts(session);
        let mforward_batch = |is_group: bool, batch: Vec<(String, ThreadKind, u64, i64)>| {
            let hosts = hosts.clone();
            let msg_info_str = msg_info.to_string();
            async move {
                let mut out: Vec<(String, Result<MessageDto>)> = Vec::new();
                if batch.is_empty() {
                    return Ok(out);
                }
                if batch.len() == 1 {
                    let (tid, kind, _, ttl_ms) = &batch[0];
                    let res =
                        forward_text_sticker_or_link_single(session, tid, *kind, msg, *ttl_ms)
                            .await;
                    out.push((tid.clone(), res));
                    return Ok(out);
                }
                let mut body = Map::new();
                body.insert("msgType".into(), json!(multi_msg_type));
                body.insert("totalIds".into(), json!(batch.len()));
                body.insert("msgInfo".into(), json!(msg_info_str));
                body.insert("ttl".into(), json!(0));
                body.insert("zsource".into(), json!(-1));
                let ep = if is_group {
                    let grids: Vec<Value> = batch
                        .iter()
                        .map(|(tid, _, cid, ttl_ms)| {
                            json!({
                                "grid": clean_group_id(tid),
                                "clientId": cid.to_string(),
                                "visibility": 0,
                                "ttl": *ttl_ms,
                            })
                        })
                        .collect();
                    body.insert("grids".into(), json!(grids));
                    "/api/group/mforward"
                } else {
                    let to_ids: Vec<Value> = batch
                        .iter()
                        .map(|(tid, _, cid, ttl_ms)| {
                            json!({
                                "toUid": tid.trim(),
                                "clientId": cid.to_string(),
                                "ttl": *ttl_ms,
                            })
                        })
                        .collect();
                    body.insert("toIds".into(), json!(to_ids));
                    body.insert("imei".into(), json!(session.imei));
                    "/api/message/mforward"
                };
                let mut success_maps: Option<(
                    std::collections::HashMap<String, String>,
                    std::collections::HashMap<String, String>,
                )> = None;
                let mut response_data: Option<Value> = None;
                let mut expired_err: Option<anyhow::Error> = None;
                if let Ok(params) = session.encoded_params(&Value::Object(body)) {
                    let form_body = format!("params={params}");
                    for host in &hosts {
                        let url = format!(
                            "{}{ep}?{}",
                            host.trim_end_matches('/'),
                            session.common_params()
                        );
                        match session.post_form_idempotent(&url, form_body.clone()).await {
                            Ok(raw) => {
                                let dec = session.maybe_decrypt(raw, session.session_key_bytes());
                                match check_error_code(&dec) {
                                    Ok(()) => {
                                        let maps = parse_mforward_success_ids(&dec);
                                        if !maps.0.is_empty() || !maps.1.is_empty() {
                                            success_maps = Some(maps);
                                            response_data = dec.get("data").cloned();
                                        }
                                        break;
                                    }
                                    Err(e)
                                        if matches!(
                                            e.downcast_ref::<SessionError>(),
                                            Some(SessionError::Expired { .. })
                                        ) =>
                                    {
                                        expired_err = Some(e);
                                        break;
                                    }
                                    Err(_) => {}
                                }
                            }
                            Err(e)
                                if matches!(
                                    e.downcast_ref::<SessionError>(),
                                    Some(SessionError::Expired { .. })
                                ) =>
                            {
                                expired_err = Some(e);
                                break;
                            }
                            Err(_) => {}
                        }
                    }
                }
                if let Some(exp) = expired_err {
                    return Err(exp);
                }
                for (tid, kind, cid, ttl_ms) in batch {
                    let matched_msg_id = success_maps.as_ref().and_then(|(by_cid, by_tid)| {
                        by_cid
                            .get(&cid.to_string())
                            .or_else(|| by_tid.get(clean_group_id(&tid).trim()))
                            .or_else(|| by_tid.get(tid.trim()))
                            .cloned()
                    });
                    if let Some(server_msg_id) = matched_msg_id {
                        out.push((
                            tid.clone(),
                            Ok(MessageDto {
                                msg_id: server_msg_id,
                                cli_msg_id: Some(cid.to_string()),
                                thread_id: tid,
                                sender_id: session.profile.uid.clone(),
                                sender_name: "Bạn".into(),
                                text: msg.text.clone(),
                                msg_type: msg.msg_type.clone(),
                                ts: resolve_sent_message_ts(response_data.as_ref(), cid),
                                is_outgoing: true,
                                is_recalled: false,
                                is_pinned: false,
                                quote: None,
                                reactions: Vec::new(),
                                attachment_url: msg.attachment_url.clone(),
                                attachment_name: msg.attachment_name.clone(),
                                duration_ms: msg.duration_ms,
                                thumb_url: msg.thumb_url.clone(),
                                ttl_ms,
                                ..Default::default()
                            }),
                        ));
                    } else {
                        let res =
                            forward_text_sticker_or_link_single(session, &tid, kind, msg, ttl_ms)
                                .await;
                        out.push((tid, res));
                    }
                }
                Ok::<_, anyhow::Error>(out)
            }
        };

        results.extend(mforward_batch(false, direct_targets).await?);
        results.extend(mforward_batch(true, group_targets).await?);
        return Ok(results);
    }

    // 2. Media types (FILE=1, PHOTO=2, VOICE=3, GIF=4, VIDEO=5): dispatch via `/api/{message,group}/forward`.
    if build_native_forward_msg_type_and_info(msg).is_some() {
        for (tid, kind, ttl_ms) in targets {
            let res = forward_message_native_with_ttl(session, tid, *kind, msg, *ttl_ms).await;
            results.push((tid.clone(), res));
        }
        return Ok(results);
    }

    anyhow::bail!("Tin nhắn không hỗ trợ chuyển tiếp trực tiếp qua máy chủ")
}

/// Send a typing indicator to a conversation (`POST /api/message/typing` or `/api/group/typing`).
pub async fn send_typing(
    session: &Session,
    thread_id: &str,
    kind: ThreadKind,
) -> Result<()> {
    if !session.is_authenticated() || kind == ThreadKind::Cloud {
        return Ok(());
    }
    let clean_tid = thread_id.trim();
    if clean_tid.is_empty() || clean_tid == session.profile.send2me_id {
        return Ok(());
    }
    let (url, body) = if kind == ThreadKind::Group {
        (
            format!(
                "{}/api/group/typing?{}",
                session.domains.group.trim_end_matches('/'),
                session.common_params()
            ),
            obj(&[
                ("grid", json!(clean_group_id(clean_tid))),
                ("imei", json!(session.imei)),
            ]),
        )
    } else {
        (
            format!(
                "{}/api/message/typing?{}",
                resolve_chat_host(session),
                session.common_params()
            ),
            obj(&[
                ("toid", json!(clean_tid)),
                ("destType", json!(3)),
                ("imei", json!(session.imei)),
            ]),
        )
    };
    let params = session.encoded_params(&body)?;
    let _ = session.post_form(&url, format!("params={params}")).await?;
    Ok(())
}

pub(crate) fn detect_image_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    // PNG
    if bytes.len() >= 24 && &bytes[0..8] == b"\x89PNG\r\n\x1a\n" {
        let w = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
        let h = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // GIF
    if bytes.len() >= 10 && (&bytes[0..6] == b"GIF87a" || &bytes[0..6] == b"GIF89a") {
        let w = u16::from_le_bytes([bytes[6], bytes[7]]) as u32;
        let h = u16::from_le_bytes([bytes[8], bytes[9]]) as u32;
        if w > 0 && h > 0 {
            return Some((w, h));
        }
    }
    // WebP (RIFF....WEBP with VP8 / VP8L / VP8X chunks)
    if bytes.len() >= 30 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        match &bytes[12..16] {
            b"VP8X" => {
                let w = 1
                    + (bytes[24] as u32
                        | ((bytes[25] as u32) << 8)
                        | ((bytes[26] as u32) << 16));
                let h = 1
                    + (bytes[27] as u32
                        | ((bytes[28] as u32) << 8)
                        | ((bytes[29] as u32) << 16));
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
    // JPEG: scan past arbitrarily large EXIF/ICC/XMP APP segments until SOF0..SOF15
    if bytes.len() >= 4 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
        let mut i = 2usize;
        while i < bytes.len() {
            if bytes[i] != 0xFF {
                i += 1;
                continue;
            }
            // Skip 0xFF fill bytes before marker code.
            while i < bytes.len() && bytes[i] == 0xFF {
                i += 1;
            }
            if i >= bytes.len() {
                break;
            }
            let marker = bytes[i];
            i += 1;
            // Standalone markers without length payload: stuffed 0x00, TEM (0x01), RST0..7, SOI.
            if marker == 0x00 || marker == 0x01 || (0xD0..=0xD8).contains(&marker) {
                continue;
            }
            // EOI (0xD9) or SOS (0xDA): stop scanning frame headers.
            if marker == 0xD9 || marker == 0xDA {
                break;
            }
            if i + 2 > bytes.len() {
                break;
            }
            let seg_len = u16::from_be_bytes([bytes[i], bytes[i + 1]]) as usize;
            if seg_len < 2 {
                break;
            }
            // SOF0..SOF15 excluding DHT (0xC4), JPG (0xC8), DAC (0xCC).
            let is_sof = matches!(
                marker,
                0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF
            );
            if is_sof {
                if i + 7 <= bytes.len() {
                    let h = u16::from_be_bytes([bytes[i + 3], bytes[i + 4]]) as u32;
                    let w = u16::from_be_bytes([bytes[i + 5], bytes[i + 6]]) as u32;
                    if w > 0 && h > 0 {
                        return Some((w, h));
                    }
                }
                break;
            }
            match i.checked_add(seg_len) {
                Some(next) if next <= bytes.len() => i = next,
                _ => break,
            }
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
        assert!(validate_attachment_size(MAX_ATTACHMENT_BYTES + 1).is_ok());
        assert!(validate_attachment_size(10 * 1024 * 1024 * 1024).is_ok());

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

        let gif_resp = json!({
            "error_code": 0,
            "data": {
                "id": 23342,
                "cateId": 100,
                "type": 7,
                "stickerUrl": "https://stk.zdn.vn/thumb/23342.png",
                "stickerGifUrl": "https://stk.zdn.vn/23342.gif"
            }
        });
        let gif_item = parse_sticker_detail_item(&gif_resp, 23342, "Củ hành").expect("gif item");
        assert_eq!(gif_item.sticker_sprite_url, "https://stk.zdn.vn/23342.gif");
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
    fn sticker_suggest_timeouts_and_retry_policies_handle_relay_and_errors() {
        let (d_pri, d_leg, d_det, d_conc) = sticker_suggest_timeouts(false);
        let (r_pri, r_leg, r_det, r_conc) = sticker_suggest_timeouts(true);
        assert!(r_pri > d_pri && d_pri >= Duration::from_secs(7));
        assert!(r_leg > d_leg && d_leg >= Duration::from_secs(5));
        assert!(r_det > d_det && d_det >= Duration::from_secs(4));
        assert!(r_conc <= d_conc && r_conc >= 2);

        let eof_err = anyhow::anyhow!("connection reset by peer");
        assert!(should_retry_transient_suggest_error(&eof_err));
        assert!(!should_try_legacy_after_primary_failure(&eof_err));

        let timeout_err: anyhow::Error = SessionError::Network("timeout: deadline elapsed".into()).into();
        assert!(!should_retry_transient_suggest_error(&timeout_err));
        assert!(!should_try_legacy_after_primary_failure(&timeout_err));

        let policy_err = anyhow::anyhow!("SOCKS5 connection not allowed by ruleset (0x02)");
        assert!(!should_retry_transient_suggest_error(&policy_err));

        let expired_err: anyhow::Error = SessionError::Expired { code: 600 }.into();
        assert!(!should_retry_transient_suggest_error(&expired_err));
        assert!(!should_try_legacy_after_primary_failure(&expired_err));

        let http404: anyhow::Error = SessionError::Http {
            status: 404,
            body: "not found".into(),
        }
        .into();
        assert!(should_try_legacy_after_primary_failure(&http404));

        let http503: anyhow::Error = SessionError::Http {
            status: 503,
            body: "busy".into(),
        }
        .into();
        assert!(!should_try_legacy_after_primary_failure(&http503));

        let leak_err = anyhow::anyhow!(
            "error sending request for url (https://tt-sticker-wpa.chat.zalo.me/api/message/sticker/suggest/stickers?zpw_ver=697&params=SECRET_BASE64): timeout"
        );
        let sanitized = sanitize_suggest_error_for_log(&leak_err);
        assert!(!sanitized.contains("SECRET_BASE64"));
        assert!(sanitized.contains("?[redacted]"));
        assert!(sanitized.contains("timeout"));
    }

    #[test]
    fn sticker_suggest_hosts_promotes_healthy_host_and_dedups() {
        let mut sess = Session::new().unwrap();
        sess.domains.sticker = "https://tt-sticker-wpa.chat.zalo.me".into();
        sess.domains.service_map_candidates.insert(
            "sticker".into(),
            vec![
                "https://tt-sticker-wpa.chat.zalo.me".into(),
                "https://sticker-wpa.chat.zalo.me".into(),
            ],
        );
        record_healthy_sticker_host("https://sticker-wpa.chat.zalo.me");
        let hosts = sticker_suggest_hosts(&sess);
        assert_eq!(hosts.len(), 2);
        assert_eq!(hosts[0], "https://sticker-wpa.chat.zalo.me");
        assert_eq!(hosts[1], "https://tt-sticker-wpa.chat.zalo.me");
        // Restore default host order so other tests see canonical primary first.
        record_healthy_sticker_host("https://tt-sticker-wpa.chat.zalo.me");
    }

    #[test]
    fn canonical_emotion_bucket_and_mem_detail_cache_work() {
        assert_eq!(canonical_emotion_bucket("  Cảm   Ơn  "), Some("thanks"));
        assert_eq!(canonical_emotion_bucket("okie"), Some("ok"));
        assert_eq!(canonical_emotion_bucket("감사합니다"), Some("thanks"));
        assert_eq!(canonical_emotion_bucket("ㅋㅋㅋ"), Some("haha"));
        assert_eq!(canonical_emotion_bucket("báo cáo tuần này"), None);
        assert_eq!(normalize_sticker_suggest_key("  Ngủ   Ngon "), "ngủ ngon");
        assert_eq!(fold_vietnamese_for_search("Đẹp   quá"), "dep qua");

        let sample = StickerItem {
            id: 987_654_321,
            cate_id: 4201,
            sticker_type: 7,
            url: "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=987654321&size=130".into(),
            category: "Gợi ý".into(),
            sticker_sprite_url: "https://stk.zdn.vn/sprite_987654321.png".into(),
            total_frames: 6,
            duration: 180,
            ..Default::default()
        };
        seed_sticker_detail_mem_cache(std::slice::from_ref(&sample));
        let hit = cached_sticker_detail(987_654_321).expect("cached sticker detail");
        assert_eq!(hit.cate_id, 4201);
        assert_eq!(hit.total_frames, 6);
        assert_eq!(hit.sticker_sprite_url, sample.sticker_sprite_url);
    }

    #[test]
    fn sticker_keywords_parser_and_sentence_extractor_match_zalo_pc() {
        let payload = json!({
            "error_code": 0,
            "data": {
                "keywords": ["chúc ngủ ngon", "đi nhậu", "Cảm Ơn", "cảm ơn"],
                "word_search": {
                    "trà sữa": 1,
                    "tăng ca": 1
                }
            }
        });
        let parsed = parse_sticker_suggest_keywords(&payload);
        assert!(parsed.contains(&"chúc ngủ ngon".to_string()));
        assert!(parsed.contains(&"đi nhậu".to_string()));
        assert!(parsed.contains(&"cảm ơn".to_string()));
        assert!(parsed.contains(&"trà sữa".to_string()));
        assert!(parsed.contains(&"tăng ca".to_string()));

        let dict: std::collections::HashSet<String> = parsed.into_iter().collect();
        // Trailing sentence match with Vietnamese particles
        assert_eq!(
            extract_matched_suggest_keyword("ok anh nhé cảm ơn nhiều ạ", Some(&dict)).as_deref(),
            Some("cảm ơn")
        );
        // Multi-word dictionary phrase beats shorter word
        assert_eq!(
            extract_matched_suggest_keyword("tối nay chúc ngủ ngon", Some(&dict)).as_deref(),
            Some("chúc ngủ ngon")
        );
        // Custom dictionary word
        assert_eq!(
            extract_matched_suggest_keyword("chiều nay uống trà sữa nha", Some(&dict)).as_deref(),
            Some("trà sữa")
        );
        // Built-in Korean trigger without dictionary
        assert_eq!(
            extract_matched_suggest_keyword("오늘 정말 감사합니다!", None).as_deref(),
            Some("감사합니다")
        );
        // Ordinary business text returns None
        assert_eq!(
            extract_matched_suggest_keyword("gửi anh file báo cáo quý 3", Some(&dict)),
            None
        );

        // searchData wrapper from /api/message/sticker/search (11747)
        let search_resp = json!({
            "error_code": 0,
            "data": {
                "searchData": [
                    { "sticker_id": 50001, "cate_id": 990 },
                    { "sticker_id": 50002, "cate_id": 991 }
                ]
            }
        });
        let items = parse_sticker_response_items(&search_resp, "Tìm kiếm");
        assert_eq!(items.len(), 2);
        assert_eq!(items[0].id, 50001);
        assert_eq!(items[1].cate_id, 991);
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
            ..Default::default()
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
            assert_eq!(inner["rMsg"][0]["gMsgID"], json!("7970889894523"));
            assert_eq!(inner["rMsg"][0]["cMsgID"], json!(1_782_286_269_667_i64));
            assert!(inner["rMsg"][0]["gMsgID"].is_string());
            assert!(inner["rMsg"][0]["cMsgID"].is_i64());
            assert_eq!(inner["rMsg"][0]["msgType"], 1);
            assert_eq!(body["react_list"][0]["clientId"], 1_782_286_300_000_u64);
        }

        // 2. Group endpoint strips `group_`/`g` prefix, includes `grid` + `imei`, maps photo MSG_PHOTO=2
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
        assert_eq!(inner["rMsg"][0]["msgType"], 2);
        assert_eq!(inner["rMsg"][0]["gMsgID"], json!("7970889894523"));
        assert!(inner["rMsg"][0]["gMsgID"].is_string());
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

        // 6. Reaction wire MSG_* enum mapping (Zalo PC 26.11.12 internal MSG_* constants)
        assert_eq!(reaction_wire_msg_type("chat.text"), 1);
        assert_eq!(reaction_wire_msg_type("chat.photo"), 2);
        assert_eq!(reaction_wire_msg_type("chat.voice"), 3);
        assert_eq!(reaction_wire_msg_type("chat.sticker"), 4);
        assert_eq!(reaction_wire_msg_type("chat.doodle"), 5);
        assert_eq!(reaction_wire_msg_type("chat.card"), 6);
        assert_eq!(reaction_wire_msg_type("chat.link"), 6);
        assert_eq!(reaction_wire_msg_type("chat.gif"), 7);
        assert_eq!(reaction_wire_msg_type("chat.location.new"), 17);
        assert_eq!(reaction_wire_msg_type("chat.video"), 18);
        assert_eq!(reaction_wire_msg_type("chat.file"), 19);
        assert_eq!(reaction_wire_msg_type("chat.ecard"), 25);
        assert_eq!(reaction_wire_msg_type("chat.poll"), 26);
        assert_eq!(reaction_client_msg_type("chat.photo"), 2);
        assert_eq!(reaction_client_msg_type("chat.file"), 19);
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
            "chat.doodle",
            "2",
            "3",
            "5",
            "7",
            "11",
            "18",
            "19",
            "31",
            "32",
            "37",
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
            "4",
            "13",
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

        // Permanent HTTP 4xx and permanent Zalo business protocol errors stop immediately.
        for status in [400, 403, 404, 413, 415, 422] {
            assert!(
                is_non_retryable_attachment_error(&anyhow::Error::new(SessionError::Http {
                    status,
                    body: "client error".into(),
                })),
                "expected HTTP {status} to be non-retryable"
            );
        }
        assert!(is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 206,
                message: "User blocked or not friend".into(),
            }
        )));
        assert!(is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 170,
                message: "No permission".into(),
            }
        )));

        // Transient upload/protocol/network failures must be retried automatically.
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 112,
                message: "Lỗi không xác định".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 272,
                message: "Server busy".into(),
            }
        )));
        assert!(is_transient_upload_chunk_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 112,
                message: "Lỗi không xác định".into(),
            }
        )));
        assert!(is_transient_upload_chunk_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 272,
                message: "Server busy".into(),
            }
        )));
        assert!(!is_transient_upload_chunk_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 206,
                message: "User blocked or not friend".into(),
            }
        )));
        assert!(!is_transient_upload_chunk_error(&anyhow::Error::new(
            SessionError::Expired { code: -102 }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: -1,
                message: "Temporary server busy".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: -1,
                message: "Invalid JSON: EOF".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Protocol {
                code: 429,
                message: "Rate limit".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Http {
                status: 502,
                body: "Bad Gateway".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Http {
                status: 429,
                body: "Too Many Requests".into(),
            }
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            SessionError::Network("unexpected eof".into())
        )));
        assert!(!is_non_retryable_attachment_error(&anyhow::Error::new(
            DuplicateNeedsNewClientId {
                client_id: 12345,
                is_photo: true,
            }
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
            "imei-dm-file-1",
        );
        assert_eq!(direct["fileId"], "312285930828");
        assert_eq!(direct["checksum"], "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(direct["checksumSha"], "");
        assert_eq!(direct["extension"], "ppt");
        assert_eq!(direct["totalSize"], 5_982_426);
        assert_eq!(direct["fileName"], "BaoCao_Q4.ppt");
        assert_eq!(direct["clientId"], 1_796_033_635_873_u64);
        assert_eq!(direct["fType"], 1);
        assert_eq!(direct["fileCount"], 0);
        assert_eq!(direct["fdata"], "{}");
        assert_eq!(direct["toid"], "842918273645");
        assert_eq!(direct["imei"], "imei-dm-file-1");
        assert_eq!(direct["fileUrl"], "https://f64-zpg-r.zdn.vn/abc/BaoCao_Q4.ppt");
        assert_eq!(direct["zsource"], -1);
        assert_eq!(direct["ttl"], 0);
        assert!(direct.get("grid").is_none());
        assert!(direct.get("fileSize").is_none());
        assert!(direct.get("extention").is_none());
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
            "imei-group-unused",
        );
        assert_eq!(group["grid"], "918273645546");
        assert!(group.get("toid").is_none());
        assert!(group.get("imei").is_none());
        assert!(group.get("visibility").is_none());
        assert!(group.get("extention").is_none());
        assert_eq!(group["extension"], "pptx");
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
            ..ShareFileLimits::default()
        };

        assert!(validate_attachment_size_with_limits(0, &limits).is_err());
        assert!(validate_attachment_size_with_limits(500 * 1024 * 1024, &limits).is_ok());
        assert!(validate_attachment_size_with_limits(1024 * 1024 * 1024, &limits).is_ok());
        // No artificial client-side upper cap: multi-GB attachments are allowed locally.
        assert!(validate_attachment_size_with_limits(1024 * 1024 * 1024 + 1, &limits).is_ok());
        assert!(validate_attachment_size_with_limits(10 * 1024 * 1024 * 1024, &limits).is_ok());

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

        // Dynamic file_done timeout: (20 + total_size_mb / 25).clamp(20, 600)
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
            Duration::from_secs(220)
        );
        assert_eq!(
            compute_async_file_done_timeout(20_000 * 1024 * 1024),
            Duration::from_secs(600)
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
            None,
            "fid-cancel-test-only",
            Duration::from_secs(10),
            None,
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

    #[tokio::test]
    async fn async_photo_and_voice_done_registries_resolve_both_orders_cancel_and_timeout() {
        // 1. AsyncPhotoDoneRegistry: wait-before-notify fan-out + isolated cancel
        let mut reg = AsyncPhotoDoneRegistry::default();
        let (tok_a, rx_a) = reg.take_or_register("pid-wait-first").unwrap_err();
        let (tok_b, rx_b) = reg.take_or_register("pid-wait-first").unwrap_err();
        let (tok_c, _rx_c) = reg.take_or_register("pid-wait-first").unwrap_err();
        reg.cancel("pid-wait-first", tok_c);
        assert_ne!(tok_a, tok_b);
        reg.notify(PhotoUploadDoneEvent {
            photo_id: "pid-wait-first".into(),
            thumb_url: "https://b-f1.zdn.vn/thumb.jpg".into(),
            org_url: "https://b-f1.zdn.vn/org.jpg".into(),
            hd_url: "https://b-f1.zdn.vn/hd.jpg".into(),
            thumb_size: 12_345,
            file_size: 456_789,
            hd_size: 456_789,
        });
        let got_a = rx_a.await.unwrap();
        let got_b = rx_b.await.unwrap();
        assert_eq!(got_a.org_url, "https://b-f1.zdn.vn/org.jpg");
        assert_eq!(got_b.thumb_url, "https://b-f1.zdn.vn/thumb.jpg");
        assert_eq!(got_a.hd_size, 456_789);
        assert!(reg.pending.is_empty());

        // 2. Notify-before-wait race + URL fallback normalization when only hd_url is populated
        reg.notify(PhotoUploadDoneEvent {
            photo_id: "pid-notify-first".into(),
            thumb_url: String::new(),
            org_url: String::new(),
            hd_url: "https://b-f1.zdn.vn/only-hd.jpg".into(),
            thumb_size: 0,
            file_size: 200_000,
            hd_size: 200_000,
        });
        let immediate = reg.take_or_register("pid-notify-first").unwrap();
        assert_eq!(immediate.org_url, "https://b-f1.zdn.vn/only-hd.jpg");
        assert_eq!(immediate.thumb_url, "https://b-f1.zdn.vn/only-hd.jpg");
        assert_eq!(immediate.hd_url, "https://b-f1.zdn.vn/only-hd.jpg");

        // 3. Invalid "-1" / "0" photoIds or empty URLs are ignored
        reg.notify(PhotoUploadDoneEvent {
            photo_id: "-1".into(),
            thumb_url: "https://b-f1.zdn.vn/x.jpg".into(),
            org_url: "https://b-f1.zdn.vn/x.jpg".into(),
            hd_url: "https://b-f1.zdn.vn/x.jpg".into(),
            thumb_size: 0,
            file_size: 0,
            hd_size: 0,
        });
        assert!(reg.recent.is_empty());

        // 4. Global notify_async_photo_done + wait_for_async_photo_done (both hit and timeout cleanup)
        notify_async_photo_done(PhotoUploadDoneEvent {
            photo_id: "pid-global-hit".into(),
            thumb_url: "https://b-f1.zdn.vn/t.jpg".into(),
            org_url: "https://b-f1.zdn.vn/o.jpg".into(),
            hd_url: "https://b-f1.zdn.vn/h.jpg".into(),
            thumb_size: 1000,
            file_size: 90_000,
            hd_size: 95_000,
        });
        let resolved = wait_for_async_photo_done("pid-global-hit", Duration::from_millis(50))
            .await
            .unwrap();
        assert_eq!(resolved.org_url, "https://b-f1.zdn.vn/o.jpg");

        let timeout_err =
            wait_for_async_photo_done("pid-timeout-test-only", Duration::from_millis(25))
                .await
                .unwrap_err();
        assert!(timeout_err.to_string().contains("photo_success"));
        assert!(
            !async_photo_done_registry()
                .lock()
                .unwrap()
                .pending
                .contains_key("pid-timeout-test-only")
        );

        // 5. AsyncVoiceDoneRegistry: wait-before-notify, notify-before-wait, invalid IDs ignored
        let mut vreg = AsyncVoiceDoneRegistry::default();
        let (vtok, vrx) = vreg.take_or_register("vid-1").unwrap_err();
        assert!(vtok > 0);
        vreg.notify(VoiceUploadDoneEvent {
            file_id: "vid-1".into(),
            amr_url: "https://f64.zdn.vn/v1.amr".into(),
            aac_url: "https://f64.zdn.vn/v1.aac".into(),
        });
        let vgot = vrx.await.unwrap();
        assert_eq!(vgot.aac_url, "https://f64.zdn.vn/v1.aac");
        notify_async_voice_done(VoiceUploadDoneEvent {
            file_id: "vid-global".into(),
            amr_url: String::new(),
            aac_url: "https://f64.zdn.vn/v2.aac".into(),
        });
        let vglobal = async_voice_done_registry()
            .lock()
            .unwrap()
            .take_or_register("vid-global")
            .unwrap();
        assert_eq!(vglobal.aac_url, "https://f64.zdn.vn/v2.aac");
    }

    #[test]
    fn build_photo_original_send_payload_matches_zalo_pc_26_11_12_dm_and_group() {
        let dm_ctx = UploadTarget {
            file_host: "https://tt-files-wpa.chat.zalo.me",
            target: "842918273645",
            target_type: 2,
            is_group: false,
            client_id: 1_796_033_635_873,
            file_name: "sunset.jpg",
            mime: "image/jpeg",
            total_size: 420_000,
            caption: "Hoàng hôn",
        };
        let dm_urls = PhotoUploadDoneEvent {
            photo_id: "987654321".into(),
            thumb_url: "https://b-f1.zdn.vn/t/sunset.jpg".into(),
            org_url: "https://b-f1.zdn.vn/o/sunset.jpg".into(),
            hd_url: "https://b-f1.zdn.vn/h/sunset.jpg".into(),
            thumb_size: 18_500,
            file_size: 410_000,
            hd_size: 415_000,
        };
        let dm = build_photo_original_send_payload(
            &dm_ctx,
            json!(987_654_321_u64),
            &dm_urls,
            1920,
            1080,
            "imei-photo-dm",
            None,
        );
        assert_eq!(dm["photoId"], json!(987_654_321_u64));
        assert!(dm["photoId"].is_u64());
        assert_eq!(dm["clientId"], 1_796_033_635_873_u64);
        assert_eq!(dm["desc"], "Hoàng hôn");
        assert_eq!(dm["width"], 1920);
        assert_eq!(dm["height"], 1080);
        assert_eq!(dm["toid"], "842918273645");
        assert_eq!(dm["rawUrl"], "https://b-f1.zdn.vn/o/sunset.jpg");
        assert_eq!(dm["normalUrl"], "https://b-f1.zdn.vn/o/sunset.jpg");
        assert_eq!(dm["thumbUrl"], "https://b-f1.zdn.vn/t/sunset.jpg");
        assert_eq!(dm["hdUrl"], "https://b-f1.zdn.vn/h/sunset.jpg");
        assert_eq!(dm["fileSize"], 410_000);
        assert_eq!(dm["hdSize"], 415_000);
        assert_eq!(dm["thumbSize"], 18_500);
        assert_eq!(dm["language"], "vi");
        assert_eq!(dm["zsource"], -1);
        assert_eq!(dm["imei"], "imei-photo-dm");
        assert_eq!(dm["ttl"], 0);
        assert!(dm.get("oriUrl").is_none());
        assert!(dm.get("grid").is_none());
        assert!(dm.get("visibility").is_none());
        assert!(dm.get("jcp").is_none());
        assert!(dm.get("isHD").is_none());
        assert!(dm.get("hd").is_none());
        assert!(dm.get("isOriginal").is_none());

        let group_ctx = UploadTarget {
            file_host: "https://tt-files-wpa.chat.zalo.me",
            target: "7560225984834507848",
            target_type: 11,
            is_group: true,
            client_id: 1_796_033_635_999,
            file_name: "team.png",
            mime: "image/png",
            total_size: 850_000,
            caption: "",
        };
        let group_urls = PhotoUploadDoneEvent {
            photo_id: "112233445566".into(),
            thumb_url: "https://b-f1.zdn.vn/t/team.png".into(),
            org_url: "https://b-f1.zdn.vn/o/team.png".into(),
            hd_url: "https://b-f1.zdn.vn/h/team.png".into(),
            thumb_size: 0,
            file_size: 0,
            hd_size: 0,
        };
        let group = build_photo_original_send_payload(
            &group_ctx,
            json!("112233445566"),
            &group_urls,
            1280,
            720,
            "imei-photo-grp",
            None,
        );
        assert_eq!(group["photoId"], json!("112233445566"));
        assert!(group["photoId"].is_string());
        assert_eq!(group["grid"], "7560225984834507848");
        assert_eq!(group["oriUrl"], "https://b-f1.zdn.vn/o/team.png");
        assert_eq!(group["rawUrl"], "https://b-f1.zdn.vn/o/team.png");
        assert_eq!(group["thumbUrl"], "https://b-f1.zdn.vn/t/team.png");
        assert_eq!(group["hdUrl"], "https://b-f1.zdn.vn/h/team.png");
        assert_eq!(group["fileSize"], 850_000);
        assert_eq!(group["hdSize"], 850_000);
        assert!(group.get("thumbSize").is_none());
        assert_eq!(group["language"], "vi");
        assert_eq!(group["zsource"], -1);
        assert_eq!(group["imei"], "imei-photo-grp");
        assert_eq!(group["ttl"], 0);
        assert!(group.get("normalUrl").is_none());
        assert!(group.get("toid").is_none());
        assert!(group.get("visibility").is_none());
        assert!(group.get("jcp").is_none());
        assert!(group.get("isHD").is_none());
        assert!(group.get("hd").is_none());
        assert!(group.get("isOriginal").is_none());
    }

    #[test]
    fn upload_chunk_params_duplicate_and_photo_candidate_hosts_match_zalo_pc() {
        let ctx = UploadTarget {
            file_host: "https://tt-files-wpa.chat.zalo.me",
            target: "842918273645",
            target_type: 2,
            is_group: false,
            client_id: 1_796_033_700_001,
            file_name: "pic.jpg",
            mime: "image/jpeg",
            total_size: 512_000,
            caption: "",
        };
        let chunk_params = build_upload_chunk_params(&ctx, "imei-up-1", 2, 1);
        assert_eq!(chunk_params["totalChunk"], 2);
        assert_eq!(chunk_params["fileName"], "pic.jpg");
        assert_eq!(chunk_params["clientId"], 1_796_033_700_001_u64);
        assert_eq!(chunk_params["totalSize"], 512_000);
        assert_eq!(chunk_params["imei"], "imei-up-1");
        assert_eq!(chunk_params["chunkId"], 1);
        assert_eq!(chunk_params["toid"], "842918273645");
        assert!(chunk_params.get("isE2EE").is_none());
        assert!(chunk_params.get("jxl").is_none());

        // error_code == 0 and error_code == 1 (DUPLICATE) are both accepted by check_upload_error_code.
        assert_eq!(check_upload_error_code(&json!({ "error_code": 0 })).unwrap(), 0);
        assert_eq!(check_upload_error_code(&json!({ "error_code": 1 })).unwrap(), 1);
        assert!(check_upload_error_code(&json!({ "error_code": 114, "error_message": "bad" })).is_err());

        // finished / isFinish gating
        assert!(!is_upload_chunk_finished(&json!({ "photoId": 999, "finished": 0 }), true));
        assert!(is_upload_chunk_finished(&json!({ "photoId": 999, "finished": 1 }), true));
        assert!(is_upload_chunk_finished(&json!({ "photoId": "999", "isFinish": true }), true));
        assert!(!is_upload_chunk_finished(&json!({ "fileId": "555", "finished": 0 }), false));
        assert!(is_upload_chunk_finished(&json!({ "fileId": "555", "finished": 1 }), false));

        // Duplicate / resendChunk inline URL extraction
        let dup_photo = json!({
            "error_code": 1,
            "data": {
                "photoId": 777888,
                "normalUrl": "https://b-f1.zdn.vn/dup/norm.jpg",
                "thumbUrl": "https://b-f1.zdn.vn/dup/thumb.jpg",
                "hdUrl": "https://b-f1.zdn.vn/dup/hd.jpg"
            }
        });
        let extracted = extract_photo_done_from_upload_response(Some("777888"), &dup_photo).unwrap();
        assert_eq!(extracted.org_url, "https://b-f1.zdn.vn/dup/norm.jpg");
        assert_eq!(extracted.thumb_url, "https://b-f1.zdn.vn/dup/thumb.jpg");
        assert_eq!(extracted.hd_url, "https://b-f1.zdn.vn/dup/hd.jpg");
        assert!(extract_photo_done_from_upload_response(Some("999999"), &dup_photo).is_none());

        let dup_file = json!({
            "error_code": 1,
            "data": { "fileId": "444555", "url": "https://f64.zdn.vn/doc.pdf" }
        });
        assert_eq!(
            extract_file_url_from_upload_response(Some("444555"), &dup_file).as_deref(),
            Some("https://f64.zdn.vn/doc.pdf")
        );

        // photo_candidate_hosts honors enable_new_endpoint_upload_photo + up_file domain
        let mut session = Session::new().unwrap();
        session.domains.apply_service_map(&json!({
            "up_file": ["https://f64-up.chat.zalo.me"],
            "file": ["https://tt-files-wpa.chat.zalo.me"]
        }));
        session.sharefile_limits.enable_new_endpoint_upload_photo = false;
        let (legacy_hosts, use_new_off) = photo_candidate_hosts(&session);
        assert!(!use_new_off);
        assert_eq!(legacy_hosts[0], "https://tt-files-wpa.chat.zalo.me");

        session.sharefile_limits.enable_new_endpoint_upload_photo = true;
        let (new_hosts, use_new_on) = photo_candidate_hosts(&session);
        assert!(use_new_on);
        assert_eq!(new_hosts[0], "https://f64-up.chat.zalo.me");

        // Strict decryption rejects undeciphered AES ciphertext when outer error_code == 0,
        // and decrypts valid AES ciphertext cleanly.
        session.set_zpw_enk("0123456789abcdef0123456789abcdef");
        let wrong_key_cipher =
            crate::crypto::encode_aes(b"fedcba9876543210", r#"{"error_code":0,"data":{}}"#)
                .unwrap();
        let bad_cipher = json!({ "error_code": 0, "data": wrong_key_cipher });
        assert!(decrypt_response_strict(&session, bad_cipher).is_err());
        let good_cipher = crate::crypto::encode_aes(
            session.session_key_bytes(),
            r#"{"error_code":1,"data":{"photoId":123}}"#,
        )
        .unwrap();
        let dec_good =
            decrypt_response_strict(&session, json!({ "error_code": 0, "data": good_cipher }))
                .unwrap();
        assert_eq!(dec_good["error_code"], 1);
        assert_eq!(dec_good["data"]["photoId"], 123);
        let plain_ok = json!({ "error_code": 0, "data": { "photoId": 123 } });
        assert!(decrypt_response_strict(&session, plain_ok).is_ok());

        // AttachmentSendOptions defaults client_id to None
        assert_eq!(AttachmentSendOptions::default().client_id, None);
    }

    #[test]
    fn quote_payload_maps_cli_msg_type_and_attaches_qmsg_attach() {
        assert_eq!(quote_cli_msg_type("chat.text"), 1);
        assert_eq!(quote_cli_msg_type("chat.voice"), 31);
        assert_eq!(quote_cli_msg_type("chat.photo"), 32);
        assert_eq!(quote_cli_msg_type("chat.sticker"), 36);
        assert_eq!(quote_cli_msg_type("chat.doodle"), 37);
        assert_eq!(quote_cli_msg_type("chat.card"), 38);
        assert_eq!(quote_cli_msg_type("chat.link"), 40);
        assert_eq!(quote_cli_msg_type("chat.location.new"), 43);
        assert_eq!(quote_cli_msg_type("chat.video"), 44);
        assert_eq!(quote_cli_msg_type("chat.file"), 46);
        assert_eq!(quote_cli_msg_type("chat.gif"), 49);

        let base_msg = MessageDto {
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
            ..Default::default()
        };

        // Text quote: qmsgType == 1, no qmsgAttach
        let (ep_text, body_text) = build_quote_request_body(
            "111222",
            "imei-q",
            "999888777",
            ThreadKind::Direct,
            "Trả lời",
            &base_msg,
            None,
            None,
            None,
            1_796_033_800_001,
        );
        assert_eq!(ep_text, "/api/message/quote");
        assert_eq!(body_text["qmsgType"], 1);
        assert!(body_text.get("qmsgAttach").is_none());

        // Photo quote without explicit attach: qmsgType == 32, auto-generated valid JSON qmsgAttach
        let mut photo_msg = base_msg.clone();
        photo_msg.msg_type = "chat.photo".into();
        photo_msg.text = "[Hình ảnh]".into();
        photo_msg.attachment_url = Some("https://b-f1.zdn.vn/p/1.jpg".into());
        photo_msg.attachment_name = Some("1.jpg".into());
        let (ep_photo, body_photo) = build_quote_request_body(
            "111222",
            "imei-q",
            "group_7560225984834507848",
            ThreadKind::Group,
            "Ảnh đẹp quá",
            &photo_msg,
            None,
            None,
            None,
            1_796_033_800_002,
        );
        assert_eq!(ep_photo, "/api/group/quote");
        assert_eq!(body_photo["qmsgType"], 32);
        let attach_val: Value =
            serde_json::from_str(body_photo["qmsgAttach"].as_str().unwrap()).unwrap();
        assert_eq!(attach_val["href"], "https://b-f1.zdn.vn/p/1.jpg");
        assert_eq!(attach_val["thumb"], "https://b-f1.zdn.vn/p/1.jpg");
        assert_eq!(attach_val["title"], "1.jpg");

        // File quote with explicit quoted_msg_type & quoted_attach_json
        let custom_attach = r#"{"href":"https://f64.zdn.vn/spec.pdf","title":"spec.pdf"}"#;
        let (_, body_file) = build_quote_request_body(
            "111222",
            "imei-q",
            "999888777",
            ThreadKind::Direct,
            "Đã xem tệp",
            &base_msg,
            None,
            Some("chat.file"),
            Some(custom_attach),
            1_796_033_800_003,
        );
        assert_eq!(body_file["qmsgType"], 46);
        assert_eq!(body_file["qmsgAttach"], custom_attach);

        // Non-text quote without URL/name falls back to "{}"
        let mut voice_msg = base_msg;
        voice_msg.msg_type = "chat.voice".into();
        let (_, body_voice) = build_quote_request_body(
            "111222",
            "imei-q",
            "999888777",
            ThreadKind::Direct,
            "Nghe rồi",
            &voice_msg,
            None,
            None,
            None,
            1_796_033_800_004,
        );
        assert_eq!(body_voice["qmsgType"], 31);
        assert_eq!(body_voice["qmsgAttach"], "{}");
    }

    #[test]
    fn delete_message_payload_matches_zalo_pc_26_11_12_for_dm_and_group() {
        // 1. DM outgoing delete for me only
        let (ep_dm_out, body_dm_out) = build_delete_message_payload(
            "100001",
            "imei-del-1",
            "200002",
            ThreadKind::Direct,
            "7970889894523",
            Some("1782286269667"),
            "100001",
            true,
            1_796_033_900_001,
        )
        .unwrap();
        assert_eq!(ep_dm_out, "/api/message/delete");
        assert_eq!(body_dm_out["toid"], "200002");
        assert_eq!(body_dm_out["cliMsgId"], 1_796_033_900_001_u64);
        assert_eq!(body_dm_out["onlyMe"], 1);
        assert_eq!(body_dm_out["imei"], "imei-del-1");
        assert_eq!(body_dm_out["msgs"][0]["cliMsgId"], "1782286269667");
        assert_eq!(body_dm_out["msgs"][0]["globalMsgId"], "7970889894523");
        assert_eq!(body_dm_out["msgs"][0]["ownerId"], "100001");
        assert_eq!(body_dm_out["msgs"][0]["destId"], "200002");

        // 2. DM incoming message: destId resolves to my_uid (matching Zalo PC syncDeleteMessage)
        let (_, body_dm_in) = build_delete_message_payload(
            "100001",
            "imei-del-1",
            "200002",
            ThreadKind::Direct,
            "7970889894524",
            Some("1782286269668"),
            "200002",
            false,
            1_796_033_900_002,
        )
        .unwrap();
        assert_eq!(body_dm_in["onlyMe"], 0);
        assert_eq!(body_dm_in["msgs"][0]["ownerId"], "200002");
        assert_eq!(body_dm_in["msgs"][0]["destId"], "100001");

        // 3. Group delete: /api/group/deletemsg, stripped grid, no toid/imei
        let (ep_grp, body_grp) = build_delete_message_payload(
            "100001",
            "imei-del-1",
            "group_7560225984834507848",
            ThreadKind::Group,
            "7970889894525",
            Some("1782286269669"),
            "0",
            false,
            1_796_033_900_003,
        )
        .unwrap();
        assert_eq!(ep_grp, "/api/group/deletemsg");
        assert_eq!(body_grp["grid"], "7560225984834507848");
        assert_eq!(body_grp["onlyMe"], 0);
        assert!(body_grp.get("toid").is_none());
        assert!(body_grp.get("imei").is_none());
        assert_eq!(body_grp["msgs"][0]["ownerId"], "100001");
        assert_eq!(body_grp["msgs"][0]["destId"], "7560225984834507848");

        // 4. Rejects local unsynced IDs
        assert!(build_delete_message_payload(
            "100001",
            "imei-del-1",
            "200002",
            ThreadKind::Direct,
            "local-12345",
            None,
            "100001",
            true,
            1_796_033_900_004,
        )
        .is_err());
    }

    #[test]
    fn native_gif_payload_group_mention_language_and_chat_host_fallback() {
        let (ep_dm, dm_gif) = build_native_gif_payload(
            "200002",
            ThreadKind::Direct,
            "https://media.tenor.com/cat/dance.gif",
            "https://media.tenor.com/cat/tiny.gif",
            480,
            270,
            "haha",
            1_796_033_950_001,
        );
        assert_eq!(ep_dm, "/api/message/gif");
        assert_eq!(dm_gif["toid"], "200002");
        assert_eq!(dm_gif["href"], "https://media.tenor.com/cat/dance.gif");
        assert_eq!(dm_gif["thumb"], "https://media.tenor.com/cat/tiny.gif");
        assert_eq!(dm_gif["width"], 480);
        assert_eq!(dm_gif["height"], 270);
        assert_eq!(dm_gif["msg"], "haha");
        assert_eq!(dm_gif["type"], 0);
        assert_eq!(dm_gif["clientId"], "1796033950001");
        assert_eq!(dm_gif["ttl"], 0);
        assert!(dm_gif.get("grid").is_none());
        assert!(dm_gif.get("visibility").is_none());

        let (ep_grp, grp_gif) = build_native_gif_payload(
            "group_7560225984834507848",
            ThreadKind::Group,
            "https://media.tenor.com/cat/dance.gif",
            "",
            0,
            0,
            "",
            1_796_033_950_002,
        );
        assert_eq!(ep_grp, "/api/group/gif");
        assert_eq!(grp_gif["grid"], "7560225984834507848");
        assert_eq!(grp_gif["visibility"], 0);
        assert_eq!(grp_gif["thumb"], "https://media.tenor.com/cat/dance.gif");
        assert_eq!(grp_gif["width"], 320);
        assert_eq!(grp_gif["height"], 240);
        assert!(grp_gif.get("toid").is_none());

        // Group mention payload includes language="vi"
        let mention_body = build_group_mention_body(
            "7560225984834507848",
            "@All xem nhé",
            "[{\"pos\":0,\"len\":4,\"uid\":\"-1\",\"type\":1}]",
            1_796_033_950_003,
            "imei-m",
        );
        assert_eq!(mention_body["language"], "vi");
        assert_eq!(mention_body["grid"], "7560225984834507848");

        // Fallback chat host points to tt-chat3-wpa.chat.zalo.me
        let mut session = Session::new().unwrap();
        session.domains.chat = String::new();
        assert_eq!(resolve_chat_host(&session), "https://tt-chat3-wpa.chat.zalo.me");
        session.domains.chat = "https://tt-chat2-wpa.chat.zalo.me".into();
        assert_eq!(resolve_chat_host(&session), "https://tt-chat3-wpa.chat.zalo.me");
    }

    #[test]
    fn detect_image_dimensions_scans_jpeg_past_large_exif_and_handles_png_gif() {
        // Build a synthetic JPEG with >70 KiB of APP1 EXIF + APP2 ICC + 0xFF fill bytes + RST0
        // before SOF2 (0xC2) carrying 3840 x 2160.
        let mut jpeg = Vec::with_capacity(80_000);
        jpeg.extend_from_slice(&[0xFF, 0xD8]); // SOI
        // APP1 EXIF segment: 65,000 bytes payload (seg_len = 65,002)
        jpeg.extend_from_slice(&[0xFF, 0xE1]);
        jpeg.extend_from_slice(&65_002u16.to_be_bytes());
        jpeg.resize(jpeg.len() + 65_000, 0xAB);
        // APP2 ICC profile segment: 10,000 bytes payload (total offset > 75 KiB > old 64 KiB cap!)
        jpeg.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xE2]); // Extra 0xFF fill bytes before APP2
        jpeg.extend_from_slice(&10_002u16.to_be_bytes());
        jpeg.resize(jpeg.len() + 10_000, 0xCD);
        // Standalone RST0 marker (no length field)
        jpeg.extend_from_slice(&[0xFF, 0xD0]);
        // SOF2 progressive frame: precision=8, height=2160, width=3840
        jpeg.extend_from_slice(&[0xFF, 0xC2]);
        jpeg.extend_from_slice(&17u16.to_be_bytes());
        jpeg.push(8);
        jpeg.extend_from_slice(&2160u16.to_be_bytes());
        jpeg.extend_from_slice(&3840u16.to_be_bytes());
        jpeg.resize(jpeg.len() + 10, 0);
        assert!(jpeg.len() > 75_000);
        assert_eq!(detect_image_dimensions(&jpeg), Some((3840, 2160)));

        // PNG 1024 x 768
        let mut png = vec![0u8; 24];
        png[0..8].copy_from_slice(b"\x89PNG\r\n\x1a\n");
        png[16..20].copy_from_slice(&1024u32.to_be_bytes());
        png[20..24].copy_from_slice(&768u32.to_be_bytes());
        assert_eq!(detect_image_dimensions(&png), Some((1024, 768)));

        // GIF89a 400 x 300
        let mut gif = vec![0u8; 10];
        gif[0..6].copy_from_slice(b"GIF89a");
        gif[6..8].copy_from_slice(&400u16.to_le_bytes());
        gif[8..10].copy_from_slice(&300u16.to_le_bytes());
        assert_eq!(detect_image_dimensions(&gif), Some((400, 300)));
    }

    #[test]
    fn phase_b_video_payload_native_forward_and_sticker_type_parsing() {
        // Video extension detector
        assert!(is_video_extension("demo.MP4"));
        assert!(is_video_extension("clip.mov"));
        assert!(is_video_extension("rec.webm"));
        assert!(!is_video_extension("photo.jpg"));
        assert!(!is_video_extension("voice.m4a"));

        // Native video forward payload for direct & group threads
        let (ep_dm, body_dm) = build_video_forward_payload(
            "10001",
            ThreadKind::Direct,
            "https://v.zdn.vn/clip.mp4",
            "https://t.zdn.vn/thumb.jpg",
            15_000,
            1920,
            1080,
            4_200_000,
            "Demo video",
            1770000111222,
            "imei-test",
        );
        assert_eq!(ep_dm, "/api/message/forward");
        assert_eq!(body_dm["msgType"], 5);
        assert_eq!(body_dm["toId"], "10001");
        let msg_info_dm: Value =
            serde_json::from_str(body_dm["msgInfo"].as_str().unwrap()).unwrap();
        assert_eq!(msg_info_dm["videoUrl"], "https://v.zdn.vn/clip.mp4");
        assert_eq!(msg_info_dm["thumbUrl"], "https://t.zdn.vn/thumb.jpg");
        assert_eq!(msg_info_dm["duration"], 15_000);
        assert_eq!(msg_info_dm["width"], 1920);
        assert_eq!(msg_info_dm["height"], 1080);

        let (ep_grp, body_grp) = build_video_forward_payload(
            "g90001",
            ThreadKind::Group,
            "https://v.zdn.vn/clip.mp4",
            "https://t.zdn.vn/thumb.jpg",
            8_000,
            0,
            0,
            1_000_000,
            "",
            1770000111223,
            "imei-test",
        );
        assert_eq!(ep_grp, "/api/group/forward");
        assert_eq!(body_grp["grid"], "90001");

        // Sticker cate/id/type parsing preserves animated type `_t7`
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker_1002_2005_t7.png"), None),
            Some((1002, 2005, 7))
        );
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker_1002_2005.png"), None),
            Some((1002, 2005, 1))
        );

        // Native server-side single `/forward` mapping across media msg types (P1-1)
        let video_msg = MessageDto {
            msg_type: "chat.video".into(),
            attachment_url: Some("https://v.zdn.vn/a.mp4".into()),
            thumb_url: Some("https://t.zdn.vn/a.jpg".into()),
            duration_ms: Some(9_500),
            ..Default::default()
        };
        let (v_type, v_info) = build_native_forward_msg_type_and_info(&video_msg).unwrap();
        assert_eq!(v_type, 5);
        assert_eq!(v_info["videoUrl"], "https://v.zdn.vn/a.mp4");
        assert_eq!(v_info["duration"], 9_500);
        assert_eq!(v_info["videoRotation"], 0);
        assert!(v_info.get("width").is_some());
        assert!(v_info.get("height").is_some());
        assert!(v_info.get("fileSize").is_some());
        assert!(v_info["properties"].is_string());

        // Zero-duration video clamps to >= 1 matching Zalo PC `duration || 1`
        let zero_vid = MessageDto {
            msg_type: "chat.video".into(),
            attachment_url: Some("https://v.zdn.vn/z.mp4".into()),
            duration_ms: Some(0),
            ..Default::default()
        };
        let (_, z_info) = build_native_forward_msg_type_and_info(&zero_vid).unwrap();
        assert_eq!(z_info["duration"], 1);
        let (_, z_fwd) = build_video_forward_payload(
            "1001",
            ThreadKind::Direct,
            "https://v.zdn.vn/z.mp4",
            "",
            0,
            0,
            0,
            512,
            "",
            1234,
            "imei",
        );
        let z_fwd_info: Value = serde_json::from_str(z_fwd["msgInfo"].as_str().unwrap()).unwrap();
        assert_eq!(z_fwd_info["duration"], 1);

        let voice_msg = MessageDto {
            msg_type: "chat.voice".into(),
            attachment_url: Some("https://v.zdn.vn/a.m4a".into()),
            duration_ms: Some(4_200),
            ..Default::default()
        };
        let (vo_type, vo_info) = build_native_forward_msg_type_and_info(&voice_msg).unwrap();
        assert_eq!(vo_type, 3);
        assert_eq!(vo_info["voiceUrl"], "https://v.zdn.vn/a.m4a");

        // FILE (1), PHOTO (2), GIF (4) schemas aligned with Zalo PC 26.11.12
        let file_msg = MessageDto {
            msg_type: "chat.file".into(),
            attachment_url: Some("https://f.zdn.vn/report.pdf".into()),
            attachment_name: Some("report.pdf".into()),
            ..Default::default()
        };
        let (f_type, f_info) = build_native_forward_msg_type_and_info(&file_msg).unwrap();
        assert_eq!(f_type, 1);
        assert_eq!(f_info["url"], "https://f.zdn.vn/report.pdf");
        assert_eq!(f_info["fileName"], "report.pdf");
        assert_eq!(f_info["extension"], "pdf");
        assert!(f_info.get("checksum").is_some());
        assert!(f_info.get("size").is_some());

        let photo_msg = MessageDto {
            msg_id: "99887766".into(),
            msg_type: "chat.photo".into(),
            attachment_url: Some("https://p.zdn.vn/pic.jpg".into()),
            thumb_url: Some("https://p.zdn.vn/pic_t.jpg".into()),
            ..Default::default()
        };
        let (p_type, p_info) = build_native_forward_msg_type_and_info(&photo_msg).unwrap();
        assert_eq!(p_type, 2);
        assert_eq!(p_info["photoId"], "99887766");
        assert!(p_info.get("width").is_some());
        assert!(p_info.get("height").is_some());
        assert!(p_info["properties"].is_string());

        let gif_msg = MessageDto {
            msg_type: "chat.gif".into(),
            attachment_url: Some("https://g.zdn.vn/fun.gif".into()),
            thumb_url: Some("https://g.zdn.vn/fun_t.jpg".into()),
            text: "haha".into(),
            ..Default::default()
        };
        let (g_type, g_info) = build_native_forward_msg_type_and_info(&gif_msg).unwrap();
        assert_eq!(g_type, 4);
        assert_eq!(g_info["href"], "https://g.zdn.vn/fun.gif");
        assert_eq!(g_info["thumbUrl"], "https://g.zdn.vn/fun_t.jpg");
        assert_eq!(g_info["hdUrl"], "https://g.zdn.vn/fun.gif");
        assert_eq!(g_info["msg"], "haha");

        // P0-3: TEXT, STICKER, LINK are NOT sent to single `/forward` (returns None),
        // and instead use string codes "1", "2", "3" on `/mforward`.
        let text_msg = MessageDto {
            msg_type: "chat.text".into(),
            text: "Xin chao".into(),
            ..Default::default()
        };
        assert!(build_native_forward_msg_type_and_info(&text_msg).is_none());
        let (t_code, t_info) = build_multi_forward_msg_type_and_info(&text_msg).unwrap();
        assert_eq!(t_code, "1");
        assert_eq!(t_info["message"], "Xin chao");

        let sticker_msg = MessageDto {
            msg_type: "chat.sticker".into(),
            attachment_name: Some("sticker_1002_2005_t7.png".into()),
            ..Default::default()
        };
        assert!(build_native_forward_msg_type_and_info(&sticker_msg).is_none());
        let (s_code, s_info) = build_multi_forward_msg_type_and_info(&sticker_msg).unwrap();
        assert_eq!(s_code, "2");
        assert_eq!(s_info["catId"], 1002);
        assert_eq!(s_info["emoId"], 2005);
        assert_eq!(s_info["type"], 7);

        let link_msg = MessageDto {
            msg_type: "chat.link".into(),
            text: "https://example.com/news".into(),
            attachment_url: Some("https://example.com/news".into()),
            attachment_name: Some("Headline".into()),
            ..Default::default()
        };
        assert!(build_native_forward_msg_type_and_info(&link_msg).is_none());
        let (l_type, l_info) = build_multi_forward_msg_type_and_info(&link_msg).unwrap();
        assert_eq!(l_type, "3");
        assert_eq!(l_info["link"], "https://example.com/news");
        assert_eq!(l_info["linkTitle"], "Headline");
        assert!(l_info.get("linkType").is_some());
        assert!(l_info.get("extData").is_some());

        // P0-3: `parse_mforward_success_ids` extracts real server msgId from `data.success[]`
        let mf_resp = json!({
            "error_code": 0,
            "data": {
                "success": [
                    { "clientId": "1770001", "toUid": "u1", "msgId": "88001122" },
                    { "clientId": "1770002", "grid": "g900", "msgId": 88001123 }
                ],
                "failed": [
                    { "clientId": "1770003", "toUid": "u3", "errorCode": 500 }
                ]
            }
        });
        let (by_cid, by_tid) = parse_mforward_success_ids(&mf_resp);
        assert_eq!(by_cid.get("1770001").map(String::as_str), Some("88001122"));
        assert_eq!(by_cid.get("1770002").map(String::as_str), Some("88001123"));
        assert_eq!(by_tid.get("900").map(String::as_str), Some("88001123"));
        assert!(!by_cid.contains_key("1770003"));

        // P1-2: voice upload chunk params include `fileType: "aac"` / `"amr"`
        let aac_ctx = UploadTarget::new_with_host_and_client_id(
            "https://files-wpa.chat.zalo.me",
            "1001",
            false,
            "voice.m4a",
            "audio/mp4",
            1024,
            "",
            177000001,
        );
        let aac_params = build_upload_chunk_params_for_endpoint(
            &aac_ctx,
            "imei-v",
            1,
            1,
            "/api/message/voice/upload",
        );
        assert_eq!(aac_params["fileType"], "aac");

        let amr_ctx = UploadTarget::new_with_host_and_client_id(
            "https://files-wpa.chat.zalo.me",
            "9001",
            true,
            "memo.amr",
            "audio/amr",
            1024,
            "",
            177000002,
        );
        let amr_params = build_upload_chunk_params_for_endpoint(
            &amr_ctx,
            "imei-v",
            1,
            1,
            "/api/group/voice/upload",
        );
        assert_eq!(amr_params["fileType"], "amr");
        let regular_params = build_upload_chunk_params_for_endpoint(
            &aac_ctx,
            "imei-v",
            1,
            1,
            "/api/message/asyncfile/upload",
        );
        assert!(regular_params.get("fileType").is_none());

        // P1-6: `encode_link_uri` percent-encodes non-ASCII & spaces without double-encoding `%XX`
        assert_eq!(
            encode_link_uri("https://vi.wikipedia.org/wiki/Hà Nội?q=café 100%25"),
            "https://vi.wikipedia.org/wiki/H%C3%A0%20N%E1%BB%99i?q=caf%C3%A9%20100%25"
        );
        assert_eq!(
            encode_link_uri("https://example.com/path?a=1&b=2#top"),
            "https://example.com/path?a=1&b=2#top"
        );
    }

    #[test]
    fn serialize_text_properties_and_builders_include_wire_json_string() {
        let text = "Hello World";
        let styles = vec![
            TextStyleSpanDto {
                start: 0,
                len: 5,
                st: "b,i,c_DB342E,bad_token".into(),
            },
            TextStyleSpanDto {
                start: 6,
                len: 99, // clamped to 5
                st: "u,f_18".into(),
            },
        ];

        let serialized = serialize_text_properties(&styles, text).expect("non-empty textProperties");
        assert_eq!(
            serialized,
            r#"{"styles":[{"start":0,"len":5,"st":"b,i,c_db342e"},{"start":6,"len":5,"st":"u,f_18"}],"ver":0}"#
        );

        // Empty or invalid-only styles produce None and omit `textProperties` from payloads
        assert!(serialize_text_properties(&[], text).is_none());
        assert!(serialize_text_properties(
            &[TextStyleSpanDto {
                start: 0,
                len: 5,
                st: "<script>".into(),
            }],
            text
        )
        .is_none());

        // 1. DM text (`/api/message/sms`)
        let dm_body = build_dm_text_body(
            "u-200",
            text,
            None,
            1_796_000_000_001,
            "imei-1",
            1,
            Some(&serialized),
        );
        assert_eq!(dm_body["toid"], "u-200");
        assert_eq!(dm_body["textProperties"].as_str(), Some(serialized.as_str()));
        assert_eq!(dm_body["metaData"]["urgency"], 1);

        let dm_plain = build_dm_text_body("u-200", text, None, 1_796_000_000_002, "imei-1", 0, None);
        assert!(dm_plain.get("textProperties").is_none());

        // 2. Group text (`/api/group/sendmsg`)
        let grp_body = build_group_sendmsg_body(
            "9001",
            text,
            None,
            1_796_000_000_003,
            "imei-1",
            0,
            Some(&serialized),
        );
        assert_eq!(grp_body["grid"], "9001");
        assert_eq!(grp_body["textProperties"].as_str(), Some(serialized.as_str()));

        // 3. Group mention (`/api/group/mention`)
        let mention_json = r#"[{"pos":0,"len":5,"uid":"u-200","type":0}]"#;
        let mention_body = build_group_mention_body_with_options(
            "9001",
            text,
            mention_json,
            1_796_000_000_004,
            "imei-1",
            2,
            Some(&serialized),
        );
        assert_eq!(mention_body["grid"], "9001");
        assert_eq!(mention_body["mentionInfo"], mention_json);
        assert_eq!(
            mention_body["textProperties"].as_str(),
            Some(serialized.as_str())
        );
        assert_eq!(mention_body["metaData"]["urgency"], 2);

        // 4. DM quote (`/api/message/quote`) & Group quote (`/api/group/quote`)
        let quoted = MessageDto {
            msg_id: "555001".into(),
            cli_msg_id: Some("1795999999000".into()),
            thread_id: "u-200".into(),
            sender_id: "u-200".into(),
            sender_name: "An".into(),
            text: "Gốc".into(),
            msg_type: "chat.text".into(),
            ts: 1_795_999_999_000,
            ..Default::default()
        };
        let (dm_q_ep, dm_q_body) = build_quote_request_body_with_options(
            "u-100",
            "imei-1",
            "u-200",
            ThreadKind::Direct,
            text,
            &quoted,
            None,
            None,
            None,
            1_796_000_000_005,
            0,
            Some(&serialized),
        );
        assert_eq!(dm_q_ep, "/api/message/quote");
        assert_eq!(
            dm_q_body["textProperties"].as_str(),
            Some(serialized.as_str())
        );

        let (grp_q_ep, grp_q_body) = build_quote_request_body_with_options(
            "u-100",
            "imei-1",
            "g9001",
            ThreadKind::Group,
            text,
            &quoted,
            Some(mention_json),
            None,
            None,
            1_796_000_000_006,
            1,
            Some(&serialized),
        );
        assert_eq!(grp_q_ep, "/api/group/quote");
        assert_eq!(
            grp_q_body["textProperties"].as_str(),
            Some(serialized.as_str())
        );
        assert_eq!(grp_q_body["mentionInfo"], mention_json);
        assert_eq!(grp_q_body["metaData"]["urgency"], 1);

        // 5. DM link (`/api/message/link`) & Group link (`/api/group/sendlink`)
        let link_preview = LinkPreviewDto {
            href: "https://example.com".into(),
            src: "example.com".into(),
            title: "Example".into(),
            desc: "Desc".into(),
            thumb: "https://example.com/thumb.jpg".into(),
            link_type: 0,
            media_json: "{}".into(),
        };
        let dm_link_body = build_link_message_body(
            "u-200",
            false,
            text,
            "Example",
            &link_preview,
            1_796_000_000_007,
            "",
            "imei-1",
            1,
            Some(&serialized),
        );
        assert_eq!(dm_link_body["toId"], "u-200");
        assert_eq!(
            dm_link_body["textProperties"].as_str(),
            Some(serialized.as_str())
        );
        assert_eq!(dm_link_body["metaData"]["urgency"], 1);

        let grp_link_body = build_link_message_body(
            "g9001",
            true,
            text,
            "Example",
            &link_preview,
            1_796_000_000_008,
            mention_json,
            "imei-1",
            0,
            Some(&serialized),
        );
        assert_eq!(grp_link_body["grid"], "9001");
        assert_eq!(
            grp_link_body["textProperties"].as_str(),
            Some(serialized.as_str())
        );
        let grp_link_plain = build_link_message_body(
            "g9001",
            true,
            text,
            "Example",
            &link_preview,
            1_796_000_000_009,
            "",
            "imei-1",
            0,
            None,
        );
        assert!(grp_link_plain.get("textProperties").is_none());
    }

    #[test]
    fn outgoing_ttl_and_quote_qmsg_ttl_injection() {
        let mut dm_body = json!({ "message": "hi", "toId": "u-1" });
        attach_ttl(&mut dm_body, 86_400_000);
        assert_eq!(dm_body["ttl"], 86_400_000);

        let mut zero_body = json!({ "message": "hi" });
        attach_ttl(&mut zero_body, -50);
        assert_eq!(zero_body["ttl"], 0);

        let quoted_with_ttl = MessageDto {
            msg_id: "900111".into(),
            cli_msg_id: Some("1765000001000".into()),
            thread_id: "u-200".into(),
            sender_id: "u-200".into(),
            sender_name: "An".into(),
            text: "Tin tự xóa".into(),
            msg_type: "chat.text".into(),
            ts: 1_765_000_001_000,
            ttl_ms: 86_400_000,
            ..Default::default()
        };
        let (dm_ep, mut dm_q) = build_quote_request_body_with_options(
            "u-100",
            "imei-1",
            "u-200",
            ThreadKind::Direct,
            "Trả lời",
            &quoted_with_ttl,
            None,
            None,
            None,
            1_765_000_002_000,
            0,
            None,
        );
        attach_ttl(&mut dm_q, 604_800_000);
        assert_eq!(dm_ep, "/api/message/quote");
        assert_eq!(dm_q["qmsgTTL"], 86_400_000);
        assert_eq!(dm_q["ttl"], 604_800_000);

        let (grp_ep, mut grp_q) = build_quote_request_body_with_options(
            "u-100",
            "imei-1",
            "g9001",
            ThreadKind::Group,
            "Trả lời nhóm",
            &quoted_with_ttl,
            None,
            None,
            None,
            1_765_000_003_000,
            0,
            None,
        );
        attach_ttl(&mut grp_q, 3_600_000);
        assert_eq!(grp_ep, "/api/group/quote");
        assert_eq!(grp_q["qmsgTTL"], 86_400_000);
        assert_eq!(grp_q["ttl"], 3_600_000);

        // Contact card payload injects TTL for both DM and Group and clamps negative values to 0.
        let dm_card = build_contact_card_body(
            "u-200",
            ThreadKind::Direct,
            1_765_000_004_000,
            r#"{"contactUid":"u-300"}"#,
            "imei-1",
            86_400_000,
        );
        assert_eq!(dm_card["ttl"], 86_400_000);
        assert_eq!(dm_card["msgType"], 6);
        assert_eq!(dm_card["toId"], "u-200");

        let grp_card = build_contact_card_body(
            "g9001",
            ThreadKind::Group,
            1_765_000_005_000,
            r#"{"contactUid":"u-300"}"#,
            "imei-1",
            604_800_000,
        );
        assert_eq!(grp_card["ttl"], 604_800_000);
        assert_eq!(grp_card["grid"], "9001");
        assert_eq!(grp_card["visibility"], 0);

        let clamped_card = build_contact_card_body(
            "u-200",
            ThreadKind::Direct,
            1_765_000_006_000,
            r#"{"contactUid":"u-300"}"#,
            "imei-1",
            -100,
        );
        assert_eq!(clamped_card["ttl"], 0);
    }

    #[test]
    fn parse_link_preview_response_unwraps_nested_data_data_envelope() {
        let live_zalo_resp = json!({
            "error_code": 0,
            "error_message": "Successful.",
            "data": {
                "data": {
                    "desc": "Teza desktop client",
                    "href": "https://github.com/NguoiHaiPhong/Teza",
                    "media": { "count": 0, "type": 0 },
                    "src": "github.com",
                    "thumb": "https://photo-link-talk.zadn.vn/photolinkv2/720/sample.jpg",
                    "title": "GitHub - NguoiHaiPhong/Teza"
                },
                "error_maps": {}
            }
        });
        let preview = parse_link_preview_response(
            &live_zalo_resp,
            "https://github.com/NguoiHaiPhong/Teza",
        );
        assert_eq!(preview.title, "GitHub - NguoiHaiPhong/Teza");
        assert_eq!(preview.desc, "Teza desktop client");
        assert_eq!(preview.src, "github.com");
        assert_eq!(
            preview.thumb,
            "https://photo-link-talk.zadn.vn/photolinkv2/720/sample.jpg"
        );
    }

    #[test]
    fn teza_client_id_watermark_aligns_monotonically_and_honors_opt_out() {
        let base = 1_796_870_000_000_u64;
        // Backward alignment guarantees tagged <= base (never in the future) for every residue
        for offset in 0..TEZA_CLIENT_ID_MOD {
            let sample = base + offset;
            let tagged = apply_teza_client_id_watermark(sample, true);
            assert!(
                tagged <= sample && sample - tagged < TEZA_CLIENT_ID_MOD,
                "watermark must align backward within 1 modulus window: sample={sample}, tagged={tagged}"
            );
            assert_eq!(tagged % TEZA_CLIENT_ID_MOD, TEZA_CLIENT_ID_TAG);
            assert!(has_teza_client_id_watermark(tagged));
        }

        // Opt-out nudges away from the residue
        let tagged = apply_teza_client_id_watermark(base, true);
        let untagged = apply_teza_client_id_watermark(tagged, false);
        assert_eq!(untagged, tagged + 1);
        assert!(!has_teza_client_id_watermark(untagged));

        // Consecutive next_client_id() calls stay strictly monotonic without leaping +997ms ahead
        set_teza_client_id_watermark_enabled(true);
        let a = next_client_id();
        let b = next_client_id();
        assert!(b > a);
    }

    #[test]
    fn session_error_classification_allows_transient_host_rotation_and_finalize_retries() {
        let expired: anyhow::Error = SessionError::Expired { code: 600 }.into();
        let network: anyhow::Error = SessionError::Network("connection reset".into()).into();
        let http_503: anyhow::Error = SessionError::Http {
            status: 503,
            body: "Service Unavailable".into(),
        }
        .into();
        let http_403: anyhow::Error = SessionError::Http {
            status: 403,
            body: "Forbidden".into(),
        }
        .into();
        let proto_112: anyhow::Error = SessionError::Protocol {
            code: 112,
            message: "Unknown exception".into(),
        }
        .into();
        let dup_err: anyhow::Error = DuplicateNeedsNewClientId {
            client_id: 1_765_000_000_000,
            is_photo: false,
        }
        .into();
        let decrypt_err: anyhow::Error = anyhow::anyhow!("Không thể giải mã phản hồi AES từ Zalo");

        // Only SessionError::Expired is fatal for contact-card/mget-qr host fallback
        assert!(is_expired_err(&expired));
        assert!(!is_expired_err(&network));
        assert!(!is_expired_err(&http_503));
        assert!(!is_expired_err(&http_403));
        assert!(!is_expired_err(&proto_112));

        // Finalize retry loops & video duplicate rotation retry transient errors but abort on Expired/403
        assert!(is_non_retryable_attachment_error(&expired));
        assert!(is_non_retryable_attachment_error(&http_403));
        assert!(!is_non_retryable_attachment_error(&network));
        assert!(!is_non_retryable_attachment_error(&http_503));
        assert!(!is_non_retryable_attachment_error(&proto_112));
        assert!(!is_non_retryable_attachment_error(&decrypt_err));
        assert!(!is_non_retryable_attachment_error(&dup_err));
    }

    #[test]
    fn parse_sticker_ids_supports_sync2_colon_format_and_legacy_underscore_format() {
        // Sync V2 `sticker:{sid}:{cid}` format returns `(cate_id, sticker_id, sticker_type)`
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker:12345:67"), None),
            Some((67, 12345, 1))
        );
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker:98765:0"), None),
            Some((0, 98765, 1))
        );
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker:98765:42:7"), None),
            Some((42, 98765, 7))
        );
        // Invalid sid <= 0 falls back to URL if available, else None
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker:0:42"), None),
            None
        );
        assert_eq!(
            parse_sticker_ids_and_type_from_message(
                Some("sticker:0:42"),
                Some("https://zalo-api.zadn.vn/api/emoticon/sticker/webpc?eid=5555&size=130"),
            ),
            Some((0, 5555, 1))
        );
        // Legacy `sticker_{cid}_{sid}_t{stype}.webp` format stays intact
        assert_eq!(
            parse_sticker_ids_and_type_from_message(Some("sticker_67_12345_t3.webp"), None),
            Some((67, 12345, 3))
        );
        assert_eq!(
            parse_sticker_ids_from_message(Some("sticker:12345:67"), None),
            Some((67, 12345))
        );
    }

    #[test]
    fn compute_next_client_id_caps_burst_drift_and_stays_strictly_monotonic() {
        let now = 1_796_870_000_000_u64;
        let mut last = 0_u64;
        let mut ids = Vec::new();
        for _ in 0..30 {
            let next = compute_next_client_id(now, last, true);
            assert!(next > last, "burst clientId must remain strictly monotonic");
            last = next;
            ids.push(next);
        }
        // First ID carries the passive watermark AND is strictly <= now (never in the future)
        assert!(has_teza_client_id_watermark(ids[0]));
        assert!(ids[0] <= now);
        // 30-call burst within 1ms must NOT ratchet +997ms/+5000ms ahead of wall clock!
        let max_drift = ids.last().copied().unwrap_or(0).saturating_sub(now);
        assert!(
            max_drift <= 30,
            "expected minimal +1ms burst drift (<=30ms), got {max_drift}ms"
        );
        // Internal reaction/recall/delete/thumb client IDs advance strictly by +1ms
        let r1 = next_internal_client_id();
        let r2 = next_internal_client_id();
        assert!(r2 > r1);
        assert!(r2 - r1 < 100);
    }

    #[test]
    fn compute_next_client_id_backward_watermark_prevents_recall_112_and_recovers_after_1s() {
        let now = 1_796_870_000_000_u64;

        // (a) Single watermarked send always satisfies has_teza_client_id_watermark(cid) && cid <= now
        for offset in 0..TEZA_CLIENT_ID_MOD {
            let t = now + offset;
            let cid = compute_next_client_id(t, 0, true);
            assert!(has_teza_client_id_watermark(cid));
            assert!(
                cid <= t,
                "single send cliMsgId must never exceed server_now (t={t}, cid={cid})"
            );
        }

        // (b) 10 rapid burst sends at the same `now` stay <= now + 10 (never jump +997ms),
        //     and after a 1s gap the next send regains the watermark while staying <= now + 1000
        let mut last = 0_u64;
        for i in 0..10 {
            let cid = compute_next_client_id(now, last, true);
            assert!(cid > last, "burst item {i} must stay strictly monotonic");
            assert!(
                cid <= now + 10,
                "burst item {i} must not jump ahead of clock: cid={cid}, now={now}"
            );
            if i == 0 {
                assert!(has_teza_client_id_watermark(cid));
                assert!(cid <= now);
            }
            last = cid;
        }
        let after_1s = now + 1_000;
        let recovered = compute_next_client_id(after_1s, last, true);
        assert!(recovered > last);
        assert!(has_teza_client_id_watermark(recovered));
        assert!(
            recovered <= after_1s,
            "post-1s watermarked cliMsgId must stay <= after_1s: recovered={recovered}, after_1s={after_1s}"
        );
    }

    #[test]
    fn pending_voice_waiter_guard_cleans_up_registry_on_drop_unless_disarmed() {
        let fid = format!("voice_guard_test_{}", std::process::id());
        let (tok1, _rx1) = {
            let mut reg = async_voice_done_registry().lock().unwrap();
            reg.take_or_register(&fid).unwrap_err()
        };
        {
            let _guard = PendingVoiceWaiterGuard::new(fid.clone(), tok1);
            assert!(async_voice_done_registry().lock().unwrap().pending.contains_key(&fid));
        }
        // Dropping an armed guard removes the waiter from `pending`
        assert!(!async_voice_done_registry().lock().unwrap().pending.contains_key(&fid));

        // Disarming prevents Drop from touching the registry
        let (tok2, _rx2) = {
            let mut reg = async_voice_done_registry().lock().unwrap();
            reg.take_or_register(&fid).unwrap_err()
        };
        {
            let mut guard = PendingVoiceWaiterGuard::new(fid.clone(), tok2);
            guard.disarm();
        }
        assert!(async_voice_done_registry().lock().unwrap().pending.contains_key(&fid));
        async_voice_done_registry()
            .lock()
            .unwrap()
            .cancel_waiter(&fid, tok2);
    }

    #[test]
    fn upload_stage_error_preserves_session_error_chain_and_chunk_step_down() {
        assert_eq!(
            resolve_effective_upload_chunk_size(4 * 1024 * 1024, 0),
            3 * 1024 * 1024
        );
        assert_eq!(
            resolve_effective_upload_chunk_size(3 * 1024 * 1024, 1),
            512 * 1024
        );
        assert_eq!(
            resolve_effective_upload_chunk_size(3 * 1024 * 1024, 2),
            256_000
        );
        assert_eq!(resolve_effective_upload_chunk_size(128_000, 1), 128_000);

        let wrapped_112 = wrap_upload_stage_error(
            anyhow::Error::new(SessionError::Protocol {
                code: 112,
                message: "Lỗi không xác định".into(),
            }),
            "upload 1/2 · tt-files-wpa.zaloapp.com".into(),
        );
        assert_eq!(
            wrapped_112.to_string(),
            "Lỗi giao thức (112): Lỗi không xác định [upload 1/2 · tt-files-wpa.zaloapp.com]"
        );
        assert!(is_transient_upload_chunk_error(&wrapped_112));
        assert!(!is_non_retryable_attachment_error(&wrapped_112));
        assert!(is_upload_stage_retryable_protocol_error(&wrapped_112));
        assert!(!is_expired_err(&wrapped_112));

        let finalize_112 = wrap_upload_stage_error(
            anyhow::Error::new(SessionError::Protocol {
                code: 112,
                message: "Lỗi không xác định".into(),
            }),
            "finalize file · tt-files-wpa.zaloapp.com".into(),
        );
        assert!(!is_upload_stage_retryable_protocol_error(&finalize_112));
        assert!(!is_non_retryable_attachment_error(&finalize_112));

        // SessionError::Expired is never wrapped and remains detected via chain.
        let exp = wrap_upload_stage_error(
            anyhow::Error::new(SessionError::Expired { code: 600 }),
            "upload 1/1 · tt-files-wpa.zaloapp.com".into(),
        );
        assert!(is_expired_err(&exp));
        assert!(is_non_retryable_attachment_error(&exp));
        assert!(!exp.to_string().contains("[upload"));
    }
}
