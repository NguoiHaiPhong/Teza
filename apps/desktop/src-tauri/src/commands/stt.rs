use super::call::{check_voice_epoch, voice_store};
use tauri::{AppHandle, Emitter, State};

use crate::commands::chat::ensure_not_passcode_locked;
use crate::file_dialog;
use crate::runtime::{main_window_hwnd, AppState};
use crate::stt::{
    CachedVoiceTranscript, SttConfig, SttConfigUpdate, SttStatusDto, SttStreamDoneDto,
    SttStreamUpdateDto, SttTranscribeResultDto,
};

#[tauri::command]
pub(crate) async fn stt_get_config(state: State<'_, AppState>) -> Result<SttConfig, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.stt.get_config().await)
}

#[tauri::command]
pub(crate) async fn stt_update_config(
    state: State<'_, AppState>,
    update: SttConfigUpdate,
) -> Result<SttConfig, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.update_config(update).await
}

#[tauri::command]
pub(crate) async fn stt_get_status(state: State<'_, AppState>) -> Result<SttStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.stt.status().await)
}

#[tauri::command]
pub(crate) async fn stt_download_pack(
    app: AppHandle,
    state: State<'_, AppState>,
    language: Option<String>,
) -> Result<SttStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let relay_cfg = state.relay_cfg.lock().await.clone();
    let app_emit = app.clone();
    state
        .stt
        .download_pack(language.as_deref(), &relay_cfg, move |progress| {
            let _ = app_emit.emit("teza://stt-download-progress", &progress);
        })
        .await
}

#[tauri::command]
pub(crate) async fn stt_cancel_download(state: State<'_, AppState>) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.cancel_download();
    Ok(())
}

#[tauri::command]
pub(crate) async fn stt_delete_runtime(state: State<'_, AppState>) -> Result<SttStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.delete_runtime().await
}

#[tauri::command]
pub(crate) async fn stt_delete_language_pack(
    state: State<'_, AppState>,
    language: String,
) -> Result<SttStatusDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.delete_language_pack(&language).await
}

#[tauri::command]
pub(crate) async fn stt_pick_local_dir(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<String>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let hwnd = main_window_hwnd(&app);
    let picked = tokio::task::spawn_blocking(move || {
        file_dialog::pick_directory_with_title(
            hwnd,
            "Chọn thư mục TinyASR (chứa teza-stt-worker.exe và models/)",
        )
    })
    .await
    .map_err(|e| format!("Lỗi chọn thư mục: {e}"))??;
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) async fn stt_stream_start(
    state: State<'_, AppState>,
    language: Option<String>,
) -> Result<String, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.stream_start(language).await
}

#[tauri::command]
pub(crate) async fn stt_stream_push(
    state: State<'_, AppState>,
    session_id: String,
    pcm_i16_b64: String,
    sample_rate: Option<u32>,
) -> Result<SttStreamUpdateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .stt
        .stream_push(&session_id, &pcm_i16_b64, sample_rate)
        .await
}

#[tauri::command]
pub(crate) async fn stt_stream_finish(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<SttStreamDoneDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.stt.stream_finish(&session_id).await
}

#[tauri::command]
pub(crate) async fn stt_stream_cancel(
    state: State<'_, AppState>,
    session_id: String,
) -> Result<(), String> {
    state.stt.stream_cancel(&session_id).await;
    Ok(())
}

#[tauri::command]
pub(crate) async fn stt_transcribe_pcm(
    state: State<'_, AppState>,
    pcm_i16_b64: String,
    sample_rate: Option<u32>,
    language: Option<String>,
    thread_id: Option<String>,
    msg_id: Option<String>,
) -> Result<SttTranscribeResultDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let res = state
        .stt
        .transcribe_pcm(&pcm_i16_b64, sample_rate, language)
        .await?;
    check_voice_epoch(&state, epoch)?;
    if let (Some(tid), Some(mid)) = (thread_id.as_deref(), msg_id.as_deref()) {
        if !tid.trim().is_empty() && !mid.trim().is_empty() && !res.text.trim().is_empty() {
            state
                .stt
                .save_cached_voice_transcript(
                    &store,
                    tid,
                    mid,
                    &res.text,
                    &res.language,
                    res.duration_secs,
                )
                .await;
        }
    }
    check_voice_epoch(&state, epoch)?;
    Ok(res)
}

#[tauri::command]
pub(crate) async fn stt_get_cached_voice_transcript(
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<Option<CachedVoiceTranscript>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let transcript = state
        .stt
        .get_cached_voice_transcript(&store, &thread_id, &msg_id)
        .await;
    check_voice_epoch(&state, epoch)?;
    Ok(transcript)
}
