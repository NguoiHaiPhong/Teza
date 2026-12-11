//! `.teza-app` archive verification, `manifest.json` validation, SHA-256/Minisign checks,
//! and safe atomic package storage on disk.

use std::collections::HashSet;
use std::io::Read;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use anyhow::{anyhow, bail, Context, Result};
use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;

pub const MAX_PACKAGE_FILES: usize = 200;
pub const MAX_MANIFEST_BYTES: usize = 64 * 1024;
pub const MAX_IDENTIFIER_LEN: usize = 128;

const FORBIDDEN_ASSET_EXTENSIONS: &[&str] = &[
    "exe", "dll", "bat", "cmd", "ps1", "psm1", "vbs", "vbe", "msi", "msp", "scr", "com", "pif",
    "hta", "jar", "sh", "bash", "zsh", "so", "dylib", "appimage", "lnk", "reg",
];

const ALLOWED_MANIFEST_PERMISSIONS: &[&str] = &[
    "theme:read",
    "storage:local",
    "composer:insert",
    "ui:toast",
    "ui:export_csv",
    "ui:export_xlsx",
    "thread:context",
    "group:info",
    "group:db",
    "messages:selection",
    "messages:read_recent",
    "chat:post_summary",
    "net:fetch",
];

const ZIP_LOCAL_FILE_HEADER_SIG: u32 = 0x0403_4b50;
const ZIP_CENTRAL_DIR_HEADER_SIG: u32 = 0x0201_4b50;
const ZIP_EOCD_SIG: u32 = 0x0605_4b50;

static ATOMIC_TEMP_COUNTER: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize, Deserialize)]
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
    #[serde(default = "default_scope")]
    pub scope: String,
    #[serde(default)]
    pub placements: Vec<String>,
    pub entry: String,
    #[serde(default)]
    pub icon: Option<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
    #[serde(default)]
    pub network_allowlist: Vec<String>,
    #[serde(default)]
    pub category: Option<String>,
}

fn default_scope() -> String {
    "personal".to_string()
}

#[derive(Debug, Clone)]
pub struct VerifiedPackage {
    pub manifest: MiniAppManifest,
    pub manifest_json: String,
    pub sha256: String,
    pub file_count: usize,
    pub total_uncompressed_bytes: usize,
}

/// Compute lowercase hex SHA-256 of arbitrary bytes.
pub fn sha256_hex(data: &[u8]) -> String {
    let digest = Sha256::digest(data);
    hex_encode(&digest)
}

pub fn hex_encode(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

/// Normalize and validate a 64-character hexadecimal SHA-256 string.
pub fn normalize_sha256_hex(raw: &str) -> Result<String> {
    let trimmed = raw.trim();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        bail!("invalid SHA-256 hex digest (expected 64 hex characters)");
    }
    Ok(trimmed.to_ascii_lowercase())
}

/// Constant-time comparison of two SHA-256 hex digests (case-insensitive after validation).
pub fn constant_time_sha256_eq(a: &str, b: &str) -> bool {
    let Ok(na) = normalize_sha256_hex(a) else {
        return false;
    };
    let Ok(nb) = normalize_sha256_hex(b) else {
        return false;
    };
    bool::from(na.as_bytes().ct_eq(nb.as_bytes()))
}

/// Validate a Mini App reverse-DNS identifier (`^[a-z0-9][a-z0-9.-]{2,63}$`, no `..`, no trailing `.` or `-`).
pub fn validate_app_id(id: &str) -> Result<()> {
    let bytes = id.as_bytes();
    if bytes.len() < 3 || bytes.len() > 64 {
        bail!("app_id must be 3..=64 ASCII characters");
    }
    if !bytes[0].is_ascii_lowercase() && !bytes[0].is_ascii_digit() {
        bail!("app_id must start with lowercase alphanumeric character");
    }
    let last = bytes[bytes.len() - 1];
    if !last.is_ascii_lowercase() && !last.is_ascii_digit() {
        bail!("app_id must end with lowercase alphanumeric character");
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'.' || *b == b'-')
    {
        bail!("app_id contains invalid characters (allowed: a-z, 0-9, '.', '-')");
    }
    if id.contains("..") {
        bail!("app_id must not contain consecutive dots '..'");
    }
    Ok(())
}

/// Validate strict SemVer (`MAJOR.MINOR.PATCH[-prerelease][+build]`).
pub fn validate_version(version: &str) -> Result<()> {
    if version.is_empty() || version.len() > 64 {
        bail!("version must be 1..=64 characters");
    }
    if version
        .bytes()
        .any(|b| !b.is_ascii() || b <= 0x20 || b == 0x7f || b == b'/' || b == b'\\')
        || version.contains("..")
    {
        bail!("version contains invalid characters");
    }
    let without_build = match version.split_once('+') {
        Some((main, build)) => {
            if build.is_empty()
                || !build
                    .split('.')
                    .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
            {
                bail!("invalid SemVer build metadata");
            }
            main
        }
        None => version,
    };
    let core = match without_build.split_once('-') {
        Some((c, pre)) => {
            if pre.is_empty()
                || !pre
                    .split('.')
                    .all(|seg| !seg.is_empty() && seg.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
            {
                bail!("invalid SemVer prerelease identifier");
            }
            c
        }
        None => without_build,
    };
    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        bail!("version must follow MAJOR.MINOR.PATCH SemVer format");
    }
    for part in parts {
        if part.is_empty()
            || !part.bytes().all(|b| b.is_ascii_digit())
            || (part.len() > 1 && part.starts_with('0'))
        {
            bail!("invalid numeric SemVer component '{part}'");
        }
        let _: u64 = part.parse().context("SemVer component overflow")?;
    }
    Ok(())
}

/// Validate safe path-free identifier for `group_id`, `uid`, `collection`, `record_id`, `category`.
pub fn validate_safe_identifier(value: &str, field_name: &str) -> Result<()> {
    if value.is_empty() || value.len() > MAX_IDENTIFIER_LEN {
        bail!("{field_name} must be 1..={MAX_IDENTIFIER_LEN} characters");
    }
    if value == "." || value == ".." || value.contains("..") {
        bail!("{field_name} must not contain '..'");
    }
    if field_name == "group_id" && value.contains(':') {
        bail!("{field_name} must not contain ':'");
    }
    if !value.bytes().all(|b| {
        b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-' | b':' | b'@')
    }) {
        bail!(
            "{field_name} contains invalid characters (allowed: A-Z, a-z, 0-9, '.', '_', '-', ':', '@')"
        );
    }
    Ok(())
}

/// Validate a relative entry path inside a `.teza-app` archive.
fn validate_archive_entry_path(raw: &str) -> Result<String> {
    if raw.is_empty() || raw.len() > 256 {
        bail!("archive entry path must be 1..=256 bytes");
    }
    if raw.starts_with('/') || raw.starts_with('\\') || raw.contains('\\') || raw.contains(':') {
        bail!("archive entry path '{raw}' must be a clean forward-slash relative path");
    }
    if raw.bytes().any(|b| b < 0x20 || b == 0x7f) {
        bail!("archive entry path contains control characters");
    }
    let clean = raw.trim_end_matches('/');
    if clean.is_empty() {
        bail!("archive entry path is empty");
    }
    for segment in clean.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            bail!("archive entry path '{raw}' contains forbidden traversal segment");
        }
    }
    if !raw.ends_with('/') {
        if let Some((_, ext)) = clean.rsplit_once('.') {
            let ext_lower = ext.to_ascii_lowercase();
            if FORBIDDEN_ASSET_EXTENSIONS.contains(&ext_lower.as_str()) {
                bail!("archive entry '{raw}' uses forbidden executable extension '.{ext_lower}'");
            }
        }
    }
    Ok(clean.to_string())
}

/// Compute IEEE 802.3 CRC-32 checksum.
pub fn crc32_ieee(data: &[u8]) -> u32 {
    let mut crc: u32 = 0xffff_ffff;
    for &byte in data {
        crc ^= u32::from(byte);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xedb8_8320 & mask);
        }
    }
    !crc
}

fn read_u16_le(buf: &[u8], off: usize) -> Result<u16> {
    let slice = buf
        .get(off..off + 2)
        .ok_or_else(|| anyhow!("unexpected EOF reading u16 in ZIP"))?;
    Ok(u16::from_le_bytes([slice[0], slice[1]]))
}

fn read_u32_le(buf: &[u8], off: usize) -> Result<u32> {
    let slice = buf
        .get(off..off + 4)
        .ok_or_else(|| anyhow!("unexpected EOF reading u32 in ZIP"))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn find_eocd_offset(bytes: &[u8]) -> Result<usize> {
    if bytes.len() < 22 {
        bail!("archive too small to be a valid .teza-app ZIP");
    }
    let max_back = bytes.len().min(65_557);
    let start = bytes.len() - max_back;
    for pos in (start..=bytes.len() - 22).rev() {
        if read_u32_le(bytes, pos)? == ZIP_EOCD_SIG {
            let comment_len = usize::from(read_u16_le(bytes, pos + 20)?);
            if pos + 22 + comment_len == bytes.len() {
                return Ok(pos);
            }
        }
    }
    bail!("missing ZIP end-of-central-directory record")
}

/// Validate a `.teza-app` ZIP archive completely against zip-slip, zip-bomb, symlink,
/// executable-extension, CRC-32, and `manifest.json` schema rules.
pub fn inspect_teza_app_archive(
    bytes: &[u8],
    max_package_bytes: usize,
) -> Result<VerifiedPackage> {
    if bytes.is_empty() {
        bail!("package archive is empty");
    }
    if bytes.len() > max_package_bytes {
        bail!(
            "package archive size {} exceeds limit of {} bytes",
            bytes.len(),
            max_package_bytes
        );
    }

    let eocd_off = find_eocd_offset(bytes)?;
    let disk_num = read_u16_le(bytes, eocd_off + 4)?;
    let cd_disk = read_u16_le(bytes, eocd_off + 6)?;
    if disk_num != 0 || cd_disk != 0 {
        bail!("multi-disk ZIP archives are not supported");
    }
    let entry_count = usize::from(read_u16_le(bytes, eocd_off + 10)?);
    if entry_count == 0 {
        bail!("ZIP archive contains no files");
    }
    if entry_count > MAX_PACKAGE_FILES {
        bail!("ZIP archive exceeds maximum {MAX_PACKAGE_FILES} file entries");
    }
    let cd_size = read_u32_le(bytes, eocd_off + 12)? as usize;
    let cd_offset = read_u32_le(bytes, eocd_off + 16)? as usize;
    let cd_end = cd_offset
        .checked_add(cd_size)
        .ok_or_else(|| anyhow!("ZIP central directory offset overflow"))?;
    if cd_end > eocd_off {
        bail!("ZIP central directory extends past EOCD");
    }

    let mut seen_paths = HashSet::with_capacity(entry_count);
    let mut file_paths = HashSet::with_capacity(entry_count);
    let mut total_uncompressed: usize = 0;
    let mut manifest_bytes: Option<Vec<u8>> = None;
    let mut file_count = 0usize;

    let mut cursor = cd_offset;
    for _ in 0..entry_count {
        if cursor + 46 > cd_end {
            bail!("truncated ZIP central directory header");
        }
        if read_u32_le(bytes, cursor)? != ZIP_CENTRAL_DIR_HEADER_SIG {
            bail!("invalid ZIP central directory header signature");
        }
        let version_made_by = read_u16_le(bytes, cursor + 4)?;
        let flags = read_u16_le(bytes, cursor + 8)?;
        let method = read_u16_le(bytes, cursor + 10)?;
        let expected_crc = read_u32_le(bytes, cursor + 16)?;
        let comp_size = read_u32_le(bytes, cursor + 20)? as usize;
        let uncomp_size = read_u32_le(bytes, cursor + 24)? as usize;
        let name_len = usize::from(read_u16_le(bytes, cursor + 28)?);
        let extra_len = usize::from(read_u16_le(bytes, cursor + 30)?);
        let comment_len = usize::from(read_u16_le(bytes, cursor + 32)?);
        let external_attr = read_u32_le(bytes, cursor + 38)?;
        let local_header_off = read_u32_le(bytes, cursor + 42)? as usize;

        if (flags & 0x0001) != 0 {
            bail!("encrypted ZIP entries are not supported");
        }

        // Reject Unix/macOS symlinks (0o120000).
        let made_by_os = version_made_by >> 8;
        let unix_mode = (external_attr >> 16) & 0o170000;
        if (made_by_os == 3 || made_by_os == 19) && unix_mode == 0o120000 {
            bail!("symlink entries are forbidden inside .teza-app archives");
        }
        if unix_mode == 0o120000 {
            bail!("symlink entries are forbidden inside .teza-app archives");
        }

        let name_start = cursor + 46;
        let name_end = name_start + name_len;
        if name_end + extra_len + comment_len > cd_end {
            bail!("ZIP central directory entry exceeds central directory bounds");
        }
        let raw_name = std::str::from_utf8(&bytes[name_start..name_end])
            .context("ZIP entry name is not valid UTF-8")?;
        let is_dir = raw_name.ends_with('/');
        let clean_name = validate_archive_entry_path(raw_name)?;
        if !seen_paths.insert(clean_name.to_ascii_lowercase()) {
            bail!("duplicate or case-colliding ZIP entry path '{clean_name}'");
        }

        cursor = name_end + extra_len + comment_len;

        if is_dir {
            continue;
        }
        file_count += 1;
        file_paths.insert(clean_name.clone());

        if uncomp_size > max_package_bytes {
            bail!("ZIP entry '{clean_name}' declared uncompressed size exceeds package limit");
        }
        let projected_total = total_uncompressed
            .checked_add(uncomp_size)
            .ok_or_else(|| anyhow!("ZIP total uncompressed size overflow"))?;
        if projected_total > max_package_bytes {
            bail!("ZIP total uncompressed size exceeds package limit");
        }

        // Parse local file header and extract bounded bytes to catch zip-bombs & verify CRC-32.
        if local_header_off + 30 > cd_offset {
            bail!("ZIP local file header out of bounds for '{clean_name}'");
        }
        if read_u32_le(bytes, local_header_off)? != ZIP_LOCAL_FILE_HEADER_SIG {
            bail!("invalid ZIP local file header signature for '{clean_name}'");
        }
        let lf_name_len = usize::from(read_u16_le(bytes, local_header_off + 26)?);
        let lf_extra_len = usize::from(read_u16_le(bytes, local_header_off + 28)?);
        let data_start = local_header_off
            .checked_add(30)
            .and_then(|v| v.checked_add(lf_name_len))
            .and_then(|v| v.checked_add(lf_extra_len))
            .ok_or_else(|| anyhow!("ZIP local data offset overflow"))?;
        let data_end = data_start
            .checked_add(comp_size)
            .ok_or_else(|| anyhow!("ZIP compressed data end overflow"))?;
        if data_end > cd_offset {
            bail!("ZIP entry data for '{clean_name}' extends past central directory");
        }

        let compressed = &bytes[data_start..data_end];
        let remaining_budget = max_package_bytes - total_uncompressed;
        let extracted = match method {
            0 => {
                if comp_size != uncomp_size {
                    bail!("STORED ZIP entry '{clean_name}' size mismatch");
                }
                if compressed.len() > remaining_budget {
                    bail!("ZIP entry '{clean_name}' exceeds remaining uncompressed budget");
                }
                compressed.to_vec()
            }
            8 => {
                let cap = remaining_budget.min(uncomp_size).saturating_add(1);
                let mut decoder = DeflateDecoder::new(compressed).take(cap as u64);
                let mut out = Vec::with_capacity(uncomp_size.min(64 * 1024));
                decoder
                    .read_to_end(&mut out)
                    .with_context(|| format!("failed to inflate ZIP entry '{clean_name}'"))?;
                if out.len() > remaining_budget || out.len() != uncomp_size {
                    bail!(
                        "ZIP entry '{clean_name}' inflated size mismatch or exceeded budget (zip-bomb guard)"
                    );
                }
                out
            }
            other => bail!("unsupported ZIP compression method {other} for '{clean_name}'"),
        };

        if crc32_ieee(&extracted) != expected_crc {
            bail!("CRC-32 mismatch for ZIP entry '{clean_name}'");
        }

        total_uncompressed = total_uncompressed
            .checked_add(extracted.len())
            .ok_or_else(|| anyhow!("uncompressed byte total overflow"))?;
        if total_uncompressed > max_package_bytes {
            bail!("ZIP archive exceeded max uncompressed byte limit");
        }

        if clean_name == "manifest.json" {
            if extracted.len() > MAX_MANIFEST_BYTES {
                bail!("manifest.json exceeds 64 KiB limit");
            }
            manifest_bytes = Some(extracted);
        }
    }

    let raw_manifest = manifest_bytes
        .ok_or_else(|| anyhow!(".teza-app archive is missing required manifest.json"))?;
    let manifest_str =
        String::from_utf8(raw_manifest).context("manifest.json is not valid UTF-8")?;
    let manifest: MiniAppManifest =
        serde_json::from_str(&manifest_str).context("invalid manifest.json schema")?;
    validate_manifest(&manifest, &file_paths)?;

    let canonical_manifest_json =
        serde_json::to_string(&manifest).context("failed to serialize validated manifest")?;

    Ok(VerifiedPackage {
        manifest,
        manifest_json: canonical_manifest_json,
        sha256: sha256_hex(bytes),
        file_count,
        total_uncompressed_bytes: total_uncompressed,
    })
}

pub fn validate_manifest(manifest: &MiniAppManifest, archive_files: &HashSet<String>) -> Result<()> {
    if manifest.schema_version != 1 {
        bail!(
            "unsupported manifest schemaVersion {} (expected 1)",
            manifest.schema_version
        );
    }
    validate_app_id(&manifest.id)?;
    validate_version(&manifest.version)?;
    let name_trimmed = manifest.name.trim();
    if name_trimmed.is_empty() || name_trimmed.chars().count() > 128 {
        bail!("manifest.name must be 1..=128 characters");
    }
    if !matches!(manifest.scope.as_str(), "personal" | "group" | "both") {
        bail!(
            "invalid manifest.scope '{}' (expected 'personal', 'group', or 'both')",
            manifest.scope
        );
    }
    let clean_entry = validate_archive_entry_path(&manifest.entry)
        .context("invalid manifest.entry path")?;
    let entry_lower = clean_entry.to_ascii_lowercase();
    if !(entry_lower.ends_with(".html") || entry_lower.ends_with(".htm")) {
        bail!("manifest.entry '{clean_entry}' must end with .html or .htm");
    }
    if !archive_files.contains(&clean_entry) {
        bail!("manifest.entry '{clean_entry}' does not exist in archive");
    }
    if let Some(ref icon) = manifest.icon {
        if !icon.trim().is_empty() {
            let clean_icon = validate_archive_entry_path(icon)
                .context("invalid manifest.icon path")?;
            if !archive_files.contains(&clean_icon) {
                bail!("manifest.icon '{clean_icon}' does not exist in archive");
            }
        }
    }
    if manifest.permissions.len() > 32 {
        bail!("manifest.permissions exceeds limit of 32 entries");
    }
    let mut seen_perms = HashSet::with_capacity(manifest.permissions.len());
    for perm in &manifest.permissions {
        if !ALLOWED_MANIFEST_PERMISSIONS.contains(&perm.as_str()) {
            bail!("unknown or forbidden manifest permission '{perm}'");
        }
        seen_perms.insert(perm.as_str());
    }
    if manifest.network_allowlist.len() > 32 {
        bail!("manifest.networkAllowlist exceeds limit of 32 entries");
    }
    for entry in &manifest.network_allowlist {
        validate_network_allowlist_entry(entry)?;
    }
    Ok(())
}

/// Validate a `manifest.networkAllowlist` entry matching Teza Desktop SSRF / origin hardening:
/// HTTPS-only, no credentials/query/fragment/path-traversal, and no loopback/private/local/IP hosts.
pub fn validate_network_allowlist_entry(raw: &str) -> Result<()> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 256
        || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        bail!("invalid networkAllowlist entry '{raw}'");
    }
    let rest = trimmed
        .strip_prefix("https://")
        .ok_or_else(|| anyhow!("networkAllowlist entry '{raw}' must use https://"))?;
    if rest.contains('?') || rest.contains('#') || rest.contains('\\') {
        bail!("networkAllowlist entry '{raw}' must not contain query, fragment, or backslashes");
    }

    let (authority, path_part) = match rest.find('/') {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, ""),
    };
    if authority.is_empty() || authority.contains('@') {
        bail!("networkAllowlist entry '{raw}' contains empty host or forbidden userinfo");
    }

    // Reject raw or percent-encoded dot-segments, encoded slashes, and NUL bytes in path prefix.
    if !path_part.is_empty() {
        let lower_path = path_part.to_ascii_lowercase();
        if lower_path.contains("%2e")
            || lower_path.contains("%2f")
            || lower_path.contains("%5c")
            || lower_path.contains("%00")
        {
            bail!("networkAllowlist entry '{raw}' contains forbidden percent-encoded path chars");
        }
        for seg in path_part.split('/') {
            if seg == "." || seg == ".." {
                bail!("networkAllowlist entry '{raw}' contains forbidden path traversal segment");
            }
        }
    }

    // Parse host[:port] and reject IPv6 brackets, IP literals, inet_aton shorthands, and internal domains.
    if authority.starts_with('[') || authority.contains(']') {
        bail!("networkAllowlist entry '{raw}' must not use raw IPv6 literal");
    }
    let host = match authority.rsplit_once(':') {
        Some((h, port_s)) => {
            let port: u16 = port_s
                .parse()
                .map_err(|_| anyhow!("invalid port in networkAllowlist entry '{raw}'"))?;
            if port == 0 {
                bail!("port 0 is forbidden in networkAllowlist entry '{raw}'");
            }
            h
        }
        None => authority,
    };
    let host_lower = host.trim_end_matches('.').to_ascii_lowercase();
    if host_lower.is_empty() || host_lower.len() > 253 {
        bail!("invalid host in networkAllowlist entry '{raw}'");
    }
    if host_lower.parse::<IpAddr>().is_ok() || looks_like_numeric_ipv4(&host_lower) {
        bail!("networkAllowlist entry '{raw}' must use a public DNS hostname, not an IP literal");
    }
    if host_lower == "localhost"
        || host_lower.ends_with(".localhost")
        || host_lower.ends_with(".local")
        || host_lower.ends_with(".internal")
        || host_lower.ends_with(".arpa")
        || host_lower.ends_with(".lan")
        || host_lower.ends_with(".home")
    {
        bail!("networkAllowlist entry '{raw}' targets forbidden local/internal domain");
    }

    let labels: Vec<&str> = host_lower.split('.').collect();
    if labels.len() < 2 {
        bail!("networkAllowlist entry '{raw}' must be a fully-qualified domain name");
    }
    for label in &labels {
        let bytes = label.as_bytes();
        if bytes.is_empty()
            || bytes.len() > 63
            || !bytes[0].is_ascii_alphanumeric()
            || !bytes[bytes.len() - 1].is_ascii_alphanumeric()
            || !bytes
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || *b == b'-')
        {
            bail!("invalid DNS label '{label}' in networkAllowlist entry '{raw}'");
        }
    }
    if labels
        .last()
        .map(|tld| tld.bytes().all(|b| b.is_ascii_digit()))
        .unwrap_or(true)
    {
        bail!("networkAllowlist entry '{raw}' must not have an all-numeric TLD");
    }

    Ok(())
}

/// Detect 1/2/3/4-part `inet_aton` numeric IPv4 shorthands (decimal, octal `0...`, hex `0x...`).
fn looks_like_numeric_ipv4(host: &str) -> bool {
    let parts: Vec<&str> = host.split('.').collect();
    if parts.is_empty() || parts.len() > 4 {
        return false;
    }
    parts.iter().all(|part| {
        if part.is_empty() {
            return false;
        }
        if let Some(hex_part) = part.strip_prefix("0x").or_else(|| part.strip_prefix("0X")) {
            !hex_part.is_empty() && u64::from_str_radix(hex_part, 16).is_ok()
        } else if part.len() > 1 && part.starts_with('0') {
            u64::from_str_radix(part, 8).is_ok()
        } else {
            part.parse::<u64>().is_ok()
        }
    })
}

/// Verify an optional or required Minisign signature against raw package bytes.
pub fn verify_minisign_signature(
    public_key_b64: &str,
    signature_text: &str,
    package_bytes: &[u8],
) -> Result<()> {
    let pk = minisign_verify::PublicKey::from_base64(public_key_b64.trim())
        .map_err(|e| anyhow!("invalid minisign public key: {e:?}"))?;
    let sig = minisign_verify::Signature::decode(signature_text.trim())
        .map_err(|e| anyhow!("invalid minisign signature format: {e:?}"))?;
    pk.verify(package_bytes, &sig, false)
        .map_err(|e| anyhow!("minisign signature verification failed: {e:?}"))?;
    Ok(())
}

/// Compute deterministic safe storage path for a Store package.
pub fn store_package_path(packages_dir: &Path, app_id: &str, version: &str) -> Result<PathBuf> {
    validate_app_id(app_id)?;
    validate_version(version)?;
    Ok(packages_dir
        .join("store")
        .join(app_id)
        .join(format!("{version}.teza-app")))
}

/// Compute deterministic safe storage path for a Group package.
pub fn group_package_path(
    packages_dir: &Path,
    group_id: &str,
    app_id: &str,
    version: &str,
) -> Result<PathBuf> {
    validate_safe_identifier(group_id, "group_id")?;
    if group_id.contains(':') {
        bail!("group_id must not contain ':'");
    }
    validate_app_id(app_id)?;
    validate_version(version)?;
    Ok(packages_dir
        .join("groups")
        .join(group_id)
        .join(app_id)
        .join(format!("{version}.teza-app")))
}

fn ensure_no_symlink_components(base_dir: &Path, target: &Path) -> Result<()> {
    let rel = target
        .strip_prefix(base_dir)
        .map_err(|_| anyhow!("package path escapes packages directory"))?;
    let mut cur = base_dir.to_path_buf();
    for comp in rel.components() {
        match comp {
            Component::Normal(part) => {
                cur.push(part);
                if let Ok(meta) = std::fs::symlink_metadata(&cur) {
                    if meta.file_type().is_symlink() {
                        bail!("refusing to traverse or overwrite symlink '{}'", cur.display());
                    }
                }
            }
            _ => bail!("forbidden path component in package storage path"),
        }
    }
    Ok(())
}

/// Atomically write package bytes under `packages_dir` (refusing symlinks and path escape).
pub fn write_package_atomic(packages_dir: &Path, target: &Path, bytes: &[u8]) -> Result<()> {
    std::fs::create_dir_all(packages_dir)
        .with_context(|| format!("failed to create packages dir {}", packages_dir.display()))?;
    ensure_no_symlink_components(packages_dir, target)?;

    let parent = target
        .parent()
        .ok_or_else(|| anyhow!("package target path missing parent directory"))?;
    std::fs::create_dir_all(parent)
        .with_context(|| format!("failed to create package parent {}", parent.display()))?;
    ensure_no_symlink_components(packages_dir, target)?;

    let seq = ATOMIC_TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = target
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| anyhow!("invalid target package filename"))?;
    let tmp_path = parent.join(format!(".{file_name}.{pid}.{seq}.tmp"));

    std::fs::write(&tmp_path, bytes)
        .with_context(|| format!("failed to write temp package {}", tmp_path.display()))?;

    // Windows std::fs::rename fails if target exists; remove existing non-symlink target safely.
    if let Ok(meta) = std::fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            let _ = std::fs::remove_file(&tmp_path);
            bail!("refusing to overwrite symlink {}", target.display());
        }
        if let Err(err) = std::fs::remove_file(target) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(err).with_context(|| format!("failed to replace {}", target.display()));
        }
    }
    if let Err(err) = std::fs::rename(&tmp_path, target) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(err).with_context(|| {
            format!(
                "failed to rename temp package {} -> {}",
                tmp_path.display(),
                target.display()
            )
        });
    }
    Ok(())
}

/// Read a stored package from disk, verifying path containment, size cap, non-symlink,
/// and constant-time SHA-256 integrity against the DB-locked hash.
pub fn read_verified_package(
    packages_dir: &Path,
    stored_path: &Path,
    expected_sha256: &str,
    max_package_bytes: usize,
) -> Result<Vec<u8>> {
    ensure_no_symlink_components(packages_dir, stored_path)?;
    let canon_base = std::fs::canonicalize(packages_dir)
        .with_context(|| format!("packages dir missing: {}", packages_dir.display()))?;
    let canon_file = std::fs::canonicalize(stored_path)
        .with_context(|| format!("package file missing: {}", stored_path.display()))?;
    if !canon_file.starts_with(&canon_base) {
        bail!("stored package path escapes packages directory");
    }
    let meta = std::fs::symlink_metadata(&canon_file)?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        bail!("stored package path is not a regular file");
    }
    if meta.len() > max_package_bytes as u64 {
        bail!("stored package exceeds max_package_bytes");
    }
    let bytes = std::fs::read(&canon_file)
        .with_context(|| format!("failed to read package {}", canon_file.display()))?;
    if bytes.len() > max_package_bytes {
        bail!("stored package grew past max_package_bytes");
    }
    let actual_sha = sha256_hex(&bytes);
    if !constant_time_sha256_eq(&actual_sha, expected_sha256) {
        bail!("package integrity check failed: disk SHA-256 does not match database record");
    }
    Ok(bytes)
}

/// Safely delete a stored package file only if it lives strictly inside `packages_dir`.
pub fn remove_stored_package_if_contained(packages_dir: &Path, stored_path: &Path) {
    if ensure_no_symlink_components(packages_dir, stored_path).is_err() {
        return;
    }
    if let (Ok(canon_base), Ok(canon_file)) = (
        std::fs::canonicalize(packages_dir),
        std::fs::canonicalize(stored_path),
    ) {
        if canon_file.starts_with(&canon_base) && canon_file.is_file() {
            let _ = std::fs::remove_file(&canon_file);
        }
    }
}

/// Build a deterministic STORED (uncompressed) ZIP archive from `(path, content)` pairs.
/// Used by tests and package tooling.
pub fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut central_dir = Vec::new();

    for &(name, data) in entries {
        let local_offset = out.len() as u32;
        let name_bytes = name.as_bytes();
        let crc = crc32_ieee(data);
        let size = data.len() as u32;

        // Local file header
        out.extend_from_slice(&ZIP_LOCAL_FILE_HEADER_SIG.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method 0 = STORED
        out.extend_from_slice(&0u16.to_le_bytes()); // mod time
        out.extend_from_slice(&0u16.to_le_bytes()); // mod date
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&size.to_le_bytes());
        out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes()); // extra len
        out.extend_from_slice(name_bytes);
        out.extend_from_slice(data);

        // Central directory header
        central_dir.extend_from_slice(&ZIP_CENTRAL_DIR_HEADER_SIG.to_le_bytes());
        central_dir.extend_from_slice(&0x0314u16.to_le_bytes()); // Unix, 2.0
        central_dir.extend_from_slice(&20u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes());
        central_dir.extend_from_slice(&crc.to_le_bytes());
        central_dir.extend_from_slice(&size.to_le_bytes());
        central_dir.extend_from_slice(&size.to_le_bytes());
        central_dir.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // extra len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // comment len
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central_dir.extend_from_slice(&0u16.to_le_bytes()); // internal attr
        central_dir.extend_from_slice(&(0o100644u32 << 16).to_le_bytes()); // regular file 0644
        central_dir.extend_from_slice(&local_offset.to_le_bytes());
        central_dir.extend_from_slice(name_bytes);
    }

    let cd_offset = out.len() as u32;
    let cd_size = central_dir.len() as u32;
    out.extend_from_slice(&central_dir);

    // End of central directory
    let count = entries.len() as u16;
    out.extend_from_slice(&ZIP_EOCD_SIG.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());

    out
}

#[cfg(test)]
mod package_tests {
    use super::*;

    #[test]
    fn manifest_allows_ui_export_xlsx_permission() {
        let manifest = serde_json::json!({
            "schemaVersion": 1,
            "id": "vn.teza.xlsx-export-app",
            "name": "XLSX Export App",
            "version": "1.0.0",
            "scope": "group",
            "entry": "index.html",
            "permissions": ["theme:read", "ui:export_csv", "ui:export_xlsx", "group:db"]
        })
        .to_string();
        let pkg = build_stored_zip(&[
            ("manifest.json", manifest.as_bytes()),
            ("index.html", b"<!doctype html><html><body>OK</body></html>"),
        ]);
        let verified = inspect_teza_app_archive(&pkg, 1024 * 1024)
            .expect("ui:export_xlsx must be allowed in teza-hub manifest permissions");
        assert!(verified
            .manifest
            .permissions
            .contains(&"ui:export_xlsx".to_string()));
    }

    #[test]
    fn group_id_rejects_colon_for_windows_path_and_ads_safety() {
        assert!(validate_safe_identifier("g_12345", "group_id").is_ok());
        assert!(validate_safe_identifier("group:123", "group_id").is_err());
        assert!(validate_safe_identifier("g1:$DATA", "group_id").is_err());

        let base = Path::new("packages");
        assert!(group_package_path(base, "g_12345", "vn.teza.demo", "1.0.0").is_ok());
        assert!(group_package_path(base, "group:123", "vn.teza.demo", "1.0.0").is_err());
    }
}
