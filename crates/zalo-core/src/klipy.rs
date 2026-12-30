use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{anyhow, bail, Result};
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::data_dir::write_private_atomic;
use crate::dpapi;

pub const KLIPY_API_BASE: &str = "https://api.klipy.com/api/v1";
const KLIPY_TIMEOUT: Duration = Duration::from_secs(12);
const DEFAULT_PER_PAGE: u32 = 24;
const MAX_PER_PAGE: u32 = 50;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum KlipyMediaKind {
    Gif,
    Meme,
    Sticker,
    Clip,
}

impl KlipyMediaKind {
    pub fn parse_str(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "meme" | "memes" | "static-memes" | "static_meme" => Self::Meme,
            "sticker" | "stickers" => Self::Sticker,
            "clip" | "clips" => Self::Clip,
            _ => Self::Gif,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Gif => "gif",
            Self::Meme => "meme",
            Self::Sticker => "sticker",
            Self::Clip => "clip",
        }
    }

    pub fn endpoint_segment(self) -> &'static str {
        match self {
            Self::Gif => "gifs",
            Self::Meme => "static-memes",
            Self::Sticker => "stickers",
            Self::Clip => "clips",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KlipyMediaItem {
    pub id: String,
    pub slug: String,
    pub title: String,
    pub kind: String,
    pub url: String,
    pub preview_url: String,
    #[serde(default)]
    pub video_url: String,
    pub width: u32,
    pub height: u32,
    pub byte_size: u64,
    #[serde(default)]
    pub tags: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct KlipyBrowsePage {
    pub items: Vec<KlipyMediaItem>,
    pub page: u32,
    pub per_page: u32,
    pub has_next: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KlipyStatusDto {
    pub configured: bool,
    pub has_custom_key: bool,
    pub source: String,
}

pub fn klipy_config_file(root: &Path) -> PathBuf {
    root.join("klipy_config.dpapi")
}

pub fn load_custom_klipy_key(root: &Path) -> Option<String> {
    let path = klipy_config_file(root);
    let raw = std::fs::read_to_string(&path).ok()?;
    let key = dpapi::unprotect_secret(raw.trim()).ok()?;
    let trimmed = key.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

pub fn save_custom_klipy_key(root: &Path, key: &str) -> Result<()> {
    let path = klipy_config_file(root);
    let trimmed = key.trim();
    if trimmed.is_empty() {
        if path.exists() {
            let _ = std::fs::remove_file(&path);
        }
        return Ok(());
    }
    if trimmed.len() > 256 || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        bail!("Khóa KLIPY API không hợp lệ");
    }
    let protected = dpapi::protect_secret(trimmed)?;
    write_private_atomic(&path, protected.as_bytes())?;
    Ok(())
}

/// Resolves the active KLIPY API key and reports its source without exposing the secret.
/// Precedence: custom DPAPI key > runtime env var > compile-time build secret.
pub fn resolve_klipy_key(root: &Path) -> (Option<String>, &'static str) {
    if let Some(custom) = load_custom_klipy_key(root) {
        return (Some(custom), "custom");
    }
    if let Ok(env_key) = std::env::var("TEZA_KLIPY_API_KEY") {
        let trimmed = env_key.trim();
        if !trimmed.is_empty() {
            return (Some(trimmed.to_string()), "env");
        }
    }
    if let Some(built_in) = option_env!("TEZA_KLIPY_API_KEY") {
        let trimmed = built_in.trim();
        if !trimmed.is_empty() {
            return (Some(trimmed.to_string()), "builtin");
        }
    }
    (None, "none")
}

pub fn klipy_status(root: &Path) -> KlipyStatusDto {
    let (key, source) = resolve_klipy_key(root);
    KlipyStatusDto {
        configured: key.is_some(),
        has_custom_key: source == "custom",
        source: source.to_string(),
    }
}

pub fn anonymize_klipy_customer_id(account_uid: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(b"teza-klipy:");
    hasher.update(account_uid.trim().as_bytes());
    let digest = hasher.finalize();
    let mut out = String::with_capacity(16);
    for byte in &digest[..8] {
        use std::fmt::Write;
        let _ = write!(&mut out, "{byte:02x}");
    }
    out
}

pub fn sanitize_klipy_error(raw: &str, api_key: &str) -> String {
    let key = api_key.trim();
    if key.is_empty() {
        return raw.to_string();
    }
    raw.replace(key, "<redacted>")
}

fn is_allowed_klipy_asset_url(raw: &str) -> bool {
    let Ok(parsed) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if parsed.scheme() != "https" {
        return false;
    }
    parsed
        .host_str()
        .is_some_and(crate::session::is_allowed_gif_host)
}

fn pick_variant_entry(file: &Value, tiers: &[&str], formats: &[&str]) -> Option<(String, u32, u32, u64)> {
    for tier in tiers {
        let Some(tier_obj) = file.get(*tier).and_then(Value::as_object) else {
            continue;
        };
        for fmt in formats {
            let Some(entry) = tier_obj.get(*fmt).and_then(Value::as_object) else {
                continue;
            };
            let url = entry
                .get("url")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if url.is_empty() || !is_allowed_klipy_asset_url(url) {
                continue;
            }
            let w = entry.get("width").and_then(Value::as_u64).unwrap_or(0) as u32;
            let h = entry.get("height").and_then(Value::as_u64).unwrap_or(0) as u32;
            let size = entry.get("size").and_then(Value::as_u64).unwrap_or(0);
            return Some((url.to_string(), w, h, size));
        }
    }
    None
}

fn parse_flat_clip_item(item: &Value) -> Option<KlipyMediaItem> {
    let file = item.get("file")?.as_object()?;
    let meta = item.get("file_meta").and_then(Value::as_object);
    let get_str = |k: &str| {
        file.get(k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|u| !u.is_empty() && is_allowed_klipy_asset_url(u))
            .map(str::to_string)
    };
    let gif_url = get_str("gif");
    let webp_url = get_str("webp");
    let mp4_url = get_str("mp4");
    let send_url = gif_url.clone().or_else(|| webp_url.clone()).or_else(|| mp4_url.clone())?;
    let preview_url = webp_url.clone().or_else(|| gif_url.clone()).unwrap_or_else(|| send_url.clone());
    let chosen_meta_key = if gif_url.is_some() {
        "gif"
    } else if webp_url.is_some() {
        "webp"
    } else {
        "mp4"
    };
    let m = meta.and_then(|mm| mm.get(chosen_meta_key)).and_then(Value::as_object);
    let width = m.and_then(|x| x.get("width")).and_then(Value::as_u64).unwrap_or(0) as u32;
    let height = m.and_then(|x| x.get("height")).and_then(Value::as_u64).unwrap_or(0) as u32;
    let byte_size = m.and_then(|x| x.get("size")).and_then(Value::as_u64).unwrap_or(0);
    let id = match item.get("id") {
        Some(Value::String(s)) => s.clone(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    };
    let slug = item.get("slug").and_then(Value::as_str).unwrap_or("").to_string();
    let title = item
        .get("title")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(&slug)
        .to_string();
    let tags = item
        .get("tags")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .take(8)
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();
    Some(KlipyMediaItem {
        id: if id.is_empty() { slug.clone() } else { id },
        slug,
        title,
        kind: KlipyMediaKind::Clip.as_str().to_string(),
        url: send_url,
        preview_url,
        video_url: mp4_url.unwrap_or_default(),
        width,
        height,
        byte_size,
        tags,
    })
}

pub fn parse_klipy_response(raw: &Value, kind: KlipyMediaKind) -> Vec<KlipyMediaItem> {
    let arr = raw
        .pointer("/data/data")
        .and_then(Value::as_array)
        .or_else(|| raw.get("data").and_then(Value::as_array));
    let Some(items) = arr else {
        return Vec::new();
    };
    let mut out = Vec::with_capacity(items.len());
    for item in items {
        if kind == KlipyMediaKind::Clip {
            if let Some(parsed) = parse_flat_clip_item(item) {
                out.push(parsed);
            }
            continue;
        }
        let Some(file) = item.get("file") else {
            continue;
        };
        let (send, preview) = match kind {
            KlipyMediaKind::Gif => {
                // Prefer compact md.gif when <= 3.5MB; otherwise prefer sm.gif so Zalo sends fast & storage stays lean.
                let md = pick_variant_entry(file, &["md"], &["gif"]);
                let sm = pick_variant_entry(file, &["sm"], &["gif"]);
                let chosen = match (&md, &sm) {
                    (Some((_, _, _, md_sz)), Some(_)) if *md_sz > 3_500_000 => sm.clone(),
                    (Some(_), _) => md,
                    (None, Some(_)) => sm,
                    (None, None) => pick_variant_entry(file, &["hd", "xs"], &["gif", "webp"]),
                };
                let prev = pick_variant_entry(file, &["sm", "xs"], &["webp", "gif", "jpg"])
                    .or_else(|| pick_variant_entry(file, &["md"], &["jpg", "webp", "gif"]))
                    .or_else(|| chosen.clone());
                (chosen, prev)
            }
            KlipyMediaKind::Meme => {
                let chosen = pick_variant_entry(file, &["md", "hd", "sm"], &["png", "jpg", "webp"]);
                let prev = pick_variant_entry(file, &["sm", "md", "xs"], &["webp", "png", "jpg"])
                    .or_else(|| chosen.clone());
                (chosen, prev)
            }
            KlipyMediaKind::Sticker => {
                let chosen = pick_variant_entry(file, &["md", "hd", "sm"], &["gif", "webp", "png"]);
                let prev = pick_variant_entry(file, &["sm", "md", "xs"], &["webp", "gif", "png"])
                    .or_else(|| chosen.clone());
                (chosen, prev)
            }
            KlipyMediaKind::Clip => unreachable!(),
        };
        let Some((url, width, height, byte_size)) = send else {
            continue;
        };
        let preview_url = preview.map(|(u, _, _, _)| u).unwrap_or_else(|| url.clone());
        let video_url = pick_variant_entry(file, &["md", "sm", "hd"], &["mp4"])
            .map(|(u, _, _, _)| u)
            .unwrap_or_default();
        let id = match item.get("id") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Number(n)) => n.to_string(),
            _ => String::new(),
        };
        let slug = item.get("slug").and_then(Value::as_str).unwrap_or("").to_string();
        let title = item
            .get("title")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&slug)
            .to_string();
        let tags = item
            .get("tags")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .take(8)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        out.push(KlipyMediaItem {
            id: if id.is_empty() { slug.clone() } else { id },
            slug,
            title,
            kind: kind.as_str().to_string(),
            url,
            preview_url,
            video_url,
            width,
            height,
            byte_size,
            tags,
        });
    }
    out
}

pub fn parse_klipy_page(
    raw: &Value,
    kind: KlipyMediaKind,
    page: u32,
    per_page: u32,
) -> KlipyBrowsePage {
    let items = parse_klipy_response(raw, kind);
    let explicit_has_next = raw
        .pointer("/data/has_next")
        .and_then(Value::as_bool)
        .or_else(|| raw.get("has_next").and_then(Value::as_bool));
    let has_next = match explicit_has_next {
        Some(flag) => flag && !items.is_empty(),
        None => items.len() >= per_page.max(1) as usize,
    };
    KlipyBrowsePage {
        items,
        page: page.max(1),
        per_page: per_page.clamp(1, MAX_PER_PAGE.max(DEFAULT_PER_PAGE)),
        has_next,
    }
}

#[allow(clippy::too_many_arguments)]
pub async fn klipy_browse_page(
    client: &Client,
    api_key: &str,
    kind: KlipyMediaKind,
    query: &str,
    customer_id: &str,
    locale: &str,
    page: u32,
    per_page: u32,
) -> Result<KlipyBrowsePage> {
    let key = api_key.trim();
    if key.is_empty() {
        bail!("Chưa cấu hình khóa KLIPY API");
    }
    let clean_query = query.trim();
    let safe_page = page.max(1);
    let safe_per_page = per_page.clamp(1, MAX_PER_PAGE.max(DEFAULT_PER_PAGE));
    let safe_locale = if locale.trim().is_empty() { "vn" } else { locale.trim() };
    let action = if clean_query.is_empty() { "trending" } else { "search" };
    let mut url = reqwest::Url::parse(&format!(
        "{KLIPY_API_BASE}/{key}/{}/{action}",
        kind.endpoint_segment()
    ))
    .map_err(|e| anyhow!("URL KLIPY không hợp lệ: {}", sanitize_klipy_error(&e.to_string(), key)))?;
    {
        let mut qp = url.query_pairs_mut();
        qp.append_pair("page", &safe_page.to_string());
        qp.append_pair("per_page", &safe_per_page.to_string());
        qp.append_pair("locale", safe_locale);
        qp.append_pair("content_filter", "medium");
        if !customer_id.trim().is_empty() {
            qp.append_pair("customer_id", customer_id.trim());
        }
        if !clean_query.is_empty() {
            qp.append_pair("q", clean_query);
        }
    }
    let resp = client
        .get(url)
        .timeout(KLIPY_TIMEOUT)
        .send()
        .await
        .map_err(|e| anyhow!("Không kết nối được KLIPY: {}", sanitize_klipy_error(&e.to_string(), key)))?;
    let status = resp.status();
    if !status.is_success() {
        let code = status.as_u16();
        let msg = if code == 401 || code == 403 {
            "Khóa KLIPY API không hợp lệ hoặc đã bị thu hồi".to_string()
        } else if code == 429 {
            "Đã vượt giới hạn lượt gọi KLIPY tạm thời".to_string()
        } else {
            format!("KLIPY trả về lỗi HTTP {code}")
        };
        bail!("{msg}");
    }
    let raw: Value = resp
        .json()
        .await
        .map_err(|e| anyhow!("Dữ liệu KLIPY không hợp lệ: {}", sanitize_klipy_error(&e.to_string(), key)))?;
    Ok(parse_klipy_page(&raw, kind, safe_page, safe_per_page))
}

#[allow(clippy::too_many_arguments)]
pub async fn klipy_browse(
    client: &Client,
    api_key: &str,
    kind: KlipyMediaKind,
    query: &str,
    customer_id: &str,
    locale: &str,
    page: u32,
    per_page: u32,
) -> Result<Vec<KlipyMediaItem>> {
    klipy_browse_page(client, api_key, kind, query, customer_id, locale, page, per_page)
        .await
        .map(|p| p.items)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_gif_prefers_sm_when_md_is_huge_and_redacts_key() {
        let raw = json!({
            "result": true,
            "data": {
                "data": [{
                    "id": 12345,
                    "slug": "cat-dance",
                    "title": "Cat Dance",
                    "tags": ["cat", "funny"],
                    "file": {
                        "md": {
                            "gif": { "url": "https://static.klipy.com/md.gif", "width": 640, "height": 480, "size": 5_000_000 },
                            "jpg": { "url": "https://static.klipy.com/md.jpg", "width": 640, "height": 480, "size": 30_000 }
                        },
                        "sm": {
                            "gif": { "url": "https://static.klipy.com/sm.gif", "width": 220, "height": 165, "size": 250_000 },
                            "webp": { "url": "https://static.klipy.com/sm.webp", "width": 220, "height": 165, "size": 90_000 }
                        }
                    }
                }]
            }
        });
        let items = parse_klipy_response(&raw, KlipyMediaKind::Gif);
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].url, "https://static.klipy.com/sm.gif");
        assert_eq!(items[0].preview_url, "https://static.klipy.com/sm.webp");
        assert_eq!(items[0].width, 220);
        assert_eq!(items[0].height, 165);
        assert_eq!(
            sanitize_klipy_error("err at https://api.klipy.com/api/v1/SECRETKEY/gifs", "SECRETKEY"),
            "err at https://api.klipy.com/api/v1/<redacted>/gifs"
        );
    }

    #[test]
    fn parses_static_memes_and_flat_clips_and_rejects_disallowed_hosts() {
        let meme_raw = json!({
            "result": true,
            "data": {
                "data": [
                    {
                        "id": "m1",
                        "slug": "doge",
                        "title": "Doge",
                        "file": {
                            "md": {
                                "png": { "url": "https://static.klipy.com/doge.png", "width": 479, "height": 290, "size": 79773 },
                                "webp": { "url": "https://static.klipy.com/doge.webp", "width": 479, "height": 290, "size": 21854 }
                            }
                        }
                    },
                    {
                        "id": "bad",
                        "slug": "evil",
                        "title": "Evil",
                        "file": {
                            "md": {
                                "png": { "url": "https://evil.example/x.png", "width": 100, "height": 100, "size": 100 }
                            }
                        }
                    }
                ]
            }
        });
        let memes = parse_klipy_response(&meme_raw, KlipyMediaKind::Meme);
        assert_eq!(memes.len(), 1);
        assert_eq!(memes[0].url, "https://static.klipy.com/doge.png");
        assert_eq!(memes[0].preview_url, "https://static.klipy.com/doge.webp");

        let clip_raw = json!({
            "result": true,
            "data": {
                "data": [{
                    "id": 99,
                    "slug": "wow-clip",
                    "title": "Wow Clip",
                    "file": {
                        "mp4": "https://static.klipy.com/clip.mp4",
                        "gif": "https://static.klipy.com/clip.gif",
                        "webp": "https://static.klipy.com/clip.webp"
                    },
                    "file_meta": {
                        "gif": { "width": 320, "height": 180, "size": 457182 }
                    }
                }]
            }
        });
        let clips = parse_klipy_response(&clip_raw, KlipyMediaKind::Clip);
        assert_eq!(clips.len(), 1);
        assert_eq!(clips[0].url, "https://static.klipy.com/clip.gif");
        assert_eq!(clips[0].preview_url, "https://static.klipy.com/clip.webp");
        assert_eq!(clips[0].video_url, "https://static.klipy.com/clip.mp4");
        assert_eq!(clips[0].width, 320);
        assert_eq!(clips[0].height, 180);
    }

    #[test]
    fn anonymize_customer_id_is_stable_hex() {
        let a = anonymize_klipy_customer_id("123456");
        let b = anonymize_klipy_customer_id("123456");
        let c = anonymize_klipy_customer_id("654321");
        assert_eq!(a.len(), 16);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert!(a.bytes().all(|ch| ch.is_ascii_hexdigit()));
    }

    #[test]
    fn parse_klipy_page_respects_has_next_and_fallback() {
        let item = json!({
            "id": "g1",
            "slug": "cat",
            "title": "Cat",
            "file": {
                "sm": { "gif": { "url": "https://static.klipy.com/cat.gif", "width": 200, "height": 200, "size": 10000 } }
            }
        });
        let explicit_true = json!({ "data": { "data": [item.clone()], "has_next": true } });
        let p1 = parse_klipy_page(&explicit_true, KlipyMediaKind::Gif, 1, 24);
        assert_eq!(p1.page, 1);
        assert_eq!(p1.per_page, 24);
        assert!(p1.has_next);

        let explicit_false = json!({ "data": { "data": [item.clone()], "has_next": false } });
        let p2 = parse_klipy_page(&explicit_false, KlipyMediaKind::Gif, 2, 24);
        assert!(!p2.has_next);

        let explicit_empty = json!({ "data": { "data": [], "has_next": true } });
        let p3 = parse_klipy_page(&explicit_empty, KlipyMediaKind::Gif, 3, 24);
        assert!(!p3.has_next);

        let omitted_full = json!({ "data": { "data": [item.clone(), item.clone()] } });
        let p4 = parse_klipy_page(&omitted_full, KlipyMediaKind::Gif, 1, 2);
        assert!(p4.has_next);

        let omitted_short = json!({ "data": { "data": [item] } });
        let p5 = parse_klipy_page(&omitted_short, KlipyMediaKind::Gif, 2, 2);
        assert!(!p5.has_next);
    }
}
