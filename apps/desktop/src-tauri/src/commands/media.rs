use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD as B64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::io::AsyncWriteExt;
use tokio::sync::RwLock;
use zalo_core::chat::messaging;
use zalo_core::chat::{MessageDto, ThreadKind};
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::{constant_time_eq, MediaVault, MediaVaultConfig};
use zalo_core::session::{is_forbidden_svg_mime, MediaDownloadError, ShareFileLimits};
use zalo_core::store::{
    LocalThreadStorageUsageDto, MediaHubPageDto, MediaHubQueryDto, MediaHubSenderOptionDto,
    MediaMessagesEvictResultDto, MediaObjectRecord, MediaVaultStatsDto,
    ThreadMediaCleanupResultDto,
};

use crate::commands::chat::{merge_refreshed_server_info, persist_and_emit_sent_message};
use crate::commands::sync::{
    resolve_media_with_tier2_gdrive, resolve_media_with_tier2_gdrive_priority,
};
use crate::delta::{emit_core_delta, CoreDeltaOp};
use crate::file_dialog;
use crate::runtime::{
    chrono_now_ms, clear_expired_session, expired_code, extract_invoke_body_bytes,
    main_window_hwnd, webview_window_hwnd, AppState, AttachmentMetaDto, StagedRawUpload,
    TempFileGuard, UploadProgressPayload, MAX_STAGED_RAW_UPLOADS, STAGED_RAW_UPLOAD_TTL_MS,
};
use crate::webapp_accounts;

pub(crate) const MEDIA_VAULT_AUTO_INGEST_MAX_BYTES: u64 = 100 * 1024 * 1024;

pub(crate) fn should_auto_ingest_outgoing_attachment(size_bytes: u64) -> bool {
    size_bytes > 0 && size_bytes <= MEDIA_VAULT_AUTO_INGEST_MAX_BYTES
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShareFileLimitsDto {
    pub max_size_mb: u64,
    pub max_bytes: u64,
    pub chunk_size_bytes: usize,
    pub max_file: usize,
    pub restricted_ext: Vec<String>,
    pub max_size_photo_mb: u64,
    pub enable_new_endpoint_upload_photo: bool,
    pub time_undomsg_secs: u64,
}

impl From<ShareFileLimits> for ShareFileLimitsDto {
    fn from(limits: ShareFileLimits) -> Self {
        let norm = limits.normalized();
        let max_bytes = norm.max_bytes();
        let time_undomsg_secs = norm.effective_time_undomsg_secs();
        Self {
            max_size_mb: norm.max_size_mb,
            max_bytes,
            chunk_size_bytes: norm.chunk_size_bytes,
            max_file: norm.max_file,
            restricted_ext: norm.restricted_ext,
            max_size_photo_mb: norm.max_size_photo_mb,
            enable_new_endpoint_upload_photo: norm.enable_new_endpoint_upload_photo,
            time_undomsg_secs,
        }
    }
}

const ATTACHMENT_THUMB_MAX_DIM: usize = 160;
const ATTACHMENT_THUMB_PNG_INLINE_SMALL_BYTES: usize = 64 * 1024;
const ATTACHMENT_THUMB_INLINE_MAX_BYTES: usize = 4 * 1024 * 1024;
const ATTACHMENT_THUMB_DECODE_MEM_LIMIT: usize = 64 * 1024 * 1024;

fn extract_jpeg_exif_thumbnail(bytes: &[u8]) -> Option<&[u8]> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut pos = 2usize;
    for _ in 0..32 {
        while pos < bytes.len() && bytes[pos] == 0xFF {
            pos += 1;
        }
        if pos >= bytes.len() {
            break;
        }
        let marker = bytes[pos];
        pos += 1;
        if marker == 0xDA || marker == 0xD9 {
            break;
        }
        if marker == 0x01 || (0xD0..=0xD7).contains(&marker) {
            continue;
        }
        if pos + 2 > bytes.len() {
            break;
        }
        let seg_len = u16::from_be_bytes([bytes[pos], bytes[pos + 1]]) as usize;
        if seg_len < 2 || pos + seg_len > bytes.len() {
            break;
        }
        let payload = &bytes[pos + 2..pos + seg_len];
        if marker == 0xE1 && payload.len() > 16 && payload.starts_with(b"Exif\0\0") {
            let body = &payload[6..];
            if let Some(start) = body.windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) {
                let tail = &body[start..];
                if let Some(end_rel) = tail.windows(2).rposition(|w| w == [0xFF, 0xD9]) {
                    let thumb = &tail[..end_rel + 2];
                    if (256..=262_144).contains(&thumb.len())
                        && zalo_core::media_vault::sniff_mime_from_bytes(thumb)
                            == Some("image/jpeg")
                    {
                        return Some(thumb);
                    }
                }
            }
        }
        pos += seg_len;
    }
    None
}

fn downscale_png_to_thumbnail_bytes(bytes: &[u8], max_dim: usize) -> Option<Vec<u8>> {
    let mut decoder = png::Decoder::new_with_limits(
        std::io::Cursor::new(bytes),
        png::Limits {
            bytes: ATTACHMENT_THUMB_DECODE_MEM_LIMIT,
        },
    );
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().ok()?;
    let out_len = reader.output_buffer_size()?;
    if out_len == 0 || out_len > ATTACHMENT_THUMB_DECODE_MEM_LIMIT {
        return None;
    }
    let mut buf = vec![0u8; out_len];
    let info = reader.next_frame(&mut buf).ok()?;
    let src_w = info.width as usize;
    let src_h = info.height as usize;
    if src_w == 0 || src_h == 0 || src_w > 16_384 || src_h > 16_384 {
        return None;
    }
    let bpp = match info.color_type {
        png::ColorType::Grayscale => 1usize,
        png::ColorType::GrayscaleAlpha => 2usize,
        png::ColorType::Rgb => 3usize,
        png::ColorType::Rgba => 4usize,
        _ => return None,
    };
    let expected = src_w.checked_mul(src_h)?.checked_mul(bpp)?;
    let frame = buf.get(..info.buffer_size())?;
    if frame.len() < expected {
        return None;
    }

    let (dst_w, dst_h) = if src_w <= max_dim && src_h <= max_dim {
        (src_w, src_h)
    } else if src_w >= src_h {
        let w = max_dim;
        let h = ((src_h as u64 * max_dim as u64 + (src_w as u64 / 2)) / src_w as u64)
            .max(1) as usize;
        (w, h)
    } else {
        let h = max_dim;
        let w = ((src_w as u64 * max_dim as u64 + (src_h as u64 / 2)) / src_h as u64)
            .max(1) as usize;
        (w, h)
    };

    let sample_rgba = |sx: usize, sy: usize| -> [u32; 4] {
        let off = (sy * src_w + sx) * bpp;
        match bpp {
            1 => {
                let v = frame[off] as u32;
                [v, v, v, 255]
            }
            2 => {
                let v = frame[off] as u32;
                let a = frame[off + 1] as u32;
                [v, v, v, a]
            }
            3 => [
                frame[off] as u32,
                frame[off + 1] as u32,
                frame[off + 2] as u32,
                255,
            ],
            _ => [
                frame[off] as u32,
                frame[off + 1] as u32,
                frame[off + 2] as u32,
                frame[off + 3] as u32,
            ],
        }
    };

    let mut rgba = vec![0u8; dst_w * dst_h * 4];
    for dy in 0..dst_h {
        let y0 = dy * src_h / dst_h;
        let y1 = (((dy + 1) * src_h) / dst_h).clamp(y0 + 1, src_h);
        let y_step = ((y1 - y0) / 4).max(1);
        for dx in 0..dst_w {
            let x0 = dx * src_w / dst_w;
            let x1 = (((dx + 1) * src_w) / dst_w).clamp(x0 + 1, src_w);
            let x_step = ((x1 - x0) / 4).max(1);

            let mut acc = [0u32; 4];
            let mut count = 0u32;
            let mut sy = y0;
            while sy < y1 {
                let mut sx = x0;
                while sx < x1 {
                    let px = sample_rgba(sx, sy);
                    acc[0] += px[0];
                    acc[1] += px[1];
                    acc[2] += px[2];
                    acc[3] += px[3];
                    count += 1;
                    sx += x_step;
                }
                sy += y_step;
            }
            let denom = count.max(1);
            let dst_off = (dy * dst_w + dx) * 4;
            rgba[dst_off] = (acc[0] / denom) as u8;
            rgba[dst_off + 1] = (acc[1] / denom) as u8;
            rgba[dst_off + 2] = (acc[2] / denom) as u8;
            rgba[dst_off + 3] = (acc[3] / denom) as u8;
        }
    }

    let mut out = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut out, dst_w as u32, dst_h as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.set_compression(png::Compression::Fast);
        let mut writer = encoder.write_header().ok()?;
        writer.write_image_data(&rgba).ok()?;
    }
    (!out.is_empty()).then_some(out)
}

pub(crate) fn generate_attachment_preview_data_url(
    path: &std::path::Path,
    size_bytes: u64,
) -> Option<String> {
    if size_bytes == 0 || size_bytes > MAX_ATTACHMENT_IMAGE_DATA_URL_BYTES {
        return None;
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "svg" || ext == "svgz" {
        return None;
    }
    let bytes = std::fs::read(path).ok()?;
    if bytes.is_empty() || (bytes.len() as u64) > MAX_ATTACHMENT_IMAGE_DATA_URL_BYTES {
        return None;
    }
    let mime = match zalo_core::media_vault::sniff_mime_from_bytes(&bytes) {
        Some(m @ ("image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/bmp")) => m,
        _ => return None,
    };

    if mime == "image/png" {
        if bytes.len() <= ATTACHMENT_THUMB_PNG_INLINE_SMALL_BYTES {
            return Some(format!(
                "data:image/png;base64,{}",
                B64_STANDARD.encode(&bytes)
            ));
        }
        if let Some(thumb) = downscale_png_to_thumbnail_bytes(&bytes, ATTACHMENT_THUMB_MAX_DIM) {
            if thumb.len() <= bytes.len() || bytes.len() > ATTACHMENT_THUMB_INLINE_MAX_BYTES {
                return Some(format!(
                    "data:image/png;base64,{}",
                    B64_STANDARD.encode(&thumb)
                ));
            }
        }
        if bytes.len() <= ATTACHMENT_THUMB_INLINE_MAX_BYTES {
            return Some(format!(
                "data:image/png;base64,{}",
                B64_STANDARD.encode(&bytes)
            ));
        }
        return None;
    }

    if mime == "image/jpeg" && bytes.len() > 256 * 1024 {
        if let Some(exif_thumb) = extract_jpeg_exif_thumbnail(&bytes) {
            return Some(format!(
                "data:image/jpeg;base64,{}",
                B64_STANDARD.encode(exif_thumb)
            ));
        }
    }

    if bytes.len() <= ATTACHMENT_THUMB_INLINE_MAX_BYTES {
        return Some(format!(
            "data:{mime};base64,{}",
            B64_STANDARD.encode(&bytes)
        ));
    }
    None
}

fn build_attachment_meta_from_path_with_limits(
    path: &std::path::Path,
    limits: &ShareFileLimits,
    include_preview: bool,
) -> Result<AttachmentMetaDto, String> {
    let meta = std::fs::metadata(path).map_err(|e| format!("Không đọc được tệp: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn không phải tệp hợp lệ".into());
    }
    let size_bytes = meta.len();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|n| !n.trim().is_empty())
        .unwrap_or("attachment.bin")
        .to_string();
    messaging::validate_attachment_extension(&file_name, limits).map_err(|e| e.to_string())?;
    messaging::validate_attachment_size_with_limits(size_bytes, limits)
        .map_err(|e| e.to_string())?;
    let is_image = messaging::is_image_extension(&file_name);
    let preview_data_url = if include_preview && is_image {
        generate_attachment_preview_data_url(path, size_bytes)
    } else {
        None
    };
    Ok(AttachmentMetaDto {
        path: path.to_string_lossy().into_owned(),
        file_name,
        size_bytes,
        is_image,
        preview_data_url,
    })
}

pub(crate) fn attachment_meta_from_path_with_limits(
    path: &std::path::Path,
    limits: &ShareFileLimits,
) -> Result<AttachmentMetaDto, String> {
    build_attachment_meta_from_path_with_limits(path, limits, true)
}

fn attachment_meta_from_path_with_limits_no_preview(
    path: &std::path::Path,
    limits: &ShareFileLimits,
) -> Result<AttachmentMetaDto, String> {
    build_attachment_meta_from_path_with_limits(path, limits, false)
}

pub(crate) fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn header_value_utf8(headers: &tauri::http::HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|v| v.to_str().ok())
        .map(percent_decode_utf8)
}

pub(crate) fn local_demo_attachment_message(
    thread_id: &str,
    file_name: &str,
    caption: &str,
) -> MessageDto {
    let now_ms = chrono_now_ms();
    let is_image = messaging::is_image_extension(file_name);
    let trimmed_cap = caption.trim();
    let text = if is_image {
        if trimmed_cap.is_empty() {
            "[Hình ảnh]".into()
        } else {
            trimmed_cap.to_string()
        }
    } else if trimmed_cap.is_empty() {
        format!("[Tập tin] {file_name}")
    } else {
        format!("[Tập tin] {file_name}\n{trimmed_cap}")
    };
    MessageDto {
        msg_id: format!("local-{now_ms}"),
        cli_msg_id: None,
        thread_id: thread_id.to_string(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text,
        msg_type: if is_image { "chat.photo" } else { "chat.file" }.into(),
        ts: now_ms,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(file_name.to_string()),
        ..Default::default()
    }
}

#[tauri::command]
pub(crate) async fn pick_attachment_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<AttachmentMetaDto>, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);

    let selected = tokio::task::spawn_blocking(move || file_dialog::pick_single_file(owner_hwnd))
        .await
        .map_err(|e| format!("Lỗi tác vụ chọn tệp: {e}"))??;
    let Some(path) = selected else {
        return Ok(None);
    };
    let limits = {
        let sess = state.session.lock().await;
        sess.sharefile_limits()
    };
    let path_for_meta = path.clone();
    let meta = tokio::task::spawn_blocking(move || {
        attachment_meta_from_path_with_limits(&path_for_meta, &limits)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ đọc tệp: {e}"))??;
    {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        record_approved_attachment_path(&mut approved, &path);
    }
    Ok(Some(meta))
}

#[tauri::command]
pub(crate) async fn pick_image_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);
    let selected =
        tokio::task::spawn_blocking(move || file_dialog::pick_image_file(owner_hwnd, title.as_deref()))
            .await
            .map_err(|e| format!("Lỗi tác vụ chọn hình ảnh: {e}"))??;
    let Some(path) = selected else {
        return Ok(None);
    };
    let meta = tokio::fs::metadata(&path)
        .await
        .map_err(|e| format!("Không đọc được tệp ảnh đã chọn: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn đã chọn không phải tệp hợp lệ".into());
    }
    {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        record_approved_attachment_path(&mut approved, &path);
    }
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
pub(crate) async fn pick_attachment_files(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Vec<AttachmentMetaDto>, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);
    let paths = tokio::task::spawn_blocking(move || file_dialog::pick_multiple_files(owner_hwnd))
        .await
        .map_err(|e| format!("Lỗi tác vụ chọn nhiều tệp: {e}"))??;
    if paths.is_empty() {
        return Ok(Vec::new());
    }
    let limits = {
        let sess = state.session.lock().await;
        sess.sharefile_limits()
    };
    let paths_for_meta = paths.clone();
    let out = tokio::task::spawn_blocking(move || {
        let mut metas = Vec::with_capacity(paths_for_meta.len());
        for path in paths_for_meta {
            metas.push(attachment_meta_from_path_with_limits(&path, &limits)?);
        }
        Ok::<Vec<AttachmentMetaDto>, String>(metas)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ đọc nhiều tệp: {e}"))??;
    {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        for path in &paths {
            record_approved_attachment_path(&mut approved, path);
        }
    }
    Ok(out)
}

const MAX_FOLDER_ZIP_FILES: usize = 10_000;
const MAX_FOLDER_ZIP_DEPTH: usize = 32;
const STAGED_FOLDER_ZIP_TTL_SECS: u64 = 24 * 60 * 60;
pub(crate) const FOLDER_TOO_LARGE_ERR_PREFIX: &str = "FOLDER_TOO_LARGE|";

static NEXT_FOLDER_ZIP_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, Serialize)]
pub struct FolderAttachmentResultDto {
    pub status: String,
    pub folder_path: String,
    pub folder_name: String,
    pub file_count: usize,
    pub attachment: Option<AttachmentMetaDto>,
    pub limit_bytes: u64,
    pub actual_bytes: u64,
}

fn should_skip_folder_zip_entry(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    lower.is_empty()
        || lower == "thumbs.db"
        || lower == "desktop.ini"
        || lower == ".ds_store"
        || lower.starts_with("~$")
}

fn should_store_without_deflate(name: &str) -> bool {
    let Some(ext) = Path::new(name).extension().and_then(|e| e.to_str()) else {
        return false;
    };
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "jpg"
            | "jpeg"
            | "jfif"
            | "png"
            | "webp"
            | "gif"
            | "avif"
            | "heic"
            | "heif"
            | "jxl"
            | "mp4"
            | "m4v"
            | "mov"
            | "mkv"
            | "webm"
            | "mp3"
            | "m4a"
            | "aac"
            | "ogg"
            | "opus"
            | "zip"
            | "rar"
            | "7z"
            | "gz"
            | "tgz"
            | "bz2"
            | "xz"
            | "zst"
            | "pdf"
            | "docx"
            | "xlsx"
            | "pptx"
    )
}

pub(crate) fn sanitize_folder_zip_stem(folder_path: &Path) -> String {
    let raw = folder_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("folder");
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*') {
                '_'
            } else {
                c
            }
        })
        .collect();
    let trimmed = cleaned.trim().trim_end_matches(['.', ' ']).trim();
    if trimmed.is_empty() {
        return "folder".to_string();
    }
    trimmed.chars().take(96).collect()
}

fn cleanup_stale_staged_folder_zips(staged_root: &Path) {
    let Ok(entries) = std::fs::read_dir(staged_root) else {
        return;
    };
    let cutoff = Duration::from_secs(STAGED_FOLDER_ZIP_TTL_SECS);
    let now = std::time::SystemTime::now();
    for entry in entries.flatten() {
        let p = entry.path();
        let is_old = entry
            .metadata()
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|mt| now.duration_since(mt).ok())
            .is_some_and(|age| age >= cutoff);
        if is_old {
            if p.is_dir() {
                let _ = std::fs::remove_dir_all(&p);
            } else {
                let _ = std::fs::remove_file(&p);
            }
        }
    }
}

struct FolderZipEntry {
    abs_path: PathBuf,
    zip_rel_path: String,
    size_bytes: u64,
    is_dir: bool,
}

fn collect_folder_entries_recursive(
    dir: &Path,
    prefix: &str,
    depth: usize,
    out: &mut Vec<FolderZipEntry>,
    file_count: &mut usize,
) -> Result<(), String> {
    if depth > MAX_FOLDER_ZIP_DEPTH {
        return Err(format!(
            "Thư mục có quá nhiều cấp thư mục con (tối đa {MAX_FOLDER_ZIP_DEPTH} cấp)"
        ));
    }
    let read_dir = std::fs::read_dir(dir)
        .map_err(|e| format!("Không đọc được thư mục {}: {e}", dir.display()))?;
    let mut children: Vec<PathBuf> = Vec::new();
    for item in read_dir {
        let entry = item.map_err(|e| format!("Không đọc được mục trong thư mục: {e}"))?;
        children.push(entry.path());
    }
    children.sort();
    for child in children {
        let Some(name_os) = child.file_name() else {
            continue;
        };
        let name = name_os.to_string_lossy();
        if should_skip_folder_zip_entry(&name) {
            continue;
        }
        let meta = match std::fs::symlink_metadata(&child) {
            Ok(m) => m,
            Err(_) => continue,
        };
        let ftype = meta.file_type();
        if ftype.is_symlink() {
            continue;
        }
        let rel = format!("{prefix}/{name}");
        if ftype.is_dir() {
            let before_len = out.len();
            collect_folder_entries_recursive(&child, &rel, depth + 1, out, file_count)?;
            if out.len() == before_len {
                out.push(FolderZipEntry {
                    abs_path: child,
                    zip_rel_path: format!("{rel}/"),
                    size_bytes: 0,
                    is_dir: true,
                });
            }
        } else if ftype.is_file() {
            *file_count += 1;
            if *file_count > MAX_FOLDER_ZIP_FILES {
                return Err(format!(
                    "Thư mục chứa quá nhiều tệp (tối đa {MAX_FOLDER_ZIP_FILES} tệp). Hãy dùng Gửi tệp nhanh LAN / P2P."
                ));
            }
            out.push(FolderZipEntry {
                abs_path: child,
                zip_rel_path: rel,
                size_bytes: meta.len(),
                is_dir: false,
            });
        }
    }
    Ok(())
}

pub(crate) fn pack_folder_to_staged_zip(
    folder_path: &Path,
    staged_root: &Path,
    limits: &ShareFileLimits,
) -> Result<FolderAttachmentResultDto, String> {
    let dir_meta =
        std::fs::metadata(folder_path).map_err(|e| format!("Không đọc được thư mục: {e}"))?;
    if !dir_meta.is_dir() {
        return Err("Đường dẫn đã chọn không phải thư mục hợp lệ".into());
    }
    let display_folder = file_dialog::normalize_os_display_path(folder_path)
        .to_string_lossy()
        .into_owned();
    let stem = sanitize_folder_zip_stem(folder_path);
    let max_bytes = limits.normalized().max_bytes();

    cleanup_stale_staged_folder_zips(staged_root);

    let mut entries: Vec<FolderZipEntry> = Vec::new();
    let mut file_count = 0usize;
    collect_folder_entries_recursive(folder_path, &stem, 0, &mut entries, &mut file_count)?;
    if file_count == 0 {
        return Err("Thư mục trống, không có tệp nào để gửi".into());
    }

    let mut total_raw_bytes: u64 = 0;
    let mut incompressible_bytes: u64 = 0;
    for entry in &entries {
        if !entry.is_dir {
            total_raw_bytes = total_raw_bytes.saturating_add(entry.size_bytes);
            if should_store_without_deflate(&entry.zip_rel_path) {
                incompressible_bytes = incompressible_bytes.saturating_add(entry.size_bytes);
            }
        }
    }
    if incompressible_bytes > max_bytes {
        return Ok(FolderAttachmentResultDto {
            status: "too_large".into(),
            folder_path: display_folder,
            folder_name: stem,
            file_count,
            attachment: None,
            limit_bytes: max_bytes,
            actual_bytes: total_raw_bytes,
        });
    }

    let seq = NEXT_FOLDER_ZIP_SEQ.fetch_add(1, Ordering::Relaxed);
    let batch_dir = staged_root.join(format!(
        "f-{}-{}-{seq}",
        std::process::id(),
        chrono_now_ms()
    ));
    zalo_core::data_dir::ensure_private_dir(&batch_dir)
        .map_err(|e| format!("Không tạo được thư mục tạm để nén: {e}"))?;
    let zip_path = batch_dir.join(format!("{stem}.zip"));

    let write_res: Result<bool, String> = (|| {
        use std::io::{Read, Write};
        use zip::write::SimpleFileOptions;
        use zip::{CompressionMethod, ZipWriter};

        let file = std::fs::File::create(&zip_path)
            .map_err(|e| format!("Không tạo được tệp nén .zip: {e}"))?;
        let mut zip = ZipWriter::new(std::io::BufWriter::with_capacity(256 * 1024, file));
        let mut copy_buf = vec![0u8; 256 * 1024];

        for entry in &entries {
            if entry.is_dir {
                let dir_opts = SimpleFileOptions::default()
                    .compression_method(CompressionMethod::Stored);
                zip.add_directory(&entry.zip_rel_path, dir_opts)
                    .map_err(|e| format!("Không thêm được thư mục vào tệp nén: {e}"))?;
                continue;
            }
            let method = if should_store_without_deflate(&entry.zip_rel_path) {
                CompressionMethod::Stored
            } else {
                CompressionMethod::Deflated
            };
            let opts = SimpleFileOptions::default()
                .compression_method(method)
                .large_file(entry.size_bytes >= (u32::MAX as u64).saturating_sub(1024));
            zip.start_file(&entry.zip_rel_path, opts)
                .map_err(|e| format!("Không ghi được mục {} vào tệp nén: {e}", entry.zip_rel_path))?;

            let mut src = std::fs::File::open(&entry.abs_path).map_err(|e| {
                format!("Không mở được tệp {} để nén: {e}", entry.abs_path.display())
            })?;
            let mut since_check: u64 = 0;
            loop {
                let n = src
                    .read(&mut copy_buf)
                    .map_err(|e| format!("Lỗi đọc tệp khi nén thư mục: {e}"))?;
                if n == 0 {
                    break;
                }
                zip.write_all(&copy_buf[..n])
                    .map_err(|e| format!("Lỗi ghi dữ liệu nén .zip: {e}"))?;
                since_check = since_check.saturating_add(n as u64);
                if since_check >= 4 * 1024 * 1024 {
                    since_check = 0;
                    if std::fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0) > max_bytes {
                        return Ok(false);
                    }
                }
            }
        }
        let mut inner = zip
            .finish()
            .map_err(|e| format!("Không hoàn tất được tệp nén .zip: {e}"))?;
        inner
            .flush()
            .map_err(|e| format!("Không đồng bộ được tệp nén .zip: {e}"))?;
        Ok(true)
    })();

    match write_res {
        Ok(true) => {}
        Ok(false) => {
            let _ = std::fs::remove_dir_all(&batch_dir);
            return Ok(FolderAttachmentResultDto {
                status: "too_large".into(),
                folder_path: display_folder,
                folder_name: stem,
                file_count,
                attachment: None,
                limit_bytes: max_bytes,
                actual_bytes: total_raw_bytes.max(max_bytes.saturating_add(1)),
            });
        }
        Err(err) => {
            let _ = std::fs::remove_dir_all(&batch_dir);
            return Err(err);
        }
    }

    let zip_size = std::fs::metadata(&zip_path).map(|m| m.len()).unwrap_or(0);
    if zip_size == 0 {
        let _ = std::fs::remove_dir_all(&batch_dir);
        return Err("Tệp nén .zip tạo ra bị rỗng".into());
    }
    if zip_size > max_bytes {
        let _ = std::fs::remove_dir_all(&batch_dir);
        return Ok(FolderAttachmentResultDto {
            status: "too_large".into(),
            folder_path: display_folder,
            folder_name: stem,
            file_count,
            attachment: None,
            limit_bytes: max_bytes,
            actual_bytes: zip_size,
        });
    }

    let mut meta = attachment_meta_from_path_with_limits_no_preview(&zip_path, limits)
        .inspect_err(|_| {
            let _ = std::fs::remove_dir_all(&batch_dir);
        })?;
    let display_zip = file_dialog::normalize_os_display_path(&zip_path);
    if display_zip.to_string_lossy().len() < 240 {
        meta.path = display_zip.to_string_lossy().into_owned();
    }
    Ok(FolderAttachmentResultDto {
        status: "ready".into(),
        folder_path: display_folder,
        folder_name: stem,
        file_count,
        attachment: Some(meta),
        limit_bytes: max_bytes,
        actual_bytes: zip_size,
    })
}

#[tauri::command]
pub(crate) async fn pick_attachment_folder(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
) -> Result<Option<FolderAttachmentResultDto>, String> {
    let owner_hwnd = webview_window_hwnd(&window, &app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(owner_hwnd, "Chọn thư mục để gửi (tự nén .zip)")
    })
    .await
    .map_err(|e| format!("Lỗi hộp thoại chọn thư mục: {e}"))??;
    let Some(folder_path) = picked else {
        return Ok(None);
    };
    {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        record_approved_attachment_path(&mut approved, &folder_path);
    }
    let limits = {
        let sess = state.session.lock().await;
        sess.sharefile_limits()
    };
    let staged_root = state.paths.root.join("staged_folder_zips");
    let res = tokio::task::spawn_blocking(move || {
        pack_folder_to_staged_zip(&folder_path, &staged_root, &limits)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ nén thư mục: {e}"))??;
    if let Some(ref att) = res.attachment {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        record_approved_attachment_path(&mut approved, Path::new(&att.path));
    }
    Ok(Some(res))
}

pub(crate) const MAX_RECENT_SAVED_FILES: usize = 200;
pub(crate) const MAX_APPROVED_ATTACHMENT_PATHS: usize = 200;

#[derive(Debug, Clone, Serialize)]
pub struct DownloadProgressPayload {
    pub id: String,
    pub file_name: String,
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub saved_path: Option<String>,
    pub can_open_directly: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedFileResult {
    pub path: String,
    pub file_name: String,
    pub can_open_directly: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct SavedFileOpenResult {
    pub status: String,
    pub path: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct BatchSaveFileItemInput {
    pub url: String,
    pub file_name: String,
    #[serde(default)]
    pub msg_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct BatchSaveFilesResultDto {
    pub cancelled: bool,
    pub directory: Option<String>,
    pub saved_count: usize,
    pub failed_count: usize,
    pub saved_paths: Vec<String>,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct BatchSaveProgressPayload {
    pub done: usize,
    pub total: usize,
    pub file_name: String,
}

fn is_windows_reserved_device_name(stem: &str) -> bool {
    let upper = stem.trim().to_ascii_uppercase();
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

fn split_filename_stem_ext(name: &str) -> (&str, &str) {
    if let Some(dot_idx) = name.rfind('.') {
        if dot_idx > 0 {
            let ext = &name[dot_idx + 1..];
            if (1..=12).contains(&ext.len()) && ext.chars().all(|c| c.is_ascii_alphanumeric()) {
                return (&name[..dot_idx], &name[dot_idx..]);
            }
        }
    }
    (name, "")
}

pub(crate) fn sanitize_batch_file_name(raw_name: &str, fallback_index: usize) -> String {
    let no_ctrl: String = raw_name.chars().filter(|c| !c.is_control()).collect();
    let last_segment = no_ctrl
        .split(['/', '\\'])
        .map(str::trim)
        .rfind(|seg| !seg.is_empty() && *seg != "." && *seg != "..")
        .unwrap_or("");

    let without_drive = {
        let bytes = last_segment.as_bytes();
        if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            &last_segment[2..]
        } else {
            last_segment
        }
    };

    let replaced: String = without_drive
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => '_',
            other => other,
        })
        .collect();

    let mut cleaned = replaced
        .trim()
        .trim_end_matches(['.', ' '])
        .trim_start_matches(['.', ' '])
        .to_string();

    if cleaned.is_empty() || cleaned == "." || cleaned == ".." {
        return format!("file_{fallback_index}");
    }

    let first_label = cleaned.split('.').next().unwrap_or(&cleaned);
    if is_windows_reserved_device_name(first_label) {
        cleaned = format!("_{cleaned}");
    }

    if cleaned.chars().count() > 180 {
        let (stem, ext) = split_filename_stem_ext(&cleaned);
        let max_stem = 180usize.saturating_sub(ext.chars().count()).max(1);
        let truncated_stem: String = stem.chars().take(max_stem).collect();
        cleaned = format!("{truncated_stem}{ext}");
    }

    cleaned
}

fn append_mime_ext_if_missing(name: &str, mime: &str) -> String {
    let (_, existing_ext) = split_filename_stem_ext(name);
    if !existing_ext.is_empty() {
        return name.to_string();
    }
    let clean_mime = mime
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ext = match clean_mime.as_str() {
        "image/jpeg" | "image/jpg" => ".jpg",
        "image/png" => ".png",
        "image/webp" => ".webp",
        "image/gif" => ".gif",
        "image/bmp" => ".bmp",
        "video/mp4" => ".mp4",
        "video/quicktime" => ".mov",
        "video/webm" => ".webm",
        "audio/aac" | "audio/x-aac" => ".aac",
        "audio/mp4" | "audio/m4a" | "audio/x-m4a" => ".m4a",
        "audio/mpeg" => ".mp3",
        "audio/ogg" => ".ogg",
        "audio/amr" => ".amr",
        "audio/wav" => ".wav",
        "application/pdf" => ".pdf",
        "application/zip" => ".zip",
        _ => "",
    };
    if ext.is_empty() {
        name.to_string()
    } else {
        format!("{name}{ext}")
    }
}

pub(crate) fn allocate_unique_batch_path(
    dir: &Path,
    sanitized_name: &str,
    reserved: &mut HashSet<String>,
) -> PathBuf {
    let safe_name = sanitize_batch_file_name(sanitized_name, reserved.len() + 1);
    let (stem, ext) = split_filename_stem_ext(&safe_name);
    let mut attempt: usize = 0;
    loop {
        let candidate = if attempt == 0 {
            safe_name.clone()
        } else {
            format!("{stem} ({attempt}){ext}")
        };
        let key = candidate.to_ascii_lowercase();
        let target = dir.join(&candidate);
        if !reserved.contains(&key) && !target.exists() {
            reserved.insert(key);
            return target;
        }
        attempt = attempt.saturating_add(1);
    }
}

pub(crate) fn emit_download_progress(
    app: &AppHandle,
    target_label: &str,
    payload: DownloadProgressPayload,
) {
    let _ = app.emit_to(target_label, "core://download-progress", payload);
}

pub(crate) fn normalize_saved_lookup_path(path: &Path) -> PathBuf {
    std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf())
}

pub(crate) fn record_recent_saved_file(list: &mut VecDeque<PathBuf>, path: &Path) -> PathBuf {
    let canonical = normalize_saved_lookup_path(path);
    if let Some(pos) = list.iter().position(|p| p == &canonical) {
        list.remove(pos);
    }
    list.push_back(canonical.clone());
    while list.len() > MAX_RECENT_SAVED_FILES {
        list.pop_front();
    }
    canonical
}

pub(crate) fn is_recent_saved_file(list: &VecDeque<PathBuf>, candidate: &Path) -> Option<PathBuf> {
    let canonical = std::fs::canonicalize(candidate).ok()?;
    list.iter().find(|p| *p == &canonical).cloned()
}

pub(crate) fn validate_open_saved_file(list: &VecDeque<PathBuf>, candidate: &Path) -> Result<PathBuf, String> {
    let canonical = is_recent_saved_file(list, candidate)
        .ok_or_else(|| "Tệp không nằm trong danh sách tệp vừa tải trong phiên này".to_string())?;
    if file_dialog::is_dangerous_executable_ext(&canonical) {
        return Err(
            "Vì lý do an toàn, không mở trực tiếp tệp thực thi. Hãy mở thư mục chứa tệp để kiểm tra."
                .into(),
        );
    }
    Ok(canonical)
}

pub(crate) fn validate_reveal_saved_file(list: &VecDeque<PathBuf>, candidate: &Path) -> Result<PathBuf, String> {
    is_recent_saved_file(list, candidate)
        .ok_or_else(|| "Tệp không nằm trong danh sách tệp vừa tải trong phiên này".to_string())
}

pub(crate) fn record_approved_attachment_path(list: &mut VecDeque<PathBuf>, path: &Path) -> PathBuf {
    let canonical = normalize_saved_lookup_path(path);
    if let Some(pos) = list.iter().position(|p| p == &canonical) {
        list.remove(pos);
    }
    list.push_back(canonical.clone());
    while list.len() > MAX_APPROVED_ATTACHMENT_PATHS {
        list.pop_front();
    }
    canonical
}

pub(crate) fn validate_approved_attachment_path(
    list: &VecDeque<PathBuf>,
    candidate: &Path,
) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(candidate).map_err(|_| {
        "Tệp không nằm trong danh sách tệp đã chọn hoặc kéo thả trong phiên này".to_string()
    })?;
    list.iter()
        .find(|p| *p == &canonical)
        .cloned()
        .ok_or_else(|| {
            "Tệp không nằm trong danh sách tệp đã chọn hoặc kéo thả trong phiên này".to_string()
        })
}

pub(crate) fn validate_approved_attachment_or_dir_path(
    list: &VecDeque<PathBuf>,
    candidate: &Path,
) -> Result<PathBuf, String> {
    let canonical = std::fs::canonicalize(candidate).map_err(|_| {
        "Tệp hoặc thư mục không nằm trong danh sách đã chọn trong phiên này".to_string()
    })?;
    if list
        .iter()
        .any(|p| *p == canonical || (p.is_dir() && canonical.starts_with(p)))
    {
        Ok(canonical)
    } else {
        Err("Tệp hoặc thư mục không nằm trong danh sách đã chọn trong phiên này".to_string())
    }
}

pub(crate) fn is_macro_free_excel_ext(path: &Path) -> bool {
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    let lower = ext.trim().trim_start_matches('.').to_ascii_lowercase();
    matches!(lower.as_str(), "xlsx" | "xltx")
}

#[cfg(target_os = "windows")]
pub(crate) fn should_apply_mark_of_the_web(path: &Path) -> bool {
    !is_macro_free_excel_ext(path)
}

#[cfg(target_os = "windows")]
pub(crate) fn mark_of_the_web_ads_path(path: &Path) -> PathBuf {
    let mut ads = path.as_os_str().to_os_string();
    ads.push(":Zone.Identifier");
    PathBuf::from(ads)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn save_remote_file(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    url: String,
    suggested_name: String,
    download_id: Option<String>,
    thread_id: Option<String>,
    msg_id: Option<String>,
    preview_only: Option<bool>,
) -> Result<Option<SavedFileResult>, String> {
    let preview_only = preview_only.unwrap_or(false);
    let auth_epoch = state.account.current_epoch();
    let dl_id = download_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| format!("dl-{}", chrono_now_ms()));
    let initial_name = {
        let s = suggested_name.trim();
        if s.is_empty() {
            "download".to_string()
        } else {
            s.to_string()
        }
    };
    let mut msg_ref_owned = match (
        thread_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        msg_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(tid), Some(mid)) => Some((tid.to_string(), mid.to_string())),
        _ => None,
    };

    let caller_label = window.label().to_string();

    emit_download_progress(
        &app,
        &caller_label,
        DownloadProgressPayload {
            id: dl_id.clone(),
            file_name: initial_name.clone(),
            stage: "downloading".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            saved_path: None,
            can_open_directly: false,
            error: None,
        },
    );

    enum SaveSource {
        InlineData(Vec<u8>),
        VaultObject {
            vault: Arc<MediaVault>,
            obj: Box<MediaObjectRecord>,
        },
    }

    let trimmed = url.trim_start();
    let is_data_url = trimmed
        .get(..5)
        .is_some_and(|p| p.eq_ignore_ascii_case("data:"));

    let (source, bytes_len, resolved_name, resolved_ext) = if is_data_url {
        let (data, mime) = match zalo_core::session::decode_data_url_bytes(trimmed, 25 * 1024 * 1024)
        {
            Ok(v) => v,
            Err(e) => {
                let msg = e.to_string();
                emit_download_progress(
                    &app,
                    &caller_label,
                    DownloadProgressPayload {
                        id: dl_id,
                        file_name: initial_name,
                        stage: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        saved_path: None,
                        can_open_directly: false,
                        error: Some(msg.clone()),
                    },
                );
                return Err(msg);
            }
        };
        let total = data.len() as u64;
        emit_download_progress(
            &app,
            &caller_label,
            DownloadProgressPayload {
                id: dl_id.clone(),
                file_name: initial_name.clone(),
                stage: "downloading".to_string(),
                downloaded_bytes: total,
                total_bytes: Some(total),
                saved_path: None,
                can_open_directly: false,
                error: None,
            },
        );
        let img_ctx_owned = if let Some((ref tid, ref mid)) = msg_ref_owned {
            let store = state.store.lock().await;
            store
                .get_image_download_context(tid, mid)
                .unwrap_or_default()
        } else {
            zalo_core::store::ImageDownloadContext::default()
        };
        let naming_ctx = file_dialog::ImageDownloadNamingContext {
            thread_title: img_ctx_owned.thread_title.as_deref(),
            msg_attachment_name: img_ctx_owned.msg_attachment_name.as_deref(),
            ts_ms: img_ctx_owned.msg_ts_ms.or_else(|| Some(chrono_now_ms())),
            same_second_index: img_ctx_owned.same_second_index,
        };
        let (resolved_name, resolved_ext) = file_dialog::resolve_image_download_filename_and_ext(
            &suggested_name,
            None,
            "",
            "",
            &mime,
            &data,
            &naming_ctx,
        );
        (
            SaveSource::InlineData(data),
            total,
            resolved_name,
            resolved_ext,
        )
    } else {
        let (effective_url, unwrapped_tid, unwrapped_mid) = match unwrap_teza_media_url(trimmed) {
            Ok(v) => v,
            Err(msg) => {
                emit_download_progress(
                    &app,
                    &caller_label,
                    DownloadProgressPayload {
                        id: dl_id,
                        file_name: initial_name,
                        stage: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        saved_path: None,
                        can_open_directly: false,
                        error: Some(msg.clone()),
                    },
                );
                return Err(msg);
            }
        };
        if msg_ref_owned.is_none() {
            if let (Some(tid), Some(mid)) = (unwrapped_tid, unwrapped_mid) {
                msg_ref_owned = Some((tid, mid));
            }
        }
        if state.account.current_epoch() != auth_epoch {
            let msg = "Phiên tài khoản đã thay đổi".to_string();
            emit_download_progress(
                &app,
                &caller_label,
                DownloadProgressPayload {
                    id: dl_id,
                    file_name: initial_name,
                    stage: "error".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    saved_path: None,
                    can_open_directly: false,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
        let vault = state.media_vault.read().await.clone();
        let sess_snapshot = {
            let sess = state.session.lock().await;
            sess.clone_shallow()
        };
        if state.account.current_epoch() != auth_epoch {
            let msg = "Phiên tài khoản đã thay đổi".to_string();
            emit_download_progress(
                &app,
                &caller_label,
                DownloadProgressPayload {
                    id: dl_id,
                    file_name: initial_name,
                    stage: "error".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    saved_path: None,
                    can_open_directly: false,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
        let kind_hint = export_media_kind(preview_only, &suggested_name, &effective_url);
        let app_prog = app.clone();
        let caller_label_prog = caller_label.clone();
        let dl_id_prog = dl_id.clone();
        let initial_name_prog = initial_name.clone();
        let msg_ref_borrowed = msg_ref_owned
            .as_ref()
            .map(|(tid, mid)| (tid.as_str(), mid.as_str()));

        let obj = match resolve_media_with_tier2_gdrive(
            Some(&app),
            &vault,
            &sess_snapshot,
            &state.store,
            &state.gdrive,
            &state.relay_cfg,
            &effective_url,
            kind_hint,
            msg_ref_borrowed,
            move |bytes, total| {
                emit_download_progress(
                    &app_prog,
                    &caller_label_prog,
                    DownloadProgressPayload {
                        id: dl_id_prog.clone(),
                        file_name: initial_name_prog.clone(),
                        stage: "downloading".to_string(),
                        downloaded_bytes: bytes,
                        total_bytes: total,
                        saved_path: None,
                        can_open_directly: false,
                        error: None,
                    },
                );
            },
        )
        .await
        {
            Ok(obj) => obj,
            Err(e) => {
                let msg = e.to_string();
                emit_download_progress(
                    &app,
                    &caller_label,
                    DownloadProgressPayload {
                        id: dl_id,
                        file_name: initial_name,
                        stage: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        saved_path: None,
                        can_open_directly: false,
                        error: Some(msg.clone()),
                    },
                );
                return Err(msg);
            }
        };

        if state.account.current_epoch() != auth_epoch {
            let msg = "Phiên tài khoản đã thay đổi".to_string();
            emit_download_progress(
                &app,
                &caller_label,
                DownloadProgressPayload {
                    id: dl_id,
                    file_name: initial_name,
                    stage: "error".to_string(),
                    downloaded_bytes: 0,
                    total_bytes: None,
                    saved_path: None,
                    can_open_directly: false,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }

        let total = obj.size_bytes;
        emit_download_progress(
            &app,
            &caller_label,
            DownloadProgressPayload {
                id: dl_id.clone(),
                file_name: initial_name.clone(),
                stage: "downloading".to_string(),
                downloaded_bytes: total,
                total_bytes: Some(total),
                saved_path: None,
                can_open_directly: false,
                error: None,
            },
        );

        let (cd_name, img_ctx_owned) = if preview_only {
            (None, zalo_core::store::ImageDownloadContext::default())
        } else {
            let store = state.store.lock().await;
            if state.account.current_epoch() != auth_epoch {
                drop(store);
                let msg = "Phiên tài khoản đã thay đổi".to_string();
                emit_download_progress(
                    &app,
                    &caller_label,
                    DownloadProgressPayload {
                        id: dl_id,
                        file_name: initial_name,
                        stage: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        saved_path: None,
                        can_open_directly: false,
                        error: Some(msg.clone()),
                    },
                );
                return Err(msg);
            }
            let from_msg = msg_ref_owned.as_ref().and_then(|(tid, mid)| {
                store
                    .get_message_media_record(tid, mid, "primary")
                    .ok()
                    .flatten()
                    .and_then(|rec| rec.original_name)
                    .filter(|s| !s.trim().is_empty())
            });
            let cd = from_msg.or_else(|| {
                let url_hash = MediaVault::sha256_url(&effective_url);
                store
                    .get_message_media_record("__url__", &url_hash, "primary")
                    .ok()
                    .flatten()
                    .and_then(|rec| rec.original_name)
                    .filter(|s| !s.trim().is_empty())
                    .or_else(|| {
                        store
                            .find_media_original_name_by_hash(&url_hash)
                            .ok()
                            .flatten()
                    })
            });
            let img_ctx = msg_ref_owned
                .as_ref()
                .and_then(|(tid, mid)| store.get_image_download_context(tid, mid).ok())
                .unwrap_or_default();
            (cd, img_ctx)
        };

        let probe_bytes = read_vault_probe_bytes(&vault, &obj).await;
        let naming_ctx = file_dialog::ImageDownloadNamingContext {
            thread_title: img_ctx_owned.thread_title.as_deref(),
            msg_attachment_name: img_ctx_owned.msg_attachment_name.as_deref(),
            ts_ms: img_ctx_owned.msg_ts_ms.or_else(|| Some(chrono_now_ms())),
            same_second_index: img_ctx_owned.same_second_index,
        };
        let is_jxl_photo = obj.mime.eq_ignore_ascii_case("image/jxl")
            && !obj.kind.eq_ignore_ascii_case("file")
            && total > 0
            && total <= 64 * 1024 * 1024;
        if is_jxl_photo {
            if let Ok(raw_jxl) = vault.read_range(&obj, 0, total - 1).await {
                if let Ok(Ok((out_bytes, out_mime))) = tokio::task::spawn_blocking(move || {
                    zalo_core::sync2_media::transcode_jxl_bytes_to_webview_image(&raw_jxl)
                })
                .await
                {
                    let out_len = out_bytes.len() as u64;
                    let out_probe = &out_bytes[..out_bytes.len().min(64)];
                    let (resolved_name, resolved_ext) =
                        file_dialog::resolve_image_download_filename_and_ext(
                            &suggested_name,
                            cd_name.as_deref(),
                            &effective_url,
                            &effective_url,
                            out_mime,
                            out_probe,
                            &naming_ctx,
                        );
                    let final_name = zalo_core::sync2_media::rewrite_jxl_display_name(
                        Some(&resolved_name),
                        out_mime,
                    )
                    .unwrap_or(resolved_name);
                    let final_ext = if out_mime == "image/png" {
                        Some("png".to_string())
                    } else if out_mime == "image/jpeg" {
                        Some("jpg".to_string())
                    } else {
                        resolved_ext
                    };
                    (
                        SaveSource::InlineData(out_bytes),
                        out_len,
                        final_name,
                        final_ext,
                    )
                } else {
                    let (resolved_name, resolved_ext) =
                        file_dialog::resolve_image_download_filename_and_ext(
                            &suggested_name,
                            cd_name.as_deref(),
                            &effective_url,
                            &effective_url,
                            &obj.mime,
                            &probe_bytes,
                            &naming_ctx,
                        );
                    (
                        SaveSource::VaultObject {
                            vault,
                            obj: Box::new(obj),
                        },
                        total,
                        resolved_name,
                        resolved_ext,
                    )
                }
            } else {
                let (resolved_name, resolved_ext) =
                    file_dialog::resolve_image_download_filename_and_ext(
                        &suggested_name,
                        cd_name.as_deref(),
                        &effective_url,
                        &effective_url,
                        &obj.mime,
                        &probe_bytes,
                        &naming_ctx,
                    );
                (
                    SaveSource::VaultObject {
                        vault,
                        obj: Box::new(obj),
                    },
                    total,
                    resolved_name,
                    resolved_ext,
                )
            }
        } else {
            let (resolved_name, resolved_ext) =
                file_dialog::resolve_image_download_filename_and_ext(
                    &suggested_name,
                    cd_name.as_deref(),
                    &effective_url,
                    &effective_url,
                    &obj.mime,
                    &probe_bytes,
                    &naming_ctx,
                );
            (
                SaveSource::VaultObject {
                    vault,
                    obj: Box::new(obj),
                },
                total,
                resolved_name,
                resolved_ext,
            )
        }
    };

    emit_download_progress(
        &app,
        &caller_label,
        DownloadProgressPayload {
            id: dl_id.clone(),
            file_name: resolved_name.clone(),
            stage: "saving".to_string(),
            downloaded_bytes: bytes_len,
            total_bytes: Some(bytes_len),
            saved_path: None,
            can_open_directly: false,
            error: None,
        },
    );

    let owner_hwnd = webview_window_hwnd(&window, &app);
    let resolved_name_for_dlg = resolved_name.clone();
    let target = match tokio::task::spawn_blocking(move || {
        file_dialog::pick_save_file(owner_hwnd, &resolved_name_for_dlg, resolved_ext.as_deref())
    })
    .await
    {
        Ok(Ok(t)) => t,
        Ok(Err(msg)) => {
            emit_download_progress(
                &app,
                &caller_label,
                DownloadProgressPayload {
                    id: dl_id,
                    file_name: resolved_name,
                    stage: "error".to_string(),
                    downloaded_bytes: bytes_len,
                    total_bytes: Some(bytes_len),
                    saved_path: None,
                    can_open_directly: false,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
        Err(e) => {
            let msg = format!("Lỗi hộp thoại lưu tệp: {e}");
            emit_download_progress(
                &app,
                &caller_label,
                DownloadProgressPayload {
                    id: dl_id,
                    file_name: resolved_name,
                    stage: "error".to_string(),
                    downloaded_bytes: bytes_len,
                    total_bytes: Some(bytes_len),
                    saved_path: None,
                    can_open_directly: false,
                    error: Some(msg.clone()),
                },
            );
            return Err(msg);
        }
    };
    let Some(path) = target else {
        emit_download_progress(
            &app,
            &caller_label,
            DownloadProgressPayload {
                id: dl_id,
                file_name: resolved_name,
                stage: "cancelled".to_string(),
                downloaded_bytes: bytes_len,
                total_bytes: Some(bytes_len),
                saved_path: None,
                can_open_directly: false,
                error: None,
            },
        );
        return Ok(None);
    };

    let write_res: Result<(), String> = match source {
        SaveSource::InlineData(bytes) => tokio::fs::write(&path, &bytes)
            .await
            .map_err(|e| format!("Không ghi được tệp: {e}")),
        SaveSource::VaultObject { vault, obj } => vault
            .export_to_path(&obj, &path)
            .await
            .map(|_| ())
            .map_err(|e| format!("Không xuất được tệp từ kho cục bộ: {e}")),
    };
    if let Err(msg) = write_res {
        emit_download_progress(
            &app,
            &caller_label,
            DownloadProgressPayload {
                id: dl_id,
                file_name: resolved_name,
                stage: "error".to_string(),
                downloaded_bytes: bytes_len,
                total_bytes: Some(bytes_len),
                saved_path: None,
                can_open_directly: false,
                error: Some(msg.clone()),
            },
        );
        return Err(msg);
    }

    #[cfg(target_os = "windows")]
    if should_apply_mark_of_the_web(&path) {
        let ads_path = mark_of_the_web_ads_path(&path);
        let _ = tokio::fs::write(&ads_path, b"[ZoneTransfer]\r\nZoneId=3\r\n").await;
    }

    {
        let mut recent = state.recent_saved_files.lock().await;
        record_recent_saved_file(&mut recent, &path);
    }

    let display_path = file_dialog::normalize_os_display_path(&path);
    let path_str = display_path.to_string_lossy().into_owned();
    let saved_name = display_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(&resolved_name)
        .to_string();
    let can_open_directly = !file_dialog::is_dangerous_executable_ext(&display_path);

    // saved_user_path belongs to the primary attachment, never its poster or preview.
    if let Some((tid, mid)) = msg_ref_owned.filter(|_| !preview_only) {
        if state.account.current_epoch() == auth_epoch {
            let store = state.store.lock().await;
            if state.account.current_epoch() == auth_epoch {
                let _ = store.set_message_saved_path(&tid, &mid, &path_str);
            }
        }
    }

    emit_download_progress(
        &app,
        &caller_label,
        DownloadProgressPayload {
            id: dl_id,
            file_name: saved_name.clone(),
            stage: "done".to_string(),
            downloaded_bytes: bytes_len,
            total_bytes: Some(bytes_len),
            saved_path: Some(path_str.clone()),
            can_open_directly,
            error: None,
        },
    );

    Ok(Some(SavedFileResult {
        path: path_str,
        file_name: saved_name,
        can_open_directly,
    }))
}

#[tauri::command]
pub(crate) async fn save_remote_files_batch(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    items: Vec<BatchSaveFileItemInput>,
) -> Result<BatchSaveFilesResultDto, String> {
    let auth_epoch = state.account.current_epoch();
    let total = items.len();
    if total == 0 {
        return Ok(BatchSaveFilesResultDto {
            cancelled: false,
            directory: None,
            saved_count: 0,
            failed_count: 0,
            saved_paths: Vec::new(),
            errors: Vec::new(),
        });
    }

    let owner_hwnd = webview_window_hwnd(&window, &app);
    let picked_dir = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(owner_hwnd, "Chọn thư mục lưu các tệp đã chọn")
    })
    .await
    .map_err(|e| format!("Lỗi hộp thoại chọn thư mục: {e}"))??;

    let Some(dir) = picked_dir else {
        return Ok(BatchSaveFilesResultDto {
            cancelled: true,
            directory: None,
            saved_count: 0,
            failed_count: 0,
            saved_paths: Vec::new(),
            errors: Vec::new(),
        });
    };

    let display_dir = file_dialog::normalize_os_display_path(&dir)
        .to_string_lossy()
        .into_owned();
    let vault = state.media_vault.read().await.clone();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let active_tid = state.active_thread_id.lock().await.clone();

    let mut reserved: HashSet<String> = HashSet::with_capacity(total);
    let mut saved_paths: Vec<String> = Vec::with_capacity(total);
    let mut errors: Vec<String> = Vec::new();

    for (idx, item) in items.into_iter().enumerate() {
        let item_msg_id = item
            .msg_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let safe_base_name = sanitize_batch_file_name(&item.file_name, idx + 1);
        let raw_url = item.url.trim();
        let mut progress_name = safe_base_name.clone();

        let outcome: Result<(PathBuf, String), String> = if raw_url.is_empty() {
            Err("URL tệp trống".to_string())
        } else if raw_url
            .get(..5)
            .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
        {
            match zalo_core::session::decode_data_url_bytes(raw_url, 25 * 1024 * 1024) {
                Ok((data, mime)) => {
                    let final_name = append_mime_ext_if_missing(&safe_base_name, &mime);
                    let target = allocate_unique_batch_path(&dir, &final_name, &mut reserved);
                    tokio::fs::write(&target, &data)
                        .await
                        .map_err(|e| format!("Không ghi được tệp: {e}"))?;
                    let saved_name = target
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or(&final_name)
                        .to_string();
                    Ok((target, saved_name))
                }
                Err(e) => Err(e.to_string()),
            }
        } else {
            let unwrapped = unwrap_teza_media_url(raw_url);
            match unwrapped {
                Err(msg) => Err(msg),
                Ok((effective_url, unwrapped_tid, unwrapped_mid)) => {
                    match validate_teza_media_remote_url(&effective_url) {
                        Err(msg) => Err(msg),
                        Ok(validated_url) => {
                            let resolved_mid = unwrapped_mid.or_else(|| {
                                item.msg_id
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_string)
                            });
                            let resolved_tid = unwrapped_tid.or_else(|| active_tid.clone());
                            let msg_ref_owned = match (resolved_tid, resolved_mid) {
                                (Some(tid), Some(mid)) => Some((tid, mid)),
                                _ => None,
                            };
                            let kind_hint =
                                infer_media_kind_for_download(&safe_base_name, &validated_url);
                            let msg_ref_borrowed = msg_ref_owned
                                .as_ref()
                                .map(|(tid, mid)| (tid.as_str(), mid.as_str()));

                            match resolve_media_with_tier2_gdrive(
                                Some(&app),
                                &vault,
                                &sess_snapshot,
                                &state.store,
                                &state.gdrive,
                                &state.relay_cfg,
                                &validated_url,
                                kind_hint,
                                msg_ref_borrowed,
                                |_, _| {},
                            )
                            .await
                            {
                                Ok(obj) => {
                                    let decoded_jxl = if obj.mime.eq_ignore_ascii_case("image/jxl")
                                        && !obj.kind.eq_ignore_ascii_case("file")
                                        && obj.size_bytes > 0
                                        && obj.size_bytes <= 64 * 1024 * 1024
                                    {
                                        if let Ok(raw_jxl) =
                                            vault.read_range(&obj, 0, obj.size_bytes - 1).await
                                        {
                                            tokio::task::spawn_blocking(move || {
                                                zalo_core::sync2_media::transcode_jxl_bytes_to_webview_image(
                                                    &raw_jxl,
                                                )
                                            })
                                            .await
                                            .ok()
                                            .and_then(Result::ok)
                                        } else {
                                            None
                                        }
                                    } else {
                                        None
                                    };
                                    if let Some((out_bytes, out_mime)) = decoded_jxl {
                                        let rewritten =
                                            zalo_core::sync2_media::rewrite_jxl_display_name(
                                                Some(&safe_base_name),
                                                out_mime,
                                            )
                                            .unwrap_or_else(|| safe_base_name.clone());
                                        let final_name =
                                            append_mime_ext_if_missing(&rewritten, out_mime);
                                        let target = allocate_unique_batch_path(
                                            &dir,
                                            &final_name,
                                            &mut reserved,
                                        );
                                        tokio::fs::write(&target, &out_bytes)
                                            .await
                                            .map_err(|e| format!("Không ghi được ảnh đã giải mã: {e}"))?;
                                        let saved_name = target
                                            .file_name()
                                            .and_then(|n| n.to_str())
                                            .unwrap_or(&final_name)
                                            .to_string();
                                        Ok((target, saved_name))
                                    } else {
                                        let final_name =
                                            append_mime_ext_if_missing(&safe_base_name, &obj.mime);
                                        let target = allocate_unique_batch_path(
                                            &dir,
                                            &final_name,
                                            &mut reserved,
                                        );
                                        vault
                                            .export_to_path(&obj, &target)
                                            .await
                                            .map_err(|e| {
                                                format!("Không xuất được tệp từ kho cục bộ: {e}")
                                            })?;
                                        let saved_name = target
                                            .file_name()
                                            .and_then(|n| n.to_str())
                                            .unwrap_or(&final_name)
                                            .to_string();
                                        Ok((target, saved_name))
                                    }
                                }
                                Err(e) => Err(e.to_string()),
                            }
                        }
                    }
                }
            }
        };

        match outcome {
            Ok((target, saved_name)) => {
                progress_name = saved_name;
                #[cfg(target_os = "windows")]
                if should_apply_mark_of_the_web(&target) {
                    let ads_path = mark_of_the_web_ads_path(&target);
                    let _ = tokio::fs::write(&ads_path, b"[ZoneTransfer]\r\nZoneId=3\r\n").await;
                }
                {
                    let mut recent = state.recent_saved_files.lock().await;
                    record_recent_saved_file(&mut recent, &target);
                }
                let display_path = file_dialog::normalize_os_display_path(&target)
                    .to_string_lossy()
                    .into_owned();
                if let (Some(ref tid), Some(ref mid)) = (&active_tid, &item_msg_id) {
                    if !tid.trim().is_empty() && state.account.current_epoch() == auth_epoch {
                        let store = state.store.lock().await;
                        if state.account.current_epoch() == auth_epoch {
                            let _ = store.set_message_saved_path(tid, mid, &display_path);
                        }
                    }
                }
                saved_paths.push(display_path);
            }
            Err(err) => {
                errors.push(format!("{safe_base_name}: {err}"));
            }
        }

        let _ = app.emit_to(
            window.label(),
            "core://batch-save-progress",
            BatchSaveProgressPayload {
                done: idx + 1,
                total,
                file_name: progress_name,
            },
        );
    }

    Ok(BatchSaveFilesResultDto {
        cancelled: false,
        directory: Some(display_dir),
        saved_count: saved_paths.len(),
        failed_count: errors.len(),
        saved_paths,
        errors,
    })
}

#[tauri::command]
pub(crate) async fn open_saved_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Đường dẫn tệp trống".into());
    }
    let canonical = {
        let recent = state.recent_saved_files.lock().await;
        validate_open_saved_file(&recent, Path::new(trimmed))?
    };
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "windows")]
        if is_macro_free_excel_ext(&canonical) {
            let _ = std::fs::remove_file(mark_of_the_web_ads_path(&canonical));
        }
        file_dialog::open_local_file(&canonical)
    })
        .await
        .map_err(|e| format!("Không thể mở tệp: {e}"))?
}

#[tauri::command]
pub(crate) async fn reveal_saved_file(state: State<'_, AppState>, path: String) -> Result<(), String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return Err("Đường dẫn tệp trống".into());
    }
    let canonical = {
        let recent = state.recent_saved_files.lock().await;
        validate_reveal_saved_file(&recent, Path::new(trimmed))?
    };
    tokio::task::spawn_blocking(move || file_dialog::reveal_local_file(&canonical))
        .await
        .map_err(|e| format!("Không thể mở thư mục chứa tệp: {e}"))?
}

#[tauri::command]
pub(crate) async fn open_message_saved_file(
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<SavedFileOpenResult, String> {
    let tid = thread_id.trim().to_string();
    let mid = msg_id.trim().to_string();
    if tid.is_empty() || mid.is_empty() {
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    }
    let saved_opt = {
        let store = state.store.lock().await;
        store
            .get_message_saved_path(&tid, &mid)
            .map_err(|e| format!("Không đọc được thông tin tệp đã lưu: {e}"))?
    };
    let Some(raw_path) = saved_opt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    };

    let candidate = PathBuf::from(&raw_path);
    let exists = tokio::fs::metadata(&candidate)
        .await
        .is_ok_and(|m| m.is_file());
    if !exists {
        let store = state.store.lock().await;
        let _ = store.clear_message_saved_path(&tid, &mid);
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    }

    let canonical = std::fs::canonicalize(&candidate).unwrap_or(candidate);
    let display_path = file_dialog::normalize_os_display_path(&canonical)
        .to_string_lossy()
        .into_owned();
    let is_dangerous = file_dialog::is_dangerous_executable_ext(&canonical);
    let open_target = canonical.clone();
    tokio::task::spawn_blocking(move || {
        if is_dangerous {
            file_dialog::reveal_local_file(&open_target)
        } else {
            #[cfg(target_os = "windows")]
            if is_macro_free_excel_ext(&open_target) {
                let _ = std::fs::remove_file(mark_of_the_web_ads_path(&open_target));
            }
            file_dialog::open_local_file(&open_target)
        }
    })
    .await
    .map_err(|e| format!("Không thể mở tệp: {e}"))??;

    Ok(SavedFileOpenResult {
        status: if is_dangerous {
            "revealed_unsafe".into()
        } else {
            "opened".into()
        },
        path: Some(display_path),
    })
}

#[tauri::command]
pub(crate) async fn reveal_message_saved_file(
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<SavedFileOpenResult, String> {
    let tid = thread_id.trim().to_string();
    let mid = msg_id.trim().to_string();
    if tid.is_empty() || mid.is_empty() {
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    }
    let saved_opt = {
        let store = state.store.lock().await;
        store
            .get_message_saved_path(&tid, &mid)
            .map_err(|e| format!("Không đọc được thông tin tệp đã lưu: {e}"))?
    };
    let Some(raw_path) = saved_opt
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
    else {
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    };

    let candidate = PathBuf::from(&raw_path);
    let exists = tokio::fs::metadata(&candidate)
        .await
        .is_ok_and(|m| m.is_file());
    if !exists {
        let store = state.store.lock().await;
        let _ = store.clear_message_saved_path(&tid, &mid);
        return Ok(SavedFileOpenResult {
            status: "missing".into(),
            path: None,
        });
    }

    let canonical = std::fs::canonicalize(&candidate).unwrap_or(candidate);
    let display_path = file_dialog::normalize_os_display_path(&canonical)
        .to_string_lossy()
        .into_owned();
    let reveal_target = canonical.clone();
    tokio::task::spawn_blocking(move || file_dialog::reveal_local_file(&reveal_target))
        .await
        .map_err(|e| format!("Không thể mở thư mục chứa tệp: {e}"))??;

    Ok(SavedFileOpenResult {
        status: "revealed".into(),
        path: Some(display_path),
    })
}

pub(crate) const MAX_PASSTHROUGH_DATA_URL_BYTES: usize = 15 * 1024 * 1024;

pub(crate) fn validate_media_data_url_passthrough(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if !trimmed
        .get(..5)
        .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
    {
        return Ok(None);
    }
    if trimmed.len() > MAX_PASSTHROUGH_DATA_URL_BYTES {
        return Err("Dữ liệu media quá lớn (tối đa 15 MB)".into());
    }
    let Some((meta, _payload)) = trimmed[5..].split_once(',') else {
        return Err("Data URL không hợp lệ".into());
    };
    if meta.chars().any(char::is_control) {
        return Err("Data URL không hợp lệ".into());
    }
    let mime = meta
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    if mime == "image/svg+xml" || mime.contains("svg") {
        return Err("Không hỗ trợ định dạng SVG trong data URL".into());
    }
    let allowed = (mime.starts_with("image/")
        || mime.starts_with("audio/")
        || mime.starts_with("video/"))
        && mime.split_once('/').is_some_and(|(_, sub)| !sub.is_empty());
    if !allowed {
        return Err("Chỉ hỗ trợ data URL hình ảnh, âm thanh hoặc video".into());
    }
    Ok(Some(trimmed.to_string()))
}

#[tauri::command]
pub(crate) async fn fetch_image_data_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<String, String> {
    if let Some(passthrough) = validate_media_data_url_passthrough(&url)? {
        return Ok(passthrough);
    }
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let data_url = match sess_snapshot
        .download_media_data_url(&url, 25 * 1024 * 1024)
        .await
    {
        Ok(d) => {
            if crate::diag::enabled() {
                let header = d.split(',').next().unwrap_or("");
                crate::diag::log_line(
                    "media-fallback-ok",
                    &format!(
                        "url={} mime_hdr={} total_len={}",
                        crate::diag::sanitize_url_for_diag(&url),
                        header,
                        d.len()
                    ),
                );
            }
            d
        }
        Err(e) => {
            if crate::diag::enabled() {
                crate::diag::log_line(
                    "media-fallback-err",
                    &format!(
                        "url={} err={e}",
                        crate::diag::sanitize_url_for_diag(&url)
                    ),
                );
            }
            return Err(e.to_string());
        }
    };
    if data_url
        .get(..19)
        .is_some_and(|p| p.eq_ignore_ascii_case("data:image/svg+xml"))
    {
        return Err("Không hỗ trợ định dạng SVG".into());
    }
    Ok(data_url)
}

const MAX_ZINSTANT_REMOTE_FETCH_BYTES: usize = 512 * 1024;
const ZINSTANT_CACHE_DIR: &str = "zinstant_cache";

#[tauri::command]
pub(crate) async fn fetch_zinstant_content(
    state: State<'_, AppState>,
    data_url: String,
    checksum: Option<String>,
    bundle_data: Option<serde_json::Value>,
) -> Result<zalo_core::chat::parser::ZInstantHydratedContent, String> {
    let clean_url = zalo_core::chat::parser::sanitize_zinstant_data_url(&data_url);
    if clean_url.is_empty() {
        return Err("URL nội dung ZInstant không hợp lệ hoặc không thuộc máy chủ Zalo chính thức".into());
    }
    let clean_checksum = checksum.unwrap_or_default();
    let bundle_json = bundle_data
        .as_ref()
        .and_then(|v| serde_json::to_string(v).ok())
        .unwrap_or_default();

    let cache_key = MediaVault::sha256_url(&format!(
        "zinstant-v1|{clean_url}|{}|{bundle_json}",
        clean_checksum.trim()
    ));

    let cache_dir = state.paths.root.join(ZINSTANT_CACHE_DIR);
    let cache_file = cache_dir.join(format!("{cache_key}.json"));
    if let Ok(cached_bytes) = tokio::fs::read(&cache_file).await {
        if let Ok(parsed) =
            serde_json::from_slice::<zalo_core::chat::parser::ZInstantHydratedContent>(&cached_bytes)
        {
            return Ok(parsed);
        }
    }

    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let (bytes, _mime) = sess_snapshot
        .download_media_bytes(&clean_url, MAX_ZINSTANT_REMOTE_FETCH_BYTES)
        .await
        .map_err(|e| format!("Không tải được nội dung chi tiết thông báo: {e}"))?;

    let hydrated =
        zalo_core::chat::parser::parse_zinstant_remote_document(&bytes, bundle_data.as_ref())?;

    if let Ok(serialized) = serde_json::to_vec(&hydrated) {
        let _ = zalo_core::data_dir::ensure_private_dir(&cache_dir);
        let _ = zalo_core::data_dir::write_private_atomic(&cache_file, &serialized);
    }

    Ok(hydrated)
}

const MAX_XML_PREVIEW_BYTES: u64 = 2 * 1024 * 1024;

fn decode_xml_bytes_to_string(bytes: &[u8]) -> Result<String, String> {
    if bytes.is_empty() {
        return Err("Tệp XML trống".into());
    }
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) {
        return Ok(String::from_utf8_lossy(&bytes[3..]).into_owned());
    }
    if bytes.starts_with(&[0xFF, 0xFE]) && bytes.len() >= 4 {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_le_bytes(c))
            .collect();
        return Ok(String::from_utf16_lossy(&u16s));
    }
    if bytes.starts_with(&[0xFE, 0xFF]) && bytes.len() >= 4 {
        let u16s: Vec<u16> = bytes[2..]
            .as_chunks::<2>()
            .0
            .iter()
            .map(|&c| u16::from_be_bytes(c))
            .collect();
        return Ok(String::from_utf16_lossy(&u16s));
    }
    Ok(String::from_utf8_lossy(bytes).into_owned())
}

#[tauri::command]
pub(crate) async fn fetch_xml_file_text(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    suggested_name: Option<String>,
    thread_id: Option<String>,
    msg_id: Option<String>,
) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return Err("Đường dẫn tệp XML trống".into());
    }
    if trimmed
        .get(..5)
        .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
    {
        let (bytes, _mime) =
            zalo_core::session::decode_data_url_bytes(trimmed, MAX_XML_PREVIEW_BYTES as usize)
                .map_err(|e| format!("Không giải mã được tệp XML: {e}"))?;
        return decode_xml_bytes_to_string(&bytes);
    }

    let (effective_url, unwrapped_tid, unwrapped_mid) = unwrap_teza_media_url(trimmed)?;
    let msg_ref_owned = match (
        thread_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        msg_id.as_deref().map(str::trim).filter(|s| !s.is_empty()),
    ) {
        (Some(tid), Some(mid)) => Some((tid.to_string(), mid.to_string())),
        _ => match (unwrapped_tid, unwrapped_mid) {
            (Some(tid), Some(mid)) => Some((tid, mid)),
            _ => None,
        },
    };
    let vault = state.media_vault.read().await.clone();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let msg_ref_borrowed = msg_ref_owned
        .as_ref()
        .map(|(tid, mid)| (tid.as_str(), mid.as_str()));

    let _ = suggested_name;
    let obj = resolve_media_with_tier2_gdrive(
        Some(&app),
        &vault,
        &sess_snapshot,
        &state.store,
        &state.gdrive,
        &state.relay_cfg,
        &effective_url,
        "file",
        msg_ref_borrowed,
        |_bytes, _total| {},
    )
    .await
    .map_err(|e| format!("Không tải được tệp XML: {e}"))?;

    if obj.size_bytes == 0 {
        return Err("Tệp XML trống".into());
    }
    if obj.size_bytes > MAX_XML_PREVIEW_BYTES {
        return Err("Tệp XML lớn hơn 2 MB, vui lòng tải về để mở bằng Excel".into());
    }
    let bytes = vault
        .read_range(&obj, 0, obj.size_bytes - 1)
        .await
        .map_err(|e| format!("Không đọc được tệp XML từ bộ đệm: {e}"))?;
    decode_xml_bytes_to_string(&bytes)
}

pub(crate) const MAX_ATTACHMENT_IMAGE_DATA_URL_BYTES: u64 = 25 * 1024 * 1024;

pub(crate) fn read_raster_image_file_as_data_url(path: &Path) -> Result<String, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "svg" || ext == "svgz" {
        return Err("Không hỗ trợ định dạng SVG".into());
    }
    let meta = std::fs::metadata(path).map_err(|e| format!("Không đọc được tệp ảnh: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn không phải tệp hợp lệ".into());
    }
    if meta.len() == 0 {
        return Err("Tệp ảnh trống".into());
    }
    if meta.len() > MAX_ATTACHMENT_IMAGE_DATA_URL_BYTES {
        return Err("Tệp ảnh vượt quá giới hạn tối đa 25 MB".into());
    }
    let bytes = std::fs::read(path).map_err(|e| format!("Không đọc được dữ liệu ảnh: {e}"))?;
    if bytes.is_empty() {
        return Err("Tệp ảnh trống".into());
    }
    if (bytes.len() as u64) > MAX_ATTACHMENT_IMAGE_DATA_URL_BYTES {
        return Err("Tệp ảnh vượt quá giới hạn tối đa 25 MB".into());
    }
    let sniffed = zalo_core::media_vault::sniff_mime_from_bytes(&bytes);
    let mime = match sniffed {
        Some("image/png" | "image/jpeg" | "image/webp" | "image/gif" | "image/bmp") => {
            sniffed.unwrap()
        }
        _ => {
            return Err(
                "Chỉ hỗ trợ định dạng ảnh raster hợp lệ (PNG, JPEG, WebP, GIF, BMP)".into(),
            );
        }
    };
    Ok(format!("data:{mime};base64,{}", B64_STANDARD.encode(&bytes)))
}

#[tauri::command]
pub(crate) async fn read_attachment_image_data_url(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<String, String> {
    if file_path.trim().is_empty() {
        return Err("Đường dẫn tệp trống".into());
    }
    let canonical = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, Path::new(&file_path))?
    };
    tokio::task::spawn_blocking(move || read_raster_image_file_as_data_url(&canonical))
        .await
        .map_err(|e| format!("Lỗi tác vụ đọc tệp ảnh: {e}"))?
}

#[tauri::command]
pub(crate) async fn inspect_attachment_path(
    state: State<'_, AppState>,
    file_path: String,
) -> Result<AttachmentMetaDto, String> {
    if file_path.trim().is_empty() {
        return Err("Đường dẫn tệp trống".into());
    }
    let canonical = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, Path::new(&file_path))?
    };
    let limits = {
        let sess = state.session.lock().await;
        sess.sharefile_limits()
    };
    if canonical.is_dir() {
        let staged_root = state.paths.root.join("staged_folder_zips");
        let dir_for_pack = canonical.clone();
        let packed = tokio::task::spawn_blocking(move || {
            pack_folder_to_staged_zip(&dir_for_pack, &staged_root, &limits)
        })
        .await
        .map_err(|e| format!("Lỗi tác vụ nén thư mục: {e}"))??;
        if packed.status == "too_large" {
            return Err(format!(
                "{FOLDER_TOO_LARGE_ERR_PREFIX}{}|{}|{}|{}",
                packed.folder_path, packed.folder_name, packed.actual_bytes, packed.limit_bytes
            ));
        }
        let meta = packed
            .attachment
            .ok_or_else(|| "Không tạo được tệp nén .zip từ thư mục".to_string())?;
        {
            let mut approved = state
                .approved_attachment_paths
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            record_approved_attachment_path(&mut approved, Path::new(&meta.path));
        }
        return Ok(meta);
    }
    let canonical_for_meta = canonical.clone();
    let mut meta = tokio::task::spawn_blocking(move || {
        attachment_meta_from_path_with_limits(&canonical_for_meta, &limits)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ đọc tệp: {e}"))??;
    let display = file_dialog::normalize_os_display_path(&canonical);
    if display.to_string_lossy().len() < 240 {
        meta.path = display.to_string_lossy().into_owned();
    }
    Ok(meta)
}

#[tauri::command]
pub(crate) async fn attachment_get_limits(
    state: State<'_, AppState>,
) -> Result<ShareFileLimitsDto, String> {
    let limits = {
        let sess = state.session.lock().await;
        sess.sharefile_limits()
    };
    Ok(ShareFileLimitsDto::from(limits))
}

pub(crate) async fn signal_upload_cancel_flag(
    flags: &Arc<tokio::sync::Mutex<HashMap<String, Arc<AtomicBool>>>>,
    upload_id: &str,
) -> bool {
    let clean_id = upload_id.trim();
    if clean_id.is_empty() {
        return false;
    }
    let map = flags.lock().await;
    if let Some(flag) = map.get(clean_id) {
        flag.store(true, Ordering::Release);
        true
    } else {
        false
    }
}

#[tauri::command]
pub(crate) async fn attachment_cancel_upload(
    state: State<'_, AppState>,
    upload_id: String,
) -> Result<bool, String> {
    Ok(signal_upload_cancel_flag(&state.upload_cancel_flags, &upload_id).await)
}

pub(crate) struct UploadCancelGuard {
    flags: Arc<tokio::sync::Mutex<HashMap<String, Arc<AtomicBool>>>>,
    upload_id: String,
    flag: Arc<AtomicBool>,
    disarmed: bool,
}

impl UploadCancelGuard {
    pub(crate) async fn register(
        flags: Arc<tokio::sync::Mutex<HashMap<String, Arc<AtomicBool>>>>,
        upload_id: String,
    ) -> (Self, Arc<AtomicBool>) {
        let flag = Arc::new(AtomicBool::new(false));
        {
            let mut map = flags.lock().await;
            if let Some(prev) = map.insert(upload_id.clone(), flag.clone()) {
                prev.store(true, Ordering::Release);
            }
        }
        (
            Self {
                flags,
                upload_id,
                flag: flag.clone(),
                disarmed: false,
            },
            flag,
        )
    }

    pub(crate) async fn cleanup(mut self) {
        self.disarmed = true;
        let mut map = self.flags.lock().await;
        if map
            .get(&self.upload_id)
            .is_some_and(|cur| Arc::ptr_eq(cur, &self.flag))
        {
            map.remove(&self.upload_id);
        }
    }
}

impl Drop for UploadCancelGuard {
    fn drop(&mut self) {
        if self.disarmed {
            return;
        }
        if let Ok(mut map) = self.flags.try_lock() {
            if map
                .get(&self.upload_id)
                .is_some_and(|cur| Arc::ptr_eq(cur, &self.flag))
            {
                map.remove(&self.upload_id);
            }
            return;
        }
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let flags = self.flags.clone();
            let upload_id = self.upload_id.clone();
            let flag = self.flag.clone();
            handle.spawn(async move {
                let mut map = flags.lock().await;
                if map
                    .get(&upload_id)
                    .is_some_and(|cur| Arc::ptr_eq(cur, &flag))
                {
                    map.remove(&upload_id);
                }
            });
        }
    }
}

pub(crate) async fn dispatch_file_companion_caption(
    app: &AppHandle,
    state: &State<'_, AppState>,
    sess_snapshot: &zalo_core::session::Session,
    thread_id: &str,
    kind: ThreadKind,
    msg_type: &str,
    caption: &str,
) -> Result<(), String> {
    let clean = caption.trim();
    if msg_type != "chat.file" || clean.is_empty() || !sess_snapshot.is_authenticated() {
        return Ok(());
    }
    let auth_epoch = state.account.current_epoch();
    match messaging::send_text(sess_snapshot, thread_id, kind, clean).await {
        Ok(caption_msg) => {
            let _ = persist_and_emit_sent_message(app, state, caption_msg).await;
            Ok(())
        }
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            eprintln!(
                "[teza][file] companion caption send failed (thread={thread_id}): {e}"
            );
            Ok(())
        }
    }
}

struct UploadProgressFinishGuard {
    app: AppHandle,
    upload_id: Option<String>,
    thread_id: String,
    file_name: String,
    emitted_any: Arc<AtomicBool>,
}

impl Drop for UploadProgressFinishGuard {
    fn drop(&mut self) {
        if !self.emitted_any.load(Ordering::Acquire) {
            return;
        }
        let Some(ref uid) = self.upload_id else {
            return;
        };
        let _ = self.app.emit(
            "core://upload-progress",
            UploadProgressPayload {
                upload_id: uid.clone(),
                thread_id: self.thread_id.clone(),
                file_name: self.file_name.clone(),
                bytes_sent: 0,
                total_bytes: 0,
                stage: "done".to_string(),
            },
        );
    }
}

fn make_upload_progress_callback(
    app: AppHandle,
    upload_id: Option<String>,
    thread_id: String,
    file_name: String,
) -> impl Fn(u64, u64, &str) + Send + Sync {
    let throttle_state = Arc::new(std::sync::Mutex::new((None::<Instant>, String::new())));
    let emitted_any = Arc::new(AtomicBool::new(false));
    let finish_guard = UploadProgressFinishGuard {
        app: app.clone(),
        upload_id: upload_id.clone(),
        thread_id: thread_id.clone(),
        file_name: file_name.clone(),
        emitted_any: emitted_any.clone(),
    };
    move |bytes_sent: u64, total_bytes: u64, stage: &str| {
        let Some(ref uid) = finish_guard.upload_id else {
            return;
        };
        let should_emit = {
            let mut guard = throttle_state.lock().unwrap_or_else(|e| e.into_inner());
            let stage_changed = guard.1 != stage;
            let boundary = bytes_sent == 0 || bytes_sent >= total_bytes;
            let interval_elapsed = guard
                .0
                .is_none_or(|last| last.elapsed() >= Duration::from_millis(100));
            if stage_changed || boundary || interval_elapsed {
                guard.0 = Some(Instant::now());
                if stage_changed {
                    guard.1.clear();
                    guard.1.push_str(stage);
                }
                true
            } else {
                false
            }
        };
        if should_emit {
            finish_guard.emitted_any.store(true, Ordering::Release);
            let _ = finish_guard.app.emit(
                "core://upload-progress",
                UploadProgressPayload {
                    upload_id: uid.clone(),
                    thread_id: finish_guard.thread_id.clone(),
                    file_name: finish_guard.file_name.clone(),
                    bytes_sent,
                    total_bytes,
                    stage: stage.to_string(),
                },
            );
        }
    }
}

async fn maybe_refresh_session_for_attachment_retry(
    state: &State<'_, AppState>,
    auth_epoch: u64,
    attempt_idx: usize,
    sess_snapshot: &mut zalo_core::session::Session,
) {
    if attempt_idx != 1 || !sess_snapshot.is_authenticated() {
        return;
    }
    let mut refreshed = sess_snapshot.clone_shallow();
    match tokio::time::timeout(
        Duration::from_secs(4),
        zalo_core::login::refresh_server_info(&mut refreshed),
    )
    .await
    {
        Ok(Ok(())) => {
            if state.account.current_epoch() != auth_epoch {
                return;
            }
            let mut live = state.session.lock().await;
            if live.is_authenticated() && state.account.current_epoch() == auth_epoch {
                merge_refreshed_server_info(&mut live, &refreshed);
                let _ = live.save_to_file(&state.paths.session_file());
                *sess_snapshot = live.clone_shallow();
            }
        }
        Ok(Err(err)) => {
            eprintln!("[teza][attachment] retry getServerInfo refresh warning: {err}");
        }
        Err(_) => {
            eprintln!("[teza][attachment] retry getServerInfo refresh timed out");
        }
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_attachment_path(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    file_path: String,
    caption: String,
    attempt: Option<usize>,
    upload_id: Option<String>,
    client_id: Option<u64>,
    album: Option<zalo_core::chat::PhotoAlbumBundle>,
    expected_account_epoch: Option<u64>,
) -> Result<MessageDto, String> {
    let capture_invalidated = || {
        expected_account_epoch.is_some_and(|epoch| {
            state.account.current_epoch() != epoch || state.passcode_locked.load(Ordering::SeqCst)
        })
    };
    if capture_invalidated() {
        return Err(messaging::UPLOAD_CANCELLED_ERR.to_string());
    }
    if file_path.trim().is_empty() {
        return Err("Đường dẫn tệp trống".into());
    }
    let path = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, Path::new(&file_path))?
    };

    let auth_epoch = state.account.current_epoch();
    let attempt_idx = attempt.unwrap_or(0);
    let mut sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    maybe_refresh_session_for_attachment_retry(&state, auth_epoch, attempt_idx, &mut sess_snapshot)
        .await;
    let limits = sess_snapshot.sharefile_limits();
    let meta = attachment_meta_from_path_with_limits_no_preview(&path, &limits)?;

    let clean_upload_id = upload_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (cancel_guard, cancel_flag) = if let Some(ref uid) = clean_upload_id {
        let (guard, flag) =
            UploadCancelGuard::register(state.upload_cancel_flags.clone(), uid.clone()).await;
        (Some(guard), Some(flag))
    } else {
        (None, None)
    };

    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&thread_id).unwrap_or(0);
        (kind, ttl)
    };

    let send_opts = messaging::AttachmentSendOptions {
        max_retries: 0,
        host_offset: attempt_idx,
        allow_single_shot_fallback: attempt_idx >= 2,
        client_id,
        album,
    };

    let progress_cb = make_upload_progress_callback(
        app.clone(),
        clean_upload_id,
        thread_id.clone(),
        meta.file_name.clone(),
    );

    let send_result = if capture_invalidated()
        || (expected_account_epoch.is_some() && !sess_snapshot.is_authenticated())
    {
        Err(anyhow::anyhow!(messaging::UPLOAD_CANCELLED_ERR))
    } else if sess_snapshot.is_authenticated() {
        messaging::send_attachment_file_with_progress_and_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            &path,
            &caption,
            send_opts,
            thread_ttl_ms,
            cancel_flag,
            progress_cb,
        )
        .await
    } else {
        Ok(local_demo_attachment_message(
            &thread_id,
            &meta.file_name,
            &caption,
        ))
    };

    if let Some(guard) = cancel_guard {
        guard.cleanup().await;
    }

    let msg = match send_result {
        Ok(m) => m,
        Err(e) => {
            if messaging::is_upload_cancelled_error(&e) {
                return Err(messaging::UPLOAD_CANCELLED_ERR.to_string());
            }
            eprintln!(
                "[teza][attachment] message_send_attachment_path failed (attempt={}, size={}, is_image={}): {e}",
                attempt_idx, meta.size_bytes, meta.is_image
            );
            if let Some(code) = expired_code(&e) {
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    &app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            return Err(format!("Gửi tệp thất bại: {e}"));
        }
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
    }

    let mut msg = msg;
    let tmp_captures_dir = state.paths.root.join("tmp_captures");
    let is_temp_capture = path.starts_with(&tmp_captures_dir);
    if !is_temp_capture {
        let display_source_path = file_dialog::normalize_os_display_path(&path)
            .to_string_lossy()
            .into_owned();
        if !display_source_path.is_empty() {
            let store = state.store.lock().await;
            if state.account.current_epoch() == auth_epoch {
                let _ = store.set_message_saved_path(&msg.thread_id, &msg.msg_id, &display_source_path);
                msg.saved_path = Some(display_source_path);
            }
        }
    }

    if !should_auto_ingest_outgoing_attachment(meta.size_bytes) {
        let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
        dispatch_file_companion_caption(
            &app,
            &state,
            &sess_snapshot,
            &thread_id,
            kind,
            &saved.msg_type,
            &caption,
        )
        .await?;
        return Ok(saved);
    }

    let vault = state.media_vault.read().await.clone();
    let media_kind = infer_media_kind_for_attachment(&meta.file_name, &msg.msg_type);
    let mime = infer_mime_from_filename_and_bytes(&meta.file_name, None);
    let url_opt = msg.attachment_url.clone();
    let tid = msg.thread_id.clone();
    let mid = msg.msg_id.clone();
    let orig_name = msg
        .attachment_name
        .clone()
        .or_else(|| Some(meta.file_name.clone()));

    let ingest_sync = media_kind == "image" || meta.size_bytes <= 25 * 1024 * 1024;
    if ingest_sync {
        if let Ok(obj) = vault
            .ingest_local_file(
                &state.store,
                &path,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if state.account.current_epoch() == auth_epoch && obj.cloud_file_id.is_none() {
                state.gdrive.notify_sync();
            }
        }
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
        }
        let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
        dispatch_file_companion_caption(
            &app,
            &state,
            &sess_snapshot,
            &thread_id,
            kind,
            &saved.msg_type,
            &caption,
        )
        .await?;
        return Ok(saved);
    }

    let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
    let store_arc = state.store.clone();
    let gdrive_arc = state.gdrive.clone();
    let account_epoch_arc = state.account.account_epoch.clone();
    let src_path = path;
    tauri::async_runtime::spawn(async move {
        if account_epoch_arc.load(Ordering::Acquire) != auth_epoch {
            return;
        }
        if let Ok(obj) = vault
            .ingest_local_file(
                &store_arc,
                &src_path,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if account_epoch_arc.load(Ordering::Acquire) == auth_epoch && obj.cloud_file_id.is_none()
            {
                gdrive_arc.notify_sync();
            }
        }
    });
    dispatch_file_companion_caption(
        &app,
        &state,
        &sess_snapshot,
        &thread_id,
        kind,
        &saved.msg_type,
        &caption,
    )
    .await?;

    Ok(saved)
}

fn is_video_file_name(name: &str) -> bool {
    Path::new(name.trim())
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            matches!(
                ext.to_ascii_lowercase().as_str(),
                "mp4" | "mov" | "webm" | "mkv" | "m4v" | "avi"
            )
        })
}

fn decode_video_thumb_base64(thumb_base64: Option<&str>) -> (Option<Vec<u8>>, Option<String>) {
    let Some(raw_b64) = thumb_base64.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, None);
    };
    let (mime_hint, payload) = if let Some(rest) = raw_b64.strip_prefix("data:") {
        if let Some((hdr, b64)) = rest.split_once(";base64,") {
            (Some(hdr.to_string()), b64)
        } else {
            (None, raw_b64)
        }
    } else {
        (None, raw_b64)
    };
    if let Ok(decoded) = base64::engine::general_purpose::STANDARD.decode(payload) {
        if !decoded.is_empty() && decoded.len() <= 5 * 1024 * 1024 {
            return (
                Some(decoded),
                mime_hint.or_else(|| Some("image/jpeg".to_string())),
            );
        }
    }
    (None, None)
}

fn parse_ffmpeg_probe_output(stderr: &str) -> (u64, u32, u32) {
    let mut duration_ms: u64 = 0;
    let mut width: u32 = 0;
    let mut height: u32 = 0;
    for line in stderr.lines() {
        if duration_ms == 0 {
            if let Some(idx) = line.find("Duration:") {
                let rest = line[idx + "Duration:".len()..].trim();
                let token = rest.split(',').next().unwrap_or("").trim();
                let parts: Vec<&str> = token.split(':').collect();
                if parts.len() == 3 {
                    if let (Ok(h), Ok(m), Ok(s)) = (
                        parts[0].trim().parse::<f64>(),
                        parts[1].trim().parse::<f64>(),
                        parts[2].trim().parse::<f64>(),
                    ) {
                        let total_ms = ((h * 3600.0 + m * 60.0 + s) * 1000.0).round();
                        if total_ms.is_finite() && total_ms > 0.0 {
                            duration_ms = total_ms as u64;
                        }
                    }
                }
            }
        }
        if width == 0 && line.contains("Video:") {
            for seg in line.split([',', ' ', '[', ']']) {
                let s = seg.trim();
                if let Some((w_str, h_str)) = s.split_once('x') {
                    if let (Ok(w), Ok(h)) = (w_str.parse::<u32>(), h_str.parse::<u32>()) {
                        if (16..=16384).contains(&w) && (16..=16384).contains(&h) {
                            width = w;
                            height = h;
                            break;
                        }
                    }
                }
            }
        }
    }
    (duration_ms, width, height)
}

const VIDEO_FFMPEG_TIMEOUT: Duration = Duration::from_secs(30);

async fn probe_video_meta_with_ffmpeg(video_path: &Path) -> Option<(u64, u32, u32)> {
    let ffmpeg = resolve_ffmpeg_executable()?;
    let mut cmd = tokio::process::Command::new(ffmpeg);
    #[cfg(target_os = "windows")]
    {
        cmd.creation_flags(0x0800_0000);
    }
    let child = cmd
        .arg("-hide_banner")
        .arg("-i")
        .arg(video_path)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .ok()?;
    let output = tokio::time::timeout(VIDEO_FFMPEG_TIMEOUT, child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    let stderr = String::from_utf8_lossy(&output.stderr);
    let parsed = parse_ffmpeg_probe_output(&stderr);
    if parsed.0 > 0 || (parsed.1 > 0 && parsed.2 > 0) {
        Some(parsed)
    } else {
        None
    }
}

async fn extract_video_thumb_with_ffmpeg(
    storage_root: &Path,
    video_path: &Path,
) -> Option<Vec<u8>> {
    let ffmpeg = resolve_ffmpeg_executable()?;
    let tmp_dir = storage_root.join("tmp_uploads");
    zalo_core::data_dir::ensure_private_dir(&tmp_dir).ok()?;
    let seq = STAGED_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = tmp_dir.join(format!(
        "teza-vthumb-{}-{}-{seq}.jpg",
        std::process::id(),
        chrono_now_ms()
    ));
    let tmp_guard = TempFileGuard::new(tmp_path);
    for seek_pos in ["00:00:00.500", "00:00:00.000"] {
        let _ = tokio::fs::remove_file(tmp_guard.path()).await;
        let mut cmd = tokio::process::Command::new(&ffmpeg);
        #[cfg(target_os = "windows")]
        {
            cmd.creation_flags(0x0800_0000);
        }
        let Ok(mut child) = cmd
            .arg("-y")
            .arg("-ss")
            .arg(seek_pos)
            .arg("-i")
            .arg(video_path)
            .arg("-frames:v")
            .arg("1")
            .arg("-vf")
            .arg("scale='min(480,iw)':-2")
            .arg("-q:v")
            .arg("4")
            .arg(tmp_guard.path())
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true)
            .spawn()
        else {
            break;
        };
        let status = match tokio::time::timeout(VIDEO_FFMPEG_TIMEOUT, child.wait()).await {
            Ok(Ok(st)) => st,
            Ok(Err(_)) => break,
            Err(_) => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                break;
            }
        };
        if status.success() {
            if let Ok(bytes) = tokio::fs::read(tmp_guard.path()).await {
                if !bytes.is_empty() {
                    return Some(bytes);
                }
            }
        }
    }
    None
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_video(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    file_path: String,
    caption: String,
    duration_ms: Option<u64>,
    width: Option<u32>,
    height: Option<u32>,
    thumb_base64: Option<String>,
    upload_id: Option<String>,
    client_id: Option<u64>,
) -> Result<MessageDto, String> {
    if file_path.trim().is_empty() {
        return Err("Đường dẫn video trống".into());
    }
    let path = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, Path::new(&file_path))?
    };

    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let limits = sess_snapshot.sharefile_limits();
    let meta = attachment_meta_from_path_with_limits_no_preview(&path, &limits)?;

    let clean_upload_id = upload_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (cancel_guard, cancel_flag) = if let Some(ref uid) = clean_upload_id {
        let (guard, flag) =
            UploadCancelGuard::register(state.upload_cancel_flags.clone(), uid.clone()).await;
        (Some(guard), Some(flag))
    } else {
        (None, None)
    };

    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&thread_id).unwrap_or(0);
        (kind, ttl)
    };

    let (mut thumb_bytes, mut thumb_mime) = decode_video_thumb_base64(thumb_base64.as_deref());
    let mut eff_duration_ms = duration_ms.unwrap_or(0);
    let mut eff_width = width.unwrap_or(0);
    let mut eff_height = height.unwrap_or(0);

    if eff_duration_ms == 0 || eff_width == 0 || eff_height == 0 {
        if let Some((ff_dur, ff_w, ff_h)) = probe_video_meta_with_ffmpeg(&path).await {
            if eff_duration_ms == 0 && ff_dur > 0 {
                eff_duration_ms = ff_dur;
            }
            if eff_width == 0 && ff_w > 0 {
                eff_width = ff_w;
            }
            if eff_height == 0 && ff_h > 0 {
                eff_height = ff_h;
            }
        }
    }
    if thumb_bytes.is_none() {
        if let Some(ff_thumb) = extract_video_thumb_with_ffmpeg(&state.paths.root, &path).await {
            thumb_bytes = Some(ff_thumb);
            thumb_mime = Some("image/jpeg".to_string());
        }
    }

    let video_meta = messaging::VideoSendMeta {
        duration_ms: eff_duration_ms.max(1),
        width: eff_width,
        height: eff_height,
        thumb_bytes,
        thumb_mime,
        caption: caption.clone(),
        client_id: client_id.filter(|&c| c > 0),
    };

    let progress_cb = make_upload_progress_callback(
        app.clone(),
        clean_upload_id,
        thread_id.clone(),
        meta.file_name.clone(),
    );

    let send_result = if sess_snapshot.is_authenticated() {
        messaging::send_video_file_with_progress_and_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            &path,
            &meta.file_name,
            video_meta,
            thread_ttl_ms,
            cancel_flag,
            progress_cb,
        )
        .await
    } else {
        let now_ms = chrono_now_ms();
        Ok(MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: client_id.filter(|&c| c > 0).map(|c| c.to_string()),
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: if caption.trim().is_empty() {
                "[Video]".into()
            } else {
                caption.trim().to_string()
            },
            msg_type: "chat.video.msg".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(meta.file_name.clone()),
            duration_ms: Some(video_meta.duration_ms),
            ..Default::default()
        })
    };

    if let Some(guard) = cancel_guard {
        guard.cleanup().await;
    }

    let msg = match send_result {
        Ok(m) => m,
        Err(e) => {
            if messaging::is_upload_cancelled_error(&e) {
                return Err(messaging::UPLOAD_CANCELLED_ERR.to_string());
            }
            if let Some(code) = expired_code(&e) {
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    &app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            return Err(format!("Gửi video thất bại: {e}"));
        }
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu video.".into());
    }

    if !should_auto_ingest_outgoing_attachment(meta.size_bytes) {
        let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
        let _ = app.emit("core://threads-updated", ());
        return Ok(saved);
    }

    let vault = state.media_vault.read().await.clone();
    let media_kind = infer_media_kind_for_attachment(&meta.file_name, &msg.msg_type);
    let mime = infer_mime_from_filename_and_bytes(&meta.file_name, None);
    let url_opt = msg.attachment_url.clone();
    let tid = msg.thread_id.clone();
    let mid = msg.msg_id.clone();
    let orig_name = msg
        .attachment_name
        .clone()
        .or_else(|| Some(meta.file_name.clone()));

    let ingest_sync = meta.size_bytes <= 25 * 1024 * 1024;
    if ingest_sync {
        if let Ok(obj) = vault
            .ingest_local_file(
                &state.store,
                &path,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if state.account.current_epoch() == auth_epoch && obj.cloud_file_id.is_none() {
                state.gdrive.notify_sync();
            }
        }
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên đăng nhập đã thay đổi, hủy lưu video.".into());
        }
        let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
        let _ = app.emit("core://threads-updated", ());
        return Ok(saved);
    }

    let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
    let store_arc = state.store.clone();
    let gdrive_arc = state.gdrive.clone();
    let account_epoch_arc = state.account.account_epoch.clone();
    tauri::async_runtime::spawn(async move {
        if account_epoch_arc.load(Ordering::Acquire) != auth_epoch {
            return;
        }
        if let Ok(obj) = vault
            .ingest_local_file(
                &store_arc,
                &path,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if account_epoch_arc.load(Ordering::Acquire) == auth_epoch
                && obj.cloud_file_id.is_none()
            {
                gdrive_arc.notify_sync();
            }
        }
    });
    let _ = app.emit("core://threads-updated", ());
    Ok(saved)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum VoiceAudioContainer {
    M4aMp4,
    Webm,
    Ogg,
    Wav,
    Unsupported,
}

impl VoiceAudioContainer {
    fn temp_input_ext(self) -> Option<&'static str> {
        match self {
            Self::Webm => Some("webm"),
            Self::Ogg => Some("ogg"),
            Self::Wav => Some("wav"),
            Self::M4aMp4 | Self::Unsupported => None,
        }
    }
}

pub(crate) fn is_m4a_mp4_audio_bytes(bytes: &[u8]) -> bool {
    if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
        return false;
    }
    let box_size = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]) as usize;
    if !(12..=4096).contains(&box_size) {
        return false;
    }
    let major = &bytes[8..12];
    !matches!(
        major,
        b"avif"
            | b"avis"
            | b"heic"
            | b"heix"
            | b"hevc"
            | b"hevx"
            | b"heim"
            | b"heis"
            | b"mif1"
            | b"msf1"
    )
}

pub(crate) fn sniff_voice_audio_container(bytes: &[u8]) -> VoiceAudioContainer {
    if is_m4a_mp4_audio_bytes(bytes) {
        return VoiceAudioContainer::M4aMp4;
    }
    if bytes.len() >= 4 && bytes[0..4] == [0x1A, 0x45, 0xDF, 0xA3] {
        return VoiceAudioContainer::Webm;
    }
    if bytes.len() >= 4 && &bytes[0..4] == b"OggS" {
        return VoiceAudioContainer::Ogg;
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WAVE" {
        return VoiceAudioContainer::Wav;
    }
    VoiceAudioContainer::Unsupported
}

pub(crate) fn decode_voice_base64(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Dữ liệu tin nhắn thoại trống".into());
    }
    let payload = if trimmed
        .get(..5)
        .is_some_and(|p| p.eq_ignore_ascii_case("data:"))
    {
        let Some((meta, b64)) = trimmed[5..].split_once(',') else {
            return Err("Dữ liệu tin nhắn thoại base64 không hợp lệ".into());
        };
        if !meta.to_ascii_lowercase().ends_with(";base64") {
            return Err("Chỉ hỗ trợ dữ liệu tin nhắn thoại dạng base64".into());
        }
        b64.trim()
    } else {
        trimmed
    };
    if payload.is_empty() {
        return Err("Dữ liệu tin nhắn thoại trống".into());
    }
    let max_bytes = messaging::MAX_VOICE_BYTES as usize;
    let max_b64_len = max_bytes.div_ceil(3).saturating_mul(4);
    if payload.len() > max_b64_len {
        return Err("Tin nhắn thoại vượt quá giới hạn tối đa 25 MB".into());
    }
    let bytes = B64_STANDARD
        .decode(payload)
        .map_err(|e| format!("Dữ liệu âm thanh base64 không hợp lệ: {e}"))?;
    messaging::validate_voice_bytes(&bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

fn resolve_ffmpeg_executable() -> Option<PathBuf> {
    #[cfg(windows)]
    const BIN_NAME: &str = "ffmpeg.exe";
    #[cfg(not(windows))]
    const BIN_NAME: &str = "ffmpeg";

    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(dir) = exe_path.parent() {
            for rel in [
                PathBuf::from(BIN_NAME),
                PathBuf::from("resources").join(BIN_NAME),
                PathBuf::from("binaries").join(BIN_NAME),
            ] {
                let cand = dir.join(rel);
                if cand.is_file() {
                    return Some(cand);
                }
            }
        }
    }
    if let Some(path_var) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_var) {
            let cand = dir.join(BIN_NAME);
            if cand.is_file() {
                return Some(cand);
            }
        }
    }
    None
}

const MAX_FFMPEG_STDERR_BYTES: usize = 16 * 1024;

fn drain_bounded_reader<R: std::io::Read>(mut reader: R, max_bytes: usize) -> Vec<u8> {
    let mut captured = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) | Err(_) => break,
            Ok(n) => {
                if captured.len() < max_bytes {
                    let remaining = max_bytes - captured.len();
                    captured.extend_from_slice(&chunk[..n.min(remaining)]);
                }
            }
        }
    }
    captured
}

async fn transcode_voice_to_m4a(
    storage_root: &Path,
    input_bytes: Vec<u8>,
    container: VoiceAudioContainer,
) -> Result<Vec<u8>, String> {
    let ext = container.temp_input_ext().ok_or_else(|| {
        "Định dạng âm thanh không được hỗ trợ để chuyển đổi sang .m4a".to_string()
    })?;
    let ffmpeg_exe = resolve_ffmpeg_executable().ok_or_else(|| {
        "Trình duyệt WebView2 hiện tại ghi âm ở định dạng WebM/Ogg cần chuyển đổi sang .m4a, nhưng không tìm thấy FFmpeg trên máy. Vui lòng cập nhật Microsoft Edge WebView2 Runtime hoặc cài đặt FFmpeg vào PATH.".to_string()
    })?;

    let tmp_dir = storage_root.join("tmp_uploads");
    zalo_core::data_dir::ensure_private_dir(&tmp_dir)
        .map_err(|e| format!("Không tạo được thư mục chuyển đổi âm thanh tạm: {e}"))?;

    let now_ms = chrono_now_ms();
    let seq = STAGED_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let in_path = tmp_dir.join(format!("voice-in-{now_ms}-{pid}-{seq}.{ext}"));
    let out_path = tmp_dir.join(format!("voice-out-{now_ms}-{pid}-{seq}.m4a"));

    let m4a_bytes = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        use std::process::{Command, Stdio};

        let in_guard = TempFileGuard::new(in_path);
        let out_guard = TempFileGuard::new(out_path);

        std::fs::write(in_guard.path(), &input_bytes)
            .map_err(|e| format!("Không ghi được tệp âm thanh tạm: {e}"))?;

        let mut cmd = Command::new(&ffmpeg_exe);
        cmd.args([
            "-nostdin",
            "-hide_banner",
            "-loglevel",
            "error",
            "-y",
            "-i",
        ])
        .arg(in_guard.path())
        .args([
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            "64k",
            "-ac",
            "1",
            "-movflags",
            "+faststart",
        ])
        .arg(out_guard.path())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());

        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Không thể khởi chạy FFmpeg để chuyển đổi âm thanh: {e}"))?;

        let stderr_handle = child.stderr.take().map(|stderr| {
            std::thread::spawn(move || drain_bounded_reader(stderr, MAX_FFMPEG_STDERR_BYTES))
        });

        let deadline = Instant::now() + Duration::from_secs(30);
        let status = loop {
            match child.try_wait() {
                Ok(Some(status)) => break status,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        let _ = child.kill();
                        let _ = child.wait();
                        if let Some(h) = stderr_handle {
                            let _ = h.join();
                        }
                        return Err("Hết thời gian chuyển đổi tin nhắn thoại sang .m4a".into());
                    }
                    std::thread::sleep(Duration::from_millis(50));
                }
                Err(e) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    if let Some(h) = stderr_handle {
                        let _ = h.join();
                    }
                    return Err(format!("Lỗi theo dõi tiến trình FFmpeg: {e}"));
                }
            }
        };

        let err_bytes = stderr_handle
            .and_then(|h| h.join().ok())
            .unwrap_or_default();
        if !status.success() {
            let err_text = String::from_utf8_lossy(&err_bytes);
            let snippet = err_text.trim();
            if snippet.is_empty() {
                return Err(format!(
                    "Chuyển đổi âm thanh sang .m4a thất bại (mã thoát {status})"
                ));
            }
            let short: String = snippet.chars().take(200).collect();
            return Err(format!("Chuyển đổi âm thanh sang .m4a thất bại: {short}"));
        }

        let bytes = std::fs::read(out_guard.path())
            .map_err(|e| format!("Không đọc được tệp .m4a sau khi chuyển đổi: {e}"))?;
        drop(in_guard);
        drop(out_guard);
        Ok(bytes)
    })
    .await
    .map_err(|e| format!("Lỗi tác vụ chuyển đổi âm thanh: {e}"))??;

    messaging::validate_voice_bytes(&m4a_bytes).map_err(|e| e.to_string())?;
    if !is_m4a_mp4_audio_bytes(&m4a_bytes) {
        return Err("Tệp .m4a sau khi chuyển đổi không đúng định dạng MP4/M4A".into());
    }
    Ok(m4a_bytes)
}

#[tauri::command]
pub(crate) async fn message_send_voice(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    audio_base64: String,
    mime_type: String,
    duration_ms: Option<u64>,
) -> Result<MessageDto, String> {
    let tid_trimmed = thread_id.trim().to_string();
    if tid_trimmed.is_empty() {
        return Err("Thiếu mã hội thoại".into());
    }
    let _ = mime_type.trim();
    let auth_epoch = state.account.current_epoch();

    let raw_bytes = decode_voice_base64(&audio_base64)?;
    let container = sniff_voice_audio_container(&raw_bytes);
    let m4a_bytes = match container {
        VoiceAudioContainer::M4aMp4 => raw_bytes,
        VoiceAudioContainer::Webm | VoiceAudioContainer::Ogg | VoiceAudioContainer::Wav => {
            transcode_voice_to_m4a(&state.paths.root, raw_bytes, container).await?
        }
        VoiceAudioContainer::Unsupported => {
            return Err(
                "Định dạng âm thanh không được hỗ trợ (chỉ hỗ trợ M4A/MP4, WebM, Ogg hoặc WAV)"
                    .into(),
            );
        }
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy gửi tin nhắn thoại.".into());
    }

    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&tid_trimmed)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&tid_trimmed).unwrap_or(0);
        (kind, ttl)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };

    let msg = if sess_snapshot.is_authenticated() {
        match messaging::send_voice_bytes_with_duration_and_ttl(
            &sess_snapshot,
            &tid_trimmed,
            kind,
            &m4a_bytes,
            duration_ms,
            thread_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                eprintln!(
                    "[teza][voice] message_send_voice failed (thread={tid_trimmed}, size={}): {e}",
                    m4a_bytes.len()
                );
                if let Some(code) = expired_code(&e) {
                    let reason = format!(
                        "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                    );
                    clear_expired_session(
                        &app,
                        &state.session,
                        Some(&state.ws_task),
                        &state.paths,
                        Some(auth_epoch),
                        reason.clone(),
                        true,
                    )
                    .await;
                    return Err(reason);
                }
                return Err(format!("Gửi tin nhắn thoại thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: tid_trimmed.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "[Tin nhắn thoại]".into(),
            msg_type: "chat.voice".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some("voice.m4a".into()),
            duration_ms: duration_ms.filter(|&d| d > 0),
            ..Default::default()
        }
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tin nhắn thoại.".into());
    }

    let vault = state.media_vault.read().await.clone();
    let url_opt = msg.attachment_url.clone();
    if let Ok(obj) = vault
        .ingest_bytes(
            &state.store,
            &m4a_bytes,
            "voice",
            "audio/mp4",
            url_opt.as_deref(),
            Some((msg.thread_id.as_str(), msg.msg_id.as_str())),
            Some("voice.m4a"),
        )
        .await
    {
        if state.account.current_epoch() == auth_epoch && obj.cloud_file_id.is_none() {
            state.gdrive.notify_sync();
        }
    }

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tin nhắn thoại.".into());
    }

    let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
    let _ = app.emit("core://threads-updated", ());
    Ok(saved)
}

static STAGED_UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn sanitize_staged_upload_filename(raw: &str) -> String {
    let seg = raw
        .trim()
        .rsplit(['/', '\\'])
        .find(|part| !part.trim().is_empty())
        .unwrap_or("");
    let cleaned: String = seg
        .chars()
        .filter(|c| !c.is_control() && *c != '\0')
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        "clipboard.png".to_string()
    } else {
        trimmed.to_string()
    }
}

#[derive(Default)]
struct ActiveStagedState {
    active: HashSet<String>,
    deferred_aborts: HashSet<String>,
}

fn active_staged_state() -> &'static std::sync::Mutex<ActiveStagedState> {
    static STATE: OnceLock<std::sync::Mutex<ActiveStagedState>> = OnceLock::new();
    STATE.get_or_init(|| std::sync::Mutex::new(ActiveStagedState::default()))
}

pub(crate) fn prune_staged_raw_uploads_excluding(
    map: &mut HashMap<String, StagedRawUpload>,
    now_ms: i64,
    reserve_slot: bool,
    protected_ids: &HashSet<String>,
) -> Vec<PathBuf> {
    let mut evicted = Vec::new();
    let expired_keys: Vec<String> = map
        .iter()
        .filter(|(k, entry)| {
            !protected_ids.contains(*k)
                && now_ms.saturating_sub(entry.created_ms) > STAGED_RAW_UPLOAD_TTL_MS
        })
        .map(|(k, _)| k.clone())
        .collect();
    for key in expired_keys {
        if let Some(removed) = map.remove(&key) {
            evicted.push(removed.path);
        }
    }
    let limit = if reserve_slot {
        MAX_STAGED_RAW_UPLOADS.saturating_sub(1)
    } else {
        MAX_STAGED_RAW_UPLOADS
    };
    while map.len() > limit {
        let Some(oldest_key) = map
            .iter()
            .filter(|(k, _)| !protected_ids.contains(*k))
            .min_by_key(|(_, entry)| entry.created_ms)
            .map(|(k, _)| k.clone())
        else {
            break;
        };
        if let Some(removed) = map.remove(&oldest_key) {
            evicted.push(removed.path);
        }
    }
    evicted
}

pub(crate) fn prune_staged_raw_uploads(
    map: &mut HashMap<String, StagedRawUpload>,
    now_ms: i64,
    reserve_slot: bool,
) -> Vec<PathBuf> {
    let active_snapshot = {
        let state = active_staged_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        state.active.clone()
    };
    prune_staged_raw_uploads_excluding(map, now_ms, reserve_slot, &active_snapshot)
}

struct ActiveStagedSendGuard {
    stage_id: String,
    released: AtomicBool,
}

impl ActiveStagedSendGuard {
    fn try_acquire(stage_id: &str) -> Result<Self, String> {
        let mut st = active_staged_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if !st.active.insert(stage_id.to_string()) {
            return Err("Phiên tải tệp tạm đang được gửi, vui lòng đợi".into());
        }
        st.deferred_aborts.remove(stage_id);
        Ok(Self {
            stage_id: stage_id.to_string(),
            released: AtomicBool::new(false),
        })
    }

    fn release_and_take_deferred_abort(&self) -> bool {
        self.released.store(true, Ordering::Release);
        let mut st = active_staged_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        st.active.remove(&self.stage_id);
        st.deferred_aborts.remove(&self.stage_id)
    }
}

impl Drop for ActiveStagedSendGuard {
    fn drop(&mut self) {
        if self.released.load(Ordering::Acquire) {
            return;
        }
        let mut st = active_staged_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        st.active.remove(&self.stage_id);
        st.deferred_aborts.remove(&self.stage_id);
    }
}

pub(crate) enum StagedSendOutcome<'a> {
    Success,
    SessionExpired,
    AuthEpochChanged,
    ValidationError,
    SendError(&'a anyhow::Error),
}

pub(crate) fn finalize_staged_raw_upload_entry(
    map: &mut HashMap<String, StagedRawUpload>,
    stage_id: &str,
    keep_on_error: bool,
    now_ms: i64,
    outcome: StagedSendOutcome<'_>,
) -> Option<PathBuf> {
    let should_keep = match outcome {
        StagedSendOutcome::SendError(err) => {
            keep_on_error && !messaging::is_non_retryable_attachment_error(err)
        }
        StagedSendOutcome::Success
        | StagedSendOutcome::SessionExpired
        | StagedSendOutcome::AuthEpochChanged
        | StagedSendOutcome::ValidationError => false,
    };
    if should_keep {
        if let Some(entry) = map.get_mut(stage_id) {
            entry.created_ms = now_ms;
        }
        return None;
    }
    map.remove(stage_id).map(|entry| entry.path)
}

async fn wait_for_cancel_flag(flag: &AtomicBool) {
    while !flag.load(Ordering::Acquire) {
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_raw_bytes_attachment_inner(
    app: &AppHandle,
    state: &State<'_, AppState>,
    thread_id: String,
    file_name: String,
    caption: String,
    bytes: Vec<u8>,
    attempt: usize,
    upload_id: Option<String>,
    client_id: Option<u64>,
) -> Result<MessageDto, String> {
    let tid_trimmed = thread_id.trim().to_string();
    if tid_trimmed.is_empty() {
        return Err("Thiếu mã hội thoại".into());
    }
    if bytes.is_empty() {
        return Err("Dữ liệu tệp đính kèm trống".into());
    }
    messaging::validate_attachment_size(bytes.len() as u64).map_err(|e| e.to_string())?;
    let safe_name = sanitize_staged_upload_filename(&file_name);

    let clean_upload_id = upload_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (cancel_guard, cancel_flag) = if let Some(ref uid) = clean_upload_id {
        let (guard, flag) =
            UploadCancelGuard::register(state.upload_cancel_flags.clone(), uid.clone()).await;
        (Some(guard), Some(flag))
    } else {
        (None, None)
    };

    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&tid_trimmed)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&tid_trimmed).unwrap_or(0);
        (kind, ttl)
    };
    let auth_epoch = state.account.current_epoch();
    let mut sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    maybe_refresh_session_for_attachment_retry(state, auth_epoch, attempt, &mut sess_snapshot)
        .await;

    let send_opts = messaging::AttachmentSendOptions {
        max_retries: 0,
        host_offset: attempt,
        allow_single_shot_fallback: attempt >= 2,
        client_id,
        album: None,
    };

    let send_result = if sess_snapshot.is_authenticated() {
        if let Some(ref uid) = clean_upload_id {
            let progress_cb = make_upload_progress_callback(
                app.clone(),
                Some(uid.clone()),
                tid_trimmed.clone(),
                safe_name.clone(),
            );
            let tmp_dir = state.paths.root.join("tmp_uploads");
            let temp_written = if zalo_core::data_dir::ensure_private_dir(&tmp_dir).is_ok() {
                let seq = STAGED_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
                let tmp_path = tmp_dir.join(format!(
                    "raw-{}-{}-{seq}.part",
                    chrono_now_ms(),
                    std::process::id()
                ));
                match tokio::fs::write(&tmp_path, &bytes).await {
                    Ok(()) => Some(TempFileGuard::new(tmp_path)),
                    Err(_) => {
                        let _ = tokio::fs::remove_file(&tmp_path).await;
                        None
                    }
                }
            } else {
                None
            };

            if let Some(tmp_guard) = temp_written {
                let res = messaging::send_attachment_file_named_with_progress_and_ttl(
                    &sess_snapshot,
                    &tid_trimmed,
                    kind,
                    tmp_guard.path(),
                    &safe_name,
                    &caption,
                    None,
                    send_opts,
                    thread_ttl_ms,
                    cancel_flag,
                    progress_cb,
                )
                .await;
                let _ = tokio::fs::remove_file(tmp_guard.path()).await;
                drop(tmp_guard);
                res
            } else {
                let total_bytes = bytes.len() as u64;
                progress_cb(0, total_bytes, "uploading");
                let res = if let Some(ref flag) = cancel_flag {
                    tokio::select! {
                        biased;
                        _ = wait_for_cancel_flag(flag) => {
                            Err(anyhow::anyhow!(messaging::UPLOAD_CANCELLED_ERR))
                        }
                        r = messaging::send_attachment_bytes_with_options_and_ttl(
                            &sess_snapshot,
                            &tid_trimmed,
                            kind,
                            &safe_name,
                            &bytes,
                            &caption,
                            send_opts,
                            thread_ttl_ms,
                        ) => r,
                    }
                } else {
                    messaging::send_attachment_bytes_with_options_and_ttl(
                        &sess_snapshot,
                        &tid_trimmed,
                        kind,
                        &safe_name,
                        &bytes,
                        &caption,
                        send_opts,
                        thread_ttl_ms,
                    )
                    .await
                };
                if res.is_ok() {
                    progress_cb(total_bytes, total_bytes, "finalizing");
                }
                res
            }
        } else {
            messaging::send_attachment_bytes_with_options_and_ttl(
                &sess_snapshot,
                &tid_trimmed,
                kind,
                &safe_name,
                &bytes,
                &caption,
                send_opts,
                thread_ttl_ms,
            )
            .await
        }
    } else {
        Ok(local_demo_attachment_message(
            &tid_trimmed,
            &safe_name,
            &caption,
        ))
    };

    if let Some(guard) = cancel_guard {
        guard.cleanup().await;
    }

    let msg = match send_result {
        Ok(m) => m,
        Err(e) => {
            if messaging::is_upload_cancelled_error(&e) {
                return Err(messaging::UPLOAD_CANCELLED_ERR.to_string());
            }
            eprintln!(
                "[litechat][attachment] send_raw_bytes_attachment failed (attempt={}, size={}): {e}",
                attempt,
                bytes.len()
            );
            if let Some(code) = expired_code(&e) {
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            return Err(format!("Gửi tệp thất bại: {e}"));
        }
    };

    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
    }

    let vault = state.media_vault.read().await.clone();
    let media_kind = infer_media_kind_for_attachment(&safe_name, &msg.msg_type);
    let mime = infer_mime_from_filename_and_bytes(&safe_name, Some(&bytes));
    let url_opt = msg.attachment_url.clone();
    let tid = msg.thread_id.clone();
    let mid = msg.msg_id.clone();
    let orig_name = msg
        .attachment_name
        .clone()
        .or_else(|| Some(safe_name.clone()));

    let ingest_sync = media_kind == "image" || bytes.len() <= 25 * 1024 * 1024;
    if ingest_sync {
        if let Ok(obj) = vault
            .ingest_bytes(
                &state.store,
                &bytes,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if state.account.current_epoch() == auth_epoch && obj.cloud_file_id.is_none() {
                state.gdrive.notify_sync();
            }
        }
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
        }
        let saved = persist_and_emit_sent_message(app, state, msg).await?;
        dispatch_file_companion_caption(
            app,
            state,
            &sess_snapshot,
            &tid_trimmed,
            kind,
            &saved.msg_type,
            &caption,
        )
        .await?;
        return Ok(saved);
    }

    let saved = persist_and_emit_sent_message(app, state, msg).await?;
    let store_arc = state.store.clone();
    let gdrive_arc = state.gdrive.clone();
    let account_epoch_arc = state.account.account_epoch.clone();
    tauri::async_runtime::spawn(async move {
        if account_epoch_arc.load(Ordering::Acquire) != auth_epoch {
            return;
        }
        if let Ok(obj) = vault
            .ingest_bytes(
                &store_arc,
                &bytes,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((tid.as_str(), mid.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if account_epoch_arc.load(Ordering::Acquire) == auth_epoch && obj.cloud_file_id.is_none()
            {
                gdrive_arc.notify_sync();
            }
        }
    });
    dispatch_file_companion_caption(
        app,
        state,
        &sess_snapshot,
        &tid_trimmed,
        kind,
        &saved.msg_type,
        &caption,
    )
    .await?;

    Ok(saved)
}

#[tauri::command]
pub(crate) async fn message_send_raw_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<MessageDto, String> {
    let thread_id = header_value_utf8(request.headers(), "x-thread-id")
        .filter(|s| !s.trim().is_empty())
        .ok_or_else(|| "Thiếu x-thread-id".to_string())?;
    let file_name = header_value_utf8(request.headers(), "x-file-name")
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "clipboard.png".to_string());
    let caption = header_value_utf8(request.headers(), "x-caption").unwrap_or_default();
    let attempt = header_value_utf8(request.headers(), "x-attempt")
        .and_then(|v| v.trim().parse::<usize>().ok())
        .unwrap_or(0);
    let upload_id = header_value_utf8(request.headers(), "x-upload-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let client_id = header_value_utf8(request.headers(), "x-client-id")
        .and_then(|v| v.trim().parse::<u64>().ok())
        .filter(|&n| n > 0);

    let bytes =
        extract_invoke_body_bytes(request.body(), messaging::MAX_ATTACHMENT_BYTES as usize)?
            .into_owned();
    send_raw_bytes_attachment_inner(
        &app, &state, thread_id, file_name, caption, bytes, attempt, upload_id, client_id,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_base64_attachment(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    file_name: String,
    caption: String,
    data_base64: String,
    attempt: Option<usize>,
    upload_id: Option<String>,
    client_id: Option<u64>,
) -> Result<MessageDto, String> {
    let trimmed = data_base64.trim();
    if trimmed.is_empty() {
        return Err("Dữ liệu tệp đính kèm trống".into());
    }
    let max_b64_len = (messaging::MAX_ATTACHMENT_BYTES as usize)
        .div_ceil(3)
        .saturating_mul(4);
    if trimmed.len() > max_b64_len {
        return Err("Tệp vượt quá giới hạn kích thước cho phép".into());
    }
    let bytes = B64_STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Dữ liệu tệp base64 không hợp lệ: {e}"))?;
    if bytes.is_empty() {
        return Err("Dữ liệu tệp đính kèm trống".into());
    }
    send_raw_bytes_attachment_inner(
        &app,
        &state,
        thread_id,
        file_name,
        caption,
        bytes,
        attempt.unwrap_or(0),
        upload_id,
        client_id,
    )
    .await
}

#[tauri::command]
pub(crate) async fn raw_attachment_stage_begin(
    state: State<'_, AppState>,
    file_name: String,
) -> Result<String, String> {
    let safe_name = sanitize_staged_upload_filename(&file_name);
    let tmp_dir = state.paths.root.join("tmp_uploads");
    zalo_core::data_dir::ensure_private_dir(&tmp_dir)
        .map_err(|e| format!("Không tạo được thư mục tải tệp tạm: {e}"))?;

    let now_ms = chrono_now_ms();
    let seq = STAGED_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let upload_id = format!("up-{now_ms}-{}-{seq}", std::process::id());
    let tmp_path = tmp_dir.join(format!("{upload_id}.part"));

    tokio::fs::OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&tmp_path)
        .await
        .map_err(|e| format!("Không tạo được tệp tạm tải lên: {e}"))?;

    let evicted_paths = {
        let mut map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let evicted = prune_staged_raw_uploads(&mut map, now_ms, true);
        map.insert(
            upload_id.clone(),
            StagedRawUpload {
                path: tmp_path,
                file_name: safe_name,
                bytes_written: 0,
                created_ms: now_ms,
            },
        );
        evicted
    };

    for path in evicted_paths {
        let _ = tokio::fs::remove_file(path).await;
    }

    Ok(upload_id)
}

#[tauri::command]
pub(crate) async fn raw_attachment_stage_chunk(
    state: State<'_, AppState>,
    upload_id: String,
    chunk_base64: String,
) -> Result<u64, String> {
    let clean_id = upload_id.trim();
    if clean_id.is_empty() {
        return Err("Thiếu mã phiên tải tệp tạm".into());
    }
    let trimmed = chunk_base64.trim();
    const RAW_STAGE_CHUNK_MAX_BYTES: usize = 16 * 1024 * 1024;
    let max_b64_len = RAW_STAGE_CHUNK_MAX_BYTES
        .div_ceil(3)
        .saturating_mul(4);
    if trimmed.len() > max_b64_len {
        return Err("Phần dữ liệu tệp trong một lần ghi vượt quá 16 MiB".into());
    }
    let chunk = B64_STANDARD
        .decode(trimmed)
        .map_err(|e| format!("Phần dữ liệu base64 không hợp lệ: {e}"))?;

    let (staged_path, current_bytes) = {
        let map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        {
            let active_st = active_staged_state()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if active_st.active.contains(clean_id) {
                return Err("Phiên tải tệp tạm đang được gửi, không thể ghi thêm dữ liệu".into());
            }
        }
        let entry = map
            .get(clean_id)
            .ok_or_else(|| "Không tìm thấy phiên tải tệp tạm".to_string())?;
        (entry.path.clone(), entry.bytes_written)
    };

    let chunk_len = chunk.len() as u64;
    let _ = current_bytes
        .checked_add(chunk_len)
        .ok_or_else(|| "Kích thước tệp vượt quá giới hạn u64".to_string())?;

    if chunk.is_empty() {
        return Ok(current_bytes);
    }

    let mut file = tokio::fs::OpenOptions::new()
        .write(true)
        .append(true)
        .open(&staged_path)
        .await
        .map_err(|e| format!("Không mở được tệp tạm để ghi dữ liệu: {e}"))?;
    file.write_all(&chunk)
        .await
        .map_err(|e| format!("Không ghi được dữ liệu tệp tạm: {e}"))?;
    file.flush()
        .await
        .map_err(|e| format!("Không đồng bộ được dữ liệu tệp tạm: {e}"))?;
    drop(file);

    let updated_total = {
        let mut map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(clean_id) else {
            return Err("Phiên tải tệp tạm đã kết thúc hoặc bị hủy".into());
        };
        let next = entry.bytes_written.saturating_add(chunk_len);
        entry.bytes_written = next;
        next
    };

    Ok(updated_total)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn raw_attachment_stage_send(
    app: AppHandle,
    state: State<'_, AppState>,
    upload_id: String,
    thread_id: String,
    caption: String,
    attempt: Option<usize>,
    client_id: Option<u64>,
    progress_upload_id: Option<String>,
    keep_on_error: Option<bool>,
    album: Option<zalo_core::chat::PhotoAlbumBundle>,
    video_duration_ms: Option<u64>,
    video_width: Option<u32>,
    video_height: Option<u32>,
    video_thumb_base64: Option<String>,
) -> Result<MessageDto, String> {
    let tid_trimmed = thread_id.trim().to_string();
    if tid_trimmed.is_empty() {
        return Err("Thiếu mã hội thoại".into());
    }
    let clean_id = upload_id.trim();
    if clean_id.is_empty() {
        return Err("Thiếu mã phiên tải tệp tạm".into());
    }
    let keep_on_error_flag = keep_on_error.unwrap_or(false);

    let active_guard = ActiveStagedSendGuard::try_acquire(clean_id)?;

    let (staged_path, staged_file_name, staged_bytes_written) = {
        let map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let entry = map
            .get(clean_id)
            .ok_or_else(|| "Không tìm thấy phiên tải tệp tạm".to_string())?;
        (entry.path.clone(), entry.file_name.clone(), entry.bytes_written)
    };

    let finalize_entry = |outcome: StagedSendOutcome<'_>| -> Option<PathBuf> {
        let mut map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let deferred_abort = active_guard.release_and_take_deferred_abort();
        let effective_keep = keep_on_error_flag && !deferred_abort;
        let removed = finalize_staged_raw_upload_entry(
            &mut map,
            clean_id,
            effective_keep,
            chrono_now_ms(),
            outcome,
        );
        if removed.is_some() {
            removed
        } else if !map.contains_key(clean_id) {
            Some(staged_path.clone())
        } else {
            None
        }
    };

    if staged_bytes_written == 0 {
        if let Some(path) = finalize_entry(StagedSendOutcome::ValidationError) {
            let _ = tokio::fs::remove_file(path).await;
        }
        return Err("Dữ liệu tệp đính kèm trống".into());
    }
    if let Err(e) = messaging::validate_attachment_size(staged_bytes_written) {
        if let Some(path) = finalize_entry(StagedSendOutcome::ValidationError) {
            let _ = tokio::fs::remove_file(path).await;
        }
        return Err(e.to_string());
    }

    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&tid_trimmed)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&tid_trimmed).unwrap_or(0);
        (kind, ttl)
    };
    let auth_epoch = state.account.current_epoch();
    let attempt_idx = attempt.unwrap_or(0);
    let mut sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    maybe_refresh_session_for_attachment_retry(&state, auth_epoch, attempt_idx, &mut sess_snapshot)
        .await;

    let effective_progress_id = progress_upload_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(clean_id)
        .to_string();
    let (cancel_guard, cancel_flag) = UploadCancelGuard::register(
        state.upload_cancel_flags.clone(),
        effective_progress_id.clone(),
    )
    .await;

    let is_video_staged = album.is_none() && is_video_file_name(&staged_file_name);
    let send_opts = messaging::AttachmentSendOptions {
        max_retries: 0,
        host_offset: attempt_idx,
        allow_single_shot_fallback: attempt_idx >= 2,
        client_id,
        album,
    };

    let progress_cb = make_upload_progress_callback(
        app.clone(),
        Some(effective_progress_id),
        tid_trimmed.clone(),
        staged_file_name.clone(),
    );

    let send_result = if is_video_staged {
        let (mut thumb_bytes, mut thumb_mime) =
            decode_video_thumb_base64(video_thumb_base64.as_deref());
        let mut eff_duration_ms = video_duration_ms.unwrap_or(0);
        let mut eff_width = video_width.unwrap_or(0);
        let mut eff_height = video_height.unwrap_or(0);
        if eff_duration_ms == 0 || eff_width == 0 || eff_height == 0 {
            if let Some((ff_dur, ff_w, ff_h)) = probe_video_meta_with_ffmpeg(&staged_path).await {
                if eff_duration_ms == 0 && ff_dur > 0 {
                    eff_duration_ms = ff_dur;
                }
                if eff_width == 0 && ff_w > 0 {
                    eff_width = ff_w;
                }
                if eff_height == 0 && ff_h > 0 {
                    eff_height = ff_h;
                }
            }
        }
        if thumb_bytes.is_none() {
            if let Some(ff_thumb) =
                extract_video_thumb_with_ffmpeg(&state.paths.root, &staged_path).await
            {
                thumb_bytes = Some(ff_thumb);
                thumb_mime = Some("image/jpeg".to_string());
            }
        }
        let video_meta = messaging::VideoSendMeta {
            duration_ms: eff_duration_ms.max(1),
            width: eff_width,
            height: eff_height,
            thumb_bytes,
            thumb_mime,
            caption: caption.clone(),
            client_id: client_id.filter(|&c| c > 0),
        };
        if sess_snapshot.is_authenticated() {
            messaging::send_video_file_with_progress_and_ttl(
                &sess_snapshot,
                &tid_trimmed,
                kind,
                &staged_path,
                &staged_file_name,
                video_meta,
                thread_ttl_ms,
                Some(cancel_flag),
                progress_cb,
            )
            .await
        } else {
            Ok(MessageDto {
                msg_id: format!("local-video-{}", chrono_now_ms()),
                thread_id: tid_trimmed.clone(),
                sender_id: "me".into(),
                sender_name: "Bạn".into(),
                text: if caption.trim().is_empty() {
                    "[Video]".into()
                } else {
                    caption.trim().to_string()
                },
                msg_type: "chat.video.msg".into(),
                ts: chrono_now_ms(),
                is_outgoing: true,
                attachment_name: Some(staged_file_name.clone()),
                duration_ms: Some(video_meta.duration_ms),
                ttl_ms: thread_ttl_ms,
                ..Default::default()
            })
        }
    } else if sess_snapshot.is_authenticated() {
        messaging::send_attachment_file_named_with_progress_and_ttl(
            &sess_snapshot,
            &tid_trimmed,
            kind,
            &staged_path,
            &staged_file_name,
            &caption,
            None,
            send_opts,
            thread_ttl_ms,
            Some(cancel_flag),
            progress_cb,
        )
        .await
    } else {
        Ok(local_demo_attachment_message(
            &tid_trimmed,
            &staged_file_name,
            &caption,
        ))
    };

    cancel_guard.cleanup().await;

    let msg = match send_result {
        Ok(m) => m,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                if let Some(path) = finalize_entry(StagedSendOutcome::SessionExpired) {
                    let _ = tokio::fs::remove_file(path).await;
                }
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    &app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    Some(auth_epoch),
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            if let Some(path) = finalize_entry(StagedSendOutcome::SendError(&e)) {
                let _ = tokio::fs::remove_file(path).await;
            }
            if messaging::is_upload_cancelled_error(&e) {
                return Err(messaging::UPLOAD_CANCELLED_ERR.to_string());
            }
            eprintln!(
                "[litechat][attachment] raw_attachment_stage_send failed (attempt={}, size={}): {e}",
                attempt_idx, staged_bytes_written
            );
            return Err(format!("Gửi tệp thất bại: {e}"));
        }
    };

    if state.account.current_epoch() != auth_epoch {
        if let Some(path) = finalize_entry(StagedSendOutcome::AuthEpochChanged) {
            let _ = tokio::fs::remove_file(path).await;
        }
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
    }

    if should_auto_ingest_outgoing_attachment(staged_bytes_written) {
        let head_probe = {
            let mut buf = [0u8; 64];
            match tokio::fs::File::open(&staged_path).await {
                Ok(mut f) => {
                    use tokio::io::AsyncReadExt;
                    let n = f.read(&mut buf).await.unwrap_or(0);
                    buf[..n].to_vec()
                }
                Err(_) => Vec::new(),
            }
        };
        let vault = state.media_vault.read().await.clone();
        let media_kind = infer_media_kind_for_attachment(&staged_file_name, &msg.msg_type);
        let mime = infer_mime_from_filename_and_bytes(
            &staged_file_name,
            (!head_probe.is_empty()).then_some(head_probe.as_slice()),
        );
        let url_opt = msg.attachment_url.clone();
        let orig_name = msg
            .attachment_name
            .clone()
            .or_else(|| Some(staged_file_name.clone()));
        if let Ok(obj) = vault
            .ingest_local_file(
                &state.store,
                &staged_path,
                media_kind,
                mime,
                url_opt.as_deref(),
                Some((msg.thread_id.as_str(), msg.msg_id.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if state.account.current_epoch() == auth_epoch && obj.cloud_file_id.is_none() {
                state.gdrive.notify_sync();
            }
        }
    }

    if state.account.current_epoch() != auth_epoch {
        if let Some(path) = finalize_entry(StagedSendOutcome::AuthEpochChanged) {
            let _ = tokio::fs::remove_file(path).await;
        }
        return Err("Phiên đăng nhập đã thay đổi, hủy lưu tệp đính kèm.".into());
    }

    if let Some(path) = finalize_entry(StagedSendOutcome::Success) {
        let _ = tokio::fs::remove_file(path).await;
    }

    let saved = persist_and_emit_sent_message(&app, &state, msg).await?;

    dispatch_file_companion_caption(
        &app,
        &state,
        &sess_snapshot,
        &tid_trimmed,
        kind,
        &saved.msg_type,
        &caption,
    )
    .await?;

    Ok(saved)
}

#[tauri::command]
pub(crate) async fn raw_attachment_stage_abort(
    state: State<'_, AppState>,
    upload_id: String,
) -> Result<(), String> {
    let clean_id = upload_id.trim();
    if clean_id.is_empty() {
        return Ok(());
    }
    let removed = {
        let mut map = state
            .staged_raw_uploads
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let mut active_st = active_staged_state()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if active_st.active.contains(clean_id) {
            active_st.deferred_aborts.insert(clean_id.to_string());
            None
        } else {
            map.remove(clean_id)
        }
    };
    if let Some(staged) = removed {
        let _ = tokio::fs::remove_file(staged.path).await;
    }
    Ok(())
}

pub(crate) const MEDIA_PROTOCOL_RANGE_WINDOW_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const MEDIA_PROTOCOL_MAX_EXPLICIT_RANGE_BYTES: u64 = 8 * 1024 * 1024;
pub(crate) const MEDIA_PROTOCOL_DIRECT_FULL_MAX_BYTES: u64 = 8 * 1024 * 1024;
pub(crate) const MEDIA_PROTOCOL_IMAGE_FULL_MAX_BYTES: u64 = 64 * 1024 * 1024;
pub(crate) const VAULT_PROBE_WINDOW_BYTES: u64 = 65_536;

fn default_true_dto() -> bool {
    true
}

fn default_auto_download_max_mb_dto() -> u64 {
    zalo_core::media_vault::DEFAULT_AUTO_DOWNLOAD_MAX_MB
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct MediaVaultConfigDto {
    pub custom_vault_dir: Option<String>,
    pub active_vault_dir: String,
    pub quota_mb: u64,
    pub encrypt_at_rest: bool,
    pub auto_cache_images: bool,
    pub auto_cache_voice: bool,
    pub auto_cache_video_files: bool,
    #[serde(default = "default_true_dto")]
    pub auto_download_files: bool,
    #[serde(default = "default_auto_download_max_mb_dto")]
    pub auto_download_max_mb: u64,
    #[serde(default)]
    pub auto_download_dir: Option<String>,
    #[serde(default)]
    pub active_auto_download_dir: String,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct MessageSavedPathEvent {
    pub thread_id: String,
    pub msg_id: String,
    pub saved_path: String,
}

pub(crate) fn resolve_auto_download_dir(cfg: &MediaVaultConfig, paths: &StoragePaths) -> PathBuf {
    if let Some(custom) = cfg
        .auto_download_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(custom);
        if p.is_absolute() {
            return p;
        }
    }
    paths.default_auto_download_dir()
}

pub(crate) fn media_vault_config_to_dto(
    cfg: &MediaVaultConfig,
    active_dir: &Path,
    paths: &StoragePaths,
) -> MediaVaultConfigDto {
    let display = file_dialog::normalize_os_display_path(active_dir);
    let active_auto_dl =
        file_dialog::normalize_os_display_path(&resolve_auto_download_dir(cfg, paths));
    MediaVaultConfigDto {
        custom_vault_dir: cfg.custom_vault_dir.clone(),
        active_vault_dir: display.to_string_lossy().into_owned(),
        quota_mb: cfg.quota_mb,
        encrypt_at_rest: cfg.encrypt_at_rest,
        auto_cache_images: cfg.auto_cache_images,
        auto_cache_voice: cfg.auto_cache_voice,
        auto_cache_video_files: cfg.auto_cache_video_files,
        auto_download_files: cfg.auto_download_files,
        auto_download_max_mb: zalo_core::media_vault::clamp_auto_download_max_mb(
            cfg.auto_download_max_mb,
        ),
        auto_download_dir: cfg.auto_download_dir.clone(),
        active_auto_download_dir: active_auto_dl.to_string_lossy().into_owned(),
    }
}

pub(crate) fn is_teza_inline_xml_table_name(file_name: Option<&str>) -> bool {
    let Some(raw) = file_name.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    lower.ends_with(".xml")
        && (lower.starts_with("bang_excel_") || lower.starts_with("teza_table_"))
}

pub(crate) fn auto_download_max_bytes(cfg: &MediaVaultConfig) -> u64 {
    zalo_core::media_vault::clamp_auto_download_max_mb(cfg.auto_download_max_mb)
        .saturating_mul(1024 * 1024)
}

pub(crate) fn should_auto_download_incoming_file(
    cfg: &MediaVaultConfig,
    file_name: Option<&str>,
    url: &str,
    known_size_bytes: Option<u64>,
) -> bool {
    if !cfg.auto_download_files {
        return false;
    }
    let max_bytes = auto_download_max_bytes(cfg);
    if max_bytes == 0 {
        return false;
    }
    if let Some(sz) = known_size_bytes {
        if sz == 0 || sz > max_bytes {
            return false;
        }
    }
    if is_teza_inline_xml_table_name(file_name) {
        return false;
    }
    if let Some(name) = file_name.map(str::trim).filter(|s| !s.is_empty()) {
        if file_dialog::is_dangerous_executable_ext(Path::new(name)) {
            return false;
        }
    }
    if let Some(url_ext) = file_dialog::extract_extension_from_url(url) {
        let probe = format!("probe.{url_ext}");
        if file_dialog::is_dangerous_executable_ext(Path::new(&probe)) {
            return false;
        }
    }
    true
}

static AUTO_DOWNLOAD_SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
static AUTO_DOWNLOAD_PATH_LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
static AUTO_DOWNLOAD_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

fn auto_download_semaphore() -> Arc<tokio::sync::Semaphore> {
    AUTO_DOWNLOAD_SEM
        .get_or_init(|| Arc::new(tokio::sync::Semaphore::new(2)))
        .clone()
}

fn auto_download_path_lock() -> &'static tokio::sync::Mutex<()> {
    AUTO_DOWNLOAD_PATH_LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

#[derive(Debug, Clone)]
pub(crate) struct AutoDownloadFileJob {
    pub url: String,
    pub file_name: Option<String>,
    pub known_size_bytes: Option<u64>,
    pub thread_id: String,
    pub msg_id: String,
}

pub(crate) async fn auto_download_incoming_file(
    app: AppHandle,
    vault: Arc<MediaVault>,
    sess: zalo_core::session::Session,
    store_arc: Arc<tokio::sync::Mutex<zalo_core::store::MessageStore>>,
    expected_epoch: Option<u64>,
    job: AutoDownloadFileJob,
) {
    let sem = auto_download_semaphore();
    let Ok(_permit) = sem.acquire_owned().await else {
        return;
    };

    let epoch_matches = |app_ref: &AppHandle| -> bool {
        app_ref
            .try_state::<AppState>()
            .map(|st| expected_epoch.is_none_or(|exp| st.account.current_epoch() == exp))
            .unwrap_or(false)
    };
    if !epoch_matches(&app)
        || zalo_core::network_health::global_network_health().is_slow()
    {
        return;
    }

    let cfg = vault.config();
    if !should_auto_download_incoming_file(
        &cfg,
        job.file_name.as_deref(),
        &job.url,
        job.known_size_bytes,
    ) {
        return;
    }
    let max_bytes = auto_download_max_bytes(&cfg);

    {
        let store = store_arc.lock().await;
        if let Ok(Some(existing)) = store.get_message_saved_path(&job.thread_id, &job.msg_id) {
            if Path::new(&existing).is_file() {
                return;
            }
        }
    }

    let obj = match vault
        .ensure_cached_url_with_priority(
            &sess,
            &store_arc,
            &job.url,
            "file",
            Some((job.thread_id.as_str(), job.msg_id.as_str())),
            Some(max_bytes),
            zalo_core::media_vault::DownloadPriority::Background,
            |_, _| {},
        )
        .await
    {
        Ok(obj) => obj,
        Err(_) => return,
    };

    if !epoch_matches(&app) || obj.size_bytes == 0 || obj.size_bytes > max_bytes {
        return;
    }

    let raw_name = job
        .file_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            job.url
                .split('?')
                .next()
                .and_then(|s| s.rsplit('/').next())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        })
        .unwrap_or_else(|| format!("file_{}", job.msg_id));
    let safe_base = sanitize_batch_file_name(&raw_name, 1);
    let final_name = append_mime_ext_if_missing(&safe_base, &obj.mime);

    if file_dialog::is_dangerous_executable_ext(Path::new(&final_name)) {
        return;
    }

    let Some(paths) = app.try_state::<AppState>().map(|st| st.paths.clone()) else {
        return;
    };
    let dest_dir = resolve_auto_download_dir(&cfg, &paths);
    if tokio::fs::create_dir_all(&dest_dir).await.is_err() {
        return;
    }

    let tmp_seq = AUTO_DOWNLOAD_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_path = dest_dir.join(format!(".teza-autodl-{}-{tmp_seq}.tmp", std::process::id()));
    if vault.export_to_path(&obj, &tmp_path).await.is_err() {
        let _ = tokio::fs::remove_file(&tmp_path).await;
        return;
    }

    let target = {
        let _path_guard = auto_download_path_lock().lock().await;
        let mut reserved = HashSet::new();
        let chosen = allocate_unique_batch_path(&dest_dir, &final_name, &mut reserved);
        if tokio::fs::rename(&tmp_path, &chosen).await.is_err() {
            let _ = tokio::fs::remove_file(&tmp_path).await;
            return;
        }
        chosen
    };

    #[cfg(target_os = "windows")]
    if should_apply_mark_of_the_web(&target) {
        let ads_path = mark_of_the_web_ads_path(&target);
        let _ = tokio::fs::write(&ads_path, b"[ZoneTransfer]\r\nZoneId=3\r\n").await;
    }

    let display_path = file_dialog::normalize_os_display_path(&target)
        .to_string_lossy()
        .into_owned();

    if !epoch_matches(&app) {
        return;
    }

    if let Some(st) = app.try_state::<AppState>() {
        {
            let mut recent = st.recent_saved_files.lock().await;
            record_recent_saved_file(&mut recent, &target);
        }
        {
            let store = store_arc.lock().await;
            if epoch_matches(&app) {
                let _ = store.set_message_saved_path(&job.thread_id, &job.msg_id, &display_path);
            }
        }
        if obj.cloud_file_id.is_none() {
            st.gdrive.notify_sync();
        }
    }

    let _ = app.emit(
        "core://message-saved-path",
        MessageSavedPathEvent {
            thread_id: job.thread_id,
            msg_id: job.msg_id,
            saved_path: display_path,
        },
    );
}

pub(crate) fn validate_custom_vault_dir(raw: Option<String>) -> Result<Option<String>, String> {
    let Some(trimmed) = raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if trimmed.contains('\0') || trimmed.chars().any(char::is_control) {
        return Err("Đường dẫn thư mục lưu trữ chứa ký tự không hợp lệ".into());
    }
    let path = PathBuf::from(&trimmed);
    if !path.is_absolute() {
        return Err(
            "Đường dẫn thư mục lưu trữ phải là đường dẫn tuyệt đối (ví dụ: E:\\TezaMedia)".into(),
        );
    }
    if path.exists() {
        if !path.is_dir() {
            return Err("Đường dẫn đã chọn là tệp tin, không phải thư mục".into());
        }
    } else {
        std::fs::create_dir_all(&path)
            .map_err(|e| format!("Không tạo được thư mục lưu trữ: {e}"))?;
    }
    let display = file_dialog::normalize_os_display_path(&path);
    Ok(Some(display.to_string_lossy().into_owned()))
}

pub(crate) fn open_media_vault_with_fallback(
    paths: &StoragePaths,
    uid: Option<&str>,
    cfg: MediaVaultConfig,
) -> MediaVault {
    match MediaVault::open(paths, uid, cfg.clone()) {
        Ok(vault) => vault,
        Err(first_err) => {
            if cfg.custom_vault_dir.is_some() {
                eprintln!(
                    "[teza][media_vault] Failed to open custom vault dir {:?} ({first_err}); falling back to default media directory",
                    cfg.custom_vault_dir
                );
                let mut fallback_cfg = cfg.clone();
                fallback_cfg.custom_vault_dir = None;
                if let Ok(vault) = MediaVault::open(paths, uid, fallback_cfg) {
                    return vault;
                }
            }
            let ts = chrono_now_ms().max(1);
            eprintln!(
                "[teza][media_vault] Default media vault open failed ({first_err}); falling back to temporary media directory"
            );
            let tmp_root = std::env::temp_dir().join(format!("teza_recovery_media_{ts}"));
            let fallback_paths =
                StoragePaths::from_dir(&tmp_root).unwrap_or_else(|_| paths.clone());
            let mut safe_cfg = cfg;
            safe_cfg.custom_vault_dir = None;
            MediaVault::open(&fallback_paths, uid, safe_cfg)
                .expect("Failed to open fallback media vault")
        }
    }
}

pub(crate) async fn rebind_media_vault_unlocked(
    media_vault_lock: &Arc<RwLock<Arc<MediaVault>>>,
    paths: &StoragePaths,
    uid: Option<&str>,
) {
    let cfg = MediaVaultConfig::load_from_file(&paths.media_config_file());
    let next = Arc::new(open_media_vault_with_fallback(paths, uid, cfg));
    let mut guard = media_vault_lock.write().await;
    *guard = next;
}

pub(crate) fn classify_ws_auto_cache_kind(msg_type: &str) -> Option<&'static str> {
    let lower = msg_type.trim().to_ascii_lowercase();
    match lower.as_str() {
        "chat.photo" | "photo" | "2" | "11" | "32" | "chat.doodle" | "doodle" | "5" | "37"
        | "chat.gif" | "gif" | "7" | "49" | "chat.sticker" | "sticker" | "4" | "13" | "35"
        | "36" => Some("image"),
        "chat.voice" | "voice" | "chat.audio" | "audio" | "3" | "31" => Some("audio"),
        "chat.video" | "video" | "chat.video.msg" | "18" | "44" => Some("video"),
        "chat.file" | "file" | "19" | "22" | "46" | "share.file" | "group.file" => Some("file"),
        _ => None,
    }
}

pub(crate) fn should_auto_cache_kind(cfg: &MediaVaultConfig, kind: &str) -> bool {
    match kind {
        "image" => cfg.auto_cache_images,
        "audio" => cfg.auto_cache_voice,
        "video" | "file" => cfg.auto_cache_video_files,
        _ => false,
    }
}

pub(crate) fn infer_media_kind_from_ext(ext: &str) -> &'static str {
    match ext.trim().trim_start_matches('.').to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "tif" | "tiff" | "ico" | "heic"
        | "heif" | "avif" => "image",
        "mp4" | "m4v" | "mov" | "webm" | "mkv" | "avi" | "wmv" | "flv" | "3gp" => "video",
        "mp3" | "wav" | "aac" | "m4a" | "ogg" | "opus" | "flac" | "wma" | "amr" => "audio",
        _ => "file",
    }
}

fn export_media_kind(preview_only: bool, name: &str, url: &str) -> &'static str {
    if preview_only {
        "thumb"
    } else {
        infer_media_kind_for_download(name, url)
    }
}

pub(crate) fn infer_media_kind_for_download(suggested_name: &str, url: &str) -> &'static str {
    if let Some(ext) = file_dialog::extract_extension_from_name(suggested_name)
        .or_else(|| file_dialog::extract_extension_from_url(url))
    {
        return infer_media_kind_from_ext(&ext);
    }
    if let Ok(parsed) = tauri::Url::parse(url.trim()) {
        if let Some(host) = parsed.host_str() {
            if !zalo_core::session::is_allowed_media_host(host)
                && zalo_core::session::is_allowed_gif_host(host)
            {
                return "image";
            }
        }
    }
    "file"
}

pub(crate) fn infer_media_kind_for_attachment(file_name: &str, msg_type: &str) -> &'static str {
    if let Some(kind) = classify_ws_auto_cache_kind(msg_type) {
        if kind != "file" {
            return kind;
        }
    }
    if let Some(ext) = file_dialog::extract_extension_from_name(file_name) {
        return infer_media_kind_from_ext(&ext);
    }
    "file"
}

pub(crate) fn infer_mime_from_filename_and_bytes(
    file_name: &str,
    bytes_opt: Option<&[u8]>,
) -> &'static str {
    let ext = bytes_opt
        .and_then(file_dialog::sniff_extension_from_bytes)
        .map(str::to_string)
        .or_else(|| file_dialog::extract_extension_from_name(file_name));
    match ext.as_deref().unwrap_or("") {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "webp" => "image/webp",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "tif" | "tiff" => "image/tiff",
        "ico" => "image/x-icon",
        "heic" => "image/heic",
        "heif" => "image/heif",
        "avif" => "image/avif",
        "svg" | "svgz" => "image/svg+xml",
        "mp4" => "video/mp4",
        "m4v" => "video/x-m4v",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "ogg" => "audio/ogg",
        "opus" => "audio/opus",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "amr" => "audio/amr",
        "pdf" => "application/pdf",
        "xlsx" => "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "docx" => "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        "pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        "zip" => "application/zip",
        "txt" => "text/plain",
        "csv" => "text/csv",
        "json" => "application/json",
        "xml" => "application/xml",
        _ => "application/octet-stream",
    }
}

pub(crate) async fn read_vault_probe_bytes(vault: &MediaVault, obj: &MediaObjectRecord) -> Vec<u8> {
    let total = obj.size_bytes;
    if total == 0 {
        return Vec::new();
    }
    if total <= VAULT_PROBE_WINDOW_BYTES * 2 {
        return vault.read_range(obj, 0, total - 1).await.unwrap_or_default();
    }
    let mut probe = vault
        .read_range(obj, 0, VAULT_PROBE_WINDOW_BYTES - 1)
        .await
        .unwrap_or_default();
    if let Ok(tail) = vault
        .read_range(obj, total - VAULT_PROBE_WINDOW_BYTES, total - 1)
        .await
    {
        probe.extend_from_slice(&tail);
    }
    probe
}

pub(crate) fn decode_query_component(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(hi), Some(lo)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((hi << 4) | lo) as u8);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

pub(crate) fn validate_teza_media_remote_url(raw: &str) -> Result<String, String> {
    if raw.chars().any(char::is_control) {
        return Err("URL media chứa ký tự điều khiển".into());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 8192 {
        return Err("URL media không hợp lệ".into());
    }
    let parsed = tauri::Url::parse(trimmed).map_err(|_| "URL media không hợp lệ".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Chỉ cho phép URL http/https cho teza-media".into());
    }
    let Some(host) = parsed.host_str().filter(|h| !h.is_empty()) else {
        return Err("URL media thiếu tên miền".into());
    };
    let lower_host = host.trim().trim_end_matches('.').to_ascii_lowercase();
    if lower_host == "teza-media.localhost"
        || lower_host.ends_with(".teza-media.localhost")
        || webapp_accounts::is_forbidden_internal_webview_url(&parsed)
    {
        return Err("Không cho phép địa chỉ nội bộ trong teza-media".into());
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("URL media không được chứa thông tin đăng nhập".into());
    }
    Ok(parsed.to_string())
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct TezaMediaQueryParams {
    pub(crate) url: String,
    pub(crate) kind: String,
    pub(crate) token: String,
    pub(crate) tid: Option<String>,
    pub(crate) mid: Option<String>,
    pub(crate) urgent: bool,
}

pub(crate) fn classify_media_protocol_priority(
    urgent: bool,
    kind: &str,
    tid: Option<&str>,
    active_tid: Option<&str>,
    is_sticker: bool,
) -> zalo_core::media_vault::DownloadPriority {
    if urgent || is_sticker {
        return zalo_core::media_vault::DownloadPriority::Urgent;
    }
    let matches_active = match (tid, active_tid) {
        (Some(t), Some(a)) => !a.is_empty() && t == a,
        _ => false,
    };
    if matches_active {
        if kind.eq_ignore_ascii_case("thumb") {
            zalo_core::media_vault::DownloadPriority::Urgent
        } else {
            zalo_core::media_vault::DownloadPriority::ActiveThread
        }
    } else {
        zalo_core::media_vault::DownloadPriority::Normal
    }
}

pub(crate) fn parse_teza_media_query(
    uri: &tauri::http::Uri,
) -> Result<TezaMediaQueryParams, (u16, &'static str)> {
    if uri.path() != "/resolve" {
        return Err((404, "Not Found"));
    }
    let mut raw_url: Option<String> = None;
    let mut raw_kind: Option<String> = None;
    let mut raw_token: Option<String> = None;
    let mut raw_tid: Option<String> = None;
    let mut raw_mid: Option<String> = None;
    let mut urgent = false;

    if let Some(query) = uri.query() {
        for pair in query.split('&') {
            if pair.is_empty() {
                continue;
            }
            let (k_raw, v_raw) = pair.split_once('=').unwrap_or((pair, ""));
            let key = decode_query_component(k_raw);
            let val = decode_query_component(v_raw);
            match key.as_str() {
                "url" => raw_url = Some(val),
                "kind" => raw_kind = Some(val),
                "t" => raw_token = Some(val),
                "tid" => raw_tid = Some(val),
                "mid" => raw_mid = Some(val),
                "p" => {
                    let v = val.trim();
                    urgent = v.eq_ignore_ascii_case("urgent") || v == "1";
                }
                _ => {}
            }
        }
    }

    let token = raw_token.unwrap_or_default();
    let kind = match raw_kind
        .as_deref()
        .map(str::trim)
        .unwrap_or("image")
        .to_ascii_lowercase()
        .as_str()
    {
        "image" => "image",
        "video" => "video",
        "audio" => "audio",
        "file" => "file",
        "thumb" => "thumb",
        _ => "image",
    }
    .to_string();

    let tid = raw_tid.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let mid = raw_mid.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());

    Ok(TezaMediaQueryParams {
        url: raw_url.unwrap_or_default(),
        kind,
        token,
        tid,
        mid,
        urgent,
    })
}

pub(crate) fn unwrap_teza_media_url(raw: &str) -> Result<(String, Option<String>, Option<String>), String> {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    let is_vault_url = lower.starts_with("teza-media://")
        || lower.starts_with("http://teza-media.localhost/")
        || lower.starts_with("https://teza-media.localhost/");
    if !is_vault_url {
        return Ok((trimmed.to_string(), None, None));
    }
    let uri: tauri::http::Uri = trimmed
        .parse()
        .map_err(|_| "URL teza-media không hợp lệ".to_string())?;
    let parsed = parse_teza_media_query(&uri)
        .map_err(|(_, msg)| format!("URL teza-media không hợp lệ: {msg}"))?;
    let remote_url = validate_teza_media_remote_url(&parsed.url)?;
    Ok((remote_url, parsed.tid, parsed.mid))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ParsedByteRange {
    Valid { start: u64, end_inclusive: u64 },
    Unsatisfiable,
    Ignore,
}

pub(crate) fn parse_http_byte_range(header: &str, total: u64) -> ParsedByteRange {
    let trimmed = header.trim();
    let Some(spec) = trimmed
        .get(..6)
        .filter(|prefix| prefix.eq_ignore_ascii_case("bytes="))
        .map(|_| trimmed[6..].trim())
    else {
        return ParsedByteRange::Ignore;
    };
    if spec.is_empty() || spec.contains(',') {
        return ParsedByteRange::Ignore;
    }
    let Some((start_raw, end_raw)) = spec.split_once('-') else {
        return ParsedByteRange::Ignore;
    };
    let start_str = start_raw.trim();
    let end_str = end_raw.trim();

    if total == 0 {
        if start_str.is_empty() && end_str.is_empty() {
            return ParsedByteRange::Ignore;
        }
        return ParsedByteRange::Unsatisfiable;
    }

    if start_str.is_empty() {
        let Ok(suffix_len) = end_str.parse::<u64>() else {
            return ParsedByteRange::Ignore;
        };
        if suffix_len == 0 {
            return ParsedByteRange::Unsatisfiable;
        }
        let len = suffix_len
            .min(total)
            .min(MEDIA_PROTOCOL_MAX_EXPLICIT_RANGE_BYTES);
        let start = total - len;
        return ParsedByteRange::Valid {
            start,
            end_inclusive: total - 1,
        };
    }

    let Ok(start) = start_str.parse::<u64>() else {
        return ParsedByteRange::Ignore;
    };
    if end_str.is_empty() {
        if start >= total {
            return ParsedByteRange::Unsatisfiable;
        }
        let end_inclusive = start
            .saturating_add(MEDIA_PROTOCOL_RANGE_WINDOW_BYTES - 1)
            .min(total - 1);
        return ParsedByteRange::Valid {
            start,
            end_inclusive,
        };
    }

    let Ok(end) = end_str.parse::<u64>() else {
        return ParsedByteRange::Ignore;
    };
    if start > end {
        return ParsedByteRange::Ignore;
    }
    if start >= total {
        return ParsedByteRange::Unsatisfiable;
    }
    let end_inclusive = end
        .min(total - 1)
        .min(start.saturating_add(MEDIA_PROTOCOL_MAX_EXPLICIT_RANGE_BYTES - 1));
    ParsedByteRange::Valid {
        start,
        end_inclusive,
    }
}

pub(crate) fn allowed_media_cors_origin(headers: &tauri::http::HeaderMap) -> Option<String> {
    let raw = headers.get("origin")?.to_str().ok()?.trim();
    match raw {
        "http://tauri.localhost"
        | "https://tauri.localhost"
        | "tauri://localhost"
        | "http://localhost:1420"
        | "http://127.0.0.1:1420" => Some(raw.to_string()),
        _ => None,
    }
}

pub(crate) fn sanitize_media_content_type(mime: &str) -> String {
    let trimmed = mime.trim();
    if trimmed.is_empty()
        || trimmed.len() > 200
        || trimmed.chars().any(char::is_control)
        || tauri::http::HeaderValue::from_str(trimmed).is_err()
    {
        return "application/octet-stream".to_string();
    }
    trimmed.to_string()
}

pub(crate) fn map_media_protocol_error(err: &anyhow::Error) -> u16 {
    if let Some(dl_err) = err.downcast_ref::<MediaDownloadError>() {
        return match dl_err {
            MediaDownloadError::ForbiddenSvg => 415,
            MediaDownloadError::UntrustedUrl { .. }
            | MediaDownloadError::HttpStatus { status: 403 } => 403,
            MediaDownloadError::CdnExpired { .. } => 404,
            MediaDownloadError::SizeLimitExceeded { .. } => 413,
            MediaDownloadError::UnreachableHost { .. } => 504,
            MediaDownloadError::HttpStatus { status } if *status == 404 || *status == 410 => 404,
            MediaDownloadError::HttpStatus { .. } => 502,
        };
    }
    502
}

pub(crate) fn build_media_error_response(
    status: u16,
    message: &str,
    cors_origin: Option<&str>,
    content_range: Option<&str>,
) -> tauri::http::Response<Vec<u8>> {
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("content-type", "text/plain; charset=utf-8")
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "no-store");
    if let Some(cr) = content_range {
        builder = builder.header("content-range", cr);
    }
    if let Some(origin) = cors_origin {
        builder = builder
            .header("access-control-allow-origin", origin)
            .header("vary", "Origin");
    }
    builder.body(message.as_bytes().to_vec()).unwrap_or_else(|_| {
        tauri::http::Response::builder()
            .status(500)
            .body(Vec::new())
            .expect("static fallback HTTP response")
    })
}

pub(crate) fn is_forbidden_local_svg(file_name: &str, head_bytes: &[u8]) -> bool {
    if Path::new(file_name)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg") || ext.eq_ignore_ascii_case("svgz"))
    {
        return true;
    }
    if head_bytes.is_empty() {
        return false;
    }
    let slice = &head_bytes[..head_bytes.len().min(512)];
    let stripped = slice.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(slice);
    let lower = String::from_utf8_lossy(stripped).to_ascii_lowercase();
    lower.contains("<svg")
        || lower.contains("image/svg+xml")
        || lower.contains("<!doctype svg")
}

pub(crate) fn should_serve_full_without_range(is_head: bool, kind: &str, total: u64) -> bool {
    is_head
        || total <= MEDIA_PROTOCOL_DIRECT_FULL_MAX_BYTES
        || (matches!(kind, "image" | "thumb") && total <= MEDIA_PROTOCOL_IMAGE_FULL_MAX_BYTES)
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn build_media_success_response(
    status: u16,
    content_type: &str,
    content_length: u64,
    content_range: Option<String>,
    content_disposition: Option<&str>,
    cors_origin: Option<&str>,
    body: Vec<u8>,
) -> tauri::http::Response<Vec<u8>> {
    let safe_ct = sanitize_media_content_type(content_type);
    let mut builder = tauri::http::Response::builder()
        .status(status)
        .header("content-type", safe_ct)
        .header("accept-ranges", "bytes")
        .header("content-length", content_length.to_string())
        .header("x-content-type-options", "nosniff")
        .header("content-security-policy", "default-src 'none'; sandbox")
        .header("cache-control", "no-store");
    if let Some(cr) = content_range {
        builder = builder.header("content-range", cr);
    }
    if let Some(cd) = content_disposition {
        let trimmed = cd.trim();
        if !trimmed.is_empty()
            && !trimmed.chars().any(char::is_control)
            && tauri::http::HeaderValue::from_str(trimmed).is_ok()
        {
            builder = builder.header("content-disposition", trimmed);
        }
    }
    if let Some(origin) = cors_origin {
        builder = builder
            .header("access-control-allow-origin", origin)
            .header("vary", "Origin");
    }
    builder.body(body).unwrap_or_else(|_| {
        tauri::http::Response::builder()
            .status(500)
            .body(Vec::new())
            .expect("static fallback HTTP response")
    })
}

pub(crate) fn handle_teza_media_protocol<R: tauri::Runtime>(
    ctx: tauri::UriSchemeContext<'_, R>,
    request: tauri::http::Request<Vec<u8>>,
    responder: tauri::UriSchemeResponder,
) {
    let cors_origin = allowed_media_cors_origin(request.headers());

    if request.method() == tauri::http::Method::OPTIONS {
        if let Some(ref origin) = cors_origin {
            let resp = tauri::http::Response::builder()
                .status(204)
                .header("access-control-allow-origin", origin.as_str())
                .header("access-control-allow-methods", "GET, HEAD")
                .header("access-control-allow-headers", "Range")
                .header("vary", "Origin")
                .header("x-content-type-options", "nosniff")
                .body(Vec::new())
                .unwrap_or_else(|_| {
                    tauri::http::Response::builder()
                        .status(204)
                        .body(Vec::new())
                        .expect("static 204 response")
                });
            responder.respond(resp);
        } else {
            responder.respond(build_media_error_response(403, "Forbidden", None, None));
        }
        return;
    }

    let is_head = request.method() == tauri::http::Method::HEAD;
    if request.method() != tauri::http::Method::GET && !is_head {
        responder.respond(build_media_error_response(
            405,
            "Method Not Allowed",
            cors_origin.as_deref(),
            None,
        ));
        return;
    }

    if request.uri().path() == "/library" {
        let mut item_id = String::new();
        let mut token = String::new();
        if let Some(q) = request.uri().query() {
            for pair in q.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    match k {
                        "id" => item_id = decode_query_component(v),
                        "t" => token = decode_query_component(v),
                        _ => {}
                    }
                }
            }
        }
        let state = ctx.app_handle().state::<AppState>();
        if token.is_empty()
            || !constant_time_eq(token.as_bytes(), state.media_protocol_token.as_bytes())
        {
            responder.respond(build_media_error_response(
                403,
                "Forbidden",
                cors_origin.as_deref(),
                None,
            ));
            return;
        }
        if !zalo_core::store::is_valid_media_library_id(&item_id) {
            responder.respond(build_media_error_response(
                400,
                "Invalid library id",
                cors_origin.as_deref(),
                None,
            ));
            return;
        }
        let app_handle = ctx.app_handle().clone();
        tauri::async_runtime::spawn(async move {
            let state = app_handle.state::<AppState>();
            let uid = {
                let sess = state.session.lock().await;
                sess.profile.uid.clone()
            };
            let lib_dir = state
                .paths
                .gif_meme_library_dir((!uid.trim().is_empty()).then_some(uid.as_str()));
            let resolved = {
                let store = state.store.lock().await;
                store.resolve_media_library_file_path(&lib_dir, &item_id)
            };
            let Ok(Some((path, mime))) = resolved else {
                responder.respond(build_media_error_response(
                    404,
                    "Library item not found",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            };
            let Ok(bytes) = tokio::fs::read(&path).await else {
                responder.respond(build_media_error_response(
                    404,
                    "File missing",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            };
            let mut builder = tauri::http::Response::builder()
                .status(200)
                .header("content-type", mime.as_str())
                .header("cache-control", "private, max-age=31536000, immutable")
                .header("x-content-type-options", "nosniff");
            if let Some(ref origin) = cors_origin {
                builder = builder
                    .header("access-control-allow-origin", origin.as_str())
                    .header("vary", "Origin");
            }
            let body = if is_head { Vec::new() } else { bytes };
            let resp = builder.body(body).unwrap_or_else(|_| {
                build_media_error_response(500, "Response error", cors_origin.as_deref(), None)
            });
            responder.respond(resp);
        });
        return;
    }

    if request.uri().path() == "/local-attachment" {
        let mut raw_path = String::new();
        let mut token = String::new();
        if let Some(q) = request.uri().query() {
            for pair in q.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    match k {
                        "path" => raw_path = decode_query_component(v),
                        "t" => token = decode_query_component(v),
                        _ => {}
                    }
                }
            }
        }
        let state = ctx.app_handle().state::<AppState>();
        if token.is_empty()
            || !constant_time_eq(token.as_bytes(), state.media_protocol_token.as_bytes())
        {
            responder.respond(build_media_error_response(
                403,
                "Forbidden",
                cors_origin.as_deref(),
                None,
            ));
            return;
        }
        let approved_path = {
            let approved = state
                .approved_attachment_paths
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            validate_approved_attachment_path(&approved, Path::new(&raw_path))
        };
        let valid_path = match approved_path {
            Ok(p) => p,
            Err(_) => {
                responder.respond(build_media_error_response(
                    403,
                    "Attachment path not approved",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            }
        };
        let range_hdr = request
            .headers()
            .get("range")
            .and_then(|v| v.to_str().ok())
            .map(str::to_string);
        tauri::async_runtime::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncSeekExt};
            let Ok(meta) = tokio::fs::metadata(&valid_path).await else {
                responder.respond(build_media_error_response(
                    404,
                    "File not found",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            };
            if !meta.is_file() {
                responder.respond(build_media_error_response(
                    403,
                    "Attachment is not a regular file",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            }
            let total = meta.len();
            let with_no_store = |mut resp: tauri::http::Response<Vec<u8>>| {
                resp.headers_mut().insert(
                    tauri::http::header::CACHE_CONTROL,
                    tauri::http::HeaderValue::from_static("no-store"),
                );
                resp
            };
            let file_name = valid_path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("attachment.bin");
            let head_probe = if total > 0 {
                match tokio::fs::File::open(&valid_path).await {
                    Ok(f) => {
                        let mut buf = Vec::with_capacity((total.min(512)) as usize);
                        let _ = f.take(512).read_to_end(&mut buf).await;
                        buf
                    }
                    Err(_) => Vec::new(),
                }
            } else {
                Vec::new()
            };
            let mime = infer_mime_from_filename_and_bytes(
                file_name,
                (!head_probe.is_empty()).then_some(head_probe.as_slice()),
            );
            if is_forbidden_svg_mime(mime) || is_forbidden_local_svg(file_name, &head_probe) {
                responder.respond(build_media_error_response(
                    415,
                    "SVG media is not supported",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            }
            if is_head {
                responder.respond(with_no_store(build_media_success_response(
                    200,
                    mime,
                    total,
                    None,
                    None,
                    cors_origin.as_deref(),
                    Vec::new(),
                )));
                return;
            }
            const MAX_LOCAL_RANGE_BYTES: u64 = 4 * 1024 * 1024;
            if let Some(ref rh) = range_hdr {
                match parse_http_byte_range(rh, total) {
                    ParsedByteRange::Valid {
                        start,
                        end_inclusive,
                    } => {
                        let capped_end = end_inclusive.min(start.saturating_add(MAX_LOCAL_RANGE_BYTES - 1));
                        let want_len = capped_end - start + 1;
                        let Ok(mut f) = tokio::fs::File::open(&valid_path).await else {
                            responder.respond(build_media_error_response(
                                500,
                                "Failed to open attachment",
                                cors_origin.as_deref(),
                                None,
                            ));
                            return;
                        };
                        if f.seek(std::io::SeekFrom::Start(start)).await.is_err() {
                            responder.respond(build_media_error_response(
                                500,
                                "Failed to seek attachment",
                                cors_origin.as_deref(),
                                None,
                            ));
                            return;
                        }
                        let mut body = Vec::with_capacity(want_len.min(MAX_LOCAL_RANGE_BYTES) as usize);
                        if f.take(want_len).read_to_end(&mut body).await.is_err() {
                            responder.respond(build_media_error_response(
                                500,
                                "Failed to read attachment",
                                cors_origin.as_deref(),
                                None,
                            ));
                            return;
                        }
                        let slice_len = body.len() as u64;
                        if total > 0 && slice_len == 0 {
                            let cr = format!("bytes */{total}");
                            responder.respond(with_no_store(build_media_error_response(
                                416,
                                "Range Not Satisfiable",
                                cors_origin.as_deref(),
                                Some(&cr),
                            )));
                            return;
                        }
                        let actual_end = start + slice_len - 1;
                        responder.respond(with_no_store(build_media_success_response(
                            206,
                            mime,
                            slice_len,
                            Some(format!("bytes {start}-{actual_end}/{total}")),
                            None,
                            cors_origin.as_deref(),
                            body,
                        )));
                        return;
                    }
                    ParsedByteRange::Unsatisfiable => {
                        let cr = format!("bytes */{total}");
                        responder.respond(build_media_error_response(
                            416,
                            "Range Not Satisfiable",
                            cors_origin.as_deref(),
                            Some(&cr),
                        ));
                        return;
                    }
                    ParsedByteRange::Ignore => {}
                }
            }
            let local_kind = if mime.starts_with("image/") {
                "image"
            } else {
                infer_media_kind_for_attachment(file_name, "")
            };
            let serve_full = should_serve_full_without_range(false, local_kind, total);
            let want_len = if serve_full {
                total
            } else {
                total.min(MAX_LOCAL_RANGE_BYTES)
            };
            let Ok(f) = tokio::fs::File::open(&valid_path).await else {
                responder.respond(build_media_error_response(
                    500,
                    "Failed to open attachment",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            };
            let mut body = Vec::with_capacity(want_len as usize);
            if f.take(want_len).read_to_end(&mut body).await.is_err() {
                responder.respond(build_media_error_response(
                    500,
                    "Failed to read attachment",
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            }
            let slice_len = body.len() as u64;
            if serve_full || slice_len >= total {
                responder.respond(with_no_store(build_media_success_response(
                    200,
                    mime,
                    slice_len,
                    None,
                    None,
                    cors_origin.as_deref(),
                    body,
                )));
            } else if slice_len == 0 {
                let cr = format!("bytes */{total}");
                responder.respond(with_no_store(build_media_error_response(
                    416,
                    "Range Not Satisfiable",
                    cors_origin.as_deref(),
                    Some(&cr),
                )));
            } else {
                responder.respond(with_no_store(build_media_success_response(
                    206,
                    mime,
                    slice_len,
                    Some(format!("bytes 0-{}/{total}", slice_len - 1)),
                    None,
                    cors_origin.as_deref(),
                    body,
                )));
            }
        });
        return;
    }

    let params = match parse_teza_media_query(request.uri()) {
        Ok(p) => p,
        Err((status, msg)) => {
            responder.respond(build_media_error_response(
                status,
                msg,
                cors_origin.as_deref(),
                None,
            ));
            return;
        }
    };

    let state = ctx.app_handle().state::<AppState>();
    if state.passcode_locked.load(Ordering::Acquire) {
        let mut resp = build_media_error_response(
            403,
            "Locked",
            cors_origin.as_deref(),
            None,
        );
        resp.headers_mut().insert(
            tauri::http::header::CACHE_CONTROL,
            tauri::http::HeaderValue::from_static("no-store"),
        );
        responder.respond(resp);
        return;
    }
    if params.token.is_empty()
        || !constant_time_eq(
            params.token.as_bytes(),
            state.media_protocol_token.as_bytes(),
        )
    {
        responder.respond(build_media_error_response(
            403,
            "Forbidden",
            cors_origin.as_deref(),
            None,
        ));
        return;
    }

    let remote_url = match validate_teza_media_remote_url(&params.url) {
        Ok(u) => u,
        Err(_) => {
            responder.respond(build_media_error_response(
                400,
                "Invalid media URL",
                cors_origin.as_deref(),
                None,
            ));
            return;
        }
    };

    let range_hdr = request
        .headers()
        .get("range")
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);

    let auth_epoch = state.account.current_epoch();
    let sess_arc = state.session.clone();
    let store_arc = state.store.clone();
    let media_vault_arc = state.media_vault.clone();
    let gdrive_arc = state.gdrive.clone();
    let relay_cfg_arc = state.relay_cfg.clone();
    let app_handle = ctx.app_handle().clone();
    let kind = params.kind;
    let tid = params.tid;
    let mid = params.mid;
    let urgent = params.urgent;

    tauri::async_runtime::spawn(async move {
        let is_same_epoch = || {
            app_handle
                .try_state::<AppState>()
                .is_some_and(|st| st.account.current_epoch() == auth_epoch)
        };
        let build_account_changed_resp = || {
            let mut resp = build_media_error_response(
                409,
                "Account changed",
                cors_origin.as_deref(),
                None,
            );
            resp.headers_mut().insert(
                tauri::http::header::CACHE_CONTROL,
                tauri::http::HeaderValue::from_static("no-store"),
            );
            resp
        };
        if !is_same_epoch() {
            responder.respond(build_account_changed_resp());
            return;
        }
        let vault = media_vault_arc.read().await.clone();
        let sess_snap = {
            let sess = sess_arc.lock().await;
            sess.clone_shallow()
        };
        if !is_same_epoch() {
            responder.respond(build_account_changed_resp());
            return;
        }
        let is_sticker = zalo_core::media_vault::MediaVault::is_sticker_asset_url(&remote_url);
        let msg_ref = match (tid.as_deref(), mid.as_deref()) {
            (Some(t), Some(m)) if !is_sticker => Some((t, m)),
            _ => None,
        };

        let active_tid = vault.active_thread();
        let priority = classify_media_protocol_priority(
            urgent,
            &kind,
            tid.as_deref(),
            active_tid.as_deref(),
            is_sticker,
        );

        let obj = match resolve_media_with_tier2_gdrive_priority(
            Some(&app_handle),
            &vault,
            &sess_snap,
            &store_arc,
            &gdrive_arc,
            &relay_cfg_arc,
            &remote_url,
            &kind,
            msg_ref,
            tid.as_deref(),
            priority,
            |_, _| {},
        )
        .await
        {
            Ok(obj) => {
                if !is_same_epoch() {
                    responder.respond(build_account_changed_resp());
                    return;
                }
                if crate::diag::enabled() && kind == "image" {
                    let sniff = vault.sniff_cached_mime(&obj).await;
                    crate::diag::log_line(
                        "media-proto-ok",
                        &format!(
                            "url={} kind={kind} mid={mid:?} size={} mime={} sniff={sniff:?}",
                            crate::diag::sanitize_url_for_diag(&remote_url),
                            obj.size_bytes,
                            obj.mime
                        ),
                    );
                }
                obj
            }
            Err(err) => {
                if !is_same_epoch() {
                    responder.respond(build_account_changed_resp());
                    return;
                }
                let status = map_media_protocol_error(&err);
                if crate::diag::enabled() {
                    crate::diag::log_line(
                        "media-proto-err",
                        &format!(
                            "url={} kind={kind} mid={mid:?} status={status} err={err:#}",
                            crate::diag::sanitize_url_for_diag(&remote_url)
                        ),
                    );
                }
                let label = match status {
                    415 => "Unsupported Media Type",
                    403 => "Forbidden",
                    404 => "Media Not Found",
                    504 => "Gateway Timeout",
                    _ => "Upstream Media Error",
                };
                responder.respond(build_media_error_response(
                    status,
                    label,
                    cors_origin.as_deref(),
                    None,
                ));
                return;
            }
        };

        let effective_mime: String = if zalo_core::media_vault::is_generic_mime(&obj.mime) {
            vault
                .sniff_cached_mime(&obj)
                .await
                .map(str::to_string)
                .unwrap_or_else(|| obj.mime.clone())
        } else {
            obj.mime.clone()
        };

        if is_forbidden_svg_mime(&obj.mime) || is_forbidden_svg_mime(&effective_mime) {
            responder.respond(build_media_error_response(
                415,
                "SVG media is not supported",
                cors_origin.as_deref(),
                None,
            ));
            return;
        }

        let orig_name = if kind == "file" {
            if let Some((t, m)) = msg_ref {
                if let Some(st) = app_handle.try_state::<AppState>() {
                    let reader = st.store_reader.read().await.clone();
                    let t_s = t.to_string();
                    let m_s = m.to_string();
                    tokio::task::spawn_blocking(move || {
                        reader
                            .get_message_media_record(&t_s, &m_s, "primary")
                            .ok()
                            .flatten()
                            .and_then(|rec| rec.original_name)
                            .filter(|s| !s.trim().is_empty())
                    })
                    .await
                    .ok()
                    .flatten()
                } else {
                    None
                }
            } else {
                None
            }
        } else {
            None
        };
        let head_probe = if obj.size_bytes > 0
            && file_dialog::extension_from_mime(&effective_mime).is_none()
        {
            read_vault_probe_bytes(&vault, &obj).await
        } else {
            Vec::new()
        };
        let (resolved_name, _resolved_ext) = file_dialog::resolve_download_filename_and_ext(
            orig_name.as_deref().unwrap_or(&kind),
            orig_name.as_deref(),
            &remote_url,
            &remote_url,
            &effective_mime,
            &head_probe,
        );
        let content_disposition = file_dialog::build_inline_content_disposition(&resolved_name);

        let total = obj.size_bytes;
        if total == 0 {
            if matches!(kind.as_str(), "image" | "video" | "audio" | "thumb") {
                let mut err_resp = build_media_error_response(
                    502,
                    "Empty Media Object",
                    cors_origin.as_deref(),
                    None,
                );
                err_resp.headers_mut().insert(
                    tauri::http::header::CACHE_CONTROL,
                    tauri::http::HeaderValue::from_static("no-store"),
                );
                responder.respond(err_resp);
                return;
            }
            if !is_head {
                if let Some(ref rh) = range_hdr {
                    if matches!(
                        parse_http_byte_range(rh, 0),
                        ParsedByteRange::Unsatisfiable
                    ) {
                        responder.respond(build_media_error_response(
                            416,
                            "Range Not Satisfiable",
                            cors_origin.as_deref(),
                            Some("bytes */0"),
                        ));
                        return;
                    }
                }
            }
            responder.respond(build_media_success_response(
                200,
                &effective_mime,
                0,
                None,
                Some(content_disposition.as_str()),
                cors_origin.as_deref(),
                Vec::new(),
            ));
            return;
        }

        if effective_mime.eq_ignore_ascii_case("image/jxl")
            && matches!(kind.as_str(), "image" | "thumb")
            && total <= 64 * 1024 * 1024
        {
            if let Ok(raw_jxl) = vault.read_range(&obj, 0, total - 1).await {
                if let Ok(Ok((out_bytes, out_mime))) = tokio::task::spawn_blocking(move || {
                    zalo_core::sync2_media::transcode_jxl_bytes_to_webview_image(&raw_jxl)
                })
                .await
                {
                    let out_name = zalo_core::sync2_media::rewrite_jxl_display_name(
                        Some(&resolved_name),
                        out_mime,
                    )
                    .unwrap_or(resolved_name);
                    let out_cd = file_dialog::build_inline_content_disposition(&out_name);
                    let out_len = out_bytes.len() as u64;
                    responder.respond(build_media_success_response(
                        200,
                        out_mime,
                        out_len,
                        None,
                        Some(out_cd.as_str()),
                        cors_origin.as_deref(),
                        if is_head { Vec::new() } else { out_bytes },
                    ));
                    return;
                }
            }
        }

        if is_head {
            responder.respond(build_media_success_response(
                200,
                &effective_mime,
                total,
                None,
                Some(content_disposition.as_str()),
                cors_origin.as_deref(),
                Vec::new(),
            ));
            return;
        }

        if let Some(ref rh) = range_hdr {
            match parse_http_byte_range(rh, total) {
                ParsedByteRange::Valid {
                    start,
                    end_inclusive,
                } => {
                    let body = match vault.read_range(&obj, start, end_inclusive).await {
                        Ok(bytes) => bytes,
                        Err(_) => {
                            responder.respond(build_media_error_response(
                                502,
                                "Failed to read cached media range",
                                cors_origin.as_deref(),
                                None,
                            ));
                            return;
                        }
                    };
                    let slice_len = body.len() as u64;
                    if slice_len == 0 {
                        let cr = format!("bytes */{total}");
                        responder.respond(build_media_error_response(
                            416,
                            "Range Not Satisfiable",
                            cors_origin.as_deref(),
                            Some(&cr),
                        ));
                        return;
                    }
                    let actual_end = start + slice_len - 1;
                    responder.respond(build_media_success_response(
                        206,
                        &effective_mime,
                        slice_len,
                        Some(format!("bytes {start}-{actual_end}/{total}")),
                        Some(content_disposition.as_str()),
                        cors_origin.as_deref(),
                        body,
                    ));
                    return;
                }
                ParsedByteRange::Unsatisfiable => {
                    let cr = format!("bytes */{total}");
                    responder.respond(build_media_error_response(
                        416,
                        "Range Not Satisfiable",
                        cors_origin.as_deref(),
                        Some(&cr),
                    ));
                    return;
                }
                ParsedByteRange::Ignore => {}
            }
        }

        if should_serve_full_without_range(false, &kind, total) {
            let body = match vault.read_range(&obj, 0, total - 1).await {
                Ok(bytes) => bytes,
                Err(_) => {
                    responder.respond(build_media_error_response(
                        502,
                        "Failed to read cached media",
                        cors_origin.as_deref(),
                        None,
                    ));
                    return;
                }
            };
            let len = body.len() as u64;
            responder.respond(build_media_success_response(
                200,
                &effective_mime,
                len,
                None,
                Some(content_disposition.as_str()),
                cors_origin.as_deref(),
                body,
            ));
        } else {
            let end_inclusive = (MEDIA_PROTOCOL_RANGE_WINDOW_BYTES - 1).min(total - 1);
            let body = match vault.read_range(&obj, 0, end_inclusive).await {
                Ok(bytes) => bytes,
                Err(_) => {
                    responder.respond(build_media_error_response(
                        502,
                        "Failed to read cached media window",
                        cors_origin.as_deref(),
                        None,
                    ));
                    return;
                }
            };
            let slice_len = body.len() as u64;
            if slice_len == 0 {
                let cr = format!("bytes */{total}");
                responder.respond(build_media_error_response(
                    416,
                    "Range Not Satisfiable",
                    cors_origin.as_deref(),
                    Some(&cr),
                ));
                return;
            }
            let actual_end = slice_len - 1;
            responder.respond(build_media_success_response(
                206,
                &effective_mime,
                slice_len,
                Some(format!("bytes 0-{actual_end}/{total}")),
                Some(content_disposition.as_str()),
                cors_origin.as_deref(),
                body,
            ));
        }
    });
}

#[tauri::command]
pub(crate) async fn media_get_protocol_token(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.media_protocol_token.clone())
}

#[tauri::command]
pub(crate) async fn media_get_config(state: State<'_, AppState>) -> Result<MediaVaultConfigDto, String> {
    let vault = state.media_vault.read().await.clone();
    let cfg = vault.config();
    Ok(media_vault_config_to_dto(
        &cfg,
        vault.vault_dir(),
        &state.paths,
    ))
}

#[tauri::command]
pub(crate) async fn media_save_config(
    state: State<'_, AppState>,
    config: MediaVaultConfigDto,
) -> Result<MediaVaultConfigDto, String> {
    let custom_dir = validate_custom_vault_dir(config.custom_vault_dir)?;
    let custom_auto_dl_dir = validate_custom_vault_dir(config.auto_download_dir)?;
    let next_cfg = MediaVaultConfig {
        custom_vault_dir: custom_dir,
        quota_mb: config.quota_mb,
        encrypt_at_rest: config.encrypt_at_rest,
        auto_cache_images: config.auto_cache_images,
        auto_cache_voice: config.auto_cache_voice,
        auto_cache_video_files: config.auto_cache_video_files,
        auto_download_files: config.auto_download_files,
        auto_download_max_mb: zalo_core::media_vault::clamp_auto_download_max_mb(
            config.auto_download_max_mb,
        ),
        auto_download_dir: custom_auto_dl_dir,
    };

    let uid_opt = {
        let sess = state.session.lock().await;
        let trimmed = sess.profile.uid.trim();
        if trimmed.is_empty() {
            None
        } else {
            Some(trimmed.to_string())
        }
    };

    let old_vault = state.media_vault.read().await.clone();
    let old_cfg = old_vault.config();
    let dir_changed = old_cfg.custom_vault_dir != next_cfg.custom_vault_dir;
    old_vault.flush_access_touches(&state.store).await;

    let active_vault = if dir_changed {
        state.account.sticker_library.cancel.send_replace(());
        let _thumbnails = state.account.sticker_library.thumbnails.lock().await;
        let rebound = MediaVault::open(&state.paths, uid_opt.as_deref(), next_cfg.clone())
            .map_err(|e| format!("Không khởi tạo được thư mục kho media: {e}"))?;
        next_cfg
            .save_to_file(&state.paths.media_config_file())
            .map_err(|e| format!("Không lưu được cấu hình kho media: {e}"))?;
        let arc = Arc::new(rebound);
        {
            let mut guard = state.media_vault.write().await;
            *guard = arc.clone();
        }
        {
            let store = state.store.lock().await;
            let _ = store.reset_all_local_media_state_for_vault_switch();
        }
        arc
    } else {
        next_cfg
            .save_to_file(&state.paths.media_config_file())
            .map_err(|e| format!("Không lưu được cấu hình kho media: {e}"))?;
        old_vault.update_config(next_cfg.clone());
        old_vault
    };

    let quota_lowered =
        next_cfg.quota_mb > 0 && (old_cfg.quota_mb == 0 || next_cfg.quota_mb < old_cfg.quota_mb);
    if quota_lowered {
        let _ = active_vault.run_lru_eviction(&state.store).await;
    }

    Ok(media_vault_config_to_dto(
        &next_cfg,
        active_vault.vault_dir(),
        &state.paths,
    ))
}

#[tauri::command]
pub(crate) async fn media_get_stats(state: State<'_, AppState>) -> Result<MediaVaultStatsDto, String> {
    let vault = state.media_vault.read().await.clone();
    vault.flush_access_touches(&state.store).await;
    let store = state.store.lock().await;
    store.compute_media_stats().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn media_clear_cache(
    state: State<'_, AppState>,
    include_pinned: Option<bool>,
) -> Result<MediaVaultStatsDto, String> {
    {
        let mut cache = state.account.sticker_cache.lock().await;
        cache.ensure_epoch(state.account.current_epoch());
        cache.library_cleared = true;
    }
    state.account.sticker_library.cancel.send_replace(());
    let _thumbnails = state.account.sticker_library.thumbnails.lock().await;
    let vault = state.media_vault.read().await.clone();
    vault
        .clear_cache(&state.store, include_pinned.unwrap_or(false))
        .await
        .map_err(|e| format!("Không thể dọn bộ nhớ đệm media: {e}"))
}

#[tauri::command]
pub(crate) async fn media_pick_vault_dir(app: AppHandle) -> Result<Option<String>, String> {
    let owner_hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || file_dialog::pick_directory(owner_hwnd))
        .await
        .map_err(|e| format!("Lỗi tác vụ chọn thư mục: {e}"))??;
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}

#[tauri::command]
pub(crate) async fn media_set_pin(
    state: State<'_, AppState>,
    sha256: String,
    pinned: bool,
) -> Result<(), String> {
    let clean = sha256.trim();
    if clean.is_empty() {
        return Err("Mã SHA-256 media không hợp lệ".into());
    }
    let store = state.store.lock().await;
    store
        .set_media_pin(clean, pinned)
        .map(|_| ())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn media_open_vault_dir(state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.media_vault.read().await.vault_dir().to_path_buf();
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Không tạo được thư mục kho media: {e}"))?;
    }
    tokio::task::spawn_blocking(move || file_dialog::open_directory(&dir))
        .await
        .map_err(|e| format!("Không thể mở thư mục kho media: {e}"))?
}

#[tauri::command]
pub(crate) async fn media_pick_auto_download_dir(app: AppHandle) -> Result<Option<String>, String> {
    let owner_hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || file_dialog::pick_directory(owner_hwnd))
        .await
        .map_err(|e| format!("Lỗi tác vụ chọn thư mục: {e}"))??;
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}

#[tauri::command]
pub(crate) async fn media_open_auto_download_dir(
    state: State<'_, AppState>,
) -> Result<(), String> {
    let cfg = state.media_vault.read().await.config();
    let dir = resolve_auto_download_dir(&cfg, &state.paths);
    if !dir.exists() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| format!("Không tạo được thư mục nhận tệp tự động: {e}"))?;
    }
    tokio::task::spawn_blocking(move || file_dialog::open_directory(&dir))
        .await
        .map_err(|e| format!("Không thể mở thư mục nhận tệp tự động: {e}"))?
}

#[tauri::command]
pub(crate) async fn media_list_storage_by_thread(
    state: State<'_, AppState>,
    limit: Option<usize>,
) -> Result<Vec<LocalThreadStorageUsageDto>, String> {
    let vault = state.media_vault.read().await.clone();
    vault.flush_access_touches(&state.store).await;
    let reader = state.store_reader.read().await.clone();
    let lim = limit.unwrap_or(50).clamp(1, 500);
    tokio::task::spawn_blocking(move || {
        reader
            .list_local_storage_by_thread(lim)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn media_get_thread_storage_usage(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<LocalThreadStorageUsageDto, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || {
        reader
            .get_thread_local_storage_usage(&thread_id)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn media_clear_thread_local(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    kinds: Option<Vec<String>>,
    include_pinned: Option<bool>,
    delete_messages: Option<bool>,
) -> Result<ThreadMediaCleanupResultDto, String> {
    let clean_tid = thread_id.trim().to_string();
    if clean_tid.is_empty() {
        return Err("Thiếu mã hội thoại cần dọn bộ nhớ đệm".into());
    }
    let vault = state.media_vault.read().await.clone();
    vault.flush_access_touches(&state.store).await;

    let (result, paths_to_unlink) = {
        let mut store = state.store.lock().await;
        store
            .clear_local_media_for_thread(
                &clean_tid,
                kinds.as_deref(),
                include_pinned.unwrap_or(false),
                delete_messages.unwrap_or(false),
            )
            .map_err(|e| format!("Không thể dọn media của hội thoại: {e}"))?
    };

    if !paths_to_unlink.is_empty() {
        vault.unlink_rel_paths(&paths_to_unlink).await;
    }
    if result.removed_messages > 0 {
        emit_core_delta(&app, &state.account, vec![CoreDeltaOp::ThreadsInvalidate]);
        let _ = app.emit("core://threads-updated", ());
        state.gdrive.notify_sync();
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn media_evict_messages_local(
    state: State<'_, AppState>,
    items: Vec<(String, String)>,
    include_pinned: Option<bool>,
) -> Result<MediaMessagesEvictResultDto, String> {
    let vault = state.media_vault.read().await.clone();
    let (result, paths_to_unlink) = {
        let mut store = state.store.lock().await;
        store
            .evict_local_media_for_messages(&items, include_pinned.unwrap_or(false))
            .map_err(|e| format!("Không thể xóa bản lưu cục bộ của media: {e}"))?
    };
    if !paths_to_unlink.is_empty() {
        vault.unlink_rel_paths(&paths_to_unlink).await;
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn media_hub_query(
    state: State<'_, AppState>,
    filter: MediaHubQueryDto,
) -> Result<MediaHubPageDto, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || reader.query_media_hub(&filter).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn media_hub_list_senders(
    state: State<'_, AppState>,
    thread_id: Option<String>,
    category: Option<String>,
) -> Result<Vec<MediaHubSenderOptionDto>, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || {
        reader
            .list_media_hub_senders(thread_id.as_deref(), category.as_deref())
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_export_never_uses_the_primary_variant() {
        let url = "https://photo-stal-12.zdn.vn/image.jpg";
        assert_eq!(export_media_kind(true, "photo.jpg", url), "thumb");
        assert_eq!(export_media_kind(true, "clip.mp4", url), "thumb");
        assert_eq!(export_media_kind(false, "photo.jpg", url), "image");
    }

    #[tokio::test]
    async fn exporting_cached_preview_preserves_existing_or_missing_original() {
        use zalo_core::store::MessageStore;
        let dir = std::env::temp_dir().join(format!(
            "teza-preview-export-{}-{}", std::process::id(), chrono_now_ms()
        ));
        let paths = StoragePaths::from_dir(&dir).unwrap();
        let store = Arc::new(tokio::sync::Mutex::new(
            MessageStore::open(&paths.history_db(Some("10003"))).unwrap(),
        ));
        let vault = MediaVault::open(&paths, Some("10003"), MediaVaultConfig::default()).unwrap();
        let reader = Arc::new(store.lock().await.create_reader().unwrap());
        let thumb = "https://photo-stal-12.zdn.vn/preview_200.jpg";
        let full = "https://photo-stal-12.zdn.vn/source_200.jpg";
        let msg = Some(("g1", "201"));
        let preview = vault.ingest_bytes(
            &store, b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\xff\xd9",
            "thumb", "image/jpeg", Some(thumb), msg, None,
        ).await.unwrap();
        for has_original in [false, true] {
            let expected = if has_original {
                Some(vault.ingest_bytes(
                    &store, b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x02\x03\xff\xd9",
                    "image", "image/jpeg", Some(full), msg, None,
                ).await.unwrap().sha256)
            } else {
                None
            };
            let kind = export_media_kind(true, "teza-preview", thumb);
            let hit = vault.try_hit_cache_fast(Some(&reader), &store, thumb, kind, msg)
                .await.unwrap().unwrap();
            assert_eq!(hit.sha256, preview.sha256);
            let primary = store.lock().await.get_message_media_record("g1", "201", "primary")
                .unwrap().and_then(|record| record.sha256);
            assert_eq!(primary, expected);
            let next = vault.try_hit_cache_fast(
                Some(&reader), &store, "https://photo-stal-12.zdn.vn/refreshed.jpg", "image", msg,
            ).await.unwrap();
            assert_eq!(next.map(|obj| obj.sha256), expected);
        }
        drop((reader, store, vault));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sharefile_limits_dto_normalizes_and_media_vault_ingest_guard_caps_at_100_mib() {
        let dto = ShareFileLimitsDto::from(ShareFileLimits {
            max_size_mb: 2048,
            chunk_size_bytes: 1024,
            max_file: 0,
            restricted_ext: vec![".EXE".into(), "bat".into(), "exe".into()],
            max_size_photo_mb: 250,
            enable_new_endpoint_upload_photo: true,
            time_undomsg_secs: 86_400,
        });
        assert_eq!(dto.max_size_mb, 2048);
        assert_eq!(dto.max_bytes, 2048 * 1024 * 1024);
        assert_eq!(dto.chunk_size_bytes, 64_000);
        assert_eq!(dto.max_file, 10);
        assert_eq!(dto.restricted_ext, vec!["exe", "bat"]);
        assert_eq!(dto.max_size_photo_mb, 100);
        assert!(dto.enable_new_endpoint_upload_photo);

        assert!(!should_auto_ingest_outgoing_attachment(0));
        assert!(should_auto_ingest_outgoing_attachment(1));
        assert!(should_auto_ingest_outgoing_attachment(
            MEDIA_VAULT_AUTO_INGEST_MAX_BYTES
        ));
        assert!(!should_auto_ingest_outgoing_attachment(
            MEDIA_VAULT_AUTO_INGEST_MAX_BYTES + 1
        ));
        assert!(!should_auto_ingest_outgoing_attachment(800 * 1024 * 1024));
    }

    #[test]
    fn attachment_meta_from_path_with_limits_checks_restricted_ext() {
        let dir = std::env::temp_dir().join(format!(
            "teza-media-meta-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let exe = dir.join("installer.EXE");
        let zip = dir.join("installer.zip");
        std::fs::write(&exe, b"MZ-test").unwrap();
        std::fs::write(&zip, b"PK-test").unwrap();

        let limits = ShareFileLimits {
            max_size_mb: 1024,
            chunk_size_bytes: 1_048_576,
            max_file: 10,
            restricted_ext: vec!["exe".into()],
            max_size_photo_mb: 10,
            enable_new_endpoint_upload_photo: false,
            time_undomsg_secs: 86_400,
        };
        let err = attachment_meta_from_path_with_limits(&exe, &limits).unwrap_err();
        assert!(err.contains(".exe"));
        assert!(err.contains(".zip"));

        let ok = attachment_meta_from_path_with_limits(&zip, &limits).unwrap();
        assert_eq!(ok.file_name, "installer.zip");
        assert_eq!(ok.size_bytes, 7);
        assert!(!ok.is_image);
        assert!(ok.preview_data_url.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn attachment_meta_generates_png_thumbnail_preview_and_never_fails_on_corrupt_images() {
        let dir = std::env::temp_dir().join(format!(
            "teza-media-thumb-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let mut pixels = vec![0u8; 320 * 240 * 4];
        for (i, chunk) in pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let v = ((i as u64).wrapping_mul(2_654_435_761) >> 24) as u8;
            chunk[0] = v;
            chunk[1] = v.wrapping_mul(3);
            chunk[2] = v.wrapping_add(77);
            chunk[3] = 255;
        }
        let mut png_bytes = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png_bytes, 320, 240);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            enc.set_compression(png::Compression::Fast);
            let mut writer = enc.write_header().unwrap();
            writer.write_image_data(&pixels).unwrap();
        }
        assert!(png_bytes.len() > ATTACHMENT_THUMB_PNG_INLINE_SMALL_BYTES);

        let png_path = dir.join("photo.png");
        let corrupt_path = dir.join("broken.png");
        std::fs::write(&png_path, &png_bytes).unwrap();
        std::fs::write(&corrupt_path, b"not-a-real-png-header").unwrap();

        let limits = ShareFileLimits::default();
        let meta = attachment_meta_from_path_with_limits(&png_path, &limits).unwrap();
        assert!(meta.is_image);
        let data_url = meta
            .preview_data_url
            .expect("valid PNG image must produce preview_data_url");
        let b64 = data_url
            .strip_prefix("data:image/png;base64,")
            .expect("PNG thumbnail must use data:image/png;base64 prefix");
        let decoded = B64_STANDARD.decode(b64).unwrap();
        let reader = png::Decoder::new(std::io::Cursor::new(decoded))
            .read_info()
            .unwrap();
        let (tw, th) = reader.info().size();
        assert!(tw <= 160 && th <= 160, "expected <=160x160 thumb, got {tw}x{th}");
        assert_eq!(tw, 160);
        assert_eq!(th, 120);

        let bad = attachment_meta_from_path_with_limits(&corrupt_path, &limits).unwrap();
        assert!(bad.is_image);
        assert!(bad.preview_data_url.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn upload_cancel_guard_signals_and_cleans_up_on_explicit_and_drop_exits() {
        let flags = Arc::new(tokio::sync::Mutex::new(HashMap::new()));

        assert!(!signal_upload_cancel_flag(&flags, "").await);
        assert!(!signal_upload_cancel_flag(&flags, "missing-id").await);

        let (guard, flag) = UploadCancelGuard::register(flags.clone(), "up-1".into()).await;
        assert!(!flag.load(Ordering::Acquire));
        assert!(signal_upload_cancel_flag(&flags, "up-1").await);
        assert!(flag.load(Ordering::Acquire));
        guard.cleanup().await;
        assert!(flags.lock().await.is_empty());

        {
            let (_drop_guard, flag2) =
                UploadCancelGuard::register(flags.clone(), "up-drop".into()).await;
            assert!(flags.lock().await.contains_key("up-drop"));
            assert!(signal_upload_cancel_flag(&flags, "up-drop").await);
            assert!(flag2.load(Ordering::Acquire));
        }
        assert!(flags.lock().await.is_empty());

        let (old_guard, old_flag) =
            UploadCancelGuard::register(flags.clone(), "up-reuse".into()).await;
        let (new_guard, new_flag) =
            UploadCancelGuard::register(flags.clone(), "up-reuse".into()).await;
        assert!(old_flag.load(Ordering::Acquire));
        assert!(!new_flag.load(Ordering::Acquire));
        drop(old_guard);
        assert!(flags.lock().await.contains_key("up-reuse"));
        assert!(signal_upload_cancel_flag(&flags, "up-reuse").await);
        assert!(new_flag.load(Ordering::Acquire));
        new_guard.cleanup().await;
        assert!(flags.lock().await.is_empty());
    }

    #[test]
    fn voice_container_sniff_and_base64_decode_validate_formats_and_limits() {
        let m4a_hdr = b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00";
        let mp4_isom = b"\x00\x00\x00\x20ftypisom\x00\x00\x02\x00";
        let mp4_iso5 = b"\x00\x00\x00\x1cftypiso5\x00\x00\x00\x01";
        assert_eq!(
            sniff_voice_audio_container(m4a_hdr),
            VoiceAudioContainer::M4aMp4
        );
        assert_eq!(
            sniff_voice_audio_container(mp4_isom),
            VoiceAudioContainer::M4aMp4
        );
        assert_eq!(
            sniff_voice_audio_container(mp4_iso5),
            VoiceAudioContainer::M4aMp4
        );

        assert_eq!(
            sniff_voice_audio_container(&[0x1A, 0x45, 0xDF, 0xA3, 0x9F, 0x42]),
            VoiceAudioContainer::Webm
        );
        assert_eq!(
            sniff_voice_audio_container(b"OggS\x00\x02\x00\x00"),
            VoiceAudioContainer::Ogg
        );
        assert_eq!(
            sniff_voice_audio_container(b"RIFF\x24\x00\x00\x00WAVEfmt "),
            VoiceAudioContainer::Wav
        );

        assert_eq!(
            sniff_voice_audio_container(b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00"),
            VoiceAudioContainer::Unsupported
        );
        assert_eq!(
            sniff_voice_audio_container(b"\x00\x00\x00\x18ftypavif\x00\x00\x00\x00"),
            VoiceAudioContainer::Unsupported
        );
        assert_eq!(
            sniff_voice_audio_container(b"\x89PNG\r\n\x1a\n\x00\x00\x00\r"),
            VoiceAudioContainer::Unsupported
        );

        let b64 = B64_STANDARD.encode(m4a_hdr);
        assert_eq!(decode_voice_base64(&b64).unwrap(), m4a_hdr);
        assert_eq!(
            decode_voice_base64(&format!("data:audio/mp4;base64,{b64}")).unwrap(),
            m4a_hdr
        );
        assert!(decode_voice_base64("   ").is_err());
        assert!(decode_voice_base64("data:audio/mp4,notbase64").is_err());
        let oversized = "A".repeat((messaging::MAX_VOICE_BYTES as usize).div_ceil(3) * 4 + 4);
        assert!(decode_voice_base64(&oversized).is_err());
    }

    #[test]
    fn drain_bounded_reader_drains_all_bytes_while_capping_retained_stderr() {
        let mut payload = vec![b'E'; 64 * 1024];
        payload[0] = b'S';
        payload[MAX_FFMPEG_STDERR_BYTES - 1] = b'X';
        payload[64 * 1024 - 1] = b'Z';

        let mut cursor = std::io::Cursor::new(payload);
        let retained = drain_bounded_reader(&mut cursor, MAX_FFMPEG_STDERR_BYTES);

        assert_eq!(cursor.position() as usize, 64 * 1024);
        assert_eq!(retained.len(), MAX_FFMPEG_STDERR_BYTES);
        assert_eq!(retained[0], b'S');
        assert_eq!(retained[MAX_FFMPEG_STDERR_BYTES - 1], b'X');
    }

    #[test]
    fn staged_raw_upload_finalize_keeps_on_retryable_and_removes_on_non_retryable() {
        use zalo_core::chat::messaging::{DuplicateNeedsNewClientId, UPLOAD_CANCELLED_ERR};
        use zalo_core::session::SessionError;

        let mk_entry = |name: &str, created_ms: i64| StagedRawUpload {
            path: PathBuf::from(format!("staged-{name}.part")),
            file_name: format!("{name}.jpg"),
            bytes_written: 4096,
            created_ms,
        };

        let mut map = HashMap::new();
        map.insert("up-retry".to_string(), mk_entry("retry", 1_000));

        let net_err: anyhow::Error = SessionError::Network("connection reset".into()).into();
        let removed = finalize_staged_raw_upload_entry(
            &mut map,
            "up-retry",
            true,
            5_000,
            StagedSendOutcome::SendError(&net_err),
        );
        assert!(removed.is_none());
        assert_eq!(map.get("up-retry").unwrap().created_ms, 5_000);

        let dup_err: anyhow::Error = DuplicateNeedsNewClientId {
            client_id: 1_796_000_000_000,
            is_photo: true,
        }
        .into();
        let removed_dup = finalize_staged_raw_upload_entry(
            &mut map,
            "up-retry",
            true,
            6_000,
            StagedSendOutcome::SendError(&dup_err),
        );
        assert!(removed_dup.is_none());
        assert_eq!(map.get("up-retry").unwrap().created_ms, 6_000);

        let proto_112: anyhow::Error = SessionError::Protocol {
            code: 112,
            message: "Lỗi không xác định".into(),
        }
        .into();
        let removed_112 = finalize_staged_raw_upload_entry(
            &mut map,
            "up-retry",
            true,
            6_500,
            StagedSendOutcome::SendError(&proto_112),
        );
        assert!(removed_112.is_none());
        assert_eq!(map.get("up-retry").unwrap().created_ms, 6_500);

        let http_403: anyhow::Error = SessionError::Http {
            status: 403,
            body: "forbidden".into(),
        }
        .into();
        let removed_403 = finalize_staged_raw_upload_entry(
            &mut map,
            "up-retry",
            true,
            7_000,
            StagedSendOutcome::SendError(&http_403),
        );
        assert_eq!(removed_403, Some(PathBuf::from("staged-retry.part")));
        assert!(!map.contains_key("up-retry"));

        map.insert("up-cancel".to_string(), mk_entry("cancel", 1_000));
        let cancel_err = anyhow::anyhow!(UPLOAD_CANCELLED_ERR);
        assert_eq!(
            finalize_staged_raw_upload_entry(
                &mut map,
                "up-cancel",
                true,
                7_000,
                StagedSendOutcome::SendError(&cancel_err),
            ),
            Some(PathBuf::from("staged-cancel.part"))
        );

        map.insert("up-nokeep".to_string(), mk_entry("nokeep", 1_000));
        assert_eq!(
            finalize_staged_raw_upload_entry(
                &mut map,
                "up-nokeep",
                false,
                7_000,
                StagedSendOutcome::SendError(&net_err),
            ),
            Some(PathBuf::from("staged-nokeep.part"))
        );

        for (id, outcome) in [
            ("up-ok", StagedSendOutcome::Success),
            ("up-exp", StagedSendOutcome::SessionExpired),
            ("up-ep", StagedSendOutcome::AuthEpochChanged),
            ("up-val", StagedSendOutcome::ValidationError),
        ] {
            map.insert(id.to_string(), mk_entry(id, 1_000));
            assert_eq!(
                finalize_staged_raw_upload_entry(&mut map, id, true, 8_000, outcome),
                Some(PathBuf::from(format!("staged-{id}.part")))
            );
            assert!(!map.contains_key(id));
        }

        let guard1 = ActiveStagedSendGuard::try_acquire("concurrent-stage-1").unwrap();
        assert!(ActiveStagedSendGuard::try_acquire("concurrent-stage-1").is_err());

        let mut prune_map = HashMap::new();
        prune_map.insert("concurrent-stage-1".to_string(), mk_entry("active", 1));
        prune_map.insert("stale-idle-1".to_string(), mk_entry("idle", 1));
        let evicted = prune_staged_raw_uploads(
            &mut prune_map,
            1 + STAGED_RAW_UPLOAD_TTL_MS + 10_000,
            false,
        );
        assert_eq!(evicted, vec![PathBuf::from("staged-idle.part")]);
        assert!(prune_map.contains_key("concurrent-stage-1"));

        {
            let mut st = active_staged_state().lock().unwrap();
            assert!(st.active.contains("concurrent-stage-1"));
            st.deferred_aborts.insert("concurrent-stage-1".to_string());
        }
        assert!(guard1.release_and_take_deferred_abort());
        drop(guard1);

        let guard2 = ActiveStagedSendGuard::try_acquire("concurrent-stage-1").unwrap();
        assert!(!guard2.release_and_take_deferred_abort());
        drop(guard2);
    }

    #[test]
    fn video_filename_detection_and_ffmpeg_probe_parser_p0_5() {
        assert!(is_video_file_name("clip.MP4"));
        assert!(is_video_file_name("capture.mov"));
        assert!(is_video_file_name("screen.webm"));
        assert!(!is_video_file_name("photo.jpg"));
        assert!(!is_video_file_name("doc.pdf"));

        let sample_stderr = "\
Input #0, mov,mp4,m4a,3gp,3g2,mj2, from 'demo.mp4':
  Duration: 00:01:23.45, start: 0.000000, bitrate: 1842 kb/s
  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(tv, bt709), 1920x1080 [SAR 1:1 DAR 16:9], 1700 kb/s, 30 fps
  Stream #0:1[0x2](und): Audio: aac (LC) (mp4a / 0x6134706D), 48000 Hz, stereo, fltp, 128 kb/s
";
        let (dur_ms, w, h) = parse_ffmpeg_probe_output(sample_stderr);
        assert_eq!(dur_ms, 83_450);
        assert_eq!(w, 1920);
        assert_eq!(h, 1080);
    }

    #[test]
    fn media_protocol_hardening_svg_sniffing_csp_thumb_full_and_auto_ingest_cap() {
        assert!(should_serve_full_without_range(
            false,
            "thumb",
            32 * 1024 * 1024
        ));
        assert!(should_serve_full_without_range(
            false,
            "image",
            MEDIA_PROTOCOL_IMAGE_FULL_MAX_BYTES
        ));
        assert!(!should_serve_full_without_range(
            false,
            "thumb",
            MEDIA_PROTOCOL_IMAGE_FULL_MAX_BYTES + 1
        ));

        let resp = build_media_success_response(
            200,
            "image/png",
            4,
            None,
            None,
            None,
            vec![137, 80, 78, 71],
        );
        assert_eq!(
            resp.headers()
                .get("content-security-policy")
                .and_then(|v| v.to_str().ok()),
            Some("default-src 'none'; sandbox")
        );

        assert_eq!(
            infer_mime_from_filename_and_bytes("vector.svg", None),
            "image/svg+xml"
        );
        assert_eq!(
            infer_mime_from_filename_and_bytes("vector.svgz", None),
            "image/svg+xml"
        );
        assert!(is_forbidden_svg_mime(infer_mime_from_filename_and_bytes(
            "vector.svg",
            None
        )));
        assert!(is_forbidden_local_svg("logo.SVG", b""));
        assert!(is_forbidden_local_svg("logo.svgz", b""));
        assert!(is_forbidden_local_svg(
            "disguised.png",
            b"\xEF\xBB\xBF<?xml version=\"1.0\"?><svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"
        ));
        assert!(is_forbidden_local_svg(
            "disguised.bin",
            b"<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\">"
        ));
        assert!(!is_forbidden_local_svg(
            "photo.png",
            b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR"
        ));
        assert!(!is_forbidden_local_svg(
            "invoice.xml",
            b"<?xml version=\"1.0\"?><HDon><DLHDon></DLHDon></HDon>"
        ));

        assert!(!should_auto_ingest_outgoing_attachment(0));
        assert!(should_auto_ingest_outgoing_attachment(
            MEDIA_VAULT_AUTO_INGEST_MAX_BYTES
        ));
        assert!(!should_auto_ingest_outgoing_attachment(
            MEDIA_VAULT_AUTO_INGEST_MAX_BYTES + 1
        ));

        assert_eq!(
            resp.headers()
                .get("cache-control")
                .and_then(|v| v.to_str().ok()),
            Some("no-store")
        );

        assert_eq!(
            classify_media_protocol_priority(false, "image", None, Some("t1"), true),
            zalo_core::media_vault::DownloadPriority::Urgent
        );
        assert_eq!(
            classify_media_protocol_priority(false, "image", Some("t1"), Some("t1"), false),
            zalo_core::media_vault::DownloadPriority::ActiveThread
        );
        assert_eq!(
            classify_media_protocol_priority(false, "thumb", Some("t1"), Some("t1"), false),
            zalo_core::media_vault::DownloadPriority::Urgent
        );
        assert_eq!(
            classify_media_protocol_priority(false, "image", Some("t2"), Some("t1"), false),
            zalo_core::media_vault::DownloadPriority::Normal
        );
        assert_eq!(
            map_media_protocol_error(&anyhow::Error::new(
                zalo_core::session::MediaDownloadError::UnreachableHost {
                    host: "f20-zpg.zdn.vn".to_string(),
                }
            )),
            504
        );

        #[cfg(target_os = "windows")]
        {
            assert!(should_apply_mark_of_the_web(Path::new("report.xlsm")));
            assert!(should_apply_mark_of_the_web(Path::new("report.xlsb")));
            assert!(should_apply_mark_of_the_web(Path::new("report.xls")));
            assert!(should_apply_mark_of_the_web(Path::new("template.xltm")));
            assert!(should_apply_mark_of_the_web(Path::new("addin.xlam")));
            assert!(should_apply_mark_of_the_web(Path::new("setup.exe")));
            assert!(!should_apply_mark_of_the_web(Path::new("plain.xlsx")));
            assert!(!should_apply_mark_of_the_web(Path::new("plain.xltx")));
        }
    }
}
