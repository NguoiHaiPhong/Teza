use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, bail, Context, Result};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::Mutex as AsyncMutex;

use zalo_core::chat::parser::clean_group_id;
use zalo_core::data_dir;
use zalo_core::media_vault::MediaVault;
use zalo_core::store::MessageStore;
use zalo_core::sync2_media::{
    android_candidate_hash_keys, detect_mime_for_bytes, infer_media_kind_for_bytes,
    parse_android_download_prefixed_filename, rewrite_jxl_display_name,
    transcode_jxl_bytes_to_webview_image, MediaRelinkCandidate,
};

const ADB_HOST_ADDR: &str = "127.0.0.1:5037";
const ADB_CONNECT_TIMEOUT: Duration = Duration::from_secs(3);
const ADB_SHELL_TIMEOUT: Duration = Duration::from_secs(45);
const ADB_RECV_TIMEOUT: Duration = Duration::from_secs(60);
const ADB_PULL_CONCURRENCY: usize = 4;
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
            AdbMediaCategory::Photo => {
                if !include_photos {
                    return None;
                }
                let keys = android_candidate_hash_keys(cand);
                for st in &keys.picture_stems {
                    if let Some(paths) = self.pic_by_stem.get(st) {
                        if let Some(best) = pick_best_photo_path(paths) {
                            return Some((AdbMediaCategory::Photo, best.to_string()));
                        }
                    }
                }
                for ck in &keys.cache_b36_keys {
                    if let Some(path) = self.cache_by_key.get(ck) {
                        return Some((AdbMediaCategory::Photo, path.clone()));
                    }
                }
                None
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
            ext_score + dir_score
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

pub(crate) async fn scan_remote_android_index(serial: &str) -> Result<AndroidRemoteIndex> {
    let media_cmd = "find /sdcard/Android/data/com.zing.zalo/files/zalo/picture /sdcard/Android/data/com.zing.zalo/files/zalo/video /sdcard/Android/data/com.zing.zalo/files/zalo/file_resource /sdcard/Android/data/com.zing.zalo/files/zalo/downloads -type f 2>/dev/null";
    let cache_cmd = "find /sdcard/Android/data/com.zing.zalo/cache/zalo/cacheimg /sdcard/Android/data/com.zing.zalo/cache/zalo/img_manager/diskcache -type f 2>/dev/null";

    let (media_raw, cache_raw) = tokio::join!(
        adb_shell_read_to_end(serial, media_cmd),
        adb_shell_read_to_end(serial, cache_cmd),
    );
    let media_text = media_raw.context("Không quét được thư mục ảnh/video Zalo trên điện thoại")?;
    let cache_text = cache_raw.unwrap_or_default();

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
    pub matched_videos: usize,
    pub matched_files: usize,
    pub already_cached: usize,
    pub estimated_vault_mb: u64,
    pub top_threads: Vec<AdbThreadMatchCountDto>,
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_adb_match_plan(
    index: &AndroidRemoteIndex,
    candidates: Vec<MediaRelinkCandidate>,
    local_url_map: &HashMap<String, zalo_core::store::MediaObjectRecord>,
    vault: &MediaVault,
    thread_titles: &HashMap<String, String>,
    scope_days: Option<u32>,
    thread_filter: Option<&str>,
    include_photos: bool,
    include_videos: bool,
    include_files: bool,
    now_ms: i64,
) -> AdbMatchPlan {
    let min_ts_ms = scope_days
        .filter(|&d| d > 0)
        .map(|d| now_ms.saturating_sub(i64::from(d) * 86_400_000));
    let clean_thread_filter = thread_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_string());

    let mut blob_exists_cache: HashMap<String, bool> = HashMap::new();
    let mut is_cached_locally = |url: &str| -> bool {
        let h = MediaVault::sha256_url(url);
        let Some(obj) = local_url_map.get(&h) else {
            return false;
        };
        let Some(rel) = obj.local_rel_path.as_deref() else {
            return false;
        };
        *blob_exists_cache
            .entry(obj.sha256.clone())
            .or_insert_with(|| vault.resolve_blob_path(rel).is_ok_and(|p| p.exists()))
    };

    let mut jobs = Vec::new();
    let mut matched_photos = 0usize;
    let mut matched_videos = 0usize;
    let mut matched_files = 0usize;
    let mut already_cached = 0usize;
    let mut by_thread: HashMap<String, (usize, usize, usize)> = HashMap::new();

    for cand in candidates {
        if let Some(ref tf) = clean_thread_filter {
            if cand.thread_id != *tf {
                continue;
            }
        }
        if let Some(min_ts) = min_ts_ms {
            if cand.ts > 0 && cand.ts < min_ts {
                continue;
            }
        }
        let url = cand.attachment_url.trim();
        if url.is_empty() {
            continue;
        }
        if is_cached_locally(url) {
            already_cached += 1;
            continue;
        }
        if let Some((cat, remote_path)) =
            index.match_candidate(&cand, include_photos, include_videos, include_files)
        {
            let entry = by_thread.entry(cand.thread_id.clone()).or_insert((0, 0, 0));
            match cat {
                AdbMediaCategory::Photo => {
                    matched_photos += 1;
                    entry.0 += 1;
                }
                AdbMediaCategory::Video => {
                    matched_videos += 1;
                    entry.1 += 1;
                }
                AdbMediaCategory::File => {
                    matched_files += 1;
                    entry.2 += 1;
                }
            }
            let cdn_expired =
                cand.ts > 0 && now_ms.saturating_sub(cand.ts) >= ZALO_CDN_LIKELY_EXPIRED_AGE_MS;
            jobs.push(AdbPullJob {
                cand,
                category: cat,
                remote_path,
                cdn_expired,
            });
        }
    }

    let est_kb = (matched_photos as u64)
        .saturating_mul(220)
        .saturating_add((matched_videos as u64).saturating_mul(2_600))
        .saturating_add((matched_files as u64).saturating_mul(1_500));
    let estimated_vault_mb = if est_kb == 0 {
        0
    } else {
        est_kb.div_ceil(1024)
    };

    let mut top_threads: Vec<AdbThreadMatchCountDto> = by_thread
        .into_iter()
        .map(|(tid, (p, v, f))| {
            let title = thread_titles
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
        jobs,
        matched_photos,
        matched_videos,
        matched_files,
        already_cached,
        estimated_vault_mb,
        top_threads,
    }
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

#[allow(clippy::too_many_arguments)]
pub(crate) async fn run_adb_pull_jobs<F, G>(
    serial: String,
    jobs: Vec<AdbPullJob>,
    already_cached_initial: usize,
    sync_to_gdrive: bool,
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
    let init_prog = AdbMediaSyncProgressDto {
        active: total_matched > 0,
        phase: if total_matched == 0 {
            "done".to_string()
        } else {
            "syncing".to_string()
        },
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

    let queue = Arc::new(AsyncMutex::new(VecDeque::from(jobs)));
    let valid_fn = Arc::new(is_valid_epoch);
    let worker_count = ADB_PULL_CONCURRENCY.min(total_matched.max(1));
    let mut handles = Vec::with_capacity(worker_count);

    for _ in 0..worker_count {
        let q = queue.clone();
        let ser = serial.clone();
        let st_ref = store.clone();
        let v_ref = vault.clone();
        let cancel_ref = cancel_flag.clone();
        let valid_ref = valid_fn.clone();
        let prog_ref = progress_state.clone();

        handles.push(tokio::spawn(async move {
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
                    AdbMediaCategory::Photo => ADB_MAX_PHOTO_PULL_BYTES,
                    AdbMediaCategory::Video | AdbMediaCategory::File => ADB_MAX_MEDIA_PULL_BYTES,
                };

                let mut pulled: Option<Vec<u8>> = None;
                for attempt in 0..2 {
                    if cancel_ref.load(Ordering::Acquire) || !valid_ref() {
                        break;
                    }
                    if sync_conn.is_none() {
                        match AdbSyncStream::connect(&ser).await {
                            Ok(conn) => sync_conn = Some(conn),
                            Err(_) => {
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
                                break;
                            }
                            Err(_) => {
                                sync_conn = None;
                            }
                        }
                    }
                }

                if cancel_ref.load(Ordering::Acquire) || !valid_ref() {
                    break;
                }

                let (ok, bytes_len) = match pulled {
                    Some(raw_bytes) if !raw_bytes.is_empty() => {
                        let raw_len = raw_bytes.len() as u64;
                        let ingest_res = ingest_pulled_android_bytes(
                            &st_ref,
                            &v_ref,
                            &job,
                            raw_bytes,
                            sync_to_gdrive,
                            &cancel_ref,
                        )
                        .await;
                        (ingest_res.is_ok(), raw_len)
                    }
                    _ => (false, 0),
                };

                if let Ok(mut guard) = prog_ref.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.processed = p.processed.saturating_add(1).min(p.total_matched);
                    if ok {
                        p.imported = p.imported.saturating_add(1);
                        p.bytes_transferred = p.bytes_transferred.saturating_add(bytes_len);
                    } else {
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
        }));
    }

    for h in handles {
        let _ = h.await;
    }

    let final_prog = {
        let mut guard = progress_state
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let (ref mut p, _, ref mut cb) = *guard;
        let was_cancelled = cancel_flag.load(Ordering::Acquire);
        p.active = false;
        p.done = true;
        p.cancelled = was_cancelled;
        p.phase = if was_cancelled {
            "cancelled".to_string()
        } else {
            "done".to_string()
        };
        cb(p);
        p.clone()
    };

    Ok(final_prog)
}

async fn ingest_pulled_android_bytes(
    store: &Arc<AsyncMutex<MessageStore>>,
    vault: &Arc<MediaVault>,
    job: &AdbPullJob,
    raw_bytes: Vec<u8>,
    sync_to_gdrive: bool,
    cancel_flag: &AtomicBool,
) -> Result<()> {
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
    let kind = infer_media_kind_for_bytes(&job.cand.msg_type, remote_file_name, &mime);
    let orig_name_raw = job
        .cand
        .attachment_name
        .as_deref()
        .or(remote_file_name);
    let is_video_cand = job.category == AdbMediaCategory::Video;
    let photo_thumb_alias = if is_video_cand { None } else { thumb_url_opt };

    let obj = if mime == "image/jxl" {
        let decoded = tokio::task::spawn_blocking(move || {
            transcode_jxl_bytes_to_webview_image(&raw_bytes)
        })
        .await
        .map_err(|e| anyhow!("Tác vụ giải mã JXL bị hủy: {e}"))??;
        if cancel_flag.load(Ordering::Acquire) {
            bail!("CANCELLED");
        }
        let (img_bytes, out_mime) = decoded;
        let clean_name = rewrite_jxl_display_name(orig_name_raw, out_mime);
        vault
            .ingest_relinked_bytes(
                store,
                &img_bytes,
                "photo",
                out_mime,
                Some(url),
                Some((job.cand.thread_id.as_str(), job.cand.msg_id.as_str())),
                clean_name.as_deref(),
                job.cdn_expired,
                photo_thumb_alias,
            )
            .await?
    } else {
        vault
            .ingest_relinked_bytes(
                store,
                &raw_bytes,
                kind,
                &mime,
                Some(url),
                Some((job.cand.thread_id.as_str(), job.cand.msg_id.as_str())),
                orig_name_raw,
                job.cdn_expired,
                photo_thumb_alias,
            )
            .await?
    };

    if !sync_to_gdrive {
        let guard = store.lock().await;
        let _ = guard.set_media_cloud_excluded(&obj.sha256, true);
    } else {
        let guard = store.lock().await;
        let _ = guard.set_media_cloud_excluded(&obj.sha256, false);
    }

    Ok(())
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
            Some((AdbMediaCategory::Photo, cache_paths[0].clone()))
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
        assert_eq!(
            idx.match_candidate(&file_cand, true, true, true),
            Some((AdbMediaCategory::File, media_paths[3].clone()))
        );
    }
}
