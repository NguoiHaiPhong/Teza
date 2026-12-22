use std::path::Path;

use tauri::{AppHandle, State};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::commands::media::validate_approved_attachment_or_dir_path;
use crate::file_dialog;
use crate::lan_share::{
    LanCreateReceiveSessionInput, LanCreateSendSessionInput, LanDownloadProgressDto,
    LanShareSessionDto, LanShareStatusDto,
};
use crate::runtime::{main_window_hwnd, AppState};

#[tauri::command]
pub(crate) async fn lan_share_get_status(
    state: State<'_, AppState>,
) -> Result<LanShareStatusDto, String> {
    Ok(state.lan_share.get_status().await)
}

#[tauri::command]
pub(crate) async fn lan_share_pick_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let owner_hwnd = main_window_hwnd(&app);
    let paths = tokio::task::spawn_blocking(move || file_dialog::pick_multiple_files(owner_hwnd))
        .await
        .map_err(|e| format!("Hộp thoại chọn tệp lỗi: {e}"))??;
    if !paths.is_empty() {
        if let Ok(mut approved) = state.approved_attachment_paths.lock() {
            for p in &paths {
                crate::record_approved_attachment_path(&mut approved, p);
            }
        }
    }
    Ok(paths
        .into_iter()
        .map(|p| {
            file_dialog::normalize_os_display_path(&p)
                .to_string_lossy()
                .into_owned()
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn lan_share_pick_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    title: Option<String>,
) -> Result<Option<String>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let owner_hwnd = main_window_hwnd(&app);
    let dialog_title = title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Chọn thư mục để chia sẻ qua mạng LAN")
        .to_string();
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(owner_hwnd, &dialog_title)
    })
    .await
    .map_err(|e| format!("Hộp thoại chọn thư mục lỗi: {e}"))??;
    if let Some(ref p) = picked {
        if let Ok(mut approved) = state.approved_attachment_paths.lock() {
            crate::record_approved_attachment_path(&mut approved, p);
        }
    }
    Ok(picked.map(|p| {
        file_dialog::normalize_os_display_path(&p)
            .to_string_lossy()
            .into_owned()
    }))
}

#[tauri::command]
pub(crate) async fn lan_share_create_send(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: LanCreateSendSessionInput,
) -> Result<LanShareSessionDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let validated_paths = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .map_err(|_| "Không thể kiểm tra danh sách tệp hợp lệ".to_string())?;
        let mut out = Vec::with_capacity(input.paths.len());
        for raw in &input.paths {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                continue;
            }
            let canonical =
                validate_approved_attachment_or_dir_path(&approved, Path::new(trimmed))?;
            out.push(
                file_dialog::normalize_os_display_path(&canonical)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
        out
    };
    input.paths = validated_paths;
    state
        .lan_share
        .create_send_session(app, state.recent_saved_files.clone(), input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn lan_share_create_receive(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: LanCreateReceiveSessionInput,
) -> Result<LanShareSessionDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    if let Some(raw_dir) = input
        .save_dir
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let canonical = {
            let approved = state
                .approved_attachment_paths
                .lock()
                .map_err(|_| "Không thể kiểm tra danh sách thư mục hợp lệ".to_string())?;
            validate_approved_attachment_or_dir_path(&approved, Path::new(raw_dir))?
        };
        if !canonical.is_dir() {
            return Err("Thư mục nhận tệp không hợp lệ".into());
        }
        input.save_dir = Some(
            file_dialog::normalize_os_display_path(&canonical)
                .to_string_lossy()
                .into_owned(),
        );
    }
    state
        .lan_share
        .create_receive_session(app, state.recent_saved_files.clone(), input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn lan_share_update_ip(
    state: State<'_, AppState>,
    session_id: String,
    ip: String,
) -> Result<LanShareStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .lan_share
        .update_session_ip(&session_id, &ip)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn lan_share_stop_session(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<LanShareStatusDto, String> {
    Ok(state.lan_share.stop_session(&session_id).await)
}

#[tauri::command]
pub(crate) async fn lan_share_stop_all(
    state: State<'_, AppState>,
) -> Result<LanShareStatusDto, String> {
    Ok(state.lan_share.stop_all().await)
}

#[tauri::command]
pub(crate) async fn lan_share_download_from_url(
    app: AppHandle,
    state: State<'_, AppState>,
    download_id: String,
    url: String,
    pin: Option<String>,
) -> Result<LanDownloadProgressDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .lan_share
        .download_from_url(
            Some(&app),
            state.recent_saved_files.clone(),
            download_id,
            url,
            pin,
            None,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn lan_share_cancel_download(
    state: State<'_, AppState>,
    download_id: String,
) -> Result<bool, String> {
    Ok(state.lan_share.cancel_download(&download_id).await)
}
