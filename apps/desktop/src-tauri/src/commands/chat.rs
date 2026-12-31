use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use tokio::task::JoinHandle;
use zalo_core::chat::autodelete;
use zalo_core::chat::board;
use zalo_core::chat::messaging;
use zalo_core::chat::parser::{
    clean_group_id, format_thread_preview, is_raw_numeric_id, pick_str, sticker_image_url,
};
use zalo_core::chat::quick_messages;
use zalo_core::chat::stickers;
use zalo_core::chat::threads;
use zalo_core::chat::{
    BoardListDto, BoardTopicItemDto, BoardUpdatedDto, ChatFolderDto, FolderFilter,
    GroupActionResultDto, MessageDto, PollDto, QuickMessageItemDto, QuickMessageListDto,
    ReminderRsvpListDto, StickerCategoryDto, StickerPackDetailDto, StickerPersonalizedStateDto,
    TextStyleSpanDto, ThreadDetailsDto, ThreadDto, ThreadKind,
};
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::MediaVault;
use zalo_core::qr::{self, QrTicket};
use zalo_core::session::{Session, SessionStatus};
use zalo_core::store::{
    MediaObjectRecord, MessageMediaRecord, MessageStore, NewScheduledMessageInput,
    ScheduledMessageDto, UpdateScheduledMessageInput, MEDIA_CDN_STATUS_OK,
};

use crate::commands::ai::{bump_all_ai_session_epochs, cancel_all_ai_tokens};
use crate::commands::media::{
    infer_media_kind_for_attachment, infer_media_kind_for_download,
    infer_mime_from_filename_and_bytes, local_demo_attachment_message, read_vault_probe_bytes,
    rebind_media_vault_unlocked, unwrap_teza_media_url, validate_approved_attachment_path,
};
use crate::commands::sync::{
    lookup_cloud_candidate, rehydrate_cloud_object, resolve_media_with_tier2_gdrive,
    try_rehydrate_local_hit,
};
use crate::delta::{emit_core_delta, emit_core_delta_for_app, CoreDeltaOp, ThreadDeltaPatch};
use crate::file_dialog;
use crate::runtime::{
    cancel_all_upload_flags, chrono_now_ms, cleanup_ephemeral_session_resources,
    clear_expired_session, ensure_ws_worker, expired_code, is_matching_account_epoch,
    pick_latest_incoming_meta_for_seen, rebind_store_and_reader, restart_ws_worker,
    upsert_ws_non_poll_batch_with_fallback, AppBootstrapSnapshotDto, AppState, AuthStatusDto,
    MessagesAroundResult, MessagesPageDto, QrStartDto, TempFileGuard, ThreadMessagesSyncedPayload,
};

pub(crate) fn merge_refreshed_server_info(live: &mut Session, refreshed: &Session) {
    let mut next_domains = refreshed.domains.clone();
    for (key, live_urls) in &live.domains.service_map_candidates {
        next_domains
            .service_map_candidates
            .entry(key.clone())
            .or_insert_with(|| live_urls.clone());
    }
    next_domains.heal_from_verified();
    live.domains = next_domains;
    live.sharefile_limits = refreshed.sharefile_limits.normalized();
}

fn spawn_authenticated_background_boot(
    app: AppHandle,
    state: &State<'_, AppState>,
    profile: zalo_core::session::AccountProfile,
    mut sess_snapshot: Session,
) {
    let app_bg = app;
    let auth_epoch = state.account.current_epoch();
    let sess_arc = state.session.clone();
    let store_arc = state.store.clone();
    let store_reader_arc = state.store_reader.clone();
    let media_vault_arc = state.media_vault.clone();
    let ws_task_arc = state.ws_task.clone();
    let active_thread_arc = state.active_thread_id.clone();
    let call_mgr_arc = state.call_mgr.clone();
    let gdrive_arc = state.gdrive.clone();
    let relay_cfg_arc = state.relay_cfg.clone();
    let scheduler_bg = state.scheduler.clone();
    let paths_bg = state.paths.clone();
    let initial_profile = profile;
    tauri::async_runtime::spawn(async move {
        let is_same_epoch = || {
            app_bg
                .try_state::<AppState>()
                .is_some_and(|st| st.account.current_epoch() == auth_epoch)
        };
        if !is_same_epoch() {
            return;
        }
        ensure_ws_worker(
            app_bg.clone(),
            sess_arc.clone(),
            store_arc.clone(),
            media_vault_arc.clone(),
            ws_task_arc.clone(),
            active_thread_arc,
            call_mgr_arc.clone(),
            paths_bg.clone(),
        )
        .await;
        if !is_same_epoch() {
            return;
        }
        let _ = call_mgr_arc
            .ensure_started_from_session(&app_bg, &sess_arc, &store_arc)
            .await;

        let (status, refreshed_profile_dto) =
            sess_snapshot.verify_and_refresh_profile_full().await;
        match status {
            SessionStatus::Valid => {
                if !is_same_epoch() {
                    return;
                }
                if zalo_core::session::is_server_clock_calibrated() {
                    let _ = app_bg.emit(
                        "core://server-clock-offset",
                        zalo_core::session::server_clock_offset_ms(),
                    );
                }
                let profile_changed = sess_snapshot.profile.uid != initial_profile.uid
                    || sess_snapshot.profile.display_name != initial_profile.display_name
                    || sess_snapshot.profile.avatar != initial_profile.avatar;
                let uid_changed = sess_snapshot.profile.uid != initial_profile.uid;
                let updated_profile = sess_snapshot.profile.clone();

                let server_info_refreshed =
                    match zalo_core::login::refresh_server_info(&mut sess_snapshot).await {
                        Ok(()) => true,
                        Err(e) => {
                            eprintln!("[teza][startup] getServerInfo refresh warning: {e}");
                            false
                        }
                    };
                if !is_same_epoch() {
                    return;
                }

                if profile_changed || server_info_refreshed {
                    let mut effective_profile = updated_profile.clone();
                    let mut should_rebind_uid = false;
                    {
                        let mut sess = sess_arc.lock().await;
                        if !is_same_epoch() || !sess.is_authenticated() {
                            return;
                        }
                        if profile_changed {
                            if uid_changed
                                && !updated_profile.uid.is_empty()
                                && sess.profile.uid == initial_profile.uid
                            {
                                sess.profile.uid = updated_profile.uid.clone();
                                should_rebind_uid = true;
                            }
                            if updated_profile.display_name != initial_profile.display_name
                                && sess.profile.display_name == initial_profile.display_name
                            {
                                sess.profile.display_name = updated_profile.display_name.clone();
                            }
                            if updated_profile.avatar != initial_profile.avatar
                                && sess.profile.avatar == initial_profile.avatar
                            {
                                sess.profile.avatar = updated_profile.avatar.clone();
                            }
                            effective_profile = sess.profile.clone();
                        }
                        if server_info_refreshed {
                            merge_refreshed_server_info(&mut sess, &sess_snapshot);
                        }
                        let _ = sess.save_to_file(&paths_bg.session_file());
                    }
                    if profile_changed && is_same_epoch() {
                        let mut dto = refreshed_profile_dto.unwrap_or_else(|| {
                            let known = HashMap::new();
                            threads::build_user_profile_dto(
                                &effective_profile.uid,
                                None,
                                &effective_profile.uid,
                                &effective_profile.display_name,
                                &effective_profile.avatar,
                                &known,
                            )
                        });
                        dto.uid = effective_profile.uid.clone();
                        dto.display_name = effective_profile.display_name.clone();
                        dto.avatar = effective_profile.avatar.clone();
                        dto.is_self = true;
                        let _ = app_bg.emit("core://profile-updated", &dto);
                        if let Some(p) = app_bg.try_state::<crate::profiles::Profiles>() {
                            p.sync_profile_meta(&effective_profile);
                        }
                    }
                    if should_rebind_uid && !effective_profile.uid.is_empty() && is_same_epoch() {
                        let prev_vault = media_vault_arc.read().await.clone();
                        prev_vault.flush_access_touches(&store_arc).await;
                        let db_path = paths_bg.history_db(Some(&effective_profile.uid));
                        rebind_store_and_reader(&store_arc, &store_reader_arc, &db_path, true)
                            .await;
                        emit_core_delta_for_app(&app_bg, vec![CoreDeltaOp::ThreadsInvalidate]);
                        scheduler_bg.notify_changed();
                        rebind_media_vault_unlocked(
                            &media_vault_arc,
                            &paths_bg,
                            Some(&effective_profile.uid),
                        )
                        .await;
                        gdrive_arc
                            .rebind_for_uid_and_emit(
                                &app_bg,
                                Some(&effective_profile.uid),
                                &relay_cfg_arc,
                                &store_arc,
                            )
                            .await;
                    }
                }

                if is_same_epoch() {
                    if let Ok(ttl_map) = autodelete::get_autodelete_convers(&sess_snapshot).await {
                        if is_same_epoch() {
                            let changed = {
                                let mut store = store_arc.lock().await;
                                store.sync_threads_ttl_map(&ttl_map).unwrap_or_default()
                            };
                            if !changed.is_empty() {
                                let mut ops = Vec::with_capacity(changed.len());
                                for (tid, ttl_ms) in changed {
                                    let _ = app_bg.emit(
                                        "core://thread-ttl-updated",
                                        serde_json::json!({
                                            "thread_id": tid,
                                            "ttl_ms": ttl_ms,
                                        }),
                                    );
                                    ops.push(CoreDeltaOp::ThreadPatch {
                                        thread_id: tid,
                                        patch: ThreadDeltaPatch {
                                            ttl_ms: Some(ttl_ms),
                                            ..Default::default()
                                        },
                                    });
                                }
                                emit_core_delta_for_app(&app_bg, ops);
                            }
                        }
                    }
                }
            }
            SessionStatus::Unreachable => {}
            SessionStatus::Expired { code } => {
                if !is_same_epoch() {
                    return;
                }
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    &app_bg,
                    &sess_arc,
                    Some(&ws_task_arc),
                    &paths_bg,
                    Some(auth_epoch),
                    reason,
                    true,
                )
                .await;
            }
        }
    });
}

#[tauri::command]
pub(crate) async fn app_bootstrap_snapshot(
    app: AppHandle,
    state: State<'_, AppState>,
    initial_threads_limit: Option<usize>,
    initial_messages_limit: Option<usize>,
) -> Result<AppBootstrapSnapshotDto, String> {
    let (authed, profile, sess_snapshot) = {
        let sess = state.session.lock().await;
        (sess.is_authenticated(), sess.profile.clone(), sess.clone_shallow())
    };
    if !authed {
        return Ok(AppBootstrapSnapshotDto {
            auth: AuthStatusDto::NeedsQr,
            threads: Vec::new(),
            has_more_threads: false,
            selected_thread_id: None,
            initial_messages: Vec::new(),
            has_more_messages: false,
            folders: Vec::new(),
            has_hidden_pin: false,
        });
    }

    spawn_authenticated_background_boot(app, &state, profile.clone(), sess_snapshot);

    let threads_limit = initial_threads_limit.unwrap_or(60).clamp(10, 500);
    let messages_limit = initial_messages_limit.unwrap_or(50).clamp(10, 200);
    let reader = state.store_reader.read().await.clone();
    let (threads, has_more_threads, selected_thread_id, initial_messages, has_more_messages, folders, has_hidden_pin) =
        tokio::task::spawn_blocking(move || -> Result<_, String> {
            let (threads, has_more_threads) = reader
                .list_threads_window(FolderFilter::All, threads_limit, 0)
                .map_err(|e| e.to_string())?;
            let selected_thread_id = threads
                .iter()
                .find(|t| !t.is_hidden && !t.is_archived && !t.is_low_priority)
                .or_else(|| threads.iter().find(|t| !t.is_hidden && !t.is_archived))
                .or_else(|| threads.iter().find(|t| !t.is_hidden))
                .map(|t| t.id.clone());
            let (initial_messages, has_more_messages) = if let Some(ref tid) = selected_thread_id {
                let mut rows = reader
                    .load_messages_before(tid, None, None, messages_limit + 1)
                    .map_err(|e| e.to_string())?;
                let has_more = rows.len() > messages_limit;
                if has_more {
                    let drop_count = rows.len() - messages_limit;
                    rows.drain(..drop_count);
                }
                (rows, has_more)
            } else {
                (Vec::new(), false)
            };
            let folders = reader.list_chat_folders().unwrap_or_default();
            let has_hidden_pin = reader.has_hidden_pin().unwrap_or(false);
            Ok((
                threads,
                has_more_threads,
                selected_thread_id,
                initial_messages,
                has_more_messages,
                folders,
                has_hidden_pin,
            ))
        })
        .await
        .map_err(|e| e.to_string())??;

    Ok(AppBootstrapSnapshotDto {
        auth: AuthStatusDto::Authenticated { profile },
        threads,
        has_more_threads,
        selected_thread_id,
        initial_messages,
        has_more_messages,
        folders,
        has_hidden_pin,
    })
}

#[tauri::command]
pub(crate) async fn auth_get_status(app: AppHandle, state: State<'_, AppState>) -> Result<AuthStatusDto, String> {
    let (authed, profile, sess_snapshot) = {
        let sess = state.session.lock().await;
        (sess.is_authenticated(), sess.profile.clone(), sess.clone_shallow())
    };
    if !authed {
        return Ok(AuthStatusDto::NeedsQr);
    }

    spawn_authenticated_background_boot(app, &state, profile.clone(), sess_snapshot);

    Ok(AuthStatusDto::Authenticated { profile })
}

#[tauri::command]
pub(crate) async fn auth_start_qr(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<QrStartDto, String> {
    let my_gen = state.qr_generation.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(prev) = state.qr_task.lock().await.take() {
        prev.abort();
    }

    let mut sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };

    let ticket: QrTicket = qr::request_qr(&sess_snapshot, "vi")
        .await
        .map_err(|e| format!("Không tạo được mã QR: {e}"))?;

    let dto = QrStartDto {
        token_id: ticket.token_id.clone(),
        qr_svg: ticket.qr_svg.clone(),
        qr_timeout: ticket.qr_timeout,
    };

    let sess_arc = state.session.clone();
    let store_arc = state.store.clone();
    let store_reader_arc = state.store_reader.clone();
    let media_vault_arc = state.media_vault.clone();
    let gdrive_arc = state.gdrive.clone();
    let relay_cfg_arc = state.relay_cfg.clone();
    let ws_task_arc = state.ws_task.clone();
    let active_thread_arc = state.active_thread_id.clone();
    let call_mgr_arc = state.call_mgr.clone();
    let scheduler_for_qr = state.scheduler.clone();
    let qr_gen_arc = state.qr_generation.clone();
    let paths = state.paths.clone();

    let mut qr_guard = state.qr_task.lock().await;
    if qr_gen_arc.load(Ordering::SeqCst) != my_gen {
        return Ok(dto);
    }
    if let Some(prev) = qr_guard.take() {
        prev.abort();
    }

    let handle = tokio::spawn(async move {
        let is_current = || qr_gen_arc.load(Ordering::SeqCst) == my_gen;
        match qr::wait_for_scan(&sess_snapshot, &ticket).await {
            Ok(scanned_name) => {
                if !is_current() {
                    return;
                }
                let _ = app.emit("core://qr-scanned", scanned_name.clone());
                let _ = app.emit(
                    "core://auth-stage",
                    "Đã quét mã — vui lòng bấm Xác nhận trên điện thoại...",
                );
                if let Err(e) = qr::wait_for_confirm(&mut sess_snapshot, &ticket).await {
                    if is_current() {
                        let _ = app.emit("core://auth-error", e.to_string());
                    }
                    return;
                }
                if !is_current() {
                    return;
                }
                if sess_snapshot.profile.display_name.trim().is_empty() {
                    if let Some(name) = scanned_name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                        sess_snapshot.profile.display_name = name.to_string();
                    }
                }
                if sess_snapshot.profile.display_name.trim().is_empty()
                    || sess_snapshot.profile.avatar.trim().is_empty()
                {
                    let _ = sess_snapshot.verify_and_refresh_profile().await;
                }
                if !is_current() {
                    return;
                }
                let _ = app.emit(
                    "core://auth-stage",
                    "Đã xác nhận! Đang hoàn tất phiên đăng nhập...",
                );
                if !is_current() {
                    return;
                }
                if let Err(e) = app
                    .state::<crate::profiles::Profiles>()
                    .validate_login(&sess_snapshot.profile)
                {
                    if is_current() {
                        let _ = app.emit("core://auth-error", e);
                    }
                    return;
                }
                if !is_current() {
                    return;
                }
                let session_file = paths.session_file();
                let had_prior_session = session_file.exists();
                if let Err(e) = sess_snapshot.save_to_file(&session_file) {
                    if is_current() {
                        let _ = app.emit("core://auth-error", format!("Lỗi lưu phiên: {e}"));
                    }
                    return;
                }
                if let Err(e) = app
                    .state::<crate::profiles::Profiles>()
                    .accept_login(&sess_snapshot.profile)
                {
                    if !had_prior_session {
                        let _ = std::fs::remove_file(&session_file);
                    }
                    if is_current() {
                        let _ = app.emit("core://auth-error", e);
                    }
                    return;
                }
                let _ = Session::load_or_create_device_imei(
                    &paths.device_imei_file(),
                    Some(&sess_snapshot.imei),
                );
                if !is_current() {
                    return;
                }
                let profile = sess_snapshot.profile.clone();
                {
                    let mut guard = sess_arc.lock().await;
                    if !is_current() {
                        return;
                    }
                    let latest_relay = guard.relay.clone();
                    if sess_snapshot.relay != latest_relay {
                        let _ = sess_snapshot.set_relay(latest_relay);
                    }
                    *guard = sess_snapshot;
                }

                if !profile.uid.is_empty() {
                    if let Some(st) = app.try_state::<AppState>() {
                        st.account.bump_epoch();
                        st.account.phone_sync.cancel_relink();
                    }
                    gdrive_arc.cancel_active_operations();
                    let prev_vault = media_vault_arc.read().await.clone();
                    prev_vault.flush_access_touches(&store_arc).await;
                    let db_path = paths.history_db(Some(&profile.uid));
                    rebind_store_and_reader(&store_arc, &store_reader_arc, &db_path, true).await;
                    {
                        let store = store_arc.lock().await;
                        let _ = store.clear_ws_queue_cursors();
                    }
                    emit_core_delta_for_app(&app, vec![CoreDeltaOp::ThreadsInvalidate]);
                    scheduler_for_qr.notify_changed();
                    rebind_media_vault_unlocked(&media_vault_arc, &paths, Some(&profile.uid)).await;
                    gdrive_arc
                        .rebind_for_uid_and_emit(
                            &app,
                            Some(&profile.uid),
                            &relay_cfg_arc,
                            &store_arc,
                        )
                        .await;
                    if let Some(st) = app.try_state::<AppState>() {
                        crate::runtime::run_expired_messages_purge_pass(&app, &st).await;
                    }
                }

                if !is_current() {
                    return;
                }
                let _ = app.emit("core://auth-authenticated", &profile);
                if let Some(st) = app.try_state::<AppState>() {
                    st.lan_presence.announce_now().await;
                }
                restart_ws_worker(
                    app.clone(),
                    sess_arc.clone(),
                    store_arc.clone(),
                    media_vault_arc,
                    ws_task_arc,
                    active_thread_arc,
                    call_mgr_arc.clone(),
                    paths,
                )
                .await;
                let _ = call_mgr_arc
                    .restart_from_session(&app, &sess_arc, &store_arc)
                    .await;
            }
            Err(e) => {
                if is_current() {
                    let _ = app.emit("core://auth-error", e.to_string());
                }
            }
        }
    });

    *qr_guard = Some(handle);
    Ok(dto)
}

#[tauri::command]
pub(crate) async fn auth_logout(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    crate::commands::popout::close_all_chat_popout_windows(&app);
    state.qr_generation.fetch_add(1, Ordering::SeqCst);
    if let Some(handle) = state.qr_task.lock().await.take() {
        handle.abort();
    }
    let prev_ws_cmd = state.account.ws_cmd_tx.lock().await.take();
    state
        .account
        .phone_sync
        .clear_for_logout(prev_ws_cmd.as_ref(), Some(&app))
        .await;
    if let Some(handle) = state.ws_task.lock().await.take() {
        handle.abort();
    }
    *state.active_thread_id.lock().await = None;
    state.media_vault.read().await.set_active_thread(None);
    let prev_sess_opt = {
        let mut sess = state.session.lock().await;
        let prev = if sess.is_authenticated() {
            Some(sess.clone_shallow())
        } else {
            None
        };
        let stable_imei = Session::load_or_create_device_imei(
            &state.paths.device_imei_file(),
            Some(&sess.imei),
        )
        .unwrap_or_else(|_| sess.imei.clone());
        *sess = Session::new_with_relay_and_imei(sess.relay.clone(), stable_imei)
            .map_err(|e| e.to_string())?;
        prev
    };
    state.account.bump_epoch();
    state.gdrive.cancel_active_operations();
    if let Some(prev_sess) = prev_sess_opt {
        let _ = tokio::time::timeout(
            std::time::Duration::from_secs(3),
            zalo_core::login::logout(&prev_sess),
        )
        .await;
    }
    bump_all_ai_session_epochs(&state.ai_session_epochs).await;
    cancel_all_ai_tokens(&state.ai_cancel_tokens).await;
    cancel_all_upload_flags(&state.upload_cancel_flags).await;
    cleanup_ephemeral_session_resources(&app, &state).await;
    state.passcode_locked.store(false, Ordering::SeqCst);
    state.mcp_bridge.reset_for_logout().await;
    state.miniapps.clear_all_sessions();
    state.zeroclaw_acp.shutdown_all().await;
    state.antigravity_acp.shutdown_all().await;
    state
        .call_mgr
        .teardown_for_session(Some(&app), &state.session)
        .await;
    let path = state.paths.session_file();
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("Không xóa được session.json: {e}"))?;
    }
    {
        let prev_vault = state.media_vault.read().await.clone();
        prev_vault.flush_access_touches(&state.store).await;
    }
    let fallback_db = state.paths.history_db(None);
    rebind_store_and_reader(&state.store, &state.store_reader, &fallback_db, false).await;
    emit_core_delta(&app, &state.account, vec![CoreDeltaOp::ThreadsInvalidate]);
    state.scheduler.notify_changed();
    rebind_media_vault_unlocked(&state.media_vault, &state.paths, None).await;
    state
        .gdrive
        .clear_for_logout_and_emit(&app, &state.relay_cfg, &state.store)
        .await;
    Ok(())
}

const THREADS_SYNC_COALESCE_WINDOW: std::time::Duration = std::time::Duration::from_millis(1200);

#[tauri::command]
pub(crate) async fn threads_sync(
    app: AppHandle,
    state: State<'_, AppState>,
    folder: FolderFilter,
) -> Result<Vec<ThreadDto>, String> {
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        sess.clone_shallow()
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }
    let _sync_guard = state.account.threads_sync_lock.lock().await;
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }
    if state
        .account
        .threads_sync_recently_completed(auth_epoch, THREADS_SYNC_COALESCE_WINDOW)
    {
        drop(_sync_guard);
        if crate::diag::enabled() {
            crate::diag::log_line(
                "threads-sync",
                "coalesced concurrent/recent sync; serving fresh local store",
            );
        }
        let reader = state.store_reader.read().await.clone();
        return tokio::task::spawn_blocking(move || {
            reader.list_threads(folder).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let sync_started_at = std::time::Instant::now();
    let mut remote = match threads::sync_threads_full(&sess_snapshot).await {
        Ok(res) => res,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                if state.account.current_epoch() == auth_epoch {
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
                }
                return Err(reason);
            }
            return Err(format!("Đồng bộ danh bạ lỗi: {e}"));
        }
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }
    if zalo_core::session::is_server_clock_calibrated() {
        let _ = app.emit(
            "core://server-clock-offset",
            zalo_core::session::server_clock_offset_ms(),
        );
    }
    let (unresolved, unresolved_groups, inserted_last_msgs, hidden_pin_event) = {
        let mut store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".into());
        }
        let _ = store.filter_tombstoned_synced_threads(&mut remote.threads, &remote.last_msg_ids);
        state.account.clamp_recently_marked_read_threads(
            &mut remote.threads,
            auth_epoch,
            sync_started_at,
        );
        let protected_archive_ids = state.account.clamp_recently_archived_threads(
            &mut remote.threads,
            auth_epoch,
            sync_started_at,
        );
        state.account.group_profiles.remember(
            Some(auth_epoch),
            remote
                .threads
                .iter()
                .filter(|t| t.kind == ThreadKind::Group)
                .map(|t| (t.id.clone(), t.title.clone(), t.avatar.clone())),
        );
        let batch: Vec<(&ThreadDto, bool, bool)> = remote
            .threads
            .iter()
            .map(|t| (t, remote.pinned_synced, remote.is_remote_read_authoritative(&t.id)))
            .collect();
        let _ = store.upsert_threads_synced_batch_with_aliases(&batch, remote.aliases_synced);
        if !remote.group_member_uids.is_empty() {
            let _ = store.replace_group_member_index_batch(&remote.group_member_uids);
        }
        if remote.archived_synced {
            let _ = store.reconcile_archived_threads_excluding(
                &remote.archived_ids,
                &protected_archive_ids,
            );
            if remote.archived_version > 0 {
                let _ = store.update_remote_archived_version_monotonic(remote.archived_version);
            }
        }
        let mut pin_changed: Option<bool> = None;
        if remote.hidden_synced {
            let _ = store.reconcile_hidden_threads(&remote.hidden_ids);
            if store
                .sync_remote_hidden_pin_md5_with_clear(
                    remote.hidden_pin_md5.as_deref(),
                    remote.hidden_pin_cleared,
                )
                .unwrap_or(false)
            {
                pin_changed = Some(store.has_hidden_pin().unwrap_or(false));
            }
        }
        if crate::diag::enabled() {
            crate::diag::log_line(
                "threads-sync",
                &format!(
                    "total={} hidden_synced={} hidden_ids={} has_pin={} archived_synced={} archived={} pinned_synced={} muted_synced={} last_msgs={}",
                    remote.threads.len(),
                    remote.hidden_synced,
                    remote.hidden_ids.len(),
                    remote.hidden_pin_md5.is_some(),
                    remote.archived_synced,
                    remote.archived_ids.len(),
                    remote.pinned_synced,
                    remote.muted_synced,
                    remote.last_messages.len(),
                ),
            );
        }
        if remote.muted_synced {
            let _ = store.reconcile_muted_threads(&remote.muted_map);
        }
        let inserted = persist_recovered_last_messages(&mut store, &remote.last_messages);
        let _ = store.repair_stale_deleted_thread_previews();
        let unres = store
            .list_unresolved_direct_thread_ids(60)
            .unwrap_or_default();
        let unres_groups = store
            .list_unresolved_group_thread_ids(60)
            .unwrap_or_default();
        (unres, unres_groups, inserted, pin_changed)
    };
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }
    if let Some(has_pin) = hidden_pin_event {
        let _ = app.emit("core://hidden-pin-changed", has_pin);
    }
    for msg in &inserted_last_msgs {
        if let Ok(mut emitted) = serde_json::to_value(msg) {
            if let Some(obj) = emitted.as_object_mut() {
                obj.insert("is_live".into(), serde_json::Value::Bool(false));
                obj.insert("suppress_unread".into(), serde_json::Value::Bool(true));
            }
            let _ = app.emit("core://message-new", emitted);
        } else {
            let _ = app.emit("core://message-new", msg);
        }
    }
    if !unresolved.is_empty() && sess_snapshot.is_authenticated() {
        let resolved =
            threads::hydrate_unresolved_direct_threads(&sess_snapshot, &unresolved).await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".into());
        }
        if !resolved.is_empty() {
            let profile_batch: Vec<(String, String, String)> = unresolved
                .iter()
                .filter_map(|uid| {
                    let found = resolved.get(uid).or_else(|| {
                        uid.split('_')
                            .next()
                            .and_then(|bare| resolved.get(bare))
                    });
                    found.map(|(name, avatar)| (uid.clone(), name.clone(), avatar.clone()))
                })
                .collect();
            if !profile_batch.is_empty() {
                let mut store = state.store.lock().await;
                if state.account.current_epoch() != auth_epoch {
                    return Err("Phiên tài khoản đã thay đổi".into());
                }
                let _ = store.upsert_thread_profiles_batch(&profile_batch);
            }
        }
    }
    if !unresolved_groups.is_empty() && sess_snapshot.is_authenticated() {
        let resolved_groups =
            threads::hydrate_unresolved_group_threads(&sess_snapshot, &unresolved_groups).await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".into());
        }
        if !resolved_groups.is_empty() {
            state.account.group_profiles.remember(
                Some(auth_epoch),
                resolved_groups
                    .iter()
                    .map(|(gid, (name, avatar, _))| (gid.clone(), name.clone(), avatar.clone())),
            );
            let mut group_profile_batch: Vec<(String, String, String)> = Vec::new();
            let mut group_member_batch: HashMap<String, Vec<String>> = HashMap::new();
            for gid in &unresolved_groups {
                let clean = clean_group_id(gid);
                let bare = clean.split('_').next().unwrap_or(clean).trim();
                if let Some((name, avatar, members)) = resolved_groups
                    .get(gid)
                    .or_else(|| resolved_groups.get(clean))
                    .or_else(|| resolved_groups.get(bare))
                {
                    group_profile_batch.push((gid.clone(), name.clone(), avatar.clone()));
                    if !members.is_empty() {
                        group_member_batch.insert(gid.clone(), members.clone());
                    }
                }
            }
            if !group_profile_batch.is_empty() || !group_member_batch.is_empty() {
                let mut store = state.store.lock().await;
                if state.account.current_epoch() != auth_epoch {
                    return Err("Phiên tài khoản đã thay đổi".into());
                }
                if !group_profile_batch.is_empty() {
                    let _ = store.upsert_group_thread_profiles_batch(&group_profile_batch);
                }
                if !group_member_batch.is_empty() {
                    let _ = store.replace_group_member_index_batch(&group_member_batch);
                }
            }
        }
    }
    if state.account.current_epoch() != auth_epoch {
        return Err("Phiên tài khoản đã thay đổi".into());
    }
    state.account.record_threads_sync_completed(auth_epoch);
    drop(_sync_guard);
    if sess_snapshot.is_authenticated()
        && state
            .account
            .try_claim_preload_convers_slot(crate::commands::sync::PRELOAD_CONVERS_POST_SYNC_COOLDOWN)
    {
        let app_bg = app.clone();
        tauri::async_runtime::spawn(async move {
            if let Some(st) = app_bg.try_state::<AppState>() {
                if st.account.current_epoch() != auth_epoch {
                    return;
                }
                if let Err(e) =
                    crate::commands::sync::execute_preload_convers(&app_bg, &st).await
                {
                    if st.account.current_epoch() == auth_epoch {
                        st.account.clear_preload_convers_slot();
                    }
                    eprintln!("[teza][sync] post-sync preloadconvers non-fatal error: {e}");
                }
            }
        });
    }
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || reader.list_threads(folder).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn thread_ensure_direct(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    title: String,
    avatar: Option<String>,
) -> Result<ThreadDto, String> {
    let thread = {
        let store = state.store.lock().await;
        store
            .ensure_direct_thread(&thread_id, &title, avatar.as_deref().unwrap_or(""))
            .map_err(|e| e.to_string())?
    };
    let _ = app.emit("core://threads-updated", ());
    Ok(thread)
}

#[tauri::command]
pub(crate) async fn threads_list(
    state: State<'_, AppState>,
    folder: FolderFilter,
) -> Result<Vec<ThreadDto>, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || reader.list_threads(folder).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

pub(crate) fn spawn_best_effort_thread_sync<F>(
    app: AppHandle,
    state: &State<'_, AppState>,
    fut_fn: impl FnOnce(Session) -> F + Send + 'static,
) where
    F: std::future::Future<Output = anyhow::Result<()>> + Send + 'static,
{
    let auth_epoch = state.account.current_epoch();
    let sess_arc = state.session.clone();
    let ws_arc = state.ws_task.clone();
    let paths = state.paths.clone();
    tauri::async_runtime::spawn(async move {
        let sess_snapshot = {
            let sess = sess_arc.lock().await;
            sess.clone_shallow()
        };
        if !sess_snapshot.is_authenticated() {
            return;
        }
        if let Err(e) = fut_fn(sess_snapshot).await {
            if let Some(code) = expired_code(&e) {
                let reason = format!(
                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                );
                clear_expired_session(
                    &app,
                    &sess_arc,
                    Some(&ws_arc),
                    &paths,
                    Some(auth_epoch),
                    reason,
                    true,
                )
                .await;
            }
        }
    });
}

#[tauri::command]
pub(crate) async fn thread_set_active(
    state: State<'_, AppState>,
    thread_id: Option<String>,
) -> Result<(), String> {
    let normalized = thread_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    *state.active_thread_id.lock().await = normalized.clone();
    state
        .media_vault
        .read()
        .await
        .set_active_thread(normalized.as_deref());
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_mark_read(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    mark_read_at_epoch(app, state, thread_id, None).await
}

pub(crate) async fn mark_read_at_epoch(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    expected_epoch: Option<u64>,
) -> Result<(), String> {
    let (kind, latest_incoming) = {
        let store = state.store.lock().await;
        if let Some(epoch) = expected_epoch {
            ensure_not_passcode_locked(&state.passcode_locked)?;
            crate::parallel::check_headless_unlocked(&app)?;
            if state.account.current_epoch() != epoch
                || !store.get_thread_by_id(&thread_id).ok().flatten().as_ref().is_some_and(crate::parallel::visible)
            {
                return Err("THREAD_UNAVAILABLE".into());
            }
        }
        store.mark_thread_read(&thread_id).map_err(|e| e.to_string())?;
        let read_up_to_ts = store.get_thread_last_read_in_ts(&thread_id).unwrap_or(0);
        state
            .account
            .record_local_mark_read(&thread_id, read_up_to_ts);
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let latest = store
            .get_latest_incoming_message_for_seen(&thread_id)
            .ok()
            .flatten()
            .filter(|(mid, _, _, _, _)| is_server_msg_id(mid));
        (kind, latest)
    };
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::UnreadChanged {
            thread_id: thread_id.clone(),
            unread_count: Some(0),
            is_unread: Some(false),
            peer_read_ts: None,
        }],
    );
    if thread_id != "cloud-me" {
        let tid = thread_id.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let res = threads::sync_unread_mark(&sess, &tid, kind, false).await;
            if res.as_ref().is_err_and(|e| expired_code(e).is_some()) {
                return res;
            }
            let is_cloud = kind == ThreadKind::Cloud
                || (!sess.profile.send2me_id.is_empty() && tid == sess.profile.send2me_id);
            if !is_cloud {
                let target = match latest_incoming {
                    Some(item) => Some(item),
                    None => match threads::fetch_thread_history(&sess, &tid, kind, 10).await {
                        Ok(msgs) => pick_latest_incoming_meta_for_seen(&msgs),
                        Err(e) if expired_code(&e).is_some() => return Err(e),
                        Err(_) => None,
                    },
                };
                if let Some((mid, cli_mid, sender_id, msg_type, ts)) = target {
                    let seen_res = threads::send_seen_event_with_meta(
                        &sess,
                        &tid,
                        kind,
                        &mid,
                        cli_mid.as_deref(),
                        &sender_id,
                        &msg_type,
                        ts,
                    )
                    .await;
                    if seen_res.as_ref().is_err_and(|e| expired_code(e).is_some()) {
                        return seen_res;
                    }
                }
            }
            res
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_mark_unread(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    state.account.clear_local_mark_read(&thread_id);
    {
        let mut active = state.active_thread_id.lock().await;
        if active.as_deref() == Some(thread_id.as_str()) {
            *active = None;
            state.media_vault.read().await.set_active_thread(None);
        }
    }
    let kind = {
        let store = state.store.lock().await;
        store
            .set_thread_unread(&thread_id, 1)
            .map_err(|e| e.to_string())?;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::UnreadChanged {
            thread_id: thread_id.clone(),
            unread_count: Some(1),
            is_unread: Some(true),
            peer_read_ts: None,
        }],
    );
    if thread_id != "cloud-me" {
        let tid = thread_id.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            threads::sync_unread_mark(&sess, &tid, kind, true).await
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    pinned: bool,
) -> Result<(), String> {
    let kind = {
        let store = state.store.lock().await;
        store
            .set_thread_pinned(&thread_id, pinned)
            .map_err(|e| e.to_string())?;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::ThreadPatch {
            thread_id: thread_id.clone(),
            patch: ThreadDeltaPatch {
                is_pinned: Some(pinned),
                ..Default::default()
            },
        }],
    );
    if thread_id != "cloud-me" {
        let tid = thread_id.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            threads::sync_pin_thread(&sess, &tid, kind, pinned).await
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_toggle_mute(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    muted: bool,
    duration_secs: Option<i64>,
) -> Result<i64, String> {
    let muted_until_ts = if muted {
        duration_secs
            .filter(|d| *d > 0)
            .map(|d| chrono_now_ms().saturating_add(d.saturating_mul(1000)))
            .unwrap_or(0)
    } else {
        0
    };
    let kind = {
        let store = state.store.lock().await;
        store
            .set_thread_muted_until(&thread_id, muted, muted_until_ts)
            .map_err(|e| e.to_string())?;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::ThreadPatch {
            thread_id: thread_id.clone(),
            patch: ThreadDeltaPatch {
                is_muted: Some(muted),
                muted_until_ts: Some(muted_until_ts),
                ..Default::default()
            },
        }],
    );
    if thread_id != "cloud-me" {
        let tid = thread_id.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            threads::sync_mute_thread(&sess, &tid, kind, muted, duration_secs).await
        });
    }
    Ok(muted_until_ts)
}

async fn apply_threads_archived_batch(
    app: &AppHandle,
    state: &State<'_, AppState>,
    thread_ids: Vec<String>,
    archived: bool,
) -> Result<Vec<String>, String> {
    let _archive_guard = state.archived_sync_lock.lock().await;
    let auth_epoch = state.account.current_epoch();
    let (updated, archived_ver) = {
        let mut store = state.store.lock().await;
        if state.account.current_epoch() != auth_epoch {
            return Err("Phiên tài khoản đã thay đổi".to_string());
        }
        let updated = store
            .set_threads_archived_batch(&thread_ids, archived)
            .map_err(|e| e.to_string())?;
        let ver = store
            .get_meta_string("remote_archived_version")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        (updated, ver)
    };
    if updated.is_empty() {
        return Ok(Vec::new());
    }

    let affected_ids: Vec<String> = updated.iter().map(|(tid, _, _, _)| tid.clone()).collect();
    state.account.record_local_archive(&affected_ids, archived);

    let delta_ops: Vec<CoreDeltaOp> = affected_ids
        .iter()
        .map(|tid| CoreDeltaOp::ThreadPatch {
            thread_id: tid.clone(),
            patch: ThreadDeltaPatch {
                is_archived: Some(archived),
                is_low_priority: Some(false),
                ..Default::default()
            },
        })
        .collect();
    emit_core_delta(app, &state.account, delta_ops);

    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Ok(affected_ids);
    }

    let targets: Vec<(String, ThreadKind)> = updated
        .iter()
        .map(|(tid, kind, _, _)| (tid.clone(), *kind))
        .collect();
    match threads::update_archived_chats_batch_with_retry(
        &sess_snapshot,
        &targets,
        archived,
        archived_ver,
    )
    .await
    {
        Ok(new_ver) => {
            if state.account.current_epoch() == auth_epoch {
                if new_ver > 0 {
                    let store = state.store.lock().await;
                    let _ = store.update_remote_archived_version_monotonic(new_ver);
                }
                state.account.record_local_archive(&affected_ids, archived);
            }
            Ok(affected_ids)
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
                    reason,
                    true,
                )
                .await;
                return Err(e.to_string());
            }
            if state.account.current_epoch() == auth_epoch {
                {
                    let mut store = state.store.lock().await;
                    let _ = store.restore_threads_archive_state_batch(&updated);
                }
                state.account.clear_local_archive(&affected_ids);
                let rollback_ops: Vec<CoreDeltaOp> = updated
                    .iter()
                    .map(|(tid, _, prev_archived, prev_low)| CoreDeltaOp::ThreadPatch {
                        thread_id: tid.clone(),
                        patch: ThreadDeltaPatch {
                            is_archived: Some(*prev_archived),
                            is_low_priority: Some(*prev_low && !*prev_archived),
                            ..Default::default()
                        },
                    })
                    .collect();
                emit_core_delta(app, &state.account, rollback_ops);
            }
            Err(format!("Không thể đồng bộ trạng thái lưu trữ: {e}"))
        }
    }
}

#[tauri::command]
pub(crate) async fn thread_toggle_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    archived: bool,
) -> Result<(), String> {
    let _ = apply_threads_archived_batch(&app, &state, vec![thread_id], archived).await?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn threads_set_archived_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_ids: Vec<String>,
    archived: bool,
) -> Result<Vec<String>, String> {
    apply_threads_archived_batch(&app, &state, thread_ids, archived).await
}

#[tauri::command]
pub(crate) async fn thread_toggle_hidden(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    hidden: bool,
) -> Result<(), String> {
    let kind = {
        let store = state.store.lock().await;
        if hidden && !store.has_hidden_pin().map_err(|e| e.to_string())? {
            return Err("Chưa đặt mã PIN 4 số cho trò chuyện ẩn".to_string());
        }
        store
            .set_thread_hidden(&thread_id, hidden)
            .map_err(|e| e.to_string())?;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::ThreadPatch {
            thread_id: thread_id.clone(),
            patch: ThreadDeltaPatch {
                is_hidden: Some(hidden),
                ..Default::default()
            },
        }],
    );
    let tid = thread_id.clone();
    spawn_best_effort_thread_sync(app, &state, move |sess| async move {
        let pair = vec![(tid, kind)];
        if hidden {
            threads::update_hidden_chats(&sess, &pair, &[]).await
        } else {
            threads::update_hidden_chats(&sess, &[], &pair).await
        }
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_toggle_low_priority(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    low_priority: bool,
) -> Result<(), String> {
    let _archive_guard = if low_priority {
        Some(state.archived_sync_lock.lock().await)
    } else {
        None
    };
    let auth_epoch = state.account.current_epoch();
    let (was_archived, prev_low, kind, archived_ver) = {
        let store = state.store.lock().await;
        let existing = store.get_thread_by_id(&thread_id).ok().flatten();
        let was_archived = existing.as_ref().map(|t| t.is_archived).unwrap_or(false);
        let prev_low = existing.as_ref().map(|t| t.is_low_priority).unwrap_or(false);
        let kind = existing
            .as_ref()
            .map(|t| t.kind)
            .unwrap_or(ThreadKind::Direct);
        let ver = store
            .get_meta_string("remote_archived_version")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        store
            .set_thread_low_priority(&thread_id, low_priority)
            .map_err(|e| e.to_string())?;
        (was_archived, prev_low, kind, ver)
    };
    if low_priority && was_archived {
        state
            .account
            .record_local_archive(std::slice::from_ref(&thread_id), false);
    }
    emit_core_delta(
        &app,
        &state.account,
        vec![CoreDeltaOp::ThreadPatch {
            thread_id: thread_id.clone(),
            patch: ThreadDeltaPatch {
                is_low_priority: Some(low_priority),
                is_archived: if low_priority && was_archived {
                    Some(false)
                } else {
                    None
                },
                ..Default::default()
            },
        }],
    );
    if low_priority && was_archived {
        let sess_snapshot = {
            let sess = state.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            match threads::update_archived_chats_batch_with_retry(
                &sess_snapshot,
                &[(thread_id.clone(), kind)],
                false,
                archived_ver,
            )
            .await
            {
                Ok(new_ver) => {
                    if state.account.current_epoch() == auth_epoch {
                        if new_ver > 0 {
                            let store = state.store.lock().await;
                            let _ = store.update_remote_archived_version_monotonic(new_ver);
                        }
                        state
                            .account
                            .record_local_archive(std::slice::from_ref(&thread_id), false);
                    }
                }
                Err(e) => {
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
                            reason,
                            true,
                        )
                        .await;
                        return Err(e.to_string());
                    }
                    if state.account.current_epoch() == auth_epoch {
                        {
                            let mut store = state.store.lock().await;
                            let _ = store.restore_threads_archive_state_batch(&[(
                                thread_id.clone(),
                                kind,
                                was_archived,
                                prev_low,
                            )]);
                        }
                        state
                            .account
                            .clear_local_archive(std::slice::from_ref(&thread_id));
                        emit_core_delta(
                            &app,
                            &state.account,
                            vec![CoreDeltaOp::ThreadPatch {
                                thread_id,
                                patch: ThreadDeltaPatch {
                                    is_archived: Some(was_archived),
                                    is_low_priority: Some(prev_low && !was_archived),
                                    ..Default::default()
                                },
                            }],
                        );
                    }
                    return Err(format!("Không thể đồng bộ trạng thái lưu trữ: {e}"));
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn hidden_pin_has(state: State<'_, AppState>) -> Result<bool, String> {
    let store = state.store.lock().await;
    store.has_hidden_pin().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn hidden_pin_set(
    app: AppHandle,
    state: State<'_, AppState>,
    pin: String,
) -> Result<(), String> {
    {
        let store = state.store.lock().await;
        store.set_hidden_pin(&pin).map_err(|e| e.to_string())?;
    }
    let pin_clone = pin.clone();
    spawn_best_effort_thread_sync(app, &state, move |sess| async move {
        threads::update_hidden_pin_remote(&sess, &pin_clone).await
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn hidden_pin_verify(
    state: State<'_, AppState>,
    pin: String,
) -> Result<bool, String> {
    let store = state.store.lock().await;
    store.verify_hidden_pin(&pin).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn hidden_pin_change(
    app: AppHandle,
    state: State<'_, AppState>,
    current_pin: String,
    new_pin: String,
) -> Result<bool, String> {
    let ok = {
        let store = state.store.lock().await;
        store
            .change_hidden_pin(&current_pin, &new_pin)
            .map_err(|e| e.to_string())?
    };
    if ok {
        let pin_clone = new_pin.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            threads::update_hidden_pin_remote(&sess, &pin_clone).await
        });
    }
    Ok(ok)
}

#[tauri::command]
pub(crate) async fn hidden_pin_reset(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let unhidden = {
        let store = state.store.lock().await;
        store
            .reset_hidden_pin_and_unhide_all()
            .map_err(|e| e.to_string())?
    };
    if !unhidden.is_empty() {
        let ops = unhidden
            .iter()
            .map(|tid| CoreDeltaOp::ThreadPatch {
                thread_id: tid.clone(),
                patch: ThreadDeltaPatch {
                    is_hidden: Some(false),
                    ..Default::default()
                },
            })
            .collect();
        emit_core_delta(&app, &state.account, ops);
    }
    spawn_best_effort_thread_sync(app, &state, move |sess| async move {
        threads::reset_hidden_pin_remote(&sess).await
    });
    Ok(unhidden)
}

#[tauri::command]
pub(crate) async fn thread_delete_history(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    let tid = thread_id.trim().to_string();
    if tid.is_empty() {
        return Err("Mã hội thoại không hợp lệ".to_string());
    }
    let cleared_before_ts = zalo_core::session::server_now_ms();
    let delete_epoch = state.account.current_epoch();
    let (orphaned_paths, kind, last_msg) = {
        let mut store = state.store.lock().await;
        let existing_thread = store.get_thread_by_id(&tid).ok().flatten();
        if let Some(ref th) = existing_thread {
            if th.kind == ThreadKind::Group {
                state
                    .account
                    .group_profiles
                    .remember(Some(delete_epoch), [(tid.clone(), th.title.clone(), th.avatar.clone())]);
            }
        }
        let kind = existing_thread
            .as_ref()
            .map(|t| t.kind)
            .unwrap_or(ThreadKind::Direct);
        let last_msg = store
            .load_messages(&tid, None, 1)
            .ok()
            .and_then(|v| v.into_iter().last());
        let orphans = store
            .clear_and_delete_thread(&tid, cleared_before_ts)
            .map_err(|e| e.to_string())?;
        (orphans, kind, last_msg)
    };
    if !orphaned_paths.is_empty() {
        let vault = state.media_vault.read().await.clone();
        vault.unlink_rel_paths(&orphaned_paths).await;
    }
    state.account.clear_local_mark_read(&tid);
    {
        let mut active = state.active_thread_id.lock().await;
        if active.as_deref() == Some(tid.as_str()) {
            *active = None;
            state.media_vault.read().await.set_active_thread(None);
        }
    }
    let _ = app.emit(
        "core://thread-deleted",
        serde_json::json!({ "thread_id": tid }),
    );
    state.scheduler.notify_changed();
    let _ = app.emit("core://schedule-updated", ());
    state.gdrive.notify_sync();
    let tid_remote = tid.clone();
    spawn_best_effort_thread_sync(app, &state, move |sess| async move {
        threads::delete_conversation_remote(&sess, &tid_remote, kind, last_msg.as_ref()).await
    });
    Ok(())
}

#[tauri::command]
pub(crate) async fn thread_get_details(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<ThreadDetailsDto, String> {
    let (kind, media_items, file_items, link_items, known_profiles, known_aliases) = {
        let reader = state.store_reader.read().await.clone();
        let tid = thread_id.clone();
        tokio::task::spawn_blocking(move || {
            let kind = reader
                .get_thread_kind(&tid)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct);
            let (media, files) = reader.list_thread_media(&tid, 500).unwrap_or_default();
            let links = reader.list_thread_links(&tid, 500).unwrap_or_default();
            let (known, aliases) = if kind == ThreadKind::Group {
                (
                    reader.resolve_known_profiles().unwrap_or_default(),
                    reader.resolve_known_aliases().unwrap_or_default(),
                )
            } else {
                (Default::default(), Default::default())
            };
            (kind, media, files, links, known, aliases)
        })
        .await
        .map_err(|e| e.to_string())?
    };

    let mut total_members = None;
    let mut members = Vec::new();
    let mut creator_id = String::new();
    let mut admin_ids = Vec::new();
    let mut settings = None;
    if kind == ThreadKind::Group {
        let sess_snapshot = {
            let sess = state.session.lock().await;
            sess.clone_shallow()
        };
        if sess_snapshot.is_authenticated() {
            if let Ok(mut details) =
                threads::fetch_group_details(&sess_snapshot, &thread_id, &known_profiles).await
            {
                threads::apply_aliases_to_group_members(&mut details.members, &known_aliases);
                total_members = details.total_members;
                members = details.members;
                creator_id = details.creator_id;
                admin_ids = details.admin_ids;
                settings = details.settings;
                let member_uids: Vec<String> = members.iter().map(|m| m.id.clone()).collect();
                if !member_uids.is_empty() {
                    let store = state.store.lock().await;
                    let _ = store.replace_group_member_index(&thread_id, &member_uids);
                }
            }
        }
    }

    Ok(ThreadDetailsDto {
        thread_id,
        total_members,
        members,
        creator_id,
        admin_ids,
        settings,
        media_items,
        file_items,
        link_items,
    })
}

#[tauri::command]
pub(crate) async fn folders_list(state: State<'_, AppState>) -> Result<Vec<ChatFolderDto>, String> {
    let store = state.store.lock().await;
    store.list_chat_folders().map_err(|e| e.to_string())
}

fn extract_remote_label_version(resp: &serde_json::Value) -> Option<i64> {
    let parse_ver = |v: &serde_json::Value| -> Option<i64> {
        v.as_i64()
            .or_else(|| v.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
            .filter(|&n| n > 0)
    };
    if let Some(data) = resp.get("data") {
        if let Some(ver) = data
            .get("version")
            .or_else(|| data.get("lastUpdateTime"))
            .and_then(parse_ver)
        {
            return Some(ver);
        }
    }
    resp.get("version")
        .or_else(|| resp.get("lastUpdateTime"))
        .and_then(parse_ver)
}

pub(crate) fn extract_created_remote_label_id(
    resp: &serde_json::Value,
    expected_name: &str,
    existing_remote_ids: &HashSet<String>,
) -> Option<String> {
    let parse_id = |v: &serde_json::Value| -> Option<String> {
        v.as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "0")
            .map(str::to_string)
            .or_else(|| v.as_i64().filter(|&n| n > 0).map(|n| n.to_string()))
    };
    let data = resp.get("data").unwrap_or(resp);
    if let Some(id) = data
        .get("id")
        .or_else(|| data.get("labelId"))
        .and_then(parse_id)
    {
        return Some(id);
    }
    if let Some(info) = data.get("labelInfo") {
        let parsed_info;
        let info_node = match info {
            serde_json::Value::String(s) => {
                parsed_info = serde_json::from_str::<serde_json::Value>(s.trim()).ok();
                parsed_info.as_ref().unwrap_or(info)
            }
            other => other,
        };
        if let Some(id) = info_node
            .get("id")
            .or_else(|| info_node.get("labelId"))
            .and_then(parse_id)
        {
            return Some(id);
        }
    }
    if let Some(ld) = data.get("labelData") {
        let parsed_owned;
        let resolved = match ld {
            serde_json::Value::String(s) => {
                parsed_owned = serde_json::from_str::<serde_json::Value>(s.trim()).ok();
                parsed_owned.as_ref()
            }
            other => Some(other),
        };
        let items: Vec<&serde_json::Value> = match resolved {
            Some(serde_json::Value::Array(a)) => a.iter().collect(),
            Some(obj @ serde_json::Value::Object(_)) => vec![obj],
            _ => Vec::new(),
        };
        if !items.is_empty() {
            let expected_norm = expected_name.trim().to_lowercase();
            let extract_entry = |entry: &serde_json::Value| -> Option<(String, String)> {
                let id = entry
                    .get("id")
                    .or_else(|| entry.get("labelId"))
                    .and_then(parse_id)?;
                let name = entry
                    .get("text")
                    .or_else(|| entry.get("name"))
                    .or_else(|| entry.get("labelName"))
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_lowercase())
                    .unwrap_or_default();
                Some((id, name))
            };
            let candidates: Vec<(String, String)> =
                items.into_iter().filter_map(extract_entry).collect();
            if let Some((id, _)) = candidates.iter().find(|(id, name)| {
                !existing_remote_ids.contains(id)
                    && !expected_norm.is_empty()
                    && name == &expected_norm
            }) {
                return Some(id.clone());
            }
            if let Some((id, _)) = candidates
                .iter()
                .rev()
                .find(|(id, _)| !existing_remote_ids.contains(id))
            {
                return Some(id.clone());
            }
            if !expected_norm.is_empty() {
                if let Some((id, _)) = candidates
                    .iter()
                    .rev()
                    .find(|(_, name)| name == &expected_norm)
                {
                    return Some(id.clone());
                }
            }
            if candidates.len() == 1 {
                return Some(candidates[0].0.clone());
            }
        }
    }
    None
}

fn resolve_label_wire_conversation_ids(
    store: &zalo_core::store::MessageStore,
    thread_ids: &[String],
) -> Vec<String> {
    let mut out = Vec::with_capacity(thread_ids.len());
    let mut seen = HashSet::new();
    for tid in thread_ids {
        let trimmed = tid.trim();
        if trimmed.is_empty() {
            continue;
        }
        let is_group = trimmed.starts_with('g')
            || trimmed.starts_with('G')
            || store
                .get_thread_kind(trimmed)
                .ok()
                .flatten()
                .is_some_and(|k| k == ThreadKind::Group);
        let wire_id = threads::format_label_conversation_id(trimmed, is_group);
        if !wire_id.is_empty() && seen.insert(wire_id.clone()) {
            out.push(wire_id);
        }
    }
    out
}

#[tauri::command]
pub(crate) async fn folder_save(
    app: AppHandle,
    state: State<'_, AppState>,
    mut folder: ChatFolderDto,
) -> Result<Vec<ChatFolderDto>, String> {
    folder.id = folder.id.trim().to_string();
    folder.name = folder.name.trim().to_string();
    if folder.id.is_empty() {
        return Err("Mã thư mục không hợp lệ".into());
    }
    if folder.name.is_empty() {
        return Err("Tên thư mục không được để trống".into());
    }
    if folder.icon.trim().is_empty() {
        folder.icon = "folder".to_string();
    }
    let (
        all_folders,
        all_folders_wire,
        label_ver,
        prev_folder,
        new_wire_convs,
        prev_wire_convs,
        existing_remote_ids,
    ) = {
        let store = state.store.lock().await;
        let before_list = store.list_chat_folders().unwrap_or_default();
        let prev = before_list.iter().find(|f| f.id == folder.id).cloned();
        let prev_wire = prev
            .as_ref()
            .map(|p| resolve_label_wire_conversation_ids(&store, &p.thread_ids))
            .unwrap_or_default();
        let existing_rids: HashSet<String> = before_list
            .iter()
            .filter_map(|f| f.remote_label_id.clone())
            .collect();
        store.save_chat_folder(&folder).map_err(|e| e.to_string())?;
        let list = store.list_chat_folders().map_err(|e| e.to_string())?;
        let new_wire = resolve_label_wire_conversation_ids(&store, &folder.thread_ids);
        let wire_list: Vec<ChatFolderDto> = list
            .iter()
            .map(|f| {
                let mut cloned = f.clone();
                cloned.thread_ids = resolve_label_wire_conversation_ids(&store, &f.thread_ids);
                cloned
            })
            .collect();
        let ver = store
            .get_meta_string("remote_label_version")
            .ok()
            .flatten()
            .and_then(|s| s.parse::<i64>().ok())
            .unwrap_or(0);
        (list, wire_list, ver, prev, new_wire, prev_wire, existing_rids)
    };
    let has_any_remote_label = !existing_remote_ids.is_empty();

    let is_simple_label_folder = folder.include_kinds.is_empty()
        && folder.excluded_thread_ids.is_empty()
        && !folder.only_unread
        && !folder.exclude_muted;

    if let Some(rid) = folder.remote_label_id.clone() {
        let prev_set: HashSet<String> = prev_wire_convs.iter().cloned().collect();
        let new_set: HashSet<String> = new_wire_convs.iter().cloned().collect();
        let add_conversations: Vec<String> = new_wire_convs
            .iter()
            .filter(|id| !prev_set.contains(*id))
            .cloned()
            .collect();
        let remove_conversations: Vec<String> = prev_wire_convs
            .iter()
            .filter(|id| !new_set.contains(*id))
            .cloned()
            .collect();
        let offset = all_folders
            .iter()
            .position(|f| f.id == folder.id)
            .unwrap_or(0) as i64;
        let text = folder.name.clone();
        let color = folder.color.clone();
        let store_arc = state.store.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let manage_action = threads::LabelManageAction::Update {
                id: rid,
                text,
                color,
                offset,
                add_conversations,
                remove_conversations,
            };
            match threads::manage_conversation_label(&sess, &manage_action).await {
                Ok(resp) => {
                    if let Some(new_ver) = extract_remote_label_version(&resp) {
                        let store = store_arc.lock().await;
                        let _ = store.set_meta_string("remote_label_version", &new_ver.to_string());
                    }
                    Ok(())
                }
                Err(e) if expired_code(&e).is_some() => Err(e),
                Err(_) => {
                    let new_ver =
                        threads::update_conversation_labels(&sess, &all_folders_wire, label_ver)
                            .await?;
                    if new_ver > 0 {
                        let store = store_arc.lock().await;
                        let _ = store.set_meta_string("remote_label_version", &new_ver.to_string());
                    }
                    Ok(())
                }
            }
        });
    } else if prev_folder.is_none()
        && is_simple_label_folder
        && (has_any_remote_label || label_ver > 0 || folder.id.starts_with("label-"))
    {
        let mut created_folder = folder.clone();
        let store_arc = state.store.clone();
        let app_for_emit = app.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let resp = threads::manage_conversation_label(
                &sess,
                &threads::LabelManageAction::Add {
                    text: created_folder.name.clone(),
                    color: created_folder.color.clone(),
                    emoji: None,
                    add_conversations: new_wire_convs,
                },
            )
            .await?;
            let store = store_arc.lock().await;
            if let Some(new_ver) = extract_remote_label_version(&resp) {
                let _ = store.set_meta_string("remote_label_version", &new_ver.to_string());
            }
            if let Some(new_rid) =
                extract_created_remote_label_id(&resp, &created_folder.name, &existing_remote_ids)
            {
                created_folder.remote_label_id = Some(new_rid);
                let _ = store.save_chat_folder(&created_folder);
                drop(store);
                let _ = app_for_emit.emit("core://threads-updated", ());
            }
            Ok(())
        });
    }
    Ok(all_folders)
}

#[tauri::command]
pub(crate) async fn folder_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    folder_id: String,
) -> Result<Vec<ChatFolderDto>, String> {
    let (remote_id, list) = {
        let store = state.store.lock().await;
        let existing = store.list_chat_folders().unwrap_or_default();
        let rid = existing
            .into_iter()
            .find(|f| f.id == folder_id)
            .and_then(|f| f.remote_label_id);
        store
            .delete_chat_folder(&folder_id)
            .map_err(|e| e.to_string())?;
        let list = store.list_chat_folders().map_err(|e| e.to_string())?;
        (rid, list)
    };
    if let Some(rid) = remote_id {
        let store_arc = state.store.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let resp = threads::manage_conversation_label(
                &sess,
                &threads::LabelManageAction::Delete {
                    label_ids: vec![rid],
                },
            )
            .await?;
            if let Some(new_ver) = extract_remote_label_version(&resp) {
                let store = store_arc.lock().await;
                let _ = store.set_meta_string("remote_label_version", &new_ver.to_string());
            }
            Ok(())
        });
    }
    Ok(list)
}

#[tauri::command]
pub(crate) async fn folders_reorder(
    app: AppHandle,
    state: State<'_, AppState>,
    ordered_ids: Vec<String>,
) -> Result<Vec<ChatFolderDto>, String> {
    let list = {
        let store = state.store.lock().await;
        store
            .reorder_chat_folders(&ordered_ids)
            .map_err(|e| e.to_string())?;
        store.list_chat_folders().map_err(|e| e.to_string())?
    };
    let remote_order: Vec<(String, i64)> = list
        .iter()
        .enumerate()
        .filter_map(|(idx, f)| f.remote_label_id.clone().map(|rid| (rid, idx as i64)))
        .collect();
    if !remote_order.is_empty() {
        let store_arc = state.store.clone();
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let resp = threads::manage_conversation_label(
                &sess,
                &threads::LabelManageAction::Reorder {
                    ordered: remote_order,
                },
            )
            .await?;
            if let Some(new_ver) = extract_remote_label_version(&resp) {
                let store = store_arc.lock().await;
                let _ = store.set_meta_string("remote_label_version", &new_ver.to_string());
            }
            Ok(())
        });
    }
    Ok(list)
}

#[tauri::command]
pub(crate) async fn folders_sync_remote_labels(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ChatFolderDto>, String> {
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };
    let synced = match threads::fetch_remote_labels_with_version(&sess_snapshot).await {
        Ok(res) => res,
        Err(e) => {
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
            return Err(format!("Không đồng bộ được thẻ phân loại: {e}"));
        }
    };
    let store = state.store.lock().await;
    if synced.version > 0 {
        let _ = store.set_meta_string("remote_label_version", &synced.version.to_string());
    }
    let existing = store.list_chat_folders().unwrap_or_default();
    for mut rf in synced.folders {
        if let Some(old) = existing
            .iter()
            .find(|f| f.remote_label_id.is_some() && f.remote_label_id == rf.remote_label_id)
        {
            rf.id = old.id.clone();
            rf.icon = old.icon.clone();
            rf.include_kinds = old.include_kinds.clone();
            rf.excluded_thread_ids = old.excluded_thread_ids.clone();
            rf.only_unread = old.only_unread;
            rf.exclude_muted = old.exclude_muted;
            rf.position = old.position;
        }
        let _ = store.save_chat_folder(&rf);
    }
    store.list_chat_folders().map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn reminder_create(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    title: String,
    start_time_ms: i64,
    repeat: i32,
) -> Result<MessageDto, String> {
    let clean_title = title.trim();
    if clean_title.is_empty() {
        return Err("Nội dung nhắc hẹn không được để trống".into());
    }
    let now_ms = zalo_core::session::server_now_ms();
    let start_time_ms = threads::validate_reminder_start_time(
        start_time_ms,
        now_ms,
        threads::REMINDER_MIN_LEAD_MS,
    )
    .map_err(|e| e.to_string())?;
    let kind = {
        let store = state.store.lock().await;
        store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    let msg = if sess_snapshot.is_authenticated() {
        match threads::create_reminder(
            &sess_snapshot,
            &thread_id,
            kind,
            clean_title,
            start_time_ms,
            repeat,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                if let Some(code) = expired_code(&e) {
                    let reason =
                        format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
                return Err(format!("Tạo nhắc hẹn thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        let local_id = format!("local-rem-{now_ms}");
        let meta = serde_json::json!({
            "id": local_id,
            "title": clean_title,
            "startTime": start_time_ms,
            "repeat": repeat,
            "reminderId": local_id,
        })
        .to_string();
        MessageDto {
            msg_id: local_id,
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: format!("Nhắc hẹn: {clean_title}"),
            msg_type: "chat.reminder".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(format!("teza-reminder:{meta}")),
            ..Default::default()
        }
    };
    let topic_id = msg
        .msg_id
        .strip_prefix("rem-")
        .map(str::to_string)
        .filter(|s| !s.is_empty());
    let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
    let _ = app.emit(
        "core://board-updated",
        &BoardUpdatedDto {
            thread_id,
            kind: "reminder".to_string(),
            action: if kind == ThreadKind::Group {
                "update_board".to_string()
            } else {
                "create_reminder11".to_string()
            },
            topic_id,
        },
    );
    Ok(saved)
}

pub(crate) fn validate_board_topic_id_input(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim();
    if cleaned.is_empty() {
        return Err("Mã mục bảng tin không hợp lệ".into());
    }
    Ok(cleaned.to_string())
}

pub(crate) fn validate_board_title_input(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim();
    if cleaned.is_empty() {
        return Err("Nội dung không được để trống".into());
    }
    Ok(cleaned.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn board_list(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    is_group: bool,
    board_type: Option<i32>,
    page: Option<u32>,
    last_id: Option<String>,
    last_type: Option<i32>,
) -> Result<BoardListDto, String> {
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let effective_thread_id = if is_group {
        crate::commands::social::validate_social_group_id(&thread_id)?
    } else {
        let kind = {
            let store = state.store.lock().await;
            store
                .get_thread_kind(&thread_id)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct)
        };
        if kind == ThreadKind::Cloud && !sess_snapshot.profile.send2me_id.trim().is_empty() {
            sess_snapshot.profile.send2me_id.trim().to_string()
        } else {
            let trimmed = thread_id.trim();
            if trimmed.is_empty() {
                return Err("Mã hội thoại không hợp lệ".into());
            }
            trimmed.to_string()
        }
    };
    match board::list_board(
        &sess_snapshot,
        &effective_thread_id,
        is_group,
        board_type.unwrap_or(0),
        page.unwrap_or(1),
        last_id.as_deref(),
        last_type.unwrap_or(0),
    )
    .await
    {
        Ok(list) => Ok(list),
        Err(e) => Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn board_create_note(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    title: String,
    pin: Option<bool>,
) -> Result<BoardTopicItemDto, String> {
    let clean_gid = crate::commands::social::validate_social_group_id(&group_id)?;
    let clean_title = validate_board_title_input(&title)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let item = match board::create_group_note(
        &sess_snapshot,
        &clean_gid,
        &clean_title,
        pin.unwrap_or(false),
    )
    .await
    {
        Ok(it) => it,
        Err(e) => return Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    let _ = app.emit(
        "core://board-updated",
        &BoardUpdatedDto {
            thread_id: clean_gid,
            kind: "note".to_string(),
            action: "update_board".to_string(),
            topic_id: (!item.id.is_empty()).then(|| item.id.clone()),
        },
    );
    Ok(item)
}

#[tauri::command]
pub(crate) async fn board_update_note(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    topic_id: String,
    title: String,
    pin: Option<bool>,
) -> Result<BoardTopicItemDto, String> {
    let clean_gid = crate::commands::social::validate_social_group_id(&group_id)?;
    let clean_topic_id = validate_board_topic_id_input(&topic_id)?;
    let clean_title = validate_board_title_input(&title)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let item = match board::update_group_note(
        &sess_snapshot,
        &clean_gid,
        &clean_topic_id,
        &clean_title,
        pin.unwrap_or(false),
    )
    .await
    {
        Ok(it) => it,
        Err(e) => return Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    let _ = app.emit(
        "core://board-updated",
        &BoardUpdatedDto {
            thread_id: clean_gid,
            kind: "note".to_string(),
            action: "update_board".to_string(),
            topic_id: Some(item.id.clone()),
        },
    );
    Ok(item)
}

#[tauri::command]
pub(crate) async fn board_remove_topic(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    is_group: bool,
    topic_id: String,
) -> Result<GroupActionResultDto, String> {
    let clean_topic_id = validate_board_topic_id_input(&topic_id)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let effective_thread_id = if is_group {
        crate::commands::social::validate_social_group_id(&thread_id)?
    } else {
        let kind = {
            let store = state.store.lock().await;
            store
                .get_thread_kind(&thread_id)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct)
        };
        if kind == ThreadKind::Cloud && !sess_snapshot.profile.send2me_id.trim().is_empty() {
            sess_snapshot.profile.send2me_id.trim().to_string()
        } else {
            let trimmed = thread_id.trim();
            if trimmed.is_empty() {
                return Err("Mã hội thoại không hợp lệ".into());
            }
            trimmed.to_string()
        }
    };
    let res = match board::remove_board_topic(
        &sess_snapshot,
        &effective_thread_id,
        is_group,
        &clean_topic_id,
    )
    .await
    {
        Ok(r) => r,
        Err(e) => return Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://board-updated",
            &BoardUpdatedDto {
                thread_id: if is_group {
                    res.group_id.clone()
                } else {
                    thread_id
                },
                kind: if is_group {
                    "note".to_string()
                } else {
                    "reminder".to_string()
                },
                action: if is_group {
                    "remove_board".to_string()
                } else {
                    "remove_reminder11".to_string()
                },
                topic_id: Some(clean_topic_id),
            },
        );
    }
    Ok(res)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn board_update_reminder(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    is_group: bool,
    topic_id: String,
    title: String,
    start_time: i64,
    repeat: Option<i32>,
    emoji: Option<String>,
    pin: Option<bool>,
) -> Result<BoardTopicItemDto, String> {
    let clean_topic_id = validate_board_topic_id_input(&topic_id)?;
    let clean_title = validate_board_title_input(&title)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let effective_thread_id = if is_group {
        crate::commands::social::validate_social_group_id(&thread_id)?
    } else {
        let kind = {
            let store = state.store.lock().await;
            store
                .get_thread_kind(&thread_id)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct)
        };
        if kind == ThreadKind::Cloud && !sess_snapshot.profile.send2me_id.trim().is_empty() {
            sess_snapshot.profile.send2me_id.trim().to_string()
        } else {
            let trimmed = thread_id.trim();
            if trimmed.is_empty() {
                return Err("Mã hội thoại không hợp lệ".into());
            }
            trimmed.to_string()
        }
    };
    let item = match board::update_reminder(
        &sess_snapshot,
        &effective_thread_id,
        is_group,
        &clean_topic_id,
        &clean_title,
        start_time,
        repeat.unwrap_or(0),
        emoji.as_deref(),
        pin.unwrap_or(false),
    )
    .await
    {
        Ok(it) => it,
        Err(e) => return Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    let _ = app.emit(
        "core://board-updated",
        &BoardUpdatedDto {
            thread_id: if is_group {
                effective_thread_id
            } else {
                thread_id
            },
            kind: "reminder".to_string(),
            action: if is_group {
                "update_board".to_string()
            } else {
                "update_reminder11".to_string()
            },
            topic_id: Some(item.id.clone()),
        },
    );
    Ok(item)
}

#[tauri::command]
pub(crate) async fn board_get_reminder_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
) -> Result<BoardTopicItemDto, String> {
    let clean_event_id = validate_board_topic_id_input(&event_id)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    match board::get_reminder_detail(&sess_snapshot, &clean_event_id).await {
        Ok(it) => Ok(it),
        Err(e) => Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn board_reminder_rsvp(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    event_id: String,
    accept: bool,
) -> Result<ReminderRsvpListDto, String> {
    let clean_gid = crate::commands::social::validate_social_group_id(&group_id)?;
    let clean_event_id = validate_board_topic_id_input(&event_id)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    let rsvp = match board::update_reminder_rsvp(
        &sess_snapshot,
        &clean_gid,
        &clean_event_id,
        accept,
    )
    .await
    {
        Ok(r) => r,
        Err(e) => return Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    let _ = app.emit(
        "core://board-updated",
        &BoardUpdatedDto {
            thread_id: clean_gid,
            kind: "reminder".to_string(),
            action: if accept {
                "accept_remind".to_string()
            } else {
                "reject_remind".to_string()
            },
            topic_id: Some(clean_event_id),
        },
    );
    Ok(rsvp)
}

#[tauri::command]
pub(crate) async fn board_reminder_rsvp_list(
    app: AppHandle,
    state: State<'_, AppState>,
    event_id: String,
) -> Result<ReminderRsvpListDto, String> {
    let clean_event_id = validate_board_topic_id_input(&event_id)?;
    let (sess_snapshot, auth_epoch) =
        crate::commands::social::require_authenticated_session(&state).await?;
    match board::list_reminder_rsvp(&sess_snapshot, &clean_event_id).await {
        Ok(r) => Ok(r),
        Err(e) => Err(crate::commands::social::map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn poll_create(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    question: String,
    options: Vec<String>,
    expired_time_ms: i64,
    allow_multi: bool,
    allow_add_option: bool,
    is_anonymous: bool,
) -> Result<MessageDto, String> {
    let clean_q = question.trim();
    if clean_q.is_empty() {
        return Err("Câu hỏi bình chọn không được để trống".into());
    }
    let clean_opts: Vec<String> = options
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_opts.len() < 2 {
        return Err("Cần ít nhất 2 lựa chọn để tạo bình chọn".into());
    }
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    let msg = if sess_snapshot.is_authenticated() {
        match threads::create_poll(
            &sess_snapshot,
            &thread_id,
            clean_q,
            &clean_opts,
            expired_time_ms,
            allow_multi,
            allow_add_option,
            is_anonymous,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                if let Some(code) = expired_code(&e) {
                    let reason =
                        format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
                return Err(format!("Tạo bình chọn thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        let dto = PollDto {
            poll_id: now_ms,
            question: clean_q.to_string(),
            options: clean_opts
                .iter()
                .enumerate()
                .map(|(i, content)| zalo_core::chat::PollOptionDto {
                    id: (i + 1) as i64,
                    content: content.clone(),
                    votes: 0,
                    voted: false,
                    voters: Vec::new(),
                })
                .collect(),
            allow_multi,
            allow_add_option,
            is_anonymous,
            expired_time: expired_time_ms.max(0),
            closed: false,
        };
        let poll_json = serde_json::to_string(&dto).map_err(|e| e.to_string())?;
        MessageDto {
            msg_id: format!("local-poll-{now_ms}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: format!("Bình chọn: {clean_q}"),
            msg_type: "chat.poll".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(format!("teza-poll:{poll_json}")),
            ..Default::default()
        }
    };
    let persist_result = {
        let mut store = state.store.lock().await;
        persist_created_poll_message_in_store(&mut store, msg)?
    };
    match persist_result {
        PollCreatePersistResult::InsertedNew {
            msg,
            thread_created,
        } => {
            let _ = app.emit("core://message-new", &msg);
            if thread_created {
                let _ = app.emit("core://threads-updated", ());
            }
            Ok(msg)
        }
        PollCreatePersistResult::MergedIntoReal { msg } => {
            let _ = app.emit("core://message-updated", &msg);
            Ok(msg)
        }
    }
}

pub(crate) enum PollCreatePersistResult {
    InsertedNew {
        msg: MessageDto,
        thread_created: bool,
    },
    MergedIntoReal {
        msg: MessageDto,
    },
}

pub(crate) fn persist_created_poll_message_in_store(
    store: &mut MessageStore,
    msg: MessageDto,
) -> Result<PollCreatePersistResult, String> {
    if is_synthetic_poll_msg_id(&msg.msg_id) {
        if let Some(created_poll) = parse_message_poll_dto(&msg).filter(|p| p.poll_id > 0) {
            if let Some(existing_real) =
                find_local_poll_message(store, Some(&msg.thread_id), None, created_poll.poll_id)
                    .filter(|m| !is_synthetic_poll_msg_id(&m.msg_id))
            {
                if let Some((merged_msg, _)) = apply_poll_update_to_store(
                    store,
                    Some(&existing_real.thread_id),
                    Some(&existing_real.msg_id),
                    &created_poll,
                ) {
                    return Ok(PollCreatePersistResult::MergedIntoReal { msg: merged_msg });
                }
            }
        }
    }
    store.upsert_message(&msg).map_err(|e| e.to_string())?;
    let preview = format_thread_preview(&msg.text, true, "", false);
    let thread_created = store
        .update_thread_preview_returning_created(&msg.thread_id, &preview, msg.ts, false, true)
        .unwrap_or(false);
    Ok(PollCreatePersistResult::InsertedNew {
        msg,
        thread_created,
    })
}

pub(crate) fn parse_message_poll_dto(msg: &MessageDto) -> Option<PollDto> {
    let raw = msg
        .attachment_name
        .as_deref()
        .and_then(|s| s.strip_prefix("teza-poll:"))?;
    serde_json::from_str::<PollDto>(raw).ok()
}

pub(crate) fn is_synthetic_poll_msg_id(msg_id: &str) -> bool {
    msg_id.starts_with("poll-") || msg_id.starts_with("local-poll-")
}

pub(crate) use crate::delivery::is_reminder_for_dedupe;

pub(crate) fn real_poll_id_for_dedupe(msg: &MessageDto) -> Option<i64> {
    if is_synthetic_poll_msg_id(&msg.msg_id) {
        return None;
    }
    parse_message_poll_dto(msg)
        .map(|p| p.poll_id)
        .filter(|&id| id > 0)
}

pub(crate) fn candidate_thread_ids(thread_id: Option<&str>) -> Vec<String> {
    let mut out = Vec::with_capacity(2);
    if let Some(raw) = thread_id.map(str::trim).filter(|s| !s.is_empty()) {
        out.push(raw.to_string());
        let bare = clean_group_id(raw);
        if !bare.is_empty() && !out.iter().any(|t| t == bare) {
            out.push(bare.to_string());
        }
    }
    out
}

pub(crate) fn upsert_incoming_message_with_orphans(
    store: &mut MessageStore,
    msg: &mut MessageDto,
) -> Result<(bool, Vec<String>), String> {
    if let Some(poll_id) = real_poll_id_for_dedupe(msg) {
        let (merged, was_updated_existing) = store
            .upsert_or_merge_poll_message(&msg.thread_id, poll_id, msg)
            .map_err(|e| e.to_string())?;
        *msg = merged;
        Ok((was_updated_existing, Vec::new()))
    } else if is_reminder_for_dedupe(msg) {
        let (merged, was_updated_existing, _deleted_ids) = store
            .upsert_or_merge_reminder_message(msg)
            .map_err(|e| e.to_string())?;
        *msg = merged;
        Ok((was_updated_existing, Vec::new()))
    } else {
        let orphans = store
            .upsert_message_returning_orphans(msg)
            .map_err(|e| e.to_string())?;
        Ok((false, orphans))
    }
}

pub(crate) fn upsert_incoming_message(
    store: &mut MessageStore,
    msg: &mut MessageDto,
) -> Result<bool, String> {
    upsert_incoming_message_with_orphans(store, msg).map(|(updated, _)| updated)
}

pub(crate) fn find_local_poll_message(
    store: &MessageStore,
    thread_id: Option<&str>,
    msg_id: Option<&str>,
    poll_id: i64,
) -> Option<MessageDto> {
    let mut tids = candidate_thread_ids(thread_id);
    if tids.is_empty() && poll_id > 0 {
        if let Ok(groups) = store.list_threads(FolderFilter::Group) {
            tids.extend(groups.into_iter().map(|t| t.id));
        }
    }

    if let Some(mid) = msg_id.map(str::trim).filter(|s| !s.is_empty()) {
        for tid in &tids {
            if let Ok(Some(msg)) = store.get_message(tid, mid) {
                return Some(msg);
            }
        }
    }

    if poll_id <= 0 {
        return None;
    }

    for tid in &tids {
        if let Ok(msgs) = store.load_messages(tid, None, 200) {
            let mut synthetic_match: Option<MessageDto> = None;
            for m in msgs.into_iter().rev() {
                if parse_message_poll_dto(&m).is_some_and(|p| p.poll_id == poll_id) {
                    if !is_synthetic_poll_msg_id(&m.msg_id) {
                        return Some(m);
                    }
                    if synthetic_match.is_none() {
                        synthetic_match = Some(m);
                    }
                }
            }
            if let Some(syn) = synthetic_match {
                return Some(syn);
            }
        }
        for syn_id in [format!("poll-{poll_id}"), format!("local-poll-{poll_id}")] {
            if let Ok(Some(msg)) = store.get_message(tid, &syn_id) {
                return Some(msg);
            }
        }
    }

    None
}

pub(crate) fn apply_poll_update_to_store(
    store: &mut MessageStore,
    thread_id: Option<&str>,
    msg_id: Option<&str>,
    poll: &PollDto,
) -> Option<(MessageDto, PollDto)> {
    let mut msg = find_local_poll_message(store, thread_id, msg_id, poll.poll_id)?;
    let merged = match parse_message_poll_dto(&msg) {
        Some(existing) => threads::merge_poll_dto(&existing, poll),
        None => poll.clone(),
    };
    let poll_json = serde_json::to_string(&merged).ok()?;
    msg.msg_type = "chat.poll".to_string();
    if (msg.text.trim().is_empty() || msg.text.trim() == "Bình chọn")
        && !merged.question.trim().is_empty()
        && merged.question != "Bình chọn"
    {
        msg.text = format!("Bình chọn: {}", merged.question);
    }
    msg.attachment_url = None;
    msg.attachment_name = Some(format!("teza-poll:{poll_json}"));
    store.upsert_message(&msg).ok()?;
    Some((msg, merged))
}

pub(crate) async fn update_local_poll_message(
    app: &AppHandle,
    store_arc: &Arc<Mutex<MessageStore>>,
    thread_id: Option<&str>,
    msg_id: Option<&str>,
    poll: &PollDto,
) -> Option<PollDto> {
    update_local_poll_message_if_epoch(app, store_arc, None, thread_id, msg_id, poll).await
}

pub(crate) async fn update_local_poll_message_if_epoch(
    app: &AppHandle,
    store_arc: &Arc<Mutex<MessageStore>>,
    expected_epoch: Option<u64>,
    thread_id: Option<&str>,
    msg_id: Option<&str>,
    poll: &PollDto,
) -> Option<PollDto> {
    if !is_matching_account_epoch(app, expected_epoch) {
        return None;
    }
    let updated = {
        let mut store = store_arc.lock().await;
        if !is_matching_account_epoch(app, expected_epoch) {
            return None;
        }
        apply_poll_update_to_store(&mut store, thread_id, msg_id, poll)
    };
    if !is_matching_account_epoch(app, expected_epoch) {
        return None;
    }
    if let Some((msg, merged)) = updated {
        let _ = app.emit("core://message-updated", &msg);
        Some(merged)
    } else {
        None
    }
}

#[tauri::command]
pub(crate) async fn poll_get_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    poll_id: i64,
    thread_id: Option<String>,
    msg_id: Option<String>,
) -> Result<PollDto, String> {
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chế độ xem trước không đồng bộ dữ liệu máy chủ".into());
    }
    let poll = match threads::get_poll_detail(&sess_snapshot, poll_id).await {
        Ok(p) => p,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
            return Err(format!("Không tải được bình chọn: {e}"));
        }
    };
    let merged = update_local_poll_message(
        &app,
        &state.store,
        thread_id.as_deref(),
        msg_id.as_deref(),
        &poll,
    )
    .await;
    Ok(merged.unwrap_or(poll))
}

#[tauri::command]
pub(crate) async fn poll_vote(
    app: AppHandle,
    state: State<'_, AppState>,
    poll_id: i64,
    option_ids: Vec<i64>,
    thread_id: Option<String>,
    msg_id: Option<String>,
) -> Result<PollDto, String> {
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chế độ xem trước không đồng bộ bình chọn máy chủ".into());
    }
    let poll = match threads::vote_poll(&sess_snapshot, poll_id, &option_ids).await {
        Ok(p) => p,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
            return Err(format!("Bình chọn thất bại: {e}"));
        }
    };
    let merged = update_local_poll_message(
        &app,
        &state.store,
        thread_id.as_deref(),
        msg_id.as_deref(),
        &poll,
    )
    .await;
    Ok(merged.unwrap_or(poll))
}

#[tauri::command]
pub(crate) async fn poll_add_options(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    poll_id: i64,
    new_options: Vec<String>,
    voted_option_ids: Vec<i64>,
    msg_id: Option<String>,
) -> Result<PollDto, String> {
    let clean_opts: Vec<String> = new_options
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    if clean_opts.is_empty() {
        return Err("Lựa chọn mới không được để trống".into());
    }
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chế độ xem trước không đồng bộ bình chọn máy chủ".into());
    }
    let poll = match threads::add_poll_options(
        &sess_snapshot,
        poll_id,
        &clean_opts,
        &voted_option_ids,
    )
    .await
    {
        Ok(p) => p,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
            return Err(format!("Không thêm được lựa chọn bình chọn: {e}"));
        }
    };
    let merged = update_local_poll_message(
        &app,
        &state.store,
        Some(thread_id.as_str()),
        msg_id.as_deref(),
        &poll,
    )
    .await;
    Ok(merged.unwrap_or(poll))
}

#[tauri::command]
pub(crate) async fn poll_lock(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    poll_id: i64,
    msg_id: Option<String>,
) -> Result<PollDto, String> {
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chế độ xem trước không đồng bộ bình chọn máy chủ".into());
    }
    let poll = match threads::lock_poll(&sess_snapshot, poll_id).await {
        Ok(p) => p,
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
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
            return Err(format!("Không khóa được bình chọn: {e}"));
        }
    };
    let merged = update_local_poll_message(
        &app,
        &state.store,
        Some(thread_id.as_str()),
        msg_id.as_deref(),
        &poll,
    )
    .await;
    Ok(merged.unwrap_or(poll))
}

pub(crate) struct RemoteThreadSyncCtx {
    app: AppHandle,
    store: Arc<Mutex<MessageStore>>,
    session: Arc<Mutex<Session>>,
    ws_task: Arc<Mutex<Option<JoinHandle<()>>>>,
    paths: StoragePaths,
    sess: Session,
    thread_id: String,
    kind: ThreadKind,
    limit: usize,
    auth_epoch: u64,
}

pub(crate) type MessageSyncSig = (
    String,
    i64,
    bool,
    bool,
    Vec<(String, u32, bool)>,
    String,
    String,
    Option<String>,
    Option<String>,
);

pub(crate) fn message_sync_sig(m: &MessageDto) -> MessageSyncSig {
    (
        m.msg_id.clone(),
        m.ts,
        m.is_recalled,
        m.is_pinned,
        m.reactions
            .iter()
            .map(|r| (r.emoji.clone(), r.count, r.me))
            .collect(),
        m.text.clone(),
        m.sender_name.clone(),
        m.attachment_url.clone(),
        m.attachment_name.clone(),
    )
}

pub(crate) fn persist_recovered_last_messages(
    store: &mut MessageStore,
    messages: &[MessageDto],
) -> Vec<MessageDto> {
    if messages.is_empty() {
        return Vec::new();
    }
    let inserted = match store.insert_missing_messages_batch(messages) {
        Ok(rows) => rows,
        Err(err) => {
            eprintln!(
                "[teza][sync] insert_missing_messages_batch failed for {} last_messages: {err}",
                messages.len()
            );
            return Vec::new();
        }
    };
    if inserted.is_empty() {
        return Vec::new();
    }
    let mut touched_threads: HashSet<String> = HashSet::new();
    let mut deduped_threads: HashSet<String> = HashSet::new();
    for msg in &inserted {
        if real_poll_id_for_dedupe(msg).is_some() || is_reminder_for_dedupe(msg) {
            touched_threads.insert(msg.thread_id.clone());
        }
    }
    for tid in touched_threads {
        let mut changed = false;
        if store.has_duplicate_poll_messages(&tid).unwrap_or(false)
            && store
                .dedupe_duplicate_poll_messages_in_thread(&tid)
                .unwrap_or(0)
                > 0
        {
            changed = true;
        }
        if store.has_synthetic_reminder_messages(&tid).unwrap_or(false)
            && store
                .dedupe_duplicate_reminder_messages_in_thread(&tid)
                .unwrap_or(0)
                > 0
        {
            changed = true;
        }
        if changed {
            deduped_threads.insert(tid);
        }
    }
    if deduped_threads.is_empty() {
        return inserted;
    }
    let mut out = Vec::with_capacity(inserted.len());
    for msg in inserted {
        if deduped_threads.contains(&msg.thread_id) {
            if let Ok(Some(fresh)) = store.get_message(&msg.thread_id, &msg.msg_id) {
                out.push(fresh);
            }
        } else {
            out.push(msg);
        }
    }
    out
}

pub(crate) fn is_server_msg_id(id: &str) -> bool {
    !id.is_empty()
        && !id.starts_with("local-")
        && !id.starts_with("out_")
        && !id.starts_with("opt-")
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn resolve_and_upsert_remote_messages(
    app: &AppHandle,
    store_arc: &Arc<Mutex<MessageStore>>,
    sess: &Session,
    thread_id: &str,
    kind: ThreadKind,
    remote_msgs: &mut [MessageDto],
    update_preview: bool,
    expected_epoch: Option<u64>,
) {
    if !is_matching_account_epoch(app, expected_epoch) {
        return;
    }
    let mut known_titles = if let Some(st) = app.try_state::<AppState>() {
        let reader = st.store_reader.read().await.clone();
        tokio::task::spawn_blocking(move || reader.resolve_known_titles().unwrap_or_default())
            .await
            .unwrap_or_default()
    } else {
        let store = store_arc.lock().await;
        store.resolve_known_titles().unwrap_or_default()
    };
    let unresolved_senders: Vec<String> = remote_msgs
        .iter()
        .filter(|m| {
            !m.is_outgoing
                && !m.sender_id.is_empty()
                && (m.sender_name == m.sender_id || is_raw_numeric_id(&m.sender_name))
                && !known_titles.contains_key(&m.sender_id)
        })
        .map(|m| m.sender_id.clone())
        .collect::<std::collections::HashSet<_>>()
        .into_iter()
        .take(50)
        .collect();
    if !unresolved_senders.is_empty() {
        if let Ok(mp) = threads::get_mini_profiles(sess, &unresolved_senders).await {
            for (uid, p) in mp {
                if let Some(name) =
                    pick_str(&p, &["displayName", "zaloName", "name", "display_name"])
                {
                    known_titles.insert(uid, name);
                }
            }
        }
    }

    if !is_matching_account_epoch(app, expected_epoch) {
        return;
    }

    for m in remote_msgs.iter_mut() {
        if !m.is_outgoing && (m.sender_name == m.sender_id || is_raw_numeric_id(&m.sender_name)) {
            if let Some(name) = known_titles.get(&m.sender_id) {
                m.sender_name = name.clone();
            }
        }
    }

    let mut orphaned_media_paths: Vec<String> = Vec::new();
    let mut newly_recalled = false;
    let mut repaired_thread: Option<ThreadDto> = None;
    let mut created_thread = false;
    {
        let mut store = store_arc.lock().await;
        if !is_matching_account_epoch(app, expected_epoch) {
            return;
        }
        let cleared_before_ts = store.get_thread_cleared_before_ts(thread_id);
        let is_not_cleared = |ts: i64| -> bool {
            cleared_before_ts <= 0
                || zalo_core::chat::parser::normalize_ts_ms(ts) > cleared_before_ts
        };
        let mut non_poll_batch: Vec<MessageDto> = Vec::with_capacity(remote_msgs.len());
        let mut poll_indices: Vec<usize> = Vec::new();
        for (idx, m) in remote_msgs.iter().enumerate() {
            if m.is_recalled
                && !m.msg_id.is_empty()
                && store
                    .get_message(&m.thread_id, &m.msg_id)
                    .ok()
                    .flatten()
                    .is_some_and(|prev| !prev.is_recalled)
            {
                newly_recalled = true;
            }
            if real_poll_id_for_dedupe(m).is_some() || is_reminder_for_dedupe(m) {
                poll_indices.push(idx);
            } else {
                non_poll_batch.push(m.clone());
            }
        }
        let (persisted_non_poll, batch_orphans) =
            upsert_ws_non_poll_batch_with_fallback(&mut store, &non_poll_batch);
        if !batch_orphans.is_empty() {
            orphaned_media_paths.extend(batch_orphans);
        }
        let mut persisted_keys = persisted_non_poll;
        for idx in poll_indices {
            if let Ok((_, orphans)) =
                upsert_incoming_message_with_orphans(&mut store, &mut remote_msgs[idx])
            {
                if store
                    .get_message(&remote_msgs[idx].thread_id, &remote_msgs[idx].msg_id)
                    .ok()
                    .flatten()
                    .is_some()
                {
                    persisted_keys.insert((
                        remote_msgs[idx].thread_id.clone(),
                        remote_msgs[idx].msg_id.clone(),
                    ));
                }
                if !orphans.is_empty() {
                    orphaned_media_paths.extend(orphans);
                }
            }
        }
        if (kind == ThreadKind::Group || thread_id.starts_with('g'))
            && store.has_duplicate_poll_messages(thread_id).unwrap_or(false)
        {
            let _ = store.dedupe_duplicate_poll_messages_in_thread(thread_id);
        }
        if store.has_synthetic_reminder_messages(thread_id).unwrap_or(false) {
            let _ = store.dedupe_duplicate_reminder_messages_in_thread(thread_id);
        }
        if let Some(max_out_ts) = remote_msgs
            .iter()
            .filter(|m| m.is_outgoing && is_not_cleared(m.ts))
            .map(|m| m.ts)
            .max()
        {
            if max_out_ts > 0 {
                let _ = store.advance_last_read_in_ts(thread_id, max_out_ts);
            }
        }
        if update_preview {
            if let Some(newest) = remote_msgs
                .iter()
                .filter(|m| {
                    is_not_cleared(m.ts)
                        && !store.is_message_deleted(thread_id, &m.msg_id)
                        && (persisted_keys.contains(&(m.thread_id.clone(), m.msg_id.clone()))
                            || store
                                .get_message(thread_id, &m.msg_id)
                                .ok()
                                .flatten()
                                .is_some())
                })
                .max_by_key(|m| m.ts)
            {
                let raw_text = if newest.text.is_empty() {
                    newest
                        .attachment_name
                        .as_deref()
                        .map(|n| format!("[Tệp: {n}]"))
                        .unwrap_or_else(|| format!("[{}]", newest.msg_type))
                } else {
                    newest.text.clone()
                };
                let preview = format_thread_preview(
                    &raw_text,
                    newest.is_outgoing,
                    &newest.sender_name,
                    kind == ThreadKind::Group,
                );
                created_thread = store
                    .update_thread_preview_with_fallback_kind_and_meta(
                        thread_id,
                        &preview,
                        newest.ts,
                        false,
                        newest.is_outgoing,
                        Some(kind),
                        None,
                        None,
                    )
                    .unwrap_or(false);
            }
            if matches!(kind, ThreadKind::Cloud | ThreadKind::Group)
                && store
                    .reconcile_authoritative_thread_preview(thread_id)
                    .unwrap_or(false)
            {
                repaired_thread = store.get_thread_by_id(thread_id).ok().flatten();
            }
        }
    }
    if !is_matching_account_epoch(app, expected_epoch) {
        return;
    }
    if created_thread && repaired_thread.is_none() {
        let _ = app.emit("core://threads-updated", ());
    }
    if let Some(t) = repaired_thread {
        if let Some(st) = app.try_state::<AppState>() {
            emit_core_delta(
                app,
                &st.account,
                vec![CoreDeltaOp::ThreadPatch {
                    thread_id: t.id.clone(),
                    patch: ThreadDeltaPatch {
                        last_preview: Some(t.last_preview),
                        last_ts: Some(t.last_ts),
                        unread_count: Some(t.unread_count),
                        ..Default::default()
                    },
                }],
            );
        }
        let _ = app.emit("core://threads-updated", ());
    }
    if !orphaned_media_paths.is_empty() {
        orphaned_media_paths.sort();
        orphaned_media_paths.dedup();
        if let Some(st) = app.try_state::<AppState>() {
            if is_matching_account_epoch(app, expected_epoch) {
                let vault = st.media_vault.read().await.clone();
                if is_matching_account_epoch(app, expected_epoch) {
                    vault.unlink_rel_paths(&orphaned_media_paths).await;
                    st.gdrive.notify_sync();
                }
            }
        }
    } else if newly_recalled {
        if let Some(st) = app.try_state::<AppState>() {
            if is_matching_account_epoch(app, expected_epoch) {
                st.gdrive.notify_sync();
            }
        }
    }
}

pub(crate) async fn sync_remote_thread_history(ctx: &RemoteThreadSyncCtx) -> Option<bool> {
    let is_same_epoch = || is_matching_account_epoch(&ctx.app, Some(ctx.auth_epoch));
    if !is_same_epoch() {
        return None;
    }
    let mut remote_has_more: Option<bool> = None;
    let mut fetched_empty = false;

    match threads::fetch_thread_history_page(&ctx.sess, &ctx.thread_id, ctx.kind, ctx.limit as u32)
        .await
    {
        Ok(mut page) => {
            if !is_same_epoch() {
                return None;
            }
            let hit_clear_watermark = if !page.messages.is_empty() {
                let hit = {
                    let store = ctx.store.lock().await;
                    if !is_same_epoch() {
                        return None;
                    }
                    page.messages
                        .iter()
                        .any(|m| store.is_ts_cleared(&ctx.thread_id, m.ts))
                };
                resolve_and_upsert_remote_messages(
                    &ctx.app,
                    &ctx.store,
                    &ctx.sess,
                    &ctx.thread_id,
                    ctx.kind,
                    &mut page.messages,
                    true,
                    Some(ctx.auth_epoch),
                )
                .await;
                if !is_same_epoch() {
                    return None;
                }
                hit
            } else {
                fetched_empty = true;
                if ctx.kind == ThreadKind::Cloud && page.error_code == 0 {
                    let repaired_thread = {
                        let mut store = ctx.store.lock().await;
                        if !is_same_epoch() {
                            return None;
                        }
                        if store
                            .reconcile_authoritative_thread_preview(&ctx.thread_id)
                            .unwrap_or(false)
                        {
                            store.get_thread_by_id(&ctx.thread_id).ok().flatten()
                        } else {
                            None
                        }
                    };
                    if let Some(t) = repaired_thread {
                        if is_same_epoch() {
                            if let Some(st) = ctx.app.try_state::<AppState>() {
                                emit_core_delta(
                                    &ctx.app,
                                    &st.account,
                                    vec![CoreDeltaOp::ThreadPatch {
                                        thread_id: t.id.clone(),
                                        patch: ThreadDeltaPatch {
                                            last_preview: Some(t.last_preview),
                                            last_ts: Some(t.last_ts),
                                            unread_count: Some(t.unread_count),
                                            ..Default::default()
                                        },
                                    }],
                                );
                            }
                            let _ = ctx.app.emit("core://threads-updated", ());
                        }
                    }
                }
                false
            };
            remote_has_more = Some(page.has_more && !hit_clear_watermark);
        }
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                if is_same_epoch() {
                    let reason = format!(
                        "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                    );
                    clear_expired_session(
                        &ctx.app,
                        &ctx.session,
                        Some(&ctx.ws_task),
                        &ctx.paths,
                        Some(ctx.auth_epoch),
                        reason,
                        true,
                    )
                    .await;
                }
                return None;
            }
            eprintln!(
                "[teza][history] getrecentv2 failed (kind={:?}): {e}",
                ctx.kind
            );
            fetched_empty = true;
        }
    }

    if !is_same_epoch() {
        return None;
    }

    let needs_last_msgs_recovery = {
        let store = ctx.store.lock().await;
        if !is_same_epoch() {
            return None;
        }
        store
            .has_thread_preview_message_gap(&ctx.thread_id)
            .unwrap_or(false)
            || (fetched_empty
                && ctx.kind == ThreadKind::Direct
                && store
                    .load_messages_before(&ctx.thread_id, None, None, 1)
                    .map(|v| v.is_empty())
                    .unwrap_or(false))
    };

    if needs_last_msgs_recovery && ctx.sess.is_authenticated() {
        match threads::get_last_msgs(&ctx.sess).await {
            Ok(last_msgs_val) => {
                if !is_same_epoch() {
                    return None;
                }
                let known_titles = {
                    let store = ctx.store.lock().await;
                    if !is_same_epoch() {
                        return None;
                    }
                    store.resolve_known_titles().unwrap_or_default()
                };
                let matched = threads::extract_last_messages_for_thread(
                    &last_msgs_val,
                    &ctx.thread_id,
                    ctx.kind == ThreadKind::Group,
                    &ctx.sess.profile.uid,
                    &ctx.sess.profile.send2me_id,
                    &known_titles,
                );
                if !matched.is_empty() {
                    let recovered = {
                        let mut store = ctx.store.lock().await;
                        if !is_same_epoch() {
                            return None;
                        }
                        let saved = persist_recovered_last_messages(&mut store, &matched);
                        if let Some(newest) = saved.iter().max_by_key(|m| m.ts) {
                            let existing_last_ts = store
                                .get_thread_by_id(&ctx.thread_id)
                                .ok()
                                .flatten()
                                .map(|t| t.last_ts)
                                .unwrap_or(0);
                            if newest.ts > existing_last_ts {
                                let preview = format_thread_preview(
                                    &newest.text,
                                    newest.is_outgoing,
                                    &newest.sender_name,
                                    ctx.kind == ThreadKind::Group,
                                );
                                let _ = store.update_thread_preview_with_fallback_kind_and_meta(
                                    &ctx.thread_id,
                                    &preview,
                                    newest.ts,
                                    false,
                                    newest.is_outgoing,
                                    Some(ctx.kind),
                                    None,
                                    None,
                                );
                            }
                        }
                        saved
                    };
                    if !recovered.is_empty() && remote_has_more.is_none() {
                        remote_has_more = Some(false);
                    }
                }
            }
            Err(e) => {
                if let Some(code) = expired_code(&e) {
                    if is_same_epoch() {
                        let reason = format!(
                            "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                        );
                        clear_expired_session(
                            &ctx.app,
                            &ctx.session,
                            Some(&ctx.ws_task),
                            &ctx.paths,
                            Some(ctx.auth_epoch),
                            reason,
                            true,
                        )
                        .await;
                    }
                    return None;
                }
                eprintln!(
                    "[teza][sync] get_last_msgs recovery failed for thread={}: {e}",
                    ctx.thread_id
                );
            }
        }
    }

    remote_has_more
}

#[tauri::command]
pub(crate) async fn messages_load(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    before_ts: Option<i64>,
    before_msg_id: Option<String>,
    limit: Option<usize>,
    sync_remote: Option<bool>,
) -> Result<MessagesPageDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let auth_epoch = state.account.current_epoch();
    let limit = limit.unwrap_or(50).clamp(1, 200);
    let reader = state.store_reader.read().await.clone();
    let (mut cached, cached_kind, needs_poll_dedupe) = {
        let r = reader.clone();
        let tid = thread_id.clone();
        let b_mid = before_msg_id.clone();
        tokio::task::spawn_blocking(move || -> Result<(Vec<MessageDto>, ThreadKind, bool), String> {
            r.load_thread_page_bundle(&tid, before_ts, b_mid.as_deref(), limit + 1)
                .map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())??
    };
    if needs_poll_dedupe && state.account.current_epoch() == auth_epoch {
        let deduped = {
            let store = state.store.lock().await;
            if state.account.current_epoch() != auth_epoch {
                0
            } else {
                let poll_d = store
                    .dedupe_duplicate_poll_messages_in_thread(&thread_id)
                    .unwrap_or(0);
                let rem_d = store
                    .dedupe_duplicate_reminder_messages_in_thread(&thread_id)
                    .unwrap_or(0);
                poll_d + rem_d
            }
        };
        if deduped > 0 && state.account.current_epoch() == auth_epoch {
            let r = reader.clone();
            let tid = thread_id.clone();
            let b_mid = before_msg_id.clone();
            cached = tokio::task::spawn_blocking(move || {
                r.load_messages_before(&tid, before_ts, b_mid.as_deref(), limit + 1)
                    .map_err(|e| e.to_string())
            })
            .await
            .map_err(|e| e.to_string())??;
        }
    }

    let sess_snapshot = {
        let sess = state.session.lock().await;
        if sess.is_authenticated() && state.account.current_epoch() == auth_epoch {
            Some(sess.clone_shallow())
        } else {
            None
        }
    };
    let is_authed = sess_snapshot.is_some();
    let mut remote_has_more: Option<bool> = None;

    if let Some(sess) = sess_snapshot {
        let kind = cached_kind;

        if before_ts.is_none() && cached.is_empty() {
            let ctx = RemoteThreadSyncCtx {
                app: app.clone(),
                store: Arc::clone(&state.store),
                session: Arc::clone(&state.session),
                ws_task: Arc::clone(&state.ws_task),
                paths: state.paths.clone(),
                sess,
                thread_id: thread_id.clone(),
                kind,
                limit,
                auth_epoch,
            };
            remote_has_more = sync_remote_thread_history(&ctx).await;
            if remote_has_more.is_some() && state.account.current_epoch() == auth_epoch {
                let r = reader.clone();
                let tid = thread_id.clone();
                cached = tokio::task::spawn_blocking(move || {
                    r.load_messages_before(&tid, None, None, limit + 1)
                        .map_err(|e| e.to_string())
                })
                .await
                .map_err(|e| e.to_string())??;
            }
        } else if before_ts.is_none() && sync_remote == Some(true) {
            let prev_has_more = cached.len() > limit || (is_authed && !cached.is_empty());
            let mut snapshot = cached.clone();
            if snapshot.len() > limit {
                let excess = snapshot.len() - limit;
                snapshot.drain(0..excess);
            }
            let prev_sigs: Vec<_> = snapshot.iter().map(message_sync_sig).collect();
            let ctx = RemoteThreadSyncCtx {
                app: app.clone(),
                store: Arc::clone(&state.store),
                session: Arc::clone(&state.session),
                ws_task: Arc::clone(&state.ws_task),
                paths: state.paths.clone(),
                sess,
                thread_id: thread_id.clone(),
                kind,
                limit,
                auth_epoch,
            };
            let bg_reader = reader.clone();
            tokio::spawn(async move {
                let sync_res = sync_remote_thread_history(&ctx).await;
                if !is_matching_account_epoch(&ctx.app, Some(ctx.auth_epoch)) {
                    return;
                }
                let tid = ctx.thread_id.clone();
                let fetch_limit = ctx.limit + 1;
                let latest = tokio::task::spawn_blocking(move || {
                    bg_reader
                        .load_messages_before(&tid, None, None, fetch_limit)
                        .ok()
                })
                .await
                .ok()
                .flatten();
                if !is_matching_account_epoch(&ctx.app, Some(ctx.auth_epoch)) {
                    return;
                }
                if let Some(mut msgs) = latest {
                    let synced_has_more = msgs.len() > ctx.limit || sync_res.unwrap_or(prev_has_more);
                    if msgs.len() > ctx.limit {
                        let excess = msgs.len() - ctx.limit;
                        msgs.drain(0..excess);
                    }
                    let next_sigs: Vec<_> = msgs.iter().map(message_sync_sig).collect();
                    if next_sigs != prev_sigs
                        || (sync_res.is_some() && synced_has_more != prev_has_more)
                    {
                        let _ = ctx.app.emit(
                            "core://thread-messages-synced",
                            ThreadMessagesSyncedPayload {
                                thread_id: ctx.thread_id.clone(),
                                messages: msgs,
                                has_more: synced_has_more,
                            },
                        );
                    }
                }
            });
        } else if before_ts.is_some() && cached.len() <= limit {
            let mut cursor_id = cached
                .iter()
                .find(|m| is_server_msg_id(&m.msg_id))
                .map(|m| m.msg_id.clone())
                .or_else(|| {
                    before_msg_id
                        .as_deref()
                        .filter(|s| is_server_msg_id(s))
                        .map(str::to_string)
                });
            if cursor_id.is_none() {
                let r = reader.clone();
                let tid = thread_id.clone();
                cursor_id = tokio::task::spawn_blocking(move || {
                    r.oldest_server_msg_id(&tid)
                        .ok()
                        .flatten()
                        .map(|(_, id)| id)
                })
                .await
                .ok()
                .flatten();
            }
            if let Some(cursor_id) = cursor_id {
                match threads::fetch_older_thread_history_page(
                    &sess,
                    &thread_id,
                    kind,
                    &cursor_id,
                    limit as u32,
                )
                .await
                {
                    Ok(mut page) => {
                        if state.account.current_epoch() == auth_epoch {
                            let hit_clear_watermark = {
                                let r = reader.clone();
                                let tid = thread_id.clone();
                                let ts_list: Vec<i64> =
                                    page.messages.iter().map(|m| m.ts).collect();
                                tokio::task::spawn_blocking(move || {
                                    ts_list.into_iter().any(|ts| r.is_ts_cleared(&tid, ts))
                                })
                                .await
                                .unwrap_or(false)
                            };
                            remote_has_more = Some(page.has_more && !hit_clear_watermark);
                            if !page.messages.is_empty()
                                && state.account.current_epoch() == auth_epoch
                            {
                                resolve_and_upsert_remote_messages(
                                    &app,
                                    &state.store,
                                    &sess,
                                    &thread_id,
                                    kind,
                                    &mut page.messages,
                                    false,
                                    Some(auth_epoch),
                                )
                                .await;
                                if state.account.current_epoch() == auth_epoch {
                                    let r = reader.clone();
                                    let tid = thread_id.clone();
                                    let b_mid = before_msg_id.clone();
                                    cached = tokio::task::spawn_blocking(move || {
                                        r.load_messages_before(
                                            &tid,
                                            before_ts,
                                            b_mid.as_deref(),
                                            limit + 1,
                                        )
                                        .map_err(|e| e.to_string())
                                    })
                                    .await
                                    .map_err(|e| e.to_string())??;
                                }
                            }
                        }
                    }
                    Err(e) => {
                        if let Some(code) = expired_code(&e) {
                            if state.account.current_epoch() == auth_epoch {
                                let reason = format!(
                                    "Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR."
                                );
                                clear_expired_session(
                                    &app,
                                    &state.session,
                                    Some(&state.ws_task),
                                    &state.paths,
                                    Some(auth_epoch),
                                    reason,
                                    true,
                                )
                                .await;
                            }
                        } else {
                            eprintln!(
                                "[teza][history] getoldv2 failed (kind={kind:?}): {e}"
                            );
                        }
                    }
                }
            }
        }
    }

    let local_has_more = cached.len() > limit;
    if local_has_more {
        let excess = cached.len() - limit;
        cached.drain(0..excess);
    }
    let has_more = if local_has_more {
        true
    } else if before_ts.is_some() {
        remote_has_more.unwrap_or(false)
    } else {
        remote_has_more.unwrap_or(is_authed && !cached.is_empty())
    };
    Ok(MessagesPageDto {
        messages: cached,
        has_more,
    })
}

#[tauri::command]
pub(crate) async fn messages_load_around(
    state: State<'_, AppState>,
    thread_id: String,
    target_ts: i64,
) -> Result<MessagesAroundResult, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let reader = state.store_reader.read().await.clone();
    let needs_dedupe = {
        let r = reader.clone();
        let tid = thread_id.clone();
        tokio::task::spawn_blocking(move || {
            ((tid.starts_with('g') || r.get_thread_kind(&tid).ok().flatten() == Some(ThreadKind::Group))
                && r.has_duplicate_poll_messages(&tid).unwrap_or(false))
                || r.has_synthetic_reminder_messages(&tid).unwrap_or(false)
        })
        .await
        .unwrap_or(false)
    };
    if needs_dedupe {
        let store = state.store.lock().await;
        let _ = store.dedupe_duplicate_poll_messages_in_thread(&thread_id);
        let _ = store.dedupe_duplicate_reminder_messages_in_thread(&thread_id);
    }
    let tid = thread_id.clone();
    tokio::task::spawn_blocking(move || -> Result<MessagesAroundResult, String> {
        let (msgs, has_newer) = reader
            .load_messages_around_with_meta(&tid, target_ts, 25, 1000)
            .map_err(|e| e.to_string())?;
        let has_more = if let Some(first) = msgs.first() {
            !reader
                .load_messages(&tid, Some(first.ts), 1)
                .map_err(|e| e.to_string())?
                .is_empty()
        } else {
            false
        };
        Ok(MessagesAroundResult {
            messages: msgs,
            has_more,
            has_newer,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn messages_list_pinned(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<Vec<MessageDto>, String> {
    let reader = state.store_reader.read().await.clone();
    let (kind, known_titles) = {
        let r = reader.clone();
        let tid = thread_id.clone();
        tokio::task::spawn_blocking(move || {
            let kind = r
                .get_thread_kind(&tid)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct);
            let titles = if kind == ThreadKind::Group {
                r.resolve_known_titles().unwrap_or_default()
            } else {
                let mut map = std::collections::HashMap::new();
                if let Ok(Some(title)) = r.get_thread_title(&tid) {
                    map.insert(tid.clone(), title);
                }
                map
            };
            (kind, titles)
        })
        .await
        .map_err(|e| e.to_string())?
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        if sess.is_authenticated() {
            Some(sess.clone_shallow())
        } else {
            None
        }
    };
    let mut fallback_remote_pins: Vec<MessageDto> = Vec::new();
    if let Some(sess) = sess_snapshot {
        if let Ok((remote_pins, authoritative)) =
            threads::fetch_pinned_messages_sync(&sess, &thread_id, kind, &known_titles).await
        {
            if !remote_pins.is_empty() || authoritative {
                let mut store = state.store.lock().await;
                let mut active_pinned_ids = std::collections::HashSet::<String>::new();
                for mut pm in remote_pins {
                    if let Ok(Some(existing)) =
                        store.get_message_by_ids(&thread_id, &pm.msg_id, pm.cli_msg_id.as_deref())
                    {
                        if existing.thread_id == thread_id {
                            let _ = store.set_message_pinned(&thread_id, &existing.msg_id, true);
                            active_pinned_ids.insert(existing.msg_id);
                        } else if !pm.text.is_empty() || pm.attachment_url.is_some() {
                            pm.is_pinned = true;
                            let _ = upsert_incoming_message(&mut store, &mut pm);
                            active_pinned_ids.insert(pm.msg_id.clone());
                            fallback_remote_pins.push(pm);
                        }
                    } else if !pm.text.is_empty() || pm.attachment_url.is_some() {
                        pm.is_pinned = true;
                        let _ = upsert_incoming_message(&mut store, &mut pm);
                        active_pinned_ids.insert(pm.msg_id.clone());
                        fallback_remote_pins.push(pm);
                    }
                }
                if authoritative {
                    if let Ok(local_pinned) = store.list_pinned_messages(&thread_id, 50) {
                        for local in local_pinned {
                            if !active_pinned_ids.contains(&local.msg_id) {
                                let _ = store.set_message_pinned(&thread_id, &local.msg_id, false);
                            }
                        }
                    }
                }
            }
        }
    }
    let tid = thread_id.clone();
    tokio::task::spawn_blocking(move || {
        let mut list = reader
            .list_pinned_messages(&tid, 50)
            .map_err(|e| e.to_string())?;
        if !fallback_remote_pins.is_empty() {
            let mut present: std::collections::HashSet<String> =
                list.iter().map(|m| m.msg_id.clone()).collect();
            for pm in fallback_remote_pins {
                if present.contains(&pm.msg_id) {
                    continue;
                }
                let is_recalled_locally = reader
                    .get_message(&tid, &pm.msg_id)
                    .ok()
                    .flatten()
                    .is_some_and(|m| m.is_recalled);
                if !is_recalled_locally && present.insert(pm.msg_id.clone()) {
                    list.push(pm);
                }
            }
            list.sort_by(|a, b| a.ts.cmp(&b.ts).then_with(|| a.msg_id.cmp(&b.msg_id)));
        }
        Ok(list)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_get_by_id(
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    cli_msg_id: Option<String>,
    thumb_url: Option<String>,
    before_ts: Option<i64>,
    attachment_url: Option<String>,
    text_hint: Option<String>,
    target_ts: Option<i64>,
) -> Result<Option<MessageDto>, String> {
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || {
        reader
            .find_quoted_message(
                &thread_id,
                &msg_id,
                cli_msg_id.as_deref(),
                thumb_url.as_deref(),
                before_ts,
                attachment_url.as_deref(),
                text_hint.as_deref(),
                target_ts,
            )
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn shift_mentions_for_trimmed_start(
    raw_text: &str,
    mentions: Option<Vec<messaging::OutgoingMention>>,
) -> Vec<messaging::OutgoingMention> {
    let Some(mut list) = mentions else {
        return Vec::new();
    };
    if list.is_empty() {
        return list;
    }
    let stripped_bytes = raw_text.len().saturating_sub(raw_text.trim_start().len());
    if stripped_bytes == 0 {
        return list;
    }
    let stripped_utf16 = raw_text[..stripped_bytes].encode_utf16().count();
    if stripped_utf16 == 0 {
        return list;
    }
    list.retain_mut(|m| {
        if let Some(shifted) = m.pos.checked_sub(stripped_utf16) {
            m.pos = shifted;
            true
        } else {
            false
        }
    });
    list
}

pub(crate) fn shift_text_styles_for_trimmed_text(
    raw_text: &str,
    trimmed: &str,
    styles: Option<Vec<TextStyleSpanDto>>,
) -> Option<Vec<TextStyleSpanDto>> {
    let list = styles?;
    if list.is_empty() {
        return None;
    }
    let stripped_bytes = raw_text.len().saturating_sub(raw_text.trim_start().len());
    let stripped_utf16 = if stripped_bytes > 0 {
        raw_text[..stripped_bytes].encode_utf16().count()
    } else {
        0
    };
    let shifted: Vec<TextStyleSpanDto> = if stripped_utf16 == 0 {
        list
    } else {
        list.into_iter()
            .filter_map(|span| {
                let end = span.start.saturating_add(span.len);
                if end <= stripped_utf16 {
                    return None;
                }
                let new_start = span.start.saturating_sub(stripped_utf16);
                let new_end = end.saturating_sub(stripped_utf16);
                let new_len = new_end.saturating_sub(new_start);
                (new_len > 0).then_some(TextStyleSpanDto {
                    start: new_start,
                    len: new_len,
                    st: span.st,
                })
            })
            .collect()
    };
    let sanitized =
        zalo_core::chat::sanitize_text_styles(&shifted, trimmed.encode_utf16().count());
    (!sanitized.is_empty()).then_some(sanitized)
}

pub(crate) fn ensure_not_passcode_locked(passcode_locked: &AtomicBool) -> Result<(), String> {
    if passcode_locked.load(Ordering::Relaxed) {
        return Err(
            "Ứng dụng đang bị khóa bằng mật khẩu. Vui lòng mở khóa trước khi gửi tin nhắn.".into(),
        );
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_text(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
    mentions: Option<Vec<messaging::OutgoingMention>>,
    urgency: Option<u8>,
    text_styles: Option<Vec<TextStyleSpanDto>>,
) -> Result<MessageDto, String> {
    send_text_at_epoch(app, state, thread_id, text, mentions, urgency, text_styles, None).await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_text_at_epoch(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
    mentions: Option<Vec<messaging::OutgoingMention>>,
    urgency: Option<u8>,
    text_styles: Option<Vec<TextStyleSpanDto>>,
    expected_epoch: Option<u64>,
) -> Result<MessageDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Tin nhắn không được để trống".into());
    }
    let shifted_mentions = shift_mentions_for_trimmed_start(&text, mentions);
    let clean_text_styles = shift_text_styles_for_trimmed_text(&text, trimmed, text_styles);
    let clean_urgency = urgency.filter(|u| matches!(u, 1 | 2)).unwrap_or(0);
    let (kind, thread_ttl_ms) = {
        let store = state.store.lock().await;
        if let Some(epoch) = expected_epoch {
            ensure_not_passcode_locked(&state.passcode_locked)?;
            if state.account.current_epoch() != epoch
                || !store.get_thread_by_id(&thread_id).ok().flatten().as_ref().is_some_and(crate::parallel::visible)
            {
                return Err("THREAD_UNAVAILABLE".into());
            }
        }
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&thread_id).unwrap_or(0);
        (kind, ttl)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };

    if let Some(epoch) = expected_epoch {
        ensure_not_passcode_locked(&state.passcode_locked)?;
        crate::parallel::check_headless_unlocked(&app)?;
        if auth_epoch != epoch || !sess_snapshot.is_authenticated() {
            return Err("PROFILE_CHANGED".into());
        }
    }
    let msg = if sess_snapshot.is_authenticated() {
        match crate::delivery::send_text(
            &sess_snapshot,
            &thread_id,
            kind,
            trimmed,
            crate::delivery::TextOptions {
                mentions: &shifted_mentions,
                urgency: clean_urgency,
                styles: clean_text_styles.as_deref(),
                thread_ttl_ms,
            },
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                if let Some(code) = expired_code(&e) {
                    let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                    clear_expired_session(&app, &state.session, Some(&state.ws_task), &state.paths, Some(auth_epoch), reason.clone(), true).await;
                    return Err(reason);
                }
                return Err(format!("Gửi tin nhắn thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: trimmed.to_string(),
            msg_type: "chat.text".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            mentions: shifted_mentions
                .iter()
                .map(|m| zalo_core::chat::MessageMention {
                    uid: m.uid.clone(),
                    pos: m.pos,
                    len: m.len,
                    kind: i32::from(m.mention_type),
                })
                .collect(),
            urgency: clean_urgency,
            text_styles: clean_text_styles,
            ttl_ms: thread_ttl_ms,
            ..Default::default()
        }
    };

    persist_at_epoch(&app, &state, msg, expected_epoch).await
}

pub(crate) fn resolve_quote_send_meta(
    quoted: &MessageDto,
    quoted_msg_type: Option<&str>,
    quoted_attach_json: Option<&str>,
) -> (Option<String>, Option<String>) {
    let stored_mt = quoted.msg_type.trim();
    let param_mt = quoted_msg_type.map(str::trim).filter(|s| !s.is_empty());
    let effective_mt = if !stored_mt.is_empty() && !stored_mt.eq_ignore_ascii_case("chat.text") {
        Some(stored_mt.to_string())
    } else {
        param_mt
            .map(str::to_string)
            .or_else(|| (!stored_mt.is_empty()).then(|| stored_mt.to_string()))
    };
    let effective_attach = quoted_attach_json
        .map(str::trim)
        .filter(|s| {
            !s.is_empty()
                && serde_json::from_str::<serde_json::Value>(s).is_ok_and(|v| v.is_object())
        })
        .map(str::to_string);
    (effective_mt, effective_attach)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_quote(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
    quoted_msg_id: String,
    mentions: Option<Vec<messaging::OutgoingMention>>,
    quoted_msg_type: Option<String>,
    quoted_attach_json: Option<String>,
    urgency: Option<u8>,
    text_styles: Option<Vec<TextStyleSpanDto>>,
) -> Result<MessageDto, String> {
    send_quote_at_epoch(
        app,
        state,
        thread_id,
        text,
        quoted_msg_id,
        mentions,
        quoted_msg_type,
        quoted_attach_json,
        urgency,
        text_styles,
        None,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn send_quote_at_epoch(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
    quoted_msg_id: String,
    mentions: Option<Vec<messaging::OutgoingMention>>,
    quoted_msg_type: Option<String>,
    quoted_attach_json: Option<String>,
    urgency: Option<u8>,
    text_styles: Option<Vec<TextStyleSpanDto>>,
    expected_epoch: Option<u64>,
) -> Result<MessageDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Tin nhắn không được để trống".into());
    }
    let shifted_mentions = shift_mentions_for_trimmed_start(&text, mentions);
    let clean_text_styles = shift_text_styles_for_trimmed_text(&text, trimmed, text_styles);
    let clean_urgency = urgency.filter(|u| matches!(u, 1 | 2)).unwrap_or(0);
    let (kind, thread_ttl_ms, quoted) = {
        let store = state.store.lock().await;
        if let Some(epoch) = expected_epoch {
            ensure_not_passcode_locked(&state.passcode_locked)?;
            crate::parallel::check_headless_unlocked(&app)?;
            if state.account.current_epoch() != epoch
                || !store
                    .get_thread_by_id(&thread_id)
                    .ok()
                    .flatten()
                    .as_ref()
                    .is_some_and(crate::parallel::visible)
            {
                return Err("THREAD_UNAVAILABLE".into());
            }
        }
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&thread_id).unwrap_or(0);
        let quoted = store
            .get_message_by_ids(&thread_id, &quoted_msg_id, None)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn gốc để trích dẫn".to_string())?;
        (kind, ttl, quoted)
    };
    let (effective_msg_type, effective_attach_json) = resolve_quote_send_meta(
        &quoted,
        quoted_msg_type.as_deref(),
        quoted_attach_json.as_deref(),
    );
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if let Some(epoch) = expected_epoch {
        ensure_not_passcode_locked(&state.passcode_locked)?;
        crate::parallel::check_headless_unlocked(&app)?;
        if auth_epoch != epoch || !sess_snapshot.is_authenticated() {
            return Err("PROFILE_CHANGED".into());
        }
    }

    let msg = if sess_snapshot.is_authenticated() {
        match messaging::send_quote_with_styles_and_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            trimmed,
            &quoted,
            &shifted_mentions,
            effective_msg_type.as_deref(),
            effective_attach_json.as_deref(),
            clean_urgency,
            clean_text_styles.as_deref(),
            thread_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                if let Some(code) = expired_code(&e) {
                    let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                    clear_expired_session(&app, &state.session, Some(&state.ws_task), &state.paths, Some(auth_epoch), reason.clone(), true).await;
                    return Err(reason);
                }
                return Err(format!("Gửi trích dẫn thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: trimmed.to_string(),
            msg_type: "chat.text".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: Some(zalo_core::chat::parser::build_quote_ref_from_message(&quoted)),
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            mentions: shifted_mentions
                .iter()
                .map(|m| zalo_core::chat::MessageMention {
                    uid: m.uid.clone(),
                    pos: m.pos,
                    len: m.len,
                    kind: i32::from(m.mention_type),
                })
                .collect(),
            urgency: clean_urgency,
            text_styles: clean_text_styles,
            ttl_ms: thread_ttl_ms,
            ..Default::default()
        }
    };

    persist_at_epoch(&app, &state, msg, expected_epoch).await
}

static FORWARD_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

pub(crate) fn effective_forward_attachment_name<'a>(
    src_attachment_name: Option<&'a str>,
    source_media_rec: Option<&'a MessageMediaRecord>,
) -> Option<&'a str> {
    src_attachment_name
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            source_media_rec
                .and_then(|r| r.original_name.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        .or_else(|| {
            source_media_rec
                .and_then(|r| r.sha256.as_deref())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|_| "attachment.bin")
        })
}

pub(crate) async fn resolve_local_vault_media_by_msg(
    vault: &Arc<MediaVault>,
    store: &Arc<Mutex<MessageStore>>,
    msg_ref: Option<(&str, &str)>,
) -> Option<MediaObjectRecord> {
    let (tid, mid) = msg_ref?;
    let sha = {
        let guard = store.lock().await;
        guard
            .lookup_media_by_msg(tid, mid, "primary")
            .ok()
            .flatten()
            .map(|obj| obj.sha256)
    }?;
    try_rehydrate_local_hit(vault, store, &sha).await
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_forward(
    app: AppHandle,
    state: State<'_, AppState>,
    source_thread_id: String,
    source_msg_id: String,
    target_thread_id: String,
    fallback_text: Option<String>,
    fallback_msg_type: Option<String>,
    fallback_attachment_url: Option<String>,
    fallback_attachment_name: Option<String>,
) -> Result<MessageDto, String> {
    let target_tid = target_thread_id.trim().to_string();
    if target_tid.is_empty() {
        return Err("Mã hội thoại đích không được để trống".into());
    }
    let src_tid = source_thread_id.trim();
    let src_mid = source_msg_id.trim();

    let (stored_src, target_kind, target_ttl_ms, source_media_rec) = {
        let store = state.store.lock().await;
        let src = if !src_tid.is_empty() && !src_mid.is_empty() {
            store.get_message(src_tid, src_mid).ok().flatten()
        } else {
            None
        };
        let kind = store
            .get_thread_kind(&target_tid)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let ttl = store.get_thread_ttl(&target_tid).unwrap_or(0);
        let mm = if !src_tid.is_empty() && !src_mid.is_empty() {
            store
                .get_message_media_record(src_tid, src_mid, "primary")
                .ok()
                .flatten()
        } else {
            None
        };
        (src, kind, ttl, mm)
    };

    let clean_fb_text = fallback_text
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_fb_type = fallback_msg_type
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_fb_url = fallback_attachment_url
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let clean_fb_name = fallback_attachment_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let src = match stored_src {
        Some(mut m) => {
            if m.text.trim().is_empty() {
                if let Some(ft) = clean_fb_text {
                    m.text = ft;
                }
            }
            if m.msg_type.trim().is_empty() {
                if let Some(fmt) = clean_fb_type {
                    m.msg_type = fmt;
                }
            }
            if m.attachment_url
                .as_deref()
                .map(str::trim)
                .is_none_or(str::is_empty)
            {
                m.attachment_url = clean_fb_url;
            }
            if m.attachment_name
                .as_deref()
                .map(str::trim)
                .is_none_or(str::is_empty)
            {
                m.attachment_name = clean_fb_name;
            }
            m
        }
        None => MessageDto {
            msg_id: src_mid.to_string(),
            cli_msg_id: None,
            thread_id: src_tid.to_string(),
            sender_id: String::new(),
            sender_name: String::new(),
            text: clean_fb_text.unwrap_or_default(),
            msg_type: clean_fb_type.unwrap_or_else(|| "chat.text".to_string()),
            ts: 0,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: clean_fb_url,
            attachment_name: clean_fb_name,
            ..Default::default()
        },
    };

    if src.is_recalled {
        return Err("Không thể chuyển tiếp tin nhắn đã thu hồi".into());
    }

    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };

    if sess_snapshot.is_authenticated()
        && messaging::build_native_forward_msg_type_and_info(&src).is_some()
    {
        match messaging::forward_message_native_with_ttl(
            &sess_snapshot,
            &target_tid,
            target_kind,
            &src,
            target_ttl_ms,
        )
        .await
        {
            Ok(forwarded) => {
                let saved = persist_and_emit_sent_message(&app, &state, forwarded).await?;
                let _ = app.emit("core://threads-updated", ());
                return Ok(saved);
            }
            Err(e) => {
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
                eprintln!(
                    "[teza][forward] native server forward fell back to re-upload (msg_type={}, target={target_tid}): {e}",
                    src.msg_type
                );
            }
        }
    }

    let mt_lower = src.msg_type.trim().to_ascii_lowercase();
    let is_sticker = matches!(
        mt_lower.as_str(),
        "chat.sticker" | "sticker" | "4" | "13" | "35" | "36"
    ) || mt_lower.contains("sticker");

    if is_sticker {
        if let Some((cate_id, sticker_id, sticker_type)) =
            messaging::parse_sticker_ids_and_type_from_message(
                src.attachment_name.as_deref(),
                src.attachment_url.as_deref(),
            )
        {
            let cid = u64::try_from(cate_id).unwrap_or(0);
            let sid = u64::try_from(sticker_id).unwrap_or(0);
            let stype = u64::try_from(sticker_type).unwrap_or(1).max(1);
            if sid > 0 {
                let msg = if sess_snapshot.is_authenticated() {
                    match messaging::send_sticker_with_ttl(
                        &sess_snapshot,
                        &target_tid,
                        target_kind,
                        sid,
                        cid,
                        stype,
                        target_ttl_ms,
                    )
                    .await
                    {
                        Ok(m) => m,
                        Err(e) => {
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
                            return Err(format!("Chuyển tiếp nhãn dán thất bại: {e}"));
                        }
                    }
                } else {
                    let now_ms = chrono_now_ms();
                    MessageDto {
                        msg_id: format!("local-{now_ms}"),
                        cli_msg_id: None,
                        thread_id: target_tid.clone(),
                        sender_id: "me".into(),
                        sender_name: "Bạn".into(),
                        text: "[Nhãn dán]".into(),
                        msg_type: "chat.sticker".into(),
                        ts: now_ms,
                        is_outgoing: true,
                        is_recalled: false,
                        is_pinned: false,
                        quote: None,
                        reactions: Vec::new(),
                        attachment_url: sticker_image_url(sid, cid)
                            .or_else(|| src.attachment_url.clone()),
                        attachment_name: Some(format!("sticker_{cid}_{sid}.png")),
                        ..Default::default()
                    }
                };
                return persist_and_emit_sent_message(&app, &state, msg).await;
            }
        }
        return Err("Không xác định được mã nhãn dán để chuyển tiếp".into());
    }

    let forward_att_name_for_check =
        effective_forward_attachment_name(src.attachment_name.as_deref(), source_media_rec.as_ref());
    if messaging::is_forwardable_media_message(
        &src.msg_type,
        src.attachment_url.as_deref(),
        forward_att_name_for_check,
    ) {
        let real_caption = messaging::extract_forward_caption(
            &src.msg_type,
            &src.text,
            src.attachment_name.as_deref(),
        );

        if !sess_snapshot.is_authenticated() {
            let file_name = forward_att_name_for_check.unwrap_or("attachment.bin");
            let mut demo = local_demo_attachment_message(&target_tid, file_name, &real_caption);
            if !src.msg_type.trim().is_empty() {
                demo.msg_type = src.msg_type.clone();
            }
            demo.attachment_url = src.attachment_url.clone();
            demo.attachment_name = src
                .attachment_name
                .clone()
                .or_else(|| Some(file_name.to_string()));
            return persist_and_emit_sent_message(&app, &state, demo).await;
        }

        let raw_url_opt = src
            .attachment_url
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        if raw_url_opt.is_none() && source_media_rec.is_none() {
            return Err("Không tìm thấy tệp phương tiện gốc để chuyển tiếp".into());
        }

        let (effective_url, unwrapped_tid, unwrapped_mid) = match raw_url_opt {
            Some(raw_url) => unwrap_teza_media_url(raw_url)?,
            None => (String::new(), None, None),
        };
        let msg_ref_owned = if !src_tid.is_empty() && !src_mid.is_empty() {
            Some((src_tid.to_string(), src_mid.to_string()))
        } else {
            match (unwrapped_tid, unwrapped_mid) {
                (Some(t), Some(m)) => Some((t, m)),
                _ => None,
            }
        };

        let raw_att_name = forward_att_name_for_check.unwrap_or("");
        let kind_hint = {
            let from_att = infer_media_kind_for_attachment(raw_att_name, &src.msg_type);
            if from_att != "file" || effective_url.is_empty() {
                from_att
            } else {
                infer_media_kind_for_download(raw_att_name, &effective_url)
            }
        };

        let vault = state.media_vault.read().await.clone();
        let msg_ref_borrowed = msg_ref_owned
            .as_ref()
            .map(|(tid, mid)| (tid.as_str(), mid.as_str()));
        let obj = if let Some(local_obj) =
            resolve_local_vault_media_by_msg(&vault, &state.store, msg_ref_borrowed).await
        {
            local_obj
        } else if effective_url.is_empty() {
            let candidate =
                lookup_cloud_candidate(&state.store, "", kind_hint, msg_ref_borrowed).await;
            let relay_enabled = state.relay_cfg.lock().await.enabled;
            if let Some(cand) = candidate {
                if !relay_enabled && state.gdrive.is_connected_and_unlocked().await {
                    rehydrate_cloud_object(
                        Some(&app),
                        &vault,
                        &state.store,
                        &state.gdrive,
                        &state.relay_cfg,
                        &cand,
                        "",
                        kind_hint,
                        msg_ref_borrowed,
                    )
                    .await
                    .map_err(|e| {
                        format!("Không tải được phương tiện từ kho đám mây để chuyển tiếp: {e}")
                    })?
                } else {
                    return Err("Không tìm thấy tệp phương tiện gốc để chuyển tiếp".into());
                }
            } else {
                return Err("Không tìm thấy tệp phương tiện gốc để chuyển tiếp".into());
            }
        } else {
            resolve_media_with_tier2_gdrive(
                Some(&app),
                &vault,
                &sess_snapshot,
                &state.store,
                &state.gdrive,
                &state.relay_cfg,
                &effective_url,
                kind_hint,
                msg_ref_borrowed,
                |_, _| {},
            )
            .await
            .map_err(|e| format!("Không tải được phương tiện để chuyển tiếp: {e}"))?
        };
        messaging::validate_attachment_size(obj.size_bytes).map_err(|e| e.to_string())?;

        let cd_name = if let Some(name) = source_media_rec
            .as_ref()
            .and_then(|r| r.original_name.clone())
            .filter(|s| !s.trim().is_empty())
        {
            Some(name)
        } else {
            let store = state.store.lock().await;
            let from_msg = msg_ref_owned.as_ref().and_then(|(tid, mid)| {
                store
                    .get_message_media_record(tid, mid, "primary")
                    .ok()
                    .flatten()
                    .and_then(|rec| rec.original_name)
                    .filter(|s| !s.trim().is_empty())
            });
            from_msg.or_else(|| {
                if effective_url.is_empty() {
                    return None;
                }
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
            })
        };

        let effective_mime = if zalo_core::media_vault::is_generic_mime(&obj.mime) {
            vault
                .sniff_cached_mime(&obj)
                .await
                .map(str::to_string)
                .unwrap_or_else(|| obj.mime.clone())
        } else {
            obj.mime.clone()
        };
        let probe_bytes = read_vault_probe_bytes(&vault, &obj).await;
        let suggested_name = src
            .attachment_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(match kind_hint {
                "image" => "image",
                "video" => "video",
                "audio" => "voice",
                _ => "attachment",
            });
        let (mut resolved_name, _resolved_ext) = file_dialog::resolve_download_filename_and_ext(
            suggested_name,
            cd_name.as_deref(),
            &effective_url,
            &effective_url,
            &effective_mime,
            &probe_bytes,
        );

        let tmp_dir = state.paths.root.join("tmp_forward");
        zalo_core::data_dir::ensure_private_dir(&tmp_dir)
            .map_err(|e| format!("Không tạo được thư mục tạm chuyển tiếp: {e}"))?;
        let seq = FORWARD_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let tmp_path = tmp_dir.join(format!(
            "fwd-{}-{}-{seq}.bin",
            std::process::id(),
            chrono_now_ms()
        ));
        let tmp_guard = TempFileGuard::new(tmp_path);

        if effective_mime.eq_ignore_ascii_case("image/jxl")
            && obj.size_bytes > 0
            && obj.size_bytes <= 64 * 1024 * 1024
        {
            let raw_jxl = vault
                .read_range(&obj, 0, obj.size_bytes - 1)
                .await
                .map_err(|e| format!("Không đọc được ảnh JXL từ kho cục bộ: {e}"))?;
            let (out_bytes, out_mime) = tokio::task::spawn_blocking(move || {
                zalo_core::sync2_media::transcode_jxl_bytes_to_webview_image(&raw_jxl)
            })
            .await
            .map_err(|e| format!("Tác vụ chuyển đổi ảnh JXL bị hủy: {e}"))?
            .map_err(|e| format!("Không chuyển đổi được ảnh JXL để chuyển tiếp: {e}"))?;
            tokio::fs::write(tmp_guard.path(), &out_bytes)
                .await
                .map_err(|e| format!("Không ghi được ảnh tạm chuyển tiếp: {e}"))?;
            if let Some(clean_name) =
                zalo_core::sync2_media::rewrite_jxl_display_name(Some(&resolved_name), out_mime)
            {
                resolved_name = clean_name;
            }
        } else {
            vault
                .export_to_path(&obj, tmp_guard.path())
                .await
                .map_err(|e| format!("Không xuất được phương tiện từ kho cục bộ: {e}"))?;
        }

        let is_photo_or_gif = matches!(
            mt_lower.as_str(),
            "chat.photo" | "photo" | "2" | "chat.gif" | "gif"
        );
        let force_image = if is_photo_or_gif && messaging::is_image_extension(&resolved_name) {
            Some(true)
        } else {
            None
        };

        let msg = match messaging::send_attachment_file_named_with_options_and_ttl(
            &sess_snapshot,
            &target_tid,
            target_kind,
            tmp_guard.path(),
            &resolved_name,
            &real_caption,
            force_image,
            messaging::AttachmentSendOptions::default(),
            target_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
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
                return Err(format!("Chuyển tiếp tệp thất bại: {e}"));
            }
        };

        let _ = tokio::fs::remove_file(tmp_guard.path()).await;
        drop(tmp_guard);

        let saved = persist_and_emit_sent_message(&app, &state, msg).await?;
        {
            let store = state.store.lock().await;
            let url_hash = saved
                .attachment_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(MediaVault::sha256_url)
                .unwrap_or_default();
            let _ = store.link_message_media(&MessageMediaRecord {
                thread_id: saved.thread_id.clone(),
                msg_id: saved.msg_id.clone(),
                variant: "primary".to_string(),
                url_hash,
                sha256: Some(obj.sha256.clone()),
                original_name: Some(resolved_name),
                saved_user_path: None,
                cdn_status: MEDIA_CDN_STATUS_OK,
                updated_ts: chrono_now_ms(),
            });
        }
        if obj.cloud_file_id.is_none() {
            state.gdrive.notify_sync();
        }
        super::media::dispatch_file_companion_caption(
            &app,
            &state,
            &sess_snapshot,
            &target_tid,
            target_kind,
            &saved.msg_type,
            &real_caption,
        )
        .await?;
        return Ok(saved);
    }

    let recovered_link_fallback = {
        let trimmed = src.text.trim();
        let is_placeholder = trimmed.is_empty()
            || matches!(trimmed, "[Liên kết]" | "[Danh thiếp]" | "[Thiệp chúc]");
        if is_placeholder {
            let from_name = src
                .attachment_name
                .as_deref()
                .map(str::trim)
                .filter(|s| s.starts_with("http://") || s.starts_with("https://"))
                .map(str::to_string);
            let from_non_cdn_url = src
                .attachment_url
                .as_deref()
                .map(str::trim)
                .filter(|s| {
                    (s.starts_with("http://") || s.starts_with("https://"))
                        && zalo_core::session::normalize_allowed_media_url(s).is_err()
                })
                .map(str::to_string);
            from_name.or(from_non_cdn_url)
        } else {
            None
        }
    };
    let forward_text = recovered_link_fallback
        .as_deref()
        .unwrap_or_else(|| src.text.trim());
    if forward_text.is_empty() {
        return Err("Tin nhắn không có nội dung để chuyển tiếp".into());
    }

    let msg = if sess_snapshot.is_authenticated() {
        match crate::delivery::send_text(
            &sess_snapshot,
            &target_tid,
            target_kind,
            forward_text,
            crate::delivery::TextOptions {
                mentions: &[],
                urgency: 0,
                styles: None,
                thread_ttl_ms: target_ttl_ms,
            },
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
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
                return Err(format!("Chuyển tiếp tin nhắn thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: target_tid,
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: forward_text.to_string(),
            msg_type: "chat.text".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }
    };

    persist_and_emit_sent_message(&app, &state, msg).await
}

#[tauri::command]
pub(crate) async fn message_react(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    emoji: String,
) -> Result<MessageDto, String> {
    react_at_epoch(app, state, thread_id, msg_id, emoji, None).await
}

pub(crate) async fn react_at_epoch(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    emoji: String,
    expected_epoch: Option<u64>,
) -> Result<MessageDto, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let canonical_emoji = zalo_core::chat::parser::canonicalize_reaction_emoji(&emoji)
        .unwrap_or_else(|| emoji.trim().to_string());
    if canonical_emoji.is_empty() {
        return Err("Biểu tượng cảm xúc không hợp lệ".to_string());
    }
    let (kind, msg) = {
        let store = state.store.lock().await;
        if let Some(epoch) = expected_epoch {
            ensure_not_passcode_locked(&state.passcode_locked)?;
            crate::parallel::check_headless_unlocked(&app)?;
            if state.account.current_epoch() != epoch
                || !store
                    .get_thread_by_id(&thread_id)
                    .ok()
                    .flatten()
                    .as_ref()
                    .is_some_and(crate::parallel::visible)
            {
                return Err("THREAD_UNAVAILABLE".into());
            }
        }
        let msg = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn".to_string())?;
        let kind = store
            .get_thread_kind(&msg.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        (kind, msg)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if let Some(epoch) = expected_epoch {
        ensure_not_passcode_locked(&state.passcode_locked)?;
        crate::parallel::check_headless_unlocked(&app)?;
        if auth_epoch != epoch || !sess_snapshot.is_authenticated() {
            return Err("PROFILE_CHANGED".into());
        }
    }
    let remove = msg.reactions.iter().any(|r| {
        r.me && (r.emoji == canonical_emoji
            || zalo_core::chat::parser::canonicalize_reaction_emoji(&r.emoji).as_deref()
                == Some(canonical_emoji.as_str()))
    });
    if sess_snapshot.is_authenticated() {
        let client_id = messaging::next_reaction_client_id();
        let client_id_str = client_id.to_string();
        state.record_own_reaction_cli_id(&client_id_str);
        state.record_pending_own_reaction(&msg.thread_id, &msg.msg_id, &canonical_emoji, remove);
        if crate::diag::enabled() {
            crate::diag::log_line(
                "react-send",
                &format!(
                    "cmd=message_react msg_id={} cli_msg_id={:?} client_id={} emoji={} remove={}",
                    msg.msg_id, msg.cli_msg_id, client_id, canonical_emoji, remove
                ),
            );
        }
        match messaging::send_reaction_using_client_id(
            &sess_snapshot,
            &msg.thread_id,
            kind,
            &msg,
            &canonical_emoji,
            remove,
            client_id,
        )
        .await
        {
            Ok(_) => {}
            Err(e) => {
                state.forget_own_reaction_cli_id(&client_id_str);
                state.forget_pending_own_reaction(&msg.thread_id, &msg.msg_id, &canonical_emoji, remove);
                if let Some(code) = expired_code(&e) {
                    let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                    clear_expired_session(&app, &state.session, Some(&state.ws_task), &state.paths, Some(auth_epoch), reason.clone(), true).await;
                    return Err(reason);
                }
                return Err(format!("Thả cảm xúc thất bại: {e}"));
            }
        }
    }
    let mut store = state.store.lock().await;
    if expected_epoch.is_some_and(|epoch| epoch != state.account.current_epoch()) {
        return Err("PROFILE_CHANGED".into());
    }
    let updated = if remove {
        store.remove_own_reactions(&msg.thread_id, &msg.msg_id)
    } else {
        store.apply_reaction_event(
            &msg.thread_id,
            &msg.msg_id,
            msg.cli_msg_id.as_deref(),
            None,
            Some(&canonical_emoji),
            true,
            false,
        )
    }
    .map_err(|e| e.to_string())?
    .ok_or_else(|| "Không cập nhật được cảm xúc".to_string())?;
    drop(store);
    state.gdrive.notify_sync();
    let _ = app.emit("core://message-updated", &updated);
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn message_recall(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<MessageDto, String> {
    let (kind, msg) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let msg = store
            .get_message(&thread_id, &msg_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn".to_string())?;
        (kind, msg)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if sess_snapshot.is_authenticated() {
        let max_undo_secs = sess_snapshot.sharefile_limits().effective_time_undomsg_secs();
        if msg.ts > 0 && max_undo_secs > 0 {
            let age_secs = (zalo_core::session::server_now_ms() - msg.ts).max(0) as u64 / 1000;
            if age_secs > max_undo_secs {
                let hours = (max_undo_secs / 3600).max(1);
                return Err(format!(
                    "Đã quá thời hạn thu hồi tin nhắn ({hours} giờ). Bạn chỉ có thể xóa ở phía mình."
                ));
            }
        }
        if let Err(e) = messaging::recall_message(&sess_snapshot, &thread_id, kind, &msg).await {
            if let Some(code) = expired_code(&e) {
                let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                clear_expired_session(&app, &state.session, Some(&state.ws_task), &state.paths, Some(auth_epoch), reason.clone(), true).await;
                return Err(reason);
            }
            return Err(format!("Thu hồi tin nhắn thất bại: {e}"));
        }
    }
    let (updated, orphaned_paths) = {
        let mut store = state.store.lock().await;
        let keep_rec = store.get_keep_recalled_messages();
        let orphans = if !keep_rec {
            store
                .cleanup_orphaned_media_for_msg(&thread_id, &msg_id)
                .unwrap_or_default()
        } else {
            Vec::new()
        };
        let updated = store
            .mark_recalled(&thread_id, &msg_id)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không cập nhật được trạng thái thu hồi".to_string())?;
        (updated, orphans)
    };
    if !orphaned_paths.is_empty() {
        let vault = state.media_vault.read().await.clone();
        vault.unlink_rel_paths(&orphaned_paths).await;
    }
    let _ = app.emit("core://message-updated", &updated);
    let _ = app.emit("core://threads-updated", ());
    state.gdrive.notify_sync();
    Ok(updated)
}

pub(crate) fn resolve_delete_owner_id(
    sender_id: Option<&str>,
    is_outgoing: bool,
    thread_id: &str,
    kind: ThreadKind,
    my_uid: &str,
) -> String {
    let clean_my = my_uid.trim();
    let clean_sender = sender_id
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0" && *s != "me");
    if is_outgoing {
        if !clean_my.is_empty() {
            return clean_my.to_string();
        }
        return clean_sender.unwrap_or("").to_string();
    }
    if let Some(s) = clean_sender {
        return s.to_string();
    }
    if kind != ThreadKind::Group {
        let clean_tid = thread_id.trim();
        if !clean_tid.is_empty() && clean_tid != "0" {
            return clean_tid.to_string();
        }
    }
    clean_my.to_string()
}

#[tauri::command]
pub(crate) async fn message_delete_local(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    only_me: Option<bool>,
) -> Result<(), String> {
    let (orphaned_paths, msg_meta, kind, updated_thread) = {
        let mut store = state.store.lock().await;
        let msg_meta = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .ok()
            .flatten();
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let orphans = store
            .cleanup_orphaned_media_for_msg(&thread_id, &msg_id)
            .unwrap_or_default();
        store
            .delete_message(&thread_id, &msg_id)
            .map_err(|e| e.to_string())?;
        let updated_thread = store.get_thread_by_id(&thread_id).ok().flatten();
        (orphans, msg_meta, kind, updated_thread)
    };
    if !orphaned_paths.is_empty() {
        let vault = state.media_vault.read().await.clone();
        vault.unlink_rel_paths(&orphaned_paths).await;
    }
    let _ = app.emit(
        "core://message-deleted",
        serde_json::json!({ "thread_id": thread_id, "msg_id": msg_id }),
    );
    if let Some(t) = updated_thread {
        emit_core_delta(
            &app,
            &state.account,
            vec![CoreDeltaOp::ThreadPatch {
                thread_id: t.id.clone(),
                patch: ThreadDeltaPatch {
                    last_preview: Some(t.last_preview),
                    last_ts: Some(t.last_ts),
                    unread_count: Some(t.unread_count),
                    ..Default::default()
                },
            }],
        );
    }
    let _ = app.emit("core://threads-updated", ());
    state.gdrive.notify_sync();

    if is_server_msg_id(&msg_id) {
        let tid = thread_id.clone();
        let mid = msg_id.clone();
        let cli_mid = msg_meta.as_ref().and_then(|m| m.cli_msg_id.clone());
        let meta_sender = msg_meta.as_ref().map(|m| m.sender_id.clone());
        let meta_outgoing = msg_meta.as_ref().is_some_and(|m| m.is_outgoing);
        let only_me_flag = only_me.unwrap_or(true);
        spawn_best_effort_thread_sync(app, &state, move |sess| async move {
            let owner_id = resolve_delete_owner_id(
                meta_sender.as_deref(),
                meta_outgoing,
                &tid,
                kind,
                &sess.profile.uid,
            );
            if let Err(e) = messaging::delete_message(
                &sess,
                &tid,
                kind,
                &mid,
                cli_mid.as_deref(),
                &owner_id,
                only_me_flag,
            )
            .await
            {
                if expired_code(&e).is_some() {
                    return Err(e);
                }
                eprintln!(
                    "[teza][delete] remote delete_message failed (thread={tid}, msg_id={mid}, only_me={only_me_flag}): {e}"
                );
            }
            Ok(())
        });
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn message_toggle_pin(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    pinned: bool,
) -> Result<MessageDto, String> {
    let (updated, kind) = {
        let store = state.store.lock().await;
        let kind = store
            .get_thread_kind(&thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        let updated = store
            .set_message_pinned(&thread_id, &msg_id, pinned)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn để ghim".to_string())?;
        (updated, kind)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        let ep = state.account.current_epoch();
        if sess.is_authenticated() {
            (Some(sess.clone_shallow()), ep)
        } else {
            (None, ep)
        }
    };
    if let Some(sess) = sess_snapshot {
        if let Err(e) = threads::sync_pin_message(&sess, &thread_id, kind, &updated, pinned).await {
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
                    reason,
                    true,
                )
                .await;
            } else {
                eprintln!("[teza][pin] sync_pin_message failed (pinned={pinned}): {e}");
            }
        }
    }
    let _ = app.emit("core://message-updated", &updated);
    state.gdrive.notify_sync();
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn messages_forward_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    source_thread_id: String,
    source_msg_id: String,
    target_thread_ids: Vec<String>,
) -> Result<Vec<MessageDto>, String> {
    let src_tid = source_thread_id.trim();
    let src_mid = source_msg_id.trim();
    if src_tid.is_empty() || src_mid.is_empty() || target_thread_ids.is_empty() {
        return Err("Thiếu thông tin chuyển tiếp".into());
    }
    let (src, targets) = {
        let store = state.store.lock().await;
        let src = store
            .get_message(src_tid, src_mid)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn gốc".to_string())?;
        let mut t = Vec::new();
        for tid in &target_thread_ids {
            let clean = tid.trim();
            if clean.is_empty() {
                continue;
            }
            let kind = store
                .get_thread_kind(clean)
                .ok()
                .flatten()
                .unwrap_or(ThreadKind::Direct);
            let ttl = store.get_thread_ttl(clean).unwrap_or(0);
            t.push((clean.to_string(), kind, ttl));
        }
        (src, t)
    };
    if src.is_recalled {
        return Err("Không thể chuyển tiếp tin nhắn đã thu hồi".into());
    }
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    let mut sent = Vec::new();
    let mut succeeded_tids: HashSet<String> = HashSet::new();
    let mut last_err: Option<String> = None;
    let can_native = messaging::build_multi_forward_msg_type_and_info(&src).is_some()
        || messaging::build_native_forward_msg_type_and_info(&src).is_some();
    if sess_snapshot.is_authenticated() && can_native {
        match messaging::mforward_message_native_with_ttls(&sess_snapshot, &targets, &src).await {
            Ok(batch_res) => {
                for (tid, item) in batch_res {
                    match item {
                        Ok(m) => {
                            match persist_and_emit_sent_message(&app, &state, m).await {
                                Ok(saved) => {
                                    succeeded_tids.insert(tid);
                                    sent.push(saved);
                                }
                                Err(e) => {
                                    last_err = Some(e);
                                }
                            }
                        }
                        Err(e) => {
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
                            last_err = Some(e.to_string());
                        }
                    }
                }
            }
            Err(e) => {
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
                last_err = Some(e.to_string());
            }
        }
    }
    for (tid, _, _) in targets {
        if succeeded_tids.contains(&tid) {
            continue;
        }
        match message_forward(
            app.clone(),
            state.clone(),
            src_tid.to_string(),
            src_mid.to_string(),
            tid.clone(),
            Some(src.text.clone()),
            Some(src.msg_type.clone()),
            src.attachment_url.clone(),
            src.attachment_name.clone(),
        )
        .await
        {
            Ok(m) => {
                succeeded_tids.insert(tid);
                sent.push(m);
            }
            Err(e) => {
                last_err = Some(e);
            }
        }
    }
    if sent.is_empty() {
        return Err(last_err.unwrap_or_else(|| "Chuyển tiếp tin nhắn thất bại".into()));
    }
    let _ = app.emit("core://threads-updated", ());
    Ok(sent)
}

#[tauri::command]
pub(crate) async fn contact_set_alias(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
    alias: String,
) -> Result<(), String> {
    let clean_uid = user_id.trim().to_string();
    if clean_uid.is_empty() {
        return Err("Mã người dùng không hợp lệ".into());
    }
    let clean_alias = alias.trim().to_string();
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if sess_snapshot.is_authenticated() {
        let res = if clean_alias.is_empty() {
            threads::remove_alias(&sess_snapshot, &clean_uid).await
        } else {
            threads::update_alias(&sess_snapshot, &clean_uid, &clean_alias).await
        };
        if let Err(e) = res {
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
            return Err(format!("Cập nhật tên gợi nhớ thất bại: {e}"));
        }
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
    }
    let updated_thread = {
        let store = state.store.lock().await;
        match store.set_thread_alias(&clean_uid, &clean_alias).ok().flatten() {
            Some(row) => Some(row),
            None if !clean_alias.is_empty() => {
                let _ = store.ensure_direct_thread(&clean_uid, "", "");
                store.set_thread_alias(&clean_uid, &clean_alias).ok().flatten()
            }
            None => None,
        }
    };
    if let Some(mut updated) = updated_thread {
        if clean_alias.is_empty() && updated.original_name.trim().is_empty() {
            let mut restored_name: Option<String> = None;
            if sess_snapshot.is_authenticated() {
                if let Ok(profile) =
                    threads::fetch_user_profile(&sess_snapshot, &clean_uid, &HashMap::new()).await
                {
                    let candidate = if !profile.display_name.trim().is_empty() {
                        profile.display_name.trim().to_string()
                    } else {
                        profile.zalo_name.trim().to_string()
                    };
                    if !candidate.is_empty() && candidate != clean_uid {
                        restored_name = Some(candidate);
                    }
                }
            }
            if restored_name.is_none() {
                let store = state.store.lock().await;
                if let Ok(recent_msgs) = store.load_messages(&clean_uid, None, 30) {
                    restored_name = recent_msgs
                        .into_iter()
                        .rev()
                        .find(|m| {
                            !m.is_outgoing
                                && !m.sender_name.trim().is_empty()
                                && m.sender_name.trim() != clean_uid
                        })
                        .map(|m| m.sender_name.trim().to_string());
                }
            }
            if let Some(orig_name) = restored_name {
                let store = state.store.lock().await;
                let _ = store.upsert_thread_profile_meta(&clean_uid, &orig_name, "");
                if let Ok(Some(refreshed)) = store.get_thread_by_id(&clean_uid) {
                    updated = refreshed;
                }
            }
        }
        emit_core_delta(
            &app,
            &state.account,
            vec![CoreDeltaOp::ThreadPatch {
                thread_id: clean_uid,
                patch: ThreadDeltaPatch {
                    title: Some(updated.title),
                    original_name: Some(updated.original_name),
                    alias: Some(updated.alias),
                    ..Default::default()
                },
            }],
        );
    } else {
        let _ = app.emit("core://threads-updated", ());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn link_parse(
    state: State<'_, AppState>,
    url: String,
) -> Result<zalo_core::chat::LinkPreviewDto, String> {
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    messaging::parse_link(&sess_snapshot, &url)
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_link(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    text: String,
    preview: zalo_core::chat::LinkPreviewDto,
    mentions: Option<Vec<messaging::OutgoingMention>>,
    urgency: Option<u8>,
    text_styles: Option<Vec<zalo_core::chat::TextStyleSpanDto>>,
) -> Result<MessageDto, String> {
    let trimmed = text.trim();
    let shifted_mentions = shift_mentions_for_trimmed_start(&text, mentions);
    let shifted_styles = shift_text_styles_for_trimmed_text(&text, trimmed, text_styles);
    let clean_urgency = urgency.filter(|u| matches!(u, 1 | 2)).unwrap_or(0);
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
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    let msg = if sess_snapshot.is_authenticated() {
        match messaging::send_link_message_with_styles_and_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            trimmed,
            &preview,
            &shifted_mentions,
            clean_urgency,
            shifted_styles.as_deref(),
            thread_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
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
                return Err(format!("Gửi liên kết thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        let demo_text = if trimmed.is_empty() {
            preview.href.clone()
        } else {
            trimmed.to_string()
        };
        let demo_styles = if trimmed.is_empty() {
            None
        } else {
            shifted_styles
        };
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: demo_text,
            msg_type: "chat.link".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some(preview.href.clone()),
            attachment_name: Some(preview.title.clone()),
            urgency: clean_urgency,
            thumb_url: (!preview.thumb.trim().is_empty()).then(|| preview.thumb.clone()),
            text_styles: demo_styles,
            ..Default::default()
        }
    };
    persist_and_emit_sent_message(&app, &state, msg).await
}

#[tauri::command]
pub(crate) async fn typing_send(
    state: State<'_, AppState>,
    thread_id: String,
) -> Result<(), String> {
    let tid = thread_id.trim().to_string();
    if tid.is_empty() {
        return Ok(());
    }
    let kind = {
        let store = state.store.lock().await;
        store
            .get_thread_kind(&tid)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if sess_snapshot.is_authenticated() {
        let _ = messaging::send_typing(&sess_snapshot, &tid, kind).await;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn message_tap_reaction(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
    emoji: String,
) -> Result<MessageDto, String> {
    let canonical_emoji = zalo_core::chat::parser::canonicalize_reaction_emoji(&emoji)
        .unwrap_or_else(|| emoji.trim().to_string());
    if canonical_emoji.is_empty() {
        return Err("Biểu tượng cảm xúc không hợp lệ".to_string());
    }
    let (kind, msg) = {
        let store = state.store.lock().await;
        let msg = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn".to_string())?;
        let kind = store
            .get_thread_kind(&msg.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        (kind, msg)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if sess_snapshot.is_authenticated() {
        let client_id = messaging::next_reaction_client_id();
        let client_id_str = client_id.to_string();
        state.record_own_reaction_cli_id(&client_id_str);
        state.record_pending_own_reaction(&msg.thread_id, &msg.msg_id, &canonical_emoji, false);
        if crate::diag::enabled() {
            crate::diag::log_line(
                "react-send",
                &format!(
                    "cmd=message_tap_reaction msg_id={} cli_msg_id={:?} client_id={} emoji={} remove=false",
                    msg.msg_id, msg.cli_msg_id, client_id, canonical_emoji
                ),
            );
        }
        match messaging::send_reaction_using_client_id(
            &sess_snapshot,
            &msg.thread_id,
            kind,
            &msg,
            &canonical_emoji,
            false,
            client_id,
        )
        .await
        {
            Ok(_) => {}
            Err(e) => {
                state.forget_own_reaction_cli_id(&client_id_str);
                state.forget_pending_own_reaction(&msg.thread_id, &msg.msg_id, &canonical_emoji, false);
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
                return Err(format!("Thả cảm xúc thất bại: {e}"));
            }
        }
    }
    let mut store = state.store.lock().await;
    let updated = store
        .tap_reaction(&msg.thread_id, &msg.msg_id, &canonical_emoji)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Không cập nhật được cảm xúc".to_string())?;
    drop(store);
    state.gdrive.notify_sync();
    let _ = app.emit("core://message-updated", &updated);
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn message_remove_reactions(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    msg_id: String,
) -> Result<MessageDto, String> {
    let (kind, msg) = {
        let store = state.store.lock().await;
        let msg = store
            .get_message_by_ids(&thread_id, &msg_id, None)
            .map_err(|e| e.to_string())?
            .ok_or_else(|| "Không tìm thấy tin nhắn".to_string())?;
        let kind = store
            .get_thread_kind(&msg.thread_id)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct);
        (kind, msg)
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };
    if sess_snapshot.is_authenticated() {
        let client_id = messaging::next_reaction_client_id();
        let client_id_str = client_id.to_string();
        state.record_own_reaction_cli_id(&client_id_str);
        state.record_pending_own_reaction(&msg.thread_id, &msg.msg_id, "", true);
        if crate::diag::enabled() {
            crate::diag::log_line(
                "react-send",
                &format!(
                    "cmd=message_remove_reactions msg_id={} cli_msg_id={:?} client_id={} remove=true",
                    msg.msg_id, msg.cli_msg_id, client_id
                ),
            );
        }
        match messaging::send_reaction_using_client_id(
            &sess_snapshot,
            &msg.thread_id,
            kind,
            &msg,
            "",
            true,
            client_id,
        )
        .await
        {
            Ok(_) => {}
            Err(e) => {
                state.forget_own_reaction_cli_id(&client_id_str);
                state.forget_pending_own_reaction(&msg.thread_id, &msg.msg_id, "", true);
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
                return Err(format!("Bỏ cảm xúc thất bại: {e}"));
            }
        }
    }
    let mut store = state.store.lock().await;
    let updated = store
        .remove_own_reactions(&msg.thread_id, &msg.msg_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Không cập nhật được cảm xúc".to_string())?;
    drop(store);
    state.gdrive.notify_sync();
    let _ = app.emit("core://message-updated", &updated);
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn messages_search_thread(
    state: State<'_, AppState>,
    thread_id: String,
    query: String,
    sender_id: Option<String>,
    from_ts: Option<i64>,
    to_ts: Option<i64>,
    min_urgency: Option<u8>,
    limit: Option<usize>,
) -> Result<Vec<zalo_core::store::ThreadSearchHit>, String> {
    let reader = state.store_reader.read().await.clone();
    let lim = limit.unwrap_or(80).clamp(1, 300);
    tokio::task::spawn_blocking(move || {
        reader
            .search_thread_hits(
                &thread_id,
                &query,
                sender_id.as_deref(),
                from_ts,
                to_ts,
                min_urgency,
                lim,
            )
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn local_messages_to_media_store_items(
    thread_id: &str,
    mt: &str,
    msgs: Vec<MessageDto>,
) -> Vec<zalo_core::chat::MediaStoreItemDto> {
    msgs.into_iter()
        .filter_map(|msg| {
            let src_url = msg
                .attachment_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| {
                    if mt == "link" {
                        let t = msg.text.trim();
                        if !t.is_empty() {
                            Some(t.to_string())
                        } else {
                            None
                        }
                    } else {
                        None
                    }
                })?;
            let is_video = mt == "media" && msg.msg_type.to_ascii_lowercase().contains("video");
            let file_name = msg
                .attachment_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("")
                .to_string();
            let title = if !msg.text.trim().is_empty() {
                msg.text.trim().to_string()
            } else {
                file_name.clone()
            };
            Some(zalo_core::chat::MediaStoreItemDto {
                id: msg.msg_id.clone(),
                global_msg_id: msg.msg_id,
                client_msg_id: msg.cli_msg_id.unwrap_or_default(),
                thread_id: thread_id.to_string(),
                owner_id: msg.sender_id,
                media_type: if is_video {
                    "video".to_string()
                } else {
                    mt.to_string()
                },
                sub_type: if is_video {
                    2
                } else if mt == "media" {
                    1
                } else {
                    0
                },
                src_url,
                thumb_url: msg.thumb_url.unwrap_or_default(),
                file_name,
                title,
                file_size: 0,
                duration_ms: msg.duration_ms,
                width: None,
                height: None,
                ts: msg.ts,
            })
        })
        .collect()
}

#[tauri::command]
pub(crate) async fn thread_fetch_media_store(
    state: State<'_, AppState>,
    thread_id: String,
    media_type: String,
    limit: Option<u32>,
    last_id: Option<String>,
) -> Result<zalo_core::chat::MediaStorePageDto, String> {
    let tid = thread_id.trim().to_string();
    if tid.is_empty() {
        return Ok(zalo_core::chat::MediaStorePageDto::default());
    }
    let kind = {
        let store = state.store.lock().await;
        store
            .get_thread_kind(&tid)
            .ok()
            .flatten()
            .unwrap_or(ThreadKind::Direct)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".to_owned());
    }
    let is_cloud = kind == ThreadKind::Cloud
        || (!sess_snapshot.profile.send2me_id.is_empty() && tid == sess_snapshot.profile.send2me_id);
    let mt = match media_type.trim().to_ascii_lowercase().as_str() {
        "file" | "files" => "file",
        "link" | "links" => "link",
        _ => "media",
    };
    let lim = limit.unwrap_or(50).clamp(10, 200);
    let clean_last_id = last_id.as_deref().map(str::trim).filter(|s| !s.is_empty());

    let page = threads::fetch_media_store(
        &sess_snapshot,
        &tid,
        kind,
        mt,
        lim,
        clean_last_id,
    )
    .await
    .map_err(|e| e.to_string())?;

    if is_cloud && page.items.is_empty() && clean_last_id.is_none() {
        let reader = state.store_reader.read().await.clone();
        let tid_bg = tid.clone();
        let mt_bg = mt.to_string();
        let local_lim = lim as usize;
        let local_items = tokio::task::spawn_blocking(move || {
            let msgs = match mt_bg.as_str() {
                "file" => reader
                    .list_thread_media(&tid_bg, local_lim)
                    .map(|(_, files)| files)
                    .unwrap_or_default(),
                "link" => reader
                    .list_thread_links(&tid_bg, local_lim)
                    .unwrap_or_default(),
                _ => reader
                    .list_thread_media(&tid_bg, local_lim)
                    .map(|(media, _)| media)
                    .unwrap_or_default(),
            };
            local_messages_to_media_store_items(&tid_bg, &mt_bg, msgs)
        })
        .await
        .unwrap_or_default();
        if crate::diag::enabled() {
            crate::diag::log_line(
                "media-store",
                &format!(
                    "cloud media_type={mt} remote_unsupported={} fallback_local_items={}",
                    threads::is_cloud_media_store_unsupported(),
                    local_items.len()
                ),
            );
        }
        return Ok(zalo_core::chat::MediaStorePageDto {
            items: local_items,
            has_more: false,
            last_id: None,
        });
    }

    Ok(page)
}

const STICKER_KEYWORDS_TTL_MS: i64 = 24 * 60 * 60 * 1000;

#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct StickerSuggestResultDto {
    pub items: Vec<messaging::StickerItem>,
    pub gifs: Vec<messaging::GifItem>,
    pub matched_keyword: Option<String>,
    pub source: String,
    pub degraded: bool,
}

async fn load_or_refresh_sticker_keywords(
    state: &AppState,
    epoch: u64,
    sess_snapshot: &Session,
) -> Option<Arc<HashSet<String>>> {
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let (cached_opt, should_spawn) = {
        let mut cache = state.account.sticker_cache.lock().await;
        cache.ensure_epoch(epoch);
        if let Some((fetched_ts, cloned)) = cache
            .suggest_keywords
            .as_ref()
            .map(|(ts, set)| (*ts, Arc::clone(set)))
        {
            let stale =
                now_ms.saturating_sub(fetched_ts) >= STICKER_KEYWORDS_TTL_MS || cloned.is_empty();
            let spawn =
                stale && !cache.suggest_keywords_refreshing && sess_snapshot.is_authenticated();
            if spawn {
                cache.suggest_keywords_refreshing = true;
            }
            (Some(cloned), spawn)
        } else {
            (None, false)
        }
    };

    let (dict_opt, spawn_bg) = match cached_opt {
        Some(set) => (Some(set), should_spawn),
        None => {
            let (fetched_ts, list) = {
                let store = state.store.lock().await;
                store.get_cached_sticker_keywords().unwrap_or_default()
            };
            let set: Arc<HashSet<String>> = Arc::new(list.into_iter().collect());
            let stale = now_ms.saturating_sub(fetched_ts) >= STICKER_KEYWORDS_TTL_MS || set.is_empty();
            let mut cache = state.account.sticker_cache.lock().await;
            cache.ensure_epoch(epoch);
            let spawn = stale && !cache.suggest_keywords_refreshing && sess_snapshot.is_authenticated();
            if spawn {
                cache.suggest_keywords_refreshing = true;
            }
            cache.suggest_keywords = Some((fetched_ts, Arc::clone(&set)));
            (Some(set), spawn)
        }
    };

    if spawn_bg {
        let sess_bg = sess_snapshot.clone_shallow();
        let store_arc = Arc::clone(&state.store);
        let cache_arc = Arc::clone(&state.account.sticker_cache);
        let account_epoch = Arc::clone(&state.account.account_epoch);
        tokio::spawn(async move {
            let fetched = messaging::fetch_sticker_suggest_keywords(&sess_bg).await;
            let current_epoch = account_epoch.load(std::sync::atomic::Ordering::Acquire);
            if current_epoch != epoch {
                return;
            }
            match fetched {
                Ok(keywords) if !keywords.is_empty() => {
                    let ts = std::time::SystemTime::now()
                        .duration_since(std::time::UNIX_EPOCH)
                        .map(|d| d.as_millis() as i64)
                        .unwrap_or(0);
                    {
                        let store = store_arc.lock().await;
                        if account_epoch.load(Ordering::Acquire) != epoch {
                            return;
                        }
                        let _ = store.set_cached_sticker_keywords(ts, &keywords);
                    }
                    let set: Arc<HashSet<String>> = Arc::new(keywords.into_iter().collect());
                    let mut cache = cache_arc.lock().await;
                    if cache.epoch == epoch {
                        cache.suggest_keywords = Some((ts, set));
                        cache.suggest_keywords_refreshing = false;
                    }
                }
                _ => {
                    let mut cache = cache_arc.lock().await;
                    if cache.epoch == epoch {
                        cache.suggest_keywords_refreshing = false;
                    }
                }
            }
        });
    }

    dict_opt.filter(|s| !s.is_empty())
}

async fn persist_sticker_suggest_entries(
    state: &AppState,
    epoch: u64,
    entries: &[(String, Vec<messaging::StickerItem>)],
) {
    if entries.is_empty() || state.account.current_epoch() != epoch {
        return;
    }
    let mut hydrated_batch: Vec<messaging::StickerItem> = Vec::new();
    let mut seen_hydrated: HashSet<u64> = HashSet::new();
    for (_, items) in entries {
        messaging::seed_sticker_detail_mem_cache(items);
        for item in items {
            if item.id > 0
                && (item.cate_id > 0
                    || !item.sticker_sprite_url.is_empty()
                    || !item.sticker_webp_url.is_empty())
                && seen_hydrated.insert(item.id)
            {
                hydrated_batch.push(item.clone());
            }
        }
    }
    {
        let mut store = state.store.lock().await;
        if state.account.current_epoch() != epoch {
            return;
        }
        let _ = store.upsert_cached_sticker_suggest_entries(entries);
        if !hydrated_batch.is_empty() {
            let _ = store.upsert_cached_stickers_batch(&hydrated_batch);
        }
    }
    {
        let mut cache = state.account.sticker_cache.lock().await;
        if state.account.current_epoch() != epoch {
            return;
        }
        cache.ensure_epoch(epoch);
        for item in &hydrated_batch {
            cache.sticker_details.insert(item.id as i64, item.clone());
        }
        cache.enforce_limits();
        if let Some(ref mut index) = cache.suggest_index {
            for (raw_key, items) in entries {
                let key = messaging::normalize_sticker_suggest_key(raw_key);
                if !key.is_empty() && !items.is_empty() {
                    index.insert(key, items.iter().take(24).cloned().collect());
                }
            }
        }
    }
}

async fn resolve_local_sticker_suggest_fallback(
    state: &AppState,
    epoch: u64,
    keyword: &str,
    limit: usize,
) -> Vec<messaging::StickerItem> {
    let trimmed = keyword.trim();
    if trimmed.is_empty() || limit == 0 {
        return Vec::new();
    }
    let norm = messaging::normalize_sticker_suggest_key(trimmed);
    let folded = messaging::fold_vietnamese_for_search(trimmed);
    let bucket = messaging::canonical_emotion_bucket(trimmed);
    let mut lookup_keys: Vec<String> = Vec::new();
    let mut push_key = |k: &str| {
        let clean = messaging::normalize_sticker_suggest_key(k);
        if !clean.is_empty() && !lookup_keys.iter().any(|x| x == &clean) {
            lookup_keys.push(clean);
        }
    };
    push_key(&norm);
    for cand in messaging::canonical_sticker_fallback_keywords(trimmed) {
        push_key(&cand);
    }
    if let Some(b) = bucket {
        push_key(b);
    }
    if !folded.is_empty() {
        push_key(&folded);
    }

    let cached_index = {
        let mut cache = state.account.sticker_cache.lock().await;
        cache.ensure_epoch(epoch);
        cache.suggest_index.clone()
    };
    let suggest_index = match cached_index {
        Some(idx) => idx,
        None => {
            let loaded = {
                let store = state.store.lock().await;
                store.get_cached_sticker_suggest_index().unwrap_or_default()
            };
            let mut cache = state.account.sticker_cache.lock().await;
            cache.ensure_epoch(epoch);
            cache.suggest_index = Some(loaded.clone());
            loaded
        }
    };

    let mut out: Vec<messaging::StickerItem> = Vec::new();
    let mut seen: HashSet<u64> = HashSet::new();

    for key in &lookup_keys {
        if let Some(items) = suggest_index.get(key) {
            for item in items {
                if item.id > 0 && seen.insert(item.id) {
                    out.push(item.clone());
                    if out.len() >= limit {
                        messaging::seed_sticker_detail_mem_cache(&out);
                        return out;
                    }
                }
            }
        }
    }

    let search_terms: Vec<String> = lookup_keys
        .iter()
        .map(|k| messaging::fold_vietnamese_for_search(k))
        .filter(|t| t.chars().count() >= 2)
        .collect();
    if !search_terms.is_empty() && out.len() < limit {
        let (matching_cates, cached_pack_map) = {
            let mut cache = state.account.sticker_cache.lock().await;
            cache.ensure_epoch(epoch);
            let mut cats: Vec<StickerCategoryDto> = cache.category_by_id.values().cloned().collect();
            if cats.is_empty() {
                if let Some((_, ref list)) = cache.categories {
                    cats = list.clone();
                }
            }
            let matching: Vec<i64> = cats
                .iter()
                .filter(|c| {
                    let hay = messaging::fold_vietnamese_for_search(&format!("{} {}", c.name, c.desc));
                    search_terms.iter().any(|term| hay.contains(term))
                })
                .map(|c| c.id)
                .take(4)
                .collect();
            let mut packs = HashMap::new();
            for cid in &matching {
                if let Some((_, ref stks)) = cache.pack_stickers.get(cid) {
                    packs.insert(*cid, stks.clone());
                }
            }
            (matching, packs)
        };

        let matching_cates = if matching_cates.is_empty() {
            let store = state.store.lock().await;
            store
                .get_cached_sticker_categories()
                .unwrap_or_default()
                .into_iter()
                .filter(|c| {
                    let hay = messaging::fold_vietnamese_for_search(&format!("{} {}", c.name, c.desc));
                    search_terms.iter().any(|term| hay.contains(term))
                })
                .map(|c| c.id)
                .take(4)
                .collect()
        } else {
            matching_cates
        };

        for cid in matching_cates {
            let pack_items = if let Some(list) = cached_pack_map.get(&cid) {
                list.clone()
            } else {
                let store = state.store.lock().await;
                store.list_cached_stickers_by_cate(cid).unwrap_or_default()
            };
            for item in pack_items {
                if item.id > 0 && seen.insert(item.id) {
                    out.push(item);
                    if out.len() >= limit {
                        messaging::seed_sticker_detail_mem_cache(&out);
                        return out;
                    }
                }
            }
        }
    }

    if out.is_empty() && bucket.is_some() {
        let recent_cap = limit.min(12);
        let store = state.store.lock().await;
        for (id, cate_id, sticker_type, url) in
            store.list_recent_stickers_with_types(24).unwrap_or_default()
        {
            if id == 0 || !seen.insert(id) {
                continue;
            }
            let item = if let Ok(Some(mut cached)) = store.get_cached_sticker(id as i64) {
                if cached.cate_id == 0 {
                    cached.cate_id = cate_id;
                }
                if cached.sticker_type == 0 {
                    cached.sticker_type = sticker_type;
                }
                if cached.url.is_empty() {
                    cached.url = url;
                }
                cached.category = "Gần đây".into();
                cached
            } else {
                messaging::StickerItem {
                    id,
                    cate_id,
                    sticker_type,
                    url,
                    category: "Gần đây".into(),
                    ..Default::default()
                }
            };
            out.push(item);
            if out.len() >= recent_cap {
                break;
            }
        }
    }

    messaging::seed_sticker_detail_mem_cache(&out);
    out
}

mod sticker_library;

fn check_sticker_epoch(state: &AppState, epoch: u64) -> Result<(), String> {
    if state.account.current_epoch() == epoch {
        Ok(())
    } else {
        Err("Tài khoản đã thay đổi".into())
    }
}

fn local_sticker_items(store: &MessageStore) -> Vec<messaging::StickerItem> {
    let recent = store
            .list_recent_stickers_with_types(80)
            .unwrap_or_default()
            .into_iter()
            .map(|(id, cate_id, sticker_type, url)| {
                if let Ok(Some(mut cached)) = store.get_cached_sticker(id as i64) {
                    if cached.cate_id == 0 {
                        cached.cate_id = cate_id;
                    }
                    if cached.sticker_type == 0 {
                        cached.sticker_type = sticker_type;
                    }
                    if cached.url.is_empty() {
                        cached.url = url;
                    }
                    cached.category = "Gần đây".into();
                    cached
                } else {
                    messaging::StickerItem {
                        id,
                        cate_id,
                        sticker_type,
                        url,
                        category: "Gần đây".into(),
                        ..Default::default()
                    }
                }
            })
            .collect();
    let (suggestions, _) = store.sticker_picker_suggestions(0).unwrap_or_default();
    messaging::local_sticker_list(recent, suggestions)
}

#[tauri::command]
pub(crate) async fn stickers_list(state: State<'_, AppState>) -> Result<Vec<messaging::StickerItem>, String> {
    let epoch = state.account.current_epoch();
    let items = {
        let store = state.store.lock().await;
        check_sticker_epoch(&state, epoch)?;
        local_sticker_items(&store)
    };
    check_sticker_epoch(&state, epoch)?;
    messaging::seed_sticker_detail_mem_cache(&items);
    Ok(items)
}

#[tauri::command]
pub(crate) async fn sticker_library_refresh(
    app: AppHandle,
    state: State<'_, AppState>,
    account_uid: String,
    blocked_stickers: Vec<String>,
    blocked_packs: Vec<i64>,
    picker_opened: bool,
) -> Result<(), String> {
    sticker_library::refresh(&app, &state, account_uid, blocked_stickers, blocked_packs, picker_opened).await
}

const STICKER_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(30 * 60);

async fn handle_sticker_session_expired(
    app: &AppHandle,
    state: &AppState,
    expected_epoch: u64,
    err: &anyhow::Error,
) -> Option<String> {
    let code = expired_code(err)?;
    let reason = format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
    clear_expired_session(
        app,
        &state.session,
        Some(&state.ws_task),
        &state.paths,
        Some(expected_epoch),
        reason.clone(),
        true,
    )
    .await;
    Some(reason)
}

async fn load_personalized_ids_cached(
    app: &AppHandle,
    state: &AppState,
    sess_snapshot: &Session,
    epoch: u64,
    force_refresh: bool,
) -> Result<(i64, Vec<i64>), String> {
    let requested_at = std::time::Instant::now();
    let _gate = state.account.sticker_library.personalized.lock().await;
    {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(state, epoch)?;
        cache.ensure_epoch(epoch);
        if let Some((cached_at, ver, ref cates)) = cache.personalized {
            if cached_at >= requested_at || (!force_refresh && cached_at.elapsed() < STICKER_CACHE_TTL) {
                return Ok((ver, cates.clone()));
            }
        }
    }

    if sess_snapshot.is_authenticated() {
        match stickers::fetch_personalized_sticker_list(sess_snapshot).await {
            Ok((ver, cates)) => {
                {
                    let store = state.store.lock().await;
                    check_sticker_epoch(state, epoch)?;
                    let current = store.get_sticker_personalized_meta().unwrap_or_default();
                    if current.0 > ver {
                        return Ok(current);
                    }
                    let _ = store.set_sticker_personalized_meta(ver, &cates);
                }
                let mut cache = state.account.sticker_cache.lock().await;
                check_sticker_epoch(state, epoch)?;
                cache.ensure_epoch(epoch);
                if let Some((_, newer, ids)) = &cache.personalized {
                    if *newer > ver {
                        return Ok((*newer, ids.clone()));
                    }
                }
                cache.personalized = Some((std::time::Instant::now(), ver, cates.clone()));
                cache.update_installed_flags(&cates);
                return Ok((ver, cates));
            }
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(app, state, epoch, &err).await {
                    return Err(reason);
                }
                if force_refresh {
                    return Err(err.to_string());
                }
            }
        }
    }

    let store = state.store.lock().await;
    check_sticker_epoch(state, epoch)?;
    Ok(store.get_sticker_personalized_meta().unwrap_or_default())
}

async fn load_pack_detail_inner(
    app: &AppHandle,
    state: &AppState,
    sess_snapshot: &Session,
    epoch: u64,
    cate_id: i64,
    installed_set: &HashSet<i64>,
) -> Result<StickerPackDetailDto, String> {
    if cate_id <= 0 {
        return Err("Mã bộ sticker không hợp lệ".into());
    }
    let gates = &state.account.sticker_library.pack_gates;
    let _gate = gates[cate_id as usize % gates.len()].lock().await;
    check_sticker_epoch(state, epoch)?;

    let (cached_cat, cached_stickers) = {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(state, epoch)?;
        cache.ensure_epoch(epoch);
        let cat = cache.category_by_id.get(&cate_id).cloned().or_else(|| {
            cache
                .categories
                .as_ref()
                .and_then(|(_, list)| list.iter().find(|c| c.id == cate_id).cloned())
        });
        let stks = cache
            .pack_stickers
            .get(&cate_id)
            .filter(|(ts, _)| ts.elapsed() < STICKER_CACHE_TTL)
            .map(|(_, list)| list.clone());
        (cat, stks)
    };

    let mut category = if let Some(c) = cached_cat {
        c
    } else if sess_snapshot.is_authenticated() {
        match stickers::fetch_sticker_category_detail(sess_snapshot, cate_id).await {
            Ok(c) => c,
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(app, state, epoch, &err).await {
                    return Err(reason);
                }
                StickerCategoryDto {
                    id: cate_id,
                    name: format!("Bộ sticker #{cate_id}"),
                    ..Default::default()
                }
            }
        }
    } else {
        StickerCategoryDto {
            id: cate_id,
            name: format!("Bộ sticker #{cate_id}"),
            ..Default::default()
        }
    };
    category.is_installed = installed_set.contains(&cate_id);

    let stickers_vec = if let Some(list) = cached_stickers {
        list
    } else if sess_snapshot.is_authenticated() {
        check_sticker_epoch(state, epoch)?;
        match stickers::fetch_category_stickers(sess_snapshot, cate_id).await {
            Ok(list) => {
                if !list.is_empty() {
                    let mut store = state.store.lock().await;
                    check_sticker_epoch(state, epoch)?;
                    let _ = store.cache_sticker_pack(&category, &list);
                }
                let mut cache = state.account.sticker_cache.lock().await;
                check_sticker_epoch(state, epoch)?;
                cache.ensure_epoch(epoch);
                cache.category_by_id.insert(cate_id, category.clone());
                cache
                    .pack_stickers
                    .insert(cate_id, (std::time::Instant::now(), list.clone()));
                for item in &list {
                    cache.sticker_details.insert(item.id as i64, item.clone());
                }
                cache.enforce_limits();
                messaging::seed_sticker_detail_mem_cache(&list);
                list
            }
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(app, state, epoch, &err).await {
                    return Err(reason);
                }
                let fallback = {
                    let store = state.store.lock().await;
                    check_sticker_epoch(state, epoch)?;
                    store.list_cached_stickers_by_cate(cate_id).unwrap_or_default()
                };
                if fallback.is_empty() {
                    return Err(err.to_string());
                }
                messaging::seed_sticker_detail_mem_cache(&fallback);
                fallback
            }
        }
    } else {
        let store = state.store.lock().await;
        check_sticker_epoch(state, epoch)?;
        let list = store.list_cached_stickers_by_cate(cate_id).unwrap_or_default();
        messaging::seed_sticker_detail_mem_cache(&list);
        list
    };

    check_sticker_epoch(state, epoch)?;
    if category.total_stickers == 0 && !stickers_vec.is_empty() {
        category.total_stickers = stickers_vec.len() as u32;
    }

    Ok(StickerPackDetailDto {
        category,
        stickers: stickers_vec,
    })
}

async fn local_personalized_state(
    state: &AppState,
    epoch: u64,
    version: i64,
    sticker_cates: Vec<i64>,
) -> Result<StickerPersonalizedStateDto, String> {
    let store = state.store.lock().await;
    check_sticker_epoch(state, epoch)?;
    let (installed_packs, _) = store.local_sticker_packs(&sticker_cates, 0).map_err(|e| e.to_string())?;
    check_sticker_epoch(state, epoch)?;
    Ok(StickerPersonalizedStateDto {
        version,
        sticker_cates,
        installed_packs,
    })
}

#[tauri::command]
pub(crate) async fn sticker_store_list(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<Vec<StickerCategoryDto>, String> {
    let force = force_refresh.unwrap_or(false);
    let epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };

    let installed_cates = match load_personalized_ids_cached(&app, &state, &sess_snapshot, epoch, false)
        .await
    {
        Ok((_, cates)) => cates,
        Err(err) if err.contains("Phiên đăng nhập đã hết hạn") => return Err(err),
        Err(_) => Vec::new(),
    };
    let installed_set: HashSet<i64> = installed_cates.iter().copied().collect();

    if !force {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(&state, epoch)?;
        cache.ensure_epoch(epoch);
        if let Some((cached_at, ref list)) = cache.categories {
            if cached_at.elapsed() < STICKER_CACHE_TTL && !list.is_empty() {
                let mut out = list.clone();
                for cat in &mut out {
                    cat.is_installed = installed_set.contains(&cat.id);
                }
                return Ok(out);
            }
        }
    }

    let mut categories = if sess_snapshot.is_authenticated() {
        match stickers::fetch_sticker_category_list_v2(&sess_snapshot).await {
            Ok(list) => {
                let store = state.store.lock().await;
                check_sticker_epoch(&state, epoch)?;
                let _ = store.set_cached_sticker_categories(&list);
                list
            }
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                    return Err(reason);
                }
                if force {
                    return Err(err.to_string());
                }
                let cached = {
                    let store = state.store.lock().await;
                    store.get_cached_sticker_categories().unwrap_or_default()
                };
                if cached.is_empty() {
                    return Err(err.to_string());
                }
                cached
            }
        }
    } else {
        let store = state.store.lock().await;
        store.get_cached_sticker_categories().unwrap_or_default()
    };

    for cat in &mut categories {
        cat.is_installed = installed_set.contains(&cat.id);
    }

    {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(&state, epoch)?;
        cache.ensure_epoch(epoch);
        for cat in &categories {
            cache.category_by_id.insert(cat.id, cat.clone());
        }
        cache.enforce_limits();
        cache.categories = Some((std::time::Instant::now(), categories.clone()));
    }

    Ok(categories)
}

#[tauri::command]
pub(crate) async fn sticker_category_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    cate_id: i64,
) -> Result<StickerPackDetailDto, String> {
    if cate_id <= 0 {
        return Err("Mã bộ sticker không hợp lệ".into());
    }
    let epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let installed_cates = match load_personalized_ids_cached(&app, &state, &sess_snapshot, epoch, false)
        .await
    {
        Ok((_, cates)) => cates,
        Err(err) if err.contains("Phiên đăng nhập đã hết hạn") => return Err(err),
        Err(_) => Vec::new(),
    };
    let installed_set: HashSet<i64> = installed_cates.into_iter().collect();
    load_pack_detail_inner(&app, &state, &sess_snapshot, epoch, cate_id, &installed_set).await
}

#[tauri::command]
pub(crate) async fn sticker_detail_get(
    app: AppHandle,
    state: State<'_, AppState>,
    sticker_id: i64,
) -> Result<messaging::StickerItem, String> {
    if sticker_id <= 0 {
        return Err("Mã sticker không hợp lệ".into());
    }
    let epoch = state.account.current_epoch();

    {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(&state, epoch)?;
        cache.ensure_epoch(epoch);
        if let Some(hit) = cache.sticker_details.get(&sticker_id) {
            return Ok(hit.clone());
        }
    }

    {
        let reader = state.account.store_reader.read().await.clone();
        if let Ok(Some(hit)) = reader.get_cached_sticker(sticker_id) {
            messaging::seed_sticker_detail_mem_cache(std::slice::from_ref(&hit));
            let mut cache = state.account.sticker_cache.lock().await;
            check_sticker_epoch(&state, epoch)?;
            cache.ensure_epoch(epoch);
            cache.sticker_details.insert(sticker_id, hit.clone());
            cache.enforce_limits();
            return Ok(hit);
        }
    }

    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if sess_snapshot.is_authenticated() {
        match stickers::fetch_sticker_detail_full(&sess_snapshot, sticker_id).await {
            Ok(item) => {
                messaging::seed_sticker_detail_mem_cache(std::slice::from_ref(&item));
                {
                    let store = state.store.lock().await;
                    check_sticker_epoch(&state, epoch)?;
                    let _ = store.upsert_cached_sticker(&item);
                }
                let mut cache = state.account.sticker_cache.lock().await;
                check_sticker_epoch(&state, epoch)?;
                cache.ensure_epoch(epoch);
                cache.sticker_details.insert(sticker_id, item.clone());
                cache.enforce_limits();
                return Ok(item);
            }
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                    return Err(reason);
                }
            }
        }
    }

    let sid_u64 = sticker_id as u64;
    let url = sticker_image_url(sid_u64, 0)
        .ok_or_else(|| format!("Không tìm thấy sticker #{sticker_id}"))?;
    Ok(messaging::StickerItem {
        id: sid_u64,
        cate_id: 0,
        sticker_type: 1,
        url,
        ..Default::default()
    })
}

#[tauri::command]
pub(crate) async fn sticker_personalized_list(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
    local_only: Option<bool>,
) -> Result<StickerPersonalizedStateDto, String> {
    let epoch = state.account.current_epoch();
    let force = force_refresh.unwrap_or(false);
    let (version, sticker_cates) = if local_only.unwrap_or(true) && !force {
        let store = state.store.lock().await;
        check_sticker_epoch(&state, epoch)?;
        store.get_sticker_personalized_meta().map_err(|e| e.to_string())?
    } else {
        let sess = state.session.lock().await.clone_shallow();
        load_personalized_ids_cached(&app, &state, &sess, epoch, force).await?
    };
    local_personalized_state(&state, epoch, version, sticker_cates).await
}

#[tauri::command]
pub(crate) async fn sticker_personalized_update(
    app: AppHandle,
    state: State<'_, AppState>,
    sticker_cates: Vec<i64>,
) -> Result<StickerPersonalizedStateDto, String> {
    let mut clean_cates: Vec<i64> = Vec::with_capacity(sticker_cates.len());
    for cid in sticker_cates {
        if cid > 0 && !clean_cates.contains(&cid) {
            clean_cates.push(cid);
        }
    }
    let epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };

    let (new_version, confirmed_cates) = if sess_snapshot.is_authenticated() {
        let cur_ver = match load_personalized_ids_cached(&app, &state, &sess_snapshot, epoch, false).await {
            Ok((v, _)) => v,
            Err(err) if err.contains("Phiên đăng nhập đã hết hạn") => return Err(err),
            Err(_) => 0,
        };
        let effective_ver = if cur_ver > 0 {
            cur_ver
        } else {
            match stickers::fetch_personalized_sticker_list(&sess_snapshot).await {
                Ok((v, _)) => v,
                Err(err) => {
                    if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                        return Err(reason);
                    }
                    0
                }
            }
        };
        check_sticker_epoch(&state, epoch)?;
        match stickers::update_personalized_sticker_list(&sess_snapshot, effective_ver, &clean_cates)
            .await
        {
            Ok(res) => res,
            Err(err) => {
                if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                    return Err(reason);
                }
                return Err(err.to_string());
            }
        }
    } else {
        let (cur_ver, _) = {
            let store = state.store.lock().await;
            store.get_sticker_personalized_meta().unwrap_or_default()
        };
        (cur_ver.saturating_add(1), clean_cates)
    };

    {
        let store = state.store.lock().await;
        check_sticker_epoch(&state, epoch)?;
        let (version, _) = store.get_sticker_personalized_meta().unwrap_or_default();
        if version > new_version {
            return Err("Danh sách sticker đã thay đổi. Hãy làm mới.".into());
        }
        store.set_sticker_personalized_meta(new_version, &confirmed_cates).map_err(|e| e.to_string())?;
    }
    {
        let mut cache = state.account.sticker_cache.lock().await;
        check_sticker_epoch(&state, epoch)?;
        cache.ensure_epoch(epoch);
        cache.library_attempt = None;
        cache.personalized = Some((
            std::time::Instant::now(),
            new_version,
            confirmed_cates.clone(),
        ));
        cache.update_installed_flags(&confirmed_cates);
    }

    let _ = app.emit(
        "core://stickers-synced",
        serde_json::json!({
            "version": new_version,
            "sticker_cates": confirmed_cates,
        }),
    );

    local_personalized_state(&state, epoch, new_version, confirmed_cates).await
}

#[tauri::command]
pub(crate) async fn stickers_search(
    app: AppHandle,
    state: State<'_, AppState>,
    keyword: String,
) -> Result<Vec<messaging::StickerItem>, String> {
    let epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    match messaging::search_stickers(&sess_snapshot, &keyword).await {
        Ok(items) => {
            check_sticker_epoch(&state, epoch)?;
            if !items.is_empty() {
                let mut entries: Vec<(String, Vec<messaging::StickerItem>)> = Vec::new();
                let norm = messaging::normalize_sticker_suggest_key(&keyword);
                if !norm.is_empty() {
                    entries.push((norm.clone(), items.clone()));
                }
                if let Some(bucket) = messaging::canonical_emotion_bucket(&keyword) {
                    if bucket != norm {
                        entries.push((bucket.to_string(), items.clone()));
                    }
                }
                persist_sticker_suggest_entries(&state, epoch, &entries).await;
            }
            Ok(items)
        }
        Err(err) => {
            if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                return Err(reason);
            }
            let fallback =
                resolve_local_sticker_suggest_fallback(&state, epoch, &keyword, 24).await;
            if !fallback.is_empty() {
                return Ok(fallback);
            }
            Err(err.to_string())
        }
    }
}

#[tauri::command]
pub(crate) async fn stickers_suggest(
    app: AppHandle,
    state: State<'_, AppState>,
    keyword: String,
    limit: Option<usize>,
) -> Result<StickerSuggestResultDto, String> {
    let max_items = limit.unwrap_or(32).clamp(1, 40);
    let epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let dict_arc = load_or_refresh_sticker_keywords(&state, epoch, &sess_snapshot).await;
    match messaging::suggest_stickers_rich(
        &sess_snapshot,
        &keyword,
        max_items,
        dict_arc.as_deref(),
    )
    .await
    {
        Ok(mut bundle) => {
            check_sticker_epoch(&state, epoch)?;
            if !bundle.stickers.is_empty() {
                // Enrich instantaneously from in-memory sticker_details and lock-free SQLite reader
                // (zero remote HTTP round-trips, zero writer mutex contention).
                let mut missing_ids: Vec<(usize, i64)> = Vec::new();
                {
                    let cache = state.account.sticker_cache.lock().await;
                    for (idx, item) in bundle.stickers.iter_mut().enumerate() {
                        if item.cate_id > 0 || item.id <= 30 {
                            continue;
                        }
                        if let Some(hit) = cache.sticker_details.get(&(item.id as i64)) {
                            if hit.cate_id > 0 {
                                item.cate_id = hit.cate_id;
                            }
                            if hit.sticker_type > 0 {
                                item.sticker_type = hit.sticker_type;
                            }
                            if !hit.sticker_sprite_url.is_empty() {
                                item.sticker_sprite_url = hit.sticker_sprite_url.clone();
                            }
                            if !hit.sticker_webp_url.is_empty() {
                                item.sticker_webp_url = hit.sticker_webp_url.clone();
                            }
                            if hit.total_frames > 0 {
                                item.total_frames = hit.total_frames;
                            }
                            if hit.duration > 0 {
                                item.duration = hit.duration;
                            }
                        } else if let Ok(sid) = i64::try_from(item.id) {
                            missing_ids.push((idx, sid));
                        }
                    }
                }
                if !missing_ids.is_empty() {
                    let reader = state.store_reader.read().await.clone();
                    let db_hits: Vec<(usize, messaging::StickerItem)> =
                        tokio::task::spawn_blocking(move || {
                            let mut hits = Vec::new();
                            for (idx, sid) in missing_ids {
                                if let Ok(Some(hit)) = reader.get_cached_sticker(sid) {
                                    hits.push((idx, hit));
                                }
                            }
                            hits
                        })
                        .await
                        .unwrap_or_default();
                    let mut seeded = Vec::new();
                    for (idx, hit) in db_hits {
                        if let Some(slot) = bundle.stickers.get_mut(idx) {
                            if hit.cate_id > 0 {
                                slot.cate_id = hit.cate_id;
                            }
                            if hit.sticker_type > 0 {
                                slot.sticker_type = hit.sticker_type;
                            }
                            if !hit.sticker_sprite_url.is_empty() {
                                slot.sticker_sprite_url = hit.sticker_sprite_url.clone();
                            }
                            if !hit.sticker_webp_url.is_empty() {
                                slot.sticker_webp_url = hit.sticker_webp_url.clone();
                            }
                            if hit.total_frames > 0 {
                                slot.total_frames = hit.total_frames;
                            }
                            if hit.duration > 0 {
                                slot.duration = hit.duration;
                            }
                            seeded.push(hit);
                        }
                    }
                    if !seeded.is_empty() {
                        messaging::seed_sticker_detail_mem_cache(&seeded);
                    }
                }

                // Persist suggest index & hydrate remaining uncached sticker details asynchronously
                // so the UI renders suggestions immediately without blocking on sticker_detail RTTs.
                let bg_items = bundle.stickers.clone();
                let bg_kw = keyword.clone();
                let bg_matched = bundle.matched_keyword.clone();
                let sess_bg = sess_snapshot.clone_shallow();
                let store_arc = Arc::clone(&state.store);
                let cache_arc = Arc::clone(&state.account.sticker_cache);
                let account_epoch = Arc::clone(&state.account.account_epoch);
                tokio::spawn(async move {
                    if account_epoch.load(Ordering::Acquire) != epoch {
                        return;
                    }
                    let hydrated = if bg_items.iter().any(|it| it.cate_id == 0 && it.id > 30) {
                        messaging::hydrate_sticker_details_batch(&sess_bg, bg_items, 12).await
                    } else {
                        bg_items
                    };
                    if account_epoch.load(Ordering::Acquire) != epoch || hydrated.is_empty() {
                        return;
                    }
                    let mut entries: Vec<(String, Vec<messaging::StickerItem>)> = Vec::new();
                    let norm = messaging::normalize_sticker_suggest_key(&bg_kw);
                    if !norm.is_empty() {
                        entries.push((norm.clone(), hydrated.clone()));
                    }
                    if let Some(ref matched) = bg_matched {
                        let matched_norm = messaging::normalize_sticker_suggest_key(matched);
                        if !matched_norm.is_empty() && matched_norm != norm {
                            entries.push((matched_norm, hydrated.clone()));
                        }
                    }
                    let bucket_src = bg_matched.as_deref().unwrap_or(&bg_kw);
                    if let Some(bucket) = messaging::canonical_emotion_bucket(bucket_src) {
                        if !entries.iter().any(|(k, _)| k == bucket) {
                            entries.push((bucket.to_string(), hydrated.clone()));
                        }
                    }
                    let mut hydrated_batch: Vec<messaging::StickerItem> = Vec::new();
                    let mut seen_hydrated: HashSet<u64> = HashSet::new();
                    for (_, items) in &entries {
                        messaging::seed_sticker_detail_mem_cache(items);
                        for item in items {
                            if item.id > 0
                                && (item.cate_id > 0
                                    || !item.sticker_sprite_url.is_empty()
                                    || !item.sticker_webp_url.is_empty())
                                && seen_hydrated.insert(item.id)
                            {
                                hydrated_batch.push(item.clone());
                            }
                        }
                    }
                    {
                        let mut store = store_arc.lock().await;
                        if account_epoch.load(Ordering::Acquire) != epoch {
                            return;
                        }
                        let _ = store.upsert_cached_sticker_suggest_entries(&entries);
                        if !hydrated_batch.is_empty() {
                            let _ = store.upsert_cached_stickers_batch(&hydrated_batch);
                        }
                    }
                    {
                        let mut cache = cache_arc.lock().await;
                        if account_epoch.load(Ordering::Acquire) != epoch {
                            return;
                        }
                        cache.ensure_epoch(epoch);
                        for item in &hydrated_batch {
                            cache.sticker_details.insert(item.id as i64, item.clone());
                        }
                        cache.enforce_limits();
                        if let Some(ref mut index) = cache.suggest_index {
                            for (raw_key, items) in &entries {
                                let key = messaging::normalize_sticker_suggest_key(raw_key);
                                if !key.is_empty() && !items.is_empty() {
                                    index.insert(key, items.iter().take(24).cloned().collect());
                                }
                            }
                        }
                    }
                });
            }
            Ok(StickerSuggestResultDto {
                items: bundle.stickers,
                gifs: bundle.gifs,
                matched_keyword: bundle.matched_keyword,
                source: "remote".into(),
                degraded: false,
            })
        }
        Err(err) => {
            if let Some(reason) = handle_sticker_session_expired(&app, &state, epoch, &err).await {
                return Err(reason);
            }
            let matched =
                messaging::extract_matched_suggest_keyword(&keyword, dict_arc.as_deref());
            let fallback_kw = matched.as_deref().unwrap_or(&keyword);
            let fallback =
                resolve_local_sticker_suggest_fallback(&state, epoch, fallback_kw, max_items).await;
            let source = if fallback.is_empty() {
                "remote_error"
            } else {
                "local_fallback"
            };
            Ok(StickerSuggestResultDto {
                items: fallback,
                gifs: Vec::new(),
                matched_keyword: matched,
                source: source.into(),
                degraded: true,
            })
        }
    }
}

#[tauri::command]
pub(crate) async fn message_send_sticker(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    sticker_id: u64,
    cate_id: u64,
    sticker_type: u64,
) -> Result<MessageDto, String> {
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
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };

    // If a suggested sticker was clicked before background hydration finished, resolve its
    // `cate_id` and `sticker_type` on demand (memory -> lock-free SQLite -> single detail fetch).
    let mut effective_cate_id = cate_id;
    let mut effective_sticker_type = sticker_type;
    if effective_cate_id == 0 && sticker_id > 30 && sess_snapshot.is_authenticated() {
        let cached_opt = {
            let cache = state.account.sticker_cache.lock().await;
            i64::try_from(sticker_id)
                .ok()
                .and_then(|sid| cache.sticker_details.get(&sid).cloned())
        };
        let resolved_detail = if let Some(hit) = cached_opt.filter(|h| h.cate_id > 0) {
            Some(hit)
        } else {
            let reader = state.store_reader.read().await.clone();
            let db_hit = if let Ok(sid) = i64::try_from(sticker_id) {
                tokio::task::spawn_blocking(move || reader.get_cached_sticker(sid).ok().flatten())
                    .await
                    .ok()
                    .flatten()
                    .filter(|h| h.cate_id > 0)
            } else {
                None
            };
            if let Some(hit) = db_hit {
                Some(hit)
            } else {
                let fetched = messaging::resolve_single_sticker_detail(&sess_snapshot, sticker_id).await;
                if let Some(ref detail) = fetched {
                    if state.account.current_epoch() == auth_epoch {
                        let store = state.store.lock().await;
                        let _ = store.upsert_cached_sticker(detail);
                    }
                    let mut cache = state.account.sticker_cache.lock().await;
                    if cache.epoch == auth_epoch {
                        cache.sticker_details.insert(detail.id as i64, detail.clone());
                    }
                }
                fetched
            }
        };
        if let Some(detail) = resolved_detail {
            if detail.cate_id > 0 {
                effective_cate_id = detail.cate_id;
            }
            if detail.sticker_type > 0 {
                effective_sticker_type = detail.sticker_type;
            }
        }
    }

    let msg = if sess_snapshot.is_authenticated() {
        match messaging::send_sticker_with_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            sticker_id,
            effective_cate_id,
            effective_sticker_type,
            thread_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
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
                return Err(format!("Gửi nhãn dán thất bại: {e}"));
            }
        }
    } else {
        let now_ms = chrono_now_ms();
        MessageDto {
            msg_id: format!("local-{now_ms}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: "[Nhãn dán]".into(),
            msg_type: "chat.sticker".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: sticker_image_url(sticker_id, cate_id),
            attachment_name: Some(format!("sticker_{cate_id}_{sticker_id}.png")),
            ttl_ms: thread_ttl_ms,
            ..Default::default()
        }
    };

    check_sticker_epoch(&state, auth_epoch)?;
    let sent = persist_and_emit_sent_message(&app, &state, msg).await?;
    if state.account.current_epoch() == auth_epoch {
        let _ = app.emit("core://sticker-library-updated", ());
    }
    Ok(sent)
}

#[tauri::command]
pub(crate) async fn gifs_list(state: State<'_, AppState>) -> Result<Vec<messaging::GifItem>, String> {
    let recent: Vec<messaging::GifItem> = {
        let store = state.store.lock().await;
        store
            .list_recent_gifs(40)
            .unwrap_or_default()
            .into_iter()
            .map(|(id, url, title)| messaging::GifItem {
                id,
                preview_url: url.clone(),
                url,
                title,
                width: 0,
                height: 0,
                category: "Gần đây".into(),
                source: "recent".into(),
            })
            .collect()
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    messaging::list_gifs(&sess_snapshot, recent)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn gifs_search(
    state: State<'_, AppState>,
    keyword: String,
) -> Result<Vec<messaging::GifItem>, String> {
    let recent: Vec<messaging::GifItem> = {
        let store = state.store.lock().await;
        store
            .list_recent_gifs(40)
            .unwrap_or_default()
            .into_iter()
            .map(|(id, url, title)| messaging::GifItem {
                id,
                preview_url: url.clone(),
                url,
                title,
                width: 0,
                height: 0,
                category: "Gần đây".into(),
                source: "recent".into(),
            })
            .collect()
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    messaging::search_gifs(&sess_snapshot, &keyword, recent)
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub(crate) async fn message_send_gif(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    gif_url: String,
    title: Option<String>,
    caption: Option<String>,
    attempt: Option<usize>,
    client_id: Option<u64>,
    width: Option<u32>,
    height: Option<u32>,
    preview_url: Option<String>,
) -> Result<MessageDto, String> {
    let tid_trimmed = thread_id.trim().to_string();
    if tid_trimmed.is_empty() {
        return Err("Thiếu mã hội thoại".into());
    }
    let clean_url = gif_url.trim().to_string();
    if clean_url.is_empty() {
        return Err("Thiếu đường dẫn ảnh GIF".into());
    }
    let clean_title = title.unwrap_or_default();
    let clean_caption = caption.unwrap_or_default();
    let attempt_idx = attempt.unwrap_or(0);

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
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };

    if !sess_snapshot.is_authenticated() {
        let now_ms = chrono_now_ms();
        let msg = MessageDto {
            msg_id: format!("local-gif-{now_ms}"),
            cli_msg_id: None,
            thread_id: tid_trimmed,
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: if clean_caption.trim().is_empty() {
                "[Ảnh GIF]".into()
            } else {
                clean_caption.trim().to_string()
            },
            msg_type: "chat.gif".into(),
            ts: now_ms,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some(clean_url),
            attachment_name: Some("teza-gif.gif".into()),
            ttl_ms: thread_ttl_ms,
            ..Default::default()
        };
        return persist_and_emit_sent_message(&app, &state, msg).await;
    }

    let send_opts = messaging::AttachmentSendOptions {
        max_retries: 0,
        host_offset: attempt_idx,
        allow_single_shot_fallback: attempt_idx >= 2,
        client_id,
        album: None,
    };

    let sent = match messaging::send_gif_from_url_with_dims_and_ttl(
        &sess_snapshot,
        &tid_trimmed,
        kind,
        &clean_url,
        preview_url.as_deref().unwrap_or(""),
        width.unwrap_or(0),
        height.unwrap_or(0),
        &clean_title,
        &clean_caption,
        send_opts,
        thread_ttl_ms,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
            eprintln!(
                "[litechat][gif] message_send_gif failed (attempt={attempt_idx}): {e}"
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
            return Err(format!("Gửi ảnh GIF thất bại: {e}"));
        }
    };

    if !sent.bytes.is_empty() {
        let vault = state.media_vault.read().await.clone();
        let mime = infer_mime_from_filename_and_bytes(&sent.file_name, Some(&sent.bytes));
        let url_opt = sent.message.attachment_url.clone();
        let orig_name = sent
            .message
            .attachment_name
            .clone()
            .or_else(|| Some(sent.file_name.clone()));
        if let Ok(obj) = vault
            .ingest_bytes(
                &state.store,
                &sent.bytes,
                "image",
                mime,
                url_opt.as_deref(),
                Some((sent.message.thread_id.as_str(), sent.message.msg_id.as_str())),
                orig_name.as_deref(),
            )
            .await
        {
            if obj.cloud_file_id.is_none() {
                state.gdrive.notify_sync();
            }
        }
        // Smart auto-save sent GIF into local GIF/Meme library (skip TTL / hidden chats).
        let is_hidden = {
            let store = state.store.lock().await;
            store
                .list_threads(zalo_core::chat::FolderFilter::All)
                .ok()
                .and_then(|ths| ths.into_iter().find(|t| t.id == tid_trimmed).map(|t| t.is_hidden))
                .unwrap_or(false)
        };
        if !is_hidden && thread_ttl_ms <= 0 {
            let uid = sess_snapshot.profile.uid.clone();
            let lib_dir = state
                .paths
                .gif_meme_library_dir((!uid.trim().is_empty()).then_some(uid.as_str()));
            let (dw, dh) = messaging::detect_image_dimensions(&sent.bytes).unwrap_or((0, 0));
            let lib_input = zalo_core::store::SaveMediaLibraryInput {
                kind: "gif".into(),
                title: clean_title.clone(),
                tags: String::new(),
                width: width.filter(|&w| w > 0).unwrap_or(dw),
                height: height.filter(|&h| h > 0).unwrap_or(dh),
                source: if clean_url.to_ascii_lowercase().contains("klipy.") {
                    "klipy".into()
                } else {
                    "chat".into()
                },
                source_url: clean_url.clone(),
                pinned: false,
            };
            let store = state.store.lock().await;
            if store
                .save_media_library_bytes(
                    &lib_dir,
                    &sent.bytes,
                    &lib_input,
                    zalo_core::store::MEDIA_LIBRARY_DEFAULT_QUOTA_BYTES,
                    zalo_core::store::MEDIA_LIBRARY_DEFAULT_QUOTA_ITEMS,
                )
                .is_ok()
            {
                let _ = app.emit("core://media-library-updated", ());
            }
        }
    }

    persist_and_emit_sent_message(&app, &state, sent.message).await
}

#[tauri::command]
pub(crate) async fn message_send_contact_card(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    contact_user_id: String,
    display_name: Option<String>,
    avatar: Option<String>,
    phone_number: Option<String>,
) -> Result<MessageDto, String> {
    let clean_uid = contact_user_id.trim();
    if clean_uid.is_empty() {
        return Err("Thiếu thông tin người dùng cho danh thiếp".into());
    }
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
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
    };

    let msg = if sess_snapshot.is_authenticated() {
        match messaging::send_contact_card_with_ttl(
            &sess_snapshot,
            &thread_id,
            kind,
            clean_uid,
            display_name.as_deref().unwrap_or(""),
            avatar.as_deref().unwrap_or(""),
            phone_number.as_deref(),
            thread_ttl_ms,
        )
        .await
        {
            Ok(m) => m,
            Err(e) => {
                eprintln!("[litechat][card] message_send_contact_card failed: {e}");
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
                return Err(format!("Gửi danh thiếp thất bại: {e}"));
            }
        }
    } else {
        let name_str = display_name.unwrap_or_default().trim().to_string();
        let avatar_str = avatar.unwrap_or_default().trim().to_string();
        let phone_str = phone_number.unwrap_or_default().trim().to_string();
        let meta = serde_json::json!({
            "userId": clean_uid,
            "displayName": name_str,
            "avatar": avatar_str,
            "phone": phone_str,
            "qrCodeUrl": "",
        });
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        MessageDto {
            msg_id: format!("local-card-{ts}"),
            cli_msg_id: None,
            thread_id: thread_id.clone(),
            sender_id: "me".into(),
            sender_name: "Bạn".into(),
            text: if name_str.is_empty() {
                "[Danh thiếp]".into()
            } else {
                format!("Danh thiếp: {name_str}")
            },
            msg_type: "chat.card".into(),
            ts,
            is_outgoing: true,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: Some(format!("teza-card:{meta}")),
            ttl_ms: thread_ttl_ms,
            ..Default::default()
        }
    };

    persist_and_emit_sent_message(&app, &state, msg).await
}

pub(crate) async fn persist_and_emit_sent_message(
    app: &AppHandle,
    state: &State<'_, AppState>,
    msg: MessageDto,
) -> Result<MessageDto, String> {
    persist_at_epoch(app, state, msg, None).await
}

pub(crate) async fn persist_at_epoch(
    app: &AppHandle,
    state: &State<'_, AppState>,
    msg: MessageDto,
    expected_epoch: Option<u64>,
) -> Result<MessageDto, String> {
    let mut store = state.store.lock().await;
    if expected_epoch.is_some_and(|epoch| epoch != state.account.current_epoch()) {
        return Err("PROFILE_CHANGED".into());
    }
    let saved = crate::delivery::persist(&mut store, msg)?;
    let _ = app.emit(saved.event, &saved.message);
    if zalo_core::session::is_server_clock_calibrated() {
        let _ = app.emit(
            "core://server-clock-offset",
            zalo_core::session::server_clock_offset_ms(),
        );
    }
    if saved.created_thread {
        let _ = app.emit(crate::delivery::THREADS_UPDATED, ());
    }
    Ok(saved.message)
}

pub(crate) const MAX_SEARCH_GLOBAL_LIMIT: usize = 200;

pub(crate) fn clamp_search_global_limit(limit: Option<usize>) -> usize {
    limit.unwrap_or(30).clamp(1, MAX_SEARCH_GLOBAL_LIMIT)
}

type SearchKey = (String, String);

#[derive(Default)]
pub(crate) struct SearchJobs(std::sync::Mutex<HashMap<SearchKey, Arc<AtomicBool>>>);

#[derive(serde::Serialize)]
pub(crate) struct SearchPreview {
    thread_id: String,
    msg_id: String,
    ts: i64,
    sender_name: String,
    text: String,
    is_recalled: bool,
    attachment_name: Option<String>,
    attachment_url: Option<String>,
    quote: Option<zalo_core::chat::QuoteRef>,
}

#[tauri::command]
pub(crate) fn search_cancel(
    window: tauri::WebviewWindow,
    jobs: State<'_, SearchJobs>,
    request_id: String,
) {
    let key = (window.label().to_owned(), request_id);
    if let Some(flag) = jobs.0.lock().unwrap_or_else(|e| e.into_inner()).get(&key) {
        flag.store(true, Ordering::Relaxed);
    }
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SearchRequest {
    query: String,
    limit: Option<usize>,
    exclude_recalled: Option<bool>,
    request_id: String,
}

#[tauri::command]
pub(crate) async fn search_global(
    window: tauri::WebviewWindow,
    jobs: State<'_, SearchJobs>,
    state: State<'_, AppState>,
    request: SearchRequest,
) -> Result<Vec<SearchPreview>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let SearchRequest {
        query,
        limit,
        exclude_recalled,
        request_id,
    } = request;
    let capped_limit = clamp_search_global_limit(limit);
    let hide_recalled = exclude_recalled.unwrap_or(false);
    let key = (window.label().to_owned(), request_id);
    let cancelled = Arc::new(AtomicBool::new(false));
    {
        let mut active = jobs.0.lock().unwrap_or_else(|e| e.into_inner());
        if active.contains_key(&key) {
            return Err("Duplicate search request".into());
        }
        active.insert(key.clone(), cancelled.clone());
    }
    let epoch = state.account.current_epoch();
    let reader = state.store_reader.read().await.clone();
    let token = cancelled.clone();
    let result = tokio::task::spawn_blocking(move || {
        reader.search_previews(&query, capped_limit, hide_recalled, token)
    })
    .await;
    jobs.0
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&key);
    if cancelled.load(Ordering::Relaxed) || epoch != state.account.current_epoch() {
        return Ok(Vec::new());
    }
    let hits = result
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(hits
        .into_iter()
        .map(|m| SearchPreview {
            thread_id: m.thread_id,
            msg_id: m.msg_id,
            ts: m.ts,
            sender_name: m.sender_name,
            text: m.text,
            is_recalled: m.is_recalled,
            attachment_name: m.attachment_name,
            attachment_url: m.attachment_url,
            quote: m.quote,
        })
        .collect())
}

#[tauri::command]
pub(crate) async fn schedule_list(
    state: State<'_, AppState>,
    status_filter: Option<String>,
    limit: Option<usize>,
) -> Result<Vec<ScheduledMessageDto>, String> {
    let capped = limit.unwrap_or(200).clamp(1, 1000);
    let store = state.store.lock().await;
    store
        .list_scheduled_messages(status_filter.as_deref(), capped)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn schedule_create(
    app: AppHandle,
    state: State<'_, AppState>,
    mut input: NewScheduledMessageInput,
) -> Result<ScheduledMessageDto, String> {
    let is_ai_prompt = input.task_kind.trim().eq_ignore_ascii_case("ai_prompt");
    if !is_ai_prompt && input.thread_id.trim().is_empty() {
        return Err("Mã cuộc trò chuyện không được để trống".into());
    }
    if is_ai_prompt {
        if input.text.trim().is_empty() {
            return Err("Cần nhập yêu cầu (prompt) cho tác vụ AI theo lịch".into());
        }
    } else if input.text.trim().is_empty() && input.attachment_path.trim().is_empty() {
        return Err("Cần nhập nội dung tin nhắn hoặc chọn tệp đính kèm".into());
    }
    let mut created_snapshot: Option<PathBuf> = None;
    if !input.attachment_path.trim().is_empty() {
        let canonical = {
            let approved = state
                .approved_attachment_paths
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            validate_approved_attachment_path(&approved, Path::new(input.attachment_path.trim()))?
        };
        if input.snapshot_attachment {
            let (snap_path, orig_name) =
                crate::scheduler::create_attachment_snapshot(&state.paths.root, &canonical).await?;
            input.attachment_path = snap_path.to_string_lossy().into_owned();
            input.attachment_source_name = orig_name;
            created_snapshot = Some(snap_path);
        } else {
            let orig_name = canonical
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_string();
            input.attachment_path = canonical.to_string_lossy().into_owned();
            if input.attachment_source_name.trim().is_empty() {
                input.attachment_source_name = orig_name;
            }
        }
    } else {
        input.snapshot_attachment = false;
        input.attachment_source_name.clear();
    }
    let created_res = {
        let store = state.store.lock().await;
        store
            .create_scheduled_message(&input)
            .map_err(|e| e.to_string())
    };
    let created = match created_res {
        Ok(dto) => dto,
        Err(err) => {
            if let Some(snap) = created_snapshot {
                let _ = tokio::fs::remove_file(snap).await;
            }
            return Err(err);
        }
    };
    state.scheduler.notify_changed();
    let _ = app.emit("core://schedule-updated", &created);
    Ok(created)
}

#[tauri::command]
pub(crate) async fn schedule_update(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    mut input: UpdateScheduledMessageInput,
) -> Result<Option<ScheduledMessageDto>, String> {
    let existing = {
        let store = state.store.lock().await;
        store.get_scheduled_message(&id).ok().flatten()
    };
    let mut created_snapshot: Option<PathBuf> = None;
    let mut old_snapshot_to_cleanup: Option<String> = None;

    if let Some(ref att_raw) = input.attachment_path {
        let trimmed = att_raw.trim();
        if trimmed.is_empty() {
            input.snapshot_attachment = Some(false);
            input.attachment_source_name = Some(String::new());
            if let Some(ref cur) = existing {
                if cur.snapshot_attachment && !cur.attachment_path.trim().is_empty() {
                    old_snapshot_to_cleanup = Some(cur.attachment_path.clone());
                }
            }
        } else {
            let unchanged = existing
                .as_ref()
                .is_some_and(|cur| cur.attachment_path.trim() == trimmed);
            let want_snapshot = input
                .snapshot_attachment
                .unwrap_or_else(|| existing.as_ref().is_some_and(|c| c.snapshot_attachment));
            if !unchanged {
                let canonical = {
                    let approved = state
                        .approved_attachment_paths
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    validate_approved_attachment_path(&approved, Path::new(trimmed))?
                };
                if want_snapshot {
                    let (snap_path, orig_name) = crate::scheduler::create_attachment_snapshot(
                        &state.paths.root,
                        &canonical,
                    )
                    .await?;
                    input.attachment_path = Some(snap_path.to_string_lossy().into_owned());
                    input.attachment_source_name = Some(orig_name);
                    input.snapshot_attachment = Some(true);
                    created_snapshot = Some(snap_path);
                } else {
                    let orig_name = canonical
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string();
                    input.attachment_path = Some(canonical.to_string_lossy().into_owned());
                    input.attachment_source_name = Some(orig_name);
                    input.snapshot_attachment = Some(false);
                }
                if let Some(ref cur) = existing {
                    if cur.snapshot_attachment && !cur.attachment_path.trim().is_empty() {
                        old_snapshot_to_cleanup = Some(cur.attachment_path.clone());
                    }
                }
            } else if want_snapshot
                && existing.as_ref().is_some_and(|cur| !cur.snapshot_attachment)
            {
                let src_path = Path::new(trimmed);
                let (snap_path, orig_name) =
                    crate::scheduler::create_attachment_snapshot(&state.paths.root, src_path)
                        .await?;
                input.attachment_path = Some(snap_path.to_string_lossy().into_owned());
                input.attachment_source_name = Some(orig_name);
                input.snapshot_attachment = Some(true);
                created_snapshot = Some(snap_path);
            }
        }
    } else if input.snapshot_attachment == Some(true) {
        if let Some(ref cur) = existing {
            if !cur.snapshot_attachment && !cur.attachment_path.trim().is_empty() {
                let (snap_path, orig_name) = crate::scheduler::create_attachment_snapshot(
                    &state.paths.root,
                    Path::new(cur.attachment_path.trim()),
                )
                .await?;
                input.attachment_path = Some(snap_path.to_string_lossy().into_owned());
                input.attachment_source_name = Some(orig_name);
                created_snapshot = Some(snap_path);
            }
        }
    }

    let updated_res = {
        let store = state.store.lock().await;
        store
            .update_scheduled_message(&id, &input)
            .map_err(|e| e.to_string())
    };
    let updated = match updated_res {
        Ok(val) => val,
        Err(err) => {
            if let Some(snap) = created_snapshot {
                let _ = tokio::fs::remove_file(snap).await;
            }
            return Err(err);
        }
    };
    if updated.is_none() {
        if let Some(snap) = created_snapshot {
            let _ = tokio::fs::remove_file(snap).await;
        }
    } else if let Some(old_snap) = old_snapshot_to_cleanup {
        crate::scheduler::remove_attachment_snapshot_if_unreferenced(
            &state.paths.root,
            &old_snap,
            &state.store,
        )
        .await;
    }
    if let Some(ref dto) = updated {
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", dto);
    }
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn schedule_cancel(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let (cancelled, updated) = {
        let store = state.store.lock().await;
        let ok = store
            .cancel_scheduled_message(&id)
            .map_err(|e| e.to_string())?;
        let dto = if ok {
            store.get_scheduled_message(&id).ok().flatten()
        } else {
            None
        };
        (ok, dto)
    };
    if cancelled {
        state.scheduler.notify_changed();
        if let Some(ref dto) = updated {
            let _ = app.emit("core://schedule-updated", dto);
        } else {
            let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
        }
    }
    Ok(cancelled)
}

#[tauri::command]
pub(crate) async fn schedule_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let existing = {
        let store = state.store.lock().await;
        store.get_scheduled_message(&id).ok().flatten()
    };
    let deleted = {
        let store = state.store.lock().await;
        store
            .delete_scheduled_message(&id)
            .map_err(|e| e.to_string())?
    };
    if deleted {
        if let Some(ref dto) = existing {
            if dto.snapshot_attachment && !dto.attachment_path.trim().is_empty() {
                crate::scheduler::remove_attachment_snapshot_if_unreferenced(
                    &state.paths.root,
                    &dto.attachment_path,
                    &state.store,
                )
                .await;
            }
        }
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
    }
    Ok(deleted)
}

#[tauri::command]
pub(crate) async fn schedule_send_now(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<ScheduledMessageDto>, String> {
    let updated = {
        let store = state.store.lock().await;
        store
            .reschedule_now(&id, chrono_now_ms())
            .map_err(|e| e.to_string())?
    };
    if let Some(ref dto) = updated {
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", dto);
    }
    Ok(updated)
}

#[derive(Debug, Clone, serde::Deserialize)]
pub(crate) struct BatchScheduleTargetInput {
    pub thread_id: String,
    #[serde(default)]
    pub thread_title: String,
    #[serde(default)]
    pub thread_kind: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
pub(crate) struct CreateBatchScheduledMessageInput {
    pub targets: Vec<BatchScheduleTargetInput>,
    pub batch_label: String,
    pub text: String,
    #[serde(default)]
    pub text_styles: Vec<TextStyleSpanDto>,
    #[serde(default)]
    pub attachment_path: String,
    #[serde(default)]
    pub snapshot_attachment: bool,
    #[serde(default)]
    pub attachment_source_name: String,
    pub send_at_ts: i64,
    #[serde(default)]
    pub recurrence: String,
    #[serde(default)]
    pub misfire_policy: String,
    #[serde(default)]
    pub misfire_grace_secs: i64,
    #[serde(default)]
    pub stagger_min_secs: Option<u64>,
    #[serde(default)]
    pub stagger_max_secs: Option<u64>,
}

#[tauri::command]
pub(crate) async fn schedule_create_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    input: CreateBatchScheduledMessageInput,
) -> Result<Vec<ScheduledMessageDto>, String> {
    if input.targets.is_empty() {
        return Err("Vui lòng chọn ít nhất 1 cuộc hội thoại nhận tin".into());
    }
    if input.targets.len() > 50 {
        return Err("Chỉ cho phép gửi tối đa 50 cuộc hội thoại mỗi lượt để bảo vệ tài khoản".into());
    }
    if input.text.trim().is_empty() && input.attachment_path.trim().is_empty() {
        return Err("Cần nhập nội dung tin nhắn hoặc chọn tệp đính kèm".into());
    }

    let min_gap = input.stagger_min_secs.unwrap_or(3).clamp(2, 30);
    let max_gap = input.stagger_max_secs.unwrap_or(6).clamp(min_gap, 60);
    let span = max_gap.saturating_sub(min_gap).saturating_add(1);
    let now_ms = chrono_now_ms();
    let batch_id = format!("batch-{now_ms}-{}", input.targets.len());
    let batch_label = if input.batch_label.trim().is_empty() {
        format!("Gửi nhóm {} người", input.targets.len())
    } else {
        input.batch_label.trim().to_string()
    };

    let approved_canonical = if !input.attachment_path.trim().is_empty() {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        Some(validate_approved_attachment_path(&approved, Path::new(input.attachment_path.trim()))?)
    } else {
        None
    };

    let (shared_att_path, shared_att_name, shared_snap, shared_snap_path) =
        if let Some(ref canonical) = approved_canonical {
            if input.snapshot_attachment {
                let (snap_path, orig_name) =
                    crate::scheduler::create_attachment_snapshot(&state.paths.root, canonical).await?;
                (
                    snap_path.to_string_lossy().into_owned(),
                    orig_name,
                    true,
                    Some(snap_path),
                )
            } else {
                let orig_name = if input.attachment_source_name.trim().is_empty() {
                    canonical
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("")
                        .to_string()
                } else {
                    input.attachment_source_name.trim().to_string()
                };
                (canonical.to_string_lossy().into_owned(), orig_name, false, None)
            }
        } else {
            (String::new(), String::new(), false, None)
        };

    let mut created_all = Vec::with_capacity(input.targets.len());
    let mut cumulative_delay_ms = 0i64;
    for (idx, target) in input.targets.iter().enumerate() {
        let tid = target.thread_id.trim();
        if tid.is_empty() {
            continue;
        }
        if idx > 0 {
            let jitter_hash = tid
                .bytes()
                .fold(idx as u64, |acc, b| acc.wrapping_mul(131).wrapping_add(u64::from(b)));
            let step_secs = min_gap + (jitter_hash % span);
            cumulative_delay_ms = cumulative_delay_ms.saturating_add((step_secs as i64) * 1000);
        }

        let recipient_name = if target.thread_title.trim().is_empty() {
            tid
        } else {
            target.thread_title.trim()
        };
        let (expanded_text, expanded_styles) =
            zalo_core::store::expand_schedule_recipient_template(
                &input.text,
                &input.text_styles,
                recipient_name,
            );
        let item_input = NewScheduledMessageInput {
            thread_id: tid.to_string(),
            thread_title: target.thread_title.trim().to_string(),
            thread_kind: target.thread_kind.trim().to_string(),
            task_kind: "message".to_string(),
            text: expanded_text,
            text_styles: expanded_styles,
            attachment_path: shared_att_path.clone(),
            snapshot_attachment: shared_snap,
            attachment_source_name: shared_att_name.clone(),
            send_at_ts: input.send_at_ts.saturating_add(cumulative_delay_ms),
            recurrence: input.recurrence.clone(),
            misfire_policy: input.misfire_policy.clone(),
            misfire_grace_secs: input.misfire_grace_secs,
            batch_id: batch_id.clone(),
            batch_label: batch_label.clone(),
        };
        let created_res = {
            let store = state.store.lock().await;
            store
                .create_scheduled_message(&item_input)
                .map_err(|e| e.to_string())
        };
        match created_res {
            Ok(dto) => created_all.push(dto),
            Err(err) => {
                if !created_all.is_empty() {
                    let store = state.store.lock().await;
                    let _ = store.delete_scheduled_batch(&batch_id);
                }
                if let Some(ref snap) = shared_snap_path {
                    let _ = tokio::fs::remove_file(snap).await;
                }
                return Err(err);
            }
        }
    }
    if created_all.is_empty() {
        if let Some(ref snap) = shared_snap_path {
            let _ = tokio::fs::remove_file(snap).await;
        }
    }
    state.scheduler.notify_changed();
    let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
    Ok(created_all)
}

#[tauri::command]
pub(crate) async fn schedule_cancel_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    batch_id: String,
) -> Result<usize, String> {
    let count = {
        let store = state.store.lock().await;
        store
            .cancel_scheduled_batch(&batch_id)
            .map_err(|e| e.to_string())?
    };
    if count > 0 {
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
    }
    Ok(count)
}

#[tauri::command]
pub(crate) async fn schedule_delete_batch(
    app: AppHandle,
    state: State<'_, AppState>,
    batch_id: String,
) -> Result<usize, String> {
    let deleted = {
        let store = state.store.lock().await;
        store
            .delete_scheduled_batch(&batch_id)
            .map_err(|e| e.to_string())?
    };
    let mut candidate_snaps = std::collections::HashSet::new();
    for dto in &deleted {
        let p = dto.attachment_path.trim();
        if dto.snapshot_attachment && !p.is_empty() {
            candidate_snaps.insert(p.to_string());
        }
    }
    for snap_path in candidate_snaps {
        crate::scheduler::remove_attachment_snapshot_if_unreferenced(
            &state.paths.root,
            &snap_path,
            &state.store,
        )
        .await;
    }
    let count = deleted.len();
    if count > 0 {
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", serde_json::Value::Null);
    }
    Ok(count)
}

#[derive(Debug, Clone, serde::Serialize)]
pub(crate) struct SavedGeneratedMediaDto {
    pub path: String,
    pub name: String,
    pub size: u64,
}

#[tauri::command]
pub(crate) async fn schedule_save_generated_media(
    state: State<'_, AppState>,
    file_name: String,
    base64_data: String,
) -> Result<SavedGeneratedMediaDto, String> {
    use base64::{engine::general_purpose::STANDARD as B64, Engine};
    let clean_name = Path::new(file_name.trim())
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("teza-card.png")
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect::<String>();
    let ext = Path::new(&clean_name)
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(ext.as_str(), "png" | "gif" | "webp") {
        return Err("Chỉ hỗ trợ tệp ảnh PNG, GIF hoặc WebP".into());
    }
    let trimmed_b64 = base64_data
        .trim()
        .split_once(";base64,")
        .map(|(_, rest)| rest)
        .unwrap_or_else(|| base64_data.trim());
    let bytes = B64
        .decode(trimmed_b64)
        .map_err(|e| format!("Dữ liệu ảnh không hợp lệ: {e}"))?;
    if bytes.is_empty() || bytes.len() > 10 * 1024 * 1024 {
        return Err("Kích thước ảnh không hợp lệ (tối đa 10 MB)".into());
    }
    let dir = state.paths.root.join("generated-cards");
    zalo_core::data_dir::ensure_private_dir(&dir)
        .map_err(|e| format!("Không tạo được thư mục lưu thiệp: {e}"))?;
    let target = dir.join(format!("{}-{clean_name}", chrono_now_ms()));
    zalo_core::data_dir::write_private_atomic(&target, &bytes)
        .map_err(|e| format!("Không lưu được thiệp: {e}"))?;
    let canonical = std::fs::canonicalize(&target).unwrap_or(target);
    {
        let mut approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        crate::record_approved_attachment_path(&mut approved, &canonical);
    }
    Ok(SavedGeneratedMediaDto {
        path: canonical.to_string_lossy().into_owned(),
        name: clean_name,
        size: bytes.len() as u64,
    })
}

async fn ensure_quick_message_host(state: &State<'_, AppState>, sess_snapshot: &mut Session) {
    if !sess_snapshot.domains.candidates("quick_message").is_empty() {
        return;
    }
    if zalo_core::login::refresh_server_info(sess_snapshot)
        .await
        .is_ok()
    {
        let mut live = state.session.lock().await;
        if live.is_authenticated() {
            merge_refreshed_server_info(&mut live, sess_snapshot);
            let _ = live.save_to_file(&state.paths.session_file());
        }
    }
}

async fn load_approved_quick_message_image(
    state: &State<'_, AppState>,
    raw_path: &str,
) -> Result<(String, Vec<u8>), String> {
    let trimmed = raw_path.trim();
    let canonical = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, Path::new(trimmed))?
    };
    let file_name = canonical
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("quick_message.jpg")
        .to_string();
    let meta = std::fs::metadata(&canonical)
        .map_err(|e| format!("Không thể đọc thông tin tệp ảnh: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn được chọn không phải tệp hợp lệ".into());
    }
    if meta.len() == 0 {
        return Err("Tệp ảnh trống".into());
    }
    if meta.len() > quick_messages::MAX_QUICK_MESSAGE_PHOTO_BYTES as u64 {
        return Err("Ảnh đính kèm tin nhắn nhanh vượt quá giới hạn 10 MB".into());
    }
    let bytes = tokio::task::spawn_blocking(move || std::fs::read(&canonical))
        .await
        .map_err(|e| format!("Không thể đọc tệp ảnh: {e}"))?
        .map_err(|e| format!("Không thể đọc tệp ảnh: {e}"))?;
    Ok((file_name, bytes))
}

#[tauri::command]
pub(crate) async fn quick_messages_list(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<QuickMessageListDto, String> {
    let cached = {
        let store = state.store.lock().await;
        store
            .get_quick_messages()
            .unwrap_or(QuickMessageListDto {
                version: 0,
                items: Vec::new(),
            })
    };
    let (mut sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Ok(cached);
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };

    ensure_quick_message_host(&state, &mut sess_snapshot).await;
    let force = force_refresh.unwrap_or(false);
    let req_version = if force { 0 } else { cached.version };

    match quick_messages::fetch_quick_messages(&sess_snapshot, req_version).await {
        Ok(quick_messages::QuickMessagesFetchOutcome::Updated(list)) => {
            let stored = {
                let mut store = state.store.lock().await;
                store
                    .replace_quick_messages(&list)
                    .map_err(|e| e.to_string())?;
                store.get_quick_messages().unwrap_or(list)
            };
            let _ = app.emit("core://quick-messages-updated", &stored);
            Ok(stored)
        }
        Ok(quick_messages::QuickMessagesFetchOutcome::UpToDate) => Ok(cached),
        Err(e) => {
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
            if !force && (cached.version > 0 || !cached.items.is_empty()) {
                return Ok(cached);
            }
            Err(format!("Không thể tải danh sách tin nhắn nhanh: {e}"))
        }
    }
}

#[tauri::command]
pub(crate) async fn quick_message_create(
    app: AppHandle,
    state: State<'_, AppState>,
    keyword: String,
    title: String,
    image_path: Option<String>,
) -> Result<QuickMessageItemDto, String> {
    let has_image = image_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|p| !p.is_empty());
    let clean_kw = quick_messages::normalize_and_validate_keyword(&keyword)
        .map_err(|e| e.to_string())?;
    let clean_title = quick_messages::validate_quick_message_body(&title, has_image)
        .map_err(|e| e.to_string())?;

    let (mut sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };

    {
        let store = state.store.lock().await;
        if let Ok(existing) = store.get_quick_messages() {
            if existing.items.len() >= quick_messages::MAX_QUICK_MESSAGES {
                return Err(format!(
                    "Đã đạt giới hạn tối đa {} mẫu tin nhắn nhanh",
                    quick_messages::MAX_QUICK_MESSAGES
                ));
            }
        }
    }

    ensure_quick_message_host(&state, &mut sess_snapshot).await;

    let mut media_items = Vec::new();
    if let Some(raw_path) = image_path.as_deref().map(str::trim).filter(|p| !p.is_empty()) {
        let (file_name, bytes) = load_approved_quick_message_image(&state, raw_path).await?;
        let uploaded = match quick_messages::upload_quick_message_photo(
            &sess_snapshot,
            &file_name,
            &bytes,
        )
        .await
        {
            Ok(item) => item,
            Err(e) => {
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
                return Err(format!("Không thể tải ảnh tin nhắn nhanh: {e}"));
            }
        };
        media_items.push(uploaded);
    }

    let (created, version) = match quick_messages::create_quick_message(
        &sess_snapshot,
        &clean_kw,
        &clean_title,
        &media_items,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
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
            return Err(e.to_string());
        }
    };

    let updated_list = {
        let mut store = state.store.lock().await;
        let _ = store.upsert_quick_message_items(std::slice::from_ref(&created), version);
        store.get_quick_messages().ok()
    };
    if let Some(list) = updated_list {
        let _ = app.emit("core://quick-messages-updated", &list);
    }
    Ok(created)
}

#[tauri::command]
pub(crate) async fn quick_message_update(
    app: AppHandle,
    state: State<'_, AppState>,
    item_id: i64,
    keyword: String,
    title: String,
    image_path: Option<String>,
    keep_existing_media: Option<bool>,
) -> Result<QuickMessageItemDto, String> {
    if item_id <= 0 {
        return Err("Mã mẫu tin nhắn nhanh không hợp lệ".into());
    }
    let (mut sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };

    let raw_image_path = image_path
        .as_deref()
        .map(str::trim)
        .filter(|p| !p.is_empty());

    let mut media_items = if raw_image_path.is_some() {
        Vec::new()
    } else if keep_existing_media.unwrap_or(false) {
        let store = state.store.lock().await;
        store
            .get_quick_message_by_id(item_id)
            .ok()
            .flatten()
            .map(|it| it.media_items)
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    let will_have_media = raw_image_path.is_some() || !media_items.is_empty();
    let clean_kw = quick_messages::normalize_and_validate_keyword(&keyword)
        .map_err(|e| e.to_string())?;
    let clean_title = quick_messages::validate_quick_message_body(&title, will_have_media)
        .map_err(|e| e.to_string())?;

    ensure_quick_message_host(&state, &mut sess_snapshot).await;

    if let Some(img_path) = raw_image_path {
        let (file_name, bytes) = load_approved_quick_message_image(&state, img_path).await?;
        let uploaded = match quick_messages::upload_quick_message_photo(
            &sess_snapshot,
            &file_name,
            &bytes,
        )
        .await
        {
            Ok(item) => item,
            Err(e) => {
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
                return Err(format!("Không thể tải ảnh tin nhắn nhanh: {e}"));
            }
        };
        media_items.push(uploaded);
    }

    let (updated, version) = match quick_messages::update_quick_message(
        &sess_snapshot,
        item_id,
        &clean_kw,
        &clean_title,
        &media_items,
    )
    .await
    {
        Ok(res) => res,
        Err(e) => {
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
            return Err(e.to_string());
        }
    };

    let updated_list = {
        let mut store = state.store.lock().await;
        let _ = store.upsert_quick_message_items(std::slice::from_ref(&updated), version);
        store.get_quick_messages().ok()
    };
    if let Some(list) = updated_list {
        let _ = app.emit("core://quick-messages-updated", &list);
    }
    Ok(updated)
}

#[tauri::command]
pub(crate) async fn quick_message_delete(
    app: AppHandle,
    state: State<'_, AppState>,
    item_ids: Vec<i64>,
) -> Result<QuickMessageListDto, String> {
    let clean_ids: Vec<i64> = item_ids.into_iter().filter(|&id| id > 0).collect();
    if clean_ids.is_empty() {
        return Err("Chưa chọn mẫu tin nhắn nhanh cần xóa".into());
    }
    let (mut sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };

    ensure_quick_message_host(&state, &mut sess_snapshot).await;

    let (deleted_ids, version) =
        match quick_messages::delete_quick_messages(&sess_snapshot, &clean_ids).await {
            Ok(res) => res,
            Err(e) => {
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
                return Err(e.to_string());
            }
        };

    let updated_list = {
        let mut store = state.store.lock().await;
        let _ = store.delete_quick_message_items(&deleted_ids, version);
        store
            .get_quick_messages()
            .unwrap_or(QuickMessageListDto {
                version: version.unwrap_or(0),
                items: Vec::new(),
            })
    };
    let _ = app.emit("core://quick-messages-updated", &updated_list);
    Ok(updated_list)
}

#[tauri::command]
pub(crate) async fn autodelete_get_convers(
    app: AppHandle,
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<HashMap<String, i64>, String> {
    let cached = {
        let store = state.store.lock().await;
        store.list_thread_ttls().unwrap_or_default()
    };
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Ok(cached);
        }
        (sess.clone_shallow(), state.account.current_epoch())
    };

    let force = force_refresh.unwrap_or(false);
    match autodelete::get_autodelete_convers(&sess_snapshot).await {
        Ok(remote_map) => {
            let (changed, mut result_map) = {
                let mut store = state.store.lock().await;
                let changed = store.sync_threads_ttl_map(&remote_map).unwrap_or_default();
                let stored = store.list_thread_ttls().unwrap_or_default();
                (changed, stored)
            };
            for (k, v) in remote_map {
                if v > 0
                    && !result_map.contains_key(&k)
                    && !result_map.contains_key(&format!("g{k}"))
                {
                    result_map.insert(k, v);
                }
            }
            if !changed.is_empty() {
                let mut ops = Vec::with_capacity(changed.len());
                for (tid, ttl_ms) in changed {
                    let _ = app.emit(
                        "core://thread-ttl-updated",
                        serde_json::json!({
                            "thread_id": tid,
                            "ttl_ms": ttl_ms,
                        }),
                    );
                    ops.push(CoreDeltaOp::ThreadPatch {
                        thread_id: tid,
                        patch: ThreadDeltaPatch {
                            ttl_ms: Some(ttl_ms),
                            ..Default::default()
                        },
                    });
                }
                emit_core_delta(&app, &state, ops);
            }
            Ok(result_map)
        }
        Err(e) => {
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
            if !force {
                return Ok(cached);
            }
            Err(format!("Không thể tải cài đặt tin nhắn tự xóa: {e}"))
        }
    }
}

#[tauri::command]
pub(crate) async fn thread_set_ttl(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    ttl_ms: i64,
) -> Result<ThreadDto, String> {
    let valid_ttl = autodelete::validate_ttl_ms(ttl_ms).map_err(|e| e.to_string())?;
    let trimmed_id = thread_id.trim().to_string();
    if trimmed_id.is_empty() {
        return Err("Mã hội thoại không hợp lệ".into());
    }

    let (sess_snapshot, send2me_id, auth_epoch) = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Err("Chưa đăng nhập".into());
        }
        (
            sess.clone_shallow(),
            sess.profile.send2me_id.clone(),
            state.account.current_epoch(),
        )
    };

    let existing_thread = {
        let store = state.store.lock().await;
        store.get_thread_by_id(&trimmed_id).ok().flatten()
    };

    let kind = existing_thread.as_ref().map(|t| t.kind).unwrap_or_else(|| {
        if trimmed_id.starts_with('g') || trimmed_id.starts_with("group_") {
            ThreadKind::Group
        } else {
            ThreadKind::Direct
        }
    });
    if kind == ThreadKind::Cloud || (!send2me_id.is_empty() && trimmed_id == send2me_id) {
        return Err("Không hỗ trợ tin nhắn tự xóa cho Cloud của tôi".into());
    }

    if let Err(e) =
        autodelete::update_autodelete_convers(&sess_snapshot, &trimmed_id, kind, valid_ttl).await
    {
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
        return Err(e.to_string());
    }

    let updated = {
        let store = state.store.lock().await;
        let _ = store.set_thread_ttl(&trimmed_id, valid_ttl);
        store
            .get_thread_by_id(&trimmed_id)
            .ok()
            .flatten()
            .unwrap_or_else(|| ThreadDto {
                id: trimmed_id.clone(),
                title: trimmed_id.clone(),
                original_name: String::new(),
                alias: String::new(),
                avatar: String::new(),
                kind,
                last_preview: String::new(),
                last_ts: 0,
                unread_count: 0,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
                is_hidden: false,
                is_low_priority: false,
                ttl_ms: valid_ttl,
                birthday_sdob: String::new(),
            })
    };

    let _ = app.emit(
        "core://thread-ttl-updated",
        serde_json::json!({
            "thread_id": updated.id,
            "ttl_ms": updated.ttl_ms,
        }),
    );
    emit_core_delta(
        &app,
        &state,
        vec![CoreDeltaOp::ThreadPatch {
            thread_id: updated.id.clone(),
            patch: ThreadDeltaPatch {
                ttl_ms: Some(updated.ttl_ms),
                ..Default::default()
            },
        }],
    );

    Ok(updated)
}

const BANK_ACCOUNTS_META_KEY: &str = "bank_accounts_v1";
const MAX_SAVED_BANK_ACCOUNTS: usize = 30;

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, PartialEq, Eq)]
pub(crate) struct BankAccountItemDto {
    pub id: String,
    pub bank_bin: String,
    pub bank_code: String,
    pub bank_name: String,
    pub account_number: String,
    #[serde(default)]
    pub account_holder: String,
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub default_memo: String,
    #[serde(default)]
    pub is_default: bool,
    #[serde(default)]
    pub updated_at: i64,
}

pub(crate) fn validate_and_normalize_bank_accounts(
    items: Vec<BankAccountItemDto>,
) -> Result<Vec<BankAccountItemDto>, String> {
    if items.len() > MAX_SAVED_BANK_ACCOUNTS {
        return Err(format!(
            "Chỉ lưu được tối đa {MAX_SAVED_BANK_ACCOUNTS} tài khoản ngân hàng"
        ));
    }
    let mut normalized = Vec::with_capacity(items.len());
    let mut seen_keys = std::collections::HashSet::new();
    let mut default_assigned = false;
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);

    for item in items {
        let bin = item.bank_bin.trim().to_string();
        if bin.len() != 6 || !bin.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Mã BIN ngân hàng không hợp lệ (cần đúng 6 chữ số)".into());
        }
        let acct: String = item
            .account_number
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .take(32)
            .collect();
        if acct.is_empty() {
            return Err("Số tài khoản không được để trống".into());
        }
        let dedup_key = format!("{bin}:{acct}").to_ascii_lowercase();
        if !seen_keys.insert(dedup_key) {
            continue;
        }
        let bank_code: String = item.bank_code.trim().chars().take(24).collect();
        let bank_name: String = item.bank_name.trim().chars().take(120).collect();
        if bank_code.is_empty() || bank_name.is_empty() {
            return Err("Tên ngân hàng không được để trống".into());
        }
        let account_holder: String = item.account_holder.trim().chars().take(80).collect();
        let label: String = item.label.trim().chars().take(60).collect();
        let default_memo: String = item.default_memo.trim().chars().take(100).collect();
        let id = {
            let trimmed = item.id.trim();
            if trimmed.is_empty() {
                format!("bank_{bin}_{}", normalized.len() + 1)
            } else {
                trimmed.chars().take(64).collect()
            }
        };
        let is_default = if item.is_default && !default_assigned {
            default_assigned = true;
            true
        } else {
            false
        };
        let updated_at = if item.updated_at > 0 {
            item.updated_at
        } else {
            now_ms
        };
        normalized.push(BankAccountItemDto {
            id,
            bank_bin: bin,
            bank_code,
            bank_name,
            account_number: acct,
            account_holder,
            label,
            default_memo,
            is_default,
            updated_at,
        });
    }

    if !normalized.is_empty() && !default_assigned {
        normalized[0].is_default = true;
    }
    Ok(normalized)
}

#[tauri::command]
pub(crate) async fn bank_accounts_list(
    state: State<'_, AppState>,
) -> Result<Vec<BankAccountItemDto>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let store = state.store.lock().await;
    let raw = store
        .get_meta_string(BANK_ACCOUNTS_META_KEY)
        .map_err(|e| e.to_string())?;
    match raw {
        Some(json_str) if !json_str.trim().is_empty() => {
            let parsed: Vec<BankAccountItemDto> =
                serde_json::from_str(&json_str).unwrap_or_default();
            Ok(parsed)
        }
        _ => Ok(Vec::new()),
    }
}

#[tauri::command]
pub(crate) async fn bank_accounts_save(
    state: State<'_, AppState>,
    items: Vec<BankAccountItemDto>,
) -> Result<Vec<BankAccountItemDto>, String> {
    ensure_not_passcode_locked(&state.passcode_locked)?;
    let normalized = validate_and_normalize_bank_accounts(items)?;
    let serialized = serde_json::to_string(&normalized).map_err(|e| e.to_string())?;
    let store = state.store.lock().await;
    store
        .set_meta_string(BANK_ACCOUNTS_META_KEY, &serialized)
        .map_err(|e| e.to_string())?;
    Ok(normalized)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn merge_refreshed_server_info_preserves_live_auth_tokens_and_merges_domains_and_limits() {
        let mut live = Session::new().unwrap();
        live.set_zpw_sek("live-sek-token".into());
        live.secret_key = Some(vec![7u8; 16]);
        live.profile.uid = "100001".into();
        live.domains.service_map_candidates.insert(
            "custom_live".into(),
            vec!["https://custom-live.chat.zalo.me".into()],
        );

        let mut refreshed = Session::new().unwrap();
        refreshed.set_zpw_sek("stale-sek-token".into());
        refreshed.secret_key = Some(vec![9u8; 16]);
        refreshed.domains.photo = "https://up-photo-wpa.chat.zalo.me".into();
        refreshed.domains.service_map_candidates.insert(
            "up_file".into(),
            vec!["https://up-photo-wpa.chat.zalo.me".into()],
        );
        refreshed.sharefile_limits.max_size_photo_mb = 25;
        refreshed.sharefile_limits.enable_new_endpoint_upload_photo = true;
        refreshed.sharefile_limits.chunk_size_bytes = 256_000;

        merge_refreshed_server_info(&mut live, &refreshed);

        assert_eq!(live.zpw_sek.as_deref(), Some("live-sek-token"));
        assert_eq!(live.secret_key.as_deref(), Some(&[7u8; 16][..]));
        assert_eq!(live.profile.uid, "100001");
        assert_eq!(live.domains.photo, "https://up-photo-wpa.chat.zalo.me");
        assert!(live.domains.service_map_candidates.contains_key("up_file"));
        assert!(live
            .domains
            .service_map_candidates
            .contains_key("custom_live"));
        assert_eq!(live.sharefile_limits.max_size_photo_mb, 25);
        assert!(live.sharefile_limits.enable_new_endpoint_upload_photo);
        assert_eq!(live.sharefile_limits.chunk_size_bytes, 256_000);
    }

    #[test]
    fn resolve_quote_send_meta_and_delete_owner_id_work_for_stored_and_fallback_inputs() {
        let mut quoted = MessageDto {
            msg_id: "7001".into(),
            cli_msg_id: Some("1796000000001".into()),
            thread_id: "999".into(),
            sender_id: "999".into(),
            sender_name: "An".into(),
            text: "[Hình ảnh]".into(),
            msg_type: "chat.photo".into(),
            ts: 1_796_000_000_001,
            is_outgoing: false,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: Some("https://f5-zpg-r.zdn.vn/a.jpg".into()),
            attachment_name: Some("a.jpg".into()),
            ..Default::default()
        };

        let (mt, att) = resolve_quote_send_meta(
            &quoted,
            Some("chat.text"),
            Some(r#"{"href":"https://f5-zpg-r.zdn.vn/a.jpg"}"#),
        );
        assert_eq!(mt.as_deref(), Some("chat.photo"));
        assert_eq!(
            att.as_deref(),
            Some(r#"{"href":"https://f5-zpg-r.zdn.vn/a.jpg"}"#)
        );

        quoted.msg_type = "chat.text".into();
        let (mt2, att2) = resolve_quote_send_meta(&quoted, Some("chat.file"), Some("not-json"));
        assert_eq!(mt2.as_deref(), Some("chat.file"));
        assert!(att2.is_none());

        assert_eq!(
            resolve_delete_owner_id(Some("me"), true, "999", ThreadKind::Direct, "12345"),
            "12345"
        );
        assert_eq!(
            resolve_delete_owner_id(Some("999"), false, "999", ThreadKind::Direct, "12345"),
            "999"
        );
        assert_eq!(
            resolve_delete_owner_id(None, false, "999", ThreadKind::Direct, "12345"),
            "999"
        );
        assert_eq!(
            resolve_delete_owner_id(Some("555"), false, "g2002", ThreadKind::Group, "12345"),
            "555"
        );
    }

    #[test]
    fn shift_text_styles_for_trimmed_text_shifts_clamps_and_sanitizes() {
        let raw = "  Hello World  ";
        let trimmed = raw.trim();
        let styles = vec![
            TextStyleSpanDto {
                start: 0,
                len: 2,
                st: "b".into(),
            },
            TextStyleSpanDto {
                start: 1,
                len: 6,
                st: "b,c_DB342E,bad_tok".into(),
            },
            TextStyleSpanDto {
                start: 8,
                len: 7,
                st: "i,f_18".into(),
            },
        ];
        let out = shift_text_styles_for_trimmed_text(raw, trimmed, Some(styles)).unwrap();
        assert_eq!(
            out,
            vec![
                TextStyleSpanDto {
                    start: 0,
                    len: 5,
                    st: "b,c_db342e".into(),
                },
                TextStyleSpanDto {
                    start: 6,
                    len: 5,
                    st: "i,f_18".into(),
                },
            ]
        );
    }

    #[test]
    fn persist_recovered_last_messages_closes_preview_gap_and_dedupes_synthetic_reminder() {
        let dir = std::env::temp_dir().join(format!(
            "teza_chat_recover_last_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        let db_path = dir.join("history.db");
        let mut store = MessageStore::open(&db_path).expect("open store");

        store
            .upsert_thread(&ThreadDto {
                id: "dm-777".into(),
                title: "Minh".into(),
                original_name: String::new(),
                alias: String::new(),
                avatar: String::new(),
                kind: ThreadKind::Direct,
                last_preview: "Nhắc hẹn: Họp giao ban".into(),
                last_ts: 1_765_200_050_000,
                unread_count: 1,
                is_pinned: false,
                is_muted: false,
                last_read_in_ts: 0,
                peer_read_ts: 0,
                muted_until_ts: 0,
                is_archived: false,
                is_hidden: false,
                is_low_priority: false,
                ttl_ms: 0,
                birthday_sdob: String::new(),
            })
            .unwrap();
        store
            .upsert_message(&MessageDto {
                msg_id: "rem-9901".into(),
                cli_msg_id: None,
                thread_id: "dm-777".into(),
                sender_id: "me-1".into(),
                sender_name: "Bạn".into(),
                text: "Nhắc hẹn: Họp giao ban".into(),
                msg_type: "chat.reminder".into(),
                ts: 1_765_200_045_000,
                is_outgoing: true,
                attachment_name: Some(
                    r#"teza-reminder:{"title":"Họp giao ban","startTime":1765210000000,"repeat":0,"reminderId":"9901"}"#
                        .into(),
                ),
                ..Default::default()
            })
            .unwrap();
        assert!(store.has_thread_preview_message_gap("dm-777").unwrap());

        let recovered_real = MessageDto {
            msg_id: "8548200009901".into(),
            cli_msg_id: None,
            thread_id: "dm-777".into(),
            sender_id: "me-1".into(),
            sender_name: "Bạn".into(),
            text: "Nhắc hẹn: Họp giao ban".into(),
            msg_type: "chat.reminder".into(),
            ts: 1_765_200_050_000,
            is_outgoing: true,
            attachment_name: Some(
                r#"teza-reminder:{"title":"Họp giao ban","startTime":0,"repeat":0,"reminderId":"9901"}"#
                    .into(),
            ),
            ..Default::default()
        };

        let persisted = persist_recovered_last_messages(&mut store, &[recovered_real]);
        assert_eq!(persisted.len(), 1);
        assert_eq!(persisted[0].msg_id, "8548200009901");
        assert!(
            persisted[0]
                .attachment_name
                .as_deref()
                .is_some_and(|s| s.contains("1765210000000")),
            "dedupe should preserve synthetic reminder startTime metadata"
        );
        assert!(store.get_message("dm-777", "rem-9901").unwrap().is_none());
        assert!(!store.has_thread_preview_message_gap("dm-777").unwrap());

        drop(store);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ensure_not_passcode_locked_blocks_sending_while_locked() {
        let locked = AtomicBool::new(false);
        assert!(ensure_not_passcode_locked(&locked).is_ok());

        locked.store(true, Ordering::Relaxed);
        let err = ensure_not_passcode_locked(&locked).unwrap_err();
        assert_eq!(
            err,
            "Ứng dụng đang bị khóa bằng mật khẩu. Vui lòng mở khóa trước khi gửi tin nhắn."
        );

        locked.store(false, Ordering::Relaxed);
        assert!(ensure_not_passcode_locked(&locked).is_ok());
    }

    #[test]
    fn bank_accounts_validation_sanitizes_dedupes_enforces_single_default_and_bounds() {
        let valid = validate_and_normalize_bank_accounts(vec![
            BankAccountItemDto {
                id: "b1".into(),
                bank_bin: "970422".into(),
                bank_code: "MB".into(),
                bank_name: "MB Bank".into(),
                account_number: "0987-654 321".into(),
                account_holder: "  Nguyen Van A ".into(),
                label: " Ca nhan ".into(),
                default_memo: " Thanh toan ".into(),
                is_default: true,
                updated_at: 100,
            },
            BankAccountItemDto {
                id: "b1_dup".into(),
                bank_bin: "970422".into(),
                bank_code: "MB".into(),
                bank_name: "MB Bank".into(),
                account_number: "0987654321".into(),
                account_holder: "Dup".into(),
                label: "".into(),
                default_memo: "".into(),
                is_default: true,
                updated_at: 101,
            },
            BankAccountItemDto {
                id: "b2".into(),
                bank_bin: "970436".into(),
                bank_code: "VCB".into(),
                bank_name: "Vietcombank".into(),
                account_number: "0011001234567".into(),
                account_holder: "CONG TY ABC".into(),
                label: "Cong ty".into(),
                default_memo: "".into(),
                is_default: true,
                updated_at: 102,
            },
        ])
        .unwrap();

        assert_eq!(valid.len(), 2);
        assert_eq!(valid[0].account_number, "0987654321");
        assert_eq!(valid[0].account_holder, "Nguyen Van A");
        assert!(valid[0].is_default);
        assert!(!valid[1].is_default);

        let bad_bin = validate_and_normalize_bank_accounts(vec![BankAccountItemDto {
            id: "bad".into(),
            bank_bin: "12345".into(),
            bank_code: "MB".into(),
            bank_name: "MB Bank".into(),
            account_number: "123456".into(),
            account_holder: "".into(),
            label: "".into(),
            default_memo: "".into(),
            is_default: false,
            updated_at: 0,
        }]);
        assert!(bad_bin.is_err());

        let too_many: Vec<BankAccountItemDto> = (0..31)
            .map(|i| BankAccountItemDto {
                id: format!("id_{i}"),
                bank_bin: "970422".into(),
                bank_code: "MB".into(),
                bank_name: "MB Bank".into(),
                account_number: format!("100000{i}"),
                account_holder: "".into(),
                label: "".into(),
                default_memo: "".into(),
                is_default: false,
                updated_at: 0,
            })
            .collect();
        assert!(validate_and_normalize_bank_accounts(too_many).is_err());
    }
}
