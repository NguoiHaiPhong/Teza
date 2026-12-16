//! HTTP session management, DPAPI-sealed persistence, and signed/encrypted request path.

use std::collections::BTreeMap;
use std::fmt;
use std::path::Path;
use std::sync::atomic::{AtomicI64, AtomicU8, Ordering};
use std::sync::Arc;

use anyhow::{Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use reqwest::cookie::{CookieStore, Jar};
use reqwest::header::{
    HeaderMap, HeaderValue, CONNECTION, CONTENT_TYPE, COOKIE, DATE, ORIGIN, REFERER,
};
use reqwest::multipart::{Form, Part};
use reqwest::{redirect, Client, Method};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tokio::io::AsyncWriteExt;

use crate::crypto;
use crate::data_dir;
use crate::dpapi;
use crate::endpoints;
use crate::param_cipher::ParamCipher;
use crate::relay::RelayConfig;

pub const ZPW_VER: &str = "697";
pub const ZPW_TYPE: &str = "30";

/// Minimum plausible epoch ms (2020-01-01T00:00:00Z) for server clock calibration samples.
const MIN_VALID_SERVER_EPOCH_MS: i64 = 1_577_836_800_000;
/// Process-wide server clock offset (`server_ms - local_ms`), calibrated automatically from
/// Zalo HTTP `Date` headers and live WebSocket message timestamps so workstations behind a
/// corporate relay without NTP/Internet still produce chronologically accurate timestamps.
static SERVER_CLOCK_OFFSET_MS: AtomicI64 = AtomicI64::new(0);
/// Calibration precision tier: `0` = uncalibrated, `1` = HTTP `Date` (±500ms), `2` = live WS ms.
static SERVER_CLOCK_PRECISION: AtomicU8 = AtomicU8::new(0);

/// Returns the estimated `server_ms - local_ms` clock offset in milliseconds (`0` when uncalibrated).
pub fn server_clock_offset_ms() -> i64 {
    SERVER_CLOCK_OFFSET_MS.load(Ordering::Relaxed)
}

/// Returns `true` once at least one Zalo server clock sample (HTTP `Date` or live WS) was observed.
pub fn is_server_clock_calibrated() -> bool {
    SERVER_CLOCK_PRECISION.load(Ordering::Relaxed) > 0
}

/// Returns current UTC time in milliseconds adjusted to Zalo's server clock.
pub fn server_now_ms() -> i64 {
    chrono::Utc::now()
        .timestamp_millis()
        .saturating_add(server_clock_offset_ms())
}

pub(crate) fn compute_http_date_clock_update(
    date_header: &str,
    local_now_ms: i64,
    cur_offset_ms: i64,
    cur_precision: u8,
) -> Option<(i64, u8)> {
    let dt = chrono::DateTime::parse_from_rfc2822(date_header.trim()).ok()?;
    // HTTP `Date` truncates sub-second precision, so `dt.timestamp_millis()` is a safe
    // lower bound (`<= real_server_ms`). Never add `+500ms` (which would push `server_now_ms()`
    // up to +500ms into the future and cause Zalo `/undo` to reject immediate recall with 112).
    let server_ms = dt.timestamp_millis();
    if server_ms < MIN_VALID_SERVER_EPOCH_MS {
        return None;
    }
    let sample_offset = server_ms.saturating_sub(local_now_ms);
    if cur_precision == 0 {
        if sample_offset.abs() <= 1_500 {
            // Preserve accurate local NTP clocks instead of injecting coarse 1-second HTTP Date jitter.
            Some((0, 1))
        } else {
            Some((sample_offset, 1))
        }
    } else if sample_offset.saturating_sub(cur_offset_ms).abs() > 1_500 {
        Some((sample_offset, 1))
    } else {
        None
    }
}

pub(crate) fn compute_live_ts_clock_update(
    server_ts_ms: i64,
    local_now_ms: i64,
    cur_offset_ms: i64,
    cur_precision: u8,
) -> Option<(i64, u8)> {
    let norm_ts = crate::chat::parser::normalize_ts_ms(server_ts_ms);
    if norm_ts < MIN_VALID_SERVER_EPOCH_MS {
        return None;
    }
    let sample_offset = norm_ts.saturating_sub(local_now_ms);
    // When HTTP `Date` already anchored our clock, ignore WS pushes delayed by >5s (e.g. reconnect bursts).
    if cur_precision == 0 || sample_offset.saturating_sub(cur_offset_ms).abs() <= 5_000 {
        Some((sample_offset, 2))
    } else {
        None
    }
}

/// Calibrate process-wide server clock offset from an HTTP `Date` header returned by Zalo.
pub fn observe_http_date_header(date_header: &str) -> Option<i64> {
    let local_now_ms = chrono::Utc::now().timestamp_millis();
    let cur_offset = SERVER_CLOCK_OFFSET_MS.load(Ordering::Relaxed);
    let cur_prec = SERVER_CLOCK_PRECISION.load(Ordering::Relaxed);
    if let Some((next_offset, next_prec)) =
        compute_http_date_clock_update(date_header, local_now_ms, cur_offset, cur_prec)
    {
        SERVER_CLOCK_OFFSET_MS.store(next_offset, Ordering::Relaxed);
        SERVER_CLOCK_PRECISION.store(next_prec, Ordering::Relaxed);
        Some(next_offset)
    } else {
        None
    }
}

/// Refine process-wide server clock offset from a freshly pushed live Zalo WebSocket message.
pub fn observe_live_server_ts_ms(server_ts_ms: i64) -> Option<i64> {
    let local_now_ms = chrono::Utc::now().timestamp_millis();
    let cur_offset = SERVER_CLOCK_OFFSET_MS.load(Ordering::Relaxed);
    let cur_prec = SERVER_CLOCK_PRECISION.load(Ordering::Relaxed);
    if let Some((next_offset, next_prec)) =
        compute_live_ts_clock_update(server_ts_ms, local_now_ms, cur_offset, cur_prec)
    {
        SERVER_CLOCK_OFFSET_MS.store(next_offset, Ordering::Relaxed);
        SERVER_CLOCK_PRECISION.store(next_prec, Ordering::Relaxed);
        Some(next_offset)
    } else {
        None
    }
}

/// Returns `true` when `error_code` indicates an expired or invalid `zpw_sek` session key.
pub fn is_session_expired_code(code: i64) -> bool {
    matches!(code, 600 | -102 | 102)
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SessionStatus {
    Valid,
    Expired { code: i64 },
    Unreachable,
}

/// Returns `true` only for official domains (`*.zalo.me`, `*.zaloapp.com`).
pub fn is_allowed_zalo_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    h == "zalo.me"
        || h.ends_with(".zalo.me")
        || h == "zaloapp.com"
        || h.ends_with(".zaloapp.com")
}

/// Official Zalo / VNG media & CDN host suffixes (kept synchronized with `litechat-relay`).
pub const ALLOWED_MEDIA_HOST_SUFFIXES: &[&str] = &[
    "zalo.me",
    "zaloapp.com",
    "zdn.vn",
    "zadn.vn",
    "zalo.vn",
    "zalo.com",
    "zalo.cloud",
    "zbox.vn",
    "zalo.video",
    "zapps.me",
    "zaloplatforms.com",
    "zing.vn",
    "dlfl.vn",
    "dlfl.me",
    "flchat.vn",
    "flchat.me",
    "dlmd.vn",
    "dlmd.me",
    "mdchat.vn",
    "mdchat.me",
];

fn host_matches_suffix(normalized_host: &str, suffix: &str) -> bool {
    normalized_host == suffix
        || normalized_host
            .strip_suffix(suffix)
            .is_some_and(|prefix| prefix.len() > 1 && prefix.ends_with('.'))
}

/// Trusted GIF CDN suffixes returned by Zalo's built-in `@GIF` / sticker suggest API.
/// Kept strictly separate from `ALLOWED_MEDIA_HOST_SUFFIXES`; requests never attach Zalo cookies.
const ALLOWED_GIF_CDN_HOST_SUFFIXES: &[&str] = &[
    "tenor.com",
    "giphy.com",
    "guggy.com",
    "klipy.com",
];

/// Returns `true` for trusted official Zalo/VNG media & CDN hosts.
pub fn is_allowed_media_host(host: &str) -> bool {
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    ALLOWED_MEDIA_HOST_SUFFIXES
        .iter()
        .any(|suffix| host_matches_suffix(&h, suffix))
}

/// Returns `true` for trusted Zalo media hosts OR known third-party GIF CDNs used by Zalo.
pub fn is_allowed_gif_host(host: &str) -> bool {
    if is_allowed_media_host(host) {
        return true;
    }
    let h = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if h.is_empty() {
        return false;
    }
    ALLOWED_GIF_CDN_HOST_SUFFIXES
        .iter()
        .any(|suffix| host_matches_suffix(&h, suffix))
}

fn sanitize_url_origin_for_log(url: &reqwest::Url) -> String {
    match url.host_str() {
        Some(host) if !host.is_empty() => match url.port() {
            Some(port) => format!("{}://{host}:{port}", url.scheme()),
            None => format!("{}://{host}", url.scheme()),
        },
        _ => format!("{}:", url.scheme()),
    }
}

fn scrub_urls_in_text(input: &str) -> String {
    const SCHEMES: &[&str] = &[
        "https://",
        "http://",
        "socks5h://",
        "socks5://",
        "socks4a://",
        "socks4://",
        "wss://",
        "ws://",
    ];
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while !rest.is_empty() {
        let lower = rest.to_ascii_lowercase();
        let next_match = SCHEMES
            .iter()
            .filter_map(|scheme| lower.find(scheme))
            .min();
        let Some(idx) = next_match else {
            out.push_str(rest);
            break;
        };
        out.push_str(&rest[..idx]);
        let after = &rest[idx..];
        let end = after
            .find(|c: char| {
                c.is_whitespace() || matches!(c, ')' | ']' | '>' | '"' | '\'' | ',' | ';')
            })
            .unwrap_or(after.len());
        let token = &after[..end];
        if let Ok(parsed) = reqwest::Url::parse(token) {
            out.push_str(&sanitize_url_origin_for_log(&parsed));
        } else {
            out.push_str("[redacted-url]");
        }
        rest = &after[end..];
    }
    out
}

fn scrub_sensitive_text(raw: &str, relay: &RelayConfig) -> String {
    let mut cleaned = scrub_urls_in_text(raw);
    let user = relay.username.trim();
    if !user.is_empty() && !relay.password.is_empty() {
        let pair = format!("{user}:{}", relay.password);
        cleaned = cleaned.replace(&pair, "[REDACTED]");
        let encoded_pair = format!("{}:{}", urlencode(user), urlencode(&relay.password));
        if encoded_pair != pair {
            cleaned = cleaned.replace(&encoded_pair, "[REDACTED]");
        }
    }
    if relay.password.len() >= 4 {
        cleaned = cleaned.replace(&relay.password, "[REDACTED]");
        let encoded_pw = urlencode(&relay.password);
        if encoded_pw != relay.password {
            cleaned = cleaned.replace(&encoded_pw, "[REDACTED]");
        }
    }
    cleaned
}

fn collect_sanitized_error_chain(err: &dyn std::error::Error, relay: &RelayConfig) -> String {
    let mut parts: Vec<String> = Vec::new();
    let mut current: Option<&dyn std::error::Error> = Some(err);
    let mut depth = 0usize;
    while let Some(node) = current {
        if depth >= 16 {
            break;
        }
        let raw = node.to_string();
        let trimmed = raw.trim();
        let skip_outer_url_wrapper = depth == 0
            && node.source().is_some()
            && trimmed
                .to_ascii_lowercase()
                .starts_with("error sending request for url");
        if !skip_outer_url_wrapper && !trimmed.is_empty() {
            let cleaned = scrub_sensitive_text(trimmed, relay);
            if parts.last().is_none_or(|prev| prev != &cleaned) {
                parts.push(cleaned);
            }
        }
        current = node.source();
        depth += 1;
    }
    if parts.is_empty() {
        let fallback = scrub_sensitive_text(err.to_string().trim(), relay);
        if fallback.is_empty() {
            "unknown network error".to_string()
        } else {
            fallback
        }
    } else {
        parts.join(": ")
    }
}

fn is_relay_auth_error(chain_lower: &str) -> bool {
    chain_lower.contains("407")
        || chain_lower.contains("proxy authorization required")
        || chain_lower.contains("proxy authentication required")
        || chain_lower.contains("credentials not accepted")
        || chain_lower.contains("does not support user/pass")
        || chain_lower.contains("authentication failed")
}

fn is_relay_policy_block(chain_lower: &str) -> bool {
    if is_relay_auth_error(chain_lower) {
        return false;
    }
    chain_lower.contains("not allowed by ruleset")
        || chain_lower.contains("connection not allowed")
        || chain_lower.contains("0x02")
        || chain_lower.contains("403")
        || chain_lower.contains("forbidden")
        || chain_lower.contains("unsuccessful")
}

fn should_retry_media_send_error(relay: &RelayConfig, err: &reqwest::Error) -> bool {
    if err.is_builder() {
        return false;
    }
    let chain_lower = collect_sanitized_error_chain(err, relay).to_ascii_lowercase();
    if is_relay_policy_block(&chain_lower) || is_relay_auth_error(&chain_lower) {
        return false;
    }
    if relay.enabled {
        return true;
    }
    err.is_connect()
        || chain_lower.contains("reset")
        || chain_lower.contains("eof")
        || chain_lower.contains("closed")
        || chain_lower.contains("incomplete message")
        || chain_lower.contains("broken pipe")
        || chain_lower.contains("aborted")
        || chain_lower.contains("connection refused")
        || chain_lower.contains("unexpected eof")
}

fn should_retry_upload_send_error(relay: &RelayConfig, err: &reqwest::Error) -> bool {
    if err.is_builder() {
        return false;
    }
    let chain_lower = collect_sanitized_error_chain(err, relay).to_ascii_lowercase();
    if is_relay_policy_block(&chain_lower) || is_relay_auth_error(&chain_lower) {
        return false;
    }
    err.is_timeout() || should_retry_media_send_error(relay, err)
}

fn is_retryable_http_status(status: u16) -> bool {
    matches!(status, 408 | 429 | 500 | 502 | 503 | 504)
}

fn is_retryable_decoded_error(err: &anyhow::Error) -> bool {
    match err.downcast_ref::<SessionError>() {
        Some(SessionError::Expired { .. }) => false,
        Some(SessionError::Http { status, .. }) => is_retryable_http_status(*status),
        Some(SessionError::Network(_)) => true,
        Some(SessionError::Protocol { code: -1, message }) => {
            message.starts_with("Invalid JSON:")
        }
        _ => false,
    }
}

pub(crate) fn format_media_network_error(
    url: &reqwest::Url,
    relay: &RelayConfig,
    err: &dyn std::error::Error,
) -> String {
    let origin = sanitize_url_origin_for_log(url);
    let chain = collect_sanitized_error_chain(err, relay);
    let chain_lower = chain.to_ascii_lowercase();
    if relay.enabled && is_relay_policy_block(&chain_lower) {
        let relay_host = relay.host.trim();
        let relay_port = relay.port;
        let host_only = url.host_str().unwrap_or(&origin);
        format!(
            "Máy chủ Relay ({relay_host}:{relay_port}) từ chối kết nối tới {origin} ({chain}). Hãy cập nhật litechat-relay lên bản mới nhất hoặc thêm --extra-host {host_only}"
        )
    } else {
        format!("Không tải được từ {origin} ({chain})")
    }
}

fn normalize_allowed_url_with(
    raw: &str,
    host_check: fn(&str) -> bool,
) -> std::result::Result<reqwest::Url, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("URL trống".to_string());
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
    let Ok(mut url) = reqwest::Url::parse(&candidate) else {
        return Err("URL không hợp lệ".to_string());
    };
    let origin = sanitize_url_origin_for_log(&url);
    if !url.username().is_empty() || url.password().is_some() {
        return Err(format!("{origin} (chứa thông tin xác thực)"));
    }
    match url.scheme() {
        "https" => {
            if let Some(port) = url.port() {
                if port != 443 {
                    return Err(origin);
                }
            }
            if !url.host_str().is_some_and(host_check) {
                return Err(origin);
            }
            Ok(url)
        }
        "http" => {
            if let Some(port) = url.port() {
                if port != 80 {
                    return Err(origin);
                }
            }
            if !url.host_str().is_some_and(host_check) {
                return Err(origin);
            }
            let _ = url.set_port(None);
            if url.set_scheme("https").is_err() {
                return Err(origin);
            }
            Ok(url)
        }
        _ => Err(origin),
    }
}

/// Canonicalize a candidate media URL to HTTPS and validate against `is_allowed_media_host`.
///
/// - Trims whitespace, unescapes `\/` -> `/`, and expands protocol-relative `//...` to `https://...`.
/// - Accepts `https` (default/443) and upgrades `http` (default/80) when the host is in
///   `ALLOWED_MEDIA_HOST_SUFFIXES`.
/// - Rejects userinfo, non-standard ports, and untrusted hosts, returning a privacy-safe
///   origin-only diagnostic (`scheme://host[:port]` or generic parse reason — never paths/queries).
pub fn normalize_allowed_media_url(raw: &str) -> std::result::Result<reqwest::Url, String> {
    normalize_allowed_url_with(raw, is_allowed_media_host)
}

/// Canonicalize a candidate GIF URL to HTTPS and validate against `is_allowed_gif_host`.
pub fn normalize_allowed_gif_url(raw: &str) -> std::result::Result<reqwest::Url, String> {
    normalize_allowed_url_with(raw, is_allowed_gif_host)
}

fn is_allowed_url_with(raw: &str, expected_scheme: &str, host_check: fn(&str) -> bool) -> bool {
    let Ok(url) = reqwest::Url::parse(raw.trim()) else {
        return false;
    };
    if url.scheme() != expected_scheme {
        return false;
    }
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    if let Some(port) = url.port() {
        if port != 443 {
            return false;
        }
    }
    url.host_str().is_some_and(host_check)
}

pub fn is_allowed_zalo_http_url(raw: &str) -> bool {
    is_allowed_url_with(raw, "https", is_allowed_zalo_host)
}

pub fn is_allowed_media_url(raw: &str) -> bool {
    is_allowed_url_with(raw, "https", is_allowed_media_host)
}

pub fn is_allowed_zalo_ws_url(raw: &str) -> bool {
    is_allowed_url_with(raw, "wss", is_allowed_zalo_host)
}

/// Decode a `data:<mime>;base64,<payload>` URL with a strict size limit.
pub fn decode_data_url_bytes(raw: &str, max_bytes: usize) -> Result<(Vec<u8>, String)> {
    let trimmed = raw.trim();
    let rest = if trimmed.get(..5).is_some_and(|p| p.eq_ignore_ascii_case("data:")) {
        &trimmed[5..]
    } else {
        anyhow::bail!("URL data không hợp lệ");
    };
    let (meta, payload) = rest
        .split_once(',')
        .context("Định dạng data URL không hợp lệ")?;
    if !meta.to_ascii_lowercase().ends_with(";base64") {
        anyhow::bail!("Chỉ hỗ trợ data URL dạng base64");
    }
    let mime = meta
        .split(';')
        .next()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("application/octet-stream")
        .to_string();
    let b64_payload = payload.trim();
    let max_b64_len = max_bytes.div_ceil(3).saturating_mul(4);
    if b64_payload.len() > max_b64_len {
        anyhow::bail!("Dữ liệu vượt quá giới hạn cho phép");
    }
    let bytes = B64
        .decode(b64_payload)
        .context("Không giải mã được dữ liệu base64")?;
    if bytes.len() > max_bytes {
        anyhow::bail!("Dữ liệu vượt quá giới hạn cho phép");
    }
    Ok((bytes, mime))
}

#[derive(Debug, Error)]
pub enum SessionError {
    #[error("Phiên đăng nhập đã hết hạn trên máy chủ (mã {code})")]
    Expired { code: i64 },
    #[error("Lỗi kết nối mạng: {0}")]
    Network(String),
    #[error("Máy chủ trả về HTTP {status}: {body}")]
    Http { status: u16, body: String },
    #[error("Lỗi giao thức ({code}): {message}")]
    Protocol { code: i64, message: String },
}

#[derive(Debug, Error)]
pub enum MediaDownloadError {
    #[error("Liên kết media đã hết hạn hoặc không còn tồn tại trên CDN (HTTP {status})")]
    CdnExpired { status: u16 },
    #[error("Tải tệp thất bại (HTTP {status})")]
    HttpStatus { status: u16 },
    #[error("Không hỗ trợ tải tệp SVG vì lý do bảo mật")]
    ForbiddenSvg,
    #[error("Từ chối tải tệp từ URL không nằm trong danh sách CDN tin cậy ({origin})")]
    UntrustedUrl { origin: String },
    #[error("Tệp vượt quá giới hạn tải tự động ({size_bytes} > {limit_bytes} bytes)")]
    SizeLimitExceeded { size_bytes: u64, limit_bytes: u64 },
}

impl MediaDownloadError {
    pub fn is_cdn_expired(&self) -> bool {
        matches!(self, Self::CdnExpired { .. })
    }

    pub fn is_size_limit_exceeded(&self) -> bool {
        matches!(self, Self::SizeLimitExceeded { .. })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Domains {
    pub auth: String,
    pub wpa_chat: String,
    pub chat: String,
    pub conversation: String,
    #[serde(default = "default_lp_chat")]
    pub lp_chat: String,
    #[serde(default = "default_lp_control")]
    pub lp_control: String,
    pub friend: String,
    pub profile: String,
    pub group: String,
    pub file: String,
    #[serde(default)]
    pub photo: String,
    #[serde(default)]
    pub photo_original: String,
    #[serde(default)]
    pub group_board: String,
    #[serde(default)]
    pub group_poll: String,
    #[serde(default = "default_cloud_msg")]
    pub cloud_msg: String,
    #[serde(default = "default_reaction")]
    pub reaction: String,
    pub sticker: String,
    #[serde(default = "default_voice_call")]
    pub voice_call: String,
    pub ws: Vec<String>,
    #[serde(default)]
    pub service_map_candidates: BTreeMap<String, Vec<String>>,
}

fn default_lp_chat() -> String {
    endpoints::MSG_CHAT.into()
}

fn default_lp_control() -> String {
    endpoints::CONVERS_CTL.into()
}

fn default_cloud_msg() -> String {
    endpoints::service("group_cloud_message")
        .unwrap_or(endpoints::CLOUD_MSG_FALLBACK)
        .into()
}

fn default_reaction() -> String {
    endpoints::service("reaction")
        .unwrap_or(endpoints::REACTION_FALLBACK)
        .into()
}

fn default_voice_call() -> String {
    endpoints::service("voice_call")
        .unwrap_or(endpoints::VOICE_CALL_FALLBACK)
        .into()
}

impl Default for Domains {
    fn default() -> Self {
        Self {
            auth: endpoints::AUTH.into(),
            wpa_chat: endpoints::WPA_CHAT.into(),
            chat: endpoints::service("chat").unwrap_or(endpoints::MSG_CHAT).into(),
            conversation: endpoints::service("conversation")
                .unwrap_or(endpoints::CONVERS_CTL)
                .into(),
            lp_chat: default_lp_chat(),
            lp_control: default_lp_control(),
            friend: endpoints::service("friend").unwrap_or_default().into(),
            profile: endpoints::service("profile").unwrap_or_default().into(),
            group: endpoints::service("group").unwrap_or_default().into(),
            file: endpoints::service("file").unwrap_or_default().into(),
            photo: endpoints::service("up_file").unwrap_or_default().into(),
            photo_original: endpoints::service("zcloud_up_file")
                .unwrap_or_default()
                .into(),
            group_board: endpoints::service("group_board")
                .unwrap_or(endpoints::GROUP_BOARD)
                .into(),
            group_poll: endpoints::service("group_poll").unwrap_or_default().into(),
            cloud_msg: default_cloud_msg(),
            reaction: default_reaction(),
            sticker: endpoints::service("sticker").unwrap_or_default().into(),
            voice_call: default_voice_call(),
            ws: (1..=8).map(|n| format!("wss://ws{n}-msg.chat.zalo.me")).collect(),
            service_map_candidates: BTreeMap::new(),
        }
    }
}

fn normalize_host(raw: &str) -> Option<String> {
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return None;
    }
    let candidate = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    if is_allowed_zalo_http_url(&candidate) {
        Some(candidate)
    } else {
        None
    }
}

fn all_urls(v: &Value) -> Vec<String> {
    match v {
        Value::String(s) => normalize_host(s).into_iter().collect(),
        Value::Array(arr) => arr
            .iter()
            .filter_map(Value::as_str)
            .filter_map(normalize_host)
            .collect(),
        _ => Vec::new(),
    }
}

impl Domains {
    /// Enforce HTTPS + official Zalo host allowlist across all fields and candidates.
    pub fn sanitize(&mut self) {
        let def = Domains::default();
        for (slot, fallback) in [
            (&mut self.auth, &def.auth),
            (&mut self.wpa_chat, &def.wpa_chat),
            (&mut self.chat, &def.chat),
            (&mut self.conversation, &def.conversation),
            (&mut self.lp_chat, &def.lp_chat),
            (&mut self.lp_control, &def.lp_control),
            (&mut self.friend, &def.friend),
            (&mut self.profile, &def.profile),
            (&mut self.group, &def.group),
            (&mut self.file, &def.file),
            (&mut self.photo, &def.photo),
            (&mut self.photo_original, &def.photo_original),
            (&mut self.group_board, &def.group_board),
            (&mut self.group_poll, &def.group_poll),
            (&mut self.cloud_msg, &def.cloud_msg),
            (&mut self.reaction, &def.reaction),
            (&mut self.sticker, &def.sticker),
            (&mut self.voice_call, &def.voice_call),
        ] {
            if !is_allowed_zalo_http_url(slot) {
                *slot = fallback.clone();
            }
        }
        self.ws.retain(|u| is_allowed_zalo_ws_url(u));
        if self.ws.is_empty() {
            self.ws = def.ws;
        }
        self.service_map_candidates.retain(|_, list| {
            let mut clean_list = Vec::with_capacity(list.len());
            for raw in list.iter() {
                let clean = raw.trim().trim_end_matches('/');
                if is_allowed_zalo_http_url(clean) && !clean_list.iter().any(|x| x == clean) {
                    clean_list.push(clean.to_string());
                }
            }
            *list = clean_list;
            !list.is_empty()
        });
    }

    /// Backfill empty or invalid domain fields from `endpoints::SERVICE_MAP_V3`
    /// without overwriting valid server-returned official Zalo domains.
    pub fn heal_from_verified(&mut self) {
        for (key, slot) in [
            ("chat", &mut self.chat),
            ("conversation", &mut self.conversation),
            ("friend", &mut self.friend),
            ("profile", &mut self.profile),
            ("group", &mut self.group),
            ("file", &mut self.file),
            ("up_file", &mut self.photo),
            ("zcloud_up_file", &mut self.photo_original),
            ("group_board", &mut self.group_board),
            ("group_poll", &mut self.group_poll),
            ("group_cloud_message", &mut self.cloud_msg),
            ("reaction", &mut self.reaction),
            ("sticker", &mut self.sticker),
            ("voice_call", &mut self.voice_call),
        ] {
            if slot.is_empty() || !is_allowed_zalo_http_url(slot) {
                if let Some(v) = endpoints::service(key) {
                    *slot = v.into();
                }
            }
        }
        self.sanitize();
    }

    pub fn apply_service_map(&mut self, map: &Value) {
        if let Some(obj) = map.as_object() {
            for (key, value) in obj {
                let urls = all_urls(value);
                if !urls.is_empty() {
                    self.service_map_candidates.insert(key.clone(), urls);
                }
            }
        }
        for (keys, slot) in [
            (&["chat"][..], &mut self.chat),
            (&["friend"][..], &mut self.friend),
            (&["conversation"][..], &mut self.conversation),
            (&["profile"][..], &mut self.profile),
            (&["group"][..], &mut self.group),
            (&["file"][..], &mut self.file),
            (&["up_file", "photo"][..], &mut self.photo),
            (
                &["zcloud_up_file", "photo_original"][..],
                &mut self.photo_original,
            ),
            (&["group_board", "groupboard"][..], &mut self.group_board),
            (&["group_poll"][..], &mut self.group_poll),
            (&["group_cloud_message"][..], &mut self.cloud_msg),
            (&["reaction"][..], &mut self.reaction),
            (&["sticker"][..], &mut self.sticker),
            (&["voice_call"][..], &mut self.voice_call),
        ] {
            for &key in keys {
                if let Some(urls) = self.service_map_candidates.get(key) {
                    if let Some(first) = urls.first() {
                        *slot = first.clone();
                        break;
                    }
                }
            }
        }
        self.sanitize();
    }

    pub fn candidates(&self, endpoint: &str) -> Vec<String> {
        let mut out = Vec::new();
        let primary = match endpoint {
            "chat" => self.chat.as_str(),
            "friend" => self.friend.as_str(),
            "conversation" => self.conversation.as_str(),
            "profile" => self.profile.as_str(),
            "group" => self.group.as_str(),
            "file" => self.file.as_str(),
            "up_file" | "photo" => self.photo.as_str(),
            "zcloud_up_file" | "photo_original" => self.photo_original.as_str(),
            "group_board" | "groupboard" => self.group_board.as_str(),
            "group_poll" => self.group_poll.as_str(),
            "group_cloud_message" => self.cloud_msg.as_str(),
            "reaction" => self.reaction.as_str(),
            "sticker" => self.sticker.as_str(),
            "voice_call" => self.voice_call.as_str(),
            _ => "",
        };
        if !primary.is_empty() && is_allowed_zalo_http_url(primary) {
            out.push(primary.to_string());
        }
        let map_keys: &[&str] = match endpoint {
            "up_file" | "photo" => &["up_file", "photo"],
            "zcloud_up_file" | "photo_original" => &["zcloud_up_file", "photo_original"],
            "group_board" | "groupboard" => &["group_board", "groupboard"],
            "emoji_stt" | "emoji_status" => &["emoji_stt", "emoji_status"],
            "boards" | "board" => &["boards", "board"],
            _ => &[endpoint],
        };
        for &key in map_keys {
            if let Some(extra) = self.service_map_candidates.get(key) {
                for u in extra {
                    if is_allowed_zalo_http_url(u) && !out.iter().any(|x| x == u) {
                        out.push(u.clone());
                    }
                }
            }
        }
        if let Some(v) = endpoints::service(endpoint) {
            if is_allowed_zalo_http_url(v) && !out.iter().any(|x| x == v) {
                out.push(v.to_string());
            }
        }
        if endpoint == "friend"
            && !self.profile.is_empty()
            && is_allowed_zalo_http_url(&self.profile)
            && !out.contains(&self.profile)
        {
            out.push(self.profile.clone());
        }
        out
    }
}

#[derive(Clone, Serialize, Deserialize, Default)]
pub struct AccountProfile {
    pub uid: String,
    pub display_name: String,
    pub avatar: String,
    #[serde(default)]
    pub send2me_id: String,
}

impl fmt::Debug for AccountProfile {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("AccountProfile")
            .field("uid", &self.uid)
            .field("display_name", &self.display_name)
            .finish()
    }
}

pub const DEFAULT_SHAREFILE_MAX_SIZE_MB: u64 = 100;
pub const MIN_SHAREFILE_MAX_SIZE_MB: u64 = 1;
pub const MAX_SHAREFILE_MAX_SIZE_MB: u64 = 1024;
pub const DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES: usize = 256_000;
pub const MIN_SHAREFILE_CHUNK_SIZE_BYTES: usize = 64_000;
pub const MAX_SHAREFILE_CHUNK_SIZE_BYTES: usize = 8_388_608;
pub const DEFAULT_SHAREFILE_MAX_FILE: usize = 10;
pub const DEFAULT_MAX_SIZE_PHOTO_MB: u64 = 10;
pub const MIN_MAX_SIZE_PHOTO_MB: u64 = 1;
pub const MAX_MAX_SIZE_PHOTO_MB: u64 = 100;
pub const DEFAULT_TIME_UNDOMSG_SECS: u64 = 86_400;

fn default_time_undomsg_secs() -> u64 {
    DEFAULT_TIME_UNDOMSG_SECS
}

fn default_sharefile_max_size_mb() -> u64 {
    DEFAULT_SHAREFILE_MAX_SIZE_MB
}

fn default_sharefile_chunk_size_bytes() -> usize {
    DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES
}

fn default_sharefile_max_file() -> usize {
    DEFAULT_SHAREFILE_MAX_FILE
}

fn default_max_size_photo_mb() -> u64 {
    DEFAULT_MAX_SIZE_PHOTO_MB
}

fn parse_positive_u64(v: &Value) -> Option<u64> {
    match v {
        Value::Number(n) => n.as_u64().filter(|&x| x > 0),
        Value::String(s) => s.trim().parse::<u64>().ok().filter(|&x| x > 0),
        _ => None,
    }
}

fn parse_bool_flag(v: &Value) -> Option<bool> {
    match v {
        Value::Bool(b) => Some(*b),
        Value::Number(n) => n
            .as_i64()
            .map(|i| i != 0)
            .or_else(|| n.as_u64().map(|u| u != 0)),
        Value::String(s) => match s.trim().to_ascii_lowercase().as_str() {
            "1" | "true" | "yes" => Some(true),
            "0" | "false" | "no" => Some(false),
            _ => None,
        },
        _ => None,
    }
}

fn parse_json_object_or_str(v: &Value) -> Option<std::borrow::Cow<'_, Value>> {
    match v {
        Value::Object(_) => Some(std::borrow::Cow::Borrowed(v)),
        Value::String(s) => serde_json::from_str::<Value>(s.trim())
            .ok()
            .filter(Value::is_object)
            .map(std::borrow::Cow::Owned),
        _ => None,
    }
}

/// Dynamic Zalo share-file & photo upload limits parsed from
/// `setttings.features.{sharefile,file_photo_limit}` (or `settings.features.*`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShareFileLimits {
    #[serde(default = "default_sharefile_max_size_mb")]
    pub max_size_mb: u64,
    #[serde(default = "default_sharefile_chunk_size_bytes")]
    pub chunk_size_bytes: usize,
    #[serde(default = "default_sharefile_max_file")]
    pub max_file: usize,
    #[serde(default)]
    pub restricted_ext: Vec<String>,
    #[serde(default = "default_max_size_photo_mb")]
    pub max_size_photo_mb: u64,
    #[serde(default)]
    pub enable_new_endpoint_upload_photo: bool,
    #[serde(default = "default_time_undomsg_secs")]
    pub time_undomsg_secs: u64,
}

impl Default for ShareFileLimits {
    fn default() -> Self {
        Self {
            max_size_mb: DEFAULT_SHAREFILE_MAX_SIZE_MB,
            chunk_size_bytes: DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES,
            max_file: DEFAULT_SHAREFILE_MAX_FILE,
            restricted_ext: Vec::new(),
            max_size_photo_mb: DEFAULT_MAX_SIZE_PHOTO_MB,
            enable_new_endpoint_upload_photo: false,
            time_undomsg_secs: DEFAULT_TIME_UNDOMSG_SECS,
        }
    }
}

impl ShareFileLimits {
    /// Minimum-floored maximum file size in MiB (no artificial client-side upper cap).
    pub fn effective_max_size_mb(&self) -> u64 {
        self.max_size_mb.max(MIN_SHAREFILE_MAX_SIZE_MB)
    }

    /// Maximum upload size in bytes derived from server-reported `max_size_mb` (informational).
    pub fn max_bytes(&self) -> u64 {
        self.effective_max_size_mb().saturating_mul(1024 * 1024)
    }

    /// Clamped maximum photo size in MiB (`1..=100`, default `10`).
    pub fn effective_max_size_photo_mb(&self) -> u64 {
        self.max_size_photo_mb
            .clamp(MIN_MAX_SIZE_PHOTO_MB, MAX_MAX_SIZE_PHOTO_MB)
    }

    /// Message recall window in seconds (`settings.chat.time_undomsg`, default 24h = 86,400s).
    pub fn effective_time_undomsg_secs(&self) -> u64 {
        if self.time_undomsg_secs == 0 {
            DEFAULT_TIME_UNDOMSG_SECS
        } else {
            self.time_undomsg_secs
        }
    }

    /// Effective upload chunk size in bytes, clamped to `64_000..=8 MiB`.
    pub fn effective_chunk_size(&self) -> usize {
        self.chunk_size_bytes
            .clamp(MIN_SHAREFILE_CHUNK_SIZE_BYTES, MAX_SHAREFILE_CHUNK_SIZE_BYTES)
    }

    /// Normalize a file extension token (trim whitespace, strip leading `.`, ASCII lowercase).
    pub fn normalize_ext(raw: &str) -> Option<String> {
        let cleaned = raw
            .trim()
            .trim_start_matches('.')
            .trim()
            .to_ascii_lowercase();
        if cleaned.is_empty() {
            None
        } else {
            Some(cleaned)
        }
    }

    /// Return a sanitized copy with clamped numeric bounds and deduplicated lowercase extensions.
    pub fn normalized(&self) -> Self {
        let mut restricted_ext = Vec::new();
        for ext in &self.restricted_ext {
            if let Some(norm) = Self::normalize_ext(ext) {
                if !restricted_ext.iter().any(|x| x == &norm) {
                    restricted_ext.push(norm);
                }
            }
        }
        Self {
            max_size_mb: self.effective_max_size_mb(),
            chunk_size_bytes: self.effective_chunk_size(),
            max_file: if self.max_file == 0 {
                DEFAULT_SHAREFILE_MAX_FILE
            } else {
                self.max_file.clamp(1, 200)
            },
            restricted_ext,
            max_size_photo_mb: self.effective_max_size_photo_mb(),
            enable_new_endpoint_upload_photo: self.enable_new_endpoint_upload_photo,
            time_undomsg_secs: if self.time_undomsg_secs == 0 {
                DEFAULT_TIME_UNDOMSG_SECS
            } else {
                self.time_undomsg_secs
            },
        }
    }

    fn parse_restricted_ext_value(v: &Value) -> Option<Vec<String>> {
        let mut out = Vec::new();
        let mut push_piece = |raw: &str| {
            if let Some(norm) = Self::normalize_ext(raw) {
                if !out.iter().any(|x| x == &norm) {
                    out.push(norm);
                }
            }
        };
        match v {
            Value::Array(arr) => {
                for item in arr {
                    if let Some(s) = item.as_str() {
                        for piece in s.split([',', ';']) {
                            push_piece(piece);
                        }
                    }
                }
                Some(out)
            }
            Value::String(s) => {
                for piece in s.split([',', ';']) {
                    push_piece(piece);
                }
                Some(out)
            }
            _ => None,
        }
    }

    /// Parse and merge fields from Zalo `getLoginInfo` / `getServerInfo` payload
    /// (`setttings.features.{sharefile,file_photo_limit}`, `settings.features.*`,
    /// `features.*`, or top-level `sharefile` / `file_photo_limit`).
    pub fn apply_from_server_json(&mut self, data: &Value) -> bool {
        // Zalo's actual wire spelling is `"setttings"` (three `t`s); prefer it over `"settings"`.
        let settings_objs: Vec<Value> = ["setttings", "settings"]
            .into_iter()
            .filter_map(|k| {
                data.get(k)
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            })
            .collect();

        let features_obj = settings_objs
            .iter()
            .find_map(|s| {
                s.get("features")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            })
            .or_else(|| {
                data.get("features")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            });

        let sharefile_val = features_obj
            .as_ref()
            .and_then(|features| {
                features
                    .get("sharefile")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            })
            .or_else(|| {
                settings_objs.iter().find_map(|settings| {
                    settings
                        .get("sharefile")
                        .and_then(parse_json_object_or_str)
                        .map(std::borrow::Cow::into_owned)
                })
            })
            .or_else(|| {
                data.get("sharefile")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            });

        let photo_limit_val = features_obj
            .as_ref()
            .and_then(|features| {
                features
                    .get("file_photo_limit")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            })
            .or_else(|| {
                settings_objs.iter().find_map(|settings| {
                    settings
                        .get("file_photo_limit")
                        .and_then(parse_json_object_or_str)
                        .map(std::borrow::Cow::into_owned)
                })
            })
            .or_else(|| {
                data.get("file_photo_limit")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            });

        let mut applied = false;

        if let Some(sf) = sharefile_val {
            applied = true;

            if let Some(max_mb) = sf
                .get("max_size_share_file_v3")
                .or_else(|| sf.get("max_size_share_file_v2"))
                .or_else(|| sf.get("max_size_share_file"))
                .and_then(parse_positive_u64)
            {
                self.max_size_mb = max_mb.max(MIN_SHAREFILE_MAX_SIZE_MB);
            }

            if let Some(chunk_bytes) = sf.get("chunk_size_file").and_then(parse_positive_u64) {
                self.chunk_size_bytes = usize::try_from(chunk_bytes)
                    .unwrap_or(MAX_SHAREFILE_CHUNK_SIZE_BYTES)
                    .clamp(
                        MIN_SHAREFILE_CHUNK_SIZE_BYTES,
                        MAX_SHAREFILE_CHUNK_SIZE_BYTES,
                    );
            }

            if let Some(max_file) = sf.get("max_file").and_then(parse_positive_u64) {
                self.max_file = usize::try_from(max_file).unwrap_or(200).clamp(1, 200);
            }

            if let Some(max_photo_mb) = sf.get("max_size_photo").and_then(parse_positive_u64) {
                self.max_size_photo_mb =
                    max_photo_mb.clamp(MIN_MAX_SIZE_PHOTO_MB, MAX_MAX_SIZE_PHOTO_MB);
            }

            if let Some(ext_val) = sf.get("restricted_ext_file") {
                if let Some(list) = Self::parse_restricted_ext_value(ext_val) {
                    self.restricted_ext = list;
                }
            }
        }

        if let Some(fpl) = photo_limit_val {
            if let Some(enabled) = fpl
                .get("enable_new_endpoint_upload_photo")
                .and_then(parse_bool_flag)
            {
                self.enable_new_endpoint_upload_photo = enabled;
                applied = true;
            }
        }

        let chat_cfg_val = settings_objs
            .iter()
            .find_map(|settings| {
                settings
                    .get("chat")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            })
            .or_else(|| {
                features_obj.as_ref().and_then(|features| {
                    features
                        .get("chat")
                        .and_then(parse_json_object_or_str)
                        .map(std::borrow::Cow::into_owned)
                })
            })
            .or_else(|| {
                data.get("chat")
                    .and_then(parse_json_object_or_str)
                    .map(std::borrow::Cow::into_owned)
            });

        if let Some(chat_cfg) = chat_cfg_val {
            if let Some(secs) = chat_cfg
                .get("time_undomsg")
                .and_then(parse_positive_u64)
            {
                self.time_undomsg_secs = secs;
                applied = true;
            }
        }

        applied
    }
}

#[derive(Serialize, Deserialize)]
struct SavedSession {
    imei: String,
    computer_name: String,
    #[serde(default)]
    first_launch_time: i64,
    /// DPAPI-sealed `zpw_sek` cookie token.
    sealed_zpw_sek: String,
    /// DPAPI-sealed `zpw_enk` key (base64 inside DPAPI envelope).
    sealed_secret_key: String,
    domains: Domains,
    profile: AccountProfile,
    #[serde(default)]
    sharefile_limits: ShareFileLimits,
}

pub struct Session {
    pub imei: String,
    pub computer_name: String,
    pub first_launch_time: i64,
    pub zpw_sek: Option<String>,
    pub secret_key: Option<Vec<u8>>,
    pub domains: Domains,
    pub profile: AccountProfile,
    pub sharefile_limits: ShareFileLimits,
    pub relay: RelayConfig,
    pub jar: Arc<Jar>,
    pub http: Client,
    pub media_http: Client,
}

/// Redacted `Debug` implementation: never prints `zpw_sek`, `secret_key`, or relay password.
impl fmt::Debug for Session {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Session")
            .field("uid", &self.profile.uid)
            .field("has_zpw_sek", &self.zpw_sek.is_some())
            .field("has_secret_key", &self.secret_key.is_some())
            .field("relay_enabled", &self.relay.enabled)
            .finish()
    }
}

impl Session {
    pub fn new() -> Result<Self> {
        Self::new_with_relay(RelayConfig::default())
    }

    pub fn new_with_relay(relay: RelayConfig) -> Result<Self> {
        let imei = generate_imei()?;
        Self::new_with_relay_and_imei(relay, imei)
    }

    pub fn new_with_relay_and_imei(relay: RelayConfig, imei: String) -> Result<Self> {
        let jar = Arc::new(Jar::default());
        let http = build_http_client(jar.clone(), &relay)?;
        let media_http = build_media_http_client(&relay)?;
        let effective_imei = match sanitize_persisted_imei(&imei) {
            Some(valid) => valid.to_string(),
            None => generate_imei()?,
        };
        let computer_name = detect_computer_name();
        let now_ms = chrono::Utc::now().timestamp_millis();
        Ok(Self {
            imei: effective_imei,
            computer_name,
            first_launch_time: now_ms,
            zpw_sek: None,
            secret_key: None,
            domains: Domains::default(),
            profile: AccountProfile::default(),
            sharefile_limits: ShareFileLimits::default(),
            relay,
            jar,
            http,
            media_http,
        })
    }

    /// Load a machine-persistent Zalo client IMEI from `imei_path` (matching Zalo PC's
    /// `getZaloClientID()`), seeding from `seed_imei` (e.g. an existing `session.json`) or
    /// generating once and persisting atomically so session expiration or re-login keeps a
    /// stable PC device identity.
    pub fn load_or_create_device_imei(imei_path: &Path, seed_imei: Option<&str>) -> Result<String> {
        if let Ok(raw) = std::fs::read_to_string(imei_path) {
            if let Some(valid) = sanitize_persisted_imei(&raw) {
                return Ok(valid.to_string());
            }
        }
        let chosen = match seed_imei.and_then(sanitize_persisted_imei) {
            Some(valid) => valid.to_string(),
            None => generate_imei()?,
        };
        let _ = crate::data_dir::write_private_atomic(imei_path, chosen.as_bytes());
        Ok(chosen)
    }

    pub fn set_relay(&mut self, relay: RelayConfig) -> Result<()> {
        let next_http = build_http_client(self.jar.clone(), &relay)?;
        let next_media = build_media_http_client(&relay)?;
        self.relay = relay;
        self.http = next_http;
        self.media_http = next_media;
        Ok(())
    }

    pub fn set_zpw_sek(&mut self, sek: String) {
        let trimmed = sek.trim().to_string();
        if trimmed.is_empty() {
            return;
        }
        seed_zpw_sek_cookies(&self.jar, &trimmed);
        self.zpw_sek = Some(trimmed);
    }

    pub fn set_zpw_enk(&mut self, zpw_enk: &str) {
        let key = crypto::parse_secret_key(zpw_enk);
        if key.len() == 16 || key.len() == 32 {
            self.secret_key = Some(key);
        }
    }

    pub fn common_params(&self) -> String {
        format!("zpw_ver={ZPW_VER}&zpw_type={ZPW_TYPE}")
    }

    pub fn session_key_bytes(&self) -> &[u8] {
        self.secret_key.as_deref().unwrap_or(&[])
    }

    pub fn effective_zpw_sek(&self) -> Option<String> {
        if let Some(sek) = self.zpw_sek.as_deref().filter(|s| !s.is_empty() && *s != "EXPIRED") {
            return Some(sek.to_string());
        }
        for raw_url in [
            "https://qr-id.zaloapp.com",
            "https://wpa.zaloapp.com",
            "https://chat.zalo.me",
            "https://wpa.chat.zalo.me",
        ] {
            let Ok(url) = reqwest::Url::parse(raw_url) else {
                continue;
            };
            let Some(val) = self.jar.cookies(&url) else {
                continue;
            };
            let Ok(cookie_str) = val.to_str() else {
                continue;
            };
            for part in cookie_str.split(';') {
                if let Some(token) = part.trim().strip_prefix("zpw_sek=") {
                    let clean = token.trim();
                    if !clean.is_empty() && clean != "EXPIRED" {
                        return Some(clean.to_string());
                    }
                }
            }
        }
        None
    }

    pub fn is_authenticated(&self) -> bool {
        self.zpw_sek.is_some() && self.secret_key.as_ref().is_some_and(|k| !k.is_empty())
    }

    pub fn sharefile_limits(&self) -> ShareFileLimits {
        self.sharefile_limits.normalized()
    }

    pub fn clone_shallow(&self) -> Self {
        Self {
            imei: self.imei.clone(),
            computer_name: self.computer_name.clone(),
            first_launch_time: self.first_launch_time,
            zpw_sek: self.zpw_sek.clone(),
            secret_key: self.secret_key.clone(),
            domains: self.domains.clone(),
            profile: self.profile.clone(),
            sharefile_limits: self.sharefile_limits.clone(),
            relay: self.relay.clone(),
            jar: self.jar.clone(),
            http: self.http.clone(),
            media_http: self.media_http.clone(),
        }
    }

    pub fn encoded_params(&self, v: &Value) -> Result<String> {
        self.encoded_raw_params(&v.to_string())
    }

    pub fn encoded_raw_params(&self, raw: &str) -> Result<String> {
        let key = self
            .secret_key
            .as_ref()
            .filter(|k| !k.is_empty())
            .ok_or_else(|| anyhow::anyhow!("Phiên chưa có secret key (zpw_enk)"))?;
        let b64 = crypto::encode_aes(key, raw)?;
        Ok(urlencode(&b64))
    }

    pub fn plain_params(v: &Value) -> String {
        format!("params={}", urlencode(&v.to_string()))
    }

    pub fn apply_server_info(&mut self, data: &Value) {
        if let Some(urls) = data.get("zpw_chts_new").map(all_urls) {
            if let Some(first) = urls.into_iter().next() {
                self.domains.lp_chat = first;
            }
        }
        if let Some(urls) = data.get("zpw_ctrs_new").map(all_urls) {
            if let Some(first) = urls.into_iter().next() {
                self.domains.lp_control = first;
            }
        }
        if let Some(arr) = data.get("zpw_ws").and_then(Value::as_array) {
            let list: Vec<String> = arr
                .iter()
                .filter_map(Value::as_str)
                .map(|s| s.trim().trim_end_matches('/').to_string())
                .filter(|s| is_allowed_zalo_ws_url(s))
                .collect();
            if !list.is_empty() {
                self.domains.ws = list;
            }
        }
        if let Some(map) = data
            .get("zpw_service_map_v3")
            .or_else(|| data.get("zpw_service_map_new"))
        {
            self.domains.apply_service_map(map);
        }
        self.domains.sanitize();
        self.sharefile_limits.apply_from_server_json(data);
    }

    pub fn apply_login_config(&mut self, data: &Value) {
        if let Some(enk) = data.get("zpw_enk").and_then(Value::as_str) {
            self.set_zpw_enk(enk);
        }
        if let Some(sek) = data
            .get("zpw_sek")
            .or_else(|| data.get("account").and_then(|a| a.get("zpw_sek")))
            .and_then(Value::as_str)
        {
            let clean_sek = sek.trim();
            if !clean_sek.is_empty() && clean_sek != "EXPIRED" {
                self.set_zpw_sek(clean_sek.to_string());
            }
        }
        let uid_val = data
            .get("uid")
            .or_else(|| data.get("userId"))
            .or_else(|| {
                data.get("account")
                    .and_then(|a| a.get("userId").or_else(|| a.get("uid")))
            })
            .or_else(|| {
                data.get("profile")
                    .and_then(|p| p.get("userId").or_else(|| p.get("uid")))
            })
            .or_else(|| {
                data.get("info")
                    .and_then(|i| i.get("uid").or_else(|| i.get("userId")))
            });
        if let Some(uid) = value_as_nonempty_str(uid_val) {
            self.profile.uid = uid;
        }
        let direct_name_val = data
            .get("account")
            .and_then(|a| {
                a.get("display_name")
                    .or_else(|| a.get("displayName"))
                    .or_else(|| a.get("zaloName"))
            })
            .or_else(|| data.get("display_name"))
            .or_else(|| data.get("displayName"))
            .or_else(|| data.get("zalo_name"))
            .or_else(|| {
                data.get("profile")
                    .and_then(|p| p.get("displayName").or_else(|| p.get("zaloName")))
            });
        let resolved_name = value_as_nonempty_str(direct_name_val).or_else(|| {
            ["setttings", "settings"].into_iter().find_map(|key| {
                let st = data.get(key).and_then(parse_json_object_or_str)?;
                value_as_nonempty_str(st.get("profile").and_then(|p| p.get("name")))
            })
        });
        if let Some(name) = resolved_name {
            self.profile.display_name = name;
        }
        let avatar_val = data
            .get("avatar")
            .or_else(|| data.get("account").and_then(|a| a.get("avatar")));
        if let Some(avatar) = value_as_nonempty_str(avatar_val) {
            self.profile.avatar = crate::chat::parser::normalize_avatar_url(&avatar);
        }
        if let Some(send2me) = value_as_nonempty_str(data.get("send2me_id")) {
            self.profile.send2me_id = send2me;
        }
        self.apply_server_info(data);
        self.domains.heal_from_verified();
    }

    pub fn save_to_file(&self, path: &Path) -> Result<()> {
        let sealed_sek = match &self.zpw_sek {
            Some(sek) => dpapi::protect_secret(sek)?,
            None => String::new(),
        };
        let sealed_key = match &self.secret_key {
            Some(k) => dpapi::protect_secret(&B64.encode(k))?,
            None => String::new(),
        };
        let saved = SavedSession {
            imei: self.imei.clone(),
            computer_name: self.computer_name.clone(),
            first_launch_time: self.first_launch_time,
            sealed_zpw_sek: sealed_sek,
            sealed_secret_key: sealed_key,
            domains: self.domains.clone(),
            profile: self.profile.clone(),
            sharefile_limits: self.sharefile_limits.normalized(),
        };
        let json = serde_json::to_string_pretty(&saved)?;
        data_dir::write_private_atomic(path, json.as_bytes())
    }

    pub fn load_from_file(path: &Path) -> Result<Self> {
        Self::load_from_file_with_relay(path, RelayConfig::default())
    }

    pub fn load_from_file_with_relay(path: &Path, relay: RelayConfig) -> Result<Self> {
        let text = std::fs::read_to_string(path)
            .with_context(|| format!("Không đọc được {}", path.display()))?;
        let saved: SavedSession = serde_json::from_str(&text)
            .context("Định dạng session.json không hợp lệ")?;

        let jar = Arc::new(Jar::default());
        let http = build_http_client(jar.clone(), &relay)?;
        let media_http = build_media_http_client(&relay)?;
        let mut domains = saved.domains;
        domains.heal_from_verified();

        let zpw_sek = if saved.sealed_zpw_sek.is_empty() {
            None
        } else {
            let s = dpapi::unprotect_secret(&saved.sealed_zpw_sek)?;
            if s.is_empty() {
                None
            } else {
                seed_zpw_sek_cookies(&jar, &s);
                Some(s)
            }
        };

        let secret_key = if saved.sealed_secret_key.is_empty() {
            None
        } else {
            let b64 = dpapi::unprotect_secret(&saved.sealed_secret_key)?;
            if b64.is_empty() {
                None
            } else {
                Some(B64.decode(b64.trim())?)
            }
        };

        let mut profile = saved.profile;
        profile.avatar = crate::chat::parser::normalize_avatar_url(&profile.avatar);

        Ok(Self {
            imei: saved.imei,
            computer_name: saved.computer_name,
            first_launch_time: saved.first_launch_time,
            zpw_sek,
            secret_key,
            domains,
            profile,
            sharefile_limits: saved.sharefile_limits.normalized(),
            relay,
            jar,
            http,
            media_http,
        })
    }

    /// Perform an authenticated GET with `ParamCipher v2` + `signkey`, distinguishing
    /// genuine session expiration (`600` / `-102`) from transient network/HTTP errors.
    pub async fn get_encrypted(
        &self,
        base_url: &str,
        endpoint_path: &str,
        tag: &str,
        payload: &Value,
    ) -> Result<Value, SessionError> {
        let cipher = ParamCipher::new(ZPW_TYPE, &self.imei, self.first_launch_time)
            .map_err(|e| SessionError::Protocol {
                code: -1,
                message: e.to_string(),
            })?;
        let body = cipher
            .build_body(ZPW_TYPE, ZPW_VER, payload, tag)
            .map_err(|e| SessionError::Protocol {
                code: -1,
                message: e.to_string(),
            })?;

        let mut pairs = Vec::new();
        if let Some(obj) = body.as_object() {
            for (k, v) in obj {
                let s = match v {
                    Value::String(st) => st.clone(),
                    other => other.to_string(),
                };
                pairs.push(format!("{k}={}", urlencode(&s)));
            }
        }
        pairs.sort();
        let url = format!("{base_url}{endpoint_path}?{}", pairs.join("&"));
        if !is_allowed_zalo_http_url(&url) {
            return Err(SessionError::Protocol {
                code: -1,
                message: "Từ chối gửi yêu cầu tới host không hợp lệ".into(),
            });
        }

        let parsed = reqwest::Url::parse(&url).map_err(|e| SessionError::Protocol {
            code: -1,
            message: format!("URL không hợp lệ: {e}"),
        })?;
        let resp = self
            .attach_zalo_auth_headers(self.http.get(parsed.clone()), &parsed)
            .send()
            .await
            .map_err(|e| SessionError::Network(e.to_string()))?;
        if let Some(date_hdr) = resp.headers().get(DATE).and_then(|v| v.to_str().ok()) {
            observe_http_date_header(date_hdr);
        }
        let status = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| SessionError::Network(e.to_string()))?;

        if status != 200 {
            return Err(SessionError::Http {
                status,
                body: truncate(&text, 200),
            });
        }
        let v: Value = serde_json::from_str(&text).map_err(|e| SessionError::Protocol {
            code: -1,
            message: format!("Invalid JSON: {e}"),
        })?;
        let code = v.get("error_code").and_then(Value::as_i64).unwrap_or(0);
        if is_session_expired_code(code) {
            return Err(SessionError::Expired { code });
        }
        if code != 0 {
            let msg = v
                .get("error_message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            return Err(SessionError::Protocol { code, message: msg });
        }
        Ok(v)
    }

    pub async fn get_json(&self, url: &str) -> Result<Value> {
        self.send_raw_with_timeout(Method::GET, url, None, None).await
    }

    pub async fn get_json_with_timeout(
        &self,
        url: &str,
        timeout: std::time::Duration,
    ) -> Result<Value> {
        self.send_raw_with_timeout(Method::GET, url, None, Some(timeout))
            .await
    }

    pub async fn post_form(&self, url: &str, body: String) -> Result<Value> {
        self.send_raw_with_timeout(Method::POST, url, Some(body), None)
            .await
    }

    /// HTTP POST with an empty body (`Content-Length: 0`) and no `Content-Type: form` header,
    /// used by endpoints such as `/api/conv/autodelete/updateConvers` that carry AES `params` in
    /// the URL query string.
    pub async fn post_empty(&self, url: &str) -> Result<Value> {
        self.send_raw_with_timeout(Method::POST, url, None, None)
            .await
    }

    /// Idempotent form POST (e.g. `photo_original/send` / `asyncfile/msg` carrying a `clientId`
    /// deduplication key) that retries transient keep-alive EOF / connection resets / 5xx errors.
    pub async fn post_form_idempotent(&self, url: &str, body: String) -> Result<Value> {
        self.post_form_idempotent_with_close(url, body, false).await
    }

    /// Idempotent form POST that optionally sends `Connection: close` to bypass potentially stale
    /// pooled Wi-Fi/NAT keep-alive sockets on retry attempts.
    pub async fn post_form_idempotent_with_close(
        &self,
        url: &str,
        body: String,
        close_connection: bool,
    ) -> Result<Value> {
        self.post_form_idempotent_with_validator(
            url,
            body,
            close_connection,
            is_allowed_zalo_http_url,
        )
        .await
    }

    async fn post_form_idempotent_with_validator<F>(
        &self,
        url: &str,
        body: String,
        close_connection: bool,
        validate_url: F,
    ) -> Result<Value>
    where
        F: Fn(&str) -> bool,
    {
        if !validate_url(url) {
            return Err(SessionError::Protocol {
                code: -1,
                message: "Từ chối gửi cookie/yêu cầu tới host không hợp lệ".into(),
            }
            .into());
        }
        let parsed = reqwest::Url::parse(url).map_err(|e| SessionError::Protocol {
            code: -1,
            message: format!("URL không hợp lệ: {e}"),
        })?;
        const RETRY_DELAYS_MS: [Option<u64>; 3] = [Some(250), Some(600), None];
        for (attempt_idx, retry_delay_ms) in RETRY_DELAYS_MS.into_iter().enumerate() {
            let mut req = self
                .attach_zalo_auth_headers(self.http.post(parsed.clone()), &parsed)
                .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(body.clone());
            if close_connection || attempt_idx > 0 {
                req = req.header(CONNECTION, "close");
            }
            match req.send().await {
                Ok(resp) => match Self::decode_http_response(resp).await {
                    Ok(v) => return Ok(v),
                    Err(err) => {
                        if let Some(delay_ms) = retry_delay_ms {
                            if is_retryable_decoded_error(&err) {
                                tokio::time::sleep(std::time::Duration::from_millis(delay_ms))
                                    .await;
                                continue;
                            }
                        }
                        return Err(err);
                    }
                },
                Err(e) => {
                    if let Some(delay_ms) = retry_delay_ms {
                        if should_retry_media_send_error(&self.relay, &e) {
                            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                            continue;
                        }
                    }
                    return Err(if e.is_timeout() {
                        SessionError::Network(format!("timeout: {e}")).into()
                    } else {
                        SessionError::Network(e.to_string()).into()
                    });
                }
            }
        }
        unreachable!("retry loop always returns")
    }

    pub async fn post_multipart(
        &self,
        url: &str,
        field_name: &str,
        file_name: &str,
        mime: &str,
        bytes: &[u8],
    ) -> Result<Value> {
        self.post_multipart_with_options(url, field_name, file_name, mime, bytes, 0, false)
            .await
    }

    /// Multipart upload POST with optional Zalo PC `nretry` header (`UploadFileManager::__incRetryHeaders`)
    /// and `Connection: close` socket isolation for Wi-Fi / transient retry recovery.
    #[allow(clippy::too_many_arguments)]
    pub async fn post_multipart_with_options(
        &self,
        url: &str,
        field_name: &str,
        file_name: &str,
        mime: &str,
        bytes: &[u8],
        nretry: u32,
        close_connection: bool,
    ) -> Result<Value> {
        self.post_multipart_with_validator_and_options(
            url,
            field_name,
            file_name,
            mime,
            bytes,
            nretry,
            close_connection,
            is_allowed_zalo_http_url,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn post_multipart_with_validator_and_options<F>(
        &self,
        url: &str,
        field_name: &str,
        file_name: &str,
        mime: &str,
        bytes: &[u8],
        nretry: u32,
        close_connection: bool,
        validate_url: F,
    ) -> Result<Value>
    where
        F: Fn(&str) -> bool,
    {
        if !validate_url(url) {
            return Err(SessionError::Protocol {
                code: -1,
                message: "Từ chối upload tới host không hợp lệ".into(),
            }
            .into());
        }
        let parsed = reqwest::Url::parse(url).map_err(|e| SessionError::Protocol {
            code: -1,
            message: format!("URL không hợp lệ: {e}"),
        })?;
        const RETRY_DELAYS_MS: [Option<u64>; 3] = [Some(250), Some(600), None];
        const UPLOAD_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(90);

        for (attempt_idx, retry_delay_ms) in RETRY_DELAYS_MS.into_iter().enumerate() {
            let part = Part::bytes(bytes.to_vec())
                .file_name(file_name.to_string())
                .mime_str(mime)
                .context("Invalid MIME type")?;
            let form = Form::new().part(field_name.to_string(), part);
            let mut req = self
                .attach_zalo_auth_headers(self.http.post(parsed.clone()).multipart(form), &parsed)
                .timeout(UPLOAD_TIMEOUT);
            let effective_nretry = nretry.saturating_add(attempt_idx as u32);
            if effective_nretry > 0 {
                req = req.header("nretry", effective_nretry.to_string());
            }
            if close_connection || attempt_idx > 0 {
                req = req.header(CONNECTION, "close");
            }
            match req.send().await {
                Ok(resp) => match Self::decode_http_response(resp).await {
                    Ok(v) => return Ok(v),
                    Err(err) => {
                        if let Some(delay_ms) = retry_delay_ms {
                            if is_retryable_decoded_error(&err) {
                                tokio::time::sleep(std::time::Duration::from_millis(delay_ms))
                                    .await;
                                continue;
                            }
                        }
                        return Err(err);
                    }
                },
                Err(e) => {
                    if let Some(delay_ms) = retry_delay_ms {
                        if should_retry_upload_send_error(&self.relay, &e) {
                            tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                            continue;
                        }
                    }
                    return Err(if e.is_timeout() {
                        SessionError::Network(format!("timeout: {e}")).into()
                    } else {
                        SessionError::Network(e.to_string()).into()
                    });
                }
            }
        }
        unreachable!("retry loop always returns")
    }

    pub async fn get_endpoint(&self, endpoint: &str, path_and_query: &str) -> Result<Value> {
        let candidates = self.domains.candidates(endpoint);
        let mut last_err: Option<anyhow::Error> = None;
        for host in candidates {
            let url = format!("{}{}", host.trim_end_matches('/'), path_and_query);
            match self.get_json(&url).await {
                Ok(v) => return Ok(v),
                Err(e) => {
                    if let Some(SessionError::Expired { .. }) = e.downcast_ref::<SessionError>() {
                        return Err(e);
                    }
                    last_err = Some(e);
                }
            }
        }
        Err(last_err.unwrap_or_else(|| anyhow::anyhow!("Không có host khả dụng cho {endpoint}")))
    }

    fn attach_zalo_auth_headers(
        &self,
        mut req: reqwest::RequestBuilder,
        parsed: &reqwest::Url,
    ) -> reqwest::RequestBuilder {
        if let Some(sek) = self.effective_zpw_sek() {
            if let Ok(hv) = HeaderValue::from_str(&sek) {
                req = req.header("zpw_sek", hv);
            }
            let existing = self
                .jar
                .cookies(parsed)
                .and_then(|v| v.to_str().ok().map(str::to_string))
                .unwrap_or_default();
            let jar_has_sek = existing.contains("zpw_sek=");
            let jar_has_zlang = existing.contains("_zlang=");
            if !jar_has_sek {
                req = req.header(COOKIE, format!("zpw_sek={sek}; _zlang=vi"));
            } else if !jar_has_zlang {
                self.jar.add_cookie_str("_zlang=vi; Path=/", parsed);
            }
        }
        req
    }

    async fn send_raw_with_timeout(
        &self,
        method: Method,
        url: &str,
        form_body: Option<String>,
        timeout_override: Option<std::time::Duration>,
    ) -> Result<Value> {
        if !is_allowed_zalo_http_url(url) {
            return Err(SessionError::Protocol {
                code: -1,
                message: "Từ chối gửi cookie/yêu cầu tới host không hợp lệ".into(),
            }
            .into());
        }
        let parsed = reqwest::Url::parse(url).map_err(|e| SessionError::Protocol {
            code: -1,
            message: format!("URL không hợp lệ: {e}"),
        })?;
        let is_post = method == Method::POST;
        let mut req =
            self.attach_zalo_auth_headers(self.http.request(method, parsed.clone()), &parsed);
        if let Some(timeout) = timeout_override {
            req = req.timeout(timeout);
        }
        if let Some(body) = form_body {
            req = req
                .header(CONTENT_TYPE, "application/x-www-form-urlencoded")
                .body(body);
        } else if is_post {
            req = req.header(reqwest::header::CONTENT_LENGTH, "0");
        }
        let resp = req.send().await.map_err(|e| {
            if e.is_timeout() {
                SessionError::Network(format!("timeout: {e}"))
            } else {
                SessionError::Network(e.to_string())
            }
        })?;
        Self::decode_http_response(resp).await
    }

    pub(crate) fn decode_http_body(status: u16, text: &str) -> Result<Value> {
        if status != 200 {
            return Err(SessionError::Http {
                status,
                body: truncate(text, 200),
            }
            .into());
        }
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return Ok(serde_json::json!({ "error_code": 0, "data": Value::Null }));
        }
        let v: Value = match serde_json::from_str(trimmed) {
            Ok(val) => val,
            Err(e) => {
                let looks_like_b64 = trimmed.len() >= 16
                    && trimmed.len().is_multiple_of(4)
                    && trimmed
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'+' | b'/' | b'='))
                    && B64.decode(trimmed).is_ok();
                if looks_like_b64 {
                    serde_json::json!({ "error_code": 0, "data": trimmed })
                } else {
                    return Err(SessionError::Protocol {
                        code: -1,
                        message: format!("Invalid JSON: {e}"),
                    }
                    .into());
                }
            }
        };
        let code = v.get("error_code").and_then(Value::as_i64).unwrap_or(0);
        if is_session_expired_code(code) {
            return Err(SessionError::Expired { code }.into());
        }
        Ok(v)
    }

    async fn decode_http_response(resp: reqwest::Response) -> Result<Value> {
        if let Some(date_hdr) = resp.headers().get(DATE).and_then(|v| v.to_str().ok()) {
            observe_http_date_header(date_hdr);
        }
        let status = resp.status().as_u16();
        let text = resp
            .text()
            .await
            .map_err(|e| SessionError::Network(e.to_string()))?;
        Self::decode_http_body(status, &text)
    }

    /// Verify with Zalo's `/api/social/profile/me-v2` whether the stored `zpw_sek` and `secret_key`
    /// are still accepted by the server. Network/timeout errors map to `Unreachable` so offline
    /// browsing of local history remains available.
    pub async fn check_session_status(&self) -> SessionStatus {
        self.check_session_inner().await.0
    }

    /// Verify session via `/api/social/profile/me-v2` and refresh `self.profile`
    /// (`uid`, `display_name`, `avatar`) so `my_uid` is guaranteed accurate.
    pub async fn verify_and_refresh_profile(&mut self) -> SessionStatus {
        let (status, profile_node) = self.check_session_inner().await;
        if status == SessionStatus::Valid {
            if let Some(node) = profile_node {
                let data = node.get("data").unwrap_or(&node);
                let p = data.get("profile").unwrap_or(data);
                if let Some(uid) = value_as_nonempty_str(
                    p.get("userId")
                        .or_else(|| p.get("uid"))
                        .or_else(|| data.get("userId"))
                        .or_else(|| data.get("uid")),
                ) {
                    self.profile.uid = uid;
                }
                if let Some(name) = value_as_nonempty_str(
                    p.get("displayName")
                        .or_else(|| p.get("zaloName"))
                        .or_else(|| p.get("display_name")),
                ) {
                    self.profile.display_name = name;
                }
                if let Some(avt) = value_as_nonempty_str(p.get("avatar").or_else(|| p.get("avt")))
                {
                    self.profile.avatar = crate::chat::parser::normalize_avatar_url(&avt);
                }
            }
        }
        status
    }

    async fn check_session_inner(&self) -> (SessionStatus, Option<Value>) {
        if !self.is_authenticated() || self.effective_zpw_sek().is_none() {
            return (SessionStatus::Expired { code: 102 }, None);
        }
        let body = serde_json::json!({
            "avatar_size": 160,
            "imei": self.imei,
        });
        let Ok(enc) = self.encoded_params(&body) else {
            return (SessionStatus::Expired { code: 102 }, None);
        };
        let profile_host = if is_allowed_zalo_http_url(&self.domains.profile) {
            self.domains.profile.trim_end_matches('/')
        } else {
            endpoints::service("profile").unwrap_or("https://tt-profile-wpa.chat.zalo.me")
        };
        let url = format!(
            "{profile_host}/api/social/profile/me-v2?{}&params={enc}&os=8",
            self.common_params()
        );
        let resp = match tokio::time::timeout(std::time::Duration::from_secs(6), self.get_json(&url)).await {
            Ok(Ok(v)) => v,
            Ok(Err(e)) => {
                if let Some(SessionError::Expired { code }) = e.downcast_ref::<SessionError>() {
                    return (SessionStatus::Expired { code: *code }, None);
                }
                return (SessionStatus::Unreachable, None);
            }
            Err(_) => return (SessionStatus::Unreachable, None),
        };
        let Ok(dec) = self.maybe_decrypt_strict(resp, Some(self.session_key_bytes())) else {
            return (SessionStatus::Unreachable, None);
        };
        match dec.get("error_code").and_then(Value::as_i64) {
            Some(0) => (SessionStatus::Valid, Some(dec)),
            Some(code) if is_session_expired_code(code) => (SessionStatus::Expired { code }, None),
            _ => (SessionStatus::Unreachable, None),
        }
    }

    pub fn maybe_decrypt(&self, v: Value, key: &[u8]) -> Value {
        let Some(data_b64) = v.get("data").and_then(Value::as_str) else {
            return v;
        };
        let trimmed = data_b64.trim();
        if trimmed.is_empty() || trimmed.starts_with('{') || trimmed.starts_with('[') || key.is_empty() {
            return v;
        }
        let outer_code = v.get("error_code").and_then(Value::as_i64).unwrap_or(0);
        match crypto::decode_aes(key, trimmed) {
            Ok(plain) => match serde_json::from_str::<Value>(&plain) {
                Ok(parsed) => parsed,
                Err(err) => {
                    if outer_code == 0 {
                        eprintln!(
                            "[litechat][crypto] maybe_decrypt JSON parse failed (plain_len={}): {err}",
                            plain.len()
                        );
                    }
                    v
                }
            },
            Err(err) => {
                if outer_code == 0 && looks_like_encrypted_data_b64(trimmed) {
                    eprintln!(
                        "[litechat][crypto] maybe_decrypt AES failed (key_len={}, data_len={}): {err}",
                        key.len(),
                        trimmed.len()
                    );
                }
                v
            }
        }
    }

    /// Strict variant of [`Self::maybe_decrypt`] that refuses to silently mask undecryptable
    /// AES ciphertext as `error_code: 0`. If `key` is `None`, uses `self.session_key_bytes()`.
    pub fn maybe_decrypt_strict(&self, v: Value, key: Option<&[u8]>) -> Result<Value> {
        let Some(data_b64) = v.get("data").and_then(Value::as_str) else {
            return Ok(v);
        };
        let trimmed = data_b64.trim();
        if trimmed.is_empty() || trimmed.starts_with('{') || trimmed.starts_with('[') {
            return Ok(v);
        }
        let outer_code = v.get("error_code").and_then(Value::as_i64).unwrap_or(0);
        let looks_encrypted = looks_like_encrypted_data_b64(trimmed);
        let effective_key = key.unwrap_or_else(|| self.session_key_bytes());
        if effective_key.is_empty() {
            if outer_code == 0 && looks_encrypted {
                return Err(SessionError::Protocol {
                    code: -1,
                    message: "Không giải mã được phản hồi máy chủ".into(),
                }
                .into());
            }
            return Ok(v);
        }
        match crypto::decode_aes(effective_key, trimmed) {
            Ok(plain) => match serde_json::from_str::<Value>(&plain) {
                Ok(parsed) => Ok(parsed),
                Err(_) if outer_code == 0 => Err(SessionError::Protocol {
                    code: -1,
                    message: "Không giải mã được phản hồi máy chủ".into(),
                }
                .into()),
                Err(_) => Ok(v),
            },
            Err(_) if outer_code == 0 && looks_encrypted => Err(SessionError::Protocol {
                code: -1,
                message: "Không giải mã được phản hồi máy chủ".into(),
            }
            .into()),
            Err(_) => Ok(v),
        }
    }

    pub async fn download_media_bytes(&self, url: &str, max_bytes: usize) -> Result<(Vec<u8>, String)> {
        let media = self.download_media_with_meta(url, max_bytes).await?;
        Ok((media.bytes, media.mime))
    }

    /// Download raw bytes from an allowed Zalo/VNG media CDN URL without cookies
    /// (used by Phone-to-PC Sync V2 encrypted batch chunks).
    pub async fn download_media_bytes_unauthenticated(
        &self,
        url: &str,
        timeout: std::time::Duration,
        max_bytes: usize,
    ) -> Result<Vec<u8>> {
        let mut resp = tokio::time::timeout(timeout, self.send_media_get(url))
            .await
            .map_err(|_| anyhow::anyhow!("Tải gói đồng bộ quá thời gian chờ"))??;
        let status = resp.status();
        if !status.is_success() {
            anyhow::bail!("Tải gói đồng bộ thất bại (HTTP {})", status.as_u16());
        }
        let mut out = Vec::new();
        while let Some(chunk) = tokio::time::timeout(timeout, resp.chunk())
            .await
            .map_err(|_| anyhow::anyhow!("Đọc gói đồng bộ quá thời gian chờ"))??
        {
            if out.len().saturating_add(chunk.len()) > max_bytes {
                anyhow::bail!("Gói đồng bộ vượt quá giới hạn an toàn ({max_bytes} byte)");
            }
            out.extend_from_slice(&chunk);
        }
        Ok(out)
    }

    pub async fn download_media_with_meta(
        &self,
        url: &str,
        max_bytes: usize,
    ) -> Result<DownloadedMedia> {
        self.download_media_with_meta_progress(url, max_bytes, |_, _| {})
            .await
    }

    async fn send_media_get(&self, url: &str) -> Result<reqwest::Response> {
        self.send_media_get_with_validator_and_range(url, normalize_allowed_media_url, None, None)
            .await
    }

    pub(crate) async fn send_media_get_with_range(
        &self,
        url: &str,
        range: Option<(u64, Option<u64>)>,
        if_range: Option<&str>,
    ) -> Result<reqwest::Response> {
        self.send_media_get_with_validator_and_range(
            url,
            normalize_allowed_media_url,
            range,
            if_range,
        )
        .await
    }

    async fn send_media_get_with_validator<F>(
        &self,
        url: &str,
        validate_url: F,
    ) -> Result<reqwest::Response>
    where
        F: Fn(&str) -> std::result::Result<reqwest::Url, String>,
    {
        self.send_media_get_with_validator_and_range(url, validate_url, None, None)
            .await
    }

    async fn send_media_get_with_validator_and_range<F>(
        &self,
        url: &str,
        validate_url: F,
        range: Option<(u64, Option<u64>)>,
        if_range: Option<&str>,
    ) -> Result<reqwest::Response>
    where
        F: Fn(&str) -> std::result::Result<reqwest::Url, String>,
    {
        let mut current_url = match validate_url(url) {
            Ok(u) => u,
            Err(origin) => {
                eprintln!("[litechat][media] blocked untrusted media URL: {origin}");
                return Err(MediaDownloadError::UntrustedUrl { origin }.into());
            }
        };

        let range_header = range.map(|(start, end_opt)| match end_opt {
            Some(end) => format!("bytes={start}-{end}"),
            None => format!("bytes={start}-"),
        });
        let if_range_clean = if_range.map(str::trim).filter(|s| !s.is_empty());

        const MAX_MANUAL_REDIRECT_HOPS: usize = 5;
        let mut hops = 0usize;
        loop {
            let mut retried = false;
            let r = loop {
                let mut req = self
                    .media_http
                    .get(current_url.clone())
                    .header(REFERER, "https://chat.zalo.me/")
                    .header(ORIGIN, "https://chat.zalo.me")
                    .header(reqwest::header::ACCEPT, "*/*");
                if Self::is_first_party_zalo_cookie_host(&current_url) {
                    if let Some(sek) = self.effective_zpw_sek() {
                        req = req.header(COOKIE, format!("zpw_sek={sek}; _zlang=vi"));
                    }
                }
                if let Some(ref range_val) = range_header {
                    req = req.header(reqwest::header::RANGE, range_val.as_str());
                    if let Some(ir) = if_range_clean {
                        req = req.header(reqwest::header::IF_RANGE, ir);
                    }
                }
                match req.send().await {
                    Ok(resp) => break resp,
                    Err(e) => {
                        if !retried && should_retry_media_send_error(&self.relay, &e) {
                            retried = true;
                            tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                            continue;
                        }
                        return Err(SessionError::Network(format_media_network_error(
                            &current_url,
                            &self.relay,
                            &e,
                        ))
                        .into());
                    }
                }
            };

            if r.status().is_redirection() {
                let Some(loc) = r
                    .headers()
                    .get(reqwest::header::LOCATION)
                    .and_then(Self::decode_redirect_location_header)
                else {
                    return Ok(r);
                };
                let resolved_raw = match r.url().join(loc.trim()) {
                    Ok(u) => u.to_string(),
                    Err(_) => loc,
                };
                if hops >= MAX_MANUAL_REDIRECT_HOPS {
                    let target_origin = reqwest::Url::parse(&resolved_raw)
                        .map(|u| sanitize_url_origin_for_log(&u))
                        .unwrap_or_else(|_| "URL chuyển hướng không hợp lệ".to_string());
                    eprintln!("[litechat][media] too many redirects -> {target_origin}");
                    anyhow::bail!("Tải tệp thất bại: quá nhiều chuyển hướng ({target_origin})");
                }
                match validate_url(&resolved_raw) {
                    Ok(next_url) => {
                        current_url = next_url;
                        hops += 1;
                        continue;
                    }
                    Err(origin) => {
                        eprintln!(
                            "[litechat][media] blocked redirect to untrusted URL: {origin}"
                        );
                        anyhow::bail!(
                            "Từ chối tải tệp từ URL chuyển hướng không nằm trong danh sách CDN tin cậy ({origin})"
                        );
                    }
                }
            }
            return Ok(r);
        }
    }

    fn is_first_party_zalo_cookie_host(url: &reqwest::Url) -> bool {
        let Some(host) = url.host_str().map(|h| h.to_ascii_lowercase()) else {
            return false;
        };
        host == "zalo.me"
            || host.ends_with(".zalo.me")
            || host == "zaloapp.com"
            || host.ends_with(".zaloapp.com")
            || host == "zalo.cloud"
            || host.ends_with(".zalo.cloud")
    }

    /// Decode an HTTP `Location` redirect header even when Zalo's file CDN emits raw UTF-8
    /// Vietnamese filename bytes (`>= 0x80`), which `HeaderValue::to_str()` rejects.
    pub(crate) fn decode_redirect_location_header(val: &HeaderValue) -> Option<String> {
        if let Ok(ascii) = val.to_str() {
            let trimmed = ascii.trim();
            return (!trimmed.is_empty()).then(|| trimmed.to_string());
        }
        let raw = val.as_bytes();
        let utf8 = std::str::from_utf8(raw).ok()?.trim();
        if utf8.is_empty() {
            return None;
        }
        let mut encoded = String::with_capacity(utf8.len() + 16);
        for &b in utf8.as_bytes() {
            if b <= 0x20 || b >= 0x7F || matches!(b, b'"' | b'<' | b'>' | b'`' | b'{' | b'}') {
                use std::fmt::Write as _;
                let _ = write!(encoded, "%{b:02X}");
            } else {
                encoded.push(b as char);
            }
        }
        Some(encoded)
    }

    pub async fn download_media_with_meta_progress<F>(
        &self,
        url: &str,
        max_bytes: usize,
        mut on_progress: F,
    ) -> Result<DownloadedMedia>
    where
        F: FnMut(u64, Option<u64>),
    {
        let mut resp = self.send_media_get(url).await?;

        let status = resp.status();
        if !status.is_success() {
            anyhow::bail!("Tải tệp thất bại (HTTP {})", status.as_u16());
        }
        let total_bytes = resp.content_length();
        if let Some(len) = total_bytes {
            if len as usize > max_bytes {
                anyhow::bail!("Kích thước tệp vượt quá giới hạn cho phép");
            }
        }

        let resp_url = resp.url().clone();
        let final_url = resp_url.to_string();
        let content_disposition_filename = resp
            .headers()
            .get(reqwest::header::CONTENT_DISPOSITION)
            .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
            .and_then(parse_content_disposition_filename);

        let mime = resp
            .headers()
            .get(reqwest::header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.split(';').next())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("application/octet-stream")
            .to_string();

        on_progress(0, total_bytes);
        let mut buf = Vec::new();
        let mut last_emit = std::time::Instant::now();
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            SessionError::Network(format_media_network_error(&resp_url, &self.relay, &e))
        })? {
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                anyhow::bail!("Kích thước tệp vượt quá giới hạn cho phép");
            }
            buf.extend_from_slice(&chunk);
            if last_emit.elapsed() >= std::time::Duration::from_millis(80) {
                on_progress(buf.len() as u64, total_bytes);
                last_emit = std::time::Instant::now();
            }
        }
        on_progress(buf.len() as u64, total_bytes.or(Some(buf.len() as u64)));
        Ok(DownloadedMedia {
            bytes: buf,
            mime,
            final_url,
            content_disposition_filename,
        })
    }

    /// Streams a remote media URL directly into `tmp_path` in O(1) RAM with NO per-file size cap,
    /// computing SHA-256 incrementally, rejecting SVG MIME types, and classifying HTTP 403/404/410
    /// as [`MediaDownloadError::CdnExpired`].
    pub async fn download_media_to_temp_file<F>(
        &self,
        url: &str,
        tmp_path: &Path,
        on_progress: F,
    ) -> Result<StreamedMediaMeta>
    where
        F: FnMut(u64, Option<u64>),
    {
        let resp = self.send_media_get(url).await?;
        stream_response_to_temp_file(resp, tmp_path, &self.relay, on_progress).await
    }

    pub async fn download_media_data_url(&self, url: &str, max_bytes: usize) -> Result<String> {
        let mut attempt = 0u8;
        let (bytes, mime) = loop {
            let (b, m) = self.download_media_bytes(url, max_bytes).await?;
            if b.is_empty() && attempt == 0 {
                attempt = 1;
                tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                continue;
            }
            break (b, m);
        };
        if bytes.is_empty() {
            anyhow::bail!("Máy chủ ảnh trả về dữ liệu rỗng (0 bytes)");
        }
        let ct = mime
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();
        if ct.contains("svg") {
            anyhow::bail!("Không hỗ trợ hiển thị tệp SVG qua data URL");
        }
        let sniffed = crate::media_vault::sniff_mime_from_bytes(&bytes);
        let is_heif_avif = bytes.len() >= 12
            && &bytes[4..8] == b"ftyp"
            && matches!(&bytes[8..12], b"avif" | b"avis" | b"heic" | b"heif" | b"mif1");
        if !sniffed.is_some_and(|m| m.starts_with("image/")) && !is_heif_avif {
            anyhow::bail!("Dữ liệu ảnh tải về không phải định dạng ảnh hợp lệ");
        }
        let final_mime = sniffed
            .map(str::to_string)
            .unwrap_or_else(|| infer_media_data_url_mime(url, &mime));
        Ok(format!("data:{final_mime};base64,{}", B64.encode(&bytes)))
    }

    /// Download a remote GIF/WebP image from an allowlisted Zalo or GIF CDN host without
    /// attaching Zalo auth cookies, enforcing `max_bytes` and animated/raster image magic bytes.
    pub async fn download_gif_bytes(&self, url: &str, max_bytes: usize) -> Result<(Vec<u8>, &'static str)> {
        let mut resp = self
            .send_media_get_with_validator(url, normalize_allowed_gif_url)
            .await?;
        let status = resp.status();
        if !status.is_success() {
            anyhow::bail!("Không tải được ảnh GIF (HTTP {})", status.as_u16());
        }
        let ct = resp
            .headers()
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("")
            .to_ascii_lowercase();
        if ct.contains("svg") {
            anyhow::bail!("Không hỗ trợ định dạng SVG cho GIF");
        }
        if let Some(cl) = resp.content_length() {
            if cl > max_bytes as u64 {
                anyhow::bail!("Ảnh GIF vượt quá giới hạn kích thước cho phép");
            }
        }
        let mut buf = Vec::new();
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            SessionError::Network(format_media_network_error(resp.url(), &self.relay, &e))
        })? {
            if buf.len().saturating_add(chunk.len()) > max_bytes {
                anyhow::bail!("Ảnh GIF vượt quá giới hạn kích thước cho phép");
            }
            buf.extend_from_slice(&chunk);
        }
        if buf.len() < 12 {
            anyhow::bail!("Dữ liệu ảnh GIF không hợp lệ hoặc trống");
        }
        let ext = if &buf[0..6] == b"GIF87a" || &buf[0..6] == b"GIF89a" {
            "gif"
        } else if &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
            "webp"
        } else {
            anyhow::bail!("Tệp tải về không phải ảnh động GIF/WebP hợp lệ");
        };
        Ok((buf, ext))
    }
}

#[derive(Debug, Clone)]
pub struct DownloadedMedia {
    pub bytes: Vec<u8>,
    pub mime: String,
    pub final_url: String,
    pub content_disposition_filename: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StreamedMediaMeta {
    pub mime: String,
    pub file_name: Option<String>,
    pub size_bytes: u64,
    pub sha256_hex: String,
    pub status_code: u16,
}

pub fn is_forbidden_svg_mime(mime: &str) -> bool {
    mime.split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
        .contains("svg")
}

fn is_valid_safe_mime(ct: &str) -> bool {
    let Some((kind, subtype)) = ct.split_once('/') else {
        return false;
    };
    if kind.is_empty() || subtype.is_empty() {
        return false;
    }
    let valid_part = |p: &str| {
        p.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'+' | b'_'))
    };
    if !valid_part(kind) || !valid_part(subtype) {
        return false;
    }
    if subtype.contains("svg") {
        return false;
    }
    true
}

pub fn infer_streamed_media_mime(
    url: &str,
    file_name: Option<&str>,
    content_type: &str,
) -> String {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if is_valid_safe_mime(&ct)
        && ct != "application/octet-stream"
        && ct != "binary/octet-stream"
    {
        return ct;
    }
    let hint = file_name
        .map(str::to_ascii_lowercase)
        .unwrap_or_else(|| {
            url.split(['?', '#'])
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
        });
    let from_ext = |s: &str| -> Option<&'static str> {
        if s.ends_with(".png") {
            Some("image/png")
        } else if s.ends_with(".jpg") || s.ends_with(".jpeg") {
            Some("image/jpeg")
        } else if s.ends_with(".webp") {
            Some("image/webp")
        } else if s.ends_with(".gif") {
            Some("image/gif")
        } else if s.ends_with(".bmp") {
            Some("image/bmp")
        } else if s.ends_with(".avif") {
            Some("image/avif")
        } else if s.ends_with(".mp4") || s.ends_with(".m4v") {
            Some("video/mp4")
        } else if s.ends_with(".webm") {
            Some("video/webm")
        } else if s.ends_with(".mov") {
            Some("video/quicktime")
        } else if s.ends_with(".mkv") {
            Some("video/x-matroska")
        } else if s.ends_with(".mp3") {
            Some("audio/mpeg")
        } else if s.ends_with(".aac") {
            Some("audio/aac")
        } else if s.ends_with(".m4a") {
            Some("audio/mp4")
        } else if s.ends_with(".ogg") || s.ends_with(".opus") {
            Some("audio/ogg")
        } else if s.ends_with(".wav") {
            Some("audio/wav")
        } else if s.ends_with(".pdf") {
            Some("application/pdf")
        } else if s.ends_with(".zip") {
            Some("application/zip")
        } else if s.ends_with(".txt") {
            Some("text/plain")
        } else {
            None
        }
    };
    if let Some(m) = from_ext(&hint) {
        return m.to_string();
    }
    if file_name.is_some() {
        let url_path = url
            .split(['?', '#'])
            .next()
            .unwrap_or("")
            .to_ascii_lowercase();
        if let Some(m) = from_ext(&url_path) {
            return m.to_string();
        }
    }
    "application/octet-stream".to_string()
}

pub(crate) async fn stream_response_to_temp_file<F>(
    mut resp: reqwest::Response,
    tmp_path: &Path,
    relay: &RelayConfig,
    mut on_progress: F,
) -> Result<StreamedMediaMeta>
where
    F: FnMut(u64, Option<u64>),
{
    let status_code = resp.status().as_u16();
    if matches!(status_code, 403 | 404 | 410) {
        return Err(MediaDownloadError::CdnExpired {
            status: status_code,
        }
        .into());
    }
    if !resp.status().is_success() {
        return Err(MediaDownloadError::HttpStatus {
            status: status_code,
        }
        .into());
    }

    let raw_ct = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    if is_forbidden_svg_mime(&raw_ct) {
        return Err(MediaDownloadError::ForbiddenSvg.into());
    }

    let file_name = resp
        .headers()
        .get(reqwest::header::CONTENT_DISPOSITION)
        .and_then(|v| std::str::from_utf8(v.as_bytes()).ok())
        .and_then(parse_content_disposition_filename);

    let resp_url = resp.url().clone();
    let mime = infer_streamed_media_mime(resp_url.as_str(), file_name.as_deref(), &raw_ct);
    if is_forbidden_svg_mime(&mime) {
        return Err(MediaDownloadError::ForbiddenSvg.into());
    }

    let total_bytes = resp.content_length();
    if let Some(parent) = tmp_path.parent() {
        data_dir::ensure_private_dir(parent)?;
    }

    let mut opts = tokio::fs::OpenOptions::new();
    opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        opts.mode(0o600);
    }
    let file = opts
        .open(tmp_path)
        .await
        .with_context(|| format!("Không tạo được tệp tạm {}", tmp_path.display()))?;
    let mut writer = tokio::io::BufWriter::with_capacity(64 * 1024, file);
    let mut hasher = Sha256::new();
    let mut written: u64 = 0;

    on_progress(0, total_bytes);
    let mut last_emit = std::time::Instant::now();

    let stream_res: Result<()> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            SessionError::Network(format_media_network_error(&resp_url, relay, &e))
        })? {
            hasher.update(&chunk);
            writer
                .write_all(&chunk)
                .await
                .with_context(|| format!("Không ghi được tệp tạm {}", tmp_path.display()))?;
            written = written.saturating_add(chunk.len() as u64);
            if last_emit.elapsed() >= std::time::Duration::from_millis(80) {
                on_progress(written, total_bytes);
                last_emit = std::time::Instant::now();
            }
        }
        writer
            .flush()
            .await
            .with_context(|| format!("Không đồng bộ được tệp tạm {}", tmp_path.display()))?;
        Ok(())
    }
    .await;

    drop(writer);
    if let Err(err) = stream_res {
        let _ = tokio::fs::remove_file(tmp_path).await;
        return Err(err);
    }

    on_progress(written, total_bytes.or(Some(written)));
    let digest = hasher.finalize();
    let sha256_hex = digest.iter().fold(String::with_capacity(64), |mut acc, b| {
        use std::fmt::Write;
        let _ = write!(acc, "{b:02x}");
        acc
    });

    Ok(StreamedMediaMeta {
        mime,
        file_name,
        size_bytes: written,
        sha256_hex,
        status_code,
    })
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let h1 = (bytes[i + 1] as char).to_digit(16);
            let h2 = (bytes[i + 2] as char).to_digit(16);
            if let (Some(hi), Some(lo)) = (h1, h2) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn clean_disposition_basename(raw: &str) -> Option<String> {
    let base = raw
        .trim()
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .trim();
    if base.is_empty() || base == "." || base == ".." {
        None
    } else {
        Some(base.to_string())
    }
}

fn split_header_params_respecting_quotes(s: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut start = 0usize;
    let mut in_quotes = false;
    let mut escaped = false;
    for (idx, &b) in bytes.iter().enumerate() {
        if escaped {
            escaped = false;
            continue;
        }
        if in_quotes && b == b'\\' {
            escaped = true;
            continue;
        }
        if b == b'"' {
            in_quotes = !in_quotes;
            continue;
        }
        if b == b';' && !in_quotes {
            out.push(&s[start..idx]);
            start = idx + 1;
        }
    }
    if start <= s.len() {
        out.push(&s[start..]);
    }
    out
}

pub fn parse_content_disposition_filename(header_val: &str) -> Option<String> {
    let mut ext_star: Option<String> = None;
    let mut plain: Option<String> = None;
    for part in split_header_params_respecting_quotes(header_val)
        .into_iter()
        .skip(1)
    {
        let Some((raw_key, raw_val)) = part.split_once('=') else {
            continue;
        };
        let key = raw_key.trim().to_ascii_lowercase();
        let val = raw_val.trim();
        if key == "filename*" {
            let unquoted = val.trim_matches('"').trim();
            let encoded = if let Some((_charset, after_first)) = unquoted.split_once('\'') {
                if let Some((_lang, value)) = after_first.split_once('\'') {
                    value
                } else {
                    unquoted
                }
            } else {
                unquoted
            };
            let decoded = percent_decode_utf8(encoded);
            if let Some(clean) = clean_disposition_basename(&decoded) {
                ext_star = Some(clean);
            }
        } else if key == "filename" && plain.is_none() {
            let unquoted = if val.starts_with('"') && val.ends_with('"') && val.len() >= 2 {
                val[1..val.len() - 1].replace("\\\"", "\"")
            } else {
                val.trim_matches('"').to_string()
            };
            if let Some(clean) = clean_disposition_basename(&unquoted) {
                plain = Some(clean);
            }
        }
    }
    ext_star.or(plain)
}

fn is_safe_media_data_url_mime(ct: &str) -> bool {
    let Some((kind, subtype)) = ct.split_once('/') else {
        return false;
    };
    if !matches!(kind, "image" | "audio" | "video") || subtype.is_empty() {
        return false;
    }
    if !subtype
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'+' | b'_'))
    {
        return false;
    }
    if subtype.contains("svg") || subtype.contains("xml") || subtype.contains("html") {
        return false;
    }
    true
}

pub fn infer_media_data_url_mime(url: &str, content_type: &str) -> String {
    let ct = content_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if is_safe_media_data_url_mime(&ct) {
        return ct;
    }
    let path = url
        .split(['?', '#'])
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if path.ends_with(".mp4") || path.ends_with(".m4v") {
        return "video/mp4".to_string();
    }
    if path.ends_with(".webm") {
        return "video/webm".to_string();
    }
    if path.ends_with(".mov") {
        return "video/quicktime".to_string();
    }
    if path.ends_with(".mp3") {
        return "audio/mpeg".to_string();
    }
    if path.ends_with(".aac") {
        return "audio/aac".to_string();
    }
    if path.ends_with(".m4a") {
        return "audio/mp4".to_string();
    }
    if path.ends_with(".ogg") || path.ends_with(".opus") {
        return "audio/ogg".to_string();
    }
    if path.ends_with(".wav") {
        return "audio/wav".to_string();
    }
    if path.ends_with(".jpg") || path.ends_with(".jpeg") {
        return "image/jpeg".to_string();
    }
    if path.ends_with(".webp") {
        return "image/webp".to_string();
    }
    if path.ends_with(".gif") {
        return "image/gif".to_string();
    }
    "image/png".to_string()
}

fn value_as_nonempty_str(v: Option<&Value>) -> Option<String> {
    match v {
        Some(Value::String(s)) if !s.trim().is_empty() => Some(s.trim().to_string()),
        Some(Value::Number(n)) => Some(n.to_string()),
        _ => None,
    }
}

fn looks_like_encrypted_data_b64(trimmed: &str) -> bool {
    trimmed.len() >= 16
        && trimmed.bytes().all(|b| {
            b.is_ascii_alphanumeric()
                || b.is_ascii_whitespace()
                || matches!(b, b'+' | b'/' | b'=' | b'-' | b'_' | b'%')
        })
        && crypto::decode_aes_base64_bytes(trimmed)
            .is_ok_and(|raw| raw.len() >= 16 && raw.len().is_multiple_of(16))
}

const ZALO_CLIENT_USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) ZaloPC/26.11.12 Chrome/122.0.0.0 Electron/29.0.0 Safari/537.36";

fn build_http_client(jar: Arc<Jar>, relay: &RelayConfig) -> Result<Client> {
    let mut headers = HeaderMap::new();
    headers.insert(ORIGIN, HeaderValue::from_static("https://chat.zalo.me"));
    headers.insert(REFERER, HeaderValue::from_static("https://chat.zalo.me/"));
    let redirect_policy = redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= 5 {
            attempt.stop()
        } else if is_allowed_zalo_http_url(attempt.url().as_str()) {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    let mut builder = Client::builder()
        .cookie_provider(jar)
        .default_headers(headers)
        .redirect(redirect_policy)
        .user_agent(ZALO_CLIENT_USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(20))
        .pool_idle_timeout(std::time::Duration::from_secs(20))
        .tcp_keepalive(std::time::Duration::from_secs(20))
        .timeout(std::time::Duration::from_secs(35));
    if relay.enabled {
        builder = builder.http1_only().pool_max_idle_per_host(0);
    }
    relay
        .apply_to_client_builder(builder)?
        .build()
        .context("Không khởi tạo được HTTP client")
}

fn build_media_http_client(relay: &RelayConfig) -> Result<Client> {
    let mut builder = Client::builder()
        .redirect(redirect::Policy::none())
        .user_agent(ZALO_CLIENT_USER_AGENT)
        .connect_timeout(std::time::Duration::from_secs(30))
        .read_timeout(std::time::Duration::from_secs(60));
    if relay.enabled {
        builder = builder.http1_only().pool_max_idle_per_host(0);
    }
    relay
        .apply_to_client_builder(builder)?
        .build()
        .context("Không khởi tạo được HTTP client tải tệp")
}

pub fn seed_zpw_sek_cookies(jar: &Jar, sek: &str) {
    if sek.is_empty() || sek == "EXPIRED" {
        return;
    }
    // Seed ONLY the two root Zalo parent domains so every `*.zaloapp.com` and `*.zalo.me`
    // host matches RFC 6265 domain-matching with exactly one `zpw_sek` and one `_zlang` cookie
    // (avoiding duplicate `Cookie: zpw_sek=...; zpw_sek=...` headers on `*.chat.zalo.me` hosts).
    let root_domain_seeds = [
        ("https://wpa.zaloapp.com", "zaloapp.com"),
        ("https://chat.zalo.me", "zalo.me"),
    ];
    for (base_url, domain) in root_domain_seeds {
        if let Ok(url) = reqwest::Url::parse(base_url) {
            jar.add_cookie_str(&format!("zpw_sek={sek}; Domain={domain}; Path=/"), &url);
            jar.add_cookie_str(&format!("_zlang=vi; Domain={domain}; Path=/"), &url);
        }
    }
}

fn sanitize_persisted_imei(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.len() >= 8
        && trimmed.len() <= 128
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
    {
        Some(trimmed)
    } else {
        None
    }
}

fn generate_imei() -> Result<String> {
    let mut bytes = [0u8; 16];
    getrandom::fill(&mut bytes).context("OS CSPRNG failure")?;
    let hex = bytes.iter().fold(String::with_capacity(32), |mut acc, b| {
        use std::fmt::Write;
        let _ = write!(acc, "{b:02x}");
        acc
    });
    Ok(format!(
        "{}-{}-{}-{}-{}",
        &hex[0..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..32]
    ))
}

fn detect_computer_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "LiteChat-Desktop".into())
}

pub fn urlencode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char);
            }
            _ => {
                use std::fmt::Write;
                let _ = write!(out, "%{b:02X}");
            }
        }
    }
    out
}

pub fn truncate(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push('…');
    out
}

/// Build sorted URL-encoded query parameters with `signkey`.
pub fn signed_query(params: &Map<String, Value>, tag: &str) -> String {
    let sig = crypto::sign_key(tag, params);
    let mut all = BTreeMap::new();
    for (k, v) in params {
        let s = match v {
            Value::String(st) => st.clone(),
            other => other.to_string(),
        };
        all.insert(k.clone(), s);
    }
    all.insert("signkey".into(), sig);
    all.into_iter()
        .map(|(k, v)| format!("{k}={}", urlencode(&v)))
        .collect::<Vec<_>>()
        .join("&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn session_debug_never_leaks_secrets() {
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("SECRET_SEK_TOKEN_999".into());
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        let dbg = format!("{s:?}");
        assert!(!dbg.contains("SECRET_SEK_TOKEN_999"));
        assert!(!dbg.contains("0123456789abcdef"));
    }

    #[test]
    fn session_save_and_load_seals_secrets_with_dpapi() {
        let dir = std::env::temp_dir().join(format!("litechat-sess-test-{}", std::process::id()));
        let paths = data_dir::StoragePaths::from_dir(&dir).unwrap();
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("my_secret_sek_cookie".into());
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        s.profile.uid = "123456".into();
        s.save_to_file(&paths.session_file()).unwrap();

        let disk_raw = std::fs::read_to_string(paths.session_file()).unwrap();
        assert!(!disk_raw.contains("my_secret_sek_cookie"));

        let loaded = Session::load_from_file(&paths.session_file()).unwrap();
        assert_eq!(loaded.zpw_sek.as_deref(), Some("my_secret_sek_cookie"));
        assert_eq!(loaded.profile.uid, "123456");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn allowlist_blocks_http_and_untrusted_domains() {
        assert!(is_allowed_zalo_http_url("https://chat.zalo.me/api/test"));
        assert!(is_allowed_zalo_http_url("https://tt-chat3-wpa.chat.zalo.me"));
        assert!(is_allowed_zalo_http_url("https://wpa.zaloapp.com/api/login"));
        assert!(!is_allowed_zalo_http_url("http://chat.zalo.me/api/test"));
        assert!(!is_allowed_zalo_http_url("https://evil.com/steal"));
        assert!(!is_allowed_zalo_http_url("https://chat.zalo.me.evil.com"));
        assert!(!is_allowed_zalo_http_url("https://evil.com@chat.zalo.me"));
        assert!(!is_allowed_zalo_http_url("https://chat.zalo.me:8443/api"));

        assert!(is_allowed_zalo_ws_url("wss://ws1-msg.chat.zalo.me"));
        assert!(!is_allowed_zalo_ws_url("ws://ws1-msg.chat.zalo.me"));
        assert!(!is_allowed_zalo_ws_url("wss://evil.com/ws"));
    }

    #[test]
    fn apply_service_map_and_server_info_reject_poisoned_hosts() {
        let mut s = Session::new().unwrap();
        s.apply_server_info(&serde_json::json!({
            "zpw_chts_new": ["http://evil.com", "https://p5-msg-chat.zaloapp.com"],
            "zpw_ctrs_new": ["https://chat.zalo.me.evil.com"],
            "zpw_ws": ["ws://ws1-msg.chat.zalo.me", "wss://evil.com", "wss://ws2-msg.chat.zalo.me"],
            "zpw_service_map_v3": {
                "reaction": ["http://reaction.chat.zalo.me", "https://evil.com", "https://reaction.chat.zalo.me"],
                "chat": ["https://evil.com"]
            }
        }));
        assert_eq!(s.domains.lp_chat, "https://p5-msg-chat.zaloapp.com");
        assert_eq!(s.domains.lp_control, endpoints::CONVERS_CTL);
        assert_eq!(s.domains.ws, vec!["wss://ws2-msg.chat.zalo.me"]);
        assert_eq!(s.domains.reaction, "https://reaction.chat.zalo.me");
        assert!(s.domains.candidates("reaction").contains(&"https://reaction.chat.zalo.me".to_string()));
        assert!(!s.domains.candidates("reaction").iter().any(|u| u.contains("evil.com")));
        assert!(s.domains.candidates("chat").iter().all(|u| is_allowed_zalo_http_url(u)));
        assert!(!s.domains.candidates("chat").iter().any(|u| u.contains("evil.com")));

        // Non-slot service map entries such as `label` are retained and sanitized.
        s.apply_server_info(&serde_json::json!({
            "zpw_service_map_v3": {
                "label": ["http://label-wpa.chat.zalo.me", "https://evil.com", "https://tt-label-wpa.chat.zalo.me"]
            }
        }));
        let label_cands = s.domains.candidates("label");
        assert!(label_cands.contains(&"https://label-wpa.chat.zalo.me".to_string()));
        assert!(label_cands.contains(&"https://tt-label-wpa.chat.zalo.me".to_string()));
        assert!(!label_cands.iter().any(|u| u.contains("evil.com")));
    }

    #[tokio::test]
    async fn send_raw_refuses_untrusted_or_plaintext_url() {
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("secret_cookie".into());
        let err_http = s.get_json("http://chat.zalo.me/api/test").await.unwrap_err();
        assert!(err_http.to_string().contains("không hợp lệ"));
        let err_evil = s.get_json("https://attacker.example/collect").await.unwrap_err();
        assert!(err_evil.to_string().contains("không hợp lệ"));
    }

    #[test]
    fn expired_codes_match_expected_set() {
        assert!(is_session_expired_code(600));
        assert!(is_session_expired_code(-102));
        assert!(is_session_expired_code(102));
        assert!(!is_session_expired_code(0));
        assert!(!is_session_expired_code(500));
    }

    #[test]
    fn media_url_allowlist_checks_cdn_hosts() {
        assert!(is_allowed_media_url("https://f10-zpc.zdn.vn/photo.jpg"));
        assert!(is_allowed_media_url("https://s120-ava-talk.zadn.vn/avatar.png"));
        assert!(is_allowed_media_url("https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=1"));
        assert!(!is_allowed_media_url("http://f10-zpc.zdn.vn/photo.jpg"));
        assert!(!is_allowed_media_url("https://evil.example/a.png"));
        assert!(!is_allowed_media_url("https://f-zdn.vn/a.png"));
        assert!(!is_allowed_media_url("https://f10-zpc.zdn.vn.evil.com/a.png"));
    }

    #[test]
    fn data_url_decoder_and_session_relay_update_work() {
        let (bytes, mime) = decode_data_url_bytes("data:image/png;base64,aGVsbG8=", 32).unwrap();
        assert_eq!(bytes, b"hello");
        assert_eq!(mime, "image/png");
        assert!(decode_data_url_bytes("data:image/png;base64,aGVsbG8=", 4).is_err());
        assert!(decode_data_url_bytes("data:text/plain,hello", 32).is_err());

        let mut sess = Session::new().unwrap();
        assert!(!sess.relay.enabled);
        let cfg = RelayConfig {
            enabled: true,
            mode: crate::relay::RelayMode::Socks5,
            host: "10.7.12.233".into(),
            port: 1088,
            username: "u".into(),
            password: "p".into(),
            route_webview_media: true,
        };
        sess.set_relay(cfg).unwrap();
        assert!(sess.relay.enabled);
        let cloned = sess.clone_shallow();
        assert!(cloned.relay.enabled);
        assert_eq!(cloned.relay.host, "10.7.12.233");
    }

    #[test]
    fn infer_media_data_url_mime_detects_audio_video_and_falls_back_cleanly() {
        assert_eq!(
            infer_media_data_url_mime("https://f.zdn.vn/clip.mp4?t=1", "application/octet-stream"),
            "video/mp4"
        );
        assert_eq!(
            infer_media_data_url_mime("https://f.zdn.vn/voice.aac", ""),
            "audio/aac"
        );
        assert_eq!(
            infer_media_data_url_mime("https://f.zdn.vn/blob", "audio/mpeg; charset=utf-8"),
            "audio/mpeg"
        );
        assert_eq!(
            infer_media_data_url_mime("https://f.zdn.vn/blob", "video/webm"),
            "video/webm"
        );
        assert_eq!(
            infer_media_data_url_mime("https://f.zdn.vn/blob", "application/octet-stream"),
            "image/png"
        );
    }

    #[test]
    fn gif_host_allowlist_permits_zalo_and_gif_cdns_while_keeping_media_allowlist_strict() {
        for ok_host in [
            "f10-zpc.zdn.vn",
            "media.tenor.com",
            "c.tenor.com",
            "media0.giphy.com",
            "i.giphy.com",
            "cdn.guggy.com",
            "static.klipy.com",
        ] {
            assert!(is_allowed_gif_host(ok_host), "expected GIF host allowed: {ok_host}");
        }
        // Strict media allowlist must remain official Zalo/VNG only.
        assert!(!is_allowed_media_host("media.tenor.com"));
        assert!(!is_allowed_media_host("media0.giphy.com"));

        // Untrusted / SSRF targets must always be rejected.
        for bad in [
            "http://127.0.0.1/a.gif",
            "https://evil.example/a.gif",
            "https://media.tenor.com.evil.example/a.gif",
            "https://user:pass@media.tenor.com/a.gif",
            "https://media.tenor.com:8443/a.gif",
            "file:///C:/Windows/win.ini",
        ] {
            assert!(
                normalize_allowed_gif_url(bad).is_err(),
                "expected unsafe GIF URL rejected: {bad}"
            );
        }

        // Standard http -> https upgrade works for allowlisted GIF CDN hosts.
        let upgraded = normalize_allowed_gif_url("http://media.tenor.com/demo/cat.gif").unwrap();
        assert_eq!(upgraded.as_str(), "https://media.tenor.com/demo/cat.gif");
    }

    #[test]
    fn infer_media_data_url_mime_never_returns_svg_or_malformed_mime() {
        for (url, ct, expected) in [
            ("https://f.zdn.vn/icon.svg", "image/svg+xml", "image/png"),
            (
                "https://f.zdn.vn/icon.svg?v=1",
                "IMAGE/SVG+XML; charset=utf-8",
                "image/png",
            ),
            ("https://f.zdn.vn/blob", "image/svg", "image/png"),
            ("https://f.zdn.vn/blob", "image/svg+xml", "image/png"),
            ("https://f.zdn.vn/clip.mp4", "image/svg+xml", "video/mp4"),
            ("https://f.zdn.vn/blob", "image/png,text/html", "image/png"),
            ("https://f.zdn.vn/blob", "image/x-bad\r\nX-Injected: 1", "image/png"),
            ("https://f.zdn.vn/blob", "image/webp", "image/webp"),
        ] {
            let got = infer_media_data_url_mime(url, ct);
            assert_ne!(got, "image/svg+xml");
            assert!(!got.contains("svg"));
            assert_eq!(got, expected, "url={url}, ct={ct}");
        }
    }

    #[test]
    fn media_host_allowlist_covers_verified_official_domains_and_blocks_unsafe() {
        for host in [
            "f10-zpc.zdn.vn",
            "zdn.vn",
            "s120-ava-talk.zadn.vn",
            "chat.zalo.me",
            "api.zaloapp.com",
            "static.zalo.vn",
            "photo.zalo.com",
            "files.zalo.cloud",
            "dl.zbox.vn",
            "cdn.zalo.video",
            "assets.zapps.me",
            "stc.zaloplatforms.com",
            "mp3.zing.vn",
            "file-stal-9.dlfl.vn",
            "fg41.dlfl.vn",
            "file-stal-1.dlfl.me",
            "file-stal-9.flchat.vn",
            "file-stal-9-te-vnso-pt-25.flchat.vn",
            "file-stal-9-te-vnso-pt-25.flchat.me",
            "video-stal-20.dlmd.vn",
            "video-stal-20.dlmd.me",
            "video-stal-20-te-vnno-cm-1.mdchat.vn",
            "video-stal-20-te-vnno-cm-1.mdchat.me",
            "FILES.ZALO.CLOUD.",
        ] {
            assert!(is_allowed_media_host(host), "expected allowed: {host}");
        }
        for unsafe_host in [
            "cdn.zalocdn.com",
            "zalocdn.com",
            "api.zaloapi.com",
            "bucket.vngcloud.vn",
            "cdn.vcdn.vn",
            "cdn.vcdn.com.vn",
            "evilzalo.cloud",
            "zalo.cloud.evil.com",
            "evildlfl.vn",
            "dlfl.vn.evil.com",
            "evilflchat.vn",
            "evilflchat.me",
            "dlmd.vn.evil.com",
            "mdchat.vn.evil.com",
            "mdchat.me.evil.com",
            ".zdn.vn",
            "",
        ] {
            assert!(
                !is_allowed_media_host(unsafe_host),
                "expected blocked: {unsafe_host}"
            );
        }
    }

    #[test]
    fn normalize_allowed_media_url_upgrades_and_sanitizes_diagnostics() {
        assert_eq!(
            normalize_allowed_media_url("http://f10-zpc.zdn.vn/photo.jpg?k=1")
                .unwrap()
                .as_str(),
            "https://f10-zpc.zdn.vn/photo.jpg?k=1"
        );
        assert_eq!(
            normalize_allowed_media_url("HTTP://files.zalo.cloud:80/doc.pdf")
                .unwrap()
                .as_str(),
            "https://files.zalo.cloud/doc.pdf"
        );
        assert_eq!(
            normalize_allowed_media_url("  //dl.zbox.vn/a/b.zip  ")
                .unwrap()
                .as_str(),
            "https://dl.zbox.vn/a/b.zip"
        );
        assert_eq!(
            normalize_allowed_media_url(r"https:\/\/f7-group-zf.zdn.vn\/dir\/file.pdf")
                .unwrap()
                .as_str(),
            "https://f7-group-zf.zdn.vn/dir/file.pdf"
        );
        assert_eq!(
            normalize_allowed_media_url(r"http:\/\/s160-ava-talk.zadn.vn\/14\/ava.jpg")
                .unwrap()
                .as_str(),
            "https://s160-ava-talk.zadn.vn/14/ava.jpg"
        );
        assert_eq!(
            normalize_allowed_media_url("http://file-stal-9.dlfl.vn/gr/test.xlsx")
                .unwrap()
                .as_str(),
            "https://file-stal-9.dlfl.vn/gr/test.xlsx"
        );
        assert_eq!(
            normalize_allowed_media_url("https://video-stal-20.dlmd.me/v.mp4")
                .unwrap()
                .as_str(),
            "https://video-stal-20.dlmd.me/v.mp4"
        );

        // Non-standard ports rejected with origin-only diagnostic (no path/query leak)
        let port_err =
            normalize_allowed_media_url("https://f10-zpc.zdn.vn:8443/secret/path?token=topsecret")
                .unwrap_err();
        assert_eq!(port_err, "https://f10-zpc.zdn.vn:8443");
        assert!(!port_err.contains("secret"));
        assert!(!port_err.contains("topsecret"));

        let http_port_err =
            normalize_allowed_media_url("http://f10-zpc.zdn.vn:8080/a?sig=xyz").unwrap_err();
        assert_eq!(http_port_err, "http://f10-zpc.zdn.vn:8080");
        assert!(!http_port_err.contains("sig"));

        // Userinfo rejected without leaking credentials or query
        let auth_err = normalize_allowed_media_url(
            "https://alice:hunter2@f10-zpc.zdn.vn/pic.jpg?token=leaked",
        )
        .unwrap_err();
        assert!(auth_err.starts_with("https://f10-zpc.zdn.vn"));
        assert!(!auth_err.contains("alice"));
        assert!(!auth_err.contains("hunter2"));
        assert!(!auth_err.contains("leaked"));

        // External host diagnostic exposes ONLY scheme://host
        let ext_err = normalize_allowed_media_url(
            "https://vnexpress.net/private/article?auth_token=abc123",
        )
        .unwrap_err();
        assert_eq!(ext_err, "https://vnexpress.net");
        assert!(!ext_err.contains("private"));
        assert!(!ext_err.contains("abc123"));

        // Non-http(s) & malformed inputs never echo secrets
        let blob_err =
            normalize_allowed_media_url("blob:https://tauri.localhost/secret-uuid").unwrap_err();
        assert_eq!(blob_err, "blob:");
        assert!(!blob_err.contains("secret-uuid"));

        let empty_err = normalize_allowed_media_url("   ").unwrap_err();
        assert_eq!(empty_err, "URL trống");
    }

    #[tokio::test]
    async fn download_media_bytes_error_includes_sanitized_origin_only() {
        let s = Session::new().unwrap();
        let err = s
            .download_media_bytes("https://untrusted.example/doc.pdf?secret_token=xyz", 1024)
            .await
            .unwrap_err()
            .to_string();
        assert!(err.contains("Từ chối tải tệp từ URL không nằm trong danh sách CDN tin cậy"));
        assert!(err.contains("(https://untrusted.example)"));
        assert!(!err.contains("doc.pdf"));
        assert!(!err.contains("secret_token"));
    }

    #[test]
    fn decode_data_url_is_case_insensitive_and_login_normalizes_avatar() {
        let (bytes, mime) = decode_data_url_bytes("DATA:IMAGE/PNG;BASE64,aGVsbG8=", 32).unwrap();
        assert_eq!(bytes, b"hello");
        assert_eq!(mime, "IMAGE/PNG");

        let mut s = Session::new().unwrap();
        s.apply_login_config(&serde_json::json!({
            "avatar": "http://s160-ava-talk.zadn.vn/u/pic.jpg"
        }));
        assert_eq!(s.profile.avatar, "https://s160-ava-talk.zadn.vn/u/pic.jpg");

        s.apply_login_config(&serde_json::json!({
            "avatar": "https://s160-ava-talk.zadn.vn/default"
        }));
        assert_eq!(s.profile.avatar, "");
    }

    #[test]
    fn decode_data_url_rejects_oversized_base64_before_decoding() {
        // Exact boundary succeeds (5 bytes -> 8 base64 chars; 5.div_ceil(3)*4 = 8).
        let (bytes, mime) = decode_data_url_bytes("data:image/png;base64,aGVsbG8=", 5).unwrap();
        assert_eq!(bytes, b"hello");
        assert_eq!(mime, "image/png");

        // Invalid base64 characters exceeding max_bytes.div_ceil(3)*4 must fail with size error
        // BEFORE B64.decode runs (not a base64 syntax error).
        let oversized_invalid = format!("data:image/png;base64,{}", "!".repeat(13));
        let err = decode_data_url_bytes(&oversized_invalid, 9)
            .unwrap_err()
            .to_string();
        assert!(
            err.contains("vượt quá giới hạn"),
            "expected early size rejection before base64 decode, got: {err}"
        );

        // Valid oversized base64 payload is also rejected early.
        let oversized_valid = format!("data:application/octet-stream;base64,{}", B64.encode([0x41u8; 64]));
        let err2 = decode_data_url_bytes(&oversized_valid, 16)
            .unwrap_err()
            .to_string();
        assert!(err2.contains("vượt quá giới hạn"));

        // Zero max_bytes accepts empty payload and rejects non-empty payload early.
        let (empty_bytes, _) = decode_data_url_bytes("data:text/plain;base64,", 0).unwrap();
        assert!(empty_bytes.is_empty());
        let err_zero = decode_data_url_bytes("data:text/plain;base64,!!!!", 0)
            .unwrap_err()
            .to_string();
        assert!(err_zero.contains("vượt quá giới hạn"));
    }

    #[test]
    fn parse_content_disposition_filename_handles_plain_rfc5987_and_traversal() {
        assert_eq!(
            parse_content_disposition_filename(
                r#"attachment; filename="Check NAD Change PN.xlsx""#
            ),
            Some("Check NAD Change PN.xlsx".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(
                r#"attachment; filename="fallback.pdf"; filename*=UTF-8''B%C3%A1o%20c%C3%A1o.pdf"#
            ),
            Some("Báo cáo.pdf".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(
                r#"attachment; filename*=UTF-8'en'annual%20report.pdf; filename="fallback.pdf""#
            ),
            Some("annual report.pdf".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(r#"attachment; filename="Q1; summary.xlsx"; size=42"#),
            Some("Q1; summary.xlsx".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(r#"attachment; filename="Báo cáo.xlsx""#),
            Some("Báo cáo.xlsx".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(r#"attachment; filename="../../evil/report.docx""#),
            Some("report.docx".to_string())
        );
        assert_eq!(
            parse_content_disposition_filename(r#"inline; filename=archive.7z"#),
            Some("archive.7z".to_string())
        );
        assert_eq!(parse_content_disposition_filename("attachment"), None);
    }

    #[test]
    fn domains_wires_voice_call_with_backward_compatible_default_and_sanitization() {
        let def = Domains::default();
        assert_eq!(def.voice_call, "https://voicecall-wpa.chat.zalo.me");
        assert_eq!(
            def.candidates("voice_call"),
            vec!["https://voicecall-wpa.chat.zalo.me".to_string()]
        );

        // Legacy session JSON without `voice_call` must deserialize cleanly.
        let mut legacy = serde_json::to_value(&def).unwrap();
        legacy.as_object_mut().unwrap().remove("voice_call");
        let parsed: Domains = serde_json::from_value(legacy).unwrap();
        assert_eq!(parsed.voice_call, "https://voicecall-wpa.chat.zalo.me");

        // Poisoned-only `voice_call` is sanitized back to the verified official host.
        let mut d_poisoned = Domains {
            voice_call: "https://evil.example".into(),
            ..Default::default()
        };
        d_poisoned.apply_service_map(&serde_json::json!({
            "voice_call": [
                "http://voicecall-wpa.chat.zalo.me",
                "https://evil.example"
            ]
        }));
        assert_eq!(d_poisoned.voice_call, "https://voicecall-wpa.chat.zalo.me");

        // Valid server-returned official HTTPS host becomes authoritative while
        // verified default remains as fallback and untrusted URLs are rejected.
        let mut d = Domains {
            voice_call: "https://evil.example".into(),
            ..Default::default()
        };
        d.apply_service_map(&serde_json::json!({
            "voice_call": [
                "http://voicecall-wpa.chat.zalo.me",
                "https://evil.example",
                "https://voicecall2-wpa.chat.zalo.me"
            ]
        }));
        assert_eq!(d.voice_call, "https://voicecall2-wpa.chat.zalo.me");
        let cands = d.candidates("voice_call");
        assert!(cands.contains(&"https://voicecall2-wpa.chat.zalo.me".to_string()));
        assert!(cands.contains(&"https://voicecall-wpa.chat.zalo.me".to_string()));
        assert!(!cands.iter().any(|u| u.contains("evil.example")));
    }

    #[test]
    fn decode_http_body_handles_empty_keepalive_bare_base64_and_rejects_html() {
        let empty = Session::decode_http_body(200, "").unwrap();
        assert_eq!(empty["error_code"], 0);
        assert!(empty["data"].is_null());

        let ws_only = Session::decode_http_body(200, "  \r\n\t ").unwrap();
        assert_eq!(ws_only["error_code"], 0);
        assert!(ws_only["data"].is_null());

        // Bare base64 AES body is wrapped so `maybe_decrypt` can decode it transparently.
        let mut s = Session::new().unwrap();
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        let b64_enc =
            crypto::encode_aes(s.session_key_bytes(), r#"{"error_code":0,"data":{"ok":1}}"#)
                .unwrap();
        let wrapped = Session::decode_http_body(200, &b64_enc).unwrap();
        assert_eq!(wrapped["error_code"], 0);
        let dec = s.maybe_decrypt(wrapped, s.session_key_bytes());
        assert_eq!(dec["data"]["ok"], 1);

        // HTML error pages must still fail with Protocol(-1), never be mistaken for base64.
        let html_err = Session::decode_http_body(200, "<html><body>bad</body></html>").unwrap_err();
        assert!(matches!(
            html_err.downcast_ref::<SessionError>(),
            Some(SessionError::Protocol { code: -1, .. })
        ));

        // Session expired code 600 propagates as SessionError::Expired.
        let exp_err =
            Session::decode_http_body(200, r#"{"error_code":600,"error_message":"expired"}"#)
                .unwrap_err();
        assert!(matches!(
            exp_err.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: 600 })
        ));
    }

    #[test]
    fn zpw_sek_header_and_zlang_cookie_attached_for_zalo_domains() {
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("test_sek_token_123".into());

        // Jar contains both zpw_sek and _zlang=vi for lp_control and voice_call domains.
        for raw_url in [
            "https://p3-ctl-chat.zaloapp.com/",
            "https://voicecall-wpa.chat.zalo.me/api/voicecall/requestcall",
        ] {
            let url = reqwest::Url::parse(raw_url).unwrap();
            let cookies = s
                .jar
                .cookies(&url)
                .and_then(|v| v.to_str().ok().map(str::to_string))
                .unwrap_or_default();
            assert!(cookies.contains("zpw_sek=test_sek_token_123"), "missing zpw_sek for {raw_url}: {cookies}");
            assert!(cookies.contains("_zlang=vi"), "missing _zlang=vi for {raw_url}: {cookies}");

            let req = s
                .attach_zalo_auth_headers(s.http.get(url.clone()), &url)
                .build()
                .unwrap();
            assert_eq!(
                req.headers().get("zpw_sek").and_then(|v| v.to_str().ok()),
                Some("test_sek_token_123")
            );
        }
    }

    #[tokio::test]
    async fn download_media_to_temp_file_blocks_untrusted_url() {
        let s = Session::new().unwrap();
        let dir = std::env::temp_dir().join(format!("teza-dl-untrusted-{}", std::process::id()));
        let tmp = dir.join("out.part");
        let err = s
            .download_media_to_temp_file(
                "https://untrusted.example/big.mp4?token=secret",
                &tmp,
                |_, _| {},
            )
            .await
            .unwrap_err();
        assert!(matches!(
            err.downcast_ref::<MediaDownloadError>(),
            Some(MediaDownloadError::UntrustedUrl { .. })
        ));
        assert!(!err.to_string().contains("secret"));
        assert!(!tmp.exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn stream_response_to_temp_file_streams_hashes_rejects_svg_and_flags_cdn_expiry() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let payload: Vec<u8> = (0..(150 * 1024 + 19)).map(|i| (i % 239) as u8).collect();
        let expected_sha = {
            let d = Sha256::digest(&payload);
            d.iter().fold(String::with_capacity(64), |mut acc, b| {
                use std::fmt::Write;
                let _ = write!(acc, "{b:02x}");
                acc
            })
        };
        let payload_srv = payload.clone();

        let server = tokio::spawn(async move {
            for _ in 0..4 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 1024];
                let n = sock.read(&mut req_buf).await.unwrap();
                let req_str = String::from_utf8_lossy(&req_buf[..n]);
                let path = req_str
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                match path {
                    "/ok" => {
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Disposition: attachment; filename=\"clip.mp4\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            payload_srv.len()
                        );
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                        sock.write_all(&payload_srv).await.unwrap();
                    }
                    "/svg" => {
                        let body = b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: image/svg+xml; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                        sock.write_all(body).await.unwrap();
                    }
                    "/gone" => {
                        let hdr = "HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                    }
                    _ => {
                        let hdr = "HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                    }
                }
            }
        });

        let client = Client::new();
        let dir = std::env::temp_dir().join(format!("teza-dl-stream-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);

        // 1. Streaming 200 OK with SHA-256 + progress + Content-Disposition filename
        let ok_path = dir.join("ok.part");
        let resp_ok = client.get(format!("http://{addr}/ok")).send().await.unwrap();
        let mut progress_calls = Vec::new();
        let meta = stream_response_to_temp_file(
            resp_ok,
            &ok_path,
            &RelayConfig::default(),
            |got, total| {
                progress_calls.push((got, total));
            },
        )
        .await
        .unwrap();
        assert_eq!(meta.status_code, 200);
        assert_eq!(meta.mime, "video/mp4");
        assert_eq!(meta.file_name.as_deref(), Some("clip.mp4"));
        assert_eq!(meta.size_bytes, payload.len() as u64);
        assert_eq!(meta.sha256_hex, expected_sha);
        assert_eq!(std::fs::read(&ok_path).unwrap(), payload);
        assert!(progress_calls.first().unwrap().0 == 0);
        assert_eq!(progress_calls.last().unwrap().0, payload.len() as u64);

        // 2. Rejects image/svg+xml without creating temp file
        let svg_path = dir.join("svg.part");
        let resp_svg = client.get(format!("http://{addr}/svg")).send().await.unwrap();
        let svg_err =
            stream_response_to_temp_file(resp_svg, &svg_path, &RelayConfig::default(), |_, _| {})
                .await
                .unwrap_err();
        assert!(matches!(
            svg_err.downcast_ref::<MediaDownloadError>(),
            Some(MediaDownloadError::ForbiddenSvg)
        ));
        assert!(!svg_path.exists());

        // 3. Classifies 410 and 403 as MediaDownloadError::CdnExpired
        for (route, expected_code) in [("/gone", 410u16), ("/forbidden", 403u16)] {
            let p = dir.join(format!("exp_{expected_code}.part"));
            let r = client.get(format!("http://{addr}{route}")).send().await.unwrap();
            let err =
                stream_response_to_temp_file(r, &p, &RelayConfig::default(), |_, _| {})
                    .await
                    .unwrap_err();
            let dl_err = err.downcast_ref::<MediaDownloadError>().unwrap();
            assert!(dl_err.is_cdn_expired());
            assert!(matches!(
                dl_err,
                MediaDownloadError::CdnExpired { status } if *status == expected_code
            ));
            assert!(!p.exists());
        }

        server.await.unwrap();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[derive(Debug)]
    struct TestChainError {
        msg: String,
        source: Option<Box<TestChainError>>,
    }

    impl fmt::Display for TestChainError {
        fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
            f.write_str(&self.msg)
        }
    }

    impl std::error::Error for TestChainError {
        fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
            self.source.as_deref().map(|s| s as &(dyn std::error::Error + 'static))
        }
    }

    #[test]
    fn format_media_network_error_distinguishes_policy_block_and_scrubs_secrets() {
        let url = reqwest::Url::parse(
            "https://file-stal-9.flchat.me/private/report.xlsx?token=TOP_SECRET_TOK&sig=999",
        )
        .unwrap();
        let relay = RelayConfig {
            enabled: true,
            mode: crate::relay::RelayMode::Socks5,
            host: "10.7.12.233".into(),
            port: 1088,
            username: "corp_user".into(),
            password: "RelaySecretPassword!42".into(),
            route_webview_media: true,
        };

        // 1. Relay policy block walks full source() chain and scrubs URL paths/tokens & relay credentials
        let policy_err = TestChainError {
            msg: "error sending request for url (https://file-stal-9.flchat.me/private/report.xlsx?token=TOP_SECRET_TOK)".into(),
            source: Some(Box::new(TestChainError {
                msg: "error connecting to socks proxy socks5h://corp_user:RelaySecretPassword!42@10.7.12.233:1088".into(),
                source: Some(Box::new(TestChainError {
                    msg: "SOCKS error: connection not allowed by ruleset (0x02)".into(),
                    source: None,
                })),
            })),
        };
        let policy_msg = format_media_network_error(&url, &relay, &policy_err);
        assert!(policy_msg.contains("Máy chủ Relay (10.7.12.233:1088) từ chối kết nối tới https://file-stal-9.flchat.me"));
        assert!(policy_msg.contains("--extra-host file-stal-9.flchat.me"));
        assert!(policy_msg.contains("connection not allowed by ruleset"));
        assert!(!policy_msg.contains("private"));
        assert!(!policy_msg.contains("report.xlsx"));
        assert!(!policy_msg.contains("TOP_SECRET_TOK"));
        assert!(!policy_msg.contains("corp_user"));
        assert!(!policy_msg.contains("RelaySecretPassword!42"));

        // 2. HTTP CONNECT unsuccessful tunnel also reports Relay policy block cleanly
        let tunnel_err = TestChainError {
            msg: "client error (Connect)".into(),
            source: Some(Box::new(TestChainError {
                msg: "tunnel error: unsuccessful".into(),
                source: None,
            })),
        };
        let tunnel_msg = format_media_network_error(&url, &relay, &tunnel_err);
        assert!(tunnel_msg.contains("Máy chủ Relay (10.7.12.233:1088) từ chối kết nối tới https://file-stal-9.flchat.me"));
        assert!(tunnel_msg.contains("tunnel error: unsuccessful"));

        // 3. Generic transport error (e.g. host unreachable / connection reset) uses generic message
        let generic_err = TestChainError {
            msg: "client error (Connect)".into(),
            source: Some(Box::new(TestChainError {
                msg: "connection reset while reading https://file-stal-9.flchat.me/secret?k=leaked with RelaySecretPassword!42".into(),
                source: None,
            })),
        };
        let generic_msg = format_media_network_error(&url, &relay, &generic_err);
        assert!(generic_msg.starts_with("Không tải được từ https://file-stal-9.flchat.me ("));
        assert!(generic_msg.contains("connection reset"));
        assert!(!generic_msg.contains("từ chối kết nối"));
        assert!(!generic_msg.contains("leaked"));
        assert!(!generic_msg.contains("RelaySecretPassword!42"));

        // 4. Proxy auth failure (407) is NOT misclassified as policy block
        let auth_err = TestChainError {
            msg: "tunnel error: proxy authorization required (407)".into(),
            source: None,
        };
        let auth_msg = format_media_network_error(&url, &relay, &auth_err);
        assert!(auth_msg.starts_with("Không tải được từ https://file-stal-9.flchat.me ("));
        assert!(!auth_msg.contains("--extra-host"));

        // 5. With relay disabled, even a 403-like transport text uses generic format
        let disabled_relay = RelayConfig::default();
        let disabled_msg = format_media_network_error(&url, &disabled_relay, &policy_err);
        assert!(disabled_msg.starts_with("Không tải được từ https://file-stal-9.flchat.me ("));
        assert!(!disabled_msg.contains("Máy chủ Relay"));
    }

    #[tokio::test]
    async fn send_media_get_follows_manual_redirects_with_headers_and_retries_transient_eof() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let transient_hits = Arc::new(AtomicUsize::new(0));
        let transient_hits_srv = transient_hits.clone();
        let observed_headers = Arc::new(tokio::sync::Mutex::new(Vec::<String>::new()));
        let observed_headers_srv = observed_headers.clone();

        let server = tokio::spawn(async move {
            // Serve 5 redirect-chain requests (/r0..=/r4 -> /final) + 2 transient-retry requests
            // + 6 too-many-redirect requests (/loop0..=/loop5)
            for _ in 0..13 {
                let (mut sock, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 2048];
                let n = sock.read(&mut req_buf).await.unwrap();
                let req_str = String::from_utf8_lossy(&req_buf[..n]).into_owned();
                let path = req_str
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/")
                    .to_string();
                match path.as_str() {
                    "/r0" | "/r1" | "/r2" | "/r3" => {
                        observed_headers_srv.lock().await.push(req_str);
                        let next_idx: usize = path[2..].parse::<usize>().unwrap() + 1;
                        let hdr = format!(
                            "HTTP/1.1 302 Found\r\nLocation: http://{addr}/r{next_idx}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        );
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                    }
                    "/r4" => {
                        observed_headers_srv.lock().await.push(req_str);
                        let body = b"redirect-ok";
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            body.len()
                        );
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                        sock.write_all(body).await.unwrap();
                    }
                    "/flaky" => {
                        let attempt = transient_hits_srv.fetch_add(1, Ordering::SeqCst);
                        if attempt == 0 {
                            // Drop immediately before writing any response bytes to trigger EOF retry.
                            drop(sock);
                        } else {
                            let body = b"retry-ok";
                            let hdr = format!(
                                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                body.len()
                            );
                            sock.write_all(hdr.as_bytes()).await.unwrap();
                            sock.write_all(body).await.unwrap();
                        }
                    }
                    p if p.starts_with("/loop") => {
                        let next_idx: usize = p[5..].parse::<usize>().unwrap() + 1;
                        let hdr = format!(
                            "HTTP/1.1 302 Found\r\nLocation: http://{addr}/loop{next_idx}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        );
                        sock.write_all(hdr.as_bytes()).await.unwrap();
                    }
                    _ => {
                        sock.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                            .await
                            .unwrap();
                    }
                }
            }
        });

        let session = Session::new().unwrap();
        let allow_local = |raw: &str| {
            reqwest::Url::parse(raw).map_err(|_| "invalid".to_string())
        };

        // 1. 4 manual redirects succeed (above old cap of 3) and send Referer + Origin + ZaloPC UA on every hop
        let resp = session
            .send_media_get_with_validator(&format!("http://{addr}/r0"), allow_local)
            .await
            .unwrap();
        assert_eq!(resp.status().as_u16(), 200);
        assert_eq!(resp.bytes().await.unwrap().as_ref(), b"redirect-ok");
        let hdrs = observed_headers.lock().await;
        assert_eq!(hdrs.len(), 5);
        for req in hdrs.iter() {
            let lower = req.to_ascii_lowercase();
            assert!(lower.contains("referer: https://chat.zalo.me/"), "missing Referer: {req}");
            assert!(lower.contains("origin: https://chat.zalo.me"), "missing Origin: {req}");
            assert!(req.contains("ZaloPC/"), "expected ZaloPC user agent: {req}");
        }
        drop(hdrs);

        // 2. Transient EOF on first attempt retries once and succeeds
        let flaky = session
            .send_media_get_with_validator(&format!("http://{addr}/flaky"), allow_local)
            .await
            .unwrap();
        assert_eq!(flaky.bytes().await.unwrap().as_ref(), b"retry-ok");
        assert_eq!(transient_hits.load(Ordering::SeqCst), 2);

        // 3. Exceeding MAX_MANUAL_REDIRECT_HOPS (5) fails cleanly
        let too_many = session
            .send_media_get_with_validator(&format!("http://{addr}/loop0"), allow_local)
            .await
            .unwrap_err()
            .to_string();
        assert!(too_many.contains("quá nhiều chuyển hướng"));

        server.await.unwrap();
    }

    #[tokio::test]
    async fn send_media_get_does_not_retry_relay_policy_block_or_auth_failure() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        // 1. Mock SOCKS5 relay returning 0x02 (Connection not allowed by ruleset)
        let socks_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let socks_addr = socks_listener.local_addr().unwrap();
        let socks_attempts = Arc::new(AtomicUsize::new(0));
        let socks_attempts_srv = socks_attempts.clone();
        let socks_srv = tokio::spawn(async move {
            let (mut s, _) = socks_listener.accept().await.unwrap();
            socks_attempts_srv.fetch_add(1, Ordering::SeqCst);
            let mut hello = [0u8; 4];
            let _ = s.read(&mut hello).await.unwrap();
            s.write_all(&[0x05, 0x00]).await.unwrap();
            let mut req = [0u8; 128];
            let _ = s.read(&mut req).await.unwrap();
            s.write_all(&[0x05, 0x02, 0x00, 0x01, 0, 0, 0, 0, 0, 0])
                .await
                .unwrap();
        });

        let socks_session = Session::new_with_relay(RelayConfig {
            enabled: true,
            mode: crate::relay::RelayMode::Socks5,
            host: "127.0.0.1".into(),
            port: socks_addr.port(),
            username: String::new(),
            password: String::new(),
            route_webview_media: true,
        })
        .unwrap();

        let err = socks_session
            .send_media_get("https://file-stal-9.flchat.me/secret/doc.pdf?token=TOPSECRET")
            .await
            .unwrap_err()
            .to_string();
        socks_srv.await.unwrap();
        assert_eq!(socks_attempts.load(Ordering::SeqCst), 1);
        assert!(err.contains("Máy chủ Relay"));
        assert!(err.contains("https://file-stal-9.flchat.me"));
        assert!(err.contains("--extra-host file-stal-9.flchat.me"));
        assert!(!err.contains("TOPSECRET"));
        assert!(!err.contains("doc.pdf"));

        // 2. Mock HTTP CONNECT relay returning 407 Proxy Authentication Required
        let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_addr = http_listener.local_addr().unwrap();
        let http_attempts = Arc::new(AtomicUsize::new(0));
        let http_attempts_srv = http_attempts.clone();
        let http_srv = tokio::spawn(async move {
            let (mut s, _) = http_listener.accept().await.unwrap();
            http_attempts_srv.fetch_add(1, Ordering::SeqCst);
            let mut req = [0u8; 512];
            let _ = s.read(&mut req).await.unwrap();
            s.write_all(
                b"HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"Relay\"\r\nConnection: close\r\n\r\n",
            )
            .await
            .unwrap();
        });

        let http_session = Session::new_with_relay(RelayConfig {
            enabled: true,
            mode: crate::relay::RelayMode::Http,
            host: "127.0.0.1".into(),
            port: http_addr.port(),
            username: "user1".into(),
            password: "SuperSecretRelayPw99".into(),
            route_webview_media: true,
        })
        .unwrap();

        let err407 = http_session
            .send_media_get("https://video-stal-20.dlmd.vn/priv/clip.mp4?sig=LEAKED")
            .await
            .unwrap_err()
            .to_string();
        http_srv.await.unwrap();
        assert_eq!(http_attempts.load(Ordering::SeqCst), 1);
        assert!(err407.contains("Không tải được từ https://video-stal-20.dlmd.vn"));
        assert!(!err407.contains("--extra-host"));
        assert!(!err407.contains("LEAKED"));
        assert!(!err407.contains("SuperSecretRelayPw99"));
    }

    #[tokio::test]
    async fn post_multipart_and_form_idempotent_retry_transient_eof_and_502_without_retrying_expired()
    {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let upload_hits = Arc::new(AtomicUsize::new(0));
        let send_hits = Arc::new(AtomicUsize::new(0));
        let expired_hits = Arc::new(AtomicUsize::new(0));
        let u_srv = upload_hits.clone();
        let s_srv = send_hits.clone();
        let e_srv = expired_hits.clone();

        let server = tokio::spawn(async move {
            // 3 attempts for /upload (EOF -> 502 -> 200),
            // 2 attempts for /send (503 -> 200),
            // 1 attempt for /expired (200 with error_code -10, must NOT retry).
            for _ in 0..6 {
                let (mut socket, _) = listener.accept().await.unwrap();
                let mut buf = vec![0u8; 8192];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req
                    .lines()
                    .next()
                    .and_then(|l| l.split_whitespace().nth(1))
                    .unwrap_or("/");
                if path == "/upload" {
                    let hit = u_srv.fetch_add(1, Ordering::SeqCst) + 1;
                    if hit == 1 {
                        // Drop immediately to simulate stale keep-alive EOF
                        continue;
                    } else if hit == 2 {
                        let resp = "HTTP/1.1 502 Bad Gateway\r\nContent-Length: 3\r\nConnection: close\r\n\r\n502";
                        let _ = socket.write_all(resp.as_bytes()).await;
                    } else {
                        let body = r#"{"error_code":0,"data":{"photoId":"123","normalUrl":"https://cdn.zdn.vn/a.jpg"}}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = socket.write_all(resp.as_bytes()).await;
                    }
                } else if path == "/send" {
                    let hit = s_srv.fetch_add(1, Ordering::SeqCst) + 1;
                    if hit == 1 {
                        let resp = "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 3\r\nConnection: close\r\n\r\n503";
                        let _ = socket.write_all(resp.as_bytes()).await;
                    } else {
                        let body = r#"{"error_code":0,"data":{"msgId":"999"}}"#;
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                            body.len()
                        );
                        let _ = socket.write_all(resp.as_bytes()).await;
                    }
                } else if path == "/expired" {
                    e_srv.fetch_add(1, Ordering::SeqCst);
                    let body = r#"{"error_code":-102,"error_message":"session expired"}"#;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(resp.as_bytes()).await;
                }
            }
        });

        let session = Session::new().unwrap();
        let allow_local = |u: &str| u.starts_with("http://127.0.0.1:");

        let up = session
            .post_multipart_with_validator_and_options(
                &format!("http://{addr}/upload"),
                "chunkContent",
                "photo.png",
                "image/png",
                b"fake-png-bytes",
                0,
                false,
                allow_local,
            )
            .await
            .unwrap();
        assert_eq!(upload_hits.load(Ordering::SeqCst), 3);
        assert_eq!(up["data"]["photoId"], "123");

        let sent = session
            .post_form_idempotent_with_validator(
                &format!("http://{addr}/send"),
                "params=abc".into(),
                false,
                allow_local,
            )
            .await
            .unwrap();
        assert_eq!(send_hits.load(Ordering::SeqCst), 2);
        assert_eq!(sent["data"]["msgId"], "999");

        let exp_err = session
            .post_multipart_with_validator_and_options(
                &format!("http://{addr}/expired"),
                "chunkContent",
                "photo.png",
                "image/png",
                b"fake-png-bytes",
                0,
                false,
                allow_local,
            )
            .await
            .unwrap_err();
        assert!(matches!(
            exp_err.downcast_ref::<SessionError>(),
            Some(SessionError::Expired { code: -102 })
        ));
        assert_eq!(expired_hits.load(Ordering::SeqCst), 1);

        server.await.unwrap();
    }

    #[test]
    fn sharefile_limits_defaults_clamping_and_server_json_parsing() {
        let def = ShareFileLimits::default();
        assert_eq!(def.max_size_mb, 100);
        assert_eq!(def.max_bytes(), 100 * 1024 * 1024);
        assert_eq!(def.effective_chunk_size(), 256_000);
        assert_eq!(def.max_file, 10);
        assert_eq!(def.max_size_photo_mb, 10);
        assert_eq!(def.effective_max_size_photo_mb(), 10);
        assert!(!def.enable_new_endpoint_upload_photo);
        assert!(def.restricted_ext.is_empty());

        // Extreme values clamp cleanly to 1..=1024 MiB, 1..=100 MiB photo, and 64_000..=8 MiB chunks.
        let low = ShareFileLimits {
            max_size_mb: 0,
            chunk_size_bytes: 1024,
            max_file: 0,
            restricted_ext: vec![".EXE".into(), "  .bat ".into(), "exe".into(), ".".into()],
            max_size_photo_mb: 0,
            enable_new_endpoint_upload_photo: false,
            time_undomsg_secs: 0,
        };
        assert_eq!(low.max_bytes(), 1024 * 1024);
        assert_eq!(low.effective_chunk_size(), 64_000);
        assert_eq!(low.effective_max_size_photo_mb(), 1);
        let low_norm = low.normalized();
        assert_eq!(low_norm.max_size_mb, 1);
        assert_eq!(low_norm.chunk_size_bytes, 64_000);
        assert_eq!(low_norm.max_file, 10);
        assert_eq!(low_norm.max_size_photo_mb, 1);
        assert!(!low_norm.enable_new_endpoint_upload_photo);
        assert_eq!(low_norm.restricted_ext, vec!["exe", "bat"]);

        let high = ShareFileLimits {
            max_size_mb: 4096,
            chunk_size_bytes: 32 * 1024 * 1024,
            max_file: 999,
            restricted_ext: Vec::new(),
            max_size_photo_mb: 500,
            enable_new_endpoint_upload_photo: true,
            time_undomsg_secs: DEFAULT_TIME_UNDOMSG_SECS,
        };
        assert_eq!(high.max_bytes(), 4096 * 1024 * 1024);
        assert_eq!(high.effective_chunk_size(), 8_388_608);
        assert_eq!(high.effective_max_size_photo_mb(), 100);
        assert!(high.normalized().enable_new_endpoint_upload_photo);

        // Parse array-format restricted_ext_file via apply_login_config.
        let mut s = Session::new().unwrap();
        s.apply_login_config(&serde_json::json!({
            "settings": {
                "features": {
                    "sharefile": {
                        "max_size_share_file_v3": 1024,
                        "chunk_size_file": 2_097_152,
                        "max_file": 20,
                        "max_size_photo": 25,
                        "restricted_ext_file": [".EXE", "bat", " .MSI ", "exe"]
                    },
                    "file_photo_limit": {
                        "enable_new_endpoint_upload_photo": 1
                    }
                }
            }
        }));
        let parsed = s.sharefile_limits();
        assert_eq!(parsed.max_size_mb, 1024);
        assert_eq!(parsed.max_bytes(), 1024 * 1024 * 1024);
        assert_eq!(parsed.effective_chunk_size(), 2_097_152);
        assert_eq!(parsed.max_file, 20);
        assert_eq!(parsed.max_size_photo_mb, 25);
        assert!(parsed.enable_new_endpoint_upload_photo);
        assert_eq!(parsed.restricted_ext, vec!["exe", "bat", "msi"]);

        // Partial server_info update without `sharefile` must preserve existing limits.
        s.apply_server_info(&serde_json::json!({
            "zpw_ws": ["wss://ws2-msg.chat.zalo.me"]
        }));
        assert_eq!(s.sharefile_limits().max_size_mb, 1024);
        assert_eq!(s.sharefile_limits().max_size_photo_mb, 25);
        assert!(s.sharefile_limits().enable_new_endpoint_upload_photo);

        // Parse comma/semicolon-separated string + stringified numbers (preserve > 1024 MB without local ceiling; clamp chunks < 64_000 B).
        s.apply_server_info(&serde_json::json!({
            "settings": r#"{"features":{"sharefile":{"max_size_share_file_v3":"2048","chunk_size_file":"32000","max_file":"15","max_size_photo":"250","restricted_ext_file":".cmd, PS1 ; .vbs;cmd"},"file_photo_limit":{"enable_new_endpoint_upload_photo":0}}}"#
        }));
        let parsed2 = s.sharefile_limits();
        assert_eq!(parsed2.max_size_mb, 2048);
        assert_eq!(parsed2.effective_chunk_size(), 64_000);
        assert_eq!(parsed2.max_file, 15);
        assert_eq!(parsed2.max_size_photo_mb, 100);
        assert!(!parsed2.enable_new_endpoint_upload_photo);
        assert_eq!(parsed2.restricted_ext, vec!["cmd", "ps1", "vbs"]);
    }

    #[test]
    fn zalo_pc_26_11_12_protocol_version_and_user_agent() {
        assert_eq!(ZPW_VER, "697");
        assert_eq!(ZPW_TYPE, "30");
        assert!(ZALO_CLIENT_USER_AGENT.contains("ZaloPC/26.11.12"));
        assert_eq!(DEFAULT_SHAREFILE_CHUNK_SIZE_BYTES, 256_000);
        assert_eq!(MIN_SHAREFILE_CHUNK_SIZE_BYTES, 64_000);
    }

    #[test]
    fn sharefile_limits_prefers_zalo_setttings_wire_spelling_and_parses_photo_flags() {
        let mut s = Session::new().unwrap();
        s.apply_login_config(&serde_json::json!({
            "setttings": {
                "profile": { "name": "Wire Typo Profile" },
                "features": {
                    "sharefile": {
                        "max_size_share_file_v3": 512,
                        "chunk_size_file": 256_000,
                        "max_size_photo": 15,
                        "max_file": 12
                    },
                    "file_photo_limit": {
                        "enable_new_endpoint_upload_photo": true
                    }
                }
            },
            "settings": {
                "profile": { "name": "Fallback Profile" },
                "features": {
                    "sharefile": {
                        "max_size_share_file_v3": 100,
                        "chunk_size_file": 64_000,
                        "max_size_photo": 5
                    },
                    "file_photo_limit": {
                        "enable_new_endpoint_upload_photo": false
                    }
                }
            }
        }));
        assert_eq!(s.profile.display_name, "Wire Typo Profile");
        let limits = s.sharefile_limits();
        assert_eq!(limits.max_size_mb, 512);
        assert_eq!(limits.effective_chunk_size(), 256_000);
        assert_eq!(limits.max_size_photo_mb, 15);
        assert_eq!(limits.max_file, 12);
        assert!(limits.enable_new_endpoint_upload_photo);

        // Updating `file_photo_limit` alone (without `sharefile`) still applies cleanly.
        let mut standalone = ShareFileLimits::default();
        assert!(standalone.apply_from_server_json(&serde_json::json!({
            "setttings": {
                "features": {
                    "file_photo_limit": {
                        "enable_new_endpoint_upload_photo": 1
                    }
                }
            }
        })));
        assert!(standalone.enable_new_endpoint_upload_photo);
        assert_eq!(standalone.max_size_photo_mb, 10);
    }

    #[test]
    fn domains_preserves_server_service_map_v3_across_heal_and_serde_roundtrip() {
        let dir = std::env::temp_dir().join(format!(
            "teza-domains-persist-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let paths = data_dir::StoragePaths::from_dir(&dir).unwrap();

        let mut s = Session::new().unwrap();
        s.set_zpw_sek("sek_domains_token".into());
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        s.apply_login_config(&serde_json::json!({
            "zpw_service_map_v3": {
                "chat": ["https://tt-chat9-wpa.chat.zalo.me", "https://tt-chat8-wpa.chat.zalo.me"],
                "up_file": ["https://tt-photo1-wpa.chat.zalo.me", "https://tt-photo2-wpa.chat.zalo.me"],
                "zcloud_up_file": ["https://tt-zcld-photo1-wpa.chat.zalo.me"],
                "group_board": ["https://groupboard2-wpa.chat.zalo.me"],
                "group_poll": ["https://tt-grouppoll-wpa.chat.zalo.me"],
                "media_store": ["https://mediastore-wpa.chat.zalo.me"],
                "ai_features": ["https://ai-wpa.chat.zalo.me"]
            }
        }));

        // `apply_login_config` calls `heal_from_verified()`, which MUST preserve valid server domains.
        assert_eq!(s.domains.chat, "https://tt-chat9-wpa.chat.zalo.me");
        assert_eq!(s.domains.photo, "https://tt-photo1-wpa.chat.zalo.me");
        assert_eq!(
            s.domains.photo_original,
            "https://tt-zcld-photo1-wpa.chat.zalo.me"
        );
        assert_eq!(
            s.domains.group_board,
            "https://groupboard2-wpa.chat.zalo.me"
        );
        assert_eq!(
            s.domains.group_poll,
            "https://tt-grouppoll-wpa.chat.zalo.me"
        );
        assert_eq!(
            s.domains.candidates("photo"),
            vec![
                "https://tt-photo1-wpa.chat.zalo.me".to_string(),
                "https://tt-photo2-wpa.chat.zalo.me".to_string(),
                "https://tt-files-wpa.chat.zalo.me".to_string(),
            ]
        );
        assert_eq!(s.domains.candidates("up_file"), s.domains.candidates("photo"));
        assert_eq!(
            s.domains.candidates("photo_original"),
            vec![
                "https://tt-zcld-photo1-wpa.chat.zalo.me".to_string(),
                "https://tt-files-wpa.chat.zalo.me".to_string(),
            ]
        );
        assert_eq!(
            s.domains.candidates("zcloud_up_file"),
            s.domains.candidates("photo_original")
        );
        assert_eq!(
            s.domains.candidates("groupboard"),
            vec![
                "https://groupboard2-wpa.chat.zalo.me".to_string(),
                "https://groupboard-wpa.chat.zalo.me".to_string(),
            ]
        );
        assert_eq!(
            s.domains.candidates("group_poll"),
            vec![
                "https://tt-grouppoll-wpa.chat.zalo.me".to_string(),
                "https://tt-group-wpa.chat.zalo.me".to_string(),
            ]
        );
        assert_eq!(
            s.domains.candidates("media_store"),
            vec!["https://mediastore-wpa.chat.zalo.me".to_string()]
        );

        // Save -> load roundtrip preserves server-returned domains and service_map_candidates.
        s.save_to_file(&paths.session_file()).unwrap();
        let loaded = Session::load_from_file(&paths.session_file()).unwrap();
        assert_eq!(loaded.domains.chat, "https://tt-chat9-wpa.chat.zalo.me");
        assert_eq!(loaded.domains.photo, "https://tt-photo1-wpa.chat.zalo.me");
        assert_eq!(
            loaded.domains.photo_original,
            "https://tt-zcld-photo1-wpa.chat.zalo.me"
        );
        assert_eq!(
            loaded.domains.group_board,
            "https://groupboard2-wpa.chat.zalo.me"
        );
        assert_eq!(
            loaded.domains.group_poll,
            "https://tt-grouppoll-wpa.chat.zalo.me"
        );
        assert_eq!(
            loaded.domains.candidates("ai_features"),
            vec!["https://ai-wpa.chat.zalo.me".to_string()]
        );

        // Poisoned persisted `service_map_candidates` and blank/invalid slots are healed on load.
        let raw = std::fs::read_to_string(paths.session_file()).unwrap();
        let mut disk_json: Value = serde_json::from_str(&raw).unwrap();
        disk_json["domains"]["chat"] = serde_json::json!("https://evil.example");
        disk_json["domains"]["photo"] = serde_json::json!("");
        disk_json["domains"]["service_map_candidates"]["media_store"] = serde_json::json!([
            "https://evil.example",
            "http://mediastore-wpa.chat.zalo.me",
            "https://mediastore-wpa.chat.zalo.me/"
        ]);
        std::fs::write(
            paths.session_file(),
            serde_json::to_string_pretty(&disk_json).unwrap(),
        )
        .unwrap();

        let healed = Session::load_from_file(&paths.session_file()).unwrap();
        assert_eq!(healed.domains.chat, "https://tt-chat3-wpa.chat.zalo.me");
        assert_eq!(healed.domains.photo, "https://tt-files-wpa.chat.zalo.me");
        assert_eq!(
            healed.domains.candidates("media_store"),
            vec!["https://mediastore-wpa.chat.zalo.me".to_string()]
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn maybe_decrypt_strict_rejects_undecryptable_ciphertext_on_zero_error_code() {
        let mut s = Session::new().unwrap();
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        let good_ct = crypto::encode_aes(
            s.session_key_bytes(),
            r#"{"error_code":0,"data":{"hello":"teza"}}"#,
        )
        .unwrap();

        // Valid ciphertext decrypts cleanly with both explicit key and `None` (session key).
        let dec = s
            .maybe_decrypt_strict(
                serde_json::json!({ "error_code": 0, "data": good_ct }),
                None,
            )
            .unwrap();
        assert_eq!(dec["data"]["hello"], "teza");

        // Wrong key on encrypted ciphertext with outer error_code=0 returns Protocol(-1).
        let wrong_key_ct = crypto::encode_aes(
            b"fedcba9876543210fedcba9876543210",
            r#"{"error_code":0,"data":{"secret":1}}"#,
        )
        .unwrap();
        let err = s
            .maybe_decrypt_strict(
                serde_json::json!({ "error_code": 0, "data": wrong_key_ct.clone() }),
                None,
            )
            .unwrap_err();
        assert!(matches!(
            err.downcast_ref::<SessionError>(),
            Some(SessionError::Protocol { code: -1, message })
                if message == "Không giải mã được phản hồi máy chủ"
        ));

        // Empty key on encrypted ciphertext with outer error_code=0 also fails strictly.
        let err_empty = s
            .maybe_decrypt_strict(
                serde_json::json!({ "error_code": 0, "data": wrong_key_ct.clone() }),
                Some(&[]),
            )
            .unwrap_err();
        assert!(matches!(
            err_empty.downcast_ref::<SessionError>(),
            Some(SessionError::Protocol { code: -1, .. })
        ));

        // Non-zero outer error_code preserves the server error envelope without failing decrypt.
        let non_zero = s
            .maybe_decrypt_strict(
                serde_json::json!({ "error_code": 114, "error_message": "bad req", "data": wrong_key_ct.clone() }),
                None,
            )
            .unwrap();
        assert_eq!(non_zero["error_code"], 114);

        // Backward-compatible `maybe_decrypt` keeps returning the original envelope on decrypt error.
        let compat = s.maybe_decrypt(
            serde_json::json!({ "error_code": 0, "data": wrong_key_ct }),
            s.session_key_bytes(),
        );
        assert_eq!(compat["error_code"], 0);
    }

    #[test]
    fn apply_login_config_get_server_info_preserves_existing_auth_and_profile() {
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("existing_sek_token".into());
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        s.profile.uid = "900001".into();
        s.profile.display_name = "Alice".into();
        s.profile.avatar = "https://s160-ava-talk.zadn.vn/alice.jpg".into();
        s.profile.send2me_id = "send2me_900001".into();

        // Simulated `getServerInfo` payload without auth tokens or profile fields.
        s.apply_login_config(&serde_json::json!({
            "zpw_sek": "",
            "zpw_enk": "",
            "zpw_service_map_v3": {
                "up_file": ["https://tt-photo7-wpa.chat.zalo.me"]
            },
            "setttings": {
                "features": {
                    "sharefile": {
                        "max_size_share_file_v3": 512,
                        "chunk_size_file": 256_000,
                        "max_size_photo": 20
                    },
                    "file_photo_limit": {
                        "enable_new_endpoint_upload_photo": 1
                    }
                }
            }
        }));

        assert_eq!(s.zpw_sek.as_deref(), Some("existing_sek_token"));
        assert_eq!(
            s.secret_key.as_deref(),
            Some(b"0123456789abcdef0123456789abcdef".as_slice())
        );
        assert_eq!(s.profile.uid, "900001");
        assert_eq!(s.profile.display_name, "Alice");
        assert_eq!(s.profile.avatar, "https://s160-ava-talk.zadn.vn/alice.jpg");
        assert_eq!(s.profile.send2me_id, "send2me_900001");
        assert_eq!(s.domains.photo, "https://tt-photo7-wpa.chat.zalo.me");
        assert_eq!(s.sharefile_limits().max_size_photo_mb, 20);
        assert!(s.sharefile_limits().enable_new_endpoint_upload_photo);
    }

    #[test]
    fn session_save_and_load_persists_sharefile_limits_and_reads_legacy_json() {
        let dir = std::env::temp_dir().join(format!("teza-sf-limits-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        let paths = data_dir::StoragePaths::from_dir(&dir).unwrap();
        let mut s = Session::new().unwrap();
        s.set_zpw_sek("sek_limits_token".into());
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");
        s.apply_server_info(&serde_json::json!({
            "settings": {
                "features": {
                    "sharefile": {
                        "max_size_share_file_v3": 512,
                        "chunk_size_file": 4_194_304,
                        "max_file": 12,
                        "restricted_ext_file": ["exe", "msi"]
                    }
                }
            }
        }));
        s.save_to_file(&paths.session_file()).unwrap();

        let loaded = Session::load_from_file(&paths.session_file()).unwrap();
        let limits = loaded.sharefile_limits();
        assert_eq!(limits.max_size_mb, 512);
        assert_eq!(limits.max_bytes(), 512 * 1024 * 1024);
        assert_eq!(limits.effective_chunk_size(), 4_194_304);
        assert_eq!(limits.max_file, 12);
        assert_eq!(limits.restricted_ext, vec!["exe", "msi"]);

        // Remove `sharefile_limits` from saved JSON to simulate a legacy v0.10 session.json.
        let raw_text = std::fs::read_to_string(paths.session_file()).unwrap();
        let mut val: Value = serde_json::from_str(&raw_text).unwrap();
        val.as_object_mut().unwrap().remove("sharefile_limits");
        std::fs::write(
            paths.session_file(),
            serde_json::to_string_pretty(&val).unwrap(),
        )
        .unwrap();

        let legacy_loaded = Session::load_from_file(&paths.session_file()).unwrap();
        assert_eq!(legacy_loaded.sharefile_limits(), ShareFileLimits::default());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn server_clock_calibration_handles_relay_pc_drift_and_ignores_delayed_ws_pushes() {
        // Simulated relay workstation whose local clock is 3 minutes (180_000ms) FAST.
        let server_utc_sec = 1_796_200_000i64; // 2026-12-02T...
        let date_hdr = chrono::DateTime::<chrono::Utc>::from_timestamp(server_utc_sec, 0)
            .unwrap()
            .to_rfc2822();
        let local_fast_ms = server_utc_sec * 1000 + 180_000;

        // 1. First HTTP Date header immediately detects the -180_000ms offset (safe floor, never future).
        let (off1, prec1) = compute_http_date_clock_update(&date_hdr, local_fast_ms, 0, 0).unwrap();
        assert_eq!(prec1, 1);
        assert_eq!(off1, -180_000);

        // 1b. An NTP-synced local clock within ±1.5s of HTTP Date keeps offset 0 (no +500ms future skew).
        let local_accurate_ms = server_utc_sec * 1000 + 102;
        assert_eq!(
            compute_http_date_clock_update(&date_hdr, local_accurate_ms, 0, 0),
            Some((0, 1))
        );

        // 2. Subsequent HTTP Date within ±1.5s does not jitter precision-2 calibration.
        assert_eq!(
            compute_http_date_clock_update(&date_hdr, local_fast_ms + 300, off1, 2),
            None
        );

        // 3. Live WS push within ±5s refines offset to millisecond precision (tier 2).
        let live_ws_ts = server_utc_sec * 1000 + 420;
        let (off2, prec2) = compute_live_ts_clock_update(live_ws_ts, local_fast_ms, off1, prec1)
            .unwrap();
        assert_eq!(prec2, 2);
        assert_eq!(off2, -179_580);

        // 4. Delayed/replayed WS push from 60 seconds ago is rejected once HTTP Date anchored clock.
        let stale_ws_ts = server_utc_sec * 1000 - 60_000;
        assert_eq!(
            compute_live_ts_clock_update(stale_ws_ts, local_fast_ms, off2, prec2),
            None
        );

        // 5. Invalid/pre-2020 dates are rejected.
        assert_eq!(
            compute_http_date_clock_update("Wed, 01 Jan 2010 00:00:00 GMT", local_fast_ms, 0, 0),
            None
        );
    }

    #[test]
    fn device_imei_persists_across_relogins_and_seeds_from_existing_session() {
        let dir = std::env::temp_dir().join(format!(
            "teza_device_imei_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        let paths = crate::data_dir::StoragePaths::from_dir(&dir).unwrap();
        let imei_file = paths.device_imei_file();

        // First call seeds from existing session IMEI when present
        let seeded = Session::load_or_create_device_imei(
            &imei_file,
            Some("11112222-3333-4444-5555-666677778888"),
        )
        .unwrap();
        assert_eq!(seeded, "11112222-3333-4444-5555-666677778888");

        // Subsequent calls return the persisted IMEI even if a different seed is provided
        let reloaded = Session::load_or_create_device_imei(
            &imei_file,
            Some("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"),
        )
        .unwrap();
        assert_eq!(reloaded, "11112222-3333-4444-5555-666677778888");

        let s = Session::new_with_relay_and_imei(RelayConfig::default(), reloaded.clone()).unwrap();
        assert_eq!(s.imei, reloaded);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn maybe_decrypt_strict_decodes_percent_encoded_aes_and_rejects_bad_percent_ciphertext() {
        let mut s = Session::new().unwrap();
        let key = b"0123456789abcdef0123456789abcdef";
        s.set_zpw_enk("0123456789abcdef0123456789abcdef");

        let ct = crypto::encode_aes(key, r#"{"error_code":0,"data":{"groupMsgs":[{"msgId":"12"}]}}"#)
            .unwrap();
        let pct = ct
            .replace('+', "%2B")
            .replace('/', "%2F")
            .replace('=', "%3D");
        let ok_val = s
            .maybe_decrypt_strict(serde_json::json!({ "error_code": 0, "data": pct }), None)
            .unwrap();
        assert_eq!(
            ok_val.pointer("/data/groupMsgs/0/msgId"),
            Some(&serde_json::json!("12"))
        );

        // Corrupt ciphertext with percent-encoding still recognized as encrypted & rejected strictly
        let bad_key = b"fedcba9876543210fedcba9876543210";
        let wrong_ct = crypto::encode_aes(bad_key, r#"{"error_code":0}"#).unwrap();
        let wrong_pct = wrong_ct
            .replace('+', "%2B")
            .replace('/', "%2F")
            .replace('=', "%3D");
        assert!(looks_like_encrypted_data_b64(&wrong_pct));
        assert!(s
            .maybe_decrypt_strict(
                serde_json::json!({ "error_code": 0, "data": wrong_pct }),
                None
            )
            .is_err());
    }

    #[test]
    fn decode_redirect_location_header_handles_raw_utf8_vietnamese_filenames() {
        let ascii = HeaderValue::from_static("https://dlfl.vn/files/report.pdf");
        assert_eq!(
            Session::decode_redirect_location_header(&ascii).as_deref(),
            Some("https://dlfl.vn/files/report.pdf")
        );

        let raw_utf8 = HeaderValue::from_bytes(
            "https://dlfl.vn/files/Báo Cáo Tháng 12.xlsx".as_bytes(),
        )
        .unwrap();
        // `to_str()` fails on raw UTF-8 >= 0x80, while our decoder percent-encodes safely!
        assert!(raw_utf8.to_str().is_err());
        let decoded = Session::decode_redirect_location_header(&raw_utf8).unwrap();
        assert!(decoded.starts_with("https://dlfl.vn/files/B%C3%A1o%20C%C3%A1o"));
        assert!(decoded.ends_with(".xlsx"));
        let parsed = reqwest::Url::parse(&decoded).unwrap();
        assert_eq!(parsed.host_str(), Some("dlfl.vn"));
    }

    #[test]
    fn seed_zpw_sek_cookies_emits_single_cookie_per_zalo_subdomain() {
        let jar = Jar::default();
        seed_zpw_sek_cookies(&jar, "sek_unique_token_123");
        for raw_url in [
            "https://tt-files-wpa.zaloapp.com/api/message/asyncfile/upload",
            "https://tt-files-wpa.chat.zalo.me/api/message/asyncfile/upload",
            "https://tt-nfiles-wpa.zaloapp.com/api/message/upload/photo",
            "https://tt-chat1-wpa.api.zaloapp.com/api/message/sms",
            "https://wpa.zaloapp.com/api/login/getServerInfo",
            "https://chat.zalo.me/",
        ] {
            let url = reqwest::Url::parse(raw_url).unwrap();
            let header = jar
                .cookies(&url)
                .expect("expected seeded cookie")
                .to_str()
                .unwrap()
                .to_string();
            assert_eq!(
                header.matches("zpw_sek=sek_unique_token_123").count(),
                1,
                "duplicate or missing zpw_sek on {raw_url}: {header}"
            );
            assert_eq!(
                header.matches("_zlang=vi").count(),
                1,
                "duplicate or missing _zlang on {raw_url}: {header}"
            );
        }
    }

    #[tokio::test]
    async fn post_multipart_with_options_sends_nretry_and_connection_close_headers() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let captured = Arc::new(std::sync::Mutex::new(String::new()));
        let cap_srv = captured.clone();

        let server = tokio::spawn(async move {
            if let Ok((mut socket, _)) = listener.accept().await {
                let mut buf = vec![0u8; 4096];
                let n = socket.read(&mut buf).await.unwrap_or(0);
                *cap_srv.lock().unwrap() = String::from_utf8_lossy(&buf[..n]).to_string();
                let body = r#"{"error_code":0,"data":{"fileId":"42"}}"#;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = socket.write_all(resp.as_bytes()).await;
            }
        });

        let session = Session::new().unwrap();
        let allow_local = |u: &str| u.starts_with("http://127.0.0.1:");
        let res = session
            .post_multipart_with_validator_and_options(
                &format!("http://{addr}/retry-chunk"),
                "chunkContent",
                "report.xlsx",
                "application/octet-stream",
                b"xlsx-bytes",
                2,
                true,
                allow_local,
            )
            .await
            .unwrap();
        assert_eq!(res["data"]["fileId"], "42");
        server.await.unwrap();

        let raw_req = captured.lock().unwrap().to_ascii_lowercase();
        assert!(raw_req.contains("nretry: 2\r\n"), "missing nretry header: {raw_req}");
        assert!(
            raw_req.contains("connection: close\r\n"),
            "missing Connection: close header: {raw_req}"
        );
    }
}
