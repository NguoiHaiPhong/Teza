use tauri::{AppHandle, Emitter, State};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::file_dialog;
use crate::runtime::{main_window_hwnd, AppState};
use crate::tts::{
    TtsConfigPublicDto, TtsConfigUpdate, TtsServerTestResultDto, TtsStatusDto, TtsVoiceInfoDto,
};

#[tauri::command]
pub(crate) async fn tts_get_config(state: State<'_, AppState>) -> Result<TtsConfigPublicDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.tts.get_config().await.to_public())
}

#[tauri::command]
pub(crate) async fn tts_update_config(
    state: State<'_, AppState>,
    update: TtsConfigUpdate,
) -> Result<TtsConfigPublicDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.tts.update_config(update).await
}

#[tauri::command]
pub(crate) async fn tts_get_status(state: State<'_, AppState>) -> Result<TtsStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.tts.status().await)
}

#[tauri::command]
pub(crate) async fn tts_list_voices(state: State<'_, AppState>) -> Result<Vec<TtsVoiceInfoDto>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.tts.list_voices().await)
}

#[tauri::command]
pub(crate) async fn tts_download_runtime(
    app: AppHandle,
    state: State<'_, AppState>,
    priority: Option<bool>,
) -> Result<TtsStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let throttled = !priority.unwrap_or(true);
    if !throttled && state.tts.boost_download_if_active() {
        return Ok(state.tts.status().await);
    }
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let app_emit = app.clone();
    state
        .tts
        .ensure_downloaded(&relay_cfg, throttled, move |progress| {
            let _ = app_emit.emit("teza://tts-download-progress", &progress);
        })
        .await
}

#[tauri::command]
pub(crate) async fn tts_cancel_download(state: State<'_, AppState>) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.tts.cancel_download();
    Ok(())
}

#[tauri::command]
pub(crate) async fn tts_delete_runtime(state: State<'_, AppState>) -> Result<TtsStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.tts.delete_managed_runtime().await
}

#[tauri::command]
pub(crate) async fn tts_pick_local_dir(app: AppHandle, state: State<'_, AppState>) -> Result<Option<String>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(
            hwnd,
            "Chọn thư mục VieNeu-TTS (chứa vieneu.exe và models/)",
        )
    })
    .await
    .map_err(|e| format!("Lỗi chọn thư mục: {e}"))??;
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) async fn tts_test_server(
    state: State<'_, AppState>,
    url: String,
    api_key: Option<String>,
) -> Result<TtsServerTestResultDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let relay_cfg = state.relay_cfg.lock().await.clone();
    Ok(state
        .tts
        .test_openai_server(&url, api_key.as_deref(), &relay_cfg)
        .await)
}

#[tauri::command]
pub(crate) async fn tts_speak_stream(
    app: AppHandle,
    state: State<'_, AppState>,
    request_id: String,
    text: String,
    voice: Option<String>,
    speed: Option<f32>,
) -> Result<String, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let app_emit = app.clone();
    state
        .tts
        .speak_stream(request_id, text, voice, speed, &relay_cfg, move |ev| {
            let _ = app_emit.emit("teza://tts-stream", &ev);
        })
        .await
}

#[tauri::command]
pub(crate) async fn tts_cancel_speak(
    state: State<'_, AppState>,
    request_id: Option<String>,
) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.tts.cancel_request(request_id.as_deref());
    Ok(())
}
