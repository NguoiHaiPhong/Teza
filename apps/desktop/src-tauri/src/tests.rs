use super::{
    compute_notify_position, compute_notify_position_for_size, compute_notify_shake_offsets,
    compute_toast_logical_size,
};

#[test]
fn compute_notify_position_places_all_four_corners_with_dpi_scaling() {
    // 1920x1040 work area starting at (0, 0), scale 1.0 -> pw=320, ph=72, margin=16
    assert_eq!(
        compute_notify_position(0, 0, 1920, 1040, 1.0, "top-left"),
        (16, 16)
    );
    assert_eq!(
        compute_notify_position(0, 0, 1920, 1040, 1.0, "top-right"),
        (1584, 16)
    );
    assert_eq!(
        compute_notify_position(0, 0, 1920, 1040, 1.0, "bottom-left"),
        (16, 952)
    );
    assert_eq!(
        compute_notify_position(0, 0, 1920, 1040, 1.0, "bottom-right"),
        (1584, 952)
    );

    // Scale 1.25 on 1920x1042 work area -> pw=400, ph=90, margin=20
    assert_eq!(
        compute_notify_position(0, 0, 1920, 1042, 1.25, "bottom-right"),
        (1500, 932)
    );

    // Scale 1.5 with non-zero work area origin (taskbar top/left): pw=480, ph=108, margin=24
    assert_eq!(
        compute_notify_position(100, 40, 1920, 1080, 1.5, "top-left"),
        (124, 64)
    );
    assert_eq!(
        compute_notify_position(100, 40, 1920, 1080, 1.5, "bottom-right"),
        (1516, 988)
    );
}

#[test]
fn compute_notify_position_for_size_stays_within_work_area_and_handles_secondary_monitors() {
    // Negative X monitor on the left
    let (nx, ny) =
        compute_notify_position_for_size(-1920, 0, 1920, 1040, 340, 96, 1.0, "bottom-right");
    assert_eq!((nx, ny), (-356, 928));
    assert!(nx >= -1920 && nx + 340 <= 0);
    assert!(ny >= 0 && ny + 96 <= 1040);

    // Constrained work area where margins must clamp inside [work_x..work_x+work_w]
    let (tx, ty) =
        compute_notify_position_for_size(50, 20, 350, 100, 340, 95, 1.0, "top-left");
    assert_eq!((tx, ty), (60, 25));
    assert!(tx >= 50 && tx + 340 <= 400);
    assert!(ty >= 20 && ty + 95 <= 120);

    let (bx, by) =
        compute_notify_position_for_size(50, 20, 350, 100, 340, 95, 1.0, "bottom-right");
    assert_eq!((bx, by), (50, 20));
}

#[test]
fn compute_toast_logical_size_adapts_height_for_multiline_and_long_text() {
    assert_eq!(compute_toast_logical_size("Xin chào"), (320.0, 72.0));
    assert_eq!(compute_toast_logical_size("Dòng 1\nDòng 2"), (320.0, 86.0));
    assert_eq!(
        compute_toast_logical_size("Đây là một tin nhắn khá dài hơn ba mươi tám ký tự"),
        (320.0, 86.0)
    );
}

#[test]
fn compute_notify_shake_offsets_is_bounded_and_returns_to_origin() {
    let offsets = compute_notify_shake_offsets(1.25);
    assert_eq!(offsets.len(), 26);
    assert_eq!(offsets.last().copied(), Some((0, 0)));
    let bound = (10.0 * 1.25f64).round() as i32;
    assert!(offsets.iter().any(|&(dx, _)| dx != 0));
    assert!(offsets
        .iter()
        .all(|&(dx, dy)| dx.abs() <= bound && dy.abs() <= bound));
}

#[test]
fn validate_web_url_rejects_non_http_schemes_and_defaults_lan_to_http() {
    assert!(super::validate_web_url("https://calendar.google.com").is_ok());
    assert_eq!(
        super::validate_web_url("notion.so").unwrap().as_str(),
        "https://notion.so/"
    );
    assert_eq!(
        super::validate_web_url("http://10.7.12.233/index.html")
            .unwrap()
            .as_str(),
        "http://10.7.12.233/index.html"
    );
    assert_eq!(
        super::validate_web_url("http://10.7.12.233:5093/summary_error.html")
            .unwrap()
            .as_str(),
        "http://10.7.12.233:5093/summary_error.html"
    );
    assert_eq!(
        super::validate_web_url("10.7.12.233/index.html")
            .unwrap()
            .as_str(),
        "http://10.7.12.233/index.html"
    );
    assert_eq!(
        super::validate_web_url("10.7.12.233:5093/summary_error.html")
            .unwrap()
            .as_str(),
        "http://10.7.12.233:5093/summary_error.html"
    );
    assert_eq!(
        super::validate_web_url("https://10.7.12.233/secure")
            .unwrap()
            .as_str(),
        "https://10.7.12.233/secure"
    );
    assert_eq!(
        super::validate_web_url("localhost:3000/dashboard")
            .unwrap()
            .as_str(),
        "http://localhost:3000/dashboard"
    );
    assert_eq!(
        super::validate_web_url("192.168.1.20:8080")
            .unwrap()
            .as_str(),
        "http://192.168.1.20:8080/"
    );
    assert_eq!(
        super::validate_web_url("172.16.5.10/status")
            .unwrap()
            .as_str(),
        "http://172.16.5.10/status"
    );
    assert_eq!(
        super::validate_web_url("100.95.41.126:9000")
            .unwrap()
            .as_str(),
        "http://100.95.41.126:9000/"
    );
    assert_eq!(
        super::validate_web_url("nas.local/files").unwrap().as_str(),
        "http://nas.local/files"
    );
    assert_eq!(
        super::validate_web_url("[::1]:8080/api").unwrap().as_str(),
        "http://[::1]:8080/api"
    );
    assert!(super::validate_web_url("javascript:alert(1)").is_err());
    assert!(super::validate_web_url("file:///C:/Windows/win.ini").is_err());
    assert!(super::validate_web_url("data:text/html,hi").is_err());
}

#[test]
fn extract_invoke_body_bytes_handles_raw_and_json_fallback() {
    use tauri::ipc::InvokeBody;

    let raw = InvokeBody::Raw(vec![137, 80, 78, 71]);
    assert_eq!(
        super::extract_invoke_body_bytes(&raw, 16).unwrap().as_ref(),
        &[137, 80, 78, 71]
    );
    assert!(super::extract_invoke_body_bytes(&raw, 3).is_err());

    let arr = InvokeBody::Json(serde_json::json!([137, 80, 78, 71]));
    assert_eq!(
        super::extract_invoke_body_bytes(&arr, 16).unwrap().as_ref(),
        &[137, 80, 78, 71]
    );
    assert!(super::extract_invoke_body_bytes(&arr, 3).is_err());

    let out_of_range = InvokeBody::Json(serde_json::json!([1, 256]));
    assert!(super::extract_invoke_body_bytes(&out_of_range, 16).is_err());

    let negative = InvokeBody::Json(serde_json::json!([-1]));
    assert!(super::extract_invoke_body_bytes(&negative, 16).is_err());

    let obj = InvokeBody::Json(serde_json::json!({ "bytes": [1, 2] }));
    assert!(super::extract_invoke_body_bytes(&obj, 16).is_err());

    let text = InvokeBody::Json(serde_json::json!("abc"));
    assert!(super::extract_invoke_body_bytes(&text, 16).is_err());
}

#[test]
fn recent_saved_files_allowlist_validates_enforces_cap_and_blocks_executables() {
    use std::collections::VecDeque;
    use std::time::{SystemTime, UNIX_EPOCH};

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_saved_allowlist_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();

    let safe_file = dir.join("report.xlsx");
    std::fs::write(&safe_file, b"ok").unwrap();
    let exe_file = dir.join("payload.exe");
    std::fs::write(&exe_file, b"mz").unwrap();
    let other_file = dir.join("untracked.pdf");
    std::fs::write(&other_file, b"pdf").unwrap();

    let mut list = VecDeque::new();
    super::record_recent_saved_file(&mut list, &safe_file);
    super::record_recent_saved_file(&mut list, &exe_file);

    assert!(super::validate_open_saved_file(&list, &safe_file).is_ok());
    assert!(super::validate_reveal_saved_file(&list, &safe_file).is_ok());
    assert!(super::validate_open_saved_file(&list, &exe_file).is_err());
    assert!(super::validate_reveal_saved_file(&list, &exe_file).is_ok());
    assert!(super::validate_open_saved_file(&list, &other_file).is_err());
    assert!(super::validate_reveal_saved_file(&list, &other_file).is_err());

    for idx in 0..(super::MAX_RECENT_SAVED_FILES + 5) {
        super::record_recent_saved_file(&mut list, &dir.join(format!("synthetic_{idx}.txt")));
    }
    assert_eq!(list.len(), super::MAX_RECENT_SAVED_FILES);
    assert!(super::is_recent_saved_file(&list, &safe_file).is_none());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn webapp_label_is_collision_free_and_deterministic() {
    let a = super::webapp_label("erp/1");
    let b = super::webapp_label("erp.1");
    let c = super::webapp_label("erp-1");
    let d = super::webapp_label("erp/1");
    assert_eq!(a, d);
    assert_ne!(a, b);
    assert_ne!(a, c);
    assert_ne!(b, c);
    assert!(a.starts_with(super::WEBAPP_LABEL_PREFIX));
    assert!(b.starts_with(super::WEBAPP_LABEL_PREFIX));
    assert!(a
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_'));

    let empty = super::webapp_label("   ");
    let dashes = super::webapp_label("---");
    assert_ne!(empty, dashes);
    assert!(empty.starts_with(super::WEBAPP_LABEL_PREFIX));
}

#[test]
fn popup_rate_limiter_enforces_cooldown() {
    use std::sync::atomic::AtomicU64;

    let last = AtomicU64::new(0);
    assert!(super::try_acquire_popup_slot(&last, 10_000, 1500));
    assert!(!super::try_acquire_popup_slot(&last, 10_500, 1500));
    assert!(!super::try_acquire_popup_slot(&last, 11_499, 1500));
    assert!(super::try_acquire_popup_slot(&last, 11_500, 1500));
    assert!(!super::try_acquire_popup_slot(&last, 12_000, 1500));
}

#[test]
fn startup_recovery_handles_invalid_relay_and_corrupt_history_db() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::relay::RelayConfig;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_startup_recovery_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();

    // 1. Invalid saved relay config must not panic and must fall back to default relay
    let broken_relay = RelayConfig {
        enabled: true,
        host: "invalid host with spaces".into(),
        port: 0,
        ..RelayConfig::default()
    };
    let session_path = dir.join("session.json");
    let (sess, effective_relay) =
        super::init_session_with_relay_fallback(&session_path, broken_relay);
    assert!(!effective_relay.enabled);
    assert!(!sess.relay.enabled);

    // 2. Corrupt SQLite DB + corrupt .key must be quarantined and reopened cleanly
    let db_path = dir.join("history.db");
    let key_path = super::append_os_suffix(&db_path, ".key");
    std::fs::write(&db_path, b"not-a-sqlite-database").unwrap();
    std::fs::write(&key_path, b"dpapi:v1:corrupted-base64!!!").unwrap();

    let store = super::open_message_store_with_recovery(&db_path);
    assert!(store
        .list_threads(zalo_core::chat::FolderFilter::All)
        .unwrap()
        .is_empty());

    let entries: Vec<String> = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    assert!(
        entries.iter().any(|n| n.starts_with("history.db.corrupt.")),
        "expected quarantined db file in {entries:?}"
    );
    assert!(
        entries
            .iter()
            .any(|n| n.starts_with("history.db.key.corrupt.")),
        "expected quarantined key file in {entries:?}"
    );

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[cfg(target_os = "windows")]
#[test]
fn mark_of_the_web_ads_path_appends_zone_identifier() {
    use std::path::Path;

    let p = Path::new(r"C:\Users\Demo\Downloads\report.pdf");
    let ads = super::mark_of_the_web_ads_path(p);
    assert_eq!(
        ads.to_string_lossy(),
        r"C:\Users\Demo\Downloads\report.pdf:Zone.Identifier"
    );
    assert!(super::commands::media::should_apply_mark_of_the_web(p));
    assert!(super::commands::media::should_apply_mark_of_the_web(Path::new(r"C:\a\setup.exe")));
    for excel in [
        r"C:\a\report.xls",
        r"C:\a\report.xlsx",
        r"C:\a\macro.xlsm",
        r"C:\a\binary.xlsb",
        r"C:\a\tpl.xltm",
    ] {
        assert!(
            !super::commands::media::should_apply_mark_of_the_web(Path::new(excel)),
            "Excel workbook should not be tagged with Zone.Identifier: {excel}"
        );
    }
}

#[test]
fn fetch_image_data_url_passthrough_rejects_svg_non_media_and_oversized_payloads() {
    // Non-data URLs return Ok(None) so caller proceeds to remote HTTP fetch
    assert_eq!(
        super::validate_media_data_url_passthrough("https://photo.zdn.vn/a.jpg").unwrap(),
        None
    );

    // Valid raster image, audio, and video data URLs pass through
    for ok in [
        "data:image/png;base64,iVBORw0KGgo=",
        "  DATA:IMAGE/JPEG;base64,/9j/4AAQ  ",
        "data:audio/mpeg;base64,SUQz",
        "data:video/mp4;base64,AAAA",
    ] {
        let out = super::validate_media_data_url_passthrough(ok).unwrap();
        assert_eq!(out.as_deref(), Some(ok.trim()));
    }

    // SVG (case-insensitive) and non-media data URLs must be rejected
    for blocked in [
        "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=",
        "DATA:IMAGE/SVG+XML,<svg onload=alert(1)>",
        "data:image/svg+xml;charset=utf-8,%3Csvg%3E",
        "data:image/svg ,foo",
        "data:text/html,<script>alert(1)</script>",
        "data:application/javascript,alert(1)",
        "data:image/,empty-subtype",
        "data:image/png;base64",
        "data:image/png\n;base64,AAAA",
    ] {
        assert!(
            super::validate_media_data_url_passthrough(blocked).is_err(),
            "expected blocked data URL: {blocked}"
        );
    }

    // Oversized data URL (> 15 MiB) must be rejected
    let oversized = format!(
        "data:image/png;base64,{}",
        "A".repeat(super::MAX_PASSTHROUGH_DATA_URL_BYTES)
    );
    assert!(super::validate_media_data_url_passthrough(&oversized).is_err());
}

#[test]
fn search_global_limit_translate_batch_and_webapp_bounds_are_enforced() {
    assert_eq!(super::clamp_search_global_limit(None), 30);
    assert_eq!(super::clamp_search_global_limit(Some(0)), 1);
    assert_eq!(super::clamp_search_global_limit(Some(1)), 1);
    assert_eq!(super::clamp_search_global_limit(Some(45)), 45);
    assert_eq!(super::clamp_search_global_limit(Some(200)), 200);
    assert_eq!(super::clamp_search_global_limit(Some(99_999)), 200);

    assert!(super::validate_translate_batch_len(0).is_ok());
    assert!(super::validate_translate_batch_len(200).is_ok());
    assert!(super::validate_translate_batch_len(201).is_err());

    assert_eq!(
        super::validate_webapp_bounds(10.0, 20.0, 800.0, 600.0).unwrap(),
        (800.0, 600.0)
    );
    assert_eq!(
        super::validate_webapp_bounds(0.0, 0.0, 10.0, -5.0).unwrap(),
        (120.0, 120.0)
    );
    assert!(super::validate_webapp_bounds(f64::NAN, 0.0, 400.0, 300.0).is_err());
    assert!(super::validate_webapp_bounds(0.0, f64::INFINITY, 400.0, 300.0).is_err());
    assert!(super::validate_webapp_bounds(0.0, 0.0, f64::NEG_INFINITY, 300.0).is_err());
    assert!(super::validate_webapp_bounds(0.0, 0.0, 400.0, f64::NAN).is_err());
}

#[test]
fn approved_attachment_paths_allowlist_validates_dedups_and_enforces_cap() {
    use std::collections::VecDeque;
    use std::time::{SystemTime, UNIX_EPOCH};

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_approved_attach_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();

    let approved_file = dir.join("picked.png");
    std::fs::write(&approved_file, b"png").unwrap();
    let unapproved_file = dir.join("secret.txt");
    std::fs::write(&unapproved_file, b"secret").unwrap();

    let mut list = VecDeque::new();
    assert!(super::validate_approved_attachment_path(&list, &approved_file).is_err());
    assert!(super::validate_approved_attachment_path(&list, &unapproved_file).is_err());

    super::record_approved_attachment_path(&mut list, &approved_file);
    super::record_approved_attachment_path(&mut list, &approved_file);
    assert_eq!(list.len(), 1);
    assert!(super::validate_approved_attachment_path(&list, &approved_file).is_ok());
    assert!(super::validate_approved_attachment_path(&list, &unapproved_file).is_err());

    for idx in 0..(super::MAX_APPROVED_ATTACHMENT_PATHS + 5) {
        super::record_approved_attachment_path(&mut list, &dir.join(format!("f_{idx}.bin")));
    }
    assert_eq!(list.len(), super::MAX_APPROVED_ATTACHMENT_PATHS);
    assert!(super::validate_approved_attachment_path(&list, &approved_file).is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn classify_ws_message_unread_respects_window_focus_and_direction() {
    // Outgoing messages (including self-echo from phone) always clear unread regardless of focus.
    assert_eq!(
        super::classify_ws_message_unread(true, None, "peer-1", false),
        (false, true)
    );
    assert_eq!(
        super::classify_ws_message_unread(true, Some("peer-1"), "peer-1", false),
        (false, true)
    );
    assert_eq!(
        super::classify_ws_message_unread(true, Some("peer-1"), "peer-1", true),
        (false, true)
    );

    // Incoming message on active thread is only marked read when main window is visible & focused.
    assert_eq!(
        super::classify_ws_message_unread(false, Some("peer-1"), "peer-1", true),
        (false, true)
    );
    // Unfocused / minimized / hidden active thread must honestly increment SQLite unread.
    assert_eq!(
        super::classify_ws_message_unread(false, Some("peer-1"), "peer-1", false),
        (true, false)
    );
    // Incoming message on another thread or when no thread is active increments unread.
    assert_eq!(
        super::classify_ws_message_unread(false, Some("peer-2"), "peer-1", true),
        (true, false)
    );
    assert_eq!(
        super::classify_ws_message_unread(false, None, "peer-1", true),
        (true, false)
    );
}

#[test]
fn thread_read_synced_payload_matches_frontend_contract() {
    assert_eq!(
        super::build_thread_read_synced_payload("12345", false),
        serde_json::json!({ "thread_id": "12345", "is_unread": false })
    );
    assert_eq!(
        super::build_thread_read_synced_payload("grp-9", true),
        serde_json::json!({ "thread_id": "grp-9", "is_unread": true })
    );
}

#[test]
fn pick_latest_incoming_for_seen_selects_newest_server_incoming_with_msg_type() {
    let mk = |msg_id: &str, sender_id: &str, msg_type: &str, ts: i64, is_outgoing: bool| {
        zalo_core::chat::MessageDto {
            msg_id: msg_id.into(),
            cli_msg_id: None,
            thread_id: "peer-1".into(),
            sender_id: sender_id.into(),
            sender_name: sender_id.into(),
            text: String::new(),
            msg_type: msg_type.into(),
            ts,
            is_outgoing,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }
    };

    assert_eq!(super::pick_latest_incoming_for_seen(&[]), None);
    assert_eq!(
        super::pick_latest_incoming_for_seen(&[mk("100", "me", "chat.text", 1_000, true)]),
        None
    );

    let msgs = vec![
        mk("101", "u1", "chat.text", 1_000, false),
        mk("local-999", "u1", "chat.text", 9_000, false),
        mk("202", "u2", "chat.photo", 3_000, false),
        mk("203", "u3", "share.file", 3_000, false),
        mk("300", "me", "chat.text", 5_000, true),
    ];
    assert_eq!(
        super::pick_latest_incoming_for_seen(&msgs),
        Some(("203".into(), "u3".into(), "share.file".into()))
    );
}

#[test]
fn should_dispatch_ws_event_accepts_live_and_pulled_reaction_cmds() {
    let mk_ev = |cmd: u16| zalo_core::socket::WsEvent {
        cmd,
        sub_cmd: 0,
        version: 1,
        payload: serde_json::json!({}),
    };

    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::chat::parser::CMD_REACTION_PUSH
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::chat::parser::CMD_REACTION_PULL_1_1
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::chat::parser::CMD_REACTION_PULL_GROUP
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PUSH_MSG_1_1
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_CLEAR_UNREAD_1_1
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_CLEAR_UNREAD_GROUP
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PULL_ACK_GROUP
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_E2EE_DELIVER_SEEN_1_1
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_E2EE_DELIVER_SEEN_GROUP
    )));
    assert!(!super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PING
    )));
}

#[test]
fn read_sync_watermark_suppresses_late_offline_msgs_without_hiding_newer_ones() {
    let mut map = std::collections::HashMap::new();
    super::record_read_sync_watermark(&mut map, "u1", false, Some("7451000"));
    assert!(super::is_msg_cleared_by_read_sync(&map, "u1", "7450999"));
    assert!(super::is_msg_cleared_by_read_sync(&map, "u1", "7451000"));
    assert!(!super::is_msg_cleared_by_read_sync(&map, "u1", "7451001"));
    assert!(!super::is_msg_cleared_by_read_sync(&map, "u2", "7451000"));

    // Older clear watermark must not regress a newer watermark
    super::record_read_sync_watermark(&mut map, "u1", false, Some("7450500"));
    assert!(super::is_msg_cleared_by_read_sync(&map, "u1", "7451000"));

    // Explicit mark-unread clears watermark
    super::record_read_sync_watermark(&mut map, "u1", true, None);
    assert!(!super::is_msg_cleared_by_read_sync(&map, "u1", "7451000"));
}

#[test]
fn message_sync_sig_detects_reaction_emoji_count_and_me_changes() {
    let base = zalo_core::chat::MessageDto {
        msg_id: "m1".into(),
        cli_msg_id: Some("c1".into()),
        thread_id: "t1".into(),
        sender_id: "u1".into(),
        sender_name: "Alice".into(),
        text: "hi".into(),
        msg_type: "chat.text".into(),
        ts: 1_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: vec![zalo_core::chat::ReactionSummary {
            emoji: "👍".into(),
            count: 1,
            me: false,
        }],
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };
    let mut switched = base.clone();
    switched.reactions[0].emoji = "❤️".into();
    assert_ne!(
        super::message_sync_sig(&base),
        super::message_sync_sig(&switched),
        "switching reaction emoji with same len must change sync sig"
    );

    let mut self_flagged = base.clone();
    self_flagged.reactions[0].me = true;
    assert_ne!(
        super::message_sync_sig(&base),
        super::message_sync_sig(&self_flagged),
        "changing me flag with same len must change sync sig"
    );
}

#[test]
fn teza_media_query_and_remote_url_validation_enforce_security_boundaries() {
    let uri: tauri::http::Uri =
        "http://teza-media.localhost/resolve?url=https%3A%2F%2Fphoto.zdn.vn%2Fa%2Bb%20c.jpg&kind=video&t=deadbeef&tid=t1&mid=m2"
            .parse()
            .unwrap();
    let parsed = super::parse_teza_media_query(&uri).unwrap();
    assert_eq!(parsed.url, "https://photo.zdn.vn/a+b c.jpg");
    assert_eq!(parsed.kind, "video");
    assert_eq!(parsed.token, "deadbeef");
    assert_eq!(parsed.tid.as_deref(), Some("t1"));
    assert_eq!(parsed.mid.as_deref(), Some("m2"));

    // Default kind is "image" when omitted or unknown
    let uri_default: tauri::http::Uri =
        "teza-media://localhost/resolve?url=https%3A%2F%2Fphoto.zdn.vn%2Fx.png&kind=weird&t=tok"
            .parse()
            .unwrap();
    let parsed_def = super::parse_teza_media_query(&uri_default).unwrap();
    assert_eq!(parsed_def.kind, "image");
    assert_eq!(parsed_def.tid, None);
    assert_eq!(parsed_def.mid, None);

    // Wrong path must return 404
    let bad_path: tauri::http::Uri =
        "http://teza-media.localhost/etc/passwd?t=tok".parse().unwrap();
    assert_eq!(super::parse_teza_media_query(&bad_path).unwrap_err().0, 404);

    // Valid remote URLs pass
    assert!(super::validate_teza_media_remote_url("https://photo.zdn.vn/pic.jpg").is_ok());
    assert!(super::validate_teza_media_remote_url("http://cdn.zdn.vn/v.mp4").is_ok());

    // Local filesystem paths, non-http schemes, internal hosts, and credentials must fail
    for bad in [
        "",
        "   ",
        r"C:\Windows\win.ini",
        r"\\server\share\secret.txt",
        "/etc/passwd",
        "file:///C:/Windows/win.ini",
        "data:image/png;base64,AAAA",
        "javascript:alert(1)",
        "teza-media://localhost/resolve?url=https://a.b",
        "http://teza-media.localhost/resolve?url=https://a.b",
        "http://tauri.localhost/index.html",
        "http://ipc.localhost/cmd",
        "https://user:pass@photo.zdn.vn/a.jpg",
        "https://photo.zdn.vn/a.jpg\r\nX-Inject: 1",
    ] {
        assert!(
            super::validate_teza_media_remote_url(bad).is_err(),
            "expected validate_teza_media_remote_url to reject: {bad:?}"
        );
    }
}

#[test]
fn http_byte_range_parser_handles_video_streaming_windows_and_edge_cases() {
    use super::{
        parse_http_byte_range, ParsedByteRange, MEDIA_PROTOCOL_MAX_EXPLICIT_RANGE_BYTES,
        MEDIA_PROTOCOL_RANGE_WINDOW_BYTES,
    };

    // Open-ended range on a 50 MiB video caps to 2 MiB slice for O(1) RAM streaming
    let total = 50 * 1024 * 1024;
    assert_eq!(
        parse_http_byte_range("bytes=0-", total),
        ParsedByteRange::Valid {
            start: 0,
            end_inclusive: MEDIA_PROTOCOL_RANGE_WINDOW_BYTES - 1,
        }
    );
    // Second window near EOF clamps to total - 1
    assert_eq!(
        parse_http_byte_range(&format!("bytes={}-", total - 100), total),
        ParsedByteRange::Valid {
            start: total - 100,
            end_inclusive: total - 1,
        }
    );
    // Closed range within limit
    assert_eq!(
        parse_http_byte_range("bytes=1024-4095", total),
        ParsedByteRange::Valid {
            start: 1024,
            end_inclusive: 4095,
        }
    );
    // Oversized explicit closed range is capped to max window
    assert_eq!(
        parse_http_byte_range("bytes=0-40000000", total),
        ParsedByteRange::Valid {
            start: 0,
            end_inclusive: MEDIA_PROTOCOL_MAX_EXPLICIT_RANGE_BYTES - 1,
        }
    );
    // Suffix range (e.g. MP4 moov atom at tail)
    assert_eq!(
        parse_http_byte_range("bytes=-4096", total),
        ParsedByteRange::Valid {
            start: total - 4096,
            end_inclusive: total - 1,
        }
    );
    // Unsatisfiable ranges
    assert_eq!(
        parse_http_byte_range(&format!("bytes={total}-"), total),
        ParsedByteRange::Unsatisfiable
    );
    assert_eq!(
        parse_http_byte_range("bytes=-0", total),
        ParsedByteRange::Unsatisfiable
    );
    assert_eq!(
        parse_http_byte_range("bytes=0-0", 0),
        ParsedByteRange::Unsatisfiable
    );
    // Ignored / malformed / multi-range
    assert_eq!(
        parse_http_byte_range("items=0-5", total),
        ParsedByteRange::Ignore
    );
    assert_eq!(
        parse_http_byte_range("bytes=0-10, 20-30", total),
        ParsedByteRange::Ignore
    );
    assert_eq!(
        parse_http_byte_range("bytes=200-100", total),
        ParsedByteRange::Ignore
    );
}

#[test]
fn media_protocol_responses_set_security_and_range_headers() {
    let mut hdrs = tauri::http::HeaderMap::new();
    hdrs.insert(
        "origin",
        tauri::http::HeaderValue::from_static("http://tauri.localhost"),
    );
    assert_eq!(
        super::allowed_media_cors_origin(&hdrs).as_deref(),
        Some("http://tauri.localhost")
    );
    hdrs.insert(
        "origin",
        tauri::http::HeaderValue::from_static("https://evil.example"),
    );
    assert_eq!(super::allowed_media_cors_origin(&hdrs), None);

    let cd = super::file_dialog::build_inline_content_disposition("clip.mp4");
    let resp = super::build_media_success_response(
        206,
        "video/mp4",
        1024,
        Some("bytes 0-1023/4096".into()),
        Some(cd.as_str()),
        Some("http://tauri.localhost"),
        vec![0u8; 1024],
    );
    assert_eq!(resp.status().as_u16(), 206);
    assert_eq!(resp.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        resp.headers().get("content-range").unwrap(),
        "bytes 0-1023/4096"
    );
    assert_eq!(
        resp.headers().get("content-disposition").unwrap(),
        cd.as_str()
    );
    assert_eq!(resp.headers().get("content-length").unwrap(), "1024");
    assert_eq!(resp.headers().get("content-type").unwrap(), "video/mp4");
    assert_eq!(
        resp.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert_eq!(
        resp.headers().get("cache-control").unwrap(),
        "private, max-age=86400"
    );
    assert_eq!(
        resp.headers().get("access-control-allow-origin").unwrap(),
        "http://tauri.localhost"
    );

    let err_resp = super::build_media_error_response(415, "SVG blocked", None, None);
    assert_eq!(err_resp.status().as_u16(), 415);
    assert_eq!(
        err_resp.headers().get("x-content-type-options").unwrap(),
        "nosniff"
    );
    assert!(err_resp
        .headers()
        .get("access-control-allow-origin")
        .is_none());

    // Non-Range HEAD always returns 200 OK with full Content-Length (0 RAM body),
    // even for >8 MiB videos/files; non-Range GET still caps large non-image payloads.
    let half_gib = 512 * 1024 * 1024;
    assert!(super::should_serve_full_without_range(
        true, "video", half_gib
    ));
    assert!(super::should_serve_full_without_range(
        true, "file", half_gib
    ));
    assert!(!super::should_serve_full_without_range(
        false, "video", half_gib
    ));
    assert!(super::should_serve_full_without_range(
        false,
        "video",
        super::MEDIA_PROTOCOL_DIRECT_FULL_MAX_BYTES
    ));
    assert!(super::should_serve_full_without_range(
        false,
        "image",
        32 * 1024 * 1024
    ));
}

#[test]
fn custom_vault_dir_and_ws_auto_cache_classification_are_strict() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::media_vault::MediaVaultConfig;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let base = std::env::temp_dir().join(format!("teza_vault_dir_val_{stamp}"));
    std::fs::create_dir_all(&base).unwrap();
    let file = base.join("not_a_dir.txt");
    std::fs::write(&file, b"hi").unwrap();
    let new_sub = base.join("custom_media_vault");

    assert_eq!(super::validate_custom_vault_dir(None).unwrap(), None);
    assert_eq!(
        super::validate_custom_vault_dir(Some("   ".into())).unwrap(),
        None
    );
    assert!(super::validate_custom_vault_dir(Some("relative/path".into())).is_err());
    assert!(super::validate_custom_vault_dir(Some("C:\\bad\0dir".into())).is_err());
    assert!(super::validate_custom_vault_dir(Some(
        file.to_string_lossy().into_owned()
    ))
    .is_err());
    let created = super::validate_custom_vault_dir(Some(
        new_sub.to_string_lossy().into_owned(),
    ))
    .unwrap();
    assert!(created.is_some());
    assert!(new_sub.is_dir());

    // WS auto-cache classification & config gating
    let cfg = MediaVaultConfig::default();
    assert_eq!(super::classify_ws_auto_cache_kind("chat.photo"), Some("image"));
    assert_eq!(super::classify_ws_auto_cache_kind("chat.sticker"), Some("image"));
    assert_eq!(super::classify_ws_auto_cache_kind("chat.voice"), Some("audio"));
    assert_eq!(super::classify_ws_auto_cache_kind("chat.video"), Some("video"));
    assert_eq!(super::classify_ws_auto_cache_kind("share.file"), Some("file"));
    assert_eq!(super::classify_ws_auto_cache_kind("chat.link"), None);
    assert_eq!(super::classify_ws_auto_cache_kind("chat.text"), None);

    assert!(super::should_auto_cache_kind(&cfg, "image"));
    assert!(super::should_auto_cache_kind(&cfg, "audio"));
    assert!(!super::should_auto_cache_kind(&cfg, "video"));
    assert!(!super::should_auto_cache_kind(&cfg, "file"));

    // Auto-download incoming files (< 20 MB default ON, strict executable guard)
    assert!(cfg.auto_download_files);
    assert_eq!(cfg.auto_download_max_mb, 20);
    let twenty_mb = 20 * 1024 * 1024;
    assert!(super::should_auto_download_incoming_file(
        &cfg,
        Some("BaoCao_T12.xlsx"),
        "https://f10-zpc.zdn.vn/BaoCao_T12.xlsx",
        Some(5 * 1024 * 1024),
    ));
    assert!(super::should_auto_download_incoming_file(
        &cfg,
        Some("MacroSheet.xlsm"),
        "https://f10-zpc.zdn.vn/MacroSheet.xlsm",
        Some(twenty_mb),
    ));
    assert!(super::should_auto_download_incoming_file(
        &cfg,
        Some("HoaDon.pdf"),
        "https://f10-zpc.zdn.vn/HoaDon.pdf",
        None, // unknown metadata size still passes pre-gate; MediaVault enforces 20 MiB cap on wire
    ));
    // Oversized (> 20 MB) or empty (0 B) skipped at 0 network bytes
    assert!(!super::should_auto_download_incoming_file(
        &cfg,
        Some("BigArchive.zip"),
        "https://f10-zpc.zdn.vn/BigArchive.zip",
        Some(twenty_mb + 1),
    ));
    assert!(!super::should_auto_download_incoming_file(
        &cfg,
        Some("empty.txt"),
        "https://f10-zpc.zdn.vn/empty.txt",
        Some(0),
    ));
    // Dangerous executable extensions blocked regardless of small size
    for dangerous in [
        "setup.exe",
        "patch.MSI",
        "run.bat",
        "script.ps1",
        "shortcut.lnk",
        "dropper.vbs",
    ] {
        assert!(
            !super::should_auto_download_incoming_file(
                &cfg,
                Some(dangerous),
                "https://f10-zpc.zdn.vn/blob",
                Some(512 * 1024),
            ),
            "dangerous file must never auto-download: {dangerous}"
        );
    }
    assert!(!super::should_auto_download_incoming_file(
        &cfg,
        None,
        "https://f10-zpc.zdn.vn/trojan.exe",
        Some(1024),
    ));
    // Inline Teza Excel XML table skips Downloads clutter while normal XML invoices are allowed
    assert!(!super::should_auto_download_incoming_file(
        &cfg,
        Some("Bang_Excel_20261216_001020.xml"),
        "https://f10-zpc.zdn.vn/Bang_Excel_20261216_001020.xml",
        Some(12_000),
    ));
    assert!(super::should_auto_download_incoming_file(
        &cfg,
        Some("HoaDonDienTu_001.xml"),
        "https://f10-zpc.zdn.vn/HoaDonDienTu_001.xml",
        Some(12_000),
    ));
    // Disabled config blocks everything
    let disabled_cfg = MediaVaultConfig {
        auto_download_files: false,
        ..MediaVaultConfig::default()
    };
    assert!(!super::should_auto_download_incoming_file(
        &disabled_cfg,
        Some("BaoCao.xlsx"),
        "https://f10-zpc.zdn.vn/BaoCao.xlsx",
        Some(1024),
    ));

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn media_vault_probe_and_streaming_export_roundtrip_encrypted_large_blob() {
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::sync::Mutex;
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::media_vault::{MediaVault, MediaVaultConfig};
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_vault_rt_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();

    let paths = StoragePaths::from_dir(&dir).unwrap();
    let store = Arc::new(Mutex::new(
        MessageStore::open(&paths.history_db(Some("u1"))).unwrap(),
    ));
    let vault = MediaVault::open(&paths, Some("u1"), MediaVaultConfig::default()).unwrap();

    // Build >160 KiB synthetic ZIP/XLSX payload so probe reads head + tail in O(1) RAM
    let mut payload = b"PK\x03\x04\x14\x00\x00\x00\x00\x00".to_vec();
    payload.resize(170_000, 0x42);
    payload.extend_from_slice(b"xl/workbook.xml\x00PK\x05\x06");

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let obj = vault
            .ingest_bytes(
                &store,
                &payload,
                "file",
                "application/octet-stream",
                Some("https://file-stal-9.dlfl.vn/gr/abc/blob"),
                Some(("t1", "m1")),
                Some("report"),
            )
            .await
            .unwrap();
        assert!(obj.is_encrypted);

        let probe = super::read_vault_probe_bytes(&vault, &obj).await;
        assert!(probe.len() <= (super::VAULT_PROBE_WINDOW_BYTES * 2) as usize);
        let (resolved_name, resolved_ext) = super::file_dialog::resolve_download_filename_and_ext(
            "download",
            None,
            "https://file-stal-9.dlfl.vn/gr/abc/blob",
            "https://file-stal-9.dlfl.vn/gr/abc/blob",
            &obj.mime,
            &probe,
        );
        assert_eq!(resolved_name, "download.xlsx");
        assert_eq!(resolved_ext.as_deref(), Some("xlsx"));

        let export_path = dir.join("exported.xlsx");
        let written = vault.export_to_path(&obj, &export_path).await.unwrap();
        assert_eq!(written, payload.len() as u64);
        assert_eq!(std::fs::read(&export_path).unwrap(), payload);
    });

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn gdrive_relay_exclusion_gate_and_status_snapshot_formatting() {
    use zalo_core::gdrive::{
        CloudMasterKey, GDriveStoredConfig, GDriveTokens, GDRIVE_PHASE_IDLE,
        GDRIVE_PHASE_PAUSED_RELAY, GDRIVE_PHASE_UPLOADING_MEDIA,
    };
    use zalo_core::store::CloudMediaBreakdown;

    // 1. Strict Relay exclusion helper
    assert!(super::check_gdrive_relay_gate(false).is_ok());
    let blocked_err = super::check_gdrive_relay_gate(true).unwrap_err();
    assert!(
        blocked_err.to_ascii_lowercase().contains("relay"),
        "unexpected error message: {blocked_err}"
    );

    // 2. Status snapshot formatting when Relay is ON vs OFF
    let inner = super::GDriveInner {
        uid: Some("u42".into()),
        config: GDriveStoredConfig {
            client_id: "test-client-id.apps.googleusercontent.com".into(),
            client_secret_dpapi_b64: None,
            token_broker_url: String::new(),
            sync_enabled: true,
            sync_media: true,
            sync_history: true,
            auto_sync_interval_secs: 300,
        },
        tokens: Some(GDriveTokens {
            access_token: "ya29.secret".into(),
            refresh_token: "1//refresh".into(),
            expires_at_epoch_secs: 9_999_999_999,
            account_email: Some("alice@example.com".into()),
            account_name: Some("Alice".into()),
            root_folder_id: Some("r1".into()),
            uid_folder_id: Some("u1".into()),
            blobs_folder_id: Some("b1".into()),
            history_folder_id: Some("h1".into()),
            manifest_file_id: Some("m1".into()),
        }),
        master_key: Some(CloudMasterKey::from_bytes([7u8; 32])),
        has_remote_manifest: true,
        syncing: true,
        phase: GDRIVE_PHASE_UPLOADING_MEDIA.to_string(),
        progress_done: 3,
        progress_total: 10,
        last_sync_ts: Some(1_700_000_000_000),
        last_history_sync_ts: Some(1_700_000_000_000),
        last_error: None,
    };
    let breakdown = CloudMediaBreakdown {
        total_bytes: 2048,
        total_count: 2,
        images_bytes: 2048,
        videos_bytes: 0,
        voice_bytes: 0,
        files_bytes: 0,
        pending_count: 4,
        pending_bytes: 8192,
    };

    let paused = super::build_gdrive_status_snapshot(true, &inner, &breakdown);
    assert!(paused.relay_blocked);
    assert_eq!(paused.phase, GDRIVE_PHASE_PAUSED_RELAY);
    assert!(!paused.syncing);
    assert_eq!(paused.progress_done, 0);
    assert_eq!(paused.progress_total, 0);
    assert!(paused.connected);
    assert!(paused.vault_unlocked);
    assert_eq!(paused.account_email.as_deref(), Some("alice@example.com"));
    assert_eq!(paused.root_folder_id.as_deref(), Some("r1"));

    let active = super::build_gdrive_status_snapshot(false, &inner, &breakdown);
    assert!(!active.relay_blocked);
    assert_eq!(active.root_folder_id.as_deref(), Some("r1"));
    assert_eq!(active.phase, GDRIVE_PHASE_UPLOADING_MEDIA);
    assert!(active.syncing);
    assert_eq!(active.progress_done, 3);
    assert_eq!(active.progress_total, 10);
    assert_eq!(active.pending_media_count, 4);
    assert_eq!(active.pending_media_bytes, 8192);

    // Stale paused_relay phase normalizes back to idle once Relay is disabled
    let mut paused_inner = inner;
    paused_inner.syncing = false;
    paused_inner.phase = GDRIVE_PHASE_PAUSED_RELAY.to_string();
    let resumed = super::build_gdrive_status_snapshot(false, &paused_inner, &breakdown);
    assert!(!resumed.relay_blocked);
    assert_eq!(resumed.phase, GDRIVE_PHASE_IDLE);
    assert!(!resumed.syncing);
}

#[test]
fn gdrive_passphrase_validation_and_prune_cutoff_calculation() {
    // Passphrase validation (< 8 chars or whitespace-only rejected; >= 8 accepted)
    assert!(super::validate_gdrive_passphrase("").is_err());
    assert!(super::validate_gdrive_passphrase("short77").is_err());
    assert!(super::validate_gdrive_passphrase("        ").is_err());
    assert!(super::validate_gdrive_passphrase("   1234567   ").is_err());
    assert!(super::validate_gdrive_passphrase("12345678").is_ok());
    assert!(super::validate_gdrive_passphrase("mật khẩu mạnh").is_ok());

    // Prune age cutoff calculation
    let now_ms: i64 = 1_750_000_000_000;
    assert_eq!(super::compute_prune_cutoff_ts_ms(now_ms, 0), now_ms);
    assert_eq!(
        super::compute_prune_cutoff_ts_ms(now_ms, 30),
        now_ms - 30 * 86_400_000
    );
    assert_eq!(
        super::compute_prune_cutoff_ts_ms(now_ms, 90),
        now_ms - 90 * 86_400_000
    );
    assert_eq!(
        super::compute_prune_cutoff_ts_ms(now_ms, 365),
        now_ms - 365 * 86_400_000
    );
    // Must never panic on extreme day counts
    let _ = super::compute_prune_cutoff_ts_ms(now_ms, u32::MAX);
}

#[test]
fn gdrive_tier2_rehydration_gating_respects_relay_lock_and_expiry() {
    use zalo_core::session::MediaDownloadError;
    use zalo_core::store::{
        MediaObjectRecord, MEDIA_LOCAL_STATE_LOCAL, MEDIA_LOCAL_STATE_MISSING,
    };

    let make_obj = |local_state: i32, cloud_file_id: Option<&str>| MediaObjectRecord {
        sha256: "a".repeat(64),
        kind: "video".into(),
        mime: "video/mp4".into(),
        size_bytes: 123_456,
        thumb_sha256: None,
        width: None,
        height: None,
        duration_ms: None,
        local_state,
        local_rel_path: None,
        is_encrypted: true,
        pin_count: 0,
        created_ts: 1,
        last_accessed_ts: 1,
        cloud_provider: cloud_file_id.map(|_| "gdrive".into()),
        cloud_file_id: cloud_file_id.map(str::to_string),
        cloud_encrypted: true,
        cloud_key_ver: 1,
        cloud_synced_ts: Some(10),
    };

    let expired_err = anyhow::Error::new(MediaDownloadError::CdnExpired { status: 403 });
    let transient_err = anyhow::anyhow!("network timeout");
    let evicted_cloud = make_obj(MEDIA_LOCAL_STATE_MISSING, Some("gd-file-1"));
    let local_cloud = make_obj(MEDIA_LOCAL_STATE_LOCAL, Some("gd-file-1"));
    let no_cloud = make_obj(MEDIA_LOCAL_STATE_MISSING, None);

    // Relay active MUST ALWAYS block Tier 2 rehydration
    assert!(!super::should_trigger_gdrive_rehydration(
        true,
        true,
        &expired_err,
        Some(&evicted_cloud)
    ));
    // Locked/disconnected Drive MUST block Tier 2 rehydration
    assert!(!super::should_trigger_gdrive_rehydration(
        false,
        false,
        &expired_err,
        Some(&evicted_cloud)
    ));
    // No cloud_file_id -> cannot rehydrate
    assert!(!super::should_trigger_gdrive_rehydration(
        false,
        true,
        &expired_err,
        Some(&no_cloud)
    ));
    // CDN expired + cloud_file_id + !relay + unlocked -> triggers rehydration
    assert!(super::should_trigger_gdrive_rehydration(
        false,
        true,
        &expired_err,
        Some(&local_cloud)
    ));
    // Evicted local blob (local_state == 0) + cloud_file_id + !relay + unlocked -> triggers rehydration
    assert!(super::should_trigger_gdrive_rehydration(
        false,
        true,
        &transient_err,
        Some(&evicted_cloud)
    ));
    // Present local state + non-expired transient error -> does not trigger Drive rehydration
    assert!(!super::should_trigger_gdrive_rehydration(
        false,
        true,
        &transient_err,
        Some(&local_cloud)
    ));
}

#[test]
fn gdrive_rehydrate_singleflight_guard_never_loses_follower_wakeup() {
    use std::collections::HashMap;
    use std::sync::Mutex as StdMutex;

    let map: StdMutex<HashMap<String, tokio::sync::watch::Receiver<bool>>> =
        StdMutex::new(HashMap::new());
    let sha = "b".repeat(64);
    let (tx, rx) = tokio::sync::watch::channel(false);
    map.lock().unwrap().insert(sha.clone(), rx);
    let leader_guard = super::RehydrateLeaderGuard {
        map: &map,
        sha: sha.clone(),
        tx: Some(tx),
    };
    // Follower clones receiver while Leader is active
    let mut follower_rx = map.lock().unwrap().get(&sha).unwrap().clone();
    // Leader finishes and drops BEFORE Follower begins awaiting `wait_for`
    drop(leader_guard);
    assert!(
        !map.lock().unwrap().contains_key(&sha),
        "leader drop must remove singleflight key"
    );

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let res = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            follower_rx.wait_for(|&done| done),
        )
        .await
        .expect("follower must wake immediately without lost-wakeup deadlock");
        assert!(res.is_ok());
        assert!(*res.unwrap());
    });
}

#[test]
fn social_ws_event_dto_serializes_and_deserializes_exact_contract() {
    let ev = super::SocialWsEventDto {
        kind: "group_left".to_string(),
        thread_id: Some("987654321".to_string()),
        user_id: None,
        self_removed: true,
    };
    let v = serde_json::to_value(&ev).expect("serialize SocialWsEventDto");
    assert_eq!(v["kind"], "group_left");
    assert_eq!(v["thread_id"], "987654321");
    assert!(v["user_id"].is_null());
    assert_eq!(v["self_removed"], true);
    let roundtrip: super::SocialWsEventDto =
        serde_json::from_value(v).expect("deserialize SocialWsEventDto");
    assert_eq!(roundtrip, ev);

    let friend_ev = super::SocialWsEventDto {
        kind: "friend_added".to_string(),
        thread_id: None,
        user_id: Some("123456789".to_string()),
        self_removed: false,
    };
    let fv = serde_json::to_value(&friend_ev).expect("serialize friend event");
    assert_eq!(fv["kind"], "friend_added");
    assert!(fv["thread_id"].is_null());
    assert_eq!(fv["user_id"], "123456789");
    assert_eq!(fv["self_removed"], false);
    let roundtrip_friend: super::SocialWsEventDto =
        serde_json::from_value(fv).expect("deserialize friend event");
    assert_eq!(roundtrip_friend, friend_ev);
}

#[test]
fn social_input_validation_helpers_clean_and_reject_invalid_inputs() {
    // User ID validation
    assert_eq!(
        super::validate_social_user_id("  123456_0 ").unwrap(),
        "123456"
    );
    assert_eq!(super::validate_social_user_id("998877").unwrap(), "998877");
    assert!(super::validate_social_user_id("").is_err());
    assert!(super::validate_social_user_id("   ").is_err());
    assert!(super::validate_social_user_id("_0").is_err());

    // Group ID validation
    assert_eq!(
        super::validate_social_group_id(" g123456789 ").unwrap(),
        "123456789"
    );
    assert_eq!(
        super::validate_social_group_id("group_555666").unwrap(),
        "555666"
    );
    assert_eq!(
        super::validate_social_group_id("G777888").unwrap(),
        "777888"
    );
    assert!(super::validate_social_group_id("").is_err());
    assert!(super::validate_social_group_id("   ").is_err());
    assert!(super::validate_social_group_id("group_").is_err());
    assert!(super::validate_social_group_id("g").is_err());

    // Member IDs normalization, dedup, and self-kick guard
    let cleaned = super::normalize_social_member_ids(
        &[
            " 111_0 ".to_string(),
            "".to_string(),
            "222".to_string(),
            "111".to_string(),
            "   ".to_string(),
        ],
        Some("999_0"),
    )
    .unwrap();
    assert_eq!(cleaned, vec!["111".to_string(), "222".to_string()]);
    assert!(super::normalize_social_member_ids(&[], Some("999")).is_err());
    assert!(super::normalize_social_member_ids(&["   ".to_string()], Some("999")).is_err());
    assert!(
        super::normalize_social_member_ids(
            &["111".to_string(), "999_0".to_string()],
            Some("999")
        )
        .is_err()
    );

    // Friend request message normalization and UTF-8 safe truncation
    assert_eq!(super::normalize_friend_request_message(None), None);
    assert_eq!(super::normalize_friend_request_message(Some("   \t\n ")), None);
    assert_eq!(
        super::normalize_friend_request_message(Some("  Xin chào bạn!  ")),
        Some("Xin chào bạn!".to_string())
    );
    let long_vi = "Chào ".repeat(50); // 250 Unicode chars with diacritics
    let truncated = super::normalize_friend_request_message(Some(&long_vi)).unwrap();
    assert_eq!(truncated.chars().count(), 150);
}

#[test]
fn build_media_success_response_emits_and_sanitizes_content_disposition() {
    let cd = super::file_dialog::build_inline_content_disposition("Báo cáo quý 1.png");
    let resp = super::build_media_success_response(
        200,
        "image/png",
        4,
        None,
        Some(cd.as_str()),
        None,
        vec![137, 80, 78, 71],
    );
    assert_eq!(resp.status().as_u16(), 200);
    let hdr = resp
        .headers()
        .get("content-disposition")
        .expect("content-disposition header should be emitted")
        .to_str()
        .unwrap();
    assert!(hdr.starts_with("inline; filename=\""), "unexpected header: {hdr}");
    assert!(hdr.contains(".png\""), "expected .png ASCII fallback in {hdr}");
    assert!(hdr.contains("filename*=UTF-8''"), "expected RFC 5987 UTF-8 param in {hdr}");

    // None omits content-disposition
    let no_cd = super::build_media_success_response(
        200,
        "image/jpeg",
        2,
        None,
        None,
        None,
        vec![0xFF, 0xD8],
    );
    assert!(no_cd.headers().get("content-disposition").is_none());

    // Control characters (CRLF header injection attempt) must be suppressed cleanly
    let injected = super::build_media_success_response(
        200,
        "image/png",
        2,
        None,
        Some("inline; filename=\"a.png\"\r\nX-Evil: 1"),
        None,
        vec![1, 2],
    );
    assert_eq!(injected.status().as_u16(), 200);
    assert!(injected.headers().get("content-disposition").is_none());
    assert!(injected.headers().get("x-evil").is_none());
}

#[test]
fn unwrap_teza_media_url_extracts_remote_url_and_msg_ref_safely() {
    // Direct HTTPS URL passes through untouched
    let (u, tid, mid) =
        super::unwrap_teza_media_url("https://photo.zdn.vn/original/pic.webp").unwrap();
    assert_eq!(u, "https://photo.zdn.vn/original/pic.webp");
    assert_eq!(tid, None);
    assert_eq!(mid, None);

    // Windows WebView2 loopback protocol URL unwraps inner URL + tid/mid
    let (u2, tid2, mid2) = super::unwrap_teza_media_url(
        "http://teza-media.localhost/resolve?url=https%3A%2F%2Fphoto.zdn.vn%2Fimg_123&kind=image&t=secret&tid=thread-9&mid=msg-42",
    )
    .unwrap();
    assert_eq!(u2, "https://photo.zdn.vn/img_123");
    assert_eq!(tid2.as_deref(), Some("thread-9"));
    assert_eq!(mid2.as_deref(), Some("msg-42"));

    // HTTPS teza-media.localhost and custom teza-media:// scheme also unwrap cleanly
    let (u3, tid3, mid3) = super::unwrap_teza_media_url(
        "https://teza-media.localhost/resolve?url=https%3A%2F%2Fcdn.zdn.vn%2Fvoice.aac&kind=audio&t=tok",
    )
    .unwrap();
    assert_eq!(u3, "https://cdn.zdn.vn/voice.aac");
    assert_eq!(tid3, None);
    assert_eq!(mid3, None);

    let (u4, tid4, mid4) = super::unwrap_teza_media_url(
        "teza-media://localhost/resolve?url=https%3A%2F%2Fcdn.zdn.vn%2Fdoc.pdf&tid=t1&mid=m2&t=tok",
    )
    .unwrap();
    assert_eq!(u4, "https://cdn.zdn.vn/doc.pdf");
    assert_eq!(tid4.as_deref(), Some("t1"));
    assert_eq!(mid4.as_deref(), Some("m2"));

    // Unsafe inner targets or wrong paths must be rejected
    for bad in [
        "http://teza-media.localhost/resolve?url=file%3A%2F%2F%2FC%3A%2FWindows%2Fwin.ini&t=tok",
        "http://teza-media.localhost/resolve?url=http%3A%2F%2Ftauri.localhost%2Findex.html&t=tok",
        "teza-media://localhost/etc/passwd?url=https%3A%2F%2Fphoto.zdn.vn%2Fa.jpg&t=tok",
        "http://teza-media.localhost/resolve?t=tok",
    ] {
        assert!(
            super::unwrap_teza_media_url(bad).is_err(),
            "expected unwrap_teza_media_url to reject: {bad}"
        );
    }

    assert_eq!(super::normalize_ai_session_id(None).unwrap(), "default");
    assert_eq!(
        super::normalize_ai_session_id(Some("   ")).unwrap(),
        "default"
    );
    assert_eq!(super::normalize_ai_session_id(Some(" work ")).unwrap(), "work");
}

#[test]
fn resolve_phone_country_code_defaults_to_vietnam_and_trims_override() {
    assert_eq!(super::resolve_phone_country_code(None), "84");
    assert_eq!(super::resolve_phone_country_code(Some("")), "84");
    assert_eq!(super::resolve_phone_country_code(Some("   \t ")), "84");
    assert_eq!(super::resolve_phone_country_code(Some("82")), "82");
    assert_eq!(super::resolve_phone_country_code(Some(" +82 ")), "+82");
}

#[test]
fn upsert_incoming_message_dedupes_optimistic_poll_and_merges_sparse_payload() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::chat::{MessageDto, PollDto, PollOptionDto};
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_poll_dedupe_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let mut store = MessageStore::open(&paths.history_db(Some("u-poll"))).unwrap();

    let optimistic_poll = PollDto {
        poll_id: 777,
        question: "Trưa nay ăn gì?".into(),
        options: vec![
            PollOptionDto {
                id: 11,
                content: "Phở".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 12,
                content: "Bún chả".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: true,
        allow_add_option: true,
        is_anonymous: false,
        expired_time: 1_900_000_000_000,
        closed: false,
    };
    let optimistic_msg = MessageDto {
        msg_id: "poll-777".into(),
        cli_msg_id: None,
        thread_id: "grp-100".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn: Trưa nay ăn gì?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_000_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&optimistic_poll).unwrap()
        )),
        ..Default::default()
    };
    assert_eq!(super::real_poll_id_for_dedupe(&optimistic_msg), None);
    store.upsert_message(&optimistic_msg).unwrap();

    // Real server message arrives with sparse poll payload (empty options + generic title)
    let sparse_server_poll = PollDto {
        poll_id: 777,
        question: "Bình chọn".into(),
        options: Vec::new(),
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let mut real_msg = MessageDto {
        msg_id: "90012345".into(),
        cli_msg_id: Some("cli-1".into()),
        thread_id: "grp-100".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_001_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&sparse_server_poll).unwrap()
        )),
        ..Default::default()
    };
    assert_eq!(super::real_poll_id_for_dedupe(&real_msg), Some(777));
    super::upsert_incoming_message(&mut store, &mut real_msg).unwrap();

    let stored = store.load_messages("grp-100", None, 20).unwrap();
    assert_eq!(stored.len(), 1, "optimistic poll card must be deduplicated");
    assert_eq!(stored[0].msg_id, "90012345");
    assert_eq!(stored[0].text, "Bình chọn: Trưa nay ăn gì?");
    let stored_poll = super::parse_message_poll_dto(&stored[0]).unwrap();
    assert_eq!(stored_poll.question, "Trưa nay ăn gì?");
    assert_eq!(stored_poll.options.len(), 2);
    assert!(stored_poll.allow_multi);
    assert!(stored_poll.allow_add_option);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn apply_poll_update_to_store_finds_by_poll_id_merges_partial_and_locks() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::chat::{MessageDto, PollDto, PollOptionDto};
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_poll_update_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let mut store = MessageStore::open(&paths.history_db(Some("u-poll-2"))).unwrap();

    let initial_poll = PollDto {
        poll_id: 888,
        question: "Họp lúc mấy giờ?".into(),
        options: vec![
            PollOptionDto {
                id: 1,
                content: "9h".into(),
                votes: 1,
                voted: true,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 2,
                content: "14h".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: true,
        allow_add_option: true,
        is_anonymous: true,
        expired_time: 1_950_000_000_000,
        closed: false,
    };
    let msg = MessageDto {
        msg_id: "srv-88801".into(),
        cli_msg_id: None,
        thread_id: "grp-200".into(),
        sender_id: "u1".into(),
        sender_name: "An".into(),
        text: "Bình chọn: Họp lúc mấy giờ?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_010_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&initial_poll).unwrap()
        )),
        ..Default::default()
    };
    store.upsert_message(&msg).unwrap();

    // Partial vote/add-option response without question/flags and without msg_id
    let partial_update = PollDto {
        poll_id: 888,
        question: "Bình chọn".into(),
        options: vec![
            PollOptionDto {
                id: 1,
                content: "9h".into(),
                votes: 2,
                voted: true,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 2,
                content: "14h".into(),
                votes: 1,
                voted: false,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 3,
                content: "16h".into(),
                votes: 1,
                voted: true,
                voters: Vec::new(),
            },
        ],
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let (updated_msg, merged) =
        super::apply_poll_update_to_store(&mut store, Some("grp-200"), None, &partial_update)
            .expect("should locate poll message by (thread_id, poll_id) without msg_id");
    assert_eq!(updated_msg.msg_id, "srv-88801");
    assert_eq!(merged.question, "Họp lúc mấy giờ?");
    assert_eq!(merged.options.len(), 3);
    assert!(merged.allow_multi);
    assert!(merged.allow_add_option);
    assert!(merged.is_anonymous);
    assert!(!merged.closed);

    // Lock update without msg_id marks closed = true while preserving metadata
    let lock_update = PollDto {
        closed: true,
        ..partial_update
    };
    let (_, locked) =
        super::apply_poll_update_to_store(&mut store, Some("grp-200"), None, &lock_update)
            .expect("lock update should succeed");
    assert!(locked.closed);
    assert_eq!(locked.question, "Họp lúc mấy giờ?");

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn poll_create_reverse_order_race_merges_into_existing_real_ws_row_without_duplicate() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::chat::{MessageDto, PollDto, PollOptionDto};
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_poll_reverse_race_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let mut store = MessageStore::open(&paths.history_db(Some("u-poll-race"))).unwrap();

    // 1. Real WS poll message arrives and is persisted BEFORE `poll_create` finishes.
    let sparse_ws_poll = PollDto {
        poll_id: 901,
        question: "Bình chọn".into(),
        options: Vec::new(),
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let mut ws_real_msg = MessageDto {
        msg_id: "99001122".into(),
        cli_msg_id: Some("cli-race-1".into()),
        thread_id: "300400".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_020_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&sparse_ws_poll).unwrap()
        )),
        ..Default::default()
    };
    super::upsert_incoming_message(&mut store, &mut ws_real_msg).unwrap();

    // 2. `poll_create` finishes later with synthetic `poll-901` carrying full metadata.
    let created_poll = PollDto {
        poll_id: 901,
        question: "Cuối tuần đi đâu?".into(),
        options: vec![
            PollOptionDto {
                id: 51,
                content: "Đà Lạt".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 52,
                content: "Vũng Tàu".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: true,
        allow_add_option: true,
        is_anonymous: true,
        expired_time: 1_960_000_000_000,
        closed: false,
    };
    let synthetic_created_msg = MessageDto {
        msg_id: "poll-901".into(),
        cli_msg_id: None,
        thread_id: "g300400".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn: Cuối tuần đi đâu?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_020_500,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&created_poll).unwrap()
        )),
        ..Default::default()
    };

    let result =
        super::persist_created_poll_message_in_store(&mut store, synthetic_created_msg)
            .unwrap();
    let merged_msg = match result {
        super::PollCreatePersistResult::MergedIntoReal { msg } => msg,
        super::PollCreatePersistResult::InsertedNew { .. } => {
            panic!("expected reverse-order poll_create to merge into existing real WS row")
        }
    };
    assert_eq!(merged_msg.msg_id, "99001122");
    assert_eq!(merged_msg.text, "Bình chọn: Cuối tuần đi đâu?");
    let merged_poll = super::parse_message_poll_dto(&merged_msg).unwrap();
    assert_eq!(merged_poll.question, "Cuối tuần đi đâu?");
    assert_eq!(merged_poll.options.len(), 2);
    assert!(merged_poll.allow_multi);
    assert!(merged_poll.allow_add_option);
    assert!(merged_poll.is_anonymous);

    // Verify zero duplicate rows in SQLite and messages_fts.
    assert!(store.get_message("300400", "poll-901").unwrap().is_none());
    assert!(store.get_message("g300400", "poll-901").unwrap().is_none());
    let thread_msgs = store.load_messages("300400", None, 20).unwrap();
    assert_eq!(thread_msgs.len(), 1);
    assert_eq!(thread_msgs[0].msg_id, "99001122");
    let fts_hits = store.search_messages("Cuối tuần", 20).unwrap();
    assert_eq!(fts_hits.len(), 1);
    assert_eq!(fts_hits[0].msg_id, "99001122");

    // 3. Normal order (no real WS row yet) inserts the synthetic row as expected.
    let normal_poll = PollDto {
        poll_id: 902,
        question: "Uống trà sữa?".into(),
        options: vec![
            PollOptionDto {
                id: 61,
                content: "Có".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 62,
                content: "Không".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let normal_msg = MessageDto {
        msg_id: "poll-902".into(),
        cli_msg_id: None,
        thread_id: "300400".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Bình chọn: Uống trà sữa?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_021_000,
        is_outgoing: true,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&normal_poll).unwrap()
        )),
        ..Default::default()
    };
    match super::persist_created_poll_message_in_store(&mut store, normal_msg).unwrap() {
        super::PollCreatePersistResult::InsertedNew { msg, .. } => {
            assert_eq!(msg.msg_id, "poll-902");
        }
        super::PollCreatePersistResult::MergedIntoReal { .. } => {
            panic!("expected normal-order poll_create to insert new synthetic row")
        }
    }

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn extract_invoke_body_bytes_decodes_indexed_json_object_and_base64_string() {
    use tauri::ipc::InvokeBody;

    // Cross-realm Uint8Array JSON.stringify produces contiguous "0".."N-1" object
    let indexed_obj = InvokeBody::Json(serde_json::json!({
        "2": 78,
        "0": 137,
        "3": 71,
        "1": 80
    }));
    assert_eq!(
        super::extract_invoke_body_bytes(&indexed_obj, 16)
            .unwrap()
            .as_ref(),
        &[137, 80, 78, 71]
    );
    assert!(super::extract_invoke_body_bytes(&indexed_obj, 3).is_err());

    // Gaps, non-numeric keys, out-of-range bytes, and empty objects must be rejected
    let gapped = InvokeBody::Json(serde_json::json!({ "0": 1, "2": 3 }));
    assert!(super::extract_invoke_body_bytes(&gapped, 16).is_err());
    let bad_val = InvokeBody::Json(serde_json::json!({ "0": 256 }));
    assert!(super::extract_invoke_body_bytes(&bad_val, 16).is_err());
    let empty_obj = InvokeBody::Json(serde_json::json!({}));
    assert!(super::extract_invoke_body_bytes(&empty_obj, 16).is_err());

    // Standard base64 JSON string decodes cleanly and enforces max_bytes
    let b64 = InvokeBody::Json(serde_json::json!("iVBORw=="));
    assert_eq!(
        super::extract_invoke_body_bytes(&b64, 16).unwrap().as_ref(),
        &[137, 80, 78, 71]
    );
    assert!(super::extract_invoke_body_bytes(&b64, 3).is_err());
    let empty_str = InvokeBody::Json(serde_json::json!("   "));
    assert!(super::extract_invoke_body_bytes(&empty_str, 16).is_err());
    let invalid_b64 = InvokeBody::Json(serde_json::json!("not!valid!b64"));
    assert!(super::extract_invoke_body_bytes(&invalid_b64, 16).is_err());
}

#[test]
fn should_dispatch_ws_event_accepts_e2ee_push_and_payload_bearing_unknown_cmds() {
    let mk_ev = |cmd: u16, payload: serde_json::Value| zalo_core::socket::WsEvent {
        cmd,
        sub_cmd: 0,
        version: 1,
        payload,
    };

    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PULL_MSG_E2EE_1_1,
        serde_json::json!({})
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PULL_MSG_E2EE_GROUP,
        serde_json::json!({})
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PUSH_MSG_E2EE_1_1,
        serde_json::json!({})
    )));
    assert!(super::should_dispatch_ws_event(&mk_ev(
        zalo_core::socket::CMD_PUSH_MSG_E2EE_GROUP,
        serde_json::json!({})
    )));

    // Unknown qCmds event carrying chat message payload must be dispatched
    let unknown_stranger_push = mk_ev(
        599,
        serde_json::json!({
            "data": {
                "strangerMsgs": [
                    { "msgId": "7001", "uidFrom": "888777", "idTo": "111222", "content": "Hello" }
                ]
            }
        }),
    );
    assert!(super::should_dispatch_ws_event(&unknown_stranger_push));

    // Unknown event with empty payload stays ignored
    assert!(!super::should_dispatch_ws_event(&mk_ev(
        599,
        serde_json::json!({})
    )));
}

#[test]
fn upsert_incoming_message_merges_real_vs_real_poll_votes_in_place() {
    use std::time::{SystemTime, UNIX_EPOCH};
    use zalo_core::chat::{MessageDto, PollDto, PollOptionDto};
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_poll_real_merge_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let mut store = MessageStore::open(&paths.history_db(Some("u-poll-real"))).unwrap();

    let original_poll = PollDto {
        poll_id: 5501,
        question: "Đi ăn tối lúc mấy giờ?".into(),
        options: vec![
            PollOptionDto {
                id: 1,
                content: "19h".into(),
                votes: 1,
                voted: true,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 2,
                content: "20h".into(),
                votes: 0,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: false,
        allow_add_option: true,
        is_anonymous: false,
        expired_time: 1_999_000_000_000,
        closed: false,
    };
    let mut first_real = MessageDto {
        msg_id: "800001".into(),
        cli_msg_id: Some("cli-5501".into()),
        thread_id: "g9001".into(),
        sender_id: "u-creator".into(),
        sender_name: "Minh".into(),
        text: "Bình chọn: Đi ăn tối lúc mấy giờ?".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_100_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&original_poll).unwrap()
        )),
        ..Default::default()
    };

    let first_was_updated =
        super::upsert_incoming_message(&mut store, &mut first_real).unwrap();
    assert!(
        !first_was_updated,
        "first real poll insertion must report was_updated_existing == false"
    );

    // Second real server message arrives with a brand-new msg_id from someone voting
    let vote_poll = PollDto {
        poll_id: 5501,
        question: "Bình chọn".into(),
        options: vec![
            PollOptionDto {
                id: 1,
                content: "19h".into(),
                votes: 1,
                voted: true,
                voters: Vec::new(),
            },
            PollOptionDto {
                id: 2,
                content: "20h".into(),
                votes: 2,
                voted: false,
                voters: Vec::new(),
            },
        ],
        allow_multi: false,
        allow_add_option: false,
        is_anonymous: false,
        expired_time: 0,
        closed: false,
    };
    let mut vote_msg = MessageDto {
        msg_id: "800099".into(),
        cli_msg_id: Some("cli-5501-vote".into()),
        thread_id: "g9001".into(),
        sender_id: "u-voter".into(),
        sender_name: "Lan".into(),
        text: "Lan đã tham gia bình chọn".into(),
        msg_type: "chat.poll".into(),
        ts: 1_700_000_200_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: Some(format!(
            "teza-poll:{}",
            serde_json::to_string(&vote_poll).unwrap()
        )),
        ..Default::default()
    };

    let second_was_updated =
        super::upsert_incoming_message(&mut store, &mut vote_msg).unwrap();
    assert!(
        second_was_updated,
        "real-vs-real poll vote must report was_updated_existing == true"
    );
    // Caller receives canonical original msg_id/ts/sender with merged poll state
    assert_eq!(vote_msg.msg_id, "800001");
    assert_eq!(vote_msg.ts, 1_700_000_100_000);
    assert_eq!(vote_msg.sender_id, "u-creator");
    assert_eq!(vote_msg.sender_name, "Minh");
    assert_eq!(vote_msg.text, "Bình chọn: Đi ăn tối lúc mấy giờ?");
    let merged_poll = super::parse_message_poll_dto(&vote_msg).unwrap();
    assert_eq!(merged_poll.question, "Đi ăn tối lúc mấy giờ?");
    assert_eq!(merged_poll.options.len(), 2);
    assert_eq!(merged_poll.options[1].votes, 2);
    assert!(merged_poll.allow_add_option);

    // Only 1 row exists in SQLite — no duplicate created
    let rows = store.load_messages("g9001", None, 20).unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].msg_id, "800001");

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn staged_raw_upload_helpers_sanitize_names_and_evict_stale_and_excess_entries() {
    use std::collections::HashMap;
    use std::path::PathBuf;

    assert_eq!(
        super::sanitize_staged_upload_filename("C:\\Users\\Alice\\Pictures\\shot.png"),
        "shot.png"
    );
    assert_eq!(
        super::sanitize_staged_upload_filename("../../etc/passwd"),
        "passwd"
    );
    assert_eq!(super::sanitize_staged_upload_filename("   "), "clipboard.png");
    assert_eq!(super::sanitize_staged_upload_filename(".."), "clipboard.png");

    let mut map = HashMap::new();
    let now_ms: i64 = 10_000_000;
    // 1 expired entry (> 30 min)
    map.insert(
        "expired".to_string(),
        super::StagedRawUpload {
            path: PathBuf::from("expired.part"),
            file_name: "old.png".into(),
            bytes_written: 10,
            created_ms: now_ms - super::STAGED_RAW_UPLOAD_TTL_MS - 1,
        },
    );
    // 16 active entries (exceeds reserve_slot cap of 15)
    for i in 0..super::MAX_STAGED_RAW_UPLOADS {
        map.insert(
            format!("up-{i}"),
            super::StagedRawUpload {
                path: PathBuf::from(format!("up-{i}.part")),
                file_name: format!("f{i}.png"),
                bytes_written: 10,
                created_ms: now_ms - (super::MAX_STAGED_RAW_UPLOADS - i) as i64 * 1000,
            },
        );
    }

    let evicted = super::prune_staged_raw_uploads(&mut map, now_ms, true);
    assert_eq!(evicted.len(), 2);
    assert!(evicted.contains(&PathBuf::from("expired.part")));
    assert!(evicted.contains(&PathBuf::from("up-0.part")));
    assert_eq!(map.len(), super::MAX_STAGED_RAW_UPLOADS - 1);

    // Direct peer thread ID helper
    assert!(super::is_direct_peer_thread_id("88997766", "111", "222"));
    assert!(!super::is_direct_peer_thread_id("g12345", "111", "222"));
    assert!(!super::is_direct_peer_thread_id("cloud_123", "111", "222"));
    assert!(!super::is_direct_peer_thread_id("cloud-me", "111", "222"));
    assert!(!super::is_direct_peer_thread_id("111", "111", "222"));
    assert!(!super::is_direct_peer_thread_id("222", "111", "222"));
}

#[test]
fn local_vault_only_forward_resolution_succeeds_without_attachment_url() {
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::sync::Mutex;
    use zalo_core::chat::messaging;
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::media_vault::{MediaVault, MediaVaultConfig};
    use zalo_core::store::MessageStore;

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_fwd_local_vault_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let store = Arc::new(Mutex::new(
        MessageStore::open(&paths.history_db(Some("u-fwd-local"))).unwrap(),
    ));
    let vault = Arc::new(
        MediaVault::open(
            &paths,
            Some("u-fwd-local"),
            MediaVaultConfig {
                encrypt_at_rest: true,
                ..MediaVaultConfig::default()
            },
        )
        .unwrap(),
    );

    let png_payload = b"\x89PNG\r\n\x1a\nlocal-only-forward-test-bytes".to_vec();

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        // Ingest a local-only media attachment (url_opt = None -> url_hash = "", no original_name)
        let ingested = vault
            .ingest_bytes(
                &store,
                &png_payload,
                "image",
                "image/png",
                None,
                Some(("peer-42", "msg-local-1")),
                None,
            )
            .await
            .unwrap();

        let mm_rec = {
            let guard = store.lock().await;
            guard
                .get_message_media_record("peer-42", "msg-local-1", "primary")
                .unwrap()
                .expect("message_media row must exist")
        };
        assert!(mm_rec.url_hash.is_empty());

        // Even with attachment_url == None, attachment_name == None, original_name == None,
        // effective_forward_attachment_name + is_forwardable_media_message must classify it as media
        let eff_name = super::effective_forward_attachment_name(None, Some(&mm_rec));
        assert_eq!(eff_name, Some("attachment.bin"));
        assert!(messaging::is_forwardable_media_message(
            "chat.photo",
            None,
            eff_name
        ));

        // Named message_media.original_name takes precedence over fallback "attachment.bin"
        let mut mm_named = mm_rec.clone();
        mm_named.original_name = Some("invoice.pdf".to_string());
        assert_eq!(
            super::effective_forward_attachment_name(None, Some(&mm_named)),
            Some("invoice.pdf")
        );
        assert_eq!(
            super::effective_forward_attachment_name(Some("explicit.png"), Some(&mm_named)),
            Some("explicit.png")
        );

        // Local vault lookup resolves directly by (thread_id, msg_id) without any CDN URL
        let resolved = super::resolve_local_vault_media_by_msg(
            &vault,
            &store,
            Some(("peer-42", "msg-local-1")),
        )
        .await
        .expect("local-vault-only media must resolve directly by msg_ref");
        assert_eq!(resolved.sha256, ingested.sha256);
        assert_eq!(resolved.size_bytes, png_payload.len() as u64);

        let exported_path = dir.join("forwarded_local.png");
        vault
            .export_to_path(&resolved, &exported_path)
            .await
            .unwrap();
        assert_eq!(std::fs::read(&exported_path).unwrap(), png_payload);

        // Missing blob on disk must return None cleanly (so caller falls back to GDrive/error)
        if let Some(rel) = resolved.local_rel_path.as_deref() {
            let blob_path = vault.resolve_blob_path(rel).unwrap();
            std::fs::remove_file(&blob_path).unwrap();
        }
        assert!(super::resolve_local_vault_media_by_msg(
            &vault,
            &store,
            Some(("peer-42", "msg-local-1")),
        )
        .await
        .is_none());
    });

    drop(vault);
    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ws_message_fallback_title_rejects_raw_and_suffixed_uids_while_preserving_real_names() {
    let mk = |thread_id: &str, sender_id: &str, sender_name: &str, is_outgoing: bool| {
        zalo_core::chat::MessageDto {
            msg_id: "m1".into(),
            cli_msg_id: None,
            thread_id: thread_id.into(),
            sender_id: sender_id.into(),
            sender_name: sender_name.into(),
            text: "hi".into(),
            msg_type: "chat.text".into(),
            ts: 1_700_000_000_000,
            is_outgoing,
            is_recalled: false,
            is_pinned: false,
            quote: None,
            reactions: Vec::new(),
            attachment_url: None,
            attachment_name: None,
            ..Default::default()
        }
    };

    // _0-suffixed and raw numeric UIDs must NEVER leak as thread fallback title
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001_0", "777001_0", false)),
        None
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "999999", "777001_0", false)),
        None
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001", "777001", false)),
        None
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("peer-abc", "peer-abc", "peer-abc", false)),
        None
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "me", "Alice", true)),
        None
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001", "   ", false)),
        None
    );

    // Real names (including underscores or mixed digits+letters) must pass through
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001_0", "minh_anh", false)),
        Some("minh_anh")
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001_0", "user_123", false)),
        Some("user_123")
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001_0", "2025_team", false)),
        Some("2025_team")
    );
    assert_eq!(
        super::ws_message_fallback_title(&mk("777001", "777001_0", "Nguyễn Văn A", false)),
        Some("Nguyễn Văn A")
    );
}

#[test]
fn classify_ws_message_is_live_separates_live_push_catchup_pull_and_duplicates() {
    use zalo_core::socket;
    // Brand-new real-time push messages always notify regardless of PC clock drift
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MSG_1_1, false, false, false),
        Some(true)
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MSG_GROUP, false, false, false),
        Some(true)
    );
    assert_eq!(
        super::classify_ws_message_is_live(
            socket::CMD_PUSH_MSG_E2EE_1_1,
            false,
            false,
            false
        ),
        Some(true)
    );
    assert_eq!(
        super::classify_ws_message_is_live(
            socket::CMD_PUSH_MSG_E2EE_GROUP,
            false,
            false,
            false
        ),
        Some(true)
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_GET_MSG, false, false, false),
        Some(true)
    );

    // Offline missed-message push (CMD_PUSH_MISS_MSG = 534), pull catchup, auth,
    // and fallback unknown commands must NEVER be forced to `is_live: true`.
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MISS_MSG, false, false, false),
        None
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PULL_MSG_1_1, false, false, false),
        None
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PULL_MSG_GROUP, false, false, false),
        None
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_AUTHEN, false, false, false),
        None
    );
    assert_eq!(
        super::classify_ws_message_is_live(599, false, false, false),
        None
    );

    // Already-stored, already-read-on-phone, or recalled frames are always suppressed
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MSG_1_1, true, false, false),
        Some(false)
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MSG_GROUP, false, true, false),
        Some(false)
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MSG_1_1, false, false, true),
        Some(false)
    );
    assert_eq!(
        super::classify_ws_message_is_live(socket::CMD_PUSH_MISS_MSG, false, false, true),
        Some(false)
    );
}

#[test]
fn ai_session_id_and_cancel_token_registry_lifecycle() {
    assert_eq!(super::normalize_ai_session_id(None).unwrap(), "default");
    assert_eq!(
        super::normalize_ai_session_id(Some("  ")).unwrap(),
        "default"
    );
    assert_eq!(
        super::normalize_ai_session_id(Some(" s-1700000000000-7 ")).unwrap(),
        "s-1700000000000-7"
    );
    assert_eq!(
        zalo_core::ai::sanitize_ai_session_slug("s-1700000000000-7"),
        "s-1700000000000-7"
    );

    // Strict required validator (used by ai_delete_session / ai_rename_session)
    // must explicitly reject empty/whitespace input instead of targeting "default".
    assert!(super::validate_required_ai_session_id("").is_err());
    assert!(super::validate_required_ai_session_id("   ").is_err());
    assert_eq!(
        super::validate_required_ai_session_id(" s-1700000000000-7 ").unwrap(),
        "s-1700000000000-7"
    );

    // Both validators must reject non-canonical IDs that would collide with or
    // collapse into "default" inside `sanitize_ai_session_slug`.
    let long_id = "a".repeat(49);
    for bad in [
        "Session-1",
        "a.1",
        "foo/bar",
        "foo\\bar",
        "../default",
        "con",
        "nul",
        "com1",
        "lpt9",
        long_id.as_str(),
    ] {
        assert!(
            super::normalize_ai_session_id(Some(bad)).is_err(),
            "normalize_ai_session_id must reject invalid session id `{bad}`"
        );
        assert!(
            super::validate_required_ai_session_id(bad).is_err(),
            "validate_required_ai_session_id must reject invalid session id `{bad}`"
        );
    }

    // Canonical IDs at the 48-char boundary must pass and match sanitize_ai_session_slug 1:1.
    let max_valid = "a".repeat(48);
    assert_eq!(
        super::normalize_ai_session_id(Some(&max_valid)).unwrap(),
        max_valid
    );
    assert_eq!(
        zalo_core::ai::sanitize_ai_session_slug(&max_valid),
        max_valid
    );

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        let tokens = std::sync::Arc::new(tokio::sync::Mutex::new(
            std::collections::HashMap::<String, zalo_core::ai::AiCancelToken>::new(),
        ));

        // Normal register -> unregister removes entry cleanly.
        let t1 = super::register_ai_cancel_token(&tokens, "s-1").await;
        assert!(!t1.is_cancelled());
        super::unregister_ai_cancel_token(&tokens, "s-1", &t1).await;
        assert!(!super::cancel_ai_token_for_session(&tokens, "s-1").await);

        // Replacing an active token cancels the stale token and keeps the new token intact
        // even when the stale turn later runs unregister.
        let stale = super::register_ai_cancel_token(&tokens, "s-2").await;
        let current = super::register_ai_cancel_token(&tokens, "s-2").await;
        assert!(stale.is_cancelled());
        assert!(!current.is_cancelled());
        super::unregister_ai_cancel_token(&tokens, "s-2", &stale).await;
        assert!(super::cancel_ai_token_for_session(&tokens, "s-2").await);
        assert!(current.is_cancelled());
        assert!(!super::cancel_ai_token_for_session(&tokens, "s-2").await);

        // Independent sessions and cancel_all_ai_tokens.
        let ta = super::register_ai_cancel_token(&tokens, "default").await;
        let tb = super::register_ai_cancel_token(&tokens, "s-3").await;
        assert!(super::cancel_ai_token_for_session(&tokens, "default").await);
        assert!(ta.is_cancelled());
        assert!(!tb.is_cancelled());
        super::cancel_all_ai_tokens(&tokens).await;
        assert!(tb.is_cancelled());
        assert!(tokens.lock().await.is_empty());
    });
}

#[test]
fn ai_session_epoch_guard_prevents_resurrection_and_orphaned_turns() {
    use std::collections::HashMap;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;
    use std::time::{SystemTime, UNIX_EPOCH};
    use tokio::sync::Mutex;
    use zalo_core::data_dir::StoragePaths;
    use zalo_core::store::{AiStoredMessageDto, MessageStore};

    // Verify AtomicBoolResetGuard always clears installing flag on drop.
    let installing = Arc::new(AtomicBool::new(true));
    {
        let _guard = super::AtomicBoolResetGuard(installing.clone());
        assert!(installing.load(Ordering::SeqCst));
    }
    assert!(!installing.load(Ordering::SeqCst));

    let stamp = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza_tauri_ai_epoch_{stamp}"));
    std::fs::create_dir_all(&dir).unwrap();
    let paths = StoragePaths::from_dir(&dir).unwrap();
    let store = Arc::new(Mutex::new(
        MessageStore::open(&paths.history_db(Some("u-ai-epoch"))).unwrap(),
    ));
    let epochs = Arc::new(Mutex::new(HashMap::<String, u64>::new()));

    let mk_msg = |id: &str, sid: &str, role: &str, content: &str, ts: i64| AiStoredMessageDto {
        id: id.to_string(),
        session_id: sid.to_string(),
        role: role.to_string(),
        content: content.to_string(),
        model: if role == "model" {
            "gpt-4o-mini".to_string()
        } else {
            String::new()
        },
        backend: if role == "model" {
            "zeroclaw".to_string()
        } else {
            String::new()
        },
        ts,
    };

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    rt.block_on(async {
        // 1. Normal turn with unchanged epoch persists both user_msg and model_msg together.
        {
            let s = store.lock().await;
            s.create_ai_session("s-alpha", "Alpha", 1_000).unwrap();
            s.create_ai_session("s-beta", "Beta", 1_000).unwrap();
        }
        let alpha_ep = super::capture_ai_session_epoch(&epochs, "s-alpha").await;
        let beta_ep = super::capture_ai_session_epoch(&epochs, "s-beta").await;

        let u1 = mk_msg("u-1", "s-alpha", "user", "Xin chào", 2_000);
        let m1 = mk_msg("m-1", "s-alpha", "model", "Chào bạn!", 2_001);
        assert!(super::persist_ai_turn_if_epoch_unchanged(
            &store, &epochs, "s-alpha", alpha_ep, &u1, &m1
        )
        .await
        .unwrap());
        {
            let s = store.lock().await;
            let msgs = s.list_ai_messages("s-alpha", 10).unwrap();
            assert_eq!(msgs.len(), 2);
            assert_eq!(msgs[0].id, "u-1");
            assert_eq!(msgs[1].id, "m-1");
        }

        // 2. Concurrent ai_delete_session mid-stream bumps epoch and deletes session;
        //    finishing stream with partial text MUST NOT resurrect the deleted session!
        let alpha_ep2 = super::capture_ai_session_epoch(&epochs, "s-alpha").await;
        {
            let s = store.lock().await;
            super::bump_ai_session_epoch(&epochs, "s-alpha").await;
            s.delete_ai_session("s-alpha").unwrap();
        }
        let u2 = mk_msg("u-2", "s-alpha", "user", "Câu hỏi dở", 3_000);
        let m2 = mk_msg("m-2", "s-alpha", "model", "Trả lời dở...", 3_001);
        let persisted = super::persist_ai_turn_if_epoch_unchanged(
            &store, &epochs, "s-alpha", alpha_ep2, &u2, &m2,
        )
        .await
        .unwrap();
        assert!(!persisted, "deleted session must not be resurrected");
        {
            let s = store.lock().await;
            let sessions = s.list_ai_sessions(50).unwrap();
            assert!(
                !sessions.iter().any(|sess| sess.id == "s-alpha"),
                "s-alpha must remain deleted in ai_sessions"
            );
            assert!(s.list_ai_messages("s-alpha", 10).unwrap().is_empty());
        }

        // 3. Deleting s-alpha must NOT interfere with unrelated s-beta's epoch.
        let ub = mk_msg("u-b1", "s-beta", "user", "Beta?", 4_000);
        let mb = mk_msg("m-b1", "s-beta", "model", "Beta!", 4_001);
        assert!(super::persist_ai_turn_if_epoch_unchanged(
            &store, &epochs, "s-beta", beta_ep, &ub, &mb
        )
        .await
        .unwrap());

        // 4. Concurrent ai_clear_messages mid-stream prevents stale reply pollution.
        let beta_ep2 = super::capture_ai_session_epoch(&epochs, "s-beta").await;
        {
            let s = store.lock().await;
            super::bump_ai_session_epoch(&epochs, "s-beta").await;
            s.clear_ai_messages("s-beta").unwrap();
        }
        let ub2 = mk_msg("u-b2", "s-beta", "user", "Bị clear", 5_000);
        let mb2 = mk_msg("m-b2", "s-beta", "model", "Partial sau clear", 5_001);
        assert!(!super::persist_ai_turn_if_epoch_unchanged(
            &store, &epochs, "s-beta", beta_ep2, &ub2, &mb2
        )
        .await
        .unwrap());
        {
            let s = store.lock().await;
            assert!(s.list_ai_messages("s-beta", 10).unwrap().is_empty());
        }

        // 5. Global bump (logout/session-expiry) invalidates all active captured epochs.
        let beta_ep3 = super::capture_ai_session_epoch(&epochs, "s-beta").await;
        super::bump_all_ai_session_epochs(&epochs).await;
        let ub3 = mk_msg("u-b3", "s-beta", "user", "Sau logout", 6_000);
        let mb3 = mk_msg("m-b3", "s-beta", "model", "Không được lưu", 6_001);
        assert!(!super::persist_ai_turn_if_epoch_unchanged(
            &store, &epochs, "s-beta", beta_ep3, &ub3, &mb3
        )
        .await
        .unwrap());
    });

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn read_raster_image_file_as_data_url_validates_raster_and_rejects_svg() {
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("teza-raster-data-url-test-{ts}"));
    std::fs::create_dir_all(&dir).unwrap();

    // Valid PNG magic header
    let png_path = dir.join("sample.png");
    let png_bytes = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR";
    std::fs::write(&png_path, png_bytes).unwrap();
    let png_url = super::read_raster_image_file_as_data_url(&png_path).unwrap();
    assert!(png_url.starts_with("data:image/png;base64,"));

    // Valid JPEG magic header
    let jpg_path = dir.join("sample.jpg");
    std::fs::write(&jpg_path, [0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10]).unwrap();
    let jpg_url = super::read_raster_image_file_as_data_url(&jpg_path).unwrap();
    assert!(jpg_url.starts_with("data:image/jpeg;base64,"));

    // SVG file must be rejected
    let svg_path = dir.join("evil.svg");
    std::fs::write(&svg_path, b"<svg xmlns='http://www.w3.org/2000/svg'></svg>").unwrap();
    assert!(super::read_raster_image_file_as_data_url(&svg_path).is_err());

    // SVG disguised with .png extension must ALSO be rejected via magic-byte sniffing
    let fake_png_path = dir.join("disguised.png");
    std::fs::write(&fake_png_path, b"<svg><script>alert(1)</script></svg>").unwrap();
    assert!(super::read_raster_image_file_as_data_url(&fake_png_path).is_err());

    // Plain text file must be rejected
    let txt_path = dir.join("notes.txt");
    std::fs::write(&txt_path, b"hello world").unwrap();
    assert!(super::read_raster_image_file_as_data_url(&txt_path).is_err());

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn ws_duplicate_replay_and_unread_watermark_suppress_inflation_and_flicker() {
    let base = zalo_core::chat::MessageDto {
        msg_id: "m-100".into(),
        cli_msg_id: None,
        thread_id: "g-1".into(),
        sender_id: "555111".into(),
        sender_name: "Lan".into(),
        text: "Xin chào".into(),
        msg_type: "chat.text".into(),
        ts: 1_700_000_050_000,
        is_outgoing: false,
        is_recalled: false,
        is_pinned: false,
        quote: None,
        reactions: Vec::new(),
        attachment_url: None,
        attachment_name: None,
        ..Default::default()
    };

    // Unchanged replay (or replay with raw numeric sender_name fallback) -> duplicate skip
    assert!(super::is_duplicate_ws_message_replay(&base, &base));
    let mut raw_sender = base.clone();
    raw_sender.sender_name = "555111".into();
    assert!(super::is_duplicate_ws_message_replay(&base, &raw_sender));

    // Recall transition or changed poll payload -> NOT a duplicate replay
    let mut recalled = base.clone();
    recalled.is_recalled = true;
    assert!(!super::is_duplicate_ws_message_replay(&base, &recalled));

    let mut edited_poll = base.clone();
    edited_poll.attachment_name = Some("teza-poll:{\"poll_id\":9,\"options\":[{\"votes\":2}]}".into());
    assert!(!super::is_duplicate_ws_message_replay(&base, &edited_poll));

    // Already in store -> never increments or clears unread
    assert_eq!(
        super::classify_ws_message_unread_with_state(
            false,
            None,
            "g-1",
            false,
            true,
            false,
            1_700_000_060_000,
            0,
        ),
        (false, false)
    );
    // Already read by thread watermark (`msg_ts <= last_read_in_ts`) -> never increments unread
    assert_eq!(
        super::classify_ws_message_unread_with_state(
            false,
            None,
            "g-1",
            false,
            false,
            false,
            1_700_000_050_000,
            1_700_000_050_000,
        ),
        (false, false)
    );
    // Genuinely new incoming message strictly newer than watermark -> increments unread
    assert_eq!(
        super::classify_ws_message_unread_with_state(
            false,
            None,
            "g-1",
            false,
            false,
            false,
            1_700_000_055_000,
            1_700_000_050_000,
        ),
        (true, false)
    );
}

#[test]
fn ws_reaction_dedup_pre_registers_own_echo_and_preserves_multi_entry_albums() {
    let mut buf = std::collections::VecDeque::new();

    // Pre-registering our own outgoing cliMsgId before HTTP send skips fast WS echoes
    // across single or multi-entry album messages.
    super::record_own_reaction_cli_id_in_buf(&mut buf, "177000111");
    assert!(super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000111",
        "msg-a"
    ));
    assert!(super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000111",
        "msg-b"
    ));

    // If HTTP send fails, forgetting the pre-registered own cliMsgId allows server truth if echoed.
    super::record_own_reaction_cli_id_in_buf(&mut buf, "177000222");
    super::forget_own_reaction_cli_id_in_buf(&mut buf, "177000222");
    assert!(!super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000222",
        "msg-a"
    ));

    // A peer's multi-entry album reaction shares one outer `cliMsgId` across multiple target msg_ids:
    // every target photo must be processed, while an exact redelivery of the same (cliMsgId, msg_id) is skipped!
    assert!(!super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000333",
        "album-photo-1"
    ));
    assert!(!super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000333",
        "album-photo-2"
    ));
    assert!(super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000333",
        "album-photo-1"
    ));
    assert!(super::should_skip_ws_reaction_event_in_buf(
        &mut buf,
        "177000333",
        "album-photo-2"
    ));
}

#[test]
fn extract_created_remote_label_id_handles_single_object_and_multi_label_arrays() {
    let mut existing = std::collections::HashSet::new();
    existing.insert("10".to_string());
    existing.insert("20".to_string());

    // 1. Multi-label array response containing existing labels + newly created label at the end
    let resp_multi = serde_json::json!({
        "error_code": 0,
        "data": {
            "version": 5,
            "labelData": "[{\"id\":10,\"text\":\"Work\"},{\"id\":20,\"text\":\"Friends\"},{\"id\":42,\"text\":\"VIP\"}]"
        }
    });
    assert_eq!(
        super::extract_created_remote_label_id(&resp_multi, "VIP", &existing).as_deref(),
        Some("42")
    );

    // 2. Single JSON object in `labelData` (both stringified and raw object forms per Zalo PC `_parseLabelData`)
    let resp_single_str = serde_json::json!({
        "error_code": 0,
        "data": {
            "labelData": "{\"id\":77,\"text\":\"Family\"}"
        }
    });
    assert_eq!(
        super::extract_created_remote_label_id(&resp_single_str, "Family", &existing).as_deref(),
        Some("77")
    );
    let resp_single_obj = serde_json::json!({
        "error_code": 0,
        "data": {
            "labelData": { "id": 88, "text": "Urgent" }
        }
    });
    assert_eq!(
        super::extract_created_remote_label_id(&resp_single_obj, "Urgent", &existing).as_deref(),
        Some("88")
    );

    // 3. Direct `data.id` and JSON-stringified `data.labelInfo`
    let resp_direct = serde_json::json!({ "data": { "id": 91 } });
    assert_eq!(
        super::extract_created_remote_label_id(&resp_direct, "Direct", &existing).as_deref(),
        Some("91")
    );
    let resp_info_str = serde_json::json!({
        "data": { "labelInfo": "{\"id\":95,\"text\":\"Support\"}" }
    });
    assert_eq!(
        super::extract_created_remote_label_id(&resp_info_str, "Support", &existing).as_deref(),
        Some("95")
    );
}

#[test]
fn duplicate_ws_replay_does_not_drop_authoritative_server_timestamp_correction() {
    let local_sent = zalo_core::chat::MessageDto {
        msg_id: "7450000000501".into(),
        cli_msg_id: Some("1796500120000".into()),
        thread_id: "dm-relay".into(),
        sender_id: "me".into(),
        sender_name: "Bạn".into(),
        text: "Xin chào".into(),
        msg_type: "chat.text".into(),
        ts: 1_796_500_120_000,
        is_outgoing: true,
        ..Default::default()
    };
    let same_ts_replay = local_sent.clone();
    assert!(super::is_duplicate_ws_message_replay(
        &local_sent,
        &same_ts_replay
    ));

    // WS echo carrying Zalo's real server timestamp must NOT be skipped as duplicate.
    let corrected_ws_echo = zalo_core::chat::MessageDto {
        ts: 1_796_500_001_000,
        ..local_sent.clone()
    };
    assert!(!super::is_duplicate_ws_message_replay(
        &local_sent,
        &corrected_ws_echo
    ));
}

#[test]
fn phase2_board_validation_and_ipc_dto_serialization_match_frontend_contract() {
    assert_eq!(
        super::validate_board_topic_id_input("  topic-42  ").unwrap(),
        "topic-42"
    );
    assert!(super::validate_board_topic_id_input("   ").is_err());
    assert_eq!(
        super::validate_board_title_input("  Họp dự án  ").unwrap(),
        "Họp dự án"
    );
    assert!(super::validate_board_title_input("").is_err());

    let board_ev = zalo_core::chat::BoardUpdatedDto {
        thread_id: "554433".into(),
        kind: "reminder".into(),
        action: "accept_remind".into(),
        topic_id: Some("ev-77".into()),
    };
    let ev_json = serde_json::to_value(&board_ev).unwrap();
    assert_eq!(
        ev_json,
        serde_json::json!({
            "thread_id": "554433",
            "kind": "reminder",
            "action": "accept_remind",
            "topic_id": "ev-77"
        })
    );

    let rsvp = zalo_core::chat::ReminderRsvpListDto {
        event_id: "ev-77".into(),
        accept_members: vec!["101".into(), "202".into()],
        reject_members: vec!["303".into()],
    };
    let rsvp_json = serde_json::to_value(&rsvp).unwrap();
    assert_eq!(
        rsvp_json,
        serde_json::json!({
            "event_id": "ev-77",
            "accept_members": ["101", "202"],
            "reject_members": ["303"]
        })
    );

    let preview = zalo_core::chat::GroupLinkPreviewDto {
        group_id: "554433".into(),
        name: "Nhóm Dev".into(),
        avatar: "https://s160-ava-grp-talk.zadn.vn/g.jpg".into(),
        desc: "Mô tả".into(),
        creator_id: "100".into(),
        total_members: 12,
        has_more_members: false,
        is_member: true,
        link: "https://zalo.me/g/teza123".into(),
    };
    let preview_json = serde_json::to_value(&preview).unwrap();
    assert_eq!(preview_json["group_id"], "554433");
    assert_eq!(preview_json["total_members"], 12);
    assert_eq!(preview_json["has_more_members"], false);
    assert_eq!(preview_json["is_member"], true);
}

#[test]
fn phase4_b11_batch_save_sanitizes_path_traversal_and_allocates_unique_suffixes() {
    use std::collections::HashSet;

    // Path traversal, drive prefixes, reserved chars, control chars, and Windows reserved device names
    assert_eq!(
        super::sanitize_batch_file_name("../../etc/passwd", 1),
        "passwd"
    );
    assert_eq!(
        super::sanitize_batch_file_name(r"C:\Windows\System32\cmd.exe", 2),
        "cmd.exe"
    );
    assert_eq!(
        super::sanitize_batch_file_name("C:secret.txt", 3),
        "secret.txt"
    );
    assert_eq!(
        super::sanitize_batch_file_name("report:2026*final?.pdf", 4),
        "report_2026_final_.pdf"
    );
    assert_eq!(super::sanitize_batch_file_name("CON.txt", 5), "_CON.txt");
    assert_eq!(super::sanitize_batch_file_name("NUL", 6), "_NUL");
    assert_eq!(super::sanitize_batch_file_name("../../../", 7), "file_7");
    assert_eq!(super::sanitize_batch_file_name("   \r\n  ", 8), "file_8");

    // Collision suffixing against both pre-existing files on disk and in-batch duplicates
    let dir = std::env::temp_dir().join(format!(
        "teza-batch-save-test-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("photo.jpg"), b"existing").unwrap();

    let mut reserved = HashSet::new();
    let p1 = super::allocate_unique_batch_path(&dir, "photo.jpg", &mut reserved);
    let p2 = super::allocate_unique_batch_path(&dir, "photo.jpg", &mut reserved);
    let p3 = super::allocate_unique_batch_path(&dir, "PHOTO.JPG", &mut reserved);
    assert_eq!(p1.file_name().unwrap().to_str().unwrap(), "photo (1).jpg");
    assert_eq!(p2.file_name().unwrap().to_str().unwrap(), "photo (2).jpg");
    assert_eq!(p3.file_name().unwrap().to_str().unwrap(), "PHOTO (3).JPG");

    // Files without extension also suffix cleanly
    let n1 = super::allocate_unique_batch_path(&dir, "README", &mut reserved);
    let n2 = super::allocate_unique_batch_path(&dir, "README", &mut reserved);
    assert_eq!(n1.file_name().unwrap().to_str().unwrap(), "README");
    assert_eq!(n2.file_name().unwrap().to_str().unwrap(), "README (1)");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn phase5_a6_1_preload_convers_store_apply_monotonic_seen_and_no_downgrade() {
    use std::collections::HashMap;
    use zalo_core::chat::threads::{
        parse_preload_last_msgs_response, parse_preload_last_seen_response,
    };
    use zalo_core::chat::{MessageDto, ReactionSummary, ThreadDto, ThreadKind};
    use zalo_core::store::MessageStore;

    let dir = std::env::temp_dir().join(format!(
        "teza-p5-preload-test-{}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("history.db");
    let mut store = MessageStore::open(&db_path).unwrap();
    let base_ts = super::chrono_now_ms() - 200_000;

    store
        .upsert_thread(&ThreadDto {
            id: "20001".into(),
            title: "Minh".into(),
            kind: ThreadKind::Direct,
            last_preview: "Cũ".into(),
            last_ts: base_ts,
            unread_count: 2,
            last_read_in_ts: base_ts + 500,
            peer_read_ts: base_ts + 800,
            ..Default::default()
        })
        .unwrap();
    store
        .upsert_thread(&ThreadDto {
            id: "888111".into(),
            title: "Team Dev".into(),
            kind: ThreadKind::Group,
            last_preview: String::new(),
            last_ts: 0,
            ..Default::default()
        })
        .unwrap();
    // Pre-existing richer message on 20001 that preloadconvers must NEVER downgrade.
    store
        .upsert_message(&MessageDto {
            msg_id: "900100".into(),
            thread_id: "20001".into(),
            sender_id: "20001".into(),
            sender_name: "Minh".into(),
            text: "Tài liệu gốc".into(),
            msg_type: "share.file".into(),
            ts: base_ts,
            attachment_name: Some("spec_v2.pdf".into()),
            reactions: vec![ReactionSummary {
                emoji: "👍".into(),
                count: 1,
                me: true,
            }],
            ttl_ms: 86_400_000,
            ..Default::default()
        })
        .unwrap();

    let latest_map = store.list_threads_with_latest_server_msg_id().unwrap();
    assert_eq!(latest_map.len(), 2);
    let m20001 = latest_map.iter().find(|(id, _, _)| id == "20001").unwrap();
    assert_eq!(m20001.2.as_deref(), Some("900100"));
    let m888111 = latest_map.iter().find(|(id, _, _)| id == "888111").unwrap();
    assert_eq!(m888111.2, None);

    let last_msgs_resp = serde_json::json!({
        "error_code": 0,
        "data": {
            "msgs": [
                {
                    "msgId": "900100",
                    "uidFrom": "20001",
                    "idTo": "0",
                    "msgType": "webchat",
                    "content": "Tài liệu gốc",
                    "ts": base_ts.to_string(),
                    "dName": "Minh"
                },
                {
                    "msgId": "900101",
                    "uidFrom": "20001",
                    "idTo": "0",
                    "msgType": "webchat",
                    "content": "Tin nhắn mới từ preload",
                    "ts": (base_ts + 101_000).to_string(),
                    "dName": "Minh"
                }
            ],
            "groupMsgs": [
                {
                    "msgId": "900202",
                    "uidFrom": "20001",
                    "idTo": "888111",
                    "msgType": "webchat",
                    "content": "Sprint review 10h",
                    "ts": (base_ts + 102_000).to_string(),
                    "dName": "Minh"
                }
            ]
        }
    });
    let parsed_msgs =
        parse_preload_last_msgs_response(&last_msgs_resp, "10000", "cloud-me", &HashMap::new())
            .unwrap();

    // Seen response includes advancing timestamps AND an older timestamp that must NOT regress!
    let seen_resp = serde_json::json!({
        "error_code": 0,
        "data": {
            "clearUnreadInfo": [
                { "idTo": "20001", "lastMsgId": "900101", "isGroup": 0 },
                { "idTo": "888111", "lastMsgId": "900202", "ts": base_ts + 103_000, "isGroup": 1 }
            ],
            "seens": [
                { "idTo": "20001", "msgId": "900100", "ts": base_ts + 100, "isGroup": 0 },
                { "idTo": "888111", "msgId": "900202", "ts": base_ts + 104_000, "isGroup": 1 }
            ]
        }
    });
    let seen_entries = parse_preload_last_seen_response(&seen_resp).unwrap();

    let (result, inserted, seen_updates) =
        super::apply_preload_convers_to_store(&mut store, Some(&parsed_msgs), &seen_entries);
    assert_eq!(result.inserted_messages, 2);
    assert_eq!(inserted.len(), 2);
    assert_eq!(result.updated_threads, 2);
    assert_eq!(result.updated_seen_threads, 2);
    assert_eq!(seen_updates.len(), 2);

    // Richer pre-existing message 900100 stayed completely intact!
    let orig = store.get_message("20001", "900100").unwrap().unwrap();
    assert_eq!(orig.attachment_name.as_deref(), Some("spec_v2.pdf"));
    assert_eq!(orig.ttl_ms, 86_400_000);
    assert_eq!(orig.reactions.len(), 1);

    // Thread 20001: last_read_in_ts resolved via msg 900101's ts, peer_read_ts did NOT regress below base_ts + 800!
    let t1 = store.get_thread_by_id("20001").unwrap().unwrap();
    assert_eq!(t1.last_ts, base_ts + 101_000);
    assert_eq!(t1.last_preview, "Tin nhắn mới từ preload");
    assert_eq!(t1.last_read_in_ts, base_ts + 101_000);
    assert_eq!(t1.peer_read_ts, base_ts + 800);

    // Thread 888111: preview, last_ts, last_read_in_ts, and peer_read_ts all advanced cleanly!
    let t2 = store.get_thread_by_id("888111").unwrap().unwrap();
    assert_eq!(t2.last_ts, base_ts + 102_000);
    assert!(t2.last_preview.contains("Sprint review 10h"));
    assert_eq!(t2.last_read_in_ts, base_ts + 103_000);
    assert_eq!(t2.peer_read_ts, base_ts + 104_000);

    // Re-applying older seen timestamps produces 0 updates (strictly monotonic).
    let older_seen = parse_preload_last_seen_response(&serde_json::json!({
        "error_code": 0,
        "data": {
            "clearUnreadInfo": [
                { "idTo": "888111", "ts": base_ts + 1, "isGroup": 1 }
            ],
            "seens": [
                { "idTo": "888111", "ts": base_ts + 2, "isGroup": 1 }
            ]
        }
    }))
    .unwrap();
    let (res2, _, _) = super::apply_preload_convers_to_store(&mut store, None, &older_seen);
    assert_eq!(res2.updated_seen_threads, 0);

    drop(store);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn phase5_a6_1_ipc_dtos_serialize_exact_snake_case_and_default_filename() {
    use zalo_core::chat::PreloadConversResultDto;
    use zalo_core::history_backup::{LocalHistoryExportResultDto, LocalHistoryImportResultDto};

    let preload_json = serde_json::to_value(PreloadConversResultDto {
        updated_threads: 3,
        inserted_messages: 5,
        updated_seen_threads: 2,
    })
    .unwrap();
    assert_eq!(preload_json["updated_threads"], 3);
    assert_eq!(preload_json["inserted_messages"], 5);
    assert_eq!(preload_json["updated_seen_threads"], 2);

    let export_json = serde_json::to_value(LocalHistoryExportResultDto {
        cancelled: false,
        path: Some(r"C:\Backups\a.tezabak".into()),
        thread_count: 10,
        message_count: 420,
        bytes_written: 8192,
    })
    .unwrap();
    assert_eq!(export_json["cancelled"], false);
    assert_eq!(export_json["path"], r"C:\Backups\a.tezabak");
    assert_eq!(export_json["thread_count"], 10);
    assert_eq!(export_json["message_count"], 420);
    assert_eq!(export_json["bytes_written"], 8192);

    let import_json = serde_json::to_value(LocalHistoryImportResultDto {
        cancelled: false,
        path: Some(r"C:\Backups\a.tezabak".into()),
        imported_threads: 2,
        imported_messages: 50,
        skipped_messages: 15,
    })
    .unwrap();
    assert_eq!(import_json["cancelled"], false);
    assert_eq!(import_json["path"], r"C:\Backups\a.tezabak");
    assert_eq!(import_json["imported_threads"], 2);
    assert_eq!(import_json["imported_messages"], 50);
    assert_eq!(import_json["skipped_messages"], 15);

    let all_name = super::build_tezabak_default_filename(None, 1_764_430_205_000);
    assert!(all_name.starts_with("teza_history_all_"));
    assert!(all_name.ends_with(".tezabak"));

    let scoped_name =
        super::build_tezabak_default_filename(Some("Nhóm Kế Toán"), 1_764_430_205_000);
    assert!(scoped_name.starts_with("teza_history_Nhom_Ke_Toan_"));
    assert!(scoped_name.ends_with(".tezabak"));
}
