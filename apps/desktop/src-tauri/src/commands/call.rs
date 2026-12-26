use tauri::{AppHandle, State};

use crate::call;
use crate::commands::chat::ensure_not_passcode_locked;
use crate::runtime::AppState;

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
