//! Teza Mini App `manifest.json` (schema v1) types, permissions, and security validators.

use std::collections::HashSet;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};

use anyhow::{anyhow, bail, Result};
use serde::{Deserialize, Serialize};

pub const MINIAPP_SCHEMA_VERSION: u32 = 1;
pub const MAX_MANIFEST_NAME_CHARS: usize = 80;
pub const MAX_MANIFEST_AUTHOR_CHARS: usize = 80;
pub const MAX_MANIFEST_DESCRIPTION_CHARS: usize = 400;
pub const MAX_NETWORK_ALLOWLIST_ENTRIES: usize = 32;

/// Executable / scriptable OS file extensions forbidden inside `.teza-app` packages and AI drafts.
pub const FORBIDDEN_ASSET_EXTENSIONS: &[&str] = &[
    ".exe", ".dll", ".bat", ".cmd", ".ps1", ".sh", ".vbs", ".msi", ".com", ".scr", ".pif", ".hta",
    ".jar", ".sys", ".drv", ".cpl", ".reg", ".lnk", ".wsf", ".wsh",
];

/// Rejects forbidden OS executable extensions in Mini App packages and drafts.
pub fn check_allowed_asset_extension(rel_path: &str) -> Result<()> {
    let lower = rel_path.trim().to_ascii_lowercase();
    if FORBIDDEN_ASSET_EXTENSIONS
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        bail!("Loại tệp thực thi bị cấm trong gói Mini App: '{rel_path}'");
    }
    Ok(())
}

/// Where a Mini App can run: personal chats, group chats, or both.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MiniAppScope {
    Personal,
    Group,
    Both,
}

impl MiniAppScope {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Personal => "personal",
            Self::Group => "group",
            Self::Both => "both",
        }
    }

    pub fn supports_personal(self) -> bool {
        matches!(self, Self::Personal | Self::Both)
    }

    pub fn supports_group(self) -> bool {
        matches!(self, Self::Group | Self::Both)
    }
}

/// UI surfaces where a Mini App can be rendered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MiniAppPlacement {
    SidePanel,
    Full,
}

impl MiniAppPlacement {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::SidePanel => "side-panel",
            Self::Full => "full",
        }
    }
}

/// Capabilities that a Mini App may request from the `window.Teza` SDK.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum MiniAppPermission {
    #[serde(rename = "theme:read")]
    ThemeRead,
    #[serde(rename = "storage:local")]
    StorageLocal,
    #[serde(rename = "composer:insert")]
    ComposerInsert,
    #[serde(rename = "ui:toast")]
    UiToast,
    #[serde(rename = "ui:export_csv")]
    UiExportCsv,
    #[serde(rename = "ui:export_xlsx")]
    UiExportXlsx,
    #[serde(rename = "thread:context")]
    ThreadContext,
    #[serde(rename = "group:info")]
    GroupInfo,
    #[serde(rename = "group:db")]
    GroupDb,
    #[serde(rename = "messages:selection")]
    MessagesSelection,
    #[serde(rename = "messages:read_recent")]
    MessagesReadRecent,
    #[serde(rename = "chat:post_summary")]
    ChatPostSummary,
    #[serde(rename = "net:fetch")]
    NetFetch,
}

impl MiniAppPermission {
    /// Returns `true` when this permission requires explicit user or group-admin consent.
    pub fn is_sensitive(self) -> bool {
        matches!(
            self,
            Self::ThreadContext
                | Self::GroupInfo
                | Self::GroupDb
                | Self::MessagesSelection
                | Self::MessagesReadRecent
                | Self::ChatPostSummary
                | Self::NetFetch
        )
    }

    /// Returns `true` for low-risk capabilities that can be auto-granted.
    pub fn is_basic(self) -> bool {
        !self.is_sensitive()
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::ThemeRead => "theme:read",
            Self::StorageLocal => "storage:local",
            Self::ComposerInsert => "composer:insert",
            Self::UiToast => "ui:toast",
            Self::UiExportCsv => "ui:export_csv",
            Self::UiExportXlsx => "ui:export_xlsx",
            Self::ThreadContext => "thread:context",
            Self::GroupInfo => "group:info",
            Self::GroupDb => "group:db",
            Self::MessagesSelection => "messages:selection",
            Self::MessagesReadRecent => "messages:read_recent",
            Self::ChatPostSummary => "chat:post_summary",
            Self::NetFetch => "net:fetch",
        }
    }

    pub fn from_permission_str(raw: &str) -> Option<Self> {
        match raw.trim() {
            "theme:read" => Some(Self::ThemeRead),
            "storage:local" => Some(Self::StorageLocal),
            "composer:insert" => Some(Self::ComposerInsert),
            "ui:toast" => Some(Self::UiToast),
            "ui:export_csv" => Some(Self::UiExportCsv),
            "ui:export_xlsx" => Some(Self::UiExportXlsx),
            "thread:context" => Some(Self::ThreadContext),
            "group:info" => Some(Self::GroupInfo),
            "group:db" => Some(Self::GroupDb),
            "messages:selection" => Some(Self::MessagesSelection),
            "messages:read_recent" => Some(Self::MessagesReadRecent),
            "chat:post_summary" => Some(Self::ChatPostSummary),
            "net:fetch" => Some(Self::NetFetch),
            _ => None,
        }
    }

    pub fn all() -> &'static [Self] {
        &[
            Self::ThemeRead,
            Self::StorageLocal,
            Self::ComposerInsert,
            Self::UiToast,
            Self::UiExportCsv,
            Self::UiExportXlsx,
            Self::ThreadContext,
            Self::GroupInfo,
            Self::GroupDb,
            Self::MessagesSelection,
            Self::MessagesReadRecent,
            Self::ChatPostSummary,
            Self::NetFetch,
        ]
    }
}

fn default_placements() -> Vec<MiniAppPlacement> {
    vec![MiniAppPlacement::SidePanel, MiniAppPlacement::Full]
}

fn default_entry() -> String {
    "index.html".to_string()
}

/// Optional validation knobs (default: strict public-internet allowlist only).
#[derive(Debug, Clone, Copy, Default)]
pub struct ManifestValidationOptions {
    /// Allow explicit RFC1918/private LAN origins in `networkAllowlist` (for enterprise intranet apps).
    /// Internal Tauri hosts (`*.localhost`, `tauri.localhost`, `ipc.localhost`, etc.) are ALWAYS blocked.
    pub allow_private_network_entries: bool,
}

/// Parsed and validated `manifest.json` (schema v1).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MiniAppManifest {
    pub schema_version: u32,
    pub id: String,
    pub name: String,
    pub version: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub description: String,
    pub scope: MiniAppScope,
    #[serde(default = "default_placements")]
    pub placements: Vec<MiniAppPlacement>,
    #[serde(default = "default_entry")]
    pub entry: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub permissions: Vec<MiniAppPermission>,
    #[serde(default)]
    pub network_allowlist: Vec<String>,
}

impl MiniAppManifest {
    /// Parse JSON text and validate using strict default rules.
    pub fn parse_and_validate(raw_json: &str) -> Result<Self> {
        Self::parse_and_validate_with_options(raw_json, ManifestValidationOptions::default())
    }

    /// Parse JSON text and validate with explicit options.
    pub fn parse_and_validate_with_options(
        raw_json: &str,
        options: ManifestValidationOptions,
    ) -> Result<Self> {
        let trimmed = raw_json.trim_start_matches('\u{feff}');
        let manifest: Self = serde_json::from_str(trimmed)
            .map_err(|e| anyhow!("manifest.json không hợp lệ: {e}"))?;
        manifest.validate_with_options(options)?;
        Ok(manifest)
    }

    /// Validate all fields against Teza Mini Apps v1 security policy.
    pub fn validate(&self) -> Result<()> {
        self.validate_with_options(ManifestValidationOptions::default())
    }

    pub fn validate_with_options(&self, options: ManifestValidationOptions) -> Result<()> {
        if self.schema_version != MINIAPP_SCHEMA_VERSION {
            bail!(
                "schemaVersion phải bằng {MINIAPP_SCHEMA_VERSION} (nhận được {})",
                self.schema_version
            );
        }

        validate_app_id(&self.id)?;

        let name = self.name.trim();
        if name.is_empty() {
            bail!("name không được để trống");
        }
        if name.chars().count() > MAX_MANIFEST_NAME_CHARS {
            bail!("name vượt quá {MAX_MANIFEST_NAME_CHARS} ký tự");
        }
        if has_control_chars(name) {
            bail!("name chứa ký tự điều khiển không hợp lệ");
        }

        validate_semver(&self.version)?;

        if self.author.chars().count() > MAX_MANIFEST_AUTHOR_CHARS {
            bail!("author vượt quá {MAX_MANIFEST_AUTHOR_CHARS} ký tự");
        }
        if has_control_chars(&self.author) {
            bail!("author chứa ký tự điều khiển không hợp lệ");
        }

        if self.description.chars().count() > MAX_MANIFEST_DESCRIPTION_CHARS {
            bail!("description vượt quá {MAX_MANIFEST_DESCRIPTION_CHARS} ký tự");
        }
        if self
            .description
            .chars()
            .any(|c| c.is_control() && c != '\n' && c != '\t')
        {
            bail!("description chứa ký tự điều khiển không hợp lệ");
        }

        if self.placements.is_empty() {
            bail!("placements phải chứa ít nhất 1 vị trí hiển thị (side-panel hoặc full)");
        }
        let mut seen_placements = HashSet::new();
        for p in &self.placements {
            if !seen_placements.insert(*p) {
                bail!("placements bị trùng lặp: {}", p.as_str());
            }
        }

        let norm_entry = validate_relative_asset_path(&self.entry)
            .map_err(|e| anyhow!("entry không hợp lệ: {e}"))?;
        let lower_entry = norm_entry.to_ascii_lowercase();
        if !lower_entry.ends_with(".html") && !lower_entry.ends_with(".htm") {
            bail!("entry phải là tệp .html hoặc .htm (nhận được '{}')", self.entry);
        }

        if let Some(ref icon) = self.icon {
            let trimmed = icon.trim();
            if !trimmed.is_empty() {
                let norm_icon = validate_relative_asset_path(trimmed)
                    .map_err(|e| anyhow!("icon không hợp lệ: {e}"))?;
                let lower_icon = norm_icon.to_ascii_lowercase();
                let valid_icon_ext = [".svg", ".png", ".webp", ".jpg", ".jpeg", ".ico"]
                    .iter()
                    .any(|ext| lower_icon.ends_with(ext));
                if !valid_icon_ext {
                    bail!("icon phải là tệp ảnh (.svg, .png, .webp, .jpg, .ico)");
                }
            }
        }

        let mut seen_perms = HashSet::new();
        for perm in &self.permissions {
            if !seen_perms.insert(*perm) {
                bail!("permissions bị trùng lặp: {}", perm.as_str());
            }
        }

        if self.network_allowlist.len() > MAX_NETWORK_ALLOWLIST_ENTRIES {
            bail!(
                "networkAllowlist vượt quá giới hạn tối đa {MAX_NETWORK_ALLOWLIST_ENTRIES} mục"
            );
        }

        if !self.network_allowlist.is_empty() && !self.has_permission(MiniAppPermission::NetFetch) {
            bail!(
                "networkAllowlist không rỗng nhưng manifest chưa khai báo quyền 'net:fetch'"
            );
        }

        for entry in &self.network_allowlist {
            validate_network_allowlist_entry(entry, options.allow_private_network_entries)?;
        }

        Ok(())
    }

    pub fn has_permission(&self, perm: MiniAppPermission) -> bool {
        self.permissions.contains(&perm)
    }

    pub fn sensitive_permissions(&self) -> Vec<MiniAppPermission> {
        self.permissions
            .iter()
            .copied()
            .filter(|p| p.is_sensitive())
            .collect()
    }

    pub fn normalized_entry(&self) -> Result<String> {
        validate_relative_asset_path(&self.entry)
    }

    pub fn normalized_icon(&self) -> Result<Option<String>> {
        match &self.icon {
            Some(icon) if !icon.trim().is_empty() => Ok(Some(validate_relative_asset_path(icon)?)),
            _ => Ok(None),
        }
    }
}

fn has_control_chars(s: &str) -> bool {
    s.chars().any(|c| c.is_control())
}

/// Validates a Mini App ID against `^[a-z0-9][a-z0-9.-]{2,63}$` plus structural hygiene.
pub fn validate_app_id(id: &str) -> Result<()> {
    let bytes = id.as_bytes();
    if bytes.len() < 3 || bytes.len() > 64 {
        bail!("id phải có độ dài từ 3 đến 64 ký tự (nhận được '{}')", id);
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        bail!("id phải bắt đầu bằng chữ thường [a-z] hoặc chữ số [0-9]");
    }
    for &b in &bytes[1..] {
        if !(b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'.' || b == b'-') {
            bail!(
                "id chỉ được chứa [a-z0-9.-], không hợp lệ tại '{}'",
                id
            );
        }
    }
    if id.ends_with('.') || id.ends_with('-') {
        bail!("id không được kết thúc bằng '.' hoặc '-'");
    }
    if id.contains("..") {
        bail!("id không được chứa '..'");
    }
    if matches!(id, "builtin" | "app" | "sdk" | "draft" | "localhost") {
        bail!("id '{}' trùng với từ khóa dành riêng của hệ thống", id);
    }
    Ok(())
}

/// Validates a strict SemVer 2.0 version string (`MAJOR.MINOR.PATCH[-prerelease][+build]`).
pub fn validate_semver(version: &str) -> Result<()> {
    if version.is_empty() || version.len() > 64 {
        bail!("version phải có độ dài 1..=64 ký tự");
    }
    let (without_build, build) = match version.split_once('+') {
        Some((left, right)) => (left, Some(right)),
        None => (version, None),
    };
    let (core, prerelease) = match without_build.split_once('-') {
        Some((left, right)) => (left, Some(right)),
        None => (without_build, None),
    };

    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        bail!("version phải đúng chuẩn SemVer MAJOR.MINOR.PATCH (nhận được '{version}')");
    }
    for part in parts {
        if part.is_empty() || !part.bytes().all(|b| b.is_ascii_digit()) {
            bail!("version chứa thành phần số không hợp lệ: '{version}'");
        }
        if part.len() > 1 && part.starts_with('0') {
            bail!("version không được có số 0 dẫn đầu trong MAJOR.MINOR.PATCH: '{version}'");
        }
        part.parse::<u64>()
            .map_err(|_| anyhow!("version vượt quá phạm vi số hợp lệ: '{version}'"))?;
    }

    if let Some(pre) = prerelease {
        if pre.is_empty() {
            bail!("version prerelease không được để trống sau '-'");
        }
        for seg in pre.split('.') {
            if seg.is_empty()
                || !seg
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                bail!("version prerelease không hợp lệ: '{version}'");
            }
            if seg.bytes().all(|b| b.is_ascii_digit()) && seg.len() > 1 && seg.starts_with('0') {
                bail!("version prerelease số không được có số 0 dẫn đầu: '{version}'");
            }
        }
    }

    if let Some(bld) = build {
        if bld.is_empty() {
            bail!("version build metadata không được để trống sau '+'");
        }
        for seg in bld.split('.') {
            if seg.is_empty()
                || !seg
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            {
                bail!("version build metadata không hợp lệ: '{version}'");
            }
        }
    }

    Ok(())
}

/// Validates and normalizes a relative POSIX asset path inside a Mini App package or draft.
///
/// Rejects path traversal (`..`), `.`, leading `/` or `\`, Windows drive prefixes (`C:`),
/// colons, NUL/control bytes, and reserved Windows device names.
pub fn validate_relative_asset_path(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        bail!("Đường dẫn tệp không được để trống");
    }
    if trimmed.len() > 260 {
        bail!("Đường dẫn tệp quá dài (> 260 ký tự)");
    }
    if trimmed.bytes().any(|b| b == 0 || b < 0x20 || b == 0x7F) {
        bail!("Đường dẫn tệp chứa ký tự điều khiển không hợp lệ");
    }
    if trimmed.starts_with('/') || trimmed.starts_with('\\') {
        bail!("Không cho phép đường dẫn tuyệt đối: '{trimmed}'");
    }
    if trimmed.contains('\\') {
        bail!("Đường dẫn phải dùng dấu '/' thay vì '\\': '{trimmed}'");
    }
    if trimmed.contains(':') {
        bail!("Không cho phép ký tự ':' hoặc ổ đĩa Windows trong đường dẫn: '{trimmed}'");
    }

    let mut normalized_segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            bail!("Đường dẫn chứa phân đoạn không an toàn: '{trimmed}'");
        }
        if seg.ends_with(' ') || seg.ends_with('.') {
            bail!("Tên tệp/thư mục không được kết thúc bằng khoảng trắng hoặc dấu chấm: '{seg}'");
        }
        if is_windows_reserved_device_name(seg) {
            bail!("Tên tệp trùng thiết bị dành riêng của Windows: '{seg}'");
        }
        normalized_segments.push(seg);
    }

    if normalized_segments.is_empty() {
        bail!("Đường dẫn tệp rỗng");
    }
    Ok(normalized_segments.join("/"))
}

pub fn is_windows_reserved_device_name(segment: &str) -> bool {
    let stem = segment.split('.').next().unwrap_or(segment);
    let upper = stem.to_ascii_uppercase();
    matches!(
        upper.as_str(),
        "CON"
            | "PRN"
            | "AUX"
            | "NUL"
            | "COM1"
            | "COM2"
            | "COM3"
            | "COM4"
            | "COM5"
            | "COM6"
            | "COM7"
            | "COM8"
            | "COM9"
            | "LPT1"
            | "LPT2"
            | "LPT3"
            | "LPT4"
            | "LPT5"
            | "LPT6"
            | "LPT7"
            | "LPT8"
            | "LPT9"
    )
}

/// Parsed HTTP(S) URL or allowlist origin pattern.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHttpOriginPattern {
    pub scheme: String,
    pub host: String,
    pub wildcard_subdomain: bool,
    pub port: Option<u16>,
    pub path_prefix: String,
}

impl ParsedHttpOriginPattern {
    pub fn effective_port(&self) -> u16 {
        self.port.unwrap_or_else(|| default_port_for_scheme(&self.scheme))
    }

    /// Checks whether a concrete parsed HTTP URL matches this allowlist pattern.
    pub fn matches_url(&self, url: &ParsedHttpUrl) -> bool {
        if self.scheme != url.scheme {
            return false;
        }
        if self.effective_port() != url.effective_port() {
            return false;
        }
        let host_ok = if self.wildcard_subdomain {
            // `*.example.com` matches `api.example.com` and `a.b.example.com`,
            // NOT `evil-example.com` and NOT bare `example.com`.
            url.host.len() > self.host.len() + 1
                && url.host.ends_with(&self.host)
                && url.host.as_bytes()[url.host.len() - self.host.len() - 1] == b'.'
        } else {
            url.host == self.host
        };
        if !host_ok {
            return false;
        }
        if self.path_prefix.is_empty() || self.path_prefix == "/" {
            return true;
        }
        if self.path_prefix.ends_with('/') {
            url.path.starts_with(&self.path_prefix)
        } else {
            url.path == self.path_prefix
                || url
                    .path
                    .strip_prefix(&self.path_prefix)
                    .is_some_and(|rest| rest.starts_with('/'))
        }
    }
}

/// Concrete parsed HTTP(S) URL used by both manifest allowlist matching and `net_proxy`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedHttpUrl {
    pub scheme: String,
    pub host: String,
    pub port: Option<u16>,
    pub path: String,
    pub query: Option<String>,
}

impl ParsedHttpUrl {
    pub fn effective_port(&self) -> u16 {
        self.port.unwrap_or_else(|| default_port_for_scheme(&self.scheme))
    }
}

pub fn default_port_for_scheme(scheme: &str) -> u16 {
    if scheme == "https" {
        443
    } else {
        80
    }
}

/// Parse a concrete HTTP/HTTPS URL strictly (rejecting userinfo, fragments, backslashes, control chars).
pub fn parse_http_url(raw: &str) -> Result<ParsedHttpUrl> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        bail!("URL mạng rỗng hoặc vượt quá 2048 ký tự");
    }
    if trimmed.bytes().any(|b| b <= 0x20 || b == 0x7F) {
        bail!("URL mạng chứa khoảng trắng hoặc ký tự điều khiển không hợp lệ");
    }
    if trimmed.contains('\\') {
        bail!("URL mạng không được chứa ký tự '\\'");
    }
    if trimmed.contains('#') {
        bail!("URL mạng không được chứa fragment '#'");
    }

    let (scheme, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        ("http", r)
    } else {
        bail!("URL mạng phải bắt đầu bằng 'https://' hoặc 'http://'");
    };

    let (authority, path_and_query) = match rest.find(['/', '?']) {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };

    if authority.is_empty() {
        bail!("URL mạng thiếu tên miền (host)");
    }
    if authority.contains('@') {
        bail!("URL mạng không được chứa thông tin đăng nhập (userinfo '@')");
    }

    let (host, port) = parse_host_and_port(authority)?;
    let (raw_path, query) = match path_and_query.split_once('?') {
        Some((p, q)) => (p, Some(q.to_string())),
        None => (path_and_query, None),
    };
    let path = if raw_path.is_empty() {
        "/".to_string()
    } else if raw_path.starts_with('/') {
        raw_path.to_string()
    } else {
        format!("/{raw_path}")
    };

    // Reject dot-segments (raw or percent-encoded `%2e`) and encoded path separators (`%2f`/`%5c`)
    // so `/v1/../admin` or `/v1/%2e%2e/admin` cannot bypass path-prefix allowlists.
    validate_http_url_path_no_traversal(&path)?;

    Ok(ParsedHttpUrl {
        scheme: scheme.to_string(),
        host,
        port,
        path,
        query,
    })
}

fn validate_http_url_path_no_traversal(path: &str) -> Result<()> {
    let lower = path.to_ascii_lowercase();
    if lower.contains("%2f") || lower.contains("%5c") || lower.contains("%00") {
        bail!("Đường dẫn URL chứa ký tự phân tách mã hóa bị cấm: '{path}'");
    }
    for seg in lower.split('/') {
        let decoded_seg = seg.replace("%2e", ".");
        if decoded_seg == "." || decoded_seg == ".." {
            bail!("Đường dẫn URL không được chứa phân đoạn '.' hoặc '..': '{path}'");
        }
    }
    Ok(())
}

/// Parse and validate one `networkAllowlist` entry.
pub fn validate_network_allowlist_entry(
    raw: &str,
    allow_private: bool,
) -> Result<ParsedHttpOriginPattern> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 {
        bail!("Mục networkAllowlist rỗng hoặc quá dài");
    }
    if trimmed.bytes().any(|b| b <= 0x20 || b == 0x7F) {
        bail!("Mục networkAllowlist chứa khoảng trắng hoặc ký tự điều khiển: '{trimmed}'");
    }
    if trimmed.contains('\\') || trimmed.contains('?') || trimmed.contains('#') {
        bail!("Mục networkAllowlist không được chứa '\\', '?' hoặc '#': '{trimmed}'");
    }

    let (scheme, rest) = if let Some(r) = trimmed.strip_prefix("https://") {
        ("https", r)
    } else if let Some(r) = trimmed.strip_prefix("http://") {
        ("http", r)
    } else {
        bail!("Mục networkAllowlist phải dùng giao thức 'https://' hoặc 'http://': '{trimmed}'");
    };

    let (authority, path_prefix) = match rest.find('/') {
        Some(idx) => (&rest[..idx], rest[idx..].to_string()),
        None => (rest, "/".to_string()),
    };

    if authority.is_empty() || authority.contains('@') {
        bail!("Authority trong networkAllowlist không hợp lệ: '{trimmed}'");
    }
    if path_prefix.contains("..") {
        bail!("Đường dẫn trong networkAllowlist không được chứa '..': '{trimmed}'");
    }

    let (wildcard_subdomain, host_authority) = if let Some(stripped) = authority.strip_prefix("*.")
    {
        (true, stripped)
    } else {
        (false, authority)
    };

    if host_authority.contains('*') {
        bail!("Wildcard '*' chỉ được phép ở dạng tiền tố '*.domain.tld': '{trimmed}'");
    }

    let (host, port) = parse_host_and_port(host_authority)?;

    if wildcard_subdomain {
        // Must be a real domain with at least 2 labels (e.g. `example.com`), never an IP or TLD.
        if parse_ip_literal(&host).is_some() || host.split('.').count() < 2 {
            bail!("Wildcard domain không hợp lệ (cần ít nhất 2 nhãn, ví dụ '*.example.com'): '{trimmed}'");
        }
    }

    validate_target_host_policy(&host, allow_private)?;

    Ok(ParsedHttpOriginPattern {
        scheme: scheme.to_string(),
        host,
        wildcard_subdomain,
        port,
        path_prefix,
    })
}

fn parse_host_and_port(authority: &str) -> Result<(String, Option<u16>)> {
    if let Some(rest) = authority.strip_prefix('[') {
        let close = rest
            .find(']')
            .ok_or_else(|| anyhow!("Địa chỉ IPv6 thiếu dấu ']'"))?;
        let ipv6_str = &rest[..close];
        let after = &rest[close + 1..];
        let parsed: Ipv6Addr = ipv6_str
            .parse()
            .map_err(|_| anyhow!("Địa chỉ IPv6 không hợp lệ: '{ipv6_str}'"))?;
        let port = if after.is_empty() {
            None
        } else if let Some(p_str) = after.strip_prefix(':') {
            Some(parse_port(p_str)?)
        } else {
            bail!("Cổng mạng không hợp lệ sau địa chỉ IPv6: '{authority}'");
        };
        return Ok((parsed.to_string(), port));
    }

    let (raw_host, port) = match authority.rsplit_once(':') {
        Some((h, p_str)) if !h.contains(':') => (h, Some(parse_port(p_str)?)),
        Some(_) => bail!("Host chứa nhiều dấu ':' nhưng không phải IPv6 hợp lệ: '{authority}'"),
        None => (authority, None),
    };

    let host = raw_host.trim_end_matches('.').to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 {
        bail!("Tên miền (host) rỗng hoặc quá dài");
    }

    if let Some(ip) = parse_ip_literal(&host) {
        return Ok((ip.to_string(), port));
    }

    // Validate DNS hostname labels.
    if host.starts_with('.') || host.contains("..") {
        bail!("Tên miền không hợp lệ: '{host}'");
    }
    let labels: Vec<&str> = host.split('.').collect();
    for label in &labels {
        if label.is_empty() || label.len() > 63 {
            bail!("Nhãn tên miền không hợp lệ trong '{host}'");
        }
        if label.starts_with('-') || label.ends_with('-') {
            bail!("Nhãn tên miền không được bắt đầu/kết thúc bằng '-': '{host}'");
        }
        if !label
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        {
            bail!("Tên miền chứa ký tự không hợp lệ: '{host}'");
        }
    }
    // Reject all-numeric final TLD label (blocks malformed/obfuscated numeric IPv4 shorthands).
    if labels
        .last()
        .is_some_and(|tld| !tld.is_empty() && tld.bytes().all(|b| b.is_ascii_digit()))
    {
        bail!("Tên miền kết thúc bằng nhãn toàn số không hợp lệ: '{host}'");
    }

    Ok((host, port))
}

fn parse_port(p_str: &str) -> Result<u16> {
    if p_str.is_empty() || !p_str.bytes().all(|b| b.is_ascii_digit()) {
        bail!("Số cổng mạng không hợp lệ: '{p_str}'");
    }
    let port: u16 = p_str
        .parse()
        .map_err(|_| anyhow!("Số cổng mạng vượt quá phạm vi 1..=65535: '{p_str}'"))?;
    if port == 0 {
        bail!("Số cổng mạng không được bằng 0");
    }
    Ok(port)
}

/// Returns `true` for internal Tauri / Teza / localhost hostnames that Mini Apps must NEVER reach.
pub fn is_internal_tauri_or_localhost_host(host: &str) -> bool {
    let lower = host.trim_end_matches('.').to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "localhost"
            | "tauri.localhost"
            | "ipc.localhost"
            | "teza-app.localhost"
            | "teza-media.localhost"
            | "asset.localhost"
            | "local"
            | "localhost.localdomain"
            | "ip6-localhost"
            | "ip6-loopback"
    ) || lower.ends_with(".localhost")
        || lower.ends_with(".localhost.localdomain")
}

/// Parses standard IPv4/IPv6 literals as well as obfuscated 1/2/3/4-part `inet_aton`
/// decimal/hex/octal IPv4 shorthands (e.g. `2130706433`, `0x7f000001`, `127.1`, `127.0.1`, `0177.0.0.1`).
pub fn parse_ip_literal(host: &str) -> Option<IpAddr> {
    if let Ok(ip) = host.parse::<IpAddr>() {
        return Some(ip);
    }

    fn parse_inet_aton_part(part: &str) -> Option<u32> {
        if part.is_empty() {
            return None;
        }
        if let Some(hex) = part
            .strip_prefix("0x")
            .or_else(|| part.strip_prefix("0X"))
        {
            if hex.is_empty() || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
                return None;
            }
            return u32::from_str_radix(hex, 16).ok();
        }
        if part.len() > 1 && part.starts_with('0') {
            if !part.bytes().all(|b| (b'0'..=b'7').contains(&b)) {
                return None;
            }
            return u32::from_str_radix(part, 8).ok();
        }
        if !part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        part.parse::<u32>().ok()
    }

    let parts: Vec<&str> = host.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return None;
    }
    let mut nums = [0u32; 4];
    for (i, part) in parts.iter().enumerate() {
        nums[i] = parse_inet_aton_part(part)?;
    }

    let addr = match parts.len() {
        // `a` -> 32-bit integer
        1 => nums[0],
        // `a.b` -> a (8-bit) + b (24-bit), e.g. `127.1` -> `127.0.0.1`
        2 if nums[0] <= 0xff && nums[1] <= 0x00ff_ffff => (nums[0] << 24) | nums[1],
        // `a.b.c` -> a (8-bit) + b (8-bit) + c (16-bit), e.g. `127.0.1` -> `127.0.0.1`
        3 if nums[0] <= 0xff && nums[1] <= 0xff && nums[2] <= 0xffff => {
            (nums[0] << 24) | (nums[1] << 16) | nums[2]
        }
        // `a.b.c.d` -> 4 octets
        4 if nums[0] <= 0xff && nums[1] <= 0xff && nums[2] <= 0xff && nums[3] <= 0xff => {
            (nums[0] << 24) | (nums[1] << 16) | (nums[2] << 8) | nums[3]
        }
        _ => return None,
    };
    Some(IpAddr::V4(Ipv4Addr::from(addr)))
}

/// Checks if an `IpAddr` is loopback, private (RFC1918 / ULA), link-local (including cloud metadata),
/// CGNAT (`100.64.0.0/10`), multicast, broadcast, or unspecified.
pub fn is_non_public_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => is_non_public_ipv4(v4),
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_non_public_ipv4(mapped);
            }
            let segs = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                // Unique Local Address (fc00::/7)
                || (segs[0] & 0xfe00) == 0xfc00
                // Link-local unicast (fe80::/10)
                || (segs[0] & 0xffc0) == 0xfe80
                // Documentation (2001:db8::/32)
                || (segs[0] == 0x2001 && segs[1] == 0x0db8)
        }
    }
}

fn is_non_public_ipv4(v4: Ipv4Addr) -> bool {
    let o = v4.octets();
    v4.is_loopback()
        || v4.is_private()
        || v4.is_link_local()
        || v4.is_broadcast()
        || v4.is_documentation()
        || v4.is_multicast()
        || v4.is_unspecified()
        // "This network" 0.0.0.0/8
        || o[0] == 0
        // Shared address space / CGNAT 100.64.0.0/10
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        // Benchmarking 198.18.0.0/15
        || (o[0] == 198 && (o[1] == 18 || o[1] == 19))
        // Reserved / Class E 240.0.0.0/4
        || o[0] >= 240
}

/// Checks whether a target IP is a loopback / link-local / metadata / unspecified address
/// that must stay blocked even if private RFC1918 LAN access is explicitly opted in.
pub fn is_always_blocked_ip(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_loopback()
                || v4.is_link_local()
                || v4.is_unspecified()
                || v4.is_broadcast()
                || v4.is_multicast()
                || v4.octets()[0] == 0
        }
        IpAddr::V6(v6) => {
            if let Some(mapped) = v6.to_ipv4_mapped() {
                return is_always_blocked_ip(IpAddr::V4(mapped));
            }
            let segs = v6.segments();
            v6.is_loopback()
                || v6.is_unspecified()
                || v6.is_multicast()
                || (segs[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Validates a target host string against Teza's SSRF / internal-host policy.
pub fn validate_target_host_policy(host: &str, allow_private: bool) -> Result<()> {
    if is_internal_tauri_or_localhost_host(host) {
        bail!("Bị chặn truy cập tên miền nội bộ/localhost: '{host}'");
    }
    if let Some(ip) = parse_ip_literal(host) {
        validate_ip_policy(ip, allow_private)?;
    } else if !allow_private
        && (host.ends_with(".local") || host.ends_with(".internal") || host.ends_with(".lan"))
    {
        bail!("Tên miền mạng nội bộ ('{host}') bị chặn mặc định trừ khi cấu hình cho phép rõ ràng");
    }
    Ok(())
}

/// Validates a concrete (parsed or DNS-resolved) IP address against SSRF policy.
pub fn validate_ip_policy(ip: IpAddr, allow_private: bool) -> Result<()> {
    if is_always_blocked_ip(ip) {
        bail!("Bị chặn truy cập địa chỉ loopback/link-local/metadata: '{ip}'");
    }
    if !allow_private && is_non_public_ip(ip) {
        bail!("Bị chặn truy cập địa chỉ IP mạng nội bộ/riêng tư: '{ip}'");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_manifest_json() -> &'static str {
        r#"{
            "schemaVersion": 1,
            "id": "vn.teza.overtime-register",
            "name": "Đăng ký tăng ca",
            "version": "1.2.3",
            "author": "Teza Official",
            "description": "Nhân viên đăng ký tăng ca theo ngày/ca.",
            "scope": "group",
            "placements": ["side-panel", "full"],
            "entry": "index.html",
            "icon": "icon.svg",
            "permissions": [
                "theme:read",
                "group:info",
                "group:db",
                "composer:insert",
                "chat:post_summary",
                "ui:export_csv"
            ],
            "networkAllowlist": []
        }"#
    }

    #[test]
    fn valid_manifest_parses_and_classifies_permissions() {
        let m = MiniAppManifest::parse_and_validate(sample_manifest_json()).unwrap();
        assert_eq!(m.id, "vn.teza.overtime-register");
        assert_eq!(m.scope, MiniAppScope::Group);
        assert!(m.scope.supports_group());
        assert!(!m.scope.supports_personal());

        assert!(!MiniAppPermission::ThemeRead.is_sensitive());
        assert!(!MiniAppPermission::StorageLocal.is_sensitive());
        assert!(!MiniAppPermission::ComposerInsert.is_sensitive());
        assert!(!MiniAppPermission::UiToast.is_sensitive());
        assert!(!MiniAppPermission::UiExportCsv.is_sensitive());
        assert!(!MiniAppPermission::UiExportXlsx.is_sensitive());
        assert!(MiniAppPermission::UiExportXlsx.is_basic());
        assert_eq!(
            MiniAppPermission::from_permission_str("ui:export_xlsx"),
            Some(MiniAppPermission::UiExportXlsx)
        );

        assert!(MiniAppPermission::ThreadContext.is_sensitive());
        assert!(MiniAppPermission::GroupInfo.is_sensitive());
        assert!(MiniAppPermission::GroupDb.is_sensitive());
        assert!(MiniAppPermission::MessagesSelection.is_sensitive());
        assert!(MiniAppPermission::MessagesReadRecent.is_sensitive());
        assert!(MiniAppPermission::ChatPostSummary.is_sensitive());
        assert!(MiniAppPermission::NetFetch.is_sensitive());

        let sens = m.sensitive_permissions();
        assert_eq!(
            sens,
            vec![
                MiniAppPermission::GroupInfo,
                MiniAppPermission::GroupDb,
                MiniAppPermission::ChatPostSummary,
            ]
        );
    }

    #[test]
    fn rejects_invalid_schema_id_version_and_paths() {
        // Bad schemaVersion
        let bad_schema = sample_manifest_json().replace("\"schemaVersion\": 1", "\"schemaVersion\": 2");
        assert!(MiniAppManifest::parse_and_validate(&bad_schema).is_err());

        // Bad IDs
        for bad_id in [
            "ab",
            "VN.Teza.App",
            "-starts-dash",
            ".starts-dot",
            "ends-dot.",
            "has..dots",
            "has_underscore",
            "has/slash",
            &"a".repeat(65),
        ] {
            assert!(validate_app_id(bad_id).is_err(), "expected invalid id: {bad_id}");
        }
        assert!(validate_app_id("abc").is_ok());
        assert!(validate_app_id("vn.teza.app-01").is_ok());

        // Bad semver
        for bad_ver in ["1.0", "01.0.0", "1.0.0.0", "v1.0.0", "1.0.0-", "1.0.0+"] {
            assert!(validate_semver(bad_ver).is_err(), "expected invalid semver: {bad_ver}");
        }
        assert!(validate_semver("1.0.0").is_ok());
        assert!(validate_semver("2.1.0-beta.1+build.42").is_ok());

        // Bad entry paths
        let traversal = sample_manifest_json().replace("index.html", "../evil.html");
        assert!(MiniAppManifest::parse_and_validate(&traversal).is_err());
        let non_html = sample_manifest_json().replace("index.html", "app.js");
        assert!(MiniAppManifest::parse_and_validate(&non_html).is_err());
    }

    #[test]
    fn network_allowlist_blocks_internal_loopback_private_and_requires_net_fetch() {
        // Non-empty allowlist without `net:fetch` fails.
        let missing_perm = sample_manifest_json().replace(
            "\"networkAllowlist\": []",
            "\"networkAllowlist\": [\"https://api.example.com\"]",
        );
        assert!(MiniAppManifest::parse_and_validate(&missing_perm).is_err());

        // Valid public allowlist entries.
        assert!(validate_network_allowlist_entry("https://api.example.com", false).is_ok());
        assert!(validate_network_allowlist_entry("https://*.example.com/v1/", false).is_ok());
        assert!(validate_network_allowlist_entry("http://api.example.org:8080/hooks", false).is_ok());

        // Blocked internal Tauri / loopback / metadata / private IPs.
        for blocked in [
            "http://localhost:3000",
            "http://tauri.localhost",
            "http://ipc.localhost",
            "http://teza-app.localhost",
            "http://teza-media.localhost",
            "https://sub.localhost",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.5",
            "http://172.16.1.10",
            "http://192.168.1.50",
            "http://100.64.0.1",
            "http://[::ffff:127.0.0.1]",
            "http://2130706433",
            "http://0x7f000001",
            "http://0177.0.0.1",
            "http://127.1:8080",
            "http://127.0.1",
            "http://10.1",
            "http://192.168.1",
            "http://169.254.43518",
            "https://*.com",
            "https://user:pass@api.example.com",
            "ftp://api.example.com",
        ] {
            assert!(
                validate_network_allowlist_entry(blocked, false).is_err(),
                "expected blocked allowlist entry: {blocked}"
            );
        }

        // URL path traversal (`..` / `%2e%2e` / `%2f`) rejected by `parse_http_url` (P1-3).
        for bad_path_url in [
            "https://api.example.com/v1/../admin",
            "https://api.example.com/v1/%2e%2e/admin",
            "https://api.example.com/v1/%2E%2E/admin",
            "https://api.example.com/v1/./secret",
            "https://api.example.com/v1/%2fadmin",
            "http://127.1:8080/ping",
            "http://127.0.1/ping",
        ] {
            let parsed = parse_http_url(bad_path_url);
            if let Ok(u) = parsed {
                assert!(
                    validate_target_host_policy(&u.host, false).is_err(),
                    "expected SSRF block for {bad_path_url}"
                );
            }
        }

        // Explicit private LAN opt-in allows RFC1918 while STILL blocking loopback/Tauri/metadata.
        assert!(validate_network_allowlist_entry("http://192.168.1.50:8080", true).is_ok());
        assert!(validate_network_allowlist_entry("http://10.0.0.5/api", true).is_ok());
        assert!(validate_network_allowlist_entry("http://127.0.0.1:8080", true).is_err());
        assert!(validate_network_allowlist_entry("http://tauri.localhost", true).is_err());
        assert!(validate_network_allowlist_entry("http://169.254.169.254", true).is_err());
    }
}
