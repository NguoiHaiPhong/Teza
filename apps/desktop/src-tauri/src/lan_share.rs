use std::collections::{HashMap, HashSet, VecDeque};
use std::io::{Read, SeekFrom, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, ToSocketAddrs};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, Mutex};
use tokio::task::JoinHandle;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use zalo_core::media_vault::{constant_time_eq, generate_protocol_token};

use crate::commands::media::{
    allocate_unique_batch_path, mark_of_the_web_ads_path, record_recent_saved_file,
    sanitize_batch_file_name, should_apply_mark_of_the_web,
};
use crate::file_dialog;

pub const EVENT_LAN_SHARE_UPDATED: &str = "core://lan-share-updated";
pub const EVENT_LAN_DOWNLOAD_PROGRESS: &str = "core://lan-download-progress";

const STREAM_CHUNK_BYTES: usize = 128 * 1024;
const MAX_HTTP_HEADER_BYTES: usize = 32 * 1024;
const MAX_FILES_PER_SESSION: usize = 5_000;
const MAX_WALK_DEPTH: usize = 12;
const MAX_ACTIVE_SESSIONS: usize = 12;
const MAX_UPLOAD_FILE_BYTES: u64 = 20 * 1024 * 1024 * 1024;
const DEFAULT_TTL_SECS: u64 = 30 * 60;
const MIN_TTL_SECS: u64 = 60;
const MAX_TTL_SECS: u64 = 24 * 60 * 60;
const PIN_MAX_FAILS: u32 = 5;
const PIN_LOCKOUT_SECS: u64 = 5 * 60;
const CONNECTION_IO_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct LanInterfaceDto {
    pub ip: String,
    pub label: String,
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanSharedFileDto {
    pub id: String,
    pub name: String,
    pub rel_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanReceivedFileDto {
    pub name: String,
    pub saved_path: String,
    pub size_bytes: u64,
    pub received_at_ms: i64,
    pub can_open_directly: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanShareSessionDto {
    pub id: String,
    pub mode: String,
    pub token: String,
    pub title: String,
    pub url: String,
    pub ip: String,
    pub port: u16,
    pub has_pin: bool,
    pub pin_preview: Option<String>,
    pub total_files: usize,
    pub total_bytes: u64,
    pub files: Vec<LanSharedFileDto>,
    pub save_dir: Option<String>,
    pub received_files: Vec<LanReceivedFileDto>,
    pub downloads_count: u32,
    pub max_downloads: Option<u32>,
    pub active_transfers: u32,
    pub bytes_transferred: u64,
    pub last_client_ip: Option<String>,
    pub created_at_ms: i64,
    pub expires_at_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanShareStatusDto {
    pub running: bool,
    pub port: Option<u16>,
    pub interfaces: Vec<LanInterfaceDto>,
    pub sessions: Vec<LanShareSessionDto>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LanCreateSendSessionInput {
    pub paths: Vec<String>,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub ttl_secs: Option<u64>,
    #[serde(default)]
    pub max_downloads: Option<u32>,
    #[serde(default)]
    pub selected_ip: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LanCreateReceiveSessionInput {
    #[serde(default)]
    pub save_dir: Option<String>,
    #[serde(default)]
    pub pin: Option<String>,
    #[serde(default)]
    pub ttl_secs: Option<u64>,
    #[serde(default)]
    pub selected_ip: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanDownloadProgressDto {
    pub download_id: String,
    pub phase: String,
    pub file_name: String,
    pub files_done: usize,
    pub files_total: usize,
    pub bytes_downloaded: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub saved_paths: Vec<String>,
    pub primary_path: Option<String>,
    pub can_open_directly: bool,
    pub sha256: Option<String>,
    pub done: bool,
    pub cancelled: bool,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LanManifestResponse {
    pub version: u8,
    pub mode: String,
    pub title: String,
    pub has_pin: bool,
    pub expires_at_ms: i64,
    pub total_files: usize,
    pub total_bytes: u64,
    pub files: Vec<LanSharedFileDto>,
}

#[derive(Debug, Clone)]
struct SharedFileRecord {
    id: String,
    name: String,
    rel_path: String,
    size_bytes: u64,
    abs_path: PathBuf,
}

#[derive(Debug, Clone)]
struct LanSessionInternal {
    id: String,
    mode: String,
    token: String,
    title: String,
    ip: String,
    pin: Option<String>,
    files: Vec<SharedFileRecord>,
    file_map: HashMap<String, SharedFileRecord>,
    total_bytes: u64,
    save_dir: Option<PathBuf>,
    received_files: Vec<LanReceivedFileDto>,
    downloads_count: u32,
    max_downloads: Option<u32>,
    active_transfers: u32,
    bytes_transferred: u64,
    last_client_ip: Option<String>,
    created_at_ms: i64,
    expires_at_ms: i64,
}

impl LanSessionInternal {
    fn is_expired(&self, now_ms: i64) -> bool {
        now_ms >= self.expires_at_ms
    }

    fn is_download_limit_reached(&self) -> bool {
        self.max_downloads
            .is_some_and(|cap| cap > 0 && self.downloads_count >= cap)
    }

    fn to_dto(&self, port: u16) -> LanShareSessionDto {
        let path_prefix = if self.mode == "receive" { "r" } else { "s" };
        let url = format!("http://{}:{}/{}/{}", self.ip, port, path_prefix, self.token);
        LanShareSessionDto {
            id: self.id.clone(),
            mode: self.mode.clone(),
            token: self.token.clone(),
            title: self.title.clone(),
            url,
            ip: self.ip.clone(),
            port,
            has_pin: self.pin.is_some(),
            pin_preview: self.pin.clone(),
            total_files: self.files.len(),
            total_bytes: self.total_bytes,
            files: self
                .files
                .iter()
                .map(|f| LanSharedFileDto {
                    id: f.id.clone(),
                    name: f.name.clone(),
                    rel_path: f.rel_path.clone(),
                    size_bytes: f.size_bytes,
                })
                .collect(),
            save_dir: self
                .save_dir
                .as_ref()
                .map(|p| file_dialog::normalize_os_display_path(p).to_string_lossy().into_owned()),
            received_files: self.received_files.clone(),
            downloads_count: self.downloads_count,
            max_downloads: self.max_downloads,
            active_transfers: self.active_transfers,
            bytes_transferred: self.bytes_transferred,
            last_client_ip: self.last_client_ip.clone(),
            created_at_ms: self.created_at_ms,
            expires_at_ms: self.expires_at_ms,
        }
    }
}

type LanEventEmitFn = dyn Fn(&str, serde_json::Value) + Send + Sync;

#[derive(Clone)]
struct LanEventSink {
    emit_fn: Arc<LanEventEmitFn>,
}

impl LanEventSink {
    fn from_app(app: AppHandle) -> Self {
        Self {
            emit_fn: Arc::new(move |event, payload| {
                let _ = app.emit(event, payload);
            }),
        }
    }

    fn emit<T: Serialize>(&self, event: &str, payload: &T) {
        if let Ok(val) = serde_json::to_value(payload) {
            (self.emit_fn)(event, val);
        }
    }
}

struct LanServerInner {
    port: Option<u16>,
    server_task: Option<JoinHandle<()>>,
    reaper_task: Option<JoinHandle<()>>,
    sessions_by_token: HashMap<String, LanSessionInternal>,
    pin_failures: HashMap<IpAddr, (u32, Instant)>,
    event_sink: Option<LanEventSink>,
    recent_saved_files: Option<Arc<Mutex<VecDeque<PathBuf>>>>,
}

#[derive(Clone)]
pub struct LanShareManager {
    inner: Arc<Mutex<LanServerInner>>,
    download_cancels: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
}

fn now_epoch_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn is_usable_lan_ipv4(ip: Ipv4Addr) -> bool {
    !ip.is_loopback()
        && !ip.is_link_local()
        && !ip.is_multicast()
        && !ip.is_unspecified()
        && !ip.is_broadcast()
}

pub fn is_allowed_lan_download_ip(ip: Ipv4Addr) -> bool {
    if ip.is_loopback() {
        return true;
    }
    if !is_usable_lan_ipv4(ip) {
        return false;
    }
    let oct = ip.octets();
    oct[0] == 10
        || (oct[0] == 172 && (16..=31).contains(&oct[1]))
        || (oct[0] == 192 && oct[1] == 168)
        || (oct[0] == 100 && (64..=127).contains(&oct[1]))
}

fn ip_priority_score(ip: Ipv4Addr, default_ip: Option<Ipv4Addr>) -> u8 {
    if Some(ip) == default_ip {
        return 0;
    }
    let oct = ip.octets();
    if oct[0] == 192 && oct[1] == 168 {
        1
    } else if oct[0] == 10 {
        2
    } else if oct[0] == 172 && (16..=31).contains(&oct[1]) {
        3
    } else {
        4
    }
}

fn label_for_ipv4(ip: Ipv4Addr, is_default: bool) -> String {
    let oct = ip.octets();
    let base = if oct[0] == 192 && oct[1] == 168 {
        "LAN / Wi-Fi"
    } else if oct[0] == 10 {
        "Mạng nội bộ (10.x)"
    } else if oct[0] == 172 && (16..=31).contains(&oct[1]) {
        "Mạng cục bộ / Ảo (172.x)"
    } else if ip.is_loopback() {
        "Localhost"
    } else {
        "IPv4"
    };
    if is_default {
        format!("{base} (Mặc định)")
    } else {
        base.to_string()
    }
}

fn detect_default_route_ipv4() -> Option<Ipv4Addr> {
    for target in ["8.8.8.8:80", "192.168.1.1:80", "10.0.0.1:80"] {
        if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
            if sock.connect(target).is_ok() {
                if let Ok(SocketAddr::V4(v4)) = sock.local_addr() {
                    let ip = *v4.ip();
                    if is_usable_lan_ipv4(ip) {
                        return Some(ip);
                    }
                }
            }
        }
    }
    None
}

pub fn list_lan_ipv4_addresses() -> Vec<LanInterfaceDto> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<(Instant, Vec<LanInterfaceDto>)>> =
        std::sync::OnceLock::new();
    let cache = CACHE.get_or_init(|| {
        std::sync::Mutex::new((
            Instant::now()
                .checked_sub(Duration::from_secs(60))
                .unwrap_or_else(Instant::now),
            Vec::new(),
        ))
    });
    if let Ok(guard) = cache.lock() {
        if !guard.1.is_empty() && guard.0.elapsed() < Duration::from_secs(5) {
            return guard.1.clone();
        }
    }
    let default_ip = detect_default_route_ipv4();
    let mut seen: HashSet<Ipv4Addr> = HashSet::new();
    let mut ips: Vec<Ipv4Addr> = Vec::new();

    if let Some(ip) = default_ip {
        if seen.insert(ip) {
            ips.push(ip);
        }
    }

    let host_candidates: Vec<String> = ["COMPUTERNAME", "HOSTNAME"]
        .into_iter()
        .filter_map(|k| std::env::var(k).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    for host in host_candidates {
        if let Ok(addrs) = (host.as_str(), 0u16).to_socket_addrs() {
            for addr in addrs {
                if let SocketAddr::V4(v4) = addr {
                    let ip = *v4.ip();
                    if is_usable_lan_ipv4(ip) && seen.insert(ip) {
                        ips.push(ip);
                    }
                }
            }
        }
    }

    ips.sort_by_key(|&ip| (ip_priority_score(ip, default_ip), ip.octets()));
    if ips.is_empty() {
        ips.push(Ipv4Addr::LOCALHOST);
    }

    let result: Vec<LanInterfaceDto> = ips
        .into_iter()
        .enumerate()
        .map(|(idx, ip)| {
            let is_def = default_ip.map(|d| d == ip).unwrap_or(idx == 0);
            LanInterfaceDto {
                ip: ip.to_string(),
                label: label_for_ipv4(ip, is_def),
                is_default: is_def,
            }
        })
        .collect();
    if let Ok(mut guard) = cache.lock() {
        *guard = (Instant::now(), result.clone());
    }
    result
}

fn sanitize_pin_opt(raw: Option<String>) -> Result<Option<String>> {
    let Some(s) = raw else {
        return Ok(None);
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if !(4..=6).contains(&trimmed.len()) || !trimmed.bytes().all(|b| b.is_ascii_digit()) {
        bail!("Mã PIN bảo vệ phải gồm 4 đến 6 chữ số");
    }
    Ok(Some(trimmed.to_string()))
}

fn generate_lan_token() -> Result<String> {
    let full = generate_protocol_token()?;
    Ok(full.chars().take(32).collect())
}

fn collect_shared_files_from_paths(paths: &[String]) -> Result<(String, Vec<SharedFileRecord>, u64)> {
    if paths.is_empty() {
        bail!("Chưa chọn tệp hoặc thư mục nào để chia sẻ qua LAN");
    }
    let mut records: Vec<SharedFileRecord> = Vec::new();
    let mut seen_canon: HashSet<String> = HashSet::new();
    let mut total_bytes: u64 = 0;
    let mut root_labels: Vec<String> = Vec::new();

    for raw in paths {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        let path = PathBuf::from(trimmed);
        let meta = std::fs::symlink_metadata(&path)
            .with_context(|| format!("Không đọc được đường dẫn: {trimmed}"))?;
        if meta.file_type().is_symlink() {
            continue;
        }
        let base_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("shared_item")
            .to_string();
        root_labels.push(base_name.clone());

        if meta.is_file() {
            let canon = std::fs::canonicalize(&path).unwrap_or_else(|_| path.clone());
            let key = canon.to_string_lossy().to_ascii_lowercase();
            if seen_canon.insert(key) {
                let sz = meta.len();
                let id = format!("f{}", records.len() + 1);
                records.push(SharedFileRecord {
                    id,
                    name: base_name.clone(),
                    rel_path: base_name,
                    size_bytes: sz,
                    abs_path: canon,
                });
                total_bytes = total_bytes.saturating_add(sz);
            }
        } else if meta.is_dir() {
            walk_shared_dir(
                &path,
                &base_name,
                0,
                &mut records,
                &mut seen_canon,
                &mut total_bytes,
            )?;
        }
        if records.len() >= MAX_FILES_PER_SESSION {
            break;
        }
    }

    if records.is_empty() {
        bail!("Không tìm thấy tệp hợp lệ nào trong lựa chọn của bạn");
    }

    let title = if root_labels.len() == 1 {
        root_labels[0].clone()
    } else if records.len() == 1 {
        records[0].name.clone()
    } else {
        format!("{} (+{} mục)", root_labels[0], root_labels.len() - 1)
    };

    Ok((title, records, total_bytes))
}

fn walk_shared_dir(
    dir: &Path,
    rel_prefix: &str,
    depth: usize,
    out: &mut Vec<SharedFileRecord>,
    seen_canon: &mut HashSet<String>,
    total_bytes: &mut u64,
) -> Result<()> {
    if depth > MAX_WALK_DEPTH || out.len() >= MAX_FILES_PER_SESSION {
        return Ok(());
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Ok(());
    };
    let mut sorted: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    sorted.sort();
    for path in sorted {
        if out.len() >= MAX_FILES_PER_SESSION {
            break;
        }
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        let Some(name_str) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if name_str.is_empty() || name_str.starts_with('.') {
            continue;
        }
        let name = name_str.to_string();
        let rel = format!("{rel_prefix}/{name}");
        if meta.is_dir() {
            walk_shared_dir(&path, &rel, depth + 1, out, seen_canon, total_bytes)?;
        } else if meta.is_file() {
            let canon = std::fs::canonicalize(&path).unwrap_or(path);
            let key = canon.to_string_lossy().to_ascii_lowercase();
            if seen_canon.insert(key) {
                let sz = meta.len();
                let id = format!("f{}", out.len() + 1);
                out.push(SharedFileRecord {
                    id,
                    name,
                    rel_path: rel,
                    size_bytes: sz,
                    abs_path: canon,
                });
                *total_bytes = total_bytes.saturating_add(sz);
            }
        }
    }
    Ok(())
}

pub fn default_lan_downloads_dir(sub_folder: Option<&str>) -> PathBuf {
    let base = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .map(|h| h.join("Downloads"))
        .unwrap_or_else(std::env::temp_dir);
    match sub_folder {
        Some(sub) if !sub.trim().is_empty() => base.join(sub.trim()),
        _ => base,
    }
}

pub fn parse_http_range_header(raw: &str, total_size: u64) -> Option<Result<(u64, u64), ()>> {
    let trimmed = raw.trim();
    let spec = trimmed.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    if first.is_empty() {
        return Some(Err(()));
    }
    if total_size == 0 {
        return Some(Err(()));
    }
    let (start_s, end_s) = first.split_once('-')?;
    let start_s = start_s.trim();
    let end_s = end_s.trim();
    if start_s.is_empty() {
        let suffix: u64 = match end_s.parse() {
            Ok(v) if v > 0 => v,
            _ => return Some(Err(())),
        };
        let start = total_size.saturating_sub(suffix);
        return Some(Ok((start, total_size - 1)));
    }
    let start: u64 = match start_s.parse() {
        Ok(v) => v,
        Err(_) => return Some(Err(())),
    };
    if start >= total_size {
        return Some(Err(()));
    }
    let end = if end_s.is_empty() {
        total_size - 1
    } else {
        match end_s.parse::<u64>() {
            Ok(v) if v >= start => v.min(total_size - 1),
            _ => return Some(Err(())),
        }
    };
    Some(Ok((start, end)))
}

fn percent_encode_rfc5987(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for &b in input.as_bytes() {
        let safe = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn ascii_fallback_filename(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for c in name.chars() {
        if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_' | ' ') {
            out.push(c);
        } else {
            out.push('_');
        }
    }
    let trimmed = out.trim();
    if trimmed.is_empty() {
        "download.bin".to_string()
    } else {
        trimmed.to_string()
    }
}

fn build_content_disposition(file_name: &str) -> String {
    let fallback = ascii_fallback_filename(file_name);
    let encoded = percent_encode_rfc5987(file_name);
    format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

fn html_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for c in input.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(c),
        }
    }
    out
}

fn format_human_bytes(bytes: u64) -> String {
    if bytes < 1024 {
        format!("{bytes} B")
    } else if bytes < 1024 * 1024 {
        format!("{:.1} KB", bytes as f64 / 1024.0)
    } else if bytes < 1024 * 1024 * 1024 {
        format!("{:.2} MB", bytes as f64 / (1024.0 * 1024.0))
    } else {
        format!("{:.2} GB", bytes as f64 / (1024.0 * 1024.0 * 1024.0))
    }
}

fn guess_content_type(file_name: &str) -> &'static str {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "pdf" => "application/pdf",
        "zip" => "application/zip",
        "txt" | "csv" | "log" => "text/plain; charset=utf-8",
        "json" => "application/json; charset=utf-8",
        _ => "application/octet-stream",
    }
}

fn parse_query_params(query: &str) -> HashMap<String, String> {
    let mut map = HashMap::new();
    for pair in query.split('&') {
        if pair.is_empty() {
            continue;
        }
        let (k, v) = pair.split_once('=').unwrap_or((pair, ""));
        let key = crate::commands::media::percent_decode_utf8(&k.replace('+', " "));
        let val = crate::commands::media::percent_decode_utf8(&v.replace('+', " "));
        map.insert(key, val);
    }
    map
}

pub fn validate_lan_share_url(raw: &str) -> Result<(reqwest::Url, String)> {
    let trimmed = raw.trim();
    let parsed = reqwest::Url::parse(trimmed).context("Liên kết chia sẻ LAN không hợp lệ")?;
    if parsed.scheme() != "http" {
        bail!("Chỉ hỗ trợ liên kết chia sẻ LAN qua giao thức HTTP nội bộ");
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        bail!("Liên kết chia sẻ LAN không hợp lệ");
    }
    let Some(host_str) = parsed.host_str() else {
        bail!("Thiếu địa chỉ IP LAN");
    };
    let ip: Ipv4Addr = host_str
        .parse()
        .map_err(|_| anyhow!("Chỉ cho phép tải trực tiếp từ địa chỉ IP mạng LAN nội bộ"))?;
    if !is_allowed_lan_download_ip(ip) {
        bail!("Địa chỉ {ip} không nằm trong dải mạng nội bộ LAN được phép");
    }
    let Some(port) = parsed.port() else {
        bail!("Liên kết chia sẻ LAN thiếu số cổng");
    };
    if port < 1024 {
        bail!("Cổng dịch vụ LAN không hợp lệ");
    }
    let token = {
        let segs: Vec<&str> = parsed
            .path_segments()
            .map(|s| s.filter(|p| !p.is_empty()).collect())
            .unwrap_or_default();
        if segs.len() != 2 || segs[0] != "s" {
            bail!("Đường dẫn phiên chia sẻ LAN không đúng định dạng");
        }
        let tok = segs[1];
        if tok.len() < 16 || tok.len() > 64 || !tok.bytes().all(|b| b.is_ascii_hexdigit()) {
            bail!("Mã phiên chia sẻ LAN không hợp lệ");
        }
        tok.to_string()
    };
    Ok((parsed, token))
}

struct ParsedHttpRequest {
    method: String,
    path: String,
    query: HashMap<String, String>,
    headers: HashMap<String, String>,
    body_prefix: Vec<u8>,
}

async fn read_http_request_head(stream: &mut TcpStream) -> Result<ParsedHttpRequest> {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos;
        }
        if buf.len() >= MAX_HTTP_HEADER_BYTES {
            bail!("HTTP header quá lớn");
        }
        let n = tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.read(&mut tmp))
            .await
            .context("Quá thời gian đọc yêu cầu HTTP")??;
        if n == 0 {
            bail!("Kết nối đã đóng trước khi nhận đủ header");
        }
        buf.extend_from_slice(&tmp[..n]);
    };

    let head_bytes = &buf[..header_end];
    let body_prefix = buf[header_end + 4..].to_vec();
    let head_text = std::str::from_utf8(head_bytes).context("Header HTTP không hợp lệ")?;
    let mut lines = head_text.split("\r\n");
    let req_line = lines.next().ok_or_else(|| anyhow!("Thiếu dòng yêu cầu HTTP"))?;
    let mut parts = req_line.split_whitespace();
    let method = parts
        .next()
        .ok_or_else(|| anyhow!("Thiếu phương thức HTTP"))?
        .to_ascii_uppercase();
    let raw_target = parts
        .next()
        .ok_or_else(|| anyhow!("Thiếu đường dẫn HTTP"))?;
    let (raw_path, raw_query) = raw_target.split_once('?').unwrap_or((raw_target, ""));
    let query = parse_query_params(raw_query);
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    Ok(ParsedHttpRequest {
        method,
        path: raw_path.to_string(),
        query,
        headers,
        body_prefix,
    })
}

async fn write_simple_response(
    stream: &mut TcpStream,
    status_code: u16,
    reason: &str,
    content_type: &str,
    body: &[u8],
) -> Result<()> {
    let header = format!(
        "HTTP/1.1 {status_code} {reason}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         X-Frame-Options: DENY\r\n\
         Referrer-Policy: no-referrer\r\n\
         Connection: close\r\n\r\n",
        body.len()
    );
    stream.write_all(header.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    let _ = stream.flush().await;
    Ok(())
}

fn render_send_page_html(sess: &LanSessionInternal, provided_pin: Option<&str>, pin_error: bool) -> String {
    let title_esc = html_escape(&sess.title);
    let total_str = format_human_bytes(sess.total_bytes);
    let pin_q = provided_pin
        .filter(|p| !p.is_empty())
        .map(|p| format!("?pin={}", percent_encode_rfc5987(p)))
        .unwrap_or_default();

    let mut body = String::new();
    if sess.pin.is_some() && provided_pin.is_none() {
        let err_html = if pin_error {
            "<div class='err'>Mã PIN chưa đúng. Vui lòng nhập lại.</div>"
        } else {
            ""
        };
        body.push_str(&format!(
            "<div class='card'>\
             <h2>🔒 Phiên chia sẻ có mã PIN</h2>\
             <p class='sub'>{title_esc} • {} tệp ({total_str})</p>\
             {err_html}\
             <form method='GET' action='/s/{}' class='pin-form'>\
               <input name='pin' type='password' inputmode='numeric' maxlength='6' placeholder='Nhập mã PIN (4-6 số)' required autofocus />\
               <button type='submit' class='btn'>Mở khóa &amp; Xem tệp</button>\
             </form>\
             </div>",
            sess.files.len(),
            sess.token
        ));
    } else {
        let mut items_html = String::new();
        for f in &sess.files {
            let f_name = html_escape(&f.rel_path);
            let f_sz = format_human_bytes(f.size_bytes);
            items_html.push_str(&format!(
                "<div class='row'>\
                   <div class='meta'>\
                     <div class='fname'>{f_name}</div>\
                     <div class='fsize'>{f_sz}</div>\
                   </div>\
                   <a class='btn sm' href='/s/{}/file/{}{pin_q}'>Tải xuống</a>\
                 </div>",
                sess.token, f.id
            ));
        }
        let zip_btn = if sess.files.len() > 1 {
            format!(
                "<a class='btn full' href='/s/{}/archive.zip{pin_q}'>📦 Tải toàn bộ {} tệp (.zip không nén)</a>",
                sess.token,
                sess.files.len()
            )
        } else {
            String::new()
        };
        body.push_str(&format!(
            "<div class='card'>\
               <div class='badge'>📡 Teza LAN Share</div>\
               <h1>{title_esc}</h1>\
               <p class='sub'>{} tệp • Tổng dung lượng {total_str}</p>\
               {zip_btn}\
               <div class='list'>{items_html}</div>\
             </div>",
            sess.files.len()
        ));
    }

    format!(
        "<!doctype html><html lang='vi'><head><meta charset='utf-8'/>\
         <meta name='viewport' content='width=device-width,initial-scale=1'/>\
         <title>Teza LAN Share — {title_esc}</title>\
         <style>\
         body{{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6fa;color:#111827;padding:20px;}}\
         .card{{max-width:620px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:20px;box-shadow:0 8px 24px rgba(15,23,42,.06);}}\
         .badge{{display:inline-block;font-size:12px;font-weight:700;color:#0284c7;background:#e0f2fe;padding:4px 10px;border-radius:999px;margin-bottom:8px;}}\
         h1,h2{{margin:4px 0 6px;font-size:20px;word-break:break-word;}}\
         .sub{{margin:0 0 14px;font-size:13px;color:#6b7280;}}\
         .list{{margin-top:12px;border-top:1px solid #f1f5f9;}}\
         .row{{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #f1f5f9;}}\
         .meta{{min-width:0;flex:1;}}\
         .fname{{font-size:14px;font-weight:600;word-break:break-word;}}\
         .fsize{{font-size:12px;color:#6b7280;margin-top:2px;}}\
         .btn{{display:inline-flex;align-items:center;justify-content:center;background:#0284c7;color:#fff;text-decoration:none;border:none;border-radius:10px;padding:10px 14px;font-size:13px;font-weight:600;cursor:pointer;}}\
         .btn.sm{{padding:7px 12px;font-size:12.5px;flex-shrink:0;}}\
         .btn.full{{width:100%;box-sizing:border-box;margin-bottom:4px;}}\
         .pin-form{{display:flex;flex-direction:column;gap:10px;}}\
         input{{padding:10px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:15px;}}\
         .err{{background:#fee2e2;color:#b91c1c;padding:8px 12px;border-radius:10px;font-size:13px;margin-bottom:10px;}}\
         </style></head><body>{body}</body></html>"
    )
}

fn render_receive_page_html(sess: &LanSessionInternal) -> String {
    let has_pin_js = if sess.pin.is_some() { "true" } else { "false" };
    let pin_input_html = if sess.pin.is_some() {
        "<input id='pin' type='password' inputmode='numeric' maxlength='6' placeholder='Nhập mã PIN (4-6 số)' />"
    } else {
        ""
    };
    format!(
        "<!doctype html><html lang='vi'><head><meta charset='utf-8'/>\
         <meta name='viewport' content='width=device-width,initial-scale=1'/>\
         <title>Teza LAN — Gửi tệp lên PC</title>\
         <style>\
         body{{margin:0;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;background:#f4f6fa;color:#111827;padding:20px;}}\
         .card{{max-width:560px;margin:0 auto;background:#fff;border:1px solid #e5e7eb;border-radius:16px;padding:20px;box-shadow:0 8px 24px rgba(15,23,42,.06);}}\
         .badge{{display:inline-block;font-size:12px;font-weight:700;color:#0284c7;background:#e0f2fe;padding:4px 10px;border-radius:999px;margin-bottom:8px;}}\
         h1{{margin:4px 0 6px;font-size:20px;}}\
         .sub{{margin:0 0 14px;font-size:13px;color:#6b7280;}}\
         input[type=password]{{width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid #d1d5db;border-radius:10px;font-size:15px;margin-bottom:10px;}}\
         .drop{{display:block;border:2px dashed #93c5fd;background:#eff6ff;border-radius:14px;padding:22px 14px;text-align:center;color:#0369a1;font-weight:600;cursor:pointer;margin-bottom:12px;}}\
         .btn{{width:100%;background:#0284c7;color:#fff;border:none;border-radius:10px;padding:11px 14px;font-size:14px;font-weight:600;cursor:pointer;}}\
         .btn:disabled{{opacity:.5;cursor:not-allowed;}}\
         #status{{margin-top:12px;font-size:13px;line-height:1.5;}}\
         .item{{padding:8px 10px;border-radius:10px;background:#f8fafc;border:1px solid #e2e8f0;margin-top:8px;}}\
         .ok{{color:#059669;font-weight:600;}}\
         .err{{color:#b91c1c;font-weight:600;}}\
         </style></head><body>\
         <div class='card'>\
           <div class='badge'>📲 Teza LAN — Gửi tệp vào PC</div>\
           <h1>Chọn ảnh, video hoặc tệp để gửi nhanh qua Wi-Fi</h1>\
           <p class='sub'>Tốc độ mạng nội bộ, giữ nguyên chất lượng gốc không bị nén.</p>\
           {pin_input_html}\
           <label class='drop'>Chạm để chọn một hoặc nhiều tệp<input id='picker' type='file' multiple style='display:none'/></label>\
           <button id='sendBtn' class='btn' type='button' disabled>Gửi tệp lên PC</button>\
           <div id='status'></div>\
         </div>\
         <script>\
         const TOKEN='{token}';const NEED_PIN={has_pin_js};\
         const picker=document.getElementById('picker');const btn=document.getElementById('sendBtn');const st=document.getElementById('status');\
         let files=[];\
         picker.addEventListener('change',()=>{{\
           files=Array.from(picker.files||[]);\
           btn.disabled=files.length===0;\
           btn.textContent=files.length?('Gửi '+files.length+' tệp lên PC'):'Gửi tệp lên PC';\
           st.innerHTML=files.map(f=>'<div class=\"item\">'+f.name.replace(/</g,'&lt;')+' ('+(f.size/1048576).toFixed(2)+' MB)</div>').join('');\
         }});\
         btn.addEventListener('click',async()=>{{\
           const pinEl=document.getElementById('pin');const pin=pinEl?pinEl.value.trim():'';\
           if(NEED_PIN && !pin){{st.innerHTML='<div class=\"err\">Vui lòng nhập mã PIN.</div>';return;}}\
           btn.disabled=true;st.innerHTML='';\
           for(const f of files){{\
             const row=document.createElement('div');row.className='item';row.textContent=f.name+': 0%';st.appendChild(row);\
             await new Promise((resolve)=>{{\
               const xhr=new XMLHttpRequest();\
               const q='name='+encodeURIComponent(f.name)+(pin?('&pin='+encodeURIComponent(pin)):'');\
               xhr.open('POST','/r/'+TOKEN+'/upload?'+q,true);\
               xhr.upload.onprogress=(ev)=>{{if(ev.lengthComputable){{const p=Math.round(ev.loaded*100/ev.total);row.textContent=f.name+': '+p+'%';}}}};\
               xhr.onload=()=>{{if(xhr.status>=200&&xhr.status<300){{row.innerHTML='<span class=\"ok\">✓ '+f.name.replace(/</g,'&lt;')+' — Đã gửi xong</span>';}}else{{row.innerHTML='<span class=\"err\">✕ '+f.name.replace(/</g,'&lt;')+' — '+xhr.responseText.replace(/</g,'&lt;')+'</span>';}}resolve();}};\
               xhr.onerror=()=>{{row.innerHTML='<span class=\"err\">✕ Lỗi kết nối mạng</span>';resolve();}};\
               xhr.send(f);\
             }});\
           }}\
           btn.disabled=false;picker.value='';files=[];btn.textContent='Chọn thêm tệp để gửi';\
         }});\
         </script></body></html>",
        token = sess.token
    )
}

struct ChannelZipWriter {
    tx: mpsc::Sender<Vec<u8>>,
    buf: Vec<u8>,
}

impl ChannelZipWriter {
    fn new(tx: mpsc::Sender<Vec<u8>>) -> Self {
        Self {
            tx,
            buf: Vec::with_capacity(STREAM_CHUNK_BYTES),
        }
    }

    fn flush_buf(&mut self) -> std::io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let chunk = std::mem::replace(&mut self.buf, Vec::with_capacity(STREAM_CHUNK_BYTES));
        self.tx
            .blocking_send(chunk)
            .map_err(|_| std::io::Error::new(std::io::ErrorKind::BrokenPipe, "client closed"))
    }
}

impl Write for ChannelZipWriter {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.buf.extend_from_slice(data);
        if self.buf.len() >= STREAM_CHUNK_BYTES {
            self.flush_buf()?;
        }
        Ok(data.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.flush_buf()
    }
}

impl LanShareManager {
    pub fn new() -> Self {
        Self {
            inner: Arc::new(Mutex::new(LanServerInner {
                port: None,
                server_task: None,
                reaper_task: None,
                sessions_by_token: HashMap::new(),
                pin_failures: HashMap::new(),
                event_sink: None,
                recent_saved_files: None,
            })),
            download_cancels: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    async fn emit_status_snapshot(inner_arc: &Arc<Mutex<LanServerInner>>) {
        let (sink_opt, status) = {
            let mut guard = inner_arc.lock().await;
            let now = now_epoch_ms();
            guard.sessions_by_token.retain(|_, s| !s.is_expired(now));
            if guard.sessions_by_token.is_empty() {
                Self::stop_server_locked(&mut guard);
            }
            let st = Self::build_status_locked(&guard);
            (guard.event_sink.clone(), st)
        };
        if let Some(sink) = sink_opt {
            sink.emit(EVENT_LAN_SHARE_UPDATED, &status);
        }
    }

    fn stop_server_locked(guard: &mut LanServerInner) {
        if let Some(h) = guard.server_task.take() {
            h.abort();
        }
        if let Some(h) = guard.reaper_task.take() {
            h.abort();
        }
        guard.port = None;
    }

    fn build_status_locked(guard: &LanServerInner) -> LanShareStatusDto {
        let interfaces = list_lan_ipv4_addresses();
        let port = guard.port;
        let mut sessions: Vec<LanShareSessionDto> = port
            .map(|p| {
                guard
                    .sessions_by_token
                    .values()
                    .map(|s| s.to_dto(p))
                    .collect()
            })
            .unwrap_or_default();
        sessions.sort_by_key(|s| std::cmp::Reverse(s.created_at_ms));
        LanShareStatusDto {
            running: port.is_some() && !sessions.is_empty(),
            port,
            interfaces,
            sessions,
        }
    }

    async fn ensure_server_running_locked(
        inner_arc: &Arc<Mutex<LanServerInner>>,
        guard: &mut LanServerInner,
    ) -> Result<u16> {
        if let Some(p) = guard.port {
            if guard.server_task.as_ref().is_some_and(|h| !h.is_finished()) {
                return Ok(p);
            }
        }
        let listener = TcpListener::bind(SocketAddr::from((Ipv4Addr::UNSPECIFIED, 0)))
            .await
            .context("Không thể mở cổng chia sẻ tệp mạng LAN")?;
        let port = listener.local_addr()?.port();
        guard.port = Some(port);

        let inner_for_srv = Arc::clone(inner_arc);
        guard.server_task = Some(tokio::spawn(async move {
            loop {
                match listener.accept().await {
                    Ok((stream, peer_addr)) => {
                        let mgr = Arc::clone(&inner_for_srv);
                        tokio::spawn(async move {
                            let _ = handle_http_connection(mgr, stream, peer_addr).await;
                        });
                    }
                    Err(_) => {
                        tokio::time::sleep(Duration::from_millis(50)).await;
                    }
                }
            }
        }));

        let inner_for_reaper = Arc::clone(inner_arc);
        guard.reaper_task = Some(tokio::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_secs(10));
            loop {
                interval.tick().await;
                let changed = {
                    let mut g = inner_for_reaper.lock().await;
                    let now = now_epoch_ms();
                    let before = g.sessions_by_token.len();
                    g.sessions_by_token.retain(|_, s| !s.is_expired(now));
                    g.pin_failures
                        .retain(|_, (_, ts)| ts.elapsed().as_secs() < PIN_LOCKOUT_SECS);
                    if g.sessions_by_token.is_empty() {
                        Self::stop_server_locked(&mut g);
                        return;
                    }
                    g.sessions_by_token.len() != before
                };
                if changed {
                    Self::emit_status_snapshot(&inner_for_reaper).await;
                }
            }
        }));

        Ok(port)
    }

    pub async fn get_status(&self) -> LanShareStatusDto {
        let mut guard = self.inner.lock().await;
        let now = now_epoch_ms();
        guard.sessions_by_token.retain(|_, s| !s.is_expired(now));
        if guard.sessions_by_token.is_empty() {
            Self::stop_server_locked(&mut guard);
        }
        Self::build_status_locked(&guard)
    }

    pub async fn create_send_session(
        &self,
        app: AppHandle,
        recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
        input: LanCreateSendSessionInput,
    ) -> Result<LanShareSessionDto> {
        let pin = sanitize_pin_opt(input.pin)?;
        let ttl_secs = input
            .ttl_secs
            .unwrap_or(DEFAULT_TTL_SECS)
            .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
        let paths = input.paths;
        let (title, records, total_bytes) =
            tokio::task::spawn_blocking(move || collect_shared_files_from_paths(&paths))
                .await
                .context("Tác vụ quét tệp chia sẻ LAN bị hủy")??;

        let interfaces = list_lan_ipv4_addresses();
        let chosen_ip = input
            .selected_ip
            .as_deref()
            .map(str::trim)
            .filter(|ip| interfaces.iter().any(|it| it.ip == *ip))
            .map(str::to_string)
            .or_else(|| interfaces.first().map(|i| i.ip.clone()))
            .unwrap_or_else(|| "127.0.0.1".to_string());

        let token = generate_lan_token()?;
        let now = now_epoch_ms();
        let expires = now.saturating_add((ttl_secs as i64).saturating_mul(1000));
        let file_map: HashMap<String, SharedFileRecord> = records
            .iter()
            .map(|r| (r.id.clone(), r.clone()))
            .collect();
        let session = LanSessionInternal {
            id: token.clone(),
            mode: "send".to_string(),
            token: token.clone(),
            title,
            ip: chosen_ip,
            pin,
            files: records,
            file_map,
            total_bytes,
            save_dir: None,
            received_files: Vec::new(),
            downloads_count: 0,
            max_downloads: input.max_downloads.filter(|&v| v > 0),
            active_transfers: 0,
            bytes_transferred: 0,
            last_client_ip: None,
            created_at_ms: now,
            expires_at_ms: expires,
        };

        let dto = {
            let mut guard = self.inner.lock().await;
            guard.event_sink = Some(LanEventSink::from_app(app));
            guard.recent_saved_files = Some(recent_saved_files);
            guard.sessions_by_token.retain(|_, s| !s.is_expired(now));
            if guard.sessions_by_token.len() >= MAX_ACTIVE_SESSIONS {
                bail!("Đã đạt giới hạn {MAX_ACTIVE_SESSIONS} phiên chia sẻ LAN đồng thời");
            }
            let port = Self::ensure_server_running_locked(&self.inner, &mut guard).await?;
            let dto = session.to_dto(port);
            guard.sessions_by_token.insert(token, session);
            dto
        };

        Self::emit_status_snapshot(&self.inner).await;
        Ok(dto)
    }

    pub async fn create_receive_session(
        &self,
        app: AppHandle,
        recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
        input: LanCreateReceiveSessionInput,
    ) -> Result<LanShareSessionDto> {
        let pin = sanitize_pin_opt(input.pin)?;
        let ttl_secs = input
            .ttl_secs
            .unwrap_or(DEFAULT_TTL_SECS)
            .clamp(MIN_TTL_SECS, MAX_TTL_SECS);
        let save_dir = input
            .save_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| default_lan_downloads_dir(Some("Teza LAN Received")));
        std::fs::create_dir_all(&save_dir)
            .with_context(|| format!("Không thể tạo thư mục nhận tệp: {}", save_dir.display()))?;

        let interfaces = list_lan_ipv4_addresses();
        let chosen_ip = input
            .selected_ip
            .as_deref()
            .map(str::trim)
            .filter(|ip| interfaces.iter().any(|it| it.ip == *ip))
            .map(str::to_string)
            .or_else(|| interfaces.first().map(|i| i.ip.clone()))
            .unwrap_or_else(|| "127.0.0.1".to_string());

        let token = generate_lan_token()?;
        let now = now_epoch_ms();
        let expires = now.saturating_add((ttl_secs as i64).saturating_mul(1000));
        let folder_name = save_dir
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("Teza LAN Received")
            .to_string();
        let session = LanSessionInternal {
            id: token.clone(),
            mode: "receive".to_string(),
            token: token.clone(),
            title: folder_name,
            ip: chosen_ip,
            pin,
            files: Vec::new(),
            file_map: HashMap::new(),
            total_bytes: 0,
            save_dir: Some(save_dir),
            received_files: Vec::new(),
            downloads_count: 0,
            max_downloads: None,
            active_transfers: 0,
            bytes_transferred: 0,
            last_client_ip: None,
            created_at_ms: now,
            expires_at_ms: expires,
        };

        let dto = {
            let mut guard = self.inner.lock().await;
            guard.event_sink = Some(LanEventSink::from_app(app));
            guard.recent_saved_files = Some(recent_saved_files);
            guard.sessions_by_token.retain(|_, s| !s.is_expired(now));
            if guard.sessions_by_token.len() >= MAX_ACTIVE_SESSIONS {
                bail!("Đã đạt giới hạn {MAX_ACTIVE_SESSIONS} phiên chia sẻ LAN đồng thời");
            }
            let port = Self::ensure_server_running_locked(&self.inner, &mut guard).await?;
            let dto = session.to_dto(port);
            guard.sessions_by_token.insert(token, session);
            dto
        };

        Self::emit_status_snapshot(&self.inner).await;
        Ok(dto)
    }

    pub async fn update_session_ip(&self, session_id: &str, new_ip: &str) -> Result<LanShareStatusDto> {
        let interfaces = list_lan_ipv4_addresses();
        let trimmed = new_ip.trim();
        if !interfaces.iter().any(|i| i.ip == trimmed) {
            bail!("Địa chỉ IP mạng nội bộ không tồn tại trên máy này");
        }
        {
            let mut guard = self.inner.lock().await;
            let Some(sess) = guard.sessions_by_token.get_mut(session_id.trim()) else {
                bail!("Phiên chia sẻ LAN không tồn tại hoặc đã kết thúc");
            };
            sess.ip = trimmed.to_string();
        }
        Self::emit_status_snapshot(&self.inner).await;
        Ok(self.get_status().await)
    }

    pub async fn stop_session(&self, session_id: &str) -> LanShareStatusDto {
        {
            let mut guard = self.inner.lock().await;
            guard.sessions_by_token.remove(session_id.trim());
            if guard.sessions_by_token.is_empty() {
                Self::stop_server_locked(&mut guard);
            }
        }
        Self::emit_status_snapshot(&self.inner).await;
        self.get_status().await
    }

    pub async fn stop_all(&self) -> LanShareStatusDto {
        {
            let mut guard = self.inner.lock().await;
            guard.sessions_by_token.clear();
            Self::stop_server_locked(&mut guard);
        }
        Self::emit_status_snapshot(&self.inner).await;
        self.get_status().await
    }

    pub async fn shutdown(&self) {
        let cancels: Vec<Arc<AtomicBool>> = {
            let mut g = self.download_cancels.lock().await;
            g.drain().map(|(_, f)| f).collect()
        };
        for f in cancels {
            f.store(true, Ordering::SeqCst);
        }
        let mut guard = self.inner.lock().await;
        guard.sessions_by_token.clear();
        Self::stop_server_locked(&mut guard);
    }

    pub async fn cancel_download(&self, download_id: &str) -> bool {
        let guard = self.download_cancels.lock().await;
        if let Some(flag) = guard.get(download_id.trim()) {
            flag.store(true, Ordering::SeqCst);
            true
        } else {
            false
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn download_from_url(
        &self,
        app: Option<&AppHandle>,
        recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
        download_id: String,
        url: String,
        pin: Option<String>,
        dest_dir: Option<PathBuf>,
    ) -> Result<LanDownloadProgressDto> {
        let sink = app.map(|a| LanEventSink::from_app(a.clone()));
        self.download_from_url_with_sink(sink, recent_saved_files, download_id, url, pin, dest_dir)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn download_from_url_with_sink(
        &self,
        sink: Option<LanEventSink>,
        recent_saved_files: Arc<Mutex<VecDeque<PathBuf>>>,
        download_id: String,
        url: String,
        pin: Option<String>,
        dest_dir: Option<PathBuf>,
    ) -> Result<LanDownloadProgressDto> {
        let (base_url, token) = validate_lan_share_url(&url)?;
        let origin = format!(
            "http://{}:{}",
            base_url.host_str().unwrap_or("127.0.0.1"),
            base_url.port().unwrap_or(80)
        );
        let cancel_flag = Arc::new(AtomicBool::new(false));
        {
            let mut guard = self.download_cancels.lock().await;
            guard.insert(download_id.clone(), Arc::clone(&cancel_flag));
        }
        struct CleanDownloadCancel {
            map: Arc<Mutex<HashMap<String, Arc<AtomicBool>>>>,
            id: String,
        }
        impl Drop for CleanDownloadCancel {
            fn drop(&mut self) {
                let map = Arc::clone(&self.map);
                let id = self.id.clone();
                if let Ok(rt) = tokio::runtime::Handle::try_current() {
                    rt.spawn(async move {
                        map.lock().await.remove(&id);
                    });
                }
            }
        }
        let _clean_guard = CleanDownloadCancel {
            map: Arc::clone(&self.download_cancels),
            id: download_id.clone(),
        };

        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(6))
            .build()
            .context("Không khởi tạo được HTTP client nội bộ")?;

        let manifest_url = format!("{origin}/s/{token}/manifest.json");
        let mut req = client.get(&manifest_url);
        let clean_pin = pin
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref p) = clean_pin {
            req = req.header("X-Teza-Pin", p);
        }
        let resp = req
            .send()
            .await
            .context("Không kết nối được tới máy gửi trong mạng LAN (kiểm tra cùng Wi-Fi/LAN hoặc tường lửa)")?;
        let status = resp.status();
        if status.as_u16() == 401 {
            bail!("PIN_REQUIRED");
        }
        if status.as_u16() == 429 {
            bail!("Nhập sai mã PIN quá nhiều lần, vui lòng thử lại sau vài phút");
        }
        if status.as_u16() == 404 || status.as_u16() == 410 {
            bail!("Phiên chia sẻ LAN đã dừng hoặc hết hạn");
        }
        if !status.is_success() {
            bail!("Máy gửi trả về mã lỗi HTTP {}", status.as_u16());
        }
        let manifest: LanManifestResponse = resp
            .json()
            .await
            .context("Không đọc được danh sách tệp từ phiên chia sẻ LAN")?;
        if manifest.files.is_empty() {
            bail!("Phiên chia sẻ LAN không có tệp nào");
        }

        let target_root = dest_dir.unwrap_or_else(|| {
            if manifest.files.len() > 1 {
                let clean_folder = sanitize_batch_file_name(&manifest.title, 1);
                default_lan_downloads_dir(Some(&clean_folder))
            } else {
                default_lan_downloads_dir(None)
            }
        });
        std::fs::create_dir_all(&target_root)
            .with_context(|| format!("Không thể tạo thư mục lưu: {}", target_root.display()))?;

        let mut prog = LanDownloadProgressDto {
            download_id: download_id.clone(),
            phase: "downloading".to_string(),
            file_name: manifest.files[0].name.clone(),
            files_done: 0,
            files_total: manifest.files.len(),
            bytes_downloaded: 0,
            total_bytes: manifest.total_bytes,
            speed_bps: 0,
            saved_paths: Vec::new(),
            primary_path: None,
            can_open_directly: false,
            sha256: None,
            done: false,
            cancelled: false,
            error_message: None,
        };
        if let Some(s) = sink.as_ref() {
            s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
        }

        let started_at = Instant::now();
        let mut last_emit = Instant::now();
        let mut last_sha: Option<String> = None;
        let mut reserved_names: HashSet<String> = HashSet::new();

        for (idx, file_meta) in manifest.files.iter().enumerate() {
            if cancel_flag.load(Ordering::Acquire) {
                prog.phase = "cancelled".to_string();
                prog.cancelled = true;
                prog.done = true;
                if let Some(s) = sink.as_ref() {
                    s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
                }
                return Ok(prog);
            }
            if !is_safe_lan_file_id(&file_meta.id) {
                bail!("Mã tệp từ máy gửi LAN không hợp lệ");
            }
            prog.file_name = file_meta.name.clone();
            let clean_name = sanitize_batch_file_name(&file_meta.name, idx + 1);
            let final_path =
                allocate_unique_batch_path(&target_root, &clean_name, &mut reserved_names);
            let part_path = target_root.join(format!(
                ".teza-lan-{}-{}.part",
                &token[..8.min(token.len())],
                idx
            ));

            let existing_offset = std::fs::metadata(&part_path)
                .ok()
                .filter(|m| m.is_file() && m.len() < file_meta.size_bytes)
                .map(|m| m.len())
                .unwrap_or(0);

            let file_url = format!("{origin}/s/{token}/file/{}", file_meta.id);
            let mut f_req = client.get(&file_url);
            if let Some(ref p) = clean_pin {
                f_req = f_req.header("X-Teza-Pin", p);
            }
            if existing_offset > 0 {
                f_req = f_req.header("Range", format!("bytes={existing_offset}-"));
            }
            let f_resp = f_req
                .send()
                .await
                .with_context(|| format!("Lỗi kết nối khi tải tệp {}", file_meta.name))?;
            let f_status = f_resp.status();
            if f_status.as_u16() == 401 {
                bail!("PIN_REQUIRED");
            }
            if !f_status.is_success() {
                bail!(
                    "Không tải được tệp {} (HTTP {})",
                    file_meta.name,
                    f_status.as_u16()
                );
            }
            let resuming = f_status.as_u16() == 206 && existing_offset > 0;
            let mut out_file = if resuming {
                tokio::fs::OpenOptions::new()
                    .append(true)
                    .open(&part_path)
                    .await?
            } else {
                tokio::fs::File::create(&part_path).await?
            };
            if resuming {
                prog.bytes_downloaded = prog.bytes_downloaded.saturating_add(existing_offset);
            }

            let mut hasher = (!resuming).then(Sha256::new);
            let mut stream = f_resp.bytes_stream();
            while let Some(chunk_res) = stream.next().await {
                if cancel_flag.load(Ordering::Acquire) {
                    let _ = out_file.flush().await;
                    prog.phase = "cancelled".to_string();
                    prog.cancelled = true;
                    prog.done = true;
                    if let Some(s) = sink.as_ref() {
                        s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
                    }
                    return Ok(prog);
                }
                let chunk = chunk_res.context("Lỗi luồng dữ liệu LAN")?;
                out_file.write_all(&chunk).await?;
                if let Some(ref mut h) = hasher {
                    h.update(&chunk);
                }
                prog.bytes_downloaded = prog.bytes_downloaded.saturating_add(chunk.len() as u64);
                if last_emit.elapsed() >= Duration::from_millis(120) {
                    last_emit = Instant::now();
                    let secs = started_at.elapsed().as_secs_f64().max(0.05);
                    prog.speed_bps = (prog.bytes_downloaded as f64 / secs) as u64;
                    if let Some(s) = sink.as_ref() {
                        s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
                    }
                }
            }
            out_file.flush().await?;
            drop(out_file);

            let sha_hex = if let Some(h) = hasher {
                format!("{:x}", h.finalize())
            } else {
                let p_for_hash = part_path.clone();
                tokio::task::spawn_blocking(move || compute_file_sha256(&p_for_hash))
                    .await
                    .ok()
                    .and_then(|r| r.ok())
                    .unwrap_or_default()
            };
            if !sha_hex.is_empty() {
                last_sha = Some(sha_hex);
            }

            tokio::fs::rename(&part_path, &final_path).await?;
            #[cfg(target_os = "windows")]
            if should_apply_mark_of_the_web(&final_path) {
                let _ = std::fs::write(
                    mark_of_the_web_ads_path(&final_path),
                    "[ZoneTransfer]\r\nZoneId=3\r\n",
                );
            }
            let display_path = file_dialog::normalize_os_display_path(&final_path);
            {
                let mut recent = recent_saved_files.lock().await;
                record_recent_saved_file(&mut recent, &display_path);
            }
            let disp_str = display_path.to_string_lossy().into_owned();
            if prog.primary_path.is_none() {
                prog.primary_path = Some(disp_str.clone());
                prog.can_open_directly = !file_dialog::is_dangerous_executable_ext(&display_path);
            }
            prog.saved_paths.push(disp_str);
            prog.files_done = idx + 1;
            let secs = started_at.elapsed().as_secs_f64().max(0.05);
            prog.speed_bps = (prog.bytes_downloaded as f64 / secs) as u64;
            if let Some(s) = sink.as_ref() {
                s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
            }
        }

        prog.phase = "done".to_string();
        prog.sha256 = last_sha;
        prog.done = true;
        if let Some(s) = sink.as_ref() {
            s.emit(EVENT_LAN_DOWNLOAD_PROGRESS, &prog);
        }
        Ok(prog)
    }
}

fn compute_file_sha256(path: &Path) -> Result<String> {
    let mut f = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(format!("{:x}", hasher.finalize()))
}

enum PinCheckResult {
    Allowed,
    NeedPin,
    RateLimited,
}

fn verify_session_pin(
    guard: &mut LanServerInner,
    token: &str,
    peer_ip: IpAddr,
    provided: Option<&str>,
) -> PinCheckResult {
    let Some(sess) = guard.sessions_by_token.get(token) else {
        return PinCheckResult::NeedPin;
    };
    let Some(expected_pin) = sess.pin.clone() else {
        return PinCheckResult::Allowed;
    };
    if let Some((fails, since)) = guard.pin_failures.get(&peer_ip).copied() {
        if since.elapsed().as_secs() < PIN_LOCKOUT_SECS && fails >= PIN_MAX_FAILS {
            return PinCheckResult::RateLimited;
        }
    }
    let Some(given) = provided.map(str::trim).filter(|s| !s.is_empty()) else {
        return PinCheckResult::NeedPin;
    };
    if constant_time_eq(expected_pin.as_bytes(), given.as_bytes()) {
        guard.pin_failures.remove(&peer_ip);
        PinCheckResult::Allowed
    } else {
        let entry = guard
            .pin_failures
            .entry(peer_ip)
            .or_insert((0, Instant::now()));
        if entry.1.elapsed().as_secs() >= PIN_LOCKOUT_SECS {
            *entry = (1, Instant::now());
        } else {
            entry.0 = entry.0.saturating_add(1);
            entry.1 = Instant::now();
        }
        PinCheckResult::NeedPin
    }
}

async fn handle_http_connection(
    inner_arc: Arc<Mutex<LanServerInner>>,
    mut stream: TcpStream,
    peer_addr: SocketAddr,
) -> Result<()> {
    let _ = stream.set_nodelay(true);
    let req = read_http_request_head(&mut stream).await?;
    let peer_ip = peer_addr.ip();
    let segs: Vec<&str> = req.path.split('/').filter(|s| !s.is_empty()).collect();
    if segs.len() < 2 {
        return write_simple_response(
            &mut stream,
            404,
            "Not Found",
            "text/plain; charset=utf-8",
            b"Teza LAN Share: session not found",
        )
        .await;
    }

    let prefix = segs[0];
    let token = segs[1];
    let provided_pin = req
        .headers
        .get("x-teza-pin")
        .or_else(|| req.query.get("pin"))
        .map(String::as_str);

    if prefix == "s" {
        return handle_send_route(
            inner_arc,
            stream,
            peer_ip,
            &req,
            token,
            &segs[2..],
            provided_pin,
        )
        .await;
    }
    if prefix == "r" {
        let token_owned = token.to_string();
        let tail_owned: Vec<String> = segs[2..].iter().map(|s| (*s).to_string()).collect();
        let pin_owned = provided_pin.map(str::to_string);
        return handle_receive_route(
            inner_arc,
            stream,
            peer_ip,
            req,
            &token_owned,
            &tail_owned,
            pin_owned,
        )
        .await;
    }

    write_simple_response(
        &mut stream,
        404,
        "Not Found",
        "text/plain; charset=utf-8",
        b"Not Found",
    )
    .await
}

async fn handle_send_route(
    inner_arc: Arc<Mutex<LanServerInner>>,
    mut stream: TcpStream,
    peer_ip: IpAddr,
    req: &ParsedHttpRequest,
    token: &str,
    tail: &[&str],
    provided_pin: Option<&str>,
) -> Result<()> {
    if req.method != "GET" && req.method != "HEAD" {
        return write_simple_response(
            &mut stream,
            405,
            "Method Not Allowed",
            "text/plain; charset=utf-8",
            b"Method Not Allowed",
        )
        .await;
    }

    let (sess_snap, pin_status) = {
        let mut guard = inner_arc.lock().await;
        let now = now_epoch_ms();
        let Some(sess) = guard.sessions_by_token.get(token) else {
            return write_simple_response(
                &mut stream,
                404,
                "Not Found",
                "text/plain; charset=utf-8",
                "Phiên chia sẻ LAN không tồn tại hoặc đã dừng.".as_bytes(),
            )
            .await;
        };
        if sess.mode != "send" || sess.is_expired(now) || sess.is_download_limit_reached() {
            return write_simple_response(
                &mut stream,
                410,
                "Gone",
                "text/plain; charset=utf-8",
                "Phiên chia sẻ LAN đã hết hạn hoặc đạt giới hạn lượt tải.".as_bytes(),
            )
            .await;
        }
        let snap = sess.clone();
        let pin_res = verify_session_pin(&mut guard, token, peer_ip, provided_pin);
        (snap, pin_res)
    };

    if tail.is_empty() {
        let html = match pin_status {
            PinCheckResult::RateLimited => {
                return write_simple_response(
                    &mut stream,
                    429,
                    "Too Many Requests",
                    "text/plain; charset=utf-8",
                    "Nhập sai mã PIN quá nhiều lần. Vui lòng đợi vài phút.".as_bytes(),
                )
                .await;
            }
            PinCheckResult::NeedPin => {
                render_send_page_html(&sess_snap, None, provided_pin.is_some())
            }
            PinCheckResult::Allowed => render_send_page_html(&sess_snap, provided_pin, false),
        };
        return write_simple_response(
            &mut stream,
            200,
            "OK",
            "text/html; charset=utf-8",
            html.as_bytes(),
        )
        .await;
    }

    match pin_status {
        PinCheckResult::RateLimited => {
            return write_simple_response(
                &mut stream,
                429,
                "Too Many Requests",
                "application/json; charset=utf-8",
                br#"{"error":"rate_limited"}"#,
            )
            .await;
        }
        PinCheckResult::NeedPin => {
            return write_simple_response(
                &mut stream,
                401,
                "Unauthorized",
                "application/json; charset=utf-8",
                br#"{"error":"pin_required","has_pin":true}"#,
            )
            .await;
        }
        PinCheckResult::Allowed => {}
    }

    if tail == ["manifest.json"] {
        let manifest = LanManifestResponse {
            version: 1,
            mode: sess_snap.mode.clone(),
            title: sess_snap.title.clone(),
            has_pin: sess_snap.pin.is_some(),
            expires_at_ms: sess_snap.expires_at_ms,
            total_files: sess_snap.files.len(),
            total_bytes: sess_snap.total_bytes,
            files: sess_snap
                .files
                .iter()
                .map(|f| LanSharedFileDto {
                    id: f.id.clone(),
                    name: f.name.clone(),
                    rel_path: f.rel_path.clone(),
                    size_bytes: f.size_bytes,
                })
                .collect(),
        };
        let payload = serde_json::to_vec(&manifest)?;
        return write_simple_response(
            &mut stream,
            200,
            "OK",
            "application/json; charset=utf-8",
            &payload,
        )
        .await;
    }

    if tail.len() == 2 && tail[0] == "file" {
        let file_id = tail[1];
        let Some(rec) = sess_snap.file_map.get(file_id).cloned() else {
            return write_simple_response(
                &mut stream,
                404,
                "Not Found",
                "text/plain; charset=utf-8",
                b"File not found in session",
            )
            .await;
        };
        return stream_single_file(inner_arc, stream, peer_ip, req, token, rec).await;
    }

    if tail == ["archive.zip"] {
        return stream_zip_archive(inner_arc, stream, peer_ip, token, sess_snap).await;
    }

    write_simple_response(
        &mut stream,
        404,
        "Not Found",
        "text/plain; charset=utf-8",
        b"Not Found",
    )
    .await
}

async fn stream_single_file(
    inner_arc: Arc<Mutex<LanServerInner>>,
    mut stream: TcpStream,
    peer_ip: IpAddr,
    req: &ParsedHttpRequest,
    token: &str,
    rec: SharedFileRecord,
) -> Result<()> {
    let mut file = tokio::fs::File::open(&rec.abs_path).await?;
    let total_size = file.metadata().await?.len();

    let (status_line, start, end, content_range_hdr) = if let Some(raw_range) =
        req.headers.get("range")
    {
        match parse_http_range_header(raw_range, total_size) {
            Some(Ok((s, e))) => (
                "206 Partial Content",
                s,
                e,
                Some(format!("Content-Range: bytes {s}-{e}/{total_size}\r\n")),
            ),
            Some(Err(())) => {
                let hdr = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{total_size}\r\n\
                     Content-Length: 0\r\n\
                     Connection: close\r\n\r\n"
                );
                stream.write_all(hdr.as_bytes()).await?;
                return Ok(());
            }
            None => ("200 OK", 0, total_size.saturating_sub(1), None),
        }
    } else {
        ("200 OK", 0, total_size.saturating_sub(1), None)
    };

    let content_len = if total_size == 0 {
        0
    } else {
        end.saturating_sub(start).saturating_add(1)
    };
    let disp = build_content_disposition(&rec.name);
    let mime = guess_content_type(&rec.name);
    let header = format!(
        "HTTP/1.1 {status_line}\r\n\
         Content-Type: {mime}\r\n\
         Content-Length: {content_len}\r\n\
         Accept-Ranges: bytes\r\n\
         {}\
         Content-Disposition: {disp}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n",
        content_range_hdr.as_deref().unwrap_or("")
    );
    stream.write_all(header.as_bytes()).await?;
    if req.method == "HEAD" || content_len == 0 {
        let _ = stream.flush().await;
        return Ok(());
    }

    {
        let mut guard = inner_arc.lock().await;
        if let Some(s) = guard.sessions_by_token.get_mut(token) {
            s.active_transfers = s.active_transfers.saturating_add(1);
            s.last_client_ip = Some(peer_ip.to_string());
        }
    }
    LanShareManager::emit_status_snapshot(&inner_arc).await;

    file.seek(SeekFrom::Start(start)).await?;
    let mut remaining = content_len;
    let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
    let mut sent_this_req = 0u64;
    let mut last_emit = Instant::now();
    let mut ok = true;

    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let n = match file.read(&mut buf[..to_read]).await {
            Ok(0) => break,
            Ok(n) => n,
            Err(_) => {
                ok = false;
                break;
            }
        };
        if tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.write_all(&buf[..n]))
            .await
            .is_err()
        {
            ok = false;
            break;
        }
        remaining = remaining.saturating_sub(n as u64);
        sent_this_req = sent_this_req.saturating_add(n as u64);
        if last_emit.elapsed() >= Duration::from_millis(350) {
            last_emit = Instant::now();
            {
                let mut guard = inner_arc.lock().await;
                if let Some(s) = guard.sessions_by_token.get_mut(token) {
                    s.bytes_transferred = s.bytes_transferred.saturating_add(sent_this_req);
                    sent_this_req = 0;
                }
            }
            LanShareManager::emit_status_snapshot(&inner_arc).await;
        }
    }
    let _ = stream.flush().await;

    {
        let mut guard = inner_arc.lock().await;
        if let Some(s) = guard.sessions_by_token.get_mut(token) {
            s.active_transfers = s.active_transfers.saturating_sub(1);
            s.bytes_transferred = s.bytes_transferred.saturating_add(sent_this_req);
            if ok && remaining == 0 && start == 0 {
                s.downloads_count = s.downloads_count.saturating_add(1);
            }
        }
    }
    LanShareManager::emit_status_snapshot(&inner_arc).await;
    Ok(())
}

async fn stream_zip_archive(
    inner_arc: Arc<Mutex<LanServerInner>>,
    mut stream: TcpStream,
    peer_ip: IpAddr,
    token: &str,
    sess_snap: LanSessionInternal,
) -> Result<()> {
    let zip_name = format!(
        "{}.zip",
        sanitize_batch_file_name(&sess_snap.title, 1)
    );
    let disp = build_content_disposition(&zip_name);
    let header = format!(
        "HTTP/1.1 200 OK\r\n\
         Content-Type: application/zip\r\n\
         Transfer-Encoding: chunked\r\n\
         Content-Disposition: {disp}\r\n\
         Cache-Control: no-store\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Connection: close\r\n\r\n"
    );
    stream.write_all(header.as_bytes()).await?;

    {
        let mut guard = inner_arc.lock().await;
        if let Some(s) = guard.sessions_by_token.get_mut(token) {
            s.active_transfers = s.active_transfers.saturating_add(1);
            s.last_client_ip = Some(peer_ip.to_string());
        }
    }
    LanShareManager::emit_status_snapshot(&inner_arc).await;

    let (tx, mut rx) = mpsc::channel::<Vec<u8>>(8);
    let files_for_zip = sess_snap.files;
    let producer = tokio::task::spawn_blocking(move || -> Result<()> {
        let writer = ChannelZipWriter::new(tx);
        let mut zip = ZipWriter::new_stream(writer);
        let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
        for rec in files_for_zip {
            let entry_name = rec.rel_path.replace('\\', "/");
            zip.start_file(entry_name, opts)?;
            let mut f = std::fs::File::open(&rec.abs_path)?;
            loop {
                let n = f.read(&mut buf)?;
                if n == 0 {
                    break;
                }
                zip.write_all(&buf[..n])?;
            }
        }
        let mut inner_stream = zip.finish()?;
        inner_stream.flush()?;
        Ok(())
    });

    let mut sent_chunk = 0u64;
    let mut last_emit = Instant::now();
    let mut write_ok = true;
    while let Some(chunk) = rx.recv().await {
        if chunk.is_empty() {
            continue;
        }
        let prefix = format!("{:x}\r\n", chunk.len());
        if tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.write_all(prefix.as_bytes()))
            .await
            .is_err()
            || tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.write_all(&chunk))
                .await
                .is_err()
            || tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.write_all(b"\r\n"))
                .await
                .is_err()
        {
            write_ok = false;
            break;
        }
        sent_chunk = sent_chunk.saturating_add(chunk.len() as u64);
        if last_emit.elapsed() >= Duration::from_millis(350) {
            last_emit = Instant::now();
            {
                let mut guard = inner_arc.lock().await;
                if let Some(s) = guard.sessions_by_token.get_mut(token) {
                    s.bytes_transferred = s.bytes_transferred.saturating_add(sent_chunk);
                    sent_chunk = 0;
                }
            }
            LanShareManager::emit_status_snapshot(&inner_arc).await;
        }
    }
    drop(rx);
    let prod_ok = producer.await.ok().and_then(|r| r.ok()).is_some();
    if write_ok && prod_ok {
        let _ = stream.write_all(b"0\r\n\r\n").await;
        let _ = stream.flush().await;
    }

    {
        let mut guard = inner_arc.lock().await;
        if let Some(s) = guard.sessions_by_token.get_mut(token) {
            s.active_transfers = s.active_transfers.saturating_sub(1);
            s.bytes_transferred = s.bytes_transferred.saturating_add(sent_chunk);
            if write_ok && prod_ok {
                s.downloads_count = s.downloads_count.saturating_add(1);
            }
        }
    }
    LanShareManager::emit_status_snapshot(&inner_arc).await;
    Ok(())
}

async fn handle_receive_route(
    inner_arc: Arc<Mutex<LanServerInner>>,
    mut stream: TcpStream,
    peer_ip: IpAddr,
    req: ParsedHttpRequest,
    token: &str,
    tail: &[String],
    provided_pin: Option<String>,
) -> Result<()> {
    let (sess_snap, recent_saved_opt) = {
        let guard = inner_arc.lock().await;
        let now = now_epoch_ms();
        let Some(sess) = guard.sessions_by_token.get(token) else {
            return write_simple_response(
                &mut stream,
                404,
                "Not Found",
                "text/plain; charset=utf-8",
                "Phiên nhận tệp LAN không tồn tại hoặc đã dừng.".as_bytes(),
            )
            .await;
        };
        if sess.mode != "receive" || sess.is_expired(now) {
            return write_simple_response(
                &mut stream,
                410,
                "Gone",
                "text/plain; charset=utf-8",
                "Phiên nhận tệp LAN đã hết hạn.".as_bytes(),
            )
            .await;
        }
        (sess.clone(), guard.recent_saved_files.clone())
    };

    if tail.is_empty() && req.method == "GET" {
        let html = render_receive_page_html(&sess_snap);
        return write_simple_response(
            &mut stream,
            200,
            "OK",
            "text/html; charset=utf-8",
            html.as_bytes(),
        )
        .await;
    }

    if tail.len() == 1 && tail[0] == "upload" && req.method == "POST" {
        let pin_check = {
            let mut guard = inner_arc.lock().await;
            verify_session_pin(&mut guard, token, peer_ip, provided_pin.as_deref())
        };
        match pin_check {
            PinCheckResult::RateLimited => {
                return write_simple_response(
                    &mut stream,
                    429,
                    "Too Many Requests",
                    "text/plain; charset=utf-8",
                    "Nhập sai mã PIN quá nhiều lần.".as_bytes(),
                )
                .await;
            }
            PinCheckResult::NeedPin => {
                return write_simple_response(
                    &mut stream,
                    401,
                    "Unauthorized",
                    "text/plain; charset=utf-8",
                    "Mã PIN chưa đúng.".as_bytes(),
                )
                .await;
            }
            PinCheckResult::Allowed => {}
        }

        let content_len: u64 = req
            .headers
            .get("content-length")
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or_else(|| anyhow!("Thiếu Content-Length"))?;
        if content_len > MAX_UPLOAD_FILE_BYTES {
            return write_simple_response(
                &mut stream,
                413,
                "Payload Too Large",
                "text/plain; charset=utf-8",
                "Tệp vượt quá giới hạn 20 GB.".as_bytes(),
            )
            .await;
        }
        let Some(save_dir) = sess_snap.save_dir else {
            return write_simple_response(
                &mut stream,
                500,
                "Internal Server Error",
                "text/plain; charset=utf-8",
                b"Missing save directory",
            )
            .await;
        };

        let raw_name = req
            .query
            .get("name")
            .or_else(|| req.headers.get("x-file-name"))
            .map(String::as_str)
            .unwrap_or("lan_upload.bin");
        let clean_name = sanitize_batch_file_name(raw_name, 1);
        let mut reserved_names: HashSet<String> = HashSet::new();
        let final_path = allocate_unique_batch_path(&save_dir, &clean_name, &mut reserved_names);
        let part_path = save_dir.join(format!(
            ".teza-lan-recv-{}-{}.part",
            &token[..8.min(token.len())],
            now_epoch_ms()
        ));

        {
            let mut guard = inner_arc.lock().await;
            if let Some(s) = guard.sessions_by_token.get_mut(token) {
                s.active_transfers = s.active_transfers.saturating_add(1);
                s.last_client_ip = Some(peer_ip.to_string());
            }
        }
        LanShareManager::emit_status_snapshot(&inner_arc).await;

        let mut out_file = tokio::fs::File::create(&part_path).await?;
        let mut received: u64 = 0;
        let prefix_take = (req.body_prefix.len() as u64).min(content_len) as usize;
        if prefix_take > 0 {
            out_file.write_all(&req.body_prefix[..prefix_take]).await?;
            received = prefix_take as u64;
        }

        let mut buf = vec![0u8; STREAM_CHUNK_BYTES];
        let mut pending_delta = received;
        let mut last_emit = Instant::now();
        let mut upload_ok = true;
        while received < content_len {
            let to_read = ((content_len - received) as usize).min(buf.len());
            let n = match tokio::time::timeout(CONNECTION_IO_TIMEOUT, stream.read(&mut buf[..to_read]))
                .await
            {
                Ok(Ok(0)) => {
                    upload_ok = false;
                    break;
                }
                Ok(Ok(n)) => n,
                _ => {
                    upload_ok = false;
                    break;
                }
            };
            out_file.write_all(&buf[..n]).await?;
            received = received.saturating_add(n as u64);
            pending_delta = pending_delta.saturating_add(n as u64);
            if last_emit.elapsed() >= Duration::from_millis(350) {
                last_emit = Instant::now();
                {
                    let mut guard = inner_arc.lock().await;
                    if let Some(s) = guard.sessions_by_token.get_mut(token) {
                        s.bytes_transferred = s.bytes_transferred.saturating_add(pending_delta);
                        pending_delta = 0;
                    }
                }
                LanShareManager::emit_status_snapshot(&inner_arc).await;
            }
        }
        out_file.flush().await?;
        drop(out_file);

        if !upload_ok || received != content_len {
            let _ = tokio::fs::remove_file(&part_path).await;
            {
                let mut guard = inner_arc.lock().await;
                if let Some(s) = guard.sessions_by_token.get_mut(token) {
                    s.active_transfers = s.active_transfers.saturating_sub(1);
                }
            }
            LanShareManager::emit_status_snapshot(&inner_arc).await;
            return write_simple_response(
                &mut stream,
                400,
                "Bad Request",
                "text/plain; charset=utf-8",
                "Tải tệp bị gián đoạn trước khi hoàn tất.".as_bytes(),
            )
            .await;
        }

        tokio::fs::rename(&part_path, &final_path).await?;
        #[cfg(target_os = "windows")]
        if should_apply_mark_of_the_web(&final_path) {
            let _ = std::fs::write(
                mark_of_the_web_ads_path(&final_path),
                "[ZoneTransfer]\r\nZoneId=3\r\n",
            );
        }
        let display_path = file_dialog::normalize_os_display_path(&final_path);
        if let Some(ref recent_arc) = recent_saved_opt {
            let mut recent = recent_arc.lock().await;
            record_recent_saved_file(&mut recent, &display_path);
        }
        let can_open_directly = !file_dialog::is_dangerous_executable_ext(&display_path);
        let rec_dto = LanReceivedFileDto {
            name: final_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(&clean_name)
                .to_string(),
            saved_path: display_path.to_string_lossy().into_owned(),
            size_bytes: content_len,
            received_at_ms: now_epoch_ms(),
            can_open_directly,
        };

        {
            let mut guard = inner_arc.lock().await;
            if let Some(s) = guard.sessions_by_token.get_mut(token) {
                s.active_transfers = s.active_transfers.saturating_sub(1);
                s.bytes_transferred = s.bytes_transferred.saturating_add(pending_delta);
                s.downloads_count = s.downloads_count.saturating_add(1);
                s.received_files.insert(0, rec_dto);
                if s.received_files.len() > 200 {
                    s.received_files.truncate(200);
                }
            }
        }
        LanShareManager::emit_status_snapshot(&inner_arc).await;
        return write_simple_response(
            &mut stream,
            200,
            "OK",
            "application/json; charset=utf-8",
            br#"{"ok":true}"#,
        )
        .await;
    }

    write_simple_response(
        &mut stream,
        404,
        "Not Found",
        "text/plain; charset=utf-8",
        b"Not Found",
    )
    .await
}

pub(crate) fn is_safe_lan_file_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn http_range_parser_handles_open_bounded_suffix_and_invalid() {
        assert_eq!(parse_http_range_header("bytes=0-99", 500), Some(Ok((0, 99))));
        assert_eq!(parse_http_range_header("bytes=100-", 500), Some(Ok((100, 499))));
        assert_eq!(parse_http_range_header("bytes=-50", 500), Some(Ok((450, 499))));
        assert_eq!(parse_http_range_header("bytes=0-9999", 500), Some(Ok((0, 499))));
        assert_eq!(parse_http_range_header("bytes=500-", 500), Some(Err(())));
        assert_eq!(parse_http_range_header("bytes=200-100", 500), Some(Err(())));
    }

    #[test]
    fn validate_lan_share_url_blocks_public_ssrf_and_accepts_private_lan() {
        assert!(validate_lan_share_url(
            "http://192.168.1.45:51234/s/0123456789abcdef0123456789abcdef"
        )
        .is_ok());
        assert!(validate_lan_share_url(
            "http://10.0.0.12:48000/s/abcdef0123456789abcdef0123456789"
        )
        .is_ok());
        assert!(validate_lan_share_url(
            "http://127.0.0.1:48000/s/abcdef0123456789abcdef0123456789"
        )
        .is_ok());
        assert!(validate_lan_share_url(
            "http://169.254.169.254:8080/s/abcdef0123456789abcdef0123456789"
        )
        .is_err());
        assert!(validate_lan_share_url(
            "http://8.8.8.8:8080/s/abcdef0123456789abcdef0123456789"
        )
        .is_err());
        assert!(validate_lan_share_url(
            "http://192.168.1.45:8080/etc/passwd"
        )
        .is_err());
        assert!(validate_lan_share_url(
            "https://192.168.1.45:8080/s/abcdef0123456789abcdef0123456789"
        )
        .is_err());
    }

    #[test]
    fn end_to_end_lan_send_range_zip_pin_and_receive_flow() {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            let tmp = std::env::temp_dir().join(format!(
                "teza_lan_share_e2e_{}_{}",
                std::process::id(),
                now_epoch_ms()
            ));
            let src_dir = tmp.join("BaoCao");
            let dl_dir = tmp.join("Downloads");
            let recv_dir = tmp.join("Received");
            std::fs::create_dir_all(&src_dir).unwrap();
            std::fs::create_dir_all(&dl_dir).unwrap();
            std::fs::create_dir_all(&recv_dir).unwrap();

            let file_a = src_dir.join("Tài liệu tiếng Việt.txt");
            let payload_a = "Xin chào Teza LAN Share! ".repeat(4000);
            std::fs::write(&file_a, payload_a.as_bytes()).unwrap();
            let file_b = src_dir.join("data.bin");
            let payload_b: Vec<u8> = (0..150_000).map(|i| (i % 251) as u8).collect();
            std::fs::write(&file_b, &payload_b).unwrap();

            let mgr = LanShareManager::new();
            let recent = Arc::new(Mutex::new(VecDeque::new()));

            let (_, records, total_bytes) =
                collect_shared_files_from_paths(&[src_dir.to_string_lossy().into_owned()]).unwrap();
            assert_eq!(records.len(), 2);
            assert_eq!(total_bytes, (payload_a.len() + payload_b.len()) as u64);

            let token = generate_lan_token().unwrap();
            let port = {
                let mut guard = mgr.inner.lock().await;
                guard.recent_saved_files = Some(Arc::clone(&recent));
                let p = LanShareManager::ensure_server_running_locked(&mgr.inner, &mut guard)
                    .await
                    .unwrap();
                let now = now_epoch_ms();
                let fmap = records.iter().map(|r| (r.id.clone(), r.clone())).collect();
                guard.sessions_by_token.insert(
                    token.clone(),
                    LanSessionInternal {
                        id: token.clone(),
                        mode: "send".to_string(),
                        token: token.clone(),
                        title: "BaoCao".to_string(),
                        ip: "127.0.0.1".to_string(),
                        pin: Some("1234".to_string()),
                        files: records,
                        file_map: fmap,
                        total_bytes,
                        save_dir: None,
                        received_files: Vec::new(),
                        downloads_count: 0,
                        max_downloads: None,
                        active_transfers: 0,
                        bytes_transferred: 0,
                        last_client_ip: None,
                        created_at_ms: now,
                        expires_at_ms: now + 600_000,
                    },
                );
                p
            };

            let share_url = format!("http://127.0.0.1:{port}/s/{token}");
            let err_no_pin = mgr
                .download_from_url_with_sink(
                    None,
                    Arc::clone(&recent),
                    "dl-no-pin".to_string(),
                    share_url.clone(),
                    None,
                    Some(dl_dir.clone()),
                )
                .await
                .unwrap_err();
            assert!(err_no_pin.to_string().contains("PIN_REQUIRED"));

            let dl_res = mgr
                .download_from_url_with_sink(
                    None,
                    Arc::clone(&recent),
                    "dl-ok".to_string(),
                    share_url.clone(),
                    Some("1234".to_string()),
                    Some(dl_dir.clone()),
                )
                .await
                .unwrap();
            assert!(dl_res.done);
            assert_eq!(dl_res.files_done, 2);
            assert_eq!(dl_res.saved_paths.len(), 2);

            let client = reqwest::Client::builder().no_proxy().build().unwrap();
            let zip_resp = client
                .get(format!("http://127.0.0.1:{port}/s/{token}/archive.zip"))
                .header("X-Teza-Pin", "1234")
                .send()
                .await
                .unwrap();
            assert_eq!(zip_resp.status().as_u16(), 200);
            let zip_bytes = zip_resp.bytes().await.unwrap();
            let archive = zip::ZipArchive::new(std::io::Cursor::new(zip_bytes)).unwrap();
            assert_eq!(archive.len(), 2);
            drop(archive);

            let recv_token = generate_lan_token().unwrap();
            {
                let mut guard = mgr.inner.lock().await;
                let now = now_epoch_ms();
                guard.sessions_by_token.insert(
                    recv_token.clone(),
                    LanSessionInternal {
                        id: recv_token.clone(),
                        mode: "receive".to_string(),
                        token: recv_token.clone(),
                        title: "Received".to_string(),
                        ip: "127.0.0.1".to_string(),
                        pin: Some("4321".to_string()),
                        files: Vec::new(),
                        file_map: HashMap::new(),
                        total_bytes: 0,
                        save_dir: Some(recv_dir.clone()),
                        received_files: Vec::new(),
                        downloads_count: 0,
                        max_downloads: None,
                        active_transfers: 0,
                        bytes_transferred: 0,
                        last_client_ip: None,
                        created_at_ms: now,
                        expires_at_ms: now + 600_000,
                    },
                );
            }
            let up_resp = client
                .post(format!(
                    "http://127.0.0.1:{port}/r/{recv_token}/upload?name=AnhTuDienThoai.jpg&pin=4321"
                ))
                .body(b"\xff\xd8\xff\xe0test-phone-photo".to_vec())
                .send()
                .await
                .unwrap();
            assert_eq!(up_resp.status().as_u16(), 200);
            let saved_recv = recv_dir.join("AnhTuDienThoai.jpg");
            assert_eq!(
                std::fs::read(&saved_recv).unwrap(),
                b"\xff\xd8\xff\xe0test-phone-photo"
            );

            mgr.shutdown().await;
            let _ = std::fs::remove_dir_all(&tmp);
        });
    }

    #[test]
    fn lan_file_id_validation_blocks_path_traversal_and_url_injection() {
        assert!(is_safe_lan_file_id("f0"));
        assert!(is_safe_lan_file_id("file_12-AB"));
        assert!(!is_safe_lan_file_id(""));
        assert!(!is_safe_lan_file_id(".."));
        assert!(!is_safe_lan_file_id("../secret"));
        assert!(!is_safe_lan_file_id("..\\..\\Startup\\evil"));
        assert!(!is_safe_lan_file_id("f0?pin=1"));
        assert!(!is_safe_lan_file_id("f0#frag"));
        assert!(!is_safe_lan_file_id("a/b"));
        assert!(!is_safe_lan_file_id(&"a".repeat(65)));
    }
}
