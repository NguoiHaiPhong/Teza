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
use futures_util::stream::{self, StreamExt};
use md5::{Digest as _, Md5};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant};
use tokio::sync::Mutex as AsyncMutex;

use crate::chat::parser::{clean_group_id, normalize_ts_ms};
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
/// JPEG quality used when transcoding `.jxl` into WebView2-compatible JPEG (~35-45% smaller than Q90).
const JXL_TO_JPEG_QUALITY: u8 = 82;
/// Maximum directory depth when scanning local media folders.
const MAX_SCAN_DEPTH: usize = 6;
/// Messages older than 14 days are treated as expired on Zalo CDN when relinked from local disk
/// so automatic LRU cache eviction never silently deletes irreplaceable local history.
const ZALO_CDN_LIKELY_EXPIRED_AGE_MS: i64 = 14 * 24 * 60 * 60 * 1000;
/// Maximum `|file_mtime_ms - msg_ts|` window allowed for Tier 3 unique-basename document matching
/// when neither size nor MD5 nor thread-folder hint is available.
const TIER3_MTIME_PROXIMITY_MS: i64 = 14 * 86_400_000;
/// Isolation window (ms) for Tier 1b 1-to-1 `(thread_id, sender_id, ts)` matching when `cli_msg_id` is absent.
const TIER1B_SENDER_TS_ISOLATION_MS: i64 = 10_000;
/// Maximum client-ahead clock skew (ms) tolerated for Tier 1b `file_ts - msg_ts`.
const TIER1B_CLIENT_AHEAD_MAX_MS: i64 = 2_000;

/// Extensions explicitly excluded from local media relinking (databases, keys, configs, logs).
const EXCLUDED_EXTENSIONS: &[&str] = &[
    "db", "db-wal", "db-shm", "sqlite", "sqlite3", "sqlite-wal", "sqlite-shm", "wal", "shm",
    "ldb", "log", "key", "pem", "p12", "pfx", "cookie", "cookies", "tmp", "part", "crdownload",
    "ini", "cfg", "lock", "manifest", "asar", "exe", "dll", "msi", "bat", "cmd", "ps1", "vbs",
    "rescache",
];

/// Internal Zalo PC UI/sticker/obfuscated subdirectories skipped during scan & count.
/// Note: `resource`, `Cache`, `richThumb`, and `fileThumb` ARE scanned because Zalo PC stores
/// tens of thousands of plain historical `.jxl`/`.jpg` chat photos inside `resource/<tid>/picture`
/// and `resource/<tid>/Cache`, while `fileNoise` (XOR-obfuscated) stays strictly excluded.
const EXCLUDED_SUBDIRS: &[&str] = &[
    "temp",
    "tmp",
    "cache_db",
    "zinstant",
    "filenoise",
    "sticker",
    "stickers",
    "emoticon",
    "avatar",
    "avatars",
    "emoji",
    "action",
    "qos",
    "update",
];

const FOLDER_HINT_UNKNOWN: u8 = 0;
const FOLDER_HINT_PHOTO: u8 = 1;
const FOLDER_HINT_VIDEO: u8 = 2;
const FOLDER_HINT_VOICE: u8 = 3;
const FOLDER_HINT_FILE: u8 = 4;

const QUALITY_THUMB_CACHE: u8 = 10;
const QUALITY_RICH_THUMB: u8 = 20;
const QUALITY_NORMAL_CACHE: u8 = 30;
const QUALITY_HD_CACHE: u8 = 40;
const QUALITY_ORIGINAL: u8 = 50;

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
    #[serde(default)]
    pub cancelled: bool,
}

#[derive(Debug, Clone)]
pub struct MediaRelinkCandidate {
    pub thread_id: String,
    pub msg_id: String,
    pub cli_msg_id: Option<String>,
    pub sender_id: String,
    pub msg_type: String,
    pub attachment_url: String,
    pub attachment_name: Option<String>,
    pub thumb_url: Option<String>,
    pub ts: i64,
}

#[derive(Debug, Clone)]
struct IndexedLocalFile {
    path: PathBuf,
    size: u64,
    mtime_ms: i64,
    lower_name: String,
    lower_stem: String,
    parent_hint: String,
    thread_hint: String,
    folder_kind_hint: u8,
    quality_rank: u8,
}

#[derive(Default)]
pub struct LocalMediaIndex {
    files: Vec<IndexedLocalFile>,
    by_msg_id: HashMap<String, Vec<usize>>,
    by_basename: HashMap<String, Vec<usize>>,
    by_stem: HashMap<String, Vec<usize>>,
    by_name_and_size: HashMap<(String, u64), Vec<usize>>,
    by_thread_sender_ts: HashMap<(String, String), Vec<(i64, usize)>>,
    by_md5_cache: HashMap<usize, String>,
}

impl LocalMediaIndex {
    pub fn file_count(&self) -> usize {
        self.files.len()
    }

    pub fn build(dirs: &[PathBuf]) -> Self {
        Self::build_cancellable(dirs, None)
    }

    pub fn build_cancellable(dirs: &[PathBuf], cancel: Option<&AtomicBool>) -> Self {
        let mut index = Self::default();
        let mut seen_paths = HashSet::<String>::new();
        for dir in dirs {
            if cancel.is_some_and(|c| c.load(Ordering::Acquire)) {
                break;
            }
            if !dir.is_dir() {
                continue;
            }
            index.walk_dir(
                dir,
                0,
                FOLDER_HINT_UNKNOWN,
                QUALITY_ORIGINAL,
                "",
                &mut seen_paths,
                cancel,
            );
            if index.files.len() >= MAX_INDEXED_FILES {
                break;
            }
        }
        index
    }

    #[allow(clippy::too_many_arguments)]
    fn walk_dir(
        &mut self,
        dir: &Path,
        depth: usize,
        inherited_hint: u8,
        inherited_quality: u8,
        inherited_thread: &str,
        seen_paths: &mut HashSet<String>,
        cancel: Option<&AtomicBool>,
    ) {
        if depth > MAX_SCAN_DEPTH
            || self.files.len() >= MAX_INDEXED_FILES
            || cancel.is_some_and(|c| c.load(Ordering::Acquire))
        {
            return;
        }
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            if self.files.len() >= MAX_INDEXED_FILES
                || cancel.is_some_and(|c| c.load(Ordering::Acquire))
            {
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
                let (next_hint, next_quality) = match dname.as_str() {
                    "picture" | "photo" | "image" | "images" => {
                        (FOLDER_HINT_PHOTO, QUALITY_ORIGINAL)
                    }
                    "cache" => (FOLDER_HINT_PHOTO, QUALITY_NORMAL_CACHE),
                    "richthumb" => (FOLDER_HINT_PHOTO, QUALITY_RICH_THUMB),
                    "filethumb" => (FOLDER_HINT_UNKNOWN, QUALITY_RICH_THUMB),
                    "video" | "videos" => (FOLDER_HINT_VIDEO, QUALITY_ORIGINAL),
                    "voice" | "audio" => (FOLDER_HINT_VOICE, QUALITY_ORIGINAL),
                    "file" | "files" => (FOLDER_HINT_FILE, QUALITY_ORIGINAL),
                    _ => (inherited_hint, inherited_quality),
                };
                let normalized_thread = normalize_thread_dir_hint(&dname);
                let next_thread = normalized_thread.as_deref().unwrap_or(inherited_thread);
                self.walk_dir(
                    &path,
                    depth + 1,
                    next_hint,
                    next_quality,
                    next_thread,
                    seen_paths,
                    cancel,
                );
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
            let mtime_ms = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map(|d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
                .unwrap_or(0);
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
            let thread_hint = if !inherited_thread.is_empty() {
                inherited_thread.to_string()
            } else {
                normalize_thread_dir_hint(&parent_hint).unwrap_or_default()
            };

            let mut file_quality = inherited_quality;
            let mut extra_msg_ids: Vec<String> = Vec::new();
            let mut extra_stems: Vec<String> = Vec::new();
            let mut extra_basenames: Vec<String> = Vec::new();
            let mut resource_sender_ts: Option<(String, i64)> = None;

            // 1a. Zalo PC photo naming convention `z<msgId>_<rest>` (e.g. `z6760797864186_<md5>.jxl`)
            if let Some((msg_id_key, rest)) = parse_zalo_pc_prefixed_filename(&lower_name) {
                extra_msg_ids.push(msg_id_key);
                if !rest.is_empty() {
                    extra_basenames.push(rest.clone());
                    let rest_stem = file_stem_lower(&rest);
                    if is_strong_hash_or_unique_stem(&rest_stem) {
                        extra_stems.push(rest_stem);
                    }
                }
            }
            // 1b. Zalo PC `Cache/<tid>/gen-{h,n,t}-<32hex>` JPEG cache
            else if let Some((gen_q, hash_stem)) = parse_zalo_gen_cache_filename(&lower_stem) {
                file_quality = gen_q;
                if is_strong_hash_or_unique_stem(&hash_stem) {
                    extra_stems.push(hash_stem);
                }
            }
            // 1c. Zalo PC `resource/<tid>/picture/<num>_<id1>_<id2>_<32hex>.jxl`
            //     and `resource/<tid>/Cache/<num>_<id1>_<id2>_{h,n,t}`
            else if let Some(parsed) = parse_zalo_resource_filename(&lower_stem) {
                if let Some(q) = parsed.quality_override {
                    file_quality = q;
                }
                if let (Some(sender_hint), Some(fts)) = (parsed.sender_id_hint, parsed.file_ts_ms) {
                    resource_sender_ts = Some((sender_hint, fts));
                }
                extra_msg_ids.push(parsed.msg_id_key);
                extra_stems.extend(parsed.strong_hashes);
            }
            // 1d. Zalo PC extensionless numeric `video/<msgId>` (or `video/group/<msgId>`)
            else if ext_lower.is_empty()
                && lower_name.len() >= 8
                && lower_name.chars().all(|c| c.is_ascii_digit())
            {
                extra_msg_ids.push(lower_name.clone());
            }

            let idx = self.files.len();
            let thread_hint_for_sender = thread_hint.clone();
            self.files.push(IndexedLocalFile {
                path,
                size,
                mtime_ms,
                lower_name: lower_name.clone(),
                lower_stem: lower_stem.clone(),
                parent_hint,
                thread_hint,
                folder_kind_hint: inherited_hint,
                quality_rank: file_quality,
            });

            if inherited_hint == FOLDER_HINT_PHOTO && !thread_hint_for_sender.is_empty() {
                if let Some((sender_hint, fts)) = resource_sender_ts {
                    self.by_thread_sender_ts
                        .entry((thread_hint_for_sender, sender_hint))
                        .or_default()
                        .push((fts, idx));
                }
            }

            for mid_k in extra_msg_ids {
                self.by_msg_id.entry(mid_k).or_default().push(idx);
            }
            for b in extra_basenames {
                self.by_basename.entry(b).or_default().push(idx);
            }
            for st in extra_stems {
                self.by_stem.entry(st).or_default().push(idx);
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

    fn score_indexed_file(
        f: &IndexedLocalFile,
        clean_tid: &str,
        group_folder_hint: &str,
        cand_kind_hint: u8,
        url_base: Option<&str>,
        url_stem: Option<&str>,
        expected_size: Option<u64>,
    ) -> i32 {
        let mut score = i32::from(f.quality_rank) * 4;
        let g_prefix_hint = format!("g{clean_tid}");
        if !clean_tid.is_empty()
            && (f.thread_hint == clean_tid
                || f.thread_hint == group_folder_hint
                || f.thread_hint == g_prefix_hint
                || f.parent_hint == clean_tid
                || f.parent_hint == group_folder_hint
                || f.parent_hint == g_prefix_hint)
        {
            score += 30;
        }
        if cand_kind_hint != FOLDER_HINT_UNKNOWN && f.folder_kind_hint == cand_kind_hint {
            score += 15;
        }
        if let Some(ub) = url_base {
            if f.lower_name == ub || f.lower_name.ends_with(ub) {
                score += 20;
            }
        }
        if let Some(us) = url_stem {
            if us.len() >= 12 && (f.lower_stem == us || f.lower_stem.ends_with(us)) {
                score += 25;
            }
        }
        if expected_size.is_some_and(|sz| f.size == sz) {
            score += 10;
        }
        score
    }

    fn is_file_compatible_with_primary_kind(f: &IndexedLocalFile, cand_kind_hint: u8) -> bool {
        if matches!(
            cand_kind_hint,
            FOLDER_HINT_VIDEO | FOLDER_HINT_VOICE | FOLDER_HINT_FILE
        ) {
            // Never return a JPEG photo/thumbnail cache entry as the primary blob of a video/voice/document.
            if f.folder_kind_hint == FOLDER_HINT_PHOTO || f.quality_rank < QUALITY_ORIGINAL {
                return false;
            }
        }
        true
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
        let thumb_base = cand
            .thumb_url
            .as_deref()
            .and_then(extract_url_basename_lower);
        let thumb_stem = thumb_base.as_deref().map(file_stem_lower);
        let cand_kind_hint = candidate_folder_kind_hint(&cand.msg_type);

        // Tier 1: Exact `z<msgId>_*`, `resource/<tid>/*/<msgId>_*`, or `video/<msgId>` match
        // (checks both `msg_id` and `cli_msg_id`, picking the highest-quality compatible match).
        let mut tier1_candidates: Vec<usize> = Vec::new();
        for id_key in [Some(cand.msg_id.as_str()), cand.cli_msg_id.as_deref()]
            .into_iter()
            .flatten()
        {
            let clean_id = id_key.trim().to_ascii_lowercase();
            if clean_id.is_empty() || clean_id == "0" {
                continue;
            }
            if let Some(indices) = self.by_msg_id.get(&clean_id) {
                for &idx in indices {
                    if Self::is_file_compatible_with_primary_kind(&self.files[idx], cand_kind_hint) {
                        tier1_candidates.push(idx);
                    }
                }
            }
        }
        if !tier1_candidates.is_empty() {
            let best = tier1_candidates.into_iter().max_by_key(|&idx| {
                Self::score_indexed_file(
                    &self.files[idx],
                    &clean_tid,
                    &group_folder_hint,
                    cand_kind_hint,
                    url_base.as_deref(),
                    url_stem.as_deref(),
                    expected_size,
                )
            });
            if let Some(idx) = best {
                return Some(self.files[idx].path.clone());
            }
        }

        // Tier 2a: Unique URL basename match (e.g. `.../8f4a2e1b.jpg` -> `8f4a2e1b.jpg`)
        if let Some(ref ub) = url_base {
            if ub.len() >= 8 && !is_generic_basename(ub) {
                if let Some(indices) = self.by_basename.get(ub).cloned() {
                    let compat: Vec<usize> = indices
                        .into_iter()
                        .filter(|&idx| {
                            Self::is_file_compatible_with_primary_kind(
                                &self.files[idx],
                                cand_kind_hint,
                            )
                        })
                        .collect();
                    if compat.len() == 1 {
                        return Some(self.files[compat[0]].path.clone());
                    }
                    if let Some(md5) = expected_md5 {
                        for idx in &compat {
                            if self.file_md5_hex(*idx).as_deref() == Some(md5) {
                                return Some(self.files[*idx].path.clone());
                            }
                        }
                    }
                    if let Some(sz) = expected_size {
                        let by_sz: Vec<usize> = compat
                            .iter()
                            .copied()
                            .filter(|&idx| self.files[idx].size == sz)
                            .collect();
                        if by_sz.len() == 1 {
                            return Some(self.files[by_sz[0]].path.clone());
                        }
                    }
                    if !compat.is_empty() {
                        let best = compat.into_iter().max_by_key(|&idx| {
                            Self::score_indexed_file(
                                &self.files[idx],
                                &clean_tid,
                                &group_folder_hint,
                                cand_kind_hint,
                                Some(ub.as_str()),
                                url_stem.as_deref(),
                                expected_size,
                            )
                        });
                        if let Some(idx) = best {
                            return Some(self.files[idx].path.clone());
                        }
                    }
                }
            }
        }

        // Tier 2b: Cross-extension / extensionless strong stem match
        // (e.g. CDN URL `.../<32-hex>.jpg` -> `picture/<tid>/z<id>_<32-hex>.jxl`,
        // `resource/<tid>/picture/<num>_<id1>_<id2>_<32-hex>.jxl`, `Cache/<tid>/gen-h-<32-hex>`,
        // or `file/<32-hex>`). For photos, also checks `thumb_url` stem if primary URL stem misses.
        let stem_probes: Vec<&str> = if cand_kind_hint == FOLDER_HINT_PHOTO {
            [url_stem.as_deref(), thumb_stem.as_deref()]
                .into_iter()
                .flatten()
                .collect()
        } else {
            url_stem.as_deref().into_iter().collect()
        };
        for us in stem_probes {
            if !is_strong_hash_or_unique_stem(us) {
                continue;
            }
            if let Some(indices) = self.by_stem.get(us).cloned() {
                let compat: Vec<usize> = indices
                    .into_iter()
                    .filter(|&idx| {
                        Self::is_file_compatible_with_primary_kind(&self.files[idx], cand_kind_hint)
                    })
                    .collect();
                if compat.len() == 1 {
                    return Some(self.files[compat[0]].path.clone());
                }
                if !compat.is_empty() {
                    let best = compat.into_iter().max_by_key(|&idx| {
                        Self::score_indexed_file(
                            &self.files[idx],
                            &clean_tid,
                            &group_folder_hint,
                            cand_kind_hint,
                            url_base.as_deref(),
                            Some(us),
                            expected_size,
                        )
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
                    let compat: Vec<usize> = indices
                        .into_iter()
                        .filter(|&idx| {
                            Self::is_file_compatible_with_primary_kind(
                                &self.files[idx],
                                cand_kind_hint,
                            )
                        })
                        .collect();
                    if compat.len() == 1 {
                        return Some(self.files[compat[0]].path.clone());
                    }
                    if let Some(md5) = expected_md5 {
                        for idx in compat {
                            if self.file_md5_hex(idx).as_deref() == Some(md5) {
                                return Some(self.files[idx].path.clone());
                            }
                        }
                    }
                }
            }
            if !is_generic_basename(&lower_att) {
                if let Some(indices) = self.by_basename.get(&lower_att).cloned() {
                    let compat: Vec<usize> = indices
                        .into_iter()
                        .filter(|&idx| {
                            Self::is_file_compatible_with_primary_kind(
                                &self.files[idx],
                                cand_kind_hint,
                            )
                        })
                        .collect();
                    if let Some(md5) = expected_md5 {
                        for idx in &compat {
                            if self.file_md5_hex(*idx).as_deref() == Some(md5) {
                                return Some(self.files[*idx].path.clone());
                            }
                        }
                    }
                    // Safe unique filename match for user documents (`BaoCao_Q3_2024.xlsx`):
                    // ONLY when neither size nor MD5 was requested (a failed size/MD5 check must
                    // never fall through to basename-only matching), and corroborated by either
                    // a thread-folder hint match OR mtime proximity (<= 14 days) so common
                    // filenames (`report.pdf`, `invoice.xlsx`) are never cross-linked across chats.
                    if expected_size.is_none()
                        && expected_md5.is_none()
                        && compat.len() == 1
                        && lower_att.len() >= 6
                    {
                        let f = &self.files[compat[0]];
                        let g_prefix_hint = format!("g{clean_tid}");
                        let thread_matches = !clean_tid.is_empty()
                            && (f.thread_hint == clean_tid
                                || f.thread_hint == group_folder_hint
                                || f.thread_hint == g_prefix_hint
                                || f.parent_hint == clean_tid
                                || f.parent_hint == group_folder_hint
                                || f.parent_hint == g_prefix_hint);
                        let msg_ts = if cand.ts > 0 {
                            normalize_ts_ms(cand.ts)
                        } else {
                            0
                        };
                        let mtime_close = msg_ts > 0
                            && f.mtime_ms > 0
                            && f.mtime_ms.saturating_sub(msg_ts).saturating_abs()
                                <= TIER3_MTIME_PROXIMITY_MS;
                        if thread_matches || mtime_close {
                            return Some(f.path.clone());
                        }
                    }
                }
            }
        }

        None
    }

    /// Safe 1-to-1 fallback for `cli_msg_id = None` photo messages: matches an unclaimed local
    /// `resource/<tid>/{picture,Cache}/<cli_ts>_<sender>_*` file ONLY when:
    /// - `clean_tid` and `sender_id` both match exactly,
    /// - `file_ts` lies within `[msg_ts - 10s, msg_ts + 2s]`, and
    /// - there is **exactly one** distinct unclaimed `file_ts` in that window (never cross-matches
    ///   multi-photo bursts/albums).
    pub fn find_unique_sender_ts_photo_match(
        &self,
        clean_tid: &str,
        sender_id: &str,
        msg_ts: i64,
        claimed_ts: &HashSet<i64>,
    ) -> Option<(i64, PathBuf)> {
        if clean_tid.is_empty() || sender_id.is_empty() || msg_ts <= 0 {
            return None;
        }
        let entries = self
            .by_thread_sender_ts
            .get(&(clean_tid.to_string(), sender_id.to_string()))?;
        let win_start = msg_ts.saturating_sub(TIER1B_SENDER_TS_ISOLATION_MS);
        let win_end = msg_ts.saturating_add(TIER1B_CLIENT_AHEAD_MAX_MS);
        let mut unique_fts: Option<i64> = None;
        let mut best_idx: Option<usize> = None;
        let mut best_rank: u8 = 0;

        for &(fts, idx) in entries {
            if fts < win_start || fts > win_end || claimed_ts.contains(&fts) {
                continue;
            }
            match unique_fts {
                None => unique_fts = Some(fts),
                Some(prev) if prev != fts => {
                    // More than one distinct local photo timestamp in window -> ambiguous, bail out.
                    return None;
                }
                _ => {}
            }
            let rank = self.files[idx].quality_rank;
            if best_idx.is_none() || rank > best_rank {
                best_idx = Some(idx);
                best_rank = rank;
            }
        }

        let fts = unique_fts?;
        let idx = best_idx?;
        Some((fts, self.files[idx].path.clone()))
    }

    /// Resolve a local thumbnail/preview image file (e.g. from `richThumb`, `fileThumb`, or `Cache`)
    /// for a video or media candidate's `thumb_url`.
    pub fn find_thumb_match(&self, cand: &MediaRelinkCandidate) -> Option<PathBuf> {
        let thumb_url = cand.thumb_url.as_deref()?.trim();
        if thumb_url.is_empty() {
            return None;
        }
        let clean_tid = clean_group_id(&cand.thread_id).to_ascii_lowercase();
        let group_folder_hint = format!("{clean_tid}_group");
        let thumb_base = extract_url_basename_lower(thumb_url);
        let thumb_stem = thumb_base.as_deref().map(file_stem_lower);

        let is_thumb_image = |f: &IndexedLocalFile| -> bool {
            f.folder_kind_hint == FOLDER_HINT_PHOTO || f.quality_rank == QUALITY_RICH_THUMB
        };

        let mut hits: Vec<usize> = Vec::new();
        if let Some(ref ts) = thumb_stem {
            if is_strong_hash_or_unique_stem(ts) {
                if let Some(indices) = self.by_stem.get(ts) {
                    hits.extend(indices.iter().copied().filter(|&i| is_thumb_image(&self.files[i])));
                }
            }
        }
        if hits.is_empty() {
            if let Some(ref tb) = thumb_base {
                if tb.len() >= 8 && !is_generic_basename(tb) {
                    if let Some(indices) = self.by_basename.get(tb) {
                        hits.extend(
                            indices
                                .iter()
                                .copied()
                                .filter(|&i| is_thumb_image(&self.files[i])),
                        );
                    }
                }
            }
        }
        if hits.is_empty() {
            for id_key in [Some(cand.msg_id.as_str()), cand.cli_msg_id.as_deref()]
                .into_iter()
                .flatten()
            {
                let clean_id = id_key.trim().to_ascii_lowercase();
                if clean_id.is_empty() || clean_id == "0" {
                    continue;
                }
                if let Some(indices) = self.by_msg_id.get(&clean_id) {
                    hits.extend(indices.iter().copied().filter(|&i| {
                        let f = &self.files[i];
                        is_thumb_image(f) && f.quality_rank <= QUALITY_NORMAL_CACHE
                    }));
                }
            }
        }

        hits.into_iter()
            .max_by_key(|&idx| {
                Self::score_indexed_file(
                    &self.files[idx],
                    &clean_tid,
                    &group_folder_hint,
                    FOLDER_HINT_PHOTO,
                    thumb_base.as_deref(),
                    thumb_stem.as_deref(),
                    None,
                )
            })
            .map(|idx| self.files[idx].path.clone())
    }
}

fn normalize_thread_dir_hint(lower_dir_name: &str) -> Option<String> {
    let base = lower_dir_name
        .strip_suffix("_group")
        .or_else(|| lower_dir_name.strip_prefix('g'))
        .unwrap_or(lower_dir_name);
    if base.len() >= 6 && base.chars().all(|c| c.is_ascii_digit()) {
        Some(base.to_string())
    } else {
        None
    }
}

fn parse_zalo_gen_cache_filename(lower_stem: &str) -> Option<(u8, String)> {
    if let Some(rest) = lower_stem.strip_prefix("gen-h-") {
        return Some((QUALITY_HD_CACHE, rest.to_string()));
    }
    if let Some(rest) = lower_stem.strip_prefix("gen-n-") {
        return Some((QUALITY_NORMAL_CACHE, rest.to_string()));
    }
    if let Some(rest) = lower_stem.strip_prefix("gen-t-") {
        return Some((QUALITY_THUMB_CACHE, rest.to_string()));
    }
    None
}

struct ParsedResourceFilename {
    msg_id_key: String,
    sender_id_hint: Option<String>,
    file_ts_ms: Option<i64>,
    strong_hashes: Vec<String>,
    quality_override: Option<u8>,
}

fn parse_zalo_resource_filename(lower_stem: &str) -> Option<ParsedResourceFilename> {
    let parts: Vec<&str> = lower_stem.split('_').collect();
    if parts.len() < 3 {
        return None;
    }
    let first = parts[0];
    if first.len() < 8 || first.len() > 20 || !first.chars().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let file_ts_ms = first
        .parse::<i64>()
        .ok()
        .filter(|&v| (1_500_000_000_000..=2_200_000_000_000).contains(&v));
    let sender_id_hint = {
        let p1 = parts[1];
        if p1.len() >= 6 && p1.chars().all(|c| c.is_ascii_digit()) {
            Some(p1.to_string())
        } else {
            None
        }
    };
    let quality_override = match *parts.last()? {
        "h" => Some(QUALITY_HD_CACHE),
        "n" => Some(QUALITY_NORMAL_CACHE),
        "t" => Some(QUALITY_THUMB_CACHE),
        _ => None,
    };
    let mut strong_hashes = Vec::new();
    for &p in &parts[1..] {
        if p.len() >= 24 && p.chars().all(|c| c.is_ascii_hexdigit()) {
            strong_hashes.push(p.to_string());
        }
    }
    Some(ParsedResourceFilename {
        msg_id_key: first.to_string(),
        sender_id_hint,
        file_ts_ms,
        strong_hashes,
        quality_override,
    })
}

fn candidate_folder_kind_hint(msg_type: &str) -> u8 {
    let mt = msg_type.trim().to_ascii_lowercase();
    if mt.contains("photo")
        || mt.contains("doodle")
        || mt == "chat.gif"
        || mt == "2"
        || mt == "11"
        || mt == "32"
    {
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
    if depth > 5 {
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
/// - `%USERPROFILE%\Downloads\Zalo Received Files` (+ OneDrive variants)
/// - `%APPDATA%\ZaloData\media\<account>\ZaloDownloads` (modern Zalo PC)
/// - `%LocalAppData%\ZaloPC\<account>\ZaloDownloads` (legacy Zalo PC)
///
/// Strictly inspects ONLY media folders — never touches encrypted SQLite DBs, keys, or cookies.
pub fn detect_local_zalo_media_dirs() -> Vec<DetectedZaloMediaDirDto> {
    let home = std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from);
    let onedrive_roots: Vec<PathBuf> = ["OneDrive", "OneDriveConsumer", "OneDriveCommercial"]
        .into_iter()
        .filter_map(|k| std::env::var_os(k).map(PathBuf::from))
        .collect();
    let roaming_app = std::env::var_os("APPDATA").map(PathBuf::from);
    let local_app = std::env::var_os("LOCALAPPDATA").map(PathBuf::from);
    detect_local_zalo_media_dirs_with_roots(
        home.as_deref(),
        &onedrive_roots,
        roaming_app.as_deref(),
        local_app.as_deref(),
    )
}

pub(crate) fn detect_local_zalo_media_dirs_with_roots(
    home: Option<&Path>,
    onedrive_roots: &[PathBuf],
    roaming_app: Option<&Path>,
    local_app: Option<&Path>,
) -> Vec<DetectedZaloMediaDirDto> {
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
        let estimated_files = quick_count_media_files(&path, 0, 200_000);
        out.push(DetectedZaloMediaDirDto {
            path: path.to_string_lossy().into_owned(),
            label,
            kind: kind.to_string(),
            estimated_files,
        });
    };

    // 1. User Documents & Downloads `Zalo Received Files` (modern Zalo PC defaults to Downloads on
    //    many setups, while legacy versions used Documents; also check OneDrive redirected roots).
    if let Some(home) = home {
        push_if_exists(
            home.join("Documents").join("Zalo Received Files"),
            "Zalo Received Files (Documents)".to_string(),
            "zalo_received_files",
        );
        push_if_exists(
            home.join("Downloads").join("Zalo Received Files"),
            "Zalo Received Files (Downloads)".to_string(),
            "zalo_received_files",
        );
    }
    for od in onedrive_roots {
        push_if_exists(
            od.join("Documents").join("Zalo Received Files"),
            "Zalo Received Files (OneDrive)".to_string(),
            "zalo_received_files",
        );
        push_if_exists(
            od.join("Downloads").join("Zalo Received Files"),
            "Zalo Received Files (OneDrive Downloads)".to_string(),
            "zalo_received_files",
        );
    }

    // 2. Modern Zalo PC: `%APPDATA%\ZaloData\media\<account_dir>\ZaloDownloads`
    if let Some(roaming_app) = roaming_app {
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
    if let Some(local_app) = local_app {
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
    if mt.contains("photo")
        || mt.contains("doodle")
        || mt == "chat.gif"
        || mt == "2"
        || mt == "11"
        || mt == "32"
    {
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

fn transcode_jxl_image(image: jxl_oxide::JxlImage) -> Result<(Vec<u8>, &'static str)> {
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
            let encoder = jpeg_encoder::Encoder::new(&mut out, JXL_TO_JPEG_QUALITY);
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
            let encoder = jpeg_encoder::Encoder::new(&mut out, JXL_TO_JPEG_QUALITY);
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
                let encoder = jpeg_encoder::Encoder::new(&mut out, JXL_TO_JPEG_QUALITY);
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
                let encoder = jpeg_encoder::Encoder::new(&mut out, JXL_TO_JPEG_QUALITY);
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

/// Decode an in-memory JPEG XL (`.jxl`) byte slice into a WebView2/Chromium-native JPEG (opaque)
/// or PNG (alpha) using pure Rust (`jxl-oxide` + `jpeg-encoder` / `png`) with strict memory bounds.
pub fn transcode_jxl_bytes_to_webview_image(bytes: &[u8]) -> Result<(Vec<u8>, &'static str)> {
    if bytes.is_empty() || (bytes.len() as u64) > MAX_JXL_SOURCE_BYTES {
        bail!(
            "Tệp JXL có kích thước không hợp lệ ({} byte)",
            bytes.len()
        );
    }
    let image = jxl_oxide::JxlImage::builder()
        .read(std::io::Cursor::new(bytes))
        .map_err(|e| anyhow!("Không mở được ảnh JXL: {e}"))?;
    transcode_jxl_image(image)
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
    transcode_jxl_image(image)
}

pub fn rewrite_jxl_display_name(raw_name: Option<&str>, target_mime: &str) -> Option<String> {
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

async fn ingest_matched_local_thumb(
    store: &Arc<AsyncMutex<MessageStore>>,
    vault: &Arc<MediaVault>,
    cand: &MediaRelinkCandidate,
    thumb_url: &str,
    thumb_path: &Path,
    cdn_expired: bool,
) -> Result<()> {
    let head = read_head_bytes(thumb_path);
    let mime = detect_mime_for_local_file(thumb_path, &head);
    if mime == "image/jxl" {
        let jxl_path = thumb_path.to_path_buf();
        let (img_bytes, out_mime) =
            tokio::task::spawn_blocking(move || transcode_jxl_to_webview_image(&jxl_path))
                .await
                .map_err(|e| anyhow!("Tác vụ giải mã ảnh thu nhỏ JXL bị hủy: {e}"))??;
        vault
            .ingest_relinked_bytes(
                store,
                &img_bytes,
                "thumb",
                out_mime,
                Some(thumb_url),
                Some((cand.thread_id.as_str(), cand.msg_id.as_str())),
                None,
                cdn_expired,
                None,
            )
            .await?;
    } else if mime.starts_with("image/") {
        vault
            .ingest_relinked_local_file(
                store,
                thumb_path,
                "thumb",
                &mime,
                Some(thumb_url),
                Some((cand.thread_id.as_str(), cand.msg_id.as_str())),
                None,
                cdn_expired,
                None,
            )
            .await?;
    }
    Ok(())
}

struct CachedRepairJob {
    cand: MediaRelinkCandidate,
    existing_obj: crate::store::MediaObjectRecord,
    cdn_expired: bool,
    is_video_cand: bool,
    video_thumb_path: Option<PathBuf>,
}

struct MatchedRelinkJob {
    cand: MediaRelinkCandidate,
    local_path: PathBuf,
    cdn_expired: bool,
    is_video_cand: bool,
    video_thumb_path: Option<PathBuf>,
}

struct VideoThumbOnlyJob {
    cand: MediaRelinkCandidate,
    thumb_url: String,
    thumb_path: PathBuf,
    cdn_expired: bool,
}

fn is_isolated_sender_ts(sorted_ts: &[i64], target_ts: i64, window_ms: i64) -> bool {
    let lo = target_ts.saturating_sub(window_ms);
    let hi = target_ts.saturating_add(window_ms);
    let start = sorted_ts.partition_point(|&t| t < lo);
    let end = sorted_ts.partition_point(|&t| t <= hi);
    end.saturating_sub(start) == 1
}

/// Scan `dirs`, match uncached media messages in `store`, and ingest matched local files into `vault`.
pub async fn relink_local_media_into_vault<F>(
    store: &Arc<AsyncMutex<MessageStore>>,
    vault: &Arc<MediaVault>,
    dirs: Vec<PathBuf>,
    candidates: Vec<MediaRelinkCandidate>,
    on_progress: F,
) -> Result<LocalMediaRelinkProgressDto>
where
    F: FnMut(&LocalMediaRelinkProgressDto),
{
    relink_local_media_into_vault_cancellable(
        store,
        vault,
        dirs,
        candidates,
        Arc::new(AtomicBool::new(false)),
        on_progress,
    )
    .await
}

/// Parallel, cancellable version of [`relink_local_media_into_vault`]:
/// 1. Scans `dirs` once into a `LocalMediaIndex` (recognizing `resource/g<gid>` & sender timestamps).
/// 2. Preloads all currently-cached local URL hashes in one SQLite query instead of N lock cycles.
/// 3. Matches all candidates in memory (including safe 1-to-1 Tier 1b `(thread_id, sender_id, ts)`
///    recovery for `cli_msg_id = None` photos).
/// 4. Transcodes `.jxl` and encrypts matched blobs concurrently across a bounded worker pool.
pub async fn relink_local_media_into_vault_cancellable<F>(
    store: &Arc<AsyncMutex<MessageStore>>,
    vault: &Arc<MediaVault>,
    dirs: Vec<PathBuf>,
    candidates: Vec<MediaRelinkCandidate>,
    cancel_flag: Arc<AtomicBool>,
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

    let cancel_for_scan = cancel_flag.clone();
    let mut index = tokio::task::spawn_blocking(move || {
        LocalMediaIndex::build_cancellable(&dirs, Some(&cancel_for_scan))
    })
    .await
    .map_err(|e| anyhow!("Quét thư mục media bị hủy: {e}"))?;

    if cancel_flag.load(Ordering::Acquire) {
        prog.phase = "cancelled".to_string();
        prog.cancelled = true;
        prog.done = true;
        on_progress(&prog);
        return Ok(prog);
    }

    prog.scanned_files = index.file_count();
    prog.phase = "matching".to_string();
    on_progress(&prog);

    if prog.scanned_files == 0 || candidates.is_empty() {
        prog.phase = "done".to_string();
        prog.done = true;
        on_progress(&prog);
        return Ok(prog);
    }

    // Batch-load all locally cached URL hashes in ONE SQLite query instead of 100k+ individual locks.
    let local_url_map = {
        let guard = store.lock().await;
        guard.load_local_media_url_map().unwrap_or_default()
    };

    let now_ms = chrono::Utc::now().timestamp_millis();
    let vault_for_plan = vault.clone();
    let cancel_for_plan = cancel_flag.clone();

    struct RelinkPlan {
        already_cached: usize,
        skipped_unmatched: usize,
        cached_repairs: Vec<CachedRepairJob>,
        matched_jobs: Vec<MatchedRelinkJob>,
        video_thumb_only_jobs: Vec<VideoThumbOnlyJob>,
    }

    let plan = tokio::task::spawn_blocking(move || -> RelinkPlan {
        // Pre-index all claimed `cli_msg_id` timestamps per thread AND all photo timestamps per
        // `(clean_tid, sender_id)` so Tier 1b fallback strictly enforces 1-to-1 isolation.
        let mut claimed_ts_by_thread: HashMap<String, HashSet<i64>> = HashMap::new();
        let mut photo_ts_by_thread_sender: HashMap<(String, String), Vec<i64>> = HashMap::new();
        for c in &candidates {
            let clean_tid = clean_group_id(&c.thread_id).to_ascii_lowercase();
            if let Some(cli_ts) = c.cli_msg_id.as_deref().and_then(|s| s.parse::<i64>().ok()) {
                claimed_ts_by_thread
                    .entry(clean_tid.clone())
                    .or_default()
                    .insert(cli_ts);
            }
            if candidate_folder_kind_hint(&c.msg_type) == FOLDER_HINT_PHOTO
                && c.ts > 0
                && !clean_tid.is_empty()
                && !c.sender_id.is_empty()
            {
                photo_ts_by_thread_sender
                    .entry((clean_tid, c.sender_id.clone()))
                    .or_default()
                    .push(c.ts);
            }
        }
        for ts_list in photo_ts_by_thread_sender.values_mut() {
            ts_list.sort_unstable();
        }

        // Verify disk presence lazily once per sha256 to avoid repeated stat() calls.
        let mut blob_exists_cache: HashMap<String, bool> = HashMap::new();
        let mut lookup_local = |url: &str| -> Option<crate::store::MediaObjectRecord> {
            let h = MediaVault::sha256_url(url);
            let obj = local_url_map.get(&h)?;
            let rel = obj.local_rel_path.as_deref()?;
            let exists = *blob_exists_cache.entry(obj.sha256.clone()).or_insert_with(|| {
                vault_for_plan
                    .resolve_blob_path(rel)
                    .is_ok_and(|p| p.exists())
            });
            if exists {
                Some(obj.clone())
            } else {
                None
            }
        };

        let mut already_cached = 0usize;
        let mut skipped_unmatched = 0usize;
        let mut cached_repairs = Vec::new();
        let mut matched_jobs = Vec::new();
        let mut video_thumb_only_jobs = Vec::new();

        for cand in candidates {
            if cancel_for_plan.load(Ordering::Acquire) {
                break;
            }
            let url = cand.attachment_url.trim();
            if url.is_empty() {
                skipped_unmatched += 1;
                continue;
            }
            let cdn_expired =
                cand.ts > 0 && now_ms.saturating_sub(cand.ts) >= ZALO_CDN_LIKELY_EXPIRED_AGE_MS;
            let cand_kind_hint = candidate_folder_kind_hint(&cand.msg_type);
            let is_video_cand = cand_kind_hint == FOLDER_HINT_VIDEO;
            let thumb_url_opt = cand
                .thumb_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && *s != url)
                .map(str::to_string);

            if let Some(existing_obj) = lookup_local(url) {
                already_cached += 1;
                let needs_image_thumb_alias = !is_video_cand
                    && thumb_url_opt.as_ref().is_some_and(|tu| lookup_local(tu).is_none())
                    && existing_obj
                        .mime
                        .trim()
                        .to_ascii_lowercase()
                        .starts_with("image/");
                let video_thumb_path = if is_video_cand {
                    thumb_url_opt
                        .as_deref()
                        .filter(|tu| lookup_local(tu).is_none())
                        .and_then(|_| index.find_thumb_match(&cand))
                } else {
                    None
                };
                if cdn_expired || needs_image_thumb_alias || video_thumb_path.is_some() {
                    cached_repairs.push(CachedRepairJob {
                        cand,
                        existing_obj,
                        cdn_expired,
                        is_video_cand,
                        video_thumb_path,
                    });
                }
                continue;
            }

            let mut matched = index.find_match(&cand, None, None);

            // Tier 1b safe 1-to-1 fallback for `cli_msg_id = None` photos:
            // Only when isolated within ±10s for the exact `(thread_id, sender_id)` pair.
            if matched.is_none()
                && cand.cli_msg_id.is_none()
                && cand_kind_hint == FOLDER_HINT_PHOTO
                && cand.ts > 0
                && !cand.sender_id.is_empty()
            {
                let clean_tid = clean_group_id(&cand.thread_id).to_ascii_lowercase();
                if !clean_tid.is_empty() {
                    let is_isolated = photo_ts_by_thread_sender
                        .get(&(clean_tid.clone(), cand.sender_id.clone()))
                        .is_some_and(|list| {
                            is_isolated_sender_ts(list, cand.ts, TIER1B_SENDER_TS_ISOLATION_MS)
                        });
                    if is_isolated {
                        let claimed = claimed_ts_by_thread.entry(clean_tid.clone()).or_default();
                        if let Some((fts, path)) = index.find_unique_sender_ts_photo_match(
                            &clean_tid,
                            &cand.sender_id,
                            cand.ts,
                            claimed,
                        ) {
                            claimed.insert(fts);
                            matched = Some(path);
                        }
                    }
                }
            }

            if let Some(local_path) = matched {
                let video_thumb_path = if is_video_cand {
                    thumb_url_opt
                        .as_deref()
                        .filter(|tu| lookup_local(tu).is_none())
                        .and_then(|_| index.find_thumb_match(&cand))
                } else {
                    None
                };
                matched_jobs.push(MatchedRelinkJob {
                    cand,
                    local_path,
                    cdn_expired,
                    is_video_cand,
                    video_thumb_path,
                });
            } else {
                if is_video_cand {
                    if let Some(turl) = thumb_url_opt {
                        if lookup_local(&turl).is_none() {
                            if let Some(thumb_path) = index.find_thumb_match(&cand) {
                                video_thumb_only_jobs.push(VideoThumbOnlyJob {
                                    cand,
                                    thumb_url: turl,
                                    thumb_path,
                                    cdn_expired,
                                });
                            }
                        }
                    }
                }
                skipped_unmatched += 1;
            }
        }

        RelinkPlan {
            already_cached,
            skipped_unmatched,
            cached_repairs,
            matched_jobs,
            video_thumb_only_jobs,
        }
    })
    .await
    .map_err(|e| anyhow!("Khớp danh sách media bị hủy: {e}"))?;

    if cancel_flag.load(Ordering::Acquire) {
        prog.phase = "cancelled".to_string();
        prog.cancelled = true;
        prog.done = true;
        on_progress(&prog);
        return Ok(prog);
    }

    prog.already_cached = plan.already_cached;
    prog.skipped_unmatched = plan.skipped_unmatched;
    prog.checked_messages = plan.already_cached + plan.skipped_unmatched;
    prog.phase = "relinking".to_string();
    on_progress(&prog);

    // Apply lightweight metadata repairs for already-cached objects (protecting >14d blobs from LRU
    // and linking missing thumbnail aliases).
    for job in plan.cached_repairs {
        if cancel_flag.load(Ordering::Acquire) {
            prog.phase = "cancelled".to_string();
            prog.cancelled = true;
            prog.done = true;
            on_progress(&prog);
            return Ok(prog);
        }
        let url = job.cand.attachment_url.trim();
        if job.cdn_expired {
            let _ = vault
                .mark_relinked_cdn_expired_if_needed(
                    store,
                    &job.existing_obj,
                    &job.cand.thread_id,
                    &job.cand.msg_id,
                    url,
                )
                .await;
        }
        if let Some(turl) = job
            .cand
            .thumb_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != url)
        {
            if !job.is_video_cand
                && job
                    .existing_obj
                    .mime
                    .trim()
                    .to_ascii_lowercase()
                    .starts_with("image/")
            {
                let _ = vault
                    .link_existing_thumb_alias(
                        store,
                        &job.existing_obj,
                        &job.cand.thread_id,
                        &job.cand.msg_id,
                        turl,
                        job.cdn_expired,
                    )
                    .await;
            } else if let Some(ref thumb_path) = job.video_thumb_path {
                let _ = ingest_matched_local_thumb(
                    store,
                    vault,
                    &job.cand,
                    turl,
                    thumb_path,
                    job.cdn_expired,
                )
                .await;
            }
        }
    }

    for job in plan.video_thumb_only_jobs {
        if cancel_flag.load(Ordering::Acquire) {
            prog.phase = "cancelled".to_string();
            prog.cancelled = true;
            prog.done = true;
            on_progress(&prog);
            return Ok(prog);
        }
        let _ = ingest_matched_local_thumb(
            store,
            vault,
            &job.cand,
            &job.thumb_url,
            &job.thumb_path,
            job.cdn_expired,
        )
        .await;
    }

    // Parallel worker pool for JXL transcoding + AES-256-GCM vault ingestion (4-6x faster than serial).
    let concurrency = std::thread::available_parallelism()
        .map(|n| (n.get() / 2).clamp(2, 6))
        .unwrap_or(4);
    let progress_state = StdMutex::new((prog, Instant::now(), on_progress));

    stream::iter(plan.matched_jobs)
        .for_each_concurrent(concurrency, |job| {
            let cancel_ref = &cancel_flag;
            let progress_ref = &progress_state;
            async move {
                if cancel_ref.load(Ordering::Acquire) {
                    return;
                }
                let url = job.cand.attachment_url.trim();
                let thumb_url_opt = job
                    .cand
                    .thumb_url
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != url);
                let head = read_head_bytes(&job.local_path);
                let mime = detect_mime_for_local_file(&job.local_path, &head);
                let kind = infer_media_kind_for_vault(&job.cand.msg_type, &job.local_path, &mime);
                let orig_name_raw = job
                    .cand
                    .attachment_name
                    .as_deref()
                    .or_else(|| job.local_path.file_name().and_then(|s| s.to_str()));
                let photo_thumb_alias = if job.is_video_cand {
                    None
                } else {
                    thumb_url_opt
                };

                let ingest_res = if mime == "image/jxl" {
                    let jxl_path = job.local_path.clone();
                    let decoded = tokio::task::spawn_blocking(move || {
                        transcode_jxl_to_webview_image(&jxl_path)
                    })
                    .await
                    .map_err(|e| anyhow!("Tác vụ giải mã JXL bị hủy: {e}"))
                    .and_then(|r| r);
                    match decoded {
                        Ok((img_bytes, out_mime)) => {
                            if cancel_ref.load(Ordering::Acquire) {
                                return;
                            }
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
                                .await
                        }
                        Err(e) => Err(e),
                    }
                } else {
                    vault
                        .ingest_relinked_local_file(
                            store,
                            &job.local_path,
                            kind,
                            &mime,
                            Some(url),
                            Some((job.cand.thread_id.as_str(), job.cand.msg_id.as_str())),
                            orig_name_raw,
                            job.cdn_expired,
                            photo_thumb_alias,
                        )
                        .await
                };

                let ok = ingest_res.is_ok();
                if ok && job.is_video_cand {
                    if let (Some(turl), Some(ref thumb_path)) = (thumb_url_opt, &job.video_thumb_path) {
                        let _ = ingest_matched_local_thumb(
                            store,
                            vault,
                            &job.cand,
                            turl,
                            thumb_path,
                            job.cdn_expired,
                        )
                        .await;
                    }
                }

                if let Ok(mut guard) = progress_ref.lock() {
                    let (ref mut p, ref mut last_emit, ref mut cb) = *guard;
                    p.checked_messages = (p.checked_messages + 1).min(p.total_messages);
                    if ok {
                        p.relinked += 1;
                    } else {
                        p.errors += 1;
                    }
                    let now = Instant::now();
                    if now.duration_since(*last_emit) >= Duration::from_millis(150)
                        || (p.relinked + p.errors).is_multiple_of(16)
                    {
                        *last_emit = now;
                        cb(p);
                    }
                }
            }
        })
        .await;

    let (mut final_prog, _, mut on_progress) = progress_state
        .into_inner()
        .unwrap_or_else(|e| e.into_inner());
    if cancel_flag.load(Ordering::Acquire) {
        final_prog.phase = "cancelled".to_string();
        final_prog.cancelled = true;
    } else {
        final_prog.checked_messages = final_prog.total_messages;
        final_prog.phase = "done".to_string();
    }
    final_prog.done = true;
    on_progress(&final_prog);
    Ok(final_prog)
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
        let res_pic_dir = tmp
            .join("ZaloDownloads")
            .join("resource")
            .join("1014401422666468184")
            .join("picture");
        let res_cache_dir = tmp
            .join("ZaloDownloads")
            .join("resource")
            .join("1014401422666468184")
            .join("Cache");
        let res_noise_dir = tmp
            .join("ZaloDownloads")
            .join("resource")
            .join("1014401422666468184")
            .join("fileNoise");
        let gen_cache_dir = tmp
            .join("ZaloDownloads")
            .join("Cache")
            .join("2167762919749885278");
        let rich_thumb_dir = tmp.join("ZaloDownloads").join("richThumb");
        let sticker_dir = tmp.join("ZaloDownloads").join("sticker");
        let noise_dir = tmp.join("ZaloDownloads").join("fileNoise");
        for d in [
            &pic_dir,
            &vid_dir,
            &file_dir,
            &rec_dir,
            &res_pic_dir,
            &res_cache_dir,
            &res_noise_dir,
            &gen_cache_dir,
            &rich_thumb_dir,
            &sticker_dir,
            &noise_dir,
        ] {
            fs::create_dir_all(d).unwrap();
        }

        let photo_path = pic_dir.join("z777888999_67136e620162926e95e93dc4bc685889.jxl");
        fs::write(&photo_path, b"\xff\x0a\x1a\x49dummy-jxl-payload").unwrap();
        let vid_path = vid_dir.join("6443429990142");
        fs::write(&vid_path, b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x01").unwrap();
        let md5_file_path = file_dir.join("0657e35a080aaeaa870a1660c07d05d0");
        fs::write(&md5_file_path, b"\x89PNG\r\n\x1a\nfake-png").unwrap();
        let doc_path = rec_dir.join("BaoCao_Q4_2024.xlsx");
        fs::write(&doc_path, b"PK\x03\x04fake-xlsx-content-123456").unwrap();

        // Modern Zalo PC `resource/<tid>/picture/<num>_<id1>_<id2>_<32hex>.jxl` & `resource/<tid>/Cache/*_{n,t}`
        let res_pic_path = res_pic_dir
            .join("1731111222333_1014401422666468184_1943001684283423421_aabbccddeeff00112233445566778899.jxl");
        fs::write(&res_pic_path, b"\xff\x0a\x1a\x49resource-jxl-original").unwrap();
        let res_cache_t = res_cache_dir
            .join("1731111222333_1014401422666468184_1943001684283423421_t");
        fs::write(&res_cache_t, b"\xff\xd8\xff\xe0thumb-jpeg").unwrap();
        let res_cache_n = res_cache_dir
            .join("1732222333444_1014401422666468184_1943001684283423421_n");
        fs::write(&res_cache_n, b"\xff\xd8\xff\xe0normal-jpeg").unwrap();
        let res_cache_n_thumb = res_cache_dir
            .join("1732222333444_1014401422666468184_1943001684283423421_t");
        fs::write(&res_cache_n_thumb, b"\xff\xd8\xff\xe0small-thumb").unwrap();

        // Modern Zalo PC `Cache/<tid>/gen-{h,n,t}-<32hex>`
        let gen_t_path = gen_cache_dir.join("gen-t-11223344556677889900aabbccddeeff");
        fs::write(&gen_t_path, b"\xff\xd8\xff\xe0gen-t-jpeg").unwrap();
        let gen_h_path = gen_cache_dir.join("gen-h-11223344556677889900aabbccddeeff");
        fs::write(&gen_h_path, b"\xff\xd8\xff\xe0gen-h-jpeg").unwrap();

        // Video poster in `richThumb`
        let vid_thumb_path =
            rich_thumb_dir.join("z6443429990142_99887766554433221100ffeeddccbbaa.jpg");
        fs::write(&vid_thumb_path, b"\xff\xd8\xff\xe0video-poster-jpeg").unwrap();

        // Excluded DB, .rescache, sticker/, and both root + nested XOR-obfuscated fileNoise/ MUST all be ignored
        fs::write(tmp.join("ZaloDownloads").join("secret.db"), b"SQLite format 3\0").unwrap();
        fs::write(pic_dir.join(".rescache"), b"cache").unwrap();
        fs::write(sticker_dir.join("sticker_icon.png"), b"\x89PNG").unwrap();
        fs::write(noise_dir.join("01af26b366cea3ec586499ade629c7a9"), b"\xc3\xd8\x90\x97").unwrap();
        fs::write(
            res_noise_dir.join("02af26b366cea3ec586499ade629c7a9"),
            b"\xc3\xd8\x90\x97",
        )
        .unwrap();

        let mut idx = LocalMediaIndex::build(std::slice::from_ref(&tmp));
        assert_eq!(idx.file_count(), 11);

        // 1. Photo matched by msgId (z<msgId>_*.jxl)
        let photo_cand = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "777888999".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/pic/67136e620162926e95e93dc4bc685889.jpg"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&photo_cand, None, None), Some(photo_path.clone()));

        // 2. Photo matched cross-extension by 32-hex hash stem even with different msgId (.jpg URL -> .jxl local file)
        let photo_by_stem = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "111222333".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/pic/67136e620162926e95e93dc4bc685889.jpg"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&photo_by_stem, None, None), Some(photo_path));

        // 3. Extensionless numeric video/<msgId> match + richThumb poster match (and never picks JPEG as video!)
        let vid_cand = MediaRelinkCandidate {
            thread_id: "g554433".to_string(),
            msg_id: "6443429990142".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "chat.video.msg".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/video/expired.mp4".to_string(),
            attachment_name: None,
            thumb_url: Some(
                "https://f61-zpg-r.zdn.vn/thumb/99887766554433221100ffeeddccbbaa.jpg".to_string(),
            ),
            ts: 0,
        };
        assert_eq!(idx.find_match(&vid_cand, None, None), Some(vid_path.clone()));
        assert_eq!(idx.find_thumb_match(&vid_cand), Some(vid_thumb_path));
        assert_eq!(
            detect_mime_for_local_file(&vid_path, &read_head_bytes(&vid_path)),
            "video/mp4"
        );

        // 4. `resource/<tid>/picture/<num>_<id1>_<id2>_<32hex>.jxl` preferred over `resource/<tid>/Cache/*_t`
        let res_jxl_cand = MediaRelinkCandidate {
            thread_id: "1014401422666468184".to_string(),
            msg_id: "9000000001".to_string(),
            cli_msg_id: Some("1731111222333".to_string()),
            sender_id: "1014401422666468184".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url:
                "https://f61-zpg-r.zdn.vn/pic/aabbccddeeff00112233445566778899.jpg".to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&res_jxl_cand, None, None), Some(res_pic_path));

        // 5. `resource/<tid>/Cache/*_n` preferred over `*_t` when original `.jxl` is absent
        let res_cache_cand = MediaRelinkCandidate {
            thread_id: "1014401422666468184".to_string(),
            msg_id: "9000000002".to_string(),
            cli_msg_id: Some("1732222333444".to_string()),
            sender_id: "1014401422666468184".to_string(),
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/pic/expired_no_hash.jpg".to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&res_cache_cand, None, None), Some(res_cache_n));

        // 6. `Cache/<tid>/gen-h-<32hex>` preferred over `gen-t-<32hex>`
        let gen_cache_cand = MediaRelinkCandidate {
            thread_id: "2167762919749885278".to_string(),
            msg_id: "9000000003".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "chat.photo".to_string(),
            attachment_url:
                "https://f61-zpg-r.zdn.vn/pic/11223344556677889900aabbccddeeff.jpg".to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&gen_cache_cand, None, None), Some(gen_h_path));

        // 7. Video message must NEVER match a JPEG photo cache file in `resource/*/Cache`
        let missing_vid_cand = MediaRelinkCandidate {
            thread_id: "1014401422666468184".to_string(),
            msg_id: "9000000004".to_string(),
            cli_msg_id: Some("1732222333444".to_string()),
            sender_id: "1014401422666468184".to_string(),
            msg_type: "chat.video.msg".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/video/missing.mp4".to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&missing_vid_cand, None, None), None);

        // 8. Extensionless MD5-named file in ZaloDownloads/file matched by URL stem
        let md5_cand = MediaRelinkCandidate {
            thread_id: "1001".to_string(),
            msg_id: "555555".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "chat.photo".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/file/0657e35a080aaeaa870a1660c07d05d0.png"
                .to_string(),
            attachment_name: None,
            thumb_url: None,
            ts: 0,
        };
        assert_eq!(idx.find_match(&md5_cand, None, None), Some(md5_file_path.clone()));
        assert_eq!(
            detect_mime_for_local_file(&md5_file_path, &read_head_bytes(&md5_file_path)),
            "image/png"
        );

        // 9. Document in Zalo Received Files matched by unique attachment filename + mtime proximity
        let now_ms = chrono::Utc::now().timestamp_millis();
        let doc_cand = MediaRelinkCandidate {
            thread_id: "1001".to_string(),
            msg_id: "888111222".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "share.file".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/dl/expired_token".to_string(),
            attachment_name: Some("BaoCao_Q4_2024.xlsx".to_string()),
            thumb_url: None,
            ts: now_ms,
        };
        assert_eq!(idx.find_match(&doc_cand, None, None), Some(doc_path.clone()));

        // 10. Tier 3 rejects unique basename without size/md5 when ts is stale (>14d) or missing (0)
        //     and there is no matching thread-folder hint, preventing cross-chat mislinking.
        let stale_doc_cand = MediaRelinkCandidate {
            ts: now_ms - (30 * 86_400_000),
            ..doc_cand.clone()
        };
        assert_eq!(idx.find_match(&stale_doc_cand, None, None), None);
        let zero_ts_doc_cand = MediaRelinkCandidate {
            ts: 0,
            ..doc_cand.clone()
        };
        assert_eq!(idx.find_match(&zero_ts_doc_cand, None, None), None);
        // If expected_size is provided and does NOT match, Tier 3 must not fall through to basename.
        assert_eq!(idx.find_match(&doc_cand, Some(999_999), None), None);

        // 11. Tier 3 still matches a file under a matching thread-folder hint even when ts is stale.
        let thread_doc_dir = tmp.join("ZaloDownloads").join("file").join("2002001");
        fs::create_dir_all(&thread_doc_dir).unwrap();
        let thread_doc_path = thread_doc_dir.join("HopDong_2024.pdf");
        fs::write(&thread_doc_path, b"%PDF-1.4 sample thread doc").unwrap();
        let mut idx2 = LocalMediaIndex::build(std::slice::from_ref(&tmp));
        let thread_doc_cand = MediaRelinkCandidate {
            thread_id: "2002001".to_string(),
            msg_id: "888111333".to_string(),
            cli_msg_id: None,
            sender_id: String::new(),
            msg_type: "share.file".to_string(),
            attachment_url: "https://f61-zpg-r.zdn.vn/dl/expired_token_2".to_string(),
            attachment_name: Some("HopDong_2024.pdf".to_string()),
            thumb_url: None,
            ts: now_ms - (90 * 86_400_000),
        };
        assert_eq!(idx2.find_match(&thread_doc_cand, None, None), Some(thread_doc_path));
        // Wrong thread with stale ts must NOT match thread 2002001's document!
        let wrong_thread_doc_cand = MediaRelinkCandidate {
            thread_id: "9999001".to_string(),
            ..thread_doc_cand
        };
        assert_eq!(idx2.find_match(&wrong_thread_doc_cand, None, None), None);

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn recognizes_resource_g_group_dir_and_tier1b_isolated_sender_ts_matching() {
        assert_eq!(
            normalize_thread_dir_hint("g7824449531222093021").as_deref(),
            Some("7824449531222093021")
        );
        assert_eq!(
            normalize_thread_dir_hint("554433_group").as_deref(),
            Some("554433")
        );
        assert_eq!(
            normalize_thread_dir_hint("1014401422666468184").as_deref(),
            Some("1014401422666468184")
        );
        assert_eq!(normalize_thread_dir_hint("group"), None);

        let tmp = std::env::temp_dir().join(format!(
            "teza_sync2_media_tier1b_test_{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&tmp);
        let group_pic_dir = tmp
            .join("ZaloDownloads")
            .join("resource")
            .join("g7824449531222093021")
            .join("picture");
        let group_cache_dir = tmp
            .join("ZaloDownloads")
            .join("resource")
            .join("g7824449531222093021")
            .join("Cache");
        fs::create_dir_all(&group_pic_dir).unwrap();
        fs::create_dir_all(&group_cache_dir).unwrap();

        // Isolated photo (both picture .jxl and Cache _t share the SAME file_ts -> must pick .jxl!)
        let iso_pic = group_pic_dir.join(
            "1795074472080_3948477506211801984_g7824449531222093021_28d756a1428e89afc55c8142f8c99e60.jxl",
        );
        let iso_thumb = group_cache_dir
            .join("1795074472080_3948477506211801984_g7824449531222093021_t");
        fs::write(&iso_pic, b"\xff\x0a\x1a\x49isolated-jxl").unwrap();
        fs::write(&iso_thumb, b"\xff\xd8\xff\xe0isolated-thumb").unwrap();

        // Ambiguous burst (two distinct file_ts 200ms apart from same sender -> MUST reject!)
        let burst_a = group_pic_dir.join(
            "1795094742100_3948477506211801984_g7824449531222093021_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jxl",
        );
        let burst_b = group_pic_dir.join(
            "1795094742300_3948477506211801984_g7824449531222093021_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb.jxl",
        );
        fs::write(&burst_a, b"\xff\x0a\x1a\x49burst-a").unwrap();
        fs::write(&burst_b, b"\xff\x0a\x1a\x49burst-b").unwrap();

        let idx = LocalMediaIndex::build(std::slice::from_ref(&tmp));
        let empty_claimed = HashSet::new();

        // Exact isolated match (`msg_ts = 1795074473921`, `file_ts = 1795074472080`, dt = 1841ms)
        let matched = idx.find_unique_sender_ts_photo_match(
            "7824449531222093021",
            "3948477506211801984",
            1_795_074_473_921,
            &empty_claimed,
        );
        assert_eq!(matched, Some((1_795_074_472_080, iso_pic)));

        // Wrong sender must NOT match
        assert_eq!(
            idx.find_unique_sender_ts_photo_match(
                "7824449531222093021",
                "9999999999999999999",
                1_795_074_473_921,
                &empty_claimed,
            ),
            None
        );

        // Already-claimed file_ts must NOT match
        let claimed = HashSet::from([1_795_074_472_080]);
        assert_eq!(
            idx.find_unique_sender_ts_photo_match(
                "7824449531222093021",
                "3948477506211801984",
                1_795_074_473_921,
                &claimed,
            ),
            None
        );

        // Ambiguous burst (2 distinct timestamps in window) must return None!
        assert_eq!(
            idx.find_unique_sender_ts_photo_match(
                "7824449531222093021",
                "3948477506211801984",
                1_795_094_742_500,
                &empty_claimed,
            ),
            None
        );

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

    #[test]
    fn detect_local_zalo_media_dirs_finds_downloads_and_documents_zalo_received_files() {
        let tmp = std::env::temp_dir().join(format!(
            "teza_detect_zrf_downloads_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let home = tmp.join("user");
        let onedrive = tmp.join("onedrive");
        let doc_zrf = home.join("Documents").join("Zalo Received Files");
        let dl_zrf = home.join("Downloads").join("Zalo Received Files");
        let od_dl_zrf = onedrive.join("Downloads").join("Zalo Received Files");
        fs::create_dir_all(&doc_zrf).unwrap();
        fs::create_dir_all(&dl_zrf).unwrap();
        fs::create_dir_all(&od_dl_zrf).unwrap();
        fs::write(doc_zrf.join("img.jpg"), b"123").unwrap();
        fs::write(dl_zrf.join("doc1.pdf"), b"123").unwrap();
        fs::write(dl_zrf.join("doc2.xlsx"), b"123").unwrap();
        fs::write(od_dl_zrf.join("sheet.xlsx"), b"123").unwrap();

        let detected = detect_local_zalo_media_dirs_with_roots(
            Some(&home),
            std::slice::from_ref(&onedrive),
            None,
            None,
        );
        assert_eq!(detected.len(), 3);
        // Sorted by file count descending -> Downloads (2 files) first!
        assert_eq!(detected[0].label, "Zalo Received Files (Downloads)");
        assert_eq!(detected[0].kind, "zalo_received_files");
        assert_eq!(detected[0].estimated_files, 2);
        let labels: HashSet<&str> = detected.iter().map(|d| d.label.as_str()).collect();
        assert!(labels.contains("Zalo Received Files (Documents)"));
        assert!(labels.contains("Zalo Received Files (Downloads)"));
        assert!(labels.contains("Zalo Received Files (OneDrive Downloads)"));

        let _ = fs::remove_dir_all(&tmp);
    }
}
