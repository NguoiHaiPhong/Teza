//! Auto-detection and safe local relinking of unencrypted Zalo PC media folders
//! (`ZaloDownloads` and `Zalo Received Files`) into Teza's encrypted [`MediaVault`].
//!
//! Security & privacy invariants:
//! - NEVER reads SQLite databases, WAL/SHM files, key files, cookies, or account configs.
//! - ONLY scans plain media/document files inside explicitly discovered or user-selected folders
//!   (explicitly skipping internal UI/sticker caches and obfuscated `fileNoise` directories).
//! - Uses deterministic multi-tier matching (`z<msgId>_*` / `video/<msgId>` -> URL basename /
//!   hash stem -> `(filename, size)` and optional MD5 checksum) before ingesting into `MediaVault`.
//! - Transcodes Zalo PC's JPEG XL (`.jxl`) cached photos into WebView2-compatible JPEG/PNG in
//!   pure Rust (`jxl-oxide` + `jpeg-encoder` / `png`) so restored images render natively.

use anyhow::{anyhow, bail, Result};
use md5::{Digest as _, Md5};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use tokio::sync::Mutex as AsyncMutex;

use crate::chat::parser::clean_group_id;
use crate::media_vault::{mime_from_extension_safe, sniff_mime_from_bytes, MediaVault};
use crate::store::MessageStore;

/// Maximum number of local files indexed in one relink scan to keep memory bounded.
const MAX_INDEXED_FILES: usize = 250_000;
/// Maximum single local file size ingested into MediaVault during relink (512 MiB).
const MAX_RELINK_FILE_BYTES: u64 = 512 * 1024 * 1024;
/// Maximum raw `.jxl` file size decoded in RAM during transcoding (64 MiB).
const MAX_JXL_SOURCE_BYTES: u64 = 64 * 1024 * 1024;
/// Maximum decoded JXL image dimensions / pixel budget (anti-OOM).
const MAX_JXL_DIMENSION: usize = 16_384;
const MAX_JXL_PIXELS: u64 = 64_000_000;
/// Maximum directory depth when scanning local media folders.
const MAX_SCAN_DEPTH: usize = 6;

/// Extensions explicitly excluded from local media relinking (databases, keys, configs, logs).
const EXCLUDED_EXTENSIONS: &[&str] = &[
    "db", "db-wal", "db-shm", "sqlite", "sqlite3", "sqlite-wal", "sqlite-shm", "wal", "shm",
    "ldb", "log", "key", "pem", "p12", "pfx", "cookie", "cookies", "tmp", "part", "crdownload",
    "ini", "cfg", "lock", "manifest", "asar", "exe", "dll", "msi", "bat", "cmd", "ps1", "vbs",
    "rescache",
];

/// Internal Zalo PC cache/UI subdirectories skipped during scan & count so real user media
/// isn't buried under tens of thousands of sticker/icon/template/obfuscated cache files.
const EXCLUDED_SUBDIRS: &[&str] = &[
    "temp",
    "tmp",
    "cache_db",
    "cache",
    "resource",
    "zinstant",
    "filenoise",
    "richthumb",
    "filethumb",
    "sticker",
];

const FOLDER_HINT_UNKNOWN: u8 = 0;
const FOLDER_HINT_PHOTO: u8 = 1;
const FOLDER_HINT_VIDEO: u8 = 2;
const FOLDER_HINT_VOICE: u8 = 3;
const FOLDER_HINT_FILE: u8 = 4;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedZaloMediaDirDto {
    pub path: String,
    pub label: String,
    pub kind: String,
    pub estimated_files: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct LocalMediaRelinkProgressDto {
    pub phase: String,
    pub scanned_files: usize,
    pub checked_messages: usize,
    pub total_messages: usize,
    pub already_cached: usize,
    pub relinked: usize,
    pub skipped_unmatched: usize,
    pub errors: usize,
    pub done: bool,
}

#[derive(Debug, Clone)]
pub struct MediaRelinkCandidate {
    pub thread_id: String,
    pub msg_id: String,
    pub cli_msg_id: Option<String>,
    pub msg_type: String,
    pub attachment_url: String,
    pub attachment_name: Option<String>,
    pub thumb_url: Option<String>,
}

#[derive(Debug, Clone)]
struct IndexedLocalFile {
    path: PathBuf,
    size: u64,
    lower_name: String,
    lower_stem: String,
    parent_hint: String,
    folder_kind_hint: u8,
}

#[derive(Default)]
pub struct LocalMediaIndex {
    files: Vec<IndexedLocalFile>,
    by_msg_id: HashMap<String, Vec<usize>>,
    by_basename: HashMap<String, Vec<usize>>,
    by_stem: HashMap<String, Vec<usize>>,
    by_name_and_size: HashMap<(String, u64), Vec<usize>>,
    by_md5_cache: HashMap<usize, String>,
}

impl LocalMediaIndex {
    pub fn file_count(&self) -> usize {
        self.files.len()
    }

    pub fn build(dirs: &[PathBuf]) -> Self {
        let mut index = Self::default();
        let mut seen_paths = HashSet::<String>::new();
        for dir in dirs {
            if !dir.is_dir() {
                continue;
            }
            index.walk_dir(dir, 0, FOLDER_HINT_UNKNOWN, &mut seen_paths);
            if index.files.len() >= MAX_INDEXED_FILES {
                break;
            }
        }
        index
    }

    fn walk_dir(
        &mut self,
        dir: &Path,
        depth: usize,
        inherited_hint: u8,
        seen_paths: &mut HashSet<String>,
    ) {
        if depth > MAX_SCAN_DEPTH || self.files.len() >= MAX_INDEXED_FILES {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if self.files.len() >= MAX_INDEXED_FILES {
                break;
            }
            let path = entry.path();
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            // Never follow symlinks / junction points to prevent escaping user media directories
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                let dname = entry.file_name().to_string_lossy().to_ascii_lowercase();
                if dname.starts_with('.') || EXCLUDED_SUBDIRS.contains(&dname.as_str()) {
                    continue;
                }
                let next_hint = match dname.as_str() {
                    "picture" | "photo" | "image" | "images" => FOLDER_HINT_PHOTO,
                    "video" | "videos" => FOLDER_HINT_VIDEO,
                    "voice" | "audio" => FOLDER_HINT_VOICE,
                    "file" | "files" => FOLDER_HINT_FILE,
                    _ => inherited_hint,
                };
                self.walk_dir(&path, depth + 1, next_hint, seen_paths);
                continue;
            }
            if !ft.is_file() {
                continue;
            }
            let ext_lower = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.trim().to_ascii_lowercase())
                .unwrap_or_default();
            if EXCLUDED_EXTENSIONS.contains(&ext_lower.as_str()) {
                continue;
            }
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            let size = meta.len();
            if size == 0 || size > MAX_RELINK_FILE_BYTES {
                continue;
            }
            let canon_key = path.to_string_lossy().to_ascii_lowercase();
            if !seen_paths.insert(canon_key) {
                continue;
            }
            let Some(file_name) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let lower_name = file_name.trim().to_ascii_lowercase();
            if lower_name.is_empty() || lower_name.starts_with('.') {
                continue;
            }
            let lower_stem = file_stem_lower(&lower_name);
            let parent_hint = path
                .parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();

            let idx = self.files.len();
            self.files.push(IndexedLocalFile {
                path,
                size,
                lower_name: lower_name.clone(),
                lower_stem: lower_stem.clone(),
                parent_hint,
                folder_kind_hint: inherited_hint,
            });

            // 1a. Zalo PC photo naming convention `z<msgId>_<rest>` (e.g. `z6760797864186_<md5>.jxl`)
            if let Some((msg_id_key, rest)) = parse_zalo_pc_prefixed_filename(&lower_name) {
                self.by_msg_id.entry(msg_id_key).or_default().push(idx);
                if !rest.is_empty() {
                    self.by_basename.entry(rest.clone()).or_default().push(idx);
                    let rest_stem = file_stem_lower(&rest);
                    if is_strong_hash_or_unique_stem(&rest_stem) {
                        self.by_stem.entry(rest_stem).or_default().push(idx);
                    }
                }
            }
            // 1b. Zalo PC extensionless numeric `video/<msgId>` (or `video/group/<msgId>`)
            else if ext_lower.is_empty()
                && lower_name.len() >= 8
                && lower_name.chars().all(|c| c.is_ascii_digit())
            {
                self.by_msg_id
                    .entry(lower_name.clone())
                    .or_default()
                    .push(idx);
            }

            // 2. Plain filename, stem (cross-extension `.jpg` <-> `.jxl` / extensionless MD5), and `(filename, size)`
            if is_strong_hash_or_unique_stem(&lower_stem) {
                self.by_stem.entry(lower_stem).or_default().push(idx);
            }
            self.by_basename
                .entry(lower_name.clone())
                .or_default()
                .push(idx);
            self.by_name_and_size
                .entry((lower_name, size))
                .or_default()
                .push(idx);
        }
    }

    fn file_md5_hex(&mut self, idx: usize) -> Option<String> {
        if let Some(cached) = self.by_md5_cache.get(&idx) {
            return Some(cached.clone());
        }
        let path = self.files.get(idx)?.path.clone();
        let mut f = fs::File::open(&path).ok()?;
        let mut hasher = Md5::new();
        let mut buf = [0u8; 64 * 1024];
        loop {
            let n = f.read(&mut buf).ok()?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        let hex = format!("{:x}", hasher.finalize());
        self.by_md5_cache.insert(idx, hex.clone());
        Some(hex)
    }

    /// Resolve the best matching local file path for a media message candidate.
    pub fn find_match(
        &mut self,
        cand: &MediaRelinkCandidate,
        expected_size: Option<u64>,
        expected_md5: Option<&str>,
    ) -> Option<PathBuf> {
        let clean_tid = clean_group_id(&cand.thread_id).to_ascii_lowercase();
        let group_folder_hint = format!("{clean_tid}_group");
        let url_base = extract_url_basename_lower(&cand.attachment_url);
        let url_stem = url_base.as_deref().map(file_stem_lower);
        let cand_kind_hint = candidate_folder_kind_hint(&cand.msg_type);

        // Tier 1: Exact `z<msgId>_*` or extensionless `video/<msgId>` match (also checks `cli_msg_id`)
        for id_key in [Some(cand.msg_id.as_str()), cand.cli_msg_id.as_deref()]
            .into_iter()
            .flatten()
        {
            let clean_id = id_key.trim().to_ascii_lowercase();
            if clean_id.is_empty() || clean_id == "0" {
                continue;
            }
            if let Some(indices) = self.by_msg_id.get(&clean_id) {
                let best = indices.iter().copied().max_by_key(|&idx| {
                    let f = &self.files[idx];
                    let mut score = 0i32;
                    if f.parent_hint == clean_tid || f.parent_hint == group_folder_hint {
                        score += 4;
                    }
                    if cand_kind_hint != FOLDER_HINT_UNKNOWN
                        && f.folder_kind_hint == cand_kind_hint
                    {
                        score += 5;
                    }
                    if let Some(ref ub) = url_base {
                        if f.lower_name.ends_with(ub.as_str()) {
                            score += 8;
                        }
                    }
                    if let Some(ref us) = url_stem {
                        if us.len() >= 12
                            && (f.lower_stem == *us || f.lower_stem.ends_with(us.as_str()))
                        {
                            score += 6;
                        }
                    }
                    if expected_size.is_some_and(|sz| f.size == sz) {
                        score += 2;
                    }
                    score
                });
                if let Some(idx) = best {
                    return Some(self.files[idx].path.clone());
                }
            }
        }

        // Tier 2a: Unique URL basename match (e.g. `.../8f4a2e1b.jpg` -> `8f4a2e1b.jpg`)
        if let Some(ref ub) = url_base {
            if ub.len() >= 8 && !is_generic_basename(ub) {
                if let Some(indices) = self.by_basename.get(ub).cloned() {
                    if indices.len() == 1 {
                        return Some(self.files[indices[0]].path.clone());
                    }
                    if let Some(md5) = expected_md5 {
                        for idx in &indices {
                            if self.file_md5_hex(*idx).as_deref() == Some(md5) {
                                return Some(self.files[*idx].path.clone());
                            }
                        }
                    }
                    if let Some(sz) = expected_size {
                        let by_sz: Vec<usize> = indices
                            .into_iter()
                            .filter(|&idx| self.files[idx].size == sz)
                            .collect();
                        if by_sz.len() == 1 {
                            return Some(self.files[by_sz[0]].path.clone());
                        }
                    }
                }
            }
        }

        // Tier 2b: Cross-extension / extensionless strong stem match
        // (e.g. CDN URL `.../<32-hex>.jpg` -> `picture/<tid>/z<id>_<32-hex>.jxl` or `file/<32-hex>`)
        if let Some(ref us) = url_stem {
            if is_strong_hash_or_unique_stem(us) {
                if let Some(indices) = self.by_stem.get(us).cloned() {
                    if indices.len() == 1 {
                        return Some(self.files[indices[0]].path.clone());
                    }
                    let best = indices.iter().copied().max_by_key(|&idx| {
                        let f = &self.files[idx];
                        let mut score = 0i32;
                        if f.parent_hint == clean_tid || f.parent_hint == group_folder_hint {
                            score += 4;
                        }
                        if cand_kind_hint != FOLDER_HINT_UNKNOWN
                            && f.folder_kind_hint == cand_kind_hint
                        {
                            score += 5;
                        }
                        score
                    });
                    if let Some(idx) = best {
                        return Some(self.files[idx].path.clone());
                    }
                }
            }
        }

        // Tier 3: Attachment filename match (`Zalo Received Files` / `ZaloDownloads/file`)
        if let Some(att_name) = cand
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("teza-") && !s.starts_with("sticker:"))
        {
            let lower_att = att_name.to_ascii_lowercase();
            if let Some(sz) = expected_size {
                if let Some(indices) = self.by_name_and_size.get(&(lower_att.clone(), sz)).cloned()
                {
                    if indices.len() == 1 {
                        return Some(self.files[indices[0]].path.clone());
                    }
                    if let Some(md5) = expected_md5 {
                        for idx in indices {
                            if self.file_md5_hex(idx).as_deref() == Some(md5) {
                                return Some(self.files[idx].path.clone());
                            }
                        }
                    }
                }
            }
            if !is_generic_basename(&lower_att) {
                if let Some(indices) = self.by_basename.get(&lower_att).cloned() {
                    if let Some(md5) = expected_md5 {
                        for idx in &indices {
                            if self.file_md5_hex(*idx).as_deref() == Some(md5) {
                                return Some(self.files[*idx].path.clone());
                            }
                        }
                    }
                    // Safe unique filename match for user documents (`BaoCao_Q3_2024.xlsx`)
                    if indices.len() == 1 && lower_att.len() >= 6 {
                        return Some(self.files[indices[0]].path.clone());
                    }
                }
            }
        }

        None
    }
}

fn candidate_folder_kind_hint(msg_type: &str) -> u8 {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.contains("photo") || mt.contains("doodle") || mt == "chat.gif" || mt == "2" {
        FOLDER_HINT_PHOTO
    } else if mt.contains("video") || mt == "44" || mt == "18" {
        FOLDER_HINT_VIDEO
    } else if mt.contains("voice") || mt == "3" || mt == "31" {
        FOLDER_HINT_VOICE
    } else if mt.contains("file") || mt == "46" {
        FOLDER_HINT_FILE
    } else {
        FOLDER_HINT_UNKNOWN
    }
}

fn file_stem_lower(lower_name: &str) -> String {
    match lower_name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() && !ext.is_empty() && ext.len() <= 8 => {
            stem.to_string()
        }
        _ => lower_name.to_string(),
    }
}

fn is_strong_hash_or_unique_stem(stem: &str) -> bool {
    if stem.len() < 12 || is_generic_basename(stem) {
        return false;
    }
    // 16..=64 hex hashes (MD5/SHA-1/SHA-256) or long opaque Zalo photo stems (`a1b2c3...`)
    let is_hex = stem.len() >= 16 && stem.chars().all(|c| c.is_ascii_hexdigit());
    if is_hex {
        return true;
    }
    // Or hyphenated UUID / token with both letters and digits
    let has_alpha = stem.chars().any(|c| c.is_ascii_alphabetic());
    let has_digit = stem.chars().any(|c| c.is_ascii_digit());
    stem.len() >= 20 && has_alpha && has_digit
}

fn parse_zalo_pc_prefixed_filename(lower_name: &str) -> Option<(String, String)> {
    let rest_after_z = lower_name.strip_prefix('z')?;
    let (id_part, tail) = rest_after_z.split_once('_')?;
    if id_part.len() >= 6 && id_part.chars().all(|c| c.is_ascii_digit()) {
        Some((id_part.to_string(), tail.to_string()))
    } else {
        None
    }
}

fn extract_url_basename_lower(url: &str) -> Option<String> {
    let parsed = reqwest::Url::parse(url.trim()).ok()?;
    let seg = parsed.path_segments()?.next_back()?.trim();
    if seg.is_empty() || seg == "webpc" {
        return None;
    }
    Some(seg.to_ascii_lowercase())
}

fn is_generic_basename(lower: &str) -> bool {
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
            | "image"
            | "photo"
            | "video"
            | "voice"
            | "default"
    )
}

fn quick_count_media_files(dir: &Path, depth: usize, cap: usize) -> usize {
    if depth > 4 {
        return 0;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0usize;
    for entry in entries.flatten() {
        if total >= cap {
            break;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() {
            continue;
        }
        let name_lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name_lower.starts_with('.') {
            continue;
        }
        if ft.is_dir() {
            if EXCLUDED_SUBDIRS.contains(&name_lower.as_str()) {
                continue;
            }
            total += quick_count_media_files(&entry.path(), depth + 1, cap.saturating_sub(total));
        } else if ft.is_file() {
            let ext = entry
                .path()
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            if !EXCLUDED_EXTENSIONS.contains(&ext.as_str()) {
                total += 1;
            }
        }
    }
    total
}

/// Auto-detect standard Zalo PC unencrypted media directories:
/// - `%USERPROFILE%\Documents\Zalo Received Files` (+ OneDrive variants)
/// - `%APPDATA%\ZaloData\media\<account>\ZaloDownloads` (modern Zalo PC)
/// - `%LocalAppData%\ZaloPC\<account>\ZaloDownloads` (legacy Zalo PC)
///
/// Strictly inspects ONLY media folders — never touches encrypted SQLite DBs, keys, or cookies.
pub fn detect_local_zalo_media_dirs() -> Vec<DetectedZaloMediaDirDto> {
    let mut out = Vec::new();
    let mut seen = HashSet::<String>::new();

    let mut push_if_exists = |path: PathBuf, label: String, kind: &str| {
        if !path.is_dir() {
            return;
        }
        let key = path.to_string_lossy().to_ascii_lowercase();
        if !seen.insert(key) {
            return;
        }
        let estimated_files = quick_count_media_files(&path, 0, 50_000);
        out.push(DetectedZaloMediaDirDto {
            path: path.to_string_lossy().into_owned(),
            label,
            kind: kind.to_string(),
            estimated_files,
        });
    };

    // 1. User Documents\Zalo Received Files (and OneDrive Documents if redirected)
    if let Some(home) = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
    {
        push_if_exists(
            home.join("Documents").join("Zalo Received Files"),
            "Zalo Received Files (Documents)".to_string(),
            "zalo_received_files",
        );
    }
    for env_key in ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"] {
        if let Some(od) = std::env::var_os(env_key).map(PathBuf::from) {
            push_if_exists(
                od.join("Documents").join("Zalo Received Files"),
                "Zalo Received Files (OneDrive)".to_string(),
                "zalo_received_files",
            );
        }
    }

    // 2. Modern Zalo PC: `%APPDATA%\ZaloData\media\<account_dir>\ZaloDownloads`
    if let Some(roaming_app) = std::env::var_os("APPDATA").map(PathBuf::from) {
        let zalo_media_root = roaming_app.join("ZaloData").join("media");
        if let Ok(entries) = fs::read_dir(&zalo_media_root) {
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if !ft.is_dir() || ft.is_symlink() {
                    continue;
                }
                let downloads = entry.path().join("ZaloDownloads");
                if downloads.is_dir() {
                    let acct_tag = entry.file_name().to_string_lossy().into_owned();
                    let short_tag: String = acct_tag.chars().take(10).collect();
                    push_if_exists(
                        downloads,
                        format!("ZaloDownloads ({short_tag})"),
                        "zalo_downloads",
                    );
                }
            }
        }
    }

    // 3. Legacy Zalo PC: `%LocalAppData%\ZaloPC\<account_dir>\ZaloDownloads`
    if let Some(local_app) = std::env::var_os("LOCALAPPDATA").map(PathBuf::from) {
        let zalo_pc_root = local_app.join("ZaloPC");
        if let Ok(entries) = fs::read_dir(&zalo_pc_root) {
            for entry in entries.flatten() {
                let Ok(ft) = entry.file_type() else {
                    continue;
                };
                if !ft.is_dir() || ft.is_symlink() {
                    continue;
                }
                let downloads = entry.path().join("ZaloDownloads");
                if downloads.is_dir() {
                    let acct_tag = entry.file_name().to_string_lossy().into_owned();
                    let short_tag: String = acct_tag.chars().take(10).collect();
                    push_if_exists(
                        downloads,
                        format!("ZaloDownloads ({short_tag})"),
                        "zalo_downloads",
                    );
                }
            }
        }
    }

    // Sort folders with files first
    out.sort_by_key(|a| std::cmp::Reverse(a.estimated_files));
    out
}

fn infer_media_kind_for_vault(msg_type: &str, path: &Path, mime: &str) -> &'static str {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.contains("photo") || mt.contains("doodle") || mt == "chat.gif" || mt == "2" {
        return "photo";
    }
    if mt.contains("video") || mt == "44" || mt == "18" {
        return "video";
    }
    if mt.contains("voice") || mt == "3" || mt == "31" {
        return "voice";
    }
    if mt.contains("file") || mt == "46" {
        return "file";
    }
    if mime.starts_with("image/") {
        return "photo";
    }
    if mime.starts_with("video/") {
        return "video";
    }
    if mime.starts_with("audio/") {
        return "voice";
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "jxl" => "photo",
        "mp4" | "mov" | "mkv" | "webm" => "video",
        "aac" | "m4a" | "mp3" | "ogg" | "opus" | "wav" | "amr" => "voice",
        _ => "file",
    }
}

fn is_jxl_magic(head: &[u8]) -> bool {
    // ISOBMFF JPEG XL container signature
    if head.starts_with(&[
        0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A,
    ]) {
        return true;
    }
    // Bare JPEG XL codestream (`FF 0A`)
    head.len() >= 2 && head[0] == 0xFF && head[1] == 0x0A
}

fn is_jxl_local_file(path: &Path, head: &[u8]) -> bool {
    let ext_is_jxl = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("jxl"));
    if ext_is_jxl {
        return true;
    }
    is_jxl_magic(head)
}

fn read_head_bytes(path: &Path) -> Vec<u8> {
    let Ok(mut f) = fs::File::open(path) else {
        return Vec::new();
    };
    let mut head = [0u8; 64];
    let n = f.read(&mut head).unwrap_or(0);
    head[..n].to_vec()
}

fn detect_mime_for_local_file(path: &Path, head: &[u8]) -> String {
    if is_jxl_local_file(path, head) {
        return "image/jxl".to_string();
    }
    if let Some(sniffed) = sniff_mime_from_bytes(head) {
        return sniffed.to_string();
    }
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        if let Some(m) = mime_from_extension_safe(ext) {
            return m.to_string();
        }
    }
    "application/octet-stream".to_string()
}

/// Decode a local JPEG XL (`.jxl`) image into a WebView2/Chromium-native JPEG (opaque) or PNG (alpha)
/// using pure Rust (`jxl-oxide` + `jpeg-encoder` / `png`) with strict memory bounds.
pub fn transcode_jxl_to_webview_image(path: &Path) -> Result<(Vec<u8>, &'static str)> {
    let meta = fs::metadata(path)?;
    if meta.len() == 0 || meta.len() > MAX_JXL_SOURCE_BYTES {
        bail!(
            "Tệp JXL có kích thước không hợp lệ ({} byte)",
            meta.len()
        );
    }
    let image = jxl_oxide::JxlImage::builder()
        .open(path)
        .map_err(|e| anyhow!("Không mở được ảnh JXL: {e}"))?;
    let width = image.width() as usize;
    let height = image.height() as usize;
    if width == 0
        || height == 0
        || width > MAX_JXL_DIMENSION
        || height > MAX_JXL_DIMENSION
        || (width as u64).saturating_mul(height as u64) > MAX_JXL_PIXELS
    {
        bail!("Kích thước ảnh JXL vượt giới hạn an toàn ({width}x{height})");
    }

    let render = image
        .render_frame(0)
        .map_err(|e| anyhow!("Không giải mã được khung ảnh JXL: {e}"))?;
    let fb = render.image_all_channels();
    let fb_w = fb.width();
    let fb_h = fb.height();
    let channels = fb.channels();
    let samples = fb.buf();
    let pixel_count = fb_w.saturating_mul(fb_h);
    if fb_w == 0 || fb_h == 0 || samples.len() < pixel_count.saturating_mul(channels) {
        bail!("Bộ đệm ảnh JXL giải mã không hợp lệ");
    }

    let to_u8 = |v: f32| -> u8 { (v.clamp(0.0, 1.0) * 255.0 + 0.5) as u8 };

    match channels {
        1 => {
            let mut luma = Vec::with_capacity(pixel_count);
            for &s in &samples[..pixel_count] {
                luma.push(to_u8(s));
            }
            let mut out = Vec::new();
            let encoder = jpeg_encoder::Encoder::new(&mut out, 90);
            encoder
                .encode(&luma, fb_w as u16, fb_h as u16, jpeg_encoder::ColorType::Luma)
                .map_err(|e| anyhow!("Mã hóa JPEG từ JXL lỗi: {e}"))?;
            Ok((out, "image/jpeg"))
        }
        3 => {
            let mut rgb = Vec::with_capacity(pixel_count * 3);
            for &s in &samples[..pixel_count * 3] {
                rgb.push(to_u8(s));
            }
            let mut out = Vec::new();
            let encoder = jpeg_encoder::Encoder::new(&mut out, 90);
            encoder
                .encode(&rgb, fb_w as u16, fb_h as u16, jpeg_encoder::ColorType::Rgb)
                .map_err(|e| anyhow!("Mã hóa JPEG từ JXL lỗi: {e}"))?;
            Ok((out, "image/jpeg"))
        }
        2 => {
            let (pairs, _) = samples[..pixel_count * 2].as_chunks::<2>();
            let has_alpha = pairs.iter().any(|px| to_u8(px[1]) < 255);
            if !has_alpha {
                let mut luma = Vec::with_capacity(pixel_count);
                for px in pairs {
                    luma.push(to_u8(px[0]));
                }
                let mut out = Vec::new();
                let encoder = jpeg_encoder::Encoder::new(&mut out, 90);
                encoder
                    .encode(&luma, fb_w as u16, fb_h as u16, jpeg_encoder::ColorType::Luma)
                    .map_err(|e| anyhow!("Mã hóa JPEG từ JXL lỗi: {e}"))?;
                Ok((out, "image/jpeg"))
            } else {
                let mut ga = Vec::with_capacity(pixel_count * 2);
                for &s in &samples[..pixel_count * 2] {
                    ga.push(to_u8(s));
                }
                let mut out = Vec::new();
                {
                    let mut encoder = png::Encoder::new(&mut out, fb_w as u32, fb_h as u32);
                    encoder.set_color(png::ColorType::GrayscaleAlpha);
                    encoder.set_depth(png::BitDepth::Eight);
                    let mut writer = encoder
                        .write_header()
                        .map_err(|e| anyhow!("Ghi header PNG lỗi: {e}"))?;
                    writer
                        .write_image_data(&ga)
                        .map_err(|e| anyhow!("Ghi dữ liệu PNG lỗi: {e}"))?;
                }
                Ok((out, "image/png"))
            }
        }
        c if c >= 4 => {
            let has_alpha = samples[..pixel_count * c]
                .chunks_exact(c)
                .any(|px| to_u8(px[3]) < 255);
            if !has_alpha {
                let mut rgb = Vec::with_capacity(pixel_count * 3);
                for px in samples[..pixel_count * c].chunks_exact(c) {
                    rgb.push(to_u8(px[0]));
                    rgb.push(to_u8(px[1]));
                    rgb.push(to_u8(px[2]));
                }
                let mut out = Vec::new();
                let encoder = jpeg_encoder::Encoder::new(&mut out, 90);
                encoder
                    .encode(&rgb, fb_w as u16, fb_h as u16, jpeg_encoder::ColorType::Rgb)
                    .map_err(|e| anyhow!("Mã hóa JPEG từ JXL lỗi: {e}"))?;
                Ok((out, "image/jpeg"))
            } else {
                let mut rgba = Vec::with_capacity(pixel_count * 4);
                for px in samples[..pixel_count * c].chunks_exact(c) {
                    rgba.push(to_u8(px[0]));
                    rgba.push(to_u8(px[1]));
                    rgba.push(to_u8(px[2]));
                    rgba.push(to_u8(px[3]));
                }
                let mut out = Vec::new();
                {
                    let mut encoder = png::Encoder::new(&mut out, fb_w as u32, fb_h as u32);
                    encoder.set_color(png::ColorType::Rgba);
                    encoder.set_depth(png::BitDepth::Eight);
                    let mut writer = encoder
                        .write_header()
                        .map_err(|e| anyhow!("Ghi header PNG lỗi: {e}"))?;
                    writer
                        .write_image_data(&rgba)
                        .map_err(|e| anyhow!("Ghi dữ liệu PNG lỗi: {e}"))?;
                }
                Ok((out, "image/png"))
            }
        }
        other => bail!("Số kênh màu JXL không được hỗ trợ ({other})"),
    }
}

fn rewrite_jxl_display_name(raw_name: Option<&str>, target_mime: &str) -> Option<String> {
    let name = raw_name?.trim();
    if name.is_empty() {
        return None;
    }
    let ext = if target_mime == "image/png" {
        "png"
    } else {
        "jpg"
    };
    if let Some(stem) = name
        .strip_suffix(".jxl")
        .or_else(|| name.strip_suffix(".JXL"))
    {
        return Some(format!("{stem}.{ext}"));
    }
    Some(name.to_string())
}

/// Scan `dirs`, match uncached media messages in `store`, and ingest matched local files into `vault`.
pub async fn relink_local_media_into_vault<F>(
    store: &Arc<AsyncMutex<MessageStore>>,
    vault: &Arc<MediaVault>,
    dirs: Vec<PathBuf>,
    candidates: Vec<MediaRelinkCandidate>,
    mut on_progress: F,
) -> Result<LocalMediaRelinkProgressDto>
where
    F: FnMut(&LocalMediaRelinkProgressDto),
{
    let total_messages = candidates.len();
    let mut prog = LocalMediaRelinkProgressDto {
        phase: "scanning".to_string(),
        total_messages,
        ..Default::default()
    };
    on_progress(&prog);

    let mut index = tokio::task::spawn_blocking(move || LocalMediaIndex::build(&dirs))
        .await
        .map_err(|e| anyhow!("Quét thư mục media bị hủy: {e}"))?;
    prog.scanned_files = index.file_count();
    prog.phase = "matching".to_string();
    on_progress(&prog);

    if prog.scanned_files == 0 || candidates.is_empty() {
        prog.phase = "done".to_string();
        prog.done = true;
        on_progress(&prog);
        return Ok(prog);
    }

    for (i, cand) in candidates.iter().enumerate() {
        prog.checked_messages = i + 1;
        let url = cand.attachment_url.trim();
        if url.is_empty() {
            prog.skipped_unmatched += 1;
            continue;
        }
        // Skip messages already cached locally in Teza's MediaVault
        if vault.lookup_local_by_url(store, url).await.ok().flatten().is_some() {
            prog.already_cached += 1;
            if i % 25 == 0 {
                on_progress(&prog);
            }
            continue;
        }
        let matched = index.find_match(cand, None, None);
        if let Some(local_path) = matched {
            let head = read_head_bytes(&local_path);
            let mime = detect_mime_for_local_file(&local_path, &head);
            let kind = infer_media_kind_for_vault(&cand.msg_type, &local_path, &mime);
            let orig_name_raw = cand
                .attachment_name
                .as_deref()
                .or_else(|| local_path.file_name().and_then(|s| s.to_str()));

            let ingest_res = if mime == "image/jxl" {
                let jxl_path = local_path.clone();
                let decoded = tokio::task::spawn_blocking(move || {
                    transcode_jxl_to_webview_image(&jxl_path)
                })
                .await
                .map_err(|e| anyhow!("Tác vụ giải mã JXL bị hủy: {e}"))
                .and_then(|r| r);
                match decoded {
                    Ok((img_bytes, out_mime)) => {
                        let clean_name = rewrite_jxl_display_name(orig_name_raw, out_mime);
                        vault
                            .ingest_bytes(
                                store,
                                &img_bytes,
                                "photo",
                                out_mime,
                                Some(url),
                                Some((cand.thread_id.as_str(), cand.msg_id.as_str())),
                                clean_name.as_deref(),
                            )
                            .await
                    }
                    Err(e) => Err(e),
                }
            } else {
                vault
                    .ingest_local_file(
                        store,
                        &local_path,
                        kind,
                        &mime,
                        Some(url),
                        Some((cand.thread_id.as_str(), cand.msg_id.as_str())),
                        orig_name_raw,
                    )
                    .await
            };

            match ingest_res {
                Ok(_) => prog.relinked += 1,
                Err(_) => prog.errors += 1,
            }
        } else {
            prog.skipped_unmatched += 1;
        }
        if i % 15 == 0 {
            on_progress(&prog);
        }
    }

    prog.phase = "done".to_string();
    prog.done = true;
    on_progress(&prog);
    Ok(prog)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_zalo_pc_msg_id_prefixed_filenames_and_matches_tiered_candidates() {
        let tmp = std::env::temp_dir().join(format!(
            "teza_sync2_media_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let pic_dir = tmp.join("ZaloDownloads").join("picture").join("554433_group");
        let vid_dir = tmp.join("ZaloDownloads").join("video").join("group");
        let file_dir = tmp.join("ZaloDownloads").join("file");
        let rec_dir = tmp.join("Zalo Received Files");
        let res_dir = tmp.join("ZaloDownloads").join("resource");
        let noise_dir = tmp.join("ZaloDownloads").join("fileNoise");
        fs::create_dir_all(&pic_dir).unwrap();
        fs::create_dir_all(&vid_dir).unwrap();
        fs::create_dir_all(&file_dir).unwrap();
        fs::create_dir_all(&rec_dir).unwrap();
        fs::create_dir_all(&res_dir).unwrap();
        fs::create_dir_all(&noise_dir).unwrap();

        let photo_path = pic_dir.join("z777888999_67136e620162926e95e93dc4bc685889.jxl");
        fs::write(&photo_path, b"\xff\x0a\x1a\x49dummy-jxl-payload").unwrap();
        let vid_path = vid_dir.join("6443429990142");
        fs::write(&vid_path, b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x01").unwrap();
        let md5_file_path = file_dir.join("0657e35a080aaeaa870a1660c07d05d0");
        fs::write(&md5_file_path, b"\x89PNG\r\n\x1a\nfake-png").unwrap();
        let doc_path = rec_dir.join("BaoCao_Q4_2024.xlsx");
        fs::write(&doc_path, b"PK\x03\x04fake-xlsx-content-123456").unwrap();

        // Excluded DB, .rescache, UI resource/, and XOR-obfuscated fileNoise/ MUST all be ignored
        fs::write(tmp.join("ZaloDownloads").join("secret.db"), b"SQLite format 3\0").unwrap();
        fs::write(pic_dir.join(".rescache"), b"cache").unwrap();
        fs::write(res_dir.join("sticker_icon.png"), b"\x89PNG").unwrap();
        fs::write(noise_dir.join("01af26b366cea3ec586499ade629c7a9"), b"\xc3\xd8\x90\x97").unwrap();

        let mut idx = LocalMediaIndex::build(std::slice::from_ref(&tmp));
        assert_eq!(idx.file_count(), 4);

        // 1. Photo matched by msgId (z<msgId>_*.jxl)
        let photo_cand = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "777888999".to_string(),
            cli_msg_id: None,
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/pic/67136e620162926e95e93dc4bc685889.jpg"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
        };
        assert_eq!(idx.find_match(&photo_cand, None, None), Some(photo_path.clone()));

        // 2. Photo matched cross-extension by 32-hex hash stem even with different msgId (.jpg URL -> .jxl local file)
        let photo_by_stem = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "111222333".to_string(),
            cli_msg_id: None,
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/pic/67136e620162926e95e93dc4bc685889.jpg"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
        };
        assert_eq!(idx.find_match(&photo_by_stem, None, None), Some(photo_path));

        // 3. Extensionless numeric video/<msgId> match
        let vid_cand = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "6443429990142".to_string(),
            cli_msg_id: None,
            msg_type: "chat.video.msg".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/video/expired.mp4".to_string(),
            attachment_name: None,
            thumb_url: None,
        };
        assert_eq!(idx.find_match(&vid_cand, None, None), Some(vid_path.clone()));
        assert_eq!(
            detect_mime_for_local_file(&vid_path, &read_head_bytes(&vid_path)),
            "video/mp4"
        );

        // 4. Extensionless MD5-named file in ZaloDownloads/file matched by URL stem
        let md5_cand = MediaRelinkCandidate {
            thread_id: "1001".to_string(),
            msg_id: "555555".to_string(),
            cli_msg_id: None,
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/file/0657e35a080aaeaa870a1660c07d05d0.png"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
        };
        assert_eq!(idx.find_match(&md5_cand, None, None), Some(md5_file_path.clone()));
        assert_eq!(
            detect_mime_for_local_file(&md5_file_path, &read_head_bytes(&md5_file_path)),
            "image/png"
        );

        // 5. Document in Zalo Received Files matched by unique attachment filename
        let doc_cand = MediaRelinkCandidate {
            thread_id: "1001".to_string(),
            msg_id: "888111222".to_string(),
            cli_msg_id: None,
            msg_type: "share.file".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/dl/expired_token".to_string(),
            attachment_name: Some("BaoCao_Q4_2024.xlsx".to_string()),
            thumb_url: None,
        };
        assert_eq!(idx.find_match(&doc_cand, None, None), Some(doc_path));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn auto_detects_local_zalo_downloads_and_transcodes_sample_jxl_if_present() {
        let detected = detect_local_zalo_media_dirs();
        for dir in &detected {
            eprintln!(
                "[sync2_media test] detected: kind={} label={} files={} path={}",
                dir.kind, dir.label, dir.estimated_files, dir.path
            );
        }
        // If ZaloDownloads with `.jxl` photos exists on this machine, verify real pure-Rust decode!
        for dir in &detected {
            let pic_root = PathBuf::from(&dir.path).join("picture");
            if !pic_root.is_dir() {
                continue;
            }
            let mut sample_jxl: Option<PathBuf> = None;
            if let Ok(entries) = fs::read_dir(&pic_root) {
                'outer: for entry in entries.flatten() {
                    let p = entry.path();
                    if p.is_dir() {
                        if let Ok(sub) = fs::read_dir(&p) {
                            for f in sub.flatten() {
                                let fp = f.path();
                                if fp
                                    .extension()
                                    .and_then(|e| e.to_str())
                                    .is_some_and(|e| e.eq_ignore_ascii_case("jxl"))
                                {
                                    sample_jxl = Some(fp);
                                    break 'outer;
                                }
                            }
                        }
                    }
                }
            }
            if let Some(jxl_path) = sample_jxl {
                let started = std::time::Instant::now();
                let (out_bytes, mime) = transcode_jxl_to_webview_image(&jxl_path)
                    .expect("real Zalo PC .jxl must transcode cleanly");
                eprintln!(
                    "[sync2_media test] transcoded real .jxl ({} bytes) -> {} ({} bytes) in {:?}",
                    fs::metadata(&jxl_path).map(|m| m.len()).unwrap_or(0),
                    mime,
                    out_bytes.len(),
                    started.elapsed()
                );
                assert!(!out_bytes.is_empty());
                if mime == "image/jpeg" {
                    assert!(out_bytes.starts_with(&[0xFF, 0xD8, 0xFF]));
                } else {
                    assert_eq!(mime, "image/png");
                    assert!(out_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));
                }
                break;
            }
        }
    }
}
