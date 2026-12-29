use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Mutex as AsyncMutex};

use zalo_core::chat::parser::clean_group_id;
use zalo_core::data_dir;
use zalo_core::media_vault::MediaVault;
use zalo_core::store::{BulkMediaCommitItem, MessageStore};
use zalo_core::sync2_media::{
    android_candidate_hash_keys, detect_mime_for_bytes, infer_media_kind_for_bytes,
    parse_android_download_prefixed_filename, MediaRelinkCandidate,
};

const ADB_HOST_ADDR: &str = "127.0.0.1:5037";
const ADB_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const ADB_SHELL_TIMEOUT: Duration = Duration::from_secs(45);
const ADB_RECV_TIMEOUT: Duration = Duration::from_secs(60);
const ADB_PULL_CONCURRENCY_USB: usize = 8;
const ADB_PULL_CONCURRENCY_WIFI: usize = 4;
const ADB_MAX_PHOTO_PULL_BYTES: u64 = 64 * 1024 * 1024;
const ADB_MAX_MEDIA_PULL_BYTES: u64 = 256 * 1024 * 1024;
const ZALO_CDN_LIKELY_EXPIRED_AGE_MS: i64 = 14 * 24 * 60 * 60 * 1000;
const ANDROID_ZALO_ALLOWED_PREFIX: &str = "/sdcard/Android/data/com.zing.zalo/";
const ADB_PLATFORM_TOOLS_MAX_ZIP_BYTES: u64 = 48 * 1024 * 1024;
const ADB_CACHE_TTL: Duration = Duration::from_secs(10 * 60);

#[cfg(target_os = "windows")]
const PLATFORM_TOOLS_ZIP_URL: &str =
    "https://dl.google.com/android/repository/platform-tools-latest-windows.zip";
#[cfg(target_os = "macos")]
const PLATFORM_TOOLS_ZIP_URL: &str =
    "https://dl.google.com/android/repository/platform-tools-latest-darwin.zip";
#[cfg(not(any(target_os = "windows", target_os = "macos")))]
const PLATFORM_TOOLS_ZIP_URL: &str =
    "https://dl.google.com/android/repository/platform-tools-latest-linux.zip";

#[cfg(target_os = "windows")]
const ADB_EXE_NAME: &str = "adb.exe";
#[cfg(not(target_os = "windows"))]
const ADB_EXE_NAME: &str = "adb";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbDeviceDto {
    pub serial: String,
    pub state: String,
    pub brand: String,
    pub model: String,
    pub product: String,
    pub android_version: String,
    pub sdk_int: u32,
    pub is_wireless: bool,
    pub zalo_accessible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbEnvStatusDto {
    pub adb_available: bool,
    pub adb_path: Option<String>,
    pub server_running: bool,
    pub devices: Vec<AdbDeviceDto>,
    pub error_message: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbThreadMatchCountDto {
    pub thread_id: String,
    pub thread_title: String,
    pub photo_count: usize,
    pub video_count: usize,
    pub file_count: usize,
    pub total_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbScanSummaryDto {
    pub serial: String,
    pub remote_total_files: usize,
    pub remote_photos: usize,
    pub remote_videos: usize,
    pub remote_files: usize,
    pub remote_cache_files: usize,
    pub matched_photos: usize,
    pub matched_thumbnails: usize,
    pub missing_photos: usize,
    pub matched_videos: usize,
    pub matched_files: usize,
    pub matched_total: usize,
    pub already_cached: usize,
    pub estimated_vault_mb: u64,
    pub top_threads: Vec<AdbThreadMatchCountDto>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AdbScanOptionsDto {
    pub serial: String,
    #[serde(default)]
    pub scope_days: Option<u32>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default = "default_true")]
    pub include_photos: bool,
    #[serde(default = "default_true")]
    pub include_videos: bool,
    #[serde(default = "default_true")]
    pub include_files: bool,
    #[serde(default)]
    pub force_rescan: bool,
}

#[derive(Debug, Clone, Deserialize)]
pub struct AdbMediaSyncOptionsDto {
    pub serial: String,
    #[serde(default)]
    pub scope_days: Option<u32>,
    #[serde(default)]
    pub thread_id: Option<String>,
    #[serde(default = "default_true")]
    pub include_photos: bool,
    #[serde(default = "default_true")]
    pub include_videos: bool,
    #[serde(default = "default_true")]
    pub include_files: bool,
    #[serde(default)]
    pub sync_to_gdrive: bool,
    #[serde(default)]
    pub stage_to_temp: bool,
    #[serde(default)]
    pub max_items: Option<usize>,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbMediaSyncProgressDto {
    pub active: bool,
    pub phase: String,
    pub serial: String,
    pub total_matched: usize,
    pub processed: usize,
    pub imported: usize,
    pub already_cached: usize,
    pub failed: usize,
    pub bytes_transferred: u64,
    pub sync_to_gdrive: bool,
    pub done: bool,
    pub cancelled: bool,
    pub error_message: Option<String>,
}

impl Default for AdbMediaSyncProgressDto {
    fn default() -> Self {
        Self {
            active: false,
            phase: "idle".to_string(),
            serial: String::new(),
            total_matched: 0,
            processed: 0,
            imported: 0,
            already_cached: 0,
            failed: 0,
            bytes_transferred: 0,
            sync_to_gdrive: false,
            done: false,
            cancelled: false,
            error_message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdbToolsInstallProgressDto {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u8,
}

#[derive(Debug, Clone)]
pub(crate) struct AndroidRemoteIndex {
    pub serial: String,
    pub built_at: Instant,
    pub remote_total_files: usize,
    pub remote_photos: usize,
    pub remote_videos: usize,
    pub remote_files: usize,
    pub remote_cache_files: usize,
    pic_by_stem: HashMap<String, Vec<String>>,
    vid_by_stem: HashMap<String, Vec<String>>,
    file_by_name: HashMap<String, Vec<String>>,
    cache_by_key: HashMap<String, String>,
}

impl AndroidRemoteIndex {
    pub(crate) fn is_fresh_for(&self, serial: &str) -> bool {
        self.serial == serial && self.built_at.elapsed() <= ADB_CACHE_TTL
    }

    pub(crate) fn from_remote_paths(
        serial: String,
        media_paths: &[String],
        cache_paths: &[String],
    ) -> Self {
        let mut pic_by_stem: HashMap<String, Vec<String>> = HashMap::new();
        let mut vid_by_stem: HashMap<String, Vec<String>> = HashMap::new();
        let mut file_by_name: HashMap<String, Vec<String>> = HashMap::new();
        let mut cache_by_key: HashMap<String, String> = HashMap::new();
        let mut remote_photos = 0usize;
        let mut remote_videos = 0usize;
        let mut remote_files = 0usize;
        let mut remote_cache_files = 0usize;

        for raw in media_paths {
            let p = raw.trim();
            if p.is_empty() || !p.starts_with(ANDROID_ZALO_ALLOWED_PREFIX) {
                continue;
            }
            let Some(fname) = p.rsplit('/').next() else {
                continue;
            };
            if fname.is_empty() || fname.starts_with('.') {
                continue;
            }
            let lower_name = fname.to_ascii_lowercase();
            let stem = stem_lower(&lower_name);
            if p.contains("/files/zalo/picture/") {
                remote_photos += 1;
                if stem.len() >= 16 {
                    pic_by_stem.entry(stem).or_default().push(p.to_string());
                }
            } else if p.contains("/files/zalo/video/") {
                remote_videos += 1;
                if stem.len() >= 16 && !lower_name.ends_with(".txt") {
                    vid_by_stem.entry(stem).or_default().push(p.to_string());
                }
            } else if p.contains("/files/zalo/file_resource/") {
                remote_files += 1;
                file_by_name
                    .entry(lower_name)
                    .or_default()
                    .push(p.to_string());
            } else if p.contains("/files/zalo/downloads/") {
                remote_files += 1;
                file_by_name
                    .entry(lower_name.clone())
                    .or_default()
                    .push(p.to_string());
                if let Some((_hex, rest)) = parse_android_download_prefixed_filename(&lower_name) {
                    file_by_name.entry(rest).or_default().push(p.to_string());
                }
            }
        }

        for raw in cache_paths {
            let p = raw.trim();
            if p.is_empty() || !p.starts_with(ANDROID_ZALO_ALLOWED_PREFIX) {
                continue;
            }
            let Some(fname) = p.rsplit('/').next() else {
                continue;
            };
            if fname.is_empty() || fname.starts_with('.') || fname == "journal" {
                continue;
            }
            remote_cache_files += 1;
            let key = fname.to_ascii_lowercase();
            cache_by_key.entry(key).or_insert_with(|| p.to_string());
        }

        let remote_total_files = remote_photos + remote_videos + remote_files + remote_cache_files;
        Self {
            serial,
            built_at: Instant::now(),
            remote_total_files,
            remote_photos,
            remote_videos,
            remote_files,
            remote_cache_files,
            pic_by_stem,
            vid_by_stem,
            file_by_name,
            cache_by_key,
        }
    }

    pub(crate) fn match_candidate(
        &self,
        cand: &MediaRelinkCandidate,
        include_photos: bool,
        include_videos: bool,
        include_files: bool,
    ) -> Option<(AdbMediaCategory, String)> {
        let cat = classify_candidate_category(&cand.msg_type)?;
        match cat {
            AdbMediaCategory::Photo | AdbMediaCategory::Thumbnail => {
                if !include_photos {
                    return None;
                }
                let keys = android_candidate_hash_keys(cand);
                let mut preview = None;
                for st in &keys.picture_stems {
                    if let Some(paths) = self.pic_by_stem.get(st) {
                        if let Some(best) = pick_best_photo_path(paths) {
                            if keys.thumbnail_stems.contains(st) || best.contains("/thumb/") {
                                preview = Some(best);
                            } else {
                                return Some((AdbMediaCategory::Photo, best.to_string()));
                            }
                        }
                    }
                }
                // Disk cache entries are previews unless an original is positively identified.
                let path = preview.or_else(|| {
                    keys.cache_b36_keys
                        .iter()
                        .find_map(|k| self.cache_by_key.get(k).map(String::as_str))
                })?;
                Some((AdbMediaCategory::Thumbnail, path.to_owned()))
            }
            AdbMediaCategory::Video => {
                if !include_videos {
                    return None;
                }
                let keys = android_candidate_hash_keys(cand);
                for st in &keys.video_stems {
                    if let Some(paths) = self.vid_by_stem.get(st) {
                        if let Some(best) = pick_best_video_path(paths) {
                            return Some((AdbMediaCategory::Video, best.to_string()));
                        }
                    }
                }
                None
            }
            AdbMediaCategory::File => {
                if !include_files {
                    return None;
                }
                let att_name = cand
                    .attachment_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| {
                        !s.is_empty()
                            && !s.starts_with("teza-")
                            && !s.starts_with("sticker:")
                    })?;
                let lower_att = att_name.to_ascii_lowercase();
                if lower_att.len() < 5 || is_generic_android_filename(&lower_att) {
                    return None;
                }
                let paths = self.file_by_name.get(&lower_att)?;
                let clean_tid = clean_group_id(&cand.thread_id).to_ascii_lowercase();
                if !clean_tid.is_empty() {
                    let grp_seg = format!("/group_{clean_tid}/");
                    let uid_seg = format!("/{clean_tid}/");
                    if let Some(hit) = paths
                        .iter()
                        .find(|p| p.contains(&grp_seg) || p.contains(&uid_seg))
                    {
                        return Some((AdbMediaCategory::File, hit.clone()));
                    }
                }
                if paths.len() == 1 {
                    return Some((AdbMediaCategory::File, paths[0].clone()));
                }
                None
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AdbMediaCategory {
    Photo,
    Thumbnail,
    Video,
    File,
}

#[derive(Debug, Clone)]
pub(crate) struct AdbPullJob {
    pub cand: MediaRelinkCandidate,
    pub category: AdbMediaCategory,
    pub remote_path: String,
    pub cdn_expired: bool,
}

fn classify_candidate_category(msg_type: &str) -> Option<AdbMediaCategory> {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.contains("photo")
        || mt.contains("doodle")
        || mt == "chat.gif"
        || mt == "2"
        || mt == "11"
        || mt == "32"
    {
        Some(AdbMediaCategory::Photo)
    } else if mt.contains("video") || mt == "44" || mt == "18" {
        Some(AdbMediaCategory::Video)
    } else if mt.contains("file") || mt == "46" {
        Some(AdbMediaCategory::File)
    } else {
        None
    }
}

fn pick_best_photo_path(paths: &[String]) -> Option<&str> {
    paths
        .iter()
        .max_by_key(|p| {
            let lower = p.to_ascii_lowercase();
            let is_original = !lower.contains("/thumb/");
            let ext_score = if lower.ends_with(".jpg")
                || lower.ends_with(".jpeg")
                || lower.ends_with(".png")
                || lower.ends_with(".webp")
            {
                30
            } else if lower.ends_with(".jxl") {
                25
            } else {
                10
            };
            let dir_score = if lower.contains("/picture/group/") {
                5
            } else {
                3
            };
            (is_original, ext_score + dir_score)
        })
        .map(String::as_str)
}

fn pick_best_video_path(paths: &[String]) -> Option<&str> {
    paths
        .iter()
        .max_by_key(|p| {
            let lower = p.to_ascii_lowercase();
            let dir_score = if lower.contains("/video/chat_msg/") {
                20
            } else {
                10
            };
            let ext_score = if lower.ends_with(".mp4") { 10 } else { 0 };
            dir_score + ext_score
        })
        .map(String::as_str)
}

fn stem_lower(lower_name: &str) -> String {
    match lower_name.rsplit_once('.') {
        Some((st, ext)) if !st.is_empty() && !ext.is_empty() && ext.len() <= 8 => st.to_string(),
        _ => lower_name.to_string(),
    }
}

fn is_generic_android_filename(lower: &str) -> bool {
    matches!(
        lower,
        "image.jpg"
            | "image.jpeg"
            | "image.png"
            | "photo.jpg"
            | "video.mp4"
            | "voice.aac"
            | "voice.m4a"
            | "file.bin"
            | "document.pdf"
            | "default.jpg"
    )
}

pub fn adb_tools_dir(data_root: &Path) -> PathBuf {
    data_root.join("tools").join("platform-tools")
}

pub fn find_adb_binary(data_root: &Path) -> Option<PathBuf> {
    let managed = adb_tools_dir(data_root).join(ADB_EXE_NAME);
    if managed.is_file() {
        return Some(managed);
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(ADB_EXE_NAME);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    #[cfg(target_os = "windows")]
    {
        let mut candidates = vec![
            PathBuf::from(r"C:\adb\adb.exe"),
            PathBuf::from(r"C:\platform-tools\adb.exe"),
        ];
        if let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
            candidates.push(
                local_app
                    .join("Android")
                    .join("Sdk")
                    .join("platform-tools")
                    .join("adb.exe"),
            );
        }
        if let Some(profile) = std::env::var_os("USERPROFILE").map(PathBuf::from) {
            candidates.push(profile.join("scoop").join("shims").join("adb.exe"));
        }
        for c in candidates {
            if c.is_file() {
                return Some(c);
            }
        }
    }
    None
}

pub async fn install_adb_platform_tools<F>(
    data_root: &Path,
    mut on_progress: F,
) -> Result<PathBuf>
where
    F: FnMut(AdbToolsInstallProgressDto),
{
    let dest_dir = adb_tools_dir(data_root);
    data_dir::ensure_private_dir(&dest_dir)?;

    on_progress(AdbToolsInstallProgressDto {
        stage: "downloading".to_string(),
        downloaded_bytes: 0,
        total_bytes: 0,
        percent: 0,
    });

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(180))
        .build()
        .context("Không khởi tạo được HTTP client tải công cụ ADB")?;

    let resp = client
        .get(PLATFORM_TOOLS_ZIP_URL)
        .send()
        .await
        .context("Không tải được bộ công cụ Android Platform Tools từ Google")?;

    if !resp.status().is_success() {
        bail!(
            "Máy chủ Google trả mã lỗi {} khi tải Android Platform Tools",
            resp.status()
        );
    }

    let total_bytes = resp.content_length().unwrap_or(0);
    if total_bytes > ADB_PLATFORM_TOOLS_MAX_ZIP_BYTES {
        bail!("Gói công cụ ADB vượt kích thước cho phép");
    }

    let mut zip_bytes = Vec::with_capacity(
        usize::try_from(total_bytes)
            .unwrap_or(8 * 1024 * 1024)
            .min(16 * 1024 * 1024),
    );
    let mut stream = resp.bytes_stream();
    let mut last_emit = Instant::now();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.context("Lỗi tải luồng dữ liệu Android Platform Tools")?;
        if (zip_bytes.len() as u64).saturating_add(chunk.len() as u64)
            > ADB_PLATFORM_TOOLS_MAX_ZIP_BYTES
        {
            bail!("Gói công cụ ADB vượt kích thước cho phép");
        }
        zip_bytes.extend_from_slice(&chunk);
        if last_emit.elapsed() >= Duration::from_millis(120) {
            last_emit = Instant::now();
            let dl = zip_bytes.len() as u64;
            let pct = dl
                .saturating_mul(100)
                .checked_div(total_bytes)
                .map(|v| v.min(95) as u8)
                .unwrap_or(0);
            on_progress(AdbToolsInstallProgressDto {
                stage: "downloading".to_string(),
                downloaded_bytes: dl,
                total_bytes,
                percent: pct,
            });
        }
    }

    on_progress(AdbToolsInstallProgressDto {
        stage: "extracting".to_string(),
        downloaded_bytes: zip_bytes.len() as u64,
        total_bytes: total_bytes.max(zip_bytes.len() as u64),
        percent: 96,
    });

    let dest_owned = dest_dir.clone();
    let adb_path = tokio::task::spawn_blocking(move || extract_adb_from_zip(&zip_bytes, &dest_owned))
        .await
        .context("Tác vụ giải nén ADB bị hủy")??;

    on_progress(AdbToolsInstallProgressDto {
        stage: "done".to_string(),
        downloaded_bytes: total_bytes,
        total_bytes,
        percent: 100,
    });

    Ok(adb_path)
}

fn extract_adb_from_zip(zip_bytes: &[u8], dest_dir: &Path) -> Result<PathBuf> {
    let cursor = std::io::Cursor::new(zip_bytes);
    let mut archive = zip::ZipArchive::new(cursor).context("Gói ZIP Android Platform Tools không hợp lệ")?;

    #[cfg(target_os = "windows")]
    const ALLOWED_FILES: &[&str] = &[
        "adb.exe",
        "AdbWinApi.dll",
        "AdbWinUsbApi.dll",
        "libwinpthread-1.dll",
    ];
    #[cfg(not(target_os = "windows"))]
    const ALLOWED_FILES: &[&str] = &["adb"];

    let mut extracted_adb = false;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i)?;
        if entry.is_dir() {
            continue;
        }
        let Ok(name_cow) = entry.name() else {
            continue;
        };
        let raw_name = name_cow.replace('\\', "/");
        if raw_name.contains("..") || raw_name.starts_with('/') {
            continue;
        }
        let Some(stripped) = raw_name.strip_prefix("platform-tools/") else {
            continue;
        };
        if stripped.contains('/') {
            continue;
        }
        let Some(&canonical_name) = ALLOWED_FILES
            .iter()
            .find(|&&a| a.eq_ignore_ascii_case(stripped))
        else {
            continue;
        };
        let mut buf = Vec::new();
        entry
            .by_ref()
            .take(32 * 1024 * 1024)
            .read_to_end(&mut buf)?;
        let target = dest_dir.join(canonical_name);
        let tmp = dest_dir.join(format!("{canonical_name}.tmp"));
        std::fs::write(&tmp, &buf)?;
        #[cfg(unix)]
        if canonical_name == "adb" {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o755));
        }
        if target.exists() {
            let _ = std::fs::remove_file(&target);
        }
        std::fs::rename(&tmp, &target)?;
        if canonical_name.eq_ignore_ascii_case(ADB_EXE_NAME) {
            extracted_adb = true;
        }
    }

    if !extracted_adb {
        bail!("Không tìm thấy tệp {ADB_EXE_NAME} trong gói Android Platform Tools");
    }
    Ok(dest_dir.join(ADB_EXE_NAME))
}

async fn send_adb_cmd(stream: &mut TcpStream, cmd: &str) -> Result<()> {
    let bytes = cmd.as_bytes();
    if bytes.len() > 0xFFFF {
        bail!("Lệnh ADB vượt giới hạn độ dài");
    }
    let header = format!("{:04x}", bytes.len());
    stream.write_all(header.as_bytes()).await?;
    stream.write_all(bytes).await?;

    let mut status = [0u8; 4];
    stream.read_exact(&mut status).await?;
    if &status == b"OKAY" {
        return Ok(());
    }
    if &status == b"FAIL" {
        let mut len_hex = [0u8; 4];
        stream.read_exact(&mut len_hex).await?;
        let len_str = std::str::from_utf8(&len_hex).unwrap_or("0000");
        let msg_len = usize::from_str_radix(len_str, 16).unwrap_or(0).min(4096);
        let mut msg = vec![0u8; msg_len];
        if msg_len > 0 {
            stream.read_exact(&mut msg).await?;
        }
        let err_text = String::from_utf8_lossy(&msg).trim().to_string();
        bail!("ADB từ chối lệnh: {err_text}");
    }
    bail!("Phản hồi giao thức ADB không hợp lệ");
}

async fn adb_host_query(cmd: &str) -> Result<String> {
    let mut stream = tokio::time::timeout(ADB_CONNECT_TIMEOUT, TcpStream::connect(ADB_HOST_ADDR))
        .await
        .context("Quá thời gian kết nối ADB server")?
        .context("Không kết nối được ADB server tại 127.0.0.1:5037")?;
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, cmd))
        .await
        .context("Quá thời gian gửi lệnh tới ADB server")??;
    let mut len_hex = [0u8; 4];
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, stream.read_exact(&mut len_hex))
        .await
        .context("Quá thời gian đọc độ dài phản hồi ADB")??;
    let len_str = std::str::from_utf8(&len_hex).unwrap_or("0000");
    let len = usize::from_str_radix(len_str, 16).unwrap_or(0).min(4 * 1024 * 1024);
    let mut buf = vec![0u8; len];
    if len > 0 {
        tokio::time::timeout(ADB_CONNECT_TIMEOUT, stream.read_exact(&mut buf))
            .await
            .context("Quá thời gian đọc dữ liệu phản hồi ADB")??;
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn is_adb_server_alive() -> bool {
    adb_host_query("host:version").await.is_ok()
}

pub async fn ensure_adb_server_running(data_root: &Path) -> Result<Option<PathBuf>> {
    let found_bin = find_adb_binary(data_root);
    if is_adb_server_alive().await {
        return Ok(found_bin);
    }
    let Some(adb_bin) = found_bin.clone() else {
        return Ok(None);
    };
    let bin_for_spawn = adb_bin.clone();
    let started = tokio::time::timeout(
        Duration::from_secs(12),
        tokio::task::spawn_blocking(move || -> Result<()> {
            let mut cmd = std::process::Command::new(&bin_for_spawn);
            cmd.arg("start-server")
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::piped());
            #[cfg(target_os = "windows")]
            {
                use std::os::windows::process::CommandExt;
                cmd.creation_flags(0x0800_0000);
            }
            let out = cmd.output().context("Không khởi chạy được adb start-server")?;
            if !out.status.success() {
                let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
                bail!("Không khởi động được ADB server: {err}");
            }
            Ok(())
        }),
    )
    .await
    .context("Quá thời gian khởi động ADB server")?
    .context("Tác vụ khởi động ADB server bị hủy")?;
    started?;
    Ok(Some(adb_bin))
}

pub fn parse_adb_devices_l(raw: &str) -> Vec<AdbDeviceDto> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(serial) = parts.next() else {
            continue;
        };
        let Some(state) = parts.next() else {
            continue;
        };
        let mut model = String::new();
        let mut product = String::new();
        for tok in parts {
            if let Some(v) = tok.strip_prefix("model:") {
                model = v.replace('_', " ");
            } else if let Some(v) = tok.strip_prefix("product:") {
                product = v.to_string();
            }
        }
        out.push(AdbDeviceDto {
            serial: serial.to_string(),
            state: state.to_string(),
            brand: String::new(),
            model,
            product,
            android_version: String::new(),
            sdk_int: 0,
            is_wireless: serial.contains(':'),
            zalo_accessible: false,
        });
    }
    out
}

async fn adb_shell_read_to_end(serial: &str, shell_cmd: &str) -> Result<String> {
    let mut stream = tokio::time::timeout(ADB_CONNECT_TIMEOUT, TcpStream::connect(ADB_HOST_ADDR))
        .await
        .context("Quá thời gian kết nối ADB server")?
        .context("Không kết nối được ADB server")?;
    let transport = format!("host:transport:{serial}");
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, &transport))
        .await
        .context("Quá thời gian chọn thiết bị ADB")??;
    let service = format!("shell:{shell_cmd}");
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, &service))
        .await
        .context("Quá thời gian gửi lệnh shell ADB")??;
    let mut buf = Vec::new();
    tokio::time::timeout(ADB_SHELL_TIMEOUT, stream.read_to_end(&mut buf))
        .await
        .context("Quá thời gian chờ phản hồi từ điện thoại Android")??;
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

async fn probe_device_details(dev: &mut AdbDeviceDto) {
    if dev.state != "device" {
        return;
    }
    let cmd = "echo b=$(getprop ro.product.brand);echo m=$(getprop ro.product.model);echo r=$(getprop ro.build.version.release);echo s=$(getprop ro.build.version.sdk);[ -r /sdcard/Android/data/com.zing.zalo/files/zalo/picture ] && echo z=1 || echo z=0";
    let Ok(out) = adb_shell_read_to_end(&dev.serial, cmd).await else {
        return;
    };
    for line in out.lines() {
        let l = line.trim();
        if let Some(v) = l.strip_prefix("b=") {
            if !v.is_empty() {
                dev.brand = v.to_string();
            }
        } else if let Some(v) = l.strip_prefix("m=") {
            if !v.is_empty() {
                dev.model = v.to_string();
            }
        } else if let Some(v) = l.strip_prefix("r=") {
            dev.android_version = v.to_string();
        } else if let Some(v) = l.strip_prefix("s=") {
            dev.sdk_int = v.parse::<u32>().unwrap_or(0);
        } else if let Some(v) = l.strip_prefix("z=") {
            dev.zalo_accessible = v == "1";
        }
    }
}

pub async fn inspect_adb_environment(data_root: &Path) -> AdbEnvStatusDto {
    let bin = match ensure_adb_server_running(data_root).await {
        Ok(b) => b,
        Err(e) => {
            return AdbEnvStatusDto {
                adb_available: find_adb_binary(data_root).is_some(),
                adb_path: find_adb_binary(data_root).map(|p| p.to_string_lossy().into_owned()),
                server_running: false,
                devices: Vec::new(),
                error_message: Some(e.to_string()),
            };
        }
    };
    let alive = is_adb_server_alive().await;
    if !alive {
        return AdbEnvStatusDto {
            adb_available: bin.is_some(),
            adb_path: bin.map(|p| p.to_string_lossy().into_owned()),
            server_running: false,
            devices: Vec::new(),
            error_message: None,
        };
    }
    match adb_host_query("host:devices-l").await {
        Ok(raw) => {
            let mut devices = parse_adb_devices_l(&raw);
            for dev in &mut devices {
                probe_device_details(dev).await;
            }
            AdbEnvStatusDto {
                adb_available: bin.is_some() || alive,
                adb_path: bin.map(|p| p.to_string_lossy().into_owned()),
                server_running: true,
                devices,
                error_message: None,
            }
        }
        Err(e) => AdbEnvStatusDto {
            adb_available: bin.is_some() || alive,
            adb_path: bin.map(|p| p.to_string_lossy().into_owned()),
            server_running: alive,
            devices: Vec::new(),
            error_message: Some(e.to_string()),
        },
    }
}

const ADB_MAX_CONSECUTIVE_TRANSPORT_ERRORS: usize = 16;
const ADB_MAX_FAILURE_LOGS: usize = 20;

fn is_disk_full_error(err: &anyhow::Error) -> bool {
    for cause in err.chain() {
        if let Some(io_err) = cause.downcast_ref::<std::io::Error>() {
            if io_err.kind() == std::io::ErrorKind::StorageFull
                || matches!(io_err.raw_os_error(), Some(28) | Some(112))
            {
                return true;
            }
        }
    }
    let msg = err.to_string().to_ascii_lowercase();
    msg.contains("os error 112")
        || msg.contains("no space left on device")
        || msg.contains("there is not enough space on the disk")
        || msg.contains("disk full")
        || msg.contains("database or disk is full")
}

pub(crate) async fn scan_remote_android_index(serial: &str) -> Result<AndroidRemoteIndex> {
    let media_cmd = "find /sdcard/Android/data/com.zing.zalo/files/zalo/picture /sdcard/Android/data/com.zing.zalo/files/zalo/video /sdcard/Android/data/com.zing.zalo/files/zalo/file_resource /sdcard/Android/data/com.zing.zalo/files/zalo/downloads -type f -size +0c 2>/dev/null";
    let cache_cmd = "find /sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg /sdcard/Android/data/com.zing.zalo/cache/zalo/img_manager/diskcache -type f -size +0c 2>/dev/null";

    let (media_raw, cache_raw) = tokio::join!(
        adb_shell_read_to_end(serial, media_cmd),
        adb_shell_read_to_end(serial, cache_cmd),
    );
    let mut media_text = media_raw.context("Không quét được thư mục ảnh/video Zalo trên điện thoại")?;
    let mut cache_text = cache_raw.unwrap_or_default();

    if media_text.trim().is_empty() && cache_text.trim().is_empty() {
        let fallback_media_cmd = "find /sdcard/Android/data/com.zing.zalo/files/zalo/picture /sdcard/Android/data/com.zing.zalo/files/zalo/video /sdcard/Android/data/com.zing.zalo/files/zalo/file_resource /sdcard/Android/data/com.zing.zalo/files/zalo/downloads -type f 2>/dev/null";
        let fallback_cache_cmd = "find /sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg /sdcard/Android/data/com.zing.zalo/cache/zalo/img_manager/diskcache -type f 2>/dev/null";
        let (fb_media, fb_cache) = tokio::join!(
            adb_shell_read_to_end(serial, fallback_media_cmd),
            adb_shell_read_to_end(serial, fallback_cache_cmd),
        );
        if let Ok(m) = fb_media {
            media_text = m;
        }
        if let Ok(c) = fb_cache {
            cache_text = c;
        }
    }

    let media_paths: Vec<String> = media_text
        .lines()
        .map(|l| l.trim().trim_end_matches('\r').to_string())
        .filter(|l| !l.is_empty())
        .collect();
    let cache_paths: Vec<String> = cache_text
        .lines()
        .map(|l| l.trim().trim_end_matches('\r').to_string())
        .filter(|l| !l.is_empty())
        .collect();

    Ok(AndroidRemoteIndex::from_remote_paths(
        serial.to_string(),
        &media_paths,
        &cache_paths,
    ))
}

pub(crate) struct AdbMatchPlan {
    pub jobs: Vec<AdbPullJob>,
    pub matched_photos: usize,
    pub matched_thumbnails: usize,
    pub missing_photos: usize,
    pub matched_videos: usize,
    pub matched_files: usize,
    pub already_cached: usize,
    pub estimated_vault_mb: u64,
    pub top_threads: Vec<AdbThreadMatchCountDto>,
}

pub(crate) fn adb_pull_concurrency_for_serial(serial: &str) -> usize {
    if serial.contains(':') {
        ADB_PULL_CONCURRENCY_WIFI
    } else {
        ADB_PULL_CONCURRENCY_USB
    }
}

pub(crate) fn adb_scope_min_ts_ms(scope_days: Option<u32>, now_ms: i64) -> Option<i64> {
    scope_days
        .filter(|&d| d > 0)
        .map(|d| now_ms.saturating_sub(i64::from(d) * 86_400_000))
}

pub(crate) struct AdbMatchPlanBuilder<'a> {
    index: &'a AndroidRemoteIndex,
    local_url_map: &'a HashMap<String, zalo_core::store::MediaObjectRecord>,
    local_thumb_msg_map: &'a HashMap<(String, String), (String, String)>,
    vault: &'a MediaVault,
    thread_titles: &'a HashMap<String, String>,
    min_ts_ms: Option<i64>,
    clean_thread_filter: Option<String>,
    include_photos: bool,
    include_videos: bool,
    include_files: bool,
    now_ms: i64,
    blob_exists_cache: HashMap<String, bool>,
    jobs: Vec<AdbPullJob>,
    matched_photos: usize,
    matched_thumbnails: usize,
    missing_photos: usize,
    matched_videos: usize,
    matched_files: usize,
    already_cached: usize,
    by_thread: HashMap<String, (usize, usize, usize)>,
}

impl<'a> AdbMatchPlanBuilder<'a> {
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn new(
        index: &'a AndroidRemoteIndex,
        local_url_map: &'a HashMap<String, zalo_core::store::MediaObjectRecord>,
        local_thumb_msg_map: &'a HashMap<(String, String), (String, String)>,
        vault: &'a MediaVault,
        thread_titles: &'a HashMap<String, String>,
        scope_days: Option<u32>,
        thread_filter: Option<&str>,
        include_photos: bool,
        include_videos: bool,
        include_files: bool,
        now_ms: i64,
    ) -> Self {
        let min_ts_ms = adb_scope_min_ts_ms(scope_days, now_ms);
        let clean_thread_filter = thread_filter
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| s.to_string());
        Self {
            index,
            local_url_map,
            local_thumb_msg_map,
            vault,
            thread_titles,
            min_ts_ms,
            clean_thread_filter,
            include_photos,
            include_videos,
            include_files,
            now_ms,
            blob_exists_cache: HashMap::new(),
            jobs: Vec::new(),
            matched_photos: 0,
            matched_thumbnails: 0,
            missing_photos: 0,
            matched_videos: 0,
            matched_files: 0,
            already_cached: 0,
            by_thread: HashMap::new(),
        }
    }

    fn is_cached_locally(&mut self, url: &str, allow_thumbnail: bool) -> bool {
        let h = MediaVault::sha256_url(url);
        let Some(obj) = self.local_url_map.get(&h) else {
            return false;
        };
        if !allow_thumbnail && obj.kind == "thumb" {
            return false;
        }
        let Some(rel) = obj.local_rel_path.as_deref() else {
            return false;
        };
        let vault = self.vault;
        *self
            .blob_exists_cache
            .entry(obj.sha256.clone())
            .or_insert_with(|| vault.resolve_blob_path(rel).is_ok_and(|p| p.exists()))
    }

    fn is_thumb_cached_for_msg(&mut self, thread_id: &str, msg_id: &str) -> bool {
        let Some((sha256, rel)) = self
            .local_thumb_msg_map
            .get(&(thread_id.to_string(), msg_id.to_string()))
        else {
            return false;
        };
        let vault = self.vault;
        *self
            .blob_exists_cache
            .entry(sha256.clone())
            .or_insert_with(|| vault.resolve_blob_path(rel).is_ok_and(|p| p.exists()))
    }

    pub(crate) fn push_candidate(&mut self, cand: MediaRelinkCandidate) {
        if let Some(ref tf) = self.clean_thread_filter {
            if cand.thread_id != *tf {
                return;
            }
        }
        if let Some(min_ts) = self.min_ts_ms {
            if cand.ts > 0 && cand.ts < min_ts {
                return;
            }
        }
        let url = cand.attachment_url.trim();
        if url.is_empty() {
            return;
        }
        if self.is_cached_locally(url, false) {
            self.already_cached += 1;
            return;
        }
        if let Some((cat, remote_path)) = self.index.match_candidate(
            &cand,
            self.include_photos,
            self.include_videos,
            self.include_files,
        ) {
            if cat == AdbMediaCategory::Thumbnail
                && (cand
                    .thumb_url
                    .as_deref()
                    .is_some_and(|thumb| self.is_cached_locally(thumb.trim(), true))
                    || self.is_thumb_cached_for_msg(&cand.thread_id, &cand.msg_id))
            {
                self.already_cached += 1;
                return;
            }
            let entry = self
                .by_thread
                .entry(cand.thread_id.clone())
                .or_insert((0, 0, 0));
            match cat {
                AdbMediaCategory::Thumbnail => {
                    self.matched_thumbnails += 1;
                    entry.0 += 1;
                }
                AdbMediaCategory::Photo => {
                    self.matched_photos += 1;
                    entry.0 += 1;
                }
                AdbMediaCategory::Video => {
                    self.matched_videos += 1;
                    entry.1 += 1;
                }
                AdbMediaCategory::File => {
                    self.matched_files += 1;
                    entry.2 += 1;
                }
            }
            let cdn_expired =
                cand.ts > 0 && self.now_ms.saturating_sub(cand.ts) >= ZALO_CDN_LIKELY_EXPIRED_AGE_MS;
            self.jobs.push(AdbPullJob {
                cand,
                category: cat,
                remote_path,
                cdn_expired,
            });
        } else if self.include_photos
            && classify_candidate_category(&cand.msg_type) == Some(AdbMediaCategory::Photo)
        {
            self.missing_photos += 1;
        }
    }

    pub(crate) fn finish(self) -> AdbMatchPlan {
        let est_kb = (self.matched_photos as u64)
            .saturating_mul(135)
            .saturating_add((self.matched_thumbnails as u64).saturating_mul(32))
            .saturating_add((self.matched_videos as u64).saturating_mul(2_600))
            .saturating_add((self.matched_files as u64).saturating_mul(1_500));
        let estimated_vault_mb = if est_kb == 0 {
            0
        } else {
            est_kb.div_ceil(1024)
        };

        let mut top_threads: Vec<AdbThreadMatchCountDto> = self
            .by_thread
            .into_iter()
            .map(|(tid, (p, v, f))| {
                let title = self
                    .thread_titles
                    .get(&tid)
                    .filter(|t| !t.trim().is_empty())
                    .cloned()
                    .unwrap_or_else(|| tid.clone());
                AdbThreadMatchCountDto {
                    thread_id: tid,
                    thread_title: title,
                    photo_count: p,
                    video_count: v,
                    file_count: f,
                    total_count: p + v + f,
                }
            })
            .collect();
        top_threads.sort_by_key(|a| std::cmp::Reverse(a.total_count));
        top_threads.truncate(20);

        AdbMatchPlan {
            jobs: self.jobs,
            matched_photos: self.matched_photos,
            matched_thumbnails: self.matched_thumbnails,
            missing_photos: self.missing_photos,
            matched_videos: self.matched_videos,
            matched_files: self.matched_files,
            already_cached: self.already_cached,
            estimated_vault_mb,
            top_threads,
        }
    }
}

#[cfg(test)]
#[allow(clippy::too_many_arguments)]
pub(crate) fn build_adb_match_plan(
    index: &AndroidRemoteIndex,
    candidates: Vec<MediaRelinkCandidate>,
    local_url_map: &HashMap<String, zalo_core::store::MediaObjectRecord>,
    local_thumb_msg_map: &HashMap<(String, String), (String, String)>,
    vault: &MediaVault,
    thread_titles: &HashMap<String, String>,
    scope_days: Option<u32>,
    thread_filter: Option<&str>,
    include_photos: bool,
    include_videos: bool,
    include_files: bool,
    now_ms: i64,
) -> AdbMatchPlan {
    let mut builder = AdbMatchPlanBuilder::new(
        index,
        local_url_map,
        local_thumb_msg_map,
        vault,
        thread_titles,
        scope_days,
        thread_filter,
        include_photos,
        include_videos,
        include_files,
        now_ms,
    );
    for cand in candidates {
        builder.push_candidate(cand);
    }
    builder.finish()
}

pub(crate) struct AdbSyncStream {
    stream: TcpStream,
}

impl AdbSyncStream {
    pub(crate) async fn connect(serial: &str) -> Result<Self> {
        let mut stream =
            tokio::time::timeout(ADB_CONNECT_TIMEOUT, TcpStream::connect(ADB_HOST_ADDR))
                .await
                .context("Quá thời gian kết nối ADB server")?
                .context("Không kết nối được ADB server")?;
        let _ = stream.set_nodelay(true);
        let transport = format!("host:transport:{serial}");
        tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, &transport))
            .await
            .context("Quá thời gian mở kết nối tới thiết bị ADB")??;
        tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, "sync:"))
            .await
            .context("Quá thời gian mở kênh truyền tệp ADB sync")??;
        Ok(Self { stream })
    }

    pub(crate) async fn recv_bytes(&mut self, remote_path: &str, max_bytes: u64) -> Result<Vec<u8>> {
        if !remote_path.starts_with(ANDROID_ZALO_ALLOWED_PREFIX) || remote_path.contains("..") {
            bail!("Đường dẫn tệp trên điện thoại nằm ngoài phạm vi Zalo cho phép");
        }
        let path_bytes = remote_path.as_bytes();
        let mut req = Vec::with_capacity(8 + path_bytes.len());
        req.extend_from_slice(b"RECV");
        req.extend_from_slice(&(path_bytes.len() as u32).to_le_bytes());
        req.extend_from_slice(path_bytes);

        tokio::time::timeout(ADB_RECV_TIMEOUT, self.stream.write_all(&req))
            .await
            .context("Quá thời gian gửi yêu cầu tải tệp qua ADB")??;

        let mut out = Vec::new();
        let mut hdr = [0u8; 8];
        loop {
            tokio::time::timeout(ADB_RECV_TIMEOUT, self.stream.read_exact(&mut hdr))
                .await
                .context("Quá thời gian đọc khung dữ liệu ADB")??;
            let tag = &hdr[0..4];
            let len = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
            if tag == b"DATA" {
                if (out.len() as u64).saturating_add(len as u64) > max_bytes {
                    bail!("Tệp vượt quá giới hạn kích thước cho phép");
                }
                let start = out.len();
                out.resize(start + len, 0);
                tokio::time::timeout(ADB_RECV_TIMEOUT, self.stream.read_exact(&mut out[start..]))
                    .await
                    .context("Quá thời gian đọc nội dung tệp qua ADB")??;
            } else if tag == b"DONE" {
                return Ok(out);
            } else if tag == b"FAIL" {
                let mut err_buf = vec![0u8; len.min(4096)];
                if !err_buf.is_empty() {
                    let _ = tokio::time::timeout(
                        ADB_CONNECT_TIMEOUT,
                        self.stream.read_exact(&mut err_buf),
                    )
                    .await;
                }
                let msg = String::from_utf8_lossy(&err_buf).trim().to_string();
                bail!("Không đọc được tệp trên điện thoại: {msg}");
            } else {
                bail!("Khung dữ liệu ADB sync không hợp lệ");
            }
        }
    }

    pub(crate) async fn quit(mut self) {
        let _ = self.stream.write_all(b"QUIT\0\0\0\0").await;
    }
}

const ADB_DB_BATCH_SIZE: usize = 64;
const ADB_DB_BATCH_FLUSH_INTERVAL: Duration = Duration::from_millis(400);
const ADB_TAR_BLOCK_SIZE: usize = 512;
const ADB_TAR_STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(90);
const ADB_TAR_MAX_META_BYTES: usize = 1024 * 1024;
const ADB_ALLOWED_TAR_SUBDIRS: &[&str] = &[
    "files/zalo/picture",
    "files/zalo/video",
    "files/zalo/file_resource",
    "files/zalo/downloads",
    "cache/zalo/cacheimg",
    "cache/zalo/img_manager/diskcache",
];

struct PendingBatchCommit {
    item: BulkMediaCommitItem,
    raw_len: u64,
}

fn sanitize_serial_dir_name(serial: &str) -> String {
    let cleaned: String = serial
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "device".to_string()
    } else {
        cleaned
    }
}

fn adb_staging_dir_for_vault(vault_dir: &Path, serial: &str) -> PathBuf {
    let parent = vault_dir.parent().unwrap_or(vault_dir);
    parent.join(format!(".adb_staging_{}", sanitize_serial_dir_name(serial)))
}

fn normalize_tar_rel_path(raw: &str) -> Option<String> {
    let mut s = raw.trim().trim_end_matches('\0').replace('\\', "/");
    while let Some(rest) = s.strip_prefix("./") {
        s = rest.to_string();
    }
    let s = s.trim_start_matches('/').trim_end_matches('/');
    if s.is_empty() || s.contains('\0') || s.contains(':') {
        return None;
    }
    for part in s.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            return None;
        }
    }
    Some(s.to_string())
}

fn parse_tar_octal_or_base256(field: &[u8]) -> Option<u64> {
    if field.is_empty() {
        return None;
    }
    if field[0] & 0x80 != 0 {
        if field[0] & 0x40 != 0 {
            return None;
        }
        let mut val: u64 = u64::from(field[0] & 0x3F);
        for &b in &field[1..] {
            val = val.checked_mul(256)?.checked_add(u64::from(b))?;
        }
        return Some(val);
    }
    let text = std::str::from_utf8(field)
        .ok()?
        .trim_matches(|c: char| c == '\0' || c == ' ');
    if text.is_empty() {
        return Some(0);
    }
    u64::from_str_radix(text, 8).ok()
}

fn verify_tar_header_checksum(hdr: &[u8; ADB_TAR_BLOCK_SIZE]) -> bool {
    let Some(expected) = parse_tar_octal_or_base256(&hdr[148..156]) else {
        return false;
    };
    let mut sum: u64 = 0;
    for (idx, &b) in hdr.iter().enumerate() {
        if (148..156).contains(&idx) {
            sum += 0x20;
        } else {
            sum += u64::from(b);
        }
    }
    sum == expected
}

fn extract_c_str(field: &[u8]) -> String {
    let end = field.iter().position(|&b| b == 0).unwrap_or(field.len());
    String::from_utf8_lossy(&field[..end]).into_owned()
}

fn parse_pax_path(data: &[u8]) -> Option<String> {
    let mut pos = 0usize;
    let mut path_val: Option<String> = None;
    while pos < data.len() {
        let rem = &data[pos..];
        let Some(sp_off) = rem.iter().position(|&b| b == b' ') else {
            break;
        };
        let len_str = std::str::from_utf8(&rem[..sp_off]).ok()?;
        let rec_len = len_str.trim().parse::<usize>().ok()?;
        if rec_len <= sp_off + 1 || pos.saturating_add(rec_len) > data.len() {
            break;
        }
        let rec = &rem[sp_off + 1..rec_len];
        let rec = rec.strip_suffix(b"\n").unwrap_or(rec);
        if let Some(val) = rec.strip_prefix(b"path=") {
            path_val = Some(String::from_utf8_lossy(val).into_owned());
        }
        pos += rec_len;
    }
    path_val
}

fn select_tar_subdirs_for_rel_paths(needed_rel_paths: &HashSet<String>) -> Vec<&'static str> {
    ADB_ALLOWED_TAR_SUBDIRS
        .iter()
        .copied()
        .filter(|dir| {
            let prefix = format!("{dir}/");
            needed_rel_paths.iter().any(|p| p.starts_with(&prefix))
        })
        .collect()
}

async fn discard_exact_bytes<R: AsyncReadExt + Unpin>(
    reader: &mut R,
    mut remaining: u64,
    cancel_flag: &AtomicBool,
    valid_fn: &(dyn Fn() -> bool + Send + Sync),
) -> Result<()> {
    let mut sink = [0u8; 32 * 1024];
    while remaining > 0 {
        if cancel_flag.load(Ordering::Acquire) || !valid_fn() {
            bail!("CANCELLED");
        }
        let chunk = (remaining as usize).min(sink.len());
        let n = tokio::time::timeout(ADB_TAR_STREAM_IDLE_TIMEOUT, reader.read(&mut sink[..chunk]))
            .await
            .context("Quá thời gian đọc luồng tar từ điện thoại")?
            .context("Lỗi đọc luồng tar từ điện thoại")?;
        if n == 0 {
            bail!("Luồng tar từ điện thoại kết thúc sớm");
        }
        remaining -= n as u64;
    }
    Ok(())
}

struct StagingDirGuard {
    dir: Option<PathBuf>,
}

impl StagingDirGuard {
    fn new(dir: PathBuf) -> Self {
        Self { dir: Some(dir) }
    }

    async fn cleanup_async(&mut self) {
        if let Some(dir) = self.dir.take() {
            let _ = tokio::task::spawn_blocking(move || {
                let _ = std::fs::remove_dir_all(dir);
            })
            .await;
        }
    }
}

impl Drop for StagingDirGuard {
    fn drop(&mut self) {
        if let Some(dir) = self.dir.take() {
            let _ = std::thread::Builder::new()
                .name("adb-stage-cleanup".into())
                .spawn(move || {
                    for attempt in 0..5 {
                        if std::fs::remove_dir_all(&dir).is_ok() || !dir.exists() {
                            break;
                        }
                        if attempt < 4 {
                            std::thread::sleep(Duration::from_millis(150 * (attempt + 1) as u64));
                        }
                    }
                });
        }
    }
}

fn flat_staged_file_path(staging_dir: &Path, seq: usize) -> PathBuf {
    let bucket = format!("{:02x}", seq & 0xFF);
    staging_dir.join(bucket).join(format!("{seq:08}.bin"))
}

async fn extract_tar_stream_to_staging<R, F>(
    reader: &mut R,
    staging_dir: &Path,
    needed_rel_paths: &HashSet<String>,
    cancel_flag: &AtomicBool,
    valid_fn: &(dyn Fn() -> bool + Send + Sync),
    mut on_entry: F,
) -> Result<(HashMap<String, PathBuf>, u64)>
where
    R: AsyncReadExt + Unpin,
    F: FnMut(usize, u64),
{
    let mut hdr = [0u8; ADB_TAR_BLOCK_SIZE];
    let mut pending_gnu_long_name: Option<String> = None;
    let mut pending_pax_path: Option<String> = None;
    let mut extracted_map: HashMap<String, PathBuf> = HashMap::new();
    let mut extracted_bytes = 0u64;
    let mut copy_buf = vec![0u8; 64 * 1024];
    let mut zero_blocks = 0u8;
    let mut seq = 0usize;

    loop {
        if cancel_flag.load(Ordering::Acquire) || !valid_fn() {
            bail!("CANCELLED");
        }
        let mut read_pos = 0usize;
        while read_pos < ADB_TAR_BLOCK_SIZE {
            let n = tokio::time::timeout(
                ADB_TAR_STREAM_IDLE_TIMEOUT,
                reader.read(&mut hdr[read_pos..]),
            )
            .await
            .context("Quá thời gian đọc tiêu đề tar từ điện thoại")?
            .context("Lỗi đọc tiêu đề tar từ điện thoại")?;
            if n == 0 {
                if read_pos == 0
                    && (zero_blocks >= 1
                        || (!needed_rel_paths.is_empty()
                            && extracted_map.len() >= needed_rel_paths.len()))
                {
                    return Ok((extracted_map, extracted_bytes));
                }
                bail!("Luồng tar từ điện thoại bị cắt ngang trước khi hoàn tất");
            }
            read_pos += n;
        }

        if hdr.iter().all(|&b| b == 0) {
            zero_blocks = zero_blocks.saturating_add(1);
            if zero_blocks >= 2 {
                return Ok((extracted_map, extracted_bytes));
            }
            continue;
        }
        zero_blocks = 0;

        if !verify_tar_header_checksum(&hdr) {
            bail!("Tiêu đề tar từ điện thoại không hợp lệ");
        }

        let size = parse_tar_octal_or_base256(&hdr[124..136])
            .ok_or_else(|| anyhow!("Kích thước tệp tar không hợp lệ"))?;
        let pad = (ADB_TAR_BLOCK_SIZE as u64 - (size % ADB_TAR_BLOCK_SIZE as u64))
            % ADB_TAR_BLOCK_SIZE as u64;
        let typeflag = hdr[156];

        if typeflag == b'L' || typeflag == b'x' {
            if size > ADB_TAR_MAX_META_BYTES as u64 {
                bail!("Siêu dữ liệu tar vượt giới hạn cho phép");
            }
            let mut meta = vec![0u8; size as usize];
            if !meta.is_empty() {
                tokio::time::timeout(ADB_TAR_STREAM_IDLE_TIMEOUT, reader.read_exact(&mut meta))
                    .await
                    .context("Quá thời gian đọc tên tệp mở rộng tar")?
                    .context("Lỗi đọc tên tệp mở rộng tar")?;
            }
            if pad > 0 {
                discard_exact_bytes(reader, pad, cancel_flag, valid_fn).await?;
            }
            if typeflag == b'L' {
                pending_gnu_long_name = Some(extract_c_str(&meta));
            } else if let Some(p) = parse_pax_path(&meta) {
                pending_pax_path = Some(p);
            }
            continue;
        }

        if typeflag == b'K' || typeflag == b'g' {
            discard_exact_bytes(reader, size.saturating_add(pad), cancel_flag, valid_fn).await?;
            continue;
        }

        let raw_name = if let Some(p) = pending_pax_path.take() {
            let _ = pending_gnu_long_name.take();
            p
        } else if let Some(p) = pending_gnu_long_name.take() {
            p
        } else {
            let name = extract_c_str(&hdr[0..100]);
            let magic = &hdr[257..263];
            let prefix = if magic == b"ustar\0" || magic == b"ustar " {
                extract_c_str(&hdr[345..500])
            } else {
                String::new()
            };
            if prefix.is_empty() {
                name
            } else {
                format!("{prefix}/{name}")
            }
        };

        let is_regular = typeflag == b'0' || typeflag == 0;
        let normalized = if is_regular && size > 0 && size <= ADB_MAX_MEDIA_PULL_BYTES {
            normalize_tar_rel_path(&raw_name)
        } else {
            None
        };

        let should_extract = normalized
            .as_deref()
            .is_some_and(|rel| needed_rel_paths.contains(rel));

        if !should_extract {
            discard_exact_bytes(reader, size.saturating_add(pad), cancel_flag, valid_fn).await?;
            continue;
        }

        let rel = normalized.unwrap();
        seq = seq.saturating_add(1);
        let dest_path = flat_staged_file_path(staging_dir, seq);
        if let Some(parent) = dest_path.parent() {
            tokio::fs::create_dir_all(parent)
                .await
                .with_context(|| format!("Không tạo được thư mục tạm {}", parent.display()))?;
        }
        let mut out_file = tokio::fs::File::create(&dest_path)
            .await
            .with_context(|| format!("Không tạo được tệp tạm {}", dest_path.display()))?;
        let mut remaining = size;
        while remaining > 0 {
            if cancel_flag.load(Ordering::Acquire) || !valid_fn() {
                drop(out_file);
                let _ = tokio::fs::remove_file(&dest_path).await;
                bail!("CANCELLED");
            }
            let chunk = (remaining as usize).min(copy_buf.len());
            let n = tokio::time::timeout(
                ADB_TAR_STREAM_IDLE_TIMEOUT,
                reader.read(&mut copy_buf[..chunk]),
            )
            .await
            .context("Quá thời gian đọc nội dung tệp tar")?
            .context("Lỗi đọc nội dung tệp tar")?;
            if n == 0 {
                drop(out_file);
                let _ = tokio::fs::remove_file(&dest_path).await;
                bail!("Luồng tar kết thúc sớm giữa chừng");
            }
            if let Err(e) = out_file.write_all(&copy_buf[..n]).await {
                drop(out_file);
                let _ = tokio::fs::remove_file(&dest_path).await;
                return Err(anyhow::Error::new(e))
                    .with_context(|| format!("Không ghi được tệp tạm {}", dest_path.display()));
            }
            remaining -= n as u64;
        }
        out_file.flush().await?;
        drop(out_file);
        if pad > 0 {
            discard_exact_bytes(reader, pad, cancel_flag, valid_fn).await?;
        }
        extracted_map.insert(rel, dest_path);
        extracted_bytes = extracted_bytes.saturating_add(size);
        on_entry(extracted_map.len(), extracted_bytes);
    }
}

async fn try_stage_jobs_via_tar<F>(
    serial: &str,
    staging_dir: &Path,
    needed_rel_paths: &HashSet<String>,
    cancel_flag: &AtomicBool,
    valid_fn: &(dyn Fn() -> bool + Send + Sync),
    on_entry: F,
) -> Result<(HashMap<String, PathBuf>, u64)>
where
    F: FnMut(usize, u64),
{
    let subdirs = select_tar_subdirs_for_rel_paths(needed_rel_paths);
    if subdirs.is_empty() {
        return Ok((HashMap::new(), 0));
    }
    let dir_list = subdirs.join(" ");
    let shell_cmd = format!(
        "sh -c 'cd /sdcard/Android/data/com.zing.zalo && dirs=\"\"; for d in {dir_list}; do [ -d \"$d\" ] && dirs=\"$dirs $d\"; done; [ -n \"$dirs\" ] && exec tar -cf - $dirs 2>/dev/null'"
    );

    let mut stream = tokio::time::timeout(ADB_CONNECT_TIMEOUT, TcpStream::connect(ADB_HOST_ADDR))
        .await
        .context("Quá thời gian kết nối ADB server")?
        .context("Không kết nối được ADB server")?;
    let _ = stream.set_nodelay(true);
    let transport = format!("host:transport:{serial}");
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, &transport))
        .await
        .context("Quá thời gian chọn thiết bị ADB")??;
    let service = format!("exec:{shell_cmd}");
    tokio::time::timeout(ADB_CONNECT_TIMEOUT, send_adb_cmd(&mut stream, &service))
        .await
        .context("Thiết bị hoặc phiên bản ADB chưa hỗ trợ chế độ exec:tar")??;

    data_dir::ensure_private_dir(staging_dir)?;
    let mut buffered = tokio::io::BufReader::with_capacity(256 * 1024, stream);
    extract_tar_stream_to_staging(
        &mut buffered,
        staging_dir,
        needed_rel_paths,
        cancel_flag,
        valid_fn,
        on_entry,
    )
    .await
}

async fn flush_commit_batch(
    store: &Arc<AsyncMutex<MessageStore>>,
    batch: &mut Vec<PendingBatchCommit>,
    prog_ref: &Arc<std::sync::Mutex<(AdbMediaSyncProgressDto, Instant, impl FnMut(&AdbMediaSyncProgressDto))>>,
    fatal_ref: &Arc<std::sync::Mutex<Option<String>>>,
    cancel_ref: &Arc<AtomicBool>,
    valid_ref: &(dyn Fn() -> bool + Send + Sync),
    logged_ref: &Arc<AtomicUsize>,
) {
    if batch.is_empty() {
        return;
    }
    if !valid_ref() {
        batch.clear();
        return;
    }
    let items: Vec<BulkMediaCommitItem> = batch.iter().map(|b| b.item.clone()).collect();
    let batch_len = batch.len();
    let batch_bytes: u64 = batch.iter().map(|b| b.raw_len).fold(0u64, u64::saturating_add);
    batch.clear();

    let commit_res = {
        let guard = store.lock().await;
        if !valid_ref() {
            return;
        }
        guard.commit_media_objects_batch(&items)
    };

    match commit_res {
        Ok(()) => {
            if let Ok(mut guard) = prog_ref.lock() {
                let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                p.imported = p.imported.saturating_add(batch_len);
                p.bytes_transferred = p.bytes_transferred.saturating_add(batch_bytes);
                if last_emit.elapsed() >= Duration::from_millis(150)
                    || p.processed == p.total_matched
                {
                    *last_emit = Instant::now();
                    cb(p);
                }
            }
        }
        Err(e) => {
            if logged_ref.fetch_add(1, Ordering::Relaxed) < ADB_MAX_FAILURE_LOGS {
                eprintln!("[teza][adb-sync] batch DB commit failed ({batch_len} items): {e:#}");
            }
            if is_disk_full_error(&e) {
                crate::error_log::record_global(
                    crate::error_log::ERROR_CLASS_STORAGE_FULL,
                    "adb_sync",
                    "ADB_DISK_FULL",
                    &e.to_string(),
                    None,
                );
                if let Ok(mut fg) = fatal_ref.lock() {
                    if fg.is_none() {
                        *fg = Some(
                            "Ổ đĩa lưu Kho Media hoặc cơ sở dữ liệu đã đầy — đã tạm dừng đồng bộ ADB."
                                .to_string(),
                        );
                    }
                }
                cancel_ref.store(true, Ordering::Release);
            } else {
                crate::error_log::record_global(
                    crate::error_log::ERROR_CLASS_BUG,
                    "adb_sync",
                    "ADB_DB_COMMIT",
                    &e.to_string(),
                    None,
                );
            }
            if let Ok(mut guard) = prog_ref.lock() {
                let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                p.failed = p.failed.saturating_add(batch_len);
                *last_emit = Instant::now();
                cb(p);
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_adb_pull_jobs<F, G>(
    serial: String,
    jobs: Vec<AdbPullJob>,
    already_cached_initial: usize,
    sync_to_gdrive: bool,
    stage_to_temp: bool,
    store: Arc<AsyncMutex<MessageStore>>,
    vault: Arc<MediaVault>,
    cancel_flag: Arc<AtomicBool>,
    is_valid_epoch: G,
    on_progress: F,
) -> Result<AdbMediaSyncProgressDto>
where
    F: FnMut(&AdbMediaSyncProgressDto) + Send + 'static,
    G: Fn() -> bool + Send + Sync + 'static,
{
    let total_matched = jobs.len();
    let initial_phase = if total_matched == 0 {
        "done"
    } else if stage_to_temp {
        "staging"
    } else {
        "syncing"
    };
    let init_prog = AdbMediaSyncProgressDto {
        active: total_matched > 0,
        phase: initial_phase.to_string(),
        serial: serial.clone(),
        total_matched,
        processed: 0,
        imported: 0,
        already_cached: already_cached_initial,
        failed: 0,
        bytes_transferred: 0,
        sync_to_gdrive,
        done: total_matched == 0,
        cancelled: false,
        error_message: None,
    };

    let progress_state = Arc::new(std::sync::Mutex::new((
        init_prog.clone(),
        Instant::now(),
        on_progress,
    )));
    {
        if let Ok(mut guard) = progress_state.lock() {
            let (ref p, _, ref mut cb) = *guard;
            cb(p);
        }
    }
    if total_matched == 0 {
        return Ok(init_prog);
    }

    let valid_fn = Arc::new(is_valid_epoch);
    let fatal_error: Arc<std::sync::Mutex<Option<String>>> = Arc::new(std::sync::Mutex::new(None));
    let consecutive_transport_errs = Arc::new(AtomicUsize::new(0));
    let logged_failures = Arc::new(AtomicUsize::new(0));

    let mut staging_guard: Option<StagingDirGuard> = None;
    let mut staged_rel_map: HashMap<String, PathBuf> = HashMap::new();

    if stage_to_temp {
        let staging_dir = adb_staging_dir_for_vault(vault.vault_dir(), &serial);
        let cleanup_existing = staging_dir.clone();
        let _ = tokio::task::spawn_blocking(move || {
            let _ = std::fs::remove_dir_all(cleanup_existing);
        })
        .await;
        let mut guard = StagingDirGuard::new(staging_dir.clone());
        let mut needed_rel_paths = HashSet::with_capacity(jobs.len());
        for job in &jobs {
            if let Some(rel) = job.remote_path.strip_prefix(ANDROID_ZALO_ALLOWED_PREFIX) {
                if let Some(norm) = normalize_tar_rel_path(rel) {
                    needed_rel_paths.insert(norm);
                }
            }
        }
        let prog_stage = progress_state.clone();
        let total_unique = needed_rel_paths.len().max(1);
        let stage_res = try_stage_jobs_via_tar(
            &serial,
            &staging_dir,
            &needed_rel_paths,
            &cancel_flag,
            valid_fn.as_ref(),
            move |count, bytes| {
                if let Ok(mut guard) = prog_stage.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.phase = "staging".to_string();
                    p.processed = count.min(total_unique).min(p.total_matched);
                    p.bytes_transferred = bytes;
                    if last_emit.elapsed() >= Duration::from_millis(180)
                        || count == total_unique
                    {
                        *last_emit = Instant::now();
                        cb(p);
                    }
                }
            },
        )
        .await;

        match stage_res {
            Ok((extracted_map, _)) if !extracted_map.is_empty() => {
                staged_rel_map = extracted_map;
                staging_guard = Some(guard);
                if let Ok(mut guard) = progress_state.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.phase = "importing".to_string();
                    p.processed = 0;
                    p.bytes_transferred = 0;
                    *last_emit = Instant::now();
                    cb(p);
                }
            }
            Ok(_) => {
                guard.cleanup_async().await;
                if let Ok(mut guard) = progress_state.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.phase = "syncing".to_string();
                    p.processed = 0;
                    p.bytes_transferred = 0;
                    *last_emit = Instant::now();
                    cb(p);
                }
            }
            Err(e) => {
                guard.cleanup_async().await;
                if is_disk_full_error(&e) {
                    crate::error_log::record_global(
                        crate::error_log::ERROR_CLASS_STORAGE_FULL,
                        "adb_sync",
                        "ADB_DISK_FULL",
                        &e.to_string(),
                        None,
                    );
                    if let Ok(mut fg) = fatal_error.lock() {
                        *fg = Some(
                            "Ổ đĩa tạm lưu Kho Media đã đầy — đã tạm dừng đồng bộ ADB. Hãy giải phóng dung lượng rồi thử lại."
                                .to_string(),
                        );
                    }
                    cancel_flag.store(true, Ordering::Release);
                } else if !cancel_flag.load(Ordering::Acquire) && valid_fn() {
                    let err_text = format!("{e:#}");
                    if err_text.contains("Tiêu đề tar") || err_text.contains("Kích thước tệp tar") {
                        crate::error_log::record_global(
                            crate::error_log::ERROR_CLASS_BUG,
                            "adb_sync",
                            "ADB_TAR_PARSE",
                            &err_text,
                            None,
                        );
                    }
                    eprintln!("[teza][adb-sync] tar staging unavailable, falling back to direct sync: {err_text}");
                    if let Ok(mut guard) = progress_state.lock() {
                        let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                        p.phase = "syncing".to_string();
                        p.processed = 0;
                        p.bytes_transferred = 0;
                        *last_emit = Instant::now();
                        cb(p);
                    }
                }
            }
        }
    }

    let use_staged_files = !staged_rel_map.is_empty();
    let staged_map_arc = Arc::new(staged_rel_map);
    let queue = Arc::new(AsyncMutex::new(VecDeque::from(jobs)));
    let (commit_tx, mut commit_rx) = mpsc::channel::<PendingBatchCommit>(512);

    let store_flusher = store.clone();
    let prog_flusher = progress_state.clone();
    let fatal_flusher = fatal_error.clone();
    let cancel_flusher = cancel_flag.clone();
    let valid_flusher = valid_fn.clone();
    let logged_flusher = logged_failures.clone();

    let mut flusher_set = tokio::task::JoinSet::new();
    flusher_set.spawn(async move {
        let mut batch: Vec<PendingBatchCommit> = Vec::with_capacity(ADB_DB_BATCH_SIZE);
        let mut ticker = tokio::time::interval(ADB_DB_BATCH_FLUSH_INTERVAL);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                maybe_item = commit_rx.recv() => {
                    match maybe_item {
                        Some(item) => {
                            batch.push(item);
                            if batch.len() >= ADB_DB_BATCH_SIZE {
                                flush_commit_batch(
                                    &store_flusher,
                                    &mut batch,
                                    &prog_flusher,
                                    &fatal_flusher,
                                    &cancel_flusher,
                                    valid_flusher.as_ref(),
                                    &logged_flusher,
                                )
                                .await;
                            }
                        }
                        None => {
                            flush_commit_batch(
                                &store_flusher,
                                &mut batch,
                                &prog_flusher,
                                &fatal_flusher,
                                &cancel_flusher,
                                valid_flusher.as_ref(),
                                &logged_flusher,
                            )
                            .await;
                            break;
                        }
                    }
                }
                _ = ticker.tick() => {
                    if !batch.is_empty() {
                        flush_commit_batch(
                            &store_flusher,
                            &mut batch,
                            &prog_flusher,
                            &fatal_flusher,
                            &cancel_flusher,
                            valid_flusher.as_ref(),
                            &logged_flusher,
                        )
                        .await;
                    }
                }
            }
        }
    });

    let worker_count = if use_staged_files {
        std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 6))
            .unwrap_or(4)
            .min(total_matched.max(1))
    } else {
        adb_pull_concurrency_for_serial(&serial).min(total_matched.max(1))
    };
    let mut worker_set = tokio::task::JoinSet::new();

    for _ in 0..worker_count {
        let q = queue.clone();
        let ser = serial.clone();
        let v_ref = vault.clone();
        let cancel_ref = cancel_flag.clone();
        let valid_ref = valid_fn.clone();
        let prog_ref = progress_state.clone();
        let fatal_ref = fatal_error.clone();
        let transport_errs_ref = consecutive_transport_errs.clone();
        let logged_ref = logged_failures.clone();
        let staged_map_ref = staged_map_arc.clone();
        let tx_ref = commit_tx.clone();

        worker_set.spawn(async move {
            let mut sync_conn: Option<AdbSyncStream> = None;
            loop {
                if cancel_ref.load(Ordering::Acquire) || !valid_ref() {
                    break;
                }
                let job = {
                    let mut guard = q.lock().await;
                    guard.pop_front()
                };
                let Some(job) = job else {
                    break;
                };

                let max_bytes = match job.category {
                    AdbMediaCategory::Photo | AdbMediaCategory::Thumbnail => ADB_MAX_PHOTO_PULL_BYTES,
                    AdbMediaCategory::Video | AdbMediaCategory::File => ADB_MAX_MEDIA_PULL_BYTES,
                };

                let mut pulled: Option<Vec<u8>> = None;
                let mut last_pull_err: Option<anyhow::Error> = None;
                let mut pulled_from_stage = false;

                if use_staged_files {
                    let rel_opt = job
                        .remote_path
                        .strip_prefix(ANDROID_ZALO_ALLOWED_PREFIX)
                        .and_then(normalize_tar_rel_path);
                    if let Some(local_path) = rel_opt.and_then(|r| staged_map_ref.get(&r)) {
                        match tokio::fs::read(local_path).await {
                            Ok(bytes) => {
                                if (bytes.len() as u64) <= max_bytes {
                                    pulled = Some(bytes);
                                    pulled_from_stage = true;
                                } else {
                                    last_pull_err = Some(anyhow!("Tệp vượt quá giới hạn kích thước cho phép"));
                                    pulled_from_stage = true;
                                }
                            }
                            Err(e) => {
                                last_pull_err = Some(anyhow::Error::new(e));
                            }
                        }
                    }
                }

                if pulled.is_none() && !pulled_from_stage {
                    for attempt in 0..2 {
                        if cancel_ref.load(Ordering::Acquire) || !valid_ref() {
                            break;
                        }
                        if sync_conn.is_none() {
                            match AdbSyncStream::connect(&ser).await {
                                Ok(conn) => sync_conn = Some(conn),
                                Err(e) => {
                                    last_pull_err = Some(e);
                                    if attempt == 0 {
                                        tokio::time::sleep(Duration::from_millis(250)).await;
                                    }
                                    continue;
                                }
                            }
                        }
                        if let Some(ref mut conn) = sync_conn {
                            match conn.recv_bytes(&job.remote_path, max_bytes).await {
                                Ok(bytes) => {
                                    pulled = Some(bytes);
                                    last_pull_err = None;
                                    break;
                                }
                                Err(e) => {
                                    last_pull_err = Some(e);
                                    sync_conn = None;
                                }
                            }
                        }
                    }
                }

                if cancel_ref.load(Ordering::Acquire) || !valid_ref() {
                    break;
                }

                let staged_ok = match pulled {
                    Some(raw_bytes) if !raw_bytes.is_empty() => {
                        transport_errs_ref.store(0, Ordering::Release);
                        let raw_len = raw_bytes.len() as u64;
                        match stage_pulled_android_bytes(
                            &v_ref,
                            &job,
                            raw_bytes,
                            sync_to_gdrive,
                        )
                        .await
                        {
                            Ok(item) => tx_ref
                                .send(PendingBatchCommit { item, raw_len })
                                .await
                                .is_ok(),
                            Err(e) => {
                                if logged_ref.fetch_add(1, Ordering::Relaxed) < ADB_MAX_FAILURE_LOGS {
                                    eprintln!(
                                        "[teza][adb-sync] stage failed for {}: {e:#}",
                                        job.remote_path
                                    );
                                }
                                if is_disk_full_error(&e) {
                                    crate::error_log::record_global(
                                        crate::error_log::ERROR_CLASS_STORAGE_FULL,
                                        "adb_sync",
                                        "ADB_DISK_FULL",
                                        &e.to_string(),
                                        None,
                                    );
                                    if let Ok(mut fg) = fatal_ref.lock() {
                                        if fg.is_none() {
                                            *fg = Some(
                                                "Ổ đĩa lưu Kho Media đã đầy — đã tạm dừng đồng bộ ADB. Hãy giải phóng dung lượng hoặc đổi thư mục Kho Media sang ổ đĩa còn nhiều chỗ trống rồi tiếp tục."
                                                    .to_string(),
                                            );
                                        }
                                    }
                                    cancel_ref.store(true, Ordering::Release);
                                } else {
                                    crate::error_log::record_global(
                                        crate::error_log::ERROR_CLASS_BUG,
                                        "adb_sync",
                                        "ADB_VAULT_WRITE",
                                        &e.to_string(),
                                        None,
                                    );
                                }
                                false
                            }
                        }
                    }
                    Some(_) => {
                        transport_errs_ref.store(0, Ordering::Release);
                        if logged_ref.fetch_add(1, Ordering::Relaxed) < ADB_MAX_FAILURE_LOGS {
                            eprintln!(
                                "[teza][adb-sync] skipped empty 0-byte remote file {}",
                                job.remote_path
                            );
                        }
                        false
                    }
                    None => {
                        if let Some(ref e) = last_pull_err {
                            if logged_ref.fetch_add(1, Ordering::Relaxed) < ADB_MAX_FAILURE_LOGS {
                                eprintln!(
                                    "[teza][adb-sync] pull failed for {}: {e:#}",
                                    job.remote_path
                                );
                            }
                        }
                        if !use_staged_files {
                            let streak = transport_errs_ref.fetch_add(1, Ordering::AcqRel) + 1;
                            if streak >= ADB_MAX_CONSECUTIVE_TRANSPORT_ERRORS {
                                crate::error_log::record_global(
                                    crate::error_log::ERROR_CLASS_ENVIRONMENT,
                                    "adb_sync",
                                    "ADB_DISCONNECTED",
                                    "ADB transport lost after consecutive failures",
                                    None,
                                );
                                if let Ok(mut fg) = fatal_ref.lock() {
                                    if fg.is_none() {
                                        *fg = Some(
                                            "Mất kết nối ADB tới điện thoại Android — hãy kiểm tra cáp USB / Wi-Fi ADB rồi bấm Đồng bộ lại để tiếp tục."
                                                .to_string(),
                                        );
                                    }
                                }
                                cancel_ref.store(true, Ordering::Release);
                            }
                        }
                        false
                    }
                };

                if let Ok(mut guard) = prog_ref.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.processed = p.processed.saturating_add(1).min(p.total_matched);
                    if !staged_ok {
                        p.failed = p.failed.saturating_add(1);
                    }
                    if last_emit.elapsed() >= Duration::from_millis(150)
                        || p.processed.is_multiple_of(8)
                        || p.processed == p.total_matched
                    {
                        *last_emit = Instant::now();
                        cb(p);
                    }
                }
            }
            if let Some(conn) = sync_conn {
                conn.quit().await;
            }
        });
    }

    drop(commit_tx);
    while worker_set.join_next().await.is_some() {}
    while flusher_set.join_next().await.is_some() {}

    if let Some(mut guard) = staging_guard.take() {
        guard.cleanup_async().await;
    }

    let fatal_msg = fatal_error
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();

    let final_prog = {
        let mut guard = progress_state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (ref mut p, _, ref mut cb) = *guard;
        let was_cancelled = cancel_flag.load(Ordering::Acquire);
        p.active = false;
        p.done = true;
        if let Some(err_msg) = fatal_msg {
            p.cancelled = false;
            p.phase = "error".to_string();
            p.error_message = Some(err_msg);
        } else {
            p.cancelled = was_cancelled;
            p.phase = if was_cancelled {
                "cancelled".to_string()
            } else {
                "done".to_string()
            };
        }
        cb(p);
        p.clone()
    };

    Ok(final_prog)
}

async fn stage_pulled_android_bytes(
    vault: &Arc<MediaVault>,
    job: &AdbPullJob,
    raw_bytes: Vec<u8>,
    sync_to_gdrive: bool,
) -> Result<BulkMediaCommitItem> {
    let url = job.cand.attachment_url.trim();
    let thumb_url_opt = job
        .cand
        .thumb_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != url);
    let remote_file_name = job.remote_path.rsplit('/').next();
    let head_len = raw_bytes.len().min(64);
    let mime = detect_mime_for_bytes(remote_file_name, &raw_bytes[..head_len]);
    let preview = job.category == AdbMediaCategory::Thumbnail;
    let kind = if preview {
        if !mime.starts_with("image/") {
            bail!("Không nhận dạng được định dạng ảnh thu nhỏ");
        }
        "thumb"
    } else if mime == "image/jxl" {
        "photo"
    } else {
        infer_media_kind_for_bytes(&job.cand.msg_type, remote_file_name, &mime)
    };
    let orig_name_raw = job
        .cand
        .attachment_name
        .as_deref()
        .or(remote_file_name);
    let photo_thumb_alias = if job.category == AdbMediaCategory::Photo { thumb_url_opt } else { None };
    let source_url = if preview { thumb_url_opt } else { Some(url) };

    vault
        .stage_bulk_relinked_bytes(
            raw_bytes,
            kind,
            &mime,
            source_url,
            orig_name_raw,
            Some((job.cand.thread_id.as_str(), job.cand.msg_id.as_str())),
            job.cdn_expired,
            photo_thumb_alias,
            Some(!sync_to_gdrive),
        )
        .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use zalo_core::sync2_media::{md5_base36_str, md5_hex_str};

    #[test]
    fn parses_adb_devices_l_usb_and_wireless_entries() {
        let sample = "\
10CF4214B3001RT        device product:PD2352M model:V2352GA device:PD2352\n\
192.168.1.50:38421     device product:oriole model:Pixel_6 device:oriole\n\
ABC12345               unauthorized transport_id:4\n";
        let devs = parse_adb_devices_l(sample);
        assert_eq!(devs.len(), 3);
        assert_eq!(devs[0].serial, "10CF4214B3001RT");
        assert_eq!(devs[0].state, "device");
        assert_eq!(devs[0].model, "V2352GA");
        assert!(!devs[0].is_wireless);
        assert_eq!(devs[1].serial, "192.168.1.50:38421");
        assert_eq!(devs[1].model, "Pixel 6");
        assert!(devs[1].is_wireless);
        assert_eq!(devs[2].state, "unauthorized");
    }

    #[test]
    fn android_remote_index_matches_picture_video_cache_and_file() {
        let pic_url = "https://f64-zpg-r.zdn.vn/jxl/12345/abcdef1234567890.jxl";
        let pic_cli = "1797816425577";
        let pic_hash = md5_hex_str(&format!("{pic_url}{pic_cli}"));

        let vid_url = "https://v1-zdn.vn/vid/sample.mp4";
        let vid_cli = "1797816900001";
        let vid_hash = md5_hex_str(&format!("{vid_url}{vid_cli}"));

        let cache_url = "https://photo-stal-12.zdn.vn/no/111/cacheonly.jpg";
        let cache_b36 = md5_base36_str(cache_url);

        let media_paths = vec![
            format!("/sdcard/Android/data/com.zing.zalo/files/zalo/picture/group/group_97134852/{pic_hash}.jxl"),
            format!("/sdcard/Android/data/com.zing.zalo/files/zalo/video/chat_msg/group_97134852/{vid_hash}.mp4"),
            "/sdcard/Android/data/com.zing.zalo/files/zalo/file_resource/group_97134852/KeHoach_2026.pdf".to_string(),
            "/sdcard/Android/data/com.zing.zalo/files/zalo/downloads/40b88be052f2424ea5dde856184e2b37_BangLuong.xlsx".to_string(),
        ];
        let cache_paths = vec![
            format!("/sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg/{cache_b36}"),
            "/sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg/journal".to_string(),
        ];

        let idx = AndroidRemoteIndex::from_remote_paths(
            "TESTSERIAL".to_string(),
            &media_paths,
            &cache_paths,
        );
        assert_eq!(idx.remote_photos, 1);
        assert_eq!(idx.remote_videos, 1);
        assert_eq!(idx.remote_files, 2);
        assert_eq!(idx.remote_cache_files, 1);

        let pic_cand = MediaRelinkCandidate {
            thread_id: "g97134852".to_string(),
            msg_id: "100".to_string(),
            cli_msg_id: Some(pic_cli.to_string()),
            sender_id: "1".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url: pic_url.to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 1_700_000_000_000,
        };
        assert_eq!(
            idx.match_candidate(&pic_cand, true, true, true),
            Some((AdbMediaCategory::Photo, media_paths[0].clone()))
        );
        assert_eq!(idx.match_candidate(&pic_cand, false, true, true), None);

        let vid_cand = MediaRelinkCandidate {
            thread_id: "g97134852".to_string(),
            msg_id: "101".to_string(),
            cli_msg_id: Some(vid_cli.to_string()),
            sender_id: "1".to_string(),
            msg_type: "chat.video.msg".to_string(),
            attachment_url: vid_url.to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 1_700_000_000_000,
        };
        assert_eq!(
            idx.match_candidate(&vid_cand, true, true, true),
            Some((AdbMediaCategory::Video, media_paths[1].clone()))
        );

        let cache_cand = MediaRelinkCandidate {
            thread_id: "555".to_string(),
            msg_id: "102".to_string(),
            cli_msg_id: Some("99999".to_string()),
            sender_id: "555".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url: cache_url.to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 1_700_000_000_000,
        };
        assert_eq!(
            idx.match_candidate(&cache_cand, true, true, true),
            Some((AdbMediaCategory::Thumbnail, cache_paths[0].clone()))
        );

        let file_cand = MediaRelinkCandidate {
            thread_id: "555".to_string(),
            msg_id: "103".to_string(),
            cli_msg_id: None,
            sender_id: "555".to_string(),
            msg_type: "share.file".to_string(),
            attachment_url: "https://zdn.vn/dl/1".to_string(),
            attachment_name: Some("BangLuong.xlsx".to_string()),
            thumb_url: None,
            ts: 1_700_000_000_000,
        };
        // Keep high-recall matching: thread-scoped match preferred, unique downloads fallback preserved.
        assert_eq!(
            idx.match_candidate(&file_cand, true, true, true),
            Some((AdbMediaCategory::File, media_paths[3].clone()))
        );
        let mut doc = file_cand;
        doc.attachment_name = Some("KeHoach_2026.pdf".into());
        doc.thread_id = "g97134852".into();
        assert_eq!(
            idx.match_candidate(&doc, true, true, true),
            Some((AdbMediaCategory::File, media_paths[2].clone()))
        );
        let mut only_thumb = pic_cand.clone();
        only_thumb.thumb_url = Some(pic_url.to_string());
        only_thumb.attachment_url = "https://example.org/full".into();
        assert_eq!(
            idx.match_candidate(&only_thumb, true, true, true)
                .unwrap()
                .0,
            AdbMediaCategory::Thumbnail
        );

        // An original .jxl photo must always outrank a /thumb/*.jpg sharing the same stem.
        let dual_paths = vec![
            format!("/sdcard/Android/data/com.zing.zalo/files/zalo/picture/thumb/{pic_hash}.jpg"),
            format!("/sdcard/Android/data/com.zing.zalo/files/zalo/picture/group/group_97134852/{pic_hash}.jxl"),
        ];
        let dual_idx = AndroidRemoteIndex::from_remote_paths("DUAL".into(), &dual_paths, &[]);
        assert_eq!(
            dual_idx.match_candidate(&pic_cand, true, true, true),
            Some((AdbMediaCategory::Photo, dual_paths[1].clone()))
        );
    }

    #[test]
    fn detects_disk_full_errors_from_io_codes_and_messages() {
        let win_full = anyhow::Error::new(std::io::Error::from_raw_os_error(112));
        assert!(is_disk_full_error(&win_full));

        let unix_full = anyhow::Error::new(std::io::Error::from_raw_os_error(28));
        assert!(is_disk_full_error(&unix_full));

        let sqlite_full = anyhow!("SQLite error: database or disk is full");
        assert!(is_disk_full_error(&sqlite_full));

        let other = anyhow!("network timeout");
        assert!(!is_disk_full_error(&other));
    }

    fn build_test_tar_header(name: &str, size: u64, typeflag: u8) -> [u8; 512] {
        let mut hdr = [0u8; 512];
        let nb = name.as_bytes();
        let copy_len = nb.len().min(100);
        hdr[..copy_len].copy_from_slice(&nb[..copy_len]);
        hdr[100..107].copy_from_slice(b"0000644");
        let size_str = format!("{size:011o}");
        hdr[124..135].copy_from_slice(size_str.as_bytes());
        hdr[148..156].fill(b' ');
        hdr[156] = typeflag;
        hdr[257..263].copy_from_slice(b"ustar\0");
        hdr[263..265].copy_from_slice(b"00");
        let sum: u64 = hdr.iter().map(|&b| u64::from(b)).sum();
        let chk = format!("{sum:06o}\0 ");
        hdr[148..156].copy_from_slice(chk.as_bytes());
        hdr
    }

    fn append_tar_entry(archive: &mut Vec<u8>, name: &str, body: &[u8], typeflag: u8) {
        let hdr = build_test_tar_header(name, body.len() as u64, typeflag);
        archive.extend_from_slice(&hdr);
        archive.extend_from_slice(body);
        let pad = (512 - (body.len() % 512)) % 512;
        if pad > 0 {
            archive.resize(archive.len() + pad, 0);
        }
    }

    #[test]
    fn tar_path_normalization_blocks_traversal_and_invalid_paths() {
        assert_eq!(
            normalize_tar_rel_path("./files/zalo/picture/a.jxl").as_deref(),
            Some("files/zalo/picture/a.jxl")
        );
        assert_eq!(normalize_tar_rel_path("../secret"), None);
        assert_eq!(normalize_tar_rel_path("files/../../secret"), None);
        assert_eq!(normalize_tar_rel_path("C:/Windows/win.ini"), None);
        assert_eq!(normalize_tar_rel_path("/"), None);
    }

    #[tokio::test]
    async fn tar_extractor_filters_needed_paths_and_supports_pax_and_gnu_long_names() {
        let mut archive = Vec::new();
        let wanted_pax = "files/zalo/picture/group/group_1234567890/abcdefghijklmnopqrstuvwxyz0123456789_very_long_sample_photo_name_0001.jxl";
        let pax_payload_body = format!("path={wanted_pax}\n");
        let mut pax_len = pax_payload_body.len() + 3;
        loop {
            let line = format!("{pax_len} {pax_payload_body}");
            if line.len() == pax_len {
                break;
            }
            pax_len = line.len();
        }
        let pax_rec = format!("{pax_len} {pax_payload_body}");
        append_tar_entry(&mut archive, "PaxHeaders/a", pax_rec.as_bytes(), b'x');
        append_tar_entry(&mut archive, "truncated_placeholder", b"JXLRAWDATA", b'0');

        let wanted_gnu = "files/zalo/downloads/long_gnu_file_0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz.pdf";
        let mut gnu_name = wanted_gnu.as_bytes().to_vec();
        gnu_name.push(0);
        append_tar_entry(&mut archive, "././@LongLink", &gnu_name, b'L');
        append_tar_entry(&mut archive, "short", b"PDFBYTES", b'0');

        append_tar_entry(&mut archive, "files/zalo/picture/skip_me.jpg", b"SKIPME", b'0');
        append_tar_entry(&mut archive, "../evil.jpg", b"NOPE", b'0');
        archive.resize(archive.len() + 1024, 0);

        let mut needed = HashSet::new();
        needed.insert(wanted_pax.to_string());
        needed.insert(wanted_gnu.to_string());
        needed.insert("../evil.jpg".to_string());

        let tmp = std::env::temp_dir().join(format!(
            "teza_adb_tar_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        let cancel = AtomicBool::new(false);
        let mut cursor = std::io::Cursor::new(archive);
        let (extracted, bytes) = extract_tar_stream_to_staging(
            &mut cursor,
            &tmp,
            &needed,
            &cancel,
            &|| true,
            |_, _| {},
        )
        .await
        .expect("extract tar");

        assert_eq!(extracted.len(), 2);
        assert_eq!(bytes, (b"JXLRAWDATA".len() + b"PDFBYTES".len()) as u64);
        assert_eq!(
            std::fs::read(extracted.get(wanted_pax).unwrap()).unwrap(),
            b"JXLRAWDATA"
        );
        assert_eq!(
            std::fs::read(extracted.get(wanted_gnu).unwrap()).unwrap(),
            b"PDFBYTES"
        );
        assert!(!extracted.contains_key("files/zalo/picture/skip_me.jpg"));
        assert!(!extracted.contains_key("../evil.jpg"));

        let mut truncated = Vec::new();
        append_tar_entry(&mut truncated, "files/zalo/picture/only_one.jxl", b"DATA", b'0');
        let mut needed_two = HashSet::new();
        needed_two.insert("files/zalo/picture/only_one.jxl".to_string());
        needed_two.insert("files/zalo/picture/missing_second.jxl".to_string());
        let mut trunc_cursor = std::io::Cursor::new(truncated);
        assert!(extract_tar_stream_to_staging(
            &mut trunc_cursor,
            &tmp,
            &needed_two,
            &cancel,
            &|| true,
            |_, _| {},
        )
        .await
        .is_err());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn stage_pulled_jxl_stores_raw_bytes_without_transcoding() {
        let tmp = std::env::temp_dir().join(format!(
            "teza_adb_raw_jxl_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let paths = zalo_core::data_dir::StoragePaths::from_dir(&tmp).expect("paths");
        let db_path = paths.history_db(Some("10001"));
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&db_path).expect("open store"),
        ));
        let vault = Arc::new(
            MediaVault::open(&paths, Some("10001"), zalo_core::media_vault::MediaVaultConfig::default())
                .expect("open vault"),
        );
        let fake_jxl = b"\xff\x0a\x01\x02\x03\x04\x05\x06\x07\x08\x09\x0a".to_vec();
        let job = AdbPullJob {
            cand: MediaRelinkCandidate {
                thread_id: "t1".to_string(),
                msg_id: "m1".to_string(),
                cli_msg_id: None,
                sender_id: "u1".to_string(),
                msg_type: "chat.photo".to_string(),
                attachment_url: "https://cdn.example/a.jxl".to_string(),
                attachment_name: Some("photo.jxl".to_string()),
                thumb_url: Some("https://cdn.example/a_thumb.jpg".to_string()),
                ts: 1_700_000_000_000,
            },
            category: AdbMediaCategory::Photo,
            remote_path: "/sdcard/Android/data/com.zing.zalo/files/zalo/picture/a.jxl".to_string(),
            cdn_expired: true,
        };

        let item = stage_pulled_android_bytes(&vault, &job, fake_jxl.clone(), false)
            .await
            .expect("stage raw jxl");
        assert_eq!(item.obj.mime, "image/jxl");
        assert_eq!(item.obj.kind, "photo");
        assert_eq!(item.cloud_excluded, Some(true));
        assert!(item.thumb_url_hash.is_some());

        {
            let guard = store.lock().await;
            guard.commit_media_objects_batch(std::slice::from_ref(&item)).expect("batch commit");
            let loaded = guard.get_media_object(&item.obj.sha256).expect("get obj").expect("exists");
            assert_eq!(loaded.mime, "image/jxl");
            assert_eq!(loaded.size_bytes, fake_jxl.len() as u64);
            let thumb = guard.get_message_media_record("t1", "m1", "thumb").expect("get thumb");
            assert!(thumb.is_some());
        }

        let roundtrip = vault
            .read_range(&item.obj, 0, (fake_jxl.len() - 1) as u64)
            .await
            .expect("read raw jxl");
        assert_eq!(roundtrip, fake_jxl);

        let mut thumb_job = job;
        thumb_job.category = AdbMediaCategory::Thumbnail;
        thumb_job.cand.msg_id = "preview".into();
        let preview = stage_pulled_android_bytes(&vault, &thumb_job, fake_jxl, false)
            .await
            .unwrap();
        assert_eq!(preview.msg_ref.as_ref().unwrap().2, "thumb");
        assert_eq!(
            preview.url_hash,
            MediaVault::sha256_url("https://cdn.example/a_thumb.jpg")
        );
        assert!(preview.thumb_url_hash.is_none());
        let guard = store.lock().await;
        guard.commit_media_objects_batch(&[preview]).unwrap();
        assert!(guard
            .get_message_media_record("t1", "preview", "primary")
            .unwrap()
            .is_none());
        assert!(guard
            .get_message_media_record("t1", "preview", "thumb")
            .unwrap()
            .is_some());
        drop(guard);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn concurrency_uses_8_for_usb_and_4_for_wifi_adb() {
        assert_eq!(adb_pull_concurrency_for_serial("10CF4214B3001RT"), 8);
        assert_eq!(adb_pull_concurrency_for_serial("192.168.1.50:38421"), 4);
    }

    #[test]
    fn streaming_match_plan_builder_matches_batch_plan_output() {
        let pic_url = "https://f64-zpg-r.zdn.vn/jxl/99/abc.jxl";
        let pic_cli = "1797816425577";
        let pic_hash = md5_hex_str(&format!("{pic_url}{pic_cli}"));
        let media_paths = vec![format!(
            "/sdcard/Android/data/com.zing.zalo/files/zalo/picture/group/group_1/{pic_hash}.jxl"
        )];
        let idx = AndroidRemoteIndex::from_remote_paths("USB123".to_string(), &media_paths, &[]);
        let tmp = std::env::temp_dir().join(format!(
            "teza_adb_builder_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let paths = zalo_core::data_dir::StoragePaths::from_dir(&tmp).expect("paths");
        let vault = MediaVault::open(
            &paths,
            Some("10002"),
            zalo_core::media_vault::MediaVaultConfig::default(),
        )
        .expect("vault");

        let cand = MediaRelinkCandidate {
            thread_id: "g1".to_string(),
            msg_id: "10".to_string(),
            cli_msg_id: Some(pic_cli.to_string()),
            sender_id: "u1".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url: pic_url.to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 1_700_000_000_000,
        };
        let local_map = HashMap::new();
        let local_thumb_msgs = HashMap::new();
        let titles = HashMap::from([("g1".to_string(), "Group One".to_string())]);
        let batch = build_adb_match_plan(
            &idx,
            vec![cand.clone()],
            &local_map,
            &local_thumb_msgs,
            &vault,
            &titles,
            None,
            None,
            true,
            true,
            true,
            1_700_000_100_000,
        );
        let mut builder = AdbMatchPlanBuilder::new(
            &idx,
            &local_map,
            &local_thumb_msgs,
            &vault,
            &titles,
            None,
            None,
            true,
            true,
            true,
            1_700_000_100_000,
        );
        builder.push_candidate(cand);
        let streamed = builder.finish();
        assert_eq!(batch.jobs.len(), streamed.jobs.len());
        assert_eq!(batch.matched_photos, streamed.matched_photos);
        assert_eq!(batch.estimated_vault_mb, streamed.estimated_vault_mb);
        assert_eq!(batch.top_threads.len(), streamed.top_threads.len());
        assert_eq!(batch.top_threads[0].thread_title, "Group One");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn cached_thumbnail_without_thumb_url_is_not_repulled_but_still_upgrades_to_original() {
        let tmp = std::env::temp_dir().join(format!(
            "teza_adb_thumb_dedup_test_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let paths = zalo_core::data_dir::StoragePaths::from_dir(&tmp).expect("paths");
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("10003"))).expect("open store"),
        ));
        let vault = Arc::new(
            MediaVault::open(
                &paths,
                Some("10003"),
                zalo_core::media_vault::MediaVaultConfig::default(),
            )
            .expect("vault"),
        );

        let url = "https://photo-stal-12.zdn.vn/no/111/cacheonly.jpg";
        let cli = "1797816425999";
        let cache_b36 = md5_base36_str(url);
        let orig_hash = md5_hex_str(&format!("{url}{cli}"));
        let cache_path = format!("/sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg/{cache_b36}");
        let orig_path = format!("/sdcard/Android/data/com.zing.zalo/files/zalo/picture/group/group_1/{orig_hash}.jxl");

        let cand = MediaRelinkCandidate {
            thread_id: "g1".to_string(),
            msg_id: "200".to_string(),
            cli_msg_id: Some(cli.to_string()),
            sender_id: "u1".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url: url.to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 1_700_000_000_000,
        };

        let job = AdbPullJob {
            cand: cand.clone(),
            category: AdbMediaCategory::Thumbnail,
            remote_path: cache_path.clone(),
            cdn_expired: true,
        };
        let fake_jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0x00, 0x01];
        let item = stage_pulled_android_bytes(&vault, &job, fake_jpg, false)
            .await
            .expect("stage thumbnail");
        assert!(item.url_hash.is_empty());
        let (local_url_map, local_thumb_msgs) = {
            let guard = store.lock().await;
            guard.commit_media_objects_batch(&[item]).unwrap();
            (
                guard.load_local_media_url_map().unwrap(),
                guard.load_local_thumb_msg_map().unwrap(),
            )
        };
        assert!(local_thumb_msgs.contains_key(&("g1".to_string(), "200".to_string())));

        let titles = HashMap::new();
        // Next scan with only cacheimg on phone: must be skipped as already_cached.
        let thumb_only_idx = AndroidRemoteIndex::from_remote_paths("USB".into(), &[], &[cache_path]);
        let plan_thumb = build_adb_match_plan(
            &thumb_only_idx,
            vec![cand.clone()],
            &local_url_map,
            &local_thumb_msgs,
            &vault,
            &titles,
            None,
            None,
            true,
            true,
            true,
            1_700_000_100_000,
        );
        assert_eq!(plan_thumb.jobs.len(), 0);
        assert_eq!(plan_thumb.matched_thumbnails, 0);
        assert_eq!(plan_thumb.already_cached, 1);

        // Next scan when full original becomes available on phone: must upgrade to Photo.
        let with_orig_idx = AndroidRemoteIndex::from_remote_paths("USB".into(), &[orig_path], &[]);
        let plan_upgrade = build_adb_match_plan(
            &with_orig_idx,
            vec![cand],
            &local_url_map,
            &local_thumb_msgs,
            &vault,
            &titles,
            None,
            None,
            true,
            true,
            true,
            1_700_000_100_000,
        );
        assert_eq!(plan_upgrade.jobs.len(), 1);
        assert_eq!(plan_upgrade.matched_photos, 1);
        assert_eq!(plan_upgrade.jobs[0].category, AdbMediaCategory::Photo);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
