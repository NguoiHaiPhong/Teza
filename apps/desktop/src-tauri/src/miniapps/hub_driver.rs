//! Phase 4 — Desktop `HubDriver` HTTP + WebSocket realtime client for `crates/teza-hub`.
//!
//! Features & security guarantees:
//! - DPAPI-sealed Bearer tokens persisted atomically in `<data_dir>/miniapp_hub_tokens.json`
//!   (tokens are zeroized on drop and redacted in all `Debug` / IPC DTOs).
//! - Hardened HTTP & WebSocket transport honoring `litechat-relay` proxy (SOCKS5h / HTTP CONNECT),
//!   SSRF + DNS-rebinding guards, `redirect::Policy::none()` (no cross-origin token leakage),
//!   and bounded response sizes.
//! - Complete Group Approval, GroupDB CRUD (preserving zero-knowledge E2EE envelopes verbatim),
//!   Challenge-Response verification, and realtime WebSocket event forwarding into
//!   `miniapp://group-updated`.

use std::collections::{BTreeMap, HashMap};
use std::fmt;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::Message;
use zalo_core::data_dir;
use zalo_core::dpapi;
use zalo_core::relay::{reqwest, RelayConfig};

use crate::miniapps::drivers::{GroupDbFilter, GroupDbRecord};
use crate::miniapps::manifest::{
    is_non_public_ip, parse_http_url, parse_ip_literal, validate_app_id, validate_semver,
    MiniAppManifest, ParsedHttpUrl,
};
use crate::miniapps::package::{
    parse_teza_app_zip_bytes, sha256_hex, verify_sha256_hex, PackedMiniApp,
    MAX_PACKAGE_ARCHIVE_BYTES,
};

pub const HUB_TOKENS_FILENAME: &str = "miniapp_hub_tokens.json";
const MAX_HUB_JSON_BYTES: usize = 4 * 1024 * 1024;
const HUB_HTTP_TIMEOUT_SECS: u64 = 15;
const HUB_PACKAGE_TIMEOUT_SECS: u64 = 35;
const HUB_WS_HANDSHAKE_TIMEOUT_SECS: u64 = 15;
const HUB_WS_MAX_BACKOFF_SECS: u64 = 30;

// ============================================================================
// Public DTOs (Exact Contract with Frontend)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MiniAppHubTokenStatusDto {
    pub hub_url: String,
    pub has_token: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MiniAppHubStatusDto {
    pub hub_url: String,
    pub has_token: bool,
    pub reachable: bool,
    pub auth_mode: Option<String>,
    pub e2ee_required: Option<bool>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MiniAppHubChallengeDto {
    pub group_id: String,
    pub challenge_code: String,
    pub expires_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MiniAppHubVerifyResultDto {
    pub group_id: String,
    pub verified: bool,
    pub verified_owner_uid: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppGroupUpdatedEvent {
    pub group_id: String,
    pub event: String,
    pub app_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub collection: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub record_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub op: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub struct HubGroupBinding {
    pub group_id: String,
    pub app_id: String,
    pub version: String,
    pub sha256: String,
    pub status: String,
    pub submitted_by: String,
    pub approved_by: String,
    pub reject_reason: String,
    pub manifest: MiniAppManifest,
    pub manifest_json: String,
    pub download_path: String,
    pub created_at: i64,
    pub updated_at: i64,
}

// ============================================================================
// URL Validation & SSRF / DNS-Rebinding Guard
// ============================================================================

fn is_forbidden_tauri_virtual_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "tauri.localhost"
            | "ipc.localhost"
            | "teza-app.localhost"
            | "teza-media.localhost"
            | "asset.localhost"
    ) || lower.ends_with(".localhost")
}

fn is_always_blocked_hub_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.octets()[0] == 0
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_always_blocked_hub_ip(IpAddr::V4(mapped));
            }
            let segs = v6.segments();
            v6.is_unspecified() || v6.is_multicast() || (segs[0] & 0xffc0) == 0xfe80
        }
    }
}

fn is_loopback_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => v4.is_loopback(),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                mapped.is_loopback()
            } else {
                v6.is_loopback()
            }
        }
    }
}

fn is_explicit_loopback_hub_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if lower == "localhost" {
        return true;
    }
    parse_ip_literal(&lower).is_some_and(is_loopback_ip)
}

fn is_lan_enterprise_hub_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if let Some(ip) = parse_ip_literal(&lower) {
        return !is_loopback_ip(ip) && !is_always_blocked_hub_ip(ip) && is_non_public_ip(ip);
    }
    lower.ends_with(".local") || lower.ends_with(".internal") || lower.ends_with(".lan")
}

/// Validates and canonicalizes a `teza-hub` base URL (`scheme://host[:port]`).
///
/// Security rules:
/// - Only `https://` or `http://` (no userinfo, fragments, traversal, or control chars).
/// - Always blocks Tauri virtual hosts (`tauri.localhost`, `teza-app.localhost`, `*.localhost`)
///   and metadata/link-local/unspecified/multicast IPs (`169.254.0.0/16`, `0.0.0.0/8`, `fe80::/10`).
/// - Public internet hosts MUST use `https://`.
/// - Explicit LAN hosts (`10.x`, `192.168.x`, `.local`/`.internal`/`.lan`) and explicit local
///   self-hosted loopback (`127.0.0.1`, `[::1]`, `localhost`) may use `http://` or `https://`.
pub fn validate_and_canonicalize_hub_url(raw: &str) -> Result<(String, ParsedHttpUrl)> {
    let parsed = parse_http_url(raw)?;
    let host = parsed.host.as_str();

    if is_forbidden_tauri_virtual_host(host) {
        bail!("Hub URL bị chặn truy cập tên miền nội bộ Tauri: '{host}'");
    }

    if let Some(ip) = parse_ip_literal(host) {
        if is_always_blocked_hub_ip(ip) {
            bail!("Hub URL bị chặn địa chỉ link-local/metadata/không hợp lệ: '{ip}'");
        }
    }

    let is_local_or_lan = is_explicit_loopback_hub_host(host) || is_lan_enterprise_hub_host(host);
    if parsed.scheme != "https" && !is_local_or_lan {
        bail!("Hub công cộng bắt buộc dùng HTTPS (HTTP chỉ được phép cho mạng LAN hoặc localhost)");
    }

    let host_formatted = if parsed.host.contains(':') {
        format!("[{}]", parsed.host)
    } else {
        parsed.host.clone()
    };
    let default_port = if parsed.scheme == "https" { 443 } else { 80 };
    let canonical = match parsed.port {
        Some(p) if p != default_port => format!("{}://{}:{}", parsed.scheme, host_formatted, p),
        _ => format!("{}://{}", parsed.scheme, host_formatted),
    };
    Ok((canonical, parsed))
}

fn validate_resolved_hub_ip(ip: IpAddr, parsed: &ParsedHttpUrl) -> Result<()> {
    if is_always_blocked_hub_ip(ip) {
        bail!("Hub DNS phân giải sang IP link-local/metadata bị cấm: '{ip}'");
    }
    if is_loopback_ip(ip) && !is_explicit_loopback_hub_host(&parsed.host) {
        bail!(
            "Tên miền Hub '{}' phân giải sang loopback '{}' (bị chặn chống DNS rebinding)",
            parsed.host,
            ip
        );
    }
    if is_non_public_ip(ip)
        && !is_explicit_loopback_hub_host(&parsed.host)
        && !is_lan_enterprise_hub_host(&parsed.host)
    {
        bail!(
            "Tên miền Hub công cộng '{}' phân giải sang IP riêng tư '{}' (bị chặn chống SSRF)",
            parsed.host,
            ip
        );
    }
    Ok(())
}

fn validate_hub_path_segment(value: &str, label: &str) -> Result<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        bail!("{label} phải từ 1..=128 ký tự");
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
    {
        bail!("{label} chứa ký tự không hợp lệ: '{trimmed}'");
    }
    Ok(trimmed.to_string())
}

fn percent_encode_query_value(raw: &str) -> String {
    use std::fmt::Write as _;

    let mut out = String::with_capacity(raw.len());
    for b in raw.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            let _ = write!(out, "%{b:02X}");
        }
    }
    out
}

// ============================================================================
// DPAPI-Sealed Hub Token Vault
// ============================================================================

/// Zeroized-on-drop wrapper for a decrypted `teza-hub` Bearer token.
#[derive(Clone, PartialEq, Eq)]
pub struct HubBearerToken(String);

impl HubBearerToken {
    pub fn new(raw: String) -> Self {
        Self(raw)
    }

    pub fn as_str(&self) -> &str {
        self.0.as_str()
    }
}

impl Drop for HubBearerToken {
    fn drop(&mut self) {
        // SAFETY: overwriting UTF-8 String bytes with 0x00 keeps valid UTF-8 before deallocation.
        unsafe {
            for b in self.0.as_bytes_mut() {
                std::ptr::write_volatile(b, 0);
            }
        }
        std::sync::atomic::compiler_fence(Ordering::SeqCst);
    }
}

impl fmt::Debug for HubBearerToken {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("HubBearerToken([REDACTED])")
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct StoredHubTokens {
    schema_version: u32,
    #[serde(default)]
    tokens: BTreeMap<String, String>,
}

pub fn hub_tokens_path(data_dir_path: &Path) -> PathBuf {
    data_dir_path.join(HUB_TOKENS_FILENAME)
}

fn load_stored_hub_tokens(data_dir_path: &Path) -> StoredHubTokens {
    let path = hub_tokens_path(data_dir_path);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return StoredHubTokens {
            schema_version: 1,
            tokens: BTreeMap::new(),
        };
    };
    serde_json::from_str(&raw).unwrap_or(StoredHubTokens {
        schema_version: 1,
        tokens: BTreeMap::new(),
    })
}

/// Saves or clears a DPAPI-sealed Bearer token for `hub_url` in `<data_dir>/miniapp_hub_tokens.json`.
pub fn save_hub_token(
    data_dir_path: &Path,
    hub_url: &str,
    token: &str,
) -> Result<MiniAppHubTokenStatusDto> {
    let (canonical, _) = validate_and_canonicalize_hub_url(hub_url)?;
    let mut stored = load_stored_hub_tokens(data_dir_path);
    stored.schema_version = 1;

    let clean_tok = token.trim();
    if clean_tok.is_empty() {
        stored.tokens.remove(&canonical);
    } else {
        if clean_tok.len() > 4096 || clean_tok.bytes().any(|b| b <= 0x20 || b == 0x7f) {
            bail!("Bearer token chứa khoảng trắng hoặc ký tự điều khiển không hợp lệ");
        }
        let sealed = dpapi::protect_secret(clean_tok)
            .context("Không thể mã hóa DPAPI cho Hub Bearer token")?;
        stored.tokens.insert(canonical.clone(), sealed);
    }

    let json = serde_json::to_string_pretty(&stored)?;
    let path = hub_tokens_path(data_dir_path);
    data_dir::write_private_atomic(&path, json.as_bytes())
        .with_context(|| format!("Không thể lưu Hub token tới {}", path.display()))?;

    Ok(MiniAppHubTokenStatusDto {
        has_token: stored.tokens.contains_key(&canonical),
        hub_url: canonical,
    })
}

pub fn has_hub_token(data_dir_path: &Path, hub_url: &str) -> bool {
    let Ok((canonical, _)) = validate_and_canonicalize_hub_url(hub_url) else {
        return false;
    };
    let stored = load_stored_hub_tokens(data_dir_path);
    stored
        .tokens
        .get(&canonical)
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

pub fn load_hub_token(data_dir_path: &Path, hub_url: &str) -> Result<Option<HubBearerToken>> {
    let (canonical, _) = validate_and_canonicalize_hub_url(hub_url)?;
    let stored = load_stored_hub_tokens(data_dir_path);
    let Some(sealed) = stored.tokens.get(&canonical) else {
        return Ok(None);
    };
    if sealed.trim().is_empty() {
        return Ok(None);
    }
    let plain = dpapi::unprotect_secret(sealed)
        .context("Không thể giải mã DPAPI cho Hub Bearer token")?;
    if plain.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(HubBearerToken::new(plain)))
}

/// Returns decrypted tokens keyed by `scheme://host:port` (for Store sources hosted on a private `teza-hub`).
pub fn load_all_hub_tokens_by_origin(data_dir_path: &Path) -> HashMap<String, String> {
    let stored = load_stored_hub_tokens(data_dir_path);
    let mut map = HashMap::new();
    for (url, sealed) in stored.tokens {
        if let Ok((_, parsed)) = validate_and_canonicalize_hub_url(&url) {
            if let Ok(plain) = dpapi::unprotect_secret(&sealed) {
                if !plain.trim().is_empty() {
                    let key = format!(
                        "{}://{}:{}",
                        parsed.scheme,
                        parsed.host,
                        parsed.effective_port()
                    );
                    map.insert(key, plain);
                }
            }
        }
    }
    map
}

// ============================================================================
// Hardened HTTP Client (`HubClient`)
// ============================================================================

#[derive(Clone)]
pub struct HubClient {
    canonical_url: String,
    parsed: ParsedHttpUrl,
    token: Option<HubBearerToken>,
    relay: RelayConfig,
}

impl HubClient {
    pub fn new(
        hub_url: &str,
        token: Option<HubBearerToken>,
        relay: RelayConfig,
    ) -> Result<Self> {
        let (canonical_url, parsed) = validate_and_canonicalize_hub_url(hub_url)?;
        Ok(Self {
            canonical_url,
            parsed,
            token,
            relay,
        })
    }

    pub fn from_data_dir(
        data_dir_path: &Path,
        hub_url: &str,
        relay: RelayConfig,
    ) -> Result<Self> {
        let token = load_hub_token(data_dir_path, hub_url)?;
        Self::new(hub_url, token, relay)
    }

    pub fn canonical_url(&self) -> &str {
        &self.canonical_url
    }

    pub fn has_token(&self) -> bool {
        self.token.is_some()
    }

    async fn build_http_client(&self, timeout_secs: u64) -> Result<reqwest::Client> {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(timeout_secs))
            .user_agent(concat!("TezaHubDriver/", env!("CARGO_PKG_VERSION")));

        if self.relay.enabled {
            builder = self
                .relay
                .apply_to_client_builder(builder)
                .map_err(|e| anyhow!("Cấu hình Relay không hợp lệ: {e}"))?;
        } else {
            let port = self.parsed.effective_port();
            let resolved: Vec<SocketAddr> =
                tokio::net::lookup_host((self.parsed.host.as_str(), port))
                    .await
                    .map_err(|e| {
                        anyhow!(
                            "Không phân giải được DNS cho Hub '{}': {e}",
                            self.parsed.host
                        )
                    })?
                    .collect();
            if resolved.is_empty() {
                bail!("DNS không trả về IP cho Hub '{}'", self.parsed.host);
            }
            for addr in &resolved {
                validate_resolved_hub_ip(addr.ip(), &self.parsed)?;
            }
            builder = builder.resolve_to_addrs(&self.parsed.host, &resolved);
        }

        builder
            .build()
            .map_err(|e| anyhow!("Không khởi tạo được HTTP client cho Hub: {e}"))
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_bytes(
        &self,
        method: reqwest::Method,
        path_and_query: &str,
        body: Option<(Vec<u8>, &'static str)>,
        extra_headers: &[(&str, &str)],
        require_auth: bool,
        max_resp_bytes: usize,
        timeout_secs: u64,
    ) -> Result<(u16, Vec<u8>)> {
        if require_auth && self.token.is_none() {
            bail!("Chưa cấu hình Bearer token cho Teza Hub '{}'", self.canonical_url);
        }

        let client = self.build_http_client(timeout_secs).await?;
        let full_url = format!("{}{}", self.canonical_url, path_and_query);
        let mut req = client.request(method, &full_url);

        if let Some(ref tok) = self.token {
            req = req.header("Authorization", format!("Bearer {}", tok.as_str()));
        }
        for (k, v) in extra_headers {
            req = req.header(*k, *v);
        }
        if let Some((bytes, content_type)) = body {
            req = req.header("Content-Type", content_type).body(bytes);
        }

        let resp = req
            .send()
            .await
            .map_err(|e| anyhow!("Không kết nối được tới Teza Hub '{}': {e}", self.canonical_url))?;
        let status = resp.status().as_u16();
        if let Some(cl) = resp.content_length() {
            if cl as usize > max_resp_bytes {
                bail!("Phản hồi từ Teza Hub vượt quá giới hạn ({max_resp_bytes} bytes)");
            }
        }

        let mut out = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| anyhow!("Lỗi đọc phản hồi từ Teza Hub: {e}"))?;
            if out.len().saturating_add(chunk.len()) > max_resp_bytes {
                bail!("Phản hồi từ Teza Hub vượt quá giới hạn ({max_resp_bytes} bytes)");
            }
            out.extend_from_slice(&chunk);
        }
        Ok((status, out))
    }

    fn extract_hub_error(status: u16, body: &[u8]) -> String {
        if let Ok(val) = serde_json::from_slice::<Value>(body) {
            if let Some(msg) = val.get("message").and_then(Value::as_str) {
                if let Some(code) = val.get("error").and_then(Value::as_str) {
                    return format!("Teza Hub HTTP {status} ({code}): {msg}");
                }
                return format!("Teza Hub HTTP {status}: {msg}");
            }
        }
        format!("Teza Hub trả về HTTP {status}")
    }

    /// Probes `GET /v1/health` and returns status details without throwing on network errors.
    pub async fn health_status(&self) -> MiniAppHubStatusDto {
        match self
            .send_bytes(
                reqwest::Method::GET,
                "/v1/health",
                None,
                &[],
                false,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await
        {
            Ok((200, body)) => match serde_json::from_slice::<Value>(&body) {
                Ok(v) if v.get("ok").and_then(Value::as_bool) == Some(true) => {
                    MiniAppHubStatusDto {
                        hub_url: self.canonical_url.clone(),
                        has_token: self.has_token(),
                        reachable: true,
                        auth_mode: v
                            .get("auth_mode")
                            .and_then(Value::as_str)
                            .map(ToString::to_string),
                        e2ee_required: v.get("e2ee_required").and_then(Value::as_bool),
                        error: None,
                    }
                }
                Ok(_) => MiniAppHubStatusDto {
                    hub_url: self.canonical_url.clone(),
                    has_token: self.has_token(),
                    reachable: false,
                    auth_mode: None,
                    e2ee_required: None,
                    error: Some("Phản hồi /v1/health không đúng chuẩn Teza Hub".into()),
                },
                Err(err) => MiniAppHubStatusDto {
                    hub_url: self.canonical_url.clone(),
                    has_token: self.has_token(),
                    reachable: false,
                    auth_mode: None,
                    e2ee_required: None,
                    error: Some(format!("JSON /v1/health không hợp lệ: {err}")),
                },
            },
            Ok((status, body)) => MiniAppHubStatusDto {
                hub_url: self.canonical_url.clone(),
                has_token: self.has_token(),
                reachable: false,
                auth_mode: None,
                e2ee_required: None,
                error: Some(Self::extract_hub_error(status, &body)),
            },
            Err(err) => MiniAppHubStatusDto {
                hub_url: self.canonical_url.clone(),
                has_token: self.has_token(),
                reachable: false,
                auth_mode: None,
                e2ee_required: None,
                error: Some(err.to_string()),
            },
        }
    }

    pub async fn start_challenge(&self, group_id: &str) -> Result<MiniAppHubChallengeDto> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        let (status, body) = self
            .send_bytes(
                reqwest::Method::POST,
                &format!("/v1/groups/{gid}/challenge"),
                Some((b"{}".to_vec(), "application/json")),
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        Ok(MiniAppHubChallengeDto {
            group_id: val
                .get("group_id")
                .and_then(Value::as_str)
                .unwrap_or(&gid)
                .to_string(),
            challenge_code: val
                .get("challenge_code")
                .and_then(Value::as_str)
                .ok_or_else(|| anyhow!("Hub phản hồi thiếu challenge_code"))?
                .to_string(),
            expires_at: val.get("expires_at").and_then(Value::as_i64).unwrap_or(0),
        })
    }

    pub async fn verify_challenge(
        &self,
        group_id: &str,
        challenge_code: &str,
        owner_uid: Option<&str>,
        admin_uids: &[String],
        proof_message_id: Option<&str>,
    ) -> Result<MiniAppHubVerifyResultDto> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        let payload = json!({
            "challenge_code": challenge_code.trim(),
            "owner_uid": owner_uid,
            "admin_uids": admin_uids,
            "proof_message_id": proof_message_id,
        });
        let (status, body) = self
            .send_bytes(
                reqwest::Method::POST,
                &format!("/v1/groups/{gid}/verify"),
                Some((payload.to_string().into_bytes(), "application/json")),
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let group = val.get("group").cloned().unwrap_or(Value::Null);
        let verified_owner_uid = group
            .get("verified_owner_uid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let verified = !verified_owner_uid.is_empty()
            || val.get("ok").and_then(Value::as_bool).unwrap_or(false);
        Ok(MiniAppHubVerifyResultDto {
            group_id: gid,
            verified,
            verified_owner_uid,
        })
    }

    pub async fn list_group_apps(&self, group_id: &str) -> Result<Vec<HubGroupBinding>> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        let (status, body) = self
            .send_bytes(
                reqwest::Method::GET,
                &format!("/v1/groups/{gid}/apps"),
                None,
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let Some(apps) = val.get("apps").and_then(Value::as_array) else {
            return Ok(Vec::new());
        };
        let mut out = Vec::with_capacity(apps.len());
        for entry in apps {
            if let Ok(binding) = parse_hub_binding(entry) {
                out.push(binding);
            }
        }
        Ok(out)
    }

    pub async fn submit_group_app(
        &self,
        group_id: &str,
        archive_bytes: &[u8],
        expected_sha256: &str,
    ) -> Result<HubGroupBinding> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        if archive_bytes.is_empty() || archive_bytes.len() > MAX_PACKAGE_ARCHIVE_BYTES as usize {
            bail!("Gói .teza-app rỗng hoặc vượt quá giới hạn dung lượng tối đa");
        }
        let (status, body) = self
            .send_bytes(
                reqwest::Method::POST,
                &format!("/v1/groups/{gid}/apps/submit"),
                Some((archive_bytes.to_vec(), "application/octet-stream")),
                &[("X-Teza-Sha256", expected_sha256)],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_PACKAGE_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 && status != 201 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let binding_val = val
            .get("binding")
            .ok_or_else(|| anyhow!("Phản hồi nộp gói từ Hub thiếu trường binding"))?;
        parse_hub_binding(binding_val)
    }

    pub async fn review_group_app(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        expected_sha256: &str,
        approve: bool,
        reject_reason: Option<&str>,
    ) -> Result<HubGroupBinding> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        validate_semver(version)?;
        let payload = json!({
            "app_id": app_id,
            "version": version,
            "expected_sha256": expected_sha256,
            "approve": approve,
            "reject_reason": reject_reason,
        });
        let (status, body) = self
            .send_bytes(
                reqwest::Method::POST,
                &format!("/v1/groups/{gid}/apps/review"),
                Some((payload.to_string().into_bytes(), "application/json")),
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let binding_val = val
            .get("binding")
            .ok_or_else(|| anyhow!("Phản hồi duyệt gói từ Hub thiếu trường binding"))?;
        parse_hub_binding(binding_val)
    }

    pub async fn delete_group_app(
        &self,
        group_id: &str,
        app_id: &str,
        version: Option<&str>,
    ) -> Result<usize> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        let path = match version.map(str::trim).filter(|s| !s.is_empty()) {
            Some(v) => {
                validate_semver(v)?;
                format!("/v1/groups/{gid}/apps/{app_id}?version={v}")
            }
            None => format!("/v1/groups/{gid}/apps/{app_id}"),
        };
        let (status, body) = self
            .send_bytes(
                reqwest::Method::DELETE,
                &path,
                None,
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status == 404 {
            return Ok(0);
        }
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        Ok(val.get("removed").and_then(Value::as_u64).unwrap_or(1) as usize)
    }

    /// Downloads a group `.teza-app` package from the Hub and strictly verifies SHA-256 + archive integrity.
    pub async fn download_group_app(
        &self,
        group_id: &str,
        app_id: &str,
        version: &str,
        expected_sha256: &str,
    ) -> Result<(PackedMiniApp, Vec<u8>)> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        validate_semver(version)?;
        let (status, bytes) = self
            .send_bytes(
                reqwest::Method::GET,
                &format!("/v1/groups/{gid}/apps/{app_id}/{version}.teza-app"),
                None,
                &[],
                true,
                MAX_PACKAGE_ARCHIVE_BYTES as usize,
                HUB_PACKAGE_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &bytes));
        }
        let computed = sha256_hex(&bytes);
        if !verify_sha256_hex(&computed, expected_sha256) {
            bail!(
                "Mã SHA-256 của gói nhóm '{}@{}' tải từ Hub không khớp (mong đợi {}, thực tế {})",
                app_id,
                version,
                expected_sha256,
                computed
            );
        }
        let packed = parse_teza_app_zip_bytes(&bytes)?;
        if packed.manifest.id != app_id || packed.manifest.version != version {
            bail!("Manifest trong gói tải từ Hub không khớp app_id/version đã yêu cầu");
        }
        Ok((packed, bytes))
    }

    pub async fn group_db_put(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
        payload: &Value,
    ) -> Result<GroupDbRecord> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        let col = validate_hub_path_segment(collection, "collection")?;
        let rid = validate_hub_path_segment(record_id, "record_id")?;
        // Send payload JSON verbatim so E2EE envelopes `{ e2ee: true, alg, nonce, ciphertext }` are preserved!
        let body_bytes = serde_json::to_vec(payload)?;
        let (status, body) = self
            .send_bytes(
                reqwest::Method::PUT,
                &format!("/v1/groups/{gid}/db/{app_id}/{col}/{rid}"),
                Some((body_bytes, "application/json")),
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status != 200 && status != 201 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let rec_val = val
            .get("record")
            .ok_or_else(|| anyhow!("Phản hồi GroupDB PUT từ Hub thiếu trường record"))?;
        parse_hub_group_db_record(rec_val)
    }

    pub async fn group_db_get(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
    ) -> Result<Option<GroupDbRecord>> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        let col = validate_hub_path_segment(collection, "collection")?;
        let rid = validate_hub_path_segment(record_id, "record_id")?;
        let (status, body) = self
            .send_bytes(
                reqwest::Method::GET,
                &format!("/v1/groups/{gid}/db/{app_id}/{col}/{rid}"),
                None,
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status == 404 {
            return Ok(None);
        }
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        let val: Value = serde_json::from_slice(&body)?;
        let rec_val = val
            .get("record")
            .ok_or_else(|| anyhow!("Phản hồi GroupDB GET từ Hub thiếu trường record"))?;
        if rec_val
            .get("deleted")
            .and_then(Value::as_bool)
            .unwrap_or(false)
        {
            return Ok(None);
        }
        let rec = parse_hub_group_db_record(rec_val)?;
        Ok(Some(rec))
    }

    pub async fn group_db_list(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        filter: &GroupDbFilter,
    ) -> Result<Vec<GroupDbRecord>> {
        self.group_db_list_paged(group_id, app_id, collection, filter, 500)
            .await
    }

    async fn group_db_list_paged(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        filter: &GroupDbFilter,
        page_limit: usize,
    ) -> Result<Vec<GroupDbRecord>> {
        const MAX_LIST_PAGES: usize = 20;

        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        let col = validate_hub_path_segment(collection, "collection")?;
        let effective_limit = page_limit.clamp(1, 500);

        let mut by_id: HashMap<String, GroupDbRecord> = HashMap::new();
        let mut cursor: Option<(i64, String)> = None;

        for _page in 0..MAX_LIST_PAGES {
            let path = match cursor.as_ref() {
                Some((after_ts, after_rid)) => format!(
                    "/v1/groups/{gid}/db/{app_id}/{col}?limit={effective_limit}&after_updated_at={after_ts}&after_record_id={}",
                    percent_encode_query_value(after_rid)
                ),
                None => format!("/v1/groups/{gid}/db/{app_id}/{col}?limit={effective_limit}"),
            };

            let (status, body) = self
                .send_bytes(
                    reqwest::Method::GET,
                    &path,
                    None,
                    &[],
                    true,
                    MAX_HUB_JSON_BYTES,
                    HUB_HTTP_TIMEOUT_SECS,
                )
                .await?;
            if status != 200 {
                bail!("{}", Self::extract_hub_error(status, &body));
            }
            let val: Value = serde_json::from_slice(&body)?;
            let Some(arr) = val.get("records").and_then(Value::as_array) else {
                break;
            };
            let raw_page_len = arr.len();
            let mut last_cursor: Option<(i64, String)> = None;

            for entry in arr {
                if let (Some(ts), Some(rid)) = (
                    entry.get("updated_at").and_then(Value::as_i64),
                    entry
                        .get("record_id")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty()),
                ) {
                    last_cursor = Some((ts, rid.to_string()));
                }
                if entry
                    .get("deleted")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                {
                    continue;
                }
                if let Ok(rec) = parse_hub_group_db_record(entry) {
                    if let Some(ref pfx) = filter.prefix {
                        if !rec.record_id.starts_with(pfx) {
                            continue;
                        }
                    }
                    if let Some(ref want_actor) = filter.updated_by_uid {
                        if rec.updated_by_uid != *want_actor {
                            continue;
                        }
                    }
                    by_id.insert(rec.record_id.clone(), rec);
                }
            }

            if raw_page_len < effective_limit {
                break;
            }
            let Some(next_cursor) = last_cursor else {
                break;
            };
            if let Some((prev_ts, ref prev_rid)) = cursor {
                if next_cursor.0 < prev_ts
                    || (next_cursor.0 == prev_ts && next_cursor.1 <= *prev_rid)
                {
                    break;
                }
            }
            cursor = Some(next_cursor);
        }

        let mut records: Vec<GroupDbRecord> = by_id.into_values().collect();
        records.sort_by(|a, b| {
            b.updated_at_ms
                .cmp(&a.updated_at_ms)
                .then_with(|| a.record_id.cmp(&b.record_id))
        });
        Ok(records)
    }

    pub async fn group_db_delete(
        &self,
        group_id: &str,
        app_id: &str,
        collection: &str,
        record_id: &str,
    ) -> Result<bool> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        validate_app_id(app_id)?;
        let col = validate_hub_path_segment(collection, "collection")?;
        let rid = validate_hub_path_segment(record_id, "record_id")?;
        let (status, body) = self
            .send_bytes(
                reqwest::Method::DELETE,
                &format!("/v1/groups/{gid}/db/{app_id}/{col}/{rid}"),
                None,
                &[],
                true,
                MAX_HUB_JSON_BYTES,
                HUB_HTTP_TIMEOUT_SECS,
            )
            .await?;
        if status == 404 {
            return Ok(false);
        }
        if status != 200 {
            bail!("{}", Self::extract_hub_error(status, &body));
        }
        Ok(true)
    }
}

fn parse_hub_binding(val: &Value) -> Result<HubGroupBinding> {
    let manifest_val = val
        .get("manifest")
        .ok_or_else(|| anyhow!("Hub binding thiếu manifest"))?;
    let manifest_json = serde_json::to_string(manifest_val)?;
    let manifest = MiniAppManifest::parse_and_validate(&manifest_json)?;

    let app_id = val
        .get("app_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Hub binding thiếu app_id"))?;
    if app_id != manifest.id {
        bail!(
            "Hub binding có app_id '{}' không khớp manifest.id '{}'",
            app_id,
            manifest.id
        );
    }

    let version = val
        .get("version")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| anyhow!("Hub binding thiếu version"))?;
    if version != manifest.version {
        bail!(
            "Hub binding có version '{}' không khớp manifest.version '{}'",
            version,
            manifest.version
        );
    }

    let sha256 = val
        .get("sha256")
        .and_then(Value::as_str)
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| anyhow!("Hub binding thiếu sha256"))?;
    if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("Hub binding có sha256 không hợp lệ (phải là 64 ký tự hex)");
    }

    let status = val
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| anyhow!("Hub binding thiếu status"))?;
    if !matches!(status, "pending" | "approved" | "rejected") {
        bail!("Hub binding có trạng thái status không hợp lệ: '{status}'");
    }

    let approved_by = val
        .get("approved_by")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if status == "approved" && approved_by.is_empty() {
        bail!("Hub binding ở trạng thái 'approved' bắt buộc phải có approved_by");
    }

    Ok(HubGroupBinding {
        group_id: val
            .get("group_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        app_id: app_id.to_string(),
        version: version.to_string(),
        sha256,
        status: status.to_string(),
        submitted_by: val
            .get("submitted_by")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        approved_by,
        reject_reason: val
            .get("reject_reason")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        manifest,
        manifest_json,
        download_path: val
            .get("download_path")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        created_at: val.get("created_at").and_then(Value::as_i64).unwrap_or(0),
        updated_at: val.get("updated_at").and_then(Value::as_i64).unwrap_or(0),
    })
}

fn parse_hub_group_db_record(val: &Value) -> Result<GroupDbRecord> {
    let record_id = val
        .get("record_id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let updated_at_ms = val.get("updated_at").and_then(Value::as_i64).unwrap_or(0);
    Ok(GroupDbRecord {
        collection: val
            .get("collection")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        record_id: record_id.clone(),
        payload: val.get("payload").cloned().unwrap_or(Value::Null),
        updated_by_uid: val
            .get("actor_uid")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        updated_by_name: val
            .get("actor_name")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        updated_at_ms,
        last_event_id: format!("hub_{updated_at_ms}_{record_id}"),
    })
}

// ============================================================================
// WebSocket Realtime Subscription Manager (`groupDb:changed` / `groupApps:changed`)
// ============================================================================

pub type HubEventCallback = Arc<dyn Fn(MiniAppGroupUpdatedEvent) + Send + Sync>;

struct ActiveHubSubscription {
    hub_url: String,
    shutdown_tx: watch::Sender<bool>,
    handle: JoinHandle<()>,
}

#[derive(Default)]
pub struct HubRealtimeManager {
    subs: std::sync::Mutex<HashMap<String, ActiveHubSubscription>>,
}

impl HubRealtimeManager {
    pub fn new() -> Self {
        Self {
            subs: std::sync::Mutex::new(HashMap::new()),
        }
    }

    /// Ensures a live WebSocket subscription is active for `(group_id, hub_url)`.
    /// Replaces any stale subscription if `hub_url` changed.
    pub fn ensure_subscribed(
        &self,
        group_id: &str,
        hub_url: &str,
        token: HubBearerToken,
        relay: RelayConfig,
        on_event: HubEventCallback,
    ) -> Result<()> {
        let gid = validate_hub_path_segment(group_id, "group_id")?;
        let (canonical, parsed) = validate_and_canonicalize_hub_url(hub_url)?;

        let mut map = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = map.get(&gid) {
            if existing.hub_url == canonical && !existing.handle.is_finished() {
                return Ok(());
            }
        }
        if let Some(old) = map.remove(&gid) {
            let _ = old.shutdown_tx.send(true);
            old.handle.abort();
        }

        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let gid_task = gid.clone();
        let canonical_task = canonical.clone();
        let handle = tokio::spawn(async move {
            run_hub_ws_loop(
                gid_task,
                canonical_task,
                parsed,
                token,
                relay,
                on_event,
                shutdown_rx,
            )
            .await;
        });

        map.insert(
            gid,
            ActiveHubSubscription {
                hub_url: canonical,
                shutdown_tx,
                handle,
            },
        );
        Ok(())
    }

    pub fn unsubscribe_group(&self, group_id: &str) {
        let mut map = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(old) = map.remove(group_id.trim()) {
            let _ = old.shutdown_tx.send(true);
            old.handle.abort();
        }
    }

    /// Closes all active WebSocket subscriptions targeting `canonical_hub_url` (used on token rotation/clear).
    pub fn disconnect_hub_url(&self, canonical_hub_url: &str) {
        let target = canonical_hub_url.trim();
        if target.is_empty() {
            return;
        }
        let mut map = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        let to_remove: Vec<String> = map
            .iter()
            .filter(|(_, sub)| sub.hub_url == target)
            .map(|(gid, _)| gid.clone())
            .collect();
        for gid in to_remove {
            if let Some(old) = map.remove(&gid) {
                let _ = old.shutdown_tx.send(true);
                old.handle.abort();
            }
        }
    }

    pub fn stop_all(&self) {
        let mut map = self.subs.lock().unwrap_or_else(|e| e.into_inner());
        for (_, sub) in map.drain() {
            let _ = sub.shutdown_tx.send(true);
            sub.handle.abort();
        }
    }
}

fn build_ws_url(canonical_http_url: &str, group_id: &str) -> String {
    let ws_base = if let Some(rest) = canonical_http_url.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = canonical_http_url.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        canonical_http_url.to_string()
    };
    format!("{ws_base}/v1/ws?group_id={group_id}")
}

fn parse_hub_ws_event(text: &str) -> Option<MiniAppGroupUpdatedEvent> {
    let val: Value = serde_json::from_str(text).ok()?;
    let event_name = val.get("event").and_then(Value::as_str)?;
    if event_name != "groupDb:changed" && event_name != "groupApps:changed" {
        return None;
    }
    Some(MiniAppGroupUpdatedEvent {
        group_id: val.get("group_id").and_then(Value::as_str)?.to_string(),
        event: event_name.to_string(),
        app_id: val
            .get("app_id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string(),
        collection: val
            .get("collection")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        record_id: val
            .get("record_id")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        op: val.get("op").and_then(Value::as_str).map(ToString::to_string),
        status: val
            .get("status")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        updated_at: val.get("updated_at").and_then(Value::as_i64).unwrap_or(0),
    })
}

enum WsStopReason {
    Shutdown,
    AuthRejected,
    Retryable,
}

async fn run_hub_ws_loop(
    group_id: String,
    canonical_url: String,
    parsed: ParsedHttpUrl,
    token: HubBearerToken,
    relay: RelayConfig,
    on_event: HubEventCallback,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let mut backoff_secs = 2u64;
    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let outcome = run_hub_ws_once(
            &group_id,
            &canonical_url,
            &parsed,
            &token,
            &relay,
            &on_event,
            &mut shutdown_rx,
        )
        .await;
        match outcome {
            WsStopReason::Shutdown | WsStopReason::AuthRejected => break,
            WsStopReason::Retryable => {
                tokio::select! {
                    _ = shutdown_rx.changed() => {
                        if *shutdown_rx.borrow() {
                            break;
                        }
                    }
                    _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
                }
                backoff_secs = (backoff_secs * 2).min(HUB_WS_MAX_BACKOFF_SECS);
            }
        }
    }
}

async fn run_hub_ws_once(
    group_id: &str,
    canonical_url: &str,
    parsed: &ParsedHttpUrl,
    token: &HubBearerToken,
    relay: &RelayConfig,
    on_event: &HubEventCallback,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> WsStopReason {
    let ws_url = build_ws_url(canonical_url, group_id);
    let Ok(mut req) = ws_url.clone().into_client_request() else {
        return WsStopReason::AuthRejected;
    };
    let Ok(auth_val) = HeaderValue::from_str(&format!("Bearer {}", token.as_str())) else {
        return WsStopReason::AuthRejected;
    };
    req.headers_mut().insert(AUTHORIZATION, auth_val);

    if relay.enabled {
        let port = parsed.effective_port();
        if parsed.scheme == "https" {
            let Ok(tls) = relay.connect_tls(&parsed.host, port).await else {
                return WsStopReason::Retryable;
            };
            match tokio::time::timeout(
                Duration::from_secs(HUB_WS_HANDSHAKE_TIMEOUT_SECS),
                tokio_tungstenite::client_async(req, tls),
            )
            .await
            {
                Ok(Ok((ws, _))) => pump_hub_ws_stream(ws, on_event, shutdown_rx).await,
                Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 =>
                {
                    WsStopReason::AuthRejected
                }
                _ => WsStopReason::Retryable,
            }
        } else {
            let Ok(tcp) = relay.connect_tcp(&parsed.host, port).await else {
                return WsStopReason::Retryable;
            };
            match tokio::time::timeout(
                Duration::from_secs(HUB_WS_HANDSHAKE_TIMEOUT_SECS),
                tokio_tungstenite::client_async(req, tcp),
            )
            .await
            {
                Ok(Ok((ws, _))) => pump_hub_ws_stream(ws, on_event, shutdown_rx).await,
                Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 =>
                {
                    WsStopReason::AuthRejected
                }
                _ => WsStopReason::Retryable,
            }
        }
    } else {
        // Validate resolved DNS IPs and pin TCP directly to those validated SocketAddrs (zero DNS-rebinding TOCTOU).
        let port = parsed.effective_port();
        let Ok(addrs_iter) = tokio::net::lookup_host((parsed.host.as_str(), port)).await else {
            return WsStopReason::Retryable;
        };
        let addrs: Vec<SocketAddr> = addrs_iter.collect();
        if addrs.is_empty()
            || addrs
                .iter()
                .any(|a| validate_resolved_hub_ip(a.ip(), parsed).is_err())
        {
            return WsStopReason::AuthRejected;
        }
        let Ok(Ok(tcp)) = tokio::time::timeout(
            Duration::from_secs(HUB_WS_HANDSHAKE_TIMEOUT_SECS),
            tokio::net::TcpStream::connect(addrs.as_slice()),
        )
        .await
        else {
            return WsStopReason::Retryable;
        };
        if parsed.scheme == "https" {
            match tokio::time::timeout(
                Duration::from_secs(HUB_WS_HANDSHAKE_TIMEOUT_SECS),
                tokio_tungstenite::client_async_tls_with_config(req, tcp, None, None),
            )
            .await
            {
                Ok(Ok((ws, _))) => pump_hub_ws_stream(ws, on_event, shutdown_rx).await,
                Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 =>
                {
                    WsStopReason::AuthRejected
                }
                _ => WsStopReason::Retryable,
            }
        } else {
            match tokio::time::timeout(
                Duration::from_secs(HUB_WS_HANDSHAKE_TIMEOUT_SECS),
                tokio_tungstenite::client_async(req, tcp),
            )
            .await
            {
                Ok(Ok((ws, _))) => pump_hub_ws_stream(ws, on_event, shutdown_rx).await,
                Ok(Err(tokio_tungstenite::tungstenite::Error::Http(resp)))
                    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 =>
                {
                    WsStopReason::AuthRejected
                }
                _ => WsStopReason::Retryable,
            }
        }
    }
}

async fn pump_hub_ws_stream<S>(
    mut ws: tokio_tungstenite::WebSocketStream<S>,
    on_event: &HubEventCallback,
    shutdown_rx: &mut watch::Receiver<bool>,
) -> WsStopReason
where
    S: tokio::io::AsyncRead + tokio::io::AsyncWrite + Unpin,
{
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = ws.close(None).await;
                    return WsStopReason::Shutdown;
                }
            }
            frame = ws.next() => {
                match frame {
                    Some(Ok(Message::Text(txt))) => {
                        if let Some(ev) = parse_hub_ws_event(&txt) {
                            (on_event)(ev);
                        }
                    }
                    Some(Ok(Message::Ping(data))) => {
                        if ws.send(Message::Pong(data)).await.is_err() {
                            return WsStopReason::Retryable;
                        }
                    }
                    Some(Ok(Message::Pong(_))) | Some(Ok(Message::Binary(_))) => {}
                    Some(Ok(Message::Close(_))) | Some(Err(_)) | None => {
                        return WsStopReason::Retryable;
                    }
                    _ => {}
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    use teza_hub::config::{AuthMode, HubConfig};
    use teza_hub::server::start_hub_server;
    use tokio::sync::mpsc;

    use crate::miniapps::builtins::{pack_builtin_miniapp, BUILTIN_ID_OVERTIME_REGISTER};

    fn unique_temp_dir(label: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "teza-hub-driver-test-{label}-{}-{nanos}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn hub_url_validation_and_dpapi_token_vault_enforce_security() {
        // Reject Tauri internal virtual hosts, metadata IPs, and public HTTP
        for bad in [
            "http://tauri.localhost",
            "https://teza-app.localhost",
            "http://169.254.169.254",
            "http://0.0.0.0:8788",
            "http://hub.public-example.com",
            "file:///etc/passwd",
            "https://user:pass@hub.example.com",
        ] {
            assert!(
                validate_and_canonicalize_hub_url(bad).is_err(),
                "expected reject for {bad}"
            );
        }

        // Accept HTTPS public, LAN HTTP, and explicit local loopback
        assert_eq!(
            validate_and_canonicalize_hub_url("https://hub.example.com/v1/extra")
                .unwrap()
                .0,
            "https://hub.example.com"
        );
        assert_eq!(
            validate_and_canonicalize_hub_url("http://10.0.1.25:8788/")
                .unwrap()
                .0,
            "http://10.0.1.25:8788"
        );
        assert_eq!(
            validate_and_canonicalize_hub_url("http://127.0.0.1:8788")
                .unwrap()
                .0,
            "http://127.0.0.1:8788"
        );

        // DNS rebinding guard: enterprise .local host resolving to IPv4 or IPv4-mapped IPv6 loopback is rejected
        let (_, lan_parsed) = validate_and_canonicalize_hub_url("http://hub.corp.local:8788").unwrap();
        assert!(validate_resolved_hub_ip("127.0.0.1".parse().unwrap(), &lan_parsed).is_err());
        assert!(validate_resolved_hub_ip("::ffff:127.0.0.1".parse().unwrap(), &lan_parsed).is_err());
        assert!(validate_resolved_hub_ip("169.254.169.254".parse().unwrap(), &lan_parsed).is_err());
        assert!(validate_resolved_hub_ip("10.0.1.25".parse().unwrap(), &lan_parsed).is_ok());

        // DPAPI seals token at rest (never plaintext on disk) and redacts Debug
        let dir = unique_temp_dir("dpapi");
        let saved = save_hub_token(&dir, "http://127.0.0.1:8788", "super_secret_hub_tok_999")
            .unwrap();
        assert!(saved.has_token);
        let raw_file = std::fs::read_to_string(hub_tokens_path(&dir)).unwrap();
        assert!(!raw_file.contains("super_secret_hub_tok_999"));

        let loaded = load_hub_token(&dir, "http://127.0.0.1:8788")
            .unwrap()
            .unwrap();
        assert_eq!(loaded.as_str(), "super_secret_hub_tok_999");
        assert_eq!(format!("{loaded:?}"), "HubBearerToken([REDACTED])");

        // Clearing token removes entry
        let cleared = save_hub_token(&dir, "http://127.0.0.1:8788", "").unwrap();
        assert!(!cleared.has_token);
        assert!(!has_hub_token(&dir, "http://127.0.0.1:8788"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn hub_driver_full_e2e_against_live_teza_hub_http_e2ee_and_ws() {
        let dir = unique_temp_dir("e2e");
        let hub_dir = dir.join("hub_data");
        let client_dir = dir.join("client_data");
        std::fs::create_dir_all(&client_dir).unwrap();

        let bootstrap_token = "teza_bootstrap_admin_secret_0001";
        let cfg = HubConfig {
            listen: "127.0.0.1:0".parse().unwrap(),
            data_dir: hub_dir,
            auth_mode: AuthMode::Challenge,
            admin_bootstrap_token: Some(bootstrap_token.to_string()),
            ..Default::default()
        };

        let hub = start_hub_server(cfg).await.unwrap();
        let hub_url = format!("http://127.0.0.1:{}", hub.local_addr().port());

        // Provision a group owner & a member via admin API
        let raw_http = reqwest::Client::new();
        let owner_res: Value = raw_http
            .post(format!("{hub_url}/v1/admin/users"))
            .header("Authorization", format!("Bearer {bootstrap_token}"))
            .json(&json!({ "uid": "u_owner", "display_name": "Group Owner", "is_system_admin": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let owner_token = owner_res["token"].as_str().unwrap().to_string();

        let member_res: Value = raw_http
            .post(format!("{hub_url}/v1/admin/users"))
            .header("Authorization", format!("Bearer {bootstrap_token}"))
            .json(&json!({ "uid": "u_member", "display_name": "Team Member", "is_system_admin": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let member_token = member_res["token"].as_str().unwrap().to_string();

        // Save owner token via DPAPI vault & create HubClient
        save_hub_token(&client_dir, &hub_url, &owner_token).unwrap();
        let owner_client =
            HubClient::from_data_dir(&client_dir, &hub_url, RelayConfig::default()).unwrap();
        let member_client = HubClient::new(
            &hub_url,
            Some(HubBearerToken::new(member_token.clone())),
            RelayConfig::default(),
        )
        .unwrap();

        // 1. Health status probe
        let status = owner_client.health_status().await;
        assert!(status.reachable, "err={:?}", status.error);
        assert!(status.has_token);
        assert_eq!(status.auth_mode.as_deref(), Some("challenge"));
        assert_eq!(status.e2ee_required, Some(false));

        // 2. Challenge-Response ownership verification (owner & deputy flows using owner_uid = None)
        let deputy_res: Value = raw_http
            .post(format!("{hub_url}/v1/admin/users"))
            .header("Authorization", format!("Bearer {bootstrap_token}"))
            .json(&json!({ "uid": "u_deputy", "display_name": "Deputy Admin", "is_system_admin": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let deputy_token = deputy_res["token"].as_str().unwrap().to_string();
        let deputy_client = HubClient::new(
            &hub_url,
            Some(HubBearerToken::new(deputy_token)),
            RelayConfig::default(),
        )
        .unwrap();

        let ch = owner_client.start_challenge("g_hub_e2e").await.unwrap();
        assert!(
            ch.challenge_code.starts_with("TEZA-HUB-VERIFY-"),
            "unexpected challenge_code: {}",
            ch.challenge_code
        );
        let ver = owner_client
            .verify_challenge(
                "g_hub_e2e",
                &ch.challenge_code,
                None,
                &["u_deputy".to_string()],
                Some("msg_pin_1"),
            )
            .await
            .unwrap();
        assert!(ver.verified);
        assert_eq!(ver.verified_owner_uid, "u_owner");

        // Deputy admin re-challenge & verify with `owner_uid = None` MUST succeed and preserve `verified_owner_uid = "u_owner"`.
        let ch_dep = deputy_client.start_challenge("g_hub_e2e").await.unwrap();
        let ver_dep = deputy_client
            .verify_challenge(
                "g_hub_e2e",
                &ch_dep.challenge_code,
                None,
                &["u_deputy".to_string()],
                Some("msg_pin_2"),
            )
            .await
            .unwrap();
        assert!(ver_dep.verified);
        assert_eq!(ver_dep.verified_owner_uid, "u_owner");

        // Add u_member to g_hub_e2e membership
        let mem_put = raw_http
            .put(format!("{hub_url}/v1/groups/g_hub_e2e/members"))
            .header("Authorization", format!("Bearer {owner_token}"))
            .json(&json!({ "add": ["u_member"] }))
            .send()
            .await
            .unwrap();
        assert_eq!(mem_put.status().as_u16(), 200);

        // 3. Subscribe WebSocket realtime listener for member
        let (ev_tx, mut ev_rx) = mpsc::unbounded_channel::<MiniAppGroupUpdatedEvent>();
        let ws_mgr = HubRealtimeManager::new();
        ws_mgr
            .ensure_subscribed(
                "g_hub_e2e",
                &hub_url,
                HubBearerToken::new(member_token),
                RelayConfig::default(),
                Arc::new(move |ev| {
                    let _ = ev_tx.send(ev);
                }),
            )
            .unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;

        // 4. Member submits Overtime Mini App -> pending; Owner approves -> approved; Download + SHA-256 verified
        let (packed, archive_bytes) = pack_builtin_miniapp(BUILTIN_ID_OVERTIME_REGISTER).unwrap();
        let submitted = member_client
            .submit_group_app("g_hub_e2e", &archive_bytes, &packed.sha256)
            .await
            .unwrap();
        assert_eq!(submitted.status, "pending");

        let ev_submit = tokio::time::timeout(Duration::from_secs(3), ev_rx.recv())
            .await
            .expect("groupApps submit ws timeout")
            .unwrap();
        assert_eq!(ev_submit.event, "groupApps:changed");
        assert_eq!(ev_submit.app_id, BUILTIN_ID_OVERTIME_REGISTER);

        let approved = owner_client
            .review_group_app(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                &packed.manifest.version,
                &packed.sha256,
                true,
                None,
            )
            .await
            .unwrap();
        assert_eq!(approved.status, "approved");

        let ev_approve = tokio::time::timeout(Duration::from_secs(3), ev_rx.recv())
            .await
            .expect("groupApps approve ws timeout")
            .unwrap();
        assert_eq!(ev_approve.event, "groupApps:changed");
        assert_eq!(ev_approve.status.as_deref(), Some("approved"));

        let listed = member_client.list_group_apps("g_hub_e2e").await.unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].sha256, packed.sha256);

        let (dl_packed, _) = member_client
            .download_group_app(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                &packed.manifest.version,
                &packed.sha256,
            )
            .await
            .unwrap();
        assert_eq!(dl_packed.manifest.id, BUILTIN_ID_OVERTIME_REGISTER);

        // Wrong expected SHA-256 on download fails
        assert!(
            member_client
                .download_group_app(
                    "g_hub_e2e",
                    BUILTIN_ID_OVERTIME_REGISTER,
                    &packed.manifest.version,
                    &"f".repeat(64),
                )
                .await
                .is_err()
        );

        // 5. GroupDB CRUD (plaintext + E2EE envelope preserved verbatim) + WS realtime event
        let put_plain = member_client
            .group_db_put(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                "ot_01",
                &json!({ "date": "2026-12-03", "hours": 2.5, "status": "pending" }),
            )
            .await
            .unwrap();
        assert_eq!(put_plain.record_id, "ot_01");
        assert_eq!(put_plain.payload["hours"], 2.5);

        let ev_db = tokio::time::timeout(Duration::from_secs(3), ev_rx.recv())
            .await
            .expect("groupDb ws timeout")
            .unwrap();
        assert_eq!(ev_db.event, "groupDb:changed");
        assert_eq!(ev_db.collection.as_deref(), Some("requests"));
        assert_eq!(ev_db.record_id.as_deref(), Some("ot_01"));

        let e2ee_envelope = json!({
            "e2ee": true,
            "alg": "AES-256-GCM",
            "nonce": "MTIzNDU2Nzg5MDEy",
            "ciphertext": "ZW5jcnlwdGVkX3BheWxvYWQ="
        });
        let put_e2ee = owner_client
            .group_db_put(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                "ot_e2ee",
                &e2ee_envelope,
            )
            .await
            .unwrap();
        assert_eq!(put_e2ee.payload, e2ee_envelope);

        let got_e2ee = member_client
            .group_db_get(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                "ot_e2ee",
            )
            .await
            .unwrap()
            .unwrap();
        assert_eq!(got_e2ee.payload, e2ee_envelope);

        let all_recs = member_client
            .group_db_list(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                &GroupDbFilter::default(),
            )
            .await
            .unwrap();
        assert_eq!(all_recs.len(), 2);

        assert!(member_client
            .group_db_delete(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                "ot_01"
            )
            .await
            .unwrap());
        assert!(member_client
            .group_db_get(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                "requests",
                "ot_01"
            )
            .await
            .unwrap()
            .is_none());

        // Delete app binding as owner
        let removed = owner_client
            .delete_group_app(
                "g_hub_e2e",
                BUILTIN_ID_OVERTIME_REGISTER,
                Some(&packed.manifest.version),
            )
            .await
            .unwrap();
        assert_eq!(removed, 1);

        ws_mgr.stop_all();
        hub.wait_for_shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_hub_binding_rejects_mismatched_ids_versions_invalid_sha_and_unknown_status() {
        let valid_manifest = json!({
            "schemaVersion": 1,
            "id": "vn.teza.hub-binding-test",
            "name": "Binding Test",
            "version": "1.2.3",
            "scope": "group",
            "placements": ["side-panel"],
            "entry": "index.html",
            "permissions": ["theme:read", "group:db"],
            "networkAllowlist": []
        });
        let valid_sha = "a".repeat(64);

        let valid_json = json!({
            "group_id": "g_1",
            "app_id": "vn.teza.hub-binding-test",
            "version": "1.2.3",
            "sha256": valid_sha,
            "status": "approved",
            "submitted_by": "u_member",
            "approved_by": "u_owner",
            "manifest": valid_manifest,
        });
        let parsed = parse_hub_binding(&valid_json).unwrap();
        assert_eq!(parsed.app_id, "vn.teza.hub-binding-test");
        assert_eq!(parsed.version, "1.2.3");
        assert_eq!(parsed.status, "approved");

        // Mismatched app_id vs manifest.id -> Err
        let mut bad_app = valid_json.clone();
        bad_app["app_id"] = json!("vn.teza.other-app");
        assert!(parse_hub_binding(&bad_app).is_err());

        // Mismatched version vs manifest.version -> Err
        let mut bad_ver = valid_json.clone();
        bad_ver["version"] = json!("9.9.9");
        assert!(parse_hub_binding(&bad_ver).is_err());

        // Missing or invalid SHA-256 -> Err
        let mut empty_sha = valid_json.clone();
        empty_sha["sha256"] = json!("");
        assert!(parse_hub_binding(&empty_sha).is_err());

        let mut short_sha = valid_json.clone();
        short_sha["sha256"] = json!("deadbeef");
        assert!(parse_hub_binding(&short_sha).is_err());

        let mut non_hex_sha = valid_json.clone();
        non_hex_sha["sha256"] = json!("z".repeat(64));
        assert!(parse_hub_binding(&non_hex_sha).is_err());

        // Unknown / tampered status -> Err
        let mut bad_status = valid_json.clone();
        bad_status["status"] = json!("force_approved");
        assert!(parse_hub_binding(&bad_status).is_err());

        // Approved status with empty approved_by -> Err
        let mut no_approver = valid_json.clone();
        no_approver["approved_by"] = json!("");
        assert!(parse_hub_binding(&no_approver).is_err());

        // Pending status with empty approved_by -> Ok
        let mut pending = valid_json.clone();
        pending["status"] = json!("pending");
        pending["approved_by"] = json!("");
        assert_eq!(parse_hub_binding(&pending).unwrap().status, "pending");
    }

    #[tokio::test]
    async fn hub_driver_group_db_list_paged_fetches_all_pages_without_truncation() {
        let dir = unique_temp_dir("paged_list");
        let hub_dir = dir.join("hub_data");
        let bootstrap_token = "teza_bootstrap_admin_secret_paged_01";
        let cfg = HubConfig {
            listen: "127.0.0.1:0".parse().unwrap(),
            data_dir: hub_dir,
            auth_mode: AuthMode::Challenge,
            admin_bootstrap_token: Some(bootstrap_token.to_string()),
            ..Default::default()
        };

        let hub = start_hub_server(cfg).await.unwrap();
        let hub_url = format!("http://127.0.0.1:{}", hub.local_addr().port());
        let raw_http = reqwest::Client::new();

        let user_res: Value = raw_http
            .post(format!("{hub_url}/v1/admin/users"))
            .header("Authorization", format!("Bearer {bootstrap_token}"))
            .json(&json!({ "uid": "u_paged", "display_name": "Paged User", "is_system_admin": false }))
            .send()
            .await
            .unwrap()
            .json()
            .await
            .unwrap();
        let user_token = user_res["token"].as_str().unwrap().to_string();

        let mem_put = raw_http
            .put(format!("{hub_url}/v1/groups/g_paged/members"))
            .header("Authorization", format!("Bearer {bootstrap_token}"))
            .json(&json!({ "member_uids": ["u_paged"] }))
            .send()
            .await
            .unwrap();
        assert_eq!(mem_put.status().as_u16(), 200);

        let client = HubClient::new(
            &hub_url,
            Some(HubBearerToken::new(user_token)),
            RelayConfig::default(),
        )
        .unwrap();

        for i in 1..=12usize {
            let rid = format!("item_{i:02}");
            client
                .group_db_put(
                    "g_paged",
                    BUILTIN_ID_OVERTIME_REGISTER,
                    "entries",
                    &rid,
                    &json!({ "seq": i }),
                )
                .await
                .unwrap();
        }

        let listed = client
            .group_db_list_paged(
                "g_paged",
                BUILTIN_ID_OVERTIME_REGISTER,
                "entries",
                &GroupDbFilter::default(),
                5,
            )
            .await
            .unwrap();
        assert_eq!(listed.len(), 12);
        let mut ids: Vec<String> = listed.into_iter().map(|r| r.record_id).collect();
        ids.sort();
        let expected: Vec<String> = (1..=12).map(|i| format!("item_{i:02}")).collect();
        assert_eq!(ids, expected);

        hub.wait_for_shutdown().await;
        let _ = std::fs::remove_dir_all(&dir);
    }
}
