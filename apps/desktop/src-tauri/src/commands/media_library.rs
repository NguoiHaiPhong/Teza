use std::path::{Path, PathBuf};

use tauri::{AppHandle, Emitter, Manager, State};
use zalo_core::chat::{messaging, MessageDto, ThreadKind};
use zalo_core::klipy::{
    anonymize_klipy_customer_id, klipy_status, resolve_klipy_key,
    save_custom_klipy_key, KlipyBrowsePage, KlipyMediaItem, KlipyMediaKind, KlipyStatusDto,
};
use zalo_core::store::{
    is_valid_media_library_id, MediaLibraryStatsDto, SaveMediaLibraryInput, SavedMediaItemDto,
    MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES, MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
    MEDIA_LIBRARY_MAX_FILE_BYTES,
};

use crate::commands::chat::persist_and_emit_sent_message;
use crate::runtime::AppState;

fn current_uid_opt(uid: &str) -> Option<&str> {
    let trimmed = uid.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

async fn resolve_library_dir(state: &AppState) -> PathBuf {
    let uid = {
        let sess = state.session.lock().await;
        sess.profile.uid.clone()
    };
    state.paths.gif_meme_library_dir(current_uid_opt(&uid))
}

pub(crate) fn is_gif_message(msg: &MessageDto) -> bool {
    let mt = msg.msg_type.trim().to_ascii_lowercase();
    if matches!(mt.as_str(), "chat.gif" | "gif" | "49") {
        return true;
    }
    let url_path = msg
        .attachment_url
        .as_deref()
        .map(|u| u.split(['?', '#']).next().unwrap_or(u).to_ascii_lowercase())
        .unwrap_or_default();
    let name_lower = msg
        .attachment_name
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();
    url_path.ends_with(".gif") || name_lower.ends_with(".gif")
}

/// Spawns a best-effort background task that caches an incoming/outgoing chat GIF
/// into the local GIF/Meme library (deduplicated via SHA-256, LRU capped at 1 GB / 1000 items).
/// Never runs for hidden threads or self-destructing (TTL) messages.
pub(crate) fn spawn_autosave_chat_gif(
    app: &AppHandle,
    msg: &MessageDto,
    thread_is_hidden: bool,
) {
    if thread_is_hidden || msg.is_recalled || msg.ttl_ms > 0 || !is_gif_message(msg) {
        return;
    }
    let Some(raw_url) = msg
        .attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|u| u.starts_with("https://") || u.starts_with("http://"))
        .map(str::to_string)
    else {
        return;
    };
    let title = msg
        .attachment_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "teza-gif.gif")
        .unwrap_or("")
        .to_string();
    let app_clone = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = app_clone.state::<AppState>();
        let (sess_snapshot, uid) = {
            let sess = state.session.lock().await;
            (sess.clone_shallow(), sess.profile.uid.clone())
        };
        let Ok(normalized) = zalo_core::session::normalize_allowed_gif_url(&raw_url) else {
            return;
        };
        let Ok(Ok((bytes, _ext))) = tokio::time::timeout(
            std::time::Duration::from_secs(10),
            sess_snapshot.download_gif_bytes(normalized.as_str(), MEDIA_LIBRARY_MAX_FILE_BYTES),
        )
        .await
        else {
            return;
        };
        let lib_dir = state.paths.gif_meme_library_dir(current_uid_opt(&uid));
        let (width, height) =
            zalo_core::chat::messaging::detect_image_dimensions(&bytes).unwrap_or((0, 0));
        let input = SaveMediaLibraryInput {
            kind: "gif".into(),
            title,
            tags: String::new(),
            width,
            height,
            source: "chat".into(),
            source_url: normalized.to_string(),
            pinned: false,
        };
        let saved = {
            let store = state.store.lock().await;
            store.save_media_library_bytes(
                &lib_dir,
                &bytes,
                &input,
                MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
                MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
            )
        };
        if saved.is_ok() {
            let _ = app_clone.emit("core://media-library-updated", ());
        }
    });
}

#[tauri::command]
pub(crate) async fn media_library_list(
    state: State<'_, AppState>,
    kind: Option<String>,
    pinned_only: Option<bool>,
    query: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<SavedMediaItemDto>, String> {
    let store = state.store.lock().await;
    store
        .list_media_library(
            kind.as_deref(),
            pinned_only.unwrap_or(false),
            query.as_deref().unwrap_or(""),
            limit.unwrap_or(200),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn media_library_stats(
    state: State<'_, AppState>,
) -> Result<MediaLibraryStatsDto, String> {
    let dir = resolve_library_dir(&state).await;
    let store = state.store.lock().await;
    store
        .get_media_library_stats(&dir)
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn media_library_save_from_url(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    kind: Option<String>,
    title: Option<String>,
    tags: Option<String>,
    source: Option<String>,
    pinned: Option<bool>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<SavedMediaItemDto, String> {
    let clean_url = url.trim();
    if clean_url.is_empty() {
        return Err("Thiếu đường dẫn ảnh".into());
    }
    let normalized = zalo_core::session::normalize_allowed_gif_url(clean_url)
        .map_err(|origin| format!("Nguồn ảnh không được phép ({origin})"))?;
    let (sess_snapshot, uid) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), sess.profile.uid.clone())
    };
    let bytes = sess_snapshot
        .download_library_media_bytes(normalized.as_str(), MEDIA_LIBRARY_MAX_FILE_BYTES)
        .await
        .map_err(|e| format!("Không tải được tệp về kho cục bộ: {e}"))?;
    let (det_w, det_h) =
        zalo_core::chat::messaging::detect_image_dimensions(&bytes).unwrap_or((0, 0));
    let dir = state.paths.gif_meme_library_dir(current_uid_opt(&uid));
    let input = SaveMediaLibraryInput {
        kind: kind.unwrap_or_else(|| "gif".into()),
        title: title.unwrap_or_default(),
        tags: tags.unwrap_or_default(),
        width: width.filter(|&w| w > 0).unwrap_or(det_w),
        height: height.filter(|&h| h > 0).unwrap_or(det_h),
        source: source.unwrap_or_else(|| "klipy".into()),
        source_url: normalized.to_string(),
        pinned: pinned.unwrap_or(false),
    };
    let saved = {
        let store = state.store.lock().await;
        store
            .save_media_library_bytes(
                &dir,
                &bytes,
                &input,
                MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
                MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
            )
            .map_err(|e| e.to_string())?
    };
    let _ = app.emit("core://media-library-updated", ());
    Ok(saved)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn media_library_save_from_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    base64_data: String,
    kind: Option<String>,
    title: Option<String>,
    tags: Option<String>,
    source: Option<String>,
    pinned: Option<bool>,
    width: Option<u32>,
    height: Option<u32>,
) -> Result<SavedMediaItemDto, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let trimmed = base64_data
        .trim()
        .split_once(";base64,")
        .map(|(_, rest)| rest)
        .unwrap_or_else(|| base64_data.trim());
    let bytes = B64
        .decode(trimmed)
        .map_err(|_| "Dữ liệu ảnh không hợp lệ".to_string())?;
    let (det_w, det_h) =
        zalo_core::chat::messaging::detect_image_dimensions(&bytes).unwrap_or((0, 0));
    let dir = resolve_library_dir(&state).await;
    let input = SaveMediaLibraryInput {
        kind: kind.unwrap_or_else(|| "meme".into()),
        title: title.unwrap_or_default(),
        tags: tags.unwrap_or_default(),
        width: width.filter(|&w| w > 0).unwrap_or(det_w),
        height: height.filter(|&h| h > 0).unwrap_or(det_h),
        source: source.unwrap_or_else(|| "upload".into()),
        source_url: String::new(),
        pinned: pinned.unwrap_or(false),
    };
    let saved = {
        let store = state.store.lock().await;
        store
            .save_media_library_bytes(
                &dir,
                &bytes,
                &input,
                MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
                MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
            )
            .map_err(|e| e.to_string())?
    };
    let _ = app.emit("core://media-library-updated", ());
    Ok(saved)
}

#[tauri::command]
pub(crate) async fn media_library_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    pinned: bool,
) -> Result<bool, String> {
    if !is_valid_media_library_id(&id) {
        return Err("Mã mục kho không hợp lệ".into());
    }
    let ok = {
        let store = state.store.lock().await;
        store
            .set_media_library_pinned(&id, pinned)
            .map_err(|e| e.to_string())?
    };
    if ok {
        let _ = app.emit("core://media-library-updated", ());
    }
    Ok(ok)
}

#[tauri::command]
pub(crate) async fn media_library_update_meta(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    title: String,
    tags: String,
) -> Result<bool, String> {
    if !is_valid_media_library_id(&id) {
        return Err("Mã mục kho không hợp lệ".into());
    }
    let ok = {
        let store = state.store.lock().await;
        store
            .update_media_library_meta(&id, &title, &tags)
            .map_err(|e| e.to_string())?
    };
    if ok {
        let _ = app.emit("core://media-library-updated", ());
    }
    Ok(ok)
}

#[tauri::command]
pub(crate) async fn media_library_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    if !is_valid_media_library_id(&id) {
        return Err("Mã mục kho không hợp lệ".into());
    }
    let dir = resolve_library_dir(&state).await;
    let ok = {
        let store = state.store.lock().await;
        store
            .delete_media_library_item(&dir, &id)
            .map_err(|e| e.to_string())?
    };
    if ok {
        let _ = app.emit("core://media-library-updated", ());
    }
    Ok(ok)
}

#[tauri::command]
pub(crate) async fn media_library_clear_unpinned(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    let dir = resolve_library_dir(&state).await;
    let count = {
        let store = state.store.lock().await;
        store
            .clear_unpinned_media_library(&dir)
            .map_err(|e| e.to_string())?
    };
    if count > 0 {
        let _ = app.emit("core://media-library-updated", ());
    }
    Ok(count)
}

#[tauri::command]
pub(crate) async fn media_library_open_folder(state: State<'_, AppState>) -> Result<(), String> {
    let dir = resolve_library_dir(&state).await;
    zalo_core::data_dir::ensure_private_dir(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Không mở được thư mục kho: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = dir;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn media_library_send_item(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    id: String,
    caption: Option<String>,
) -> Result<MessageDto, String> {
    let tid = thread_id.trim().to_string();
    if tid.is_empty() {
        return Err("Thiếu mã hội thoại".into());
    }
    if !is_valid_media_library_id(&id) {
        return Err("Mã mục kho không hợp lệ".into());
    }
    let dir = resolve_library_dir(&state).await;
    let (item, file_path, kind, ttl_ms) = {
        let store = state.store.lock().await;
        let item = store
            .get_media_library_item(&id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tệp trong kho cục bộ".to_string())?;
        let Some((path, _mime)) = store
            .resolve_media_library_file_path(&dir, &id)
            .map_err(|e| e.to_string())?
        else {
            return Err("Tệp không còn tồn tại trên đĩa".into());
        };
        let _ = store.touch_media_library_item(&id);
        let kind = store
            .get_thread_kind(&tid)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&tid).unwrap_or(0);
        (item, path, kind, ttl)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let clean_caption = caption.unwrap_or_default();
    let display_name = {
        let slug: String = item
            .title
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .take(28)
            .collect();
        if slug.is_empty() {
            format!("teza-{}.{}", item.kind, item.ext)
        } else {
            format!("{slug}.{}", item.ext)
        }
    };
    if !sess_snapshot.is_authenticated() {
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let msg = MessageDto {
            msg_id: format!("local-lib-{now_ms}"),
            thread_id: tid,
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: if clean_caption.trim().is_empty() {
                if item.ext == "gif" {
                    "[Ảnh GIF]".into()
                } else {
                    "[Hình ảnh]".into()
                }
            } else {
                clean_caption.trim().to_string()
            },
            msg_type: if item.ext == "gif" {
                "chat.gif".into()
            } else {
                "chat.photo".into()
            },
            ts: now_ms,
            is_outgoing: true,
            attachment_url: Some(format!(
                "http://teza-media.localhost/library?id={}&t={}",
                item.id, state.media_protocol_token
            )),
            attachment_name: Some(display_name),
            ttl_ms,
            ..Default::default()
        };
        let _ = app.emit("core://media-library-updated", ());
        return persist_and_emit_sent_message(&app, &state, msg).await;
    }

    let msg = messaging::send_attachment_file_named(
        &sess_snapshot,
        &tid,
        kind,
        Path::new(&file_path),
        &display_name,
        &clean_caption,
        None,
    )
    .await
    .map_err(|e| format!("Không gửi được tệp từ kho: {e}"))?;
    let _ = app.emit("core://media-library-updated", ());
    persist_and_emit_sent_message(&app, &state, msg).await
}

#[tauri::command]
pub(crate) async fn klipy_get_status(state: State<'_, AppState>) -> Result<KlipyStatusDto, String> {
    Ok(klipy_status(&state.paths.root))
}

#[tauri::command]
pub(crate) async fn klipy_set_api_key(
    state: State<'_, AppState>,
    api_key: String,
) -> Result<KlipyStatusDto, String> {
    save_custom_klipy_key(&state.paths.root, &api_key).map_err(|e| e.to_string())?;
    Ok(klipy_status(&state.paths.root))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn klipy_browse_page(
    state: State<'_, AppState>,
    kind: Option<String>,
    query: Option<String>,
    locale: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<KlipyBrowsePage, String> {
    let (key_opt, _source) = resolve_klipy_key(&state.paths.root);
    let Some(api_key) = key_opt else {
        return Err("KLIPY_NOT_CONFIGURED".into());
    };
    let (relay, uid) = {
        let r = state.relay_cfg.lock().await.clone();
        let sess = state.session.lock().await;
        (r, sess.profile.uid.clone())
    };
    if relay.enabled {
        return Err("KLIPY_RELAY_BLOCKED".into());
    }
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(12))
        .build()
        .map_err(|e| e.to_string())?;
    let customer_id = anonymize_klipy_customer_id(&uid);
    let media_kind = KlipyMediaKind::parse_str(kind.as_deref().unwrap_or("gif"));
    zalo_core::klipy::klipy_browse_page(
        &client,
        &api_key,
        media_kind,
        query.as_deref().unwrap_or(""),
        &customer_id,
        locale.as_deref().unwrap_or("vn"),
        page.unwrap_or(1),
        per_page.unwrap_or(24),
    )
    .await
    .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn klipy_browse(
    state: State<'_, AppState>,
    kind: Option<String>,
    query: Option<String>,
    locale: Option<String>,
    page: Option<u32>,
    per_page: Option<u32>,
) -> Result<Vec<KlipyMediaItem>, String> {
    klipy_browse_page(state, kind, query, locale, page, per_page)
        .await
        .map(|p| p.items)
}
