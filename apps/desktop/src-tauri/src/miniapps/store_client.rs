//! Phase 3 — Teza Store multi-source registry client.
//!
//! Supports official signed Teza Store catalogs + custom enterprise Store URLs
//! (including self-hosted `teza-hub` registries), persisted privately in
//! `<data_dir>/miniapp_store_sources.json`.
//!
//! Security guarantees:
//! - Hardened HTTP transport honoring `litechat-relay`, manual redirect re-validation,
//!   DNS-rebinding IP guard + pinned socket addresses, and strict body caps (2 MiB JSON / 10 MiB `.teza-app`).
//! - Mandatory constant-time SHA-256 verification on every downloaded package.
//! - Mandatory `minisign-verify` signature check on official sources and any custom source
//!   that configures a `public_key`.
//! - Permission-escalation detection comparing existing installed/approved manifests against
//!   candidate Store versions (blocks silent upgrades adding sensitive permissions or new
//!   `networkAllowlist` entries unless explicitly confirmed).

use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use zalo_core::data_dir;
use zalo_core::relay::{reqwest, RelayConfig};

use crate::miniapps::builtins::{
    pack_builtin_miniapp, BUILTIN_ID_BILL_SPLIT, BUILTIN_ID_OVERTIME_REGISTER,
    BUILTIN_ID_QUICK_QUOTE, BUILTIN_ID_THREAD_NOTES, BUILTIN_MINIAPPS,
};
use crate::miniapps::drafts::validate_draft_file_map;
use crate::miniapps::manifest::{
    is_always_blocked_ip, is_internal_tauri_or_localhost_host, is_non_public_ip, parse_http_url,
    parse_ip_literal, validate_app_id, validate_semver, MiniAppManifest, ParsedHttpUrl,
};
use crate::miniapps::package::{
    parse_teza_app_zip_bytes, sha256_hex, verify_sha256_hex, PackedMiniApp,
    MAX_PACKAGE_ARCHIVE_BYTES,
};

pub const STORE_SOURCES_FILENAME: &str = "miniapp_store_sources.json";
pub const OFFICIAL_STORE_SOURCE_ID: &str = "official-teza-store";
pub const OFFICIAL_STORE_SOURCE_NAME: &str = "Teza Official Store";
pub const OFFICIAL_STORE_URL: &str =
    "https://github.com/NguoiHaiPhong/teza-miniapps/releases/latest/download/registry.json";
/// Official Teza Store Minisign Ed25519 public key (base64, locked against tampering).
pub const OFFICIAL_STORE_MINISIGN_PUBLIC_KEY: &str =
    "RWSrK+bDeaXowYDLqm2em4Zg3wzrym/TyiLZzCU2AgUyoDP5QeHN4vLM";

pub const MAX_STORE_SOURCES: usize = 32;
pub const MAX_REGISTRY_JSON_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_STORE_REDIRECTS: usize = 5;
const STORE_HTTP_TIMEOUT_SECS: u64 = 20;
const STORE_DOWNLOAD_TIMEOUT_SECS: u64 = 45;

fn default_true() -> bool {
    true
}

fn now_epoch_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MiniAppStoreSourceDto {
    pub id: String,
    pub name: String,
    pub url: String,
    pub public_key: String,
    pub official: bool,
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppStoreSourceInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub url: String,
    #[serde(default, alias = "publicKey")]
    pub public_key: Option<String>,
    #[serde(default)]
    pub official: Option<bool>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppStoreCatalogItemDto {
    pub source_id: String,
    pub source_name: String,
    pub official: bool,
    pub app_id: String,
    pub name: String,
    pub version: String,
    pub author: String,
    pub description: String,
    pub category: String,
    pub scope: String,
    pub placements: Vec<String>,
    pub permissions: Vec<String>,
    pub network_allowlist: Vec<String>,
    pub sha256: String,
    pub download_url: String,
    pub minisign_sig: String,
    pub signed: bool,
    pub published_at: i64,
    pub installed_version: Option<String>,
    pub update_available: bool,
    pub requires_permission_reapproval: bool,
    pub added_permissions: Vec<String>,
    pub added_network_allowlist: Vec<String>,
    pub is_builtin: bool,
    pub manifest: MiniAppManifest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MiniAppStoreCatalogDto {
    pub sources: Vec<MiniAppStoreSourceDto>,
    pub items: Vec<MiniAppStoreCatalogItemDto>,
    pub fetched_at: i64,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PermissionEscalationReport {
    pub requires_permission_reapproval: bool,
    pub added_permissions: Vec<String>,
    pub added_network_allowlist: Vec<String>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct StoreFetchOptions {
    /// Only enabled inside unit/integration tests so local ephemeral HTTP servers on `127.0.0.1` can be tested
    /// without relaxing production SSRF rules.
    pub allow_loopback_for_tests: bool,
}

#[derive(Debug, Serialize, Deserialize)]
struct StoredStoreSources {
    schema_version: u32,
    sources: Vec<MiniAppStoreSourceDto>,
}

pub fn default_official_store_source() -> MiniAppStoreSourceDto {
    MiniAppStoreSourceDto {
        id: OFFICIAL_STORE_SOURCE_ID.to_string(),
        name: OFFICIAL_STORE_SOURCE_NAME.to_string(),
        url: OFFICIAL_STORE_URL.to_string(),
        public_key: OFFICIAL_STORE_MINISIGN_PUBLIC_KEY.to_string(),
        official: true,
        enabled: true,
    }
}

pub fn store_sources_path(data_dir_path: &Path) -> PathBuf {
    data_dir_path.join(STORE_SOURCES_FILENAME)
}

fn validate_source_id(id: &str) -> Result<()> {
    let trimmed = id.trim();
    if trimmed.len() < 2 || trimmed.len() > 64 {
        bail!("Store source id phải có độ dài 2..=64 ký tự");
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'_' | b'.'))
    {
        bail!("Store source id chỉ được chứa ký tự thường [a-z0-9._-]: '{trimmed}'");
    }
    if trimmed.contains("..") {
        bail!("Store source id không được chứa '..'");
    }
    Ok(())
}

fn slugify_source_name(name: &str, idx: usize) -> String {
    let mut slug = String::new();
    let mut last_dash = false;
    for ch in name.chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            slug.push(lower);
            last_dash = false;
        } else if !last_dash && !slug.is_empty() {
            slug.push('-');
            last_dash = true;
        }
        if slug.len() >= 40 {
            break;
        }
    }
    let clean = slug.trim_matches('-');
    if clean.len() >= 2 {
        clean.to_string()
    } else {
        format!("custom-store-{}", idx + 1)
    }
}

fn is_enterprise_private_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    if let Some(ip) = parse_ip_literal(&lower) {
        return !is_always_blocked_ip(ip) && is_non_public_ip(ip);
    }
    lower.ends_with(".local") || lower.ends_with(".internal") || lower.ends_with(".lan")
}

fn is_explicit_loopback_literal(host: &str) -> bool {
    match parse_ip_literal(host) {
        Some(IpAddr::V4(v4)) => v4.is_loopback(),
        Some(IpAddr::V6(v6)) => v6.is_loopback(),
        None => false,
    }
}

/// Validates a Store URL (either `registry.json` or `.teza-app` download target) against SSRF & scheme policies.
pub fn validate_store_url(
    raw_url: &str,
    is_official: bool,
    opts: StoreFetchOptions,
) -> Result<ParsedHttpUrl> {
    let parsed = parse_http_url(raw_url)?;
    let host = parsed.host.as_str();

    if is_internal_tauri_or_localhost_host(host) {
        bail!("URL Store bị chặn truy cập tên miền nội bộ/localhost: '{host}'");
    }

    if let Some(ip) = parse_ip_literal(host) {
        if opts.allow_loopback_for_tests && !is_official && ip.is_loopback() {
            return Ok(parsed);
        }
        if is_always_blocked_ip(ip) {
            bail!("URL Store bị chặn địa chỉ loopback/link-local/metadata: '{ip}'");
        }
        if is_official && is_non_public_ip(ip) {
            bail!("Nguồn Store chính thức không được trỏ tới IP nội bộ: '{ip}'");
        }
    }

    if is_official {
        if parsed.scheme != "https" {
            bail!("Nguồn Store chính thức bắt buộc dùng HTTPS");
        }
        if is_enterprise_private_host(host) {
            bail!("Nguồn Store chính thức không được dùng tên miền mạng nội bộ: '{host}'");
        }
    } else {
        let is_lan_or_test_loopback = is_enterprise_private_host(host)
            || (opts.allow_loopback_for_tests && is_explicit_loopback_literal(host));
        if parsed.scheme != "https" && !is_lan_or_test_loopback {
            bail!("Nguồn Store công cộng bắt buộc dùng HTTPS (HTTP chỉ được phép cho mạng LAN doanh nghiệp)");
        }
    }

    Ok(parsed)
}

fn validate_resolved_store_ip(
    ip: IpAddr,
    parsed_url: &ParsedHttpUrl,
    is_official: bool,
    opts: StoreFetchOptions,
) -> Result<()> {
    if opts.allow_loopback_for_tests
        && !is_official
        && is_explicit_loopback_literal(&parsed_url.host)
        && ip.is_loopback()
    {
        return Ok(());
    }
    if is_always_blocked_ip(ip) {
        bail!("Bị chặn kết nối tới IP loopback/link-local/metadata (chống DNS rebinding): '{ip}'");
    }
    if is_official && is_non_public_ip(ip) {
        bail!("Nguồn Store chính thức không được phân giải sang IP riêng tư: '{ip}'");
    }
    if !is_official && !is_enterprise_private_host(&parsed_url.host) && is_non_public_ip(ip) {
        bail!("Tên miền công cộng '{0}' phân giải sang IP nội bộ '{ip}' (bị chặn chống SSRF)", parsed_url.host);
    }
    Ok(())
}

/// Verify a Minisign Ed25519 signature over raw package bytes.
pub fn verify_minisign_signature(
    public_key_b64: &str,
    signature_text: &str,
    package_bytes: &[u8],
) -> Result<()> {
    let pk = minisign_verify::PublicKey::from_base64(public_key_b64.trim())
        .map_err(|e| anyhow!("Khóa công khai Minisign không hợp lệ: {e:?}"))?;
    let sig = minisign_verify::Signature::decode(signature_text.trim())
        .map_err(|e| anyhow!("Định dạng chữ ký Minisign không hợp lệ: {e:?}"))?;
    pk.verify(package_bytes, &sig, false)
        .map_err(|e| anyhow!("Xác minh chữ ký Minisign thất bại: {e:?}"))?;
    Ok(())
}

/// Validates and normalizes a list of Store sources, locking official source URL & key.
pub fn normalize_and_validate_store_sources(
    inputs: Vec<MiniAppStoreSourceInput>,
    opts: StoreFetchOptions,
) -> Result<Vec<MiniAppStoreSourceDto>> {
    if inputs.len() > MAX_STORE_SOURCES {
        bail!("Vượt quá giới hạn tối đa {MAX_STORE_SOURCES} nguồn Store");
    }

    let mut out = Vec::with_capacity(inputs.len().max(1));
    let mut seen_ids = HashSet::new();
    let mut has_official = false;

    for (idx, item) in inputs.into_iter().enumerate() {
        let raw_id = item
            .id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_ascii_lowercase)
            .unwrap_or_else(|| slugify_source_name(&item.name, idx));

        if raw_id == OFFICIAL_STORE_SOURCE_ID {
            has_official = true;
            if !seen_ids.insert(OFFICIAL_STORE_SOURCE_ID.to_string()) {
                bail!("Trùng nguồn Store chính thức");
            }
            let mut official = default_official_store_source();
            official.enabled = item.enabled;
            out.push(official);
            continue;
        }

        validate_source_id(&raw_id)?;
        if !seen_ids.insert(raw_id.clone()) {
            bail!("Trùng mã nguồn Store: '{raw_id}'");
        }

        let name = item.name.trim();
        if name.is_empty() || name.chars().count() > 128 {
            bail!("Tên nguồn Store phải từ 1..=128 ký tự");
        }
        if name.chars().any(|c| c.is_control()) {
            bail!("Tên nguồn Store chứa ký tự điều khiển không hợp lệ");
        }

        let url = item.url.trim();
        let _ = validate_store_url(url, false, opts)?;

        let pubkey = item.public_key.as_deref().unwrap_or("").trim().to_string();
        if !pubkey.is_empty() {
            minisign_verify::PublicKey::from_base64(&pubkey)
                .map_err(|e| anyhow!("Khóa công khai Minisign của nguồn '{name}' không hợp lệ: {e:?}"))?;
        }

        // Custom sources can never self-promote to `official = true`.
        let _ = item.official;
        out.push(MiniAppStoreSourceDto {
            id: raw_id,
            name: name.to_string(),
            url: url.to_string(),
            public_key: pubkey,
            official: false,
            enabled: item.enabled,
        });
    }

    if !has_official {
        out.insert(0, default_official_store_source());
    }

    Ok(out)
}

pub fn load_store_sources(data_dir_path: &Path) -> Vec<MiniAppStoreSourceDto> {
    let path = store_sources_path(data_dir_path);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return vec![default_official_store_source()];
    };
    let Ok(parsed) = serde_json::from_str::<StoredStoreSources>(&raw) else {
        return vec![default_official_store_source()];
    };
    let inputs: Vec<MiniAppStoreSourceInput> = parsed
        .sources
        .into_iter()
        .map(|s| MiniAppStoreSourceInput {
            id: Some(s.id),
            name: s.name,
            url: s.url,
            public_key: Some(s.public_key),
            official: Some(s.official),
            enabled: s.enabled,
        })
        .collect();
    normalize_and_validate_store_sources(inputs, StoreFetchOptions::default())
        .unwrap_or_else(|_| vec![default_official_store_source()])
}

pub fn save_store_sources(
    data_dir_path: &Path,
    inputs: Vec<MiniAppStoreSourceInput>,
    opts: StoreFetchOptions,
) -> Result<Vec<MiniAppStoreSourceDto>> {
    let normalized = normalize_and_validate_store_sources(inputs, opts)?;
    let payload = StoredStoreSources {
        schema_version: 1,
        sources: normalized.clone(),
    };
    let json = serde_json::to_string_pretty(&payload)?;
    let path = store_sources_path(data_dir_path);
    data_dir::write_private_atomic(&path, json.as_bytes())
        .with_context(|| format!("Không thể lưu cấu hình nguồn Store tới {}", path.display()))?;
    Ok(normalized)
}

/// SemVer 2.0 comparison (`MAJOR.MINOR.PATCH[-prerelease]`).
pub fn compare_semver(a: &str, b: &str) -> Ordering {
    fn parse_parts(v: &str) -> ((u64, u64, u64), Option<Vec<&str>>) {
        let without_build = v.split_once('+').map(|(l, _)| l).unwrap_or(v);
        let (core, pre) = match without_build.split_once('-') {
            Some((c, p)) => (c, Some(p.split('.').collect::<Vec<_>>())),
            None => (without_build, None),
        };
        let mut nums = core.split('.').map(|s| s.parse::<u64>().unwrap_or(0));
        let major = nums.next().unwrap_or(0);
        let minor = nums.next().unwrap_or(0);
        let patch = nums.next().unwrap_or(0);
        ((major, minor, patch), pre)
    }

    let (ca, pa) = parse_parts(a.trim());
    let (cb, pb) = parse_parts(b.trim());
    match ca.cmp(&cb) {
        Ordering::Equal => match (pa, pb) {
            (None, None) => Ordering::Equal,
            (None, Some(_)) => Ordering::Greater,
            (Some(_), None) => Ordering::Less,
            (Some(la), Some(lb)) => {
                for (sa, sb) in la.iter().zip(lb.iter()) {
                    let ord = match (sa.parse::<u64>(), sb.parse::<u64>()) {
                        (Ok(na), Ok(nb)) => na.cmp(&nb),
                        (Ok(_), Err(_)) => Ordering::Less,
                        (Err(_), Ok(_)) => Ordering::Greater,
                        (Err(_), Err(_)) => sa.cmp(sb),
                    };
                    if ord != Ordering::Equal {
                        return ord;
                    }
                }
                la.len().cmp(&lb.len())
            }
        },
        other => other,
    }
}

/// Evaluates whether upgrading from `existing` to `candidate` introduces any new sensitive permission
/// or new `networkAllowlist` entry requiring explicit user re-approval.
pub fn evaluate_permission_escalation(
    existing: Option<&MiniAppManifest>,
    candidate: &MiniAppManifest,
) -> PermissionEscalationReport {
    let Some(old) = existing else {
        return PermissionEscalationReport {
            requires_permission_reapproval: false,
            added_permissions: Vec::new(),
            added_network_allowlist: Vec::new(),
        };
    };

    let old_perms: HashSet<_> = old.permissions.iter().copied().collect();
    let mut added_permissions = Vec::new();
    for perm in &candidate.permissions {
        if perm.is_sensitive() && !old_perms.contains(perm) {
            added_permissions.push(perm.as_str().to_string());
        }
    }

    let old_net: HashSet<String> = old
        .network_allowlist
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let mut added_network_allowlist = Vec::new();
    for entry in &candidate.network_allowlist {
        let norm = entry.trim().to_ascii_lowercase();
        if !norm.is_empty() && !old_net.contains(&norm) {
            added_network_allowlist.push(entry.trim().to_string());
        }
    }

    let requires_permission_reapproval =
        !added_permissions.is_empty() || !added_network_allowlist.is_empty();
    PermissionEscalationReport {
        requires_permission_reapproval,
        added_permissions,
        added_network_allowlist,
    }
}

fn builtin_category(app_id: &str) -> &'static str {
    match app_id {
        BUILTIN_ID_THREAD_NOTES => "personal",
        BUILTIN_ID_QUICK_QUOTE => "business",
        BUILTIN_ID_BILL_SPLIT => "utility",
        BUILTIN_ID_OVERTIME_REGISTER => "hr",
        _ => "utility",
    }
}

fn normalize_store_category(raw: Option<&str>, scope: &str) -> String {
    let val = raw.unwrap_or("").trim().to_ascii_lowercase();
    match val.as_str() {
        "personal" | "group" | "hr" | "business" | "utility" => val,
        "admin" | "human_resources" => "hr".to_string(),
        "sales" | "finance" | "commerce" => "business".to_string(),
        "productivity" | "tools" => "utility".to_string(),
        _ => {
            if scope == "group" {
                "group".to_string()
            } else {
                "utility".to_string()
            }
        }
    }
}

fn origin_key(parsed: &ParsedHttpUrl) -> String {
    format!("{}://{}:{}", parsed.scheme, parsed.host, parsed.effective_port())
}

fn resolve_download_url(source_url: &str, raw_download: &str) -> Result<String> {
    let trimmed = raw_download.trim();
    if trimmed.is_empty() {
        bail!("Thiếu đường dẫn tải gói Mini App");
    }
    if trimmed.starts_with("https://") || trimmed.starts_with("http://") {
        return Ok(trimmed.to_string());
    }
    let base = reqwest::Url::parse(source_url.trim())
        .map_err(|e| anyhow!("URL nguồn Store không hợp lệ: {e}"))?;
    let joined = base
        .join(trimmed)
        .map_err(|e| anyhow!("Không thể ghép đường dẫn tải '{trimmed}': {e}"))?;
    Ok(joined.to_string())
}

/// Hardened HTTP GET honoring `RelayConfig`, manual SSRF-checked redirects,
/// DNS-rebinding IP pinning, and strict streamed response byte limit.
pub async fn fetch_store_bytes_hardened(
    initial_url: &str,
    is_official: bool,
    relay: &RelayConfig,
    bearer_token: Option<&str>,
    max_bytes: usize,
    timeout_secs: u64,
    opts: StoreFetchOptions,
) -> Result<Vec<u8>> {
    let initial_parsed = validate_store_url(initial_url, is_official, opts)?;
    let initial_origin = origin_key(&initial_parsed);
    let mut current_url = initial_url.trim().to_string();
    let mut current_parsed = initial_parsed;

    for hop in 0..=MAX_STORE_REDIRECTS {
        let mut builder = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(timeout_secs))
            .user_agent(concat!("TezaMiniAppStore/", env!("CARGO_PKG_VERSION")));

        if relay.enabled {
            builder = relay
                .apply_to_client_builder(builder)
                .map_err(|e| anyhow!("Cấu hình Relay không hợp lệ: {e}"))?;
        } else {
            let port = current_parsed.effective_port();
            let resolved: Vec<SocketAddr> =
                tokio::net::lookup_host((current_parsed.host.as_str(), port))
                    .await
                    .map_err(|e| anyhow!("Không phân giải được DNS cho '{}': {e}", current_parsed.host))?
                    .collect();
            if resolved.is_empty() {
                bail!("DNS không trả về địa chỉ IP cho '{}'", current_parsed.host);
            }
            for addr in &resolved {
                validate_resolved_store_ip(addr.ip(), &current_parsed, is_official, opts)?;
            }
            builder = builder.resolve_to_addrs(&current_parsed.host, &resolved);
        }

        let client = builder
            .build()
            .map_err(|e| anyhow!("Không khởi tạo được HTTP client cho Store: {e}"))?;

        let mut req_builder = client.get(&current_url);
        // Never leak Authorization tokens across origins on redirect!
        if let Some(tok) = bearer_token {
            let clean = tok.trim();
            if !clean.is_empty() && origin_key(&current_parsed) == initial_origin {
                req_builder = req_builder.header("Authorization", format!("Bearer {clean}"));
            }
        }

        let resp = req_builder
            .send()
            .await
            .map_err(|e| anyhow!("Không tải được từ '{}': {e}", current_url))?;
        let status = resp.status();

        if status.is_redirection() {
            if hop >= MAX_STORE_REDIRECTS {
                bail!("Quá số lần chuyển hướng tối đa ({MAX_STORE_REDIRECTS}) khi tải từ Store");
            }
            let Some(loc) = resp.headers().get(reqwest::header::LOCATION) else {
                bail!("Phản hồi chuyển hướng HTTP {} thiếu header Location", status.as_u16());
            };
            let loc_str = loc
                .to_str()
                .map_err(|_| anyhow!("Header Location không hợp lệ"))?;
            let next_url = resolve_download_url(&current_url, loc_str)?;
            current_parsed = validate_store_url(&next_url, is_official, opts)?;
            current_url = next_url;
            continue;
        }

        if !status.is_success() {
            bail!("Máy chủ Store trả về HTTP {}", status.as_u16());
        }

        if let Some(cl) = resp.content_length() {
            if cl as usize > max_bytes {
                bail!(
                    "Dung lượng phản hồi ({cl} bytes) vượt quá giới hạn cho phép ({max_bytes} bytes)"
                );
            }
        }

        let mut body = Vec::new();
        let mut stream = resp.bytes_stream();
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| anyhow!("Lỗi đọc dữ liệu tải về: {e}"))?;
            if body.len().saturating_add(chunk.len()) > max_bytes {
                bail!("Dữ liệu tải về vượt quá giới hạn tối đa ({max_bytes} bytes)");
            }
            body.extend_from_slice(&chunk);
        }
        return Ok(body);
    }

    bail!("Không hoàn tất được yêu cầu tải từ Store")
}

#[derive(Debug, Deserialize)]
struct RemoteRegistryDoc {
    #[serde(default)]
    apps: Vec<RemoteRegistryAppEntry>,
}

#[derive(Debug, Deserialize)]
struct RemoteRegistryAppEntry {
    #[serde(alias = "appId", alias = "app_id")]
    id: String,
    version: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    author: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    category: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    sha256: String,
    #[serde(default, alias = "minisignSig", alias = "minisign_sig")]
    minisign_sig: String,
    #[serde(default, alias = "downloadPath", alias = "download_path", alias = "downloadUrl", alias = "download_url")]
    download_url: String,
    #[serde(default, alias = "publishedAt", alias = "published_at")]
    published_at: i64,
    #[serde(default)]
    manifest: Option<Value>,
}

fn build_builtin_catalog_items(
    source: &MiniAppStoreSourceDto,
    installed_manifests: &HashMap<String, MiniAppManifest>,
) -> Vec<MiniAppStoreCatalogItemDto> {
    let mut out = Vec::new();
    for builtin in BUILTIN_MINIAPPS {
        let Ok((packed, _)) = pack_builtin_miniapp(builtin.id) else {
            continue;
        };
        let manifest = packed.manifest;
        let existing = installed_manifests.get(&manifest.id);
        let esc = evaluate_permission_escalation(existing, &manifest);
        let installed_version = existing.map(|m| m.version.clone());
        let update_available = installed_version
            .as_deref()
            .map(|v| compare_semver(&manifest.version, v) == Ordering::Greater)
            .unwrap_or(false);

        out.push(MiniAppStoreCatalogItemDto {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            official: true,
            app_id: manifest.id.clone(),
            name: manifest.name.clone(),
            version: manifest.version.clone(),
            author: manifest.author.clone(),
            description: manifest.description.clone(),
            category: builtin_category(&manifest.id).to_string(),
            scope: manifest.scope.as_str().to_string(),
            placements: manifest
                .placements
                .iter()
                .map(|p| p.as_str().to_string())
                .collect(),
            permissions: manifest
                .permissions
                .iter()
                .map(|p| p.as_str().to_string())
                .collect(),
            network_allowlist: manifest.network_allowlist.clone(),
            sha256: packed.sha256,
            download_url: format!("builtin://{}", manifest.id),
            minisign_sig: String::new(),
            signed: true,
            published_at: 0,
            installed_version,
            update_available,
            requires_permission_reapproval: esc.requires_permission_reapproval,
            added_permissions: esc.added_permissions,
            added_network_allowlist: esc.added_network_allowlist,
            is_builtin: true,
            manifest,
        });
    }
    out
}

fn parse_remote_registry_items(
    source: &MiniAppStoreSourceDto,
    raw_bytes: &[u8],
    installed_manifests: &HashMap<String, MiniAppManifest>,
    opts: StoreFetchOptions,
) -> Result<Vec<MiniAppStoreCatalogItemDto>> {
    let doc: RemoteRegistryDoc = serde_json::from_slice(raw_bytes)
        .map_err(|e| anyhow!("Định dạng registry.json không hợp lệ: {e}"))?;
    let mut items = Vec::new();
    for entry in doc.apps {
        if validate_app_id(entry.id.trim()).is_err() || validate_semver(entry.version.trim()).is_err() {
            continue;
        }
        let sha_clean = entry.sha256.trim().to_ascii_lowercase();
        if sha_clean.len() != 64 || !sha_clean.bytes().all(|b| b.is_ascii_hexdigit()) {
            continue;
        }

        let manifest: MiniAppManifest = match entry.manifest {
            Some(mval) => {
                let Ok(raw_m) = serde_json::to_string(&mval) else {
                    continue;
                };
                match MiniAppManifest::parse_and_validate(&raw_m) {
                    Ok(m) if m.id == entry.id.trim() && m.version == entry.version.trim() => m,
                    _ => continue,
                }
            }
            None => continue,
        };

        let resolved_url = match resolve_download_url(&source.url, &entry.download_url) {
            Ok(u) if validate_store_url(&u, source.official, opts).is_ok() => u,
            _ => continue,
        };

        let existing = installed_manifests.get(&manifest.id);
        let esc = evaluate_permission_escalation(existing, &manifest);
        let installed_version = existing.map(|m| m.version.clone());
        let update_available = installed_version
            .as_deref()
            .map(|v| compare_semver(&manifest.version, v) == Ordering::Greater)
            .unwrap_or(false);

        let sig_trimmed = entry.minisign_sig.trim().to_string();
        let signed = !source.public_key.trim().is_empty() && !sig_trimmed.is_empty();
        let scope_str = entry
            .scope
            .as_deref()
            .filter(|s| matches!(*s, "personal" | "group" | "both"))
            .unwrap_or(manifest.scope.as_str())
            .to_string();
        let category = normalize_store_category(entry.category.as_deref(), &scope_str);

        items.push(MiniAppStoreCatalogItemDto {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            official: source.official,
            app_id: manifest.id.clone(),
            name: entry
                .name
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| manifest.name.clone()),
            version: manifest.version.clone(),
            author: entry
                .author
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| manifest.author.clone()),
            description: entry
                .description
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| manifest.description.clone()),
            category,
            scope: scope_str,
            placements: manifest
                .placements
                .iter()
                .map(|p| p.as_str().to_string())
                .collect(),
            permissions: manifest
                .permissions
                .iter()
                .map(|p| p.as_str().to_string())
                .collect(),
            network_allowlist: manifest.network_allowlist.clone(),
            sha256: sha_clean,
            download_url: resolved_url,
            minisign_sig: sig_trimmed,
            signed,
            published_at: entry.published_at,
            installed_version,
            update_available,
            requires_permission_reapproval: esc.requires_permission_reapproval,
            added_permissions: esc.added_permissions,
            added_network_allowlist: esc.added_network_allowlist,
            is_builtin: false,
            manifest,
        });
    }
    Ok(items)
}

/// Fetches catalog items across enabled Store sources (or one selected `source_id`),
/// merging official built-in catalog apps and tagging permission escalations.
pub async fn fetch_store_catalog(
    sources: &[MiniAppStoreSourceDto],
    filter_source_id: Option<&str>,
    installed_manifests: &HashMap<String, MiniAppManifest>,
    relay: &RelayConfig,
    bearer_tokens_by_origin: &HashMap<String, String>,
    opts: StoreFetchOptions,
) -> MiniAppStoreCatalogDto {
    let mut items: Vec<MiniAppStoreCatalogItemDto> = Vec::new();
    let mut errors: Vec<String> = Vec::new();
    let filter = filter_source_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    for source in sources {
        if !source.enabled {
            continue;
        }
        if let Some(target_id) = filter {
            if source.id != target_id {
                continue;
            }
        }

        let mut source_items: Vec<MiniAppStoreCatalogItemDto> = Vec::new();
        if source.official {
            source_items.extend(build_builtin_catalog_items(source, installed_manifests));
        }

        let token = parse_http_url(&source.url)
            .ok()
            .and_then(|p| bearer_tokens_by_origin.get(&origin_key(&p)))
            .map(String::as_str);

        match fetch_store_bytes_hardened(
            &source.url,
            source.official,
            relay,
            token,
            MAX_REGISTRY_JSON_BYTES,
            STORE_HTTP_TIMEOUT_SECS,
            opts,
        )
        .await
        {
            Ok(bytes) => match parse_remote_registry_items(source, &bytes, installed_manifests, opts) {
                Ok(remote_items) => {
                    for remote in remote_items {
                        if let Some(builtin_idx) = source_items
                            .iter()
                            .position(|i| i.is_builtin && i.app_id == remote.app_id)
                        {
                            // Remote signed official entry with version >= embedded built-in supersedes
                            // the offline fallback so the Store shows a single canonical GitHub entry.
                            if remote.signed
                                && compare_semver(&remote.version, &source_items[builtin_idx].version)
                                    != Ordering::Less
                            {
                                source_items[builtin_idx] = remote;
                                continue;
                            }
                        }
                        if let Some(existing_idx) = source_items
                            .iter()
                            .position(|i| i.app_id == remote.app_id && i.version == remote.version)
                        {
                            // Keep built-in metadata unless remote entry is signed or non-official.
                            if !source_items[existing_idx].is_builtin || remote.signed {
                                source_items[existing_idx] = remote;
                            }
                        } else {
                            source_items.push(remote);
                        }
                    }
                }
                Err(err) => {
                    errors.push(format!("{}: {err}", source.name));
                }
            },
            Err(err) => {
                // Built-in catalog stays available even when offline; surface error clearly for transparency.
                errors.push(format!("{}: {err}", source.name));
            }
        }

        items.extend(source_items);
    }

    MiniAppStoreCatalogDto {
        sources: sources.to_vec(),
        items,
        fetched_at: now_epoch_ms(),
        errors,
    }
}

/// Downloads and cryptographically verifies a Store package (SHA-256 + Minisign + manifest + static lint).
pub async fn download_and_verify_store_package(
    source: &MiniAppStoreSourceDto,
    item: &MiniAppStoreCatalogItemDto,
    relay: &RelayConfig,
    bearer_token: Option<&str>,
    opts: StoreFetchOptions,
) -> Result<(PackedMiniApp, Vec<u8>)> {
    if item.is_builtin && item.download_url.starts_with("builtin://") {
        let (packed, archive_bytes) = pack_builtin_miniapp(&item.app_id)?;
        if !verify_sha256_hex(&packed.sha256, &item.sha256) {
            bail!("Mã SHA-256 của gói tích hợp '{}' không khớp", item.app_id);
        }
        return Ok((packed, archive_bytes));
    }

    let require_minisign = source.official || !source.public_key.trim().is_empty();
    if require_minisign {
        if source.public_key.trim().is_empty() {
            bail!(
                "Nguồn Store '{}' thiếu khóa công khai Minisign bắt buộc",
                source.name
            );
        }
        if item.minisign_sig.trim().is_empty() {
            bail!(
                "Gói '{}@{}' từ nguồn '{}' thiếu chữ ký số Minisign bắt buộc",
                item.app_id,
                item.version,
                source.name
            );
        }
    }

    // P0-1: NEVER forward a source's Hub Bearer token to a cross-origin download URL.
    let scoped_bearer = match (
        parse_http_url(&source.url).ok(),
        parse_http_url(&item.download_url).ok(),
    ) {
        (Some(src_p), Some(dl_p)) if origin_key(&src_p) == origin_key(&dl_p) => bearer_token,
        _ => None,
    };

    let archive_bytes = fetch_store_bytes_hardened(
        &item.download_url,
        source.official,
        relay,
        scoped_bearer,
        MAX_PACKAGE_ARCHIVE_BYTES as usize,
        STORE_DOWNLOAD_TIMEOUT_SECS,
        opts,
    )
    .await?;

    let computed_sha = sha256_hex(&archive_bytes);
    if !verify_sha256_hex(&computed_sha, &item.sha256) {
        bail!(
            "Xác minh SHA-256 thất bại cho '{}@{}' (mong đợi {}, thực tế {})",
            item.app_id,
            item.version,
            item.sha256,
            computed_sha
        );
    }

    if require_minisign {
        verify_minisign_signature(&source.public_key, &item.minisign_sig, &archive_bytes)?;
    }

    let packed = parse_teza_app_zip_bytes(&archive_bytes)?;
    if packed.manifest.id != item.app_id || packed.manifest.version != item.version {
        bail!(
            "Nội dung manifest.json trong gói ({}@{}) không khớp danh mục Store ({}@{})",
            packed.manifest.id,
            packed.manifest.version,
            item.app_id,
            item.version
        );
    }

    // Prevent registry-vs-archive bait-and-switch: scope, permissions, and networkAllowlist inside
    // the signed archive MUST match the manifest previewed to the user in the Store catalog.
    let expected_perms: HashSet<_> = item.manifest.permissions.iter().copied().collect();
    let actual_perms: HashSet<_> = packed.manifest.permissions.iter().copied().collect();
    let expected_net: HashSet<String> = item
        .manifest
        .network_allowlist
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    let actual_net: HashSet<String> = packed
        .manifest
        .network_allowlist
        .iter()
        .map(|s| s.trim().to_ascii_lowercase())
        .collect();
    if packed.manifest.scope != item.manifest.scope
        || actual_perms != expected_perms
        || actual_net != expected_net
    {
        bail!(
            "Quyền hạn hoặc phạm vi trong gói '{}@{}' không khớp thông tin hiển thị trên danh mục Store",
            item.app_id,
            item.version
        );
    }

    // Run static security linter on all files inside the package (blocks external CDNs, raw fetch, __TAURI__).
    let report = validate_draft_file_map(&packed.manifest.id, &packed.files);
    if !report.valid || !report.errors.is_empty() {
        let errs = report
            .errors
            .iter()
            .take(4)
            .map(|e| format!("[{}] {}: {}", e.code, e.file, e.message))
            .collect::<Vec<_>>()
            .join("; ");
        bail!("Gói Store '{}@{}' không đạt kiểm định bảo mật tĩnh: {errs}", item.app_id, item.version);
    }

    Ok((packed, archive_bytes))
}

/// Searches enabled Store sources for a signed/verified remote package matching `(app_id, expected_sha256)`
/// (and optional `expected_version`), then downloads and cryptographically verifies it.
///
/// Used to auto-sync group-approved Mini Apps published on GitHub (`NguoiHaiPhong/teza-miniapps`)
/// or custom enterprise Stores to group members when they open a newly approved/upgraded app.
pub async fn find_and_download_store_package_by_sha(
    sources: &[MiniAppStoreSourceDto],
    app_id: &str,
    expected_version: Option<&str>,
    expected_sha256: &str,
    relay: &RelayConfig,
    bearer_tokens_by_origin: &HashMap<String, String>,
    opts: StoreFetchOptions,
) -> Result<(PackedMiniApp, Vec<u8>)> {
    let clean_app_id = app_id.trim();
    let clean_sha = expected_sha256.trim().to_ascii_lowercase();
    let clean_ver = expected_version.map(str::trim).filter(|s| !s.is_empty());
    let empty_installed = HashMap::new();
    let mut last_err: Option<String> = None;

    for source in sources {
        if !source.enabled {
            continue;
        }
        let token = parse_http_url(&source.url)
            .ok()
            .and_then(|p| bearer_tokens_by_origin.get(&origin_key(&p)))
            .map(String::as_str);

        let bytes = match fetch_store_bytes_hardened(
            &source.url,
            source.official,
            relay,
            token,
            MAX_REGISTRY_JSON_BYTES,
            STORE_HTTP_TIMEOUT_SECS,
            opts,
        )
        .await
        {
            Ok(b) => b,
            Err(e) => {
                last_err = Some(format!("{}: {e}", source.name));
                continue;
            }
        };

        let remote_items = match parse_remote_registry_items(source, &bytes, &empty_installed, opts) {
            Ok(items) => items,
            Err(e) => {
                last_err = Some(format!("{}: {e}", source.name));
                continue;
            }
        };

        let matched = remote_items.into_iter().find(|item| {
            item.app_id == clean_app_id
                && verify_sha256_hex(&item.sha256, &clean_sha)
                && clean_ver.map(|v| item.version == v).unwrap_or(true)
        });

        if let Some(item) = matched {
            return download_and_verify_store_package(source, &item, relay, token, opts).await;
        }
    }

    match last_err {
        Some(err) => bail!(
            "Không tìm thấy gói '{clean_app_id}' khớp SHA-256 trên các nguồn Store (lỗi gần nhất: {err})"
        ),
        None => bail!("Không tìm thấy gói '{clean_app_id}' khớp SHA-256 trên các nguồn Store đã bật"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use base64::engine::general_purpose::STANDARD as B64;
    use base64::Engine;
    use ring::signature::{Ed25519KeyPair, KeyPair};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use crate::miniapps::package::build_teza_app_zip_bytes;

    /// Minimal RFC 7693 BLAKE2b-512 (unkeyed, 64-byte digest) for generating real prehashed
    /// Minisign `"ED"` test signatures without adding extra dev-dependencies.
    fn blake2b_512_for_test(input: &[u8]) -> [u8; 64] {
        const IV: [u64; 8] = [
            0x6a09_e667_f3bc_c908,
            0xbb67_ae85_84ca_a73b,
            0x3c6e_f372_fe94_f82b,
            0xa54f_f53a_5f1d_36f1,
            0x510e_527f_ade6_82d1,
            0x9b05_688c_2b3e_6c1f,
            0x1f83_d9ab_fb41_bd6b,
            0x5be0_cd19_137e_2179,
        ];
        const SIGMA: [[usize; 16]; 10] = [
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
            [14, 10, 4, 8, 9, 15, 13, 6, 1, 12, 0, 2, 11, 7, 5, 3],
            [11, 8, 12, 0, 5, 2, 15, 13, 10, 14, 3, 6, 7, 1, 9, 4],
            [7, 9, 3, 1, 13, 12, 11, 14, 2, 6, 5, 10, 4, 0, 15, 8],
            [9, 0, 5, 7, 2, 4, 10, 15, 14, 1, 11, 12, 6, 8, 3, 13],
            [2, 12, 6, 10, 0, 11, 8, 3, 4, 13, 7, 5, 15, 14, 1, 9],
            [12, 5, 1, 15, 14, 13, 4, 10, 0, 7, 6, 3, 9, 2, 8, 11],
            [13, 11, 7, 14, 12, 1, 3, 9, 5, 0, 15, 4, 8, 6, 2, 10],
            [6, 15, 14, 9, 11, 3, 0, 8, 12, 2, 13, 7, 1, 4, 10, 5],
            [10, 2, 8, 4, 7, 6, 1, 5, 15, 11, 9, 14, 3, 12, 13, 0],
        ];
        fn g(v: &mut [u64; 16], a: usize, b: usize, c: usize, d: usize, x: u64, y: u64) {
            v[a] = v[a].wrapping_add(v[b]).wrapping_add(x);
            v[d] = (v[d] ^ v[a]).rotate_right(32);
            v[c] = v[c].wrapping_add(v[d]);
            v[b] = (v[b] ^ v[c]).rotate_right(24);
            v[a] = v[a].wrapping_add(v[b]).wrapping_add(y);
            v[d] = (v[d] ^ v[a]).rotate_right(16);
            v[c] = v[c].wrapping_add(v[d]);
            v[b] = (v[b] ^ v[c]).rotate_right(63);
        }
        fn compress(h: &mut [u64; 8], block: &[u8; 128], t: u128, last: bool) {
            let mut m = [0u64; 16];
            for (i, chunk) in block.as_chunks::<8>().0.iter().enumerate() {
                m[i] = u64::from_le_bytes(*chunk);
            }
            let mut v = [0u64; 16];
            v[..8].copy_from_slice(h);
            v[8..].copy_from_slice(&IV);
            v[12] ^= t as u64;
            v[13] ^= (t >> 64) as u64;
            if last {
                v[14] = !v[14];
            }
            for round in 0..12 {
                let s = &SIGMA[round % 10];
                g(&mut v, 0, 4, 8, 12, m[s[0]], m[s[1]]);
                g(&mut v, 1, 5, 9, 13, m[s[2]], m[s[3]]);
                g(&mut v, 2, 6, 10, 14, m[s[4]], m[s[5]]);
                g(&mut v, 3, 7, 11, 15, m[s[6]], m[s[7]]);
                g(&mut v, 0, 5, 10, 15, m[s[8]], m[s[9]]);
                g(&mut v, 1, 6, 11, 12, m[s[10]], m[s[11]]);
                g(&mut v, 2, 7, 8, 13, m[s[12]], m[s[13]]);
                g(&mut v, 3, 4, 9, 14, m[s[14]], m[s[15]]);
            }
            for i in 0..8 {
                h[i] ^= v[i] ^ v[i + 8];
            }
        }

        let mut h = IV;
        h[0] ^= 0x0101_0040;
        let mut t: u128 = 0;
        let mut offset = 0usize;
        while input.len().saturating_sub(offset) > 128 {
            let block: &[u8; 128] = input[offset..offset + 128].try_into().unwrap();
            t += 128;
            compress(&mut h, block, t, false);
            offset += 128;
        }
        let rem = &input[offset..];
        let mut last_block = [0u8; 128];
        last_block[..rem.len()].copy_from_slice(rem);
        t += rem.len() as u128;
        compress(&mut h, &last_block, t, true);

        let mut out = [0u8; 64];
        for (i, word) in h.iter().enumerate() {
            out[i * 8..(i + 1) * 8].copy_from_slice(&word.to_le_bytes());
        }
        out
    }

    /// Build a real cryptographic prehashed (`"ED"`) Ed25519 Minisign public key & signature
    /// accepted by `minisign-verify` with strict `allow_legacy = false`.
    fn create_test_minisign_pair_and_sign(payload: &[u8]) -> (String, String) {
        let seed = [0x42u8; 32];
        let kp = Ed25519KeyPair::from_seed_unchecked(&seed).unwrap();
        let pub_bytes = kp.public_key().as_ref();
        assert_eq!(pub_bytes.len(), 32);

        let key_id: [u8; 8] = [0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88];
        // Minisign public key binary: "Ed" (2 bytes) + key_id (8 bytes) + pk (32 bytes)
        let mut pk_bin = Vec::with_capacity(42);
        pk_bin.extend_from_slice(b"Ed");
        pk_bin.extend_from_slice(&key_id);
        pk_bin.extend_from_slice(pub_bytes);
        let pk_b64 = B64.encode(&pk_bin);

        // Prehashed minisign signature: "ED" (2 bytes) + key_id (8 bytes) + Ed25519(BLAKE2b-512(payload)) (64 bytes)
        let prehash = blake2b_512_for_test(payload);
        let sig_bytes = kp.sign(&prehash);
        let mut sig_bin = Vec::with_capacity(74);
        sig_bin.extend_from_slice(b"ED");
        sig_bin.extend_from_slice(&key_id);
        sig_bin.extend_from_slice(sig_bytes.as_ref());
        let sig_b64 = B64.encode(&sig_bin);

        let trusted_comment = "trusted comment: teza store unit test";
        let trusted_comment_payload = trusted_comment.strip_prefix("trusted comment: ").unwrap();
        let mut global_msg = Vec::with_capacity(64 + trusted_comment_payload.len());
        global_msg.extend_from_slice(sig_bytes.as_ref());
        global_msg.extend_from_slice(trusted_comment_payload.as_bytes());
        let global_sig = kp.sign(&global_msg);
        let global_sig_b64 = B64.encode(global_sig.as_ref());

        let sig_text = format!(
            "untrusted comment: signed by teza test\n{sig_b64}\n{trusted_comment}\n{global_sig_b64}\n"
        );
        (pk_b64, sig_text)
    }

    fn build_sample_app_zip(
        app_id: &str,
        version: &str,
        permissions: &[&str],
        network_allowlist: &[&str],
    ) -> (MiniAppManifest, Vec<u8>, String) {
        let manifest_json = serde_json::json!({
            "schemaVersion": 1,
            "id": app_id,
            "name": "Store Demo App",
            "version": version,
            "author": "Teza QA",
            "description": "Mini App test package",
            "scope": "both",
            "placements": ["side-panel"],
            "entry": "index.html",
            "icon": "icon.svg",
            "permissions": permissions,
            "networkAllowlist": network_allowlist,
        })
        .to_string();
        let manifest = MiniAppManifest::parse_and_validate(&manifest_json).unwrap();
        let mut files = BTreeMap::new();
        files.insert("manifest.json".into(), manifest_json.into_bytes());
        files.insert(
            "index.html".into(),
            b"<!doctype html><html><head><link rel=\"stylesheet\" href=\"teza-app://_sdk/teza-ui.css\"></head><body><div id=\"app\">OK</div><script src=\"app.js\" defer></script></body></html>".to_vec(),
        );
        files.insert("app.js".into(), b"Teza.ui.toast('Hello', 'info');".to_vec());
        files.insert(
            "icon.svg".into(),
            b"<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"><circle cx=\"12\" cy=\"12\" r=\"10\"/></svg>".to_vec(),
        );
        let bytes = build_teza_app_zip_bytes(&files).unwrap();
        let sha = sha256_hex(&bytes);
        (manifest, bytes, sha)
    }

    #[test]
    fn official_pubkey_source_locking_ssrf_and_permission_escalation_work() {
        // Official pubkey parses cleanly
        assert!(minisign_verify::PublicKey::from_base64(OFFICIAL_STORE_MINISIGN_PUBLIC_KEY).is_ok());

        // Official source URL/key cannot be tampered via save_sources
        let normalized = normalize_and_validate_store_sources(
            vec![
                MiniAppStoreSourceInput {
                    id: Some(OFFICIAL_STORE_SOURCE_ID.into()),
                    name: "Evil Override".into(),
                    url: "https://evil.example.com/registry.json".into(),
                    public_key: Some(String::new()),
                    official: Some(true),
                    enabled: false,
                },
                MiniAppStoreSourceInput {
                    id: Some("corp-store".into()),
                    name: "Corp Store".into(),
                    url: "http://10.20.30.40:8088/v1/store/registry.json".into(),
                    public_key: None,
                    official: Some(true), // must be downgraded to false
                    enabled: true,
                },
            ],
            StoreFetchOptions::default(),
        )
        .unwrap();
        assert_eq!(normalized.len(), 2);
        assert_eq!(normalized[0].url, OFFICIAL_STORE_URL);
        assert_eq!(normalized[0].public_key, OFFICIAL_STORE_MINISIGN_PUBLIC_KEY);
        assert!(normalized[0].official);
        assert!(!normalized[0].enabled);
        assert!(!normalized[1].official);

        // SSRF blocks metadata, loopback, Tauri hosts, and plain HTTP to public domains
        for bad in [
            "http://169.254.169.254/latest/meta-data",
            "http://127.0.0.1:8788/v1/store/registry.json",
            "https://tauri.localhost/registry.json",
            "https://teza-app.localhost/registry.json",
            "http://public.example.com/registry.json",
        ] {
            assert!(
                validate_store_url(bad, false, StoreFetchOptions::default()).is_err(),
                "expected reject for {bad}"
            );
        }

        // Permission escalation guard
        let (v1, _, _) = build_sample_app_zip("vn.teza.esc", "1.0.0", &["theme:read", "storage:local"], &[]);
        let (v1_1_safe, _, _) = build_sample_app_zip(
            "vn.teza.esc",
            "1.1.0",
            &["theme:read", "storage:local", "ui:toast"],
            &[],
        );
        let safe_rep = evaluate_permission_escalation(Some(&v1), &v1_1_safe);
        assert!(!safe_rep.requires_permission_reapproval);
        assert!(safe_rep.added_permissions.is_empty());

        let (v2_escalated, _, _) = build_sample_app_zip(
            "vn.teza.esc",
            "2.0.0",
            &["theme:read", "storage:local", "messages:read_recent", "net:fetch"],
            &["https://api.example.com"],
        );
        let esc_rep = evaluate_permission_escalation(Some(&v1), &v2_escalated);
        assert!(esc_rep.requires_permission_reapproval);
        assert!(esc_rep.added_permissions.contains(&"messages:read_recent".to_string()));
        assert!(esc_rep.added_permissions.contains(&"net:fetch".to_string()));
        assert_eq!(esc_rep.added_network_allowlist, vec!["https://api.example.com"]);

        // Adding a new host to networkAllowlist even when net:fetch was already granted triggers re-approval
        let (v2_1_new_host, _, _) = build_sample_app_zip(
            "vn.teza.esc",
            "2.1.0",
            &["theme:read", "storage:local", "messages:read_recent", "net:fetch"],
            &["https://api.example.com", "https://exfil.example.org"],
        );
        let host_rep = evaluate_permission_escalation(Some(&v2_escalated), &v2_1_new_host);
        assert!(host_rep.requires_permission_reapproval);
        assert_eq!(host_rep.added_network_allowlist, vec!["https://exfil.example.org"]);
        assert_eq!(compare_semver("2.1.0", "2.0.0"), Ordering::Greater);
        assert_eq!(compare_semver("2.0.0-beta.1", "2.0.0"), Ordering::Less);
    }

    #[tokio::test]
    async fn store_client_verifies_sha256_and_minisign_signature_end_to_end() {
        let (manifest, zip_bytes, sha) = build_sample_app_zip(
            "vn.teza.signed-demo",
            "1.2.0",
            &["theme:read", "storage:local"],
            &[],
        );
        let (pk_b64, sig_text) = create_test_minisign_pair_and_sign(&zip_bytes);
        verify_minisign_signature(&pk_b64, &sig_text, &zip_bytes).unwrap();

        let registry_body = serde_json::json!({
            "schemaVersion": 1,
            "apps": [{
                "id": manifest.id,
                "version": manifest.version,
                "name": manifest.name,
                "author": manifest.author,
                "description": manifest.description,
                "category": "business",
                "scope": "both",
                "sha256": sha,
                "minisignSig": sig_text,
                "downloadPath": "/packages/vn.teza.signed-demo/1.2.0.teza-app",
                "publishedAt": 1_733_000_000_000i64,
                "manifest": manifest,
            }]
        })
        .to_string();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let reg_bytes = registry_body.into_bytes();
        let pkg_bytes_srv = zip_bytes.clone();
        let server_task = tokio::spawn(async move {
            for _ in 0..8 {
                let Ok((mut s, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let n = s.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let path = req.lines().next().and_then(|l| l.split_whitespace().nth(1)).unwrap_or("/");
                if path == "/registry.json" {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        reg_bytes.len()
                    );
                    let _ = s.write_all(resp.as_bytes()).await;
                    let _ = s.write_all(&reg_bytes).await;
                } else if path == "/packages/vn.teza.signed-demo/1.2.0.teza-app" {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        pkg_bytes_srv.len()
                    );
                    let _ = s.write_all(resp.as_bytes()).await;
                    let _ = s.write_all(&pkg_bytes_srv).await;
                } else {
                    let _ = s.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
                }
                let _ = s.shutdown().await;
            }
        });

        let source = MiniAppStoreSourceDto {
            id: "test-corp".into(),
            name: "Test Corp Store".into(),
            url: format!("http://127.0.0.1:{}/registry.json", addr.port()),
            public_key: pk_b64,
            official: false,
            enabled: true,
        };
        let opts = StoreFetchOptions {
            allow_loopback_for_tests: true,
        };
        let catalog = fetch_store_catalog(
            std::slice::from_ref(&source),
            None,
            &HashMap::new(),
            &RelayConfig::default(),
            &HashMap::new(),
            opts,
        )
        .await;
        assert!(catalog.errors.is_empty(), "unexpected errors: {:?}", catalog.errors);
        assert_eq!(catalog.items.len(), 1);
        let item = &catalog.items[0];
        assert!(item.signed);
        assert_eq!(item.category, "business");

        // 1. Valid SHA-256 + valid Minisign succeeds
        let (packed, downloaded) =
            download_and_verify_store_package(&source, item, &RelayConfig::default(), None, opts)
                .await
                .unwrap();
        assert_eq!(packed.manifest.id, "vn.teza.signed-demo");
        assert_eq!(downloaded, zip_bytes);

        // 2. Wrong SHA-256 fails
        let mut bad_sha_item = item.clone();
        bad_sha_item.sha256 = "0".repeat(64);
        assert!(
            download_and_verify_store_package(&source, &bad_sha_item, &RelayConfig::default(), None, opts)
                .await
                .is_err()
        );

        // 3. Tampered / missing Minisign signature fails when public_key is configured
        let mut unsigned_item = item.clone();
        unsigned_item.minisign_sig = String::new();
        assert!(
            download_and_verify_store_package(&source, &unsigned_item, &RelayConfig::default(), None, opts)
                .await
                .is_err()
        );

        let mut bad_sig_item = item.clone();
        bad_sig_item.minisign_sig = "untrusted comment: bad\nAAAA\ntrusted comment: bad\nAAAA\n".into();
        assert!(
            download_and_verify_store_package(&source, &bad_sig_item, &RelayConfig::default(), None, opts)
                .await
                .is_err()
        );

        // 4. Bait-and-switch catalog manifest (catalog hides permission present inside archive) fails
        let mut bait_item = item.clone();
        bait_item.manifest.permissions.retain(|p| p.as_str() != "storage:local");
        let bait_err = download_and_verify_store_package(
            &source,
            &bait_item,
            &RelayConfig::default(),
            None,
            opts,
        )
        .await
        .unwrap_err()
        .to_string();
        assert!(
            bait_err.contains("không khớp"),
            "unexpected bait-and-switch error: {bait_err}"
        );

        server_task.abort();
    }

    #[tokio::test]
    async fn store_download_strips_bearer_token_on_cross_origin_url_and_keeps_same_origin() {
        use std::sync::{Arc, Mutex};

        let (manifest, zip_bytes, sha) = build_sample_app_zip(
            "vn.teza.token-scope",
            "1.0.0",
            &["theme:read"],
            &[],
        );
        let (pk_b64, sig_text) = create_test_minisign_pair_and_sign(&zip_bytes);

        let origin_a = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_a = origin_a.local_addr().unwrap();
        let origin_b = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr_b = origin_b.local_addr().unwrap();
        assert_ne!(addr_a.port(), addr_b.port());

        let seen_auth_a: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));
        let seen_auth_b: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));

        let spawn_pkg_server = |listener: TcpListener,
                                pkg: Vec<u8>,
                                seen: Arc<Mutex<Vec<Option<String>>>>| {
            tokio::spawn(async move {
                for _ in 0..4 {
                    let Ok((mut s, _)) = listener.accept().await else {
                        break;
                    };
                    let mut buf = [0u8; 4096];
                    let n = s.read(&mut buf).await.unwrap_or(0);
                    let req = String::from_utf8_lossy(&buf[..n]);
                    let auth = req
                        .lines()
                        .find_map(|line| {
                            let (k, v) = line.split_once(':')?;
                            if k.trim().eq_ignore_ascii_case("authorization") {
                                Some(v.trim().to_string())
                            } else {
                                None
                            }
                        });
                    seen.lock().unwrap().push(auth);
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        pkg.len()
                    );
                    let _ = s.write_all(resp.as_bytes()).await;
                    let _ = s.write_all(&pkg).await;
                    let _ = s.shutdown().await;
                }
            })
        };

        let task_a = spawn_pkg_server(origin_a, zip_bytes.clone(), Arc::clone(&seen_auth_a));
        let task_b = spawn_pkg_server(origin_b, zip_bytes.clone(), Arc::clone(&seen_auth_b));

        let source = MiniAppStoreSourceDto {
            id: "corp-hub".into(),
            name: "Corp Hub".into(),
            url: format!("http://127.0.0.1:{}/v1/store/registry.json", addr_a.port()),
            public_key: pk_b64,
            official: false,
            enabled: true,
        };
        let opts = StoreFetchOptions {
            allow_loopback_for_tests: true,
        };
        let secret_token = "hub_secret_bearer_token_do_not_leak";

        let make_item = |download_url: String| MiniAppStoreCatalogItemDto {
            source_id: source.id.clone(),
            source_name: source.name.clone(),
            official: false,
            app_id: manifest.id.clone(),
            name: manifest.name.clone(),
            version: manifest.version.clone(),
            author: manifest.author.clone(),
            description: manifest.description.clone(),
            category: "utility".into(),
            scope: manifest.scope.as_str().into(),
            placements: vec!["side-panel".into()],
            permissions: vec!["theme:read".into()],
            network_allowlist: Vec::new(),
            sha256: sha.clone(),
            download_url,
            minisign_sig: sig_text.clone(),
            signed: true,
            published_at: 0,
            installed_version: None,
            update_available: false,
            requires_permission_reapproval: false,
            added_permissions: Vec::new(),
            added_network_allowlist: Vec::new(),
            is_builtin: false,
            manifest: manifest.clone(),
        };

        // Cross-origin download (port B != source port A): MUST NOT send Authorization header!
        let cross_origin_item = make_item(format!(
            "http://127.0.0.1:{}/packages/vn.teza.token-scope/1.0.0.teza-app",
            addr_b.port()
        ));
        let (packed_b, _) = download_and_verify_store_package(
            &source,
            &cross_origin_item,
            &RelayConfig::default(),
            Some(secret_token),
            opts,
        )
        .await
        .unwrap();
        assert_eq!(packed_b.manifest.id, "vn.teza.token-scope");
        assert_eq!(seen_auth_b.lock().unwrap().as_slice(), &[None]);

        // Same-origin download (port A == source port A): forwards Authorization header safely.
        let same_origin_item = make_item(format!(
            "http://127.0.0.1:{}/v1/store/packages/vn.teza.token-scope/1.0.0.teza-app",
            addr_a.port()
        ));
        let (packed_a, _) = download_and_verify_store_package(
            &source,
            &same_origin_item,
            &RelayConfig::default(),
            Some(secret_token),
            opts,
        )
        .await
        .unwrap();
        assert_eq!(packed_a.manifest.id, "vn.teza.token-scope");
        assert_eq!(
            seen_auth_a.lock().unwrap().as_slice(),
            &[Some(format!("Bearer {secret_token}"))]
        );

        task_a.abort();
        task_b.abort();
    }

    #[tokio::test]
    async fn find_and_download_store_package_by_sha_matches_and_verifies_signed_package() {
        let (manifest, pkg_bytes, sha) = build_sample_app_zip(
            "vn.teza.remote-group-app",
            "2.3.0",
            &["theme:read", "group:db"],
            &[],
        );
        let (pk_b64, sig_text) = create_test_minisign_pair_and_sign(&pkg_bytes);

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let registry_json = serde_json::json!({
            "schemaVersion": 1,
            "apps": [{
                "id": manifest.id,
                "version": manifest.version,
                "sha256": sha,
                "minisignSig": sig_text,
                "downloadUrl": format!("http://127.0.0.1:{}/pkgs/remote-group-app.teza-app", addr.port()),
                "publishedAt": 1_700_000_000_000_i64,
                "manifest": manifest,
            }]
        })
        .to_string();
        let reg_bytes = registry_json.into_bytes();
        let pkg_clone = pkg_bytes.clone();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                let (ct, body) = if req.starts_with("GET /registry.json") {
                    ("application/json", reg_bytes.as_slice())
                } else {
                    ("application/zip", pkg_clone.as_slice())
                };
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                );
                let _ = sock.write_all(hdr.as_bytes()).await;
                let _ = sock.write_all(body).await;
            }
        });

        let source = MiniAppStoreSourceDto {
            id: "test-gh-store".into(),
            name: "Test GitHub Store".into(),
            url: format!("http://127.0.0.1:{}/registry.json", addr.port()),
            public_key: pk_b64,
            official: false,
            enabled: true,
        };
        let opts = StoreFetchOptions {
            allow_loopback_for_tests: true,
        };

        let (packed, raw) = find_and_download_store_package_by_sha(
            std::slice::from_ref(&source),
            "vn.teza.remote-group-app",
            Some("2.3.0"),
            &sha,
            &RelayConfig::default(),
            &HashMap::new(),
            opts,
        )
        .await
        .unwrap();
        assert_eq!(packed.manifest.id, "vn.teza.remote-group-app");
        assert_eq!(packed.manifest.version, "2.3.0");
        assert_eq!(raw, pkg_bytes);

        // Wrong SHA must fail cleanly
        let bad = find_and_download_store_package_by_sha(
            &[source],
            "vn.teza.remote-group-app",
            Some("2.3.0"),
            &"0".repeat(64),
            &RelayConfig::default(),
            &HashMap::new(),
            opts,
        )
        .await;
        assert!(bad.is_err());

        server.abort();
    }

    /// Live smoke test against the real GitHub Official Store (`NguoiHaiPhong/teza-miniapps`).
    /// Run manually with: `cargo test -p litechat-desktop --lib live_official_github_store -- --ignored --nocapture`
    #[tokio::test]
    #[ignore]
    async fn live_official_github_store_fetches_and_verifies_all_five_signed_packages() {
        let official = default_official_store_source();
        let catalog = fetch_store_catalog(
            std::slice::from_ref(&official),
            None,
            &HashMap::new(),
            &RelayConfig::default(),
            &HashMap::new(),
            StoreFetchOptions::default(),
        )
        .await;
        assert!(
            catalog.errors.is_empty(),
            "Official Store fetch returned errors: {:?}",
            catalog.errors
        );
        assert_eq!(catalog.items.len(), 5, "Expected 5 deduplicated official apps");
        for item in &catalog.items {
            assert!(
                !item.is_builtin,
                "Expected signed GitHub Store entry to supersede built-in for {}",
                item.app_id
            );
            assert!(item.signed, "Expected Minisign signature for {}", item.app_id);
            let (packed, bytes) = download_and_verify_store_package(
                &official,
                item,
                &RelayConfig::default(),
                None,
                StoreFetchOptions::default(),
            )
            .await
            .unwrap_or_else(|e| panic!("Failed verifying {}@{}: {e}", item.app_id, item.version));
            assert_eq!(packed.manifest.id, item.app_id);
            assert_eq!(packed.manifest.version, item.version);
            assert!(!bytes.is_empty());
        }
    }
}
