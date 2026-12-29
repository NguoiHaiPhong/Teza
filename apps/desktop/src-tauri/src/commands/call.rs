use std::path::Path;
use std::sync::Arc;
use tauri::{AppHandle, State};

use crate::call;
use crate::call_captions::{CallCaptionStateDto, CallCaptionUpdate, CallCaptionsContext};
use crate::call_recordings::{
    CallRecordingEntry, CallRecordingPrefs, CallRecordingSegmentDto, CallRecordingStateDto,
    CallRecordingsStore,
};
use crate::commands::chat::ensure_not_passcode_locked;
use crate::runtime::AppState;
use zalo_core::ai::{ai_chat_stream_with_relay, check_ai_relay_policy, AiBackend, AiOperation};

#[tauri::command]
pub(crate) async fn call_get_state(state: State<'_, AppState>) -> Result<call::CallStateDto, String> {
    let (authed, relay_enabled) = {
        let sess = state.session.lock().await;
        (sess.is_authenticated(), sess.relay.enabled)
    };
    Ok(state
        .call_mgr
        .get_state(authed, relay_enabled, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_list_devices(state: State<'_, AppState>) -> Result<call::CallDevicesDto, String> {
    state.call_mgr.list_devices().await
}

#[tauri::command]
pub(crate) async fn call_set_devices(
    state: State<'_, AppState>,
    input_device: Option<String>,
    output_device: Option<String>,
) -> Result<call::CallDevicesDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .call_mgr
        .set_devices(input_device, output_device)
        .await
}

#[tauri::command]
pub(crate) async fn call_reconnect_audio(
    state: State<'_, AppState>,
) -> Result<call::CallDevicesDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.call_mgr.reconnect_audio().await
}

#[tauri::command]
pub(crate) async fn call_test_audio(state: State<'_, AppState>) -> Result<call::CallAudioTestResultDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state.call_mgr.test_audio().await
}

#[tauri::command]
pub(crate) async fn call_start_voice(
    app: AppHandle,
    state: State<'_, AppState>,
    partner_id: String,
    partner_name: Option<String>,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .call_mgr
        .start_outgoing_call_for_session(
            &app,
            &state.session,
            &state.store,
            partner_id,
            partner_name,
            false,
        )
        .await
}

#[tauri::command]
pub(crate) async fn call_start_video(
    app: AppHandle,
    state: State<'_, AppState>,
    partner_id: String,
    partner_name: Option<String>,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .call_mgr
        .start_outgoing_call_for_session(
            &app,
            &state.session,
            &state.store,
            partner_id,
            partner_name,
            true,
        )
        .await
}

#[tauri::command]
pub(crate) async fn call_answer(
    state: State<'_, AppState>,
    call_id: Option<i64>,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        if sess.relay.enabled {
            return Err(teza_call::CallError::RelayUnsupported.to_string());
        }
    }
    let eng = state
        .call_mgr
        .active_engine()
        .await
        .ok_or_else(|| "Không có cuộc gọi đến nào đang hoạt động".to_string())?;
    eng.answer_call_by_id(call_id, true)
        .await
        .map_err(|e| e.to_string())?;
    Ok(state
        .call_mgr
        .get_state(true, false, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_decline(
    state: State<'_, AppState>,
    call_id: Option<i64>,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        if sess.relay.enabled {
            return Err(teza_call::CallError::RelayUnsupported.to_string());
        }
    }
    if let Some(eng) = state.call_mgr.active_engine().await {
        eng.answer_call_by_id(call_id, false)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(state
        .call_mgr
        .get_state(true, false, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_hangup(app: AppHandle, state: State<'_, AppState>) -> Result<call::CallStateDto, String> {
    let (authed, relay_enabled) = {
        let sess = state.session.lock().await;
        (sess.is_authenticated(), sess.relay.enabled)
    };
    if relay_enabled || !authed {
        state
            .call_mgr
            .teardown_for_session(Some(&app), &state.session)
            .await;
        let (now_authed, now_relay) = {
            let sess = state.session.lock().await;
            (sess.is_authenticated(), sess.relay.enabled)
        };
        return Ok(state
            .call_mgr
            .get_state(now_authed, now_relay, &state.store)
            .await);
    }
    if let Some(eng) = state.call_mgr.active_engine().await {
        let _ = eng.end_call().await;
    }
    Ok(state
        .call_mgr
        .get_state(true, false, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_set_mute(
    state: State<'_, AppState>,
    muted: bool,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        if sess.relay.enabled {
            return Err(teza_call::CallError::RelayUnsupported.to_string());
        }
    }
    let eng = state
        .call_mgr
        .active_engine()
        .await
        .ok_or_else(|| "Không có cuộc gọi nào đang hoạt động".to_string())?;
    eng.set_mic_muted(muted).await.map_err(|e| e.to_string())?;
    Ok(state
        .call_mgr
        .get_state(true, false, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_set_camera(
    state: State<'_, AppState>,
    enabled: bool,
) -> Result<call::CallStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        if sess.relay.enabled {
            return Err(teza_call::CallError::RelayUnsupported.to_string());
        }
    }
    let eng = state
        .call_mgr
        .active_engine()
        .await
        .ok_or_else(|| "Không có cuộc gọi nào đang hoạt động".to_string())?;
    eng.set_cam_enabled(enabled)
        .await
        .map_err(|e| e.to_string())?;
    Ok(state
        .call_mgr
        .get_state(true, false, &state.store)
        .await)
}

#[tauri::command]
pub(crate) async fn call_push_video_frame(
    state: State<'_, AppState>,
    call_id: i64,
    data_b64: String,
) -> Result<bool, String> {
    state
        .call_mgr
        .push_outbound_video_frame_for_session(&state.session, call_id, &data_b64)
        .await
}

#[tauri::command]
pub(crate) async fn call_request_video_keyframe(
    state: State<'_, AppState>,
    call_id: Option<i64>,
) -> Result<bool, String> {
    {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() || sess.relay.enabled {
            return Ok(false);
        }
    }
    Ok(state
        .call_mgr
        .request_remote_video_keyframe(call_id)
        .await)
}

pub(crate) async fn voice_store(state: &AppState) -> Result<Arc<CallRecordingsStore>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let session = state.session.lock().await;
    if !session.is_authenticated() {
        return Err("Cần đăng nhập.".into());
    }
    state.call_mgr.recordings_store(&session.profile.uid)
}

pub(crate) fn check_voice_epoch(state: &AppState, epoch: u64) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    if state.account.current_epoch() != epoch {
        return Err("Phiên tài khoản đã thay đổi.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn call_recording_get_state(
    state: State<'_, AppState>,
) -> Result<CallRecordingStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let status = state.call_mgr.recording_state(&store).await;
    check_voice_epoch(&state, epoch)?;
    Ok(status)
}

#[tauri::command]
pub(crate) async fn call_recording_start(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CallRecordingStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    state
        .call_mgr
        .start_recording(&app, &voice_store(&state).await?, &state.store)
        .await
}

#[tauri::command]
pub(crate) async fn call_recording_stop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<CallRecordingEntry>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let entry = state
        .call_mgr
        .stop_recording(&app, &voice_store(&state).await?)
        .await?;
    check_voice_epoch(&state, epoch)?;
    Ok(entry)
}

#[tauri::command]
pub(crate) async fn call_recording_get_prefs(
    state: State<'_, AppState>,
) -> Result<CallRecordingPrefs, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(voice_store(&state).await?.prefs())
}

#[tauri::command]
pub(crate) async fn call_recording_set_prefs(
    state: State<'_, AppState>,
    auto_record: bool,
) -> Result<CallRecordingPrefs, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    voice_store(&state)
        .await?
        .set_prefs(CallRecordingPrefs { auto_record })
}

#[tauri::command]
pub(crate) async fn call_recordings_list(
    state: State<'_, AppState>,
) -> Result<Vec<CallRecordingEntry>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let result = voice_store(&state).await?.list().await?;
    check_voice_epoch(&state, epoch)?;
    Ok(result)
}

#[tauri::command]
pub(crate) async fn call_recording_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    voice_store(&state).await?.delete(&id).await
}

#[tauri::command]
pub(crate) async fn call_recording_read_audio(
    state: State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let audio = voice_store(&state).await?.read_audio_data_url(&id).await?;
    check_voice_epoch(&state, epoch)?;
    Ok(audio)
}

#[tauri::command]
pub(crate) async fn call_recording_open_folder(
    state: State<'_, AppState>,
    id: Option<String>,
) -> Result<(), String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let target_file = match id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(rec_id) => store.get(rec_id).await?.map(|e| e.file_path),
        None => None,
    };
    check_voice_epoch(&state, epoch)?;
    let dir = store.dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(target_os = "windows")]
    {
        if let Some(ref fp) = target_file {
            if Path::new(fp).is_file() {
                std::process::Command::new("explorer.exe")
                    .arg(format!("/select,{fp}"))
                    .spawn()
                    .map_err(|e| format!("Không mở được thư mục ghi âm: {e}"))?;
                return Ok(());
            }
        }
        std::process::Command::new("explorer.exe")
            .arg(&dir)
            .spawn()
            .map_err(|e| format!("Không mở được thư mục ghi âm: {e}"))?;
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = target_file;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn call_recording_transcribe(
    state: State<'_, AppState>,
    id: String,
    language: Option<String>,
) -> Result<CallRecordingEntry, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let entry = store
        .get(&id)
        .await?
        .ok_or_else(|| "Không tìm thấy bản ghi âm cuộc gọi.".to_string())?;
    let partner_label = if entry.partner_name.trim().is_empty() {
        "Đối phương"
    } else {
        entry.partner_name.as_str()
    };
    check_voice_epoch(&state, epoch)?;
    let result = state
        .stt
        .transcribe_wav(
            Path::new(&entry.file_path),
            language,
            entry.channels >= 2,
            Some("Bạn"),
            Some(partner_label),
        )
        .await?;
    check_voice_epoch(&state, epoch)?;
    let segments: Vec<CallRecordingSegmentDto> = result
        .segments
        .into_iter()
        .map(|s| CallRecordingSegmentDto {
            speaker: s.speaker,
            start: s.start,
            end: s.end,
            text: s.text,
        })
        .collect();
    let entry = store.update_transcript(&id, result.text, segments).await?;
    check_voice_epoch(&state, epoch)?;
    Ok(entry)
}

#[tauri::command]
pub(crate) async fn call_recording_summarize(
    state: State<'_, AppState>,
    id: String,
) -> Result<CallRecordingEntry, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let epoch = state.account.current_epoch();
    let store = voice_store(&state).await?;
    let entry = store
        .get(&id)
        .await?
        .ok_or_else(|| "Không tìm thấy bản ghi âm cuộc gọi.".to_string())?;
    let transcript = entry
        .transcript
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "Chưa có nội dung chép lời cho cuộc gọi này. Hãy bấm Chép lời trước khi tóm tắt bằng AI."
                .to_string()
        })?
        .to_string();

    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi tóm tắt.".into(),
        );
    }
    if cfg.backend == AiBackend::Zeroclaw && state.zeroclaw_installing.load(std::sync::atomic::Ordering::SeqCst) {
        return Err("Đang cài đặt ZeroClaw, vui lòng đợi hoàn tất.".into());
    }
    if cfg.backend == AiBackend::Antigravity
        && state
            .antigravity_installing
            .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("Đang cài đặt Antigravity CLI, vui lòng đợi hoàn tất.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::SummarizeUnread)
        .map_err(|e| e.to_string())?;

    let prompt = format!(
        "Hãy tóm tắt ngắn gọn, rõ ràng bằng tiếng Việt nội dung cuộc gọi giữa Bạn và {} dưới đây theo 3 mục gạch đầu dòng:\n\
         1. Chủ đề chính\n\
         2. Các điểm đã thống nhất\n\
         3. Việc cần làm tiếp theo (nếu có)\n\n\
         Không thêm lời chào mở đầu hay kết luận thừa.\n\n\
         --- NỘI DUNG CUỘC GỌI ---\n{}",
        entry.partner_name,
        transcript
    );
    check_voice_epoch(&state, epoch)?;
    let reply = ai_chat_stream_with_relay(
        &cfg,
        &relay,
        Some(&state.paths.root),
        &[],
        &prompt,
        |_| {},
    )
    .await
    .map_err(|e| format!("Không tóm tắt được cuộc gọi bằng AI: {e}"))?;

    let summary_text = reply.text.trim().to_string();
    if summary_text.is_empty() {
        return Err("AI trả về nội dung tóm tắt trống.".to_string());
    }
    check_voice_epoch(&state, epoch)?;
    let entry = store.update_ai_summary(&id, summary_text).await?;
    check_voice_epoch(&state, epoch)?;
    Ok(entry)
}

fn build_captions_context(state: &State<'_, AppState>) -> CallCaptionsContext {
    CallCaptionsContext {
        call_mgr: state.call_mgr.clone(),
        store: state.store.clone(),
        stt: state.stt.clone(),
        translate_cfg: state.translate_cfg.clone(),
        ai_cfg: state.ai_config.clone(),
        relay_cfg: state.relay_cfg.clone(),
    }
}

#[tauri::command]
pub(crate) async fn call_caption_get_state(
    state: State<'_, AppState>,
) -> Result<CallCaptionStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.call_captions.state().await)
}

#[tauri::command]
pub(crate) async fn call_caption_start(
    app: AppHandle,
    state: State<'_, AppState>,
    update: Option<CallCaptionUpdate>,
) -> Result<CallCaptionStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let ctx = build_captions_context(&state);
    state.call_captions.start(&app, ctx, update).await
}

#[tauri::command]
pub(crate) async fn call_caption_stop(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<CallCaptionStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    Ok(state.call_captions.stop(&app, &state.call_mgr).await)
}

#[tauri::command]
pub(crate) async fn call_caption_update(
    app: AppHandle,
    state: State<'_, AppState>,
    update: CallCaptionUpdate,
) -> Result<CallCaptionStateDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let ctx = build_captions_context(&state);
    state.call_captions.update(&app, ctx, update).await
}

#[tauri::command]
pub(crate) async fn call_caption_summarize(
    state: State<'_, AppState>,
    partner_name: String,
    transcript: String,
) -> Result<String, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let clean = transcript.trim();
    if clean.is_empty() {
        return Err("Chưa có nội dung phụ đề cuộc gọi để tóm tắt.".to_string());
    }
    let cfg = state.ai_config.lock().await.clone();
    if !cfg.enabled {
        return Err(
            "Trợ lý AI đang tắt. Hãy bật Trợ lý AI trong Cài đặt trước khi tóm tắt.".into(),
        );
    }
    if cfg.backend == AiBackend::Zeroclaw
        && state
            .zeroclaw_installing
            .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("Đang cài đặt ZeroClaw, vui lòng đợi hoàn tất.".into());
    }
    if cfg.backend == AiBackend::Antigravity
        && state
            .antigravity_installing
            .load(std::sync::atomic::Ordering::SeqCst)
    {
        return Err("Đang cài đặt Antigravity CLI, vui lòng đợi hoàn tất.".into());
    }
    let relay = state.relay_cfg.lock().await.clone();
    check_ai_relay_policy(&cfg, &relay, AiOperation::SummarizeUnread)
        .map_err(|e| e.to_string())?;

    let who = if partner_name.trim().is_empty() {
        "Đối phương"
    } else {
        partner_name.trim()
    };
    let prompt = format!(
        "Hãy tóm tắt ngắn gọn, rõ ràng bằng tiếng Việt nội dung cuộc gọi giữa Bạn và {who} dưới đây theo 3 mục gạch đầu dòng:\n\
         1. Chủ đề chính\n\
         2. Các điểm đã thống nhất\n\
         3. Việc cần làm tiếp theo (nếu có)\n\n\
         Không thêm lời chào mở đầu hay kết luận thừa.\n\n\
         --- BIÊN BẢN CUỘC GỌI ---\n{clean}"
    );
    let reply = ai_chat_stream_with_relay(
        &cfg,
        &relay,
        Some(&state.paths.root),
        &[],
        &prompt,
        |_| {},
    )
    .await
    .map_err(|e| format!("Không tóm tắt được biên bản cuộc gọi bằng AI: {e}"))?;

    let out = reply.text.trim().to_string();
    if out.is_empty() {
        return Err("AI trả về nội dung tóm tắt trống.".to_string());
    }
    Ok(out)
}
