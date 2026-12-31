mod adb_sync;
mod autostart;
mod account_window;
mod background;
mod bot;
mod call;
mod call_captions;
mod call_recordings;
mod capture_overlay;
mod clipboard;
mod commands;
mod delivery;
mod delta;
pub(crate) mod diag;
pub(crate) mod error_log;
mod file_dialog;
mod group_profiles;
mod internet_p2p;
mod lan_presence;
mod lan_share;
mod local_api;
mod local_ocr;
mod mcp_bridge;
mod media_viewer;
pub(crate) mod miniapps;
mod notify_popup;
mod ocr;
mod parallel;
mod profiles;
mod runtime;
mod scheduler;
mod screen_shake;
mod screenshot;
mod stt;
mod taskbar_badge;
mod tts;
mod ui_prefs;
mod webapp_accounts;
mod webview_memory;
mod window_bounds;
#[cfg(test)]
mod tests;

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WindowEvent};
use tokio::sync::{Mutex, RwLock};

use zalo_core::ai::{
    ai_config_file, scrub_stale_zeroclaw_ephemeral_and_secrets, AiConfig, ZeroClawAcpManager,
};
use zalo_core::antigravity_acp::AntigravityAcpManager;
use zalo_core::data_dir::StoragePaths;
use zalo_core::media_vault::{generate_protocol_token, MediaVaultConfig};
use zalo_core::relay::RelayConfig;
use zalo_core::translate::TranslateConfig;

pub(crate) use commands::media::{
    handle_teza_media_protocol, infer_media_kind_for_attachment,
    infer_mime_from_filename_and_bytes, open_media_vault_with_fallback,
    record_approved_attachment_path,
};
pub(crate) use commands::miniapps::{handle_teza_app_protocol, MiniAppManager};
pub(crate) use commands::sync::{spawn_gdrive_background_sync_loop, GDriveRuntime};
pub(crate) use commands::webapp::hide_all_webapp_children;
pub(crate) use runtime::{
    clear_expired_session_for_app, compute_notify_position_for_size, compute_notify_shake_offsets,
    compute_toast_stack_logical_size, graceful_shutdown_services, init_session_with_relay_fallback,
    open_message_store_with_recovery, AccountRuntime, AppState, NotifyToastPayload,
};
#[cfg(test)]
pub(crate) use runtime::compute_toast_logical_size;

#[cfg(test)]
#[allow(unused_imports)]
use commands::ai::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::chat::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::media::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::settings::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::social::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::sync::*;
#[cfg(test)]
#[allow(unused_imports)]
use commands::webapp::*;
#[cfg(test)]
#[allow(unused_imports)]
use runtime::*;

pub fn run() {
    let base = StoragePaths::resolve_default(None).expect("Failed to resolve storage directory");
    let mut profiles = profiles::Profiles::open_or_recover(base.root.clone());
    let expected_uid = match background::requested() {
        None => None,
        Some(key) => match profiles.use_background(key) {
            Some(uid) => Some(uid),
            None => return,
        },
    };
    let headless = expected_uid.is_some();
    let paths = profiles.paths().expect("Failed to open profile");
    // A second launch must never duplicate a background socket or scheduler.
    let _worker_lock = if headless {
        let Ok(file) = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(paths.root.join("profile-worker.lock"))
        else {
            return;
        };
        if file.try_lock().is_err() {
            return;
        }
        Some(file)
    } else {
        None
    };
    let mut context = tauri::generate_context!();
    profiles.configure(context.config_mut());
    if headless {
        for window in &mut context.config_mut().app.windows {
            window.create = false;
        }
    }
    error_log::install_panic_hook(&paths);
    let autostart_cfg = if headless {
        autostart::AutoStartConfig::default()
    } else {
        autostart::bootstrap_on_launch(&base)
    };
    let launched_via_autostart = autostart::launched_with_autostart_arg(std::env::args());
    let start_hidden_in_tray = launched_via_autostart && autostart_cfg.start_minimized && !profiles.reopening();
    let loaded_relay_cfg = RelayConfig::load_from_file(&paths.relay_file());
    let session_path = paths.session_file();
    let (session, relay_cfg) = init_session_with_relay_fallback(&session_path, loaded_relay_cfg);
    if expected_uid.is_some_and(|uid| !session.is_authenticated() || uid != session.profile.uid) {
        return;
    }
    let uid = if session.profile.uid.is_empty() {
        None
    } else {
        Some(session.profile.uid.as_str())
    };
    let db_path = paths.history_db(uid);
    let store = open_message_store_with_recovery(&db_path);
    let store_reader = store
        .create_reader()
        .expect("Failed to open SQLite WAL read-only pool");
    store.spawn_background_fts_warmup_delayed(std::time::Duration::from_millis(1800));
    let gdrive_last_sync_ts = store.get_gdrive_last_sync_ts().ok().flatten();
    let gdrive_last_history_sync_ts = store.get_gdrive_last_history_sync_ts().ok().flatten();
    let media_cfg = MediaVaultConfig::load_from_file(&paths.media_config_file());
    let media_vault = open_media_vault_with_fallback(&paths, uid, media_cfg);
    let media_protocol_token =
        generate_protocol_token().expect("Failed to generate CSPRNG media protocol token");
    let gdrive = Arc::new(GDriveRuntime::new(
        paths.clone(),
        uid,
        gdrive_last_sync_ts,
        gdrive_last_history_sync_ts,
    ));

    let translate_cfg = TranslateConfig::load_from_file(&paths.translate_file());
    let ai_cfg = AiConfig::load_from_file(&ai_config_file(&paths.root));
    let ai_cfg_arc = Arc::new(Mutex::new(ai_cfg));
    let active_thread_id_arc = Arc::new(Mutex::new(None));
    let scheduler = scheduler::SchedulerHandle::new();
    let local_api = Arc::new(local_api::LocalApiManager::new(&paths));
    let mcp_bridge = Arc::new(mcp_bridge::TezaMcpBridge::new(paths.clone()));
    let miniapps = Arc::new(MiniAppManager::new(&paths.root));
    let sess_arc = Arc::new(Mutex::new(session));
    let store_arc = Arc::new(Mutex::new(store));
    let store_reader_arc = Arc::new(RwLock::new(Arc::new(store_reader)));
    let media_vault_arc = Arc::new(RwLock::new(Arc::new(media_vault)));
    let relay_cfg_arc = Arc::new(Mutex::new(relay_cfg));
    let ws_task_arc = Arc::new(Mutex::new(None));
    let qr_task_arc = Arc::new(Mutex::new(None));

    let close_to_tray = Arc::new(AtomicBool::new(true));
    let allow_exit = Arc::new(AtomicBool::new(false));
    let initial_passcode_locked = commands::settings::is_passcode_enabled_on_disk(&paths.root);
    let passcode_locked = Arc::new(AtomicBool::new(initial_passcode_locked));
    let call_mgr = Arc::new(call::CallManager::new_with_passcode_lock(
        paths.clone(),
        passcode_locked.clone(),
    ));
    let webapp_accounts =
        webapp_accounts::WebAppAccountStore::load(paths.root.join("webapp_accounts.json"));
    let paths_for_scrub = paths.root.clone();
    let gdrive_for_setup = gdrive.clone();
    let gdrive_for_sched = gdrive.clone();
    let gdrive_for_mcp = gdrive.clone();
    let relay_for_setup = relay_cfg_arc.clone();
    let store_for_setup = store_arc.clone();
    let media_vault_for_setup = media_vault_arc.clone();
    let media_vault_for_sched = media_vault_arc.clone();
    let media_vault_for_mcp = media_vault_arc.clone();
    let session_for_setup = sess_arc.clone();
    let session_for_mcp = sess_arc.clone();
    let session_for_lan = sess_arc.clone();
    let store_for_automation = store_arc.clone();
    let store_for_mcp = store_arc.clone();
    let scheduler_for_setup = scheduler.clone();
    let scheduler_for_mcp = scheduler.clone();
    let local_api_for_setup = local_api.clone();
    let mcp_bridge_for_setup = mcp_bridge.clone();
    let lan_presence = Arc::new(lan_presence::LanPresenceManager::new());
    let lan_presence_for_setup = lan_presence.clone();
    let ai_cfg_for_mcp = ai_cfg_arc.clone();
    let active_thread_for_mcp = active_thread_id_arc.clone();
    let account = AccountRuntime {
        session: sess_arc,
        store: store_arc,
        store_reader: store_reader_arc,
        media_vault: media_vault_arc,
        gdrive,
        phone_sync: Arc::new(commands::phone_sync::PhoneSyncRuntime::new()),
        ws_task: ws_task_arc,
        ws_cmd_tx: Arc::new(Mutex::new(None)),
        qr_task: qr_task_arc,
        qr_generation: Arc::new(AtomicU64::new(0)),
        active_thread_id: active_thread_id_arc,
        call_mgr,
        scheduler,
        ai_cancel_tokens: Arc::new(Mutex::new(HashMap::new())),
        ai_session_epochs: Arc::new(Mutex::new(HashMap::new())),
        account_epoch: Arc::new(AtomicU64::new(1)),
        delta_seq: Arc::new(AtomicU64::new(0)),
        sticker_cache: Arc::new(Mutex::new(runtime::StickerRuntimeCache::default())),
        sticker_library: runtime::StickerLibrary::default(),
        preload_convers_last_run: Arc::new(std::sync::Mutex::new(None)),
        threads_sync_lock: Arc::new(Mutex::new(())),
        threads_sync_last_ok: Arc::new(std::sync::Mutex::new(None)),
        recent_local_mark_read: Arc::new(std::sync::Mutex::new(HashMap::new())),
        archived_sync_lock: Arc::new(Mutex::new(())),
        recent_local_archive: Arc::new(std::sync::Mutex::new(HashMap::new())),
        group_profiles: Arc::new(group_profiles::GroupProfiles::default()),
    };
    let internet_p2p = Arc::new(internet_p2p::InternetP2pManager::new(&paths.root));
    let shared_root = base.root.clone();
    let tts_mgr = Arc::new(tts::TtsManager::new(shared_root.clone()));
    let stt_mgr = Arc::new(stt::SttManager::new(shared_root.clone()));
    let call_captions_mgr = Arc::new(call_captions::CallCaptionsManager::new(shared_root.clone()));
    let state = AppState {
        paths,
        shared_root,
        account,
        media_protocol_token,
        translate_cfg: Arc::new(Mutex::new(translate_cfg)),
        relay_cfg: relay_cfg_arc,
        pending_update: Arc::new(Mutex::new(None)),
        close_to_tray: close_to_tray.clone(),
        allow_exit: allow_exit.clone(),
        passcode_locked,
        notify_popup: notify_popup::NotifyPopupController::new(),
        capture_overlay: capture_overlay::CaptureOverlayController::new(),
        media_viewer: media_viewer::MediaViewerController::new(),
        local_ocr: Arc::new(local_ocr::LocalOcrManager::new()),
        tts: tts_mgr,
        stt: stt_mgr,
        call_captions: call_captions_mgr,
        webapp_op_lock: Arc::new(Mutex::new(())),
        webapp_epoch: Arc::new(AtomicU64::new(0)),
        webapp_base_urls: Arc::new(Mutex::new(HashMap::new())),
        webapp_last_used_ms: Arc::new(Mutex::new(HashMap::new())),
        webapp_active_label: Arc::new(Mutex::new(None)),
        webapp_last_popup_ms: Arc::new(AtomicU64::new(0)),
        webapp_accounts: Arc::new(Mutex::new(webapp_accounts)),
        recent_saved_files: Arc::new(Mutex::new(VecDeque::new())),
        approved_attachment_paths: Arc::new(std::sync::Mutex::new(VecDeque::new())),
        staged_raw_uploads: Arc::new(std::sync::Mutex::new(HashMap::new())),
        upload_cancel_flags: Arc::new(Mutex::new(HashMap::new())),
        recent_reaction_cli_ids: Arc::new(std::sync::Mutex::new(VecDeque::new())),
        pending_own_reactions: Arc::new(std::sync::Mutex::new(Vec::new())),
        ai_config: ai_cfg_arc,
        zeroclaw_acp: ZeroClawAcpManager::new(),
        zeroclaw_install_lock: Arc::new(Mutex::new(())),
        zeroclaw_installing: Arc::new(AtomicBool::new(false)),
        antigravity_acp: AntigravityAcpManager::new(),
        antigravity_install_lock: Arc::new(Mutex::new(())),
        antigravity_installing: Arc::new(AtomicBool::new(false)),
        local_api,
        mcp_bridge,
        miniapps,
        lan_presence,
        lan_share: Arc::new(lan_share::LanShareManager::new()),
        internet_p2p,
        taskbar_badge: Arc::new(Mutex::new(taskbar_badge::TaskbarBadgeState::default())),
    };

    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = if headless {
        builder
    } else {
        builder.plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            if let Some(w) = app.get_window("main") {
                let _ = w.show();
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            webview_memory::apply_main_window_active_memory_profile(app);
        }))
    };

    builder
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .register_asynchronous_uri_scheme_protocol("teza-media", handle_teza_media_protocol)
        .register_asynchronous_uri_scheme_protocol("teza-app", handle_teza_app_protocol)
        .manage(account_window::Workspaces::default())
        .manage(window_bounds::WindowBoundsTracker::default())
        .manage(background::Workers::default())
        .manage(bot::BotManager::new(&base.root))
        .manage(profiles)
        .manage(state)
        .manage(commands::chat::SearchJobs::default())
        .invoke_handler(tauri::generate_handler![
            account_window::profile_workspace_open,
            account_window::profile_workspace_sync_chrome,
            account_window::profile_workspace_chrome,
            parallel::parallel_query,
            parallel::parallel_notice,
            parallel::parallel_stage_pasted_image,
            profiles::profiles_list,
            profiles::profiles_destination,
            profiles::profiles_background,
            profiles::profiles_update_meta,
            profiles::profiles_reorder,
            ui_prefs::profiles_ui_prefs_get,
            ui_prefs::profiles_ui_prefs_set,
            bot::commands::bot_ai_service_status,
            bot::commands::bot_get_status,
            bot::commands::bot_save_config,
            bot::commands::bot_emergency_stop,
            bot::commands::bot_list_threads_for_profile,
            bot::commands::bot_approve_draft,
            bot::commands::bot_dismiss_draft,
            bot::commands::bot_resolve_handoff,
            bot::commands::bot_clear_human_takeover,
            bot::commands::bot_list_memory,
            bot::commands::bot_upsert_contact_memory,
            bot::commands::bot_delete_contact_memory,
            bot::commands::bot_upsert_topic_memory,
            bot::commands::bot_delete_topic_memory,
            bot::commands::bot_list_primary_seed_sources,
            bot::commands::bot_preview_seed,
            bot::commands::bot_seed_from_primary,
            bot::commands::bot_pick_knowledge_dir,
            bot::commands::bot_test_simulate,
            profiles::profiles_activate,
            profiles::profiles_forget,
            commands::chat::app_bootstrap_snapshot,
            commands::chat::auth_get_status,
            commands::chat::auth_start_qr,
            commands::chat::auth_logout,
            commands::chat::threads_sync,
            commands::chat::threads_list,
            commands::chat::thread_ensure_direct,
            commands::chat::thread_set_active,
            commands::chat::thread_mark_read,
            commands::chat::thread_mark_unread,
            commands::chat::thread_toggle_pin,
            commands::chat::thread_toggle_mute,
            commands::chat::thread_toggle_archive,
            commands::chat::threads_set_archived_batch,
            commands::chat::thread_toggle_hidden,
            commands::chat::thread_toggle_low_priority,
            commands::chat::hidden_pin_has,
            commands::chat::hidden_pin_set,
            commands::chat::hidden_pin_verify,
            commands::chat::hidden_pin_change,
            commands::chat::hidden_pin_reset,
            commands::chat::thread_delete_history,
            commands::chat::thread_get_details,
            commands::chat::folders_list,
            commands::chat::folder_save,
            commands::chat::folder_delete,
            commands::chat::folders_reorder,
            commands::chat::folders_sync_remote_labels,
            commands::social::user_get_profile,
            commands::social::user_find_by_phone,
            commands::social::friend_remove,
            commands::social::friend_send_request,
            commands::social::friend_accept_request,
            commands::social::friend_reject_request,
            commands::social::friend_undo_request,
            commands::social::friend_list_requests,
            commands::social::friend_block_user,
            commands::social::friend_unblock_user,
            commands::social::friend_list_blocked,
            commands::social::contacts_list_friends,
            commands::social::contacts_get_online_statuses,
            commands::social::presence_ping_active,
            commands::social::presence_deactivate,
            commands::social::group_invites_list,
            commands::social::group_invite_accept,
            commands::social::group_invite_reject,
            commands::social::groups_find_by_member_uids,
            commands::social::group_add_members,
            commands::social::group_leave,
            commands::social::group_kick_members,
            commands::social::group_create,
            commands::social::group_rename,
            commands::social::group_change_avatar,
            commands::social::group_add_deputy,
            commands::social::group_remove_deputy,
            commands::social::group_update_settings,
            commands::social::group_list_pending_members,
            commands::social::group_review_pending_members,
            commands::social::group_get_link_detail,
            commands::social::group_enable_link,
            commands::social::group_disable_link,
            commands::social::group_change_owner,
            commands::social::group_disperse,
            commands::social::group_blocked_members_list,
            commands::social::group_blocked_members_add,
            commands::social::group_blocked_members_remove,
            commands::social::group_link_preview,
            commands::social::group_link_join,
            commands::chat::reminder_create,
            commands::chat::board_list,
            commands::chat::board_create_note,
            commands::chat::board_update_note,
            commands::chat::board_remove_topic,
            commands::chat::board_update_reminder,
            commands::chat::board_get_reminder_detail,
            commands::chat::board_reminder_rsvp,
            commands::chat::board_reminder_rsvp_list,
            commands::chat::poll_create,
            commands::chat::poll_get_detail,
            commands::chat::poll_vote,
            commands::chat::poll_add_options,
            commands::chat::poll_lock,
            commands::chat::messages_load,
            commands::chat::messages_load_around,
            commands::chat::messages_list_pinned,
            commands::chat::message_get_by_id,
            commands::chat::message_send_text,
            commands::chat::message_send_quote,
            commands::chat::message_forward,
            commands::chat::message_react,
            commands::chat::message_recall,
            commands::chat::message_delete_local,
            commands::chat::message_toggle_pin,
            commands::chat::messages_forward_batch,
            commands::chat::contact_set_alias,
            commands::chat::link_parse,
            commands::chat::message_send_link,
            commands::chat::typing_send,
            commands::chat::message_tap_reaction,
            commands::chat::message_remove_reactions,
            commands::chat::messages_search_thread,
            commands::chat::thread_fetch_media_store,
            commands::chat::stickers_list,
            commands::chat::sticker_library_refresh,
            commands::chat::stickers_search,
            commands::chat::stickers_suggest,
            commands::chat::sticker_store_list,
            commands::chat::sticker_category_detail,
            commands::chat::sticker_detail_get,
            commands::chat::sticker_personalized_list,
            commands::chat::sticker_personalized_update,
            commands::chat::message_send_sticker,
            commands::chat::gifs_list,
            commands::chat::gifs_search,
            commands::chat::message_send_gif,
            commands::media_library::media_library_list,
            commands::media_library::media_library_stats,
            commands::media_library::media_library_save_from_url,
            commands::media_library::media_library_save_from_bytes,
            commands::media_library::media_library_toggle_pin,
            commands::media_library::media_library_update_meta,
            commands::media_library::media_library_delete,
            commands::media_library::media_library_clear_unpinned,
            commands::media_library::media_library_open_folder,
            commands::media_library::media_library_send_item,
            commands::media_library::klipy_get_status,
            commands::media_library::klipy_set_api_key,
            commands::media_library::klipy_browse,
            commands::media_library::klipy_browse_page,
            commands::chat::message_send_contact_card,
            commands::media::pick_attachment_file,
            commands::media::pick_attachment_files,
            commands::media::pick_attachment_folder,
            commands::media::attachment_get_limits,
            commands::media::attachment_cancel_upload,
            commands::media::save_remote_file,
            commands::media::save_remote_files_batch,
            commands::media::open_saved_file,
            commands::media::reveal_saved_file,
            commands::media::open_message_saved_file,
            commands::media::reveal_message_saved_file,
            commands::media::fetch_image_data_url,
            commands::media::fetch_zinstant_content,
            commands::media::fetch_xml_file_text,
            commands::media::read_attachment_image_data_url,
            commands::media::inspect_attachment_path,
            commands::media::message_send_attachment_path,
            commands::media::message_send_video,
            commands::media::message_send_voice,
            commands::media::message_send_raw_attachment,
            commands::media::message_send_base64_attachment,
            commands::media::raw_attachment_stage_begin,
            commands::media::raw_attachment_stage_chunk,
            commands::media::raw_attachment_stage_send,
            commands::media::raw_attachment_stage_abort,
            commands::chat::search_global,
            commands::chat::search_cancel,
            commands::settings::translate_get_config,
            commands::settings::translate_save_config,
            commands::settings::translate_messages,
            commands::settings::translate_draft_text,
            commands::settings::translate_clear_cache,
            commands::settings::relay_get_config,
            commands::settings::relay_save_config,
            commands::settings::relay_test_connection,
            commands::settings::get_network_health,
            commands::call::call_get_state,
            commands::call::call_list_devices,
            commands::call::call_set_devices,
            commands::call::call_reconnect_audio,
            commands::call::call_test_audio,
            commands::call::call_start_voice,
            commands::call::call_start_video,
            commands::call::call_answer,
            commands::call::call_decline,
            commands::call::call_hangup,
            commands::call::call_set_mute,
            commands::call::call_set_camera,
            commands::call::call_push_video_frame,
            commands::call::call_request_video_keyframe,
            commands::call::call_recording_get_state,
            commands::call::call_recording_start,
            commands::call::call_recording_stop,
            commands::call::call_recording_get_prefs,
            commands::call::call_recording_set_prefs,
            commands::call::call_recordings_list,
            commands::call::call_recording_delete,
            commands::call::call_recording_read_audio,
            commands::call::call_recording_open_folder,
            commands::call::call_recording_transcribe,
            commands::call::call_recording_summarize,
            commands::call::call_caption_get_state,
            commands::call::call_caption_start,
            commands::call::call_caption_stop,
            commands::call::call_caption_update,
            commands::call::call_caption_summarize,
            commands::settings::notify_show_popup,
            commands::settings::notify_get_current,
            commands::settings::notify_get_stack,
            commands::settings::notify_dismiss,
            commands::settings::notify_dismiss_thread,
            commands::settings::notify_click,
            commands::settings::notify_set_hover,
            commands::settings::notify_set_max_visible,
            commands::settings::buzz_shake_screen,
            commands::settings::app_check_update,
            commands::settings::app_install_update,
            commands::settings::app_get_changelog,
            commands::settings::app_set_close_to_tray,
            taskbar_badge::app_set_unread_badge,
            commands::settings::app_set_passcode_locked,
            commands::settings::app_get_passcode_locked,
            commands::settings::app_get_passcode_config,
            commands::settings::app_save_passcode_config,
            commands::popout::open_chat_popout_window,
            commands::popout::focus_main_window_thread,
            commands::popout::list_open_chat_popout_windows,
            media_viewer::media_viewer_open,
            media_viewer::media_viewer_get_state,
            media_viewer::media_viewer_hide,
            media_viewer::media_viewer_set_always_on_top,
            media_viewer::media_viewer_set_title,
            media_viewer::media_viewer_jump_to_message,
            media_viewer::media_viewer_open_video_pip,
            commands::settings::app_get_keep_recalled_messages,
            commands::settings::app_set_keep_recalled_messages,
            commands::settings::clipboard_copy_text,
            commands::settings::clipboard_copy_rgba_image,
            commands::settings::clipboard_copy_rgba_image_b64,
            commands::settings::capture_screen,
            commands::settings::capture_screen_region,
            capture_overlay::capture_set_active_chat,
            capture_overlay::capture_overlay_start,
            capture_overlay::capture_overlay_ready,
            capture_overlay::capture_overlay_get_session,
            capture_overlay::capture_overlay_complete,
            capture_overlay::capture_overlay_claim_result,
            capture_overlay::capture_save_rgba_temp,
            capture_overlay::capture_save_rgba_dialog,
            capture_overlay::capture_ocr_rgba,
            capture_overlay::capture_local_ocr_status,
            capture_overlay::capture_local_ocr_install,
            capture_overlay::capture_local_ocr_delete,
            capture_overlay::capture_pin_rgba,
            capture_overlay::capture_pin_get_meta,
            capture_overlay::capture_pin_close,
            capture_overlay::capture_pin_resize,
            capture_overlay::capture_pin_forward,
            capture_overlay::capture_get_hotkeys,
            capture_overlay::capture_set_hotkeys,
            commands::webapp::webapp_open,
            commands::webapp::webapp_set_bounds,
            commands::webapp::webapp_hide_all,
            commands::webapp::webapp_close,
            commands::webapp::webapp_navigate,
            commands::webapp::webapp_accounts_list,
            commands::webapp::webapp_accounts_save,
            commands::webapp::webapp_accounts_delete,
            commands::webapp::webapp_account_fill,
            commands::webapp::open_external_url,
            commands::media::media_get_protocol_token,
            commands::media::media_get_config,
            commands::media::media_save_config,
            commands::media::media_get_stats,
            commands::media::media_clear_cache,
            commands::media::media_pick_vault_dir,
            commands::media::media_set_pin,
            commands::media::media_open_vault_dir,
            commands::media::media_pick_auto_download_dir,
            commands::media::media_open_auto_download_dir,
            commands::media::media_list_storage_by_thread,
            commands::media::media_get_thread_storage_usage,
            commands::media::media_clear_thread_local,
            commands::media::media_evict_messages_local,
            commands::media::media_hub_query,
            commands::media::media_hub_list_senders,
            commands::sync::gdrive_get_config,
            commands::sync::gdrive_save_config,
            commands::sync::gdrive_get_status,
            commands::sync::gdrive_connect_start,
            commands::sync::gdrive_connect_cancel,
            commands::sync::gdrive_disconnect,
            commands::sync::gdrive_unlock_vault,
            commands::sync::gdrive_lock_vault,
            commands::sync::gdrive_sync_now,
            commands::sync::gdrive_get_storage_overview,
            commands::sync::gdrive_delete_cloud_items,
            commands::sync::gdrive_delete_cloud_by_thread,
            commands::sync::gdrive_prune_cloud_older_than,
            commands::sync::history_preload_convers,
            commands::sync::history_export_local_encrypted,
            commands::sync::history_import_local_encrypted,
            commands::phone_sync::phone_sync_get_status,
            commands::phone_sync::phone_sync_start,
            commands::phone_sync::phone_sync_cancel,
            commands::phone_sync::phone_sync_detect_media_dirs,
            commands::phone_sync::phone_sync_pick_media_dir,
            commands::phone_sync::phone_sync_relink_local_media,
            commands::phone_sync::phone_sync_cancel_relink,
            commands::phone_sync::phone_sync_get_photo_coverage,
            commands::phone_sync::phone_sync_recent_media_cache_status,
            commands::phone_sync::phone_sync_start_recent_media_cache,
            commands::phone_sync::phone_sync_cancel_recent_media_cache,
            commands::phone_sync::phone_sync_adb_env_status,
            commands::phone_sync::phone_sync_adb_install_tools,
            commands::phone_sync::phone_sync_adb_scan,
            commands::phone_sync::phone_sync_adb_status,
            commands::phone_sync::phone_sync_adb_start,
            commands::phone_sync::phone_sync_adb_cancel,
            commands::lan_share::lan_share_get_status,
            commands::lan_share::lan_share_pick_files,
            commands::lan_share::lan_share_pick_folder,
            commands::lan_share::lan_share_create_send,
            commands::lan_share::lan_share_create_receive,
            commands::lan_share::lan_share_update_ip,
            commands::lan_share::lan_share_stop_session,
            commands::lan_share::lan_share_stop_all,
            commands::lan_share::lan_share_download_from_url,
            commands::lan_share::lan_share_cancel_download,
            commands::internet_p2p::p2p_get_status,
            commands::internet_p2p::p2p_save_relay_config,
            commands::internet_p2p::p2p_create_send,
            commands::internet_p2p::p2p_stop_session,
            commands::internet_p2p::p2p_stop_all,
            commands::internet_p2p::p2p_download_from_ticket,
            commands::internet_p2p::p2p_cancel_download,
            commands::ai::ai_get_config,
            commands::ai::ai_update_config,
            commands::ai::ai_probe_cli,
            commands::ai::ai_list_models,
            commands::ai::ai_install_zeroclaw,
            commands::ai::ai_probe_antigravity,
            commands::ai::ai_install_antigravity,
            commands::ai::ai_antigravity_login,
            commands::ai::ai_list_antigravity_models,
            commands::ai::ai_list_sessions,
            commands::ai::ai_create_session,
            commands::ai::ai_rename_session,
            commands::ai::ai_delete_session,
            commands::ai::ai_list_messages,
            commands::ai::ai_clear_messages,
            commands::ai::ai_chat_send,
            commands::ai::ai_chat_cancel,
            commands::ai::ai_run_zeroclaw_command,
            commands::ai::ai_summarize_unread,
            commands::ai::ai_translate_text,
            commands::ai::ai_compose_styled_message,
            commands::ai::ai_generate_meme_image,
            commands::ai::ai_cancel_meme_request,
            commands::ai::ai_generate_card_design,
            commands::ai::ai_resolve_tool_approval,
            commands::ai::ai_emergency_stop,
            commands::ai::ai_list_tool_audit_logs,
            commands::ai::ai_mcp_status,
            commands::ai::ai_pick_allowed_root_dir,
            commands::tts::tts_get_config,
            commands::tts::tts_update_config,
            commands::tts::tts_get_status,
            commands::tts::tts_list_voices,
            commands::tts::tts_download_runtime,
            commands::tts::tts_cancel_download,
            commands::tts::tts_delete_runtime,
            commands::tts::tts_pick_local_dir,
            commands::tts::tts_test_server,
            commands::tts::tts_speak_stream,
            commands::tts::tts_cancel_speak,
            commands::stt::stt_get_config,
            commands::stt::stt_update_config,
            commands::stt::stt_get_status,
            commands::stt::stt_download_pack,
            commands::stt::stt_cancel_download,
            commands::stt::stt_delete_runtime,
            commands::stt::stt_delete_language_pack,
            commands::stt::stt_pick_local_dir,
            commands::stt::stt_stream_start,
            commands::stt::stt_stream_push,
            commands::stt::stt_stream_finish,
            commands::stt::stt_stream_cancel,
            commands::stt::stt_transcribe_pcm,
            commands::stt::stt_get_cached_voice_transcript,
            commands::chat::schedule_list,
            commands::chat::schedule_create,
            commands::chat::schedule_create_batch,
            commands::chat::schedule_update,
            commands::chat::schedule_cancel,
            commands::chat::schedule_cancel_batch,
            commands::chat::schedule_delete,
            commands::chat::schedule_delete_batch,
            commands::chat::schedule_send_now,
            commands::chat::schedule_save_generated_media,
            commands::social::birthday_list_notes,
            commands::social::birthday_set_note,
            commands::settings::local_api_get_config,
            commands::settings::local_api_get_status,
            commands::settings::local_api_update_config,
            commands::settings::local_api_kill_switch,
            commands::settings::local_api_list_clients,
            commands::settings::local_api_create_client,
            commands::settings::local_api_update_client,
            commands::settings::local_api_delete_client,
            commands::settings::local_api_list_audit_logs,
            commands::settings::local_api_clear_audit_logs,
            commands::settings::error_log_list,
            commands::settings::error_log_get_config,
            commands::settings::error_log_set_config,
            commands::settings::error_log_record_frontend,
            commands::settings::error_log_clear,
            commands::settings::error_log_build_report,
            commands::miniapps::miniapp_list_installed,
            commands::miniapps::miniapp_install_local,
            commands::miniapps::miniapp_uninstall,
            commands::miniapps::miniapp_set_enabled,
            commands::miniapps::miniapp_list_permissions,
            commands::miniapps::miniapp_set_permission,
            commands::miniapps::miniapp_open_session,
            commands::miniapps::miniapp_close_session,
            commands::miniapps::miniapp_rpc,
            commands::miniapps::miniapp_export_skill_md,
            commands::miniapps::miniapp_group_list,
            commands::miniapps::miniapp_group_set_driver,
            commands::miniapps::miniapp_group_submit_local,
            commands::miniapps::miniapp_group_install_builtin,
            commands::miniapps::miniapp_group_review,
            commands::miniapps::miniapp_group_remove,
            commands::miniapps::miniapp_store_list_sources,
            commands::miniapps::miniapp_store_save_sources,
            commands::miniapps::miniapp_store_fetch_catalog,
            commands::miniapps::miniapp_store_install,
            commands::miniapps::miniapp_hub_save_token,
            commands::miniapps::miniapp_hub_status,
            commands::miniapps::miniapp_hub_start_challenge,
            commands::miniapps::miniapp_hub_verify_challenge,
            commands::miniapps::miniapp_create_from_files,
            commands::miniapps::miniapp_fork_to_draft,
            commands::media::pick_image_file,
            commands::chat::quick_messages_list,
            commands::chat::quick_message_create,
            commands::chat::quick_message_update,
            commands::chat::quick_message_delete,
            commands::chat::bank_accounts_list,
            commands::chat::bank_accounts_save,
            commands::chat::autodelete_get_convers,
            commands::chat::thread_set_ttl,
            commands::social::profile_update,
            commands::social::profile_update_status,
            commands::social::profile_upload_avatar,
            commands::settings::privacy_settings_get,
            commands::settings::privacy_settings_update,
            commands::settings::teza_presence_get_peers,
            commands::settings::teza_presence_set_sharing,
            commands::settings::app_get_autostart_config,
            commands::settings::app_set_autostart_config,
        ])
        .setup(move |app| {
            if headless {
                background::setup(app.handle());
                return Ok(());
            }
            app.state::<background::Workers>().start(app.handle(), &app.state::<profiles::Profiles>());
            bot::preflight::restore(app.handle());
            {
                use tauri::Listener;
                let app_bot = app.handle().clone();
                let current_slot = app.state::<profiles::Profiles>().current_key().to_string();
                app.listen("core://message-new", move |_| {
                    bot::on_profile_dirty_event(&app_bot, &current_slot);
                });
            }
            if let Some(main_win) = app.get_window("main") {
                if let Some(st) = app.try_state::<AppState>() {
                    window_bounds::restore_main_window(
                        app.handle(),
                        &st.shared_root,
                        start_hidden_in_tray,
                    );
                }
                if start_hidden_in_tray {
                    let _ = main_win.hide();
                    webview_memory::apply_tray_hidden_memory_profile(app.handle());
                }
            }
            {
                let app_lan = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
                    lan_presence_for_setup.start(app_lan, session_for_lan).await;
                });
            }
            {
                let app_ttl = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(
                        runtime::TTL_PURGE_INTERVAL_SECS,
                    ));
                    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                    loop {
                        interval.tick().await;
                        if let Some(st) = app_ttl.try_state::<AppState>() {
                            runtime::run_expired_messages_purge_pass(&app_ttl, &st).await;
                        }
                    }
                });
            }
            {
                let app_net = app.handle().clone();
                zalo_core::network_health::global_network_health().set_change_listener(Arc::new(
                    move |dto| {
                        let _ = app_net.emit("core://network-health", &dto);
                    },
                ));
            }
            {
                let app_sweeper = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(
                        commands::webapp::WEBAPP_IDLE_SWEEP_INTERVAL_SECS,
                    ));
                    interval.tick().await;
                    loop {
                        interval.tick().await;
                        if let Some(st) = app_sweeper.try_state::<AppState>() {
                            commands::webapp::sweep_idle_webapps(&app_sweeper, &st).await;
                        }
                    }
                });
            }
            {
                let app_capture = app.handle().clone();
                if let Some(st) = app_capture.try_state::<AppState>() {
                    st.capture_overlay
                        .install_global_hotkeys(app_capture.clone(), &st.paths.root);
                }
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(1800)).await;
                    if let Some(st) = app_capture.try_state::<AppState>() {
                        st.capture_overlay.prewarm_overlay_window(&app_capture);
                    }
                });
            }
            {
                let app_ocr = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(4)).await;
                    let Some(st) = app_ocr.try_state::<AppState>() else {
                        return;
                    };
                    if local_ocr::are_local_ocr_models_installed(&st.shared_root) {
                        return;
                    }
                    let relay_cfg = st.relay_cfg.lock().await.clone();
                    let app_emit = app_ocr.clone();
                    let _ = st
                        .local_ocr
                        .ensure_downloaded(&st.shared_root, &relay_cfg, move |progress| {
                            let _ = app_emit.emit("teza://local-ocr-progress", &progress);
                        })
                        .await;
                });
            }
            {
                // Smart Idle Prefetch for VieNeu Q8 TTS runtime pack:
                // Waits 65s after boot, verifies healthy unmetered network, no active call,
                // >= 2.5 GB free disk space, and auto-throttles background transfer.
                let app_tts = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_secs(65)).await;
                    let Some(st) = app_tts.try_state::<AppState>() else {
                        return;
                    };
                    let cfg = st.tts.get_config().await;
                    let managed_installed = tts::is_managed_vieneu_installed(&st.shared_root);
                    let net = zalo_core::network_health::global_network_health().snapshot();
                    let in_call = st
                        .call_mgr
                        .get_state(true, false, &st.store)
                        .await
                        .phase
                        != teza_call::CallPhase::Idle;
                    let managed_dir = tts::managed_vieneu_dir(&st.shared_root);
                    let eligible = tts::evaluate_prefetch_eligibility(
                        &tts::PrefetchEligibilityInput {
                            config: &cfg,
                            managed_installed,
                            network: &net,
                            metered_network: tts::is_metered_network(),
                            in_active_call: in_call,
                            disk_free_bytes: tts::disk_free_bytes(&managed_dir),
                        },
                    );
                    if eligible.is_ok() {
                        let relay_cfg = st.relay_cfg.lock().await.clone();
                        let app_emit = app_tts.clone();
                        let _ = st
                            .tts
                            .ensure_downloaded(&relay_cfg, true, move |progress| {
                                let _ = app_emit.emit("teza://tts-download-progress", &progress);
                            })
                            .await;
                    }

                    // Smart Idle Prefetch for TinyASR STT (Vietnamese + English):
                    // Runs sequentially after TTS prefetch so they never compete for bandwidth.
                    let Some(st_stt) = app_tts.try_state::<AppState>() else {
                        return;
                    };
                    let stt_cfg = st_stt.stt.get_config().await;
                    let stt_all_installed = st_stt.stt.are_prefetch_packs_installed(&stt_cfg);
                    let stt_net = zalo_core::network_health::global_network_health().snapshot();
                    let stt_in_call = st_stt
                        .call_mgr
                        .get_state(true, false, &st_stt.store)
                        .await
                        .phase
                        != teza_call::CallPhase::Idle;
                    let stt_dir = st_stt.stt.managed_dir();
                    let stt_eligible = stt::evaluate_stt_prefetch_eligibility(
                        &stt::SttPrefetchEligibilityInput {
                            config: &stt_cfg,
                            all_prefetch_installed: stt_all_installed,
                            network: &stt_net,
                            metered_network: tts::is_metered_network(),
                            in_active_call: stt_in_call,
                            disk_free_bytes: tts::disk_free_bytes(&stt_dir),
                        },
                    );
                    if stt_eligible.is_ok() {
                        let relay_cfg = st_stt.relay_cfg.lock().await.clone();
                        let app_emit = app_tts.clone();
                        let _ = st_stt
                            .stt
                            .prefetch_default_packs(&relay_cfg, move |progress| {
                                let _ = app_emit.emit("teza://stt-download-progress", &progress);
                            })
                            .await;
                    }
                });
            }
            {
                let app_tts_sweep = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    let mut interval = tokio::time::interval(std::time::Duration::from_secs(45));
                    interval.tick().await;
                    loop {
                        interval.tick().await;
                        if let Some(st) = app_tts_sweep.try_state::<AppState>() {
                            st.tts.sweep_idle_worker().await;
                            st.stt.sweep_idle_worker().await;
                        }
                    }
                });
            }
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                let _ = tokio::task::spawn_blocking(move || {
                    scrub_stale_zeroclaw_ephemeral_and_secrets(&paths_for_scrub);
                })
                .await;
            });
            spawn_gdrive_background_sync_loop(
                app.handle().clone(),
                gdrive_for_setup,
                relay_for_setup,
                store_for_setup,
                media_vault_for_setup,
            );
            {
                let app_sched = app.handle().clone();
                let sess_sched = session_for_setup.clone();
                let store_sched = store_for_automation.clone();
                let notify_sched = scheduler_for_setup.notify_arc();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(350)).await;
                    std::mem::drop(scheduler::spawn_scheduler(
                        app_sched,
                        sess_sched,
                        store_sched,
                        media_vault_for_sched,
                        gdrive_for_sched,
                        notify_sched,
                    ));
                });
            }
            {
                let app_local_api = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(450)).await;
                    if let Err(err) = local_api_for_setup
                        .start_if_enabled(
                            app_local_api,
                            session_for_setup,
                            store_for_automation,
                            scheduler_for_setup,
                        )
                        .await
                    {
                        eprintln!("[teza][local-api] failed to start on boot: {err}");
                    }
                });
            }
            {
                let app_mcp = app.handle().clone();
                tauri::async_runtime::spawn(async move {
                    tokio::time::sleep(std::time::Duration::from_millis(500)).await;
                    let gdrive_notify = Arc::new(move || {
                        gdrive_for_mcp.notify_sync();
                    });
                    let deps = mcp_bridge::McpBridgeDeps {
                        session: session_for_mcp,
                        store: store_for_mcp,
                        media_vault: media_vault_for_mcp,
                        ai_config: ai_cfg_for_mcp,
                        active_thread_id: active_thread_for_mcp,
                        scheduler: scheduler_for_mcp,
                    };
                    if let Err(err) = mcp_bridge_for_setup
                        .start_with_app(app_mcp, gdrive_notify, deps)
                        .await
                    {
                        eprintln!("[teza][mcp-bridge] failed to start on boot: {err}");
                    }
                });
            }
            build_main_tray(app.handle(), allow_exit.clone())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            let is_main = label == "main";
            let is_popout = commands::popout::is_chat_popout_label(label);
            let is_media_viewer = media_viewer::is_media_viewer_label(label);
            if is_main {
                match event {
                    WindowEvent::Moved(_) | WindowEvent::Resized(_) => {
                        window_bounds::schedule_save_from_window(window);
                    }
                    WindowEvent::CloseRequested { api, .. } => {
                        window_bounds::flush_now_from_window(window);
                        if window.try_state::<background::Headless>().is_some() {
                            api.prevent_close();
                            let _ = account_window::conceal(window.app_handle());
                            account_window::notify_closed(window.app_handle());
                            return;
                        }
                        let st = window.state::<AppState>();
                        if st.close_to_tray.load(Ordering::SeqCst)
                            && !st.allow_exit.load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                            hide_all_webapp_children(window.app_handle());
                            let _ = window.hide();
                            webview_memory::apply_tray_hidden_memory_profile(window.app_handle());
                        } else {
                            commands::popout::close_all_chat_popout_windows(window.app_handle());
                            st.capture_overlay.force_close_all_sync(window.app_handle());
                            notify_popup::force_destroy_sync(window.app_handle(), &st.notify_popup);
                        }
                    }
                    WindowEvent::Focused(true) => {
                        account_window::restore(window.app_handle(), None);
                        webview_memory::apply_main_window_active_memory_profile(window.app_handle());
                    }
                    WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) => {
                        let st = window.state::<AppState>();
                        let mut approved = st
                            .approved_attachment_paths
                            .lock()
                            .unwrap_or_else(|e| e.into_inner());
                        for p in paths {
                            record_approved_attachment_path(&mut approved, p);
                        }
                    }
                    _ => {}
                }
            } else if is_media_viewer {
                let st = window.state::<AppState>();
                match event {
                    WindowEvent::CloseRequested { api, .. } => {
                        if !st.media_viewer.allow_destroy() && !st.allow_exit.load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                            media_viewer::hide_and_clear_media_viewer(window.app_handle());
                        }
                    }
                    WindowEvent::Destroyed => {
                        st.media_viewer.clear_state();
                        st.media_viewer.reset_destroy_flag();
                    }
                    _ => {}
                }
            } else if is_popout {
                if let WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) = event {
                    let st = window.state::<AppState>();
                    let mut approved = st
                        .approved_attachment_paths
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    for p in paths {
                        record_approved_attachment_path(&mut approved, p);
                    }
                }
            }
        })
        .on_webview_event(|webview, event| {
            let label = webview.label();
            if label == "main" || commands::popout::is_chat_popout_label(label) {
                if let tauri::WebviewEvent::DragDrop(tauri::DragDropEvent::Drop { paths, .. }) =
                    event
                {
                    let st = webview.state::<AppState>();
                    let mut approved = st
                        .approved_attachment_paths
                        .lock()
                        .unwrap_or_else(|e| e.into_inner());
                    for p in paths {
                        record_approved_attachment_path(&mut approved, p);
                    }
                }
            }
        })
        .build(context)
        .expect("error while building Teza")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                window_bounds::flush_cached(app_handle);
                app_handle.state::<background::Workers>().stop();
                cleanup_main_tray(app_handle);
                commands::popout::close_all_chat_popout_windows(app_handle);
                if let Some(st) = app_handle.try_state::<AppState>() {
                    st.capture_overlay.force_close_all_sync(app_handle);
                    notify_popup::force_destroy_sync(app_handle, &st.notify_popup);
                    tauri::async_runtime::block_on(graceful_shutdown_services(&st));
                }
            }
        });
}

pub(crate) fn cleanup_main_tray(app: &tauri::AppHandle) {
    if let Some(tray) = app.remove_tray_by_id(taskbar_badge::MAIN_TRAY_ID) {
        drop(tray);
    }
}

pub(crate) fn build_main_tray(
    app: &tauri::AppHandle,
    allow_exit: Arc<AtomicBool>,
) -> tauri::Result<()> {
    if app.tray_by_id(taskbar_badge::MAIN_TRAY_ID).is_some() {
        return Ok(());
    }
    let open_item = MenuItem::with_id(app, "open", "Mở Teza", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Thoát Teza", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;
    let exit_flag = allow_exit;
    let mut tray = TrayIconBuilder::with_id(taskbar_badge::MAIN_TRAY_ID)
        .tooltip("Teza")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(move |app_handle, event| {
            if event.id() == "open" {
                if let Some(w) = app_handle.get_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
                webview_memory::apply_main_window_active_memory_profile(app_handle);
            } else if event.id() == "quit" {
                exit_flag.store(true, Ordering::SeqCst);
                cleanup_main_tray(app_handle);
                let quit_app = app_handle.clone();
                tauri::async_runtime::spawn(async move {
                    commands::popout::close_all_chat_popout_windows(&quit_app);
                    if let Some(st) = quit_app.try_state::<AppState>() {
                        st.capture_overlay.force_close_all_sync(&quit_app);
                        notify_popup::force_hide_or_destroy(&quit_app, &st.notify_popup).await;
                        graceful_shutdown_services(&st).await;
                    }
                    quit_app.exit(0);
                });
            }
        })
        .on_tray_icon_event(|tray_icon, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                if let Some(w) = tray_icon.app_handle().get_window("main") {
                    let _ = w.show();
                    let _ = w.unminimize();
                    let _ = w.set_focus();
                }
                webview_memory::apply_main_window_active_memory_profile(tray_icon.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon().cloned() {
        tray = tray.icon(icon);
    }
    let _ = tray.build(app)?;
    Ok(())
}
