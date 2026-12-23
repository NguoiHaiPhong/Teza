use std::path::Path;

use tauri::{AppHandle, State};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::commands::media::validate_approved_attachment_or_dir_path;
use crate::file_dialog;
use crate::internet_p2p::{
    P2pCreateSendInput, P2pDownloadProgressDto, P2pSaveRelayConfigInput, P2pShareSessionDto,
    P2pStatusDto,
};
use crate::runtime::AppState;

#[tauri::command]
pub(crate) async fn p2p_get_status(state: State<'_, AppState>) -> Result<P2pStatusDto, String> {
    Ok(state.internet_p2p.get_status().await)
}

#[tauri::command]
pub(crate) async fn p2p_save_relay_config(
    state: State<'_, AppState>,
    input: P2pSaveRelayConfigInput,
) -> Result<P2pStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .internet_p2p
        .save_relay_config(input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn p2p_create_send(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: P2pCreateSendInput,
) -> Result<P2pShareSessionDto, String> {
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
        .internet_p2p
        .create_send_session(app, input)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn p2p_stop_session(
    app: AppHandle,
    state: State<'_, AppState>,
    session_id: String,
) -> Result<P2pStatusDto, String> {
    Ok(state
        .internet_p2p
        .stop_session(Some(&app), &session_id)
        .await)
}

#[tauri::command]
pub(crate) async fn p2p_stop_all(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<P2pStatusDto, String> {
    Ok(state.internet_p2p.stop_all(Some(&app)).await)
}

#[tauri::command]
pub(crate) async fn p2p_download_from_ticket(
    app: AppHandle,
    state: State<'_, AppState>,
    download_id: String,
    ticket: String,
    pin: Option<String>,
) -> Result<P2pDownloadProgressDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .internet_p2p
        .download_from_ticket(
            app,
            state.recent_saved_files.clone(),
            download_id,
            ticket,
            pin,
        )
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn p2p_cancel_download(
    state: State<'_, AppState>,
    download_id: String,
) -> Result<bool, String> {
    Ok(state.internet_p2p.cancel_download(&download_id).await)
}
