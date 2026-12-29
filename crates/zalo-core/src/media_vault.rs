use std::collections::{HashMap, HashSet};
use std::fmt;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex, RwLock as StdRwLock};
use std::time::{Duration, Instant, SystemTime};

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{anyhow, bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::io::{AsyncSeekExt, AsyncWriteExt};
use tokio::sync::{Mutex as AsyncMutex, Notify, Semaphore};

use crate::data_dir::{self, StoragePaths};
use crate::dpapi;
use crate::relay::RelayConfig;
use crate::session::{
    format_media_network_error, infer_streamed_media_mime, is_forbidden_svg_mime,
    normalize_allowed_gif_url, parse_content_disposition_filename, MediaDownloadError, Session,
    SessionError, StreamedMediaMeta,
};
use crate::store::{
    MediaObjectRecord, MediaVaultStatsDto, MessageMediaRecord, MessageStore, MessageStoreReader,
    MEDIA_CDN_STATUS_EXPIRED, MEDIA_CDN_STATUS_OK, MEDIA_CDN_STATUS_UNKNOWN,
    MEDIA_LOCAL_STATE_LOCAL,
};

const DEFAULT_QUOTA_MB: u64 = 4096;
pub const DEFAULT_AUTO_DOWNLOAD_MAX_MB: u64 = 20;
pub const MAX_AUTO_DOWNLOAD_MAX_MB: u64 = 500;
const URGENT_DOWNLOAD_CONCURRENCY_LIMIT: usize = 8;
const FOREGROUND_DOWNLOAD_CONCURRENCY_LIMIT: usize = 6;
const BACKGROUND_DOWNLOAD_CONCURRENCY_LIMIT: usize = 2;
const URL_HIT_CACHE_MAX_ENTRIES: usize = 2048;
const LINKED_MSG_CACHE_MAX_ENTRIES: usize = 4096;

#[derive(Debug, Default)]
struct UrlHitCache {
    seq: u64,
    entries: HashMap<String, (u64, MediaObjectRecord)>,
    linked_msgs: HashSet<(String, String, String, String)>,
}

impl UrlHitCache {
    fn get(&mut self, url_hash: &str) -> Option<MediaObjectRecord> {
        let next_seq = self.seq.wrapping_add(1);
        if let Some((s, obj)) = self.entries.get_mut(url_hash) {
            *s = next_seq;
            self.seq = next_seq;
            return Some(obj.clone());
        }
        None
    }

    fn put(&mut self, url_hash: &str, obj: &MediaObjectRecord) {
        if url_hash.is_empty() || obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            return;
        }
        self.seq = self.seq.wrapping_add(1);
        let seq = self.seq;
        self.entries.insert(url_hash.to_string(), (seq, obj.clone()));
        if self.entries.len() > URL_HIT_CACHE_MAX_ENTRIES {
            // Evict oldest ~25% in one pass to amortize cost.
            let mut order: Vec<(u64, String)> = self
                .entries
                .iter()
                .map(|(k, (s, _))| (*s, k.clone()))
                .collect();
            order.sort_unstable_by_key(|(s, _)| *s);
            let remove_count = self.entries.len().saturating_sub(URL_HIT_CACHE_MAX_ENTRIES * 3 / 4);
            for (_, k) in order.into_iter().take(remove_count) {
                self.entries.remove(&k);
            }
        }
    }

    fn is_msg_linked(&self, tid: &str, mid: &str, variant: &str, sha256: &str) -> bool {
        self.linked_msgs.contains(&(
            tid.to_string(),
            mid.to_string(),
            variant.to_string(),
            sha256.to_string(),
        ))
    }

    fn mark_msg_linked(&mut self, tid: &str, mid: &str, variant: &str, sha256: &str) {
        if self.linked_msgs.len() >= LINKED_MSG_CACHE_MAX_ENTRIES {
            self.linked_msgs.clear();
        }
        self.linked_msgs.insert((
            tid.to_string(),
            mid.to_string(),
            variant.to_string(),
            sha256.to_string(),
        ));
    }

    fn remove(&mut self, url_hash: &str) {
        self.entries.remove(url_hash);
    }

    fn remove_by_rel_paths(&mut self, rel_paths: &[String]) {
        if rel_paths.is_empty() || self.entries.is_empty() {
            return;
        }
        self.entries.retain(|_, (_, obj)| {
            obj.local_rel_path
                .as_deref()
                .is_none_or(|rel| !rel_paths.iter().any(|p| p == rel))
        });
    }

    fn clear(&mut self) {
        self.entries.clear();
        self.linked_msgs.clear();
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum DownloadPriority {
    /// Highest: Lightbox viewer, manual click-to-download, or active-chat thumbnail.
    Urgent = 0,
    /// Active conversation full-res images, videos, audio, stickers.
    ActiveThread = 1,
    /// Non-active threads, sidebar avatars, pop-out windows.
    Normal = 2,
    /// Separate 2-slot background lane: auto-cache, auto-download, startup catchup.
    Background = 3,
}

#[derive(Debug)]
struct PendingForegroundWaiter {
    seq: u64,
    base_priority: DownloadPriority,
    thread_id: Option<String>,
    is_thumb: bool,
    granted: Arc<AtomicBool>,
    notify: Arc<Notify>,
}

#[derive(Debug)]
struct ForegroundGateState {
    in_flight: usize,
    next_seq: u64,
    waiters: Vec<PendingForegroundWaiter>,
}

#[derive(Debug)]
struct ForegroundPriorityGate {
    capacity: usize,
    state: StdMutex<ForegroundGateState>,
}

fn effective_foreground_rank(
    base: DownloadPriority,
    req_tid: Option<&str>,
    is_thumb: bool,
    active_tid: Option<&str>,
) -> u8 {
    match base {
        DownloadPriority::Urgent => 0,
        DownloadPriority::ActiveThread | DownloadPriority::Normal => {
            let matches_active = match (req_tid, active_tid) {
                (Some(r), Some(a)) => !a.is_empty() && r == a,
                _ => false,
            };
            if matches_active {
                if is_thumb {
                    0
                } else {
                    1
                }
            } else if is_thumb {
                2
            } else {
                3
            }
        }
        DownloadPriority::Background => 4,
    }
}

impl ForegroundPriorityGate {
    fn new(capacity: usize) -> Self {
        Self {
            capacity: capacity.max(1),
            state: StdMutex::new(ForegroundGateState {
                in_flight: 0,
                next_seq: 1,
                waiters: Vec::new(),
            }),
        }
    }

    fn release_slot_locked(state: &mut ForegroundGateState, active_tid: Option<&str>) -> Option<Arc<Notify>> {
        if state.waiters.is_empty() {
            state.in_flight = state.in_flight.saturating_sub(1);
            return None;
        }
        let mut best_idx = 0usize;
        let mut best_key = (
            effective_foreground_rank(
                state.waiters[0].base_priority,
                state.waiters[0].thread_id.as_deref(),
                state.waiters[0].is_thumb,
                active_tid,
            ),
            std::cmp::Reverse(state.waiters[0].seq),
        );
        for (idx, w) in state.waiters.iter().enumerate().skip(1) {
            let key = (
                effective_foreground_rank(
                    w.base_priority,
                    w.thread_id.as_deref(),
                    w.is_thumb,
                    active_tid,
                ),
                std::cmp::Reverse(w.seq),
            );
            if key < best_key {
                best_key = key;
                best_idx = idx;
            }
        }
        let chosen = state.waiters.swap_remove(best_idx);
        chosen.granted.store(true, Ordering::Release);
        Some(chosen.notify)
    }

    async fn acquire(
        self: &Arc<Self>,
        base_priority: DownloadPriority,
        req_tid: Option<&str>,
        is_thumb: bool,
        active_thread_id: &Arc<StdRwLock<Option<String>>>,
    ) -> ForegroundPermit {
        let waiter_info = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            if st.in_flight < self.capacity {
                st.in_flight += 1;
                None
            } else {
                let seq = st.next_seq;
                st.next_seq = st.next_seq.wrapping_add(1);
                let granted = Arc::new(AtomicBool::new(false));
                let notify = Arc::new(Notify::new());
                st.waiters.push(PendingForegroundWaiter {
                    seq,
                    base_priority,
                    thread_id: req_tid
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToOwned::to_owned),
                    is_thumb,
                    granted: Arc::clone(&granted),
                    notify: Arc::clone(&notify),
                });
                Some((seq, granted, notify))
            }
        };

        let Some((seq, granted, notify)) = waiter_info else {
            return ForegroundPermit {
                gate: Arc::clone(self),
                active_thread_id: Arc::clone(active_thread_id),
            };
        };

        struct WaiterCleanupGuard {
            gate: Arc<ForegroundPriorityGate>,
            active_thread_id: Arc<StdRwLock<Option<String>>>,
            seq: u64,
            granted: Arc<AtomicBool>,
            armed: bool,
        }

        impl Drop for WaiterCleanupGuard {
            fn drop(&mut self) {
                if !self.armed {
                    return;
                }
                let next_notify = {
                    let active_tid = self
                        .active_thread_id
                        .read()
                        .unwrap_or_else(|e| e.into_inner())
                        .clone();
                    let mut st = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
                    if let Some(pos) = st.waiters.iter().position(|w| w.seq == self.seq) {
                        st.waiters.swap_remove(pos);
                        None
                    } else if self.granted.load(Ordering::Acquire) {
                        ForegroundPriorityGate::release_slot_locked(&mut st, active_tid.as_deref())
                    } else {
                        None
                    }
                };
                if let Some(n) = next_notify {
                    n.notify_one();
                }
            }
        }

        let mut guard = WaiterCleanupGuard {
            gate: Arc::clone(self),
            active_thread_id: Arc::clone(active_thread_id),
            seq,
            granted: Arc::clone(&granted),
            armed: true,
        };

        loop {
            let fut = notify.notified();
            tokio::pin!(fut);
            fut.as_mut().enable();
            if granted.load(Ordering::Acquire) {
                guard.armed = false;
                return ForegroundPermit {
                    gate: Arc::clone(self),
                    active_thread_id: Arc::clone(active_thread_id),
                };
            }
            fut.await;
        }
    }
}

struct ForegroundPermit {
    gate: Arc<ForegroundPriorityGate>,
    active_thread_id: Arc<StdRwLock<Option<String>>>,
}

impl Drop for ForegroundPermit {
    fn drop(&mut self) {
        let next_notify = {
            let active_tid = self
                .active_thread_id
                .read()
                .unwrap_or_else(|e| e.into_inner())
                .clone();
            let mut st = self.gate.state.lock().unwrap_or_else(|e| e.into_inner());
            ForegroundPriorityGate::release_slot_locked(&mut st, active_tid.as_deref())
        };
        if let Some(n) = next_notify {
            n.notify_one();
        }
    }
}

#[allow(dead_code)]
enum DownloadLanePermit {
    Foreground(ForegroundPermit),
    Background(tokio::sync::OwnedSemaphorePermit),
}
const TOUCH_FLUSH_THRESHOLD: usize = 32;
const IO_BUF_LEN: usize = 64 * 1024;
const MIME_PROBE_WINDOW_BYTES: usize = 64 * 1024;
const CLEAR_CACHE_TMP_STALE_AGE: Duration = Duration::from_secs(3600);
const PARTIAL_DOWNLOAD_STALE_AGE: Duration = Duration::from_secs(24 * 60 * 60);

pub const RESUMABLE_DOWNLOAD_THRESHOLD_BYTES: u64 = 10 * 1024 * 1024;
pub const RESUMABLE_PART_CHUNK_BYTES: u64 = 1024 * 1024;
const PART_CHECKPOINT_VERSION: u32 = 1;

static NEXT_VAULT_TMP_ID: AtomicU64 = AtomicU64::new(1);

fn contains_bytes(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    haystack.windows(needle.len()).any(|w| w == needle)
}

fn bytes_contain_head_or_tail(bytes: &[u8], needle: &[u8]) -> bool {
    let head_len = bytes.len().min(MIME_PROBE_WINDOW_BYTES);
    if contains_bytes(&bytes[..head_len], needle) {
        return true;
    }
    if bytes.len() > MIME_PROBE_WINDOW_BYTES {
        let tail_start = bytes.len() - MIME_PROBE_WINDOW_BYTES;
        return contains_bytes(&bytes[tail_start..], needle);
    }
    false
}

pub fn is_generic_mime(mime: &str) -> bool {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        ""
            | "application/octet-stream"
            | "binary/octet-stream"
            | "application/binary"
            | "application/zip"
            | "application/x-zip-compressed"
            | "application/x-zip"
            | "multipart/x-zip"
    )
}

fn is_zip_container_mime(mime: &str) -> bool {
    let base = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "application/zip"
            | "application/x-zip-compressed"
            | "application/x-zip"
            | "multipart/x-zip"
    )
}

fn is_valid_aac_adts_header(bytes: &[u8]) -> bool {
    if bytes.len() < 7 || bytes[0] != 0xFF || (bytes[1] & 0xF6) != 0xF0 {
        return false;
    }
    let sampling_freq_idx = (bytes[2] >> 2) & 0x0F;
    if sampling_freq_idx >= 13 {
        return false;
    }
    let frame_len = (((bytes[3] & 0x03) as usize) << 11)
        | ((bytes[4] as usize) << 3)
        | (((bytes[5] & 0xE0) as usize) >> 5);
    frame_len >= 7
}

fn sniff_isobmff_mime(bytes: &[u8]) -> &'static str {
    let major = &bytes[8..12];
    match major {
        b"M4A " | b"M4B " => "audio/mp4",
        b"qt  " => "video/quicktime",
        b"avif" | b"avis" => "image/avif",
        b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis" => "image/heic",
        b"mif1" | b"msf1" => {
            let box_len = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
            let scan_end = if box_len >= 16 {
                box_len.min(bytes.len()).min(64)
            } else {
                bytes.len().min(64)
            };
            let mut off = 16usize;
            while off + 4 <= scan_end {
                let brand = &bytes[off..off + 4];
                if brand == b"avif" || brand == b"avis" {
                    return "image/avif";
                }
                if matches!(
                    brand,
                    b"heic" | b"heix" | b"hevc" | b"hevx" | b"heim" | b"heis"
                ) {
                    return "image/heic";
                }
                off += 4;
            }
            "image/heic"
        }
        b"3gp4" | b"3gp5" | b"3gp6" | b"3gp7" | b"3g2a" | b"3g2b" => "video/3gpp",
        _ => "video/mp4",
    }
}

pub fn sniff_mime_from_bytes(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Some("image/png");
    }
    if bytes.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Some("image/jpeg");
    }
    if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        return Some("image/gif");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" {
        match &bytes[8..12] {
            b"WEBP" => return Some("image/webp"),
            b"WAVE" => return Some("audio/wav"),
            b"AVI " => return Some("video/x-msvideo"),
            _ => {}
        }
    }
    if bytes.starts_with(b"BM") && bytes.len() >= 14 && bytes[6..10] == [0, 0, 0, 0] {
        return Some("image/bmp");
    }
    if bytes.starts_with(b"II*\0") || bytes.starts_with(b"MM\0*") {
        return Some("image/tiff");
    }
    if bytes.len() >= 6
        && bytes[0..4] == [0x00, 0x00, 0x01, 0x00]
        && u16::from_le_bytes([bytes[4], bytes[5]]) > 0
    {
        return Some("image/x-icon");
    }
    if bytes.starts_with(&[
        0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A,
    ]) || (bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0x0A)
    {
        return Some("image/jxl");
    }
    if bytes.starts_with(b"%PDF-") {
        return Some("application/pdf");
    }
    if bytes.starts_with(b"Rar!\x1a\x07\x00") || bytes.starts_with(b"Rar!\x1a\x07\x01\x00") {
        return Some("application/vnd.rar");
    }
    if bytes.starts_with(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C]) {
        return Some("application/x-7z-compressed");
    }
    if bytes.starts_with(&[0x1F, 0x8B, 0x08]) {
        return Some("application/gzip");
    }
    if bytes.len() >= 10
        && bytes.starts_with(b"BZh")
        && bytes[3].is_ascii_digit()
        && &bytes[4..10] == b"\x31\x41\x59\x26\x53\x59"
    {
        return Some("application/x-bzip2");
    }
    if bytes.starts_with(&[0xFD, 0x37, 0x7A, 0x58, 0x5A, 0x00]) {
        return Some("application/x-xz");
    }
    if bytes.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) {
        return Some("application/zstd");
    }
    if bytes.starts_with(b"{\\rtf") {
        return Some("application/rtf");
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" {
        return Some(sniff_isobmff_mime(bytes));
    }
    if bytes.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]) {
        let head = &bytes[..bytes.len().min(64)];
        if head
            .windows(4)
            .any(|w| w.eq_ignore_ascii_case(b"webm"))
        {
            return Some("video/webm");
        }
        return Some("video/x-matroska");
    }
    if bytes.starts_with(b"OggS") {
        return Some("audio/ogg");
    }
    if bytes.starts_with(b"fLaC") {
        return Some("audio/flac");
    }
    if bytes.starts_with(b"#!AMR\n") || bytes.starts_with(b"#!AMR-WB\n") {
        return Some("audio/amr");
    }
    if bytes.starts_with(b"ID3")
        || (bytes.len() >= 2
            && bytes[0] == 0xFF
            && matches!(bytes[1], 0xFB | 0xFA | 0xF3 | 0xF2 | 0xE3 | 0xE2))
    {
        return Some("audio/mpeg");
    }
    if is_valid_aac_adts_header(bytes) {
        return Some("audio/aac");
    }
    if bytes.starts_with(b"PK\x03\x04") || bytes.starts_with(b"PK\x05\x06") {
        if bytes_contain_head_or_tail(bytes, b"xl/workbook.bin") {
            return Some("application/vnd.ms-excel.sheet.binary.macroenabled.12");
        }
        if bytes_contain_head_or_tail(bytes, b"xl/workbook.xml")
            || bytes_contain_head_or_tail(bytes, b"xl/worksheets/")
        {
            if bytes_contain_head_or_tail(bytes, b"xl/vbaProject.bin") {
                return Some("application/vnd.ms-excel.sheet.macroenabled.12");
            }
            return Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        }
        if bytes_contain_head_or_tail(bytes, b"word/document.xml") {
            if bytes_contain_head_or_tail(bytes, b"word/vbaProject.bin") {
                return Some("application/vnd.ms-word.document.macroenabled.12");
            }
            return Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
        }
        if bytes_contain_head_or_tail(bytes, b"ppt/presentation.xml") {
            if bytes_contain_head_or_tail(bytes, b"ppt/vbaProject.bin") {
                return Some("application/vnd.ms-powerpoint.presentation.macroenabled.12");
            }
            return Some(
                "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            );
        }
        if bytes_contain_head_or_tail(bytes, b"mimetypeapplication/vnd.oasis.opendocument.text") {
            return Some("application/vnd.oasis.opendocument.text");
        }
        if bytes_contain_head_or_tail(
            bytes,
            b"mimetypeapplication/vnd.oasis.opendocument.spreadsheet",
        ) {
            return Some("application/vnd.oasis.opendocument.spreadsheet");
        }
        if bytes_contain_head_or_tail(
            bytes,
            b"mimetypeapplication/vnd.oasis.opendocument.presentation",
        ) {
            return Some("application/vnd.oasis.opendocument.presentation");
        }
        if bytes_contain_head_or_tail(bytes, b"mimetypeapplication/epub+zip") {
            return Some("application/epub+zip");
        }
        if bytes_contain_head_or_tail(bytes, b"AndroidManifest.xml") {
            return Some("application/vnd.android.package-archive");
        }
        return Some("application/zip");
    }
    if bytes.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1]) {
        if bytes_contain_head_or_tail(bytes, b"W\0o\0r\0d\0D\0o\0c\0u\0m\0e\0n\0t\0\0") {
            return Some("application/msword");
        }
        if bytes_contain_head_or_tail(
            bytes,
            b"P\0o\0w\0e\0r\0P\0o\0i\0n\0t\0 \0D\0o\0c\0u\0m\0e\0n\0t\0\0",
        ) {
            return Some("application/vnd.ms-powerpoint");
        }
        if bytes_contain_head_or_tail(bytes, b"W\0o\0r\0k\0b\0o\0o\0k\0\0")
            || bytes_contain_head_or_tail(bytes, b"B\0o\0o\0k\0\0")
        {
            return Some("application/vnd.ms-excel");
        }
    }
    None
}

pub fn mime_from_extension_safe(ext: &str) -> Option<&'static str> {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "jfif" => Some("image/jpeg"),
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "bmp" => Some("image/bmp"),
        "tif" | "tiff" => Some("image/tiff"),
        "ico" => Some("image/x-icon"),
        "heic" => Some("image/heic"),
        "heif" => Some("image/heif"),
        "avif" => Some("image/avif"),
        "jxl" => Some("image/jxl"),
        "mp4" | "m4v" => Some("video/mp4"),
        "mov" => Some("video/quicktime"),
        "webm" => Some("video/webm"),
        "mkv" => Some("video/x-matroska"),
        "avi" => Some("video/x-msvideo"),
        "wmv" => Some("video/x-ms-wmv"),
        "flv" => Some("video/x-flv"),
        "3gp" => Some("video/3gpp"),
        "ogv" => Some("video/ogg"),
        "mpg" | "mpeg" => Some("video/mpeg"),
        "mp3" => Some("audio/mpeg"),
        "m4a" => Some("audio/mp4"),
        "aac" => Some("audio/aac"),
        "ogg" => Some("audio/ogg"),
        "opus" => Some("audio/opus"),
        "wav" => Some("audio/wav"),
        "flac" => Some("audio/flac"),
        "amr" => Some("audio/amr"),
        "pdf" => Some("application/pdf"),
        "xlsx" => Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"),
        "xlsm" => Some("application/vnd.ms-excel.sheet.macroenabled.12"),
        "xlsb" => Some("application/vnd.ms-excel.sheet.binary.macroenabled.12"),
        "xls" => Some("application/vnd.ms-excel"),
        "docx" => Some("application/vnd.openxmlformats-officedocument.wordprocessingml.document"),
        "docm" => Some("application/vnd.ms-word.document.macroenabled.12"),
        "doc" => Some("application/msword"),
        "pptx" => Some("application/vnd.openxmlformats-officedocument.presentationml.presentation"),
        "pptm" => Some("application/vnd.ms-powerpoint.presentation.macroenabled.12"),
        "ppt" => Some("application/vnd.ms-powerpoint"),
        "odt" => Some("application/vnd.oasis.opendocument.text"),
        "ods" => Some("application/vnd.oasis.opendocument.spreadsheet"),
        "odp" => Some("application/vnd.oasis.opendocument.presentation"),
        "epub" => Some("application/epub+zip"),
        "apk" => Some("application/vnd.android.package-archive"),
        "zip" => Some("application/zip"),
        "rar" => Some("application/vnd.rar"),
        "7z" => Some("application/x-7z-compressed"),
        "gz" | "tgz" => Some("application/gzip"),
        "tar" => Some("application/x-tar"),
        "bz2" => Some("application/x-bzip2"),
        "xz" => Some("application/x-xz"),
        "zst" => Some("application/zstd"),
        "txt" | "log" => Some("text/plain"),
        "md" => Some("text/markdown"),
        "csv" => Some("text/csv"),
        "tsv" => Some("text/tab-separated-values"),
        "json" => Some("application/json"),
        "xml" => Some("application/xml"),
        "rtf" => Some("application/rtf"),
        "html" | "htm" => Some("text/html"),
        _ => None,
    }
}

fn extract_ext_hint(s: &str) -> Option<&str> {
    let path = s.split(['?', '#']).next().unwrap_or("");
    let seg = path.rsplit(['/', '\\']).next().unwrap_or(path);
    let (stem, ext) = seg.rsplit_once('.')?;
    if stem.trim_matches('.').is_empty() || ext.is_empty() || ext.len() > 10 {
        return None;
    }
    Some(ext)
}

fn resolve_effective_mime_from_probe(
    provided_mime: &str,
    probe: &[u8],
    original_name: Option<&str>,
    url_opt: Option<&str>,
) -> String {
    let trimmed = provided_mime.trim();
    if !is_generic_mime(trimmed) && !crate::session::is_forbidden_svg_mime(trimmed) {
        return trimmed.to_string();
    }
    if let Some(sniffed) = sniff_mime_from_bytes(probe) {
        return sniffed.to_string();
    }
    if is_zip_container_mime(trimmed) {
        return "application/zip".to_string();
    }
    if let Some(ext) = original_name
        .and_then(extract_ext_hint)
        .or_else(|| url_opt.and_then(extract_ext_hint))
    {
        if let Some(m) = mime_from_extension_safe(ext) {
            return m.to_string();
        }
    }
    "application/octet-stream".to_string()
}

fn read_file_head_and_tail_probe(path: &Path) -> Vec<u8> {
    let Ok(mut file) = File::open(path) else {
        return Vec::new();
    };
    let Ok(meta) = file.metadata() else {
        return Vec::new();
    };
    let total = meta.len();
    if total == 0 {
        return Vec::new();
    }
    let window = MIME_PROBE_WINDOW_BYTES as u64;
    if total <= window * 2 {
        let mut buf = Vec::with_capacity(total as usize);
        let _ = file.read_to_end(&mut buf);
        return buf;
    }
    let mut head = vec![0u8; MIME_PROBE_WINDOW_BYTES];
    if file.read_exact(&mut head).is_err() {
        return Vec::new();
    }
    if file.seek(SeekFrom::Start(total - window)).is_ok() {
        let mut tail = vec![0u8; MIME_PROBE_WINDOW_BYTES];
        if file.read_exact(&mut tail).is_ok() {
            head.extend_from_slice(&tail);
        }
    }
    head
}

fn slice_head_and_tail_probe(bytes: &[u8]) -> std::borrow::Cow<'_, [u8]> {
    if bytes.len() <= MIME_PROBE_WINDOW_BYTES * 2 {
        return std::borrow::Cow::Borrowed(bytes);
    }
    let mut out = Vec::with_capacity(MIME_PROBE_WINDOW_BYTES * 2);
    out.extend_from_slice(&bytes[..MIME_PROBE_WINDOW_BYTES]);
    out.extend_from_slice(&bytes[bytes.len() - MIME_PROBE_WINDOW_BYTES..]);
    std::borrow::Cow::Owned(out)
}

fn default_quota_mb() -> u64 {
    DEFAULT_QUOTA_MB
}

fn default_true() -> bool {
    true
}

fn volatile_zeroize(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        unsafe {
            std::ptr::write_volatile(b, 0);
        }
    }
    std::sync::atomic::compiler_fence(Ordering::SeqCst);
}

fn encode_hex_lower(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for &b in bytes {
        use std::fmt::Write;
        let _ = write!(out, "{b:02x}");
    }
    out
}

fn decode_sha256_hex(hex: &str) -> Result<[u8; 32]> {
    let trimmed = hex.trim();
    if trimmed.len() != 64 {
        bail!("SHA-256 hex không hợp lệ (độ dài {})", trimmed.len());
    }
    let mut out = [0u8; 32];
    for (i, slot) in out.iter_mut().enumerate() {
        let byte = u8::from_str_radix(&trimmed[i * 2..i * 2 + 2], 16)
            .with_context(|| format!("SHA-256 hex chứa ký tự không hợp lệ tại vị trí {i}"))?;
        *slot = byte;
    }
    Ok(out)
}

pub fn generate_protocol_token() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).context("OS CSPRNG failure")?;
    let hex = encode_hex_lower(&bytes);
    volatile_zeroize(&mut bytes);
    Ok(hex)
}

pub fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    std::hint::black_box(diff) == 0
}

fn default_auto_download_max_mb() -> u64 {
    DEFAULT_AUTO_DOWNLOAD_MAX_MB
}

pub fn clamp_auto_download_max_mb(raw_mb: u64) -> u64 {
    if raw_mb == 0 {
        DEFAULT_AUTO_DOWNLOAD_MAX_MB
    } else {
        raw_mb.clamp(1, MAX_AUTO_DOWNLOAD_MAX_MB)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub struct MediaVaultConfig {
    #[serde(default)]
    pub custom_vault_dir: Option<String>,
    #[serde(default = "default_quota_mb")]
    pub quota_mb: u64,
    #[serde(default = "default_true")]
    pub encrypt_at_rest: bool,
    #[serde(default = "default_true")]
    pub auto_cache_images: bool,
    #[serde(default = "default_true")]
    pub auto_cache_voice: bool,
    #[serde(default)]
    pub auto_cache_video_files: bool,
    #[serde(default = "default_true")]
    pub auto_download_files: bool,
    #[serde(default = "default_auto_download_max_mb")]
    pub auto_download_max_mb: u64,
    #[serde(default)]
    pub auto_download_dir: Option<String>,
}

impl Default for MediaVaultConfig {
    fn default() -> Self {
        Self {
            custom_vault_dir: None,
            quota_mb: DEFAULT_QUOTA_MB,
            encrypt_at_rest: true,
            auto_cache_images: true,
            auto_cache_voice: true,
            auto_cache_video_files: false,
            auto_download_files: true,
            auto_download_max_mb: DEFAULT_AUTO_DOWNLOAD_MAX_MB,
            auto_download_dir: None,
        }
    }
}

impl MediaVaultConfig {
    pub fn load_from_file(path: &Path) -> Self {
        let Ok(raw) = std::fs::read_to_string(path) else {
            return Self::default();
        };
        let mut cfg = serde_json::from_str::<Self>(&raw).unwrap_or_default();
        cfg.custom_vault_dir = cfg
            .custom_vault_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        cfg.auto_download_max_mb = clamp_auto_download_max_mb(cfg.auto_download_max_mb);
        cfg.auto_download_dir = cfg
            .auto_download_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        cfg
    }

    pub fn save_to_file(&self, path: &Path) -> Result<()> {
        let mut clean = self.clone();
        clean.custom_vault_dir = clean
            .custom_vault_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        clean.auto_download_max_mb = clamp_auto_download_max_mb(clean.auto_download_max_mb);
        clean.auto_download_dir = clean
            .auto_download_dir
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let json = serde_json::to_string_pretty(&clean)?;
        data_dir::write_private_atomic(path, json.as_bytes())
    }
}

pub struct VaultKey {
    bytes: [u8; 32],
}

impl VaultKey {
    pub fn from_bytes(bytes: [u8; 32]) -> Self {
        Self { bytes }
    }

    pub fn as_bytes(&self) -> &[u8; 32] {
        &self.bytes
    }

    pub fn load_or_create(key_path: &Path) -> Result<Self> {
        if key_path.exists() {
            let sealed = std::fs::read_to_string(key_path)
                .with_context(|| format!("Không đọc được tệp khóa media {}", key_path.display()))?;
            let mut plain = dpapi::unprotect_secret(sealed.trim())
                .context("Không giải mã được khóa media vault bằng DPAPI")?;
            let mut raw = B64
                .decode(plain.trim())
                .context("Khóa media vault giải mã không hợp lệ")?;
            unsafe {
                volatile_zeroize(plain.as_bytes_mut());
            }
            if raw.len() != 32 {
                volatile_zeroize(&mut raw);
                bail!("Độ dài khóa media vault không đúng 32 byte");
            }
            let mut key = [0u8; 32];
            key.copy_from_slice(&raw);
            volatile_zeroize(&mut raw);
            return Ok(Self { bytes: key });
        }

        let mut key = [0u8; 32];
        getrandom::fill(&mut key).context("Không tạo được khóa ngẫu nhiên CSPRNG")?;
        let mut b64 = B64.encode(key);
        let sealed_res = dpapi::protect_secret(&b64);
        unsafe {
            volatile_zeroize(b64.as_bytes_mut());
        }
        let sealed = match sealed_res {
            Ok(s) => s,
            Err(err) => {
                volatile_zeroize(&mut key);
                return Err(err);
            }
        };
        if let Err(err) = data_dir::write_private_atomic(key_path, sealed.as_bytes()) {
            volatile_zeroize(&mut key);
            return Err(err);
        }
        Ok(Self { bytes: key })
    }
}

impl fmt::Debug for VaultKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("VaultKey([REDACTED])")
    }
}

impl Drop for VaultKey {
    fn drop(&mut self) {
        volatile_zeroize(&mut self.bytes);
    }
}

pub struct ChunkedAeadFile;

#[derive(Debug, Clone, Copy)]
struct ChunkedHeader {
    chunk_size: u32,
    base_nonce: [u8; 12],
    plain_len: u64,
}

impl ChunkedHeader {
    fn num_chunks(&self) -> u64 {
        if self.plain_len == 0 {
            1
        } else {
            self.plain_len.div_ceil(u64::from(self.chunk_size))
        }
    }

    fn expected_enc_len(&self) -> Result<u64> {
        let tag_total = self
            .num_chunks()
            .checked_mul(ChunkedAeadFile::TAG_LEN as u64)
            .ok_or_else(|| anyhow!("Tràn số kích thước tệp mã hóa"))?;
        (ChunkedAeadFile::HEADER_LEN as u64)
            .checked_add(self.plain_len)
            .and_then(|v| v.checked_add(tag_total))
            .ok_or_else(|| anyhow!("Tràn số kích thước tệp mã hóa"))
    }

    fn chunk_plain_len(&self, chunk_idx: u64) -> usize {
        if self.plain_len == 0 {
            return 0;
        }
        let num = self.num_chunks();
        if chunk_idx + 1 < num {
            self.chunk_size as usize
        } else {
            let start = chunk_idx * u64::from(self.chunk_size);
            (self.plain_len - start) as usize
        }
    }

    fn chunk_enc_offset(&self, chunk_idx: u64) -> Result<u64> {
        let stride = u64::from(self.chunk_size) + ChunkedAeadFile::TAG_LEN as u64;
        chunk_idx
            .checked_mul(stride)
            .and_then(|v| v.checked_add(ChunkedAeadFile::HEADER_LEN as u64))
            .ok_or_else(|| anyhow!("Tràn số vị trí chunk"))
    }
}

impl ChunkedAeadFile {
    pub const MAGIC: [u8; 4] = *b"TZMB";
    pub const VERSION: u8 = 1;
    pub const DEFAULT_CHUNK_SIZE: u32 = 65_536;
    pub const HEADER_LEN: usize = 29;
    pub const TAG_LEN: usize = 16;
    const MAX_ALLOWED_CHUNK_SIZE: u32 = 16 * 1024 * 1024;

    fn derive_chunk_nonce(base_nonce: &[u8; 12], chunk_idx: u64) -> [u8; 12] {
        let mut nonce = *base_nonce;
        let idx_le = chunk_idx.to_le_bytes();
        for i in 0..8 {
            nonce[i] ^= idx_le[i];
        }
        nonce
    }

    fn build_aad(sha256_bytes: &[u8; 32], chunk_idx: u64, is_final: bool) -> [u8; 41] {
        let mut aad = [0u8; 41];
        aad[..32].copy_from_slice(sha256_bytes);
        aad[32..40].copy_from_slice(&chunk_idx.to_le_bytes());
        aad[40] = if is_final { 1 } else { 0 };
        aad
    }

    fn encode_header(chunk_size: u32, base_nonce: &[u8; 12], plain_len: u64) -> [u8; 29] {
        let mut hdr = [0u8; Self::HEADER_LEN];
        hdr[0..4].copy_from_slice(&Self::MAGIC);
        hdr[4] = Self::VERSION;
        hdr[5..9].copy_from_slice(&chunk_size.to_le_bytes());
        hdr[9..21].copy_from_slice(base_nonce);
        hdr[21..29].copy_from_slice(&plain_len.to_le_bytes());
        hdr
    }

    fn read_and_validate_header(file: &mut File) -> Result<ChunkedHeader> {
        let file_len = file.metadata()?.len();
        if file_len < Self::HEADER_LEN as u64 {
            bail!("Tệp media mã hóa bị hỏng (header quá ngắn)");
        }
        let mut raw = [0u8; Self::HEADER_LEN];
        file.seek(SeekFrom::Start(0))?;
        file.read_exact(&mut raw)
            .context("Không đọc được header tệp media mã hóa")?;
        if raw[0..4] != Self::MAGIC {
            bail!("Định dạng tệp media mã hóa không hợp lệ (sai magic TZMB)");
        }
        if raw[4] != Self::VERSION {
            bail!("Phiên bản tệp media mã hóa không được hỗ trợ ({})", raw[4]);
        }
        let chunk_size = u32::from_le_bytes(raw[5..9].try_into().expect("4-byte chunk_size"));
        if chunk_size == 0 || chunk_size > Self::MAX_ALLOWED_CHUNK_SIZE {
            bail!("Kích thước chunk không hợp lệ ({chunk_size})");
        }
        let mut base_nonce = [0u8; 12];
        base_nonce.copy_from_slice(&raw[9..21]);
        let plain_len = u64::from_le_bytes(raw[21..29].try_into().expect("8-byte plain_len"));
        let hdr = ChunkedHeader {
            chunk_size,
            base_nonce,
            plain_len,
        };
        let expected_len = hdr.expected_enc_len()?;
        if file_len != expected_len {
            bail!(
                "Tệp media mã hóa bị cắt cụt hoặc bị thay đổi kích thước (thực tế {file_len}, kỳ vọng {expected_len})"
            );
        }
        Ok(hdr)
    }

    fn open_private_write(path: &Path) -> Result<File> {
        if let Some(parent) = path.parent() {
            data_dir::ensure_private_dir(parent)?;
        }
        let mut opts = OpenOptions::new();
        opts.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        opts.open(path)
            .with_context(|| format!("Không tạo được tệp {}", path.display()))
    }

    pub fn encrypt_file_streaming(
        src_path: &Path,
        dst_path: &Path,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
    ) -> Result<u64> {
        let src_file = File::open(src_path)
            .with_context(|| format!("Không mở được tệp nguồn {}", src_path.display()))?;
        let plain_len = src_file.metadata()?.len();
        let mut reader = BufReader::with_capacity(IO_BUF_LEN, src_file);

        let dst_file = Self::open_private_write(dst_path)?;
        let res = Self::encrypt_reader_to_file(
            &mut reader,
            plain_len,
            dst_file,
            key,
            sha256_bytes,
            true,
        );
        if res.is_err() {
            let _ = std::fs::remove_file(dst_path);
        }
        res
    }

    pub fn encrypt_bytes_to_file(
        bytes: &[u8],
        dst_path: &Path,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
    ) -> Result<u64> {
        Self::encrypt_bytes_to_file_opt(bytes, dst_path, key, sha256_bytes, true)
    }

    pub fn encrypt_bytes_to_file_opt(
        bytes: &[u8],
        dst_path: &Path,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
        sync_file: bool,
    ) -> Result<u64> {
        let mut cursor = std::io::Cursor::new(bytes);
        let dst_file = Self::open_private_write(dst_path)?;
        let res = Self::encrypt_reader_to_file(
            &mut cursor,
            bytes.len() as u64,
            dst_file,
            key,
            sha256_bytes,
            sync_file,
        );
        if res.is_err() {
            let _ = std::fs::remove_file(dst_path);
        }
        res
    }

    fn encrypt_reader_to_file<R: Read>(
        reader: &mut R,
        plain_len: u64,
        dst_file: File,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
        sync_file: bool,
    ) -> Result<u64> {
        let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte AES-256 key");
        let chunk_size = Self::DEFAULT_CHUNK_SIZE;
        let mut base_nonce = [0u8; 12];
        getrandom::fill(&mut base_nonce).context("OS CSPRNG failure")?;

        let mut writer = BufWriter::with_capacity(IO_BUF_LEN + Self::TAG_LEN, dst_file);
        let header = Self::encode_header(chunk_size, &base_nonce, plain_len);
        writer.write_all(&header)?;

        if plain_len == 0 {
            let nonce_bytes = Self::derive_chunk_nonce(&base_nonce, 0);
            let aad = Self::build_aad(sha256_bytes, 0, true);
            let ct = cipher
                .encrypt(
                    Nonce::from_slice(&nonce_bytes),
                    Payload { msg: &[], aad: &aad },
                )
                .map_err(|_| anyhow!("Mã hóa chunk rỗng thất bại"))?;
            writer.write_all(&ct)?;
        } else {
            let num_chunks = plain_len.div_ceil(u64::from(chunk_size));
            let mut plain_buf = vec![0u8; chunk_size as usize];
            for chunk_idx in 0..num_chunks {
                let is_final = chunk_idx + 1 == num_chunks;
                let to_read = if is_final {
                    (plain_len - chunk_idx * u64::from(chunk_size)) as usize
                } else {
                    chunk_size as usize
                };
                reader.read_exact(&mut plain_buf[..to_read])?;
                let nonce_bytes = Self::derive_chunk_nonce(&base_nonce, chunk_idx);
                let aad = Self::build_aad(sha256_bytes, chunk_idx, is_final);
                let ct = cipher
                    .encrypt(
                        Nonce::from_slice(&nonce_bytes),
                        Payload {
                            msg: &plain_buf[..to_read],
                            aad: &aad,
                        },
                    )
                    .map_err(|_| anyhow!("Mã hóa chunk media thất bại"))?;
                writer.write_all(&ct)?;
            }
            let mut extra = [0u8; 1];
            if reader.read(&mut extra)? != 0 {
                bail!("Tệp nguồn thay đổi kích thước trong khi đang mã hóa");
            }
        }

        writer.flush()?;
        if sync_file {
            writer.get_ref().sync_all()?;
        }
        Ok(plain_len)
    }

    pub fn read_range(
        enc_path: &Path,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
        start: u64,
        end_inclusive: u64,
    ) -> Result<(Vec<u8>, u64)> {
        let mut file = File::open(enc_path)
            .with_context(|| format!("Không mở được tệp media {}", enc_path.display()))?;
        let hdr = Self::read_and_validate_header(&mut file)?;
        let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte AES-256 key");

        if hdr.plain_len == 0 {
            if start > 0 {
                bail!("Phạm vi byte vượt quá kích thước tệp rỗng");
            }
            let mut ct_buf = [0u8; Self::TAG_LEN];
            file.read_exact(&mut ct_buf)?;
            let nonce_bytes = Self::derive_chunk_nonce(&hdr.base_nonce, 0);
            let aad = Self::build_aad(sha256_bytes, 0, true);
            cipher
                .decrypt(
                    Nonce::from_slice(&nonce_bytes),
                    Payload {
                        msg: &ct_buf,
                        aad: &aad,
                    },
                )
                .map_err(|_| anyhow!("Giải mã tệp media thất bại (sai khóa hoặc bị sửa đổi)"))?;
            return Ok((Vec::new(), 0));
        }

        if start >= hdr.plain_len || start > end_inclusive {
            bail!(
                "Phạm vi byte không hợp lệ ({start}..={end_inclusive} / tổng {})",
                hdr.plain_len
            );
        }
        let effective_end = end_inclusive.min(hdr.plain_len - 1);
        let out_len_u64 = effective_end - start + 1;
        let out_len = usize::try_from(out_len_u64)
            .map_err(|_| anyhow!("Phạm vi đọc vượt quá giới hạn bộ nhớ"))?;

        let chunk_size_u64 = u64::from(hdr.chunk_size);
        let num_chunks = hdr.num_chunks();
        let first_chunk = start / chunk_size_u64;
        let last_chunk = effective_end / chunk_size_u64;

        let seek_off = hdr.chunk_enc_offset(first_chunk)?;
        file.seek(SeekFrom::Start(seek_off))?;

        let mut out = Vec::with_capacity(out_len);
        let mut ct_buf = Vec::with_capacity(hdr.chunk_size as usize + Self::TAG_LEN);

        for chunk_idx in first_chunk..=last_chunk {
            let plain_chunk_len = hdr.chunk_plain_len(chunk_idx);
            let enc_chunk_len = plain_chunk_len + Self::TAG_LEN;
            ct_buf.resize(enc_chunk_len, 0);
            file.read_exact(&mut ct_buf)?;

            let is_final = chunk_idx + 1 == num_chunks;
            let nonce_bytes = Self::derive_chunk_nonce(&hdr.base_nonce, chunk_idx);
            let aad = Self::build_aad(sha256_bytes, chunk_idx, is_final);
            let pt = cipher
                .decrypt(
                    Nonce::from_slice(&nonce_bytes),
                    Payload {
                        msg: &ct_buf,
                        aad: &aad,
                    },
                )
                .map_err(|_| anyhow!("Giải mã chunk media thất bại (sai khóa hoặc dữ liệu bị sửa đổi)"))?;

            let chunk_plain_start = chunk_idx * chunk_size_u64;
            let slice_start = start.saturating_sub(chunk_plain_start) as usize;
            let slice_end = ((effective_end - chunk_plain_start) as usize + 1).min(pt.len());
            out.extend_from_slice(&pt[slice_start..slice_end]);
        }

        Ok((out, hdr.plain_len))
    }

    pub fn decrypt_to_file_streaming(
        enc_path: &Path,
        dst_path: &Path,
        key: &[u8; 32],
        sha256_bytes: &[u8; 32],
    ) -> Result<u64> {
        let mut src = File::open(enc_path)
            .with_context(|| format!("Không mở được tệp media {}", enc_path.display()))?;
        let hdr = Self::read_and_validate_header(&mut src)?;
        let cipher = Aes256Gcm::new_from_slice(key).expect("32-byte AES-256 key");

        if let Some(parent) = dst_path.parent() {
            std::fs::create_dir_all(parent)
                .with_context(|| format!("Không tạo được thư mục đích {}", parent.display()))?;
        }
        let dst = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(dst_path)
            .with_context(|| format!("Không mở được tệp đích {}", dst_path.display()))?;

        let write_res: Result<u64> = (|| {
            let mut writer = BufWriter::with_capacity(IO_BUF_LEN, dst);
            let num_chunks = hdr.num_chunks();
            let mut ct_buf = Vec::with_capacity(hdr.chunk_size as usize + Self::TAG_LEN);

            for chunk_idx in 0..num_chunks {
                let plain_chunk_len = hdr.chunk_plain_len(chunk_idx);
                let enc_chunk_len = plain_chunk_len + Self::TAG_LEN;
                ct_buf.resize(enc_chunk_len, 0);
                src.read_exact(&mut ct_buf)?;

                let is_final = chunk_idx + 1 == num_chunks;
                let nonce_bytes = Self::derive_chunk_nonce(&hdr.base_nonce, chunk_idx);
                let aad = Self::build_aad(sha256_bytes, chunk_idx, is_final);
                let pt = cipher
                    .decrypt(
                        Nonce::from_slice(&nonce_bytes),
                        Payload {
                            msg: &ct_buf,
                            aad: &aad,
                        },
                    )
                    .map_err(|_| {
                        anyhow!("Giải mã tệp media thất bại (sai khóa hoặc dữ liệu bị sửa đổi)")
                    })?;
                if !pt.is_empty() {
                    writer.write_all(&pt)?;
                }
            }
            writer.flush()?;
            Ok(hdr.plain_len)
        })();

        if write_res.is_err() {
            let _ = std::fs::remove_file(dst_path);
        }
        write_res
    }

    pub fn reencrypt_file_streaming(
        src_enc_path: &Path,
        dst_enc_path: &Path,
        src_key: &[u8; 32],
        dst_key: &[u8; 32],
        sha256_bytes: &[u8; 32],
    ) -> Result<u64> {
        Self::reencrypt_file_streaming_checked(
            src_enc_path,
            dst_enc_path,
            src_key,
            dst_key,
            sha256_bytes,
        )
        .map_err(|e| match e {
            ReencryptFailure::CorruptSource(err) | ReencryptFailure::Other(err) => err,
        })
    }

    fn reencrypt_file_streaming_checked(
        src_enc_path: &Path,
        dst_enc_path: &Path,
        src_key: &[u8; 32],
        dst_key: &[u8; 32],
        sha256_bytes: &[u8; 32],
    ) -> std::result::Result<u64, ReencryptFailure> {
        let mut src = File::open(src_enc_path)
            .with_context(|| format!("Không mở được tệp media {}", src_enc_path.display()))
            .map_err(ReencryptFailure::Other)?;
        let hdr = Self::read_and_validate_header(&mut src).map_err(|err| {
            let is_non_corrupt_io = err.downcast_ref::<std::io::Error>().is_some_and(|io_err| {
                io_err.kind() != std::io::ErrorKind::UnexpectedEof
            });
            if is_non_corrupt_io {
                ReencryptFailure::Other(err)
            } else {
                ReencryptFailure::CorruptSource(err)
            }
        })?;
        let src_cipher = Aes256Gcm::new_from_slice(src_key).expect("32-byte AES-256 key");
        let dst_cipher = Aes256Gcm::new_from_slice(dst_key).expect("32-byte AES-256 key");

        let mut dst_base_nonce = [0u8; 12];
        getrandom::fill(&mut dst_base_nonce)
            .context("OS CSPRNG failure")
            .map_err(ReencryptFailure::Other)?;

        let dst = Self::open_private_write(dst_enc_path).map_err(ReencryptFailure::Other)?;
        let res: std::result::Result<u64, ReencryptFailure> = (|| {
            let mut writer =
                BufWriter::with_capacity(hdr.chunk_size as usize + Self::TAG_LEN, dst);
            let dst_header = Self::encode_header(hdr.chunk_size, &dst_base_nonce, hdr.plain_len);
            writer
                .write_all(&dst_header)
                .map_err(|e| ReencryptFailure::Other(e.into()))?;
            let mut written: u64 = Self::HEADER_LEN as u64;

            let num_chunks = hdr.num_chunks();
            let mut ct_buf = Vec::with_capacity(hdr.chunk_size as usize + Self::TAG_LEN);

            for chunk_idx in 0..num_chunks {
                let plain_chunk_len = hdr.chunk_plain_len(chunk_idx);
                let enc_chunk_len = plain_chunk_len + Self::TAG_LEN;
                ct_buf.resize(enc_chunk_len, 0);
                if let Err(io_err) = src.read_exact(&mut ct_buf) {
                    return if io_err.kind() == std::io::ErrorKind::UnexpectedEof {
                        Err(ReencryptFailure::CorruptSource(io_err.into()))
                    } else {
                        Err(ReencryptFailure::Other(io_err.into()))
                    };
                }

                let is_final = chunk_idx + 1 == num_chunks;
                let src_nonce = Self::derive_chunk_nonce(&hdr.base_nonce, chunk_idx);
                let aad = Self::build_aad(sha256_bytes, chunk_idx, is_final);
                let mut pt = src_cipher
                    .decrypt(
                        Nonce::from_slice(&src_nonce),
                        Payload {
                            msg: &ct_buf,
                            aad: &aad,
                        },
                    )
                    .map_err(|_| {
                        ReencryptFailure::CorruptSource(anyhow!(
                            "Giải mã tệp media cục bộ thất bại (sai khóa hoặc dữ liệu bị sửa đổi)"
                        ))
                    })?;

                let dst_nonce = Self::derive_chunk_nonce(&dst_base_nonce, chunk_idx);
                let enc_res = dst_cipher.encrypt(
                    Nonce::from_slice(&dst_nonce),
                    Payload {
                        msg: &pt,
                        aad: &aad,
                    },
                );
                volatile_zeroize(&mut pt);
                let out_ct = enc_res.map_err(|_| {
                    ReencryptFailure::Other(anyhow!("Mã hóa chunk media đám mây thất bại"))
                })?;
                writer
                    .write_all(&out_ct)
                    .map_err(|e| ReencryptFailure::Other(e.into()))?;
                written = written.saturating_add(out_ct.len() as u64);
            }

            writer
                .flush()
                .map_err(|e| ReencryptFailure::Other(e.into()))?;
            writer
                .get_ref()
                .sync_all()
                .map_err(|e| ReencryptFailure::Other(e.into()))?;
            Ok(written)
        })();

        if res.is_err() {
            let _ = std::fs::remove_file(dst_enc_path);
        }
        res
    }
}

enum ReencryptFailure {
    CorruptSource(anyhow::Error),
    Other(anyhow::Error),
}

struct InflightGuard<'a> {
    map: &'a StdMutex<HashMap<String, Arc<Notify>>>,
    key: String,
    notify: Arc<Notify>,
}

impl Drop for InflightGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.map.lock() {
            if guard
                .get(&self.key)
                .is_some_and(|cur| Arc::ptr_eq(cur, &self.notify))
            {
                guard.remove(&self.key);
            }
        }
        self.notify.notify_waiters();
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileBitmask {
    total_parts: usize,
    bits: Vec<u8>,
}

impl FileBitmask {
    pub fn new(total_size: u64, chunk_size: u64) -> Self {
        let total_parts = if total_size == 0 || chunk_size == 0 {
            0
        } else {
            usize::try_from(total_size.div_ceil(chunk_size)).unwrap_or(0)
        };
        let byte_len = total_parts.div_ceil(8);
        Self {
            total_parts,
            bits: vec![0u8; byte_len],
        }
    }

    pub fn from_hex(total_parts: usize, hex: &str) -> Result<Self> {
        let expected_bytes = total_parts.div_ceil(8);
        let raw = hex.trim().as_bytes();
        if raw.len() != expected_bytes * 2 {
            bail!(
                "Bitmask tải tệp không khớp kích thước (cần {} ký tự hex, nhận {})",
                expected_bytes * 2,
                raw.len()
            );
        }
        let hex_nibble = |b: u8| -> Result<u8> {
            match b {
                b'0'..=b'9' => Ok(b - b'0'),
                b'a'..=b'f' => Ok(b - b'a' + 10),
                b'A'..=b'F' => Ok(b - b'A' + 10),
                _ => bail!("Ký tự hex bitmask không hợp lệ"),
            }
        };
        let mut bits = Vec::with_capacity(expected_bytes);
        for i in 0..expected_bytes {
            let hi = hex_nibble(raw[i * 2])?;
            let lo = hex_nibble(raw[i * 2 + 1])?;
            bits.push((hi << 4) | lo);
        }
        let rem = total_parts % 8;
        if rem != 0 {
            if let Some(last) = bits.last_mut() {
                *last &= (1u8 << rem) - 1;
            }
        }
        Ok(Self { total_parts, bits })
    }

    pub fn to_hex(&self) -> String {
        encode_hex_lower(&self.bits)
    }

    pub fn total_parts(&self) -> usize {
        self.total_parts
    }

    pub fn is_set(&self, idx: usize) -> bool {
        if idx >= self.total_parts {
            return false;
        }
        (self.bits[idx / 8] & (1u8 << (idx % 8))) != 0
    }

    pub fn set(&mut self, idx: usize) {
        if idx < self.total_parts {
            self.bits[idx / 8] |= 1u8 << (idx % 8);
        }
    }

    pub fn clear(&mut self, idx: usize) {
        if idx < self.total_parts {
            self.bits[idx / 8] &= !(1u8 << (idx % 8));
        }
    }

    pub fn completed_parts(&self) -> usize {
        self.bits.iter().map(|b| b.count_ones() as usize).sum()
    }

    pub fn is_complete(&self) -> bool {
        self.total_parts > 0 && self.completed_parts() == self.total_parts
    }

    pub fn next_missing_part(&self) -> Option<usize> {
        (0..self.total_parts).find(|&idx| !self.is_set(idx))
    }

    pub fn part_byte_bounds(idx: usize, total_size: u64, chunk_size: u64) -> Option<(u64, u64)> {
        if total_size == 0 || chunk_size == 0 {
            return None;
        }
        let start = (idx as u64).checked_mul(chunk_size)?;
        if start >= total_size {
            return None;
        }
        let end_excl = start.saturating_add(chunk_size).min(total_size);
        Some((start, end_excl - 1))
    }

    pub fn completed_bytes(&self, total_size: u64, chunk_size: u64) -> u64 {
        let mut total = 0u64;
        for idx in 0..self.total_parts {
            if self.is_set(idx) {
                if let Some((start, end_incl)) = Self::part_byte_bounds(idx, total_size, chunk_size)
                {
                    total = total.saturating_add(end_incl - start + 1);
                }
            }
        }
        total.min(total_size)
    }

    pub fn reconcile_with_file_len(&mut self, file_len: u64, total_size: u64, chunk_size: u64) {
        for idx in 0..self.total_parts {
            if self.is_set(idx) {
                let Some((_, end_incl)) = Self::part_byte_bounds(idx, total_size, chunk_size) else {
                    self.clear(idx);
                    continue;
                };
                if file_len <= end_incl {
                    self.clear(idx);
                }
            }
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PartDownloadCheckpoint {
    pub version: u32,
    pub url_hash: String,
    pub total_size: u64,
    pub chunk_size: u64,
    pub etag: Option<String>,
    pub last_modified: Option<String>,
    pub mime: String,
    pub file_name: Option<String>,
    pub bitmask_hex: String,
    pub updated_ts: i64,
}

impl PartDownloadCheckpoint {
    pub fn load(meta_path: &Path, expected_url_hash: &str) -> Option<(Self, FileBitmask)> {
        let raw = std::fs::read_to_string(meta_path).ok()?;
        let cp: Self = serde_json::from_str(&raw).ok()?;
        if cp.version != PART_CHECKPOINT_VERSION
            || cp.url_hash != expected_url_hash
            || cp.total_size == 0
            || cp.chunk_size == 0
            || is_forbidden_svg_mime(&cp.mime)
        {
            return None;
        }
        let total_parts = usize::try_from(cp.total_size.div_ceil(cp.chunk_size)).ok()?;
        let bitmask = FileBitmask::from_hex(total_parts, &cp.bitmask_hex).ok()?;
        Some((cp, bitmask))
    }

    pub fn save_atomic(&self, meta_path: &Path) -> Result<()> {
        if let Some(parent) = meta_path.parent() {
            data_dir::ensure_private_dir(parent)?;
        }
        let tmp_name = format!(
            "{}.tmp-{}",
            meta_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("part.meta"),
            NEXT_VAULT_TMP_ID.fetch_add(1, Ordering::Relaxed)
        );
        let tmp_path = meta_path.with_file_name(tmp_name);
        let payload = serde_json::to_vec(self)?;
        let write_res: Result<()> = (|| {
            let mut f = OpenOptions::new()
                .write(true)
                .create(true)
                .truncate(true)
                .open(&tmp_path)?;
            f.write_all(&payload)?;
            f.flush()?;
            Ok(())
        })();
        if let Err(err) = write_res {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(err);
        }
        if let Err(rename_err) = std::fs::rename(&tmp_path, meta_path) {
            let _ = std::fs::remove_file(meta_path);
            if let Err(retry_err) = std::fs::rename(&tmp_path, meta_path) {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(anyhow!(
                    "Không lưu được checkpoint tải tệp ({rename_err}; retry: {retry_err})"
                ));
            }
        }
        Ok(())
    }

    pub fn validator_header(&self) -> Option<&str> {
        self.etag
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && !s.starts_with("W/") && !s.starts_with("w/"))
            .or_else(|| {
                self.last_modified
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
    }
}

#[derive(Debug, Clone, Copy)]
pub struct ResumableDownloadOptions {
    pub threshold_bytes: u64,
    pub chunk_bytes: u64,
    pub max_chunk_retries: usize,
    pub retry_base_delay_ms: u64,
    pub max_bytes: Option<u64>,
}

impl Default for ResumableDownloadOptions {
    fn default() -> Self {
        Self {
            threshold_bytes: RESUMABLE_DOWNLOAD_THRESHOLD_BYTES,
            chunk_bytes: RESUMABLE_PART_CHUNK_BYTES,
            max_chunk_retries: 3,
            retry_base_delay_ms: 250,
            max_bytes: None,
        }
    }
}

pub fn parse_content_range_header(val: &str) -> Option<(u64, u64, u64)> {
    let trimmed = val.trim();
    let rest = trimmed
        .strip_prefix("bytes ")
        .or_else(|| trimmed.strip_prefix("BYTES "))?;
    let (range_part, total_part) = rest.trim().split_once('/')?;
    let total = total_part.trim().parse::<u64>().ok()?;
    let (start_s, end_s) = range_part.trim().split_once('-')?;
    let start = start_s.trim().parse::<u64>().ok()?;
    let end = end_s.trim().parse::<u64>().ok()?;
    if start <= end && end < total {
        Some((start, end, total))
    } else {
        None
    }
}

pub fn supports_byte_ranges(headers: &reqwest::header::HeaderMap) -> bool {
    headers
        .get_all(reqwest::header::ACCEPT_RANGES)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .any(|v| {
            v.split(',')
                .any(|tok| tok.trim().eq_ignore_ascii_case("bytes"))
        })
}

struct ResponseMediaHeaders {
    mime: String,
    file_name: Option<String>,
    etag: Option<String>,
    last_modified: Option<String>,
}

fn extract_response_media_headers(resp: &reqwest::Response) -> Result<ResponseMediaHeaders> {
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
    let mime = infer_streamed_media_mime(resp.url().as_str(), file_name.as_deref(), &raw_ct);
    if is_forbidden_svg_mime(&mime) {
        return Err(MediaDownloadError::ForbiddenSvg.into());
    }
    let etag = resp
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let last_modified = resp
        .headers()
        .get(reqwest::header::LAST_MODIFIED)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Ok(ResponseMediaHeaders {
        mime,
        file_name,
        etag,
        last_modified,
    })
}

fn check_http_download_status(status: reqwest::StatusCode) -> Result<()> {
    let code = status.as_u16();
    if matches!(code, 403 | 404 | 410) {
        return Err(MediaDownloadError::CdnExpired { status: code }.into());
    }
    if !status.is_success() {
        return Err(MediaDownloadError::HttpStatus { status: code }.into());
    }
    Ok(())
}

async fn cleanup_partial_files(part_path: &Path, meta_path: &Path) {
    let _ = tokio::fs::remove_file(part_path).await;
    let _ = tokio::fs::remove_file(meta_path).await;
}

#[allow(clippy::too_many_arguments)]
async fn stream_full_response_with_optional_checkpoints<F>(
    mut resp: reqwest::Response,
    part_path: &Path,
    meta_path: &Path,
    relay: &RelayConfig,
    max_bytes: Option<u64>,
    mut checkpoint_state: Option<(&mut PartDownloadCheckpoint, &mut FileBitmask)>,
    on_progress: &mut F,
) -> Result<Option<StreamedMediaMeta>>
where
    F: FnMut(u64, Option<u64>),
{
    let status_code = resp.status().as_u16();
    let ResponseMediaHeaders {
        mime,
        file_name,
        etag: _,
        last_modified: _,
    } = extract_response_media_headers(&resp)?;
    let total_bytes = resp.content_length();
    if let (Some(limit), Some(expected)) = (max_bytes, total_bytes) {
        if expected > limit {
            cleanup_partial_files(part_path, meta_path).await;
            return Err(MediaDownloadError::SizeLimitExceeded {
                size_bytes: expected,
                limit_bytes: limit,
            }
            .into());
        }
    }
    let resp_url = resp.url().clone();

    if let Some(parent) = part_path.parent() {
        data_dir::ensure_private_dir(parent)?;
    }
    let mut open_opts = tokio::fs::OpenOptions::new();
    open_opts.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        open_opts.mode(0o600);
    }
    let file = open_opts
        .open(part_path)
        .await
        .with_context(|| format!("Không tạo được tệp tạm {}", part_path.display()))?;
    let mut writer = tokio::io::BufWriter::with_capacity(IO_BUF_LEN, file);
    let mut hasher = Sha256::new();
    let mut written: u64 = 0;
    let mut next_part_to_commit: usize = 0;
    let mut last_emit = std::time::Instant::now();

    on_progress(0, total_bytes);

    let stream_res: Result<()> = async {
        while let Some(chunk) = resp.chunk().await.map_err(|e| {
            SessionError::Network(format_media_network_error(&resp_url, relay, &e))
        })? {
            let next_written = written.saturating_add(chunk.len() as u64);
            if let Some(limit) = max_bytes {
                if next_written > limit {
                    return Err(MediaDownloadError::SizeLimitExceeded {
                        size_bytes: next_written,
                        limit_bytes: limit,
                    }
                    .into());
                }
            }
            hasher.update(&chunk);
            writer
                .write_all(&chunk)
                .await
                .with_context(|| format!("Không ghi được tệp tạm {}", part_path.display()))?;
            written = next_written;

            if let Some((cp, bitmask)) = checkpoint_state.as_mut() {
                let mut committed_any = false;
                while next_part_to_commit < bitmask.total_parts() {
                    let Some((_, end_incl)) = FileBitmask::part_byte_bounds(
                        next_part_to_commit,
                        cp.total_size,
                        cp.chunk_size,
                    ) else {
                        break;
                    };
                    if written > end_incl {
                        if !committed_any {
                            writer.flush().await.with_context(|| {
                                format!("Không đồng bộ được tệp tạm {}", part_path.display())
                            })?;
                            committed_any = true;
                        }
                        bitmask.set(next_part_to_commit);
                        next_part_to_commit += 1;
                    } else {
                        break;
                    }
                }
                if committed_any {
                    cp.bitmask_hex = bitmask.to_hex();
                    cp.updated_ts = chrono::Utc::now().timestamp_millis();
                    let _ = cp.save_atomic(meta_path);
                }
            }

            if last_emit.elapsed() >= Duration::from_millis(80) {
                on_progress(written, total_bytes);
                last_emit = std::time::Instant::now();
            }
        }
        writer
            .flush()
            .await
            .with_context(|| format!("Không đồng bộ được tệp tạm {}", part_path.display()))?;
        Ok(())
    }
    .await;

    drop(writer);

    if let Err(ref err) = stream_res {
        if err
            .downcast_ref::<MediaDownloadError>()
            .is_some_and(MediaDownloadError::is_size_limit_exceeded)
        {
            cleanup_partial_files(part_path, meta_path).await;
            return Err(stream_res.unwrap_err());
        }
    }

    let truncated_large = total_bytes.is_some_and(|expected| written < expected);
    if stream_res.is_err() || truncated_large {
        if let Some((cp, bitmask)) = checkpoint_state {
            let disk_len = tokio::fs::metadata(part_path)
                .await
                .map(|m| m.len())
                .unwrap_or(0);
            bitmask.reconcile_with_file_len(disk_len, cp.total_size, cp.chunk_size);
            cp.bitmask_hex = bitmask.to_hex();
            cp.updated_ts = chrono::Utc::now().timestamp_millis();
            let _ = cp.save_atomic(meta_path);
            return Ok(None);
        }
        let _ = tokio::fs::remove_file(part_path).await;
        return match stream_res {
            Err(err) => Err(err),
            Ok(()) => Err(SessionError::Network(format!(
                "Kết nối tải tệp bị ngắt giữa chừng ({written}/{} bytes)",
                total_bytes.unwrap_or(0)
            ))
            .into()),
        };
    }

    let _ = tokio::fs::remove_file(meta_path).await;
    on_progress(written, total_bytes.or(Some(written)));
    let digest = hasher.finalize();
    let sha256_hex = encode_hex_lower(&digest);

    Ok(Some(StreamedMediaMeta {
        mime,
        file_name,
        size_bytes: written,
        sha256_hex,
        status_code,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn download_resumable_with_fetcher<Fetch, Fut, Prog>(
    url_hash: &str,
    part_path: &Path,
    meta_path: &Path,
    relay: &RelayConfig,
    opts: ResumableDownloadOptions,
    mut fetch: Fetch,
    mut on_progress: Prog,
) -> Result<StreamedMediaMeta>
where
    Fetch: FnMut(Option<(u64, Option<u64>)>, Option<String>) -> Fut,
    Fut: std::future::Future<Output = Result<reqwest::Response>>,
    Prog: FnMut(u64, Option<u64>),
{
    let mut active_state: Option<(PartDownloadCheckpoint, FileBitmask)> =
        PartDownloadCheckpoint::load(meta_path, url_hash).and_then(|(mut cp, mut bitmask)| {
            let meta = std::fs::metadata(part_path).ok()?;
            let disk_len = meta.len();
            if disk_len > cp.total_size {
                return None;
            }
            bitmask.reconcile_with_file_len(disk_len, cp.total_size, cp.chunk_size);
            if bitmask.completed_parts() == 0 {
                return None;
            }
            cp.bitmask_hex = bitmask.to_hex();
            Some((cp, bitmask))
        });

    if let (Some(limit), Some((ref cp, _))) = (opts.max_bytes, active_state.as_ref()) {
        if cp.total_size > limit {
            return Err(MediaDownloadError::SizeLimitExceeded {
                size_bytes: cp.total_size,
                limit_bytes: limit,
            }
            .into());
        }
    }

    let mut restarted_from_scratch = false;

    loop {
        if active_state.is_none() {
            let resp = fetch(None, None).await?;
            if let Err(err) = check_http_download_status(resp.status()) {
                cleanup_partial_files(part_path, meta_path).await;
                return Err(err);
            }
            let ResponseMediaHeaders {
                mime,
                file_name,
                etag,
                last_modified,
            } = match extract_response_media_headers(&resp) {
                Ok(h) => h,
                Err(err) => {
                    cleanup_partial_files(part_path, meta_path).await;
                    return Err(err);
                }
            };
            let total_opt = resp.content_length();
            if let (Some(limit), Some(expected)) = (opts.max_bytes, total_opt) {
                if expected > limit {
                    cleanup_partial_files(part_path, meta_path).await;
                    return Err(MediaDownloadError::SizeLimitExceeded {
                        size_bytes: expected,
                        limit_bytes: limit,
                    }
                    .into());
                }
            }
            let range_capable = supports_byte_ranges(resp.headers());

            if let Some(total_size) = total_opt.filter(|&n| n >= opts.threshold_bytes && range_capable)
            {
                let chunk_size = opts.chunk_bytes.max(1);
                let mut bitmask = FileBitmask::new(total_size, chunk_size);
                let mut cp = PartDownloadCheckpoint {
                    version: PART_CHECKPOINT_VERSION,
                    url_hash: url_hash.to_string(),
                    total_size,
                    chunk_size,
                    etag,
                    last_modified,
                    mime,
                    file_name,
                    bitmask_hex: bitmask.to_hex(),
                    updated_ts: chrono::Utc::now().timestamp_millis(),
                };
                let _ = cp.save_atomic(meta_path);
                if let Some(done_meta) = stream_full_response_with_optional_checkpoints(
                    resp,
                    part_path,
                    meta_path,
                    relay,
                    opts.max_bytes,
                    Some((&mut cp, &mut bitmask)),
                    &mut on_progress,
                )
                .await?
                {
                    return Ok(done_meta);
                }
                active_state = Some((cp, bitmask));
            } else {
                let done_meta = stream_full_response_with_optional_checkpoints(
                    resp,
                    part_path,
                    meta_path,
                    relay,
                    opts.max_bytes,
                    None,
                    &mut on_progress,
                )
                .await?
                .ok_or_else(|| {
                    anyhow!(SessionError::Network(
                        "Tải tệp thất bại trước khi hoàn tất".to_string()
                    ))
                })?;
                return Ok(done_meta);
            }
        }

        let (mut cp, mut bitmask) = active_state.take().expect("active_state checked above");
        on_progress(
            bitmask.completed_bytes(cp.total_size, cp.chunk_size),
            Some(cp.total_size),
        );

        let mut restart_fresh = false;
        while let Some(part_idx) = bitmask.next_missing_part() {
            let (start, end_incl) =
                FileBitmask::part_byte_bounds(part_idx, cp.total_size, cp.chunk_size)
                    .ok_or_else(|| anyhow!("Phạm vi khối tải tệp không hợp lệ"))?;
            let expected_len = (end_incl - start + 1) as usize;
            let validator = cp.validator_header().map(str::to_string);

            let mut last_err: Option<anyhow::Error> = None;
            let mut part_done = false;
            let mut full_200_resp: Option<reqwest::Response> = None;

            for attempt in 0..=opts.max_chunk_retries {
                if attempt > 0 {
                    let delay_ms = opts
                        .retry_base_delay_ms
                        .saturating_mul(1u64 << (attempt - 1).min(4))
                        .min(2_000);
                    if delay_ms > 0 {
                        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
                    }
                }

                let resp = match fetch(Some((start, Some(end_incl))), validator.clone()).await {
                    Ok(r) => r,
                    Err(err) => {
                        if err
                            .downcast_ref::<MediaDownloadError>()
                            .is_some_and(|e| {
                                e.is_cdn_expired()
                                    || matches!(
                                        e,
                                        MediaDownloadError::ForbiddenSvg
                                            | MediaDownloadError::UntrustedUrl { .. }
                                    )
                            })
                        {
                            cleanup_partial_files(part_path, meta_path).await;
                            return Err(err);
                        }
                        last_err = Some(err);
                        continue;
                    }
                };

                let status = resp.status();
                let code = status.as_u16();
                if matches!(code, 403 | 404 | 410) {
                    cleanup_partial_files(part_path, meta_path).await;
                    return Err(MediaDownloadError::CdnExpired { status: code }.into());
                }
                if code == 416 {
                    cleanup_partial_files(part_path, meta_path).await;
                    restart_fresh = true;
                    break;
                }
                if code == 200 {
                    let _ = tokio::fs::remove_file(meta_path).await;
                    full_200_resp = Some(resp);
                    break;
                }
                if status.is_server_error() {
                    last_err = Some(MediaDownloadError::HttpStatus { status: code }.into());
                    continue;
                }
                if code != 206 {
                    cleanup_partial_files(part_path, meta_path).await;
                    return Err(MediaDownloadError::HttpStatus { status: code }.into());
                }

                if let Err(err) = extract_response_media_headers(&resp) {
                    cleanup_partial_files(part_path, meta_path).await;
                    return Err(err);
                }

                let cr_ok = resp
                    .headers()
                    .get(reqwest::header::CONTENT_RANGE)
                    .and_then(|v| v.to_str().ok())
                    .and_then(parse_content_range_header);
                match cr_ok {
                    Some((cr_start, cr_end, cr_total))
                        if cr_start == start && cr_end == end_incl && cr_total == cp.total_size => {}
                    Some((_, _, cr_total)) if cr_total != cp.total_size => {
                        cleanup_partial_files(part_path, meta_path).await;
                        restart_fresh = true;
                        break;
                    }
                    _ => {
                        last_err = Some(anyhow!(
                            "Phản hồi Content-Range không khớp cho khối {part_idx} ({start}-{end_incl})"
                        ));
                        continue;
                    }
                }

                let resp_url = resp.url().clone();
                let mut resp = resp;
                let mut chunk_buf = Vec::with_capacity(expected_len);
                let mut read_err: Option<anyhow::Error> = None;
                loop {
                    match resp.chunk().await {
                        Ok(Some(bytes)) => {
                            if chunk_buf.len().saturating_add(bytes.len()) > expected_len {
                                read_err = Some(anyhow!(
                                    "Khối dữ liệu vượt quá kích thước Range yêu cầu ({expected_len})"
                                ));
                                break;
                            }
                            chunk_buf.extend_from_slice(&bytes);
                        }
                        Ok(None) => break,
                        Err(e) => {
                            read_err = Some(
                                SessionError::Network(format_media_network_error(
                                    &resp_url, relay, &e,
                                ))
                                .into(),
                            );
                            break;
                        }
                    }
                }
                if let Some(err) = read_err {
                    last_err = Some(err);
                    continue;
                }
                if chunk_buf.len() != expected_len {
                    last_err = Some(
                        SessionError::Network(format!(
                            "Khối {part_idx} bị ngắt sớm ({}/{expected_len} bytes)",
                            chunk_buf.len()
                        ))
                        .into(),
                    );
                    continue;
                }

                if let Some(parent) = part_path.parent() {
                    data_dir::ensure_private_dir(parent)?;
                }
                let mut open_opts = tokio::fs::OpenOptions::new();
                open_opts.read(true).write(true).create(true);
                #[cfg(unix)]
                {
                    open_opts.mode(0o600);
                }
                let mut file = open_opts.open(part_path).await.with_context(|| {
                    format!("Không mở được tệp tải dở {}", part_path.display())
                })?;
                file.seek(SeekFrom::Start(start)).await?;
                file.write_all(&chunk_buf).await?;
                file.flush().await?;
                drop(file);

                bitmask.set(part_idx);
                cp.bitmask_hex = bitmask.to_hex();
                cp.updated_ts = chrono::Utc::now().timestamp_millis();
                cp.save_atomic(meta_path)?;

                on_progress(
                    bitmask.completed_bytes(cp.total_size, cp.chunk_size),
                    Some(cp.total_size),
                );
                part_done = true;
                break;
            }

            if let Some(resp_200) = full_200_resp {
                let done_meta = stream_full_response_with_optional_checkpoints(
                    resp_200,
                    part_path,
                    meta_path,
                    relay,
                    opts.max_bytes,
                    None,
                    &mut on_progress,
                )
                .await?
                .ok_or_else(|| {
                    anyhow!(SessionError::Network(
                        "Tải lại tệp từ đầu thất bại giữa chừng".to_string()
                    ))
                })?;
                return Ok(done_meta);
            }

            if restart_fresh {
                if restarted_from_scratch {
                    return Err(anyhow!(
                        "Tệp trên máy chủ thay đổi liên tục, không thể nối tiếp tải xuống"
                    ));
                }
                restarted_from_scratch = true;
                break;
            }

            if !part_done {
                if bitmask.completed_parts() == 0 {
                    cleanup_partial_files(part_path, meta_path).await;
                }
                return Err(last_err.unwrap_or_else(|| {
                    SessionError::Network(format!("Không thể tải khối dữ liệu #{part_idx}")).into()
                }));
            }
        }

        if restart_fresh {
            continue;
        }

        let part_owned = part_path.to_path_buf();
        let expected_total = cp.total_size;
        let (sha256_hex, _sha_bytes, hashed_len) =
            tokio::task::spawn_blocking(move || hash_file_streaming(&part_owned))
                .await
                .context("Luồng băm SHA-256 bị hủy")??;
        if hashed_len != expected_total {
            cleanup_partial_files(part_path, meta_path).await;
            bail!(
                "Kích thước tệp tải xuống không khớp ({hashed_len} != {expected_total} bytes)"
            );
        }
        let _ = tokio::fs::remove_file(meta_path).await;
        on_progress(hashed_len, Some(hashed_len));

        return Ok(StreamedMediaMeta {
            mime: cp.mime,
            file_name: cp.file_name,
            size_bytes: hashed_len,
            sha256_hex,
            status_code: 206,
        });
    }
}

fn wipe_stale_partial_contents(dir: &Path, max_age: Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
            continue;
        }
        let is_stale = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|mtime| now.duration_since(mtime).ok())
            .is_some_and(|age| age >= max_age);
        if is_stale {
            let _ = std::fs::remove_file(&path);
        }
    }
}

pub struct MediaVault {
    vault_dir: PathBuf,
    config: StdRwLock<MediaVaultConfig>,
    key: Arc<VaultKey>,
    inflight: StdMutex<HashMap<String, Arc<Notify>>>,
    urgent_gate: Arc<ForegroundPriorityGate>,
    foreground_gate: Arc<ForegroundPriorityGate>,
    background_sem: Arc<Semaphore>,
    active_thread_id: Arc<StdRwLock<Option<String>>>,
    pending_touches: StdMutex<HashMap<String, i64>>,
    url_hit_cache: StdMutex<UrlHitCache>,
}

impl fmt::Debug for MediaVault {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("MediaVault")
            .field("vault_dir", &self.vault_dir)
            .field("config", &self.config())
            .field("key", &self.key)
            .finish()
    }
}

fn wipe_dir_contents(dir: &Path) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        } else {
            let _ = std::fs::remove_file(&path);
        }
    }
}

fn is_active_transfer_tmp_name(name: &str) -> bool {
    name.starts_with("gdrive-up-")
        || name.starts_with("gdrive-dl-")
        || name.starts_with("cloud-rehydrate-")
        || name.starts_with("dl-")
        || name.starts_with("stage-")
        || name.ends_with(".part")
}

fn wipe_stale_tmp_contents(dir: &Path, min_age: Duration) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let now = SystemTime::now();
    let current_pid_tag = format!("-{}-", std::process::id());
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
            continue;
        }
        let file_name = entry.file_name();
        let name = file_name.to_string_lossy();
        if is_active_transfer_tmp_name(&name) {
            if name.contains(&current_pid_tag) {
                continue;
            }
            let is_recent = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|mtime| now.duration_since(mtime).ok())
                .is_none_or(|age| age < min_age);
            if is_recent {
                continue;
            }
        }
        let _ = std::fs::remove_file(&path);
    }
}

fn hash_file_streaming(path: &Path) -> Result<(String, [u8; 32], u64)> {
    let mut file = File::open(path)
        .with_context(|| format!("Không mở được tệp để băm {}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; IO_BUF_LEN];
    let mut total: u64 = 0;
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total = total.saturating_add(n as u64);
    }
    let digest = hasher.finalize();
    let mut sha_bytes = [0u8; 32];
    sha_bytes.copy_from_slice(&digest);
    Ok((encode_hex_lower(&sha_bytes), sha_bytes, total))
}

fn copy_file_streaming(src_path: &Path, dst_path: &Path, sync: bool) -> Result<u64> {
    let mut src = File::open(src_path)
        .with_context(|| format!("Không mở được tệp nguồn {}", src_path.display()))?;
    if let Some(parent) = dst_path.parent() {
        std::fs::create_dir_all(parent)
            .with_context(|| format!("Không tạo được thư mục {}", parent.display()))?;
    }
    let dst = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(dst_path)
        .with_context(|| format!("Không mở được tệp đích {}", dst_path.display()))?;
    let res: Result<u64> = (|| {
        let mut writer = BufWriter::with_capacity(IO_BUF_LEN, dst);
        let mut buf = vec![0u8; IO_BUF_LEN];
        let mut total: u64 = 0;
        loop {
            let n = src.read(&mut buf)?;
            if n == 0 {
                break;
            }
            writer.write_all(&buf[..n])?;
            total = total.saturating_add(n as u64);
        }
        writer.flush()?;
        if sync {
            writer.get_ref().sync_all()?;
        }
        Ok(total)
    })();
    if res.is_err() {
        let _ = std::fs::remove_file(dst_path);
    }
    res
}

fn build_rel_path(kind: &str, sha256_hex: &str, encrypted: bool) -> String {
    let bucket = if kind.eq_ignore_ascii_case("thumb") {
        "thumbs"
    } else {
        "blobs"
    };
    let ext = if encrypted { "enc" } else { "bin" };
    let p1 = &sha256_hex[0..2];
    let p2 = &sha256_hex[2..4];
    format!("{bucket}/{p1}/{p2}/{sha256_hex}.{ext}")
}

fn finalize_staged_blob(stage_path: &Path, final_path: &Path) -> Result<()> {
    if let Some(parent) = final_path.parent() {
        data_dir::ensure_private_dir(parent)?;
    }
    if let Err(err) = std::fs::rename(stage_path, final_path) {
        if final_path.exists() {
            let _ = std::fs::remove_file(stage_path);
        } else {
            let _ = std::fs::remove_file(stage_path);
            return Err(err).with_context(|| {
                format!("Không lưu được tệp media vào {}", final_path.display())
            });
        }
    }
    Ok(())
}

impl MediaVault {
    pub fn open(paths: &StoragePaths, uid: Option<&str>, config: MediaVaultConfig) -> Result<Self> {
        let custom_root = config
            .custom_vault_dir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(Path::new);
        let vault_dir = paths.media_vault_dir(uid, custom_root);
        data_dir::ensure_private_dir(&vault_dir)?;
        data_dir::ensure_private_dir(&vault_dir.join("blobs"))?;
        data_dir::ensure_private_dir(&vault_dir.join("thumbs"))?;
        let tmp_dir = vault_dir.join("tmp");
        data_dir::ensure_private_dir(&tmp_dir)?;
        wipe_dir_contents(&tmp_dir);
        let partial_dir = vault_dir.join("partial");
        data_dir::ensure_private_dir(&partial_dir)?;
        wipe_stale_partial_contents(&partial_dir, PARTIAL_DOWNLOAD_STALE_AGE);

        let key_path = paths.media_vault_key_file(uid);
        let key = Arc::new(VaultKey::load_or_create(&key_path)?);

        Ok(Self {
            vault_dir,
            config: StdRwLock::new(config),
            key,
            inflight: StdMutex::new(HashMap::new()),
            urgent_gate: Arc::new(ForegroundPriorityGate::new(
                URGENT_DOWNLOAD_CONCURRENCY_LIMIT,
            )),
            foreground_gate: Arc::new(ForegroundPriorityGate::new(
                FOREGROUND_DOWNLOAD_CONCURRENCY_LIMIT,
            )),
            background_sem: Arc::new(Semaphore::new(BACKGROUND_DOWNLOAD_CONCURRENCY_LIMIT)),
            active_thread_id: Arc::new(StdRwLock::new(None)),
            pending_touches: StdMutex::new(HashMap::new()),
            url_hit_cache: StdMutex::new(UrlHitCache::default()),
        })
    }

    pub fn set_active_thread(&self, thread_id: Option<&str>) {
        let normalized = thread_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        let mut guard = self
            .active_thread_id
            .write()
            .unwrap_or_else(|e| e.into_inner());
        *guard = normalized;
    }

    pub fn active_thread(&self) -> Option<String> {
        self.active_thread_id
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn sha256_url(url: &str) -> String {
        let canonical = normalize_allowed_gif_url(url)
            .map(|u| u.to_string())
            .unwrap_or_else(|_| url.trim().to_string());
        let digest = Sha256::digest(canonical.as_bytes());
        encode_hex_lower(&digest)
    }

    pub fn vault_dir(&self) -> &Path {
        &self.vault_dir
    }

    pub fn config(&self) -> MediaVaultConfig {
        self.config
            .read()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
    }

    pub fn update_config(&self, config: MediaVaultConfig) {
        let mut guard = self.config.write().unwrap_or_else(|e| e.into_inner());
        *guard = config;
    }

    pub fn resolve_blob_path(&self, local_rel_path: &str) -> Result<PathBuf> {
        let trimmed = local_rel_path.trim();
        if trimmed.is_empty() || trimmed.contains('\\') {
            bail!("Đường dẫn media cục bộ không hợp lệ");
        }
        let rel = Path::new(trimmed);
        let mut comps = rel.components();
        let Some(Component::Normal(first)) = comps.next() else {
            bail!("Đường dẫn media cục bộ không hợp lệ");
        };
        if first != "blobs" && first != "thumbs" {
            bail!("Đường dẫn media cục bộ nằm ngoài thư mục kho");
        }
        let mut full = self.vault_dir.join(first);
        for c in comps {
            match c {
                Component::Normal(seg) => full.push(seg),
                _ => bail!("Đường dẫn media cục bộ chứa thành phần không hợp lệ"),
            }
        }
        Ok(full)
    }

    fn next_tmp_path(&self, prefix: &str, ext: &str) -> PathBuf {
        let id = NEXT_VAULT_TMP_ID.fetch_add(1, Ordering::Relaxed);
        self.vault_dir
            .join("tmp")
            .join(format!("{prefix}-{}-{id}.{ext}", std::process::id()))
    }

    pub fn next_cloud_tmp_path(&self, prefix: &str, ext: &str) -> PathBuf {
        self.next_tmp_path(prefix, ext)
    }

    pub fn partial_paths(&self, url_hash: &str) -> (PathBuf, PathBuf) {
        let safe_hash: String = url_hash
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .take(64)
            .collect();
        let stem = if safe_hash.is_empty() {
            "unknown"
        } else {
            safe_hash.as_str()
        };
        let dir = self.vault_dir.join("partial");
        (
            dir.join(format!("{stem}.part")),
            dir.join(format!("{stem}.part.meta")),
        )
    }

    fn record_access_touch(&self, sha256: &str) -> usize {
        let now = chrono::Utc::now().timestamp_millis();
        let mut map = self
            .pending_touches
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.insert(sha256.to_string(), now);
        map.len()
    }

    pub async fn flush_access_touches(&self, store: &Arc<AsyncMutex<MessageStore>>) {
        let batch: Vec<(String, i64)> = {
            let mut map = self
                .pending_touches
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if map.is_empty() {
                return;
            }
            map.drain().collect()
        };
        let guard = store.lock().await;
        let _ = guard.batch_touch_media_access(&batch);
    }

    fn try_flush_access_touches_nonblocking(&self, store: &Arc<AsyncMutex<MessageStore>>) {
        let Ok(guard) = store.try_lock() else {
            return;
        };
        let batch: Vec<(String, i64)> = {
            let mut map = self
                .pending_touches
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if map.is_empty() {
                return;
            }
            map.drain().collect()
        };
        let _ = guard.batch_touch_media_access(&batch);
    }

    fn url_hit_cache_get(&self, url_hash: &str) -> Option<MediaObjectRecord> {
        let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.get(url_hash)
    }

    fn url_hit_cache_put(&self, url_hash: &str, obj: &MediaObjectRecord) {
        let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.put(url_hash, obj);
    }

    fn url_hit_cache_remove(&self, url_hash: &str) {
        let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.remove(url_hash);
    }

    fn url_hit_cache_is_msg_linked(&self, tid: &str, mid: &str, variant: &str, sha256: &str) -> bool {
        let cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.is_msg_linked(tid, mid, variant, sha256)
    }

    fn url_hit_cache_mark_msg_linked(&self, tid: &str, mid: &str, variant: &str, sha256: &str) {
        let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.mark_msg_linked(tid, mid, variant, sha256);
    }

    pub fn clear_memory_hit_cache(&self) {
        let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.clear();
    }

    pub async fn lookup_local_by_url(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
    ) -> Result<Option<MediaObjectRecord>> {
        let url_hash = Self::sha256_url(url);
        let maybe_obj = {
            let guard = store.lock().await;
            guard.lookup_media_by_url_hash(&url_hash)?
        };
        let Some(obj) = maybe_obj else {
            return Ok(None);
        };
        if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            return Ok(None);
        }
        let Some(rel) = obj.local_rel_path.as_deref() else {
            return Ok(None);
        };
        let Ok(path) = self.resolve_blob_path(rel) else {
            return Ok(None);
        };
        if tokio::fs::try_exists(&path).await.unwrap_or(false) {
            Ok(Some(obj))
        } else {
            Ok(None)
        }
    }

    fn default_variant_for_kind(kind: &str) -> &'static str {
        if kind.eq_ignore_ascii_case("thumb") {
            "thumb"
        } else {
            "primary"
        }
    }

    #[allow(clippy::too_many_arguments)]
    async fn commit_media_metadata(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        sha256_hex: &str,
        kind: &str,
        mime: &str,
        size_bytes: u64,
        local_rel_path: String,
        is_encrypted: bool,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str, &str)>,
        original_name: Option<&str>,
        cdn_status: i32,
        preserve_existing_updated_ts: bool,
    ) -> Result<MediaObjectRecord> {
        let now = chrono::Utc::now().timestamp_millis();
        let default_variant = Self::default_variant_for_kind(kind);
        let obj = MediaObjectRecord {
            sha256: sha256_hex.to_string(),
            kind: kind.to_string(),
            mime: mime.to_string(),
            size_bytes,
            thumb_sha256: None,
            width: None,
            height: None,
            duration_ms: None,
            local_state: MEDIA_LOCAL_STATE_LOCAL,
            local_rel_path: Some(local_rel_path),
            is_encrypted,
            pin_count: 0,
            created_ts: now,
            last_accessed_ts: now,
            cloud_provider: None,
            cloud_file_id: None,
            cloud_encrypted: true,
            cloud_key_ver: 1,
            cloud_synced_ts: None,
        };
        let url_hash = url_opt.map(Self::sha256_url).unwrap_or_default();

        let guard = store.lock().await;
        guard.upsert_media_object(&obj)?;
        let link_updated_ts = if preserve_existing_updated_ts {
            0
        } else {
            guard.next_local_mutation_ts().unwrap_or_else(|_| now.max(1))
        };
        if let Some((tid, mid, raw_variant)) = msg_ref {
            let trimmed = raw_variant.trim();
            let variant = if trimmed.is_empty() {
                default_variant.to_string()
            } else {
                trimmed.to_string()
            };
            guard.link_message_media(&MessageMediaRecord {
                thread_id: tid.to_string(),
                msg_id: mid.to_string(),
                variant,
                url_hash: url_hash.clone(),
                sha256: Some(sha256_hex.to_string()),
                original_name: original_name.map(str::to_string),
                saved_user_path: None,
                cdn_status,
                updated_ts: link_updated_ts,
            })?;
        } else if !url_hash.is_empty() {
            guard.link_message_media(&MessageMediaRecord {
                thread_id: "__url__".to_string(),
                msg_id: url_hash.clone(),
                variant: default_variant.to_string(),
                url_hash: url_hash.clone(),
                sha256: Some(sha256_hex.to_string()),
                original_name: original_name.map(str::to_string),
                saved_user_path: None,
                cdn_status,
                updated_ts: link_updated_ts,
            })?;
        }
        let persisted = guard.get_media_object(sha256_hex)?.unwrap_or(obj);
        drop(guard);
        if !url_hash.is_empty() {
            self.url_hit_cache_put(&url_hash, &persisted);
        }
        if let Some((tid, mid, raw_variant)) = msg_ref {
            let trimmed = raw_variant.trim();
            let variant = if trimmed.is_empty() {
                default_variant
            } else {
                trimmed
            };
            self.url_hit_cache_mark_msg_linked(tid, mid, variant, &persisted.sha256);
        }
        Ok(persisted)
    }

    async fn check_existing_local_blob(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        sha256_hex: &str,
    ) -> Result<Option<(String, bool)>> {
        let existing = {
            let guard = store.lock().await;
            guard.get_media_object(sha256_hex)?
        };
        if let Some(obj) = existing {
            if obj.local_state == MEDIA_LOCAL_STATE_LOCAL {
                if let Some(rel) = obj.local_rel_path {
                    if let Ok(path) = self.resolve_blob_path(&rel) {
                        if tokio::fs::try_exists(&path).await.unwrap_or(false) {
                            return Ok(Some((rel, obj.is_encrypted)));
                        }
                    }
                }
            }
        }
        Ok(None)
    }

    #[allow(clippy::too_many_arguments)]
    async fn ingest_file_with_precomputed_hash(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        src_path: &Path,
        sha256_hex: String,
        sha256_bytes: [u8; 32],
        size_bytes: u64,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str, &str)>,
        original_name: Option<&str>,
        cdn_status: i32,
        preserve_existing_updated_ts: bool,
    ) -> Result<MediaObjectRecord> {
        let effective_mime = if is_generic_mime(mime) {
            let src_probe = src_path.to_path_buf();
            let probe = tokio::task::spawn_blocking(move || read_file_head_and_tail_probe(&src_probe))
                .await
                .unwrap_or_default();
            resolve_effective_mime_from_probe(mime, &probe, original_name, url_opt)
        } else {
            mime.trim().to_string()
        };

        let (rel_path, is_encrypted) = if let Some(hit) =
            self.check_existing_local_blob(store, &sha256_hex).await?
        {
            hit
        } else {
            let encrypt = self.config().encrypt_at_rest;
            let rel = build_rel_path(kind, &sha256_hex, encrypt);
            let final_path = self.resolve_blob_path(&rel)?;
            let stage_path = self.next_tmp_path("stage", if encrypt { "enc" } else { "bin" });
            let src = src_path.to_path_buf();
            let key = self.key.clone();
            tokio::task::spawn_blocking(move || -> Result<()> {
                if encrypt {
                    ChunkedAeadFile::encrypt_file_streaming(
                        &src,
                        &stage_path,
                        key.as_bytes(),
                        &sha256_bytes,
                    )?;
                } else {
                    copy_file_streaming(&src, &stage_path, true)?;
                }
                finalize_staged_blob(&stage_path, &final_path)
            })
            .await
            .context("Tác vụ mã hóa/lưu media bị hủy")??;
            (rel, encrypt)
        };

        self.commit_media_metadata(
            store,
            &sha256_hex,
            kind,
            &effective_mime,
            size_bytes,
            rel_path,
            is_encrypted,
            url_opt,
            msg_ref,
            original_name,
            cdn_status,
            preserve_existing_updated_ts,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ingest_local_file(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        src_path: &Path,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        self.ingest_local_file_with_options(
            store,
            src_path,
            kind,
            mime,
            url_opt,
            msg_ref,
            original_name,
            false,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ingest_relinked_local_file(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        src_path: &Path,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
        cdn_expired: bool,
        thumb_url: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        self.ingest_local_file_with_options(
            store,
            src_path,
            kind,
            mime,
            url_opt,
            msg_ref,
            original_name,
            cdn_expired,
            thumb_url,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn ingest_local_file_with_options(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        src_path: &Path,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
        cdn_expired: bool,
        thumb_url: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        let src_owned = src_path.to_path_buf();
        let (sha256_hex, sha256_bytes, size_bytes) =
            tokio::task::spawn_blocking(move || hash_file_streaming(&src_owned))
                .await
                .context("Tác vụ tính SHA-256 bị hủy")??;

        let default_variant = Self::default_variant_for_kind(kind);
        let cdn_status = if cdn_expired {
            MEDIA_CDN_STATUS_EXPIRED
        } else if url_opt.is_some() {
            MEDIA_CDN_STATUS_OK
        } else {
            MEDIA_CDN_STATUS_UNKNOWN
        };
        let obj = self
            .ingest_file_with_precomputed_hash(
                store,
                src_path,
                sha256_hex,
                sha256_bytes,
                size_bytes,
                kind,
                mime,
                url_opt,
                msg_ref.map(|(t, m)| (t, m, default_variant)),
                original_name,
                cdn_status,
                false,
            )
            .await?;
        if let (Some((tid, mid)), Some(turl)) = (msg_ref, thumb_url) {
            let turl_clean = turl.trim();
            if !turl_clean.is_empty()
                && url_opt.map(str::trim) != Some(turl_clean)
                && obj.mime.trim().to_ascii_lowercase().starts_with("image/")
            {
                let _ = self
                    .link_existing_thumb_alias(store, &obj, tid, mid, turl_clean, cdn_expired)
                    .await;
            }
        }
        Ok(obj)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ingest_bytes(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        bytes: &[u8],
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        self.ingest_bytes_with_options(
            store,
            bytes,
            kind,
            mime,
            url_opt,
            msg_ref,
            original_name,
            false,
            None,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn stage_bulk_relinked_bytes(
        &self,
        bytes: Vec<u8>,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        original_name: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        cdn_expired: bool,
        thumb_url: Option<&str>,
        cloud_excluded: Option<bool>,
    ) -> Result<crate::store::BulkMediaCommitItem> {
        let effective_mime = if is_generic_mime(mime) {
            let probe = slice_head_and_tail_probe(&bytes);
            resolve_effective_mime_from_probe(mime, &probe, original_name, url_opt)
        } else {
            mime.trim().to_string()
        };

        let digest = Sha256::digest(&bytes);
        let mut sha256_bytes = [0u8; 32];
        sha256_bytes.copy_from_slice(&digest);
        let sha256_hex = encode_hex_lower(&sha256_bytes);
        let size_bytes = bytes.len() as u64;
        let encrypt = self.config().encrypt_at_rest;
        let rel = build_rel_path(kind, &sha256_hex, encrypt);
        let final_path = self.resolve_blob_path(&rel)?;

        let already_on_disk = tokio::fs::metadata(&final_path)
            .await
            .is_ok_and(|m| m.is_file() && m.len() > 0);
        if !already_on_disk {
            let stage_path = self.next_tmp_path("stage", if encrypt { "enc" } else { "bin" });
            let key = self.key.clone();
            let final_owned = final_path.clone();
            tokio::task::spawn_blocking(move || -> Result<()> {
                if encrypt {
                    ChunkedAeadFile::encrypt_bytes_to_file_opt(
                        &bytes,
                        &stage_path,
                        key.as_bytes(),
                        &sha256_bytes,
                        false,
                    )?;
                } else {
                    if let Some(parent) = stage_path.parent() {
                        data_dir::ensure_private_dir(parent)?;
                    }
                    let mut f = ChunkedAeadFile::open_private_write(&stage_path)?;
                    f.write_all(&bytes)?;
                    f.flush()?;
                }
                finalize_staged_blob(&stage_path, &final_owned)
            })
            .await
            .context("Tác vụ lưu media bị hủy")??;
        }

        let now = chrono::Utc::now().timestamp_millis();
        let default_variant = Self::default_variant_for_kind(kind);
        let cdn_status = if cdn_expired {
            MEDIA_CDN_STATUS_EXPIRED
        } else if url_opt.is_some() {
            MEDIA_CDN_STATUS_OK
        } else {
            MEDIA_CDN_STATUS_UNKNOWN
        };
        let url_hash = url_opt.map(Self::sha256_url).unwrap_or_default();
        let thumb_url_hash = thumb_url
            .map(str::trim)
            .filter(|s| !s.is_empty() && url_opt.map(str::trim) != Some(*s))
            .map(Self::sha256_url)
            .filter(|h| !h.is_empty());

        Ok(crate::store::BulkMediaCommitItem {
            obj: MediaObjectRecord {
                sha256: sha256_hex,
                kind: kind.to_string(),
                mime: effective_mime,
                size_bytes,
                thumb_sha256: None,
                width: None,
                height: None,
                duration_ms: None,
                local_state: MEDIA_LOCAL_STATE_LOCAL,
                local_rel_path: Some(rel),
                is_encrypted: encrypt,
                pin_count: 0,
                created_ts: now,
                last_accessed_ts: now,
                cloud_provider: None,
                cloud_file_id: None,
                cloud_encrypted: true,
                cloud_key_ver: 1,
                cloud_synced_ts: None,
            },
            url_hash,
            msg_ref: msg_ref.map(|(t, m)| (t.to_string(), m.to_string(), default_variant.to_string())),
            original_name: original_name.map(str::to_string),
            cdn_status,
            thumb_url_hash,
            cloud_excluded,
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ingest_relinked_bytes(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        bytes: &[u8],
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
        cdn_expired: bool,
        thumb_url: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        self.ingest_bytes_with_options(
            store,
            bytes,
            kind,
            mime,
            url_opt,
            msg_ref,
            original_name,
            cdn_expired,
            thumb_url,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    async fn ingest_bytes_with_options(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        bytes: &[u8],
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str)>,
        original_name: Option<&str>,
        cdn_expired: bool,
        thumb_url: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        let effective_mime = if is_generic_mime(mime) {
            let probe = slice_head_and_tail_probe(bytes);
            resolve_effective_mime_from_probe(mime, &probe, original_name, url_opt)
        } else {
            mime.trim().to_string()
        };

        let digest = Sha256::digest(bytes);
        let mut sha256_bytes = [0u8; 32];
        sha256_bytes.copy_from_slice(&digest);
        let sha256_hex = encode_hex_lower(&sha256_bytes);
        let size_bytes = bytes.len() as u64;

        let (rel_path, is_encrypted) = if let Some(hit) =
            self.check_existing_local_blob(store, &sha256_hex).await?
        {
            hit
        } else {
            let encrypt = self.config().encrypt_at_rest;
            let rel = build_rel_path(kind, &sha256_hex, encrypt);
            let final_path = self.resolve_blob_path(&rel)?;
            let stage_path = self.next_tmp_path("stage", if encrypt { "enc" } else { "bin" });
            let owned = bytes.to_vec();
            let key = self.key.clone();
            tokio::task::spawn_blocking(move || -> Result<()> {
                if encrypt {
                    ChunkedAeadFile::encrypt_bytes_to_file(
                        &owned,
                        &stage_path,
                        key.as_bytes(),
                        &sha256_bytes,
                    )?;
                } else {
                    if let Some(parent) = stage_path.parent() {
                        data_dir::ensure_private_dir(parent)?;
                    }
                    let mut f = ChunkedAeadFile::open_private_write(&stage_path)?;
                    f.write_all(&owned)?;
                    f.sync_all()?;
                }
                finalize_staged_blob(&stage_path, &final_path)
            })
            .await
            .context("Tác vụ lưu media bị hủy")??;
            (rel, encrypt)
        };

        let default_variant = Self::default_variant_for_kind(kind);
        let cdn_status = if cdn_expired {
            MEDIA_CDN_STATUS_EXPIRED
        } else if url_opt.is_some() {
            MEDIA_CDN_STATUS_OK
        } else {
            MEDIA_CDN_STATUS_UNKNOWN
        };
        let obj = self
            .commit_media_metadata(
                store,
                &sha256_hex,
                kind,
                &effective_mime,
                size_bytes,
                rel_path,
                is_encrypted,
                url_opt,
                msg_ref.map(|(t, m)| (t, m, default_variant)),
                original_name,
                cdn_status,
                false,
            )
            .await?;
        if let (Some((tid, mid)), Some(turl)) = (msg_ref, thumb_url) {
            let turl_clean = turl.trim();
            if !turl_clean.is_empty()
                && url_opt.map(str::trim) != Some(turl_clean)
                && obj.mime.trim().to_ascii_lowercase().starts_with("image/")
            {
                let _ = self
                    .link_existing_thumb_alias(store, &obj, tid, mid, turl_clean, cdn_expired)
                    .await;
            }
        }
        Ok(obj)
    }

    pub async fn link_existing_thumb_alias(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        obj: &MediaObjectRecord,
        thread_id: &str,
        msg_id: &str,
        thumb_url: &str,
        cdn_expired: bool,
    ) -> Result<()> {
        let thumb_hash = Self::sha256_url(thumb_url);
        if thumb_hash.is_empty() {
            return Ok(());
        }
        let guard = store.lock().await;
        let existing = guard
            .get_message_media_record(thread_id, msg_id, "thumb")
            .ok()
            .flatten();
        if let Some(ref rec) = existing {
            if rec.sha256.as_deref() == Some(obj.sha256.as_str())
                && rec.url_hash == thumb_hash
                && (!cdn_expired || rec.cdn_status == MEDIA_CDN_STATUS_EXPIRED)
            {
                return Ok(());
            }
        }
        let mut_ts = guard
            .next_local_mutation_ts()
            .unwrap_or_else(|_| chrono::Utc::now().timestamp_millis().max(1));
        guard.link_message_media(&MessageMediaRecord {
            thread_id: thread_id.to_string(),
            msg_id: msg_id.to_string(),
            variant: "thumb".to_string(),
            url_hash: thumb_hash,
            sha256: Some(obj.sha256.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: if cdn_expired {
                MEDIA_CDN_STATUS_EXPIRED
            } else {
                MEDIA_CDN_STATUS_OK
            },
            updated_ts: mut_ts,
        })
    }

    pub async fn mark_relinked_cdn_expired_if_needed(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        obj: &MediaObjectRecord,
        thread_id: &str,
        msg_id: &str,
        url: &str,
    ) -> Result<()> {
        let url_hash = Self::sha256_url(url);
        let guard = store.lock().await;
        let existing = guard
            .get_message_media_record(thread_id, msg_id, "primary")
            .ok()
            .flatten();
        if existing.as_ref().is_some_and(|r| {
            r.sha256.as_deref() == Some(obj.sha256.as_str())
                && r.cdn_status == MEDIA_CDN_STATUS_EXPIRED
                && !r.url_hash.is_empty()
        }) {
            return Ok(());
        }
        let mut_ts = guard
            .next_local_mutation_ts()
            .unwrap_or_else(|_| chrono::Utc::now().timestamp_millis().max(1));
        guard.link_message_media(&MessageMediaRecord {
            thread_id: thread_id.to_string(),
            msg_id: msg_id.to_string(),
            variant: "primary".to_string(),
            url_hash,
            sha256: Some(obj.sha256.clone()),
            original_name: None,
            saved_user_path: None,
            cdn_status: MEDIA_CDN_STATUS_EXPIRED,
            updated_ts: mut_ts,
        })
    }

    pub async fn sniff_cached_mime(&self, obj: &MediaObjectRecord) -> Option<&'static str> {
        let total = obj.size_bytes;
        if total == 0 || obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            return None;
        }
        let window = MIME_PROBE_WINDOW_BYTES as u64;
        let probe = if total <= window * 2 {
            self.read_range(obj, 0, total - 1).await.ok()?
        } else {
            let mut buf = self.read_range(obj, 0, window - 1).await.ok()?;
            if let Ok(tail) = self.read_range(obj, total - window, total - 1).await {
                buf.extend_from_slice(&tail);
            }
            buf
        };
        sniff_mime_from_bytes(&probe)
    }

    fn media_object_matches_requested_kind(obj: &MediaObjectRecord, kind: &str) -> bool {
        let mime = obj.mime.trim().to_ascii_lowercase();
        if is_generic_mime(&mime) {
            return true;
        }
        if kind.eq_ignore_ascii_case("image") || kind.eq_ignore_ascii_case("thumb") {
            return mime.starts_with("image/");
        }
        if kind.eq_ignore_ascii_case("video") {
            return mime.starts_with("video/");
        }
        if kind.eq_ignore_ascii_case("audio") {
            return mime.starts_with("audio/") || mime == "video/mp4";
        }
        true
    }

    #[cfg(test)]
    async fn try_hit_cache(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        url_hash: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
    ) -> Result<Option<MediaObjectRecord>> {
        self.try_hit_cache_inner(None, store, url_hash, kind, msg_ref, false)
            .await
    }

    /// Lock-free fast path for checking whether a URL is already cached locally on disk.
    /// Checks the in-memory `url_hit_cache` first, then the WAL `store_reader` pool,
    /// avoiding `state.store.lock().await` on cache hits.
    pub async fn try_hit_cache_fast(
        &self,
        store_reader: Option<&Arc<MessageStoreReader>>,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
    ) -> Result<Option<MediaObjectRecord>> {
        let msg_ref = Self::effective_msg_ref_for_url(url, msg_ref);
        let url_hash = Self::sha256_url(url);
        self.try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
            .await
    }

    async fn try_post_cdn_image_thumb_fallback(
        &self,
        store_reader: Option<&Arc<MessageStoreReader>>,
        store: &Arc<AsyncMutex<MessageStore>>,
        url_hash: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
    ) -> Option<MediaObjectRecord> {
        if !kind.eq_ignore_ascii_case("image") || msg_ref.is_none() {
            return None;
        }
        self.try_hit_cache_inner(store_reader, store, url_hash, kind, msg_ref, true)
            .await
            .ok()
            .flatten()
    }

    async fn try_hit_cache_inner(
        &self,
        store_reader: Option<&Arc<MessageStoreReader>>,
        store: &Arc<AsyncMutex<MessageStore>>,
        url_hash: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        allow_live_thumb_fallback: bool,
    ) -> Result<Option<MediaObjectRecord>> {
        let variant = Self::default_variant_for_kind(kind);
        let (maybe_obj, hit_via_msg_fallback, from_mem_cache) =
            if let Some(mem_obj) = self.url_hit_cache_get(url_hash) {
                (Some(mem_obj), false, true)
            } else if let Some(reader) = store_reader {
                let reader_c = Arc::clone(reader);
                let url_hash_owned = url_hash.to_string();
                let kind_owned = kind.to_string();
                let variant_str = variant.to_string();
                let msg_ref_owned = msg_ref.map(|(t, m)| (t.to_string(), m.to_string()));
                let (obj_opt, via_msg) = tokio::task::spawn_blocking(move || -> Result<(Option<MediaObjectRecord>, bool)> {
                    if let Some(obj) = reader_c
                        .lookup_media_by_url_hash(&url_hash_owned)?
                        .filter(|o| o.local_state == MEDIA_LOCAL_STATE_LOCAL)
                    {
                        return Ok((Some(obj), false));
                    }
                    let Some((tid, mid)) = msg_ref_owned.as_ref().map(|(t, m)| (t.as_str(), m.as_str())) else {
                        return Ok((None, false));
                    };
                    let raw_primary = reader_c.lookup_media_by_msg(tid, mid, &variant_str)?;
                    let primary_hit = raw_primary
                        .as_ref()
                        .filter(|o| {
                            o.local_state == MEDIA_LOCAL_STATE_LOCAL
                                && Self::media_object_matches_requested_kind(o, &kind_owned)
                        })
                        .cloned();
                    let fallback_hit = if primary_hit.is_some() {
                        primary_hit
                    } else if kind_owned.eq_ignore_ascii_case("image")
                        || kind_owned.eq_ignore_ascii_case("thumb")
                    {
                        let alt_variant = if variant_str == "thumb" {
                            "primary"
                        } else {
                            "thumb"
                        };
                        let allow_alt = alt_variant != "thumb"
                            || allow_live_thumb_fallback
                            || raw_primary.as_ref().is_some_and(|o| {
                                !Self::media_object_matches_requested_kind(o, &kind_owned)
                            })
                            || reader_c
                                .get_message_media_record(tid, mid, "thumb")?
                                .is_some_and(|rec| rec.cdn_status == MEDIA_CDN_STATUS_EXPIRED)
                            || reader_c
                                .get_message_media_record(tid, mid, "primary")?
                                .is_some_and(|rec| rec.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                        if allow_alt {
                            reader_c
                                .lookup_media_by_msg(tid, mid, alt_variant)?
                                .filter(|o| o.mime.trim().to_ascii_lowercase().starts_with("image/"))
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    Ok((fallback_hit, true))
                })
                .await
                .context("Tác vụ tra cứu bộ nhớ đệm media bị hủy")??;
                (obj_opt, via_msg, false)
            } else {
                let guard = store.lock().await;
                if let Some(obj) = guard
                    .lookup_media_by_url_hash(url_hash)?
                    .filter(|o| o.local_state == MEDIA_LOCAL_STATE_LOCAL)
                {
                    (Some(obj), false, false)
                } else if let Some((tid, mid)) = msg_ref {
                    let raw_primary = guard.lookup_media_by_msg(tid, mid, variant)?;
                    let primary_hit = raw_primary
                        .as_ref()
                        .filter(|o| {
                            o.local_state == MEDIA_LOCAL_STATE_LOCAL
                                && Self::media_object_matches_requested_kind(o, kind)
                        })
                        .cloned();
                    let fallback_hit = if primary_hit.is_some() {
                        primary_hit
                    } else if kind.eq_ignore_ascii_case("image") || kind.eq_ignore_ascii_case("thumb") {
                        let alt_variant = if variant == "thumb" {
                            "primary"
                        } else {
                            "thumb"
                        };
                        let allow_alt = alt_variant != "thumb"
                            || allow_live_thumb_fallback
                            || raw_primary
                                .as_ref()
                                .is_some_and(|o| !Self::media_object_matches_requested_kind(o, kind))
                            || guard
                                .get_message_media_record(tid, mid, "thumb")?
                                .is_some_and(|rec| rec.cdn_status == MEDIA_CDN_STATUS_EXPIRED)
                            || guard
                                .get_message_media_record(tid, mid, "primary")?
                                .is_some_and(|rec| rec.cdn_status == MEDIA_CDN_STATUS_EXPIRED);
                        if allow_alt {
                            guard
                                .lookup_media_by_msg(tid, mid, alt_variant)?
                                .filter(|o| o.mime.trim().to_ascii_lowercase().starts_with("image/"))
                        } else {
                            None
                        }
                    } else {
                        None
                    };
                    (fallback_hit, true, false)
                } else {
                    (None, false, false)
                }
            };
        let Some(mut obj) = maybe_obj else {
            return Ok(None);
        };
        if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            if from_mem_cache {
                self.url_hit_cache_remove(url_hash);
            }
            return Ok(None);
        }
        let Some(rel) = obj.local_rel_path.as_deref() else {
            if from_mem_cache {
                self.url_hit_cache_remove(url_hash);
            }
            return Ok(None);
        };
        let Ok(path) = self.resolve_blob_path(rel) else {
            if from_mem_cache {
                self.url_hit_cache_remove(url_hash);
            }
            return Ok(None);
        };
        if !tokio::fs::try_exists(&path).await.unwrap_or(false) {
            if from_mem_cache {
                self.url_hit_cache_remove(url_hash);
            }
            return Ok(None);
        }

        let is_non_empty_media =
            kind.eq_ignore_ascii_case("image")
                || kind.eq_ignore_ascii_case("video")
                || kind.eq_ignore_ascii_case("audio")
                || kind.eq_ignore_ascii_case("thumb");
        let obj_kind_lower = obj.kind.trim().to_ascii_lowercase();
        let obj_is_image_kind = matches!(obj_kind_lower.as_str(), "" | "image" | "photo" | "thumb");
        let poisoned_zero_byte = is_non_empty_media && obj.size_bytes == 0;
        let poisoned_non_image = !poisoned_zero_byte
            && !hit_via_msg_fallback
            && obj_is_image_kind
            && (kind.eq_ignore_ascii_case("image") || kind.eq_ignore_ascii_case("thumb"))
            && (obj.size_bytes < 64
                || is_generic_mime(&obj.mime)
                || !obj.mime.trim().to_ascii_lowercase().starts_with("image/"))
            && !self
                .sniff_cached_mime(&obj)
                .await
                .is_some_and(|m| m.starts_with("image/"));
        if poisoned_zero_byte || poisoned_non_image {
            self.url_hit_cache_remove(url_hash);
            if !hit_via_msg_fallback {
                let orphans = {
                    let guard = store.lock().await;
                    guard.invalidate_poisoned_media_url(url_hash).unwrap_or_default()
                };
                if !orphans.is_empty() {
                    self.unlink_rel_paths(&orphans).await;
                }
            }
            return Ok(None);
        }

        if is_generic_mime(&obj.mime) && obj.size_bytes > 0 {
            if let Some(sniffed) = self.sniff_cached_mime(&obj).await {
                if !sniffed.eq_ignore_ascii_case(obj.mime.trim()) {
                    obj.mime = sniffed.to_string();
                    if let Ok(guard) = store.try_lock() {
                        let _ = guard.upsert_media_object(&obj);
                    }
                }
            }
        }

        if !hit_via_msg_fallback && !from_mem_cache {
            self.url_hit_cache_put(url_hash, &obj);
        }

        let pending_count = self.record_access_touch(&obj.sha256);
        if !hit_via_msg_fallback {
            if let Some((tid, mid)) = msg_ref {
                if !self.url_hit_cache_is_msg_linked(tid, mid, variant, &obj.sha256) {
                    let needs_link = if let Some(reader) = store_reader {
                        let reader_c = Arc::clone(reader);
                        let tid_s = tid.to_string();
                        let mid_s = mid.to_string();
                        let var_s = variant.to_string();
                        let obj_sha = obj.sha256.clone();
                        let uhash = url_hash.to_string();
                        tokio::task::spawn_blocking(move || {
                            let existing_link = reader_c
                                .get_message_media_record(&tid_s, &mid_s, &var_s)
                                .ok()
                                .flatten();
                            match existing_link {
                                None => true,
                                Some(ref rec) => {
                                    rec.sha256.as_deref() != Some(obj_sha.as_str())
                                        || (rec.url_hash.is_empty() && !uhash.is_empty())
                                }
                            }
                        })
                        .await
                        .unwrap_or(false)
                    } else {
                        true
                    };
                    if !needs_link {
                        self.url_hit_cache_mark_msg_linked(tid, mid, variant, &obj.sha256);
                    } else if let Ok(guard) = store.try_lock() {
                        let existing_link = guard
                            .get_message_media_record(tid, mid, variant)
                            .ok()
                            .flatten();
                        let still_needs = match existing_link {
                            None => true,
                            Some(ref rec) => {
                                rec.sha256.as_deref() != Some(obj.sha256.as_str())
                                    || (rec.url_hash.is_empty() && !url_hash.is_empty())
                            }
                        };
                        if still_needs {
                            let mut_ts = guard
                                .next_local_mutation_ts()
                                .unwrap_or_else(|_| chrono::Utc::now().timestamp_millis().max(1));
                            let _ = guard.link_message_media(&MessageMediaRecord {
                                thread_id: tid.to_string(),
                                msg_id: mid.to_string(),
                                variant: variant.to_string(),
                                url_hash: url_hash.to_string(),
                                sha256: Some(obj.sha256.clone()),
                                original_name: None,
                                saved_user_path: None,
                                cdn_status: MEDIA_CDN_STATUS_UNKNOWN,
                                updated_ts: mut_ts,
                            });
                        }
                        self.url_hit_cache_mark_msg_linked(tid, mid, variant, &obj.sha256);
                    } else {
                        // Writer mutex is busy: link asynchronously so UI image loads never stall.
                        let store_bg = Arc::clone(store);
                        let tid_s = tid.to_string();
                        let mid_s = mid.to_string();
                        let var_s = variant.to_string();
                        let uhash = url_hash.to_string();
                        let sha = obj.sha256.clone();
                        tokio::spawn(async move {
                            let guard = store_bg.lock().await;
                            let existing_link = guard
                                .get_message_media_record(&tid_s, &mid_s, &var_s)
                                .ok()
                                .flatten();
                            let still_needs = match existing_link {
                                None => true,
                                Some(ref rec) => {
                                    rec.sha256.as_deref() != Some(sha.as_str())
                                        || (rec.url_hash.is_empty() && !uhash.is_empty())
                                }
                            };
                            if still_needs {
                                let mut_ts = guard.next_local_mutation_ts().unwrap_or_else(|_| {
                                    chrono::Utc::now().timestamp_millis().max(1)
                                });
                                let _ = guard.link_message_media(&MessageMediaRecord {
                                    thread_id: tid_s,
                                    msg_id: mid_s,
                                    variant: var_s,
                                    url_hash: uhash,
                                    sha256: Some(sha),
                                    original_name: None,
                                    saved_user_path: None,
                                    cdn_status: MEDIA_CDN_STATUS_UNKNOWN,
                                    updated_ts: mut_ts,
                                });
                            }
                        });
                    }
                }
            }
        }
        if pending_count >= TOUCH_FLUSH_THRESHOLD {
            self.try_flush_access_touches_nonblocking(store);
        }
        Ok(Some(obj))
    }

    pub fn is_sticker_asset_url(url: &str) -> bool {
        let Ok(parsed) = reqwest::Url::parse(url.trim()) else {
            return false;
        };
        let host = parsed.host_str().unwrap_or("").to_ascii_lowercase();
        let path = parsed.path().to_ascii_lowercase();
        host.starts_with("stk.")
            || host.contains("-stk.")
            || path.contains("/api/emoticon/")
            || path.contains("/emoticon/sprite")
            || path.contains("/emoticon/sticker")
            || path.contains("/sticker/")
            || path.ends_with("/sprite")
            || path.contains("/sprite/")
            || path.contains("_sprite.")
    }

    pub(crate) fn effective_msg_ref_for_url<'a>(
        url: &str,
        msg_ref: Option<(&'a str, &'a str)>,
    ) -> Option<(&'a str, &'a str)> {
        if Self::is_sticker_asset_url(url) {
            None
        } else {
            msg_ref
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_cached_url<F>(
        &self,
        session: &Session,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        on_progress: F,
    ) -> Result<MediaObjectRecord>
    where
        F: FnMut(u64, Option<u64>),
    {
        self.ensure_cached_url_with_max_bytes(session, store, url, kind, msg_ref, None, on_progress)
            .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_cached_url_with_max_bytes<F>(
        &self,
        session: &Session,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        max_bytes: Option<u64>,
        on_progress: F,
    ) -> Result<MediaObjectRecord>
    where
        F: FnMut(u64, Option<u64>),
    {
        self.ensure_cached_url_with_priority(
            session,
            store,
            url,
            kind,
            msg_ref,
            max_bytes,
            DownloadPriority::Urgent,
            on_progress,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_cached_url_with_priority<F>(
        &self,
        session: &Session,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        max_bytes: Option<u64>,
        priority: DownloadPriority,
        on_progress: F,
    ) -> Result<MediaObjectRecord>
    where
        F: FnMut(u64, Option<u64>),
    {
        self.ensure_cached_url_routed(
            session,
            store,
            url,
            kind,
            msg_ref,
            msg_ref.map(|(t, _)| t),
            max_bytes,
            priority,
            on_progress,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_cached_url_routed<F>(
        &self,
        session: &Session,
        store: &Arc<AsyncMutex<MessageStore>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        priority_tid: Option<&str>,
        max_bytes: Option<u64>,
        priority: DownloadPriority,
        on_progress: F,
    ) -> Result<MediaObjectRecord>
    where
        F: FnMut(u64, Option<u64>),
    {
        self.ensure_cached_url_routed_with_reader(
            session,
            store,
            None,
            url,
            kind,
            msg_ref,
            priority_tid,
            max_bytes,
            priority,
            on_progress,
        )
        .await
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ensure_cached_url_routed_with_reader<F>(
        &self,
        session: &Session,
        store: &Arc<AsyncMutex<MessageStore>>,
        store_reader: Option<&Arc<MessageStoreReader>>,
        url: &str,
        kind: &str,
        msg_ref: Option<(&str, &str)>,
        priority_tid: Option<&str>,
        max_bytes: Option<u64>,
        priority: DownloadPriority,
        mut on_progress: F,
    ) -> Result<MediaObjectRecord>
    where
        F: FnMut(u64, Option<u64>),
    {
        let msg_ref = Self::effective_msg_ref_for_url(url, msg_ref);
        let url_hash = Self::sha256_url(url);
        if let Some(hit) = self
            .try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
            .await?
        {
            return Ok(hit);
        }

        let effective_tid = priority_tid.or_else(|| msg_ref.map(|(t, _)| t));
        let is_thumb = kind.eq_ignore_ascii_case("thumb");

        // Acquire the download lane permit BEFORE claiming `Slot::Leader` in `self.inflight`.
        // This prevents priority inversion where a `Background` auto-cache job claims Leader
        // and then blocks behind a saturated `background_sem` (e.g. dead CDN timeouts), starving
        // an `Urgent` / `ActiveThread` UI request for the exact same newly received photo.
        let mut waited_once = false;
        let (_permit, leader_guard) = loop {
            if let Some(hit) = self
                .try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
                .await?
            {
                return Ok(hit);
            }

            if !waited_once {
                let existing_notify = {
                    let map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                    map.get(&url_hash).cloned()
                };
                if let Some(notify) = existing_notify {
                    let notified = notify.notified();
                    tokio::pin!(notified);
                    notified.as_mut().enable();
                    let still_inflight = {
                        let map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&url_hash)
                            .is_some_and(|cur| Arc::ptr_eq(cur, &notify))
                    };
                    if still_inflight {
                        notified.await;
                    }
                    if let Some(hit) = self
                        .try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
                        .await?
                    {
                        return Ok(hit);
                    }
                    waited_once = true;
                    continue;
                }
            }

            let permit = if priority == DownloadPriority::Background {
                let permit = Arc::clone(&self.background_sem)
                    .acquire_owned()
                    .await
                    .context("Hàng đợi tải media nền đã đóng")?;
                DownloadLanePermit::Background(permit)
            } else if priority == DownloadPriority::Urgent {
                let permit = self
                    .urgent_gate
                    .acquire(priority, effective_tid, is_thumb, &self.active_thread_id)
                    .await;
                DownloadLanePermit::Foreground(permit)
            } else {
                let permit = self
                    .foreground_gate
                    .acquire(priority, effective_tid, is_thumb, &self.active_thread_id)
                    .await;
                DownloadLanePermit::Foreground(permit)
            };

            if let Some(hit) = self
                .try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
                .await?
            {
                return Ok(hit);
            }

            let claimed = {
                let mut map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                if let Some(existing) = map.get(&url_hash) {
                    Err(existing.clone())
                } else {
                    let notify = Arc::new(Notify::new());
                    map.insert(url_hash.clone(), notify.clone());
                    Ok(InflightGuard {
                        map: &self.inflight,
                        key: url_hash.clone(),
                        notify,
                    })
                }
            };
            match claimed {
                Ok(guard) => break (permit, guard),
                Err(notify) => {
                    // Release our permit BEFORE waiting on the active Leader so we never
                    // occupy a download slot while parked.
                    drop(permit);
                    let notified = notify.notified();
                    tokio::pin!(notified);
                    notified.as_mut().enable();
                    let still_inflight = {
                        let map = self.inflight.lock().unwrap_or_else(|e| e.into_inner());
                        map.get(&url_hash)
                            .is_some_and(|cur| Arc::ptr_eq(cur, &notify))
                    };
                    if still_inflight {
                        notified.await;
                    }
                    if let Some(hit) = self
                        .try_hit_cache_inner(store_reader, store, &url_hash, kind, msg_ref, false)
                        .await?
                    {
                        return Ok(hit);
                    }
                    waited_once = true;
                }
            }
        };

        let (part_path, meta_path) = self.partial_paths(&url_hash);
        let requires_non_empty = kind.eq_ignore_ascii_case("image")
            || kind.eq_ignore_ascii_case("video")
            || kind.eq_ignore_ascii_case("audio")
            || kind.eq_ignore_ascii_case("voice")
            || kind.eq_ignore_ascii_case("thumb");
        let requires_raster_image =
            kind.eq_ignore_ascii_case("image") || kind.eq_ignore_ascii_case("thumb");
        let download_opts = ResumableDownloadOptions {
            max_bytes,
            ..ResumableDownloadOptions::default()
        };

        let mut transient_attempt = 0u8;
        let mut meta = loop {
            let dl_started = Instant::now();
            let downloaded = match download_resumable_with_fetcher(
                &url_hash,
                &part_path,
                &meta_path,
                &session.relay,
                download_opts,
                |range, if_range| async move {
                    if requires_raster_image {
                        session
                            .send_image_media_get_with_range(url, range, if_range.as_deref())
                            .await
                    } else {
                        session
                            .send_media_get_with_range(url, range, if_range.as_deref())
                            .await
                    }
                },
                &mut on_progress,
            )
            .await
            {
                Ok(meta) => {
                    crate::network_health::global_network_health()
                        .record_download(meta.size_bytes, dl_started.elapsed());
                    meta
                }
                Err(err) => {
                    let is_forbidden_svg = matches!(
                        err.downcast_ref::<MediaDownloadError>(),
                        Some(MediaDownloadError::ForbiddenSvg)
                    );
                    let is_size_limit = err
                        .downcast_ref::<MediaDownloadError>()
                        .is_some_and(MediaDownloadError::is_size_limit_exceeded);
                    let is_cdn_expired = err
                        .downcast_ref::<MediaDownloadError>()
                        .is_some_and(MediaDownloadError::is_cdn_expired);
                    let is_unreachable_host = err
                        .downcast_ref::<MediaDownloadError>()
                        .is_some_and(MediaDownloadError::is_unreachable_host);
                    if !is_forbidden_svg
                        && !is_size_limit
                        && !is_cdn_expired
                        && !is_unreachable_host
                        && priority != DownloadPriority::Background
                    {
                        let is_timeout_err = err
                            .downcast_ref::<reqwest::Error>()
                            .is_some_and(reqwest::Error::is_timeout)
                            || err.to_string().to_ascii_lowercase().contains("timeout");
                        if is_timeout_err {
                            crate::network_health::global_network_health()
                                .record_timeout("media_download");
                        }
                    }
                    if is_cdn_expired {
                        cleanup_partial_files(&part_path, &meta_path).await;
                        let guard = store.lock().await;
                        let updated = guard
                            .mark_media_cdn_status(&url_hash, MEDIA_CDN_STATUS_EXPIRED)
                            .unwrap_or(0);
                        if updated == 0 {
                            let (tid, mid) = match msg_ref {
                                Some((t, m)) => (t.to_string(), m.to_string()),
                                None => ("__url__".to_string(), url_hash.clone()),
                            };
                            let variant = Self::default_variant_for_kind(kind).to_string();
                            let _ = guard.link_message_media(&MessageMediaRecord {
                                thread_id: tid,
                                msg_id: mid,
                                variant,
                                url_hash: url_hash.clone(),
                                sha256: None,
                                original_name: None,
                                saved_user_path: None,
                                cdn_status: MEDIA_CDN_STATUS_EXPIRED,
                                updated_ts: 0,
                            });
                        }
                    }
                    drop(leader_guard);
                    if !is_forbidden_svg && !is_size_limit {
                        if let Some(thumb_fallback) = self
                            .try_post_cdn_image_thumb_fallback(
                                store_reader,
                                store,
                                &url_hash,
                                kind,
                                msg_ref,
                            )
                            .await
                        {
                            return Ok(thumb_fallback);
                        }
                    }
                    return Err(err);
                }
            };

            if requires_non_empty && downloaded.size_bytes == 0 {
                cleanup_partial_files(&part_path, &meta_path).await;
                if transient_attempt == 0 {
                    transient_attempt = 1;
                    tokio::time::sleep(Duration::from_millis(350)).await;
                    continue;
                }
                drop(leader_guard);
                if let Some(thumb_fallback) = self
                    .try_post_cdn_image_thumb_fallback(
                        store_reader,
                        store,
                        &url_hash,
                        kind,
                        msg_ref,
                    )
                    .await
                {
                    return Ok(thumb_fallback);
                }
                return Err(anyhow!(SessionError::Network(
                    "Máy chủ media trả về dữ liệu rỗng (0 bytes)".to_string()
                )));
            }

            if requires_raster_image {
                let mut head = Vec::new();
                if let Ok(mut f) = tokio::fs::File::open(&part_path).await {
                    let mut buf = [0u8; 32];
                    if let Ok(n) = tokio::io::AsyncReadExt::read(&mut f, &mut buf).await {
                        head.extend_from_slice(&buf[..n]);
                    }
                }
                let sniffed = sniff_mime_from_bytes(&head);
                let is_valid_img = sniffed.is_some_and(|m| m.starts_with("image/"))
                    || (head.len() >= 12
                        && &head[4..8] == b"ftyp"
                        && matches!(&head[8..12], b"avif" | b"avis" | b"heic" | b"heif" | b"mif1"));
                if !is_valid_img {
                    cleanup_partial_files(&part_path, &meta_path).await;
                    if transient_attempt == 0 {
                        transient_attempt = 1;
                        tokio::time::sleep(Duration::from_millis(350)).await;
                        continue;
                    }
                    drop(leader_guard);
                    if let Some(thumb_fallback) = self
                        .try_post_cdn_image_thumb_fallback(
                            store_reader,
                            store,
                            &url_hash,
                            kind,
                            msg_ref,
                        )
                        .await
                    {
                        return Ok(thumb_fallback);
                    }
                    return Err(anyhow!(SessionError::Network(
                        "Dữ liệu ảnh tải về không hợp lệ hoặc bị lỗi".to_string()
                    )));
                }
            }

            break downloaded;
        };
        let mut downloaded_is_jxl = meta.mime.trim().eq_ignore_ascii_case("image/jxl");
        if requires_raster_image {
            if let Ok(mut f) = tokio::fs::File::open(&part_path).await {
                let mut buf = [0u8; 32];
                if let Ok(n) = tokio::io::AsyncReadExt::read(&mut f, &mut buf).await {
                    if let Some(sniffed) = sniff_mime_from_bytes(&buf[..n]) {
                        if sniffed == "image/jxl" {
                            downloaded_is_jxl = true;
                        }
                        if is_generic_mime(&meta.mime) || sniffed == "image/jxl" {
                            meta.mime = sniffed.to_string();
                        }
                    }
                }
            }
        }

        if requires_raster_image && downloaded_is_jxl {
            let jxl_path = part_path.clone();
            let transcoded = tokio::task::spawn_blocking(move || {
                crate::sync2_media::transcode_jxl_to_webview_image(&jxl_path)
            })
            .await
            .context("Tác vụ giải mã ảnh JXL bị hủy")
            .and_then(|r| r);
            cleanup_partial_files(&part_path, &meta_path).await;
            let (img_bytes, out_mime) = match transcoded {
                Ok(v) => v,
                Err(err) => {
                    drop(leader_guard);
                    if let Some(thumb_fallback) = self
                        .try_post_cdn_image_thumb_fallback(store_reader, store, &url_hash, kind, msg_ref)
                        .await
                    {
                        return Ok(thumb_fallback);
                    }
                    return Err(err);
                }
            };
            let clean_name = crate::sync2_media::rewrite_jxl_display_name(
                meta.file_name.as_deref(),
                out_mime,
            );
            let ingest_res = self
                .ingest_bytes_with_options(
                    store,
                    &img_bytes,
                    kind,
                    out_mime,
                    Some(url),
                    msg_ref,
                    clean_name.as_deref(),
                    false,
                    None,
                )
                .await;
            drop(leader_guard);
            let obj = ingest_res?;
            if self.config().quota_mb > 0 {
                let _ = self
                    .run_lru_eviction_excluding(store, Some(&obj.sha256))
                    .await;
            }
            return Ok(obj);
        }

        let sha256_bytes = match decode_sha256_hex(&meta.sha256_hex) {
            Ok(b) => b,
            Err(err) => {
                cleanup_partial_files(&part_path, &meta_path).await;
                drop(leader_guard);
                return Err(err);
            }
        };

        let default_variant = Self::default_variant_for_kind(kind);
        let ingest_res = self
            .ingest_file_with_precomputed_hash(
                store,
                &part_path,
                meta.sha256_hex,
                sha256_bytes,
                meta.size_bytes,
                kind,
                &meta.mime,
                Some(url),
                msg_ref.map(|(t, m)| (t, m, default_variant)),
                meta.file_name.as_deref(),
                MEDIA_CDN_STATUS_OK,
                false,
            )
            .await;
        cleanup_partial_files(&part_path, &meta_path).await;
        drop(leader_guard);

        let obj = ingest_res?;
        if self.config().quota_mb > 0 {
            let _ = self
                .run_lru_eviction_excluding(store, Some(&obj.sha256))
                .await;
        }
        Ok(obj)
    }

    pub async fn read_range(
        &self,
        obj: &MediaObjectRecord,
        start: u64,
        end_inclusive: u64,
    ) -> Result<Vec<u8>> {
        if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            bail!("Tệp media chưa có sẵn trong kho cục bộ");
        }
        let rel = obj
            .local_rel_path
            .as_deref()
            .ok_or_else(|| anyhow!("Thiếu đường dẫn tệp media cục bộ"))?;
        let blob_path = self.resolve_blob_path(rel)?;
        let _ = self.record_access_touch(&obj.sha256);

        if obj.is_encrypted {
            let sha256_bytes = decode_sha256_hex(&obj.sha256)?;
            let key = self.key.clone();
            let (bytes, _total) = tokio::task::spawn_blocking(move || {
                ChunkedAeadFile::read_range(
                    &blob_path,
                    key.as_bytes(),
                    &sha256_bytes,
                    start,
                    end_inclusive,
                )
            })
            .await
            .context("Tác vụ đọc/giải mã range bị hủy")??;
            Ok(bytes)
        } else {
            tokio::task::spawn_blocking(move || -> Result<Vec<u8>> {
                let mut file = File::open(&blob_path)
                    .with_context(|| format!("Không mở được tệp media {}", blob_path.display()))?;
                let total = file.metadata()?.len();
                if total == 0 {
                    if start > 0 {
                        bail!("Phạm vi byte vượt quá kích thước tệp rỗng");
                    }
                    return Ok(Vec::new());
                }
                if start >= total || start > end_inclusive {
                    bail!("Phạm vi byte không hợp lệ ({start}..={end_inclusive} / tổng {total})");
                }
                let effective_end = end_inclusive.min(total - 1);
                let len = usize::try_from(effective_end - start + 1)
                    .map_err(|_| anyhow!("Phạm vi đọc vượt quá giới hạn bộ nhớ"))?;
                file.seek(SeekFrom::Start(start))?;
                let mut buf = vec![0u8; len];
                file.read_exact(&mut buf)?;
                Ok(buf)
            })
            .await
            .context("Tác vụ đọc range bị hủy")?
        }
    }

    pub async fn export_to_path(&self, obj: &MediaObjectRecord, dst_path: &Path) -> Result<u64> {
        if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            bail!("Tệp media chưa có sẵn trong kho cục bộ");
        }
        let rel = obj
            .local_rel_path
            .as_deref()
            .ok_or_else(|| anyhow!("Thiếu đường dẫn tệp media cục bộ"))?;
        let blob_path = self.resolve_blob_path(rel)?;
        let _ = self.record_access_touch(&obj.sha256);
        let dst = dst_path.to_path_buf();

        if obj.is_encrypted {
            let sha256_bytes = decode_sha256_hex(&obj.sha256)?;
            let key = self.key.clone();
            tokio::task::spawn_blocking(move || {
                ChunkedAeadFile::decrypt_to_file_streaming(
                    &blob_path,
                    &dst,
                    key.as_bytes(),
                    &sha256_bytes,
                )
            })
            .await
            .context("Tác vụ xuất giải mã tệp bị hủy")?
        } else {
            tokio::task::spawn_blocking(move || copy_file_streaming(&blob_path, &dst, false))
                .await
                .context("Tác vụ sao chép tệp bị hủy")?
        }
    }

    pub async fn run_lru_eviction(&self, store: &Arc<AsyncMutex<MessageStore>>) -> Result<u64> {
        self.run_lru_eviction_excluding(store, None).await
    }

    pub async fn run_lru_eviction_excluding(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        exclude_sha256: Option<&str>,
    ) -> Result<u64> {
        self.flush_access_touches(store).await;
        let quota_mb = self.config().quota_mb;
        if quota_mb == 0 {
            return Ok(0);
        }
        let quota_bytes = quota_mb.saturating_mul(1024 * 1024);
        let target_bytes = (u128::from(quota_bytes) * 85 / 100) as u64;

        let mut current_total = {
            let guard = store.lock().await;
            let stats = guard.compute_media_stats()?;
            stats.total_bytes.saturating_sub(stats.protected_history_bytes)
        };
        if current_total <= quota_bytes {
            return Ok(0);
        }

        let mut freed_bytes: u64 = 0;
        loop {
            if current_total <= target_bytes {
                break;
            }
            let candidates = {
                let guard = store.lock().await;
                guard.select_lru_eviction_candidates(64)?
            };
            if candidates.is_empty() {
                break;
            }

            let mut victims: Vec<(String, Option<String>, u64)> = Vec::new();
            let mut planned_total = current_total;
            for c in candidates {
                if exclude_sha256.is_some_and(|ex| c.sha256 == ex) {
                    continue;
                }
                if planned_total <= target_bytes {
                    break;
                }
                planned_total = planned_total.saturating_sub(c.size_bytes);
                victims.push((c.sha256, c.local_rel_path, c.size_bytes));
            }
            if victims.is_empty() {
                break;
            }

            {
                let guard = store.lock().await;
                for (sha, _, _) in &victims {
                    let _ = guard.mark_media_evicted(sha);
                }
            }

            let mut rels = Vec::with_capacity(victims.len());
            for (_, rel_opt, size) in victims {
                if let Some(rel) = rel_opt {
                    rels.push(rel);
                }
                freed_bytes = freed_bytes.saturating_add(size);
                current_total = current_total.saturating_sub(size);
            }
            self.unlink_rel_paths(&rels).await;
        }

        Ok(freed_bytes)
    }

    pub async fn clear_cache(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        include_pinned: bool,
    ) -> Result<MediaVaultStatsDto> {
        {
            let mut map = self
                .pending_touches
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.clear();
        }
        self.clear_memory_hit_cache();
        let (blobs, stats) = {
            let guard = store.lock().await;
            let blobs = guard.list_unpinned_local_blobs(include_pinned)?;
            for (sha, _) in &blobs {
                let _ = guard.mark_media_evicted(sha);
            }
            let stats = guard.compute_media_stats()?;
            (blobs, stats)
        };

        let rels: Vec<String> = blobs.into_iter().map(|(_, rel)| rel).collect();
        self.unlink_rel_paths(&rels).await;
        let tmp_dir = self.vault_dir.join("tmp");
        let partial_dir = self.vault_dir.join("partial");
        let _ = tokio::task::spawn_blocking(move || {
            wipe_stale_tmp_contents(&tmp_dir, CLEAR_CACHE_TMP_STALE_AGE);
            wipe_stale_partial_contents(&partial_dir, CLEAR_CACHE_TMP_STALE_AGE);
        })
        .await;
        Ok(stats)
    }

    pub async fn unlink_rel_paths(&self, rel_paths: &[String]) {
        {
            let mut cache = self.url_hit_cache.lock().unwrap_or_else(|e| e.into_inner());
            cache.remove_by_rel_paths(rel_paths);
        }
        for rel in rel_paths {
            if let Ok(path) = self.resolve_blob_path(rel) {
                let _ = tokio::fs::remove_file(&path).await;
            }
        }
    }

    pub async fn prepare_cloud_encrypted_temp(
        &self,
        obj: &MediaObjectRecord,
        cloud_key: &[u8; 32],
        tmp_out_path: &Path,
    ) -> Result<u64> {
        if obj.local_state != MEDIA_LOCAL_STATE_LOCAL {
            bail!("Tệp media chưa có sẵn trong kho cục bộ để tải lên đám mây");
        }
        let rel = obj
            .local_rel_path
            .as_deref()
            .ok_or_else(|| anyhow!("Thiếu đường dẫn tệp media cục bộ"))?;
        let blob_path = self.resolve_blob_path(rel)?;
        let sha256_bytes = decode_sha256_hex(&obj.sha256)?;
        let out_path = tmp_out_path.to_path_buf();
        let mut cloud_key_copy = *cloud_key;
        let is_encrypted = obj.is_encrypted;
        let local_key = self.key.clone();

        tokio::task::spawn_blocking(move || -> Result<u64> {
            let res = if is_encrypted {
                match ChunkedAeadFile::reencrypt_file_streaming_checked(
                    &blob_path,
                    &out_path,
                    local_key.as_bytes(),
                    &cloud_key_copy,
                    &sha256_bytes,
                ) {
                    Ok(n) => Ok(n),
                    Err(ReencryptFailure::CorruptSource(err)) => {
                        let _ = std::fs::remove_file(&blob_path);
                        Err(err)
                    }
                    Err(ReencryptFailure::Other(err)) => Err(err),
                }
            } else {
                ChunkedAeadFile::encrypt_file_streaming(
                    &blob_path,
                    &out_path,
                    &cloud_key_copy,
                    &sha256_bytes,
                )?;
                let enc_len = std::fs::metadata(&out_path)
                    .with_context(|| {
                        format!(
                            "Không đọc được kích thước tệp mã hóa đám mây {}",
                            out_path.display()
                        )
                    })?
                    .len();
                Ok(enc_len)
            };
            volatile_zeroize(&mut cloud_key_copy);
            if res.is_err() {
                let _ = std::fs::remove_file(&out_path);
            }
            res
        })
        .await
        .context("Tác vụ chuẩn bị tệp mã hóa đám mây bị hủy")?
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn ingest_from_cloud_encrypted_temp(
        &self,
        store: &Arc<AsyncMutex<MessageStore>>,
        enc_tmp_path: &Path,
        cloud_key: &[u8; 32],
        expected_sha256: &str,
        kind: &str,
        mime: &str,
        url_opt: Option<&str>,
        msg_ref: Option<(&str, &str, &str)>,
        original_name: Option<&str>,
    ) -> Result<MediaObjectRecord> {
        let expected_sha_bytes = decode_sha256_hex(expected_sha256)?;
        let plain_tmp = self.next_tmp_path("cloud-rehydrate", "bin");
        let enc_path_owned = enc_tmp_path.to_path_buf();
        let plain_tmp_for_task = plain_tmp.clone();
        let mut cloud_key_copy = *cloud_key;

        let decrypt_res = tokio::task::spawn_blocking(move || -> Result<(String, [u8; 32], u64)> {
            let dec_out = (|| -> Result<(String, [u8; 32], u64)> {
                ChunkedAeadFile::decrypt_to_file_streaming(
                    &enc_path_owned,
                    &plain_tmp_for_task,
                    &cloud_key_copy,
                    &expected_sha_bytes,
                )?;
                let (actual_hex, actual_bytes, size_bytes) =
                    hash_file_streaming(&plain_tmp_for_task)?;
                if !constant_time_eq(&actual_bytes, &expected_sha_bytes) {
                    bail!(
                        "Kiểm tra toàn vẹn SHA-256 thất bại sau khi giải mã tệp từ đám mây"
                    );
                }
                Ok((actual_hex, actual_bytes, size_bytes))
            })();
            volatile_zeroize(&mut cloud_key_copy);
            if dec_out.is_err() {
                let _ = std::fs::remove_file(&plain_tmp_for_task);
            }
            dec_out
        })
        .await
        .context("Tác vụ giải mã tệp đám mây bị hủy")?;

        let (actual_hex, actual_bytes, size_bytes) = match decrypt_res {
            Ok(v) => v,
            Err(err) => {
                let _ = tokio::fs::remove_file(&plain_tmp).await;
                return Err(err);
            }
        };

        let ingest_res = self
            .ingest_file_with_precomputed_hash(
                store,
                &plain_tmp,
                actual_hex,
                actual_bytes,
                size_bytes,
                kind,
                mime,
                url_opt,
                msg_ref,
                original_name,
                MEDIA_CDN_STATUS_UNKNOWN,
                true,
            )
            .await;
        let _ = tokio::fs::remove_file(&plain_tmp).await;

        ingest_res
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn foreground_priority_gate_reprioritizes_active_thread_thumbs_and_urgent() {
        let gate = Arc::new(ForegroundPriorityGate::new(1));
        let active_tid = Arc::new(StdRwLock::new(Some("thread-a".to_string())));

        // Hold the sole slot so all subsequent acquires queue up.
        let holder = gate
            .acquire(DownloadPriority::Normal, None, false, &active_tid)
            .await;

        let order = Arc::new(StdMutex::new(Vec::<&'static str>::new()));

        let spawn_waiter = |label: &'static str,
                            prio: DownloadPriority,
                            tid: Option<&'static str>,
                            is_thumb: bool| {
            let gate_c = Arc::clone(&gate);
            let active_c = Arc::clone(&active_tid);
            let order_c = Arc::clone(&order);
            tokio::spawn(async move {
                let _p = gate_c.acquire(prio, tid, is_thumb, &active_c).await;
                order_c.lock().unwrap().push(label);
                tokio::task::yield_now().await;
            })
        };

        // Enqueue old thread-a full image first, then sidebar avatar, then switch active -> thread-b
        let t_a_full = spawn_waiter("a_full", DownloadPriority::ActiveThread, Some("thread-a"), false);
        tokio::task::yield_now().await;
        let t_avatar = spawn_waiter("avatar", DownloadPriority::Normal, None, false);
        tokio::task::yield_now().await;

        // User switches from thread-a to thread-b!
        *active_tid.write().unwrap() = Some("thread-b".to_string());

        let t_b_full = spawn_waiter("b_full", DownloadPriority::ActiveThread, Some("thread-b"), false);
        tokio::task::yield_now().await;
        let t_b_thumb = spawn_waiter("b_thumb", DownloadPriority::ActiveThread, Some("thread-b"), true);
        tokio::task::yield_now().await;
        let t_lightbox = spawn_waiter("lightbox", DownloadPriority::Urgent, Some("thread-a"), false);
        tokio::task::yield_now().await;

        drop(holder);
        let _ = tokio::join!(t_a_full, t_avatar, t_b_full, t_b_thumb, t_lightbox);

        let got = order.lock().unwrap().clone();
        // Both lightbox and b_thumb have rank 0 (newest seq first -> lightbox then b_thumb),
        // followed by b_full (rank 1), then non-active full items (avatar, a_full at rank 3).
        assert_eq!(got[0], "lightbox");
        assert_eq!(got[1], "b_thumb");
        assert_eq!(got[2], "b_full");
        assert_eq!(got.len(), 5);
    }

    #[tokio::test]
    async fn foreground_priority_gate_cancelled_waiter_never_leaks_permit() {
        let gate = Arc::new(ForegroundPriorityGate::new(1));
        let active_tid = Arc::new(StdRwLock::new(None));
        let holder = gate
            .acquire(DownloadPriority::Urgent, None, false, &active_tid)
            .await;

        let g1 = Arc::clone(&gate);
        let a1 = Arc::clone(&active_tid);
        let cancelled = tokio::spawn(async move {
            let _p = g1.acquire(DownloadPriority::Normal, None, false, &a1).await;
        });
        tokio::task::yield_now().await;
        cancelled.abort();
        let _ = cancelled.await;

        drop(holder);

        // Must immediately acquire without deadlock.
        let p2 = tokio::time::timeout(
            Duration::from_secs(1),
            gate.acquire(DownloadPriority::Urgent, None, false, &active_tid),
        )
        .await
        .expect("permit must not leak after waiter abort");
        drop(p2);
    }

    #[test]
    fn foreground_and_background_lanes_are_independent() {
        let fg = ForegroundPriorityGate::new(FOREGROUND_DOWNLOAD_CONCURRENCY_LIMIT);
        let bg = Semaphore::new(BACKGROUND_DOWNLOAD_CONCURRENCY_LIMIT);
        let _bg1 = bg.try_acquire().expect("bg slot 1");
        let _bg2 = bg.try_acquire().expect("bg slot 2");
        assert!(bg.try_acquire().is_err(), "background lane should cap at 2");
        assert_eq!(fg.capacity, FOREGROUND_DOWNLOAD_CONCURRENCY_LIMIT);
    }

    #[test]
    fn sha256_url_canonicalizes_http_gif_cdn_urls_to_https() {
        assert_eq!(
            MediaVault::sha256_url("http://media.tenor.com/demo/cat.gif"),
            MediaVault::sha256_url("https://media.tenor.com/demo/cat.gif")
        );
        assert_eq!(
            MediaVault::sha256_url("http://static.klipy.com/demo/cat.gif"),
            MediaVault::sha256_url("https://static.klipy.com/demo/cat.gif")
        );
        assert_eq!(
            MediaVault::sha256_url("http://media0.giphy.com/media/abc/giphy.gif"),
            MediaVault::sha256_url("https://media0.giphy.com/media/abc/giphy.gif")
        );
    }

    fn test_temp_dir(label: &str) -> PathBuf {
        let id = NEXT_VAULT_TMP_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "teza-vault-test-{label}-{}-{id}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sha256_of(bytes: &[u8]) -> (String, [u8; 32]) {
        let d = Sha256::digest(bytes);
        let mut arr = [0u8; 32];
        arr.copy_from_slice(&d);
        (encode_hex_lower(&arr), arr)
    }

    #[test]
    fn chunked_aead_roundtrip_range_reads_and_tamper_detection() {
        let dir = test_temp_dir("chunked");
        let src = dir.join("source.bin");
        let enc = dir.join("blob.enc");
        let out = dir.join("decrypted.bin");

        let mut plain = vec![0u8; 200 * 1024 + 137];
        for (i, b) in plain.iter_mut().enumerate() {
            *b = ((i * 31 + 7) & 0xff) as u8;
        }
        std::fs::write(&src, &plain).unwrap();

        let key = [0x42u8; 32];
        let (_hex, sha_bytes) = sha256_of(&plain);

        let enc_plain_len =
            ChunkedAeadFile::encrypt_file_streaming(&src, &enc, &key, &sha_bytes).unwrap();
        assert_eq!(enc_plain_len, plain.len() as u64);

        let enc_raw = std::fs::read(&enc).unwrap();
        assert_eq!(&enc_raw[0..4], b"TZMB");
        assert_eq!(enc_raw[4], 1);
        assert_ne!(&enc_raw[29..61], &plain[0..32]);

        let (r0, total) = ChunkedAeadFile::read_range(&enc, &key, &sha_bytes, 10, 99).unwrap();
        assert_eq!(total, plain.len() as u64);
        assert_eq!(r0, &plain[10..=99]);

        let start = 65_536 - 50;
        let end = 65_536 * 2 + 123;
        let (r_cross, _) =
            ChunkedAeadFile::read_range(&enc, &key, &sha_bytes, start as u64, end as u64).unwrap();
        assert_eq!(r_cross, &plain[start..=end]);

        let tail_start = plain.len() - 40;
        let (r_tail, _) = ChunkedAeadFile::read_range(
            &enc,
            &key,
            &sha_bytes,
            tail_start as u64,
            plain.len() as u64 + 500,
        )
        .unwrap();
        assert_eq!(r_tail, &plain[tail_start..]);

        assert!(ChunkedAeadFile::read_range(
            &enc,
            &key,
            &sha_bytes,
            plain.len() as u64,
            plain.len() as u64 + 10
        )
        .is_err());

        let dec_len =
            ChunkedAeadFile::decrypt_to_file_streaming(&enc, &out, &key, &sha_bytes).unwrap();
        assert_eq!(dec_len, plain.len() as u64);
        assert_eq!(std::fs::read(&out).unwrap(), plain);

        let mut wrong_sha = sha_bytes;
        wrong_sha[0] ^= 0xff;
        assert!(ChunkedAeadFile::read_range(&enc, &key, &wrong_sha, 0, 16).is_err());

        let mut tampered = enc_raw.clone();
        tampered[29 + 65_536 + 16 + 100] ^= 0x01;
        let enc_tampered = dir.join("tampered.enc");
        std::fs::write(&enc_tampered, &tampered).unwrap();
        assert!(ChunkedAeadFile::read_range(&enc_tampered, &key, &sha_bytes, 65_536, 65_600).is_err());
        let bad_out = dir.join("bad_out.bin");
        assert!(
            ChunkedAeadFile::decrypt_to_file_streaming(&enc_tampered, &bad_out, &key, &sha_bytes)
                .is_err()
        );
        assert!(!bad_out.exists());

        let enc_trunc = dir.join("trunc.enc");
        std::fs::write(&enc_trunc, &enc_raw[..enc_raw.len() - 1]).unwrap();
        assert!(ChunkedAeadFile::read_range(&enc_trunc, &key, &sha_bytes, 0, 10).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn chunked_aead_handles_empty_zero_byte_file() {
        let dir = test_temp_dir("empty");
        let src = dir.join("empty.bin");
        let enc = dir.join("empty.enc");
        let out = dir.join("empty_out.bin");
        std::fs::write(&src, b"").unwrap();

        let key = [0x11u8; 32];
        let (_hex, sha_bytes) = sha256_of(b"");
        let n = ChunkedAeadFile::encrypt_file_streaming(&src, &enc, &key, &sha_bytes).unwrap();
        assert_eq!(n, 0);
        assert_eq!(
            std::fs::metadata(&enc).unwrap().len(),
            (ChunkedAeadFile::HEADER_LEN + ChunkedAeadFile::TAG_LEN) as u64
        );

        let (slice, total) = ChunkedAeadFile::read_range(&enc, &key, &sha_bytes, 0, 0).unwrap();
        assert!(slice.is_empty());
        assert_eq!(total, 0);
        assert!(ChunkedAeadFile::read_range(&enc, &key, &sha_bytes, 1, 1).is_err());

        let written =
            ChunkedAeadFile::decrypt_to_file_streaming(&enc, &out, &key, &sha_bytes).unwrap();
        assert_eq!(written, 0);
        assert!(std::fs::read(&out).unwrap().is_empty());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn vault_key_seals_with_dpapi_redacts_debug_and_config_roundtrips() {
        let dir = test_temp_dir("key-cfg");
        let key_path = dir.join("accounts").join("u1_media.key");
        let k1 = VaultKey::load_or_create(&key_path).unwrap();
        let dbg = format!("{k1:?}");
        assert!(dbg.contains("REDACTED"));
        assert!(!dbg.contains(&encode_hex_lower(k1.as_bytes())));

        let k2 = VaultKey::load_or_create(&key_path).unwrap();
        assert_eq!(k1.as_bytes(), k2.as_bytes());

        let cfg_path = dir.join("media_config.json");
        assert_eq!(MediaVaultConfig::load_from_file(&cfg_path), MediaVaultConfig::default());

        let custom_cfg = MediaVaultConfig {
            custom_vault_dir: Some("  E:\\TezaMedia  ".into()),
            quota_mb: 2048,
            encrypt_at_rest: false,
            auto_cache_images: true,
            auto_cache_voice: false,
            auto_cache_video_files: true,
            auto_download_files: false,
            auto_download_max_mb: 50,
            auto_download_dir: Some("  D:\\TezaFiles  ".into()),
        };
        custom_cfg.save_to_file(&cfg_path).unwrap();
        let loaded = MediaVaultConfig::load_from_file(&cfg_path);
        assert_eq!(loaded.custom_vault_dir.as_deref(), Some("E:\\TezaMedia"));
        assert_eq!(loaded.quota_mb, 2048);
        assert!(!loaded.encrypt_at_rest);
        assert!(loaded.auto_cache_video_files);
        assert!(!loaded.auto_download_files);
        assert_eq!(loaded.auto_download_max_mb, 50);
        assert_eq!(loaded.auto_download_dir.as_deref(), Some("D:\\TezaFiles"));

        let legacy_path = dir.join("legacy_media_config.json");
        std::fs::write(
            &legacy_path,
            r#"{"quota_mb":4096,"encrypt_at_rest":true,"auto_cache_images":true,"auto_cache_voice":true,"auto_cache_video_files":false}"#,
        )
        .unwrap();
        let legacy_loaded = MediaVaultConfig::load_from_file(&legacy_path);
        assert!(legacy_loaded.auto_download_files);
        assert_eq!(legacy_loaded.auto_download_max_mb, DEFAULT_AUTO_DOWNLOAD_MAX_MB);
        assert_eq!(legacy_loaded.auto_download_dir, None);

        let tok = generate_protocol_token().unwrap();
        assert_eq!(tok.len(), 64);
        assert!(constant_time_eq(tok.as_bytes(), tok.as_bytes()));
        assert!(!constant_time_eq(tok.as_bytes(), b"wrong"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn media_vault_ingest_encrypted_and_plaintext_range_export_dedup_lru_and_clear() {
        let dir = test_temp_dir("vault-full");
        let custom_root = dir.join("external_drive");
        let paths = StoragePaths::from_dir(dir.join("appdata")).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("acc1"))).unwrap(),
        ));

        let cfg = MediaVaultConfig {
            custom_vault_dir: Some(custom_root.to_string_lossy().into_owned()),
            quota_mb: 1,
            encrypt_at_rest: true,
            ..Default::default()
        };
        let vault = MediaVault::open(&paths, Some("acc1"), cfg).unwrap();
        assert_eq!(vault.vault_dir(), custom_root.join("acc1"));

        let stale_tmp = vault.vault_dir().join("tmp").join("stale.part");
        std::fs::write(&stale_tmp, b"junk").unwrap();
        let vault = MediaVault::open(&paths, Some("acc1"), vault.config()).unwrap();
        assert!(!stale_tmp.exists());

        let video_bytes: Vec<u8> = (0..(400 * 1024)).map(|i| (i % 251) as u8).collect();
        let url_v = "https://video-stal-20.dlmd.me/demo.mp4";
        let obj1 = vault
            .ingest_bytes(
                &store,
                &video_bytes,
                "video",
                "video/mp4",
                Some(url_v),
                Some(("t1", "m1")),
                Some("demo.mp4"),
            )
            .await
            .unwrap();
        assert!(obj1.is_encrypted);
        assert_eq!(obj1.size_bytes, video_bytes.len() as u64);

        let obj1_dup = vault
            .ingest_bytes(
                &store,
                &video_bytes,
                "video",
                "video/mp4",
                Some("https://video-stal-20.dlmd.me/demo_copy.mp4"),
                Some(("t1", "m2")),
                Some("demo_copy.mp4"),
            )
            .await
            .unwrap();
        assert_eq!(obj1_dup.sha256, obj1.sha256);
        assert_eq!(obj1_dup.local_rel_path, obj1.local_rel_path);

        let slice = vault.read_range(&obj1, 65_500, 65_600).await.unwrap();
        assert_eq!(slice, &video_bytes[65_500..=65_600]);
        let exported = dir.join("exported_demo.mp4");
        let exp_len = vault.export_to_path(&obj1, &exported).await.unwrap();
        assert_eq!(exp_len, video_bytes.len() as u64);
        assert_eq!(std::fs::read(&exported).unwrap(), video_bytes);

        assert!(vault.resolve_blob_path("../secrets.key").is_err());
        assert!(vault.resolve_blob_path("blobs/../../escape").is_err());
        assert!(vault.resolve_blob_path("other/file.bin").is_err());

        let mut plain_cfg = vault.config();
        plain_cfg.encrypt_at_rest = false;
        vault.update_config(plain_cfg);

        let local_src = dir.join("doc.bin");
        let doc_bytes: Vec<u8> = (0..(450 * 1024)).map(|i| ((i * 7) % 253) as u8).collect();
        std::fs::write(&local_src, &doc_bytes).unwrap();
        let obj2 = vault
            .ingest_local_file(
                &store,
                &local_src,
                "file",
                "application/octet-stream",
                Some("https://file-stal-9.dlfl.vn/doc.bin"),
                Some(("t1", "m3")),
                Some("doc.bin"),
            )
            .await
            .unwrap();
        assert!(!obj2.is_encrypted);
        assert_eq!(
            vault.read_range(&obj2, 100, 299).await.unwrap(),
            &doc_bytes[100..=299]
        );
        let exported2 = dir.join("exported_doc.bin");
        vault.export_to_path(&obj2, &exported2).await.unwrap();
        assert_eq!(std::fs::read(&exported2).unwrap(), doc_bytes);

        {
            let guard = store.lock().await;
            guard.set_media_pin(&obj1.sha256, true).unwrap();
            guard
                .batch_touch_media_access(&[(obj2.sha256.clone(), 1_000)])
                .unwrap();
        }
        let third_bytes: Vec<u8> = (0..(400 * 1024)).map(|i| ((i * 13 + 3) % 251) as u8).collect();
        let obj3 = vault
            .ingest_bytes(
                &store,
                &third_bytes,
                "image",
                "image/png",
                Some("https://f10-zpc.zdn.vn/pic.png"),
                Some(("t1", "m4")),
                Some("pic.png"),
            )
            .await
            .unwrap();
        {
            let guard = store.lock().await;
            guard
                .batch_touch_media_access(&[(obj3.sha256.clone(), i64::MAX / 2)])
                .unwrap();
        }

        let freed = vault.run_lru_eviction(&store).await.unwrap();
        assert!(freed >= obj2.size_bytes, "expected obj2 evicted, freed={freed}");
        {
            let guard = store.lock().await;
            assert_eq!(
                guard.get_media_object(&obj1.sha256).unwrap().unwrap().local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
            assert_eq!(
                guard.get_media_object(&obj2.sha256).unwrap().unwrap().local_state,
                0
            );
            assert_eq!(
                guard.get_media_object(&obj3.sha256).unwrap().unwrap().local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
        }

        let stats_keep_pinned = vault.clear_cache(&store, false).await.unwrap();
        assert_eq!(stats_keep_pinned.object_count, 1);
        assert_eq!(stats_keep_pinned.pinned_count, 1);
        assert_eq!(stats_keep_pinned.total_bytes, obj1.size_bytes);

        let stats_all = vault.clear_cache(&store, true).await.unwrap();
        assert_eq!(stats_all.object_count, 0);
        assert_eq!(stats_all.total_bytes, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn lru_eviction_is_noop_when_quota_is_zero_unlimited() {
        let dir = test_temp_dir("unlimited");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(None)).unwrap(),
        ));
        let cfg = MediaVaultConfig {
            quota_mb: 0,
            ..Default::default()
        };
        let vault = MediaVault::open(&paths, None, cfg).unwrap();
        let data = vec![0xABu8; 128 * 1024];
        let obj = vault
            .ingest_bytes(&store, &data, "image", "image/jpeg", None, None, None)
            .await
            .unwrap();
        let freed = vault.run_lru_eviction(&store).await.unwrap();
        assert_eq!(freed, 0);
        let guard = store.lock().await;
        assert_eq!(
            guard.get_media_object(&obj.sha256).unwrap().unwrap().local_state,
            MEDIA_LOCAL_STATE_LOCAL
        );
        drop(guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn lru_eviction_excluding_preserves_oversized_blob_larger_than_quota() {
        let dir = test_temp_dir("oversized-lru");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_big"))).unwrap(),
        ));
        let cfg = MediaVaultConfig {
            quota_mb: 1,
            encrypt_at_rest: true,
            ..Default::default()
        };
        let vault = MediaVault::open(&paths, Some("u_big"), cfg).unwrap();

        let old_bytes: Vec<u8> = (0..(300 * 1024)).map(|i| (i % 211) as u8).collect();
        let old_obj = vault
            .ingest_bytes(
                &store,
                &old_bytes,
                "image",
                "image/jpeg",
                Some("https://f10-zpc.zdn.vn/old.jpg"),
                Some(("t1", "m_old")),
                Some("old.jpg"),
            )
            .await
            .unwrap();
        let old_disk_path = vault
            .resolve_blob_path(old_obj.local_rel_path.as_deref().unwrap())
            .unwrap();
        assert!(old_disk_path.exists());

        let big_bytes: Vec<u8> = (0..(1536 * 1024)).map(|i| ((i * 17 + 5) % 251) as u8).collect();
        let big_obj = vault
            .ingest_bytes(
                &store,
                &big_bytes,
                "video",
                "video/mp4",
                Some("https://video-stal-20.dlmd.me/huge.mp4"),
                Some(("t1", "m_big")),
                Some("huge.mp4"),
            )
            .await
            .unwrap();

        let freed = vault
            .run_lru_eviction_excluding(&store, Some(&big_obj.sha256))
            .await
            .unwrap();
        assert_eq!(freed, old_obj.size_bytes);
        assert!(!old_disk_path.exists());

        {
            let guard = store.lock().await;
            assert_eq!(
                guard
                    .get_media_object(&old_obj.sha256)
                    .unwrap()
                    .unwrap()
                    .local_state,
                0
            );
            assert_eq!(
                guard
                    .get_media_object(&big_obj.sha256)
                    .unwrap()
                    .unwrap()
                    .local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
        }

        let tail_start = big_bytes.len() - 1024;
        let tail = vault
            .read_range(&big_obj, tail_start as u64, (big_bytes.len() - 1) as u64)
            .await
            .unwrap();
        assert_eq!(tail, &big_bytes[tail_start..]);

        let out_path = dir.join("exported_huge.mp4");
        let exported = vault.export_to_path(&big_obj, &out_path).await.unwrap();
        assert_eq!(exported, big_bytes.len() as u64);
        assert_eq!(std::fs::read(&out_path).unwrap(), big_bytes);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cloud_reencrypt_and_rehydrate_roundtrip_and_tamper_rejection() {
        let dir = test_temp_dir("cloud-bridge");
        let paths_a = StoragePaths::from_dir(dir.join("device_a")).unwrap();
        let store_a = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths_a.history_db(Some("u1"))).unwrap(),
        ));
        let vault_a = MediaVault::open(
            &paths_a,
            Some("u1"),
            MediaVaultConfig {
                encrypt_at_rest: true,
                ..Default::default()
            },
        )
        .unwrap();

        let original: Vec<u8> = (0..(210 * 1024 + 37))
            .map(|i| ((i * 29 + 11) % 251) as u8)
            .collect();
        let obj_a = vault_a
            .ingest_bytes(
                &store_a,
                &original,
                "video",
                "video/mp4",
                Some("https://video-stal-20.dlmd.me/cloud.mp4"),
                Some(("t1", "m1")),
                Some("cloud.mp4"),
            )
            .await
            .unwrap();
        assert!(obj_a.is_encrypted);

        let cloud_key = [0x9Au8; 32];
        let cloud_tmp = vault_a.next_cloud_tmp_path("cloud-up", "enc");
        let enc_len = vault_a
            .prepare_cloud_encrypted_temp(&obj_a, &cloud_key, &cloud_tmp)
            .await
            .unwrap();
        assert_eq!(enc_len, std::fs::metadata(&cloud_tmp).unwrap().len());
        let cloud_enc_bytes = std::fs::read(&cloud_tmp).unwrap();
        assert_eq!(&cloud_enc_bytes[0..4], b"TZMB");
        let local_enc_bytes = std::fs::read(
            vault_a
                .resolve_blob_path(obj_a.local_rel_path.as_deref().unwrap())
                .unwrap(),
        )
        .unwrap();
        assert_ne!(cloud_enc_bytes, local_enc_bytes);

        let paths_b = StoragePaths::from_dir(dir.join("device_b")).unwrap();
        let store_b = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths_b.history_db(Some("u1"))).unwrap(),
        ));
        let vault_b = MediaVault::open(
            &paths_b,
            Some("u1"),
            MediaVaultConfig {
                encrypt_at_rest: true,
                ..Default::default()
            },
        )
        .unwrap();

        let wrong_key = [0x11u8; 32];
        assert!(vault_b
            .ingest_from_cloud_encrypted_temp(
                &store_b,
                &cloud_tmp,
                &wrong_key,
                &obj_a.sha256,
                "video",
                "video/mp4",
                None,
                Some(("t1", "m1", "primary")),
                Some("cloud.mp4"),
            )
            .await
            .is_err());

        let tampered_tmp = dir.join("tampered_cloud.enc");
        let mut tampered_bytes = cloud_enc_bytes.clone();
        tampered_bytes[ChunkedAeadFile::HEADER_LEN + 42] ^= 0x80;
        std::fs::write(&tampered_tmp, &tampered_bytes).unwrap();
        assert!(vault_b
            .ingest_from_cloud_encrypted_temp(
                &store_b,
                &tampered_tmp,
                &cloud_key,
                &obj_a.sha256,
                "video",
                "video/mp4",
                None,
                Some(("t1", "m1", "primary")),
                Some("cloud.mp4"),
            )
            .await
            .is_err());

        let obj_b = vault_b
            .ingest_from_cloud_encrypted_temp(
                &store_b,
                &cloud_tmp,
                &cloud_key,
                &obj_a.sha256,
                "video",
                "video/mp4",
                Some("https://video-stal-20.dlmd.me/cloud.mp4"),
                Some(("t1", "m1", "primary")),
                Some("cloud.mp4"),
            )
            .await
            .unwrap();
        assert_eq!(obj_b.sha256, obj_a.sha256);
        assert_eq!(obj_b.size_bytes, original.len() as u64);

        let exported_b = dir.join("rehydrated_b.mp4");
        vault_b.export_to_path(&obj_b, &exported_b).await.unwrap();
        assert_eq!(std::fs::read(&exported_b).unwrap(), original);

        let mut plain_cfg = vault_a.config();
        plain_cfg.encrypt_at_rest = false;
        vault_a.update_config(plain_cfg);
        let plain_payload = b"plaintext local file re-encrypted for google drive backup".to_vec();
        let obj_plain = vault_a
            .ingest_bytes(
                &store_a,
                &plain_payload,
                "file",
                "text/plain",
                None,
                Some(("t2", "m2")),
                Some("note.txt"),
            )
            .await
            .unwrap();
        assert!(!obj_plain.is_encrypted);

        let cloud_tmp_plain = vault_a.next_cloud_tmp_path("cloud-up-plain", "enc");
        vault_a
            .prepare_cloud_encrypted_temp(&obj_plain, &cloud_key, &cloud_tmp_plain)
            .await
            .unwrap();
        let obj_b_plain = vault_b
            .ingest_from_cloud_encrypted_temp(
                &store_b,
                &cloud_tmp_plain,
                &cloud_key,
                &obj_plain.sha256,
                "file",
                "text/plain",
                None,
                Some(("t2", "m2", "primary")),
                Some("note.txt"),
            )
            .await
            .unwrap();
        let exported_plain = dir.join("rehydrated_plain.txt");
        vault_b
            .export_to_path(&obj_b_plain, &exported_plain)
            .await
            .unwrap();
        assert_eq!(std::fs::read(&exported_plain).unwrap(), plain_payload);

        let leftovers: Vec<_> = std::fs::read_dir(vault_b.vault_dir().join("tmp"))
            .unwrap()
            .filter_map(Result::ok)
            .collect();
        assert!(leftovers.is_empty(), "leftover tmp files: {leftovers:?}");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sniff_mime_from_bytes_detects_images_video_audio_docs_and_never_svg() {
        assert_eq!(
            sniff_mime_from_bytes(&[0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]),
            Some("image/jpeg")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"),
            Some("image/png")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"RIFF\x24\x00\x00\x00WEBPVP8 "),
            Some("image/webp")
        );
        assert_eq!(sniff_mime_from_bytes(b"GIF89a\x01\x00"), Some("image/gif"));
        assert_eq!(
            sniff_mime_from_bytes(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00heic"),
            Some("image/heic")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"\x00\x00\x00\x1cftypmif1\x00\x00\x00\x00mif1avif"),
            Some("image/avif")
        );
        assert_eq!(
            sniff_mime_from_bytes(&[0xFF, 0x0A, 0x42, 0x1F, 0xA8, 0xA5]),
            Some("image/jxl")
        );
        assert_eq!(
            sniff_mime_from_bytes(&[
                0x00, 0x00, 0x00, 0x0C, 0x4A, 0x58, 0x4C, 0x20, 0x0D, 0x0A, 0x87, 0x0A
            ]),
            Some("image/jxl")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00"),
            Some("audio/mp4")
        );
        assert_eq!(
            sniff_mime_from_bytes(b"\x00\x00\x00\x14ftypqt  \x00\x00\x00\x00"),
            Some("video/quicktime")
        );
        assert_eq!(
            sniff_mime_from_bytes(&[0xFF, 0xF1, 0x50, 0x80, 0x02, 0x80, 0xFC]),
            Some("audio/aac")
        );
        assert_eq!(sniff_mime_from_bytes(b"#!AMR\n\x3c\x00"), Some("audio/amr"));
        assert_eq!(sniff_mime_from_bytes(b"%PDF-1.7\n"), Some("application/pdf"));

        let mut xlsx = b"PK\x03\x04\x14\x00\x00\x00\x00\x00".to_vec();
        xlsx.extend_from_slice(b"xl/workbook.xml");
        assert_eq!(
            sniff_mime_from_bytes(&xlsx),
            Some("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
        );

        let mut xlsm = xlsx.clone();
        xlsm.extend_from_slice(b"xl/vbaProject.bin");
        assert_eq!(
            sniff_mime_from_bytes(&xlsm),
            Some("application/vnd.ms-excel.sheet.macroenabled.12")
        );

        assert_eq!(
            sniff_mime_from_bytes(b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"),
            None
        );
        assert_eq!(mime_from_extension_safe("svg"), None);
    }

    #[tokio::test]
    async fn media_vault_upgrades_generic_mime_on_ingest_and_heals_legacy_cache_hit() {
        let dir = test_temp_dir("mime-heal");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_mime"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_mime"), MediaVaultConfig::default()).unwrap();

        let mut jpeg_bytes = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0];
        jpeg_bytes.extend_from_slice(&[0xAB; 512]);
        let url_img = "https://photo-stal-6.zdn.vn/a/extensionless_blob";
        let obj_img = vault
            .ingest_bytes(
                &store,
                &jpeg_bytes,
                "image",
                "application/octet-stream",
                Some(url_img),
                Some(("t1", "m_img")),
                None,
            )
            .await
            .unwrap();
        assert_eq!(obj_img.mime, "image/jpeg");

        let aac_path = dir.join("voice_raw");
        let mut aac_bytes = vec![0xFF, 0xF1, 0x50, 0x80, 0x02, 0x80, 0xFC];
        aac_bytes.extend_from_slice(&[0x11; 256]);
        std::fs::write(&aac_path, &aac_bytes).unwrap();
        let obj_aac = vault
            .ingest_local_file(
                &store,
                &aac_path,
                "audio",
                "",
                Some("https://voice-stal-1.dlmd.me/raw"),
                Some(("t1", "m_aac")),
                None,
            )
            .await
            .unwrap();
        assert_eq!(obj_aac.mime, "audio/aac");

        let mut webp_bytes = b"RIFF\x24\x00\x00\x00WEBPVP8 ".to_vec();
        webp_bytes.extend_from_slice(&[0x22; 256]);
        let url_webp = "https://f10-zpc.zdn.vn/legacy_blob";
        let obj_webp = vault
            .ingest_bytes(
                &store,
                &webp_bytes,
                "image",
                "application/octet-stream",
                Some(url_webp),
                Some(("t1", "m_webp")),
                None,
            )
            .await
            .unwrap();
        assert_eq!(obj_webp.mime, "image/webp");

        {
            let guard = store.lock().await;
            guard
                .update_media_object_mime(&obj_webp.sha256, "application/octet-stream")
                .unwrap();
        }
        // Re-open vault to simulate reading a legacy DB row after restart (cold memory cache).
        let vault_reopened =
            MediaVault::open(&paths, Some("u_mime"), MediaVaultConfig::default()).unwrap();
        let url_hash = MediaVault::sha256_url(url_webp);
        let healed = vault_reopened
            .try_hit_cache(&store, &url_hash, "image", Some(("t1", "m_webp")))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(healed.mime, "image/webp");

        let persisted = {
            let guard = store.lock().await;
            guard.get_media_object(&obj_webp.sha256).unwrap().unwrap()
        };
        assert_eq!(persisted.mime, "image/webp");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn try_hit_cache_skips_redundant_link_updates_and_preserves_cdn_status() {
        let dir = test_temp_dir("cache-hit-idempotent");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_cache"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_cache"), MediaVaultConfig::default()).unwrap();

        let url = "https://f10-zpc.zdn.vn/cached_photo.jpg";
        let url_hash = MediaVault::sha256_url(url);
        let payload = b"\xFF\xD8\xFF\xE0\x00\x10JFIF\x00cached image payload".to_vec();
        let obj = vault
            .ingest_bytes(
                &store,
                &payload,
                "image",
                "image/jpeg",
                Some(url),
                Some(("t1", "m1")),
                Some("cached.jpg"),
            )
            .await
            .unwrap();

        let initial_updated_ts = {
            let guard = store.lock().await;
            guard
                .mark_media_cdn_status(&url_hash, MEDIA_CDN_STATUS_EXPIRED)
                .unwrap();
            guard
                .get_message_media_record("t1", "m1", "primary")
                .unwrap()
                .unwrap()
                .updated_ts
        };

        for _ in 0..3 {
            let hit = vault
                .try_hit_cache(&store, &url_hash, "image", Some(("t1", "m1")))
                .await
                .unwrap()
                .unwrap();
            assert_eq!(hit.sha256, obj.sha256);
        }
        {
            let guard = store.lock().await;
            let rec = guard
                .get_message_media_record("t1", "m1", "primary")
                .unwrap()
                .unwrap();
            assert_eq!(rec.updated_ts, initial_updated_ts);
            assert_eq!(rec.cdn_status, MEDIA_CDN_STATUS_EXPIRED);
        }

        let hit2 = vault
            .try_hit_cache(&store, &url_hash, "image", Some(("t1", "m2")))
            .await
            .unwrap()
            .unwrap();
        assert_eq!(hit2.sha256, obj.sha256);
        {
            let guard = store.lock().await;
            let rec2 = guard
                .get_message_media_record("t1", "m2", "primary")
                .unwrap()
                .unwrap();
            assert_eq!(rec2.sha256.as_deref(), Some(obj.sha256.as_str()));
            assert_eq!(rec2.cdn_status, MEDIA_CDN_STATUS_UNKNOWN);
            assert!(rec2.updated_ts > initial_updated_ts);
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn cloud_rehydrate_preserves_expired_cdn_and_variant_and_corrupt_local_blob_unblocks() {
        let dir = test_temp_dir("rehydrate-variant-corrupt");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_reh"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_reh"), MediaVaultConfig::default()).unwrap();

        let payload = b"gallery image payload for variant and expired cdn test".to_vec();
        let (sha_hex, sha_bytes) = sha256_of(&payload);
        let cloud_key = [0x77u8; 32];
        let enc_tmp = vault.next_cloud_tmp_path("gdrive-dl", "tzmb");
        ChunkedAeadFile::encrypt_bytes_to_file(&payload, &enc_tmp, &cloud_key, &sha_bytes).unwrap();

        let expired_url = "https://f10-zpc.zdn.vn/expired_gallery_item.jpg";
        let url_hash = MediaVault::sha256_url(expired_url);
        {
            let guard = store.lock().await;
            guard
                .link_message_media(&MessageMediaRecord {
                    thread_id: "t1".into(),
                    msg_id: "m_gal".into(),
                    variant: "gallery_2".into(),
                    url_hash: url_hash.clone(),
                    sha256: Some(sha_hex.clone()),
                    original_name: Some("gal2.jpg".into()),
                    saved_user_path: None,
                    cdn_status: MEDIA_CDN_STATUS_EXPIRED,
                    updated_ts: 123_456,
                })
                .unwrap();
        }

        let obj = vault
            .ingest_from_cloud_encrypted_temp(
                &store,
                &enc_tmp,
                &cloud_key,
                &sha_hex,
                "image",
                "image/jpeg",
                Some(expired_url),
                Some(("t1", "m_gal", "gallery_2")),
                Some("gal2.jpg"),
            )
            .await
            .unwrap();
        assert_eq!(obj.sha256, sha_hex);

        {
            let guard = store.lock().await;
            let rec_gal = guard
                .get_message_media_record("t1", "m_gal", "gallery_2")
                .unwrap()
                .unwrap();
            assert_eq!(rec_gal.cdn_status, MEDIA_CDN_STATUS_EXPIRED);
            assert_eq!(rec_gal.updated_ts, 123_456);
            assert!(guard
                .get_message_media_record("t1", "m_gal", "primary")
                .unwrap()
                .is_none());
        }

        let local_blob_path = vault
            .resolve_blob_path(obj.local_rel_path.as_deref().unwrap())
            .unwrap();
        assert!(local_blob_path.exists());
        let mut raw = std::fs::read(&local_blob_path).unwrap();
        let last = raw.len() - 1;
        raw[last] ^= 0xFF;
        std::fs::write(&local_blob_path, &raw).unwrap();

        let out_tmp = vault.next_cloud_tmp_path("gdrive-up", "tzmb");
        let prep_res = vault
            .prepare_cloud_encrypted_temp(&obj, &cloud_key, &out_tmp)
            .await;
        assert!(prep_res.is_err());
        assert!(
            !local_blob_path.exists(),
            "corrupted local encrypted blob should be unlinked to avoid head-of-line blocking"
        );
        assert!(!out_tmp.exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn clear_cache_preserves_active_transfer_tmp_files() {
        let dir = test_temp_dir("clear-cache-tmp-safe");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_tmp"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_tmp"), MediaVaultConfig::default()).unwrap();

        let active_up = vault.next_cloud_tmp_path("gdrive-up", "tzmb");
        let active_dl = vault.next_cloud_tmp_path("gdrive-dl", "tzmb");
        let active_part = vault.next_tmp_path("dl", "part");
        let active_rehydrate = vault.next_tmp_path("cloud-rehydrate", "bin");
        let stale_other = vault.vault_dir().join("tmp").join("orphan-scratch.txt");
        for p in [
            &active_up,
            &active_dl,
            &active_part,
            &active_rehydrate,
            &stale_other,
        ] {
            std::fs::write(p, b"in-flight").unwrap();
        }

        let _ = vault.clear_cache(&store, true).await.unwrap();

        assert!(active_up.exists(), "active gdrive-up temp file must survive clear_cache");
        assert!(active_dl.exists(), "active gdrive-dl temp file must survive clear_cache");
        assert!(active_part.exists(), "active dl-*.part temp file must survive clear_cache");
        assert!(
            active_rehydrate.exists(),
            "active cloud-rehydrate temp file must survive clear_cache"
        );
        assert!(
            !stale_other.exists(),
            "non-transfer scratch file should still be removed by clear_cache"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn file_bitmask_and_checkpoint_roundtrip_and_crash_reconciliation() {
        let chunk = 64 * 1024u64;
        let total = 210 * 1024u64;
        let mut bm = FileBitmask::new(total, chunk);
        assert_eq!(bm.total_parts(), 4);
        assert_eq!(bm.completed_parts(), 0);
        assert_eq!(bm.next_missing_part(), Some(0));
        assert_eq!(FileBitmask::part_byte_bounds(0, total, chunk), Some((0, 65535)));
        assert_eq!(
            FileBitmask::part_byte_bounds(3, total, chunk),
            Some((196608, 215039))
        );
        assert_eq!(FileBitmask::part_byte_bounds(4, total, chunk), None);

        bm.set(0);
        bm.set(1);
        bm.set(2);
        assert_eq!(bm.completed_parts(), 3);
        assert_eq!(bm.completed_bytes(total, chunk), 192 * 1024);
        assert_eq!(bm.next_missing_part(), Some(3));
        assert!(!bm.is_complete());

        let hex = bm.to_hex();
        let mut decoded = FileBitmask::from_hex(4, &hex).unwrap();
        assert_eq!(decoded, bm);

        decoded.reconcile_with_file_len(140 * 1024, total, chunk);
        assert!(decoded.is_set(0));
        assert!(decoded.is_set(1));
        assert!(!decoded.is_set(2));
        assert_eq!(decoded.next_missing_part(), Some(2));
        assert_eq!(decoded.completed_bytes(total, chunk), 128 * 1024);

        let dir = test_temp_dir("bitmask-cp");
        let meta_path = dir.join("sample.part.meta");
        let cp = PartDownloadCheckpoint {
            version: PART_CHECKPOINT_VERSION,
            url_hash: "abcdef0123456789".into(),
            total_size: total,
            chunk_size: chunk,
            etag: Some("\"etag-v1\"".into()),
            last_modified: None,
            mime: "video/mp4".into(),
            file_name: Some("clip.mp4".into()),
            bitmask_hex: decoded.to_hex(),
            updated_ts: 1_700_000_000_000,
        };
        cp.save_atomic(&meta_path).unwrap();
        let (loaded_cp, loaded_bm) =
            PartDownloadCheckpoint::load(&meta_path, "abcdef0123456789").unwrap();
        assert_eq!(loaded_cp, cp);
        assert_eq!(loaded_bm, decoded);
        assert_eq!(loaded_cp.validator_header(), Some("\"etag-v1\""));
        assert!(PartDownloadCheckpoint::load(&meta_path, "wrong-hash").is_none());

        assert_eq!(
            parse_content_range_header("bytes 131072-196607/215040"),
            Some((131072, 196607, 215040))
        );
        assert_eq!(parse_content_range_header("bytes 215040-215040/215040"), None);
        assert_eq!(parse_content_range_header("items 0-10/100"), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumable_download_recovers_midstream_drop_and_across_restart_via_range_checkpoints() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt as _};
        use tokio::net::TcpListener;

        let dir = test_temp_dir("resumable-range-e2e");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_resume"))).unwrap(),
        ));
        let vault =
            MediaVault::open(&paths, Some("u_resume"), MediaVaultConfig::default()).unwrap();

        let total_len = 210 * 1024usize;
        let chunk_len = 64 * 1024u64;
        let payload: Arc<Vec<u8>> = Arc::new(
            (0..total_len)
                .map(|i| ((i.wrapping_mul(31) ^ (i >> 7)) & 0xff) as u8)
                .collect(),
        );
        let expected_sha = encode_hex_lower(&Sha256::digest(&*payload));

        let payload_v2: Arc<Vec<u8>> = Arc::new(
            (0..total_len)
                .map(|i| ((i.wrapping_mul(73).wrapping_add(19)) & 0xff) as u8)
                .collect(),
        );
        let expected_sha_v2 = encode_hex_lower(&Sha256::digest(&*payload_v2));

        type RecordedRangeReq = (Option<String>, Option<String>);
        let recorded_ranges: Arc<StdMutex<Vec<RecordedRangeReq>>> =
            Arc::new(StdMutex::new(Vec::new()));
        let server_mode = Arc::new(std::sync::atomic::AtomicU8::new(0));

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let p1 = payload.clone();
        let p2 = payload_v2.clone();
        let rec = recorded_ranges.clone();
        let mode = server_mode.clone();

        let server_task = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let p1 = p1.clone();
                let p2 = p2.clone();
                let rec = rec.clone();
                let mode = mode.clone();
                tokio::spawn(async move {
                    let mut req_buf = vec![0u8; 4096];
                    let n = sock.read(&mut req_buf).await.unwrap_or(0);
                    if n == 0 {
                        return;
                    }
                    let req_str = String::from_utf8_lossy(&req_buf[..n]);
                    let mut range_hdr = None;
                    let mut if_range_hdr = None;
                    for line in req_str.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("range") {
                                range_hdr = Some(v.trim().to_string());
                            } else if k.eq_ignore_ascii_case("if-range") {
                                if_range_hdr = Some(v.trim().to_string());
                            }
                        }
                    }
                    rec.lock()
                        .unwrap()
                        .push((range_hdr.clone(), if_range_hdr.clone()));

                    let cur_mode = mode.load(Ordering::SeqCst);
                    if cur_mode == 0 {
                        if range_hdr.is_none() {
                            let hdr = format!(
                                "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nETag: \"v1-etag\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                                p1.len()
                            );
                            let _ = sock.write_all(hdr.as_bytes()).await;
                            let _ = sock.write_all(&p1[..140 * 1024]).await;
                            let _ = sock.shutdown().await;
                        } else {
                            let _ = sock.shutdown().await;
                        }
                        return;
                    }

                    if cur_mode == 2 {
                        let hdr = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nETag: \"v2-etag\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            p2.len()
                        );
                        let _ = sock.write_all(hdr.as_bytes()).await;
                        let _ = sock.write_all(&p2).await;
                        let _ = sock.shutdown().await;
                        return;
                    }

                    if let Some(rh) = range_hdr {
                        let range_spec = rh.trim().strip_prefix("bytes=").unwrap();
                        let (s_str, e_str) = range_spec.split_once('-').unwrap();
                        let start: usize = s_str.parse().unwrap();
                        let end: usize = e_str.parse().unwrap();
                        let slice = &p1[start..=end];
                        let hdr = format!(
                            "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nAccept-Ranges: bytes\r\nETag: \"v1-etag\"\r\nContent-Range: bytes {start}-{end}/{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                            p1.len(),
                            slice.len()
                        );
                        let _ = sock.write_all(hdr.as_bytes()).await;
                        let _ = sock.write_all(slice).await;
                        let _ = sock.shutdown().await;
                    }
                });
            }
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/video.mp4");
        let url_hash = MediaVault::sha256_url(&url);
        let (part_path, meta_path) = vault.partial_paths(&url_hash);
        let opts = ResumableDownloadOptions {
            threshold_bytes: 128 * 1024,
            chunk_bytes: chunk_len,
            max_chunk_retries: 0,
            retry_base_delay_ms: 1,
            max_bytes: None,
        };
        let relay = RelayConfig::default();

        let c1 = client.clone();
        let u1 = url.clone();
        let err = download_resumable_with_fetcher(
            &url_hash,
            &part_path,
            &meta_path,
            &relay,
            opts,
            move |range, if_range| {
                let c = c1.clone();
                let u = u1.clone();
                async move {
                    let mut req = c.get(&u);
                    if let Some((s, Some(e))) = range {
                        req = req.header(reqwest::header::RANGE, format!("bytes={s}-{e}"));
                    }
                    if let Some(ir) = if_range {
                        req = req.header(reqwest::header::IF_RANGE, ir);
                    }
                    Ok(req.send().await?)
                }
            },
            |_, _| {},
        )
        .await;
        assert!(err.is_err(), "Run 1 should fail when network stays down");
        assert!(part_path.exists(), ".part file must be preserved for resume");
        assert!(meta_path.exists(), ".part.meta checkpoint must be preserved");
        let (saved_cp, saved_bm) = PartDownloadCheckpoint::load(&meta_path, &url_hash).unwrap();
        assert_eq!(saved_cp.total_size, total_len as u64);
        assert!(saved_bm.is_set(0) && saved_bm.is_set(1));
        assert!(!saved_bm.is_set(2) && !saved_bm.is_set(3));

        drop(vault);
        let vault_restarted =
            MediaVault::open(&paths, Some("u_resume"), MediaVaultConfig::default()).unwrap();
        assert!(
            part_path.exists() && meta_path.exists(),
            "recent partial checkpoint must survive MediaVault::open() across restarts"
        );

        recorded_ranges.lock().unwrap().clear();
        server_mode.store(1, Ordering::SeqCst);
        let mut progress_points: Vec<(u64, Option<u64>)> = Vec::new();
        let c2 = client.clone();
        let u2 = url.clone();
        let meta = download_resumable_with_fetcher(
            &url_hash,
            &part_path,
            &meta_path,
            &relay,
            opts,
            move |range, if_range| {
                let c = c2.clone();
                let u = u2.clone();
                async move {
                    let mut req = c.get(&u);
                    if let Some((s, Some(e))) = range {
                        req = req.header(reqwest::header::RANGE, format!("bytes={s}-{e}"));
                    }
                    if let Some(ir) = if_range {
                        req = req.header(reqwest::header::IF_RANGE, ir);
                    }
                    Ok(req.send().await?)
                }
            },
            |done, total| progress_points.push((done, total)),
        )
        .await
        .unwrap();

        assert_eq!(meta.size_bytes, total_len as u64);
        assert_eq!(meta.sha256_hex, expected_sha);
        assert!(!meta_path.exists(), "meta checkpoint must be removed on completion");
        assert_eq!(progress_points[0], (128 * 1024, Some(total_len as u64)));

        let reqs = recorded_ranges.lock().unwrap().clone();
        assert_eq!(
            reqs,
            vec![
                (
                    Some("bytes=131072-196607".to_string()),
                    Some("\"v1-etag\"".to_string())
                ),
                (
                    Some("bytes=196608-215039".to_string()),
                    Some("\"v1-etag\"".to_string())
                ),
            ]
        );

        let sha_bytes = decode_sha256_hex(&meta.sha256_hex).unwrap();
        let obj = vault_restarted
            .ingest_file_with_precomputed_hash(
                &store,
                &part_path,
                meta.sha256_hex,
                sha_bytes,
                meta.size_bytes,
                "video",
                &meta.mime,
                Some(&url),
                None,
                Some("video.mp4"),
                MEDIA_CDN_STATUS_OK,
                false,
            )
            .await
            .unwrap();
        let decrypted = vault_restarted
            .read_range(&obj, 0, (total_len - 1) as u64)
            .await
            .unwrap();
        assert_eq!(decrypted, *payload);
        let _ = std::fs::remove_file(&part_path);

        let mut stale_bm = FileBitmask::new(total_len as u64, chunk_len);
        stale_bm.set(0);
        std::fs::write(&part_path, &payload[..chunk_len as usize]).unwrap();
        let stale_cp = PartDownloadCheckpoint {
            version: PART_CHECKPOINT_VERSION,
            url_hash: url_hash.clone(),
            total_size: total_len as u64,
            chunk_size: chunk_len,
            etag: Some("\"v1-etag\"".into()),
            last_modified: None,
            mime: "video/mp4".into(),
            file_name: Some("video.mp4".into()),
            bitmask_hex: stale_bm.to_hex(),
            updated_ts: chrono::Utc::now().timestamp_millis(),
        };
        stale_cp.save_atomic(&meta_path).unwrap();
        server_mode.store(2, Ordering::SeqCst);

        let c3 = client.clone();
        let u3 = url.clone();
        let meta_v2 = download_resumable_with_fetcher(
            &url_hash,
            &part_path,
            &meta_path,
            &relay,
            opts,
            move |range, if_range| {
                let c = c3.clone();
                let u = u3.clone();
                async move {
                    let mut req = c.get(&u);
                    if let Some((s, Some(e))) = range {
                        req = req.header(reqwest::header::RANGE, format!("bytes={s}-{e}"));
                    }
                    if let Some(ir) = if_range {
                        req = req.header(reqwest::header::IF_RANGE, ir);
                    }
                    Ok(req.send().await?)
                }
            },
            |_, _| {},
        )
        .await
        .unwrap();
        assert_eq!(meta_v2.sha256_hex, expected_sha_v2);
        assert_eq!(meta_v2.size_bytes, total_len as u64);
        assert!(!meta_path.exists());

        server_task.abort();
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn try_hit_cache_self_heals_poisoned_zero_byte_image_blob() {
        let dir = test_temp_dir("poison-zero-byte");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_poison"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_poison"), MediaVaultConfig::default()).unwrap();

        let url = "https://photo-stal-10.zdn.vn/poisoned-image.jpg";
        let poisoned = vault
            .ingest_bytes(&store, &[], "image", "image/jpeg", Some(url), Some(("t1", "m1")), Some("image.jpg"))
            .await
            .unwrap();
        assert_eq!(poisoned.size_bytes, 0);

        let url_hash = MediaVault::sha256_url(url);
        let hit = vault
            .try_hit_cache(&store, &url_hash, "image", Some(("t1", "m1")))
            .await
            .unwrap();
        assert!(hit.is_none(), "0-byte cached image must not be returned as cache hit");

        let guard = store.lock().await;
        assert!(
            guard.lookup_media_by_url_hash(&url_hash).unwrap().is_none(),
            "poisoned URL mapping must be evicted from SQLite"
        );
        drop(guard);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn relinked_media_supports_msg_ref_cache_fallback_thumb_alias_and_lru_protection() {
        let dir = test_temp_dir("relink-fallback-lru");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_relink"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_relink"), MediaVaultConfig::default()).unwrap();

        let mut fake_jpeg = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0, 1, 1, 0, 0, 1];
        fake_jpeg.extend_from_slice(&[0x42u8; 128]);
        let mut fake_mp4 = b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x01".to_vec();
        fake_mp4.extend_from_slice(&[0x11u8; 256]);
        let mut fake_thumb = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0, 1, 1, 0, 0, 1];
        fake_thumb.extend_from_slice(&[0x55u8; 96]);

        let photo_url = "https://f61-zpg-r.zdn.vn/pic/old_photo.jpg";
        let photo_thumb_url = "https://f61-zpg-r.zdn.vn/thumb/old_photo_thumb.jpg";
        let photo_obj = vault
            .ingest_relinked_bytes(
                &store,
                &fake_jpeg,
                "photo",
                "image/jpeg",
                Some(photo_url),
                Some(("t1", "m_photo")),
                Some("old_photo.jpg"),
                true,
                Some(photo_thumb_url),
            )
            .await
            .unwrap();

        let thumb_hit = vault
            .try_hit_cache(
                &store,
                &MediaVault::sha256_url(photo_thumb_url),
                "image",
                Some(("t1", "m_photo")),
            )
            .await
            .unwrap()
            .expect("thumb alias should hit");
        assert_eq!(thumb_hit.sha256, photo_obj.sha256);

        let mutated_url_hash = MediaVault::sha256_url("https://f61-zpg-r.zdn.vn/pic/old_photo.jpg?v=2");
        let msg_fallback_hit = vault
            .try_hit_cache(&store, &mutated_url_hash, "image", Some(("t1", "m_photo")))
            .await
            .unwrap()
            .expect("msg_ref fallback should hit local photo");
        assert_eq!(msg_fallback_hit.sha256, photo_obj.sha256);

        let vid_url = "https://f61-zpg-r.zdn.vn/video/old_clip.mp4";
        let vid_thumb_url = "https://f61-zpg-r.zdn.vn/thumb/old_clip.jpg";
        let vid_obj = vault
            .ingest_relinked_bytes(
                &store,
                &fake_mp4,
                "video",
                "video/mp4",
                Some(vid_url),
                Some(("t1", "m_vid")),
                Some("old_clip.mp4"),
                true,
                None,
            )
            .await
            .unwrap();
        let vid_thumb_obj = vault
            .ingest_relinked_bytes(
                &store,
                &fake_thumb,
                "thumb",
                "image/jpeg",
                Some(vid_thumb_url),
                Some(("t1", "m_vid")),
                None,
                true,
                None,
            )
            .await
            .unwrap();

        let alt_poster_hash = MediaVault::sha256_url("https://f61-zpg-r.zdn.vn/thumb/other_poster.jpg");
        let poster_hit = vault
            .try_hit_cache(&store, &alt_poster_hash, "image", Some(("t1", "m_vid")))
            .await
            .unwrap()
            .expect("image lookup on video message should fall back to video thumb");
        assert_eq!(poster_hit.sha256, vid_thumb_obj.sha256);

        let vid_still_there = vault
            .try_hit_cache(
                &store,
                &MediaVault::sha256_url(vid_url),
                "video",
                Some(("t1", "m_vid")),
            )
            .await
            .unwrap()
            .expect("primary video blob must remain intact");
        assert_eq!(vid_still_there.sha256, vid_obj.sha256);

        let fresh_url = "https://f61-zpg-r.zdn.vn/pic/fresh_photo.jpg";
        let mut fresh_jpeg = fake_jpeg.clone();
        fresh_jpeg.push(0x99);
        let fresh_obj = vault
            .ingest_bytes(
                &store,
                &fresh_jpeg,
                "photo",
                "image/jpeg",
                Some(fresh_url),
                Some(("t1", "m_fresh")),
                Some("fresh_photo.jpg"),
            )
            .await
            .unwrap();

        let guard = store.lock().await;
        let lru_cands = guard.select_lru_eviction_candidates(10).unwrap();
        let lru_shas: Vec<&str> = lru_cands.iter().map(|c| c.sha256.as_str()).collect();
        assert!(
            lru_shas.contains(&fresh_obj.sha256.as_str()),
            "fresh CDN-backed blob should remain eligible for automatic LRU eviction"
        );
        assert!(
            !lru_shas.contains(&photo_obj.sha256.as_str()),
            "expired-CDN relinked photo without cloud backup must be protected from automatic LRU"
        );
        assert!(
            !lru_shas.contains(&vid_obj.sha256.as_str()),
            "expired-CDN relinked video without cloud backup must be protected from automatic LRU"
        );
        let manual_blobs = guard.list_unpinned_local_blobs(false).unwrap();
        let manual_shas: Vec<&str> = manual_blobs.iter().map(|(s, _)| s.as_str()).collect();
        assert!(manual_shas.contains(&photo_obj.sha256.as_str()));
        drop(guard);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn sticker_asset_urls_bypass_msg_ref_fallback_and_never_collide_with_primary_thumb() {
        assert!(MediaVault::is_sticker_asset_url(
            "https://zalo-api.zadn.vn/api/emoticon/sprite?eid=50501"
        ));
        assert!(MediaVault::is_sticker_asset_url(
            "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=50501&size=130"
        ));
        assert!(MediaVault::is_sticker_asset_url(
            "https://stk.zdn.vn/sprite_987654321.png"
        ));
        assert!(MediaVault::is_sticker_asset_url(
            "https://zalo-api.zadn.vn/s/55001_sprite.webp"
        ));
        assert!(!MediaVault::is_sticker_asset_url(
            "https://f61-zpg-r.zdn.vn/pic/old_photo.jpg?v=2"
        ));
        assert!(!MediaVault::is_sticker_asset_url(
            "https://f61-zpg-r.zdn.vn/video/old_clip.mp4"
        ));

        let dir = test_temp_dir("sticker-sprite-no-collision");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_stk"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_stk"), MediaVaultConfig::default()).unwrap();

        let static_thumb_url = "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=50501&size=130";
        let sprite_url = "https://zalo-api.zadn.vn/api/emoticon/sprite?eid=50501";
        let mut fake_png = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        fake_png.extend_from_slice(&[0x55u8; 128]);

        let _thumb_obj = vault
            .ingest_bytes(
                &store,
                &fake_png,
                "image",
                "image/png",
                Some(static_thumb_url),
                Some(("t1", "m_stk")),
                Some("sticker_1_50501.png"),
            )
            .await
            .unwrap();

        let effective = MediaVault::effective_msg_ref_for_url(sprite_url, Some(("t1", "m_stk")));
        assert!(effective.is_none());
        let sprite_hit = vault
            .try_hit_cache(
                &store,
                &MediaVault::sha256_url(sprite_url),
                "image",
                effective,
            )
            .await
            .unwrap();
        assert!(
            sprite_hit.is_none(),
            "uncached sticker sprite URL must not fall back to the message's static thumbnail"
        );

        let photo_url = "https://f61-zpg-r.zdn.vn/pic/rotated_photo.jpg?v=2";
        assert_eq!(
            MediaVault::effective_msg_ref_for_url(photo_url, Some(("t1", "m_photo"))),
            Some(("t1", "m_photo"))
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn live_photo_thumb_cache_does_not_downgrade_hd_image_lookup_while_video_poster_still_hits_thumb() {
        let dir = test_temp_dir("photo-hd-no-thumb-downgrade");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_hd_guard"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("u_hd_guard"), MediaVaultConfig::default()).unwrap();

        let mut fake_thumb = vec![0xFFu8, 0xD8, 0xFF, 0xE0, 0x00, 0x10, b'J', b'F', b'I', b'F', 0, 1, 1, 0, 0, 1];
        fake_thumb.extend_from_slice(&[0x33u8; 96]);
        let mut fake_mp4 = b"\x00\x00\x00\x1cftypmp42\x00\x00\x00\x01".to_vec();
        fake_mp4.extend_from_slice(&[0x22u8; 256]);

        let live_thumb_url = "https://f61-zpg-r.zdn.vn/thumb/live_photo_thumb.jpg";
        let live_hd_url = "https://f61-zpg-r.zdn.vn/pic/live_photo_hd.jpg";
        let live_thumb_obj = vault
            .ingest_bytes(
                &store,
                &fake_thumb,
                "thumb",
                "image/jpeg",
                Some(live_thumb_url),
                Some(("t1", "m_live_photo")),
                None,
            )
            .await
            .unwrap();

        let hd_hash = MediaVault::sha256_url(live_hd_url);
        let pre_cdn_hit = vault
            .try_hit_cache(&store, &hd_hash, "image", Some(("t1", "m_live_photo")))
            .await
            .unwrap();
        assert!(
            pre_cdn_hit.is_none(),
            "live photo HD lookup must not prematurely hit cached thumb before trying CDN"
        );

        let post_cdn_fallback = vault
            .try_hit_cache_inner(None, &store, &hd_hash, "image", Some(("t1", "m_live_photo")), true)
            .await
            .unwrap()
            .expect("post-CDN fallback should return cached thumb when HD CDN fails");
        assert_eq!(post_cdn_fallback.sha256, live_thumb_obj.sha256);

        let expired_thumb_url = "https://f61-zpg-r.zdn.vn/thumb/expired_only_thumb.jpg";
        let expired_hd_url = "https://f61-zpg-r.zdn.vn/pic/expired_only_hd.jpg";
        let expired_thumb_obj = vault
            .ingest_relinked_bytes(
                &store,
                &fake_thumb,
                "thumb",
                "image/jpeg",
                Some(expired_thumb_url),
                Some(("t1", "m_expired_thumb")),
                None,
                true,
                None,
            )
            .await
            .unwrap();
        let expired_hit = vault
            .try_hit_cache(
                &store,
                &MediaVault::sha256_url(expired_hd_url),
                "image",
                Some(("t1", "m_expired_thumb")),
            )
            .await
            .unwrap()
            .expect("expired relinked thumb should satisfy pre-CDN lookup");
        assert_eq!(expired_hit.sha256, expired_thumb_obj.sha256);

        let live_vid_url = "https://f61-zpg-r.zdn.vn/video/live_clip.mp4";
        let live_vid_thumb_url = "https://f61-zpg-r.zdn.vn/thumb/live_clip_poster.jpg";
        let _vid_obj = vault
            .ingest_bytes(
                &store,
                &fake_mp4,
                "video",
                "video/mp4",
                Some(live_vid_url),
                Some(("t1", "m_live_vid")),
                Some("live_clip.mp4"),
            )
            .await
            .unwrap();
        let vid_thumb_obj = vault
            .ingest_bytes(
                &store,
                &fake_thumb,
                "thumb",
                "image/jpeg",
                Some(live_vid_thumb_url),
                Some(("t1", "m_live_vid")),
                None,
            )
            .await
            .unwrap();
        let rotated_poster_hash =
            MediaVault::sha256_url("https://f61-zpg-r.zdn.vn/thumb/live_clip_poster.jpg?v=2");
        let poster_hit = vault
            .try_hit_cache(&store, &rotated_poster_hash, "image", Some(("t1", "m_live_vid")))
            .await
            .unwrap()
            .expect("video message poster lookup should still hit cached thumb");
        assert_eq!(poster_hit.sha256, vid_thumb_obj.sha256);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn lru_eviction_excludes_protected_relinked_history_from_quota() {
        let dir = test_temp_dir("lru_protected_history");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(AsyncMutex::new(
            MessageStore::open(&paths.history_db(Some("u_quota"))).unwrap(),
        ));
        let vault = MediaVault::open(
            &paths,
            Some("u_quota"),
            MediaVaultConfig {
                quota_mb: 1,
                ..MediaVaultConfig::default()
            },
        )
        .unwrap();

        let mut hist_a = vec![0xAAu8; 700 * 1024];
        hist_a[0] = 0x11;
        let mut hist_b = vec![0xBBu8; 700 * 1024];
        hist_b[0] = 0x22;
        let obj_hist_a = vault
            .ingest_relinked_bytes(
                &store,
                &hist_a,
                "image",
                "image/jpeg",
                Some("https://f61-zpg-r.zdn.vn/pic/hist_a.jpg"),
                Some(("t1", "m_hist_a")),
                None,
                true,
                None,
            )
            .await
            .unwrap();
        let obj_hist_b = vault
            .ingest_relinked_bytes(
                &store,
                &hist_b,
                "image",
                "image/jpeg",
                Some("https://f61-zpg-r.zdn.vn/pic/hist_b.jpg"),
                Some(("t1", "m_hist_b")),
                None,
                true,
                None,
            )
            .await
            .unwrap();

        let live_1 = vec![0x33u8; 400 * 1024];
        let obj_live_1 = vault
            .ingest_bytes(
                &store,
                &live_1,
                "image",
                "image/jpeg",
                Some("https://f63-zpg-r.zdn.vn/pic/live_1.jpg"),
                Some(("t1", "m_live_1")),
                None,
            )
            .await
            .unwrap();

        let stats = {
            let guard = store.lock().await;
            guard.compute_media_stats().unwrap()
        };
        assert_eq!(stats.total_bytes, (1400 + 400) * 1024);
        assert_eq!(stats.protected_history_bytes, 1400 * 1024);
        assert_eq!(stats.evictable_bytes, 400 * 1024);

        let freed = vault.run_lru_eviction(&store).await.unwrap();
        assert_eq!(freed, 0);
        {
            let guard = store.lock().await;
            assert_eq!(
                guard
                    .get_media_object(&obj_live_1.sha256)
                    .unwrap()
                    .unwrap()
                    .local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
        }

        tokio::time::sleep(Duration::from_millis(15)).await;
        let live_2 = vec![0x44u8; 450 * 1024];
        let _obj_live_2 = vault
            .ingest_bytes(
                &store,
                &live_2,
                "image",
                "image/jpeg",
                Some("https://f63-zpg-r.zdn.vn/pic/live_2.jpg"),
                Some(("t1", "m_live_2")),
                None,
            )
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(15)).await;
        let live_3 = vec![0x55u8; 450 * 1024];
        let _obj_live_3 = vault
            .ingest_bytes(
                &store,
                &live_3,
                "image",
                "image/jpeg",
                Some("https://f63-zpg-r.zdn.vn/pic/live_3.jpg"),
                Some(("t1", "m_live_3")),
                None,
            )
            .await
            .unwrap();

        let freed_after = vault.run_lru_eviction(&store).await.unwrap();
        assert!(
            freed_after >= 400 * 1024,
            "managed cache over 1 MiB must evict oldest live blob, freed={freed_after}"
        );
        {
            let guard = store.lock().await;
            assert_eq!(
                guard
                    .get_media_object(&obj_hist_a.sha256)
                    .unwrap()
                    .unwrap()
                    .local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
            assert_eq!(
                guard
                    .get_media_object(&obj_hist_b.sha256)
                    .unwrap()
                    .unwrap()
                    .local_state,
                MEDIA_LOCAL_STATE_LOCAL
            );
            let after_stats = guard.compute_media_stats().unwrap();
            assert_eq!(after_stats.protected_history_bytes, 1400 * 1024);
            assert!(
                after_stats
                    .total_bytes
                    .saturating_sub(after_stats.protected_history_bytes)
                    <= (1024 * 1024 * 85) / 100
            );
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resumable_download_enforces_max_bytes_without_marking_expired() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let dir = test_temp_dir("resumable_max_bytes");
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let vault = MediaVault::open(
            &paths,
            Some("u_cap"),
            MediaVaultConfig {
                quota_mb: 0,
                ..MediaVaultConfig::default()
            },
        )
        .unwrap();

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            for _ in 0..2 {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut req_buf = [0u8; 1024];
                let n = sock.read(&mut req_buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&req_buf[..n]);
                if req.contains("GET /known ") {
                    let body = vec![0x42u8; 4096];
                    let hdr = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        body.len()
                    );
                    let _ = sock.write_all(hdr.as_bytes()).await;
                    let _ = sock.write_all(&body).await;
                } else {
                    let hdr = "HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
                    let _ = sock.write_all(hdr.as_bytes()).await;
                    let chunk = vec![0x43u8; 2048];
                    let _ = sock
                        .write_all(format!("{:x}\r\n", chunk.len()).as_bytes())
                        .await;
                    let _ = sock.write_all(&chunk).await;
                    let _ = sock.write_all(b"\r\n0\r\n\r\n").await;
                }
            }
        });

        let client = reqwest::Client::new();
        let relay = RelayConfig::default();
        let opts = ResumableDownloadOptions {
            max_bytes: Some(1024),
            ..ResumableDownloadOptions::default()
        };

        let u_known = format!("http://{addr}/known");
        let h_known = MediaVault::sha256_url(&u_known);
        let (part1, meta1) = vault.partial_paths(&h_known);
        let err1 = download_resumable_with_fetcher(
            &h_known,
            &part1,
            &meta1,
            &relay,
            opts,
            |_, _| {
                let c = client.clone();
                let u = u_known.clone();
                async move { Ok(c.get(&u).send().await?) }
            },
            |_, _| {},
        )
        .await
        .expect_err("Content-Length > max_bytes must fail with SizeLimitExceeded");
        let dl_err1 = err1
            .downcast_ref::<MediaDownloadError>()
            .expect("expected MediaDownloadError");
        assert!(dl_err1.is_size_limit_exceeded());
        assert!(!dl_err1.is_cdn_expired());
        assert!(!part1.exists());

        let u_chunked = format!("http://{addr}/chunked");
        let h_chunked = MediaVault::sha256_url(&u_chunked);
        let (part2, meta2) = vault.partial_paths(&h_chunked);
        let err2 = download_resumable_with_fetcher(
            &h_chunked,
            &part2,
            &meta2,
            &relay,
            opts,
            |_, _| {
                let c = client.clone();
                let u = u_chunked.clone();
                async move { Ok(c.get(&u).send().await?) }
            },
            |_, _| {},
        )
        .await
        .expect_err("chunked body > max_bytes must fail with SizeLimitExceeded");
        let dl_err2 = err2
            .downcast_ref::<MediaDownloadError>()
            .expect("expected MediaDownloadError");
        assert!(dl_err2.is_size_limit_exceeded());
        assert!(!dl_err2.is_cdn_expired());
        assert!(!part2.exists());

        let _ = srv.await;
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn try_hit_cache_fast_serves_local_blob_without_locking_writer_store() {
        let dir = std::env::temp_dir().join(format!(
            "teza_vault_fast_hit_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store_raw = MessageStore::open(&dir.join("history.db")).unwrap();
        let reader = Arc::new(store_raw.create_reader().unwrap());
        let store = Arc::new(AsyncMutex::new(store_raw));
        let vault = MediaVault::open(&paths, Some("u1"), MediaVaultConfig::default()).unwrap();

        let url = "https://api.zaloapp.com/api/emoticon/sticker/webpc?eid=22296&size=130";
        // Minimal valid PNG bytes (>= 64 bytes)
        let mut png = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
        png.resize(128, 0);
        let committed = vault
            .ingest_relinked_bytes(
                &store,
                &png,
                "image",
                "image/png",
                Some(url),
                None,
                None,
                false,
                None,
            )
            .await
            .unwrap();

        // Hold the writer mutex exclusively to prove try_hit_cache_fast does NOT block on it!
        let _held_writer_lock = store.lock().await;

        // 1. RAM hit cache serves immediately while writer lock is held
        let ram_hit = vault
            .try_hit_cache_fast(Some(&reader), &store, url, "image", None)
            .await
            .unwrap()
            .expect("RAM hit cache must succeed even when writer mutex is held");
        assert_eq!(ram_hit.sha256, committed.sha256);

        // 2. Clear RAM hit cache -> WAL reader pool still serves without writer lock
        vault.clear_memory_hit_cache();
        let wal_hit = vault
            .try_hit_cache_fast(Some(&reader), &store, url, "image", None)
            .await
            .unwrap()
            .expect("WAL MessageStoreReader must succeed even when writer mutex is held");
        assert_eq!(wal_hit.sha256, committed.sha256);

        drop(_held_writer_lock);
        drop(reader);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn background_queued_task_never_claims_inflight_leader_and_starves_foreground() {
        let dir = std::env::temp_dir().join(format!(
            "teza_vault_no_prio_inv_{}_{}",
            std::process::id(),
            chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store_raw = MessageStore::open(&dir.join("history.db")).unwrap();
        let store = Arc::new(AsyncMutex::new(store_raw));
        let vault = Arc::new(
            MediaVault::open(&paths, Some("u1"), MediaVaultConfig::default()).unwrap(),
        );

        // Saturate ALL background slots (simulating 2 slow/dead background catchup jobs).
        let _bg1 = Arc::clone(&vault.background_sem).acquire_owned().await.unwrap();
        let _bg2 = Arc::clone(&vault.background_sem).acquire_owned().await.unwrap();

        let url = "https://f48-zpg-r.zdn.vn/new/incoming_photo_test.jpg";
        let url_hash = MediaVault::sha256_url(url);
        let sess = Session::new().unwrap();

        // Spawn a Background auto-cache job for `url` while background_sem is full.
        let v_bg = Arc::clone(&vault);
        let s_bg = Arc::clone(&store);
        let sess_bg = sess.clone_shallow();
        let bg_handle = tokio::spawn(async move {
            let _ = v_bg
                .ensure_cached_url_routed(
                    &sess_bg,
                    &s_bg,
                    url,
                    "image",
                    None,
                    None,
                    None,
                    DownloadPriority::Background,
                    |_, _| {},
                )
                .await;
        });

        // Give the background task time to reach `background_sem.acquire_owned().await`.
        tokio::time::sleep(Duration::from_millis(60)).await;

        // CRITICAL INVARIANT: The queued Background task MUST NOT be in `vault.inflight`,
        // otherwise a foreground ActiveThread/Urgent request for the same photo would stall
        // behind the saturated background lane!
        {
            let map = vault.inflight.lock().unwrap();
            assert!(
                !map.contains_key(&url_hash),
                "queued Background task must NOT register as inflight Leader before holding a permit"
            );
        }

        // Also verify urgent_gate can acquire all 8 slots even while foreground_gate is full.
        let mut fg_permits = Vec::new();
        for _ in 0..FOREGROUND_DOWNLOAD_CONCURRENCY_LIMIT {
            fg_permits.push(
                vault
                    .foreground_gate
                    .acquire(DownloadPriority::ActiveThread, Some("t1"), false, &vault.active_thread_id)
                    .await,
            );
        }
        let urgent_permit = tokio::time::timeout(
            Duration::from_millis(100),
            vault
                .urgent_gate
                .acquire(DownloadPriority::Urgent, None, true, &vault.active_thread_id),
        )
        .await
        .expect("Urgent lane must never block behind saturated regular foreground lane");
        drop(urgent_permit);
        drop(fg_permits);

        bg_handle.abort();
        let _ = bg_handle.await;
        drop(_bg1);
        drop(_bg2);
        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
