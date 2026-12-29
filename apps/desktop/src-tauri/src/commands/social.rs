use std::collections::HashMap;
use std::sync::Arc;

use base64::{engine::general_purpose::STANDARD as B64, Engine};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Mutex;
use zalo_core::chat::groups::{
    self, validate_group_avatar_bytes, validate_group_name, MAX_GROUP_AVATAR_BYTES,
};
use zalo_core::chat::parser::clean_group_id;
use zalo_core::chat::{profile_settings, threads};
use zalo_core::chat::{
    AddGroupMembersResultDto, BlockedUserDto, ContactFriendDto, CreateGroupResultDto, FolderFilter,
    FriendActionResultDto, FriendOnlineStatusDto, FriendRequestsListDto, GroupActionResultDto,
    GroupBlockedMembersListDto, GroupDeputyResultDto, GroupInvitesListDto, GroupLinkDetailDto,
    GroupLinkPreviewDto, GroupSettingsDto, KickGroupMembersResultDto, LeaveGroupResultDto,
    PendingGroupMembersResultDto, ReviewPendingMembersResultDto, ThreadDto, ThreadKind,
    UserProfileDto,
};
use zalo_core::session::Session;
use zalo_core::store::MessageStore;

use crate::commands::media::validate_approved_attachment_path;
use crate::runtime::{
    chrono_now_ms, clear_expired_session, expired_code, AppState, SocialWsEventDto,
};

async fn is_same_social_account(
    state: &AppState,
    expected_epoch: u64,
    expected_uid: &str,
) -> bool {
    if state.account.current_epoch() != expected_epoch || expected_uid.trim().is_empty() {
        return false;
    }
    let sess = state.session.lock().await;
    state.account.current_epoch() == expected_epoch
        && sess.is_authenticated()
        && sess.profile.uid == expected_uid
}

async fn sync_self_profile_to_session_and_emit(
    app: &AppHandle,
    state: &AppState,
    expected_epoch: u64,
    expected_uid: &str,
    profile: &UserProfileDto,
) {
    if state.account.current_epoch() != expected_epoch || expected_uid.trim().is_empty() {
        return;
    }
    let mut sess = state.session.lock().await;
    if state.account.current_epoch() != expected_epoch
        || !sess.is_authenticated()
        || sess.profile.uid != expected_uid
    {
        return;
    }
    let mut changed = false;
    if !profile.display_name.trim().is_empty()
        && sess.profile.display_name != profile.display_name
    {
        sess.profile.display_name = profile.display_name.clone();
        changed = true;
    }
    if !profile.avatar.trim().is_empty() && sess.profile.avatar != profile.avatar {
        sess.profile.avatar = profile.avatar.clone();
        changed = true;
    }
    if changed {
        let _ = sess.save_to_file(&state.paths.session_file());
    }
    drop(sess);
    if state.account.current_epoch() == expected_epoch {
        let _ = app.emit("core://profile-updated", profile);
    }
}

#[tauri::command]
pub(crate) async fn birthday_list_notes(
    state: State<'_, AppState>,
) -> Result<Vec<zalo_core::store::ContactBirthdayNoteDto>, String> {
    let store = state.store.lock().await;
    store
        .list_contact_birthday_notes()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn birthday_set_note(
    state: State<'_, AppState>,
    thread_id: String,
    birthday_md: String,
    note: Option<String>,
) -> Result<Option<zalo_core::store::ContactBirthdayNoteDto>, String> {
    let store = state.store.lock().await;
    store
        .set_contact_birthday_note(&thread_id, &birthday_md, note.as_deref().unwrap_or(""))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn profile_update(
    app: AppHandle,
    state: State<'_, AppState>,
    name: String,
    gender: i32,
    dob: String,
) -> Result<UserProfileDto, String> {
    let (clean_name, valid_gender, clean_dob) =
        profile_settings::validate_profile_update(&name, gender, &dob)
            .map_err(|e| e.to_string())?;
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    let expected_uid = sess_snapshot.profile.uid.clone();
    if let Err(e) =
        profile_settings::update_self_profile(&sess_snapshot, &clean_name, valid_gender, &clean_dob)
            .await
    {
        return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await);
    }
    let mut refreshed = match profile_settings::fetch_self_profile_me_v2(&sess_snapshot).await {
        Ok(p) => p,
        Err(_) => {
            let known = HashMap::new();
            let mut fallback = threads::build_user_profile_dto(
                &sess_snapshot.profile.uid,
                None,
                &sess_snapshot.profile.uid,
                &clean_name,
                &sess_snapshot.profile.avatar,
                &known,
            );
            fallback.gender = Some(valid_gender as u8);
            fallback.sdob = threads::format_iso_dob_to_sdob(&clean_dob).unwrap_or_else(|| clean_dob.clone());
            fallback.is_self = true;
            fallback
        }
    };
    refreshed.display_name = clean_name;
    refreshed.gender = Some(valid_gender as u8);
    if !threads::is_valid_full_calendar_sdob(&refreshed.sdob) {
        if let Some(formatted) = threads::format_iso_dob_to_sdob(&clean_dob) {
            refreshed.sdob = formatted;
        }
    }
    refreshed.is_self = true;
    sync_self_profile_to_session_and_emit(&app, &state, auth_epoch, &expected_uid, &refreshed).await;
    Ok(refreshed)
}

#[tauri::command]
pub(crate) async fn profile_update_status(
    app: AppHandle,
    state: State<'_, AppState>,
    status: String,
) -> Result<UserProfileDto, String> {
    let _ = profile_settings::build_profile_status_payload(&status).map_err(|e| e.to_string())?;
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    let expected_uid = sess_snapshot.profile.uid.clone();
    if let Err(e) = profile_settings::update_self_status(&sess_snapshot, &status).await {
        return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await);
    }
    let mut refreshed = match profile_settings::fetch_self_profile_me_v2(&sess_snapshot).await {
        Ok(p) => p,
        Err(_) => {
            let known = HashMap::new();
            let mut fallback = threads::build_user_profile_dto(
                &sess_snapshot.profile.uid,
                None,
                &sess_snapshot.profile.uid,
                &sess_snapshot.profile.display_name,
                &sess_snapshot.profile.avatar,
                &known,
            );
            fallback.is_self = true;
            fallback
        }
    };
    refreshed.status = status.trim().to_string();
    refreshed.is_self = true;
    sync_self_profile_to_session_and_emit(&app, &state, auth_epoch, &expected_uid, &refreshed).await;
    Ok(refreshed)
}

#[tauri::command]
pub(crate) async fn profile_upload_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    image_path: String,
) -> Result<UserProfileDto, String> {
    let trimmed_path = image_path.trim();
    if trimmed_path.is_empty() {
        return Err("Đường dẫn ảnh đại diện không hợp lệ".into());
    }
    let canonical_path = {
        let approved = state
            .approved_attachment_paths
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        validate_approved_attachment_path(&approved, std::path::Path::new(trimmed_path))?
    };
    let meta = tokio::fs::metadata(&canonical_path)
        .await
        .map_err(|e| format!("Không đọc được tệp ảnh đại diện: {e}"))?;
    if !meta.is_file() {
        return Err("Đường dẫn ảnh đại diện không phải tệp hợp lệ".into());
    }
    if meta.len() > MAX_GROUP_AVATAR_BYTES as u64 {
        return Err("Ảnh đại diện vượt quá giới hạn 10 MB".into());
    }
    let bytes = tokio::fs::read(&canonical_path)
        .await
        .map_err(|e| format!("Không đọc được dữ liệu ảnh đại diện: {e}"))?;
    let file_name = canonical_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("avatar.jpg")
        .to_string();
    let auth_epoch = state.account.current_epoch();
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    if !sess_snapshot.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    let expected_uid = sess_snapshot.profile.uid.clone();
    let profile = match profile_settings::upload_self_avatar(&sess_snapshot, &file_name, &bytes).await
    {
        Ok(p) => p,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    sync_self_profile_to_session_and_emit(&app, &state, auth_epoch, &expected_uid, &profile).await;
    Ok(profile)
}

#[tauri::command]
pub(crate) async fn user_get_profile(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<UserProfileDto, String> {
    let auth_epoch = state.account.current_epoch();
    let clean_uid = user_id
        .trim()
        .split('_')
        .next()
        .unwrap_or(user_id.trim())
        .to_string();
    let (known_profiles, known_aliases, group_threads, (msg_count, media_count, last_ts)) = {
        let store = state.store.lock().await;
        let known = store.resolve_known_profiles().unwrap_or_default();
        let aliases = store.resolve_known_aliases().unwrap_or_default();
        let groups = store.list_threads(FolderFilter::Group).unwrap_or_default();
        let stats = store
            .thread_interaction_stats(&clean_uid)
            .unwrap_or((0, 0, 0));
        (known, aliases, groups, stats)
    };
    let sess_snapshot = {
        let sess = state.session.lock().await;
        sess.clone_shallow()
    };
    let self_uid_clean = sess_snapshot
        .profile
        .uid
        .trim()
        .split('_')
        .next()
        .unwrap_or(sess_snapshot.profile.uid.trim());
    let is_self_query = sess_snapshot.is_authenticated()
        && !self_uid_clean.is_empty()
        && clean_uid == self_uid_clean;
    let mut profile = if is_self_query {
        match profile_settings::fetch_self_profile_me_v2(&sess_snapshot).await {
            Ok(p) => p,
            Err(_) => threads::fetch_user_profile(&sess_snapshot, &user_id, &known_profiles)
                .await
                .map_err(|e| format!("Không tra được thông tin tài khoản: {e}"))?,
        }
    } else {
        threads::fetch_user_profile(&sess_snapshot, &user_id, &known_profiles)
            .await
            .map_err(|e| format!("Không tra được thông tin tài khoản: {e}"))?
    };
    if !profile.is_self {
        if let Some(alias) = known_aliases
            .get(&clean_uid)
            .or_else(|| known_aliases.get(&profile.uid))
        {
            let clean_alias = alias.trim();
            if !clean_alias.is_empty() {
                if profile.zalo_name.trim().is_empty()
                    && !profile.display_name.trim().is_empty()
                    && profile.display_name.trim() != clean_alias
                {
                    profile.zalo_name = profile.display_name.clone();
                }
                profile.display_name = clean_alias.to_string();
            }
        }
    }
    if !profile.is_self && !profile.sdob.trim().is_empty() {
        let store = state.store.lock().await;
        let _ = store.update_thread_birthday_sdob(&profile.uid, &profile.sdob);
        if clean_uid != profile.uid {
            let _ = store.update_thread_birthday_sdob(&clean_uid, &profile.sdob);
        }
    }
    if !profile.is_self && sess_snapshot.is_authenticated() && !group_threads.is_empty() {
        profile.mutual_groups =
            threads::fetch_mutual_groups(&sess_snapshot, &profile.uid, &group_threads).await;
    }
    profile.local_message_count = msg_count;
    profile.local_media_count = media_count;
    profile.last_interaction_ts = last_ts;
    if is_self_query {
        let name_usable = !profile.display_name.trim().is_empty()
            && profile.display_name.trim() != self_uid_clean;
        let avatar_usable = !profile.avatar.trim().is_empty();
        let needs_sync = (name_usable && sess_snapshot.profile.display_name != profile.display_name)
            || (avatar_usable && sess_snapshot.profile.avatar != profile.avatar);
        if needs_sync {
            sync_self_profile_to_session_and_emit(
                &app,
                &state,
                auth_epoch,
                &sess_snapshot.profile.uid,
                &profile,
            )
            .await;
        }
    }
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
    let (sess_snapshot, auth_epoch) = {
        let sess = state.session.lock().await;
        (sess.clone_shallow(), state.account.current_epoch())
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
                    Some(auth_epoch),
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

pub(crate) async fn require_authenticated_session(
    state: &State<'_, AppState>,
) -> Result<(Session, u64), String> {
    let sess = state.session.lock().await;
    if !sess.is_authenticated() {
        return Err("Chưa đăng nhập".into());
    }
    let auth_epoch = state.account.current_epoch();
    Ok((sess.clone_shallow(), auth_epoch))
}

pub(crate) async fn map_social_call_error_for_epoch(
    app: &AppHandle,
    state: &State<'_, AppState>,
    expected_epoch: u64,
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
            Some(expected_epoch),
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
    auth_epoch: u64,
    sess_arc: Arc<Mutex<Session>>,
    store_arc: Arc<Mutex<MessageStore>>,
    active_thread_arc: Arc<Mutex<Option<String>>>,
) {
    tauri::async_runtime::spawn(async move {
        let is_same_epoch = || {
            app.try_state::<AppState>()
                .is_some_and(|st| st.account.current_epoch() == auth_epoch)
        };
        if !is_same_epoch() {
            return;
        }
        let sync_lock = app
            .try_state::<AppState>()
            .map(|st| st.account.threads_sync_lock.clone());
        let _sync_guard = match sync_lock {
            Some(ref lock) => Some(lock.lock().await),
            None => None,
        };
        if !is_same_epoch() {
            return;
        }
        let sync_started_at = std::time::Instant::now();
        let sess_snapshot = {
            let sess = sess_arc.lock().await;
            if !is_same_epoch() || !sess.is_authenticated() {
                return;
            }
            sess.clone_shallow()
        };
        if let Ok(mut remote) = threads::sync_threads_full(&sess_snapshot).await {
            if !is_same_epoch() {
                return;
            }
            if let Some(st) = app.try_state::<AppState>() {
                st.account.clamp_recently_marked_read_threads(
                    &mut remote.threads,
                    auth_epoch,
                    sync_started_at,
                );
            }
            let inserted_last_msgs = {
                let mut store = store_arc.lock().await;
                if !is_same_epoch() {
                    return;
                }
                if let Some(st) = app.try_state::<AppState>() {
                    st.account.clamp_recently_marked_read_threads(
                        &mut remote.threads,
                        auth_epoch,
                        sync_started_at,
                    );
                }
                let _ = store
                    .filter_tombstoned_synced_threads(&mut remote.threads, &remote.last_msg_ids);
                for t in &remote.threads {
                    let remote_read_authoritative = remote.is_remote_read_authoritative(&t.id);
                    let _ = store.upsert_thread_synced_with_read_state(
                        t,
                        remote.pinned_synced,
                        remote_read_authoritative,
                    );
                }
                if !remote.group_member_uids.is_empty() {
                    let _ = store.replace_group_member_index_batch(&remote.group_member_uids);
                }
                let inserted = store
                    .insert_missing_messages_batch(&remote.last_messages)
                    .unwrap_or_default();
                let _ = store.repair_stale_deleted_thread_previews();
                inserted
            };
            if !is_same_epoch() {
                return;
            }
            if !inserted_last_msgs.is_empty() {
                let active_tid = active_thread_arc.lock().await.clone();
                if !is_same_epoch() {
                    return;
                }
                if let Some(active) = active_tid.as_deref() {
                    for msg in &inserted_last_msgs {
                        if msg.thread_id == active {
                            let _ = app.emit("core://message-new", msg);
                        }
                    }
                }
            }
            if !is_same_epoch() {
                return;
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::remove_friend(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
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
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res =
        match threads::send_friend_request(&sess_snapshot, &clean_uid, clean_msg.as_deref()).await {
            Ok(r) => r,
            Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
        };
    if res.auto_accepted && state.account.current_epoch() == account_epoch {
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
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
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    } else if res.ok && !res.already_friends && state.account.current_epoch() == account_epoch {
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
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::accept_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok && state.account.current_epoch() == account_epoch {
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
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
            account_epoch,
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::reject_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::undo_friend_request(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match threads::list_friend_requests(&sess_snapshot).await {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn friend_block_user(
    app: AppHandle,
    state: State<'_, AppState>,
    user_id: String,
) -> Result<FriendActionResultDto, String> {
    let clean_uid = validate_social_user_id(&user_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::block_user(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match threads::unblock_user(&sess_snapshot, &clean_uid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        threads::invalidate_friends_cache(&sess_snapshot.profile.uid);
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
    let vault_for_epoch = state.media_vault.read().await.clone();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let expected_uid = sess_snapshot.profile.uid.clone();
    let res =
        match threads::leave_group(&sess_snapshot, &clean_gid, silent.unwrap_or(false)).await {
            Ok(r) => r,
            Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
        };
    if res.left {
        if !is_same_social_account(&state, auth_epoch, &expected_uid).await {
            return Ok(res);
        }
        let mut orphans = {
            let mut store = state.store.lock().await;
            if state.account.current_epoch() != auth_epoch {
                return Ok(res);
            }
            let mut list = store.delete_thread(&res.group_id).unwrap_or_default();
            let raw_trimmed = group_id.trim();
            if !raw_trimmed.is_empty() && raw_trimmed != res.group_id {
                if let Ok(extra) = store.delete_thread(raw_trimmed) {
                    list.extend(extra);
                }
            }
            list
        };
        if state.account.current_epoch() != auth_epoch {
            return Ok(res);
        }
        orphans.sort();
        orphans.dedup();
        {
            let mut active = state.active_thread_id.lock().await;
            if state.account.current_epoch() == auth_epoch
                && active
                    .as_deref()
                    .is_some_and(|cur| cur == res.group_id || cur == group_id.trim())
            {
                *active = None;
            }
        }
        if !orphans.is_empty() && state.account.current_epoch() == auth_epoch {
            vault_for_epoch.unlink_rel_paths(&orphans).await;
        }
        if state.account.current_epoch() != auth_epoch {
            return Ok(res);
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
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let my_uid = (!sess_snapshot.profile.uid.trim().is_empty())
        .then_some(sess_snapshot.profile.uid.as_str());
    let clean_members = normalize_social_member_ids(&member_ids, my_uid)?;
    let res = match threads::kick_group_members(&sess_snapshot, &clean_gid, &clean_members).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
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

pub(crate) fn normalize_group_create_member_ids(
    member_ids: &[String],
    self_uid: Option<&str>,
) -> Result<Vec<String>, String> {
    let clean_self = self_uid
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|s| s.split('_').next())
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0");
    let mut out = Vec::new();
    for raw in member_ids {
        let uid = raw.trim().split('_').next().unwrap_or("").trim();
        if uid.is_empty() || uid == "0" {
            continue;
        }
        if clean_self == Some(uid) {
            continue;
        }
        if !out.iter().any(|existing| existing == uid) {
            out.push(uid.to_string());
        }
    }
    if out.is_empty() {
        return Err("Vui lòng chọn ít nhất 1 thành viên để tạo nhóm".into());
    }
    Ok(out)
}

pub(crate) fn normalize_group_action_member_ids(
    member_ids: &[String],
) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    for raw in member_ids {
        let uid = raw.trim().split('_').next().unwrap_or("").trim();
        if uid.is_empty() || uid == "0" {
            continue;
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

pub(crate) fn validate_group_name_input(raw: &str) -> Result<String, String> {
    validate_group_name(raw).map_err(|e| e.to_string())
}

pub(crate) fn decode_group_avatar_base64(raw: &str) -> Result<Vec<u8>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Ảnh đại diện nhóm trống".into());
    }
    let b64_slice = if trimmed
        .get(..5)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("data:"))
    {
        let (meta, payload) = trimmed[5..]
            .split_once(',')
            .ok_or_else(|| "Định dạng ảnh đại diện base64 không hợp lệ".to_string())?;
        if !meta.trim().to_ascii_lowercase().ends_with(";base64") {
            return Err("Chỉ hỗ trợ ảnh đại diện dạng base64".into());
        }
        payload.trim()
    } else {
        trimmed
    };
    if b64_slice.is_empty() {
        return Err("Ảnh đại diện nhóm trống".into());
    }

    let cleaned: std::borrow::Cow<'_, str> = if b64_slice.bytes().any(|b| b.is_ascii_whitespace()) {
        std::borrow::Cow::Owned(
            b64_slice
                .chars()
                .filter(|c| !c.is_ascii_whitespace())
                .collect(),
        )
    } else {
        std::borrow::Cow::Borrowed(b64_slice)
    };

    let max_b64_len = MAX_GROUP_AVATAR_BYTES.div_ceil(3).saturating_mul(4);
    if cleaned.len() > max_b64_len {
        return Err("Ảnh đại diện nhóm vượt quá giới hạn 10 MB".into());
    }
    let bytes = B64
        .decode(cleaned.as_bytes())
        .map_err(|_| "Không giải mã được dữ liệu ảnh base64".to_string())?;
    validate_group_avatar_bytes(&bytes).map_err(|e| e.to_string())?;
    Ok(bytes)
}

#[tauri::command]
pub(crate) async fn group_create(
    app: AppHandle,
    state: State<'_, AppState>,
    name: Option<String>,
    member_ids: Vec<String>,
    avatar_base64: Option<String>,
) -> Result<CreateGroupResultDto, String> {
    let clean_name = match name.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(n) => Some(validate_group_name_input(n)?),
        None => None,
    };
    let avatar_bytes = match avatar_base64
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => Some(decode_group_avatar_base64(raw)?),
        None => None,
    };
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let my_uid = (!sess_snapshot.profile.uid.trim().is_empty())
        .then_some(sess_snapshot.profile.uid.as_str());
    let clean_members = normalize_group_create_member_ids(&member_ids, my_uid)?;

    let res = match groups::create_group(
        &sess_snapshot,
        clean_name.as_deref(),
        &clean_members,
        avatar_bytes.as_deref(),
    )
    .await
    {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };

    if state.account.current_epoch() == account_epoch && !res.group_id.is_empty() {
        let title = clean_name
            .clone()
            .unwrap_or_else(|| format!("Nhóm {}", res.group_id));
        let now_ms = chrono_now_ms();
        let initial_thread = ThreadDto {
            id: res.group_id.clone(),
            title: title.clone(),
            original_name: title,
            alias: String::new(),
            avatar: String::new(),
            kind: ThreadKind::Group,
            last_preview: String::new(),
            last_ts: now_ms,
            unread_count: 0,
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
        };
        let mut initial_members = res.success_members.clone();
        if let Some(self_uid) = my_uid {
            if !initial_members.iter().any(|u| u == self_uid) {
                initial_members.push(self_uid.to_string());
            }
        }
        {
            let store = state.store.lock().await;
            if state.account.current_epoch() != account_epoch {
                return Ok(res);
            }
            let _ = store.upsert_thread(&initial_thread);
            if !initial_members.is_empty() {
                let _ = store.replace_group_member_index(&res.group_id, &initial_members);
            }
        }
        if state.account.current_epoch() != account_epoch {
            return Ok(res);
        }
        let _ = app.emit("core://threads-updated", ());
        spawn_best_effort_threads_refresh(
            app,
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }

    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_rename(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    name: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_name = validate_group_name_input(&name)?;
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;

    let res = match groups::rename_group(&sess_snapshot, &clean_gid, &clean_name).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };

    if res.ok && state.account.current_epoch() == account_epoch {
        {
            let store = state.store.lock().await;
            if state.account.current_epoch() != account_epoch {
                return Ok(res);
            }
            let updated = store
                .set_group_thread_title(&clean_gid, &clean_name)
                .unwrap_or(false);
            let raw_trimmed = group_id.trim();
            if !updated && !raw_trimmed.is_empty() && raw_trimmed != clean_gid {
                let _ = store.set_group_thread_title(raw_trimmed, &clean_name);
            }
        }
        if state.account.current_epoch() != account_epoch {
            return Ok(res);
        }
        let _ = app.emit("core://threads-updated", ());
        spawn_best_effort_threads_refresh(
            app,
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }

    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_change_avatar(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    avatar_base64: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let bytes = decode_group_avatar_base64(&avatar_base64)?;
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;

    let res = match groups::change_group_avatar_bytes(&sess_snapshot, &clean_gid, &bytes).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };

    if res.ok && state.account.current_epoch() == account_epoch {
        spawn_best_effort_threads_refresh(
            app,
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }

    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_add_deputy(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
) -> Result<GroupDeputyResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_members = normalize_group_action_member_ids(&member_ids)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::add_group_deputy(&sess_snapshot, &clean_gid, &clean_members).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_remove_deputy(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
) -> Result<GroupDeputyResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_members = normalize_group_action_member_ids(&member_ids)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::remove_group_deputy(&sess_snapshot, &clean_gid, &clean_members).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_update_settings(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    settings: GroupSettingsDto,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::update_group_settings(&sess_snapshot, &clean_gid, &settings).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_list_pending_members(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<PendingGroupMembersResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::get_pending_group_members(&sess_snapshot, &clean_gid).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_review_pending_members(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
    approve: bool,
) -> Result<ReviewPendingMembersResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_members = normalize_group_action_member_ids(&member_ids)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::review_pending_members(&sess_snapshot, &clean_gid, &clean_members, approve).await
    {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_get_link_detail(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<GroupLinkDetailDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::get_group_link_detail(&sess_snapshot, &clean_gid).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_enable_link(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<GroupLinkDetailDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::enable_group_link(&sess_snapshot, &clean_gid).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_disable_link(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::disable_group_link(&sess_snapshot, &clean_gid).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

pub(crate) fn validate_group_invite_link_input(raw: &str) -> Result<String, String> {
    groups::validate_group_invite_link(raw).map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn group_change_owner(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    new_owner_id: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_new_owner = validate_social_user_id(&new_owner_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match groups::change_group_owner(&sess_snapshot, &clean_gid, &clean_new_owner).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_admin_changed".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: Some(clean_new_owner),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_disperse(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let vault_for_epoch = state.media_vault.read().await.clone();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let expected_uid = sess_snapshot.profile.uid.clone();
    let res = match groups::disperse_group(&sess_snapshot, &clean_gid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        if !is_same_social_account(&state, auth_epoch, &expected_uid).await {
            return Ok(res);
        }
        let mut orphans = {
            let mut store = state.store.lock().await;
            if state.account.current_epoch() != auth_epoch {
                return Ok(res);
            }
            let mut list = store.delete_thread(&res.group_id).unwrap_or_default();
            let raw_trimmed = group_id.trim();
            if !raw_trimmed.is_empty() && raw_trimmed != res.group_id {
                if let Ok(extra) = store.delete_thread(raw_trimmed) {
                    list.extend(extra);
                }
            }
            list
        };
        if state.account.current_epoch() != auth_epoch {
            return Ok(res);
        }
        orphans.sort();
        orphans.dedup();
        {
            let mut active = state.active_thread_id.lock().await;
            if state.account.current_epoch() == auth_epoch
                && active
                    .as_deref()
                    .is_some_and(|cur| cur == res.group_id || cur == group_id.trim())
            {
                *active = None;
            }
        }
        if !orphans.is_empty() && state.account.current_epoch() == auth_epoch {
            vault_for_epoch.unlink_rel_paths(&orphans).await;
        }
        if state.account.current_epoch() != auth_epoch {
            return Ok(res);
        }
        state.scheduler.notify_changed();
        let _ = app.emit("core://schedule-updated", ());
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_dispersed".to_string(),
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
pub(crate) async fn group_blocked_members_list(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    page: Option<u32>,
) -> Result<GroupBlockedMembersListDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::list_blocked_group_members(&sess_snapshot, &clean_gid, page.unwrap_or(1)).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_blocked_members_add(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let my_uid = (!sess_snapshot.profile.uid.trim().is_empty())
        .then_some(sess_snapshot.profile.uid.as_str());
    let clean_members = normalize_social_member_ids(&member_ids, my_uid)?;
    let res = match groups::add_blocked_group_members(&sess_snapshot, &clean_gid, &clean_members)
        .await
    {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_member_blocked".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: clean_members.first().cloned(),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_blocked_members_remove(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
    member_ids: Vec<String>,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let clean_members = normalize_group_action_member_ids(&member_ids)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res =
        match groups::remove_blocked_group_members(&sess_snapshot, &clean_gid, &clean_members).await
        {
            Ok(r) => r,
            Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
        };
    if res.ok {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_member_unblocked".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: clean_members.first().cloned(),
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_link_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    link: String,
) -> Result<GroupLinkPreviewDto, String> {
    let clean_link = validate_group_invite_link_input(&link)?;
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match groups::get_group_link_info(&sess_snapshot, &clean_link).await {
        Ok(r) => Ok(r),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_link_join(
    app: AppHandle,
    state: State<'_, AppState>,
    link: String,
) -> Result<GroupActionResultDto, String> {
    let clean_link = validate_group_invite_link_input(&link)?;
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match groups::join_group_by_link(&sess_snapshot, &clean_link).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if res.ok && state.account.current_epoch() == account_epoch {
        let _ = app.emit("core://threads-updated", ());
        spawn_best_effort_threads_refresh(
            app,
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn contacts_list_friends(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<ContactFriendDto>, String> {
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match threads::fetch_all_friends(&sess_snapshot).await {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn contacts_get_online_statuses(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<FriendOnlineStatusDto>, String> {
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match threads::fetch_friend_onlines(&sess_snapshot).await {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn presence_ping_active(
    app: AppHandle,
    state: State<'_, AppState>,
    expected_uid: Option<String>,
) -> Result<bool, String> {
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    if expected_uid.as_deref().is_some_and(|uid| uid != sess_snapshot.profile.uid) {
        return Ok(false);
    }
    match zalo_core::chat::profile_settings::ping_active_status(&sess_snapshot).await {
        Ok(status) => Ok(status),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn presence_deactivate(
    state: State<'_, AppState>,
    expected_uid: Option<String>,
) -> Result<bool, String> {
    let sess_snapshot = {
        let sess = state.session.lock().await;
        if !sess.is_authenticated() {
            return Ok(false);
        }
        sess.clone_shallow()
    };
    if expected_uid.as_deref().is_some_and(|uid| uid != sess_snapshot.profile.uid) {
        return Ok(false);
    }
    zalo_core::chat::profile_settings::deactivate_active_status(&sess_snapshot)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub(crate) async fn group_invites_list(
    app: AppHandle,
    state: State<'_, AppState>,
    page: Option<u32>,
    last_group_id: Option<String>,
) -> Result<GroupInvitesListDto, String> {
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let clean_last_gid = last_group_id
        .as_deref()
        .map(clean_group_id)
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "0")
        .map(str::to_string);
    match groups::fetch_group_invites(&sess_snapshot, page.unwrap_or(0), clean_last_gid.as_deref())
        .await
    {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn group_invite_accept(
    app: AppHandle,
    state: State<'_, AppState>,
    group_id: String,
) -> Result<GroupActionResultDto, String> {
    let clean_gid = validate_social_group_id(&group_id)?;
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match groups::accept_group_invite(&sess_snapshot, &clean_gid).await {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if state.account.current_epoch() == account_epoch {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_invite_updated".to_string(),
                thread_id: Some(res.group_id.clone()),
                user_id: None,
                self_removed: false,
            },
        );
        let _ = app.emit("core://threads-updated", ());
        spawn_best_effort_threads_refresh(
            app,
            account_epoch,
            state.session.clone(),
            state.store.clone(),
            state.active_thread_id.clone(),
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn group_invite_reject(
    app: AppHandle,
    state: State<'_, AppState>,
    group_ids: Vec<String>,
    block: Option<bool>,
) -> Result<GroupActionResultDto, String> {
    let mut clean_gids: Vec<String> = Vec::with_capacity(group_ids.len());
    for raw in &group_ids {
        let gid = clean_group_id(raw).trim().to_string();
        if !gid.is_empty() && gid != "0" && !clean_gids.iter().any(|x| x == &gid) {
            clean_gids.push(gid);
        }
    }
    if clean_gids.is_empty() {
        return Err("Vui lòng chọn ít nhất 1 lời mời nhóm".into());
    }
    let account_epoch = state.account.current_epoch();
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    let res = match groups::reject_group_invites(&sess_snapshot, &clean_gids, block.unwrap_or(false))
        .await
    {
        Ok(r) => r,
        Err(e) => return Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    };
    if state.account.current_epoch() == account_epoch {
        let _ = app.emit(
            "core://social-event",
            &SocialWsEventDto {
                kind: "group_invite_updated".to_string(),
                thread_id: (!res.group_id.is_empty()).then(|| res.group_id.clone()),
                user_id: None,
                self_removed: false,
            },
        );
    }
    Ok(res)
}

#[tauri::command]
pub(crate) async fn friend_list_blocked(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<BlockedUserDto>, String> {
    let (sess_snapshot, auth_epoch) = require_authenticated_session(&state).await?;
    match threads::fetch_blocked_users(&sess_snapshot).await {
        Ok(list) => Ok(list),
        Err(e) => Err(map_social_call_error_for_epoch(&app, &state, auth_epoch, e).await),
    }
}

#[tauri::command]
pub(crate) async fn groups_find_by_member_uids(
    state: State<'_, AppState>,
    member_uids: Vec<String>,
) -> Result<HashMap<String, Vec<String>>, String> {
    if member_uids.is_empty() {
        return Ok(HashMap::new());
    }
    let reader = state.store_reader.read().await.clone();
    tokio::task::spawn_blocking(move || {
        reader
            .find_groups_by_member_uids(&member_uids)
            .map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_create_member_id_normalization_excludes_self_and_dedups() {
        let cleaned = normalize_group_create_member_ids(
            &[
                " 111_0 ".to_string(),
                "999_0".to_string(),
                "222".to_string(),
                "111".to_string(),
                "0".to_string(),
                "".to_string(),
            ],
            Some("999_1"),
        )
        .unwrap();
        assert_eq!(cleaned, vec!["111", "222"]);

        assert!(normalize_group_create_member_ids(&["999".to_string()], Some("999")).is_err());
        assert!(normalize_group_create_member_ids(&[], Some("999")).is_err());
        assert!(normalize_group_create_member_ids(&["0".to_string(), "  ".to_string()], None).is_err());
    }

    #[test]
    fn group_action_member_id_and_name_validation() {
        let cleaned = normalize_group_action_member_ids(&[
            " 101_0 ".to_string(),
            "202".to_string(),
            "101".to_string(),
            "0".to_string(),
        ])
        .unwrap();
        assert_eq!(cleaned, vec!["101", "202"]);
        assert!(normalize_group_action_member_ids(&[]).is_err());
        assert!(normalize_group_action_member_ids(&["  ".to_string(), "_0".to_string()]).is_err());

        assert_eq!(validate_group_name_input("  Nhóm Dev  ").unwrap(), "Nhóm Dev");
        assert!(validate_group_name_input("").is_err());
        assert!(validate_group_name_input("   ").is_err());
        assert!(validate_group_name_input(&"x".repeat(101)).is_err());
    }

    #[test]
    fn decode_group_avatar_base64_validates_prefix_magic_and_size() {
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&[0, 0, 0, 13]);
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&128_u32.to_be_bytes());
        png.extend_from_slice(&128_u32.to_be_bytes());
        let encoded = B64.encode(&png);

        assert_eq!(decode_group_avatar_base64(&encoded).unwrap(), png);
        assert_eq!(
            decode_group_avatar_base64(&format!("data:image/png;base64,{encoded}")).unwrap(),
            png
        );
        assert_eq!(
            decode_group_avatar_base64(&format!("  DATA:image/png;BASE64, {encoded}\n ")).unwrap(),
            png
        );

        let svg_b64 = B64.encode(b"<svg xmlns='http://www.w3.org/2000/svg'/>");
        assert!(decode_group_avatar_base64(&svg_b64).is_err());
        assert!(decode_group_avatar_base64(&format!("data:image/svg+xml;base64,{svg_b64}")).is_err());

        assert!(decode_group_avatar_base64("").is_err());
        assert!(decode_group_avatar_base64("data:image/png,abc").is_err());
        assert!(decode_group_avatar_base64("not-valid-base64!!!").is_err());

        let huge = "A".repeat(MAX_GROUP_AVATAR_BYTES.div_ceil(3) * 4 + 4);
        assert!(decode_group_avatar_base64(&huge).is_err());
    }

    #[test]
    fn group_invite_link_input_validation_enforces_zalo_domains() {
        assert_eq!(
            validate_group_invite_link_input("  https://zalo.me/g/teza_abc-123  ").unwrap(),
            "https://zalo.me/g/teza_abc-123"
        );
        assert_eq!(
            validate_group_invite_link_input("https://zaloapp.com/g/xyz789").unwrap(),
            "https://zaloapp.com/g/xyz789"
        );
        assert!(validate_group_invite_link_input("").is_err());
        assert!(validate_group_invite_link_input("https://example.com/g/xyz").is_err());
        assert!(validate_group_invite_link_input("https://zalo.me/u/xyz").is_err());
    }
}
