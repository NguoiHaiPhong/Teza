//! User profiles, phone lookup, friend requests/blocking, and group membership commands.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, State};
use tokio::sync::Mutex;
use zalo_core::chat::parser::clean_group_id;
use zalo_core::chat::threads;
use zalo_core::chat::{
    AddGroupMembersResultDto, FolderFilter, FriendActionResultDto, FriendRequestsListDto,
    KickGroupMembersResultDto, LeaveGroupResultDto, UserProfileDto,
};
use zalo_core::session::Session;
use zalo_core::store::MessageStore;

use crate::runtime::{clear_expired_session, expired_code, AppState, SocialWsEventDto};

#[tauri::command]
pub(crate) async fn user_get_profile(
    state: State<'_, AppState>,
    user_id: String,
) -> Result<UserProfileDto, String> {
    let clean_uid = user_id
        .trim()
        .split('_')
        .next()
        .unwrap_or(user_id.trim())
        .to_string();
    let (known_profiles, group_threads, (msg_count, media_count, last_ts)) = {
        let store = state.store.lock().await;
        let known = store.resolve_known_profiles().unwrap_or_default();
        let groups = store.list_threads(FolderFilter::Group).unwrap_or_default();
        let stats = store
            .thread_interaction_stats(&clean_uid)
            .unwrap_or((0, 0, 0));
        (known, groups, stats)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let mut profile = threads::fetch_user_profile(&sess_snapshot, &user_id, &known_profiles)
        .await
        .map_err(|e| format!("Không tra được thông tin tài khoản: {e}"))?;
    if !profile.is_self && sess_snapshot.is_authenticated() && !group_threads.is_empty() {
        profile.mutual_groups =
            threads::fetch_mutual_groups(&sess_snapshot, &profile.uid, &group_threads).await;
    }
    profile.local_message_count = msg_count;
    profile.local_media_count = media_count;
    profile.last_interaction_ts = last_ts;
    Ok(profile)
}

pub(crate) fn resolve_phone_country_code(country_code: Option<&str>) -> &str {
    country_code
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("84")
}

#[tauri::command]
pub(crate) async fn user_find_by_phone(
    state: State<'_, AppState>,
    phone: String,
    country_code: Option<String>,
) -> Result<UserProfileDto, String> {
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let country = resolve_phone_country_code(country_code.as_deref());
    threads::find_user_by_phone_with_country(&sess_snapshot, &phone, country)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn group_add_members(
    app: AppHandle,
    state: State<'_, AppState>,
    thread_id: String,
    member_ids: Vec<String>,
) -> Result<AddGroupMembersResultDto, String> {
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Ok(AddGroupMembersResultDto {
            added: member_ids,
            pending: Vec::new(),
            failed: Vec::new(),
            message: String::new(),
        });
    }
    match threads::add_group_members(&sess_snapshot, &thread_id, &member_ids).await {
        Ok(res) => Ok(res),
        Err(e) => {
            if let Some(code) = expired_code(&e) {
                let reason =
                    format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
                clear_expired_session(
                    &app,
                    &state.session,
                    Some(&state.ws_task),
                    &state.paths,
                    reason.clone(),
                    true,
                )
                .await;
                return Err(reason);
            }
            Err(format!("Không thêm được thành viên vào nhóm: {e}"))
        }
    }
}

pub(crate) fn validate_social_user_id(raw: &str) -> Result<String, String> {
    let cleaned = raw.trim().split('_').next().unwrap_or("").trim();
    if cleaned.is_empty() {
        return Err("Mã người dùng không hợp lệ".into());
    }
    Ok(cleaned.to_string())
}

pub(crate) fn validate_social_group_id(raw: &str) -> Result<String, String> {
    let cleaned = clean_group_id(raw).trim();
    if cleaned.is_empty() {
        return Err("Mã nhóm không hợp lệ".into());
    }
    Ok(cleaned.to_string())
}

pub(crate) fn normalize_social_member_ids(
    member_ids: &[String],
    self_uid: Option<&str>,
) -> Result<Vec<String>, String> {
    let clean_self = self_uid
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.split('_').next())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut out = Vec::new();
    for raw in member_ids {
        let uid = raw.trim().split('_').next().unwrap_or("").trim();
        if uid.is_empty() {
            continue;
        }
        if clean_self == Some(uid) {
            return Err(
                "Không thể tự xóa chính mình khỏi nhóm — hãy dùng chức năng Rời nhóm.".into(),
            );
        }
        if !out.iter().any(|existing| existing == uid) {
            out.push(uid.to_string());
        }
    }
    if out.is_empty() {
        return Err("Vui lòng chọn ít nhất 1 thành viên".into());
    }
    Ok(out)
}

pub(crate) fn normalize_friend_request_message(message: Option<&str>) -> Option<String> {
    message
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(150).collect())
}

pub(crate) async fn require_authenticated_session(state: &State<'_, AppState>) -> Result<Session, String> {
    let sess = state.session.lock().await;
    if !sess.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    Ok(sess.clone_shallow())
}

pub(crate) async fn map_social_call_error(
    app: &AppHandle,
    state: &State<'_, AppState>,
    err: anyhow::Error,
) -> String {
    if let Some(code) = expired_code(&err) {
        let reason =
            format!("Phiên đăng nhập đã hết hạn (mã {code}). Vui lòng quét lại mã QR.");
        clear_expired_session(
            app,
            &state.session,
            Some(&state.ws_task),
            &state.paths,
            reason.clone(),
            true,
        )
        .await;
        return reason;
    }
    err.to_string()
}

pub(crate) fn spawn_best_effort_threads_refresh(
    app: AppHandle,
    sess_arc: Arc<Mutex<Session>>,
    store_arc: Arc<Mutex<MessageStore>>,
    active_thread_arc: Arc<Mutex<Option<String>>>,
) {
    tauri::async_runtime::spawn(async move {
        let sess_snapshot = {
            let sess = sess_arc.lock().await;
            if !sess.is_authenticated() {
                return;
            }
            sess.clone_shallow()
        };
        if let Ok(remote) = threads::sync_threads_full(&sess_snapshot).await {
            let inserted_last_msgs = {
                let mut store = store_arc.lock().await;
                for t in &remote.threads {
                    let remote_read_authoritative = remote.is_remote_read_authoritative(&t.id);
                    let _ = store.upsert_thread_synced_with_read_state(
                        t,
                        remote.pinned_synced,
                        remote_read_authoritative,
                    );
                }
                store
                    .insert_missing_messages_batch(&remote.last_messages)
                    .unwrap_or_default()
            };
            if !inserted_last_msgs.is_empty() {
                let active_tid = active_thread_arc.lock().await.clone();
                if let Some(active) = active_tid.as_deref() {
                    for msg in &inserted_last_msgs {
                        if msg.thread_id == active {
                            let _ = app.emit("core://message-new", msg);
                        }
                    }
                }
            }
            let _ = app.emit("core://threads-updated", ());
        }
    });
}

#[tauri::command]
pub(crate) async fn friend_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    // Intentionally keep local DM message history intact after unfriending.
    let res = match threads::remove_friend(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_removed".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_send_request(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
    message: Option<String>,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let clean_msg = normalize_friend_request_message(message.as_deref());
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res =
        match threads::send_friend_request(&sess_snapshot, &clean_uid, clean_msg.as_deref()).await {
            Ok(r) => r,
            Err(e) => return Err(map_social_call_error(&app, &state, e).await),
        };
    if res.auto_accepted {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_added".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
        spawn_best_effort_threads_refresh(
            app,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    } else if res.ok && !res.already_friends {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_request_sent".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_accept_request(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res = match threads::accept_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_added".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
        spawn_best_effort_threads_refresh(
            app,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_reject_request(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res = match threads::reject_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_request_rejected".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_undo_request(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res = match threads::undo_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "friend_request_undone".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_list_requests(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<FriendRequestsListDto, String> {
    let sess_snapshot = require_authenticated_session(&state).await?;
    match threads::list_friend_requests(&sess_snapshot).await {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error(&app, &state, e).await),
    }
}

#[tauri::command]
pub(crate) async fn friend_block_user(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res = match threads::block_user(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "user_blocked".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_unblock_user(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res = match threads::unblock_user(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "user_unblocked".to_string(),
                thread_id: None,
                user_id: Some(res.user_id.clone()),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_leave(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    silent: Option<bool>,
) -> Result<LeaveGroupResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let res =
        match threads::leave_group(&sess_snapshot, &clean_gid, silent.unwrap_or(false)).await {
            Ok(r) => r,
            Err(e) => return Err(map_social_call_error(&app, &state, e).await),
        };
    if res.left {
        let mut orphans = {
            let mut store = state.store.lock().await;
            let mut list = store.delete_thread(&res.group_id).unwrap_or_default();
            let raw_trimmed = group_id.trim();
            if !raw_trimmed.is_empty() && raw_trimmed != res.group_id {
                if let Ok(extra) = store.delete_thread(raw_trimmed) {
                    list.extend(extra);
                }
            }
            list
        };
        orphans.sort();
        orphans.dedup();
        {
            let mut active = state.active_thread_id.lock().await;
            if active
                .as_deref()
                .is_some_and(|cur| cur == res.group_id || cur == group_id.trim())
            {
                *active = None;
            }
        }
        if !orphans.is_empty() {
            let vault = state.media_vault.read().await.clone();
            vault.unlink_rel_paths(&orphans).await;
        }
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", ());
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_left".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: None,
                self_removed: true,
            },
        );
        let _ = app.emit("core://threads-updated", ());
        state.gdrive.notify_sync();
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_kick_members(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
) -> Result<KickGroupMembersResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let sess_snapshot = require_authenticated_session(&state).await?;
    let my_uid = (!sess_snapshot.profile.uid.trim().is_empty())
        .then_some(sess_snapshot.profile.uid.as_str());
    let clean_members = normalize_social_member_ids(&member_ids, my_uid)?;
    let res = match threads::kick_group_members(&sess_snapshot, &clean_gid, &clean_members).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error(&app, &state, e).await),
    };
    if !res.removed.is_empty() {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_member_removed".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: res.removed.first().cloned(),
                self_removed: false,
            },
        );
    }
    Ok(res)
}
